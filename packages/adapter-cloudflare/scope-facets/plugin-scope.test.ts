/**
 * #3535, D-84: the scope of a plugin that runs inside its host app (`plugin-scope.ts`), in workerd, through
 * the host app's own `CloudflareScopeHost`. The app holds the facets module alone; the plugin is the
 * platform-reach facet, with a module and roles the app does not have. Its script turns on everything a
 * supervised scope may be lent, so the suite sees what the class itself withholds.
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { defineOperations, definePermissions, moduleId, moduleManifest, permissionKey, PLUGIN_FACET_PROTOCOL, principalId, scopeId, tenantId, z, type ScopeId } from '@substrat-run/contracts';
import { operationsFor, scopeNotHeldRefusal, ulid, type ModuleRegistration } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { PLATFORM_PLUGINS_KEY } from '@substrat-run/contracts';
import type { PluginFacet, PluginScopeStub } from '../src/plugin-scope.js';
import { MODULES, OWNER_ROLE_KEY, permissions, ROLES, typedPermissions } from './fixture/module.js';
import { PLATFORM_MODULES, PLATFORM_ROLES, platformPermissions } from './fixture/platform-module.js';
import type { SignedRelayEnv } from './fixture/worker.js';
import { PLATFORM_SIGNED_SCOPE_CALLS } from '../src/supervisor-identity.js';
import { deleteCall, FINALLY, FOR_NOW, post, signed } from './signed-support.js';

const e = env as unknown as SignedRelayEnv;
const owner = principalId.parse(ulid());
const PLUGIN = 'bins@1';
const FIRST: PluginFacet = { version: '1.0.0', digest: 'a'.repeat(64), protocol: PLUGIN_FACET_PROTOCOL, text: e.PLATFORM_FACET_BUNDLE };

/** What the script carries, as its generated part would publish it. */
const carry = (plugins: Record<string, PluginFacet>) => {
  (globalThis as Record<symbol, unknown>)[Symbol.for(PLATFORM_PLUGINS_KEY)] = plugins;
};
beforeEach(() => carry({ [PLUGIN]: FIRST }));

/** The app's host. `plugins` absent: one whose release knows no plugin class. */
function appHost(plugins?: DurableObjectNamespace, modules = MODULES, declared = modules === MODULES ? permissions : platformPermissions) {
  const host = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions: declared, ...(plugins ? { pluginScope: plugins } : {}) });
  for (const m of modules) host.registerModule(m);
  return host;
}

async function pluginScope(plugins = e.PLUGIN_SCOPE, app = appHost(plugins)) {
  const host = app.forPlugin(PLUGIN);
  const [t, s] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
  const provision = (as = host) => as.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await provision();
  const invoke = async (operation: string, input: unknown, as = host) => (await as.getScope(owner, t, s)).invoke(operation, input);
  return { app, host, t, s, provision, invoke };
}

const at = (s: ScopeId, plugins = e.PLUGIN_SCOPE) => plugins.get(plugins.idFromName(s)) as unknown as DurableObjectStub & PluginScopeStub;
const alarmOf = (s: ScopeId) => runInDurableObject(at(s) as DurableObjectStub, (_o, state) => state.storage.getAlarm());

/** The tables in the facet's storage, read by a class of this suite's own in the facet's place. */
const tablesOf = (s: ScopeId) =>
  runInDurableObject(at(s) as DurableObjectStub, (_o, state) => {
    state.facets.abort('scope', new Error('another class looks'));
    const look = e.SCOPE_LOADER.get(ulid(), () => ({
      compatibilityDate: '2026-07-01',
      mainModule: 'look.js',
      modules: {
        'look.js': `import { DurableObject } from 'cloudflare:workers';
          export class Look extends DurableObject { tables() { return this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray().map((r) => r.name); } }`,
      },
    }));
    return (state.facets.get('scope', () => ({ class: look.getDurableObjectClass('Look') })) as unknown as { tables(): Promise<string[]> }).tables();
  });

