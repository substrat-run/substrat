/**
 * #3471 (A5) at the store both adapters share: which receivers a message is owed by the mode it was
 * handed off under, the recorder, the comparison and the live receiver. The contract suite
 * (`broker-shadow-suite.ts`) drives the same through a real scope on each adapter.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  compareDeliveries,
  compareKind,
  LIVE_RECEIVER,
  liveIntentReceiver,
  receiversFor,
  SHADOW_RECEIVER,
  ShadowRecorder,
  type DeliveryWitness,
  type ShadowRecord,
} from '../src/broker-shadow.js';
import { BrokerStore, messagesOf, runDeliveryPass, type BrokerMessage, type BrokerSql, type DeliveryReceiver } from '../src/delivery-broker.js';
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

/** A broker as the supplied one is: the recorder and a live receiver that records every call. */
function shadowBroker(sql: BrokerSql, opts: { clock?: () => number } = {}) {
  const now = opts.clock ?? (() => NOW);
  const store = new BrokerStore(sql, { subscriptions: [{ name: SHADOW_RECEIVER }, { name: LIVE_RECEIVER }], now });
  const recorder = new ShadowRecorder(sql);
  const live: BrokerMessage[] = [];
  const receivers: Record<string, DeliveryReceiver> = {
    [SHADOW_RECEIVER]: recorder.receiver(now),
    [LIVE_RECEIVER]: { deliver: async (m) => void live.push(m) },
  };
  return { store, recorder, live, pass: () => runDeliveryPass(store, receivers, now) };
}

const owed = (sql: BrokerSql, id: string) =>
  sql.all<{ receiver: string }>('SELECT receiver FROM broker_deliveries WHERE message_id = ? ORDER BY receiver', id).map((r) => r.receiver);

describe('receivers by handoff mode', () => {
  it('owes the recorder alone in shadow, the live receiver only intents handed off live, and every receiver with no mode', () => {
    expect(receiversFor('shadow', 'intent')).toEqual([SHADOW_RECEIVER]);
    expect(receiversFor('shadow', 'event')).toEqual([SHADOW_RECEIVER]);
    expect(receiversFor('live', 'intent')).toEqual([SHADOW_RECEIVER, LIVE_RECEIVER]);
    expect(receiversFor('live', 'event')).toEqual([SHADOW_RECEIVER]);
    expect(receiversFor(undefined, 'intent')).toBeUndefined();
    expect(receiversFor(null, 'event')).toBeUndefined();
  });

  it('in shadow, delivers nothing to the real receiver: the intent is recorded, without its body, and nothing else', async () => {
    const { sql, db } = open();
    const b = shadowBroker(sql);
    const i = intent();
    const e = event();
    b.store.accept([i, e], NOW, { mode: 'shadow' });
    expect(owed(sql, i.id)).toEqual([SHADOW_RECEIVER]);
    const pass = await b.pass();
    expect(pass.delivered).toBe(2);
    expect(b.live).toEqual([]);
    const records = db.prepare('SELECT * FROM broker_shadow_records ORDER BY message_id').all() as Record<string, unknown>[];
    expect(records.map((r) => r.message_id).sort()).toEqual([i.id, e.id].sort());
    // Ids, types and times: the record never holds the message's body.
    for (const r of records) expect(Object.keys(r).sort()).toEqual(['committed_at', 'kind', 'message_id', 'received_at', 'recorded_at', 'scope_id', 'tenant_id', 'type']);
    expect(JSON.stringify(records)).not.toContain('someone');
  });

  it('live, owes intents to the real receiver too, and events still to the recorder alone', async () => {
    const { sql } = open();
    const b = shadowBroker(sql);
    const i = intent();
    const e = event();
    b.store.accept([i, e], NOW, { mode: 'live' });
    expect(owed(sql, i.id)).toEqual([LIVE_RECEIVER, SHADOW_RECEIVER]);
    expect(owed(sql, e.id)).toEqual([SHADOW_RECEIVER]);
    await b.pass();
    expect(b.live.map((m) => m.id)).toEqual([i.id]);
  });

  it('keeps the receivers a message was first owed when it is handed off again under another mode', async () => {
    const { sql } = open();
    const b = shadowBroker(sql);
    const shadowed = intent();
    const livened = intent();
    b.store.accept([shadowed], NOW, { mode: 'shadow' });
    b.store.accept([livened], NOW, { mode: 'live' });
    // The cut-over and the cut-back, each repeating a handoff whose acknowledgement was lost.
    b.store.accept([shadowed], NOW, { mode: 'live' });
    b.store.accept([livened], NOW, { mode: 'shadow' });
    expect(owed(sql, shadowed.id)).toEqual([SHADOW_RECEIVER]);
    expect(owed(sql, livened.id)).toEqual([LIVE_RECEIVER, SHADOW_RECEIVER]);
    await b.pass();
    await b.pass();
    expect(b.live.map((m) => m.id)).toEqual([livened.id]);
  });

  it('owes a message held in shadow, once receivers appear, to the recorder alone', async () => {
    const { sql } = open();
    const holding = new BrokerStore(sql, { subscriptions: [], now: () => NOW });
    const i = intent();
    holding.accept([i], NOW, { mode: 'shadow' });
    expect(owed(sql, i.id)).toEqual([]);
    const b = shadowBroker(sql);
    expect(owed(sql, i.id)).toEqual([SHADOW_RECEIVER]);
    await b.pass();
    expect(b.live).toEqual([]);
  });
});

