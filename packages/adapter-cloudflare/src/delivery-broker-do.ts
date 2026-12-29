/**
 * K-74 on the Durable Object: the delivery broker, one object per (tenant, app, environment), named
 * `brokerName(tenantId, app, environment)` in the namespace the app's script binds as
 * `SUBSTRAT_DELIVERY_BROKER`. Production's is `<tenant>/<app>`, as before environments (D-83, #3639).
 * It sits in the app's own script, so a scope's handoff is a direct call.
 *
 * It keeps what it accepts in its own SQLite, through the kernel's `BrokerStore` — the same store
 * the pure host's `InProcessDeliveryBroker` uses — and acknowledges in the transaction that stores.
 * Acceptance is idempotent by message id: a handoff repeated after a lost acknowledgement stores
 * nothing twice.
 *
 * Delivery runs from the object's alarm, and only when a receiver is configured. A broker with none
 * holds what it accepts, bounded by `BROKER_HELD_RETENTION_MS`, with one alarm to prune it; the one
 * the platform supplies (A5, `delivery-broker-platform.ts`) has the live receiver and the lake receiver.
 * An object holding nothing arms nothing (D-79).
 *
 * Retries, the pause per receiver, ordering per key and dead letter (A4, #3470) are the kernel's
 * `BrokerStore` over this object's SQLite; the alarm is what runs them. Each receiver is a
 * subscription: `receiver` alone is the one named `'default'`. A dead letter is resent or discarded
 * over RPC (`resend`, `discard`), and read with `deadLetters`.
 *
 * #3474: with `SUBSTRAT_BROKER_TELEMETRY` bound, it writes a data point at each receipt and delivery
 * attempt, and its state (depth, oldest age, paused receivers, dead letters) whenever that moves
 * (`BrokerTelemetry`, `broker-telemetry.ts`). `state()` answers the same report to a staff read.
 *
 * A6 (#3472): with `lakeEvents`, an event handed off live with the lake on is also owed the lake
 * receiver (`LAKE_RECEIVER`), which asks the platform to ship its scope's events and holds the
 * delivery until the scope has stamped the event shipped (the kernel's `lakeEventReceiver`).
 *
 * A5 (#3471): with `live`, intents handed off live are owed to that receiver (`LIVE_RECEIVER`).
 * Which receivers a message is owed is the mode its handoff named (`receiversFor`).
 * `definePlatformDeliveryBrokerDO` (`delivery-broker-platform.ts`) is the hosted wiring. K-74: the
 * shadow recorder is gone; what it left in this object is pruned on its retention (`ShadowLeftovers`).
 *
 * #3474: it counts exactly what it receives, delivers, retries, dead-letters, and what a person
 * resends or discards, per UTC day (the kernel's `broker-counts.ts`), and with `SUBSTRAT_BROKER_LAKE`
 * bound it ships those counts to the lake at most every five minutes, from its alarm. `counts()`
 * answers them to a staff read. Unbound, they are kept, bounded, and shipped nowhere.
 *
 * #3472: with `SUBSTRAT_BROKER_DELIVERY_LAKE` bound, it also records its own delivery events (each
 * retry, slow-down, dead letter and what became of it, and a receiver's pause starting and ending) in
 * the transaction that decides them, and ships them to the lake's delivery stream from its alarm,
 * right after the pass that made them (the kernel's `broker-delivery-events.ts`). Unbound, it records
 * none: the store is opened without them.
 *
 * Given a `relay` (#3469), the broker also hands events to other apps' brokers through the router
 * and takes theirs (`acceptRelayed`, which vertical-host's `/internal/broker-relay` door calls), sends
 * requests and pairs their replies: the kernel's `BrokerRelay`, over the same SQLite, registered as
 * the subscription `RELAY_SUBSCRIPTION`. The alarm runs its pass after the delivery pass. No
 * deployment is given a relay yet: how a broker's call reaches the router under its own app's
 * identity is the hosted half still to build.
 *
 * K-74's receiver's half: with a relay, an event another app's broker relays here is taken into this
 * store under a subscription per (from app, type) (`importSubscriptionsOf`), under the policy this
 * app's deployed version declares for that import, read from `SUBSTRAT_BROKER_IMPORTS`, which the
 * uploader writes per version (contracts' `RELAY_IMPORTS_BINDING`). So its attempts, backoff, order,
 * pause and dead letter are this store's, and an event no import declares goes under the platform's
 * policy in one subscription. A facet's env is empty, so a supervised broker reads no declaration; it
 * runs without a relay today.
 */
