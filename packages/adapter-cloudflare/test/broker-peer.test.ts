/**
 * D-90 (§5), K-74 on the Durable Object: the shared peer suite through the platform's broker wiring
 * (`ShadowDeliveryBrokerDO`, test/worker.ts), whose peer receiver reads and settles a scope's intent
 * over its RPC and asks the suite's own delivery, made with no I/O inside the broker. The live
 * receiver's asks are answered after the pass (test/worker.ts says why).
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { PEER_INVOKE_KIND, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { brokerPeerContractSuite, type DriveHandler } from '@substrat-run/contract-tests';
import { brokerName, PEER_RECEIVER, ulid, type BrokerMessage, type DeliveryMode, type HandOffOptions } from '@substrat-run/kernel';
import { askControlPlaneToDeliverPeer } from '../src/delivery-broker-platform.js';
import { CloudflareScopeHost } from './test-host.js';
import { brokerShadowTest, DELIVERY_BROKER_APP, type ShadowDeliveryBrokerDO } from './worker.js';

const brokerOf = (t: TenantId) => env.SHADOW_DELIVERY_BROKER.get(env.SHADOW_DELIVERY_BROKER.idFromName(brokerName(t, DELIVERY_BROKER_APP)));
const scopeOf = (s: ScopeId) =>
  env.SHADOW_BROKER_SCOPE.get(env.SHADOW_BROKER_SCOPE.idFromName(s)) as unknown as {
    applyDeliveryMode(t: TenantId, s: ScopeId, mode: DeliveryMode, environment?: string, lake?: boolean, relay?: boolean, peer?: boolean): Promise<void>;
  };

brokerPeerContractSuite('adapter-cloudflare', async () => {
  const host = new CloudflareScopeHost({ scope: env.SHADOW_BROKER_SCOPE, controlPlane: env.CONTROL_PLANE });
  let drive: DriveHandler = async () => 'not-live';
  return {
    host,
    applyMode: (t, s, peer) => scopeOf(s).applyDeliveryMode(t, s, 'live', undefined, false, false, peer),
    handOff: async (t, messages, options) =>
      void (await (brokerOf(t) as unknown as { handOff(m: BrokerMessage[], o?: HandOffOptions): Promise<unknown> }).handOff(messages, options)),
    deliverDue: async (t) => {
      // Every retry due now, as the suite asks: a pass reads `next_at` against the clock.
      await runInDurableObject(brokerOf(t), async (i, state) => {
        state.storage.sql.exec("UPDATE broker_deliveries SET next_at = 0 WHERE state = 'pending'");
        await (i as unknown as ShadowDeliveryBrokerDO).drive();
      });
      for (const ask of brokerShadowTest().asks.splice(0)) await drive(ask);
    },
    setDrive: (handler) => void (drive = handler),
    setPeer: (handler) => void (brokerShadowTest().peer = handler),
    cleanup: async () => {
      delete brokerShadowTest().peer;
    },
  };
});

describe('the platform broker’s peer receiver with no hosted delivery (D-90)', () => {
  it('hands a peer call to the live receiver, so the drain runs it as before', async () => {
    const host = new CloudflareScopeHost({ scope: env.SHADOW_BROKER_SCOPE, controlPlane: env.CONTROL_PLANE });
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `peer-off-${t.slice(-6).toLowerCase()}`, name: 'Peer' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: DELIVERY_BROKER_APP });
    await host.admin.activateScope(staff, t, s);
    await scopeOf(s).applyDeliveryMode(t, s, 'live', undefined, false, false, true);
    delete brokerShadowTest().peer;
    const id = await (await host.getScope(principalId.parse(ulid()), t, s)).invoke<string>('platform/request', {
      kind: PEER_INVOKE_KIND,
      payload: { vertical: 'answering-app', operation: 'doc/write' },
    });
    await runInDurableObject(brokerOf(t), (i) => (i as unknown as ShadowDeliveryBrokerDO).drive());
    const owed = await runInDurableObject(brokerOf(t), (_i, state) =>
      state.storage.sql.exec('SELECT receiver FROM broker_deliveries WHERE message_id = ?', id).toArray().map((r) => r.receiver),
    );
    expect(owed).toEqual([PEER_RECEIVER]);
    expect(brokerShadowTest().asks.splice(0)).toEqual([{ tenantId: t, scopeId: s, intentId: id }]);
  });
});

describe('the hosted transport: the broker asks the control plane to deliver one queued peer call (D-90)', () => {
  it('names only the scope and the intent, over the drain door, and reads the answer strictly', async () => {
    const origin = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}));
    const asked: { url: string; headers: [string, string][]; body: unknown }[] = [];
    const replies: { status: number; body: unknown }[] = [];
    const door = {
      fetch: async (url: string, init: RequestInit) => {
        asked.push({ url, headers: [...new Headers(init.headers)], body: JSON.parse(String(init.body)) });
        const next = replies.shift()!;
        return Response.json(next.body, { status: next.status });
      },
    };
    // The credential stays on every script until it is withdrawn: the door wins beside it, as for every ask.
    const env0 = { SUBSTRAT_SCOPE_PROMPTS: door, CONTROL_PLANE_URL: 'https://control-plane.peer.test', PLATFORM_SECRET: 'secret' };
    const m = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), id: ulid() };
    const settle = { status: 'done', result: { invoked: 'doc/write', result: null, deliveryPath: 'broker' }, event: null };
    replies.push(
      { status: 200, body: { wake: { broker: 'live', brokerPeer: true }, peer: { settle } } },
      { status: 200, body: { wake: { broker: 'live' }, peer: { owned: false } } },
      { status: 200, body: { peer: { deferred: true, reason: 'the scope is held' } } },
      // A control plane from before this transport answers a drain report; a broker it declines, `declined`.
      { status: 200, body: { drained: 0, done: 0, failed: 0, pending: 0, wake: { broker: 'live' } } },
      { status: 200, body: { broker: 'declined', wake: { broker: 'off' } } },
      { status: 503, body: { code: 'unavailable' } },
    );
    expect(await askControlPlaneToDeliverPeer(env0, m)).toEqual({ settle });
    expect(await askControlPlaneToDeliverPeer(env0, m)).toEqual({ owned: false });
    expect(await askControlPlaneToDeliverPeer(env0, m)).toEqual({ deferred: true, reason: 'the scope is held' });
    expect(await askControlPlaneToDeliverPeer(env0, m)).toEqual({ owned: false });
    expect(await askControlPlaneToDeliverPeer(env0, m)).toEqual({ owned: false });
    // A failure is retried by the broker: nothing settles and nothing is handed back on it.
    await expect(askControlPlaneToDeliverPeer(env0, m)).rejects.toMatchObject({ status: 503 });
    for (const a of asked) {
      expect(a).toEqual({
        url: 'https://control-plane/internal/drain-scope',
        headers: [['content-type', 'application/json']],
        body: { tenantId: m.tenantId, scopeId: m.scopeId, platformRequests: false, events: false, broker: true, peerIntent: m.id },
      });
    }
    // A script with no control plane to ask leaves the call to the drain, which has none either.
    expect(await askControlPlaneToDeliverPeer({}, m)).toEqual({ owned: false });
    expect(origin).not.toHaveBeenCalled();
    origin.mockRestore();
  });
});
