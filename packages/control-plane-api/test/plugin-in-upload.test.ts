import { deletePlugin, installPlugin, PLUGIN_LAST_CALL_MS, removePlugin } from '../src/plugin-install.js';
import { copyPlugin, earlierPluginVersion, laterPluginVersion, loadPlugin, PLUGIN_COPY_TTL_MS, PLUGIN_LOAD_MS } from '../src/plugin-copies.js';
import { weighExport } from '../src/held-export.js';
import { createR2BackupStore } from '../src/r2-backups.js';
import type { ScopeBackupStore } from '../src/backups.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  PLATFORM_PLUGIN_FACET_MODULE, PLATFORM_PLUGIN_FACTS_MODULE, PLATFORM_PLUGIN_SCOPE_CLASS, PLATFORM_PLUGIN_TEXT_MODULE,
  PLUGIN_FACET_MAX_BYTES, PLUGIN_FACET_PROTOCOL, PLUGIN_SCOPE_BINDING, PRE_PROMOTE_COPY_REASON, platformActorId, scopeId, tenantId, type VerticalVersion,
} from '@substrat-run/contracts';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { ulid } from '@substrat-run/kernel';
import { ControlPlaneError, DEV_ACTOR_HEADER, pluginPairs, UNSAFE_devPlatformActorAuth, type PluginPairs, type VerticalBundle, type VerticalClient } from '../src/index.js';
import { pluginForUpload, SCRIPT_WITH_PLUGIN_MAX_BYTES } from '../src/plugin-in-upload.js';
import { StoreAttachRefused } from '../src/wfp.js';
import { withPlatformEntry } from '../src/platform-entry.js';

/** A module whose scope host keeps nonces, which a re-wrap asks for. */
const KEEPS_NONCES = "export default {}; globalThis[Symbol.for('substrat.scope-sweep-host')] = () => host; const host = { claimWireNonceLocal() {} }; const sql = 'CREATE TABLE _substrat_wire_nonces (nonce TEXT)';";
/** What an install asks of an app's deployment, answered as an empty scope does. */
const answers = {
  provisionInstance: async (input: { tenantId: string }) => ({ tenantId: input.tenantId }),
  reconcileInstance: async (input: { tenantId: string; scopeId?: string }) => ({ tenantId: input.tenantId, scopeId: input.scopeId }),
} as unknown as VerticalClient;
/** A script's record that lets a re-wrap upload it again, and the keys one gives it. */
const wire = {
  perDeployment: false, legacyIdentities: 1,
  record: { envelope: 1, entrySkipped: null, state: 'legacy-only', nonceStore: 1, audience: null, routerKids: [], platformKids: [], withheld: 'unconfigured', upCalls: ['email-relay'] },
} as unknown as Parameters<NonNullable<SqliteScopeHost['admin']['recordWireAuth']>>[1];
const keys = async () => ({ routerKeys: (await generateScopeStoreKeyPair()).publicKey, platformKeys: (await generateScopeStoreKeyPair()).publicKey });

describe('what the platform of today judges of a plugin\'s stored release', () => {
  const facts = { protocol: PLUGIN_FACET_PROTOCOL, plugin: 'notes', version: '1.0.0', roles: [{ key: 'writer', permissions: ['note:read'], source: 'vertical' }], offers: [], hostRoles: { member: ['writer'] } };
  const bytes = (text: string) => new TextEncoder().encode(text);
  const read = (version: Record<string, unknown>, over: { facts?: object; facet?: number; own?: number } = {}) =>
    pluginForUpload({
      actor: platformActorId.parse(ulid()),
      admin: {
        listVerticals: async () => ['todo', 'notes'].map((slug) => ({ slug, ownerTenant: 'one' })),
        listVersions: async () => [{ id: 'v', version: '1.0.0', deploymentRef: 'notes-v', admission: 'admitted', bundleDigest: 'd', ...version }],
        versionManifest: async () => '{}',
      } as never,
      fetchModules: async () => [
        { name: PLATFORM_PLUGIN_FACET_MODULE, content: new Uint8Array(over.facet ?? 1), contentType: '' },
        { name: PLATFORM_PLUGIN_FACTS_MODULE, content: bytes(JSON.stringify({ ...facts, ...over.facts })), contentType: '' },
      ],
      judge: async () => {},
    }, 'todo', { app: 'notes', version: '1.0.0' }, { modules: [{ name: 'worker.js', content: { byteLength: over.own ?? 1 } as Uint8Array, contentType: '' }] });

  it('takes one that is in order', async () => expect(await read({})).toMatchObject({ name: 'notes@1' }));
  it.each<[string, Parameters<typeof read>, RegExp]>([
    ['is not admitted', [{ admission: 'pending' }], /is not admitted/],
    ['has no digest of its bytes', [{ bundleDigest: null }], /before the platform took a digest/],
    ['speaks another protocol', [{}, { facts: { protocol: PLUGIN_FACET_PROTOCOL + 1 } }], /speaks plugin protocol/],
    ['is too large', [{}, { facet: PLUGIN_FACET_MAX_BYTES + 1 }], /over the \d+ a script may hold/],
    ['does not fit in one script with the app', [{}, { own: SCRIPT_WITH_PLUGIN_MAX_BYTES }], /bytes together/],
  ])('refuses one that %s', async (_what, given, why) => {
    await expect(read(...given)).rejects.toThrow(why);
  });
});

/**
 * D-84: an app's serving script is uploaded with the plugin `PLUGINS_INSIDE` names for it. Through the real push and
 * promote routes over the pure host; the runtime is a map of scripts that gives back what was uploaded to it. That the
 * script runs its plugin is `demos/todo/test/workerd-plugin-inside/`'s to show, over the same `withPlatformEntry`.
 */
describe('PLUGINS_INSIDE', () => {
  it.each([undefined, '', ' ', 'off'])('names no pair for %j', (setting) => expect(pluginPairs(setting)).toEqual({ state: 'none' }));
  it('reads pairs, each an app, its plugin and the plugin\'s exact version', () => {
    expect(pluginPairs('acme/todo=acme/notes@0.4.1, desk=crm@12.0.0-rc.1')).toEqual({
      state: 'selected', pairs: new Map([['acme/todo', { app: 'acme/notes', version: '0.4.1' }], ['desk', { app: 'crm', version: '12.0.0-rc.1' }]]),
    });
  });
  it.each(['on', 'acme/todo', 'acme/todo=acme/notes', 'acme/todo=acme/notes@1', 'Acme=notes@1.0.0', 'todo=todo@1.0.0', 'todo=notes@1.0.0,todo=crm@1.0.0', 'todo=notes@1.0.0,', 7])(
    'refuses %j whole', (setting) => expect(pluginPairs(setting).state).toBe('refused'),
  );
});

