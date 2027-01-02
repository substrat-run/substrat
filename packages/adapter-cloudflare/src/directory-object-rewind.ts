/**
 * Point-in-time restore of a directory object, the first recovery tool (D-78, rfc/tenant-scale.md §13).
 * A SQLite-backed Durable Object can be restored in place to any point in the past 30 days, and the
 * restore can be undone. This is that restore for the registry and each tenant's directory object
 * (K-68), on the rule a scope's rewind keeps (K-33, `ScopeDO.rewindToBookmark`):
 *
 * - **a bookmark before the object's own schema changes.** With the switch on, an object whose table
 *   statements differ from the ones it last built (a deploy that adds a table or a column) records the
 *   bookmark of its storage as it was, before it runs them. A fresh object has nothing to keep.
 * - **a rewind is a staff action, audited before it acts and time-boxed.** Without `force` the target
 *   must be a bookmark this object recorded, younger than 24 hours: the backout window where "nothing
 *   happened since" is plausible. `force` admits any bookmark Cloudflare still holds. The audit row is
 *   the directory's (`ControlPlaneDO.rewindDirectoryObject`).
 * - **a time is only approximately a point.** Cloudflare gives a bookmark "approximately" at a time, in no
 *   stated direction, and nothing reads back the time a bookmark stands for. Bookmarks do compare as strings
 *   in time order: the read for a time (`listDirectoryObjectBookmarks` with `at`) shows the answer and the
 *   recorded bookmarks it sorts before. Until it is understood how far before the time the answer can lie, a
 *   rewind to a time is held, and the rewind names the bookmark that read showed.
 * - **it can be undone.** The answer carries the bookmark of the storage just before the restore; a
 *   forced rewind to it undoes the rewind.
 *
 * The restore completes on restart: the object answers, then aborts, and its next call finds its storage
 * as it was. Everything in the object rewinds together: its rows, the split's bookkeeping (versions,
 * parked changes, the owed ledger), and its export state (D-78's export), whose next write exports again.
 * What the rewind does not do is reconcile with the directory: what the directory wrote to the object
 * since the point is missing from it until the mirror sends it again, and the comparison (K-68 step 3d)
 * reports it. That is why the directory refuses, without `force`, the rewind of a tenant cut over.
 *
 * Bookmarks are off by default: without the switch, no object records one or builds the table. The
 * rewind itself needs no switch, but without a recorded bookmark only a forced one is admitted.
 */
import { tableExists } from './table-exists.js';

/** The prefix of a refusal, so the directory can tell a refusal from a failure across the hop. */
export const DIRECTORY_OBJECT_REWIND_REFUSED = 'directory object rewind refused: ';
/** Until it is understood how far before a time Cloudflare's bookmark for it can lie, a rewind names a bookmark. */
export const DIRECTORY_OBJECT_REWIND_TIME_HELD =
  'a rewind to a time is held: Cloudflare gives a bookmark only approximately at a time, and it can lie earlier. Read the bookmarks with this time, compare, and rewind to a bookmark';
/** Without `force`: how old a recorded bookmark may be (a scope's rewind keeps the same window). */
export const DIRECTORY_OBJECT_REWIND_WINDOW_MS = 24 * 3_600_000;
/** How far back Cloudflare holds a SQLite object's history. */
const PITR_HORIZON_MS = 30 * 24 * 3_600_000;
/** Recorded bookmarks kept per object; the oldest go first. */
const KEEP_BOOKMARKS = 50;

const BOOKMARKS = '_substrat_directory_bookmarks';
const SCHEMA = '_substrat_directory_schema';

const BOOKMARK_DDL = [
  `CREATE TABLE IF NOT EXISTS ${BOOKMARKS} (
    bookmark  TEXT PRIMARY KEY,
    taken_at  TEXT NOT NULL,
    reason    TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA} (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    digest  TEXT NOT NULL,
    at      TEXT NOT NULL
  )`,
];

/** Whether the deployment has switched bookmarks on. */
export const directoryObjectBookmarksOn = (env: unknown): boolean =>
  Reflect.get((env ?? {}) as object, 'DIRECTORY_OBJECT_BOOKMARKS') === 'on';

/** The point-in-time calls a SQLite-backed object's storage carries on the production plane. */
interface PitrStorage {
  getCurrentBookmark?: () => Promise<string>;
  getBookmarkForTime?: (timestamp: number | Date) => Promise<string>;
  onNextSessionRestoreBookmark?: (bookmark: string) => Promise<string>;
}

export const pitrOf = (storage: DurableObjectStorage): PitrStorage => storage as unknown as PitrStorage;

