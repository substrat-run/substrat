import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { assertReplayableDump, dumpFromJson, exactIntegers, holdsTags, jsonDump, jsonTables, plainIntegers, scopeDump, scopeDumpJson, strayCell, tablesFromJson, withBigIntsAsText } from '../src/index.js';

/** A dump is written as JSON where it leaves its process, and every cell a column can hold is read back as it was. */
const DDL = 'CREATE TABLE files (id TEXT, body)';
const files = (...cells: unknown[]) => [
  { name: 'notes', ddl: 'CREATE TABLE notes (id TEXT)', columns: ['id'], rows: [['n']] as unknown[][] },
  { name: 'files', ddl: DDL, columns: ['id', 'body'], rows: [['a', 'text'], ...cells.map((c) => ['b', c])] as unknown[][] },
];
const dumpOf = (...cells: unknown[]) => ({
  tenantId: 't',
  scopeId: 's',
  capturedAt: '2026-01-01T00:00:00.000Z',
  tables: files(...cells),
});
const overJson = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** The rows' schema of every release before the tags. */
const rowsBeforeTags = z.array(z.array(z.unknown()));

describe('the cells of a dump through JSON', () => {
  const long = Uint8Array.from({ length: 100_001 }, (_, i) => (i * 7) % 256);
  it.each<[string, unknown, unknown]>([
    ['a view on bytes', new Uint8Array([0, 255, 128]), new Uint8Array([0, 255, 128])],
    ['part of a longer buffer', new Uint8Array([9, 1, 2, 9]).subarray(1, 3), new Uint8Array([1, 2])],
    ['a buffer', new Uint8Array([1, 2]).buffer, new Uint8Array([1, 2])],
    ['no bytes at all, which is not null', new Uint8Array(0), new Uint8Array(0)],
    ['more bytes than one call takes arguments', long, long],
    ['an infinite real', Infinity, Infinity],
    ['its negative', -Infinity, -Infinity],
    ['an integer a number cannot say', 9007199254740993n, 9007199254740993n],
    ['the least integer SQLite stores', -9223372036854775808n, -9223372036854775808n],
  ])('%s is read back as it was, by a schema and without one', (_what, cell, back) => {
    const written = overJson(jsonTables(files(cell)));
    expect(holdsTags(written)).toBe(true);
    // The table beside it is written as it always was.
    expect(written[0]).toEqual(files()[0]);
    expect(tablesFromJson(written)[1]!.rows).toEqual([['a', 'text'], ['b', back]]);
    const dump = overJson(jsonDump({ ...dumpOf(cell), stores: [{ store: 'search', tables: files(cell) }] }));
    expect(scopeDump.parse(overJson(jsonDump(dumpOf(cell)))).tables[1]!.rows).toEqual([['a', 'text'], ['b', back]]);
    expect(dumpFromJson(dump).stores[0]!.tables[1]!.rows).toEqual([['a', 'text'], ['b', back]]);
  });

  it('a dump of text, finite numbers and null is written as before the tags, and one written then is read', () => {
    const cells = ['{"$bytes":"AA=="}', '{}', '', 0, -1.5, 1e300, null];
    const tables = files(...cells);
    expect(jsonTables(tables)).toEqual(tables);
    expect(holdsTags(jsonTables(tables))).toBe(false);
    expect(scopeDump.parse(overJson(dumpOf(...cells))).tables).toEqual(tables);
  });

  it('a reader built before the tags refuses a table holding one, where it would store the tag as text', () => {
    const [notes, tagged] = overJson(jsonTables(files(new Uint8Array([1]))));
    expect(rowsBeforeTags.safeParse(notes!.rows).success).toBe(true);
    expect(rowsBeforeTags.safeParse(tagged!.rows).success).toBe(false);
  });

  it('writing twice is writing once, and a schema whose value is JSON again leaves the tags', () => {
    const once = jsonDump(dumpOf(new Uint8Array([1])));
    expect(jsonDump(once)).toEqual(once);
    expect(scopeDumpJson.parse(overJson(once)).tables).toEqual(once.tables);
  });
});

