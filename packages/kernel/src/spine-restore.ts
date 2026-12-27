import { SPINE_PREFIX, namesSpineTable, substratError } from '@substrat-run/contracts';
import { MIGRATION_DIGEST_LEGACY } from './migration-digest.js';
import { SCHEDULE_STATE_KIND_OF_OP } from './schedule-state.js';
import { isSearchIndexTable } from './search-index.js';
import { SWITCH_KINDS, dumpCarriesSwitches, switchesBackfillSqlOf } from './system-switch-record.js';
import { dumpCarriesMembershipFences, membershipFencesBackfillSql } from './membership-fence.js';
import { WIRE_DOWN_CHANNEL_CATCH_UP_SQL } from './deployment-wire-auth.js';
import { ALL_ADMIN_RECORD_CATCH_UPS } from './admin-record-catch-ups.js';
import { mapLegacyStoreDriverDump } from './store-driver-releases.js';
import {
  VERTICAL_OWNERS_BACKFILL,
  assertOneOpenVerticalOwnerPeriod,
  verticalOwnerNow,
  verticalOwnersStrayCloseSql,
} from './vertical-owners.js';

/**
 * How a restore, fork or carry loads a dump's `_substrat_*` spine tables (#1883). One
 * definition for both adapters' loaders, so the DO and the pure host build the same tables
 * from the same dump.
 *
 * A dump used to be replayed table by table, `CREATE TABLE` from the dump and then its rows,
 * spine included; the kernel's `CREATE TABLE IF NOT EXISTS` afterwards filled only the gaps.
 * So a dump could decide the schema of the tables the permission checker reads. A dump that
 * declared `_substrat_tuples.object` as `COLLATE NOCASE` made every `=` the checker and the
 * spine SQL wrote on it ignore case: a grant on `aiTurn:x` answered for `aiturn:x`.
 *
 * Now the loader builds every spine table from its own kernel DDL, and the dump contributes
 * rows only, inserted by column name:
 * - a column the kernel's table does not have (a dump from a newer kernel) is added as a plain
 *   untyped column, unless it is named for SQLite's rowid (refused, since it would shadow it), with no type, collation, constraint or default, and keeps its values
 *   (`spineColumnAdditions`). It is not one the checker reads, and it carries nothing that
 *   could change how the columns the checker does read compare. When a later kernel adds the
 *   column for real, its additive ALTER meets it and tolerates it as a duplicate;
 * - a column the dump lacks takes the kernel's default (NULL for every additive column), so
 *   a dump taken before a column existed still restores. The one column that is not additive,
 *   `_substrat_schedule_state.kind` (#1288, part of the key), is derived from the row the way
 *   the #1288 rebuild derives it;
 * - a spine table the kernel does not build is refused (`assertSpineTablesBuilt`), every such
 *   table named at once.
 *
 * In a scope, tables outside the spine keep the dump's own DDL: a vertical's schema is the
 * dump's to say. A directory has no vertical tables, so there every table is built by the
 * host and loaded by these same rules, and a table it does not build is refused
 * (`assertDirectoryTablesBuilt`, #1912).
 */

/**
 * A kernel-owned table, which a restore builds from the kernel's DDL rather than the dump's.
 * The prefix is the spine guard's, compared the way SQLite compares table names, without case:
 * a dump's `_Substrat_tuples` IS the tuples table, and read as a vertical one its DDL would be
 * replayed and the kernel's `IF NOT EXISTS` would skip its own.
 */
export function isSpineTable(name: string): boolean {
  const lower = name.toLowerCase();
  // The search index is spine-prefixed too, but derived: a loader rebuilds it, never loads it.
  return lower.startsWith(SPINE_PREFIX) && !isSearchIndexTable(lower);
}

/**
 * Refuse a dump carrying `_substrat_*` tables this host's kernel does not build, naming every
 * one of them. Called before any spine row goes in, inside the load's transaction; `columnsOf`
 * is the same lookup `dumpRowsInsert` takes, `undefined` for a table the kernel did not build.
 *
 * The usual cause is a dump from the other kind of host: a Durable Object's scope builds spine
 * tables (`_substrat_roles`, `_substrat_tenant_tuples`, …) that a node scope keeps in its
 * directory instead. Loading one anyway would mean dropping its rows, which a restore does not
 * do silently.
 *
 * Every `_substrat*` name is judged, the search index's namespace included (`namesSpineTable`,
 * not `isSpineTable`): a scope restore has skipped its index tables before this, since it
 * rebuilds them. A directory restore judges every table instead (`assertDirectoryTablesBuilt`).
 */
