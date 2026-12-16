/**
 * Contract suite for broker to broker and request-reply (K-74, rfc/broker-and-tenant-isolation.md
 * §4.3–§4.4, #3469): an event one app's broker relays reaches the subscribing app's scope once, with
 * a repeat at every hop; a receiving app with no broker yet is a settled hop, not a retry; a reply
 * is paired with its request once, and a reply at or after its deadline is refused and logged.
 *
 * Driven against each adapter's broker (`InProcessDeliveryBroker`, the Durable Object broker),
 * because the Durable Object takes a relayed message over an RPC hop and runs its pass from its
 * alarm, and the pure host does neither. The router between them is `createRelayTestNetwork`'s, the
 * same for both: it names the caller from the broker it is attached to and never from the message,
 * holds the message's scope to an instance of that app, and repeats or loses a hop on request. The
 * producer's export read, the receiving scope's door and the resume target are its recording seams.
 *
 * #3492 runs it once more over real scopes on both adapters: each app's broker is handed its host's
 * own ends (`relayScopeEnds`), which the network's seams record and fault in front of, and the
 * scope cases hold the pushed import door to the pull path it stands beside.
 *
 * K-74's receiver's half: the receiving app declares a policy for its import (`RELAY_IMPORT_DELIVERY`,
 * handed to its broker through `seamsFor`), and its own broker applies it: the attempts it declares
 * and one lane per ordering key, with its dead letter in the receiving broker. A fixture shortens the
 * platform's waits under it with the broker's `importPolicy`, as it does the relay's.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { relayEnvelope, scopeId, tenantId, type RelayAnswer, type RelayEnvelope } from '@substrat-run/contracts';
import {
  importSubscription,
  relayedMessageId,
  ulid,
  type BrokerMessage,
  type DeadLetter,
  type BrokerRelayOptions,
  type ExportOutcome,
  type HandOffAnswer,
  type HandOffOptions,
  type RelayHop,
  type RelayReply,
  type RelayRequest,
  type ResumeResult,
  type WaitRecord,
} from '@substrat-run/kernel';
import { RELAY_RESUME_OPERATION, RELAY_SENDER_MODULE, type RelayScopes } from './broker-relay-scopes.js';

/** The seams `relayScopeEnds` makes over an app's host (#3492). */
export type RelayEnds = Pick<BrokerRelayOptions, 'exports' | 'local' | 'resume'>;

/** The sending app, and the receiving app: both run a broker with a relay. */
export const RELAY_SENDER = 'relay-sender';
export const RELAY_RECEIVER = 'relay-receiver';
/** Installed in the tenant, subscribing, and running no broker yet: the mixed fleet. */
export const RELAY_UNBROKERED = 'relay-unbrokered';

/** The type the receiver and the unbrokered app subscribe to. */
export const RELAY_EVENT = 'relay.happened';

/**
 * K-74: the receiver policy the receiving app declares for its import of `RELAY_EVENT`: two attempts,
 * in order per key. Its backoff is left to the platform's, which a fixture shortens.
 */
export const RELAY_IMPORT_DELIVERY = { attempts: 2, ordered: true } as const;

