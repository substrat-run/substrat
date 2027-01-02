/**
 * Track B (#3466): Todo's generated entry with `substrat.entry.scopes: "supervised"`, run in local
 * workerd — `test/workerd/`, and nothing else.
 *
 * Todo declares `scopes: "new-supervised"`, so its checked-in entry runs both scope classes. The entry with
 * every scope supervised is rendered here, by model-emit's `renderEntry`, from Todo's own
 * `substrat.entry` declaration with that one field changed. Before it changes the field, the
 * config renders the declaration as it stands and refuses to run unless that equals the checked-in
 * `src/worker.generated.ts` byte for byte: what runs below is Todo's entry, not a hand-written copy.
 *
 * The facet's code is what a supervised upload would carry as `SCOPE_FACET`: the CLI's
 * `bundleScopeFacet` over Todo, the module `renderScopeFacet` derives from the provision module,
 * rendered by the model-emit Todo pins and bundled from Todo's own packages into one module. So the
 * fresh-scope, no-network and fence tests below hold the artifact a push would ship, not a copy
 * built another way. One addition is bundled on top of it, a subclass adding `probe()`, which the
 * suite reaches through the supervisor's own facet handle to see what the facet's isolate can reach;
 * it changes nothing the scope class does.
 *
 * The pool's main module is the generated entry re-exported beside one plain object, `ScratchDO`,
 * whose storage the fence test fills before it constructs the generated scope class over it. Beside it
 * runs the checked-in entry itself: its own two classes under bindings of their own, reached as `https://both.test`, and as
 * `https://end.test` with its supervisor class as `SCOPE` and no second binding. And the
 * declaration with `routesFacet` on too (25d A, scope-facets.md §9), reached as `https://routes.test`:
 * an entry that imports no routes, whose routes run in the facet `bundleRoutesFacet` packages (bound
 * as `ROUTES_FACET`), loaded through the same loader, as a local run loads it. With every scope in its
 * facet too, that entry holds Todo's modules as their declarations (`appDeclarationsFor`, as `substrat
 * entry` makes them) and imports no provision module, so its script runs none of their code; it holds
 * Todo's operations and document as data (`operationSurfaceFor`), importing neither the model nor the
 * document module; and it holds Todo's world as data (`worldDeclarationFor`), whose `build` the routes
 * facet runs, so it imports none of Todo's modules at all.
 *
 * Everything is written to `.workerd-uploaded/supervised/` (gitignored), the directory a vertical's
 * worker as the platform would upload it is written to (tools/workerd-as-uploaded.mjs). Built
 * output (model-emit, the CLI and every package Todo imports): run their build first.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { appDeclarationsFor, doorDeclarationFor, operationSurfaceFor, worldDeclarationFor } from '@substrat-run/cli/dist/entry.js';
import { bundleRoutesFacet, bundleScopeFacet } from '@substrat-run/cli/dist/scope-facet.js';
import { platformHostDataOf, renderEntry, type EntryConfig } from '@substrat-run/model-emit';
import { defineConfig } from 'vitest/config';
import { bundledEntry } from '../../tools/bundled-entry.mjs';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '.workerd-uploaded', 'supervised');
mkdirSync(out, { recursive: true });

interface Declaration {
  out: string;
  model: string;
  operations: string;
  ownerRole: string;
  join?: string;
  world?: string;
  document?: string;
  routes?: string;
  door?: string;
  refreshTokens?: boolean;
  signUp?: { role: string; admits?: string; record?: string; setting?: string };
  scopes?: 'new-supervised';
}
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as {
  substrat: { slug: string; name: string; permissions: string; entry: Declaration & Record<string, unknown> };
};
const { slug, name, permissions, entry: decl } = pkg.substrat;
// #4395: the entry serves the client the app declares, as the tool reads it: the committed file.
const clientOut = (pkg.substrat as { client?: { out?: string } }).client?.out;
const client = clientOut !== undefined ? readFileSync(join(here, clientOut), 'utf8') : undefined;
// A field this config does not map would be dropped silently, and the guard below would say why
// only by a diff: name it instead.
const MAPPED = new Set(['out', 'model', 'operations', 'ownerRole', 'join', 'world', 'document', 'routes', 'door', 'refreshTokens', 'signUp', 'scopes']);
const unmapped = Object.keys(decl).filter((k) => !MAPPED.has(k));
if (unmapped.length) throw new Error(`vitest.supervised.config.ts: map substrat.entry.${unmapped.join(', ')} before running`);

/** `file` (relative to Todo) as the emitted module at `dir` imports it, as `tools/entry-emit.mts` spells it. */
const specifier = (dir: string, file: string) => {
  const rel = relative(dir, join(here, file)).split('\\').join('/').replace(/\.ts$/, '.js');
  return rel.startsWith('.') ? rel : `./${rel}`;
};
/**
 * The two facts the tool reads from the provision module rather than the declaration: whether it
 * exports `envSpec`, whether its modules delegate to another app on the `peer` channel (D-96,
 * `delegations`), and whether an offer of theirs holds keys a person's call opens (D-89, `offers`). The
 * guard below tries each combination and keeps the one that renders the checked-in entry.
 */
