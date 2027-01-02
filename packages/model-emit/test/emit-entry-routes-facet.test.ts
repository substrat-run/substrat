/**
 * 25d, alternative A (scope-facets.md §9): the entry of an app whose routes run in their facet, and the
 * facet module. Only `supervisor.routesFacet` changes the entry, so no checked-in entry, demo or
 * scaffold moves. What is asserted is what keeps the app's code out of the script: the entry imports no
 * routes module, asks the facet before its own routes, builds its door over the pinned node, and runs
 * the door module's hooks in the facet. With every scope in its facet too (`supervised`), the entry holds
 * the modules as their declarations and imports no provision module either, and its operations and
 * document as data, importing none of the app's spec. That the rendered entry runs
 * is Todo's workerd suite's.
 */
import { describe, expect, it } from 'vitest';
import { EntryEmitError, platformHostDataOf, renderEntry, renderRoutesFacet, type EntryConfig } from '../src/index.js';

const BASE: EntryConfig = {
  name: 'Todo',
  sources: ['package.json', 'spec/model.ts', 'src/provision.ts'],
  provision: './provision.js',
  envSpec: false,
  operations: [{ from: '../spec/model.js', names: ['todoOperations'] }],
  ownerRole: 'admin',
  routes: './export-routes.js',
};

/** What `appDeclarationsOf` makes, as far as the emitter is concerned: a JSON value it writes in. */
const DECLARATIONS = { format: 1, modules: [{ format: 1, manifest: { id: 'todo' } }], roles: [{ key: 'admin', permissions: ['todo:read'], source: 'vertical' }] };
/** What `operationSurfaceOf` makes, as far as the emitter is concerned: a JSON value it writes in. */
const SURFACE = { kind: 'substrat.operation-surface', version: 1, base: '/api', operations: {}, tools: [], answers: {}, document: { openapi: '3.1.0' } };
/** What `doorDeclarationOf` makes, as far as the emitter is concerned: a JSON value it writes in. */
const DOOR_DECLARATION = { kind: 'substrat.door-declaration', version: 1, door: { sites: true, me: 'substrat:routes-facet-hook' } };
/** What `worldDeclarationOf` makes, as far as the emitter is concerned: a JSON value it writes in. */
const WORLD_DECLARATION = { kind: 'substrat.world-declaration', version: 1, personas: [{ sub: 'ada', name: 'Ada', email: 'ada@example.test' }], build: true };
const FACETS: EntryConfig = {
  ...BASE,
  operations: [],
  supervisor: { app: 'todo', routesFacet: true },
  declarations: DECLARATIONS,
  operationSurface: SURFACE,
};

