/**
 * Track B (#3466): Manyfold's generated entry with `substrat.entry.scopes: "supervised"`, run in
 * local workerd — `test/workerd-supervised/`, and nothing else.
 *
 * Todo's supervised suite (`demos/todo/vitest.supervised.config.ts`) holds the control plane's calls
 * against a supervised scope, but Todo declares no member roles, so the member verbs are never
 * mounted there. Manyfold's door does declare them (`members: { roles }`, src/door.ts), so this
 * config runs its entry supervised to hold `/internal/members` and its writes.
 *
 * As Todo's does: the entry under test is rendered here by model-emit's `renderEntry` from
 * Manyfold's own `substrat.entry` declaration with that one field changed, after a guard that the
 * declaration as it stands renders the checked-in `src/worker.generated.ts` byte for byte. The
 * facet is the CLI's `bundleScopeFacet` over Manyfold, the module a supervised upload would carry
 * as `SCOPE_FACET`. Manyfold's own, checked-in entry runs both scope classes (`scopes: "new-supervised"`). It is
 * reached as `https://both.test`, its classes under bindings of their own, and as `https://before.test` with
 * the object form alone, as an install made before the second class has it.
 *
 * Beside it runs the same declaration with `routesFacet` on too (25d A, scope-facets.md §9), reached as
 * `https://routes.test`: every scope and the routes run in their facets, so that entry holds Manyfold's
 * modules, operations and document as data, its door module's options and its world too
 * (`doorDeclarationFor`, `worldDeclarationFor`, as `substrat entry` makes them), importing none of those modules. Its routes run in the facet
 * `bundleRoutesFacet` packages (bound as `ROUTES_FACET`), which runs the door module's hooks.
 *
 * Written to `.workerd-uploaded/supervised/` (gitignored). Built output (model-emit, the CLI and
 * every package Manyfold imports): run their build first.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { appDeclarationsFor, doorDeclarationFor, operationSurfaceFor, worldDeclarationFor } from '@substrat-run/cli/dist/entry.js';
import { bundleRoutesFacet, bundleScopeFacet } from '@substrat-run/cli/dist/scope-facet.js';
import { renderEntry, type EntryConfig } from '@substrat-run/model-emit';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '.workerd-uploaded', 'supervised');
mkdirSync(out, { recursive: true });

interface Declaration {
  out: string;
  model: string;
  operations: string;
  ownerRole: string;
  world?: string;
  document?: string;
  routes?: string;
  door?: string;
  scopes?: 'new-supervised';
}
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as {
  substrat: { slug: string; name: string; permissions: string; entitlements?: string[]; entry: Declaration & Record<string, unknown> };
};
const { slug, name, permissions, entry: decl } = pkg.substrat;
// #4395: the entry serves the client the app declares, as the tool reads it: the committed file.
const clientOut = (pkg.substrat as { client?: { out?: string } }).client?.out;
const client = clientOut !== undefined ? readFileSync(join(here, clientOut), 'utf8') : undefined;
// A field this config does not map would be dropped silently, and the guard below would say why
// only by a diff: name it instead.
const MAPPED = new Set(['out', 'model', 'operations', 'ownerRole', 'world', 'document', 'routes', 'door', 'scopes']);
const unmapped = Object.keys(decl).filter((k) => !MAPPED.has(k));
if (unmapped.length) throw new Error(`vitest.supervised.config.ts: map substrat.entry.${unmapped.join(', ')} before running`);

/** `file` (relative to Manyfold) as the emitted module at `dir` imports it, as `tools/entry-emit.mts` spells it. */
const specifier = (dir: string, file: string) => {
  const rel = relative(dir, join(here, file)).split('\\').join('/').replace(/\.ts$/, '.js');
  return rel.startsWith('.') ? rel : `./${rel}`;
};
const configAt = (dir: string, envSpec: boolean): EntryConfig => ({
  name,
  sources: ['package.json', decl.model, permissions],
  provision: specifier(dir, permissions),
  envSpec,
  operations: [{ from: specifier(dir, decl.model), names: [decl.operations] }],
  ownerRole: decl.ownerRole,
  ...(decl.world !== undefined ? { world: specifier(dir, decl.world) } : {}),
  ...(decl.document !== undefined ? { document: specifier(dir, decl.document) } : {}),
  ...(client !== undefined ? { client } : {}),
  ...(decl.routes !== undefined ? { routes: specifier(dir, decl.routes) } : {}),
  ...(decl.door !== undefined ? { door: specifier(dir, decl.door) } : {}),
});

// The guard: this mapping renders Manyfold's checked-in entry exactly (whether the provision module
// exports `envSpec` is the one fact the tool reads from the module rather than the declaration).
const checkedIn = readFileSync(join(here, decl.out), 'utf8');
const src = join(here, dirname(decl.out));
if (decl.scopes !== 'new-supervised') throw new Error('vitest.supervised.config.ts: Manyfold no longer declares `scopes: "new-supervised"`, which `https://both.test` runs');
const envSpec = [false, true].find((e) => renderEntry({ ...configAt(src, e), supervisor: { app: slug, newScopesOnly: true } }) === checkedIn);
if (envSpec === undefined) {
  throw new Error(`vitest.supervised.config.ts: Manyfold's declaration no longer renders ${decl.out}; run \`pnpm lint:entry\`, or map what changed`);
}

