import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * The `/api/teams/:teamId/deployments` write routes ask the caller's ROLE (#1595).
 *
 * Every one of them used to authenticate the caller and check the vertical was theirs and
 * stop there, so a `viewer` — who holds `dashboard:read` and nothing else — could promote
 * prod, delete a vertical, or make and reap previews. The dashboard's own scope is the only
 * place a caller's role is known, and nothing below the seam asks: the plane sees the
 * dashboard's credential, not the person.
 *
 * These drive the WORKER — the route, the way a request reaches it — because the fact under
 * test is that a route calls the gate. A test of the `dashboard/authorize-scope-change`
 * operation alone (which #1592's suite has) stays green while a route forgets to invoke it,
 * which is the exact defect. Only the seams the worker cannot run in Node are replaced:
 * `cloudflare:workers` and the Cloudflare host (a SQLite host stands in), and the session
 * verification (the cookie IS the OIDC `sub`). The control plane behind the service binding
 * is the real `createControlPlaneApi` over that same host; only the acts that need a
 * dispatch namespace (promote, previews, hostname bind) are recorded instead of run, so
 * "the plane was never asked" is something a refusal can assert.
 *
 * One test per route per side, on purpose: when one regresses, the name says which.
 */

// The mocks are hoisted above the imports; the host they hand out is set per test.
const shared = vi.hoisted(() => ({ host: null as unknown }));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  // `hostFor` builds one per request and registers the modules on it; the shared SQLite
  // host already carries them, so registration is the one call that must not repeat.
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
  // The session cookie carries the OIDC `sub` directly; an empty one is no session.
  verifySession: async (_env: unknown, token: string | undefined) => (token ? { id: token } : null),
}));

// Named through a variable on purpose: `tsconfig.json` EXCLUDES `src/worker.ts` (it is
// typechecked by `tsconfig.worker.json`, where declaration emit is off), and a literal
// specifier would pull it back into the config that cannot compile it.
const workerModule = '../src/worker.js';
const { default: app, StudioAccess } = (await import(/* @vite-ignore */ workerModule)) as {
  StudioAccess: { prototype: {
    allowed(team: string, subject: string): Promise<boolean>;
    mayApprove(team: string, person: { subject: string } | { principal: string }): Promise<{ allowed: boolean; principal?: string }>;
  } };
  default: { request(path: string, init: RequestInit, env: unknown, ctx?: unknown): Response | Promise<Response> };
};

const PROVIDER = PLATFORM_IDENTITY_PROVIDER;
const staff = platformActorId.parse(ulid());

