import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_ROUTER_KEY } from './wire-key.js';
import { handlePeerCall, type Env } from '../src/worker.js';
import { namedScopeRefusedMessage, SERVING_HELD_DETAIL } from '@substrat-run/contracts';

/**
 * The router's peer entrypoint (#1706) — the hop that says WHO is calling.
 *
 * Every refusal here is a security property, so each has a test AND its positive twin: the
 * same call, with only the refused fact changed, must go through. A gate that refuses
 * everything would pass a suite of refusals alone.
 *
 * What this hop does NOT decide: which operation the peer may invoke, and holding which
 * keys. That is the target scope's own door (#1714). The dispatch below is the boundary of
 * this file's responsibility.
 */

const TENANT = '01JZ0000000000000000TENANT';
const CALLER_SCOPE = '01JZ0000000000000000CA11R2';
const TARGET_SCOPE = '01JZ0000000000000000TARGET';
const SECRET = 'platform-shhh';
let testTime = Date.now();
beforeEach(() => {
  // The actual router shares an isolate cache across peer requests.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(testTime += 300_000);
});
afterEach(() => vi.useRealTimers());

const published = (facts: { bound_host?: true; one_owner?: true; operations?: Record<string, string> } = {}) => ({
  v: 1, peer: true, caller_tenant_slug: null, ...facts,
  target: { scope_id: TARGET_SCOPE, tenant_id: TENANT, vertical: 'acme/crm',
    dispatch: { kind: 'version', ref: 'crm-01jz', outbound_json: '[]', calls_json: null } },
});
const routes = (facts?: Parameters<typeof published>[0]) => ({ get: async () => published(facts) }) as unknown as KVNamespace;

type CallerState = 'ok' | 'unknown' | 'not-primary' | 'inactive';

interface DirectoryShape {
  callerState?: CallerState;
  callerStatus?: string | null;
  outcome?: 'resolved' | 'not-installed' | 'ambiguous' | 'bound-unavailable';
  count?: number;
  deploymentRef?: string | null;
  targetCalls?: string[] | null;
  targetHosts?: string[] | null;
  /** The directory's slug for the caller's tenant (#2252); absent = a control plane predating it. */
  tenantSlug?: string;
  /** The target's registered vertical; defaults to the name asked for. */
  targetVertical?: string;
  /** The target instance; defaults to `TARGET_SCOPE`. */
  targetScope?: string;
  /** D-83 (#3530 step 5): the named environment the caller is the scope of; absent for an install. */
  environment?: string;
  /** D-83 (#3530): the environment of the target app the caller's was paired with, when not its own name's. */
  pair?: string;
  /** D-88: the serving hold on the caller's tenant; absent = none, or a control plane predating it. */
  heldUntil?: string;
  /** D-83 (#3530): the recording the directory hands a router that asks for one. */
  recorded?: unknown;
  /** D-96 (#3436): answer `asks: 'person'`, as the directory does only for a call asked as serving. */
  asks?: true;
  /** D-96: the registry says one owner holds the caller's app and the target's. */
  oneOwner?: true;
  boundHost?: true;
  /** D-89: the members the target offers, for a call naming a contract. */
  operations?: Record<string, string>;
}

/** A control-plane namespace answering one `peerCallTarget`, recording what it was asked. */
function directory(shape: DirectoryShape = {}) {
  const asked: { tenantId: string; callerScopeId: string; callerVertical: string; vertical: string; recorded?: boolean; scopeId?: string; serving?: string }[] = [];
  const outcome = shape.outcome ?? 'resolved';
  const ns = {
    idFromName: () => 'id',
    get: () => ({
      peerCallTarget: async (
        tenantId: string,
        callerScopeId: string,
        callerVertical: string,
        vertical: string,
        opts?: { recorded?: boolean; scopeId?: string; serving?: string },
      ) => {
        asked.push({
          tenantId, callerScopeId, callerVertical, vertical,
          ...(opts?.recorded ? { recorded: true } : {}), ...(opts?.scopeId ? { scopeId: opts.scopeId } : {}),
          ...(opts?.serving ? { serving: opts.serving } : {}),
        });
        return {
          caller: {
            state: shape.callerState ?? 'ok',
            status: shape.callerStatus ?? 'active',
            ...(shape.tenantSlug === undefined ? {} : { tenantSlug: shape.tenantSlug }),
            ...(shape.environment === undefined ? {} : { environment: shape.environment }),
            ...(shape.pair === undefined ? {} : { pair: shape.pair }),
            ...(shape.heldUntil === undefined ? {} : { heldUntil: shape.heldUntil }),
          },
          outcome,
          count: shape.count ?? 0,
          target:
            outcome === 'resolved'
              ? {
                  scope_id: shape.targetScope ?? TARGET_SCOPE,
                  tenant_id: tenantId,
                  vertical: shape.targetVertical ?? vertical,
                  deployment_ref: shape.deploymentRef === undefined ? 'crm-01jz' : shape.deploymentRef,
                  outbound_json: JSON.stringify(shape.targetHosts ?? []),
                  calls_json: shape.targetCalls === undefined ? null : JSON.stringify(shape.targetCalls),
                }
              : null,
          // As the directory does: only to a router that asked.
          ...(opts?.recorded === true && shape.recorded !== undefined ? { recorded: JSON.stringify(shape.recorded) } : {}),
          ...(shape.asks ? { asks: 'person' } : {}),
          ...(shape.oneOwner ? { oneOwner: true } : {}),
          ...(shape.boundHost ? { boundHost: true } : {}),
          ...(shape.operations ? { operations: shape.operations } : {}),
        };
      },
    }),
  };
  return Object.assign(ns as unknown as DurableObjectNamespace, { asked: () => asked });
}

