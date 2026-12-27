import { describe, expect, it } from 'vitest';
import { externalContentOf, unreadableIndexes } from '../src/unreadable-index.js';

describe('externalContentOf', () => {
  it.each([
    [`CREATE VIRTUAL TABLE idx USING fts5(title, content='notes', content_rowid='rowid')`, 'notes'],
    [`CREATE VIRTUAL TABLE idx USING fts5(title, content_rowid='rowid', content="o""dd")`, 'o"dd'],
    [`CREATE VIRTUAL TABLE idx USING fts4(title, content=notes)`, 'notes'],
    [`CREATE VIRTUAL TABLE idx USING fts5(title)`, null],
    [`CREATE VIRTUAL TABLE idx USING fts5(title, content='')`, null],
    [`CREATE VIRTUAL TABLE idx USING fts5(title, content_rowid='id')`, null],
    [`CREATE VIRTUAL TABLE geo USING rtree(id, minx, maxx)`, null],
    [`CREATE TABLE notes (content TEXT DEFAULT 'x', title TEXT)`, null],
    [null, null],
  ])('%s → %s', (sql, content) => {
    expect(externalContentOf(sql)).toBe(content);
  });
});

describe('unreadableIndexes', () => {
  const refuse = (name: string) => {
    throw new Error(`no such table: main.${name}_gone`);
  };

  it('leaves out an external-content index that cannot be read, with its shadow tables, and names it', () => {
    const { unreadable, leaveOut } = unreadableIndexes(
      [
        { name: 'Idx', sql: `CREATE VIRTUAL TABLE Idx USING fts5(title, content='gone')` },
        { name: 'idx_data', sql: `CREATE TABLE 'idx_data'(id INTEGER PRIMARY KEY, block BLOB)` },
      ],
      refuse,
    );
    expect(unreadable).toEqual([{ name: 'Idx', contentTable: 'gone', error: 'no such table: main.Idx_gone' }]);
    expect([...leaveOut].sort()).toEqual(['idx', 'idx_config', 'idx_content', 'idx_data', 'idx_docsize', 'idx_idx']);
  });

  it('never judges an ordinary table, an index that keeps its own text, or an index whose content table is still there, so their reads still fail the walk', () => {
    const asked: string[] = [];
    const { unreadable, leaveOut } = unreadableIndexes(
      [
        { name: 'notes', sql: `CREATE TABLE notes (id TEXT, content TEXT)` },
        { name: 'own', sql: `CREATE VIRTUAL TABLE own USING fts5(title)` },
        { name: 'bare', sql: `CREATE VIRTUAL TABLE bare USING fts5(title, content='')` },
        { name: 'kept', sql: `CREATE VIRTUAL TABLE kept USING fts5(title, content='notes')` },
      ],
      (name) => asked.push(name),
    );
    expect(asked).toEqual([]);
    expect(unreadable).toEqual([]);
    expect(leaveOut.size).toBe(0);
  });
});
