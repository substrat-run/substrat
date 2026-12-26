/**
 * Track B (scope-facets.md §6): a route the scope's own wake moves is seen in the scope's move state, not in the
 * admin log (`lastWakeRoute`); a move or rollback by the platform's call, which the admin log records, clears it.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { FACET_ROUTE_REFUSED } from '@substrat-run/contracts';
import {
  copyAndSeal,
  FacetMovePaused,
  OBJECT_COPY_KEY,
  SCOPE_TRANSITION_ISSUED_KEY,
  SCOPE_TRANSITION_KEY,
  type FacetMoveCopyProgress,
  type FacetMoveSide,
} from '../src/scope-facet-move.js';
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
    claimScopeTransition(id: string, to: 'object', ttlMs?: number): Promise<{ claimed: true; fence: number } | { refused: string }>;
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

it("records the route a wake moves when it finishes a move whose seal committed and whose record did not", async () => {
  const { t, s } = await provisioned();
  // The move's run stopped between its seal and its record: the object form is sealed, the route not moved.
  await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised' });
  await runInDurableObject(stub(s), (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
  await runDurableObjectAlarm(stub(s));
  await vi.waitFor(async () => expect((await routed.facetMoveStateLocal(s, { wakeRoute: true })).class).toBe('supervised'), { timeout: 10_000 });
  expect((await routed.facetMoveStateLocal(s, { wakeRoute: true })).lastWakeRoute).toEqual(byWake('supervised'));
});

it("keeps a route back a later holder took over a move error, never the refusal that asks a person to act", async () => {
  const { t, s } = await provisioned();
  await routed.moveScopeIntoFacetLocal(s);
  // A rollback whose run stopped after the facet's seal, its claim lapsed, and no wake armed to move the route.
  const claimed = await objectForm(s).claimScopeTransition(ulid(), 'object');
  if (!('claimed' in claimed)) throw new Error(`not claimed (${claimed.refused})`);
  await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence: claimed.fence });
  await runInDurableObject(stub(s), async (_i, state) => {
    await state.storage.delete(SCOPE_TRANSITION_KEY);
    await state.storage.deleteAlarm();
  });
  // The platform's call claims; a later token is issued before its route moves, as when a holder took it over.
  const call = routed.rollbackScopeFromFacetLocal(s).then(() => null, (err: unknown) => err as { message: string; extensions?: { reason?: string } });
  await vi.waitFor(async () => {
    const bumped = await runInDurableObject(stub(s), async (_i, state) => {
      const held = await state.storage.get<{ fence: number }>(SCOPE_TRANSITION_KEY);
      if (!held || held.fence <= claimed.fence) return false;
      state.storage.kv.put(SCOPE_TRANSITION_ISSUED_KEY, held.fence + 1);
      return true;
    });
    expect(bumped).toBe(true);
  }, { timeout: 10_000, interval: 1 });
  const err = await call;
  expect(err?.message).toEqual(expect.stringMatching(/did not move back \(superseded\)/));
  expect(err?.extensions?.reason).not.toBe(FACET_ROUTE_REFUSED);
});

it("shows no refused route back for a rollback's copy the facet is not sealed toward", async () => {
  const { t, s } = await provisioned();
  await runInDurableObject(stub(s), (_i, state) =>
    state.storage.sql.exec(`WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 40) INSERT INTO fixture_notes (id, n) SELECT printf('n%03d', x), 1 FROM c`),
  );
  await routed.moveScopeIntoFacetLocal(s);
  // A rollback paused after its first page: a copy marked here, a tombstone under it, the facet unsealed.
  const claimed = await objectForm(s).claimScopeTransition(ulid(), 'object', 60_000);
  if (!('claimed' in claimed)) throw new Error(`not claimed (${claimed.refused})`);
  const paused = await copyAndSeal({
    scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence: claimed.fence, maxBytes: 512, keepCopying: () => false,
  }).then(() => null, (err: unknown) => (err instanceof FacetMovePaused ? err : Promise.reject(err)));
  expect(paused).toBeInstanceOf(FacetMovePaused);
  expect(await runInDurableObject(stub(s), (_i, state) => state.storage.kv.get(OBJECT_COPY_KEY) ?? null)).toBe(s);
  const state = await routed.facetMoveStateLocal(s);
  expect(state.class).toBe('supervised');
  expect(state).not.toHaveProperty('routeBack');
});

it('reads the move state when the facet cannot answer, showing no refused route back rather than failing', async () => {
  const { s } = await provisioned();
  await routed.moveScopeIntoFacetLocal(s);
  // A supervisor that refuses every call (`ScopeFacetFenced`): its own storage holds scope rows, and no
  // supervisor ever marked it served. The object form's marked copy names it.
  const refusing = ulid();
  const supervisor = e.SCOPE.get(e.SCOPE.idFromName(refusing));
  await runInDurableObject(supervisor, (_i, state) => {
    state.storage.sql.exec('DROP TABLE IF EXISTS _substrat_supervisor');
    state.storage.sql.exec('CREATE TABLE _substrat_outbox (id TEXT PRIMARY KEY)');
    state.storage.sql.exec(`INSERT INTO _substrat_outbox (id) VALUES ('x')`);
  });
  await runInDurableObject(supervisor, (_i, state) => state.abort('route-by-wake test: fenced from now on')).catch(() => undefined);
  await expect(() => side(e.SCOPE, refusing as ScopeId).moveCheck()).rejects.toThrow(/ScopeFacetFenced/);
  await runInDurableObject(stub(s), (_i, state) => state.storage.kv.put(OBJECT_COPY_KEY, refusing));
  const state = await routed.facetMoveStateLocal(s);
  expect(state.class).toBe('supervised');
  expect(state).not.toHaveProperty('routeBack');
});
