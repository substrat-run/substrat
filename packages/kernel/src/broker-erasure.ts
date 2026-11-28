/**
 * Subject erasure in the delivery broker's storage (#3484, K-37, K-74).
 *
 * A broker keeps each message a scope hands it as the row's JSON (`BrokerMessage.body`), so an event
 * carrying personal data has a copy there: held, due, retrying, delivered (kept for a duplicate
 * handoff to find) or dead-lettered (#3470: a dead letter is the same row, its delivery `dead`, and a
 * resend delivers the body as stored). This module is how a subject's erasure
 * reaches every one of them, on both adapters, through the `BrokerStore` they share.
 *
 * **Redacted at erasure, not sealed at handoff.** K-37 splits erasure by store: a mutable store is
 * redacted, an immutable copy is sealed under the subject's key. The broker's store is mutable, with
 * bounded retention (K-70), so it is redacted. Sealing at handoff would also put the directory and
 * the platform's `SecretBox` on every message's path: the broker sits in the app's own script, where
 * neither may be reachable (module code in that script reaches every binding it declares), so each
 * handoff would seal and each delivery open through the platform, the per-message hop K-69 and K-74
 * take away. Every receiver but the lake needs the plaintext anyway, and the lake, once it is a
 * receiver, seals what it ships with #3464's mechanism at its own egress.
 *
 * **What a redaction writes is what the spine's writes.** An event's copy loses its `payload` exactly
 * when the scope's outbox row does (`subject_id` matches and `pii_class` is not `none`); an intent's
 * copy is rewritten exactly when the scope's intent journal row is (`intentPayloadCarriesSubject`,
 * and a `sweep-runs` entry's error naming the subject). A copy judged more harshly than its original
 * is an incoherent rule, so the predicates are the spine's own, imported. A body that is not a row the
 * broker can read, and names the subject, is replaced whole: fail closed, since nothing can say what
 * in it is theirs. A message's `last_error`, a receiver's text about delivering it, goes with it.
 *
 * **The tombstone is what closes the race.** A handoff the scope read before its spine was redacted
 * can reach the broker after the broker's own redaction ran (on the Durable Object the scope's handoff
 * awaits an RPC, and the erasure interleaves). So the erasure leaves a tombstone per (tenant, scope,
 * subject), and `BrokerStore.accept` screens every message against the scope's tombstones before it
 * stores it: a tombstoned subject's content is refused, and the message is kept redacted. It is still
 * acknowledged, or the scope's marks would stop at it for good. Tombstones are kept for good, as the
 * directory's key tombstones are: one row per erased subject, and a scope restored from a dump taken
 * before the erasure hands its rows off again.
 *
 * **What stays out of reach** is a delivery already started when the erasure lands: the receiver
 * holds what it was handed, as a consumer mid-dispatch holds the payload (K-37's copies already
 * handed out). A delivery pass re-reads each message just before it goes (`BrokerStore.current`), so
 * the rest of a batch read before the erasure goes redacted.
 */
import { SWEEP_RUNS_KIND } from '@substrat-run/contracts';
import {
  REDACTED_FAILURE_NOTE,
  REDACTED_INTENT_MARKER,
  intentPayloadCarriesSubject,
  redactedIntentPayload,
  sweepRunPayloadWithoutSubject,
} from './subject-redaction.js';
import { eraseSubjectFromRelay, RELAY_CONTENT_COLUMNS } from './broker-relay-erasure.js';
import type { BrokerMessage, BrokerMessageKind, BrokerSql } from './delivery-broker.js';

// The tombstones live in `broker_erased_subjects`, step 3 of `BROKER_SCHEMA` (`broker-schema.ts`).

/**
 * Every broker column that can hold a message's content or text about it, which the erasure
 * reaches: the body (`broker_messages`, which is also every dead letter, a `dead` delivery of a row
 * there) and each receiver's error text about delivering it (`broker_deliveries.last_error`). A new
 * column holding either is added here and to `eraseSubjectFromBroker`; the kernel's
 * `broker-erasure.test.ts` refuses a broker column named for a body, payload or error that this list
 * does not name.
 */
export const BROKER_CONTENT_COLUMNS: readonly { table: string; column: string }[] = [
  { table: 'broker_messages', column: 'body' },
  { table: 'broker_deliveries', column: 'last_error' },
  // #3469: the relay's requests, replies and failure texts, reached by `eraseSubjectFromRelay`.
  ...RELAY_CONTENT_COLUMNS,
];

/** Which subjects' erasure reached one broker, and how many of its messages it rewrote. */
export interface BrokerErasure {
  messages: number;
}

