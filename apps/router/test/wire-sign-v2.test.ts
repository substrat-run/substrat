import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { assertPlatformCall } from '@substrat-run/contracts/wire-auth';
import {
  decodeWireEnvelope,
  WIRE_AUDIENCE_VAR,
  WIRE_ENVELOPE_HEADER,
  WIRE_PLATFORM_KEYS_VAR,
  WIRE_ROUTER_KEYS_VAR,
  WIRE_STATE_VAR,
  wireDigest,
  wireVerifiedCallerOf,
  type WireClaims,
  type WireVerificationLine,
} from '@substrat-run/contracts/wire-signing';
import { readRoutedNode } from '@substrat-run/vertical-host';
import worker, { handleBrokerRelay, handleConnectorCall, handlePeerCall, type Env } from '../src/worker.js';
import { handleSupervisorRelay } from '../src/supervisor-relay.js';
import { legacyWithheldFor } from '../src/wire-version.js';

/**
 * What the calls the router signs name (K-66, #3372). A peer invocation and a broker relay name the
 * calling app and scope from the dispatch and the actor; a connector call names the platform; a route
 * names no caller. Every envelope is judged by the verifier the platform's entry wraps around a
 * deployment, in `signed-only`, and what the receiver reads back is what the entry recorded. A call
 * that cannot be signed is refused and never sent, not even on the legacy credential alone.
 */

const T = '01JZ0000000000000000000001';
const S = '01JZ0000000000000000000002';
const TARGET_SCOPE = '01JZ0000000000000000TARGET';
const CALLER_SCOPE = '01JZ0000000000000000CA11R2';
const SECRET = 'router-legacy-value';
const CALL_SECRET = 'platform-legacy-value';
const REF = 'fsm-01ky535a';
const PEER_REF = 'crm-01jz';

let active: { privateKey: string; publicKey: string };
let platformPair: { publicKey: string };

type Gate = <E>(
  worker: { fetch(request: Request, env: E, ctx: unknown): unknown },
  options: {
    routedNode: (headers: Headers, env: E) => { tenantId: string; scopeId: string; surface: string; verticalSlug: string | null } | null;
    routerSecret: (env: E) => string | undefined;
    platformSecret: (env: E) => string | undefined;
    nonceCache?: (env: E, scopeId: string) => { claim(nonce: string, exp: number): boolean | Promise<boolean> } | undefined;
    log?: (line: string) => void;
  },
) => { fetch?(request: Request, env: E, ctx: unknown): unknown };
let withWireGate: Gate;

beforeAll(async () => {
  [active, platformPair] = await Promise.all([generateScopeStoreKeyPair(), generateScopeStoreKeyPair()]);
  const gatePath = fileURLToPath(new URL('../../../packages/control-plane-api/platform-entry/wire-gate.ts', import.meta.url).href);
  ({ withWireGate } = (await import(/* @vite-ignore */ gatePath)) as { withWireGate: Gate });
});

afterEach(() => vi.restoreAllMocks());

const V2 = () => ({ WIRE_SIGN: 'on', WIRE_ROUTER_KEY: active.privateKey });

const claimsOf = (request: Request): WireClaims => decodeWireEnvelope(request.headers.get(WIRE_ENVELOPE_HEADER) ?? '')!.claims;

function captured() {
  const out: Record<string, unknown>[] = [];
  const err: Record<string, unknown>[] = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    if (typeof line === 'string') out.push(JSON.parse(line) as Record<string, unknown>);
  });
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    err.push(JSON.parse(String(line)) as Record<string, unknown>);
  });
  return { lines: out, errors: err };
}

