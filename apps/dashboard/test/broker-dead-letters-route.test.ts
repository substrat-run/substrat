import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

/**
 * An app's delivery-broker dead letter on the Data tab (#3474): `dashboard:manage-dead-letters` is
 * checked in the dashboard's own scope before the plane is asked, so a member or a viewer never
 * causes a read of the messages' content, and a resend or discard goes to the plane for the team's
 * own app only. The plane behind the service binding is a recorder; its own half (content only for
 * this credential, the admin-log rows) is control-plane-api's `broker-dead-letters.test.ts`.
 * Driven through the WORKER, as `lake-events-route.test.ts` is, because the fact under test is that
 * the route calls its gate.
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

describe('the app dead-letter routes (#3474)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const appScope = scopeId.parse(ulid());
  const subs = { owner: 'sub-owner', admin: 'sub-admin', member: 'sub-member', viewer: 'sub-viewer' } as const;
  const entry = {
    messageId: ulid(), receiver: 'default', kind: 'event', type: 'order.placed', scopeId: appScope,
    committedAt: '2026-11-28T10:00:00.000Z', key: null, attempts: 5, lastStatus: 500,
    deadAt: '2026-11-28T10:05:00.000Z', expiresAt: '2026-12-12T10:05:00.000Z', resends: 0,
    lastError: 'receiver said no', body: '{"payload":"{}"}',
  };
  /** #3877: the plane's queue for the app, with content, as the tenant's credential reads it. */
  const queue = {
    totals: { depth: 1, oldestAt: '2026-11-28T10:00:00.000Z', pausedReceivers: 0, deadLetters: 1 },
    held: 0,
    receivers: [{ receiver: 'default', pending: 1, retrying: 0, dead: 1, oldestAt: '2026-11-28T10:00:00.000Z', state: 'open', blockedUntil: null, failures: 0 }],
    deliveries: [{
      messageId: ulid(), receiver: 'default', kind: 'event', type: 'order.placed', scopeId: appScope, committedAt: '2026-11-28T10:00:00.000Z',
      key: 'order-1', attempts: 0, receivedAt: '2026-11-28T10:00:00.000Z', wait: 'ordering', nextAt: null, lastStatus: null,
      traceId: null, invocationId: null, ttlEndsAt: null, repeatSafe: true, lastError: null, body: '{"payload":"{}"}',
    }],
    content: true,
    environment: 'prod',
  };
  /** Every dead-letter request that reached the plane, as `METHOD path body`. */
  let asks: string[];
  let broker: boolean;
  let env: Record<string, unknown>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-dead-letter-route-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    const owner = principalId.parse(ulid());
    const node = await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'dead', name: 'Dead' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    const link = (sub: string, principal: typeof owner) =>
      host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    await link(subs.owner, owner);
    for (const role of ['admin', 'member', 'viewer'] as const) {
      const p = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: p, roleKey: role, node: { tenantId: tenant, scopeId: null } });
      await link(subs[role], p);
    }
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    await dash.invoke('dashboard/provision-app', { appScopeId: appScope, verticalSlug: 'acme/shop', name: 'Shop' });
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
          if (path === '/scopes') return Response.json({ entries: [], nextCursor: null });
          if (path.endsWith('/broker/queue/resume') || path.endsWith('/broker/queue/send-now')) {
            asks.push(`POST ${path} ${String(init?.body)}`);
            return Response.json({ moved: 1 });
          }
          if (path.endsWith('/broker/queue')) {
            asks.push(`GET ${path}`);
            if (!broker) return Response.json({ type: 'about:blank', title: 'Not Found', status: 404 }, { status: 404 });
            return Response.json(queue);
          }
          if (path.includes('/broker/dead-letters')) {
            asks.push(`${init?.method ?? 'GET'} ${path}${init?.body ? ` ${String(init.body)}` : ''}`);
            if (!broker) return Response.json({ type: 'about:blank', title: 'Not Found', status: 404 }, { status: 404 });
            return path.endsWith('/dead-letters') ? Response.json({ entries: [entry], content: true }) : Response.json({ moved: 1 });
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
    broker = true;
  });

  const call = (role: keyof typeof subs, suffix = '', body?: unknown) =>
    app.request(
      `/api/teams/${tenant}/apps/${appScope}/broker-dead-letters${suffix}`,
      {
        method: body === undefined ? 'GET' : 'POST',
        headers: { cookie: `sb_session=${subs[role]}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );

  it('an owner and an admin read the dead letter with content, for the team’s own app', async () => {
    for (const role of ['owner', 'admin'] as const) {
      const res = await call(role);
      expect(res.status, role).toBe(200);
      expect(await res.json()).toEqual({ available: true, content: true, entries: [entry] });
    }
    expect(asks).toEqual([
      `GET /tenants/${tenant}/scopes/${appScope}/broker/dead-letters`,
      `GET /tenants/${tenant}/scopes/${appScope}/broker/dead-letters`,
    ]);
  });

  it('a member and a viewer are refused before the plane is asked, for a read and a move alike', async () => {
    for (const role of ['member', 'viewer'] as const) {
      expect((await call(role)).status, role).toBe(403);
      expect((await call(role, '/resend', { messageId: entry.messageId })).status, role).toBe(403);
    }
    expect(asks).toEqual([]);
  });

  it('a resend and a discard reach the plane for the named message', async () => {
    expect(await (await call('owner', '/resend', { messageId: entry.messageId })).json()).toEqual({ moved: 1 });
    expect(await (await call('admin', '/discard', { messageId: entry.messageId, receiver: 'default' })).json()).toEqual({ moved: 1 });
    expect(asks).toEqual([
      `POST /tenants/${tenant}/scopes/${appScope}/broker/dead-letters/resend {"messageId":"${entry.messageId}"}`,
      `POST /tenants/${tenant}/scopes/${appScope}/broker/dead-letters/discard {"messageId":"${entry.messageId}","receiver":"default"}`,
    ]);
  });

  it('an app with no broker answers available: false, not an empty dead letter', async () => {
    broker = false;
    expect(await (await call('owner')).json()).toEqual({ available: false, content: false, entries: [] });
  });

  it('the queue (#3877): an owner reads it with content behind the same gate, a member never reaches the plane, and no broker is available: false', async () => {
    const read = (role: keyof typeof subs) =>
      app.request(`/api/teams/${tenant}/apps/${appScope}/broker-queue`, { headers: { cookie: `sb_session=${subs[role]}` } }, env);
    expect(await (await read('owner')).json()).toEqual({ available: true, ...queue });
    expect((await read('member')).status).toBe(403);
    broker = false;
    expect(await (await read('admin')).json()).toEqual({
      available: false,
      totals: { depth: 0, oldestAt: null, pausedReceivers: 0, deadLetters: 0 },
      held: 0,
      receivers: [],
      deliveries: [],
      content: false,
    });
    expect(asks).toEqual([`GET /tenants/${tenant}/scopes/${appScope}/broker/queue`, `GET /tenants/${tenant}/scopes/${appScope}/broker/queue`]);
  });

  it('the queue\'s moves (#3877): resume and send-now reach the plane for the named receiver or message, and a member is refused first', async () => {
    const move = (role: keyof typeof subs, verb: string, body: unknown) =>
      app.request(
        `/api/teams/${tenant}/apps/${appScope}/broker-queue/${verb}`,
        { method: 'POST', headers: { cookie: `sb_session=${subs[role]}`, 'content-type': 'application/json' }, body: JSON.stringify(body) },
        env,
      );
    const messageId = queue.deliveries[0]!.messageId;
    expect((await move('member', 'resume', { receiver: 'default' })).status).toBe(403);
    expect((await move('viewer', 'send-now', { messageId })).status).toBe(403);
    expect(await (await move('owner', 'resume', { receiver: 'default' })).json()).toEqual({ moved: 1 });
    expect(await (await move('admin', 'send-now', { messageId })).json()).toEqual({ moved: 1 });
    expect(asks).toEqual([
      `POST /tenants/${tenant}/scopes/${appScope}/broker/queue/resume {"receiver":"default"}`,
      `POST /tenants/${tenant}/scopes/${appScope}/broker/queue/send-now {"messageId":"${messageId}"}`,
    ]);
  });
});
