/**
 * engine-invites' event contract (#696) — what a VERTICAL imports so that
 * consuming this engine by event is checked rather than guessed.
 *
 * TYPES, plus one stamp, plus each payload's schema. The runtime contract is still the fat
 * payload and **the consumer's own Zod parse** (kernel `EventContract`,
 * `packages/kernel/src/scope-host.ts`); `emitInvitesEvent` forwards to `ctx.emit`, adding only the
 * `schemaVersion` it stamps from `invitesEventVersions` (#1597). The payload schemas
 * (`invitesEventPayloads`, #3367) are declarative: the module states them in `emittedPayloads`
 * so the generated `asyncapi.json` carries each payload as JSON Schema, and nothing parses an
 * emission with them.
 *
 * VERTICAL-FACING ONLY. A sibling engine consuming one of these must NOT import
 * it — R1 (star topology) forbids the import, and the defensive parse is what
 * lets an engine ride out #128's dual-emit window. The same holds for the
 * connector executor behind `member.add-requested`: it is host code outside this
 * scope, and it parses.
 *
 * **Identifiers never appear.** Every payload here is `piiClass: 'none'` and
 * that is a claim about the fields, not a default: the invited identifier is
 * hashed before it touches storage and is on no event, which is what keeps this
 * surface non-enumerable. A field added here must keep that true.
 *
 * **No completion group.** A group says two events report ONE fact by different
 * routes, so handling a subset strands the entity. `invites.accepted` and
 * `member.add-requested` come closest — they are emitted together by the same
 * call — but they report two different facts to two different readers: the
 * invitation is settled, and a membership must now be written by an executor
 * outside this scope (K-22 §4.2). A vertical reading only the first is not
 * making the mistake #696 was filed for.
 *
 * Additive, like every other engine surface: a new event type may appear, an
 * existing payload field does not change shape without a `schemaVersion` bump.
 */
import { z, type DomainEventInput } from '@substrat-run/contracts';
import type { EmittedPayload, OperationContext } from '@substrat-run/kernel';

import { invitation } from './entities.js';
import { invitesOperations } from './operations.js';

/**
 * An invitation was recorded.
 *
 * Notably absent: who it was sent to. The identifier is hashed before storage
 * and never leaves the engine, so this event names an organisation and a role
 * and nobody at all.
 */
export interface InvitesSentPayload {
  invitationId: string;
  orgId: string;
  roleKey: string;
  /** ISO 8601. An invitation past this reads `expired` without the row being touched. */
  expiresAt: string;
}

/**
 * An invitation was accepted, by the principal who accepted it.
 *
 * `principal` is a ULID, not an identifier — it names nobody outside the
 * platform, and without it the event would describe an acceptance by no one.
 */
export interface InvitesAcceptedPayload {
  invitationId: string;
  orgId: string;
  roleKey: string;
  principal: string;
}

/** An outstanding invitation was withdrawn. */
export interface InvitesRevokedPayload {
  invitationId: string;
}

/**
 * The connector seam's request (K-22 §4.2).
 *
 * The engine cannot write a membership tuple — it is tenant-wide directory
 * state, outside this scope's transaction — so it asks and an executor effects.
 * Deliberately fat (D-19): that executor must never need a cross-module read to
 * act, which is why the tenant is on the payload rather than inferred.
 */
export interface MemberAddRequestedPayload {
  principal: string;
  orgId: string;
  tenantId: string;
  roleKey: string;
  invitationId: string;
}

/**
 * engine-invites' event contract — the four event types this engine emits and
 * the payload each one carries.
 *
 * Satisfies the kernel's `EventContract`, so a vertical writes
 * `consumersFor<[InvitesEvents]>()({ … })` and gets typed payloads plus
 * rejection of an event type this engine does not emit.
 */
export type InvitesEvents = {
  events: {
    'invites.sent': InvitesSentPayload;
    'invites.accepted': InvitesAcceptedPayload;
    'invites.revoked': InvitesRevokedPayload;
    /** Not in this engine's namespace on purpose — it is addressed to an executor. */
    'member.add-requested': MemberAddRequestedPayload;
  };
};

/** Every event type this engine emits. */
export type InvitesEventType = keyof InvitesEvents['events'];