export interface RelayTestNetwork {
  readonly tenantId: string;
  /** Each app's one primary instance, as the router resolves it. */
  readonly scopes: Readonly<Record<string, string>>;
  /** The relay's clock, epoch ms. */
  now: number;
  /** Plug an app's broker into the router; `null` installs the app with no broker. */
  attach(app: string, accept: ((envelope: RelayEnvelope) => Promise<RelayAnswer>) | null): void;
  /**
   * Give an app's seams its real scope ends (#3492). The faults, overrides and records stay in
   * front of them; without, the seams are the network's own fakes.
   */
  useEnds(app: string, ends: RelayEnds): void;
  /**
   * The seams an app's broker relays through, and the imports it declares (the receiver's, with
   * `RELAY_IMPORT_DELIVERY`). The adapter adds `retryMs`, its store and the transaction.
   */
  seamsFor(app: string): Omit<BrokerRelayOptions, 'transaction' | 'retryMs' | 'store'> & { now: () => number };
  faults: {
    /** The next `n` forwards reach the receiver and lose its answer, so the sender retries. */
    loseForwardAck: number;
    /** The next `n` forwards are delivered twice. */
    duplicateForward: number;
    /** The receiving scope's door fails the next `n` deliveries. */
    failLocal: number;
    /** The resume target fails the next `n` times. */
    failResume: number;
    /** The resume target runs the next `n` times and its answer is lost, so the relay hands it over again. */
    loseResumeAck: number;
    /** The producer's export read answers `paused` the next `n` times. */
    pauseExports: number;
  };
  /** What the producer's export read answers for an event id, instead of releasing it. */
  readonly exportOverrides: Map<string, ExportOutcome>;
  /** Every envelope the router carried, repeats included. */
  readonly forwards: RelayEnvelope[];
  /** Every delivery the receiving scope's door took. */
  readonly delivered: { app: string; envelope: RelayEnvelope }[];
  /** Every outcome a resume target was handed. */
  readonly resumed: { app: string; requestId: string; scopeId: string; target: unknown; result: ResumeResult }[];
  readonly logged: Record<string, unknown>[];
  /** Clear the records and the faults, between cases. */
  reset(): void;
}

/** One router and its three apps. One per fixture; the Durable Object fixture keeps it on the isolate. */
export function createRelayTestNetwork(): RelayTestNetwork {
  const accepts = new Map<string, ((envelope: RelayEnvelope) => Promise<RelayAnswer>) | null>();
  const ends = new Map<string, RelayEnds>();
  const subscriptions: Record<string, string[]> = { [RELAY_EVENT]: [RELAY_RECEIVER, RELAY_UNBROKERED] };
  const net: RelayTestNetwork = {
    tenantId: tenantId.parse(ulid()),
    scopes: {
      [RELAY_SENDER]: scopeId.parse(ulid()),
      [RELAY_RECEIVER]: scopeId.parse(ulid()),
      [RELAY_UNBROKERED]: scopeId.parse(ulid()),
    },
    now: Date.parse('2026-11-28T10:00:00Z'),
    attach: (app, accept) => void accepts.set(app, accept),
    useEnds: (app, e) => void ends.set(app, e),
    faults: { loseForwardAck: 0, duplicateForward: 0, failLocal: 0, failResume: 0, loseResumeAck: 0, pauseExports: 0 },
    exportOverrides: new Map(),
    forwards: [],
    delivered: [],
    resumed: [],
    logged: [],
    reset() {
      net.forwards.length = 0;
      net.delivered.length = 0;
      net.resumed.length = 0;
      net.logged.length = 0;
      net.exportOverrides.clear();
      Object.assign(net.faults, { loseForwardAck: 0, duplicateForward: 0, failLocal: 0, failResume: 0, loseResumeAck: 0, pauseExports: 0 });
    },
    seamsFor: (app) => ({
      now: () => net.now,
      imports: app === RELAY_RECEIVER ? [{ from: RELAY_SENDER, type: RELAY_EVENT, delivery: { ...RELAY_IMPORT_DELIVERY } }] : [],
      log: (line) => void net.logged.push({ app, ...line }),
      router: {
        // The caller is the broker this router was attached to: neither method takes it.
        subscribers: async ({ type }) => (subscriptions[type] ?? []).filter((a) => a !== app).map((a) => ({ app: a, types: [type] })),
        forward: async (tenant, handoff) => {
          if (tenant !== net.tenantId) throw new Error('another tenant');
          // Gate 3 of the peer resolver: the message's scope is an instance of the calling app.
          if (handoff.message.scopeId !== net.scopes[app]) {
            return { outcome: 'refused', reason: 'forbidden', message: `scope is not an instance of '${app}'` };
          }
          const accept = accepts.get(handoff.to);
          if (accept === undefined) return { outcome: 'refused', reason: 'forbidden', message: `'${handoff.to}' is not installed` };
          if (accept === null) return { outcome: 'no-broker' };
          // K-66's lines, written by the router from what it verified.
          const envelope = relayEnvelope.parse({
            tenantId: tenant,
            caller: { app, scopeId: handoff.message.scopeId, actor: 'app' },
            target: { app: handoff.to, scopeId: net.scopes[handoff.to] },
            message: handoff.message,
          });
          net.forwards.push(envelope);
          let answer = await accept(envelope);
          if (net.faults.duplicateForward > 0) {
            net.faults.duplicateForward--;
            net.forwards.push(envelope);
            answer = await accept(envelope);
          }
          if (net.faults.loseForwardAck > 0) {
            net.faults.loseForwardAck--;
            throw new Error('the answer was lost on the way back');
          }
          return answer;
        },
      },
      exports: {
        exportOne: async (input) => {
          const { message } = input;
          if (net.faults.pauseExports > 0) {
            net.faults.pauseExports--;
            return { outcome: 'paused', missing: ['relay:read'] };
          }
          const override = net.exportOverrides.get(message.id);
          if (override) return override;
          const real = ends.get(app);
          if (real) return real.exports.exportOne(input);
          return {
            outcome: 'released',
            event: {
              id: message.id,
              type: message.type,
              schemaVersion: 1,
              occurredAt: message.committedAt,
              entity: { entityType: 'thing', entityId: message.id },
              payload: { released: true },
              hops: 1,
            },
          } as ExportOutcome;
        },
      },
      local: {
        deliver: async (envelope) => {
          if (net.faults.failLocal > 0) {
            net.faults.failLocal--;
            throw new Error('scope unavailable');
          }
          await ends.get(app)?.local.deliver(envelope);
          net.delivered.push({ app, envelope });
        },
      },
      resume: {
        resume: async (input) => {
          const { requestId, scopeId: s, target, result } = input;
          if (net.faults.failResume > 0) {
            net.faults.failResume--;
            throw new Error('resume target unavailable');
          }
          await ends.get(app)?.resume.resume(input);
          if (net.faults.loseResumeAck > 0) {
            net.faults.loseResumeAck--;
            throw new Error('the resume target ran, and its answer was lost');
          }
          net.resumed.push({ app, requestId, scopeId: s, target, result });
        },
      },
    }),
  };
  return net;
}

