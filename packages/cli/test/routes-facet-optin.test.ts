/**
 * 25d, alternative A (scope-facets.md §9): an app's routes in their facet, the CLI's half. The facet
 * bundled from the versions the vertical pins, and without the entry; what `substrat serve` binds; and
 * the paths that cannot ask a plane refusing it, while a push asks. That the bundle runs, served by the
 * entry `renderEntry` writes, is Todo's supervised workerd suite.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { PLATFORM_FEATURE_PLATFORM_HOST, PLATFORM_FEATURE_ROUTES_FACET, PLATFORM_FEATURE_SCOPE_FACET, PLATFORM_FEATURES_HEADER } from '@substrat-run/contracts';
import { CannotRun } from '../src/changeset.js';
import { assertScopesDeployable, entryVerdict, routesFacetDeclarationRefusal, servesRoutesFacet } from '../src/entry.js';
import { assertPlaneShipsPlatformHost, assertPlaneShipsRoutesFacet, declaresPlatformHost, declaresRoutesFacet } from '../src/push.js';
import { assertRoutesFacetCalls, bundleRoutesFacet } from '../src/scope-facet.js';
import { RoutesFacetCallsRefused, routesFacetCallsIn, routesFacetCallsRefusal } from '../src/routes-facet-calls.js';
import { localConfigFor } from '../src/serve.js';

const write = (root: string, rel: string, body: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const pin = (root: string, name: string, version: string, body: string, subpath = '.') => {
  write(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version, type: 'module', exports: { '.': './index.js', './routes-facet': './index.js', [subpath]: './index.js' } }));
  write(root, `node_modules/${name}/index.js`, body);
};

/** renderRoutesFacet's shape (model-emit's own is pinned by its suite), marked with its version. */
const EMITTER = `export function renderRoutesFacet({ name, routes, door, world, connectors }) {
  return "export const rendered = " + JSON.stringify(name + "'s routes facet, by model-emit 9.9.9-pinned") + ";\\n" +
    "import { routesFacetApp } from '@substrat-run/vertical-host/routes-facet';\\n" +
    "import { mountRoutes } from " + JSON.stringify(routes) + ";\\n" +
    (door ? "import { DOOR } from " + JSON.stringify(door) + ";\\nexport const hooks = DOOR;\\n" : "") +
    (world ? "import { WORLD } from " + JSON.stringify(world) + ";\\nexport const build = WORLD;\\n" : "") +
    (connectors ? "import { connectors } from " + JSON.stringify(connectors) + ";\\nexport const calls = connectors;\\n" : "") +
    "export default routesFacetApp(mountRoutes);\\n";
}\n`;

