/**
 * A5 (#3471, rfc/broker-and-tenant-isolation.md §4.7), K-74: the modes a scope hands off under,
 * the receivers each owes, and the live receiver that makes the broker the real path for an intent.
 *
 * **Two modes, per scope**, decided by the control plane and told to each scope on the answer to its
 * wake (`wake.broker`):
 *
 * - `off`: the scope hands nothing off. The drain is the only path, as before A1.
 * - `live`: each intent is owed the real receiver (`LIVE_RECEIVER`), which asks the platform's drain
 *   engine to run that scope's intents now and holds the delivery until the intent is settled. An
 *   event is owed the lake (`lake`, A6) and the relay to the tenant's other apps (`relay`, K-74)
 *   where the control plane gives them to the broker, each told per scope on the wake answer. An
 *   event owed neither is not handed off at all (`eventsOwed`): the broker would hold it, owed
 *   nothing, until its retention ran out.
 *
 * A third mode, `shadow`, handed everything to a recorder beside the drain, for a comparison of the
 * two. Both are gone (K-74). A control plane from before may still say `shadow`, and a scope reads it
 * as `off` (`deliveryModeOf`); a message a scope from before hands off in shadow is owed nothing
 * (`receiversFor`).
 *
 * **Which receivers a message is owed is fixed when the broker accepts it**, from the mode the
 * scope handed it off under (`receiversFor`), and stored with the message (`handoff_mode`). A
 * message handed off live keeps its live delivery after a cut-back, and the live receiver is
 * idempotent on the intent's own state, so the drain taking it back and the broker finishing it
 * never run it twice.
 */
import type { BrokerMessage, BrokerMessageKind, BrokerSql, DeliveryReceiver } from './delivery-broker.js';
import { DeliveryFailure } from './delivery-policy.js';
import { PEER_INVOKE_KIND } from '@substrat-run/contracts';
import { LAKE_RECEIVER } from './broker-lake-receiver.js';

export type DeliveryMode = 'off' | 'live';

export const DELIVERY_MODES: readonly DeliveryMode[] = ['off', 'live'];

export const isDeliveryMode = (v: unknown): v is DeliveryMode => typeof v === 'string' && (DELIVERY_MODES as readonly string[]).includes(v);

/**
 * The mode a wake's answer told, as a scope applies it: `live`, or `off` for `off` and for the
 * `shadow` a control plane from before may still say. Undefined for anything else, which a scope
 * ignores (the answer named no mode).
 */
export function deliveryModeOf(v: unknown): DeliveryMode | undefined {
  if (v === 'live') return 'live';
  return v === 'off' || v === 'shadow' ? 'off' : undefined;
}

/** The real receiver's subscription: intents handed off live. */
export const LIVE_RECEIVER = 'live';

/**
 * The env var a script sets to hand off whatever the control plane says, owing every receiver as
 * A1–A4 did: `always`. For a test worker or a self-hosted script with no control plane to ask. The
 * uploader never sets it.
 */
export const DELIVERY_HANDOFF_ENV = 'SUBSTRAT_DELIVERY_HANDOFF';

/** What a handoff says about the messages it carries (`DeliveryBroker.handOff`'s second argument). */
export interface HandOffOptions {
  /** The mode the scope handed them off under. Absent (a harness, `DELIVERY_HANDOFF_ENV`): every receiver. */
  mode?: 'live';
  /**
   * A6 (#3472): the lake is this broker's for the scope's events (`DELIVERY_BROKER_LAKE`), so each
   * event is also owed the lake receiver (`LAKE_RECEIVER`). Only with `mode: 'live'`.
   */
  lake?: boolean;
  /**
   * K-74 (the relay's sending half): the scope's events go to the app's relay as well
   * (`DELIVERY_BROKER_RELAY`), so each event is also owed `RELAY_SUBSCRIPTION`, which hands it to
   * every app of the tenant that imports its type. Only with `mode: 'live'`, like `lake`. A broker
   * given no relay has no such subscription, so the event is owed nothing more.
   */
  relay?: boolean;
  /**
   * D-90 (§5): the broker delivers the scope's queued peer calls itself (`PEER_RECEIVER`,
   * `broker-peer.ts`) rather than asking the platform's drain to run them. Only with `mode: 'live'`,
   * and only a `peer-invoke` intent is owed it; every other intent is still owed `LIVE_RECEIVER`.
   * Off by default: nothing tells a hosted scope so yet.
   */
  peer?: boolean;
}

/**
 * Whether a handoff under `options` owes its events any receiver, and so hands them off at all. With
 * no mode, every receiver; live, the lake or the relay. A scope that owes its events nothing still
 * moves its event mark past them, so a lake or relay that comes on later is owed only what follows.
 */
