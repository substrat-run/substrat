/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6): a rollback's seal is the facet's tombstone, in
 * another object than the claim. A holder of the rollback claim whose lease lapsed reaches that tombstone
 * only after a newer holder or a remover has acted on the scope; what the newer one did must stand.
 *
 * Holder A is driven by hand under a claim that lapses at once; whatever acts next (a second rollback, an
 * erasure, a deletion) is run in the gap just before A's tombstone call reaches the facet.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { unwrapReply } from '../src/do-reply.js';
import { CloudflareScopeHost } from '../src/host.js';
import {
  classMoveTarget,
  copyAndSeal,
  FACET_ROLLBACK_REQUEST_KEY,
  FacetMovePaused,
  SCOPE_CLASS_KEY,
  SCOPE_TRANSITION_KEY,
  type FacetMoveCopyProgress,
  type FacetMoveSide,
  type FacetRollbackFence,
  type FacetRollbackRequest,
  type ScopeClassRecord,
} from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { bound } from './move-sides.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const hostOver = (scope: DurableObjectNamespace, supervisedScope?: DurableObjectNamespace) => {
  const h = new CloudflareScopeHost({ scope, permissions, ...(supervisedScope ? { supervisedScope } : {}) });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
const routed = hostOver(e.OBJECT_SCOPE, e.SCOPE);
const objectOnly = hostOver(e.OBJECT_SCOPE);
const facetOnly = hostOver(e.SCOPE);
const stub = (s: ScopeId) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
const objectForm = (s: ScopeId) =>
  stub(s) as unknown as {
    claimScopeTransition(id: string, to: 'object', ttlMs?: number): Promise<{ claimed: true; fence: number } | { refused: string }>;
    setScopeClassHere(to: 'object', fence?: number, sealedLoad?: { loadStamp: string | null; revision: string | null }): Promise<unknown>;
    noteFacetRollback(fence: number, copy: FacetMoveCopyProgress): Promise<unknown>;
    facetRollbackCopy(fence?: number): Promise<FacetMoveCopyProgress | null>;
  };
