import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { ControlPlaneDO, type SweepRunRow } from '../src/control-plane-do.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * #1572, Durable Object half: `_substrat_sweep_runs_intent` gains `kind` on a directory
 * DO that ALREADY HAS the old `(request_id, unit)` index — which is production, where
 * the directory DO has been constructed many times before this code ever runs.
 *
 * `DIRECTORY_DDL` says `CREATE UNIQUE INDEX IF NOT EXISTS`, which matches on the name, so
 * changing its column list reaches a fresh DO and no existing one. A test that starts
 * from a fresh DO passes either way; every case here starts from one carrying the old
 * index, staged by constructing a SECOND `ControlPlaneDO` over storage the first one
 * built and then put back — new code, old storage, which is what a deploy is.
 */

/** The index as `origin/main` created it before #1572, byte for byte. */
const LEGACY_INDEX =
  'CREATE UNIQUE INDEX IF NOT EXISTS _substrat_sweep_runs_intent ON _substrat_sweep_runs (request_id, unit)';

/** Unique on (request_id, unit), including two NULL request ids on one unit. */
const LEGACY_ROWS = [
  ['01JLEGACYROWAAAAAAAAAAAAA1', 'schedule', 'scope-1:acme/tick', 'ok', '01JLEGACYINTENTAAAAAAAAAAA'],
  ['01JLEGACYROWAAAAAAAAAAAAA2', 'schedule', 'scope-1:acme/rest', 'skipped', '01JLEGACYINTENTAAAAAAAAAAA'],
  ['01JLEGACYROWAAAAAAAAAAAAA3', 'connector', 'conn-1', 'ok', null],
  ['01JLEGACYROWAAAAAAAAAAAAA4', 'connector', 'conn-1', 'failed', null],
] as const;

const row = (over: Partial<SweepRunRow> & Pick<SweepRunRow, 'kind' | 'unit' | 'outcome'>): SweepRunRow => ({
  id: ulid(),
  tenant_id: null,
  scope_id: null,
  vertical: null,
  version: null,
  operation: null,
  connection_id: null,
  error: null,
  elapsed_ms: null,
  request_id: null,
  event_type: null,
  observed_at: null,
  platform_requests: null,
  at: new Date().toISOString(),
  ...over,
});

