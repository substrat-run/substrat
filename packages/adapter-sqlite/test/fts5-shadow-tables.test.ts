import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { strayCell } from '@substrat-run/contracts';

/** The statements `strayCell` knows an fts5 index's own tables by are the ones SQLite writes. */
describe("the tables SQLite makes beside an app's own fts5 index", () => {
  it.each([
    ['its own text', "CREATE VIRTUAL TABLE notes_fts USING fts5(body)", 'notes_fts'],
    ['the text of a table', "CREATE VIRTUAL TABLE notes_fts USING fts5(body, content='notes')", 'notes_fts'],
    ['no text, rows deletable', "CREATE VIRTUAL TABLE notes_fts USING fts5(body, content='', contentless_delete=1)", 'notes_fts'],
    ['a quote in its name', `CREATE VIRTUAL TABLE "o'fts" USING fts5(body)`, "o'fts"],
    ['a new name', 'CREATE VIRTUAL TABLE old USING fts5(body); ALTER TABLE old RENAME TO notes_fts', 'notes_fts'],
  ])('with %s, hold bytes and are not judged, empty or not', (_what, ddl, index) => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); ${ddl}`);
    const dumped = () =>
      (db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'notes'").all() as { name: string; sql: string }[])
        .filter((t) => !t.sql.startsWith('CREATE VIRTUAL'))
        .map(({ name, sql }) => {
          const read = db.prepare(`SELECT * FROM "${name}"`).raw(true);
          return { name, ddl: sql, columns: read.columns().map((c) => c.name), rows: JSON.parse(JSON.stringify(read.all())) as unknown[][] };
        });
    for (const fill of [false, true]) {
      if (fill) db.prepare(`INSERT INTO "${index}" (rowid, body) VALUES (1, 'some words')`).run();
      const tables = dumped();
      expect(tables.some((t) => t.rows.some((r) => r.some((c) => typeof c === 'object' && c !== null)))).toBe(true);
      expect(strayCell(tables)).toBeNull();
    }
    db.close();
  });
});
