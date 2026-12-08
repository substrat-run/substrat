/**
 * The refusal behind `MAX_PENDING_PLATFORM_REQUESTS` (#2506), written once for the adapters.
 *
 * `ctx.requestPlatform` refuses once a scope already holds the cap's worth of `pending` intents.
 * The refusal used to be an `Error` like any other, which left a caller no way to tell "the queue
 * is full, wait for the drain" from a fault in its own work. The purge pass is that caller: a batch
 * can hold more entities than the queue has room for, and a purge that meets the cap after the
 * pass has already got past its head is not a failure — it is due again on the next pass — and
 * nor is one at the head when the tick's earlier purge passes filled the queue (#2517); see
 * `runPurgePass` for both.
 *
 * It is still a plain `Error`, with the message it always had, and nothing about it is visible on
 * the wire. What marks it is membership of a set only this module can add to: not a class or a
 * property, so module code cannot forge one, and nothing here is public surface beyond the assert
 * itself. It can replay one: a purge may rethrow a genuine refusal it caught from
 * `ctx.requestPlatform`, even one kept from an earlier call. Past the head, that defers the
 * module's own purge for one pass (the entity is the head of the next pass). At the head, it is
 * deferred only while a purge pass ahead of it in the same tick committed requests, which is the
 * same bound a genuine refusal there has (`runPurgePass`): the purges ahead keep their progress,
 * and the head runs on the first tick they enqueue nothing. Either way a replay delays only the
 * replaying module's own purge: a deferred pass enqueues nothing, so it defers no pass behind it,
 * and nothing else reads the refusal. So it is not guarded against.
 */
import { MAX_PENDING_PLATFORM_REQUESTS } from '@substrat-run/contracts';

const refusals = new WeakSet<object>();

// The kernel compiles with no DOM lib: every runtime it ships to has the Web standard one (as sweep-budget.ts).
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

/**
 * Refuse a request for a platform intent the scope has no room for, given how many it holds
 * `pending`. `retry` finishes the message; the module-facing `ctx.requestPlatform` keeps the
 * default, and the executor's routing says what its delivery will do instead.
 */
export function assertPlatformRequestRoom(
  pending: number,
  retry = 'retry once some have drained',
  /** B18: the ceiling judged against; {@link MAX_PENDING_BROKER_LIVE_REQUESTS} for a scope whose caps are lifted. */
  cap = MAX_PENDING_PLATFORM_REQUESTS,
): void {
  if (pending < cap) return;
  const refusal = new Error(`too many pending platform requests (${pending}); ${retry}`);
  refusals.add(refusal);
  throw refusal;
}

/**
 * The `requested_by` a CP-less host's executor writes on the `connector:<provider>` intent it routes
 * a connector delivery into (#574 phase 3), stored as this exact JSON text. What marks a row as the
 * platform's routing rather than module code's own `ctx.requestPlatform` — module code may enqueue a
 * `connector:` kind itself, so the kind cannot tell them apart, and only the routing writes this.
 */
export const CONNECTOR_DISPATCH_REQUESTED_BY = JSON.stringify({ system: 'connector-dispatch' });

/**
 * How many routed connector deliveries a scope holds `pending` before routing waits (#3365). A room
 * of its own, apart from {@link MAX_PENDING_PLATFORM_REQUESTS}: a connector backlog used to fill the
 * one shared cap, so a module's `ctx.requestPlatform` was refused behind it, and `sweep-runs`
 * reports and module intents took slots a delivery needed. Module intents no longer count routed
 * deliveries, and routed deliveries count nothing else.
 *
 * A delivery that finds no room is not an attempt: it stays due, and is routed once a drain has
 * made room (`routeExecutorEventToPlatform` answers null rather than refusing).
 */
export const MAX_PENDING_CONNECTOR_DISPATCHES = 32;

/**
 * K-74, owner decision 2026-12-08 (B18): the switch that lets a broker-live scope stop refusing at
 * {@link MAX_PENDING_PLATFORM_REQUESTS} and {@link MAX_PENDING_CONNECTOR_DISPATCHES}. The caps are the
 * drain's back-pressure: they keep a stuck or runaway app from flooding the one control-plane drain.
 * A scope whose intents the platform's broker owns has the broker's back-pressure instead (retries,
 * a pause per receiver, a dead letter), so the caps only stand in the way of its own operations.
 * Such a scope refuses at {@link MAX_PENDING_BROKER_LIVE_REQUESTS} instead, which bounds what the
 * drain reads.
 *
 * The uploader binds it, as plain text, on the scripts of the apps the control plane's
 * `VERTICAL_INTENT_CAPS_BROKER` names; the pure host takes `SqliteScopeHostOptions.intentCaps`.
 * Unset (the default), every scope refuses at the caps exactly as before. Set, a scope still refuses
 * unless {@link intentCapsLifted} says its deployment hands its intents to the broker.
 */
