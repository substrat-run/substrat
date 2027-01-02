/**
 * Track B (scope-facets.md §6): the doors that move, copy or replace a whole scope's data, for a scope that lives in
 * a facet. Each reads and writes the facet, never the sealed object beside it. Two scripts are two pairs of classes:
 * `routed` is the one the scope starts in, `elsewhere` another that serves both classes, `objectScript` one that runs
 * the object form alone. Every scope here was moved into its facet and written there after, so a read of anything
 * else shows.
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { scopeId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { metaValueIn, ulid, CARRIED_AWAY_KEY, type LoadMarker } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { FACET_ROLLBACK_REQUEST_KEY, type FacetRollbackRequest } from '../src/scope-facet-move.js';
import { count, e, existingScope, facetNotes, hostOver, invoke, objectNotes, objectOnly, objectStub, routed, side } from './move-fixture.js';

const elsewhere = hostOver(e.OBJECT_SCOPE_OFF, e.HELD_SCOPE);
const objectScript = hostOver(e.OBJECT_SCOPE_PAGED);

/** A scope in its facet, with a third note written there. */
const inFacet = async () => {
  const w = await existingScope();
  await routed.moveScopeIntoFacetLocal(w.s);
  await invoke(routed, w.t, w.s, 'facets/touch', { noteId: 'c' });
  expect(await facetNotes(w.s)).toBe(3);
  return w;
};
/** What the store a call reaches says of where its data went. */
const markOf = async (h: CloudflareScopeHost, s: ScopeId) => {
  const page = await h.readTombstoneTable(s, { table: '_substrat_meta', limit: 100, offset: 0 });
  const mark = metaValueIn(page.rows, page.columns, CARRIED_AWAY_KEY);
  return mark === null ? null : (JSON.parse(mark) as { to: string }).to;
};
const sealedObject = (s: ScopeId) => expect(markOf(objectOnly, s)).resolves.toBe('scope-class:supervised');

/** One move of a scope between two scripts, by the calls the control plane makes: staged, loaded, held, left and wiped. */
const moveScripts = async (from: CloudflareScopeHost, to: CloudflareScopeHost, { t, s }: { t: TenantId; s: ScopeId }, script: string) => {
  const moveId = ulid();
  const stageId = ulid();
  const expectHere = await to.loadMarkerLocal(s);
  let cursor: string | null = null;
  let source: LoadMarker = { loadStamp: null, revision: null };
  let seq = 0;
  do {
    const page = await from.exportScopePageLocal(s, cursor, { stamp: true });
    if (cursor === null) source = { loadStamp: page.loadStamp ?? null, revision: page.revision ?? null };
    await to.stageScopePageLocal(s, stageId, seq++, page.tables);
    cursor = page.next;
  } while (cursor !== null);
  const loadStamp = ulid();
  await to.restoreStagedScopeLocal(s, stageId, { tenantId: t, sourceScopeId: s, exact: true, loadStamp, expect: expectHere });
  expect(await to.moveSealLocal(s, { act: 'hold', moveId, ms: 60_000, expect: { loadStamp } })).toEqual({ done: true });
  expect(await from.moveSealLocal(s, { act: 'seal', moveId, ms: 60_000, expect: source })).toEqual({ done: true });
  await expect(invoke(from, t, s, 'facets/touch', { noteId: 'late' })).rejects.toThrow();
  return {
    moveId,
    leave: async () => {
      expect(await from.moveSealLocal(s, { act: 'leave', moveId })).toEqual({ done: true });
      expect(await to.moveSealLocal(s, { act: 'release', moveId })).toEqual({ done: true });
    },
    wipe: () => from.wipeCarriedLocal(s, source.loadStamp, { to: script, at: new Date().toISOString() }, { expectRevision: source.revision }),
  };
};

