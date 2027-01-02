import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { AUDITED_CHANGE_ACTIONS, ulid } from '@substrat-run/kernel';
import type { AuditLogQuery, ControlPlaneDO } from '../src/control-plane-do.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * An erasure's status reads the admin log page by page, newest first, back to the time its answer needs: a tenant's
 * `eraseAtDependents` rows, and a scope's `shredSubject` rows, each page from the previous page's cursor. Each page
 * seeks the index on (tenant, id) or (scope, id) from the cursor down, so it costs about a page of the tenant's or
 * scope's rows, not the log's. The time it needs back to is judged by the reader, row by row, not passed as `since`:
 * neither index holds `at`, so a `since` would walk the tenant's older rows to fill the page. Judged by the plan and
 * the rows the directory's own `auditLog` read. Nothing is written.
 */
const OTHER_ROWS = 3_000;
const MINE = 60;

describe("an erasure status's paged reads of the admin log seek an index", () => {
  const name = `admin-log-paged-${ulid()}`;
  const stub = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name));

  const read = (query: AuditLogQuery) =>
    runInDurableObject(stub(), async (instance, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      const seen: { query: string; bindings: unknown[]; cursor: { rowsRead: number } }[] = [];
      sql.exec = ((q: string, ...bindings: unknown[]) => {
        const cursor = exec(q, ...bindings);
        if (q.includes('FROM _substrat_admin_log')) seen.push({ query: q, bindings, cursor });
        return cursor;
      }) as typeof sql.exec;
      try {
        const rows = await (instance as unknown as ControlPlaneDO).auditLog(query);
        expect(seen).toHaveLength(1);
        const one = seen[0]!;
        const plan = exec(`EXPLAIN QUERY PLAN ${one.query}`, ...(one.bindings as SqlStorageValue[])).toArray().map((r) => String(r['detail'])).join(' | ');
        return { count: rows.length, rowsRead: one.cursor.rowsRead, plan };
      } finally {
        sql.exec = exec;
      }
    });

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    // Other tenants' and scopes' history, and one tenant's scope with its own rows at the newest end.
    await runInDurableObject(stub(), (_i, state) => {
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${OTHER_ROWS + MINE})
         INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at)
         SELECT printf('00%024d', i), 'a',
                CASE WHEN i % 2 = 0 THEN 'eraseAtDependents' ELSE 'shredSubject' END,
                CASE WHEN i > ${OTHER_ROWS} THEN 'tenant-mine' ELSE 'tenant-' || (i % 30) END,
                CASE WHEN i > ${OTHER_ROWS} THEN 'scope-mine' ELSE 'scope-' || (i % 300) END,
                '{}', printf('2026-12-%02dT00:00:00.000Z', 1 + i * 25 / ${OTHER_ROWS + MINE}) FROM n`,
      );
    });
  });

  it.each([
    ['a tenant’s eraseAtDependents rows', { tenantId: 'tenant-mine', action: ['eraseAtDependents'] }, '_substrat_admin_log_tenant'],
    ['a scope’s shredSubject rows', { tenantId: 'tenant-mine', scopeId: 'scope-mine', action: ['shredSubject'] }, '_substrat_admin_log_scope'],
  ] as const)('%s: a page from a cursor', async (_label, filter, index) => {
    const cursor = `00${String(OTHER_ROWS + MINE - 10).padStart(24, '0')}`;
    const got = await read({ ...filter, action: [...filter.action], cursor, order: 'desc', limit: 10 });
    expect(got.plan).toContain(`USING INDEX ${index}`);
    expect(got.plan).not.toMatch(/SCAN _substrat_admin_log\b/);
    expect(got.count).toBe(10);
    // The page's own scope or tenant rows, from the cursor down: never the log's thousands.
    expect(got.rowsRead).toBeLessThan(MINE);
  });

  it('the audited actions of the whole log: one seek of the action index per name, and nothing read for the list itself', async () => {
    // None of the rows above is an audited change, so what is read is the cost of asking.
    const got = await read({ action: [...AUDITED_CHANGE_ACTIONS], since: '2026-12-01T00:00:00.000Z', limit: 50 });
    expect(got.plan).toContain('USING INDEX _substrat_admin_log_action (action=?)');
    expect(got.count).toBe(0);
    expect(got.rowsRead).toBeLessThanOrEqual(AUDITED_CHANGE_ACTIONS.length + 1);
  });
});
