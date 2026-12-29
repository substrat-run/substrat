import {
  DEFAULT_PLATFORM_REQUEST_HISTORY_LIMIT,
  DELIVER_LOGOUT_KIND,
  SEND_EMAIL_KIND,
  platformRequest,
  type PlatformRequestEntry,
  type PlatformRequestFailure,
  type PlatformRequestFilter,
  type PlatformRequestStatus,
} from '@substrat-run/contracts';
import { CLEARED_EMAIL_MARKER, clearedIntentPayload, MAIL_PERSON_DAYS, settledMailWithoutPerson, ulid } from '@substrat-run/kernel';
import type { SqlExec } from './introspect.js';

/**
 * What this issuer asks of the platform, by writing (#3374, decision (e)).
 *
 * auth-server runs no kernel scope host, so it had no `_substrat_platform_requests` to write an
 * intent to, and its mail went up to the control plane's relay with the credential every pushed
 * script shares. This is its own journal instead: a `platform_request` table in the issuer's
 * SQLite with the kernel table's columns, read and settled by the platform's ordinary drain over
 * the same `/internal/platform-requests` wire a kernel scope answers (`routes.ts`). Nothing here
 * calls anybody; who is asking is the issuer the drain read the row out of.
 *
 * The rules are the kernel's, so the drain cannot tell the two apart:
 *
 *  - **Pending, oldest first** is the drain's read; **newest first, bounded** is the journal's.
 *  - **A settle is a compare-and-set on `pending`**, counts one attempt, and stamps
 *    `settled_at` once the row is over. A repeated settle changes nothing.
 *  - **Every send-email row loses its message, and every
 *    deliver-logout row its token,** in the same statement batch that moves it out of `pending`
 *    (#3568), by the kernel's own `clearedIntentPayload`, so the reset link, the code or the token
 *    it carried stays at rest only while the request is pending.
 *  - **No outcome event.** The drain hands one to every settle that ends a send; a kernel scope
 *    writes it to its outbox, and this issuer has no outbox and no consumer for it. It is
 *    dropped, as a vertical-host that predates the field drops it, and the outcome stays on
 *    the row.
 *
 * Three bounds of its own, all on write:
 *
 *  - **{@link MAX_PENDING_ISSUER_REQUESTS} pending.** Above it a send is refused, as the relay
 *    refused one when the control plane could not take it. Not the kernel's 32: an issuer's mail
 *    is a person waiting on a sign-in, and its senders are many people at once rather than one
 *    operation's loop. The bound is against an unbounded table when the drain is not running,
 *    never a delivery policy. A logout for an app (`app-logouts.ts`) is counted apart, up to
 *    {@link MAX_PENDING_LOGOUTS}: an app that is down keeps its rows pending for a day, and they
 *    must never be why a person's mail is refused. One past that waits in a table of its own.
 *  - **Settled rows are kept {@link SETTLED_RETENTION_DAYS} days**, then pruned on the next write,
 *    a bounded batch at a time, as the sign-in log prunes itself.
 *  - **A settled mail keeps the address it was sent to, and why it was refused, for
 *    `MAIL_PERSON_DAYS`**, which is what the journal needs to explain a recent failure. Then the object's
 *    own alarm, or a settle once an hour at most, clears both, a bounded batch at a time
 *    ({@link clearDueRecipients}), with the kernel's own `settledMailWithoutPerson`.
 *    The settle writes that time into the payload's mark (`personUntil`). Mail settled before it did has
 *    none: it is only counted until `CLEAR_STORED_MAIL` is `on` ({@link settledBefore}).
 */

/** The `kind` the issuer's mail is written as — the drain's existing `send-email` handler sends it. */
export { SEND_EMAIL_KIND } from '@substrat-run/contracts';

/** The most pending intents, logouts aside, the issuer holds before it refuses another (see the header). */
export const MAX_PENDING_ISSUER_REQUESTS = 256;
/** The most pending `deliver-logout` requests, beside those. */
export const MAX_PENDING_LOGOUTS = 200;
/** How long a settled intent is kept before the next write prunes it. */
export const SETTLED_RETENTION_DAYS = 30;
/** Rows one write prunes at most, so a write never pays for a backlog. */
const PRUNE_BATCH = 100;

/** Who asked, on every row: the issuer itself, never a person (`requestedBy`). */
export const ISSUER_REQUESTER = { system: 'auth-server' } as const;

