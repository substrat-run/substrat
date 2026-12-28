import { describe, expect, it } from 'vitest';
import { dumpObjectsPlan, type DumpObjectRow } from '@substrat-run/contracts';
import { assertNoSchemaLoss, loadSchemaLoss, namesCreatedBy, tablesGivenObjectsBy } from '../src/load-schema-guard.js';

const row = (type: string, name: string, tbl: string, sql: string): DumpObjectRow => ({ type, name, tbl_name: tbl, sql });
const TABLE = row('table', 'items', 'items', 'CREATE TABLE items (id TEXT PRIMARY KEY, code TEXT)');
const UNIQUE = row('index', 'items_code', 'items', 'CREATE UNIQUE INDEX items_code ON items (code)');
const VIEW = row('view', 'items_view', 'items_view', 'CREATE VIEW items_view AS SELECT id FROM items');
const loaded = (objects?: { type: 'index' | 'trigger'; name: string; ddl: string }[]) => {
  const tables = [{ name: 'items', ddl: TABLE.sql, columns: ['id', 'code'], ...(objects ? { objects } : {}) }];
  return { tables, plan: dumpObjectsPlan(tables) };
};

describe('loadSchemaLoss', () => {
  it('names what the scope holds and the load would not put back; a view stays while its table comes back', () => {
    const { tables, plan } = loaded();
    expect(loadSchemaLoss({ before: [TABLE, UNIQUE, VIEW], tables, plan }).lost).toEqual([{ kind: 'unique index', name: 'items_code', table: 'items' }]);
    const carried = loaded([{ type: 'index', name: 'items_code', ddl: UNIQUE.sql }]);
    expect(loadSchemaLoss({ before: [TABLE, UNIQUE, VIEW], ...carried }).lost).toEqual([]);
  });

  it('does not count what a migration the dump’s journal lacks makes again, a rename included, nor a virtual table', () => {
    const { tables, plan } = loaded();
    const renamed = row('table', 'items_new', 'items_new', 'CREATE TABLE items_new (id TEXT)');
    const fts = row('table', 'docs', 'docs', 'CREATE VIRTUAL TABLE docs USING fts5(body)');
    const shadow = row('table', 'docs_data', 'docs_data', 'CREATE TABLE docs_data (id INTEGER PRIMARY KEY, block BLOB)');
    const pending = new Set([...namesCreatedBy('CREATE UNIQUE INDEX items_code ON items (code); ALTER TABLE x RENAME TO items_new;')]);
    expect(loadSchemaLoss({ before: [TABLE, UNIQUE, renamed, fts, shadow], tables, plan, pending }).lost).toEqual([]);
  });

  it('calls a table a migration gave objects unknown only where the migrations were not replayed', () => {
    const { tables, plan } = loaded();
    const made = new Set(tablesGivenObjectsBy(UNIQUE.sql));
    expect(loadSchemaLoss({ before: [], tables, plan, made }).unknown).toEqual(['items']);
    expect(loadSchemaLoss({ before: [], tables, plan, made: new Set() }).unknown).toEqual([]);
    expect(loadSchemaLoss({ before: [], tables, plan, made, applied: [TABLE, UNIQUE] })).toEqual({
      lost: [{ kind: 'unique index', name: 'items_code', table: 'items' }],
      unknown: [],
    });
  });

  it('refuses naming the loss, and lets it through only with a reason', () => {
    const loss = { lost: [{ kind: 'unique index' as const, name: 'items_code', table: 'items' }], unknown: [] };
    expect(() => assertNoSchemaLoss(loss, undefined)).toThrow(/load refused: it would end without unique index items_code on items; nothing was loaded/);
    expect(() => assertNoSchemaLoss(loss, { reason: ' ' })).toThrow(/takes a reason/);
    expect(assertNoSchemaLoss(loss, { reason: 'the only copy' })).toBe(loss);
    expect(assertNoSchemaLoss({ lost: [], unknown: [] }, undefined)).toBeNull();
  });
});
