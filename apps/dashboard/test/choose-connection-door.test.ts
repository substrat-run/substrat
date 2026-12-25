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

describe("the door choosing an app's payment account (#3221)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const appScope = scopeId.parse(ulid());
  const first = ulid();
  const second = ulid();
  const ownOfApp = ulid();
  let ownerPrincipal: string;
  let chosen: unknown[];
  let removed: string[];
  let modes: unknown[];
  let planeCalls: string[];
  let env: Record<string, unknown>;

  const row = (id: string, account: string, ownerScopeId: string | null = null) => ({
    id, tenantId: tenant, vertical: VERTICAL, provider: 'stripe', label: `Stripe ${account}`, status: 'active',
    externalAccountRef: `${account}:test`, scopes: [], expiresAt: null, lastOkAt: null, lastError: null,
    lastErrorAt: null, createdAt: '2026-11-01T09:00:00.000Z', ownerScopeId,
  });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-choose-connection-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    chosen = [];
    removed = [];
    modes = [];
    planeCalls = [];

    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    const owner = principalId.parse(ulid());
    ownerPrincipal = owner;
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'shop', name: 'Shop' });
    const viewer = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: viewer, roleKey: 'viewer', node: { tenantId: tenant, scopeId: null } });
    for (const [sub, principal] of [['owner', owner], ['viewer', viewer]] as const) {
      await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    }
    await (await host.getScope(node.principal, node.tenantId, node.scopeId)).invoke('dashboard/provision-app', {
      appScopeId: appScope, verticalSlug: VERTICAL, name: 'Shop',
    });

    const choice = `/tenants/${tenant}/scopes/${appScope}/connections/stripe/choice`;
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: 'service-token',
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const path = new URL(String(url)).pathname.replace(/^\/api/, '');
          const method = init?.method ?? 'GET';
          planeCalls.push(`${method} ${path}`);
          if (path === '/tenant-tokens') return Response.json({ token: 'tenant-token' });
          if (path === '/verticals') {
            return Response.json({
              entries: [{ slug: VERTICAL, name: 'Shop', source: 'registry', ownerTenant: null, listed: true, requires: ['stripe'] }],
              nextCursor: null,
            });
          }
          if (path === `/tenants/${tenant}/connections` && method === 'GET') {
            return Response.json([row(first, 'acct_first'), row(second, 'acct_second'), row(ownOfApp, 'acct_own', appScope)]);
          }
          if (path === choice && method === 'GET') return Response.json({ provider: 'stripe', scopeId: appScope, chosen: first, bound: [first] });
          if (path === choice && method === 'PUT') {
            const body = JSON.parse(String(init?.body)) as { connectionId: string };
            chosen.push(body);
            return Response.json({ provider: 'stripe', scopeId: appScope, chosen: body.connectionId, bound: [body.connectionId] });
          }
          if (method === 'DELETE' && path === `/tenants/${tenant}/connections/${second}/bindings/${appScope}`) {
            removed.push(new URL(String(url)).searchParams.get('removedBy') ?? '');
            return Response.json({ connectionId: second, scopeId: appScope, unbound: true });
          }
          if (method === 'PUT' && path === `/tenants/${tenant}/connections/${second}/bindings/${appScope}/mode`) {
            const body = JSON.parse(String(init?.body)) as { mode: string };
            modes.push(body);
            return Response.json({ connectionId: second, scopeId: appScope, mode: body.mode, conditionalCreate: false, folder: 'archive/team', holderOnly: false, mayAllowUploads: true, setAt: '2026-12-25T12:00:00.000Z', changed: true });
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

  const choose = (sub: string, connection: string) =>
    app.request(`/api/teams/${tenant}/apps/${appScope}/integrations/stripe/connections/${connection}/chosen`, {
      method: 'PUT',
      headers: { cookie: `sb_session=${sub}`, 'content-type': 'application/json' },
      body: '{}',
    }, env);

  it("says which account the app pays through, and moves it to another for the person who chose", async () => {
    const tab = await app.request(`/api/teams/${tenant}/apps/${appScope}/integrations`, { headers: { cookie: 'sb_session=owner' } }, env);
    expect(tab.status).toBe(200);
    const stripe = ((await tab.json()) as { providers: { provider: string; takesPayments: boolean; paysThrough?: unknown }[] }).providers.find((p) => p.provider === 'stripe');
    expect(stripe).toMatchObject({ takesPayments: true, paysThrough: { chosen: first, bound: [first] } });

    const res = await choose('owner', second);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ chosen: second, bound: [second] });
    expect(chosen).toEqual([{ connectionId: second, chosenBy: expect.any(String) }]);
  });

  it("refuses a viewer before the plane is asked to choose, and an app's own or unknown connection", async () => {
    expect((await choose('viewer', second)).status).toBe(403);
    expect((await choose('owner', ownOfApp)).status).toBe(404);
    expect((await choose('owner', ulid())).status).toBe(404);
    expect(chosen).toEqual([]);
  });

  it("takes the app off one connection for a person who may disconnect it, named, and refuses a viewer before the plane is asked", async () => {
    const takeOff = (sub: string, connection: string) =>
      app.request(`/api/teams/${tenant}/apps/${appScope}/integrations/stripe/connections/${connection}/binding`, {
        method: 'DELETE', headers: { cookie: `sb_session=${sub}` },
      }, env);
    expect((await takeOff('viewer', second)).status).toBe(403);
    expect((await takeOff('owner', ulid())).status).toBe(404);
    expect(removed).toEqual([]);
    const res = await takeOff('owner', second);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ removed: second });
    expect(removed).toEqual([ownerPrincipal]);
  });

  // #4315: the door choosing read or read-write for the folder a connection binds. The plane is what
  // refuses a storage that takes no uploads (source-binding-mode.test.ts); here, the gate and the name.
  it('sets the bound folder’s mode for a person who manages integrations, named, and refuses a viewer before the plane is asked', async () => {
    const setMode = (sub: string, connection: string) =>
      app.request(`/api/teams/${tenant}/apps/${appScope}/integrations/stripe/connections/${connection}/upload-mode`, {
        method: 'PUT', headers: { cookie: `sb_session=${sub}`, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'read-write' }),
      }, env);
    expect((await setMode('viewer', second)).status).toBe(403);
    expect((await setMode('owner', ulid())).status).toBe(404);
    expect(modes).toEqual([]);
    const res = await setMode('owner', second);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ mode: 'read-write', conditionalCreate: false, folder: 'archive/team', holderOnly: false, mayAllowUploads: true, setAt: '2026-12-25T12:00:00.000Z', changed: true });
    expect(modes).toEqual([{ mode: 'read-write', changedBy: ownerPrincipal }]);
  });
});
