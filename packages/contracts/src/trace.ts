import { z } from 'zod';
import { instant } from './ids.js';

/**
 * #3628: one W3C trace, followed through every hop it has (target §11). The read that answers it
 * lives in `@substrat-run/control-plane-api` (`trace-view.ts`); this is what a caller may ask and
 * what comes back.
 *
 * **Ids, names, outcomes and times only.** No payload, no body, no header, no error text: a hop
 * says which app and scope it ran in, what it was called, how it ended and how long it took. An
 * event hop is its envelope (type, entity type, scope), never what it said.
 *
 * **A trace id is a correlation, never authority.** Anyone may send a `traceparent`, so a trace
 * is always read under one tenant: a hop of another tenant's carrying the same id is never in the
 * answer. A staff read names no tenant and is answered tenant by tenant.
 *
 * **A gap is said, not drawn.** Each source the read has says whether it was read
 * (`sources`), and a hop the trace should have but the store has not received yet is listed in
 * `awaiting` with how many are owed and how many arrived — so "the lake has not received the
 * events yet" never reads as "the request emitted nothing".
 */

/** A W3C trace id: 32 lowercase hex, never all zeros (W3C Trace Context §3.2.2.3). */
export const traceIdSchema = z
  .string()
  .regex(/^[0-9a-f]{32}$/, 'a trace id is 32 lowercase hex characters')
  .refine((v) => !/^0+$/.test(v), 'an all-zero trace id is invalid');
export type TraceId = z.infer<typeof traceIdSchema>;

/**
 * How far around the request's own time a trace is read. A trace starts at its request, so the
 * window opens a little before it (clocks differ between scripts) and reaches far enough after
 * for a broker's retries; the end is held to the reader's clock.
 */
export const TRACE_WINDOW_BEFORE_MS = 5 * 60_000;
export const TRACE_WINDOW_AFTER_MS = 60 * 60_000;

/** Most hops one answer carries; a trace with more says `incomplete`. */
export const TRACE_HOPS_MAX = 500;

/**
 * What a hop is.
 *
 * - `request`: the router received it and dispatched it to an app.
 * - `operation`: the app's own line for the call (an operation, or a route that is not one).
 * - `peer`: a call from one app into another, as the called app's line records it.
 * - `consumer` / `schedule` / `connector`: async work that ran under the trace.
 * - `outbound` / `store`: a call the app's code made, as its line names it.
 * - `event`: an event the trace's operations emitted, as the lake holds it, or one the lake says was
 *   emitted because of such an event (`causedBy`): a consumer's emission, in its own scope or
 *   another app's.
 * - `handoff` / `delivery`: the scope handing messages to its broker, and the broker delivering,
 *   retrying or giving up on one.
 */
export const TRACE_HOP_KINDS = [
  'request',
  'operation',
  'peer',
  'consumer',
  'schedule',
  'connector',
  'outbound',
  'store',
  'event',
  'handoff',
  'delivery',
] as const;
export const traceHopKind = z.enum(TRACE_HOP_KINDS);
export type TraceHopKind = z.infer<typeof traceHopKind>;

/** One hop. `null` is "not recorded", never a value. */
export const traceHop = z.object({
  kind: traceHopKind,
  /** When the hop started, as near as its record says (ISO 8601). */
  at: instant,
  /** The app (vertical slug) it ran in, where the record names one. */
  app: z.string().nullable(),
  scopeId: z.string().nullable(),
  /** The operation, route, event type, call target or receiver — a declared name, never data. */
  name: z.string().nullable(),
  /** `ok`, `warn` (a refusal, a retry) or `error` (a failure, a dead letter). */
  result: z.enum(['ok', 'warn', 'error']),
  /** The record's own word for how it ended: a status, `delivered`, `dead`, … */
  outcome: z.string().nullable(),
  status: z.number().int().nullable(),
  durationMs: z.number().nullable(),
  /** The invocation the hop is, or belongs to: the join to its log lines and its events. */
  invocationId: z.string().nullable(),
  /** The invocation that started it, for a peer call. */
  parentInvocationId: z.string().nullable(),
  /** For an event: its own id in the lake. Absent from a plane that predates it, and on other hops. */
  eventId: z.string().nullable().optional(),
  /**
   * For an event: the event it was emitted because of, as the lake records it (`caused_by`), or
   * null for one an operation emitted directly. Absent from a plane that predates it, and on every
   * hop that is not an event.
   */
  causedBy: z.string().nullable().optional(),
});
export type TraceHop = z.infer<typeof traceHop>;

/** A hop the trace is owed that its store has not received yet. */
export const traceAwaiting = z.object({
  kind: z.enum(['operation', 'event', 'delivery']),
  app: z.string().nullable(),
  scopeId: z.string().nullable(),
  invocationId: z.string().nullable(),
  /** How many are owed, where the record says (`null` when it cannot). */
  expected: z.number().int().nullable(),
  received: z.number().int(),
  /** Why, in a sentence the dashboard shows as it is. */
  reason: z.string(),
});
export type TraceAwaiting = z.infer<typeof traceAwaiting>;

/**
 * Whether a source was read. `not-configured`: this platform has no such store (the lake's
 * query engine, the broker's dataset). `not-permitted`: the caller may not read it (a team's
 * lake events need `dashboard:read-event-lake`). `failed`: the store answered with an error, and
 * `detail` says which. `expired`: the trace is older than the store keeps — Workers Logs keep
 * `OBSERVABILITY_RETENTION_DAYS` — and so is the lake read, which is found through the
 * invocations those lines name.
 */
export const traceSource = z.object({
  state: z.enum(['read', 'not-configured', 'not-permitted', 'failed', 'expired']),
  detail: z.string().nullable(),
});
export type TraceSource = z.infer<typeof traceSource>;

export const traceView = z.object({
  traceId: traceIdSchema,
  /** The window read, half-open. */
  since: instant,
  until: instant,
  /** In order: by time, then by kind as a request runs (the router before the app's line). */
  hops: z.array(traceHop),
  awaiting: z.array(traceAwaiting),
  sources: z.object({
    logs: traceSource,
    lake: traceSource,
    broker: traceSource,
    /**
     * The broker's delivery events in the lake (#3472): each retry, dead letter and pause, by the
     * trace id the row carries. Absent unless the control plane turns that optional source on, which
     * no environment does. A delivery that succeeded first time leaves no row, so this source owes
     * nothing, and an empty read is no evidence either way about whether its messages arrived.
     */
    deliveries: traceSource.optional(),
  }),
  /** A store held more than was read, or the answer was cut at `TRACE_HOPS_MAX`. */
  incomplete: z.boolean(),
});
export type TraceView = z.infer<typeof traceView>;
