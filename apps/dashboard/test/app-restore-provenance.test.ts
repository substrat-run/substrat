import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, problemDetail, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, ROLES, provisionDashboard } from '../src/index.js';
import { UNNAMED_NOT_PUT_BACK, UNNAMED_VIEWS_NOT_PUT_BACK } from '../src/provision.js';
import { walkAll } from '../src/walk-all.js';

/**
 * `POST /api/teams/:teamId/apps/:scopeId/restore` (#1869): the uploaded file's `sourceScopeId` reaches the
 * control plane as a SEPARATE `sourceScopeId` hint for the grant re-point, and the body's
 * `tenantId`/`scopeId` (which pick the keys that open sealed payloads) are unchanged by it.
 * And the route is a team owner's or admin's (#2573): a member, who manages the team's apps
 * otherwise, is refused before the plane is asked for anything, the safety copy included.
 * Rewind uses the same check-only operation pattern, with the app-management permission.
 *
 * Driven through the WORKER, with the plane behind the service binding a recorder, the way
 * `app-requests.test.ts` drives it; the seams the worker cannot run in Node are replaced the
 * same way.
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
  verifySession: async (_env: unknown, token: string | undefined) => (token ? { id: token } : null),
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const PROVIDER = PLATFORM_IDENTITY_PROVIDER;
const staff = platformActorId.parse(ulid());

describe('the app restore and rewind routes', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const appScope = scopeId.parse(ulid());
  /** Every restore body that reached the plane. */
  let restores: Record<string, unknown>[];
  /** Every path the plane was asked for. */
  let planeCalls: string[];
  /** The plane's answer to a restore, when a test sets one. */
  let restoreAnswer: (() => Response) | undefined;
  let env: Record<string, unknown>;
  let dashOwner: ReturnType<typeof principalId.parse>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-app-restore-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    restores = [];
    planeCalls = [];
    restoreAnswer = undefined;

    const owner = principalId.parse(ulid());
    dashOwner = owner;
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'restores', name: 'Restores' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    const link = (sub: string, principal: typeof owner) =>
      host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    await link('sub-owner', owner);
    for (const role of ['admin', 'member', 'viewer'] as const) {
      const p = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: p, roleKey: role, node: { tenantId: tenant, scopeId: null } });
      await link(`sub-${role}`, p);
    }
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId: appScope, verticalSlug: 'acme/widgets', name: 'Widgets' });

    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: 'service-token',
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const path = new URL(String(url)).pathname.replace(/^\/api/, '');
          planeCalls.push(`${init?.method === 'DELETE' ? 'DELETE ' : ''}${path}`);
          if (path === '/tenant-tokens') return Response.json({ token: 'tenant-token' });
          if (path.endsWith('/snapshots')) return Response.json({ id: ulid() }, { status: 201 });
          if (path.endsWith('/restore')) {
            restores.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
            return restoreAnswer?.() ?? Response.json({ restored: appScope, tables: 1 });
          }
          if (path.endsWith('/rewind')) {
            return Response.json({ rewindingTo: 'bookmark-1' });
          }
          return Response.json({ entries: [] });
        },
      },
    };
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const upload = (file: Record<string, unknown>, as: 'owner' | 'admin' | 'member' = 'owner') =>
    app.request(
      `/api/teams/${tenant}/apps/${appScope}/restore`,
      {
        method: 'POST',
        headers: { cookie: `sb_session=sub-${as}`, 'content-type': 'application/json' },
        body: JSON.stringify({ tables: [{ name: 't', ddl: 'CREATE TABLE t (x)', columns: ['x'], rows: [] }], ...file }),
      },
      env,
    );

  const rewind = (as: 'owner' | 'admin' | 'member' | 'viewer') =>
    app.request(
      `/api/teams/${tenant}/apps/${appScope}/rewind`,
      {
        method: 'POST',
        headers: { cookie: `sb_session=sub-${as}`, 'content-type': 'application/json' },
        body: JSON.stringify({ bookmark: 'bookmark-1' }),
      },
      env,
    );

  /** The `data-restored` rows the team's dashboard holds for the app. */
  const restoredRows = async () => {
    const dash = await host.getScope(dashOwner, tenant, dashScope);
    return (await walkAll(dash, 'dashboard/app-events', { appScopeId: appScope })).filter((e) => e.kind === 'data-restored');
  };
  const problem = (status: number, detail: string) =>
    () => new Response(JSON.stringify({ type: 'about:blank', title: 'refused', status, detail }), { status, headers: { 'content-type': 'application/problem+json' } });

  it("an uploaded file that names none of the app's schema loads for the owner, and says what it could not name", async () => {
    const res = await upload({});
    expect(res.status).toBe(200);
    // The plane sets the upload's reason itself: the dashboard sends no override.
    expect(restores[0]).not.toHaveProperty('acceptSchemaLoss');
    // This plane answers no record of what it did not put back, so it is said rather than named.
    expect(((await res.json()) as { notPutBack?: string[] }).notPutBack).toEqual([UNNAMED_NOT_PUT_BACK]);
    expect(await restoredRows()).toHaveLength(1);
  });

  it.each([
    ['a trigger that writes', { type: 'trigger', name: 't_w', ddl: 'CREATE TRIGGER t_w AFTER INSERT ON t BEGIN INSERT INTO t VALUES (1); END' }],
    ['a trigger on a view', { type: 'view trigger', name: 't_w', ddl: 'CREATE TRIGGER t_w INSTEAD OF INSERT ON v BEGIN INSERT INTO t VALUES (1); END' }],
  ])('a file naming %s is refused in plain words, with no data-restored row and no safety copy', async (_, trigger) => {
    const res = await upload({ tables: [{ name: 't', ddl: 'CREATE TABLE t (x)', columns: ['x'], rows: [], objects: [trigger], objectKinds: ['index', 'trigger', 'view'] }] });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(problemDetail(await res.json())).toBe(
      `load refused: the file names ${trigger.type} t_w, which a load cannot put back. The app was not changed. Ask support, who can load it with a written reason.`,
    );
    expect(planeCalls.filter((p) => p.endsWith('/snapshots') || p.endsWith('/restore'))).toEqual([]);
    expect(await restoredRows()).toHaveLength(0);
  });

  it('once the safety copy is made it stays: a refusal from the plane or a lost answer writes the row and names the preview', async () => {
    const refusal = 'load refused: it names trigger t_w, which a load cannot put back; nothing was loaded. A person can load it anyway with acceptSchemaLoss and a reason, which the admin log records';
    const lost = () => { throw new TypeError('network connection lost'); };
    for (const [i, answer] of [problem(422, refusal), lost].entries()) {
      restoreAnswer = answer;
      const res = await upload({});
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await res.text()).toMatch(/The data from before the import is kept as preview \S+ in the Previews tab\./);
      expect(planeCalls.filter((p) => p.startsWith('DELETE '))).toEqual([]);
      expect(await restoredRows()).toHaveLength(i + 1);
    }
  });

  it('a file with cells that hold no value is refused in plain words, naming the column and not the staff override', async () => {
    // The platform's own words (`emptyCellJudge`).
    const refusal = 'this copy has cells with no value: table "t", column "x" (1). Nothing was loaded. Platform staff can load it anyway with acceptEmptyCells and a reason, which the admin log records: those cells are then NULL.';
    restoreAnswer = problem(409, refusal);
    const said = problemDetail(await (await upload({})).json());
    expect(said).toContain('the file has cells with no value: table "t", column "x" (1). The app was not changed. Ask support, who can load it with a written reason.');
    expect(said).not.toMatch(/acceptEmptyCells|this copy/);
  });

  it('an answer with no record says only views may be gone when every module table named its objects', async () => {
    const res = await upload({ tables: [{ name: 't', ddl: 'CREATE TABLE t (x)', columns: ['x'], rows: [], objects: [{ type: 'index', name: 't_x', ddl: 'CREATE INDEX t_x ON t (x)' }] }] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { notPutBack?: string[] }).notPutBack).toEqual([UNNAMED_VIEWS_NOT_PUT_BACK]);
  });

  it('a viewer is refused rewind with 403 before any plane call', async () => {
    const res = await rewind('viewer');
    expect(res.status).toBe(403);
    expect(problemDetail(await res.json())).toBe('permission denied: dashboard:provision-app');
    expect(planeCalls).toEqual([]);
  });

  it('owner, admin, and member may rewind', async () => {
    for (const role of ['owner', 'admin', 'member'] as const) {
      expect((await rewind(role)).status).toBe(200);
    }
    expect(planeCalls.filter((path) => path.endsWith('/rewind'))).toHaveLength(3);
  });

  it('a member is refused with 403 before the plane is asked for anything, the safety copy included', async () => {
    const res = await upload({}, 'member');
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('permission denied: dashboard:restore-app-data');
    expect(planeCalls).toEqual([]);
  });

  it('an owner and an admin restore, on a team whose roles predate the key too; a member still cannot', async () => {
    // The role rows as a tenant provisioned before #2573 stores them: no restore key anywhere.
    for (const role of ROLES) {
      const old = role.permissions.filter((p) => p !== 'dashboard:restore-app-data');
      await host.admin.defineRole(staff, tenant, { ...role, permissions: old });
    }
    expect((await host.admin.listRoles(staff, { tenantId: tenant })).flatMap((r) => r.permissions)).not.toContain('dashboard:restore-app-data');
    // The very first request resolves the caller and re-defines the drifted roles before the route
    // runs, so there is no first-try 403 for an admin.
    for (const as of ['admin', 'owner'] as const) expect((await upload({}, as)).status).toBe(200);
    expect(restores).toHaveLength(2);
    expect((await upload({}, 'member')).status).toBe(403);
  });

  it("sends the file's sourceScopeId separately, and leaves tenantId/scopeId as the destination", async () => {
    const source = scopeId.parse(ulid());
    const res = await upload({ tenantId: tenantId.parse(ulid()), sourceScopeId: source });
    expect(res.status).toBe(200);
    expect(restores).toHaveLength(1);
    // The key-selection ids are the destination's, exactly as before; the hint is its own field.
    expect(restores[0]).toMatchObject({ tenantId: tenant, scopeId: appScope, sourceScopeId: source });
  });

  it('sends no hint for a file with no sourceScopeId, or one that is not a scope id', async () => {
    for (const file of [{}, { sourceScopeId: 'not-a-scope' }, { sourceScopeId: 42 }]) {
      expect((await upload(file)).status).toBe(200);
    }
    expect(restores).toHaveLength(3);
    for (const body of restores) {
      expect(body).toMatchObject({ tenantId: tenant, scopeId: appScope });
      expect(body).not.toHaveProperty('sourceScopeId');
    }
  });
});