it.each([
  ['one that serves both classes', elsewhere],
  ['one that runs the object form alone', objectScript],
])("moves a facet's scope onto another script, %s, and brings it back into its facet", async (_name, other) => {
  const w = await inFacet();
  const { t, s } = w;
  const away = await moveScripts(routed, other, w, 'script-b');
  await away.leave();
  expect(await count(other, t, s)).toBe(3);
  await expect(invoke(routed, t, s, 'facets/touch', { noteId: 'late' })).rejects.toThrow();
  // The clean-up reaches the facet: its rows go, and the script goes on saying a facet holds the scope there.
  expect(await away.wipe()).toBe(true);
  expect(await facetNotes(s)).toBe(0);
  expect(await markOf(routed, s)).toBe('script-b');
  expect(await routed.scopeClassLocal(s)).toBe('supervised');
  await sealedObject(s);

  await invoke(other, t, s, 'facets/touch', { noteId: 'd' });
  const back = await moveScripts(other, routed, w, 'script-a');
  await back.leave();
  expect(await count(routed, t, s)).toBe(4);
  expect(await facetNotes(s)).toBe(4);
  await sealedObject(s);
}, 60_000);

it("does not roll a facet's scope back into its object once the scope has left the script", async () => {
  const w = await inFacet();
  const away = await moveScripts(routed, elsewhere, w, 'script-b');
  await away.leave();
  await expect(routed.rollbackScopeFromFacetLocal(w.s, { tenantId: w.t })).rejects.toThrow(/moved to another script/);
  expect(await routed.scopeClassLocal(w.s)).toBe('supervised');
  await sealedObject(w.s);
  // Nor is the facet sealed by a rollback that had begun before the scope left.
  const claimed = await objectStub(w.s).claimScopeTransition(ulid(), 'object');
  if ('refused' in claimed) throw new Error(claimed.refused);
  const { loadStamp, revision } = await routed.loadMarkerLocal(w.s);
  const facet = side(e.SCOPE, w.s);
  await expect(
    (async () => facet.wipeCarried(w.s, loadStamp, { to: 'scope-class:object', at: new Date().toISOString() }, { expectRevision: revision, transitionFence: claimed.fence }))(),
  ).rejects.toThrow(/no longer the one served/);
  expect(await facetNotes(w.s)).toBe(3);
  expect(await away.wipe()).toBe(true);
  expect(await count(elsewhere, w.t, w.s)).toBe(3);
}, 60_000);

it('stops a rollback by wakes at its first try once the scope has left the script, and says so', async () => {
  const w = await inFacet();
  await (await moveScripts(routed, elsewhere, w, 'script-b')).leave();
  expect(await routed.requestFacetRollbackLocal(w.s)).toMatchObject({ registered: { attempts: 0 } });
  const object = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(w.s));
  const standing = async () => (await routed.facetMoveStateLocal(w.s, { wakeRoute: true })).rollback;
  const stopped = {
    registration: expect.objectContaining({ attempts: 1, stopped: expect.objectContaining({ reason: 'tries', detail: expect.stringMatching(/moved to another script.*Withdraw the rollback/) }) }),
  };
  // By the alarm the request armed; a later wake finds it stopped, and tries nothing.
  await vi.waitFor(async () => expect(await standing()).toEqual(stopped), { timeout: 10_000 });
  await runInDurableObject(object, (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
  await runDurableObjectAlarm(object);
  expect(await standing()).toEqual(stopped);
  expect(await routed.withdrawFacetRollbackLocal(w.s)).toEqual({ withdrawn: true });
  expect(await standing()).toBeNull();
  expect([await count(elsewhere, w.t, w.s), await routed.scopeClassLocal(w.s)]).toEqual([3, 'supervised']);
}, 60_000);

/** A rollback by wakes that failed once and waits for its next try, which `due` runs. */
const waitingRollback = async (s: ScopeId) => {
  const stub = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  const triedAt = (state: DurableObjectState, at: number) =>
    state.storage.kv.put(FACET_ROLLBACK_REQUEST_KEY, {
      ...state.storage.kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY)!, attempts: 1, lastTriedAt: new Date(at).toISOString(),
    });
  await runInDurableObject(stub, async (instance, state) => {
    await (instance as unknown as { requestFacetRollback(scopeId: string): Promise<unknown> }).requestFacetRollback(s);
    triedAt(state, Date.now() + 3_600_000);
  });
  return {
    due: async () => {
      await runInDurableObject(stub, async (_i, state) => {
        triedAt(state, 0);
        await state.storage.setAlarm(Date.now() + 3_600_000);
      });
      await runDurableObjectAlarm(stub);
    },
  };
};

