import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

/**
 * The door choosing which of the team's Stripe accounts one app's checkouts go through (#3221). The
 * app's Integrations tab says which one it pays through, and a person who manages integrations moves
 * it, attributed to them. Driven through the worker with the seams `send-test-door.test.ts` uses.
 */
const shared = vi.hoisted(() => ({ host: null as unknown }));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor() {
      const target = shared.host as object;
      return new Proxy(target, {
        get(t, key) {
          if (key === 'registerModule' || key === 'registerExecutor') return () => undefined;
          const v = Reflect.get(t, key) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    }
  },
}));
vi.mock('@substrat-run/oidc-rp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@substrat-run/oidc-rp')>()),
  mountOidcRoutes: () => undefined,
  verifySession: async (_env: unknown, token: string | undefined) =>
    token ? { id: token, email: `${token}@example.com`, emailVerified: !token.includes('unverified') } : null,
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const VERTICAL = 'acme/shop';
const staff = platformActorId.parse(ulid());

/**
 * The door over a connection's share list (D-99). Only the person who connected it is offered an add; anyone
 * else who manages integrations sees the list and takes an app off it, named; a viewer is refused before the
 * plane is asked. Driven through the worker with the seams `choose-connection-door.test.ts` uses.
 */
describe("the door over a team connection's share list (D-99)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const apps = { home: scopeId.parse(ulid()), shared: scopeId.parse(ulid()), free: scopeId.parse(ulid()), other: scopeId.parse(ulid()) };
  const mine = ulid();
  const theirs = ulid();
  const ownOfApp = ulid();
  /** Connections of an app-defined connector (#4806): the team's, and one of the home app's own. */
  const signedIn = ulid();
  const signedInByApp = ulid();
  let principals: { owner: string; admin: string };
  let changes: string[];
  let listed: boolean;
  let env: Record<string, unknown>;

  const row = (id: string, createdBy: string, ownerScopeId: string | null = null) => ({
    id, tenantId: tenant, vertical: VERTICAL, provider: 'stripe', label: `Stripe ${id.slice(-4)}`, status: 'active',
    externalAccountRef: 'acct:test', scopes: [], expiresAt: null, lastOkAt: null, lastError: null,
    lastErrorAt: null, createdAt: '2026-11-01T09:00:00.000Z', ownerScopeId, createdBy,
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-connection-shares-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    changes = [];
    listed = true;

    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    const owner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'shop', name: 'Shop' });
    const admin = principalId.parse(ulid());
    const viewer = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: admin, roleKey: 'admin', node: { tenantId: tenant, scopeId: null } });
    await host.admin.assignRole(staff, { principalId: viewer, roleKey: 'viewer', node: { tenantId: tenant, scopeId: null } });
    for (const [sub, principal] of [['owner', owner], ['admin', admin], ['viewer', viewer]] as const) {
      await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    }
    principals = { owner, admin };
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    for (const [key, slug] of [['home', VERTICAL], ['shared', VERTICAL], ['free', VERTICAL], ['other', 'acme/other']] as const) {
      await dash.invoke('dashboard/provision-app', { appScopeId: apps[key], verticalSlug: slug, name: `App ${key}` });
      await dash.invoke('dashboard/mark-app-active', { appScopeId: apps[key] });
    }

    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: 'service-token',
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          const path = u.pathname.replace(/^\/api/, '');
          const method = init?.method ?? 'GET';
          if (path === '/tenant-tokens') return Response.json({ token: 'tenant-token' });
          if (path === '/verticals') return Response.json({ entries: [], nextCursor: null });
          if (path === `/tenants/${tenant}/connections` && method === 'GET') {
            return Response.json([row(mine, principals.owner), row(theirs, 'someone-else'), row(ownOfApp, principals.owner, apps.home),
              { ...row(signedIn, 'someone-else'), provider: 'acme.hub' }, { ...row(signedInByApp, 'someone-else', apps.home), provider: 'acme.hub' }]);
          }
          const again = path.match(/^\/tenants\/[^/]+\/connections\/([^/]+)\/reconnect$/);
          if (again && method === 'POST') {
            const asked = JSON.parse(String(init?.body)) as { requestedBy: string; returnPath: string };
            changes.push(`reconnect ${again[1]} by ${asked.requestedBy} back to ${asked.returnPath}`);
            return Response.json({ url: 'https://cp.example/connect-oauth/start?token=t', expiresAt: '2026-12-29T12:00:00.000Z', vertical: VERTICAL });
          }
          const address = path.match(/^\/tenants\/[^/]+\/connections\/([^/]+)\/webhook-address$/);
          if (address && method === 'GET') {
            changes.push(`address of ${address[1]}`);
            return Response.json({ address: `https://cp.example/connectors/webhooks/${address[1]}.mark` });
          }
          const list = path.match(/^\/tenants\/[^/]+\/connections\/([^/]+)\/shares(?:\/([^/]+))?$/);
          if (list) {
            const at = { scopeId: apps.shared, sharedBy: principals.owner, sharedAt: '2026-12-20T10:00:00.000Z' };
            if (method === 'PUT') changes.push(`share ${list[2]} by ${(JSON.parse(String(init?.body)) as { sharedBy: string }).sharedBy}`);
            if (method === 'DELETE') {
              changes.push(`unshare ${list[2]} by ${u.searchParams.get('unsharedBy')}`);
              listed = false;
            }
            return Response.json({ connectionId: list[1], scopes: listed ? [at] : [], unbound: true });
          }
          return Response.json({ error: `unexpected ${method} ${path}` }, { status: 500 });
        },
      },
    };
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = (sub: string, method: string, connection: string, scope?: string) =>
    app.request(`/api/teams/${tenant}/integrations/connections/${connection}/shares${scope ? `/${scope}` : ''}`, {
      method, headers: { cookie: `sb_session=${sub}` },
    }, env);

  it('offers the holder the active apps of the same vertical that are not on the list, and shares one, named', async () => {
    const read = await call('owner', 'GET', mine);
    expect(read.status, await read.clone().text()).toBe(200);
    expect(await read.json()).toEqual({
      shares: [{ scopeId: apps.shared, name: 'App shared', sharedAt: '2026-12-20T10:00:00.000Z' }],
      canShare: true,
      // Not the app already on the list, and not the app of another vertical; the home app is a candidate like any other.
      candidates: expect.arrayContaining([{ scopeId: apps.free, name: 'App free' }, { scopeId: apps.home, name: 'App home' }]),
    });
    expect(((await (await call('owner', 'GET', mine)).json()) as { candidates: unknown[] }).candidates).toHaveLength(2);
    const added = await call('owner', 'PUT', mine, apps.free);
    expect(added.status, await added.clone().text()).toBe(200);
    expect(changes).toEqual([`share ${apps.free} by ${principals.owner}`]);
  });

  it('offers a colleague who did not connect it no add, refuses theirs, and lets them take an app off, named', async () => {
    const read = await call('admin', 'GET', mine);
    expect(await read.json()).toMatchObject({ canShare: false, candidates: [], shares: [{ scopeId: apps.shared }] });
    expect((await call('admin', 'PUT', mine, apps.free)).status).toBe(403);
    expect(changes).toEqual([]);
    const removed = await call('admin', 'DELETE', mine, apps.shared);
    expect(removed.status, await removed.clone().text()).toBe(200);
    expect(await removed.json()).toMatchObject({ shares: [], canShare: false });
    expect(changes).toEqual([`unshare ${apps.shared} by ${principals.admin}`]);
  });

  it("refuses a viewer before the plane is asked, and a connection that is not the team's own", async () => {
    expect((await call('viewer', 'GET', mine)).status).toBe(403);
    expect((await call('owner', 'GET', ownOfApp)).status).toBe(404);
    expect((await call('owner', 'GET', ulid())).status).toBe(404);
    expect(changes).toEqual([]);
  });

  // #4806: the same gate and the same team's-own rule, for the door that starts an ended sign-in again.
  it("starts an ended sign-in again as the person who asked, and refuses a viewer, an app's own connection and a pasted one", async () => {
    const reconnect = (sub: string, connection: string, returnPath = '/acme/integrations') =>
      app.request(`/api/teams/${tenant}/integrations/connections/${connection}/reconnect`, { method: 'POST', headers: { cookie: `sb_session=${sub}`, 'content-type': 'application/json' }, body: JSON.stringify({ returnPath }) }, env);
    expect((await reconnect('viewer', signedIn)).status).toBe(403);
    expect((await reconnect('admin', signedInByApp)).status).toBe(404);
    expect((await reconnect('admin', mine)).status).toBe(404);
    expect((await reconnect('admin', signedIn, '//elsewhere.example')).status).toBe(400);
    expect(changes).toEqual([]);
    const started = await reconnect('admin', signedIn);
    expect(started.status, await started.clone().text()).toBe(200);
    expect(await started.json()).toEqual({ url: 'https://cp.example/connect-oauth/start?token=t' });
    expect(changes).toEqual([`reconnect ${signedIn} by ${principals.admin} back to /acme/integrations`]);
  });

  it("answers a team connection's webhook address to a person who manages integrations, and to a viewer or for an app's own connection asks nobody", async () => {
    const address = (sub: string, connection: string) =>
      app.request(`/api/teams/${tenant}/integrations/connections/${connection}/webhook-address`, { headers: { cookie: `sb_session=${sub}` } }, env);
    expect((await address('viewer', signedIn)).status).toBe(403);
    expect((await address('admin', signedInByApp)).status).toBe(404);
    expect(changes).toEqual([]);
    const read = await address('admin', signedIn);
    expect(read.status, await read.clone().text()).toBe(200);
    expect(read.headers.get('cache-control')).toBe('no-store');
    expect(await read.json()).toEqual({ address: `https://cp.example/connectors/webhooks/${signedIn}.mark` });
    expect(changes).toEqual([`address of ${signedIn}`]);
  });
});