writeFileSync(join(out, 'worker.generated.ts'), renderEntry({ ...configAt(out, envSpec), supervisor: { app: slug } }));
// The entry whose scopes and routes all run in their facets (25d A): it shares the scope class above, and
// holds the modules, the operations, the document and the door module's options as the data `substrat entry`
// makes with Manyfold's own kernel and vertical-host.
const routesEntry = renderEntry({
  ...configAt(out, envSpec),
  operations: [],
  document: undefined,
  supervisor: { app: slug, routesFacet: true },
  declarations: await appDeclarationsFor(here, permissions, { envSpec, serviceRoles: false }),
  operationSurface: await operationSurfaceFor(here, [{ file: decl.model, bag: decl.operations }], decl.document),
  ...(decl.door !== undefined ? { doorDeclaration: await doorDeclarationFor(here, decl.door) } : {}),
  ...(decl.world !== undefined ? { worldDeclaration: await worldDeclarationFor(here, decl.world) } : {}),
});
// None of the app's own modules is imported into the script: the world's `build` runs in the routes facet too.
for (const [what, file] of [['provision', permissions], ['model', decl.model], ['document', decl.document], ['door', decl.door], ['routes', decl.routes], ['world', decl.world]] as const) {
  if (file !== undefined && routesEntry.includes(specifier(out, file))) throw new Error(`vitest.supervised.config.ts: the routes-facet entry imports the ${what} module`);
}
writeFileSync(join(out, 'routes.generated.ts'), routesEntry);
writeFileSync(
  join(out, 'test-worker.ts'),
  `// The generated entries, unchanged, picked by host. Never part of an upload.
import supervised from './worker.generated.js';
import routes from './routes.generated.js';
import both from '../../src/worker.generated.js';
export * from './worker.generated.js';
export { ScopeDO as BothScopeDO, SupervisedScopeDO } from '../../src/worker.generated.js';
// The routes facet's two handles, which a local run's loader reaches through the script's own exports.
export { RoutesDoorHandle, RoutesLiveDoor } from './routes.generated.js';
export default {
  fetch: (request: Request, env: any, ctx: ExecutionContext) => {
    const host = new URL(request.url).hostname;
    if (host === 'both.test') return both.fetch(request, { ...env, SCOPE: env.BOTH_SCOPE, SCOPE_SUPERVISED: env.BOTH_SUPERVISED }, ctx);
    if (host === 'before.test') return both.fetch(request, { ...env, SCOPE: env.BOTH_SCOPE }, ctx);
    return (host === 'routes.test' ? routes : supervised).fetch(request, env, ctx);
  },
};
`,
);

const { build: _build, assets: _assets, ...derived } = resolveWranglerConfig(here).cfg;
// Without the supervisor's own binding, which Manyfold's declaration adds: each host above is handed the two it
// reads. Its migration stays, and creates the class.
const bindings = (derived.durable_objects as { bindings: { name: string; class_name: string }[] }).bindings.filter((b) => b.name !== 'SCOPE_SUPERVISED');
const config = join(here, 'node_modules/.cache/workerd-test/supervised.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    ...derived,
    main: join(out, 'test-worker.ts'),
    durable_objects: {
      bindings: [...bindings, { name: 'BOTH_SCOPE', class_name: 'BothScopeDO' }, { name: 'BOTH_SUPERVISED', class_name: 'SupervisedScopeDO' }],
    },
    migrations: [...(derived.migrations as object[]), { tag: 'both-forms-test', new_sqlite_classes: ['BothScopeDO'] }],
    // Facets and the Worker Loader, at the date the Track B spikes and the scope-facets suite ran.
    compatibility_date: '2026-07-01',
    compatibility_flags: [...new Set([...((derived.compatibility_flags as string[] | undefined) ?? []), 'nodejs_compat'])],
    // The one binding a supervised upload adds to Manyfold's derived config, and the text it would carry.
    worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    vars: {
      PLATFORM_SECRET: 'test-platform-secret',
      ROUTER_SECRET: 'test-router-secret',
      OIDC_ISSUER: 'https://binding-issuer.test',
      SUBSTRAT_VERSION_ID: '01JTESTSVPRV1SED0000000000',
      SCOPE_FACET: await bundleScopeFacet(here),
      // Manyfold's routes facet, as the CLI packages it: what `routes.test` loads.
      // Rendered above with every scope supervised, which the app does not declare: the facet runs the world's build.
      ROUTES_FACET: await bundleRoutesFacet(here, { scopes: 'supervised' }),
      // Read by the suite only — the worker never looks at it.
      TEST_INSTALL_ENTITLEMENTS: JSON.stringify(pkg.substrat.entitlements?.length ? pkg.substrat.entitlements : [slug]),
    },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['test/workerd-supervised/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
