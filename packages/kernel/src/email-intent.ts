import {
  CONNECT_LINK_SEND_KIND,
  DELIVER_LOGOUT_KIND,
  EMAIL_CLEARABLE_FIELDS,
  EMAIL_CLEARED_FIELDS,
  EMAIL_VALIDITY_MAX_MS,
  MAIL_IN_ADDRESS_KIND,
  SEND_EMAIL_KIND,
  clearedLogoutRequest,
  domainEvent,
  eventId,
  logoutTargetOf,
  substratError,
  platformOutcomeEvent,
  sendEmailRequest,
  type PlatformOutcomeEvent,
  type PlatformRequestFailure,
  type PlatformRequestId,
  type PlatformRequestStatus,
  type ScopeId,
  type SendEmailRequest,
  type TenantId,
} from '@substrat-run/contracts';
import { KERNEL_ACTOR, kernelOutboxInsertSql } from './kernel-outbox.js';
import type { OperationContext } from './scope-host.js';
import { isRedactedPayload } from './subject-redaction.js';
import type { SwitchSql } from './system-switch.js';

/**
 * Ask the platform to send one email, inside the operation (#2102).
 *
 * The send is a platform intent: a row written in this operation's transaction, so an
 * operation that throws afterwards sends nothing, and one that commits is delivered by the
 * platform's drain — retried while the provider defers it, and reported back as an
 * `email.sent`, `email.refused` or `email.dead-lettered` event on `mail.about` (or on the
 * intent, when the mail names no entity). The returned id is the `request` those events carry.
 *
 * Name the recipient's `subjectId` when they are a person in your data: the row holds their
 * address and the message, and that id is how a subject erasure finds and cancels it.
 *
 * Parsed here rather than at drain time, so a malformed address fails the operation that wrote
 * it, in front of the person who typed it, instead of a refusal event minutes later. The same goes for an
 * `expiresAt` that has passed or is more than 48 hours away (#5488). Needs the
 * vertical's `emailSender` grant, as the relay always has; without it the send is refused.
 */
export function requestEmail(
  ctx: Pick<OperationContext, 'requestPlatform'> & Partial<Pick<OperationContext, 'now'>>,
  mail: Omit<SendEmailRequest, 'piiClass'>,
): PlatformRequestId {
  const parsed = sendEmailRequest.parse(mail);
  // A validity that has passed or runs past two quota days is refused here, in front of the person, not queued.
  if (parsed.expiresAt !== undefined && ctx.now) {
    const ahead = Date.parse(parsed.expiresAt) - Date.parse(ctx.now());
    if (ahead <= 0) throw substratError('validation_failed', "a mail's `expiresAt` has already passed: there is nothing to send");
    if (ahead > EMAIL_VALIDITY_MAX_MS) throw substratError('validation_failed', "a mail's `expiresAt` is more than 48 hours away: a mail is not held longer than the platform waits for its quota");
  }
  // Classified like an event naming the same person, so a subject erasure reaches the row.
  const payload = parsed.subjectId ? { ...parsed, piiClass: 'direct' as const } : parsed;
  return ctx.requestPlatform({ kind: SEND_EMAIL_KIND, payload });
}

/** What the scope stamps on an outcome event it writes: the drain names the rest. */
export interface OutcomeEventStamp {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** ISO 8601 — the settle's instant. */
  now: string;
  mintEventId(ms: number): string;
  /** The deploy writing it, for the outbox's `version` column. */
  version: string | null;
}

export interface PlatformRequestSettle {
  status: PlatformRequestStatus;
  result?: unknown;
  lastError?: string | null;
  failure?: PlatformRequestFailure | null;
  /** #2102: the event this settle writes into the scope, when it moves the row out of `pending`. */
  event?: PlatformOutcomeEvent | null;
}