describe('#1572: a directory DO carrying the (request_id, unit) index', () => {
  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
  });

  /** A directory DO built by this code, with the previous release's index put back. */
  const legacyDirectory = async () => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`sweep-intent-${ulid()}`));
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec('DROP INDEX _substrat_sweep_runs_intent');
      state.storage.sql.exec(LEGACY_INDEX);
      for (const r of LEGACY_ROWS) {
        state.storage.sql.exec(
          'INSERT INTO _substrat_sweep_runs (id, kind, unit, outcome, request_id, at) VALUES (?, ?, ?, ?, ?, ?)',
          ...r,
          '2099-01-01T00:00:00.000Z',
        );
      }
    });
    return stub;
  };

  const indexColumns = (state: DurableObjectState) =>
    (
      state.storage.sql
        .exec("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = '_substrat_sweep_runs_intent'")
        .toArray()[0] as { sql: string } | undefined
    )?.sql
      .replace(/^[^(]*\(/, '')
      .replace(/\)\s*$/, '')
      .split(',')
      .map((c) => c.trim());
  const storedRows = (state: DurableObjectState) =>
    state.storage.sql.exec('SELECT id, kind, unit, outcome, request_id, at FROM _substrat_sweep_runs ORDER BY id').toArray();

  it('is staged for real: the old index is in place and swallows the second kind', async () => {
    // The negative control: a staging step that quietly failed would leave the new index
    // in place, and every case below would pass against the wrong store.
    const stub = await legacyDirectory();
    const { columns, written } = await runInDurableObject(stub, (_instance, state) => ({
      columns: indexColumns(state),
      written: state.storage.sql.exec(
        `INSERT OR IGNORE INTO _substrat_sweep_runs (id, kind, unit, outcome, request_id, at)
         VALUES ('01JSWALLOWEDAAAAAAAAAAAAAA', 'freshness', 'scope-1:acme/tick', 'failed', '01JLEGACYINTENTAAAAAAAAAAA', '2099-01-01T00:00:00.000Z')`,
      ).rowsWritten,
    }));
    expect(columns).toEqual(['request_id', 'unit']);
    // The bug: a different kind, dropped on (request_id, unit), and no error.
    expect(written).toBe(0);
  });

  it('is rebuilt with kind on construction, keeps every row, and is a no-op on the construction after', async () => {
    const stub = await legacyDirectory();
    const seen = await runInDurableObject(stub, (_instance, state) => {
      const before = storedRows(state);
      const out: { columns: string[] | undefined; rows: unknown[] }[] = [];
      for (let construction = 1; construction <= 2; construction += 1) {
        new ControlPlaneDO(state, env);
        out.push({ columns: indexColumns(state), rows: storedRows(state) });
      }
      return { before, out };
    });
    expect(seen.before).toHaveLength(LEGACY_ROWS.length);
    for (const { columns, rows } of seen.out) {
      expect(columns).toEqual(['request_id', 'kind', 'unit']);
      expect(rows).toEqual(seen.before);
    }
  });

  it('then keeps a schedule and a freshness row of one batch on one unit — and still refuses a true duplicate', async () => {
    const stub = await legacyDirectory();
    const counts = await runInDurableObject(stub, async (_instance, state) => {
      const cp = new ControlPlaneDO(state, env);
      const unit = 'scope-1:orders.placed';
      const request_id = '01JUPGRADEDINTENTAAAAAAAAA';
      const schedule = () =>
        cp.recordSweepRun(row({ kind: 'schedule', unit, outcome: 'skipped', operation: 'orders.placed', request_id }));
      const freshness = () =>
        cp.recordSweepRun(row({ kind: 'freshness', unit, outcome: 'failed', event_type: 'orders.placed', request_id }));
      await schedule();
      await freshness();
      const kinds = (await cp.listSweepRuns({ unit })).map((r) => r.kind).sort();
      // The positive twin, on the migrated index — including a row the OLD index let in.
      await schedule();
      await freshness();
      await cp.recordSweepRun(
        row({ kind: 'schedule', unit: 'scope-1:acme/tick', outcome: 'ok', request_id: '01JLEGACYINTENTAAAAAAAAAAA' }),
      );
      return {
        kinds,
        afterReplay: (await cp.listSweepRuns({ unit })).length,
        legacyUnit: (await cp.listSweepRuns({ unit: 'scope-1:acme/tick' })).length,
      };
    });
    expect(counts.kinds).toEqual(['freshness', 'schedule']);
    expect(counts.afterReplay).toBe(2);
    expect(counts.legacyUnit).toBe(1);
  });

  it('stores an unsupported connector outcome without a failure row', async () => {
    const stub = await legacyDirectory();
    const saved = await runInDurableObject(stub, async (_instance, state) => {
      const cp = new ControlPlaneDO(state, env);
      await cp.recordSweepRun(row({ kind: 'connector', unit: 'invoice-connection', outcome: 'unsupported', error: 'invoice sweep unavailable' }));
      return cp.listSweepRuns({ kind: 'connector', unit: 'invoice-connection' });
    });
    expect(saved).toEqual([expect.objectContaining({ outcome: 'unsupported', error: 'invoice sweep unavailable' })]);
  });
});

/**
 * #1840, Durable Object half: `platform_requests` reaches a directory DO whose
 * `_substrat_sweep_runs` was built WITHOUT it — production, where the table predates the
 * column. `CREATE TABLE IF NOT EXISTS` never adds a column to an existing table, so only the
 * constructor's ALTER can. Staged the same way as above: new code over old storage.
 */