/** One subject's erasure, as a scope asks its broker for it. */
export interface BrokerErasureTarget {
  tenantId: string;
  scopeId: string;
  subjectId: string;
  /** The erasure's instant, ISO 8601: the one the spine's tombstones carry. */
  at: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A body this module wrote in place of one it could not read: nothing but the marker. */
const isRedactedWhole = (v: Record<string, unknown>): boolean => {
  const keys = Object.keys(v);
  return keys.length === 1 && keys[0] === REDACTED_INTENT_MARKER;
};

/**
 * One message's body without the subject's content, or null when it carries none of it (or was
 * already redacted). Pure: the erasure and the screen at acceptance both decide with it.
 */
export function brokerBodyWithoutSubject(kind: BrokerMessageKind, body: string, subjectId: string, at: string): string | null {
  let row: unknown;
  try {
    row = JSON.parse(body);
  } catch {
    row = undefined;
  }
  // Fail closed: a body the broker cannot read as a row, and that names the subject, goes whole.
  if (!isObject(row)) return body.includes(subjectId) ? redactedIntentPayload(subjectId, at) : null;
  if (isRedactedWhole(row)) return null;
  if (kind === 'event') {
    // The outbox's own predicate: `subject_id = ? AND pii_class != 'none' AND payload IS NOT NULL`.
    if (row.subject_id !== subjectId || row.pii_class === 'none' || row.payload === null || row.payload === undefined) return null;
    return JSON.stringify({ ...row, payload: null });
  }
  const payload = row.payload;
  if (typeof payload !== 'string') return body.includes(subjectId) ? redactedIntentPayload(subjectId, at) : null;
  // The intent journal's own predicates (#1600, #1632).
  if (intentPayloadCarriesSubject(payload, subjectId)) return JSON.stringify({ ...row, payload: redactedIntentPayload(subjectId, at) });
  if (row.kind === SWEEP_RUNS_KIND) {
    const rewritten = sweepRunPayloadWithoutSubject(payload, subjectId);
    return rewritten === null ? null : JSON.stringify({ ...row, payload: rewritten });
  }
  return null;
}

/**
 * Erase one subject from one broker: tombstone them for the scope, then rewrite every message of that
 * scope whose body carries them, whatever the state of its deliveries (held, pending, delivered,
 * dead), and put a note in place of each receiver's error text about them. The columns it reaches are
 * `BROKER_CONTENT_COLUMNS`. Synchronous; `BrokerStore.eraseSubject` runs it in one transaction.
 * Idempotent: a re-run finds the bodies rewritten and changes nothing.
 *
 * The read narrows by substring (`instr`), as the spine's intent redaction does, and the predicate
 * decides. A subject id is a ULID, so the JSON text of a body holds it unescaped at any depth.
 * Unindexed, and affordable: it runs once per staff-triggered erasure over what one broker holds, a
 * bounded window (K-70).
 */
export function eraseSubjectFromBroker(sql: BrokerSql, target: BrokerErasureTarget): BrokerErasure {
  const { tenantId, scopeId, subjectId, at } = target;
  sql.run(
    `INSERT OR IGNORE INTO broker_erased_subjects (tenant_id, scope_id, subject_id, erased_at) VALUES (?, ?, ?, ?)`,
    tenantId,
    scopeId,
    subjectId,
    at,
  );
  const rows = sql.all<{ id: string; kind: BrokerMessageKind; body: string }>(
    'SELECT id, kind, body FROM broker_messages WHERE tenant_id = ? AND scope_id = ? AND instr(body, ?) > 0',
    tenantId,
    scopeId,
    subjectId,
  );
  const rewritten: string[] = [];
  for (const row of rows) {
    const body = brokerBodyWithoutSubject(row.kind, row.body, subjectId, at);
    if (body === null) continue;
    sql.run('UPDATE broker_messages SET body = ? WHERE id = ?', body, row.id);
    rewritten.push(row.id);
  }
  // Each receiver's error text goes with its message, and wherever it names the subject (#1632's
  // rule), at every receiver and in every state: pending, delivered, dead.
  sql.run(
    `UPDATE broker_deliveries SET last_error = ?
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
  // #3469: what the relay keeps for this scope (`broker-relay-erasure.ts`).
  eraseSubjectFromRelay(sql, target, rewritten);
  return { messages: rewritten.length };
}

/**
 * The messages of one handoff with every tombstoned subject's content taken out, before the store
 * keeps them: a handoff the scope read before an erasure, arriving after it, stores nothing in the
 * clear. Messages of a scope with no tombstone pass as they are. A tombstone read that fails throws,
 * so the handoff is not acknowledged and the scope retries it: fail closed.
 */
export function screenErasedSubjects(sql: BrokerSql, messages: readonly BrokerMessage[]): BrokerMessage[] {
  const tombstones = new Map<string, { subject_id: string; erased_at: string }[]>();
  const of = (m: BrokerMessage) => {
    const key = `${m.tenantId}/${m.scopeId}`;
    let found = tombstones.get(key);
    if (!found) {
      found = sql.all<{ subject_id: string; erased_at: string }>(
        'SELECT subject_id, erased_at FROM broker_erased_subjects WHERE tenant_id = ? AND scope_id = ?',
        m.tenantId,
        m.scopeId,
      );
      tombstones.set(key, found);
    }
    return found;
  };
  return messages.map((m) => {
    let body = m.body;
    for (const t of of(m)) {
      if (!body.includes(t.subject_id)) continue;
      body = brokerBodyWithoutSubject(m.kind, body, t.subject_id, t.erased_at) ?? body;
    }
    return body === m.body ? m : { ...m, body };
  });
}
