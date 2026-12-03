/**
 * #3472 after #3830, end to end on the Durable Object: the control plane's two settings judged as the
 * control plane judges them (`brokerDeliveryLakeReadiness`, `brokerDeliveryLakeApps`), the uploader
 * building each app's script from them (`createWfpUploader`), and a broker whose env is that script
 * (`DeliveryLakePipelineBrokerDO`, test/worker.ts), shipping through the production sink to a fake
 * stream. The kernel's suite holds each decision at the store, delivery-broker-telemetry.test.ts one
 * retry through a refused send, and wfp.test.ts the binding alone; here they are one pipeline, for the
 * one app the selection names, and nothing from an app it does not.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tenantId, type TenantId } from '@substrat-run/contracts';
import { BROKER_TIMING, brokerName, SCOPE_WORK_KIND_BINDING, SCOPE_WORK_VERTICAL_BINDING, ulid, type BrokerMessage } from '@substrat-run/kernel';
import {
  BROKER_DELIVERY_STREAM_SCHEMA_ID,
  brokerDeliveryLakeApps,
  brokerDeliveryLakeReadiness,
  createWfpUploader,
  type VerticalBundle,
} from '@substrat-run/control-plane-api';
import schema from '../../../scripts/lake/broker-delivery-stream-schema.generated.json' with { type: 'json' };
import type { DeliveryBrokerDeadLetterRpc } from '../src/delivery-broker-do.js';
import { deliveryLakePipelineTest, type DeliveryLakePipelineBrokerDO } from './worker.js';

const STREAM = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const CONFIGURED = 'acme/todo';
const UNMATCHED = 'acme/notes';
// The suite's clock, far ahead of the wall clock: an alarm set on it never fires while a test reads it.
const T0 = Date.parse('2099-01-01T00:00:00.000Z');
/** Once everything is shipped, the broker wakes only to drop what settled at 11 s: no ship is owed. */
const RETENTION_WAKE = T0 + 11_000 + BROKER_TIMING.deliveredRetentionMs;

/** The bindings the uploader gives `app`'s serving script, under the control plane's two settings. */
async function uploadedScript(app: string): Promise<{ type: string; name: string }[]> {
  const readiness = brokerDeliveryLakeReadiness(`${STREAM}@${BROKER_DELIVERY_STREAM_SCHEMA_ID}`);
  const selection = brokerDeliveryLakeApps(CONFIGURED);
  if (readiness.state !== 'ready' || selection.state !== 'selected') throw new Error('the settings are not ready');
  let metadata: string | undefined;
  vi.stubGlobal('fetch', async (_url: unknown, init?: { body?: unknown }) => {
    if (init?.body instanceof FormData) metadata = await (init.body.get('metadata') as File).text();
    return new Response('{}', { status: 200 });
  });
  // What the control plane adds to every app's script (`scopeWorkBindings`): the app the selection reads.
  const platform = [
    { type: 'plain_text', name: SCOPE_WORK_VERTICAL_BINDING, text: app },
    { type: 'plain_text', name: SCOPE_WORK_KIND_BINDING, text: 'live' },
  ];
  const bundle: VerticalBundle = {
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    compatibilityFlags: ['nodejs_compat'],
    doClasses: ['ScopeDO'],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }, ...platform],
    modules: [{ name: 'worker.js', content: new Uint8Array([1]), contentType: 'application/javascript+module' }],
  };
  await createWfpUploader({
    accountId: 'acct',
    namespace: 'ns',
    apiToken: 'tok',
    brokerDeliveryLakeStream: readiness.stream,
    brokerDeliveryLakeApps: selection.apps,
  })(`${app.replace('/', '-')}-01k`, bundle);
  vi.unstubAllGlobals();
  return (JSON.parse(metadata!) as { bindings: { type: string; name: string }[] }).bindings;
}

type Broker = DeliveryBrokerDeadLetterRpc & { handOff(m: BrokerMessage[]): Promise<unknown> };
const stubOf = (t: TenantId, app: string) =>
  env.LAKE_PIPELINE_DELIVERY_BROKER.get(env.LAKE_PIPELINE_DELIVERY_BROKER.idFromName(brokerName(t, app)));