/**
 * Journal a platform-request outcome, and write its outcome event (#2102) — one step, so both
 * adapters say the same thing and the event commits with the settle or not at all. Run it in a
 * transaction.
 *
 * **Compare-and-set on `pending` (#1600 review).** The drain reads pending rows, runs a handler,
 * then settles — and between the read and the settle a subject erasure can redact the row.
 * Settling by `id` alone let that stale pass overwrite the redaction and write a provider's
 * reply, which can quote the person, back into `last_error`. A settle that finds the row
 * already terminal does nothing, deliberately silently — throwing would make the drain's
 * blanket catch retry a row that is correctly over. The event follows the same rule: written
 * only by the settle that actually moved the row, so a repeated settle never writes it twice.
 *
 * The event is refused (before anything is written) on a `pending` settle — an outcome event
 * says the request is over — and when its `request` is not the row being settled.
 */
export function settlePlatformRequestIn(
  db: SwitchSql,
  id: PlatformRequestId,
  outcome: PlatformRequestSettle,
  stamp: OutcomeEventStamp,
): void {
  const event = outcome.event == null ? null : platformOutcomeEvent.parse(outcome.event);
  if (event && outcome.status === 'pending') {
    throw new Error(`settle of platform request ${id}: an outcome event needs a terminal status, not 'pending'`);
  }
  if (event && event.payload.request !== id) {
    throw new Error(
      `settle of platform request ${id}: the outcome event names request ${event.payload.request}`,
    );
  }
  const was = db.all('SELECT status FROM _substrat_platform_requests WHERE id = ?', id)[0]?.status;
  db.run(
    `UPDATE _substrat_platform_requests
       SET status = ?, result = COALESCE(?, result), last_error = ?, last_failure = ?,
           attempts = attempts + 1, settled_at = ?
     WHERE id = ? AND status = 'pending'`,
    outcome.status,
    outcome.result === undefined ? null : JSON.stringify(outcome.result),
    outcome.lastError ?? null,
    outcome.failure == null ? null : JSON.stringify(outcome.failure),
    outcome.status === 'pending' ? null : stamp.now,
    id,
  );
  // #3568: the settle that moves a row out of `pending` clears the message it carried, in this
  // transaction. An event-less settle (inert, unknown kind, undecodable) clears the same.
  // A mail-in address request loses its allowlist the same way (`clearSettledIntentIn`).
  if (was === 'pending' && outcome.status !== 'pending') clearSettledIntentIn(db, id, stamp.now);
  if (!event || was !== 'pending') return;
  const full = domainEvent.parse({
    id: eventId.parse(stamp.mintEventId(Date.parse(stamp.now))),
    type: event.type,
    schemaVersion: 1,
    occurredAt: stamp.now,
    tenantId: stamp.tenantId,
    scopeId: stamp.scopeId,
    actor: KERNEL_ACTOR,
    entity: event.entity,
    piiClass: 'none',
    payload: event.payload,
  });
  const st = kernelOutboxInsertSql(full, stamp.version);
  db.run(st.sql, ...st.params);
}

/**
 * The key a cleared send-email payload carries (#3568), beside what it kept. Underscore-prefixed on
 * the `_substrat_*` habit, as the erasure's `_substratRedacted` is: a vertical's mail cannot own it.
 */
export const CLEARED_EMAIL_MARKER = '_substratCleared';

/** Why a payload was cleared: its intent settled, or it was handed to a broker (which never reads it). */
export type EmailClearReason = 'settled' | 'handed-off';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * What a mail intent's payload holds, by kind: the message (cleared at settle), what names a person or
 * can quote them (kept a while, so the row still says to whom), and the rest, which stays. A payload is
 * built up from these, never cut down from what was written, so a message under any other name goes too.
 */
const MAIL_FIELDS = {
  [SEND_EMAIL_KIND]: {
    message: EMAIL_CLEARED_FIELDS,
    person: ['to', 'fromName'],
    kept: ['from', 'about', 'subjectId', 'piiClass', 'clearOnSettle', 'clearAlso', 'expiresAt'],
  },
  [CONNECT_LINK_SEND_KIND]: {
    message: ['subject', 'message'],
    person: ['to', 'fromName', 'returnUrl', 'subjectRef'],
    kept: ['provider', 'ttlSeconds', 'subjectId', 'piiClass'],
  },
} as const satisfies Record<string, { message: readonly string[]; person: readonly string[]; kept: readonly string[] }>;
type MailKind = keyof typeof MAIL_FIELDS;
const isMailKind = (kind: unknown): kind is MailKind => kind === SEND_EMAIL_KIND || kind === CONNECT_LINK_SEND_KIND;

