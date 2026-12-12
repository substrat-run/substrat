/**
 * K-74 on the pure host: a relay edge's eligibility is judged before the prune. An event of a tenant
 * the edge's app does not subscribe in settles; a tenant whose answer is unknown is held — nothing of
 * it is sent, expires or wakes the broker until its one retry time — and neither stops another
 * tenant's lane. Time to live still governs every tenant whose answer is known.
 */
import { describe, expect, it } from 'vitest';
import { TTL_PASSED, ulid, type BrokerMessage, type ExportOutcome } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, relayEdgeSubscription, type RelayEdge } from '../src/index.js';

const APP = 'edge-app';
const TYPE = 'edge.happened';
const KEY = 'order:17';
const EDGE: RelayEdge = { app: APP, type: TYPE, delivery: { ordered: true, attempts: 1, backoff: { initialMs: 1_000, multiplier: 2 }, jitter: 0 } };
const RECEIVER = relayEdgeSubscription(EDGE);

type Answer = 'subscribes' | 'does-not' | 'unknown';

/** One sending broker with one ordered edge, a router whose answer is set per tenant, and its own clock. */
function world() {
  const clock = { now: Date.parse('2026-12-01T10:00:00Z') };
  const answers = new Map<string, Answer>();
  const reads: string[] = [];
  const forwarded: string[] = [];
  const broker = new InProcessDeliveryBroker({
    now: () => clock.now,
    random: () => 0,
    relay: {
      router: {
        subscribers: async ({ tenantId }) => {
          reads.push(tenantId);
          const answer = answers.get(tenantId) ?? 'does-not';
          if (answer === 'unknown') throw new Error('directory unavailable');
          return answer === 'subscribes' ? [{ app: APP }] : [];
        },
        forward: async (_tenantId, handoff) => {
          forwarded.push(handoff.message.id);
          return { outcome: 'accepted', duplicate: false };
        },
      },
      exports: {
        exportOne: async ({ message }) => ({
          outcome: 'released',
          event: {
            id: message.id,
            type: message.type,
            schemaVersion: 1,
            occurredAt: message.committedAt,
            entity: { entityType: 'order', entityId: '17' },
            payload: {},
            hops: 1,
          },
        }) as ExportOutcome,
      },
      local: { deliver: async () => undefined },
      resume: { resume: async () => undefined },
      log: () => undefined,
      // The relay is owed each event too, and retries an unknown tenant on its own backoff: kept an hour
      // out, so only the edge decides when this broker next wakes.
      policy: { backoff: { initialMs: 3_600_000, maxMs: 3_600_000 }, jitter: 0 },
      edges: [EDGE],
    },
  });
  const event = (tenantId: string, ttlMs?: number): BrokerMessage => {
    const id = ulid();
    return {
      id,
      kind: 'event',
      tenantId,
      scopeId: `scope-${tenantId}`,
      type: TYPE,
      key: KEY,
      body: JSON.stringify({ id, type: TYPE, schema_version: 1, entity_type: 'order', entity_id: '17', pii_class: 'none' }),
      committedAt: new Date(clock.now).toISOString(),
      ...(ttlMs === undefined ? {} : { expiresAt: clock.now + ttlMs }),
    };
  };
  const dead = () => broker.deadLetters({ receiver: RECEIVER }).map((d) => ({ id: d.messageId, attempts: d.attempts, lastError: d.lastError }));
  const pending = () => broker.deliveryQueue({ receiver: RECEIVER }).deliveries.map((d) => d.messageId);
  return { clock, answers, reads, forwarded, broker, event, dead, pending };
}

