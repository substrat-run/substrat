import type { SwitchSql } from './system-switch.js';

/**
 * The wire-signing nonce store (RFC wire-signing §4, Q4 as amended): where a scope records the
 * nonce of each signed call it accepted that changes state, so the same envelope is accepted once.
 *
 * The verifier in the platform's entry claims a nonce here only after every other check of the
 * envelope has passed, and only in the scope the verified envelope names, through the scope host's
 * `claimWireNonceLocal`. Both adapters build these tables from this one definition and claim
 * through `claimWireNonceIn`, so the self-hosted store and the hosted one answer alike.
 *
 * Kernel-written spine, never a module migration. **Store-local**: the tables describe calls this
 * store accepted, not the scope's data, so a dump never carries them and no load takes them from
 * one (`isWireNonceTable`), and a write to them advances no write revision a carry fences on
 * (`isWireNonceWrite`). A load, restore, wipe or delete replaces the store, and the nonces recorded
 * before it go with it, as a rewind drops those recorded after its bookmark, for the rest of their
 * window. That window is short by design: an envelope lives at most two minutes.
 */

/**
 * The nonces, one row each, keyed by `(until_s, nonce)`. `until_s` is the integer Unix second after
 * which a nonce may be forgotten (the envelope's `exp` plus the skew), and departs from the spine's
 * ISO-text rule on purpose: the envelope states its times in Unix seconds and every comparison
 * here is numeric, so text would add a conversion at both ends and change nothing.
 *
 * Why the key leads with `until_s`. A replay is the same signed bytes, so it carries the same `exp`
 * and reaches the same `until`: the replay check is one primary-key lookup, as it was when the key
 * was the nonce alone. And with `until_s` first, the oldest row is the first one in key order, so a
 * claim finds a row it may reuse without a second index. One claim writes one row (#5385): it
 * rewrites the oldest row once that row's window has passed, and inserts only when every row is
 * still live. Before, a claim wrote about 3.3 rows: the row, its `until_s` index entry, a purge, and
 * a count row.
 *
 * The table never shrinks below the most rows that were ever live at once, which the cap bounds.
 * Expired rows are dead: a claim after its `until` is refused before the table is read, and a row is
 * reused only once its `until` is past.
 */
export const WIRE_NONCE_LEDGER = '_substrat_wire_nonce_ledger';

/**
 * The name is written out, never interpolated: the control plane finds the store in a bundle by this
 * statement's text (`wireNonceStoreOf` in control-plane-api), and a bundler keeps a template's
 * placeholder, not the value it would become.
 */
export const WIRE_NONCE_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_wire_nonce_ledger (
    -- Integer Unix seconds, not ISO text: the envelope's own unit, compared numerically.
    until_s INTEGER NOT NULL,
    -- The envelope's nonce: 16 random bytes in canonical base64url, 22 characters.
    nonce TEXT NOT NULL,
    PRIMARY KEY (until_s, nonce)
  ) WITHOUT ROWID;
