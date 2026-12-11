/**
 * K-74 on the pure host: an in-process delivery broker over its own SQLite database, holding the
 * same contract the Durable Object broker holds (`defineDeliveryBrokerDO` in adapter-cloudflare).
 * One instance per (tenant, app): the harness keeps a map and hands `SqliteScopeHost` the resolver
 * (`deliveryBroker` option), since one pure host may serve several apps.
 *
 * It has no alarm. A delivery pass runs when `deliverDue()` is called: by the harness on its own
 * timer, or by a test. Without a receiver it only holds what it accepts, as the hosted broker does
 * until its receivers exist (A5). Retries, the pause per receiver, ordering per key and dead letter
 * (A4) are the kernel's `BrokerStore`, so they hold here exactly as on the Durable Object.
 *
 * #3474: given `telemetry`, it reports what the Durable Object broker reports, through the same
 * kernel `BrokerTelemetry`: a point per receipt and delivery attempt, its state when that moves.
 *
 * A5 (#3471): with `shadow`, it records every message owed under `SHADOW_RECEIVER` (ids and times,
 * never a body) and answers `deliveryComparison` against each scope's witness (`witness`); with
 * `live`, intents handed off live are also owed to that receiver. As on the Durable Object, which
 * receivers a message is owed is the mode its handoff named.
 *
 * A6 (#3472): with `lakeEvents`, an event handed off live with the lake on is also owed the lake
 * receiver (`LAKE_RECEIVER`), as on the Durable Object.
 *
 * #3474: it counts exactly what it receives and what becomes of each delivery, per UTC day, through
 * the same kernel `BrokerStore`; given a `lake`, `deliverDue()` ships those counts when a ship is due
 * (`shipCounts()` ships now), as the Durable Object's alarm does.
 *
 * Given a `relay` (#3469), it also hands events to other apps' brokers and takes theirs
 * (`acceptRelayed`), sends requests and pairs their replies: the kernel's `BrokerRelay`, in the same
 * database, registered as the subscription `RELAY_SUBSCRIPTION`. `deliverDue()` then runs the relay's
 * own pass after the delivery pass. Given `relay.edges` (K-74's receiver's half), each subscribing
 * app and type an edge names is its own subscription under the policy that app declares, and the
 * relay carries only the apps no edge covers (`relay-edges.ts`, with its stated limits).
 */
import Database from 'better-sqlite3';
import {
  BrokerRelay,
  BrokerStore,
  compareDeliveries,
  LAKE_RECEIVER,
  LIVE_RECEIVER,
  SHADOW_RECEIVER,
  ShadowRecorder,
  type DeliveryComparison,
  type HandOffOptions,
  type WitnessReader,
  BrokerTelemetry,
  type BrokerStateReport,
  type BrokerTelemetrySink,
  RELAY_SUBSCRIPTION,
  importSubscriptionsOf,
  type BrokerSubscriptionSpec,
  runDeliveryPass,
  type BrokerCountDay,
  type BrokerLakeSink,
  type BrokerErasure,
  type BrokerErasureTarget,
  type BrokerMessage,
  type BrokerRelayOptions,
  type BrokerTiming,
  type BrokerQueue,
  type DeadLetter,
  type DeliveryBroker,
  type DeliveryPass,
  type DeliveryPolicyInput,
  type DeliveryReceiver,
  type HandOffAnswer,
  type HandoffMarks,
  type RelayHop,
  type RelayReply,
  type RelayRequest,
  type WaitRecord,
  type RelaySubscription,
} from '@substrat-run/kernel';
import { relayEnvelope, type RelayAnswer, type RelayEnvelope } from '@substrat-run/contracts';
import { assertDistinctEdges, assertEdgesInMemory, relayEdgeReceiver, relayEdgeSubscription, routerWithout, type RelayEdge } from './relay-edges.js';

