import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import type { LakeQueryEngine, ObservabilityReader } from '@substrat-run/control-plane-api';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * #3628: a trace, read for the team the URL names. Anyone on the team follows it through the log
 * lines; the lake's events are asked for only for a caller holding `dashboard:read-event-lake`,
 * and otherwise the answer says the lake was not read. Drives the WORKER, as
 * `lake-events-route.test.ts` does, because the fact under test is that the route asks its gate.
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
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('GET /api/teams/:team/traces/:traceId (#3628)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const appScope = scopeId.parse(ulid());
  const call = ulid();
  const subs = { owner: 'sub-owner', member: 'sub-member' } as const;
  let asked: string[];
  let linesFor: string[];
  const engine: LakeQueryEngine = { async query(sql) { asked.push(sql); return []; } };
  const reader = {
    serviceMetrics: async () => [],
    async traceLines(input: { tenantId: string }) {
      linesFor.push(input.tenantId);
      return {
        events: [{ timestamp: Date.now() - 60_000, source: {
          substrat: 'invocation', tenantId: tenant, scopeId: appScope, vertical: 'ticket0', invocationId: call, operation: 'ticket0/reply',
          status: 201, durationMs: 120, level: 'info', eventCount: 1, traceId: TRACE,
        } }],
        incomplete: false,
      };
    },
  } as unknown as ObservabilityReader;
  const env = () => {
    const plane = tenantPlane(host, staff, { lakeQuery: engine, observability: reader });
    return {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: SERVICE_TOKEN,
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          return plane.request(u.pathname.replace(/^\/api/, '') + u.search, init);
        },
      },
    };
  };
  const get = (role: keyof typeof subs, path: string) =>
    app.request(`/api/teams/${tenant}/traces/${path}`, { headers: { cookie: `sb_session=${subs[role]}` } }, env());
  const at = () => encodeURIComponent(new Date(Date.now() - 60_000).toISOString());

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-trace-route-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    const owner = principalId.parse(ulid());
    await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'trace', name: 'Trace' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    const link = (sub: string, principal: typeof owner) =>
      host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    await link(subs.owner, owner);
    const member = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: member, roleKey: 'member', node: { tenantId: tenant, scopeId: null } });
    await link(subs.member, member);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    asked = [];
    linesFor = [];
  });

  it("an owner follows the trace through the team's lines and its lake events", async () => {
    const res = await get('owner', `${TRACE}?at=${at()}`);
    expect(res.status).toBe(200);
    const view = (await res.json()) as { hops: Array<{ name: string }>; awaiting: unknown[]; sources: Record<string, { state: string }> };
    expect(view.hops.map((h) => h.name)).toEqual(['ticket0/reply']);
    expect(view.sources.lake!.state).toBe('read');
    expect(view.awaiting).toMatchObject([{ kind: 'event', expected: 1, received: 0 }]);
    expect(linesFor).toEqual([tenant]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`WHERE tenant_id = '${tenant}'`);
  });

  it('a member follows it through the lines, and the lake is not asked', async () => {
    const res = await get('member', `${TRACE}?at=${at()}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { sources: Record<string, { state: string }> }).sources.lake!.state).toBe('not-permitted');
    expect(linesFor).toEqual([tenant]);
    expect(asked).toEqual([]);
  });

  it('a staff session on the owner follows it through the lines, and the lake is not asked (#5015)', async () => {
    const opened = vi.spyOn(host, 'getScope').mockImplementation(async (principal, t, s) => {
      const session = await host.admin.beginImpersonation(staff, { tenantId: t, scopeId: s, principal, reason: 'looking into a support case' });
      return host.getImpersonatedScope(session.id, t, s);
    });
    try {
      const res = await get('owner', `${TRACE}?at=${at()}`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { sources: Record<string, { state: string }> }).sources.lake!.state).toBe('not-permitted');
      expect(linesFor).toEqual([tenant]);
      expect(asked).toEqual([]);
    } finally {
      opened.mockRestore();
    }
  });

  it('a malformed trace id is the declaration\'s 400, before the plane is asked', async () => {
    expect((await get('owner', `NOT-A-TRACE?at=${at()}`)).status).toBe(400);
    expect(linesFor).toEqual([]);
  });
});