describe('integers a number cannot say', () => {
  it('read whole, a number stays one wherever it says the integer', () => {
    expect(plainIntegers([[5n, -9007199254740991n], [9007199254740993n, null]])).toEqual([[5, -9007199254740991], [9007199254740993n, null]]);
  });

  it('a driver that reads them rounded reads again only where one may be, and a real stays a real', () => {
    const again = () => [[7, null, '9007199254740993'], [8, null, null]];
    expect(exactIntegers([[7, 5, 9007199254740992], [8, 6, 1e300]], again, 1)).toEqual([[7, 5, 9007199254740993n], [8, 6, 1e300]]);
    const never = () => expect.unreachable();
    expect(exactIntegers([[9007199254740992, 1.5, 1, 9007199254740991]], never, 1)).toEqual([[9007199254740992, 1.5, 1, 9007199254740991]]);
  });

  it('one is bound as text and cast where its parameter stands, numbered or not', () => {
    expect(withBigIntsAsText(`INSERT INTO "a?" VALUES (?, '?', ?)`, [1, 2n])).toEqual({ sql: `INSERT INTO "a?" VALUES (?, '?', CAST(? AS INTEGER))`, bindings: [1, '2'] });
    expect(withBigIntsAsText('DELETE FROM a WHERE k = ?2 AND j = ?1', [1n, 'x'])).toEqual({ sql: 'DELETE FROM a WHERE k = ?2 AND j = CAST(?1 AS INTEGER)', bindings: ['1', 'x'] });
  });
});

describe('a cell no column can hold', () => {
  it.each([
    ['bytes read from JSON without a tag', {}],
    ['a view read from JSON', { 0: 1, 1: 2 }],
    ['a list', [1]],
    ['a tag this reader does not know', { $new: 'x' }],
    ['a tag that is not base64', { $bytes: '%' }],
    ['an integer past the ones SQLite stores', { $int: '9223372036854775808' }],
  ])('%s is refused by name', (_what, cell) => {
    const read = tablesFromJson([files()[0]!, { ...files()[1]!, rows: { tagged: [['a', cell]] } as never }]);
    for (const tables of [files(cell), read]) {
      expect(strayCell(tables)).toEqual({ table: 'files', column: 'body' });
      expect(() => assertReplayableDump(tables)).toThrow(
        'refusing this dump: table "files", column "body" holds a value no database column can hold, so it is not loaded. Nothing was changed.',
      );
    }
  });

  it('a table no load takes is not judged: an old dump may hold a search index, whose shadow tables are bytes', () => {
    const shadow = (name: string) => [{ name, ddl: `CREATE TABLE "${name}" (id, block)`, columns: ['id', 'block'], rows: [[1, {}]] }];
    for (const name of ['_substrat_search_todo_items_data', '_cf_KV']) expect(strayCell(shadow(name))).toBeNull();
    expect(strayCell(shadow('_substrat_outbox'))).toEqual({ table: '_substrat_outbox', column: 'block' });
  });

  it("the tables SQLite makes beside an app's own fts5 index are not judged, and its text and an app's own table are", () => {
    const at = (name: string, ddl: string) => strayCell([{ name, ddl, columns: ['id', 'block'], rows: [[1, {}]] }]);
    const body = '(id INTEGER PRIMARY KEY, block BLOB)';
    expect(at('notes_fts_data', `CREATE TABLE 'notes_fts_data'${body}`)).toBeNull();
    expect(at('notes_fts_data', `CREATE TABLE "notes_fts_data"${body}`)).toBeNull();
    expect(at('notes_fts_content', `CREATE TABLE 'notes_fts_content'(id INTEGER PRIMARY KEY, c0)`)).not.toBeNull();
    // By the statement, not by the name alone.
    expect(at('photo_data', `CREATE TABLE photo_data (id INTEGER PRIMARY KEY, block BLOB)`)).toEqual({ table: 'photo_data', column: 'block' });
    expect(at('photo_data', `CREATE TABLE 'other_data'${body}`)).not.toBeNull();
  });

  it('a name that is not a plain identifier is not repeated', () => {
    expect(strayCell([{ name: 'x" now', columns: [], rows: [[{}]] }])).toEqual({ table: '?', column: '?' });
  });

  it('bytes are loaded, and rows that are a reader are not read', () => {
    expect(() => assertReplayableDump(files(new Uint8Array([1]), new ArrayBuffer(1)))).not.toThrow();
    const rows = () => {
      throw new Error('read');
    };
    expect(() => assertReplayableDump([{ name: 'files', ddl: DDL, columns: ['id', 'body'], rows }])).not.toThrow();
  });
});
