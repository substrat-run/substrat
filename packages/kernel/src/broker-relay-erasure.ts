/**
 * Subject erasure in the broker relay's tables (#3484 for #3469, K-37, K-74): the relay's half of
 * `eraseSubjectFromBroker`, which calls it, and of the screen a late arrival meets.
 *
 * What the relay keeps that can carry a subject is a request's or a reply's body, which the two apps'
 * host code write and the platform does not classify, and the text of a failure about one. Neither is
 * a spine row with a subject column, so a body is judged the way `broker-erasure.ts` judges a body it
 * cannot read as a row: one that names the subject is replaced whole, failing closed. An event is not
 * reached: a relayed event crosses only classified `none`, which the spine never redacts, and a copy
 * judged more harshly than its original is an incoherent rule. Its row in `broker_messages` is
 * `eraseSubjectFromBroker`'s.
 *
 * Each place is reached for the scope it belongs to: what a scope of this app sent (`outgoing`), what
 * one of its scopes waits for (`waits`), and what another app relayed to one of its scopes (`inbox`,
 * by the envelope's `target`). The tombstone `eraseSubjectFromBroker` leaves closes the race: what is
 * stored after it, on the way out or on arrival, goes through `screenRelayBody` first.
 */
import { REDACTED_FAILURE_NOTE, REDACTED_INTENT_MARKER, redactedIntentPayload } from './subject-redaction.js';
import type { BrokerSql } from './delivery-broker.js';

/** The relay's columns that can hold content or text about it, which `BROKER_CONTENT_COLUMNS` lists. */
export const RELAY_CONTENT_COLUMNS: readonly { table: string; column: string }[] = [
  { table: 'broker_relay_hops', column: 'last_error' },
  { table: 'broker_relay_outgoing', column: 'body' },
  { table: 'broker_relay_outgoing', column: 'last_error' },
  { table: 'broker_relay_inbox', column: 'envelope_body' },
  { table: 'broker_relay_inbox', column: 'last_error' },
  { table: 'broker_waits', column: 'reply_body' },
  { table: 'broker_waits', column: 'resume_error' },
];

/**
 * Is this value exactly the marker an erasure of this subject writes, and nothing else? The key alone
 * is no proof: an app's body may carry it with content inside. Only the marker's own shape is, since
 * a body that is exactly that shape holds nothing but the subject's id and an instant, which is all
 * the marker itself holds.
 */
function isMarkerFor(v: unknown, subjectId: string): boolean {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  if (Object.keys(v).length !== 1 || !(REDACTED_INTENT_MARKER in v)) return false;
  const m = (v as Record<string, unknown>)[REDACTED_INTENT_MARKER];
  if (typeof m !== 'object' || m === null || Array.isArray(m)) return false;
  const keys = Object.keys(m).sort();
  const r = m as Record<string, unknown>;
  return keys.join() === 'at,reason,subjectId' && r.reason === 'subject-erasure' && r.subjectId === subjectId && typeof r.at === 'string';
}

/** A request's or reply's body without the subject: the marker when it names them, else null. */
export function relayBodyWithoutSubject(body: unknown, subjectId: string, at: string): unknown | null {
  if (isMarkerFor(body, subjectId)) return null;
  return JSON.stringify(body ?? null).includes(subjectId) ? (JSON.parse(redactedIntentPayload(subjectId, at)) as unknown) : null;
}

/** A body about to be stored for a scope, with every subject tombstoned there taken out of it. */
export function screenRelayBody(sql: BrokerSql, tenantId: string, scopeId: string, body: unknown): unknown {
  const text = JSON.stringify(body ?? null);
  for (const t of sql.all<{ subject_id: string; erased_at: string }>(
    'SELECT subject_id, erased_at FROM broker_erased_subjects WHERE tenant_id = ? AND scope_id = ?',
    tenantId,
    scopeId,
  )) {
    if (!text.includes(t.subject_id)) continue;
    const redacted = relayBodyWithoutSubject(body, t.subject_id, t.erased_at);
    if (redacted !== null) return redacted;
  }
  return body;
}

/**
 * A failure's text about to be stored for a scope: the redacted note when it names a subject tombstoned
 * there. A call that was out when the erasure ran may fail with the content in its message, and that
 * text is written after the erasure's own rewrite.
 */
