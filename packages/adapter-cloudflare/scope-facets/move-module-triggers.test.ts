/**
 * A module's own triggers across a move and a rollback (scope-facets.md §6, #2836): a load keeps a trigger only when
 * it is a guard, so a copy of a store with any other would serve without it. The move and the rollback refuse such a
 * source before they copy, naming the trigger and its table, and the scope serves on from where it was.
 */
import { runInDurableObject } from 'cloudflare:test';
import type { ScopeId } from '@substrat-run/contracts';
import { expect, it } from 'vitest';
import { unwrapReply } from '../src/do-reply.js';
import { copyAndSeal, droppedObjectsRefusal, FacetMoveError, UNKNOWN_DROPPED_OBJECT } from '../src/scope-facet-move.js';
import { bound } from './move-sides.js';
import { count, e, existingScope, invoke, movedScope, routed, side } from './move-fixture.js';

const GUARD = "CREATE TRIGGER fx_items_guard BEFORE DELETE ON fx_items BEGIN SELECT RAISE(ABORT, 'append only'); END";
const WRITER = 'CREATE TRIGGER fx_items_log AFTER INSERT ON fx_items BEGIN INSERT INTO fx_log (id) VALUES (NEW.id); END';

/** A module table with a guard, and with a trigger that writes when `writer`, in the object form's store. */
const withTriggers = (s: string, writer: boolean) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => {
    state.storage.sql.exec('CREATE TABLE fx_items (id TEXT PRIMARY KEY)');
    state.storage.sql.exec('CREATE TABLE fx_log (id TEXT)');
    state.storage.sql.exec(GUARD);
    if (writer) state.storage.sql.exec(WRITER);
    state.storage.sql.exec("INSERT INTO fx_items (id) VALUES ('a')");
  });

/** The module triggers a store holds, read through its own export (a facet's store is not this object's). */
const triggersOf = async (ns: DurableObjectNamespace, s: ScopeId) => {
  const page = unwrapReply(await side(ns, s).exportDumpPage(null, {}));
  return (page.tables.find((x) => x.name === 'fx_items')?.objects ?? []).filter((o) => o.type === 'trigger').map((o) => o.name);
};

const REFUSED = /would leave out the trigger fx_items_log on table fx_items: .*Make the trigger a guard/;

it('refuses to move a scope whose module has a trigger that writes, before the first page, and the source serves on whole', async () => {
  const { t, s } = await existingScope();
  await withTriggers(s, true);
  const to = bound(side(e.SCOPE, s));
  let pages = 0;
  const stage = to.stageDumpPage.bind(to);
  to.stageDumpPage = (...args) => (pages++, stage(...args));
  const refused = await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to, toClass: 'supervised' }).catch((err: unknown) => err);
  expect(refused).toBeInstanceOf(FacetMoveError);
  expect((refused as Error).message).toMatch(REFUSED);
  expect((refused as Error).message).toContain('Nothing was copied, and the scope still serves from its own object');
  expect(pages).toBe(0);
  // Through the platform's call too, and the source still serves, writes included, with both triggers.
  await expect(routed.moveScopeIntoFacetLocal(s)).rejects.toThrow(REFUSED);
  expect(await routed.scopeClassLocal(s)).toBe('object');
  await invoke(routed, t, s, 'facets/touch', { noteId: 'after' });
  expect(await count(routed, t, s)).toBe(3);
  expect(await triggersOf(e.OBJECT_SCOPE, s)).toEqual(['fx_items_guard', 'fx_items_log']);
});

it('refuses at the load\'s first step, before the drops, a trigger the source did not name when the move began', async () => {
  const { t, s } = await existingScope();
  await withTriggers(s, true);
  // As a trigger added after the move's first read: that read names none, and the load's own answer names it.
  const from = bound(side(e.OBJECT_SCOPE, s));
  const check = from.moveCheck.bind(from);
  let reads = 0;
  from.moveCheck = async (opts) => {
    const reply = await check(opts);
    if (reads++ === 0 && 'value' in reply && reply.value) delete reply.value.dropsObjects;
    return reply;
  };
  const refused = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.SCOPE, s), toClass: 'supervised' }).catch((err: unknown) => err);
  // The destination's schema guard names it as its load opens: a dumped trigger a load cannot put back.
  expect((refused as Error).message).toMatch(/load refused: it names trigger fx_items_log, which a load cannot put back; nothing was loaded/);
  expect(unwrapReply(await side(e.OBJECT_SCOPE, s).moveCheck()).carriedAwayTo).toBeNull();
  expect(await routed.scopeClassLocal(s)).toBe('object');
  expect(await count(routed, t, s)).toBe(2);
});

