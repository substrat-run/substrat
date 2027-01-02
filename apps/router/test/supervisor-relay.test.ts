import { describe, expect, it } from 'vitest';
import { TEST_ROUTER_KEY } from './wire-key.js';
import { handleSupervisorRelay, supervisorRelayAdmission } from '../src/supervisor-relay.js';
import type { Env } from '../src/worker.js';

/**
 * The broker relay over the supervisor's transport (#3491, Track B). The calling app is the
 * binding's `props`; the tenant and scope are the supervisor's claim, which the directory must hold
 * to a live primary instance of that app before the router writes them as the caller. The entrypoint
 * admits only an app on the router's first-party list (`supervisorRelayAdmission`, RFC §6.4); these
 * tests pass `open` to reach the gates behind it. Past them the relay is the egress path's, which `broker-relay.test.ts`
 * holds; the K-66 lines as a deployment's verifier reads them are `wire-sign-v2.test.ts`'s.
 */

const TENANT = '01JZ0000000000000000TENANT';
const SENDER_SCOPE = '01JZ0000000000000000SENDER';
const OTHER_SCOPE = '01JZ000000000000000000PASS';
const TARGET_SCOPE = '01JZ0000000000000000TARGET';
const MESSAGE_ID = '01JZ00000000000000000MSG01';

/** A control-plane namespace answering `peerCallTarget`, the caller's standing as given, recording what it was asked. */
function directory(callerState: 'ok' | 'unknown' | 'not-primary' = 'ok', environment?: { environment: string; reach?: 'own' | 'none' }) {
  const asked: { tenantId: string; callerScopeId: string; callerVertical: string; vertical: string }[] = [];
  const ns = {
    idFromName: () => 'id',
    get: () => ({
      peerCallTarget: async (tenantId: string, callerScopeId: string, callerVertical: string, vertical: string) => {
        asked.push({ tenantId, callerScopeId, callerVertical, vertical });
        return {
          caller: { state: callerState, status: 'active', ...environment },
          outcome: 'resolved',
          count: 0,
          target: { scope_id: TARGET_SCOPE, tenant_id: tenantId, vertical, deployment_ref: 'billing-01jz', outbound_json: '[]', calls_json: null },
        };
      },
    }),
  };
  return Object.assign(ns as unknown as DurableObjectNamespace, { asked: () => asked });
}

/** A dispatch namespace that accepts every relay, recording the envelope it was sent. */
function dispatch() {
  const sent: unknown[] = [];
  const ns = {
    get: () => ({
      fetch: async (request: Request) => {
        sent.push(await request.json());
        return Response.json({ outcome: 'accepted', duplicate: false });
      },
    }),
  };
  return Object.assign(ns, { sent: () => sent });
}

/** What the uploader writes into the binding's props for a version of `shop`. */
const PROPS = { app: 'shop', calls: [] as string[] };
const SENDER = { tenantId: TENANT, scopeId: SENDER_SCOPE };

const handoff = (message: Record<string, unknown> = {}) => ({
  to: 'billing',
  message: {
    id: MESSAGE_ID,
    kind: 'event',
    scopeId: SENDER_SCOPE,
    type: 'order.placed',
    body: { event: { id: MESSAGE_ID } },
    committedAt: '2026-11-28T10:00:00.000Z',
    ...message,
  },
});

function world(callerState?: 'ok' | 'unknown' | 'not-primary') {
  const cp = directory(callerState);
  const d = dispatch();
  const env = { PLATFORM_SECRET: 'platform-shhh', WIRE_ROUTER_KEY: TEST_ROUTER_KEY, CONTROL_PLANE: cp, DISPATCH: d } as unknown as Env;
  return { env, cp, d };
}