export const INTENT_CAPS_BINDING = 'SUBSTRAT_INTENT_CAPS';
export const INTENT_CAPS_BROKER = 'broker';

/**
 * B18: the one ceiling a scope whose caps are lifted ({@link intentCapsLifted}) still refuses at,
 * counted over EVERY pending row it holds: module intents, routed connector deliveries and
 * `sweep-runs` reports together. The broker and the pass both drain through one pending read that
 * is not paged (the drain lists every pending row and its payload before it settles one), so an
 * unbounded journal could exhaust that read and stall both recovery paths. 256 is the bound that
 * read already serves for the issuer's own journal. The ceiling goes once the drain reads in pages.
 */
export const MAX_PENDING_BROKER_LIVE_REQUESTS = 256;

/**
 * B18: the byte budget beside {@link MAX_PENDING_BROKER_LIVE_REQUESTS}. A payload may be any size, so
 * a row ceiling alone does not bound the pending read, and both the broker's kick and the pass need
 * that read whole before they settle a single row. Counted over every pending row's stored columns
 * ({@link PENDING_INTENT_LOAD_SQL}), the new row's text included, and sized for the read's largest
 * form, not its stored one:
 *
 * - The rows leave the Durable Object as raw strings in one RPC (32 MiB limit): 4 MiB.
 * - The vertical's pending route serializes them with `c.json()`, and the control plane's
 *   `VerticalClient` buffers the body with `res.text()`. JSON escapes a control character as
 *   `\u00XX`, six bytes for one, so 4 MiB stored is at most 24 MiB of JSON.
 * - The serialized string and the buffered body are each held once: at most 48 MiB, well under a
 *   Worker's 128 MB.
 *
 * A kind a module names is bounded at `ctx.requestPlatform` (contracts' `MAX_PLATFORM_REQUEST_KIND_BYTES`);
 * one the platform builds (`connector:`) is only counted here, like the payload this budget is for. Goes with the row ceiling once the drain reads in pages bounded by encoded
 * size (#4183; #4193 records the expansion).
 */
export const MAX_PENDING_BROKER_LIVE_BYTES = 4 * 1024 * 1024;

/**
 * B18: what a scope's pending read would carry: how many pending rows, and their stored bytes, every
 * column the read returns that can grow, `kind` among them, since nothing bounds its length (`CAST …
 * AS BLOB`, so UTF-8 bytes, not characters). The rest (id, status, attempts, the instants) are fixed
 * width. One scan of the pending rows, which the row ceiling keeps short. Both adapters run this
 * exact statement.
 */
export const PENDING_INTENT_LOAD_SQL = `SELECT COUNT(*) AS c, COALESCE(SUM(
    LENGTH(CAST(kind AS BLOB)) + LENGTH(CAST(payload AS BLOB)) + LENGTH(CAST(requested_by AS BLOB))
    + COALESCE(LENGTH(CAST(impersonation AS BLOB)), 0) + COALESCE(LENGTH(CAST(last_error AS BLOB)), 0)
    + COALESCE(LENGTH(CAST(last_failure AS BLOB)), 0) + COALESCE(LENGTH(CAST(result AS BLOB)), 0)
  ), 0) AS b
  FROM _substrat_platform_requests WHERE status = 'pending'`;

/** B18: a scope's pending load, as {@link PENDING_INTENT_LOAD_SQL} reads it. */
export interface PendingIntentLoad {
  readonly rows: number;
  readonly bytes: number;
}

/** B18: the load out of {@link PENDING_INTENT_LOAD_SQL}'s one row. */
export function pendingIntentLoadOf(row: { c: unknown; b: unknown } | undefined): PendingIntentLoad {
  return { rows: Number(row?.c ?? 0), bytes: Number(row?.b ?? 0) };
}

/**
 * B18: why a scope whose caps are lifted has no room for one more pending row carrying `adding` (every
 * growing column it will store, concatenated: its kind, payload, requested_by and stamp), or null
 * when it has: the row ceiling, then the byte budget, the new row included.
 */