describe('the team-scoped deployments write routes ask the caller’s role (#1595)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const tenant = tenantId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const peerScope = scopeId.parse(ulid());
  /** What the plane was asked to DO (not to read) — a refused route leaves this empty. */
  let effects: string[];
  /** EVERY request that reached the plane's service binding: reads, ownership lookups, token mints. */
  let planeCalls: string[];
  let env: Record<string, unknown>;

  /** One login per role: the cookie value is its `sub`. */
  const subs = { owner: 'sub-owner', member: 'sub-member', viewer: 'sub-viewer' } as const;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-deployments-role-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    for (const m of MODULES) host.registerModule(m);
    effects = [];
    planeCalls = [];

    const owner = principalId.parse(ulid());
    await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'roles', name: 'Roles' });
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    const link = (sub: string, principal: typeof owner) =>
      host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: sub, principal, tenantId: tenant, scopeId: dashScope });
    await link(subs.owner, owner);
    await (await host.getScope(owner, tenant, dashScope)).invoke('dashboard/provision-app', { appScopeId: peerScope, verticalSlug: 'acme/hr', name: 'HR' });
    for (const role of ['member', 'viewer'] as const) {
      const p = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: p, roleKey: role, node: { tenantId: tenant, scopeId: null } });
      await link(subs[role], p);
    }

    // The vertical the team owns: private, so every act below is self-serve for its owner.
    await host.admin.registerVertical(staff, { slug: 'acme/hr', name: 'HR', source: 'cli', ownerTenant: tenant });

    const plane = tenantPlane(host, staff);
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: SERVICE_TOKEN,
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          const method = init?.method ?? 'GET';
          const path = u.pathname.replace(/^\/api/, '') + u.search;
          planeCalls.push(`${method} ${path}`);
          if ((method === 'POST' || method === 'DELETE') && path.endsWith('/peer-grants')) {
            effects.push(`${method} ${path}`);
            return Response.json({ operationId: ulid(), vertical: 'acme/board-room', calls: method === 'DELETE' ? 'off' : 'on', changed: true, permissions: [] });
          }
          if (method === 'PUT' && path.endsWith('/peer-bindings')) {
            effects.push(`${method} ${path}`);
            return Response.json({ changed: true, previous: null, operationId: ulid() });
          }
          if (method === 'POST' && path.endsWith('/import-cursor')) {
            effects.push(`${method} ${path}`);
            return Response.json({ replayId: ulid(), mode: 'replay', source: { vertical: 'acme/crm', scopeId: peerScope }, previous: null, cursor: null, archived: { journal: 0, deliveries: 0 } });
          }
          const acts =
            (method === 'POST' && /^\/verticals\/[^/]+\/channels\/[^/]+\/promote$/.test(u.pathname.replace(/^\/api/, ''))) ||
            (method === 'POST' && /^\/verticals\/[^/]+\/previews$/.test(u.pathname.replace(/^\/api/, ''))) ||
            (method === 'DELETE' && /^\/verticals\/[^/]+\/previews\/[^/]+$/.test(u.pathname.replace(/^\/api/, ''))) ||
            (method === 'POST' && u.pathname.replace(/^\/api/, '') === '/hostnames');
          if (acts) {
            effects.push(`${method} ${path}`);
            if (u.pathname.endsWith('/promote')) return new Response(null, { status: 204 });
            if (method === 'DELETE') return Response.json({ deleted: 'pr-1' });
            if (u.pathname.endsWith('/previews')) {
              return Response.json({ scopeId: 'S', hostname: 'h', url: 'https://h', versionId: 'v1', reused: false });
            }
            return Response.json(
              { hostname: 'crm-test.example.com', scopeId: 'S', surface: 'app', status: 'verifying', canonical: false, createdAt: '2026-10-18T00:00:00.000Z' },
              { status: 200 },
            );
          }
          // A preview must exist for the domain route to find it; that read is the plane's own list.
          if (method === 'GET' && /^\/verticals\/[^/]+\/previews$/.test(u.pathname.replace(/^\/api/, ''))) {
            return Response.json([
              { scopeId: scopeId.parse(ulid()), tag: 'pr-1', versionId: 'v1', forkedFrom: null, expiresAt: null, hostname: null, url: null },
            ]);
          }
          const res = await plane.request(path, init);
          if (method === 'DELETE' && res.ok) effects.push(`${method} ${path}`);
          return res;
        },
      },
    };
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const asRole = (role: keyof typeof subs, method: string, path: string, body?: unknown) =>
    app.request(
      path,
      {
        method,
        headers: { cookie: `sb_session=${subs[role]}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
      { waitUntil: () => undefined, passThroughOnException: () => undefined },
    );

  it('gates both CLI writes with the current dashboard role before looking up an app or install', async () => {
    const node = { tenantId: tenant, scopeId: null };
    const admin = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: admin, roleKey: 'admin', node });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-admin', principal: admin, tenantId: tenant, scopeId: dashScope });
    const check = async (id: string, expected: number) => {
      const plane = tenantPlane(host, staff, {
        authenticateBuilder: async () => ({ actor: staff, tenantId: tenant, tenantSlug: 'roles', person: { id, verifiedEmail: 'person@example.test' } }),
        appManagement: { allowed: (team, subject) => StudioAccess.prototype.allowed.call({ env }, team, subject) },
      });
      const before = await host.admin.auditLog(staff);
      for (const suffix of ['', `/${ulid()}/update`]) {
        const response = await plane.request(`/tenants/${tenant}/installs${suffix}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(suffix ? {} : { vertical: 'missing' }),
        });
        expect(response.status).toBe(expected);
      }
      expect(await host.admin.auditLog(staff)).toEqual(before);
    };
    for (const id of [subs.owner, 'sub-admin', subs.member]) await check(id, 404);
    for (const id of [subs.viewer, 'stranger']) await check(id, 403);
    const member = (await host.admin.resolveIdentity(tenant, PROVIDER, subs.member))!.principal;
    await host.admin.unassignRole(staff, { principalId: member, roleKey: 'member', node });
    await check(subs.member, 403);
  });

  it('resolves Studio membership and checks current app management access for each call', async () => {
    const allowed = (subject: string) => StudioAccess.prototype.allowed.call({ env }, tenant, subject);
    const admin = principalId.parse(ulid());
    const node = { tenantId: tenant, scopeId: null };
    await host.admin.assignRole(staff, { principalId: admin, roleKey: 'admin', node });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-admin', principal: admin, tenantId: tenant, scopeId: dashScope });
    const before = await host.admin.auditLog(staff);
    const scopeReads = await host.admin.accessLog(staff, { method: 'listScopes' });
    expect(await allowed('sub-admin')).toBe(true);
    expect(await allowed(subs.owner)).toBe(true);
    expect(await allowed(subs.member)).toBe(true);
    expect(await allowed(subs.viewer)).toBe(false);
    expect(await allowed('unknown')).toBe(false);
    expect(await host.admin.auditLog(staff)).toEqual(before);
    expect(await host.admin.accessLog(staff, { method: 'listScopes' })).toEqual(scopeReads);
    const member = (await host.admin.resolveIdentity(tenant, PROVIDER, subs.member))!.principal;
    await host.admin.unassignRole(staff, { principalId: member, roleKey: 'member', node });
    expect(await allowed(subs.member)).toBe(false);
  });

  it('answers who may approve a publish from the role held now: an owner or admin, by sign-in or by principal', async () => {
    const ask = (person: { subject: string } | { principal: string }) => StudioAccess.prototype.mayApprove.call({ env }, tenant, person);
    const principalOf = async (sub: string) => (await host.admin.resolveIdentity(tenant, PROVIDER, sub))!.principal;
    const [owner, member] = [await principalOf(subs.owner), await principalOf(subs.member)];
    expect(await ask({ subject: subs.owner })).toEqual({ allowed: true, principal: owner });
    expect(await ask({ principal: owner })).toEqual({ allowed: true, principal: owner });
    // A member manages apps, and still may not approve one.
    for (const person of [{ subject: subs.member }, { principal: member }, { subject: subs.viewer }, { subject: 'unknown' }, { principal: principalId.parse(ulid()) }]) {
      expect(await ask(person)).toEqual({ allowed: false });
    }
    const node = { tenantId: tenant, scopeId: null };
    await host.admin.assignRole(staff, { principalId: member, roleKey: 'admin', node });
    expect(await ask({ principal: member })).toEqual({ allowed: true, principal: member });
    await host.admin.unassignRole(staff, { principalId: member, roleKey: 'admin', node });
    expect(await ask({ principal: member })).toEqual({ allowed: false });
  });

  it('checks a legacy owner in this team without repeating inventory reads on each poll', async () => {
    const owner = (await host.admin.resolveIdentity(tenant, PROVIDER, subs.owner))!.principal;
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'legacy', principal: owner, tenantId: tenant });
    expect(await host.admin.resolveIdentity(tenant, PROVIDER, 'legacy')).toEqual({ principal: owner, scopeId: null });
    const check = () => StudioAccess.prototype.allowed.call({ env }, tenant, 'legacy');
    expect(await check()).toBe(true);
    const reads = await host.admin.accessLog(staff, { method: 'listScopes' });
    expect(await check()).toBe(true);
    expect(await host.admin.accessLog(staff, { method: 'listScopes' })).toEqual(reads);
  });

  it('does not expose the named Studio check over HTTP', async () => {
    for (const method of ['GET', 'POST']) {
      const response = await asRole('owner', method, '/api/StudioAccess/allowed');
      expect(response.status).toBe(404);
    }
  });

  describe('source clone', () => {
    const credential = 'fixture-source-access';
    const clone = (role: keyof typeof subs, slug = 'hr') => app.request(
      `/api/clone/${tenant}?slug=${encodeURIComponent(slug)}`,
      { headers: { authorization: `Bearer ${subs[role]}`, accept: 'application/vnd.substrat.clone+json' } },
      env, { waitUntil: () => undefined, passThroughOnException: () => undefined },
    );
    beforeEach(() => {
      const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(() => undefined));
      return () => {
        const captured = logs.flatMap((log) => log.mock.calls);
        for (const log of logs) log.mockRestore();
        expect(JSON.stringify(captured)).not.toContain(credential);
        expect(String(captured)).not.toContain(credential);
      };
    });
    const issue = vi.fn(async () => ({ plaintext: credential }));
    const remote = 'https://test.artifacts.cloudflare.net/project';
    beforeEach(async () => {
      issue.mockClear();
      // Exercise the service boundaries with the real handlers, replacing the provider binding.
      const planePath = new URL('../../control-plane/src/project-clone.ts', import.meta.url).pathname;
      const builderPath = new URL('../../builder/src/project-repository.ts', import.meta.url).pathname;
      const { projectClone } = await import(/* @vite-ignore */ planePath);
      const { cloneRepository } = await import(/* @vite-ignore */ builderPath);
      env.CONTROL_PLANE_SVC = {
        fetch: async (url: string, init: RequestInit) => {
          const req = new Request(url, init);
          if (new URL(url).pathname === '/api/auth/whoami') {
            return Response.json({ user: { id: req.headers.get('authorization')!.slice(7) } });
          }
          expect(new URL(url).pathname).toBe('/internal/project-clone');
          return projectClone(req, staff, host.admin, SERVICE_TOKEN, {
            fetch: async (builder: Request) => {
              expect(builder.headers.get('x-substrat-tenant')).toBe(tenant);
              expect(new URL(builder.url).searchParams.get('slug')).toBe('acme/hr');
              if (builder.method === 'GET') return Response.json({ status: { state: 'artifacts', projectId: 'one', branch: 'main' } });
              expect(new URL(builder.url).searchParams.get('projectId')).toBe('one');
              const result = await cloneRepository({
                get: async (name: string) => {
                  expect(name).toBe('project');
                  return { info: async () => ({ remote }), createToken: issue, [Symbol.dispose]() {} };
                },
              }, { id: 'one', repository: { kind: 'artifacts', name: 'project', remote, branch: 'main' } });
              expect(result.headers.get('cache-control')).toBe('no-store');
              return result;
            },
          });
        },
      };
    });

    it('refuses a CLI bearer asserting a principal directly to the plane', async () => {
      const service = env.CONTROL_PLANE_SVC as { fetch(url: string, init: RequestInit): Promise<Response> };
      const response = await service.fetch('https://control-plane/internal/project-clone', {
        method: 'POST',
        headers: { authorization: 'Bearer sub-member' },
        body: JSON.stringify({ tenantId: tenant, principal: principalId.parse(ulid()), slug: 'acme/hr' }),
      });
      expect(response.status).toBe(403);
      expect(issue).not.toHaveBeenCalled();
    });

    it('refuses viewers before issuance', async () => {
      expect((await clone('viewer')).status).toBe(403);
      const rows = await host.admin.auditLog(staff, { tenantId: tenant });
      expect(rows.filter((row) => row.action === 'issueProjectClone')).toEqual([]);
      expect(issue).not.toHaveBeenCalled();
    });

    it('checks the live role even on the same login and audits only the issued read', async () => {
      const member = (await host.admin.resolveIdentity(tenant, PROVIDER, subs.member))!.principal;
      const response = await clone('member');
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toMatchObject({ slug: 'acme/hr', access: { authorization: `Bearer ${credential}` } });
      expect(issue).toHaveBeenCalledWith('read', 600);
      await host.admin.unassignRole(staff, { principalId: member, roleKey: 'member', node: { tenantId: tenant, scopeId: null } });
      expect((await clone('member')).ok).toBe(false);
      expect(issue).toHaveBeenCalledTimes(1);
      const audit = await host.admin.auditLog(staff, { tenantId: tenant });
      const grants = audit.filter((r) => r.action === 'issueProjectClone');
      const operationId = (grants[0]!.after as { operationId: string }).operationId;
      expect(operationId).toBeTruthy();
      expect(grants).toMatchObject([
        { after: { phase: 'intent', operationId, projectId: 'one', principal: member } },
        {
          at: expect.any(String), actor: staff, onBehalfOf: { tenantId: tenant, principal: member },
          after: { phase: 'applied', operationId, principal: member, slug: 'acme/hr', projectId: 'one' },
        },
      ]);
      expect(JSON.stringify(audit)).not.toContain(credential);
    });

    it.each(['intent', 'applied'])('withholds credentials when the %s audit write fails', async (failure) => {
      const original = host.admin.attributed!.bind(host.admin);
      const spy = vi.spyOn(host.admin, 'attributed').mockImplementation((who) => {
        const view = original(who);
        const write = view.recordProjectClone!.bind(view);
        view.recordProjectClone = async (actor, entry) => {
          if (entry.phase === failure) throw new Error(credential);
          await write(actor, entry);
        };
        return view;
      });
      try {
        const response = await clone('member');
        expect(response.status).toBe(503);
        expect(await response.text()).not.toContain(credential);
        expect(issue).toHaveBeenCalledTimes(failure === 'intent' ? 0 : 1);
        const rows = (await host.admin.auditLog(staff, { tenantId: tenant })).filter((r) => r.action === 'issueProjectClone');
        expect(rows).toMatchObject(failure === 'intent' ? [] : [{ after: { phase: 'intent', projectId: 'one', operationId: expect.any(String) } }]);
      } finally { spy.mockRestore(); }
    });

    it('never relays or logs provider diagnostics', async () => {
      issue.mockRejectedValueOnce(new Error(credential));
      const response = await clone('member');
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain(credential);
    });

    it('fails closed when the role cannot be read', async () => {
      const read = vi.spyOn(host, 'getScope').mockRejectedValue(new Error('unavailable'));
      try {
        expect((await clone('member')).ok).toBe(false);
        expect(read).toHaveBeenCalled();
        expect(issue).not.toHaveBeenCalled();
      } finally { read.mockRestore(); }
    });

    it('answers foreign and unknown slugs identically', async () => {
      const other = tenantId.parse(ulid());
      await provisionDashboard(host, { tenantId: other, scopeId: scopeId.parse(ulid()), owner: principalId.parse(ulid()), slug: 'other', name: 'Other' });
      await host.admin.registerVertical(staff, { slug: 'other/todo', name: 'Todo', source: 'cli', ownerTenant: other });
      const foreign = await clone('member', 'other/todo');
      const unknown = await clone('member', 'missing');
      expect(foreign.status).toBe(404);
      expect(unknown.status).toBe(404);
      expect(await foreign.text()).toEqual(await unknown.text());
      expect(issue).not.toHaveBeenCalled();
    });
  });

  /** The declared routes name their team in the path (#2170). */
  const inTeam = `/api/teams/${tenant}`;
  it('email sending: a viewer can read but cannot change it; an owner can enable and revoke', async () => {
    const path = `${inTeam}/apps/${peerScope}/email-sender`;
    const read = await asRole('viewer', 'GET', path);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ slug: 'acme/hr', emailSender: false });
    planeCalls.length = 0;
    const refused = await asRole('viewer', 'POST', path, { granted: true });
    expect(refused.status).toBe(403);
    expect(planeCalls).toEqual([]);
    for (const granted of [true, false]) {
      const changed = await asRole('owner', 'POST', path, { granted });
      expect(changed.status).toBe(200);
      expect(await changed.json()).toEqual({ slug: 'acme/hr', emailSender: granted });
      expect((await host.admin.listVerticals(staff)).find((v) => v.slug === 'acme/hr')?.emailSender).toBe(granted);
    }
    expect((await asRole('owner', 'POST', `${inTeam}/apps/${ulid()}/email-sender`, { granted: true })).status).toBe(404);
  });

  const PROMOTE = ['POST', `${inTeam}/deployments/acme%2Fhr/promote`, { channel: 'prod', versionId: 'v1' }] as const;
  const DELETE = ['DELETE', `${inTeam}/deployments/acme%2Fhr`, undefined] as const;
  const PREVIEW_CREATE = ['POST', `${inTeam}/deployments/acme%2Fhr/previews`, { tag: 'pr-1', versionId: 'v1' }] as const;
  const PREVIEW_DELETE = ['DELETE', `${inTeam}/deployments/acme%2Fhr/previews/pr-1`, undefined] as const;
  const PREVIEW_DOMAIN = ['POST', `${inTeam}/deployments/acme%2Fhr/previews/pr-1/domain`, { domain: 'crm-test.example.com' }] as const;

  async function refused(call: readonly [string, string, unknown]) {
    const res = await asRole('viewer', call[0], call[1], call[2]);
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/permission denied/i);
    // Refused BEFORE the plane was contacted at all — not after an ownership read, not after
    // a token mint. `effects` alone would stay green with the gate moved below a read.
    expect(planeCalls).toEqual([]);
    expect(effects).toEqual([]);
  }

  async function allowed(call: readonly [string, string, unknown], expectStatus: number[]) {
    // The twin: the roles that manage the team's apps go through the SAME route.
    for (const role of ['owner', 'member'] as const) {
      const res = await asRole(role, call[0], call[1], call[2]);
      expect(expectStatus, `${role}: ${call[0]} ${call[1]} → ${res.status} ${await res.clone().text()}`).toContain(res.status);
    }
    expect(effects.length).toBeGreaterThan(0);
  }

  it('peer switch: a viewer cannot cut off or restore access', async () => {
    for (const to of ['on', 'off']) {
      await refused(['POST', `${inTeam}/apps/${peerScope}/peers/switch`, { vertical: 'acme/board-room', to, reason: 'review' }]);
    }
  });
  it('peer switch: an owner and member can change access to their app', async () => {
    await allowed(['POST', `${inTeam}/apps/${peerScope}/peers/switch`, { vertical: 'acme/board-room', to: 'off', reason: 'review' }], [200]);
  });
  it('peer switch: a manager cannot address an app outside the team', async () => {
    expect((await asRole('owner', 'POST', `${inTeam}/apps/${ulid()}/peers/switch`, { vertical: 'acme/board-room', to: 'off', reason: 'review' })).status).toBe(404);
    expect(planeCalls).toEqual([]);
  });

  it('peer binding: only app managers can choose or clear a target in their team', async () => {
    const route = `${inTeam}/apps/${peerScope}/peers/binding`;
    const body = { vertical: 'acme/crm', targetScopeId: null };
    await refused(['PUT', route, body]);
    await allowed(['PUT', route, body], [200]);
    planeCalls.length = 0;
    expect((await asRole('owner', 'PUT', `${inTeam}/apps/${ulid()}/peers/binding`, body)).status).toBe(404);
    expect(planeCalls).toEqual([]);
  });

  // -- the replay lever (#1705 PR 3) -------------------------------------------

  const REPLAY = {
    mode: 'replay',
    from: 'acme/crm',
    after: null,
    acknowledge: 'rerun-handlers',
    reason: 'the app lost a day',
  };
  it('replay lever: a viewer cannot move an edge', async () => {
    await refused(['POST', `${inTeam}/apps/${peerScope}/edges/move`, REPLAY]);
  });
  it('replay lever: an owner and member can replay into their app', async () => {
    await allowed(['POST', `${inTeam}/apps/${peerScope}/edges/move`, REPLAY], [200]);
  });
  it('replay lever: a manager cannot address an app outside the team', async () => {
    expect((await asRole('owner', 'POST', `${inTeam}/apps/${ulid()}/edges/move`, REPLAY)).status).toBe(404);
    expect(effects).toEqual([]);
  });
  it('replay lever: without its acknowledgement it is refused in words, and the plane is never asked to move', async () => {
    const { acknowledge: _, ...bare } = REPLAY;
    const res = await asRole('owner', 'POST', `${inTeam}/apps/${peerScope}/edges/move`, bare);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('anything they send or call outside this app happens again');
    expect(effects).toEqual([]);
  });

  // -- promote ---------------------------------------------------------------

  it('promote: a viewer is refused', async () => {
    await refused(PROMOTE);
  });
  it('promote: an owner and a member still promote', async () => {
    await allowed(PROMOTE, [200]);
  });

  // -- delete the vertical ---------------------------------------------------

  it('delete vertical: a viewer is refused, and the vertical is still there', async () => {
    await refused(DELETE);
    expect((await host.admin.listVerticals(staff)).map((v) => v.slug)).toContain('acme/hr');
  });
  it('delete vertical: an owner still deletes it', async () => {
    // Owner alone: a second delete would find nothing to delete, which is not what is asked.
    const res = await asRole('owner', ...DELETE);
    expect(res.status).toBe(200);
    expect((await host.admin.listVerticals(staff)).map((v) => v.slug)).not.toContain('acme/hr');
  });
  it('delete vertical: a member still deletes it', async () => {
    const res = await asRole('member', ...DELETE);
    expect(res.status).toBe(200);
    expect((await host.admin.listVerticals(staff)).map((v) => v.slug)).not.toContain('acme/hr');
  });

  // -- create a preview ------------------------------------------------------

  it('create preview: a viewer is refused', async () => {
    await refused(PREVIEW_CREATE);
  });
  it('create preview: an owner and a member still create one', async () => {
    await allowed(PREVIEW_CREATE, [201]);
  });

  // -- reap a preview --------------------------------------------------------

  it('reap preview: a viewer is refused', async () => {
    await refused(PREVIEW_DELETE);
  });
  it('reap preview: an owner and a member still reap one', async () => {
    await allowed(PREVIEW_DELETE, [200]);
  });

  // -- a preview's custom domain ---------------------------------------------

  it('preview domain: a viewer is refused', async () => {
    await refused(PREVIEW_DOMAIN);
  });
  it('preview domain: an owner and a member still bind one', async () => {
    await allowed(PREVIEW_DOMAIN, [201]);
  });
});
