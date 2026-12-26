/**
 * Track B (scope-facets.md §6): a route the scope's own wake moves is seen in the scope's move state, not in the
 * admin log (`lastWakeRoute`); a move or rollback by the platform's call, which the admin log records, clears it.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { copyAndSeal, SCOPE_TRANSITION_KEY, type FacetMoveCopyProgress, type FacetMoveSide } from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const routed = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions, supervisedScope: e.SCOPE });
for (const m of MODULES) routed.registerModule(m);
const stub = (s: ScopeId) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
const side = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as FacetMoveSide;
const objectForm = (s: ScopeId) =>
  stub(s) as unknown as {
    claimScopeTransition(id: string, to: 'object'): Promise<{ claimed: true; fence: number } | { refused: string }>;
    noteFacetRollback(fence: number, copy: FacetMoveCopyProgress): Promise<unknown>;
  };
const byWake = (to: 'object' | 'supervised') => ({ to, at: expect.any(String), by: 'wake' });

async function provisioned() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'a' });
  return { t, s };
}

it("shows a move the scope's own wake made, and a rollback by the platform's call clears it", async () => {
  const { s } = await provisioned();
  expect(await routed.requestFacetMoveLocal(s)).toMatchObject({ registered: { scopeId: s } });
  await runDurableObjectAlarm(stub(s));
  await vi.waitFor(async () => expect((await routed.facetMoveStateLocal(s, { wakeRoute: true })).class).toBe('supervised'), { timeout: 10_000 });
  expect((await routed.facetMoveStateLocal(s, { wakeRoute: true })).lastWakeRoute).toEqual(byWake('supervised'));
  expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
  expect(await routed.facetMoveStateLocal(s, { wakeRoute: true })).not.toHaveProperty('lastWakeRoute');
});

it("shows a route back the scope's own wake moved after a rollback's seal, and a move by the platform's call clears it", async () => {
  const { t, s } = await provisioned();
  await routed.moveScopeIntoFacetLocal(s);
  expect(await routed.facetMoveStateLocal(s, { wakeRoute: true })).not.toHaveProperty('lastWakeRoute');
  // A rollback whose run stopped after the facet's seal: its claim lapses, and the scope's wake moves the route.
  await runInDurableObject(stub(s), (_i, state) => state.storage.deleteAlarm());
  const claimed = await objectForm(s).claimScopeTransition(ulid(), 'object');
  if (!('claimed' in claimed)) throw new Error(`not claimed (${claimed.refused})`);
  const { fence } = claimed;
  await copyAndSeal({
    scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence,
    onProgress: async (p) => void (await objectForm(s).noteFacetRollback(fence, p)),
  });
  await runInDurableObject(stub(s), (_i, state) => state.storage.delete(SCOPE_TRANSITION_KEY));
  await runDurableObjectAlarm(stub(s));
  await vi.waitFor(async () => expect((await routed.facetMoveStateLocal(s, { wakeRoute: true })).class).toBe('object'), { timeout: 10_000 });
  expect((await routed.facetMoveStateLocal(s, { wakeRoute: true })).lastWakeRoute).toEqual(byWake('object'));
  await routed.moveScopeIntoFacetLocal(s);
  expect(await routed.facetMoveStateLocal(s, { wakeRoute: true })).not.toHaveProperty('lastWakeRoute');
});
