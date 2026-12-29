/**
 * Track B (#3466, broker RFC §6.2): the delivery broker as a facet behind its supervisor, in local
 * workerd. The supervisor holds the alarm and the platform's bindings; the broker runs in a facet with
 * an empty env and no network, and reaches its scopes and the control plane only through the handle
 * the supervisor passes with each call (`fixture/worker.ts`, `fixture/facet.ts`).
 *
 * What it holds:
 *   - the facet's env holds the broker's name and nothing else, and its network is refused;
 *   - a handoff, the alarm that delivers it, a failed attempt's retry and the delivery's ack each
 *     survive a reload of the facet, and a reset of the whole object;
 *   - every call naming another tenant, and every reach into a scope no handoff came from, is refused;
 *   - with a telemetry dataset and the two lake streams bound on the supervisor's script, the facet's
 *     points, counts and delivery events reach them through the supervisor, and nothing naming
 *     another tenant, app or environment does;
 *   - with the relay's transport bound and the app's modules given, the facet's broker relays through
 *     the supervisor, pinned to its tenant, and takes a relayed event; with neither it relays nothing;
 *   - the two fences: an object that held a broker's rows is refused, and the broker class as an
 *     object refuses storage a supervisor served.
 *
 * Every broker is fresh: storage carries across `it`s in this pool.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PEER_INVOKE_KIND, RELAY_IMPORTS_BINDING } from '@substrat-run/contracts';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { BROKER_COUNT_SHIP_MS, brokerName, ulid, type BrokerCountDay, type BrokerMessage, type BrokerQueue, type HandoffMarks } from '@substrat-run/kernel';
import { BrokerFacetFenced, BrokerSupervisedFenced } from '../src/broker-facet-seam.js';
import { defineDeliveryBrokerDO } from '../src/delivery-broker-do.js';
import { servedBySupervisor } from '../src/scope-facets.js';
import { FIXTURE_APP, FIXTURE_CONTROL_PLANE_URL, FIXTURE_SECRET, RETRY_MS } from './fixture/constants.js';
import { BrokerDO, carriedSink, relaySink, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;

interface BrokerStub {
  handOff(messages: BrokerMessage[], options?: { mode?: 'live'; peer?: true }): Promise<unknown>;
  deliveryQueue(): Promise<BrokerQueue>;
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
  acceptRelayed(envelope: unknown): Promise<unknown>;
  counts(): Promise<BrokerCountDay[]>;
  deadLetters(): Promise<unknown[]>;
  probe(): Promise<{ envKeys: string[]; ambientEnvKeys: string[]; fetchError: string | null; instance: string }>;
  misuse(tenantId: string, scopeId: string, other: string): Promise<{ what: string; error: string | null }[]>;
  advance(ms: number): Promise<void>;
  failures(): Promise<{ messageId: string; error: string; status: number | null }[]>;
  misuseCarried(other: string): Promise<{ what: string; error: string | null }[]>;
  relayProbe(tenantId: string, scopeId: string, other: string): Promise<{ what: string; value?: unknown; error: string | null }[]>;
}
interface FakeScope {
  serveFrom(to: 'object' | 'supervised'): Promise<void>;
  drained(): Promise<void>;
  commit(id: string): Promise<void>;
  reads(): Promise<number>;
  settledWith(id: string): Promise<unknown>;
}

const brokerOf = (t: string) => e.BROKER.get(e.BROKER.idFromName(brokerName(t, FIXTURE_APP))) as DurableObjectStub & BrokerStub;
/** The same broker behind a supervisor whose script binds the telemetry dataset and both lake streams. */
const observedOf = (t: string) =>
  e.OBSERVED_BROKER.get(e.OBSERVED_BROKER.idFromName(brokerName(t, FIXTURE_APP))) as DurableObjectStub & BrokerStub;
/** The same broker behind a supervisor whose script carries the relay (#3469). */
const relayingOf = (t: string) =>
  e.RELAY_BROKER.get(e.RELAY_BROKER.idFromName(brokerName(t, FIXTURE_APP))) as DurableObjectStub & BrokerStub;
