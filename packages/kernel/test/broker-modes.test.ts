/**
 * #3471 (A5), K-74 at the store both adapters share: which receivers a message is owed by the mode it
 * was handed off under, what a store does with what the shadow recorder left, and the live receiver.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  deliveryModeOf,
  eventsOwed,
  LIVE_RECEIVER,
  liveIntentReceiver,
  receiversFor,
  ShadowLeftovers,
  type HandOffOptions,
} from '../src/broker-modes.js';
import { LAKE_RECEIVER, LIVE_LAKE_MODE } from '../src/broker-lake-receiver.js';
import { BrokerStore, messagesOf, runDeliveryPass, type BrokerMessage, type BrokerSql } from '../src/delivery-broker.js';
import { DeliveryFailure } from '../src/delivery-policy.js';
import { ulid } from '../src/ulid.js';


const T = 'tenant-a';
const S = 'scope-a';
const AT = '2026-11-28T10:00:00.000Z';
const NOW = Date.parse(AT);

const open = (): { db: DatabaseSync; sql: BrokerSql } => {
  const db = new DatabaseSync(':memory:');
  let depth = 0;
  return {
    db,
    sql: {
      run: (q, ...p) => void db.prepare(q).run(...(p as never[])),
      all: <R>(q: string, ...p: unknown[]) => db.prepare(q).all(...(p as never[])) as R[],
      transaction: <R>(fn: () => R): R => {
        const sp = `sp${depth++}`;
        db.exec(`SAVEPOINT ${sp}`);
        try {
          const out = fn();
          db.exec(`RELEASE ${sp}`);
          return out;
        } catch (err) {
          db.exec(`ROLLBACK TO ${sp}`);
          db.exec(`RELEASE ${sp}`);
          throw err;
        } finally {
          depth--;
        }
      },
    },
  };
};

const intent = (id = ulid()): BrokerMessage =>
  messagesOf('intent', [{ id, kind: 'send-email', payload: '{"to":"someone"}', requested_at: AT }], { tenantId: T, scopeId: S })[0]!;
const event = (id = ulid()): BrokerMessage =>
  messagesOf('event', [{ id, type: 'todo.created', occurred_at: AT, payload: '{"title":"x"}' }], { tenantId: T, scopeId: S })[0]!;

const owed = (sql: BrokerSql, id: string) =>
  sql.all<{ receiver: string }>('SELECT receiver FROM broker_deliveries WHERE message_id = ? ORDER BY receiver', id).map((r) => r.receiver);

/** A broker as the supplied one is now: the live receiver alone, recording every call. */
function liveBroker(sql: BrokerSql) {
  const store = new BrokerStore(sql, { subscriptions: [{ name: LIVE_RECEIVER }], now: () => NOW });
  const live: BrokerMessage[] = [];
  return { store, live, pass: () => runDeliveryPass(store, { [LIVE_RECEIVER]: { deliver: async (m) => void live.push(m) } }, () => NOW) };
}