it('takes no class move at a store that awaits its move between scripts, by wakes or by call, until it is opened', async () => {
  const w = await inFacet();
  const { t, s } = w;
  const object = objectStub(s);
  // A rollback by wakes that failed once and waits for its next try, before the scope goes away.
  const rollback = await waitingRollback(s);
  await (await moveScripts(routed, elsewhere, w, 'script-b')).leave();
  await invoke(elsewhere, t, s, 'facets/touch', { noteId: 'd' });

  // The way back dies after its load: nothing is left, and its hold is over.
  const moveId = ulid();
  const loadStamp = ulid();
  const expectHere = await routed.loadMarkerLocal(s);
  await routed.restoreScopeLocal(s, await elsewhere.exportScopeLocal(s), { tenantId: t, sourceScopeId: s, exact: true, loadStamp, expect: expectHere, awaits: moveId });
  expect(await routed.moveSealLocal(s, { act: 'hold', moveId, ms: 1, expect: { loadStamp } })).toEqual({ done: true });
  await new Promise((done) => setTimeout(done, 5));

  await rollback.due();
  expect((await routed.facetMoveStateLocal(s, { wakeRoute: true })).rollback).toEqual({
    registration: expect.objectContaining({ attempts: 2, stopped: expect.objectContaining({ detail: expect.stringMatching(/has not finished.*ask again once the scope is served here/) }) }),
  });
  expect(await routed.withdrawFacetRollbackLocal(s)).toEqual({ withdrawn: true });
  await expect(routed.rollbackScopeFromFacetLocal(s, { tenantId: t })).rejects.toThrow(/has not finished/);
  // Nor by a class move that was past the fence already.
  const claim = ulid();
  const claimed = await object.claimScopeTransition(claim, 'object');
  if ('refused' in claimed) throw new Error(claimed.refused);
  const { revision } = await routed.loadMarkerLocal(s);
  const facet = side(e.SCOPE, s);
  await expect(
    (async () => facet.wipeCarried(s, loadStamp, { to: 'scope-class:object', at: new Date().toISOString() }, { expectRevision: revision, transitionFence: claimed.fence }))(),
  ).rejects.toThrow(/no longer the one served/);
  await object.releaseScopeTransition(claim);
  expect([await facetNotes(s), await routed.scopeClassLocal(s)]).toEqual([4, 'supervised']);
  await sealedObject(s);

  expect(await routed.moveSealLocal(s, { act: 'open', moveId })).toEqual({ done: true });
  await invoke(routed, t, s, 'facets/touch', { noteId: 'e' });
  expect(await count(routed, t, s)).toBe(5);
  // Served here again, it is rolled back as any other.
  await routed.rollbackScopeFromFacetLocal(s, { tenantId: t });
  expect([await count(routed, t, s), await routed.scopeClassLocal(s)]).toEqual([5, 'object']);
}, 60_000);

it.each([
  ['loaded back and opened', true],
  ['opened again with no load', false],
])('does not run a rollback by wakes asked for before the scope went to another script, %s, until it is asked again', async (_name, loaded) => {
  const w = await inFacet();
  const { t, s } = w;
  const rollback = await waitingRollback(s);
  const away = await moveScripts(routed, elsewhere, w, 'script-b');
  await away.leave();
  const moveId = loaded ? ulid() : away.moveId;
  if (loaded) {
    await routed.restoreScopeLocal(s, await elsewhere.exportScopeLocal(s), { tenantId: t, sourceScopeId: s, exact: true, loadStamp: ulid(), expect: await routed.loadMarkerLocal(s), awaits: moveId });
  }
  expect(await routed.moveSealLocal(s, { act: 'open', moveId })).toEqual({ done: true });
  await rollback.due();
  expect((await routed.facetMoveStateLocal(s, { wakeRoute: true })).rollback).toEqual({
    registration: expect.objectContaining({ attempts: 2, stopped: expect.objectContaining({ detail: expect.stringMatching(/held for a move to another script after this rollback was asked for/) }) }),
  });
  expect([await count(routed, t, s), await routed.scopeClassLocal(s)]).toEqual([3, 'supervised']);

  expect(await routed.requestFacetRollbackLocal(s)).toMatchObject({ registered: { attempts: 0 } });
  await vi.waitFor(async () => expect(await routed.scopeClassLocal(s)).toBe('object'), { timeout: 10_000 });
  expect(await count(routed, t, s)).toBe(3);
}, 60_000);

