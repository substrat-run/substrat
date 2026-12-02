/**
 * engine-absence' event contract (#696) — what a VERTICAL imports so that
 * consuming this engine by event is checked rather than guessed.
 *
 * TYPES, plus one stamp, plus each payload's schema. The runtime contract is still the fat
 * payload and **the consumer's own Zod parse** (kernel `EventContract`,
 * `packages/kernel/src/scope-host.ts`); `emitAbsenceEvent` forwards to `ctx.emit`, adding only the
 * `schemaVersion` it stamps from `absenceEventVersions` (#1597). The payload schemas
 * (`absenceEventPayloads`, #3367) are declarative: the module states them in `emittedPayloads`
 * so the generated `asyncapi.json` carries each payload as JSON Schema, and nothing parses an
 * emission with them.
 *
 * VERTICAL-FACING ONLY. A sibling engine consuming one of these must NOT import
 * it — R1 (star topology) forbids the import, and the defensive parse is what
 * lets an engine ride out #128's dual-emit window.
 *
 * ## This engine has a completion group, and it is the same shape as protocol's
 *
 * A request leaves `requested` by three routes, and TWO of them write the same
 * terminal status: `cancelAbsence` sets `status = 'cancelled'` and emits
 * `absence.cancelled`; `expireStaleRequests` sets `status = 'cancelled'` too and
 * emits `absence.expired`. One fact, two event names — exactly the split that
 * cost `protocol.signed`/`protocol.countersigned` a production outage.
 *
 * It is the more dangerous of the two, because the second route has no caller: a
 * date-triggered sweep attributed to the schedule (#383). A consumer that
 * handles `absence.cancelled` looks correct in every test anyone writes by hand
 * and strands every auto-expired request in production, where the sweep is the
 * only thing that emits. `completionGroups` is what turns that into a compile
 * error naming `absence.expired`.
 *
 * `absence.decided` is deliberately NOT in that group: a rejection is a
 * different fact from a cancellation, decided by a person, and a consumer may
 * legitimately care about one and not the other.
 *
 * Additive, like every other engine surface: a new event type may appear, an
 * existing payload field does not change shape without a `schemaVersion` bump.
 */
import { entityRef, z, type DomainEventInput, type EntityRef } from '@substrat-run/contracts';
import type { EmittedPayload, OperationContext } from '@substrat-run/kernel';

import {
  absenceEntry,
  absenceRequest,
  configureLeaveTypeInput,
  entryKind,
  isoDate,
  leaveType,
  posDecimal,
  requestAbsenceInput,
  requestStatus,
  signedDecimal,
} from './schemas.js';

/**
 * Who the absence is for, as it rides every payload here.
 *
 * The employee is named by the VERTICAL's own entity — this engine is
 * subject-agnostic. The shreddable `DataSubjectId` that keys erasure travels on
 * the envelope's `subjectId`, never in the payload.
 */
export type AbsenceSubjectRef = EntityRef;

/** A leave type was declared, or its declaration changed. */
export interface AbsenceLeaveTypeConfiguredPayload {
  key: string;
  /** How far below zero a balance of this type may go — a decimal STRING, never a float. */
  floor: string;
  active: boolean;
}

/**
 * One append to the ledger. The ledger is append-only: a correction is a new
 * entry and a cancellation is a compensating `reversal`, never an edit.
 */
export interface AbsenceEntryRecordedPayload {
  entryId: string;
  subject: AbsenceSubjectRef;
  leaveTypeKey: string;
  entryKind: 'accrual' | 'booking' | 'correction' | 'carryover' | 'reversal';
  /** Signed decimal STRING, six places — a booking is negative, an accrual positive. */
  delta: string;
  /** Calendar date (YYYY-MM-DD), not an instant: leave is counted in days. */
  effectiveDate: string;
  /** The request this entry settles, or null for an administrative append. */
  requestId: string | null;
}

/** Someone asked for leave. Nothing has touched the ledger yet. */
export interface AbsenceRequestedPayload {
  requestId: string;
  subject: AbsenceSubjectRef;
  leaveTypeKey: string;
  startDate: string;
  endDate: string;
  /** Non-negative decimal STRING. */
  days: string;
}