/** One app's broker, as the suite drives it. */
export interface RelayBrokerHandle {
  /** Options as a scope's handoff carries them; omitted, every receiver (a harness's handoff). */
  handOff(messages: BrokerMessage[], options?: HandOffOptions): Promise<HandOffAnswer>;
  request(req: RelayRequest): Promise<WaitRecord>;
  reply(rep: RelayReply): Promise<void>;
  waitOf(requestId: string): Promise<WaitRecord | null>;
  relayHops(messageId: string): Promise<RelayHop[]>;
  /** The broker's dead letters (K-74: a relayed event's, in the receiving broker). */
  deadLetters(): Promise<DeadLetter[]>;
  /** One delivery pass and one relay pass, with every retry due at once. */
  pass(): Promise<void>;
}

export interface BrokerRelayFixture {
  /** The router the brokers are attached to, `RELAY_UNBROKERED` attached with none. */
  network: RelayTestNetwork;
  broker(app: typeof RELAY_SENDER | typeof RELAY_RECEIVER): RelayBrokerHandle;
  /**
   * #3492: the two apps' real scopes (`setUpRelayScopes`), each broker relaying through its host's
   * own ends. Present, every event is a real commit, and the scope cases run.
   */
  scopes?: RelayScopes;
  cleanup(): Promise<void>;
}

