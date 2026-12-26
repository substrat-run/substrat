/** RFC wire-signing §4: the nonce store's one claim, against a real SQLite. */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { SwitchSql } from '../src/system-switch.js';
import {
  WIRE_NONCE_DDL,
  WIRE_NONCE_LEDGER,
  carryWireNoncesIn,
  claimCarryingWireNonceIn,
  claimWireNonceIn,
  isWireNonceTable,
  isWireNonceWrite,
  type WireNonceMemo,
} from '../src/wire-nonce.js';

/** The store as it was before the ledger (#NONCEPR): what an existing scope still holds. */
const LEGACY_DDL = `
  CREATE TABLE _substrat_wire_nonces (nonce TEXT PRIMARY KEY, until_s INTEGER NOT NULL) WITHOUT ROWID;
  CREATE INDEX _substrat_wire_nonces_until ON _substrat_wire_nonces (until_s);
  CREATE TABLE _substrat_wire_nonce_count (slot TEXT PRIMARY KEY, live INTEGER NOT NULL) WITHOUT ROWID;
`;

function store(ddl = WIRE_NONCE_DDL): { db: DatabaseSync; sql: SwitchSql; writes: string[] } {
  const db = new DatabaseSync(':memory:');
  db.exec(ddl);
  const writes: string[] = [];
  const sql: SwitchSql = {
    all: (q, ...p) => {
      if (!/^\s*SELECT/i.test(q)) writes.push(q);
      return db.prepare(q).all(...p) as Record<string, unknown>[];
    },
    run: (q, ...p) => {
      writes.push(q);
      db.prepare(q).run(...p);
    },
  };
  return { db, sql, writes };
}

