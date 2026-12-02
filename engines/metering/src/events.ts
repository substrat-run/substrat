/**
 * engine-metering's event contract (#696) — what a VERTICAL imports so that
 * consuming this engine by event is checked rather than guessed.
 *
 * This is the engine whose events most need it: a close is what the vertical
 * PRICES, and pricing something whose quantity arrived as `unknown` and was cast
 * is the failure mode that reaches a customer as a wrong invoice rather than a
 * crash. `metering.period-closed` carries unpriced lines on purpose (D-E) — the
 * vertical prices them and feeds invoicing — so the consumer is a billing path
 * by construction.
 *
 * TYPES, plus one stamp, plus each payload's schema. The runtime contract is still the fat
 * payload and **the consumer's own Zod parse** (kernel `EventContract`,
 * `packages/kernel/src/scope-host.ts`); `emitMeteringEvent` forwards to `ctx.emit`, adding only the
 * `schemaVersion` it stamps from `meteringEventVersions` (#1597). The payload schemas
 * (`meteringEventPayloads`, #3367) are declarative: the module states them in `emittedPayloads`
 * so the generated `asyncapi.json` carries each payload as JSON Schema, and nothing parses an
 * emission with them.
 *
 * VERTICAL-FACING ONLY. A sibling engine consuming one of these must NOT import
 * it — R1 (star topology) forbids the import, and the defensive parse is what
 * lets an engine ride out #128's dual-emit window.
 *
 * **No completion group.** A group says two events report ONE fact by different
 * routes, so handling a subset strands the entity. These three are a
 * configuration, an observation and a freeze — three different facts, and a
 * vertical that consumes only `metering.period-closed` is doing the normal
 * thing rather than the mistake #696 was filed for.
 *
 * Additive, like every other engine surface: a new event type may appear, an
 * existing payload field does not change shape without a `schemaVersion` bump.
 */
import { z, type DomainEventInput, type EntityRef } from '@substrat-run/contracts';
import type { EmittedPayload, OperationContext } from '@substrat-run/kernel';

import { isoInstantIn } from './formats.js';
import { meter, meteringPeriod, periodLine, usageEntry } from './operations.js';

/** A meter was declared, or its declaration changed. */
export interface MeteringMeterConfiguredPayload {
  key: string;
  /** Counters take signed deltas; gauges take non-negative level samples. */
  kind: 'counter' | 'gauge';
  unit: string;
  /** Deactivating does not stop usage already recorded from billing. */
  active: boolean;
}

/** One observation appended to the ledger. A correction is a compensating entry, never an edit. */
export interface MeteringUsageRecordedPayload {
  entryId: string;
  meterKey: string;
  kind: 'counter' | 'gauge';
  unit: string;
  /** A decimal STRING, six places, signed — never a float (D-E, K-14). */
  qty: string;
  /** What was metered — a tenant, a site, a robot. The vertical's noun, or null. */
  subject: EntityRef | null;
  occurredAt: string;
  /** The caller's idempotency key, unique per meter (D-C) — e.g. a turn id. */
  dedupeKey: string;
}

/** One meter's frozen aggregate for a closed period. Unpriced, by design (D-E). */
export interface MeteringPeriodLine {
  meterKey: string;
  kind: 'counter' | 'gauge';
  unit: string;
  /** A decimal STRING, six places, signed — never a float. */
  qty: string;
  entryCount: number;
}

/**
 * A period was frozen over half-open `[from, to)`.
 *
 * Deliberately fat, and deliberately UNPRICED: the lines carry quantities and
 * units, and the vertical is what turns them into money and feeds invoicing —
 * the same wiring as `timesheet.period-closed`. A consumer must never need a
 * cross-module read to price a close.
 */
export interface MeteringPeriodClosedPayload {
  periodId: string;
  from: string;
  to: string;
  lines: MeteringPeriodLine[];
}

/**
 * engine-metering's event contract — the three event types this engine emits
 * and the payload each one carries.
 *
 * Satisfies the kernel's `EventContract`, so a vertical writes
 * `consumersFor<[MeteringEvents]>()({ … })` and gets typed payloads plus
 * rejection of an event type this engine does not emit.
 */
