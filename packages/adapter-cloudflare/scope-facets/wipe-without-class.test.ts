/**
 * A carry's wipe of a scope in its facet, where the running version does not bind the supervisor class: it reaches
 * nothing, so it says so and writes no tombstone of its own. Asked again once the class is bound, it wipes the facet.
 */
import { runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import type { ScopeId } from '@substrat-run/contracts';
import { CARRIED_AWAY_KEY, KEPT_DIVERGENT_KEY } from '@substrat-run/kernel';
import { classMoveTarget, FACET_COPY_KEY } from '../src/scope-facet-move.js';
import {
  count, e, existingScope, facetNotes, movedScope, movedWithLapsedClaim, objectNotes, objectOnly, objectStub, pausedAtLoad, rollbackPausedMidLoad, routed, side,
} from './move-fixture.js';

const stub = (s: ScopeId) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
/** Run `act` as under a version that binds no supervisor class. */
const withoutClass = async <T>(s: ScopeId, act: () => Promise<T>): Promise<T> => {
  const setEnv = (to?: unknown) => runInDurableObject(stub(s), (i) => {
    const { env } = i as unknown as { env: Record<string, unknown> };
    const was = env['SCOPE_SUPERVISED'];
    if (to === undefined) delete env['SCOPE_SUPERVISED'];
    else env['SCOPE_SUPERVISED'] = to;
    return was;
  });
  await setEnv();
  try {
    return await act();
  } finally {
    await setEnv(e.SCOPE);
  }
};
const markIn = async (h: typeof routed, s: ScopeId): Promise<string | null> => {
  const { columns, rows } = await h.readTombstoneTable(s, { table: '_substrat_meta', limit: 100, offset: 0 });
  const row = rows.find((r) => r[columns.indexOf('key')] === CARRIED_AWAY_KEY);
  return row ? (JSON.parse(String(row[columns.indexOf('value')])) as { to: string }).to : null;
};
const wipe = (h: typeof routed, s: ScopeId, at: { loadStamp: string | null; revision: string | null }) =>
  h.wipeCarriedLocal(s, at.loadStamp, { to: 'script-b', at: new Date().toISOString() }, { expectRevision: at.revision, protectIfChanged: true });

it('a wipe where the class is not bound reaches no facet and leaves the class mark; with the class bound it wipes', async () => {
  const { s } = await movedScope();
  const carried = await routed.loadMarkerLocal(s);
  const rows = await facetNotes(s);
  expect(rows).toBeGreaterThan(0);

  await withoutClass(s, async () => {
    expect(await wipe(objectOnly, s, carried)).toBe(false);
    // Nor with the marker the emptied object itself answers, which a tombstone load would match.
    expect(await wipe(objectOnly, s, await objectOnly.loadMarkerLocal(s))).toBe(false);
    expect(await markIn(objectOnly, s)).toBe('scope-class:supervised');
  });
  expect(await facetNotes(s)).toBe(rows);

  expect(await wipe(routed, s, carried)).toBe(true);
  expect(await facetNotes(s)).toBe(0);
  expect(await markIn(routed, s)).toBe('script-b');
  // That is the proof of a wipe, and a repeat finds it.
  expect(await wipe(routed, s, carried)).toBe(false);
  expect(await markIn(routed, s)).toBe('script-b');
});

it('a wipe of a scope in its object form is refused while a copy of it is marked in the facet and the class is not bound', async () => {
  const { s } = await existingScope();
  const mark = (on: boolean) => runInDurableObject(stub(s), (_i, state) => { if (on) state.storage.kv.put(FACET_COPY_KEY, s); else state.storage.kv.delete(FACET_COPY_KEY); });
  await mark(true);
  const at = await objectOnly.loadMarkerLocal(s);
  await withoutClass(s, async () => {
    await expect(wipe(objectOnly, s, at)).rejects.toThrow('does not bind the supervisor class');
    expect(await markIn(objectOnly, s)).toBeNull();
    // With no such copy, a version without the class wipes as before.
    await mark(false);
    expect(await wipe(objectOnly, s, at)).toBe(true);
    expect(await markIn(objectOnly, s)).toBe('script-b');
  });
});

it('with the class bound, a wipe takes the unserved copy in the facet too, and waits while a move holds the scope', async () => {
  const { t, s } = await existingScope();
  await pausedAtLoad(t, s);
  await runInDurableObject(stub(s), (_i, state) => state.storage.kv.put(FACET_COPY_KEY, s));
  expect(await facetNotes(s)).toBe(2);
  const at = await routed.loadMarkerLocal(s);

  const move = await objectStub(s).claimScopeTransition('a-move', 'supervised');
  expect(move).toMatchObject({ claimed: true });
  await expect(wipe(routed, s, at)).rejects.toThrow('waits for the transition under way');
  expect([await facetNotes(s), await count(routed, t, s)]).toEqual([2, 2]);
  await objectStub(s).releaseScopeTransition('a-move');

  expect(await wipe(routed, s, at)).toBe(true);
  expect(await facetNotes(s)).toBe(0);
  expect(await markIn(routed, s)).toBe('script-b');
  // And lets go of the scope again.
  expect(await objectStub(s).claimScopeTransition('the-next', 'supervised')).toMatchObject({ claimed: true });
});

/** Staff discard the copy kept in this script, at the revision it has now. */
const discard = async (h: typeof routed, s: ScopeId) => {
  const at = await h.loadMarkerLocal(s);
  return h.discardKeptCopyLocal(s, at.revision, { to: 'script-b', at: new Date().toISOString() }, undefined, at.loadStamp);
};

it('a discard of a kept copy takes the unserved copy in the facet too, and is refused where no class reaches it', async () => {
  const { t, s } = await existingScope();
  await pausedAtLoad(t, s);
  await runInDurableObject(stub(s), (_i, state) => {
    state.storage.kv.put(FACET_COPY_KEY, s);
    state.storage.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, KEPT_DIVERGENT_KEY, JSON.stringify({ carriedTo: 'script-b', keptAt: new Date().toISOString(), revision: null }));
  });
  await withoutClass(s, async () => {
    await expect(discard(objectOnly, s)).rejects.toThrow('does not bind the supervisor class');
  });
  expect([await objectNotes(s), await facetNotes(s)]).toEqual([2, 2]);

  expect(await discard(routed, s)).toEqual({ discarded: true });
  expect([await objectNotes(s), await facetNotes(s)]).toEqual([0, 0]);
});

