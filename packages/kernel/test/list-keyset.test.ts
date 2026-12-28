/**
 * A page after the first is one seek on the walk's own index, whatever the order, the filter and the view,
 * and the pages together are the list: each row once, in its order, ties on the sort value included.
 * `node:sqlite`, as directory-lake.test.ts: the kernel declares no better-sqlite3. The rows a deep page
 * reads on a Durable Object are counted in adapter-cloudflare's `list-page-rows.test.ts`.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { permissionKey, type EntityStateDeclaration, type EntityStateName } from '@substrat-run/contracts';
import { cursorOf, listIndexDdl, listIndexPlans, listQuery } from '../src/list-index.js';

const filed: EntityStateDeclaration = { entityType: 'doc', archivePermission: permissionKey.parse('doc:archive'), table: 'docs', idColumn: 'id' };

function listOf(states: EntityStateDeclaration[]) {
  const [plan] = listIndexPlans('@m', [{ entityType: 'doc', sortable: ['size'], filterable: ['status'], table: 'docs', idColumn: 'id' }], states);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE docs (id TEXT PRIMARY KEY, status TEXT NOT NULL, size INTEGER NOT NULL, _substrat_archived_at TEXT, _substrat_trashed_at TEXT)');
  db.exec(listIndexDdl(plan!));
  // 25 rows to each size, ids in no order: a page of 10 ends inside a run of equal sizes.
  db.exec(`WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < 300)
    INSERT INTO docs SELECT printf('d%03d', (i * 11) % 301), CASE i % 3 WHEN 0 THEN 'open' ELSE 'done' END, i % 12, CASE i % 2 WHEN 0 THEN '2026' END, NULL FROM k`);
  return { plan: plan!, all: (sql: string, params: readonly unknown[]) => db.prepare(sql).all(...(params as SQLInputValue[])) as Record<string, unknown>[] };
}

describe.each<[string, EntityStateDeclaration[], EntityStateName | undefined, string]>([
  ['a plain entity', [], undefined, '1'],
  ['the archived view', [filed], 'archived', '_substrat_archived_at IS NOT NULL'],
])('a keyset walk over %s', (_, states, view, inView) => {
  const { plan, all } = listOf(states);
  it.each([
    ['asc', undefined],
    ['desc', undefined],
    ['asc', 'done'],
    ['desc', 'done'],
  ] as const)('%s, status %s: seeks each page, and hands out every row once in order', (order, status) => {
    const filters = status === undefined ? {} : { status };
    const got: unknown[] = [];
    let cursor: string | undefined;
    for (;;) {
      const q = listQuery(plan, { limit: 10, order, filters, view, cursor });
      if (cursor !== undefined) {
        const steps = all(`EXPLAIN QUERY PLAN ${q.sql}`, q.params).map((r) => String(r['detail']));
        expect(steps).toEqual([expect.stringMatching(new RegExp(`^SEARCH docs USING INDEX \\S+ \\(${status ? 'status=\\? AND ' : ''}\\(size,id\\)[<>]\\(\\?,\\?\\)\\)$`))]);
      }
      const rows = all(q.sql, q.params);
      got.push(...rows.map((r) => r['id']));
      if (rows.length < 10) break;
      cursor = cursorOf(rows.at(-1)!, q.sortColumn, 'id', order, view);
    }
    const whole = all(`SELECT id FROM docs WHERE ${inView}${status ? ' AND status = ?' : ''} ORDER BY size ${order}, id ${order}`, status ? [status] : []);
    expect(got.length).toBeGreaterThan(90);
    expect(got).toEqual(whole.map((r) => r['id']));
  });
});
