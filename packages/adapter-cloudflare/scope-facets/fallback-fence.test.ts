/**
 * Track B (`servingScopeStub`, scope-facets.md §6): a call the object form sends on to the supervisor by its
 * record ("the record decides") carries the last token the object form had issued when it said so (`upTo`).
 * A facet loaded since under a later token (a rollback came back, the facet was emptied, another move began)
 * answers that the scope moved, and nothing runs there. A facet a rollback has fenced (the record still names
 * the facet) holds a token issued before that word, and serves the call as before.
 *
 * Each case starts where a remembered route is refused and the record is followed: a rollback has fenced the
 * facet under its claim, and the route has not moved back. An erasure and a deletion, which take no remembered
 * route, are fenced the same way.
 */
import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { errorCodeOf, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { copyAndSeal, servingScopeStub, type FacetMoveSide, type ServedCall } from '../src/scope-facet-move.js';
import { unwrapReply } from '../src/do-reply.js';
import { e, existingScope, facetNotes, objectNotes, objectStub, owner, rollbackPausedMidLoad, routed, side } from './move-fixture.js';
import { evictedAfter, loadStep, type MoveCall } from './move-sides.js';

type Stub = Record<string, (...a: unknown[]) => Promise<unknown>>;
type Invoker = { invoke(op: string, input: unknown, principal: PrincipalId, t: TenantId, s: ScopeId): Promise<unknown> };
type Reaching = { redactSubject(subjectId: string): Promise<unknown>; destroyStorage(): Promise<unknown> };

/** `ns`, with `serveCall` on its stubs replaced: a namespace object of its own, so a stub over it holds no moved hint. */
const withServeCall = (ns: DurableObjectNamespace, serveCall: (real: Stub['serveCall'], args: unknown[]) => Promise<unknown>) =>
  ({
    idFromName: (name: string) => ns.idFromName(name),
    get: (id: DurableObjectId) =>
      new Proxy(ns.get(id) as unknown as Stub, {
        get: (target, name) => {
          if (typeof name !== 'string' || name === 'then') return undefined;
          // An RPC stub's methods are called on it, never bound: `bind` would be a call of its own.
          if (name === 'serveCall') return (...args: unknown[]) => serveCall((...a: unknown[]) => target.serveCall!(...a), args);
          return (...args: unknown[]) => target[name]!(...args);
        },
      }),
  }) as unknown as DurableObjectNamespace;
const plain = (ns: DurableObjectNamespace) => withServeCall(ns, (real, args) => real(...args));

/** Mark the scope's oldest event as person-a's, with a payload an erasure must clear. */
const markSubject = (s: ScopeId) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) =>
    state.storage.sql.exec(`UPDATE _substrat_outbox SET subject_id = 'person-a', pii_class = 'personal' WHERE id = (SELECT MIN(id) FROM _substrat_outbox)`),
  );
/** Person-a's event payloads a side's dump holds: null once erased. */
const subjectPayloads = async (ns: DurableObjectNamespace, s: ScopeId): Promise<unknown[]> => {
  const page = unwrapReply(await side(ns, s).exportDumpPage(null, { maxBytes: 50_000_000 }));
  const outbox = page.tables.find((x) => x.name === '_substrat_outbox')!;
  const [subject, payload] = [outbox.columns.indexOf('subject_id'), outbox.columns.indexOf('payload')];
  return outbox.rows.filter((r) => r[subject] === 'person-a').map((r) => r[payload]);
};

