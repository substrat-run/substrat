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

vi.mock('@substrat-run/vertical-auth', async () => {
  const provider = await vi.importActual<typeof import('@substrat-run/vertical-auth/oidc-rp-provider')>(
    '@substrat-run/vertical-auth/oidc-rp-provider',
  );
  return {
    AuthConfigError: class extends Error {},
    IdentityDO: class {},
    authorizationServersOf: () => [],
    instanceAuthFor: async () => ({
      identity: null,
      settings: {},
      provider: () => ({ resolve: async () => subject, handle: async () => new Response('login') }),
    }),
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
  const request = async (call: { operation: string; mintFor?: string; token?: string }) => {
    const door = workerDoor<Env>({
      directory: () => ({ resolvePrincipal: async () => ada }) as never,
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
          ...(call.token ? { onBehalf: { token: call.token } } : {}),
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
    const res = await app.request('/api/graph', { method: 'POST', headers }, ENV);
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
