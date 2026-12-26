/**
 * engine-protocol's event contract (#696) — what a VERTICAL imports so that
 * consuming this engine is checked rather than guessed.
 *
 * ## Why this file exists
 *
 * Composing an engine by CALL has been typed since the in-scope functions
 * shipped. Composing one by EVENT was three plain strings and an `unknown`: the
 * key was `string`, the payload was `unknown`, and every consumer hand-wrote the
 * shape it was handed as a cast with every field optional. That cost a live
 * vertical a production defect — it consumed `protocol.signed` and not
 * `protocol.countersigned`, and since completion rides on whoever signs LAST,
 * every multi-party contract stayed `pending` for ever while the engine held the
 * document `signed`.
 *
 * `ProtocolEvents` is the map, `completionGroups` is the part that catches that
 * exact bug, and `emitProtocolEvent` is what keeps the map honest: every emit
 * site in this engine goes through it, so the declared payload and the emitted
 * literal cannot drift apart without `tsc` saying so.
 *
 * ## Types, plus one stamp — nothing else changes at runtime
 *
 * The runtime contract is still the fat payload and **the consumer's own Zod
 * parse** (kernel `EventContract`, `packages/kernel/src/scope-host.ts`).
 * Importing a producer's validator is what turns version skew into a crash
 * instead of a tolerated absence; these types are for the compiler, not for the
 * boundary. `emitProtocolEvent` is not erased — it is a real call that forwards
 * to `ctx.emit`, adding only the `schemaVersion` it stamps from
 * `protocolEventVersions` (#1597); nothing else about the emitted event differs.
 * The payload schemas (`protocolEventPayloads`, #3367) are declarative too: the
 * module states them in `emittedPayloads` so the generated `asyncapi.json`
 * carries each payload as JSON Schema, and nothing parses an emission with them.
 *
 * ## VERTICAL-FACING ONLY
 *
 * A sibling engine consuming `protocol.signed` must NOT import this — R1 (star
 * topology) forbids the import, and the defensive parse is what lets an engine
 * ride out #128's dual-emit window. `engine-invoicing` consuming
 * `workorder.completed` through its own Zod view is the correct shape and stays
 * so. A vertical is in a different position on every count: it already imports
 * the engines, it knows which are composed, and it ships and upgrades them as
 * one unit.
 *
 * Additive, like every other engine surface: a new event type may appear, an
 * existing payload field does not change shape without a `schemaVersion` bump.
 */
import {
  attachmentRecord,
  entityRef,
  sealedCell,
  z,
  type DomainEventInput,
  type EntityRef,
} from '@substrat-run/contracts';
import type { EmittedPayload, OperationContext } from '@substrat-run/kernel';

import { protocolInstanceRow } from './entities.js';
import {
  bindDocumentInput,
  cancelSignatureRequestsInput,
  checklistContent,
  declineSignatureInput,
  documentContent,
  fillProtocolInput,
  instantiateProtocolInput,
  requestSignaturesInput,
  signatory,
  type Signatory,
} from './inputs.js';
import { protocolOperations } from './operations.js';
import { protocolResponseRow, protocolSignatureRequestRow, protocolSignatureRow, protocolTemplateRow } from './schemas.js';

/**
 * The entity an instance binds to, as it rides every payload here.
 *
 * An `EntityRef`, given its own name because the engine is entity-agnostic and
 * the two refs on one event are easy to confuse: this is whatever the vertical
 * bound the protocol TO, never the protocol itself (that is the envelope's
 * `entity`).
 */
export type ProtocolSubjectRef = EntityRef;

/** A protocol instance was started on a vertical entity. */
export interface ProtocolInstantiatedPayload {
  instanceId: string;
  templateKey: string;
  templateVersion: number;
  title: string;
  contentKind: 'checklist' | 'document';
  entity: ProtocolSubjectRef;
}

/** One append to a checklist's answer history — never an edit of an earlier one. */
export interface ProtocolResponseRecordedPayload {
  instanceId: string;
  responseId: string;
  itemKey: string;
  /** Booleans for checks; strings for measurements and text (decimals stay strings, K-14). */
  value: boolean | string;
  entity: ProtocolSubjectRef;
}