/** A scope moved into its facet with two notes (one event person-a's), then a rollback's claim, under which the facet is fenced. */
async function fencedForRollback() {
  const { t, s } = await existingScope();
  await markSubject(s);
  await routed.moveScopeIntoFacetLocal(s);
  const claimId = ulid();
  const claim = await objectStub(s).claimScopeTransition(claimId, 'object');
  if ('refused' in claim) throw new Error(claim.refused);
  const facet = side(e.SCOPE, s) as FacetMoveSide & { fenceRollback(fence: number): Promise<unknown> };
  expect(await facet.fenceRollback(claim.fence)).toMatchObject({ fenced: true });
  return { t, s, fence: claim.fence, release: () => objectStub(s).releaseScopeTransition(claimId) };
}
/** The rollback finishes, and a new move's wake is evicted right after `step`: its claim held, the facet holding an unsealed copy. */
async function rolledBackThenEvicted(t: TenantId, s: ScopeId, release: () => Promise<unknown>, step: (c: MoveCall) => boolean) {
  await release();
  await routed.rollbackScopeFromFacetLocal(s);
  expect(await routed.scopeClassLocal(s)).toBe('object');
  const claimId = ulid();
  const claim = await objectStub(s).claimScopeTransition(claimId, 'supervised');
  if ('refused' in claim) throw new Error(claim.refused);
  const run = evictedAfter(side(e.OBJECT_SCOPE, s), side(e.SCOPE, s), step, false);
  await expect(
    copyAndSeal({ scopeId: s, tenantId: t, from: run.from, to: run.to, toClass: 'supervised', fence: claim.fence }),
  ).rejects.toThrow('evicted');
  return () => objectStub(s).releaseScopeTransition(claimId);
}
/** The new move's wake was evicted and its claim's lease lapsed: an erasure or a deletion may take the scope. */
async function rolledBackThenEvictedAndLapsed(t: TenantId, s: ScopeId, release: () => Promise<unknown>, step: (c: MoveCall) => boolean) {
  await (await rolledBackThenEvicted(t, s, release, step))();
}
/** The load has committed: the facet holds the scope's rows, unsealed. */
const loadCommitted = (c: MoveCall) => c.method === 'loadStagedStep' && (c.out as { done?: true }).done === true;
/** Whether a side's storage still holds the scope's notes table: a deletion leaves none. */
const holdsNotes = (ns: DurableObjectNamespace, s: ScopeId) =>
  runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) =>
    state.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE name = 'fixture_notes'`).one().n === 1,
  );
const refusedAgain = /found the scope served by the other class, and nothing ran; make the call again/;
const count = async (stub: Invoker, t: TenantId, s: ScopeId) => ((await stub.invoke('facets/count', {}, owner, t, s)) as { result: number }).result;

describe("a call the object form's record sends to the facet", () => {
  it.each([
    ['an object form and a supervisor that both know the token', (ns: DurableObjectNamespace) => plain(ns), (ns: DurableObjectNamespace) => plain(ns)],
    // An object form older than the field: its moved answer names no `upTo`.
    ['an object form that names no token', (ns: DurableObjectNamespace) => withServeCall(ns, async (real, args) => {
      const out = (await real(...args)) as ServedCall & { upTo?: number };
      if ('moved' in out) delete out.upTo;
      return out;
    }), (ns: DurableObjectNamespace) => plain(ns)],
    // A supervisor older than the field: its `serveCall` takes the remembered route alone.
    ['a supervisor that takes no token', (ns: DurableObjectNamespace) => plain(ns), (ns: DurableObjectNamespace) => withServeCall(ns, (real, args) => real(...args.slice(0, 3)))],
  ])('is served by a facet a rollback has fenced, with %s', async (_name, objectNs, supervisorNs) => {
    const { t, s, release } = await fencedForRollback();
    expect(await count(servingScopeStub<Invoker>(objectNs(e.OBJECT_SCOPE), s, supervisorNs(e.SCOPE)), t, s)).toBe(2);
    await release();
  });

  /** `ns`, with `between` run before the caller follows the object form's `nth` word that the facet serves. */
  const racing = (nths: number[], between: () => Promise<void>) => {
    const seen = { moved: 0 };
    const ns = withServeCall(e.OBJECT_SCOPE, async (real, args) => {
      const out = (await real(...args)) as ServedCall;
      if ('moved' in out && nths.includes(++seen.moved)) await between();
      return out;
    });
    return { ns, seen };
  };
  const touch = (stub: Invoker, t: TenantId, s: ScopeId, noteId: string) => stub.invoke('facets/touch', { noteId }, owner, t, s);
  const refusal = (p: Promise<unknown>) => p.then(() => undefined, (err: unknown) => err);

  it('makes a write on the object form once the rollback came back and another move has begun to load the facet', async () => {
    const { t, s, release } = await fencedForRollback();
    const race = racing([1], () => rolledBackThenEvicted(t, s, release, loadStep(1)).then(() => undefined));
    await touch(servingScopeStub<Invoker>(race.ns, s, plain(e.SCOPE)), t, s, 'c');
    expect(race.seen.moved).toBe(1);
    expect(await objectNotes(s)).toBe(3);
  });

  it("is refused as unavailable, with nothing written, when the object form's second word is overtaken too", async () => {
    const { t, s, release } = await fencedForRollback();
    // After the object form's second word (the extra round, past the remembered route), the rollback finishes and
    // a new move runs its load's first step. A call makes no third round.
    const race = racing([2], () => rolledBackThenEvicted(t, s, release, loadStep(1)).then(() => undefined));
    const refused = await refusal(touch(servingScopeStub<Invoker>(race.ns, s, plain(e.SCOPE)), t, s, 'c'));
    // `unavailable`: a door answers it as the platform's (503), which its caller makes again.
    expect([errorCodeOf(refused), (refused as Error | undefined)?.message]).toEqual(['unavailable', expect.stringMatching(refusedAgain)]);
    expect(race.seen.moved).toBe(2);
    // Nothing was written: the object form serves the scope, whole, and the facet holds its unsealed load.
    expect(await objectNotes(s)).toBe(2);
    expect(await count(servingScopeStub<Invoker>(plain(e.OBJECT_SCOPE), s, plain(e.SCOPE)), t, s)).toBe(2);
  });

  it("is refused as unavailable, with nothing run on the tombstone, when the rollback seals the facet after the object form's second word", async () => {
    const { t, s, fence, release } = await fencedForRollback();
    // Sealed under the token that word already covers, as a rollback does that holds the call at the supervisor's door.
    const race = racing([2], async () => void (await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.SCOPE, s), to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence })));
    const refused = await refusal(touch(servingScopeStub<Invoker>(race.ns, s, plain(e.SCOPE)), t, s, 'c'));
    expect([errorCodeOf(refused), (refused as Error | undefined)?.message]).toEqual(['unavailable', expect.stringMatching(refusedAgain)]);
    await release();
    // Made again, it runs once, where the scope is served next.
    await touch(servingScopeStub<Invoker>(plain(e.OBJECT_SCOPE), s, plain(e.SCOPE)), t, s, 'c');
    expect([await routed.scopeClassLocal(s), await objectNotes(s)]).toEqual(['object', 3]);
  });

  // An erasure and a deletion take no remembered route: the object form's first word sends them on, and the
  // rollback and the new move's eviction come between that word and the supervisor.
  it('deletes the scope on the object form once another move has begun to load the facet', async () => {
    const { t, s, release } = await fencedForRollback();
    const race = racing([1], () => rolledBackThenEvictedAndLapsed(t, s, release, loadStep(1)));
    await servingScopeStub<Reaching>(race.ns, s, plain(e.SCOPE)).destroyStorage();
    expect(race.seen.moved).toBe(1);
    expect([await holdsNotes(e.OBJECT_SCOPE, s), await holdsNotes(e.SCOPE, s)]).toEqual([false, false]);
  });

  it('erases on the object form once another move has loaded the facet unsealed', async () => {
    const { t, s, release } = await fencedForRollback();
    const race = racing([1], () => rolledBackThenEvictedAndLapsed(t, s, release, loadCommitted));
    expect(await servingScopeStub<Reaching>(race.ns, s, plain(e.SCOPE)).redactSubject('person-a')).toMatchObject({ events: 1 });
    expect(race.seen.moved).toBe(1);
    // Gone from the serving side, and the unserved copy is wiped.
    expect(await subjectPayloads(e.OBJECT_SCOPE, s)).toEqual([null]);
    expect(await facetNotes(s)).toBe(0);
  });

  it('erases on the facet, at the second try, when a rollback is taken over by a newer claim', async () => {
    const { t, s, release } = await fencedForRollback();
    // The first rollback's claim ends unmoved (its lease lapsed) and another takes the scope, fencing the facet anew.
    const race = racing([1], async () => {
      await release();
      const claim = await objectStub(s).claimScopeTransition(ulid(), 'object');
      if ('refused' in claim) throw new Error(claim.refused);
      expect(await (side(e.SCOPE, s) as FacetMoveSide & { fenceRollback(fence: number): Promise<unknown> }).fenceRollback(claim.fence)).toMatchObject({ fenced: true });
    });
    expect(await servingScopeStub<Reaching>(race.ns, s, plain(e.SCOPE)).redactSubject('person-a')).toMatchObject({ events: 1 });
    expect(race.seen.moved).toBe(2);
    expect(await subjectPayloads(e.SCOPE, s)).toEqual([null]);
    expect(await count(servingScopeStub<Invoker>(plain(e.OBJECT_SCOPE), s, plain(e.SCOPE)), t, s)).toBe(2);
  });

  it('refuses the erasure, with nothing erased, when the newer claim has already loaded part of the scope back into the object form', async () => {
    const { t, s, release } = await fencedForRollback();
    // As above, and the newer claim's rollback (the platform's, held) has loaded part of the scope into the object form.
    const race = racing([1], async () => {
      await release();
      const claim = await objectStub(s).claimScopeTransition(ulid(), 'object');
      if ('refused' in claim) throw new Error(claim.refused);
      // A rollback fences the facet before anything else touches it (`rollbackScopeFromFacetLocal`).
      expect(await (side(e.SCOPE, s) as FacetMoveSide & { fenceRollback(fence: number): Promise<unknown> }).fenceRollback(claim.fence)).toMatchObject({ fenced: true });
      await rollbackPausedMidLoad(t, s, claim.fence);
    });
    const answer = (await servingScopeStub<Reaching>(race.ns, s, plain(e.SCOPE)).redactSubject('person-a')) as { failure?: { code: string } };
    // The second round's object form cannot reach its copy while that claim is held: a failure, answered as data.
    expect(answer.failure?.code).toBe('conflict');
    // Round 1's facet answered moved (fenced by the newer claim); round 2's object form answered the refusal, not moved.
    expect(race.seen.moved).toBe(1);
    // Nothing reported done, nothing erased: the facet keeps the payload, and the object form its part of the load.
    expect(await subjectPayloads(e.SCOPE, s)).not.toEqual([null]);
    expect(await objectNotes(s)).toBeGreaterThan(0);
  });

  it.each(['moved', 'fenced for a rollback'] as const)('erases and deletes a scope the facet serves, %s', async (state) => {
    const { t, s, release } = await fencedForRollback();
    if (state === 'moved') await release();
    const stub = servingScopeStub<Reaching & Invoker>(plain(e.OBJECT_SCOPE), s, plain(e.SCOPE));
    expect(await stub.redactSubject('person-a')).toMatchObject({ events: 1 });
    expect(await subjectPayloads(e.SCOPE, s)).toEqual([null]);
    expect(await count(stub, t, s)).toBe(2);
    await stub.destroyStorage();
    expect(await holdsNotes(e.SCOPE, s)).toBe(false);
    if (state !== 'moved') await release();
  });
});