/**
 * Every event type this engine emits, and the `schemaVersion` each is emitted at.
 *
 * The ONE home for that number (#1597): `emitInvitesEvent` stamps it onto every
 * emission and the manifest's `emits` is derived from it below, so the two cannot
 * drift. `satisfies` holds it to exactly the types `InvitesEvents` declares — a type
 * missing here, or one the map does not know, is a compile error. Bumping a
 * version is K-39's REPLACE: change it here, and the payload type beside it.
 */
export const invitesEventVersions = {
  'invites.sent': 1,
  'invites.accepted': 1,
  'invites.revoked': 1,
  'member.add-requested': 1,
} as const satisfies Record<InvitesEventType, number>;

/** The manifest's `events.emits`, read off {@link invitesEventVersions} — never hand-declared. */
export const invitesEmitDeclarations: { type: string; schemaVersion: number }[] = Object.entries(
  invitesEventVersions,
).map(([type, schemaVersion]) => ({ type, schemaVersion }));

/**
 * `ctx.emit`, with the event type and its payload welded together.
 *
 * This is what stops `InvitesEvents` becoming a description nothing holds in
 * agreement. `ctx.emit` takes `payload: unknown`, so a map declared beside the
 * emit sites would be checked by nobody and could rot silently into a lie a
 * vertical compiles against. Routing every emit through here makes the map the
 * *source*: rename a payload field on one side and the other side fails to
 * compile, and emitting a type the map does not declare fails too.
 *
 * Its one runtime act is stamping `schemaVersion` from `invitesEventVersions` onto
 * the event (#1597); everything else is forwarded to `ctx.emit` unchanged.
 */
export function emitInvitesEvent<K extends InvitesEventType>(
  ctx: OperationContext,
  event: Omit<DomainEventInput, 'type' | 'payload' | 'schemaVersion'> & {
    type: K;
    payload: InvitesEvents['events'][K];
  },
): void {
  ctx.emit({ ...event, schemaVersion: invitesEventVersions[event.type] });
}

/**
 * Each event's payload as a Zod schema (#3367), for `invitesModule.emittedPayloads` and through
 * it the generated `asyncapi.json`, which until now said every message this engine sends was
 * undeclared.
 *
 * Every field is the parser that already holds the value it carries, never a restatement: what a
 * send took in is `invites/send`'s input, what an accept reads back is the published `invitation`
 * row's (`accepted_by` is where the accepting principal is written), and a revoke's id is
 * `invites/revoke`'s input. `member.add-requested`'s `tenantId` is the scope's own, which no
 * schema of this engine holds; it is a string, as the membership executor reads it. No field
 * names a person: the invited identifier is on no schema here, as it is on no payload.
 *
 * Held to the payload types above at compile time by `payloadSchemasFor` (both directions, every
 * type), and to what is emitted by `test/emitted-payloads.test.ts`, which parses the outbox.
 */
const sendInput = invitesOperations['invites/send'].input.shape;
// The principal `invites/accept` wrote into `accepted_by`: never null once it is on an event.
const acceptedBy = invitation.shape.accepted_by.unwrap();

export const invitesEventPayloads = payloadSchemasFor<InvitesEvents['events']>()({
  'invites.sent': z.object({
    invitationId: invitation.shape.id,
    orgId: sendInput.orgId,
    roleKey: sendInput.roleKey,
    expiresAt: invitation.shape.expires_at,
  }),
  'invites.accepted': z.object({
    invitationId: invitation.shape.id,
    orgId: invitation.shape.org_id,
    roleKey: invitation.shape.role_key,
    principal: acceptedBy,
  }),
  'invites.revoked': z.object({
    invitationId: invitesOperations['invites/revoke'].input.shape.invitationId,
  }),
  'member.add-requested': z.object({
    principal: acceptedBy,
    orgId: invitation.shape.org_id,
    tenantId: z.string(),
    roleKey: invitation.shape.role_key,
    invitationId: invitation.shape.id,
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

/** `ModuleRegistration.emittedPayloads` for `invitesModule`: one entry per type it emits, at its version. */
export const invitesEmittedPayloads: readonly EmittedPayload[] = (
  Object.keys(invitesEventVersions) as InvitesEventType[]
).map((type) => ({ type, schemaVersion: invitesEventVersions[type], payload: invitesEventPayloads[type] }));
