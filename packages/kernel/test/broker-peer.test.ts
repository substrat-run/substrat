/**
 * D-90 (§5): which intents a mode with `peer` owes the broker's own peer delivery, the fallback of a
 * broker built without it, and the receiver's three steps (read, deliver, settle), each answer of the
 * platform's delivery mapped to what the broker does next.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { PEER_INVOKE_KIND, type PlatformRequest, type PlatformRequestEntry } from '@substrat-run/contracts';
import { LIVE_RECEIVER, receiversFor, storedHandoffMode } from '../src/broker-modes.js';
import { LAKE_RECEIVER } from '../src/broker-lake-receiver.js';
import { RELAY_SUBSCRIPTION } from '../src/broker-relay.js';
import { PEER_RECEIVER, peerIntentReceiver, type PeerIntentAnswer } from '../src/broker-peer.js';
import { BrokerStore, messagesOf, type BrokerMessage, type BrokerSql } from '../src/delivery-broker.js';
import type { HandOffOptions } from '../src/broker-modes.js';
import type { PlatformRequestSettle } from '../src/email-intent.js';
import { ulid } from '../src/ulid.js';

const AT = '2026-12-24T10:00:00.000Z';
const ids = { tenantId: 'tenant-a', scopeId: 'scope-a' };
const intentOf = (kind: string, id = ulid()): BrokerMessage =>
  messagesOf('intent', [{ id, kind, payload: '{"vertical":"other","operation":"x/y"}', requested_at: AT }], ids)[0]!;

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
  const harness = (answer: PeerIntentAnswer | (() => Promise<PeerIntentAnswer>), pending = true) => {
    const settled: PlatformRequestSettle[] = [];
    const fellBack: string[] = [];
    const delivered: string[] = [];
    const receiver = peerIntentReceiver({
      read: async (m) => (pending ? (request(m) as PlatformRequestEntry) : null),
      deliver: async (m) => {
        delivered.push(m.id);
        return typeof answer === 'function' ? answer() : answer;
      },
      settle: async (_m, s) => void settled.push(s),
      fallback: { deliver: async (m) => void fellBack.push(m.id) },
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

  it('hands a held call to the live receiver, settling nothing and spending no attempt of its own', async () => {
    const h = harness({ deferred: true, reason: 'the team is paused' });
    const call = intentOf(PEER_INVOKE_KIND);
    await h.receiver.deliver(call);
    expect(h.fellBack).toEqual([call.id]);
    expect(h.settled).toEqual([]);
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

  it('a delivery that throws (a crash before the settle) settles nothing and fails the attempt', async () => {
    const h = harness(async () => {
      throw new Error('connection reset');
    });
    await expect(h.receiver.deliver(intentOf(PEER_INVOKE_KIND))).rejects.toThrow(/reset/);
    expect(h.settled).toEqual([]);
  });
});