/**
 * A request was approved, and the booking entry that took the days is named.
 *
 * The approved and rejected shapes are a discriminated union on `decision` and
 * genuinely differ: `days`, `startDate` and `endDate` ride the approval only,
 * because a rejection changed no balance and has no interval to report. Reading
 * `payload.days` off a rejection used to be a cast that compiled and a screen
 * that said `undefined`.
 */
export interface AbsenceApprovedPayload {
  requestId: string;
  subject: AbsenceSubjectRef;
  leaveTypeKey: string;
  decision: 'approved';
  bookingId: string;
  days: string;
  startDate: string;
  endDate: string;
}

/** A request was rejected. No ledger entry exists, so there is no booking to name. */
export interface AbsenceRejectedPayload {
  requestId: string;
  subject: AbsenceSubjectRef;
  leaveTypeKey: string;
  decision: 'rejected';
  bookingId: null;
}

/** A decision, either way. Narrow on `decision` before reading anything else. */
export type AbsenceDecidedPayload = AbsenceApprovedPayload | AbsenceRejectedPayload;

/**
 * A request was withdrawn, or an approved one was called off.
 *
 * `priorStatus` is what it was before: cancelling an `approved` request writes a
 * compensating reversal and names it in `reversalId`; cancelling a `requested`
 * one touches no ledger and reports `null`.
 */
export interface AbsenceCancelledPayload {
  requestId: string;
  subject: AbsenceSubjectRef;
  leaveTypeKey: string;
  priorStatus: 'requested' | 'approved';
  reversalId: string | null;
}

/**
 * A request still pending when its start date passed was cancelled by the sweep.
 *
 * The row lands on the same `cancelled` status `absence.cancelled` reports, and
 * this event is the OTHER route to it — hence the completion group. Emitted by a
 * date-triggered schedule with no human caller (#383), which is why a consumer
 * can handle its companion and never notice the gap until production.
 */
export interface AbsenceExpiredPayload {
  requestId: string;
  subject: AbsenceSubjectRef;
  startDate: string;
}

/**
 * engine-absence' event contract — the six event types this engine emits, the
 * payload each one carries, and the one pair that reports a single fact by two
 * routes.
 *
 * Satisfies the kernel's `EventContract`, so a vertical writes
 * `consumersFor<[AbsenceEvents]>()({ … })` and gets typed payloads, rejection of
 * an event type this engine does not emit, and — via `completionGroups` — a
 * compile error naming the cancellation route it forgot.
 */
export type AbsenceEvents = {
  events: {
    'absence.leave-type-configured': AbsenceLeaveTypeConfiguredPayload;
    'absence.entry-recorded': AbsenceEntryRecordedPayload;
    'absence.requested': AbsenceRequestedPayload;
    'absence.decided': AbsenceDecidedPayload;
    'absence.cancelled': AbsenceCancelledPayload;
    'absence.expired': AbsenceExpiredPayload;
  };
  /**
   * Both routes write `status = 'cancelled'`. Handling one and not the other
   * strands every request that took the route nobody tested — and the untested
   * one is the sweep, which is the only route with no caller.
   */
  completionGroups: {
    cancellation: 'absence.cancelled' | 'absence.expired';
  };
};

/** Every event type this engine emits. */
export type AbsenceEventType = keyof AbsenceEvents['events'];

/**
 * Every event type this engine emits, and the `schemaVersion` each is emitted at.
 *
 * The ONE home for that number (#1597): `emitAbsenceEvent` stamps it onto every
 * emission and the manifest's `emits` is derived from it below, so the two cannot
 * drift. `satisfies` holds it to exactly the types `AbsenceEvents` declares — a type
 * missing here, or one the map does not know, is a compile error. Bumping a
 * version is K-39's REPLACE: change it here, and the payload type beside it.
 */
export const absenceEventVersions = {
  'absence.leave-type-configured': 1,
  'absence.entry-recorded': 1,
  'absence.requested': 1,
  'absence.decided': 1,
  'absence.cancelled': 1,
  'absence.expired': 1,
} as const satisfies Record<AbsenceEventType, number>;

/** The manifest's `events.emits`, read off {@link absenceEventVersions} — never hand-declared. */
export const absenceEmitDeclarations: { type: string; schemaVersion: number }[] = Object.entries(
  absenceEventVersions,
).map(([type, schemaVersion]) => ({ type, schemaVersion }));

