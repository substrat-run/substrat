/**
 * The receiving end of broker to broker (K-74, #3469): `/internal/broker-relay`. It hands what the
 * router carried to this deployment's broker, behind the platform gate every `/internal` verb shares,
 * and refuses a body whose caller is not the one a verified version 2 envelope names (K-66). With no
 * broker it answers 404, which the router reads as `no-broker`.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { PLATFORM_SECRET_HEADER, scopeId, tenantId, type RelayEnvelope, type SignedRelayProof } from '@substrat-run/contracts';
import { recordWireVerifiedCaller, WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER } from '@substrat-run/contracts/wire-signing';
import { brokerName, ulid } from '@substrat-run/kernel';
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

const mounted = (broker: { acceptRelayed(e: RelayEnvelope): Promise<unknown> } | null, bound: Record<string, unknown> = {}) => {
  const taken: { tenant: string; envelope: RelayEnvelope; environment?: string }[] = [];
  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => ({}) as unknown as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'admin',
    ...(broker
      ? {
          deliveryBroker: (_env: Env, tenant: string, environment?: string) => ({
            acceptRelayed: async (e: RelayEnvelope) => {
              taken.push({ tenant, envelope: e, ...(environment === undefined ? {} : { environment }) });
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
    return app.request(request, undefined, { ...ENV, ...bound });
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

  it("hands a relay between two environments' brokers to the receiving environment's broker (D-83, #3530)", async () => {
    const { send, taken } = mounted({ acceptRelayed: async () => ({ outcome: 'accepted', duplicate: false }) });
    const e = envelope();
    const paired = { ...e, target: { ...e.target, environment: 'staging' } };
    expect((await send(paired)).status).toBe(200);
    expect(taken).toEqual([{ tenant: e.tenantId, envelope: paired, environment: 'staging' }]);
    // Production is never named: it is the envelope that names no environment.
    expect((await send({ ...e, target: { ...e.target, environment: 'prod' } })).status).toBe(400);
    expect(taken).toHaveLength(1);
  });

  it('hands the envelope to the broker the platform supplies when the deployment names none (#3471)', async () => {
    const taken: { broker: string; envelope: RelayEnvelope }[] = [];
    const ns = {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        acceptRelayed: async (e: RelayEnvelope) => (taken.push({ broker: name, envelope: e }), { outcome: 'accepted', duplicate: false }),
      }),
    };
    const { send } = mounted(null, { SUBSTRAT_DELIVERY_BROKER: ns, SUBSTRAT_VERTICAL: 'acme/billing' });
    const e = envelope();
    const staging = { ...e, target: { ...e.target, environment: 'staging' } };
    expect(await (await send(e)).json()).toEqual({ outcome: 'accepted', duplicate: false });
    expect((await send(staging)).status).toBe(200);
    expect(taken).toEqual([
      { broker: brokerName(e.tenantId, 'acme/billing'), envelope: e },
      { broker: brokerName(e.tenantId, 'acme/billing', 'staging'), envelope: staging },
    ]);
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

describe('/internal/broker-relay with the supervisor switch on (#3466)', () => {
  type SwitchedEnv = Env & { SUBSTRAT_SUPERVISOR_SIGNED_RELAY: string };
  const switched = (supervisor?: () => Promise<unknown>) => {
    const handed: { scopeId: string; proof: SignedRelayProof }[] = [];
    const brokered: RelayEnvelope[] = [];
    const app = new Hono<{ Bindings: SwitchedEnv }>();
    mountPlatformSurface<SwitchedEnv>(app, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () =>
        ({
          relaySignedLocal: async (scope: string, proof: SignedRelayProof) => {
            handed.push({ scopeId: scope, proof });
            return supervisor ? supervisor() : { outcome: 'accepted', duplicate: false };
          },
        }) as unknown as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'admin',
      deliveryBroker: () => ({ acceptRelayed: async (e: RelayEnvelope) => (brokered.push(e), { outcome: 'accepted', duplicate: false }) }),
    });
    const send = (text: string, wire: Record<string, string>) =>
      app.request(
        new Request('http://vertical/internal/broker-relay', {
          method: 'POST',
          headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET, ...wire },
          body: text,
        }),
        undefined,
        { ...ENV, SUBSTRAT_SUPERVISOR_SIGNED_RELAY: 'on' },
      );
    return { send, handed, brokered };
  };

  it("hands the wire headers and the exact body to the target scope's supervisor, never to the broker", async () => {
    const { send, handed, brokered } = switched();
    const e = envelope();
    const text = JSON.stringify(e, null, 1);
    const res = await send(text, { [WIRE_ENVELOPE_HEADER]: 'the-envelope', [WIRE_SIGNATURE_HEADER]: 'the-signature' });
    expect(await res.json()).toEqual({ outcome: 'accepted', duplicate: false });
    expect(handed).toEqual([{ scopeId: e.target.scopeId, proof: { envelope: 'the-envelope', signature: 'the-signature', body: text } }]);
    expect(brokered).toEqual([]);
  });

  it("answers a supervisor's throw with a 503 the sender retries, never an unclassified 400", async () => {
    // Across the Durable Object hop only the message survives, as here: a plain Error.
    const { send, brokered } = switched(() => Promise.reject(new Error('scope supervisor: a relay refused for now: it carries no version 2 router signature')));
    const res = await send(JSON.stringify(envelope()), { [WIRE_ENVELOPE_HEADER]: 'a-v1-envelope', [WIRE_SIGNATURE_HEADER]: 'the-signature' });
    expect(res.status).toBe(503);
    expect(res.headers.get('content-type')).toMatch(/application\/problem\+json/);
    expect(brokered).toEqual([]);
  });

  it('refuses a relay carrying no envelope with a 503, so the sender retries, and hands nothing on', async () => {
    const { send, handed, brokered } = switched();
    const res = await send(JSON.stringify(envelope()), { [WIRE_SIGNATURE_HEADER]: 'the-signature' });
    expect(res.status).toBe(503);
    expect(handed).toEqual([]);
    expect(brokered).toEqual([]);
  });
});
