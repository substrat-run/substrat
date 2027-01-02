#!/usr/bin/env tsx
/**
 * The platform's entry module (#1893) — what the control plane uploads in FRONT of every
 * vertical's bundle, so every deployed request is stamped by the platform rather than by
 * each vertical remembering to mount `invocationLog`.
 *
 * The bundle a vertical pushes is already built, so the entry cannot import a package at
 * run time: it has to be a self-contained module. It is built HERE, from vertical-host's own
 * `withInvocationLog`, so there is one definition of the stamp — and emitted as a string
 * constant into `packages/control-plane-api/src/platform-entry.generated.ts`, which the
 * uploader writes into the upload with the vertical's entry name filled in.
 *
 * Around the stamp, the wire-signing verifier (`packages/control-plane-api/platform-entry/
 * wire-gate.ts`, RFC wire-signing §5): inert until an upload gives the deployment key lists.
 *
 * And the delivery broker class it supplies to a vertical whose kernel registers one (K-74, A5,
 * #3471), from adapter-cloudflare's `supplied-delivery-broker.ts`: a forwarder of a few hundred
 * bytes, since the broker itself is the vertical's own kernel's.
 *
 * Beside it, the scope sweeper the uploader supplies to a vertical that declares schedules
 * and exports no sweeper of its own (#1902), built the same way from adapter-cloudflare's
 * `defineScopeSweeperDO`.
 *
 * And the egress gate (#3476, Track D), packaged and carried by NO upload: adapter-cloudflare's
 * `defineEgressGate` as one self-contained module, so the bytes a later upload would carry are
 * built and checked here. It exports the factory only, never an entrypoint class.
 *
 * And the identity store's module (`packages/control-plane-api/platform-entry/identity-carry.ts`): the
 * app's own store class with the platform's method, and the signed routes over it, for a bundle that
 * binds the store.
 *
 *   pnpm lint:platform-entry            re-emit from the source
 *   pnpm lint:platform-entry --check    CI: exit 1 on drift (a source change not re-emitted)
 *
 * Kept small on purpose: the files it pulls in import nothing at run time beyond each other
 * and the zero-import subpaths of contracts and the kernel (`routed-node.ts` checks ids with
 * a pattern rather than the contracts schemas for exactly this reason), and a size ceiling below refuses a bundle that grew a runtime
 * dependency by accident — every byte here is added to every vertical's upload.
 */
import { build } from 'esbuild';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = 'packages/control-plane-api/src/platform-entry.generated.ts';
const SOURCE = 'packages/vertical-host/src/invocation-log.ts';
/** The wire-signing verifier (RFC wire-signing §5), wrapped around the stamp. */
const GATE_SOURCE = 'packages/control-plane-api/platform-entry/wire-gate.ts';
const ROUTED_NODE_SOURCE = 'packages/vertical-host/src/routed-node.ts';
/** #3316: the global key the entry publishes its \`AsyncLocalStorage\` under, for the scope-work meter. */
const SCOPE_WORK_SOURCE = 'packages/adapter-cloudflare/src/async-local-storage-global.ts';
/** Where the verifier spends a nonce (RFC wire-signing §4): the host the vertical registered. */
const NONCE_STORE_SOURCE = 'packages/control-plane-api/platform-entry/nonce-store.ts';
/** #3316: the entry's own answer to `/internal/scope-object-id`, for a vertical that has none. */
const SCOPE_OBJECT_SOURCE = 'packages/control-plane-api/platform-entry/scope-object-id.ts';
const PLACEHOLDER = '__SUBSTRAT_VERTICAL_ENTRY__';
const SWEEPER_SOURCE = 'packages/adapter-cloudflare/src/scope-sweeper-do.ts';
const SWEEP_HOST_SOURCE = 'packages/vertical-host/src/scope-sweep-host.ts';
/** The export the template and both hosted demos gave their own sweeper (#1902) — contracts' name. */
const { PLATFORM_SWEEPER_CLASS: SWEEPER_CLASS } = await import('../packages/contracts/dist/manifest.js');
const SWEEPER_INTERVAL_MS = 120_000;
/** K-74, A5: the supplied delivery broker class (a forwarder), and the export name contracts gives it. */
const BROKER_SOURCE = 'packages/adapter-cloudflare/src/supplied-delivery-broker.ts';
const { PLATFORM_BROKER_CLASS: BROKER_CLASS } = await import('../packages/contracts/dist/manifest.js');
/** D-85 (#3752): the supplied pass box — its Durable Object, its door entrypoint and the launcher it publishes. */
const PASS_BOX_SOURCE = 'packages/adapter-cloudflare/src/supplied-pass-box.ts';
const {
  PLATFORM_PASS_BOX_CLASS: PASS_BOX_CLASS,
  PLATFORM_PASS_DOOR_ENTRYPOINT: PASS_DOOR,
  PLATFORM_PASS_EGRESS_ENTRYPOINT: PASS_EGRESS,
} = await import('../packages/contracts/dist/manifest.js');
/**
 * It imports nothing but `cloudflare:workers` and contracts' public-read rule (11 088 bytes when
 * written, 14 120 once it watched its container start, #3995, 16 639 once it followed a public read's
 * redirects itself, D-86, 18 262 once it counted each hop against its (tenant, app)'s budget through
 * the egress worker, owner decision 2026-12-09, 19 633 once a failed read named its host alone and a
 * HEAD was no longer capped by the length it announces, #4880, 21 097 once a read's bytes were written once
 * per body instead of per chunk, flushed before the pass closes, at the time limit and every 8 MiB, 21 917); this refuses one
 * that grew a dependency.
 */