import { DurableObject } from 'cloudflare:workers';
import {
  BrokerRelay,
  BrokerStore,
  LAKE_RECEIVER,
  LIVE_RECEIVER,
  PEER_DELIVERY_POLICY,
  PEER_RECEIVER,
  ShadowLeftovers,
  type HandOffOptions,
  BrokerTelemetry,
  type BrokerStateReport,
  RELAY_SUBSCRIPTION,
  importSubscriptionsOf,
  runDeliveryPass,
  BROKER_COUNT_SHIP_MS,
  BROKER_DELIVERY_EVENT_RETRY_MS,
  type BrokerCountDay,
  type BrokerDeliveryEventSink,
  type BrokerLakeSink,
  type BrokerTelemetrySink,
  type BrokerErasure,
  type BrokerErasureTarget,
  type BrokerMessage,
  type BrokerRelayOptions,
  type BrokerSubscriptionSpec,
  type BrokerTiming,
  type BrokerQueue,
  type DeadLetter,
  type DeliveryPass,
  type DeliveryPolicyInput,
  type DeliveryReceiver,
  type HandOffAnswer,
  type HandoffMarks,
  type RelayHop,
  type RelayReply,
  type RelayRequest,
  type WaitRecord,
} from '@substrat-run/kernel';
import { meterPlatformEntries, platformObjectWork, type PlatformObjectWork } from './platform-object-work.js';
import { analyticsBrokerSink, brokerIdsOf, brokerTelemetryDataset } from './broker-telemetry.js';
import { brokerDeliveryLakeStream, brokerLakeStream, pipelineBrokerDeliveryEventSink, pipelineBrokerLakeSink } from './broker-lake.js';
import { RELAY_IMPORTS_BINDING, relayEnvelope, relayImportsOf, type RelayAnswer, type RelayEnvelope } from '@substrat-run/contracts';
import {
  assertBrokerNotSupervised,
  BROKER_SUPERVISOR_OWNED,
  brokerRpcMethods,
  type BrokerFacetEnv,
  type BrokerPlatformHandle,
  type BrokerSupervisedReply,
} from './broker-facet-seam.js';
import { armAlarmNoLaterThan, runAlarm } from '@substrat-run/kernel/alarm';
import type { BrokerMoveView, BrokerReceiverView } from './broker-move.js';

/**
 * How long the broker waits before its next pass after one that threw, doubling with each pass in a row
 * that throws, up to {@link BROKER_FAILED_PASS_MAX_MS}. A pass that throws still arms the alarm (in its
 * `finally`), or nothing would wake the broker again until the next handoff; the wait keeps a work that
 * stays due from waking it on every round trip. The count is kept in storage (`BROKER_FAILED_PASSES_KEY`)
 * on the failure path only, so it survives an eviction between tries and the wait reaches its cap; a
 * healthy pass reads and writes nothing of it and arms exactly as before.
 */
export const BROKER_FAILED_PASS_RETRY_MS = 2_000;
export const BROKER_FAILED_PASS_MAX_MS = 5 * 60_000;
/**
 * Where the passes in a row that threw are kept: `{ n, at }`, written by a pass that threw. Read only by
 * the next pass that throws, which counts it as none when it is older than twice the cap or older than
 * a pass this instance ran through, so a streak that ended is not carried on.
 */
export const BROKER_FAILED_PASSES_KEY = 'broker:failed-passes';

/** One receiver of the broker, made from the script's env. */
export interface DeliveryBrokerSubscription<Env> {
  name: string;
  receiver: (env: Env) => DeliveryReceiver;
  policy?: DeliveryPolicyInput;
}