/** A canonical 22-character nonce, distinct per `i`. */
const nonce = (i: number) => `${i.toString(36).padStart(21, 'a')}A`;
const rows = (db: DatabaseSync) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${WIRE_NONCE_LEDGER}`).get() as { n: number }).n);
const tables = (db: DatabaseSync) =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);

describe('claimWireNonceIn', () => {
  it('answers true once for a nonce, then false while it is held', () => {
    const { sql } = store();
    expect(claimWireNonceIn(sql, nonce(1), 200, 100)).toBe(true);
    expect(claimWireNonceIn(sql, nonce(1), 200, 101)).toBe(false);
  });

  it('answers false for a claim made after `until`, and records nothing; at `until` it is in time', () => {
    const { db, sql } = store();
    expect(claimWireNonceIn(sql, nonce(1), 100, 101)).toBe(false);
    expect(rows(db)).toBe(0);
    expect(claimWireNonceIn(sql, nonce(1), 100, 100)).toBe(true);
  });

  it('at the edge of the window: a replay at `until` is refused although another claim reuses rows then', () => {
    const { db, sql } = store();
    // `until` is exp + skew, as the verifier passes it. The row of a claim at its last second…
    claimWireNonceIn(sql, nonce(1), 150, 100);
    // …is not reused by a claim in that same second, since it is still live then…
    expect(claimWireNonceIn(sql, nonce(2), 400, 150)).toBe(true);
    expect(rows(db)).toBe(2);
    expect(claimWireNonceIn(sql, nonce(1), 150, 150)).toBe(false);
    // …and once it is past, the claim it would answer is late, and the row is reused.
    expect(claimWireNonceIn(sql, nonce(1), 150, 151)).toBe(false);
    expect(claimWireNonceIn(sql, nonce(3), 400, 151)).toBe(true);
    expect(rows(db)).toBe(2);
  });

  it('reuses the oldest expired row and never a live one, so a replay is refused while rows are reused', () => {
    const { db, sql } = store();
    claimWireNonceIn(sql, nonce(1), 110, 100);
    claimWireNonceIn(sql, nonce(2), 300, 100);
    // nonce(1) expired: the next claim takes its row and leaves nonce(2)'s.
    expect(claimWireNonceIn(sql, nonce(3), 320, 200)).toBe(true);
    expect(rows(db)).toBe(2);
    expect(claimWireNonceIn(sql, nonce(2), 300, 201)).toBe(false);
    expect(claimWireNonceIn(sql, nonce(3), 320, 201)).toBe(false);
    // Nothing expired: a row is added rather than a live one rewritten.
    expect(claimWireNonceIn(sql, nonce(4), 330, 202)).toBe(true);
    expect(rows(db)).toBe(3);
  });

  it('the cap: claims up to it are admitted, the next is full, a held nonce is still a replay, and expiry frees a row', () => {
    const { sql } = store();
    const cap = 3;
    for (let i = 1; i <= cap; i++) expect(claimWireNonceIn(sql, nonce(i), 200, 100, cap)).toBe(true);
    expect(claimWireNonceIn(sql, nonce(9), 500, 150, cap)).toBe('full');
    expect(claimWireNonceIn(sql, nonce(1), 200, 150, cap)).toBe(false);
    expect(claimWireNonceIn(sql, nonce(9), 500, 201, cap)).toBe(true);
  });

  it('a remembered count is counted only once, and a stale high one is recounted before it refuses', () => {
    const { db, sql } = store();
    const counts: string[] = [];
    const watched: SwitchSql = {
      all: (q, ...p) => {
        if (/COUNT\(\*\)/.test(q)) counts.push(q);
        return sql.all(q, ...p);
      },
      run: sql.run,
    };
    const memo: WireNonceMemo = {};
    for (let i = 1; i <= 3; i++) expect(claimWireNonceIn(watched, nonce(i), 200, 100, 5, memo)).toBe(true);
    expect(counts).toHaveLength(1);
    expect(memo.rows).toBe(3);
    // Too high (a claim whose transaction then rolled back): recounted at the cap, and admitted.
    memo.rows = 5;
    expect(claimWireNonceIn(watched, nonce(4), 200, 100, 5, memo)).toBe(true);
    expect(memo.rows).toBe(4);
    expect(rows(db)).toBe(4);
  });

  it('two claims of one nonce in one moment: the first is admitted, the second refused', () => {
    // A store is reached one claim at a time (a Durable Object's single thread, the SQLite host's
    // actor), each in its own transaction, so "the same moment" is two claims at one clock reading.
    const { sql } = store();
    const answers = [claimWireNonceIn(sql, nonce(1), 200, 100), claimWireNonceIn(sql, nonce(1), 200, 100)];
    expect(answers).toEqual([true, false]);
  });

  it('refuses a nonce or a time that is not one before writing anything', () => {
    const { sql, writes } = store();
    for (const bad of ['', `${nonce(1).slice(0, 21)}B`, `${nonce(1)}A`]) expect(() => claimWireNonceIn(sql, bad, 200, 100)).toThrow(TypeError);
    for (const t of [-1, 1.5, Number.NaN]) expect(() => claimWireNonceIn(sql, nonce(1), t, 100)).toThrow(TypeError);
    expect(() => claimWireNonceIn(sql, nonce(1), 200, Number.NaN)).toThrow(TypeError);
    expect(writes).toEqual([]);
  });

  it('writes one row per claim, only with the statements isWireNonceWrite admits, and it admits no other', () => {
    const { sql, writes } = store();
    claimWireNonceIn(sql, nonce(1), 200, 100);
    claimWireNonceIn(sql, nonce(2), 400, 300);
    expect(writes).toHaveLength(2);
    for (const w of writes) expect(isWireNonceWrite(w)).toBe(true);
    expect(isWireNonceWrite(`DELETE FROM ${WIRE_NONCE_LEDGER}`)).toBe(false);
  });
});

describe('carryWireNoncesIn', () => {
  it('carries every live legacy row into the ledger, drops the legacy tables, and leaves no gap', () => {
    const { db, sql } = store(LEGACY_DDL);
    db.prepare(`INSERT INTO _substrat_wire_nonces (nonce, until_s) VALUES (?, ?), (?, ?), (?, ?)`).run(nonce(1), 99, nonce(2), 100, nonce(3), 250);
    db.prepare(`INSERT INTO _substrat_wire_nonce_count (slot, live) VALUES ('live', 3)`).run();
    db.exec(WIRE_NONCE_DDL);
    const memo: WireNonceMemo = { rows: 7 };
    // Expired at 100: nonce(1). Its claim is refused for being late, with or without its row.
    expect(carryWireNoncesIn(sql, 100, memo)).toBe(2);
    expect(tables(db)).toEqual([WIRE_NONCE_LEDGER]);
    expect(memo).toEqual({ carried: true });
    // Spent before the carry, refused after it, at its last second too.
    expect(claimWireNonceIn(sql, nonce(2), 100, 100)).toBe(false);
    expect(claimWireNonceIn(sql, nonce(3), 250, 120)).toBe(false);
    expect(claimWireNonceIn(sql, nonce(1), 99, 100)).toBe(false);
    expect(claimWireNonceIn(sql, nonce(4), 250, 120)).toBe(true);
  });

  it('with nothing to carry, reads the schema once per memo and writes nothing', () => {
    const { sql, writes } = store();
    const reads: string[] = [];
    const watched: SwitchSql = { all: (q, ...p) => (reads.push(q), sql.all(q, ...p)), run: sql.run };
    const memo: WireNonceMemo = {};
    expect(carryWireNoncesIn(watched, 100, memo)).toBeNull();
    expect(carryWireNoncesIn(watched, 100, memo)).toBeNull();
    expect(reads).toHaveLength(1);
    expect(writes).toEqual([]);
  });

  it('a claim that fails rolls its carry back and forgets it, so the next claim carries again', () => {
    const { db, sql } = store(LEGACY_DDL);
    db.prepare(`INSERT INTO _substrat_wire_nonces (nonce, until_s) VALUES (?, ?)`).run(nonce(1), 200);
    const transaction = <T>(fn: () => T): T => {
      db.exec('BEGIN');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    };
    const build = () => db.exec(WIRE_NONCE_DDL);
    const memo: WireNonceMemo = {};
    // Not a nonce: refused inside the transaction, after the carry ran.
    expect(() => claimCarryingWireNonceIn(sql, transaction, build, 'not a nonce', 200, 100, memo)).toThrow(TypeError);
    expect(memo).toEqual({});
    expect(tables(db)).toContain('_substrat_wire_nonces');
    expect(claimCarryingWireNonceIn(sql, transaction, build, nonce(1), 200, 100, memo)).toBe(false);
    expect(claimCarryingWireNonceIn(sql, transaction, build, nonce(2), 200, 100, memo)).toBe(true);
  });

  it('every name the store has had is one a dump leaves out', () => {
    for (const name of [WIRE_NONCE_LEDGER, '_substrat_wire_nonces', '_SUBSTRAT_WIRE_NONCE_COUNT']) expect(isWireNonceTable(name)).toBe(true);
    expect(isWireNonceTable('_substrat_meta')).toBe(false);
  });
});