export function brokerRelayContractSuite(
  adapterName: string,
  makeFixture: () => Promise<BrokerRelayFixture>,
  /** #3492: the fixture has real scopes, so the cases about the scope ends run too. */
  options: { scopes?: boolean } = {},
): void {
  const over = options.scopes ? ' over real scopes (#3492)' : '';
  describe(`broker to broker and request-reply (K-74, #3469)${over}: ${adapterName}`, () => {
    let fixture: BrokerRelayFixture;
    let net: RelayTestNetwork;
    let sender: RelayBrokerHandle;
    let receiver: RelayBrokerHandle;

    beforeAll(async () => {
      fixture = await makeFixture();
      net = fixture.network;
      sender = fixture.broker(RELAY_SENDER);
      receiver = fixture.broker(RELAY_RECEIVER);
    });
    beforeEach(() => net.reset());
    afterAll(async () => {
      await fixture.cleanup();
    });

    /** An event the sender's scope emitted, as its handoff carries it: a real commit when the fixture has scopes. */
    const emitted = async (): Promise<BrokerMessage> => {
      if (fixture.scopes) return fixture.scopes.emit();
      const id = ulid();
      return {
        id,
        kind: 'event',
        tenantId: net.tenantId,
        scopeId: net.scopes[RELAY_SENDER]!,
        type: RELAY_EVENT,
        body: JSON.stringify({ id, type: RELAY_EVENT, schema_version: 1, entity_type: 'thing', entity_id: id, pii_class: 'none' }),
        committedAt: new Date(net.now).toISOString(),
      };
    };
    const deliveredOf = (id: string) => net.delivered.filter((d) => d.envelope.message.id === id);
    const forwardsTo = (app: string, id: string) => net.forwards.filter((f) => f.target.app === app && f.message.id === id);
    const passes = async (b: RelayBrokerHandle, n: number) => {
      for (let i = 0; i < n; i++) await b.pass();
    };
    const asked = (to = RELAY_RECEIVER, waitMs = 60_000): RelayRequest => ({
      id: ulid(),
      tenantId: net.tenantId,
      scopeId: net.scopes[RELAY_SENDER]!,
      to,
      type: 'relay.quote',
      body: { amount: '10.00' },
      deadline: net.now + waitMs,
      resume: { module: RELAY_SENDER_MODULE, operation: RELAY_RESUME_OPERATION, attemptId: ulid() },
    });
    /** The receiving app's answer to a request its scope was handed. */
    const answer = (requestId: string, to = RELAY_SENDER): RelayReply => ({
      id: ulid(),
      tenantId: net.tenantId,
      scopeId: net.scopes[RELAY_RECEIVER]!,
      to,
      requestId,
      type: 'relay.quoted',
      body: { accepted: true },
    });
    /** Carry a request to the receiver's scope. */
    const carried = async (req: RelayRequest) => {
      await sender.request(req);
      await sender.pass();
      await receiver.pass();
      expect(deliveredOf(req.id).map((d) => d.envelope.message.kind)).toEqual(['request']);
    };

    it("reaches the subscribing app's scope once, with a repeat at every hop", async () => {
      const m = await emitted();
      // Hop 1, scope to broker: the same handoff twice.
      expect((await sender.handOff([m])).acked).toEqual([m.id]);
      expect((await sender.handOff([m])).acked).toEqual([m.id]);
      // Hop 3, router to broker: delivered twice. Hop 2, broker to router: the answer is lost, so
      // the sender carries it again. Hop 4, broker to scope: the scope's door fails once.
      net.faults.duplicateForward = 1;
      net.faults.loseForwardAck = 1;
      net.faults.failLocal = 1;
      await passes(sender, 3);
      await passes(receiver, 3);

      expect(forwardsTo(RELAY_RECEIVER, m.id).length).toBeGreaterThanOrEqual(3);
      const got = deliveredOf(m.id);
      expect(got).toHaveLength(1);
      expect(got[0]!.app).toBe(RELAY_RECEIVER);
      expect(got[0]!.envelope).toMatchObject({
        tenantId: net.tenantId,
        caller: { app: RELAY_SENDER, scopeId: net.scopes[RELAY_SENDER], actor: 'app' },
        target: { app: RELAY_RECEIVER, scopeId: net.scopes[RELAY_RECEIVER] },
        message: { id: m.id, kind: 'event', type: RELAY_EVENT, body: { event: { id: m.id, payload: { released: true } } } },
      });
      expect((await sender.relayHops(m.id)).find((h) => h.app === RELAY_RECEIVER)?.state).toBe('accepted');
    });

    it('relays an event handed off live with the relay on, and none handed off without it or in shadow by a scope from before', async () => {
      const [owed, liveOnly, shadow] = [await emitted(), await emitted(), await emitted()];
      await sender.handOff([owed], { mode: 'live', relay: true });
      await sender.handOff([liveOnly], { mode: 'live', lake: true });
      await sender.handOff([shadow], { mode: 'shadow', relay: true } as unknown as HandOffOptions);
      await passes(sender, 2);
      await passes(receiver, 2);
      expect(deliveredOf(owed.id)).toHaveLength(1);
      // Owed the lake alone, or nothing: the relay never sees them, so no hop is resolved.
      for (const m of [liveOnly, shadow]) {
        expect(await sender.relayHops(m.id)).toEqual([]);
        expect(deliveredOf(m.id)).toHaveLength(0);
      }
    });

    it('settles a hop to an app that runs no broker yet, and still delivers to the one that does', async () => {
      const m = await emitted();
      await sender.handOff([m]);
      await passes(sender, 3);
      await passes(receiver, 2);
      expect(await sender.relayHops(m.id)).toEqual([
        { app: RELAY_RECEIVER, state: 'accepted', attempts: 0, lastError: null },
        { app: RELAY_UNBROKERED, state: 'no-broker', attempts: 0, lastError: null },
      ]);
      // Not retried: the existing path still carries it to that app, and nothing here waits on it.
      expect(forwardsTo(RELAY_UNBROKERED, m.id)).toHaveLength(0);
      expect(deliveredOf(m.id)).toHaveLength(1);
    });

    it("relays only what the producer's export read releases, and a withheld row without its payload", async () => {
      const hidden = await emitted();
      net.exportOverrides.set(hidden.id, { outcome: 'unexported' });
      const withheld = await emitted();
      net.exportOverrides.set(withheld.id, {
        outcome: 'withheld',
        withheld: {
          id: withheld.id as never,
          type: RELAY_EVENT,
          schemaVersion: 1,
          occurredAt: withheld.committedAt,
          entity: { entityType: 'thing', entityId: withheld.id },
          reason: 'pii',
        },
      });
      const paused = await emitted();
      await sender.handOff([hidden, withheld]);
      await passes(sender, 2);
      await passes(receiver, 2);
      expect(forwardsTo(RELAY_RECEIVER, hidden.id)).toHaveLength(0);
      expect((await sender.relayHops(hidden.id)).map((h) => h.state)).toEqual(['unexported', 'unexported']);
      const crossed = deliveredOf(withheld.id)[0]!.envelope.message.body as Record<string, unknown>;
      expect(Object.keys(crossed)).toEqual(['withheld']);
      expect(JSON.stringify(crossed)).not.toContain('payload');

      // A consumer that lacks the read key is paused, never dropped: it crosses once it holds it.
      net.faults.pauseExports = 2;
      await sender.handOff([paused]);
      await sender.pass();
      expect(forwardsTo(RELAY_RECEIVER, paused.id)).toHaveLength(0);
      await passes(sender, 2);
      await passes(receiver, 2);
      expect(deliveredOf(paused.id)).toHaveLength(1);
    });

    it('pairs a reply with its request once, and hands the resume target one answer', async () => {
      const req = asked();
      expect(await sender.request(req)).toMatchObject({ requestId: req.id, state: 'waiting', toApp: RELAY_RECEIVER });
      // A repeated request stores nothing twice.
      await sender.request(req);
      await sender.pass();
      await receiver.pass();
      expect(deliveredOf(req.id)).toHaveLength(1);
      expect(deliveredOf(req.id)[0]!.envelope.message).toMatchObject({ kind: 'request', deadline: req.deadline });

      const rep = answer(req.id);
      net.faults.duplicateForward = 1;
      net.faults.failResume = 1;
      await receiver.reply(rep);
      await receiver.reply(rep);
      await passes(receiver, 2);
      await passes(sender, 3);

      expect(await sender.waitOf(req.id)).toMatchObject({ state: 'answered', replyId: rep.id });
      expect(net.resumed).toHaveLength(1);
      expect(net.resumed[0]).toMatchObject({
        app: RELAY_SENDER,
        requestId: req.id,
        scopeId: req.scopeId,
        target: req.resume,
        result: { outcome: 'answered', reply: { id: rep.id, type: 'relay.quoted', body: { accepted: true }, from: { app: RELAY_RECEIVER } } },
      });
    });

    it('refuses and logs a reply after its deadline, and never applies it', async () => {
      const req = asked(RELAY_RECEIVER, 1_000);
      await carried(req);
      net.now = req.deadline + 1;
      await sender.pass();
      expect(await sender.waitOf(req.id)).toMatchObject({ state: 'expired', reason: 'deadline' });

      await receiver.reply(answer(req.id));
      await passes(receiver, 2);
      await passes(sender, 2);
      expect(net.resumed.map((r) => r.result)).toEqual([{ outcome: 'expired', reason: 'deadline' }]);
      expect(net.logged).toContainEqual(expect.objectContaining({ app: RELAY_SENDER, event: 'reply-refused', reason: 'late', requestId: req.id }));
    });

    it('decides a reply racing the deadline by the clock: at the deadline it is late, before it it wins', async () => {
      // At the deadline, before any expiry pass has run: late, and the wait expires there and then.
      const lateReq = asked(RELAY_RECEIVER, 1_000);
      await carried(lateReq);
      await receiver.reply(answer(lateReq.id));
      net.now = lateReq.deadline;
      await receiver.pass();
      await passes(sender, 2);
      expect(await sender.waitOf(lateReq.id)).toMatchObject({ state: 'expired', reason: 'deadline' });
      expect(net.resumed.filter((r) => r.requestId === lateReq.id).map((r) => r.result.outcome)).toEqual(['expired']);

      // A millisecond before it, and the expiry pass right after: the reply holds, and expiry finds nothing.
      const onTime = asked(RELAY_RECEIVER, 1_000);
      await carried(onTime);
      await receiver.reply(answer(onTime.id));
      net.now = onTime.deadline - 1;
      await receiver.pass();
      net.now = onTime.deadline + 1;
      await passes(sender, 2);
      expect(await sender.waitOf(onTime.id)).toMatchObject({ state: 'answered' });
      expect(net.resumed.filter((r) => r.requestId === onTime.id).map((r) => r.result.outcome)).toEqual(['answered']);
    });

    it('refuses a reply from an app the request did not go to, and one to no request', async () => {
      const req = asked();
      await carried(req);
      // The sender answering its own request: the router names it as the caller, which is not the app asked.
      await sender.reply({ ...answer(req.id), scopeId: net.scopes[RELAY_SENDER]!, to: RELAY_SENDER });
      await receiver.reply(answer(ulid()));
      await passes(sender, 2);
      await passes(receiver, 2);
      await sender.pass();
      expect(await sender.waitOf(req.id)).toMatchObject({ state: 'waiting' });
      expect(net.resumed).toHaveLength(0);
      expect(net.logged.map((l) => l.reason).sort()).toEqual(['unknown-request', 'wrong-app']);
    });

    it('abandons a request to an app with no broker at once, rather than at its deadline', async () => {
      const req = asked(RELAY_UNBROKERED);
      await sender.request(req);
      await passes(sender, 2);
      expect(await sender.waitOf(req.id)).toMatchObject({ state: 'expired', reason: 'no-broker' });
      expect(net.resumed.map((r) => r.result)).toEqual([{ outcome: 'expired', reason: 'no-broker' }]);
    });

    it('gives up in the receiving broker at the attempts its import declares, under that import’s own subscription', async () => {
      const m = await emitted();
      // The receiving scope's door fails both declared attempts: the hop itself landed.
      net.faults.failLocal = 2;
      await sender.handOff([m]);
      await passes(sender, 2);
      await passes(receiver, 3);
      expect((await sender.relayHops(m.id)).find((h) => h.app === RELAY_RECEIVER)?.state).toBe('accepted');
      expect(deliveredOf(m.id)).toHaveLength(0);
      expect(
        (await receiver.deadLetters()).filter((d) => d.messageId === relayedMessageId(RELAY_SENDER, m.id)).map((d) => [d.receiver, d.attempts]),
      ).toEqual([[importSubscription(RELAY_SENDER, RELAY_EVENT), RELAY_IMPORT_DELIVERY.attempts]]);
    });

    it('keeps one lane per ordering key at the receiving import: a failed head holds the next of its key back', async () => {
      const key = `order-${ulid()}`;
      const [first, second] = [{ ...(await emitted()), key }, { ...(await emitted()), key }].sort((a, b) => (a.id < b.id ? -1 : 1));
      await sender.handOff([first!, second!]);
      await passes(sender, 2);
      // The head fails once: the second waits behind it, though it is due, rather than overtaking it.
      net.faults.failLocal = 1;
      await receiver.pass();
      expect(deliveredOf(second!.id)).toHaveLength(0);
      await passes(receiver, 2);
      expect(net.delivered.filter((d) => d.envelope.message.id === first!.id || d.envelope.message.id === second!.id).map((d) => d.envelope.message.id)).toEqual([
        first!.id,
        second!.id,
      ]);
    });

    if (!options.scopes) return;
    const scopes = (): RelayScopes => {
      if (!fixture.scopes) throw new Error('brokerRelayContractSuite: `scopes: true` needs a fixture with `scopes`');
      return fixture.scopes;
    };
    const pushed = async (m: BrokerMessage) => {
      await sender.handOff([m]);
      await passes(sender, 2);
      await passes(receiver, 2);
    };

    it('applies a pushed event once, leaves the watermark, and the pull path neither skips the earlier event nor repeats it', async () => {
      const s = scopes();
      // Earlier cases committed events of their own: the edge is caught up first.
      await s.pull();
      const before = await s.cursor();
      const earlier = await s.emit();
      const later = await s.emit();
      // Earlier cases pushed into the same scope too: these two are the subject.
      const applied = async () => (await s.applied()).filter((id) => id === earlier.id || id === later.id).sort();
      // Pushed ahead of the earlier one: applied, and the watermark is where it was.
      await pushed(later);
      expect(await applied()).toEqual([later.id]);
      expect(await s.cursor()).toBe(before);
      // The pull path then delivers the earlier one, finds the pushed one journaled, and moves on.
      expect(await s.pull()).toMatchObject({ delivered: 1, duplicates: 1, stale: false, cursor: later.id });
      // Pushed after it was pulled: the door's journal drops it.
      await pushed(earlier);
      expect(deliveredOf(earlier.id)).toHaveLength(1);
      expect(await applied()).toEqual([earlier.id, later.id].sort());
      expect(await s.cursor()).toBe(later.id);
    });

    it("runs the resume target's record operation once, as the system, in the waiting scope", async () => {
      const s = scopes();
      const req = asked();
      await carried(req);
      await receiver.reply(answer(req.id));
      // The operation runs and its answer is lost: the hand-over repeats under the same key.
      net.faults.loseResumeAck = 1;
      await passes(receiver, 2);
      await passes(sender, 3);
      expect(net.resumed.map((r) => r.requestId)).toEqual([req.id]);
      expect((await s.recorded()).filter((r) => r.requestId === req.id)).toEqual([
        { requestId: req.id, attemptId: req.resume.attemptId, outcome: 'answered' },
      ]);
    });
  });
}
