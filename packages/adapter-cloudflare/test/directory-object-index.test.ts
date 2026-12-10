import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { lookupCrossTenantIndexHostname, readCrossTenantIndex, tenantOwnerOf, ulid } from '@substrat-run/kernel';
import { tenantDirectoryStub, type TenantDirectoryDO } from '../src/directory-objects.js';
import { exportedTables } from '../src/directory-object-export.js';
import {
  directoryIndexConfigOf,
  ensureDirectoryIndexProjection,
  readDirectoryIndexState,
  DIRECTORY_INDEX_STATE_TABLE,
  type DirectoryIndexConfig,
} from '../src/directory-object-index.js';

/**
 * K-68: a tenant's directory object projects its tenant row, hostnames and scope count into the
 * cross-tenant index (a real D1 database here) from its alarm, at most once an interval. The test
 * environment does not switch the projection on, so these inject the configuration.
 */
const MINUTE = 60_000;

function crossingOf(tenantId: string): Parameters<TenantDirectoryDO['recordCrossing']>[2] {
  return { crossingId: ulid(), kind: 'index-test', namespace: 'hostname', key: `${ulid().toLowerCase()}.example`, holder: tenantOwnerOf(tenantId) };
}

/** A tenant object with the projection on, as `directoryIndexConfigOf` would configure it. */
function withIndex(instance: TenantDirectoryDO, sql: SqlStorage, intervalMs: number): void {
  ensureDirectoryIndexProjection(sql);
  Object.assign(instance, { indexConfig: { db: env.CROSS_TENANT_INDEX, intervalMs, retryMs: MINUTE } satisfies DirectoryIndexConfig });
}

describe('directory object projection into the cross-tenant index (K-68)', () => {
  it('a write arms the alarm, and the alarm projects the tenant whole; its state is not exported', async () => {
    const tenantId = `t-${ulid()}`;
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    await runInDurableObject(stub, async (instance, state) => {
      const sql = state.storage.sql;
      withIndex(instance, sql, 4 * MINUTE);
      const at = new Date().toISOString();
      sql.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'Index Co', ?)`, tenantId, `ix-${tenantId.toLowerCase()}`, at);
      sql.exec(`INSERT INTO scopes (scope_id, tenant_id, created_at) VALUES (?, ?, ?), (?, ?, ?)`, `s-${ulid()}`, tenantId, at, `s-${ulid()}`, tenantId, at);
      sql.exec(`INSERT INTO scopes (scope_id, tenant_id, status, created_at) VALUES (?, ?, 'reaped', ?)`, `s-${ulid()}`, tenantId, at);
      const host = `${ulid().toLowerCase()}.example`;
      sql.exec(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, 'S1', 'app', 'active', ?)`, host, tenantId, at);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      expect(await state.storage.getAlarm()).not.toBeNull();

      await instance.alarm();
      const page = await readCrossTenantIndex(env.CROSS_TENANT_INDEX, { search: `ix-${tenantId.toLowerCase()}`, limit: 10 });
      expect(page.tenants).toEqual([expect.objectContaining({ tenantId, name: 'Index Co', status: 'active', jurisdiction: 'global', scopeCount: 2, hostnameCount: 1 })]);
      expect(await lookupCrossTenantIndexHostname(env.CROSS_TENANT_INDEX, host)).toMatchObject({ tenantId, scopeId: 'S1' });
      const after = readDirectoryIndexState(sql)!;
      expect(after).toMatchObject({ projectedLive: true, failures: 0, lastError: null, dueAt: null });
      expect(after.projectedSeq).toBe(after.changeSeq);
      expect(exportedTables(sql)).not.toContain(DIRECTORY_INDEX_STATE_TABLE);

      // A later change waits out the interval from the last projection, and the alarm is set to it.
      sql.exec(`UPDATE tenants SET name = 'Renamed Co' WHERE tenant_id = ?`, tenantId);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      const due = Date.parse(readDirectoryIndexState(sql)!.dueAt!);
      expect(due).toBe(Date.parse(after.projectedAt!) + 4 * MINUTE);
      expect(await state.storage.getAlarm()).toBe(due);
    });
  });

  it('never tombstones a tenant it never held, and a removal of one it projected becomes a tombstone', async () => {
    const tenantId = `t-${ulid()}`;
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    await runInDurableObject(stub, async (instance, state) => {
      const sql = state.storage.sql;
      withIndex(instance, sql, 0);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      await instance.alarm();
      expect(readDirectoryIndexState(sql)!.lastError).toMatch(/holds no row for its tenant/);
      const slug = `gone-${tenantId.toLowerCase()}`;
      expect((await readCrossTenantIndex(env.CROSS_TENANT_INDEX, { search: slug, status: 'deleted', limit: 10 })).tenants).toEqual([]);

      sql.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'Gone Co', ?)`, tenantId, slug, new Date().toISOString());
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      await instance.alarm();
      sql.exec(`DELETE FROM tenants WHERE tenant_id = ?`, tenantId);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      await instance.alarm();
      expect((await readCrossTenantIndex(env.CROSS_TENANT_INDEX, { search: slug, limit: 10 })).tenants).toEqual([]);
      expect((await readCrossTenantIndex(env.CROSS_TENANT_INDEX, { search: slug, status: 'deleted', limit: 10 })).tenants).toEqual([
        expect.objectContaining({ tenantId, status: 'deleted' }),
      ]);
    });
  });

  it('the earlier of the export and the projection sets the one alarm', async () => {
    const tenantId = `t-${ulid()}`;
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    await runInDurableObject(stub, async (instance, state) => {
      const sql = state.storage.sql;
      withIndex(instance, sql, 4 * MINUTE);
      // An export due in a day, as one armed after yesterday's export.
      sql.exec(`CREATE TABLE IF NOT EXISTS _substrat_directory_export (id INTEGER PRIMARY KEY, due_at TEXT)`);
      sql.exec(`INSERT OR REPLACE INTO _substrat_directory_export (id, due_at) VALUES (1, ?)`, new Date(Date.now() + 24 * 60 * MINUTE).toISOString());
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      expect(await state.storage.getAlarm()).toBe(Date.parse(readDirectoryIndexState(sql)!.dueAt!));
    });
  });

  it('is on only with the switch and the binding', () => {
    expect(directoryIndexConfigOf({ CROSS_TENANT_INDEX: env.CROSS_TENANT_INDEX })).toBeNull();
    expect(directoryIndexConfigOf({ CROSS_TENANT_INDEX_PROJECT: 'on' })).toBeNull();
    expect(directoryIndexConfigOf({ CROSS_TENANT_INDEX_PROJECT: 'on', CROSS_TENANT_INDEX: env.CROSS_TENANT_INDEX })).toMatchObject({ intervalMs: 4 * MINUTE });
  });
});
