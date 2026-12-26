/**
 * An app reaches the person's other apps through its MCP endpoint (#4532, D-96 step 6):
 * `door.mcpApps(routes)`, the master half of the MCP chain, handed to `mountOperations` as `mcp.apps`.
 *
 * The endpoint is the real one (`mountOperations` with `door.scope` as its stub) and so is the
 * bearer verifier (`oidcAuthProvider`, ES256 keys made here, `ownClient` set as the install's wiring
 * sets it): only `instanceAuthFor` is stood in for. The issuer's discovery and token endpoint and the
 * platform's MCP line are a stubbed `fetch`, which records what the exchange was asked and what the
 * line was handed. The token endpoint applies the team auth server's subject rule for the person
 * exchange (`personFor` in demos/auth-server/src/token-exchange.ts): the person's bearer at this app's
 * MCP resource, held by any one client, never delegated.
 */
import { Hono } from 'hono';
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { MCP_LINE_RESOURCE_HEADER, MCP_LINE_URL, mcpResourceOf, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { oidcAuthProvider } from '@substrat-run/vertical-auth/oidc';

const ISSUER = 'https://team-auth-master.test';
const ORIGIN = 'https://hub.example';
const RESOURCE = mcpResourceOf(ORIGIN);
const CRM = mcpResourceOf('https://crm.example');

let publicKey: CryptoKey;
let privateKey: CryptoKey;
/** The install's own client at its issuer, or none when it signs nobody in there. */
let identity: { mode: 'oidc'; issuer: string; clientId: string; clientSecret: string } | { mode: 'none' };

vi.mock('@substrat-run/vertical-auth', async () => {
  const provider = await vi.importActual<typeof import('@substrat-run/vertical-auth/oidc-rp-provider')>(
    '@substrat-run/vertical-auth/oidc-rp-provider',
  );
  return {
    AuthConfigError: class extends Error {},
    IdentityDO: class {},
    authorizationServersOf: () => [ISSUER],
    instanceAuthFor: async () => ({
      identity,
      settings: {},
      provider: () =>
        oidcAuthProvider({
          issuer: ISSUER,
          clientId: 'hub-client',
          resourceOf: (origin) => mcpResourceOf(origin),
          keys: async () => publicKey,
          ownClient: 'hub-client',
        }),
    }),
    mintOwnerClaimLink: vi.fn(),
    placesReporter: () => ({}),
    reportScopeMembers: vi.fn(),
    verifiedEmailOf: provider.verifiedEmailOf,
  };
});
vi.mock('@substrat-run/vertical-auth/owner-claim-routes', () => ({ mountOwnerClaim: vi.fn() }));

const { workerDoor } = await import('../src/worker-door.js');
const { mountOperations } = await import('../src/operations-routes.js');
const { problemResponse } = await import('../src/errors.js');

const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
const ada = principalId.parse(ulid());

const operations = {
  'hub/list-notes': { summary: 'Notes', permission: 'notes:read', http: { method: 'GET', path: '/notes' } },
} as const;

/** What the issuer's token endpoint was asked, as form fields, and how the client authenticated. */
let exchanges: Array<Record<string, string>>;
/** What the MCP line was handed: the resource header, the bearer, the JSON-RPC method. */
let line: Array<{ resource: string | null; authorization: string | null; method: string }>;
/** The issuer's answer to an exchange: a token, or an OAuth error. */
let exchangeAnswer: () => Response;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  privateKey = pair.privateKey;
  publicKey = pair.publicKey;
});

beforeEach(() => {
  identity = { mode: 'oidc', issuer: ISSUER, clientId: 'hub-client', clientSecret: 'hub-secret' };
  exchanges = [];
  line = [];
  exchangeAnswer = () =>
    Response.json({ access_token: 'person-token-for-crm', issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', expires_in: 300 });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: ISSUER, token_endpoint: `${ISSUER}/token`, authorization_endpoint: `${ISSUER}/authorize`, jwks_uri: `${ISSUER}/jwks` });
    }
    if (url === `${ISSUER}/token`) {
      const form = Object.fromEntries(new URLSearchParams(String(init?.body)));
      exchanges.push(form);
      if (!personSubject(form['subject_token']!)) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return exchangeAnswer();
    }
    if (url === MCP_LINE_URL) {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body)) as { method: string };
      line.push({ resource: headers.get(MCP_LINE_RESOURCE_HEADER), authorization: headers.get('authorization'), method: body.method });
      if (body.method === 'tools/list') {
        return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'crm_list-contacts', description: 'List contacts', inputSchema: { type: 'object' } }] } });
      }
      return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'answered by crm' }] } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const b64url = (value: unknown) =>
  btoa(typeof value === 'string' ? value : JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function signed(claims: Record<string, unknown>): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64url({ alg: 'ES256', typ: 'JWT' })}.${b64url({ iss: ISSUER, sub: 'ada-sub', iat: now, exp: now + 300, ...claims })}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(input)));
  return `${input}.${b64url(String.fromCharCode(...sig))}`;
}

/**
 * The person exchange's subject rule, as the team auth server applies it: one audience, this app's MCP
 * resource; one client, whichever; no `act`.
 */
function personSubject(token: string): boolean {
  const claims = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
  const aud = Array.isArray(claims['aud']) ? claims['aud'] : [claims['aud']];
  const parties = [claims['azp'], claims['client_id']].filter((p) => typeof p === 'string');
  return aud.length === 1 && aud[0] === RESOURCE && claims['act'] === undefined && parties.length > 0 && new Set(parties).size === 1;
}

