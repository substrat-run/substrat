import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantOwnerOf, ulid } from '@substrat-run/kernel';
import { forgetTheSwitch, seed } from './directory-split-fixture.js';
import { registryStub, tenantDirectoryStub, type TenantDirectoryDO } from '../src/directory-objects.js';
import { exportedTables } from '../src/directory-object-export.js';
import {
  directorySummaryConfigOf,
  ensureDirectorySummaryProjection,
  readDirectorySummaryState,
  DIRECTORY_SUMMARY_STATE_TABLE,
  type DirectorySummaryConfig,
} from '../src/directory-object-summary.js';

/**
 * K-68 (owner decision 2026-12-10): a tenant's directory object projects its summary (tenant row,
 * scope and hostname counts) into the registry from its alarm, at most once an interval. The test
 * environment does not switch the projection on, so these inject the configuration.
 */
const MINUTE = 60_000;
const registry = () => registryStub(env.DIRECTORY_REGISTRY);
const listed = async (slug: string, status?: string) =>
  (await registry().listTenantSummaries({ search: slug, limit: 10, ...(status ? { status } : {}) })).tenants;

function crossingOf(tenantId: string): Parameters<TenantDirectoryDO['recordCrossing']>[2] {
  return { crossingId: ulid(), kind: 'summary-test', namespace: 'hostname', key: `${ulid().toLowerCase()}.example`, holder: tenantOwnerOf(tenantId) };
}

/** A tenant object with the projection on, sending to the test's registry. */
function withSummary(instance: TenantDirectoryDO, sql: SqlStorage, intervalMs: number): void {
  ensureDirectorySummaryProjection(sql);
  const send: DirectorySummaryConfig['send'] = (s) => registry().applyTenantSummary(s);
  Object.assign(instance, { summaryConfig: { send, intervalMs, retryMs: MINUTE } satisfies DirectorySummaryConfig });
}