export function brokerLiveRoomRefusal(load: PendingIntentLoad, adding: string): string | null {
  if (load.rows >= MAX_PENDING_BROKER_LIVE_REQUESTS) return `too many pending platform requests (${load.rows})`;
  const bytes = load.bytes + new TextEncoder().encode(adding).length;
  if (bytes > MAX_PENDING_BROKER_LIVE_BYTES) return `pending platform requests too large (${bytes} bytes)`;
  return null;
}

/**
 * B18: the room a lifted scope keeps for its own operations' intents. Before the lift, routed
 * connector deliveries had a room of their own ({@link MAX_PENDING_CONNECTOR_DISPATCHES}, #3365), so
 * a provider outage that left them pending never refused a module's `ctx.requestPlatform`. Lifted,
 * both count every pending row, so a routed delivery stops this far short of the ceiling and the
 * budget: {@link MAX_PENDING_PLATFORM_REQUESTS} rows, the module cap they used to have, and a quarter
 * of the budget. A delivery that finds no room is not an attempt: it stays due, as #3365 has it.
 * `ctx.requestPlatform` keeps the full ceiling and budget.
 */
export const BROKER_LIVE_MODULE_RESERVE_ROWS = MAX_PENDING_PLATFORM_REQUESTS;
export const BROKER_LIVE_MODULE_RESERVE_BYTES = MAX_PENDING_BROKER_LIVE_BYTES / 4;

/**
 * B18: {@link brokerLiveRoomRefusal} for a routed connector delivery, which leaves the module reserve
 * ({@link BROKER_LIVE_MODULE_RESERVE_ROWS}, {@link BROKER_LIVE_MODULE_RESERVE_BYTES}) free.
 */
export function brokerLiveRoutedRoomRefusal(load: PendingIntentLoad, adding: string): string | null {
  const rows = MAX_PENDING_BROKER_LIVE_REQUESTS - BROKER_LIVE_MODULE_RESERVE_ROWS;
  if (load.rows >= rows) return `too many pending platform requests for a routed delivery (${load.rows})`;
  const bytes = load.bytes + new TextEncoder().encode(adding).length;
  if (bytes > MAX_PENDING_BROKER_LIVE_BYTES - BROKER_LIVE_MODULE_RESERVE_BYTES) {
    return `pending platform requests too large for a routed delivery (${bytes} bytes)`;
  }
  return null;
}

/** B18: {@link brokerLiveRoomRefusal} as the cap's own refusal: marked, so a purge pass reads it as "not yet". */
export function assertBrokerLiveRoom(load: PendingIntentLoad, adding: string, retry = 'retry once some have drained'): void {
  const reason = brokerLiveRoomRefusal(load, adding);
  if (reason === null) return;
  const refusal = new Error(`${reason}; ${retry}`);
  refusals.add(refusal);
  throw refusal;
}

/** What a scope knows, synchronously, about where its intents go: the facts {@link intentCapsLifted} reads. */
export interface IntentCapsFacts {
  /** The scope's switch ({@link INTENT_CAPS_BINDING}) reads {@link INTENT_CAPS_BROKER}. */
  readonly switched: boolean;
  /**
   * The scope's script binds the platform's delivery broker: on a hosted scope, the binding the
   * uploader adds only for a version whose recorded `platformBroker` says so.
   */
  readonly broker: boolean;
  /** The delivery mode the control plane last told the scope (its wake's answer), or null when off. */
  readonly mode: 'shadow' | 'live' | null;
  /** The named environment whose broker the scope hands off to, or null for production's. */
  readonly environment: string | null;
}

/**
 * Whether a scope's pending-intent caps give way to {@link MAX_PENDING_BROKER_LIVE_REQUESTS} (B18). Only with the switch on, the broker
 * bound, the scope told `live`, and production's broker: shadow is still the drain's delivery, and a
 * named environment's scope stays the drain's as the retirement-readiness read already treats it.
 * Every other scope keeps the refusal byte for byte. The drain kick and the pass are unchanged: the
 * drain still runs a crowded scope's young intents itself (`PLATFORM_REQUEST_HOLD_CEILING`).
 */
export function intentCapsLifted(facts: IntentCapsFacts): boolean {
  return facts.switched && facts.broker && facts.mode === 'live' && facts.environment === null;
}

/** Whether `err` is a refusal `assertPlatformRequestRoom` threw, as opposed to any error that merely reads like one. */
export function isPlatformRequestRefusal(err: unknown): boolean {
  return typeof err === 'object' && err !== null && refusals.has(err);
}
