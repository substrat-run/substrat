import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONNECTOR_CALL_PATH, CONNECTOR_DESCRIBE_PATH, CONNECTOR_PROBE_PATH, PLATFORM_SECRET_HEADER, connectorScriptCallBody, mintConnectorCallNonce, readConnectorCallFrame, type ConnectorCallByteStream } from '@substrat-run/contracts';
import { handleConnectorCall, handleConnectorScriptCall, handleConnectorScriptDescribe, type Env } from '../src/worker.js';

/**
 * The router's connector-call entrypoint (vertical-connectors.md §6.3). What it owes: a
 * connector runs under the outbound policy of the version it was dispatched to, and nothing
 * incoherent is dispatched at all.
 */

const TENANT = '01JZ0000000000000000TENANT';
const OTHER_TENANT = '01JZ00000000000000000THER0';
const SCOPE = '01JZ0000000000000000SC0PE0';
const OTHER_SCOPE = '01JZ0000000000000000SC0PE1';
const SECRET = 'platform-shhh';

const CONNECTION = {
  id: '01JZ00000000000000C0NNECT0',
  tenantId: TENANT,
  vertical: 'acme-crm',
  provider: 'acme.docbox',
  externalAccountRef: null,
  expiresAt: null,
  secret: { user: 'u', password: 'p' },
};
const BINDING = { scopeId: SCOPE, operation: 'docs/land', permission: 'documents:land', options: {}, declared: {}, boundAt: '2026-10-01T00:00:00.000Z' };

/** A delivered event, as the drain hands one over. */
const EVENT = {
  id: '01JZ000000000000000000EVT0',
  type: 'protocol.signatures-requested',
  schemaVersion: 1,
  tenantId: TENANT,
  scopeId: SCOPE,
  actor: '01JZ0000000000000000ACT0RR',
  entity: { entityType: 'protocol', entityId: 'inst-1' },
  occurredAt: '2026-12-01T09:00:00.000Z',
  piiClass: 'none',
  payload: {},
};

const target = (over: Record<string, unknown> = {}) => ({
  deploymentRef: 'acme-crm--v3',
  slug: 'acme-crm',
  tenantId: TENANT,
  scopeId: SCOPE,
  hosts: ['api.docbox.example'],
  ...over,
});
const sweep = (over: Record<string, unknown> = {}) => ({
  role: 'sweep',
  provider: 'acme.docbox',
  connection: CONNECTION,
  binding: BINDING,
  state: [],
  ...over,
});

/** A dispatch namespace recording the script, the outbound parameters and the request. */
function dispatch(response: () => Response = () => Response.json({ ok: true, result: { landed: 2, more: false }, state: [], uses: [] })) {
  const seen: { name: string; outbound: Record<string, unknown> | undefined; request?: Request }[] = [];
  const ns = {
    get: (name: string, _args: unknown, options?: { outbound?: Record<string, unknown> }) => {
      const entry: (typeof seen)[number] = { name, outbound: options?.outbound };
      seen.push(entry);
      return {
        fetch: async (request: Request) => {
          entry.request = request;
          return response();
        },
      } as unknown as Fetcher;
    },
  };
  return Object.assign(ns, { seen: () => seen });
}

/** The directory, as a connector call asks it: what the script runs on, and the team's own list for the app. */
const directory = (host: () => unknown = () => undefined, policy: () => unknown = () => null) =>
  ({ idFromName: (n: string) => n, get: () => ({ deploymentPlatformHost: async () => host(), egressPolicyOf: async () => policy() }) }) as unknown as DurableObjectNamespace;

const call = (env: Partial<Env>, t: unknown, r: unknown, context?: unknown) =>
  handleConnectorCall({ PLATFORM_SECRET: SECRET, CONTROL_PLANE: directory(), ...env } as unknown as Env, t, r, context);

afterEach(() => vi.restoreAllMocks());

