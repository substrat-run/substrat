/**
 * `tableExists` (`src/table-exists.ts`) answers what `sqlite_master` answers, reading no row rather
 * than the whole schema: for a plain table, one that is absent, a virtual table and the shadow tables
 * it makes, and a table created earlier in the same transaction. Where the pragma differs — a view,
 * and a name in another case — this shows the difference and why no caller can meet it. A scope
 * object and a facet run the same code over the same `SqlStorage`.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { guardSpine, ulid, type ScopedSql } from '@substrat-run/kernel';
import { TABLE_EXISTS_SQL, tableExists } from '../src/table-exists.js';

const SCAN = `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`;

it('answers as sqlite_master does, reading no row', async () => {
  await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(`table-exists-${ulid()}`)), (_i, state) => {
    const sql = state.storage.sql;
    sql.exec('CREATE TABLE te_plain (a)');
    sql.exec('CREATE VIEW te_view AS SELECT a FROM te_plain');
    sql.exec('CREATE VIRTUAL TABLE te_fts USING fts5 (body)');
    const names = ['te_plain', 'te_absent', 'te_fts', 'te_fts_data', 'te_fts_idx', 'te_fts_config', 'te_fts_docsize', 'te_fts_content'];
    const answer = (name: string) => {
      const cursor = sql.exec(TABLE_EXISTS_SQL, name);
      const found = cursor.toArray().length > 0;
      return { name, found, read: cursor.rowsRead };
    };
    const expected = names.map((name) => ({ name, found: sql.exec(SCAN, name).toArray().length > 0 }));
    const got = names.map(answer);
    expect(got.map(({ name, found }) => ({ name, found }))).toEqual(expected);
    expect(expected.filter((e) => !e.found).map((e) => e.name)).toEqual(['te_absent']);
    expect(got.filter((g) => g.read > 0)).toEqual([]);
    expect(names.map((name) => tableExists(sql, name))).toEqual(expected.map((e) => e.found));

    // Where the pragma differs from sqlite_master: it answers for a view, and for a name in any case.
    expect([answer('te_view').found, sql.exec(SCAN, 'te_view').toArray().length > 0]).toEqual([true, false]);
    expect([answer('TE_PLAIN').found, sql.exec(SCAN, 'TE_PLAIN').toArray().length > 0]).toEqual([true, false]);
    // The helper refuses a name that is not lowercase, so case never reaches the pragma...
    expect(() => tableExists(sql, 'TE_PLAIN')).toThrow(/not a lowercase table name/);
    // ...and module SQL cannot make a view (or anything else) under a spine name, in any case.
    const guarded = guardSpine({ exec: () => undefined, query: () => [] } as unknown as ScopedSql);
    for (const ddl of ['CREATE VIEW _substrat_meta AS SELECT 1', 'CREATE VIEW "_Substrat_Copy_Origin" AS SELECT 1', 'CREATE TABLE _SUBSTRAT_ROLES (a)']) {
      expect(() => guarded.exec(ddl), ddl).toThrow();
    }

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
