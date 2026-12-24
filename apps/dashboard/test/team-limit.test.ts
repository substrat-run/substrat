import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { NOT_BILLABLE_ENTITLEMENT, PAYMENT_METHOD_ENTITLEMENT, PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES } from '../src/index.js';
import { TEAM_LIMIT_DETAIL, TEAM_LIMIT_REASON } from '../src/team-limit.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * D-88's team limit (#3186), through `POST /api/teams`: a login may create a team when it owns none,
 * or when a team it OWNS has an unexpired `payment-method`.
 *
 * The dashboard's directory and the control plane's are two hosts here, as they are two Durable
 * Objects in a deployment. The card is granted on the plane alone, so a limit that asked the
 * dashboard's own directory would refuse a team that has paid.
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
      return new Proxy(shared.host as object, {
        get(t, key) {
          if (key === 'registerModule') return () => undefined;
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
  verifySession: async (_env: unknown, token: string | undefined) => (token ? { id: token, email: `${token}@team.test`, emailVerified: true } : null),
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

describe('team limit', () => {
  const staff = platformActorId.parse(ulid());
  const dir = mkdtempSync(join(tmpdir(), 'substrat-team-limit-'));
  const dashboard = new SqliteScopeHost({ dir: join(dir, 'dashboard') });
  const plane = new SqliteScopeHost({ dir: join(dir, 'plane') });
  let planeDown: boolean;
  let env: Record<string, unknown>;

  beforeAll(async () => {
    shared.host = dashboard;
    for (const m of MODULES) dashboard.registerModule(m);
    for (const host of [dashboard, plane]) await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
    const api = tenantPlane(plane, staff);
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: SERVICE_TOKEN,
      BILLING_TEAM_LIMIT: 'on',
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          if (planeDown) return new Response('down', { status: 500 });
          return api.request(u.pathname.replace(/^\/api/, '') + u.search, init);
        },
      },
    };
  });
  beforeEach(() => {
    planeDown = false;
  });
  afterAll(async () => {
    await dashboard.close();
    await plane.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const create = async (sub: string) => {
    const res = await app.request(
      '/api/teams',
      { method: 'POST', headers: { cookie: `sb_session=${sub}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: `${sub} team` }) },
      env,
    );
    return { status: res.status, body: (await res.json()) as { teamId?: string; detail?: string; reason?: string } };
  };
  const firstTeam = async (sub: string): Promise<TenantId> => {
    const made = await create(sub);
    expect(made.status).toBe(201);
    return tenantId.parse(made.body.teamId);
  };
  const refused = { status: 403, body: expect.objectContaining({ reason: TEAM_LIMIT_REASON, detail: TEAM_LIMIT_DETAIL }) };
  const card = (team: TenantId, expiresAt: string | null) => plane.admin.grantEntitlement(staff, team, PAYMENT_METHOD_ENTITLEMENT, { expiresAt });

  it('refuses a second team until the control plane holds a current card for a team the login owns', async () => {
    const mine = await firstTeam('sam');
    // Sam is also in Alex's team, which has a card, as a viewer: not Sam's team, so not Sam's card.
    const theirs = await firstTeam('alex');
    await card(theirs, null);
    const sam = principalId.parse(ulid());
    await dashboard.admin.assignRole(staff, { principalId: sam, roleKey: 'viewer', node: { tenantId: theirs, scopeId: null } });
    await dashboard.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'sam', principal: sam, tenantId: theirs });
    expect(await create('sam')).toEqual(refused);

    await card(mine, '2026-12-01T00:00:00.000Z');
    expect(await create('sam')).toEqual(refused);

    await card(mine, null);
    expect((await create('sam')).status).toBe(201);
  });

  it('lets an owner through whose team staff marked not billable, since it is never asked for a card (D-88)', async () => {
    const mine = await firstTeam('lee');
    expect(await create('lee')).toEqual(refused);
    await plane.admin.grantEntitlement(staff, mine, NOT_BILLABLE_ENTITLEMENT, { expiresAt: null, plan: 'internal demo team' });
    expect((await create('lee')).status).toBe(201);
  });

  it('lets the team through when the control plane cannot be read', async () => {
    await firstTeam('kim');
    planeDown = true;
    expect((await create('kim')).status).toBe(201);
  });
});
