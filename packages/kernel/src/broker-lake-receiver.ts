/**
 * A6 (#3472, rfc/broker-and-tenant-isolation.md §9.2, K-74): the lake as one subscriber of the
 * delivery broker.
 *
 * **What it is owed.** An event handed off under `live` with the lake switched on for its tenant and
 * app (`HandOffOptions.lake`, stored as `LIVE_LAKE_MODE`) is owed to this receiver beside the
 * recorder (`receiversFor`). Nothing else is: an intent never, an event handed off in shadow or in
 * live without the lake never, and a message keeps the receivers it was first owed, so a later switch
 * cannot send an event handed off before it to the lake through the broker. Those stay the drain's.
 *
 * **What a delivery is.** The event is in the lake once its scope has stamped it shipped
 * (`_substrat_outbox.drained_at`), which only a ship the stream confirmed licenses
 * (`drainScopeEvents`: read, seal, ship, then stamp). The receiver does not ship the bytes itself: it
 * asks the platform to ship that scope's events now (`ship`), and holds the delivery until the stamp
 * is there, exactly as the live receiver holds an intent until it is settled. So the payload is
 * sealed per subject on the new path by the same function that seals it on the drain's (#3464), and
 * the stream schema stays the outbox's (`lint:lake-schema`).
 *
 * **One owner per event.** The stamp is the ownership test, and the platform runs every ship for a
 * scope whose lake the broker owns through one per-scope runner, one at a time: an event the drain
 * shipped first (a fallback, a cut-back) is found stamped and delivered without asking; one the
 * broker asked for is stamped by that ship, and no other driver of the scope ships it again. A
 * platform that says it does not hold this scope's lake for the broker (`not-owned`: the switch is
 * off for it, a control plane from before A6, no per-scope runner) leaves the event to the drain, and
 * the delivery is done: the broker never ships what the platform has not switched on.
 *
 * **Retry.** A ship asked for and not stamped within the waits is a failure the broker retries on its
 * policy (a 503: retried, and counted, and after its attempts a dead letter the tenant's admin sees).
 * Asking again is idempotent: a stamped event is never shipped twice by this path.
 */
import type { BrokerMessage, DeliveryReceiver } from './delivery-broker.js';
import { DeliveryFailure } from './delivery-policy.js';

/** The lake's subscription: events handed off live with the lake switched on (`LIVE_LAKE_MODE`). */
export const LAKE_RECEIVER = 'lake';

/**
 * The handoff mode a broker stores for a message handed off `live` with the lake on. A broker from
 * before A6 never sees it: only a scope on the same kernel, told by a control plane that knows it,
 * hands off with `lake`.
 */
export const LIVE_LAKE_MODE = 'live+lake';

/** Where one event stands with the lake, read from its scope: stamped shipped, not yet, or no row. */
export type EventLakeState = 'shipped' | 'unshipped' | 'absent';

/** The read `eventLakeStateQuery` makes: one primary-key read of the scope's outbox. */
export const eventLakeStateQuery = (id: string): { sql: string; params: unknown[] } => ({
  sql: 'SELECT drained_at FROM _substrat_outbox WHERE id = ?',
  params: [id],
});

/**
 * The state that read's rows say. No row is `absent`: pruned, which happens only after a ship, or a
 * row that was never this scope's. Either way there is nothing for the lake receiver to ship.
 */
export function eventLakeStateOf(rows: readonly { drained_at?: unknown }[]): EventLakeState {
  const row = rows[0];
  if (!row) return 'absent';
  return row.drained_at === null || row.drained_at === undefined ? 'unshipped' : 'shipped';
}

/** The platform's answer to the lake receiver's ask: it is shipping the scope's events, or the lake is not the broker's here. */
export type LakeShipAnswer = 'shipping' | 'not-owned';

export interface LakeEventReceiverDeps {
  /** The event's state in its scope, now. */
  state(message: BrokerMessage): Promise<EventLakeState>;
  /** Ask the platform to ship this scope's events now. Throws when the ask did not land. */
  ship(message: BrokerMessage): Promise<LakeShipAnswer>;
  /** The waits between looks at the event after asking; their sum is how long one attempt waits. */
  settleWaitsMs?: readonly number[];
  /** A wait, for a test that runs on its own clock. Defaults to a timer. */
  sleep?: (ms: number) => Promise<void>;
}

/** How long one attempt watches for the ship it asked for: the per-scope runner starts at once, and a batch is one stream request. */
export const LAKE_SETTLE_WAITS_MS: readonly number[] = [500, 1_000, 2_000, 4_000, 8_000];

/** The lake receiver (`LAKE_RECEIVER`). See the file's header for what a delivery is. */
export function lakeEventReceiver(deps: LakeEventReceiverDeps): DeliveryReceiver {
  const waits = deps.settleWaitsMs ?? LAKE_SETTLE_WAITS_MS;
  const timers = globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown };
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => void timers.setTimeout(r, ms)));
  return {
    deliver: async (m) => {
      if (m.kind !== 'event') return;
      if ((await deps.state(m)) !== 'unshipped') return;
      if ((await deps.ship(m)) === 'not-owned') return;
      for (const ms of waits) {
        await sleep(ms);
        if ((await deps.state(m)) !== 'unshipped') return;
      }
      throw new DeliveryFailure(`event ${m.id} is not in the lake yet after its scope's ship was asked for`, { status: 503 });
    },
  };
}