describe('the recorder', () => {
  it('keeps a record its retention and arms for it, then drops it; a window stays', async () => {
    const { sql } = open();
    let now = NOW;
    const b = shadowBroker(sql, { clock: () => now });
    b.recorder.start(T, S, { event: '' }, now);
    b.store.accept([event()], now, { mode: 'shadow' });
    await b.pass();
    expect(b.recorder.nextWakeAt()).toBe(NOW + 8 * 24 * 60 * 60_000);
    now = b.recorder.nextWakeAt()!;
    b.recorder.prune(now);
    expect(sql.all('SELECT 1 FROM broker_shadow_records')).toEqual([]);
    expect(b.recorder.nextWakeAt()).toBeNull();
    expect(b.recorder.scopes(10).map((s) => s.scopeId)).toEqual([S]);
  });
});

const record = (id: string, kind: 'event' | 'intent', recordedAfterMs: number): ShadowRecord => ({
  id, kind, tenantId: T, scopeId: S, type: 't', committedAt: AT, receivedAt: NOW, recordedAt: NOW + recordedAfterMs,
});
const witness = (id: string, kind: 'event' | 'intent', deliveredAfterMs: number | null): DeliveryWitness => ({
  id, kind, committedAt: AT, deliveredAt: deliveredAfterMs === null ? null : new Date(NOW + deliveredAfterMs).toISOString(),
});

describe('the comparison', () => {
  it('counts both, either side alone and neither, names the differences, and times each side from the commit', () => {
    const [a, b, c, d, e] = ['01A', '01B', '01C', '01D', '01E'];
    const out = compareKind(
      [record(a, 'intent', 100), record(b, 'intent', 300), record(c, 'intent', 200)],
      [witness(a, 'intent', 2_000), witness(b, 'intent', null), witness(d, 'intent', 4_000), witness(e, 'intent', null)],
    );
    expect(out).toMatchObject({ compared: 5, both: 1, brokerOnly: 2, drainOnly: 1, neither: 1, brokerOnlyIds: [b, c], drainOnlyIds: [d] });
    expect(out.latencyMs.broker).toEqual({ n: 3, p50: 200, p95: 300, max: 300 });
    expect(out.latencyMs.drain).toEqual({ n: 2, p50: 2_000, p95: 4_000, max: 4_000 });
  });

  it('compares each scope inside its window, names a scope whose witness failed, and pages past a full read', async () => {
    const { sql } = open();
    const now = NOW + 60 * 60_000;
    const b = shadowBroker(sql, { clock: () => now });
    const before = ulid();
    const old = intent(before);
    // Committed before the scope's window started: not compared on either side.
    const ids = [ulid(), ulid(), ulid()];
    b.recorder.start(T, S, { intent: before, event: '' }, NOW);
    b.recorder.start(T, 'scope-b', {}, NOW);
    b.store.accept([old, ...ids.map((id) => intent(id))], NOW, { mode: 'shadow' });
    await b.pass();
    const witnesses: Record<string, DeliveryWitness[]> = {
      [S]: [witness(ids[0]!, 'intent', 1_000), witness(ids[1]!, 'intent', 1_000)],
    };
    const read = async (scope: { scopeId: string }) => {
      if (!(scope.scopeId in witnesses)) throw new Error('scope unreachable');
      return witnesses[scope.scopeId]!;
    };
    const out = await compareDeliveries(b.recorder, read, { tenantId: T, app: 'todo' }, { now });
    expect(out.unread).toEqual([{ scopeId: 'scope-b', error: 'scope unreachable' }]);
    expect(out.intent).toMatchObject({ compared: 3, both: 2, brokerOnly: 1, brokerOnlyIds: [ids[2]] });
    expect(out.truncated).toBe(false);
    // A read of two per scope stops where the shorter side stopped, so its boundary is no difference.
    const paged = await compareDeliveries(b.recorder, read, { tenantId: T, app: 'todo' }, { now, perScope: 2, scopes: 1 });
    expect(paged).toMatchObject({ truncated: true, scopes: 1, nextCursor: S });
    expect(paged.intent).toMatchObject({ compared: 2, both: 2, brokerOnly: 0 });
  });

  it('leaves out what is younger than the grace: it is in flight on one side or both', async () => {
    const { sql } = open();
    const b = shadowBroker(sql);
    b.recorder.start(T, S, {}, NOW);
    b.store.accept([intent()], NOW, { mode: 'shadow' });
    await b.pass();
    const out = await compareDeliveries(b.recorder, async () => [], { tenantId: T, app: 'todo' }, { now: NOW + 60_000 });
    expect(out.intent.compared).toBe(0);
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
});