export const eventsOwed = (options: HandOffOptions): boolean =>
  options.mode === undefined || options.lake === true || options.relay === true;

/**
 * The subscription an adapter registers the relay under (`BrokerRelay.receiver`). Its deliveries
 * have the store's retries, pause and dead letter (A4) like any receiver's. Declared here, beside
 * the modes that owe it, and re-exported by `broker-relay.ts`.
 */
export const RELAY_SUBSCRIPTION = 'relay';

/**
 * K-74: the handoff modes a broker stores for a message handed off `live` with the relay on, without
 * and with the lake. A broker from before never sees them: only a scope on the same kernel, told by
 * a control plane that knows them, hands off with `relay`.
 */
export const LIVE_RELAY_MODE = 'live+relay';
/**
 * D-90 (§5): the subscription the broker delivers a scope's queued peer calls under, itself
 * (`peerIntentReceiver` in `broker-peer.ts`), when the scope handed them off with `peer`.
 */
export const PEER_RECEIVER = 'peer';
export const LIVE_LAKE_RELAY_MODE = 'live+lake+relay';

/** The flags a live mode may carry after `live`, in the one order a stored mode spells them. */
const LIVE_FLAGS = ['lake', 'relay', 'peer'] as const;
type LiveFlag = (typeof LIVE_FLAGS)[number];

/**
 * The flags a stored live mode names (`live`, `live+lake`, `live+relay+peer`, …), or null for a mode
 * that is not live. Only the canonical spelling `storedHandoffMode` writes is read: a flag out of order,
 * repeated or unknown makes the mode unknown, owed what an unknown mode is owed.
 */
function liveFlagsOf(mode: string | null | undefined): Readonly<Record<LiveFlag, boolean>> | null {
  if (!mode) return null;
  const [head, ...rest] = mode.split('+');
  if (head !== 'live') return null;
  const flags: Record<LiveFlag, boolean> = { lake: false, relay: false, peer: false };
  let at = -1;
  for (const f of rest) {
    const i = (LIVE_FLAGS as readonly string[]).indexOf(f);
    if (i <= at) return null;
    at = i;
    flags[f as LiveFlag] = true;
  }
  return flags;
}

/**
 * The receivers a message is owed, from the mode it was handed off under: `undefined` is every
 * receiver the store has (no mode: A1–A4's behaviour). Only names the store knows are owed. `type` is
 * the event's type or the intent's kind: under a mode with `peer` (D-90), a `peer-invoke` intent is
 * owed the broker's own peer delivery (`PEER_RECEIVER`) instead of the live receiver.
 */
export function receiversFor(mode: string | null | undefined, kind: BrokerMessageKind, type?: string): readonly string[] | undefined {
  // A scope from before hands off in shadow, whose recorder is gone: owed nothing, held until pruned.
  if (mode === 'shadow') return [];
  // Live: an intent is owed the real receiver (or, with `peer`, a peer call the broker's own); an event
  // the lake (A6) and the relay (K-74) where its mode says so. Neither ever owes an intent.
  const flags = liveFlagsOf(mode);
  if (flags) {
    if (kind === 'intent') return flags.peer && type === PEER_INVOKE_KIND ? [PEER_RECEIVER] : [LIVE_RECEIVER];
    return [...(flags.lake ? [LAKE_RECEIVER] : []), ...(flags.relay ? [RELAY_SUBSCRIPTION] : [])];
  }
  // K-74's receiver's half: an event another app's broker relayed is owed its one import subscription.
  if (mode?.startsWith(RELAYED_MODE_PREFIX)) return [mode.slice(RELAYED_MODE_PREFIX.length)];
  return undefined;
}

/**
 * K-74's receiver's half: the mode a broker stores with an event another app's broker relayed here,
 * followed by the one subscription it is owed (`BrokerStore.acceptRelayed`). No scope hands off under
 * it, so no handoff can reach an import subscription, and a relayed event reaches no other receiver.
 */
export const RELAYED_MODE_PREFIX = 'relayed:';

/**
 * The mode a broker stores with a message, from what its handoff said: `live` with `lake` and/or
 * `relay` is the live mode naming them; anything else is the mode as handed off, and null for none.
 */
export function storedHandoffMode(options: { mode?: string; lake?: boolean; relay?: boolean; peer?: boolean }): string | null {
  if (options.mode !== 'live') return options.mode ?? null;
  return ['live', ...LIVE_FLAGS.filter((f) => options[f] === true)].join('+');
}

/** How long the shadow recorder kept a record: the week its comparison was read over, and a day. */
const SHADOW_LEFTOVER_RETENTION_MS = 8 * 24 * 60 * 60_000;

