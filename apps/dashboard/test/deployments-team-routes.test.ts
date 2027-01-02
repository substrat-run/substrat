import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sourceBuildService } from '@substrat-run/control-plane-api';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { FACET_SCOPES_NEED_CLASS_REASON, OBJECT_BROKERS_LEFT_REASON, OBJECT_SCOPES_LEFT_REASON, facetScopesWithoutClassRefusal, objectBrokersLeftRefusal, objectScopesLeftRefusal, PLATFORM_IDENTITY_PROVIDER, migrationDigestOf, channelHistoryEntry, opsFailureEntry, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { channelHistoryRow, dashboardRoutes, deployFailureRow } from '../src/routes.js';
import { notMovedSentence } from '../src/not-moved.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * The Deployments & previews area on the declared, team-scoped surface (#2170): the team's
 * pushed verticals, their promote/review/history/failures/releases/traffic/issues reads, the
 * installs a vertical still backs, and its previews, each under `/api/teams/:teamId`.
 *
 * Driven through the WORKER over a SQLite host, with the real control plane behind the service
 * binding (only the acts that need a dispatch namespace are recorded instead of run, so "the
 * plane was never asked" is something a test can fail on). Three teams: `sub-a` owns A and is
 * also an owner of B (one login, two teams); C is a stranger's. Each owns one vertical.
 *
 * Every claim is about WHICH TEAM decides: the path names it, the cookie does not, and a team
 * (or a vertical, or an install) that is not the caller's answers exactly as one that does not
 * exist — so the answer is no oracle for another team's resources.
 */
const shared = vi.hoisted(() => ({
  host: null as unknown,
  sessions: new Map<string, { id: string; email: string; name: string; emailVerified: boolean }>(),
  /** The tenant of every scope the worker opened, in order. */
  scopesOpened: [] as string[],
}));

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
          if (key === 'getScope') {
            return (...a: Parameters<SqliteScopeHost['getScope']>) => {
              shared.scopesOpened.push(a[1]);
              return (t as SqliteScopeHost).getScope(...a);
            };
          }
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
  verifySession: async (_env: unknown, token: string | undefined) => (token ? (shared.sessions.get(token) ?? null) : null),
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown, ctx?: unknown): Response | Promise<Response> };
};

const PROVIDER = PLATFORM_IDENTITY_PROVIDER;
const staff = platformActorId.parse(ulid());

let dir: string;
let host: SqliteScopeHost;
let env: Record<string, unknown>;
/** What the plane was asked to DO (not to read). */
let effects: string[];
/** EVERY request that reached the plane's service binding. */
let planeCalls: string[];
let legacyCatalog: boolean;
/** Answers a plane request itself (a plane newer than this dashboard), or declines with undefined. */
const builder = vi.fn(async (_req: Request) => Response.json([]));
let planeAnswers: ((method: string, path: string, url: URL) => Response | undefined) | null;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-deployments-team-'));
  host = new SqliteScopeHost({ dir });
  shared.host = host;
  shared.sessions.clear();
  shared.scopesOpened.length = 0;
  effects = [];
  planeCalls = [];
  planeAnswers = null;
  legacyCatalog = false;
  for (const m of MODULES) host.registerModule(m);
  await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });

  builder.mockReset();
  // The kind of backup store a deployed plane holds: enough to satisfy the copy a retire takes first.
  const scopeBackups: NonNullable<NonNullable<Parameters<typeof tenantPlane>[2]>['scopeBackups']> = {
    begin: ({ vertical, header }) => ({
      put: async () => undefined,
      discard: async () => undefined,
      written: () => ({}),
      commit: async ({ tables }) => ({ tenantId: header.tenantId, scopeId: header.scopeId, vertical, capturedAt: header.capturedAt, size: 1, tables }),
    }),
    list: async () => [],
    get: async () => null,
    holds: async () => false,
    endAll: async () => undefined,
  };
  const plane = tenantPlane(host, staff, { sourceBuilds: sourceBuildService({ fetch: builder }, SERVICE_TOKEN), scopeBackups });
  const stripApi = (u: URL) => u.pathname.replace(/^\/api/, '');
  env = {
    SCOPE: {},
    CONTROL_PLANE: {},
    SESSION_SECRET: 'test-session-secret',
    CP_SERVICE_TOKEN: SERVICE_TOKEN,
    SWEEPER: { idFromName: (name: string) => name, get: () => ({ noteScope: async () => ({ scopes: 1 }) }) },
    CONTROL_PLANE_SVC: {
      fetch: async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        const method = init?.method ?? 'GET';
        const path = stripApi(u);
        planeCalls.push(`${method} ${path}${u.search}`);
        const record = () => effects.push(`${method} ${path}`);
        const newer = planeAnswers?.(method, path, u);
        if (newer) {
          if (method !== 'GET') record();
          return newer;
        }
        // The acts that need a dispatch namespace this host has none of: recorded, not run.
        if (method === 'POST' && /^\/verticals\/[^/]+\/channels\/[^/]+\/promote$/.test(path)) {
          record();
          return new Response(null, { status: 204 });
        }
        if (method === 'POST' && /^\/verticals\/[^/]+\/previews$/.test(path)) {
          record();
          return Response.json({ scopeId: 'S', hostname: 'h', url: 'https://h', versionId: 'v1', reused: true });
        }
        if (method === 'DELETE' && /^\/verticals\/[^/]+\/previews\/[^/]+$/.test(path)) {
          record();
          return Response.json({ deleted: 'pr-1' });
        }
        if (method === 'POST' && path === '/hostnames') {
          record();
          return Response.json({ hostname: 'crm-test.example.com', scopeId: 'S', surface: 'app', status: 'verifying', canonical: false, createdAt: '2026-10-18T00:00:00.000Z' });
        }
        if (method === 'POST' && /\/scopes\/[^/]+\/rebind-vertical$/.test(path)) {
          record();
          return Response.json({});
        }
        if (method === 'GET' && /^\/verticals\/[^/]+\/previews$/.test(path)) {
          return Response.json([{ scopeId: ulid(), tag: 'pr-1', versionId: 'v1', forkedFrom: null, expiresAt: null, hostname: null, url: null }]);
        }
        if (legacyCatalog) u.searchParams.delete('deployments');
        const res = await plane.request(path + u.search, init);
        if (method === 'DELETE' && res.ok) record();
        return res;
      },
    },
  };
});

afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Team {
  versionId: string;
  tenant: TenantId;
  dashScope: ScopeId;
  /** The vertical the team pushed. */
  vertical: string;
}

const signIn = (sub: string) => shared.sessions.set(sub, { id: sub, email: `${sub}@team.test`, name: sub, emailVerified: true });

/** A seeded team owned by `ownerSub`, with one pushed vertical (and one version of it). */
async function team(ownerSub: string, vertical: string): Promise<Team> {
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: `t-${tenant.slice(-6).toLowerCase()}`, name: vertical });
  await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: ownerSub, principal: owner, tenantId: tenant, scopeId: dashScope });
  signIn(ownerSub);
  await host.admin.registerVertical(staff, { slug: vertical, name: vertical, source: 'cli', ownerTenant: tenant });
  const versionId = ulid();
  await host.admin.publishVersion(staff, {
    id: versionId,
    verticalSlug: vertical,
    version: '1.0.0',
    manifestDigest: 'manifest-1',
    permissionDigest: 'perm-1',
    migrationDigest: 'mig-1',
    deploymentRef: null,
  });
  return { tenant, dashScope, vertical, versionId };
}

/** `sub` is also an owner of `t` (one login, two teams). */
async function alsoOwner(sub: string, t: Team): Promise<void> {
  const p = principalId.parse(ulid());
  await host.admin.assignRole(staff, { principalId: p, roleKey: 'owner', node: { tenantId: t.tenant, scopeId: null } });
  await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal: p, tenantId: t.tenant, scopeId: t.dashScope });
}

