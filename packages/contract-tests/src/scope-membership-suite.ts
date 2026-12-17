import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MEMBERSHIP_ROLES_CHANGED,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { permMod } from './modules.js';

const PERM_USE = permissionKey.parse('perm:use');
const PERM_READ = permissionKey.parse('perm:read');

/**
 * K-82: at a scope whose roles are its own, every door that gives or takes a person's scope role
 * records, in its own task, one `membership.roles-changed` event on the person's `membership`
 * entity. Its id is the person's position, and a take raises their removal fence to it, so the
 * event is what a later add's request is ordered against. A refused write records nothing; a take
 * that found nothing held is recorded all the same, since it raises the fence. A host that does not
 * declare its roles its own records nothing, exactly as before.
 *
 * `makeFixture({ ownRoles })` builds a host whose scopes do (`true`) or do not (`false`) declare
 * their roles their own: `SqliteScopeHostOptions.ownRoles`, or a scope class defined with
 * `defineScopeDO`'s `ownRoles`.
 */
export function scopeMembershipContractSuite(
  adapterName: string,
  makeFixture: (options: { ownRoles: boolean }) => Promise<ScopeHostFixture>,
): void {
  const staff = platformActorId.parse(ulid());

  /** One tenant, one scope, two roles, and alice holding the wider one tenant-wide. */
  const world = (ownRoles: boolean) => {
    const w = {
      fixture: undefined as unknown as ScopeHostFixture,
      host: undefined as unknown as ScopeHost,
      t: tenantId.parse(ulid()),
      s: scopeId.parse(ulid()),
      alice: principalId.parse(ulid()),
      bob: principalId.parse(ulid()), // holds nothing, so may confer nothing
    };
    beforeAll(async () => {
      w.fixture = await makeFixture({ ownRoles });
      w.host = w.fixture.host;
      w.host.registerModule(permMod);
      const { host, t, s } = w;
      await host.admin.createTenant(staff, { id: t, slug: `own-roles-${t.toLowerCase()}`, name: 'Own roles' });
      await host.admin.grantEntitlement(staff, t, 'perm');
      await host.admin.defineRole(staff, t, { key: 'admin', permissions: [PERM_USE, PERM_READ], source: 'vertical' });
      await host.admin.defineRole(staff, t, { key: 'tech', permissions: [PERM_READ], source: 'vertical' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'perm-vertical' });
      await host.admin.activateScope(staff, t, s);
      await host.admin.assignRole(staff, { principalId: w.alice, roleKey: 'admin', node: { tenantId: t, scopeId: null } });
    });
    afterAll(async () => {
      await w.fixture?.cleanup();
    });
    /** The person's recorded membership writes, oldest first, as their payloads say. */
    const recorded = async (who: PrincipalId) => {
      const page = await w.host.admin.entityHistory(staff, w.t, w.s, { entityType: 'membership', entityId: who });
      const entries = page.entries.filter((e) => e.type === MEMBERSHIP_ROLES_CHANGED);
      return { ids: entries.map((e) => e.id), writes: entries.map((e) => e.payload) };
    };
    return { w, recorded };
  };

  describe(`a scope whose roles are its own records every role door's write (K-82): ${adapterName}`, () => {
    const { w, recorded } = world(true);

    it('records one event per write, through every door, a take marked as one whether or not it took anything', async () => {
      const { host, t, s, alice, bob } = w;
      const dan = principalId.parse(ulid());
      const node = { tenantId: t, scopeId: s };
      expect((await host.assignScopeRoleBounded(t, s, alice, dan, 'tech')).covered).toBe(true);
      // Refused by the bound: nothing written, so nothing recorded.
      expect((await host.assignScopeRoleBounded(t, s, bob, dan, 'admin')).covered).toBe(false);
      await host.changeScopeRoleBounded(t, s, alice, dan, 'tech', 'admin');
      expect((await host.revokeScopeRolesBounded(t, s, alice, dan)).revoked).toEqual(['admin']);
      expect((await host.revokeScopeRolesBounded(t, s, alice, dan)).revoked).toEqual([]);
      await host.admin.assignRole(staff, { principalId: dan, roleKey: 'tech', node });
      await host.admin.unassignRole(staff, { principalId: dan, roleKey: 'tech', node });
      await host.admin.unassignRole(staff, { principalId: dan, roleKey: 'tech', node });

      const { ids, writes } = await recorded(dan);
      const write = (door: string, granted: string[], revoked: string[], take: boolean) => ({ principal: dan, door, granted, revoked, take });
      expect(writes).toEqual([
        write('assignScopeRoleBounded', ['tech'], [], false),
        write('changeScopeRoleBounded', ['admin'], ['tech'], true),
        write('revokeScopeRolesBounded', [], ['admin'], true),
        write('revokeScopeRolesBounded', [], [], true),
        write('assignRole', ['tech'], [], false),
        write('unassignRole', [], ['tech'], true),
        write('unassignRole', [], [], true),
      ]);
      // Positions from the scope's own floored mint: strictly increasing, in the order written.
      expect(ids).toEqual([...ids].sort());
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("keeps an attributed view's person and cause on every bounded door's admin row (K-82 Q2)", async () => {
      const { host, t, s, alice } = w;
      const erin = principalId.parse(ulid());
      const onBehalfOf = { principal: alice, tenantId: t };
      const causedBy = ulid();
      const view = host.attributed!(onBehalfOf, { causedBy });
      expect((await view.assignScopeRoleBounded(t, s, alice, erin, 'tech')).covered).toBe(true);
      await view.changeScopeRoleBounded(t, s, alice, erin, 'tech', 'admin');
      expect((await view.revokeScopeRolesBounded(t, s, alice, erin)).revoked).toEqual(['admin']);

      const table = (await host.admin.exportScope(staff, t, s)).tables.find((x) => x.name === '_substrat_scope_admin_log')!;
      const col = (row: readonly unknown[], name: string) => row[table.columns.indexOf(name)];
      const rows = table.rows.filter((r) => col(r, 'principal') === erin);
      expect(rows.map((r) => [col(r, 'action'), col(r, 'role_key')])).toEqual([
        ['role.granted', 'tech'],
        ['role.granted', 'admin'],
        ['role.revoked', 'tech'],
        ['role.revoked', 'admin'],
      ]);
      for (const r of rows) {
        expect(col(r, 'actor')).toBe(alice);
        expect(JSON.parse(col(r, 'on_behalf_of') as string)).toEqual(onBehalfOf);
        expect(col(r, 'caused_by')).toBe(causedBy);
      }
    });
  });

  describe(`a scope whose roles are not its own records nothing: ${adapterName}`, () => {
    const { w, recorded } = world(false);

    it('writes the role through the same doors and leaves no membership event', async () => {
      const { host, t, s, alice } = w;
      const dan = principalId.parse(ulid());
      expect((await host.assignScopeRoleBounded(t, s, alice, dan, 'tech')).covered).toBe(true);
      await host.admin.unassignRole(staff, { principalId: dan, roleKey: 'tech', node: { tenantId: t, scopeId: s } });
      expect((await recorded(dan)).writes).toEqual([]);
    });
  });
}
