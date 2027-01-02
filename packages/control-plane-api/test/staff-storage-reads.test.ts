import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { erasureCountsOf, erasuresCountedSince, storageOnRecordOf } from '../src/erasure-counts.js';
import { declaredStorageOf } from '../src/uncarried-state.js';
import { heldVersion } from './held-manifest.js';

/** What staff read before a change to what an erasure answers: a version's declared storage, and the erasures counted. */
describe('staff reads of storage and of erasures', () => {
  const staff = platformActorId.parse(ulid());
  const BUILDER = 'x-test-builder';
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const [T, U] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
  let dir: string;
  let host: SqliteScopeHost;

  const apiOf = (erasureStatusLog?: { page: number; pages: number }) => createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    authenticateBuilder: (req: Request) =>
      req.headers.get(BUILDER) === T ? { actor: platformActorId.parse(ulid()), tenantId: T, tenantSlug: 'acme' } : null,
    ...(erasureStatusLog ? { erasureStatusLog } : {}),
  });
  const publish = async (manifestJson: string) => {
    const id = ulid();
    await host.admin.publishVersion(staff, await heldVersion({
      id, verticalSlug: 'docs', version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p',
      migrationDigest: 'g', deploymentRef: `docs-${id.toLowerCase()}`, manifestJson,
    }));
    return id;
  };
  const provision = async (tenant: TenantId, vertical: string): Promise<ScopeId> => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: id, vertical });
    return id;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-staff-storage-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: T, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: U, slug: 'tenant-a', name: 'Tenant A' });
    for (const slug of ['docs', 'crm']) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: T });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers a version's classes and bindings by name and type, and nothing else they carry", async () => {
    const app = apiOf();
    const read = async (id: string) => (await app.request(`/verticals/docs/versions/${id}/storage`, { headers: asStaff })).json();
    const full = await publish(JSON.stringify({
      doClasses: ['ScopeDO', 'GoneDO'],
      bindings: [
        { type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' },
        { type: 'durable_object_namespace', name: 'PEER', class_name: 'OtherDO', script_name: 'another' },
        { type: 'd1', name: 'DB', id: 'the-database-id' },
        { type: 'plain_text', name: 'GREETING', text: 'a-value' },
      ],
    }));
    expect(await read(full)).toEqual({ storage: {
      kind: 'storage',
      classes: ['GoneDO', 'ScopeDO'],
      bindings: [
        { name: 'SCOPE', type: 'durable_object_namespace', className: 'ScopeDO' },
        { name: 'PEER', type: 'durable_object_namespace', className: 'OtherDO', script: 'another' },
        { name: 'DB', type: 'd1' },
        { name: 'GREETING', type: 'plain_text' },
      ],
    } });
    // A manifest from before the field, and none kept. The fixture gives every version it publishes a binding.
    for (const old of ['{}', null]) expect(declaredStorageOf(old)).toEqual({ kind: 'not-on-record' });
    expect(await read(await publish(JSON.stringify({ bindings: [{ type: 'd1' }] })))).toEqual({ storage: { kind: 'unreadable' } });
    expect((await app.request(`/verticals/docs/versions/${full}/storage`, { headers: { [BUILDER]: T } })).status).toBe(403);
  });

  it("counts an app's versions in use, now or before, whose declared storage is not on record", async () => {
    const slug = 'kept';
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: T });
    const versions: string[] = [];
    // One pushed before manifests named their bindings, then two that do, and one never put to use.
    for (const full of [false, true, true, false]) {
      const id = ulid();
      const version = await heldVersion({
        id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p',
        migrationDigest: 'g', deploymentRef: `kept-${id.toLowerCase()}`, manifestJson: '{}',
      });
      const { bindings: _, ...bare } = JSON.parse(version.manifestJson!) as Record<string, unknown>;
      await host.admin.publishVersion(staff, full ? version : { ...version, manifestJson: JSON.stringify(bare) });
      await host.admin.admitVersion(staff, id);
      versions.push(id);
    }
    for (const id of versions.slice(0, 3)) await host.admin.promoteVersion(staff, slug, 'prod', id);
    const read = async (log?: { page: number; pages: number }) => (await apiOf(log).request(`/verticals/${slug}/storage-on-record`, { headers: asStaff })).json();
    expect(await read()).toEqual({ versions: 3, notOnRecord: 1, complete: true });
    expect(await read({ page: 1, pages: 2 })).toEqual({ versions: 2, notOnRecord: 0, complete: false });
    // Each source on its own: the channel's history, the promotes in the log, an install's own version.
    const app = { slug };
    const none = { rows: [], complete: true };
    expect(await storageOnRecordOf(host.admin, staff, app, none, 10)).toEqual({ versions: 3, notOnRecord: 1, complete: true });
    expect(await storageOnRecordOf(host.admin, staff, app, none, 2)).toEqual({ versions: 2, notOnRecord: 0, complete: false });
    const rows = await host.admin.auditLog(staff, { vertical: slug, action: 'promoteVersion' });
    const noHistory = { listScopes: async () => [], listStoredChannelHistory: async () => [], versionManifest: host.admin.versionManifest.bind(host.admin) } as never;
    expect(await storageOnRecordOf(noHistory, staff, app, { rows, complete: true }, 10)).toMatchObject({ versions: 3 });
    const installs = { ...(noHistory as object), listScopes: async () => [{ verticalVersionId: versions[3] }] } as never;
    expect(await storageOnRecordOf(installs, staff, app, none, 10)).toEqual({ versions: 1, notOnRecord: 1, complete: true });
    // An install that names no version runs the served one; with none served, its version is not known.
    const unnamed = { ...(noHistory as object), listScopes: async () => [{ verticalVersionId: null }] } as never;
    expect(await storageOnRecordOf(unnamed, staff, app, none, 10)).toEqual({ versions: 0, notOnRecord: 0, complete: false });
    expect(await storageOnRecordOf(unnamed, staff, { slug, servingVersionId: versions[1]! }, none, 10)).toEqual({ versions: 1, notOnRecord: 0, complete: true });
    // A team's app: an install of the team under the short name may be of it, and another team's is not.
    const of = (ownerTenant: typeof T) => storageOnRecordOf(host.admin, staff, { slug: 'acme/short', ownerTenant }, none, 10);
    await provision(T, 'short');
    expect([(await of(T)).complete, (await of(U)).complete]).toEqual([false, true]);
    expect((await apiOf().request(`/verticals/${slug}/storage-on-record`, { headers: { [BUILDER]: T } })).status).toBe(403);
  });

  it('says from when it counts: the log, its window or the cap, whichever is the latest', () => {
    const [jan, feb, mar] = ['2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z'];
    const rows = [{ at: mar! }, { at: feb! }];
    expect(erasuresCountedSince({ rows, complete: true }, jan, undefined)).toBe(jan);
    expect(erasuresCountedSince({ rows, complete: true }, jan, feb)).toBe(feb);
    expect(erasuresCountedSince({ rows, complete: true }, mar, feb)).toBe(mar);
    expect(erasuresCountedSince({ rows, complete: false }, jan, undefined)).toBe(feb);
    expect(erasuresCountedSince({ rows: [], complete: true }, undefined, undefined)).toBeNull();
  });

  it('counts the erasures per team and app, each person once a scope, and names nobody', async () => {
    const [docs, docs2, crm] = [await provision(T, 'docs'), await provision(U, 'docs'), await provision(T, 'crm')];
    const [one, two] = [dataSubjectId.parse(ulid()), dataSubjectId.parse(ulid())];
    await host.admin.shredSubject(staff, T, docs, one);
    await host.admin.shredSubject(staff, T, docs, one);
    await host.admin.shredSubject(staff, T, docs, two);
    // Landed once and owed again is owed: it is not finished there.
    await host.admin.holdOwedErasure!(staff, T, docs, two, null);
    await host.admin.holdOwedErasure!(staff, T, crm, one, null);
    await host.admin.shredSubject(staff, U, docs2, one);

    const res = await apiOf().request('/subject-erasures/counts', { headers: asStaff });
    const text = await res.text();
    const { counts, complete, since } = JSON.parse(text) as { counts: { tenantId: string; vertical: string }[]; complete: boolean; since: string };
    expect(complete).toBe(true);
    expect(since).toBe((await host.admin.auditLog(staff, { order: 'asc', limit: 1 }))[0]!.at);
    expect(counts).toHaveLength(3);
    expect(counts).toEqual(expect.arrayContaining([
      { tenantId: T, vertical: 'docs', landed: 1, owed: 1 },
      { tenantId: T, vertical: 'crm', landed: 0, owed: 1 },
      { tenantId: U, vertical: 'docs', landed: 1, owed: 0 },
    ]));
    for (const id of [one, two, docs, docs2, crm]) expect(text).not.toContain(id);

    // Owed rows past what was read may be anybody's, so a receipt is then not counted as landed.
    const receipts = await host.admin.auditLog(staff, { tenantId: U, action: 'shredSubject' });
    expect(erasureCountsOf(receipts, [], [], true)).toMatchObject([{ landed: 1, owed: 0 }]);
    expect(erasureCountsOf(receipts, [], [], false)).toEqual([]);

    // A read that stopped at its cap says so.
    expect(await (await apiOf({ page: 2, pages: 1 }).request('/subject-erasures/counts', { headers: asStaff })).json()).toMatchObject({ complete: false });
    expect((await apiOf().request('/subject-erasures/counts', { headers: { [BUILDER]: T } })).status).toBe(403);
  });
});