export function assertSpineTablesBuilt(names: readonly string[], columnsOf: KernelColumnsOf): void {
  const missing = names.filter((n) => namesSpineTable(n) && columnsOf(n) === undefined);
  if (missing.length > 0) throw unbuiltSpineTables(missing);
}

/** A table's columns as the kernel built it here, or `undefined` when it built no such table. */
export type KernelColumnsOf = (name: string) => readonly string[] | undefined;

/**
 * Refuse a directory dump carrying any table the directory does not build, spine or not, naming
 * every one of them (#1912). A directory holds only the platform's own tables, so there is no
 * vertical table whose DDL the dump could have a say in: an extra table would keep the dump's
 * DDL, and with it whatever that declares, such as a `REFERENCES tenants` that fails the
 * delete of a referenced row. `loadDirectoryDump` calls it first, where `assertSpineTablesBuilt`
 * is in a scope restore, with the same `columnsOf`.
 */
function assertDirectoryTablesBuilt(names: readonly string[], columnsOf: KernelColumnsOf): void {
  const missing = names.filter((n) => columnsOf(n) === undefined);
  if (missing.length > 0) {
    throw substratError(
      'validation_failed',
      `restore refused: the dump carries table(s) this directory does not build: ${missing.join(', ')}. ` +
        'A directory holds only the platform\'s own tables, each built by this code, and a table it does not ' +
        'build would keep the dump\'s own schema. Nothing was changed.',
    );
  }
}

const unbuiltSpineTables = (names: readonly string[]) =>
  substratError(
    'validation_failed',
    `restore refused: the dump carries spine table(s) this host's kernel does not build: ${names.join(', ')}. ` +
      'It was exported by a different kind of host (a Durable Object scope holds spine tables a node scope ' +
      'keeps in its directory) or by a newer kernel, and its rows would have nowhere to go. Nothing was changed.',
  );

/**
 * Columns the kernel's table requires that a dump taken before them lacks, with the
 * expression that derives each from the dumped row. Every other spine column is additive
 * and defaults, so it needs no entry.
 */
const DERIVED_COLUMNS: Record<string, Record<string, string>> = {
  _substrat_schedule_state: { kind: SCHEDULE_STATE_KIND_OF_OP },
  // #2066: a journal dumped before digests were recorded. Its rows are legacy by construction,
  // since the exporting kernel had no digest to write; a dump that carries the column and a NULL
  // in it is refused by the journal's fence instead.
  _substrat_migrations: { sql_digest: `'${MIGRATION_DIGEST_LEGACY}'` },
};

/**
 * The `INSERT` that loads one dumped table's rows, one row of positional parameters per
 * execution, in the dump's column order: `spineRowsInsert` for a spine table, and the dump's
 * own columns for a vertical one. A directory builds every table, so it calls
 * `spineRowsInsert` directly. The names are quoted as given: the loader has already passed
 * the dump through `assertReplayableDump`.
 */
export function dumpRowsInsert(
  table: { name: string; columns: readonly string[] },
  columnsOf: KernelColumnsOf,
  /** `rowid`: each execution takes the row's rowid first, then its cells, and the row keeps that rowid. For a
   *  table with a rowid that no column's name takes: an INTEGER PRIMARY KEY column is the rowid, and wins. */
  opts: { rowid?: boolean } = {},
): string {
  const rowid = opts.rowid === true;
  return isSpineTable(table.name) ? spineRowsInsert(table, columnsOf(table.name), rowid) : plainInsert(table, rowid);
}

const plainInsert = (table: { name: string; columns: readonly string[] }, rowid = false): string =>
  `INSERT INTO "${table.name}" (${[...(rowid ? ['rowid'] : []), ...table.columns.map((c) => `"${c}"`)].join(', ')}) ` +
  `VALUES (${[...(rowid ? ['?'] : []), ...table.columns.map(() => '?')].join(', ')})`;

