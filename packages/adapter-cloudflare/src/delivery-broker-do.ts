/**
 * K-74 on the Durable Object: the delivery broker, one object per (tenant, app), named
 * `brokerName(tenantId, app)` in the namespace the app's script binds as `SUBSTRAT_DELIVERY_BROKER`.
 * It sits in the app's own script, so a scope's handoff is a direct call.
 *
 * It keeps what it accepts in its own SQLite, through the kernel's `BrokerStore` — the same store
 * the pure host's `InProcessDeliveryBroker` uses — and acknowledges in the transaction that stores.
 * Acceptance is idempotent by message id: a handoff repeated after a lost acknowledgement stores
 * nothing twice.
 *
 * Delivery runs from the object's alarm, and only when a receiver is configured. A1 ships none
 * (A5 adds the shadow recorder), so in production the broker holds what it accepts, bounded by
 * `BROKER_HELD_RETENTION_MS`, with one alarm to prune it. An object holding nothing arms nothing
 * (D-79).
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
 * Given a `relay` (#3469), the broker also hands events to other apps' brokers through the router
 * and takes theirs (`acceptRelayed`, which vertical-host's `/internal/broker-relay` door calls), sends
 * requests and pairs their replies: the kernel's `BrokerRelay`, over the same SQLite, registered as
 * the subscription `RELAY_SUBSCRIPTION`. The alarm runs its pass after the delivery pass. No
 * deployment is given a relay yet: how a broker's call reaches the router under its own app's
 * identity is the hosted half still to build.
 */
import { DurableObject } from 'cloudflare:workers';
import {
  BrokerRelay,
  BrokerStore,
  BrokerTelemetry,
  type BrokerStateReport,
  RELAY_SUBSCRIPTION,
  runDeliveryPass,
  type BrokerErasure,
  type BrokerErasureTarget,
  type BrokerMessage,
  type BrokerRelayOptions,
  type BrokerTiming,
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
import { analyticsBrokerSink, brokerIdsOf, brokerTelemetryDataset } from './broker-telemetry.js';
import { relayEnvelope, type RelayAnswer, type RelayEnvelope } from '@substrat-run/contracts';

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
   */
  relay?: (env: Env) => Omit<BrokerRelayOptions, 'now'> & { policy?: DeliveryPolicyInput };
}

/** The broker as a scope reaches it over RPC. */
export interface DeliveryBrokerRpc {
  handOff(messages: BrokerMessage[]): Promise<HandOffAnswer>;
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
  /** #3474: the broker's state now, for staff. Null when telemetry is not bound. */
  state(): Promise<BrokerStateReport | null>;
  /** #3484: a subject's erasure, from the erasing scope's `redactSubject`. */
  eraseSubject(target: BrokerErasureTarget): Promise<BrokerErasure>;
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
  resend(messageId: string, receiver?: string): Promise<number>;
  discard(messageId: string, receiver?: string): Promise<number>;
}

export type DeliveryBrokerDOClass<Env> = new (
  ctx: DurableObjectState,
  env: Env,
) => DurableObject<Env> & DeliveryBrokerRpc & DeliveryBrokerDeadLetterRpc & DeliveryBrokerRelayRpc & { alarm(): Promise<void> };

export function defineDeliveryBrokerDO<Env = unknown>(options: DeliveryBrokerOptions<Env> = {}): DeliveryBrokerDOClass<Env> {
  const subscriptions: DeliveryBrokerSubscription<Env>[] = [
    ...(options.receiver ? [{ name: 'default', receiver: options.receiver, ...(options.policy ? { policy: options.policy } : {}) }] : []),
    ...(options.subscriptions ?? []),
  ];
  const now = options.now ?? Date.now;
  return class DeliveryBrokerDO extends DurableObject<Env> implements DeliveryBrokerRpc, DeliveryBrokerDeadLetterRpc, DeliveryBrokerRelayRpc {
    private readonly store: BrokerStore;
    private readonly receivers: Record<string, DeliveryReceiver>;
    private readonly telemetry: BrokerTelemetry | null;
    private readonly relay: BrokerRelay | null;

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      const sql = ctx.storage.sql;
      const brokerSql = {
        run: (q: string, ...params: unknown[]) => void sql.exec(q, ...params),
        all: <T>(q: string, ...params: unknown[]) => sql.exec(q, ...params).toArray() as T[],
        transaction: <T>(fn: () => T): T => ctx.storage.transactionSync(fn),
      };
      const relayed = options.relay ? options.relay(env) : null;
      const { policy: relayPolicy, ...relayOptions } = relayed ?? {};
      this.relay = relayed ? new BrokerRelay(brokerSql, { ...(relayOptions as BrokerRelayOptions), now }) : null;
      const all: { name: string; receiver: DeliveryReceiver; policy?: DeliveryPolicyInput }[] = [
        ...subscriptions.map((s) => ({ name: s.name, receiver: s.receiver(env), ...(s.policy ? { policy: s.policy } : {}) })),
        ...(this.relay ? [{ name: RELAY_SUBSCRIPTION, receiver: this.relay.receiver(), ...(relayPolicy ? { policy: relayPolicy } : {}) }] : []),
      ];
      this.receivers = Object.fromEntries(all.map((s) => [s.name, s.receiver]));
      this.store = new BrokerStore(
        brokerSql,
        {
          subscriptions: all.map((s) => ({ name: s.name, ...(s.policy ? { policy: s.policy } : {}) })),
          ...(options.timing ? { timing: options.timing } : {}),
          ...(options.random ? { random: options.random } : {}),
          now,
        },
      );
      // #3474: points and state reports, only when the script binds the dataset.
      const dataset = brokerTelemetryDataset(env);
      this.telemetry = dataset ? new BrokerTelemetry(this.store, analyticsBrokerSink(dataset), brokerIdsOf(ctx.id.name)) : null;
    }

    async handOff(messages: BrokerMessage[]): Promise<HandOffAnswer> {
      // Read before the accept, with no await between: nothing else runs on the object.
      const held = this.telemetry?.heldBefore(messages);
      const at = now();
      const answer = this.store.accept(messages, at);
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

    async alarm(): Promise<void> {
      await this.runPass();
    }

    /** One delivery pass and, with a relay, the relay's pass, then the alarm re-armed for what they left. */
    protected async runPass(): Promise<DeliveryPass> {
      const pass = await runDeliveryPass(this.store, this.receivers, now, undefined, this.telemetry?.passObserver());
      if (this.relay) await this.relay.pass();
      this.telemetry?.settle(now());
      await this.armFor();
      return pass;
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
     * the broker holds nothing.
     */
    private async armFor(): Promise<void> {
      const times = [this.store.nextWakeAt(), this.relay?.nextWakeAt() ?? null].filter((t): t is number => t !== null);
      const at = times.length ? Math.min(...times) : null;
      if (at === null) return;
      const current = await this.ctx.storage.getAlarm();
      if (current === null || current > at) await this.ctx.storage.setAlarm(at);
    }
  };
}