const PASS_BOX_CEILING_BYTES = 23_000;
/**
 * 25d A (scope-facets.md §9): the platform's routes module, put in front of the app's entry for a
 * release carrying a routes facet, and the names it takes from contracts.
 */
const ROUTES_SOURCE = 'packages/adapter-cloudflare/src/supplied-routes.ts';
const {
  PLATFORM_ROUTES_FACET_MODULE: ROUTES_FACET_MODULE,
  PLATFORM_ROUTES_LIVE_ENTRYPOINT: ROUTES_LIVE,
  PLATFORM_ROUTES_DOOR_ENTRYPOINT: ROUTES_DOOR,
  PLATFORM_ROUTES_EGRESS_ENTRYPOINT: ROUTES_EGRESS,
} = await import('../packages/contracts/dist/manifest.js');
/** The identifier the uploader replaces with the release's `{ date, flags }`, which its routes run under. */
const ROUTES_COMPATIBILITY = '__SUBSTRAT_ROUTES_COMPATIBILITY__';
/**
 * It imports nothing but `cloudflare:workers`, contracts' zero-import dispatcher and the routed-node
 * check the entry already carries (9 164 bytes when written, 10 643 once it handed the door's paths on
 * and carried the platform's records to a rebuilt request, 12 071 once it carried the routes' exit
 * to the egress gate, 12 675 once that exit named the caller and the isolate its scope, D-91, 14 095
 * once it judged a path in one normal form, the one the router matches, 14 556 once it loaded the app's own
 * connectors in an isolate of their own, D-91); this refuses one that grew a dependency.
 */
const ROUTES_CEILING_BYTES = 15_000;
/**
 * #3466 (§8 of the target architecture): a supervised scope's exit to the egress gate, adapter-cloudflare's
 * `FacetEgressEntrypoint`, exported by the platform entry for a release carrying a scope facet under the
 * name contracts gives it.
 */
const FACET_EGRESS_SOURCE = 'packages/adapter-cloudflare/src/facet-egress.ts';
const { PLATFORM_FACET_EGRESS_ENTRYPOINT: FACET_EGRESS } = await import('../packages/contracts/dist/manifest.js');
/**
 * It imports nothing but `cloudflare:workers`, and of the gate's module the one header name it writes
 * (1 197 bytes when written); this refuses one that grew a dependency.
 */
const FACET_EGRESS_CEILING_BYTES = 2_000;
/**
 * The identity store's module: it stands between the entry and the app's, so a bundle that binds no such
 * store carries none of it.
 */
