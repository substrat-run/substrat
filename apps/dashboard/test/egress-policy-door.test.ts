import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

/**
 * D-91: the door to a team's own list of the outside hosts one app may call. Anyone on the team reads it,
 * whoever manages integrations changes it, and the plane is asked for the app the SCOPE runs. Driven through
 * the worker with the seams `send-test-door.test.ts` uses.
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

const staff = platformActorId.parse(ulid());
const [tenant, other] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
const [appScope, foreignApp] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
/** What the scope runs; the dashboard's own row still names `acme/shop`. */
const RUNS = 'acme/store';
const none = { vertical: RUNS, policy: null, unreadable: false, declared: ['api.example.com'], inEffect: 'none' };
let dir: string;
let host: SqliteScopeHost;
let written: unknown[];
let env: Record<string, unknown>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-egress-policy-'));
  host = new SqliteScopeHost({ dir });
  shared.host = host;
  for (const m of MODULES) host.registerModule(m);
  await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
  for (const [t, app, slug] of [[tenant, appScope, 'shop'], [other, foreignApp, 'rival']] as const) {
    const dashScope = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: t, scopeId: dashScope, owner, slug, name: slug });
    const people: [string, typeof owner][] = [['owner', owner]];
    for (const role of ['admin', 'member', 'viewer']) {
      const p = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: p, roleKey: role, node: { tenantId: t, scopeId: null } });
      people.push([role, p]);
    }
    if (t === tenant) for (const [sub, principal] of people) {
      await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: sub, principal, tenantId: t, scopeId: dashScope });
    }
    await (await host.getScope(node.principal, node.tenantId, node.scopeId)).invoke('dashboard/provision-app', { appScopeId: app, verticalSlug: 'acme/shop', name: 'Shop' });
  }
  const at = `/tenants/${tenant}/verticals/${encodeURIComponent(RUNS)}/egress-policy`;
  env = {
    SCOPE: {}, CONTROL_PLANE: {}, SESSION_SECRET: 'test-session-secret', CP_SERVICE_TOKEN: 'service-token',
    CONTROL_PLANE_SVC: { fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname.replace(/^\/api/, '');
      const method = init?.method ?? 'GET';
      if (path === '/tenant-tokens') return Response.json({ token: 'tenant-token' });
      if (path === `/tenants/${tenant}/scopes/${appScope}`) return Response.json({ id: appScope, tenantId: tenant, vertical: RUNS });
      if (path === at && method === 'GET') return Response.json(none);
      if (path === at && method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as { policy: unknown };
        written.push(body);
        return Response.json({ ...none, policy: body.policy });
      }
      return Response.json({ error: `unexpected ${method} ${path}` }, { status: 500 });
    } },
  };
});
beforeEach(() => { written = []; });
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

const ask = (sub: string, policy?: unknown, app_ = appScope) => app.request(`/api/teams/${tenant}/apps/${app_}/egress-policy`, {
  method: policy === undefined ? 'GET' : 'PUT',
  headers: { cookie: `sb_session=${sub}`, 'content-type': 'application/json' },
  ...(policy === undefined ? {} : { body: JSON.stringify({ policy }) }),
}, env);

it.each([['owner', true], ['admin', true], ['member', false], ['viewer', false]])('%s reads it, and may change it: %s', async (who, may) => {
  const read = await ask(who);
  expect(read.status, await read.clone().text()).toBe(200);
  expect(await read.json()).toEqual({ ...none, mayManage: may });
  const policy = { deny: ['api.example.com'] };
  const change = await ask(who, policy);
  expect(change.status).toBe(may ? 200 : 403);
  expect(written).toEqual(may ? [{ policy }] : []);
});

it('refuses a spelling that is no host before the plane is asked, naming the rule', async () => {
  const res = await ask('owner', { deny: ['https://api.example.com'] });
  expect(res.status).toBe(400);
  expect(JSON.stringify(await res.json())).toMatch(/host/);
  expect(written).toEqual([]);
});

it("reaches no other team's app", async () => {
  expect([(await ask('owner', undefined, foreignApp)).status, (await ask('owner', null, foreignApp)).status]).toEqual([404, 404]);
  expect(written).toEqual([]);
});
