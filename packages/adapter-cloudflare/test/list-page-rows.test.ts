/**
 * A page deep in a list reads its own rows, as the first page does, by each statement's own cursor (the rows a
 * Durable Object bills): the walk seeks to its cursor. Held where the sort values differ and where every
 * row has the same one, in both orders, with and without a filter. The query is the one `ctx.page` sends
 * on both hosts.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { cursorOf, listIndexMigrations, listIndexPlans, listQuery, ulid } from '@substrat-run/kernel';

const LISTS = [{ entityType: 'thing', sortable: ['at'], filterable: ['status'], table: 'things', idColumn: 'id' }];
const [plan] = listIndexPlans('@m', LISTS);
const LIMIT = 20;
const ROWS = 3_000;

it.each([
  ['each row its own time', `printf('%05d', i)`],
  ['every row the same time', `'2026-01-01'`],
])('a deep page reads its own rows, as the first does: %s', async (_, at) => {
  await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(`page-rows-${ulid()}`)), (_instance, state) => {
    const sql = state.storage.sql;
    sql.exec('CREATE TABLE things (id TEXT PRIMARY KEY, status TEXT NOT NULL, at TEXT NOT NULL)');
    for (const m of listIndexMigrations('@m', LISTS)) sql.exec(m.sql);
    sql.exec(`WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ?) INSERT INTO things SELECT printf('t%05d', i), 'open', ${at} FROM k`, ROWS);
    for (const order of ['asc', 'desc'] as const) {
      for (const filters of [{}, { status: 'open' }]) {
        const page = (cursor?: string) => {
          const q = listQuery(plan!, { limit: LIMIT, order, filters, cursor });
          const c = sql.exec(q.sql, ...(q.params as SqlStorageValue[]));
          const rows = c.toArray();
          return { ids: rows.map((r) => r['id']), read: c.rowsRead };
        };
        const n = order === 'asc' ? ROWS - LIMIT : LIMIT + 1;
        const [row] = sql.exec('SELECT * FROM things WHERE id = ?', `t${String(n).padStart(5, '0')}`).toArray();
        const deep = page(cursorOf(row!, 'at', 'id', order));
        expect(deep.ids).toHaveLength(LIMIT);
        expect(deep.ids.at(-1)).toBe(order === 'asc' ? 't03000' : 't00001');
        // One more at most: the seek's own step.
        expect([page().read, deep.read].every((rows) => rows <= LIMIT + 1)).toBe(true);
      }
    }
  });
});
