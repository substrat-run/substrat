/**
 * Track B (`src/scope-facet-move.ts`, scope-facets.md §6): a rollback registered to run on the moved
 * scope's own wakes (`FACET_ROLLBACK_REQUEST_KEY`), kept in the object form's storage, for a scope whose
 * rollback does not fit one platform call.
 *
 * The rollback's seal is the facet's tombstone, in another object than the claim. So every new holder of
 * the claim (a wake, the platform's call, a withdrawal, an erasure) first asks the facet (`fenceRollback`):
 * sealed toward the object form already, or fenced on its token, so a holder whose lease lapsed can seal
 * nothing after it. A wake's claim is marked, and a withdrawal and an erasure take it at once.
 *
 * Where a step is driven by hand, the request is planted with no alarm armed, so no wake runs between.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { errorCodeOf, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { unwrapReply } from '../src/do-reply.js';
import { CloudflareScopeHost } from '../src/host.js';
import {
  classMoveTarget,
  copyAndSeal,
  FACET_ROLLBACK_KEY,
  FACET_ROLLBACK_REQUEST_KEY,
  FacetMovePaused,
  SCOPE_CLASS_KEY,
  SUPERSEDED_TRANSITION_REFUSAL,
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
const eventually = (seen: () => unknown) => vi.waitFor(seen, { timeout: 10_000 });

type ObjectForm = {
  claimScopeTransition(id: string, to: 'object' | 'supervised', ttlMs?: number, opts?: { wake?: boolean; preempt?: boolean }): Promise<{ claimed: true; fence: number } | { refused: string }>;
  setScopeClassHere(to: 'object' | 'supervised', fence?: number): Promise<unknown>;
  noteFacetRollback(fence: number, copy: FacetMoveCopyProgress): Promise<unknown>;
};
const stubOf = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s));
const objectForm = (s: ScopeId) => stubOf(e.OBJECT_SCOPE, s) as unknown as ObjectForm;
const side = (ns: DurableObjectNamespace, s: ScopeId) => stubOf(ns, s) as unknown as FacetMoveSide;
const facet = (s: ScopeId) => stubOf(e.SCOPE, s) as unknown as FacetMoveSide & { fenceRollback(fence: number): Promise<FacetRollbackFence> };
const invoke = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId, op: string, input: unknown) => (await h.getScope(owner, t, s)).invoke(op, input);
const count = (h: CloudflareScopeHost, t: TenantId, s: ScopeId) => invoke(h, t, s, 'facets/count', {});
const notesIn = async (ns: DurableObjectNamespace, s: ScopeId) =>
  unwrapReply(await side(ns, s).moveCheck()).tables.find((x) => x.name === 'fixture_notes')?.rows ?? 0;
const kvOf = <T,>(ns: DurableObjectNamespace, s: ScopeId, key: string) =>
  runInDurableObject(stubOf(ns, s), (_i, state) => state.storage.kv.get<T>(key) ?? null);

/** A moved scope with 40 notes and one write in the facet, so a 512-byte copy takes several pages. */
async function movedScope(h: CloudflareScopeHost, ns: DurableObjectNamespace) {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await h.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await invoke(h, t, s, 'facets/touch', { noteId: 'a' });
  await runInDurableObject(stubOf(ns, s), (_i, state) =>
    state.storage.sql.exec(
      `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 40) INSERT INTO fixture_notes (id, n) SELECT printf('n%03d', x), 1 FROM c`,
    ),
  );
  await h.moveScopeIntoFacetLocal(s, { maxBytes: 512 });
  await invoke(h, t, s, 'facets/touch', { noteId: 'in-the-facet' });
  return { t, s };
}

/** A rollback request as the request writes it, planted with no alarm armed. */
async function plantRequest(ns: DurableObjectNamespace, s: ScopeId, move?: FacetRollbackRequest['move']) {
  await runInDurableObject(stubOf(ns, s), async (_i, state) => {
    const record = (await state.storage.get<ScopeClassRecord>(SCOPE_CLASS_KEY))!;
    const request: FacetRollbackRequest = {
      scopeId: s, requestedAt: new Date().toISOString(), attempts: 0,
      move: move ?? { since: record.since, ...(record.under !== undefined ? { under: record.under } : {}) },
    };
    state.storage.kv.put(FACET_ROLLBACK_REQUEST_KEY, request);
    await state.storage.deleteAlarm();
  });
}