/** A deployment in `signed-only` behind the entry's verifier, for audience `aud`, recording what it was handed. */
function deployment(aud: string, own?: { router: string; platform: string; state: 'dual' | 'signed-only' }) {
  const env = {
    ROUTER_SECRET: own?.router ?? SECRET,
    CALL_SECRET: own?.platform ?? CALL_SECRET,
    [WIRE_ROUTER_KEYS_VAR]: active.publicKey,
    [WIRE_PLATFORM_KEYS_VAR]: platformPair.publicKey,
    [WIRE_AUDIENCE_VAR]: aud,
    [WIRE_STATE_VAR]: own?.state ?? 'signed-only',
  };
  const lines: WireVerificationLine[] = [];
  const handed: Request[] = [];
  const sent: Request[] = [];
  const gate = withWireGate<typeof env>(
    {
      fetch: async (request: Request, e: typeof env) => {
        handed.push(request);
        if (new URL(request.url).pathname.startsWith('/internal/')) {
          assertPlatformCall(request.headers, { expectedSecret: e.CALL_SECRET });
          if (new URL(request.url).pathname === '/internal/broker-relay') return Response.json({ outcome: 'accepted', duplicate: false });
          return Response.json({ result: { ok: true } });
        }
        return Response.json({ node: readRoutedNode(request.headers, { expectedSecret: e.ROUTER_SECRET }) });
      },
    },
    {
      routedNode: (headers, e) => readRoutedNode(headers, { expectedSecret: e.ROUTER_SECRET }),
      routerSecret: (e) => e.ROUTER_SECRET,
      platformSecret: (e) => e.CALL_SECRET,
      nonceCache: () => ({ claim: () => true }),
      log: (line) => lines.push(JSON.parse(line) as WireVerificationLine),
    },
  );
  const ns = {
    get: () => ({
      fetch: (request: Request) => {
        sent.push(request);
        return gate.fetch!(request, env, {}) as Promise<Response>;
      },
    }),
  };
  return Object.assign(ns, { lines, handed, sent });
}

/** A directory resolving the peer target at `ref`, and one hostname for a route. */
function directory(ref = PEER_REF) {
  const row = { tenant_id: T, scope_id: S, vertical_slug: 'fsm', surface: 'app', region: null, status: 'active', deployment_ref: REF };
  return {
    idFromName: () => 'id',
    get: () => ({
      readRoute: async (hostname: string) => (hostname === 'acme.example.com' ? row : undefined),
      peerCallTarget: async (tenantId: string, _scope: string, _caller: string, vertical: string) => ({
        caller: { state: 'ok', status: 'active' },
        outcome: 'resolved',
        count: 0,
        target: { scope_id: TARGET_SCOPE, tenant_id: tenantId, vertical, deployment_ref: ref, outbound_json: '[]', calls_json: null },
      }),
    }),
  } as unknown as DurableObjectNamespace;
}

const envOf = (dispatch: unknown, wire: Record<string, string | undefined>, ref = PEER_REF) =>
  ({ ROUTER_SECRET: SECRET, PLATFORM_SECRET: CALL_SECRET, CONTROL_PLANE: directory(ref), DISPATCH: dispatch, ...wire }) as unknown as Env;

/** The dispatch parameters egress reads: the calling app and the scope its dispatch served. */
const CALLER = { vertical: 'acme/board-room', tenantId: T, scopeId: CALLER_SCOPE, calls: ['acme/crm'], depth: 0 };
const personRoutes = {
  get: async () => ({
    v: 1, peer: true, caller_tenant_slug: null,
    target: { tenant_id: T, scope_id: TARGET_SCOPE, vertical: 'acme/crm',
      dispatch: { kind: 'version', ref: PEER_REF, outbound_json: '[]', calls_json: null } },
  }),
} as unknown as KVNamespace;
const peer = (env: Env, onBehalf?: string) =>
  handlePeerCall(onBehalf ? { ...env, ROUTES: personRoutes } : env, CALLER,
    { vertical: 'acme/crm', operation: 'customer/list', ...(onBehalf ? { onBehalf: { token: onBehalf } } : {}) });

const relay = (env: Env) =>
  handleBrokerRelay(env, { ...CALLER, calls: [] }, {
    to: 'acme/crm',
    message: { id: '01JZ00000000000000000MSG01', kind: 'event', scopeId: CALLER_SCOPE, type: 'order.placed', body: {}, committedAt: '2026-11-28T10:00:00.000Z' },
  });

const connection = { id: '01JZ00000000000000C0NNECT0', tenantId: T, vertical: 'fsm', provider: 'acme.docbox', externalAccountRef: null, expiresAt: null, secret: { k: 'v' } };
const binding = { scopeId: S, operation: 'docs/land', permission: 'documents:land', options: {}, declared: {}, boundAt: '2026-10-01T00:00:00.000Z' };
const sweep = (env: Env) =>
  handleConnectorCall(env, { deploymentRef: REF, slug: 'fsm', tenantId: T, hosts: [], scopeId: S }, { role: 'sweep', provider: 'acme.docbox', connection, binding, state: [] });

