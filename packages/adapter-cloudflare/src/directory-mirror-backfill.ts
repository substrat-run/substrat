/**
 * Step 3c of the directory split (K-68, directory split; rfc/tenant-scale.md §12): BACKFILL. The rows
 * the directory held before its dual-write (step 3b, `directory-mirror.ts`) was switched on reached no
 * object. This copies them, owner by owner (the registry, then each tenant in id order), into the
 * object each row is placed in, and records per owner that it is filled.
 *
 * **Off by default, and only beside the mirror.** `DIRECTORY_BACKFILL` unset (or `off`) attaches
 * nothing. `all` fills every table the mirror copies; a comma list fills those tables only. It does
 * nothing while `DIRECTORY_MIRROR` is off: a row written then would reach no object, so the copy would
 * be stale the moment it landed. Switching it off stops the work after the page in flight. What it
 * leaves is its own bookkeeping, which nothing reads and nothing waits on: a half-filled owner is an
 * owner the next run starts again.
 *
 * **The same apply path as the dual-write.** A page is read like a flush batch: in one synchronous
 * transaction, the rows (the capture's own `SELECT t.*`, decoded by the same `decodeMirrorRow`) and a
 * new mirror version (`takeMirrorVersion`). It is sent through the same `applyMirror`, which applies a
 * key only at a version above the one it holds and keeps a tombstone for a delete. So:
 * - a row written after the page was read is sent by the flush with a larger version, and wins;
 * - a row written before it is in the page already, as it stood;
 * - a key deleted after the page was read left a tombstone with a larger version, so the page cannot
 *   bring it back.
 * The backfill and the dual-write therefore need no coordination and share no cursor. A `tenants` or
 * `hostnames` row the object did not hold makes its registry claim in the object, as a mirrored one
 * does (`directory-mirror-claims.ts`); the owner is recorded due in the same transaction as the page's
 * progress, and the flush after the pass drains it. So the registry's claims are backfilled too.
 *
 * **A row the directory no longer holds.** A change carries a delete only while the dual-write runs, so a
 * row deleted while it was stopped (or before a restore's export was taken) stays in the object. With
 * `DIRECTORY_REFILL_REMOVE=on` (off by default, and nothing is removed while it is off) a tenant's page also
 * names the key ranges it read whole (`ranges`, `pageRangesOf`): every table it passed
 * the end of, and the one it stopped in up to its last key. In those, the directory held only the page's
 * keys when it took the page's version, so the object removes the others as deletes at that version
 * (`directory-mirror-apply.ts`): a key the flush sent since is held at a newer version and kept, and a key
 * written again after the removal lands over its tombstone. It deletes copies only, and never:
 * - in a table the tenant writes first while it is cut over (the object holds the truth there);
 * - in the registry, which every directory of an environment's tests shares, so no one directory's page
 *   is all of it;
 * - from a page the directory could not read (nothing is sent) or a range it did not finish.
 * One page removes at most `MIRROR_REMOVE_MAX` keys; an object with more says so (`rangesCut`), and the
 * page is sent again before its cursor moves. Each object counts the keys it removed, per table, in the
 * transaction of each removal (`directory_mirror_removed`, its mirror status's `removed`), and 3d's comparison
 * carries that count into the owner's result (`removedByTable`); its comparison shows the extra keys by table before and after (`extraByTable`). A page
 * with ranges and no rows still takes a version and makes the call: one row in the directory per page.
 * Every batch the directory sends while the switch is on says so (`removes`), and an object removes only for
 * a batch that does. A removal the object could not write parks, marked as one, and is retried only after a
 * batch that says the switch is on; after any other it is dropped and the copy stays, so off removes nothing,
 * parked or not, and the comparison still reports the copy as extra.
 *
 * **Which rows are an owner's.** `? IN (<the table's targets>)`, the same SQL the triggers and the flush
 * place a row with (`mirrorTargetsSql`), so the backfill cannot disagree with them about placement. An
 * indexed filter (`mirrorOwnerRowsSql`: `tenant_id = ?`, or the scope or connection the row hangs off)
 * is ANDed in front of it so a page is an index range, not a scan of the whole table. Rows no object
 * takes (a tenant-placed row with no tenant) are read by no owner, as the flush counts them `unplaced`.
 *
 * **A page at a time, resumable, inside a pass's budget.** A page holds one owner's rows, at most
 * `pageRows` of them and about `pageBytes` (a `vertical_versions` manifest is large), in key order
 * from the owner's cursor, across as many of its tables as fit. Its progress commits after the object
 * acknowledged it, so a page that fails, or a pass the isolate dropped, is read again. A pass is at most
 * `pagesPerPass` pages; the next is armed on the directory's alarm `pauseMs` later. The walk is the
 * directory's own alarm, never a phase of the scheduled pass (K-69: no new phase in the pass that walks
 * every scope).
 *
 * **One owner never holds back the rest.** A page an object refuses is recorded on the owner (its
 * error, its failures, when it is tried again) and the walk moves on. Once every owner has been
 * reached, the ones still unfilled are retried, `retryMs` apart, until each is filled.
 *
 * **A run is the tables it fills; an owner is filled with the ones it lacks.** A run's signature is the
 * tables it fills, the time each was switched on in the mirror (`directory_mirror_tables.since`), and the
 * directory's last restore. When any of them changes (a table added to either switch, the mirror switched
 * off and on, a restore), the next pass starts a new run, which walks every owner again: rows written
 * while a table was not mirrored reached no object. Each owner keeps the table fills its object holds,
 * one per (table, since, restore), recorded when its fill in a run ends and stamped with the owner's
 * `started_at`, so that a reset by a build that keeps no fills voids them (`heldFills`); a run sends an owner only the
 * tables whose fill it does not hold: a table added refills that table alone, one switched off and on
 * again (a new `since`) refills itself, and a restore (which moves every fill) refills everything. An
 * owner part-way through a run the signature moved under starts its fill again at the first table it
 * lacks; what it finished in earlier runs is kept. `fillAgain` (its object restored or rewound) clears
 * what it holds. An owner counts as filled for the comparison and the cut-over only once it holds every
 * table fill of the run (`ownerFilledByBackfill`).
 */