/** One wake of a rollback by wakes, paused at its first boundary under a wake's claim, recorded as the wake records it. */
async function pausedWake(t: TenantId, s: ScopeId, ttlMs = 60_000) {
  const claimed = await objectForm(s).claimScopeTransition(ulid(), 'object', ttlMs, { wake: true });
  if (!('claimed' in claimed)) throw new Error(`not claimed (${claimed.refused})`);
  const { fence } = claimed;
  expect(await facet(s).fenceRollback(fence)).toEqual({ fenced: true });
  const progress = await copyAndSeal({
    scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence, maxBytes: 512,
    keepCopying: () => false, onProgress: async (p) => void (await objectForm(s).noteFacetRollback(fence, p)),
  }).then(
    () => expect.unreachable('sealed in one wake'),
    (err: unknown) => {
      if (err instanceof FacetMovePaused) return err.progress;
      throw err;
    },
  );
  return { fence, progress };
}

/**
 * A holder that copies, loads and checks the object form in `ns` under a claim it takes now (`opts`), and
 * runs `between` in the gap before its seal reaches the facet: what that seal then answered.
 */
async function sealAfter(t: TenantId, s: ScopeId, ns: DurableObjectNamespace, opts: { ttlMs: number; wake?: boolean }, between: () => Promise<unknown>) {
  const form = stubOf(ns, s) as unknown as ObjectForm;
  const claimed = await form.claimScopeTransition(ulid(), 'object', opts.ttlMs, opts.wake ? { wake: true } : {});
  if (!('claimed' in claimed)) throw new Error(`not claimed (${claimed.refused})`);
  expect(await facet(s).fenceRollback(claimed.fence)).toEqual({ fenced: true });
  const from = side(e.SCOPE, s);
  let seal: unknown = 'never reached';
  const gap: FacetMoveSide = {
    ...bound(from),
    async wipeCarried(...args: Parameters<FacetMoveSide['wipeCarried']>) {
      await between();
      seal = await from.wipeCarried(...args).then((v) => v, (err: unknown) => `refused: ${err instanceof Error ? err.message : String(err)}`);
      return seal === true;
    },
  };
  await copyAndSeal({ scopeId: s, tenantId: t, from: gap, to: side(ns, s), toClass: 'object', fence: claimed.fence, maxBytes: 512 }).catch(() => undefined);
  return seal;
}
const SUPERSEDED_SEAL = expect.stringContaining(SUPERSEDED_TRANSITION_REFUSAL);

it('rolls a moved scope back over many wakes, each pausing at its budget, and drops the request with the route', { timeout: 20_000 }, async () => {
  const paged = hostOver(e.OBJECT_SCOPE_PAGED, e.SCOPE);
  const { t, s } = await movedScope(paged, e.OBJECT_SCOPE_PAGED);
  expect(await paged.requestFacetRollbackLocal(s)).toMatchObject({ registered: { scopeId: s, attempts: 0, move: { since: expect.any(String) } } });
  // Asked twice: the request as it stands.
  const asked = await paged.requestFacetRollbackLocal(s);
  expect(await paged.requestFacetRollbackLocal(s)).toEqual(asked);
  // The wakes run by themselves; between two of them the copy is recorded, the facet still serving.
  // No wake fails on the way: a try that failed would show in the request until the route moves.
  let pausedSeen = false;
  let failed: string | undefined;
  await eventually(async () => {
    if ((await kvOf(e.OBJECT_SCOPE_PAGED, s, FACET_ROLLBACK_KEY)) && (await paged.scopeClassLocal(s)) === 'supervised') pausedSeen = true;
    failed ??= (await kvOf<FacetRollbackRequest>(e.OBJECT_SCOPE_PAGED, s, FACET_ROLLBACK_REQUEST_KEY))?.lastError;
    expect(await paged.scopeClassLocal(s)).toBe('object');
  });
  expect([pausedSeen, failed]).toEqual([true, undefined]);
  expect(await count(paged, t, s)).toBe(42);
  expect(await kvOf(e.OBJECT_SCOPE_PAGED, s, FACET_ROLLBACK_REQUEST_KEY)).toBeNull();
});