const brokerOf = (t: TenantId, app: string) => stubOf(t, app) as unknown as Broker;
const drive = (t: TenantId, app: string) =>
  runInDurableObject(stubOf(t, app), (i) => (i as unknown as DeliveryLakePipelineBrokerDO).drive());
/** What the broker still holds for the lake, and when its alarm is set. */
const held = (t: TenantId, app: string) =>
  runInDurableObject(stubOf(t, app), async (_i, st) => ({
    seqs: st.storage.sql.exec<{ seq: number }>('SELECT seq FROM broker_delivery_events ORDER BY seq').toArray().map((r) => r.seq),
    alarm: await st.storage.getAlarm(),
  }));
const message = (t: TenantId): BrokerMessage => ({
  id: ulid(), kind: 'event', tenantId: t, scopeId: ulid(), type: 'thing.happened', body: '{"secret":1}', committedAt: new Date(T0).toISOString(),
});

const state = deliveryLakePipelineTest();
const at = (ms: number) => void (state.now = T0 + ms);

beforeEach(async () => {
  Object.assign(state, { now: T0, failures: [], received: [], stream: [], sends: 0, refusals: 0 });
  state.scripts.set(CONFIGURED, await uploadedScript(CONFIGURED));
  state.scripts.set(UNMATCHED, await uploadedScript(UNMATCHED));
});
afterEach(() => vi.unstubAllGlobals());

