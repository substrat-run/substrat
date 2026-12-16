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
  const named = scopeId.parse(ulid());
  const other = scopeId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const calls: string[] = [];
  const deployment = {
    requestFacetMove: async (s: string) => {
      calls.push(`request ${s}`);
      return { registered: { scopeId: s, requestedAt: '2026-12-16T00:00:00.000Z', attempts: 0 } };
    },
    facetMoveState: async () => ({ class: 'object', registration: null }),
    withdrawFacetMove: async (s: string) => {
      calls.push(`withdraw ${s}`);
      return { withdrawn: true, class: 'object' };
    },
    rollbackScopeFromFacet: async (_t: string, s: string) => {
      calls.push(`rollback ${s}`);
      return { class: 'object', attempt: 1, pages: 3, batches: 1 };
    },
  } as unknown as VerticalClient;

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const post = (s: string, path: string) => app.request(`/tenants/${t}/scopes/${s}/${path}`, { method: 'POST', headers: auth });
  const audited = async (s: string) =>
    (await host.admin.auditLog(staff, { tenantId: t, scopeId: s }))
      .filter((r) => ['requestScopeFacetMove', 'withdrawScopeFacetMove', 'rollbackScopeFacet'].includes(r.action))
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
    for (const [s, vertical] of [[named, 'acme/named'], [other, 'acme/other']] as const) {
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(staff, t, s);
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
        ['rollbackScopeFacet', { outcome: 'rolled-back', class: 'object' }],
      ]),
    );
  });

  it("refuses to register or roll back an app the selection does not name, asking nothing, and still withdraws", async () => {
    calls.length = 0;
    expect((await post(other, 'facet-move')).status).toBe(409);
    expect((await post(other, 'facet-rollback')).status).toBe(409);
    expect((await post(other, 'facet-move/withdraw')).status).toBe(200);
    expect(calls).toEqual([`withdraw ${other}`]);
    expect(await audited(other)).toEqual([['withdrawScopeFacetMove', { outcome: 'withdrawn', class: 'object' }]]);
  });
});