/** One request through the worker, as `sub`, optionally with `sb_team` pinned. */
function req(method: string, path: string, opts: { sub?: string | null; cookieTeam?: string; body?: unknown } = {}) {
  const sub = opts.sub === undefined ? 'sub-a' : opts.sub;
  const cookie = [sub ? `sb_session=${sub}` : '', opts.cookieTeam ? `sb_team=${opts.cookieTeam}` : ''].filter(Boolean).join('; ');
  const headers: Record<string, string> = { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) };
  const body = opts.body === undefined || method === 'GET' ? {} : { body: JSON.stringify(opts.body) };
  return app.request(path, { method, headers, ...body }, env, { waitUntil: () => undefined, passThroughOnException: () => undefined });
}

const inTeam = (t: Team | TenantId, rest: string) => `/api/teams/${typeof t === 'string' ? t : t.tenant}${rest}`;
const slugPath = (slug: string) => `/deployments/${encodeURIComponent(slug)}`;

/** An answer with the one field that differs per request (its id) and the vertical's name taken out. */
async function bytesOf(res: Response, slug = ''): Promise<{ status: number; body: string }> {
  const text = await res.text();
  return {
    status: res.status,
    body: text.replace(/"requestId":"[^"]*"/g, '"requestId":"-"').split(encodeURIComponent(slug)).join('<slug>').split(slug).join('<slug>'),
  };
}

interface RouteCall {
  name: string;
  method: 'GET' | 'POST' | 'DELETE';
  rest: string;
  body?: unknown;
}

/** Every declared deployments route, with a path and a body that would otherwise be accepted. */
const routesFor = (slug: string, scope: string = ulid(), versionId = 'v1'): RouteCall[] => {
  const d = slugPath(slug);
  return [
    { name: 'list-deployments', method: 'GET', rest: '/deployments' },
    { name: 'promote-deployment', method: 'POST', rest: `${d}/promote`, body: { channel: 'prod', versionId: 'v1' } },
    { name: 'get-promotion-review', method: 'GET', rest: `${d}/promote-review?versionId=${versionId}` },
    { name: 'list-channel-history', method: 'GET', rest: `${d}/channels/prod/history` },
    { name: 'list-deployment-failures', method: 'GET', rest: `${d}/failures` },
    { name: 'get-deployment-releases', method: 'GET', rest: `${d}/releases` },
    { name: 'get-deployment-traffic', method: 'GET', rest: `${d}/traffic?hours=6` },
    { name: 'list-deployment-issues', method: 'GET', rest: `${d}/issues` },
    { name: 'delete-deployment', method: 'DELETE', rest: d },
    { name: 'list-bound-scopes', method: 'GET', rest: `${d}/scopes` },
    { name: 'review-scope-move', method: 'POST', rest: `${d}/scopes/move-review`, body: { scopeIds: [scope], target: 'elsewhere/x' } },
    { name: 'move-scopes', method: 'POST', rest: `${d}/scopes/move`, body: { scopeIds: [scope], target: 'elsewhere/x' } },
    { name: 'retire-scopes', method: 'POST', rest: `${d}/scopes/retire`, body: { scopeIds: [scope], confirm: '1' } },
    { name: 'list-previews', method: 'GET', rest: `${d}/previews` },
    { name: 'create-preview', method: 'POST', rest: `${d}/previews`, body: { tag: 'pr-1', versionId: 'v1' } },
    { name: 'delete-preview', method: 'DELETE', rest: `${d}/previews/pr-1` },
    { name: 'bind-preview-domain', method: 'POST', rest: `${d}/previews/pr-1/domain`, body: { domain: 'crm-test.example.com' } },
  ];
};

/** The cookie-scoped paths these routes replaced. */
const COOKIE_PATHS: Array<readonly [string, string]> = [
  ['GET', '/api/deployments'],
  ['POST', '/api/deployments/acme%2Fhr/promote'],
  ['GET', '/api/deployments/acme%2Fhr/promote-review?versionId=v1'],
  ['GET', '/api/deployments/acme%2Fhr/channels/prod/history'],
  ['GET', '/api/deployments/acme%2Fhr/failures'],
  ['GET', '/api/deployments/acme%2Fhr/releases'],
  ['GET', '/api/deployments/acme%2Fhr/traffic'],
  ['GET', '/api/deployments/acme%2Fhr/issues'],
  ['DELETE', '/api/deployments/acme%2Fhr'],
  ['GET', '/api/deployments/acme%2Fhr/scopes'],
  ['POST', '/api/deployments/acme%2Fhr/scopes/move-review'],
  ['POST', '/api/deployments/acme%2Fhr/scopes/move'],
  ['POST', '/api/deployments/acme%2Fhr/scopes/retire'],
  ['GET', '/api/deployments/acme%2Fhr/previews'],
  ['POST', '/api/deployments/acme%2Fhr/previews'],
  ['DELETE', '/api/deployments/acme%2Fhr/previews/pr-1'],
  ['POST', '/api/deployments/acme%2Fhr/previews/pr-1/domain'],
];

/** A, B (also owned by sub-a) and C (a stranger's). */
async function teams() {
  const a = await team('sub-a', 'acme/hr');
  const b = await team('sub-b', 'bravo/crm');
  const c = await team('sub-c', 'charlie/x');
  await alsoOwner('sub-a', b);
  return { a, b, c };
}

