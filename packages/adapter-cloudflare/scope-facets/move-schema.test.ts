/**
 * A moved scope keeps its schema (scope-facets.md §6): a move into a facet and its rollback copy the store and carry the
 * migration journal, so a migration that made an index, a trigger or a view never runs again on the other side. Each
 * table, index, trigger and view the object form held is in the facet after the move, and in the object form again after
 * the rollback. The fixture module's `0002-objects` makes one of each with its table, in one step.
 */
import type { ScopeId, TenantId } from '@substrat-run/contracts';
import { expect, it } from 'vitest';
import { existingScope, invoke, routed } from './move-fixture.js';

const schemaOf = (t: TenantId, s: ScopeId) => invoke(routed, t, s, 'facets/schema', {}) as Promise<string[]>;

it('keeps every table, index, trigger and view across a move into a facet and its rollback', async () => {
  const { t, s } = await existingScope();
  const before = await schemaOf(t, s);
  expect(before.filter((r) => / fixture_(items|big)/.test(r.split(' on ')[0]!)).map((r) => r.split(' ').slice(0, 2).join(' '))).toEqual([
    'index fixture_items_big',
    'index fixture_items_code',
    'index fixture_items_kind',
    'table fixture_items',
    'trigger fixture_items_no_delete',
    'view fixture_big_items',
  ]);
  expect(await routed.moveScopeIntoFacetLocal(s)).toMatchObject({ class: 'supervised' });
  expect.soft(await schemaOf(t, s), 'in the facet').toEqual(before);
  await routed.rollbackScopeFromFacetLocal(s, { tenantId: t });
  expect(await routed.scopeClassLocal(s)).toBe('object');
  expect(await schemaOf(t, s), 'back in its own object').toEqual(before);
}, 60_000);
