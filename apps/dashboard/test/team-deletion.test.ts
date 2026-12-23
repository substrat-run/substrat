import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, orgId, platformActorId, principalId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * Deleting a team, from the dashboard's own route to a real control plane with a directory of its
 * own, as deployed. Marking only the dashboard's directory left the platform's tenant `active`.
 */
type Executor = Parameters<SqliteScopeHost['registerExecutor']>[2];
const shared = vi.hoisted(() => ({
  host: null as unknown,
  executors: new Map<string, unknown>(),
  sweeperHost: null as unknown as (env: unknown) => SqliteScopeHost,
}));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: (opts: { host: (env: unknown) => SqliteScopeHost }) => {
    shared.sweeperHost = opts.host;
    return class {};
  },
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor() {
      return new Proxy(shared.host as SqliteScopeHost, {
        get(t, key) {
          if (key === 'registerModule') return () => undefined;
          // One SQLite host stands in for every request's: an executor is mounted on it once, and runs
          // as the host built last registered it.
          if (key === 'registerExecutor') {
            return (...args: Parameters<SqliteScopeHost['registerExecutor']>) => {
              const mounted = shared.executors.has(args[0]);
              shared.executors.set(args[0], args[2]);
              if (mounted) return;
              t.registerExecutor(args[0], args[1], (...call) => (shared.executors.get(args[0]) as Executor)(...call), { ...args[3], baseDelayMs: 0 });
            };
          }
          const value = Reflect.get(t, key) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(t) : value;
        },
      });
    }
  },
}));
vi.mock('@substrat-run/oidc-rp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@substrat-run/oidc-rp')>()),
  mountOidcRoutes: () => undefined,
  verifySession: async (_env: unknown, token: string | undefined) => (token ? { id: token, email: `${token}@test.invalid`, emailVerified: true } : null),
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const staff = platformActorId.parse(ulid());
const service = platformActorId.parse('01JZ00000000000000000000SV');
let dirs: string[];
let host: SqliteScopeHost;
let plane: SqliteScopeHost;
let env: Record<string, unknown>;
/** Runs before the plane answers a request. */
let before: (method: string, path: string) => Promise<void>;
/** Whether the plane answers a request; a refused one never reaches it. */
let answers: (method: string, path: string) => boolean;
const roster = new Map<string, string>();

beforeEach(async () => {
  dirs = ['dash', 'plane'].map((n) => mkdtempSync(join(tmpdir(), `substrat-team-deletion-${n}-`)));
  host = new SqliteScopeHost({ dir: dirs[0]! });
  plane = new SqliteScopeHost({ dir: dirs[1]! });
  shared.host = host;
  shared.executors.clear();
  roster.clear();
  answers = () => true;
  before = async () => undefined;
  for (const module of MODULES) host.registerModule(module);
  for (const h of [host, plane]) await h.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
  const api = tenantPlane(plane, service);
  env = {
    SCOPE: {}, CONTROL_PLANE: {}, SESSION_SECRET: 'test-session-secret', CP_SERVICE_TOKEN: SERVICE_TOKEN,
    CONTROL_PLANE_SVC: {
      fetch: async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        const path = u.pathname.replace(/^\/api/, '');
        await before(init?.method ?? 'GET', path);
        if (!answers(init?.method ?? 'GET', path)) return new Response('unavailable', { status: 503 });
        return api.request(`${path}${u.search}`, init);
      },
    },
    SWEEPER: {
      idFromName: (n: string) => n,
      get: () => ({
        noteScope: async (t: string, s: string) => { roster.set(s, t); return { scopes: roster.size }; },
        forgetScope: async (s: string) => { roster.delete(s); return { scopes: roster.size }; },
      }),
    },
  };
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await host.close();
  await plane.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A team as sign-up leaves it: in the dashboard's directory, and mirrored into the platform's, with one live app. */
async function team(sub: string, name: string) {
  const tenant = tenantId.parse(ulid());
  const dash = scopeId.parse(ulid());
  const appScope = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  const slug = `t-${tenant.slice(-10).toLowerCase()}`;
  await provisionDashboard(host, { tenantId: tenant, scopeId: dash, owner, slug, name });
  const org = orgId.parse(ulid());
  await host.admin.createOrg(staff, { id: org, tenantId: tenant, slug: 'team', name });
  const scope = await host.getScope(owner, tenant, dash);
  await scope.invoke('dashboard/init-team', { orgId: org, ownerEmail: `${sub}@test.invalid` });
  await scope.invoke('dashboard/provision-app', { appScopeId: appScope, verticalSlug: 'acme/desk', name: 'Desk' });
  await plane.admin.createTenant(staff, { id: tenant, slug, name });
  await plane.provisionScope(staff, { tenantId: tenant, scopeId: appScope, vertical: 'acme/desk' });
  await plane.admin.activateScope(staff, tenant, appScope);
  const hostname = `${slug}.global.substrat.run`;
  await plane.admin.bindHostname(staff, { hostname, tenantId: tenant, scopeId: appScope, surface: 'app', region: null, canonical: true });
  for (const h of [host, plane]) await h.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: sub, principal: owner, tenantId: tenant, scopeId: dash });
  return { tenant, dash, appScope, owner, hostname, name };
}