interface ModuleFacts {
  envSpec: boolean;
  delegations: boolean;
  offers: boolean;
}
const FACT_PAIRS: ModuleFacts[] = [false, true].flatMap((envSpec) =>
  [false, true].flatMap((delegations) => [false, true].map((offers) => ({ envSpec, delegations, offers }))),
);
const configAt = (dir: string, { envSpec, delegations, offers }: ModuleFacts): EntryConfig => ({
  name,
  sources: ['package.json', decl.model, permissions],
  provision: specifier(dir, permissions),
  envSpec,
  operations: [{ from: specifier(dir, decl.model), names: [decl.operations] }],
  ownerRole: decl.ownerRole,
  ...(decl.join !== undefined ? { join: decl.join } : {}),
  ...(decl.world !== undefined ? { world: specifier(dir, decl.world) } : {}),
  ...(decl.document !== undefined ? { document: specifier(dir, decl.document) } : {}),
  ...(client !== undefined ? { client } : {}),
  ...(decl.routes !== undefined ? { routes: specifier(dir, decl.routes) } : {}),
  ...(decl.door !== undefined ? { door: specifier(dir, decl.door) } : {}),
  ...(delegations ? { delegations: true } : {}),
  ...(offers ? { offers: true } : {}),
  ...(decl.refreshTokens ? { refreshTokens: true } : {}),
  ...(decl.signUp !== undefined ? { signUp: decl.signUp } : {}),
});

// The guard: this mapping renders Todo's checked-in entry exactly (`ModuleFacts` are what the tool
// reads from the provision module rather than the declaration).
const checkedIn = readFileSync(join(here, decl.out), 'utf8');
const src = join(here, dirname(decl.out));
if (decl.scopes !== 'new-supervised') throw new Error('vitest.supervised.config.ts: Todo no longer declares `scopes: "new-supervised"`, which `https://both.test` runs');
const facts = FACT_PAIRS.find((f) => renderEntry({ ...configAt(src, f), supervisor: { app: slug, newScopesOnly: true } }) === checkedIn);
if (facts === undefined) {
  throw new Error(`vitest.supervised.config.ts: Todo's declaration no longer renders ${decl.out}; run \`pnpm lint:entry\`, or map what changed`);
}

const entry = join(out, 'worker.generated.ts');
writeFileSync(entry, renderEntry({ ...configAt(out, facts), supervisor: { app: slug } }));
// The entry whose routes run in their facet (25d A): it shares the scope class above. Every scope runs as a
// facet too, so it holds Todo's modules as the declarations `substrat entry` makes with Todo's kernel, and
// imports no provision module: its host registers them and runs none of their code (scope-facets.md §9).
const declarations = await appDeclarationsFor(here, permissions, { envSpec: facts.envSpec, serviceRoles: false });
// Its operations and document too, as the data `substrat entry` makes with Todo's vertical-host: no spec imported.
const operationSurface = await operationSurfaceFor(here, [{ file: decl.model, bag: decl.operations }], decl.document);
// And its world (25d A): the cast as data, its build run in the routes facet. No app module is left in the script.
const worldDeclaration = decl.world !== undefined ? await worldDeclarationFor(here, decl.world) : undefined;
const routesConfig: EntryConfig = {
  ...configAt(out, facts),
  operations: [],
  document: undefined,
  supervisor: { app: slug, routesFacet: true },
  declarations,
  operationSurface,
  ...(worldDeclaration !== undefined ? { worldDeclaration } : {}),
  // Its door options as data (25d A), as `substrat entry` makes them: the door module is not imported.
  ...(decl.door !== undefined ? { doorDeclaration: await doorDeclarationFor(here, decl.door) } : {}),
};
const routesEntry = renderEntry(routesConfig);
// The platform's own host over the same declaration (25d A, RFC §6.4): the entry above as data, read at run
// time by @substrat-run/platform-host, at `https://host.test`. It must answer as the rendered entry does.
writeFileSync(join(out, 'platform-host.json'), JSON.stringify(platformHostDataOf(routesConfig)));
for (const [what, file] of [['provision', permissions], ['model', decl.model], ['document', decl.document], ['world', decl.world]] as const) {
  if (file !== undefined && routesEntry.includes(specifier(out, file))) throw new Error(`vitest.supervised.config.ts: the routes-facet entry imports the ${what} module`);
}
writeFileSync(join(out, 'routes.generated.ts'), routesEntry);
// The packaged facet, as a push would carry it; the probe below is bundled on top of it.
writeFileSync(join(out, 'scope-facet.js'), await bundleScopeFacet(here));
writeFileSync(
  join(out, 'probe-facet.ts'),
  `// The packaged facet, plus what the suite reads of the facet's isolate. Never part of an upload.
import { env as ambient } from 'cloudflare:workers';
import { ScopeFacet as Derived } from './scope-facet.js';

export class ScopeFacet extends Derived {
  async probe(): Promise<{ fetched: string; ambientEnvKeys: string[]; envKeys: string[]; tables: string[] }> {
    const fetched = await fetch('https://example.com/').then(() => 'reached the network', (err: unknown) => String(err));
    return {
      fetched,
      ambientEnvKeys: Object.keys((ambient ?? {}) as object),
      envKeys: Object.keys(((this as unknown as { env?: object }).env ?? {}) as object),
      tables: (this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray() as { name: string }[]).map((r) => r.name),
    };
  }
}
`,
);

