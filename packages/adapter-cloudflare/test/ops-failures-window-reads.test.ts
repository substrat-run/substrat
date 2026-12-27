import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO, OpsFailureQuery } from '../src/control-plane-do.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The failure ledger is read for a time window by the pass, at its start (`unrecordedPassOf`), and by the
 * failure digest: an operation and a `since`, or a `since` alone, newest or oldest first. Ordered by `id`,
 * the planner walked the whole key to spare a sort and read every row the ledger holds, however few the
 * window has. The window is read through the index on `at` now, so a read costs the window's rows and not
 * the ledger's. Judged by the rows the directory's own `listOpsFailures` read, which a Durable Object bills,
 * and by its plan. Nothing is written.
 */
const OLD_ROWS = 4_000;
const WINDOW_ROWS = 40;
const SINCE = '2026-12-26T00:00:00.000Z';

describe('a window of the failure ledger is read through its index on time', () => {
  const name = `ops-failures-window-${ulid()}`;
  const stub = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name));

  const read = (query: OpsFailureQuery) =>
    runInDurableObject(stub(), async (instance, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      const seen: { query: string; bindings: unknown[]; cursor: { rowsRead: number; rowsWritten: number } }[] = [];
      sql.exec = ((q: string, ...bindings: unknown[]) => {
        const cursor = exec(q, ...bindings);
        if (q.includes('_substrat_ops_failures')) seen.push({ query: q, bindings, cursor });
        return cursor;
      }) as typeof sql.exec;
      try {
        const rows = await (instance as unknown as ControlPlaneDO).listOpsFailures(query);
        expect(seen).toHaveLength(1);
        const one = seen[0]!;
        const plan = exec(`EXPLAIN QUERY PLAN ${one.query}`, ...(one.bindings as SqlStorageValue[])).toArray().map((r) => String(r['detail'])).join(' | ');
        return { ids: rows.map((r) => r.id), rowsRead: one.cursor.rowsRead, rowsWritten: one.cursor.rowsWritten, plan };
      } finally {
        sql.exec = exec;
      }
    });

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    // A ledger with a history: months of other failures, and a day's window with one operation in it.
    await runInDurableObject(stub(), (_i, state) => {
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${OLD_ROWS + WINDOW_ROWS})
         INSERT INTO _substrat_ops_failures (id, actor, operation, message, at)
         SELECT printf('00%024d', i), 'a',
                CASE WHEN i > ${OLD_ROWS} AND i % 2 = 0 THEN 'sweep.platform-request' ELSE 'schedule.run' END, 'm',
                CASE WHEN i > ${OLD_ROWS} THEN '2026-12-26T12:00:00.000Z' ELSE '2026-09-01T00:00:00.000Z' END FROM n`,
      );
    });
  });

  it.each([
    ['an operation, newest first, a page', { operation: 'sweep.platform-request', since: SINCE, limit: 500, order: 'desc' }, WINDOW_ROWS / 2],
    ['an operation the window lacks', { operation: 'directory.backup.reference', since: SINCE, limit: 20 }, 0],
    ['the whole window, oldest first', { since: SINCE, order: 'asc' }, WINDOW_ROWS],
  ] as const)('%s reads the window, not the ledger', async (_name, query, found) => {
    const r = await read(query as OpsFailureQuery);
    expect(r.ids).toHaveLength(found);
    // The window's rows, each read in the index and in the table, and the index's step past its end.
    expect(r.rowsRead).toBeLessThanOrEqual(2 * WINDOW_ROWS + 2);
    expect(r.rowsWritten).toBe(0);
    expect(r.plan).toContain('USING INDEX _substrat_ops_failures_at');
  });

  it('keeps the order and the page it was asked for', async () => {
    const desc = await read({ since: SINCE, limit: 5, order: 'desc' });
    expect(desc.ids).toEqual([...Array(5)].map((_, i) => `00${String(OLD_ROWS + WINDOW_ROWS - i).padStart(24, '0')}`));
    const next = await read({ since: SINCE, limit: 5, order: 'desc', cursor: desc.ids.at(-1)! });
    expect(next.ids[0]).toBe(`00${String(OLD_ROWS + WINDOW_ROWS - 5).padStart(24, '0')}`);
    const asc = await read({ since: SINCE, limit: 3, order: 'asc' });
    expect(asc.ids).toEqual([1, 2, 3].map((i) => `00${String(OLD_ROWS + i).padStart(24, '0')}`));
  });
});
