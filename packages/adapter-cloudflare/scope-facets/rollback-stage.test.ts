/**
 * Track B (`src/scope-facet-move.ts`): a stage a rollback left in the object form with no progress record
 * naming it. `copyAndSeal` stages page 0 before its first record (`noteFacetRollback`), so a run stopped
 * between the two leaves a stage the next rollback cannot continue, and until this was handled every
 * next rollback's page 0 was refused (`a different staged load is in progress`) for the stage's whole
 * age-out. A stage is marked with the transition token it was opened under: one opened under an older
 * token than the caller's is a superseded run's, and is replaced. One the live claim opened, one opened
 * with no token (a copy job) and one whose load has begun are never replaced.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { FACET_ROLLBACK_KEY, OBJECT_COPY_KEY, SUPERSEDED_TRANSITION_REFUSAL } from '../src/scope-facet-move.js';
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
type Reply<T> = { value?: T; failure?: { message: string } };
const objectForm = (s: ScopeId) =>
  e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)) as unknown as {
    claimScopeTransition(id: string, to: 'object' | 'supervised', ttlMs?: number): Promise<{ claimed: true; fence: number } | { refused: string }>;
    stageDumpPage(stageId: string, seq: number, tables: unknown[], opts?: { transitionFence?: number }): Promise<Reply<{ staged: boolean }>>;
    wipeObjectCopy(): Promise<{ wiped: true } | { wiped: false; reason: string }>;
  };
const STAGE_FENCE_KEY = 'substrat:stage-fence';
const kvOf = (s: ScopeId, key: string) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => state.storage.kv.get(key) ?? null);
/** The stage the object form holds, or null. */
const stageOf = (s: ScopeId) =>
  runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => {
    const present = state.storage.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_substrat_stage'`).toArray();
    if (present.length === 0) return null;
    return (state.storage.sql.exec(`SELECT stage_id FROM _substrat_stage`).toArray()[0] as { stage_id: string } | undefined)?.stage_id ?? null;
  });

/** A scope moved into its facet, with two notes: what a rollback starts from. */
async function movedScope() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId });
  await routed.moveScopeIntoFacetLocal(s, { tenantId: t });
  return { t, s };
}

/** A rollback claim on the scope, its lease `ttlMs`. */
async function claimed(s: ScopeId, ttlMs?: number): Promise<number> {
  const out = await objectForm(s).claimScopeTransition(ulid(), 'object', ttlMs);
  if (!('claimed' in out)) throw new Error(`not claimed (${out.refused})`);
  return out.fence;
}

/** The object form's class as a host reaches it, its first `noteFacetRollback` stopping the run. */
const stoppedAtFirstRecord = {
  idFromName: (name: string) => e.OBJECT_SCOPE.idFromName(name),
  get: (id: DurableObjectId) => {
    const stub = e.OBJECT_SCOPE.get(id) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    return new Proxy(stub, {
      get: (target, name) => {
        if (typeof name !== 'string' || name === 'then') return undefined;
        if (name === 'noteFacetRollback') {
          // Says nothing about the copy (no refusal code), so it is kept, as a lost connection's is.
          return async () => {
            throw new Error('the run stopped before its first record');
          };
        }
        return (...args: unknown[]) => target[name]!(...args);
      },
    });
  },
} as unknown as DurableObjectNamespace;

