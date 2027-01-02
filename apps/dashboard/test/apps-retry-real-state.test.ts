import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { migrationDigestOf, PLATFORM_IDENTITY_PROVIDER, orgId as orgIdSchema, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { retryApp, settleIdentityStep } from '../src/provision.js';
import { walkAll } from '../src/walk-all.js';
import { RetryRefused } from '../src/retry-ground.js';
import { APP_EVENT_KINDS } from '../src/app-event-kinds.js';
import { dashboardMigrations } from '../src/module.js';
import { dashboardRoutes } from '../src/routes.js';
import { exposedReads } from '../src/ask.js';
import { patchRows, rewrittenPlane, SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';
import { ControlPlaneError, createControlPlaneApi, serviceTokenAuth, tenantTokenAuth, type VerticalClient } from '@substrat-run/control-plane-api';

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

describe('Retry judges the app by what its scope really is', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  let dash: Awaited<ReturnType<SqliteScopeHost['getScope']>>;
  let p: ReturnType<typeof principalId.parse>;
  let background: Promise<unknown>[];
  let env: Record<string, unknown>;
  let plane: ReturnType<typeof tenantPlane>;
  const slug = 'first/desk';

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-retry-real-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    background = [];
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    p = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner: p, slug: 'first', name: 'first' });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-owner', principal: p, tenantId: tenant, scopeId: dashScope });
    dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    plane = tenantPlane(host, staff);
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: SERVICE_TOKEN,
      PLATFORM_BASE_DOMAINS: 'substrat.run',
      PLATFORM_HOSTNAME_DOMAIN: 'global.substrat.run',
      CONTROL_PLANE_SVC: { fetch: (url: string | URL | Request, init?: RequestInit) => plane.request(new URL(String(url)).pathname.replace(/^\/api/, '') + new URL(String(url)).search, init) },
    };
  });

  afterEach(async () => {
    await Promise.allSettled(background);
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const request = (path: string, method = 'GET') =>
    app.request(path, { method, headers: { cookie: 'sb_session=sub-owner', 'content-type': 'application/json' } }, env, {
      waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined,
    });

  /** An app that came up: its scope is active and bound to a version, and the dashboard's row says `failed` after the given steps. */
  const failedAfter = async (steps: Array<{ step: string; status: 'done' | 'failed' }>, { activate = true, deleting = false, stuck = false } = {}) => {
    const id = scopeId.parse(ulid());
    const version = ulid();
    await host.admin.registerVertical(staff, { slug, name: 'Desk', source: 'cli', ownerTenant: tenant });
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p',
      migrationDigest: 'g', deploymentRef: null,
      // A provision call parses it, so it has to read as a manifest.
      manifestJson: JSON.stringify({ version: '1.0.0', entry: 'worker.js', compatibilityDate: '2026-12-01', digests: { manifest: 'm', permission: 'p', migration: 'g' } }),
    });
    await host.admin.admitVersion(staff, version);
    await host.admin.promoteVersion(staff, slug, 'prod', version);
    await dash.invoke('dashboard/provision-app', { appScopeId: id, verticalSlug: slug, name: 'Desk' });
    let seq = 0;
    for (const s of steps) {
      await dash.invoke('dashboard/record-install-step', { appScopeId: id, step: s.step, seq: ++seq, status: s.status, ...(s.status === 'failed' ? { error: 'interrupted' } : {}) });
    }
    // `stuck`: the row is left `provisioning`, as when the worker died mid-install.
    if (!stuck) await dash.invoke('dashboard/mark-app-failed', deleting ? { appScopeId: id, deleting: true } : { appScopeId: id, reason: 'interrupted' });
    // The install is this person's own, as the plane records it.
    await host.attributed({ principal: p, tenantId: tenant }).provisionScope(staff, { tenantId: tenant, scopeId: id, vertical: slug, name: 'Desk' });
    if (activate) await host.admin.activateScope(staff, tenant, id);
    await host.admin.bindScopeVersion(staff, tenant, id, version);
    return id;
  };

  /** Puts the dashboard on a plane whose app keeps no owner seat, and answers the provision calls it is sent. */
  const seatlessPlane = () => {
    const provisioned: unknown[] = [];
    const secret = 'test-tenant-token-secret';
    const seatless = createControlPlaneApi({
      host, authenticate: serviceTokenAuth(SERVICE_TOKEN, staff), authenticateTenantService: tenantTokenAuth(secret, staff), tenantTokenSecret: secret,
      verticals: {
        [slug]: {
          ownerSeat: async () => { throw new ControlPlaneError(501, 'this app keeps no owner seat'); },
          provisionInstance: async (input: unknown) => { provisioned.push(input); return {}; },
        } as unknown as VerticalClient,
      },
    });
    env.CONTROL_PLANE_SVC = { fetch: (url: string | URL | Request, init?: RequestInit) => seatless.request(new URL(String(url)).pathname.replace(/^\/api/, '') + new URL(String(url)).search, init) };
    return provisioned;
  };

  const appsOf = async () => ((await (await request(`/api/teams/${tenant}/apps`)).json()) as { entries: Array<{ app_scope_id: string; status: string }> }).entries;
  const liveScopes = async () => (await host.admin.listScopes(staff, { tenantId: tenant, vertical: slug })).filter((s) => s.status !== 'archived');

  it('an install step that fails late leaves the running scope where it is: Retry does not replace it and names the step that is left', async () => {
    const id = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'provision', status: 'done' }, { step: 'activate', status: 'done' }, { step: 'hostname', status: 'done' }, { step: 'identity', status: 'failed' }]);
    const res = await request(`/api/teams/${tenant}/apps/${id}/retry`, 'POST');
    expect(res.status).toBe(409);
    expect(await res.text()).toMatch(/identity/);
    expect(await host.admin.getScopeRecord(staff, tenant, id)).toMatchObject({ status: 'active' });
    expect((await liveScopes()).map((s) => s.id)).toEqual([id]);
    expect((await appsOf()).map((a) => [a.app_scope_id, a.status])).toEqual([[id, 'failed']]);
  });

  it('a resume that failed late on a running scope is finished in place: the same scope, and the app is active', async () => {
    const id = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'provision', status: 'done' }, { step: 'activate', status: 'done' }, { step: 'hostname', status: 'done' }, { step: 'people', status: 'failed' }]);
    const res = await request(`/api/teams/${tenant}/apps/${id}/retry`, 'POST');
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await res.json()).toMatchObject({ app_scope_id: id, status: 'active' });
    expect((await liveScopes()).map((s) => s.id)).toEqual([id]);
    expect((await appsOf()).map((a) => [a.app_scope_id, a.status])).toEqual([[id, 'active']]);
  });

  it('a finish after the provision step succeeded on a running scope does not provision again, so an app that keeps no owner seat is finished', async () => {
    const id = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'provision', status: 'done' }, { step: 'activate', status: 'done' }, { step: 'hostname', status: 'failed' }]);
    const provisioned = seatlessPlane();
    const res = await request(`/api/teams/${tenant}/apps/${id}/retry`, 'POST');
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await res.json()).toMatchObject({ app_scope_id: id, status: 'active' });
    expect(provisioned).toEqual([]);
  });

  it('a resume of a row left provisioning, with that step done on a running scope, does not provision again', async () => {
    const id = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'provision', status: 'done' }, { step: 'activate', status: 'done' }], { stuck: true });
    const provisioned = seatlessPlane();
    const res = await request(`/api/teams/${tenant}/apps/${id}/resume`, 'POST');
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ app_scope_id: id, status: 'active' });
    expect(provisioned).toEqual([]);
  });

  it('a provision step recorded done on a scope that never became active is run again', async () => {
    const id = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'provision', status: 'done' }, { step: 'activate', status: 'failed' }], { stuck: true, activate: false });
    const provisioned = seatlessPlane();
    const res = await request(`/api/teams/${tenant}/apps/${id}/resume`, 'POST');
    expect(res.status, await res.clone().text()).toBe(200);
    expect(provisioned).toHaveLength(1);
    expect(await host.admin.getScopeRecord(staff, tenant, id)).toMatchObject({ status: 'active' });
  });

  it('the sign-in chosen under Settings finishes what the install left: the same app is marked active, with no Retry needed', async () => {
    const id = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'provision', status: 'done' }, { step: 'activate', status: 'done' }, { step: 'hostname', status: 'done' }, { step: 'identity', status: 'failed' }]);
    await host.admin.bindHostname(staff, { hostname: 'first-desk.global.substrat.run', tenantId: tenant, scopeId: id, surface: 'app', region: null, canonical: true });
    await host.admin.setHostnameStatus(staff, 'first-desk.global.substrat.run', 'active');
    // A plane whose deployment takes the delivered settings.
    const secret = 'test-tenant-token-secret';
    const withVertical = createControlPlaneApi({
      host, authenticate: serviceTokenAuth(SERVICE_TOKEN, staff), authenticateTenantService: tenantTokenAuth(secret, staff), tenantTokenSecret: secret,
      verticals: { [slug]: { configureInstance: async () => ({}) } as unknown as VerticalClient },
    });
    env.CONTROL_PLANE_SVC = { fetch: (url: string | URL | Request, init?: RequestInit) => withVertical.request(new URL(String(url)).pathname.replace(/^\/api/, '') + new URL(String(url)).search, init) };
    const retry = () => request(`/api/teams/${tenant}/apps/${id}/retry`, 'POST');
    const left = await retry();
    expect(left.status).toBe(409);
    expect(await left.text()).toMatch(/Settings/);
    const saved = await app.request(`/api/teams/${tenant}/apps/${id}/auth`, {
      method: 'PUT', headers: { cookie: 'sb_session=sub-owner', 'content-type': 'application/json' },
      body: JSON.stringify({ choice: { source: 'external', issuer: 'https://issuer.example', clientId: 'client-1', clientSecret: 'shh' } }),
    }, env, { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await saved.json()).toMatchObject({ delivered: true });
    expect((await appsOf()).map((a) => [a.app_scope_id, a.status])).toEqual([[id, 'active']]);
    expect((await liveScopes()).map((s) => s.id)).toEqual([id]);
  });

  it('a state that cannot be read changes nothing, and a scope that never became active is still replaced', async () => {
    const id = scopeId.parse(ulid());
    await host.admin.registerVertical(staff, { slug, name: 'Desk', source: 'cli', ownerTenant: tenant });
    await dash.invoke('dashboard/provision-app', { appScopeId: id, verticalSlug: slug, name: 'Desk' });
    await dash.invoke('dashboard/mark-app-failed', { appScopeId: id, reason: 'interrupted' });
    const service = env.CONTROL_PLANE_SVC;
    env.CONTROL_PLANE_SVC = { fetch: async () => Response.json({ detail: 'unavailable' }, { status: 503 }) };
    const refused = await request(`/api/teams/${tenant}/apps/${id}/retry`, 'POST');
    expect(refused.ok).toBe(false);
    expect((await appsOf()).map((a) => [a.app_scope_id, a.status])).toEqual([[id, 'failed']]);
    env.CONTROL_PLANE_SVC = service;
    // Readable again, and the scope never became active: the fresh attempt replaces it, as before.
    const replaced = await request(`/api/teams/${tenant}/apps/${id}/retry`, 'POST');
    expect(replaced.status).not.toBe(409);
    expect((await appsOf()).map((a) => a.app_scope_id)).not.toContain(id);
  });

  it('a suspended scope and an offline one that ran are refused; one that was reaped is replaced', async () => {
    const suspended = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'identity', status: 'failed' }]);
    await host.admin.suspendScope(staff, tenant, suspended);
    const a = await request(`/api/teams/${tenant}/apps/${suspended}/retry`, 'POST');
    expect(a.status).toBe(409);
    expect(await a.text()).toMatch(/suspended/);
    await host.admin.unsuspendScope(staff, tenant, suspended);
    await host.admin.archiveScope(staff, tenant, suspended);
    const b = await request(`/api/teams/${tenant}/apps/${suspended}/retry`, 'POST');
    expect(b.status).toBe(409);
    expect(await b.text()).toMatch(/offline/);
    expect(await host.admin.getScopeRecord(staff, tenant, suspended)).toMatchObject({ status: 'archived' });
    expect((await appsOf()).map((x) => [x.app_scope_id, x.status])).toEqual([[suspended, 'failed']]);
    await host.admin.reapScope(staff, tenant, suspended);
    const c = await request(`/api/teams/${tenant}/apps/${suspended}/retry`, 'POST');
    expect(c.status).not.toBe(409);
    expect((await appsOf()).map((x) => x.app_scope_id)).not.toContain(suspended);
  });

  it('a scope that is provisioning but holds a version is finished in place, not replaced', async () => {
    const id = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'provision', status: 'done' }, { step: 'activate', status: 'done' }, { step: 'hostname', status: 'done' }, { step: 'people', status: 'failed' }], { activate: false });
    expect(await host.admin.getScopeRecord(staff, tenant, id)).toMatchObject({ status: 'provisioning' });
    const res = await request(`/api/teams/${tenant}/apps/${id}/retry`, 'POST');
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await res.json()).toMatchObject({ app_scope_id: id, status: 'active' });
    expect((await liveScopes()).map((s) => s.id)).toEqual([id]);
  });

  it('an install whose activation failed once its version was on record is activated by Retry, on the same scope', async () => {
    const id = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'provision', status: 'done' }, { step: 'activate', status: 'failed' }], { activate: false });
    seatlessPlane();
    const res = await request(`/api/teams/${tenant}/apps/${id}/retry`, 'POST');
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await host.admin.getScopeRecord(staff, tenant, id)).toMatchObject({ status: 'active' });
    expect((await liveScopes()).map((s) => s.id)).toEqual([id]);
  });

  it('the scope is read again right before the teardown: one that began running, or cannot be read, is not replaced', async () => {
    const id = scopeId.parse(ulid());
    const input = (scopeRecord: () => Promise<unknown>) => ({
      node: {}, failedScopeId: id, newScopeId: scopeId.parse(ulid()), verticalSlug: slug, name: 'Desk',
      controlPlane: { scopeRecord } as never,
    }) as unknown as Parameters<typeof retryApp>[1];
    await expect(retryApp({} as never, input(async () => ({ id, status: 'active', verticalVersionId: null })))).rejects.toBeInstanceOf(RetryRefused);
    await expect(retryApp({} as never, input(async () => { throw new Error('down'); }))).rejects.toBeInstanceOf(RetryRefused);
  });

  it('an app whose deletion has begun gets no install record from a saved sign-in', async () => {
    const id = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'identity', status: 'failed' }], { deleting: true });
    expect(await settleIdentityStep(dash, id)).toBe(false);
    const steps = await walkAll(dash, 'dashboard/install-steps', { appScopeId: id });
    expect(steps.find((x) => x.step === 'identity')).toMatchObject({ status: 'failed' });
    expect((await appsOf()).map((a) => [a.app_scope_id, a.status])).toEqual([[id, 'failed']]);
  });

  it('a sign-in saved on a row whose deletion has begun records nothing and does not make the app active', async () => {
    const id = await failedAfter([{ step: 'directory', status: 'done' }, { step: 'provision', status: 'done' }, { step: 'activate', status: 'done' }, { step: 'hostname', status: 'done' }, { step: 'identity', status: 'failed' }], { deleting: true });
    await host.admin.bindHostname(staff, { hostname: 'first-desk.global.substrat.run', tenantId: tenant, scopeId: id, surface: 'app', region: null, canonical: true });
    await host.admin.setHostnameStatus(staff, 'first-desk.global.substrat.run', 'active');
    const secret = 'test-tenant-token-secret';
    const withVertical = createControlPlaneApi({
      host, authenticate: serviceTokenAuth(SERVICE_TOKEN, staff), authenticateTenantService: tenantTokenAuth(secret, staff), tenantTokenSecret: secret,
      verticals: { [slug]: { configureInstance: async () => ({}) } as unknown as VerticalClient },
    });
    env.CONTROL_PLANE_SVC = { fetch: (url: string | URL | Request, init?: RequestInit) => withVertical.request(new URL(String(url)).pathname.replace(/^\/api/, '') + new URL(String(url)).search, init) };
    const saved = await app.request(`/api/teams/${tenant}/apps/${id}/auth`, {
      method: 'PUT', headers: { cookie: 'sb_session=sub-owner', 'content-type': 'application/json' },
      body: JSON.stringify({ choice: { source: 'external', issuer: 'https://issuer.example', clientId: 'client-1', clientSecret: 'shh' } }),
    }, env, { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await saved.json()).toMatchObject({ delivered: true });
    await Promise.allSettled(background);
    const steps = await walkAll(dash, 'dashboard/install-steps', { appScopeId: id });
    expect(steps.find((x) => x.step === 'identity')).toMatchObject({ status: 'failed' });
    expect((await appsOf()).map((a) => [a.app_scope_id, a.status])).toEqual([[id, 'failed']]);
  });
});
