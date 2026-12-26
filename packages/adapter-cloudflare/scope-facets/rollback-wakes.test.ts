/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6): a rollback registered to run on the moved
 * scope's own wakes (`FACET_ROLLBACK_REQUEST_KEY`), kept in the object form's storage. Registered only on
 * a scope a facet serves, answered as it stands when asked twice, and cleared when the route moves back.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { FACET_ROLLBACK_REQUEST_KEY } from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const routed = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions, supervisedScope: e.SCOPE });
for (const m of MODULES) routed.registerModule(m);
const stub = (s: ScopeId) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
const request = (s: ScopeId) => runInDurableObject(stub(s), (_i, state) => state.storage.kv.get(FACET_ROLLBACK_REQUEST_KEY) ?? null);

it('registers a rollback on a moved scope only, keeps one asked twice, and clears it when the route moves back', async () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'a' });

  expect(await routed.requestFacetRollbackLocal(s)).toEqual({ refused: 'not-moved' });
  expect(await request(s)).toBeNull();

  await routed.moveScopeIntoFacetLocal(s);
  const first = await routed.requestFacetRollbackLocal(s);
  expect(first).toEqual({ registered: { requestedAt: expect.stringMatching(/^\d{4}-/), attempts: 0 } });
  expect(await routed.requestFacetRollbackLocal(s)).toEqual(first);
  expect(await request(s)).toEqual((first as { registered: unknown }).registered);

  expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
  expect(await request(s)).toBeNull();
});
