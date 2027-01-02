/**
 * A move of a scope between its object and its facet, and a move of the same scope between two scripts, over one
 * another (scope-facets.md §6): whatever happens between the class move's copy and its tombstone, every row is in one
 * store once, and the class move takes no store that is the script move's. The run is the host's or the scope's own
 * wake, stopped right before its tombstone (`stopBeforeSeal`).
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { unwrapReply } from '../src/do-reply.js';
import { classMoveTarget, definiteMoveFailure, FACET_ROLLBACK_REQUEST_KEY, type FacetRollbackRequest } from '../src/scope-facet-move.js';
import { count, e, existingScope, facetNotes, invoke, movedScope, objectNotes, objectStub, rollbackPausedMidLoad, routed, side } from './move-fixture.js';

type Dump = Awaited<ReturnType<typeof routed.exportScopeLocal>>;
const object = (s: ScopeId) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));

/**
 * Run `between` once, as a class move of `s` has copied, loaded and checked and is about to seal: its last step before
 * that is at the scope's object both ways. `seals` counts how often a run came there. The two meet by looking, since
 * the run and the test are two requests.
 */
async function stopBeforeSeal(s: ScopeId, into: 'object' | 'facet', run: () => Promise<unknown>, between: () => Promise<unknown>) {
  const method = into === 'object' ? 'takeScopeWorkState' : 'scopeWorkState';
  const state = { seals: 0, go: false };
  const undo = await runInDurableObject(object(s), (instance) => {
    const proto = Object.getPrototypeOf(instance) as Record<string, (...args: unknown[]) => unknown>;
    const own = Object.getOwnPropertyDescriptor(proto, method);
    const real = proto[method]!;
    proto[method] = async function (this: { ctx: DurableObjectState }, ...args: unknown[]) {
      if (this.ctx.id.name === s && ++state.seals === 1) while (!state.go) await new Promise((r) => setTimeout(r, 5));
      return real.apply(this, args);
    };
    return () => (own ? Object.defineProperty(proto, method, own) : delete proto[method]);
  });
  try {
    const ended = run().then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.waitFor(() => expect(state.seals).toBe(1), { timeout: 10_000 });
    try {
      await between();
    } finally {
      state.go = true;
    }
    return { ...((await ended) as { value?: unknown; error?: unknown }), seals: state.seals };
  } finally {
    undo();
  }
}

/** The scope's dump with one note, `id`, in the place of every note it had. */
const withOnly = (tables: Dump, id: string) =>
  tables.map((t) => (t.name === 'fixture_notes' ? { ...t, rows: t.rows.slice(0, 1).map((r) => r.map((v, i) => (t.columns[i] === 'id' ? id : v))) } : t));
const notes = async (s: ScopeId) => {
  const at = (await routed.exportScopeLocal(s)).find((x) => x.name === 'fixture_notes')!;
  return at.rows.map((r) => r[at.columns.indexOf('id')]).sort();
};
/** A script move's load into the store that serves the scope here. */
const loadFor = async ({ t, s }: { t: TenantId; s: ScopeId }, tables: Dump, awaits?: string) => {
  const loadStamp = ulid();
  const expectHere = await routed.loadMarkerLocal(s);
  await routed.restoreScopeLocal(s, tables, { tenantId: t, sourceScopeId: s, exact: true, ...(awaits ? { loadStamp, expect: expectHere, awaits } : {}) });
};
const open = (s: ScopeId, moveId: string) => routed.moveSealLocal(s, { act: 'open', moveId });
/** A script move takes the scope away from the store that serves it here; its id. */
const leave = async (s: ScopeId) => {
  const moveId = ulid();
  expect(await routed.moveSealLocal(s, { act: 'seal', moveId, ms: 60_000, expect: await routed.loadMarkerLocal(s) })).toEqual({ done: true });
  expect(await routed.moveSealLocal(s, { act: 'leave', moveId })).toEqual({ done: true });
  return moveId;
};
const requestRollback = (s: ScopeId) =>
  runInDurableObject(object(s), (instance) => (instance as unknown as { requestFacetRollback(id: string): Promise<unknown> }).requestFacetRollback(s));
const inFacet = async () => {
  const w = await movedScope();
  await invoke(routed, w.t, w.s, 'facets/touch', { noteId: 'c' });
  return w;
};

