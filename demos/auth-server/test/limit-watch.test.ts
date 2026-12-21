import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import type { SqlExec } from '../src/introspect.js';
import { LIMITS, LimitWatch, limitFlags, raiseFlag, RELOG_MS, WATCH_AT } from '../src/limit-watch.js';

/** A `config` table, as an issuer object has one. */
function config(): SqlExec {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const rows = stmt.reader ? (stmt.all(...(bindings as [])) as Record<string, unknown>[]) : (stmt.run(...(bindings as [])), []);
      return { columnNames: [], toArray: () => rows, raw: () => [][Symbol.iterator]() };
    },
  };
}

// A limit a test can count to: 100 requests a second, over windows of one second.
const limits = { storageBytes: 1000, requestsPerSecond: 100 };

/** `n` requests spread evenly over one window from `start`, and the next window's first. */
function windowOf(watch: LimitWatch, start: number, n: number) {
  const seen = [];
  for (let i = 0; i < n; i++) seen.push(watch.request(start + (i * 1000) / n));
  return [...seen, watch.request(start + 1000)].filter(Boolean);
}

describe('the limit watch (K-71)', () => {
  it('watches at half of a Durable Object’s limits', () => {
    expect(WATCH_AT).toBe(0.5);
    expect(LIMITS).toEqual({ storageBytes: 10 * 1024 ** 3, requestsPerSecond: 1000 });
  });

  it('reads traffic at half the limit over a window, and not a window below it', () => {
    const watch = new LimitWatch({ limits, windowMs: 1000 });
    expect(windowOf(watch, 0, 49)).toEqual([]);
    // The request that opened this window counts in it, so 49 more make 50.
    expect(windowOf(watch, 1000, 49)).toEqual([{ kind: 'traffic', value: 50, limit: 100 }]);
  });

  it('reads storage at half the limit, at most once a period', () => {
    const watch = new LimitWatch({ limits, storageEveryMs: 1000 });
    expect(watch.storage(499)).toBeUndefined();
    expect(watch.storage(500)).toEqual({ kind: 'storage', value: 500, limit: 1000 });
    expect([watch.storageDue(0), watch.storageDue(999), watch.storageDue(1000)]).toEqual([true, false, true]);
  });

  it('keeps a flag for each limit, and logs it first and then once an hour while it holds', () => {
    const sql = config();
    const reading = { kind: 'storage' as const, value: 600, limit: 1000 };
    expect(raiseFlag(sql, reading, 0)).toBe(true);
    expect(raiseFlag(sql, reading, RELOG_MS - 1)).toBe(false);
    expect(raiseFlag(sql, { ...reading, value: 700 }, RELOG_MS)).toBe(true);
    expect(limitFlags(sql)).toEqual({ storage: { first: 0, last: RELOG_MS, logged: RELOG_MS, value: 700, limit: 1000 } });
  });
});