`;

/**
 * The tables of the store before the ledger: the nonces keyed by the nonce alone, with an index on
 * `until_s`, and a one-row count. A store that still has them has its live rows carried into the
 * ledger by `carryWireNoncesIn`; nothing in this version reads or writes them after that. They are
 * left in place, so a version from before the ledger still finds its tables as it left them; dropping
 * them is a later change of its own.
 */
export const WIRE_NONCE_LEGACY_TABLE_NAMES = ['_substrat_wire_nonces', '_substrat_wire_nonce_count'] as const;

/**
 * Every table the store has had: store-local, so no dump carries them and no load takes them from
 * one. The legacy names stay, so a dump taken before the carry, or one written by hand, is still
 * refused them.
 */
export const WIRE_NONCE_TABLE_NAMES = [WIRE_NONCE_LEDGER, ...WIRE_NONCE_LEGACY_TABLE_NAMES] as const;

const NONCE_TABLES: ReadonlySet<string> = new Set<string>(WIRE_NONCE_TABLE_NAMES);

/** Whether a table is one of the nonce store's, which a dump leaves out. Case-insensitive, as SQLite names are. */
export const isWireNonceTable = (name: string): boolean => NONCE_TABLES.has(name.toLowerCase());

/**
 * The most rows one scope's store holds. Past it a claim that would add a row is refused, which the
 * entry answers as the store's failure (fail closed, and counted), never as acceptance.
 *
 * Sized from what one scope can be asked, not from a guess:
 * - **How long a row lives.** A nonce is kept until `exp + 30` and can be claimed no earlier than
 *   `iat - 30`, and an envelope lives at most 120 s, so a row lives at most 120 + 30 + 30 = 180 s.
 * - **The platform's peak.** Every signed call the control plane makes into a scope names it and
 *   spends a nonce here, the busy paths that move many calls included (a restore's pages, the drain,
 *   an event import), since #4476. Those loops await each call before the next, and a sequential
 *   loop at a 10 ms round trip makes at most 100 calls a second: 100 × 180 = 18 000 rows. Ten times
 *   that is 180 000, and the next bullet bounds any loop that is not sequential.
 * - **The object's own ceiling.** A claim is itself one request to the scope's object, which serves
 *   about 1 000 requests a second (`docs/master-plan.md`): 1 000 × 180 = 180 000 rows. No scope can
 *   reach the cap without first exceeding what its object can serve.
 *
 * A row is only added when none has expired, so every row is live when the cap is reached. At about
 * 50 bytes a row, a full store is about 9 MB of a scope's 10 GB.
 */
export const WIRE_NONCE_CAP = 180_000;

/**
 * @deprecated No claim purges any more: a claim reuses the oldest expired row instead (#5385).
 * Kept so an importer of the old name still compiles.
 */
export const WIRE_NONCE_PURGE_BATCH = 64;

/**
 * The statements a claim writes with, whitespace aside: the only writes `isWireNonceWrite` admits. The
 * table is named in each, never interpolated, so `lint:attachment-writers` can read what each writes.
 */
const HELD_SQL = `SELECT 1 FROM _substrat_wire_nonce_ledger WHERE until_s = ? AND nonce = ?`;
const OLDEST_SQL = `SELECT until_s, nonce FROM _substrat_wire_nonce_ledger ORDER BY until_s, nonce LIMIT 1`;
const REUSE_SQL = `UPDATE OR IGNORE _substrat_wire_nonce_ledger SET until_s = ?, nonce = ? WHERE until_s = ? AND nonce = ? RETURNING nonce`;
const INSERT_SQL = `INSERT INTO _substrat_wire_nonce_ledger (until_s, nonce) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING nonce`;
const COUNT_SQL = `SELECT COUNT(*) AS n FROM _substrat_wire_nonce_ledger`;
const WRITES: ReadonlySet<string> = new Set([REUSE_SQL, INSERT_SQL]);

/**
 * Whether a statement is one of the claim's own writes, whitespace aside. The scope DO lets these,
 * and only these, through the bookkeeping path that advances no write revision: a nonce describes
 * a call this store accepted, not the scope's data, and a carried copy is another deployment, whose
 * audience check refuses an envelope meant for this one anyway.
 */
export const isWireNonceWrite = (sql: string): boolean => WRITES.has(sql.trim().replace(/\s+/g, ' '));

/** 16 bytes in canonical base64url: 22 characters, the last one's unused trailing bits zero. */
const NONCE = /^[A-Za-z0-9_-]{21}[AQgw]$/;

/** What a claim answers: the nonce was unspent (`true`), spent or too late (`false`), or the store is at its cap. */
export type WireNonceClaim = true | false | 'full';

/**
 * What the one object that owns a store remembers about it between claims, so a claim pays no scan.
 * Kept in memory and lost with the object, which then counts again once.
 *
 * - `rows` is never below the rows the ledger holds: only a claim adds one, and it raises `rows` as it
 *   does, even when its transaction then rolls back. A claim recounts before it answers `'full'`, so a
 *   `rows` that is too high costs a count and never refuses wrongly; one too low would lift the cap,
 *   so hand a memo only to the single writer of a store (a Durable Object), never to a store several
 *   processes open.
 * - `carried` is set once `carryWireNoncesIn` has run, so an owner that carries before each claim
 *   does it once per start.
 */
export interface WireNonceMemo {
  rows?: number;
  carried?: boolean;
}

/**
 * Claim `nonce` until `until` (Unix seconds) in one scope's store, at `nowSeconds` by the store's
 * own clock. Run it inside one transaction. It answers `false` for a claim after `until` (the nonce
 * may already be forgotten) or a nonce already held, at the cap too; otherwise it records the nonce
 * and answers `true`, rewriting the oldest row if that row's `until` is past, or adding a row, or
 * `'full'` when the store already holds `cap` rows, every one of them live. A claim the store's own
 * clock places after `until` answers `false` like a replay; the verifier counts it as one, which only
 * its last second can see.
 *
 * A row is reused only when its `until` is before `nowSeconds`: a row whose `until` is this second
 * is still live, since a claim at `until` is in time and its replay at `until` must be refused.
 *
 * A nonce that is not 22 characters of base64url, or an `until` or a clock that is not a
 * non-negative safe integer, is the caller's fault and throws before anything is written.
 */
export function claimWireNonceIn(
  sql: SwitchSql,
  nonce: string,
  until: number,
  nowSeconds: number,
  cap: number = WIRE_NONCE_CAP,
  memo?: WireNonceMemo,
): WireNonceClaim {
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) throw new TypeError('a wire nonce is 22 characters of canonical base64url');
  for (const [name, value] of [['until', until], ['nowSeconds', nowSeconds]] as const) {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${name} is a non-negative whole number of seconds`);
  }
  if (nowSeconds > until) return false;
  // The nonce already held is a replay. Asked first, and asked again by the write itself: the key
  // `(until_s, nonce)` is unique, so a write of a held nonce changes nothing and answers no row, which
  // is the same refusal. Neither path swallows a conflict as acceptance.
  if (sql.all(HELD_SQL, until, nonce).length > 0) return false;
  const oldest = sql.all(OLDEST_SQL)[0];
  if (oldest !== undefined && Number(oldest.until_s) < nowSeconds) {
    const was = [Number(oldest.until_s), String(oldest.nonce)] as const;
    if (sql.all(REUSE_SQL, until, nonce, ...was).length === 1) return true;
    // No row rewritten. If the old row is still there, the new key was taken: the nonce is held, and
    // that is a replay. If it is gone, another writer of the same file took it, which fails the claim.
    if (sql.all(HELD_SQL, ...was).length > 0) return false;
    throw new Error('the wire nonce store lost the row it was reusing');
  }
  const count = () => Number(sql.all(COUNT_SQL)[0]?.n ?? 0);
  let rows = memo?.rows ?? count();
  // A remembered count is never below the truth, so only at the cap is it worth asking again.
  if (rows >= cap && memo?.rows !== undefined) rows = count();
  if (memo) memo.rows = rows;
  if (rows >= cap) return 'full';
  // Raised before the write and never lowered after it: a claim that fails, or whose transaction
  // rolls back, leaves the count high, which costs one recount at the cap and never lifts it.
  if (memo) memo.rows = rows + 1;
  return sql.all(INSERT_SQL, until, nonce).length === 1;
}