writeFileSync(
  join(out, 'test-worker.ts'),
  `// The generated entries, unchanged, and a plain object for the fence test. Never part of an upload.
import { DurableObject } from 'cloudflare:workers';
import supervised from './worker.generated.js';
import both from '../../src/worker.generated.js';
import routes from './routes.generated.js';
import { definePlatformHost } from '@substrat-run/platform-host';
import HOST_DATA from './platform-host.json';
export * from './worker.generated.js';
export { ScopeDO as BothScopeDO, SupervisedScopeDO } from '../../src/worker.generated.js';
// The routes facet's two handles, which a local run's loader reaches through the script's own exports.
export { RoutesDoorHandle, RoutesLiveDoor } from './routes.generated.js';
// The platform's own host over the same data, its handles under names of their own beside the routes entry's.
const platformHost = definePlatformHost(HOST_DATA, { handles: { live: 'HostRoutesLiveDoor', door: 'HostRoutesDoorHandle' } });
export const HostRoutesLiveDoor = platformHost.RoutesLiveDoor;
export const HostRoutesDoorHandle = platformHost.RoutesDoorHandle;
export class ScratchDO extends DurableObject {}
export default {
  fetch: (request: Request, env: any, ctx: ExecutionContext) => {
    const host = new URL(request.url).hostname;
    // The names a push binds (\`SCOPE\`, \`SCOPE_SUPERVISED\`).
    if (host === 'both.test') return both.fetch(request, { ...env, SCOPE: env.BOTH_SCOPE, SCOPE_SUPERVISED: env.BOTH_SUPERVISED }, ctx);
    // The same script after \`SCOPE\` is the supervisor class and nothing binds the second name (scope-facets.md §7).
    if (host === 'end.test') return both.fetch(request, { ...env, SCOPE: env.BOTH_SUPERVISED }, ctx);
    if (host === 'routes.test') return routes.fetch(request, env, ctx);
    if (host === 'host.test') return platformHost.app.fetch(request, env, ctx);
    return supervised.fetch(request, env, ctx);
  },
};
`,
);

const { build: _build, assets: _assets, ...derived } = resolveWranglerConfig(here).cfg;
// Without the supervisor's own binding, which Todo's declaration adds: each host above is handed the two it reads. Its
// migration stays, and creates the class.
const bindings = (derived.durable_objects as { bindings: { name: string; class_name: string }[] }).bindings.filter((b) => b.name !== 'SCOPE_SUPERVISED');
const migrations = derived.migrations as { tag: string }[];
const config = join(here, 'node_modules/.cache/workerd-test/supervised.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    ...derived,
    main: join(out, 'test-worker.ts'),
    durable_objects: {
      bindings: [
        ...bindings,
        { name: 'SCRATCH', class_name: 'ScratchDO' },
        { name: 'BOTH_SCOPE', class_name: 'BothScopeDO' },
        { name: 'BOTH_SUPERVISED', class_name: 'SupervisedScopeDO' },
      ],
    },
    migrations: [...migrations, { tag: 'supervised-test-scratch', new_sqlite_classes: ['ScratchDO', 'BothScopeDO'] }],
    // Facets and the Worker Loader, at the date the Track B spikes and the scope-facets suite ran.
    compatibility_date: '2026-07-01',
    compatibility_flags: [...new Set([...((derived.compatibility_flags as string[] | undefined) ?? []), 'nodejs_compat'])],
    // The one binding a supervised upload adds to Todo's derived config, and the text it would carry.
    worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    vars: {
      PLATFORM_SECRET: 'test-platform-secret',
      ROUTER_SECRET: 'test-router-secret',
      SUBSTRAT_VERSION_ID: '01JTESTSVPRV1SED0000000000',
      SCOPE_FACET: new TextDecoder().decode(await bundledEntry(join(out, 'probe-facet.ts'), { nodeCompat: true })),
      // Todo's routes facet, as the CLI packages it: what `routes.test` loads.
      // Rendered above with every scope supervised, which the app does not declare: the facet runs the world's build.
      ROUTES_FACET: await bundleRoutesFacet(here, { scopes: 'supervised' }),
    },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['test/workerd/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