/** Column names as SQLite resolves them, without case. */
const lowered = (columns: readonly string[]) => new Set(columns.map((c) => c.toLowerCase()));

/**
 * The statements that add to a table the host built (a spine table, or any directory table,
 * #1912) each column the dump carries and the host's table does not, as a plain untyped column:
 * `ADD COLUMN "<name>"`, lowercased, and nothing after it, so it has no type, collation,
 * constraint or default. Run after `assertSpineTablesBuilt` / `assertDirectoryTablesBuilt` and
 * before the table's rows go in, inside the load's transaction. The names are the dump's, which
 * `assertReplayableDump` has already held to the identifier rule. Empty for a table the host
 * did not build, which those have refused.
 */
export function spineColumnAdditions(
  table: { name: string; columns: readonly string[] },
  kernelColumns: readonly string[] | undefined,
): string[] {
  if (kernelColumns === undefined) return [];
  const known = lowered(kernelColumns);
  const unknown = table.columns.filter((c) => !known.has(c.toLowerCase()));
  // A real column named for the rowid shadows SQLite's alias. On the outbox, `rowid` is the mark
  // the #1705 and #1746 since-queries read (`OUTBOX_MARK_SQL`), so a dump's value would silence
  // them from then on, and survive every later export. A directory table is held to the same
  // rule: whatever reads its rowid, now or later, reads the dump's value instead.
  const aliased = unknown.filter((c) => ROWID_ALIASES.has(c.toLowerCase()));
  if (aliased.length > 0) {
    throw substratError(
      'validation_failed',
      `restore refused: the dump's ${table.name} has column(s) named for SQLite's rowid: ${aliased.join(', ')}. ` +
        'A real column by that name would shadow the rowid the kernel reads. Nothing was changed.',
    );
  }
  // Lowercased, as every kernel column is spelled: a later kernel adding the column for real
  // then meets the name it expects, whatever case the dump used.
  return unknown.map((c) => `ALTER TABLE "${table.name}" ADD COLUMN "${c.toLowerCase()}"`);
}

/** The names SQLite resolves to a table's rowid, unless a real column takes one. */
const ROWID_ALIASES: ReadonlySet<string> = new Set(['rowid', 'oid', '_rowid_']);

/**
 * The `INSERT` that loads one dumped table's rows into the table the host built: a spine table,
 * or any directory table (#1912).
 *
 * `kernelColumns` is the built table's column list as the loader reads it back after
 * `spineColumnAdditions`, or `undefined` when the host built no such table. Either refusal
 * below is a backstop the loader's order makes unreachable, and throws `validation_failed`
 * inside the load's transaction, so the target keeps what it held.
 */
function spineRowsInsert(
  table: { name: string; columns: readonly string[] },
  kernelColumns: readonly string[] | undefined,
  rowid = false,
): string {
  // `assertSpineTablesBuilt` / `assertDirectoryTablesBuilt` has refused this already, naming every such table.
  if (kernelColumns === undefined) throw unbuiltSpineTables([table.name]);
  const known = lowered(kernelColumns);
  // `spineColumnAdditions` has added every such column already.
  const unknown = table.columns.filter((c) => !known.has(c.toLowerCase()));
  if (unknown.length > 0) {
    throw substratError(
      'validation_failed',
      `restore refused: the dump's ${table.name} has column(s) that were not added to this host's table: ` +
        `${unknown.join(', ')}. Nothing was changed.`,
    );
  }
  const dumped = lowered(table.columns);
  const derived = Object.entries(DERIVED_COLUMNS[table.name.toLowerCase()] ?? {}).filter(
    ([c]) => known.has(c) && !dumped.has(c),
  );
  if (derived.length === 0) return plainInsert(table, rowid);
  const quoted = table.columns.map((c) => `"${c}"`);
  // The derivation reads the dumped row by name, so the row is a one-row SELECT to read from. The rowid's
  // parameter comes first in the text, so it binds first.
  const row = table.columns.map((c, i) => `? AS ${quoted[i]}`).join(', ');
  return (
    `INSERT INTO "${table.name}" (${[...(rowid ? ['rowid'] : []), ...quoted, ...derived.map(([c]) => `"${c}"`)].join(', ')}) ` +
    `SELECT ${[...(rowid ? ['?'] : []), ...quoted, ...derived.map(([, expr]) => expr)].join(', ')} FROM (SELECT ${row})`
  );
}

