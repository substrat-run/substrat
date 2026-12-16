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
 * A store's settings page asks the caller's key before the plane is called (D-100).
 *
 * The plane serves the three routes to the team's credential, which cannot tell the people in
 * the team apart. So the dashboard asks `dashboard:store-settings` of the caller in its own scope,
 * through the check-only operation (D-74's door), before anything is sent: a read and a write need
 * the same key. These drive the WORKER, for the reason `deployments-role-gate.test.ts` gives: the
 * fact under test is that each route calls its gate. The plane's settings answers are canned, so
 * the suite also sees what the dashboard sends and how it relays a refusal.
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
const REVISION = 'a'.repeat(64);
const NEXT_REVISION = 'b'.repeat(64);
const DENIED = 'permission denied: dashboard:store-settings';

describe('the store settings routes ask the caller’s key (D-100)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const appScope = scopeId.parse(ulid());
  /** EVERY request that reached the plane. */
  let planeCalls: string[];
  /** What reached the plane's settings routes: method, path and body. */
  let settingsCalls: { method: string; path: string; body: unknown }[];
  /** What the canned plane answers a settings call with; the default is a healthy store. */
  let settingsAnswer: (call: { method: string; path: string; body: unknown }) => Response;
  let env: Record<string, unknown>;
  let owner: ReturnType<typeof principalId.parse>;

  const subs = { owner: 'sub-owner', admin: 'sub-admin', member: 'sub-member', viewer: 'sub-viewer', nobody: 'sub-nobody' } as const;

  const problem = (status: number, detail: string, extra: object = {}) =>
    new Response(JSON.stringify({ type: 'about:blank', title: 'refused', status, detail, ...extra }), {
      status,
      headers: { 'content-type': 'application/problem+json' },
    });

  const healthy = ({ method, path }: { method: string; path: string }): Response => {
    if (method === 'PUT') return Response.json({ revision: NEXT_REVISION, changed: true });
    if (/\/settings$/.test(path)) {
      return Response.json({ namespaces: [{ namespace: 'index', document: '{"on":true}', revision: REVISION, status: 'building: 40%' }] });
    }
    return Response.json({ document: '{"on":true}', revision: REVISION, status: 'building: 40%' });
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-store-settings-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    planeCalls = [];
    settingsCalls = [];
    settingsAnswer = healthy;

    owner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'roles', name: 'Roles' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    const link = (sub: string, principal: typeof owner) =>
      host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    await link(subs.owner, owner);
    for (const role of ['admin', 'member', 'viewer'] as const) {
      const p = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: p, roleKey: role, node: { tenantId: tenant, scopeId: null } });
      await link(subs[role], p);
    }
    await link(subs.nobody, principalId.parse(ulid()));

    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId: appScope, verticalSlug: 'acme/widgets', name: 'App' });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: appScope });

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
          const method = init?.method ?? 'GET';
          planeCalls.push(`${method} ${path}`);
          if (/\/stores\/[^/]+\/settings/.test(path)) {
            const call = { method, path, body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined };
            settingsCalls.push(call);
            return settingsAnswer(call);
          }
          return plane.request(path, init);
        },
      },
    };
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const asRole = (role: keyof typeof subs, method: string, path: string, body?: unknown) =>
    app.request(
      path,
      {
        method,
        headers: { cookie: `sb_session=${subs[role]}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );

  const base = () => `/api/teams/${tenant}/apps/${appScope}/stores/GRAPH/settings`;
  const WRITE = { document: '{"on":false}', ifRevision: REVISION };
  /** The three routes, each as a caller would send it. */
  const routes = () => [
    ['list', 'GET', base(), undefined],
    ['read', 'GET', `${base()}/index`, undefined],
    ['write', 'PUT', `${base()}/index`, WRITE],
  ] as const;

  describe('who may', () => {
    it('refuses a member and a viewer on every route, naming the key, and never calls the plane', async () => {
      for (const role of ['member', 'viewer'] as const) {
        for (const [name, method, path, body] of routes()) {
          const res = await asRole(role, method, path, body);
          expect(res.status, `${role}: ${name}`).toBe(403);
          expect(await res.text(), `${role}: ${name}`).toContain(DENIED);
        }
      }
      // A person with no role is turned away at the team's own door, before this key is asked.
      for (const [name, method, path, body] of routes()) {
        expect((await asRole('nobody', method, path, body)).status, name).toBe(403);
      }
      expect(planeCalls).toEqual([]);
      expect(settingsCalls).toEqual([]);
    });

    it('lets an owner and an admin through on every route, and sends what they asked for', async () => {
      for (const role of ['owner', 'admin'] as const) {
        settingsCalls = [];
        expect(await (await asRole(role, 'GET', base())).json(), role).toEqual({
          namespaces: [{ namespace: 'index', document: '{"on":true}', revision: REVISION, status: 'building: 40%' }],
        });
        expect(await (await asRole(role, 'GET', `${base()}/index`)).json(), role).toEqual({ document: '{"on":true}', revision: REVISION, status: 'building: 40%' });
        const written = await asRole(role, 'PUT', `${base()}/index`, WRITE);
        expect(written.status, role).toBe(200);
        expect(await written.json(), role).toEqual({ revision: NEXT_REVISION, changed: true });
        expect(settingsCalls.map((c) => [c.method, c.path.replace(/^.*\/stores\//, '')]), role).toEqual([
          ['GET', 'GRAPH/settings'],
          ['GET', 'GRAPH/settings/index'],
          ['PUT', 'GRAPH/settings/index'],
        ]);
        expect(settingsCalls[2]!.body, role).toEqual(WRITE);
      }
    });

    it('answers one team’s app only: another team’s app is not found, and the plane is not asked', async () => {
      const res = await asRole('owner', 'GET', `/api/teams/${tenant}/apps/${scopeId.parse(ulid())}/stores/GRAPH/settings`);
      expect(res.status).toBe(404);
      expect(settingsCalls).toEqual([]);
    });

    it('holds the key as owner and admin hold restore, and no one else', () => {
      for (const role of ['owner', 'admin']) expect(MEMBER_ROLES[role], role).toContain(DASHBOARD_PERM.storeSettings);
      for (const role of ['member', 'viewer']) expect(MEMBER_ROLES[role], role).not.toContain(DASHBOARD_PERM.storeSettings);
      const holders = (key: string) => Object.keys(MEMBER_ROLES).filter((role) => (MEMBER_ROLES[role] as string[]).includes(key)).sort();
      expect(holders(DASHBOARD_PERM.storeSettings)).toEqual(holders(DASHBOARD_PERM.restoreAppData));
    });
  });

  describe('a team that predates the key', () => {
    // The roles as the directory held them before the key: every role without it.
    const roleSetsBeforeTheKey = async () => {
      for (const [key, permissions] of Object.entries(MEMBER_ROLES)) {
        await host.admin.defineRole(staff, tenant, { key, permissions: permissions.filter((p) => p !== DASHBOARD_PERM.storeSettings), source: 'vertical' });
      }
    };
    const held = async (role: string) => (await host.admin.listRoles(staff, { tenantId: tenant })).find((r) => r.key === role)!.permissions;

    it('gets it through reconcileRoles, for owner and admin only', async () => {
      await roleSetsBeforeTheKey();
      expect(await held('owner')).not.toContain(DASHBOARD_PERM.storeSettings);

      await reconcileRoles(host, staff, tenant);

      for (const role of ['owner', 'admin']) expect(await held(role), role).toContain(DASHBOARD_PERM.storeSettings);
      for (const role of ['member', 'viewer']) expect(await held(role), role).not.toContain(DASHBOARD_PERM.storeSettings);
    });

    it('gets it on the resolve path too, so the owner’s first request after a release passes', async () => {
      await roleSetsBeforeTheKey();
      expect(await held('admin')).not.toContain(DASHBOARD_PERM.storeSettings);
      expect((await asRole('admin', 'GET', base())).status).toBe(200);
      expect(await held('admin')).toContain(DASHBOARD_PERM.storeSettings);
    });
  });

  describe('a staff session', () => {
    it('is refused at the door, read-only or not, since the write would read as the member’s own', async () => {
      for (const mode of ['read-only', 'write'] as const) {
        const session = await host.admin.beginImpersonation(staff, { principal: owner, tenantId: tenant, scopeId: dashScope, reason: 'a support session', mode });
        const stub = await host.getImpersonatedScope(session.id, tenant, dashScope);
        await expect(stub.invoke('dashboard/authorize-store-settings', {}), mode).rejects.toThrow(/must be performed by the person themselves/);
      }
    });
  });

  describe('a refusal of the store', () => {
    it('keeps the revision a conflict names, so the page can offer to reload', async () => {
      settingsAnswer = () => problem(409, 'another write of index came first; read it again', { storeCode: 'settings_conflict', revision: NEXT_REVISION });
      const res = await asRole('owner', 'PUT', `${base()}/index`, WRITE);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ status: 409, storeCode: 'settings_conflict', revision: NEXT_REVISION });
    });

    it('keeps the driver’s sentence exactly as it wrote it, with the code that says it is the document', async () => {
      const sentence = 'The cap must be a whole number of at least 1,000 — “cap” was 12.5.';
      settingsAnswer = () => problem(422, sentence, { storeCode: 'settings_refused' });
      const res = await asRole('owner', 'PUT', `${base()}/index`, WRITE);
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ detail: sentence, storeCode: 'settings_refused' });
    });

    it('keeps the code of a namespace the release does not take and of a fenced store', async () => {
      settingsAnswer = () => problem(404, 'no such namespace', { storeCode: 'settings_unknown' });
      expect(await (await asRole('owner', 'GET', `${base()}/index`)).json()).toMatchObject({ storeCode: 'settings_unknown' });
      settingsAnswer = () => problem(410, 'store is fenced', { storeCode: 'store_fenced' });
      const fenced = await asRole('owner', 'PUT', `${base()}/index`, WRITE);
      expect(fenced.status).toBe(410);
      expect(await fenced.json()).toMatchObject({ storeCode: 'store_fenced' });
    });

    it('answers a plane that failed as the worker answers any plane failure, not as a refusal of the store', async () => {
      settingsAnswer = () => problem(503, 'the plane has no route to its stores');
      const res = await asRole('owner', 'GET', base());
      expect(res.status).toBe(503);
      expect(await res.json()).not.toHaveProperty('storeCode');
    });
  });

  describe('the body', () => {
    it('refuses a write that names a field the route does not take, before the plane is asked', async () => {
      const res = await asRole('owner', 'PUT', `${base()}/index`, { ...WRITE, extra: 1 });
      expect(res.status).toBe(400);
      expect(settingsCalls).toEqual([]);
    });

    it('refuses a binding or a namespace that is not a name, before the plane is asked', async () => {
      for (const path of ['/stores/graph/settings', '/stores/1GRAPH/settings', '/stores/GRAPH/settings/Index', '/stores/GRAPH/settings/a_b']) {
        expect((await asRole('owner', 'GET', `/api/teams/${tenant}/apps/${appScope}${path}`)).status, path).toBe(400);
      }
      expect(settingsCalls).toEqual([]);
    });

    it('refuses an ifRevision that is no digest, before the plane is asked', async () => {
      const res = await asRole('owner', 'PUT', `${base()}/index`, { document: '{}', ifRevision: 'not-a-digest' });
      expect(res.status).toBe(400);
      expect(settingsCalls).toEqual([]);
    });

    it('sends a first write and a removal as the writer named them', async () => {
      await asRole('owner', 'PUT', `${base()}/index`, { document: '{"on":true}', ifRevision: null });
      await asRole('owner', 'PUT', `${base()}/index`, { document: null, ifRevision: REVISION });
      expect(settingsCalls.map((c) => c.body)).toEqual([
        { document: '{"on":true}', ifRevision: null },
        { document: null, ifRevision: REVISION },
      ]);
    });
  });
});
