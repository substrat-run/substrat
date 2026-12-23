import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO, OpsFailureQuery, OpsFailureRow } from '../src/control-plane-do.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The failure ledger is asked for one scope and one operation by the event drain, per scope its deployment
 * does not hold and mostly for a row that is not there. Without an index a miss read all ~182,000 rows in
 * production. The reads here are the directory's own `listOpsFailures`, so the statement is the one it
 * builds, judged by the rows it read (what a Durable Object bills) and by its plan.
 */
const INDEX = '_substrat_ops_failures_scope';
const ROWS = 3_000;
const T = ulid();
const FILED = ulid();
const SINCE = '2026-12-16T00:00:00.000Z';

describe('the failure ledger is read by scope and operation through an index', () => {
  const name = `ops-failures-scope-${ulid()}`;
  // A fresh stub each time: `state.abort()` poisons the one it was called through.
  const stub = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name));

  /** What the directory's own read of `query` cost, and how it was planned. */
  const read = (query: OpsFailureQuery) =>
    runInDurableObject(stub(), async (instance, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      const seen: { query: string; bindings: unknown[]; cursor: { rowsRead: number } }[] = [];
      sql.exec = ((q: string, ...bindings: unknown[]) => {
        const cursor = exec(q, ...bindings);
        if (q.startsWith('SELECT * FROM _substrat_ops_failures')) seen.push({ query: q, bindings, cursor });
        return cursor;
      }) as typeof sql.exec;
      try {
        const rows = await (instance as unknown as ControlPlaneDO).listOpsFailures(query);
        expect(seen).toHaveLength(1);
        const one = seen[0]!;
        const plan = exec(`EXPLAIN QUERY PLAN ${one.query}`, ...(one.bindings as SqlStorageValue[])).toArray().map((r) => String(r['detail'])).join(' | ');
        return { found: rows.length, rowsRead: one.cursor.rowsRead, plan };
      } finally {
        sql.exec = exec;
      }
    });

  const notHeld = (scopeId: string, since?: string): OpsFailureQuery => ({ scopeId, operation: 'sweep.event-drain', limit: 1, ...(since ? { since } : {}) });

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    // A directory from before the index, with a history: 40 scopes of one tenant, and the one row asked for the oldest.
    await runInDurableObject(stub(), (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`DROP INDEX IF EXISTS ${INDEX}`);
      sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${ROWS})
         INSERT INTO _substrat_ops_failures (id, actor, operation, tenant_id, scope_id, vertical, message, at)
         SELECT printf('00%024d', i), 'a', CASE i WHEN 1 THEN 'sweep.event-drain' ELSE 'scope.lifecycle' END, ?,
                CASE i WHEN 1 THEN ? ELSE 'scope-' || (i % 40) END, 'acme', 'm', '2026-12-01T00:00:00.000Z' FROM n`,
        T, FILED,
      );
    });
  });

  it('a miss read the whole ledger before it; a directory gets it on its next start, and a miss reads nothing', async () => {
    expect((await read(notHeld(ulid(), SINCE))).rowsRead).toBeGreaterThanOrEqual(ROWS);

    await runInDurableObject(stub(), (_i, state) => state.abort('start a directory from before the index')).catch(() => undefined);

    const cases = {
      'a miss in the window': await read(notHeld(ulid(), SINCE)),
      'a miss over the whole ledger': await read(notHeld(ulid())),
      'an old row, outside the window': await read(notHeld(FILED, SINCE)),
      'an old row, found': await read(notHeld(FILED)),
    };
    for (const [what, r] of Object.entries(cases)) {
      expect({ what, cheap: r.rowsRead <= 3, plan: r.plan }).toEqual({ what, cheap: true, plan: expect.stringContaining(INDEX) });
      expect(r.plan, what).not.toContain('TEMP B-TREE');
    }
    expect(Object.values(cases).map((r) => r.found)).toEqual([0, 0, 0, 1]);
  });

  it('leaves the newest page of a tenant, of a tenant’s scope and of an app on the indexes that end at the limit', async () => {
    for (const query of [{ tenantId: T }, { tenantId: T, scopeId: 'scope-7' }, { vertical: 'acme' }]) {
      const page = await read({ ...query, limit: 5 });
      expect(page.found).toBe(5);
      expect(page.plan).not.toContain('TEMP B-TREE');
      expect(page.plan).not.toContain(INDEX);
    }
  });

  it('costs one row written on a failure that names a scope, and none on one that does not', async () => {
    const written = await runInDurableObject(stub(), (_i, state) => {
      const sql = state.storage.sql;
      const insert = (scopeId: string | null) => {
        const row: Partial<OpsFailureRow> = { id: ulid(), actor: 'a', operation: 'o', scope_id: scopeId, message: 'm', at: SINCE };
        return sql.exec(
          'INSERT INTO _substrat_ops_failures (id, actor, operation, scope_id, message, at) VALUES (?, ?, ?, ?, ?, ?)',
          ...(Object.values(row) as SqlStorageValue[]),
        ).rowsWritten;
      };
      return { scoped: insert('scope-1'), unscoped: insert(null) };
    });
    expect(written.scoped - written.unscoped).toBe(1);
  });
});
