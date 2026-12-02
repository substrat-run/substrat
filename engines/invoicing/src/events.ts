/**
 * engine-invoicing's event contract (#696) — what a VERTICAL imports so that
 * consuming this engine by event is checked rather than guessed.
 *
 * ## This engine is where the asymmetry is easiest to see
 *
 * engine-invoicing is composed BY EVENT: it consumes `workorder.completed`,
 * `commerce.order-placed` and `timesheet.period-closed`, and it consumes each of
 * them through **its own Zod view of the payload, with zero imports from the
 * producer**. That stays exactly as it is. What this file adds is the other
 * direction — the events invoicing itself emits, typed for the VERTICAL that
 * reads the basis back.
 *
 * So the same event is typed for a vertical and parsed by an engine, on purpose:
 *
 * - a sibling engine cannot import a producer's types (R1, star topology), and
 *   the defensive parse is what lets it ride out #128's dual-emit window — a
 *   tolerated absence instead of a compile break between independently versioned
 *   packages (D-30);
 * - a vertical already imports the engines it composes, ships as one unit and
 *   upgrades them together, so for it the compile break is the point.
 *
 * TYPES, plus one stamp, plus each payload's schema. `emitInvoicingEvent` forwards to
 * `ctx.emit`, adding only the `schemaVersion` it stamps from `invoicingEventVersions` (#1597);
 * the runtime contract is still the fat payload and the consumer's Zod parse (kernel
 * `EventContract`, `packages/kernel/src/scope-host.ts`). The payload schemas
 * (`invoicingEventPayloads`, #3367) are declarative: the module states them in
 * `emittedPayloads` so the generated `asyncapi.json` carries each payload as JSON Schema, and
 * nothing parses an emission with them.
 *
 * **No completion group.** A group says two events report ONE fact by different
 * routes, so handling a subset strands the entity. These two are a running
 * basis and its terminal export — sequential facts about one artifact, not one
 * fact by two routes.
 *
 * ## `schemaVersion` lives in `invoicingEventVersions`, not on the payload
 *
 * `invoicing.underlag-exported` is at **v2** (`total` is `Money`, not a bare
 * amount string), and `InvoicingUnderlagExportedPayload` describes v2. There is
 * no v1 type, because there is no v1 emission: K-39 makes a bump a REPLACE, and
 * dual-emit is not available — consumer dispatch selects on event type alone, so
 * emitting both would deliver both to the same consumer, which for an export
 * event whose consumer is an accounting connector is a double invoice. A v1
 * consumer's strict parse rejecting v2 and dead-lettering is the loud failure
 * that replaces the silent one.
 */
import { entityRef, money, z, type DomainEventInput, type EntityRef, type Money } from '@substrat-run/contracts';
import type { EmittedPayload, OperationContext } from '@substrat-run/kernel';

import { underlagRow } from './entities.js';

/**
 * Lines were appended to an invoice basis.
 *
 * Emitted once per delivery consumed, whichever producer it came from — the
 * `source` says which, and it is the DOCUMENT that produced the lines
 * (`workorder`/`order`/`timesheet` + its id), not the per-line provenance.
 */
export interface InvoicingUnderlagUpdatedPayload {
  underlagId: string;
  /** How many lines this delivery added, not the running total on the basis. */
  addedLines: number;
  source: EntityRef;
}

/**
 * The basis was exported and is immutable from here.
 *
 * **v2.** `total` is `Money`: the consumer of an export event is an accounting
 * connector, and "1550" without a currency is not an amount.
 */
export interface InvoicingUnderlagExportedPayload {
  underlagId: string;
  /** The per-scope running number the basis was issued under. */
  number: number;
  total: Money;
}

/**
 * engine-invoicing's event contract — the two event types this engine emits and
 * the payload each one carries.
 *
 * Satisfies the kernel's `EventContract`, so a vertical writes
 * `consumersFor<[InvoicingEvents]>()({ … })` and gets typed payloads plus
 * rejection of an event type this engine does not emit. Reading the basis back
 * by consuming `invoicing.underlag-updated` into a side table keyed by the
 * underlag's id is decision 28's shape, and this is what types it.
 */
export type InvoicingEvents = {
  events: {
    'invoicing.underlag-updated': InvoicingUnderlagUpdatedPayload;
    'invoicing.underlag-exported': InvoicingUnderlagExportedPayload;
  };
};

/** Every event type this engine emits. */
export type InvoicingEventType = keyof InvoicingEvents['events'];