export interface InProcessDeliveryBrokerOptions {
  /** The database file; omitted, an in-memory database (lost with the process). */
  file?: string;
  /** Where due messages are delivered, as the subscription named `'default'`; omitted, the broker holds what it accepts. */
  receiver?: DeliveryReceiver;
  /** The `receiver`'s policy, over the platform's (`DEFAULT_DELIVERY_POLICY`). */
  policy?: DeliveryPolicyInput;
  /** Further receivers, each its own subscription: its own attempts, pause and lanes. */
  subscriptions?: readonly InProcessSubscription[];
  /** The platform's timing, over `BROKER_TIMING`. */
  timing?: Partial<BrokerTiming>;
  /** The jitter's draw, for a test that judges waits exactly. */
  random?: () => number;
  /** Epoch ms, for a test that judges retries on its own clock. */
  now?: () => number;
  /** #3474: where its points and state reports go, and the (tenant, app) it is the broker of. */
  telemetry?: { sink: BrokerTelemetrySink; tenantId: string; app: string; environment?: string };
  /**
   * Broker to broker and request-reply (#3469): the router and the scope ends this broker relays
   * through, and the relay subscription's policy. Omitted, it relays nothing and answers another
   * app's broker `no-broker`.
   *
   * `edges` (K-74): subscribing apps whose own receiver policy applies, each (app, type) its own
   * subscription (`relayEdgeSubscription`) under the `delivery` it declares, over the platform's.
   * Fixed for the broker's life, so only on an in-memory broker (no `file`); an app no edge names
   * goes by the relay, under `policy`.
   *
   * `imports` (K-74's receiver's half): the imports this app declares, each with its receiver policy.
   * An event another app's broker relays here is taken into this store under a subscription per (from
   * app, type) (`importSubscriptionsOf`), under that policy over `importPolicy` (the platform's when
   * omitted); one no import declares, under `importPolicy` alone.
   */
  relay?: Omit<BrokerRelayOptions, 'now' | 'store'> & {
    policy?: DeliveryPolicyInput;
    edges?: readonly RelayEdge[];
    importPolicy?: DeliveryPolicyInput;
  };
  /** A5: record every message owed under `SHADOW_RECEIVER`, and answer `deliveryComparison`. */
  shadow?: boolean;
  /** A5: the real receiver for intents handed off live (`LIVE_RECEIVER`). */
  live?: { receiver: DeliveryReceiver; policy?: DeliveryPolicyInput };
  /** A5: how the comparison reads a scope's witness (`SqliteScopeHost.deliveryWitness`). */
  witness?: WitnessReader;
  /**
   * A6 (#3472): the lake receiver (`LAKE_RECEIVER`), owed each event handed off live with the lake on,
   * and its policy. Omitted: no event is owed the lake here, and the lake stays the drain's.
   */
  lakeEvents?: { receiver: DeliveryReceiver; policy?: DeliveryPolicyInput };
  /** A5: the identity the comparison reports under. */
  ids?: { tenantId: string; app: string; environment?: string };
  /**
   * #3474: where its exact counts are shipped, and the app they are counted for. Omitted: kept, shipped
   * nowhere. #3639: `environment` for a named environment's broker; production's names none.
   */
  lake?: { sink: BrokerLakeSink; app: string; environment?: string };
}

/**
 * One receiver of an in-process broker, with the store's terms for it (`BrokerSubscriptionSpec`): a
 * relay edge's `eventTypes` and `tenantLanes`, an import subscription's `explicit` and `adopts`.
 */
export interface InProcessSubscription extends BrokerSubscriptionSpec {
  receiver: DeliveryReceiver;
}

export class InProcessDeliveryBroker implements DeliveryBroker {
  private readonly db: Database.Database;
  private readonly store: BrokerStore;
  private readonly receivers: Record<string, DeliveryReceiver>;
  private readonly now: () => number;
  private readonly telemetry: BrokerTelemetry | null;
  private readonly relay: BrokerRelay | null;
  private readonly windows: ShadowRecorder;
  private readonly recorder: ShadowRecorder | null;
  private readonly options: InProcessDeliveryBrokerOptions;
  private readonly lake: { sink: BrokerLakeSink; app: string; environment?: string } | null;
  /** The relay's edges and the router that answers who subscribes, unfiltered (`relay-edges.ts`). */
  private readonly edges: readonly RelayEdge[];
  private readonly edgeRouter: BrokerRelayOptions['router'] | null;