import { REGISTRY_OWNER, tenantOwnerOf } from '@substrat-run/kernel';
import {
  decodeMirrorRow,
  MIRROR_CLAIMS_DUE_TABLE,
  firstFieldsOf,
  MIRRORED_TABLES,
  RETIRED_MIRROR_ROUTES,
  mirrorKeyColumns,
  mirrorKeySql,
  mirrorKeyTermSql,
  mirrorCursorOf,
  mirrorOwnerRowsSql,
  mirrorTargetsSql,
  objectKindOfOwner,
  quoteIdent,
  takeMirrorVersion,
  type DirectoryMirror,
  type MirrorRange,
  type MirrorBackfillPass,
  type MirrorBackfillRunner,
  type MirrorChange,
  type MirrorSender,
  type MirrorValue,
} from './directory-mirror.js';
import type { DirectoryObjectKind } from './directory-placement.js';
import { tableExists } from './table-exists.js';

const RUN = 'directory_mirror_fill_run';
const FILL = 'directory_mirror_fill';

export const BACKFILL_DDL = [
  // One row: the run in progress. `run` only grows; an owner row of an older run is not filled.
  `CREATE TABLE IF NOT EXISTS ${RUN} (
     id          INTEGER PRIMARY KEY CHECK (id = 1),
     run         INTEGER NOT NULL,
     signature   TEXT NOT NULL,
     tables      TEXT NOT NULL,
     phase       TEXT NOT NULL,
     current     TEXT,
     after_tenant TEXT,
     started_at  TEXT NOT NULL,
     finished_at TEXT
   )`,
  // One row per owner the run reached: where its fill stands, and the table fills its object holds
  // (`tables_filled`, `tableFillsOf`), which outlive the run. Grows with tenants, never with time.
  `CREATE TABLE IF NOT EXISTS ${FILL} (
     owner      TEXT PRIMARY KEY,
     run        INTEGER NOT NULL,
     ord        INTEGER NOT NULL,
     after      TEXT,
     rows       INTEGER NOT NULL,
     pages      INTEGER NOT NULL,
     parked     INTEGER NOT NULL,
     failures   INTEGER NOT NULL,
     error      TEXT,
     retry_at   TEXT,
     started_at TEXT NOT NULL,
     filled_at  TEXT,
     tables_filled TEXT
   )`,
];

/**
 * One table's fill, as a run's signature names it: the table, when the mirror switched it on, and the
 * directory's last restore. An owner holding it has every row of the table the mirror did not carry.
 * A new `since` (the table switched off and on, or first added) or a restore is another fill.
 */
const tableFillsOf = (signature: string): string[] => {
  const { tables, restored } = JSON.parse(signature) as { tables: [string, string][]; restored: string | null };
  return tables.map(([table, since]) => JSON.stringify([table, since, restored]));
};

/**
 * The table fills an owner's object holds, `tables_filled` stamped with the owner's `started_at` when it
 * was written: `{ at, fills }`. They count only while the stamp is the row's `started_at`. Every reset of
 * an owner rewrites `started_at`, this build's and the previous build's alike, and the previous build
 * never writes the column, so a stamp that no longer matches is one it left behind: the owner was reset
 * (filled again after a restore, or reached by a new run) by code that kept no fills. Then, and for a row
 * written before the column existed, the takeover rule answers: an owner the run holds recorded filled
 * holds that run's fills, since its object acknowledged every page of every table the run fills; any
 * other owner holds none and is filled whole.
 */
function heldFills(row: Pick<FillRow, 'run' | 'started_at' | 'filled_at' | 'tables_filled'>, run: { run: number; signature: string } | null): string[] {
  const stamped = stampedFillsOf(row.tables_filled);
  if (stamped && stamped.at === row.started_at) return stamped.fills;
  return run && Number(row.run) === Number(run.run) && row.filled_at !== null ? tableFillsOf(run.signature) : [];
}

function stampedFillsOf(text: string | null): { at: string; fills: string[] } | null {
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as { at?: unknown; fills?: unknown };
    return v && typeof v.at === 'string' && Array.isArray(v.fills) ? { at: v.at, fills: v.fills as string[] } : null;
  } catch {
    return null;
  }
}

const hasFillsColumn = (sql: SqlStorage): boolean =>
  (sql.exec(`SELECT name FROM pragma_table_info('${FILL}')`).toArray() as { name: string }[]).some((c) => c.name === 'tables_filled');

/**
 * Create the backfill's tables, in the caller's transaction. On a directory whose fill was recorded
 * before each owner kept its table fills, the column is added empty: `heldFills` takes the held run's
 * filled owners over, and trusts no other.
 */
export function installBackfillStore(sql: SqlStorage): void {
  for (const stmt of BACKFILL_DDL) sql.exec(stmt);
  if (!hasFillsColumn(sql)) sql.exec(`ALTER TABLE ${FILL} ADD COLUMN tables_filled TEXT`);
}