it('loses no write a person makes while the wakes copy, and serves each once from the object form after', { timeout: 30_000 }, async () => {
  const paged = hostOver(e.OBJECT_SCOPE_PAGED, e.SCOPE);
  const { t, s } = await movedScope(paged, e.OBJECT_SCOPE_PAGED);
  expect(await paged.requestFacetRollbackLocal(s)).toMatchObject({ registered: { attempts: 0 } });
  // One write after another through the app's route, across every wake, the seal and the route back. Each is
  // taken by the facet and carried, held at the seal and run where the scope is served next, or refused as
  // `unavailable` with nothing run, and then made again as its caller would. Any other refusal fails the test.
  const write = async (noteId: string): Promise<unknown> => {
    for (;;) {
      try {
        return await invoke(paged, t, s, 'facets/touch', { noteId });
      } catch (err) {
        if (errorCodeOf(err) !== 'unavailable') throw err;
      }
    }
  };
  const during: number[] = [];
  let n = 0;
  const until = Date.now() + 20_000;
  while ((await paged.scopeClassLocal(s)) === 'supervised' && Date.now() < until) {
    await write(`w${n++}`);
    during.push((await kvOf<{ copy: FacetMoveCopyProgress }>(e.OBJECT_SCOPE_PAGED, s, FACET_ROLLBACK_KEY))?.copy.pages ?? 0);
  }
  expect(await paged.scopeClassLocal(s)).toBe('object');
  // Written while pages were being read, not only before the first or after the last.
  expect(during.filter((pages) => pages > 0).length).toBeGreaterThan(2);
  const rows = await runInDurableObject(stubOf(e.OBJECT_SCOPE_PAGED, s), (_i, state) =>
    state.storage.sql.exec(`SELECT id, n FROM fixture_notes WHERE id LIKE 'w%'`).toArray());
  expect(new Map(rows.map((r) => [r['id'], r['n']]))).toEqual(new Map(Array.from({ length: n }, (_v, i) => [`w${i}`, 1])));
  expect(await count(paged, t, s)).toBe(42 + n);
});

it('shows staff where a rollback by wakes stands, from its request to its seal, and why one stopped', { timeout: 20_000 }, async () => {
  const { t, s } = await movedScope(routed, e.OBJECT_SCOPE);
  const read = async () => (await routed.facetMoveStateLocal(s, { wakeRoute: true })).rollback;
  expect(await read()).toBeNull();
  await plantRequest(e.OBJECT_SCOPE, s);
  // The move it undoes is the scope's own bookkeeping, and is not shown.
  const registration = { scopeId: s, requestedAt: expect.any(String), attempts: 0 };
  expect(await read()).toEqual({ registration, progress: { phase: 'waiting', run: 'idle', try: 1 } });
  const wake = await pausedWake(t, s);
  expect(await read()).toEqual({ registration, progress: { phase: 'copying', run: 'running', try: 1, copy: 1, pages: 1 } });
  await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence: wake.fence, maxBytes: 512, resume: wake.progress });
  expect(await read()).toEqual({ registration, progress: { phase: 'sealed', try: 1 } });
  // That rollback lands, and a new move and request are recorded, while the facet answers the read: its seal is not the new one's.
  const overtaken = await runInDurableObject(stubOf(e.OBJECT_SCOPE, s), async (instance, state) => {
    const form = instance as unknown as { env: Record<string, unknown>; facetMoveState(o: object): Promise<{ rollback?: unknown }> };
    const { env: own } = form;
    const record = state.storage.kv.get<ScopeClassRecord>(SCOPE_CLASS_KEY)!;
    const request = state.storage.kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY)!;
    const since = new Date(Date.parse(record.since) + 1).toISOString();
    const moveCheck = async () => {
      const answer = await (stubOf(e.SCOPE, s) as unknown as FacetMoveSide).moveCheck();
      state.storage.kv.put(SCOPE_CLASS_KEY, { ...record, since });
      state.storage.kv.put(FACET_ROLLBACK_REQUEST_KEY, { ...request, move: { ...request.move, since } });
      return answer;
    };
    form.env = { ...own, SCOPE_SUPERVISED: { idFromName: (n: string) => n, get: () => ({ moveCheck }) } };
    try {
      return (await form.facetMoveState({ wakeRoute: true })).rollback;
    } finally {
      form.env = own;
      state.storage.kv.put(SCOPE_CLASS_KEY, record);
      state.storage.kv.put(FACET_ROLLBACK_REQUEST_KEY, request);
    }
  });
  expect(overtaken).toMatchObject({ progress: { phase: expect.not.stringMatching(/^sealed$/) } });
  await objectForm(s).setScopeClassHere('object', wake.fence);
  expect(await read()).toBeNull();

  // Two tries that copied have failed; the third finds its copy stalled, and stops the rollback in its own words.
  const second = await movedScope(routed, e.OBJECT_SCOPE);
  await plantRequest(e.OBJECT_SCOPE, second.s);
  const stalled = await pausedWake(second.t, second.s, 1);
  await runInDurableObject(stubOf(e.OBJECT_SCOPE, second.s), (_i, state) => {
    const kv = state.storage.kv;
    kv.put(FACET_ROLLBACK_REQUEST_KEY, { ...kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY)!, attempts: 2, copiedTries: 2 });
    kv.put(FACET_ROLLBACK_KEY, { fence: stalled.fence, copy: { ...stalled.progress, stalls: 99 } });
    return state.storage.setAlarm(Date.now() + 3_600_000);
  });
  await runDurableObjectAlarm(stubOf(e.OBJECT_SCOPE, second.s));
  const stopped = (await routed.facetMoveStateLocal(second.s, { wakeRoute: true })).rollback;
  expect(stopped).toEqual({
    registration: expect.objectContaining({ attempts: 3, stopped: expect.objectContaining({ reason: 'tries', detail: expect.stringMatching(/^the rollback failed 3 tries.*The facet serves the scope, whole/) }) }),
  });
  expect([await routed.scopeClassLocal(second.s), await count(routed, second.t, second.s)]).toEqual(['supervised', 42]);
});