describe('a stage a rollback left in the object form with no record naming it', () => {
  it('is replaced by the next rollback, which goes through at once', async () => {
    const { t, s } = await movedScope();
    await expect(hostOver(stoppedAtFirstRecord).rollbackScopeFromFacetLocal(s, { tenantId: t })).rejects.toThrow('before its first record');
    // The stopped run left a stage and its copy mark, and no record of how far it got.
    expect(await stageOf(s)).not.toBeNull();
    expect(await kvOf(s, OBJECT_COPY_KEY)).toBe(s);
    expect(await kvOf(s, FACET_ROLLBACK_KEY)).toBeNull();
    expect(await routed.rollbackScopeFromFacetLocal(s, { tenantId: t })).toMatchObject({ class: 'object' });
    expect(await count(t, s)).toBe(2);
    // The load took the stage, and its token went with it.
    expect(await stageOf(s)).toBeNull();
    expect(await kvOf(s, STAGE_FENCE_KEY)).toBeNull();
  });

  it('takes the token with the stage when the copy is wiped', async () => {
    const { t, s } = await movedScope();
    await expect(hostOver(stoppedAtFirstRecord).rollbackScopeFromFacetLocal(s, { tenantId: t })).rejects.toThrow('before its first record');
    expect(await kvOf(s, STAGE_FENCE_KEY)).not.toBeNull();
    expect(await objectForm(s).wipeObjectCopy()).toEqual({ wiped: true });
    expect(await stageOf(s)).toBeNull();
    expect(await kvOf(s, STAGE_FENCE_KEY)).toBeNull();
    expect(await kvOf(s, OBJECT_COPY_KEY)).toBeNull();
    expect(await count(t, s)).toBe(2);
  });

  it('never replaces an unmarked stage when the token names another stage (one older code dropped)', async () => {
    const { s } = await movedScope();
    const old = await claimed(s, 0);
    const [a, gone, c] = [ulid(), ulid(), ulid()];
    expect((await objectForm(s).stageDumpPage(a, 0, [])).value).toEqual({ staged: true });
    await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s)), (_i, state) => {
      state.storage.kv.put(STAGE_FENCE_KEY, { stageId: gone, fence: old });
    });
    const newer = await claimed(s);
    expect((await objectForm(s).stageDumpPage(c, 0, [], { transitionFence: newer })).failure?.message).toMatch(/in progress/);
    expect(await stageOf(s)).toBe(a);
  });

  it("never replaces the live claim's stage, nor one opened with no token, and refuses a superseded run's page", async () => {
    const { s } = await movedScope();
    const live = await claimed(s, 0);
    const [a, b, c] = [ulid(), ulid(), ulid()];
    expect((await objectForm(s).stageDumpPage(a, 0, [], { transitionFence: live })).value).toEqual({ staged: true });
    // The live claim's own token, and no token at all: the stage stays.
    for (const opts of [{ transitionFence: live }, {}]) {
      expect((await objectForm(s).stageDumpPage(b, 0, [], opts)).failure?.message).toMatch(/a different staged load is in progress/);
    }
    expect(await stageOf(s)).toBe(a);
    // Its lease lapses and a later claim replaces it; the superseded run's next page 0 is refused.
    const later = await claimed(s);
    expect((await objectForm(s).stageDumpPage(b, 0, [], { transitionFence: later })).value).toEqual({ staged: true });
    expect((await objectForm(s).stageDumpPage(c, 0, [], { transitionFence: live })).failure?.message).toBe(SUPERSEDED_TRANSITION_REFUSAL);
    expect(await stageOf(s)).toBe(b);
  });

  it('never replaces a stage opened with no token, or one whose load has begun, under a later claim', async () => {
    const { s } = await movedScope();
    const first = await claimed(s, 0);
    const [a, b, c] = [ulid(), ulid(), ulid()];
    expect((await objectForm(s).stageDumpPage(a, 0, [])).value).toEqual({ staged: true });
    const second = await claimed(s, 0);
    expect((await objectForm(s).stageDumpPage(b, 0, [], { transitionFence: second })).failure?.message).toMatch(/in progress/);
    expect(await stageOf(s)).toBe(a);
    expect(first).toBeLessThan(second);

    // A superseded run's stage whose load in pieces has begun is left to that load's own path.
    const s2 = (await movedScope()).s;
    const old = await claimed(s2, 0);
    expect((await objectForm(s2).stageDumpPage(b, 0, [], { transitionFence: old })).value).toEqual({ staged: true });
    await runInDurableObject(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s2)), (_i, state) => {
      state.storage.kv.put('substrat:staged-load', { stageId: b });
    });
    const newer = await claimed(s2);
    expect((await objectForm(s2).stageDumpPage(c, 0, [], { transitionFence: newer })).failure?.message).toMatch(/in progress/);
    expect(await stageOf(s2)).toBe(b);
  });
});
