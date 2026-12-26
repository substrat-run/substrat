/**
 * 25d, alternative A (scope-facets.md §9): an app's routes behind the dispatcher, answered by the
 * platform's door through the door handle's calls. In node, with the hop an in-process call: what is
 * under test is what each side sends and trusts. That the handle crosses a real loader, and that the
 * host refuses another tenant's scope there, is the workerd proof's.
 */
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, substratError, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { PLATFORM_REQUEST_HEADER } from '@substrat-run/contracts/wire-headers';
import { ulid, type ScopeStubOptions } from '@substrat-run/kernel';
import type { AuthSubject } from '@substrat-run/vertical-auth/provider';

let subject: AuthSubject | null = null;

vi.mock('@substrat-run/vertical-auth', async () => {
  const provider = await vi.importActual<typeof import('@substrat-run/vertical-auth/oidc-rp-provider')>(
    '@substrat-run/vertical-auth/oidc-rp-provider',
  );
  return {
    AuthConfigError: class extends Error {},
    IdentityDO: class {},
    instanceAuthFor: async () => ({
      identity: null,
      settings: { SHOP_NAME: 'delivered' },
      provider: () => ({ resolve: async () => subject, handle: async () => new Response('login') }),
    }),
    mintOwnerClaimLink: vi.fn(),
    placesReporter: () => ({}),
    reportScopeMembers: vi.fn(),
    verifiedEmailOf: provider.verifiedEmailOf,
  };
});

const { workerDoor } = await import('../src/worker-door.js');
const { pinnedNodeFor, routesFacetDispatch, RoutesDoorCalls, ROUTES_FACET_DOOR_BINDING } = await import('../src/routes-door.js');
const { routesFacetApp } = await import('../src/routes-facet.js');

const ROUTER_SECRET = 'router-secret';
const ann = principalId.parse(ulid());
const tenant = tenantId.parse(ulid());
const scope = scopeId.parse(ulid());

/** The entry's own `nodeFor`: the router's assertion, or a refusal. */
function entryNodeFor(req: Request): { tenantId: TenantId; scopeId: ScopeId } {
  if (req.headers.get('x-substrat-router') !== ROUTER_SECRET) throw new HTTPException(503, { message: 'no router assertion' });
  return { tenantId: tenantId.parse(req.headers.get('x-substrat-tenant')), scopeId: scopeId.parse(req.headers.get('x-substrat-scope')) };
}

let opened: { principal: string; tenantId: string; scopeId: string }[];
let invoked: { operation: string; input: unknown; options: unknown }[];
let refuseWith: Error | null;
let bound: string | null;

const door = workerDoor<object>({
  directory: () =>
    ({
      resolvePrincipal: async () => bound,
      openInviteFor: async () => null,
      claimOwnerByAddress: async () => null,
      setPendingOwner: vi.fn(),
      getOwnerOfRecord: async () => ann,
    }) as never,
  nodeFor: pinnedNodeFor(entryNodeFor),
  hostFor: () =>
    ({
      getScope: async (principal: string, t: TenantId, s: ScopeId, options: ScopeStubOptions) => {
        opened.push({ principal, tenantId: t, scopeId: s });
        return {
          tenantId: t,
          scopeId: s,
          invoke: async (operation: string, input: unknown, invokeOptions: { onEntityVersion?: (v: string) => void }) => {
            invoked.push({ operation, input, options: { ...invokeOptions } });
            if (refuseWith) throw refuseWith;
            options.onPlatformRequests?.(1, s);
            invokeOptions.onEntityVersion?.('v7');
            return { done: operation, input };
          },
        };
      },
      grantSelfShapesLocal: async () => [],
    }) as never,
  envSpec: [],
});

const routes = routesFacetApp((app, { door: routesDoor, stub, nodeFor }) => {
  app.get('/api/r/whoami', async (c) =>
    c.json({ caller: await routesDoor.caller(c), node: nodeFor(c.req.raw), headers: [...c.req.raw.headers.keys()].sort() }),
  );
  app.post('/api/r/do', async (c) => {
    let version: string | null | undefined;
    const out = await (await stub(c)).invoke('todo/add', await c.req.json(), { onEntityVersion: (v) => (version = v) });
    c.header('x-substrat-invocation-record', 'forged');
    return c.json({ out, version });
  });
  app.get('/api/r/settings', async (c) => c.json(await routesDoor.settings(c.env, nodeFor(c.req.raw))));
  app.get('/internal/r/whoami', (c) => c.json({ reached: 'the app' }));
  app.get('/api/me', (c) => c.json({ reached: 'the app' }));
  app.get('/api/auth/callback', (c) => c.json({ reached: 'the app' }));
});

const platform = new Hono<{ Bindings: object }>();
platform.use(
  '*',
  routesFacetDispatch<object>({
    nodeFor: entryNodeFor,
    facet: (c, node) => ({
      fetch: async (req) => routes.fetch(req, { [ROUTES_FACET_DOOR_BINDING]: new RoutesDoorCalls(door, c.env, node.tenantId) }),
    }),
  }),
);
platform.post('/api/platform/echo', async (c) => c.json({ echoed: await c.req.text() }));

