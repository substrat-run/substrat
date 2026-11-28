/**
 * The receiving end of broker to broker (K-74, #3469): `/internal/broker-relay`. It hands what the
 * router carried to this deployment's broker, behind the platform gate every `/internal` verb shares,
 * and refuses a body whose caller is not the one a verified version 2 envelope names (K-66). With no
 * broker it answers 404, which the router reads as `no-broker`.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { PLATFORM_SECRET_HEADER, scopeId, tenantId, type RelayEnvelope } from '@substrat-run/contracts';
import { recordWireVerifiedCaller } from '@substrat-run/contracts/wire-signing';
import { ulid } from '@substrat-run/kernel';
import { mountPlatformSurface, type VerticalScopeHost } from '../src/index.js';

type Env = { PLATFORM_SECRET: string };
const SECRET = 'sekret';
const ENV: Env = { PLATFORM_SECRET: SECRET };

const envelope = (): RelayEnvelope => ({
  tenantId: tenantId.parse(ulid()),
  caller: { app: 'shop', scopeId: scopeId.parse(ulid()), actor: 'app' },
  target: { app: 'billing', scopeId: scopeId.parse(ulid()) },
  message: { id: ulid(), kind: 'event', scopeId: scopeId.parse(ulid()), type: 'order.placed', body: { event: {} }, committedAt: '2026-11-28T10:00:00.000Z' },
});

const mounted = (broker: { acceptRelayed(e: RelayEnvelope): Promise<unknown> } | null) => {
  const taken: { tenant: string; envelope: RelayEnvelope }[] = [];
  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => ({}) as unknown as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'admin',
    ...(broker
      ? {
          deliveryBroker: (_env: Env, tenant: string) => ({
            acceptRelayed: async (e: RelayEnvelope) => {
              taken.push({ tenant, envelope: e });
              return broker.acceptRelayed(e) as never;
            },
          }),
        }
      : {}),
  });
  const send = (body: unknown, opts: { secret?: boolean; verified?: { callerApp: string; callerScope: string } } = {}) => {
    const request = new Request('http://vertical/internal/broker-relay', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(opts.secret === false ? {} : { [PLATFORM_SECRET_HEADER]: SECRET }) },
      body: JSON.stringify(body),
    });
    if (opts.verified) {
      recordWireVerifiedCaller(request, { v: 2, kind: 'call', iss: 'router', actor: 'app', ...opts.verified } as never);
    }
    return app.request(request, undefined, ENV);
  };
  return { send, taken };
};

describe('/internal/broker-relay (K-74, #3469)', () => {
  it("hands the envelope to the tenant's broker and answers what it answers", async () => {
    const { send, taken } = mounted({ acceptRelayed: async () => ({ outcome: 'accepted', duplicate: true }) });
    const e = envelope();
    const res = await send(e);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: 'accepted', duplicate: true });
    expect(taken).toEqual([{ tenant: e.tenantId, envelope: e }]);
  });

  it('answers 404 with no broker, so the router reads the mixed fleet as no-broker', async () => {
    const res = await mounted(null).send(envelope());
    expect(res.status).toBe(404);
  });

  it('takes nothing without the platform credential, or with a field the router never writes', async () => {
    const { send, taken } = mounted({ acceptRelayed: async () => ({ outcome: 'accepted', duplicate: false }) });
    expect((await send(envelope(), { secret: false })).status).toBe(403);
    expect((await send({ ...envelope(), principal: 'someone' })).status).toBe(400);
    expect(taken).toHaveLength(0);
  });

  it('refuses a body whose caller is not the one the verified envelope names, and takes one that is', async () => {
    const { send, taken } = mounted({ acceptRelayed: async () => ({ outcome: 'accepted', duplicate: false }) });
    const e = envelope();
    expect((await send(e, { verified: { callerApp: 'admin-tools', callerScope: e.caller.scopeId } })).status).toBe(403);
    expect((await send(e, { verified: { callerApp: e.caller.app, callerScope: ulid() } })).status).toBe(403);
    expect(taken).toHaveLength(0);
    expect((await send(e, { verified: { callerApp: e.caller.app, callerScope: e.caller.scopeId } })).status).toBe(200);
    expect(taken).toHaveLength(1);
  });
});