describe('an app\'s serving script and the plugin it holds', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const json = { ...auth, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const scripts = new Map<string, VerticalBundle['modules']>();
  const deployVertical = vi.fn(async (ref: string, bundle: VerticalBundle, _inPlace?: { priorDoClasses: readonly string[] }) => void scripts.set(ref, withPlatformEntry(bundle).modules));
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

  /** One control plane per setting, over one directory: a setting changes with a deploy of it. */
  const plane = (setting?: string, more: Partial<Parameters<typeof createControlPlaneApi>[0]> = {}) => {
    const selection = pluginPairs(setting);
    return createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), humanStaffActor: async () => staff, deployVertical,
      fetchVerticalModules: async (ref) => scripts.get(ref)!.map((m) => ({ ...m, contentType: '' })),
      platformBaseDomains: ['global.substrat.run'],
      ...(selection.state === 'selected' ? { pluginPairs: selection.pairs as PluginPairs } : {}),
      ...more,
    });
  };
  const role = { key: 'writer', permissions: ['note:read'], source: 'vertical' };
  const HELD = 'acme/todo=acme/notes@1.0.0';

  /** A release's own code: what says its kernel can make the class is the key it registers the maker under. */
  const CAN_HOLD = 'globalThis[Symbol.for("substrat.plugin-scope")]??=()=>class{};export default {}';
  const sent = async (name: string, version: string, code: string, plugin: Record<string, string> = {}, tenant = 'acme', more: Record<string, unknown> = {}) => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify({
      version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p', migration: 'dd9143d490485b4b64144aeafda010bb' }, migrations: [],
      registry: { permissions: [{ key: 'note:read', description: 'Read', declaredBy: [name] }], roles: [role], entityGrants: [] },
      ...(Object.keys(plugin).length > 0 ? { model: { entities: {}, plugin: true, uses: { '@substrat/identity.person@1': { operations: { resolve: { input: { type: 'object' }, output: { type: 'object' } } } } } } } : {}),
      ...more,
    }));
    fd.set('tenant', tenant);
    fd.set('worker.js', new Blob([code], { type: 'application/javascript+module' }), 'worker.js');
    for (const [module, text] of Object.entries(plugin)) fd.set(module, new Blob([text], { type: 'text/plain' }), module);
    return plane().request(`/verticals/${name}/deploy`, { method: 'POST', headers: auth, body: fd });
  };
  const push = async (...given: Parameters<typeof sent>) => {
    const res = await sent(...given);
    expect(res.status, await res.clone().text()).toBe(201);
    const v = (await res.json()) as VerticalVersion;
    if (v.admission !== 'admitted') await host.admin.admitVersion(staff, v.id);
    return v;
  };
  const notes = (version: string, facet: string) =>
    push('notes', version, 'export default {}', {
      [PLATFORM_PLUGIN_FACET_MODULE]: facet,
      [PLATFORM_PLUGIN_FACTS_MODULE]: JSON.stringify({ protocol: PLUGIN_FACET_PROTOCOL, plugin: 'notes', version, roles: [role], offers: [], hostRoles: { member: ['writer'] } }),
    });
  const promote = (version: VerticalVersion, setting?: string, more: Record<string, unknown> = {}) =>
    plane(setting).request(`/verticals/${encodeURIComponent(version.verticalSlug)}/channels/prod/promote`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: version.id, ...more }),
    });
  /** What the last upload of the app's serving script held: its classes, what it was migrated from, the plugin's text, and the entry. */
  const uploaded = () => {
    const [ref, bundle, inPlace] = deployVertical.mock.calls.at(-1)!;
    const all = withPlatformEntry(bundle);
    const text = (name: string) => { const m = all.modules.find((x) => x.name === name); return m && new TextDecoder().decode(m.content); };
    return { ref, before: inPlace?.priorDoClasses, classes: all.doClasses, bindings: all.bindings.filter((b) => b.type !== 'plain_text').map((b) => b.name), plugin: text(PLATFORM_PLUGIN_TEXT_MODULE), entry: text(all.entry)! };
  };
  const prod = async (app = 'acme/todo') => (await host.admin.listChannels(staff, app)).find((c) => c.channel === 'prod')?.versionId;

  let todo: VerticalVersion;
  let older: VerticalVersion;
  let candidate: VerticalVersion;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-plugin-in-upload-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: 'globex', name: 'globex' });
    older = await push('todo', '1.0.0', 'export default {}');
    todo = await push('todo', '1.1.0', CAN_HOLD);
    await notes('1.0.0', 'FACET ONE');
  });
  beforeEach(() => void deployVertical.mockClear());
  afterAll(async () => {
    errors.mockRestore();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const LOADER = { bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }, { type: 'kv_namespace', name: 'SCOPE_LOADER', namespace_id: 'k' }] };
  it.each<[string, string, () => Promise<unknown>, RegExp]>([
    ['another team\'s plugin', 'acme/todo=globex/crm@1.0.0', () => push('crm', '1.0.0', 'export default {}', {}, 'globex'), /do not belong to one team/],
    ['an app that is not registered', 'acme/todo=acme/gone@1.0.0', async () => {}, /no app 'acme\/gone' is registered/],
    ['a version never pushed', 'acme/todo=acme/notes@1.0.9', async () => {}, /the plugin has no such version/],
    ['a release that carries no plugin', 'acme/todo=acme/plain@1.0.0', () => push('plain', '1.0.0', 'export default {}'), /carries no plugin for inside an app/],
    ['an app that binds the loader\'s name itself', 'acme/todo=acme/notes@1.0.0', async () => { candidate = await push('todo', '1.1.1', CAN_HOLD, {}, 'acme', LOADER); }, /binds 'SCOPE_LOADER' itself/],
  ])('is refused before the channel moves for %s', async (_what, setting, given, why) => {
    candidate = todo;
    await given();
    deployVertical.mockClear();
    const before = await prod();
    const res = await promote(candidate, setting);
    expect(res.status).toBe(409);
    const said = await res.text();
    expect(said).toMatch(why);
    expect(said).toMatch(/take the pair out of PLUGINS_INSIDE/);
    expect(await prod()).toBe(before);
    expect(deployVertical).not.toHaveBeenCalled();
  });

  it('holds none with no setting, then the plugin\'s named version, whatever its app releases, and keeps the class when the plugin is taken out', async () => {
    expect((await promote(todo)).status).toBe(200);
    expect(uploaded()).toMatchObject({ classes: ['ScopeDO'], bindings: ['SCOPE'], plugin: undefined });
    expect(uploaded().entry).not.toMatch(/substrat\.plugin/);

    expect((await promote(todo, HELD)).status).toBe(200);
    const held = uploaded();
    expect(held).toMatchObject({ classes: ['ScopeDO', PLATFORM_PLUGIN_SCOPE_CLASS], before: ['ScopeDO'], plugin: 'FACET ONE' });
    expect(held.bindings).toEqual(['SCOPE', PLUGIN_SCOPE_BINDING, 'SCOPE_LOADER']);
    expect(held.entry).toContain('"notes@1"');

    // The plugin's app releases on, into another major: the app steps back and forth with the version staff named.
    await notes('1.2.0', 'FACET TWO');
    expect((await promote(await notes('2.0.0', 'FACET THREE'))).status).toBe(200);
    const back = await push('todo', '1.1.2', `${CAN_HOLD}//`);
    for (const release of [back, todo]) {
      expect((await promote(release, HELD)).status).toBe(200);
      expect(uploaded()).toMatchObject({ plugin: 'FACET ONE' });
    }
    // Staff name another: the app's own next upload, here the version it already runs, carries it.
    expect((await promote(todo, 'acme/todo=acme/notes@1.2.0')).status).toBe(200);
    expect(uploaded()).toMatchObject({ plugin: 'FACET TWO', before: ['ScopeDO', PLATFORM_PLUGIN_SCOPE_CLASS] });

    // The app goes back to a release from before plugins: served, its plugin shut, the class still there.
    expect((await promote(older, HELD)).status).toBe(200);
    expect(uploaded()).toMatchObject({ classes: ['ScopeDO', PLATFORM_PLUGIN_SCOPE_CLASS], plugin: undefined });
    const stopped = async () => (await host.admin.listOpsFailures(staff)).filter((f) => f.operation === 'deploy.plugin').length;
    await vi.waitFor(async () => expect(await stopped()).toBe(1));
    // And with the pair taken out of the setting, which a person did.
    expect((await promote(todo)).status).toBe(200);
    expect(uploaded()).toMatchObject({ classes: ['ScopeDO', PLATFORM_PLUGIN_SCOPE_CLASS], plugin: undefined });
    expect(uploaded().bindings).not.toContain('SCOPE_LOADER');
    expect(await stopped()).toBe(1);

    // A release the platform puts no entry in front of could not keep the class.
    const bare = await push('todo', '1.1.3', 'const l = { substrat: "invocation" };export default {}');
    deployVertical.mockClear();
    const refused = await promote(bare);
    expect([refused.status, await refused.text()]).toEqual([422, expect.stringMatching(new RegExp(`the platform keeps .*${PLATFORM_PLUGIN_SCOPE_CLASS}.* on the script`))]);
    expect([await prod(), deployVertical.mock.calls.length]).toEqual([todo.id, 0]);
  });

  it('keeps the plugin\'s own app from being deleted while a pair names it', async () => {
    const away = (setting?: string) => plane(setting).request('/verticals/acme%2Fspare', { method: 'DELETE', headers: auth });
    await push('spare', '1.0.0', 'export default {}');
    const res = await away('acme/todo=acme/spare@1.0.0');
    expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(/the plugin 'acme\/todo' is uploaded with/)]);
    expect((await away()).status).toBe(200);
  });

  it('is never given the class\'s name by an app\'s own push', async () => {
    const res = await sent('todo', '1.9.0', CAN_HOLD, {}, 'acme', { doClasses: ['ScopeDO', PLATFORM_PLUGIN_SCOPE_CLASS] });
    expect([res.status, await res.text()]).toEqual([403, expect.stringContaining(`the class '${PLATFORM_PLUGIN_SCOPE_CLASS}' is the platform's`)]);
  });

  it('stays in its major once the script has held a plugin, and an earlier major\'s script gets none', async () => {
    const SHELF = 'acme/shelf=acme/notes@1.0.0';
    const one = await push('shelf', '1.0.0', CAN_HOLD);
    await host.admin.setVerticalListed(staff, 'acme/shelf', true);
    expect((await promote(one)).status).toBe(200);
    const two = await push('shelf', '2.0.0', CAN_HOLD);
    const moved = async (v: VerticalVersion, setting?: string) => { const res = await promote(v, setting); return [res.status, await res.text()]; };
    expect(await moved(two, SHELF)).toEqual([409, expect.stringMatching(/holds a plugin, and this release starts a new major/)]);
    expect((await promote(two)).status).toBe(200);

    const within = await push('shelf', '1.0.1', CAN_HOLD);
    expect((await promote(within, SHELF, { earlierMajor: 1 })).status).toBe(200);
    expect(uploaded()).toMatchObject({ classes: ['ScopeDO'], plugin: undefined });

    // The current major takes it, and then the next major is refused with the pair taken out too.
    expect((await promote(two, SHELF)).status).toBe(200);
    expect(uploaded()).toMatchObject({ plugin: 'FACET ONE' });
    const three = await push('shelf', '3.0.0', CAN_HOLD);
    // The older major's script has none, so what the current one's would refuse is nothing to it.
    const clash = await push('shelf', '1.0.2', CAN_HOLD, {}, 'acme', LOADER);
    expect((await promote(clash, 'acme/shelf=acme/notes@1.0.9', { earlierMajor: 1 })).status).toBe(200);
    deployVertical.mockClear();
    expect(await moved(three)).toEqual([409, expect.stringMatching(/has held a plugin, and this release starts a new major/)]);
    expect([await prod('acme/shelf'), deployVertical.mock.calls.length]).toEqual([two.id, 0]);
  });

  it('is not given its first plugin by an upload that only repairs the script, and keeps the one it holds', async () => {
    const DESK = 'acme/desk=acme/notes@1.0.0';
    const v = await push('desk', '1.0.0', `${CAN_HOLD};${KEEPS_NONCES.replace('export default {};', '')}`, {}, 'acme', { tenantStores: [{ binding: 'DB', kind: 'relational' }] });
    expect((await promote(v)).status).toBe(200);
    /** An install whose store cannot be written into the script's settings, so the script is uploaded again. */
    const attach = async (setting: string) => {
      const scope = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: scope, vertical: 'acme/desk' } as never);
      deployVertical.mockClear();
      const res = await plane(setting, { patchScriptBindings: async (ref) => { throw new StoreAttachRefused(ref, ['X']); }, resolveVertical: async () => answers, resolveVerticalRef: async () => answers })
        .request('/verticals/acme%2Fdesk/instances', { method: 'POST', headers: json, body: JSON.stringify({ tenantId: t, scopeId: scope, owner: ulid(), slug: scope.toLowerCase(), name: 'Desk' }) });
      expect(res.status, await res.clone().text()).toBe(201);
      expect(deployVertical).toHaveBeenCalledOnce();
    };
    const rewrapped = async (setting: string) => {
      await host.admin.recordWireAuth!(staff, { ...wire, verticalSlug: 'acme/desk', deploymentRef: uploaded().ref, versionId: v.id, recordedAt: new Date().toISOString() });
      deployVertical.mockClear();
      return (await plane(setting, { versionRewrap: 'on', wireUpload: await keys() }).request('/verticals/acme%2Fdesk/rewrap', { method: 'POST', headers: json, body: '{"apply":true}' })).json();
    };
    const rewrap = async (setting: string) => {
      expect(await rewrapped(setting)).toMatchObject({ scripts: expect.arrayContaining([expect.objectContaining({ action: 'rewrapped' })]) });
      expect(deployVertical).toHaveBeenCalledOnce();
    };
    for (const again of [attach, rewrap]) {
      await again(DESK);
      expect(uploaded()).toMatchObject({ classes: ['ScopeDO'], plugin: undefined });
    }
    expect((await promote(v, DESK)).status).toBe(200);
    for (const again of [attach, rewrap]) {
      await again(DESK);
      expect(uploaded()).toMatchObject({ classes: ['ScopeDO', PLATFORM_PLUGIN_SCOPE_CLASS], plugin: 'FACET ONE' });
    }

    // Nor does it change the version under data: that is a promote's, which copies it first.
    const [scope] = await host.admin.listScopes(staff, { vertical: 'acme/desk' });
    const held = { plugin: 'notes@1', scopeId: scopeId.parse(ulid()), app: 'acme/desk', contracts: ['@acme/notes@1'], resolve: 'desk/who', state: 'removed' as const, version: '0.9.0' };
    await host.admin.activateScope(staff, t, scope!.id);
    await host.admin.recordScopePlugin(staff, t, scope!.id, 'notes@1', null, held);
    expect(await rewrapped(DESK)).toMatchObject({ scripts: expect.arrayContaining([expect.objectContaining({ action: 'failed', reason: expect.stringMatching(/was last used at 0\.9\.0: only a promote changes that/) })]) });
    expect(deployVertical).not.toHaveBeenCalled();
  });

  it('is refused when the plugin\'s stored bytes are not the ones it was pushed with', async () => {
    const ref = (await host.admin.listVersions(staff, 'acme/notes')).find((v) => v.version === '1.0.0')!.deploymentRef!;
    const stored = scripts.get(ref)!;
    scripts.set(ref, stored.map((m) => (m.name === PLATFORM_PLUGIN_FACET_MODULE ? { ...m, content: new TextEncoder().encode('OTHER') } : m)));
    try {
      const res = await promote(todo, HELD);
      expect(res.status).toBe(409);
      expect(await res.text()).toMatch(/not the ones the control plane stored/);
      expect(deployVertical).not.toHaveBeenCalled();
    } finally {
      scripts.set(ref, stored);
    }
  });

  describe('installed in a home scope', () => {
    const PAD = '@acme/pad@1';
    const ROW = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false };
    const ASKS = { type: 'object', properties: {}, additionalProperties: false };
    const [WHO, LIST] = [{ input: { type: 'object' }, output: { type: 'object' } }, { input: ASKS, output: ROW }];
    const BOARD = 'acme/board=acme/pad@1.0.0';
    const registry = (offers: object[]) => ({ permissions: [{ key: 'note:read', description: 'Read', declaredBy: ['pad'] }], roles: [role], entityGrants: [], ...(offers.length ? { offers } : {}) });
    const pad = (version: string) => push('pad', version, 'export default {}', {
      [PLATFORM_PLUGIN_FACET_MODULE]: 'PAD',
      [PLATFORM_PLUGIN_FACTS_MODULE]: JSON.stringify({
        protocol: PLUGIN_FACET_PROTOCOL, plugin: 'pad', version, roles: [role], hostRoles: { member: ['writer'] },
        offers: [{ contract: PAD, operations: { list: { operation: 'pad/list', output: ROW } }, permissions: ['note:read'] }],
      }),
    }, 'acme', {
      registry: registry([{ contract: PAD, operations: ['list'], permissions: ['note:read'], declaredBy: ['pad'] }]),
      model: { entities: {}, plugin: true, uses: { '@substrat/identity.person@1': { operations: { resolve: WHO } } }, offers: { [PAD]: { operations: { list: { operation: 'pad/list', ...LIST } } } } },
    });
    const board = (version: string, row: object = ROW) => push('board', version, `${CAN_HOLD}//${version}`, {}, 'acme', {
      model: { entities: {}, uses: { [PAD]: { operations: { list: { input: ASKS, output: row } } } }, offers: { '@substrat/identity.person@1': { operations: { resolve: { operation: 'board/who', ...WHO } } } } },
    });

    /** The app's own side: one plugin scope, as its object holds it, and what the app was asked, in order. */
    const there = { plugin: null as string | null, carried: 'yes', deleted: false };
    const asked: [string, unknown][] = [];
    let down = false;
    /** How far the control plane's clock is ahead: what waits for a load's time moves it. */
    let ahead = 0;
    const app = {
      ...answers,
      pluginState: async () => ({ ...there }),
      provisionPlugin: async (at: { plugin: string }, _installed: unknown, opts: unknown) => {
        if (down) throw new Error('the app is down');
        asked.push(['install', opts]);
        there.plugin = at.plugin;
      },
      removePlugin: async () => (asked.push(['remove', null]), { marker: { loadStamp: null, revision: '1' } }),
      deletePluginScope: async () => { asked.push(['delete', null]); there.deleted = true; },
    } as unknown as VerticalClient;
    const home = scopeId.parse(ulid());
    const call = async (path: string, body?: object, setting = BOARD, scopeBackups?: ScopeBackupStore) => {
      const res = await plane(setting, { resolveVertical: async () => app, resolveVerticalRef: async () => app, platformCopyClock: () => Date.now() + ahead, ...(scopeBackups ? { scopeBackups } : {}) }).request(`/tenants/${t}/scopes/${home}/${path}`, {
        method: body ? 'POST' : 'GET', headers: json, ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as any, };
    };
    const recorded = async () => (await host.admin.scopePlugins(staff, t, home)).map((p) => [p.plugin, p.state]);
    const PAD_ONE = { plugin: 'pad@1', version: '1.0.0' };
    const gone = (at: string) => ({ plugin: 'pad@1', scopeId: at, withoutCopy: `pad@1 ${at}` });

    let runs: VerticalVersion;
    beforeAll(async () => {
      await pad('1.0.0');
      runs = await board('1.0.0');
      expect((await promote(runs, BOARD)).status).toBe(200);
      await host.provisionScope(staff, { tenantId: t, scopeId: home, vertical: 'acme/board' } as never);
      await host.admin.activateScope(staff, t, home);
      await host.admin.bindScopeVersion(staff, t, home, runs.id);
      await host.admin.setScopeServingRef(staff, t, home, uploaded().ref);
    });

    it('is what staff reviewed, finished by the same call when the app was down, and out only step by step', async () => {
      const { offer } = (await call('plugins')).body;
      expect(offer).toEqual({ ...PAD_ONE, app: 'acme/pad', roles: [expect.objectContaining(role)], hostRoles: { member: ['writer'] }, contracts: [PAD], resolve: 'board/who', problems: [] });
      for (const other of [{ ...PAD_ONE, version: '1.0.1' }, { ...PAD_ONE, plugin: 'pad@2' }]) expect((await call('plugins', other)).status).toBe(409);
      expect((await call('plugins', PAD_ONE, 'off')).status, 'no pair names the app').toBe(409);
      expect([await recorded(), asked]).toEqual([[], []]);

      down = true;
      expect((await call('plugins', PAD_ONE)).status).toBeGreaterThanOrEqual(500);
      down = false;
      expect(await recorded(), 'known before the app was asked').toEqual([['pad@1', 'installing']]);
      const first = (await host.admin.scopePlugins(staff, t, home)).map(({ run: _, ...p }) => ({ ...p, state: 'installed', version: '1.0.0' }));
      expect(first).toEqual([{ plugin: 'pad@1', scopeId: expect.any(String), app: 'acme/board', contracts: [PAD], resolve: 'board/who', state: 'installed', version: '1.0.0' }]);
      // It gave no answer, so it may still be at it.
      expect((await call('plugins', PAD_ONE)).status).toBe(409);
      ahead += PLUGIN_LAST_CALL_MS;
      expect(await call('plugins', PAD_ONE)).toEqual({ status: 201, body: first[0] });
      expect(asked).toEqual([['install', { version: '1.0.0' }]]);

      expect((await call('plugins/delete-data', gone(first[0]!.scopeId))).status, 'it still runs').toBe(409);
      expect((await call('plugins/remove', { plugin: 'pad@1' })).body).toEqual({ ...first[0], state: 'removed' });
      // Back in, with the scope and the data it had.
      expect((await call('plugins', PAD_ONE)).body).toEqual(first[0]);
      expect(asked.at(-1)).toEqual(['install', { version: '1.0.0', existing: true }]);
    });

    it('goes with every reconcile of the app, and holds the app where it is', async () => {
      const sentTo = vi.spyOn(app as unknown as { reconcileInstance(i: object): Promise<unknown> }, 'reconcileInstance');
      expect((await call('provision', {})).status).toBe(200);
      expect(sentTo.mock.calls[0]![0]).toMatchObject({ plugins: [{ plugin: 'pad@1', state: 'installed' }] });

      // Another major of the plugin would shut the one that runs.
      await pad('2.0.0');
      const major = await promote(runs, 'acme/board=acme/pad@2.0.0');
      expect([major.status, await major.text()]).toEqual([409, expect.stringMatching(/runs 'pad@1', which that version would shut/)]);

      await host.admin.archiveScope(staff, t, home);
      const reap = await call('reap', { backup: false });
      expect([reap.status, reap.body]).toEqual([409, expect.objectContaining({ reason: 'plugin_inside' })]);
      await host.admin.unarchiveScope(staff, t, home);
    });

    it('is never passed over in silence by what does not reach its data yet, nor met half way', async () => {
      // Another scope of the tenant's, which a teardown must not take on its way to the refusal.
      const other = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: other, vertical: 'acme/board', kind: 'preview', forkedFrom: home, forkedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() } as never);
      const inside = { status: 409, body: expect.objectContaining({ reason: 'plugin_inside' }) };
      const tenant = async (path: string, init: RequestInit) => {
        const res = await plane(BOARD).request(`/tenants/${t}/${path}`, { headers: json, ...init });
        return { status: res.status, body: await res.json() };
      };
      expect(await tenant('export', {})).toEqual(inside);
      expect((await tenant('delete', { method: 'POST', body: '{}' })).status).toBe(200);
      expect(await tenant('reap', { method: 'POST', body: '{}' })).toEqual(inside);
      expect((await host.admin.getScopeRecord(staff, t, other))!.status).not.toBe('reaped');
      expect((await tenant('status', { method: 'PATCH', body: JSON.stringify({ status: 'active' }) })).status).toBe(200);
    });

    it("is asked for a person's erasure and for what it holds of them, taken out or not, and neither is done without it", async () => {
      const [{ scopeId: held }] = (await host.admin.scopePlugins(staff, t, home)) as [{ scopeId: string }];
      const who = ulid();
      const at = { tenantId: t, home, plugin: 'pad@1', scopeId: held };
      const counts = { events: 1, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } };
      const page = { events: [], records: [], unreachedEntities: [], hookEntities: [], nextCursor: null };
      const of: unknown[] = [];
      let shut = true;
      Object.assign(app, {
        signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
        redactSubject: async (scope: string, _who: string, { inside }: { inside?: unknown } = {}) => {
          of.push(inside ?? scope);
          if (inside && shut) throw new ControlPlaneError(503, 'the script carries no pad@1');
          return counts;
        },
        readSubject: async (scope: string, _who: string, _page: unknown, inside?: unknown) => {
          of.push(inside ?? scope);
          return page;
        },
      });
      expect((await call(`subjects/${who}/access`, { reference: 'case 1', requesterVerified: true })).status).toBe(200);
      expect(of.splice(0)).toEqual([home, at]);

      expect((await call(`subjects/${who}/shred`, {})).status, 'owed while the plugin does not answer').toBe(202);
      shut = false;
      of.length = 0;
      await call('plugins/remove', { plugin: 'pad@1' });
      const erased = await call(`subjects/${who}/shred`, {});
      expect([erased.status, of.slice(0, 2)], 'the app, which lets the person in no more, and then the plugin').toEqual([200, [home, at]]);
      expect((await call('plugins', PAD_ONE)).status).toBe(201);
    });

    it('has a scope no other door knows', async () => {
      const [{ scopeId: inside }] = (await host.admin.scopePlugins(staff, t, home)) as [{ scopeId: string }];
      const api = plane(BOARD, { resolveVertical: async () => app, resolveVerticalRef: async () => app });
      const paths = [...new Set(api.routes.filter((r) => r.method === 'GET' && r.path.startsWith('/tenants/:tenantId/scopes/:scopeId')).map((r) => r.path))];
      expect(paths.length).toBeGreaterThan(40);
      const [rest, never] = [ulid(), ulid()];
      const ask = async (path: string, scope: string) => {
        const res = await api.request(path.replace(':tenantId', t).replace(':scopeId', scope).replace(/:[A-Za-z]+/g, rest), { headers: json });
        return [path, res.status, (await res.text()).replaceAll(scope, '<scope>')];
      };
      // Each answers it as an id nothing ever had.
      for (const path of paths) expect(await ask(path, inside)).toEqual(await ask(path, never));
    });

    it('is listed when what it would be cannot be read', async () => {
      const { status, body } = await call('plugins', undefined, 'acme/board=acme/pad@9.9.9');
      expect([status, body.plugins.map((p: { plugin: string }) => p.plugin), body.offer]).toEqual([200, ['pad@1'], { error: expect.stringMatching(/9\.9\.9/) }]);
    });

    it.each([
      // what was there, what stops half way, the record then, and what the removal after it asks the app
      ['an install', null, 'install', 'installing', ['remove']],
      ['an install the app never heard of', null, 'unborn', 'installing', []],
      ['an install over one taken out', 'removed', 'install', 'installing', ['remove']],
      // Recorded first: a reconcile would otherwise open again what the record still calls installed.
      ['a removal', 'installed', 'remove', 'removed', ['remove']],
    ] as const)('has a record from which %s that stopped is finished or undone', async (_what, was, stops, then, next) => {
      const scope = { ...(await host.admin.getScopeRecord(staff, t, home))!, id: scopeId.parse(ulid()) };
      await host.provisionScope(staff, { tenantId: t, scopeId: scope.id, vertical: 'acme/board' } as never);
      const offer = { ...PAD_ONE, app: 'acme/pad', roles: [], hostRoles: {}, contracts: [PAD], resolve: 'board/who', problems: [] };
      let later = 0;
      const [inside, calls] = [{ born: false, deleted: false }, [] as string[]];
      let failing: string | null = null;
      const step = (name: string, done: () => void) => async () => {
        if (name === 'install' && failing !== 'unborn') inside.born = true;
        if (failing === name || (failing === 'unborn' && name === 'install')) throw new Error('the app stopped');
        calls.push(name);
        done();
      };
      const at = {
        admin: host.admin, actor: staff, scope, now: () => Date.now() + later,
        app: {
          pluginState: async () => ({ plugin: inside.born ? 'pad@1' : null, deleted: inside.deleted }),
          provisionPlugin: step('install', () => {}),
          removePlugin: step('remove', () => {}),
          deletePluginScope: step('delete', () => { inside.deleted = true; }),
        } as never,
      };
      if (was) await installPlugin(at, offer);
      if (was === 'removed') await removePlugin(at, 'pad@1');
      const before = (await host.admin.scopePlugins(staff, t, scope.id))[0];

      failing = stops;
      await expect(stops === 'remove' ? removePlugin(at, 'pad@1') : installPlugin(at, offer)).rejects.toThrow('the app stopped');
      const [held] = await host.admin.scopePlugins(staff, t, scope.id);
      expect([held!.state, held!.scopeId]).toEqual([then, before?.scopeId ?? held!.scopeId]);
      // Whatever its state, it holds the scope.
      await expect(host.admin.recordScopeScriptCopy(staff, t, scope.id, 'another-script', ulid(), { role: 'destination' })).rejects.toThrow(/'pad@1'/);
      await expect(host.admin.beginScopeScriptReap(staff, t, scope.id)).rejects.toThrow(/'pad@1'/);

      failing = null;
      calls.length = 0;
      later = PLUGIN_LAST_CALL_MS;
      await removePlugin(at, 'pad@1');
      expect(calls).toEqual(next);
      await deletePlugin(at, 'pad@1', held!.scopeId, async () => ({ noCopy: 'none' }));
      expect(await host.admin.scopePlugins(staff, t, scope.id)).toEqual([]);
    });

    it('is copied before its data is deleted, and a copy loaded back opens it only once everybody erased since is erased again', async () => {
      const [{ scopeId: held }] = (await host.admin.scopePlugins(staff, t, home)) as [{ scopeId: string }];
      const store = createR2BackupStore(fakeBucket().bucket);
      const at = (path: string, body?: object) => call(path, body, BOARD, store);
      const rows = (text: string) => [{ name: 'pads', ddl: 'CREATE TABLE pads (text TEXT)', columns: ['text'], rows: [[text]] }];
      let data = rows('first');
      let version = '1.0.0';
      let erases = true;
      const did = (from = 0) => asked.slice(from).map(([what]) => what);
      Object.assign(app, {
        pluginState: async (of: { scopeId: string }) => (of.scopeId === held || there.plugin === of.scopeId ? { ...there, plugin: 'pad@1' } : { plugin: null, carried: 'yes', deleted: false }),
        provisionPlugin: async (of: { scopeId: string }, _installed: unknown, opts: unknown) => (asked.push(['install', opts]), Object.assign(there, { plugin: of.scopeId, deleted: false })),
        exportPlugin: async () => (asked.push(['export', null]), { version, tables: data }),
        restorePlugin: async (_at: unknown, tables: typeof data, source: string) => (asked.push(['restore', source]), (data = tables)),
        redactSubject: async (_scope: string, who: string) => {
          if (!erases) throw new ControlPlaneError(503, 'not now');
          asked.push(['erase', who]);
        },
      });
      await at('plugins/remove', { plugin: 'pad@1' });
      const [PAD_DATA, none] = [{ plugin: 'pad@1', scopeId: held }, (await call('plugins/delete-data', { plugin: 'pad@1', scopeId: held }))];
      expect([none.status, none.body.reason, there.deleted], 'nowhere to keep a copy').toEqual([409, 'plugin_no_copy', false]);

      let from = asked.length;
      const { copy } = (await at('plugins/delete-data', PAD_DATA)).body;
      expect(copy).toMatchObject({ scopeId: held, inside: { home, plugin: 'pad@1', version: '1.0.0' }, expiresAt: expect.any(String) });
      expect(Date.parse(copy.expiresAt) - Date.parse(copy.capturedAt)).toBe(PLUGIN_COPY_TTL_MS);
      expect([did(from), await recorded()]).toEqual([['export', 'delete'], []]);
      expect((await at('plugins/copies?plugin=pad@1')).body).toEqual({ copies: [copy] });
      data = rows('gone');

      // Erased while only the copy holds them, and the plugin does not answer at first.
      const who = ulid();
      await host.admin.shredSubject(staff, t, home, who as never);
      const load = { plugin: 'pad@1', capturedAt: copy.capturedAt };
      erases = false;
      from = asked.length;
      expect((await at('plugins/load', load)).status).toBeGreaterThanOrEqual(500);
      expect(did(from), 'shut, whatever landed').toEqual(['install', 'remove', 'restore']);
      expect(await recorded()).toEqual([['pad@1', 'loading']]);
      // No answer, so the app may still be at it: neither another load nor a deletion starts before that run's time is over.
      const { scopeId: loadedIn } = (await host.admin.scopePlugins(staff, t, home))[0]!;
      for (const [path, body] of [['load', load], ['delete-data', { plugin: 'pad@1', scopeId: loadedIn }]] as const) {
        expect(await at(`plugins/${path}`, body), path).toMatchObject({ status: 409, body: { detail: expect.stringMatching(/is being loaded here, or its last call was not answered: try again after/) } });
      }
      ahead += PLUGIN_LOAD_MS;
      for (const [path, body] of [['plugins', PAD_ONE], ['plugins/remove', { plugin: 'pad@1' }]] as const) expect((await at(path, body)).status, path).toBe(409);
      const sentTo = vi.spyOn(app as unknown as { reconcileInstance(i: object): Promise<unknown> }, 'reconcileInstance');
      expect((await at('provision', {})).status).toBe(200);
      expect((sentTo.mock.calls.at(-1)![0] as { plugins: object[] }).plugins).toEqual([expect.objectContaining({ plugin: 'pad@1', state: 'removed' })]);

      erases = true;
      from = asked.length;
      const loaded = await at('plugins/load', load);
      expect([loaded.status, loaded.body.loaded.state, loaded.body.before]).toEqual([200, 'installed', undefined]);
      const order = did(from);
      expect(order.slice(0, 2)).toEqual(['remove', 'restore']);
      expect(order.at(-1), 'everybody first').toBe('install');
      expect(asked.slice(from)).toContainEqual(['erase', who]);
      expect(asked.slice(from)).toContainEqual(['restore', held]);
      expect(data).toEqual(rows('first'));
      expect((await at('plugins/load', load)).status, 'it is installed').toBe(409);

      // Data of a later version is copied at that version, and the script of this one does not take it.
      await at('plugins/remove', { plugin: 'pad@1' });
      version = '1.0.1';
      expect((await at('plugins/load', load)).body.detail).toMatch(/the app's script carries it at 1\.0\.1, not 1\.0\.0/);
      const newest = (await at('plugins/copies?plugin=pad@1')).body.copies[0];
      expect((await at('plugins/load', { ...load, capturedAt: newest.capturedAt })).body.detail).toMatch(/taken at 1\.0\.1, and the app carries 1\.0\.0/);
      expect(await recorded()).toEqual([['pad@1', 'removed']]);

      // A load that stopped can be given up with its data, which is a copy's already.
      [version, erases] = ['1.0.0', false];
      expect((await at('plugins/load', load)).status).toBeGreaterThanOrEqual(500);
      ahead += PLUGIN_LOAD_MS;
      from = asked.length;
      const given = (await host.admin.scopePlugins(staff, t, home))[0]!.scopeId;
      expect((await at('plugins/delete-data', { plugin: 'pad@1', scopeId: given })).body).toEqual({ deleted: 'pad@1', copy: null });
      expect([did(from), await recorded()]).toEqual([['remove', 'delete'], []]);
      expect((await at('plugins', PAD_ONE)).status).toBe(201);
    });

    /** A home scope of its own, the one plugin store of it, and a call to it as staff make one. */
    const aside = async () => {
      const scope = { ...(await host.admin.getScopeRecord(staff, t, home))!, id: scopeId.parse(ulid()) };
      await host.provisionScope(staff, { tenantId: t, scopeId: scope.id, vertical: 'acme/board' } as never);
      const offer = { ...PAD_ONE, app: 'acme/pad', roles: [], hostRoles: {}, contracts: [PAD], resolve: 'board/who', problems: [] };
      const store = { data: 'none', revision: 0, born: false, open: false, deleted: false };
      const copies = {
        admin: host.admin, sealer: { seal: async (x: unknown) => x, open: async (x: unknown) => x } as never,
        store: { get: async ({ capturedAt }: { capturedAt: string }) => ({
          inside: { home: scope.id, plugin: 'pad@1', version: '1.0.0' }, entries: 1, header: { scopeId: ulid() },
          entry: async () => ({ kind: 'page', tables: [{ name: 'pads', ddl: 'CREATE TABLE pads (text TEXT)', columns: ['text'], rows: [[capturedAt]] }] }),
        }) } as never,
      };
      const clock = { now: Date.now() };
      /** The app's side. `before` runs on the way of one of its calls, and a restore is then held to the marker, as a store holds it. */
      const call = (before: (what: 'state' | 'provision' | 'restore') => Promise<void> = async () => {}, over: object = {}) => ({
        admin: host.admin, actor: staff, scope, now: () => clock.now,
        app: {
          pluginState: async () => { const said = { plugin: store.born ? 'pad@1' : null, deleted: store.deleted }; await before('state'); return said; },
          provisionPlugin: async (_at: unknown, _i: unknown, { existing }: { existing?: true }) => {
            await before('provision');
            Object.assign(store, { born: true, open: existing === true || !store.born, revision: store.revision + 1 });
          },
          removePlugin: async () => (Object.assign(store, { open: false }), { marker: { loadStamp: null, revision: String(store.revision) } }),
          deletePluginScope: async () => void (store.deleted = true),
          restorePlugin: async (_at: unknown, tables: { rows: string[][] }[], _source: string, expected: { revision: string }) => {
            await before('restore');
            if (expected.revision !== String(store.revision)) throw new ControlPlaneError(412, 'changed since it was read');
            Object.assign(store, { data: tables[0]!.rows[0]![0]!, revision: store.revision + 1 });
          },
          ...over,
        } as never,
      });
      return { scope, clock, copies, offer, store, call };
    };
    /** Holds one of the app's calls on its way until it is let go. */
    const gate = (of: string) => {
      let [go, reached] = [() => {}, () => {}];
      const [open, waits] = [new Promise<void>((done) => (go = done)), new Promise<void>((done) => (reached = done))];
      return { go: () => go(), waits, before: async (what: string) => { if (what === of) { reached(); await open; } } };
    };
    const noCopy = async () => ({ noCopy: 'none' });

    it('is installed by one call at a time, and neither removed nor deleted beside it, whichever came first', async () => {
      const { scope, offer, call } = await aside();
      const entry = async () => (await host.admin.scopePlugins(staff, t, scope.id))[0];
      const provision = gate('provision');
      const first = installPlugin(call(provision.before), offer);
      await provision.waits;
      const installing = (await entry())!;
      for (const beside of [() => installPlugin(call(), offer), () => removePlugin(call(), 'pad@1'), () => deletePlugin(call(), 'pad@1', installing.scopeId, noCopy)]) {
        await expect(beside()).rejects.toThrow(/'pad@1' is being installed here/);
      }
      expect(await entry(), 'nothing written by any').toEqual(installing);
      provision.go();
      const installed = await first;
      expect(await entry()).toEqual(installed);

      // The same again on one installed already: a removal beside it would end with the record saying removed, and the plugin open.
      const repeat = gate('provision');
      const second = installPlugin(call(repeat.before), offer);
      await repeat.waits;
      await expect(removePlugin(call(), 'pad@1')).rejects.toThrow(/is being installed here/);
      expect(await entry(), 'a reconcile keeps it in').toEqual({ ...installed, run: expect.any(Object) });
      repeat.go();
      expect(await second).toEqual(installed);
      await expect(installPlugin(call(async (what) => { if (what === 'provision') throw new ControlPlaneError(409, 'no'); }), offer)).rejects.toThrow('no');
      expect(await entry(), 'installed still').toEqual(installed);

      // One the app refused gives its time back; one it did not answer keeps it until it is over.
      const other = await aside();
      const held = async () => (await host.admin.scopePlugins(staff, t, other.scope.id))[0];
      const failing = (e: Error) => installPlugin(other.call(async (what) => { if (what === 'provision') throw e; }), other.offer);
      await expect(failing(new ControlPlaneError(409, 'no'))).rejects.toThrow('no');
      expect([(await held())!.state, (await held())!.run]).toEqual(['installing', undefined]);
      await expect(failing(new ControlPlaneError(504, 'no answer'))).rejects.toThrow('no answer');
      await expect(removePlugin(other.call(), 'pad@1')).rejects.toThrow(/is being installed here/);
      other.clock.now += PLUGIN_LAST_CALL_MS;
      await removePlugin(other.call(), 'pad@1');
      expect((await held())!.run).toBeUndefined();

      // The deletion first: it found nothing made, and an install began before it cleared the record. The record is the install's.
      const state = gate('state');
      const deletion = deletePlugin(other.call(state.before), 'pad@1', (await held())!.scopeId, noCopy).then(() => null, (e: Error) => e);
      await state.waits;
      await installPlugin(other.call(), other.offer);
      state.go();
      expect(await deletion).toMatchObject({ code: 'conflict' });
      expect([(await held())!.state, other.store.open, other.store.deleted]).toEqual(['installed', true, false]);
    });

    it.each([
      // What ends the erasure after the opening, and whether the record still holds the run's time.
      ['the app does not answer it', 503, true],
      ['the time is over', null, false],
      ['the app refuses it, and does not answer the removal', 409, true],
    ] as const)('is shut again when somebody erased meanwhile could not be erased after the opening: %s', async (_what, status, waits) => {
      const { scope, clock, copies, offer, store, call } = await aside();
      const admin = { ...copies.admin, scopeErasureEpoch: host.admin.scopeErasureEpoch, bumpScopeErasureEpoch: host.admin.bumpScopeErasureEpoch, listShreddedSubjects: async () => ({ subjects: store.open ? [ulid()] : [], nextCursor: null }) } as never;
      const redactSubject = vi.fn(async () => { throw new ControlPlaneError(status ?? 500, 'not now'); });
      let opened = false;
      const at = call(async (what) => {
        if (what !== 'provision' || !store.born) return;
        opened = true;
        if (status === null) clock.now += PLUGIN_LOAD_MS - PLUGIN_LAST_CALL_MS + 1;
      }, { redactSubject });
      const { removePlugin: remove } = at.app as { removePlugin: () => Promise<unknown> };
      // Done there, and its answer lost.
      if (status === 409) Object.assign(at.app as object, { removePlugin: async () => { const said = await remove(); if (opened) throw new ControlPlaneError(504, 'no answer'); return said; } });
      await expect(loadPlugin(at, offer, 'first', { ...copies, admin })).rejects.toThrow(status === null ? /it took too long/ : 'not now');
      const [record] = await host.admin.scopePlugins(staff, t, scope.id);
      expect([opened, store.open, record!.state, record!.run !== undefined, redactSubject.mock.calls.length]).toEqual([true, false, 'loading', waits, status === null ? 0 : 1]);
      clock.now += PLUGIN_LOAD_MS;
      await deletePlugin(call(), 'pad@1', record!.scopeId, noCopy);
    });

    it.each([
      // When the first load's copy lands, and how the second then ends.
      ['after the second opened the plugin', 200, 'installed'],
      ['before the second asked for its own', 412, 'loading'],
    ] as const)('is loaded by one call at a time, and the first one\'s copy, landing late %s, changes nothing the second did not see', async (when, status, state) => {
      const { scope, clock, copies, offer, store, call } = await aside();
      let held: (() => void) | undefined;
      let reached = () => {};
      const waits = new Promise<void>((done) => (reached = done));
      const first = loadPlugin(call(async (what) => { if (what === 'restore') { reached(); await new Promise<void>((go) => (held = go)); } }), offer, 'first', copies).then(() => null, (e: Error) => e);
      await waits;
      const [loading] = await host.admin.scopePlugins(staff, t, scope.id);
      const second = (before: () => Promise<void> = async () => {}) => loadPlugin(call(async (what) => { if (what === 'restore') await before(); }), offer, 'second', copies);
      await expect(second()).rejects.toThrow(/is being loaded here/);
      await expect(deletePlugin(call(), 'pad@1', loading!.scopeId, noCopy)).rejects.toThrow(/is being loaded here/);
      expect(await host.admin.scopePlugins(staff, t, scope.id), 'nothing written by either').toEqual([loading]);

      clock.now += PLUGIN_LOAD_MS;
      const lands = async () => { held!(); await first; };
      const ended = await second(when.startsWith('before') ? lands : undefined).then(() => 200, (e: ControlPlaneError) => e.status);
      await lands();
      // The first never goes on to open what it loaded: its time is over.
      expect(String(await first)).toMatch(status === 200 ? /changed since it was read/ : /it took too long/);
      const [record] = await host.admin.scopePlugins(staff, t, scope.id);
      expect([ended, record!.state, record!.run, store.open, store.data]).toEqual([status, state, undefined, status === 200, status === 200 ? 'second' : 'first']);
      // And whatever landed, the next load ends it.
      if (status !== 200) await second();
      expect([store.data, store.open]).toEqual(['second', true]);
    });

    it('has its data copied before a promote brings another version of it, and only then', async () => {
      await pad('1.1.0');
      const NEXT = 'acme/board=acme/pad@1.1.0';
      const { bucket, objects } = fakeBucket();
      const store = createR2BackupStore(bucket);
      let uploadedAtCopy: number | undefined;
      const data = [{ name: 'pads', ddl: 'CREATE TABLE pads (text TEXT)', columns: ['text'], rows: [['kept']] }];
      Object.assign(app, { exportPlugin: async () => ((uploadedAtCopy = deployVertical.mock.calls.length), { version: '1.0.0', tables: data }) });
      const release = async (scopeBackups?: ScopeBackupStore, more: object = {}, over: object = {}) => {
        deployVertical.mockClear();
        const res = await plane(NEXT, { resolveVertical: async () => app, resolveVerticalRef: async () => app, ...(scopeBackups ? { scopeBackups } : {}), ...over })
          .request('/verticals/acme%2Fboard/channels/prod/promote', { method: 'POST', headers: json, body: JSON.stringify({ versionId: runs.id, ...more }) });
        return { status: res.status, body: (await res.json()) as any, uploads: deployVertical.mock.calls.length };
      };
      const version = async () => (await host.admin.scopePlugins(staff, t, home))[0]!.version;

      expect(await release()).toMatchObject({ status: 412, uploads: 0, body: { reason: PRE_PROMOTE_COPY_REASON, scopeId: home, detail: expect.stringMatching(/brings 'pad@1' at 1\.1\.0.*could not be copied \(this control plane has no place for a copy\)/) } });
      expect(await release(store, {}, { platformCopyBudget: { ms: 0, pages: 1 } })).toMatchObject({ status: 412, uploads: 0, body: { detail: expect.stringMatching(/did not fit/) } });
      expect([await version(), objects.size]).toEqual(['1.0.0', 0]);

      expect(await release(store)).toMatchObject({ status: 200, uploads: 1 });
      expect([await version(), uploadedAtCopy, uploaded().plugin]).toEqual(['1.1.0', 0, 'PAD']);
      const copies = await store.list({ tenantId: t, scopeId: home, inside: 'pad@1' });
      expect(copies.map((b) => b.inside!.version)).toEqual(['1.0.0']);
      expect(await store.list({ tenantId: t, scopeId: home }), "none of the app's own").toEqual([]);

      // The same version again opens nothing anew, so it needs no store either.
      expect(await release()).toMatchObject({ status: 200, uploads: 1 });
      // Back to the one before, without a copy: a person's word.
      const [held] = await host.admin.scopePlugins(staff, t, home);
      await host.admin.recordScopePlugin(staff, t, home, 'pad@1', held!, { ...held!, version: '1.0.0' });
      const { review } = (await (await plane(NEXT).request(`/verticals/acme%2Fboard/versions/${runs.id}/migrations?base=${runs.id}`, { headers: json })).json()) as any;
      expect(await release(undefined, { acknowledge: { withoutCopy: true, review } })).toMatchObject({ status: 200, uploads: 1 });
      expect(await version()).toBe('1.1.0');

      // Never an older version over the data of a newer one, copied or not.
      const [newer] = await host.admin.scopePlugins(staff, t, home);
      await host.admin.recordScopePlugin(staff, t, home, 'pad@1', newer!, { ...newer!, version: '1.2.0' });
      expect(await release(store)).toMatchObject({ status: 409, uploads: 0, body: { detail: expect.stringMatching(/last used at 1\.2\.0, and 1\.1\.0 is an older version, .*: name 1\.2\.0 or a later one/) } });

      // Another team's install: its own team's word is not enough, and staff name it with a reason, recorded with the promote.
      await host.admin.recordScopePlugin(staff, t, home, 'pad@1', { ...newer!, version: '1.2.0' }, newer!);
      const [theirs, other] = [scopeId.parse(ulid()), (await host.admin.listTenants(staff)).find((x) => x.slug === 'globex')!.id];
      await host.provisionScope(staff, { tenantId: other, scopeId: theirs, vertical: 'acme/board' } as never);
      await host.admin.activateScope(staff, other, theirs);
      const inTheirs = { ...newer!, scopeId: scopeId.parse(ulid()), version: '1.0.0' };
      await host.admin.recordScopePlugin(staff, other, theirs, 'pad@1', null, inTheirs);
      const state = vi.spyOn(app, 'pluginState').mockResolvedValue({ plugin: 'pad@1', carried: 'yes', deleted: false });
      const reason = 'a fix that cannot wait';
      const waived = (scope: string) => ({ acknowledge: { pluginNoCopy: [{ scopeId: scope, reason }, { scopeId: ulid(), reason: 'unused' }], review } });
      expect(await release(undefined, { acknowledge: { withoutCopy: true, review } })).toMatchObject({ status: 412, uploads: 0, body: { scopeId: theirs, detail: expect.stringMatching(/name the install and the reason in acknowledge\.pluginNoCopy: the new version then opens the data with no copy of it/) } });
      expect(await release(undefined, waived(home)), 'another install').toMatchObject({ status: 412, uploads: 0 });
      const team = { authenticate: async () => null, authenticateBuilder: async () => ({ actor: staff, tenantId: t, tenantSlug: 'acme' }) };
      expect(await release(undefined, waived(theirs), team)).toMatchObject({ status: 403, uploads: 0 });
      expect(await release(undefined, waived(theirs))).toMatchObject({ status: 200, uploads: 1 });
      const said = (await host.admin.auditLog(staff, {})).filter((e) => JSON.stringify(e).includes(reason));
      expect(said.map((e) => JSON.stringify(e).includes('unused'))).toEqual([false]);
      const [now] = await host.admin.scopePlugins(staff, other, theirs);
      expect(now!.version).toBe('1.1.0');
      await host.admin.recordScopePlugin(staff, other, theirs, 'pad@1', now!, null);
      state.mockRestore();
    });

    it("is in a team's export and in its scope's, masked as the app's own rows are, and no such file lacks it in silence", async () => {
      const people = (name: string) => [{ name, ddl: `CREATE TABLE ${name} (email TEXT)`, columns: ['email'], rows: [['anna@example.com']] }];
      let reads = true;
      Object.assign(app, {
        exportScope: async () => people('boards'),
        exportScopeStamped: async () => ({ tables: people('boards') }),
        exportPlugin: async () => {
          if (!reads) throw new ControlPlaneError(503, 'the script carries no pad@1');
          return { version: '1.1.0', tables: people('pads') };
        },
      });
      const of = async (path: string) => {
        const res = await plane(BOARD, { resolveVertical: async () => app, resolveVerticalRef: async () => app }).request(`/tenants/${t}/${path}`, { headers: json });
        return { status: res.status, body: (await res.json()) as any };
      };
      const [held] = await host.admin.scopePlugins(staff, t, home);
      const inside = { home, plugin: 'pad@1', version: '1.1.0' };
      const email = (dump: any, table: string) => dump.tables.find((x: { name: string }) => x.name === table).rows[0][0];

      const team = await of('export');
      expect(team.status, JSON.stringify(team.body).slice(0, 400)).toBe(200);
      const at = team.body.data.findIndex((d: { scopeId: string }) => d.scopeId === home);
      const [own, plugin] = team.body.data.slice(at, at + 2);
      expect([own.inside, plugin.inside, plugin.scopeId]).toEqual([undefined, inside, held!.scopeId]);
      expect(email(plugin, 'pads')).toBe(email(own, 'boards'));
      expect(email(plugin, 'pads')).not.toBe('anna@example.com');

      // Taken out, it still holds the data.
      await call('plugins/remove', { plugin: 'pad@1' });
      const full = await of(`scopes/${home}/export?full=true`);
      expect([full.status, full.body.plugins.map((p: any) => [p.inside, email(p, 'pads')])]).toEqual([200, [[inside, 'anna@example.com']]]);
      const loaded = await call('restore', full.body.plugins[0]);
      expect([loaded.status, loaded.body.detail]).toEqual([422, expect.stringMatching(/the data of the plugin 'pad@1', not of an app/)]);

      reads = false;
      for (const path of ['export', `scopes/${home}/export`]) expect((await of(path)).status, path).toBe(503);
      reads = true;
      const [removed] = await host.admin.scopePlugins(staff, t, home);
      await host.admin.recordScopePlugin(staff, t, home, 'pad@1', removed!, { ...removed!, state: 'loading', copy: 'x' });
      expect((await of('export')).body.detail, 'it may hold a person who was erased').toMatch(/is being loaded/);
      await host.admin.recordScopePlugin(staff, t, home, 'pad@1', { ...removed!, state: 'loading', copy: 'x' }, removed!);

      expect(() => weighExport({ bytes: 0, max: 15 }, people('pads'), 'x')).toThrow(/too large/);
      expect(() => weighExport({ bytes: 0, max: 16 }, people('pads'), 'x')).not.toThrow();
    });

    it('has no copy of an app pinned to a jurisdiction', async () => {
      const scope = { ...(await host.admin.getScopeRecord(staff, t, home))!, jurisdiction: 'eu' } as never;
      const exportPlugin = vi.fn();
      await expect(copyPlugin({ admin: host.admin, actor: staff, scope, app: { exportPlugin } as never }, {} as never, { store: {} as never, sealer: {} as never, admin: host.admin })).rejects.toThrow(/pinned to 'eu'/);
      expect(exportPlugin).not.toHaveBeenCalled();
    });

    it.each([['1.2.0', '1.10.0', true], ['1.10.0', '1.2.0', false], ['1.2.0-rc.2', '1.2.0-rc.10', true], ['1.2.0-rc.1', '1.2.0', true], ['1.2.0', '1.2.0-rc.1', false], ['1.2.0+a', '1.2.0', false]])('holds %s as earlier than %s: %s', (a, b, earlier) => {
      expect(earlierPluginVersion(a, b)).toBe(earlier);
    });

    it.each([['1.2.0', '1.2.0', false], ['1.2.0', '1.10.0', false], ['1.10.0', '1.2.0', true], ['1.2.0-a', '1.2.0', true], ['x', '1.2.0', true]])('holds %s as later than %s: %s', (a, b, later) => {
      expect(laterPluginVersion(a, b)).toBe(later);
    });

    it('leaves the scope free once its data is deleted, and is not put into an app that reads another shape', async () => {
      await call('plugins/remove', { plugin: 'pad@1' });
      const [{ scopeId: held }] = (await host.admin.scopePlugins(staff, t, home)) as [{ scopeId: string }];
      for (const short of [{ plugin: 'pad@1', scopeId: held, withoutCopy: 'pad@1' }, { plugin: 'pad@1', withoutCopy: `pad@1 ${held}` }]) {
        expect((await call('plugins/delete-data', short)).status, 'both are named twice').toBe(400);
      }
      expect((await call('plugins/delete-data', gone(ulid()))).status).toBe(404);
      const noCopy = expect.stringMatching(/no place for a copy/);
      expect((await call('plugins/delete-data', gone(held))).body).toEqual({ deleted: 'pad@1', copy: null, noCopy });
      // And the admin log says it, with the deletion.
      expect((await host.admin.auditLog(staff, { scopeId: home, action: 'recordScopePlugin' })).filter((e) => e.after === null).map((e) => (e.before as { noCopy?: string }).noCopy)).toContainEqual(noCopy);
      expect([await recorded(), asked.slice(-2).map(([what]) => what)]).toEqual([[], ['remove', 'delete']]);

      const reads = await board('1.1.0', { ...ROW, properties: { id: { type: 'number' } } });
      expect((await promote(reads, BOARD)).status).toBe(200);
      const { offer } = (await call('plugins')).body;
      expect(offer.problems).toEqual([expect.stringMatching(/what the app uses of @acme\/pad@1 is not what the plugin offers: list\./)]);
      expect((await call('plugins', PAD_ONE)).status).toBe(409);
      expect(await recorded()).toEqual([]);
    });
  });
});