/** A dispatch namespace recording the script, the request and the outbound parameters. */
function dispatch(status = 200, body: unknown = { result: { listed: 3 } }) {
  const seen: { name: string; args: unknown; request?: Request }[] = [];
  const ns = {
    get: (name: string, _args: unknown, options?: { outbound?: Record<string, unknown> }) => {
      const entry: { name: string; args: unknown; request?: Request } = { name, args: options?.outbound };
      seen.push(entry);
      return {
        fetch: async (request: Request) => {
          entry.request = request;
          return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        },
      } as unknown as Fetcher;
    },
  };
  return Object.assign(ns, { seen: () => seen });
}

/**
 * A dispatch namespace that throws `Worker not found.` for its first `throwTimes` fetches —
 * the K-29 propagation gap, which is raised BEFORE the target's code runs.
 */
function flakyDispatch(throwTimes: number, body: unknown = { result: { listed: 3 } }) {
  const bodies: string[] = [];
  let attempts = 0;
  const ns = {
    get: () => ({
      fetch: async (request: Request) => {
        attempts += 1;
        bodies.push(await request.text());
        if (attempts <= throwTimes) throw new Error('Worker not found.');
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    }) as unknown as Fetcher,
  };
  return Object.assign(ns, { attempts: () => attempts, bodies: () => bodies });
}

const caller = (over: Record<string, unknown> = {}) => ({
  vertical: 'acme/board-room',
  tenantId: TENANT,
  scopeId: CALLER_SCOPE,
  calls: ['acme/crm'],
  depth: 0,
  ...over,
});

const request = (over: Record<string, unknown> = {}) => ({
  vertical: 'acme/crm',
  operation: 'customer/list',
  ...over,
});

/**
 * What `PeerCalls.invoke` calls, with the env it would hold. The entrypoint class itself is
 * three lines around this (`src/peer-calls.ts`), and lives in its own module so the workers
 * runtime import stays out of every module these node tests load.
 */
const entrypoint = (env: Partial<Env>) => ({
  invoke: (caller: unknown, request: unknown, context?: unknown, ctx?: Pick<ExecutionContext, 'waitUntil'>) =>
    handlePeerCall({ PLATFORM_SECRET: SECRET, WIRE_ROUTER_KEY: TEST_ROUTER_KEY, ...env } as unknown as Env, caller, request, context, ctx),
});

describe('the calling request’s id reaches the target as a header (#2192)', () => {
  const PARENT = '01JABCDEFGHJKMNPQRSTVWXYZ0';

  it('a well-formed parent and the target’s slug ride as headers; the strict body is unchanged', async () => {
    const d = dispatch();
    const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never }).invoke(caller(), request(), {
      parentInvocationId: PARENT,
    });
    expect(outcome).toMatchObject({ ok: true });
    const sent = d.seen()[0]!.request!;
    expect(sent.headers.get('x-substrat-parent-request-id')).toBe(PARENT);
    expect(sent.headers.get('x-substrat-vertical')).toBe('acme/crm');
    expect(await sent.json()).toEqual({
      caller: { vertical: 'acme/board-room', scope: CALLER_SCOPE },
      tenantId: TENANT,
      scopeId: TARGET_SCOPE,
      operation: 'customer/list',
    });
  });

  it.each([
    ['no context', undefined],
    ['a null context', null],
    ['a string context', PARENT],
    ['a malformed parent', { parentInvocationId: 'nope' }],
    ['a joined parent', { parentInvocationId: `${PARENT}, ${PARENT}` }],
  ])('%s sends no parent header, and the call still runs', async (_name, context) => {
    const d = dispatch();
    const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never }).invoke(caller(), request(), context);
    expect(outcome).toMatchObject({ ok: true });
    expect(d.seen()[0]!.request!.headers.has('x-substrat-parent-request-id')).toBe(false);
  });
});

describe('the calling request’s trace reaches the target, continued (#3368)', () => {
  const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

  it('keeps the trace id under a new span of the router’s own', async () => {
    const d = dispatch();
    await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never }).invoke(caller(), request(), {
      traceparent: `00-${TRACE}-00f067aa0ba902b7-01`,
    });
    const sent = d.seen()[0]!.request!.headers.get('traceparent')!;
    expect(sent).toMatch(new RegExp(`^00-${TRACE}-[0-9a-f]{16}-01$`));
    expect(sent).not.toContain('00f067aa0ba902b7');
  });

  it.each([
    ['no context', undefined],
    ['a malformed trace', { traceparent: `ff-${TRACE}-00f067aa0ba902b7-01` }],
  ])('%s starts a new trace for the call', async (_name, context) => {
    const d = dispatch();
    await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never }).invoke(caller(), request(), context);
    const sent = d.seen()[0]!.request!.headers.get('traceparent')!;
    expect(sent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(sent).not.toContain(TRACE);
  });
});

describe('a synchronous call is held to queries behind PEER_CALLS_QUERY_ONLY (D-90)', () => {
  const HELD = { PEER_CALLS_QUERY_ONLY: 'on' };
  it.each([
    ['on, a call made as the app', HELD, {}, undefined, 'query'],
    ['unset', {}, {}, undefined, null],
    ['any other value', { PEER_CALLS_QUERY_ONLY: 'true' }, {}, undefined, null],
    ['on, a call that carries a person’s token', HELD, { onBehalf: { token: 't' } }, undefined, null],
    ['on, a queued call the control plane places', HELD, {}, { queued: true }, null],
  ])('%s', async (_name, env, over, context, mark) => {
    const d = dispatch();
    const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never, ...env, ...('onBehalf' in over ? { ROUTES: routes() } : {}) }).invoke(caller(), request(over), context);
    expect(outcome).toMatchObject({ ok: true });
    const headers = d.seen()[0]!.request!.headers;
    expect(headers.get('x-substrat-peer-hold')).toBe(mark);
    // A queued call is marked for the target's line alone, never with the mark that starts a process.
    expect(headers.get('x-substrat-peer-placed')).toBe(context?.queued ? 'queue' : null);
    expect(headers.get('x-substrat-peer-queued')).toBeNull();
  });
});