const ENTRY = { scopes: 'supervised', routes: 'src/routes.ts', routesFacet: true };

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'substrat-routes-facet-'));
  write(root, 'package.json', JSON.stringify({ name: 'acme-desk', type: 'module', substrat: { name: 'Acme Desk', slug: 'acme-desk', entry: { ...ENTRY, door: 'src/door.ts' } } }));
  // The routes module reads the entry's types only, as an app's does: the entry is not bundled.
  write(root, 'src/routes.ts', `import type { EntryRoutes } from './worker.generated.js';
import { tag } from './tag.js';
export function mountRoutes(app: { get(path: string, h: () => string): void }, _routes: EntryRoutes) { app.get('/api/tag', () => tag); }\n`);
  write(root, 'src/tag.ts', `export const tag = 'route-from-the-vertical';\n`);
  write(root, 'src/door.ts', `export const DOOR = { me: async () => ({ door: 'door-from-the-vertical' }) };\n`);
  write(root, 'src/worker.generated.ts', `export const ENTRY = 'the-entry-itself'; export type EntryRoutes = unknown;\n`);
  pin(root, '@substrat-run/model-emit', '9.9.9-pinned', EMITTER);
  pin(root, '@substrat-run/vertical-host', '8.8.8-pinned', `export const routesFacetApp = (mount) => ({ mount, pinned: 'vertical-host 8.8.8-pinned' });\n`, './routes-facet');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('bundleRoutesFacet', () => {
  it('bundles the routes and door modules from the copies the vertical pins, without the entry', async () => {
    const text = await bundleRoutesFacet(root);
    for (const mark of ['model-emit 9.9.9-pinned', 'vertical-host 8.8.8-pinned', 'route-from-the-vertical', 'door-from-the-vertical']) expect(text).toContain(mark);
    expect(text).not.toContain('the-entry-itself');
    expect(text).not.toMatch(/\bimport\b/);
  });

  it('packs the world module only where every scope runs in its facet, the one entry that runs its build there', async () => {
    write(root, 'src/world.ts', `export const WORLD = { personas: [], build: async () => 'world-from-the-vertical' };\n`);
    const declaring = (scopes: string) =>
      write(root, 'package.json', JSON.stringify({ name: 'acme-desk', type: 'module', substrat: { name: 'Acme Desk', slug: 'acme-desk', entry: { ...ENTRY, scopes, world: 'src/world.ts' } } }));
    declaring('supervised');
    expect(await bundleRoutesFacet(root)).toContain('world-from-the-vertical');
    // `new-supervised` runs its world in the script, so its facet carries none of it.
    declaring('new-supervised');
    expect(await bundleRoutesFacet(root)).not.toContain('world-from-the-vertical');
    // A suite rendering the opt-in the app does not declare says so.
    expect(await bundleRoutesFacet(root, { scopes: 'supervised' })).toContain('world-from-the-vertical');
  });

  it("packs the app's own connectors for the same entry alone, whose script runs none of their code (D-91)", async () => {
    write(root, 'src/connectors.ts', `export const connectors = { mark: 'connector-from-the-vertical' };\n`);
    const declaring = (entry: object) =>
      write(root, 'package.json', JSON.stringify({ name: 'acme-desk', type: 'module', substrat: { name: 'Acme Desk', slug: 'acme-desk', connectors: 'src/connectors.ts', entry: { ...ENTRY, ...entry } } }));
    declaring({ connectors: true });
    expect(await bundleRoutesFacet(root)).toContain('connector-from-the-vertical');
    // Declared for the push alone, or beside scopes the script still runs: the script has them, or serves none.
    for (const entry of [{}, { connectors: true, scopes: 'new-supervised' }]) {
      declaring(entry);
      expect(await bundleRoutesFacet(root)).not.toContain('connector-from-the-vertical');
    }
  });

  it.each([
    ['no routes module is declared', () => write(root, 'package.json', JSON.stringify({ name: 'acme-desk', substrat: { entry: { scopes: 'supervised' } } })), /substrat\.entry\.routes names undefined/],
    ['the pinned model-emit predates renderRoutesFacet', () => pin(root, '@substrat-run/model-emit', '0.1.0', 'export const renderEntry = () => "";\n'), /model-emit 0\.1\.0 has no renderRoutesFacet/],
    ['no vertical-host resolves from the vertical', () => rmSync(join(root, 'node_modules/@substrat-run/vertical-host'), { recursive: true }), /routes facet does not bundle/],
  ])('refuses, naming the remedy, when %s', async (_name, arrange, message) => {
    arrange();
    const refused = bundleRoutesFacet(root);
    await expect(refused).rejects.toBeInstanceOf(CannotRun);
    await expect(refused).rejects.toThrow(message);
  });
});

