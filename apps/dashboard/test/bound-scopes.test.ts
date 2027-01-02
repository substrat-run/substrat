import { RetryRefused } from '../src/retry-ground.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  createControlPlaneApi,
  mintTenantToken,
  tenantTokenAuth,
  SERVICE_TOKEN_HEADER,
  type ControlPlaneApiOptions,
} from '@substrat-run/control-plane-api';
import {
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type ScopeBackup,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { KEPT_ADDRESS_LIMIT, ulid } from '@substrat-run/kernel';
import { ControlPlaneError, TenantNarrowedControlPlane } from '../src/authority.js';
import {
  BoundScopeError,
  isRetireArmed,
  moveBoundScopes,
  readBoundScopes,
  readMoveReview,
  retireBoundScopes,
  WITHOUT_COPY_PHRASE,
} from '../src/bound-scopes.js';
import { deleteApp, deprovisionAll, deprovisionApp, retryApp } from '../src/provision.js';
import { MODULES, provisionDashboard } from '../src/index.js';
import * as web from '../web/src/lib/bound-scopes.js';

/**
 * A vertical's bound scopes: the list a refused delete was counting, and what a builder may
 * do about it (#1592).
 *
 * The plane here is REAL — `createControlPlaneApi` over a SQLite host, reached through the
 * dashboard's own tenant-narrowed authority — because every claim below is about what that
 * plane does with what the dashboard asks of it: the refusal's own sentence and count, the
 * tenant filter, reap's refusal to wipe a scope that is still serving. A fake plane agrees
 * with whoever wrote it. Only the rebind is intercepted (it needs a dispatch namespace this
 * host has none of), and what it is asked is recorded.
 */
describe('bound scopes — what a refused delete was counting (#1592)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const A = tenantId.parse(ulid());
  const B = tenantId.parse(ulid());

  /** Every rebind the dashboard asked the plane for, answered 200 unless `refuseRebind` says otherwise. */
  let rebinds: Array<{ scopeId: string; body: { vertical: string; ackMigrations?: boolean; acknowledge?: unknown } }>;
  /** A refusal's sentence (409), or a whole problem answer (#2347: a review refusal carries its reason). */
  let refuseRebind: ((scopeId: string) => string | { status: number; body: Record<string, unknown> } | null) | null;
  let calls: string[];
  /** Runs before a request reaches the plane: an answer of its own replaces the plane's, `null` lets it through. */
  let intercept: ((method: string, path: string) => Promise<Response | null> | Response | null) | null;

  /** The kind of backup store a deployed plane holds: enough to satisfy `backup: true`. */
  const backups: NonNullable<ControlPlaneApiOptions['scopeBackups']> = {
    begin: ({ vertical, header }) => ({
      put: async () => undefined,
      discard: async () => undefined,
      written: () => ({}),
      commit: async ({ tables }): Promise<ScopeBackup> => ({
        tenantId: header.tenantId,
        scopeId: header.scopeId,
        vertical,
        capturedAt: header.capturedAt,
        size: 1,
        tables,
      }),
    }),
    list: async () => [],
    get: async () => null,
    holds: async () => false,
    endAll: async () => undefined,
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-bound-scopes-'));
    host = new SqliteScopeHost({ dir });
    rebinds = [];
    refuseRebind = null;
    calls = [];
    intercept = null;
    await host.admin.createTenant(staff, { id: A, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: B, slug: 'other', name: 'Other' });
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * The plane as production wires it for the dashboard (#977): the dashboard's tenant token
   * is the only credential it reads here, and nobody is staff, so every claim below holds
   * for the tenant-confined surface the dashboard really reaches — not a fleet-wide one.
   */
  const TENANT_TOKEN_SECRET = 'bound-scopes-tenant-token-secret';
  const tenantPlane = () => ({
    host,
    authenticate: () => null,
    authenticateTenantService: tenantTokenAuth(TENANT_TOKEN_SECRET, staff),
  });
  /** What the dashboard presents for a tenant: a token the plane minted for it. */
  const tokenFor = (tenant: TenantId) => () => mintTenantToken(TENANT_TOKEN_SECRET, { tenantId: tenant });

  const api = () => createControlPlaneApi({ ...tenantPlane(), scopeBackups: backups });

  /** A dashboard authority for one tenant, over the real plane. */
  function planeFor(tenant: TenantId): TenantNarrowedControlPlane {
    const plane = api();
    return new TenantNarrowedControlPlane({
      baseUrl: 'http://cp',
      credential: tokenFor(tenant),
      tenantId: tenant,
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        const path = u.pathname + u.search;
        calls.push(`${init?.method ?? 'GET'} ${path}`);
        const own = await intercept?.(init?.method ?? 'GET', u.pathname);
        if (own) return own;
        const rebind = /\/scopes\/([^/]+)\/rebind-vertical$/.exec(u.pathname);
        if (rebind) {
          const body = JSON.parse(String(init?.body)) as { vertical: string; ackMigrations?: boolean };
          rebinds.push({ scopeId: rebind[1]!, body });
          const refusal = refuseRebind?.(rebind[1]!) ?? null;
          if (refusal !== null && typeof refusal === 'object') {
            return new Response(JSON.stringify(refusal.body), { status: refusal.status, headers: { 'content-type': 'application/problem+json' } });
          }
          return refusal === null
            ? new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
            : new Response(JSON.stringify({ error: refusal }), { status: 409, headers: { 'content-type': 'application/json' } });
        }
        return plane.request(path, init);
      }) as typeof globalThis.fetch,
    });
  }

  const vertical = (slug: string, owner: TenantId | null = A) =>
    host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ...(owner ? { ownerTenant: owner } : {}) });

  /** An install bound to `slug`, active unless told otherwise. `names` are hostnames it holds. */
  async function install(
    tenant: TenantId,
    slug: string,
    handle: string,
    opts: { names?: string[]; status?: 'active' | 'archived'; forkOf?: ScopeId } = {},
  ): Promise<ScopeId> {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, {
      tenantId: tenant,
      scopeId: id,
      slug: handle,
      name: handle,
      vertical: slug,
      ...(opts.forkOf ? { forkedFrom: opts.forkOf, forkedAt: '2026-09-01T00:00:00.000Z' } : {}),
    });
    await host.admin.activateScope(staff, tenant, id);
    for (const [i, hostname] of (opts.names ?? []).entries()) {
      await host.admin.bindHostname(staff, { hostname, tenantId: tenant, scopeId: id, surface: 'app', region: null, canonical: i === 0 });
      await host.admin.setHostnameStatus(staff, hostname, 'active');
    }
    if (opts.status === 'archived') await host.admin.archiveScope(staff, tenant, id);
    return id;
  }

  const statusOf = async (tenant: TenantId, id: ScopeId) => (await host.admin.getScopeRecord(staff, tenant, id))?.status;

  /** The refusal's own sentence, from the real plane — what the count in the UI must equal. */
  async function refusalFor(tenant: TenantId, slug: string): Promise<string> {
    try {
      await planeFor(tenant).deleteVertical(slug);
    } catch (e) {
      if (e instanceof ControlPlaneError) return e.message;
      throw e;
    }
    throw new Error(`expected '${slug}' to refuse deletion`);
  }

  // -- the list ---------------------------------------------------------------

  it('lists exactly the scopes the delete refusal counts — and the count is the refusal’s', async () => {
    await vertical('acme/courses');
    const s1 = await install(A, 'acme/courses', 'hr', { names: ['hr-acme.global.substrat.run'] });
    const s2 = await install(A, 'acme/courses', 'sales', { names: ['sales.acme.se', 'sales-acme.global.substrat.run'] });
    const s3 = await install(A, 'acme/courses', 'ops');

    const sentence = await refusalFor(A, 'acme/courses');
    const counted = Number(/still backs (\d+) scope\(s\)/.exec(sentence)![1]);

    const view = await readBoundScopes(planeFor(A), 'acme/courses');
    expect(counted).toBe(3);
    expect(view.live).toBe(counted);
    expect(view.scopes.map((s) => s.id).sort()).toEqual([s1, s2, s3].sort());
    // Each row says which names go offline first — what a wipe has to name.
    expect(view.scopes.find((s) => s.id === s2)!.hostnames).toEqual(['sales-acme.global.substrat.run', 'sales.acme.se']);
    expect(view.scopes.find((s) => s.id === s3)!.hostnames).toEqual([]);
  });

  it('counts the archived half on its own, exactly as the second refusal does — and never a reaped tombstone', async () => {
    await vertical('acme/mixed');
    await install(A, 'acme/mixed', 'live-one');
    await install(A, 'acme/mixed', 'live-two');
    await install(A, 'acme/mixed', 'shelved', { status: 'archived' });
    const gone = await install(A, 'acme/mixed', 'gone', { status: 'archived' });
    await host.admin.reapScope(staff, A, gone);

    // While anything live remains, the refusal counts ONLY the live ones…
    const live = Number(/still backs (\d+) scope\(s\)/.exec(await refusalFor(A, 'acme/mixed'))![1]);
    const view = await readBoundScopes(planeFor(A), 'acme/mixed');
    expect(live).toBe(2);
    expect(view).toMatchObject({ live, archived: 1 });
    expect(view.scopes.map((s) => s.slug)).toEqual(['live-one', 'live-two', 'shelved']); // live first; `gone` is history

    // …and once they are gone it counts the archived one, which the same view reports.
    await host.admin.archiveScope(staff, A, view.scopes[0]!.id as ScopeId);
    await host.admin.archiveScope(staff, A, view.scopes[1]!.id as ScopeId);
    const archived = Number(/still backs (\d+) archived scope\(s\)/.exec(await refusalFor(A, 'acme/mixed'))![1]);
    expect(archived).toBe(3);
    expect(await readBoundScopes(planeFor(A), 'acme/mixed')).toMatchObject({ live: 0, archived });
  });

  it('a vertical backing nothing has an empty view — there is no section to render', async () => {
    await vertical('acme/quiet');
    expect(await readBoundScopes(planeFor(A), 'acme/quiet')).toEqual({ live: 0, archived: 0, scopes: [] });
  });

  it('marks a snapshot fork and an archived scope as not movable — only a live install can be rebound', async () => {
    await vertical('acme/pilot');
    const parent = await install(A, 'acme/pilot', 'main');
    const fork = await install(A, 'acme/pilot', 'copy', { forkOf: parent });
    const shelved = await install(A, 'acme/pilot', 'shelved', { status: 'archived' });
    const view = await readBoundScopes(planeFor(A), 'acme/pilot');
    const by = (id: ScopeId) => view.scopes.find((s) => s.id === id)!;
    expect([by(parent).movable, by(fork).movable, by(shelved).movable]).toEqual([true, false, false]);
    expect(by(fork).fork).toBe(true);
  });

  // -- tenant isolation -------------------------------------------------------

  it('a builder sees only their own tenant’s scopes — and the same path shows each tenant its own', async () => {
    // One vertical, installed by two tenants. The refusal counts both; each dashboard sees its own.
    await vertical('acme/shared');
    const a1 = await install(A, 'acme/shared', 'a-one');
    const a2 = await install(A, 'acme/shared', 'a-two');
    const b1 = await install(B, 'acme/shared', 'b-one');

    const asA = await readBoundScopes(planeFor(A), 'acme/shared');
    const asB = await readBoundScopes(planeFor(B), 'acme/shared');
    expect(asA.scopes.map((s) => s.id).sort()).toEqual([a1, a2].sort());
    expect(asB.scopes.map((s) => s.id)).toEqual([b1]);
    // The plane's own refusal is global (3) — the honest gap between it and a tenant's list.
    expect(await refusalFor(A, 'acme/shared')).toMatch(/still backs 3 scope\(s\)/);
  });

  it('acts on nothing outside the tenant’s own list: another tenant’s scope id is a 404 before any write', async () => {
    await vertical('acme/shared');
    const mine = await install(A, 'acme/shared', 'a-one', { names: ['a-one.global.substrat.run'] });
    const theirs = await install(B, 'acme/shared', 'b-one', { names: ['b-one.global.substrat.run'] });

    // Positive twin first: the same call, naming a scope that IS this tenant's, gets through.
    await expect(
      retireBoundScopes(planeFor(A), { vertical: 'acme/shared', scopeIds: [mine], confirm: '1' }),
    ).resolves.toMatchObject({ retired: [mine], failure: null });

    // Now name the other tenant's scope — with the right confirmation for one scope.
    calls.length = 0;
    await expect(
      retireBoundScopes(planeFor(A), { vertical: 'acme/shared', scopeIds: [theirs], confirm: '1' }),
    ).rejects.toMatchObject({ status: 404 });
    // …and mixed in with one of the tenant's own, nothing at all is retired.
    const own = await install(A, 'acme/shared', 'a-two');
    await expect(
      retireBoundScopes(planeFor(A), { vertical: 'acme/shared', scopeIds: [own, theirs], confirm: '2' }),
    ).rejects.toMatchObject({ status: 404 });

    expect(await statusOf(B, theirs)).toBe('active');
    expect(await statusOf(A, own)).toBe('active');
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([]); // not one write reached the plane
    expect((await host.admin.listHostnames(staff, { scopeId: theirs })).map((h) => h.hostname)).toEqual(['b-one.global.substrat.run']);
  });

  // -- Retire: the typed confirmation -----------------------------------------

  describe('Retire is armed only by typing the count', () => {
    async function threeInstalls() {
      await vertical('acme/courses');
      const ids = [
        await install(A, 'acme/courses', 'hr', { names: ['hr-acme.global.substrat.run'] }),
        await install(A, 'acme/courses', 'sales', { names: ['sales-acme.global.substrat.run'] }),
        await install(A, 'acme/courses', 'ops'),
      ];
      return ids;
    }

    it('refuses without the typed count — and refuses BEFORE touching the plane at all', async () => {
      const ids = await threeInstalls();
      calls.length = 0;
      for (const confirm of ['', '  ', '2', '4', 'three', 'hr', 'yes', '3x']) {
        await expect(
          retireBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: ids, confirm }),
        ).rejects.toBeInstanceOf(BoundScopeError);
      }
      // Not a read, not a write: a wrong confirmation is decided from the request alone.
      expect(calls).toEqual([]);
      for (const id of ids) expect(await statusOf(A, id)).toBe('active');
      expect(await host.admin.listHostnames(staff, { tenantId: A })).toHaveLength(2);
    });

    it('retires once the count is typed — names released, archived, wiped — and the delete that was refused now goes through', async () => {
      const ids = await threeInstalls();
      expect(await refusalFor(A, 'acme/courses')).toMatch(/still backs 3 scope\(s\)/);

      const outcome = await retireBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: ids, confirm: ' 3 ' });

      expect(outcome).toEqual({ retired: expect.arrayContaining(ids), failure: null });
      for (const id of ids) expect(await statusOf(A, id)).toBe('reaped');
      expect(await host.admin.listHostnames(staff, { tenantId: A })).toEqual([]);
      // The whole point: the count the refusal named is now zero, so the vertical can go.
      await expect(planeFor(A).deleteVertical('acme/courses')).resolves.toMatchObject({ deleted: true });
    });

    it('says which kept addresses the team’s limit made it release, the longest archived first (#5796)', async () => {
      const ids = await threeInstalls();
      const db = (host as unknown as { directory: { transaction(fn: () => void): () => void; prepare(sql: string): { run(...p: unknown[]): unknown } } }).directory;
      db.transaction(() => {
        for (let i = 0; i < KEPT_ADDRESS_LIMIT; i++) {
          const [scope, at] = [ulid(), new Date(Date.UTC(2026, 0, 1 + i)).toISOString()];
          db.prepare(`INSERT INTO scopes (scope_id, tenant_id, jurisdiction, status, created_at, archived_at) VALUES (?, ?, 'eu', 'archived', ?, ?)`).run(scope, A, at, at);
          db.prepare(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'active', ?)`).run(`old-${i}.substrat.run`, A, scope, at);
        }
      })();
      const named = (await host.admin.listHostnames(staff, { tenantId: A })).length;
      expect(named).toBeGreaterThan(0);
      const { releases } = await planeFor(A).keptAddresses(ids.map((id) => scopeId.parse(id)));
      expect(releases).toEqual(Array.from({ length: named }, (_, i) => `old-${i}.substrat.run`));
      expect((await retireBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: ids, confirm: '3' })).releasedAddresses).toEqual(releases);
    });

    it('counts distinct scopes — naming one twice is not how you reach the typed number', async () => {
      const [hr, sales] = await threeInstalls();
      await expect(
        retireBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: [hr!, hr!, sales!], confirm: '3' }),
      ).rejects.toMatchObject({ status: 400 });
      expect(await statusOf(A, hr!)).toBe('active');
    });

    it('says what to type when it refuses', async () => {
      const ids = await threeInstalls();
      await expect(
        retireBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: ids, confirm: '' }),
      ).rejects.toThrow(/type 3 to confirm retiring 3 scopes/);
    });

    it('stops at the first failure and leaves the rest serving', async () => {
      const ids = await threeInstalls();
      // A plane with no backup store refuses the archive that asks for a copy first (501), so the
      // scope is not taken offline, its names are kept, and the NEXT one is not tried.
      const noBackups = createControlPlaneApi(tenantPlane());
      const cp = new TenantNarrowedControlPlane({
        baseUrl: 'http://cp',
        credential: tokenFor(A),
        tenantId: A,
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          return noBackups.request(u.pathname + u.search, init);
        }) as typeof globalThis.fetch,
      });
      const outcome = await retireBoundScopes(cp, { vertical: 'acme/courses', scopeIds: ids, confirm: '3' });
      expect(outcome.retired).toEqual([]);
      expect(outcome.failure).toMatchObject({ scopeId: expect.any(String), message: expect.stringMatching(/backup/i) });
      // None was taken offline: the copy is asked for before the archive.
      const states = await Promise.all(ids.map((id) => statusOf(A, id)));
      expect(states).toEqual(['active', 'active', 'active']);
    });

    it('an install that is already archived is not wiped without a copy where the plane has no store', async () => {
      const ids = await threeInstalls();
      await host.admin.archiveScope(staff, A, scopeId.parse(ids[0]!));
      const noBackups = createControlPlaneApi(tenantPlane());
      const cp = new TenantNarrowedControlPlane({
        baseUrl: 'http://cp',
        credential: tokenFor(A),
        tenantId: A,
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          return noBackups.request(u.pathname + u.search, init);
        }) as typeof globalThis.fetch,
      });
      const outcome = await retireBoundScopes(cp, { vertical: 'acme/courses', scopeIds: [ids[0]!], confirm: '1' });
      expect(outcome.retired).toEqual([]);
      expect(await statusOf(A, ids[0]!)).toBe('archived');
    });

    it('tells the caller about each scope once it is gone — never one that failed, never before the reap', async () => {
      const ids = await threeInstalls();
      const told: Array<{ id: string; status: string | undefined }> = [];
      await retireBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: ids, confirm: '3' }, async (id) => {
        told.push({ id, status: await statusOf(A, id as ScopeId) });
      });
      // In the order asked, each already `reaped` when told: the dashboard closes its own
      // row for the app only after the storage is gone, so a failed reap never orphans a live one.
      expect(told).toEqual(ids.map((id) => ({ id, status: 'reaped' })));

      // The same run against a plane that cannot back up: nothing is told, nothing was retired.
      const more = await install(A, 'acme/courses', 'more');
      const noBackups = createControlPlaneApi(tenantPlane());
      const cp = new TenantNarrowedControlPlane({
        baseUrl: 'http://cp', credential: tokenFor(A), tenantId: A,
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          return noBackups.request(u.pathname + u.search, init);
        }) as typeof globalThis.fetch,
      });
      const heard: string[] = [];
      await retireBoundScopes(cp, { vertical: 'acme/courses', scopeIds: [more], confirm: '1' }, async (id) => void heard.push(id));
      expect(heard).toEqual([]);
    });

    it('names the installs whose storage the plane answered as stranded, install and fork alike, and still counts them retired', async () => {
      await vertical('acme/pilot');
      const [kept, left] = [await install(A, 'acme/pilot', 'main'), await install(A, 'acme/pilot', 'other')];
      const fork = await install(A, 'acme/pilot', 'copy', { forkOf: kept });
      // The plane's answer when a script too old for the delete left some storage behind (#5537).
      intercept = (method, path) =>
        (method === 'POST' && path.endsWith(`/scopes/${left}/reap`)) || (method === 'POST' && path.endsWith(`/scopes/${fork}/delete`))
          ? Response.json({ status: 'reaped', storageStranded: true })
          : null;
      const outcome = await retireBoundScopes(planeFor(A), { vertical: 'acme/pilot', scopeIds: [kept, left, fork], confirm: '3' });
      expect(outcome).toEqual({ retired: [kept, left, fork], failure: null, dataLeft: [left, fork] });
    });

    it('deletes a snapshot fork outright rather than archiving it', async () => {
      await vertical('acme/pilot');
      const parent = await install(A, 'acme/pilot', 'main');
      const fork = await install(A, 'acme/pilot', 'copy', { forkOf: parent });
      const outcome = await retireBoundScopes(planeFor(A), { vertical: 'acme/pilot', scopeIds: [fork], confirm: '1' });
      expect(outcome.retired).toEqual([fork]);
      expect(await host.admin.getScopeRecord(staff, A, fork)).toBeUndefined();
      expect(await statusOf(A, parent)).toBe('active');
    });

    it('a fork whose copy is refused is left with its names, and is deleted without one only on that choice', async () => {
      await vertical('acme/pilot');
      const parent = await install(A, 'acme/pilot', 'main');
      const fork = await install(A, 'acme/pilot', 'copy', { forkOf: parent });
      const noBackups = createControlPlaneApi(tenantPlane());
      const cp = new TenantNarrowedControlPlane({
        baseUrl: 'http://cp', credential: tokenFor(A), tenantId: A,
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          return noBackups.request(u.pathname + u.search, init);
        }) as typeof globalThis.fetch,
      });
      const names = async () => (await host.admin.listHostnames(staff, { tenantId: A, scopeId: fork })).length;
      const input = { vertical: 'acme/pilot', scopeIds: [fork], confirm: '1' };
      const had = await names();
      const refused = await retireBoundScopes(cp, input);
      expect(refused).toMatchObject({ retired: [], failure: { scopeId: fork, copyRefused: true } });
      expect(await names()).toBe(had);
      expect(await statusOf(A, fork)).toBe('active');

      // Naming a scope that is not a selected fork retires nothing.
      await expect(retireBoundScopes(cp, { ...input, scopeIds: [parent, fork], confirm: '2', withoutCopy: { scopeId: parent, reason: 'x' } }))
        .rejects.toThrow(/only a selected snapshot fork/);
      expect(await statusOf(A, parent)).toBe('active');

      const done = await retireBoundScopes(cp, { ...input, withoutCopy: { scopeId: fork, reason: 'no store here' } });
      expect(done).toEqual({ retired: [fork], failure: null });
      const [entry] = await host.admin.auditLog(staff, { scopeId: fork, action: 'deleteSnapshot' });
      expect(entry!.after).toMatchObject({ withoutCopy: { reason: 'no store here' } });
    });

    it('against a control plane older than the dashboard, a fork is not deleted and no delete it would act on is sent', async () => {
      await vertical('acme/pilot');
      const parent = await install(A, 'acme/pilot', 'main');
      const fork = await install(A, 'acme/pilot', 'copy', { forkOf: parent });
      const plane = createControlPlaneApi(tenantPlane());
      const deletes: string[] = [];
      const cp = new TenantNarrowedControlPlane({
        baseUrl: 'http://cp', credential: tokenFor(A), tenantId: A,
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
          const u = new URL(String(url));
          if (init?.method === 'DELETE') deletes.push(u.pathname);
          // An older plane has no such route, and refuses a team credential what is not on its list.
          if (u.pathname.endsWith(`/scopes/${fork}/delete`)) {
            return new Response(JSON.stringify({ status: 403, detail: 'forbidden' }), { status: 403, headers: { 'content-type': 'application/problem+json' } });
          }
          return plane.request(u.pathname + u.search, init);
        }) as typeof globalThis.fetch,
      });
      const names = async () => (await host.admin.listHostnames(staff, { tenantId: A, scopeId: fork })).length;
      const had = await names();
      const outcome = await retireBoundScopes(cp, { vertical: 'acme/pilot', scopeIds: [fork], confirm: '1' });
      expect(outcome).toMatchObject({ retired: [], failure: { scopeId: fork } });
      expect(outcome.failure).not.toHaveProperty('copyRefused');
      expect(deletes).toEqual([]);
      expect(await names()).toBe(had);
      expect(await statusOf(A, fork)).toBe('active');
    });
  });

  // -- an install another app is bound to (app-contracts §6) --------------------

  describe('an install a live plugin is bound to', () => {
    /** A host app and a plugin bound to it, in a team whose dashboard lists both. `mutual` binds the host to the plugin as well. */
    async function boundPair(mutual = false) {
      for (const m of MODULES) host.registerModule(m);
      const node = await provisionDashboard(host, {
        tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), owner: principalId.parse(ulid()), slug: 'bound', name: 'Bound',
      });
      const T = node.tenantId;
      const person = '@substrat/identity.person@1';
      const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
      const resolve = { input: shape, output: shape };
      const tag = '@acme/label.tag@1';
      const models = {
        'bound/shelf': {
          entities: {},
          offers: { [person]: { operations: { resolve: { operation: 'shelf/resolve', ...resolve } } } },
          ...(mutual ? { uses: { [tag]: { operations: { resolve } } } } : {}),
        },
        'bound/label': {
          entities: {},
          plugin: true,
          uses: { [person]: { operations: { resolve } } },
          ...(mutual ? { offers: { [tag]: { operations: { resolve: { operation: 'label/resolve', ...resolve } } } } } : {}),
        },
      };
      const dash = await host.getScope(node.principal, T, node.scopeId);
      const ids: ScopeId[] = [];
      for (const [slug, model] of Object.entries(models)) {
        await vertical(slug, T);
        const versionId = ulid();
        await host.admin.publishVersion(staff, {
          id: versionId, verticalSlug: slug, version: '1.0.0', manifestDigest: `m-${slug}`, permissionDigest: 'p', migrationDigest: 'g',
          deploymentRef: `ref-${versionId.toLowerCase()}`, manifestJson: JSON.stringify({ doClasses: ['ScopeDO'], calls: [], model }),
        });
        await host.admin.admitVersion(staff, versionId).catch(() => undefined);
        const handle = slug.slice('bound/'.length);
        const id = await install(T, slug, handle, { names: [`${handle}-bound.global.substrat.run`] });
        await host.admin.bindScopeVersion(staff, T, id, versionId);
        await dash.invoke('dashboard/provision-app', { appScopeId: id, verticalSlug: slug, name: handle });
        ids.push(id);
      }
      const [shelf, label] = ids as [ScopeId, ScopeId];
      await host.admin.setPeerBinding(staff, T, label, 'bound/shelf', shelf, [person]);
      if (mutual) await host.admin.setPeerBinding(staff, T, shelf, 'bound/label', label, [tag]);
      const listed = async () =>
        (await dash.invoke<{ entries: { app_scope_id: string }[] }>('dashboard/list-apps', {})).entries.map((a) => a.app_scope_id).sort();
      const names = async (held?: 'include') =>
        (await host.admin.listHostnames(staff, { tenantId: T, ...(held ? { held } : {}) })).map((h) => h.hostname).sort();
      return { node, T, shelf, label, listed, names, cp: planeFor(T) };
    }
    const refusal = (label: ScopeId) => expect.stringContaining(`install_bound: ${label}`);
    type Pair = Awaited<ReturnType<typeof boundPair>>;
    const takeDown = (node: Pair['node'], cp: Pair['cp']) => (id: string) =>
      deprovisionApp(host, { node, appScopeId: scopeId.parse(id), controlPlane: cp });

    it('Delete is refused before it changes anything, and goes through once the plugin is gone', async () => {
      const { node, T, shelf, label, listed, names, cp } = await boundPair();
      const [apps, hostnames] = [await listed(), await names()];
      // With an issuer to clear too: none of its three clears may have been asked for.
      const issuer = { mcpIssuerScopeId: scopeId.parse(ulid()) };
      calls.length = 0;
      await expect(deleteApp(host, { node, appScopeId: shelf, controlPlane: cp, ...issuer })).rejects.toMatchObject({ status: 409, message: refusal(label) });
      expect([await listed(), await names(), await statusOf(T, shelf)]).toEqual([apps, hostnames, 'active']);
      expect(calls.filter((c) => !c.startsWith('GET '))).toEqual([]);

      // A retry of it is refused too, rather than leaving the plugin on the old scope: the shelf is running, so
      // Retry stops at its re-read of the scope, before any teardown.
      await expect(
        retryApp(host, { node, failedScopeId: shelf, newScopeId: scopeId.parse(ulid()), verticalSlug: 'bound/shelf', name: 'shelf', controlPlane: cp }),
      ).rejects.toBeInstanceOf(RetryRefused);
      expect(await listed()).toEqual(apps);

      // And one that WOULD be replaced, a scope that never ran, is refused by the install bound to it, before
      // anything is torn down: the plane answers that the shelf never ran.
      const neverRan = Object.assign(Object.create(cp), {
        scopeRecord: async () => ({ id: shelf, status: 'provisioning', verticalVersionId: null }),
      }) as typeof cp;
      calls.length = 0;
      await expect(
        retryApp(host, { node, failedScopeId: shelf, newScopeId: scopeId.parse(ulid()), verticalSlug: 'bound/shelf', name: 'shelf', controlPlane: neverRan }),
      ).rejects.toMatchObject({ message: refusal(label) });
      expect([await listed(), await statusOf(T, shelf)]).toEqual([apps, 'active']);
      expect(calls.filter((c) => !c.startsWith('GET '))).toEqual([]);

      await deleteApp(host, { node, appScopeId: label, controlPlane: cp });
      await deleteApp(host, { node, appScopeId: shelf, controlPlane: cp });
      expect([await listed(), await names(), await statusOf(T, shelf)]).toEqual([[], [], 'reaped']);
    });

    it('Retire is refused with its hostnames still serving', async () => {
      const { T, shelf, label, names, cp } = await boundPair();
      const hostnames = await names();
      const outcome = await retireBoundScopes(cp, { vertical: 'bound/shelf', scopeIds: [shelf], confirm: '1' });
      expect(outcome).toEqual({ retired: [], failure: { scopeId: shelf, message: refusal(label) } });
      expect([await names(), await statusOf(T, shelf)]).toEqual([hostnames, 'active']);
    });

    it("deleting the team takes the plugin down first, whatever order its apps are listed in", async () => {
      const { node, T, shelf, label, names, cp } = await boundPair();
      calls.length = 0;
      await deprovisionAll([shelf, label], takeDown(node, cp), (id) => cp.releaseBoundTo(scopeId.parse(id)));
      expect([await statusOf(T, shelf), await statusOf(T, label), await names()]).toEqual(['archived', 'archived', []]);
      expect(calls.filter((c) => c.startsWith('PUT '))).toEqual([]);
    });

    it('deleting the team takes down two apps bound to each other', async () => {
      const { node, T, shelf, label, names, cp } = await boundPair(true);
      await deprovisionAll([shelf, label], takeDown(node, cp), (id) => cp.releaseBoundTo(scopeId.parse(id)));
      expect([await statusOf(T, shelf), await statusOf(T, label), await names()]).toEqual(['archived', 'archived', []]);
    });

    it('deleting the team takes a host down although its plugin could not be removed', async () => {
      const { node, T, shelf, label, cp } = await boundPair();
      const stuck = (id: string) => (id === label ? Promise.reject(new ControlPlaneError(503, 'down')) : takeDown(node, cp)(id));
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        await deprovisionAll([shelf, label], stuck, (id) => cp.releaseBoundTo(scopeId.parse(id)));
        // The plugin's failure is not the plane's refusal, and is said once, naming the app.
        expect(logged.mock.calls).toEqual([[expect.stringContaining('team delete'), { appScopeId: label, reason: 'down' }]]);
      } finally {
        logged.mockRestore();
      }
      expect([await statusOf(T, shelf), await statusOf(T, label)]).toEqual(['archived', 'active']);
    });

    it('a binding release whose scope read fails is not reported as done', async () => {
      const { shelf, cp } = await boundPair();
      intercept = (method, path) =>
        method === 'GET' && path.endsWith(`/scopes/${shelf}`) ? new Response(JSON.stringify({ error: 'down' }), { status: 503 }) : null;
      await expect(cp.releaseBoundTo(shelf)).rejects.toMatchObject({ status: 503 });
      expect(calls.filter((c) => c.startsWith('PUT '))).toEqual([]);
    });

    it('Delete whose scope read fails fails before the record goes, and leaves the app serving', async () => {
      const { node, T, label, listed, names, cp } = await boundPair();
      const hostnames = await names();
      intercept = (method, path) =>
        method === 'GET' && path.endsWith(`/scopes/${label}`) ? new Response(JSON.stringify({ error: 'down' }), { status: 503 }) : null;
      await expect(deprovisionApp(host, { node, appScopeId: label, controlPlane: cp })).rejects.toMatchObject({ status: 503 });
      expect([(await listed()).includes(label), await statusOf(T, label), await names()]).toEqual([true, 'active', hostnames]);
    });

    it('Delete asks for the copy before the archive, and a refused copy leaves the app serving with its record and names', async () => {
      const { node, T, label, listed, names, cp } = await boundPair();
      const hostnames = await names();
      const archives: unknown[] = [];
      intercept = (method, path) => {
        if (method !== 'POST' || !path.endsWith(`/scopes/${label}/archive`)) return null;
        return new Response(JSON.stringify({ status: 502, detail: 'staff words', reason: 'backup_failed' }), { status: 502, headers: { 'content-type': 'application/problem+json' } });
      };
      const real = cp.archiveScope.bind(cp);
      cp.archiveScope = ((id: ScopeId, opts?: { backup?: boolean }) => (archives.push(opts), real(id, opts))) as typeof cp.archiveScope;
      await expect(deleteApp(host, { node, appScopeId: label, controlPlane: cp })).rejects.toThrow(/not deleted.*still running/s);
      expect(archives).toEqual([{ backup: true }]);
      expect([(await listed()).includes(label), await statusOf(T, label), await names()]).toEqual([true, 'active', hostnames]);
    });

    it.each([
      ['the archive times out before it did anything', false, /nothing was changed/i],
      ['the archive happened and its answer was lost', true, /taken offline/i],
    ])('Delete never removes the record after an archive that did not answer ok: %s', async (_case, happened, words) => {
      const { node, T, label, listed, names, cp } = await boundPair();
      const hostnames = await names('include');
      intercept = async (method, path) => {
        if (method !== 'POST' || !path.endsWith(`/scopes/${label}/archive`)) return null;
        if (happened) await host.admin.archiveScope(staff, T, label);
        return new Response('{}', { status: 503 });
      };
      await expect(deleteApp(host, { node, appScopeId: label, controlPlane: cp })).rejects.toThrow(words);
      expect((await listed()).includes(label)).toBe(true);
      expect(await statusOf(T, label)).toBe(happened ? 'archived' : 'active');
      // `include`: once archived, the names are kept and left out of the plain list.
      expect(await names('include')).toEqual(hostnames);
    });

    it('Delete keeps the app listed when a bind lands between its check and the archive', async () => {
      const { node, T, shelf, label, listed, cp } = await boundPair(true);
      const tag = '@acme/label.tag@1';
      await host.admin.setPeerBinding(staff, T, shelf, 'bound/label', null);
      intercept = async (method, path) => {
        if (method === 'POST' && path.endsWith(`/scopes/${label}/archive`)) {
          intercept = null;
          await host.admin.setPeerBinding(staff, T, shelf, 'bound/label', label, [tag]);
        }
        return null;
      };
      await expect(deprovisionApp(host, { node, appScopeId: label, controlPlane: cp })).rejects.toMatchObject({ status: 409, message: refusal(shelf) });
      // Nothing is lost that a second try needs: the record, and the app serving.
      expect([(await listed()).includes(label), await statusOf(T, label)]).toEqual([true, 'active']);
    });
  });

  // -- Move: the primary act --------------------------------------------------

  describe('Move rebinds onto another vertical the team owns', () => {
    it('rebinds each chosen install, carrying the acknowledgement only when it was given', async () => {
      await vertical('acme/courses');
      await vertical('acme/coaching');
      const [s1, s2] = [await install(A, 'acme/courses', 'hr'), await install(A, 'acme/courses', 'sales')];

      const outcome = await moveBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: [s1, s2], target: 'acme/coaching' });
      expect(outcome).toEqual({ moved: [s1, s2], refusal: null });
      expect(rebinds).toEqual([
        { scopeId: s1, body: { vertical: 'acme/coaching' } },
        { scopeId: s2, body: { vertical: 'acme/coaching' } },
      ]);

      rebinds.length = 0;
      await moveBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: [s1], target: 'acme/coaching', ackMigrations: true });
      expect(rebinds).toEqual([{ scopeId: s1, body: { vertical: 'acme/coaching', ackMigrations: true } }]);
    });

    it('will not move onto a vertical the team does not own — another team’s, or one that is not theirs by construction', async () => {
      await vertical('acme/courses');
      await vertical('other/desk', B);
      await vertical('platform-thing', null);
      const s1 = await install(A, 'acme/courses', 'hr');
      // The positive twin: an owned target is accepted through the same path.
      await vertical('acme/coaching');
      await expect(
        moveBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: [s1], target: 'acme/coaching' }),
      ).resolves.toMatchObject({ moved: [s1] });

      rebinds.length = 0;
      for (const target of ['other/desk', 'platform-thing', 'acme/nonexistent']) {
        await expect(
          moveBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: [s1], target }),
        ).rejects.toMatchObject({ status: 404 });
      }
      expect(rebinds).toEqual([]);
    });

    it('refuses the same vertical, a foreign scope, and a fork or archived scope — all before anything moves', async () => {
      await vertical('acme/courses');
      await vertical('acme/coaching');
      const live = await install(A, 'acme/courses', 'hr');
      const fork = await install(A, 'acme/courses', 'copy', { forkOf: live });
      const shelved = await install(A, 'acme/courses', 'shelved', { status: 'archived' });
      const foreign = await install(B, 'acme/courses', 'b-one');
      const move = (scopeIds: string[], target = 'acme/coaching') =>
        moveBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds, target });

      await expect(move([live], 'acme/courses')).rejects.toMatchObject({ status: 400 });
      await expect(move([live, foreign])).rejects.toMatchObject({ status: 404 });
      await expect(move([live, fork])).rejects.toMatchObject({ status: 409 });
      await expect(move([live, shelved])).rejects.toMatchObject({ status: 409 });
      await expect(move([])).rejects.toMatchObject({ status: 400 });
      expect(rebinds).toEqual([]);
    });

    it('stops at the plane’s first refusal and hands its sentence back verbatim, with what did move', async () => {
      await vertical('acme/courses');
      await vertical('acme/coaching');
      const [s1, s2, s3] = [
        await install(A, 'acme/courses', 'one'),
        await install(A, 'acme/courses', 'two'),
        await install(A, 'acme/courses', 'three'),
      ];
      const digest = "migration surfaces differ across lineages ('acme/courses' aaa → 'acme/coaching' bbb) — read both migration diffs, then re-run with ackMigrations";
      // Attempted in the order asked, so the second is the one the plane refuses.
      const chosen = [s1, s2, s3];
      refuseRebind = (id) => (id === chosen[1] ? digest : null);

      const outcome = await moveBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: chosen, target: 'acme/coaching' });
      expect(outcome.refusal).toEqual({ scopeId: chosen[1]!, message: digest });
      expect(outcome.moved).toEqual([chosen[0]]);
      // The third was never attempted: the operator reads the refusal and re-runs the rest.
      expect(rebinds.map((r) => r.scopeId)).toEqual([chosen[0], chosen[1]]);
    });
  });

  describe('a Move acknowledges the review it was shown (#2347)', () => {
    /** Both lineages with a version each, the target serving; installs bound to the source's. */
    const lineages = async () => {
      await vertical('acme/courses');
      await vertical('acme/coaching');
      const put = async (slug: string, digest: string) => {
        const id = ulid();
        // It says which class is the scope's own store, which a move asks of the version it leaves.
        const manifestJson = JSON.stringify({ doClasses: ['ScopeDO'], bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }] });
        await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: digest, deploymentRef: null, manifestJson });
        await host.admin.admitVersion(staff, id);
        return id;
      };
      const from = await put('acme/courses', 'g1');
      const to = await put('acme/coaching', 'g2');
      await host.admin.setVerticalServing(staff, 'acme/coaching', { ref: 'coaching-serving', versionId: to, doClasses: [], migrationTag: 't' });
      const bound = async (handle: string) => {
        const id = await install(A, 'acme/courses', handle);
        await host.admin.bindScopeVersion(staff, A, id, from);
        return id;
      };
      return { from, to, bound };
    };

    it('reads each install’s review from the plane, validated as the move is', async () => {
      const { from, to, bound } = await lineages();
      const [s1, s2] = [await bound('hr'), await bound('sales')];
      const { scopes } = await readMoveReview(planeFor(A), { vertical: 'acme/courses', scopeIds: [s1, s2], target: 'acme/coaching' });
      expect(scopes.map((r) => [r.scopeId, r.slug, r.base?.versionId, r.target.versionId, r.digestsMatch])).toEqual([
        [s1, 'hr', from, to, false],
        [s2, 'sales', from, to, false],
      ]);
      expect(scopes[0]!.review).toEqual({ base: from, digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
      // The same guards as the move: another tenant's scope is refused before any review is read.
      const foreign = await install(B, 'acme/courses', 'b-one');
      calls.length = 0;
      await expect(readMoveReview(planeFor(A), { vertical: 'acme/courses', scopeIds: [s1, foreign], target: 'acme/coaching' }))
        .rejects.toMatchObject({ status: 404 });
      expect(calls.some((c) => c.includes('rebind-review'))).toBe(false);
    });

    it('sends each install’s own binding with the acknowledgement, and hands back a review refusal’s reason', async () => {
      const { bound } = await lineages();
      const [s1, s2] = [await bound('hr'), await bound('sales')];
      const { scopes } = await readMoveReview(planeFor(A), { vertical: 'acme/courses', scopeIds: [s1, s2], target: 'acme/coaching' });
      const reviews = Object.fromEntries(scopes.map((r) => [r.scopeId, r.review]));
      refuseRebind = (id) => (id === s2
        ? { status: 412, body: { type: 'about:blank', title: 'precondition_failed', status: 412, code: 'precondition_failed', detail: 'the rebind review is stale: …', reason: 'rebind_review_stale' } }
        : null);
      const outcome = await moveBoundScopes(planeFor(A), { vertical: 'acme/courses', scopeIds: [s1, s2], target: 'acme/coaching', ackMigrations: true, reviews });
      expect(rebinds.map((r) => r.body)).toEqual([
        { vertical: 'acme/coaching', ackMigrations: true, acknowledge: { review: reviews[s1] } },
        { vertical: 'acme/coaching', ackMigrations: true, acknowledge: { review: reviews[s2] } },
      ]);
      expect(outcome).toEqual({ moved: [s1], refusal: { scopeId: s2, message: expect.stringContaining('stale'), reason: 'rebind_review_stale' } });
    });

    it('over the real plane, an unbound acknowledgement is refused with its reason, and a bound one passes the gate', async () => {
      const { from, bound } = await lineages();
      const s1 = await bound('hr');
      const plane = planeFor(A);
      // `planeFor` intercepts the rebind itself, so the real plane's gate is asked directly here.
      const real = api();
      const token = await tokenFor(A)();
      const ask = (body: unknown) => real.request(`/tenants/${A}/scopes/${s1}/rebind-vertical`, {
        method: 'POST', headers: { [SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      // First of all that it runs on no script on record: serving it makes a review read before then stale.
      const unrecorded = await ask({ vertical: 'acme/coaching', ackMigrations: true });
      expect([unrecorded.status, ((await unrecorded.json()) as { reason?: string }).reason]).toEqual([409, undefined]);
      await host.admin.setVerticalServing(staff, 'acme/courses', { ref: 'courses-serving', versionId: from, doClasses: [], migrationTag: 't' });
      await host.admin.setScopeServingRef(staff, A, s1, 'courses-serving');
      const refused = await ask({ vertical: 'acme/coaching', ackMigrations: true });
      expect([refused.status, ((await refused.json()) as { reason?: string }).reason]).toEqual([412, 'rebind_review_unbound']);
      const { review } = await plane.rebindReview(s1, 'acme/coaching');
      // Past the gate: this host has no dispatch namespace to move bytes into, which is the next refusal.
      const passed = await ask({ vertical: 'acme/coaching', ackMigrations: true, acknowledge: { review } });
      expect(passed.status).toBe(501);
    });
  });

  // -- the seam ---------------------------------------------------------------

  it('the two new authority calls are pinned to the tenant and carry what the plane needs', async () => {
    const seen: Array<{ url: string; method: string; body: unknown }> = [];
    const cp = new TenantNarrowedControlPlane({
      baseUrl: 'https://cp/api',
      credential: 't',
      tenantId: A,
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return new Response('{}', { status: 200 });
      }) as typeof globalThis.fetch,
    });
    const S = scopeId.parse(ulid());
    await cp.reapScope(S);
    await cp.rebindScopeVertical(S, 'acme/coaching');
    await cp.rebindScopeVertical(S, 'acme/coaching', { ackMigrations: true });
    expect(seen).toEqual([
      // `backup: true` — a plane with no backup store must refuse, never wipe without a copy.
      { url: `https://cp/api/tenants/${A}/scopes/${S}/reap`, method: 'POST', body: { backup: true } },
      { url: `https://cp/api/tenants/${A}/scopes/${S}/rebind-vertical`, method: 'POST', body: { vertical: 'acme/coaching' } },
      { url: `https://cp/api/tenants/${A}/scopes/${S}/rebind-vertical`, method: 'POST', body: { vertical: 'acme/coaching', ackMigrations: true } },
    ]);
  });

  it.each([
    ['names the copy the earlier try stored', 409, { reason: 'reap_started', backups: [{ scopeId: 's', capturedAt: '2026-12-11T10:00:00.000Z' }] }, [true, false]],
    ['names no copy', 409, { reason: 'reap_started' }, [true]],
    ['says a build is running', 409, { reason: 'workspace_busy' }, [true]],
  ])('a refused wipe is finished without a second backup only where the refusal %s (D-71)', async (says, status, refusal, asked) => {
    const seen: boolean[] = [];
    const cp = new TenantNarrowedControlPlane({
      baseUrl: 'https://cp/api',
      credential: 't',
      tenantId: A,
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const { backup } = JSON.parse(String(init?.body)) as { backup: boolean };
        seen.push(backup);
        return backup ? new Response(JSON.stringify({ status, detail: says, ...refusal }), { status, headers: { 'content-type': 'application/problem+json' } }) : new Response('{}', { status: 200 });
      }) as typeof globalThis.fetch,
    });
    const reaped = cp.reapScope(scopeId.parse(ulid()));
    if (asked.length === 2) await reaped;
    else await expect(reaped).rejects.toMatchObject({ status, message: expect.stringContaining(says) });
    expect(seen).toEqual(asked);
  });

  // -- who may act ------------------------------------------------------------

  it('a viewer can read the list but not act on it — the role gate is the dashboard:provision-app check', async () => {
    const owner = principalId.parse(ulid());
    for (const m of MODULES) host.registerModule(m);
    const node = await provisionDashboard(host, {
      tenantId: tenantId.parse(ulid()),
      scopeId: scopeId.parse(ulid()),
      owner,
      slug: 'roles',
      name: 'Roles',
    });
    const viewer = principalId.parse(ulid());
    const member = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: viewer, roleKey: 'viewer', node: { tenantId: node.tenantId, scopeId: null } });
    await host.admin.assignRole(staff, { principalId: member, roleKey: 'member', node: { tenantId: node.tenantId, scopeId: null } });

    const gate = async (p: typeof owner) =>
      (await host.getScope(p, node.tenantId, node.scopeId)).invoke('dashboard/authorize-scope-change', {});

    // The twin: the roles that manage installs pass through the same operation.
    await expect(gate(owner)).resolves.toEqual({ ok: true });
    await expect(gate(member)).resolves.toEqual({ ok: true });
    await expect(gate(viewer)).rejects.toThrow(/permission denied/i);
  });
});

