/**
 * Contract suite for K-74's delivery policy (A4, #3470; rfc/broker-and-tenant-isolation.md §4.5–§4.6):
 * retries as policy, the pause per receiver, dead letter, and ordering per (receiver, key).
 *
 * Driven against the broker itself rather than through a scope: the ordering key is the sender's,
 * and no scope sets one yet. Both adapters build their broker from the subscriptions and timing
 * exported here, on a clock the fixture moves, so a pause or an expiry is judged without a real wait.
 * Each case has a broker of its own (one tenant each), so no case reads another's deliveries.
 *
 * `ordered` allows three attempts and waits 1 s then 2 s. `plain` allows four attempts and waits
 * 400 ms, 800 ms and 1.6 s. Neither uses jitter. A receiver pauses after four failures in a row.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  DeliveryFailure,
  ulid,
  type BrokerMessage,
  type BrokerQueue,
  type BrokerSubscriptionSpec,
  type BrokerTiming,
  type DeadLetter,
  type DeliveryPass,
  type HandOffAnswer,
} from '@substrat-run/kernel';

const POLICY = { attempts: 3, backoff: { initialMs: 1_000, multiplier: 2, maxMs: 4_000 }, jitter: 0 } as const;

/** The receivers every fixture's broker has, with their policies. */
export const POLICY_SUITE_SUBSCRIPTIONS: readonly BrokerSubscriptionSpec[] = [
  { name: 'ordered', policy: { ...POLICY, ordered: true } },
  { name: 'plain', policy: { ...POLICY, attempts: 4, backoff: { ...POLICY.backoff, initialMs: 400 } } },
];

/** The platform's timing in every fixture's broker: production's ratios, small numbers. */
export const POLICY_SUITE_TIMING: Partial<BrokerTiming> = {
  pauseAfterFailures: 4,
  pauseMs: 10_000,
  maxPauseMs: 40_000,
  slowDownMs: 2_000,
  minSlowDownMs: 500,
  maxSlowDownMs: 60_000,
  deadLetterRetentionMs: 1_000_000,
  deliveredRetentionMs: 100_000,
  heldRetentionMs: 500_000,
};

/** What every receiver of a fixture's broker calls: resolve to deliver, throw to fail. */
export type PolicySuiteDeliver = (receiver: string, message: BrokerMessage) => Promise<void>;

/** One broker, as the suite drives it. */
export interface PolicyBroker {
  handOff(messages: BrokerMessage[]): Promise<HandOffAnswer>;
  /** One delivery pass at the fixture's clock. */
  deliverDue(): Promise<DeliveryPass>;
  deadLetters(opts?: { receiver?: string; content?: boolean }): Promise<DeadLetter[]>;
  /** #3877: the queue still owed, read at the fixture's clock. */
  deliveryQueue(opts?: { receiver?: string; limit?: number; content?: boolean }): Promise<BrokerQueue>;
  resumeReceiver(receiver: string): Promise<boolean>;
  sendNow(messageId: string, receiver?: string): Promise<number>;
  resend(messageId: string, receiver?: string): Promise<number>;
  discard(messageId: string, receiver?: string): Promise<number>;
}

export interface DeliveryPolicyFixture {
  /** A fresh broker with `POLICY_SUITE_SUBSCRIPTIONS` and `POLICY_SUITE_TIMING`, on the fixture's clock. */
  broker(tenantId: string): Promise<PolicyBroker>;
  /** Epoch ms on the clock every broker of the fixture reads. */
  now(): number;
  advance(ms: number): void;
  cleanup(): Promise<void>;
}

