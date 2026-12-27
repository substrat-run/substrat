/**
 * `dumpRowsInsert`'s `rowid` option (Track B, scope-facets.md §6): a load in pieces that keeps each row's rowid,
 * which a capture's later changes name the row by. The plain insert and the spine insert that derives a column a
 * dump taken before it lacks both take the rowid first and keep it.
 */
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { dumpRowsInsert } from '../src/index.js';

it.each([
  ['a module table', 'fixture_rows', ['id', 'n'], ['id', 'n'], [['x', 1], ['y', 2]]],
  // A journal dumped before digests were recorded: the digest is derived, and the rowid still kept.
  ['a spine table with a derived column', '_substrat_migrations', ['module_id', 'version', 'applied_at'], ['module_id', 'version', 'applied_at', 'sql_digest'], [['m', '0001', 't0'], ['m', '0002', 't1']]],
] as const)('keeps the rowid each row is inserted under, into %s', (_label, name, dumped, built, rows) => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE "${name}" (${built.map((c) => `"${c}"`).join(', ')})`);
  const insert = db.prepare(dumpRowsInsert({ name, columns: dumped }, () => [...built], { rowid: true }));
  const rowids = [7, 3];
  rows.forEach((row, n) => insert.run(rowids[n]!, ...row));
  const held = db.prepare(`SELECT rowid AS r, * FROM "${name}" ORDER BY rowid`).all() as Record<string, unknown>[];
  expect(held.map((r) => r.r)).toEqual([3, 7]);
  expect(held.map((r) => r[dumped[0]])).toEqual([rows[1]![0], rows[0]![0]]);
  if (built.includes('sql_digest' as never)) expect(held.every((r) => typeof r.sql_digest === 'string')).toBe(true);
  // Without the option the statement takes the cells alone, as before.
  expect(dumpRowsInsert({ name, columns: dumped }, () => [...built])).not.toContain('rowid');
});
