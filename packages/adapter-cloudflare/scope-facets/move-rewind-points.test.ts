/**
 * A moved scope starts with no rewind points of its own (`src/rewind-moved.ts`): after a move into the facet, and after the
 * move back, the object that holds the scope refuses a rewind to a bookmark from before it, recorded or raw, `force` or not,
 * and lists none of them. An ordinary restore into the same object writes nothing and changes none of that.
 */
import { runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import type { ScopeId } from '@substrat-run/contracts';
import { copyAndSeal } from '../src/scope-facet-move.js';
import { e, existingScope, facetOnly, routed, side } from './move-fixture.js';

const RECORDED = 'recorded-before-the-move';
const RAW = 'raw-bookmark-nobody-can-place';
const NOT_HERE = /does not implement point-in-time recovery/;
const MOVED = /this scope was moved at .*rewind points from before it belong to the old storage/;

/** A bookmark the scope recorded before a migration, a day ago: a point the object offered while it held the scope. */
const record = (s: ScopeId) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => {
    state.storage.sql.exec(`INSERT INTO _substrat_migration_bookmarks (bookmark, taken_at, pending) VALUES (?, ?, '[]')`, RECORDED, new Date(Date.now() - 3_600_000).toISOString());
  });
const heldSince = (s: ScopeId) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => state.storage.kv.get<string>('held-since') ?? null);

it('refuses the points of the old storage after a move and after the move back', async () => {
  const { t, s } = await existingScope();
  await record(s);
  const rewind = (h: typeof routed, bookmark: string, force: boolean) => h.rewindScopeLocal(s, bookmark, { force, tenantId: t });

  // Before any move the object answers as it always did: it reaches the platform call (absent on this host).
  expect((await routed.migrationBookmarksLocal(s)).map((b) => b.bookmark)).toEqual([RECORDED]);
  await expect(rewind(routed, RECORDED, false)).rejects.toThrow(NOT_HERE);
  await expect(rewind(routed, RAW, true)).rejects.toThrow(NOT_HERE);

  // The move: the facet holds the scope from now, and the carried row is no point of its own.
  await routed.moveScopeIntoFacetLocal(s);
  expect(await routed.scopeClassLocal(s)).toBe('supervised');
  expect(await routed.migrationBookmarksLocal(s)).toEqual([]);
  await expect(rewind(routed, RECORDED, false)).rejects.toThrow(MOVED);
  await expect(rewind(routed, RECORDED, true)).rejects.toThrow(MOVED);
  await expect(rewind(routed, RAW, true)).rejects.toThrow(MOVED);
  await expect(rewind(facetOnly, RAW, true)).rejects.toThrow(MOVED);

  // The move back: the old object holds the scope again from now, and its history holds the wiped state.
  await routed.rollbackScopeFromFacetLocal(s, { tenantId: t });
  expect(await routed.scopeClassLocal(s)).toBe('object');
  expect(await heldSince(s)).not.toBeNull();
  await expect(rewind(routed, RECORDED, true)).rejects.toThrow(MOVED);
  await expect(rewind(routed, RAW, true)).rejects.toThrow(MOVED);
  expect(await routed.migrationBookmarksLocal(s)).toEqual([]);
}, 60_000);

it('writes nothing for an ordinary restore into the same object, whose own history stays its own', async () => {
  const { t, s } = await existingScope();
  await record(s);
  const rewind = (bookmark: string, force: boolean) => routed.rewindScopeLocal(s, bookmark, { force, tenantId: t });
  const tables = await routed.exportScopeLocal(s);
  await routed.restoreScopeLocal(s, tables, { tenantId: t, sourceScopeId: s });
  expect(await heldSince(s)).toBeNull();
  expect((await routed.migrationBookmarksLocal(s)).map((b) => b.bookmark)).toEqual([RECORDED]);
  await expect(rewind(RECORDED, false)).rejects.toThrow(NOT_HERE);
  await expect(rewind(RAW, true)).rejects.toThrow(NOT_HERE);
}, 60_000);

it('writes held-since in the last step of a load that runs in steps, so a move too large for one step refuses the old points too', async () => {
  const { t, s } = await existingScope();
  await record(s);
  // Small pieces and a small page: the stage is read in several steps, and only the last one closes the load.
  await copyAndSeal({
    scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised', maxBytes: 512, loadPieceRows: 3,
  });
  expect(await heldSince(s)).toBeNull();
  await (e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as { setScopeClassHere(to: 'supervised'): Promise<unknown> })
    .setScopeClassHere('supervised');
  await expect(routed.rewindScopeLocal(s, RECORDED, { force: true, tenantId: t })).rejects.toThrow(MOVED);
  await expect(routed.rewindScopeLocal(s, RAW, { force: true, tenantId: t })).rejects.toThrow(MOVED);
}, 60_000);
