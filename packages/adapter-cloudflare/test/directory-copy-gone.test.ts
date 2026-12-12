import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { CUTOVER_TABLES } from '../src/directory-cutover.js';
import { mirrorOwnerRowsSql } from '../src/directory-mirror.js';
import { computeRouteReadModelEntry, RouteReadModelPublisher, type RouteKvWriter, type RouteSourceRead } from '../src/route-read-model-publisher.js';
import { routeKvKey } from '../src/route-read-model.js';
import { insertOf, NOW, seed } from './directory-split-fixture.js';

/**
 * K-68 step 3f: once a tenant is cut over with every family, nothing it asks of the directory needs the
 * directory's copy of its rows, so the owner can drop that copy. The copy is deleted here the way the drop
 * will delete it, and every one-tenant read answers as it did, and every one-tenant write lands in the
 * tenant's object. What still reads the copy across tenants (the fleet lists, a route by hostname) is
 * not asked here: that moves to the registry before any copy is dropped.
 */
const directoryOf = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`copy-gone-${ulid()}`));
type Directory = ReturnType<typeof directoryOf>;

/** Backfilled, compared, and the dual-write drained, so the tenant may be cut over. */
async function verified(directory: Directory): Promise<void> {
  for (let i = 0; i < 50 && (await directory.settleDirectoryBackfill())?.length !== 0; i++) await new Promise((r) => setTimeout(r, 10));
  for (let i = 0; i < 50; i++) {
    await directory.settleDirectoryVerify();
    const status = await directory.directoryVerifyStatus();
    if (status.enabled && status.phase === 'done') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await directory.settleDirectoryMirror();
}

const auditOf = (tenantId: string, action: string) => ({
  id: ulid(), actor: 'staff:test', action, tenantId, scopeId: null, vertical: null, before: null, after: null, at: NOW,
});

describe('directory cut-over, the copy dropped (K-68 step 3f)', () => {
  it('a tenant cut over with every family reads and writes the same once the directory’s copy of it is gone', async () => {
    const directory = directoryOf();
    const w = await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      const w = seed(sql);
      insertOf(sql, '_substrat_roles', { tenant_id: w.t, role_key: 'viewer', permissions: '["x:read"]', source: 'vertical', holder: 'person' });
      insertOf(sql, '_substrat_entitlements', { tenant_id: w.t, entitlement_key: 'basic' });
      sql.exec(`DELETE FROM directory_mirror_outbox`);
      return w;
    });
    await verified(directory);
    const flipped = await directory.cutOverTenantDirectory(w.t, 'on', 'staff:test');
    if ('refused' in flipped) throw new Error(flipped.refused);
    expect(flipped.row.tables).toEqual([...CUTOVER_TABLES]);

    const reads = () => Promise.all([
      directory.getTenant(w.t),
      directory.getScopeRecord(w.t, w.scope),
      directory.listScopes({ tenantId: w.t } as never),
      directory.childScopeIds(w.t, w.scope, ['active']),
      directory.listHostnames({ tenantId: w.t } as never),
      directory.listConnections({ tenantId: w.t } as never),
      directory.readConnection(w.connection, w.t),
      directory.listConnectionGrants(w.t),
      directory.listRoles({ tenantId: w.t, limit: 50 } as never),
      directory.listEntitlements(w.t),
      directory.tenantHoldsEntitlement(w.t, 'basic'),
      directory.listOrgs(w.t),
      directory.dumpTenantTuples(w.t),
      directory.dumpTenantIdentities(w.t),
      directory.lifecycleTargets({ tenantId: w.t } as never),
      directory.meterRows(w.t),
      directory.listOpsFailures({ tenantId: w.t, limit: 50 } as never),
      directory.listSweepRuns({ tenantId: w.t, limit: 50 } as never),
      directory.listScopeScriptCopies({ tenantId: w.t }),
      directory.listSystemSwitches({ tenantId: w.t } as never),
      directory.readTenantStorageGauge(w.t as never, 10),
    ]);
    const before = await reads();
    const route = `h:${w.hostname}`;
    const routed = await runInDurableObject(directory, (_i, state) => computeRouteReadModelEntry(state.storage.sql, route));
    expect(routed).not.toBeNull();
    expect(before[0]).toMatchObject({ id: w.t, status: 'active' });
    expect((before[15] as { tenants: unknown[]; scopes: unknown[] })).toMatchObject({ tenants: [{ tenant_id: w.t }], scopes: [{ tenant_id: w.t }] });

    // The drop: every row of the tenant in every cut-over table, as the owner's step deletes them.
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`INSERT INTO directory_mirror_cutover_applying (id) VALUES (1)`);
      for (const table of CUTOVER_TABLES) {
        const owned = mirrorOwnerRowsSql(table, 't', 'tenant');
        if (owned) sql.exec(`DELETE FROM "${table}" AS t WHERE ${owned.sql}`, ...Array<string>(owned.binds).fill(w.t));
      }
      sql.exec(`DELETE FROM directory_mirror_cutover_applying`);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM tenants WHERE tenant_id = ?`, w.t).one()['n']).toBe(0);
    });
    expect(await reads()).toEqual(before);

    // The router's read model keeps the tenant's route, read from its object, where the copy would unpublish it.
    const kv = new Map<string, string>();
    const writer: RouteKvWriter = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k) };
    const queuedAgain = await runInDurableObject(directory, async (instance, state) => {
      const sql = state.storage.sql;
      const elsewhere = instance as unknown as { routeSourceElsewhere(hostname: string): Promise<RouteSourceRead | undefined> };
      const publisher = new RouteReadModelPublisher(sql, writer, (hostname) => elsewhere.routeSourceElsewhere(hostname));
      publisher.install();
      expect(computeRouteReadModelEntry(sql, route)).toBeNull();
      sql.exec('INSERT INTO route_read_model_outbox (key) VALUES (?)', route);
      await publisher.flush();
      await publisher.reconcile();
      return sql.exec('SELECT COUNT(*) AS n FROM route_read_model_outbox WHERE key = ?', route).one()['n'];
    });
    expect(JSON.parse(kv.get(routeKvKey(w.hostname))!)).toEqual(routed);
    expect(queuedAgain).toBe(0);

    // Writes judged on what the tenant's object holds, and routed by the tenant they name.
    expect(await directory.setTenantName(w.t, 'Renamed', auditOf(w.t, 'setTenantName') as never)).toBe('B');
    expect(await directory.bindScopeVersion(w.scope, 'v2', 'meridian', undefined, undefined, undefined, undefined, undefined, auditOf(w.t, 'bindScopeVersion') as never)).toBe(true);
    expect(await directory.setHostnameStatus(w.hostname, 'failed', 'gone', auditOf(w.t, 'setHostnameStatus') as never)).toBe(true);
    expect(await directory.grantEntitlement(w.t, 'more', {} as never, 'staff:test', auditOf(w.t, 'grantEntitlement') as never)).toMatchObject({ changed: true });
    expect(await directory.transitionScopeOrRefusal(w.t, w.scope, ['active'], 'suspended' as never, 'gone')).toMatchObject({ ok: true });
    expect(await directory.revokeConnection(w.connection, NOW, auditOf(w.t, 'revokeConnection') as never)).toBe(true);
    expect(await directory.setTenantStatus(w.t, 'suspended', auditOf(w.t, 'setTenantStatus') as never)).toBe('active');

    expect(await directory.getTenant(w.t)).toMatchObject({ name: 'Renamed', status: 'suspended' });
    expect(await directory.getScopeRecord(w.t, w.scope)).toMatchObject({ status: 'suspended', vertical_version_id: 'v2' });
    expect(await directory.listHostnames({ tenantId: w.t } as never)).toMatchObject([{ hostname: w.hostname, status: 'failed' }]);
    expect(await directory.tenantHoldsEntitlement(w.t, 'more')).toBe(true);
    expect(await directory.readConnection(w.connection, w.t)).toMatchObject({ revoked_at: NOW });

    // A deleting tenant whose scope's stores are fenced is not un-deleted: the fence is read in its object.
    expect(await directory.setTenantStatus(w.t, 'deleting', auditOf(w.t, 'setTenantStatus') as never)).toBe('suspended');
    expect(await directory.transitionScopeOrRefusal(w.t, w.scope, ['suspended'], 'archived' as never, 'gone')).toMatchObject({ ok: true });
    await directory.markScopeStoresFenced(w.t, w.scope, true);
    await expect(() => directory.setTenantStatus(w.t, 'active', auditOf(w.t, 'setTenantStatus') as never)).rejects.toThrow(/cannot be un-deleted/);
  });
});
