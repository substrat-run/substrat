/**
 * The MCP chain's master half through a GENERATED entry, in workerd as the platform uploads it
 * (#4532, D-96 step 6): the fixture declares `substrat.entry.mcpApps`, and the entry `renderEntry`
 * writes today hands `mountOperations` `mcp: { apps: door.mcpApps(mcpAppRoutes) }`.
 *
 * What this holds is the wiring as it runs: `/api/mcp` lists `apps_search` and `apps_call` to a
 * signed-in person, an app outside the register is refused, and a person signed in with a session
 * cookie, who presents no bearer issued to this app, gets no token, so that app answers unavailable
 * and the platform's MCP line is never reached. The exchange itself, with a bearer, and what the line
 * is handed are held by vertical-host's `worker-door-mcp-master.test.ts` through the real verifier.
 */
import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

interface TestEnv {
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

/** A provisioned install whose sign-in is an OIDC issuer. */
async function install(): Promise<{ t: TenantId; s: ScopeId }> {
  const i = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };
  expect((await platform('/internal/provision', { tenantId: i.t, scopeId: i.s, owner, entitlements })).status).toBe(201);
  const value = JSON.stringify({ mode: 'oidc', issuer: 'https://issuer.test', clientId: `client-${i.s}`, clientSecret: 'secret-1' });
  expect((await platform('/internal/configure', { tenantId: i.t, scopeId: i.s, entries: [{ key: 'substrat:auth', value }] })).status).toBe(200);
  return i;
}

/** A request routed to `i`, as `sub` when given (a session cookie this install's worker accepts), else as nobody. */
async function routed(i: { t: TenantId; s: ScopeId }, path: string, sub?: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'x-substrat-tenant': i.t, 'x-substrat-scope': i.s, 'x-substrat-router': e.ROUTER_SECRET };
  if (sub) {
    const { sessionSecret } = await (e.AUTH.get(e.AUTH.idFromName(i.t)) as unknown as {
      authWiring(scope: string): Promise<{ sessionSecret: string }>;
    }).authWiring(i.s);
    headers.cookie = `${SESSION_COOKIE}=${await mintSession(sessionSecret, sub)}`;
  }
  if (body === undefined) return SELF.fetch(`https://fixture.test${path}`, { headers });
  return SELF.fetch(`https://fixture.test${path}`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });
}

const rpc = (method: string, params: Record<string, unknown> = {}) => ({ jsonrpc: '2.0', id: 1, method, params });

describe("a generated entry lists the person's other apps at /api/mcp (#4532)", () => {
  /** Every outbound request the worker made, by URL: the MCP line would be one. */
  let outbound: string[];

  beforeEach(() => {
    outbound = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      outbound.push(String(input instanceof Request ? input.url : input));
      return new Response('not here', { status: 404 });
    });
    for (const m of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('lists apps_search and apps_call; a session cookie presents no bearer, so no token is made and the line is never reached', async () => {
    const i = await install();
    expect((await routed(i, '/api/me', 'sub-ann')).status).toBe(200); // claims the owner seat

    const listed = await routed(i, '/api/mcp', 'sub-ann', rpc('tools/list'));
    expect(listed.status).toBe(200);
    const tools = ((await listed.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['apps_search', 'apps_call']));

    const called = await routed(i, '/api/mcp', 'sub-ann', rpc('tools/call', { name: 'apps_call', arguments: { app: 'crm', tool: 'crm_list', arguments: {} } }));
    expect(called.status).toBe(200);
    const answer = ((await called.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
    expect(answer).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/^crm: no token for this app/) }] });

    const outside = await routed(i, '/api/mcp', 'sub-ann', rpc('tools/call', { name: 'apps_call', arguments: { app: 'billing', tool: 'x', arguments: {} } }));
    expect(((await outside.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text).toMatch(/No app "billing" here\. Your apps: crm\./);

    expect(outbound.filter((u) => u.startsWith('https://mcp.substrat.internal'))).toEqual([]);
  });

  it('answers nobody with a 401, and lists nothing', async () => {
    const i = await install();
    expect((await routed(i, '/api/mcp', undefined, rpc('tools/list'))).status).toBe(401);
  });
});