describe('GET /api/workspaces/deployments', () => {
  it('keeps repository status in the grouped response with one lookup per team', async () => {
    const { a, b } = await teams();
    const status = { state: 'artifacts', projectId: 'one', branch: 'published' };
    builder.mockImplementation(async (request) => Response.json(
      request.headers.get('x-substrat-tenant') === a.tenant ? [{ slug: a.vertical, status }] : [],
    ));
    const res = await req('GET', '/api/workspaces/deployments');
    expect(await res.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: a.tenant, deployments: [expect.objectContaining({ repository: { ...status, kind: 'artifacts' } })] }),
      expect.objectContaining({ id: b.tenant, deployments: [expect.objectContaining({ repository: { state: 'none', kind: 'none' } })] }),
    ]));
    expect(builder).toHaveBeenCalledTimes(2);
  });

  it('uses only current memberships and dashboard:read, ignoring client workspace selectors', async () => {
    const { a, b, c } = await teams();
    const denied = await team('sub-other', 'other/hidden');
    const principal = principalId.parse(ulid());
    await host.admin.linkIdentity(staff, {
      provider: PROVIDER, externalId: 'sub-a', principal, tenantId: denied.tenant, scopeId: denied.dashScope,
    });
    const res = await req('GET', '/api/workspaces/deployments?tenant=' + c.tenant, { cookieTeam: c.tenant });
    expect(res.status).toBe(200);
    const groups = await res.json() as { id: string }[];
    expect(groups).toHaveLength(2);
    for (const t of [a, b]) {
      const tenant = await host.admin.getTenant(staff, t.tenant);
      expect(groups.find((g) => g.id === t.tenant)).toMatchObject({
        id: t.tenant, slug: tenant!.slug, name: tenant!.name, deployments: [{ slug: t.vertical }],
      });
    }
    for (const t of [c, denied]) {
      expect(JSON.stringify(groups)).not.toContain(t.tenant);
      expect(JSON.stringify(groups)).not.toContain(t.vertical);
      expect(planeCalls.join()).not.toContain(t.tenant);
    }
    expect(planeCalls.filter((call) => call.startsWith('POST /tenant-tokens'))).toHaveLength(2);
    expect((await host.admin.accessLog(staff, { method: 'listVerticals' }))
      .map((r) => r.onBehalfOf?.tenantId).sort()).toEqual([a.tenant, b.tenant].sort());
  });

  it('refuses a membership removed after enumeration even with a warm team node', async () => {
    const { a, b } = await teams();
    expect((await req('GET', inTeam(b, '/deployments'))).status).toBe(200);
    planeCalls = [];
    const list = host.admin.listIdentityMemberships.bind(host.admin);
    vi.spyOn(host.admin, 'listIdentityMemberships').mockImplementationOnce(async (...args) => {
      const memberships = await list(...args);
      await host.admin.unlinkIdentity(staff, b.tenant, memberships.find((m) => m.tenant.id === b.tenant)!.principal);
      return memberships;
    });
    const res = await req('GET', '/api/workspaces/deployments');
    expect(await res.json()).toMatchObject([{ id: a.tenant, deployments: [{ slug: a.vertical }] }]);
    expect(planeCalls.join()).not.toContain(b.tenant);
  });

  it.each(['catalog', 'versions', 'channels'])('isolates a failed %s read and never echoes backend details', async (read) => {
    const { a, b, c } = await teams();
    legacyCatalog = read !== 'catalog';
    planeAnswers = (_, path, url) => {
      const fail = legacyCatalog
        ? path === `/verticals/${encodeURIComponent(b.vertical)}/${read}`
        : path === '/verticals' && url.searchParams.get('ownerTenant') === b.tenant;
      return fail ? new Response(c.vertical + ' ' + c.tenant, { status: 503 }) : undefined;
    };
    const res = await req('GET', '/api/workspaces/deployments');
    expect(res.status).toBe(200);
    const groups = await res.json() as { id: string }[];
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.id === a.tenant)).toMatchObject({ deployments: [{ slug: a.vertical }] });
    expect(groups.find((g) => g.id === b.tenant)).toMatchObject({ deployments: [], error: 'Could not load deployments' });
    expect(JSON.stringify(groups)).not.toContain(c.vertical);
    expect(JSON.stringify(groups)).not.toContain(c.tenant);
  });

  function trackConcurrency(match: string) {
    let active = 0;
    let peak = 0;
    const binding = env.CONTROL_PLANE_SVC as { fetch(url: string, init?: RequestInit): Promise<Response> };
    const fetch = binding.fetch;
    binding.fetch = async (url, init) => {
      if (!String(url).includes(match)) return fetch(url, init);
      peak = Math.max(peak, ++active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return await fetch(url, init);
      } finally {
        active--;
      }
    };
    return () => peak;
  }

  it('keeps the older-plane fallback bounded within each workspace', async () => {
    legacyCatalog = true;
    const a = await team('sub-a', 'acme/a');
    for (const slug of ['acme/b', 'acme/c']) {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: a.tenant });
    }
    const peak = trackConcurrency('/verticals/');
    const res = await req('GET', '/api/workspaces/deployments');
    expect(await res.json()).toMatchObject([{
      id: a.tenant, deployments: [{ slug: 'acme/a' }, { slug: 'acme/b' }, { slug: 'acme/c' }],
    }]);
    expect(peak()).toBe(2); // One app's versions and channels.
  });

  it('bounds concurrent reads and reports only elapsed stages on the aggregate', async () => {
    const teams = [];
    for (let i = 0; i < 13; i++) teams.push(await team('sub-a', 'acme/app' + i));
    const peak = trackConcurrency('deployments=1');
    const res = await req('GET', '/api/workspaces/deployments');
    const groups = await res.json() as { id: string; deployments: unknown[] }[];
    expect(groups.map(g => g.id).sort()).toEqual(teams.map(t => t.tenant).sort());
    expect(groups.every(g => g.deployments.length === 1)).toBe(true);
    expect(peak()).toBe(12);
    const header = res.headers.get('server-timing');
    expect(header).toMatch(/^login;dur=\d+, enumeration;dur=\d+, permission;dur=\d+, deployments;dur=\d+, total;dur=\d+$/);
    const [login, enumeration, permission, deployments, total] = header!.match(/\d+/g)!.map(Number);
    // Stages overlap across workers. Only the finishing worker contributes, with ms rounding.
    expect(deployments!).toBeGreaterThan(0);
    expect(login! + enumeration! + permission! + deployments!).toBeLessThanOrEqual(total! + 2);
    const single = await req('GET', inTeam(teams[0]!, '/deployments'));
    expect(single.headers.has('server-timing')).toBe(false);
  });
});

describe('the declared deployments surface', () => {
  it('is exactly these seventeen routes, each under /api/teams/:teamId', async () => {
    const declared = Object.entries(dashboardRoutes)
      .filter(([, r]) => r.http.path.startsWith('/deployments'))
      .map(([name, r]) => `${r.http.method} ${r.http.path} ${name}`)
      .sort();
    expect(declared).toHaveLength(17);
    // The test's own table agrees: one entry per declared route, by name.
    expect(routesFor('x').map((r) => r.name).sort()).toEqual(
      Object.keys(dashboardRoutes)
        .filter((n) => dashboardRoutes[n as keyof typeof dashboardRoutes].http.path.startsWith('/deployments'))
        .map((n) => n.replace('dashboard/', ''))
        .sort(),
    );
  });

  it('the cookie routes are gone', async () => {
    await teams();
    for (const [method, path] of COOKIE_PATHS) {
      expect((await req(method, path, { body: {} })).status, `${method} ${path}`).toBe(404);
    }
  });

  it('no session is a 401 on every route', async () => {
    const { a } = await teams();
    for (const r of routesFor(a.vertical)) {
      expect((await req(r.method, inTeam(a, r.rest), { sub: null, body: r.body })).status, r.name).toBe(401);
    }
  });
});

describe('the team in the path is the authority', () => {
  it('a team the caller is not in is a 404 on every route — the bytes of a team that does not exist, with the plane never asked', async () => {
    const { c } = await teams();
    shared.scopesOpened.length = 0;
    planeCalls.length = 0;
    const ghost = tenantId.parse(ulid());
    for (const r of routesFor(c.vertical)) {
      const stranger = await bytesOf(await req(r.method, inTeam(c, r.rest), { body: r.body }));
      const unknown = await bytesOf(await req(r.method, inTeam(ghost, r.rest), { body: r.body }));
      expect(stranger.status, r.name).toBe(404);
      // The team id is the one thing that differs between the two requests.
      expect(stranger.body.split(c.tenant).join('-'), r.name).toBe(unknown.body.split(ghost).join('-'));
    }
    expect(shared.scopesOpened).not.toContain(c.tenant);
    expect(planeCalls).toEqual([]);
    expect(effects).toEqual([]);
  });

  it('with sb_team pinned to A, the path names B and B is what is read', async () => {
    const { a, b } = await teams();
    const slugs = async (t: Team, cookieTeam: string) =>
      ((await (await req('GET', inTeam(t, '/deployments'), { cookieTeam })).json()) as Array<{ slug: string }>).map((d) => d.slug);
    expect(await slugs(b, a.tenant)).toEqual(['bravo/crm']);
    expect(await slugs(a, b.tenant)).toEqual(['acme/hr']);
    // …and the row is the declared shape: the version is there, the list is B's alone.
    const res = await req('GET', inTeam(b, '/deployments'), { cookieTeam: a.tenant });
    expect(await res.json()).toEqual([
      expect.objectContaining({
        slug: 'bravo/crm',
        displaySlug: 'crm',
        listed: false,
        channels: [],
        versionsTotal: 1,
        gitRepo: null,
        versions: [expect.objectContaining({ version: '1.0.0', admission: expect.any(String), schemaChange: false, origin: null })],
      }),
    ]);
  });

  it('another team’s vertical, asked for through your own path, answers as one that does not exist — on every route that names a vertical', async () => {
    const { a, b } = await teams();
    for (const r of routesFor(b.vertical).filter((x) => x.name !== 'list-deployments')) {
      const theirs = await bytesOf(await req(r.method, inTeam(a, r.rest), { body: r.body }), b.vertical);
      const nobodys = routesFor('nobody/nothing').find((x) => x.name === r.name)!;
      const none = await bytesOf(await req(nobodys.method, inTeam(a, nobodys.rest), { body: nobodys.body }), 'nobody/nothing');
      expect(theirs.status, r.name).toBeGreaterThanOrEqual(400);
      expect(theirs, r.name).toEqual(none);
    }
    // Nothing reached the plane as an act, and B's vertical is still registered.
    expect(effects).toEqual([]);
    expect((await host.admin.listVerticals(staff)).map((v) => v.slug)).toContain('bravo/crm');
  });

  it('its own vertical, through its own path, is the positive twin on every route', async () => {
    const { a } = await teams();
    const expected: Record<string, number> = {
      'promote-deployment': 200,
      'create-preview': 201,
      'bind-preview-domain': 201,
      'review-scope-move': 404, // the install is not bound to this vertical (below), not the vertical not being ours
      'move-scopes': 404,
      'retire-scopes': 404,
    };
    for (const r of routesFor(a.vertical, undefined, a.versionId).filter((x) => x.name !== 'delete-deployment')) {
      const res = await req(r.method, inTeam(a, r.rest), { body: r.body });
      expect(res.status, `${r.name}: ${await res.clone().text()}`).toBe(expected[r.name] ?? 200);
    }
  });
});

