import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { BEARER_TTL_MS, REFUSED_TTL_MS, bearerMayCall, bearerToken, bearerUser, newBearerMemo } from '../src/cli-bearer.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * The CLI's sign-in as a caller of the dashboard's team reads (the Substrat pane, `substrat
 * dashboard`): the control plane says whose token it is, the team resolves as for the cookie,
 * and anything but a read is refused.
 */

/** A control plane's whoami, answering `tokens` and counting what it was asked. */
function whoami(tokens: Record<string, string>) {
  const asked: string[] = [];
  const ask = async (token: string) => {
    asked.push(token);
    const id = tokens[token];
    return Response.json({ user: id ? { id, email: `${id}@example.com` } : null, tenants: [] });
  };
  return { asked, ask };
}

describe('bearerUser', () => {
  it('asks the control plane once per token, keyed by its hash, and again once the answer is old', async () => {
    const plane = whoami({ 'tok-a': 'sub-a' });
    const memo = newBearerMemo();
    expect(await bearerUser(plane.ask, 'Bearer tok-a', memo, 0)).toEqual({ id: 'sub-a', email: 'sub-a@example.com' });
    expect(await bearerUser(plane.ask, 'bearer tok-a', memo, BEARER_TTL_MS - 1)).toMatchObject({ id: 'sub-a' });
    expect(plane.asked).toEqual(['tok-a']);
    // The memo holds a digest of the token, never the token.
    expect([...memo.entries.keys()].some((k) => k.includes('tok-a'))).toBe(false);
    await bearerUser(plane.ask, 'Bearer tok-a', memo, BEARER_TTL_MS);
    expect(plane.asked).toEqual(['tok-a', 'tok-a']);
  });

  it('a refused token is nobody, and is asked about again after a shorter wait', async () => {
    const plane = whoami({});
    const memo = newBearerMemo();
    expect(await bearerUser(plane.ask, 'Bearer nope', memo, 0)).toBeNull();
    expect(await bearerUser(plane.ask, 'Bearer nope', memo, REFUSED_TTL_MS - 1)).toBeNull();
    expect(plane.asked).toHaveLength(1);
    await bearerUser(plane.ask, 'Bearer nope', memo, REFUSED_TTL_MS);
    expect(plane.asked).toHaveLength(2);
  });

  it('a plane that cannot answer is nobody, and is not remembered', async () => {
    const memo = newBearerMemo();
    const down = async () => new Response('bad gateway', { status: 502 });
    expect(await bearerUser(down, 'Bearer tok-a', memo, 0)).toBeNull();
    const throws = async () => Promise.reject(new Error('no binding'));
    expect(await bearerUser(throws, 'Bearer tok-a', memo, 0)).toBeNull();
    expect(memo.entries.size).toBe(0);
    expect(await bearerUser(undefined, 'Bearer tok-a', memo, 0)).toBeNull();
  });

  it('reads only a bearer header, and lets it read only', () => {
    for (const h of [undefined, null, '', 'Basic dXNlcg==', 'Bearer', 'Bearer a b']) expect(bearerToken(h)).toBeUndefined();
    expect(bearerToken('Bearer abc.def ')).toBe('abc.def');
    expect(['GET', 'HEAD'].every(bearerMayCall)).toBe(true);
    expect(['POST', 'PUT', 'PATCH', 'DELETE'].some(bearerMayCall)).toBe(false);
  });
});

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

describe("the team routes, read with the CLI's sign-in", () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const stranger = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const app1 = scopeId.parse(ulid());
  let planeCalls: string[];
  let whoamiCalls: string[];
  let login: string;
  let legacy: boolean;
  let background: Promise<unknown>[];
  let env: Record<string, unknown>;
  /** A fresh token per test: the dashboard remembers a token's login for the whole isolate. */
  let token: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-cli-bearer-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    planeCalls = [];
    whoamiCalls = [];
    login = 'sub-owner';
    legacy = false;
    background = [];
    token = `cli-${ulid()}`;

    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    await host.admin.createTenant(staff, { id: stranger, slug: 'stranger', name: 'Stranger' });
    const p = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner: p, slug: 'first', name: 'first' });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-owner', principal: p, tenantId: tenant, scopeId: dashScope });
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId: app1, verticalSlug: 'acme/widgets', name: 'widgets' });

    const plane = tenantPlane(host, staff);
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: SERVICE_TOKEN,
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          if (u.pathname === '/api/auth/whoami') {
            const asked = bearerToken(new Headers(init?.headers).get('authorization')) ?? '';
            whoamiCalls.push(asked);
            if (u.search !== '?identityOnly=1') return new Response(null, { status: 400 });
            const user = asked === token ? { id: login } : null;
            return Response.json(legacy ? { user, tenants: [{ id: stranger, slug: 'stranger', name: 'Stranger' }] } : { user });
          }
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

  const call = (path: string, init: RequestInit = {}) =>
    app.request(path, init, env, { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined });
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  it('accepts a CLI bearer for the workspace list without opening account writes', async () => {
    expect((await call('/api/workspaces/deployments')).status).toBe(401);
    const headers = bearer(token);
    const res = await call('/api/workspaces/deployments', { headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject([{ id: tenant, deployments: [] }]);
    expect((await call('/api/me', { headers })).status).toBe(401);
    expect((await call('/api/teams', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'New' }),
    })).status).toBe(401);
    expect(whoamiCalls).toEqual([token]);
  });

  it.each([false, true])('a login without membership sees nothing (legacy plane: %s)', async (oldPlane) => {
    login = 'sub-nobody';
    legacy = oldPlane;
    const headers = bearer(token);
    const res = await call('/api/workspaces/deployments', { headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect((await call(`/api/teams/${stranger}/apps`, { headers })).status).toBe(401);
    expect(planeCalls).toEqual([]);
  });

  it('ignores the tenant list returned by an older plane', async () => {
    legacy = true;
    const res = await call('/api/workspaces/deployments', { headers: bearer(token) });
    expect(await res.json()).toEqual([{ id: tenant, slug: 'first', name: 'first', deployments: [] }]);
  });

  it("answers a read as the person the token signs in, through the team's own resolution", async () => {
    const res = await call(`/api/teams/${tenant}/apps`, { headers: bearer(token) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entries: Array<{ app_scope_id: string }> };
    expect(body.entries.map((a) => a.app_scope_id)).toEqual([app1]);
    // A second read within the minute does not ask the control plane again.
    expect((await call(`/api/teams/${tenant}/apps/${app1}/failures`, { headers: bearer(token) })).status).toBe(200);
    expect(whoamiCalls).toEqual([token]);
  });

  it('a token the plane does not know is a 401, and a team the person is not in a 404', async () => {
    expect((await call(`/api/teams/${tenant}/apps`, { headers: bearer('stolen-or-expired') })).status).toBe(401);
    expect((await call(`/api/teams/${tenant}/apps`, {})).status).toBe(401);
    expect((await call(`/api/teams/${stranger}/apps`, { headers: bearer(token) })).status).toBe(404);
  });

  it('refuses every write with it, before anything reaches the plane', async () => {
    for (const [method, path] of [
      ['POST', `/api/teams/${tenant}/apps/${app1}/retry`],
      ['POST', `/api/teams/${tenant}/apps/${app1}/members`],
      ['DELETE', `/api/teams/${tenant}/apps/${app1}/env/API_KEY`],
    ] as const) {
      planeCalls = [];
      const res = await call(path, { method, headers: { ...bearer(token), 'content-type': 'application/json' }, body: '{}' });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(planeCalls, `${method} ${path}`).toEqual([]);
    }
  });

  it('a session cookie, where one is sent, decides alone', async () => {
    // The cookie names nobody in this team; the bearer beside it would. The cookie wins.
    const res = await call(`/api/teams/${tenant}/apps`, { headers: { ...bearer(token), cookie: 'sb_session=sub-nobody' } });
    expect(res.status).not.toBe(200);
    expect(whoamiCalls).toEqual([]);
  });
});
