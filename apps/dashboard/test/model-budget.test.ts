import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { DASHBOARD_PERM, MEMBER_ROLES } from '../src/module.js';
import { reconcileRoles } from '../src/provision.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * An app's daily model budget asks the caller's key before the plane is called (D-101).
 *
 * The plane serves the budget to the team's credential, which cannot tell the people in the team
 * apart. So the dashboard asks `dashboard:model-budget` of the caller in its own scope, through the
 * check-only operation (D-74's door), before anything is sent: a read and a raise need the same key.
 * These drive the WORKER against a real plane over the same host, so a raise that passes is the
 * plane's own row, under the member's name.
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
          const value = Reflect.get(t, key) as unknown;
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(t) : value;
        },
      });
    }
  },
}));
vi.mock('@substrat-run/oidc-rp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@substrat-run/oidc-rp')>()),
  mountOidcRoutes: () => undefined,
  verifySession: async (_env: unknown, token: string | undefined) => (token ? { id: token } : null),
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const PROVIDER = PLATFORM_IDENTITY_PROVIDER;
const staff = platformActorId.parse(ulid());
const DENIED = 'permission denied: dashboard:model-budget';
const SLUG = 'acme/widgets';
const NOW = new Date('2026-12-12T12:00:00.000Z');
const inDays = (days: number) => new Date(NOW.getTime() + days * 86_400_000).toISOString();