/**
 * Whether the backfill has filled this owner, for every table its run fills (null when the backfill was
 * never on). Judged against `signature`, the run the backfill would start now (`DirectoryBackfill.filled`),
 * or else the run it holds. An owner being filled in the run is not, even when it held the other tables
 * already. A tenant lacking a table fill, because the run has not reached it or it was created after the
 * walk passed, is filled when it was created after every mirrored table was switched on: the dual-write
 * captured each row it has, so no row of it predates the mirror and nothing is left to fill. Without this,
 * a tenant created after a run finished could never be cut over until something started a new run.
 */
export function ownerFilledByBackfill(sql: SqlStorage, owner: string, signature?: string): boolean | null {
  if (!tableExists(sql, FILL)) return null;
  const run = sql.exec(`SELECT run, signature FROM ${RUN} WHERE id = 1`).toArray()[0] as { run: number; signature: string } | undefined;
  // A directory whose backfill is off may hold the table from a build before the column.
  const fills = hasFillsColumn(sql) ? 'tables_filled' : 'NULL AS tables_filled';
  const row = sql.exec(`SELECT run, started_at, filled_at, ${fills} FROM ${FILL} WHERE owner = ?`, owner).toArray()[0] as
    | Pick<FillRow, 'run' | 'started_at' | 'filled_at' | 'tables_filled'>
    | undefined;
  if (run && row) {
    if (Number(row.run) === Number(run.run) && row.filled_at === null) return false;
    const held = new Set(heldFills(row, run));
    if (tableFillsOf(signature ?? run.signature).every((f) => held.has(f))) return true;
  }
  return owner.startsWith(tenantPrefix) && createdAfterMirror(sql, owner.slice(tenantPrefix.length));
}

/** The tenant's row was written after the last mirrored table was switched on (strictly: a write in the same millisecond may predate it). */
function createdAfterMirror(sql: SqlStorage, tenantId: string): boolean {
  const at = sql.exec(
    `SELECT t.created_at AS created, (SELECT MAX(since) FROM directory_mirror_tables) AS since FROM tenants t WHERE t.tenant_id = ?`,
    tenantId,
  ).toArray()[0] as { created: string | null; since: string | null } | undefined;
  return !!at?.created && !!at.since && at.created > at.since;
}

/** The budget of one page and one pass, and the pacing between them. */
export interface BackfillLimits {
  pageRows: number;
  pageBytes: number;
  pagesPerPass: number;
  pauseMs: number;
  retryMs: number;
}

export const BACKFILL_LIMITS: BackfillLimits = {
  pageRows: 100,
  // Under DO RPC's 32 MiB message, with room for the batch's own envelope.
  pageBytes: 4 * 1024 * 1024,
  pagesPerPass: 20,
  pauseMs: 1_000,
  retryMs: 60_000,
};

/**
 * The switch as the control plane's environment spells it, read like `DIRECTORY_MIRROR`: unset, empty
 * or `off` fills nothing; `all` every mirrored table; otherwise a comma list of `MIRRORED_TABLES`. A
 * name it does not know is refused rather than ignored, so a typo cannot read as "on".
 */
export function parseDirectoryBackfill(value: unknown): string[] {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '' || text === 'off') return [];
  if (text === 'all') return [...MIRRORED_TABLES];
  // A retired table named in a list is left out, as `parseDirectoryMirror` leaves it out.
  const names = [...new Set(text.split(',').map((s) => s.trim()).filter((s) => s !== ''))].filter((n) => !(n in RETIRED_MIRROR_ROUTES));
  const unknown = names.filter((n) => !MIRRORED_TABLES.includes(n));
  if (unknown.length > 0) throw new Error(`directory backfill: unknown or unmirrored table ${unknown.join(', ')} (or all, or off)`);
  return names;
}

export type BackfillPhase = 'walk' | 'retry' | 'done';

export interface BackfillOwner {
  owner: string;
  run: number;
  /** The table being filled (null once filled), and the last key sent in it. */
  table: string | null;
  after: string | null;
  rows: number;
  pages: number;
  /** Changes the object parked (for want of a parent, mostly): 3d lists them, they are not lost. */
  parked: number;
  failures: number;
  error: string | null;
  retryAt: string | null;
  startedAt: string;
  filledAt: string | null;
}

export interface BackfillStatus {
  enabled: true;
  /** The tables this run fills, in the order it fills them. */
  tables: string[];
  /** `DIRECTORY_REFILL_REMOVE`: a tenant's pages name their ranges, so its object removes the copies the directory no longer holds. */
  removes: boolean;
  run: number | null;
  phase: BackfillPhase | null;
  /** The owner a page is being read for, and the last tenant the walk reached. */
  current: string | null;
  afterTenant: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** Tenants in the directory, and this run's owners by where they stand (the registry included). */
  tenants: number;
  registryFilled: boolean;
  filled: number;
  filling: number;
  failing: number;
  rows: number;
  /** The owners whose last page an object refused, oldest retry first. */
  failingSample: BackfillOwner[];
}

interface RunRow {
  run: number;
  signature: string;
  tables: string;
  phase: BackfillPhase;
  current: string | null;
  after_tenant: string | null;
  started_at: string;
  finished_at: string | null;
}

interface FillRow {
  owner: string;
  run: number;
  ord: number;
  after: string | null;
  rows: number;
  pages: number;
  parked: number;
  failures: number;
  error: string | null;
  retry_at: string | null;
  started_at: string;
  filled_at: string | null;
  /** The table fills (`tableFillsOf`) the owner's object holds, stamped `{ at, fills }` (`heldFills`); null for none. */
  tables_filled: string | null;
}

interface Page {
  version: number;
  changes: MirrorChange[];
  /** The key ranges the page read whole, for the object to remove what the directory no longer holds. */
  ranges: MirrorRange[];
  /** Where the owner's cursor stands once this page is acknowledged. */
  ord: number;
  after: string | null;
  /** The page reached the end of the owner's last table. */
  done: boolean;
}

