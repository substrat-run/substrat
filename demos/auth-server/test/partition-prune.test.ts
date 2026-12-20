import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type { SqlExec } from '../src/introspect.js';
import { PARTITION_PRUNE_KINDS, nextPruneDue, pruneExpired } from '../src/expiry-prune.js';
import { findClaim, nextClaimExpiry, pruneExpiredClaims, putClaim } from '../src/partition-claims.js';
import { PARTITION_STATEMENTS } from '../src/partition-schema.js';

/**
 * K-71: a shared issuer's partition deletes what has expired. A partition holds a person's tables
 * and the claims, and no client assertion, so the prune walks the kinds it holds, and a token's
 * claim goes with the token while an email's never expires.
 */

const NOW = Date.UTC(2026, 11, 17, 12);
const GRACE = 60 * 60_000;
const LATER = NOW + 7 * 24 * 60 * 60_000;

let db: Database.Database;
let sql: SqlExec;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  for (const stmt of PARTITION_STATEMENTS) db.exec(stmt);
  sql = {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const rows = stmt.reader ? (stmt.all(...(bindings as [])) as Record<string, unknown>[]) : (stmt.run(...(bindings as [])), []);
      return { columnNames: [], toArray: () => rows, raw: () => [][Symbol.iterator]() };
    },
  };
  db.prepare(`INSERT INTO user (id, name, email) VALUES ('u1', 'Ada', 'ada@example.com')`).run();
  const session = db.prepare(`INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES (?, ?, ?, 0, 'u1')`);
  session.run('gone', NOW - GRACE - 1, 't-gone');
  session.run('kept', LATER, 't-kept');
});

describe('a partition prunes what it holds', () => {
  it('deletes expired sessions without reaching for a table only the issuer object has', () => {
    expect(() => nextPruneDue(sql, NOW, GRACE)).toThrow(/oauth_client_assertion/);
    const result = pruneExpired(sql, NOW, { mode: 'on', graceMs: GRACE, kinds: PARTITION_PRUNE_KINDS });
    expect(result.counts.session).toBe(1);
    expect((db.prepare('SELECT id FROM session').all() as { id: string }[]).map((r) => r.id)).toEqual(['kept']);
    expect(nextPruneDue(sql, NOW, GRACE, PARTITION_PRUNE_KINDS)).toBe(LATER + GRACE);
  });

  it("deletes a token's claim once it is past the grace, and never an email's", () => {
    putClaim(sql, 'oauth-token', 'hash-gone', 3, null, NOW - GRACE - 1);
    putClaim(sql, 'oauth-token', 'hash-live', 3, null, LATER);
    putClaim(sql, 'email', 'ada@example.com', 3, 'ada');

    expect(pruneExpiredClaims(sql, NOW - GRACE, 1, 5)).toEqual({ deleted: 1, more: false });
    expect(findClaim(sql, 'oauth-token', 'hash-gone')).toBeUndefined();
    expect(findClaim(sql, 'oauth-token', 'hash-live')).toBe(3);
    expect(findClaim(sql, 'email', 'ada@example.com')).toBe(3);
    expect(nextClaimExpiry(sql, NOW - GRACE)).toBe(LATER);
  });
});
