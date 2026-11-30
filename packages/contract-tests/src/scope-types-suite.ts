/**
 * Contract suite for scope types on a host (#2993, K-64): a scope runs only the modules its type
 * names, and its type is fixed when it is provisioned.
 *
 * `scopeTypesContractSuite` takes a host given `SCOPE_TYPE_PERMISSIONS` with `SCOPE_TYPE_MODULES`
 * registered. `untypedScopeTypeContractSuite` takes any host that declares no types, which is every
 * host today, and holds that it still takes `home` and refuses any other type.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { SCOPE_TYPE_CLINIC_MODULE_ID, SCOPE_TYPE_RECORD_MODULE_ID } from './scope-types-module.js';

const staff = platformActorId.parse(ulid());
const someone = principalId.parse(ulid());

async function tenantOn(host: ScopeHost): Promise<TenantId> {
  const t = tenantId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `st-${t.toLowerCase()}`, name: 'Scope types' });
  for (const key of ['scope-types', 'scope-type-clinic', 'scope-type-record']) await host.admin.grantEntitlement(staff, t, key);
  return t;
}

async function provisioned(host: ScopeHost, t: TenantId, type?: string): Promise<ScopeId> {
  const s = scopeId.parse(ulid());
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'scope-types', ...(type ? { scopeType: type } : {}) });
  await host.admin.activateScope(staff, t, s);
  return s;
}

const modulesApplied = async (host: ScopeHost, t: TenantId, s: ScopeId) =>
  [...new Set((await host.admin.scopeAppliedMigrations(staff, t, s)).map((m) => m.moduleId))].filter((id) => id.startsWith('@test/scope-type-')).sort();

/**
 * A host given `SCOPE_TYPE_PERMISSIONS`: each scope runs its type's modules, and its type stays.
 * `makeFixture` returns that host with `SCOPE_TYPE_MODULES` registered.
 */
export function scopeTypesContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`scope types (#2993): ${adapterName}`, () => {
    const state = {} as { fixture: ScopeHostFixture; host: ScopeHost; t: TenantId; home: ScopeId; record: ScopeId };
    beforeAll(async () => {
      state.fixture = await makeFixture();
      state.host = state.fixture.host;
      state.t = await tenantOn(state.host);
      state.home = await provisioned(state.host, state.t);
      state.record = await provisioned(state.host, state.t, 'record');
    });
    afterAll(async () => {
      await state.fixture.cleanup();
    });

    it("migrates each scope with its own type's modules only, so it carries no other type's tables", async () => {
      await state.host.getScope(someone, state.t, state.home);
      await state.host.getScope(someone, state.t, state.record);
      expect(await modulesApplied(state.host, state.t, state.home)).toEqual([SCOPE_TYPE_CLINIC_MODULE_ID]);
      expect(await modulesApplied(state.host, state.t, state.record)).toEqual([SCOPE_TYPE_RECORD_MODULE_ID]);
    });

    it("runs a type's own operation, and answers another type's as unknown", async () => {
      const home = await state.host.getScope(someone, state.t, state.home);
      const record = await state.host.getScope(someone, state.t, state.record);
      await expect(home.invoke('scope-type/book', { id: 'b1' })).resolves.toEqual({ id: 'b1' });
      await expect(record.invoke('scope-type/note', { id: 'n1' })).resolves.toEqual({ id: 'n1' });
      await expect(home.invoke('scope-type/note', { id: 'n2' })).rejects.toMatchObject({ code: 'not_found' });
      await expect(record.invoke('scope-type/book', { id: 'b2' })).rejects.toMatchObject({ code: 'not_found' });
    });

    it('fixes the type at provisioning: a re-provision may restate it or name none, never another', async () => {
      const again = (scope: ScopeId, scopeType?: string) =>
        state.host.provisionScope(staff, { tenantId: state.t, scopeId: scope, vertical: 'scope-types', ...(scopeType ? { scopeType } : {}) });
      await expect(again(state.record, 'home')).rejects.toMatchObject({ code: 'conflict' });
      await expect(again(state.home, 'record')).rejects.toMatchObject({ code: 'conflict' });
      await expect(again(state.record, 'record')).resolves.toBeUndefined();
      await expect(again(state.record)).resolves.toBeUndefined();
      expect(await modulesApplied(state.host, state.t, state.record)).toEqual([SCOPE_TYPE_RECORD_MODULE_ID]);
    });

    it('refuses a type the host does not declare, and records nothing', async () => {
      const s = scopeId.parse(ulid());
      await expect(
        state.host.provisionScope(staff, { tenantId: state.t, scopeId: s, vertical: 'scope-types', scopeType: 'visit' }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
      const listed = await state.host.admin.listScopes(staff, { tenantId: state.t });
      expect(listed.map((x) => x.id)).not.toContain(s);
    });
  });
}

/** Any host that declares no scope types: a scope is `home`, as every scope was, and nothing else. */
export function untypedScopeTypeContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`scope types on a host that declares none (#2993): ${adapterName}`, () => {
    const state = {} as { fixture: ScopeHostFixture; host: ScopeHost; t: TenantId };
    beforeAll(async () => {
      state.fixture = await makeFixture();
      state.host = state.fixture.host;
      state.t = await tenantOn(state.host);
    });
    afterAll(async () => {
      await state.fixture.cleanup();
    });

    it("takes 'home', the one type it has, and refuses any other before recording anything", async () => {
      await expect(provisioned(state.host, state.t, 'home')).resolves.toEqual(expect.any(String));
      const s = scopeId.parse(ulid());
      await expect(
        state.host.provisionScope(staff, { tenantId: state.t, scopeId: s, vertical: 'scope-types', scopeType: 'record' }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
      const listed = await state.host.admin.listScopes(staff, { tenantId: state.t });
      expect(listed.map((x) => x.id)).not.toContain(s);
    });
  });
}
