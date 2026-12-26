/**
 * Track B (`servingScopeStub`, scope-facets.md §6): a call the object form sends on to the supervisor by its
 * record ("the record decides") carries the last token the object form had issued when it said so (`upTo`).
 * A facet loaded since under a later token (a rollback came back, the facet was emptied, another move began)
 * answers that the scope moved, and nothing runs there. A facet a rollback has fenced (the record still names
 * the facet) holds a token issued before that word, and serves the call as before.
 *
 * Each case starts where a remembered route is refused and the record is followed: a rollback has fenced the
 * facet under its claim, and the route has not moved back.
 */
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { PrincipalId, ScopeId, TenantId } from '@substrat-run/contracts';
import { copyAndSeal, servingScopeStub, type FacetMoveSide, type ServedCall } from '../src/scope-facet-move.js';
import { e, existingScope, objectStub, owner, routed, side } from './move-fixture.js';
import { evictedAfter, loadStep } from './move-sides.js';

type Stub = Record<string, (...a: unknown[]) => Promise<unknown>>;
type Invoker = { invoke(op: string, input: unknown, principal: PrincipalId, t: TenantId, s: ScopeId): Promise<unknown> };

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

/** A scope moved into its facet with two notes, then a rollback's claim, under which the facet is fenced. */
async function fencedForRollback() {
  const { t, s } = await existingScope();
  await routed.moveScopeIntoFacetLocal(s);
  const claimId = ulid();
  const claim = await objectStub(s).claimScopeTransition(claimId, 'object');
  if ('refused' in claim) throw new Error(claim.refused);
  const facet = side(e.SCOPE, s) as FacetMoveSide & { fenceRollback(fence: number): Promise<unknown> };
  expect(await facet.fenceRollback(claim.fence)).toMatchObject({ fenced: true });
  return { t, s, release: () => objectStub(s).releaseScopeTransition(claimId) };
}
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

  it('answers moved, and runs nothing, once the rollback came back and another move has begun to load the facet', async () => {
    const { t, s, release } = await fencedForRollback();
    let second = 0;
    // The object form's second word (after the remembered route was refused) says the facet serves; before the
    // call reaches the supervisor, the rollback finishes and a new move runs its load's first step.
    const racing = withServeCall(e.OBJECT_SCOPE, async (real, args) => {
      const out = (await real(...args)) as ServedCall;
      if (!('moved' in out) || ++second !== 2) return out;
      await release();
      await routed.rollbackScopeFromFacetLocal(s);
      expect(await routed.scopeClassLocal(s)).toBe('object');
      const claim = await objectStub(s).claimScopeTransition(ulid(), 'supervised');
      if ('refused' in claim) throw new Error(claim.refused);
      const run = evictedAfter(side(e.OBJECT_SCOPE, s), side(e.SCOPE, s), loadStep(1), false);
      await expect(
        copyAndSeal({ scopeId: s, tenantId: t, from: run.from, to: run.to, toClass: 'supervised', fence: claim.fence }),
      ).rejects.toThrow('evicted');
      return out;
    });
    await expect(count(servingScopeStub<Invoker>(racing, s, plain(e.SCOPE)), t, s)).rejects.toThrow(
      /found the scope served by the other class, and nothing ran; make the call again/,
    );
    expect(second).toBe(2);
    // The scope is still the object form's, whole.
    expect(await count(servingScopeStub<Invoker>(plain(e.OBJECT_SCOPE), s, plain(e.SCOPE)), t, s)).toBe(2);
  });
});