/** How many leftover records one prune deletes; the rest go in the next. */
const SHADOW_LEFTOVER_PRUNE_BATCH = 500;

/**
 * K-74: what the shadow recorder left in a broker's database (`broker_shadow_records`; ids, types and
 * times, never a body), pruned on its own retention (K-70) until none is left. Nothing writes the
 * table any more. It and `broker_shadow_starts` stay until a migration drops them.
 */
export class ShadowLeftovers {
  constructor(private readonly sql: BrokerSql) {}

  /** Drop records past their retention, one batch. */
  prune(now: number): void {
    this.sql.run(
      `DELETE FROM broker_shadow_records WHERE message_id IN (
         SELECT message_id FROM broker_shadow_records WHERE recorded_at <= ? LIMIT ?)`,
      now - SHADOW_LEFTOVER_RETENTION_MS,
      SHADOW_LEFTOVER_PRUNE_BATCH,
    );
  }

  /** Epoch ms the oldest record's retention runs out, or null when none is left. */
  nextWakeAt(): number | null {
    const row = this.sql.all<{ oldest: number | null }>('SELECT MIN(recorded_at) AS oldest FROM broker_shadow_records')[0];
    return row?.oldest == null ? null : row.oldest + SHADOW_LEFTOVER_RETENTION_MS;
  }
}


/** Where an intent stands in its scope, as the live receiver asks it. */
export type IntentState = 'pending' | 'settled' | 'absent';

/** The reads `intentStateQuery` makes: one primary-key read. */
export const intentStateQuery = (id: string): { sql: string; params: unknown[] } => ({
  sql: 'SELECT status FROM _substrat_platform_requests WHERE id = ?',
  params: [id],
});

/** An intent's state from `intentStateQuery`'s rows. */
export const intentStateOf = (rows: readonly { status?: unknown }[]): IntentState =>
  rows.length === 0 ? 'absent' : rows[0]!.status === 'pending' ? 'pending' : 'settled';

/**
 * What the platform answered the live receiver's ask: it ran (or queued) the drain, it did and comes
 * back for what that drain leaves pending (`kept`), or the tenant is not live.
 */
export type DriveAnswer = 'driven' | 'kept' | 'not-live';

export interface LiveIntentReceiverDeps {
  /** The intent's state in its scope, now. */
  state(message: BrokerMessage): Promise<IntentState>;
  /** Ask the platform's drain engine to run this scope's intents. Throws when the ask did not land. */
  drive(message: BrokerMessage): Promise<DriveAnswer>;
  /** The waits between looks at the intent after asking; their sum is how long one attempt waits. */
  settleWaitsMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

/** The live receiver's default looks after an ask: half a second, then one, two and four. */
export const LIVE_SETTLE_WAITS_MS: readonly number[] = [500, 1_000, 2_000, 4_000];

/**
 * The real receiver (`LIVE_RECEIVER`): an intent is delivered once it is no longer pending in its
 * scope. The broker does not run the intent itself; the drain engine does, as it always has, so an
 * intent is executed by one engine whichever path asked, and the ask is idempotent on the intent's
 * own state. A settled or absent intent is delivered at once (another driver took it). A pending
 * one is asked for and looked at again; still pending, the attempt fails and the broker retries it
 * under its policy. An event is never owed here (`receiversFor`), and is delivered as a no-op if one
 * ever is.
 *
 * `kept`: pending is no failure where the platform comes back for it. An intent can wait for hours (a
 * provider's `Retry-After`, a person who has not given consent), and counting that as failed attempts
 * paused this receiver for every other intent of the app, then gave up on one that was only waiting.
 *
 * `not-live`: the platform says this tenant is not live (a cut-back). The intent is the drain's
 * again, and the delivery settles here, so the broker never asks twice for what it no longer owns.
 */
export function liveIntentReceiver(deps: LiveIntentReceiverDeps): DeliveryReceiver {
  const waits = deps.settleWaitsMs ?? LIVE_SETTLE_WAITS_MS;
  const timers = globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown };
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => void timers.setTimeout(r, ms)));
  return {
    deliver: async (m) => {
      if (m.kind !== 'intent') return;
      if ((await deps.state(m)) !== 'pending') return;
      const answer = await deps.drive(m);
      if (answer === 'not-live') return;
      for (const ms of waits) {
        await sleep(ms);
        if ((await deps.state(m)) !== 'pending') return;
      }
      if (answer === 'kept') return;
      throw new DeliveryFailure(`intent ${m.id} is still pending after the drain was asked to run it`, { status: 503 });
    },
  };
}
