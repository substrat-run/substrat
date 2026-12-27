/**
 * A scope loaded into its own object before (a restore, a copy) has its `_substrat_meta` rows at other rowids than a scope
 * never loaded, and the move's load keeps the source's rowids. The store's own revision row sits at a rowid no source row
 * holds, so a source row on any rowid loads, a round that deletes by rowid never removes it, and the revision only rises.
 */
import { expect, it } from 'vitest';
import { copyAndSeal } from '../src/scope-facet-move.js';
import { bound } from './move-sides.js';
import { count, e, existingScope, invoke, routed, side } from './move-fixture.js';

const restored = async () => {
  const w = await existingScope();
  const tables = await routed.exportScopeLocal(w.s);
  await routed.restoreScopeLocal(w.s, tables, { tenantId: w.t, sourceScopeId: w.s });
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

it('never lets the target revision fall while a load follows a source that is written between its rounds', async () => {
  const { t, s } = await restored();
  const from = bound(side(e.OBJECT_SCOPE, s));
  const marker = from.loadMarker.bind(from);
  let writes = 0;
  from.loadMarker = async () => {
    if (writes < 2) await invoke(routed, t, s, 'facets/touch', { noteId: `w${++writes}` });
    return marker();
  };
  const to = bound(side(e.SCOPE, s));
  const seen: number[] = [];
  const watch = async () => {
    const r = (await side(e.SCOPE, s).loadMarker()).revision;
    if (r !== null) seen.push(Number(r));
  };
  for (const m of ['loadStagedStep', 'applyLoadedChanges'] as const) {
    const call = to[m].bind(to) as (...a: unknown[]) => Promise<unknown>;
    (to as unknown as Record<string, unknown>)[m] = async (...a: unknown[]) => {
      const out = await call(...a);
      await watch();
      return out;
    };
  }
  await copyAndSeal({ scopeId: s, tenantId: t, from, to, toClass: 'supervised', maxBytes: 512, loadPieceRows: 3 });
  expect(writes).toBe(2);
  expect(seen.length).toBeGreaterThan(2);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  expect(seen[0]).toBeGreaterThan(0);
}, 60_000);