export type MeteringEvents = {
  events: {
    'metering.meter-configured': MeteringMeterConfiguredPayload;
    'metering.usage-recorded': MeteringUsageRecordedPayload;
    'metering.period-closed': MeteringPeriodClosedPayload;
  };
};

/** Every event type this engine emits. */
export type MeteringEventType = keyof MeteringEvents['events'];

/**
 * Every event type this engine emits, and the `schemaVersion` each is emitted at.
 *
 * The ONE home for that number (#1597): `emitMeteringEvent` stamps it onto every
 * emission and the manifest's `emits` is derived from it below, so the two cannot
 * drift. `satisfies` holds it to exactly the types `MeteringEvents` declares — a type
 * missing here, or one the map does not know, is a compile error. Bumping a
 * version is K-39's REPLACE: change it here, and the payload type beside it.
 */
export const meteringEventVersions = {
  'metering.meter-configured': 1,
  'metering.usage-recorded': 1,
  'metering.period-closed': 1,
} as const satisfies Record<MeteringEventType, number>;

/** The manifest's `events.emits`, read off {@link meteringEventVersions} — never hand-declared. */
export const meteringEmitDeclarations: { type: string; schemaVersion: number }[] = Object.entries(
  meteringEventVersions,
).map(([type, schemaVersion]) => ({ type, schemaVersion }));

/**
 * `ctx.emit`, with the event type and its payload welded together.
 *
 * This is what stops `MeteringEvents` becoming a description nothing holds in
 * agreement. `ctx.emit` takes `payload: unknown`, so a map declared beside the
 * emit sites would be checked by nobody and could rot silently into a lie a
 * vertical compiles against. Routing every emit through here makes the map the
 * *source*: rename a payload field on one side and the other side fails to
 * compile, and emitting a type the map does not declare fails too.
 *
 * Its one runtime act is stamping `schemaVersion` from `meteringEventVersions` onto
 * the event (#1597); everything else is forwarded to `ctx.emit` unchanged.
 */
export function emitMeteringEvent<K extends MeteringEventType>(
  ctx: OperationContext,
  event: Omit<DomainEventInput, 'type' | 'payload' | 'schemaVersion'> & {
    type: K;
    payload: MeteringEvents['events'][K];
  },
): void {
  ctx.emit({ ...event, schemaVersion: meteringEventVersions[event.type] });
}

/**
 * Each event's payload as a Zod schema (#3367), for `meteringModule.emittedPayloads` and through
 * it the generated `asyncapi.json`, which until now said every `metering.*` message was
 * undeclared.
 *
 * Every field is the parser that already holds the value it carries, never a restatement: a
 * meter's key, kind, unit and state are the published `meter`'s, an entry's id, quantity,
 * subject and dedupe key are `usageEntry`'s, and a close's lines are `periodLine`s. An instant
 * is `isoInstantIn`, the validating half of the parser that normalises it before it is stored:
 * the half the declared operation inputs use, since a transform has no JSON Schema.
 *
 * Held to the payload types above at compile time by `payloadSchemasFor` (both directions, every
 * type), and to what is emitted by `test/emitted-payloads.test.ts`, which parses the outbox.
 */
export const meteringEventPayloads = payloadSchemasFor<MeteringEvents['events']>()({
  'metering.meter-configured': z.object({
    key: meter.shape.key,
    kind: meter.shape.kind,
    unit: meter.shape.unit,
    active: meter.shape.active,
  }),
  'metering.usage-recorded': z.object({
    entryId: usageEntry.shape.id,
    meterKey: usageEntry.shape.meterKey,
    kind: meter.shape.kind,
    unit: meter.shape.unit,
    qty: usageEntry.shape.qty,
    subject: usageEntry.shape.subject,
    occurredAt: isoInstantIn,
    dedupeKey: usageEntry.shape.dedupeKey,
  }),
  'metering.period-closed': z.object({
    periodId: meteringPeriod.shape.id,
    from: isoInstantIn,
    to: isoInstantIn,
    lines: z.array(periodLine),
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

/** `ModuleRegistration.emittedPayloads` for `meteringModule`: one entry per type it emits, at its version. */
export const meteringEmittedPayloads: readonly EmittedPayload[] = (
  Object.keys(meteringEventVersions) as MeteringEventType[]
).map((type) => ({ type, schemaVersion: meteringEventVersions[type], payload: meteringEventPayloads[type] }));
