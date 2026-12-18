import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type { SqlExec } from '../src/introspect.js';
import { putClaim, releaseClaim, type ClaimAnswer, type ClaimedBucket } from '../src/partition-claims.js';
import type { Claim } from '../src/partition-route.js';
import { PARTITION_CLAIM_STATEMENTS } from '../db/ddl.generated.js';

/**
 * K-71: a claim carries its owner. The bucket alone cannot tell two people in one partition apart,
 * so a second writer read the first one's claim as its own, and gave it back when its write failed.
 * In each race the first writer wins; the second is answered, then fails and gives back whatever
 * it does not already hold, as a writer does. The winner's claim must be where it was.
 */

const WINNER = 'w';
const LOSER = 'l';

const races: {
  name: string;
  kind: Claim;
  value: string;
  first: { bucket: ClaimedBucket; owner: string };
  second: { bucket: ClaimedBucket; owner: string };
  answer: ClaimAnswer;
}[] = [
  {
    name: 'a duplicate create of an address, in the same partition',
    kind: 'email',
    value: 'gus@example.com',
    first: { bucket: 5, owner: WINNER },
    second: { bucket: 5, owner: LOSER },
    answer: false,
  },
  {
    name: 'a create for a personal number another person holds, in another partition',
    kind: 'provider-account',
    value: 'bankid:197001012380',
    first: { bucket: 5, owner: WINNER },
    second: { bucket: 9, owner: LOSER },
    answer: false,
  },
  {
    name: 'a retry of the same person’s write',
    kind: 'email',
    value: 'jay@example.com',
    first: { bucket: 5, owner: WINNER },
    second: { bucket: 5, owner: WINNER },
    answer: 'held',
  },
];

function partition(): { db: Database.Database; sql: SqlExec } {
  const db = new Database(':memory:');
  for (const stmt of PARTITION_CLAIM_STATEMENTS) db.exec(stmt);
  const sql: SqlExec = {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const rows = stmt.reader ? (stmt.all(...(bindings as [])) as Record<string, unknown>[]) : (stmt.run(...(bindings as [])), []);
      return { columnNames: [], toArray: () => rows, raw: () => [][Symbol.iterator]() };
    },
  };
  return { db, sql };
}

describe('a claim is kept and given back only by its owner', () => {
  it.each(races)('$name', ({ kind, value, first, second, answer }) => {
    const { db, sql } = partition();
    expect(putClaim(sql, kind, value, first.bucket, first.owner)).toBe('taken');

    const answered = putClaim(sql, kind, value, second.bucket, second.owner);
    expect(answered).toBe(answer);
    if (answered !== 'held') releaseClaim(sql, kind, value, second.bucket, second.owner);

    expect(db.prepare('SELECT bucket, owner FROM partition_claim WHERE kind = ?').all(kind)).toEqual([first]);
  });
});
