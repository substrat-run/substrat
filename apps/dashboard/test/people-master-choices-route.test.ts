import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { stableDeploymentRefFor } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';
import { walkAll } from '../src/walk-all.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * K-63: the install form's choice of master, driven through the route over a real control plane.
 * Notes takes its people from Todo; the form asks which of the team's Todo installs only when there
 * are several, so the read names the master and lists exactly the installs the control plane would
 * bind (the tenant-pinned spelling included, another tenant's never). The install route reads the same
 * preflight for the app's contract plan, and refuses there an install its binding would refuse.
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

describe("the install form's choice of master (K-63)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  let env: Record<string, unknown>;
  let background: Promise<unknown>[];
  /** While set, the control plane cannot list the team's live scopes. */
  let scopesUnreadable = false;
  const tenant = tenantId.parse(ulid());
  const owner = principalId.parse(ulid());
  const dashScope = scopeId.parse(ulid());
  const otherTenant = tenantId.parse(ulid());

  /** Register `slug`, listed, and serve one admitted version of it carrying `manifest`. */
  const served = async (slug: string, manifest: Record<string, unknown>) => {
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', listed: true });
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${slug}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug}-${id.toLowerCase()}`, manifestJson: JSON.stringify({ doClasses: ['ScopeDO'], ...manifest }),
    });
    await host.admin.admitVersion(staff, id).catch(() => undefined);
    await host.admin.setVerticalServing(staff, slug, { ref: stableDeploymentRefFor(slug), versionId: id, doClasses: ['ScopeDO'], migrationTag: 'v1' });
  };
  const install = async (t: typeof tenant, vertical: string): Promise<ScopeId> => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical, name: `${vertical} ${id.slice(-4)}` });
    await host.admin.activateScope(staff, t, id);
    return id;
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-people-choices-route-'));
    host = new SqliteScopeHost({ dir });
    shared.host = host;
    background = [];
    scopesUnreadable = false;
    for (const m of MODULES) host.registerModule(m);
    await host.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    await provisionDashboard(host, { tenantId: tenant, scopeId: dashScope, owner, slug: 'first', name: 'first' });
    await host.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-owner', principal: owner, tenantId: tenant, scopeId: dashScope });
    await host.admin.createTenant(staff, { id: otherTenant, slug: 'second', name: 'second' });
    await served('todo', { calls: ['notes'] });
    await served('notes', { calls: ['todo'], people: { master: 'todo' } });

    const plane = tenantPlane(host, staff);
    env = {
      SCOPE: {},
      CONTROL_PLANE: {},
      SESSION_SECRET: 'test-session-secret',
      CP_SERVICE_TOKEN: SERVICE_TOKEN,
      PLATFORM_BASE_DOMAINS: 'substrat.run', PLATFORM_HOSTNAME_DOMAIN: 'substrat.run',
      CONTROL_PLANE_SVC: {
        fetch: async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          // The one round trip to the app's own script, which no node suite runs.
          if (/\/verticals\/[^/]+\/instances$/.test(u.pathname)) return Response.json({}, { status: 201 });
          if (scopesUnreadable && u.pathname.endsWith('/scopes') && u.searchParams.get('status') === 'active') return new Response('', { status: 503 });
          return plane.request(u.pathname.replace(/^\/api/, '') + u.search, init);
        },
      },
    };
  });

  afterEach(async () => {
    await Promise.allSettled(background);
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = async (path: string, body: Record<string, unknown>) => {
    const res = await app.request(
      `/api/teams/${tenant}/${path}`,
      { method: 'POST', headers: { cookie: `sb_session=sub-owner; sb_team=${tenant}`, 'content-type': 'application/json' }, body: JSON.stringify(body) },
      env,
      { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined },
    );
    return [res.status, await res.text()] as const;
  };

  const choices = async (verticalSlug: string) => {
    const res = await app.request(
      `/api/teams/${tenant}/install/people-master?verticalSlug=${encodeURIComponent(verticalSlug)}`,
      { headers: { cookie: `sb_session=sub-owner; sb_team=${tenant}` } },
      env,
      { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined },
    );
    expect(res.status).toBe(200);
    return (await res.json()) as { master: string | null; candidates: Array<{ scopeId: string; name: string }> };
  };

  // Over the 1 s node budget: three reads through the worker route, each reaching a real control
  // plane for the preflight, the tenant and its scopes, as `peers-route.test.ts`'s cases do (2.5-3.6 s
  // locally under load). The explicit timeout keeps it well clear of vitest's 5 s default.
  it("names the master and lists every live install of it in this team, the pinned spelling included and another team's never", { timeout: 15_000 }, async () => {
    const a = await install(tenant, 'todo');
    const pinned = await install(tenant, 'first/todo');
    await install(otherTenant, 'todo');
    const archived = await install(tenant, 'todo');
    await host.admin.archiveScope(staff, tenant, archived);

    const read = await choices('notes');
    expect(read.master).toBe('todo');
    expect(read.candidates.map((c) => c.scopeId).sort()).toEqual([a, pinned].sort());
    // An app that names no master offers no choice; nor does one this team cannot read.
    expect(await choices('todo')).toEqual({ master: null, candidates: [] });
    expect(await choices('unknown-app')).toEqual({ master: null, candidates: [] });
  });

  it('offers the contract choice the install owes, and refuses, before anything is made, an install the binding would refuse (app-contracts §6)', async () => {
    const person = '@substrat/identity.person@1';
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    const type = (name: string, children: string[]) => ({ name, modules: ['shelf'], roles: [], stores: [], children, accepts: ['direct'] });
    const typed = { registry: { scopeTypes: [type('home', ['store']), type('store', [])] } };
    await served('shelf', { ...typed, model: { entities: {}, offers: { [person]: { operations: { resolve: { operation: 'shelf/resolve', input: shape, output: shape } } } } } });
    await served('label', { model: { entities: {}, plugin: true, uses: { [person]: { operations: { resolve: { input: shape, output: shape } } } } } });
    const installLabel = (body: Record<string, unknown> = {}) => post('apps', { verticalSlug: 'label', name: 'Label', ...body });

    const contractChoices = async () => {
      const res = await app.request(
        `/api/teams/${tenant}/install/contracts?verticalSlug=label`,
        { headers: { cookie: `sb_session=sub-owner; sb_team=${tenant}` } },
        env,
        { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined },
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { plugin: boolean; hosts: Array<{ scopeId: string; name: string }>; uses: unknown[]; refusal: string | null };
    };

    // No install of the team offers what the plugin uses: the form says so, and the install is refused.
    expect(await contractChoices()).toMatchObject({ plugin: true, hosts: [], refusal: expect.stringContaining('no active install') });
    expect(await installLabel()).toEqual([409, expect.stringContaining('contract_not_offered')]);
    // One install with a store of its own: the form offers the install alone, so a store asks nobody anything (D-94).
    const a = await install(tenant, 'shelf');
    const store = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: store, vertical: 'shelf', scopeType: 'store', parentScopeId: a });
    await host.admin.activateScope(staff, tenant, store);
    expect((await contractChoices()).hosts.map((h) => h.scopeId)).toEqual([a]);
    // Two could host it: the form offers both by name, and the person chooses, never the platform.
    const b = await install(tenant, 'shelf');
    const offered = await contractChoices();
    expect(offered).toMatchObject({ plugin: true, uses: [], refusal: null });
    expect(offered.hosts.map((h) => h.scopeId).sort()).toEqual([a, b].sort());
    expect(offered.hosts.every((h) => h.name.startsWith('shelf '))).toBe(true);
    expect(await installLabel()).toEqual([409, expect.stringContaining('choice_required')]);
    expect(await installLabel({ contracts: { uses: { [person]: a } } })).toEqual([409, expect.stringContaining('choice_invalid')]);
    // Nothing was made: the team holds no install of the plugin.
    expect((await host.admin.listScopes(staff, { tenantId: tenant })).filter((s) => s.vertical === 'label')).toEqual([]);
  });

  // D-89 (owner decision 2026-12-17): an app runs without an optional use, so no install offering it refuses
  // nothing and owes no choice. Over the 1 s node budget for the reason above: an install through the route.
  it('answers an optional use as owing no choice, and installs an app whose optional use nothing offers', { timeout: 15_000 }, async () => {
    const lists = '@acme/lists@1';
    const shape = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };
    await served('notebook', { model: { entities: {}, uses: { [lists]: { operations: { page: { input: shape, output: shape } }, optional: true } } } });
    const res = await app.request(
      `/api/teams/${tenant}/install/contracts?verticalSlug=notebook`,
      { headers: { cookie: `sb_session=sub-owner; sb_team=${tenant}` } },
      env,
      { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined },
    );
    expect(await res.json()).toEqual({ plugin: false, hosts: [], uses: [{ contract: lists, optional: true, candidates: [] }], refusal: null, hostUses: [] });
    const [status] = await post('apps', { verticalSlug: 'notebook', name: 'Notebook' });
    expect(status).toBeLessThan(300);
  });

  // D-89 (owner decision 2026-12-17): an install that alone offers what another install optionally uses shows the
  // binding on the form, with how the use calls, and the install made on the form writes it as that install's row.
  // Over the 1 s node budget for the reason above: an install through the route.
  it("shows another install's optional use it alone fits, and the install made on the form binds it", { timeout: 15_000 }, async () => {
    const lists = '@acme/lists@1';
    const shape = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };
    await served('jotter', { model: { entities: {}, uses: { [lists]: { operations: { page: { input: shape, output: shape } }, optional: true, as: 'person' } } } });
    await served('library', { model: { entities: {}, offers: { [lists]: { operations: { page: { operation: 'library/page', input: shape, output: shape } } } } } });
    const jotter = await install(tenant, 'jotter');
    const res = await app.request(
      `/api/teams/${tenant}/install/contracts?verticalSlug=library`,
      { headers: { cookie: `sb_session=sub-owner; sb_team=${tenant}` } },
      env,
      { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined },
    );
    const { hostUses } = (await res.json()) as { hostUses: { scopeId: string; contract: string; as?: string }[] };
    expect(hostUses).toEqual([{ scopeId: jotter, name: expect.any(String), contract: lists, as: 'person' }]);
    const [status] = await post('apps', { verticalSlug: 'library', name: 'Library', contracts: { hostUses: [{ scopeId: jotter, contract: lists }] } });
    expect(status).toBeLessThan(300);
    await Promise.all(background);
    const library = (await host.admin.listScopes(staff, { tenantId: tenant })).find((s) => s.vertical === 'library')!;
    expect((await host.admin.peerBindings(staff, tenant, jotter)).map((r) => [r.targetScopeId, r.contracts])).toEqual([[library.id, [lists]]]);
  });

  // Over the 1 s node budget for the reason above: two installs and a resume, each through the route.
  it("takes the people master and the plugin's host as one choice, at install and at resume, and refuses two that differ", { timeout: 15_000 }, async () => {
    const person = '@substrat/identity.person@1';
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    await served('shelf', { calls: [], model: { entities: {}, offers: { [person]: { operations: { resolve: { operation: 'shelf/resolve', input: shape, output: shape } } } } } });
    const plugin = { calls: ['shelf'], people: { master: 'shelf' }, model: { entities: {}, plugin: true, uses: { [person]: { operations: { resolve: { input: shape, output: shape } } } } } };
    await served('label', plugin);
    await served('badge', plugin);
    const [a, b] = [await install(tenant, 'shelf'), await install(tenant, 'shelf')];
    const dash = await host.getScope(owner, tenant, dashScope);
    /** The install's rows, and where its people and contracts steps ended; null when nothing was made. */
    const made = async (vertical: string) => {
      const scope = (await host.admin.listScopes(staff, { tenantId: tenant })).find((s) => s.vertical === vertical);
      if (!scope) return null;
      const steps = (await walkAll(dash, 'dashboard/install-steps', { appScopeId: scope.id })) as { step: string; status: string }[];
      return {
        rows: (await host.admin.peerBindings(staff, tenant, scope.id)).map((r) => [r.vertical, r.targetScopeId]),
        steps: steps.filter((s) => s.step === 'people' || s.step === 'contracts').map((s) => s.status),
      };
    };

    expect(await post('apps', { verticalSlug: 'label', name: 'Label', peopleMaster: b, contracts: { host: a } })).toEqual([409, expect.stringContaining('people_elsewhere')]);
    expect(await made('label')).toBeNull();
    expect((await post('apps', { verticalSlug: 'label', name: 'Label', peopleMaster: b }))[0]).toBe(201);
    expect(await made('label')).toEqual({ rows: [['shelf', b]], steps: ['done', 'done'] });

    const stuck = scopeId.parse(ulid());
    await dash.invoke('dashboard/provision-app', { appScopeId: stuck, verticalSlug: 'badge', name: 'Badge' });
    expect(await post(`apps/${stuck}/resume`, { peopleMaster: b, contracts: { host: a } })).toEqual([409, expect.stringContaining('people_elsewhere')]);
    // The other way round: the host alone settles where the people come from, and neither step fails.
    const [status, resumed] = await post(`apps/${stuck}/resume`, { contracts: { host: a } });
    expect([status, JSON.parse(resumed)]).toMatchObject([200, { status: 'active' }]);
    expect(await made('badge')).toEqual({ rows: [['shelf', a]], steps: ['done', 'done'] });

    // With the team's installs unreadable the two choices cannot be compared: the person's answer is handed
    // on as it was given, never refused as one that is missing.
    await served('stamp', plugin);
    scopesUnreadable = true;
    expect((await post('apps', { verticalSlug: 'stamp', name: 'Stamp', peopleMaster: b }))[0]).toBe(201);
    expect((await made('stamp'))?.rows).toEqual([['shelf', b]]);
  });

  // Over the 1 s node budget for the reason above: three retries, each through the route.
  it('retries a failed install with the same two choices, and refuses one that owes a choice while the failed app is still there (#4392)', { timeout: 15_000 }, async () => {
    const person = '@substrat/identity.person@1';
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    await served('shelf', { calls: [], model: { entities: {}, offers: { [person]: { operations: { resolve: { operation: 'shelf/resolve', input: shape, output: shape } } } } } });
    await served('label', { calls: ['shelf'], people: { master: 'shelf' }, model: { entities: {}, plugin: true, uses: { [person]: { operations: { resolve: { input: shape, output: shape } } } } } });
    const [a, b] = [await install(tenant, 'shelf'), await install(tenant, 'shelf')];
    const dash = await host.getScope(owner, tenant, dashScope);
    const failed = scopeId.parse(ulid());
    await dash.invoke('dashboard/provision-app', { appScopeId: failed, verticalSlug: 'label', name: 'Label' });
    await dash.invoke('dashboard/mark-app-failed', { appScopeId: failed, reason: 'boom' });
    const apps = async () => (await walkAll(dash, 'dashboard/list-apps', {})) as { app_scope_id: string; status: string }[];

    expect(await post(`apps/${failed}/retry`, {})).toEqual([409, expect.stringContaining('choice_required')]);
    expect(await post(`apps/${failed}/retry`, { peopleMaster: b, contracts: { host: a } })).toEqual([409, expect.stringContaining('people_elsewhere')]);
    expect(await apps()).toMatchObject([{ app_scope_id: failed, status: 'failed' }]);

    const [status, body] = await post(`apps/${failed}/retry`, { contracts: { host: b } });
    expect([status, JSON.parse(body)]).toMatchObject([201, { status: 'active' }]);
    const fresh = scopeId.parse((JSON.parse(body) as { app_scope_id: string }).app_scope_id);
    expect(fresh).not.toBe(failed);
    expect((await host.admin.peerBindings(staff, tenant, fresh)).map((r) => [r.vertical, r.targetScopeId])).toEqual([['shelf', b]]);
    const steps = (await walkAll(dash, 'dashboard/install-steps', { appScopeId: fresh })) as { step: string; status: string }[];
    expect(steps.filter((x) => x.step === 'people' || x.step === 'contracts').map((x) => x.status)).toEqual(['done', 'done']);
  });
});
