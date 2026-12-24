/**
 * A6 (#3472) on the Durable Object: the shared lake-subscriber suite through the platform's broker
 * wiring (`ShadowDeliveryBrokerDO`, test/worker.ts) and its scopes, which hand off by mode. The lake
 * receiver's ask is answered by the suite's own decision inside the broker, and the ship that answer
 * implies runs after the pass: workerd refuses I/O made inside one object on another's behalf. The
 * real ask and its answer are the supplied class's test (`askControlPlaneToShip`).
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  dataSubjectId,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type LakeSealerCallsBinding,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { brokerLakeContractSuite, type LakeShipHandler } from '@substrat-run/contract-tests';
import { brokerName, ulid, webCryptoSecretBox, type DeliveryMode } from '@substrat-run/kernel';
import { askControlPlaneToDrain, askControlPlaneToShip, lakeShipAnswerOf } from '../src/delivery-broker-platform.js';
import { scopePromptOf } from '../src/scope-prompt.js';
import { kickPlatformDrain } from '../src/scope-sweeper-do.js';
import { kickControlPlane } from '../src/scope-wake.js';
import { lakeWriterBound, sealCallsOf, shipLakeFromScript } from '../src/lake-writer.js';
import { CloudflareScopeHost } from './test-host.js';
import { brokerShadowTest, DELIVERY_BROKER_APP, type ShadowDeliveryBrokerDO } from './worker.js';

const brokerOf = (t: TenantId) => env.SHADOW_DELIVERY_BROKER.get(env.SHADOW_DELIVERY_BROKER.idFromName(brokerName(t, DELIVERY_BROKER_APP)));
const scopeOf = (s: ScopeId) =>
  env.SHADOW_BROKER_SCOPE.get(env.SHADOW_BROKER_SCOPE.idFromName(s)) as unknown as {
    applyDeliveryMode(t: TenantId, s: ScopeId, mode: DeliveryMode, environment?: string, lake?: boolean, relay?: boolean): Promise<void>;
  };

brokerLakeContractSuite('adapter-cloudflare', async () => {
  const host = new CloudflareScopeHost({
    scope: env.SHADOW_BROKER_SCOPE,
    controlPlane: env.CONTROL_PLANE,
    // The lake's payloads are sealed under a subject's key, which a host seals under its SecretBox.
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  let platform: LakeShipHandler = { answer: () => 'not-owned', ship: async () => {} };
  return {
    host,
    applyMode: (t, s, mode, lake, relay) => scopeOf(s).applyDeliveryMode(t, s, mode, undefined, lake, relay),
    // The pass, then the ships its asks were answered with, run outside the broker.
    deliverDue: async (t) => {
      await runInDurableObject(brokerOf(t), (i) => (i as unknown as ShadowDeliveryBrokerDO).drive());
      for (const { ask, answer } of brokerShadowTest().lakeAsks.splice(0)) if (answer === 'shipping') await platform.ship(ask);
    },
    setShip: (handler) => {
      platform = handler;
      brokerShadowTest().lakeAnswer = (ask) => handler.answer(ask);
    },
    owed: (t, messageId) =>
      runInDurableObject(brokerOf(t), (_i, state) =>
        (state.storage.sql.exec('SELECT receiver FROM broker_deliveries WHERE message_id = ? ORDER BY receiver', messageId).toArray() as {
          receiver: string;
        }[]).map((r) => r.receiver),
      ),
    handoffMode: (t, messageId) =>
      runInDurableObject(
        brokerOf(t),
        (_i, state) =>
          (state.storage.sql.exec('SELECT handoff_mode FROM broker_messages WHERE id = ?', messageId).toArray()[0] as { handoff_mode: string | null } | undefined)
            ?.handoff_mode ?? null,
      ),
    cleanup: async () => {
      brokerShadowTest().lakeAnswer = () => 'not-owned';
    },
  };
});

describe('the lake receiver’s ask of the control plane (A6)', () => {
  const env0 = { CONTROL_PLANE_URL: 'https://control-plane.lake.test', PLATFORM_SECRET: 'secret' };
  const ask = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
  afterEach(() => vi.restoreAllMocks());

  it('asks for the scope’s events alone, as the broker, and takes only an explicit shipping as the broker’s', async () => {
    const bodies: unknown[] = [];
    const answers: unknown[] = [{ brokerLake: 'shipping' }, { brokerLake: 'declined' }, { broker: 'declined' }, { lake: 'ran' }, {}];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json(answers.shift());
    });
    const got = [];
    for (let i = 0; i < 5; i++) got.push(await askControlPlaneToShip(env0, ask));
    // A control plane from before A6 answers without the field (or with its own `lake` kick outcome): the drain's.
    expect(got).toEqual(['shipping', 'not-owned', 'not-owned', 'not-owned', 'not-owned']);
    expect(bodies[0]).toEqual({ ...ask, platformRequests: false, events: true, broker: true, lake: true });
    expect(lakeShipAnswerOf(null)).toBe('not-owned');
  });

  it('fails the attempt, for the broker to retry, when the control plane refuses or is not configured', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('no', { status: 502 }));
    await expect(askControlPlaneToShip(env0, ask)).rejects.toMatchObject({ status: 502 });
    await expect(askControlPlaneToShip({}, ask)).rejects.toMatchObject({ status: 503 });
  });
});

it('reads what the control plane answered a broker’s ask for the drain: not live, run, or run and come back for', async () => {
  const answers: unknown[] = [{ broker: 'declined', brokerKept: true }, { brokerKept: true }, { brokerKept: 'yes' }, {}];
  const answered = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(answers.shift()));
  const env0 = { CONTROL_PLANE_URL: 'https://control-plane.drain.test', PLATFORM_SECRET: 'secret' };
  const got = [];
  for (let i = 0; i < 4; i++) got.push(await askControlPlaneToDrain(env0, { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) }));
  answered.mockRestore();
  // One from before it kept anything says neither, and its broker goes on retrying.
  expect(got).toEqual(['not-live', 'kept', 'driven', 'driven']);
});

it('D-90 (§5): names a queued peer call it delivers by the drain, the way back from the peer receiver, and no other intent', async () => {
  const bodies: Record<string, unknown>[] = [];
  const door = { fetch: async (_url: string, init: RequestInit) => (bodies.push(JSON.parse(String(init.body))), Response.json({ brokerKept: true })) };
  const env0 = { SUBSTRAT_SCOPE_PROMPTS: door };
  const ask = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
  const call = ulid();
  await askControlPlaneToDrain(env0, { ...ask, id: call, type: 'peer-invoke' });
  await askControlPlaneToDrain(env0, { ...ask, id: ulid(), type: 'send-email' });
  expect(bodies).toEqual([
    { ...ask, platformRequests: true, events: false, broker: true, peerCall: call },
    { ...ask, platformRequests: true, events: false, broker: true },
  ]);
});

it('asks over the drain door where the script is given one, every ask of the four, and then never with the credential', async () => {
  const origin = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}));
  const asked: { url: string; headers: [string, string][]; body: Record<string, unknown> }[] = [];
  let status = 200;
  const door = {
    fetch: async (url: string, init: RequestInit) => {
      asked.push({ url, headers: [...new Headers(init.headers)], body: JSON.parse(String(init.body)) });
      return Response.json({ brokerKept: true, brokerLake: 'shipping', wake: { events: 'scope' } }, { status });
    },
  };
  // The secret stays on every script until it is withdrawn, so the door has to win beside it.
  const env0 = { SUBSTRAT_SCOPE_PROMPTS: door, CONTROL_PLANE_URL: 'https://control-plane.door.test', PLATFORM_SECRET: 'secret' };
  const ask = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
  const wake = () => kickControlPlane(scopePromptOf(env0)!, { ...ask, platformRequests: true, events: false, source: 'scope', brokerEnvironments: true });
  expect(await askControlPlaneToDrain(env0, ask)).toBe('kept');
  expect(await askControlPlaneToShip(env0, ask)).toBe('shipping');
  expect(await wake()).toEqual({ events: 'scope' });
  await kickPlatformDrain(env0, ask.tenantId, ask.scopeId);
  expect(asked).toHaveLength(4);
  for (const a of asked) expect(a).toMatchObject({ url: 'https://control-plane/internal/drain-scope', headers: [['content-type', 'application/json']], body: ask });
  // A door that refuses is the answer: the credential is not tried after it.
  status = 503;
  await expect(askControlPlaneToDrain(env0, ask)).rejects.toMatchObject({ status: 503 });
  expect(await wake()).toBeNull();
  expect(origin).not.toHaveBeenCalled();
  origin.mockRestore();
});

describe('the lake writer on the app’s own script (K-74)', () => {
  const staff = platformActorId.parse(ulid());
  const host = new CloudflareScopeHost({ scope: env.SHADOW_BROKER_SCOPE, controlPlane: env.CONTROL_PLANE });

  /** A scope with one event about a subject whose payload holds a secret. */
  const scopeWithEvent = async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `writer-${t.slice(-6).toLowerCase()}`, name: 'Writer' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'broker-vertical' });
    await host.admin.activateScope(staff, t, s);
    const alice = principalId.parse(ulid());
    await (await host.getScope(alice, t, s)).invoke('test/emit-event', { subject: dataSubjectId.parse(ulid()), secret: 'held-in-the-scope' });
    const [event] = await host.admin.readUndrainedEvents(staff, t, s, 10);
    return { t, s, id: event!.id };
  };
  /** The platform's sealer, sealing every payload and stamping through the host's audited door. */
  const sealerOf = (admit = true) => ({
    seal: vi.fn<LakeSealerCallsBinding['seal']>(async (_t, _s, items) =>
      admit ? { ok: true, seal: 'on', cells: items.map(() => ({ keyId: 'k1', ciphertext: 'sealed' })) } : { ok: false, reason: 'not listed' },
    ),
    markShipped: vi.fn<LakeSealerCallsBinding['markShipped']>(async (t, s, ids) => ({
      ok: true,
      drained: await host.admin.markEventsDrained(staff, tenantId.parse(t), scopeId.parse(s), ids),
    })),
  });

  it('ships the scope’s events sealed to its own stream, and stamps them through the platform', async () => {
    const { t, s, id } = await scopeWithEvent();
    const rows: Record<string, unknown>[] = [];
    const sealer = sealerOf();
    const writer = { SCOPE: env.SHADOW_BROKER_SCOPE, SUBSTRAT_OUTBOX_LAKE: { send: async (batch: Record<string, unknown>[]) => void rows.push(...batch) }, SUBSTRAT_LAKE_SEALER: sealer };
    expect(lakeWriterBound(writer)).toBe(true);
    expect(await shipLakeFromScript(writer, { id, tenantId: t, scopeId: s })).toBe('shipping');
    expect(rows.map((r) => r['id'])).toEqual([id]);
    expect(JSON.stringify(rows)).not.toContain('held-in-the-scope');
    expect(sealer.markShipped).toHaveBeenCalledWith(t, s, [id]);
    expect(await host.admin.readUndrainedEvents(staff, t, s, 10)).toEqual([]);
  });

  it('leaves the ship to the control plane when the platform does not admit the writer, reading nothing', async () => {
    const { t, s, id } = await scopeWithEvent();
    const send = vi.fn();
    const sealer = sealerOf(false);
    expect(await shipLakeFromScript({ SCOPE: env.SHADOW_BROKER_SCOPE, SUBSTRAT_OUTBOX_LAKE: { send }, SUBSTRAT_LAKE_SEALER: sealer }, { id, tenantId: t, scopeId: s })).toBeNull();
    expect([send.mock.calls.length, sealer.markShipped.mock.calls.length]).toEqual([0, 0]);
    expect(lakeWriterBound({ SCOPE: env.SHADOW_BROKER_SCOPE, SUBSTRAT_LAKE_SEALER: sealer })).toBe(false);
  });

  it('splits a batch the sealer would refuse as one call into calls under both of its bounds, in order', () => {
    const item = (id: string, chars: number) => ({ subjectId: id, plaintext: 'x'.repeat(chars) });
    const bounds = { items: 3, chars: 10 };
    const ids = (calls: { subjectId: string }[][]) => calls.map((call) => call.map((i) => i.subjectId));
    // Over the char bound: a call closes before the payload that would take it past 10.
    expect(ids(sealCallsOf([item('a', 4), item('b', 4), item('c', 4), item('d', 6)], bounds))).toEqual([['a', 'b'], ['c', 'd']]);
    // Over the item bound with small payloads; a payload over the char bound alone travels alone.
    expect(ids(sealCallsOf([item('a', 1), item('b', 1), item('c', 1), item('d', 1), item('e', 11), item('f', 1)], bounds))).toEqual([
      ['a', 'b', 'c'],
      ['d'],
      ['e'],
      ['f'],
    ]);
    expect(sealCallsOf([], bounds)).toEqual([]);
  });
});