describe('deployments: reads and the two writes', () => {
  it('promote through B’s path, with the cookie on A, promotes B’s vertical and no other — and answers 200 { promoted }', async () => {
    const { a, b } = await teams();
    const res = await req('POST', inTeam(b, `${slugPath(b.vertical)}/promote`), { cookieTeam: a.tenant, body: { channel: 'prod', versionId: 'v1' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ promoted: true });
    expect(effects).toEqual([`POST /verticals/${encodeURIComponent(b.vertical)}/channels/prod/promote`]);
  });

  it.each([
    ['a rollback refused while installs live in facets', FACET_SCOPES_NEED_CLASS_REASON, facetScopesWithoutClassRefusal({ inFacets: 2, unread: 0 })!],
    ['a promote refused while installs are in the object form', OBJECT_SCOPES_LEFT_REASON, objectScopesLeftRefusal({ installs: 2, copies: 0, unread: 0 })!],
    ['a promote refused while a delivery broker is in the object form', OBJECT_BROKERS_LEFT_REASON, objectBrokersLeftRefusal({ version: 'host', left: 1, unread: 0, unplaced: 0 })!],
  ])('%s answers 409 with the plane\'s sentence and its reason (Track B)', async (_name, reason, said) => {
    const { a } = await teams();
    planeAnswers = (method, path) =>
      method === 'POST' && path.endsWith('/channels/prod/promote')
        ? Response.json(
            { type: 'https://substrat.net/errors/conflict', title: 'Conflict', status: 409, code: 'conflict', detail: said, error: said, reason },
            { status: 409, headers: { 'content-type': 'application/problem+json' } },
          )
        : undefined;
    const res = await req('POST', inTeam(a, `${slugPath(a.vertical)}/promote`), { body: { channel: 'prod', versionId: 'v1' } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ detail: said, reason });
  });

  it('a promote refused after the serve names the installs it left behind, in the success toast\'s words, and stays a 409', async () => {
    const { a } = await teams();
    const said = 'promoted and served, but an app still on its own version was not moved onto the serving script: x. Promote again with the export-break acknowledgement to move it';
    const left = { scopeId: 'S9', reason: 'the copy its script serves holds only a mark; its data is not lost' };
    planeAnswers = (method, path) =>
      method === 'POST' && path.endsWith('/channels/prod/promote')
        ? Response.json(
            { type: 'https://substrat.net/errors/conflict', title: 'Conflict', status: 409, code: 'conflict', detail: said, error: said, installsNotMoved: [left], warnings: ['Sign-in moved.'] },
            { status: 409, headers: { 'content-type': 'application/problem+json' } },
          )
        : undefined;
    const res = await req('POST', inTeam(a, `${slugPath(a.vertical)}/promote`), { body: { channel: 'prod', versionId: 'v1' } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ detail: expect.stringContaining(`${said} ${notMovedSentence(left)} Sign-in moved.`) });
  });

  it('a listed vertical is not promoted or deleted self-serve, in its own team', async () => {
    const { a } = await teams();
    await host.admin.setVerticalListed(staff, a.vertical, true);
    const promote = await req('POST', inTeam(a, `${slugPath(a.vertical)}/promote`), { body: { channel: 'prod', versionId: 'v1' } });
    expect(promote.status).toBe(403);
    expect((await req('DELETE', inTeam(a, slugPath(a.vertical)))).status).toBe(403);
    expect(effects).toEqual([]);
  });

  it('delete through B’s path removes B’s vertical and not A’s — and answers 200 { removed }', async () => {
    const { a, b } = await teams();
    const res = await req('DELETE', inTeam(b, slugPath(b.vertical)), { cookieTeam: a.tenant });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ removed: true });
    const left = (await host.admin.listVerticals(staff)).map((v) => v.slug);
    expect(left).not.toContain('bravo/crm');
    expect(left).toContain('acme/hr');
  });

  it('a bad hours or a missing version is a 400 in a team the caller is in — the twin of the 404s above', async () => {
    const { a } = await teams();
    expect((await req('GET', inTeam(a, `${slugPath(a.vertical)}/traffic?hours=lots`))).status).toBe(400);
    // The window is a whole number of hours, 1 to 72: the schema says so, the client and the OpenAPI too.
    for (const hours of ['0', '-3', '1.5', '73', '500']) {
      expect((await req('GET', inTeam(a, `${slugPath(a.vertical)}/traffic?hours=${hours}`))).status, hours).toBe(400);
    }
    for (const hours of ['1', '72']) {
      expect((await req('GET', inTeam(a, `${slugPath(a.vertical)}/traffic?hours=${hours}`))).status, hours).toBe(200);
    }
    expect((await req('GET', inTeam(a, `${slugPath(a.vertical)}/promote-review`))).status).toBe(400);
    expect((await req('GET', inTeam(a, `${slugPath(a.vertical)}/channels/dev/history`))).status).toBe(400);
  });

  it('the reads answer their declared shapes', async () => {
    const { a } = await teams();
    const get = async (rest: string) => (await req('GET', inTeam(a, rest))).json();
    expect(await get(`${slugPath(a.vertical)}/channels/prod/history`)).toEqual([]);
    expect(await get(`${slugPath(a.vertical)}/failures`)).toEqual([]);
    expect(await get(`${slugPath(a.vertical)}/issues`)).toEqual([]);
    expect(await get(`${slugPath(a.vertical)}/releases`)).toMatchObject({
      releases: [expect.objectContaining({ version: '1.0.0', isProd: false, scopesPinned: 0 })],
      scopesTrackingProd: 0,
    });
    expect(await get(`${slugPath(a.vertical)}/traffic?hours=6`)).toMatchObject({
      buckets: expect.any(Array),
      markers: expect.any(Array),
      available: expect.any(Boolean),
    });
  });

  it('an open page asks for releases and traffic again and again; the telemetry backend is asked once a minute', async () => {
    const remembered = new Map<string, Response>();
    vi.stubGlobal('caches', { default: { match: async (key: string) => remembered.get(key)?.clone(), put: async (key: string, res: Response) => void remembered.set(key, res) } });
    try {
      const { a } = await teams();
      await host.admin.publishVersion(staff, { id: ulid(), verticalSlug: a.vertical, version: '1.1.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: 'acme-hr-1-1-0' });
      planeAnswers = (_method, path) => (path.startsWith('/observability/') ? Response.json([]) : undefined);
      const read = async (rest: string) => expect((await req('GET', inTeam(a, `${slugPath(a.vertical)}${rest}`))).status).toBe(200);
      for (let n = 0; n < 2; n++) {
        await read('/releases');
        await read('/traffic?hours=6');
      }
      const asked = (path: string) => planeCalls.filter((call) => call.startsWith(`GET ${path}`)).length;
      expect([asked('/observability/metrics?'), asked('/observability/metrics-series?')]).toEqual([1, 1]);
      // What was pushed and what went live is read every time.
      expect(asked(`/verticals/${encodeURIComponent(a.vertical)}/channels/prod/history`)).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the installs a vertical still backs', () => {
  /** An install bound to `slug`, active. */
  async function install(t: Team, slug: string, handle: string): Promise<ScopeId> {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t.tenant, scopeId: id, slug: handle, name: handle, vertical: slug });
    await host.admin.activateScope(staff, t.tenant, id);
    return id;
  }

  it('lists the team’s own installs; another team’s vertical, through this path, is unknown', async () => {
    const { a, b } = await teams();
    const mine = await install(a, a.vertical, 'hr');
    const theirs = await install(b, b.vertical, 'crm');
    const listed = (await (await req('GET', inTeam(a, `${slugPath(a.vertical)}/scopes`))).json()) as { live: number; scopes: Array<{ id: string }> };
    expect(listed.live).toBe(1);
    expect(listed.scopes.map((s) => s.id)).toEqual([mine]);
    expect(listed.scopes.map((s) => s.id)).not.toContain(theirs);
    expect((await req('GET', inTeam(a, `${slugPath(b.vertical)}/scopes`))).status).toBe(404);
  });

  it('an install of another team is not one of this vertical’s: review, move and retire refuse it as they refuse an unknown id, and it is left alone', async () => {
    const { a, b } = await teams();
    await install(a, a.vertical, 'hr');
    const theirs = await install(b, b.vertical, 'crm');
    await host.admin.registerVertical(staff, { slug: 'acme/other', name: 'other', source: 'cli', ownerTenant: a.tenant });
    const call = async (name: 'scopes/move-review' | 'scopes/move' | 'scopes/retire', id: string) =>
      bytesOf(
        await req('POST', inTeam(a, `${slugPath(a.vertical)}/${name}`), {
          body: name === 'scopes/retire' ? { scopeIds: [id], confirm: '1' } : { scopeIds: [id], target: 'acme/other' },
        }),
        id,
      );
    for (const name of ['scopes/move-review', 'scopes/move', 'scopes/retire'] as const) {
      const foreign = await call(name, theirs);
      const unknown = await call(name, ulid());
      expect(foreign.status, name).toBe(404);
      expect(foreign, name).toEqual(unknown);
    }
    expect(effects).toEqual([]);
    expect((await host.admin.getScopeRecord(staff, b.tenant, theirs))?.status).toBe('active');
  });

  it('a retire that includes a plugin, bound or not, archived or not, asks that its export was offered, and names it, before anything is taken down (D-84)', async () => {
    const { a } = await teams();
    const plugin = await install(a, a.vertical, 'hr');
    const ordinary = await install(a, a.vertical, 'sales');
    await host.admin.archiveScope(staff, a.tenant, plugin);
    // The plane lists it as a plugin with no host binding at all: the reading is the declared flag.
    planeAnswers = (method, path) => (method === 'GET' && path === `/tenants/${a.tenant}/plugin-hosts` ? Response.json({ plugins: [], installs: [plugin] }) : undefined);
    const retire = (body: object) => req('POST', inTeam(a, `${slugPath(a.vertical)}/scopes/retire`), { body });
    const refused = await retire({ scopeIds: [plugin, ordinary], confirm: '2' });
    // An install made elsewhere has no app page in this dashboard, so it cannot be exported from here, and the row says so.
    expect(await refused.json()).toMatchObject({
      retired: [],
      needsExport: [{ scopeId: plugin, name: expect.any(String), canExport: false }],
      failure: { scopeId: plugin, message: expect.stringMatching(/is a plugin.*no app page in this dashboard.*cannot be exported from here.*Nothing was retired/) },
    });
    // Nothing was touched, the ordinary install in the same list included.
    expect([(await host.admin.getScopeRecord(staff, a.tenant, plugin))?.status, (await host.admin.getScopeRecord(staff, a.tenant, ordinary))?.status]).toEqual(['archived', 'active']);
    expect(effects).toEqual([]);
    const done = await retire({ scopeIds: [plugin, ordinary], confirm: '2', exportOffered: true });
    expect(done.status).toBe(200);
    const answer = (await done.json()) as { retired: string[]; failure: unknown };
    expect(answer).not.toHaveProperty('needsExport');
    expect(answer.failure, JSON.stringify(answer)).toBeNull();
    expect([...answer.retired].sort()).toEqual([plugin, ordinary].sort());
    expect([(await host.admin.getScopeRecord(staff, a.tenant, plugin))?.status, (await host.admin.getScopeRecord(staff, a.tenant, ordinary))?.status]).toEqual(['reaped', 'reaped']);
  });

  it('a plugin the dashboard has an app page for is offered its export; one it has none for is not', async () => {
    const { a } = await teams();
    const withPage = await install(a, a.vertical, 'hr');
    const without = await install(a, a.vertical, 'sales');
    const owner = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: owner, roleKey: 'owner', node: { tenantId: a.tenant, scopeId: null } });
    await (await host.getScope(owner, a.tenant, a.dashScope)).invoke('dashboard/adopt-app', { appScopeId: withPage, verticalSlug: a.vertical, name: 'Hr', hostname: null });
    planeAnswers = (method, path) => (method === 'GET' && path === `/tenants/${a.tenant}/plugin-hosts` ? Response.json({ plugins: [], installs: [withPage, without] }) : undefined);
    const refused = await req('POST', inTeam(a, `${slugPath(a.vertical)}/scopes/retire`), { body: { scopeIds: [withPage, without], confirm: '2' } });
    const { needsExport, failure } = (await refused.json()) as { needsExport: Array<{ scopeId: string; name: string; canExport: boolean }>; failure: { message: string } };
    // Mixed: it neither promises every export nor says none can be made.
    const noPage = needsExport.find((p) => p.scopeId === without) as { name: string } | undefined;
    expect(failure.message).toContain(`${noPage?.name} has no app page in this dashboard and cannot be exported from here; export the others from their app pages first`);
    expect(failure.message).toContain('Nothing was retired');
    expect(failure.message).not.toMatch(/Export them from the app page first/);
    expect(Object.fromEntries(needsExport.map((p) => [p.scopeId, p.canExport]))).toEqual({ [withPage]: true, [without]: false });
    expect((await host.admin.getScopeRecord(staff, a.tenant, withPage))?.status).toBe('active');
  });

  it('moves the team’s own install onto another of the team’s verticals, and answers 200 { moved, refusal }', async () => {
    const { a, b } = await teams();
    const mine = await install(a, a.vertical, 'hr');
    await host.admin.registerVertical(staff, { slug: 'acme/other', name: 'other', source: 'cli', ownerTenant: a.tenant });
    // Through B's path with the cookie on A: nothing of A's moves, because B's vertical is B's.
    const wrong = await req('POST', inTeam(b, `${slugPath(b.vertical)}/scopes/move`), { cookieTeam: a.tenant, body: { scopeIds: [mine], target: 'acme/other' } });
    expect(wrong.status).toBe(404);
    expect(effects).toEqual([]);
    // A target that is not the path team's own is refused too.
    const foreignTarget = await req('POST', inTeam(a, `${slugPath(a.vertical)}/scopes/move`), { body: { scopeIds: [mine], target: b.vertical } });
    expect(foreignTarget.status).toBe(404);
    expect(effects).toEqual([]);

    const ok = await req('POST', inTeam(a, `${slugPath(a.vertical)}/scopes/move`), { body: { scopeIds: [mine], target: 'acme/other' } });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(await ok.json()).toEqual({ moved: [mine], refusal: null });
    expect(effects).toEqual([`POST /tenants/${a.tenant}/scopes/${mine}/rebind-vertical`]);
  });

  it('retire asks for the count typed before anything is read or changed', async () => {
    const { a } = await teams();
    const mine = await install(a, a.vertical, 'hr');
    const res = await req('POST', inTeam(a, `${slugPath(a.vertical)}/scopes/retire`), { body: { scopeIds: [mine], confirm: 'yes' } });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/type 1 to confirm/);
    expect((await host.admin.getScopeRecord(staff, a.tenant, mine))?.status).toBe('active');
  });

  it('a delete without a copy is re-checked for the typed phrase before anything is read or changed (#5537)', async () => {
    const { a } = await teams();
    const mine = await install(a, a.vertical, 'hr');
    const body = { scopeIds: [mine], confirm: '1', withoutCopy: { scopeId: mine, acknowledge: 'yes', reason: 'x' } };
    const res = await req('POST', inTeam(a, `${slugPath(a.vertical)}/scopes/retire`), { body });
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/type “delete without a copy”/);
    expect((await host.admin.getScopeRecord(staff, a.tenant, mine))?.status).toBe('active');
  });

  it('a viewer reads the installs and may not review, move or retire them', async () => {
    const { a } = await teams();
    const viewer = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: viewer, roleKey: 'viewer', node: { tenantId: a.tenant, scopeId: null } });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-viewer', principal: viewer, tenantId: a.tenant, scopeId: a.dashScope });
    signIn('sub-viewer');
    const mine = await install(a, a.vertical, 'hr');
    expect((await req('GET', inTeam(a, `${slugPath(a.vertical)}/scopes`), { sub: 'sub-viewer' })).status).toBe(200);
    for (const [name, body] of [
      ['move-review', { scopeIds: [mine], target: 'acme/other' }],
      ['move', { scopeIds: [mine], target: 'acme/other' }],
      ['retire', { scopeIds: [mine], confirm: '1' }],
    ] as const) {
      expect((await req('POST', inTeam(a, `${slugPath(a.vertical)}/scopes/${name}`), { sub: 'sub-viewer', body })).status, name).toBe(403);
    }
    expect(effects).toEqual([]);
  });
});

