/**
 * K-64's store call for the common case through the door (#3378): `door.storeCall(c, …)` runs the
 * vertical's own mint operation as the signed-in caller, then the host's store door on the routed
 * scope as the same caller, which spends the proof before the store is reached.
 *
 * The host is a real SQLite scope host with the store-proof fixture (`@test/sp`: `sp/mint` calls
 * `ctx.storeProof`, `GRAPH`'s operations are keyed `sp:call` and `guarded` `sp:other`), the real
 * permission checker and a recording store runner. Only the sign-in is a stand-in, as in the
 * people door's suite: the provider resolves whoever `subject` is. The route sits behind the real
 * `invocationLog`, under the router's signed headers, so the request's line is the one a deployment
 * writes.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type StoreProof, type StoreRequest } from '@substrat-run/contracts';
import { ulid, type ScopeStoreRunner } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { SP_CALL, STORE_PROOF_HOST, storeProofMod } from '@substrat-run/contract-tests';
import type { AuthSubject } from '@substrat-run/vertical-auth/provider';

let subject: AuthSubject | null = null;
/** The instance's sign-in: none, unless a case signs people in at an issuer (K-67's `onBehalf: 'session'`). */
let identity: { mode: 'oidc'; issuer: string; clientId: string; clientSecret: string } | null = null;
/** Each sign-in wiring: whether a refresh store is wired (logout can forget), and whether sign-in keeps one. */
const keptRefresh: { wired: boolean; keeps: boolean }[] = [];

vi.mock('@substrat-run/vertical-auth', async () => {
  const provider = await vi.importActual<typeof import('@substrat-run/vertical-auth/oidc-rp-provider')>(
    '@substrat-run/vertical-auth/oidc-rp-provider',
  );
  return {
    AuthConfigError: class extends Error {},
    IdentityDO: class {},
    authorizationServersOf: () => [],
    instanceAuthFor: async (options: { refreshStore?: unknown; keepRefreshTokens?: false }) => {
      keptRefresh.push({ wired: options.refreshStore !== undefined, keeps: options.refreshStore !== undefined && options.keepRefreshTokens !== false });
      return {
        identity,
        settings: {},
        provider: () => ({ resolve: async () => subject, handle: async () => new Response('login') }),
      };
    },
    mintOwnerClaimLink: vi.fn(),
    placesReporter: () => ({}),
    reportScopeMembers: vi.fn(),
    verifiedEmailOf: provider.verifiedEmailOf,
  };
});
vi.mock('@substrat-run/vertical-auth/owner-claim-routes', () => ({ mountOwnerClaim: vi.fn() }));

const { workerDoor } = await import('../src/worker-door.js');
const { problemResponse } = await import('../src/errors.js');
const { invocationLog } = await import('../src/invocation-log.js');

type Env = { ROUTER_SECRET: string };
const ENV: Env = { ROUTER_SECRET: 'router-sekret' };
/** Carried in every mint's input: it must never come back, nor reach a line. */
const MINT_MARK = 'mint-input-mark-7f3a';