// -- the browser's half ---------------------------------------------------------

describe('the browser helpers agree with the worker’s guard', () => {
  it('a Move shows one review per distinct diff, sends every install its own binding, and re-asks only on a review refusal (#2347)', () => {
    const r = (scopeId: string, digest: string, digestsMatch = false) => ({ scopeId, digestsMatch, review: { base: 'V1', digest } });
    const rows = [r('S1', 'd1'), r('S2', 'd1'), r('S3', 'd2'), r('S4', 'd3', true)];
    expect(web.reviewsToShow(rows).map((g) => [g.review.review.digest, g.installs.map((i) => i.scopeId)])).toEqual([
      ['d1', ['S1', 'S2']],
      ['d2', ['S3']],
    ]);
    expect(web.reviewsToShow([r('S4', 'd3', true)])).toEqual([]);
    expect(Object.keys(web.moveBindings(rows))).toEqual(['S1', 'S2', 'S3', 'S4']);
    expect(['rebind_review_stale', 'rebind_review_unbound', 'promote_review_stale', undefined].map(web.reviewMoved)).toEqual([true, true, false, false]);
  });

  it('dataLeftWords names the installs left with data, by slug, and promises only that it is recorded', () => {
    const scopes = [{ id: 'S1', slug: 'hr' }, { id: 'S2', slug: 'sales' }];
    expect(web.dataLeftWords(undefined, scopes)).toBe('');
    expect(web.dataLeftWords([], scopes)).toBe('');
    expect(web.dataLeftWords(['S1', 'S9'], scopes)).toBe(' Some stored data of hr, S9 could not be deleted; we have recorded it.');
  });

  it('isRetireArmed is the same rule on both sides of the wire', () => {
    expect(web.WITHOUT_COPY_PHRASE).toBe(WITHOUT_COPY_PHRASE);
    const cases: Array<[string, number]> = [
      ['3', 3], [' 3 ', 3], ['03', 3], ['3.0', 3], ['', 3], ['2', 3], ['4', 3], ['three', 3],
      ['0', 0], ['', 0], ['1', 1], ['10', 1], ['1', 10], ['10', 10],
    ];
    for (const [typed, count] of cases) {
      expect(web.isRetireArmed(typed, count), `${JSON.stringify(typed)} for ${count}`).toBe(isRetireArmed(typed, count));
    }
    expect(web.isRetireArmed('3', 3)).toBe(true);
    expect(web.isRetireArmed('2', 3)).toBe(false);
    // Nothing selected is never armed, whatever was typed.
    expect(web.isRetireArmed('0', 0)).toBe(false);
  });

  it('says different things about a refused Remove depending on whose installs are counted', () => {
    const refusal = "vertical 'acme/courses' still backs 3 scope(s) — delete or rebind them first";
    // None are ours: do not point at an empty list.
    expect(web.removalRefusalDetail(refusal, 0)).toMatch(/None of them are your team’s/);
    // Some are ours: point at the list, but never promise that clearing it is enough.
    const some = web.removalRefusalDetail(refusal, 2);
    expect(some).toMatch(/listed under Bound scopes/);
    expect(some).toMatch(/can also include other teams’ installs/);
    // Read failed: promise nothing about what the list holds.
    const unknown = web.removalRefusalDetail(refusal, null);
    expect(unknown).not.toMatch(/None of them/);
    expect(unknown).not.toMatch(/move or retire them/);
    // The registry's own sentence always leads, verbatim.
    for (const n of [0, 2, null]) expect(web.removalRefusalDetail(refusal, n).startsWith(refusal)).toBe(true);
  });

  it('renders a section only when something is bound — a vertical backing nothing gets none', () => {
    const row = { id: 'x', slug: 'hr', name: 'HR', status: 'active', fork: false, movable: true, verticalVersionId: null, createdAt: '2026-09-01T00:00:00Z', hostnames: [] };
    expect(web.hasBoundScopes(null)).toBe(false); // still loading: nothing to flash
    expect(web.hasBoundScopes({ live: 0, archived: 0, scopes: [] })).toBe(false);
    expect(web.hasBoundScopes({ live: 1, archived: 0, scopes: [row] })).toBe(true);
    expect(web.hasBoundScopes({ live: 0, archived: 1, scopes: [{ ...row, status: 'archived', movable: false }] })).toBe(true);
  });

  const dep = (slug: string, newest: string | null, prod = true) => ({
    slug,
    versions: newest === null ? [] : [{ createdAt: newest }],
    channels: prod ? [{ channel: 'prod' }] : [],
  });

  it('offers only the team’s other verticals that have a prod version, newest push first', () => {
    const old = dep('acme/courses', '2026-08-01T00:00:00Z');
    const renamed = dep('acme/coaching', '2026-09-10T00:00:00Z');
    const older = dep('acme/legacy', '2026-06-01T00:00:00Z');
    const unpromoted = dep('acme/draft', '2026-09-15T00:00:00Z', false);
    expect(web.moveTargets(old, [old, older, unpromoted, renamed]).map((d) => d.slug)).toEqual(['acme/coaching', 'acme/legacy']);
  });

  it('flags a rename only when another vertical of the team was pushed to more recently', () => {
    const old = dep('acme/courses', '2026-08-01T00:00:00Z');
    const renamed = dep('acme/coaching', '2026-09-10T00:00:00Z');
    expect(web.looksStrandedByRename(old, [old, renamed])).toBe(true);
    // The newest vertical is not stranded by anything…
    expect(web.looksStrandedByRename(renamed, [old, renamed])).toBe(false);
    // …and a team with a single vertical has nothing to have renamed to.
    expect(web.looksStrandedByRename(old, [old])).toBe(false);
    // A vertical with no versions at all while another has some: the classic stranded shape.
    expect(web.looksStrandedByRename(dep('acme/empty', null, false), [renamed])).toBe(true);
  });
});