/**
 * Every event type this engine emits, and the `schemaVersion` each is emitted at.
 *
 * The ONE home for that number (#1597): `emitInvoicingEvent` stamps it onto every
 * emission and the manifest's `emits` is derived from it below, so the two cannot
 * drift. `satisfies` holds it to exactly the types `InvoicingEvents` declares — a type
 * missing here, or one the map does not know, is a compile error. Bumping a
 * version is K-39's REPLACE: change it here, and the payload type beside it.
 */
export const invoicingEventVersions = {
  'invoicing.underlag-updated': 1,
  // v2: `total` is Money, not a bare amount string (see the header). NOT
  // dual-emitted: consumer dispatch keys on event TYPE only, so v1 and v2 side by
  // side would deliver both to every consumer — for an export, a double invoice.
  'invoicing.underlag-exported': 2,
} as const satisfies Record<InvoicingEventType, number>;

/** The manifest's `events.emits`, read off {@link invoicingEventVersions} — never hand-declared. */
export const invoicingEmitDeclarations: { type: string; schemaVersion: number }[] = Object.entries(
  invoicingEventVersions,
).map(([type, schemaVersion]) => ({ type, schemaVersion }));

/**
 * `ctx.emit`, with the event type and its payload welded together.
 *
 * This is what stops `InvoicingEvents` becoming a description nothing holds in
 * agreement. `ctx.emit` takes `payload: unknown`, so a map declared beside the
 * emit sites would be checked by nobody and could rot silently into a lie a
 * vertical compiles against. Routing every emit through here makes the map the
 * *source*: rename a payload field on one side and the other side fails to
 * compile, and emitting a type the map does not declare fails too.
 *
 * Its one runtime act is stamping `schemaVersion` from `invoicingEventVersions` onto
 * the event (#1597); everything else is forwarded to `ctx.emit` unchanged.
 */
export function emitInvoicingEvent<K extends InvoicingEventType>(
  ctx: OperationContext,
  event: Omit<DomainEventInput, 'type' | 'payload' | 'schemaVersion'> & {
    type: K;
    payload: InvoicingEvents['events'][K];
  },
): void {
  ctx.emit({ ...event, schemaVersion: invoicingEventVersions[event.type] });
}

/**
 * Each event's payload as a Zod schema (#3367), for `invoicingModule.emittedPayloads` and through
 * it the generated `asyncapi.json`, which until now said both `invoicing.*` messages were
 * undeclared. `underlag-exported` is stated at v2, the one version emitted.
 *
 * Every field is the parser that already holds what it carries: the basis's id and running
 * number are `underlagRow`'s, the delivery a line batch came from is an `entityRef`, and the
 * exported total is `money`. `addedLines` is a count of the lines one delivery appended, which no
 * schema held before; it is a non-negative integer.
 *
 * Held to the payload types above at compile time by `payloadSchemasFor` (both directions, every
 * type), and to what is emitted by `test/emitted-payloads.test.ts`, which parses the outbox.
 */
export const invoicingEventPayloads = payloadSchemasFor<InvoicingEvents['events']>()({
  'invoicing.underlag-updated': z.object({
    underlagId: underlagRow.shape.id,
    addedLines: z.number().int().nonnegative(),
    // `workorder`, `order` or `timesheet` and its id: the delivery the lines came from.
    source: entityRef,
  }),
  'invoicing.underlag-exported': z.object({
    underlagId: underlagRow.shape.id,
    number: underlagRow.shape.number,
    total: money,
  }),
});

/** `true` when `A` and `B` are assignable to each other. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * Identity at run time. At compile time it takes one schema per key of the payload map `M`, and
 * refuses an entry whose parsed output is not exactly that key's payload type — assignable both
 * ways, so a field the schema adds, drops or makes optional against the type is a compile error
 * rather than a published contract that disagrees with what is emitted. engine-workorder carries
 * the same helper: engines share code only through the kernel and contracts.
 */
function payloadSchemasFor<M>() {
  return <S extends { [K in keyof M]: z.ZodType<M[K]> }>(
    schemas: S & { [K in keyof M]: Same<z.output<S[K]>, M[K]> extends true ? unknown : 'output differs from the payload type' },
  ): S => schemas;
}

/** `ModuleRegistration.emittedPayloads` for `invoicingModule`: one entry per type it emits, at its version. */
export const invoicingEmittedPayloads: readonly EmittedPayload[] = (
  Object.keys(invoicingEventVersions) as InvoicingEventType[]
).map((type) => ({ type, schemaVersion: invoicingEventVersions[type], payload: invoicingEventPayloads[type] }));
