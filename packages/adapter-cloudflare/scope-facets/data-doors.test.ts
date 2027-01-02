/**
 * Track B (scope-facets.md §6): the doors that move, copy or replace a whole scope's data, for a scope that lives in
 * a facet. Each reads and writes the facet, never the sealed object beside it. Two scripts are two pairs of classes:
 * `routed` is the one the scope starts in, `elsewhere` another that serves both classes, `objectScript` one that runs
 * the object form alone. Every scope here was moved into its facet and written there after, so a read of anything
 * else shows.
 */
import { expect, it } from 'vitest';
import { scopeId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { metaValueIn, ulid, CARRIED_AWAY_KEY, type LoadMarker } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { count, e, existingScope, facetNotes, hostOver, invoke, objectOnly, objectStub, routed, side } from './move-fixture.js';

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
  ).rejects.toThrow(/being moved/);
  expect(await facetNotes(w.s)).toBe(3);
  expect(await away.wipe()).toBe(true);
  expect(await count(elsewhere, w.t, w.s)).toBe(3);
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