const scopeOf = (s: string, ns = e.FAKE_SCOPE) => ns.get(ns.idFromName(s)) as unknown as FakeScope;

/** A rollout or an eviction of the facet: the supervisor stays, the broker is constructed again. */
const reloadFacet = (t: string) =>
  runInDurableObject(brokerOf(t), (_instance, state) => {
    state.facets.abort('broker', new Error('broker-facets test: reload'));
  });

/** Reset the whole object, facet included, as a crash mid-call would. */
const reset = (t: string) =>
  runInDurableObject(brokerOf(t), (_instance, state) => {
    state.abort('broker-facets test: reset');
  }).catch(() => undefined);

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 3_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const alarmAt = (t: string) => runInDurableObject(brokerOf(t), (_instance, state) => state.storage.getAlarm());

/**
 * The supervisor's alarm, once it reads armed. A firing alarm reads null from the moment workerd runs
 * it until its handler pre-arms again (about 2 ms locally, longer on a loaded runner or when a reset
 * lands in it), and a retry here is due every `RETRY_MS`, so a single read can fall in that gap with
 * nothing lost (main, 2026-12-09). A lost alarm stays null, and this returns null after `ms`.
 */
const armedAt = (t: string, ms = 1_000) => until(() => alarmAt(t), (at) => at !== null, ms);

/** A pending intent committed in its scope, as a scope's handoff carries it. */
async function intent(t: string, s: string, ns = e.FAKE_SCOPE): Promise<BrokerMessage> {
  const id = ulid();
  await scopeOf(s, ns).commit(id);
  return { id, kind: 'intent', tenantId: t, scopeId: s, type: 'notify', body: '{}', committedAt: new Date().toISOString() };
}

/** The day's counts at one receiver, by outcome: the live one unless said. */
async function live(t: string, broker: BrokerStub = brokerOf(t), receiver = 'live'): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const c of await broker.counts()) if (c.receiver === receiver) out[c.outcome] = (out[c.outcome] ?? 0) + c.n;
  return out;
}

/** Every drain the broker asked for. Only the supervisor can send one: the facet has no network. */
const drains: { secret: string | null; body: { tenantId: string; scopeId: string; broker?: boolean; peerIntent?: string; peerCall?: string } }[] = [];
/** What the control plane answers the next asks to deliver a peer call with, in order. */
const peerAnswers: unknown[] = [];
/** What the control plane answers the next asks with, in order; then 200. */
const answers: number[] = [];