const remove = (t: TenantId, confirm: string, sub: string) =>
  app.request(`/api/teams/${t}/delete`, {
    method: 'POST', headers: { cookie: `sb_session=${sub}`, 'content-type': 'application/json' }, body: JSON.stringify({ confirm }),
  }, env);

/** One pass of the sweeper over the team's scope. */
const sweep = (t: { tenant: TenantId; dash: ReturnType<typeof scopeId.parse> }) => shared.sweeperHost(env).drainDue(t.tenant, t.dash);

const statusOf = async (h: SqliteScopeHost, t: TenantId) => (await h.admin.getTenant(staff, t))?.status;

describe('deleting a team ends its tenant on the platform', () => {
  it('moves the platform tenant into deleting, with its app offline and its name and sign-in gone', async () => {
    const t = await team('owner', 'Team A');
    const other = await team('other', 'Team B');
    const res = await remove(t.tenant, 'Team A', 'owner');
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await statusOf(plane, t.tenant)).toBe('deleting');
    expect(await statusOf(host, t.tenant)).toBe('deleting');
    expect((await plane.admin.getScopeRecord(staff, t.tenant, t.appScope))?.status).toBe('archived');
    expect(await plane.admin.listHostnames(staff, { tenantId: t.tenant })).toEqual([]);
    expect(await plane.admin.listIdentityLinks(staff, t.tenant)).toEqual([]);
    expect(roster.size).toBe(0);
    expect(await statusOf(plane, other.tenant)).toBe('active');
    expect(await plane.admin.listIdentityLinks(staff, other.tenant)).toHaveLength(1);
  });

  /** A tenant the team provisioned: it signs in and is billed through the team. */
  async function managedBy(manager: TenantId, name: string) {
    const id = tenantId.parse(ulid());
    await plane.admin.createTenant(staff, { id, slug: name.toLowerCase().replace(' ', '-'), name, provisionedByTenant: manager });
    return id;
  }

  it('changes nothing while the team manages a tenant that is not deleted, and names it', async () => {
    const t = await team('owner', 'Team A');
    const shop = await managedBy(t.tenant, 'Corner Shop');
    const res = await remove(t.tenant, 'Team A', 'owner');
    expect(res.status).toBe(409);
    expect(((await res.json()) as { detail: string }).detail).toMatch(/Nothing was changed.*Corner Shop \(corner-shop\).*Delete each of them first.*Ask Substrat/);
    for (const h of [host, plane]) {
      expect(await statusOf(h, t.tenant)).toBe('active');
      expect(await h.admin.listIdentityLinks(staff, t.tenant)).toHaveLength(1);
    }
    expect((await plane.admin.getScopeRecord(staff, t.tenant, t.appScope))?.status).toBe('active');
    expect(await (await host.getScope(t.owner, t.tenant, t.dash)).invoke('dashboard/my-role', undefined)).toBe('owner');
    // Once it is deleted, the same request goes through.
    await plane.admin.setTenantStatus(staff, shop, 'deleting');
    expect((await remove(t.tenant, 'Team A', 'owner')).status).toBe(200);
    expect(await statusOf(plane, t.tenant)).toBe('deleting');
  });

  it('refuses a managed tenant added once the delete has begun, before an app goes offline', async () => {
    const t = await team('owner', 'Team A');
    const added: unknown[] = [];
    before = async (method, path) => {
      if (method === 'POST' && path.endsWith('/archive')) added.push(await managedBy(t.tenant, 'Late Shop').catch((e: Error) => e.message));
    };
    expect((await remove(t.tenant, 'Team A', 'owner')).status).toBe(200);
    expect(added).toEqual([expect.stringMatching(/cannot be created: the tenant that manages it, .* is deleting/)]);
  });

  it('leaves the team its owner while the control plane is down, and the repeat finishes a delete whose answer was lost', async () => {
    const t = await team('owner', 'Team A');
    answers = () => false;
    expect((await remove(t.tenant, 'Team A', 'owner')).status).toBe(503);
    expect(await statusOf(plane, t.tenant)).toBe('active');
    expect(await host.admin.listIdentityLinks(staff, t.tenant)).toHaveLength(1);
    // The control plane decided, and the dashboard never heard.
    await plane.admin.setTenantStatus(staff, t.tenant, 'deleting');
    const { deletingAt } = (await plane.admin.getTenant(staff, t.tenant))!;
    answers = () => true;
    expect((await remove(t.tenant, 'Team A', 'owner')).status).toBe(200);
    expect(await statusOf(host, t.tenant)).toBe('deleting');
    expect((await plane.admin.getScopeRecord(staff, t.tenant, t.appScope))?.status).toBe('archived');
    expect((await plane.admin.getTenant(staff, t.tenant))!.deletingAt).toBe(deletingAt);
  });

  it('keeps asking while the control plane is down after the delete began, past any attempt limit, and lands once it answers', async () => {
    const t = await team('owner', 'Team A');
    let decided = false;
    answers = (method, path) => {
      const up = !decided;
      if (method === 'POST' && path.endsWith('/delete')) decided = true;
      return up;
    };
    expect((await remove(t.tenant, 'Team A', 'owner')).status).toBe(200);
    // The members are out at once; the sweeper holds the rest.
    expect(await host.admin.listIdentityLinks(staff, t.tenant)).toEqual([]);
    expect([...roster]).toEqual([[t.dash, t.tenant]]);
    for (let i = 0; i < 8; i += 1) expect(await host.drainDue(t.tenant, t.dash)).toMatchObject({ retrying: 1, deadLettered: 0 });
    expect(await plane.admin.listIdentityLinks(staff, t.tenant)).toHaveLength(1);
    answers = () => true;
    expect(await host.drainDue(t.tenant, t.dash)).toMatchObject({ delivered: 1 });
    expect(await plane.admin.listIdentityLinks(staff, t.tenant)).toEqual([]);
    expect(await statusOf(host, t.tenant)).toBe('deleting');
    expect(roster.size).toBe(0);
  });

  it('takes every app offline when the sweeper passes in the middle of the delete', async () => {
    const t = await team('owner', 'Team A');
    const second = scopeId.parse(ulid());
    await (await host.getScope(t.owner, t.tenant, t.dash)).invoke('dashboard/provision-app', { appScopeId: second, verticalSlug: 'acme/desk', name: 'Desk 2' });
    await plane.provisionScope(staff, { tenantId: t.tenant, scopeId: second, vertical: 'acme/desk' });
    await plane.admin.activateScope(staff, t.tenant, second);
    await plane.admin.bindHostname(staff, { hostname: `two-${t.hostname}`, tenantId: t.tenant, scopeId: second, surface: 'app', region: null, canonical: true });
    const passes: unknown[] = [];
    before = async (method, path) => {
      if (method === 'POST' && path.endsWith('/archive') && passes.length === 0) passes.push(await sweep(t));
    };
    expect((await remove(t.tenant, 'Team A', 'owner')).status).toBe(200);
    expect(passes).toEqual([expect.objectContaining({ delivered: 0, retrying: 1 })]);
    for (const app of [t.appScope, second]) expect((await plane.admin.getScopeRecord(staff, t.tenant, app))?.status).toBe('archived');
    expect(await plane.admin.listHostnames(staff, { tenantId: t.tenant })).toEqual([]);
    // The delete's own drain still ends the tenant at once.
    expect(await statusOf(plane, t.tenant)).toBe('deleting');
    expect(await statusOf(host, t.tenant)).toBe('deleting');
  });

  it('leaves a delete whose request died to the sweeper, once the request cannot be running', async () => {
    const t = await team('owner', 'Team A');
    await (await host.getScope(t.owner, t.tenant, t.dash)).invoke('dashboard/delete-team', {});
    expect(await sweep(t)).toMatchObject({ delivered: 0, retrying: 1 });
    expect(await statusOf(plane, t.tenant)).toBe('active');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10 * 60_000 });
    expect(await sweep(t)).toMatchObject({ delivered: 1 });
    expect(await statusOf(plane, t.tenant)).toBe('deleting');
  });

  it('finishes a delete that stopped half way, without starting its window again', async () => {
    const t = await team('owner', 'Team A');
    answers = (method, path) => !(method === 'DELETE' && path.includes('/identities/'));
    expect((await remove(t.tenant, 'Team A', 'owner')).status).toBe(200);
    const first = (await plane.admin.getTenant(staff, t.tenant))!;
    expect(first.status).toBe('deleting');
    expect(await plane.admin.listIdentityLinks(staff, t.tenant)).toHaveLength(1);
    answers = () => true;
    await new Promise((r) => setTimeout(r, 5));
    expect(await host.drainDue(t.tenant, t.dash)).toMatchObject({ delivered: 1 });
    expect(await plane.admin.listIdentityLinks(staff, t.tenant)).toEqual([]);
    expect((await plane.admin.getTenant(staff, t.tenant))!.deletingAt).toBe(first.deletingAt);
  });

  it('changes nothing where the retries cannot be set up first', async () => {
    const t = await team('owner', 'Team A');
    delete env.SWEEPER;
    expect((await remove(t.tenant, 'Team A', 'owner')).status).toBe(503);
    expect(await statusOf(host, t.tenant)).toBe('active');
    expect(await statusOf(plane, t.tenant)).toBe('active');
    expect(await (await host.getScope(t.owner, t.tenant, t.dash)).invoke('dashboard/my-role', undefined)).toBe('owner');
  });
});