describe("a connector's call into a release on the platform's host (D-91)", () => {
  const digest = 'a'.repeat(64);
  const fails = () => { throw new Error('away'); };
  it.each<[string, DurableObjectNamespace, unknown]>([
    ["names the build and the team's own list", directory(() => ({ verticalSlug: 'acme-crm', digest }), () => ({ deny: ['a.example'] })), { digest, egressPolicy: { deny: ['a.example'] } }],
    ['names a team with no list as that', directory(() => ({ verticalSlug: 'acme-crm', digest })), { digest, egressPolicy: null }],
    ['never reads a list that is not one as none', directory(() => ({ verticalSlug: 'acme-crm', digest }), () => undefined), { digest, egressPolicy: 'unreadable' }],
    ["marks nothing on a script of the app's own", directory(() => ({ verticalSlug: 'acme-crm', digest: null })), undefined],
    ['says it does not know for a record of another app', directory(() => ({ verticalSlug: 'acme-other', digest })), 'unknown'],
    ['says it does not know when the record cannot be read', directory(fails), 'unknown'],
    ['says it does not know when the list cannot be read', directory(() => ({ verticalSlug: 'acme-crm', digest }), fails), 'unknown'],
  ])('%s', async (_, CONTROL_PLANE, hostRelease) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ns = dispatch();
    expect((await call({ DISPATCH: ns, CONTROL_PLANE }, target(), sweep())).status).toBe(200);
    expect((ns.seen()[0]!.outbound!.OUTBOUND_POLICY as { hostRelease?: unknown }).hostRelease).toEqual(hostRelease);
  });
});

