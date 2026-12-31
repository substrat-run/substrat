import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { DO_SQL_LIMITS, exportedSinceQuery, exportReadQuery } from '@substrat-run/kernel';

declare const __PROBE_DO_LIMITS__: boolean;

/**
 * WHERE the SQL limits in `DO_SQL_LIMITS` come from (#1741): measured, on a real Durable Object's
 * SQLite, not read from documentation. The node adapter enforces the same values on `ctx.sql`
 * (`guardSqlLimits`) and `contract-tests/src/sql-limits-suite.ts` proves the two refuse the same
 * statements with the same words. That parity is only as good as these numbers, so this file is
 * what goes red first if workerd moves one.
 *
 * Two halves, because they answer different questions:
 *
 *  - **The boundary** (always runs): each limit is exactly passable and one past it is refused with
 *    the pinned message. It is a pin, not a search, so it builds only statements at the limit.
 *  - **The measurement** (opt in: `SUBSTRAT_PROBE_DO_LIMITS=1 pnpm --filter
 *    @substrat-run/adapter-cloudflare test`): FINDS each limit by growing a statement until the
 *    Durable Object refuses it, over a range wide of the pinned value. Re-run it when workerd is
 *    bumped, and update `DO_SQL_LIMITS` if a number moved. It is not in CI because it crashed the
 *    Linux workerd there (`kj/table.c++: HashIndex detected hash table inconsistency`, then
 *    SIGSEGV, in the shared pool) on every run of #1758 that included it, and on none without it,
 *    while macOS ran it clean. The trigger is one of its search patterns, not the boundary statements
 *    above (which run in CI, and in `contract-data.test.ts`). It is a workerd fault, not a limit.
 *    The opt-in is decided in `vitest.config.ts`, because `process.env` inside workerd is not the
 *    runner's.
 */

type Trial = (n: number) => { sql: string; params?: unknown[] };

// ONE Durable Object for the file, on a name of its own.
const run = async <T>(fn: (sql: SqlStorage) => T): Promise<T> => {
  const stub = env.SCOPE.get(env.SCOPE.idFromName('do-sql-limits'));
  return runInDurableObject(stub, (_instance, state) => fn(state.storage.sql));
};

