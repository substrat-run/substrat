import { describe, expect, it } from 'vitest';
import { TEST_ROUTER_KEY } from './wire-key.js';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts';
import { handleBrokerRelay, type Env } from '../src/worker.js';

/**
 * The router's broker relay (K-74, #3469): one app's broker hands another's a message. The gates are
 * the peer call's (#1706), so the relay is no weaker than it: who calls is the dispatch's, the
 * message's scope is held to a live primary instance of that app in its tenant, a request is held
 * to `substrat.calls`, and the K-66 lines on the envelope are the router's. What the receiving
 * broker does with it is the shared suite's (contract-tests `broker-relay-suite.ts`).
 */

const TENANT = '01JZ0000000000000000TENANT';
const SENDER_SCOPE = '01JZ0000000000000000SENDER';
/** Another scope of the same app in the tenant: its primary, say, which a fork's dispatch might name. */
const PRIMARY_SCOPE = '01JZ000000000000000000PASS';
const TARGET_SCOPE = '01JZ0000000000000000TARGET';
const MESSAGE_ID = '01JZ00000000000000000MSG01';
const SECRET = 'platform-shhh';

interface DirectoryShape {
  callerState?: 'ok' | 'unknown' | 'not-primary' | 'inactive';
  outcome?: 'resolved' | 'not-installed' | 'ambiguous' | 'bound-unavailable';
  /** D-83 (#3530 step 5): the named environment the caller is the scope of. */
  environment?: string;
  /** D-83 (#3530): the environment of the target app it was paired with, when not its own name's. */
  pair?: string;
  /** #3491: the caller's connection reach, as the directory says it beside `environment`. */
  reach?: 'all' | 'own' | 'none';
}

/** A control-plane namespace answering `peerCallTarget`, recording what it was asked. */
function directory(shape: DirectoryShape = {}) {
  const asked: { tenantId: string; callerScopeId: string; callerVertical: string; vertical: string }[] = [];
  const outcome = shape.outcome ?? 'resolved';
  const ns = {
    idFromName: () => 'id',
    get: () => ({
      peerCallTarget: async (tenantId: string, callerScopeId: string, callerVertical: string, vertical: string) => {
        asked.push({ tenantId, callerScopeId, callerVertical, vertical });
        return {
          caller: {
            state: shape.callerState ?? 'ok', status: 'active',
            ...(shape.environment ? { environment: shape.environment } : {}),
            ...(shape.pair ? { pair: shape.pair } : {}),
            ...(shape.reach ? { reach: shape.reach } : {}),
          },
          outcome,
          count: 0,
          target:
            outcome === 'resolved'
              ? { scope_id: TARGET_SCOPE, tenant_id: tenantId, vertical, deployment_ref: 'billing-01jz', outbound_json: '[]', calls_json: null }
              : null,
        };
      },
    }),
  };
  return Object.assign(ns as unknown as DurableObjectNamespace, { asked: () => asked });
}

/** A dispatch namespace answering every call with `status` and `body`, recording what it was sent. */
function dispatch(status = 200, body: unknown = { outcome: 'accepted', duplicate: false }) {
  const seen: { name: string; request: Request; text: string; options: unknown }[] = [];
  const ns = {
    get: (name: string, _args?: unknown, options?: unknown) => ({
      fetch: async (request: Request) => {
        seen.push({ name, request, text: await request.text(), options });
        return new Response(status === 404 ? 'Not Found' : JSON.stringify(body), { status });
      },
    }),
  };
  return Object.assign(ns, { seen: () => seen });
}

/** The dispatch parameters egress reads: the calling app, and the scope its dispatch served. */
const caller = (over: Record<string, unknown> = {}) => ({
  vertical: 'shop',
  tenantId: TENANT,
  scopeId: SENDER_SCOPE,
  calls: ['billing'],
  depth: 0,
  ...over,
});

const handoff = (message: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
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
  ...over,
});

const relay = (env: Partial<Env>, c: unknown, h: unknown) =>
  handleBrokerRelay({ PLATFORM_SECRET: SECRET, WIRE_ROUTER_KEY: TEST_ROUTER_KEY, ...env } as unknown as Env, c, h);

