/**
 * A moved scope keeps its schema (scope-facets.md §6): a move into a facet and its rollback copy the store and carry the
 * migration journal, so a migration that made an index or a trigger never runs again on the other side. Each table,
 * index and trigger the object form held is in the facet after the move, and in the object form again after the
 * rollback. The fixture module's `0002-objects` makes one of each with its table, in one step.
 *
 * Views go with the dump too, filed under its first module table, and are made again after everything else: on a move
 * an operator asks for, on one the scope's own wake makes, and on a carry into an empty store.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import type { ScopeId, TenantId } from '@substrat-run/contracts';
import { expect, it } from 'vitest';
import { scopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { FixtureEnv } from './fixture/worker.js';
import { eventually, existingScope, invoke, routed } from './move-fixture.js';

const e = env as unknown as FixtureEnv;
const schemaOf = (t: TenantId, s: ScopeId) => invoke(routed, t, s, 'facets/schema', {}) as Promise<string[]>;

it('keeps every table, index and trigger across a move into a facet and its rollback', async () => {
  const { t, s } = await existingScope();
  const before = await schemaOf(t, s);
  expect(before.filter((r) => / fixture_items/.test(r.split(' on ')[0]!)).map((r) => r.split(' ').slice(0, 2).join(' '))).toEqual([
    'index fixture_items_big',
    'index fixture_items_code',
    'index fixture_items_kind',
    'table fixture_items',
    'trigger fixture_items_no_delete',
  ]);
  expect(await routed.moveScopeIntoFacetLocal(s)).toMatchObject({ class: 'supervised' });
  expect(await schemaOf(t, s), 'in the facet').toEqual(before);
  await routed.rollbackScopeFromFacetLocal(s, { tenantId: t });
  expect(await routed.scopeClassLocal(s)).toBe('object');
  expect(await schemaOf(t, s), 'back in its own object').toEqual(before);
}, 60_000);

/** A scope in its own object holding a view over one table, one over two, and one over both views. */
async function scopeWithViews() {
  const { t, s } = await existingScope();
  await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => {
    state.storage.sql.exec('CREATE TABLE fixture_kinds (kind TEXT PRIMARY KEY, label TEXT NOT NULL)');
    state.storage.sql.exec('CREATE VIEW fixture_big_items AS SELECT id, kind FROM fixture_items WHERE size > 10');
    state.storage.sql.exec('CREATE VIEW fixture_labelled AS SELECT i.id, k.label FROM fixture_items i JOIN fixture_kinds k ON k.kind = i.kind');
    state.storage.sql.exec('CREATE VIEW fixture_big_labelled AS SELECT b.id, l.label FROM fixture_big_items b JOIN fixture_labelled l ON l.id = b.id');
  });
  return { t, s };
}
const viewsOf = async (t: TenantId, s: ScopeId) => (await schemaOf(t, s)).filter((r) => r.startsWith('view '));

it('keeps views over one table, over two and over another view across a move into a facet and its rollback', async () => {
  const { t, s } = await scopeWithViews();
  const before = await schemaOf(t, s);
  expect(before.filter((r) => r.startsWith('view '))).toHaveLength(3);
  expect(await routed.moveScopeIntoFacetLocal(s)).toMatchObject({ class: 'supervised' });
  expect(await schemaOf(t, s), 'in the facet').toEqual(before);
  await routed.rollbackScopeFromFacetLocal(s, { tenantId: t });
  expect(await schemaOf(t, s), 'back in its own object').toEqual(before);
}, 60_000);

it("keeps views across a move the scope's own wake makes", async () => {
  const { t, s } = await scopeWithViews();
  const before = await schemaOf(t, s);
  expect(await routed.requestFacetMoveLocal(s)).toMatchObject({ registered: { attempts: 0 } });
  await runDurableObjectAlarm(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)));
  await eventually(async () => expect(await routed.scopeClassLocal(s)).toBe('supervised'));
  expect(await schemaOf(t, s)).toEqual(before);
}, 60_000);

it('keeps views on a carry into an empty store', async () => {
  const { t, s } = await scopeWithViews();
  const d = scopeId.parse(ulid());
  await routed.restoreScopeLocal(d, await routed.exportScopeLocal(s), { tenantId: t, sourceScopeId: s });
  expect(await viewsOf(t, d)).toEqual(await viewsOf(t, s));
  expect(await viewsOf(t, d)).toHaveLength(3);
}, 60_000);
