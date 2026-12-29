import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { MASKED_RESTORE_REFUSAL, PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, problemDetail, problemForStatus, scopeId, substratError, tenantId, toProblem } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { installReviewDigest, installReviewFactsOf } from '@substrat-run/control-plane-api';

const shared = vi.hoisted(() => ({ host: null as unknown }));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {}, defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper', ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor() {
      const target = shared.host as object;
      return new Proxy(target, { get(t, key) {
        if (key === 'registerModule' || key === 'registerExecutor') return () => undefined;
        const value = Reflect.get(t, key) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(t) : value;
      } });
    }
  },
}));
vi.mock('@substrat-run/oidc-rp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@substrat-run/oidc-rp')>()),
  mountOidcRoutes: () => undefined,
  verifySession: async (_env: unknown, token: string | undefined) => token ? { id: token } : null,
}));

const { default: app } = (await import(/* @vite-ignore */ '../src/worker.js')) as {
  default: { request(path: string, init: RequestInit, env: unknown, ctx?: unknown): Response | Promise<Response> };
};

const staff = platformActorId.parse(ulid());
const team = [tenantId.parse(ulid()), tenantId.parse(ulid())] as const;
const appScope = [scopeId.parse(ulid()), scopeId.parse(ulid())] as const;
const version = ulid();
let dir: string;
let host: SqliteScopeHost;
let planeCalls: string[];
let restoreBodies: unknown[];
let reviewOfVersion = 'v2';
let reviewOutage = false;
let reviewRefusal: { status: number; body: unknown } | null = null;
let adoptBodies: unknown[];
let env: Record<string, unknown>;
const store = { binding: 'GRAPH', driver: 'counter', tables: [{
  name: 'held', ddl: 'CREATE TABLE held (id TEXT)', columns: ['id'], rows: [['saved']],
}] };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-app-lifecycle-team-'));
  host = new SqliteScopeHost({ dir });
  shared.host = host;
  for (const module of MODULES) host.registerModule(module);
  await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
  for (const [i, id] of team.entries()) {
    const dashboardScope = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: id, scopeId: dashboardScope, owner, slug: `team-${i}`, name: `Team ${i}` });
    await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'owner', principal: owner, tenantId: id, scopeId: dashboardScope });
    for (const role of ['admin', 'member', 'viewer'] as const) {
      const principal = principalId.parse(ulid());
      const roleKey = role === 'viewer' && i === 1 ? 'admin' : role;
      await host.admin.assignRole(staff, { principalId: principal, roleKey, node: { tenantId: id, scopeId: null } });
      await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: role, principal, tenantId: id, scopeId: dashboardScope });
    }
    await (await host.getScope(node.principal, node.tenantId, node.scopeId)).invoke('dashboard/provision-app', {
      appScopeId: appScope[i]!, verticalSlug: 'acme/widgets', name: `App ${i}`,
    });
  }
  const outsiderScope = (await host.admin.listScopes(staff)).find((s) => s.tenantId === team[1] && s.id !== appScope[1])!.id;
  const outsider = principalId.parse(ulid());
  await host.admin.assignRole(staff, { principalId: outsider, roleKey: 'admin', node: { tenantId: team[1], scopeId: null } });
  await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'outsider', principal: outsider, tenantId: team[1], scopeId: outsiderScope });
  planeCalls = [];
  restoreBodies = [];
  adoptBodies = [];
  env = {
    SCOPE: {}, CONTROL_PLANE: {}, SESSION_SECRET: 'test-session-secret', CP_SERVICE_TOKEN: 'test-service-token',
    CONTROL_PLANE_SVC: { fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname.replace(/^\/api/, '');
      planeCalls.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/tenant-tokens') return Response.json({ token: 'tenant-token' });
      if (path.includes('/verticals/')) {
        if (path.includes('/channels')) return Response.json({ entries: [{ channel: 'prod', versionId: version }], nextCursor: null });
        if (path.includes('/versions')) return Response.json({ entries: [{ id: version, version: '1.0.0', admission: 'admitted', admissionNote: null, deploymentRef: null, createdAt: '2026-10-01T00:00:00Z' }], nextCursor: null });
      }
      if (path.endsWith('/bookmarks')) return Response.json([{ bookmark: 'before', takenAt: '2026-10-01T00:00:00Z', pending: [] }]);
      if (path.endsWith('/migrations')) return Response.json([]);
      if (path.endsWith('/export')) return Response.json({ tenantId: team[0], scopeId: appScope[0], capturedAt: '2026-10-01T00:00:00Z', masked: true, tables: [{ name: 't', ddl: 'CREATE TABLE t (x)', columns: ['x'], rows: [] }], stores: [store] });
      if (path.endsWith('/snapshots')) return Response.json({ id: scopeId.parse(ulid()) }, { status: 201 });
      if (path.endsWith('/restore')) {
        restoreBodies.push(JSON.parse(String(init?.body)));
        return Response.json({ restored: appScope[0], tables: 1 });
      }
      if (path.endsWith('/rewind')) return Response.json({ rewindingTo: 'before' });
      // K-65 (#3539 part 3): an install on major 1 of a vertical that has released major 2.
      if (path.endsWith('/release-notice')) {
        return Response.json({
          vertical: 'acme/widgets', running: { versionId: version, version: '1.0.0', major: 1 }, update: null,
          newerMajor: { versionId: 'v2', version: '2.0.0', major: 2, endsAt: '2027-03-01T00:00:00.000Z' },
        });
      }
      // D-84 (#3614): the plane's install review, made by its own functions over a stored manifest.
      if (path.endsWith('/install-review')) {
        if (reviewOutage) return new Response('down', { status: 503 });
        if (reviewRefusal) return Response.json(reviewRefusal.body, { status: reviewRefusal.status });
        const manifestJson = JSON.stringify({
          registry: { permissions: [], roles: [{ key: 'member', permissions: ['note:read', 'note:write'], source: 'vertical' }] },
          ownerGrants: ['note:read'], outbound: ['files.example.com'], calls: ['todo'], dependencies: [{ app: 'todo' }],
          connectors: [{ provider: 'acme.calendar', label: 'Calendar', description: 'd', fields: [{ key: 'url', label: 'URL', secret: false }], grants: [], events: [], sweeps: false, binds: false, dispatches: false }],
        });
        const facts = installReviewFactsOf({ vertical: 'acme/widgets', versionId: reviewOfVersion, version: '2.0.0', manifestJson, migrations: [] });
        const { versionId, version: label, major, migrations, ...rest } = facts;
        return Response.json({
          vertical: 'acme/widgets', version: { versionId, version: label, major }, ...rest, migrations: migrations ?? [], migrationsWithheld: false,
          review: { versionId, digest: await installReviewDigest('acme/widgets', facts) },
        });
      }
      if (path.endsWith('/adopt-major')) {
        adoptBodies.push(JSON.parse(String(init?.body)));
        return Response.json({ moved: appScope[0], major: 2, versionId: 'v2', servingRef: 'widgets_m2', snapshot: 'snap' });
      }
      if (path.endsWith('/version')) return Response.json({});
      if (path.includes('/binding-impact')) return Response.json({ affected: [] });
      if (path.endsWith(`/scopes/${appScope[0]}`)) return Response.json({ verticalVersionId: version });
      if (path.endsWith(`/scopes/${appScope[1]}`)) return Response.json({ verticalVersionId: version });
      return Response.json({ entries: [], nextCursor: null });
    } },
  };
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => { planeCalls.length = 0; restoreBodies.length = 0; adoptBodies.length = 0; });

