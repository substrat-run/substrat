/** RFC wire-signing §4: the nonce store's one claim, against a real SQLite. */
import { DatabaseSync } from 'node:sqlite';
import { assert, describe, expect, it } from 'vitest';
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

/** The store as it was before the ledger (#5385): what an existing scope still holds. */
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
const ledger = (db: DatabaseSync) =>
  (db.prepare(`SELECT until_s, nonce FROM ${WIRE_NONCE_LEDGER} ORDER BY until_s, nonce`).all() as { until_s: number; nonce: string }[]).map(
    (r) => `${r.until_s}:${r.nonce}`,
  );
const tables = (db: DatabaseSync) =>
  (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);
/** `sql` without the claim's replay lookup of `held`, so only the write's own key can refuse it. */
const withoutLookup = (sql: SwitchSql, held: string): SwitchSql => ({
  all: (q, ...p) => (/^SELECT 1 FROM _substrat_wire_nonce_ledger WHERE until_s = \? AND nonce = \?$/.test(q) && p[1] === held ? [] : sql.all(q, ...p)),
  run: sql.run,
});
/** One transaction around `fn`, rolled back when it throws, as each adapter runs a claim. */
const inTransaction = (db: DatabaseSync) => <T>(fn: () => T): T => {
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

  it('a live nonce is refused while an expired row waits to be reused, and the key refuses it when the lookup does not', () => {
    for (const lookup of ['asked', 'not asked'] as const) {
      const { db, sql: plain } = store();
      const sql = (held: string) => (lookup === 'asked' ? plain : withoutLookup(plain, held));
      claimWireNonceIn(plain, nonce(1), 110, 100);
      claimWireNonceIn(plain, nonce(2), 300, 100);
      const before = ledger(db);
      // At 200 nonce(1)'s row is there to reuse and nonce(2) is live: its replay is refused on the
      // reuse path, and changes nothing.
      expect(claimWireNonceIn(sql(nonce(2)), nonce(2), 300, 200), lookup).toBe(false);
      expect(ledger(db), lookup).toEqual(before);
      // Nothing to reuse: refused on the insert path too.
      claimWireNonceIn(plain, nonce(3), 320, 200);
      expect(claimWireNonceIn(sql(nonce(3)), nonce(3), 320, 201), lookup).toBe(false);
      expect(rows(db), lookup).toBe(2);
    }
  });

  it('a replay after its row was reused is refused for being late, on the same clock reading that reused it', () => {
    const { db, sql } = store();
    // `until` is exp + skew, as the verifier passes it. A row whose `until` is this second is live:
    claimWireNonceIn(sql, nonce(1), 150, 100);
    expect(claimWireNonceIn(sql, nonce(2), 400, 150)).toBe(true);
    expect(rows(db)).toBe(2);
    expect(claimWireNonceIn(sql, nonce(1), 150, 150)).toBe(false);
    // At 151 the next claim takes nonce(1)'s row, and nonce(1)'s replay at 151 is late.
    expect(claimWireNonceIn(sql, nonce(3), 400, 151)).toBe(true);
    expect(ledger(db)).not.toContain(`150:${nonce(1)}`);
    expect(claimWireNonceIn(sql, nonce(1), 150, 151)).toBe(false);
    expect(rows(db)).toBe(2);
  });

  it('reuses the oldest expired row and never a live one, and adds a row when none has expired', () => {
    const { db, sql } = store();
    claimWireNonceIn(sql, nonce(1), 110, 100);
    claimWireNonceIn(sql, nonce(2), 300, 100);
    expect(claimWireNonceIn(sql, nonce(3), 320, 200)).toBe(true);
    expect(ledger(db)).toEqual([`300:${nonce(2)}`, `320:${nonce(3)}`]);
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

  it('the count in memory: counted once, recounted when stale high, counted afresh after a restart, never left low', () => {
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
    for (let i = 1; i <= 3; i++) expect(claimWireNonceIn(watched, nonce(i), 200, 100, 4, memo)).toBe(true);
    expect(counts).toHaveLength(1);
    // A claim whose transaction rolls back leaves the count high, never low.
    expect(() => inTransaction(db)(() => (claimWireNonceIn(watched, nonce(4), 200, 100, 4, memo), assert.fail('rolled back')))).toThrow();
    expect(rows(db)).toBe(3);
    expect(memo.rows).toBe(4);
    // Stale high at the cap: recounted, and admitted.
    expect(claimWireNonceIn(watched, nonce(5), 200, 100, 4, memo)).toBe(true);
    expect(memo.rows).toBe(4);
    // A restart remembers nothing: it counts, and the store is full.
    expect(claimWireNonceIn(watched, nonce(6), 200, 100, 4, {})).toBe('full');
    expect(claimWireNonceIn(watched, nonce(6), 200, 100, 4, memo)).toBe('full');
  });

  it('two claims of one nonce in one moment: the first is admitted, the second refused', () => {
    // A store is reached one claim at a time (a Durable Object's single thread, the SQLite host's
    // actor), each in its own transaction, so "the same moment" is two claims at one clock reading.
    const { sql } = store();
    expect([claimWireNonceIn(sql, nonce(1), 200, 100), claimWireNonceIn(sql, nonce(1), 200, 100)]).toEqual([true, false]);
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
  /** A store from before the ledger, holding nonce(1) expired at 100 and nonce(2), nonce(3) live. */
  const legacy = () => {
    const s = store(LEGACY_DDL);
    s.db.prepare(`INSERT INTO _substrat_wire_nonces (nonce, until_s) VALUES (?, ?), (?, ?), (?, ?)`).run(nonce(1), 99, nonce(2), 100, nonce(3), 250);
    s.db.prepare(`INSERT INTO _substrat_wire_nonce_count (slot, live) VALUES ('live', 3)`).run();
    s.db.exec(WIRE_NONCE_DDL);
    return s;
  };

  it('carries every live legacy row, leaves the legacy tables as they were, and leaves no gap', () => {
    const { db, sql } = legacy();
    const memo: WireNonceMemo = { rows: 7 };
    expect(carryWireNoncesIn(sql, 100, memo)).toBe(2);
    expect(memo).toEqual({ carried: true });
    expect(tables(db)).toEqual(['_substrat_wire_nonce_count', WIRE_NONCE_LEDGER, '_substrat_wire_nonces']);
    expect(Number((db.prepare('SELECT COUNT(*) AS n FROM _substrat_wire_nonces').get() as { n: number }).n)).toBe(3);
    // Spent before the carry, refused after it, at its last second too; the expired one is late.
    expect(claimWireNonceIn(sql, nonce(2), 100, 100)).toBe(false);
    expect(claimWireNonceIn(sql, nonce(3), 250, 120)).toBe(false);
    expect(claimWireNonceIn(sql, nonce(1), 99, 100)).toBe(false);
    expect(claimWireNonceIn(sql, nonce(4), 250, 120)).toBe(true);
  });

  it('interrupted half way, it rolls back whole, and run again it carries everything; once carried, it writes nothing', () => {
    const { db, sql } = legacy();
    const crashing: SwitchSql = {
      all: (q, ...p) => {
        const out = sql.all(q, ...p);
        if (/^INSERT INTO _substrat_wire_nonce_ledger/.test(q)) throw new Error('the object stopped');
        return out;
      },
      run: sql.run,
    };
    const memo: WireNonceMemo = {};
    expect(() => inTransaction(db)(() => carryWireNoncesIn(crashing, 100, memo))).toThrow('the object stopped');
    expect(rows(db)).toBe(0);
    expect(memo.carried).toBeUndefined();
    // A row of the legacy store already in the ledger (a carry an earlier start committed) is kept as it is.
    db.prepare(`INSERT INTO ${WIRE_NONCE_LEDGER} (until_s, nonce) VALUES (?, ?)`).run(250, nonce(3));
    expect(inTransaction(db)(() => carryWireNoncesIn(sql, 100, memo))).toBe(1);
    expect(ledger(db)).toEqual([`100:${nonce(2)}`, `250:${nonce(3)}`]);
    // The next start carries again and finds nothing new.
    expect(inTransaction(db)(() => carryWireNoncesIn(sql, 100, {}))).toBe(0);
  });

  it('a start after a version from before the ledger ran again carries the nonces that version spent', () => {
    const { db, sql } = legacy();
    carryWireNoncesIn(sql, 100, {});
    // The older version, running again for a while, spends nonce(5) in its own table.
    db.prepare(`INSERT INTO _substrat_wire_nonces (nonce, until_s) VALUES (?, ?)`).run(nonce(5), 260);
    expect(carryWireNoncesIn(sql, 110, {})).toBe(1);
    expect(claimWireNonceIn(sql, nonce(5), 260, 110)).toBe(false);
  });

  it('with no legacy table, answers null, reads the schema once per memo, and writes nothing', () => {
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
    const { db, sql } = legacy();
    const build = () => db.exec(WIRE_NONCE_DDL);
    const memo: WireNonceMemo = {};
    // Not a nonce: refused inside the transaction, after the carry ran.
    expect(() => claimCarryingWireNonceIn(sql, inTransaction(db), build, 'not a nonce', 200, 100, memo)).toThrow(TypeError);
    expect(memo).toEqual({});
    expect(rows(db)).toBe(0);
    expect(claimCarryingWireNonceIn(sql, inTransaction(db), build, nonce(2), 100, 100, memo)).toBe(false);
    expect(claimCarryingWireNonceIn(sql, inTransaction(db), build, nonce(4), 200, 100, memo)).toBe(true);
  });

  it('every name the store has had is one a dump leaves out', () => {
    for (const name of [WIRE_NONCE_LEDGER, '_substrat_wire_nonces', '_SUBSTRAT_WIRE_NONCE_COUNT']) expect(isWireNonceTable(name)).toBe(true);
    expect(isWireNonceTable('_substrat_meta')).toBe(false);
  });
});
