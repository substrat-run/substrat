// `node:sqlite` runs the compiled lake SQL for real: `kernel.directory` is table `directory` in a
// database attached as `kernel`, so the WHERE, ORDER and LIMIT under test are SQL, not a mock's.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { AdminLogEntry, PlatformActorId } from '@substrat-run/contracts';
import type { AuditLogFilter, HostAdmin } from '@substrat-run/kernel';
import {
  ADMIN_LOG_RECORD_READERS,
  compileDirectoryLakeQuery,
  parseDirectoryLakeReads,
  parseDirectoryLakeAdminWindow,
  prunableDirectoryDatasets as prunableUnguarded,
  parseDirectoryLakeRetention,
  lakeRetentionRefusal,
  queryDirectoryLake,
  readAdminLogHistory,
  historyPageOf,
  readAdminLogHistoryPage,
  readFleetConnectionsLake,
  readWholeAdminLog,
  type DirectoryLakeReads,
} from '../src/directory-lake-reads.js';

/** Judged against a declared retention of none, so each case below is about what it names; the guard has its own. */
const prunableDirectoryDatasets = (wanted: Parameters<typeof prunableUnguarded>[0], setting: Parameters<typeof prunableUnguarded>[1], all?: boolean, adminLog?: Parameters<typeof prunableUnguarded>[3]) =>
  prunableUnguarded(wanted, setting, all, adminLog, { kind: 'none' });

const NOW = Date.parse('2026-11-25T12:00:00.000Z');
const OLD = '2026-09-01T00:00:00.000Z'; // before the 35-day window
const NEW = '2026-11-20T00:00:00.000Z'; // inside it
const T1 = '01JTENANT00000000000000001';
const actor = '01JSTAFF000000000000000001' as PlatformActorId;

/** Admin ids are ULID-shaped and time-ordered, so `A0…` sorts before `B0…`. */
const entry = (id: string, at: string, tenantId: string | null = T1, action = 'createTenant', vertical: string | null = null): AdminLogEntry =>
  ({ id, actor, action, tenantId, scopeId: null, vertical, before: null, after: { n: id }, causedBy: null, onBehalfOf: null, at }) as AdminLogEntry;

