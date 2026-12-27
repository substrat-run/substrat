import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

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
  verifySession: async (_env: unknown, token: string | undefined) =>
    token ? { id: token, email: `${token}@example.com`, emailVerified: !token.includes('unverified') } : null,
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const VERTICAL = 'acme/files';
const PROVIDER = 'acme.files';
const FOLDER = 'clients/Acme Placeholder Client';
const staff = platformActorId.parse(ulid());

/**
 * #4315 (rfc §25): the team page's list of which apps one storage connection is bound into, and whether each may
 * upload. A viewer is refused before the control plane is asked anything; the answer names the team's apps and
 * never a folder or a binding option, even should the control plane send one; uploads off is said, not an error.
 * Driven through the worker with the seams `connection-shares-door.test.ts` uses.
 */
describe("the team page's list of a connection's folders (rfc §25)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const apps = { first: scopeId.parse(ulid()), second: scopeId.parse(ulid()) };
  const preview = scopeId.parse(ulid());
  const conn = ulid();
  let asked: string[];
  let uploadsOn: boolean;
  let takesUploads: boolean;
  let env: Record<string, unknown>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-connection-folders-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    asked = [];
    uploadsOn = true;
    takesUploads = true;

    await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    const owner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'files', name: 'Files' });
    const viewer = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: viewer, roleKey: 'viewer', node: { tenantId: tenant, scopeId: null } });
    for (const [sub, principal] of [['owner', owner], ['viewer', viewer]] as const) {
      await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    }
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    for (const [key, at] of Object.entries(apps)) {
      await dash.invoke('dashboard/provision-app', { appScopeId: at, verticalSlug: VERTICAL, name: `App ${key}` });
      await dash.invoke('dashboard/mark-app-active', { appScopeId: at });
    }

    const connection = {
      id: conn, tenantId: tenant, vertical: VERTICAL, provider: PROVIDER, label: 'Archive', status: 'active',
      externalAccountRef: null, scopes: [], expiresAt: null, lastOkAt: null, lastError: null,
      lastErrorAt: null, createdAt: '2026-11-01T09:00:00.000Z', ownerScopeId: null, createdBy: owner,
    };
    // A later control plane might send more than the list's fields: a folder and the binding's options here,
    // so the test proves the dashboard passes on only what it names.
    const folder = (s: string, mode: string, setAt: string | null) => ({
      scopeId: s, boundAt: '2026-12-01T00:00:00.000Z', mode, setAt, folder: FOLDER, options: { fileSourceRoot: { bucket: 'archive', prefix: FOLDER } },
    });
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: 'service-token',
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const path = new URL(String(url)).pathname.replace(/^\/api/, '');
          const method = init?.method ?? 'GET';
          if (path === '/tenant-tokens') return Response.json({ token: 'tenant-token' });
          asked.push(`${method} ${path}`);
          if (path === '/verticals') return Response.json({ entries: [], nextCursor: null });
          if (path === `/tenants/${tenant}/connections` && method === 'GET') return Response.json([connection]);
          if (path === `/tenants/${tenant}/connections/${conn}/folders`) {
            if (!uploadsOn) return Response.json({ type: 'about:blank', title: 'not_found', status: 404, code: 'not_found', detail: 'no such route' }, { status: 404, headers: { 'content-type': 'application/problem+json' } });
            if (!takesUploads) return Response.json({ connectionId: conn, takesUploads: false, folders: [], total: 0 });
            return Response.json({
              connectionId: conn,
              takesUploads: true,
              folders: [folder(apps.first, 'read-write', '2026-12-02T00:00:00.000Z'), folder(apps.second, 'read', null), folder(preview, 'read', null)],
              total: 205,
            });
          }
          return Response.json({ error: `unexpected ${method} ${path}` }, { status: 500 });
        },
      },
    };
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = (sub: string, provider = PROVIDER, connection = conn) =>
    app.request(`/api/teams/${tenant}/integrations/${provider}/connections/${connection}/folders`, { headers: { cookie: `sb_session=${sub}` } }, env);

  it('refuses a viewer before the control plane is asked anything', async () => {
    expect((await call('viewer')).status).toBe(403);
    expect(asked).toEqual([]);
  });

  it("names the team's apps with their modes, counts the rest, and carries no folder name or binding option", async () => {
    const res = await call('owner');
    expect(res.status, await res.clone().text()).toBe(200);
    const text = await res.text();
    // The whole body: nothing beside these fields reaches the browser.
    expect(JSON.parse(text)).toEqual({
      offered: true,
      folders: [
        { scopeId: apps.first, name: 'App first', mode: 'read-write', setAt: '2026-12-02T00:00:00.000Z', boundAt: '2026-12-01T00:00:00.000Z' },
        { scopeId: apps.second, name: 'App second', mode: 'read', setAt: null, boundAt: '2026-12-01T00:00:00.000Z' },
      ],
      elsewhere: 1,
      beyond: 202,
    });
    expect(text).not.toContain('Acme Placeholder');
  });

  it('says where uploads are off or the connector takes none, and answers 404 for an unknown connection or a provider that binds no folders', async () => {
    const notOffered = { offered: false, folders: [], elsewhere: 0, beyond: 0 };
    takesUploads = false;
    expect(await (await call('owner')).json()).toEqual(notOffered);
    uploadsOn = false;
    expect(await (await call('owner')).json()).toEqual(notOffered);
    expect((await call('owner', PROVIDER, ulid())).status).toBe(404);
    expect((await call('owner', 'stripe')).status).toBe(404);
  });
});
