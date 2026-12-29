/**
 * Track B (scope-facets.md §6): a call that meets a rollback between the facet's seal and the route back. The
 * facet serves nothing from its seal on and the record still names it, so the object form moves the route back
 * itself for the call, under the transition claim and only to the load the seal names (`routeBackForCall`), or
 * waits for the run holding the claim to move it. A call that cannot have the route back is refused in words
 * that say so, and nothing runs.
 *
 * Each scope here is a rollback whose run stopped after its seal: its copy loaded and the facet sealed toward
 * it (`copyAndSeal`), its claim then gone, as a run reset between the two leaves it.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { errorCodeOf, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import {
  copyAndSeal,
  FACET_ROUTE_BACK_PENDING,
  SCOPE_TRANSITION_ISSUED_KEY,
  SCOPE_TRANSITION_KEY,
  type FacetMoveSide,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
/** The app that runs both classes, over the object form `objects` (the fixture's, unless a test names another). */
const hostOver = (objects: DurableObjectNamespace = e.OBJECT_SCOPE) => {
  const h = new CloudflareScopeHost({ scope: objects, permissions, supervisedScope: e.SCOPE });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
const routed = hostOver();
/** The object form whose call waits 60 ms for the route back, not the production bound. */
const quick = e.OBJECT_SCOPE_QUICK_ROUTE_BACK;
const stub = (s: ScopeId, objects = e.OBJECT_SCOPE) => objects.get(objects.idFromName(s));
const side = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as FacetMoveSide;
const claimOf = (s: ScopeId, objects = e.OBJECT_SCOPE) =>
  (stub(s, objects) as unknown as { claimScopeTransition(id: string, to: 'object'): Promise<{ claimed: true; fence: number } | { refused: string }> })
    .claimScopeTransition(ulid(), 'object');
/** A fresh host for each call, so no call learns a moved hint from another, and each is routed as a first call. */
const touch = (t: TenantId, s: ScopeId, noteId: string, objects = e.OBJECT_SCOPE) =>
  hostOver(objects).getScope(owner, t, s).then((scope) => scope.invoke('facets/touch', { noteId }));
/** The object form's own rows, read in its store: what a call that ran there wrote. */
const objectRows = (s: ScopeId, objects = e.OBJECT_SCOPE) =>
  runInDurableObject(stub(s, objects), (_i, state) => state.storage.sql.exec('SELECT id, n FROM fixture_notes ORDER BY id').toArray());
const issued = (s: ScopeId) => runInDurableObject(stub(s), (_i, state) => state.storage.kv.get<number>(SCOPE_TRANSITION_ISSUED_KEY) ?? 0);

/** A scope moved into its facet with one note, then rolled back by a run that stopped after its seal. */
async function sealedNotRouted(objects = e.OBJECT_SCOPE) {
  const routed = hostOver(objects);
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'a' });
  await routed.moveScopeIntoFacetLocal(s);
  await runInDurableObject(stub(s, objects), (_i, state) => state.storage.deleteAlarm());
  const claimed = await claimOf(s, objects);
  if (!('claimed' in claimed)) throw new Error(`not claimed (${claimed.refused})`);
  await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(objects, s), toClass: 'object', fence: claimed.fence });
  await runInDurableObject(stub(s, objects), (_i, state) => state.storage.delete(SCOPE_TRANSITION_KEY));
  expect(await routed.scopeClassLocal(s)).toBe('supervised');
  return { t, s };
}

it.each([
  ['two calls', false],
  ['two calls and the scope wake', true],
])('moves the route back once when %s meet it at the same moment, and refuses none', async (_label, withWake) => {
  const { t, s } = await sealedNotRouted();
  const before = await issued(s);
  if (withWake) await runInDurableObject(stub(s), (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
  const [one, two] = await Promise.all([touch(t, s, 'b'), touch(t, s, 'c'), withWake ? runDurableObjectAlarm(stub(s)) : null]);
  expect([one, two]).toEqual([expect.anything(), expect.anything()]);
  expect(await routed.scopeClassLocal(s)).toBe('object');
  // One claim was issued, by whichever moved the route; the others found it held, then the route back.
  expect((await issued(s)) - before).toBe(1);
  expect(await objectRows(s)).toEqual([{ id: 'a', n: 1 }, { id: 'b', n: 1 }, { id: 'c', n: 1 }]);
});

it("refuses a call as unavailable, in words saying the scope is moving back, when another run holds the claim past the call's wait, and nothing runs", async () => {
  // An object form whose call waits 60 ms (`routeBackWaitMs`); the production bound is held below.
  const { t, s } = await sealedNotRouted(quick);
  const held = await claimOf(s, quick);
  expect(held).toMatchObject({ claimed: true });
  const asked = Date.now();
  const refused = await touch(t, s, 'b', quick).then(() => null, (err: unknown) => err);
  expect(errorCodeOf(refused)).toBe('unavailable');
  expect(String(refused)).toContain(FACET_ROUTE_BACK_PENDING);
  expect(String(refused)).not.toContain('migration failed');
  expect(Date.now() - asked).toBeGreaterThanOrEqual(60);
  expect(await hostOver(quick).scopeClassLocal(s)).toBe('supervised');
  expect(await objectRows(s, quick)).toEqual([{ id: 'a', n: 1 }]);
  // Once that run lets the claim go, the next call moves the route back and runs.
  await runInDurableObject(stub(s, quick), (_i, state) => state.storage.delete(SCOPE_TRANSITION_KEY));
  await touch(t, s, 'b', quick);
  expect(await hostOver(quick).scopeClassLocal(s)).toBe('object');
  expect(await objectRows(s, quick)).toEqual([{ id: 'a', n: 1 }, { id: 'b', n: 1 }]);
});

it('refuses a call when the route cannot move back to the load the seal names, writes nothing, and lets the claim go', async () => {
  const { t, s } = await sealedNotRouted();
  // The object form no longer holds the load the facet's seal handed the scope to.
  await runInDurableObject(stub(s), (_i, state) =>
    state.storage.sql.exec(`UPDATE _substrat_meta SET value = value || '0' WHERE key = 'write_revision'`),
  );
  const refused = await touch(t, s, 'b').then(() => null, (err: unknown) => String(err));
  expect(refused).toContain('its route cannot move back there (other-load)');
  expect(await routed.scopeClassLocal(s)).toBe('supervised');
  expect(await objectRows(s)).toEqual([{ id: 'a', n: 1 }]);
  expect(await runInDurableObject(stub(s), (_i, state) => state.storage.kv.get(SCOPE_TRANSITION_KEY) ?? null)).toBeNull();
});

it.each(['serveCall', 'serveSigned'] as const)(
  "finishes the route back only on the route's second ask, at the object form's %s door, and answers moved to a first",
  async (door) => {
    const { t, s } = await sealedNotRouted();
    const object = stub(s) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const ask = (noteId: string, routeBack: boolean) => {
      const args = ['facets/touch', { noteId }, owner, t, s];
      const opts = routeBack ? { routeBack: true } : undefined;
      // The object form checks no proof (the supervisor holds the control plane's calls to one).
      return door === 'serveCall' ? object.serveCall!('invoke', args, opts) : object.serveSigned!('invoke', args, null, null, opts);
    };
    // A first ask pays nothing for a rollback: it is answered moved, and nothing moved or ran.
    expect(await ask('b', false)).toMatchObject({ moved: true });
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    expect(await ask('b', true)).toMatchObject({ served: expect.anything() });
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await objectRows(s)).toEqual([{ id: 'a', n: 1 }, { id: 'b', n: 1 }]);
  },
);