/** What a field of a host holds, as text, five levels down: two hosts' fields are compared by what was put in them. */
const contentOf = (value: unknown, level = 0): string => {
  if (typeof value === 'function') return 'function';
  if (typeof value !== 'object' || value === null || level === 5) return String(value);
  const inside = value instanceof Map ? [...value] : value instanceof Set ? [...value] : Object.entries(value);
  return `${value.constructor?.name}[${inside.map((v) => contentOf(v, level + 1)).join()}]`;
};

describe('a plugin inside its host app (#3535)', () => {
  it("runs the plugin's own code for its scope, and the app's own scopes run none of it", async () => {
    const { app, t, invoke, provision } = await pluginScope();
    await invoke('bins/add', { binId: 'b1' });
    await provision();
    expect(await invoke('bins/exists', { binId: 'b1' })).toEqual({ exists: true });
    const home = scopeId.parse(ulid());
    await app.provisionScopeLocal({ tenantId: t, scopeId: home, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await expect((await app.getScope(owner, t, home)).invoke('bins/add', { binId: 'b1' })).rejects.toThrow(/bins\/add/);
  });

  it.each([
    // Every provision of this one's own scopes seats a schedule and a peer.
    ['schedules and peers', PLATFORM_MODULES, platformPermissions],
    // And this one's scope types name the roles an owner may have in its own scopes, not in a plugin's.
    ['scope types', MODULES, { ...typedPermissions, scopeTypes: typedPermissions.scopeTypes.map((type) => ({ ...type, roles: [] })) }],
  ])("seats its own owner and nothing else, in an app that declares %s", async (_what, modules, declared) => {
    const { host, t, s } = await pluginScope(e.PLUGIN_SCOPE, appHost(e.PLUGIN_SCOPE, modules, declared as typeof permissions));
    await host.seatScopeLocal({ tenantId: t, scopeId: s });
    const tuples = (await host.exportScopeLocal(s)).find((table) => table.name === '_substrat_tuples')!;
    const subject = tuples.columns.indexOf('subject');
    expect(tuples.rows.map((r) => r[subject])).toEqual([`principal:${owner}`]);
  });

  it("gives no event of the plugin's to the app's executors", async () => {
    const app = appHost(e.PLUGIN_SCOPE);
    const ran: string[] = [];
    app.registerExecutor('fixture/seen', 'facets.note-touched', async (_admin, event) => void ran.push(event.id));
    const { t, invoke } = await pluginScope(e.PLUGIN_SCOPE, app);
    await invoke('facets/touch', { noteId: 'n' });
    expect(ran).toEqual([]);
    // The same event in a scope of the app's own, so the silence above is the plugin view's.
    const home = scopeId.parse(ulid());
    await app.provisionScopeLocal({ tenantId: t, scopeId: home, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await (await app.getScope(owner, t, home)).invoke('facets/touch', { noteId: 'n' });
    expect(ran).toHaveLength(1);
  });

  it("is a view that holds nothing the app's host was told of", () => {
    // One module and one host that say everything a registration can: a field this leaves as it was is not held.
    const [id, READ_KEY, RUN_KEY] = [moduleId.parse('@fixture/everything'), permissionKey.parse('all:read'), permissionKey.parse('all:run')];
    const made = { type: 'all.made', schemaVersion: 1 };
    const everything: ModuleRegistration = {
      manifest: moduleManifest.parse({
        id, version: '1.0.0', kernelContract: '^0.0.1', entitlementKey: 'everything', migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
        permissions: [{ key: READ_KEY, description: 'read' }, { key: RUN_KEY, description: 'run', holder: 'system' }],
        events: { emits: [made], consumes: [], exports: [{ ...made, readPermission: READ_KEY }] },
        schedules: [{ operation: 'all/read', cadence: { everyMinutes: 60 }, permissions: [RUN_KEY] }],
        peers: [{ vertical: 'acme', operations: ['all/read'], permissions: [READ_KEY] }],
        offers: [{ contract: '@acme/all@1', operations: ['all/read'], permissions: [READ_KEY] }],
        freshness: [{ eventType: made.type, within: { hours: 1 } }], attachmentTargets: [],
        withdraws: ['other/gone'],
      }),
      migrations: [{ version: '0001-init', sql: 'CREATE TABLE fixture_all (id TEXT PRIMARY KEY)' }],
      jobs: { work: { version: 1, start: { permission: READ_KEY }, payload: z.object({}), permissions: [RUN_KEY] } },
      predicates: { 'all/ready': () => undefined },
      ...operationsFor(defineOperations({}, [READ_KEY])({ 'all/read': { summary: 'Read', permission: READ_KEY, query: true, input: z.object({}), output: z.object({}), http: { method: 'GET', path: '/all' } } }))({ 'all/read': () => ({}) }),
    };
    const typed = { name: 'home', modules: [id], roles: [] };
    const full = new CloudflareScopeHost({
      scope: e.OBJECT_SCOPE, pluginScope: e.PLUGIN_SCOPE, servicePrincipals: async () => [], declaredEntitlements: { keys: ['everything'] },
      permissions: definePermissions({ modules: [everything], roles: [], scopeTypes: [typed] }),
    });
    full.registerModule(everything);
    full.registerExecutor('all/seen', made.type, async () => undefined);
    full.registerJob(id, 'other', async () => undefined);
    const bare = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, pluginScope: e.PLUGIN_SCOPE });

    const view = full.forPlugin(PLUGIN);
    const said = (host: CloudflareScopeHost, field: string) => contentOf(Reflect.get(host, field));
    const told = Object.keys(full).filter((field) => said(full, field) !== said(bare, field)).sort();
    expect(told.filter((field) => said(view, field) !== said(bare, field))).toEqual([]);
    // And everything the view empties was told here, so the line above judged it.
    expect(told).toEqual(Object.keys(view).filter((field) => field !== 'plugin').sort());
    expect(view.migrationFrontier()).toEqual({ total: 0 });
  });

  it('holds nothing of the platform: no network, no environment, no handle, and no alarm for anything it asks', async () => {
    const { s, invoke } = await pluginScope();
    // What a supervised scope hands the platform: a request for the drain, which reads no plugin's scope, and a purge for the sweeper.
    await expect(invoke('facets/request', { slug: 'acme' })).rejects.toThrow(/a plugin inside its host app asks the platform for nothing yet/);
    await invoke('bins/add', { binId: 'b1' });
    await invoke('bins/trash', { binId: 'b1' });
    await at(s).servePlugin(PLUGIN, 'wakeNow', []);
    // Its env is the constants naming the plugin, its version and where it is, never the app's.
    expect(await at(s).servePlugin(PLUGIN, 'reach', [])).toEqual({ envKeys: ['SUBSTRAT_VERTICAL', 'SUBSTRAT_VERSION_ID', 'SUBSTRAT_INSIDE_HOST'], ambientEnvKeys: [], switches: null, handle: false });
    expect(await at(s).servePlugin(PLUGIN, 'egressFetch', ['https://example.com/', {}])).toMatchObject({ error: expect.stringMatching(/not permitted to access the internet/) });
    expect(await alarmOf(s)).toBeNull();
  });

  it('is for one plugin, one tenant and one home for ever', async () => {
    const { app, t, s, invoke, provision } = await pluginScope();
    for (const other of ['notes@1', 'bins@2']) {
      await expect(provision(app.forPlugin(other))).rejects.toThrow(`this scope is for 'bins@1', not '${other}'`);
      await expect(invoke('bins/exists', { binId: 'b1' }, app.forPlugin(other))).rejects.toThrow(`this scope is for 'bins@1', not '${other}'`);
    }
    await expect(() => at(s).openPlugin(PLUGIN, tenantId.parse(ulid()))).rejects.toThrow(/for another tenant/);
    await expect(() => at(s).openPlugin(PLUGIN, t, ulid())).rejects.toThrow(/inside another home scope/);
    expect(() => app.forPlugin('bins')).toThrow(/not a plugin and its major/);
    expect(await app.forPlugin(PLUGIN).pluginStateLocal(s)).toEqual({ plugin: PLUGIN, tenantId: t, home: null, carried: 'yes', deleted: false });
    expect(await app.forPlugin(PLUGIN).facetMoveStateLocal(s)).toEqual({ class: 'plugin', registration: null });
    expect(app.forPlugin(PLUGIN).scopeObjectIdLocal(s)).toBe(e.PLUGIN_SCOPE.idFromName(s).toString());
    expect(await app.forPlugin('bins@2').facetMoveStateLocal(s)).toEqual({ class: 'none', registration: null });
  });

  it('has one form: a move, a rollback and a rollback by its own wakes are refused, asked for or withdrawn', async () => {
    // A host that has both forms, so what refuses is the plugin's scope and not a missing class.
    const app = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, supervisedScope: e.OBJECT_SCOPE, pluginScope: e.PLUGIN_SCOPE });
    const { host, s } = await pluginScope(e.PLUGIN_SCOPE, app);
    for (const call of ['moveScopeIntoFacetLocal', 'rollbackScopeFromFacetLocal', 'requestFacetMoveLocal', 'withdrawFacetMoveLocal', 'requestFacetRollbackLocal', 'withdrawFacetRollbackLocal'] as const) {
      await expect(host[call](s), call).rejects.toThrow(/has one form; nothing was asked of the app's own class/);
    }
    expect(await host.facetMoveStateLocal(s)).toEqual({ class: 'plugin', registration: null });
    // And by the class itself, whoever asks it.
    await expect(() => at(s).servePlugin(PLUGIN, 'beginSupervisedHere', [])).rejects.toThrow(/no method 'beginSupervisedHere' to serve/);
  });

  it('is never made afresh under a name the caller says exists', async () => {
    const { host, t, s } = await pluginScope();
    const again = (scope: ScopeId) => host.provisionScopeLocal({ tenantId: t, scopeId: scope, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY, existing: true });
    await again(s);
    const unknown = scopeId.parse(ulid());
    await expect(again(unknown)).rejects.toThrow(scopeNotHeldRefusal(unknown));
    expect(await host.pluginStateLocal(unknown)).toMatchObject({ plugin: null });
  });

  it('opens nothing for a scope no plugin is recorded for, or in a host without the class', async () => {
    const app = appHost(e.PLUGIN_SCOPE);
    const s = scopeId.parse(ulid());
    await expect(app.forPlugin(PLUGIN).exportScopeLocal(s)).rejects.toThrow(/no plugin is recorded/);
    expect(await app.forPlugin(PLUGIN).pluginStateLocal(s)).toEqual({ plugin: null, tenantId: null, home: null, carried: null, deleted: false });
    expect(() => appHost().forPlugin(PLUGIN)).toThrow(/needs the plugin scope class/);
  });

  it('is shut, its data kept, in a script that does not carry its plugin or carries another protocol', async () => {
    const { host, s, invoke } = await pluginScope();
    await invoke('bins/add', { binId: 'b1' });
    carry({ 'bins@2': FIRST });
    await expect(invoke('bins/exists', { binId: 'b1' })).rejects.toThrow(/this script carries no 'bins@1'/);
    expect(await host.pluginStateLocal(s)).toMatchObject({ carried: 'missing' });
    carry({ [PLUGIN]: { ...FIRST, protocol: PLUGIN_FACET_PROTOCOL + 1 } });
    await expect(invoke('bins/exists', { binId: 'b1' })).rejects.toThrow(/package it again/);
    expect(await host.pluginStateLocal(s)).toMatchObject({ carried: 'protocol' });
    carry({ [PLUGIN]: FIRST });
    expect(await invoke('bins/exists', { binId: 'b1' })).toEqual({ exists: true });
  });

  it('is deleted, its rows too, with no plugin code to run, and never opened again', async () => {
    const { host, t, s, invoke, provision } = await pluginScope();
    await invoke('bins/add', { binId: 'b1' });
    expect(await tablesOf(s)).toContain('fixture_bins');
    carry({});
    await host.deleteScopeLocal(s, t);
    await host.deleteScopeLocal(s, t);
    expect(await tablesOf(s)).not.toContain('fixture_bins');
    carry({ [PLUGIN]: FIRST });
    await expect(invoke('bins/exists', { binId: 'b1' })).rejects.toThrow(/was deleted/);
    await expect(provision()).rejects.toThrow(/was deleted/);
    expect(await host.pluginStateLocal(s)).toMatchObject({ plugin: PLUGIN, deleted: true });
  });

  it("moves to the plugin's next version over the same rows, its events naming the plugin's version", async () => {
    const { host, s, invoke } = await pluginScope();
    await invoke('facets/touch', { noteId: 'one' });
    carry({ [PLUGIN]: { ...FIRST, version: '1.1.0', digest: 'b'.repeat(64) } });
    await invoke('facets/touch', { noteId: 'two' });
    expect(await invoke('facets/count', {})).toBe(2);
    const outbox = (await host.exportScopeLocal(s)).find((table) => table.name === '_substrat_outbox')!;
    const [entity, version] = [outbox.columns.indexOf('entity_id'), outbox.columns.indexOf('version')];
    expect(Object.fromEntries(outbox.rows.map((r) => [r[entity], r[version]]))).toEqual({ one: '1.0.0', two: '1.1.0' });
  });

  it("holds the platform's calls to its signature where the script does", async () => {
    const { host, t, s, invoke } = await pluginScope(e.SIGNED_PLUGIN_SCOPE);
    const none = host.withPlatformProof(null);
    const unsigned: Record<string, () => Promise<unknown>> = {
      export: () => none.exportScopeLocal(s),
      restore: () => none.restoreScopeLocal(s, [], { tenantId: t, roles: [] } as never),
      'delete-scope': () => none.deleteScopeLocal(s, t),
      'redact-subject': () => none.redactSubjectLocal(s, 'person-1'),
      'read-subject': () => none.readSubjectLocal(s, 'person-1', {}),
    };
    expect(Object.keys(unsigned).map((r) => `/internal/plugins/${r}`).sort()).toEqual(Object.keys(PLATFORM_SIGNED_SCOPE_CALLS).filter((r) => r.startsWith('/internal/plugins/')).sort());
    for (const [route, call] of Object.entries(unsigned)) await expect(call(), route).rejects.toThrow(FOR_NOW);
    expect(await invoke('bins/exists', { binId: 'b1' })).toEqual({ exists: false });
    const about = async (route: string, subjectId = 'person-1') =>
      host.withPlatformProof(await signed(t, s, post(`/internal/plugins/${route}`, { tenantId: t, scopeId: s, home: ulid(), plugin: PLUGIN, subjectId })));
    expect(await (await about('redact-subject')).redactSubjectLocal(s, 'person-1')).toMatchObject({ events: 0 });
    expect(await (await about('read-subject')).readSubjectLocal(s, 'person-1', {})).toMatchObject({ events: [] });
    for (const route of ['redact-subject', 'read-subject']) {
      const other = await about(route, 'person-2');
      await expect(route === 'redact-subject' ? other.redactSubjectLocal(s, 'person-1') : other.readSubjectLocal(s, 'person-1', {}), route).rejects.toThrow(FINALLY);
    }
    await host.withPlatformProof(await signed(t, s, deleteCall(t, s))).deleteScopeLocal(s, t);
    expect(await host.pluginStateLocal(s)).toMatchObject({ deleted: true });
  });
});

/**
 * Plugins written here, of a few lines, so what one answers is the test's to choose. `ask` gives the value its
 * answer carries; `raw` replaces the facet's whole `fetch`, as code that does not keep to the seam would.
 */
describe("what crosses from a plugin's facet (#3535)", () => {
  async function written(code: { ask?: string; raw?: string }) {
    const text = `import { DurableObject } from 'cloudflare:workers';
      export class ScopeFacet extends DurableObject {
        constructor(ctx, env) {
          super(ctx, env);
          ${code.raw ? `return { fetch: async (request) => { ${code.raw} } };` : ''}
        }
        async supervisedCall(method, args) { return { value: await (async () => { ${code.ask ?? ''} })(), wakeAt: 1 }; }
      }`;
    const digest = ulid().toLowerCase();
    carry({ [PLUGIN]: { version: '1.0.0', digest, protocol: PLUGIN_FACET_PROTOCOL, text } });
    const stub = at(scopeId.parse(ulid()), e.TIGHT_PLUGIN_SCOPE);
    await stub.openPlugin(PLUGIN, ulid());
    return { stub, ask: async (...args: unknown[]) => await stub.servePlugin(PLUGIN, 'ask', args), invoke: async () => await stub.servePlugin(PLUGIN, 'invoke', []) };
  }

  it('carries every kind of value a scope method takes or answers, both ways', async () => {
    const values = {
      text: 'å\u2028"\\', none: null, absent: undefined, yes: true, number: -0.5, infinite: Infinity, nan: NaN, big: 2n ** 70n,
      bytes: new Uint8Array([0, 1, 255]), buffer: new Uint8Array([7, 8]).buffer, when: new Date(0), list: [1, undefined, [2]],
      tagged: { $: 'bigint', v: 'not one' }, nested: { a: { b: 'c' } },
    };
    const { ask } = await written({ ask: 'return args[0];' });
    expect(await ask(values)).toEqual(values);
  });

  it.each([
    ['a function', 'return { run() {} };'],
    ['an object that answers `then` when awaited', 'return { inner: { then(done) { done(1); } } };'],
    ['a live stub', 'return new (class extends (await import("cloudflare:workers")).RpcTarget { run() {} })();'],
  ])('carries no %s', async (_what, ask) => {
    await expect((await written({ ask })).ask()).rejects.toThrow(/not data/);
  });

  it.each([
    ['text that is no data', "return new Response('<p>');"],
    ['data of another form', "return new Response('3');"],
    ['a bigint of more digits than any row holds', `return new Response('{"value":{"value":{"$":"bigint","v":"' + '9'.repeat(65) + '"}}}');`],
    ['a tag nobody writes', `return new Response('{"value":{"value":{"$":"run"}}}');`],
  ])('drops an answer that is %s', async (_what, raw) => {
    await expect((await written({ raw })).ask()).rejects.toThrow(/not data, and its answer was dropped/);
  });

  it("drops an answer over the limit, and of an invocation's answer what would ask the host for something", async () => {
    await expect((await written({ ask: "return { result: 'x'.repeat(5_000) };" })).invoke()).rejects.toThrow(/more than 4000 bytes/);
    const asking = await written({ ask: "return { result: 1, platformRequests: 3, exported: 2, logLines: 1, jobsStarted: [{ job: 'j', runId: 'r' }] };" });
    expect(await asking.invoke()).toEqual({ result: 1, platformRequests: 0 });
  });

  it('ends a call that takes too long, whatever it waits for, and the same object answers the next', async () => {
    const { stub, ask } = await written({ ask: "if (args[0] === 'wait') await new Promise(() => {}); return (this.asked = (this.asked ?? 0) + 1);" });
    expect([await ask(), await ask()]).toEqual([1, 2]);
    await expect(ask('wait')).rejects.toThrow(/did not answer in 400 ms, and was ended/);
    // From one again: the facet was ended, not left behind.
    expect(await ask()).toBe(1);
    // A body that never ends is the same.
    const open = await written({ raw: 'return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([123])); } }));' });
    await expect(open.ask()).rejects.toThrow(/did not answer in 400 ms/);
    expect(await runInDurableObject(stub as DurableObjectStub, (_o, state) => state.storage.getAlarm())).toBeNull();
  });
});
