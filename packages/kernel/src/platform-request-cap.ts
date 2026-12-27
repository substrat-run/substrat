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
import { CONNECTOR_DISPATCH_KIND_PREFIX, MAX_PENDING_PLATFORM_REQUESTS, SWEEP_RUNS_KIND } from '@substrat-run/contracts';

const refusals = new WeakSet<object>();

/**
 * Refuse a request for a platform intent the scope has no room for, given how many it holds
 * `pending`. `retry` finishes the message; the module-facing `ctx.requestPlatform` keeps the
 * default, and the executor's routing says what its delivery will do instead.
 */
export function assertPlatformRequestRoom(pending: number, retry = 'retry once some have drained'): void {
  if (pending < MAX_PENDING_PLATFORM_REQUESTS) return;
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
 * Refuse a module whose id is the routing's own system name. A consumer's writes are stamped
 * `{ system: <module id> }`, so a module of that id would write {@link CONNECTOR_DISPATCH_REQUESTED_BY}
 * on its own requests and pass them off as routed. Both hosts call it at registration.
 */
export function assertModuleIdNotReserved(id: string): void {
  if (JSON.stringify({ system: id }) === CONNECTOR_DISPATCH_REQUESTED_BY) {
    throw new Error(`module id '${id}' is reserved: it is the platform's name for routed connector deliveries`);
  }
}

/**
 * The count {@link assertPlatformRequestRoom} is given, the same on every host: a scope's own pending
 * intents, with {@link MODULE_INTENT_ROOM_PARAMS}. Two kinds of row have a room of their own and are not
 * counted: a routed connector delivery ({@link MAX_PENDING_CONNECTOR_DISPATCHES}: a `connector:` kind under
 * the routing's requester, which no module can write, {@link assertModuleIdNotReserved}), and the sweeper's
 * `sweep-runs` report (`MAX_PENDING_SWEEP_RUNS`). So a scope whose module intents fill the cap still
 * reports how its schedules ran, and a report never takes a place a module intent needs.
 */
export const MODULE_INTENT_ROOM_SQL =
  `SELECT COUNT(*) AS c FROM _substrat_platform_requests WHERE status = 'pending'` +
  // A routed row is told apart by more than its requester: the routing's requester AND a connector kind.
  ` AND NOT (requested_by = ? AND substr(kind, 1, ${CONNECTOR_DISPATCH_KIND_PREFIX.length}) = '${CONNECTOR_DISPATCH_KIND_PREFIX}')` +
  ` AND kind != ?`;

/** The parameters of {@link MODULE_INTENT_ROOM_SQL}, in order. */
export const MODULE_INTENT_ROOM_PARAMS: readonly [string, string] = [CONNECTOR_DISPATCH_REQUESTED_BY, SWEEP_RUNS_KIND];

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
 * Such a scope refuses at nothing: the drain reads its pending intents in pages (#4183), and the
 * control plane's connect doors read the one request they redeem by id, so no read grows with
 * them. The 256-row ceiling and 4 MiB budget that bounded the unpaged read are gone with it.
 *
 * The uploader binds it, as plain text, on the scripts of the apps the control plane's
 * `VERTICAL_INTENT_CAPS_BROKER` names; the pure host takes `SqliteScopeHostOptions.intentCaps`.
 * Unset (the default), every scope refuses at the caps exactly as before. Set, a scope still refuses
 * unless {@link intentCapsLifted} says its deployment hands its intents to the broker.
 */
export const INTENT_CAPS_BINDING = 'SUBSTRAT_INTENT_CAPS';
export const INTENT_CAPS_BROKER = 'broker';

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
 * Whether a scope's pending-intent caps give way, so it refuses at nothing (B18). Only with the switch on, the broker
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