const send = (as: 'owner' | 'admin' | 'member' | 'viewer', method: string, path: string, body?: unknown) => app.request(path, {
  method,
  headers: { cookie: `sb_session=${as}; sb_team=${team[1]}`, 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}, env, { waitUntil: () => undefined, passThroughOnException: () => undefined });
const path = (suffix: string) => `/api/teams/${team[0]}/apps/${appScope[0]}/${suffix}`;

it('keeps a dump store through export and restore route parsing', async () => {
  const exported = await send('owner', 'GET', path('export'));
  expect(exported.status).toBe(200);
  const dump = await exported.json() as { tables: unknown[]; stores: unknown[] };
  expect(dump.stores).toEqual([store]);
  const restored = await send('owner', 'POST', path('restore'), { tables: dump.tables, stores: dump.stores });
  expect(restored.status).toBe(200);
  expect(restoreBodies).toHaveLength(1);
  expect(restoreBodies[0]).toMatchObject({ stores: [store] });
});

it('passes a file’s word on masking through the restore route: a masked one is refused, the other word reaches the plane', async () => {
  const tables = [{ name: 't', ddl: 'CREATE TABLE t (x)', columns: ['x'], rows: [] }];
  const refused = await send('owner', 'POST', path('restore'), { tables, masked: true });
  expect(refused.status).toBe(400);
  expect(problemDetail(await refused.json())).toBe(MASKED_RESTORE_REFUSAL);
  expect(restoreBodies).toEqual([]);
  expect(planeCalls.filter((call) => call.endsWith('/snapshots'))).toEqual([]);

  expect((await send('owner', 'POST', path('restore'), { tables, masked: false })).status).toBe(200);
  expect(restoreBodies).toEqual([expect.objectContaining({ masked: false })]);
});

it('keeps lifecycle reads and writes on the path team after another tab switches the cookie', async () => {
  expect((await send('owner', 'GET', path('bookmarks'))).status).toBe(200);
  expect((await send('owner', 'GET', path('migrations'))).status).toBe(200);
  expect((await send('owner', 'GET', path('release-comparison'))).status).toBe(200);
  expect((await send('owner', 'GET', path('export'))).status).toBe(200);
  expect((await send('owner', 'POST', path('update'), {})).status).toBe(200);
  expect((await send('owner', 'POST', path('bind'), { versionId: version })).status).toBe(200);
  expect((await send('owner', 'POST', path('rewind'), { bookmark: 'before' })).status).toBe(200);
  expect((await send('owner', 'POST', path('restore'), { tables: [{ name: 't', ddl: 'CREATE TABLE t (x)', columns: ['x'], rows: [] }] })).status).toBe(200);
  expect(planeCalls.some((call) => call.includes(`/tenants/${team[0]}/scopes/${appScope[0]}`))).toBe(true);
  expect(planeCalls.every((call) => !call.includes(`/tenants/${team[1]}/scopes/${appScope[1]}`))).toBe(true);

  const before = planeCalls.length;
  expect((await send('owner', 'GET', `/api/teams/${team[0]}/apps/${appScope[1]}/bookmarks`)).status).toBe(404);
  expect((await send('owner', 'POST', `/api/teams/${tenantId.parse(ulid())}/apps/${appScope[0]}/rewind`, { bookmark: 'before' })).status).toBe(404);
  expect(planeCalls).toHaveLength(before);
  for (const suffix of ['bookmarks', 'migrations', 'release-comparison', 'export']) {
    expect((await send('owner', 'GET', `/api/apps/${appScope[0]}/${suffix}`)).status).toBe(404);
  }
  for (const suffix of ['update', 'bind', 'rewind', 'restore']) {
    expect((await send('owner', 'POST', `/api/apps/${appScope[0]}/${suffix}`, {})).status).toBe(404);
  }
});

it('refuses a viewer bind before asking the plane for impact or binding', async () => {
  const before = planeCalls.length;
  const response = await send('viewer', 'POST', path('bind'), { versionId: version });
  expect(response.status).toBe(403);
  expect(problemDetail(await response.json())).toBe('permission denied: dashboard:provision-app');
  expect(planeCalls).toHaveLength(before);
  // The same person is an admin in the cookie team: that role applies only to its own path.
  expect((await send('viewer', 'POST', `/api/teams/${team[1]}/apps/${appScope[1]}/bind`, { versionId: version })).status).toBe(200);
});

it('refuses a viewer update even when the app already runs prod', async () => {
  const before = planeCalls.length;
  const response = await send('viewer', 'POST', path('update'), {});
  expect(response.status).toBe(403);
  expect(problemDetail(await response.json())).toBe('permission denied: dashboard:provision-app');
  expect(planeCalls).toHaveLength(before);
  expect((await send('viewer', 'POST', `/api/teams/${team[1]}/apps/${appScope[1]}/update`, {})).status).toBe(200);
});

it('keeps the rewind and restore gates in the path team', async () => {
  const before = planeCalls.length;
  const rewind = await send('viewer', 'POST', path('rewind'), { bookmark: 'before' });
  expect(rewind.status).toBe(403);
  expect(problemDetail(await rewind.json())).toBe('permission denied: dashboard:provision-app');
  const restore = await send('viewer', 'POST', path('restore'), {
    tables: [{ name: 't', ddl: 'CREATE TABLE t (x)', columns: ['x'], rows: [] }],
  });
  expect(restore.status).toBe(403);
  expect(problemDetail(await restore.json())).toBe('permission denied: dashboard:restore-app-data');
  expect(planeCalls).toHaveLength(before);
});

it('lets app managers update and bind through the path team', async () => {
  for (const as of ['admin', 'member'] as const) {
    expect((await send(as, 'POST', path('update'), {})).status).toBe(200);
    expect((await send(as, 'POST', path('bind'), { versionId: version })).status).toBe(200);
  }
});

it('tells an app about a newer major, and moves it only for an app manager, to the major chosen (K-65, #3539 part 3)', async () => {
  const notice = await send('viewer', 'GET', path('release-notice'));
  expect(notice.status).toBe(200);
  expect(await notice.json()).toMatchObject({ newerMajor: { major: 2, version: '2.0.0' }, update: null });

  const before = planeCalls.length;
  const refused = await send('viewer', 'POST', path('move-major'), { major: 2, review: { versionId: 'v2', digest: 'x' } });
  expect(refused.status).toBe(403);
  expect(problemDetail(await refused.json())).toBe('permission denied: dashboard:provision-app');
  expect(planeCalls).toHaveLength(before);

  reviewOfVersion = 'v2';
  const { review } = (await (await send('member', 'GET', path('move-review'))).json()) as { review: { versionId: string; digest: string } };
  const moved = await send('member', 'POST', path('move-major'), { major: 2, review: { versionId: review.versionId, digest: review.digest } });
  expect(moved.status, await moved.clone().text()).toBe(200);
  expect(await moved.json()).toEqual({ major: 2, version: '2.0.0', snapshot: 'snap', alreadyOnMajor: false });
  // The control plane is handed the review the move was made on, to judge on its own rows.
  expect(adoptBodies).toEqual([{ major: 2, review: { versionId: 'v2', digest: review.digest } }]);
  expect(planeCalls.filter((c) => c.includes('/adopt-major'))).toEqual([`POST /tenants/${team[0]}/scopes/${appScope[0]}/adopt-major`]);
});

it('shows the install review of the newer major, and only when it is the review of that very version (D-84, #3614)', async () => {
  reviewOfVersion = 'v2';
  const shown = await send('viewer', 'GET', path('move-review'));
  expect(shown.status, await shown.clone().text()).toBe(200);
  expect(await shown.json()).toEqual({
    review: {
      version: '2.0.0', major: 2, digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      // The permission half is `PERMISSIONS.md`'s own table (`review-permissions.test.ts`).
      permissionsMd: expect.stringContaining('| `member` | `note:read`, `note:write` |'),  ownerGrants: [{ key: 'note:read', description: null }],
      outbound: ['files.example.com'], connectors: [{ name: 'Calendar', description: 'd', asks: ['URL'], readable: [], typedHost: false, detail: 'Calendar (acme.calendar) — asks for URL' }], publicReadMaxBytes: null,
      apps: [{ app: 'todo', people: false }], migrations: 0,
      versionId: 'v2', registry: [], dependencies: expect.any(Array), contracts: [], unreadable: [],
    },
  });
  // A review of another version is not shown as this one's.
  reviewOfVersion = 'v3';
  expect(await (await send('viewer', 'GET', path('move-review'))).json()).toEqual({ review: null });
  reviewOfVersion = 'v2';
});

// D-84 (#3614): a move binds the version whose review was shown, and the route needs that review.
it('refuses a move without a review, one on another version or digest, and one with no review to read, moving nothing', async () => {
  reviewOfVersion = 'v2';
  const { review } = (await (await send('member', 'GET', path('move-review'))).json()) as { review: { versionId: string; digest: string } };
  const before = planeCalls.filter((c) => c.includes('/adopt-major')).length;

  // The route itself asks for the review.
  expect((await send('member', 'POST', path('move-major'), { major: 2 })).status).toBe(400);
  // A release published since: what the plane reviews now is another version, or the same one with other rows.
  for (const reviewed of [{ versionId: 'v1', digest: review.digest }, { versionId: review.versionId, digest: '0'.repeat(64) }]) {
    const stale = await send('member', 'POST', path('move-major'), { major: 2, review: reviewed });
    expect(stale.status).toBe(409);
    expect(problemDetail(await stale.json())).toContain('a newer version was published since the review was read');
  }
  // No review of that version to read (the plane holds another's): no move, whatever the body says.
  reviewOfVersion = 'v3';
  const none = await send('member', 'POST', path('move-major'), { major: 2, review: { versionId: review.versionId, digest: review.digest } });
  expect(none.status).toBe(409);
  expect(problemDetail(await none.json())).toContain('cannot be read');
  reviewOfVersion = 'v2';
  expect(planeCalls.filter((c) => c.includes('/adopt-major')).length).toBe(before);
});

it('gives the install form its review to a member of the team alone (#3614)', async () => {
  const review = (cookie: string | null) => app.request(`/api/teams/${team[0]}/install/review?verticalSlug=acme%2Fwidgets`, {
    headers: cookie === null ? {} : { cookie },
  }, env, { waitUntil: () => undefined, passThroughOnException: () => undefined });
  const asked = () => planeCalls.filter((c) => c.endsWith('/install-review'));

  expect((await review(null)).status).toBe(401);
  // An admin of the other team, with that team in the cookie or this one named in it.
  for (const cookieTeam of [team[1], team[0]]) {
    expect((await review(`sb_session=outsider; sb_team=${cookieTeam}`)).status).toBe(404);
  }
  expect(asked()).toEqual([]);

  const member = await review(`sb_session=member; sb_team=${team[1]}`);
  expect(member.status, await member.clone().text()).toBe(200);
  expect(asked()).toEqual([`GET /tenants/${team[0]}/install-review`]);

  // The plane's two refusals, in the bodies it sends them: nothing to review is an empty answer, and an
  // app the team may not read, which the plane answers as it does an unknown one, stays a 404.
  try {
    reviewRefusal = { status: 409, body: problemForStatus(409, 'no version an install would bind yet') };
    const unserved = await review(`sb_session=member; sb_team=${team[1]}`);
    expect(await unserved.json()).toEqual({ review: null });
    reviewRefusal = { status: 404, body: toProblem(substratError('not_found', 'not found')) };
    expect((await review(`sb_session=member; sb_team=${team[1]}`)).status).toBe(404);
  } finally {
    reviewRefusal = null;
  }
});

// An outage of the plane's review read is an outage, not "no review": it is not told as an empty answer.
it('lets an outage of the review read through, instead of answering no review or a refusal to move', async () => {
  reviewOfVersion = 'v2';
  reviewOutage = true;
  try {
    const shown = await send('viewer', 'GET', path('move-review'));
    expect(shown.status).toBeGreaterThanOrEqual(500);
    const moved = await send('member', 'POST', path('move-major'), { major: 2, review: { versionId: 'v2', digest: 'x' } });
    expect(moved.status).toBeGreaterThanOrEqual(500);
  } finally {
    reviewOutage = false;
  }
});
