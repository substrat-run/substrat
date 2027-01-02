import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

/**
 * The app page's environment switcher (D-83, #3648), driven through the WORKER as the dead-letter
 * route test is. The team that owns the vertical sees its environments, production first, with a
 * named one's scope; a team that installed somebody else's listed app sees production alone and
 * the plane is never asked for the publisher's environments. And an environment's dead letters
 * are read through its own scope, so the switcher reaches its broker. A named environment's own
 * settings (#3530) are listed with it and saved through the plane, which judges the key.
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

describe('the app environments route (#3648)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const ownScope = scopeId.parse(ulid());
  const listedScope = scopeId.parse(ulid());
  const stagingScope = scopeId.parse(ulid());
  const owned = 'acme/shop';
  /** Every request that reached the plane, as `METHOD path`. */
  let asks: string[];
  let env: Record<string, unknown>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-environments-route-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    const owner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'envs', name: 'Envs' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-owner', principal: owner, tenantId: tenant, scopeId: dashScope });
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId: ownScope, verticalSlug: owned, name: 'Shop' });
    await dash.invoke('dashboard/provision-app', { appScopeId: listedScope, verticalSlug: 'publisher/crm', name: 'CRM' });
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
          asks.push(`${init?.method ?? 'GET'} ${path}${init?.body ? ` ${String(init.body)}` : ''}`);
          const setting = /^\/verticals\/[^/]+\/environments\/staging\/settings\/([^/]+)$/.exec(path);
          if (setting) {
            if (setting[1] === 'UNREACHABLE') throw new TypeError('network connection lost');
            if (setting[1] === 'MODEL') {
              return Response.json(
                { type: 'about:blank', title: 'Validation failed', status: 422, detail: 'MODEL is a model choice, which an environment does not hold of its own' },
                { status: 422, headers: { 'content-type': 'application/problem+json' } },
              );
            }
            return init?.method === 'DELETE'
              ? Response.json({ name: 'staging', key: setting[1], set: false, changed: true })
              : Response.json({ name: 'staging', key: setting[1], set: true, changed: true, delivered: true, ...(setting[1] === 'SMTP_PASSWORD' ? { secret: true } : {}) });
          }
          if (path === '/verticals') {
            return Response.json({ entries: [{ slug: owned, name: 'Shop', source: 'pushed', ownerTenant: tenant }], nextCursor: null });
          }
          if (path === `/verticals/${encodeURIComponent(owned)}/environments`) {
            return Response.json([
              { tenantId: tenant, vertical: owned, name: 'prod', production: true, scopeIds: [ownScope], createdAt: null, createdBy: null, versionId: null, hostname: null, url: null },
              {
                tenantId: tenant, vertical: owned, name: 'staging', production: false, scopeIds: [stagingScope],
                createdAt: '2026-11-30T09:00:00.000Z', createdBy: 'someone', effects: 'own-connections', settings: { FEATURE_FLAGS: 'beta' }, secrets: ['SMTP_PASSWORD'],
                serving: { ref: 'env-script', versionId: 'v2', doClasses: [], migrationTag: 'm1' },
                versionId: 'v2', hostname: 'shop--staging.example.test', url: 'https://shop--staging.example.test',
              },
            ]);
          }
          if (path === '/scopes') {
            return Response.json({ entries: [{ id: stagingScope, tenantId: tenant, vertical: owned, kind: 'preview', status: 'active' }], nextCursor: null });
          }
          if (path === '/observability/tenant-logs') {
            asks.push(`log scope ${u.searchParams.get('scopeId')}`);
            return Response.json([]);
          }
          if (path.endsWith('/broker/dead-letters')) return Response.json({ entries: [], content: true });
          if (path === `/tenants/${tenant}/connections`) {
            const row = (id: string, provider: string, ownerScopeId: string | null, status = 'active') => ({
              id, tenantId: tenant, vertical: owned, provider, label: `${provider} ${id}`, status, externalAccountRef: null,
              ownerScopeId, expiresAt: null, lastOkAt: null, lastError: null, lastErrorAt: null, createdAt: '2026-12-01T10:00:00.000Z',
            });
            return Response.json([
              row('team-fortnox', 'fortnox', null),
              row('prod-own-scrive', 'scrive', ownScope),
              row('staging-scrive', 'scrive', stagingScope),
              row('staging-old', 'fortnox', stagingScope, 'revoked'),
            ]);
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

  const get = (path: string) => app.request(`/api/teams/${tenant}${path}`, { headers: { cookie: 'sb_session=sub-owner' } }, env);
  const send = (method: string, path: string, body?: unknown) =>
    app.request(
      `/api/teams/${tenant}${path}`,
      {
        method,
        headers: { cookie: 'sb_session=sub-owner', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );

  it('the owner of the vertical sees production first, then each named environment with its scope', async () => {
    const res = await get(`/apps/${ownScope}/environments`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { name: 'prod', production: true, scopeId: ownScope, versionId: null, hostname: null, url: null, effects: null, ownScript: false, settings: {}, secrets: [], createdAt: null },
      {
        name: 'staging', production: false, scopeId: stagingScope, versionId: 'v2', hostname: 'shop--staging.example.test',
        url: 'https://shop--staging.example.test', effects: 'own-connections', ownScript: true,
        settings: { FEATURE_FLAGS: 'beta' }, secrets: ['SMTP_PASSWORD'], createdAt: '2026-11-30T09:00:00.000Z',
      },
    ]);
  });

  it('a team that installed a listed app sees its own install alone, and the publisher is never asked', async () => {
    const res = await get(`/apps/${listedScope}/environments`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { name: 'prod', production: true, scopeId: listedScope, versionId: null, hostname: null, url: null, effects: null, ownScript: false, settings: {}, secrets: [], createdAt: null },
    ]);
    expect(asks.some((a) => a.includes('/environments'))).toBe(false);
  });

  it('a named environment’s dead letters are read through its own scope', async () => {
    const res = await get(`/apps/${stagingScope}/broker-dead-letters`);
    expect(res.status).toBe(200);
    expect(asks).toContain(`GET /tenants/${tenant}/scopes/${stagingScope}/broker/dead-letters`);
  });
  it('reads named-environment logs with the environment scope filter', async () => {
    const res = await get(`/apps/${stagingScope}/observability/logs`);
    expect(res.status).toBe(200);
    expect(asks).toContain(`log scope ${stagingScope}`);
  });

  it('lists a named environment’s own connections alone: never the team’s, which are production’s, nor the install’s own (#3530)', async () => {
    const res = await get(`/apps/${ownScope}/environments/staging/connections`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      environment: 'staging',
      effects: 'own-connections',
      connections: [{
        provider: 'scrive', providerName: 'Scrive', id: 'staging-scrive', label: 'scrive staging-scrive', status: 'active',
        externalAccountRef: null, ownerScopeId: stagingScope, expiresAt: null, lastOkAt: null, lastError: null, lastErrorAt: null,
        createdAt: '2026-12-01T10:00:00.000Z', lapsed: false, waitsFor: null, stateUsage: null,
      }],
    });
  });

  it('refuses production, an unknown name and a listed app’s environments, and asks the plane for no connections then', async () => {
    expect((await get(`/apps/${ownScope}/environments/prod/connections`)).status).toBe(409);
    expect((await get(`/apps/${ownScope}/environments/nightly/connections`)).status).toBe(404);
    expect((await get(`/apps/${listedScope}/environments/staging/connections`)).status).toBe(404);
    expect(asks.some((a) => a.includes('/connections'))).toBe(false);
  });

  it('saves a named environment’s own setting through the plane, in the plane’s words when it refuses (#3530)', async () => {
    const base = `/apps/${ownScope}/environments/staging/settings`;
    const saved = await send('PUT', `${base}/FEATURE_FLAGS`, { value: 'beta,portal' });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ key: 'FEATURE_FLAGS', changed: true, delivered: true });
    expect(asks).toContain(`PUT /verticals/${encodeURIComponent(owned)}/environments/staging/settings/FEATURE_FLAGS {"value":"beta,portal"}`);

    const removed = await send('DELETE', `${base}/FEATURE_FLAGS`);
    expect(await removed.json()).toEqual({ key: 'FEATURE_FLAGS', changed: true });

    // A secret is saved through the same door, and the answer says it is one.
    expect(await (await send('PUT', `${base}/SMTP_PASSWORD`, { value: 'x' })).json()).toEqual({ key: 'SMTP_PASSWORD', changed: true, secret: true, delivered: true });

    const refused = await send('PUT', `${base}/MODEL`, { value: 'x' });
    expect(refused.status).toBe(422);
    expect(JSON.stringify(await refused.json())).toContain('MODEL is a model choice');

    // An unreachable plane (status 0) is the 502 problem, not a handler that cannot build a response.
    const unreachable = await send('PUT', `${base}/UNREACHABLE`, { value: 'x' });
    expect(unreachable.status).toBe(502);
    expect(JSON.stringify(await unreachable.json())).toContain('control plane unreachable');

    // Production's settings are the app's; a listed app's environments are the publisher's.
    expect((await send('PUT', `/apps/${ownScope}/environments/prod/settings/FEATURE_FLAGS`, { value: 'x' })).status).toBe(409);
    asks = [];
    expect((await send('PUT', `/apps/${listedScope}/environments/staging/settings/FEATURE_FLAGS`, { value: 'x' })).status).toBe(404);
    expect(asks.some((a) => a.includes('/settings/'))).toBe(false);
  });
});