describe('directory object summary into the registry (K-68)', () => {
  it('a write arms the alarm, and the alarm sends the tenant whole; its state is not exported', async () => {
    const tenantId = `t-${ulid()}`;
    const slug = `sm-${tenantId.toLowerCase()}`;
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global'), async (instance, state) => {
      const sql = state.storage.sql;
      withSummary(instance, sql, 4 * MINUTE);
      const at = new Date().toISOString();
      sql.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'Summary Co', ?)`, tenantId, slug, at);
      sql.exec(`INSERT INTO scopes (scope_id, tenant_id, created_at) VALUES (?, ?, ?), (?, ?, ?)`, `s-${ulid()}`, tenantId, at, `s-${ulid()}`, tenantId, at);
      sql.exec(`INSERT INTO scopes (scope_id, tenant_id, status, created_at) VALUES (?, ?, 'reaped', ?)`, `s-${ulid()}`, tenantId, at);
      sql.exec(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, 'S1', 'app', 'active', ?)`, `${ulid().toLowerCase()}.example`, tenantId, at);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      expect(await state.storage.getAlarm()).not.toBeNull();

      await instance.alarm();
      expect(await listed(slug)).toEqual([expect.objectContaining({ tenantId, name: 'Summary Co', status: 'active', jurisdiction: 'global', scopeCount: 2, hostnameCount: 1 })]);
      const after = readDirectorySummaryState(sql)!;
      expect(after).toMatchObject({ projectedLive: true, failures: 0, lastError: null, dueAt: null });
      expect(after.projectedSeq).toBe(after.changeSeq);
      expect(exportedTables(sql)).not.toContain(DIRECTORY_SUMMARY_STATE_TABLE);

      // A later change waits out the interval from the last summary, and the alarm is set to it.
      sql.exec(`UPDATE tenants SET name = 'Renamed Co' WHERE tenant_id = ?`, tenantId);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      const due = Date.parse(readDirectorySummaryState(sql)!.dueAt!);
      expect(due).toBe(Date.parse(after.projectedAt!) + 4 * MINUTE);
      expect(await state.storage.getAlarm()).toBe(due);
    });
  });

  it('never marks removed a tenant it never held, and a removal of one it sent becomes a tombstone', async () => {
    const tenantId = `t-${ulid()}`;
    const slug = `gone-${tenantId.toLowerCase()}`;
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global'), async (instance, state) => {
      const sql = state.storage.sql;
      withSummary(instance, sql, 0);
      // The runs are this test's, one after another: the alarm each crossing arms for now is taken away, so the
      // object's own run cannot interleave with them and publish what it read before a later step.
      const cross = async () => {
        instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
        await state.storage.deleteAlarm();
      };
      await cross();
      await instance.alarm();
      expect(readDirectorySummaryState(sql)!.lastError).toMatch(/holds no row for its tenant/);

      sql.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'Gone Co', ?)`, tenantId, slug, new Date().toISOString());
      await cross();
      await instance.alarm();
      sql.exec(`DELETE FROM tenants WHERE tenant_id = ?`, tenantId);
      await cross();
      await instance.alarm();
      expect(await listed(slug)).toEqual([]);
      expect(await listed(slug, 'deleted')).toEqual([expect.objectContaining({ tenantId, name: 'Gone Co', status: 'deleted' })]);
    });
  });

  it('the earlier of the export and the summary sets the one alarm', async () => {
    const tenantId = `t-${ulid()}`;
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global'), async (instance, state) => {
      const sql = state.storage.sql;
      withSummary(instance, sql, 4 * MINUTE);
      // An export due in a day, as one armed after yesterday's export.
      sql.exec(`CREATE TABLE IF NOT EXISTS _substrat_directory_export (id INTEGER PRIMARY KEY, due_at TEXT)`);
      const exportDue = Date.now() + 24 * 60 * MINUTE;
      sql.exec(`INSERT OR REPLACE INTO _substrat_directory_export (id, due_at) VALUES (1, ?)`, new Date(exportDue).toISOString());
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      // The summary is due now; workerd may move an alarm set for this instant by a millisecond.
      const alarm = (await state.storage.getAlarm())!;
      expect(Math.abs(alarm - Date.parse(readDirectorySummaryState(sql)!.dueAt!))).toBeLessThan(1_000);
      expect(alarm).toBeLessThan(exportDue);
    });
  });

  it('a tenant at rest since the switch is made due once when asked, and never again once listed', async () => {
    const tenantId = `t-${ulid()}`;
    const slug = `rest-${tenantId.toLowerCase()}`;
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global'), async (instance, state) => {
      const sql = state.storage.sql;
      expect(instance.requestSummary()).toEqual({ outcome: 'off' });
      withSummary(instance, sql, 4 * MINUTE);
      // Bound, then filled with no write of its own after the switch: nothing arms it.
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      await instance.alarm();
      sql.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'Resting Co', ?)`, tenantId, slug, new Date().toISOString());
      await state.storage.deleteAlarm();

      expect(instance.requestSummary()).toEqual({ outcome: 'due' });
      expect(await state.storage.getAlarm()).not.toBeNull();
      await instance.alarm();
      expect(await listed(slug)).toEqual([expect.objectContaining({ tenantId, name: 'Resting Co' })]);

      await state.storage.deleteAlarm();
      expect(instance.requestSummary()).toEqual({ outcome: 'projected' });
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it('the directory asks the tenant objects its backfill filled, a page at a time', async () => {
    const directory = env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`summary-backfill-${ulid()}`));
    const world = await runInDurableObject(directory, (_i, state) => {
      const w = seed(state.storage.sql);
      forgetTheSwitch(state.storage.sql);
      return w;
    });
    await directory.settleDirectoryBackfill();
    expect(await env.MIRROR_CONTROL_PLANE.get(env.MIRROR_CONTROL_PLANE.idFromName(`summary-off-${ulid()}`)).requestTenantSummaries()).toMatchObject({ enabled: false });

    // Owners in key order: the registry (never asked), then the two tenants. The test objects run with
    // the projection off, which is what each answers.
    const first = await directory.requestTenantSummaries({ limit: 2 });
    const [a, b] = [world.t, world.other].sort();
    expect(first).toEqual({ enabled: true, asked: 1, outcomes: { off: 1, 'not-projecting': 0, projected: 0, due: 0, failed: 0 }, unfilled: 0, next: tenantOwnerOf(a!) });
    expect(await directory.requestTenantSummaries({ after: first.enabled ? first.next! : '', limit: 2 })).toMatchObject({ asked: 1, next: tenantOwnerOf(b!) });
    expect(await directory.requestTenantSummaries({ after: tenantOwnerOf(b!), limit: 2 })).toMatchObject({ asked: 0, next: null });
  });

  it('is on only with the switch and a registry to send to', () => {
    const send: DirectorySummaryConfig['send'] = async () => ({ applied: true });
    expect(directorySummaryConfigOf({}, send)).toBeNull();
    expect(directorySummaryConfigOf({ DIRECTORY_TENANT_SUMMARY: 'on' }, null)).toBeNull();
    expect(directorySummaryConfigOf({ DIRECTORY_TENANT_SUMMARY: 'on' }, send)).toMatchObject({ intervalMs: 4 * MINUTE });
  });
});
