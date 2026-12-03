/**
 * #3472: the broker's own delivery events for the lake's delivery stream (`broker-delivery-events.ts`):
 * off unless the store is opened with them, one row per decision in that decision's transaction, and a
 * ship that drops only what the stream took. At the store both adapters share; the Durable Object's
 * binding is its own test.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  BROKER_DELIVERY_EVENT_MAX_MS,
  type BrokerDeliveryEventRecord,
  type BrokerDeliveryEventSink,
} from '../src/broker-delivery-events.js';
import { BrokerStore, messagesOf, type BrokerSql } from '../src/delivery-broker.js';
import { classifyFailure, DeliveryFailure } from '../src/delivery-policy.js';
import { ulid } from '../src/ulid.js';

const T = 'tenant-a';
const S = 'scope-a';
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-02T10:00:00.000Z');

const open = (): BrokerSql => {
  const db = new DatabaseSync(':memory:');
  let depth = 0;
  return {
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
  };
};

const messages = (n: number) =>
  messagesOf(
    'event',
    Array.from({ length: n }, () => ({ id: ulid(), type: 'thing.happened', payload: '{"secret":"x"}', occurred_at: '2026-12-02T09:59:00.000Z', invocation_id: 'inv-1' })),
    { tenantId: T, scopeId: S },
    { invocationId: 'inv-1', traceId: '0af7651916cd43dd8448eb211c80319c' },
  );

/** One receiver, `hook`: three attempts, paused after two failures in a row, dead letters kept a day. */
const store = (sql: BrokerSql, deliveryEvents: boolean) =>
  new BrokerStore(sql, {
    subscriptions: [{ name: 'hook', policy: { attempts: 3 } }],
    timing: { pauseAfterFailures: 2, pauseMs: 1_000, deadLetterRetentionMs: DAY },
    random: () => 0,
    now: () => NOW,
    deliveryEvents,
  });

const recorder = () => {
  const shipped: BrokerDeliveryEventRecord[][] = [];
  let fail = false;
  const sink: BrokerDeliveryEventSink = {
    ship: async (records) => {
      if (fail) throw new Error('stream down');
      shipped.push(records);
    },
  };
  return { sink, shipped, failing: (on: boolean) => void (fail = on) };
};

/** Every decision the stream carries, in order: a retry, a slow-down, a pause and its end, dead letters resent, discarded and expired. */
const drive = (s: BrokerStore) => {
  const [a, b, c] = messages(3);
  s.accept([a!, b!, c!], NOW);
  const err = (status: number, extra: object = {}) => classifyFailure(new DeliveryFailure('no', { status, ...extra }));
  s.failed(a!.id, 'hook', err(503), NOW); // retry, attempt 1
  s.failed(b!.id, 'hook', err(429, { retryAfterMs: 2_000 }), NOW); // slow-down: nothing spent
  s.failed(a!.id, 'hook', err(503), NOW + 10); // the second failure in a row: paused, then retry 2
  s.delivered(b!.id, 'hook', NOW + 20); // landed: the pause ends
  s.failed(a!.id, 'hook', err(503), NOW + 30); // attempt 3 of 3: dead
  s.resend(a!.id, undefined, NOW + 40);
  s.failed(a!.id, 'hook', err(404), NOW + 50); // a refusal: dead at once
  s.discard(a!.id, undefined, NOW + 60);
  s.failed(c!.id, 'hook', err(410), NOW + 70); // dead, never resent ...
  s.prune(NOW + 70 + DAY + 1); // ... and expires
  return { a: a!, b: b!, c: c! };
};