/** The digest of the statements an object builds its schema with. */
export async function schemaDigestOf(statements: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(statements)));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}


/**
 * Before the object builds its schema: the bookmark of its storage as it is, when the statements it is
 * about to run differ from those it last built and it holds anything; null otherwise (a fresh object,
 * an unchanged schema, or a host without point-in-time recovery). Reads only.
 */
export async function bookmarkBeforeSchema(storage: DurableObjectStorage, digest: string): Promise<string | null> {
  const sql = storage.sql;
  const holdsAnything =
    sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*' LIMIT 1`).toArray().length > 0;
  if (!holdsAnything) return null;
  const stored = tableExists(sql, SCHEMA) ? (sql.exec(`SELECT digest FROM ${SCHEMA} WHERE id = 1`).toArray()[0]?.digest as string | undefined) : undefined;
  if (stored === digest) return null;
  const pitr = pitrOf(storage);
  if (typeof pitr.getCurrentBookmark !== 'function') return null;
  return pitr.getCurrentBookmark();
}

/** In the schema's own transaction: the digest built, and the bookmark taken before it, when one was. */
export function recordDirectorySchema(sql: SqlStorage, digest: string, bookmark: string | null, nowIso: string): void {
  for (const stmt of BOOKMARK_DDL) sql.exec(stmt);
  sql.exec(`INSERT INTO _substrat_directory_schema (id, digest, at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET digest = excluded.digest, at = excluded.at`, digest, nowIso);
  if (bookmark === null) return;
  sql.exec(`INSERT OR IGNORE INTO _substrat_directory_bookmarks (bookmark, taken_at, reason) VALUES (?, ?, 'schema')`, bookmark, nowIso);
  sql.exec(
    `DELETE FROM ${BOOKMARKS} WHERE bookmark NOT IN (SELECT bookmark FROM ${BOOKMARKS} ORDER BY taken_at DESC LIMIT ?)`,
    KEEP_BOOKMARKS,
  );
}

export interface DirectoryObjectBookmark {
  bookmark: string;
  takenAt: string;
  /** Why it was taken: `schema`, before the object's own schema changed. */
  reason: string;
}

export interface DirectoryObjectBookmarks {
  /** Newest first. Empty where bookmarks were never switched on. */
  recorded: DirectoryObjectBookmark[];
  /** The storage's bookmark now, or null on a host without point-in-time recovery. */
  current: string | null;
}

/** The storage's bookmark now, or null on a host without point-in-time recovery. */
export const currentBookmark = async (storage: DurableObjectStorage): Promise<string | null> => {
  const pitr = pitrOf(storage);
  return typeof pitr.getCurrentBookmark === 'function' ? pitr.getCurrentBookmark() : null;
};

const recordedIn = (sql: SqlStorage): DirectoryObjectBookmark[] =>
  tableExists(sql, BOOKMARKS)
    ? (sql.exec(`SELECT bookmark, taken_at, reason FROM ${BOOKMARKS} ORDER BY taken_at DESC`).toArray() as { bookmark: string; taken_at: string; reason: string }[])
        .map((r) => ({ bookmark: r.bookmark, takenAt: r.taken_at, reason: r.reason }))
    : [];

/**
 * What Cloudflare answers for a time, without restoring anything. It promises a bookmark only "approximately"
 * at the time, in no stated direction, and the platform cannot read the time a bookmark stands for. What it can
 * say: bookmarks compare as strings in time order, so an answer that sorts before a bookmark this object
 * recorded at or before the time lies earlier than that recording, and a rewind to it also discards what was
 * written between them.
 */
export interface DirectoryObjectBookmarkForTime {
  at: string;
  bookmark: string;
  /** Bookmarks this object recorded at or before `at` that the answer sorts before, newest first. */
  earlierThanRecorded: DirectoryObjectBookmark[];
}

export async function listDirectoryObjectBookmarks(
  storage: DurableObjectStorage,
  at?: string,
  nowMs = Date.now(),
): Promise<DirectoryObjectBookmarks & { forTime?: DirectoryObjectBookmarkForTime }> {
  const recorded = recordedIn(storage.sql);
  const current = await currentBookmark(storage);
  if (at === undefined) return { recorded, current };
  const pitr = pitrOf(storage);
  if (typeof pitr.getBookmarkForTime !== 'function') refuse(NOT_AVAILABLE);
  const t = timeOf(at, nowMs);
  const bookmark = await pitrCall(() => pitr.getBookmarkForTime!(t));
  return { recorded, current, forTime: { at, bookmark, earlierThanRecorded: earlierThan(bookmark, t, recorded) } };
}

