/**
 * D-88 across a scope class move (`src/scope-facet-move.ts`): a lifecycle delivery is bookkeeping, so
 * it moves no write revision, and neither the seal's revision fence nor a later change batch sees one
 * that lands after the final batch. The dump carries the row (`settleLifecycleAfterLoad` keeps the
 * newer), so a delivery before the final batch goes with the copy. One after it has to be caught by
 * the check, which compares the two sides' lifecycle, or by the seal, fenced on the lifecycle the
 * check read. Otherwise the target serves on the older lifecycle, and the platform, which recorded
 * the source's acknowledgement, does not deliver it again.
 *
 * Decided by order, never by time: the delivery runs inside the move's own call at the named step.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { instant, principalId, scopeId, tenantId, type ScopeId, type ScopeLifecycle, type StoredScopeLifecycle, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { copyAndSeal, type FacetMoveSide } from '../src/scope-facet-move.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const routed = (() => {
  const h = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions, supervisedScope: e.SCOPE });
  for (const m of MODULES) h.registerModule(m);
  return h;
})();

interface LifecycleSide {
  setLifecycle(next: ScopeLifecycle, tenantId?: TenantId): Promise<unknown>;
  lifecycle(): Promise<StoredScopeLifecycle | null>;
}
const stubOf = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s));
const side = (ns: DurableObjectNamespace, s: ScopeId) => stubOf(ns, s) as unknown as FacetMoveSide;
const lifecycleSide = (ns: DurableObjectNamespace, s: ScopeId) => stubOf(ns, s) as unknown as LifecycleSide;

/** The directory's lifecycle at one revision: active, then the suspension delivered during the move. */
const ACTIVE: ScopeLifecycle = { scope: 'active', tenant: 'active', at: instant.parse('2026-12-01T00:00:00.000Z'), revision: { epoch: 0, scope: 1, tenant: 1 } };
const SUSPENDED: ScopeLifecycle = { scope: 'suspended', tenant: 'active', at: instant.parse('2026-12-02T00:00:00.000Z'), revision: { epoch: 0, scope: 2, tenant: 1 } };

/** Where in the move the delivery lands: after the final change batch is read, or after the check. */
type When = 'after the final batch' | 'after the check';

/**
 * `from`, with the suspension delivered to the scope's live store once, at `when`: right after the
 * source answered its final change batch, or as the move reads the source's unfinished work, which
 * comes after the check and before the seal.
 */
function delivering(from: FacetMoveSide, deliver: () => Promise<unknown>, when: When): FacetMoveSide {
  let done = false;
  const once = async () => {
    if (done) return;
    done = true;
    await deliver();
  };
  return new Proxy(from, {
    get: (target, name: keyof FacetMoveSide) => async (...args: unknown[]) => {
      if (name === 'scopeWorkState' && when === 'after the check') await once();
      const out = await (target[name] as (...a: unknown[]) => unknown)(...args);
      if (name === 'exportDumpChanges' && when === 'after the final batch' && (out as { value?: { final?: boolean } }).value?.final) await once();
      return out;
    },
  });
}

/** An object-form scope with a lifecycle already delivered, so the suspension replaces a row and adds none. */
async function scope() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'a' });
  await lifecycleSide(e.OBJECT_SCOPE, s).setLifecycle(ACTIVE, t);
  return { t, s };
}

const points: When[] = ['after the final batch', 'after the check'];

describe('a lifecycle delivered during a scope class move goes with it (D-88, Track B)', () => {
  it.each(points)('forward: a suspension delivered %s is what the facet holds once sealed', async (when) => {
    const { t, s } = await scope();
    const from = delivering(side(e.OBJECT_SCOPE, s), () => lifecycleSide(e.OBJECT_SCOPE, s).setLifecycle(SUSPENDED, t), when);
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.SCOPE, s), toClass: 'supervised' });
    expect(await lifecycleSide(e.SCOPE, s).lifecycle()).toMatchObject({ scope: 'suspended', revision: SUSPENDED.revision });
    // After a drained round, the round after it carries it; after the check, the attempt copies again.
    expect(sealed.attempt).toBe(when === 'after the final batch' ? 1 : 2);
  });

  it.each(points)('back: a suspension delivered to the facet %s is what the object form holds once sealed', async (when) => {
    const { t, s } = await scope();
    await routed.moveScopeIntoFacetLocal(s);
    expect(await lifecycleSide(e.SCOPE, s).lifecycle()).toMatchObject({ scope: 'active' });
    // A rollback under its claim, as the platform's runs one.
    const objectForm = stubOf(e.OBJECT_SCOPE, s) as unknown as {
      claimScopeTransition(id: string, to: 'object', ttlMs?: number): Promise<{ claimed: true; fence: number } | { refused: string }>;
    };
    const claimed = await objectForm.claimScopeTransition(ulid(), 'object');
    if (!('claimed' in claimed)) throw new Error(`the rollback was not claimed (${claimed.refused})`);
    const from = delivering(side(e.SCOPE, s), () => lifecycleSide(e.SCOPE, s).setLifecycle(SUSPENDED, t), when);
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.OBJECT_SCOPE, s), toClass: 'object', fence: claimed.fence });
    expect(await lifecycleSide(e.OBJECT_SCOPE, s).lifecycle()).toMatchObject({ scope: 'suspended', revision: SUSPENDED.revision });
    expect(sealed.attempt).toBe(when === 'after the final batch' ? 1 : 2);
  });
});
