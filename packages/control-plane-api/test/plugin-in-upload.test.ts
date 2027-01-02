import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  PLATFORM_PLUGIN_FACET_MODULE, PLATFORM_PLUGIN_FACTS_MODULE, PLATFORM_PLUGIN_SCOPE_CLASS, PLATFORM_PLUGIN_TEXT_MODULE,
  PLUGIN_FACET_PROTOCOL, PLUGIN_SCOPE_BINDING, platformActorId, tenantId, type VerticalVersion,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { DEV_ACTOR_HEADER, pluginPairs, UNSAFE_devPlatformActorAuth, type PluginPairs, type VerticalBundle } from '../src/index.js';
import { withPlatformEntry } from '../src/platform-entry.js';

/**
 * D-84: an app's serving script is uploaded with the plugin `PLUGINS_INSIDE` names for it. Through the real push and
 * promote routes over the pure host; the runtime is a map of scripts that gives back what was uploaded to it. That the
 * script runs its plugin is `demos/todo/test/workerd-plugin-inside/`'s to show, over the same `withPlatformEntry`.
 */
describe('PLUGINS_INSIDE', () => {
  it.each([undefined, '', ' ', 'off'])('names no pair for %j', (setting) => expect(pluginPairs(setting)).toEqual({ state: 'none' }));
  it('reads pairs, each an app, its plugin and the plugin\'s major', () => {
    expect(pluginPairs('acme/todo=acme/notes@0, desk=crm@12')).toEqual({
      state: 'selected', pairs: new Map([['acme/todo', { app: 'acme/notes', major: 0 }], ['desk', { app: 'crm', major: 12 }]]),
    });
  });
  it.each(['on', 'acme/todo', 'acme/todo=acme/notes', 'acme/todo=acme/notes@1.2', 'Acme=notes@1', 'todo=todo@1', 'todo=notes@1,todo=crm@1', 'todo=notes@1,', 7])(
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
  const plane = (setting?: string) => {
    const selection = pluginPairs(setting);
    return createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), humanStaffActor: async () => staff, deployVertical,
      fetchVerticalModules: async (ref) => scripts.get(ref)!.map((m) => ({ ...m, contentType: '' })),
      platformBaseDomains: ['global.substrat.run'],
      ...(selection.state === 'selected' ? { pluginPairs: selection.pairs as PluginPairs } : {}),
    });
  };
  const role = { key: 'writer', permissions: ['note:read'], source: 'vertical' };
  const HELD = 'acme/todo=acme/notes@1';

  /** A release's own code: what says its kernel can make the class is the key it registers the maker under. */
  const CAN_HOLD = 'globalThis[Symbol.for("substrat.plugin-scope")]??=()=>class{};export default {}';
  const push = async (name: string, version: string, code: string, plugin: Record<string, string> = {}, tenant = 'acme') => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify({
      version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p', migration: 'dd9143d490485b4b64144aeafda010bb' }, migrations: [],
      registry: { permissions: [{ key: 'note:read', description: 'Read', declaredBy: [name] }], roles: [role], entityGrants: [] },
      ...(Object.keys(plugin).length > 0 ? { model: { entities: {}, plugin: true, uses: { '@substrat/identity.person@1': { operations: { resolve: { input: { type: 'object' }, output: { type: 'object' } } } } } } } : {}),
    }));
    fd.set('tenant', tenant);
    fd.set('worker.js', new Blob([code], { type: 'application/javascript+module' }), 'worker.js');
    for (const [module, text] of Object.entries(plugin)) fd.set(module, new Blob([text], { type: 'text/plain' }), module);
    const res = await plane().request(`/verticals/${name}/deploy`, { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()) as VerticalVersion;
  };
  const notes = (version: string, facet: string) =>
    push('notes', version, 'export default {}', {
      [PLATFORM_PLUGIN_FACET_MODULE]: facet,
      [PLATFORM_PLUGIN_FACTS_MODULE]: JSON.stringify({ protocol: PLUGIN_FACET_PROTOCOL, plugin: 'notes', version, roles: [role], offers: [], hostRoles: { member: ['writer'] } }),
    });
  const promote = (version: VerticalVersion, setting?: string) =>
    plane(setting).request(`/verticals/${encodeURIComponent(version.verticalSlug)}/channels/prod/promote`, {
      method: 'POST', headers: json, body: JSON.stringify({ versionId: version.id }),
    });
  /** What the last upload of the app's serving script held: its classes, what it was migrated from, the plugin's text, and the entry. */
  const uploaded = () => {
    const [ref, bundle, inPlace] = deployVertical.mock.calls.at(-1)!;
    const all = withPlatformEntry(bundle);
    const text = (name: string) => { const m = all.modules.find((x) => x.name === name); return m && new TextDecoder().decode(m.content); };
    return { ref, before: inPlace?.priorDoClasses, classes: all.doClasses, bindings: all.bindings.filter((b) => b.type !== 'plain_text').map((b) => b.name), plugin: text(PLATFORM_PLUGIN_TEXT_MODULE), entry: text(all.entry)! };
  };
  const prod = async () => (await host.admin.listChannels(staff, 'acme/todo')).find((c) => c.channel === 'prod')?.versionId;

  let todo: VerticalVersion;
  let older: VerticalVersion;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-plugin-in-upload-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: 'globex', name: 'globex' });
    older = await push('todo', '1.0.0', 'export default {}');
    todo = await push('todo', '1.1.0', CAN_HOLD);
    const first = await notes('1.0.0', 'FACET ONE');
    expect((await promote(first)).status).toBe(200);
  });
  beforeEach(() => void deployVertical.mockClear());
  afterAll(async () => {
    errors.mockRestore();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each<[string, string, () => Promise<unknown>, RegExp]>([
    ['another team\'s plugin', 'acme/todo=globex/crm@1', () => push('crm', '1.0.0', 'export default {}', {}, 'globex'), /do not belong to one team/],
    ['an app that is not registered', 'acme/todo=acme/gone@1', async () => {}, /no app 'acme\/gone' is registered/],
    ['a plugin never promoted', 'acme/todo=acme/idle@1', () => push('idle', '1.0.0', 'export default {}'), /no version in production/],
    ['another major than the setting names', 'acme/todo=acme/notes@2', async () => {}, /its version in production is 1\.0\.0/],
    ['a release that carries no plugin', 'acme/todo=acme/plain@1', async () => promote(await push('plain', '1.0.0', 'export default {}')), /carries no plugin for inside an app/],
  ])('is refused before the channel moves for %s', async (_what, setting, given, why) => {
    await given();
    deployVertical.mockClear();
    const before = await prod();
    const res = await promote(todo, setting);
    expect(res.status).toBe(409);
    const said = await res.text();
    expect(said).toMatch(why);
    expect(said).toMatch(/take the pair out of PLUGINS_INSIDE/);
    expect(await prod()).toBe(before);
    expect(deployVertical).not.toHaveBeenCalled();
  });

  it('holds none with no setting, then the plugin\'s production release, follows it, and keeps the class when the plugin is taken out', async () => {
    expect((await promote(todo)).status).toBe(200);
    expect(uploaded()).toMatchObject({ classes: ['ScopeDO'], bindings: ['SCOPE'], plugin: undefined });
    expect(uploaded().entry).not.toMatch(/substrat\.plugin/);

    expect((await promote(todo, HELD)).status).toBe(200);
    const held = uploaded();
    expect(held).toMatchObject({ classes: ['ScopeDO', PLATFORM_PLUGIN_SCOPE_CLASS], before: ['ScopeDO'], plugin: 'FACET ONE' });
    expect(held.bindings).toEqual(['SCOPE', PLUGIN_SCOPE_BINDING, 'SCOPE_LOADER']);
    expect(held.entry).toContain('"notes@1"');

    // The plugin releases: the app's own next upload, here the version it already runs, carries it.
    const second = await promote(await notes('1.2.0', 'FACET TWO'));
    expect(second.status, await second.clone().text()).toBe(200);
    deployVertical.mockClear();
    expect((await promote(todo, HELD)).status).toBe(200);
    expect(uploaded()).toMatchObject({ plugin: 'FACET TWO', before: ['ScopeDO', PLATFORM_PLUGIN_SCOPE_CLASS] });

    // The app goes back to a release from before plugins: served, its plugin shut, the class still there.
    expect((await promote(older, HELD)).status).toBe(200);
    expect(uploaded()).toMatchObject({ classes: ['ScopeDO', PLATFORM_PLUGIN_SCOPE_CLASS], plugin: undefined });
    const stopped = async () => (await host.admin.listOpsFailures(staff)).filter((f) => f.operation === 'deploy.plugin').length;
    await vi.waitFor(async () => expect(await stopped()).toBe(1));
    // And with the pair taken out of the setting, which a person did.
    expect((await promote(todo)).status).toBe(200);
    expect(uploaded()).toMatchObject({ classes: ['ScopeDO', PLATFORM_PLUGIN_SCOPE_CLASS], plugin: undefined });
    expect(await stopped()).toBe(1);
  });

  it('is refused when the plugin\'s stored bytes are not the ones it was pushed with', async () => {
    const at = (await host.admin.listChannels(staff, 'acme/notes')).find((c) => c.channel === 'prod')!.versionId;
    const ref = (await host.admin.getVersion(staff, at, 'acme/notes'))!.deploymentRef!;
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
});