describe('a call for a person between two apps of one owner is marked so, and no other (D-96)', () => {
  it.each([
    ['one owner, a person’s token', { oneOwner: true } as const, { onBehalf: { token: 't' } }, 'one'],
    ['one owner, a call made as the app', { oneOwner: true } as const, {}, null],
    ['not one owner, a person’s token', {}, { onBehalf: { token: 't' } }, null],
  ])('%s', async (_name, shape, over, mark) => {
    const d = dispatch();
    const kv = 'onBehalf' in over ? { ROUTES: routes('oneOwner' in shape ? { one_owner: true } : {}) } : {};
    expect(await entrypoint({ CONTROL_PLANE: directory(shape), DISPATCH: d as never, ...kv }).invoke(caller(), request(over))).toMatchObject({ ok: true });
    expect(d.seen()[0]!.request!.headers.get('x-substrat-peer-owner')).toBe(mark);
    const body = await d.seen()[0]!.request!.json();
    if (mark === 'one') expect(body).toHaveProperty('caller.personWrite', { oneOwner: true });
    else expect(body).not.toHaveProperty('caller.personWrite');
  });
});

describe('the router’s peer entrypoint (#1706)', () => {
  it('uses the published bound host for at most ten seconds of isolate time across requests', async () => {
    const cp = directory({ boundHost: true });
    const d = dispatch();
    let entry = published({ bound_host: true });
    const get = vi.fn(async () => entry);
    const invoke = entrypoint({ CONTROL_PLANE: cp, DISPATCH: d as never, ROUTES: { get } as never });
    const forPerson = request({ onBehalf: { token: 't' } });
    // Prime the regular cache as well. Its three-minute entry cannot extend a person's authority.
    expect(await invoke.invoke(caller(), request())).toMatchObject({ ok: true });
    expect(await invoke.invoke(caller(), forPerson)).toMatchObject({ ok: true });
    entry = published();
    vi.setSystemTime(testTime + 9_999);
    expect(await invoke.invoke(caller(), forPerson)).toMatchObject({ ok: true });
    expect(get).toHaveBeenCalledTimes(2);
    vi.setSystemTime(testTime + 10_000);
    expect(await invoke.invoke(caller(), forPerson)).toMatchObject({ ok: true });
    expect(get).toHaveBeenCalledTimes(3);
    expect(cp.asked()).toEqual([]);
    const [app, bound, cached, unbound] = await Promise.all(d.seen().map((s) => s.request!.json()));
    expect(app).not.toHaveProperty('caller.personWrite');
    expect(bound).toHaveProperty('caller.personWrite', { boundHost: true });
    expect(cached).toHaveProperty('caller.personWrite', { boundHost: true });
    expect(unbound).not.toHaveProperty('caller.personWrite');
  });

  it.each([
    ['unbound KV', undefined],
    ['empty KV', async (): Promise<null> => null],
    ['failed KV', async (): Promise<never> => { throw new Error('KV unavailable'); }],
  ] as const)('refuses a person call with %s without asking the directory', async (_, get) => {
    const cp = directory({ boundHost: true });
    const d = dispatch();
    const invoke = entrypoint({ CONTROL_PLANE: cp, DISPATCH: d as never, ...(get ? { ROUTES: { get } as never } : {}) });
    expect(await invoke.invoke(caller(), request({ onBehalf: { token: 't' } }))).toMatchObject({ ok: false, status: 503 });
    expect(cp.asked()).toEqual([]);
    expect(d.seen()).toEqual([]);
  });

  it('refuses a cold person-only route while scheduling publication, then uses the published answer on retry', async () => {
    let entry: ReturnType<typeof published> | null = null;
    let completePublication!: () => void;
    const pending = new Promise<void>((resolve) => { completePublication = resolve; });
    const route = vi.fn(async () => {
      await pending;
      entry = published({ one_owner: true });
      return { outcome: 'not-installed' };
    });
    const cp = { idFromName: () => 'id', get: () => ({ peerCallTarget: route }) } as unknown as DurableObjectNamespace;
    const d = dispatch();
    const invoke = entrypoint({ CONTROL_PLANE: cp, DISPATCH: d as never, ROUTES: { get: async () => entry } as never });
    const waitUntil = vi.fn();
    const forPerson = request({ scopeId: TARGET_SCOPE, onBehalf: { token: 't' } });
    try {
      expect(await invoke.invoke(caller(), forPerson, undefined, { waitUntil })).toMatchObject({ ok: false, status: 503 });
      expect(d.seen()).toEqual([]);
      expect(waitUntil).toHaveBeenCalledOnce();
      expect(route).toHaveBeenCalledWith(
        TENANT, CALLER_SCOPE, 'acme/board-room', 'acme/crm', expect.objectContaining({ publish: true, scopeId: TARGET_SCOPE }),
      );
    } finally {
      completePublication();
    }
    await waitUntil.mock.calls[0]![0];
    expect(await invoke.invoke(caller(), forPerson, undefined, { waitUntil })).toMatchObject({ ok: false, status: 503 });
    vi.setSystemTime(testTime + 10_000);
    expect(await invoke.invoke(caller(), forPerson, undefined, { waitUntil })).toMatchObject({ ok: true });
    expect(await d.seen()[0]!.request!.json()).toHaveProperty('caller.personWrite', { oneOwner: true });
    expect(route).toHaveBeenCalledOnce();
  });

  it('remembers an unpublished person route and requests publication once per isolate cache window', async () => {
    const cp = directory({ outcome: 'not-installed' });
    const get = vi.fn(async () => null);
    const waitUntil = vi.fn();
    const d = dispatch();
    const invoke = entrypoint({ CONTROL_PLANE: cp, DISPATCH: d as never, ROUTES: { get } as never });
    const call = () => invoke.invoke(caller(), request({ onBehalf: { token: 't' } }), undefined, { waitUntil });
    const unavailable = { ok: false, status: 503, code: 'unavailable' };

    for (const result of await Promise.all(Array.from({ length: 5 }, call))) {
      expect(result).toMatchObject(unavailable);
    }
    expect(waitUntil).toHaveBeenCalledOnce();
    await waitUntil.mock.calls[0]![0];
    expect(cp.asked()).toHaveLength(1);

    const coldReads = get.mock.calls.length;
    vi.setSystemTime(testTime + 9_999);
    expect(await call()).toMatchObject(unavailable);
    expect(get).toHaveBeenCalledTimes(coldReads);
    expect(waitUntil).toHaveBeenCalledOnce();

    vi.setSystemTime(testTime + 10_000);
    expect(await call()).toMatchObject(unavailable);
    expect(get).toHaveBeenCalledTimes(coldReads + 1);
    expect(waitUntil).toHaveBeenCalledTimes(2);
    await waitUntil.mock.calls[1]![0];
    expect(cp.asked()).toHaveLength(2);
    expect(d.seen()).toEqual([]);
  });

  it('does not request publication on KV failure', async () => {
    const cp = directory();
    const waitUntil = vi.fn();
    const invoke = entrypoint({
      CONTROL_PLANE: cp,
      DISPATCH: dispatch() as never,
      ROUTES: { get: async () => { throw new Error('KV unavailable'); } } as never,
    });
    expect(await invoke.invoke(caller(), request({ onBehalf: { token: 't' } }), undefined, { waitUntil })).toMatchObject({ ok: false, status: 503 });
    expect(waitUntil).not.toHaveBeenCalled();
    expect(cp.asked()).toEqual([]);
  });

  it('does not stamp the bound-host marker on a call made as the app', async () => {
    const d = dispatch();
    const cp = directory({ boundHost: true });
    expect(await entrypoint({ CONTROL_PLANE: cp, DISPATCH: d as never }).invoke(caller(), request())).toMatchObject({ ok: true });
    const body = await d.seen()[0]!.request!.json();
    expect(body).not.toHaveProperty('caller.personWrite');
  });

  it('keeps the unbound singleton on one directory round trip', async () => {
    const cp = directory(); // The default directory has one eligible target and no binding.
    const outcome = await entrypoint({ CONTROL_PLANE: cp, DISPATCH: dispatch() as never }).invoke(caller(), request());

    expect(outcome).toMatchObject({ ok: true });
    expect(cp.asked()).toHaveLength(1);
  });

  it('dispatches the resolved instance, with the platform secret and the caller the platform named', async () => {
    const cp = directory();
    const d = dispatch();
    const outcome = await entrypoint({ CONTROL_PLANE: cp, DISPATCH: d as never }).invoke(caller(), request());

    expect(outcome).toEqual({ ok: true, result: { listed: 3 } });
    // Asked about the CALLER's own scope, in the caller's tenant.
    expect(cp.asked()).toEqual([
      { tenantId: TENANT, callerScopeId: CALLER_SCOPE, callerVertical: 'acme/board-room', vertical: 'acme/crm' },
    ]);
    const [call] = d.seen();
    expect(call!.name).toBe('crm-01jz');
    const sent = call!.request!;
    expect(new URL(sent.url).pathname).toBe('/internal/vertical-invoke');
    expect(sent.headers.get('x-substrat-platform')).toBe(SECRET);
    expect(await sent.json()).toEqual({
      caller: { vertical: 'acme/board-room', scope: CALLER_SCOPE },
      tenantId: TENANT,
      scopeId: TARGET_SCOPE,
      operation: 'customer/list',
    });
  });

  it('a pinned target is dispatched under its registered name, and the door is handed the directory\'s slug (#2252)', async () => {
    const d = dispatch();
    const outcome = await entrypoint({
      CONTROL_PLANE: directory({ tenantSlug: 't-abc', targetVertical: 't-abc/crm' }),
      DISPATCH: d as never,
    }).invoke(
      // A slug in the dispatch parameters is not the platform's word for it: the caller schema
      // drops it, and the directory's is what the door is handed.
      caller({ vertical: 't-abc/board-room', calls: ['crm'], tenantSlug: 'acme' }),
      request({ vertical: 'crm' }),
    );
    expect(outcome).toMatchObject({ ok: true });
    const [call] = d.seen();
    expect((call!.args as { OUTBOUND_POLICY: { slug: string } }).OUTBOUND_POLICY.slug).toBe('t-abc/crm');
    expect(((await call!.request!.json()) as { caller: unknown }).caller).toEqual({
      vertical: 't-abc/board-room',
      scope: CALLER_SCOPE,
      tenantSlug: 't-abc',
    });
  });

  it('a pinned caller whose bare slug resolves to its own scope is refused as a self-call (#2252)', async () => {
    const d = dispatch();
    // The directory answers the caller's own scope as the target.
    const self = directory({ tenantSlug: 't-abc', targetVertical: 't-abc/crm', targetScope: CALLER_SCOPE });
    const outcome = await entrypoint({ CONTROL_PLANE: self, DISPATCH: d as never }).invoke(
      caller({ vertical: 't-abc/crm', calls: ['crm'] }),
      request({ vertical: 'crm' }),
    );
    expect(outcome).toMatchObject({ ok: false, status: 403 });
    expect((outcome as { message: string }).message).toMatch(/cannot peer-call itself/);
    expect(d.seen()).toHaveLength(0);
  });

  it('a calling vertical cannot name a tenant slug, or a caller, in its own request', async () => {
    const d = dispatch();
    for (const extra of [{ tenantSlug: 'acme' }, { caller: { vertical: 'crm', scope: CALLER_SCOPE, tenantSlug: 'acme' } }]) {
      await expect(
        entrypoint({ CONTROL_PLANE: directory({ tenantSlug: 't-abc' }), DISPATCH: d as never }).invoke(
          caller(),
          request(extra),
        ),
      ).rejects.toThrow();
    }
    expect(d.seen()).toHaveLength(0);
  });

  it('a call made for a person carries its token to the target unchanged, logs it nowhere, and the caller is still the dispatch (#3161)', async () => {
    const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.person-token.sig';
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      const d = dispatch();
      const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never, ROUTES: routes() }).invoke(
        caller(),
        request({ onBehalf: { token: TOKEN } }),
      );
      expect(outcome).toMatchObject({ ok: true });
      expect(await d.seen()[0]!.request!.json()).toEqual({
        caller: { vertical: 'acme/board-room', scope: CALLER_SCOPE },
        tenantId: TENANT,
        scopeId: TARGET_SCOPE,
        operation: 'customer/list',
        onBehalf: { token: TOKEN },
      });
      // The path that does log: a target that never answers.
      const never = flakyDispatch(2);
      expect(
        await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: never as never, ROUTES: routes() }).invoke(caller(), request({ onBehalf: { token: TOKEN } })),
      ).toMatchObject({ ok: false, status: 503 });
      expect(spies[2]!.mock.calls.length).toBeGreaterThan(0);
      expect(spies.flatMap((s) => s.mock.calls).map((c) => JSON.stringify(c)).join('\n')).not.toContain('person-token');
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  it('the TARGET is dispatched one hop deeper, which is what bounds A→B→A', async () => {
    const d = dispatch();
    await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never }).invoke(caller({ depth: 1 }), request());
    expect(d.seen()[0]!.args).toEqual({
      OUTBOUND_POLICY: {
        slug: 'acme/crm',
        tenant: TENANT,
        hosts: [],
        scope: TARGET_SCOPE,
        calls: null,
        // #2207: a peer dispatch carries no store list, so the target's store calls are refused.
        stores: null,
        depth: 2,
        // A peer call only ever dispatches to a primary instance (#2005).
        primary: true,
      },
    });
  });

  it('refuses a chain at the bound — before it reads the directory', async () => {
    const cp = directory();
    const outcome = await entrypoint({ CONTROL_PLANE: cp, DISPATCH: dispatch() as never }).invoke(
      caller({ depth: 4 }),
      request(),
    );
    expect(outcome).toMatchObject({ ok: false, status: 403 });
    expect((outcome as { message: string }).message).toMatch(/at most 4/);
    expect(cp.asked()).toHaveLength(0);
  });

  it('twin: one hop below the bound goes through', async () => {
    const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: dispatch() as never }).invoke(
      caller({ depth: 3 }),
      request(),
    );
    expect(outcome).toMatchObject({ ok: true });
  });

  it('refuses a target the caller did not declare, and says what to declare', async () => {
    const cp = directory();
    const outcome = await entrypoint({ CONTROL_PLANE: cp, DISPATCH: dispatch() as never }).invoke(
      caller({ calls: ['acme/somebody-else'] }),
      request(),
    );
    expect(outcome).toMatchObject({ ok: false, status: 403 });
    expect((outcome as { message: string }).message).toMatch(/substrat\.dependencies/);
    expect(cp.asked()).toHaveLength(0);
  });

  it('twin: a version that predates the declaration (null) is unenforced, as a pre-#303 outbound is', async () => {
    const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: dispatch() as never }).invoke(
      caller({ calls: null }),
      request(),
    );
    expect(outcome).toMatchObject({ ok: true });
  });

  it('refuses a caller the directory does not know as that vertical', async () => {
    const outcome = await entrypoint({
      CONTROL_PLANE: directory({ callerState: 'unknown' }),
      DISPATCH: dispatch() as never,
    }).invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: false, status: 403 });
    expect((outcome as { message: string }).message).toMatch(/is not an instance of/);
  });

  it('refuses a PREVIEW caller, and the message names the local broker', async () => {
    const outcome = await entrypoint({
      CONTROL_PLANE: directory({ callerState: 'not-primary' }),
      DISPATCH: dispatch() as never,
    }).invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: false, status: 403 });
    const message = (outcome as { message: string }).message;
    expect(message).toMatch(/preview/);
    expect(message).toContain('@substrat-run/adapter-sqlite/vertical-broker');
  });

  it('refuses a suspended caller, naming its state', async () => {
    const outcome = await entrypoint({
      CONTROL_PLANE: directory({ callerState: 'inactive', callerStatus: 'suspended' }),
      DISPATCH: dispatch() as never,
    }).invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: false, status: 403 });
    expect((outcome as { message: string }).message).toMatch(/suspended/);
  });

  it("refuses a held team's call with the neutral unavailable answer, and serves once the hold lapses (D-88)", async () => {
    const d = dispatch();
    const held = await entrypoint({
      CONTROL_PLANE: directory({ heldUntil: new Date(Date.now() + 3_600_000).toISOString() }),
      DISPATCH: d as never,
    }).invoke(caller(), request());
    expect(held).toMatchObject({ ok: false, status: 503, message: SERVING_HELD_DETAIL });
    expect(d.seen()).toHaveLength(0);
    const lapsed = await entrypoint({
      CONTROL_PLANE: directory({ heldUntil: '2000-01-01T00:00:00.000Z' }),
      DISPATCH: d as never,
    }).invoke(caller(), request());
    expect(lapsed).toMatchObject({ ok: true });
  });

  it('a named environment\'s call goes to its pair as a scope that is no install: no outbound effects (D-83)', async () => {
    const d = dispatch();
    const outcome = await entrypoint({ CONTROL_PLANE: directory({ environment: 'staging' }), DISPATCH: d as never })
      .invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: true });
    expect(d.seen()[0]!.args).toMatchObject({ OUTBOUND_POLICY: { scope: TARGET_SCOPE, depth: 1, primary: false } });
    expect(d.seen()[0]!.args).not.toHaveProperty('OUTBOUND_POLICY.hostname');
  });

  it('refuses a named environment whose pair the target app lacks, and never dispatches to production in its place', async () => {
    const d = dispatch();
    const outcome = await entrypoint({
      CONTROL_PLANE: directory({ environment: 'qa', outcome: 'not-installed' }),
      DISPATCH: d as never,
    }).invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: false, status: 404 });
    const message = (outcome as { message: string }).message;
    expect(message).toContain("has no environment 'qa'");
    expect(message).toContain('nothing but production calls production');
    expect(d.seen()).toHaveLength(0);
  });

  it('names the environment a person paired the caller with when the target app lacks it (D-83, #3530)', async () => {
    const d = dispatch();
    const outcome = await entrypoint({
      CONTROL_PLANE: directory({ environment: 'qa', pair: 'staging', outcome: 'not-installed' }),
      DISPATCH: d as never,
    }).invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: false, status: 404 });
    const message = (outcome as { message: string }).message;
    expect(message).toContain("calling from its environment 'qa'");
    expect(message).toContain("has no environment 'staging'");
    expect(message).toContain('substrat environment pair');
    expect(d.seen()).toHaveLength(0);
  });

  describe('an environment with no pair, answered from its recording (D-83, #3530)', () => {
    const recording = {
      version: 1, scrubbed: true,
      calls: [{ operation: 'customer/list', input: { page: 1 }, result: { listed: 2 } }],
    };
    const unpaired = () => directory({ environment: 'qa', outcome: 'not-installed', recorded: recording });

    it('stays refused while the router is not switched on, and the router does not ask for the recording', async () => {
      const d = dispatch();
      const cp = unpaired();
      const outcome = await entrypoint({ CONTROL_PLANE: cp, DISPATCH: d as never }).invoke(caller(), request({ input: { page: 1 } }));
      expect(outcome).toMatchObject({ ok: false, status: 404 });
      expect((outcome as { message: string }).message).toContain("has no environment 'qa'");
      expect(cp.asked()[0]).not.toHaveProperty('recorded');
      expect(d.seen()).toHaveLength(0);
    });

    it('switched on, answers a recorded call from the recording and dispatches nothing; refuses one it does not hold, and one made for a person', async () => {
      const d = dispatch();
      const cp = unpaired();
      const peer = entrypoint({ CONTROL_PLANE: cp, DISPATCH: d as never, ENVIRONMENT_RECORDED_PEER_CALLS: 'on' });
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        expect(await peer.invoke(caller(), request({ input: { page: 1 } }))).toEqual({ ok: true, result: { listed: 2 } });
        const missing = await peer.invoke(caller(), request({ input: { page: 2 } }));
        expect(missing).toMatchObject({ ok: false, status: 404, code: 'not_found' });
        expect((missing as { message: string }).message).toContain('holds no call');
        const forPerson = await peer.invoke(caller(), request({ input: { page: 1 }, onBehalf: { token: 'tok-secret' } }));
        expect(forPerson).toMatchObject({ ok: false, status: 503, code: 'unavailable' });
        // Only app calls reached the recording lookup. Its line names no input, result or token.
        const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('peer-recorded'));
        expect(lines.map((l) => JSON.parse(l).answered)).toEqual([true, false]);
        expect(lines.join('')).not.toMatch(/listed|page|tok-secret/);
      } finally {
        log.mockRestore();
      }
      expect(cp.asked().every((a) => a.recorded === true)).toBe(true);
      expect(d.seen()).toHaveLength(0);
    });

    it('switched on, a paired environment and production are dispatched as before', async () => {
      const d = dispatch();
      const env = { DISPATCH: d as never, ENVIRONMENT_RECORDED_PEER_CALLS: 'on' };
      expect(await entrypoint({ ...env, CONTROL_PLANE: directory({ environment: 'staging' }) }).invoke(caller(), request())).toMatchObject({ ok: true });
      expect(await entrypoint({ ...env, CONTROL_PLANE: directory() }).invoke(caller(), request())).toMatchObject({ ok: true });
      expect(d.seen()).toHaveLength(2);
    });
  });

  it('a call that names a scope is dispatched to it, or refused in one answer whatever the directory said (D-96)', async () => {
    const d = dispatch();
    const cp = directory();
    const ok = await entrypoint({ CONTROL_PLANE: cp, DISPATCH: d as never }).invoke(caller(), request({ scopeId: TARGET_SCOPE }));
    expect(ok).toMatchObject({ ok: true });
    expect(cp.asked()[0]).toMatchObject({ scopeId: TARGET_SCOPE });
    expect(d.seen()).toHaveLength(1);
    // A directory from before `scopeId` answers the scope a call by name reaches: never dispatched.
    const elsewhere = '01JZ0000000000000000000000';
    for (const shape of [{}, { outcome: 'not-installed' }, { outcome: 'ambiguous', count: 2 }, { outcome: 'bound-unavailable' }, { environment: 'qa', outcome: 'not-installed' }] as const) {
      const outcome = await entrypoint({ CONTROL_PLANE: directory(shape), DISPATCH: d as never }).invoke(caller(), request({ scopeId: elsewhere }));
      expect(outcome).toEqual({ ok: false, status: 404, code: 'not_found', message: namedScopeRefusedMessage('acme/crm') });
    }
    expect(d.seen()).toHaveLength(1);
  });

  it('a call for a person makes its target serve the calling install, which that target may then ask who the person is (D-96)', async () => {
    const d = dispatch();
    await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never, ROUTES: routes() }).invoke(caller(), request({ onBehalf: { token: 't' } }));
    await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never }).invoke(caller(), request());
    const policies = d.seen().map((s) => (s.args as { OUTBOUND_POLICY: { serving?: unknown } }).OUTBOUND_POLICY.serving);
    expect(policies).toEqual([{ vertical: 'acme/board-room', scopeId: CALLER_SCOPE }, undefined]);
    // The dependent, serving that install, names it: asked as serving, and the target's door is told so.
    const serving = { vertical: 'acme/crm', scopeId: TARGET_SCOPE };
    const ask = async (over: Record<string, unknown>, scopeId: string | null = TARGET_SCOPE, name = 'acme/crm', req: Record<string, unknown> = {}) => {
      const cp = directory({ asks: true });
      const sent = dispatch();
      await entrypoint({ CONTROL_PLANE: cp, DISPATCH: sent as never, ...('onBehalf' in req ? { ROUTES: routes() } : {}) }).invoke(caller({ calls: [name], ...over }), request({ vertical: name, ...(scopeId === null ? {} : { scopeId }), ...req }));
      // A field of the strict body, so a door from before it refuses the call whole; never inside `caller`.
      const body = (await sent.seen()[0]!.request!.json()) as { asks?: string; caller: { asks?: string } };
      expect(body.caller.asks).toBeUndefined();
      return { serving: cp.asked()[0]?.serving, asks: body.asks };
    };
    expect(await ask({ serving })).toEqual({ serving: TARGET_SCOPE, asks: 'person' });
    // A pinned app serves under `<tenant>/<slug>` and is named by its bare slug, as every peer name is.
    expect(await ask({ serving }, TARGET_SCOPE, 'crm')).toEqual({ serving: TARGET_SCOPE, asks: 'person' });
    // A call back to it for a person is an ordinary named call, never a person question.
    expect(await ask({ serving }, TARGET_SCOPE, 'acme/crm', { onBehalf: { token: 't' } })).toEqual({ serving: undefined, asks: undefined });
    // Not the install it serves, no scope named, or serving nothing: an ordinary call, whatever the row says.
    for (const [over, scopeId] of [[{ serving: { ...serving, scopeId: '01JZ0000000000000000000000' } }, TARGET_SCOPE], [{ serving }, null], [{}, TARGET_SCOPE]] as const) {
      expect(await ask(over, scopeId)).toEqual({ serving: undefined, asks: undefined });
    }
  });

  it('refuses a target that is not installed in this tenant', async () => {
    const outcome = await entrypoint({
      CONTROL_PLANE: directory({ outcome: 'not-installed' }),
      DISPATCH: dispatch() as never,
    }).invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: false, status: 404 });
  });

  it('refuses an ambiguous target rather than guessing, and says how many', async () => {
    const outcome = await entrypoint({
      CONTROL_PLANE: directory({ outcome: 'ambiguous', count: 2 }),
      DISPATCH: dispatch() as never,
    }).invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: false, status: 409 });
    expect((outcome as { message: string }).message).toMatch(/runs 2 instances/);
  });

  it('refuses a stale explicit binding rather than dispatching to a remaining singleton', async () => {
    const target = dispatch();
    const outcome = await entrypoint({
      CONTROL_PLANE: directory({ outcome: 'bound-unavailable' }), DISPATCH: target as never,
    }).invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: false, status: 409 });
    expect((outcome as { message: string }).message).toMatch(/bound instance.*unavailable/);
    expect(target.seen()).toEqual([]);
  });

  it('refuses a target with no deployed version', async () => {
    const outcome = await entrypoint({
      CONTROL_PLANE: directory({ deploymentRef: null }),
      DISPATCH: dispatch() as never,
    }).invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: false, status: 503 });
  });

  it('refuses every call when the platform secret is missing — a half-provisioned router is loud', async () => {
    const cp = directory();
    const outcome = await entrypoint({ CONTROL_PLANE: cp, DISPATCH: dispatch() as never, PLATFORM_SECRET: undefined }).invoke(
      caller(),
      request(),
    );
    expect(outcome).toMatchObject({ ok: false, status: 503 });
    expect(cp.asked()).toHaveLength(0);
  });

  it('passes the target door’s own refusal back with its status', async () => {
    const outcome = await entrypoint({
      CONTROL_PLANE: directory(),
      DISPATCH: dispatch(403, { detail: "vertical 'acme/board-room' may not invoke 'customer/delete'" }) as never,
    }).invoke(caller(), request({ operation: 'customer/delete' }));
    expect(outcome).toMatchObject({ ok: false, status: 403, code: 'unavailable' });
    expect((outcome as { message: string }).message).toBe("vertical 'acme/board-room' may not invoke 'customer/delete'");
  });

  it.each([
    [500, { code: 'internal' }, 'internal error'],
    [422, { error: 'only the twin' }, 'the call was refused (422)'],
  ])('says a door’s %i with no detail without reading the deprecated twin', async (status, body, message) => {
    const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: dispatch(status, body) as never }).invoke(caller(), request());
    expect(outcome).toMatchObject({ ok: false, status, message });
  });

  it.each([
    [403, { detail: 'no', code: 'permission_denied' }, 'permission_denied'],
    [403, { detail: 'bare' }, 'unavailable'],
    [401, { detail: 'stale' }, 'unavailable'],
    [422, { detail: 'bad input' }, 'refused'],
  ])('answers a target door’s %i with the code the caller can act on', async (status, body, code) => {
    const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: dispatch(status, body) as never }).invoke(
      caller(),
      request(),
    );
    expect(outcome).toMatchObject({ ok: false, status, code });
  });

  it('a caller that names a tenant of its own gets nowhere: the parse takes only what the platform set', async () => {
    const cp = directory();
    await entrypoint({ CONTROL_PLANE: cp, DISPATCH: dispatch() as never }).invoke(
      // A forged `tenantId` in the CALLER object is the shape an attacker would try. The
      // entrypoint is only ever handed the dispatch parameters, so this is the egress
      // worker's contract as much as the router's: whatever arrives is parsed, and the
      // target is then searched in THAT tenant alone — never in two.
      caller({ tenantId: '01JZ0000000000000000THER22' }),
      request(),
    );
    expect(cp.asked()[0]!.tenantId).toBe('01JZ0000000000000000THER22');
    expect(cp.asked()).toHaveLength(1);
  });

  it('refuses a malformed caller or request rather than guessing at it', async () => {
    const e = entrypoint({ CONTROL_PLANE: directory(), DISPATCH: dispatch() as never });
    await expect(e.invoke(caller({ vertical: 'NOT A SLUG' }), request())).rejects.toThrow();
    await expect(e.invoke(caller(), { vertical: 'acme/crm' })).rejects.toThrow();
  });
});