describe('the broker relay over the supervisor transport (#3491)', () => {
  it('names the app from the binding and the scope only once the directory holds it to that app', async () => {
    const { env, cp, d } = world();
    expect(await handleSupervisorRelay(env, PROPS, SENDER, handoff(), 'open')).toEqual({ ok: true, answer: { outcome: 'accepted', duplicate: false } });
    expect(cp.asked()).toEqual([{ tenantId: TENANT, callerScopeId: SENDER_SCOPE, callerVertical: 'shop', vertical: 'billing' }]);
    expect(d.sent()).toEqual([
      { tenantId: TENANT, caller: { app: 'shop', scopeId: SENDER_SCOPE, actor: 'app' }, target: { app: 'billing', scopeId: TARGET_SCOPE }, message: handoff().message },
    ]);
  });

  it('admits nothing while held: every call is a retry naming the binding\'s app, and nothing is read', async () => {
    const { env, cp, d } = world();
    expect(await handleSupervisorRelay(env, PROPS, SENDER, handoff(), 'held')).toEqual({
      ok: false,
      status: 503,
      message: expect.stringContaining("'shop' relays nothing"),
    });
    expect([cp.asked(), d.sent()]).toEqual([[], []]);
  });

  it.each([
    ['no props', undefined],
    ['props with no calls', { app: 'shop' }],
    ['props with a field the uploader does not write', { ...PROPS, tenantId: TENANT }],
  ])('retries a binding carrying %s: the uploader names the app, and nothing else may', async (_label, props) => {
    const { env, cp, d } = world();
    expect(await handleSupervisorRelay(env, props, SENDER, handoff(), 'open')).toMatchObject({ ok: false, status: 503 });
    expect([cp.asked(), d.sent()]).toEqual([[], []]);
  });

  it.each([
    ['a sender naming another app', { ...SENDER, app: 'admin' }, handoff(), undefined, 'one tenant and one scope'],
    ['a message from another scope than the sender', SENDER, handoff({ scopeId: OTHER_SCOPE }), undefined, 'its caller is scope'],
    ['a scope the directory does not hold to the binding\'s app', SENDER, handoff(), 'unknown' as const, "is not an instance of 'shop'"],
    ['a scope that is not a primary instance', SENDER, handoff(), 'not-primary' as const, 'not available from a preview'],
    ['a request to an app the version does not call', SENDER, handoff({ kind: 'request', deadline: 1_900_000_000_000 }), undefined, 'does not declare'],
  ])('refuses %s, finally, before anything is sent', async (_label, sender, h, callerState, message) => {
    const { env, d } = world(callerState);
    expect(await handleSupervisorRelay(env, PROPS, sender, h, 'open')).toEqual({
      ok: true,
      answer: { outcome: 'refused', reason: 'forbidden', message: expect.stringContaining(message) },
    });
    expect(d.sent()).toEqual([]);
  });

  it("carries a named environment's message only where the directory gives it connections of its own (#3491, D-83)", async () => {
    const send = async (environment: { environment: string; reach?: 'own' | 'none' }) => {
      const cp = directory('ok', environment);
      const d = dispatch();
      const env = { PLATFORM_SECRET: 'platform-shhh', WIRE_ROUTER_KEY: TEST_ROUTER_KEY, CONTROL_PLANE: cp, DISPATCH: d, ENVIRONMENT_BROKER_RELAY: 'on' } as unknown as Env;
      return { out: await handleSupervisorRelay(env, PROPS, SENDER, handoff(), 'open'), sent: d.sent() };
    };
    // An environment declared with no effects, or taken back to none: the supervisor's claim is the scope, and it sends nothing.
    const none = await send({ environment: 'staging', reach: 'none' });
    expect(none.out).toMatchObject({ ok: true, answer: { outcome: 'refused', reason: 'forbidden', message: expect.stringContaining('own-connections') } });
    expect(none.sent).toEqual([]);
    const own = await send({ environment: 'staging', reach: 'own' });
    expect(own.out).toEqual({ ok: true, answer: { outcome: 'accepted', duplicate: false } });
    expect(own.sent).toMatchObject([{ target: { app: 'billing', scopeId: TARGET_SCOPE, environment: 'staging' } }]);
  });
});

/** #3491 (owner decision 2026-12-09): before RFC §6.4, only an app named exactly on the first-party list is admitted. */
describe('supervisorRelayAdmission', () => {
  it.each<[string, string | undefined, unknown, 'open' | 'held']>([
    ['unset admits no app', undefined, { app: 'todo', calls: [] }, 'held'],
    ['blank admits no app', '  ', { app: 'todo', calls: [] }, 'held'],
    ['a listed app is admitted', 'ticket0, todo', { app: 'todo', calls: [] }, 'open'],
    ['an owned app is admitted by its exact ID', 'acme/todo', { app: 'acme/todo', calls: [] }, 'open'],
    ['another owner\'s app of the same name is not', 'todo', { app: 'acme/todo', calls: [] }, 'held'],
    ['an app off the list is not', 'todo', { app: 'shop', calls: [] }, 'held'],
    ['there is no fleet-wide value', 'all', { app: 'todo', calls: [] }, 'held'],
    ['one malformed entry refuses the whole list', 'todo,Not An App', { app: 'todo', calls: [] }, 'held'],
    ['props naming no app are held', 'todo', undefined, 'held'],
  ])('%s', (_name, setting, props, expected) => {
    expect(supervisorRelayAdmission(setting, props)).toBe(expected);
  });
});