/** Vertical-owned document content was bound to an open document protocol. */
export interface ProtocolContentBoundPayload {
  instanceId: string;
  templateKey: string;
  templateVersion: number;
  /** Vertical vocabulary for what this is — 'avtal', 'styrelserapport'. */
  documentType: string;
  /** The vertical entity holding the real content. */
  contentRef: EntityRef;
  /** The hash the VERTICAL computed over its own rows, per the template's `hashRecipe`. */
  boundHash: string;
  /** The attachment holding the bytes a signatory is shown; null when nothing was rendered (#711). */
  documentAttachmentId: string | null;
  /** The kernel's hash of those bytes at upload; null whenever the id is. */
  documentSha256: string | null;
  entity: ProtocolSubjectRef;
}

/** One party on a dispatched signature request set. */
export interface ProtocolRequestedParty {
  requestId: string;
  label: string;
  kind: 'principal' | 'external';
  ref: string | null;
  signatureKind: 'primary' | 'counter';
  /** Resolved here rather than at the connector — a party that said nothing reads `basic` (#620). */
  authLevel: 'basic' | 'strong';
  /**
   * The step this party signs in, as the caller gave it (#4703). Present only when the
   * caller named one: an event for a request that named none is exactly what it was.
   */
  signOrder?: number;
  /** How to reach this party, sealed to the connection that will send the document (#687). */
  contact: { keyId: string; ciphertext: string } | null;
}

/**
 * The content is frozen and named parties have been asked to sign it.
 *
 * Deliberately fat: a connector dispatching this must never need a cross-module
 * read, so the recipient list, the hash, the bound document and the sealed
 * contacts all travel with the event.
 */
export interface ProtocolSignaturesRequestedPayload {
  instanceId: string;
  templateKey: string;
  templateVersion: number;
  /**
   * What the signatory is shown the document as (#1926): the caller's `title`,
   * else the template's. Every event emitted since #1926 carries it, resolved.
   *
   * Optional all the same: it was added at schemaVersion 1, and an event emitted
   * before it — still deliverable on a retry or a replay — has none. A newly
   * required field at an unchanged version is the break D-22 forbids, so a
   * consumer handles its absence (the Scrive connector names the document by
   * `templateKey` then).
   */
  title?: string;
  entity: ProtocolSubjectRef;
  /** 'scrive', 'bankid' — the provider a connector will dispatch to. */
  method: string;
  contentHash: string;
  contentRef: EntityRef | null;
  boundHash: string | null;
  documentAttachmentId: string | null;
  parties: ProtocolRequestedParty[];
}

/** A requested party refused, or the provider timed them out. */
export interface ProtocolSignatureDeclinedPayload {
  instanceId: string;
  requestId: string;
  templateKey: string;
  entity: ProtocolSubjectRef;
  partyLabel: string;
  outcome: 'declined' | 'expired';
  reason: string;
}

/** An outstanding request set was withdrawn and the instance thawed back to `open`. */
export interface ProtocolSignaturesCancelledPayload {
  instanceId: string;
  templateKey: string;
  entity: ProtocolSubjectRef;
  /** How many pending requests the withdrawal actually resolved. */
  cancelled: number;
  reason: string;
}

/**
 * The parties who have not signed were asked to be reminded (#5268). **The event alone does not mean a
 * reminder was sent**: it is the order to the signing connector, which sends one and settles its own
 * delivery; where that delivery's status is read is the connector's page. A provider's reminder reaches
 * everyone who has not signed, so the event names each pending party whose signing step has begun
 * — the ones the engine means to remind — and the connector reminds the document once.
 */
export interface ProtocolSignaturesRemindedPayload {
  instanceId: string;
  templateKey: string;
  entity: ProtocolSubjectRef;
  /** The pending requests whose step has begun, in step order — whom the reminder concerns. */
  requests: { requestId: string; partyLabel: string; signOrder?: number }[];
  /** `ctx.now()` of the operation — the time the per-instance limit counts from. */
  remindedAt: string;
}

/**
 * What BOTH completion events carry — the shared `base` of `emitSignatureEvent`,
 * named so a consumer can see that the two agree by construction.
 *
 * Not itself an event payload: `protocol.signed` is exactly this, and
 * `protocol.countersigned` is this with `signedBy` re-pointed and two fields
 * added. The split is real and is NOT to be collapsed — see
 * `ProtocolCountersignedPayload`.
 */