describe('a routes facet that calls the platform', () => {
  // The helpers write their route as a literal, which a minified bundle keeps; the pinned stand-in writes one.
  const callsFrom = (helper: string, path: string) => {
    pin(root, '@substrat-run/vertical-host', '8.8.8-pinned', `export const routesFacetApp = (mount) => ({ mount });\nexport const ${helper} = (r) => fetch(r.url + '${path}', { method: 'POST' });\n`, './routes-facet');
    write(root, 'src/routes.ts', `import { routesFacetApp as _unused, ${helper} } from '@substrat-run/vertical-host';
export function mountRoutes(app: { get(path: string, h: () => unknown): void }) { app.get('/api/x', () => ${helper}({ url: '' })); }\n`);
  };

  it.each([
    ['listBindings', '/internal/connections/bindings', /door\.platform\.listBindings\(c\)/],
    ['mailInAddress', '/internal/mail-in/address', /its outcome never names the address/],
    ['presignSourceItem', '/internal/connections/presign', /door\.platform\.presignSourceItem/],
    ['uploadSourceItem', '/internal/connections/upload/status', /door\.platform\.uploadSourceItem/],
    ['bindConnectionOnEntity', '/internal/connections/bind-entity', /requestConnectionBind/],
  ])('refuses the build naming %s and what to use', async (helper, path, message) => {
    callsFrom(helper, path);
    const refused = bundleRoutesFacet(root);
    await expect(refused).rejects.toBeInstanceOf(CannotRun);
    await expect(refused).rejects.toThrow(message);
    await expect(refused).rejects.toThrow(/no network and no CONTROL_PLANE_URL/);
    // The helper is named with the file and line of the app's own code that mentions it.
    await expect(refused).rejects.toThrow(new RegExp(`${helper}[^(\\n]*\\(src/routes\\.ts:\\d+\\)`));
  });

  it('is refused before an upload: the push pre-flight raises the call refusal, and only that one', async () => {
    callsFrom('listBindings', '/internal/connections/bindings');
    await expect(assertRoutesFacetCalls(root)).rejects.toBeInstanceOf(RoutesFacetCallsRefused);
    // A facet that does not bundle here (nothing installed) is the platform build's to judge.
    rmSync(join(root, 'node_modules/@substrat-run/vertical-host'), { recursive: true });
    await expect(assertRoutesFacetCalls(root)).resolves.toBeUndefined();
  });

  it('takes a route that reaches no such helper, and a route that only names one it never calls', async () => {
    expect(await bundleRoutesFacet(root)).toContain('route-from-the-vertical');
    // Shaken out of the bundle: the import is there, the call is not, so its path is not in the facet.
    pin(root, '@substrat-run/vertical-host', '8.8.8-pinned', `export const routesFacetApp = (mount) => ({ mount });\nexport const listBindings = (r) => fetch(r.url + '/internal/connections/bindings');\n`, './routes-facet');
    write(root, 'src/routes.ts', `import { listBindings } from '@substrat-run/vertical-host';
void listBindings;
export function mountRoutes(app: { get(path: string, h: () => string): void }) { app.get('/api/tag', () => 'fine'); }\n`);
    expect(await bundleRoutesFacet(root)).toContain('fine');
  });

  it('takes the platform door itself: what a routes facet carries of vertical-host names none of the calls', async () => {
    // `door.platform` is how a route makes them, so the module that serves it must not write a path.
    const { build } = await import('esbuild');
    const built = await build({
      entryPoints: [fileURLToPath(new URL('../../vertical-host/src/routes-facet.ts', import.meta.url))],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'neutral',
      mainFields: ['module', 'main'],
      conditions: ['workerd', 'worker', 'import'],
      logLevel: 'silent',
    });
    const text = built.outputFiles[0]!.text;
    expect(text).toContain('listBindings');
    expect(routesFacetCallsIn(text)).toEqual([]);
  });

  it('does not take a path that only begins like one, and takes one only where the app names the helper', () => {
    const own = [{ file: 'src/routes.ts', text: 'void listBindings;\n' }];
    expect(routesFacetCallsRefusal('x("/internal/connections/bindings-of-mine")', own)).toBeNull();
    expect(routesFacetCallsRefusal('x("/internal/connections/bindings.json")', own)).toBeNull();
    expect(routesFacetCallsRefusal('x("/internal/connections/bind")', own)).toBeNull();
    expect(routesFacetCallsRefusal('x("/internal/connections/bindings")', own)).toMatch(/listBindings or listOwnConnections \(src\/routes\.ts:1\)/);
    // The route is in the bundle and the app's own code never names the helper: a presence, not a use.
    expect(routesFacetCallsRefusal('x("/internal/connections/bindings")', [{ file: 'src/routes.ts', text: 'void other;\n' }])).toBeNull();
    expect(routesFacetCallsRefusal('x("/internal/connections/bindings")')).toBeNull();
    // A helper named only in a comment is not used.
    const commented = [{ file: 'src/routes.ts', text: '// listBindings\n/* listBindings\n listBindings */\n' }];
    expect(routesFacetCallsRefusal('x("/internal/connections/bindings")', commented)).toBeNull();
  });

  it('passes a routes facet that imports the whole package dynamically for an unrelated helper', async () => {
    // A dynamic import of the package bundles all of it, every helper's route with it, whatever is called.
    pin(root, '@substrat-run/vertical-host', '8.8.8-pinned', `export const routesFacetApp = (mount) => ({ mount });\nexport const refuseStatus = () => 400;\nexport const listBindings = (r) => fetch(r.url + '/internal/connections/bindings');\n`);
    write(root, 'src/routes.ts', `export function mountRoutes(app: { get(path: string, h: () => unknown): void }) {
  app.get('/api/x', async () => (await import('@substrat-run/vertical-host')).refuseStatus());
}\n`);
    expect(await bundleRoutesFacet(root)).toContain('/internal/connections/bindings');
    await expect(assertRoutesFacetCalls(root)).resolves.toBeUndefined();
  });

});

