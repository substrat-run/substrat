/**
 * An app takes a call another app makes to its MCP endpoint for a person (#4532, D-96):
 * `workerDoor({ mcpDelegations })`, the target half of the MCP chain.
 *
 * The endpoint is the real one (`mountOperations` with `door.scope` as its stub) and so is the
 * bearer verifier (`oidcAuthProvider`, ES256 keys made here): only `instanceAuthFor` is stood in for,
 * handing the verifier exactly the delegation option the door asked for. The peer transport, where
 * the door asks each declared app which client it is, is a stubbed `fetch`.
 */
import { Hono } from 'hono';
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { PEER_CALL_URL, PEER_CLIENT_OPERATION, mcpResourceOf, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { oidcAuthProvider } from '@substrat-run/vertical-auth/oidc';

const ISSUER = 'https://team-auth-mcp.test';
const ORIGIN = 'https://desk.example';
const RESOURCE = mcpResourceOf(ORIGIN);

let publicKey: CryptoKey;
let privateKey: CryptoKey;
const wired: Array<{ delegation?: { actors: readonly string[]; channels?: readonly ('mcp' | 'peer')[] } }> = [];

vi.mock('@substrat-run/vertical-auth', async () => {
  const provider = await vi.importActual<typeof import('@substrat-run/vertical-auth/oidc-rp-provider')>(
    '@substrat-run/vertical-auth/oidc-rp-provider',
  );
  return {
    AuthConfigError: class extends Error {},
    IdentityDO: class {},
    authorizationServersOf: () => [ISSUER],
    instanceAuthFor: async (opts: (typeof wired)[number]) => {
      wired.push(opts);
      return {
        identity: { mode: 'oidc', issuer: ISSUER, clientId: 'desk-client' },
        settings: {},
        // The real verifier, with the delegation option the door built and nothing else.
        provider: () =>
          oidcAuthProvider({
            issuer: ISSUER,
            clientId: 'desk-client',
            resourceOf: (origin) => mcpResourceOf(origin),
            keys: async () => publicKey,
            ...(opts.delegation ? { delegation: { actors: [...opts.delegation.actors], ...(opts.delegation.channels ? { channels: [...opts.delegation.channels] } : {}) } } : {}),
          }),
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
const { mountOperations } = await import('../src/operations-routes.js');
const { problemResponse } = await import('../src/errors.js');

const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
const ada = principalId.parse(ulid());

const operations = {
  'desk/list-tickets': { summary: 'Tickets', permission: 'tickets:read', http: { method: 'GET', path: '/tickets' } },
  'desk/close-ticket': { summary: 'Close a ticket', permission: 'tickets:write', http: { method: 'POST', path: '/tickets/close' } },
} as const;

/** The apps of the tenant the door may ask which client they are; any other is refused by the router. */
let clientIds: Record<string, string>;
let asked: string[];

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  privateKey = pair.privateKey;
  publicKey = pair.publicKey;
});

beforeEach(() => {
  wired.length = 0;
  asked = [];
  clientIds = { helpdesk: 'helpdesk-client', crm: 'crm-client' };
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== PEER_CALL_URL) throw new Error(`unexpected fetch: ${url}`);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (body['operation'] !== PEER_CLIENT_OPERATION) throw new Error(`unexpected peer call: ${String(body['operation'])}`);
    const app = String(body['vertical']);
    asked.push(app);
    // An app not in `substrat.calls` is refused by the router, before it is asked.
    return app in clientIds
      ? Response.json({ result: { clientId: clientIds[app] } })
      : Response.json({ error: `'${app}' is not in this app's calls` }, { status: 403 });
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

/** What the person exchange mints for this endpoint, `actor` acting, with `scope`. */
const delegated = (actor: string, scope: string, extra: Record<string, unknown> = {}) =>
  signed({ aud: RESOURCE, azp: actor, client_id: actor, scope, act: { iss: ISSUER, sub: actor }, ...extra });

type Deps = Parameters<typeof workerDoor<object>>[0];

/** A desk whose door takes `deps`, its directory binding `ada-sub` to `bound`. */
function desk(deps: Partial<Deps> = {}, bound: string | null = ada) {
  const directory = { boundPrincipal: vi.fn(async () => bound), resolvePrincipal: vi.fn(async () => ada) };
  const invoked: Array<{ operation: string; options: unknown }> = [];
  const host = {
    grantSelfShapesLocal: vi.fn(async () => []),
    getScope: vi.fn(async (principal: string, _t: string, _s: string, options?: unknown) => ({
      invoke: async (operation: string) => {
        invoked.push({ operation, options });
        return { ran: operation, as: principal };
      },
    })),
  };
  const door = workerDoor<object>({ directory: () => directory as never, nodeFor: () => node, hostFor: () => host as never, envSpec: [], ...deps });
  const app = new Hono();
  // As the generated entry answers a refusal.
  app.onError((err, c) => problemResponse(c, err));
  mountOperations(app, operations, (c) => door.scope(c as never));
  const call = async (tool: string, authorization: string) => {
    const res = await app.request(`${ORIGIN}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: new URL(ORIGIN).host, authorization },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: {} } }),
    });
    const body = res.status === 200 ? ((await res.json()) as { result?: { isError?: boolean; content: { text: string }[] } }) : null;
    return { status: res.status, error: body?.result?.isError ? body.result.content[0]!.text : null };
  };
  return { door, app, call, directory, host, invoked };
}

const HELPDESK_READS = { mcpDelegations: [{ actor: 'helpdesk', permissions: ['tickets:read'], channels: ['mcp'] }] };

describe('an app takes an MCP call another app makes for a person (#4532)', () => {
  it('from a declared app: as the person its directory binds, held to the keys declared for that app', async () => {
    const { call, directory, host, invoked } = desk(HELPDESK_READS);
    // The token carries more than this version declares; the declaration caps it.
    const t = `Bearer ${await delegated('helpdesk-client', 'tickets:read tickets:write')}`;
    expect(await call('desk_list-tickets', t)).toEqual({ status: 200, error: null });
    expect(await call('desk_close-ticket', t)).toMatchObject({ status: 200, error: expect.stringMatching(/outside the delegated scope/) });
    expect(invoked.map((i) => i.operation)).toEqual(['desk/list-tickets']);
    // The kernel holds the same ceiling: the stub is minted with the capped delegation.
    expect(host.getScope).toHaveBeenCalledWith(ada, node.tenantId, node.scopeId, expect.objectContaining({
      delegation: { actor: 'helpdesk-client', scope: ['tickets:read'] },
    }));
    expect(wired.at(-1)!.delegation).toEqual({ actors: ['helpdesk-client'], channels: ['mcp'] });
    // Read, never claimed: nobody is admitted, seated or given a shape.
    expect(directory.resolvePrincipal).not.toHaveBeenCalled();
    expect(host.grantSelfShapesLocal).not.toHaveBeenCalled();
    // Asked once, then kept for the isolate's minute.
    expect(asked).toEqual(['helpdesk']);
  });

  it('own keys declared: the token\'s keys, the person\'s own as the ceiling', async () => {
    const { call, host } = desk({ mcpDelegations: [{ actor: 'helpdesk', permissions: 'own', channels: ['mcp', 'peer'] }] });
    const t = `Bearer ${await signed({ aud: RESOURCE, azp: 'helpdesk-client', client_id: 'helpdesk-client', act: { iss: ISSUER, sub: 'helpdesk-client' }, substrat_delegation: { keys: 'own' } })}`;
    expect(await call('desk_close-ticket', t)).toEqual({ status: 200, error: null });
    expect(host.getScope).toHaveBeenCalledWith(ada, node.tenantId, node.scopeId, expect.objectContaining({
      delegation: { actor: 'helpdesk-client', scope: [], ownKeys: true },
    }));
  });

  it.each([
    ['an app no entry names', async () => delegated('crm-client', 'tickets:read'), HELPDESK_READS],
    ['an app not in substrat.calls (the router refuses asking it)', async () => delegated('helpdesk-client', 'tickets:read'),
      { mcpDelegations: [{ actor: 'stranger', permissions: ['tickets:read'], channels: ['mcp'] }] }],
    ['an app declared on the peer channel only', async () => delegated('helpdesk-client', 'tickets:read'),
      { mcpDelegations: [{ actor: 'helpdesk', permissions: ['tickets:read'], channels: ['peer'] }] }],
    ['a caller itself acting for another (a nested act)', async () =>
      delegated('helpdesk-client', 'tickets:read', { act: { iss: ISSUER, sub: 'helpdesk-client', act: { iss: ISSUER, sub: 'crm-client' } } }), HELPDESK_READS],
    ['a token for another endpoint', async () => delegated('helpdesk-client', 'tickets:read', { aud: mcpResourceOf('https://other.example') }), HELPDESK_READS],
  ] as const)('refuses %s with a 401, and nothing runs', async (_label, token, deps) => {
    const { call, invoked, directory } = desk(deps as Partial<Deps>);
    expect((await call('desk_list-tickets', `Bearer ${await token()}`)).status).toBe(401);
    expect(invoked).toEqual([]);
    expect(directory.boundPrincipal).not.toHaveBeenCalled();
  });

  it('refuses a login bound to nobody here with a 403, and admits nobody', async () => {
    const { call, invoked, directory, host } = desk(HELPDESK_READS, null);
    expect((await call('desk_list-tickets', `Bearer ${await delegated('helpdesk-client', 'tickets:read')}`)).status).toBe(403);
    expect(invoked).toEqual([]);
    expect(directory.resolvePrincipal).not.toHaveBeenCalled();
    expect(host.getScope).not.toHaveBeenCalled();
  });

  it('refuses the same token off the MCP endpoint: no channel, no delegated caller', async () => {
    const { app, invoked } = desk(HELPDESK_READS);
    const res = await app.request(`${ORIGIN}/api/tickets`, { headers: { authorization: `Bearer ${await delegated('helpdesk-client', 'tickets:read')}` } });
    expect(res.status).toBe(401);
    expect(invoked).toEqual([]);
  });

  it('takes none without mcpDelegations, whatever `delegations` names, and asks nobody', async () => {
    const t = `Bearer ${await delegated('helpdesk-client', 'tickets:read')}`;
    for (const deps of [{}, { delegations: [{ actor: 'helpdesk', permissions: ['tickets:read'], channels: ['mcp', 'peer'] }] }]) {
      const { call, invoked } = desk(deps as Partial<Deps>);
      expect((await call('desk_list-tickets', t)).status).toBe(401);
      expect(invoked).toEqual([]);
    }
    expect(asked).toEqual([]);
    expect(wired.every((w) => w.delegation === undefined)).toBe(true);
  });

  it('a person calling as themselves is answered as before', async () => {
    const { call, directory, invoked } = desk(HELPDESK_READS);
    expect(await call('desk_close-ticket', `Bearer ${await signed({ aud: RESOURCE })}`)).toEqual({ status: 200, error: null });
    expect(directory.resolvePrincipal).toHaveBeenCalled();
    expect(invoked[0]!.options).not.toHaveProperty('delegation');
    expect(asked).toEqual([]);
  });

  it('a dependent names no mcpDelegations', () => {
    expect(() => desk({ people: { master: 'todo', resolveOperation: 'todo/resolve-person', roles: () => [], delegations: [] }, ...HELPDESK_READS }))
      .toThrow(/names no `mcpDelegations`/);
  });
});
