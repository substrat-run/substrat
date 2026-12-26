/**
 * The objects' half of the directory's dual-write (K-68 step 3b, `directory-mirror.ts`): apply a
 * batch of changes the directory sent, each at most once and never backwards.
 *
 * - `directory_mirror_rows` holds, per (table, key), the version last applied and whether it was a
 *   delete. A change at that version or an older one is `stale` and skipped. A delete keeps its row
 *   as a TOMBSTONE, so an older copy of the row (a send still in flight, or 3c's backfill page read
 *   before the delete) cannot bring it back. Such a copy is seconds old, because every flush batch
 *   and backfill page takes its version when it reads, and a parked older change of the key is
 *   dropped when the delete applies. So a tombstone is kept `MIRROR_TOMBSTONE_MS` (a day) and then
 *   pruned, a bounded number per batch: without that, K-70's window prune of a log would leave a
 *   tombstone per pruned row, and the object would grow with tenants times time after all.
 * - `directory_mirror_parked` holds a change the object's own schema refused, almost always a
 *   foreign key whose parent row the object does not hold yet: a write to a tenant that existed
 *   before the switch was turned on, whose `tenants` row only 3c's backfill brings. A parked change
 *   is tried again after any later batch that applied something (the parent may have arrived), and
 *   is dropped once a newer change of its key applies. It is never lost and never silent: 3d's
 *   comparison lists it, and `mirrorStatus` counts it.
 *
 * Each change is its own transaction, so one refused change never rolls back another, and a batch
 * cut short by an eviction is resent whole and skips what it had already applied.
 */
import type { MirrorApplyResult, MirrorBatch, MirrorChange, MirrorRange, MirrorValue } from './directory-mirror.js';
import {
  MIRROR_OBJECT_OWN_ROWS,
  mirrorCursorOf,
  mirrorKeyColumns,
  mirrorKeySql,
  mirrorKeyTermSql,
  mirrorKeyWhereSql,
  rekeyedMirrorChange,
} from './directory-mirror.js';
import type { SwitchSql } from '@substrat-run/kernel';
import { CLAIMING_TABLES, mirrorClaimWork, recordMirrorClaims } from './directory-mirror-claims.js';

export const MIRROR_TARGET_DDL = [
  `CREATE TABLE IF NOT EXISTS directory_mirror_rows (
     tbl      TEXT NOT NULL,
     row_key  TEXT NOT NULL,
     version  INTEGER NOT NULL,
     deleted  INTEGER NOT NULL,
     at       TEXT NOT NULL,
     PRIMARY KEY (tbl, row_key)
   ) WITHOUT ROWID`,
  // Tombstones only, so a live row's write pays no index row; the prune reads it, never the table.
  `CREATE INDEX IF NOT EXISTS directory_mirror_rows_tombstones ON directory_mirror_rows (at) WHERE deleted = 1`,
  `CREATE TABLE IF NOT EXISTS directory_mirror_parked (
     tbl       TEXT NOT NULL,
     row_key   TEXT NOT NULL,
     version   INTEGER NOT NULL,
     change    TEXT NOT NULL,
     error     TEXT NOT NULL,
     parked_at TEXT NOT NULL,
     PRIMARY KEY (tbl, row_key)
   ) WITHOUT ROWID`,
  // The retry after every batch that applied reads the oldest parked changes. Without this it read and
  // sorted the whole table on every call, so its cost grew with the queue rather than with `MIRROR_PARKED_RETRY`.
  `CREATE INDEX IF NOT EXISTS directory_mirror_parked_oldest ON directory_mirror_parked (version, tbl, row_key)`,
  // The copies a 3c page's ranges removed, per table, counted in the transaction of each removal: the number
  // staff read, never a sum of the answers the directory received (a lost answer, or a page sent again, would
  // miscount it). Bookkeeping: no export carries it and no restore loads or clears it.
  `CREATE TABLE IF NOT EXISTS directory_mirror_removed (
     tbl     TEXT PRIMARY KEY,
     removed INTEGER NOT NULL
   ) WITHOUT ROWID`,
];