describe('ConnectorCalls', () => {
  it.each([
    ['PLATFORM_SECRET', { PLATFORM_SECRET: undefined }],
    ['DISPATCH', { DISPATCH: undefined }],
  ])('refuses every call, loudly, when %s is missing', async (_, missing) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ns = dispatch();
    const out = await call({ DISPATCH: ns, ...missing } as Partial<Env>, target(), sweep());
    expect(out.status).toBe(503);
    expect(ns.seen()).toHaveLength(0);
    expect(error).toHaveBeenCalled();
  });

  it.each([
    ['a target with no deployment', target({ deploymentRef: '' }), sweep()],
    ['a target with a host outside the grammar', target({ hosts: ['*'] }), sweep()],
    ['a request with no role', target(), { provider: 'acme.docbox' }],
  ])('answers 400 without dispatching for %s', async (_, t, r) => {
    const ns = dispatch();
    const out = await call({ DISPATCH: ns }, t, r);
    expect(out).toEqual({ status: 400, body: { error: expect.stringMatching(/connector call refused: the (target|request) is malformed/) } });
    expect(ns.seen()).toHaveLength(0);
  });

  it.each([
    ['a connection of another tenant', target({ tenantId: OTHER_TENANT }), sweep(), /another tenant/],
    ['a connection of another app', target({ slug: 'acme-other' }), sweep(), /another app/],
    ['a sweep of another scope', target({ scopeId: OTHER_SCOPE }), sweep(), /sweep call names another scope/],
    ['a bind with no target scope', target({ scopeId: null }), { role: 'bind', provider: 'acme.docbox', connection: CONNECTION, scopeId: SCOPE, options: {} }, /bind call is scoped, and its target names no scope/],
    ['a probe whose target names a scope', target(), { role: 'probe', provider: 'acme.docbox', connection: CONNECTION, state: [] }, /probe call is connection-level/],
    ['a whole-connection sweep whose target names a scope (#3376)', target(), { role: 'sweep-connection', provider: 'acme.docbox', connection: CONNECTION, bindings: [BINDING], state: [] }, /sweep-connection call is connection-level/],
    ['a stored connection\'s probe whose target carries a typed credential (#3476)', target({ scopeId: null, candidate: 'sealed-token' }), { role: 'probe', provider: 'acme.docbox', connection: CONNECTION, state: [] }, /probe call tries no typed credential/],
    ['a probe-candidate whose target names a scope', target(), { role: 'probe-candidate', provider: 'acme.docbox', secret: { user: 'u' } }, /probe-candidate call is connection-level/],
  ])('refuses %s without dispatching', async (_, t, r, message) => {
    const ns = dispatch();
    const out = await call({ DISPATCH: ns }, t, r);
    expect(out).toEqual({ status: 400, body: { error: expect.stringMatching(message) } });
    expect(ns.seen()).toHaveLength(0);
  });

  it("dispatches under the target version's outbound policy, with the platform secret and the request as the body", async () => {
    const ns = dispatch();
    const out = await call({ DISPATCH: ns }, target(), sweep());
    expect(out).toEqual({ status: 200, body: { ok: true, result: { landed: 2, more: false }, state: [], uses: [] } });
    const [seen] = ns.seen();
    expect(seen!.name).toBe('acme-crm--v3');
    expect(seen!.outbound).toEqual({
      OUTBOUND_POLICY: { slug: 'acme-crm', tenant: TENANT, hosts: ['api.docbox.example'], scope: SCOPE, calls: [], stores: null, depth: 0, primary: true },
    });
    const sent = seen!.request!;
    expect(sent.method).toBe('POST');
    expect(new URL(sent.url).pathname).toBe(CONNECTOR_CALL_PATH);
    expect(sent.headers.get(PLATFORM_SECRET_HEADER)).toBe(SECRET);
    expect(sent.headers.get('x-substrat-vertical')).toBe('acme-crm');
    expect(await sent.json()).toEqual(sweep());
  });

  it.each([
    ['probe', { role: 'probe', provider: 'acme.docbox', connection: CONNECTION, state: [] }],
    ['sweep-connection (#3376)', { role: 'sweep-connection', provider: 'acme.docbox', connection: CONNECTION, bindings: [BINDING], state: [] }],
  ])('dispatches a connection-level %s on the probe path with an empty scope and the connection it is for, its only identity at egress', async (_, request) => {
    const ns = dispatch(() => new Response('upstream exploded', { status: 500 }));
    const out = await call({ DISPATCH: ns }, target({ scopeId: null }), request);
    // Status passes through; a body that is not JSON comes back as null.
    expect(out).toEqual({ status: 500, body: null });
    expect(ns.seen()[0]!.outbound!.OUTBOUND_POLICY).toMatchObject({ scope: '', connection: CONNECTION.id });
    expect(new URL(ns.seen()[0]!.request!.url).pathname).toBe(CONNECTOR_PROBE_PATH);
  });

  it('names no connection for a probe-candidate, which is made before one exists (#3476)', async () => {
    const ns = dispatch();
    await call({ DISPATCH: ns }, target({ scopeId: null }), { role: 'probe-candidate', provider: 'acme.docbox', secret: { user: 'u' } });
    expect(ns.seen()[0]!.outbound!.OUTBOUND_POLICY).not.toHaveProperty('connection');
    expect(ns.seen()[0]!.outbound!.OUTBOUND_POLICY).not.toHaveProperty('candidate');
  });

  it('puts a typed credential sealed for its trial on the egress policy, and nowhere the app can read (#3476)', async () => {
    const ns = dispatch();
    await call({ DISPATCH: ns }, target({ scopeId: null, candidate: 'sealed-token' }), { role: 'probe-candidate', provider: 'acme.docbox', secret: { user: 'u' } });
    const [seen] = ns.seen();
    expect(seen!.outbound!.OUTBOUND_POLICY).toMatchObject({ tenant: TENANT, scope: '', candidate: 'sealed-token' });
    expect(JSON.stringify([seen!.request!.url, [...seen!.request!.headers], await seen!.request!.text()])).not.toContain('sealed-token');
  });
});