it('a script move that loads the facet twice before a rollback seals: refused for good, and the second load alone stands', async () => {
  const w = await inFacet();
  const { t, s } = w;
  const tables = await routed.exportScopeLocal(s);
  const [dead, next] = [ulid(), ulid()];
  const run = await stopBeforeSeal(s, 'object', () => routed.rollbackScopeFromFacetLocal(s, { tenantId: t }), async () => {
    await loadFor(w, tables, dead);
    await loadFor(w, withOnly(tables, 'new'), next);
  });
  // Definite, across the two objects: so the copy in the object goes, and no later run continues it.
  expect([definiteMoveFailure(run.error), String(run.error), run.seals]).toEqual([true, expect.stringContaining('a move between scripts took the scope'), 1]);
  expect([await facetNotes(s), await objectNotes(s), await routed.scopeClassLocal(s), await side(e.SCOPE, s).keptCopy()]).toEqual([1, 0, 'supervised', null]);
  expect(await open(s, dead)).toEqual({ refused: 'changed', left: next });
  expect(await open(s, next)).toEqual({ done: true });
  expect(await notes(s)).toEqual(['new']);
}, 60_000);

it('a plain load of the facet before a rollback seals: copied again, and the new rows alone move', async () => {
  const w = await inFacet();
  const tables = await routed.exportScopeLocal(w.s);
  const run = await stopBeforeSeal(w.s, 'object', () => routed.rollbackScopeFromFacetLocal(w.s, { tenantId: w.t }), () => loadFor(w, withOnly(tables, 'new')));
  expect([run.error, run.seals]).toEqual([undefined, 2]);
  expect([await notes(w.s), await routed.scopeClassLocal(w.s), await facetNotes(w.s)]).toEqual([['new'], 'object', 0]);
}, 60_000);

it('a load in pieces that has begun before a tombstone arrives: refused, and the load ends whole', async () => {
  const { t, s } = await inFacet();
  const facet = side(e.SCOPE, s);
  const tables = await routed.exportScopeLocal(s);
  // As a class move's first page does: it leaves a stamp where there is none.
  await facet.exportDumpPage(null, { stamp: true });
  const read = await facet.loadMarker();
  const claimed = await objectStub(s).claimScopeTransition(ulid(), 'object');
  if ('refused' in claimed) throw new Error(claimed.refused);
  const stage = ulid();
  await facet.stageDumpPage(stage, 0, tables);
  const step = () => facet.loadStagedStep(stage, s, { sourceScopeId: s, exact: true, markCopy: false, provisionedFor: t, expect: read, pieceRows: 1 });
  expect(await step()).toMatchObject({ refused: false });
  const seal = async () => facet.wipeCarried(s, read.loadStamp, { to: classMoveTarget('object'), at: new Date().toISOString() }, { expectRevision: read.revision, transitionFence: claimed.fence });
  await expect(seal()).resolves.toBe(false);
  for (let n = 0; n < 200 && !(await step()).done; n++);
  expect([await facetNotes(s), await side(e.SCOPE, s).keptCopy(), unwrapReply(await facet.moveCheck()).carriedAwayTo]).toEqual([3, null, null]);
}, 60_000);

it('a tombstone that names the revision of now and the load of before: refused, by the load stamp alone', async () => {
  const w = await inFacet();
  const facet = side(e.SCOPE, w.s);
  const tables = await routed.exportScopeLocal(w.s);
  await facet.exportDumpPage(null, { stamp: true });
  const { loadStamp } = await facet.loadMarker();
  await loadFor(w, withOnly(tables, 'new'));
  const now = await facet.loadMarker();
  expect(now.loadStamp).not.toBe(loadStamp);
  const claimed = await objectStub(w.s).claimScopeTransition(ulid(), 'object');
  if ('refused' in claimed) throw new Error(claimed.refused);
  const sealed = facet.wipeCarried(w.s, loadStamp, { to: classMoveTarget('object'), at: new Date().toISOString() }, { expectRevision: now.revision, transitionFence: claimed.fence });
  await expect(sealed).resolves.toBe(false);
  expect(await facetNotes(w.s)).toBe(1);
}, 60_000);