  constructor(options: InProcessDeliveryBrokerOptions = {}) {
    this.options = options;
    // Checked before the file is opened, so a refused broker creates nothing.
    assertEdgesInMemory(options.file, options.relay?.edges);
    this.db = new Database(options.file ?? ':memory:');
    this.now = options.now ?? Date.now;
    const sql = {
      run: (q: string, ...params: unknown[]) => void this.db.prepare(q).run(...params),
      all: <T>(q: string, ...params: unknown[]) => this.db.prepare(q).all(...params) as T[],
      transaction: <T>(fn: () => T): T => this.db.transaction(fn)(),
    };
    const { policy: relayPolicy, edges = [], importPolicy, ...relay } = options.relay ?? {};
    try {
      assertDistinctEdges(edges);
      const seams = relay as Omit<BrokerRelayOptions, 'store'>;
      this.relay = options.relay
        ? new BrokerRelay(sql, { ...seams, router: routerWithout(seams.router, edges), store: () => this.store, now: this.now })
        : null;
      const edgeSubscriptions: InProcessSubscription[] = this.relay
        ? edges.map((e) => ({
            name: relayEdgeSubscription(e),
            receiver: relayEdgeReceiver(e, seams, sql),
            // Owed only its own type's events: another message can hold none of its lanes.
            eventTypes: [e.type],
            // A key is ordered within its tenant, as on a hosted broker (one per tenant): one tenant's
            // head never holds another's.
            tenantLanes: true,
            ...(e.delivery ? { policy: e.delivery } : {}),
          }))
        : [];
      this.windows = new ShadowRecorder(sql);
      this.recorder = options.shadow ? this.windows : null;
      const subscriptions: InProcessSubscription[] = [
        ...(this.recorder ? [{ name: SHADOW_RECEIVER, receiver: this.recorder.receiver(this.now) }] : []),
        ...(options.live ? [{ name: LIVE_RECEIVER, receiver: options.live.receiver, ...(options.live.policy ? { policy: options.live.policy } : {}) }] : []),
        ...(options.lakeEvents
          ? [{ name: LAKE_RECEIVER, receiver: options.lakeEvents.receiver, ...(options.lakeEvents.policy ? { policy: options.lakeEvents.policy } : {}) }]
          : []),
        ...(options.receiver ? [{ name: 'default', receiver: options.receiver, ...(options.policy ? { policy: options.policy } : {}) }] : []),
        ...(options.subscriptions ?? []),
        ...(this.relay ? [{ name: RELAY_SUBSCRIPTION, receiver: this.relay.receiver(), ...(relayPolicy ? { policy: relayPolicy } : {}) }] : []),
        ...edgeSubscriptions,
        ...(this.relay
          ? importSubscriptionsOf(seams.imports ?? [], importPolicy).map((spec) => ({ ...spec, receiver: this.relay!.importReceiver() }))
          : []),
      ];
      this.receivers = Object.fromEntries(subscriptions.map((s) => [s.name, s.receiver]));
      this.store = new BrokerStore(sql, {
        subscriptions: subscriptions.map(({ receiver: _receiver, ...spec }) => spec),
        ...(options.timing ? { timing: options.timing } : {}),
        ...(options.random ? { random: options.random } : {}),
        now: this.now,
      });
    } catch (err) {
      // No broker is returned (two subscriptions share a name, a step failed), so nobody else can close it.
      this.db.close();
      throw err;
    }
    this.edges = this.relay ? edges : [];
    this.edgeRouter = this.relay ? (relay as Omit<BrokerRelayOptions, 'store'>).router : null;
    this.lake = options.lake ?? null;
    const t = options.telemetry;
    this.telemetry = t
      ? new BrokerTelemetry(this.store, t.sink, { tenantId: t.tenantId, app: t.app, ...(t.environment ? { environment: t.environment } : {}) })
      : null;
  }

  async handOff(messages: readonly BrokerMessage[], options: HandOffOptions = {}): Promise<HandOffAnswer> {
    const held = this.telemetry?.heldBefore(messages);
    const now = this.now();
    if (options.start) this.windows.start(options.start.tenantId, options.start.scopeId, options.start.after, now);
    const answer = this.store.accept(messages, now, options);
    if (held !== undefined) this.telemetry!.received(messages, held, now);
    return answer;
  }