/** The recorded bookmarks taken at or before `t` that `bookmark` sorts before (Cloudflare: lexical order is time order). */
const earlierThan = (bookmark: string, t: number, recorded: DirectoryObjectBookmark[]): DirectoryObjectBookmark[] =>
  recorded.filter((r) => Date.parse(r.takenAt) <= t && bookmark < r.bookmark);

const NOT_AVAILABLE = 'point-in-time recovery is not available on this host (it is production-plane only)';

/** workerd carries the calls and throws from them: that is the same "not here" as their absence. */
async function pitrCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof Error && err.message.includes('does not implement point-in-time recovery')) refuse(NOT_AVAILABLE);
    throw err;
  }
}

/** A time a rewind or the read for one names: parsed, not in the future, within the 30 days Cloudflare holds. */
function timeOf(at: string, nowMs: number): number {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) refuse(`${at} is not a time`);
  if (t > nowMs) refuse('the time is in the future');
  if (nowMs - t > PITR_HORIZON_MS) refuse('the time is older than the 30 days point-in-time recovery holds');
  return t;
}

/** A rewind's target: a bookmark, or (forced only) a time. */
export interface DirectoryObjectRewindInput {
  bookmark?: string;
  /** ISO 8601. Admitted with `force` only: a time is not a bookmark the object recorded. */
  at?: string;
  force?: boolean;
}

export interface DirectoryObjectRewound {
  /** The bookmark the storage is restored to on restart. */
  rewindingTo: string;
  /**
   * When this object recorded `rewindingTo`, the one time the platform knows a bookmark stands for; null for
   * any other bookmark, Cloudflare's answer for a time included, whose time is "approximately" the one asked.
   */
  recordedAt?: string | null;
  /** The storage just before the restore: a forced rewind to it undoes this one. */
  undo: string;
  /**
   * The object's instance that answered (a random id it took when it started): the restore lands when
   * it restarts, so an answer carrying this id came from the storage as it was before the restore.
   */
  session?: string;
  /**
   * A tenant's object: its owed ledger when the rewind was armed (K-68 step 3e). `seq` is the last number
   * it gave an owed write; `unapplied` the owed writes numbered above what the directory had applied,
   * which the restore takes out of the object unless the point still holds them.
   */
  ledger?: { seq: number; unapplied: number };
}

function refuse(why: string): never {
  throw new Error(`${DIRECTORY_OBJECT_REWIND_REFUSED}${why}`);
}

/**
 * Judge the target, arm the restore, and schedule the abort that completes it. Refusals throw with
 * `DIRECTORY_OBJECT_REWIND_REFUSED` and arm nothing.
 *
 * #37: subject-key tombstones, erasure epochs and owed erasures are decided by the directory, not this object;
 * this rewind holds them across it before any of those families moves here.
 */
export async function rewindDirectoryObjectStorage(
  ctx: DurableObjectState,
  input: DirectoryObjectRewindInput,
  nowMs: number,
): Promise<DirectoryObjectRewound> {
  const pitr = pitrOf(ctx.storage);
  if (typeof pitr.onNextSessionRestoreBookmark !== 'function' || typeof pitr.getBookmarkForTime !== 'function') refuse(NOT_AVAILABLE);
  if ((input.bookmark === undefined) === (input.at === undefined)) refuse('name exactly one of a bookmark or a time');
  const recorded = recordedIn(ctx.storage.sql);
  const bookmark = input.bookmark;
  if (input.at !== undefined) {
    if (!input.force) refuse('a time is not a bookmark this object recorded: rewinding to one needs force');
    timeOf(input.at, nowMs);
    // Held until it is understood how far before the time Cloudflare's answer can lie (the read shows it).
    refuse(DIRECTORY_OBJECT_REWIND_TIME_HELD);
  } else if (!input.force) {
    const row = recorded.find((r) => r.bookmark === bookmark);
    if (!row) refuse('not a bookmark this object recorded before a schema change (force admits any bookmark Cloudflare holds)');
    const age = nowMs - Date.parse(row!.takenAt);
    if (age > DIRECTORY_OBJECT_REWIND_WINDOW_MS) {
      refuse(`the bookmark is ${Math.round(age / 3_600_000)}h old, and rewinding discards every write since it: force if that loss is intended`);
    }
  }
  const undo = await pitrCall(() => pitr.onNextSessionRestoreBookmark!(bookmark!));
  // Answer first, then restart to complete the restore: an immediate abort would take the answer with it.
  setTimeout(() => ctx.abort(), 100);
  return { rewindingTo: bookmark!, recordedAt: recorded.find((r) => r.bookmark === bookmark)?.takenAt ?? null, undo };
}