describe('off: every call goes as it did before signing existed', () => {
  it('a peer invocation, a broker relay and a connector call each go unsigned, on the legacy credential', async () => {
    const off = { ...V2(), WIRE_SIGN: 'off' };
    const toPeer = deployment(PEER_REF);
    const toConnector = deployment(REF);
    const log = captured();
    // What left the router; the deployment here is signed-only, so its answer is beside the point.
    await peer(envOf(toPeer, off));
    await relay(envOf(toPeer, off));
    await sweep(envOf(toConnector, off));
    expect([toPeer.sent.length, toConnector.sent.length]).toEqual([2, 1]);
    for (const sent of [...toPeer.sent, ...toConnector.sent]) expect(sent.headers.has(WIRE_ENVELOPE_HEADER)).toBe(false);
    expect([...log.lines, ...log.errors].filter((l) => String(l['router']).startsWith('wire-sign'))).toEqual([]);
  });
});

describe('on: every row of K-66’s table, accepted by the entry in signed-only', () => {
  it('a peer invocation names the dispatch’s app and scope, acting as itself', async () => {
    const d = deployment(PEER_REF);
    const log = captured();
    expect(await peer(envOf(d, V2()))).toMatchObject({ ok: true });
    expect(claimsOf(d.sent[0]!)).toMatchObject({ iss: 'router', kind: 'call', callerApp: 'acme/board-room', callerScope: CALLER_SCOPE, actor: 'app' });
    expect(d.lines).toEqual([expect.objectContaining({ outcome: 'signed-accepted', envelope: 2 })]);
    expect(wireVerifiedCallerOf(d.handed[0]!)).toEqual({ iss: 'router', callerApp: 'acme/board-room', callerScope: CALLER_SCOPE, actor: 'app' });
    expect(log.lines).toEqual([{ router: 'wire-sign', kind: 'call', aud: PEER_REF, v: 2, outcome: 'signed' }]);
  });

  it('a peer invocation for a person binds the digest of the very token it carries', async () => {
    const d = deployment(PEER_REF);
    captured();
    const token = 'eyJ.a-delegated-token.sig';
    expect(await peer(envOf(d, V2()), token)).toMatchObject({ ok: true });
    const actor = `person:${await wireDigest(token)}`;
    expect(claimsOf(d.sent[0]!)).toMatchObject({ callerApp: 'acme/board-room', callerScope: CALLER_SCOPE, actor });
    expect(wireVerifiedCallerOf(d.handed[0]!)).toMatchObject({ actor });
  });

  it('a broker relay names the sending app and scope, acting as itself', async () => {
    const d = deployment(PEER_REF);
    captured();
    expect(await relay(envOf(d, V2()))).toEqual({ ok: true, answer: { outcome: 'accepted', duplicate: false } });
    expect(wireVerifiedCallerOf(d.handed[0]!)).toEqual({ iss: 'router', callerApp: 'acme/board-room', callerScope: CALLER_SCOPE, actor: 'app' });
  });

  it('a supervisor relay (#3491) names the app from its binding and the scope the directory held to it', async () => {
    const d = deployment(PEER_REF);
    captured();
    const message = { id: '01JZ00000000000000000MSG01', kind: 'event', scopeId: CALLER_SCOPE, type: 'order.placed', body: {}, committedAt: '2026-11-28T10:00:00.000Z' };
    expect(await handleSupervisorRelay(envOf(d, V2()), { app: 'acme/board-room', calls: [] }, { tenantId: T, scopeId: CALLER_SCOPE }, { to: 'acme/crm', message }, 'open')).toEqual({
      ok: true,
      answer: { outcome: 'accepted', duplicate: false },
    });
    expect(wireVerifiedCallerOf(d.handed[0]!)).toEqual({ iss: 'router', callerApp: 'acme/board-room', callerScope: CALLER_SCOPE, actor: 'app' });
  });

  it('a connector call names no caller and the platform', async () => {
    const d = deployment(REF);
    captured();
    expect((await sweep(envOf(d, V2()))).status).toBe(200);
    expect(wireVerifiedCallerOf(d.handed[0]!)).toEqual({ iss: 'router', callerApp: null, callerScope: null, actor: 'platform' });
  });

  it('a route names no caller and no actor, and nothing is recorded', async () => {
    const d = deployment(REF);
    captured();
    const res = await worker.fetch(new Request('https://acme.example.com/api/orders'), envOf(d, V2()));
    expect(res.status).toBe(200);
    expect(claimsOf(d.sent[0]!)).toMatchObject({ kind: 'route', callerApp: null, callerScope: null, actor: null });
    expect(d.lines).toEqual([expect.objectContaining({ outcome: 'signed-accepted', envelope: 2 })]);
    expect(wireVerifiedCallerOf(d.handed[0]!)).toBeNull();
  });
});

