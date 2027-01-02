import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  PLATFORM_PLUGIN_FACET_MODULE, PLATFORM_PLUGIN_FACTS_MODULE, PLUGIN_FACET_PROTOCOL, platformActorId, scopeId, tenantId, type VerticalVersion,
} from '@substrat-run/contracts';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { bundleDigestOf, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalBundle, type VerticalClient } from '../src/index.js';
import { withPlatformEntry } from '../src/platform-entry.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * D-84: a plugin's release carries its module for its host's script. Through the real push, promote, environment and
 * re-upload routes over the pure host; the runtime is a map of scripts that gives back what was uploaded to it.
 */
const FACET = 'export class ScopeFacet {}';
const role = { key: 'writer', permissions: ['note:read'], source: 'vertical' };

describe('a push that carries a plugin for inside its host', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let api: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const json = { ...auth, 'content-type': 'application/json' };
  const t = tenantId.parse(ulid());
  const scripts = new Map<string, VerticalBundle['modules']>();
  const deployVertical = vi.fn(async (ref: string, bundle: VerticalBundle) => void scripts.set(ref, withPlatformEntry(bundle).modules));
  /** The stamp each script's copy was last loaded under, which an environment's move reads back. */
  const stamps = new Map<string, string | null>();
  const client = (ref: string) => ({
    ...NO_SERVICE_ACCOUNTS,
    exportScope: async () => [], exportScopeStamped: async () => ({ tables: [], loadStamp: stamps.get(ref) ?? null, revision: '0' }), databaseSize: async () => 0,
    restoreScope: async (_t: string, _s: string, _tables: unknown, opts?: { loadStamp?: string }) => (stamps.set(ref, opts?.loadStamp ?? null), { tables: 0 }),
    configureInstance: async () => undefined, listScopeTables: async () => [], deleteScope: async () => undefined,
    loadMarker: async () => ({ loadStamp: stamps.get(ref) ?? null, revision: '0' }), wipeCarriedCopy: async () => 'unfenced', keptCopy: async () => null, seatEnvironment: async () => ({}),
  }) as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-plugin-inside-'));
    host = new SqliteScopeHost({ dir });
    api = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), humanStaffActor: async () => staff, deployVertical,
      // Read back without types, as an archive may give them: a name alone says what is text.
      fetchVerticalModules: async (ref) => scripts.get(ref)!.map((m) => ({ ...m, contentType: '' })),
      resolveVerticalRef: async (ref) => client(ref), resolveVerticalVersion: async (_slug, id) => client(id), platformBaseDomains: ['global.substrat.run'],
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const facts = (over: object = {}) =>
    JSON.stringify({ protocol: PLUGIN_FACET_PROTOCOL, plugin: 'notes', version: '1.0.0', roles: [role], offers: [], hostRoles: { member: ['writer'] }, ...over });
  const push = (plugin: Record<string, string>) => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify({
      version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p', migration: 'g' },
      registry: { permissions: [{ key: 'note:read', description: 'Read', declaredBy: ['notes'] }], roles: [role], entityGrants: [] },
      model: { entities: {}, plugin: true, uses: { '@substrat/identity.person@1': { operations: { resolve: { input: { type: 'object' }, output: { type: 'object' } } } } } },
    }));
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    for (const [name, text] of Object.entries(plugin)) fd.set(name, new Blob([text], { type: 'text/plain' }), name);
    return api.request('/verticals/notes/deploy', { method: 'POST', headers: auth, body: fd });
  };
  const inside = (ref: string) => scripts.get(ref)!.filter((m) => m.name.startsWith('substrat-plugin-')).map((m) => [m.name, m.contentType]);

  it.each<[string, Record<string, string>, RegExp]>([
    ['one module without the other', { [PLATFORM_PLUGIN_FACET_MODULE]: FACET }, /without the other module/],
    ['facts that are not JSON', { [PLATFORM_PLUGIN_FACET_MODULE]: FACET, [PLATFORM_PLUGIN_FACTS_MODULE]: '{' }, /facts are not JSON/],
    ['a fact it does not know', { [PLATFORM_PLUGIN_FACET_MODULE]: FACET, [PLATFORM_PLUGIN_FACTS_MODULE]: facts({ network: true }) }, /facts do not read/],
    ['facts of another release', { [PLATFORM_PLUGIN_FACET_MODULE]: FACET, [PLATFORM_PLUGIN_FACTS_MODULE]: facts({ version: '9.0.0' }) }, /another version than the release/],
  ])('is refused for %s, with nothing uploaded', async (_what, plugin, why) => {
    deployVertical.mockClear();
    const res = await push(plugin);
    expect(res.status).toBe(422);
    expect(await res.text()).toMatch(why);
    expect(deployVertical).not.toHaveBeenCalled();
  });

  it('keeps both in the version\'s own script, inside its digest and through a re-upload, and serves the app without them', async () => {
    const both = { [PLATFORM_PLUGIN_FACET_MODULE]: FACET, [PLATFORM_PLUGIN_FACTS_MODULE]: facts() };
    const res = await push(both);
    expect(res.status, await res.clone().text()).toBe(201);
    const version = (await res.json()) as VerticalVersion;
    const at = `/verticals/${encodeURIComponent(version.verticalSlug)}`;
    const archive = (await host.admin.getVersion(staff, version.id, version.verticalSlug))!.deploymentRef!;
    const kept = [[PLATFORM_PLUGIN_FACET_MODULE, 'text/plain'], [PLATFORM_PLUGIN_FACTS_MODULE, 'text/plain']];
    expect(inside(archive)).toEqual(kept);
    expect(version.bundleDigest).toBe(await bundleDigestOf(scripts.get(archive)!));
    expect(version.bundleDigest).not.toBe(await bundleDigestOf(scripts.get(archive)!.filter((m) => m.name !== PLATFORM_PLUGIN_FACTS_MODULE)));
    // Carried, and never imported by the release's own script.
    for (const m of scripts.get(archive)!) if (!m.name.startsWith('substrat-plugin-')) expect(new TextDecoder().decode(m.content)).not.toContain('substrat-plugin-');

    const promoted = await api.request(`${at}/channels/prod/promote`, { method: 'POST', headers: json, body: JSON.stringify({ versionId: version.id, acknowledgePermissionChange: true }) });
    expect(promoted.status, await promoted.clone().text()).toBe(200);
    const serving = (await host.admin.verticalServing(staff, version.verticalSlug))!.ref;
    expect(serving).not.toBe(archive);
    expect([scripts.get(serving)!.some((m) => m.name === 'worker.js'), inside(serving)]).toEqual([true, []]);

    const stage = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: stage, vertical: version.verticalSlug, kind: 'preview', slug: previewScopeSlug(version.verticalSlug, 'staging') });
    await host.admin.activateScope(staff, t, stage);
    await host.admin.bindScopeVersion(staff, t, stage, version.id);
    // The archive is uploaded onto itself: what it holds is what the version was admitted on.
    deployVertical.mockClear();
    const again = await api.request(`${at}/version-scripts/reupload`, { method: 'POST', headers: json, body: JSON.stringify({ apply: true, scripts: [archive] }) });
    expect(again.status, await again.clone().text()).toBe(200);
    expect(deployVertical.mock.calls.map(([ref]) => ref), await again.clone().text()).toEqual([archive]);
    expect(inside(archive)).toEqual(kept);

    expect((await api.request(`${at}/environments`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'staging', tenantId: t }) })).status).toBe(201);
    deployVertical.mockClear();
    const served = await api.request(`${at}/environments/staging/serve`, { method: 'POST', headers: json, body: JSON.stringify({ versionId: version.id, tenantId: t }) });
    expect(served.status, await served.clone().text()).toBe(200);
    expect(deployVertical).toHaveBeenCalledOnce();
    expect(inside(deployVertical.mock.calls[0]![0])).toEqual([]);
  });
});