describe("the host of the address a connection's customer typed in (#4846)", () => {
  const HOST = 'storage.example.com';
  const OWN = { ...CONNECTION, secret: { endpoint: `https://${HOST}/bucket`, accessKey: 'k' } };
  const probe = (connection: object) => ({ role: 'probe', provider: 'acme.docbox', connection, state: [] });
  const candidate = (endpoint: string) => ({ role: 'probe-candidate', provider: 'acme.docbox', secret: { endpoint } });

  it.each([
    ['a sweep', target({ connectionHost: HOST }), sweep({ connection: OWN })],
    ['a probe', target({ connectionHost: HOST, scopeId: null }), probe(OWN)],
    ['a typed credential being tried', target({ connectionHost: HOST, scopeId: null }), candidate(`https://${HOST}`)],
  ])('travels on the egress policy of %s, beside the declared hosts and never among them', async (_, t, r) => {
    const ns = dispatch();
    expect((await call({ DISPATCH: ns }, t, r)).status).toBe(200);
    expect(ns.seen()[0]!.outbound).toMatchObject({ OUTBOUND_POLICY: { hosts: ['api.docbox.example'], connectionHost: HOST } });
  });

  it.each([
    ["another connection's", target({ connectionHost: HOST }), sweep({ connection: { ...OWN, secret: { endpoint: 'https://other.example.com' } } }), /no field of the connection holds/],
    ['a connection with no address', target({ connectionHost: HOST }), sweep(), /no field of the connection holds/],
    ['another typed address', target({ connectionHost: HOST, scopeId: null }), candidate('https://other.example.com'), /no field of the connection holds/],
    ['a wildcard', target({ connectionHost: '*.example.com' }), sweep({ connection: OWN }), /connectionHost: one exact host/],
    ['an IP address', target({ connectionHost: '203.0.113.7' }), sweep({ connection: OWN }), /the target is malformed \(connectionHost/],
  ])('is refused, with nothing dispatched, for %s', async (_, t, r, message) => {
    const ns = dispatch();
    expect(await call({ DISPATCH: ns }, t, r)).toEqual({ status: 400, body: { error: expect.stringMatching(message) } });
    expect(ns.seen()).toHaveLength(0);
  });
});

describe('a connector call carries its trace (#3368)', () => {
  const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

  it('continues the trace the control plane handed over, and starts one when it handed none', async () => {
    const ns = dispatch();
    await call({ DISPATCH: ns }, target(), sweep(), { traceparent: `00-${TRACE}-00f067aa0ba902b7-01` });
    await call({ DISPATCH: ns }, target(), sweep());
    const [continued, started] = ns.seen().map((s) => s.request!.headers.get('traceparent')!);
    expect(continued).toMatch(new RegExp(`^00-${TRACE}-(?!00f067aa0ba902b7)[0-9a-f]{16}-01$`));
    expect(started).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(started).not.toContain(TRACE);
  });
});

describe('ConnectorCalls.callScript (docs/rfc/connector-scripts.md)', () => {
  const scriptTarget = (over: Record<string, unknown> = {}) => ({
    script: 'substrat-connector-bolagsverket',
    tenantId: TENANT,
    hosts: ['portal.api.bolagsverket.se', 'gw.api.bolagsverket.se'],
    ...over,
  });
  const candidate = { role: 'probe-candidate', provider: 'bolagsverket', secret: { clientId: 'c', clientSecret: 's' }, config: { environment: 'prod' } };
  const callScript = (env: Partial<Env>, t: unknown, r: unknown, context?: unknown, attachments?: readonly ConnectorCallByteStream[]) =>
    handleConnectorScriptCall({ PLATFORM_SECRET: SECRET, ...env } as unknown as Env, t, r, context, attachments);

  const SCRIVE = scriptTarget({ script: 'substrat-connector-scrive', hosts: ['api.scrive.example'] });
  const opened = (...lengths: number[]) => ({
    cells: [],
    attachments: lengths.map((length, i) => ({ id: `a${i}`, filename: `${i}.pdf`, contentType: 'application/pdf', length })),
  });
  const dispatchOf = (over: Record<string, unknown> = {}) => ({
    role: 'dispatch',
    provider: 'scrive',
    connection: { ...CONNECTION, provider: 'scrive' },
    scopeId: SCOPE,
    binding: null,
    event: EVENT,
    state: [],
    ...over,
  });
  /** One attachment's bytes, saying whether they were let go unread. */
  const file = (content: string) => {
    const seen = { cancelled: false };
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          controller.enqueue(new TextEncoder().encode(content));
          controller.close();
        },
        cancel: () => void (seen.cancelled = true),
      },
      { highWaterMark: 0 },
    );
    return Object.assign(seen, { stream });
  };

  it('refuses a prepare (#3377) before anything is dispatched, quoting nothing it carried', async () => {
    const ns = dispatch(() => Response.json({ ok: true, result: null, state: [], uses: [] }));
    const out = await callScript({ DISPATCH: ns }, scriptTarget({ tenantId: null }), { role: 'prepare', provider: 'bolagsverket', candidate: { clientSecret: 'made-up-secret' } });
    expect(out.status).toBe(400);
    expect(JSON.stringify(out)).not.toContain('made-up');
    expect(ns.seen()).toEqual([]);
  });

  it('carries the trace the control plane handed over (#3368)', async () => {
    const ns = dispatch(() => Response.json({ ok: true, result: null, state: [], uses: [] }));
    await callScript({ DISPATCH: ns }, scriptTarget({ tenantId: null }), candidate, { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' });
    expect(ns.seen()[0]?.request?.headers.get('traceparent')).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-01$/);
  });

  it("dispatches into the script under the connector's own egress, with no scope, no secret and no envelope", async () => {
    const ns = dispatch(() => Response.json({ ok: true, result: null, state: [], uses: [] }));
    const out = await callScript({ DISPATCH: ns }, scriptTarget({ tenantId: null }), candidate);
    expect(out.status).toBe(200);
    const [seen] = ns.seen();
    expect(seen!.name).toBe('substrat-connector-bolagsverket');
    expect(seen!.outbound).toEqual({
      OUTBOUND_POLICY: {
        slug: 'substrat-connector-bolagsverket',
        tenant: '',
        hosts: ['portal.api.bolagsverket.se', 'gw.api.bolagsverket.se'],
        scope: '',
        calls: [],
        stores: null,
        depth: 0,
        primary: true,
      },
    });
    const sent = seen!.request!;
    expect(new URL(sent.url).pathname).toBe(CONNECTOR_PROBE_PATH);
    expect(sent.headers.get(PLATFORM_SECRET_HEADER)).toBeNull();
    expect(await sent.json()).toEqual(candidate);
  });

  it.each([
    ['a vertical deployment as the script', scriptTarget({ script: 'acme-crm--v3' }), candidate, /target is malformed/],
    ['a target with no egress host', scriptTarget({ hosts: [] }), candidate, /target is malformed/],
    ['a vertical-defined provider', scriptTarget(), { ...candidate, provider: 'acme.docbox' }, /request is malformed/],
    ['another provider than the script serves', scriptTarget({ tenantId: null }), { ...candidate, provider: 'fortnox' }, /not the script of fortnox/],
    ['a candidate whose target names a tenant', scriptTarget(), candidate, /probe-candidate call belongs to no tenant/],
    ['a probe with no tenant on its target', scriptTarget({ tenantId: null }), { role: 'probe', provider: 'bolagsverket', connection: { ...CONNECTION, provider: 'bolagsverket' }, state: [] }, /another tenant/],
    ['a connection of another tenant', scriptTarget({ tenantId: OTHER_TENANT }), { role: 'probe', provider: 'bolagsverket', connection: { ...CONNECTION, provider: 'bolagsverket' }, state: [] }, /another tenant/],
    ['a sweep-connection of another tenant', scriptTarget({ tenantId: OTHER_TENANT }), { role: 'sweep-connection', provider: 'bolagsverket', connection: { ...CONNECTION, provider: 'bolagsverket' }, bindings: [BINDING], state: [] }, /another tenant/],
    ['a scoped role', scriptTarget(), { role: 'bind', provider: 'bolagsverket', connection: { ...CONNECTION, provider: 'bolagsverket' }, scopeId: SCOPE, options: {} }, /connection-level calls, a dispatch, a send, a reconcile and a sweep only, not bind/],
    ['a dispatch that carries nothing opened for it', SCRIVE, dispatchOf(), /carries what was opened for it/],
    ['a dispatch that declares more bytes than came beside it', SCRIVE, dispatchOf({ opened: opened(3, 2) }), /declares 2 attachments and 1 came beside it/],
    ['bytes beside a call that declares none', scriptTarget({ tenantId: null }), candidate, /declares 0 attachments and 1 came beside it/],
    ['a dispatch of another tenant', { ...SCRIVE, tenantId: OTHER_TENANT }, dispatchOf({ opened: opened(3) }), /another tenant/],
  ])('refuses %s without dispatching, and lets any bytes beside it go', async (_, t, r, message) => {
    const ns = dispatch();
    // A probe refused for another reason carries no bytes, or their count would refuse it first.
    const beside = /came beside/.test(message.source) || r.role === 'dispatch' ? [file('doc')] : [];
    const out = await callScript({ DISPATCH: ns }, t, r, undefined, beside.map((f) => f.stream));
    expect(out).toEqual({ status: 400, body: { error: expect.stringMatching(message) } });
    expect(ns.seen()).toHaveLength(0);
    expect(beside.every((f) => f.cancelled)).toBe(true);
  });

  it('dispatches what a dispatch carries, and its attachments, in one body on the call path (#3377)', async () => {
    const sent = dispatchOf({ opened: opened(3, 5) });
    const got: unknown[] = [];
    const ns = dispatch(() => Response.json({ ok: true, result: null, state: [], uses: [] }));
    const out = await callScript({ DISPATCH: ns }, SCRIVE, sent, undefined, [file('doc').stream, file('annex').stream]);
    expect(out.status).toBe(200);
    const [seen] = ns.seen();
    expect(seen).toMatchObject({ name: 'substrat-connector-scrive', outbound: { OUTBOUND_POLICY: { tenant: TENANT, scope: '', stores: null, calls: [] } } });
    expect(new URL(seen!.request!.url).pathname).toBe(CONNECTOR_CALL_PATH);
    const frame = await readConnectorCallFrame(seen!.request!.body!);
    expect(frame.call).toEqual(sent);
    for (const stream of frame.attachments) got.push(await new Response(stream as ReadableStream<Uint8Array>).text());
    expect(got).toEqual(['doc', 'annex']);
  });

  it('sends a framed call once: a script that is not deployed answers 503 with no second dispatch', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetch = vi.fn(async () => { throw new Error('Worker not found.'); });
    const missing = { get: () => ({ fetch }) } as unknown as DispatchNamespace;
    const out = await callScript({ DISPATCH: missing }, SCRIVE, dispatchOf({ opened: opened(3) }), undefined, [file('doc').stream]);
    expect(out).toEqual({ status: 503, body: { error: expect.stringMatching(/Nothing ran/) } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("dispatches a connection's sweep (phase 2) on the connection-level route, under its tenant", async () => {
    const ns = dispatch(() => Response.json({ ok: true, result: { scopes: [], more: false }, state: [], uses: [] }));
    const sweepCall = { role: 'sweep-connection', provider: 'planima', connection: { ...CONNECTION, provider: 'planima' }, bindings: [BINDING], state: [] };
    const out = await callScript({ DISPATCH: ns }, scriptTarget({ script: 'substrat-connector-planima', hosts: ['api.planima.se'] }), sweepCall);
    expect(out.status).toBe(200);
    const [seen] = ns.seen();
    expect(seen!.name).toBe('substrat-connector-planima');
    expect(seen!.outbound).toMatchObject({ OUTBOUND_POLICY: { tenant: TENANT, scope: '', hosts: ['api.planima.se'] } });
    expect(new URL(seen!.request!.url).pathname).toBe(CONNECTOR_PROBE_PATH);
    expect(await seen!.request!.json()).toEqual(sweepCall);
  });

  describe('a send (§5.2)', () => {
    const MAIL = scriptTarget({ script: 'substrat-connector-microsoft365', hosts: ['graph.microsoft.com'] });
    const sendOf = (over: Record<string, unknown> = {}) => ({
      role: 'send',
      provider: 'microsoft365',
      connection: { ...CONNECTION, provider: 'microsoft365' },
      message: {
        from: { email: 'office@acme.example' },
        to: [{ email: 'board@acme.example' }],
        subject: 'Minutes',
        html: '<p>x</p>',
        text: 'x',
        attachments: [{ filename: 'minutes.pdf', contentType: 'application/pdf', size: 3 }],
      },
      state: [],
      ...over,
    });

    it('is refused without the nonce the platform claimed for it, and its bytes let go', async () => {
      const ns = dispatch();
      const beside = file('pdf');
      const out = await callScript({ DISPATCH: ns }, MAIL, sendOf(), undefined, [beside.stream]);
      expect(out).toEqual({ status: 400, body: { error: expect.stringMatching(/carries the nonce/) } });
      expect(ns.seen()).toHaveLength(0);
      expect(beside.cancelled).toBe(true);
    });

    it('crosses with its nonce, its connection on the policy and its attachments framed, as the bytes the nonce is bound to', async () => {
      const sent = sendOf({ nonce: mintConnectorCallNonce() });
      const ns = dispatch(() => Response.json({ ok: true, result: { accepted: ['board@acme.example'], rejected: [] }, state: [], uses: [] }));
      const out = await callScript({ DISPATCH: ns }, MAIL, sent, undefined, [file('pdf').stream]);
      expect(out.status).toBe(200);
      const [seen] = ns.seen();
      expect(seen!.outbound).toMatchObject({ OUTBOUND_POLICY: { slug: 'substrat-connector-microsoft365', tenant: TENANT, scope: '', connection: CONNECTION.id } });
      expect(new URL(seen!.request!.url).pathname).toBe(CONNECTOR_PROBE_PATH);
      const frame = await readConnectorCallFrame(seen!.request!.body!);
      // The script recomputes the canonical body from the call it read, and gets the bytes the nonce was bound to.
      expect(connectorScriptCallBody(frame.call)).toBe(connectorScriptCallBody(sent));
      expect(frame.call).toEqual(sent);
      expect(await new Response(frame.attachments[0] as ReadableStream<Uint8Array>).text()).toBe('pdf');
    });
  });

  it('answers 503 when the script is not deployed, after the one retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const missing = { get: () => ({ fetch: async () => { throw new Error('Worker not found.'); } }) } as unknown as DispatchNamespace;
    const out = await callScript({ DISPATCH: missing }, scriptTarget({ tenantId: null }), candidate);
    expect(out).toEqual({ status: 503, body: { error: expect.stringMatching(/not deployed/) } });
  });
});

describe('ConnectorCalls.describeScript (B16)', () => {
  const describeScript = (env: Partial<Env>, t: unknown) => handleConnectorScriptDescribe({ PLATFORM_SECRET: SECRET, ...env } as unknown as Env, t);
  const declared = { provider: 'bolagsverket', credentialBinding: true };

  it('asks the script alone what it declares: a GET with no body, no secret, no tenant and no egress host', async () => {
    const ns = dispatch(() => Response.json(declared));
    expect(await describeScript({ DISPATCH: ns }, { script: 'substrat-connector-bolagsverket' })).toEqual({ status: 200, body: declared });
    const [seen] = ns.seen();
    expect(seen!.name).toBe('substrat-connector-bolagsverket');
    expect(seen!.outbound).toEqual({
      OUTBOUND_POLICY: { slug: 'substrat-connector-bolagsverket', tenant: '', hosts: [], scope: '', calls: [], stores: null, depth: 0, primary: true },
    });
    const sent = seen!.request!;
    expect(sent.method).toBe('GET');
    expect(new URL(sent.url).pathname).toBe(CONNECTOR_DESCRIBE_PATH);
    expect(sent.headers.get(PLATFORM_SECRET_HEADER)).toBeNull();
  });

  it.each([
    ['a vertical deployment as the script', { script: 'acme-crm--v3' }],
    ['a target naming hosts', { script: 'substrat-connector-bolagsverket', hosts: ['portal.api.bolagsverket.se'] }],
  ])('refuses %s without dispatching', async (_, t) => {
    const ns = dispatch();
    expect(await describeScript({ DISPATCH: ns }, t)).toEqual({ status: 400, body: { error: expect.stringMatching(/target is malformed/) } });
    expect(ns.seen()).toHaveLength(0);
  });

  it('answers 503 when the script is not deployed, after the one retry', async () => {
    const missing = { get: () => ({ fetch: async () => { throw new Error('Worker not found.'); } }) } as unknown as DispatchNamespace;
    expect(await describeScript({ DISPATCH: missing }, { script: 'substrat-connector-bolagsverket' })).toEqual({ status: 503, body: { error: expect.stringMatching(/not deployed/) } });
  });
});