describe('on, a call that cannot go as version 2: refused, never sent another way', () => {
  it.each([
    ['no key', { WIRE_ROUTER_KEY: undefined }, PEER_REF, 'unset'],
    ['a key that will not import', { WIRE_ROUTER_KEY: '!!not-a-key!!' }, PEER_REF, 'encoding'],
    ['claims the encoder refuses (an over-long deployment name)', {}, 'r'.repeat(256), 'claims'],
  ] as const)('a peer invocation with %s', async (_, over, ref, reason) => {
    const d = deployment(ref);
    const log = captured();
    const outcome = await peer(envOf(d, { ...V2(), ...over }, ref));
    expect(outcome).toMatchObject({ ok: false, status: 503, code: 'unavailable' });
    expect(d.sent).toEqual([]);
    expect(log.errors).toEqual([{ router: 'wire-sign-refused', kind: 'call', aud: ref, v: 2, reason }]);
    if ('WIRE_ROUTER_KEY' in over && over.WIRE_ROUTER_KEY) expect(JSON.stringify([outcome, log])).not.toContain(over.WIRE_ROUTER_KEY);
  });

  it('a route the signer cannot sign still goes with its legacy headers: it names no caller', async () => {
    const d = deployment(REF);
    const log = captured();
    const res = await worker.fetch(new Request('https://acme.example.com/api/orders'), envOf(d, { ...V2(), WIRE_ROUTER_KEY: undefined }));
    expect(d.sent).toHaveLength(1);
    expect(d.sent[0]!.headers.has(WIRE_ENVELOPE_HEADER)).toBe(false);
    expect(d.sent[0]!.headers.get('x-substrat-router')).toBe(SECRET);
    // signed-only refuses it, as it refuses every unsigned route: the route's fallback, unchanged.
    expect(res.status).toBe(401);
    expect(log.errors).toEqual([{ router: 'wire-sign-failed', kind: 'route', aud: REF, reason: 'unset' }]);
  });
});