/** Refused because as many as may wait (`limit`) are already pending. */
export class PlatformRequestsFull extends Error {
  constructor(limit: number) {
    super(`the issuer already has ${limit} requests waiting for the platform; nothing was written`);
    this.name = 'PlatformRequestsFull';
  }
}

/**
 * Write one intent and return its id. Refuses at {@link MAX_PENDING_ISSUER_REQUESTS}, or for a
 * logout at {@link MAX_PENDING_LOGOUTS}, neither counting the other's. The
 * settled-row prune runs after the insert, so it can never take the row just written.
 */
export function enqueuePlatformRequest(sql: SqlExec, input: { kind: string; payload: unknown }, now: Date): string {
  const logout = input.kind === DELIVER_LOGOUT_KIND;
  const limit = logout ? MAX_PENDING_LOGOUTS : MAX_PENDING_ISSUER_REQUESTS;
  const pending = Number(
    sql
      .exec(`SELECT count(*) AS n FROM platform_request WHERE status = 'pending' AND (kind = ?) = ?`, DELIVER_LOGOUT_KIND, logout ? 1 : 0)
      .toArray()[0]?.n ?? 0,
  );
  if (pending >= limit) throw new PlatformRequestsFull(limit);
  const id = ulid();
  sql.exec(
    `INSERT INTO platform_request (id, kind, payload, status, attempts, requested_at) VALUES (?, ?, ?, 'pending', 0, ?)`,
    id,
    input.kind,
    JSON.stringify(input.payload),
    now.toISOString(),
  );
  const cut = new Date(now.getTime() - SETTLED_RETENTION_DAYS * 24 * 60 * 60_000).toISOString();
  sql.exec(
    `DELETE FROM platform_request WHERE id IN (
       SELECT id FROM platform_request WHERE status != 'pending' AND settled_at < ? ORDER BY requested_at LIMIT ?)`,
    cut,
    PRUNE_BATCH,
  );
  return id;
}

/** When a settled mail's address goes, as its settle marked it. NULL where it did not, or the payload is not JSON. */
const PERSON_UNTIL = `CASE WHEN json_valid(payload) THEN json_extract(payload, '$.${CLEARED_EMAIL_MARKER}.personUntil') END`;
/** A mail settled before a settle marked it, that still names who it was to. */
const STORED = `kind = ? AND status != 'pending' AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.to') END IS NOT NULL
  AND ${PERSON_UNTIL} IS NULL`;

interface MailRow {
  id: string;
  kind: string;
  payload: string;
  last_error: string | null;
  result: string | null;
  settled_at: string;
}
const MAIL_ROW = 'id, kind, payload, last_error, result, settled_at';

const personUntil = (settledAt: string): string => new Date(Date.parse(settledAt) + MAIL_PERSON_DAYS * 24 * 60 * 60_000).toISOString();

/** A cleared mail's payload with the time its address goes in the mark, which is taken with the address. */
function withPersonUntil(cleared: string, until: string): string {
  const mail = JSON.parse(cleared) as Record<string, unknown>;
  return JSON.stringify({ ...mail, [CLEARED_EMAIL_MARKER]: { ...(mail[CLEARED_EMAIL_MARKER] as Record<string, unknown>), personUntil: until } });
}

/** A payload without its mark's time: the time goes with the address, also where clearing changed nothing else. */
function withoutPersonUntil(payload: string): string {
  let mail: unknown;
  try {
    mail = JSON.parse(payload);
  } catch {
    return payload;
  }
  if (typeof mail !== 'object' || mail === null || Array.isArray(mail)) return payload;
  const mark = (mail as Record<string, unknown>)[CLEARED_EMAIL_MARKER];
  if (typeof mark !== 'object' || mark === null || !('personUntil' in mark)) return payload;
  const { personUntil: _gone, ...rest } = mark as Record<string, unknown>;
  return JSON.stringify({ ...(mail as Record<string, unknown>), [CLEARED_EMAIL_MARKER]: rest });
}

function clearPerson(sql: SqlExec, row: MailRow, at: string): void {
  const left = settledMailWithoutPerson(row, at);
  sql.exec(
    `UPDATE platform_request SET payload = ?, last_error = ?, result = ? WHERE id = ? AND status != 'pending'`,
    withoutPersonUntil(left.payload),
    left.last_error,
    left.result,
    row.id,
  );
}

