/**
 * A moved scope keeps its schema (scope-facets.md §6): a move into a facet and its rollback copy the store and carry the
 * migration journal, so a migration that made an index or a trigger never runs again on the other side. Each table,
 * index and trigger the object form held is in the facet after the move, and in the object form again after the
 * rollback. The fixture module's `0002-objects` makes one of each with its table, in one step.
 *
 * A dump carries no view, and the facet starts empty, so its load cannot know one is missing: a scope holding a view is
 * refused before anything is copied, and keeps serving where it is.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import type { ScopeId, TenantId } from '@substrat-run/contracts';
import { expect, it } from 'vitest';
import type { FixtureEnv } from './fixture/worker.js';
import { existingScope, invoke, routed } from './move-fixture.js';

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

it('refuses to move a scope holding a view, naming it, and the scope stays where it is', async () => {
  const { t, s } = await existingScope();
  await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => {
    state.storage.sql.exec('CREATE VIEW fixture_big_items AS SELECT id, kind FROM fixture_items WHERE size > 10');
  });
  const before = await schemaOf(t, s);
  await expect(routed.moveScopeIntoFacetLocal(s)).rejects.toThrow(/holds a view a move cannot carry \(fixture_big_items\); nothing was moved/);
  expect(await routed.scopeClassLocal(s)).toBe('object');
  expect(await schemaOf(t, s)).toEqual(before);
}, 60_000);
