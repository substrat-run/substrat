import { describe, expect, it } from 'vitest';
import {
  connectorDispatchPayload,
  domainEvent,
  eventId,
  instant,
  scopeId,
  tenantId,
  withUpstreamReference,
  type ConnectorDispatchPayload,
} from '@substrat-run/contracts';
import {
  connectorDeliveryWithoutSubject,
  intentPayloadCarriesSubject,
  platformIntentFailureMessage,
  platformRequestRedactionQuery,
  REDACTED_INTENT_MARKER,
  ulid,
} from '../src/index.js';
import { intentIdOfFailureMessage, redactedIntentPayload } from '../src/subject-redaction.js';

/**
 * The decision behind the intent journal's half of a subject erasure (#1600).
 *
 * The adapters are held to the BEHAVIOUR by the shared contract suite; this holds the
 * predicate to the CONTRACT TYPE. Everything below is built through
 * `connectorDispatchPayload` / `domainEvent` rather than from a hand-copied literal, so a
 * field rename on the envelope breaks this file instead of quietly making the predicate
 * blind to the one payload shape it exists for.
 */
describe('subject redaction — which intents an erasure selects', () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());

  const dispatchFor = (subject: string, said: string, piiClass = 'direct'): string => {
    const payload = {
      executorId: 'signer',
      event: domainEvent.parse({
        id: eventId.parse(ulid()),
        type: 'protocol.signatures-requested',
        schemaVersion: 1,
        occurredAt: instant.parse(new Date().toISOString()),
        tenantId: t,
        scopeId: s,
        actor: { system: '@substrat-run/engine-protocol' },
        entity: { entityType: 'protocol', entityId: ulid() },
        piiClass,
        subjectId: subject,
        payload: { senderParty: { label: said }, parties: [{ label: said }] },
      }),
    } satisfies ConnectorDispatchPayload;
    return JSON.stringify(connectorDispatchPayload.parse(payload));
  };

  it('selects the routed copy of an event the outbox redaction would redact', () => {
    const subject = ulid();
    expect(intentPayloadCarriesSubject(dispatchFor(subject, 'Anna Ek'), subject)).toBe(true);
  });

  it('spares another subject — the same shape, a different person', () => {
    expect(intentPayloadCarriesSubject(dispatchFor(ulid(), 'Bo Lund'), ulid())).toBe(false);
  });

  it("spares a `piiClass: 'none'` event, exactly as the outbox does", () => {
    // `subject_id = ? AND pii_class != 'none'` is the outbox's whole predicate. A COPY of
    // an event judged more harshly than its original is incoherent, not stricter.
    const subject = ulid();
    expect(intentPayloadCarriesSubject(dispatchFor(subject, 'Anna Ek', 'none'), subject)).toBe(
      false,
    );
  });

  it('finds an envelope at any depth, so the rule is about events and not about kinds', () => {
    const subject = ulid();
    const nested = JSON.stringify({
      batch: [{ wrapper: { inner: JSON.parse(dispatchFor(subject, 'Anna Ek')) } }],
    });
    expect(intentPayloadCarriesSubject(nested, subject)).toBe(true);
  });

  it('declines a payload that merely mentions the id with no classified event', () => {
    // `archive-scope`-shaped: an id is a reference, not a declaration that this payload
    // holds the person's data — and there is no `piiClass` here to say otherwise.
    const subject = ulid();
    expect(intentPayloadCarriesSubject(JSON.stringify({ scopeId: subject }), subject)).toBe(false);
  });

  it('declines its own tombstone, so a re-run after a crash converges', () => {
    const subject = ulid();
    const tombstone = redactedIntentPayload(subject, new Date().toISOString());
    expect(JSON.parse(tombstone)).toHaveProperty(REDACTED_INTENT_MARKER);
    expect(intentPayloadCarriesSubject(tombstone, subject)).toBe(false);
  });

  it('is not talked out of the walk by a payload merely WEARING the marker key', () => {
    // #1600 review. An intent payload is `unknown` and module code chooses it, so a
    // short-circuit on the key's presence made this a payload the erasure stepped past
    // with the envelope still in it. The tombstone is recognised by being the WHOLE
    // payload; anything beside the marker is walked and judged on its own contents.
    const subject = ulid();
    const dispatch = JSON.parse(dispatchFor(subject, 'Anna Ek')) as Record<string, unknown>;
    for (const decoy of [false, null, 0, 'yes', { reason: 'subject-erasure' }]) {
      const wearing = JSON.stringify({ [REDACTED_INTENT_MARKER]: decoy, ...dispatch });
      expect(intentPayloadCarriesSubject(wearing, subject)).toBe(true);
    }
    // And nested one level down, where the walk — not the top-level check — is what looks.
    const buried = JSON.stringify({
      batch: [{ [REDACTED_INTENT_MARKER]: { reason: 'subject-erasure' }, ...dispatch }],
    });
    expect(intentPayloadCarriesSubject(buried, subject)).toBe(true);
  });

  it('still declines a tombstone that later grows a field', () => {
    // Idempotency must not depend on the tombstone's exact inner shape: a payload that is
    // nothing BUT a tombstone has nothing beside it for the erasure to reach.
    const subject = ulid();
    const grown = JSON.stringify({
      [REDACTED_INTENT_MARKER]: { reason: 'subject-erasure', subjectId: subject, at: 'x', by: 'staff' },
    });
    expect(intentPayloadCarriesSubject(grown, subject)).toBe(false);
  });

  it('the tombstone is refused by the handler that would have drained the intent', () => {
    // The backstop under "never silently drain a redacted intent": even a drain that read
    // the row before the redaction and parses it after must fail loudly, not deliver a
    // shape it can read halfway.
    const parsed = connectorDispatchPayload.safeParse(
      JSON.parse(redactedIntentPayload(ulid(), new Date().toISOString())),
    );
    expect(parsed.success).toBe(false);
  });

  it('declines a payload that is not JSON rather than guessing at it', () => {
    expect(intentPayloadCarriesSubject('not json at all', ulid())).toBe(false);
  });

  it('narrows the candidate read to the id as the payload actually spells it', () => {
    const subject = ulid();
    const q = platformRequestRedactionQuery(subject);
    expect(q.sql).toContain('instr(payload, ?)');
    // A ULID needs no JSON escaping, so the needle IS the id — and the escaped form is
    // what is bound, so a subject id that did need escaping would still be found.
    expect(q.params).toEqual([subject]);
    expect(dispatchFor(subject, 'Anna Ek')).toContain(q.params[0]!);
  });

  it('empties a routed connector delivery to its envelope, and only a connector kind', () => {
    const subject = ulid();
    const routed = dispatchFor(subject, 'Anna Ek');
    const emptied = connectorDeliveryWithoutSubject('connector:signer', routed, subject);
    expect(emptied).not.toContain('Anna Ek');
    const { payload: _gone, ...envelope } = JSON.parse(routed).event;
    expect(JSON.parse(emptied as string)).toEqual({ executorId: 'signer', event: { ...envelope, payload: null } });
    // The drain parses what it is handed: the emptied delivery still is one.
    expect(connectorDispatchPayload.parse(JSON.parse(emptied as string)).event.payload).toBeNull();
    // A re-run finds it emptied; another kind, another subject or a `none` event is not this rule's.
    expect(connectorDeliveryWithoutSubject('connector:signer', emptied as string, subject)).toBe('kept');
    expect(connectorDeliveryWithoutSubject('send-email', routed, subject)).toBeNull();
    expect(connectorDeliveryWithoutSubject('connector:signer', routed, ulid())).toBeNull();
    expect(connectorDeliveryWithoutSubject('connector:signer', dispatchFor(subject, 'Anna Ek', 'none'), subject)).toBeNull();
  });

  it('leaves any shape but the platform\'s own to the general rule', () => {
    // Module code can enqueue under a `connector:` kind, and a key this rule does not know may hold text.
    const subject = ulid();
    const event = JSON.parse(dispatchFor(subject, 'Anna Ek')).event;
    const besideEvent = JSON.stringify({ executorId: 'signer', event, note: 'Anna Ek' });
    const inEnvelope = JSON.stringify({ executorId: 'signer', event: { ...event, note: 'Anna Ek' } });
    const nested = JSON.stringify({ executorId: 'signer', event: { ...event, entity: { ...event.entity, about: { ...event } } } });
    // A key inside an envelope field, which the parse strips: the stored row is not what it reads, full or kept.
    const labelled = { ...event, entity: { ...event.entity, label: 'Anna Ek' } };
    const named = { ...event, actor: { system: 'x', name: 'Anna Ek' } };
    const inside = [labelled, named].flatMap((e) => [e, { ...e, payload: null }].map((ev) => JSON.stringify({ executorId: 'signer', event: ev })));
    for (const payload of [besideEvent, inEnvelope, nested, ...inside]) {
      expect(connectorDeliveryWithoutSubject('connector:signer', payload, subject)).toBeNull();
      expect(intentPayloadCarriesSubject(payload, subject)).toBe(true);
    }
  });
});