/**
 * A mail intent's payload without its message, or null when there is nothing left to clear or it is not
 * a payload this can read. `person` takes the recipient and the other fields that name someone as well.
 *
 * What stays says from which sender, about which entity (unless `clearAlso` names it), and the
 * `subjectId` an erasure finds the row by. The marker names what went and when, so a reader of the
 * journal never mistakes a cleared row for a malformed one. The result parses as no mail, so no drain
 * can send a cleared row. A row an erasure already redacted is left as it is.
 */
function clearedMail(kind: MailKind, payload: string, at: string, reason: EmailClearReason, person: boolean): string | null {
  let mail: unknown;
  try {
    mail = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isRecord(mail) || isRedactedPayload(mail)) return null;
  const known = MAIL_FIELDS[kind];
  const also = kind === SEND_EMAIL_KIND && Array.isArray(mail.clearAlso) ? mail.clearAlso : [];
  const stays = new Set<string>([...known.kept, ...(person ? [] : known.person)].filter((f) => !also.includes(f)));
  const mark = isRecord(mail[CLEARED_EMAIL_MARKER]) ? mail[CLEARED_EMAIL_MARKER] : null;
  const gone = Object.keys(mail).filter((k) => k !== CLEARED_EMAIL_MARKER && !stays.has(k));
  if (mark !== null && gone.length === 0) return null;
  // A name this does not know could itself be content, so it is not repeated in the marker.
  const named = new Set<string>([...known.message, ...known.person, ...known.kept]);
  const before = mark !== null && Array.isArray(mark.fields) ? mark.fields.filter((f): f is string => typeof f === 'string' && named.has(f)) : [];
  const fields = [...new Set([...before, ...gone.filter((k) => named.has(k))])];
  const kept = Object.fromEntries(Object.entries(mail).filter(([k]) => stays.has(k)));
  return JSON.stringify({ ...kept, [CLEARED_EMAIL_MARKER]: { reason, at, fields } });
}

/**
 * A send-email payload without its message (#3568): `subject`, `html`, `text`, `attachments`, and each
 * field `clearAlso` names. Every mail loses it, whatever `clearOnSettle` says. Null when it is already
 * cleared, or not a payload this can read. Pure, so the settle and a copy's settle decide the same way.
 */
export function clearedEmailPayload(payload: string, at: string, reason: EmailClearReason = 'settled'): string | null {
  return clearedMail(SEND_EMAIL_KIND, payload, at, reason, reason === 'handed-off');
}

/**
 * Clear one settled send-email intent's message (#3568). Run it in the transaction
 * that settled the row. A pending row is never touched: the platform still has to read it to send.
 * Idempotent: a cleared row stays as it is. Answers whether it wrote. The settles run
 * `clearSettledIntentIn`, which clears this and every other kind that clears once settled.
 */
export function clearSettledEmailIn(db: SwitchSql, id: string, at: string): boolean {
  const row = db.all(
    `SELECT payload FROM _substrat_platform_requests WHERE id = ? AND kind = ? AND status != 'pending'`,
    id,
    SEND_EMAIL_KIND,
  )[0];
  if (typeof row?.payload !== 'string') return false;
  const cleared = clearedEmailPayload(row.payload, at);
  if (cleared === null) return false;
  db.run('UPDATE _substrat_platform_requests SET payload = ? WHERE id = ?', cleared, id);
  return true;
}

/**
 * A mail-in address request's payload without its allowlist, or null when it carries none, is already
 * cleared, or is not a payload this can read (#3374, the follow-up #3618 named).
 *
 * The allowlist (addresses and `@domain`s that may write in) is applied to the platform's address book
 * when the request settles, and that book is where it is kept and read. The row's copy has no reader
 * once settled, and no `subjectId` an erasure could find it by, so every settle clears it. What stays is `action`, so the journal still says what was asked. The
 * marker (`CLEARED_EMAIL_MARKER`, the one key both kinds share) names what went and when, and the
 * result fails `mailInAddressIntent`, so no drain can run a cleared row again.
 */