export interface DirectoryBackfillOptions {
  sql: SqlStorage;
  transaction: <T>(fn: () => T) => T;
  sender: MirrorSender;
  /** No directory method is running, so a read sees only committed writes. */
  quiet: () => boolean;
  /** The tables `DIRECTORY_BACKFILL` names; filled where the mirror copies them too. */
  tables: readonly string[];
  /** K-68 step 3e: an owner cut over when its page was read (its cut-over tables); the page is sent flagged `first`. */
  firstOf?: (owner: string) => readonly string[] | null;
  limits?: Partial<BackfillLimits>;
  now?: () => number;
  /**
   * `DIRECTORY_REFILL_REMOVE=on`: a tenant's pages name the key ranges they read whole, and its object removes
   * the keys it holds there that the directory no longer has. Off (the default), no page names a range and
   * nothing is removed; 3d's comparison still shows those keys as extra, by table.
   */
  removes?: boolean;
}

/** `DIRECTORY_REFILL_REMOVE`: exactly `on`, or off (unset, `off`, or anything else, which is logged). */
export function parseDirectoryRefillRemove(value: unknown): boolean {
  if (value === 'on') return true;
  const text = typeof value === 'string' ? value : '';
  if (text !== '' && text !== 'off') console.error(`directory backfill: DIRECTORY_REFILL_REMOVE=${JSON.stringify(text)} is not on or off; nothing is removed`);
  return false;
}

const tenantPrefix = tenantOwnerOf('');

/**
 * The key ranges a page read whole, per table: every table it passed the end of, from the cursor it started
 * at (the first one from its key, unless that key no longer fits the table, which `readOwnerRows` then read
 * from the start too), and the table it stopped in, up to its last key. A table it reached no row of past a
 * boundary is not in it. In each range the directory held exactly the page's keys when it took its version.
 */
export function pageRangesOf(
  tables: readonly string[],
  from: { ord: number; after: string | null },
  page: { ord: number; after: string | null },
  keysOf: (table: string) => string[],
): MirrorRange[] {
  const lower = (ord: number): string | null => (ord === from.ord && mirrorCursorOf(from.after, keysOf(tables[ord]!)) !== null ? from.after : null);
  const out: MirrorRange[] = [];
  for (let ord = from.ord; ord < Math.min(page.ord, tables.length); ord++) out.push({ table: tables[ord]!, after: lower(ord), upTo: null });
  if (page.ord < tables.length && page.after !== null) out.push({ table: tables[page.ord]!, after: lower(page.ord), upTo: page.after });
  return out;
}

/** One owner's rows, read from a cursor: what the backfill sends and what 3d's comparison digests. */
export interface OwnerRowsPage {
  changes: MirrorChange[];
  /** Where the cursor stands after these rows: the table (by index into `tables`) and its last key. */
  ord: number;
  after: string | null;
  /** The cursor is past the last of `tables`. */
  done: boolean;
}

/**
 * An owner's rows of `tables`, in key order from `from`: at most `rows` of them and about `bytes`,
 * across as many tables as fit (`spanTables`) or within the cursor's one table. A row is the owner's
 * when `? IN (<the table's targets>)` (the placement the triggers and the flush use), with the indexed
 * filter (`mirrorOwnerRowsSql`) in front so a read is an index range. Each row is the capture's own
 * `SELECT t.*`, decoded by `decodeMirrorRow`, keyed as the triggers key it.
 */
export function readOwnerRows(
  sql: SqlStorage,
  keysOf: (table: string) => string[],
  tables: readonly string[],
  owner: string,
  from: { ord: number; after: string | null },
  limits: { rows: number; bytes: number; spanTables: boolean },
): OwnerRowsPage {
  const kind = objectKindOfOwner(owner);
  const tenantId = kind === 'tenant' ? owner.slice(tenantPrefix.length) : null;
  const changes: MirrorChange[] = [];
  let bytes = 0;
  let ord = from.ord;
  let after = from.after;
  while (ord < tables.length && changes.length < limits.rows && bytes < limits.bytes) {
    const table = tables[ord]!;
    const keys = keysOf(table);
    const filter = mirrorOwnerRowsSql(table, 't', kind);
    if (!filter) throw new Error(`directory backfill: ${table} holds no row of a ${kind} object`);
    const targets = mirrorTargetsSql(table, 't');
    const keyExprs = keys.map((k) => mirrorKeyTermSql(k, 't'));
    const cursor = mirrorCursorOf(after, keys);
    if (cursor && cursor.some((v) => v === null)) throw new Error(`directory backfill: ${table} has a key holding NULL (${after}), which no cursor can resume after`);
    const rowid = keys[0] === 'rowid' ? ', t.rowid AS "__mirror_rowid"' : '';
    const limit = limits.rows - changes.length;
    const statement =
      `SELECT t.*${rowid}, ${mirrorKeySql(keys, 't')} AS "__mirror_key" FROM ${quoteIdent(table)} t` +
      ` WHERE (${filter.sql}) AND ? IN (${targets.join(', ')})` +
      (cursor ? ` AND (${keyExprs.join(', ')}) > (${keyExprs.map(() => '?').join(', ')})` : '') +
      ` ORDER BY ${keyExprs.join(', ')} LIMIT ?`;
    const params: unknown[] = [...Array.from({ length: filter.binds }, () => tenantId), owner, ...(cursor ?? []), limit];
    let read = 0;
    let full = false;
    for (const found of sql.exec(statement, ...params) as Iterable<Record<string, unknown>>) {
      read += 1;
      const { row } = decodeMirrorRow(table, found);
      const key = String(found['__mirror_key']);
      changes.push({ table, key, row });
      after = key;
      for (const v of Object.values(row)) bytes += typeof v === 'string' ? v.length : 8;
      if (bytes >= limits.bytes) {
        full = true;
        break;
      }
    }
    if (full || read === limit) break;
    ord += 1;
    after = null;
    if (!limits.spanTables) break;
  }
  return { changes, ord, after, done: ord >= tables.length };
}