describe('previews', () => {
  it('with the cookie on A, B’s path creates, lists, reaps and domains B’s previews', async () => {
    const { a, b } = await teams();
    const slug = encodeURIComponent(b.vertical);
    const created = await req('POST', inTeam(b, `${slugPath(b.vertical)}/previews`), { cookieTeam: a.tenant, body: { tag: 'pr-1', versionId: 'v1' } });
    expect(created.status).toBe(201);
    // A reused tag is the same declared status, said in the body.
    expect(await created.json()).toMatchObject({ reused: true, url: 'https://h' });
    const listed = await req('GET', inTeam(b, `${slugPath(b.vertical)}/previews`), { cookieTeam: a.tenant });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual([expect.objectContaining({ tag: 'pr-1' })]);
    const reaped = await req('DELETE', inTeam(b, `${slugPath(b.vertical)}/previews/pr-1`), { cookieTeam: a.tenant });
    expect(await reaped.json()).toEqual({ deleted: 'pr-1' });
    const domain = await req('POST', inTeam(b, `${slugPath(b.vertical)}/previews/pr-1/domain`), { cookieTeam: a.tenant, body: { domain: 'CRM-Test.Example.com' } });
    expect(domain.status).toBe(201);
    expect(await domain.json()).toMatchObject({ hostname: 'crm-test.example.com', status: 'verifying' });
    expect(effects).toEqual([`POST /verticals/${slug}/previews`, `DELETE /verticals/${slug}/previews/pr-1`, 'POST /hostnames']);
  });

  it('a tag that is not a DNS label is a 400 before the vertical is looked up', async () => {
    const { a } = await teams();
    const res = await req('POST', inTeam(a, `${slugPath(a.vertical)}/previews`), { body: { tag: 'Not A Label', versionId: 'v1' } });
    expect(res.status).toBe(400);
    expect(effects).toEqual([]);
  });

  it.each(['x.substrat.run', 'X.Global.Substrat.run', 'x.platform.example', 'x.substrat.run.'])('a preview domain refuses %s (409), as an app does, and nothing is bound', async (domain) => {
    const { a } = await teams();
    env.PLATFORM_BASE_DOMAINS = 'platform.example';
    const res = await req('POST', inTeam(a, `${slugPath(a.vertical)}/previews/pr-1/domain`), { body: { domain } });
    expect(res.status).toBe(409);
    expect(effects).toEqual([]);
  });

  it('a preview domain needs the preview to exist under the team’s own vertical', async () => {
    const { a, b } = await teams();
    const res = await req('POST', inTeam(a, `${slugPath(b.vertical)}/previews/pr-1/domain`), { body: { domain: 'x.example.com' } });
    expect(res.status).toBe(404);
    expect(effects).toEqual([]);
  });
});

