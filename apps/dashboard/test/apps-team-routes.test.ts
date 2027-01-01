import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { migrationDigestOf, PLATFORM_IDENTITY_PROVIDER, orgId as orgIdSchema, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { APP_EVENT_KINDS } from '../src/app-event-kinds.js';
import { dashboardMigrations } from '../src/module.js';
import { dashboardRoutes } from '../src/routes.js';
import { exposedReads } from '../src/ask.js';
import { patchRows, rewrittenPlane, SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * The Apps read routes, declared under `/api/teams/:teamId` (#2170).
 *
 * App reads resolve the path team; their cookie routes have been removed.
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

// Named through a variable: `tsconfig.json` excludes `src/worker.ts` (see findings-role-gate).
const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown, ctx?: unknown): Response | Promise<Response> };
};

const PROVIDER = PLATFORM_IDENTITY_PROVIDER;
const staff = platformActorId.parse(ulid());

describe('the Apps read routes take their team from the path (#2170)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const second = tenantId.parse(ulid());
  const stranger = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const secondDash = scopeId.parse(ulid());
  /** Three apps in `tenant` (oldest first) and one in `second`. */
  const apps = [scopeId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
  const secondApp = scopeId.parse(ulid());
  /** The owner's handle on `tenant`'s dashboard scope — where an operation records an app's event. */
  let dash: Awaited<ReturnType<SqliteScopeHost['getScope']>>;
  let planeCalls: string[];
  /** What the list route hands `waitUntil` (the MCP and places reconcile passes) — settled before the host closes. */
  let background: Promise<unknown>[];
  let env: Record<string, unknown>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-apps-team-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    planeCalls = [];
    background = [];

    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    await host.admin.createTenant(staff, { id: stranger, slug: 'stranger', name: 'Stranger' });
    // The owner is in two teams, each with its own dashboard scope and its own apps.
    for (const [t, scope, slug, own] of [
      [tenant, dashScope, 'first', apps],
      [second, secondDash, 'second', [secondApp]],
    ] as const) {
      const p = principalId.parse(ulid());
      const node = await provisionDashboard(host, { tenantId: t, scopeId: scope, owner: p, slug, name: slug });
      await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-owner', principal: p, tenantId: t, scopeId: scope });
      const scopeHandle = await host.getScope(node.principal, node.tenantId, node.scopeId);
      if (t === tenant) dash = scopeHandle;
      for (const appScopeId of own) {
        await scopeHandle.invoke('dashboard/provision-app', { appScopeId, verticalSlug: 'acme/widgets', name: `${slug}-${appScopeId.slice(-4)}` });
      }
    }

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
          planeCalls.push(`${init?.method ?? 'GET'} ${path}`);
          return plane.request(path, init);
        },
      },
    };
  });

  afterEach(async () => {
    await Promise.allSettled(background);
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The owner's request, with whichever team the shared cookie happens to pin. */
  const get = (path: string, cookieTeam?: string) =>
    app.request(
      path,
      { headers: { cookie: `sb_session=sub-owner${cookieTeam ? `; sb_team=${cookieTeam}` : ''}` } },
      env,
      { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined },
    );
  const json = async (res: Response) => {
    expect(res.status).toBe(200);
    return (await res.json()) as { entries: Array<Record<string, unknown>>; nextCursor: string | null };
  };

  it('a caller in two teams lists the apps of the team the path names, whatever the cookie pins', async () => {
    const mine = await json(await get(`/api/teams/${tenant}/apps`, second));
    expect(mine.entries.map((a) => a.app_scope_id).sort()).toEqual([...apps].sort());
    const theirs = await json(await get(`/api/teams/${second}/apps`, tenant));
    expect(theirs.entries.map((a) => a.app_scope_id)).toEqual([secondApp]);
  });

  it.each(['directory', 'provision', 'activate', 'identity', 'retry'])(
    'preserves a CLI-completed home after a dashboard failure (%s)',
    async (scenario) => {
      const slug = 'first/desk';
      const id = scopeId.parse(ulid());
      const version = ulid();
      await host.admin.registerVertical(staff, { slug, name: 'Desk', source: 'cli', ownerTenant: tenant });
      await host.admin.publishVersion(staff, {
        id: version, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p',
        migrationDigest: 'g', deploymentRef: null, manifestJson: '{}',
      });
      await host.admin.admitVersion(staff, version);
      await host.admin.promoteVersion(staff, slug, 'prod', version);
      await dash.invoke('dashboard/provision-app', { appScopeId: id, verticalSlug: slug, name: 'Desk' });
      const step = scenario === 'retry' ? 'activate' : scenario;
      await dash.invoke('dashboard/record-install-step', { appScopeId: id, step, seq: 1, status: 'failed', error: 'interrupted' });
      await dash.invoke('dashboard/mark-app-failed', { appScopeId: id, reason: 'interrupted' });
      await host.provisionScope(staff, { tenantId: tenant, scopeId: id, vertical: slug, name: 'Desk' });
      await host.admin.activateScope(staff, tenant, id);
      if (scenario === 'identity') {
        await host.admin.bindScopeVersion(staff, tenant, id, version);
      } else {
        const cli = tenantPlane(host, staff, {
          authenticateBuilder: async () => ({ actor: staff, tenantId: tenant, tenantSlug: 'first', person: { id: 'sub-owner', verifiedEmail: 'owner@example.test' } }),
          appManagement: { allowed: async () => true },
        });
        const res = await cli.request(`/tenants/${tenant}/installs`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ vertical: slug }),
        });
        expect(res.status, await res.clone().text()).toBe(201);
        expect(await res.json()).toMatchObject({ app_scope_id: id });
      }
      if (scenario === 'retry') {
        const retry = () => app.request(`/api/teams/${tenant}/apps/${id}/retry`, {
          method: 'POST', headers: { cookie: 'sb_session=sub-owner', 'content-type': 'application/json' },
        }, env, { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined });
        const service = env.CONTROL_PLANE_SVC;
        env.CONTROL_PLANE_SVC = { fetch: async () => Response.json({ detail: 'unavailable' }, { status: 503 }) };
        expect((await retry()).ok).toBe(false);
        env.CONTROL_PLANE_SVC = service;
        const res = await retry();
        expect(res.status).toBe(201);
        expect(await res.json()).toMatchObject({ app_scope_id: id, status: 'active' });
      }
      const { entries } = await json(await get(`/api/teams/${tenant}/apps`));
      const row = entries.find((a) => a.app_scope_id === id);
      expect(row?.status).toBe(scenario === 'identity' ? 'failed' : 'active');
      if (scenario !== 'identity') expect(row?.hostname).toBeTruthy();
      expect(await host.admin.getScopeRecord(staff, tenant, id)).toMatchObject({ status: 'active', verticalVersionId: version });
    },
  );

  it('names prod’s versions for an install only while it runs what prod was last moved to', async () => {
    const slug = 'first/desk';
    await host.admin.registerVertical(staff, { slug, name: 'Desk', source: 'cli', ownerTenant: tenant });
    const release = async (version: string) => {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: slug, version, manifestDigest: `m-${id}`, permissionDigest: 'p', deploymentRef: null,
        migrationDigest: await migrationDigestOf({ doClasses: [], migrations: [] }), manifestJson: JSON.stringify({ migrations: [] }),
      });
      await host.admin.admitVersion(staff, id);
      await host.admin.promoteVersion(staff, slug, 'prod', id);
      return id;
    };
    const older = await release('1.0.0');
    const newest = await release('1.1.0');
    const at = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: at, vertical: slug });
    await host.admin.activateScope(staff, tenant, at);
    await dash.invoke('dashboard/provision-app', { appScopeId: at, verticalSlug: slug, name: 'Desk' });
    const traffic = async () => {
      const res = await get(`/api/teams/${tenant}/apps/${at}/traffic`);
      expect(res.status, await res.clone().text()).toBe(200);
      return (await res.json()) as { runsProdHead?: boolean; markers: Array<{ kind: string }> };
    };
    await host.admin.bindScopeVersion(staff, tenant, at, older);
    const pinned = await traffic();
    expect(pinned.runsProdHead).toBe(false);
    expect(pinned.markers.filter((m) => m.kind === 'went-live')).toHaveLength(2);
    await host.admin.bindScopeVersion(staff, tenant, at, newest);
    expect((await traffic()).runsProdHead).toBe(true);
    // What the app runs cannot be read: its pointer matching prod is not evidence of it.
    const plane = env.CONTROL_PLANE_SVC as { fetch(url: string | URL | Request, init?: RequestInit): Promise<Response> };
    env.CONTROL_PLANE_SVC = {
      fetch: async (url: string | URL | Request, init?: RequestInit) =>
        String(url).includes('/release-notice') ? Response.json({ detail: 'unavailable' }, { status: 503 }) : plane.fetch(url, init),
    };
    expect((await traffic()).runsProdHead).toBe(false);
  });

  it('an install of the team’s own app made outside the dashboard joins its list, once, and stays deleted (D-94, #4599, D-80)', async () => {
    // A finished install: active, and bound to the version its install pinned.
    const scopeOf = async (slug: string, bound = true) => {
      const at = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: at, vertical: slug });
      await host.admin.activateScope(staff, tenant, at);
      if (bound) {
        const id = ulid();
        await host.admin.publishVersion(staff, {
          id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`,
          permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null, manifestJson: '{}',
        });
        await host.admin.admitVersion(staff, id);
        await host.admin.bindScopeVersion(staff, tenant, at, id);
      }
      return at;
    };
    const install = async (slug: string, builtForScope?: string, bound = true) => {
      await host.admin.registerVertical(staff, { slug, name: 'Stickers', source: 'cli', ownerTenant: tenant, ...(builtForScope ? { builtForScope: scopeId.parse(builtForScope) } : {}) });
      return scopeOf(slug, bound);
    };
    const plugin = await install('first/stickers', apps[0]);
    const other = await install('first/desk');
    // A second scope of that app is a site of the install, not one of its own; one that never got its version stopped part way.
    const site = await scopeOf('first/desk');
    const unfinished = await install('first/notes', undefined, false);
    // An install of an app another team owns, which the dashboard did not make, is not this list's.
    const foreign = scopeId.parse(ulid());
    await host.admin.registerVertical(staff, { slug: 'elsewhere/board', name: 'Board', source: 'cli', ownerTenant: second });
    await host.provisionScope(staff, { tenantId: tenant, scopeId: foreign, vertical: 'elsewhere/board' });
    await host.admin.activateScope(staff, tenant, foreign);
    await host.admin.bindHostname(staff, { hostname: 'first-stickers.global.test', tenantId: tenant, scopeId: plugin, surface: 'app', region: null, canonical: true });
    await host.admin.setHostnameStatus(staff, 'first-stickers.global.test', 'active');
    const row = { app_scope_id: plugin, vertical_slug: 'first/stickers', name: 'Stickers', status: 'active', hostname: 'first-stickers.global.test', created_by: 'studio' };
    for (let load = 0; load < 2; load++) {
      const { entries } = await json(await get(`/api/teams/${tenant}/apps`));
      expect(entries.filter((a) => a.app_scope_id === plugin)).toEqual([expect.objectContaining(row)]);
      // An install of another of the team's apps, made from the CLI (#4599), joins it too, under its scope's name.
      expect(entries.filter((a) => a.app_scope_id === other)).toEqual([expect.objectContaining({ vertical_slug: 'first/desk', created_by: 'cli' })]);
      expect(entries.some((a) => [foreign, site, unfinished].some((s) => s === a.app_scope_id))).toBe(false);
    }
    expect((await json(await get(`/api/teams/${second}/apps`))).entries.map((a) => a.app_scope_id)).toEqual([secondApp]);

    // Deleted here, its scope not archived yet: the list does not bring it back.
    await dash.invoke('dashboard/delete-app', { appScopeId: plugin });
    expect((await json(await get(`/api/teams/${tenant}/apps`))).entries.some((a) => a.app_scope_id === plugin)).toBe(false);
  });

  it('the team owner allows a plugin built in the studio the entitlements it was shown, and only the owner (D-94)', async () => {
    const plugin = (slug: string, entitlements: string[], builtForScope?: string) =>
      host.admin.registerVertical(staff, { slug, name: 'Stickers', source: 'cli', ownerTenant: tenant, entitlements, ...(builtForScope ? { builtForScope: scopeId.parse(builtForScope) } : {}) });
    const store = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: store, vertical: 'acme/widgets' });
    await host.admin.activateScope(staff, tenant, store);
    await plugin('first/stickers', ['stickers', 'protocol', 'invoicing'], store);
    await plugin('first/plain', [], store); // its own name, which its install adds
    await plugin('first/widgets', [], store); // named after an app the team runs
    await plugin('first/desk', ['desk']); // the team's own app, built for no scope
    await plugin('first/gone', ['gone'], ulid()); // its store no longer runs
    await host.admin.grantEntitlement(staff, tenant, 'protocol');
    const orgId = orgIdSchema.parse(ulid());
    await host.admin.createOrg(staff, { id: orgId, tenantId: tenant, slug: 'team', name: 'First' });
    await dash.invoke('dashboard/init-team', { orgId, ownerEmail: 'owner@acme.test' });
    const path = `/api/teams/${tenant}/studio-approvals`;
    const waiting = async () => (await json(await get(path))) as unknown;
    const held = async () => (await host.admin.listEntitlements(staff, tenant)).map((e) => e.entitlementKey);
    const approve = (body: unknown, sub = 'sub-owner') =>
      app.request(
        path,
        { method: 'POST', headers: { cookie: `sb_session=${sub}`, 'content-type': 'application/json' }, body: JSON.stringify(body) },
        env,
        { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined },
      );
    const stickers = { slug: 'first/stickers', name: 'Stickers', entitlements: ['invoicing'] };
    expect(await waiting()).toEqual([stickers, { slug: 'first/widgets', name: 'Stickers', entitlements: ['widgets'] }]);

    // An admin runs the team's apps, and still may not give the team an entitlement.
    const admin = principalId.parse(ulid());
    const { invitationId } = await dash.invoke<{ invitationId: string }>('dashboard/invite-member', { email: 'jane@acme.test', roleKey: 'admin' });
    await (await host.getScope(admin, tenant, dashScope)).invoke('dashboard/accept-invite', { invitationId, identifier: 'jane@acme.test' });
    await host.admin.assignRole(staff, { principalId: admin, roleKey: 'admin', node: { tenantId: tenant, scopeId: null } });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-admin', principal: admin, tenantId: tenant, scopeId: dashScope });
    const refused = await approve({ vertical: 'first/stickers', entitlements: ['invoicing'] }, 'sub-admin');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ detail: expect.stringMatching(/Only the team owner/) });
    // A push asked for more since the owner looked, and an app that waits for nothing.
    expect((await approve({ vertical: 'first/stickers', entitlements: ['other'] })).status).toBe(409);
    expect((await approve({ vertical: 'first/desk', entitlements: ['desk'] })).status).toBe(404);
    expect(await held()).not.toContain('invoicing');

    expect((await approve({ vertical: 'first/stickers', entitlements: ['invoicing'] })).status).toBe(200);
    expect(await held()).toContain('invoicing');
    expect(await held()).not.toContain('stickers');
    expect(await waiting()).toMatchObject([{ slug: 'first/widgets' }]);
  });

  it('the remaining app reads use the path team when another tab has moved the cookie', async () => {
    const appScope = apps[0]!;
    const response = await get(`/api/teams/${tenant}/apps/${appScope}/field-coverage`, second);
    expect(response.status).toBe(200);
    expect((await response.json()) as { available: boolean }).toMatchObject({ available: false });
    planeCalls = [];
    const suffixes = [
      '/steps', '/events', '/audit', '/flow', '/field-coverage', '/field-reads',
      '/traffic', '/failures', '/overlays',
    ];
    for (const suffix of suffixes) {
      expect((await get(`/api/teams/${tenant}/apps/${secondApp}${suffix}`, second)).status, suffix).toBe(404);
      expect((await get(`/api/teams/${stranger}/apps/${appScope}${suffix}`, second)).status, suffix).toBe(404);
      expect((await get(`/api/apps/${appScope}${suffix}`, tenant)).status, suffix).toBe(404);
      expect(planeCalls, suffix).toEqual([]);
    }
  });

  it("answers the path team's dashboard slug to a member, and a team they are not in as 404 (#4599)", async () => {
    expect(await (await get(`/api/teams/${second}/about`, tenant)).json()).toEqual({ id: second, name: 'second', slug: 'second' });
    expect((await get(`/api/teams/${stranger}/about`, tenant)).status).toBe(404);
  });

  it("the install catalog lists the path team's own verticals, whatever the cookie pins", async () => {
    await host.admin.registerVertical(staff, { slug: 'first/desk', name: 'Desk', source: 'cli', ownerTenant: tenant });
    await host.admin.registerVertical(staff, { slug: 'second/shop', name: 'Shop', source: 'cli', ownerTenant: second });
    const res = await get(`/api/teams/${second}/catalog`, tenant);
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Array<{ slug: string; owned: boolean; installable: boolean }>;
    // Owned by the path's team, and not installable until a version is in prod.
    expect(rows.find((r) => r.slug === 'second/shop')).toMatchObject({ owned: true, installable: false });
    expect(rows.some((r) => r.slug === 'first/desk')).toBe(false);
    // The anonymous catalog reads no session or cookie: neither team's own vertical is in it.
    await host.admin.registerVertical(staff, { slug: 'third/public', name: 'Public', source: 'cli', listed: true });
    const anon = (await (await get('/api/catalog', second)).json()) as Array<{ slug: string; owned: boolean }>;
    expect(anon.length).toBeGreaterThan(0);
    expect(anon.every((r) => !r.owned)).toBe(true);
  });

  it('neither offers nor installs the catalog app nothing serves, and grants nothing for it', async () => {
    // Nor when the shared plane lists a row under the same slug.
    env = {
      ...env,
      CONTROL_PLANE_SVC: rewrittenPlane(env.CONTROL_PLANE_SVC, (p) => p === '/api/verticals', (body) => {
        const page = body as { entries: unknown[] };
        return { ...page, entries: [...page.entries, { slug: 'protocol', name: 'Documents', source: 'cli', listed: true, ownerTenant: null, installsBlocked: false, createdAt: '2026-01-01T00:00:00.000Z' }] };
      }),
    };
    const offered = (await (await get(`/api/teams/${tenant}/catalog`, tenant)).json()) as Array<{ slug: string }>;
    expect(offered.map((r) => r.slug)).not.toContain('protocol');
    planeCalls = [];
    const res = await app.request(
      `/api/teams/${tenant}/apps`,
      { method: 'POST', headers: { cookie: 'sb_session=sub-owner', 'content-type': 'application/json' }, body: JSON.stringify({ verticalSlug: 'protocol', name: 'Docs' }) },
      env,
      { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ detail: expect.stringContaining('not available to install') });
    expect(planeCalls.filter((c) => !c.startsWith('GET ') && c !== 'POST /tenant-tokens')).toEqual([]);
    expect((await json(await get(`/api/teams/${tenant}/apps`))).entries).toHaveLength(apps.length);
  });

  it('marks a plugin in the catalog, lists it only where a host is installed, and asks the preflight of it alone (D-84)', async () => {
    await host.admin.registerVertical(staff, { slug: 'second/shop', name: 'Shop', source: 'cli', ownerTenant: second });
    await host.admin.registerVertical(staff, { slug: 'second/notes', name: 'Notes', source: 'cli', ownerTenant: second, plugin: true });
    const slugs = async () => ((await (await get(`/api/teams/${second}/catalog`, second)).json()) as Array<{ slug: string; plugin?: boolean }>)
      .filter((r) => r.slug.startsWith('second/'));
    const plane = env.CONTROL_PLANE_SVC;
    const planned = (hosts: string[]) => {
      env = { ...env, CONTROL_PLANE_SVC: rewrittenPlane(plane, (p) => p.endsWith('/install-preflight'), () => ({ contracts: { plugin: true, hosts } })) };
    };
    // A plane whose plan finds a host: the plugin is listed, and marked.
    planned(['host-install']);
    const hosted = await slugs();
    expect(hosted.find((r) => r.slug === 'second/notes')).toMatchObject({ plugin: true });
    expect(hosted.find((r) => r.slug === 'second/shop')).not.toHaveProperty('plugin');
    // A plane whose plan finds no host: the plugin is left out, and only it was asked about.
    planned([]);
    planeCalls = [];
    expect((await slugs()).map((r) => r.slug)).toEqual(['second/shop']);
    expect(planeCalls.filter((c) => c.includes('install-preflight'))).toEqual([expect.stringContaining('vertical=second%2Fnotes')]);
  });

  it('exposes the expected assistant read tool names exactly', () => {
    expect(exposedReads(dashboardRoutes).map(([name]) => name)).toEqual([
      'dashboard/list-apps', 'dashboard/get-app-install-steps', 'dashboard/get-app-concept',
      'dashboard/list-app-events',
      'dashboard/list-app-audit', 'dashboard/list-team-audit', 'dashboard/list-domains', 'dashboard/list-kept-domains',
      'dashboard/get-kept-address-limit',
      'dashboard/list-app-hostnames', 'dashboard/list-members', 'dashboard/app-email-sender', 'dashboard/app-egress-policy', 'dashboard/app-trace-sampling',
      'dashboard/observability-metrics', 'dashboard/observability-logs',
      'dashboard/app-observability-metrics', 'dashboard/tenant-metrics-series',
      'dashboard/connector-calls', 'dashboard/public-reads', 'dashboard/business-volumes', 'dashboard/team-traffic',
      'dashboard/app-metrics', 'dashboard/app-observability-logs',
      'dashboard/app-log-volume', 'dashboard/app-log-facets', 'dashboard/app-request-volume',
      'dashboard/app-request-facets', 'dashboard/app-requests', 'dashboard/app-log-patterns',
      'dashboard/list-deployments', 'dashboard/get-promotion-review',
      'dashboard/list-channel-history', 'dashboard/list-deployment-failures',
      'dashboard/get-deployment-releases', 'dashboard/get-deployment-traffic',
      'dashboard/list-deployment-issues', 'dashboard/list-bound-scopes',
      'dashboard/list-previews', 'dashboard/list-findings', 'dashboard/list-finding-rules',
    ]);
  });

  it('the cookie list route is gone, and the declared one answers its output schema alone', async () => {
    // The last caller of the cookie list (the Domains view's app picker) moved to the path.
    expect((await get('/api/apps', tenant)).status).toBe(404);
    for (const t of [tenant, second]) {
      const declared = await json(await get(`/api/teams/${t}/apps`));
      expect(declared.entries.length).toBeGreaterThan(0);
      // The stored column the cookie route used to leak (`deleted_at`) is not in the published shape.
      expect(declared.entries.some((a) => 'deleted_at' in a)).toBe(false);
    }
  });

  it('pages by cursor: every app once, newest first, and a declared limit is enforced', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const q: string = `?limit=2${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`;
      const page = await json(await get(`/api/teams/${tenant}/apps${q}`));
      expect(page.entries.length).toBeLessThanOrEqual(2);
      seen.push(...page.entries.map((a) => a.app_scope_id as string));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toHaveLength(3);
    expect(new Set(seen)).toEqual(new Set(apps));
    for (const q of ['limit=0', 'limit=201', 'limit=1.5', 'cursor=']) {
      expect((await get(`/api/teams/${tenant}/apps?${q}`)).status, q).toBe(400);
    }
  });

  it('install steps and events belong only to the path’s own team', async () => {
    const [a] = apps;
    expect((await get(`/api/teams/${tenant}/apps/${a}/steps`, second)).status).toBe(200);
    const events = await json(await get(`/api/teams/${tenant}/apps/${a}/events`, second));
    expect(events.entries.map((e) => e.kind)).toEqual(['created']);
    expect((await get(`/api/apps/${a}/steps`, tenant)).status).toBe(404);
    expect((await get(`/api/apps/${a}/events`, tenant)).status).toBe(404);
    expect((await get(`/api/teams/${tenant}/apps/${secondApp}/events`, tenant)).status).toBe(404);
  });

  describe('the declared output covers the stored response shapes', () => {
    it('events: a hostname bind, an unbind and a resume read back — not a 400 from the output parse', async () => {
      const [a] = apps;
      await dash.invoke('dashboard/bind-app-hostname', { appScopeId: a, detail: 'shop.example.com' });
      await dash.invoke('dashboard/unbind-app-hostname', { appScopeId: a, detail: 'shop.example.com' });
      await dash.invoke('dashboard/resume-app', { appScopeId: a });
      const declared = await json(await get(`/api/teams/${tenant}/apps/${a}/events`));
      expect(declared.entries.map((e) => e.kind).sort()).toEqual(['created', 'hostname-bound', 'hostname-unbound', 'resumed']);
    });

    it('drift: every kind the shared constant lists is accepted by the route’s output schema', () => {
      const output = dashboardRoutes['dashboard/list-app-events'].output;
      for (const kind of APP_EVENT_KINDS) {
        const row = { id: 'E', app_scope_id: 'S', kind, detail: null, actor: 'A', created_at: '2026-10-12T00:00:00.000Z' };
        expect(output.safeParse({ entries: [row], nextCursor: null }).success, kind).toBe(true);
      }
    });

    it('drift: the constant is exactly the kinds the table’s latest CHECK admits', () => {
      const checks = dashboardMigrations
        .map((m) => /dashboard_app_events_new \([\s\S]*?kind\s+TEXT NOT NULL CHECK \(kind IN \(([^)]*)\)\)/.exec(m.sql)?.[1])
        .filter((list): list is string => list !== undefined);
      const latest = checks[checks.length - 1]!.split(',').map((k) => k.trim().replace(/'/g, ''));
      expect([...APP_EVENT_KINDS].sort()).toEqual(latest.sort());
    });

    it('steps: recorded running, done and failed steps read back through the declared schema', async () => {
      const [a] = apps;
      await dash.invoke('dashboard/record-install-step', { appScopeId: a, step: 'directory', seq: 0, status: 'done' });
      await dash.invoke('dashboard/record-install-step', { appScopeId: a, step: 'provision', seq: 1, status: 'failed', error: 'boom' });
      await dash.invoke('dashboard/record-install-step', { appScopeId: a, step: 'activate', seq: 2, status: 'running' });
      const res = await get(`/api/teams/${tenant}/apps/${a}/steps`);
      expect(res.status).toBe(200);
      const steps = (await res.json()) as Array<{ step: string; status: string; last_error: string | null }>;
      expect(steps.map((s) => [s.step, s.status, s.last_error])).toEqual([
        ['directory', 'done', null],
        ['provision', 'failed', 'boom'],
        ['activate', 'running', null],
      ]);
    });
  });

  it('audit: an empty ?scopeId= is no narrowing — the whole team log', async () => {
    const whole = await json(await get(`/api/teams/${tenant}/audit`));
    expect(await json(await get(`/api/teams/${tenant}/audit?scopeId=`))).toEqual(whole);
  });

  it('audit: a foreign scopeId is a 404 even where no control plane is bound; an own one then needs it (503)', async () => {
    const unbound = { ...env, CONTROL_PLANE_SVC: undefined };
    const ask = (path: string) =>
      app.request(path, { headers: { cookie: `sb_session=sub-owner; sb_team=${tenant}` } }, unbound, {
        waitUntil: () => undefined,
        passThroughOnException: () => undefined,
      });
    for (const path of [`/api/teams/${tenant}/apps/${secondApp}/audit`, `/api/teams/${tenant}/audit?scopeId=${secondApp}`]) {
      expect((await ask(path)).status, path).toBe(404);
    }
    expect((await ask(`/api/teams/${tenant}/apps/${apps[0]}/audit`)).status).toBe(503);
  });

  it('audit: the team log reads the path team, not the cookie; a foreign app is a 404', async () => {
    const whole = await json(await get(`/api/teams/${tenant}/audit`, second));
    expect(whole.entries.length).toBeGreaterThan(0);
    const [a] = apps;
    expect((await get(`/api/teams/${tenant}/apps/${a}/audit`, second)).status).toBe(200);
    expect((await get(`/api/apps/${a}/audit`, tenant)).status).toBe(404);
    expect((await get(`/api/teams/${tenant}/apps/${secondApp}/audit`)).status).toBe(404);
    expect((await get(`/api/teams/${tenant}/audit?scopeId=${secondApp}`)).status).toBe(404);
  });

  it('audit (#2401): an action and an audited outcome this dashboard does not know are listed as the plane named them, on both routes', async () => {
    // The plane owns both sets: a newer one names an action, or an outcome, the dashboard's contracts do not.
    env.CONTROL_PLANE_SVC = rewrittenPlane(
      env.CONTROL_PLANE_SVC,
      (p) => p.endsWith('/admin-log'),
      patchRows((e) => ('action' in e ? { ...e, action: 'frobnicateScope', audited: { operationId: 'op-1', outcome: 'reconsidered', superseded: false } } : undefined)),
    );
    const [a] = apps;
    // One admin action against the app, so its own log has a row to answer.
    await host.provisionScope(staff, { tenantId: tenant, scopeId: a! });
    for (const path of [`/api/teams/${tenant}/audit`, `/api/teams/${tenant}/audit?scopeId=${a}`, `/api/teams/${tenant}/apps/${a}/audit`]) {
      const page = await json(await get(path));
      expect(page.entries.length, path).toBeGreaterThan(0);
      for (const e of page.entries) expect(e, path).toMatchObject({ action: 'frobnicateScope', audited: { outcome: 'reconsidered' } });
    }
  });

  it('a team the caller is not in is a 404 on every route, and the plane is not asked', async () => {
    const [a] = apps;
    for (const team of [stranger, tenantId.parse(ulid())]) {
      for (const p of ['/apps', `/apps/${a}/steps`, `/apps/${a}/events`, `/apps/${a}/audit`, '/audit']) {
        expect((await get(`/api/teams/${team}${p}`)).status, `${team}${p}`).toBe(404);
      }
    }
    expect(planeCalls).toEqual([]);
  });

  it('no session is a 401 before the input is looked at', async () => {
    const res = await app.request(`/api/teams/${tenant}/apps?limit=0`, { headers: {} }, env);
    expect(res.status).toBe(401);
  });
});
