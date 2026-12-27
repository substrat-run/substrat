/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6, "A move started by the scope's own wake"): a
 * wake reset in the middle of its copy never reaches the `finally` that releases its transition claim.
 * What frees the scope for the next wake is that claim's lease, so a wake's lease is the wake's own
 * bound, not the rollback's fifteen minutes: a reset (a deploy resets every object) costs the move about
 * a wake, and a withdrawal is not refused as in flight meanwhile.
 *
 * A wake that outlives its lease is answered the same way: a withdrawal it meets takes the lapsed claim,
 * and the wake writes neither its registration back nor a retry, and seals nothing.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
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
import { ScopeDO, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

async function plantNotes(t: ReturnType<typeof tenantId.parse>, s: ReturnType<typeof scopeId.parse>, rows: number) {
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'a' });
  await runInDurableObject(objectForm(s), (_i, state) =>
    state.storage.sql.exec(
      `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ${rows})
       INSERT INTO fixture_notes (id, n) SELECT printf('n%05d', x), 1 FROM c`,
    ),
  );
}
const objectForm = (s: string) => e.OBJECT_SCOPE_SHORT_LEASE.get(e.OBJECT_SCOPE_SHORT_LEASE.idFromName(s));
const claimOf = (s: string) =>
  runInDurableObject(objectForm(s), (_i, state) => state.storage.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY));

// The target's load step, which the loading form holds on a gate the test opens (`gatedLoad`).
type Method = (this: unknown, ...args: unknown[]) => Promise<unknown>;
const supervisor = (ScopeDO as unknown as { prototype: Record<string, Method> }).prototype;
const loadStagedStep = supervisor.loadStagedStep!;
afterEach(() => {
  supervisor.loadStagedStep = loadStagedStep;
});
/** Hold the target's second load step until `open`: the first is counted (`loading`), and the wake waits in the next. */
function gatedLoad(): { open: () => void; held: () => boolean } {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let steps = 0;
  supervisor.loadStagedStep = async function (this: unknown, ...args: unknown[]) {
    if (++steps === 2) await gate;
    return loadStagedStep.apply(this, args);
  };
  return { open, held: () => steps >= 2 };
}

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
  // Rows for some hundreds of 512-byte pages, planted in one batch: one wake copies them for a while.
  await plantNotes(t, s, 3000);
  expect(await host.requestFacetMoveLocal(s)).toMatchObject({ registered: { attempts: 0 } });

  // The first wake is mid-copy once it has recorded two pages; the object form resets there.
  await vi.waitFor(
    async () => expect((await host.facetMoveStateLocal(s)).registration?.copy?.pages ?? 0).toBeGreaterThanOrEqual(2),
    { timeout: 10_000, interval: 5 },
  );
  await runInDurableObject(objectForm(s), (_i, state) => state.abort()).catch(() => undefined);
  expect(await claimOf(s)).toMatchObject({ to: 'supervised' });

  // The claim the reset wake left lapses, and a later wake moves the scope whole.
  await vi.waitFor(async () => expect(await host.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null }), {
    timeout: 20_000,
    interval: 100,
  });
  expect(await (await facetOnly.getScope(owner, t, s)).invoke('facets/count', {})).toBe(3001);
});

// A wake past its 300 ms lease, met by a withdrawal while it copies pages (which ends its capture) and
// while it loads them into the facet. 20,000 rows copy for long enough to be met mid-copy; the load is
// shorter than any poll can be sure to meet, so the loading form holds its second step on a gate
// (`gatedLoad`) and opens it once the withdrawal has decided. The gate decides that form's timing, so it
// plants 1,000 rows: any scope with rows reaches a second load step, and a loaded runner copying 20,000
// rows could outlast the poll before the load began.
// About 3 s each: the rows, and 1 s after the wake ends for a write it should not make to show; the
// timeout is ten times that.
it.each([
  ['copying', (copy: { pages: number; loading?: number }) => copy.pages >= 2 && !copy.loading, false],
  ['loading', (copy: { pages: number; loading?: number }) => (copy.loading ?? 0) >= 1, true],
] as const)("keeps a withdrawal that a wake past its lease meets while %s", { timeout: 30_000 }, async (_form, reached, gated) => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const rows = gated ? 1_000 : 20_000;
  await plantNotes(t, s, rows);
  const load = gated ? gatedLoad() : undefined;
  expect(await host.requestFacetMoveLocal(s)).toMatchObject({ registered: { attempts: 0 } });

  try {
    await vi.waitFor(
      async () => {
        const copy = (await host.facetMoveStateLocal(s)).registration?.copy;
        expect(copy && reached(copy)).toBe(true);
        // The loading form: the wake is in the held step, so it is still loading when the withdrawal lands.
        if (load) expect(load.held()).toBe(true);
        expect((await claimOf(s))?.until ?? Infinity).toBeLessThan(Date.now());
      },
      { timeout: 20_000, interval: 5 },
    );
    expect(await host.withdrawFacetMoveLocal(s)).toEqual({ withdrawn: true, class: 'object' });
  } finally {
    load?.open();
  }

  // The wake ends at its next boundary (unfixed, it releases its claim as it ends); whatever it does
  // after, the withdrawal stands: nothing registered, nothing armed to retry, and the source serves.
  await vi.waitFor(async () => expect(await claimOf(s)).toBeUndefined(), { timeout: 20_000, interval: 20 });
  await new Promise((r) => setTimeout(r, 1000)); // what a stopped wake would still write lands well inside this
  expect(await host.facetMoveStateLocal(s)).toEqual({ class: 'object', registration: null });
  expect(await (await host.getScope(owner, t, s)).invoke('facets/count', {})).toBe(rows + 1);
});