/** How often a settle looks for mail whose address is due, at most: each look reads the whole table. */
export const MAIL_CLEAR_INTERVAL_MS = 60 * 60_000;

/**
 * The address and the refusal's reason of mail whose marked time has passed, a bounded batch. Each call reads the
 * whole table (a marked time is inside the payload, so no index holds it), so it runs on the object's own alarm and
 * at most once {@link MAIL_CLEAR_INTERVAL_MS} after a settle, never on a write. Answers when it is next needed: now
 * when the batch was full, else the earliest marked time still to come, or null when no mail has one. Run it in a
 * transaction.
 */
export function clearDueRecipients(sql: SqlExec, now: Date): number | null {
  const at = now.toISOString();
  const rows = sql
    .exec(`SELECT ${MAIL_ROW} FROM platform_request WHERE kind = ? AND status != 'pending' AND ${PERSON_UNTIL} <= ? ORDER BY settled_at LIMIT ?`, SEND_EMAIL_KIND, at, PRUNE_BATCH)
    .toArray() as unknown as MailRow[];
  for (const row of rows) clearPerson(sql, row, at);
  if (rows.length === PRUNE_BATCH) return now.getTime();
  // A cleared mail's mark holds no time any more, so only what is still to come is left.
  const next = sql.exec(`SELECT min(${PERSON_UNTIL}) AS at FROM platform_request WHERE kind = ? AND status != 'pending'`, SEND_EMAIL_KIND).toArray()[0]?.at;
  if (typeof next !== 'string') return null;
  const when = Date.parse(next);
  // A mark that holds no time (a hand-written or restored row) asks for no alarm: no look could ever clear it.
  if (Number.isNaN(when)) return null;
  // A time that has passed (one no clear took off) never asks for the alarm at once again.
  return when <= now.getTime() ? now.getTime() + MAIL_CLEAR_INTERVAL_MS : when;
}

/** The platform's own setting, by the same name and meaning: exactly `on` clears stored mail, anything else counts it. */
export const clearsStoredMail = (setting: unknown): boolean => setting === 'on';

/**
 * Mail settled before a settle marked it: count it, or with `clear` do for a bounded batch what a settle and its
 * {@link MAIL_PERSON_DAYS} days do. Answers how much there was before this did anything, and one line says it: the
 * count and the oldest, never an address. No row here is older than {@link SETTLED_RETENTION_DAYS}, so what is only
 * counted goes with its row by then. Run it in a transaction.
 */
export function settledBefore(sql: SqlExec, now: Date, scopeId: string, clear: boolean): number {
  const found = sql.exec(`SELECT count(*) AS n, min(settled_at) AS oldest FROM platform_request WHERE ${STORED}`, SEND_EMAIL_KIND).toArray()[0];
  const mails = Number(found?.n ?? 0);
  console.log(JSON.stringify({ substrat: 'issuer-settled-mail', scopeId, mode: clear ? 'clear' : 'count', mails, oldest: found?.oldest ?? null }));
  if (!clear || mails === 0) return mails;
  const at = now.toISOString();
  const rows = sql.exec(`SELECT ${MAIL_ROW} FROM platform_request WHERE ${STORED} ORDER BY settled_at LIMIT ?`, SEND_EMAIL_KIND, PRUNE_BATCH).toArray() as unknown as MailRow[];
  for (const row of rows) {
    const until = personUntil(row.settled_at);
    if (until <= at) clearPerson(sql, row, at);
    else sql.exec(`UPDATE platform_request SET payload = ? WHERE id = ? AND status != 'pending'`, withPersonUntil(clearedIntentPayload(row.kind, row.payload, at) ?? row.payload, until), row.id);
  }
  return mails;
}

const COLUMNS = 'id, kind, payload, status, attempts, last_error, last_failure, result, requested_at, settled_at';