describe('the routes facet opt-in', () => {
  const project = (extra: Record<string, unknown> = {}) => {
    write(root, 'wrangler.jsonc', JSON.stringify({ name: 'demo', main: 'src/worker.ts', ...extra }));
    return root;
  };

  it('is read beside supervised scopes and routes, and refused alone or malformed', () => {
    expect(routesFacetDeclarationRefusal(ENTRY as never)).toBeNull();
    expect(routesFacetDeclarationRefusal({ routes: 'src/routes.ts', routesFacet: true })).toMatch(/scopes is not supervised/);
    expect(routesFacetDeclarationRefusal({ scopes: 'new-supervised', routes: 'src/routes.ts', routesFacet: true })).toBeNull();
    expect(servesRoutesFacet(root)).toBe(true);
    write(root, 'package.json', JSON.stringify({ name: 'acme-desk', substrat: { entry: { routes: 'src/routes.ts', routesFacet: true } } }));
    expect(() => servesRoutesFacet(root)).toThrow(/substrat serve refused: substrat\.entry\.routesFacet is true, and substrat\.entry\.scopes/);
  });

  it('binds the facet locally beside the scope facet, and refuses it alone or under an authored name', () => {
    const cfg = localConfigFor(project(), 'secret', {}, 'scope-facet', undefined, 'routes-facet');
    expect(cfg).toMatchObject({ vars: { SCOPE_FACET: 'scope-facet', ROUTES_FACET: 'routes-facet' }, worker_loaders: [{ binding: 'SCOPE_LOADER' }] });
    expect(localConfigFor(project(), 'secret', {}, 'scope-facet')).not.toHaveProperty('vars.ROUTES_FACET');
    expect(() => localConfigFor(project(), 'secret', {}, undefined, undefined, 'routes-facet')).toThrow(/only beside supervised scopes/);
    expect(() => localConfigFor(project({ vars: { ROUTES_FACET: 'mine' } }), 'secret', {}, 'scope-facet', undefined, 'routes-facet')).toThrow(/Rename the binding/);
  });

  it('is refused by --check and by a platform build not told the plane ships it, and judged like any entry by one that is', async () => {
    expect(declaresRoutesFacet(root)).toBe(true);
    expect(() => assertScopesDeployable(root)).toThrow(/substrat push --check refused: substrat\.entry\.routesFacet is true[^]*remove substrat\.entry\.routesFacet/);
    // A build told the plane ships scope facets is still not told it ships the routes facet.
    expect((await entryVerdict(root, () => undefined, { scopeFacets: true }))?.refusal).toMatch(/runs its routes in their facet[^]*setting of the platform's build service \(ROUTES_FACETS\), not a fault in the app[^]*remove substrat\.entry\.routesFacet/);
    const told = await entryVerdict(root, () => undefined, { scopeFacets: true, routesFacets: true });
    expect(told?.refusal).not.toMatch(/routes in their facet/);
  });

  it("refuses the platform's host in a platform build told the plane ships the routes facet but not the host", async () => {
    write(root, 'package.json', JSON.stringify({ name: 'acme-desk', substrat: { entry: { ...ENTRY, platformHost: true } } }));
    const routesOnly = await entryVerdict(root, () => undefined, { scopeFacets: true, routesFacets: true });
    expect(routesOnly?.line).toMatch(/platformHost is true, and this build is not told the platform uploads it/);
    expect(routesOnly?.refusal).toMatch(/runs on the platform's own host[^]*setting of the platform's build service \(PLATFORM_HOST\), not a fault in the app[^]*remove substrat\.entry\.platformHost/);
    const told = await entryVerdict(root, () => undefined, { scopeFacets: true, routesFacets: true, platformHost: true });
    expect(told?.refusal).not.toMatch(/platform's own host/);
  });
});

describe('a push asks the plane whether it ships the routes facet', () => {
  const orig = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = orig;
  });
  const plane = (features: string | null) => {
    globalThis.fetch = (async () =>
      new Response('[]', { status: 200, headers: features === null ? {} : { [PLATFORM_FEATURES_HEADER]: features } })) as typeof fetch;
  };
  const opts = { controlPlaneUrl: 'http://cp.test', authHeader: {}, slug: 'acme-desk' };

  it('refuses before upload when the plane lists only the scope facet, and passes when it lists the routes facet', async () => {
    plane(PLATFORM_FEATURE_SCOPE_FACET);
    await expect(assertPlaneShipsRoutesFacet(opts)).rejects.toThrow(
      new RegExp(`does not say it ships one \\(no '${PLATFORM_FEATURE_ROUTES_FACET}'[^]*Remove substrat\\.entry\\.routesFacet`),
    );
    plane(`${PLATFORM_FEATURE_SCOPE_FACET}, ${PLATFORM_FEATURE_ROUTES_FACET}`);
    await expect(assertPlaneShipsRoutesFacet(opts)).resolves.toBeUndefined();
  });

  it('asks the same of the platform\'s own host (RFC §6.4): refused where the plane lists only the routes facet', async () => {
    expect(declaresPlatformHost(root)).toBe(false);
    write(root, 'package.json', JSON.stringify({ name: 'acme-desk', substrat: { entry: { ...ENTRY, platformHost: true } } }));
    expect(declaresPlatformHost(root)).toBe(true);
    plane(`${PLATFORM_FEATURE_SCOPE_FACET}, ${PLATFORM_FEATURE_ROUTES_FACET}`);
    await expect(assertPlaneShipsPlatformHost(opts)).rejects.toThrow(
      new RegExp(`does not say it uploads one \\(no '${PLATFORM_FEATURE_PLATFORM_HOST}'[^]*Remove substrat\\.entry\\.platformHost`),
    );
    plane(`${PLATFORM_FEATURE_ROUTES_FACET}, ${PLATFORM_FEATURE_PLATFORM_HOST}`);
    await expect(assertPlaneShipsPlatformHost(opts)).resolves.toBeUndefined();
  });

});

