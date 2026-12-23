import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { SWEEP_REPORT_PRUNE_BATCH, ulid } from '@substrat-run/kernel';

/**
 * #4282 on a Durable Object: filing a sweep report deletes one batch of the reports that landed long
 * ago, and costs a batch of rows however long the history is.
 */
it('filing a report prunes one batch, bounded in rows read and written', async () => {
  const history = SWEEP_REPORT_PRUNE_BATCH * 4;
  await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(`prune-${ulid()}`)), async (instance, state) => {
    const sql = state.storage.sql;
    sql.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${history})
       INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, attempts, requested_at, settled_at)
       SELECT printf('00%024d', i), 'sweep-runs', '{}', '{}', 'done', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.000Z' FROM n`,
    );
    const left = () => Number(sql.exec(`SELECT COUNT(*) AS c FROM _substrat_platform_requests WHERE status = 'done'`).one()['c']);
    const cursors: { rowsRead: number; rowsWritten: number }[] = [];
    const exec = sql.exec.bind(sql);
    sql.exec = ((query: string, ...bindings: unknown[]) => {
      const cursor = exec(query, ...bindings);
      cursors.push(cursor);
      return cursor;
    }) as typeof sql.exec;
    const scope = instance as unknown as { enqueueSweepRuns(payload: string, by: string): Promise<string | null> };
    expect(await scope.enqueueSweepRuns('{}', '{}')).not.toBeNull();
    sql.exec = exec;
    expect(left()).toBe(history - SWEEP_REPORT_PRUNE_BATCH);
    const total = (k: 'rowsRead' | 'rowsWritten') => cursors.reduce((n, c) => n + c[k], 0);
    // The walk and the delete's range: two reads a row and one write, beside the call's own. A scan of
    // the history by either would pass the bound alone or with the other.
    expect(total('rowsRead')).toBeLessThan(SWEEP_REPORT_PRUNE_BATCH * 3);
    expect(total('rowsWritten')).toBeLessThan(SWEEP_REPORT_PRUNE_BATCH + 20);

    expect(await scope.enqueueSweepRuns('{}', '{}')).not.toBeNull();
    expect(left()).toBe(history - 2 * SWEEP_REPORT_PRUNE_BATCH);
  });
});