export interface ProtocolSignatureBase {
  instanceId: string;
  templateKey: string;
  templateVersion: number;
  entity: ProtocolSubjectRef;
  method: string;
  contentHash: string;
  /** Document kind: what was signed lives in the vertical, so this is the pointer, not the content. */
  contentRef: EntityRef | null;
  boundHash: string | null;
  /** The document the signatory was SHOWN (#711); null for a checklist. */
  documentAttachmentId: string | null;
  /** Fat: the frozen answers travel with the event (checklist kind). */
  responses: Record<string, unknown>;
  signatory: Signatory;
  evidenceRef: string | null;
  signedAt: string;
  /** False while other requested parties are still outstanding. */
  complete: boolean;
  signatories: Signatory[];
}

/**
 * The primary signature. `signedBy` is the party who just signed.
 */
export interface ProtocolSignedPayload extends ProtocolSignatureBase {
  signedBy: string;
}

/**
 * An ADDITIONAL signature on the same frozen content.
 *
 * `signedBy` genuinely differs from `protocol.signed` and that is why these are
 * two types rather than one: here it is re-pointed at the PRIMARY signatory and
 * is nullable (that row can be gone), while the party who just signed arrives in
 * `countersignedBy`. A shared payload type would hide exactly the confusion the
 * split exists to prevent.
 */
export interface ProtocolCountersignedPayload extends ProtocolSignatureBase {
  /** The PRIMARY signatory, or null if that row is gone. */
  signedBy: string | null;
  /** The party who just counter-signed. */
  countersignedBy: string;
  countersignatory: Signatory;
}

/** A protocol was superseded. Voiding never deletes. */
export interface ProtocolVoidedPayload {
  instanceId: string;
  entity: ProtocolSubjectRef;
  previousStatus: 'open' | 'pending_signature' | 'signed' | 'voided';
  reason: string;
}

/**
 * engine-protocol's event contract — the nine event types this engine emits and
 * the payload each one carries, plus the one set of events that report the same
 * fact by different routes.
 *
 * Satisfies the kernel's `EventContract`, so a vertical writes
 * `consumersFor<[ProtocolEvents]>()({ … })` and gets typed payloads, rejection
 * of an event type this engine does not emit, and — via `completionGroups` — a
 * compile error naming the completion event it forgot.
 */
export type ProtocolEvents = {
  events: {
    'protocol.instantiated': ProtocolInstantiatedPayload;
    'protocol.response-recorded': ProtocolResponseRecordedPayload;
    'protocol.content-bound': ProtocolContentBoundPayload;
    'protocol.signatures-requested': ProtocolSignaturesRequestedPayload;
    'protocol.signature-declined': ProtocolSignatureDeclinedPayload;
    'protocol.signatures-cancelled': ProtocolSignaturesCancelledPayload;
    'protocol.signatures-reminded': ProtocolSignaturesRemindedPayload;
    'protocol.signed': ProtocolSignedPayload;
    'protocol.countersigned': ProtocolCountersignedPayload;
    'protocol.voided': ProtocolVoidedPayload;
  };
  /**
   * Completion rides on whoever signs LAST — a two-party contract completes as a
   * COUNTERSIGNATURE, and `complete: true` is on both events. Handling one and
   * not the other is the production defect #696 was filed for, so the kernel
   * demands both once either is handled.
   */
  completionGroups: {
    signature: 'protocol.signed' | 'protocol.countersigned';
  };
};

/** Every event type this engine emits. */
export type ProtocolEventType = keyof ProtocolEvents['events'];

/**
 * Every event type this engine emits, and the `schemaVersion` each is emitted at.
 *
 * The ONE home for that number (#1597): `emitProtocolEvent` stamps it onto every
 * emission and the manifest's `emits` is derived from it below, so the two cannot
 * drift. `satisfies` holds it to exactly the types `ProtocolEvents` declares — a type
 * missing here, or one the map does not know, is a compile error. Bumping a
 * version is K-39's REPLACE: change it here, and the payload type beside it.
 */
