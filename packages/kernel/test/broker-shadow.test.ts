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
  comparisonSince,
  LIVE_RECEIVER,
  liveIntentReceiver,
  receiversFor,
  SHADOW_RECEIVER,
  ShadowRecorder,
  type DeliveryWitness,
  type ShadowRecord,
  type ShadowScope,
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
    expect(out).not.toHaveProperty('onlyMessageId');
  });

  it('names the compared message when the latency belongs to a single event', () => {
    const id = '01A';
    expect(compareKind([record(id, 'event', 100)], [witness(id, 'event', 2_000)])).toMatchObject({
      compared: 1, onlyMessageId: id, both: 1, latencyMs: { drain: { n: 1, max: 2_000 } },
    });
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

describe('the comparison of one scope and batch window (#3684)', () => {
  const LATER = '2026-11-28T10:10:00.000Z';
  const now = Date.parse(LATER) + 60 * 60_000;
  const intentAt = (at: string, scope = S, id = ulid()): BrokerMessage =>
    messagesOf('intent', [{ id, kind: 'send-email', payload: '{}', requested_at: at }], { tenantId: T, scopeId: scope })[0]!;

  /**
   * Two scopes, each with two intents committed at AT and three at LATER, all recorded at `now`;
   * the drain delivered every one a second after its commit. The witness reads as a scope's do:
   * `since` and `before` applied, then the limit. Every read is logged.
   */
  const trial = async () => {
    const { sql } = open();
    const b = shadowBroker(sql, { clock: () => now });
    const committed = new Map<string, string>();
    const of: Record<string, BrokerMessage[]> = {};
    for (const scope of [S, 'scope-b']) {
      b.recorder.start(T, scope, {}, NOW);
      of[scope] = [AT, AT, LATER, LATER, LATER].map((at) => intentAt(at, scope));
      for (const m of of[scope]!) committed.set(m.id, m.committedAt);
      b.store.accept(of[scope]!, NOW, { mode: 'shadow' });
    }
    await b.pass();
    const reads: { scopeId: string; since?: string }[] = [];
    const read = async (scope: ShadowScope, before: string, limit: number, since?: string): Promise<DeliveryWitness[]> => {
      reads.push({ scopeId: scope.scopeId, ...(since === undefined ? {} : { since }) });
      return of[scope.scopeId]!
        .filter((m) => m.committedAt < before && (since === undefined || m.committedAt >= since))
        .sort((x, y) => (x.id < y.id ? -1 : 1))
        .slice(0, limit)
        .map((m) => ({ id: m.id, kind: 'intent', committedAt: m.committedAt, deliveredAt: new Date(Date.parse(m.committedAt) + 1_000).toISOString() }));
    };
    return { b, of, read, reads };
  };
  const ids = { tenantId: T, app: 'todo' };

  it('compares one scope and its new batch alone, before either side’s limit, and says so', async () => {
    const { b, of, read, reads } = await trial();
    const batch = of[S]!.slice(2).map((m) => m.id);
    const out = await compareDeliveries(b.recorder, read, ids, { now, scopeId: S, since: '2026-11-28T11:10:00+01:00', perScope: 3 });
    // The other scope is not read at all, and the bound reaches the witness as an instant.
    expect(reads).toEqual([{ scopeId: S, since: LATER }]);
    expect(out).toMatchObject({ scopes: 1, unread: [], nextCursor: null, filter: { scopeId: S, since: LATER } });
    // A limit of three holds the whole batch: the earlier intents never took a place in either read.
    expect(out.intent).toMatchObject({ compared: 3, both: 3, brokerOnly: 0, drainOnly: 0 });
    expect(out.truncated).toBe(true);
    expect([...batch].sort()).toEqual(batch);
    // Percentiles of the batch alone: every one was recorded `now`, ten minutes nearer its commit than the earlier two.
    expect(out.intent.latencyMs.broker).toEqual({ n: 3, p50: now - Date.parse(LATER), p95: now - Date.parse(LATER), max: now - Date.parse(LATER) });
    expect(out.intent.latencyMs.drain).toEqual({ n: 3, p50: 1_000, p95: 1_000, max: 1_000 });
  });

  it('pages over scopes with the bound on every page, and keeps the unfiltered answer as it was', async () => {
    const { b, read, reads } = await trial();
    const first = await compareDeliveries(b.recorder, read, ids, { now, since: LATER, scopes: 1 });
    expect(first).toMatchObject({ scopes: 1, nextCursor: S, filter: { since: LATER } });
    expect(first.intent.compared).toBe(3);
    const second = await compareDeliveries(b.recorder, read, ids, { now, since: LATER, scopes: 1, cursor: first.nextCursor! });
    expect(second).toMatchObject({ scopes: 1, nextCursor: null, filter: { since: LATER } });
    expect(second.intent.compared).toBe(3);
    expect(reads).toEqual([{ scopeId: S, since: LATER }, { scopeId: 'scope-b', since: LATER }]);

    const all = await compareDeliveries(b.recorder, read, ids, { now });
    expect(all).not.toHaveProperty('filter');
    expect(all.intent.compared).toBe(10);
  });

  it('compares nothing for a scope it holds no window for, and names one whose witness failed', async () => {
    const { b, read } = await trial();
    const none = await compareDeliveries(b.recorder, read, ids, { now, scopeId: 'scope-unknown' });
    expect(none).toMatchObject({ scopes: 0, unread: [], truncated: false, nextCursor: null, filter: { scopeId: 'scope-unknown' } });
    expect(none.intent.compared).toBe(0);
    expect(none.event.compared).toBe(0);

    const failing = async () => {
      throw new Error('scope unreachable');
    };
    const unread = await compareDeliveries(b.recorder, failing, ids, { now, scopeId: S, since: LATER });
    expect(unread).toMatchObject({ scopes: 0, unread: [{ scopeId: S, error: 'scope unreachable' }], filter: { scopeId: S, since: LATER } });
    expect(unread.intent.compared).toBe(0);
  });

  it('never counts a witness the bound excludes, and refuses a cursor with a scope or a bound that is no instant', async () => {
    const { b, of } = await trial();
    // A witness that ignored the bound: what it answered from before it is not counted.
    const ignoring = async (scope: ShadowScope) =>
      of[scope.scopeId]!.map((m) => ({ id: m.id, kind: 'intent' as const, committedAt: m.committedAt, deliveredAt: LATER }));
    const out = await compareDeliveries(b.recorder, ignoring, ids, { now, scopeId: S, since: LATER });
    expect(out.intent).toMatchObject({ compared: 3, both: 3, drainOnly: 0 });

    await expect(compareDeliveries(b.recorder, ignoring, ids, { now, scopeId: S, cursor: S })).rejects.toThrow(/no cursor/);
    await expect(compareDeliveries(b.recorder, ignoring, ids, { now, since: 'yesterday' })).rejects.toThrow(/ISO 8601/);
    expect([comparisonSince('2026-11-28'), comparisonSince('2026-11-28T10:00:00'), comparisonSince('2026-13-40T10:00:00Z')]).toEqual([null, null, null]);
    expect(comparisonSince('2026-11-28T10:00Z')).toBe('2026-11-28T10:00:00.000Z');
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