const side = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as FacetMoveSide;
const facet = (s: ScopeId) => side(e.SCOPE, s) as FacetMoveSide & { fenceRollback(fence: number): Promise<FacetRollbackFence> };
const invoke = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId, op: string, input: unknown) => (await h.getScope(owner, t, s)).invoke(op, input);
const count = (h: CloudflareScopeHost, t: TenantId, s: ScopeId) => invoke(h, t, s, 'facets/count', {}).then((n) => n, (err: unknown) => (err instanceof Error ? err.message : String(err)));
const objectNotes = async (s: ScopeId) => unwrapReply(await side(e.OBJECT_SCOPE, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows ?? 0;

async function claim(s: ScopeId, ttlMs?: number) {
  const c = await objectForm(s).claimScopeTransition(ulid(), 'object', ttlMs);
  if (!('claimed' in c)) throw new Error(`not claimed (${c.refused})`);
  return c.fence;
}
/** A moved scope with 20 notes, one of them written in the facet. */
async function moved() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await runInDurableObject(stub(s), (_i, state) =>
    state.storage.sql.exec(
      `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 19) INSERT INTO fixture_notes (id, n) SELECT printf('n%03d', x), 1 FROM c`,
    ),
  );
  await routed.moveScopeIntoFacetLocal(s);
  await invoke(routed, t, s, 'facets/touch', { noteId: 'in-the-facet' });
  return { t, s };
}
/** Holder B: claims, takes up the recorded copy and runs it until `stop` says so, then pauses. */
async function holderB(t: TenantId, s: ScopeId, stop: (p: FacetMoveCopyProgress) => boolean, from: FacetMoveSide = side(e.SCOPE, s), fenceFacet = true) {
  const fence = await claim(s);
  // As the platform's call now does at its claim: the token shown to the facet before anything else.
  if (fenceFacet) expect(await facet(s).fenceRollback(fence)).toMatchObject({});
  const resume = await objectForm(s).facetRollbackCopy(fence);
  let halt = false;
  const out = await copyAndSeal({
    scopeId: s, tenantId: t, from, to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence, maxBytes: 512, loadPieceRows: 3,
    keepCopying: () => !halt, ...(resume ? { resume } : {}),
    onProgress: async (p) => {
      await objectForm(s).noteFacetRollback(fence, p);
      halt = stop(p);
    },
  }).then(
    (sealed) => ({ sealed }),
    (err: unknown) => (err instanceof FacetMovePaused ? { paused: err.progress } : { failed: err instanceof Error ? err.message : String(err) }),
  );
  return { fence, resume, out };
}
/** What the scope is after the race, once every claim has lapsed and the object form's wake has run. */
async function outcome(t: TenantId, s: ScopeId) {
  await runInDurableObject(stub(s), async (_i, state) => {
    await state.storage.delete(SCOPE_TRANSITION_KEY);
    await state.storage.setAlarm(Date.now() + 3_600_000);
  });
  await runDurableObjectAlarm(stub(s));
  return {
    facetSealedToObject: unwrapReply(await side(e.SCOPE, s).moveCheck()).carriedAwayTo === classMoveTarget('object'),
    class: await routed.scopeClassLocal(s),
    routedCount: await count(routed, t, s),
    objectNotes: await objectNotes(s),
    facetCount: await count(facetOnly, t, s),
  };
}

/**
 * Holder A copies, loads and checks the object form under token N, and records its boundaries up to
 * `recordUntil`; `between` runs in the gap before A's tombstone reaches the facet.
 */
async function raceA(
  t: TenantId,
  s: ScopeId,
  recordUntil: (p: FacetMoveCopyProgress) => boolean,
  between: (aSeals: () => Promise<void>, fence: number) => Promise<unknown>,
  /** A writes its tombstone as a release before the fence did: naming no load. */
  released = false,
) {
  const fence = await claim(s, 1);
  const facet = side(e.SCOPE, s);
  let tombstone: unknown;
  const gap: FacetMoveSide = {
    ...bound(facet),
    async wipeCarried(...args: Parameters<FacetMoveSide['wipeCarried']>) {
      let done = false;
      const aSeals = async () => {
        if (done) return;
        done = true;
        const [id, stamp, { loaded: _named, ...carried }, opts] = args;
        tombstone = await facet.wipeCarried(id, stamp, released ? carried : args[2], opts).then((v) => v, (err: unknown) => `refused: ${err instanceof Error ? err.message : String(err)}`);
      };
      await between(aSeals, fence);
      await aSeals();
      return tombstone === true;
    },
  };
  let recording = true;
  const a = await copyAndSeal({
    scopeId: s, tenantId: t, from: gap, to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence, maxBytes: 512, loadPieceRows: 3, attempts: 1,
    onProgress: async (p) => {
      if (recording && recordUntil(p)) await objectForm(s).noteFacetRollback(fence, p);
      else recording = false;
    },
  }).then(() => 'sealed', (err: unknown) => (err instanceof Error ? err.message : String(err)));
  const route = await objectForm(s).setScopeClassHere('object', fence);
  return { a, tombstone, route };
}

const stageTables = (s: ScopeId) =>
  runInDurableObject(stub(s), (_i, state) => Number(state.storage.sql.exec(`SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name GLOB '_substrat_stage*'`).one().n));

const SUPERSEDED = expect.stringMatching(/^refused: a later move or rollback of this scope was claimed/);
const whole = { facetSealedToObject: true, class: 'object', routedCount: 20, objectNotes: 20, facetCount: expect.stringMatching(/routed before the move/) };

it('fences the facet at the claim of a second rollback call, so a lapsed one cannot seal it under the load', async () => {
  const { t, s } = await moved();
  let b: unknown;
  const race = await raceA(t, s, (p) => !p.loaded, async (aSeals) => {
    // The platform's own call, loading one row a step; the lapsed holder's tombstone arrives once its load opened.
    const call = routed.rollbackScopeFromFacetLocal(s, { maxBytes: 512, loadPieceRows: 1 }).then(
      (r) => r.class,
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    let settled = false;
    void call.then(() => (settled = true));
    await vi.waitFor(async () => {
      const loading = await runInDurableObject(stub(s), (_i, state) => state.storage.kv.get('substrat:staged-load') !== undefined);
      expect(loading || settled).toBe(true);
    }, { timeout: 10_000, interval: 1 });
    await aSeals();
    b = await call;
  });
  expect(race).toEqual({ a: expect.any(String), tombstone: SUPERSEDED, route: { refused: 'superseded' } });
  expect(b).toBe('object');
  expect([await count(routed, t, s), await objectNotes(s)]).toEqual([20, 20]);
});

// The platform's call shows its token to the facet before anything else: a lapsed call's seal is refused
// whatever its record says. The call is held in the object form from its claim on, so nothing of it but
// its fence can reach the facet before the lapsed seal does.
it.each([
  ['behind what it had staged', (p: FacetMoveCopyProgress) => !p.loaded],
  ['complete, its load done', () => true],
] as const)("refuses a lapsed call's seal once the next call has claimed the scope, its record %s", async (_shape, recordUntil) => {
  const { t, s } = await moved();
  let open = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  let b: unknown;
  const race = await raceA(t, s, recordUntil, async (aSeals, lapsed) => {
    const call = routed.rollbackScopeFromFacetLocal(s, { maxBytes: 512, loadPieceRows: 1 }).then(
      (r) => r.class,
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    let holding: Promise<unknown> = Promise.resolve();
    try {
      await vi.waitFor(async () => {
        const claimed = await runInDurableObject(stub(s), async (_i, state) => ((await state.storage.get<{ until: number }>(SCOPE_TRANSITION_KEY))?.until ?? 0) > Date.now() + 1_000);
        expect(claimed).toBe(true);
      }, { timeout: 10_000, interval: 1 });
      let held = false;
      holding = runInDurableObject(stub(s), (_i, state) => state.blockConcurrencyWhile(async () => ((held = true), await gate)));
      await vi.waitFor(() => expect(held).toBe(true));
      // The facet refuses the lapsed token only once the next call's own has reached it.
      await vi.waitFor(async () => expect(await facet(s).fenceRollback(lapsed)).toEqual({ refused: 'superseded' }), { timeout: 5_000 });
      await aSeals();
    } finally {
      open();
      await holding;
    }
    b = await call;
  });
  expect(race).toEqual({ a: expect.any(String), tombstone: SUPERSEDED, route: { refused: 'superseded' } });
  expect(b).toBe('object');
  expect([await count(routed, t, s), await objectNotes(s)]).toEqual([20, 20]);
});

// (i) The lapsed holder's last load step went unrecorded: the next re-runs the copy and is paused early,
// after its last load step, or in the middle of its load when the lapsed holder's tombstone arrives.
it.each([
  ['early', () => true],
  ['after its last load step', (p: FacetMoveCopyProgress) => p.loaded !== undefined],
  ['in the middle of its load', (p: FacetMoveCopyProgress) => (p.loading ?? 0) >= 1 && !p.loaded],
] as const)("refuses a lapsed holder's tombstone while the next is paused %s, and the scope ends whole", async (_when, stop) => {
  const { t, s } = await moved();
  const race = await raceA(t, s, (p) => !p.loaded, () => holderB(t, s, stop));
  expect(race.tombstone).toEqual(SUPERSEDED);
  // The next holder's run is gone too (its claim lapses); the facet still serves the scope, whole, and a rollback lands it.
  await runInDurableObject(stub(s), (_i, state) => state.storage.delete(SCOPE_TRANSITION_KEY));
  expect(await count(routed, t, s)).toBe(20);
  expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
  expect([await count(routed, t, s), await objectNotes(s)]).toEqual([20, 20]);
});

it('(ii) ends routed and whole when the lapsed holder seals first and the next, from a complete record, meets the seal', async () => {
  const { t, s } = await moved();
  const from = side(e.SCOPE, s);
  let b: { out: unknown } | undefined;
  const race = await raceA(t, s, () => true, async (aSeals) => {
    // The next holder's fence lands after the lapsed holder's tombstone: it finds the facet sealed.
    const fence = await claim(s);
    await aSeals();
    expect(await facet(s).fenceRollback(fence)).toEqual({ sealed: true });
    const resume = (await objectForm(s).facetRollbackCopy(fence))!;
    b = { out: await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence, resume }).then((r) => r.alreadySealed) };
  });
  expect(race.tombstone).toBe(true);
  expect(b).toEqual({ out: true });
  expect(await outcome(t, s)).toEqual(whole);
});

it('never routes back to a copy still loading or to another than the seal names, and says why', async () => {
  // What the fence now prevents, forced by a holder that does not show its token to the facet: the lapsed
  // holder seals the facet while the next is in the middle of its load.
  const { t, s } = await moved();
  const race = await raceA(t, s, (p) => !p.loaded, () => holderB(t, s, (p) => (p.loading ?? 0) >= 1 && !p.loaded, side(e.SCOPE, s), false));
  expect(race.tombstone).toBe(true);
  const sealedLoad = unwrapReply(await side(e.SCOPE, s).moveCheck()).carriedAwayLoaded;
  expect(sealedLoad).toEqual({ loadStamp: null, revision: expect.any(String) });
  // The object form's wake does not route there, and neither does the platform's next call.
  const after = await outcome(t, s);
  expect(after).toMatchObject({ facetSealedToObject: true, class: 'supervised' });
  expect(await routed.rollbackScopeFromFacetLocal(s).then(() => null, (err: unknown) => err)).toMatchObject({
    code: 'conflict',
    extensions: { reason: 'facet_route_refused' },
    message: expect.stringMatching(/did not move back \(loading\): the object form is in the middle of loading a copy/),
  });
  // Staff read the same state from the scope's move state.
  expect((await routed.facetMoveStateLocal(s)).routeBack).toEqual({ refused: 'loading', state: expect.stringMatching(/in the middle of loading a copy/) });
  expect(await objectForm(s).setScopeClassHere('object', undefined)).toEqual({ refused: 'loading' });
  expect(await routed.scopeClassLocal(s)).toBe('supervised');
});

it.each(['erased', 'deleted'] as const)('refuses a lapsed holder\'s tombstone after the scope was %s', async (how) => {
  const { t, s } = await moved();
  const race = await raceA(t, s, () => true, async () => {
    if (how === 'erased') await routed.redactSubjectLocal(s, 'person-a');
    else await routed.deleteScopeLocal(s, t);
  });
  expect(race.tombstone).toEqual(how === 'erased' ? SUPERSEDED : expect.stringMatching(/^refused: /));
  if (how === 'erased') expect([await routed.scopeClassLocal(s), await count(routed, t, s), await objectNotes(s)]).toEqual(['supervised', 20, 0]);
  else expect(await objectNotes(s)).toBe(0);
});

it('refuses to route back to a whole load other than the one the seal names', async () => {
  // Forced the same way: the next holder, not showing its token, re-ran the whole load before the seal, so
  // the object form holds its load, not the one the lapsed holder checked and sealed toward.
  const { t, s } = await moved();
  const race = await raceA(t, s, (p) => !p.loaded, () => holderB(t, s, (p) => p.loaded !== undefined, side(e.SCOPE, s), false));
  expect(race.tombstone).toBe(true);
  const sealedLoad = unwrapReply(await side(e.SCOPE, s).moveCheck()).carriedAwayLoaded!;
  const here = await side(e.OBJECT_SCOPE, s).loadMarker();
  expect(here.revision).not.toBe(sealedLoad.revision);
  // Nothing is left loading or staged: only the seal's own record of its load tells the two apart.
  expect(await objectForm(s).setScopeClassHere('object', undefined, sealedLoad)).toEqual({ refused: 'other-load' });
  expect((await outcome(t, s)).class).toBe('supervised');
  // Nor the platform's next call, which finds the facet sealed and has only its route left to move.
  expect(await routed.rollbackScopeFromFacetLocal(s).then(() => null, (err: unknown) => err)).toMatchObject({
    code: 'conflict',
    extensions: { reason: 'facet_route_refused' },
    message: expect.stringMatching(/did not move back \(other-load\)/),
  });
  // Staff read the same state from the scope's move state.
  expect((await routed.facetMoveStateLocal(s)).routeBack).toEqual({ refused: 'other-load', state: expect.stringMatching(/holds another load than the one the facet's seal names/) });
  expect([await routed.scopeClassLocal(s), await objectNotes(s)]).toEqual(['supervised', 20]);
});

it('refuses, on a rollback by wakes, to route back to a whole load other than the one the seal names', async () => {
  // The same state, reached by a rollback registered to run on the scope's own wakes: the wake finds the
  // facet sealed, and has only its route left to move, to the load the seal names and no other.
  const { t, s } = await moved();
  const race = await raceA(t, s, (p) => !p.loaded, () => holderB(t, s, (p) => p.loaded !== undefined, side(e.SCOPE, s), false));
  expect(race.tombstone).toBe(true);
  const sealedLoad = unwrapReply(await side(e.SCOPE, s).moveCheck()).carriedAwayLoaded!;
  expect((await side(e.OBJECT_SCOPE, s).loadMarker()).revision).not.toBe(sealedLoad.revision);
  await runInDurableObject(stub(s), async (_i, state) => {
    const record = (await state.storage.get<ScopeClassRecord>(SCOPE_CLASS_KEY))!;
    state.storage.kv.put(FACET_ROLLBACK_REQUEST_KEY, {
      scopeId: s, requestedAt: new Date().toISOString(), attempts: 0,
      move: { since: record.since, ...(record.under !== undefined ? { under: record.under } : {}) },
    } satisfies FacetRollbackRequest);
    await state.storage.delete(SCOPE_TRANSITION_KEY);
    await state.storage.setAlarm(Date.now() + 3_600_000);
  });
  await runDurableObjectAlarm(stub(s));
  expect(await routed.scopeClassLocal(s)).toBe('supervised');
  const request = await runInDurableObject(stub(s), (_i, state) => state.storage.kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY));
  expect(request?.lastError).toEqual(expect.stringMatching(/did not move back \(other-load\)/));
});

it('never drops a stage beside an object form that holds no whole store, under a seal that names no load', async () => {
  // The seal as an earlier release wrote it, beside a stage; the object form's store stands in for one that is
  // not whole by lacking its provision receipt.
  const { t, s } = await moved();
  const race = await raceA(t, s, (p) => !p.loaded, () => holderB(t, s, () => true, side(e.SCOPE, s), false), true);
  expect(race).toMatchObject({ tombstone: true, route: { refused: 'superseded' } });
  await runInDurableObject(stub(s), (_i, state) => state.storage.sql.exec(`DELETE FROM _substrat_meta WHERE key = 'provisioned_for'`));
  expect(await objectForm(s).setScopeClassHere('object', undefined)).toEqual({ refused: 'no-rows' });
  expect(await outcome(t, s)).toMatchObject({ facetSealedToObject: true, class: 'supervised' });
  expect(await stageTables(s)).toBeGreaterThan(0);
});

it.each(['wake', 'call'] as const)(
  'finishes, by the object form\'s %s, a scope left sealed toward a whole load with a stage beside it under a tombstone that names no load',
  async (by) => {
    // State (2) as a release before the fence could leave it: the next holder, not showing its token, had
    // only begun copying again when the lapsed holder sealed the facet toward the load it had checked.
    const { t, s } = await moved();
    const race = await raceA(t, s, (p) => !p.loaded, () => holderB(t, s, () => true, side(e.SCOPE, s), false), true);
    expect(race).toMatchObject({ tombstone: true, route: { refused: 'superseded' } });
    const sealed = unwrapReply(await side(e.SCOPE, s).moveCheck());
    expect([sealed.carriedAwayTo, sealed.carriedAwayLoaded]).toEqual([classMoveTarget('object'), undefined]);
    expect([await routed.scopeClassLocal(s), await objectNotes(s), (await stageTables(s)) > 0]).toEqual(['supervised', 20, true]);
    if (by === 'call') {
      await runInDurableObject(stub(s), (_i, state) => state.storage.delete(SCOPE_TRANSITION_KEY));
      expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object', alreadySealed: true });
      expect([await count(routed, t, s), await objectNotes(s)]).toEqual([20, 20]);
    } else expect(await outcome(t, s)).toEqual(whole);
    expect(await stageTables(s)).toBe(0);
  },
);