describe("the broker's delivery events, uploaded app to stream (#3472)", () => {
  it('the selected app ships each retry, pause and dead letter once, in order, in the stream schema', async () => {
    const t = tenantId.parse(ulid());
    const broker = brokerOf(t, CONFIGURED);
    const [a, b] = [message(t), message(t)];
    await broker.handOff([a]);
    state.failures.push(503);
    await drive(t, CONFIGURED); // retry 1
    at(1_000);
    state.failures.push(503);
    await drive(t, CONFIGURED); // the second failure in a row: paused, and a's last attempt scheduled behind it
    at(11_000);
    await drive(t, CONFIGURED); // the probe lands: resumed
    await broker.handOff([b]);
    state.failures.push(404);
    await drive(t, CONFIGURED); // a refusal: dead at once
    await broker.resend(b.id);
    state.failures.push(410);
    await drive(t, CONFIGURED); // resent, and dead again
    await broker.discard(b.id);
    // A discard records its event outside a pass, with nothing left to deliver: the alarm is the ship's.
    expect(await held(t, CONFIGURED)).toEqual({ seqs: [8], alarm: state.now });
    await drive(t, CONFIGURED);
    const c = message(t);
    await broker.handOff([c]);
    state.failures.push(404);
    await drive(t, CONFIGURED); // dead, never resent ...
    at(11_000 + 60_001);
    await drive(t, CONFIGURED); // ... and expired

    expect(state.received).toEqual([a.id]);
    expect(state.stream.map((r) => [r.seq, r.step, r.outcome, r.message_id, r.attempts, r.status, r.wait_ms])).toEqual([
      [1, 'retry', 'scheduled', a.id, 1, 503, 1_000],
      [2, 'pause-start', 'paused', a.id, 2, 503, 10_000],
      [3, 'retry', 'scheduled', a.id, 2, 503, expect.any(Number)],
      [4, 'pause-end', 'resumed', a.id, expect.any(Number), null, null],
      [5, 'dead-letter', 'dead', b.id, 1, 404, null],
      [6, 'dead-letter', 'resent', b.id, 1, null, null],
      [7, 'dead-letter', 'dead', b.id, 1, 410, null],
      [8, 'dead-letter', 'discarded', b.id, 1, null, null],
      [9, 'dead-letter', 'dead', c.id, 1, 404, null],
      [10, 'dead-letter', 'expired', c.id, 1, null, null],
    ]);
    for (const r of state.stream) {
      // The fields the stream was created with, exactly, each required one present.
      expect(Object.keys(r).sort()).toEqual(schema.fields.map((f) => f.name).sort());
      for (const f of schema.fields.filter((x) => x.required)) expect(r[f.name] ?? null).not.toBeNull();
      expect(r).toMatchObject({ tenant_id: t, app: CONFIGURED, environment: null, channel: 'event', receiver: 'default' });
      const { bytes, ...rest } = r;
      expect(bytes).toBe(new TextEncoder().encode(JSON.stringify(rest)).length);
    }
    expect(JSON.stringify(state.stream)).not.toMatch(/secret|thing\.happened/);
    expect(await held(t, CONFIGURED)).toEqual({ seqs: [], alarm: RETENTION_WAKE });
  });

  it('a stream that refuses keeps every row, wakes the broker only at the back-off, and takes each row once', async () => {
    const t = tenantId.parse(ulid());
    const broker = brokerOf(t, CONFIGURED);
    const a = message(t);
    state.refusals = 2;
    await broker.handOff([a]);
    state.failures.push(503);
    await drive(t, CONFIGURED); // retry 1; the send is refused, and ships wait a minute
    expect(state.sends).toBe(1);
    // The retry is due first, so the alarm is its.
    expect(await held(t, CONFIGURED)).toEqual({ seqs: [1], alarm: T0 + 1_000 });
    at(1_000);
    state.failures.push(503);
    await drive(t, CONFIGURED); // paused, last attempt scheduled; no send inside the back-off
    at(11_000);
    await drive(t, CONFIGURED); // landed, resumed
    expect(state.sends).toBe(1);
    // Nothing left to deliver: the broker wakes for the rows at the back-off, not at their own time.
    expect(await held(t, CONFIGURED)).toEqual({ seqs: [1, 2, 3, 4], alarm: T0 + 60_000 });
    at(60_000);
    await drive(t, CONFIGURED); // refused again: another minute, from the refusal
    expect(await held(t, CONFIGURED)).toEqual({ seqs: [1, 2, 3, 4], alarm: T0 + 120_000 });
    at(120_000);
    await drive(t, CONFIGURED); // the stream is back: one send, every row
    expect(state.sends).toBe(3);
    expect(state.stream.map((r) => r.seq)).toEqual([1, 2, 3, 4]);
    expect(state.stream.map((r) => r.step)).toEqual(['retry', 'pause-start', 'retry', 'pause-end']);
    expect(await held(t, CONFIGURED)).toEqual({ seqs: [], alarm: RETENTION_WAKE });
    expect(state.received).toEqual([a.id]);
  });

  it("an app outside the selection gets no stream, and its broker records none of the same decisions", async () => {
    const lake = (bindings: { type: string; name: string }[]) => bindings.filter((b) => b.type === 'pipelines');
    expect(lake(state.scripts.get(CONFIGURED)!)).toEqual([{ type: 'pipelines', name: 'SUBSTRAT_BROKER_DELIVERY_LAKE', stream: STREAM }]);
    expect(lake(state.scripts.get(UNMATCHED)!)).toEqual([]);
    // One tenant, both apps, the same failures in turn: a retry, then a refusal that dead-letters.
    const t = tenantId.parse(ulid());
    const sent: Record<string, BrokerMessage[]> = { [CONFIGURED]: [message(t), message(t)], [UNMATCHED]: [message(t), message(t)] };
    for (const app of [CONFIGURED, UNMATCHED]) {
      await brokerOf(t, app).handOff(sent[app]!);
      state.failures.push(503, 404);
      await drive(t, app);
    }
    // The unmatched broker still retried and dead-lettered: the switch is the lake's, not the broker's.
    expect((await brokerOf(t, UNMATCHED).deadLetters()).map((d) => d.messageId)).toHaveLength(1);
    expect((await held(t, UNMATCHED)).seqs).toEqual([]);
    expect(state.stream.map((r) => [r.app, r.step, r.outcome])).toEqual([
      [CONFIGURED, 'retry', 'scheduled'],
      [CONFIGURED, 'dead-letter', 'dead'],
    ]);
    const unmatched = new Set(sent[UNMATCHED]!.map((m) => m.id));
    expect(state.stream.some((r) => unmatched.has(r.message_id as string))).toBe(false);
  });
});
