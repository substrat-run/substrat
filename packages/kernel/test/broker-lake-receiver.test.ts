/**
 * A6 (#3472) at the store both adapters share: which messages the lake is owed by the handoff that
 * carried them, and what the lake receiver does with one. K-74's relay rides on the same stored
 * modes, so which messages the relay is owed is held here too. The contract suite
 * (`broker-lake-suite.ts`) drives the same through a real scope on each adapter.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { eventLakeStateOf, LAKE_RECEIVER, lakeEventReceiver, LIVE_LAKE_MODE, type EventLakeState } from '../src/broker-lake-receiver.js';
import {
  LIVE_LAKE_RELAY_MODE,
  LIVE_RECEIVER,
  LIVE_RELAY_MODE,
  RELAY_SUBSCRIPTION,
  receiversFor,
  SHADOW_RECEIVER,
  storedHandoffMode,
} from '../src/broker-shadow.js';
import { BrokerStore, messagesOf, runDeliveryPass, type BrokerMessage, type BrokerSql } from '../src/delivery-broker.js';
import { DeliveryFailure } from '../src/delivery-policy.js';
import { ulid } from '../src/ulid.js';

const T = 'tenant-a';
const S = 'scope-a';
const AT = '2026-12-02T10:00:00.000Z';
const NOW = Date.parse(AT);

const open = (): BrokerSql => {
  const db = new DatabaseSync(':memory:');
  return {
    run: (q, ...p) => void db.prepare(q).run(...(p as never[])),
    all: <R>(q: string, ...p: unknown[]) => db.prepare(q).all(...(p as never[])) as R[],
    transaction: <R>(fn: () => R): R => {
      db.exec('SAVEPOINT sp');
      try {
        const out = fn();
        db.exec('RELEASE sp');
        return out;
      } catch (err) {
        db.exec('ROLLBACK TO sp');
        db.exec('RELEASE sp');
        throw err;
      }
    },
  };
};

const event = (id = ulid()): BrokerMessage =>
  messagesOf('event', [{ id, type: 'todo.created', occurred_at: AT, payload: '{"title":"x"}' }], { tenantId: T, scopeId: S })[0]!;
const intent = (id = ulid()): BrokerMessage =>
  messagesOf('intent', [{ id, kind: 'provision-sibling', payload: '{}', requested_at: AT }], { tenantId: T, scopeId: S })[0]!;

const owed = (sql: BrokerSql, id: string) =>
  sql.all<{ receiver: string }>('SELECT receiver FROM broker_deliveries WHERE message_id = ? ORDER BY receiver', id).map((r) => r.receiver);

/** The platform's broker with the lake: the recorder, the live receiver and the lake. */
const lakeStore = (sql: BrokerSql) =>
  new BrokerStore(sql, { subscriptions: [{ name: SHADOW_RECEIVER }, { name: LIVE_RECEIVER }, { name: LAKE_RECEIVER }], now: () => NOW });

describe('what the lake is owed', () => {
  it('owes the lake only events handed off live with the lake on, and never an intent', () => {
    expect(storedHandoffMode({ mode: 'live', lake: true })).toBe(LIVE_LAKE_MODE);
    // The lake is ignored outside live: an event handed off in shadow never reaches it.
    expect(storedHandoffMode({ mode: 'shadow', lake: true })).toBe('shadow');
    expect(storedHandoffMode({ mode: 'live' })).toBe('live');
    expect(storedHandoffMode({})).toBeNull();
    expect(receiversFor(LIVE_LAKE_MODE, 'event')).toEqual([SHADOW_RECEIVER, LAKE_RECEIVER]);
    expect(receiversFor(LIVE_LAKE_MODE, 'intent')).toEqual([SHADOW_RECEIVER, LIVE_RECEIVER]);
    expect(receiversFor('live', 'event')).toEqual([SHADOW_RECEIVER]);

    const sql = open();
    const store = lakeStore(sql);
    const [lake, liveOnly, shadow, raised] = [event(), event(), event(), intent()];
    store.accept([lake, raised], NOW, { mode: 'live', lake: true });
    store.accept([liveOnly], NOW, { mode: 'live' });
    store.accept([shadow], NOW, { mode: 'shadow', lake: true });
    expect(owed(sql, lake.id)).toEqual([LAKE_RECEIVER, SHADOW_RECEIVER]);
    expect(owed(sql, raised.id)).toEqual([LIVE_RECEIVER, SHADOW_RECEIVER]);
    expect(owed(sql, liveOnly.id)).toEqual([SHADOW_RECEIVER]);
    expect(owed(sql, shadow.id)).toEqual([SHADOW_RECEIVER]);
    // Handed off again with the lake, a message keeps what it was first owed.
    store.accept([liveOnly], NOW, { mode: 'live', lake: true });
    expect(owed(sql, liveOnly.id)).toEqual([SHADOW_RECEIVER]);
  });

  it('owes a message held before its receivers existed only what its handoff named', () => {
    const sql = open();
    const held = event();
    new BrokerStore(sql, { subscriptions: [], now: () => NOW }).accept([held], NOW, { mode: 'live', lake: true });
    lakeStore(sql);
    expect(owed(sql, held.id)).toEqual([LAKE_RECEIVER, SHADOW_RECEIVER]);
  });
});