it('refuses before the first page a source whose dump the load would refuse whole', async () => {
  const { t, s } = await existingScope();
  // No schema SQLite builds fails the plan (it is there for a crafted dump), so the source's check says one does.
  const from = bound(side(e.OBJECT_SCOPE, s));
  const check = from.moveCheck.bind(from);
  from.moveCheck = async (opts) => {
    const reply = await check(opts);
    if (opts?.objects && 'value' in reply && reply.value) reply.value.objectsRefused = 'refusing this dump: the trigger "x" on table "fx_items" carries more than one statement.';
    return reply;
  };
  const to = bound(side(e.SCOPE, s));
  let pages = 0;
  const stage = to.stageDumpPage.bind(to);
  to.stageDumpPage = (...args) => (pages++, stage(...args));
  const refused = await copyAndSeal({ scopeId: s, tenantId: t, from, to, toClass: 'supervised' }).catch((err: unknown) => err);
  expect(refused).toBeInstanceOf(FacetMoveError);
  expect((refused as Error).message).toMatch(/^the move would copy a dump its load refuses \(refusing this dump: .*\) Nothing was copied, and the scope still serves from its own object, whole$/);
  expect(pages).toBe(0);
  expect(await routed.scopeClassLocal(s)).toBe('object');
  expect(await count(routed, t, s)).toBe(2);
});

it('moves a scope whose module has a guard alone, and rolls it back, the guard on each side', async () => {
  const { t, s } = await existingScope();
  await withTriggers(s, false);
  expect(unwrapReply(await side(e.OBJECT_SCOPE, s).moveCheck({ objects: true })).dropsObjects).toEqual([]);
  await routed.moveScopeIntoFacetLocal(s);
  expect(await routed.scopeClassLocal(s)).toBe('supervised');
  expect(await triggersOf(e.SCOPE, s)).toEqual(['fx_items_guard']);
  expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
  expect(await triggersOf(e.OBJECT_SCOPE, s)).toEqual(['fx_items_guard']);
  expect(await count(routed, t, s)).toBe(2);
});

it('refuses to roll back a facet whose module has a trigger that writes, before the first page, and the facet serves on', async () => {
  const { t, s } = await movedScope();
  // A facet whose store holds a writer says so in its check, as the object form does above.
  const from = bound(side(e.SCOPE, s));
  const check = from.moveCheck.bind(from);
  from.moveCheck = async (opts) => {
    const reply = await check(opts);
    if ('value' in reply && reply.value) reply.value.dropsObjects = [{ type: 'trigger', name: 'fx_items_log', table: 'fx_items' }];
    return reply;
  };
  const refused = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.OBJECT_SCOPE, s), toClass: 'object' }).catch((err: unknown) => err);
  expect(refused).toBeInstanceOf(FacetMoveError);
  expect((refused as Error).message).toMatch(/^the rollback would leave out the trigger fx_items_log on table fx_items: /);
  expect((refused as Error).message).toContain('Nothing was copied, and the scope still serves from its facet');
  expect(await routed.scopeClassLocal(s)).toBe('supervised');
  await invoke(routed, t, s, 'facets/touch', { noteId: 'after' });
  expect(await count(routed, t, s)).toBe(3);
});

it('gives each kind left out its own reason and fix, and a kind no side named both', () => {
  const index = droppedObjectsRefusal([{ type: 'index', name: 'fx items by id', table: 'fx_items' }], 'supervised');
  expect(index).toMatch(/^the move would leave out the index fx items by id on table fx_items: a copy keeps a module's index only under a plain name/);
  expect(index).toContain('Give the index a plain name');
  expect(index).not.toContain('trigger');
  const unknown = droppedObjectsRefusal([{ type: UNKNOWN_DROPPED_OBJECT, name: 'fx_x', table: '' }], 'object');
  expect(unknown).toMatch(/^the rollback would leave out the index or trigger fx_x: /);
  expect(unknown).toContain('only when it is a guard');
  expect(unknown).toContain('only under a plain name');
});
