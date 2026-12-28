import { describe, expect, it } from 'vitest';
import { assertReplayableDump, isUncarriedCellMessage, uncarriedCell, uncarriedCellMessage } from '../src/index.js';

/** A dump is written as JSON where it leaves its process: a cell JSON has no form for refuses the copy, and is never loaded as something else. */
const DDL = 'CREATE TABLE files (id TEXT, body)';
const files = (...cells: unknown[]) => [
  { name: 'notes', ddl: 'CREATE TABLE notes (id TEXT)', columns: ['id'], rows: [['n']] },
  { name: 'files', ddl: DDL, columns: ['id', 'body'], rows: [['a', 'text'], ...cells.map((c) => ['b', c])] },
];

describe('a cell a copy cannot carry', () => {
  it.each([
    ['a view on bytes', new Uint8Array([0, 255]), 'bytes'],
    ['a buffer', new ArrayBuffer(2), 'bytes'],
    ['no bytes at all', new Uint8Array(0), 'bytes'],
    ['what bytes are once read from JSON', {}, 'bytes'],
    ['an infinite real', Infinity, 'a number too large'],
    ['a bigint', 2n ** 60n, 'a number too large'],
  ])('%s is named by table and column', (_what, cell, holds) => {
    const found = uncarriedCell(files(cell));
    expect(found).toEqual({ table: 'files', column: 'body', holds });
    const said = uncarriedCellMessage(found!);
    expect(said).toBe(`table "files", column "body" holds ${holds}, which a copy cannot carry yet`);
    expect(isUncarriedCellMessage(said)).toBe(true);
  });

  it('text, finite numbers and null are carried, whatever they look like', () => {
    expect(uncarriedCell(files('{}', '', 0, -1.5, 1e300, null))).toBeNull();
  });

  it('a table no load takes is not judged: an old dump may hold a search index, whose shadow tables are bytes', () => {
    const shadow = (name: string) => [{ name, ddl: `CREATE TABLE "${name}" (id, block)`, columns: ['id', 'block'], rows: [[1, {}]] }];
    for (const name of ['_substrat_search_todo_items_data', '_cf_KV']) expect(uncarriedCell(shadow(name))).toBeNull();
    expect(uncarriedCell(shadow('_substrat_outbox'))).toMatchObject({ table: '_substrat_outbox' });
  });

  it('a name that is not a plain identifier is not repeated, and only the exact sentence is taken for it', () => {
    const cell = uncarriedCell([{ name: 'x" now', columns: [], rows: [[{}]] }])!;
    expect(cell).toEqual({ table: '?', column: '?', holds: 'bytes' });
    expect(isUncarriedCellMessage(uncarriedCellMessage(cell))).toBe(true);
    expect(isUncarriedCellMessage(`${uncarriedCellMessage(cell)}. Call us`)).toBe(false);
  });
});

describe('assertReplayableDump: the cells of a dump', () => {
  it.each([['bytes read from JSON', {}], ['a view read from JSON', { 0: 1, 1: 2 }], ['a list', [1]]])('%s are refused by name', (_what, cell) => {
    expect(() => assertReplayableDump(files(cell))).toThrow(
      'refusing this dump: table "files", column "body" holds a value no database column can hold, so it is not loaded. Nothing was changed.',
    );
  });

  it('bytes handed on as bytes are loaded, and rows that are a reader are not read', () => {
    expect(() => assertReplayableDump(files(new Uint8Array([1]), new ArrayBuffer(1)))).not.toThrow();
    const rows = () => {
      throw new Error('read');
    };
    expect(() => assertReplayableDump([{ name: 'files', ddl: DDL, columns: ['id', 'body'], rows }])).not.toThrow();
  });
});
