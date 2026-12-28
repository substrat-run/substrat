import { describe, expect, it } from 'vitest';
import { dumpObjectsPlan, type DumpObjectRow } from '@substrat-run/contracts';
import { assertNoSchemaLoss, loadSchemaLoss, loadSchemaRecord } from '../src/load-schema-guard.js';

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

  it('records, and does not refuse, what the scope held and the dump does not name; a view stays while its table comes back', () => {
    const fts = row('table', 'docs', 'docs', 'CREATE VIRTUAL TABLE docs USING fts5(body)');
    const shadow = row('table', 'docs_data', 'docs_data', 'CREATE TABLE docs_data (id INTEGER PRIMARY KEY, block BLOB)');
    const loss = assertNoSchemaLoss(loadSchemaLoss({ before: [TABLE, UNIQUE, VIEW, fts, shadow], ...loaded([]) }), undefined);
    expect(loss && loadSchemaRecord(loss)).toEqual({ unknown: [], skipped: [], lacking: ['unique index items_code'] });
  });

  it('lets a refused load through only with a reason, which the record carries', () => {
    const loss = loadSchemaLoss({ before: [], ...loaded() });
    expect(() => assertNoSchemaLoss(loss, { reason: ' ' })).toThrow(/takes a reason/);
    const accepted = assertNoSchemaLoss(loss, { reason: 'the only copy' });
    expect(accepted && loadSchemaRecord(accepted)).toEqual({ reason: 'the only copy', unknown: ['items'], skipped: [], lacking: [] });
  });
});
