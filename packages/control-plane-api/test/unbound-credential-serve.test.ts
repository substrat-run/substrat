import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, tenantId, type VerticalVersion } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CREDENTIAL_UNBOUND_REASON, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalBundle } from '../src/index.js';

/**
 * D-81: a version whose connector's secret field names no host (`sentTo`) was pushed before a push
 * refused one (#3633). A promote refuses it before anything moves, with nothing set: the switch that
 * once held this refusal is gone, so leaving a setting out cannot serve one again. Through the real deploy and
 * promote routes over the pure host; the pre-#3633 push is stood in for by dropping `sentTo` from
 * the manifest the host stored, since no push today can store one.
 */
const SOURCE = 'export default { fetch() { return new Response("ok") } }';

describe('a serve of a version whose credential is bound to no host (D-81)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let api: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff };
  const deployVertical = vi.fn(async (_ref: string, _bundle: VerticalBundle) => {});

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-unbound-serve-'));
    host = new SqliteScopeHost({ dir });
    const common = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical,
      fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode(SOURCE), contentType: 'application/javascript+module' }],
    };
    // No option names this refusal: the API as any control plane builds it refuses.
    api = createControlPlaneApi(common);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A tenant's app with one version whose connector binds `token` as `sentTo` says, then stored without it when `unbound`. */
  const pushed = async (sentTo: { hosts: string[] }, unbound: boolean): Promise<VerticalVersion> => {
    const workspace = `ws-${ulid().toLowerCase()}`;
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: workspace, name: workspace });
    const connector = {
      provider: 'acme.box', label: 'Box', description: 'A document box.',
      fields: [{ key: 'token', label: 'Token', secret: true, sentTo }, { key: 'account', label: 'Account', secret: false }],
      grants: [], events: [], sweeps: true, binds: false, dispatches: false,
    };
    const fd = new FormData();
    fd.set('manifest', JSON.stringify({
      version: '0.1.0',
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
      registry: { permissions: [], roles: [], entityGrants: [], connectors: [{ provider: 'acme.box', grants: [] }] },
      connectors: [connector],
      outbound: ['box.example'],
    }));
    fd.set('tenant', workspace);
    fd.set('worker.js', new Blob([SOURCE], { type: 'application/javascript+module' }), 'worker.js');
    const res = await api.request(`/verticals/app-${ulid().toLowerCase()}/deploy`, { method: 'POST', headers: auth, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    const version = (await res.json()) as VerticalVersion;
    if (unbound) {
      const db = (host as unknown as { directory: { prepare(q: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } } }).directory;
      const { manifest_json } = db.prepare('SELECT manifest_json FROM vertical_versions WHERE id = ?').get(version.id) as { manifest_json: string };
      const manifest = JSON.parse(manifest_json) as { connectors: { fields: { sentTo?: unknown }[] }[] };
      for (const f of manifest.connectors[0]!.fields) delete f.sentTo;
      db.prepare('UPDATE vertical_versions SET manifest_json = ? WHERE id = ?').run(JSON.stringify(manifest), version.id);
    }
    return version;
  };
  const promote = (v: VerticalVersion) =>
    api.request(`/verticals/${encodeURIComponent(v.verticalSlug)}/channels/prod/promote`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ versionId: v.id }),
    });
  const prodOf = async (slug: string) =>
    (await host.admin.listChannels(staff, slug)).find((ch) => ch.channel === 'prod')?.versionId ?? null;

  it('refuses it before anything moves, naming the connector and field', async () => {
    const v = await pushed({ hosts: ['box.example'] }, true);
    deployVertical.mockClear();
    const refused = await promote(v);
    expect(refused.status).toBe(409);
    const body = (await refused.json()) as { code?: string; reason?: string; error?: string };
    expect(body).toMatchObject({ code: 'conflict', reason: CREDENTIAL_UNBOUND_REASON });
    expect(body.error).toContain(`version ${v.id} declares a connector whose secret field names no host it may be sent to: acme.box (token)`);
    expect(deployVertical).not.toHaveBeenCalled();
    expect(await prodOf(v.verticalSlug)).toBeNull();
  });

  it('refuses a version whose stored connectors cannot be read, rather than passing it unjudged', async () => {
    const v = await pushed({ hosts: ['box.example'] }, false);
    const db = (host as unknown as { directory: { prepare(q: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } } }).directory;
    const { manifest_json } = db.prepare('SELECT manifest_json FROM vertical_versions WHERE id = ?').get(v.id) as { manifest_json: string };
    db.prepare('UPDATE vertical_versions SET manifest_json = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(manifest_json), connectors: 'unreadable' }), v.id);
    deployVertical.mockClear();
    const refused = await promote(v);
    // Refused before anything moves, naming the field; an earlier read of the manifest may be the one that says so.
    expect([400, 409]).toContain(refused.status);
    expect(JSON.stringify(await refused.json())).toContain('connectors');
    expect(deployVertical).not.toHaveBeenCalled();
    expect(await prodOf(v.verticalSlug)).toBeNull();
  });

  it('serves a version whose secret field is bound to no host on purpose (`hosts: []`, sent nowhere)', async () => {
    const v = await pushed({ hosts: [] }, false);
    deployVertical.mockClear();
    const served = await promote(v);
    expect(served.status, await served.clone().text()).toBe(200);
    expect(deployVertical).toHaveBeenCalledTimes(1);
  });
});