describe('the broker relay (K-74, #3469)', () => {
  it('carries a message to the receiving instance, the caller written from the dispatch', async () => {
    const cp = directory();
    const d = dispatch();
    expect(await relay({ CONTROL_PLANE: cp, DISPATCH: d as never }, caller(), handoff())).toEqual({
      ok: true,
      answer: { outcome: 'accepted', duplicate: false },
    });
    // The message's scope is what the directory holds to an instance of the calling app, in its tenant.
    expect(cp.asked()).toEqual([{ tenantId: TENANT, callerScopeId: SENDER_SCOPE, callerVertical: 'shop', vertical: 'billing' }]);
    const [sent] = d.seen();
    expect(sent!.name).toBe('billing-01jz');
    expect(new URL(sent!.request.url).pathname).toBe('/internal/broker-relay');
    expect(sent!.request.headers.get(PLATFORM_SECRET_HEADER)).toBe(SECRET);
    expect(JSON.parse(sent!.text)).toEqual({
      tenantId: TENANT,
      caller: { app: 'shop', scopeId: SENDER_SCOPE, actor: 'app' },
      target: { app: 'billing', scopeId: TARGET_SCOPE },
      message: handoff().message,
    });
  });

  it('refuses a handoff that names its own caller: the sender has no field for one', async () => {
    const d = dispatch();
    const out = await relay({ CONTROL_PLANE: directory(), DISPATCH: d as never }, caller(), handoff({}, { caller: { app: 'admin' } }));
    expect(out).toMatchObject({ ok: true, answer: { outcome: 'refused', reason: 'forbidden' } });
    expect(d.seen()).toHaveLength(0);
  });

  it('refuses a message naming a scope other than the one its call was dispatched for', async () => {
    // A fork's dispatch naming its app's primary, which the directory would call live and primary.
    const cp = directory();
    const d = dispatch();
    const out = await relay({ CONTROL_PLANE: cp, DISPATCH: d as never }, caller(), handoff({ scopeId: PRIMARY_SCOPE }));
    expect(out).toMatchObject({ ok: true, answer: { outcome: 'refused', reason: 'forbidden', message: expect.stringContaining('dispatched for') } });
    expect(cp.asked()).toHaveLength(0);
    expect(d.seen()).toHaveLength(0);
  });

  it('refuses a message from a scope that is not a live primary instance of the calling app', async () => {
    for (const callerState of ['unknown', 'not-primary'] as const) {
      const d = dispatch();
      const out = await relay({ CONTROL_PLANE: directory({ callerState }), DISPATCH: d as never }, caller(), handoff());
      expect(out).toMatchObject({ ok: true, answer: { outcome: 'refused', reason: 'forbidden' } });
      expect(d.seen()).toHaveLength(0);
    }
  });

  it('refuses a named environment\'s scope though its peer call has a pair, while the router is not switched to relay between environments (D-83)', async () => {
    const d = dispatch();
    const out = await relay({ CONTROL_PLANE: directory({ environment: 'staging' }), DISPATCH: d as never }, caller(), handoff());
    expect(out).toMatchObject({ ok: true, answer: { outcome: 'refused', reason: 'forbidden', message: expect.stringContaining('preview') } });
    expect(d.seen()).toHaveLength(0);
  });

  it('switched on, relays a named environment\'s message to its pair\'s broker, as no install, naming the pair\'s environment (D-83, #3530)', async () => {
    const on = { ENVIRONMENT_BROKER_RELAY: 'on' };
    for (const [shape, environment] of [
      [{ environment: 'staging', reach: 'own' }, 'staging'],
      [{ environment: 'qa', pair: 'staging', reach: 'own' }, 'staging'],
    ] as const) {
      const d = dispatch();
      expect(await relay({ ...on, CONTROL_PLANE: directory(shape), DISPATCH: d as never }, caller(), handoff())).toEqual({
        ok: true, answer: { outcome: 'accepted', duplicate: false },
      });
      const [sent] = d.seen();
      expect(JSON.parse(sent!.text).target).toEqual({ app: 'billing', scopeId: TARGET_SCOPE, environment });
      expect(sent!.options).toMatchObject({ outbound: { OUTBOUND_POLICY: { scope: TARGET_SCOPE, primary: false } } });
    }
    // Production's install still relays to production's, unchanged; a named environment with no pair is refused.
    const d = dispatch();
    await relay({ ...on, CONTROL_PLANE: directory(), DISPATCH: d as never }, caller(), handoff());
    expect(JSON.parse(d.seen()[0]!.text).target).toEqual({ app: 'billing', scopeId: TARGET_SCOPE });
    expect(d.seen()[0]!.options).toMatchObject({ outbound: { OUTBOUND_POLICY: { primary: true } } });
    const unpaired = dispatch();
    expect(await relay({ ...on, CONTROL_PLANE: directory({ environment: 'qa', outcome: 'not-installed', reach: 'own' }), DISPATCH: unpaired as never }, caller(), handoff()))
      .toMatchObject({ ok: true, answer: { outcome: 'refused', reason: 'forbidden' } });
    expect(unpaired.seen()).toHaveLength(0);
  });

  it('switched on, sends nothing from an environment given no connections of its own, a preview or a fork, though each has a pair (#3491)', async () => {
    const on = { ENVIRONMENT_BROKER_RELAY: 'on' };
    const shapes: DirectoryShape[] = [
      // Declared with no effects, or taken back to none with messages still owed: the directory's reach is `none`.
      { environment: 'staging', reach: 'none' },
      // A directory from before says no reach at all: refused, never read as `own`.
      { environment: 'staging' },
      // A preview no environment names, and a fork: the directory holds neither to a live primary instance.
      { callerState: 'not-primary' },
    ];
    for (const shape of shapes) {
      const d = dispatch();
      expect(await relay({ ...on, CONTROL_PLANE: directory(shape), DISPATCH: d as never }, caller(), handoff()))
        .toMatchObject({ ok: true, answer: { outcome: 'refused', reason: 'forbidden' } });
      expect(d.seen()).toHaveLength(0);
    }
    const d = dispatch();
    expect(await relay({ ...on, CONTROL_PLANE: directory({ environment: 'staging', reach: 'none' }), DISPATCH: d as never }, caller(), handoff()))
      .toMatchObject({ answer: { message: expect.stringContaining('own-connections') } });
  });

  it('holds a request to the outgoing calls the caller declared, and an event not', async () => {
    const undeclared = caller({ calls: ['crm'] });
    const request = handoff({ kind: 'request', deadline: Date.parse('2026-11-28T10:01:00Z') });
    const refused = await relay({ CONTROL_PLANE: directory(), DISPATCH: dispatch() as never }, undeclared, request);
    expect(refused).toMatchObject({ ok: true, answer: { outcome: 'refused', reason: 'forbidden', message: expect.stringContaining('substrat.dependencies') } });
    expect(await relay({ CONTROL_PLANE: directory(), DISPATCH: dispatch() as never }, caller(), request)).toMatchObject({ ok: true, answer: { outcome: 'accepted' } });
    expect(await relay({ CONTROL_PLANE: directory(), DISPATCH: dispatch() as never }, undeclared, handoff())).toMatchObject({ ok: true, answer: { outcome: 'accepted' } });
  });

  it('refuses a target not installed in the tenant, and reads one that cannot answer now as a retry', async () => {
    expect(await relay({ CONTROL_PLANE: directory({ outcome: 'not-installed' }), DISPATCH: dispatch() as never }, caller(), handoff())).toMatchObject({
      ok: true,
      answer: { outcome: 'refused' },
    });
    expect(await relay({ CONTROL_PLANE: directory(), DISPATCH: dispatch(503) as never }, caller(), handoff())).toMatchObject({ ok: false, status: 503 });
  });

  it('answers no-broker for a receiving deployment without the door: the mixed fleet', async () => {
    expect(await relay({ CONTROL_PLANE: directory(), DISPATCH: dispatch(404) as never }, caller(), handoff())).toEqual({
      ok: true,
      answer: { outcome: 'no-broker' },
    });
  });
});