const attempt = (sql: SqlStorage, t: Trial, n: number): string => {
  const { sql: q, params = [] } = t(n);
  try {
    sql.exec(q, ...(params as never[])).toArray();
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
};

const terms = (n: number, op: string): string => Array.from({ length: n }, (_, i) => `SELECT ${i}`).join(` ${op} `);
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(',');

const { compoundTerms, boundParameters, statementBytes, likePatternBytes, columns } = DO_SQL_LIMITS;
const compoundTrial = (op: string): Trial => (n) => ({ sql: terms(n, op) });
const paramTrial: Trial = (n) => ({ sql: `SELECT 1 WHERE 1 IN (${marks(n)})`, params: Array(n).fill(1) });
const lengthTrial: Trial = (n) => ({ sql: `SELECT '${'a'.repeat(n - "SELECT ''".length)}'` });
const cols = (n: number): string => Array.from({ length: n }, (_, i) => `c${i}`).join(', ');
// A fresh table name per trial: a CREATE that succeeds must not collide with the next.
let tableSeq = 0;
const tableTrial: Trial = (n) => ({ sql: `CREATE TABLE wide_${tableSeq++} (${cols(n)})` });
const resultTrial: Trial = (n) => ({ sql: `SELECT ${Array.from({ length: n }, (_, i) => i).join(', ')}` });
const likeTrial: Trial = (n) => ({ sql: `SELECT 'x' LIKE ?`, params: ['%' + 'a'.repeat(n - 2) + '%'] });

describe('the SQL limits of a Durable Object: the boundary (#1741)', () => {
  for (const op of ['UNION ALL', 'UNION', 'INTERSECT', 'EXCEPT']) {
    it(`compound SELECT terms: ${compoundTerms} ${op} terms run, one more is refused`, async () => {
      const [at, past] = await run((sql) => [
        attempt(sql, compoundTrial(op), compoundTerms),
        attempt(sql, compoundTrial(op), compoundTerms + 1),
      ]);
      expect(at).toBe('ok');
      expect(past).toBe('too many terms in compound SELECT: SQLITE_ERROR');
    });
  }

  it('a multi-row VALUES list is NOT a compound', async () => {
    const outcome = await run((sql) =>
      attempt(sql, (n) => ({ sql: `SELECT * FROM (VALUES ${Array.from({ length: n }, () => '(?)').join(',')})`, params: Array(n).fill(1) }), boundParameters),
    );
    expect(outcome).toBe('ok');
  });

  it('a subquery, a CTE body and the statement around them each count their own terms', async () => {
    const outcome = await run((sql) =>
      attempt(
        sql,
        () => ({
          sql: `WITH c AS (${terms(compoundTerms, 'UNION ALL')}) SELECT * FROM (${terms(compoundTerms, 'UNION ALL')}) UNION ALL ${terms(compoundTerms - 1, 'UNION ALL')}`,
        }),
        1,
      ),
    );
    expect(outcome).toBe('ok');
  });

  it('bound parameters: 100 run, the 101st is refused at its own byte offset', async () => {
    const [at, past] = await run((sql) => [attempt(sql, paramTrial, boundParameters), attempt(sql, paramTrial, boundParameters + 1)]);
    expect(at).toBe('ok');
    expect(past).toBe(`too many SQL variables at offset ${'SELECT 1 WHERE 1 IN ('.length + 2 * boundParameters}: SQLITE_ERROR`);
  });

  it('a numbered parameter past the limit', async () => {
    const outcome = await run((sql) =>
      attempt(sql, (n) => ({ sql: `SELECT ?${n}`, params: Array(n).fill(1) }), boundParameters + 1),
    );
    expect(outcome).toBe(`variable number must be between ?1 and ?${boundParameters} at offset 7: SQLITE_ERROR`);
  });

  it('a named parameter counts once however often it is written', async () => {
    const outcome = await run((sql) =>
      attempt(sql, (n) => ({ sql: `SELECT ${Array.from({ length: n }, () => ':a').join('+')}`, params: [1] }), 60),
    );
    expect(outcome).toBe('ok');
  });

  it('an extended $name (:: and a (…) suffix) is ONE parameter: 100 distinct ones run, 101 are refused', async () => {
    const extended: Trial = (n) => ({
      sql: `SELECT 1 WHERE 1 IN (${Array.from({ length: n }, (_, i) => `$ns${i}::part${i}(arg${i})`).join(',')})`,
      params: Array(n).fill(1),
    });
    const [at, past] = await run((sql) => [attempt(sql, extended, boundParameters), attempt(sql, extended, boundParameters + 1)]);
    expect(at).toBe('ok');
    expect(past).toMatch(/^too many SQL variables at offset \d+: SQLITE_ERROR$/);
  });

  it('the way round the limit: one JSON array through json_each carries any number of values', async () => {
    const ids = Array.from({ length: boundParameters * 5 }, (_, i) => `id-${i}`);
    const count = await run(
      (sql) =>
        sql
          .exec(`SELECT COUNT(*) AS n FROM (SELECT 'id-3' AS id UNION ALL SELECT 'id-499' UNION ALL SELECT 'other') WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))
          .one().n,
    );
    expect(count).toBe(2);
  });

  it('statement length: exactly 100 000 bytes run, one more is refused', async () => {
    const [at, past] = await run((sql) => [attempt(sql, lengthTrial, statementBytes), attempt(sql, lengthTrial, statementBytes + 1)]);
    expect(at).toBe('ok');
    expect(past).toBe('statement too long: SQLITE_TOOBIG');
  });

  it('columns in a table: 100 run, the 101st is refused', async () => {
    const [at, past] = await run((sql) => [attempt(sql, tableTrial, columns), attempt(sql, tableTrial, columns + 1)]);
    expect(at).toBe('ok');
    expect(past).toMatch(/^too many columns on wide_\d+: SQLITE_ERROR$/);
  });

  it('columns in a table: ADD COLUMN past 100 is refused too', async () => {
    const [at, past] = await run((sql) => {
      sql.exec(`CREATE TABLE grown (${cols(columns - 1)})`);
      return [
        attempt(sql, () => ({ sql: 'ALTER TABLE grown ADD COLUMN one_more' }), 0),
        attempt(sql, () => ({ sql: 'ALTER TABLE grown ADD COLUMN one_too_many' }), 0),
      ];
    });
    expect(at).toBe('ok');
    // ALTER builds a shadow table, so the DO names that one.
    expect(past).toBe('too many columns on sqlite_altertab_grown: SQLITE_ERROR');
  });

  it('columns in a result set: 100 run, the 101st is refused', async () => {
    const [at, past] = await run((sql) => [attempt(sql, resultTrial, columns), attempt(sql, resultTrial, columns + 1)]);
    expect(at).toBe('ok');
    expect(past).toBe('too many columns in result set: SQLITE_ERROR');
  });

  // SQLITE_LIMIT_COLUMN is checked on every SELECT core, not only the outermost projection
  // (#1811 review): a wide inner SELECT projected down to one column is refused too.
  const inner = (n: number): string => Array.from({ length: n }, (_, i) => `${i} AS c${i}`).join(', ');
  const innerShapes: Record<string, (n: number) => string> = {
    subquery: (n) => `SELECT c0 FROM (SELECT ${inner(n)})`,
    CTE: (n) => `WITH w AS (SELECT ${inner(n)}) SELECT c0 FROM w`,
    'compound arm': (n) => `SELECT 1 UNION ALL SELECT c0 FROM (SELECT ${inner(n)})`,
  };
  for (const [shape, build] of Object.entries(innerShapes)) {
    it(`columns in an inner SELECT (${shape}): ${columns} run, ${columns + 1} are refused`, async () => {
      const [at, past] = await run((sql) => [
        attempt(sql, (n) => ({ sql: build(n) }), columns),
        attempt(sql, (n) => ({ sql: build(n) }), columns + 1),
      ]);
      expect(at).toBe('ok');
      expect(past).toBe('too many columns in result set: SQLITE_ERROR');
    });
  }

  it('LIKE pattern length: 50 bytes run, one more is refused', async () => {
    const [at, past] = await run((sql) => [attempt(sql, likeTrial, likePatternBytes), attempt(sql, likeTrial, likePatternBytes + 1)]);
    expect(at).toBe('ok');
    expect(past).toBe('LIKE or GLOB pattern too complex: SQLITE_ERROR');
  });
});

/** The plan SQLite reads a statement by, its lines joined. */
const plan = (sql: SqlStorage, q: { sql: string; params: unknown[] }): string =>
  (sql.exec(`EXPLAIN QUERY PLAN ${q.sql}`, ...(q.params as never[])).toArray() as { detail: string }[])
    .map((r) => r.detail)
    .join(' | ');

/** `exportReadQuery` as it was before #1776: one `?` per type, no join. */
const oldExportRead = (types: readonly string[], after: string | null, limit: number) => ({
  sql:
    `SELECT * FROM _substrat_outbox WHERE type IN (${types.map(() => '?').join(', ')})` +
    (after === null ? '' : ' AND id > ?') +
    ' ORDER BY id LIMIT ?',
  params: [...types, ...(after === null ? [] : [after]), limit],
});

/** The slice of the ScopeDO's RPC surface the #1776 block below calls directly. */
interface ScopeInstance {
  freshnessProbe(types: string[]): Promise<Record<string, { observedAt: string | null; stateOutcome: string | null }>>;
}

/**
 * #1776: the platform's own statements that take a list bind it as ONE JSON array, so a list
 * longer than `boundParameters` runs. These lists are bounded by what a manifest declares, not
 * by a constant, so each is run here at 1.5 × the limit against a real ScopeDO's spine. The
 * plan is pinned too, because the conversion must not cost the index the old `IN (?, …)` used.
 * No stats exist in a scope (nothing runs ANALYZE), which is the state these plans are read in.
 */
describe('platform list statements past the parameter limit (#1776)', () => {
  const n = Math.floor(boundParameters * 1.5);
  const types = Array.from({ length: n }, (_, i) => `probe.t${i}`);
  const inScope = async <T>(fn: (instance: ScopeInstance, sql: SqlStorage) => T | Promise<T>): Promise<T> => {
    const stub = env.SCOPE.get(env.SCOPE.idFromName('do-sql-lists-1776'));
    return runInDurableObject(stub, (instance, state) => fn(instance as unknown as ScopeInstance, state.storage.sql));
  };

  // One event of every type, and a freshness verdict for every type: the lists below then
  // have a row to find for each entry, so a count that stopped at 100 would be visible.
  it('seeds one event and one freshness verdict per type', async () => {
    await inScope((_i, sql) => {
      sql.exec('DELETE FROM _substrat_outbox');
      types.forEach((type, i) => {
        sql.exec(
          `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor,
             entity_type, entity_id, pii_class) VALUES (?, ?, 1, ?, 't', 's', 'a', 'e', ?, 'none')`,
          `01J${String(i).padStart(23, '0')}`,
          type,
          `2026-09-25T00:00:${String(i % 60).padStart(2, '0')}.000Z`,
          String(i),
        );
        sql.exec(
          `INSERT OR REPLACE INTO _substrat_schedule_state (kind, schedule_op, last_run_at, last_status)
             VALUES ('freshness', ?, '2026-09-25T00:00:00.000Z', 'ok')`,
          `freshness:${type}`,
        );
      });
    });
  });

  it('freshnessProbe answers every declared type, observed and recorded', async () => {
    const probe = await inScope((instance) => instance.freshnessProbe(types));
    expect(Object.keys(probe)).toHaveLength(n);
    expect(Object.values(probe).every((p) => p.observedAt !== null && p.stateOutcome === 'ok')).toBe(true);
  });

  // The access path the table is read by: the plan minus json_each's own lines, and minus the
  // table's name (a join aliases it). The old form, one `?` per type, is planned for a list short
  // enough to run, and must read the same way.
  const access = (detail: string): string =>
    detail.split(' | ').find((l) => l.includes('_substrat_outbox'))!.replace(/^.*?USING /, '');
  const oldForm = (q: { sql: string; params: unknown[] }, few: readonly string[]) => ({
    sql: q.sql.replace('(SELECT value FROM json_each(?))', `(${few.map(() => '?').join(', ')})`),
    params: q.params.flatMap((p): unknown[] => (p === JSON.stringify(few) ? [...few] : [p])),
  });

  for (const after of [null, `01J${'0'.repeat(22)}9`]) {
    it(`exportReadQuery reads every exported type, by the index the old form used (after: ${after})`, async () => {
      const few = types.slice(0, 3);
      const [rows, now, before] = await inScope((_i, sql) => {
        const q = exportReadQuery(types, after, 1000);
        return [
          sql.exec(q.sql, ...(q.params as never[])).toArray().length,
          plan(sql, exportReadQuery(few, after, 1000)),
          plan(sql, oldExportRead(few, after, 1000)),
        ] as const;
      });
      expect(rows).toBe(after === null ? n : n - 10);
      expect(access(now)).toBe(access(before));
      expect(access(now)).toMatch(/INDEX _substrat_outbox_type_/);
    });
  }

  it('exportedSinceQuery counts every exported type past the mark, by the index the old form used', async () => {
    const few = types.slice(0, 3);
    const [count, now, before] = await inScope((_i, sql) => {
      const q = exportedSinceQuery(types, 0);
      const small = exportedSinceQuery(few, 0);
      return [(sql.exec(q.sql, ...(q.params as never[])).one() as { n: number }).n, plan(sql, small), plan(sql, oldForm(small, few))] as const;
    });
    expect(count).toBe(n);
    expect(access(now)).toBe(access(before));
    expect(access(now)).toContain('INDEX _substrat_outbox_type_id');
  });

  it('the drain stamp counts by the (drained_at, id) index, as the old form did', async () => {
    const few = ['a', 'b', 'c'];
    const [now, before] = await inScope((_i, sql) => {
      const small = {
        sql: 'SELECT COUNT(*) AS c FROM _substrat_outbox WHERE drained_at IS NULL AND id IN (SELECT value FROM json_each(?))',
        params: [JSON.stringify(few)],
      };
      return [plan(sql, small), plan(sql, oldForm(small, few))] as const;
    });
    expect(access(now)).toBe(access(before));
    expect(access(now)).toContain('_substrat_outbox_drained');
  });
});

/** The slice of a ControlPlaneDO the #1787 block below drives: the audit read, and the SQL it runs. */
interface ControlPlaneInstance {
  auditLog(query: { tenantId?: string; action?: string[]; limit?: number; order?: 'asc' | 'desc' }): { id: string }[];
  sql: SqlStorage;
}

/**
 * #1787: a plan that holds only while no table statistics exist is not pinned, it is lucky. A
 * platform statement never runs `ANALYZE`, but a module's `ctx.sql` can (the spine guard judges
 * write targets, not `ANALYZE`), and after it `type IN (SELECT value FROM json_each(?))` stopped
 * seeking `_substrat_outbox_type_id` and walked the primary key with a bloom filter, reading the
 * whole tail for a rare type. `exportReadQuery` has its join order pinned, and is planned here with
 * and without statistics, returning the rows the unpinned form did. The other lists are planned too.
 *
 * The rows are the issue's own shape: 20 000 of them over 50 types, read for 3 after a cursor.
 */
describe('list statements keep their index once table statistics exist (#1787)', () => {
  const rows = 20_000;
  const kinds = 50;
  const id = (i: number): string => `01J${String(i).padStart(23, '0')}`;
  const cursor = id(5_000);
  const wanted = ['probe.t1', 'probe.t2', 'probe.t3'];

  const idsOf = (sql: SqlStorage, q: { sql: string; params: unknown[] }): string[] =>
    (sql.exec(q.sql, ...(q.params as never[])).toArray() as { id: string }[]).map((r) => r.id);
  // `sqlite_stat1` does not exist until something has run ANALYZE.
  const statRows = (sql: SqlStorage): number =>
    sql.exec(`SELECT 1 FROM sqlite_master WHERE name = 'sqlite_stat1'`).toArray().length === 0
      ? 0
      : (sql.exec('SELECT COUNT(*) AS c FROM sqlite_stat1').one() as { c: number }).c;

  /** `exportReadQuery` as #1776 shipped it: `json_each` in an `IN`, and no join order. */
  const unpinnedExport = (types: readonly string[], after: string | null, limit: number) => ({
    sql:
      'SELECT * FROM _substrat_outbox WHERE type IN (SELECT value FROM json_each(?))' +
      (after === null ? '' : ' AND id > ?') +
      ' ORDER BY id LIMIT ?',
    params: [JSON.stringify(types), ...(after === null ? [] : [after]), limit],
  });
  const inScope = async <T>(fn: (sql: SqlStorage) => T): Promise<T> => {
    const stub = env.SCOPE.get(env.SCOPE.idFromName('do-sql-stats-1787'));
    return runInDurableObject(stub, (_i, state) => fn(state.storage.sql));
  };
  const inControlPlane = async <T>(fn: (i: ControlPlaneInstance, sql: SqlStorage) => T): Promise<T> => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('do-sql-stats-1787-cp'));
    return runInDurableObject(stub, (i, state) => fn(i as unknown as ControlPlaneInstance, state.storage.sql));
  };

  // Each read is asserted twice: before ANALYZE, where the pin must not have cost anything, and
  // after it, where the pin is the whole point. The seed below is the state both are read in
  // (its counts are written into the SQL: a bound JS number is a REAL, and `i % 50.0` is `1.0`).
  it('seeds 20 000 outbox rows over 50 types and as many admin-log entries over 50 actions and 200 tenants', async () => {
    await inScope((sql) => {
      sql.exec('DELETE FROM _substrat_outbox');
      sql.exec(
        `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor,
           entity_type, entity_id, pii_class)
         WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${rows - 1})
         SELECT printf('01J%023d', i), 'probe.t' || (i % ${kinds}), 1, '2026-09-25T00:00:00.000Z', 't', 's', 'a', 'e',
                CAST(i AS TEXT), 'none' FROM n`,
      );
      expect(statRows(sql)).toBe(0);
    });
    await inControlPlane((_i, sql) => {
      sql.exec('DELETE FROM _substrat_admin_log');
      sql.exec(
        `INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, at)
         WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${rows - 1})
         SELECT printf('01J%023d', i), 'a', CASE i % ${kinds} WHEN 1 THEN 'grant' WHEN 2 THEN 'transferOwner' ELSE 'probe.a' || (i % ${kinds}) END, 'probe.tenant' || (i % 200), 's', '2026-09-25T00:00:00.000Z' FROM n`,
      );
    });
  });

  // ASSESSED AND NOT PINNED: the audit log's list of actions, then `IN (SELECT value FROM json_each(?))`. After an
  // ANALYZE its paged read (`id > ?`) also walks the primary key, but a CROSS JOIN pin makes the
  // action list drive even when a more selective (tenant_id, id) index applies, and with no
  // statistics, which is the control-plane DO's state, `{ tenantId, action: [common] }` went from
  // 0.03 ms to 14.7 ms. Nothing runs ANALYZE there, so a pin buys a hypothetical case with a real one.
  // This is the real one, kept: with no statistics a tenant-narrowed action filter reads the tenant's index.
  it('the audit log narrows by tenant before the action list (no statistics: the state it runs in)', async () => {
    const [ran, got] = await inControlPlane((i, sql) => {
      // Capture the statement the producer itself sends, so the plan is read off the real one.
      const real = i.sql;
      const sent: { q: string; p: unknown[] }[] = [];
      i.sql = { exec: (q: string, ...p: unknown[]) => (sent.push({ q, p }), real.exec(q, ...(p as never[]))) } as SqlStorage;
      let entries: { id: string }[];
      try {
        entries = i.auditLog({ tenantId: 'probe.tenant1', action: ['grant', 'transferOwner'], order: 'desc', limit: 50 });
      } finally {
        i.sql = real;
      }
      const last = sent.at(-1)!;
      return [plan(sql, { sql: last.q, params: last.p }), entries] as const;
    });
    expect(ran).toContain('_substrat_admin_log_tenant (tenant_id=?)');
    expect(got.length).toBeGreaterThan(0);
  });

  const exportSeek = /_substrat_outbox_type_id \(type=\? AND id>\?\)/;

  for (const phase of ['without statistics', 'after ANALYZE'] as const) {
    if (phase === 'after ANALYZE') {
      it('ANALYZE runs on a Durable Object and leaves statistics behind (the premise)', async () => {
        await inScope((sql) => {
          sql.exec('ANALYZE');
          expect(statRows(sql)).toBeGreaterThan(0);
        });
        await inControlPlane((_i, sql) => {
          sql.exec('ANALYZE');
          expect(statRows(sql)).toBeGreaterThan(0);
        });
      });
    }

    it(`exportReadQuery seeks (type, id) and returns what the old forms did (${phase})`, async () => {
      const [now, pinned, unpinned, listed] = await inScope((sql) => {
        // A repeated type is in the list on purpose: `IN` is a set test, and the read must stay one.
        const q = exportReadQuery([...wanted, 'probe.t1'], cursor, 1000);
        return [
          plan(sql, q),
          idsOf(sql, q),
          idsOf(sql, unpinnedExport(wanted, cursor, 1000)),
          idsOf(sql, oldExportRead(wanted, cursor, 1000)),
        ] as const;
      });
      expect(now).toMatch(exportSeek);
      expect(now).not.toContain('sqlite_autoindex__substrat_outbox');
      expect(pinned).toHaveLength(3 * (rows / kinds - 100));
      expect(pinned).toEqual(unpinned);
      expect(pinned).toEqual(listed);
      expect(pinned).toEqual([...pinned].sort());
      expect(new Set(pinned).size).toBe(pinned.length);
    });

    it(`exportReadQuery without a cursor still reads by a type index, and pages by LIMIT (${phase}; a no-regression record, not a pin: the unpinned form seeks by type here too)`, async () => {
      const [now, page, expected] = await inScope((sql) => {
        const q = exportReadQuery(wanted, null, 7);
        return [plan(sql, q), idsOf(sql, q), idsOf(sql, oldExportRead(wanted, null, 7))] as const;
      });
      expect(now).toMatch(/_substrat_outbox_type_(at|id) \(type=\?\)/);
      expect(page).toHaveLength(7);
      expect(page).toEqual(expected);
    });
  }

  // The other `json_each` lists #1776 introduced, planned after statistics. None lost its index,
  // so none is pinned; this is the record that each was looked at, and the alarm if one starts to.
  it('the lists that need no pin keep their access path after ANALYZE', async () => {
    const [scope, cp] = await Promise.all([
      inScope((sql) => {
        const at = (q: string, ...p: unknown[]) => plan(sql, { sql: q, params: p });
        const ids = JSON.stringify([id(1), id(2)]);
        return {
          drain: at(
            'SELECT COUNT(*) AS c FROM _substrat_outbox WHERE drained_at IS NULL AND id IN (SELECT value FROM json_each(?))',
            ids,
          ),
          freshnessObserved: at(
            'SELECT type, MAX(occurred_at) AS at FROM _substrat_outbox WHERE type IN (SELECT value FROM json_each(?)) GROUP BY type',
            JSON.stringify(wanted),
          ),
          freshnessState: at(
            `SELECT schedule_op, last_run_at, last_status FROM _substrat_schedule_state
              WHERE kind = 'freshness' AND schedule_op IN (SELECT value FROM json_each(?))`,
            JSON.stringify(wanted.map((t) => `freshness:${t}`)),
          ),
          exportedSince: at(exportedSinceQuery(wanted, rows - 1000).sql, ...exportedSinceQuery(wanted, rows - 1000).params),
        };
      }),
      inControlPlane((_i, sql) => {
        const at = (q: string, ...p: unknown[]) => plan(sql, { sql: q, params: p });
        return {
          // `scopes` has no index on `status`: a fleet read narrows by tenant, or scans, with or without statistics.
          fleetByTenant: at(
            'SELECT * FROM scopes WHERE tenant_id = ? AND status IN (SELECT value FROM json_each(?)) AND scope_id > ? ORDER BY scope_id LIMIT ?',
            't', JSON.stringify(['suspended']), 'S', 100,
          ),
        };
      }),
    ]);
    expect(scope.drain).toContain('_substrat_outbox_drained (drained_at=? AND id=?)');
    expect(scope.freshnessObserved).toMatch(/_substrat_outbox_type_(at|id) \(type=\?\)/);
    expect(scope.freshnessState).toContain('sqlite_autoindex__substrat_schedule_state_1 (kind=? AND schedule_op=?)');
    // `exportedSinceQuery` seeks the rowid after ANALYZE, as its own doc says: it walks only what the invoke added.
    expect(scope.exportedSince).toContain('INTEGER PRIMARY KEY (rowid>?)');
    expect(cp.fleetByTenant).toContain('scopes_tenant (tenant_id=? AND scope_id>?)');
  });
});

/** The largest n in [1, hi] that runs, and what n + 1 said. Throws if `hi` itself runs. */
const limitOf = (sql: SqlStorage, t: Trial, hi: number): { max: number; refusal: string } => {
  if (attempt(sql, t, hi) === 'ok') throw new Error(`no limit found up to ${hi}`);
  let lo = 1;
  let top = hi;
  while (lo < top - 1) {
    const mid = (lo + top) >> 1;
    if (attempt(sql, t, mid) === 'ok') lo = mid;
    else top = mid;
  }
  return { max: lo, refusal: attempt(sql, t, lo + 1) };
};

describe.skipIf(!__PROBE_DO_LIMITS__)('the SQL limits of a Durable Object: the measurement (opt in, #1741)', () => {
  for (const op of ['UNION ALL', 'UNION', 'INTERSECT', 'EXCEPT']) {
    it(`finds the compound term limit: ${op}`, async () => {
      const found = await run((sql) => limitOf(sql, compoundTrial(op), 60));
      expect(found.max).toBe(compoundTerms);
    });
  }

  it('finds the bound parameter limit', async () => {
    const found = await run((sql) => limitOf(sql, paramTrial, 400));
    expect(found.max).toBe(boundParameters);
  });

  it('finds the statement length limit', async () => {
    const found = await run((sql) => limitOf(sql, lengthTrial, 250_000));
    expect(found.max).toBe(statementBytes);
  });

  it('finds the LIKE pattern limit', async () => {
    const found = await run((sql) => limitOf(sql, likeTrial, 200));
    expect(found.max).toBe(likePatternBytes);
  });

  it('a VALUES list of a thousand rows runs', async () => {
    const outcome = await run((sql) =>
      attempt(sql, (n) => ({ sql: `SELECT * FROM (VALUES ${Array.from({ length: n }, () => '(1)').join(',')})` }), 1000),
    );
    expect(outcome).toBe('ok');
  });

  it('statement length: two statements in one string count together', async () => {
    const half = `SELECT '${'a'.repeat(statementBytes * 0.6)}'`;
    const outcomes = await run((sql) => [attempt(sql, () => ({ sql: half }), 1), attempt(sql, () => ({ sql: `${half}; ${half}` }), 1)]);
    expect(outcomes).toEqual(['ok', 'statement too long: SQLITE_TOOBIG']);
  });
});

/**
 * #1811: a dump holding a table past the column cap cannot be replayed onto a Durable Object —
 * its `CREATE TABLE` is refused, and no change to the replay could help. Refused up front with a
 * sentence, before the first `CREATE`, and the transaction rolls back so the scope keeps its data.
 * Node accepts such a dump (`adapter-sqlite/test/column-cap.test.ts`): only this side cannot hold it.
 */
describe('a dump with a table over the column cap (#1811)', () => {
  const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `c${i}`);
  const table = (name: string, n: number, rows: unknown[][] = []) => ({
    name,
    ddl: `CREATE TABLE ${name} (${names(n).join(', ')})`,
    columns: names(n),
    objects: [],
    rows,
  });
  interface Importer {
    importDump(tables: unknown[]): Promise<void>;
  }
  const scopeImport = async <T>(fn: (i: Importer, sql: SqlStorage) => Promise<T>): Promise<T> => {
    const stub = env.SCOPE.get(env.SCOPE.idFromName('do-dump-columns-1811'));
    return runInDurableObject(stub, (i, state) => fn(i as unknown as Importer, state.storage.sql));
  };

  const row = names(columns).map((_, i) => i);
  const rowsOf = (sql: SqlStorage, t: string): number => sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n as number;
  const tablesOf = (sql: SqlStorage): string[] =>
    (sql.exec(`SELECT name FROM sqlite_master WHERE name LIKE 'wide_%'`).toArray() as { name: string }[]).map((r) => r.name);

  it(`a table of exactly ${columns} columns replays, rows and all`, async () => {
    await scopeImport(async (i, sql) => {
      await i.importDump([table('wide_ok', columns, [row])]);
      expect(rowsOf(sql, 'wide_ok')).toBe(1);
    });
  });

  it(`${columns + 1} columns is refused before anything is replayed, and the scope keeps what it had`, async () => {
    await scopeImport(async (i, sql) => {
      // Its own starting state: a scope holding one row, whatever ran before.
      await i.importDump([table('wide_ok', columns, [row])]);
      const err = await i.importDump([table('wide_ok', columns, []), table('wide_too_far', columns + 1)]).then(
        () => 'accepted',
        (e: Error) => e.message,
      );
      expect(err).toMatch(/^refusing this dump: table "wide_too_far" has 101 columns, and a Durable Object's SQLite holds at most 100 per table/);
      // Refused before the drop: the old table still has its row, and nothing new exists.
      expect(rowsOf(sql, 'wide_ok')).toBe(1);
      expect(tablesOf(sql)).toEqual(['wide_ok']);
    });
  });

  // #1811 review: does `SELECT *` under-count a table a dump carries? Measured on workerd: a
  // generated column IS in `SELECT *` (`columns` = `table_xinfo`, 4 = 4, where `table_info` says 2),
  // and only a virtual table's hidden columns are not, which is an fts5 table's two. A virtual
  // table never reaches the width check: a dump's schema has to be one `CREATE TABLE`, so it is
  // refused up front, by name, before any of it is replayed. So `columns` is the whole width of
  // every table a dump can carry, and no separate width is needed.
  it("a generated column is in `SELECT *`, so the dump's columns list counts it", async () => {
    const generated = (n: number) => Array.from({ length: n }, (_, k) => `g${k} GENERATED ALWAYS AS (c0) VIRTUAL`);
    await scopeImport(async (_i, sql) => {
      // 95 plain + 5 generated is 100 wide, and `SELECT *` lists all 100 (`table_info` would say 95).
      sql.exec(`CREATE TABLE wide_g (${[...names(columns - 5), ...generated(5)].join(', ')})`);
      expect(sql.exec('SELECT * FROM wide_g').columnNames).toHaveLength(columns);
      sql.exec('DROP TABLE wide_g');
    });
    await scopeImport(async (i) => {
      const ddl = `CREATE TABLE wide_g (${[...names(columns - 5), ...generated(6)].join(', ')})`;
      const listed = [...names(columns - 5), ...Array.from({ length: 6 }, (_, k) => `g${k}`)];
      await expect(i.importDump([{ name: 'wide_g', ddl, columns: listed, rows: [] }])).rejects.toThrow(/has 101 columns/);
    });
  });

  it('an fts5 table in a dump is refused up front, by name, before anything is replayed', async () => {
    await scopeImport(async (i, sql) => {
      await i.importDump([table('wide_ok', columns, [row])]);
      const fts = { name: 'wide_f', ddl: `CREATE VIRTUAL TABLE wide_f USING fts5(${names(columns - 1).join(', ')})`, columns: names(columns - 1), rows: [] };
      await expect(i.importDump([fts])).rejects.toThrow(/schema given for table "wide_f" does not begin with `CREATE TABLE wide_f \(`/);
      expect(rowsOf(sql, 'wide_ok')).toBe(1);
    });
  });

  it('a directory restore holds to the same cap', async () => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('do-dump-columns-1811-cp'));
    const [ok, past] = await runInDurableObject(stub, async (i) => {
      const cp = i as unknown as Importer & { exportDump(): { name: string; columns: string[] }[] };
      // A directory builds every table it holds (#1912), so the wide table is `tenants`, its own
      // columns and then unknown ones, which the restore adds bare.
      const own = cp.exportDump().find((t) => t.name === 'tenants')!.columns;
      const wide = (n: number) => {
        const columns = [...own, ...names(n - own.length)];
        return { name: 'tenants', ddl: `CREATE TABLE tenants (${columns.join(', ')})`, columns, rows: [] };
      };
      const attempt = (n: number) =>
        cp.importDump([wide(n)]).then(
          () => 'ok',
          (e: Error) => e.message,
        );
      return [await attempt(columns), await attempt(columns + 1)];
    });
    expect(ok).toBe('ok');
    expect(past).toMatch(/has 101 columns/);
  });
});