/**
 * Carry a store from before the ledger into it: every legacy row still live at `nowSeconds` goes into
 * the ledger. Run it in one transaction after `WIRE_NONCE_DDL` and before the first claim, so a nonce
 * spent before it is held by the ledger from the first claim on. A row whose `until` is already past is
 * not carried: a claim of it is refused for being late before any table is read.
 *
 * The legacy tables are left as they are, and the carry runs again at every start, with no record of
 * having run. That is deliberate. Again it copies only what the ledger does not hold, and once the
 * legacy rows have expired it copies nothing and writes nothing (a read of the live range on their
 * `until_s` index). A record would make a start after a version from before the ledger had run again
 * skip the nonces that version spent; running again carries them.
 *
 * Answers how many rows it carried, or `null` when there is no legacy table. Sets `memo.carried`, so an
 * owner that runs it before each claim does it once per start, and forgets `memo.rows` when it carried
 * any, since rows came in that no claim counted.
 */
export function carryWireNoncesIn(sql: SwitchSql, nowSeconds: number, memo?: WireNonceMemo): number | null {
  if (memo?.carried) return null;
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0) throw new TypeError('nowSeconds is a non-negative whole number of seconds');
  const [legacy] = WIRE_NONCE_LEGACY_TABLE_NAMES;
  // By name, as the adapters' `tableExists` asks: `sqlite_master` has no index, so a search of it reads
  // every object in the schema, and this runs at every start. The name is a fixed lowercase one, so the
  // pragma (which ignores letter case) and `name = ?` agree. `pragma_table_info` answers on a Durable
  // Object's storage and on better-sqlite3 alike.
  const present = sql.all(`SELECT 1 FROM pragma_table_info(?, 'main') LIMIT 1`, legacy).length > 0;
  const carried = present
    ? sql.all(
        `INSERT INTO _substrat_wire_nonce_ledger (until_s, nonce) SELECT until_s, nonce FROM _substrat_wire_nonces WHERE until_s >= ? ON CONFLICT DO NOTHING RETURNING nonce`,
        nowSeconds,
      ).length
    : 0;
  if (memo) {
    memo.carried = true;
    if (carried > 0) delete memo.rows;
  }
  return present ? carried : null;
}

/**
 * A claim by an owner that builds its store lazily and carries it on its first claim (the supervisor's
 * own store, an app's issuer object): `WIRE_NONCE_DDL` is the caller's to run inside `transaction`
 * first, then the carry and the claim run in that same transaction. A claim that throws leaves the memo
 * empty, since the carry rolled back with it and the next claim must try it again.
 */
export function claimCarryingWireNonceIn(
  sql: SwitchSql,
  transaction: <T>(fn: () => T) => T,
  build: () => void,
  nonce: string,
  until: number,
  nowSeconds: number,
  memo: WireNonceMemo,
): WireNonceClaim {
  try {
    return transaction(() => {
      build();
      carryWireNoncesIn(sql, nowSeconds, memo);
      return claimWireNonceIn(sql, nonce, until, nowSeconds, WIRE_NONCE_CAP, memo);
    });
  } catch (err) {
    delete memo.rows;
    delete memo.carried;
    throw err;
  }
}

/** What a claim at the cap throws, after its purge committed: the entry answers it as the store's failure. */
export const WIRE_NONCE_FULL = 'the wire nonce store holds as many live nonces as it may; a claim is refused until some expire';