/** How long a tombstone is kept, and how many one batch prunes. */
export const MIRROR_TOMBSTONE_MS = 24 * 60 * 60 * 1000;
export const MIRROR_TOMBSTONE_PRUNE = 100;

/**
 * Keys one 3c page removes for its `ranges` at most. A page with more to remove stops there and says so
 * (`rangesCut`), and the directory sends the page again before its cursor moves, so the work per page stays
 * bounded however many keys a long stop left behind, and each resend has removed something. The object reads
 * a range in chunks of `MIRROR_REMOVE_READ_CHUNK`, so the rows it reads are the keys the page holds there,
 * plus at most this many removed.
 */
export const MIRROR_REMOVE_MAX = 100;
export const MIRROR_REMOVE_READ_CHUNK = 200;

/** Parked changes one batch tries again, oldest version first. */
export const MIRROR_PARKED_RETRY = 50;

/** DO SQLite's bound-parameter limit per statement. */
const MAX_PARAMS = 100;

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;

export interface MirrorTarget {
  sql: SqlStorage;
  transaction: <T>(fn: () => T) => T;
  /** The tables placed in this object; a change for any other is refused (parked). */
  tables: ReadonlySet<string>;
  now: () => number;
  /** A tenant object: the registry's claims its rows make are recorded here (`directory-mirror-claims.ts`). */
  claims?: { kernelSql: SwitchSql; owner: string };
  /**
   * K-68 step 3e: the tables this object can write FIRST while its tenant is cut over
   * (`directory-cutover.ts`). A batch flagged `first` was read while the directory was only the
   * fallback of the tables it names (`firstTables`; role definitions alone when it names none, as a
   * directory from before the second family sends it), so its changes to those of them this object
   * knows are dropped (counted `stale`) rather than applied. Its changes to any other table apply.
   */
  firstTables?: ReadonlySet<string>;
  /** A tenant object: a 3c page's `ranges` remove the keys the directory no longer holds. Anywhere else they are ignored. */
  removesOutsideRanges?: boolean;
}

export interface MirrorTargetStatus {
  rows: number;
  tombstones: number;
  parked: number;
  version: number | null;
  /** The oldest parked changes, for 3d's report and staff. */
  parkedSample: { table: string; key: string; version: number; error: string }[];
  /** The copies 3c's ranges removed here, per table, since the object began counting (`directory_mirror_removed`). */
  removed: Record<string, number>;
}

type Outcome = { kind: 'applied' | 'stale'; rowsWritten: number } | { kind: 'parked'; rowsWritten: number; error: string };

const keyCache = new WeakMap<SqlStorage, Map<string, string[]>>();
function keysOf(sql: SqlStorage, table: string): string[] {
  let byTable = keyCache.get(sql);
  if (!byTable) keyCache.set(sql, (byTable = new Map()));
  let keys = byTable.get(table);
  if (!keys) byTable.set(table, (keys = mirrorKeyColumns(sql, table)));
  return keys;
}

function keyWhere(sql: SqlStorage, change: MirrorChange): { where: string; keyValues: MirrorValue[]; keys: string[] } {
  const keys = keysOf(sql, change.table);
  const keyValues = JSON.parse(change.key) as MirrorValue[];
  if (keyValues.length !== keys.length) throw new Error(`a key of ${keys.length} column(s) expected, got ${change.key}`);
  return { keys, keyValues, where: mirrorKeyWhereSql(keys, null) };
}

/** The object's row for a change's key, before the change. */
function readRow(sql: SqlStorage, change: MirrorChange): Record<string, MirrorValue> | null {
  const { where, keyValues } = keyWhere(sql, change);
  return (sql.exec(`SELECT * FROM ${quoteIdent(change.table)} WHERE ${where}`, ...keyValues).toArray()[0] as Record<string, MirrorValue> | undefined) ?? null;
}