const routed = async (path: string, init: RequestInit = {}): Promise<Response> =>
  platform.request(path, {
    ...init,
    headers: {
      'x-substrat-router': ROUTER_SECRET,
      'x-substrat-tenant': tenant,
      'x-substrat-scope': scope,
      'x-substrat-geo-country': 'SE',
      'x-substrat-request-id': 'req-1',
      cookie: 'session=abc',
      'content-type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    },
  });

beforeEach(() => {
  subject = { sub: 'ann', email: 'ann@example.com', name: 'Ann', emailVerified: true };
  bound = ann;
  opened = [];
  invoked = [];
  refuseWith = null;
});

describe('an app\'s routes in a routes facet (25d A)', () => {
  it('reach the door with the routed node and the request\'s own headers, never the router\'s', async () => {
    const res = await routed('/api/r/whoami');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { caller: { principal: string; node: unknown }; node: unknown; headers: string[] };
    expect(body.node).toEqual({ tenantId: tenant, scopeId: scope });
    expect(body.caller).toMatchObject({ principal: ann, node: { tenantId: tenant, scopeId: scope }, subject: { sub: 'ann' } });
    expect(body.headers).toEqual(expect.arrayContaining(['cookie', 'x-substrat-geo-country', 'x-substrat-request-id', 'x-substrat-routes-node']));
    expect(body.headers.filter((h) => ['x-substrat-router', 'x-substrat-tenant', 'x-substrat-scope'].includes(h))).toEqual([]);
  });

  it('invoke through the platform\'s door as the caller, and come back with what the stub\'s observers saw', async () => {
    const res = await routed('/api/r/do', { method: 'POST', body: JSON.stringify({ title: 'milk' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ out: { done: 'todo/add', input: { title: 'milk' } }, version: 'v7' });
    expect(opened.at(-1)).toEqual({ principal: ann, tenantId: tenant, scopeId: scope });
    expect(invoked).toEqual([{ operation: 'todo/add', input: { title: 'milk' }, options: expect.objectContaining({}) }]);
    // The drain kick the entry's own `stub(c)` flags comes through; another platform header does not.
    expect(res.headers.get(PLATFORM_REQUEST_HEADER)).toBe(scope);
    expect(res.headers.get('x-substrat-invocation-record')).toBeNull();
  });

  it('read the declared settings of the routed scope through the door', async () => {
    const res = await routed('/api/r/settings');
    expect(await res.json()).toEqual({ SHOP_NAME: 'delivered' });
  });

  it.each([
    ['nobody signed in', () => (subject = null), 401, 'unauthorized'],
    ['a refusal of the operation', () => (refuseWith = substratError('forbidden', 'not yours')), 403, 'forbidden'],
  ])('answer %s as the platform\'s door raised it', async (_label, arrange, status, code) => {
    arrange();
    const res = await routed('/api/r/do', { method: 'POST', body: '{}' });
    expect(res.status).toBe(status);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    if (code === 'forbidden') expect(await res.json()).toMatchObject({ code, detail: 'not yours' });
  });

  it('hand a request no route of the app\'s matched on to the platform, its body unread', async () => {
    const res = await routed('/api/platform/echo', { method: 'POST', body: 'hello' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ echoed: 'hello' });
  });

  it('send the body once, uncopied, to a route that reads it', async () => {
    // A copy kept for the platform would hold every byte the route reads until it answered (#4740 review).
    const clone = vi.spyOn(Request.prototype, 'clone');
    try {
      const res = await routed('/api/r/do', { method: 'POST', body: JSON.stringify({ title: 'x'.repeat(64 * 1024) }) });
      expect(res.status).toBe(200);
      expect(clone).not.toHaveBeenCalled();
    } finally {
      clone.mockRestore();
    }
  });

  it('never hand the control plane\'s calls to the app\'s routes', async () => {
    const res = await routed('/internal/r/whoami');
    // The platform's own routes answer it: here, none, so the platform's 404 and not the route's 200.
    expect(res.status).toBe(404);
    expect(res.headers.get('x-substrat-routes-unmatched')).toBeNull();
  });

  it.each([
    '/%69nternal/r/whoami',
    '/inter%6Eal/r/whoami',
    '/inter%6eal/r/whoami',
    '//internal/r/whoami',
    '/INTERNAL/r/whoami',
    '/api/m%65',
    '/api/M%45',
    '//api/me',
    '/api/%61uth/callback',
    '/api/%41uth/callback',
    '/api//auth/callback',
    '/api/m%E0%A4%A',
  ])('judge %s in one normal form, and never hand it to the app\'s routes when the platform owns it', async (path) => {
    const res = await routed(path);
    expect(res.status).toBe(404);
    expect(res.headers.get('x-substrat-routes-unmatched')).toBeNull();
  });

  it('pin the tenant on the handle: the routes name a scope, and nothing they send names a tenant', async () => {
    const other = tenantId.parse(ulid());
    const otherScope = scopeId.parse(ulid());
    const calls = new RoutesDoorCalls(door, {}, tenant);
    const forged = {
      url: 'https://app.test/api/r/do',
      method: 'POST',
      headers: [
        ['x-substrat-router', ROUTER_SECRET],
        ['x-substrat-tenant', other],
        ['x-substrat-scope', otherScope],
      ] as [string, string][],
      scopeId: otherScope,
    };
    expect(await calls.invoke(forged, 'todo/add', {}, {})).toMatchObject({ ok: true });
    // The scope is the one the routes named, for the host to refuse if it is not this tenant's.
    expect(opened.at(-1)).toEqual({ principal: ann, tenantId: tenant, scopeId: otherScope });
    expect(await calls.invoke({ ...forged, scopeId: 'not-a-scope' } as never, 'todo/add', {}, {})).toMatchObject({
      ok: false,
      failure: { code: 'validation_failed' },
    });
  });

  it('refuse a request that did not come through the dispatcher', async () => {
    const res = await routes.request('/api/r/whoami', {}, { [ROUTES_FACET_DOOR_BINDING]: new RoutesDoorCalls(door, {}, tenant) });
    expect(res.status).toBe(503);
  });
});
