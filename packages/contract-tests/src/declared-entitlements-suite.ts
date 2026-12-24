import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { permissionKey, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { permMod, testMod } from './modules.js';

const PERM_USE = permissionKey.parse('perm:use');

/**
 * #1343 phase 2b: the entitlements a declared-entitlements fixture's host (and, on Cloudflare, its
 * scope class) declares. `perm` is `permMod`'s key; `testMod`'s `testmod` is deliberately left out.
 */
export const DECLARED_ENTITLEMENTS_FIXTURE: readonly string[] = ['perm'];

/** A fixture whose host answers the entitlement gate from `DECLARED_ENTITLEMENTS_FIXTURE` while its switch is on. */
export interface DeclaredEntitlementsFixture extends ScopeHostFixture {
  /** Turn the declared entitlements on or off, as a deployed switch does. */
  setDeclared(on: boolean): void;
}

/** Whether `call` was refused by the §4.3 entitlement gate (any other outcome, success or not, is `false`). */
async function refusedByEntitlement(call: () => Promise<unknown>): Promise<boolean> {
  try {
    await call();
    return false;
  } catch (e) {
    return /operation not entitled/.test((e as Error).message);
  }
}

/**
 * #1343 phase 2b (K-82): a host may hold its entitlements as a constant of its code
 * (`declaredEntitlements`) instead of reading stored grants, behind a switch. Fail closed both ways:
 * while on, a declared key is held though no grant is stored, and a key the set does not name is NOT
 * held though a grant is stored; off, the stored grants decide again, with nothing to copy back.
 *
 * The tenant stores a grant of `testmod` and none of `perm`, the opposite of the declared set, so
 * every answer shows which source was read.
 */
export function declaredEntitlementsContractSuite(
  adapterName: string,
  makeFixture: (options: { declared: boolean }) => Promise<DeclaredEntitlementsFixture>,
): void {
  const staff = platformActorId.parse(ulid());

  describe(`a host holding declared entitlements (#1343 2b): ${adapterName}`, () => {
    const w = {
      fixture: undefined as unknown as DeclaredEntitlementsFixture,
      host: undefined as unknown as ScopeHost,
      t: tenantId.parse(ulid()),
      s: scopeId.parse(ulid()),
      alice: principalId.parse(ulid()),
    };
    beforeAll(async () => {
      w.fixture = await makeFixture({ declared: true });
      w.host = w.fixture.host;
      w.host.registerModule(testMod);
      w.host.registerModule(permMod);
      const { host, t, s } = w;
      await host.admin.createTenant(staff, { id: t, slug: `declared-ent-${t.toLowerCase()}`, name: 'Declared entitlements' });
      await host.admin.grantEntitlement(staff, t, 'testmod');
      await host.admin.defineRole(staff, t, { key: 'admin', permissions: [PERM_USE], source: 'vertical' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'perm-vertical' });
      await host.admin.activateScope(staff, t, s);
      await host.admin.assignRole(staff, { principalId: w.alice, roleKey: 'admin', node: { tenantId: t, scopeId: s } });
    });
    afterAll(async () => {
      w.fixture?.setDeclared(false);
      await w.fixture?.cleanup();
    });
    const declaredRefused = async () =>
      refusedByEntitlement(async () => (await w.host.getScope(w.alice, w.t, w.s)).invoke('perm/probe', { permission: PERM_USE }));
    const undeclaredRefused = async () =>
      refusedByEntitlement(async () => (await w.host.getScope(w.alice, w.t, w.s)).invoke('testmod/add', { id: ulid(), box: 'b' }));

    it('admits a declared key with no stored grant, refuses an undeclared one with a stored grant, and reads the stored grants once switched off', async () => {
      try {
        expect([await declaredRefused(), await undeclaredRefused()]).toEqual([false, true]);
        w.fixture.setDeclared(false);
        expect([await declaredRefused(), await undeclaredRefused()]).toEqual([true, false]);
        // On again: nothing was written either way, so the declared set decides again at once.
        w.fixture.setDeclared(true);
        expect([await declaredRefused(), await undeclaredRefused()]).toEqual([false, true]);
      } finally {
        w.fixture.setDeclared(true);
      }
    });

    it('is not widened by a stored grant, nor narrowed by a stored revoke, while on', async () => {
      await w.host.admin.grantEntitlement(staff, w.t, 'perm');
      await w.host.admin.revokeEntitlement(staff, w.t, 'perm');
      await w.host.admin.revokeEntitlement(staff, w.t, 'testmod');
      await w.host.admin.grantEntitlement(staff, w.t, 'testmod');
      expect([await declaredRefused(), await undeclaredRefused()]).toEqual([false, true]);
    });
  });
}
