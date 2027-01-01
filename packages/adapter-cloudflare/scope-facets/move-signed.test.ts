/**
 * A scope moved into a facet and back while its supervisor holds the control plane's calls to their
 * signature (`SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM` on, `SignedMoveScopeDO`). The move's own calls to the
 * scope class go by the plain scope method names, and the older transfer routes' calls by names of
 * their own (`PLATFORM_SIGNED_SCOPE_CALLS`), so holding those routes leaves the move and its rollback
 * as they were.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { errorCodeOf, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { copyAndSeal, servingScopeStub, type ServedCall } from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { SignedRelayEnv } from './fixture/worker.js';
import { side, type objectStub as ObjectStubOf } from './move-fixture.js';
import { evictedAfter, type MoveCall } from './move-sides.js';
import { deleteCall, signed } from './signed-support.js';

const e = env as unknown as SignedRelayEnv;
const owner = principalId.parse(ulid());
const routed = (() => {
  const h = new CloudflareScopeHost({ scope: e.SIGNED_MOVE_OBJECT_SCOPE, supervisedScope: e.SIGNED_MOVE_SCOPE, permissions });
  for (const m of MODULES) h.registerModule(m);
  return h;
})();

describe('a move and a rollback with the signed relay on', () => {
  it('moves a scope into the facet and back, paged, keeping every write', async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    const touch = async (noteId: string) => (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
    const count = async () => (await routed.getScope(owner, t, s)).invoke('facets/count', {});
    await touch('a');
    await touch('b');

    expect(await routed.moveScopeIntoFacetLocal(s, { maxBytes: 512 })).toMatchObject({ class: 'supervised' });
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    await touch('c');
    expect(await count()).toBe(3);

    expect(await routed.rollbackScopeFromFacetLocal(s)).toMatchObject({ class: 'object' });
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await count()).toBe(3);
  });
});

/**
 * A call the platform holds to its signature is sent to the supervisor once, under the object form's word that
 * the facet serves. It carries that word's token (`upTo`) as an ordinary call does: a facet loaded since under a
 * later token serves nothing, and runs nothing.
 */
describe("a signed call the object form's record sends to the facet", () => {
  type Reaching = { destroyStorage(): Promise<unknown> };
  const objects = e.SIGNED_MOVE_OBJECT_SCOPE;
  const facets = e.SIGNED_MOVE_SCOPE;
  const objectStub = (s: ScopeId) => objects.get(objects.idFromName(s)) as unknown as ReturnType<typeof ObjectStubOf>;
  const holdsNotes = (ns: DurableObjectNamespace, s: ScopeId) =>
    runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) =>
      state.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE name = 'fixture_notes'`).one().n === 1,
    );
  const moved = async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'a' });
    await routed.moveScopeIntoFacetLocal(s);
    return { t, s };
  };
  /** The scope came back to the object form, and a later move's run was evicted once its load had committed. */
  const backThenLoadedAgain = async (t: TenantId, s: ScopeId) => {
    await routed.rollbackScopeFromFacetLocal(s);
    const claimId = ulid();
    const claim = await objectStub(s).claimScopeTransition(claimId, 'supervised');
    if ('refused' in claim) throw new Error(claim.refused);
    const loaded = (c: MoveCall) => c.method === 'loadStagedStep' && (c.out as { done?: true }).done === true;
    const run = evictedAfter(side(objects, s), side(facets, s), loaded, false);
    await expect(copyAndSeal({ scopeId: s, tenantId: t, from: run.from, to: run.to, toClass: 'supervised', fence: claim.fence })).rejects.toThrow('evicted');
    await objectStub(s).releaseScopeTransition(claimId);
  };
  /** The object form, with `between` run after its word that the facet serves, before the caller follows it. */
  const overtaken = (between: () => Promise<void>) =>
    ({
      idFromName: (name: string) => objects.idFromName(name),
      get: (id: DurableObjectId) => ({
        serveSigned: async (...args: unknown[]) => {
          const stub = objects.get(id) as unknown as { serveSigned(...a: unknown[]): Promise<ServedCall> };
          const out = await stub.serveSigned(...args);
          if ('moved' in out) await between();
          return out;
        },
      }),
    }) as unknown as DurableObjectNamespace;

  it('is refused as unavailable, with nothing deleted, once another move has loaded the facet, and runs when made again', async () => {
    const { t, s } = await moved();
    const stub = servingScopeStub<Reaching>(overtaken(() => backThenLoadedAgain(t, s)), s, facets, await signed(t, s, deleteCall(t, s)));
    const refused = await stub.destroyStorage().then(() => undefined, (err: unknown) => err);
    expect([errorCodeOf(refused), (refused as Error | undefined)?.message]).toEqual([
      'unavailable', expect.stringMatching(/found the scope served by the other class, and nothing ran; make the call again/),
    ]);
    expect([await holdsNotes(objects, s), await routed.scopeClassLocal(s)]).toEqual([true, 'object']);

    await servingScopeStub<Reaching>(objects, s, facets, await signed(t, s, deleteCall(t, s))).destroyStorage();
    expect([await holdsNotes(objects, s), await holdsNotes(facets, s)]).toEqual([false, false]);
  });

  it('runs on a facet fenced for a rollback that has not sealed it', async () => {
    const { t, s } = await moved();
    const claimId = ulid();
    const claim = await objectStub(s).claimScopeTransition(claimId, 'object');
    if ('refused' in claim) throw new Error(claim.refused);
    const facet = side(facets, s) as unknown as { fenceRollback(fence: number): Promise<unknown> };
    expect(await facet.fenceRollback(claim.fence)).toMatchObject({ fenced: true });
    await servingScopeStub<Reaching>(objects, s, facets, await signed(t, s, deleteCall(t, s))).destroyStorage();
    await objectStub(s).releaseScopeTransition(claimId);
    expect(await holdsNotes(facets, s)).toBe(false);
  });
});