describe('the delivery broker as a facet (Track B, #3466)', () => {
  beforeAll(() => {
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== FIXTURE_CONTROL_PLANE_URL) return realFetch(input, init);
      const body = JSON.parse(String(init?.body)) as (typeof drains)[number]['body'];
      drains.push({ secret: new Headers(init?.headers).get(PLATFORM_SECRET_HEADER), body });
      const status = answers.shift() ?? 200;
      if (status !== 200) return new Response('busy', { status });
      if (body.peerIntent) return Response.json({ peer: peerAnswers.shift() });
      // The drain ran: the scope's intents are settled, as the drain engine would leave them.
      for (const ns of [e.FAKE_SCOPE, e.FAKE_SUPERVISED_SCOPE]) await scopeOf(body.scopeId, ns).drained();
      return Response.json({ broker: 'driven' });
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    drains.length = 0;
    answers.length = 0;
  });

  it('runs the broker with its name for an env and no network of its own', async () => {
    const t = ulid();
    const probe = await brokerOf(t).probe();
    expect(probe.envKeys).toEqual(['SUBSTRAT_BROKER_NAME']);
    expect(probe.ambientEnvKeys).toEqual([]);
    expect(probe.fetchError).toEqual(expect.stringMatching(/internet|not permitted|outbound/i));
  });

  it('keeps a handoff, its alarm, a failed attempt\'s retry and the ack across facet reloads and a reset', async () => {
    const t = ulid();
    const s = ulid();
    const broker = brokerOf(t);
    const m = await intent(t, s);
    const first = (await broker.probe()).instance;
    const mine = () => drains.filter((d) => d.body.tenantId === t);

    // The control plane is busy twice, then runs the drain. The supervisor's alarm fires by itself:
    // a handed-off message is due at once, and each failed attempt is due again `RETRY_MS` later.
    answers.push(503, 503);
    await broker.handOff([m], { mode: 'live' });
    await until(async () => mine().length, (n) => n >= 1);

    // Between the first attempt and its retry: the facet reloads, and the handoff is still held.
    await reloadFacet(t);
    expect((await broker.probe()).instance).not.toBe(first);
    expect((await broker.marks(t, s)).intent).toBe(m.id);
    expect(await armedAt(t)).not.toBeNull();

    // Then the whole object resets (every stub to it breaks; each read below takes a fresh one): the
    // retry is still owed, and the supervisor's alarm still armed.
    await reset(t);
    expect(await armedAt(t)).not.toBeNull();

    // The retries run from that alarm; the third attempt's drain settles the intent, and it is acked.
    const counts = await until(() => live(t), (c) => c.delivered === 1, 5_000);
    expect(counts).toEqual({ retried: 2, delivered: 1 });
    expect(mine()).toEqual(
      Array.from({ length: 3 }, () => ({
        secret: FIXTURE_SECRET,
        body: expect.objectContaining({ tenantId: t, scopeId: s, broker: true }),
      })),
    );

    // Acknowledged once: after another reload, nothing is delivered again.
    await reloadFacet(t);
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS * 2));
    if ((await alarmAt(t)) !== null) await runDurableObjectAlarm(brokerOf(t));
    expect(mine()).toHaveLength(3);
    expect(await live(t)).toEqual({ retried: 2, delivered: 1 });
    expect(await brokerOf(t).deadLetters()).toEqual([]);
  });

  it('reads a scope moved into a facet where the facet serves it, so its intent is driven', async () => {
    const t = ulid();
    const s = ulid();
    await scopeOf(s).serveFrom('supervised');
    await brokerOf(t).handOff([await intent(t, s, e.FAKE_SUPERVISED_SCOPE)], { mode: 'live' });
    expect(await until(() => live(t), (c) => c.delivered === 1)).toEqual({ delivered: 1 });
    expect(drains.filter((d) => d.body.scopeId === s)).toHaveLength(1);
  });

  it('refuses every call naming another tenant, and every reach into a scope no handoff came from', async () => {
    const t = ulid();
    const s = ulid();
    const other = ulid();
    const broker = brokerOf(t);
    const foreign = await intent(other, s);
    await expect(() => broker.handOff([foreign], { mode: 'live' })).rejects.toThrow(/another tenant/);
    await expect(() => broker.marks(other, s)).rejects.toThrow(/another tenant/);
    expect((await broker.marks(t, s)).intent).toBeUndefined();
    // A relayed envelope (#3469) for another tenant is refused before the facet; this tenant's reaches
    // it, and a supervised broker, given no relay, answers as a broker without one does.
    const envelope = (tenantId: string) => ({ tenantId, caller: {}, target: { app: FIXTURE_APP, scopeId: s }, message: {} });
    await expect(() => broker.acceptRelayed(envelope(other))).rejects.toThrow(/another tenant/);
    expect(await broker.acceptRelayed(envelope(t))).toEqual({ outcome: 'no-broker' });

    await broker.handOff([await intent(t, s)], { mode: 'live' });
    const readsBefore = await scopeOf(other).reads();
    const tried = await broker.misuse(t, s, other);
    expect(tried).toEqual([
      { what: 'read a scope no handoff came from', error: expect.stringMatching(/no handoff from that scope/) },
      { what: 'drain for another tenant', error: expect.stringMatching(/another tenant/) },
      { what: 'ship a scope no handoff came from', error: expect.stringMatching(/no handoff from that scope/) },
      { what: 'deliver a peer call of a scope no handoff came from', error: expect.stringMatching(/no handoff from that scope/) },
      { what: 'deliver a peer call for another tenant', error: expect.stringMatching(/another tenant/) },
      { what: 'call a scope method no receiver reads', error: expect.stringMatching(/not a broker's/) },
    ]);
    expect(await scopeOf(other).reads()).toBe(readsBefore);
    // Live drives this tenant's own intent; nothing the misuse asked reached the other tenant.
    expect(drains.filter((d) => d.body.tenantId === other)).toEqual([]);
  });

  it('writes its points, counts and delivery events through the supervisor\'s bindings, and only its own', async () => {
    const t = ulid();
    const s = ulid();
    const broker = observedOf(t);
    const sink = carriedSink();
    const mine = <T extends Record<string, unknown>>(rows: T[]) => rows.filter((r) => r.tenant_id === t);
    // Told what is carried beside its name, and still no binding.
    expect((await broker.probe()).envKeys).toEqual(['SUBSTRAT_BROKER_NAME', 'SUBSTRAT_BROKER_CARRIED']);

    // One busy answer, then the drain: a retry and a delivery.
    answers.push(503);
    await broker.handOff([await intent(t, s)], { mode: 'live' });
    expect(await until(() => live(t, broker), (c) => c.delivered === 1, 5_000)).toEqual({ retried: 1, delivered: 1 });

    // The points, in the dataset the supervisor binds, each naming this broker. A pass hands its points
    // on at the end of its call, after its counts commit, so wait for them rather than read once.
    const kinds = ['receipt', 'retry', 'delivery', 'state'];
    const points = await until(
      async () => sink.points.filter((p) => p.indexes[0] === t),
      (ps) => kinds.every((k) => ps.some((p) => p.blobs[1] === k)),
    );
    expect(points.every((p) => p.blobs[0] === FIXTURE_APP && p.blobs[8] === '')).toBe(true);
    expect([...new Set(points.map((p) => p.blobs[1]))]).toEqual(expect.arrayContaining(kinds));
    // The retry's delivery event, shipped right after the pass that made it.
    const events = await until(async () => mine(sink.deliveryEvents), (r) => r.length > 0);
    expect(events).toEqual([
      expect.objectContaining({ tenant_id: t, app: FIXTURE_APP, environment: null, scope_id: s, receiver: 'live', step: 'retry', outcome: 'scheduled' }),
    ]);

    // The counts wait for their ship, which comes due once the broker's clock passes it.
    expect(mine(sink.counts)).toEqual([]);
    await broker.advance(BROKER_COUNT_SHIP_MS + 1_000);
    await runDurableObjectAlarm(observedOf(t));
    const counts = mine(sink.counts).map((r) => r.row);
    expect(counts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tenant_id: t, app: FIXTURE_APP, scope_id: s, receiver: 'live', outcome: 'retried', n: 1 }),
        expect.objectContaining({ tenant_id: t, app: FIXTURE_APP, scope_id: s, receiver: 'live', outcome: 'delivered', n: 1 }),
      ]),
    );

    // Nothing naming another tenant, app or environment is written.
    const other = ulid();
    const refused = await broker.misuseCarried(other);
    expect(refused).toEqual([
      { what: 'telemetry for another tenant', error: expect.stringMatching(/another tenant/) },
      { what: 'telemetry for another app', error: expect.stringMatching(/another app/) },
      { what: 'telemetry for another environment', error: expect.stringMatching(/another environment/) },
      { what: 'a count for another tenant', error: expect.stringMatching(/another tenant/) },
      { what: 'a count keyed for another app', error: expect.stringMatching(/not the one this broker builds/) },
      { what: 'a count keyed for another environment', error: expect.stringMatching(/not the one this broker builds/) },
      { what: 'a delivery event for another tenant', error: expect.stringMatching(/another tenant/) },
      { what: 'a delivery event for another app', error: expect.stringMatching(/another app/) },
    ]);
    expect(sink.points.filter((p) => p.indexes[0] === other || p.blobs[0] !== FIXTURE_APP || p.blobs[8] !== '')).toEqual([]);
    expect(
      sink.counts.filter((r) => r.tenant_id === other || (r.row as Record<string, unknown>).app !== FIXTURE_APP || 'environment' in (r.row as object)),
    ).toEqual([]);
    expect(sink.deliveryEvents.filter((r) => r.tenant_id === other || r.app !== FIXTURE_APP || r.environment !== null)).toEqual([]);
    expect(await broker.deadLetters()).toEqual([]);
  });

  it('has a queued peer call delivered and settled by the supervisor, holds one that must wait, and hands back one that is not its own (D-90)', async () => {
    const t = ulid();
    const s = ulid();
    const broker = brokerOf(t);
    const call = async () => ({ ...(await intent(t, s)), type: PEER_INVOKE_KIND });
    const ask = { tenantId: t, scopeId: s, broker: true, platformRequests: false, events: false };
    const mine = () => drains.filter((d) => d.body.tenantId === t).map((d) => d.body);

    const settle = { status: 'done', result: { invoked: 'doc/write', result: null }, event: null };
    peerAnswers.push({ settle });
    const done = await call();
    await broker.handOff([done], { mode: 'live', peer: true });
    expect(await until(() => live(t, broker, 'peer'), (c) => c.delivered === 1)).toEqual({ delivered: 1 });
    expect(await scopeOf(s).settledWith(done.id)).toEqual({ tenantId: t, scopeId: s, outcome: settle });
    expect(mine()).toEqual([{ ...ask, peerIntent: done.id }]);

    // Held: a wait crosses the two hops as a wait, so nothing settles and no attempt is spent.
    peerAnswers.push({ deferred: true, reason: 'the scope is held' });
    const held = await call();
    await broker.handOff([held], { mode: 'live', peer: true });
    await until(async () => mine().length, (n) => n >= 2);
    const [waits] = (await until(() => broker.deliveryQueue(), (q) => q.deliveries.some((d) => d.messageId === held.id && (d.nextAt ?? 0) > Date.now() + 60_000))).deliveries;
    expect(waits).toMatchObject({ messageId: held.id, receiver: 'peer', attempts: 0 });
    expect(await scopeOf(s).settledWith(held.id)).toBeNull();

    // Tried and still pending: the scope keeps what the called app said, and the facet a status and a fixed text.
    const pending = { status: 'pending', lastError: 'what the called app said' };
    peerAnswers.push({ settle: pending });
    const tried = await call();
    await broker.handOff([tried], { mode: 'live', peer: true });
    const failures = await until(() => broker.failures(), (f) => f.some((x) => x.messageId === tried.id));
    expect(failures.find((f) => f.messageId === tried.id)).toEqual({ messageId: tried.id, status: 503, error: expect.stringMatching(/^the queued peer call was not delivered;/) });
    expect(await scopeOf(s).settledWith(tried.id)).toMatchObject({ outcome: pending });

    // Not the broker's any more: the drain is asked for that very call.
    peerAnswers.push({ owned: false });
    const back = await call();
    await broker.handOff([back], { mode: 'live', peer: true });
    expect(await until(() => live(t, broker, 'peer'), (c) => c.delivered === 2)).toMatchObject({ delivered: 2 });
    expect(mine().slice(3)).toEqual([{ ...ask, peerIntent: back.id }, expect.objectContaining({ platformRequests: true, peerCall: back.id })]);
    expect(await scopeOf(s).settledWith(back.id)).toBeNull();
    expect(await live(t)).toEqual({});
  });

  it('relays through the supervisor where its script carries the relay, pinned to its tenant, and not where it does not (#3469)', async () => {
    const t = ulid();
    const s = ulid();
    const other = ulid();
    const broker = relayingOf(t);
    // Told it is carried, with the version's imports beside its name: constants, as every other.
    expect((await broker.probe()).envKeys.sort()).toEqual(['SUBSTRAT_BROKER_CARRIED', 'SUBSTRAT_BROKER_NAME', RELAY_IMPORTS_BINDING].sort());
    relaySink().calls.length = 0;
    const tried = await broker.relayProbe(t, s, other);
    const refused = expect.stringMatching(/names another tenant than this broker's/);
    expect(tried).toEqual([
      { what: 'subscribers for this tenant', value: { ok: true, value: [{ app: 'billing', types: ['widget.made'] }] }, error: null },
      { what: 'a hop for this tenant', value: { ok: true, value: { outcome: 'accepted', duplicate: false } }, error: null },
      { what: 'subscribers for another tenant', error: refused },
      { what: 'a hop for another tenant', error: refused },
      { what: 'a delivery for another tenant', error: refused },
      { what: 'a resume for another tenant', error: refused },
      { what: 'an export read for another tenant', error: refused },
    ]);
    // Only this tenant's two reached the router, the sending scope named for the router to hold.
    expect(relaySink().calls).toEqual([
      { method: 'subscribers', sender: { tenantId: t, scopeId: s }, arg: { type: 'widget.made' } },
      { method: 'relay', sender: { tenantId: t, scopeId: s }, arg: expect.objectContaining({ to: 'billing' }) },
    ]);
    // The facet's broker opens with the relay: a relayed event for this tenant is taken.
    const event = {
      tenantId: t,
      caller: { app: 'billing', scopeId: other, actor: 'app' },
      target: { app: FIXTURE_APP, scopeId: s },
      message: { id: ulid(), kind: 'event', scopeId: other, type: 'widget.made', body: {}, committedAt: new Date().toISOString() },
    };
    expect(await broker.acceptRelayed(event)).toEqual({ outcome: 'accepted', duplicate: false });
    // A script that carries none: the handle refuses every relay call, and nothing reaches a router.
    const plain = await brokerOf(ulid()).relayProbe(t, s, other);
    expect(plain[0]).toEqual({ what: 'subscribers for this tenant', error: expect.stringMatching(/carries no relay/) });
    expect(relaySink().calls).toHaveLength(2);
  });

  it('refuses an object named for no broker, or for another app', async () => {
    const unnamed = e.BROKER.get(e.BROKER.newUniqueId()) as unknown as BrokerStub;
    await expect(() => unnamed.marks(ulid(), ulid())).rejects.toThrow(/no broker name/);
    const t = ulid();
    const elsewhere = e.BROKER.get(e.BROKER.idFromName(brokerName(t, 'another-app'))) as unknown as BrokerStub;
    await expect(() => elsewhere.marks(t, ulid())).rejects.toThrow(/another-app/);
  });

  it('refuses an object whose own storage holds a broker\'s rows, and writes nothing to it', async () => {
    const t = ulid();
    await runInDurableObject(e.SCRATCH.get(e.SCRATCH.idFromName(brokerName(t, FIXTURE_APP))), async (_instance, state) => {
      // A broker as an object, as it ran before facets, holding one message.
      const Legacy = defineDeliveryBrokerDO();
      const legacy = new Legacy(state, {}) as unknown as BrokerStub;
      await legacy.handOff([{ id: ulid(), kind: 'event', tenantId: t, scopeId: ulid(), type: 'x', body: '{}', committedAt: new Date().toISOString() }]);
      const supervisor = new BrokerDO(state, e) as unknown as BrokerStub;
      await expect(() => supervisor.marks(t, ulid())).rejects.toThrow(BrokerFacetFenced);
      expect(servedBySupervisor(state.storage)).toBe(false);
    });
  });

  it('refuses to run the broker class as an object on storage a supervisor served', async () => {
    const t = ulid();
    await brokerOf(t).marks(t, ulid());
    // A read is served without the pre-arm: it leaves no alarm behind.
    expect(await alarmAt(t)).toBeNull();
    const Legacy = defineDeliveryBrokerDO();
    await runInDurableObject(brokerOf(t), (_instance, state) => {
      expect(() => new Legacy(state, {})).toThrow(BrokerSupervisedFenced);
    });
  });
});