describe('what the relay is owed', () => {
  it('owes the relay only events handed off live with the relay on, beside the lake or not', () => {
    expect(storedHandoffMode({ mode: 'live', relay: true })).toBe(LIVE_RELAY_MODE);
    expect(storedHandoffMode({ mode: 'live', lake: true, relay: true })).toBe(LIVE_LAKE_RELAY_MODE);
    expect(storedHandoffMode({ mode: 'shadow', lake: true, relay: true })).toBe('shadow');
    expect(receiversFor(LIVE_LAKE_RELAY_MODE, 'intent')).toEqual([SHADOW_RECEIVER, LIVE_RECEIVER]);

    const sql = open();
    const subscriptions = [SHADOW_RECEIVER, LIVE_RECEIVER, LAKE_RECEIVER, RELAY_SUBSCRIPTION].map((name) => ({ name }));
    // A message held before the broker had a relay: owed it once the relay is registered.
    const held = event();
    new BrokerStore(sql, { subscriptions: [], now: () => NOW }).accept([held], NOW, { mode: 'live', relay: true });
    const store = new BrokerStore(sql, { subscriptions, now: () => NOW });
    expect(owed(sql, held.id)).toEqual([RELAY_SUBSCRIPTION, SHADOW_RECEIVER]);

    const [both, liveOnly, shadow, raised] = [event(), event(), event(), intent()];
    store.accept([both, raised], NOW, { mode: 'live', lake: true, relay: true });
    store.accept([liveOnly], NOW, { mode: 'live' });
    store.accept([shadow], NOW, { mode: 'shadow', relay: true });
    expect(owed(sql, both.id)).toEqual([LAKE_RECEIVER, RELAY_SUBSCRIPTION, SHADOW_RECEIVER]);
    expect(owed(sql, raised.id)).toEqual([LIVE_RECEIVER, SHADOW_RECEIVER]);
    expect(owed(sql, liveOnly.id)).toEqual([SHADOW_RECEIVER]);
    expect(owed(sql, shadow.id)).toEqual([SHADOW_RECEIVER]);
  });
});

describe('the lake receiver', () => {
  const states = (...seq: EventLakeState[]) => {
    let i = 0;
    return async () => seq[Math.min(i++, seq.length - 1)]!;
  };

  it('reads its scope’s stamp: none is unshipped, a stamp is shipped, no row is absent', () => {
    expect(eventLakeStateOf([{ drained_at: null }])).toBe('unshipped');
    expect(eventLakeStateOf([{ drained_at: AT }])).toBe('shipped');
    expect(eventLakeStateOf([])).toBe('absent');
  });

  it('asks for nothing when the drain shipped the event first, and is delivered once the ship it asked for is stamped', async () => {
    const asks: string[] = [];
    const ship = async (m: BrokerMessage) => (asks.push(m.id), 'shipping' as const);
    const shipped = event();
    await lakeEventReceiver({ state: states('shipped'), ship, sleep: async () => {} }).deliver(shipped);
    await lakeEventReceiver({ state: states('absent'), ship, sleep: async () => {} }).deliver(event());
    expect(asks).toEqual([]);
    const fresh = event();
    await lakeEventReceiver({ state: states('unshipped', 'unshipped', 'shipped'), ship, sleep: async () => {} }).deliver(fresh);
    expect(asks).toEqual([fresh.id]);
    // An intent is never the lake's.
    await lakeEventReceiver({ state: states('unshipped'), ship, sleep: async () => {} }).deliver(intent());
    expect(asks).toEqual([fresh.id]);
  });

  it('fails the attempt for the broker to retry while the ship is not stamped, and hands the event to the drain when the lake is not the broker’s', async () => {
    const stuck = lakeEventReceiver({ state: states('unshipped'), ship: async () => 'shipping', sleep: async () => {} });
    const failure = await stuck.deliver(event()).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(DeliveryFailure);
    expect((failure as DeliveryFailure).status).toBe(503);
    let looks = 0;
    const handedBack = lakeEventReceiver({ state: async () => (looks++, 'unshipped'), ship: async () => 'not-owned', sleep: async () => {} });
    await expect(handedBack.deliver(event())).resolves.toBeUndefined();
    expect(looks).toBe(1);
  });

  it('through the store: a failed ask is retried, and the event is shipped by one ask in the end', async () => {
    const sql = open();
    let now = NOW;
    const store = new BrokerStore(sql, { subscriptions: [{ name: SHADOW_RECEIVER }, { name: LAKE_RECEIVER }], now: () => now, random: () => 0 });
    const m = event();
    store.accept([m], now, { mode: 'live', lake: true });
    const stamped = new Set<string>();
    let asks = 0;
    let down = true;
    const lake = lakeEventReceiver({
      state: async (x) => (stamped.has(x.id) ? 'shipped' : 'unshipped'),
      ship: async (x) => {
        asks += 1;
        if (down) throw new DeliveryFailure('the control plane is away', { status: 503 });
        stamped.add(x.id);
        return 'shipping';
      },
      sleep: async () => {},
    });
    const receivers = { [SHADOW_RECEIVER]: { deliver: async () => {} }, [LAKE_RECEIVER]: lake };
    const first = await runDeliveryPass(store, receivers, () => now);
    expect(first.failed).toBe(1);
    down = false;
    now = first.nextAt!;
    const second = await runDeliveryPass(store, receivers, () => now);
    expect(second.delivered).toBe(1);
    expect(asks).toBe(2);
    expect([...stamped]).toEqual([m.id]);
    // Nothing is left for it: a later pass asks nothing again.
    now += 60_000;
    await runDeliveryPass(store, receivers, () => now);
    expect(asks).toBe(2);
  });
});
