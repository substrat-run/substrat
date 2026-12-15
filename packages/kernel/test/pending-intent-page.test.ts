/**
 * #4183: the drain's pending read in bounded pages. Both adapters call this one reader, and the
 * contract suite holds them to it on a short backlog; this holds the paging itself, with the
 * bounds made small rather than filling a production-size page.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { readPendingPlatformRequestPage } from '../src/platform-request-query.js';

function journal() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE _substrat_platform_requests (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
    requested_by TEXT NOT NULL, impersonation TEXT, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT, last_failure TEXT, result TEXT, requested_at TEXT NOT NULL, settled_at TEXT)`);
  const insert = db.prepare(
    `INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, requested_at) VALUES (?, 'k', ?, '{}', ?, ?)`,
  );
  const add = (id: string | null, payload = '1', status = 'pending', requestedAt = 't') => insert.run(id, payload, status, requestedAt);
  const all = (sql: string, ...params: (string | number)[]) => db.prepare(sql).all(...params);
  // Walk every page, the way the drain does, and keep what each page held.
  const walk = (bounds: { rows?: number; bytes?: number }) => {
    const pages: (string | null)[][] = [];
    let after: string | null = null;
    do {
      const page = readPendingPlatformRequestPage(all, after, bounds);
      pages.push(page.rows.map((r) => r.id));
      after = page.next;
    } while (after !== null);
    return pages;
  };
  return { db, add, all, walk };
}

describe('readPendingPlatformRequestPage', () => {
  it('pages a backlog oldest first, by rows, skipping what is not pending, and counts every pending row', () => {
    const { add, all, walk } = journal();
    for (const id of ['c', 'a', 'e', 'b', 'd']) add(id);
    add('x', '1', 'done');
    // Insertion order, not id order: the rowid is the cursor.
    expect(walk({ rows: 2 })).toEqual([['c', 'a'], ['e', 'b'], ['d']]);
    expect(readPendingPlatformRequestPage(all, null, { rows: 2 })).toMatchObject({ next: '2', pending: 5 });
    // An exact fit says there is no more, so the walk reads no empty page.
    expect(walk({ rows: 5 })).toEqual([['c', 'a', 'e', 'b', 'd']]);
  });

  it('bounds a page by stored bytes, and reads a row larger than the bound alone', () => {
    const { add, walk } = journal();
    // Each row's stored bytes: id 1 + kind 1 + payload + requested_by 2 + status 7 + attempts 1 + requested_at.
    add('a', 'x'.repeat(7)); // 20
    add('b', 'x'.repeat(7)); // 20
    add('c', 'x'.repeat(97)); // 110, over the bound on its own
    add('d', 'x'.repeat(7)); // 20
    expect(walk({ bytes: 45 })).toEqual([['a', 'b'], ['c'], ['d']]);
    // A restored row's scalars are as stored, and count: a long instant alone fills a page.
    const restored = journal();
    restored.add('a', 'x'.repeat(7));
    restored.add('b', 'x'.repeat(7), 'pending', 't'.repeat(100));
    expect(restored.walk({ bytes: 45 })).toEqual([['a'], ['b']]);
  });

  it('a row with no id cannot stall the cursor', () => {
    const { add, walk } = journal();
    add(null);
    add('a');
    add(null);
    expect(walk({ rows: 1 })).toEqual([[null], ['a'], [null]]);
  });

  it('refuses a cursor it did not hand out, rather than reading from the start', () => {
    const { all } = journal();
    expect(() => readPendingPlatformRequestPage(all, 'a1')).toThrow(/not a pending-intent page cursor/);
    expect(readPendingPlatformRequestPage(all, null)).toEqual({ rows: [], next: null, pending: 0 });
  });
});
