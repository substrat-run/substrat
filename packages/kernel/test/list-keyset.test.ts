/**
 * A page after the first is seeks on the walk's own index and never a sort, whatever the order, the filter
 * and the view, and the pages together are the list: each row once, in its order, ties on the sort value
 * and rows with no sort value included.
 * `node:sqlite`, as directory-lake.test.ts: the kernel declares no better-sqlite3. The rows a deep page
 * reads on a Durable Object are counted in adapter-cloudflare's `list-page-rows.test.ts`.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { permissionKey, type EntityStateDeclaration, type EntityStateName } from '@substrat-run/contracts';
import { cursorOf, listIndexDdl, listIndexPlans, listQuery } from '../src/list-index.js';

const filed: EntityStateDeclaration = { entityType: 'doc', archivePermission: permissionKey.parse('doc:archive'), table: 'docs', idColumn: 'id' };

function listOf(states: EntityStateDeclaration[], size: string) {
  const [plan] = listIndexPlans('@m', [{ entityType: 'doc', sortable: ['size'], filterable: ['status'], table: 'docs', idColumn: 'id' }], states);
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE docs (id TEXT PRIMARY KEY, status TEXT NOT NULL, size INTEGER, _substrat_archived_at TEXT, _substrat_trashed_at TEXT)');
  db.exec(listIndexDdl(plan!));
  // 25 rows to each size, ids in no order: a page of 10 ends inside a run of equal sizes.
  db.exec(`WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < 300)
    INSERT INTO docs SELECT printf('d%03d', (i * 11) % 301), CASE i % 3 WHEN 0 THEN 'open' ELSE 'done' END, ${size}, CASE i % 2 WHEN 0 THEN '2026' END, NULL FROM k`);
  return { plan: plan!, all: (sql: string, params: readonly unknown[]) => db.prepare(sql).all(...(params as SQLInputValue[])) as Record<string, unknown>[] };
}

describe.each<[string, EntityStateDeclaration[], EntityStateName | undefined, string, string]>([
  ['a plain entity', [], undefined, '1', 'i % 12'],
  ['the archived view', [filed], 'archived', '_substrat_archived_at IS NOT NULL', 'i % 12'],
  // A third of the rows, so pages end among them, and an ascending walk opens with whole pages of them.
  ['a sort column that may be empty', [], undefined, '1', 'CASE WHEN i % 12 > 3 THEN i % 12 END'],
])('a keyset walk over %s', (_, states, view, inView, size) => {
  const { plan, all } = listOf(states, size);
  it.each([
    ['asc', undefined],
    ['desc', undefined],
    ['asc', 'done'],
    ['desc', 'done'],
  ] as const)('%s, status %s: seeks each page, and hands out every row once in order', (order, status) => {
    const filters = status === undefined ? {} : { status };
    const got: unknown[] = [];
    let cursor: string | undefined;
    // Bounded, so a walk that hands rows out twice fails here instead of never ending.
    for (let pages = 0; pages < 40; pages++) {
      const q = listQuery(plan, { limit: 10, order, filters, view, cursor });
      if (cursor !== undefined) {
        const steps = all(`EXPLAIN QUERY PLAN ${q.sql}`, q.params).map((r) => String(r['detail']));
        const reads = steps.filter((step) => /\bdocs\b/.test(step));
        expect(reads.length).toBeGreaterThan(0);
        for (const read of reads) expect(read).toMatch(new RegExp(`^SEARCH docs USING INDEX \\S+ \\(${status ? 'status=\\? AND ' : ''}(\\(size,id\\)[<>]\\(\\?,\\?\\)|size=\\?( AND id[<>]\\?)?|size>\\?)\\)$`));
        expect(steps.join('\n')).not.toMatch(/TEMP B-TREE/);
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
