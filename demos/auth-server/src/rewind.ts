import type { IssuerPoint, IssuerPointReason, IssuerRewindEnded } from '@substrat-run/contracts';
import { WIRE_CLOCK_SKEW_SECONDS, WIRE_ENVELOPE_MAX_LIFETIME_SECONDS } from '@substrat-run/contracts/wire-signing';
import { ulid } from '@substrat-run/kernel';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { erasedSince } from './erasure-mark.js';
import type { SqlExec } from './introspect.js';
import { partitionCount } from './partition-switch.js';
import { settlePlatformRequest } from './platform-requests.js';
import type { Kv, Lists, StoredPoint } from './rewind-keeper.js';
import { SCIM_BAN_REASON } from './scim-store.js';

/**
 * Taking this issuer back to an earlier point of its own storage (amends K-33 and K-71; the
 * protocol is contracts' `issuer-rewind.ts`, the wiring `auth-do.ts`). The provider restores the whole
 * object: tables, key-value storage, everything.
 *
 * **It mends changed rows. It does not bring back deleted people**: a point from before any deletion
 * is refused, since the issuer records only that somebody was deleted, not whether it was meant.
 *
 * **How a rewound issuer knows it is one.** Nothing it writes about the rewind survives the rewind. So
 * the point says it: a note goes in, the bookmark is taken, the note comes out ({@link takeBookmark}).
 * Only restored storage, or a crash in between, leaves a note at a start, and the keeper
 * (`rewind-keeper.ts`) tells the two apart. Until {@link endEverything} the issuer stays closed.
 *
 * Bookkeeping is in key-value storage under `rewind:`, so an export carries none of it.
 */
export const NOTE = 'rewind:note';
const POINTS = 'rewind:points';
const SCHEMA = 'rewind:schema';
export const CLOSED_AT = 'rewind:closed-at';
export const ENDED = 'rewind:ended';
/** The rewind asked for last, in the storage it leaves behind: still there, the issuer did not go back. */
export const ASKED = 'rewind:asked';

export interface Note {
  pointId: string;
}

/** How far back the provider holds an object's history. */
export const POINT_HORIZON_MS = 30 * 24 * 3_600_000;
/** An issuer in use records a point this often. */
export const DAILY_POINT_MS = 24 * 3_600_000;
const KEEP_POINTS = 60;
/**
 * How long a rewound issuer stays closed at least: the longest a signed platform call accepted before
 * the rewind could be sent again. The storage that remembered its number is gone.
 */
export const CLOSED_AT_LEAST_MS = (WIRE_ENVELOPE_MAX_LIFETIME_SECONDS + 2 * WIRE_CLOCK_SKEW_SECONDS) * 1000;

/** The provider's calls, on a SQLite-backed object in production. A local run carries them and throws from them. */
export interface PointInTime {
  current(): Promise<string>;
  /** Armed now, done by the next start. */
  restore(bookmark: string): Promise<unknown>;
}

export interface RewindStorage {
  sql: SqlExec;
  kv: Kv;
  sync(): Promise<void>;
  transactionSync<T>(fn: () => T): T;
}

const horizon = (now: number): string => new Date(now - POINT_HORIZON_MS).toISOString();
export const ownPoints = (kv: Kv): StoredPoint[] => kv.get<StoredPoint[]>(POINTS) ?? [];

/**
 * The storage's bookmark, with `pointId`'s note in it when `noted`. The time is read before the
 * bookmark, so whatever is not in it is later. `sync` puts the note in storage before the bookmark is
 * asked for; without it, its write and its deletion could be one.
 */
export async function takeBookmark(storage: RewindStorage, pit: PointInTime, reason: IssuerPointReason, noted: boolean, now: () => number): Promise<StoredPoint> {
  const id = ulid();
  const takenAt = new Date(now()).toISOString();
  if (noted) storage.kv.put(NOTE, { pointId: id } satisfies Note);
  try {
    await storage.sync();
    return { id, takenAt, reason, bookmark: await pit.current() };
  } finally {
    if (noted) storage.kv.delete(NOTE);
  }
}

export function keepPoint(kv: Kv, point: StoredPoint, now: number): void {
  kv.put(POINTS, [point, ...ownPoints(kv).filter((p) => p.takenAt >= horizon(now))].slice(0, KEEP_POINTS));
}
export const undoHorizon = horizon;

/** Why the issuer cannot go back to `point`, or null. No caller may override it. */
export function refusalOf(sql: SqlExec, point: Pick<StoredPoint, 'takenAt'>, now: number): string | null {
  if (partitionCount(sql) !== undefined) return 'the people of this issuer are in partitions, which cannot go back together';
  if (point.takenAt < horizon(now)) return 'it is more than 30 days old';
  return erasedSince(sql, point.takenAt);
}

export const publicPoint = (sql: SqlExec, point: StoredPoint, now: number): IssuerPoint => ({
  id: point.id, takenAt: point.takenAt, reason: point.reason, refusal: refusalOf(sql, point, now),
});