it('does not move a scope into its facet, by call or by wake, while its object awaits a move between scripts', async () => {
  const { t, s } = await existingScope();
  const moveId = ulid();
  const loadStamp = ulid();
  const expectHere = await routed.loadMarkerLocal(s);
  await routed.restoreScopeLocal(s, await routed.exportScopeLocal(s), { tenantId: t, sourceScopeId: s, exact: true, loadStamp, expect: expectHere, awaits: moveId });
  const held = await objectNotes(s);

  await expect(routed.moveScopeIntoFacetLocal(s)).rejects.toThrow(/a move between scripts took the scope/);
  await routed.requestFacetMoveLocal(s);
  await runDurableObjectAlarm(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)));
  expect([await objectNotes(s), await facetNotes(s), await routed.scopeClassLocal(s), await markOf(objectOnly, s)]).toEqual([held, 0, 'object', null]);

  expect(await routed.moveSealLocal(s, { act: 'open', moveId })).toEqual({ done: true });
  await vi.waitFor(async () => expect(await routed.scopeClassLocal(s)).toBe('supervised'), { timeout: 10_000 });
  await invoke(routed, t, s, 'facets/touch', { noteId: 'z' });
  expect(await facetNotes(s)).toBe(held + 1);
}, 60_000);

it("restores into the facet, whole and staged, and leaves the object sealed", async () => {
  const { t, s } = await inFacet();
  const before = await routed.exportScopeLocal(s);
  for (const staged of [false, true]) {
    await invoke(routed, t, s, 'facets/touch', { noteId: 'after' });
    expect(await facetNotes(s)).toBe(4);
    if (staged) {
      const stageId = ulid();
      await routed.stageScopePageLocal(s, stageId, 0, before);
      await routed.restoreStagedScopeLocal(s, stageId, { tenantId: t, sourceScopeId: s });
    } else await routed.restoreScopeLocal(s, before, { tenantId: t, sourceScopeId: s });
    expect(await facetNotes(s)).toBe(3);
    expect(await count(routed, t, s)).toBe(3);
    await sealedObject(s);
  }
}, 60_000);

it("copies the facet's rows: an export, its pages, a snapshot and a preview on another script", async () => {
  const { t, s } = await inFacet();
  const notesIn = (tables: readonly { name: string; rows: readonly unknown[] }[]) => tables.filter((x) => x.name === 'fixture_notes').flatMap((x) => x.rows).length;
  expect(notesIn(await routed.exportScopeLocal(s))).toBe(3);
  // The pages a safety copy, a preview and a move are made from, small enough that there are many.
  const preview = scopeId.parse(ulid());
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page = await routed.exportScopePageLocal(s, cursor, { maxBytes: 200 });
    await elsewhere.stageScopePageLocal(preview, 'stage-1', pages++, page.tables);
    cursor = page.next;
  } while (cursor !== null);
  expect(pages).toBeGreaterThan(1);
  const snapshot = scopeId.parse(ulid());
  await routed.snapshotScopeLocal(s, snapshot, t);
  expect(await count(routed, t, snapshot)).toBe(3);
  await elsewhere.restoreStagedScopeLocal(preview, 'stage-1', { tenantId: t, sourceScopeId: s, exact: true });
  expect(await count(elsewhere, t, preview)).toBe(3);
  // The source is as it was, where it was.
  expect(await facetNotes(s)).toBe(3);
  await sealedObject(s);
}, 60_000);