/**
 * The naming columns a scope row from before the directory left NULL, filled with the defaults
 * `resolveScopeRecord` applies: a ULID lowercases into a valid slug, so the placeholder is unique
 * by construction. Run by both adapters' schema pass on every start, and by a directory restore
 * after its rows are in, inside its transaction (#1912). One statement per entry, since a
 * Durable Object's `exec` and better-sqlite3's `prepare` each take one.
 */
export const LEGACY_SCOPE_ROWS_BACKFILL: readonly string[] = [
  'UPDATE scopes SET slug = lower(scope_id) WHERE slug IS NULL',
  "UPDATE scopes SET kind = 'scope' WHERE kind IS NULL",
  'UPDATE scopes SET name = slug WHERE name IS NULL',
];

/** Refuse a table whose built columns plus the dump's unknown ones would pass `max`. */
function assertWithinColumnCap(
  tables: readonly { name: string; columns: readonly string[] }[],
  columnsOf: KernelColumnsOf,
  max: number,
): void {
  for (const t of tables) {
    const built = columnsOf(t.name) ?? [];
    const known = lowered(built);
    const width = built.length + new Set(t.columns.map((c) => c.toLowerCase()).filter((c) => !known.has(c))).size;
    if (width > max) {
      throw substratError(
        'validation_failed',
        `restore refused: the dump's ${t.name} would hold ${width} columns once the ones this code does not ` +
          `know are added to its own, and a table here holds at most ${max}. Nothing was changed.`,
      );
    }
  }
}

/**
 * #4828 (1): the connection revocations a directory holds, read by a directory restore inside its
 * transaction BEFORE it drops anything. A revoke tombstones the connection's row (K-21) and keeps it
 * as evidence, and that row is the record a restore carries across the replace: a copy taken before
 * the revoke still holds the connection live, with its sealed secret, its connector state (where a
 * binder keeps its bindings) and its grant records, and loading it would bring all of them back.
 */
export const HELD_CONNECTION_REVOCATIONS_SQL =
  `SELECT c.id, c.revoked_at, (t.status = 'reaped') AS reaped FROM _substrat_connections c
   LEFT JOIN tenants t ON t.tenant_id = c.tenant_id WHERE c.revoked_at IS NOT NULL`;

/** One row `HELD_CONNECTION_REVOCATIONS_SQL` reads. */
export interface HeldConnectionRevocation {
  id: string;
  revoked_at: string;
  /** The connection's tenant is reaped in the directory being replaced: its sealing keys go as well. */
  reaped?: number | boolean | null;
}

/**
 * Apply each revocation `HELD_CONNECTION_REVOCATIONS_SQL` read again, after a directory restore has
 * loaded the dump and inside the same transaction (#4828 (1)): the revoke's own statements
 * (`revokeConnection` on both adapters), at the time the connection was revoked. A connection the dump
 * holds live is tombstoned, its secret and connector state deleted and its live grant records
 * tombstoned. Every statement is a no-op where the dump already agrees, and for a connection the dump
 * does not hold at all, which a restore therefore cannot bring back. A connection revoked in neither
 * the directory nor the dump is untouched. A connection whose tenant the replaced directory holds as
 * reaped loses its sealing keys too, as the reap deleted them. Returns how many the dump held live.
 */
