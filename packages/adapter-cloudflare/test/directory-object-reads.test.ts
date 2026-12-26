import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantOwnerOf, ulid } from '@substrat-run/kernel';
import { ControlPlaneDO } from '../src/control-plane-do.js';
import { tenantDirectoryStub, type TenantDirectoryDO } from '../src/directory-objects.js';
import { ensureDirectorySummaryProjection, type DirectorySummaryConfig } from '../src/directory-object-summary.js';
import { ensureInstallProjection, type InstallProjectionConfig } from '../src/app-install-index.js';
import { countRowsWritten, useStorage } from './rows-written.js';

/**
 * The budget of a write to a tenant's directory object, and of its alarm, with the summary and the install
 * index on (TEST runs both): the rows each statement reads and the rows each table is written. Every
 * mirror apply is such a write, so a statement that reads the object's whole schema per write is paid
 * once per row the directory sends; a table check did, four times a write and six times an alarm (about
 * 200 rows each) before it looked tables up by name (`table-exists.ts`).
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

/**
 * A directory's start with TEST's switches (the mirror, the backfill, the comparison and the cut-over): its
 * installers hold a few hundred triggers to the switch, and a lookup of each trigger's DDL read the whole
 * schema each time (about 800 entries), some 320,000 rows on every start. Each installer now reads its
 * triggers once, and no schema lookup runs more than a few times a start.
 */
describe('a directory reads its schema once per installer when it starts', () => {
  it('a cold start reads within its budget, and asks sqlite_master no statement many times', async () => {
    const name = `cold-${ulid()}`;
    const directory = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(name));
    await directory().directoryBackfillStatus();
    const held = await runInDurableObject(directory(), (_i, state) =>
      new Set((state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'trigger'`).toArray() as { name: string }[]).map((t) => t.name)));
    await runInDurableObject(directory(), (_i, state) => useStorage(state.storage));
    const rows = countRowsWritten();
    rows.take();
    rows.takeReads();
    await coldStart(directory());
    const reads = rows.takeReads();
    const repeated = Object.entries(reads)
      .filter(([statement, r]) => statement.includes('sqlite_master') && r.statements > SCHEMA_LOOKUPS_PER_STATEMENT)
      .map(([statement, r]) => `${statement}: ${r.statements} times, ${r.rows} rows`);
    const total = Object.values(reads).reduce((n, r) => n + r.rows, 0);
    expect(repeated, 'a schema lookup repeated per object').toEqual([]);
    expect(total, `rows read by a cold start; the most: ${JSON.stringify(Object.entries(reads).slice(0, 5))}`).toBeLessThanOrEqual(COLD_START_READ_BUDGET);
    expect(rows.take(), 'a cold start writes nothing').toEqual({});
    // Rows written do not count DDL: a trigger dropped and made again unchanged on every start would pass above.
    // `IF NOT EXISTS` over a trigger held, and `DROP … IF EXISTS` of one not held, change nothing and are left out.
    const touched = Object.keys(reads).filter((k) => {
      const m = /^\S+ (CREATE|DROP) TRIGGER (IF (?:NOT )?EXISTS )?"?(\w+)/i.exec(k);
      return m !== null && held.has(m[3]!) && !(m[1]!.toUpperCase() === 'CREATE' && m[2]);
    });
    expect(held.size).toBeGreaterThan(0);
    expect(touched.map((k) => k.slice(0, 90)), 'a cold start drops or remakes no trigger it holds').toEqual([]);
    await noPassLeft(directory());
  });
});

describe('a directory start still holds its triggers to the switch', () => {
  it('a missing or altered mirror or cut-over trigger is put back on the next start, and no other trigger is touched', async () => {
    const name = `repair-${ulid()}`;
    const directory = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(name));
    await directory().directoryBackfillStatus();
    const held = (sql: SqlStorage) =>
      Object.fromEntries((sql.exec(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND (name GLOB 'dmirror_*' OR name GLOB 'dcutover_*') ORDER BY name`).toArray() as { name: string; sql: string }[]).map((t) => [t.name, t.sql]));
    const before = await runInDurableObject(directory(), (_i, state) => {
      const sql = state.storage.sql;
      const triggers = held(sql);
      const mirror = Object.keys(triggers).filter((n) => n.startsWith('dmirror_'));
      const cutover = Object.keys(triggers).filter((n) => n.startsWith('dcutover_'));
      // One missing, one altered of each kind, and one whose name only looks like the mirror's ('_' is literal in GLOB).
      sql.exec(`DROP TRIGGER ${mirror[0]}`);
      for (const n of [mirror[1]!, cutover[0]!]) {
        sql.exec(`DROP TRIGGER ${n}`);
        sql.exec(`CREATE TRIGGER ${n} AFTER INSERT ON tenants BEGIN SELECT 1; END`);
      }
      sql.exec(`CREATE TRIGGER dmirrorx_probe AFTER INSERT ON tenants BEGIN SELECT 1; END`);
      return { triggers, changed: [mirror[0], mirror[1], cutover[0]] };
    });
    expect(before.changed.every(Boolean)).toBe(true);
    await coldStart(directory());
    const after = await runInDurableObject(directory(), (_i, state) => ({
      triggers: held(state.storage.sql),
      probe: state.storage.sql.exec(`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'dmirrorx_probe'`).toArray().length,
    }));
    expect(after.triggers).toEqual(before.triggers);
    expect(after.probe).toBe(1);
    await noPassLeft(directory());
  });
});

/**
 * A start over the storage as it stands, as a deploy constructs it: the constructor and the work it waits on.
 * In place rather than through `state.abort()`, whose reset the pool may still be reporting as the file ends.
 */
async function coldStart(stub: DurableObjectStub): Promise<void> {
  await runInDurableObject(stub, async (instance, state) => {
    const started = new ControlPlaneDO(state, (instance as unknown as { env: object }).env as never);
    await (started as unknown as { backfillArmed: Promise<unknown> }).backfillArmed;
    started.directoryBackfillStatus();
  });
}

/**
 * A directory's start arms a backfill and verify pass a second out. One still running after the file has ended asks
 * the registry through a pool already closing (`EnvironmentTeardownError`, seen in CI): each case lets it finish last.
 */
async function noPassLeft(stub: DurableObjectStub<ControlPlaneDO>): Promise<void> {
  await runInDurableObject(stub, (_i, state) => state.storage.deleteAlarm());
  // A pass already running holds the mirror's turn: these wait for it, and leave nothing for another.
  await stub.settleDirectoryBackfill();
  await stub.settleDirectoryVerify();
}

/** The most times one sqlite_master statement may run in a start (the table and index DDL checks run twice). */
const SCHEMA_LOOKUPS_PER_STATEMENT = 3;
/** Rows a cold start may read: 9,382 measured (309,075 before each installer read its triggers once), with room for a few tables more. */
const COLD_START_READ_BUDGET = 15_000;
