/**
 * #3474 on the pure host: the shared telemetry suite over `InProcessDeliveryBroker`, and the kernel's
 * `BrokerTelemetry` over a real store — the published layout, what observing costs a handoff, a
 * repeated handoff, a sink that throws, and the seams #3470 calls.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import type { TenantId } from '@substrat-run/contracts';
import {
  contractTestBareOps,
  decodeBrokerDataPoint,
  deliveryBrokerTelemetryContractSuite,
  type WrittenDataPoint,
} from '@substrat-run/contract-tests';
import {
  BROKER_COUNT_SHIP_MS,
  BROKER_DATA_POINT_LAYOUT,
  BrokerStore,
  BrokerTelemetry,
  brokerDataPoint,
  handoffOutcome,
  traceIdOf,
  type BrokerLakeRow,
  type BrokerMessage,
  type BrokerPoint,
  type BrokerStateReport,
  type BrokerTelemetrySink,
  type DeliveryBroker,
} from '@substrat-run/kernel';
import { InProcessDeliveryBroker, SqliteScopeHost } from '../src/index.js';

/** A sink that writes what Analytics Engine would receive. */
const layoutSink = (written: WrittenDataPoint[]): BrokerTelemetrySink => ({
  point: (p) => void written.push(brokerDataPoint(p)),
  state: (s) => void written.push(brokerDataPoint(s)),
});

deliveryBrokerTelemetryContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-broker-telemetry-'));
  const written: WrittenDataPoint[] = [];
  const sink = layoutSink(written);
  let refusals = 0;
  let failures = 0;
  const brokers = new Map<string, InProcessDeliveryBroker>();
  const brokerOf = (tenant: string) => {
    let b = brokers.get(tenant);
    if (!b) {
      b = new InProcessDeliveryBroker({
        policy: { backoff: { initialMs: 0 }, jitter: 0 },
        receiver: {
          async deliver() {
            if (failures > 0) {
              failures--;
              throw new Error('receiver down');
            }
          },
        },
        telemetry: { sink, tenantId: tenant, app: 'broker-vertical' },
      });
      brokers.set(tenant, b);
    }
    return b;
  };
  const reached = (tenant: string): DeliveryBroker => ({
    handOff: async (messages) => {
      if (refusals > 0) {
        refusals--;
        throw new Error('broker unreachable');
      }
      return brokerOf(tenant).handOff(messages);
    },
    marks: (t, s) => brokerOf(tenant).marks(t, s),
    eraseSubject: (target) => brokerOf(tenant).eraseSubject(target),
  });
  const host = new SqliteScopeHost({
    dir,
    deliveryBroker: ({ tenantId: t }) => reached(t),
    brokerTelemetry: { sink, appOf: () => 'broker-vertical' },
  });
  for (const [name, handler] of Object.entries(contractTestBareOps)) host.defineOperation(name, handler);
  return {
    host,
    written: () => written,
    refuseHandoffs: (n) => void (refusals = n),
    failDeliveries: (n) => void (failures = n),
    retryHandoffs: (t, s) => host.retryHandoffs(t, s),
    deliverDue: async (t: TenantId) => void (await brokerOf(t).deliverDue()),
    brokerState: async (t) => brokerOf(t).state(),
    cleanup: async () => {
      await host.close();
      for (const b of brokers.values()) b.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

describe('BrokerTelemetry over a store (#3474)', () => {
  const ids = { tenantId: 'T1', app: 'app-a' };
  const message = (i: number, kind: 'event' | 'intent' = 'event'): BrokerMessage => ({
    id: `01J${String(i).padStart(23, '0')}`,
    kind,
    tenantId: 'T1',
    scopeId: 'S1',
    type: 'thing.happened',
    body: JSON.stringify({ secret: 'zz-content-marker' }),
    committedAt: '2026-11-28T10:00:00.000Z',
  });
  /** A store over a real database, counting the statements it runs. */
  const counted = () => {
    const db = new Database(':memory:');
    const count = { statements: 0 };
    const store = new BrokerStore(
      {
        run: (q, ...p) => void (count.statements++, db.prepare(q).run(...p)),
        all: <T>(q: string, ...p: unknown[]) => (count.statements++, db.prepare(q).all(...p) as T[]),
        transaction: (fn) => db.transaction(fn)(),
      },
      { subscriptions: [] },
    );
    count.statements = 0; // the DDL the store runs when it opens
    return { db, store, count };
  };
  const recorder = () => {
    const points: BrokerPoint[] = [];
    const states: BrokerStateReport[] = [];
    return { points, states, sink: { point: (p: BrokerPoint) => void points.push(p), state: (s: BrokerStateReport) => void states.push(s) } };
  };

  it('the layout is published: positions only grow', () => {
    expect(BROKER_DATA_POINT_LAYOUT.indexes.map((f) => f.name)).toEqual(['substrat.tenant.id']);
    expect(BROKER_DATA_POINT_LAYOUT.blobs.map((f) => `${f.ordinal}=${f.name}`)).toEqual([
      'blob1=substrat.vertical',
      'blob2=substrat.broker.step',
      'blob3=substrat.broker.outcome',
      'blob4=substrat.scope.id',
      'blob5=substrat.broker.receiver',
      'blob6=substrat.broker.channel',
      'blob7=trace.id',
      'blob8=substrat.message.id',
      // #3639: a named environment's broker; empty is production's.
      'blob9=substrat.environment',
    ]);
    expect(BROKER_DATA_POINT_LAYOUT.doubles.map((f) => `${f.ordinal}=${f.name}`)).toEqual([
      'double1=substrat.broker.messages',
      'double2=substrat.broker.duplicates',
      'double3=substrat.broker.duration',
      'double4=substrat.broker.age',
      'double5=substrat.broker.attempts',
      'double6=substrat.broker.wait',
      'double7=substrat.broker.queue.depth',
      'double8=substrat.broker.queue.oldest_age',
      'double9=substrat.broker.paused_receivers',
      'double10=substrat.broker.dead_letters',
    ]);
  });

  it('costs a warm handoff one primary-key read per 50 ids, and no aggregate read', () => {
    const batch = Array.from({ length: 100 }, (_, i) => message(i + 1, i % 2 ? 'intent' : 'event'));
    const plain = counted();
    plain.store.accept(batch, 2_000);

    const { db, store, count } = counted();
    const { sink, states } = recorder();
    const telemetry = new BrokerTelemetry(store, sink, ids);
    // The first receipt after a wake reads the state whole, once.
    const first = [message(0)];
    const held0 = telemetry.heldBefore(first);
    store.accept(first, 1_000);
    telemetry.received(first, held0, 1_000);
    count.statements = 0;
    const held = telemetry.heldBefore(batch);
    store.accept(batch, 2_000);
    telemetry.received(batch, held, 2_000);
    // Observing adds ceil(100 / 50) primary-key reads to what the accept runs; the state moves in memory.
    expect(plain.count.statements).toBeGreaterThanOrEqual(300);
    expect(count.statements).toBe(plain.count.statements + 2);
    expect(states.at(-1)).toMatchObject({ depth: 101, oldestAgeMs: 1_000 });
    db.close();
  });

  it('a repeated handoff is a receipt of duplicates, and moves no state', () => {
    const { db, store } = counted();
    const { sink, points, states } = recorder();
    const telemetry = new BrokerTelemetry(store, sink, ids);
    const batch = [message(1), message(2)];
    for (let round = 0; round < 2; round++) {
      const held = telemetry.heldBefore(batch);
      store.accept(batch, 1_000);
      telemetry.received(batch, held, 1_000);
    }
    expect(points.map((p) => [p.step, p.messages, p.duplicates])).toEqual([
      ['receipt', 2, 0],
      ['receipt', 2, 2],
    ]);
    expect(states.map((s) => s.depth)).toEqual([2]);
    // A batch repeating a new id stores one row, and the depth in memory moves by one.
    const repeated = [message(3), message(3)];
    const held = telemetry.heldBefore(repeated);
    store.accept(repeated, 1_000);
    telemetry.received(repeated, held, 1_000);
    expect(states.at(-1)?.depth).toBe(3);
    db.close();
  });

  it('a sink that throws drops the point and fails nothing', () => {
    const { db, store } = counted();
    const telemetry = new BrokerTelemetry(store, { point: () => { throw new Error('down'); }, state: () => { throw new Error('down'); } }, ids);
    const batch = [message(1)];
    expect(() => telemetry.received(batch, telemetry.heldBefore(batch), 1_000)).not.toThrow();
    telemetry.passObserver().attempted({ message: batch[0]!, receiver: 'r', attempts: 0 }, 'delivered', 1_000, 1_010);
    expect(telemetry.dropped).toBe(3);
    db.close();
  });

  it('reports a pause starting and ending, a dead letter, and the state a resend moves, with no content', async () => {
    let now = 0;
    let fail = true;
    const written: WrittenDataPoint[] = [];
    const broker = new InProcessDeliveryBroker({
      now: () => now,
      receiver: {
        async deliver() {
          if (fail) throw new Error('receiver down: zz-content-marker');
        },
      },
      policy: { attempts: 2, backoff: { initialMs: 0 }, jitter: 0 },
      timing: { pauseAfterFailures: 1, pauseMs: 1_000 },
      telemetry: { sink: layoutSink(written), ...ids },
    });
    const got = () => written.map(decodeBrokerDataPoint);
    const stepsOf = () => got().filter((p) => p['substrat.broker.step'] !== 'receipt').map((p) => `${p['substrat.broker.step']}:${p['substrat.broker.outcome']}`);

    await broker.handOff([message(1)]);
    await broker.deliverDue(); // fails, retried; the breaker opens at once
    now = 2_000;
    fail = false;
    await broker.deliverDue(); // the probe lands: the pause ends
    // The pause is a state change too: paused receivers 0 → 1 → 0.
    expect(stepsOf()).toEqual([
      'state:changed', 'retry:scheduled', 'pause-start:paused', 'state:changed', 'delivery:delivered', 'pause-end:resumed', 'state:changed',
    ]);
    expect(got().find((p) => p['substrat.broker.step'] === 'pause-end')).toMatchObject({ 'substrat.broker.duration': 2_000, 'substrat.broker.receiver': 'default' });
    // The retry waits for the pause, not its own zero backoff.
    expect(got().find((p) => p['substrat.broker.step'] === 'retry')).toMatchObject({ 'substrat.broker.wait': 1_000 });

    written.length = 0;
    fail = true;
    await broker.handOff([message(2)]);
    await broker.deliverDue(); // first failure: retried, paused again
    now = 4_000;
    await broker.deliverDue(); // the probe fails its last attempt: dead letter
    expect(stepsOf()).toEqual(['state:changed', 'retry:scheduled', 'pause-start:paused', 'state:changed', 'dead-letter:dead', 'state:changed']);
    expect(got().at(-1)).toMatchObject({ 'substrat.broker.dead_letters': 1, 'substrat.broker.paused_receivers': 1 });

    written.length = 0;
    expect(broker.resend(message(2).id)).toBe(1);
    expect(got().at(-1)).toMatchObject({ 'substrat.broker.step': 'state', 'substrat.broker.dead_letters': 0, 'substrat.broker.queue.depth': 1 });
    expect(JSON.stringify(written)).not.toMatch(/zz-content-marker|thing\.happened|receiver down/);
    broker.close();
  });

  it('reports a pause that ends after a wake, and does not report it starting twice', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-broker-wake-'));
    const file = join(dir, 'broker.db');
    let fail = true;
    const written: WrittenDataPoint[] = [];
    const open = (now: number) =>
      new InProcessDeliveryBroker({
        file,
        now: () => now,
        receiver: {
          async deliver() {
            if (fail) throw new Error('receiver down');
          },
        },
        policy: { backoff: { initialMs: 0 }, jitter: 0 },
        timing: { pauseAfterFailures: 1, pauseMs: 1_000 },
        telemetry: { sink: layoutSink(written), ...ids },
      });
    const before = open(0);
    await before.handOff([message(1)]);
    await before.deliverDue();
    before.close();
    // A new object over the same storage, as after a wake: the probe lands.
    fail = false;
    const after = open(2_000);
    await after.deliverDue();
    after.close();
    const pauses = written.map(decodeBrokerDataPoint).map((p) => p['substrat.broker.step']).filter((s) => String(s).startsWith('pause'));
    expect(pauses).toEqual(['pause-start', 'pause-end']);
    rmSync(dir, { recursive: true, force: true });
  });

  it("names a round's outcome by what was acknowledged, and reads the state whole when the probe is unknown", () => {
    const [a, b] = [message(1), message(2)];
    expect(handoffOutcome([a, b], { acked: [a.id, b.id] })).toBe('acked');
    // Only the later id: no mark moves, and still partial rather than a refusal.
    expect(handoffOutcome([a, b], { acked: [b.id] })).toBe('partial');
    expect(handoffOutcome([a, b], { acked: [] })).toBe('failed');

    const { db, store } = counted();
    const { sink, points, states } = recorder();
    const telemetry = new BrokerTelemetry(store, sink, ids);
    store.accept([a], 1_000);
    telemetry.received([a], new Set(), 1_000);
    store.accept([a], 1_000); // a repeat, its probe having failed
    telemetry.received([a], null, 1_000);
    expect(points.at(-1)).toMatchObject({ step: 'receipt', duplicates: 0 });
    expect(states.map((s) => s.depth)).toEqual([1]);
    db.close();
  });

  it('takes the trace id from a traceparent, and nothing else', () => {
    expect(traceIdOf('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01')).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(traceIdOf('garbage')).toBeNull();
    expect(traceIdOf(undefined)).toBeNull();
  });
});

describe('the in-process broker ships its exact counts to a lake (#3474)', () => {
  it('ships on a delivery pass once a ship is due, and keeps counting without a lake', async () => {
    let now = Date.parse('2026-11-28T10:00:00.000Z');
    const shipped: BrokerLakeRow[] = [];
    const message = (n: number): BrokerMessage => ({
      id: `01JD000000000000000000000${n}`, kind: 'event', tenantId: 'tenant-a', scopeId: 'scope-a', type: 't', body: '{}',
      committedAt: '2026-11-28T09:59:00.000Z',
    });
    const withLake = new InProcessDeliveryBroker({
      receiver: { deliver: async () => undefined },
      now: () => now,
      lake: { sink: { ship: async (rows) => void shipped.push(...rows) }, app: 'shop' },
    });
    const without = new InProcessDeliveryBroker({ receiver: { deliver: async () => undefined }, now: () => now });
    for (const b of [withLake, without]) {
      await b.handOff([message(1), message(2)]);
      await b.deliverDue();
    }
    expect(shipped).toEqual([]); // not due: the first change is under five minutes old
    now += BROKER_COUNT_SHIP_MS;
    await withLake.deliverDue();
    await without.deliverDue();
    expect(shipped.map((r) => [r.kind, JSON.parse(r.row).n, JSON.parse(r.row).app]).sort()).toEqual([
      ['delivered', 2, 'shop'],
      ['received', 2, 'shop'],
    ]);
    expect(without.counts().map((c) => [c.outcome, c.n, c.shipped]).sort()).toEqual([
      ['delivered', 2, 0],
      ['received', 2, 0],
    ]);
    withLake.close();
    without.close();
  });
});