describe('WIRE_LEGACY_WITHHOLD (K-58 step 7): an app it names is sent neither shared value', () => {
  /** A script given values of its own by the withdrawal (W6), in `dual`: the shared ones are no use to it. */
  const OWN = { router: 'own-router-value', platform: 'own-platform-value', state: 'dual' } as const;
  const shared = (r: Request) => [r.headers.get('x-substrat-router'), r.headers.get('x-substrat-platform')];

  it('fleet: a route, a peer invocation, a broker relay and a connector call each go on the envelope alone, and the entry hands the app its own values', async () => {
    const toRoute = deployment(REF, OWN);
    const toPeer = deployment(PEER_REF, OWN);
    const toConnector = deployment(REF, OWN);
    captured();
    const withheld = { ...V2(), WIRE_LEGACY_WITHHOLD: 'fleet' };
    const res = await worker.fetch(new Request('https://acme.example.com/api/orders'), envOf(toRoute, withheld));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { node: unknown }).node).toMatchObject({ tenantId: T, scopeId: S });
    expect(await peer(envOf(toPeer, withheld))).toMatchObject({ ok: true });
    expect(await relay(envOf(toPeer, withheld))).toMatchObject({ ok: true });
    expect((await sweep(envOf(toConnector, withheld))).status).toBe(200);
    const sent = [...toRoute.sent, ...toPeer.sent, ...toConnector.sent];
    expect(sent).toHaveLength(4);
    for (const r of sent) {
      expect(shared(r)).toEqual([null, null]);
      expect(r.headers.has(WIRE_ENVELOPE_HEADER)).toBe(true);
    }
    for (const d of [toRoute, toPeer, toConnector]) for (const line of d.lines) expect(line).toMatchObject({ outcome: 'signed-accepted' });
    expect(JSON.stringify(sent.map((r) => [...r.headers]))).not.toContain(SECRET);
  });

  it('canary: only the app it names; any other app, or a refused value, still gets the legacy headers', async () => {
    captured();
    const named = deployment(REF, OWN);
    const other = deployment(PEER_REF);
    const canary = { ...V2(), WIRE_LEGACY_WITHHOLD: 'canary:fsm' };
    await worker.fetch(new Request('https://acme.example.com/api/orders'), envOf(named, canary));
    await peer(envOf(other, canary));
    expect(shared(named.sent[0]!)).toEqual([null, null]);
    expect(shared(other.sent[0]!)).toEqual([null, CALL_SECRET]);
    const typo = deployment(REF);
    await worker.fetch(new Request('https://acme.example.com/api/orders'), envOf(typo, { ...V2(), WIRE_LEGACY_WITHHOLD: 'canary:fsm,crm' }));
    expect(shared(typo.sent[0]!)).toEqual([SECRET, null]);
  });

  it('a refused value withholds nothing and warns once per reason, naming the reason and never the value', () => {
    const warned: string[] = [];
    const warn = (line: string) => warned.push(line);
    expect(legacyWithheldFor('everyone', 'fsm', warn)).toBe(false);
    expect(legacyWithheldFor('everyone', 'acme/crm', warn)).toBe(false);
    expect(legacyWithheldFor('canary:fsm,crm', 'fsm', warn)).toBe(false);
    expect(warned.map((l) => JSON.parse(l) as unknown)).toEqual([
      { router: 'wire-legacy-withhold-refused', reason: expect.stringContaining('`off`, `canary:<vertical>` or `fleet`') },
      { router: 'wire-legacy-withhold-refused', reason: 'a canary names one app' },
    ]);
    expect(warned.join('')).not.toContain('everyone');
  });

  it('with signing off, a withheld app is sent nothing at all: never a request with neither credential', async () => {
    const toRoute = deployment(REF, OWN);
    const toPeer = deployment(PEER_REF, OWN);
    const log = captured();
    const off = { ...V2(), WIRE_SIGN: 'off', WIRE_LEGACY_WITHHOLD: 'fleet' };
    const res = await worker.fetch(new Request('https://acme.example.com/api/orders'), envOf(toRoute, off));
    expect(res.status).toBe(503);
    expect(await peer(envOf(toPeer, off))).toMatchObject({ ok: false, status: 503, code: 'unavailable' });
    expect([toRoute.sent, toPeer.sent]).toEqual([[], []]);
    expect(log.errors).toContainEqual({ router: 'wire-sign-refused', kind: 'call', aud: PEER_REF, v: 2, reason: 'unsigned' });
  });
});

describe('a region node’s dispatch: never signed, never signed-only, no router credential', () => {
  const target = { tenantId: T, scopeId: S, verticalSlug: 'fsm', surface: 'app', region: null, deploymentRef: REF };

  it.each([
    ['with a signing key', () => V2()],
    ['with no signing key', () => ({ WIRE_SIGN: 'on' })],
  ])('%s: the request goes on its node headers, with no envelope and no credential', async (_, wire) => {
    const handed: Request[] = [];
    const log = captured();
    const env = {
      ROUTER_SECRET: SECRET,
      CONTROL_PLANE: directory(),
      regionResolve: async () => target,
      regionDispatch: async (_target: unknown, request: Request) => {
        handed.push(request);
        return new Response('ok');
      },
      WIRE_LEGACY_WITHHOLD: 'fleet',
      ...wire(),
    } as unknown as Env;
    const asked = new Request('https://acme.example.com/api/orders', { headers: { 'x-substrat-router': 'caller-sent' } });
    const res = await worker.fetch(asked, env);
    expect(res.status).toBe(200);
    expect(handed).toHaveLength(1);
    expect(handed[0]!.headers.has(WIRE_ENVELOPE_HEADER)).toBe(false);
    expect(handed[0]!.headers.has('x-substrat-router')).toBe(false);
    expect(handed[0]!.headers.get('x-substrat-tenant')).toBe(T);
    expect(log.errors).toEqual([]);
    expect(log.lines).toContainEqual(expect.objectContaining({ router: 'request', deploymentRef: REF }));
  });
});