describe('#1840: a directory DO whose sweep-run table predates platform_requests', () => {
  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
  });

  const hasColumn = (state: DurableObjectState) =>
    state.storage.sql
      .exec("SELECT name FROM pragma_table_info('_substrat_sweep_runs')")
      .toArray()
      .some((c) => (c as { name: string }).name === 'platform_requests');

  it('gains the column on construction, keeps old rows, and is a no-op on the construction after', async () => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`sweep-totals-${ulid()}`));
    const seen = await runInDurableObject(stub, async (_instance, state) => {
      state.storage.sql.exec('ALTER TABLE _substrat_sweep_runs DROP COLUMN platform_requests');
      state.storage.sql.exec(
        "INSERT INTO _substrat_sweep_runs (id, kind, unit, outcome, at) VALUES ('01JOLDROWAAAAAAAAAAAAAAAAA', 'connector', 'conn-1', 'ok', '2099-01-01T00:00:00.000Z')",
      );
      const staged = hasColumn(state); // the negative control: the staging really removed it
      const constructions: boolean[] = [];
      let cp!: ControlPlaneDO;
      for (let construction = 1; construction <= 2; construction += 1) {
        cp = new ControlPlaneDO(state, env);
        constructions.push(hasColumn(state));
      }
      const totals = { scopes: 1, drained: 2, done: 1, failed: 0, pending: 1, skipped: 0, unreachable: 0, unsettleable: 0 };
      await cp.recordSweepRun(row({ kind: 'platform-request', unit: 'fleet', outcome: 'ok', platform_requests: JSON.stringify(totals) }));
      return {
        staged,
        constructions,
        old: (await cp.listSweepRuns({ unit: 'conn-1' }))[0]?.platformRequests,
        written: (await cp.listSweepRuns({ kind: 'platform-request', unit: 'fleet', limit: 1 }))[0]?.platformRequests,
        totals,
      };
    });
    expect(seen.staged).toBe(false);
    expect(seen.constructions).toEqual([true, true]);
    expect(seen.old).toBeNull();
    expect(seen.written).toEqual(seen.totals);
  });
});

/**
 * #3395's finding: a directory whose `_substrat_sweep_runs` predates `request_id` (#1232, created
 * before #1262 added the column and its dedupe index). `DIRECTORY_DDL` created the index in its loop,
 * before `ensureDirectoryColumns` added the column, so every construction threw "no such column:
 * request_id" and the column never arrived: the test directory, unable to start from 2026-09-07.
 */
describe('a directory DO whose _substrat_sweep_runs predates request_id', () => {
  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
  });

  it('constructs, gains the column and the index, and keeps its rows', async () => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`sweep-precolumn-${ulid()}`));
    const seen = await runInDurableObject(stub, async (_instance, state) => {
      const sql = state.storage.sql;
      // The table as it stood before #1262: no request_id, event_type, observed_at or platform_requests.
      sql.exec('DROP TABLE _substrat_sweep_runs');
      sql.exec(`CREATE TABLE _substrat_sweep_runs (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, unit TEXT NOT NULL, outcome TEXT NOT NULL,
        tenant_id TEXT, scope_id TEXT, vertical TEXT, version TEXT, operation TEXT,
        connection_id TEXT, error TEXT, elapsed_ms INTEGER, at TEXT NOT NULL)`);
      sql.exec(
        `INSERT INTO _substrat_sweep_runs (id, kind, unit, outcome, at) VALUES ('01JPRECOLUMNROWAAAAAAAAAAA', 'connector', 'conn-1', 'ok', '2099-01-01T00:00:00.000Z')`,
      );
      new ControlPlaneDO(state, env);
      const columns = (sql.exec(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = '_substrat_sweep_runs'`).one() as { sql: string }).sql;
      return { columns, index: indexSql(state), rows: sql.exec('SELECT id FROM _substrat_sweep_runs').toArray() };
    });
    expect(seen.columns).toMatch(/request_id/);
    expect(seen.index).toMatch(/\(request_id, kind, unit\)/);
    expect(seen.rows).toEqual([{ id: '01JPRECOLUMNROWAAAAAAAAAAA' }]);
  });
});

const indexSql = (state: DurableObjectState): string | undefined =>
  (
    state.storage.sql
      .exec("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = '_substrat_sweep_runs_intent'")
      .toArray()[0] as { sql: string } | undefined
  )?.sql;