describe("a platform whose build service and control plane are set differently", () => {
  // Three switches by three declarations, and an app that declares none: a switch that differs refuses the app
  // that declares what it decides, and no other.
  const DECLARATIONS: Record<string, Record<string, unknown>> = {
    supervisedScopes: { scopes: 'supervised' },
    routesFacet: { routes: 'src/routes.ts', routesFacet: true },
    platformHost: { platformHost: true },
    none: { routes: 'src/routes.ts' },
  };
  const SWITCHES = ['SCOPE_FACETS', 'ROUTES_FACETS', 'PLATFORM_HOST'] as const;
  const DECIDES: Record<string, string | undefined> = { supervisedScopes: 'SCOPE_FACETS', routesFacet: 'ROUTES_FACETS', platformHost: 'PLATFORM_HOST', none: undefined };
  it.each(SWITCHES.flatMap((name) => Object.keys(DECLARATIONS).map((declares) => [name, declares] as const)))(
    'a difference in %s refuses an app declaring %s only if that is what it decides',
    async (name, declares) => {
      write(root, 'package.json', JSON.stringify({ name: 'acme-desk', substrat: { entry: DECLARATIONS[declares] } }));
      const sentence = `${name} is on in the control plane and not in the build service: set it in both, or turn it off in both.`;
      const verdict = await entryVerdict(root, () => undefined, { scopeFacets: true, routesFacets: true, platformHost: true, platformSettings: { [name]: sentence } });
      if (DECIDES[declares] === name) {
        // The operator's instruction is in the log line; the author's sentence tells them nothing to set.
        expect(verdict?.line).toContain(sentence);
        expect(verdict?.refusal).toMatch(/setting of the platform, and nothing in the app changes it: the platform's operator has to/);
        expect(verdict?.refusal).not.toMatch(/\bSet\b|set it|_FACETS|PLATFORM_HOST/);
      } else {
        expect(verdict?.line ?? '').not.toContain(sentence);
      }
    },
  );
});