/**
 * The K-29 propagation gap on the peer path (#1719 review). A freshly-deployed script is not
 * instantly reachable everywhere, and `Worker not found.` is raised by the dispatch before the
 * target runs — so nothing happened, and a retry is safe. This is an RPC entrypoint, so an
 * escaping exception reaches egress with no code to render: the last resort must be a
 * structured refusal, not a throw.
 */
describe('a target still propagating (#1706)', () => {
  it('retries once, on a FRESH request, and the target sees the whole body', async () => {
    const d = flakyDispatch(1);
    const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never }).invoke(
      caller(),
      request({ input: { limit: 50 } }),
    );
    expect(outcome).toEqual({ ok: true, result: { listed: 3 } });
    expect(d.attempts()).toBe(2);
    // The retry's body is not empty: a POST body is a stream, and reusing one Request would
    // have sent the second attempt with nothing in it.
    expect(d.bodies()).toHaveLength(2);
    expect(JSON.parse(d.bodies()[1]!)).toMatchObject({ operation: 'customer/list', input: { limit: 50 } });
    expect(JSON.parse(d.bodies()[1]!)).toEqual(JSON.parse(d.bodies()[0]!));
  });

  it('a target that never answers is a structured 503 that says nothing ran, never an exception', async () => {
    const d = flakyDispatch(99);
    const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never }).invoke(
      caller(),
      request(),
    );
    expect(outcome).toEqual({
      ok: false,
      status: 503,
      code: 'unavailable',
      message: expect.stringMatching(/Nothing ran; retry/),
    });
    // Bounded: twice is enough to tell a propagation gap from a script that is not there.
    expect(d.attempts()).toBe(2);
  });

  it('twin: a failure that is NOT the propagation gap is not retried and not swallowed', async () => {
    const boom = {
      get: () => ({ fetch: async () => { throw new Error('script exceeded CPU'); } }) as unknown as Fetcher,
    };
    await expect(
      entrypoint({ CONTROL_PLANE: directory(), DISPATCH: boom as never }).invoke(caller(), request()),
    ).rejects.toThrow(/exceeded CPU/);
  });
});


