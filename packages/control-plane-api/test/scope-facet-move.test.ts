import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';

/**
 * Track B (scope-facets.md §6): staff move one scope into a facet and back. The scope's own deployment
 * does the move (`adapter-cloudflare`'s `scope-facets/move.test.ts`, and the door in vertical-host's
 * `surface.test.ts`); this is the route in front of it: only for an app the selection names, except
 * reading and withdrawing, and every write in the admin log with the scope's own answer.
 */
describe('/tenants/:tenantId/scopes/:scopeId/facet-move (Track B)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const t2 = tenantId.parse(ulid());
  const named = scopeId.parse(ulid());
  const other = scopeId.parse(ulid());
  const named2 = scopeId.parse(ulid());
  const preview2 = scopeId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const calls: string[] = [];
  /** The deployment's registrations, by scope: the attempts each has had. */
  const registered = new Map<string, number>();
  /** The scopes a facet serves now. */
  const moved = new Set<string>();
  const registration = (s: string) => ({ scopeId: s, requestedAt: '2026-12-16T00:00:00.000Z', attempts: registered.get(s)! });
  const deployment = {
    requestFacetMove: async (s: string) => {
      calls.push(`request ${s}`);
      registered.set(s, 0);
      return { registered: registration(s) };
    },
    facetMoveState: async (s: string) => ({ class: moved.has(s) ? 'supervised' : 'object', registration: registered.has(s) ? registration(s) : null }),
    withdrawFacetMove: async (s: string) => {
      calls.push(`withdraw ${s}`);
      return { withdrawn: registered.delete(s), class: 'object' };
    },
    rollbackScopeFromFacet: async (_t: string, s: string) => {
      calls.push(`rollback ${s}`);
      moved.delete(s);
      return { class: 'object', attempt: 1, pages: 3, batches: 1 };
    },
  } as unknown as VerticalClient;

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const post = (s: string, path: string) => app.request(`/tenants/${t}/scopes/${s}/${path}`, { method: 'POST', headers: auth });
  const audited = async (s: string, tenant = t) =>
    (await host.admin.auditLog(staff, { tenantId: tenant, scopeId: s }))
      .filter((r) => ['requestScopeFacetMove', 'withdrawScopeFacetMove', 'rollBackScopeFacet'].includes(r.action))
      .map((r) => [r.action, r.after]);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-scope-facet-move-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVertical: async () => deployment,
      scopeFacetMoveApps: new Set(['acme/named']),
    });
    await host.admin.createTenant(staff, { id: t, slug: 'facet-co', name: 'Facet Co' });
    await host.admin.createTenant(staff, { id: t2, slug: 'facet-two', name: 'Facet Two' });
    const scopes = [
      [t, named, 'acme/named', undefined],
      [t, other, 'acme/other', undefined],
      [t2, named2, 'acme/named', undefined],
      [t2, preview2, 'acme/named', 'preview'],
    ] as const;
    for (const [tenant, s, vertical, kind] of scopes) {
      await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical, ...(kind ? { kind } : {}) });
      await host.admin.activateScope(staff, tenant, s);
    }
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("registers, withdraws and rolls back a named app's scope, each audited with the scope's answer", async () => {
    const registered = await post(named, 'facet-move');
    expect(registered.status).toBe(202);
    expect(await registered.json()).toMatchObject({ registered: { scopeId: named, attempts: 0 } });
    expect((await post(named, 'facet-move/withdraw')).status).toBe(200);
    expect(await (await post(named, 'facet-rollback')).json()).toEqual({ class: 'object', attempt: 1, pages: 3, batches: 1 });
    const state = await app.request(`/tenants/${t}/scopes/${named}/facet-move`, { headers: auth });
    expect(await state.json()).toEqual({ class: 'object', registration: null });
    expect(calls).toEqual([`request ${named}`, `withdraw ${named}`, `rollback ${named}`]);
    expect(await audited(named)).toEqual(
      expect.arrayContaining([
        ['requestScopeFacetMove', { outcome: 'registered' }],
        ['withdrawScopeFacetMove', { outcome: 'withdrawn', class: 'object' }],
        ['rollBackScopeFacet', { outcome: 'rolled-back', class: 'object' }],
      ]),
    );
  });

  it("refuses to register or roll back an app the selection does not name, asking nothing, and still withdraws", async () => {
    calls.length = 0;
    expect((await post(other, 'facet-move')).status).toBe(409);
    expect((await post(other, 'facet-rollback')).status).toBe(409);
    expect((await post(other, 'facet-move/withdraw')).status).toBe(200);
    expect(calls).toEqual([`withdraw ${other}`]);
    expect(await audited(other)).toEqual([['withdrawScopeFacetMove', { outcome: 'not-registered', class: 'object' }]]);
  });

  const wave = (body: object) => app.request('/facet-moves', { method: 'POST', headers: auth, body: JSON.stringify(body) });
  const progress = async (query: string) => (await app.request(`/facet-moves/progress?vertical=acme%2Fnamed&${query}`, { headers: auth })).json();

  it("registers a wave over its tenants' primary scopes, reads it page by page, and pauses it by withdrawing", async () => {
    calls.length = 0;
    const asked = await wave({ vertical: 'acme/named', tenantIds: [t, t2], action: 'request' });
    expect(asked.status).toBe(200);
    expect(await asked.json()).toMatchObject({ action: 'request', counts: { registered: 2 } });
    // The preview is not a scope a wave moves: it is never asked.
    expect(calls.sort()).toEqual([`request ${named}`, `request ${named2}`].sort());
    expect(await audited(named2, t2)).toEqual([['requestScopeFacetMove', { outcome: 'registered' }]]);

    registered.set(named2, 2); // a wake tried it twice
    const first = await progress(`tenantId=${t}&tenantId=${t2}&limit=1`);
    expect(first.scopes).toHaveLength(1);
    const second = await progress(`tenantId=${t}&tenantId=${t2}&limit=1&cursor=${first.nextCursor}`);
    expect([...first.scopes, ...second.scopes].map((s: { scopeId: string; standing: string }) => [s.scopeId, s.standing]).sort()).toEqual(
      [[named, 'registered'], [named2, 'retrying']].sort(),
    );
    expect(second.nextCursor).toBeNull();

    expect(await (await wave({ vertical: 'acme/named', tenantIds: [t, t2], action: 'withdraw' })).json()).toMatchObject({ counts: { withdrawn: 2 } });
    expect((await progress(`tenantId=${t}&tenantId=${t2}`)).counts).toEqual({ object: 2, registered: 0, retrying: 0, supervised: 0, unreachable: 0 });
  });

  it('rolls back only the moved scopes of a wave, and tells a still-registered move apart, auditing only the rollback', async () => {
    calls.length = 0;
    moved.add(named2);
    registered.set(named, 0);
    const before = (await audited(named)).length;
    const answer = await (await wave({ vertical: 'acme/named', tenantIds: [t, t2], action: 'rollback' })).json();
    expect(answer.counts).toEqual({ 'rolled-back': 1, 'move-registered': 1 });
    expect(calls).toEqual([`rollback ${named2}`]);
    expect(await audited(named2, t2)).toContainEqual(['rollBackScopeFacet', { outcome: 'rolled-back', class: 'object' }]);
    expect(await audited(named)).toHaveLength(before);

    registered.delete(named);
    expect((await (await wave({ vertical: 'acme/named', tenantIds: [t], action: 'rollback' })).json()).scopes).toEqual([
      { tenantId: t, scopeId: named, outcome: 'not-moved', class: 'object' },
    ]);
  });

  it('refuses to register or roll back a wave of an app the selection does not name, asking nothing', async () => {
    calls.length = 0;
    for (const action of ['request', 'rollback']) expect((await wave({ vertical: 'acme/other', tenantIds: [t], action })).status).toBe(409);
    expect(calls).toEqual([]);
  });
});
