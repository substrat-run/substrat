import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { permissionKey, platformActorId, principalId, scopeId, tenantId, type PrincipalId, type RoleDefinition } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { permMod } from './modules.js';

const PERM_USE = permissionKey.parse('perm:use');
const PERM_READ = permissionKey.parse('perm:read');

/**
 * #1343 phase 2b: the role definitions a declared-roles fixture's scope class reads. The same two
 * roles the suite stores at the tenant, so a stored definition differs from these only where a test
 * changes it.
 */
export const DECLARED_ROLES_FIXTURE: readonly RoleDefinition[] = [
  { key: 'admin', permissions: [PERM_USE, PERM_READ], source: 'vertical' },
  { key: 'tech', permissions: [PERM_READ], source: 'vertical' },
];

/** A fixture whose scopes read `DECLARED_ROLES_FIXTURE` while their switch is on. */
export interface DeclaredRolesFixture extends ScopeHostFixture {
  /** Turn the declared definitions on or off for the scopes of this fixture, as a deployed switch does. */
  setDeclared(on: boolean): void;
}

/**
 * #1343 phase 2b (K-82): a scope whose roles are its own may read its role DEFINITIONS from the
 * host's code (`declaredRoles`) instead of the tenant's stored ones, behind a switch. Only the
 * definitions move: which person holds a role is read where it was, so a removal takes effect at once
 * with the switch on, with it off, with a concurrent write beside it, and after the switch goes off
 * again. A role door's bound reads the definition the check reads.
 *
 * `makeFixture({ declared })` builds a host whose scopes' roles are their own and whose scope class
 * declares `DECLARED_ROLES_FIXTURE`, with the switch starting on (`true`) or off (`false`).
 */
