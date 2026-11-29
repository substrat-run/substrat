import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { errorCodeOf } from '@substrat-run/contracts';
import { guardSpine, runMigrationStatements, type ScopedSql, type SqlValue } from '../src/index.js';
import { assertMigrationSql } from '../src/migration-digest.js';

/**
 * #3499 — a runtime's own tables (celld's `_litestream_*`, beside workerd's `_cf_*`) are listed in
 * `sqlite_master` and refused to every read. The kernel's walks leave them out, and a module may
 * not create one. The refusal is stood in for here: any statement or binding that names one throws.
 */
const scope = () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE notes (id TEXT);
    INSERT INTO notes VALUES ('a');
    CREATE TABLE _litestream_seq (id INTEGER);
    INSERT INTO _litestream_seq VALUES (1);`);
  const authorize = (q: string, p: readonly SqlValue[]) => {
    if ([q, ...p].some((s) => /_litestream_|_cf_/i.test(String(s)))) throw new Error('not authorized');
  };
  const sql: ScopedSql = {
    query: <T>(q: string, p: readonly SqlValue[] = []) => {
      authorize(q, p);
      return db.prepare(q).all(...(p as never[])) as T[];
    },
    exec: (q: string, p: readonly SqlValue[] = []) => {
      authorize(q, p);
      return { changes: Number(db.prepare(q).run(...(p as never[])).changes) };
    },
  };
  return { db, sql };
};

describe("a runtime's own tables, in the kernel's walks (#3499)", () => {
  it('are neither measured by the fence nor attributed to the migration they appear under', () => {
    const { db, sql } = scope();
    // A rewriting migration, so the fence measures; an additive one is not measured at all.
    const migration = { version: '1', sql: 'UPDATE notes SET id = id' };
    const steps = runMigrationStatements(
      sql,
      migration,
      (statement) => {
        db.exec(statement);
        // The runtime makes another of its own while the migration runs.
        db.exec('CREATE TABLE _litestream_lock (id INTEGER)');
      },
      { key: 'm@1', authored: true },
    );
    expect(steps).toEqual([]);
  });

  it.each([
    'CREATE TABLE _litestream_mine (id TEXT)',
    'CREATE TABLE IF NOT EXISTS "_LiteStream_mine" (id TEXT)',
    'CREATE VIRTUAL TABLE main._cf_mine USING fts5(body)',
    'ALTER TABLE notes RENAME TO _litestream_notes',
  ])('cannot be created by a migration or by ctx.sql: %s', (text) => {
    const { sql } = scope();
    const attempts = [
      () => assertMigrationSql(text, { key: 'm@1', digest: 'x', authored: true }),
      () => guardSpine(sql).exec(text),
    ];
    for (const attempt of attempts) {
      let refusal: unknown;
      try {
        attempt();
      } catch (e) {
        refusal = e;
      }
      expect(errorCodeOf(refusal)).toBe('forbidden');
      expect((refusal as Error).message).toContain("reserved for the runtime's own storage");
    }
  });
});
