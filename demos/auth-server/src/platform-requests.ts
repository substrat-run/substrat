import {
  DEFAULT_PLATFORM_REQUEST_HISTORY_LIMIT,
  DELIVER_LOGOUT_KIND,
  platformRequest,
  type PlatformRequestEntry,
  type PlatformRequestFailure,
  type PlatformRequestFilter,
  type PlatformRequestStatus,
} from '@substrat-run/contracts';
import { clearedIntentPayload, ulid } from '@substrat-run/kernel';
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
 *  - **A send-email row that asked for it (`clearOnSettle`) loses its message, and every
 *    deliver-logout row its token,** in the same statement batch that moves it out of `pending`
 *    (#3568), by the kernel's own `clearedIntentPayload`, so the reset link, the code or the token
 *    it carried stays at rest only while the request is pending.
 *  - **No outcome event.** The drain hands one to every settle that ends a send; a kernel scope
 *    writes it to its outbox, and this issuer has no outbox and no consumer for it. It is
 *    dropped, as a vertical-host that predates the field drops it, and the outcome stays on
 *    the row.
 *
 * Two bounds of its own, both on write:
 *
 *  - **{@link MAX_PENDING_ISSUER_REQUESTS} pending.** Above it a send is refused, as the relay
 *    refused one when the control plane could not take it. Not the kernel's 32: an issuer's mail
 *    is a person waiting on a sign-in, and its senders are many people at once rather than one
 *    operation's loop. The bound is against an unbounded table when the drain is not running,
 *    never a delivery policy. A logout for an app (`app-logouts.ts`) is counted apart, up to
 *    {@link MAX_PENDING_LOGOUTS}: an app that is down keeps its rows pending for a day, and they
 *    must never be why a person's mail is refused. One past that waits in a table of its own.
 *  - **Settled rows are kept {@link SETTLED_RETENTION_DAYS} days**, then pruned on the next write,
 *    a bounded batch at a time, as the sign-in log prunes itself. A settled row keeps the address
 *    it was sent to, which is personal data, and the journal exists to explain a recent failure.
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
    if (cleared !== null) sql.exec('UPDATE platform_request SET payload = ? WHERE id = ?', cleared, id);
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
