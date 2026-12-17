import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

/**
 * Support grants on the dashboard (D-92 Q3): `dashboard:give-support-access` (owner, admin) is
 * checked in the team's own scope before the plane is asked to give, list or revoke one, and
 * `dashboard:read-support-traces` (owner, admin, member) before a read under one. The plane behind
 * the service binding is a recorder; its own half (judging the grant, narrowing the trace, the
 * admin-log rows) is control-plane-api's `support-trace.test.ts`. Driven through the WORKER, as
 * `broker-dead-letters-route.test.ts` is, because the fact under test is that each route calls its gate.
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

// Through a variable: `tsconfig.json` excludes `src/worker.ts` (see findings-role-gate.test.ts).
const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const PROVIDER = PLATFORM_IDENTITY_PROVIDER;
const staff = platformActorId.parse(ulid());
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('the support-grant routes (D-92 Q3)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const grantor = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const subs = { owner: 'sub-owner', admin: 'sub-admin', member: 'sub-member', viewer: 'sub-viewer' } as const;
  const grant = {
    id: ulid(), tenantId: tenant, vertical: 'acme/shop', granteeTenantId: grantor, readsFrom: '2026-12-16T09:00:00.000Z',
    expiresAt: '2026-12-18T09:00:00.000Z', reason: 'case 42', grantedBy: staff, grantedAt: '2026-12-17T09:00:00.000Z',
    revokedAt: null, revokedBy: null,
  };
  const read = { state: 'read', detail: null };
  const supportTrace = {
    grant: { id: grant.id, tenantId: grantor, vertical: 'acme/shop', readsFrom: grant.readsFrom, expiresAt: grant.expiresAt },
    trace: { traceId: TRACE, since: '2026-12-17T08:55:00.000Z', until: '2026-12-17T09:10:00.000Z', hops: [], awaiting: [],
      sources: { logs: read, lake: read, broker: read }, incomplete: false },
  };
  /** Every support request that reached the plane, as `METHOD path` (and the body, for a write). */
  let asks: string[];
  let env: Record<string, unknown>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-support-route-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    const owner = principalId.parse(ulid());
    await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'support', name: 'Support' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    const link = (sub: string, principal: typeof owner) =>
      host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    await link(subs.owner, owner);
    for (const role of ['admin', 'member', 'viewer'] as const) {
      const p = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: p, roleKey: role, node: { tenantId: tenant, scopeId: null } });
      await link(subs[role], p);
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
          if (path === '/tenant-tokens') return Response.json({ token: 'tenant-token' });
          if (path === '/scopes') return Response.json({ entries: [], nextCursor: null });
          if (path.includes('/support-grants')) {
            asks.push(`${init?.method ?? 'GET'} ${path}${u.search}${init?.body ? ` ${String(init.body)}` : ''}`);
            if ((init?.method ?? 'GET') === 'GET') return Response.json({ entries: [grant] });
            return Response.json(grant, { status: init?.method === 'POST' ? 201 : 200 });
          }
          if (path === '/observability/support-trace') {
            asks.push(`GET ${path}${u.search}`);
            return Response.json(supportTrace);
          }
          return Response.json({ error: `unexpected ${path}` }, { status: 500 });
        },
      },
    };
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    asks = [];
  });

  const call = (role: keyof typeof subs, path: string, method = 'GET', body?: unknown) =>
    app.request(
      `/api/teams/${tenant}${path}`,
      {
        method,
        headers: { cookie: `sb_session=${subs[role]}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );
  const give = { vertical: 'acme/shop', readsFrom: grant.readsFrom, expiresAt: grant.expiresAt, reason: 'case 42' };

  it('an owner and an admin give, list and revoke the team’s grants; a member and a viewer reach no plane', async () => {
    for (const role of ['owner', 'admin'] as const) {
      expect((await call(role, '/support-grants', 'POST', give)).status, role).toBe(200);
    }
    expect((await call('owner', '/support-grants?active=true')).status).toBe(200);
    expect((await call('admin', `/support-grants/${grant.id}`, 'DELETE')).status).toBe(200);
    expect(asks).toEqual([
      `POST /tenants/${tenant}/support-grants ${JSON.stringify(give)}`,
      `POST /tenants/${tenant}/support-grants ${JSON.stringify(give)}`,
      `GET /tenants/${tenant}/support-grants?active=true`,
      `DELETE /tenants/${tenant}/support-grants/${grant.id}`,
    ]);
    asks = [];
    for (const role of ['member', 'viewer'] as const) {
      expect((await call(role, '/support-grants', 'POST', give)).status, role).toBe(403);
      expect((await call(role, '/support-grants')).status, role).toBe(403);
      expect((await call(role, `/support-grants/${grant.id}`, 'DELETE')).status, role).toBe(403);
    }
    expect(asks).toEqual([]);
  });

  it('a member reads under a grant with the team’s own credential, an admin with the lake’s events; a viewer reaches no plane', async () => {
    const q = `?grantorTeamId=${grantor}&grantId=${grant.id}&at=2026-12-17T09:00:00.000Z`;
    const member = await call('member', `/support-traces/${TRACE}${q}`);
    expect(member.status).toBe(200);
    expect(await member.json()).toEqual(supportTrace);
    expect((await call('admin', `/support-traces/${TRACE}${q}`)).status).toBe(200);
    expect(asks.map((a) => Object.fromEntries(new URL(a.slice(4), 'http://x').searchParams))).toEqual([
      { grantorTenantId: grantor, grantId: grant.id, traceId: TRACE, at: '2026-12-17T09:00:00.000Z' },
      { grantorTenantId: grantor, grantId: grant.id, traceId: TRACE, at: '2026-12-17T09:00:00.000Z', events: 'lake' },
    ]);
    asks = [];
    expect((await call('viewer', `/support-traces/${TRACE}${q}`)).status).toBe(403);
    expect(asks).toEqual([]);
  });
});