export function reapplyConnectionRevocations(
  run: (sql: string, ...params: unknown[]) => number,
  held: readonly HeldConnectionRevocation[],
): number {
  let reapplied = 0;
  for (const { id, revoked_at: at, reaped } of held) {
    reapplied += run(
      `UPDATE _substrat_connections SET status = 'revoked', revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
      at,
      id,
    ) > 0 ? 1 : 0;
    run('DELETE FROM _substrat_connection_secrets WHERE connection_id = ?', id);
    run('DELETE FROM _substrat_connector_state WHERE connection_id = ?', id);
    for (const table of ['_substrat_connection_grants', '_substrat_connection_entity_grants']) {
      run(`UPDATE ${table} SET revoked_at = ? WHERE connection_id = ? AND revoked_at IS NULL`, at, id);
    }
    if (reaped) run('DELETE FROM _substrat_connection_keys WHERE connection_id = ?', id);
  }
  return reapplied;
}

/**
 * The key tombstones a directory holds, read by a directory restore inside its transaction BEFORE it
 * drops anything, as `HELD_CONNECTION_REVOCATIONS_SQL` is: every shredded subject key (#37) and every
 * shredded admin-archive key (K-70). Each is one statement over its own table, so a directory with
 * no tombstones costs two reads that return nothing.
 */
export const HELD_SUBJECT_KEY_TOMBSTONES_SQL =
  'SELECT scope_id, subject_id, tenant_id, shredded_at FROM _substrat_subject_keys WHERE shredded_at IS NOT NULL';
export const HELD_ADMIN_ARCHIVE_KEY_TOMBSTONES_SQL =
  'SELECT owner, shredded_at FROM _substrat_admin_archive_keys WHERE shredded_at IS NOT NULL';
/**
 * And every scope's erasure epoch (the copy fence, `scopes.erasure_epoch`): a restored directory's epochs
 * are older, so a copy taken before an erasure would match "the epoch now" again. Written back raised
 * (`reapplyKeyTombstones`), never lowered.
 */
export const HELD_SCOPE_EPOCHS_SQL = 'SELECT tenant_id, scope_id, COALESCE(erasure_epoch, 0) AS erasure_epoch FROM scopes';
/**
 * And every subject erasure still owed (`_substrat_owed_erasures`, #37): one held as owed after the copy
 * was taken may have erased the scope and not yet shredded the key, so it has no tombstone to keep, and
 * losing its row would leave the key live with nothing left to finish it.
 */
export const HELD_OWED_ERASURES_SQL =
  'SELECT tenant_id, scope_id, subject_id, actors, attempts, next_at, last_error, first_at FROM _substrat_owed_erasures';
/**
 * And every erasure still owed to a dependent app (`_substrat_dependent_erasures`, K-63): one owed after
 * the copy was taken is in no dump, and losing its row leaves the dependent's logins and roles for the
 * person with nothing asking its door again.
 */
export const HELD_DEPENDENT_ERASURES_SQL =
  'SELECT tenant_id, subject_id, scope_id, vertical, attempts, next_at, last_error, first_at FROM _substrat_dependent_erasures';

/** What the two reads above return, as a directory restore holds them across its replace. */
export interface HeldKeyTombstones {
  subjects: readonly { scope_id: string; subject_id: string; tenant_id: string; shredded_at: string }[];
  archives: readonly { owner: string; shredded_at: string }[];
  /** Every scope's erasure epoch before the replace (`HELD_SCOPE_EPOCHS_SQL`); absent on a caller that holds none. */
  epochs?: readonly { tenant_id: string; scope_id: string; erasure_epoch: number }[];
  /** The owed erasures (`HELD_OWED_ERASURES_SQL`); absent on a caller that holds none. */
  owed?: readonly {
    tenant_id: string;
    scope_id: string;
    subject_id: string;
    actors: string | null;
    attempts: number;
    next_at: string;
    last_error: string;
    first_at: string;
  }[];
  /** The erasures owed to dependent apps (`HELD_DEPENDENT_ERASURES_SQL`); absent on a caller that holds none. */
  dependents?: readonly {
    tenant_id: string;
    subject_id: string;
    scope_id: string;
    vertical: string;
    attempts: number;
    next_at: string;
    last_error: string;
    first_at: string;
  }[];
}

/**
 * Write each tombstone `HeldKeyTombstones` holds again, after a directory restore has loaded the dump
 * and inside the same transaction: a key shredded after the copy was taken stays shredded, as a
 * tenant's own directory object keeps it (`loadTenantExport`). A key the dump holds live loses its
 * wrapped key and takes the shred's time; a key the dump does not hold is written as a tombstone, so a
 * later mint cannot hand the subject a working key again; a tombstone the dump already holds keeps its
 * own time. Each owed erasure, and each erasure owed to a dependent, is written back as this directory held it, over any row the dump carries
 * for the same tenant, scope and subject (the held row is the later state); one the dump holds that has
 * settled since comes back and is tried again, which finds nothing left. Every scope's erasure epoch is
 * raised past both what the copy held and what this directory held, when `epochs` is given: one more than
 * the higher. Higher than this directory's is not enough on its own, since an erasure after the copy may be
 * one this directory has also lost; one more than both means no copy recorded before the restore counts as
 * taken after the erasures it may predate, at the cost of one fresh copy per scope before its reap.
 * Returns how many keys the dump held live.
 */
export function reapplyKeyTombstones(
  run: (sql: string, ...params: unknown[]) => number,
  held: HeldKeyTombstones,
): number {
  let reapplied = 0;
  for (const t of held.subjects) {
    reapplied += run(
      'UPDATE _substrat_subject_keys SET key_id = NULL, wrapped_dek = NULL, shredded_at = ? WHERE scope_id = ? AND subject_id = ? AND shredded_at IS NULL',
      t.shredded_at, t.scope_id, t.subject_id,
    ) > 0 ? 1 : 0;
    run(
      `INSERT OR IGNORE INTO _substrat_subject_keys (scope_id, subject_id, tenant_id, key_id, wrapped_dek, created_at, shredded_at)
       VALUES (?, ?, ?, NULL, NULL, ?, ?)`,
      t.scope_id, t.subject_id, t.tenant_id, t.shredded_at, t.shredded_at,
    );
  }
  for (const t of held.archives) {
    reapplied += run(
      'UPDATE _substrat_admin_archive_keys SET key_id = NULL, wrapped_dek = NULL, shredded_at = ? WHERE owner = ? AND shredded_at IS NULL',
      t.shredded_at, t.owner,
    ) > 0 ? 1 : 0;
    run(
      'INSERT OR IGNORE INTO _substrat_admin_archive_keys (owner, key_id, wrapped_dek, created_at, shredded_at) VALUES (?, NULL, NULL, ?, ?)',
      t.owner, t.shredded_at, t.shredded_at,
    );
  }
  if (held.epochs) {
    // Every scope one past the copy's epoch, then one past this directory's where that is higher.
    run('UPDATE scopes SET erasure_epoch = COALESCE(erasure_epoch, 0) + 1');
    for (const e of held.epochs) {
      run(
        'UPDATE scopes SET erasure_epoch = ? WHERE tenant_id = ? AND scope_id = ? AND COALESCE(erasure_epoch, 0) < ?',
        e.erasure_epoch + 1, e.tenant_id, e.scope_id, e.erasure_epoch + 1,
      );
    }
  }
  for (const o of held.owed ?? []) {
    run(
      `INSERT OR REPLACE INTO _substrat_owed_erasures (tenant_id, scope_id, subject_id, actors, attempts, next_at, last_error, first_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      o.tenant_id, o.scope_id, o.subject_id, o.actors, o.attempts, o.next_at, o.last_error, o.first_at,
    );
  }
  for (const d of held.dependents ?? []) {
    run(
      `INSERT OR REPLACE INTO _substrat_dependent_erasures (tenant_id, subject_id, scope_id, vertical, attempts, next_at, last_error, first_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      d.tenant_id, d.subject_id, d.scope_id, d.vertical, d.attempts, d.next_at, d.last_error, d.first_at,
    );
  }
  return reapplied;
}

/**
 * A dumped table's rows as a directory restore reads them (#3494): an array, or a source read
 * lazily that knows how many rows it holds. The paged restore hands the loader the rows it staged,
 * read a batch at a time, so a directory larger than an isolate's memory still loads in one
 * transaction. A source must be repeatable: every iteration yields every row from the first, in
 * the same order. The loader walks a table more than once (`_substrat_vertical_owners` is judged
 * by `assertOneOpenVerticalOwnerPeriod`, then inserted), so a single-pass source would arrive at
 * the insert empty.
 */
export type DirectoryDumpRows = Iterable<readonly unknown[]> & { readonly length: number };

/**
 * Load a directory dump's rows into the tables the host has just built from its own schema
 * (#1912): the one sequence both adapters' directory restores run, inside their transaction,
 * after dropping the old directory and running the schema pass.
 *
 * 0. map a pre-rename copy's `store_kind_*` tables and `kind` columns onto the driver names
 *    (`mapLegacyStoreDriverDump`);
 * 1. refuse a table the directory does not build (`assertDirectoryTablesBuilt`), a dump with two
 *    open ownership periods of one slug (`assertOneOpenVerticalOwnerPeriod`, #2501), and a table
 *    that would pass `maxColumns` once the dump's unknown columns join this code's own;
 * 2. add each column the dump carries and this code does not know, bare and lowercased, and
 *    refuse one named for the rowid (`spineColumnAdditions`);
 * 3. insert every row by column name, against the columns read back after step 2
 *    (`spineRowsInsert`);
 * 4. fill a pre-directory scope row's naming columns (`LEGACY_SCOPE_ROWS_BACKFILL`), close an
 *    open ownership period whose slug has no vertical, at `verticalOwnerNow()`
 *    (`verticalOwnersStrayCloseSql`), and open one for each vertical that has none
 *    (`VERTICAL_OWNERS_BACKFILL`, #2501);
 * 5. backfill each kill switch's record (the schedule switch's, #1674, and the peer switch's,
 *    #2029) from the dump's own admin log, when the dump predates that record. One that carried
 *    it keeps its rows and is never backfilled over;
 * 6. backfill the membership removal fence the same way, when the dump predates it (#1184),
 *    stamped `host.now()`: the restoring adapter's clock, at load time.
 *
 * A throw anywhere is the caller's transaction rolling back, so the directory keeps what it held.
 */
export function loadDirectoryDump(
  tables: readonly { name: string; columns: readonly string[]; rows: DirectoryDumpRows }[],
  host: {
    columnsOf: KernelColumnsOf;
    exec: (sql: string) => void;
    insert: (sql: string, rows: DirectoryDumpRows) => void;
    /**
     * The most columns a table here may hold: a Durable Object's cap. `assertReplayableDump`
     * holds the dump's own column list to it, but a table grows by this code's columns plus the
     * dump's unknown ones, which can pass it while each list alone does not.
     */
    maxColumns?: number;
    /** The adapter's clock — what a removal fence backfilled from a pre-fence dump stands at (#1184). */
    now: () => string;
  },
): void {
  // A copy from before the store driver rename names its tables and key column the old way.
  tables = mapLegacyStoreDriverDump(tables);
  assertDirectoryTablesBuilt(tables.map((t) => t.name), host.columnsOf);
  assertOneOpenVerticalOwnerPeriod(tables);
  if (host.maxColumns !== undefined) assertWithinColumnCap(tables, host.columnsOf, host.maxColumns);
  for (const t of tables) for (const alter of spineColumnAdditions(t, host.columnsOf(t.name))) host.exec(alter);
  for (const t of tables) {
    if (t.rows.length > 0) host.insert(spineRowsInsert(t, host.columnsOf(t.name)), t.rows);
  }
  for (const stmt of LEGACY_SCOPE_ROWS_BACKFILL) host.exec(stmt);
  // #2501: a period left open for a slug the dump has no row for is closed, on the clock every
  // period stamp is read on (not `host.now()`); then a dump from before the history comes back
  // with one period per vertical.
  host.exec(verticalOwnersStrayCloseSql(verticalOwnerNow()));
  host.exec(VERTICAL_OWNERS_BACKFILL);
  const names = tables.map((t) => t.name);
  for (const kind of SWITCH_KINDS) if (!dumpCarriesSwitches(names, kind)) host.exec(switchesBackfillSqlOf(kind));
  if (!dumpCarriesMembershipFences(names)) host.exec(membershipFencesBackfillSql(host.now()));
  // K-70: the down channel's own record, caught up from the dump's admin log (a dump from before the
  // record carries none; one that carries it is never moved back).
  host.exec(WIRE_DOWN_CHANNEL_CATCH_UP_SQL);
  // K-70: every record an admin row is the source of (`adminRecordCatchUpsOf`), the same way.
  for (const stmt of ALL_ADMIN_RECORD_CATCH_UPS) host.exec(stmt);
}
