/**
 * #3474 on the Durable Object: the shared telemetry suite over `TelemetryBrokerScopeDO` and
 * `TelemetryDeliveryBrokerDO` (test/worker.ts), whose script binds `SUBSTRAT_BROKER_TELEMETRY` to a
 * recorder, plus what only this adapter decides: a broker with no dataset bound answers no state.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { deliveryBrokerTelemetryContractSuite } from '@substrat-run/contract-tests';
import { BROKER_COUNT_SHIP_MS, brokerName, ulid, type BrokerCountDay, type BrokerMessage } from '@substrat-run/kernel';
import directorySchema from '../../../scripts/lake/directory-stream-schema.generated.json' with { type: 'json' };
import { brokerDeliveryLakeStream } from '../src/broker-lake.js';
import { DELIVERY_HANDOFF_KEY, type HandoffState } from '../src/delivery-handoff.js';
import type { DeliveryBrokerRpc } from '../src/delivery-broker-do.js';
import { CloudflareScopeHost } from './test-host.js';
import {
  DELIVERY_BROKER_APP,
  brokerTelemetryTest,
  deliveryBrokerTest,
  type TelemetryDeliveryBrokerDO,
  type TestDeliveryBrokerDO,
} from './worker.js';

const brokerStub = (ns: DurableObjectNamespace, t: TenantId) => ns.get(ns.idFromName(brokerName(t, DELIVERY_BROKER_APP)));

deliveryBrokerTelemetryContractSuite('adapter-cloudflare', async () => {
  const state = brokerTelemetryTest();
  Object.assign(state, { received: [], refusals: 0, failures: 0, written: [] });
  return {
    host: new CloudflareScopeHost({ scope: env.TELEMETRY_BROKER_SCOPE, controlPlane: env.CONTROL_PLANE }),
    written: () => state.written,
    refuseHandoffs: (n) => void (state.refusals = n),
    failDeliveries: (n) => void (state.failures = n),
    retryHandoffs: async (_t, s: ScopeId) => {
      const stub = env.TELEMETRY_BROKER_SCOPE.get(env.TELEMETRY_BROKER_SCOPE.idFromName(s));
      await runInDurableObject(stub, async (_i, st) => {
        const h = await st.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY);
        if (h?.due !== undefined) await st.storage.put(DELIVERY_HANDOFF_KEY, { ...h, due: Date.now() - 1 });
      });
      await runDurableObjectAlarm(stub);
    },
    deliverDue: (t) =>
      runInDurableObject(brokerStub(env.TELEMETRY_DELIVERY_BROKER, t), (instance) =>
        (instance as unknown as TelemetryDeliveryBrokerDO).drive(),
      ),
    brokerState: (t) => (brokerStub(env.TELEMETRY_DELIVERY_BROKER, t) as unknown as DeliveryBrokerRpc).state(),
    cleanup: async () => {},
  };
});

describe('broker telemetry off (#3474): adapter-cloudflare', () => {
  it('a broker whose script binds no dataset answers no state', async () => {
    const t = tenantId.parse(ulid());
    expect(await (brokerStub(env.TEST_DELIVERY_BROKER, t) as unknown as DeliveryBrokerRpc).state()).toBeNull();
  });
});

describe('broker counts to the lake (#3474): adapter-cloudflare', () => {
  it('counts exactly, and ships through the bound stream once a ship is due', async () => {
    const t = tenantId.parse(ulid());
    const state = brokerTelemetryTest();
    Object.assign(state, { received: [], refusals: 0, failures: 0, lake: [] });
    const stub = brokerStub(env.TELEMETRY_DELIVERY_BROKER, t);
    const scope = ulid();
    const message = (): BrokerMessage => ({
      id: ulid(), kind: 'event', tenantId: t, scopeId: scope, type: 'thing.happened', body: '{}', committedAt: new Date().toISOString(),
    });
    await runInDurableObject(stub, async (instance) => {
      const broker = instance as unknown as TelemetryDeliveryBrokerDO;
      const sent = [message(), message()];
      await broker.handOff(sent);
      await broker.handOff(sent); // a repeat: counts nothing
      await broker.drive();
    });
    // Delivered and received, not yet shipped: the first change is under five minutes old.
    expect(state.lake).toEqual([]);
    await runInDurableObject(stub, async (instance, st) => {
      st.storage.sql.exec('UPDATE broker_count_days SET updated_at = updated_at - ?', BROKER_COUNT_SHIP_MS);
      await (instance as unknown as TelemetryDeliveryBrokerDO).drive();
    });
    // #3472: in the directory stream's shape, the stream these counts are shipped to: its fields
    // exactly, each required one present, and `row` the count as an object.
    for (const r of state.lake as Record<string, unknown>[]) {
      expect(Object.keys(r).sort()).toEqual(directorySchema.fields.map((f) => f.name).sort());
      for (const f of directorySchema.fields.filter((x) => x.required)) expect(r[f.name] ?? null).not.toBeNull();
      expect(r).toMatchObject({ dataset: 'broker_count_days', tenant_id: t, seq: null, at: expect.any(Number), captured_at: expect.any(Number) });
    }
    const rows = state.lake.map((r) => (r as { row: { outcome: string; n: number; app: string; tenant_id: string } }).row);
    expect(rows.map((r) => [r.outcome, r.n, r.app, r.tenant_id]).sort()).toEqual([
      ['delivered', 2, DELIVERY_BROKER_APP, t],
      ['received', 2, DELIVERY_BROKER_APP, t],
    ]);
    const counts = (await (stub as unknown as DeliveryBrokerRpc).counts()) as BrokerCountDay[];
    expect(counts.every((c) => c.shipped === c.n)).toBe(true);
  });
});

describe("the broker's delivery events to the lake (#3472): adapter-cloudflare", () => {
  const message = (t: TenantId): BrokerMessage => ({
    id: ulid(), kind: 'event', tenantId: t, scopeId: ulid(), type: 'thing.happened', body: '{"secret":1}', committedAt: new Date().toISOString(),
  });
  const queued = (st: DurableObjectState) => st.storage.sql.exec('SELECT step, outcome FROM broker_delivery_events').toArray();

  it('ships each retry through the bound stream right after the pass, and keeps it while the stream is down', async () => {
    const t = tenantId.parse(ulid());
    const state = brokerTelemetryTest();
    Object.assign(state, { received: [], refusals: 0, failures: 1, deliveryLake: [], deliveryLakeFailures: 1 });
    const sent = message(t);
    await runInDurableObject(brokerStub(env.TELEMETRY_DELIVERY_BROKER, t), async (instance, st) => {
      const broker = instance as unknown as TelemetryDeliveryBrokerDO;
      await broker.handOff([sent]);
      await broker.drive(); // the receiver fails: one retry recorded, and the stream refuses it
      expect(state.deliveryLake).toEqual([]);
      expect(queued(st)).toEqual([{ step: 'retry', outcome: 'scheduled' }]);
      expect(await st.storage.getAlarm()).not.toBeNull();
      // The minute's back-off after a refused ship, run out rather than waited for.
      (broker as unknown as { deliveryShipBlockedUntil: number }).deliveryShipBlockedUntil = 0;
      await broker.drive(); // the retry lands; the event goes once and leaves the broker
      expect(queued(st)).toEqual([]);
    });
    expect(state.received.map((m) => m.id)).toEqual([sent.id]);
    expect(state.deliveryLake).toEqual([
      {
        seq: 1, at: expect.any(Number), tenant_id: t, app: DELIVERY_BROKER_APP, environment: null, scope_id: sent.scopeId,
        channel: 'event', receiver: 'default', message_id: sent.id, trace_id: null, step: 'retry', outcome: 'scheduled',
        attempts: 1, status: null, wait_ms: 0, bytes: expect.any(Number),
      },
    ]);
    expect(JSON.stringify(state.deliveryLake)).not.toContain('secret');
  });

  it('a broker whose script binds no delivery lake records none', async () => {
    const t = tenantId.parse(ulid());
    Object.assign(deliveryBrokerTest(), { received: [], refusals: 0, failures: 1, rejections: 0 });
    await runInDurableObject(brokerStub(env.TEST_DELIVERY_BROKER, t), async (instance, st) => {
      const broker = instance as unknown as TestDeliveryBrokerDO;
      await broker.handOff([message(t)]);
      await broker.drive();
      expect(queued(st)).toEqual([]);
    });
  });

  it('a name bound to something that is not a stream counts as unbound, so the broker records none (#3472)', () => {
    // The uploader binds the name only as a Pipelines stream; anything else under it is a misbinding,
    // and the broker falls back to recording nothing rather than queueing rows it could never ship.
    for (const misbound of ['a1b2c3d4e5f60718293a4b5c6d7e8f90', {}, { send: 'no' }, null]) {
      expect(brokerDeliveryLakeStream({ SUBSTRAT_BROKER_DELIVERY_LAKE: misbound })).toBeNull();
    }
    const stream = { send: async () => {} };
    expect(brokerDeliveryLakeStream({ SUBSTRAT_BROKER_DELIVERY_LAKE: stream })).toBe(stream);
  });
});
