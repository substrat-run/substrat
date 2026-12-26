/**
 * `tableExists` (`src/table-exists.ts`) answers what `sqlite_master` answers, in one row read rather
 * than the whole schema: for a plain table, one that is absent, a view, a virtual table and the shadow
 * tables it makes, a name in another case, and a table created earlier
 * in the same transaction. A scope object and a facet run the same code over the same `SqlStorage`.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { TABLE_EXISTS_SQL, tableExists } from '../src/table-exists.js';

const SCAN = `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`;

it('answers as sqlite_master does, reading at most one row', async () => {
  await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(`table-exists-${ulid()}`)), (_i, state) => {
    const sql = state.storage.sql;
    sql.exec('CREATE TABLE te_plain (a)');
    sql.exec('CREATE VIEW te_view AS SELECT a FROM te_plain');
    sql.exec('CREATE VIRTUAL TABLE te_fts USING fts5 (body)');
    const names = ['te_plain', 'TE_PLAIN', 'te_absent', 'te_view', 'te_fts', 'te_fts_data', 'te_fts_idx', 'te_fts_config', 'te_fts_docsize', 'te_fts_content', 'sqlite_master'];
    const answer = (name: string) => {
      const cursor = sql.exec(TABLE_EXISTS_SQL, name);
      const found = cursor.toArray().length > 0;
      return { name, found, read: cursor.rowsRead };
    };
    const expected = names.map((name) => ({ name, found: sql.exec(SCAN, name).toArray().length > 0 }));
    const got = names.map(answer);
    expect(got.map(({ name, found }) => ({ name, found }))).toEqual(expected);
    expect(expected.filter((e) => e.found).map((e) => e.name)).toEqual(['te_plain', 'te_fts', 'te_fts_data', 'te_fts_idx', 'te_fts_config', 'te_fts_docsize', 'te_fts_content']);
    expect(got.filter((g) => g.read > 1)).toEqual([]);
    // In a transaction, a table created a statement ago is there, and gone again once it rolls back.
    expect(() =>
      state.storage.transactionSync(() => {
        sql.exec('CREATE TABLE te_fresh (a)');
        expect([tableExists(sql, 'te_fresh'), sql.exec(SCAN, 'te_fresh').toArray().length > 0]).toEqual([true, true]);
        throw new Error('roll back');
      }),
    ).toThrow('roll back');
    expect([tableExists(sql, 'te_fresh'), sql.exec(SCAN, 'te_fresh').toArray().length > 0]).toEqual([false, false]);
  });
});
