/**
 * Contract suite for K-74's delivery policy (A4, #3470; rfc/broker-and-tenant-isolation.md §4.5–§4.6):
 * retries as policy, the pause per receiver, dead letter, and ordering per (receiver, key).
 *
 * Driven against the broker itself rather than through a scope: the ordering key is the sender's,
 * and no scope sets one yet. Both adapters build their broker from the subscriptions and timing
 * exported here, on a clock the fixture moves, so a pause or an expiry is judged without a real wait.
 * Each case has a broker of its own (one tenant each), so no case reads another's deliveries.
 *
 * Two receivers: `ordered` asks for order, `plain` does not. Both allow 3 attempts, 1 s then 2 s then
 * 4 s apart, with no jitter. A receiver is paused after 4 retried failures in a row, for 10 s, then
 * twice that after a failed probe.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  DeliveryFailure,
  ulid,
  type BrokerMessage,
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
  { name: 'plain', policy: POLICY },
];

/** The platform's timing in every fixture's broker: production's ratios, small numbers. */
export const POLICY_SUITE_TIMING: Partial<BrokerTiming> = {
  pauseAfterFailures: 4,
  pauseMs: 10_000,
  maxPauseMs: 40_000,
  slowDownMs: 2_000,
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