describe('a plane newer than this dashboard (version skew)', () => {
  it('a preview that was created answers 201 even when its login status is one this dashboard does not know', async () => {
    const { a } = await teams();
    planeAnswers = (method, path) =>
      method === 'POST' && /^\/verticals\/[^/]+\/previews$/.test(path)
        ? Response.json({
            scopeId: 'S',
            hostname: 'h',
            url: 'https://h',
            versionId: 'v1',
            reused: false,
            auth: { status: 'quarantined', callbackUrl: null, note: 'a state from a newer plane' },
          })
        : undefined;
    const res = await req('POST', inTeam(a, `${slugPath(a.vertical)}/previews`), { body: { tag: 'pr-1', versionId: 'v1' } });
    expect(res.status, await res.clone().text()).toBe(201);
    // The write happened, and the answer says what the plane said instead of reporting a failure.
    expect(await res.json()).toMatchObject({ reused: false, auth: { status: 'quarantined', note: 'a state from a newer plane' } });
    expect(effects).toEqual([`POST /verticals/${encodeURIComponent(a.vertical)}/previews`]);
  });

  it('retains individual and grouped deployments during a repository outage', async () => {
    const { a, b } = await teams();
    builder.mockRejectedValue(new Error('offline'));
    const repository = { state: 'unknown', kind: 'unknown' };
    const response = await req('GET', inTeam(a, '/deployments'));
    expect(await response.json()).toMatchObject([{ slug: a.vertical, repository }]);
    const grouped = await req('GET', '/api/workspaces/deployments');
    expect(await grouped.json()).toEqual(expect.arrayContaining([a, b].map((t) =>
      expect.objectContaining({ id: t.tenant, deployments: [expect.objectContaining({ slug: t.vertical, repository })] }))));
  });

  it.each(['', '?versions=2', '?versions=all'])('never joins team metadata to a scope project %s', async (query) => {
    const { a } = await teams();
    const slug = 'acme/scoped';
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: a.tenant, builtForScope: a.dashScope });
    builder.mockResolvedValueOnce(Response.json([{ slug, status: { state: 'artifacts', projectId: 'draft', branch: 'main' } }]));
    const response = await req('GET', inTeam(a, '/deployments' + query));
    expect(await response.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ slug, repository: { state: 'unknown', kind: 'unknown' } }),
    ]));
    expect(builder).toHaveBeenCalledTimes(1);
  });

  it('keeps listing when the older builder requires a slug', async () => {
    const { a } = await teams();
    builder.mockResolvedValueOnce(new Response('slug is required', { status: 400 }));
    const response = await req('GET', inTeam(a, '/deployments'));
    expect(await response.json()).toMatchObject([{ repository: { state: 'unknown', kind: 'unknown' } }]);
    expect(builder).toHaveBeenCalledTimes(1);
  });

  it('keeps a missing projection from an older plane distinct from no project', async () => {
    const { a } = await teams();
    planeAnswers = (_, path) => path === '/verticals' ? Response.json({
      deployments: true, nextCursor: null, entries: [{
        slug: a.vertical, ownerTenant: a.tenant, name: 'Demo', source: 'cli', listed: false,
        versions: [], channels: [], versionsTotal: 0, gitRepo: null,
      }],
    }) : undefined;
    const response = await req('GET', inTeam(a, '/deployments'));
    expect(await response.json()).toMatchObject([{ repository: { state: 'unknown', kind: 'unknown' } }]);
  });

  it('accepts a future repository kind without returning unrecognized fields', async () => {
    const { a } = await teams();
    planeAnswers = (_, path) => path === '/verticals' ? Response.json({
      deployments: true, nextCursor: null, entries: [{
        slug: a.vertical, ownerTenant: a.tenant, name: 'Demo', source: 'cli', listed: false,
        versions: [], channels: [], versionsTotal: 0, gitRepo: null,
        repository: { state: 'future', branch: 'published', remote: 'private' },
      }],
    }) : undefined;
    const response = await req('GET', inTeam(a, '/deployments'));
    expect(response.status).toBe(200);
    const [row] = await response.json() as Array<{ repository: unknown }>;
    expect(row!.repository).toEqual({ state: 'future', kind: 'future', branch: 'published' });
  });

  it.each(['', '?versions=2', '?versions=all'])('joins project metadata once per team page %s', async (query) => {
    const { a, b } = await teams();
    for (const slug of ['acme/connected', 'acme/legacy']) {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: a.tenant });
    }
    const hosted = { state: 'artifacts', projectId: 'one', branch: 'published' };
    const connected = { state: 'github', projectId: 'two', owner: 'acme', repo: 'demo', branch: 'main', directory: 'app' };
    builder.mockResolvedValueOnce(Response.json([
      { slug: a.vertical, status: { ...hosted, remote: 'private', authorization: 'private' } },
      { slug: 'acme/connected', status: connected },
      { slug: b.vertical, status: hosted },
    ]));
    const response = await req('GET', inTeam(a, '/deployments' + query));
    expect(response.status).toBe(200);
    const rows = await response.json() as Array<{ slug: string; repository: unknown }>;
    expect(Object.fromEntries(rows.map((r) => [r.slug, r.repository]))).toEqual({
      [a.vertical]: { ...hosted, kind: 'artifacts' },
      'acme/connected': { ...connected, kind: 'github' },
      'acme/legacy': { state: 'none', kind: 'none' },
    });
    expect(builder).toHaveBeenCalledTimes(1);
    const [request] = builder.mock.calls[0]!;
    expect(request.method).toBe('GET');
    expect(request.headers.get('x-substrat-tenant')).toBe(a.tenant);
    expect(request.url).toBe('https://builder/internal/project-repository?list=1');
    if (!query) expect(planeCalls.filter((call) => call.startsWith('GET'))).toHaveLength(1);
  });

  it('matches the old plane across sparse, numeric and full history and attributes each read', async () => {
    const { a } = await teams();
    const publish = async (version: string, digest: string) => {
      const id = ulid();
      const ref = 'app-' + id.toLowerCase();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: a.vertical, version, manifestDigest: 'm', permissionDigest: 'p',
        migrationDigest: digest === 'b' ? await migrationDigestOf({ doClasses: [], migrations: [] }) : digest,
        ...(digest === 'b' ? { manifestJson: JSON.stringify({ migrations: [] }) } : {}),
        deploymentRef: ref,
        ...(version === '1.2.0' ? { origin: { source: 'git' as const, gitRepo: 'acme/app' } } : {}),
      });
      return { id, ref };
    };
    const serving = await publish('1.1.0', 'a');
    await host.admin.admitVersion(staff, serving.id);
    await host.admin.setVerticalServing(staff, a.vertical, {
      ref: serving.ref, versionId: serving.id, doClasses: [], migrationTag: 'v1',
    });
    await publish('1.2.0', 'b');
    const promoted = await publish('1.3.0', 'b');
    await host.admin.admitVersion(staff, promoted.id);
    await host.admin.promoteVersion(staff, a.vertical, 'prod', promoted.id);
    await publish('1.4.0', 'c');
    const read = async (query: string) => {
      const res = await req('GET', inTeam(a, '/deployments' + query));
      expect(res.status, await res.clone().text()).toBe(200);
      return res.json();
    };
    const current = await read('');
    expect(current).toMatchObject([{
      slug: a.vertical, versionsTotal: 5, gitRepo: 'acme/app',
      versions: [{ version: '1.4.0' }, { id: promoted.id, schemaChange: false }, { id: serving.id }],
    }]);
    expect(planeCalls.filter((call) => call.startsWith('GET'))).toEqual([expect.stringContaining('deployments=1')]);
    const attributed = (await host.admin.accessLog(staff)).filter((row) => row.onBehalfOf);
    expect(attributed.map((row) => row.method).sort()).toEqual([
      'getVersion', 'getVersion', 'listChannels', ...Array(5).fill('listVersions'), 'listVerticals',
    ]);
    for (const query of ['', '?versions=1', '?versions=2', '?versions=all']) {
      legacyCatalog = false;
      const actual = await read(query);
      legacyCatalog = true;
      expect(actual).toEqual(await read(query));
    }
  });

  it('pages by UTF-8 bytes and requests fallback when a single deployment exceeds the budget', async () => {
    const a = await team('sub-a', 'acme/a');
    const publish = async (slug: string, version: string, length: number) => {
      await host.admin.publishVersion(staff, {
        id: ulid(), verticalSlug: slug, version, manifestDigest: 'm', permissionDigest: 'p',
        migrationDigest: 'g', deploymentRef: null, origin: { source: 'git', gitRepo: 'é'.repeat(length) },
      });
    };
    await host.admin.registerVertical(staff, { slug: 'acme/b', name: 'B', source: 'cli', ownerTenant: a.tenant });
    // The repo appears in the origin and the summary, so each row is just over half a MiB.
    await publish(a.vertical, '2.0.0', 140_000);
    await publish('acme/b', '2.0.0', 140_000);
    const page = (cursor: string) => host.admin.deploymentPage!(staff, a.tenant, cursor, 50);
    expect(await page('')).toMatchObject({ entries: [{ slug: a.vertical }], nextCursor: a.vertical });
    expect(await page(a.vertical)).toMatchObject({ entries: [{ slug: 'acme/b' }], nextCursor: null });
    const repositories = new Map([[a.vertical, { state: 'artifacts' as const, projectId: 'one', branch: 'é'.repeat(250_000) }]]);
    expect(await host.admin.deploymentPage!(staff, a.tenant, '', 50, repositories)).toBeNull();
    await publish(a.vertical, '3.0.0', 270_000);
    expect(await page('')).toBeNull();
  });

  it('counts the last slug twice only when it is also the continuation cursor', async () => {
    const a = await team('sub-a', 'acme/a');
    const slug = 'acme/' + 'b'.repeat(600 * 1024);
    await host.admin.registerVertical(staff, { slug, name: 'B', source: 'cli', ownerTenant: a.tenant });
    const page = () => host.admin.deploymentPage!(staff, a.tenant, a.vertical, 1);
    expect((await page())?.entries).toHaveLength(1);
    await host.admin.registerVertical(staff, { slug: 'acme/c', name: 'C', source: 'cli', ownerTenant: a.tenant });
    expect(await page()).toBeNull();
  });

  it('walks bounded deployment pages without losing or repeating an app with no pushes', async () => {
    const { a } = await teams();
    const slugs = [a.vertical];
    for (let i = 0; i < 50; i++) {
      const slug = 'acme/app' + i;
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: a.tenant });
      slugs.push(slug);
    }
    const res = await req('GET', inTeam(a, '/deployments'));
    const rows = await res.json() as { slug: string }[];
    expect(rows.map((row) => row.slug)).toEqual(slugs.sort());
    expect(rows[0]).toMatchObject({ versions: [], channels: [], versionsTotal: 0, gitRepo: null });
    expect(planeCalls.filter((call) => call.includes('deployments=1'))).toHaveLength(2);
  });

  it('defaults to newest plus served versions, retaining the newest git repo across history', async () => {
    const { a } = await teams();
    const publish = async (version: string, gitRepo?: string) => {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: a.vertical, version, manifestDigest: 'm', permissionDigest: 'p',
        migrationDigest: 'g', deploymentRef: 'app-' + id.toLowerCase(),
        ...(gitRepo ? { origin: { source: 'git' as const, gitRepo } } : {}),
      });
      return id;
    };
    const live = await publish('1.1.0', 'acme/old');
    await publish('1.2.0', 'acme/app');
    await publish('1.3.0');
    const read = async (query = '') => {
      const res = await req('GET', inTeam(a, '/deployments' + query));
      expect(res.status, await res.clone().text()).toBe(200);
      const [row] = await res.json() as Array<{ versions: { version: string }[] }>;
      expect(row).toMatchObject({ versionsTotal: 4, gitRepo: 'acme/app' });
      return row!.versions.map((v) => v.version);
    };
    expect(await read()).toEqual(['1.3.0']);
    expect(await read('?versions=2')).toEqual(['1.3.0', '1.2.0']);
    await host.admin.admitVersion(staff, live);
    await host.admin.promoteVersion(staff, a.vertical, 'prod', live);
    expect(await read()).toEqual(['1.3.0', '1.1.0']);
    expect(await read('?versions=all')).toEqual(['1.3.0', '1.2.0', '1.1.0', '1.0.0']);
  });

  it('the promote review still opens: a registry or SQL read the dashboard cannot parse reads as "cannot show", and whom it breaks is listed as the plane named them', async () => {
    const { a } = await teams();
    const unknownRegistry = { permissions: [], roles: [{ key: 'owner', permissions: [], source: 'vertical', holder: 'a-holder-from-the-future' }], entityGrants: [] };
    planeAnswers = (method, path) => {
      if (method !== 'GET') return undefined;
      if (/^\/verticals\/[^/]+\/channels$/.test(path)) return Response.json({ entries: [{ channel: 'prod', versionId: 'v1' }], nextCursor: null });
      if (/\/versions\/[^/]+\/registry$/.test(path)) return Response.json({ registry: unknownRegistry });
      if (/\/versions\/[^/]+\/migrations$/.test(path))
        return Response.json({
          migrations: { baseline: 'from-the-future', added: [], changed: [], total: 0, truncated: false },
          review: { base: 'v1', digest: 'a'.repeat(64) },
        });
      if (/\/channels\/prod\/promote-impact$/.test(path))
        return Response.json({
          affected: [{ tenantId: 'not-a-ulid', scopeId: 'also-not', vertical: 'other/app', version: null, type: 'a.thing-from-the-future', schemaVersion: 2, incoming: null }],
          otherTenants: 1,
        });
      return undefined;
    };
    const res = await req('GET', inTeam(a, `${slugPath(a.vertical)}/promote-review?versionId=v2`));
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    // "Cannot diff" is the answer that makes the dialog ask for an acknowledgement; never "no change".
    expect(body).toMatchObject({
      serving: { versionId: 'v1' },
      incoming: { versionId: 'v2' },
      servingRegistry: null,
      incomingRegistry: null,
      migrations: null,
      review: { base: 'v1', digest: 'a'.repeat(64) },
      exportBreaks: { affected: [expect.objectContaining({ vertical: 'other/app', type: 'a.thing-from-the-future' })], otherTenants: 1 },
    });
  });
});

