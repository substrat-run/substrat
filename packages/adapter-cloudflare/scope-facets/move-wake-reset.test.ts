/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6, "A move started by the scope's own wake"): a
 * wake reset in the middle of its copy never reaches the `finally` that releases its transition claim.
 * What frees the scope for the next wake is that claim's lease, so a wake's lease is the wake's own
 * bound, not the rollback's fifteen minutes: a reset (a deploy resets every object) costs the move about
 * a wake, and a withdrawal is not refused as in flight meanwhile.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import {
  FACET_MOVE_CALL_HOLD_MAX_MS,
  FACET_MOVE_WAKE_BUDGET_MS,
  SCOPE_TRANSITION_KEY,
  SCOPE_TRANSITION_LEASE_MS,
  facetMoveWakeLeaseMs,
  type ScopeTransitionClaim,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

const host = (() => {
  const h = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE_SHORT_LEASE, permissions, supervisedScope: e.SCOPE });
  for (const m of MODULES) h.registerModule(m);
  return h;
})();
const facetOnly = (() => {
  const h = new CloudflareScopeHost({ scope: e.SCOPE, permissions });
  for (const m of MODULES) h.registerModule(m);
  return h;
})();

it("leases a wake's claim for the wake's own bound, never the rollback's", () => {
  expect(facetMoveWakeLeaseMs({})).toBe(FACET_MOVE_WAKE_BUDGET_MS + FACET_MOVE_CALL_HOLD_MAX_MS + 60_000);
  expect(facetMoveWakeLeaseMs({})).toBeLessThan(SCOPE_TRANSITION_LEASE_MS);
});

// Over the 2 s budget: the alarm a reset interrupts comes back on the runtime's own retry, about 2 s later.
it('continues a move whose wake was reset mid-copy once the wake\'s lease lapses', { timeout: 30_000 }, async () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const objectForm = () => e.OBJECT_SCOPE_SHORT_LEASE.get(e.OBJECT_SCOPE_SHORT_LEASE.idFromName(s));
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'a' });
  // Rows for some hundreds of 512-byte pages, planted in one batch: one wake copies them for a while.
  await runInDurableObject(objectForm(), (_i, state) =>
    state.storage.sql.exec(
      `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000)
       INSERT INTO fixture_notes (id, n) SELECT printf('n%05d', x), 1 FROM c`,
    ),
  );
  expect(await host.requestFacetMoveLocal(s)).toMatchObject({ registered: { attempts: 0 } });

  // The first wake is mid-copy once it has recorded two pages; the object form resets there.
  await vi.waitFor(
    async () => expect((await host.facetMoveStateLocal(s)).registration?.copy?.pages ?? 0).toBeGreaterThanOrEqual(2),
    { timeout: 10_000, interval: 5 },
  );
  await runInDurableObject(objectForm(), (_i, state) => state.abort()).catch(() => undefined);
  const left = await runInDurableObject(objectForm(), (_i, state) => state.storage.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY));
  expect(left).toMatchObject({ to: 'supervised' });

  // The claim the reset wake left lapses, and a later wake moves the scope whole.
  await vi.waitFor(async () => expect(await host.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null }), {
    timeout: 20_000,
    interval: 100,
  });
  expect(await (await facetOnly.getScope(owner, t, s)).invoke('facets/count', {})).toBe(3001);
});