describe('the door’s store call: check, mint, call (K-64, #3378)', () => {
  const staff = platformActorId.parse(ulid());
  const ada = principalId.parse(ulid());
  const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
  let dir: string;
  let host: SqliteScopeHost;
  let reached: StoreRequest[];
  let minted: unknown[];
  let printed: string[];

  const runner: ScopeStoreRunner = {
    driver: 'recording',
    async start() {},
    async stop() {},
    async invoke(_address, request) {
      reached.push(request);
      return { result: { answered: request.operation } };
    },
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'door-store-'));
    reached = [];
    minted = [];
    printed = [];
    // Every console line the request wrote, the invocation line among them.
    for (const m of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(' ')));
    }
    subject = { sub: 'ada-sub', email: 'ada@example.com', name: 'Ada', emailVerified: true };
    host = new SqliteScopeHost({ ...STORE_PROOF_HOST, dir, scopeStores: { runners: [{ binding: 'GRAPH', runner }] } });
    host.registerModule(storeProofMod);
    await host.admin.createTenant(staff, { id: node.tenantId, slug: `t-${node.tenantId.toLowerCase()}`, name: 'T' });
    await host.admin.grantEntitlement(staff, node.tenantId, 'sp');
    await host.admin.defineRole(staff, node.tenantId, { key: 'sp-caller', permissions: [SP_CALL], source: 'vertical' });
    await host.provisionScope(staff, { tenantId: node.tenantId, scopeId: node.scopeId, vertical: 'docs' });
    await host.admin.activateScope(staff, node.tenantId, node.scopeId);
    // Ada holds `sp:call`, never `sp:other`.
    await host.admin.assignRole(staff, { principalId: ada, roleKey: 'sp-caller', node: { tenantId: node.tenantId, scopeId: null } });
    // What the mint answered, kept so a case can try to spend it twice.
    const getScope = host.getScope.bind(host);
    vi.spyOn(host, 'getScope').mockImplementation(async (...args: Parameters<SqliteScopeHost['getScope']>) => {
      const stub = await getScope(...args);
      return {
        tenantId: stub.tenantId,
        scopeId: stub.scopeId,
        invoke: async (operation: string, input?: unknown, options?: never) => {
          const out = await stub.invoke(operation, input, options);
          if (operation === 'sp/mint') minted.push(out);
          return out;
        },
      } as never;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    identity = null;
    keptRefresh.length = 0;
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The request's invocation line, as the middleware printed it. */
  const lineOf = () => printed.map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return null; } }).find((l) => l?.['substrat'] === 'invocation');

  /**
   * One request whose route makes the call, behind the invocation log and answered as the entry
   * answers a problem. The mint, the binding and the operation are the route's own, as route code
   * writes them; the request names none of them.
   */
  const request = async (call: {
    operation: string;
    mintFor?: string;
    token?: string;
    session?: { refreshTokens: boolean };
    /** The door's `storeCalls` (K-67), read off the env as a generated entry reads its switch. */
    storeCalls?: 'person' | 'app';
    /** The route's own `onBehalf: 'app'`. */
    asApp?: true;
  }) => {
    const door = workerDoor<Env>({
      directory: () =>
        ({
          resolvePrincipal: async () => ada,
          sessionRefresh: async () => ({ sub: 'ada-sub', refreshToken: 'rt-1' }),
          putSessionRefresh: async () => {},
          deleteSessionRefresh: async () => {},
        }) as never,
      ...(call.session?.refreshTokens ? { refreshTokens: true as const } : {}),
      ...(call.storeCalls ? { storeCalls: (env: Env & { SWITCH?: string }) => (env.SWITCH === 'on' ? 'person' : 'app') } : {}),
      nodeFor: () => node,
      // The real host's two doors. Arriving seats a person's self shapes, which only the Durable
      // Object host does locally (`grantSelfShapesLocal`); nothing here declares one, so it seats none.
      hostFor: () =>
        ({
          getScope: (...a: Parameters<SqliteScopeHost['getScope']>) => host.getScope(...a),
          getScopeStore: (...a: Parameters<SqliteScopeHost['getScopeStore']>) => host.getScopeStore(...a),
          grantSelfShapesLocal: async () => [],
        }) as never,
      envSpec: [],
    });
    const app = new Hono<{ Bindings: Env }>();
    app.use('*', invocationLog<Env>({ routerSecret: (env) => env.ROUTER_SECRET }));
    app.onError((err, c) => problemResponse(c, err));
    app.post('/api/graph', async (c) =>
      c.json(
        (await door.storeCall(c, {
          mint: 'sp/mint',
          mintInput: { binding: 'GRAPH', operation: call.mintFor ?? call.operation, note: MINT_MARK },
          binding: 'GRAPH',
          operation: call.operation,
          input: { at: 'node-1' },
          ...(call.token
            ? { onBehalf: { token: call.token } }
            : call.session
              ? { onBehalf: 'session' as const }
              : call.asApp
                ? { onBehalf: 'app' as const }
                : {}),
        })) as object,
      ),
    );
    const headers = {
      'x-substrat-router': ENV.ROUTER_SECRET,
      'x-substrat-tenant': node.tenantId,
      'x-substrat-scope': node.scopeId,
      'x-substrat-vertical': 'acme/docs',
      'x-substrat-surface': 'app',
    };
    const res = await app.request('/api/graph', { method: 'POST', headers }, { ...ENV, ...(call.storeCalls === 'person' ? { SWITCH: 'on' } : {}) });
    const body = await res.text();
    // Neither the proof nor the mint's input is answered or printed, whatever the outcome.
    const secrets = minted.map((m) => (m as StoreProof).proof);
    for (const leak of [MINT_MARK, ...secrets]) {
      expect(body).not.toContain(leak);
      expect(printed.join('\n')).not.toContain(leak);
    }
    return { status: res.status, body };
  };

  it('a caller holding the key: the store answers once, through the host’s door on the routed scope, and the proof is spent', async () => {
    const store = vi.spyOn(host, 'getScopeStore');
    const res = await request({ operation: 'read' });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ answered: 'read' });
    expect(reached.map((r) => [r.operation, r.input])).toEqual([['read', { at: 'node-1' }]]);
    expect(minted).toHaveLength(1);
    // Minted and redeemed as the same principal, on the same routed scope; the door passes no observer.
    expect(host.getScope).toHaveBeenCalledWith(ada, node.tenantId, node.scopeId, expect.anything());
    expect(store.mock.calls).toEqual([[ada, node.tenantId, node.scopeId, 'GRAPH']]);
    // So the call is the request's own store-call line (#2245), and nothing more of it.
    expect(lineOf()?.['storeCalls']).toEqual([{ binding: 'GRAPH', operation: 'read', outcome: 'ok', durationMs: expect.any(Number) }]);
    const replay = await (await host.getScopeStore(ada, node.tenantId, node.scopeId, 'GRAPH'))
      .invoke('read', {}, minted[0] as StoreProof)
      .then(() => undefined, (e: unknown) => e);
    expect((replay as { extensions?: { reason?: unknown } }).extensions?.reason).toBe('store_proof_refused');
    expect(reached).toHaveLength(1);
  });

  it("a route's person token reaches the door as its options, and a host with no verifier refuses it unreached (K-67)", async () => {
    const store = vi.spyOn(host, 'getScopeStore');
    const res = await request({ operation: 'read', token: 'a.person.token' });
    expect(res.status).toBe(403);
    expect(res.body).not.toContain('a.person.token');
    expect(store.mock.calls).toEqual([[ada, node.tenantId, node.scopeId, 'GRAPH', { onBehalf: { token: 'a.person.token' } }]]);
    expect(reached).toEqual([]);
  });

  describe("with `onBehalf: 'session'`, the door obtains the person's own live token itself (K-67)", () => {
    const ISSUER = 'https://issuer.example.test';
    const TOKEN_ENDPOINT = `${ISSUER}/oauth2/token`;
    const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    let grants: string[];
    let refresh: { status: number; body: unknown };
    let idToken: string;
    beforeEach(() => {
      identity = { mode: 'oidc', issuer: ISSUER, clientId: 'docs-client', clientSecret: 'docs-secret' };
      // A session of its own per case: the session token is kept per (issuer, client, sid) in the isolate.
      subject = { sub: 'ada-sub', email: 'ada@example.com', name: 'Ada', emailVerified: true, sid: `sid-${ulid()}` };
      grants = [];
      idToken = `${b64({ alg: 'RS256' })}.${b64({ iss: ISSUER, sub: 'ada-sub', aud: 'docs-client', exp: Math.floor(Date.now() / 1000) + 300 })}.sig`;
      refresh = { status: 200, body: { id_token: idToken, refresh_token: 'rt-2' } };
      vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url === `${ISSUER}/.well-known/openid-configuration`) return Response.json({ issuer: ISSUER, token_endpoint: TOKEN_ENDPOINT, jwks_uri: `${ISSUER}/jwks` });
        if (url !== TOKEN_ENDPOINT) throw new Error(`unexpected fetch: ${url}`);
        grants.push(new URLSearchParams(String(init?.body)).get('grant_type') ?? '');
        return Response.json(refresh.body, { status: refresh.status });
      }) as typeof fetch);
    });

    it("refreshes the session and hands the store door the session's own id_token, never answering or printing it", async () => {
      const store = vi.spyOn(host, 'getScopeStore');
      const res = await request({ operation: 'read', session: { refreshTokens: true } });
      expect(grants).toEqual(['refresh_token']);
      expect(store.mock.calls).toEqual([[ada, node.tenantId, node.scopeId, 'GRAPH', { onBehalf: { token: idToken } }]]);
      // This host has no router to verify a person, so it refuses, unreached, as for a route's own token.
      expect(res.status).toBe(403);
      expect(reached).toEqual([]);
      for (const leak of [idToken, 'rt-1', 'rt-2']) {
        expect(res.body).not.toContain(leak);
        expect(printed.join('\n')).not.toContain(leak);
      }
    });

    it.each<[string, Parameters<typeof request>[0], { issuer: boolean; person: boolean; bearer?: boolean }]>([
      ['the door asks for the person and the route names nobody', { operation: 'read', storeCalls: 'person' }, { issuer: true, person: true }],
      ['the route asks for the app over the door', { operation: 'read', storeCalls: 'person', asApp: true }, { issuer: true, person: false }],
      ['an instance that signs nobody in at an issuer', { operation: 'read', storeCalls: 'person' }, { issuer: false, person: false }],
      ['the door asks for the app', { operation: 'read', storeCalls: 'app' }, { issuer: true, person: false }],
      ['a request with no session here (a bearer client)', { operation: 'read', storeCalls: 'person' }, { issuer: true, person: false, bearer: true }],
    ])("the door's storeCalls decides a call naming no onBehalf (K-67): %s", async (_name, call, { issuer, person, bearer }: { issuer: boolean; person: boolean; bearer?: boolean }) => {
      if (!issuer) identity = null;
      if (bearer) subject = { ...subject!, sid: undefined };
      const store = vi.spyOn(host, 'getScopeStore');
      const res = await request(call);
      // The store is wired either way, so logout forgets a kept token; sign-in keeps one only while the answer is the person.
      expect(keptRefresh.length).toBeGreaterThan(0);
      expect(keptRefresh.every((k) => k.wired && k.keeps === (call.storeCalls === 'person'))).toBe(true);
      if (person) {
        // Not declared `refreshTokens`: the person's default keeps what the call needs on its own.
        expect(grants).toEqual(['refresh_token']);
        expect(store.mock.calls).toEqual([[ada, node.tenantId, node.scopeId, 'GRAPH', { onBehalf: { token: idToken } }]]);
        expect(res.status).toBe(403); // no router here to verify a person
      } else {
        expect(grants).toEqual([]);
        expect(store.mock.calls).toEqual([[ada, node.tenantId, node.scopeId, 'GRAPH']]);
        expect(res.status).toBe(200);
        expect(reached).toHaveLength(1);
      }
    });

    it.each<[string, () => void, boolean, number]>([
      ['a session that keeps no refresh token (no sid)', () => void (subject = { ...subject!, sid: undefined }), true, 401],
      ['an issuer that refuses the refresh token', () => void (refresh = { status: 400, body: { error: 'invalid_grant' } }), true, 401],
      ['an issuer that cannot answer', () => void (refresh = { status: 503, body: {} }), true, 503],
      ['a door that keeps no refresh tokens', () => {}, false, 500],
    ])('refuses %s before anything is minted', async (_name, arrange, refreshTokens, status) => {
      arrange();
      const store = vi.spyOn(host, 'getScopeStore');
      const res = await request({ operation: 'read', session: { refreshTokens } });
      expect(res.status).toBe(status);
      expect(minted).toEqual([]);
      expect(store).not.toHaveBeenCalled();
      expect(reached).toEqual([]);
    });
  });

  it('a caller without the key is refused at the mint, and the store is never reached', async () => {
    const store = vi.spyOn(host, 'getScopeStore');
    const res = await request({ operation: 'guarded' });
    expect(res.status).toBe(403);
    expect(minted).toEqual([]);
    expect(store).not.toHaveBeenCalled();
    expect(reached).toEqual([]);
  });

  it('a mint that answers a proof for another operation is refused before the door', async () => {
    const store = vi.spyOn(host, 'getScopeStore');
    const res = await request({ operation: 'increment', mintFor: 'read' });
    expect(res.status).toBe(500);
    expect(minted).toHaveLength(1);
    expect(store).not.toHaveBeenCalled();
    expect(reached).toEqual([]);
  });

  it('nobody signed in is 401, and nothing is minted or called', async () => {
    subject = null;
    const res = await request({ operation: 'read' });
    expect(res.status).toBe(401);
    expect(minted).toEqual([]);
    expect(reached).toEqual([]);
  });
});