export const protocolEventVersions = {
  'protocol.instantiated': 1,
  'protocol.response-recorded': 1,
  'protocol.content-bound': 1,
  'protocol.signatures-requested': 1,
  'protocol.signature-declined': 1,
  'protocol.signatures-cancelled': 1,
  'protocol.signatures-reminded': 1,
  'protocol.signed': 1,
  'protocol.countersigned': 1,
  'protocol.voided': 1,
} as const satisfies Record<ProtocolEventType, number>;

/** The manifest's `events.emits`, read off {@link protocolEventVersions} — never hand-declared. */
export const protocolEmitDeclarations: { type: string; schemaVersion: number }[] = Object.entries(
  protocolEventVersions,
).map(([type, schemaVersion]) => ({ type, schemaVersion }));

/**
 * `ctx.emit`, with the event type and its payload welded together.
 *
 * This is what stops `ProtocolEvents` becoming a description nothing holds in
 * agreement. `ctx.emit` takes `payload: unknown`, so an event map declared
 * beside the emit sites would be checked by nobody and could rot silently into a
 * lie a vertical compiles against. Routing every emit through here makes the map
 * the *source*: rename a payload field on one side and the other side fails to
 * compile, and emitting a type the map does not declare fails too.
 *
 * Its one runtime act is stamping `schemaVersion` from `protocolEventVersions` onto
 * the event (#1597); everything else is forwarded to `ctx.emit` unchanged.
 */
export function emitProtocolEvent<K extends ProtocolEventType>(
  ctx: OperationContext,
  event: Omit<DomainEventInput, 'type' | 'payload' | 'schemaVersion'> & {
    type: K;
    payload: ProtocolEvents['events'][K];
  },
): void {
  ctx.emit({ ...event, schemaVersion: protocolEventVersions[event.type] });
}

/**
 * Each event's payload as a Zod schema (#3367), for `protocolModule.emittedPayloads` and through
 * it the generated `asyncapi.json`, which until now said every `protocol.*` message was
 * undeclared.
 *
 * Every field is the parser that already holds the value it carries, never a restatement: an
 * instance's id, template, status, bound hash and document are the stored `protocolInstanceRow`'s,
 * a template's key, version and title `protocolTemplateRow`'s, a response, a signature and a
 * request party the stored rows' they are read back from, a value that came in is the input
 * schema's that parsed it (`fillProtocolInput`, `bindDocumentInput`, `requestSignaturesInput`,
 * the decline, cancel and void inputs), a signatory is `signatory`, a party's sealed contact is
 * contracts' `sealedCell`, and a rendered document's hash is `attachmentRecord`'s. The vertical
 * entity a protocol is about, and the content a document binds, are `entityRef`s.
 *
 * `protocol.signatures-cancelled`'s `cancelled` is a count no schema held before; it is a
 * non-negative integer. A signature's `complete` is a boolean, and its `responses` the frozen
 * answers keyed by item, carried as they were recorded.
 *
 * Held to the payload types above at compile time by `payloadSchemasFor` (both directions, every
 * type), and to what is emitted by `test/emitted-payloads.test.ts`, which parses the outbox.
 */
const instance = protocolInstanceRow.shape;
const request = protocolSignatureRequestRow.shape;
const signature = protocolSignatureRow.shape;

const signatureBase = z.object({
  instanceId: instance.id,
  templateKey: instance.template_key,
  templateVersion: instance.template_version,
  entity: entityRef,
  method: signature.method,
  contentHash: signature.content_hash,
  contentRef: entityRef.nullable(),
  boundHash: instance.bound_hash,
  documentAttachmentId: instance.document_attachment_id,
  responses: z.record(z.string(), z.unknown()),
  signatory,
  evidenceRef: signature.evidence_ref,
  signedAt: signature.signed_at,
  complete: z.boolean(),
  signatories: z.array(signatory),
});

