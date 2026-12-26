import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantOwnerOf, ulid } from '@substrat-run/kernel';
import { tenantDirectoryStub, type TenantDirectoryDO } from '../src/directory-objects.js';
import { ensureDirectorySummaryProjection, type DirectorySummaryConfig } from '../src/directory-object-summary.js';
import { ensureInstallProjection, type InstallProjectionConfig } from '../src/app-install-index.js';
import { countRowsWritten, useStorage } from './rows-written.js';

/**
 * The budget of a write to a tenant's directory object, and of its alarm, with the summary and the install
 * index on (TEST runs both): the rows each statement reads and the rows each table is written. Every
 * mirror apply is such a write, so a statement that reads the object's whole schema per write is paid
 * once per row the directory sends; a table check did, four times a write and six times an alarm (about
 * 200 rows each) before it read `pragma_table_list`.
 */
const MINUTE = 60_000;
/** The most rows any one statement of a write or an alarm may read: the projections read single rows. */
const STATEMENT_READ_BUDGET = 10;

function crossingOf(tenantId: string): Parameters<TenantDirectoryDO['recordCrossing']>[2] {
  return { crossingId: ulid(), kind: 'reads-test', namespace: 'hostname', key: `${ulid().toLowerCase()}.example`, holder: tenantOwnerOf(tenantId) };
}

/** The statements over budget, named, so a failure says which one reads the schema. */
const overBudget = (reads: Record<string, { statements: number; rows: number }>) =>
  Object.entries(reads)
    .filter(([, r]) => r.rows / r.statements > STATEMENT_READ_BUDGET)
    .map(([statement, r]) => `${statement}: ${r.rows} rows in ${r.statements} statements`);

describe('a tenant directory object reads what it needs per write and per alarm', () => {
  it('a write and its alarm read single rows, and write their known tables', async () => {
    const tenantId = `t-${ulid()}`;
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global'), async (instance, state) => {
      const sql = state.storage.sql;
      useStorage(state.storage);
      ensureDirectorySummaryProjection(sql);
      ensureInstallProjection(sql);
      const summarySend: DirectorySummaryConfig['send'] = async () => ({ applied: true });
      const installSend: InstallProjectionConfig['send'] = async () => ({ applied: true });
      Object.assign(instance, {
        summaryConfig: { send: summarySend, intervalMs: 4 * MINUTE, retryMs: MINUTE } satisfies DirectorySummaryConfig,
        installConfig: { send: installSend, intervalMs: 4 * MINUTE, retryMs: MINUTE } satisfies InstallProjectionConfig,
      });
      sql.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'Reads Co', ?)`, tenantId, `rd-${tenantId.toLowerCase()}`, new Date().toISOString());
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      await instance.alarm();

      const rows = countRowsWritten();
      rows.take();
      rows.takeReads();
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      const write = { written: rows.take(), reads: rows.takeReads() };
      await instance.alarm();
      const alarm = { written: rows.take(), reads: rows.takeReads() };

      expect(overBudget(write.reads), 'a write').toEqual([]);
      expect(overBudget(alarm.reads), 'an alarm').toEqual([]);
      expect(write.written).toEqual({ 'tenant-object _substrat_directory_crossings': WRITE_CROSSING_ROWS });
      expect(alarm.written).toEqual(ALARM_WRITES);
    });
  });
});

/** One crossing: the row and its indexes. */
const WRITE_CROSSING_ROWS = 4;
/** An alarm with nothing changed since the last projection: each projection stamps its attempt. */
const ALARM_WRITES: Record<string, number> = {
  'tenant-object _substrat_directory_summary': 1,
  'tenant-object _substrat_install_projection': 1,
};
