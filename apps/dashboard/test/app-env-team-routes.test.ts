import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { registerDashboardMembership } from '../src/membership.js';
import { orgId, PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { walkAll } from '../src/walk-all.js';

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

// `tsconfig.json` excludes the worker entry; the route is exercised through Hono.
const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown, ctx?: unknown): Response | Promise<Response> };
};

const staff = platformActorId.parse(ulid());
const vertical = 'acme/widgets';
const sub = 'sub-owner';

it('keeps an open app environment form on its path team after another tab switches the cookie', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-app-env-team-'));
  const host = new SqliteScopeHost({ dir });
  shared.host = host;
  try {
    for (const module of MODULES) host.registerModule(module);
    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    await host.admin.registerVertical(staff, {
      slug: vertical,
      name: 'Widgets',
      source: 'cli',
      envSpec: [{ key: 'COLOR', description: 'Theme color', required: false, secret: false }],
    });

    const teams = [tenantId.parse(ulid()), tenantId.parse(ulid())] as const;
    const apps = [scopeId.parse(ulid()), scopeId.parse(ulid())] as const;
    const dashboards = [] as Array<Awaited<ReturnType<SqliteScopeHost['getScope']>>>;
    for (const [i, team] of teams.entries()) {
      const scope = scopeId.parse(ulid());
      const principal = principalId.parse(ulid());
      const node = await provisionDashboard(host, { tenantId: team, scopeId: scope, owner: principal, slug: `team-${i}`, name: `Team ${i}` });
      await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: sub, principal, tenantId: team, scopeId: scope });
      const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
      dashboards.push(dash);
      await dash.invoke('dashboard/provision-app', { appScopeId: apps[i]!, verticalSlug: vertical, name: `App ${i}` });
      await dash.invoke('dashboard/set-app-env', { appScopeId: apps[i]!, modelKeys: [], entries: [{ key: 'COLOR', value: i === 0 ? 'red' : 'blue', secret: false }] });
    }

    const planeCalls: string[] = [];
    const env = {
      SCOPE: {}, CONTROL_PLANE: {}, SESSION_SECRET: 'test-session-secret', CP_SERVICE_TOKEN: 'test-service-token',
      CONTROL_PLANE_SVC: { fetch: async (url: string | URL | Request) => {
        planeCalls.push(new URL(String(url)).pathname);
        return Response.json({ detail: 'unavailable' }, { status: 501 });
      } },
    };
    const send = (method: string, path: string, body?: unknown) => app.request(path, {
      method,
      headers: { cookie: `sb_session=${sub}; sb_team=${teams[1]}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
    const path = `/api/teams/${teams[0]}/apps/${apps[0]}/env`;
    const values = async (i: number) => walkAll(dashboards[i]!, 'dashboard/list-app-env', { appScopeId: apps[i]! });

    const read = await send('GET', path);
    expect(read.status).toBe(200);
    expect((await read.json()) as { values: unknown[] }).toMatchObject({ values: [{ key: 'COLOR', value: 'red' }] });
    expect((await send('PUT', path, { entries: [{ key: 'COLOR', value: 'green', secret: false }] })).status).toBe(200);
    expect(await values(0)).toMatchObject([{ key: 'COLOR', value: 'green' }]);
    expect(await values(1)).toMatchObject([{ key: 'COLOR', value: 'blue' }]);
    expect((await send('DELETE', `${path}/COLOR`)).status).toBe(200);
    expect(await values(0)).toEqual([]);
    expect(await values(1)).toMatchObject([{ key: 'COLOR', value: 'blue' }]);

    const outside = tenantId.parse(ulid());
    const outsidePath = `/api/teams/${outside}/apps/${apps[1]}/env`;
    const beforeCalls = planeCalls.length;
    expect((await send('GET', outsidePath)).status).toBe(404);
    expect((await send('PUT', outsidePath, { entries: [{ key: 'COLOR', value: 'orange', secret: false }] })).status).toBe(404);
    expect((await send('DELETE', `${outsidePath}/COLOR`)).status).toBe(404);
    expect(planeCalls).toHaveLength(beforeCalls);
    expect(await values(1)).toMatchObject([{ key: 'COLOR', value: 'blue' }]);

    for (const method of ['GET', 'PUT', 'DELETE'] as const) {
      const oldPath = `/api/apps/${apps[0]}/env${method === 'DELETE' ? '/COLOR' : ''}`;
      expect((await send(method, oldPath, method === 'PUT' ? { entries: [] } : undefined)).status).toBe(404);
    }
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('validates issuer credentials before install and limits later setup to the creator', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-issuer-settings-'));
  const host = new SqliteScopeHost({ dir });
  shared.host = host;
  try {
    for (const module of MODULES) host.registerModule(module);
    const team = tenantId.parse(ulid());
    const owner = principalId.parse(ulid());
    const scope = scopeId.parse(ulid());
    const issuer = { verticalSlug: 'acme/auth-server', name: 'Issuer' };
    const envSpec = ['ADMIN_EMAIL', 'ADMIN_PASSWORD'].map((key) => ({ key, description: key, required: false, secret: key === 'ADMIN_PASSWORD' }));
    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    await host.admin.registerVertical(staff, {
      slug: issuer.verticalSlug, name: issuer.name, source: 'cli',
      ownerTenant: tenantId.parse(ulid()), envSpec: [],
    });
    await provisionDashboard(host, { tenantId: team, scopeId: scope, owner, slug: 'fixture', name: 'Fixture' });
    await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: sub, principal: owner, tenantId: team, scopeId: scope });
    const dash = await host.getScope(owner, team, scope);
    const own = ulid();
    const other = ulid();
    const org = orgId.parse(ulid());
    await host.admin.createOrg(staff, { id: org, tenantId: team, slug: 'fixture', name: 'Fixture' });
    await dash.invoke('dashboard/init-team', { orgId: org, ownerEmail: 'owner@acme.test' });
    registerDashboardMembership(host);
    const installer = principalId.parse(ulid());
    const email = 'installer@acme.test';
    const { invitationId } = await dash.invoke<{ invitationId: string }>('dashboard/invite-member', { email, roleKey: 'member' });
    const member = await host.getScope(installer, team, scope);
    await member.invoke('dashboard/accept-invite', { invitationId, identifier: email });
    await dash.invoke('dashboard/provision-app', { ...issuer, appScopeId: own });
    await member.invoke('dashboard/provision-app', { ...issuer, appScopeId: other });
    const deliveries: { installer?: string }[] = [];
    const env = {
      SCOPE: {}, CONTROL_PLANE: {}, SESSION_SECRET: 'test-session-secret', CP_SERVICE_TOKEN: 'test-service-token',
      CONTROL_PLANE_SVC: { fetch: async (url: string, init: RequestInit) => {
        if (url.endsWith('/tenant-tokens')) return Response.json({ token: 'test' });
        if (new URL(url).pathname.endsWith('/verticals')) return Response.json({
          entries: [{ slug: issuer.verticalSlug, name: issuer.name, source: 'cli', listed: false, ownerTenant: team, provides: ['oidc-issuer'], envSpec }],
          nextCursor: null,
        });
        if (url.endsWith('/configure')) deliveries.push(JSON.parse(String(init.body)));
        return Response.json({});
      } },
    };
    const send = (method: string, suffix: string, body: unknown) => app.request(`/api/teams/${team}/apps${suffix}`, {
      method, headers: { cookie: `sb_session=${sub}; sb_team=${team}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, env);
    const config = { ADMIN_EMAIL: 'admin@acme.test', ADMIN_PASSWORD: 'short' };
    for (const key of Object.keys(config)) {
      const partial = Object.fromEntries(Object.entries(config).filter(([k]) => k !== key));
      const missing = await send('POST', '', { ...issuer, config: partial });
      expect(missing.status).toBe(400);
      expect(await missing.text()).toContain(key);
    }
    await host.admin.registerVertical(staff, { slug: vertical, name: 'Widgets', source: 'cli', ownerTenant: team,
      envSpec: [{ key: 'COLOR', description: 'Color', required: true, secret: false }] });
    const missing = await send('POST', '', { verticalSlug: vertical, name: 'Widgets', config: { COLOR: ' ' } });
    expect(missing.status).toBe(400);
    expect(await missing.text()).toContain('COLOR');
    const dropped = await send('POST', '', { verticalSlug: vertical, name: 'Widgets', config: { COLOR: 'red', OLD: 'stale' } });
    expect(dropped.status).toBe(400);
    expect(await dropped.text()).toContain('OLD');
    const refused = await send('POST', '', { ...issuer, config });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain('at least 8');
    config.ADMIN_PASSWORD = 'eight-characters';
    const entries = Object.entries(config).map(([key, value]) => ({ key, value, secret: key === 'ADMIN_PASSWORD' }));
    expect((await send('PUT', '/' + other + '/env', { entries })).status).toBe(403);
    expect(deliveries).toEqual([]);
    expect((await send('PUT', '/' + own + '/env', { entries })).status).toBe(200);
    expect(deliveries).toMatchObject([{ installer: owner }]);
    expect((await walkAll(dash, 'dashboard/list-app-env', { appScopeId: own })).map((entry) => entry.key)).toEqual(['ADMIN_EMAIL']);
    const row = (await walkAll(dash, 'dashboard/list-members')).find((r) => r.principal === installer)!;
    expect(row.status).toBe('active');
    await dash.invoke('dashboard/remove-member', { memberId: row.id });
    expect((await send('PUT', '/' + other + '/env', { entries })).status).toBe(200);
    expect(deliveries[1]).toMatchObject({ installer: owner, predecessor: installer });
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('removes a deleted env value from the running app and says when the app did not confirm it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-app-env-remove-'));
  const host = new SqliteScopeHost({ dir });
  shared.host = host;
  try {
    for (const module of MODULES) host.registerModule(module);
    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    await host.admin.registerVertical(staff, { slug: vertical, name: 'Widgets', source: 'cli', envSpec: [] });
    const team = tenantId.parse(ulid());
    const scope = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    const appScope = scopeId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: team, scopeId: scope, owner, slug: 'fixture', name: 'Fixture' });
    await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: sub, principal: owner, tenantId: team, scopeId: scope });
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId: appScope, verticalSlug: vertical, name: 'App' });
    const set = (key: string) => dash.invoke('dashboard/set-app-env', { appScopeId: appScope, modelKeys: [], entries: [{ key, value: 'value-of-' + key, secret: true }] });

    let answer: () => Response = () => Response.json({ applied: 0, enforces: [], removed: ['COLOR'] });
    const sent: unknown[] = [];
    const env = {
      SCOPE: {}, CONTROL_PLANE: {}, SESSION_SECRET: 'test-session-secret', CP_SERVICE_TOKEN: 'test-service-token',
      CONTROL_PLANE_SVC: { fetch: async (url: string, init: RequestInit) => {
        if (url.endsWith('/tenant-tokens')) return Response.json({ token: 'test' });
        if (url.endsWith(`/scopes/${appScope}/configure`)) {
          sent.push(JSON.parse(String(init.body)));
          return answer();
        }
        return Response.json({ detail: 'unavailable' }, { status: 501 });
      } },
    };
    const remove = async (key: string) => {
      const res = await send(key);
      const text = await res.text();
      expect(text).not.toContain('value-of-');
      return { status: res.status, body: JSON.parse(text) as Record<string, unknown> };
    };
    const send = (key: string) => app.request(`/api/teams/${team}/apps/${appScope}/env/${key}`, {
      method: 'DELETE', headers: { cookie: `sb_session=${sub}; sb_team=${team}` },
    }, env);

    await set('COLOR');
    expect(await remove('COLOR')).toEqual({ status: 200, body: { deleted: 'COLOR', removedFromApp: true } });
    expect(sent).toEqual([{ entries: [], remove: ['COLOR'] }]);
    expect(await walkAll(dash, 'dashboard/list-app-env', { appScopeId: appScope })).toEqual([]);

    // An app that does not confirm the removal (one built before it) still holds the value.
    await set('COLOR');
    answer = () => Response.json({ applied: 0, enforces: [] });
    const unconfirmed = await remove('COLOR');
    expect(unconfirmed.body).toMatchObject({ deleted: 'COLOR', removedFromApp: false, note: expect.stringContaining('still holds') });
    expect(await walkAll(dash, 'dashboard/list-app-env', { appScopeId: appScope })).toEqual([]);

    // A failed delivery is said, not swallowed.
    await set('COLOR');
    answer = () => Response.json({ detail: 'no deployment' }, { status: 503 });
    const failed = await remove('COLOR');
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({ deleted: 'COLOR', removedFromApp: false, note: expect.stringContaining('no deployment') });
    // Asked again, the app is asked again, though nothing is held here any more.
    answer = () => Response.json({ applied: 0, enforces: [], removed: ['COLOR'] });
    sent.length = 0;
    expect(await remove('COLOR')).toEqual({ status: 200, body: { deleted: 'COLOR', removedFromApp: true } });
    expect(sent).toEqual([{ entries: [], remove: ['COLOR'] }]);

    // Removed while a save is delivering it: the save takes it off the app again.
    sent.length = 0;
    answer = () => Response.json({ applied: 1, enforces: [], removed: ['COLOR'] });
    const saving = env.CONTROL_PLANE_SVC.fetch;
    env.CONTROL_PLANE_SVC.fetch = async (url: string, init: RequestInit) => {
      if (url.endsWith('/configure') && JSON.parse(String(init.body)).entries.length > 0) {
        await dash.invoke('dashboard/delete-app-env', { appScopeId: appScope, key: 'COLOR' });
      }
      return saving(url, init);
    };
    const saved = await app.request(`/api/teams/${team}/apps/${appScope}/env`, {
      method: 'PUT', headers: { cookie: `sb_session=${sub}; sb_team=${team}`, 'content-type': 'application/json' },
      body: JSON.stringify({ entries: [{ key: 'COLOR', value: 'value-of-COLOR', secret: true }] }),
    }, env);
    expect(saved.status).toBe(200);
    expect(await saved.text()).not.toContain('value-of-');
    expect(sent).toMatchObject([{ entries: [{ key: 'COLOR' }] }, { entries: [], remove: ['COLOR'] }]);
    expect(await walkAll(dash, 'dashboard/list-app-env', { appScopeId: appScope })).toEqual([]);
    // Unconfirmed, the save is not called applied, and the page shows why.
    answer = () => Response.json({ applied: 1, enforces: [] });
    const unsure = await app.request(`/api/teams/${team}/apps/${appScope}/env`, {
      method: 'PUT', headers: { cookie: `sb_session=${sub}; sb_team=${team}`, 'content-type': 'application/json' },
      body: JSON.stringify({ entries: [{ key: 'COLOR', value: 'value-of-COLOR', secret: true }] }),
    }, env);
    expect(await unsure.json()).toMatchObject({ delivered: false, note: expect.stringContaining('may still hold it') });
    env.CONTROL_PLANE_SVC.fetch = saving;

    // Saved again while a removal is delivered: a plain value is handed back to the app.
    await dash.invoke('dashboard/set-app-env', { appScopeId: appScope, modelKeys: [], entries: [{ key: 'COLOR', value: 'value-of-first', secret: false }] });
    sent.length = 0;
    answer = () => Response.json({ applied: 0, enforces: [], removed: ['COLOR'] });
    env.CONTROL_PLANE_SVC.fetch = async (url: string, init: RequestInit) => {
      if (url.endsWith('/configure') && JSON.parse(String(init.body)).remove) {
        await dash.invoke('dashboard/set-app-env', { appScopeId: appScope, modelKeys: [], entries: [{ key: 'COLOR', value: 'value-of-newer', secret: false }] });
      }
      return saving(url, init);
    };
    expect((await remove('COLOR')).body).toMatchObject({ removedFromApp: false, note: expect.stringContaining('the running app has it') });
    expect(sent).toEqual([{ entries: [], remove: ['COLOR'] }, { entries: [{ key: 'COLOR', value: 'value-of-newer' }] }]);
    env.CONTROL_PLANE_SVC.fetch = saving;
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