/** One stored row, read tolerantly (#1588, #1637): a bad column is named, never thrown for the list. */
function entryOf(row: Record<string, unknown>): PlatformRequestEntry {
  const bad: string[] = [];
  const json = (column: string): unknown => {
    const raw = row[column];
    if (raw == null) return null;
    try {
      return JSON.parse(String(raw));
    } catch {
      bad.push(column);
      return null;
    }
  };
  const candidate = {
    id: row.id,
    kind: row.kind,
    payload: json('payload'),
    requestedBy: ISSUER_REQUESTER,
    impersonation: null,
    status: row.status,
    attempts: typeof row.attempts === 'number' ? row.attempts : Number(row.attempts),
    lastError: row.last_error ?? null,
    failure: json('last_failure') as PlatformRequestFailure | null,
    result: json('result'),
    requestedAt: row.requested_at,
    settledAt: row.settled_at ?? null,
  };
  const parsed = platformRequest.safeParse(bad.length ? { ...candidate, decodeError: `undecodable: ${bad.join(', ')}` } : candidate);
  if (parsed.success) return parsed.data;
  const text = (v: unknown): string | null => (v == null ? null : String(v));
  return {
    undecodable: true,
    id: text(row.id),
    kind: text(row.kind),
    status: text(row.status),
    attempts: text(row.attempts),
    requestedAt: text(row.requested_at),
    decodeError: parsed.error.issues.map((i) => i.path.join('.') || 'row').join(', ') || 'row',
  };
}

/** The drain's read: every pending intent, oldest first. Bounded by the pending caps. */
export function pendingPlatformRequests(sql: SqlExec): PlatformRequestEntry[] {
  return sql
    .exec(`SELECT ${COLUMNS} FROM platform_request WHERE status = 'pending' ORDER BY id`)
    .toArray()
    .map(entryOf);
}

/** The journal: whatever became of each intent, newest first, a recency window. */
export function platformRequestHistory(sql: SqlExec, filter: PlatformRequestFilter = {}): PlatformRequestEntry[] {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (filter.kind) {
    where.push('kind = ?');
    binds.push(filter.kind);
  }
  if (filter.status) {
    where.push('status = ?');
    binds.push(filter.status);
  }
  binds.push(filter.limit ?? DEFAULT_PLATFORM_REQUEST_HISTORY_LIMIT);
  return sql
    .exec(
      `SELECT ${COLUMNS} FROM platform_request ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
      ...binds,
    )
    .toArray()
    .map(entryOf);
}

export interface IssuerSettle {
  status: PlatformRequestStatus;
  result?: unknown;
  lastError?: string | null;
  failure?: PlatformRequestFailure | null;
}

/**
 * Journal the drain's outcome, as the kernel's `settlePlatformRequestIn` does: only a row still
 * `pending` moves, one attempt is counted, and the settle that ends a request clears what it carried
 * (`clearedIntentPayload`). Run it in one transaction (the DO's `transactionSync`). Answers whether a row moved.
 */
export function settlePlatformRequest(sql: SqlExec, id: string, outcome: IssuerSettle, now: Date): boolean {
  const at = now.toISOString();
  const moved = sql
    .exec(
      `UPDATE platform_request
          SET status = ?, result = COALESCE(?, result), last_error = ?, last_failure = ?,
              attempts = attempts + 1, settled_at = ?
        WHERE id = ? AND status = 'pending'
        RETURNING kind, payload`,
      outcome.status,
      outcome.result === undefined ? null : JSON.stringify(outcome.result),
      outcome.lastError ?? null,
      outcome.failure == null ? null : JSON.stringify(outcome.failure),
      outcome.status === 'pending' ? null : at,
      id,
    )
    .toArray()[0];
  if (!moved) return false;
  if (outcome.status !== 'pending' && typeof moved.payload === 'string') {
    // #3568: decided by the kind and the payload, as every kernel settle writer decides it.
    const cleared = clearedIntentPayload(String(moved.kind), moved.payload, at);
    if (cleared !== null) {
      sql.exec('UPDATE platform_request SET payload = ? WHERE id = ?', moved.kind === SEND_EMAIL_KIND ? withPersonUntil(cleared, personUntil(at)) : cleared, id);
    }
  }
  return true;
}

/**
 * A person's erasure (`user-erasure.ts`): every intent addressed to them goes, pending or
 * settled. A pending send deleted under a drain that already listed it settles nothing (the
 * compare-and-set finds no row), which is the kernel's "cancelled" with nothing left to read. A
 * pending logout names no address and stays: the apps still have to hear that the person is gone.
 */
export function erasePlatformRequestsTo(sql: SqlExec, address: string): void {
  // `json_extract` throws on a payload that is not JSON (a restored dump can hold one), and one
  // such row must not fail a person's whole erasure: `CASE` evaluates it only for a valid one.
  sql.exec(
    `DELETE FROM platform_request
      WHERE CASE WHEN json_valid(payload) THEN lower(json_extract(payload, '$.to')) END = lower(?)`,
    address,
  );
}
