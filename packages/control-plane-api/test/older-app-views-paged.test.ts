// An app built before views were carried, exported a page at a time: the platform reads its objects from the
// scope and files its views under the same table on every page, so a stage takes the pages and the copy keeps the view.
import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { dumpObjectsPlan, replayDumpObjects, scopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { VerticalClient } from '../src/index.js';
const s = scopeId.parse(ulid());
const T = (n: string) => `CREATE TABLE ${n} (id TEXT)`;
const V = 'CREATE VIEW all_a AS SELECT id FROM a';
const tab = (n: string, rows: unknown[][]) => ({ name: n, ddl: T(n), columns: ['id'], rows, objects: [] });
const pages: Record<string, unknown> = {
  '': { tables: [tab('a', [['1']]), tab('b', [['1']])], next: 'p2', loadStamp: null, revision: 'r1' },
  p2: { tables: [tab('b', [['2']]), tab('c', [['1']])], next: null, loadStamp: null, revision: 'r1' },
};
const client = new VerticalClient({
  fetch: (async (url: string) => {
    const u = new URL(url);
    if (u.pathname === '/internal/query') return new Response(JSON.stringify({ columns: ['r', 'type', 'name', 'tbl_name', 'sql'], truncated: false,
      rows: [[1, 'table', 'a', 'a', T('a')], [2, 'table', 'b', 'b', T('b')], [3, 'table', 'c', 'c', T('c')], [4, 'view', 'all_a', 'all_a', V]] }));
    return new Response(JSON.stringify(pages[u.searchParams.get('cursor') ?? '']));
  }) as unknown as typeof fetch, platformSecret: 'x' });
const read = async () => { const p1 = await client.exportScopePage(s, null); const p2 = await client.exportScopePage(s, 'p2'); if (p1 === 'predates' || p2 === 'predates') throw new Error('predates'); return [p1.tables, p2.tables] as const; };
describe('an app from before views, two pages', () => {
  it('a table split over two pages names the same objects on both (a stage refuses it otherwise)', async () => {
    const [p1, p2] = await read();
    expect(p2.find((t) => t.name === 'b')!.objects).toEqual(p1.find((t) => t.name === 'b')!.objects);
  });
  it('the merged copy names the view once, and it is put back', async () => {
    const [p1, p2] = await read();
    const merged = [...p1, p2.find((t) => t.name === 'c')!];
    // The tables that each sit on one page: a on the first, c on the second.
    const plan = dumpObjectsPlan([p1.find((t) => t.name === 'a')!, p2.find((t) => t.name === 'b')!, merged.find((t) => t.name === 'c')!]);
    const db = new Database(':memory:'); for (const n of ['a', 'b', 'c']) db.exec(T(n));
    replayDumpObjects(plan, (ddl) => void db.exec(ddl));
    expect(plan.replay.filter((o) => o.type === 'view').map((o) => o.name)).toEqual(['all_a']);
  });
});