describe('a relay edge’s eligibility, judged before the prune (K-74)', () => {
  it('settles an expired event of a tenant that does not subscribe, so a subscribing tenant’s same key goes, and time to live still holds there', async () => {
    const w = world();
    try {
      w.answers.set('tenant-a', 'subscribes');
      const ineligible = w.event('tenant-b', 1_000);
      const eligible = w.event('tenant-a');
      const expiredEligible = w.event('tenant-a', 1_000);
      await w.broker.handOff([ineligible, eligible, expiredEligible]);
      w.clock.now += 2_000;
      await w.broker.deliverDue();

      expect(w.forwarded).toEqual([eligible.id]);
      // Owed nothing in tenant-b: settled, never a dead letter. tenant-a's expired event dies as before.
      expect(w.dead()).toEqual([{ id: expiredEligible.id, attempts: 0, lastError: TTL_PASSED }]);
      expect(w.pending()).toEqual([]);
    } finally {
      w.broker.close();
    }
  });

  it('holds an unknown tenant past its time to live without spending an attempt or stopping another tenant, then applies time to live once it is known', async () => {
    const w = world();
    try {
      w.answers.set('tenant-a', 'subscribes').set('tenant-b', 'unknown');
      const unknown = w.event('tenant-b', 1_000);
      const other = w.event('tenant-a');
      await w.broker.handOff([unknown, other]);
      w.clock.now += 2_000;
      const held = await w.broker.deliverDue();

      expect(w.forwarded).toEqual([other.id]);
      expect(w.dead()).toEqual([]);
      expect(w.pending()).toEqual([unknown.id]);
      // The hold wakes the broker once, after the edge's first backoff, not at the passed time to live.
      expect(held.nextAt).toBe(w.clock.now + 1_000);

      // Known now, and the edge allows one attempt: still the time to live's dead letter, never sent.
      w.answers.set('tenant-b', 'subscribes');
      w.clock.now = held.nextAt!;
      await w.broker.deliverDue();
      expect(w.forwarded).toEqual([other.id]);
      expect(w.dead()).toEqual([{ id: unknown.id, attempts: 0, lastError: TTL_PASSED }]);
    } finally {
      w.broker.close();
    }
  });

  it('keeps a held group’s one retry time while other traffic passes, and holds what joins it after the hold', async () => {
    const w = world();
    try {
      w.answers.set('tenant-a', 'subscribes').set('tenant-b', 'unknown');
      await w.broker.handOff([w.event('tenant-b')]);
      const first = await w.broker.deliverDue();
      const retryAt = first.nextAt!;
      const readsOfB = w.reads.filter((t) => t === 'tenant-b').length;

      // Before the retry time: an already-expired arrival in the held group, and another tenant's traffic.
      w.clock.now += 500;
      const late = w.event('tenant-b', 0);
      const other = w.event('tenant-a');
      await w.broker.handOff([late, other]);
      const second = await w.broker.deliverDue();

      expect(w.forwarded).toEqual([other.id]);
      expect(w.dead()).toEqual([]);
      expect(w.pending()).toContain(late.id);
      expect(w.reads.filter((t) => t === 'tenant-b')).toHaveLength(readsOfB);
      expect(second.nextAt).toBe(retryAt);

      // Asked again at its retry time and found not subscribing: everything it held settles.
      w.answers.set('tenant-b', 'does-not');
      w.clock.now = retryAt;
      await w.broker.deliverDue();
      expect(w.pending()).toEqual([]);
      expect(w.dead()).toEqual([]);
      expect(w.forwarded).toEqual([other.id]);
    } finally {
      w.broker.close();
    }
  });

  it('backs a still-unknown group off on the edge’s own schedule', async () => {
    const w = world();
    try {
      w.answers.set('tenant-b', 'unknown');
      await w.broker.handOff([w.event('tenant-b', 1_000)]);
      const first = await w.broker.deliverDue();
      expect(first.nextAt).toBe(w.clock.now + 1_000);
      w.clock.now = first.nextAt!;
      const second = await w.broker.deliverDue();
      expect(second.nextAt).toBe(w.clock.now + 2_000);
      expect(w.dead()).toEqual([]);
    } finally {
      w.broker.close();
    }
  });
});