export function declaredRolesContractSuite(
  adapterName: string,
  makeFixture: (options: { declared: boolean }) => Promise<DeclaredRolesFixture>,
): void {
  const staff = platformActorId.parse(ulid());

  const world = (declared: boolean) => {
    const w = {
      fixture: undefined as unknown as DeclaredRolesFixture,
      host: undefined as unknown as ScopeHost,
      t: tenantId.parse(ulid()),
      s: scopeId.parse(ulid()),
      alice: principalId.parse(ulid()),
    };
    beforeAll(async () => {
      w.fixture = await makeFixture({ declared });
      w.host = w.fixture.host;
      w.host.registerModule(permMod);
      const { host, t, s } = w;
      await host.admin.createTenant(staff, { id: t, slug: `declared-roles-${t.toLowerCase()}`, name: 'Declared roles' });
      await host.admin.grantEntitlement(staff, t, 'perm');
      for (const role of DECLARED_ROLES_FIXTURE) await host.admin.defineRole(staff, t, role);
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'perm-vertical' });
      await host.admin.activateScope(staff, t, s);
      await host.admin.assignRole(staff, { principalId: w.alice, roleKey: 'admin', node: { tenantId: t, scopeId: s } });
    });
    afterAll(async () => {
      await w.fixture?.cleanup();
    });
    const holds = async (who: PrincipalId, permission = PERM_USE) =>
      ((await (await w.host.getScope(who, w.t, w.s)).invoke('perm/probe', { permission })) as { allowed: boolean }).allowed;
    /** A person seated in `role` at the scope through the person door, as a member would be. */
    const seat = async (role: string) => {
      const who = principalId.parse(ulid());
      expect((await w.host.assignScopeRoleBounded(w.t, w.s, w.alice, who, role)).covered).toBe(true);
      return who;
    };
    const restore = async () => {
      for (const role of DECLARED_ROLES_FIXTURE) await w.host.admin.defineRole(staff, w.t, role);
    };
    return { w, holds, seat, restore };
  };

  describe(`a scope reading declared role definitions (#1343 2b): ${adapterName}`, () => {
    const { w, holds, seat, restore } = world(true);

    it('reads the declared definition, whatever the stored one is changed to, and the stored one once switched off', async () => {
      const dan = await seat('tech');
      await w.host.admin.defineRole(staff, w.t, { key: 'tech', permissions: [PERM_USE, PERM_READ], source: 'vertical' });
      expect(await holds(dan)).toBe(false);
      expect(await holds(dan, PERM_READ)).toBe(true);
      // A role door's bound reads the same definition: holding the declared `tech`, dan cannot confer `admin`.
      const [ed, fay] = [principalId.parse(ulid()), principalId.parse(ulid())];
      expect((await w.host.assignScopeRoleBounded(w.t, w.s, dan, ed, 'admin')).covered).toBe(false);
      w.fixture.setDeclared(false);
      try {
        expect(await holds(dan)).toBe(true);
        expect((await w.host.assignScopeRoleBounded(w.t, w.s, dan, fay, 'admin')).covered).toBe(true);
      } finally {
        w.fixture.setDeclared(true);
        await restore();
      }
    });

    it('takes a removed member\'s access at once, beside two concurrent writes, and keeps it taken once switched off', async () => {
      const [carl, erin] = [await seat('admin'), principalId.parse(ulid())];
      expect(await holds(carl)).toBe(true);
      // The removal races a widening of the stored definition of the role it takes and a seat for someone else.
      const [removal] = await Promise.all([
        w.host.revokeScopeRolesBounded(w.t, w.s, w.alice, carl),
        w.host.admin.defineRole(staff, w.t, { key: 'tech', permissions: [PERM_USE, PERM_READ], source: 'vertical' }),
        w.host.assignScopeRoleBounded(w.t, w.s, w.alice, erin, 'tech'),
      ]);
      expect(removal.revoked).toEqual(['admin']);
      try {
        expect([await holds(carl), await holds(carl, PERM_READ)]).toEqual([false, false]);
        expect([await holds(erin), await holds(erin, PERM_READ)]).toEqual([false, true]);
        w.fixture.setDeclared(false);
        expect([await holds(carl), await holds(carl, PERM_READ)]).toEqual([false, false]);
        // Off, the stored (widened) definition is read again, which is how the switch is seen to be off.
        expect(await holds(erin)).toBe(true);
        w.fixture.setDeclared(true);
        expect([await holds(carl), await holds(carl, PERM_READ)]).toEqual([false, false]);
      } finally {
        w.fixture.setDeclared(true);
        await restore();
      }
    });
  });

  describe(`a scope whose declared role definitions are switched off (#1343 2b): ${adapterName}`, () => {
    const { w, holds, seat, restore } = world(false);

    it('reads the stored definition, and takes a removed member\'s access at once beside two concurrent writes', async () => {
      const dan = await seat('tech');
      await w.host.admin.defineRole(staff, w.t, { key: 'tech', permissions: [PERM_USE, PERM_READ], source: 'vertical' });
      expect(await holds(dan)).toBe(true);
      await restore();

      const [carl, erin] = [await seat('admin'), principalId.parse(ulid())];
      expect(await holds(carl)).toBe(true);
      const [removal] = await Promise.all([
        w.host.revokeScopeRolesBounded(w.t, w.s, w.alice, carl),
        w.host.admin.defineRole(staff, w.t, { key: 'admin', permissions: [PERM_USE, PERM_READ], source: 'vertical' }),
        w.host.assignScopeRoleBounded(w.t, w.s, w.alice, erin, 'tech'),
      ]);
      expect(removal.revoked).toEqual(['admin']);
      expect([await holds(carl), await holds(carl, PERM_READ)]).toEqual([false, false]);
      expect(await holds(erin, PERM_READ)).toBe(true);
      // Switched on after the removal, nothing comes back either.
      w.fixture.setDeclared(true);
      try {
        expect([await holds(carl), await holds(carl, PERM_READ)]).toEqual([false, false]);
      } finally {
        w.fixture.setDeclared(false);
      }
    });
  });
}