export interface DeliveryBrokerOptions<Env> {
  /** Where due messages are delivered, as the subscription named `'default'`. Omitted (and no `subscriptions`), the broker holds what it accepts. */
  receiver?: (env: Env) => DeliveryReceiver;
  /** The `receiver`'s policy, over the platform's (`DEFAULT_DELIVERY_POLICY`). */
  policy?: DeliveryPolicyInput;
  /** Further receivers, each its own subscription: its own attempts, pause and lanes. */
  subscriptions?: readonly DeliveryBrokerSubscription<Env>[];
  /** The platform's timing, over `BROKER_TIMING`. Production passes nothing. */
  timing?: Partial<BrokerTiming>;
  /** The jitter's draw. Defaults to `Math.random`. */
  random?: () => number;
  /** Epoch ms. Defaults to `Date.now`; a test script judges pauses and expiry on its own clock. */
  now?: () => number;
  /**
   * Broker to broker and request-reply (#3469): the router and the scope ends this broker relays
   * through, and the relay subscription's policy. Omitted, it relays nothing, and `acceptRelayed`
   * answers `no-broker`, as a deployment without a broker does. The relay judges deadlines on `now`.
   * Answering `null` for an env is the same as omitting it: the platform's broker relays only where
   * its script binds the relay's transport (#3491, `definePlatformDeliveryBrokerDO`).
   */
  relay?: (env: Env) => null | (Omit<BrokerRelayOptions, 'now' | 'store'> & {
    policy?: DeliveryPolicyInput;
    /**
     * K-74's receiver's half: the platform's policy for an import, which a declared policy sits over.
     * Production passes nothing; a test script shortens its waits.
     */
    importPolicy?: DeliveryPolicyInput;
  });
  /** A5: the real receiver for intents handed off live (`LIVE_RECEIVER`), and its policy. */
  live?: { receiver: (env: Env) => DeliveryReceiver; policy?: DeliveryPolicyInput };
  /**
   * D-90 (§5): the broker's own delivery of a queued peer call (`PEER_RECEIVER`), owed each
   * `peer-invoke` intent a scope hands off live with `peer`, under `PEER_DELIVERY_POLICY` unless `policy`
   * says otherwise. Omitted: such an intent is owed the live receiver, and the drain runs it.
   */
  peer?: { receiver: (env: Env) => DeliveryReceiver; policy?: DeliveryPolicyInput };
  /**
   * A6 (#3472): the lake receiver (`LAKE_RECEIVER`), owed each event handed off live with the lake on
   * (`HandOffOptions.lake`), and its policy. Omitted: no event is ever owed the lake here, so a scope
   * whose broker has none leaves the lake to the drain.
   */
  lakeEvents?: { receiver: (env: Env) => DeliveryReceiver; policy?: DeliveryPolicyInput };
  /**
   * #3474: where the exact counts are shipped. Omitted, the `SUBSTRAT_BROKER_LAKE` Pipelines binding
   * when the script binds one; null, nowhere. A test passes a recorder.
   */
  lake?: (env: Env) => BrokerLakeSink | null;
  /**
   * #3472: where the broker's own delivery events are shipped. Omitted, the
   * `SUBSTRAT_BROKER_DELIVERY_LAKE` Pipelines binding when the script binds one; null, nowhere, and
   * then none is recorded. A test passes a recorder.
   */
  deliveryLake?: (env: Env) => BrokerDeliveryEventSink | null;
  /**
   * #3474: where the points and state reports go. Omitted, the `SUBSTRAT_BROKER_TELEMETRY` dataset
   * when the script binds one; null, nowhere. A facet's sink (Track B) holds what it is given and
   * hands it on in `flush`, which the broker awaits at the end of each supervised call, while the
   * call's handle is still held. A failed flush drops its points, as a failed `writeDataPoint` does.
   */
  telemetry?: (env: Env) => (BrokerTelemetrySink & { flush?(): Promise<void> }) | null;
}

/** The broker as a scope reaches it over RPC. */
export interface DeliveryBrokerRpc {
  /** `options` (A5): the mode they were handed off under. */
  handOff(messages: BrokerMessage[], options?: HandOffOptions): Promise<HandOffAnswer>;
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
  /** #3474: the broker's state now, for staff. Null when telemetry is not bound. */
  state(): Promise<BrokerStateReport | null>;
  /** #3484: a subject's erasure, from the erasing scope's `redactSubject`. */
  eraseSubject(target: BrokerErasureTarget): Promise<BrokerErasure>;
  /** #3474: the exact counts on or after `since` (a UTC day), for staff and billing reads. */
  counts(since?: string): Promise<BrokerCountDay[]>;
}

/** The relay's half of the broker, as the receiving door and the app's host code reach it (#3469). */
export interface DeliveryBrokerRelayRpc {
  acceptRelayed(envelope: RelayEnvelope): Promise<RelayAnswer>;
  request(req: RelayRequest): Promise<WaitRecord>;
  reply(rep: RelayReply): Promise<void>;
  waitOf(requestId: string): Promise<WaitRecord | null>;
  relayHops(messageId: string): Promise<RelayHop[]>;
}

/** The broker's dead letter, over RPC: read, resend, discard. */
export interface DeliveryBrokerDeadLetterRpc {
  deadLetters(opts?: { receiver?: string; limit?: number; content?: boolean }): Promise<DeadLetter[]>;
  /**
   * #3877: the queue still owed: each receiver's share and pause, and the pending deliveries oldest
   * first. Not `queue`: workerd reserves that name for a Queues consumer and never exposes it over RPC.
   */
  deliveryQueue(opts?: { receiver?: string; limit?: number; content?: boolean }): Promise<BrokerQueue>;
  /** #3877: end a receiver's pause now; its first send is still the one probe. True when there was one to end. */
  resumeReceiver(receiver: string): Promise<boolean>;
  /** #3877: a waiting delivery due now, its attempts kept, its lane not jumped. Returns the deliveries moved. */
  sendNow(messageId: string, receiver?: string): Promise<number>;
  resend(messageId: string, receiver?: string): Promise<number>;
  discard(messageId: string, receiver?: string): Promise<number>;
}

export type DeliveryBrokerDOClass<Env> = new (
  ctx: DurableObjectState,
  env: Env,
) => DurableObject<Env> & DeliveryBrokerRpc & DeliveryBrokerDeadLetterRpc & DeliveryBrokerRelayRpc & { alarm(): Promise<void> };