const IDENTITY_SOURCE = 'packages/control-plane-api/platform-entry/identity-carry.ts';
/** The export the generated entry and the template give the store (vertical-auth's `IdentityDO`). */
const IDENTITY_CLASS = 'IdentityDO';
/** The identifier the uploader replaces with the name the bundle binds the store under. */
const IDENTITY_BINDING = '__SUBSTRAT_IDENTITY_BINDING__';
/**
 * It imports nothing but the app's entry; this refuses one that grew a dependency. 20 488 bytes today, the ceiling about
 * 800 above.
 */
const IDENTITY_CEILING_BYTES = 21_300;
/** #3476 M3: the egress gate, packaged for no upload yet. */
const EGRESS_GATE_SOURCE = 'packages/adapter-cloudflare/src/egress-gate.ts';
/**
 * It imports nothing but `cloudflare:workers` and contracts' zod-free gate rule and deny list (3 745
 * bytes when written, 5 832 once it was fed the platform's deny list and refused address literals, §8
 * row 39, 6 155 once it read the tenant a supervised scope's exit claims, #3466, 7 787 once it could be
 * handed a tenant's policy, #3476, 8 160 once it answers a spent rate limit as one, D-91); this refuses one that grew a dependency.
 */
const EGRESS_GATE_CEILING_BYTES = 8_500;
/** It imports nothing but `cloudflare:workers`; this refuses one that grew a dependency (1 916 bytes when written). */
const BROKER_CEILING_BYTES = 4_000;
/**
 * Refuse a bundle past its ceiling: it would mean a runtime dependency crept in. 29 242 bytes before the
 * sweeper slept to its earliest net mark (K-69, `sleepToNet`), 32 196 with it, and 33 142 once it asked whether it
 * is retired; kept about 800 above that.
 */
const SWEEPER_CEILING_BYTES = 33_900;
/**
 * The entry's: the invocation-log stamp, the routed-node check and the wire-signing verifier
 * with its nonce store, 58 491 bytes once it verified both envelope versions (K-66, #3372) beside
 * the W3C trace id (#3368); it was 54 424 before both, and 62 911 once it verified a streamed
 * call's marker without reading the body (RFC wire-signing §3.6, Q5), and 67 119 once its log
 * decoded a path before redacting it (65 677 before). 68 864 once the list of routes that ask for the
 * platform's verified caller was in (the entry answers a nonce store that failed on one as the store's
 * fault). Kept about 1 000 above that, so a runtime dependency (a schema library alone would add
 * several times the headroom) still fails. Raise it deliberately, with the measured size, when
 * the entry legitimately grows.
 */
const ENTRY_CEILING_BYTES = 70_000;

const check = process.argv.includes('--check');

/** Bundle one self-contained ESM module from `contents`, with `external` left as imports. */
async function bundle(contents: string, sourcefile: string, external: string[]): Promise<string> {
  const result = await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts', sourcefile },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    external,
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'silent',
  });
  return result.outputFiles[0]!.text;
}

function underCeiling(name: string, js: string, source: string, ceiling: number): void {
  if (js.length <= ceiling) return;
  console.error(
    `platform-entry: the ${name} bundles to ${js.length} bytes, past the ${ceiling}-byte ceiling.\n` +
      `  Every byte is added to every vertical's upload. Something in ${source}'s import graph\n` +
      `  gained a runtime dependency — make it a type-only import, or keep it out of the platform's module.`,
  );
  process.exit(1);
}