function lakeOf(entries: AdminLogEntry[], extra: Record<string, unknown>[] = []) {
  const db = new DatabaseSync(':memory:');
  db.exec(`ATTACH ':memory:' AS kernel;
    CREATE TABLE kernel.directory (seq INTEGER, dataset TEXT, row_key TEXT, tenant_id TEXT, scope_id TEXT, at TEXT,
      kind TEXT, actor TEXT, captured_at TEXT, row TEXT)`);
  const insert = db.prepare(`INSERT INTO kernel.directory VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let seq = 0;
  for (const e of entries) {
    insert.run(++seq, 'admin_log', e.id, e.tenantId, e.scopeId, e.at, e.action, e.actor, e.at,
      JSON.stringify({ id: e.id, actor: e.actor, action: e.action, tenant_id: e.tenantId, scope_id: e.scopeId, vertical: e.vertical,
        before: null, after: JSON.stringify(e.after), caused_by: null, on_behalf_of: null, at: e.at }));
  }
  for (const r of extra) insert.run(...(Object.values(r) as (string | number | null)[]));
  const queries: string[] = [];
  return {
    queries,
    engine: { query: async (sql: string) => (queries.push(sql), db.prepare(sql).all() as Record<string, unknown>[]) },
  };
}

/** `HostAdmin.auditLog` over a list, as the adapters filter it; and the access rows recorded. */
function adminOf(entries: AdminLogEntry[]) {
  const reads: unknown[] = [];
  const admin = {
    auditLog: async (_a: PlatformActorId, f: AuditLogFilter = {}) => {
      const desc = f.order === 'desc';
      let rows = entries
        .filter((e) => (f.tenantId === undefined || e.tenantId === f.tenantId) && (f.since === undefined || e.at >= f.since))
        .filter((e) => !f.vertical || e.vertical === f.vertical)
        .filter((e) => (f.until === undefined || e.at < f.until) && (f.cursor === undefined || (desc ? e.id < f.cursor : e.id > f.cursor)))
        .sort((a, b) => (desc ? b.id.localeCompare(a.id) : a.id.localeCompare(b.id)));
      if (f.limit !== undefined) rows = rows.slice(0, f.limit);
      return rows;
    },
    recordDelegatedRead: async (_a: PlatformActorId, r: unknown) => void reads.push(r),
  } as Partial<HostAdmin> as HostAdmin;
  return { admin, reads };
}

const deps = (admin: HostAdmin, lake: { query(sql: string): Promise<readonly Record<string, unknown>[]> }, mode: DirectoryLakeReads, report?: (l: Record<string, unknown>) => void) =>
  ({ admin, actor, lake, mode, nowMs: NOW, ...(report ? { report } : {}) });

describe('the directory lake query (K-70)', () => {
  it('puts the data set and the tenant first, and refuses a literal outside the lake alphabet', () => {
    const sql = compileDirectoryLakeQuery('admin_log', { tenantId: T1, kind: ['a', 'b'], until: NEW, cursor: 'X', order: 'desc', limit: 2 });
    expect(sql).toBe(
      `SELECT seq, dataset, row_key, tenant_id, scope_id, at, kind, actor, captured_at, row FROM kernel.directory ` +
        `WHERE dataset = 'admin_log' AND tenant_id = '${T1}' AND kind IN ('a', 'b') AND at < '${NEW}' AND row_key < 'X' ` +
        `ORDER BY row_key DESC LIMIT 5`,
    );
    expect(() => compileDirectoryLakeQuery('admin_log', { actor: "x' OR 1=1 --", order: 'asc', limit: 1 })).toThrow(/lake alphabet/);
  });

  it('keeps the latest version of each key, and refuses a row of another tenant whole', async () => {
    const { engine } = lakeOf([entry('A1', OLD)], [
      { seq: 9, dataset: 'admin_log', row_key: 'A1', tenant_id: T1, scope_id: null, at: OLD, kind: 'x', actor, captured_at: NEW, row: '{"v":2}' },
    ]);
    expect((await queryDirectoryLake(engine, 'admin_log', { tenantId: T1, order: 'asc', limit: 5 })).records).toEqual([{ rowKey: 'A1', row: { v: 2 }, capturedMs: Date.parse(NEW), seq: 9 }]);
    const leaky = { query: async () => [{ dataset: 'admin_log', row_key: 'Z', tenant_id: 'OTHER', captured_at: NEW, row: '{}' }] };
    await expect(queryDirectoryLake(leaky, 'admin_log', { tenantId: T1, order: 'asc', limit: 5 })).rejects.toThrow(/outside tenant/);
  });
});

describe('the fleet’s connections from the lake (K-68 3f, B3)', () => {
  const C = ['01JCXNN0000000000000000001', '01JCXNN0000000000000000002', '01JCXNN0000000000000000003'] as const;
  const conn = (id: string, captured: string, over: Record<string, unknown> = {}, tenant = T1) => {
    const row = { id, tenant_id: tenant, vertical: 'crm', provider: 'scrive', status: 'active', last_ok_at: null, last_error_at: null, expires_at: null, created_at: OLD, revoked_at: null, owner_scope_id: null, ...over };
    return { seq: null, dataset: 'connections', row_key: id, tenant_id: T1, scope_id: null, at: captured, kind: 'upsert', actor: null, captured_at: captured, row: JSON.stringify(row) };
  };

  it('walks every tenant’s keys in pages to the end, the latest version of each, and refuses past its bound or a row naming another tenant', async () => {
    const lake = lakeOf([], [
      conn(C[0], OLD, { status: 'expired' }), conn(C[0], NEW),
      conn(C[1], OLD, { revoked_at: OLD }),
      conn(C[2], OLD), { ...conn(C[2], NEW), kind: 'delete', row: JSON.stringify({ id: C[2], tenant_id: T1, deleted: true }) },
    ]);
    const read = await readFleetConnectionsLake(lake.engine, { page: 1, pages: 5 });
    expect(read).toEqual({ connections: [expect.objectContaining({ id: C[0], status: 'active' })], asOf: NEW });
    expect(lake.queries[0]).not.toMatch(/tenant_id =/);
    await expect(readFleetConnectionsLake(lake.engine, { page: 1, pages: 2 })).rejects.toThrow(/refused rather than cut/);
    const other = lakeOf([], [conn(C[0], NEW, {}, '01JTENANT00000000000000002')]);
    await expect(readFleetConnectionsLake(other.engine)).rejects.toThrow(/outside connection/);
  });

  it('asks for each connection’s latest version only, so a busy connection’s many versions neither cut the walk nor lengthen it', async () => {
    // A busy connection sends a version each interval: far more than twice the page.
    const many = Array.from({ length: 9 }, (_, i) => conn(C[1], `2026-11-1${i}T00:00:00.000Z`, { status: i === 8 ? 'expired' : 'active' }));
    const lake = lakeOf([], [conn(C[0], NEW), ...many, conn(C[2], NEW)]);
    const read = await readFleetConnectionsLake(lake.engine, { page: 1, pages: 3 });
    expect(read.connections.map((c) => [c.id, c.status])).toEqual([[C[0], 'active'], [C[1], 'expired'], [C[2], 'active']]);
    expect(lake.queries).toHaveLength(3);
    // An engine that answered every version anyway: a step holding one key alone is refused, not taken as the end.
    const versions = { query: async () => many.slice(0, 3) };
    await expect(readFleetConnectionsLake(versions, { page: 1, pages: 3 })).rejects.toThrow(new RegExp(`connection ${C[1]} has more versions`));
  });
});

describe('admin log history across the window (K-70)', () => {
  // The directory still holds everything (no prune yet); the lake holds the two old rows.
  const all = [entry('A1', OLD), entry('A2', OLD), entry('B1', NEW), entry('B2', NEW)];

  it('off reads the directory alone, and a read inside the window never asks the lake', async () => {
    const { admin } = adminOf(all);
    const lake = lakeOf(all.slice(0, 2));
    expect((await readAdminLogHistory(deps(admin, lake.engine, 'off'), { limit: 10 })).map((e) => e.id)).toEqual(['A1', 'A2', 'B1', 'B2']);
    await readAdminLogHistory(deps(admin, lake.engine, 'on'), { since: NEW, limit: 10 });
    expect(lake.queries).toEqual([]);
  });

  it('on answers the admin log from the directory and still checks the lake: its lake row is a projection (#3481)', async () => {
    // Ops failures, sweep runs and model usage are read across the seam (directory-lake-history.test.ts).
    const { admin } = adminOf(all);
    const lake = lakeOf([all[0]!]);
    const reported: Record<string, unknown>[] = [];
    const d = deps(admin, lake.engine, 'on', (l) => reported.push(l));
    expect((await readAdminLogHistory(d, { order: 'desc', limit: 10 })).map((e) => e.id)).toEqual(['B2', 'B1', 'A2', 'A1']);
    expect((await readWholeAdminLog(d, { tenantId: T1 as never })).map((e) => e.id)).toEqual(['A1', 'A2', 'B1', 'B2']);
    expect(reported[0]).toEqual({ compare: 'admin_log', directory: 2, lake: 1, missing: ['A2'], first: 'A2' });
  });

  it('once its window is allowed, on reads the admin rows before that window from the lake, cut at its own length', async () => {
    // Pruned to 60 days: the directory keeps B0 (46 days old, past the default 35) and the new rows.
    const MID = '2026-10-10T00:00:00.000Z';
    const kept = [entry('B0', MID), entry('B1', NEW), entry('B2', NEW)];
    const { admin } = adminOf(kept);
    const lake = lakeOf([entry('A1', OLD), entry('A2', OLD), ...kept]);
    const windowed = { ...deps(admin, lake.engine, 'on'), windows: { admin_log: 60 } };
    expect((await readAdminLogHistory(windowed, { limit: 10 })).map((e) => e.id)).toEqual(['A1', 'A2', 'B0', 'B1', 'B2']);
    expect(lake.queries.every((q) => q.includes(`at < '${new Date(NOW - 60 * 86_400_000).toISOString()}'`))).toBe(true);
    // Without its window, the admin log is read as compare: the rows the prune took are not there.
    expect((await readAdminLogHistory(deps(admin, lake.engine, 'on'), { limit: 10 })).map((e) => e.id)).toEqual(['B0', 'B1', 'B2']);
  });

  it('shows a row the prune kept past the window once, across the cut, across a page and in the export', async () => {
    // A2 is an open rewind's row: older than the window, kept in the directory, and in the lake like every row.
    const open = entry('A2', OLD, T1, 'rewindIssuer');
    const inDirectory = [open, entry('B1', NEW), entry('B2', NEW)];
    const { admin } = adminOf(inDirectory);
    const lake = lakeOf([entry('A1', OLD), open, ...inDirectory.slice(1)]);
    const windowed = { ...deps(admin, lake.engine, 'on'), windows: { admin_log: 60 } };
    for (const order of ['asc', 'desc'] as const) {
      const ids: string[] = [];
      let cursor: string | undefined;
      for (let n = 0; n < 10; n++) {
        const page = await readAdminLogHistoryPage(windowed, { order, limit: 2, ...(cursor !== undefined ? { cursor } : {}) });
        ids.push(...page.entries.map((e) => e.id));
        const next = historyPageOf(page, 2, (e) => e.id).nextCursor;
        if (next === null) break;
        cursor = next;
      }
      expect(ids).toEqual(order === 'asc' ? ['A1', 'A2', 'B1', 'B2'] : ['B2', 'B1', 'A2', 'A1']);
    }
    expect((await readWholeAdminLog(windowed, { tenantId: T1 as never })).map((e) => e.id)).toEqual(['A1', 'A2', 'B1', 'B2']);
  });

  it("narrowed to one app, reads that app's rows on both sides of the window, scanning past the other app's in the lake (K-68 3f)", async () => {
    const MID = '2026-10-10T00:00:00.000Z';
    const app = (id: string, at: string, vertical: string) => entry(id, at, T1, 'provisionScope', vertical);
    const kept = [app('B0', MID, 'app-a'), app('B1', NEW, 'app-b'), app('B2', NEW, 'app-a')];
    const { admin } = adminOf(kept);
    const lake = lakeOf([app('A1', OLD, 'app-a'), app('A2', OLD, 'app-b'), app('A3', OLD, 'app-b'), app('A4', OLD, 'app-a'), ...kept]);
    // The lake's envelope has no app, so its other-app rows come back and are left out after the query.
    const windowed = { ...deps(admin, lake.engine, 'on'), windows: { admin_log: 60 } };
    expect((await readAdminLogHistory(windowed, { vertical: 'app-a', limit: 10 })).map((e) => e.id)).toEqual(['A1', 'A4', 'B0', 'B2']);
    expect((await readAdminLogHistory(windowed, { vertical: 'app-b', order: 'desc', limit: 10 })).map((e) => e.id)).toEqual(['B1', 'A3', 'A2']);
  });

  it('says which half it did not read where the directory no longer holds it, and a lake that fails answers the window when asked (K-68, K-70)', async () => {
    // Pruned to 60 days: the rows before it are in the lake alone.
    const MID = '2026-10-10T00:00:00.000Z';
    const kept = [entry('B0', MID), entry('B1', NEW)];
    const { admin } = adminOf(kept);
    const lake = lakeOf([entry('A1', OLD), ...kept]);
    const before = new Date(NOW - 60 * 86_400_000).toISOString();
    const failing = { query: async () => { throw new Error('lake down'); } };
    const windowed = (mode: DirectoryLakeReads, engine: typeof lake.engine | null = lake.engine) => ({ ...deps(admin, (engine ?? undefined) as never, mode), windows: { admin_log: 60 } });
    const read = (d: ReturnType<typeof windowed>, f: { since?: string; until?: string } = {}, failure = true) =>
      readAdminLogHistoryPage(d, { limit: 10, ...f }, { windowOnLakeFailure: failure });
    // Only reads `on` reach here with a window: the worker allows the admin log's prune, and so its window, only then.
    for (const [label, d, why] of [
      ['no lake', windowed('on', null), 'unbound'],
      ['lake failed', windowed('on', failing), 'failed'],
    ] as const) {
      const page = await read(d);
      expect(page.entries.map((e) => e.id), label).toEqual(['B0', 'B1']);
      expect(page.notRead, label).toEqual({ half: 'lake', why, before });
    }
    // Wholly before the window, a failed lake answers nothing and says so.
    expect(await read(windowed('on', failing), { until: OLD })).toEqual({ entries: [], resume: null, notRead: { half: 'lake', why: 'failed', before } });
    // Read, inside the window, or with the directory still holding everything: nothing is said.
    expect((await read(windowed('on'))).notRead).toBeUndefined();
    expect((await read(windowed('on', failing), { since: NEW })).notRead).toBeUndefined();
    // The known gap, not a guarantee: a read handed no window believes the directory holds every row. Correct while
    // nothing is pruned; after a prune, reads turned away from `on` would answer short here without saying so.
    expect((await readAdminLogHistoryPage(deps(admin, failing as never, 'off'), { limit: 10 })).notRead).toBeUndefined();
    // Not asked for the window alone, a failed lake fails the read, as a sum needs it to.
    await expect(read(windowed('on', failing), {}, false)).rejects.toThrow('lake down');
  });

  it('refuses the export and the bare list rather than give the admin log without the rows only the lake holds', async () => {
    const { admin } = adminOf([entry('B1', NEW)]);
    const windowed = { ...deps(admin, undefined as never, 'on'), windows: { admin_log: 60 } };
    const refused = (what: string) => ({ status: 503, message: expect.stringContaining(`${what} is not given until a lake is bound`) });
    await expect(readWholeAdminLog(windowed, { tenantId: T1 as never })).rejects.toMatchObject(refused('the export'));
    await expect(readAdminLogHistory(windowed, { limit: 10 })).rejects.toMatchObject(refused('the list'));
  });

  it('compare answers from the directory and reports the rows the lake does not hold', async () => {
    const { admin } = adminOf(all);
    const lake = lakeOf([all[0]!]);
    const reported: Record<string, unknown>[] = [];
    const page = await readAdminLogHistory(deps(admin, lake.engine, 'compare', (l) => reported.push(l)), { limit: 10 });
    expect(page.map((e) => e.id)).toEqual(['A1', 'A2', 'B1', 'B2']);
    expect(reported).toEqual([{ compare: 'admin_log', directory: 2, lake: 1, missing: ['A2'], first: 'A1' }]);
  });
});

describe('the reads switch (K-70)', () => {
  it('is one mode for all or a mode per named data set, and refuses anything else', () => {
    expect([undefined, ' ', 'off', 'compare', 'on'].map(parseDirectoryLakeReads)).toEqual(['off', 'off', 'off', 'compare', 'on']);
    expect(parseDirectoryLakeReads('ops_failures:on, model_usage:compare')).toEqual({ ops_failures: 'on', model_usage: 'compare' });
    for (const bad of ['yes', 'ops_failures', 'ops_failure:on', 'ops_failures:on,', 'ops_failures:on,ops_failures:off', 'ops_failures:on:off']) {
      expect(() => parseDirectoryLakeReads(bad), bad).toThrow(/directory lake reads/);
    }
  });
});

describe('which data sets the prune may take (K-70)', () => {
  it('allows only a data set whose history is read from the lake and whose lake row is whole, and only while reads are on', () => {
    const projection = 'its whole archive is off (DIRECTORY_LAKE_ADMIN_ARCHIVE), so the lake holds only its projection (#3481)';
    expect(prunableDirectoryDatasets(['admin_log', 'model_usage', 'cost_days', 'access_log'], 'on')).toEqual({
      allowed: ['model_usage', 'cost_days', 'access_log'],
      refused: [{ dataset: 'admin_log', reason: projection }],
    });
    // The access log has no history reader to wait for, so reads off do not hold its window (#3481).
    expect(prunableDirectoryDatasets(['model_usage', 'access_log'], 'off')).toEqual({
      allowed: ['access_log'],
      refused: [{ dataset: 'model_usage', reason: 'DIRECTORY_LAKE_READS is off for it, not on' }],
    });
    // Read data set by data set, each is judged by its own mode.
    expect(prunableDirectoryDatasets(['request_days', 'model_usage'], parseDirectoryLakeReads('request_days:on, model_usage:compare'))).toEqual({
      allowed: ['request_days'],
      refused: [{ dataset: 'model_usage', reason: 'DIRECTORY_LAKE_READS is compare for it, not on' }],
    });
    // `all` does not name the access log, so a switch set to it before this PR prunes no access row.
    expect(prunableDirectoryDatasets(['cost_days', 'access_log'], 'on', true)).toEqual({
      allowed: ['cost_days'],
      refused: [{ dataset: 'access_log', reason: 'it is windowed on its lake copy, so the switch must name it after the census; all does not' }],
    });
  });

  it('refuses the admin log until it is named, archived whole, given a window and read on, and then allows it', () => {
    const ready = { archive: true, windowDays: 90 };
    const judge = (setting: Parameters<typeof prunableDirectoryDatasets>[1], adminLog: { archive: boolean; windowDays: number | null }, all = false) =>
      prunableDirectoryDatasets(['admin_log'], setting, all, adminLog).refused[0]?.reason ?? 'allowed';
    expect(judge('on', ready, true)).toBe('the admin log is pruned only when the switch names it, after its census; all does not');
    expect(judge('on', { ...ready, archive: false })).toMatch(/whole archive is off/);
    expect(judge('on', { ...ready, windowDays: null })).toBe('no window is chosen for it (DIRECTORY_LAKE_ADMIN_WINDOW_DAYS)');
    expect(judge(parseDirectoryLakeReads('admin_log:compare'), ready)).toBe('DIRECTORY_LAKE_READS is compare for it, not on');
    // Every switch set: no decision reads it as its own record any more (ADMIN_LOG_RECORD_READERS is
    // empty), so it is allowed, and the kernel's archive check is what still stands before the prune.
    expect(ADMIN_LOG_RECORD_READERS).toEqual([]);
    expect(judge(parseDirectoryLakeReads('admin_log:on'), ready)).toBe('allowed');
    expect(prunableDirectoryDatasets(['admin_log', 'cost_days'], 'on', false, ready).allowed).toEqual(['admin_log', 'cost_days']);
  });

  it('refuses the ops failures and the sweep runs whoever names them, saying why, since their lake rows leave out the text (#3481)', () => {
    // A switch that already names one, with everything else set as for a data set the prune takes.
    for (const all of [false, true]) {
      const { allowed, refused } = prunableDirectoryDatasets(['ops_failures', 'sweep_runs', 'cost_days'], 'on', all);
      expect(allowed).toEqual(['cost_days']);
      expect(refused).toEqual([
        { dataset: 'ops_failures', reason: expect.stringMatching(/^its message and reference never reach the lake, .*access log.*2026-12-08.*keeps every ops_failures row/) },
        { dataset: 'sweep_runs', reason: expect.stringMatching(/^its error never reaches the lake, .*keeps every sweep_runs row/) },
      ]);
    }
  });

  it('reads the admin window as off unless it is a whole number of days no shorter than the default window', () => {
    for (const off of [undefined, '', ' off ']) expect(parseDirectoryLakeAdminWindow(off)).toBeNull();
    expect(parseDirectoryLakeAdminWindow('35')).toBe(35);
    expect(parseDirectoryLakeAdminWindow(' 400 ')).toBe(400);
    for (const bad of ['34', '0', '-40', '40.5', '1e3', '3651', 'on', '90d']) {
      expect(() => parseDirectoryLakeAdminWindow(bad), bad).toThrow(/admin window/);
    }
  });
});

describe('the lake retention a prune requires (K-70)', () => {
  it('reads only none or a whole number of days, and never reads a typo as none', () => {
    expect(parseDirectoryLakeRetention(undefined)).toEqual({ kind: 'undeclared' });
    expect(parseDirectoryLakeRetention(' ')).toEqual({ kind: 'undeclared' });
    expect(parseDirectoryLakeRetention('none')).toEqual({ kind: 'none' });
    expect(parseDirectoryLakeRetention(' 430 ')).toEqual({ kind: 'days', days: 430 });
    for (const bad of ['None', 'off', '0', '-5', '40.5', '1e3', '400d', 'forever', '36501']) {
      expect(parseDirectoryLakeRetention(bad).kind, bad).toBe('invalid');
    }
  });

  it('refuses every prune unless the declared retention is none or outlasts the window by 30 days', () => {
    const ready = { archive: true, windowDays: 397 };
    const judge = (retention: string | undefined, dataset: 'admin_log' | 'ops_failures' | 'model_usage') =>
      prunableUnguarded([dataset], 'on', false, ready, parseDirectoryLakeRetention(retention)).refused[0]?.reason ?? 'allowed';
    expect(judge(undefined, 'ops_failures')).toMatch(/retention is not declared/);
    expect(judge('banana', 'ops_failures')).toMatch(/not read as none/);
    expect(judge('34', 'ops_failures')).toMatch(/declared to keep 34 days, less than this window \(35\) plus 30/);
    expect(judge('65', 'model_usage')).toBe('allowed');
    // The admin log is held to its own, longer window.
    expect(judge('426', 'admin_log')).toMatch(/less than this window \(397\) plus 30/);
    expect(judge('427', 'admin_log')).toBe('allowed');
    expect(judge('none', 'admin_log')).toBe('allowed');
    expect(lakeRetentionRefusal({ kind: 'none' }, 9999)).toBeNull();
    // With none declared at all, nothing is allowed by default: the guard is closed unless opened.
    expect(prunableUnguarded(['ops_failures', 'access_log'], 'on').allowed).toEqual([]);
  });
});