let schemaDigest: Promise<string> | undefined;
const digest = (): Promise<string> =>
  (schemaDigest ??= crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(SCHEMA_STATEMENTS)))
    .then((bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')));

/** The schema's digest when this start is about to change the tables of an issuer that has some, else undefined. */
export async function schemaMoved({ sql, kv }: Pick<RewindStorage, 'sql' | 'kv'>): Promise<{ to: string; holdsData: boolean } | undefined> {
  const to = await digest();
  if (kv.get<string>(SCHEMA) === to) return undefined;
  return { to, holdsData: sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'config'").toArray().length > 0 };
}
export const noteSchema = (kv: Kv, to: string): void => kv.put(SCHEMA, to);

/**
 * From here to the restart nothing this storage would lose in silence is accepted: a deletion, a
 * shut-out, a change of role or a used proof fails, and its caller is told so. A request that was
 * under way before the issuer closed is what these are for. The storage they are in is the one left
 * behind; where the rewind does not go through, and at every start, {@link unlock} takes them away.
 */
const LOCKS = {
  rewind_no_delete: 'BEFORE DELETE ON user',
  rewind_no_change: 'BEFORE UPDATE OF banned, ban_expires, role ON user',
  rewind_no_proof: 'BEFORE INSERT ON oauth_client_assertion',
};
export function lock(sql: SqlExec): void {
  for (const [name, when] of Object.entries(LOCKS)) {
    sql.exec(`CREATE TRIGGER IF NOT EXISTS ${name} ${when} BEGIN SELECT RAISE(ABORT, 'the issuer is being taken back to an earlier point'); END`);
  }
}
export function unlock(sql: SqlExec): void {
  for (const name of Object.keys(LOCKS)) sql.exec(`DROP TRIGGER IF EXISTS ${name}`);
}

const administrators = (sql: SqlExec): string[] =>
  sql.exec("SELECT id FROM user WHERE ',' || role || ',' LIKE '%,admin,%' ORDER BY id").toArray().map((r) => String(r.id));
/** Shut out at `now`: a ban whose time has passed is none. */
const shutOut = (sql: SqlExec, now: number): Lists['shutOut'] =>
  sql.exec('SELECT id, ban_expires, ban_reason FROM user WHERE banned = 1 AND (ban_expires IS NULL OR ban_expires > ?) ORDER BY id', now).toArray()
    .map((r) => [String(r.id), r.ban_expires === null ? null : Number(r.ban_expires), r.ban_reason === SCIM_BAN_REASON]);

export const readLists = (sql: SqlExec, now: number): Lists => ({
  shutOut: shutOut(sql, now),
  administrators: administrators(sql),
  proofs: sql.exec('SELECT id, expires_at FROM oauth_client_assertion WHERE expires_at > ?', now).toArray().map((r) => [String(r.id), Number(r.expires_at)]),
});

/** What a ban says when the storage it was made in, and so its own reason, is gone. No person's words. */
const SHUT_OUT_AGAIN = 'Shut out before this issuer was taken back to an earlier point';

/**
 * Make rewound storage safe to open, all of it or nothing: every sign-in it brought back ends, what it
 * would mail or tell an app again is cancelled and its text cleared, whoever was shut out is shut out
 * again, and used proofs are used. The note goes with it, so the issuer is open exactly when this is done.
 */
export function endEverything(storage: RewindStorage, lists: Lists, rewindIds: string[], now: number): IssuerRewindEnded {
  const { sql, kv } = storage;
  return storage.transactionSync(() => {
    const count = (statement: string) => sql.exec(`${statement} RETURNING 1`).toArray().length;
    // An access token references its refresh token, so it goes first. `verification` holds the codes, the
    // reset and invitation links, and sign-ins under way.
    const tokens = count('DELETE FROM oauth_access_token') + count('DELETE FROM oauth_refresh_token');
    const signInsEnded = tokens + count('DELETE FROM session') + count('DELETE FROM verification');

    const waiting = sql.exec("SELECT id FROM platform_request WHERE status = 'pending'").toArray();
    for (const { id } of waiting) {
      settlePlatformRequest(sql, String(id), { status: 'failed', lastError: 'cancelled: this issuer was taken back to an earlier point' }, new Date(now));
    }
    sql.exec('DELETE FROM waiting_logout');
    sql.exec('DELETE FROM place_member_drop');

    const before = new Set(lists.shutOut.map(([id]) => id));
    const shutOutByRewind = shutOut(sql, now).map(([id]) => id).filter((id) => !before.has(id));
    let shutOutAgain = 0;
    for (const [id, expires, scim] of lists.shutOut) {
      // An id unknown at the point matches nobody. A reason SCIM would take for its own is not left on another's.
      shutOutAgain += sql.exec(
        `UPDATE user SET banned = 1, ban_expires = ?1,
            ban_reason = CASE WHEN ?2 = 1 THEN ?3 WHEN banned = 1 AND ban_reason IS NOT ?3 AND ban_reason IS NOT NULL THEN ban_reason ELSE ?4 END
          WHERE id = ?5 RETURNING 1`,
        expires, scim ? 1 : 0, SCIM_BAN_REASON, SHUT_OUT_AGAIN, id,
      ).toArray().length;
    }
    for (const [id, expires] of lists.proofs) sql.exec('INSERT OR IGNORE INTO oauth_client_assertion (id, expires_at) VALUES (?, ?)', id, expires);

    const are = administrators(sql);
    const were = new Set(lists.administrators);
    const report: IssuerRewindEnded = {
      rewindIds,
      endedAt: new Date(now).toISOString(),
      signInsEnded,
      mailCancelled: waiting.length,
      shutOutAgain,
      administratorsReturned: are.filter((id) => !were.has(id)),
      administratorsLost: lists.administrators.filter((id) => !are.includes(id)),
      shutOutByRewind,
    };
    kv.put(ENDED, report);
    kv.delete(CLOSED_AT);
    kv.delete(NOTE);
    return report;
  });
}
