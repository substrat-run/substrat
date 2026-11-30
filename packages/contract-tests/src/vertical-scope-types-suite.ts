import { describe, it, expect } from 'vitest';
import { errorCodeOf, platformActorId, scopeId, tenantId, type PermissionRegistryScopeType } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { DirectoryAuditFixture } from './directory-audit-suite.js';
import { heldMigrations } from './held-migrations.js';

/**
 * #2993 part 4: a module-less coordinator, which registers none of a vertical's modules, judges a
 * provision of the vertical's scope by the types the vertical's deployed version declares in its
 * manifest, and records the type. A promote that would leave a type some scope holds undeclared is
 * refused, whatever is acknowledged. `makeFixture` is a directory host that declares no types.
 */

const type = (name: string, modules: string[], children: string[] = []): PermissionRegistryScopeType => ({
  name,
  modules,
  roles: [],
  stores: [],
  children,
  accepts: [name === 'home' ? 'direct' : 'parent'],
});
const TYPED = [type('home', ['@test/clinic'], ['record']), type('record', ['@test/record'])];

export function verticalScopeTypesContractSuite(adapterName: string, makeFixture: () => Promise<DirectoryAuditFixture>): void {
  describe(`scope types of a pushed vertical, on a module-less coordinator (#2993 part 4): ${adapterName}`, () => {
    it("provisions a vertical's typed scope by its prod version's types, and refuses a promote that drops a type a scope holds", async () => {
      const fixture = await makeFixture();
      const { host } = fixture;
      const staff = platformActorId.parse(ulid());
      const slug = `typed-${ulid().toLowerCase()}`;
      try {
        await host.admin.registerVertical(staff, { slug, name: 'Typed', source: 'builtin' });
        const release = async (scopeTypes?: PermissionRegistryScopeType[]) => {
          const id = ulid();
          await host.admin.publishVersion(staff, {
            id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', deploymentRef: null,
            ...(await heldMigrations('g', { registry: { permissions: [], roles: [], entityGrants: [], ...(scopeTypes ? { scopeTypes } : {}) } })),
          });
          await host.admin.admitVersion(staff, id);
          return id;
        };
        const prod = async () => (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
        const t = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: t, slug: `ty-${t.toLowerCase()}`, name: 'Typed' });
        await host.admin.grantEntitlement(staff, t, slug);
        const provision = (scopeType: string) =>
          host.provisionScope(staff, { tenantId: t, scopeId: scopeId.parse(ulid()), vertical: slug, scopeType });

        const typed = await release(TYPED);
        const untyped = await release();
        // Nothing promoted: the vertical has no deployed version, so it has only 'home'.
        await expect(provision('record')).rejects.toSatisfy((e) => errorCodeOf(e) === 'validation_failed');
        // No scope holds a type yet, so a version declaring none promotes as any version does, and
        // the coordinator then judges by it.
        await host.admin.promoteVersion(staff, slug, 'prod', typed);
        await host.admin.promoteVersion(staff, slug, 'prod', untyped);
        await expect(provision('record')).rejects.toSatisfy((e) => errorCodeOf(e) === 'validation_failed');

        await host.admin.promoteVersion(staff, slug, 'prod', typed);
        // #2995: a type other than home is provisioned as a child, judged by the same declared types.
        const home = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: home, vertical: slug });
        await host.admin.activateScope(staff, t, home);
        await expect(provision('record')).rejects.toSatisfy((e) => errorCodeOf(e) === 'validation_failed' && /no parent/.test((e as Error).message));
        const record = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t, scopeId: record, vertical: slug, scopeType: 'record', parentScopeId: home });
        expect(await host.admin.getScopeRecord(staff, t, record)).toMatchObject({ scopeType: 'record', parentScopeId: home });
        await expect(provision('clinic')).rejects.toSatisfy((e) => errorCodeOf(e) === 'validation_failed');

        // A scope now holds 'record': a version that does not declare it is refused, acknowledged or not.
        const refused = host.admin.promoteVersion(staff, slug, 'prod', untyped, { permissionChange: true, migrationChange: true });
        await expect(refused).rejects.toSatisfy((e) => errorCodeOf(e) === 'precondition_failed' && /scope type 'record'/.test((e as Error).message));
        expect(await prod()).toBe(typed);
        // One that keeps it promotes.
        const kept = await release([type('home', ['@test/clinic', '@test/notes'], ['record']), type('record', ['@test/record'])]);
        await host.admin.promoteVersion(staff, slug, 'prod', kept);
        expect(await prod()).toBe(kept);
      } finally {
        await fixture.cleanup();
      }
    });
  });
}