/** Write one change (row or delete) into its table. Throws what the schema refuses. Also 3e's fallback apply. */
export function writeMirrorChange(sql: SqlStorage, change: MirrorChange): number {
  const { where, keyValues, keys } = keyWhere(sql, change);
  const table = quoteIdent(change.table);
  if (change.row === null) return sql.exec(`DELETE FROM ${table} WHERE ${where}`, ...keyValues).rowsWritten;
  const columns = Object.keys(change.row);
  if (columns.length + keyValues.length > MAX_PARAMS) {
    throw new Error(`${change.table} has ${columns.length} columns, over the ${MAX_PARAMS} parameters one statement may bind`);
  }
  const values = columns.map((c) => change.row![c]!);
  const exists = sql.exec(`SELECT 1 FROM ${table} WHERE ${where}`, ...keyValues).toArray().length > 0;
  if (exists) {
    // Never the key's own columns: the WHERE already holds them equal. Assigning a column a foreign key
    // points at makes SQLite check every child row of the old value, and with no index on the child's
    // column that reads the child table whole: the registry's `tenants` (children by `provisioned_by_tenant`)
    // was read whole for every tenant change it applied, about 0.43 million rows a batch in production.
    const keySet = new Set(keys);
    const set = columns.filter((c) => c !== 'rowid' && !keySet.has(c));
    if (set.length === 0) return 0;
    return sql.exec(`UPDATE ${table} SET ${set.map((c) => `${quoteIdent(c)} = ?`).join(', ')} WHERE ${where}`, ...set.map((c) => change.row![c]!), ...keyValues).rowsWritten;
  }
  return sql.exec(`INSERT INTO ${table} (${columns.map((c) => (c === 'rowid' ? 'rowid' : quoteIdent(c))).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, ...values).rowsWritten;
}

function heldVersion(sql: SqlStorage, change: MirrorChange): number | null {
  const held = sql.exec('SELECT version FROM directory_mirror_rows WHERE tbl = ? AND row_key = ?', change.table, change.key).toArray()[0] as { version: number } | undefined;
  return held ? Number(held.version) : null;
}

/**
 * One change, at `version`, in its own transaction; refused writes are parked in another. A `removal` (a copy
 * 3c's ranges found the directory no longer holds) that applies is counted in the same transaction.
 */
function applyOne(target: MirrorTarget, sent: MirrorChange, version: number, removal = false): Outcome {
  const { sql } = target;
  // A change keyed before its table took a declared key (a directory on the previous build, or one parked
  // then): keyed as the table is now, or, for a delete, nothing left to apply.
  const change = rekeyedMirrorChange(sent);
  // Parked under the key it was sent with, at this version or an older one, it is settled here, whatever
  // the re-keyed change does. A newer one parked under that key stays, to be tried again after this.
  const unparked = change === sent ? 0 : target.transaction(() => sql.exec('DELETE FROM directory_mirror_parked WHERE tbl = ? AND row_key = ? AND version <= ?', sent.table, sent.key, version).rowsWritten);
  if (change === null) return { kind: 'stale', rowsWritten: unparked };
  try {
    return target.transaction((): Outcome => {
      const held = heldVersion(sql, change);
      if (held !== null && held >= version) {
        // A parked change a newer one has overtaken is settled too.
        const dropped = sql.exec('DELETE FROM directory_mirror_parked WHERE tbl = ? AND row_key = ? AND version <= ?', change.table, change.key, held).rowsWritten;
        return { kind: 'stale', rowsWritten: dropped };
      }
      if (!target.tables.has(change.table)) throw new Error(`${change.table} is not placed in this object`);
      const claims = target.claims && CLAIMING_TABLES.has(change.table) ? target.claims : null;
      const before = claims ? readRow(sql, change) : null;
      let rowsWritten = writeMirrorChange(sql, change);
      // In the same transaction as the row: the crossing's intent, or the release (rfc §7.3).
      if (claims) recordMirrorClaims({ sql, kernelSql: claims.kernelSql, owner: claims.owner, nowMs: target.now() }, change, before, version);
      rowsWritten += sql.exec(
        `INSERT INTO directory_mirror_rows (tbl, row_key, version, deleted, at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (tbl, row_key) DO UPDATE SET version = excluded.version, deleted = excluded.deleted, at = excluded.at`,
        change.table, change.key, version, change.row === null ? 1 : 0, new Date(target.now()).toISOString(),
      ).rowsWritten;
      rowsWritten += sql.exec('DELETE FROM directory_mirror_parked WHERE tbl = ? AND row_key = ? AND version <= ?', change.table, change.key, version).rowsWritten;
      if (removal) {
        rowsWritten += sql.exec(
          `INSERT INTO directory_mirror_removed (tbl, removed) VALUES (?, 1) ON CONFLICT (tbl) DO UPDATE SET removed = removed + 1`, change.table,
        ).rowsWritten;
      }
      return { kind: 'applied', rowsWritten };
    });
  } catch (err) {
    const error = String((err as Error)?.message ?? err).slice(0, 500);
    const rowsWritten = target.transaction(() =>
      sql.exec(
        `INSERT INTO directory_mirror_parked (tbl, row_key, version, change, error, parked_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (tbl, row_key) DO UPDATE SET version = excluded.version, change = excluded.change, error = excluded.error, parked_at = excluded.parked_at
           WHERE excluded.version >= directory_mirror_parked.version AND NOT (?)`,
        // A removal (3c's ranges) is marked as one, so its retry obeys the switch of the batch that retries it.
        change.table, change.key, version, JSON.stringify(removal ? { ...change, removal: true } : change), error, new Date(target.now()).toISOString(),
        // A removal never replaces a change already parked for its key: that one came from the dual-write, which
        // the switch does not govern, and dropping the removal with the switch off must not drop it too.
        removal ? 1 : 0,
      ).rowsWritten,
    );
    return { kind: 'parked', rowsWritten, error };
  }
}

/**
 * Remove a page of the tombstones older than `MIRROR_TOMBSTONE_MS`: the page read off its partial index,
 * then one delete per key. Never as one `DELETE … WHERE (tbl, row_key) IN (SELECT …)`: the SQLite Cloudflare
 * runs plans that as a SCAN of the whole table with the page as a filter, so every apply read every version
 * row the object holds, with nothing to prune (13 359 rows read in a table of 13 358). The workerd the
 * suites run plans the same statement as a key search, so no local measurement shows it.
 */
function pruneMirrorTombstones(target: MirrorTarget): number {
  const before = new Date(target.now() - MIRROR_TOMBSTONE_MS).toISOString();
  return target.transaction(() => {
    const page = target.sql
      .exec('SELECT tbl, row_key FROM directory_mirror_rows WHERE deleted = 1 AND at < ? ORDER BY at LIMIT ?', before, MIRROR_TOMBSTONE_PRUNE)
      .toArray() as { tbl: string; row_key: string }[];
    let rowsWritten = 0;
    for (const row of page) rowsWritten += target.sql.exec('DELETE FROM directory_mirror_rows WHERE tbl = ? AND row_key = ?', row.tbl, row.row_key).rowsWritten;
    return rowsWritten;
  });
}

/**
 * A 3c page's `ranges`: in each, the directory held no key of this owner's but the page's own when the page
 * took its version. A key this object holds there that the page lacks is one the directory no longer has, a
 * delete no change will ever carry (the dual-write was stopped, or off, when it happened). It is removed as a
 * delete at the page's version, through `applyOne`, so it leaves a tombstone and settles a parked change of
 * the key like any delete. Never removed:
 * - a key held at the page's version or a newer one: the flush sent it after the page was read (`applyOne`
 *   finds the delete stale);
 * - a table this object writes first while its tenant is cut over (`first`), or one not placed here;
 * - a row the object writes itself (`MIRROR_OBJECT_OWN_ROWS`);
 * - anything in a range whose lower cursor no longer fits the table's key (the read would not be the page's).
 */
function removeOutsideRanges(target: MirrorTarget, batch: MirrorBatch, out: MirrorApplyResult): void {
  const { sql } = target;
  const firstDropped = batch.first ? new Set(batch.firstTables ?? LEGACY_FIRST_TABLES) : null;
  const sent = new Set(batch.changes.map((c) => `${c.table}\u0000${c.key}`));
  let removed = 0;
  for (const range of batch.ranges ?? []) {
    if (!target.tables.has(range.table)) continue;
    if (firstDropped?.has(range.table) && target.firstTables?.has(range.table)) continue;
    const keys = keysOf(sql, range.table);
    const after = mirrorCursorOf(range.after, keys);
    if (range.after !== null && after === null) continue;
    const upTo = range.upTo === null ? null : (JSON.parse(range.upTo) as MirrorValue[]);
    if (upTo !== null && (!Array.isArray(upTo) || upTo.length !== keys.length)) continue;
    let cursor = after;
    for (;;) {
      const chunk = keysIn(sql, range.table, keys, cursor, upTo);
      for (const key of chunk) {
        if (sent.has(`${range.table}\u0000${key}`)) continue;
        if (removed >= MIRROR_REMOVE_MAX) {
          out.rangesCut = true;
          break;
        }
        // `applyOne` judges the key in its own transaction: held at the page's version or a newer one, it is stale.
        const r = applyOne(target, { table: range.table, key, row: null }, batch.version, true);
        out.rowsWritten += r.rowsWritten;
        if (r.kind === 'applied') removed += 1;
        else if (r.kind === 'parked') out.parked += 1;
      }
      if (out.rangesCut || chunk.length < MIRROR_REMOVE_READ_CHUNK) break;
      cursor = JSON.parse(chunk[chunk.length - 1]!) as MirrorValue[];
    }
    if (out.rangesCut) break;
  }
  if (removed > 0) out.removed = removed;
}

/** This object's keys of one table after `after` and up to `upTo`, in key order, one chunk of them. */
function keysIn(sql: SqlStorage, table: string, keys: string[], after: MirrorValue[] | null, upTo: MirrorValue[] | null): string[] {
  const keyExprs = keys.map((k) => mirrorKeyTermSql(k, 't'));
  const tuple = `(${keyExprs.join(', ')})`;
  const marks = `(${keyExprs.map(() => '?').join(', ')})`;
  const own = MIRROR_OBJECT_OWN_ROWS[table];
  const where = [after ? `${tuple} > ${marks}` : null, upTo ? `${tuple} <= ${marks}` : null, own ? `NOT (${own})` : null].filter((w) => w !== null);
  const rows = sql
    .exec(
      `SELECT ${mirrorKeySql(keys, 't')} AS k FROM ${quoteIdent(table)} t` +
        (where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '') +
        ` ORDER BY ${keyExprs.join(', ')} LIMIT ?`,
      ...(after ?? []), ...(upTo ?? []), MIRROR_REMOVE_READ_CHUNK,
    )
    .toArray() as { k: string }[];
  return rows.map((r) => String(r.k));
}

/** What a batch flagged `first` with no `firstTables` names: the first family, as step 3e shipped it. */
export const LEGACY_FIRST_TABLES: readonly string[] = ['_substrat_roles'];

/** Apply a batch in order, then retry parked changes if anything applied. */
export function applyMirrorBatch(target: MirrorTarget, batch: MirrorBatch): MirrorApplyResult {
  if (!Number.isSafeInteger(batch.version) || batch.version < 1) throw new Error(`directory mirror: not a version: ${batch.version}`);
  const out: MirrorApplyResult = { applied: 0, stale: 0, parked: 0, healed: 0, rowsWritten: 0 };
  const parkedNow = new Set<string>();
  const dropped = batch.first ? new Set(batch.firstTables ?? LEGACY_FIRST_TABLES) : null;
  for (const change of batch.changes) {
    if (dropped?.has(change.table) && target.firstTables?.has(change.table)) {
      out.stale += 1;
      continue;
    }
    const r = applyOne(target, change, batch.version);
    out.rowsWritten += r.rowsWritten;
    out[r.kind] += 1;
    if (r.kind === 'parked') parkedNow.add(`${change.table}\u0000${change.key}`);
  }
  // Only a batch that says the switch is on removes: ranges without it remove nothing.
  if (batch.ranges && batch.removes && target.removesOutsideRanges) removeOutsideRanges(target, batch, out);
  if (out.applied > 0 || out.removed) {
    out.rowsWritten += pruneMirrorTombstones(target);
    const parked = target.sql
      .exec('SELECT tbl, row_key, version, change FROM directory_mirror_parked ORDER BY version, tbl, row_key LIMIT ?', MIRROR_PARKED_RETRY)
      .toArray() as { tbl: string; row_key: string; version: number; change: string }[];
    for (const p of parked) {
      if (parkedNow.has(`${p.tbl}\u0000${p.row_key}`)) continue;
      const { removal, ...change } = JSON.parse(p.change) as MirrorChange & { removal?: true };
      if (removal && !batch.removes) {
        // The switch is off as this batch knows it: the removal is dropped, never applied, and the copy stays,
        // where 3d's comparison reports it as extra (a parked key would read as in flight instead).
        out.rowsWritten += target.transaction(() =>
          target.sql.exec('DELETE FROM directory_mirror_parked WHERE tbl = ? AND row_key = ? AND version = ?', p.tbl, p.row_key, p.version).rowsWritten,
        );
        out.droppedRemovals = (out.droppedRemovals ?? 0) + 1;
        continue;
      }
      const r = applyOne(target, change, Number(p.version), removal === true);
      out.rowsWritten += r.rowsWritten;
      if (r.kind === 'applied') out.healed += 1;
    }
  }
  if (target.claims) out.claims = mirrorClaimWork(target.sql, target.claims.kernelSql, target.claims.owner);
  return out;
}

/**
 * K-68 step 3e: a key the object wrote first, stamped with the directory version taken for that write,
 * in the write's transaction. A copy the directory read before it (a 3c page, a batch from before the
 * flip) is then stale for that key; a version only goes up.
 */
export function stampFirstWrite(sql: SqlStorage, change: MirrorChange, version: number, nowIso: string): number {
  return sql.exec(
    `INSERT INTO directory_mirror_rows (tbl, row_key, version, deleted, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (tbl, row_key) DO UPDATE SET version = MAX(version, excluded.version), deleted = excluded.deleted, at = excluded.at`,
    change.table, change.key, version, change.row === null ? 1 : 0, nowIso,
  ).rowsWritten;
}

export function mirrorTargetStatus(sql: SqlStorage): MirrorTargetStatus {
  const rows = sql.exec('SELECT COUNT(*) AS n, COALESCE(SUM(deleted), 0) AS d, MAX(version) AS v FROM directory_mirror_rows').one() as { n: number; d: number; v: number | null };
  const parked = Number((sql.exec('SELECT COUNT(*) AS n FROM directory_mirror_parked').one() as { n: number }).n);
  const sample = sql
    .exec('SELECT tbl, row_key, version, error FROM directory_mirror_parked ORDER BY version LIMIT 20')
    .toArray() as { tbl: string; row_key: string; version: number; error: string }[];
  const removed = sql.exec('SELECT tbl, removed FROM directory_mirror_removed ORDER BY tbl').toArray() as { tbl: string; removed: number }[];
  return {
    removed: Object.fromEntries(removed.map((r) => [r.tbl, Number(r.removed)])),
    rows: Number(rows.n) - Number(rows.d),
    tombstones: Number(rows.d),
    parked,
    version: rows.v === null ? null : Number(rows.v),
    parkedSample: sample.map((p) => ({ table: p.tbl, key: p.row_key, version: Number(p.version), error: p.error })),
  };
}