it.each([
  ['with no write since: it moves whole', [], 1, ['a', 'b']],
  ['and written: copied again, with the write', ['late'], 2, ['a', 'b', 'late']],
])('a store opened between a copy out of it and its tombstone, %s', async (_name, writes, seals, whole) => {
  const w = await existingScope();
  const moveId = ulid();
  await loadFor(w, await routed.exportScopeLocal(w.s), moveId);
  const run = await stopBeforeSeal(w.s, 'facet', () => routed.moveScopeIntoFacetLocal(w.s), async () => {
    expect(await open(w.s, moveId)).toEqual({ done: true });
    for (const noteId of writes) await invoke(routed, w.t, w.s, 'facets/touch', { noteId });
  });
  expect([run.error, run.seals]).toEqual([undefined, seals]);
  expect([await notes(w.s), await routed.scopeClassLocal(w.s), await objectNotes(w.s)]).toEqual([whole, 'supervised', 0]);
}, 60_000);

it.each([
  ['with a load', true],
  ['with no load, its rows as they were', false],
])('a rollback by wakes whose scope goes away and comes back %s while it runs: refused at its seal, copied once, stopped', async (_name, loaded) => {
  const w = await inFacet();
  const { t, s } = w;
  await runInDurableObject(object(s), async (instance, state) => {
    await (instance as unknown as { requestFacetRollback(id: string): Promise<unknown> }).requestFacetRollback(s);
    await state.storage.setAlarm(Date.now() + 3_600_000);
  });
  const tables = await routed.exportScopeLocal(s);
  const run = await stopBeforeSeal(s, 'object', () => runDurableObjectAlarm(object(s)), async () => {
    const moveId = await leave(s);
    const back = loaded ? ulid() : moveId;
    if (loaded) await loadFor(w, tables, back);
    expect(await open(s, back)).toEqual({ done: true });
  });
  expect(run.seals).toBe(1);
  const held = () => runInDurableObject(object(s), (_i, state) => state.storage.kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY));
  const stopped = { attempts: 1, stopped: { reason: 'tries', detail: expect.stringMatching(/held for a move to another script after this rollback was asked for/) } };
  await vi.waitFor(async () => expect(await held()).toMatchObject(stopped), { timeout: 10_000 });
  await runInDurableObject(object(s), (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
  await runDurableObjectAlarm(object(s));
  expect(await held()).toMatchObject(stopped);
  expect([await count(routed, t, s), await routed.scopeClassLocal(s), await objectNotes(s)]).toEqual([3, 'supervised', 0]);
}, 60_000);

it('a rollback asked for again once its scope has gone and come back, the first still waiting after a failed try: it runs', async () => {
  const { s } = await inFacet();
  await requestRollback(s);
  await runInDurableObject(object(s), async (_i, state) => {
    await state.storage.deleteAlarm();
    const held = state.storage.kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY)!;
    state.storage.kv.put(FACET_ROLLBACK_REQUEST_KEY, { ...held, attempts: 1, lastError: 'planted', lastTriedAt: new Date().toISOString() });
  });
  expect(await open(s, await leave(s))).toEqual({ done: true });
  await requestRollback(s);
  await vi.waitFor(async () => expect(await routed.scopeClassLocal(s)).toBe('object'), { timeout: 10_000 });
  expect([(await notes(s)).length, await facetNotes(s)]).toEqual([3, 0]);
}, 60_000);

it.each(['withdrawn', 'erased', 'deleted'] as const)('a rollback half way into its object, the facet awaiting a script move, is %s: it finishes, and no copy is left in the object', async (how) => {
  const w = await inFacet();
  const { t, s } = w;
  const claim = ulid();
  const claimed = await objectStub(s).claimScopeTransition(claim, 'object');
  if ('refused' in claimed) throw new Error(claimed.refused);
  const tables = await routed.exportScopeLocal(s);
  await rollbackPausedMidLoad(t, s, claimed.fence);
  await objectStub(s).releaseScopeTransition(claim);
  await loadFor(w, tables, ulid());
  if (how === 'withdrawn') {
    await runInDurableObject(object(s), async (instance, state) => {
      await (instance as unknown as { requestFacetRollback(id: string): Promise<unknown> }).requestFacetRollback(s);
      await state.storage.deleteAlarm();
    });
    expect(await routed.withdrawFacetRollbackLocal(s)).toEqual({ withdrawn: true });
  } else if (how === 'erased') await routed.redactSubjectLocal(s, 'person-a');
  else await routed.deleteScopeLocal(s, t);
  // A deleted facet has no table left to count.
  expect([await objectNotes(s), await facetNotes(s).catch((err: Error) => err.message.includes('no such table'))]).toEqual([0, how === 'deleted' ? true : 3]);
}, 60_000);