describe("the broker's delivery events for the lake (#3472)", () => {
  it('records nothing unless the store is opened with them', async () => {
    const sql = open();
    const s = store(sql, false);
    drive(s);
    const { sink, shipped } = recorder();
    expect(s.nextDeliveryEventShipAt()).toBeNull();
    expect(await s.shipDeliveryEvents(sink, 'shop')).toBe(0);
    expect(shipped).toEqual([]);
    expect(sql.all('SELECT * FROM broker_delivery_events')).toEqual([]);
    // The counts are kept as before: the switch is the lake's, not the broker's.
    expect(s.counts().some((c) => c.outcome === 'dead')).toBe(true);
  });

  it('records each retry, pause and dead letter once, in order, with ids and numbers and no content', async () => {
    const sql = open();
    const s = store(sql, true);
    const { a, b, c } = drive(s);
    const { sink, shipped } = recorder();
    expect(await s.shipDeliveryEvents(sink, 'shop')).toBe(11);
    const records = shipped[0]!;
    expect(records.map((r) => [r.step, r.outcome, r.message_id, r.attempts, r.status])).toEqual([
      ['retry', 'scheduled', a.id, 1, 503],
      ['retry', 'slowed', b.id, 0, 429],
      ['pause-start', 'paused', a.id, 2, 503],
      ['retry', 'scheduled', a.id, 2, 503],
      ['pause-end', 'resumed', b.id, 0, null],
      ['dead-letter', 'dead', a.id, 3, 503],
      ['dead-letter', 'resent', a.id, 3, null],
      ['dead-letter', 'dead', a.id, 1, 404],
      ['dead-letter', 'discarded', a.id, 1, null],
      ['dead-letter', 'dead', c.id, 1, 410],
      ['dead-letter', 'expired', c.id, 1, null],
    ]);
    expect(records[1]!.wait_ms).toBe(2_000);
    expect(records[2]!.wait_ms).toBe(1_000);
    const first = records[0]!;
    const { bytes, ...rest } = first;
    expect(first).toEqual({
      seq: 1,
      at: NOW,
      tenant_id: T,
      app: 'shop',
      environment: null,
      scope_id: S,
      channel: 'event',
      receiver: 'hook',
      message_id: a.id,
      trace_id: '0af7651916cd43dd8448eb211c80319c',
      step: 'retry',
      outcome: 'scheduled',
      attempts: 1,
      status: 503,
      wait_ms: expect.any(Number),
      bytes: new TextEncoder().encode(JSON.stringify(rest)).length,
    });
    expect(JSON.stringify(records)).not.toContain('secret');
    expect(JSON.stringify(records)).not.toContain('thing.happened');
    // Every record is what the lake's delivery stream was created with: its fields exactly, each
    // required one present (`tools/lake-schema-emit.mjs`, from this store's own table).
    const schema = JSON.parse(
      readFileSync(new URL('../../../scripts/lake/broker-delivery-stream-schema.generated.json', import.meta.url), 'utf8'),
    ) as { fields: { name: string; required: boolean }[] };
    for (const r of records) {
      expect(Object.keys(r).sort()).toEqual(schema.fields.map((f) => f.name).sort());
      for (const f of schema.fields.filter((x) => x.required)) expect(r[f.name as keyof typeof r]).not.toBeNull();
    }
    expect(s.nextDeliveryEventShipAt()).toBeNull();
  });

  it('keeps what a failed ship carried, ships it once when the stream is back, and bounds what never ships', async () => {
    const sql = open();
    const s = store(sql, true);
    const [a, b] = messages(2);
    s.accept([a!, b!], NOW);
    s.failed(a!.id, 'hook', classifyFailure(new Error('timeout')), NOW);
    expect(s.nextDeliveryEventShipAt()).toBe(NOW);
    const { sink, shipped, failing } = recorder();
    failing(true);
    await expect(s.shipDeliveryEvents(sink, 'shop', 'staging')).rejects.toThrow('stream down');
    expect(sql.all('SELECT seq FROM broker_delivery_events')).toEqual([{ seq: 1 }]);
    failing(false);
    // One recorded while the ship is in flight waits for the next.
    const inFlight: BrokerDeliveryEventSink = {
      ship: async (records) => {
        s.failed(b!.id, 'hook', classifyFailure(new DeliveryFailure('gone', { status: 410 })), NOW + 5);
        await sink.ship(records);
      },
    };
    expect(await s.shipDeliveryEvents(inFlight, 'shop', 'staging')).toBe(1);
    expect(await s.shipDeliveryEvents(sink, 'shop', 'staging')).toBe(1);
    expect(shipped.map((batch) => batch.map((r) => [r.seq, r.message_id, r.environment]))).toEqual([
      [[1, a!.id, 'staging']],
      [[2, b!.id, 'staging']],
    ]);
    expect(await s.shipDeliveryEvents(sink, 'shop')).toBe(0);
    // A stream that stays down: a row never shipped is dropped at the bound.
    s.failed(a!.id, 'hook', classifyFailure(new Error('timeout')), NOW + 10);
    s.prune(NOW + 10 + BROKER_DELIVERY_EVENT_MAX_MS - 1);
    expect(s.nextDeliveryEventShipAt()).toBe(NOW + 10);
    s.prune(NOW + 11 + BROKER_DELIVERY_EVENT_MAX_MS);
    // What is left is what the prunes themselves recorded: b's dead letter expiring.
    expect(sql.all('SELECT step, outcome, message_id FROM broker_delivery_events')).toEqual([
      { step: 'dead-letter', outcome: 'expired', message_id: b!.id },
    ]);
    // The lake unbound: the broker records nothing more, and what it had left goes at the same bound,
    // which wakes even an idle broker (b's own rows are gone by then).
    const unbound = store(sql, false);
    sql.run('DELETE FROM broker_deliveries');
    sql.run('DELETE FROM broker_messages');
    const left = sql.all<{ at: string }>('SELECT at FROM broker_delivery_events')[0]!;
    expect(unbound.nextWakeAt()).toBe(Date.parse(left.at) + BROKER_DELIVERY_EVENT_MAX_MS + 1);
    unbound.prune(unbound.nextWakeAt()!);
    expect(sql.all('SELECT seq FROM broker_delivery_events')).toEqual([]);
    expect(unbound.nextWakeAt()).toBeNull();
  });
});
