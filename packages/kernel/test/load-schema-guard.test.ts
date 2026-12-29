import { describe, expect, it } from 'vitest';
import { DUMP_OBJECT_KINDS, dumpObjectsOf, dumpObjectsPlan, type DumpObjectRow } from '@substrat-run/contracts';
import { assertNoSchemaLoss, loadSchemaLoss, loadSchemaRecord, viewsMadeBy } from '../src/load-schema-guard.js';

const row = (type: string, name: string, tbl: string, sql: string): DumpObjectRow => ({ type, name, tbl_name: tbl, sql });
const TABLE = row('table', 'items', 'items', 'CREATE TABLE items (id TEXT PRIMARY KEY, code TEXT)');
const UNIQUE = row('index', 'items_code', 'items', 'CREATE UNIQUE INDEX items_code ON items (code)');
const VIEW = row('view', 'items_view', 'items_view', 'CREATE VIEW items_view AS SELECT id FROM items');
const loaded = (objects?: { type: 'index' | 'trigger'; name: string; ddl: string }[]) => {
  const tables = [{ name: 'items', ddl: TABLE.sql, columns: ['id', 'code'], ...(objects ? { objects } : {}) }];
  return { tables, plan: dumpObjectsPlan(tables) };
};

describe('loadSchemaLoss', () => {
  it('refuses a dump with no word about a module table’s objects; an empty list passes', () => {
    expect(() => assertNoSchemaLoss(loadSchemaLoss({ before: [], ...loaded() }), undefined)).toThrow(
      /load refused: the dump does not say which indexes, triggers and views items had; nothing was loaded/,
    );
    expect(assertNoSchemaLoss(loadSchemaLoss({ before: [], ...loaded([]) }), undefined)).toBeNull();
  });

  it('records, and does not refuse, what the scope held and the dump does not name, a view among them, since a load drops every view', () => {
    const fts = row('table', 'docs', 'docs', 'CREATE VIRTUAL TABLE docs USING fts5(body)');
    const shadow = row('table', 'docs_data', 'docs_data', 'CREATE TABLE docs_data (id INTEGER PRIMARY KEY, block BLOB)');
    const loss = assertNoSchemaLoss(loadSchemaLoss({ before: [TABLE, UNIQUE, VIEW, fts, shadow], ...loaded([]) }), undefined);
    expect(loss && loadSchemaRecord(loss)).toEqual({ unknown: [], skipped: [], unknownViews: [], lacking: ['unique index items_code', 'view items_view'] });
  });

  it('a copy goes ahead past a trigger it cannot put back and records it; a dump with no word is refused there too', () => {
    const writes = { type: 'trigger' as const, name: 'items_log', ddl: "CREATE TRIGGER items_log AFTER INSERT ON items BEGIN SELECT RAISE(ABORT, 'no') WHERE NEW.code = ''; UPDATE items SET code = code; END" };
    const loss = loadSchemaLoss({ before: [], ...loaded([writes]) });
    expect(() => assertNoSchemaLoss(loss, undefined)).toThrow(/it names trigger items_log, which a load cannot put back/);
    const copied = assertNoSchemaLoss(loss, undefined, { copy: true });
    expect(copied && loadSchemaRecord(copied)).toEqual({ unknown: [], skipped: ['items_log'], unknownViews: [], lacking: [] });
    expect(() => assertNoSchemaLoss(loadSchemaLoss({ before: [], ...loaded() }), undefined, { copy: true })).toThrow(/does not say which indexes/);
  });

  it('lets a refused load through only with a reason, which the record carries', () => {
    const loss = loadSchemaLoss({ before: [], ...loaded() });
    expect(() => assertNoSchemaLoss(loss, { reason: ' ' })).toThrow(/takes a reason/);
    const accepted = assertNoSchemaLoss(loss, { reason: 'the only copy' });
    expect(accepted && loadSchemaRecord(accepted)).toEqual({ reason: 'the only copy', unknown: ['items'], skipped: [], unknownViews: [], lacking: [] });
  });

  it('asks every module table whether the dump looked for views: one table saying it and another not has not said it', () => {
    const other = { name: 'other', ddl: 'CREATE TABLE other (id TEXT)', columns: ['id'], objects: [] };
    const tables = [{ name: 'items', ddl: TABLE.sql, columns: ['id', 'code'], objects: [], objectKinds: [...DUMP_OBJECT_KINDS] }, other];
    const loss = loadSchemaLoss({ before: [], tables, plan: dumpObjectsPlan(tables), viewsMade: ['items_view'] });
    expect(() => assertNoSchemaLoss(loss, undefined)).toThrow(/items_view/);
    const said = tables.map((t) => ({ ...t, objectKinds: [...DUMP_OBJECT_KINDS] }));
    expect(assertNoSchemaLoss(loadSchemaLoss({ before: [], tables: said, plan: dumpObjectsPlan(said), viewsMade: ['items_view'] }), undefined)).toBeNull();
  });

  it('files the views under the first table the dump carries, never under one it leaves out', () => {
    const gone = row('table', 'aa_index', 'aa_index', 'CREATE TABLE aa_index (id TEXT)');
    const objectsOf = dumpObjectsOf([gone, TABLE, VIEW], ['items']);
    expect(objectsOf('items').objects).toEqual([{ type: 'view', name: 'items_view', ddl: VIEW.sql }]);
    expect(objectsOf('aa_index').objects).toEqual([]);
  });

  it('reads the views a module’s migrations leave made, a view dropped again not among them', () => {
    expect(viewsMadeBy([
      'CREATE TABLE a (id TEXT); CREATE VIEW a_all AS SELECT id FROM a; -- CREATE VIEW not_this AS SELECT 1',
      'CREATE VIEW IF NOT EXISTS "a two" AS SELECT id FROM a_all; CREATE VIEW gone AS SELECT 1; DROP VIEW IF EXISTS gone',
    ])).toEqual(['a_all', 'a two']);
  });
});