export function deliveryPolicyContractSuite(
  adapterName: string,
  makeFixture: (deliver: PolicySuiteDeliver) => Promise<DeliveryPolicyFixture>,
): void {
  describe(`delivery broker policy (K-74, A4): ${adapterName}`, () => {
    let fixture: DeliveryPolicyFixture;
    /** Per tenant (one per case): how each receiver answers, and every attempt it was given. */
    const answer = new Map<string, (receiver: string, m: BrokerMessage) => void>();
    const tries: { tenant: string; receiver: string; id: string; ok: boolean }[] = [];

    beforeAll(async () => {
      fixture = await makeFixture(async (receiver, m) => {
        try {
          answer.get(m.tenantId)?.(receiver, m);
        } catch (err) {
          tries.push({ tenant: m.tenantId, receiver, id: m.id, ok: false });
          throw err;
        }
        tries.push({ tenant: m.tenantId, receiver, id: m.id, ok: true });
      });
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    /** A fresh broker, and readers over its own tenant's attempts. */
    const fresh = async () => {
      const tenant = ulid();
      const broker = await fixture.broker(tenant);
      const mine = (receiver: string) => tries.filter((t) => t.tenant === tenant && t.receiver === receiver);
      return {
        tenant,
        broker,
        message: (key?: string): BrokerMessage => ({
          id: ulid(),
          kind: 'event',
          tenantId: tenant,
          scopeId: 'policy-scope',
          type: 'policy.happened',
          body: JSON.stringify({ about: key ?? null }),
          committedAt: new Date(fixture.now()).toISOString(),
          ...(key === undefined ? {} : { key }),
        }),
        answers: (fn: (receiver: string, m: BrokerMessage) => void) => void answer.set(tenant, fn),
        delivered: (receiver: string) => mine(receiver).filter((t) => t.ok).map((t) => t.id),
        attempts: (receiver: string, id?: string) => mine(receiver).filter((t) => id === undefined || t.id === id).length,
      };
    };

    it('applies each receiver’s own attempt budget, backoff and ordering to the same messages', async () => {
      const { broker, message, answers, attempts, delivered } = await fresh();
      const head = message('17');
      const next = message('17');
      answers((_receiver, m) => { if (m.id === head.id) throw new DeliveryFailure('timeout', { status: 408 }); });
      await broker.handOff([head, next]);
      const start = fixture.now();
      await broker.deliverDue();
      expect(delivered('plain')).toEqual([next.id]);
      expect(attempts('ordered', next.id)).toBe(0);
      const queue = await broker.deliveryQueue();
      expect(queue.deliveries.filter(d => d.messageId === head.id).map(d => [d.receiver, d.nextAt])).toEqual([
        ['ordered', start + 1_000], ['plain', start + 400],
      ]);

      fixture.advance(399);
      await broker.deliverDue();
      expect(attempts('plain', head.id)).toBe(1);
      fixture.advance(1);
      await broker.deliverDue();
      expect(attempts('plain', head.id)).toBe(2);
      expect(attempts('ordered', head.id)).toBe(1);
      fixture.advance(600);
      await broker.deliverDue();
      expect(attempts('ordered', head.id)).toBe(2);
      fixture.advance(200);
      await broker.deliverDue();
      fixture.advance(1_600);
      await broker.deliverDue();
      expect(await broker.deadLetters()).toMatchObject([{ messageId: head.id, receiver: 'plain', attempts: 4 }]);
      fixture.advance(200);
      await broker.deliverDue();
      expect(await broker.deadLetters({ receiver: 'ordered' })).toMatchObject([{ messageId: head.id, attempts: 3 }]);
      expect(attempts('ordered', next.id)).toBe(0);
    });

    it.each([
      new Error('connection lost'),
      new DeliveryFailure('timed out', { status: 408 }),
      new DeliveryFailure('gateway unavailable', { status: 503, retryAfterMs: 500 }),
    ])('requires an explicit resend of a non-repeat-safe message after %s', async (failure) => {
      const { broker, message, answers, attempts, delivered } = await fresh();
      const unsafe = { ...message('17'), repeatSafe: false };
      const next = message('17');
      answers((receiver, m) => { if (m.id === unsafe.id && receiver === 'ordered') throw failure; });
      await broker.handOff([unsafe, next]);
      expect(await broker.deliverDue()).toMatchObject({ deadLettered: 1 });
      expect(await broker.deadLetters({ content: true })).toMatchObject([
        { messageId: unsafe.id, receiver: 'ordered', attempts: 1, repeatSafe: false, lastError: expect.stringContaining('delivery outcome unknown') },
      ]);
      fixture.advance(5_000);
      await broker.deliverDue();
      expect(attempts('ordered', unsafe.id)).toBe(1);
      expect(attempts('ordered', next.id)).toBe(0);
      expect(delivered('plain')).toEqual([unsafe.id, next.id]);

      answers(() => {});
      expect(await broker.resend(unsafe.id, 'ordered')).toBe(1);
      await broker.deliverDue();
      expect(delivered('ordered')).toEqual([unsafe.id, next.id]);
    });

    it('can retry a non-repeat-safe message after an explicit 429 rejection', async () => {
      const { broker, message, answers, attempts, delivered } = await fresh();
      const unsafe = { ...message(), repeatSafe: false };
      answers((receiver) => { if (receiver === 'ordered') throw new DeliveryFailure('busy', { status: 429, retryAfterMs: 500 }); });
      await broker.handOff([unsafe]);
      expect(await broker.deliverDue()).toMatchObject({ failed: 1, deadLettered: 0 });
      expect((await broker.deliveryQueue({ receiver: 'ordered' })).deliveries[0]).toMatchObject({ attempts: 0 });
      answers(() => {});
      fixture.advance(499);
      await broker.deliverDue();
      expect(attempts('ordered', unsafe.id)).toBe(1);
      fixture.advance(1);
      await broker.deliverDue();
      expect(delivered('ordered')).toEqual([unsafe.id]);
    });

    it('the queue says, per receiver and per delivery, what is owed and why it waits: due, ordering, retry, paused, and behind a dead head (#3877)', async () => {
      const { broker, message, answers } = await fresh();
      const [k17a, k17b, free1, free2] = [message('17'), message('17'), message(), message()];
      answers((receiver, m) => {
        if (receiver === 'plain') throw new DeliveryFailure('receiver down', { status: 503 });
        if (m.id === k17a.id) throw new DeliveryFailure('boom', { status: 500 });
      });
      await broker.handOff([k17a, k17b, free1, free2]);
      const t0 = fixture.now();

      // Before any pass: everything is due but key 17's second message, which waits on its head.
      const before = await broker.deliveryQueue({ receiver: 'ordered' });
      expect(before.deliveries.map((d) => [d.messageId, d.wait])).toEqual([
        [k17a.id, 'due'], [k17b.id, 'ordering'], [free1.id, 'due'], [free2.id, 'due'],
      ]);

      // One pass: `ordered` takes the free messages and k17a fails once; `plain` fails four in a row and pauses.
      await broker.deliverDue();
      const q = await broker.deliveryQueue();
      expect(q.stats).toEqual({ depth: 4, oldestAt: t0, pausedReceivers: 1, deadLetters: 0 });
      expect(q.held).toBe(0);
      expect(q.receivers).toEqual([
        { receiver: 'ordered', pending: 2, retrying: 1, dead: 0, oldestAt: t0, state: 'open', blockedUntil: null, failures: 0 },
        { receiver: 'plain', pending: 4, retrying: 4, dead: 0, oldestAt: t0, state: 'paused', blockedUntil: t0 + 10_000, failures: 4 },
      ]);
      expect(q.deliveries.map((d) => [d.messageId, d.receiver, d.wait, d.nextAt])).toEqual([
        [k17a.id, 'ordered', 'retry', t0 + 1_000],
        [k17a.id, 'plain', 'paused', t0 + 10_000],
        [k17b.id, 'ordered', 'ordering', null],
        [k17b.id, 'plain', 'paused', t0 + 10_000],
        [free1.id, 'plain', 'paused', t0 + 10_000],
        [free2.id, 'plain', 'paused', t0 + 10_000],
      ]);
      expect(q.deliveries[0]).toMatchObject({ attempts: 1, lastStatus: 500, key: '17', kind: 'event', type: 'policy.happened' });

      // Content only when asked for: the body as committed, and the receiver's error text.
      expect(q.deliveries[0]).not.toHaveProperty('body');
      expect(q.deliveries[0]).not.toHaveProperty('lastError');
      const [first] = (await broker.deliveryQueue({ content: true, limit: 1 })).deliveries;
      expect(first).toMatchObject({ messageId: k17a.id, body: k17a.body, lastError: expect.stringMatching(/boom/) });

      // k17a gives up at `ordered`: it is dead there, and k17b still waits behind it rather than going.
      fixture.advance(1_000);
      await broker.deliverDue();
      fixture.advance(2_000);
      await broker.deliverDue();
      const after = await broker.deliveryQueue({ receiver: 'ordered' });
      expect(after.receivers).toEqual([
        // Two failures in a row since `free1` landed: under the four that pause it.
        { receiver: 'ordered', pending: 1, retrying: 0, dead: 1, oldestAt: t0, state: 'open', blockedUntil: null, failures: 2 },
      ]);
      expect(after.deliveries.map((d) => [d.messageId, d.wait])).toEqual([[k17b.id, 'ordering']]);
    });

    it('send now moves a delivery off its backoff but never past its lane, and resume ends a pause with one probe, which a receiver still down fails into a longer pause (#3877)', async () => {
      const { broker, message, answers, delivered, attempts } = await fresh();
      const [k17a, k17b, m1, m2] = [message('17'), message('17'), message(), message()];
      let down = true;
      let poisoned = true;
      answers((receiver, m) => {
        if (receiver === 'plain' && down) throw new DeliveryFailure('receiver down', { status: 503 });
        if (receiver === 'ordered' && m.id === k17a.id && poisoned) throw new DeliveryFailure('boom', { status: 500 });
      });
      await broker.handOff([k17a, k17b, m1, m2]);
      await broker.deliverDue();
      const t0 = fixture.now();

      // k17b waits on its head, so it does not move; k17a leaves its backoff at `ordered` only.
      expect(await broker.sendNow(k17b.id, 'ordered')).toBe(0);
      expect(await broker.sendNow(k17a.id, 'ordered')).toBe(1);
      expect(await broker.sendNow(k17a.id, 'ordered')).toBe(0);
      poisoned = false;
      await broker.deliverDue();
      // Delivered with no wait on the clock, and k17b right behind it, in order; its attempts were kept.
      expect(delivered('ordered')).toEqual([m1.id, m2.id, k17a.id, k17b.id]);
      expect(attempts('ordered', k17a.id)).toBe(2);

      // `plain` failed four in a row and is paused for 10 s. Past the messages' own backoff, still paused.
      fixture.advance(1_000);
      expect((await broker.deliverDue()).delivered).toBe(0);
      expect(attempts('plain')).toBe(4);
      expect(await broker.resumeReceiver('ordered')).toBe(false);

      // Resumed while still down: exactly one probe goes, it fails, and the pause doubles.
      expect(await broker.resumeReceiver('plain')).toBe(true);
      await broker.deliverDue();
      expect(attempts('plain')).toBe(5);
      const [plain] = (await broker.deliveryQueue({ receiver: 'plain' })).receivers;
      expect(plain).toMatchObject({ state: 'paused', blockedUntil: t0 + 1_000 + 20_000, pending: 4 });

      // Resumed once it is up: everything it is owed goes, the probed message once its own 2 s backoff is over.
      down = false;
      expect(await broker.resumeReceiver('plain')).toBe(true);
      expect(await broker.resumeReceiver('plain')).toBe(false);
      fixture.advance(2_000);
      await broker.deliverDue();
      expect([...delivered('plain')].sort()).toEqual([k17a.id, k17b.id, m1.id, m2.id].sort());
      expect((await broker.deliveryQueue()).stats).toMatchObject({ depth: 0, pausedReceivers: 0, deadLetters: 0 });
    });

    it('a poisoned message stops only its own lane: it dead-letters, its key waits, and a resend delivers it, then the rest in order, once', async () => {
      const { broker, message, answers, delivered, attempts } = await fresh();
      const [k17a, k18a, k17b, free, k18b] = [message('17'), message('18'), message('17'), message(), message('18')];
      let poisoned = true;
      answers((receiver, m) => {
        if (receiver === 'ordered' && m.id === k17a.id && poisoned) throw new DeliveryFailure('boom', { status: 500 });
      });
      await broker.handOff([k17a, k18a, k17b, free, k18b]);

      // Key 18, the unkeyed message and the other receiver all flow; key 17 waits behind its head.
      await broker.deliverDue();
      expect(delivered('ordered')).toEqual([k18a.id, free.id, k18b.id]);
      expect(delivered('plain')).toEqual([k17a.id, k18a.id, k17b.id, free.id, k18b.id]);

      // The head's retries keep their order: k17b is never tried while k17a is owed.
      fixture.advance(1_000);
      expect(await broker.deliverDue()).toMatchObject({ delivered: 0, failed: 1, deadLettered: 0 });
      fixture.advance(2_000);
      expect(await broker.deliverDue()).toMatchObject({ delivered: 0, deadLettered: 1 });
      expect(attempts('ordered', k17a.id)).toBe(3);
      const [dead] = await broker.deadLetters();
      expect(dead).toMatchObject({ messageId: k17a.id, receiver: 'ordered', key: '17', attempts: 3, lastStatus: 500, resends: 0 });
      expect(dead).not.toHaveProperty('body');
      expect((await broker.deadLetters({ content: true }))[0]?.body).toBe(k17a.body);

      // A dead head keeps its lane stopped: delivering k17b now would break the order asked for.
      fixture.advance(60_000);
      const idle = await broker.deliverDue();
      expect(idle).toMatchObject({ delivered: 0, failed: 0 });
      expect(attempts('ordered', k17b.id)).toBe(0);
      expect(idle.nextAt).toBeGreaterThan(fixture.now());

      // Resent: due now, once however often it is resent, and k17b follows it.
      poisoned = false;
      expect(await broker.resend(k17a.id)).toBe(1);
      expect(await broker.resend(k17a.id)).toBe(0);
      await broker.deliverDue();
      expect(delivered('ordered')).toEqual([k18a.id, free.id, k18b.id, k17a.id, k17b.id]);
      expect(await broker.resend(k17a.id)).toBe(0);
      expect(await broker.deliverDue()).toMatchObject({ delivered: 0 });
      expect(await broker.deadLetters()).toEqual([]);
    });

    it('K-74: a resend ends the pause of the receiver it goes back to, whose next send is still one probe', async () => {
      const { broker, message, answers, delivered, attempts } = await fresh();
      const lost = message();
      let down = true;
      answers((receiver) => {
        if (receiver === 'plain' && down) throw new DeliveryFailure('down', { status: 503 });
      });
      await broker.handOff([lost]);
      for (const wait of [400, 800, 1_600, 0]) {
        await broker.deliverDue();
        fixture.advance(wait);
      }
      // Its fourth failure was the last of its attempts, and the one that pauses the receiver for 10 s.
      const plain = async () => (await broker.deliveryQueue({ receiver: 'plain' })).receivers[0];
      expect(await plain()).toMatchObject({ state: 'paused', blockedUntil: fixture.now() + 10_000, dead: 1 });

      // Still down: one probe goes, fails, and the pause doubles.
      expect(await broker.resend(lost.id)).toBe(1);
      await broker.deliverDue();
      expect(attempts('plain')).toBe(5);
      expect(await plain()).toMatchObject({ state: 'paused', blockedUntil: fixture.now() + 20_000 });
      for (const wait of [20_000, 40_000, 40_000]) {
        fixture.advance(wait);
        await broker.deliverDue();
      }
      expect(await plain()).toMatchObject({ state: 'paused', dead: 1 });

      // Fixed and resent: delivered with no wait on the clock.
      down = false;
      expect(await broker.resend(lost.id)).toBe(1);
      await broker.deliverDue();
      expect(delivered('plain')).toEqual([lost.id]);
    });

    it('K-74: a resend waits out a slow-down, which the receiver asked for itself', async () => {
      const { broker, message, answers, delivered } = await fresh();
      const [lost, slowed] = [message(), message()];
      answers((receiver, m) => {
        if (receiver === 'plain') throw new DeliveryFailure('no', { status: m.id === lost.id ? 422 : 429 });
      });
      await broker.handOff([lost, slowed]);
      await broker.deliverDue();
      answers(() => {});
      expect(await broker.resend(lost.id, 'plain')).toBe(1);
      await broker.deliverDue();
      expect(delivered('plain')).toEqual([]);
      fixture.advance(2_000);
      await broker.deliverDue();
      expect(delivered('plain')).toEqual([lost.id, slowed.id]);
    });

    it('a refusal dead-letters at once; discarding the dead head lets its lane move on, and a second discard changes nothing', async () => {
      const { broker, message, answers, delivered } = await fresh();
      const [k17a, k17b] = [message('17'), message('17')];
      answers((receiver, m) => {
        if (receiver === 'ordered' && m.id === k17a.id) throw new DeliveryFailure('unprocessable', { status: 422 });
      });
      await broker.handOff([k17a, k17b]);
      expect(await broker.deliverDue()).toMatchObject({ deadLettered: 1 });
      expect(await broker.deadLetters()).toMatchObject([{ messageId: k17a.id, attempts: 1, lastStatus: 422 }]);
      expect(delivered('ordered')).toEqual([]);

      expect(await broker.discard(k17a.id, 'ordered')).toBe(1);
      expect(await broker.discard(k17a.id, 'ordered')).toBe(0);
      expect(await broker.resend(k17a.id)).toBe(0);
      await broker.deliverDue();
      expect(delivered('ordered')).toEqual([k17b.id]);
      expect(delivered('plain')).toEqual([k17a.id, k17b.id]);
    });

    it('pauses a receiver after a run of failures without spending the paused messages, probes once, and resumes on success', async () => {
      const { broker, message, answers, delivered, attempts } = await fresh();
      const sent = Array.from({ length: 6 }, () => message());
      let down = true;
      answers((receiver) => {
        if (receiver === 'plain' && down) throw new DeliveryFailure('unavailable', { status: 503 });
      });
      await broker.handOff(sent);

      // The fourth failure in a row pauses `plain`: the last two are not tried. `ordered` is untouched.
      await broker.deliverDue();
      expect(attempts('plain')).toBe(4);
      expect(delivered('ordered')).toHaveLength(6);

      // Paused: the failed ones' backoff has passed, and still nothing is sent or spent.
      fixture.advance(9_999);
      await broker.deliverDue();
      expect(attempts('plain')).toBe(4);

      // Half-open: one probe, and it fails, so the next pause is twice as long.
      fixture.advance(1);
      await broker.deliverDue();
      expect(attempts('plain')).toBe(5);
      fixture.advance(10_000);
      await broker.deliverDue();
      expect(attempts('plain')).toBe(5);

      // The next probe lands, and everything flows in the same pass. No message went to dead letter.
      down = false;
      fixture.advance(10_000);
      await broker.deliverDue();
      expect([...delivered('plain')].sort()).toEqual(sent.map((m) => m.id).sort());
      expect(attempts('plain')).toBe(11);
      expect(Math.max(...sent.map((m) => attempts('plain', m.id)))).toBe(2);
      expect(await broker.deadLetters()).toEqual([]);
    });

    it('a 429 with Retry-After slows the receiver down without spending an attempt or counting toward its pause', async () => {
      const { broker, message, answers, delivered, attempts } = await fresh();
      const m = message();
      let slowDowns = 5;
      let failures = 1;
      answers((receiver) => {
        if (receiver !== 'plain') return;
        if (slowDowns-- > 0) throw new DeliveryFailure('too many', { status: 429, retryAfterMs: 5_000 });
        if (failures-- > 0) throw new DeliveryFailure('unavailable', { status: 503 });
      });
      await broker.handOff([m]);
      // More slow-downs than the policy's attempts and the pause's run: neither is reached.
      for (let i = 1; i <= 5; i++) {
        await broker.deliverDue();
        expect(attempts('plain')).toBe(i);
        fixture.advance(4_999);
        await broker.deliverDue();
        expect(attempts('plain')).toBe(i);
        fixture.advance(1);
      }
      // Then a real failure: the first attempt spent, so its backoff is the first step, and no dead letter.
      expect(await broker.deliverDue()).toMatchObject({ failed: 1, deadLettered: 0 });
      fixture.advance(1_000);
      await broker.deliverDue();
      expect(delivered('plain')).toEqual([m.id]);
      expect(await broker.deadLetters()).toEqual([]);
    });

    it('a dead letter expires after its retention: it can no longer be resent, and its lane moves on', async () => {
      const { broker, message, answers, delivered } = await fresh();
      const [k17a, k17b] = [message('17'), message('17')];
      answers((receiver, m) => {
        if (receiver === 'ordered' && m.id === k17a.id) throw new DeliveryFailure('gone', { status: 404 });
      });
      await broker.handOff([k17a, k17b]);
      const pass = await broker.deliverDue();
      const deadAt = fixture.now();
      // The broker's next wake is the dead letter's expiry: k17b waiting behind it is not work.
      expect(pass.nextAt).toBe(deadAt + POLICY_SUITE_TIMING.deadLetterRetentionMs!);
      expect(await broker.deadLetters()).toMatchObject([{ messageId: k17a.id, expiresAt: pass.nextAt }]);

      fixture.advance(pass.nextAt! - deadAt - 1);
      await broker.deliverDue();
      expect(await broker.deadLetters()).toHaveLength(1);
      // At its expiry, before any pass has pruned it: no longer listed, no longer resendable.
      fixture.advance(1);
      expect(await broker.deadLetters()).toEqual([]);
      expect(await broker.resend(k17a.id)).toBe(0);
      await broker.deliverDue();
      expect(delivered('ordered')).toEqual([k17b.id]);
    });
  });
}