/**
 * `ctx.emit`, with the event type and its payload welded together.
 *
 * This is what stops `AbsenceEvents` becoming a description nothing holds in
 * agreement. `ctx.emit` takes `payload: unknown`, so a map declared beside the
 * emit sites would be checked by nobody and could rot silently into a lie a
 * vertical compiles against. Routing every emit through here makes the map the
 * *source*: rename a payload field on one side and the other side fails to
 * compile, and emitting a type the map does not declare fails too.
 *
 * Its one runtime act is stamping `schemaVersion` from `absenceEventVersions` onto
 * the event (#1597); everything else is forwarded to `ctx.emit` unchanged.
 */
export function emitAbsenceEvent<K extends AbsenceEventType>(
  ctx: OperationContext,
  event: Omit<DomainEventInput, 'type' | 'payload' | 'schemaVersion'> & {
    type: K;
    payload: AbsenceEvents['events'][K];
  },
): void {
  ctx.emit({ ...event, schemaVersion: absenceEventVersions[event.type] });
}

/**
 * Each event's payload as a Zod schema (#3367), for `absenceModule.emittedPayloads` and through
 * it the generated `asyncapi.json`, which until now said every `absence.*` message was undeclared.
 *
 * Every field is the parser that already holds the value it carries, never a restatement: ids are
 * the published `absenceEntry`/`absenceRequest` schemas', a value that came in is the input
 * schema's that parsed it (`configureLeaveTypeInput`, `requestAbsenceInput`), dates are
 * `isoDate`, a ledger delta and a floor are `signedDecimal` and a request's days `posDecimal`,
 * the parsers the in-scope functions apply before writing them. The subject is an `entityRef`:
 * the vertical's own noun, never the erasure key, which rides the envelope.
 *
 * Held to the payload types above at compile time by `payloadSchemasFor` (both directions, every
 * type), and to what is emitted by `test/emitted-payloads.test.ts`, which parses the outbox.
 */
const decidedCommon = {
  requestId: absenceRequest.shape.id,
  subject: entityRef,
  leaveTypeKey: requestAbsenceInput.shape.leaveTypeKey,
};

export const absenceEventPayloads = payloadSchemasFor<AbsenceEvents['events']>()({
  'absence.leave-type-configured': z.object({
    key: configureLeaveTypeInput.shape.key,
    // The stored floor: what `configureLeaveTypeInput` parsed, or its default `0`.
    floor: signedDecimal,
    active: leaveType.shape.active,
  }),
  'absence.entry-recorded': z.object({
    entryId: absenceEntry.shape.id,
    subject: entityRef,
    leaveTypeKey: absenceEntry.shape.leaveTypeKey,
    entryKind,
    // A booking is the request's days negated, a reversal that booking negated back.
    delta: signedDecimal,
    effectiveDate: isoDate,
    requestId: absenceEntry.shape.requestId,
  }),
  'absence.requested': z.object({
    requestId: absenceRequest.shape.id,
    subject: entityRef,
    leaveTypeKey: requestAbsenceInput.shape.leaveTypeKey,
    startDate: isoDate,
    endDate: isoDate,
    days: requestAbsenceInput.shape.days,
  }),
  'absence.decided': z.discriminatedUnion('decision', [
    z.object({
      ...decidedCommon,
      decision: z.literal('approved'),
      bookingId: absenceEntry.shape.id,
      days: posDecimal,
      startDate: isoDate,
      endDate: isoDate,
    }),
    z.object({ ...decidedCommon, decision: z.literal('rejected'), bookingId: z.null() }),
  ]),
  'absence.cancelled': z.object({
    requestId: absenceRequest.shape.id,
    subject: entityRef,
    leaveTypeKey: requestAbsenceInput.shape.leaveTypeKey,
    // Only a pending or an approved request can be cancelled.
    priorStatus: requestStatus.extract(['requested', 'approved']),
    reversalId: absenceEntry.shape.id.nullable(),
  }),
  'absence.expired': z.object({
    requestId: absenceRequest.shape.id,
    subject: entityRef,
    startDate: isoDate,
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

/** `ModuleRegistration.emittedPayloads` for `absenceModule`: one entry per type it emits, at its version. */
export const absenceEmittedPayloads: readonly EmittedPayload[] = (
  Object.keys(absenceEventVersions) as AbsenceEventType[]
).map((type) => ({ type, schemaVersion: absenceEventVersions[type], payload: absenceEventPayloads[type] }));