export function defineDeliveryBrokerDO<Env = unknown>(options: DeliveryBrokerOptions<Env> = {}): DeliveryBrokerDOClass<Env> {
  return brokerClass(options, 'object');
}

/**
 * Where the broker class runs (Track B, #3466): as its own Durable Object (today, and every
 * deployment), or as a broker supervisor's facet (`defineDeliveryBrokerFacet`). Three differences in
 * a facet, each because a facet cannot do what the object does:
 *
 * - **The alarm is the supervisor's.** A facet cannot set one, so `armFor` sets nothing, and every
 *   `supervisedCall` answers with the broker's next wake read from its store, for the supervisor to arm.
 * - **The env is empty.** Its name comes from a constant the supervisor compiles into the facet's
 *   entry (`SUBSTRAT_BROKER_NAME`), and its receivers are built over `BrokerFacetEnv`, whose
 *   `platform()` is the handle the call inside carries. No binding reaches it.
 * - **The rollback fence is the object's.** A facet's storage is its own; only the object can meet
 *   storage a supervisor served.
 *
 * Internal: `defineDeliveryBrokerDO` and `defineDeliveryBrokerFacet` are the two doors.
 */
export type BrokerRuntime = 'object' | 'facet';

/** Kept beside the instances and not on the class, whose every method an RPC caller could reach. */
const moveViews = new WeakMap<object, () => BrokerMoveView>();

/**
 * Step B: what this broker is, for a move to compare (`broker-move.ts`): its receivers, what is carried
 * for it, and its next wake. For code holding the instance.
 */
export function brokerMoveViewOf(broker: object): BrokerMoveView {
  const view = moveViews.get(broker);
  if (!view) throw new Error('broker move: this broker class cannot say what it would be');
  return view();
}