it.each(['wipe', 'discard'] as const)('a %s of a scope in its facet takes the copy an unfinished rollback left in the object too', async (act) => {
  const { t, s, fence } = await movedWithLapsedClaim();
  await rollbackPausedMidLoad(t, s, fence);
  expect(await objectNotes(s)).toBeGreaterThan(0);
  // Kept for staff by a wipe that asked the facet alone, as an earlier version's did.
  const at = await routed.loadMarkerLocal(s);
  if (act === 'discard') {
    const facet = side(e.SCOPE, s);
    expect(await facet.wipeCarried(s, at.loadStamp, { to: 'script-b', at: new Date().toISOString() }, { expectRevision: 'an-older-one' })).toBe(false);
  }

  if (act === 'wipe') expect(await wipe(routed, s, at)).toBe(true);
  else expect(await discard(routed, s)).toEqual({ discarded: true });
  expect([await objectNotes(s), await facetNotes(s)]).toEqual([0, 0]);
  expect(await markIn(routed, s)).toBe('script-b');
});

it('a wipe is refused while a rollback is sealed toward a copy in the object that is not whole', async () => {
  const { t, s, fence } = await movedWithLapsedClaim();
  await rollbackPausedMidLoad(t, s, fence);
  const facet = side(e.SCOPE, s);
  const at = await facet.loadMarker();
  expect(await facet.wipeCarried(s, at.loadStamp, { to: classMoveTarget('object'), at: new Date().toISOString() }, { expectRevision: at.revision, transitionFence: fence })).toBe(true);
  const left = await objectNotes(s);
  expect(left).toBeGreaterThan(0);

  await expect(wipe(routed, s, await facet.loadMarker())).rejects.toThrow('sealed and not finished');
  expect(await objectNotes(s)).toBe(left);
});

it('a wipe that meets the object of a scope its facet serves by now is refused, and writes nothing over the class mark', async () => {
  const { s } = await movedScope();
  const rows = await facetNotes(s);
  await expect(wipe(objectOnly, s, await objectOnly.loadMarkerLocal(s))).rejects.toThrow('served from its facet');
  expect([await markIn(objectOnly, s), await facetNotes(s)]).toEqual(['scope-class:supervised', rows]);
});