describe('peer response validation', () => {
  it.each(['<html>old app</html>', '{}', '{"error":"wrong route"}'])('refuses invalid HTTP success: %s', async (body) => {
    const app = entrypoint({ CONTROL_PLANE: directory(), DISPATCH: {
      get: () => ({ fetch: async () => new Response(body) }),
    } as unknown as Env['DISPATCH'] });
    expect(await app.invoke(caller(), request())).toMatchObject({ ok: false, status: 502, code: 'unavailable' });
  });
  it('accepts an explicit null result', async () => {
    const app = entrypoint({ CONTROL_PLANE: directory(), DISPATCH: dispatch(200, { result: null }) as unknown as Env['DISPATCH'] });
    expect(await app.invoke(caller(), request())).toEqual({ ok: true, result: null });
  });
});

describe('a call naming a contract (D-89)', () => {
  const CONTRACT = '@acme/crm/notes@1';
  const byContract = (over: Record<string, unknown> = {}) => ({ contract: CONTRACT, operation: 'list', ...over });

  it('asks the directory for the contract, needs no calls entry, and runs the operation the target offers the member through', async () => {
    const d = dispatch();
    const cp = directory({ targetVertical: 'acme/crm', operations: { list: 'crm/list-notes' } });
    const outcome = await entrypoint({ CONTROL_PLANE: cp, DISPATCH: d as never }).invoke(caller({ calls: [] }), byContract());
    expect(outcome).toMatchObject({ ok: true });
    expect(cp.asked()[0]).toMatchObject({ vertical: CONTRACT });
    expect(await d.seen()[0]!.request!.json()).toMatchObject({ scopeId: TARGET_SCOPE, operation: 'crm/list-notes' });
  });

  it('refuses a member the target does not offer, and one named only on the prototype, dispatching nothing', async () => {
    for (const member of ['delete', 'constructor']) {
      const d = dispatch();
      const outcome = await entrypoint({ CONTROL_PLANE: directory({ targetVertical: 'acme/crm', operations: { list: 'crm/list-notes' } }), DISPATCH: d as never })
        .invoke(caller({ calls: [] }), byContract({ operation: member }));
      expect(outcome).toMatchObject({ ok: false, code: 'not_found' });
      expect(d.seen()).toEqual([]);
    }
  });

  it('a contract bound to no install is refused in words that say so', async () => {
    const outcome = await entrypoint({ CONTROL_PLANE: directory({ outcome: 'not-installed' }), DISPATCH: dispatch() as never })
      .invoke(caller({ calls: [] }), byContract());
    expect(outcome).toMatchObject({ ok: false, code: 'not_found', message: expect.stringContaining(`use of ${CONTRACT} is bound to no install`) });
  });

  it('a person’s call reads the members from the published entry, as it reads its target', async () => {
    const d = dispatch();
    const outcome = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: d as never, ROUTES: routes({ operations: { list: 'crm/list-notes' } }) })
      .invoke(caller({ calls: [] }), byContract({ onBehalf: { token: 't' } }));
    expect(outcome).toMatchObject({ ok: true });
    expect(await d.seen()[0]!.request!.json()).toMatchObject({ operation: 'crm/list-notes', onBehalf: { token: 't' } });
  });

  it('passes the platform’s client question through unmapped, and a call by name still needs its calls entry', async () => {
    const d = dispatch(200, { result: { clientId: 'notes-client' } });
    const outcome = await entrypoint({ CONTROL_PLANE: directory({ targetVertical: 'acme/crm', operations: {} }), DISPATCH: d as never })
      .invoke(caller({ calls: [] }), byContract({ operation: 'substrat.peer-client' }));
    expect(outcome).toMatchObject({ ok: true });
    expect(await d.seen()[0]!.request!.json()).toMatchObject({ operation: 'substrat.peer-client' });
    const byName = await entrypoint({ CONTROL_PLANE: directory(), DISPATCH: dispatch() as never }).invoke(caller({ calls: [] }), request());
    expect(byName).toMatchObject({ ok: false, code: 'forbidden' });
  });
});