describe('subject redaction — the drain failure that quotes an intent (#1632)', () => {
  // The directory half links an ops failure to a tombstoned intent by reading the id back
  // out of the message the drain wrote. Writer and reader are one grammar, and this is what
  // fails if either one changes alone.
  it('reads back the intent id from both of the drain\'s spellings', () => {
    const id = ulid();
    expect(intentIdOfFailureMessage(platformIntentFailureMessage(id, 'failed: HTTP 409'))).toBe(id);
    expect(
      intentIdOfFailureMessage(platformIntentFailureMessage(id, 'gave up after 5 drain attempts — last error: x')),
    ).toBe(id);
  });

  it("#2554: reads past the upstream marker a staff row's text begins with, and only that marker", () => {
    const id = ulid();
    const staff = withUpstreamReference(platformIntentFailureMessage(id, 'failed: internal error; reference = abc123'));
    expect(staff.startsWith('[upstream reference = abc123] platform intent ')).toBe(true);
    expect(intentIdOfFailureMessage(staff)).toBe(id);
    expect(intentIdOfFailureMessage(`[upstream reference = abc123]platform intent ${id} x`)).toBeNull();
    expect(intentIdOfFailureMessage(`[something else] platform intent ${id} x`)).toBeNull();
    expect(intentIdOfFailureMessage(`note: [upstream reference = abc123] platform intent ${id} x`)).toBeNull();
  });

  it('names no intent for a message the drain did not write', () => {
    expect(intentIdOfFailureMessage('deploy failed: platform intent')).toBeNull();
    expect(intentIdOfFailureMessage('platform intent ')).toBeNull();
    expect(intentIdOfFailureMessage(`schedule threw on ${ulid()}`)).toBeNull();
  });
});