export function clearedMailInPayload(payload: string, at: string, reason: EmailClearReason = 'settled'): string | null {
  let ask: unknown;
  try {
    ask = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isRecord(ask) || !('allowlist' in ask) || CLEARED_EMAIL_MARKER in ask) return null;
  const { allowlist: _gone, ...kept } = ask;
  return JSON.stringify({ ...kept, [CLEARED_EMAIL_MARKER]: { reason, at, fields: ['allowlist'] } });
}

/**
 * A back-channel logout's payload with only the app it was for, or null when already cleared. No flag
 * asks for it: the signed token has no reader once the request settles. Built up from the scope id,
 * never cut down from what was written, so a token under any other name, the mark's included, goes too.
 */
function clearedLogoutPayload(payload: string, at: string, reason: EmailClearReason): string | null {
  let ask: unknown;
  try {
    ask = JSON.parse(payload);
  } catch {
    return null;
  }
  if (clearedLogoutRequest.safeParse(ask).success) return null;
  return JSON.stringify({ ...logoutTargetOf(ask), [CLEARED_EMAIL_MARKER]: { reason, at, fields: ['logoutToken'] } });
}

/** The intent kinds a settle clears (#3568, #3374): their payloads hold what must not stay at rest. */
const CLEARED_KINDS = [SEND_EMAIL_KIND, CONNECT_LINK_SEND_KIND, MAIL_IN_ADDRESS_KIND, DELIVER_LOGOUT_KIND] as const;

/**
 * An intent's payload as a settle (or a broker handoff) leaves it, or null when it stays as it is.
 * Pure, by kind: a mail (`send-email`, `connect-link-send`) loses its message, and its recipient too when
 * it is handed to a broker, whose receivers read no intent's body; a mail-in address request loses its
 * allowlist (`clearedMailInPayload`), a back-channel logout its token; every other kind is kept whole.
 */
export function clearedIntentPayload(kind: unknown, payload: string, at: string, reason: EmailClearReason = 'settled'): string | null {
  if (isMailKind(kind)) return clearedMail(kind, payload, at, reason, reason === 'handed-off');
  if (kind === MAIL_IN_ADDRESS_KIND) return clearedMailInPayload(payload, at, reason);
  if (kind === DELIVER_LOGOUT_KIND) return clearedLogoutPayload(payload, at, reason);
  return null;
}

/**
 * Clear one settled intent of a kind that clears (`clearedIntentPayload`). Run it in the transaction
 * that settled the row. A pending row is never touched: the platform still has to read it to act.
 * Idempotent: a cleared row stays as it is. Answers whether it wrote.
 */
export function clearSettledIntentIn(db: SwitchSql, id: string, at: string): boolean {
  const row = db.all(
    `SELECT kind, payload FROM _substrat_platform_requests
      WHERE id = ? AND kind IN (${CLEARED_KINDS.map(() => '?').join(', ')}) AND status != 'pending'`,
    id,
    ...CLEARED_KINDS,
  )[0];
  if (typeof row?.payload !== 'string') return false;
  const cleared = clearedIntentPayload(row.kind, row.payload, at);
  if (cleared === null) return false;
  db.run('UPDATE _substrat_platform_requests SET payload = ? WHERE id = ?', cleared, id);
  return true;
}

/**
 * The ids of the pending intents of a kind that clears, which a bulk settle is about to move — read
 * BEFORE it, so the clear that follows (`clearSettledIntentIn`, which decides by the payload) reaches
 * exactly the rows that settle moved: a copy's not-carried settle, `settleCopiedWork`. Bounded by the
 * pending cap.
 */
export function pendingClearableIds(db: SwitchSql): string[] {
  return db
    .all(
      `SELECT id FROM _substrat_platform_requests
        WHERE status = 'pending' AND kind IN (${CLEARED_KINDS.map(() => '?').join(', ')})`,
      ...CLEARED_KINDS,
    )
    .map((r) => String(r.id));
}
