import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { OUTSIDE_API_ENFORCED, PLATFORM_IDENTITY_PROVIDER, apiResourceOf, mcpResourceOf, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

/**
 * The team's list of outside apps for one of its apps (#4395): edited by whoever may change the
 * app's sign-in settings (`dashboard:provision-app`, the owner's decision), only for an app the team
 * holds, and delivered with the app's resources — its API among them — to the team auth-server it
 * signs in with.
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
  default: { request(path: string, init: RequestInit, env: unknown, ctx?: unknown): Response | Promise<Response> };
};

const PORTAL = 'https://portal.example/oauth-client.json';

it("saves a team app's outside apps for whoever may change its sign-in, and delivers them with its API", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-outside-clients-'));
  const host = new SqliteScopeHost({ dir });
  shared.host = host;
  try {
    for (const module of MODULES) host.registerModule(module);
    const staff = platformActorId.parse(ulid());
    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    const team = tenantId.parse(ulid());
    const otherTeam = tenantId.parse(ulid());
    const dashboardScope = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    const member = principalId.parse(ulid());
    const viewer = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: team, scopeId: dashboardScope, owner, slug: 'team', name: 'Team' });
    await host.admin.assignRole(staff, { principalId: member, roleKey: 'member', node: { tenantId: team, scopeId: null } });
    await host.admin.assignRole(staff, { principalId: viewer, roleKey: 'viewer', node: { tenantId: team, scopeId: null } });
    for (const [sub, principal] of [['sub-member', member], ['sub-viewer', viewer]] as const) {
      await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: sub, principal, tenantId: team, scopeId: dashboardScope });
    }
    const issuerApp = scopeId.parse(ulid());
    const desk = scopeId.parse(ulid());
    const crm = scopeId.parse(ulid());
    const elsewhere = scopeId.parse(ulid());
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId: issuerApp, verticalSlug: 'auth-server', name: 'Login' });
    for (const [appScopeId, name] of [[desk, 'Desk'], [crm, 'CRM']] as const) {
      await dash.invoke('dashboard/provision-app', { appScopeId, verticalSlug: 'acme/widgets', name });
    }
    for (const id of [issuerApp, desk, crm]) await dash.invoke('dashboard/mark-app-active', { appScopeId: id });
    // Desk signs in at the team's auth-server; CRM at an issuer of its own.
    await dash.invoke('dashboard/set-app-auth', { appScopeId: desk, config: { mode: 'oidc', issuer: 'https://login.example', clientId: 'desk' } });
    await dash.invoke('dashboard/set-app-auth', { appScopeId: crm, config: { mode: 'oidc', issuer: 'https://idp.example', clientId: 'crm' } });

    const hostnames: Record<string, string> = { [issuerApp]: 'login.example', [desk]: 'desk.example', [crm]: 'crm.example' };
    const delivered: Array<{ path: string; entries: Array<{ key: string; value: string }> }> = [];
    // The team auth-server's release: one that enforces the outside-app gate names it in every
    // configure answer; an older one (or an older control plane) names nothing.
    const issuer = { enforces: true };
    const env = {
      SCOPE: {}, CONTROL_PLANE: {}, SESSION_SECRET: 'test-session-secret', CP_SERVICE_TOKEN: 'test-service-token',
      CONTROL_PLANE_SVC: { fetch: async (url: string | URL | Request, init?: RequestInit) => {
        const requestUrl = new URL(String(url));
        const path = requestUrl.pathname;
        if (path === '/api/tenant-tokens') return Response.json({ token: 'tenant-token' });
        if (path === '/api/hostnames') {
          const hostname = hostnames[requestUrl.searchParams.get('scopeId') ?? ''];
          return Response.json(hostname
            ? [{ hostname, surface: 'app', status: 'active', statusNote: null, canonical: true, createdAt: '2026-12-01T00:00:00Z', validationRecords: [] }]
            : []);
        }
        if (path.endsWith('/configure')) {
          const { entries } = JSON.parse(String(init?.body)) as { entries: Array<{ key: string; value: string }> };
          // An empty delivery only asks; it is not recorded as one.
          if (entries.length > 0) delivered.push({ path, entries });
          return Response.json({ applied: entries.length, ...(issuer.enforces ? { enforces: [OUTSIDE_API_ENFORCED] } : {}) });
        }
        return Response.json({ detail: 'unavailable' }, { status: 501 });
      } },
    };
    const send = (sub: string, method: string, path: string, body?: unknown) => app.request(path, {
      method,
      headers: { cookie: `sb_session=${sub}; sb_team=${team}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env, { waitUntil: () => undefined, passThroughOnException: () => undefined });
    const listOf = (scope: string, teamId: string = team) => `/api/teams/${teamId}/apps/${scope}/outside-clients`;

    // A viewer may read the list and not change it.
    expect(await (await send('sub-viewer', 'GET', listOf(desk))).json()).toEqual({ clientIds: [], updatedAt: null });
    expect((await send('sub-viewer', 'PUT', listOf(desk), { clientIds: [PORTAL] })).status).toBe(403);
    expect(delivered).toHaveLength(0);

    // A member holds the sign-in settings' key, so may change it; it reaches the team auth-server
    // with the app's resources, its API among them, in one delivery.
    const saved = await send('sub-member', 'PUT', listOf(desk), { clientIds: [PORTAL, 'registered-client', PORTAL] });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ clientIds: [PORTAL, 'registered-client'], delivered: true });
    expect(delivered).toEqual([{
      path: `/api/tenants/${team}/scopes/${issuerApp}/configure`,
      entries: [
        { key: `substrat:resources:${desk}`, value: JSON.stringify([apiResourceOf('https://desk.example'), mcpResourceOf('https://desk.example')]) },
        { key: `substrat:outside-clients:${desk}`, value: JSON.stringify([PORTAL, 'registered-client']) },
      ],
    }]);
    expect(await (await send('sub-viewer', 'GET', listOf(desk))).json()).toMatchObject({ clientIds: [PORTAL, 'registered-client'] });

    // An auth-server release that does not say it enforces the list and the person's consent is
    // given the MCP resources alone: no API resource and no list, and the save says so.
    delivered.length = 0;
    issuer.enforces = false;
    const early = await send('sub-member', 'PUT', listOf(desk), { clientIds: [PORTAL] });
    expect(await early.json()).toMatchObject({ clientIds: [PORTAL], delivered: false, note: expect.stringMatching(/not applied yet/) });
    expect(delivered).toEqual([{
      path: `/api/tenants/${team}/scopes/${issuerApp}/configure`,
      entries: [{ key: `substrat:resources:${desk}`, value: JSON.stringify([mcpResourceOf('https://desk.example')]) }],
    }]);
    issuer.enforces = true;

    // What the auth-server would refuse is refused here, before anything is written or sent.
    delivered.length = 0;
    expect((await send('sub-member', 'PUT', listOf(desk), { clientIds: ['http://portal.example/oauth-client.json'] })).status).toBe(400);
    expect((await send('sub-member', 'PUT', listOf(desk), { clientIds: ['two words'] })).status).toBe(400);
    expect(await (await send('sub-viewer', 'GET', listOf(desk))).json()).toMatchObject({ clientIds: [PORTAL] });

    // An app on some other issuer: saved, not delivered, and said so.
    expect(await (await send('sub-member', 'PUT', listOf(crm), { clientIds: [PORTAL] })).json()).toMatchObject({ clientIds: [PORTAL], delivered: false });

    // An app the team does not hold, by either address: nothing written, nothing sent.
    expect((await send('sub-member', 'PUT', listOf(elsewhere), { clientIds: [PORTAL] })).status).toBe(404);
    expect((await send('sub-member', 'GET', listOf(elsewhere))).status).toBe(404);
    expect((await send('sub-member', 'PUT', listOf(desk, otherTeam), { clientIds: [PORTAL] })).status).toBe(404);
    expect(delivered).toHaveLength(0);
    await expect(dash.invoke('dashboard/set-app-outside-clients', { appScopeId: elsewhere, clientIds: [PORTAL] })).rejects.toThrow(/app not found/);
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