  /** A5: the shadow comparison. Null when it records nothing or reads no witness. #3684: `scopeId` and `since` narrow it. */
  async deliveryComparison(
    opts: { cursor?: string; graceMs?: number; scopeId?: string; since?: string } = {},
  ): Promise<DeliveryComparison | null> {
    if (!this.recorder || !this.options.witness) return null;
    return compareDeliveries(this.recorder, this.options.witness, this.options.ids ?? { tenantId: '', app: '' }, {
      now: this.now(),
      ...(opts.cursor ? { cursor: opts.cursor } : {}),
      ...(opts.graceMs !== undefined ? { graceMs: opts.graceMs } : {}),
      ...(opts.scopeId !== undefined ? { scopeId: opts.scopeId } : {}),
      ...(opts.since !== undefined ? { since: opts.since } : {}),
    });
  }

  /** #3474: the broker's state now, as a staff read sees it. Null without telemetry. */
  state(): BrokerStateReport | null {
    return this.telemetry?.current(this.now()) ?? null;
  }

  async marks(tenantId: string, scopeId: string): Promise<HandoffMarks> {
    return this.store.marks(tenantId, scopeId);
  }

  /** #3484: a subject's erasure reaching what this broker holds, dead letters included (one transaction). */
  async eraseSubject(target: BrokerErasureTarget): Promise<BrokerErasure> {
    return this.store.eraseSubject(target);
  }

  /** The pass now running, if any: passes run one at a time, as the Durable Object's alarm runs them. */
  private running: Promise<DeliveryPass> | null = null;

  /**
   * One delivery pass. With no receiver there is nothing to deliver: the pass only prunes. A call
   * made while a pass runs waits for it and then runs its own, so no message is handed to the
   * receiver twice by two overlapping passes.
   */
  async deliverDue(): Promise<DeliveryPass> {
    const prior = this.running;
    const pass = (async () => {
      if (prior) await prior.catch(() => undefined);
      return this.pass();
    })();
    this.running = pass;
    try {
      return await pass;
    } finally {
      if (this.running === pass) this.running = null;
    }
  }

  private async pass(): Promise<DeliveryPass> {
    await this.judgeEdgeEligibility();
    const pass = await runDeliveryPass(this.store, this.receivers, this.now, undefined, this.telemetry?.passObserver());
    const relayed = this.relay ? await this.relay.pass() : null;
    this.recorder?.prune(this.now());
    this.telemetry?.settle(this.now());
    // #3474: the counts, when a lake is given and a ship is due. A sink that throws marks nothing.
    const ship = this.lake ? this.store.nextCountShipAt() : null;
    if (ship !== null && ship <= this.now()) await this.shipCounts().catch(() => 0);
    if (!relayed) return pass;
    // The store's wake read again: the relay's pass may have handed it new work (a local delivery
    // that hands off), which the delivery pass's own answer predates.
    const at = [this.store.nextWakeAt(), relayed.nextAt].filter((t): t is number => t !== null);
    return { ...pass, nextAt: at.length ? Math.min(...at) : null };
  }

  /**
   * K-74: before the prune, ask once per (edge, tenant) whether the edge's app subscribes in that
   * tenant, as its receiver would when the delivery reached it — because the prune comes first, and an
   * event of a tenant the app does not subscribe in could otherwise reach its time to live and stop its
   * lane as a dead letter. Not subscribing: what the edge is owed there settles (owed nothing). Read
   * failed: the (edge, tenant) group is held — nothing in it is sent, expires or wakes the broker —
   * and asked again at the group's one retry time, after the edge's own backoff. Subscribing: the hold,
   * if any, ends, and the prune and the receiver judge each delivery as before. A held group is not
   * asked again before its retry time, whatever else the pass carries.
   *
   * Eligibility only. Whether the producer scope exports the event (`exportOne`) is still the
   * receiver's, per message: an unexported one is settled when it reaches its lane's head.
   */
  private async judgeEdgeEligibility(): Promise<void> {
    if (!this.edgeRouter || this.edges.length === 0) return;
    const now = this.now();
    const answers = new Map<string, Promise<readonly RelaySubscription[]>>();
    for (const edge of this.edges) {
      const receiver = relayEdgeSubscription(edge);
      for (const tenantId of this.store.eligibilityTenants(receiver)) {
        const hold = this.store.eligibilityHold(receiver, tenantId);
        if (hold && hold.retryAt > now) continue;
        const asked = JSON.stringify([tenantId, edge.type]);
        if (!answers.has(asked)) answers.set(asked, this.edgeRouter.subscribers({ tenantId, type: edge.type }));
        let apps: readonly RelaySubscription[];
        try {
          apps = await answers.get(asked)!;
        } catch {
          this.store.holdEligibility(receiver, tenantId, now);
          continue;
        }
        this.store.releaseEligibility(receiver, tenantId);
        if (!apps.some((s) => s.app === edge.app)) this.store.settleIneligible(receiver, tenantId, now);
      }
    }
  }

