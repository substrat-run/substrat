/**
 * D-90 (§5): which intents a mode with `peer` owes the broker's own peer delivery, the fallback of a
 * broker built without it, and the receiver's three steps (read, deliver, settle), each answer of the
 * platform's delivery mapped to what the broker does next.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { PEER_INVOKE_KIND, PLATFORM_BROKER_PEER_FINISH_MARK, type PlatformRequest, type PlatformRequestEntry } from '@substrat-run/contracts';
import { LIVE_RECEIVER, receiversFor, storedHandoffMode } from '../src/broker-modes.js';
import { LAKE_RECEIVER } from '../src/broker-lake-receiver.js';
import { RELAY_SUBSCRIPTION } from '../src/broker-relay.js';
import { PEER_FOLLOW_WAIT_MS, PEER_HELD_WAIT_MS, PEER_RECEIVER, peerIntentReceiver, type PeerIntentAnswer } from '../src/broker-peer.js';
import { BrokerStore, messagesOf, runDeliveryPass, type BrokerMessage, type BrokerSql } from '../src/delivery-broker.js';
import { DeliveryFailure } from '../src/delivery-policy.js';
import type { HandOffOptions } from '../src/broker-modes.js';
import type { PlatformRequestSettle } from '../src/email-intent.js';
import { ulid } from '../src/ulid.js';

const AT = '2026-12-24T10:00:00.000Z';
const ids = { tenantId: 'tenant-a', scopeId: 'scope-a' };
const intentOf = (kind: string, id = ulid()): BrokerMessage =>
  messagesOf('intent', [{ id, kind, payload: '{"vertical":"other","operation":"x/y"}', requested_at: AT }], ids)[0]!;

it('carries the name the push route reads to record that a broker sees a peer call to its end', () => {
  // A rename here would record every later version as one whose drain must stay the backstop, with nothing else going red.
  expect(peerIntentReceiver.toString()).toContain(PLATFORM_BROKER_PEER_FINISH_MARK);
});

const sqlOf = (): BrokerSql => {
  const db = new DatabaseSync(':memory:');
  return {
    run: (q, ...p) => void db.prepare(q).run(...(p as never[])),
    all: <R>(q: string, ...p: unknown[]) => db.prepare(q).all(...(p as never[])) as R[],
    transaction: <R>(fn: () => R): R => {
      db.exec('SAVEPOINT t');
      try {
        const out = fn();
        db.exec('RELEASE t');
        return out;
      } catch (e) {
        db.exec('ROLLBACK TO t');
        db.exec('RELEASE t');
        throw e;
      }
    },
  };
};
const owed = (sql: BrokerSql, id: string) =>
  sql.all<{ receiver: string }>('SELECT receiver FROM broker_deliveries WHERE message_id = ?', id).map((r) => r.receiver);

describe('the handoff mode with peer (D-90)', () => {
  it('owes a peer call the peer receiver, every other intent the live one, and events what they were owed', () => {
    const mode = storedHandoffMode({ mode: 'live', lake: true, relay: true, peer: true });
    expect(mode).toBe('live+lake+relay+peer');
    expect(storedHandoffMode({ mode: 'live', peer: true })).toBe('live+peer');
    expect(receiversFor(mode, 'intent', PEER_INVOKE_KIND)).toEqual([PEER_RECEIVER]);
    expect(receiversFor(mode, 'intent', 'send-email')).toEqual([LIVE_RECEIVER]);
    expect(receiversFor(mode, 'event', 'todo.created')).toEqual([LAKE_RECEIVER, RELAY_SUBSCRIPTION]);
    // Without peer, a peer call is the live receiver's, as before; a mode spelled out of order is no live mode.
    expect(receiversFor('live+lake', 'intent', PEER_INVOKE_KIND)).toEqual([LIVE_RECEIVER]);
    expect(receiversFor('live+peer+lake', 'intent', PEER_INVOKE_KIND)).toBeUndefined();
  });

  it('owes the live receiver instead where the broker was built without a peer receiver', () => {
    const bare = sqlOf();
    const without = new BrokerStore(bare, { subscriptions: [{ name: LIVE_RECEIVER }] });
    const call = intentOf(PEER_INVOKE_KIND);
    without.accept([call], Date.now(), { mode: 'live', peer: true });
    expect(owed(bare, call.id)).toEqual([LIVE_RECEIVER]);
    const sql = sqlOf();
    const withPeer = new BrokerStore(sql, { subscriptions: [{ name: LIVE_RECEIVER }, { name: PEER_RECEIVER }] });
    const mail = intentOf('send-email');
    withPeer.accept([call, mail], Date.now(), { mode: 'live', peer: true });
    expect(owed(sql, call.id)).toEqual([PEER_RECEIVER]);
    expect(owed(sql, mail.id)).toEqual([LIVE_RECEIVER]);
  });

  it('with the switch off, an explicit peer subscription is owed nothing: no mode, or one it cannot read, is owed as before', () => {
    const sql = sqlOf();
    const store = new BrokerStore(sql, { subscriptions: [{ name: LIVE_RECEIVER }, { name: PEER_RECEIVER, explicit: true }] });
    const bare = intentOf(PEER_INVOKE_KIND);
    const unread = intentOf(PEER_INVOKE_KIND);
    store.accept([bare], Date.now());
    // A mode no live spelling reads, as a writer from another release could store; the type allows only `live`.
    store.accept([unread], Date.now(), { mode: 'live+peer+lake' } as unknown as HandOffOptions);
    expect(owed(sql, bare.id)).toEqual([LIVE_RECEIVER]);
    expect(owed(sql, unread.id)).toEqual([LIVE_RECEIVER]);
    // Nor can a relayed event be owed it: only a scope's mode naming peer reaches it.
    expect(() => store.acceptRelayed(intentOf(PEER_INVOKE_KIND), PEER_RECEIVER, Date.now())).toThrow(/not a subscription/);
  });
});

describe('the peer receiver (D-90)', () => {
  const request = (m: BrokerMessage): PlatformRequest =>
    ({ id: m.id, kind: PEER_INVOKE_KIND, payload: {}, status: 'pending', attempts: 0 }) as unknown as PlatformRequest;
  const harness = (answer: PeerIntentAnswer | (() => Promise<PeerIntentAnswer>), pending: boolean | PlatformRequestEntry = true) => {
    const settled: PlatformRequestSettle[] = [];
    const fellBack: string[] = [];
    const delivered: string[] = [];
    const receiver = peerIntentReceiver({
      read: async (m) => (pending === true ? (request(m) as PlatformRequestEntry) : pending === false ? null : pending),
      deliver: async (m) => {
        delivered.push(m.id);
        return typeof answer === 'function' ? answer() : answer;
      },
      settle: async (_m, s) => void settled.push(s),
      fallback: { deliver: async (m) => void fellBack.push(m.id) },
      now: () => Date.parse(AT),
    });
    return { receiver, settled, fellBack, delivered };
  };

  it('settles done and refused, and is delivered', async () => {
    for (const status of ['done', 'failed'] as const) {
      const h = harness({ settle: { status, result: { ok: true } } });
      await h.receiver.deliver(intentOf(PEER_INVOKE_KIND));
      expect(h.settled).toEqual([{ status, result: { ok: true } }]);
    }
  });

  it('journals a pending answer and fails the attempt, so the broker retries it', async () => {
    const h = harness({ settle: { status: 'pending', lastError: 'target down' } });
    await expect(h.receiver.deliver(intentOf(PEER_INVOKE_KIND))).rejects.toMatchObject({ status: 503 });
    expect(h.settled).toEqual([{ status: 'pending', lastError: 'target down' }]);
  });

  it('keeps a held call: a pause waited out to its end (floored), a hold for the held wait, settling nothing', async () => {
    const until = new Date(Date.parse(AT) + 5 * 60_000).toISOString();
    const paused = harness({ deferred: true, reason: 'the team is paused', until });
    await expect(paused.receiver.deliver(intentOf(PEER_INVOKE_KIND))).rejects.toMatchObject({ waitMs: 5 * 60_000 });
    const over = harness({ deferred: true, reason: 'the team is paused', until: '2026-12-24T09:00:00.000Z' });
    // A pause past its end, not yet lifted: the floor, never 0 (which would ask again on every pass).
    await expect(over.receiver.deliver(intentOf(PEER_INVOKE_KIND))).rejects.toMatchObject({ waitMs: PEER_FOLLOW_WAIT_MS });
    const held = harness({ deferred: true, reason: 'the scope is held' });
    await expect(held.receiver.deliver(intentOf(PEER_INVOKE_KIND))).rejects.toMatchObject({ waitMs: PEER_HELD_WAIT_MS });
    for (const h of [paused, over, held]) {
      expect(h.fellBack).toEqual([]);
      expect(h.settled).toEqual([]);
    }
  });

  it('hands a row that did not decode to the platform, which refuses it as the drain would', async () => {
    const call = intentOf(PEER_INVOKE_KIND);
    const row = { ...request(call), decodeError: 'payload: expected object' } as unknown as PlatformRequestEntry;
    const h = harness({ settle: { status: 'failed', lastError: 'did not decode' } }, row);
    await h.receiver.deliver(call);
    expect(h.delivered).toEqual([call.id]);
    expect(h.settled).toEqual([{ status: 'failed', lastError: 'did not decode' }]);
    expect(h.fellBack).toEqual([]);
  });

  it('calls nothing for an intent another driver settled', async () => {
    const h = harness({ settle: { status: 'done' } }, false);
    await h.receiver.deliver(intentOf(PEER_INVOKE_KIND));
    expect(h.delivered).toEqual([]);
    expect(h.settled).toEqual([]);
  });

  it('hands to the live receiver what the platform will not deliver here, and any other kind', async () => {
    const h = harness({ owned: false });
    const call = intentOf(PEER_INVOKE_KIND);
    const mail = intentOf('send-email');
    await h.receiver.deliver(call);
    await h.receiver.deliver(mail);
    expect(h.fellBack).toEqual([call.id, mail.id]);
    expect(h.settled).toEqual([]);
  });

  it('keeps a call that started a process: settled accepted, then asked again after its wait, never the drain’s', async () => {
    const h = harness({ settle: { status: 'pending', result: { process: { runId: 'r1' } } }, follow: true });
    await expect(h.receiver.deliver(intentOf(PEER_INVOKE_KIND))).rejects.toMatchObject({ waitMs: PEER_FOLLOW_WAIT_MS });
    expect(h.settled).toEqual([{ status: 'pending', result: { process: { runId: 'r1' } } }]);
    expect(h.fellBack).toEqual([]);
  });

  it('a process still running is asked again after the wait, settling nothing', async () => {
    const h = harness({ running: true });
    await expect(h.receiver.deliver(intentOf(PEER_INVOKE_KIND))).rejects.toMatchObject({ waitMs: PEER_FOLLOW_WAIT_MS });
    expect(h.settled).toEqual([]);
    expect(h.fellBack).toEqual([]);
  });

  it('following a process spends no attempt, never pauses the receiver, and writes no delivery event', async () => {
    const sql = sqlOf();
    let now = Date.parse(AT);
    const store = new BrokerStore(sql, {
      subscriptions: [{ name: LIVE_RECEIVER }, { name: PEER_RECEIVER, explicit: true, policy: { attempts: 2 } }],
      timing: { pauseAfterFailures: 2 },
      now: () => now,
    });
    const call = intentOf(PEER_INVOKE_KIND);
    const other = intentOf(PEER_INVOKE_KIND);
    store.accept([call, other], now, { mode: 'live', peer: true });
    const tried: string[] = [];
    const peer = peerIntentReceiver({
      read: async (m) => ({ id: m.id, kind: PEER_INVOKE_KIND, payload: {}, status: 'pending', attempts: 0 }) as unknown as PlatformRequestEntry,
      deliver: async (m) => {
        tried.push(m.id);
        return m.id === call.id ? { running: true } : { settle: { status: 'done' } };
      },
      settle: async () => {},
      fallback: { deliver: async () => { throw new Error('not the drain'); } },
    });
    const pass = () => runDeliveryPass(store, { [PEER_RECEIVER]: peer }, () => now);
    // More waits than the policy has attempts and than the receiver's run toward a pause.
    for (let i = 0; i < 4; i++) {
      await pass();
      now += PEER_FOLLOW_WAIT_MS - 1;
      await pass();
      now += 1;
    }
    expect(tried.filter((id) => id === call.id)).toHaveLength(4);
    expect(tried.filter((id) => id === other.id)).toHaveLength(1);
    expect(sql.all('SELECT state, attempts FROM broker_deliveries WHERE message_id = ?', call.id)).toEqual([{ state: 'pending', attempts: 0 }]);
    expect(sql.all('SELECT * FROM broker_receivers')).toEqual([]);
    expect(sql.all('SELECT * FROM broker_delivery_events')).toEqual([]);
    // The queue view: a following call was tried and waits for its next read; a slowed one never counted
    // stays `scheduled` once its receiver's slow-down has lifted.
    await pass();
    const slowed = intentOf(PEER_INVOKE_KIND);
    store.accept([slowed], now, { mode: 'live', peer: true });
    store.failed(slowed.id, PEER_RECEIVER, { kind: 'slow', error: 'busy', status: 429, afterMs: 10 * 60_000 }, now);
    sql.run('DELETE FROM broker_receivers');
    const waits = Object.fromEntries(store.queue({}, now).deliveries.map((d) => [d.messageId, d.wait]));
    expect({ following: waits[call.id], slowed: waits[slowed.id] }).toEqual({ following: 'retry', slowed: 'scheduled' });
  });

  it.each([
    [{ waitMs: 0 }, 1_000],
    [{ waitMs: 2_500 }, 2_500],
    [{ status: 429, retryAfterMs: 0 }, 1_000],
    [{ status: 429, retryAfterMs: 2_500 }, 2_500],
  ])('%o is asked again after %i ms', async (named, waits) => {
    let now = Date.parse(AT);
    const store = new BrokerStore(sqlOf(), { subscriptions: [{ name: PEER_RECEIVER }], now: () => now });
    store.accept([intentOf(PEER_INVOKE_KIND)], now);
    let asked = 0;
    const receivers = { [PEER_RECEIVER]: { deliver: async () => { asked++; throw new DeliveryFailure('later', named); } } };
    await runDeliveryPass(store, receivers, () => now);
    expect(store.nextWakeAt()).toBe(now + waits);
    now += waits - 1;
    await runDeliveryPass(store, receivers, () => now);
    expect(asked).toBe(1);
    now += 1;
    await runDeliveryPass(store, receivers, () => now);
    expect(asked).toBe(2);
  });

  it('a delivery that throws (a crash before the settle) settles nothing and fails the attempt', async () => {
    const h = harness(async () => {
      throw new Error('connection reset');
    });
    await expect(h.receiver.deliver(intentOf(PEER_INVOKE_KIND))).rejects.toThrow(/reset/);
    expect(h.settled).toEqual([]);
  });
});
