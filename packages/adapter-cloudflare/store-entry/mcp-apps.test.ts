/**
 * The MCP chain's master half through a GENERATED entry, in workerd as the platform uploads it
 * (#4532, D-96 step 6): the fixture declares `substrat.entry.mcpApps`, and the entry `renderEntry`
 * writes today hands `mountOperations` `mcp: { apps: door.mcpApps(mcpAppRoutes) }`.
 *
 * What this holds is the wiring as it runs: `/api/mcp` lists `apps_search` and `apps_call` to a
 * signed-in person, an app outside the register is refused, and a person signed in with a session
 * cookie presents no bearer, so that app answers unavailable and the platform's MCP line is never
 * reached. And the exchange, end to end: the person's bearer from their MCP client, verified by the
 * install's real verifier against the issuer's keys (served by the `fetch` stub below, as are its
 * discovery, its token endpoint and the line), is exchanged for a token for the app the call names,
 * and the line is handed that token, never the person's bearer. The token endpoint applies the team
 * auth server's subject rule for the person exchange (`personFor`).
 */
import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MCP_LINE_RESOURCE_HEADER, MCP_LINE_URL, SHARED_ISSUER_CONFIG_KEY, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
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

const ISSUER = 'https://issuer.test';
/** This entry's MCP resource, as the router reaches it in this suite. */
const RESOURCE = 'https://fixture.test/api/mcp';

/** A provisioned install whose sign-in is the team's shared OIDC issuer, as the dashboard binds one. */
async function install(): Promise<{ t: TenantId; s: ScopeId }> {
  const i = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };
  expect((await platform('/internal/provision', { tenantId: i.t, scopeId: i.s, owner, entitlements })).status).toBe(201);
  const value = JSON.stringify({ mode: 'oidc', issuer: ISSUER, clientId: `client-${i.s}`, clientSecret: 'secret-1' });
  const entries = [{ key: 'substrat:auth', value }, { key: SHARED_ISSUER_CONFIG_KEY, value: 'true' }];
  expect((await platform('/internal/configure', { tenantId: i.t, scopeId: i.s, entries })).status).toBe(200);
  return i;
}

/** The issuer's signing key, its public half served as the JWKS. */
const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
const jwk = { ...((await crypto.subtle.exportKey('jwk', keys.publicKey)) as JsonWebKey), kid: 'k1', alg: 'ES256', use: 'sig' };

const b64url = (value: string | Uint8Array) =>
  btoa(typeof value === 'string' ? value : String.fromCharCode(...value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A token the issuer signed, with `claims` over a person's defaults. */
async function issued(claims: Record<string, unknown>): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64url(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: 'k1' }))}.${b64url(JSON.stringify({ iss: ISSUER, sub: 'sub-ann', iat: now, exp: now + 300, ...claims }))}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(input)));
  return `${input}.${b64url(sig)}`;
}

/** The person exchange's subject rule (`personFor`): one audience, this app's MCP resource; one client; no `act`. */
function personSubject(token: string): boolean {
  const claims = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
  const aud = Array.isArray(claims['aud']) ? claims['aud'] : [claims['aud']];
  const parties = [claims['azp'], claims['client_id']].filter((p) => typeof p === 'string');
  return aud.length === 1 && aud[0] === RESOURCE && claims['act'] === undefined && parties.length > 0 && new Set(parties).size === 1;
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
  /** What the token endpoint was asked, as form fields. */
  let exchanges: Array<Record<string, string>>;
  /** What the MCP line was handed. */
  let line: Array<{ resource: string | null; authorization: string | null; method: string }>;

  beforeEach(() => {
    outbound = [];
    exchanges = [];
    line = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : null;
      const url = String(request ? request.url : input);
      outbound.push(url);
      if (url === `${ISSUER}/.well-known/openid-configuration`) {
        return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` });
      }
      if (url === `${ISSUER}/jwks`) return Response.json({ keys: [jwk] });
      if (url === `${ISSUER}/token`) {
        const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? (request ? await request.clone().text() : ''))));
        exchanges.push(form);
        if (!personSubject(form['subject_token']!)) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        return Response.json({ access_token: 'person-token-for-crm', issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', expires_in: 300 });
      }
      if (url === MCP_LINE_URL) {
        const headers = new Headers(init?.headers ?? request?.headers);
        const body = JSON.parse(String(init?.body ?? (request ? await request.clone().text() : ''))) as { method: string };
        line.push({ resource: headers.get(MCP_LINE_RESOURCE_HEADER), authorization: headers.get('authorization'), method: body.method });
        return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'answered by crm' }] } });
      }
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

  it("exchanges the person's bearer from their MCP client for a token for that app, and hands the line that token alone", async () => {
    const i = await install();
    expect((await routed(i, '/api/me', 'sub-ann')).status).toBe(200); // claims the owner seat
    const bearer = await issued({ aud: RESOURCE, azp: 'claude-client', client_id: 'claude-client' });
    const res = await SELF.fetch('https://fixture.test/api/mcp', {
      method: 'POST',
      headers: {
        'x-substrat-tenant': i.t,
        'x-substrat-scope': i.s,
        'x-substrat-router': e.ROUTER_SECRET,
        // As every request off the internet carries it: the verifier reads this endpoint's resource from it.
        host: 'fixture.test',
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(rpc('tools/call', { name: 'apps_call', arguments: { app: 'crm', tool: 'crm_list', arguments: {} } })),
    });
    expect(res.status).toBe(200);
    const answer = ((await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
    expect(answer.isError).toBeUndefined();
    expect(answer.content[0]!.text).toMatch(/answered by crm/);
    // The exchange: the person's own bearer, for the register's resource, as this install's own client.
    expect(exchanges).toEqual([expect.objectContaining({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: bearer,
      resource: 'https://crm.test/api/mcp',
      client_id: `client-${i.s}`,
    })]);
    // The line: the register's resource and the exchanged token, never the person's bearer.
    expect(line).toEqual([{ resource: 'https://crm.test/api/mcp', authorization: 'Bearer person-token-for-crm', method: 'tools/call' }]);
  });

  it('answers nobody with a 401, and lists nothing', async () => {
    const i = await install();
    expect((await routed(i, '/api/mcp', undefined, rpc('tools/list'))).status).toBe(401);
  });
});