  // -- broker to broker (#3469) ----------------------------------------------------------------

  private relayOrThrow(): BrokerRelay {
    if (!this.relay) throw new Error('this broker relays nothing: it was given no relay');
    return this.relay;
  }

  /** What another app's broker relayed here, as the router hands it. A broker with no relay has none. */
  async acceptRelayed(envelope: RelayEnvelope): Promise<RelayAnswer> {
    if (!this.relay) return { outcome: 'no-broker' };
    return this.relay.accept(relayEnvelope.parse(envelope));
  }

  /** Send a request and record who waits for its reply, until its deadline. */
  async request(req: RelayRequest): Promise<WaitRecord> {
    return this.relayOrThrow().request(req);
  }

  /** Answer a request this app received. */
  async reply(rep: RelayReply): Promise<void> {
    this.relayOrThrow().reply(rep);
  }

  async waitOf(requestId: string): Promise<WaitRecord | null> {
    return this.relayOrThrow().waitOf(requestId);
  }

  /** Where one event went: one row per subscribing app. */
  async relayHops(messageId: string): Promise<RelayHop[]> {
    return this.relayOrThrow().hops(messageId);
  }

  /** #3474: the exact counts on or after `since` (a UTC day). */
  counts(since?: string): BrokerCountDay[] {
    return this.store.counts(since);
  }

  /** #3474: ship one batch of the counts the lake does not have, now. 0 without a lake. */
  async shipCounts(): Promise<number> {
    return this.lake ? this.store.shipCounts(this.lake.sink, this.lake.app, this.now(), this.lake.environment) : 0;
  }

  /** How many messages it holds that some receiver is still owed. */
  pending(): number {
    return this.store.pending();
  }

  /** The dead letters, oldest first; `content` adds each message's body. */
  deadLetters(opts: { receiver?: string; limit?: number; content?: boolean } = {}): DeadLetter[] {
    return this.store.deadLetters(opts, this.now());
  }

  /** #3877: the queue: each receiver's share and pause, and the pending deliveries oldest first; `content` adds bodies. */
  deliveryQueue(opts: { receiver?: string; limit?: number; content?: boolean } = {}): BrokerQueue {
    return this.store.queue(opts, this.now());
  }

  /** #3877: end a receiver's pause now; its first send is still the one probe. True when there was one to end. */
  resumeReceiver(receiver: string): boolean {
    return this.store.resumeReceiver(receiver, this.now());
  }

  /** #3877: a waiting delivery due now (at `receiver`, or wherever it waits), its attempts kept, its lane not jumped. */
  sendNow(messageId: string, receiver?: string): number {
    return this.store.sendNow(messageId, receiver, this.now());
  }

  /** Resend a dead letter (at `receiver`, or wherever it is dead). Idempotent; returns the deliveries moved. */
  resend(messageId: string, receiver?: string): number {
    const moved = this.store.resend(messageId, receiver, this.now());
    if (moved) this.telemetry?.settle(this.now());
    return moved;
  }

  /** Discard a dead letter, so its lane moves on. Idempotent; returns the deliveries settled. */
  discard(messageId: string, receiver?: string): number {
    const settled = this.store.discard(messageId, receiver, this.now());
    if (settled) this.telemetry?.settle(this.now());
    return settled;
  }

  close(): void {
    this.db.close();
  }
}
