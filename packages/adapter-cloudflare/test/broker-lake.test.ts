/**
 * A6 (#3472) on the Durable Object: the shared lake-subscriber suite through the platform's broker
 * wiring (`ShadowDeliveryBrokerDO`, test/worker.ts) and its scopes, which hand off by mode. The lake
 * receiver's ask is answered by the suite's own decision inside the broker, and the ship that answer
 * implies runs after the pass: workerd refuses I/O made inside one object on another's behalf. The
 * real ask and its answer are the supplied class's test (`askControlPlaneToShip`).
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { brokerLakeContractSuite, type LakeShipHandler } from '@substrat-run/contract-tests';
import { brokerName, ulid, webCryptoSecretBox, type DeliveryMode } from '@substrat-run/kernel';
import { askControlPlaneToShip, lakeShipAnswerOf } from '../src/delivery-broker-platform.js';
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