export function screenRelayError(sql: BrokerSql, tenantId: string, scopeId: string, text: string): string {
  for (const t of sql.all<{ subject_id: string }>(
    'SELECT subject_id FROM broker_erased_subjects WHERE tenant_id = ? AND scope_id = ?',
    tenantId,
    scopeId,
  )) {
    if (text.includes(t.subject_id)) return REDACTED_FAILURE_NOTE;
  }
  return text;
}

/**
 * Erase one subject from the relay's tables, for one scope of this app. `rewritten` is the message
 * ids `eraseSubjectFromBroker` redacted, whose hops' error texts go with them. Idempotent.
 */
export function eraseSubjectFromRelay(
  sql: BrokerSql,
  target: { tenantId: string; scopeId: string; subjectId: string; at: string },
  rewritten: readonly string[],
): void {
  const { tenantId, scopeId, subjectId, at } = target;
  const note = (table: string, column: string, where: string, ...params: unknown[]) =>
    sql.run(
      `UPDATE ${table} SET ${column} = ? WHERE ${column} IS NOT NULL AND ${column} != ? AND instr(${column}, ?) > 0 AND ${where}`,
      REDACTED_FAILURE_NOTE,
      REDACTED_FAILURE_NOTE,
      subjectId,
      ...params,
    );

  // What a scope of this app sent: a request or a reply, as its host code wrote it.
  for (const r of sql.all<{ id: string; body: string }>(
    'SELECT id, body FROM broker_relay_outgoing WHERE tenant_id = ? AND scope_id = ? AND instr(body, ?) > 0',
    tenantId,
    scopeId,
    subjectId,
  )) {
    const body = relayBodyWithoutSubject(JSON.parse(r.body) as unknown, subjectId, at);
    if (body !== null) sql.run('UPDATE broker_relay_outgoing SET body = ? WHERE id = ?', JSON.stringify(body), r.id);
  }
  note('broker_relay_outgoing', 'last_error', 'tenant_id = ? AND scope_id = ?', tenantId, scopeId);

  // The reply a scope of this app was answered with.
  for (const w of sql.all<{ request_id: string; reply_body: string }>(
    'SELECT request_id, reply_body FROM broker_waits WHERE tenant_id = ? AND scope_id = ? AND instr(reply_body, ?) > 0',
    tenantId,
    scopeId,
    subjectId,
  )) {
    const reply = JSON.parse(w.reply_body) as { body?: unknown };
    const body = relayBodyWithoutSubject(reply.body, subjectId, at);
    if (body !== null) sql.run('UPDATE broker_waits SET reply_body = ? WHERE request_id = ?', JSON.stringify({ ...reply, body }), w.request_id);
  }
  note('broker_waits', 'resume_error', 'tenant_id = ? AND scope_id = ?', tenantId, scopeId);

  // What another app relayed to a scope of this app. An event's body is left (see the header).
  const inboxOf = `json_extract(envelope_body, '$.tenantId') = ? AND json_extract(envelope_body, '$.target.scopeId') = ?`;
  for (const r of sql.all<{ caller_app: string; id: string; envelope_body: string }>(
    `SELECT caller_app, id, envelope_body FROM broker_relay_inbox WHERE kind != 'event' AND ${inboxOf} AND instr(envelope_body, ?) > 0`,
    tenantId,
    scopeId,
    subjectId,
  )) {
    const envelope = JSON.parse(r.envelope_body) as { message: { body?: unknown } };
    const body = relayBodyWithoutSubject(envelope.message.body, subjectId, at);
    if (body === null) continue;
    sql.run(
      'UPDATE broker_relay_inbox SET envelope_body = ? WHERE caller_app = ? AND id = ?',
      JSON.stringify({ ...envelope, message: { ...envelope.message, body } }),
      r.caller_app,
      r.id,
    );
  }
  note('broker_relay_inbox', 'last_error', inboxOf, tenantId, scopeId);

  // An event's hops: their error text goes with a rewritten message, and wherever it names the subject.
  sql.run(
    `UPDATE broker_relay_hops SET last_error = ?
      WHERE last_error IS NOT NULL AND last_error != ?
        AND message_id IN (SELECT id FROM broker_messages WHERE tenant_id = ? AND scope_id = ?)
        AND (message_id IN (SELECT value FROM json_each(?)) OR instr(last_error, ?) > 0)`,
    REDACTED_FAILURE_NOTE,
    REDACTED_FAILURE_NOTE,
    tenantId,
    scopeId,
    JSON.stringify(rewritten),
    subjectId,
  );
}
