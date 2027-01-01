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
  z,
  type PlatformOutcomeEvent,
  type PlatformRequestFailure,
  type PlatformRequestId,
  type PlatformRequestStatus,
  type ScopeId,
  type SendEmailRequest,
  type TenantId,
} from '@substrat-run/contracts';
import { KERNEL_ACTOR, kernelOutboxInsertSql } from './kernel-outbox.js';
import { SETTLE_LAST_ERROR_SQL, SETTLE_RESULT_SQL } from './subject-redaction.js';
import type { OperationContext } from './scope-host.js';
import { REDACTED_INTENT_MARKER, isRedactedPayload } from './subject-redaction.js';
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
 * blanket catch retry a row that is correctly over. A connector delivery an erasure emptied stays
 * pending, so its settle journals a note in place of any text (`SETTLE_LAST_ERROR_SQL`). The event follows the same rule: written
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
       SET status = ?, ${SETTLE_RESULT_SQL}, ${SETTLE_LAST_ERROR_SQL}, last_failure = ?,
           attempts = attempts + 1, settled_at = ?
     WHERE id = ? AND status = 'pending'`,
    outcome.status,
    outcome.result === undefined ? null : JSON.stringify(outcome.result),
    outcome.lastError ?? null,
    outcome.lastError ?? null,
    outcome.failure == null ? null : JSON.stringify(outcome.failure),
    outcome.status === 'pending' ? null : stamp.now,
    id,
  );
  // #3568: the settle that moves a row out of `pending` clears the message it carried, in this
  // transaction. An event-less settle (inert, unknown kind, undecodable) clears the same.
  // A mail-in address request loses its allowlist the same way (`clearSettledIntentIn`).
  if (was === 'pending' && outcome.status !== 'pending') clearSettledIntentIn(db, id, stamp.now);
  if (event && was === 'pending') writeOutcomeEventIn(db, event, stamp);
}

/** Write an outcome event into the scope's outbox, stamped as the kernel's own. In the caller's transaction. */
export function writeOutcomeEventIn(db: SwitchSql, event: PlatformOutcomeEvent, stamp: OutcomeEventStamp): void {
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

/** A stored mail payload, or why it is none: not a JSON object, or what a subject erasure left. */
function mailPayloadOf(payload: string): Record<string, unknown> | 'unreadable' | 'erased' {
  let mail: unknown;
  try {
    mail = JSON.parse(payload);
  } catch {
    return 'unreadable';
  }
  if (!isRecord(mail)) return 'unreadable';
  return isRedactedPayload(mail) ? 'erased' : mail;
}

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
  const mail = mailPayloadOf(payload);
  if (mail === 'unreadable' || mail === 'erased') return null;
  const known = MAIL_FIELDS[kind];
  // Only the fields a sender may name (`EMAIL_CLEARABLE_FIELDS`): a request written past `requestEmail`
  // could name `subjectId`, and a row without it keeps its recipient while no erasure can find it.
  const also: readonly string[] =
    kind === SEND_EMAIL_KIND && Array.isArray(mail.clearAlso)
      ? EMAIL_CLEARABLE_FIELDS.filter((f) => (mail.clearAlso as unknown[]).includes(f))
      : [];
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
 * Clear one settled send-email intent (#3568): `clearSettledIntentIn`, for that kind alone. A pending
 * row is never touched: the platform still has to read it to send. Answers whether it wrote.
 */
export function clearSettledEmailIn(db: SwitchSql, id: string, at: string): boolean {
  return clearSettledOf([SEND_EMAIL_KIND], db, id, at);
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
 * Clear one settled intent of a kind that clears (`clearedIntentPayload`), and mark a mail's next step
 * (`SETTLED_MAIL_INDEX_DDL`). Run it in the transaction that settled the row. A pending row is never touched: the platform still has to read it to act.
 * Idempotent: a cleared row stays as it is. Answers whether it wrote.
 */
export function clearSettledIntentIn(db: SwitchSql, id: string, at: string): boolean {
  return clearSettledOf(CLEARED_KINDS, db, id, at);
}

function clearSettledOf(kinds: readonly string[], db: SwitchSql, id: string, at: string): boolean {
  const row = db.all(
    `SELECT ${MAIL_ROW_COLUMNS} FROM _substrat_platform_requests
      WHERE id = ? AND kind IN (${kinds.map(() => '?').join(', ')}) AND status != 'pending'`,
    id,
    ...kinds,
  )[0] as unknown as MailRow | undefined;
  if (typeof row?.payload !== 'string') return false;
  if (isMailKind(row.kind)) {
    if (row.mail_due !== null) return false;
    const wrote = clearMailRow(db, row, at) === 'cleared';
    // A scope that settles mail faster than its daily visit clears it would fall behind for ever. Each
    // settle takes more than it adds, so it cannot.
    clearDueMail(db, at, DUE_MAIL_PER_SETTLE);
    return wrote;
  }
  const cleared = clearedIntentPayload(row.kind, row.payload, at);
  if (cleared === null) return false;
  db.run(`UPDATE _substrat_platform_requests SET payload = ? WHERE id = ? AND status != 'pending'`, cleared, id);
  return true;
}

// -- settled mail: who it was to, and mail from before every settle cleared --------------------

/** How long a settled mail's row still says who it was to, and why it was not sent. */
export const MAIL_PERSON_DAYS = 14;
const MAIL_PERSON_MS = MAIL_PERSON_DAYS * 86_400_000;

/** What `last_error` says once the reason is cleared. A mail that had none keeps none. */
export const MAIL_ERROR_CLEARED_NOTE = `the reason was cleared ${MAIL_PERSON_DAYS} days after the mail was settled`;

/**
 * The settled mail that still has a step to come, by when. `mail_due` on `_substrat_platform_requests`:
 *
 * - NULL: no step taken. A row settled by code older than the column, on this scope or in a dump.
 * - an instant: the message is gone; who it was to goes then.
 * - `done`: nothing left to clear. `unreadable`: its payload does not parse, so it is left whole.
 *
 * The mark is on the row, so it travels with it: a load, a copy or a rollback leaves nothing stale. An
 * instant sorts below both words, so a finished row is not in the index. Its WHERE is repeated in each
 * read, which is how SQLite proves the index holds every row the read may answer.
 *
 * The index's WHERE names no `status`: that column is stored after the payload, so building the index over
 * a scope's stored mail would load every mail in full, at the first wake. `kind` is before it and `mail_due`
 * is not on an old row at all, so the build reads the head of each row whatever the mails weigh. A mail that
 * still waits is therefore in the index too, and each read leaves it out itself.
 */
const MAIL_WITH_A_STEP = `kind IN ('${SEND_EMAIL_KIND}', '${CONNECT_LINK_SEND_KIND}') AND COALESCE(mail_due, '') < 'a'`;
export const SETTLED_MAIL_INDEX_DDL =
  `CREATE INDEX IF NOT EXISTS _substrat_platform_requests_mail ON _substrat_platform_requests (mail_due) WHERE ${MAIL_WITH_A_STEP}`;
const OPEN_MAIL = `${MAIL_WITH_A_STEP} AND status != 'pending'`;

/** Due rows one settle clears beside its own. More than one, so a backlog shrinks with every mail. */
const DUE_MAIL_PER_SETTLE = 2;
/** Due rows one visit clears at most. A row holds no message any more, so each is a small write. */
export const DUE_MAIL_PER_VISIT = 1000;
/** Rows from before the column one visit clears at most. */
export const STORED_MAIL_PER_VISIT = 200;
/** Rows from before the column one visit counts at most. */
export const STORED_MAIL_COUNTED = 2000;
/**
 * What one visit reads of stored mail at most, in characters of payload, error and result: it stops once past
 * it, so one mail always goes and a scope of large ones takes more visits rather than one that cannot finish.
 */
export const STORED_MAIL_CHARS_PER_VISIT = 2_000_000;

const MAIL_ROW_COLUMNS = 'id, kind, payload, last_error, result, settled_at, mail_due';
interface MailRow {
  id: string;
  kind: string;
  payload: string;
  last_error: string | null;
  result: string | null;
  settled_at: string | null;
  mail_due: string | null;
}

/** What a mail's result keeps: how it ended, never what a sender said about it. */
const MAIL_RESULT_KEPT = ['sent', 'sender', 'own', 'messageId', 'deliveryPath', 'waitsFor', 'retryAt', 'linkId', 'expiresAt'];

function keptMailResult(result: string | null): string | null {
  if (result === null) return null;
  try {
    const parsed: unknown = JSON.parse(result);
    if (!isRecord(parsed)) return null;
    return JSON.stringify(Object.fromEntries(Object.entries(parsed).filter(([k]) => MAIL_RESULT_KEPT.includes(k))));
  } catch {
    return null;
  }
}

/**
 * One settled mail's next step, whatever its last: the message goes if it is still there, and who it was
 * to once `MAIL_PERSON_DAYS` have passed since the settle. A row with no settle time counts from now, and
 * that start is kept in `mail_due` alone, since history shows `settled_at` as what happened. An erased row
 * keeps what the erasure wrote; it and an unreadable one are only marked. Every UPDATE judges `status` itself.
 */
function clearMailRow(db: SwitchSql, row: MailRow, now: string): 'cleared' | 'erased' | 'unreadable' {
  const mail = mailPayloadOf(row.payload);
  if (mail === 'erased' || mail === 'unreadable') {
    db.run(`UPDATE _substrat_platform_requests SET mail_due = ? WHERE id = ? AND status != 'pending'`, mail === 'erased' ? 'done' : mail, row.id);
    return mail;
  }
  const settled = Date.parse(row.settled_at ?? now);
  const due = row.mail_due ?? new Date((Number.isNaN(settled) ? Date.parse(now) : settled) + MAIL_PERSON_MS).toISOString();
  if (due > now) {
    const payload = clearedMail(row.kind as MailKind, row.payload, now, 'settled', false) ?? row.payload;
    db.run(`UPDATE _substrat_platform_requests SET payload = ?, mail_due = ? WHERE id = ? AND status != 'pending'`, payload, due, row.id);
    return 'cleared';
  }
  const left = settledMailWithoutPerson(row, now);
  db.run(
    `UPDATE _substrat_platform_requests SET payload = ?, last_error = ?, result = ?, mail_due = 'done' WHERE id = ? AND status != 'pending'`,
    left.payload,
    left.last_error,
    left.result,
    row.id,
  );
  return 'cleared';
}

/**
 * What a settled mail's row holds once its days are over: neither its message nor who it was to, nor what a
 * sender said. For a readable mail that is not pending; the row's owner decides which those are and when. An
 * issuer keeps its mail in a table of its own and writes the same.
 */
export function settledMailWithoutPerson(
  row: { kind: string; payload: string; last_error: string | null; result: string | null },
  at: string,
): { payload: string; last_error: string | null; result: string | null } {
  return {
    payload: (isMailKind(row.kind) ? clearedMail(row.kind, row.payload, at, 'settled', true) : null) ?? row.payload,
    last_error: row.last_error === null ? null : MAIL_ERROR_CLEARED_NOTE,
    result: keptMailResult(row.result),
  };
}

/** The rows whose time has come, the longest due first. Answers how many it took. */
function clearDueMail(db: SwitchSql, now: string, limit: number): number {
  const rows = db.all(
    `SELECT ${MAIL_ROW_COLUMNS} FROM _substrat_platform_requests WHERE ${OPEN_MAIL} AND mail_due <= ? ORDER BY mail_due LIMIT ?`,
    now,
    limit,
  ) as unknown as MailRow[];
  for (const row of rows) clearMailRow(db, row, now);
  return rows.length;
}

/** What a visit does with mail settled before every settle cleared it: say how much there is, or clear it. */
export const storedMailMode = z.enum(['count', 'clear']);
export type StoredMailMode = z.infer<typeof storedMailMode>;

/** What a visit answers about settled mail (`clearSettledMail`): figures alone, never a row. */
export const settledMailAnswer = z.object({
  /** Mails whose recipient and error reason this visit cleared, and whether it stopped at its limit. */
  due: z.number().int().nonnegative(),
  dueMore: z.boolean(),
  /** Mail settled by older code, counted or cleared. Absent when the visit asked for neither. */
  stored: z
    .object({
      mode: storedMailMode,
      /** Mails with something to clear. Erased and unreadable ones are not among them. */
      mails: z.number().int().nonnegative(),
      erased: z.number().int().nonnegative(),
      unreadable: z.number().int().nonnegative(),
      /** When the oldest it looked at was settled. */
      oldest: z.string().nullable(),
      /** It stopped at its limit, so the figures are at least this. */
      more: z.boolean(),
    })
    .optional(),
});
export type SettledMailAnswer = z.infer<typeof settledMailAnswer>;

/**
 * A scope's settled mail, one bounded turn of it. The caller says when it is, what to do with stored mail, and
 * may lower the limits; whoever calls it (the control plane's daily visit, today) decides nothing else. `each`
 * runs one step in a transaction of the caller's: what is due, then each stored mail on its own, so a step that
 * throws keeps every mail before it and the next visit starts after them. A Durable Object reset or out of CPU
 * keeps none of the visit, since the writes of one turn land together: what makes a visit small enough to finish
 * is its limit of what it reads (`limits.chars`, {@link STORED_MAIL_CHARS_PER_VISIT}).
 *
 * What is due comes first and has a limit of its own, so stored mail never holds it up. `stored` unset does
 * only that. No row is visited twice for the same step, so none can hold up the ones behind it.
 *
 * Stored mail is cleared from its row ids, which the index answers without a payload: then one mail at a time,
 * up to `limits.chars` read. A pending mail is left out by the pending rows' own index, so the rows that still
 * wait never fill a visit.
 */
export function clearSettledMail(
  db: SwitchSql,
  input: { now: string; stored?: StoredMailMode | undefined; limits?: { due?: number; stored?: number; counted?: number; chars?: number } },
  each: <T>(step: () => T) => T = (step) => step(),
): SettledMailAnswer {
  const limits = { due: DUE_MAIL_PER_VISIT, stored: STORED_MAIL_PER_VISIT, counted: STORED_MAIL_COUNTED, chars: STORED_MAIL_CHARS_PER_VISIT, ...input.limits };
  const due = each(() => clearDueMail(db, input.now, limits.due));
  const answer: SettledMailAnswer = { due, dueMore: due === limits.due };
  if (input.stored === undefined) return answer;
  answer.stored = input.stored === 'clear' ? clearStoredMail(db, input.now, limits, each) : countStoredMail(db, limits.counted);
  return answer;
}

/** Mail from before the column, counted by what it is, never read into a row of its own. */
function countStoredMail(db: SwitchSql, limit: number): NonNullable<SettledMailAnswer['stored']> {
  const rows = db.all(
    `SELECT settled_at, CASE WHEN NOT json_valid(payload) OR json_type(payload) != 'object' THEN 'unreadable'
        WHEN instr(payload, '{"${REDACTED_INTENT_MARKER}":') = 1 THEN 'erased' ELSE 'cleared' END AS is_a
       FROM _substrat_platform_requests WHERE ${OPEN_MAIL} AND mail_due IS NULL LIMIT ?`,
    limit,
  );
  const n = { cleared: 0, erased: 0, unreadable: 0 };
  let oldest: string | null = null;
  for (const row of rows) {
    n[row.is_a as keyof typeof n] += 1;
    if (typeof row.settled_at === 'string' && (oldest === null || row.settled_at < oldest)) oldest = row.settled_at;
  }
  return { mode: 'count', mails: n.cleared, erased: n.erased, unreadable: n.unreadable, oldest, more: rows.length === limit };
}

/** Mail from before the column, cleared one mail at a time (`clearSettledMail`). */
function clearStoredMail(
  db: SwitchSql,
  now: string,
  limits: { stored: number; chars: number },
  each: <T>(step: () => T) => T,
): NonNullable<SettledMailAnswer['stored']> {
  const ids = db.all(
    `SELECT rowid AS r FROM _substrat_platform_requests WHERE ${MAIL_WITH_A_STEP} AND mail_due IS NULL
        AND rowid NOT IN (SELECT rowid FROM _substrat_platform_requests WHERE status = 'pending') LIMIT ?`,
    limits.stored,
  );
  const n = { cleared: 0, erased: 0, unreadable: 0 };
  let oldest: string | null = null;
  let chars = 0;
  let stopped = false;
  for (const { r } of ids) {
    if (chars >= limits.chars) {
      stopped = true;
      break;
    }
    each(() => {
      // Read again in its own step: the row may have settled anew or been cleared since the ids were read.
      const [row] = db.all(
        `SELECT ${MAIL_ROW_COLUMNS} FROM _substrat_platform_requests WHERE rowid = ? AND ${OPEN_MAIL} AND mail_due IS NULL`,
        r as number,
      ) as unknown as MailRow[];
      if (!row) return;
      chars += row.payload.length + (row.last_error?.length ?? 0) + (row.result?.length ?? 0);
      n[clearMailRow(db, row, now)] += 1;
      if (row.settled_at !== null && (oldest === null || row.settled_at < oldest)) oldest = row.settled_at;
    });
  }
  return { mode: 'clear', mails: n.cleared, erased: n.erased, unreadable: n.unreadable, oldest, more: stopped || ids.length === limits.stored };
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
