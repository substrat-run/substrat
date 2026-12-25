/**
 * Track B (`src/scope-facet-move.ts`): the scope's transition claim when its object-form object resets in
 * the middle of the host's own move or rollback. workerd refuses every later call on a stub that saw its
 * object reset ('Application called abort() to reset Durable Object.'), so a release or a clean-up made
 * through that stub never arrives, and the claim it should free holds every next move and rollback off
 * for its whole lease. Each is made through a stub of its own, and only ever frees this run's claim.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { SCOPE_TRANSITION_KEY } from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

const hostOver = (scope: DurableObjectNamespace) => {
  const h = new CloudflareScopeHost({ scope, permissions, supervisedScope: e.SCOPE });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
const routed = hostOver(e.OBJECT_SCOPE);
const count = async (t: TenantId, s: ScopeId) => (await routed.getScope(owner, t, s)).invoke('facets/count', {});
const objectForm = (s: ScopeId) =>
  e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as {
    claimScopeTransition(id: string, to: 'object' | 'supervised', ttlMs?: number): Promise<{ claimed: true; fence: number } | { refused: string }>;
    releaseScopeTransition(id: string): Promise<{ released: boolean }>;
  };

async function existingScope() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
  return { t, s };
}

type Call = (...args: unknown[]) => Promise<unknown>;
type Around = (stub: DurableObjectStub, call: () => Promise<unknown>) => Promise<unknown>;
/**
 * The object form's class as a host reaches it, each `get` a stub of its own, with `around` given the
 * `nth` call (the first by default) of each method it names: the real stub and the call to make on it.
 */
function objectFormWith(around: Record<string, Around | { nth: number; around: Around }>) {
  const calls = new Map<string, number>();
  return {
    idFromName: (name: string) => e.OBJECT_SCOPE.idFromName(name),
    get: (id: DurableObjectId) => {
      const stub = e.OBJECT_SCOPE.get(id);
      const methods = stub as unknown as Record<string, Call>;
      return new Proxy(methods, {
        get: (target, name) => {
          if (typeof name !== 'string' || name === 'then') return undefined;
          const entry = around[name];
          return (...args: unknown[]) => {
            const n = (calls.get(name) ?? 0) + 1;
            calls.set(name, n);
            const call = () => target[name]!(...args);
            if (!entry) return call();
            const [nth, wrap] = typeof entry === 'function' ? [1, entry] : [entry.nth, entry.around];
            return n === nth ? wrap(stub, call) : call();
          };
        },
      });
    },
  } as unknown as DurableObjectNamespace;
}

/** Reset the object behind `stub` and make the call on it, as a reset in the middle of a run meets it. */
const resetThen = async (stub: DurableObjectStub, call: () => Promise<unknown>) => {
  await runInDurableObject(stub, (_i, state) => state.abort('reset in the middle of a class move')).catch(() => undefined);
  return call();
};

describe("a scope's transition claim when its object resets during a move or a rollback", () => {
  it('frees the claim of a move whose object form reset, so the next move goes through at once', async () => {
    const { t, s } = await existingScope();
    await expect(hostOver(objectFormWith({ wipeCarried: resetThen })).moveScopeIntoFacetLocal(s, { tenantId: t })).rejects.toThrow(
      /reset/,
    );
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await routed.moveScopeIntoFacetLocal(s, { tenantId: t })).toMatchObject({ class: 'supervised' });
    expect(await count(t, s)).toBe(2);
  });

  it('frees the claim of a rollback whose object form reset, so the next rollback goes through at once', async () => {
    const { t, s } = await existingScope();
    await routed.moveScopeIntoFacetLocal(s, { tenantId: t });
    // After its first boundary is recorded: the copy it leaves is one the next rollback continues.
    await expect(
      hostOver(objectFormWith({ noteFacetRollback: { nth: 2, around: resetThen } })).rollbackScopeFromFacetLocal(s, { tenantId: t }),
    ).rejects.toThrow(/reset/);
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    expect(await routed.rollbackScopeFromFacetLocal(s, { tenantId: t })).toMatchObject({ class: 'object' });
    expect(await count(t, s)).toBe(2);
  });

  it("leaves another run's claim alone when a run whose lease lapsed releases late", async () => {
    const { t, s } = await existingScope();
    // Before this run's seal its lease lapses and another run claims the scope; its seal is refused.
    const takenOver = async (stub: DurableObjectStub, call: () => Promise<unknown>) => {
      await runInDurableObject(stub, async (_i, state) => {
        const held = (await state.storage.get(SCOPE_TRANSITION_KEY)) as { until: number };
        await state.storage.put(SCOPE_TRANSITION_KEY, { ...held, until: Date.now() - 1 });
      });
      expect(await objectForm(s).claimScopeTransition('the-later-run', 'supervised')).toMatchObject({ claimed: true });
      return call();
    };
    await expect(hostOver(objectFormWith({ wipeCarried: takenOver })).moveScopeIntoFacetLocal(s, { tenantId: t })).rejects.toThrow();
    expect(await objectForm(s).claimScopeTransition(ulid(), 'supervised')).toEqual({ refused: 'held' });
    expect(await objectForm(s).releaseScopeTransition('the-later-run')).toEqual({ released: true });
  });

  it("answers with the run's own error when the release cannot be reached, and leaves the claim to its lease", async () => {
    const { t, s } = await existingScope();
    const unreachable = async () => {
      throw new Error('the release did not arrive');
    };
    const failing = async () => {
      throw new Error('the original fault');
    };
    await expect(
      hostOver(objectFormWith({ wipeCarried: failing, releaseScopeTransition: unreachable })).moveScopeIntoFacetLocal(s, { tenantId: t }),
    ).rejects.toThrow('the original fault');
    await expect(routed.moveScopeIntoFacetLocal(s, { tenantId: t })).rejects.toThrow(/another move or rollback under way/);
  });
});