describe('receivers by handoff mode', () => {
  it('owes an intent handed off live to the real receiver, an event its lake or relay alone, and every receiver with no mode', () => {
    expect(receiversFor('live', 'intent')).toEqual([LIVE_RECEIVER]);
    expect(receiversFor('live', 'event')).toEqual([]);
    expect(receiversFor(LIVE_LAKE_MODE, 'event')).toEqual([LAKE_RECEIVER]);
    expect(receiversFor(LIVE_LAKE_MODE, 'intent')).toEqual([LIVE_RECEIVER]);
    expect(receiversFor(undefined, 'intent')).toBeUndefined();
    expect(receiversFor(null, 'event')).toBeUndefined();
    // A scope hands its events off only where they are owed something.
    expect(eventsOwed({ mode: 'live' })).toBe(false);
    expect(eventsOwed({ mode: 'live', lake: true })).toBe(true);
    expect(eventsOwed({ mode: 'live', relay: true })).toBe(true);
    expect(eventsOwed({})).toBe(true);
  });

  it('reads a control plane from before that says shadow as off, and owes what a scope from before hands off in shadow nothing', async () => {
    expect(deliveryModeOf('live')).toBe('live');
    expect(deliveryModeOf('shadow')).toBe('off');
    expect(deliveryModeOf('off')).toBe('off');
    expect(deliveryModeOf('on')).toBeUndefined();
    expect(receiversFor('shadow', 'intent')).toEqual([]);
    const { sql } = open();
    const b = liveBroker(sql);
    const i = intent();
    b.store.accept([i], NOW, { mode: 'shadow' } as unknown as HandOffOptions);
    expect(owed(sql, i.id)).toEqual([]);
    await b.pass();
    expect(b.live).toEqual([]);
  });

  it('drops what a store from before still owed the recorder, so its message settles or is held, and keeps every other delivery', async () => {
    const { sql } = open();
    const b = liveBroker(sql);
    const i = intent();
    const e = event();
    b.store.accept([i, e], NOW, { mode: 'live' });
    // What a store from before left: the recorder owed both, the event pending, the intent a dead letter.
    sql.run("INSERT INTO broker_deliveries (message_id, receiver, state, next_at) VALUES (?, 'shadow', 'pending', ?)", e.id, NOW);
    sql.run("INSERT INTO broker_deliveries (message_id, receiver, state, dead_at) VALUES (?, 'shadow', 'dead', ?)", i.id, NOW);
    liveBroker(sql);
    expect(owed(sql, i.id)).toEqual([LIVE_RECEIVER]);
    // The event was the recorder's alone: held again, owed nothing, until the held prune drops it.
    expect(owed(sql, e.id)).toEqual([]);
    await b.pass();
    expect(b.live.map((m) => m.id)).toEqual([i.id]);
  });
});

describe('what the recorder left', () => {
  it('is pruned on its retention, and wakes the broker for the oldest until none is left', () => {
    const { sql } = open();
    new BrokerStore(sql, { subscriptions: [], now: () => NOW });
    sql.run(
      `INSERT INTO broker_shadow_records (message_id, kind, tenant_id, scope_id, type, committed_at, received_at, recorded_at)
       VALUES ('m1', 'event', ?, ?, 'todo.created', ?, ?, ?)`,
      T, S, AT, NOW, NOW,
    );
    const left = new ShadowLeftovers(sql);
    const due = left.nextWakeAt()!;
    expect(due).toBeGreaterThan(NOW);
    left.prune(due - 1);
    expect(left.nextWakeAt()).toBe(due);
    left.prune(due);
    expect(left.nextWakeAt()).toBeNull();
  });
});

describe('the live receiver', () => {
  const states = (...seq: ('pending' | 'settled' | 'absent')[]) => {
    let i = 0;
    return async () => seq[Math.min(i++, seq.length - 1)]!;
  };

  it('asks for nothing when the intent is already settled, and settles once the drain it asked for settled it', async () => {
    const drives: string[] = [];
    const quiet = liveIntentReceiver({ state: states('settled'), drive: async (m) => (drives.push(m.id), 'driven'), sleep: async () => {} });
    await quiet.deliver(intent());
    expect(drives).toEqual([]);
    const asked = liveIntentReceiver({ state: states('pending', 'pending', 'settled'), drive: async (m) => (drives.push(m.id), 'driven'), sleep: async () => {} });
    const i = intent();
    await asked.deliver(i);
    expect(drives).toEqual([i.id]);
  });

  it('fails the attempt, for the broker to retry, while the intent stays pending; settles at once when the tenant is not live', async () => {
    const stuck = liveIntentReceiver({ state: states('pending'), drive: async () => 'driven', sleep: async () => {} });
    await expect(stuck.deliver(intent())).rejects.toBeInstanceOf(DeliveryFailure);
    let looks = 0;
    const handedBack = liveIntentReceiver({ state: async () => (looks++, 'pending'), drive: async () => 'not-live', sleep: async () => {} });
    await handedBack.deliver(intent());
    expect(looks).toBe(1);
  });

  it('counts a pending intent as handed over when the platform comes back for it, after looking whether it settled', async () => {
    let looks = 0;
    const kept = liveIntentReceiver({ state: async () => (looks++, 'pending'), drive: async () => 'kept', sleep: async () => {}, settleWaitsMs: [1, 1] });
    await kept.deliver(intent());
    expect(looks).toBe(3);
  });
});
