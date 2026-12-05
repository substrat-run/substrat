/**
 * K-64's store call, end to end through a generated entry in workerd (#3378): a route of the
 * vertical's own calls `door.storeCall`, the door runs the vertical's mint as the signed-in caller,
 * and the host's store door on the routed scope spends the proof as the same caller before the call
 * leaves for the store.
 *
 * The worker is the fixture's entry as `renderEntry` writes it today, fronted by the platform's
 * entry as the uploader ships it (`vitest.store-entry.config.ts`). It builds its host with no store
 * runner, so a call takes the platform's hop (`STORE_CALL_URL`), which a deployment's router
 * answers. Everything this side of the hop is the deployed code: the door, the scope object that
 * mints the proof and spends it, the host's store door, and the invocation line the platform's
 * entry writes.
 *
 * What the recording stub on `STORE_CALL_URL` proves, and nothing more: that an allowed call makes
 * exactly ONE hop, carrying the routed scope, the binding, the operation, the input and the proof;
 * that a denied call makes none; and, with the console captured, what the request's invocation line
 * records and that neither the answer nor any line carries the proof or the mint's input. The stub
 * redeems nothing and decides nothing.
 *
 * What is authoritative here is the real host: the proof is spent on the scope's own record by the
 * host's store door before the hop is sent, and the replay below goes through that same door
 * (`CloudflareScopeHost.getScopeStore`) and that same scope object, so its refusal is the platform's
 * own one-use check, not the stub's. The router's side of the hop (it checks the proof is present and
 * well formed, and never hands it to a store) is held by `apps/router/test/store-calls.test.ts`, not
 * here: the router's handler is a different worker.
 *
 * The proof may travel only on that hop. Every request holds that it is in no answer, no printed
 * line and no other outbound request, and that neither is the mint's input.
 */
import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STORE_CALL_URL,
  STORE_PROOF_REFUSED,
  isStoreProofShape,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type StoreProof,
  type TenantId,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { MODULES, permissions } from './fixture/perms.js';
import { MINT_NOTE } from './fixture/routes.js';

interface TestEnv {
  SCOPE: DurableObjectNamespace;
  AUTH: DurableObjectNamespace;
  PLATFORM_SECRET: string;
  ROUTER_SECRET: string;
}
const e = env as unknown as TestEnv;

/** The relying-party session cookie (`@substrat-run/oidc-rp`'s name), and a mint for it: an HS256 JWT. */
const SESSION_COOKIE = 'sb_session';
async function mintSession(secret: string, sub: string): Promise<string> {
  const b64 = (v: ArrayBuffer | string) =>
    btoa(typeof v === 'string' ? v : String.fromCharCode(...new Uint8Array(v)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64(JSON.stringify({ alg: 'HS256' }))}.${b64(
    JSON.stringify({ sub, email: `${sub}@acme.test`, name: sub, iat: now, exp: now + 3600 }),
  )}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${unsigned}.${b64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(unsigned)))}`;
}

const owner = principalId.parse(ulid());
const entitlements = [{ entitlementKey: 'fixture', expiresAt: null, quota: null, plan: null, grantedAt: null, grantedBy: null }];

const platform = (path: string, body: unknown) =>
  SELF.fetch(`https://fixture.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
    body: JSON.stringify(body),
  });

interface Install {
  t: TenantId;
  s: ScopeId;
}

/** A provisioned install whose sign-in is an OIDC issuer that keeps no places index. */
async function install(): Promise<Install> {
  const i = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };
  expect((await platform('/internal/provision', { tenantId: i.t, scopeId: i.s, owner, entitlements })).status).toBe(201);
  const value = JSON.stringify({ mode: 'oidc', issuer: 'https://issuer.test', clientId: `client-${i.s}`, clientSecret: 'secret-1' });
  expect((await platform('/internal/configure', { tenantId: i.t, scopeId: i.s, entries: [{ key: 'substrat:auth', value }] })).status).toBe(200);
  return i;
}

/** A request routed to `i`, as `sub` when given (a session this install's worker accepts), else as nobody. */
async function routed(i: Install, path: string, sub?: string): Promise<Response> {
  const headers: Record<string, string> = { 'x-substrat-tenant': i.t, 'x-substrat-scope': i.s, 'x-substrat-router': e.ROUTER_SECRET };
  if (sub) {
    const { sessionSecret } = (await (e.AUTH.get(e.AUTH.idFromName(i.t)) as unknown as {
      authWiring(scope: string): Promise<{ sessionSecret: string }>;
    }).authWiring(i.s));
    headers.cookie = `${SESSION_COOKIE}=${await mintSession(sessionSecret, sub)}`;
  }
  return SELF.fetch(`https://fixture.test${path}`, { method: path.startsWith('/api/me') ? 'GET' : 'POST', headers });
}