export const protocolEventPayloads = payloadSchemasFor<ProtocolEvents['events']>()({
  'protocol.instantiated': z.object({
    instanceId: instance.id,
    templateKey: protocolTemplateRow.shape.key,
    templateVersion: protocolTemplateRow.shape.version,
    title: protocolTemplateRow.shape.title,
    contentKind: z.union([checklistContent.shape.kind, documentContent.shape.kind]),
    entity: instantiateProtocolInput.shape.entity,
  }),
  'protocol.response-recorded': z.object({
    instanceId: instance.id,
    responseId: protocolResponseRow.shape.id,
    itemKey: fillProtocolInput.shape.itemKey,
    value: fillProtocolInput.shape.value,
    entity: entityRef,
  }),
  'protocol.content-bound': z.object({
    instanceId: instance.id,
    templateKey: instance.template_key,
    templateVersion: instance.template_version,
    documentType: documentContent.shape.documentType,
    contentRef: bindDocumentInput.shape.contentRef,
    boundHash: bindDocumentInput.shape.contentHash,
    documentAttachmentId: instance.document_attachment_id,
    documentSha256: attachmentRecord.shape.sha256.nullable(),
    entity: entityRef,
  }),
  'protocol.signatures-requested': z.object({
    instanceId: instance.id,
    templateKey: instance.template_key,
    templateVersion: instance.template_version,
    // The request's own title, or the template's when it named none.
    title: protocolTemplateRow.shape.title.optional(),
    entity: entityRef,
    method: requestSignaturesInput.shape.method,
    contentHash: request.content_hash,
    contentRef: entityRef.nullable(),
    boundHash: instance.bound_hash,
    documentAttachmentId: instance.document_attachment_id,
    parties: z.array(
      z.object({
        requestId: request.id,
        label: request.party_label,
        kind: request.party_kind,
        ref: request.party_ref,
        signatureKind: request.signature_kind,
        // Resolved at request time: a party that named no level reads `basic`.
        authLevel: request.auth_level.unwrap(),
        signOrder: request.sign_order.unwrap().optional(),
        contact: sealedCell.nullable(),
      }),
    ),
  }),
  'protocol.signature-declined': z.object({
    instanceId: instance.id,
    requestId: request.id,
    templateKey: instance.template_key,
    entity: entityRef,
    partyLabel: request.party_label,
    // The status the decline resolved the request to.
    outcome: request.status.extract(['declined', 'expired']),
    reason: declineSignatureInput.shape.reason,
  }),
  'protocol.signatures-cancelled': z.object({
    instanceId: instance.id,
    templateKey: instance.template_key,
    entity: entityRef,
    cancelled: z.number().int().nonnegative(),
    reason: cancelSignatureRequestsInput.shape.reason,
  }),
  'protocol.signatures-reminded': z.object({
    instanceId: instance.id,
    templateKey: instance.template_key,
    entity: entityRef,
    requests: z.array(
      z.object({ requestId: request.id, partyLabel: request.party_label, signOrder: request.sign_order.unwrap().optional() }),
    ),
    remindedAt: instance.reminded_at.unwrap(),
  }),
  'protocol.signed': signatureBase.extend({ signedBy: signature.signed_by }),
  'protocol.countersigned': signatureBase.extend({
    signedBy: signature.signed_by.nullable(),
    countersignedBy: signature.signed_by,
    countersignatory: signatory,
  }),
  'protocol.voided': z.object({
    instanceId: instance.id,
    entity: entityRef,
    previousStatus: instance.status,
    reason: protocolOperations['protocol/void'].input.shape.reason,
  }),
});

/** `true` when `A` and `B` are assignable to each other. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * Identity at run time. At compile time it takes one schema per key of the payload map `M`, and
 * refuses an entry whose parsed output is not exactly that key's payload type — assignable both
 * ways, so a field the schema adds, drops or makes optional against the type is a compile error
 * rather than a published contract that disagrees with what is emitted. Every engine that states
 * its payloads carries the same helper: engines share code only through the kernel and contracts.
 */
function payloadSchemasFor<M>() {
  return <S extends { [K in keyof M]: z.ZodType<M[K]> }>(
    schemas: S & { [K in keyof M]: Same<z.output<S[K]>, M[K]> extends true ? unknown : 'output differs from the payload type' },
  ): S => schemas;
}

/** `ModuleRegistration.emittedPayloads` for `protocolModule`: one entry per type it emits, at its version. */
export const protocolEmittedPayloads: readonly EmittedPayload[] = (
  Object.keys(protocolEventVersions) as ProtocolEventType[]
).map((type) => ({ type, schemaVersion: protocolEventVersions[type], payload: protocolEventPayloads[type] }));