describe('a plane newer than this dashboard: the Move review and the preview domain', () => {
  const digest = 'a'.repeat(64);

  it('the Move review still opens: a SQL diff the dashboard cannot parse reads as "cannot show", a binding with a field it does not know keeps its base and digest', async () => {
    const { a } = await teams();
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: a.tenant, scopeId: id, slug: 'hr', name: 'hr', vertical: a.vertical });
    await host.admin.activateScope(staff, a.tenant, id);
    await host.admin.registerVertical(staff, { slug: 'acme/other', name: 'other', source: 'cli', ownerTenant: a.tenant });
    planeAnswers = (method, path) =>
      method === 'GET' && path === `/tenants/${a.tenant}/scopes/${id}/rebind-review`
        ? Response.json({
            base: { vertical: a.vertical, versionId: 'v1' },
            target: { vertical: 'acme/other', versionId: 'v2' },
            digestsMatch: false,
            migrations: { baseline: 'from-the-future', added: [], changed: [], total: 0, truncated: false },
            migrationsWithheld: false,
            review: { base: 'v1', digest, scheme: 2 },
          })
        : undefined;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await req('POST', inTeam(a, `${slugPath(a.vertical)}/scopes/move-review`), { body: { scopeIds: [id], target: 'acme/other' } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({
      scopes: [expect.objectContaining({ scopeId: id, digestsMatch: false, migrations: null, migrationsWithheld: false, review: { base: 'v1', digest } })],
    });
    // The drift is visible to an operator: the field, never the value the plane sent.
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ event: 'dashboard.output-drift', field: 'moveReview.migrations', paths: ['baseline'] });
    expect(lines[0]).not.toContain('from-the-future');
    warn.mockRestore();
  });

  it('the promote review accepts a binding with a field it does not know, keeping the plane’s base and digest', async () => {
    const { a } = await teams();
    planeAnswers = (method, path) => {
      if (method !== 'GET') return undefined;
      if (/^\/verticals\/[^/]+\/channels$/.test(path)) return Response.json({ entries: [{ channel: 'prod', versionId: 'v1' }], nextCursor: null });
      if (/\/versions\/[^/]+\/registry$/.test(path)) return Response.json({ registry: null });
      if (/\/versions\/[^/]+\/migrations$/.test(path)) return Response.json({ migrations: null, review: { base: 'v1', digest, scheme: 2 } });
      if (/\/channels\/prod\/promote-impact$/.test(path)) return Response.json({ affected: [] });
      return undefined;
    };
    const res = await req('GET', inTeam(a, `${slugPath(a.vertical)}/promote-review?versionId=v2`));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(((await res.json()) as { review: unknown }).review).toEqual({ base: 'v1', digest });
  });

  it('a preview domain answers 201 when a validation record carries no status key, as the contract’s own record may', async () => {
    const { a } = await teams();
    planeAnswers = (method, path) =>
      method === 'POST' && path === '/hostnames'
        ? Response.json({
            hostname: 'crm-test.example.com',
            scopeId: 'S',
            surface: 'app',
            status: 'verifying',
            canonical: false,
            createdAt: '2026-10-18T00:00:00.000Z',
            validationRecords: [{ type: 'txt', name: '_cf.crm-test.example.com', value: 'token' }],
          })
        : undefined;
    const res = await req('POST', inTeam(a, `${slugPath(a.vertical)}/previews/pr-1/domain`), { body: { domain: 'crm-test.example.com' } });
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await res.json()).toMatchObject({ validationRecords: [{ type: 'txt', name: '_cf.crm-test.example.com', value: 'token' }] });
  });
});

describe('rows that contracts already define are picked from it, not retyped', () => {
  it('a failure row and a channel-history row are the contract’s own fields', () => {
    // A copy would not follow a field contracts widens, and the route would start refusing its own rows.
    for (const [key, schema] of Object.entries(deployFailureRow.shape)) {
      expect(schema, `failure.${key}`).toBe(opsFailureEntry.shape[key as keyof typeof opsFailureEntry.shape]);
    }
    for (const [key, schema] of Object.entries(channelHistoryRow.shape)) {
      expect(schema, `history.${key}`).toBe(channelHistoryEntry.shape[key as keyof typeof channelHistoryEntry.shape]);
    }
  });
});

describe('the removed cookie paths are not left behind in the worker', () => {
  it('names /api/deployments nowhere — no handler, no comment pointing at one', () => {
    const source = readFileSync(new URL('../src/worker.ts', import.meta.url), 'utf8');
    expect(source.match(/\/api\/deployments/g)).toBeNull();
  });
});
