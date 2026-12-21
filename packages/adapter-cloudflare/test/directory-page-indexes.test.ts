import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { MIRROR_PAGE_INDEXES } from '../src/directory-mirror.js';
import { insertOf, seed } from './directory-split-fixture.js';

/**
 * K-68 A2: what the page indexes cost a directory that is already full when the deploy carrying them
 * starts it. Each is built once, by the directory's construction, and counted as Cloudflare bills it: one
 * pass over its table and one over the sort that feeds the index (two rows read per row, and a handful of
 * the schema's), and an entry written per row (and the schema's row). No table is rewritten. A directory
 * that holds them builds nothing.
 */
const ROWS = 200;
const tableOf = (stmt: string) => /\bON (\w+) \(/.exec(stmt)![1]!;
const nameOf = (stmt: string) => /IF NOT EXISTS (\w+) ON/.exec(stmt)![1]!;

describe('the directory’s page indexes (K-68 A2)', () => {
  it('a directory builds them, reading each table once and writing an entry per row; again, it builds nothing', async () => {
    const directory = env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`page-indexes-${ulid()}`));
    const measured = await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      const indexes = () =>
        new Set((sql.exec(`SELECT name FROM sqlite_master WHERE type = 'index'`).toArray() as { name: string }[]).map((r) => r.name));
      // The construction built every one of them.
      const built = MIRROR_PAGE_INDEXES.map(nameOf).filter((n) => !indexes().has(n));
      // A directory from before this change, holding rows in each table.
      const world = seed(sql);
      for (const stmt of MIRROR_PAGE_INDEXES) sql.exec(`DROP INDEX ${nameOf(stmt)}`);
      for (const stmt of MIRROR_PAGE_INDEXES) {
        const table = tableOf(stmt);
        for (let i = 0; i < ROWS; i += 1) insertOf(sql, table, { tenant_id: i % 2 === 0 ? world.t : world.other });
      }
      const cost = (stmt: string) => {
        const cursor = sql.exec(stmt);
        cursor.toArray();
        return { read: cursor.rowsRead, written: cursor.rowsWritten };
      };
      const first = MIRROR_PAGE_INDEXES.map((stmt) => {
        const table = tableOf(stmt);
        const rows = (sql.exec(`SELECT COUNT(*) AS n FROM "${table}"`).one() as { n: number }).n;
        return { table, rows, ...cost(stmt) };
      });
      const again = MIRROR_PAGE_INDEXES.map((stmt) => ({ table: tableOf(stmt), ...cost(stmt) }));
      return { missing: built, first, again };
    });
    expect(measured.missing).toEqual([]);
    for (const m of measured.first) {
      // The table once and its sort once (measured: 2 × rows + 7 to 13 of the schema), an entry per row and the schema's row.
      expect(m.rows).toBeGreaterThanOrEqual(ROWS);
      expect({ table: m.table, read: m.read <= 2 * m.rows + 16, written: m.written <= m.rows + 1 }).toEqual({ table: m.table, read: true, written: true });
    }
    expect(measured.again.filter((m) => m.read > 1 || m.written > 0)).toEqual([]);
  });
});