const js = await bundle(
  [
    // #2245: the request runs in an AsyncLocalStorage, so a store call reaches its line with no
    // observer from the vertical. The uploader adds `nodejs_als` where the script has neither it
    // nor `nodejs_compat`, and swaps this import for `ALS_FALLBACK` where it can have neither.
    `import { AsyncLocalStorage } from 'node:async_hooks';`,
    `import { ASYNC_LOCAL_STORAGE_GLOBAL } from './${SCOPE_WORK_SOURCE}';`,
    `import { withInvocationLog } from './${SOURCE}';`,
    `import { readRoutedNode, ROUTED_ID } from './${ROUTED_NODE_SOURCE}';`,
    `import { withScopeObjectId } from './${SCOPE_OBJECT_SOURCE}';`,
    `import { withWireGate } from './${GATE_SOURCE}';`,
    `import { nonceStoreOf } from './${NONCE_STORE_SOURCE}';`,
    `import { registeredScopeSweepHost } from './${SWEEP_HOST_SOURCE}';`,
    `import * as vertical from '${PLACEHOLDER}';`,
    `export * from '${PLACEHOLDER}';`,
    // The same two answers every vertical gives \`readRoutedNode\`: the router's secret, which
    // the platform puts on every pushed script, and the local dev opt-out.
    `const routerSecret = (env) => env.ROUTER_SECRET;`,
    `const allowUnsigned = (env) => env.ALLOW_DEV_NODE === 'true';`,
    `const platformSecret = (env) => env.PLATFORM_SECRET;`,
    // #3316: the class, published for the scope objects in this script, which count their rows by
    // the RPC entry whose async context ran them and cannot import \`node:async_hooks\` themselves.
    // Undefined where the uploader swapped the import out, and then nothing is published.
    `if (typeof AsyncLocalStorage === 'function') globalThis[Symbol.for(ASYNC_LOCAL_STORAGE_GLOBAL)] ??= AsyncLocalStorage;`,
    // RFC wire-signing: the verifier judges a request before the stamp and the vertical see it,
    // with the legacy checks answered as the vertical answers its own. Inert without key lists.
    `export default withWireGate(`,
    // #3316: the scope's object id, from the scope namespace, when the vertical cannot name it.
    `  withInvocationLog(`,
    `    withScopeObjectId(vertical.default, { platformSecret, namespace: (env) => env.SCOPE, isScopeId: (s) => ROUTED_ID.test(s) }),`,
    `    { routerSecret, allowUnsigned, asyncLocalStorage: AsyncLocalStorage },`,
    `  ),`,
    `  {`,
    `    routedNode: (headers, env) => readRoutedNode(headers, { expectedSecret: routerSecret(env), allowUnsigned: allowUnsigned(env) }),`,
    `    routerSecret,`,
    `    platformSecret,`,
    // RFC wire-signing §4: a call that changes state spends its nonce in its scope's own object,
    // through the host the vertical registered for the sweeper. None registered, or a host from
    // before the store, is this version's static no-nonce-store fault.
    `    nonceCache: nonceStoreOf(registeredScopeSweepHost),`,
    `  },`,
    `);`,
  ].join('\n'),
  'substrat-platform-entry.ts',
  [PLACEHOLDER, 'node:async_hooks'],
);
underCeiling('entry', js, `${SOURCE} or ${GATE_SOURCE}`, ENTRY_CEILING_BYTES);
if (!js.includes(PLACEHOLDER)) {
  console.error(`platform-entry: the bundle no longer names ${PLACEHOLDER}, so the uploader cannot fill it in.`);
  process.exit(2);
}
/** The entry's one `node:*` import, exactly as esbuild wrote it, and the line that replaces it. */
const alsImports = [...js.matchAll(/import\s*\{\s*AsyncLocalStorage(?:\s+as\s+([\w$]+))?\s*\}\s*from\s*["']node:async_hooks["'];?/g)];
if (alsImports.length !== 1) {
  console.error(`platform-entry: expected one node:async_hooks import in the entry, found ${alsImports.length}; the uploader swaps it out for a script that cannot have one.`);
  process.exit(2);
}
const ALS_IMPORT = alsImports[0]![0];
const ALS_FALLBACK = `const ${alsImports[0]![1] ?? 'AsyncLocalStorage'} = undefined;`;

/**
 * The scope sweeper the platform supplies (#1902) to a vertical that declares schedules and
 * exports no sweeper of its own: adapter-cloudflare's `defineScopeSweeperDO`, with the same
 * interval and version accessor the template wired by hand, and the one thing it cannot be
 * given at build time — the vertical's host — read from the registry the vertical's own
 * `mountPlatformSurface` fills (`packages/vertical-host/src/scope-sweep-host.ts`).
 */
const sweeper = await bundle(
  [
    `import { defineScopeSweeperDO } from './${SWEEPER_SOURCE}';`,
    `import { registeredScopeSweepHost } from './${SWEEP_HOST_SOURCE}';`,
    `export const ${SWEEPER_CLASS} = defineScopeSweeperDO({`,
    `  intervalMs: ${SWEEPER_INTERVAL_MS},`,
    // This sweeper ships inside the platform, whose drain reads the pulse list: the deploy order holds by construction.
    `  scriptPulse: () => true,`,
    // K-69: under the net's `on`, a pass that would skip every scope is left out, not run every interval.
    `  sleepToNet: true,`,
    `  versionId: (env) => env.SUBSTRAT_VERSION_ID ?? null,`,
    `  host(env) {`,
    `    const hostFor = registeredScopeSweepHost();`,
    `    if (!hostFor) {`,
    `      throw new Error('this bundle registered no scope host for the platform sweeper: mount mountPlatformSurface from a current @substrat-run/vertical-host');`,
    `    }`,
    `    return hostFor(env);`,
    `  },`,
    // A pass that failed, or failed a unit, says so in the script's logs: nobody else is
    // watching a sweeper the vertical never wrote.
    // Only those: a pass whose schedules merely enqueued platform requests is routine, and a line
    // for each would bury the failures (#2431). The count is in the report all the same.
    `  onPass(outcome) {`,
    `    if ('error' in outcome || outcome.errors.length > 0) {`,
    `      console.error(JSON.stringify({ substrat: 'scope-sweep', ...outcome }));`,
    `    }`,
    `  },`,
    `});`,
  ].join('\n'),
  'substrat-platform-sweeper.ts',
  ['cloudflare:workers'],
);
underCeiling('sweeper', sweeper, SWEEPER_SOURCE, SWEEPER_CEILING_BYTES);

/** K-74, A5: the delivery broker class the platform supplies, re-exported from the entry when supplied. */
const broker = await bundle(
  `export { ${BROKER_CLASS} } from './${BROKER_SOURCE}';`,
  'substrat-platform-broker.ts',
  ['cloudflare:workers'],
);
underCeiling('broker', broker, BROKER_SOURCE, BROKER_CEILING_BYTES);
if (!broker.includes(BROKER_CLASS)) {
  console.error(`platform-entry: the broker bundle exports no ${BROKER_CLASS}.`);
  process.exit(2);
}

/** D-85 (#3752): the pass box the platform supplies to a bundle carrying container-placed jobs. */
const passBox = await bundle(
  `export { ${PASS_BOX_CLASS}, ${PASS_DOOR}, ${PASS_EGRESS} } from './${PASS_BOX_SOURCE}';`,
  'substrat-platform-passes.ts',
  ['cloudflare:workers'],
);
underCeiling('pass box', passBox, PASS_BOX_SOURCE, PASS_BOX_CEILING_BYTES);
if (![PASS_BOX_CLASS, PASS_DOOR, PASS_EGRESS].every((name) => passBox.includes(name))) {
  console.error(`platform-entry: the pass box bundle exports no ${PASS_BOX_CLASS} or ${PASS_DOOR}.`);
  process.exit(2);
}

/**
 * 25d A: the platform's routes module. It stands where the platform entry imports the app's entry
 * (`${PLACEHOLDER}` names the app's entry here, and the routes module in the entry), re-exports every
 * export of the app's but the default, which it wraps, and exports the two handles whose props it pins
 * and the routes' exit to the egress gate.
 */
const routes = await bundle(
  [
    `import { suppliedRoutes } from './${ROUTES_SOURCE}';`,
    `import { readRoutedNode } from './${ROUTED_NODE_SOURCE}';`,
    `import code from './${ROUTES_FACET_MODULE}';`,
    `import * as vertical from '${PLACEHOLDER}';`,
    `export * from '${PLACEHOLDER}';`,
    `export { ${ROUTES_LIVE}, ${ROUTES_DOOR}, ${ROUTES_EGRESS} } from './${ROUTES_SOURCE}';`,
    `export default suppliedRoutes({`,
    `  app: vertical.default,`,
    `  code,`,
    `  compatibility: ${ROUTES_COMPATIBILITY},`,
    // The same check the platform entry makes, made here before the app's code sees the request.
    `  routedNode: (headers, env) => readRoutedNode(headers, { expectedSecret: env.ROUTER_SECRET, allowUnsigned: env.ALLOW_DEV_NODE === 'true' }),`,
    `});`,
  ].join('\n'),
  'substrat-platform-routes.ts',
  ['cloudflare:workers', PLACEHOLDER, '*.txt'],
);
underCeiling('routes module', routes, ROUTES_SOURCE, ROUTES_CEILING_BYTES);
for (const [what, count] of [
  [PLACEHOLDER, 2],
  [ROUTES_COMPATIBILITY, 1],
  [`./${ROUTES_FACET_MODULE}`, 1],
] as const) {
  if (routes.split(what).length - 1 !== count) {
    console.error(`platform-entry: the routes module names ${what} ${routes.split(what).length - 1} times, not ${count}; the uploader fills each in.`);
    process.exit(2);
  }
}

/** The identity store's module: every export of the app's entry, the store class and the default one wrapped. */
const identity = await bundle(
  [
    `import { withIdentityCarry, withIdentityCarryRoutes } from './${IDENTITY_SOURCE}';`,
    `import * as vertical from '${PLACEHOLDER}';`,
    `export * from '${PLACEHOLDER}';`,
    `export const ${IDENTITY_CLASS} = withIdentityCarry(vertical.${IDENTITY_CLASS});`,
    `export default withIdentityCarryRoutes(vertical.default, { namespace: (env) => env[${IDENTITY_BINDING}] });`,
  ].join('\n'),
  'substrat-platform-identity.ts',
  [PLACEHOLDER],
);
underCeiling('identity module', identity, IDENTITY_SOURCE, IDENTITY_CEILING_BYTES);
for (const [what, count] of [
  [PLACEHOLDER, 2],
  [IDENTITY_BINDING, 1],
] as const) {
  if (identity.split(what).length - 1 !== count) {
    console.error(`platform-entry: the identity module names ${what} ${identity.split(what).length - 1} times, not ${count}; the uploader fills each in.`);
    process.exit(2);
  }
}

/**
 * #3466: the scope facet's exit, as its own module, so a release with no scope facet carries none of it.
 * It exports the entrypoint alone, and imports nothing but `cloudflare:workers`.
 */
const facetEgress = await bundle(
  `export { FacetEgressEntrypoint as ${FACET_EGRESS} } from './${FACET_EGRESS_SOURCE}';`,
  'substrat-platform-facet-egress.ts',
  ['cloudflare:workers'],
);
underCeiling('facet exit', facetEgress, FACET_EGRESS_SOURCE, FACET_EGRESS_CEILING_BYTES);
{
  const imports = [...facetEgress.matchAll(/(?:^|[;\n])\s*(?:import|export)\b[^;'"]*?(?:from\s*)?["']([^"']+)["']/g)].map((m) => m[1]);
  const exported = [...facetEgress.matchAll(/export\s*\{([^}]*)\}/g)].flatMap((m) => m[1]!.split(',').map((n) => n.trim()).filter(Boolean));
  if (imports.some((i) => i !== 'cloudflare:workers') || exported.length !== 1 || !new RegExp(`(?:^|\\s)${FACET_EGRESS}$`).test(exported[0]!)) {
    console.error(`platform-entry: the facet exit bundle must import only cloudflare:workers and export only ${FACET_EGRESS}; it imports [${imports.join(', ')}] and exports [${exported.join(', ')}].`);
    process.exit(2);
  }
}

/**
 * #3476 M3: the egress gate, packaged. The factory alone (`defineEgressGate`): the module exports no
 * entrypoint class, so even imported it is no network surface, and no upload carries it yet.
 */
const egressGate = await bundle(
  `export { defineEgressGate } from './${EGRESS_GATE_SOURCE}';`,
  'substrat-platform-egress-gate.ts',
  ['cloudflare:workers'],
);
underCeiling('egress gate', egressGate, EGRESS_GATE_SOURCE, EGRESS_GATE_CEILING_BYTES);
{
  const imports = [...egressGate.matchAll(/(?:^|[;\n])\s*(?:import|export)\b[^;'"]*?(?:from\s*)?["']([^"']+)["']/g)].map((m) => m[1]);
  const exported = [...egressGate.matchAll(/export\s*\{([^}]*)\}/g)].flatMap((m) => m[1]!.split(',').map((n) => n.trim()).filter(Boolean));
  if (imports.some((i) => i !== 'cloudflare:workers') || exported.length !== 1 || exported[0] !== 'defineEgressGate' || /export\s+(?:default|class|const|function)\b/.test(egressGate)) {
    console.error(`platform-entry: the egress gate bundle must import only cloudflare:workers and export only defineEgressGate; it imports [${imports.join(', ')}] and exports [${exported.join(', ')}].`);
    process.exit(2);
  }
}

const generated = `// GENERATED by tools/platform-entry-emit.mts from ${SOURCE}, ${GATE_SOURCE}, ${SWEEPER_SOURCE}, ${BROKER_SOURCE}, ${PASS_BOX_SOURCE}, ${ROUTES_SOURCE}, ${IDENTITY_SOURCE}, ${FACET_EGRESS_SOURCE} and ${EGRESS_GATE_SOURCE} — do not edit by hand.
// Re-emit with \`pnpm lint:platform-entry\`; CI runs it with \`--check\`.

/**
 * The platform's entry module (#1893): uploaded in front of a vertical's bundle and made its
 * \`main_module\`, so every request the vertical serves is stamped (\`withInvocationLog\`) before
 * the vertical sees it. \`${PLACEHOLDER}\` is replaced with the bundle's own entry; its default
 * export is wrapped and every named export (Durable Object classes, entrypoints) passes through.
 */
export const PLATFORM_ENTRY_MODULE = 'substrat-platform-entry.js';

/** The import specifier the uploader replaces with \`./<the bundle's entry>\`. */
export const PLATFORM_ENTRY_PLACEHOLDER = '${PLACEHOLDER}';

/** The entry itself — ${js.length} bytes of ESM. */
export const PLATFORM_ENTRY_SOURCE: string = ${JSON.stringify(js)};

/**
 * #2245: the entry's \`node:async_hooks\` import, as it appears in \`PLATFORM_ENTRY_SOURCE\`, and
 * the line the uploader puts in its place for a script that can have no \`AsyncLocalStorage\`
 * (one that opts out with \`no_nodejs_als\`). With no \`nodejs_compat\` either, that script's line names
 * no store calls; with it, vertical-host reaches the class through \`process.getBuiltinModule\`.
 */
export const PLATFORM_ENTRY_ALS_IMPORT = ${JSON.stringify(ALS_IMPORT)};
export const PLATFORM_ENTRY_ALS_FALLBACK = ${JSON.stringify(ALS_FALLBACK)};

/**
 * The scope sweeper the platform supplies (#1902) — uploaded beside the entry, which
 * re-exports its class, when a vertical declares schedules and brings no sweeper of its own.
 */
export const PLATFORM_SWEEPER_MODULE = 'substrat-platform-sweeper.js';

/** The sweeper itself — ${sweeper.length} bytes of ESM. */
export const PLATFORM_SWEEPER_SOURCE: string = ${JSON.stringify(sweeper)};

/**
 * K-74, A5 (#3471): the delivery broker class the platform supplies — uploaded beside the entry, which
 * re-exports it, when the version's recorded decision says so (\`platformBroker\`). It forwards to the
 * broker the vertical's own \`defineScopeDO\` registered.
 */
export const PLATFORM_BROKER_MODULE = 'substrat-platform-broker.js';

/** The broker class itself — ${broker.length} bytes of ESM. */
export const PLATFORM_BROKER_SOURCE: string = ${JSON.stringify(broker)};

/**
 * D-85 (#3752): the pass box the platform supplies — uploaded beside the entry, which re-exports its
 * Durable Object and its door entrypoint, when the bundle carries container-placed jobs
 * (\`substrat-passes.js\`). It starts each pass's container and hands the container's door requests
 * to the vertical's own scope host.
 */
export const PLATFORM_PASS_BOX_MODULE = 'substrat-platform-passes.js';

/** The pass box itself — ${passBox.length} bytes of ESM. */
export const PLATFORM_PASS_BOX_SOURCE: string = ${JSON.stringify(passBox)};

/**
 * 25d A (scope-facets.md §9): the platform's routes module, uploaded for a release carrying a routes
 * facet in place of the app's entry under the platform entry, which then imports it. It hands each
 * request the router asserted to the app's routes facet, loaded per (release, tenant, app) with no
 * network and the two handles, and every other request, or one no route matched, to the app's entry.
 */
export const PLATFORM_ROUTES_MODULE = 'substrat-platform-routes.js';

/** The identifier the uploader replaces with the release's \`{ date, flags }\`. */
export const PLATFORM_ROUTES_COMPATIBILITY = '${ROUTES_COMPATIBILITY}';

/** The routes module itself — ${routes.length} bytes of ESM. */
export const PLATFORM_ROUTES_SOURCE: string = ${JSON.stringify(routes)};

/** The class whose binding asks for the identity store's module (vertical-auth's). */
export const PLATFORM_IDENTITY_CLASS = '${IDENTITY_CLASS}';

/** The identifier the uploader replaces with the name the bundle binds the store under, as a JSON string. */
export const PLATFORM_IDENTITY_BINDING = '${IDENTITY_BINDING}';

/**
 * The identity store's module (platform-entry.ts's \`PLATFORM_IDENTITY_MODULE\`), ${identity.length} bytes of ESM. It exports
 * the app's store class with the platform's method under the same name, and answers the platform's signed
 * identity routes.
 */
export const PLATFORM_IDENTITY_SOURCE: string = ${JSON.stringify(identity)};

/**
 * #3466: a supervised scope's exit to the egress gate (adapter-cloudflare's \`FacetEgressEntrypoint\`),
 * uploaded beside the entry, which re-exports it as \`${FACET_EGRESS}\`, for a release carrying a scope
 * facet. The supervisor makes it the facet's \`globalOutbound\` only where \`SUBSTRAT_FACET_EGRESS=gate\` and
 * the gate is bound; otherwise nothing reaches it from the facet, which has no network.
 */
export const PLATFORM_FACET_EGRESS_MODULE = 'substrat-platform-facet-egress.js';

/** The facet's exit itself — ${facetEgress.length} bytes of ESM. */
export const PLATFORM_FACET_EGRESS_SOURCE: string = ${JSON.stringify(facetEgress)};

/**
 * #3476 M3: the egress gate (adapter-cloudflare's \`defineEgressGate\`), packaged as one module and
 * carried by NO upload: \`withPlatformEntry\` never adds it, and nothing re-exports it. It exports the
 * factory only, so it is no entrypoint even where imported. Where it may run is a decision still open.
 */
export const PLATFORM_EGRESS_GATE_MODULE = 'substrat-platform-egress-gate.js';

/** The egress gate itself — ${egressGate.length} bytes of ESM. */
export const PLATFORM_EGRESS_GATE_SOURCE: string = ${JSON.stringify(egressGate)};
`;

const outPath = join(ROOT, OUT);
const current = existsSync(outPath) ? readFileSync(outPath, 'utf8') : '';
if (current === generated) {
  console.log(`platform-entry: ${OUT} is current (entry ${js.length} bytes, sweeper ${sweeper.length} bytes, broker ${broker.length} bytes, pass box ${passBox.length} bytes, routes ${routes.length} bytes, identity ${identity.length} bytes, facet exit ${facetEgress.length} bytes, egress gate ${egressGate.length} bytes).`);
  process.exit(0);
}
if (check) {
  console.error(
    `platform-entry: ${OUT} is not what ${SOURCE} builds to.\n` +
      `  The stamp or the sweeper the platform deploys verticals with changed without being re-emitted.\n` +
      `  Run \`pnpm lint:platform-entry\` and commit the result.`,
  );
  process.exit(1);
}
writeFileSync(outPath, generated);
console.log(`platform-entry: wrote ${OUT} (entry ${js.length} bytes, sweeper ${sweeper.length} bytes, broker ${broker.length} bytes, pass box ${passBox.length} bytes, routes ${routes.length} bytes, identity ${identity.length} bytes, facet exit ${facetEgress.length} bytes, egress gate ${egressGate.length} bytes).`);
