import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  EVERY_TABLE, WriteNotes, emptyRecord, markOf, recordStatement, schemaOf, stillClean, tablesNamed, tablesWritten, textMarks,
  type SchemaRow, type TableSet,
} from '../src/read-filter.js';

/** A real schema, read back from SQLite's own catalogue, so the closure is judged on what SQLite stores. */
function schema(ddl: string) {
  const db = new DatabaseSync(':memory:');
  db.exec(ddl);
  return schemaOf(db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master').all() as unknown as SchemaRow[]);
}

const sorted = (set: TableSet) => (set === EVERY_TABLE ? set : [...set].sort());

const world = schema(`
  CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE items (id TEXT PRIMARY KEY, list_id TEXT REFERENCES lists(id) ON DELETE CASCADE, title TEXT);
  CREATE TABLE "Item Tags" (item_id TEXT REFERENCES items (id), tag TEXT);
  CREATE TABLE counts (list_id TEXT PRIMARY KEY, n INTEGER);
  CREATE TABLE _substrat_tuples (subject TEXT, relation TEXT, object TEXT, expires_at TEXT, revoked_at TEXT);
  CREATE TABLE _substrat_outbox (id TEXT PRIMARY KEY, type TEXT);
  CREATE TRIGGER items_count AFTER INSERT ON items BEGIN
    INSERT INTO counts (list_id, n) VALUES (new.list_id, 1) ON CONFLICT (list_id) DO UPDATE SET n = n + 1;
  END;
  CREATE VIEW open_items AS SELECT * FROM items;
`);

describe('the tables a statement names', () => {
  it('reads quoted, dotted and commented names, and never a string literal', () => {
    expect(sorted(tablesNamed(`SELECT i.* FROM main."items" i /* lists */ JOIN [Item Tags] t ON t.item_id = i.id WHERE i.title = 'counts'`, world)))
      .toEqual(['item tags', 'items']);
  });

  it('counts a view as every table', () => {
    expect(tablesNamed('SELECT * FROM open_items', world)).toBe(EVERY_TABLE);
  });
});

describe('the tables a write can change', () => {
  it('closes over a trigger and over the cascades of the foreign keys that reference it', () => {
    expect(sorted(tablesWritten('INSERT INTO items (id, list_id) VALUES (?, ?)', world))).toEqual(['counts', 'item tags', 'items']);
    expect(sorted(tablesWritten('DELETE FROM lists WHERE id = ?', world))).toEqual(['counts', 'item tags', 'items', 'lists']);
    // A table nothing references and with no trigger writes only itself.
    expect(sorted(tablesWritten('UPDATE counts SET n = 0', world))).toEqual(['counts']);
  });
});

describe('what a statement says about time and chance', () => {
  it.each([
    [`SELECT * FROM items WHERE due < datetime('now')`, { clock: true, chance: false }],
    ['SELECT CURRENT_TIMESTAMP', { clock: true, chance: false }],
    ['SELECT date()', { clock: true, chance: false }],
    [`SELECT strftime('%s')`, { clock: true, chance: false }],
    [`SELECT strftime('%s', due) FROM items`, { clock: false, chance: false }],
    ['SELECT * FROM items ORDER BY random()', { clock: false, chance: true }],
    [`SELECT * FROM items WHERE title = 'random()'`, { clock: false, chance: false }],
  ])('%s', (sql, marks) => {
    expect(textMarks(sql)).toEqual(marks);
  });
});

it('marks the kernel tables whose rows expire, so a check that reads one is partly', () => {
  expect([...world.expiring]).toEqual(['_substrat_tuples']);
});

describe('the notes and the revision', () => {
  it('in one epoch the notes decide; after a sleep only an unmoved revision does', () => {
    const notes = new WriteNotes('e1');
    const checked = { epoch: 'e1', stamp: notes.at, revision: 7 };
    notes.wrote(new Set(['lists']));
    expect(stillClean(checked, new Set(['items']), notes, 8)).toBe(true);
    notes.wrote(new Set(['items']));
    expect(stillClean(checked, new Set(['items']), notes, 8)).toBe(false);
    notes.wrote(EVERY_TABLE);
    expect(stillClean({ ...checked, stamp: notes.at - 1 }, new Set(['counts']), notes, 8)).toBe(false);

    const woke = new WriteNotes('e2');
    expect(stillClean(checked, new Set(['items']), woke, 7)).toBe(true);
    expect(stillClean(checked, new Set(['items']), woke, 8)).toBe(false);
    expect(stillClean(null, new Set(), woke, 7)).toBe(false);
  });
});

it('gives each run the mark RFC live-client §5 names', () => {
  const record = emptyRecord();
  recordStatement(record, new Set(['items']), { clock: false, chance: false });
  expect(markOf('answer', record)).toBe('full');
  expect(markOf('refusal', record)).toBe('full');
  for (const kind of ['failure', 'alone'] as const) expect(markOf(kind, record)).toBe('poll');
  expect(markOf('stopped', record)).toBe('partly');
  expect(markOf('answer', { ...record, clock: true })).toBe('partly');
  expect(markOf('answer', { ...record, outside: true })).toBe('partly');
  expect(markOf('answer', { ...record, outside: true, chance: true })).toBe('poll');
  recordStatement(record, EVERY_TABLE, { clock: false, chance: false });
  expect(record.tables).toBe(EVERY_TABLE);
});
