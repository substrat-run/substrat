/**
 * Track B (`withdrawFacetMove`, scope-facets.md §6): a move's one point of no return is its seal, the
 * fenced tombstone on the side it leaves. Before it a withdrawal wins: it takes the move's claim with the
 * next token, so the run under way is refused at its tombstone and route and the scope stays where it
 * was. From it on a withdrawal is refused `sealed`: the move finishes, and a rollback is the way back.
 * Either way the caller's answer is the outcome.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { SCOPE_TRANSITION_KEY, type ScopeTransitionClaim } from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { ObjectScopeDO, ScopeDO, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
/** A fresh host for each use: a stub is bound to the request that made it, and the hooks run in the objects'. */
const hostNow = (scope = e.OBJECT_SCOPE) => {
  const h = new CloudflareScopeHost({ scope, permissions, supervisedScope: e.SCOPE });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
const facetOnly = () => {
  const h = new CloudflareScopeHost({ scope: e.SCOPE, permissions });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
const objectForm = (s: string) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));

type Method = (this: unknown, ...args: unknown[]) => Promise<unknown>;
const supervisor = (ScopeDO as unknown as { prototype: Record<string, Method> }).prototype;
const objectProto = (ObjectScopeDO as unknown as { prototype: Record<string, Method> }).prototype;
const takeScopeWorkState = supervisor.takeScopeWorkState!;
const hadOwnWipe = Object.prototype.hasOwnProperty.call(objectProto, 'wipeCarried');
const wipeCarried = objectProto.wipeCarried!;
afterEach(() => {
  supervisor.takeScopeWorkState = takeScopeWorkState;
  if (hadOwnWipe) objectProto.wipeCarried = wipeCarried;
  else delete objectProto.wipeCarried;
});

async function scopeWithNotes(): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const host = hostNow();
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId });
  return { t, s };
}

it('keeps a withdrawal that lands between the move\'s last check and its seal: the run is refused at its tombstone', { timeout: 20_000 }, async () => {
  const { t, s } = await scopeWithNotes();
  // On the target, after both checks and right before the source's tombstone: no boundary of the copy
  // lies between here and the seal. The run goes on as soon as the withdrawal has decided, while it still
  // ends the copy's capture and before its wipe takes a claim of its own, so only the token the
  // withdrawal's decision took can stop the seal.
  let withdrawal: Promise<unknown> | undefined;
  supervisor.takeScopeWorkState = async function (this: unknown, ...args: unknown[]) {
    if (!withdrawal) {
      withdrawal = hostNow().withdrawFacetMoveLocal(s);
      for (let i = 0; i < 200 && (await hostNow().facetMoveStateLocal(s)).registration; i++) await new Promise((r) => setTimeout(r, 2));
    }
    return takeScopeWorkState.apply(this, args);
  };
  expect(await hostNow().requestFacetMoveLocal(s)).toMatchObject({ registered: { attempts: 0 } });
  await vi.waitFor(() => expect(withdrawal).toBeDefined(), { timeout: 10_000, interval: 10 });
  expect(await withdrawal).toEqual({ withdrawn: true, class: 'object' });

  // The run ends without its seal; nothing it does after brings the move back.
  await vi.waitFor(async () => expect(await runInDurableObject(objectForm(s), (_i, st) => st.storage.get(SCOPE_TRANSITION_KEY))).toBeUndefined(), {
    timeout: 10_000,
    interval: 20,
  });
  await new Promise((r) => setTimeout(r, 500)); // what a stopped run would still write lands well inside this
  expect(await hostNow().facetMoveStateLocal(s)).toEqual({ class: 'object', registration: null });
  expect(await (await hostNow().getScope(owner, t, s)).invoke('facets/count', {})).toBe(2);
});

// Over the 2 s budget: the alarm the reset interrupts comes back on the runtime's own retry, about 2 s later.
it('refuses a withdrawal from the seal on, and the move finishes', { timeout: 20_000 }, async () => {
  const { t, s } = await scopeWithNotes();
  // The source is sealed, then its run is reset before the route is recorded.
  let sealed = false;
  objectProto.wipeCarried = async function (this: unknown, ...args: unknown[]) {
    const out = await wipeCarried.apply(this, args);
    if (out === true && !sealed) {
      sealed = true;
      (this as { ctx: DurableObjectState }).ctx.abort('test: reset after the seal');
    }
    return out;
  };
  expect(await hostNow().requestFacetMoveLocal(s)).toMatchObject({ registered: { attempts: 0 } });
  await vi.waitFor(() => expect(sealed).toBe(true), { timeout: 10_000, interval: 5 });
  // Its claim lapsed, as a reset run's does after its lease.
  await runInDurableObject(objectForm(s), async (_i, st) => {
    const held = await st.storage.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY);
    if (held) await st.storage.put(SCOPE_TRANSITION_KEY, { ...held, until: Date.now() - 1 });
  });
  expect(await hostNow().withdrawFacetMoveLocal(s)).toEqual({ refused: 'sealed' });

  await vi.waitFor(async () => expect(await hostNow().facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null }), {
    timeout: 15_000,
    interval: 50,
  });
  expect(await (await facetOnly().getScope(owner, t, s)).invoke('facets/count', {})).toBe(2);
});