it('refuses the platform call beside a registered request, and drops a request whose move is not the one routed now', async () => {
  const { s } = await movedScope(routed, e.OBJECT_SCOPE);
  await plantRequest(e.OBJECT_SCOPE, s);
  await expect(routed.rollbackScopeFromFacetLocal(s)).rejects.toThrow(/rollback by its own wakes registered/);
  // Registered under a move an older adapter has since rolled back and moved again: void.
  await plantRequest(e.OBJECT_SCOPE, s, { since: '2026-01-01T00:00:00.000Z', under: 1 });
  await runInDurableObject(stubOf(e.OBJECT_SCOPE, s), (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
  await runDurableObjectAlarm(stubOf(e.OBJECT_SCOPE, s));
  expect(await kvOf(e.OBJECT_SCOPE, s, FACET_ROLLBACK_REQUEST_KEY)).toBeNull();
  expect(await routed.scopeClassLocal(s)).toBe('supervised');
  expect(await kvOf(e.OBJECT_SCOPE, s, FACET_ROLLBACK_KEY)).toBeNull();
  // Found while the object form serves again (an older adapter's route-back, which does not know it): done.
  expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
  await runInDurableObject(stubOf(e.OBJECT_SCOPE, s), (_i, state) => {
    state.storage.kv.put(FACET_ROLLBACK_REQUEST_KEY, { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0, move: { since: 'x' } });
    return state.storage.setAlarm(Date.now() + 3_600_000);
  });
  await runDurableObjectAlarm(stubOf(e.OBJECT_SCOPE, s));
  expect(await kvOf(e.OBJECT_SCOPE, s, FACET_ROLLBACK_REQUEST_KEY)).toBeNull();
  expect(await routed.requestFacetRollbackLocal(s)).toEqual({ refused: 'not-moved' });
});

it("refuses a slow wake's load, seal and route once the next holder has fenced the facet, and the scope ends whole", async () => {
  const { t, s } = await movedScope(routed, e.OBJECT_SCOPE);
  await plantRequest(e.OBJECT_SCOPE, s);
  // The slow wake: paused, its lease lapsed, its copy recorded.
  const slow = await pausedWake(t, s, 1);
  const next = await objectForm(s).claimScopeTransition(ulid(), 'object', 60_000, { wake: true });
  if (!('claimed' in next)) throw new Error('not claimed');
  expect(await facet(s).fenceRollback(next.fence)).toEqual({ fenced: true });
  const marker = await side(e.SCOPE, s).loadMarker();
  const refusals = [
    side(e.OBJECT_SCOPE, s).stageDumpPage(slow.progress.stageId, slow.progress.seq, [], { transitionFence: slow.fence }).then(unwrapReply),
    side(e.SCOPE, s).wipeCarried(s, marker.loadStamp, { to: classMoveTarget('object'), at: new Date().toISOString() }, { expectRevision: marker.revision, transitionFence: slow.fence }),
    objectForm(s).setScopeClassHere('object', slow.fence),
  ];
  const answers = await Promise.all(refusals.map((p) => p.then((v) => v, (err: unknown) => (err instanceof Error ? err.message : String(err)))));
  expect(answers[0]).toEqual(expect.stringContaining(SUPERSEDED_TRANSITION_REFUSAL));
  expect(answers[1]).toEqual(expect.stringContaining(SUPERSEDED_TRANSITION_REFUSAL));
  expect(answers[2]).toEqual({ refused: 'superseded' });
  expect(await routed.scopeClassLocal(s)).toBe('supervised');
  // The next holder continues the same recorded copy to the end.
  await copyAndSeal({
    scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence: next.fence, maxBytes: 512,
    resume: slow.progress, afterSeal: async () => void (await objectForm(s).setScopeClassHere('object', next.fence)),
  });
  expect([await routed.scopeClassLocal(s), await count(routed, t, s), await count(objectOnly, t, s)]).toEqual(['object', 42, 42]);
});

it('withdraws before the seal by taking the scope from the wake, and is refused past it, the route then moving back', async () => {
  const { t, s } = await movedScope(routed, e.OBJECT_SCOPE);
  await plantRequest(e.OBJECT_SCOPE, s);
  const wake = await pausedWake(t, s);
  // The wake's claim is live: taken at once, the facet fenced, the copy here wiped.
  expect(await routed.withdrawFacetRollbackLocal(s)).toEqual({ withdrawn: true });
  expect([await notesIn(e.OBJECT_SCOPE, s), await kvOf(e.OBJECT_SCOPE, s, FACET_ROLLBACK_KEY), await kvOf(e.OBJECT_SCOPE, s, FACET_ROLLBACK_REQUEST_KEY)]).toEqual([0, null, null]);
  await expect(objectForm(s).noteFacetRollback(wake.fence, wake.progress)).resolves.toEqual({ refused: 'superseded' });
  expect([await routed.scopeClassLocal(s), await count(routed, t, s)]).toEqual(['supervised', 42]);

  // Past the seal: the copy here is the scope; withdrawal is refused, and the next wake routes back.
  await plantRequest(e.OBJECT_SCOPE, s);
  const sealing = await pausedWake(t, s);
  await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence: sealing.fence, maxBytes: 512, resume: sealing.progress });
  expect(await routed.withdrawFacetRollbackLocal(s)).toEqual({ refused: 'sealed' });
  await runInDurableObject(stubOf(e.OBJECT_SCOPE, s), (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
  await runDurableObjectAlarm(stubOf(e.OBJECT_SCOPE, s));
  await eventually(async () => expect(await routed.scopeClassLocal(s)).toBe('object'));
  expect([await count(routed, t, s), await kvOf(e.OBJECT_SCOPE, s, FACET_ROLLBACK_REQUEST_KEY)]).toEqual([42, null]);
});

it('lets an erasure take the scope from a paused wake and wipe its copy, and the next wake copies from the start', { timeout: 20_000 }, async () => {
  const { t, s } = await movedScope(routed, e.OBJECT_SCOPE);
  await plantRequest(e.OBJECT_SCOPE, s);
  await pausedWake(t, s);
  await routed.redactSubjectLocal(s, 'person-a');
  // Nothing of the earlier pages is left to come back: the next wake starts from the facet as it is now.
  expect([await notesIn(e.OBJECT_SCOPE, s), await kvOf(e.OBJECT_SCOPE, s, FACET_ROLLBACK_KEY)]).toEqual([0, null]);
  expect(await kvOf(e.OBJECT_SCOPE, s, FACET_ROLLBACK_REQUEST_KEY)).toMatchObject({ attempts: 0 });
  let failed: string | undefined;
  await eventually(async () => {
    failed ??= (await kvOf<FacetRollbackRequest>(e.OBJECT_SCOPE, s, FACET_ROLLBACK_REQUEST_KEY))?.lastError;
    expect(await routed.scopeClassLocal(s)).toBe('object');
  });
  expect([await count(routed, t, s), failed]).toEqual([42, undefined]);
});

it('pauses a wake whose budget ended after its hold began only once the hold has ended, and ends the hold as it pauses', async () => {
  const { t, s } = await movedScope(routed, e.OBJECT_SCOPE);
  let { fence, progress } = await pausedWake(t, s);
  // Wakes until the load's rows are in: the next round catches up, and holds the calls from there.
  while (!progress.rowsIn) {
    progress = await copyAndSeal({
      scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence, maxBytes: 512, resume: progress, keepCopying: () => false,
    }).then(() => expect.unreachable('sealed'), (err: unknown) => (err instanceof FacetMovePaused ? err.progress : Promise.reject(err)));
  }
  const from = side(e.SCOPE, s);
  const calls: string[] = [];
  const watched: FacetMoveSide = {
    ...bound(from),
    holdCalls: async (id, ms) => (calls.push('hold'), from.holdCalls!(id, ms)),
    releaseCalls: async (id) => (calls.push('release'), from.releaseCalls!(id)),
  };
  // A try that copied again holds the calls from the first round that catches up; the hold's bound is a moment here.
  const paused = await copyAndSeal({
    scopeId: s, tenantId: t, from: watched, to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence, maxBytes: 512,
    resume: { ...progress, restarts: 1 }, keepCopying: () => false, holdCallsMs: 1,
  }).then(() => null, (err: unknown) => (err instanceof FacetMovePaused ? err : Promise.reject(err)));
  expect(paused).toBeInstanceOf(FacetMovePaused);
  expect(calls).toEqual(['hold', 'release']);
});

it("takes the scope from a wake past its check and before its seal by a withdrawal, and the wake's seal is refused", async () => {
  const { t, s } = await movedScope(routed, e.OBJECT_SCOPE);
  await plantRequest(e.OBJECT_SCOPE, s);
  let withdrawn: unknown;
  const seal = await sealAfter(t, s, e.OBJECT_SCOPE, { ttlMs: 60_000, wake: true }, async () => (withdrawn = await routed.withdrawFacetRollbackLocal(s)));
  expect([withdrawn, seal]).toEqual([{ withdrawn: true }, SUPERSEDED_SEAL]);
  expect([await routed.scopeClassLocal(s), await count(routed, t, s), await notesIn(e.OBJECT_SCOPE, s)]).toEqual(['supervised', 42, 0]);
});

it("takes the scope from a holder whose lease lapsed by a wake run through the alarm, and that holder's seal is refused", { timeout: 20_000 }, async () => {
  // The wake copies one page and pauses, so it holds the scope without having sealed the facet itself.
  const paged = hostOver(e.OBJECT_SCOPE_PAGED, e.SCOPE);
  const { t, s } = await movedScope(paged, e.OBJECT_SCOPE_PAGED);
  await plantRequest(e.OBJECT_SCOPE_PAGED, s);
  const wakeRan = async () => {
    await runInDurableObject(stubOf(e.OBJECT_SCOPE_PAGED, s), (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
    await runDurableObjectAlarm(stubOf(e.OBJECT_SCOPE_PAGED, s));
    expect(await kvOf(e.OBJECT_SCOPE_PAGED, s, FACET_ROLLBACK_KEY)).toMatchObject({ copy: { pages: expect.any(Number) } });
  };
  const seal = await sealAfter(t, s, e.OBJECT_SCOPE_PAGED, { ttlMs: 1 }, wakeRan);
  expect(seal).toEqual(SUPERSEDED_SEAL);
  expect(await paged.scopeClassLocal(s)).toBe('supervised');
  // The wakes go on from the wake's record and land the scope whole (the harness's run of the alarm dropped the one it armed).
  await runInDurableObject(stubOf(e.OBJECT_SCOPE_PAGED, s), (_i, state) => state.storage.setAlarm(Date.now()));
  await eventually(async () => expect(await paged.scopeClassLocal(s)).toBe('object'));
  expect(await count(paged, t, s)).toBe(42);
});