/** What reached the platform's hop: the router's side of a store call. */
interface Hop {
  scopeId: string;
  binding: string;
  operation: string;
  input: unknown;
  proof: string;
}

describe('a generated entry’s store call (K-64, #3378)', () => {
  let hops: Hop[];
  /** Every other outbound request, its URL, headers and body, so a proof riding one would show. */
  let others: string[];
  let printed: string[];

  beforeEach(() => {
    hops = [];
    others = [];
    printed = [];
    // The platform's hop answers as a store would; any other request (the issuer's places
    // discovery among them) is recorded and finds nothing.
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : null;
      const url = String(request ? request.url : input);
      if (url !== STORE_CALL_URL) {
        const headers = JSON.stringify([...new Headers(init?.headers ?? request?.headers).entries()]);
        others.push(`${url} ${headers} ${String(init?.body ?? (request ? await request.clone().text() : ''))}`);
        return new Response('not here', { status: 404 });
      }
      const hop = JSON.parse(String(init?.body)) as Hop;
      hops.push(hop);
      return Response.json({ result: { answered: hop.operation } });
    });
    for (const m of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(' ')));
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /**
   * The answer (body and headers), every printed line and every outbound request but the hop, held
   * to carrying neither the proof nor the mint's input.
   */
  async function leakFree(res: Response): Promise<{ status: number; body: string }> {
    const body = await res.text();
    const answered = `${JSON.stringify([...res.headers.entries()])} ${body}`;
    for (const leak of [MINT_NOTE, ...hops.map((h) => h.proof)]) {
      expect(answered).not.toContain(leak);
      expect(printed.join('\n')).not.toContain(leak);
      expect(others.join('\n')).not.toContain(leak);
    }
    return { status: res.status, body };
  }

  /** The request's invocation line, as the platform's entry printed it. */
  const invocationLines = () =>
    printed
      .map((l) => {
        try {
          return JSON.parse(l) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((l) => l?.['substrat'] === 'invocation');

  it('the owner’s call reaches the store once, as them, on the routed scope; the proof is spent and never shown', async () => {
    const i = await install();
    const me = await routed(i, '/api/me', 'sub-ann'); // claims the owner seat
    expect(me.status).toBe(200);
    const principal = ((await me.json()) as { principal: PrincipalId }).principal;
    printed.length = 0;

    const res = await leakFree(await routed(i, '/api/graph/read', 'sub-ann'));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ answered: 'read' });
    expect(hops.map(({ proof, ...rest }) => rest)).toEqual([{ scopeId: i.s, binding: 'GRAPH', operation: 'read', input: { at: 'node-1' } }]);
    // The proof rode the hop, and only the hop (`leakFree` above holds the rest).
    expect(isStoreProofShape(hops[0]!.proof)).toBe(true);
    // The request's own line records the call, and only the facts a store-call line carries.
    const lines = invocationLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]?.['storeCalls']).toEqual([{ binding: 'GRAPH', operation: 'read', outcome: 'ok', durationMs: expect.any(Number) }]);

    // Spent, and that is the real host's verdict, not the stub's: the same proof, as the same
    // principal on the same scope, is refused by the host's store door against the scope object's
    // record, before anything is sent, so the hop count stays at one.
    const host = new CloudflareScopeHost({ scope: e.SCOPE, permissions });
    for (const m of MODULES) host.registerModule(m);
    const store = await host.getScopeStore(principal, i.t, i.s, 'GRAPH');
    const proof: StoreProof = { proof: hops[0]!.proof, binding: 'GRAPH', operation: 'read', expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const replay = await store.invoke('read', { at: 'node-1' }, proof).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect((replay as { extensions?: { reason?: unknown } }).extensions?.reason).toBe(STORE_PROOF_REFUSED);
    expect(hops).toHaveLength(1);
  });

  it('an operation the caller holds no key for is refused at the mint, and nothing leaves for the store', async () => {
    const i = await install();
    expect((await routed(i, '/api/me', 'sub-ann')).status).toBe(200);
    const res = await leakFree(await routed(i, '/api/graph/guarded', 'sub-ann'));
    expect(res.status).toBe(403);
    expect(hops).toEqual([]);
  });

  it('nobody signed in is 401, and nothing is minted or sent', async () => {
    const i = await install();
    const res = await leakFree(await routed(i, '/api/graph/read'));
    expect(res.status).toBe(401);
    expect(hops).toEqual([]);
  });
});
