/**
 * A scope loaded into its own object before (a restore, a copy) has its `_substrat_meta` rows at other rowids than a scope
 * never loaded, and the move's load keeps the source's rowids. The store's own revision row sits at a rowid no source row
 * holds, so a source row on any rowid loads, a round that deletes by rowid never removes it, and the revision only rises.
 */
import { expect, it } from 'vitest';
import { runInDurableObject } from 'cloudflare:test';
import { copyAndSeal, FACET_MOVE_CALL_HOLD_MAX_MS, type FacetMoveSide } from '../src/scope-facet-move.js';
import { bound } from './move-sides.js';
import { count, e, existingScope, invoke, routed, side } from './move-fixture.js';

const restored = async (times = 1) => {
  const w = await existingScope();
  for (let i = 0; i < times; i++) {
    const tables = await routed.exportScopeLocal(w.s);
    await routed.restoreScopeLocal(w.s, tables, { tenantId: w.t, sourceScopeId: w.s });
  }
  return w;
};

it('moves a scope that was restored into its own object before, and moves it back', async () => {
  const { t, s } = await restored();
  expect(await routed.moveScopeIntoFacetLocal(s)).toMatchObject({ class: 'supervised' });
  expect(await count(routed, t, s)).toBe(2);
  await routed.rollbackScopeFromFacetLocal(s, { tenantId: t });
  expect(await routed.scopeClassLocal(s)).toBe('object');
  expect(await count(routed, t, s)).toBe(2);
}, 60_000);

it.each([1, 2])('never lets the target revision fall while a load follows a source written before every round, restored %ix', async (times) => {
  const { t, s } = await restored(times);
  const objectForm = () => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
  // A source metadata row written in the first round takes the next rowid above the source's largest, which is the one the
  // target's own revision row holds: a round deletes by rowid before it inserts, so a revision row there would go.
  const from = side(e.OBJECT_SCOPE, s);
  let writes = 0;
  const busy: FacetMoveSide = {
    ...bound(from),
    async exportDumpChanges(...args) {
      await invoke(routed, t, s, 'facets/touch', { noteId: `w${writes++}` });
      if (writes === 1) await runInDurableObject(objectForm(), (_i, state) => void state.storage.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES ('zz-probe', 'x')`));
      return from.exportDumpChanges(...args);
    },
  };
  const to = bound(side(e.SCOPE, s));
  const seen: number[] = [];
  for (const m of ['loadStagedStep', 'applyLoadedChanges'] as const) {
    const call = to[m].bind(to) as (...a: unknown[]) => Promise<unknown>;
    (to as unknown as Record<string, unknown>)[m] = async (...a: unknown[]) => {
      const out = await call(...a);
      const r = (await side(e.SCOPE, s).loadMarker()).revision;
      expect(r).not.toBeNull();
      seen.push(Number(r));
      return out;
    };
  }
  await copyAndSeal({ scopeId: s, tenantId: t, from: busy, to, toClass: 'supervised', holdCallsMs: FACET_MOVE_CALL_HOLD_MAX_MS, attempts: 6 });
  expect(writes).toBeGreaterThan(0);
  expect(seen.length).toBeGreaterThan(2);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  expect(seen[0]).toBeGreaterThan(0);
}, 60_000);