/** The person's own bearer at this endpoint, held by the MCP client they use (not this install's client). */
const own = (extra: Record<string, unknown> = {}) => signed({ aud: RESOURCE, azp: 'claude-client', client_id: 'claude-client', ...extra });

/** A hub whose register is `routes`, its directory knowing `ada-sub` as Ada. */
function hub(routes = (): { app: string; resource: string }[] => [{ app: 'crm', resource: CRM }]) {
  const directory = { boundPrincipal: vi.fn(async () => ada), resolvePrincipal: vi.fn(async () => ada) };
  const host = {
    grantSelfShapesLocal: vi.fn(async () => []),
    getScope: vi.fn(async () => ({ invoke: async (operation: string) => ({ ran: operation }) })),
  };
  const door = workerDoor<object>({ directory: () => directory as never, nodeFor: () => node, hostFor: () => host as never, envSpec: [] });
  const app = new Hono();
  app.onError((err, c) => problemResponse(c, err));
  mountOperations(app, operations, (c) => door.scope(c as never), { mcp: { apps: door.mcpApps(routes) } });
  const rpc = async (authorization: string, method: string, params: Record<string, unknown> = {}) => {
    const res = await app.request(`${ORIGIN}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: new URL(ORIGIN).host, authorization },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return { status: res.status, body: res.status === 200 ? ((await res.json()) as { result: Record<string, unknown> }) : null };
  };
  const call = async (authorization: string, name: string, args: Record<string, unknown>) => {
    const { status, body } = await rpc(authorization, 'tools/call', { name, arguments: args });
    const result = body?.result as { isError?: boolean; content?: { text: string }[] } | undefined;
    return { status, text: result?.content?.[0]?.text ?? null, isError: result?.isError === true };
  };
  return { rpc, call };
}

const toolNames = (body: { result: Record<string, unknown> } | null) => ((body?.result['tools'] ?? []) as { name: string }[]).map((t) => t.name);

describe('an app reaches the person\'s other apps through its MCP endpoint (#4532)', () => {
  it('lists apps_search and apps_call, and calls the app over the line with a token made for it alone', async () => {
    const { rpc, call } = hub();
    const bearer = await own();
    expect(toolNames((await rpc(`Bearer ${bearer}`, 'tools/list')).body)).toEqual(expect.arrayContaining(['apps_search', 'apps_call']));
    expect(await call(`Bearer ${bearer}`, 'apps_call', { app: 'crm', tool: 'crm_list-contacts', arguments: {} }))
      .toMatchObject({ status: 200, isError: false, text: expect.stringMatching(/answered by crm/) });
    // The exchange: the person's own bearer, for the route's resource, as this install's own client.
    expect(exchanges).toEqual([expect.objectContaining({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: bearer,
      subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      resource: CRM,
      client_id: 'hub-client',
    })]);
    // The line: the route's resource and the exchanged token, never the person's bearer.
    expect(line).toEqual([{ resource: CRM, authorization: 'Bearer person-token-for-crm', method: 'tools/call' }]);
  });

  it('an app outside the register is refused, and nothing is exchanged', async () => {
    const { call } = hub();
    expect(await call(`Bearer ${await own()}`, 'apps_call', { app: 'billing', tool: 'x', arguments: {} }))
      .toMatchObject({ isError: true, text: expect.stringMatching(/No app "billing" here/) });
    expect(exchanges).toEqual([]);
    expect(line).toEqual([]);
  });

  it.each([
    ['the issuer refuses the exchange', () => { exchangeAnswer = () => Response.json({ error: 'invalid_target' }, { status: 400 }); }, /no token for this app \(invalid_target\)/, 1],
    ['the install signs nobody in at an issuer', () => { identity = { mode: 'none' }; }, /no token for this app/, 0],
  ] as const)('%s: that app is unavailable, the line is never reached', async (_label, arrange, reason, asked) => {
    arrange();
    const { call } = hub();
    expect(await call(`Bearer ${await own()}`, 'apps_call', { app: 'crm', tool: 'crm_list-contacts', arguments: {} }))
      .toMatchObject({ isError: true, text: expect.stringMatching(reason) });
    expect(exchanges).toHaveLength(asked);
    expect(line).toEqual([]);
  });

  it('a bearer for another audience than this MCP endpoint is refused there, and never exchanged', async () => {
    const { call } = hub();
    // This app's own client id as the audience: a token for the app's API, not for this MCP endpoint.
    const other = await signed({ aud: 'hub-client', azp: 'hub-client', client_id: 'hub-client' });
    expect((await call(`Bearer ${other}`, 'apps_call', { app: 'crm', tool: 'crm_list-contacts', arguments: {} })).status).toBe(401);
    expect(exchanges).toEqual([]);
    expect(line).toEqual([]);
  });

  it('a delegated caller is offered neither tool and is never exchanged again', async () => {
    const { rpc } = hub();
    const delegated = await signed({ aud: RESOURCE, azp: 'crm-client', client_id: 'crm-client', scope: 'notes:read', act: { iss: ISSUER, sub: 'crm-client' } });
    // This door takes no delegated caller at all (no `mcpDelegations`): it is nobody here.
    expect((await rpc(`Bearer ${delegated}`, 'tools/list')).status).toBe(401);
    expect(exchanges).toEqual([]);
  });
});