export function brokerClass<Env = unknown>(options: DeliveryBrokerOptions<Env>, runtime: BrokerRuntime): DeliveryBrokerDOClass<Env> {
  const subscriptions: DeliveryBrokerSubscription<Env>[] = [
    ...(options.receiver ? [{ name: 'default', receiver: options.receiver, ...(options.policy ? { policy: options.policy } : {}) }] : []),
    ...(options.subscriptions ?? []),
  ];
  const now = options.now ?? Date.now;
  const rpc = new Set(brokerRpcMethods());
  const DeliveryBrokerDO = class DeliveryBrokerDO extends DurableObject<Env> implements DeliveryBrokerRpc, DeliveryBrokerDeadLetterRpc, DeliveryBrokerRelayRpc {
    private readonly store: BrokerStore;
    private readonly receivers: Record<string, DeliveryReceiver>;
    /** Step B: the same receivers as a move compares them (`brokerMoveViewOf`). */
    private readonly receiverViews: readonly BrokerReceiverView[];
    private readonly telemetry: BrokerTelemetry | null;
    /** Track B: hands a facet's points on through the call's handle; absent for a dataset written directly. */
    private readonly flushTelemetry: (() => Promise<void>) | undefined;
    private readonly relay: BrokerRelay | null;
    /** K-74: what the shadow recorder left in this object, pruned on its retention. */
    private readonly leftovers: ShadowLeftovers;
    private readonly lake: BrokerLakeSink | null;
    private readonly app: string;
    /** #3639: the named environment this broker belongs to, or undefined for production's. */
    private readonly environment: string | undefined;
    /** #3474: epoch ms before which no ship is tried again, after one that failed. In memory: a reset retries at once. */
    private shipBlockedUntil = 0;
    /** #3472: where the delivery events go, or null: then the store records none. */
    private readonly deliveryLake: BrokerDeliveryEventSink | null;
    /** #3472: as `shipBlockedUntil`, for the delivery events. */
    private deliveryShipBlockedUntil = 0;
    /** When this instance last ran a pass through: a failure count stored before it belongs to an ended streak. */
    private lastPassThroughAt = 0;
    /** The retry a pass that threw armed for, until a pass runs through; 0 when none is owed. */
    private failedPassRetryAt = 0;
    /** The object's name, `brokerName(tenant, app, environment)`; in a facet, the constant its entry carries. */
    private readonly brokerName: string | undefined;
    /** The rows each RPC entry reads and writes, as points in the scope-work dataset; none where the script binds none. */
    readonly objectWork: PlatformObjectWork | undefined;
    /** Track B: the supervisor's handle of each call inside the facet, the newest last. Empty as an object. */
    readonly #platformCalls: BrokerPlatformHandle[] = [];
    /** Track B: how many supervised calls are inside, and the handles of those that returned meanwhile. */
    #callsInside = 0;
    #retired: BrokerPlatformHandle[] = [];

    constructor(ctx: DurableObjectState, objectEnv: Env) {
      super(ctx, objectEnv);
      // Track B: the rollback fence, before any table of the broker's own is made.
      if (runtime === 'object') assertBrokerNotSupervised(ctx.storage);
      // In a facet, what its receivers are built over: its constants, and the call's handle.
      const env: Env =
        runtime === 'facet' ? ({ ...(objectEnv as object), platform: () => this.facetPlatform() } as Env) : objectEnv;
      moveViews.set(this, () => this.#moveView());
      this.brokerName = runtime === 'facet' ? (objectEnv as Partial<BrokerFacetEnv> | undefined)?.SUBSTRAT_BROKER_NAME : ctx.id.name;
      // The rows each call reads and writes, by entry, as points in the dataset the app's scopes already
      // write to (`platform-object-work.ts`): none where the script binds none, and no row of its own.
      // As an object only: a facet's rows are its supervisor's.
      const ids = brokerIdsOf(this.brokerName);
      this.objectWork = runtime === 'object'
        ? platformObjectWork(ctx, objectEnv, 'DeliveryBrokerDO', {
            binding: 'SUBSTRAT_SCOPE_WORK',
            tenant: ids.tenantId || null,
            vertical: ids.app || null,
          })
        : undefined;
      const sql = this.objectWork?.sql ?? ctx.storage.sql;
      const brokerSql = {
        run: (q: string, ...params: unknown[]) => void sql.exec(q, ...params),
        all: <T>(q: string, ...params: unknown[]) => sql.exec(q, ...params).toArray() as T[],
        transaction: <T>(fn: () => T): T => ctx.storage.transactionSync(fn),
      };
      const relayed = options.relay ? options.relay(env) : null;
      const { policy: relayPolicy, importPolicy, ...relayOptions } = relayed ?? {};
      // K-74: the imports this deployed version declares, fixed for the version: the option a test
      // passes, or the uploader's var. Absent or unreadable, every relayed event is undeclared.
      const imports = relayed
        ? (relayed.imports ?? relayImportsOf((env as Record<string, unknown> | undefined)?.[RELAY_IMPORTS_BINDING]) ?? [])
        : [];
      this.relay = relayed
        ? new BrokerRelay(brokerSql, { ...(relayOptions as Omit<BrokerRelayOptions, 'store'>), imports, store: () => this.store, now })
        : null;
      this.leftovers = new ShadowLeftovers(brokerSql);
      const all: (BrokerSubscriptionSpec & { receiver: DeliveryReceiver })[] = [
        ...subscriptions.map((s) => ({ name: s.name, receiver: s.receiver(env), ...(s.policy ? { policy: s.policy } : {}) })),
        ...(options.live
          ? [{ name: LIVE_RECEIVER, receiver: options.live.receiver(env), ...(options.live.policy ? { policy: options.live.policy } : {}) }]
          : []),
        ...(options.peer ? [{ name: PEER_RECEIVER, receiver: options.peer.receiver(env), policy: options.peer.policy ?? PEER_DELIVERY_POLICY, explicit: true }] : []),
        ...(options.lakeEvents
          ? [{ name: LAKE_RECEIVER, receiver: options.lakeEvents.receiver(env), ...(options.lakeEvents.policy ? { policy: options.lakeEvents.policy } : {}) }]
          : []),
        ...(this.relay ? [{ name: RELAY_SUBSCRIPTION, receiver: this.relay.receiver(), ...(relayPolicy ? { policy: relayPolicy } : {}) }] : []),
        ...(this.relay ? importSubscriptionsOf(imports, importPolicy).map((spec) => ({ ...spec, receiver: this.relay!.importReceiver() })) : []),
      ];
      this.receivers = Object.fromEntries(all.map((s) => [s.name, s.receiver]));
      this.receiverViews = all.map((s) => ({
        name: s.name,
        eventTypes: s.eventTypes ? [...s.eventTypes].sort() : null,
        explicit: s.explicit === true,
        ordered: s.policy?.ordered === true,
      }));
      if (options.deliveryLake) {
        this.deliveryLake = options.deliveryLake(env);
      } else {
        const stream = brokerDeliveryLakeStream(env);
        this.deliveryLake = stream ? pipelineBrokerDeliveryEventSink(stream) : null;
      }
      this.store = new BrokerStore(
        brokerSql,
        {
          subscriptions: all.map(({ receiver: _receiver, ...spec }) => spec),
          ...(options.timing ? { timing: options.timing } : {}),
          ...(options.random ? { random: options.random } : {}),
          now,
          // #3472: only a broker with a delivery lake to ship to records its delivery events.
          deliveryEvents: this.deliveryLake !== null,
        },
      );
      // #3474: points and state reports, only when the script binds the dataset, or as the option says.
      const dataset = options.telemetry ? null : brokerTelemetryDataset(env);
      const sink: (BrokerTelemetrySink & { flush?(): Promise<void> }) | null = options.telemetry
        ? options.telemetry(env)
        : dataset
          ? analyticsBrokerSink(dataset)
          : null;
      this.telemetry = sink ? new BrokerTelemetry(this.store, sink, brokerIdsOf(this.brokerName)) : null;
      this.flushTelemetry = sink?.flush ? () => sink.flush!() : undefined;
      const named = brokerIdsOf(this.brokerName);
      this.app = named.app;
      // #3639: a named environment's broker says so in what it ships; production's ships as before.
      this.environment = named.environment;
      if (options.lake) {
        this.lake = options.lake(env);
      } else {
        const stream = brokerLakeStream(env);
        this.lake = stream ? pipelineBrokerLakeSink(stream) : null;
      }
    }

    async counts(since?: string): Promise<BrokerCountDay[]> {
      return this.store.counts(since);
    }

    /** #3474: ship the counts the lake does not have, when a lake is bound and a ship is due. Never throws. */
    private async shipCountsIfDue(): Promise<void> {
      if (!this.lake) return;
      const at = now();
      const due = this.store.nextCountShipAt();
      if (due === null || due > at || this.shipBlockedUntil > at) return;
      try {
        await this.store.shipCounts(this.lake, this.app, at, this.environment);
      } catch (err) {
        // From the refusal, not the ship's start: a ship that hung for minutes still waits its back-off.
        this.shipBlockedUntil = now() + BROKER_COUNT_SHIP_MS;
        console.error('substrat: broker counts could not be shipped; the next ship retries them', err);
      }
    }

    /** #3472: ship the delivery events the lake does not have, when a delivery lake is bound and one is due. Never throws. */
    private async shipDeliveryEventsIfDue(): Promise<void> {
      if (!this.deliveryLake) return;
      const at = now();
      const due = this.store.nextDeliveryEventShipAt();
      if (due === null || due > at || this.deliveryShipBlockedUntil > at) return;
      try {
        await this.store.shipDeliveryEvents(this.deliveryLake, this.app, this.environment);
      } catch (err) {
        this.deliveryShipBlockedUntil = now() + BROKER_DELIVERY_EVENT_RETRY_MS;
        console.error('substrat: broker delivery events could not be shipped; the next ship retries them', err);
      }
    }

    async handOff(messages: BrokerMessage[], options: HandOffOptions = {}): Promise<HandOffAnswer> {
      // Read before the accept, with no await between: nothing else runs on the object.
      const held = this.telemetry?.heldBefore(messages);
      const at = now();
      const answer = this.store.accept(messages, at, options);
      if (held !== undefined) this.telemetry!.received(messages, held, at);
      await this.armFor();
      return answer;
    }

    async state(): Promise<BrokerStateReport | null> {
      return this.telemetry?.current(now()) ?? null;
    }

    async marks(tenantId: string, scopeId: string): Promise<HandoffMarks> {
      return this.store.marks(tenantId, scopeId);
    }

    /**
     * #3484: erase one subject from what this broker holds, dead letters included, in one
     * transaction. Answered before the erasing scope's coordinator destroys the key, so a throw here
     * refuses the erasure first.
     */
    async eraseSubject(target: BrokerErasureTarget): Promise<BrokerErasure> {
      return this.store.eraseSubject(target);
    }

    async deadLetters(opts: { receiver?: string; limit?: number; content?: boolean } = {}): Promise<DeadLetter[]> {
      return this.store.deadLetters(opts, now());
    }

    async deliveryQueue(opts: { receiver?: string; limit?: number; content?: boolean } = {}): Promise<BrokerQueue> {
      return this.store.queue(opts, now());
    }

    async resumeReceiver(receiver: string): Promise<boolean> {
      const resumed = this.store.resumeReceiver(receiver, now());
      // Every path, as in `resend`: what the pause held is due now, and the alarm says so.
      await this.armFor();
      return resumed;
    }

    async sendNow(messageId: string, receiver?: string): Promise<number> {
      const moved = this.store.sendNow(messageId, receiver, now());
      await this.armFor();
      return moved;
    }

    async resend(messageId: string, receiver?: string): Promise<number> {
      const moved = this.store.resend(messageId, receiver, now());
      if (moved) this.telemetry?.settle(now());
      // Every path: a retry after an arm that failed finds nothing to move, and must still arm.
      await this.armFor();
      return moved;
    }

    async discard(messageId: string, receiver?: string): Promise<number> {
      const settled = this.store.discard(messageId, receiver, now());
      if (settled) this.telemetry?.settle(now());
      // A discarded head lets its lane move on: what waited behind it is due now. Every path, as in `resend`.
      await this.armFor();
      return settled;
    }

    /** The handler's sets know the time it runs for (`runAlarm`): a next alarm is always later than it. */
    async alarm(info?: AlarmInvocationInfo): Promise<void> {
      await runAlarm(this.ctx.storage, info, () => this.#alarm());
    }

    async #alarm(): Promise<void> {
      await this.runPass();
    }

    /**
     * One delivery pass and, with a relay, the relay's pass, then the alarm re-armed for what they left.
     * Re-armed whether or not the pass threw: a throw is still thrown, so it is seen (the runtime logs the
     * alarm's failure and retries it), and the alarm then waits `BROKER_FAILED_PASS_RETRY_MS`, doubling,
     * rather than stay unset until the next handoff or wake at once for work that stays due.
     */
    protected async runPass(): Promise<DeliveryPass> {
      let ranThrough = false;
      try {
        const pass = await runDeliveryPass(this.store, this.receivers, now, undefined, this.telemetry?.passObserver());
        if (this.relay) await this.relay.pass();
        this.leftovers.prune(now());
        this.telemetry?.settle(now());
        await this.shipCountsIfDue();
        await this.shipDeliveryEventsIfDue();
        ranThrough = true;
        return pass;
      } finally {
        if (ranThrough) {
          this.lastPassThroughAt = Date.now();
          this.failedPassRetryAt = 0;
          await this.armFor();
        } else {
          // The pass's own throw is the one that leaves here: a count or an arm that throws too is only logged.
          await (async () => {
            const at = Date.now();
            const kept = await this.ctx.storage.get<{ n: number; at: number }>(BROKER_FAILED_PASSES_KEY);
            const n = kept && at - kept.at <= 2 * BROKER_FAILED_PASS_MAX_MS && kept.at > this.lastPassThroughAt ? kept.n : 0;
            await this.ctx.storage.put(BROKER_FAILED_PASSES_KEY, { n: n + 1, at });
            this.failedPassRetryAt = at + Math.min(BROKER_FAILED_PASS_RETRY_MS * 2 ** n, BROKER_FAILED_PASS_MAX_MS);
            await this.armFor(this.failedPassRetryAt);
          })().catch((err: unknown) => console.error('substrat: the broker could not re-arm after a pass that threw', err));
        }
      }
    }

    // -- broker to broker (#3469) --------------------------------------------------------------

    private relayOrThrow(): BrokerRelay {
      if (!this.relay) throw new Error('this broker relays nothing: it was given no relay');
      return this.relay;
    }

    async acceptRelayed(envelope: RelayEnvelope): Promise<RelayAnswer> {
      if (!this.relay) return { outcome: 'no-broker' };
      const answer = this.relay.accept(relayEnvelope.parse(envelope));
      await this.armFor();
      return answer;
    }

    async request(req: RelayRequest): Promise<WaitRecord> {
      const wait = this.relayOrThrow().request(req);
      await this.armFor();
      return wait;
    }

    async reply(rep: RelayReply): Promise<void> {
      this.relayOrThrow().reply(rep);
      await this.armFor();
    }

    async waitOf(requestId: string): Promise<WaitRecord | null> {
      return this.relayOrThrow().waitOf(requestId);
    }

    async relayHops(messageId: string): Promise<RelayHop[]> {
      return this.relayOrThrow().hops(messageId);
    }

    /**
     * The one alarm, moved only earlier: the next due delivery, relay item or deadline, or the next
     * row whose bound runs out (`BrokerStore.nextWakeAt`, `BrokerRelay.nextWakeAt`), and nothing when
     * the broker holds nothing. `notBefore`: after a pass that threw, the earliest it may be set for
     * (`runPass`).
     */
    private async armFor(notBefore?: number): Promise<void> {
      // Track B: a facet cannot set an alarm. Its supervisor arms from `supervisedCall`'s answer.
      if (runtime === 'facet') return;
      const next = this.nextWakeAt();
      if (next === null) return;
      // After a pass that threw, no arm comes before its retry (a handoff meanwhile included): the pass
      // covers all held work, and the next one would meet what threw. Kept in memory: after an eviction
      // one handoff may arm early, once.
      const at = Math.max(next, notBefore ?? 0, this.failedPassRetryAt);
      await armAlarmNoLaterThan(this.ctx.storage, at);
    }

    /** The instant the broker next needs waking for, from its own rows, or null when nothing is held. */
    private nextWakeAt(): number | null {
      // #3474: a due ship of the counts wakes the broker too, but only with a lake to ship to.
      const ship = this.lake ? this.store.nextCountShipAt() : null;
      // #3472: unshipped delivery events (a resend or discard records one outside a pass) wake it too.
      const deliveryShip = this.deliveryLake ? this.store.nextDeliveryEventShipAt() : null;
      const times = [
        this.store.nextWakeAt(),
        this.relay?.nextWakeAt() ?? null,
        this.leftovers.nextWakeAt(),
        ship === null ? null : Math.max(ship, this.shipBlockedUntil),
        deliveryShip === null ? null : Math.max(deliveryShip, this.deliveryShipBlockedUntil),
      ].filter((t): t is number => t !== null);
      return times.length ? Math.min(...times) : null;
    }

    #moveView(): BrokerMoveView {
      return {
        receivers: this.receiverViews,
        carried: {
          relay: this.relay !== null,
          telemetry: this.telemetry !== null,
          counts: this.lake !== null,
          deliveryEvents: this.deliveryLake !== null,
        },
        wakeAt: this.nextWakeAt(),
      };
    }

    // -- Track B: the facet's door for its supervisor (`defineDeliveryBrokerFacet`) ------------

    /** The handle of the call inside, for the receivers. Throws when no supervised call is inside. */
    private facetPlatform(): BrokerPlatformHandle {
      const handle = this.#platformCalls.at(-1);
      if (!handle) throw new Error('delivery broker facet: no supervised call is inside, so nothing reaches the platform');
      return handle;
    }

    /**
     * Track B: one call from the supervisor, by name, with the broker's next wake beside its value,
     * for the supervisor to arm. Callable: the alarm, the broker's RPC surface (`brokerRpcMethods`),
     * and a method a subclass of the facet adds (a fixture's probe), which the supervisor forwards
     * only when told to. `handle` is what the call may reach the platform through, held while it is
     * inside. A call that throws carries no wake: the supervisor keeps the alarm it armed first.
     */
    async supervisedCall(method: string, args: unknown[], handle?: BrokerPlatformHandle): Promise<BrokerSupervisedReply> {
      if (runtime !== 'facet') {
        throw new Error("delivery broker: 'supervisedCall' is a facet's door for its supervisor, and this broker runs as an object");
      }
      const name = typeof method === 'string' ? method : '';
      const callable = name === 'alarm' || (rpc.has(name) && !BROKER_SUPERVISOR_OWNED.has(name)) || addedBelow(this, name);
      const fn = callable ? (this as unknown as Record<string, unknown>)[name] : undefined;
      if (typeof fn !== 'function') throw new Error(`delivery broker facet: no forwarded method '${String(method)}'`);
      // A receiver takes the newest handle, which may be another call's (an alarm pass and a staff
      // read overlapping). The runtime releases a handle when its own call returns, so each is held
      // (`dup`) until no call is inside: a request still in flight through it then finishes.
      const held = handle ? holdHandle(handle) : null;
      if (held) this.#platformCalls.push(held);
      this.#callsInside += 1;
      let value: unknown;
      try {
        value = await (fn as (...a: unknown[]) => unknown).apply(this, Array.isArray(args) ? args : []);
      } finally {
        // #3474: the points the call made, through its handle while it is still held. Never fails the call.
        if (held && this.flushTelemetry) {
          try {
            await this.flushTelemetry();
          } catch (err) {
            console.error('substrat: broker facet telemetry could not be handed to its supervisor; dropped', err);
          }
        }
        this.#callsInside -= 1;
        if (held) {
          this.#platformCalls.splice(this.#platformCalls.lastIndexOf(held), 1);
          this.#retired.push(held);
        }
        if (this.#callsInside === 0) {
          for (const h of this.#retired.splice(0)) releaseHandle(h);
        }
      }
      return { value, wakeAt: this.nextWakeAt() };
    }
  };

  /** Keep a handle past the call that passed it: an RPC stub's `dup`, or the handle itself in-isolate. */
  function holdHandle(handle: BrokerPlatformHandle): BrokerPlatformHandle {
    const dup = (handle as { dup?: () => BrokerPlatformHandle }).dup;
    return typeof dup === 'function' ? dup.call(handle) : handle;
  }

  function releaseHandle(handle: BrokerPlatformHandle): void {
    // `Symbol.dispose` by lookup: the workspace's ES2023 lib does not declare it; workerd defines it.
    const key = (Symbol as unknown as { dispose?: symbol }).dispose;
    const dispose = key === undefined ? undefined : (handle as unknown as Record<symbol, unknown>)[key];
    if (typeof dispose === 'function') (dispose as () => void).call(handle);
  }

  /** A method a subclass of the broker class defines (a fixture's), never one of the broker's own. */
  function addedBelow(instance: object, name: string): boolean {
    if (name === '' || name === 'constructor' || BROKER_SUPERVISOR_OWNED.has(name)) return false;
    for (let p = Object.getPrototypeOf(instance) as object | null; p !== null && p !== DeliveryBrokerDO.prototype; p = Object.getPrototypeOf(p) as object | null) {
      if (Object.prototype.hasOwnProperty.call(p, name)) return typeof Object.getOwnPropertyDescriptor(p, name)?.value === 'function';
    }
    return false;
  }

  meterPlatformEntries(DeliveryBrokerDO, (self) => (self as { objectWork?: PlatformObjectWork }).objectWork);
  return DeliveryBrokerDO;
}