/** The directory's half of 3c, one per `ControlPlaneDO` instance while both switches are on. */
export class DirectoryBackfill implements MirrorBackfillRunner {
  private readonly sql: SqlStorage;
  private readonly limits: BackfillLimits;
  private readonly keys = new Map<string, string[]>();

  constructor(private readonly options: DirectoryBackfillOptions) {
    this.sql = options.sql;
    this.limits = { ...BACKFILL_LIMITS, ...options.limits };
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private iso(ms = this.now()): string {
    return new Date(ms).toISOString();
  }

  /** The tables, in the run's order: backfilled AND mirrored now, as `directory_mirror_tables` says. */
  private target(): { tables: string[]; signature: string } {
    const since = new Map(
      (this.sql.exec(`SELECT tbl, since FROM directory_mirror_tables`).toArray() as { tbl: string; since: string }[]).map((r) => [r.tbl, r.since]),
    );
    const wanted = new Set(this.options.tables);
    const tables = MIRRORED_TABLES.filter((t) => wanted.has(t) && since.has(t));
    const restored = (this.sql.exec(`SELECT restored_at FROM directory_mirror_state WHERE id = 1`).toArray()[0] as { restored_at: string | null } | undefined)?.restored_at ?? null;
    return { tables, signature: JSON.stringify({ tables: tables.map((t) => [t, since.get(t)]), restored }) };
  }

  private runRow(): RunRow | null {
    return (this.sql.exec(`SELECT run, signature, tables, phase, current, after_tenant, started_at, finished_at FROM ${RUN} WHERE id = 1`).toArray()[0] as unknown as RunRow | undefined) ?? null;
  }

  /** The run in effect, a new one when the signature moved. Inside the caller's transaction. */
  private ensureRun(): RunRow | null {
    const { tables, signature } = this.target();
    if (tables.length === 0) return null;
    const held = this.runRow();
    if (held && held.signature === signature) return held;
    // The held run's filled owners keep its fills across the move, stamped, where no stamp of theirs
    // holds (`heldFills`): finished by the previous build, or before the column. Nothing in the steady state.
    if (held) {
      this.sql.exec(
        `UPDATE ${FILL} SET tables_filled = json_object('at', started_at, 'fills', json(?))
           WHERE run = ? AND filled_at IS NOT NULL
             AND (CASE WHEN json_valid(tables_filled) THEN json_extract(tables_filled, '$.at') END) IS NOT started_at`,
        JSON.stringify(tableFillsOf(held.signature)), held.run,
      );
    }
    const run = (held?.run ?? 0) + 1;
    this.sql.exec(
      `INSERT INTO ${RUN} (id, run, signature, tables, phase, current, after_tenant, started_at, finished_at) VALUES (1, ?, ?, ?, 'walk', NULL, NULL, ?, NULL)
         ON CONFLICT (id) DO UPDATE SET run = excluded.run, signature = excluded.signature, tables = excluded.tables, phase = 'walk',
           current = NULL, after_tenant = NULL, started_at = excluded.started_at, finished_at = NULL`,
      run, signature, JSON.stringify(tables), this.iso(),
    );
    return this.runRow();
  }

  /**
   * Whether this owner is filled for every table the backfill fills now: a table added a moment ago, which
   * no pass has started a run for yet, is one it lacks. For the comparison (`directoryVerifyFor`).
   */
  filled(owner: string): boolean | null {
    return ownerFilledByBackfill(this.sql, owner, this.target().signature);
  }

  /** A pass is wanted: the switch names a mirrored table, and the run is not done (or has moved). */
  wanted(): boolean {
    const { tables, signature } = this.target();
    if (tables.length === 0) return false;
    const held = this.runRow();
    return !held || held.signature !== signature || held.phase !== 'done';
  }

  /**
   * Fill one owner again: its object was restored or rewound (D-78), so it lacks what was written since.
   * The owner is recorded in the run as unfilled whether or not the run had reached it: a tenant created
   * after the walk passed has no row of this run, since the dual-write alone carried it, and a restore of
   * it needs the fill as much as any other's. A walk that reaches it later fills it once. A page out for
   * it now is not acknowledged (`started_at`): it may have landed before the object changed. A row the
   * directory removed since is removed by the refill's pages (their `ranges`, below), unless a family the
   * tenant writes first holds it. Answers the tables the fill covers, the ones `DIRECTORY_BACKFILL` names that the mirror copies:
   * a table outside them is not sent again.
   */
  fillAgain(owner: string): readonly string[] {
    const run = this.runRow();
    // No run yet: the first one walks every owner, this one included, over the tables it is started with.
    if (!run) return this.target().tables;
    this.sql.exec(
      `INSERT INTO ${FILL} (owner, run, ord, after, rows, pages, parked, failures, error, retry_at, started_at, filled_at, tables_filled)
         VALUES (?, ?, 0, NULL, 0, 0, 0, 0, NULL, NULL, ?, NULL, NULL)
         ON CONFLICT (owner) DO UPDATE SET run = excluded.run, ord = 0, after = NULL, rows = 0, pages = 0, parked = 0, failures = 0,
           error = NULL, retry_at = NULL, started_at = excluded.started_at, filled_at = NULL, tables_filled = NULL`,
      owner, run.run, this.iso(),
    );
    if (run.phase === 'done') this.sql.exec(`UPDATE ${RUN} SET phase = 'retry', finished_at = NULL WHERE id = 1`);
    return JSON.parse(run.tables) as string[];
  }

  /** The tables of the run an owner of `kind` takes, in the run's order. */
  private tablesOf(run: RunRow, kind: DirectoryObjectKind): string[] {
    return (JSON.parse(run.tables) as string[]).filter((t) => mirrorOwnerRowsSql(t, 't', kind) !== null);
  }

  /**
   * The tables this run sends the owner, in the run's order: those its kind takes whose fill, as the run
   * names it, the owner does not hold. Fixed while the owner is filled: what it holds changes only when
   * its fill ends (`acknowledge`) or starts again (`fillAgain`), each of which resets its cursor.
   */
  private ownerTables(run: RunRow, owner: string, fill: FillRow): string[] {
    const held = new Set(heldFills(fill, run));
    const fills = new Map(tableFillsOf(run.signature).map((f) => [(JSON.parse(f) as [string])[0], f]));
    return this.tablesOf(run, objectKindOfOwner(owner)).filter((t) => !held.has(fills.get(t)!));
  }

  private keyColumns(table: string): string[] {
    let keys = this.keys.get(table);
    if (!keys) this.keys.set(table, (keys = mirrorKeyColumns(this.sql, table)));
    return keys;
  }

  private fillRow(owner: string): FillRow | null {
    return (this.sql.exec(`SELECT * FROM ${FILL} WHERE owner = ?`, owner).toArray()[0] as unknown as FillRow | undefined) ?? null;
  }

  /**
   * The owner the next page is for, inside the caller's transaction: the one in progress; else the
   * registry, then the next tenant in id order; then the unfilled ones whose retry is due. Null with
   * `waitUntil` when only owners waiting out a retry are left, and null alone when the run is done.
   */
  private nextOwner(run: RunRow): { owner: string | null; waitUntil: number | null } {
    if (run.current) return { owner: run.current, waitUntil: null };
    let owner: string | null = null;
    if (run.phase === 'walk') {
      const registry = this.fillRow(REGISTRY_OWNER);
      if (!registry || registry.run !== run.run) {
        owner = REGISTRY_OWNER;
      } else {
        const next = this.sql.exec(`SELECT tenant_id FROM tenants WHERE tenant_id > ? ORDER BY tenant_id LIMIT 1`, run.after_tenant ?? '').toArray()[0] as
          | { tenant_id: string }
          | undefined;
        if (next) {
          owner = tenantOwnerOf(next.tenant_id);
          this.sql.exec(`UPDATE ${RUN} SET after_tenant = ? WHERE id = 1`, next.tenant_id);
        } else {
          this.sql.exec(`UPDATE ${RUN} SET phase = 'retry' WHERE id = 1`);
          run.phase = 'retry';
        }
      }
    }
    if (!owner && run.phase === 'retry') {
      const due = this.sql.exec(
        `SELECT owner FROM ${FILL} WHERE run = ? AND filled_at IS NULL AND (retry_at IS NULL OR retry_at <= ?) ORDER BY retry_at, owner LIMIT 1`,
        run.run, this.iso(),
      ).toArray()[0] as { owner: string } | undefined;
      if (due) {
        owner = due.owner;
      } else {
        const wait = this.sql.exec(`SELECT MIN(retry_at) AS at FROM ${FILL} WHERE run = ? AND filled_at IS NULL`, run.run).one() as { at: string | null };
        if (wait.at !== null) return { owner: null, waitUntil: Date.parse(wait.at) };
        this.sql.exec(`UPDATE ${RUN} SET phase = 'done', finished_at = ? WHERE id = 1`, this.iso());
        run.phase = 'done';
        const filled = this.sql.exec(`SELECT COUNT(*) AS owners, SUM(rows) AS rows, SUM(parked) AS parked FROM ${FILL} WHERE run = ?`, run.run).one();
        // Counts only, so the fill's end can be read from the logs as well as from the staff report.
        console.log(JSON.stringify({ directoryBackfill: 'done', run: run.run, owners: Number(filled.owners), rows: Number(filled.rows ?? 0), parked: Number(filled.parked ?? 0) }));
        return { owner: null, waitUntil: null };
      }
    }
    if (owner) {
      this.sql.exec(`UPDATE ${RUN} SET current = ? WHERE id = 1`, owner);
      const held = this.fillRow(owner);
      if (!held || held.run !== run.run) {
        // What the owner holds goes with it into the new run, stamped with its new `started_at`.
        const at = this.iso();
        const stamped = held ? stampedFillsOf(held.tables_filled) : null;
        const fills = stamped && stamped.at === held!.started_at ? JSON.stringify({ at, fills: stamped.fills }) : null;
        this.sql.exec(
          `INSERT INTO ${FILL} (owner, run, ord, after, rows, pages, parked, failures, error, retry_at, started_at, filled_at, tables_filled)
             VALUES (?, ?, 0, NULL, 0, 0, 0, 0, NULL, NULL, ?, NULL, ?)
             ON CONFLICT (owner) DO UPDATE SET run = excluded.run, ord = 0, after = NULL, rows = 0, pages = 0, parked = 0, failures = 0,
               error = NULL, retry_at = NULL, started_at = excluded.started_at, filled_at = NULL, tables_filled = excluded.tables_filled`,
          owner, run.run, at, fills,
        );
      }
    }
    return { owner, waitUntil: null };
  }

  /**
   * One owner's next page, read in the caller's transaction: rows in key order from its cursor, as
   * many tables on as fit, then the version they are sent with. The version is taken in the same
   * synchronous transaction as the reads, so no directory write falls between them.
   */
  private readPage(run: RunRow, owner: string, fill: FillRow, first: readonly string[] | null): Page {
    const tables = this.ownerTables(run, owner, fill);
    const page = readOwnerRows(this.sql, (t) => this.keyColumns(t), tables, owner, { ord: fill.ord, after: fill.after }, {
      rows: this.limits.pageRows, bytes: this.limits.pageBytes, spanTables: true,
    });
    // Only with DIRECTORY_REFILL_REMOVE on, and only a tenant's object, whose one source is this directory, removes what a range lacks: the registry is
    // shared, and is left as it is. A table the owner writes first while cut over is its object's to hold.
    const written = new Set(first ?? []);
    const ranges = this.options.removes === true && objectKindOfOwner(owner) === 'tenant'
      ? pageRangesOf(tables, { ord: fill.ord, after: fill.after }, page, (t) => this.keyColumns(t)).filter((r) => !written.has(r.table))
      : [];
    const version = page.changes.length > 0 || ranges.length > 0 ? takeMirrorVersion(this.sql) : 0;
    return { version, ranges, ...page };
  }

  /** The owner's page landed: its cursor moves, its claims are due, and it is filled at its end. */
  private acknowledge(run: RunRow, owner: string, startedAt: string, page: Page, parked: number, claims: boolean): { rows: number; filled: boolean } {
    let rows = 0;
    const at = this.iso();
    rows += this.sql.exec(
      `UPDATE ${FILL} SET ord = ?, after = ?, rows = rows + ?, pages = pages + ?, parked = parked + ?, failures = 0, error = NULL, retry_at = NULL,
         filled_at = ?, tables_filled = COALESCE(?, tables_filled) WHERE owner = ?`,
      page.ord, page.after, page.changes.length, page.changes.length > 0 ? 1 : 0, parked, page.done ? at : null,
      page.done ? JSON.stringify({ at: startedAt, fills: tableFillsOf(run.signature) }) : null, owner,
    ).rowsWritten;
    if (claims) rows += this.sql.exec(`INSERT OR IGNORE INTO ${MIRROR_CLAIMS_DUE_TABLE} (owner, since) VALUES (?, ?)`, owner, at).rowsWritten;
    if (page.done) rows += this.sql.exec(`UPDATE ${RUN} SET current = NULL WHERE id = 1 AND run = ?`, run.run).rowsWritten;
    return { rows, filled: page.done };
  }

  /** The object refused the page: recorded on the owner, retried later, and the walk moves on. */
  private refuse(run: RunRow, owner: string, err: unknown): number {
    const error = String((err as Error)?.message ?? err).slice(0, 500);
    return (
      this.sql.exec(
        `UPDATE ${FILL} SET failures = failures + 1, error = ?, retry_at = ? WHERE owner = ?`,
        error, this.iso(this.now() + this.limits.retryMs), owner,
      ).rowsWritten + this.sql.exec(`UPDATE ${RUN} SET current = NULL WHERE id = 1 AND run = ?`, run.run).rowsWritten
    );
  }

  /** One pass: up to `pagesPerPass` pages, each its own read, send and acknowledgement. */
  async pass(): Promise<MirrorBackfillPass> {
    const out: MirrorBackfillPass = {
      pages: 0, rows: 0, filled: 0, failed: 0, claims: false, more: false, nextAt: null, deferred: false, rowsWrittenDirectory: 0, rowsWrittenObjects: 0,
    };
    const { transaction, sender } = this.options;
    for (let i = 0; i < this.limits.pagesPerPass; i++) {
      if (!this.options.quiet()) {
        out.deferred = true;
        out.more = true;
        return out;
      }
      // Read in one transaction: which owner, its page, and the version the page goes with.
      const read = transaction(() => {
        const run = this.ensureRun();
        if (!run || run.phase === 'done') return { run, owner: null, waitUntil: null, page: null, error: null };
        const { owner, waitUntil } = this.nextOwner(run);
        if (!owner) return { run, owner, waitUntil, page: null, error: null };
        try {
          const fill = this.fillRow(owner)!;
          const first = this.options.firstOf?.(owner) ?? null;
          return { run, owner, waitUntil, startedAt: fill.started_at, page: this.readPage(run, owner, fill, first), first, error: null };
        } catch (err) {
          return { run, owner, waitUntil, page: null, error: err };
        }
      });
      if (!read.run || !read.owner) {
        out.more = read.waitUntil !== null;
        out.nextAt = read.waitUntil;
        return out;
      }
      const { run, owner } = read;
      if (read.error !== null || !read.page) {
        out.rowsWrittenDirectory += transaction(() => this.refuse(run, owner, read.error));
        out.failed += 1;
        continue;
      }
      const page = read.page;
      out.rowsWrittenDirectory += page.version > 0 ? 1 : 0; // the version
      let parked = 0;
      let claims = false;
      let cut = false;
      if (page.version > 0) {
        try {
          const applied = await sender.send(owner, {
            version: page.version, changes: page.changes, ...firstFieldsOf('first' in read ? read.first ?? null : null), ...(page.ranges.length > 0 ? { ranges: page.ranges } : {}),
            ...(this.options.removes === true ? { removes: true as const } : {}),
          });
          parked = applied.parked;
          cut = applied.rangesCut === true;
          claims = !!applied.claims && (applied.claims.crossings.length > 0 || applied.claims.releases.length > 0);
          out.rowsWrittenObjects += applied.rowsWritten;
        } catch (err) {
          console.error(`directory backfill: ${owner} refused a page; retried after ${this.limits.retryMs} ms`, err);
          out.rowsWrittenDirectory += transaction(() => this.refuse(run, owner, err));
          out.failed += 1;
          continue;
        }
      }
      // The run may have moved while the page was out (a restore, a switch), or the owner be filled again
      // (`fillAgain`): acknowledge only what it was read for.
      const done = transaction(() => {
        const held = this.runRow();
        const fill = this.fillRow(owner);
        if (!held || held.run !== run.run || !fill || fill.run !== run.run || fill.started_at !== read.startedAt) return null;
        // A range held more than one page removes: the same page again, its cursor where it was.
        if (cut) return { rows: 0, filled: false, again: true as const };
        return this.acknowledge(run, owner, fill.started_at, page, parked, claims);
      });
      if (!done) break;
      out.rowsWrittenDirectory += done.rows;
      if ('again' in done) {
        out.claims ||= claims;
        continue;
      }
      out.pages += page.changes.length > 0 ? 1 : 0;
      out.rows += page.changes.length;
      out.claims ||= claims;
      if (done.filled) out.filled += 1;
    }
    out.more = this.wanted();
    if (out.more) out.nextAt = this.now() + this.limits.pauseMs;
    return out;
  }

  status(): BackfillStatus {
    const run = this.runRow();
    const tables = run ? (JSON.parse(run.tables) as string[]) : this.target().tables;
    const tenants = Number((this.sql.exec(`SELECT COUNT(*) AS n FROM tenants`).one() as { n: number }).n);
    const counts = run
      ? (this.sql.exec(
          `SELECT COUNT(filled_at) AS filled, SUM(CASE WHEN filled_at IS NULL AND failures = 0 THEN 1 ELSE 0 END) AS filling,
                  SUM(CASE WHEN filled_at IS NULL AND failures > 0 THEN 1 ELSE 0 END) AS failing, COALESCE(SUM(rows), 0) AS rows
             FROM ${FILL} WHERE run = ?`,
          run.run,
        ).one() as { filled: number; filling: number | null; failing: number | null; rows: number })
      : { filled: 0, filling: 0, failing: 0, rows: 0 };
    const registry = this.fillRow(REGISTRY_OWNER);
    const failing = run
      ? (this.sql.exec(`SELECT * FROM ${FILL} WHERE run = ? AND filled_at IS NULL AND failures > 0 ORDER BY retry_at, owner LIMIT 20`, run.run).toArray() as unknown as FillRow[])
      : [];
    return {
      enabled: true,
      tables,
      removes: this.options.removes === true,
      run: run?.run ?? null,
      phase: run?.phase ?? null,
      current: run?.current ?? null,
      afterTenant: run?.after_tenant ?? null,
      startedAt: run?.started_at ?? null,
      finishedAt: run?.finished_at ?? null,
      tenants,
      registryFilled: !!run && !!registry && registry.run === run.run && registry.filled_at !== null,
      filled: Number(counts.filled),
      filling: Number(counts.filling ?? 0),
      failing: Number(counts.failing ?? 0),
      rows: Number(counts.rows),
      failingSample: failing.map((r) => this.ownerOf(r, run!)),
    };
  }

  /** A page of owners as the run records them, in owner order after `after`: per tenant, filled or not. */
  owners(query: { after?: string; limit?: number } = {}): BackfillOwner[] {
    const run = this.runRow();
    if (!run) return [];
    const limit = Math.max(1, Math.min(query.limit ?? 100, 500));
    const rows = this.sql.exec(`SELECT * FROM ${FILL} WHERE run = ? AND owner > ? ORDER BY owner LIMIT ?`, run.run, query.after ?? '', limit).toArray() as unknown as FillRow[];
    return rows.map((r) => this.ownerOf(r, run));
  }

  private ownerOf(r: FillRow, run: RunRow): BackfillOwner {
    const tables = this.ownerTables(run, r.owner, r);
    return {
      owner: r.owner, run: Number(r.run), table: r.filled_at === null ? (tables[Number(r.ord)] ?? null) : null, after: r.after,
      rows: Number(r.rows), pages: Number(r.pages), parked: Number(r.parked), failures: Number(r.failures),
      error: r.error, retryAt: r.retry_at, startedAt: r.started_at, filledAt: r.filled_at,
    };
  }
}

/**
 * The directory's backfill as its environment sets it, attached to its mirror: null when
 * `DIRECTORY_BACKFILL` is off or refused, or when there is no mirror (`DIRECTORY_MIRROR` off). Its
 * tables are created only when it is on. Called once, from `ControlPlaneDO`'s constructor.
 */
export function directoryBackfillFor(env: unknown, mirror: DirectoryMirror | null, limits?: Partial<BackfillLimits>): DirectoryBackfill | null {
  let tables: string[];
  try {
    tables = parseDirectoryBackfill(Reflect.get(env as object, 'DIRECTORY_BACKFILL'));
  } catch (err) {
    console.error('directory backfill: DIRECTORY_BACKFILL refused, the backfill stays off:', (err as Error).message);
    return null;
  }
  if (tables.length === 0) return null;
  if (!mirror) {
    console.error('directory backfill: DIRECTORY_BACKFILL is on but the mirror is off (DIRECTORY_MIRROR); nothing is filled');
    return null;
  }
  const { sql, transaction, sender, quiet, now } = mirror.options;
  const removes = parseDirectoryRefillRemove(Reflect.get(env as object, 'DIRECTORY_REFILL_REMOVE'));
  mirror.refillRemoves = removes;
  const backfill = new DirectoryBackfill({
    sql, transaction, sender, quiet, tables, firstOf: (owner) => mirror.firstOf?.(owner) ?? null, ...(limits ? { limits } : {}), ...(now ? { now } : {}),
    removes,
  });
  transaction(() => installBackfillStore(sql));
  mirror.attachBackfill(backfill);
  return backfill;
}