describe('renderEntry with the routes facet (25d A)', () => {
  it('changes nothing unless asked', () => {
    expect(renderEntry({ ...BASE, supervisor: { app: 'todo', routesFacet: false } })).toBe(renderEntry({ ...BASE, supervisor: { app: 'todo' } }));
  });

  it('imports no routes module, asks the facet first, and serves its door through handles pinned to the tenant', () => {
    const out = renderEntry(FACETS);
    // The app's routes are never in the script.
    expect(out).not.toContain('export-routes');
    expect(out).not.toMatch(/mountRoutes/);
    expect(out).toContain('function routedNodeFor(req: Request, env: Env): Node {');
    expect(out).toContain('const nodeFor = pinnedNodeFor<Env>(routedNodeFor);');
    expect(out).toContain("const LOCAL_ROUTES = localRoutesFacet({ app: 'todo', live: 'RoutesLiveDoor', door: 'RoutesDoorHandle' });");
    expect(out).toContain('export const RoutesLiveDoor = defineRoutesLiveDoor<Env>((env) => hostFor(env).liveReads);');
    expect(out).toContain(
      'export const RoutesDoorHandle = defineRoutesDoor<Env>((env, tenant, ctx) => new RoutesDoorCalls(door, env, tenant, ctx, { grantDeclaredShape }));',
    );
    expect(out).toContain('export type EntryRoutes = RoutesFacetRoutes<RoutesEnv>;');
    expect(out).toContain('  ROUTES_FACET?: string;');
    // The door every request reaches, and the one the handle answers through, reads the pinned node.
    expect(out).toMatch(/const door = workerDoor<Env>\(\{\n  directory: [^\n]*\n  nodeFor,\n/);
    const order = [
      'const nodeFor = pinnedNodeFor<Env>(routedNodeFor);',
      'const door = workerDoor<Env>({',
      'registerRoutesDoor({ live: RoutesLiveDoor, door: RoutesDoorHandle });',
      "app.use(\n  '*',\n  invocationLog<Env>({",
      // Behind the door, as the in-script routes are: the door's paths are never the routes'.
      'door.mount(app);',
      "app.use('*', (c, next) => (routesFacetHooksFrom() === undefined ? dispatchRoutes(c, next) : next()));",
      'mountOperations(app, OPERATIONS, stub,',
    ].map((s) => out.indexOf(s));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // No door module, so no hooks to bridge.
    expect(out).not.toMatch(/ROUTES_HOOKS|bridgedDoorOptions/);
  });

  it('runs a door module\'s hooks in the facet, and leaves the module no other code to hand the door', () => {
    const out = renderEntry({ ...BASE, door: './door.js', supervisor: { app: 'todo', newScopesOnly: true, routesFacet: true } });
    expect(out).toContain("import { bridgedDoorOptions, pinnedNodeFor, RoutesDoorCalls, routesDoorHooks, routesFacetDispatch, type RoutesHooksHandle } from '@substrat-run/vertical-host/routes-door';");
    expect(out).toContain("import { DOOR } from './door.js';");
    expect(out).toContain('  hooksFor: (tenant, scope) => (routesFacetHooksFrom() ?? LOCAL_ROUTES.hooks)(tenant, scope) as RoutesHooksHandle,\n  target: routesScopeTarget,\n');
    expect(out).toContain('  ...bridgedDoorOptions(DOOR satisfies EntryDoor, ROUTES_HOOKS),\n');
    expect(out).toMatch(/export type EntryDoor = Omit<WorkerDoorDeps<Env>, [^>]*'storeCalls'>;/);
    expect(out.indexOf('const ROUTES_HOOKS')).toBeLessThan(out.indexOf('const door = workerDoor'));
    expect(out).not.toContain('readDoorDeclaration');
  });

  it('holds the door module\'s options as data, importing no door module, when it holds the modules so', () => {
    const out = renderEntry({ ...FACETS, door: './door.js', doorDeclaration: DOOR_DECLARATION });
    expect(out).not.toContain("from './door.js'");
    expect(out).toContain('  readDoorDeclaration,\n');
    expect(out).toContain(`const DOOR = readDoorDeclaration<EntryDoor>(${JSON.stringify(DOOR_DECLARATION, null, 2)});\n`);
    // The facet's bridges stand where the markers are, as they stood where the module's hooks were.
    expect(out).toContain('  ...bridgedDoorOptions(DOOR satisfies EntryDoor, ROUTES_HOOKS),\n');
    expect(out.indexOf('export type EntryDoor')).toBeLessThan(out.indexOf('const DOOR ='));
    expect(out.indexOf('const DOOR =')).toBeLessThan(out.indexOf('const door = workerDoor'));
  });

  it('holds the world as data, importing no world module, and runs its build in the routes facet', () => {
    const out = renderEntry({ ...FACETS, world: './world.js', worldDeclaration: WORLD_DECLARATION });
    expect(out).not.toContain("from './world.js'");
    expect(out).toContain('  readWorldDeclaration,\n');
    expect(out).toContain('  routesWorldTarget,\n');
    expect(out).toContain(`const WORLD = readWorldDeclaration(${JSON.stringify(WORLD_DECLARATION, null, 2)});\n`);
    expect(out).toContain('const WORLD_BUILD = routesWorldBuild({\n  hooksFor: (tenant, scope) => (routesFacetHooksFrom() ?? LOCAL_ROUTES.hooks)(tenant, scope) as RoutesHooksHandle,\n  target: routesWorldTarget,\n});');
    expect(out).toContain('  world: { personas: WORLD.personas },\n  ...(WORLD.build ? { worldBuild: WORLD_BUILD } : {}),\n');
    expect(out.indexOf('const WORLD_BUILD')).toBeLessThan(out.indexOf('const door = workerDoor'));
    // An app with existing scopes imports its world module, as before.
    const both = renderEntry({ ...BASE, world: './world.js', supervisor: { app: 'todo', newScopesOnly: true, routesFacet: true } });
    expect(both).toContain("import { WORLD } from './world.js';");
    expect(both).toContain('  world: WORLD,\n');
    expect(both).not.toMatch(/readWorldDeclaration|WORLD_BUILD|routesWorld/);
  });

  it('holds the modules as their declarations, importing no provision module, when every scope runs as a facet too', () => {
    const out = renderEntry({ ...FACETS, envSpec: true, services: 'desk-services' });
    expect(out).not.toContain("from './provision.js'");
    expect(out).toContain("import { declaredApp, type ScopeStub } from '@substrat-run/kernel';");
    expect(out).toContain(`const DECLARED_APP = declaredApp(${JSON.stringify(DECLARATIONS, null, 2)});\n`);
    expect(out).toContain(
      'const MODULES = DECLARED_APP.modules;\nconst permissions = DECLARED_APP.permissions;\nconst ROLES = [...permissions.roles];\n' +
        'const envSpec = DECLARED_APP.envSpec;\nconst SERVICE_ROLES = DECLARED_APP.serviceRoles ?? [];\n',
    );
    // Before the first thing that reads them.
    expect(out.indexOf('const DECLARED_APP')).toBeLessThan(out.indexOf('export const ScopeDO'));
    // An app with existing scopes keeps the scope class over the modules in its script: their code, imported.
    const both = renderEntry({ ...BASE, supervisor: { app: 'todo', newScopesOnly: true, routesFacet: true } });
    expect(both).toContain("import { MODULES, ROLES, permissions } from './provision.js';");
    expect(both).not.toMatch(/declaredApp|DECLARED_APP/);
  });

  it('holds the operations and the document as data, importing none of the app\'s spec, when it holds the modules so', () => {
    const out = renderEntry(FACETS);
    expect(out).not.toContain('../spec/model.js');
    expect(out).not.toMatch(/API_DOCUMENT|todoOperations/);
    expect(out).toContain('  readOperationSurface,\n');
    expect(out).toContain(`const OPERATIONS = readOperationSurface(${JSON.stringify(SURFACE, null, 2)});\n`);
    // The document rides inside the surface, so the mount names none beside it.
    expect(out).toContain('mountOperations(app, OPERATIONS, stub, { docs: { modules: permissions.modules }, reads: true });');
    expect(out.indexOf('const OPERATIONS')).toBeLessThan(out.indexOf('mountOperations(app, OPERATIONS'));
    // An app with existing scopes imports its operations and document, as before.
    const both = renderEntry({ ...BASE, document: './api.js', supervisor: { app: 'todo', newScopesOnly: true, routesFacet: true } });
    expect(both).toContain("import { todoOperations } from '../spec/model.js';");
    expect(both).toContain("import { API_DOCUMENT } from './api.js';");
    expect(both).not.toMatch(/OPERATIONS|readOperationSurface/);
  });

  it.each([
    ['no routes', { routes: undefined }, /routesFacet runs the app's routes in their facet, and it declares no routes/],
    [
      'an operations bag named RoutesDoorHandle',
      { supervisor: { app: 'todo', newScopesOnly: true, routesFacet: true }, declarations: undefined, operationSurface: undefined, operations: [{ from: './a.js', names: ['RoutesDoorHandle'] }] },
      /"RoutesDoorHandle" is a name/,
    ],
    ['no operation surface', { operationSurface: undefined }, /operationSurface: every scope and the routes run in their facets/],
    ['an operations module beside the surface', { operations: BASE.operations }, /operations: an entry that holds its operations as data/],
    ['a document module beside the surface', { document: './api.js' }, /document: an entry that holds its operations as data carries the document/],
    ['a surface without the declarations', { supervisor: { app: 'todo', newScopesOnly: true, routesFacet: true }, declarations: undefined, operations: BASE.operations }, /operationSurface: only an entry that holds its modules as data/],
    ['no declarations', { declarations: undefined }, /declarations: every scope and the routes run in their facets/],
    ['declarations beside a scope class in the script', { supervisor: { app: 'todo', newScopesOnly: true, routesFacet: true } }, /declarations: only an entry whose scopes all run as facets/],
    ['declarations with the routes in the script', { supervisor: { app: 'todo' } }, /declarations: only an entry whose scopes all run as facets/],
    ['a master\'s people', { people: { master: 'todo', resolve: 'todo/resolve-person' } }, /rolesFromMaster is code/],
    ['a door module without its declaration', { door: './door.js' }, /doorDeclaration: every scope and the routes run in their facets/],
    ['a door declaration without a door module', { doorDeclaration: DOOR_DECLARATION }, /doorDeclaration: only an entry that holds its modules as data/],
    [
      'a door declaration beside a scope class in the script',
      { supervisor: { app: 'todo', newScopesOnly: true, routesFacet: true }, declarations: undefined, operationSurface: undefined, operations: BASE.operations, door: './door.js', doorDeclaration: DOOR_DECLARATION },
      /doorDeclaration: only an entry that holds its modules as data/,
    ],
    ['a world module without its declaration', { world: './world.js' }, /worldDeclaration: every scope and the routes run in their facets/],
    ['a world declaration without a world module', { worldDeclaration: WORLD_DECLARATION }, /worldDeclaration: only an entry that holds its modules as data/],
    [
      'a world declaration beside a scope class in the script',
      { supervisor: { app: 'todo', newScopesOnly: true, routesFacet: true }, declarations: undefined, operationSurface: undefined, operations: BASE.operations, world: './world.js', worldDeclaration: WORLD_DECLARATION },
      /worldDeclaration: only an entry that holds its modules as data/,
    ],
    ['a host module', { host: './host.js' }, /host: an entry whose scopes and routes all run in their facets runs none of the app's code/],
    ['a connectors module without its routing (D-91)', { connectors: './connectors.js' }, /connectorRouting: every scope and the routes run in their facets/],
    ['routing without a connectors module', { connectorRouting: [] }, /connectorRouting: only an entry that holds its modules as data/],
    ['an MCP apps register (#4532)', { mcpApps: './mcp-apps.js' }, /mcpApps: an entry whose scopes and routes all run in their facets runs none of the app's code/],
  ])('refuses %s', (_case, patch, message) => {
    const config = { ...FACETS, ...patch } as EntryConfig;
    expect(() => renderEntry(config)).toThrow(EntryEmitError);
    expect(() => renderEntry(config)).toThrow(message);
  });
});

describe("an app's own connectors with every scope and the routes in their facets (D-91)", () => {
  const ROUTING = [{ provider: 'acme.crm', events: ['desk.landed'] }];

  it('holds their routing as data and runs each call in the isolate that holds their code, importing none of it', () => {
    const out = renderEntry({ ...FACETS, connectors: './connectors.js', connectorRouting: ROUTING });
    expect(out).not.toMatch(/'\.\/connectors\.js'|declareConnectorEvents/);
    expect(out).toContain(`const CONNECTORS = ${JSON.stringify(ROUTING, null, 2)};`);
    expect(out).toContain('  declareConnectorRouting(host, CONNECTORS);\n  return host;');
    expect(out).toContain('  connectorCalls: facetConnectorCalls({\n    isolateFor: (tenant) => (connectorCallsFrom() ?? LOCAL_ROUTES.connectors)(tenant) as ConnectorFacetHandle,\n    target: connectorFacetTarget,\n  }),');
    expect(platformHostDataOf({ ...FACETS, connectors: './connectors.js', connectorRouting: ROUTING })).toMatchObject({ connectors: ROUTING });
    // A module that defines none is an app with none.
    expect(platformHostDataOf({ ...FACETS, connectors: './connectors.js', connectorRouting: [] })).not.toHaveProperty('connectors');
  });

  it('serves them from the routes text, by an entrypoint of their own', () => {
    const out = renderRoutesFacet({ name: 'Todo', routes: '../src/export-routes.js', connectors: '../src/connectors.js' });
    expect(out).toContain("import { connectors } from '../src/connectors.js';");
    expect(out).toContain('export const ConnectorCalls = defineConnectorCalls(connectorFacetCalls(connectors) as never);');
    expect(renderRoutesFacet({ name: 'Todo', routes: '../src/export-routes.js' })).not.toMatch(/onnector/);
  });
});

describe('renderRoutesFacet', () => {
  it('mounts the routes over the door handle and serves the door module\'s hooks', () => {
    const out = renderRoutesFacet({ name: 'Todo', routes: '../src/export-routes.js', door: '../src/door.js' });
    expect(out.split('\n')[0]).toBe("// Todo's routes facet (25d A): derived at bundle time by renderRoutesFacet, never checked in.");
    expect(out).toContain("import { mountRoutes } from '../src/export-routes.js';\nimport { DOOR } from '../src/door.js';\n");
    expect(out).toContain('const app = routesFacetApp<RoutesEnv>(mountRoutes as never, { liveReads: (env) => liveReadsThrough(env.SUBSTRAT_LIVE) });');
    expect(out).toContain('export default { fetch: (request: Request, env: RoutesEnv, ctx: ExecutionContext) => app.fetch(request, env, ctx) };');
    expect(out).toContain(
      'export const RoutesHooks = defineRoutesHooks(routesFacetHooks({ me: DOOR.me, admits: DOOR.inviteLinks?.admits, onClaimed: DOOR.ownerClaim?.onClaimed, send: DOOR.invites?.send, cancel: DOOR.invites?.cancel } as never));',
    );
    const bare = renderRoutesFacet({ name: 'Todo', routes: '../src/export-routes.js' });
    expect(bare).not.toMatch(/DOOR/);
    expect(bare).toContain('export const RoutesHooks = defineRoutesHooks(routesFacetHooks({}));');
    expect(() => renderRoutesFacet({ name: 'Todo', routes: 'src/export-routes.ts' })).toThrow(/relative import ending in \.js/);
    // The world's build, beside the hooks or alone.
    const world = renderRoutesFacet({ name: 'Todo', routes: '../src/export-routes.js', door: '../src/door.js', world: '../src/world.js' });
    expect(world).toContain("import { DOOR } from '../src/door.js';\nimport { WORLD } from '../src/world.js';\n");
    expect(world).toContain('cancel: DOOR.invites?.cancel, worldBuild: WORLD.build } as never));');
    const alone = renderRoutesFacet({ name: 'Todo', routes: '../src/export-routes.js', world: '../src/world.js' });
    expect(alone).toContain('export const RoutesHooks = defineRoutesHooks(routesFacetHooks({ worldBuild: WORLD.build } as never));');
    expect(alone).not.toMatch(/DOOR/);
  });
});

/**
 * RFC §6.4: the same declaration as the data the platform's own host reads (`@substrat-run/platform-host`),
 * which builds this entry at run time. That the host answers as the rendered entry does is Todo's workerd
 * suite's (`https://host.test`).
 */
describe('platformHostDataOf (RFC §6.4)', () => {
  it("carries the four values as they were given and the entry declaration's facts, nothing of the app's code", () => {
    const data = platformHostDataOf({
      ...FACETS,
      door: './door.js',
      doorDeclaration: DOOR_DECLARATION,
      world: './world.js',
      worldDeclaration: WORLD_DECLARATION,
      join: 'todo/join',
      signUp: { role: 'member', admits: 'todo/invited' },
      refreshTokens: true,
      mcpDelegations: true,
      supervisor: { app: 'todo', routesFacet: true, broker: true },
    });
    expect(data).toEqual({
      v: 1,
      app: 'todo',
      ownerRole: 'admin',
      declarations: DECLARATIONS,
      operations: SURFACE,
      door: DOOR_DECLARATION,
      world: WORLD_DECLARATION,
      join: 'todo/join',
      signUp: { role: 'member', admits: 'todo/invited' },
      refreshTokens: true,
      mcpDelegations: true,
      broker: true,
    });
    // No module specifier of the app's survives into the data.
    expect(JSON.stringify(data)).not.toMatch(/\.\/(door|world|export-routes|provision)\.js/);
  });

  it.each<[string, Partial<EntryConfig>, RegExp]>([
    ['an entry whose scopes run in the script', { supervisor: undefined, declarations: undefined, operationSurface: undefined, operations: BASE.operations }, /routes: |platform host: only an entry/],
    ['an entry whose routes run in the script', { supervisor: { app: 'todo' }, declarations: undefined, operationSurface: undefined, operations: BASE.operations }, /platform host: only an entry/],
    ['a newcomer given the owner seat', { signUp: { role: 'admin' } }, /owner seat/],
  ])('refuses %s, as renderEntry refuses what it cannot render', (_, over, message) => {
    expect(() => platformHostDataOf({ ...FACETS, ...over })).toThrow(message);
  });
});