describe('the model budget routes ask the caller’s key (D-101)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const appScope = scopeId.parse(ulid());
  /** What reached the plane's model-budget route: method and path. */
  let budgetCalls: string[];
  let env: Record<string, unknown>;
  const people: Record<string, ReturnType<typeof principalId.parse>> = {};

  const subs = { owner: 'sub-owner', admin: 'sub-admin', member: 'sub-member', viewer: 'sub-viewer', nobody: 'sub-nobody' } as const;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    dir = mkdtempSync(join(tmpdir(), 'substrat-model-budget-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    budgetCalls = [];

    people.owner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner: people.owner, slug: 'roles', name: 'Roles' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    const link = (sub: string, principal: ReturnType<typeof principalId.parse>) =>
      host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    await link(subs.owner, people.owner);
    for (const role of ['admin', 'member', 'viewer'] as const) {
      people[role] = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: people[role], roleKey: role, node: { tenantId: tenant, scopeId: null } });
      await link(subs[role], people[role]);
    }
    await link(subs.nobody, principalId.parse(ulid()));

    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await host.admin.registerVertical(staff, { slug: SLUG, name: 'Widgets', source: 'cli' });
    await dash.invoke('dashboard/provision-app', { appScopeId: appScope, verticalSlug: SLUG, name: 'App' });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: appScope, vertical: SLUG });

    const plane = tenantPlane(host, staff);
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: SERVICE_TOKEN,
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          const path = u.pathname.replace(/^\/api/, '') + u.search;
          if (/\/model-budget$/.test(path)) budgetCalls.push(`${init?.method ?? 'GET'} ${path}`);
          return plane.request(path, init);
        },
      },
    };
  });

  afterEach(async () => {
    vi.useRealTimers();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const asRole = (role: keyof typeof subs, method: string, body?: unknown, app_ = appScope) =>
    app.request(
      `/api/teams/${tenant}/apps/${app_}/model-budget`,
      {
        method,
        headers: { cookie: `sb_session=${subs[role]}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );
  const RAISE = { bytesPerDay: 9_000_000_000, until: inDays(3) };
  const DEFAULT = 4_000_000_000;
  const none = { bytesPerDay: null, standing: null, raise: null, default: DEFAULT };

  it('refuses a member and a viewer, naming the key, and never calls the plane', async () => {
    for (const role of ['member', 'viewer'] as const) {
      for (const [method, body] of [['GET', undefined], ['PUT', RAISE]] as const) {
        const res = await asRole(role, method, body);
        expect(res.status, `${role} ${method}`).toBe(403);
        expect(await res.text(), `${role} ${method}`).toContain(DENIED);
      }
    }
    // A person with no role is turned away at the team's own door, before this key is asked.
    expect((await asRole('nobody', 'PUT', RAISE)).status).toBe(403);
    expect(budgetCalls).toEqual([]);
  });

  it('lets an owner and an admin read and raise the app’s budget, written under their own name', async () => {
    const path = `/tenants/${tenant}/apps/${encodeURIComponent(SLUG)}/model-budget`;
    expect(await (await asRole('owner', 'GET')).json()).toEqual(none);
    for (const role of ['owner', 'admin'] as const) {
      const raise = { ...RAISE, bytesPerDay: RAISE.bytesPerDay + (role === 'admin' ? 1 : 0) };
      const res = await asRole(role, 'PUT', raise);
      expect(res.status, role).toBe(200);
      expect(await res.json(), role).toEqual({ bytesPerDay: raise.bytesPerDay, standing: null, raise, default: DEFAULT });
    }
    expect(budgetCalls).toEqual([`GET ${path}`, `PUT ${path}`, `PUT ${path}`]);
    const rows = (await host.admin.auditLog(staff, { tenantId: tenant, action: 'setModelBudget' })).sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(rows.map((r) => [r.vertical, r.onBehalfOf?.principal])).toEqual([[SLUG, people.owner], [SLUG, people.admin]]);
    // An admin ends the raise now: the default holds again, and the end is a row under their name.
    expect(await (await asRole('admin', 'PUT', { bytesPerDay: null })).json()).toEqual(none);
    const ended = (await host.admin.auditLog(staff, { tenantId: tenant, action: 'setModelBudget' })).sort((a, b) => (a.id < b.id ? -1 : 1)).at(-1);
    expect([ended?.after, ended?.onBehalfOf?.principal]).toEqual([{ bytesPerDay: null, standing: null, raise: null }, people.admin]);
  });

  it('answers the plane’s sentence for a raise ending past seven days, and refuses a standing figure before the plane', async () => {
    const late = await asRole('owner', 'PUT', { ...RAISE, until: inDays(8) });
    expect(late.status).toBe(422);
    expect(((await late.json()) as { detail: string }).detail).toBe(`a raise ends at most 7 days ahead, by ${inDays(7)}; ${inDays(8)} is later`);
    // The standing figure is staff's to set or clear: the dashboard's route takes no `until: null`, and a
    // raise names its end.
    for (const body of [{ ...RAISE, until: null }, { bytesPerDay: null, until: null }, { bytesPerDay: RAISE.bytesPerDay }, { bytesPerDay: null, until: inDays(1) }]) {
      expect((await asRole('owner', 'PUT', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(budgetCalls).toHaveLength(1);
    expect(await (await asRole('owner', 'GET')).json()).toEqual(none);
  });

  it('answers one team’s app only: another team’s app is not found, and the plane is not asked', async () => {
    expect((await asRole('owner', 'GET', undefined, scopeId.parse(ulid()))).status).toBe(404);
    expect(budgetCalls).toEqual([]);
  });

  it('holds the key as owner and admin, and no one else', () => {
    for (const role of ['owner', 'admin']) expect(MEMBER_ROLES[role], role).toContain(DASHBOARD_PERM.modelBudget);
    for (const role of ['member', 'viewer']) expect(MEMBER_ROLES[role], role).not.toContain(DASHBOARD_PERM.modelBudget);
  });

  it('gives a team that predates the key it through reconcileRoles, for owner and admin only', async () => {
    for (const [key, permissions] of Object.entries(MEMBER_ROLES)) {
      await host.admin.defineRole(staff, tenant, { key, permissions: permissions.filter((p) => p !== DASHBOARD_PERM.modelBudget), source: 'vertical' });
    }
    const held = async (role: string) => (await host.admin.listRoles(staff, { tenantId: tenant })).find((r) => r.key === role)!.permissions;
    expect(await held('owner')).not.toContain(DASHBOARD_PERM.modelBudget);
    await reconcileRoles(host, staff, tenant);
    for (const role of ['owner', 'admin']) expect(await held(role), role).toContain(DASHBOARD_PERM.modelBudget);
    for (const role of ['member', 'viewer']) expect(await held(role), role).not.toContain(DASHBOARD_PERM.modelBudget);
  });

  it('refuses a staff session at the door, read-only or not, since the raise would read as the member’s own', async () => {
    for (const mode of ['read-only', 'write'] as const) {
      const session = await host.admin.beginImpersonation(staff, { principal: people.owner!, tenantId: tenant, scopeId: dashScope, reason: 'a support session', mode });
      const stub = await host.getImpersonatedScope(session.id, tenant, dashScope);
      await expect(stub.invoke('dashboard/authorize-model-budget', {}), mode).rejects.toThrow(/must be performed by the person themselves/);
    }
  });
});
