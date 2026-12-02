/**
 * engine-workorder's event contract (#696) — what a VERTICAL imports so that
 * consuming this engine by event is checked rather than guessed.
 *
 * TYPES, plus one stamp, plus each payload's schema. The runtime contract is still the fat
 * payload and **the consumer's own Zod parse** (kernel `EventContract`,
 * `packages/kernel/src/scope-host.ts`); `emitWorkorderEvent` forwards to `ctx.emit`, adding only the
 * `schemaVersion` it stamps from `workorderEventVersions` (#1597). The payload schemas
 * (`workorderEventPayloads`, #3367) are declarative: the module states them in `emittedPayloads`
 * so the generated `asyncapi.json` carries each payload as JSON Schema, and nothing parses an
 * emission with them.
 *
 * VERTICAL-FACING ONLY. `engine-invoicing` consumes `workorder.completed` and
 * must NOT import this — R1 (star topology) forbids the import, and its own Zod
 * view is what lets it ride out #128's dual-emit window. That asymmetry is
 * deliberate: the same event is typed for a vertical and parsed by an engine.
 *
 * **No completion group.** These seven events are seven distinct facts about one
 * order's life, not one fact arriving by several routes, so nothing here asks a
 * consumer to handle a companion. That absence is a statement rather than an
 * omission — `completionGroups` is for `protocol.signed`/`protocol.countersigned`,
 * where completion rides on whichever event happens to arrive last.
 *
 * Additive, like every other engine surface: a new event type may appear, an
 * existing payload field does not change shape without a `schemaVersion` bump.
 */
import { money, z, type DomainEventInput, type EntityRef, type Money } from '@substrat-run/contracts';
import type { EmittedPayload, OperationContext } from '@substrat-run/kernel';

import { workorderOperations } from './operations.js';
import {
  billableLine,
  createWorkOrderInput,
  decimal,
  materialLine,
  timeEntry,
  workOrder,
  type BillableLine,
} from './schemas.js';

/** An order was raised against a facility for a customer. */
export interface WorkorderCreatedPayload {
  orderId: string;
  /** The per-scope running number, not the id. */
  number: number;
  /** Entity-agnostic by design: a facility in one vertical, a bike in another. */
  facility: EntityRef;
  customer: EntityRef;
  kind: string;
  title: string;
}

/** An order was assigned to a technician. */
export interface WorkorderAssignedPayload {
  orderId: string;
  technician: string;
}

/** planned → in_progress. */
export interface WorkorderStartedPayload {
  orderId: string;
}

/** One append to the order's time history — a correction is another entry, never an edit. */
export interface WorkorderTimeReportedPayload {
  orderId: string;
  entryId: string;
  /** Exact decimal as a string, six places — never a float (K-14). */
  hours: string;
}

/** One append to the order's material history, on the same append-only rule. */
export interface WorkorderMaterialReportedPayload {
  orderId: string;
  lineId: string;
  article: string;
  /** Exact decimal as a string, six places — never a float (K-14). */
  qty: string;
}

/**
 * The order is done and priced.
 *
 * Deliberately fat: this is the event `engine-invoicing` is composed by, and a
 * consumer must never need a cross-module read — so the priced lines and the
 * total travel with it rather than being fetched back through this engine.
 */
export interface WorkorderCompletedPayload {
  orderId: string;
  number: number;
  facility: EntityRef;
  customer: EntityRef;
  billable: BillableLine[];
  total: Money;
}

/** completed → closed. */
export interface WorkorderClosedPayload {
  orderId: string;
}

/**
 * engine-workorder's event contract — the seven event types this engine emits
 * and the payload each one carries.
 *
 * Satisfies the kernel's `EventContract`, so a vertical writes
 * `consumersFor<[WorkorderEvents]>()({ … })` and gets typed payloads plus
 * rejection of an event type this engine does not emit.
 */
export type WorkorderEvents = {
  events: {
    'workorder.created': WorkorderCreatedPayload;
    'workorder.assigned': WorkorderAssignedPayload;
    'workorder.started': WorkorderStartedPayload;
    'workorder.time-reported': WorkorderTimeReportedPayload;
    'workorder.material-reported': WorkorderMaterialReportedPayload;
    'workorder.completed': WorkorderCompletedPayload;
    'workorder.closed': WorkorderClosedPayload;
  };
};

/** Every event type this engine emits. */
export type WorkorderEventType = keyof WorkorderEvents['events'];

/**
 * Every event type this engine emits, and the `schemaVersion` each is emitted at.
 *
 * The ONE home for that number (#1597): `emitWorkorderEvent` stamps it onto every
 * emission and the manifest's `emits` is derived from it below, so the two cannot
 * drift. `satisfies` holds it to exactly the types `WorkorderEvents` declares — a type
 * missing here, or one the map does not know, is a compile error. Bumping a
 * version is K-39's REPLACE: change it here, and the payload type beside it.
 */
