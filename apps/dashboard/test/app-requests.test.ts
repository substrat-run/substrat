import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

/**
 * `GET /api/teams/:teamId/apps/:scopeId/observability/requests/:kind` (#1746, #2170).
 *
 * Driven through the WORKER because the facts under test are what a route forwards and
 * what it refuses to: the facet filters and window go through, and the tenant and scope
 * come only from the session and the team's own app rows. The plane behind the service binding is a
 * recorder, so what is asserted is the request the dashboard makes on the team's behalf —
 * which is the whole tenant boundary at this hop: the tenant is pinned by the session,
 * the scope by the team's own app rows, and the id can only narrow what those two allow.
 * The plane's own half (parsing the filters, forcing the tenant) is in
 * `packages/control-plane-api/test/api.test.ts`.
 *
 * The seams the worker cannot run in Node are replaced the way `deployments-role-gate`
 * replaces them: `cloudflare:workers`, the Cloudflare host (a SQLite host stands in), and
 * session verification (the cookie IS the OIDC `sub`).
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

describe('the app request reads (#1746)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const appScope = scopeId.parse(ulid());
  /** Every request read that reached the plane, as a URL. */
  let reads: URL[];
  /** Every tenant-token mint's body — who the dashboard asked the credential to act for. */
  let mints: unknown[];
  let failureSourcesUnavailable: boolean;
  let owner: ReturnType<typeof principalId.parse>;
  let env: Record<string, unknown>;
  /** The one record the plane lists, as its request read answers it. */
  const listedRecord = {
    timestamp: 1, invocationId: 'inv-1', scopeId: appScope, vertical: 'acme', surface: 'app', method: 'POST',
    path: '/api/widgets', status: 200, threw: false, durationMs: 12, level: 'info', operation: 'acme/close',
    problemCode: null, principalKind: 'principal', eventCount: 1, eventTypes: ['widget.closed'],
    entities: ['widget:w1'], transitions: [{ entity: 'widget:w1', from: 'open', to: 'closed' }], versionId: null,
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-app-requests-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    reads = [];
    mints = [];
    failureSourcesUnavailable = false;

    owner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'requests', name: 'Requests' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    await host.admin.linkIdentity(staff, {
      provider: PROVIDER, externalId: 'sub-owner', principal: owner, tenantId: tenant, scopeId: dashScope,
    });
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId: appScope, verticalSlug: 'acme/widgets', name: 'Widgets' });

    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: 'service-token',
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          const path = u.pathname.replace(/^\/api/, '');
          if (path === '/tenant-tokens') {
            mints.push(JSON.parse(String(init?.body)));
            return Response.json({ token: 'tenant-token' });
          }
          if (path === '/sweep-runs' || path === '/ops-failures') {
            reads.push(u);
            if (failureSourcesUnavailable) return Response.json({ error: 'unavailable' }, { status: 501 });
            const base = { tenantId: tenant, scopeId: appScope, at: '2026-09-01T10:30:00.000Z' };
            return Response.json({ entries: path === '/sweep-runs' ? [
              { ...base, id: 'run-1', kind: 'schedule', operation: null, unit: `${appScope}:widgets/queue-due`, outcome: 'failed', error: 'permission denied: widgets:dispatch' },
              { ...base, id: 'fresh-1', kind: 'freshness', unit: 'widgets.updated', outcome: 'failed' },
            ] : [{ ...base, id: 'failure-1', operation: 'widgets/send', stage: 'dispatch', code: 'PermissionDenied', message: 'Full error: ' + 'context '.repeat(100) }], cursor: null });
          }
          if (path.startsWith('/observability/tenant-request') || path.startsWith('/observability/tenant-log')) {
            reads.push(u);
            // The plane refuses to count a search (its `search_not_counted` problem).
            if (u.searchParams.has('search') && path !== '/observability/tenant-requests') {
              return Response.json({ code: 'validation_failed', reason: 'search_not_counted', status: 400 }, { status: 400, headers: { 'content-type': 'application/problem+json' } });
            }
            if (u.searchParams.get('hours') === '501') return Response.json({ error: 'not configured' }, { status: 501 });
            // The log read answers a page of events; the aggregate reads an object.
            if (path === '/observability/tenant-logs') return Response.json([]);
            if (path === '/observability/tenant-requests') return Response.json([listedRecord]);
            if (path === '/observability/tenant-request-volume') return Response.json({ bucketMs: 60000, buckets: [], estimated: false });
            if (path === '/observability/tenant-request-facets' || path === '/observability/tenant-log-facets') return Response.json({ total: 0, facets: {}, estimated: false });
            if (path === '/observability/tenant-log-volume') return Response.json({ bucketMs: 60000, buckets: [], estimated: false });
            return Response.json({ total: 0, bucketMs: 60000, patterns: [], truncated: false, estimated: false });
          }
          return Response.json({ error: `unexpected ${path}` }, { status: 500 });
        },
      },
    };
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const read = (scope: string, kind: string, query = '') =>
    app.request(`/api/teams/${tenant}/apps/${scope}/observability/requests/${kind}${query}`, { headers: { cookie: 'sb_session=sub-owner' } }, env);

  it('reaches each plane read, with the facet filters and window as they arrived', async () => {
    const q = '?hours=3&level=warn&level=error&operation=acme%2Fcreate&status=409&buckets=120&facet=level';
    for (const [kind, route] of [['volume', 'tenant-request-volume'], ['facets', 'tenant-request-facets'], ['list', 'tenant-requests']]) {
      const res = await read(appScope, kind!, q);
      expect(res.status).toBe(200);
      const ask = reads.at(-1)!;
      expect(ask.pathname).toBe(`/api/observability/${route}`);
      expect(ask.searchParams.getAll('level')).toEqual(['warn', 'error']);
      expect(ask.searchParams.get('operation')).toBe('acme/create');
      expect(ask.searchParams.get('buckets')).toBe('120');
      expect(ask.searchParams.get('tenantId')).toBe(tenant);
      expect(ask.searchParams.get('scopeId')).toBe(appScope);
    }
  });

  it('forwards a search to the list, and keeps the plane\'s reason when counts refuse it', async () => {
    expect((await read(appScope, 'list', '?search=POST%20%2Forders')).status).toBe(200);
    expect(reads.at(-1)!.searchParams.get('search')).toBe('POST /orders');
    for (const kind of ['volume', 'facets']) {
      const res = await read(appScope, kind, '?search=abc');
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ reason: 'search_not_counted' });
    }
  });

  it('#2762: a listed request keeps the lifecycle moves it caused through the route’s output', async () => {
    const [row] = (await (await read(appScope, 'list')).json()) as Array<Record<string, unknown>>;
    expect(row!['transitions']).toEqual(listedRecord.transitions);
  });

  it('mints the credential for the signed-in member, so the plane can name them (#977)', async () => {
    await read(appScope, 'volume');
    // Once per (tenant, person) per isolate — this tenant is fresh, so this read minted it.
    expect(mints).toEqual([{ tenantId: tenant, principal: owner, issuerConfig: true }]);
  });

  it('never lets the query name the tenant or the scope', async () => {
    const other = tenantId.parse(ulid());
    await read(appScope, 'list', `?tenantId=${other}&scopeId=${scopeId.parse(ulid())}`);
    const ask = reads.at(-1)!;
    expect(ask.searchParams.getAll('tenantId')).toEqual([tenant]);
    expect(ask.searchParams.getAll('scopeId')).toEqual([appScope]);
  });

  it("404s an app that is not this team's, and an unknown read, before asking the plane", async () => {
    expect((await read(scopeId.parse(ulid()), 'volume')).status).toBe(404);
    expect((await read(appScope, 'patterns')).status).toBe(404);
    expect(reads).toHaveLength(0);
  });

  it('passes the plane\'s 501 on as a 501', async () => {
    expect((await read(appScope, 'volume', '?hours=501')).status).toBe(501);
  });

  it('keeps two tabs on their path teams even when each carries the other team cookie', async () => {
    const otherTenant = tenantId.parse(ulid());
    const otherScope = scopeId.parse(ulid());
    const otherApp = scopeId.parse(ulid());
    const otherOwner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: otherTenant, scopeId: otherScope, owner: otherOwner, slug: 'other-requests', name: 'Other' });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-owner', principal: otherOwner, tenantId: otherTenant, scopeId: otherScope });
    await (await host.getScope(node.principal, node.tenantId, node.scopeId)).invoke('dashboard/provision-app', { appScopeId: otherApp, verticalSlug: 'acme/other', name: 'Other' });
    const a = await app.request(`/api/teams/${tenant}/apps/${appScope}/observability/requests/volume`, { headers: { cookie: `sb_session=sub-owner; sb_team=${otherTenant}` } }, env);
    const b = await app.request(`/api/teams/${otherTenant}/apps/${otherApp}/observability/log-patterns`, { headers: { cookie: `sb_session=sub-owner; sb_team=${tenant}` } }, env);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(reads.map((u) => [u.searchParams.get('tenantId'), u.searchParams.get('scopeId')])).toEqual([[tenant, appScope], [otherTenant, otherApp]]);
  });

  it('refuses a nonmember path before any plane read and removes the cookie-only paths', async () => {
    const foreign = tenantId.parse(ulid());
    const headers = { cookie: `sb_session=sub-owner; sb_team=${tenant}` };
    for (const tail of [
      `apps/${appScope}/observability/logs`, `apps/${appScope}/observability/log-patterns`,
      ...['volume', 'facets', 'list'].map((kind) => `apps/${appScope}/observability/requests/${kind}`),
    ]) {
      expect((await app.request(`/api/teams/${foreign}/${tail}`, { headers }, env)).status, tail).toBe(404);
      expect((await app.request(`/api/${tail}`, { headers }, env)).status, tail).toBe(404);
    }
    expect(reads).toEqual([]);
    expect((await read(appScope, 'list')).status).toBe(200);
  });

  // #1747: the pattern read, and one pattern's lines.
  it('reaches the pattern read with its filters, the tenant and scope pinned', async () => {
    const res = await app.request(
      `/api/teams/${tenant}/apps/${appScope}/observability/log-patterns?hours=3&level=debug&level=error&operation=acme%2Freply&buckets=30&tenantId=${tenantId.parse(ulid())}`,
      { headers: { cookie: 'sb_session=sub-owner' } },
      env,
    );
    expect(res.status).toBe(200);
    const ask = reads.at(-1)!;
    expect(ask.pathname).toBe('/api/observability/tenant-log-patterns');
    expect(ask.searchParams.getAll('level')).toEqual(['debug', 'error']);
    expect(ask.searchParams.get('buckets')).toBe('30');
    expect(ask.searchParams.getAll('tenantId')).toEqual([tenant]);
    expect(ask.searchParams.getAll('scopeId')).toEqual([appScope]);
    expect((await app.request(`/api/teams/${tenant}/apps/${scopeId.parse(ulid())}/observability/log-patterns`, { headers: { cookie: 'sb_session=sub-owner' } }, env)).status).toBe(404);
  });

  // #2762: the Lines counts and the list beside them, with the same facets, the tenant and scope pinned.
  it('reaches the Lines counts and the list with operation and who, the tenant and scope pinned', async () => {
    const q = `hours=3&level=debug&operation=acme%2Fsweep&principalKind=system&principalKind=principal&tenantId=${tenantId.parse(ulid())}`;
    for (const [tail, route] of [['logs/volume', 'tenant-log-volume'], ['logs/facets', 'tenant-log-facets'], ['logs', 'tenant-logs']] as const) {
      const res = await app.request(`/api/teams/${tenant}/apps/${appScope}/observability/${tail}?${q}`, { headers: { cookie: 'sb_session=sub-owner' } }, env);
      expect(res.status, tail).toBe(200);
      const ask = reads.at(-1)!;
      expect(ask.pathname).toBe(`/api/observability/${route}`);
      expect(ask.searchParams.getAll('operation')).toEqual(['acme/sweep']);
      expect(ask.searchParams.getAll('principalKind')).toEqual(['system', 'principal']);
      expect(ask.searchParams.getAll('tenantId')).toEqual([tenant]);
      expect(ask.searchParams.getAll('scopeId')).toEqual([appScope]);
    }
  });

  it('passes a template to the log read', async () => {
    const template = 'reply to {ticketId} bounced';
    const res = await app.request(
      `/api/teams/${tenant}/apps/${appScope}/observability/logs?hours=24&template=${encodeURIComponent(template)}`,
      { headers: { cookie: 'sb_session=sub-owner' } },
      env,
    );
    expect(res.status).toBe(200);
    expect(reads.at(-1)!.searchParams.get('template')).toBe(template);
  });
  it('reads retained failures in the requested window, scoped to this app, with full messages', async () => {
    const query = new URLSearchParams({ since: '2026-09-01T10:00:00.000Z', until: '2026-09-01T11:00:00.000Z', scopeId: scopeId.parse(ulid()) });
    const res = await app.request(`/api/teams/${tenant}/apps/${appScope}/failures?${query}`, { headers: { cookie: 'sb_session=sub-owner' } }, env);
    expect(res.status).toBe(200);
    const body = await res.json() as { entries: Array<{ operation: string; message: string }>; unavailableSources: string[] };
    expect(body.entries).toHaveLength(2);
    expect(body.entries[0]).toMatchObject({ operation: 'widgets/queue-due', message: 'permission denied: widgets:dispatch' });
    expect(body.entries[1]!.message).toBe('Full error: ' + 'context '.repeat(100));
    expect(body.unavailableSources).toEqual([]);
    for (const ask of reads) {
      expect(ask.searchParams.get('scopeId')).toBe(appScope);
      expect(ask.searchParams.get('since')).toBe(query.get('since'));
      expect(ask.searchParams.get('until')).toBe(query.get('until'));
    }
    expect(reads.find((r) => r.pathname.endsWith('/sweep-runs'))?.searchParams.get('outcome')).toBe('failed');
  });

  it('refuses another team’s app and unauthenticated failure reads before querying the plane', async () => {
    expect((await app.request(`/api/teams/${tenant}/apps/${scopeId.parse(ulid())}/failures`, { headers: { cookie: 'sb_session=sub-owner' } }, env)).status).toBe(404);
    expect((await app.request(`/api/teams/${tenant}/apps/${appScope}/failures`, {}, env)).status).toBe(401);
    expect(reads).toHaveLength(0);
  });

  it('reports unavailable failure sources rather than claiming an empty healthy history', async () => {
    failureSourcesUnavailable = true;
    const res = await app.request(`/api/teams/${tenant}/apps/${appScope}/failures`, { headers: { cookie: 'sb_session=sub-owner' } }, env);
    expect(await res.json()).toMatchObject({ entries: [], unavailableSources: ['background runs', 'operation failures'] });
  });

});