export const workorderEventVersions = {
  'workorder.created': 1,
  'workorder.assigned': 1,
  'workorder.started': 1,
  'workorder.time-reported': 1,
  'workorder.material-reported': 1,
  'workorder.completed': 1,
  'workorder.closed': 1,
} as const satisfies Record<WorkorderEventType, number>;

/** The manifest's `events.emits`, read off {@link workorderEventVersions} — never hand-declared. */
export const workorderEmitDeclarations: { type: string; schemaVersion: number }[] = Object.entries(
  workorderEventVersions,
).map(([type, schemaVersion]) => ({ type, schemaVersion }));

/**
 * `ctx.emit`, with the event type and its payload welded together.
 *
 * This is what stops `WorkorderEvents` becoming a description nothing holds in
 * agreement. `ctx.emit` takes `payload: unknown`, so a map declared beside the
 * emit sites would be checked by nobody and could rot silently into a lie a
 * vertical compiles against. Routing every emit through here makes the map the
 * *source*: rename a payload field on one side and the other side fails to
 * compile, and emitting a type the map does not declare fails too.
 *
 * Its one runtime act is stamping `schemaVersion` from `workorderEventVersions` onto
 * the event (#1597); everything else is forwarded to `ctx.emit` unchanged.
 */
export function emitWorkorderEvent<K extends WorkorderEventType>(
  ctx: OperationContext,
  event: Omit<DomainEventInput, 'type' | 'payload' | 'schemaVersion'> & {
    type: K;
    payload: WorkorderEvents['events'][K];
  },
): void {
  ctx.emit({ ...event, schemaVersion: workorderEventVersions[event.type] });
}

/**
 * Each event's payload as a Zod schema (#3367), for `workorderModule.emittedPayloads` and through
 * it the generated `asyncapi.json`. Before this, every `workorder.*` message there said its
 * payload was undeclared.
 *
 * Every field is the parser that already holds the value it carries, never a restatement: an id
 * or the running number is the published `workOrder`/`timeEntry`/`materialLine` schema's, a value
 * that came in is the input schema's that parsed it (`createWorkOrderInput`, the operation inputs
 * in `operations.ts`), `hours` and `qty` are `decimal` because that is what the in-scope function
 * parses them with before writing them, and `workorder.completed`'s lines and total are
 * `billableLine` and `money`.
 *
 * Two holds keep the schemas and the payload types above in agreement. At compile time, the
 * `satisfies` below refuses a schema whose parsed output is not exactly its event's payload type,
 * in either direction, and a type with no schema. At run time, `test/emitted-payloads.test.ts`
 * drives every type through the engine and parses what the outbox holds.
 */
export const workorderEventPayloads = payloadSchemasFor<WorkorderEvents['events']>()({
  'workorder.created': z.object({
    orderId: workOrder.shape.id,
    number: workOrder.shape.number,
    facility: createWorkOrderInput.shape.facility,
    customer: createWorkOrderInput.shape.customer,
    kind: createWorkOrderInput.shape.kind,
    title: createWorkOrderInput.shape.title,
  }),
  'workorder.assigned': z.object({
    orderId: workOrder.shape.id,
    technician: workorderOperations['workorder/assign'].input.shape.technician,
  }),
  'workorder.started': z.object({ orderId: workOrder.shape.id }),
  'workorder.time-reported': z.object({
    orderId: workOrder.shape.id,
    entryId: timeEntry.shape.id,
    hours: decimal,
  }),
  'workorder.material-reported': z.object({
    orderId: workOrder.shape.id,
    lineId: materialLine.shape.id,
    article: workorderOperations['workorder/report-material'].input.shape.article,
    qty: decimal,
  }),
  'workorder.completed': z.object({
    orderId: workOrder.shape.id,
    number: workOrder.shape.number,
    // Read back off the stored row, so the published order's refs rather than the create input's.
    facility: workOrder.shape.facility,
    customer: workOrder.shape.customer,
    billable: z.array(billableLine),
    total: money,
  }),
  'workorder.closed': z.object({ orderId: workOrder.shape.id }),
});

/** `true` when `A` and `B` are assignable to each other. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * Identity at run time. At compile time it takes one schema per key of the payload map `M`, and
 * refuses an entry whose parsed output is not exactly that key's payload type — assignable both
 * ways, so a field the schema adds, drops or makes optional against the type is a compile error
 * rather than a published contract that disagrees with what is emitted. engine-invoicing carries
 * the same helper: engines share code only through the kernel and contracts.
 */
function payloadSchemasFor<M>() {
  return <S extends { [K in keyof M]: z.ZodType<M[K]> }>(
    schemas: S & { [K in keyof M]: Same<z.output<S[K]>, M[K]> extends true ? unknown : 'output differs from the payload type' },
  ): S => schemas;
}

/** `ModuleRegistration.emittedPayloads` for `workorderModule`: one entry per type it emits, at its version. */
export const workorderEmittedPayloads: readonly EmittedPayload[] = (
  Object.keys(workorderEventVersions) as WorkorderEventType[]
).map((type) => ({ type, schemaVersion: workorderEventVersions[type], payload: workorderEventPayloads[type] }));
