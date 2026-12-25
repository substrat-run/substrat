/**
 * Contract suite for scope types on a host (#2993, K-64): a scope runs only the modules its type
 * names, and its type is fixed when it is provisioned.
 *
 * `scopeTypesContractSuite` takes a host given `SCOPE_TYPE_PERMISSIONS` with `SCOPE_TYPE_MODULES`
 * registered. `untypedScopeTypeContractSuite` takes any host that declares no types, which is every
 * host today, and holds that it still takes `home` and refuses any other type.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { permissionKey, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ROLE_NOT_ON_SCOPE_TYPE, ulid, type ScopeHost, type ScopeStub } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import {
  SCOPE_TYPE_CLINIC_MODULE_ID,
  SCOPE_TYPE_CLINIC_ROLE,
  SCOPE_TYPE_RECORD_JOB,
  SCOPE_TYPE_RECORD_MODULE_ID,
  SCOPE_TYPE_RECORD_ROLE,
} from './scope-types-module.js';

const staff = platformActorId.parse(ulid());
const someone = principalId.parse(ulid());

async function tenantOn(host: ScopeHost): Promise<TenantId> {
  const t = tenantId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `st-${t.toLowerCase()}`, name: 'Scope types' });
  for (const key of ['scope-types', 'scope-type-clinic', 'scope-type-record']) await host.admin.grantEntitlement(staff, t, key);
  return t;
}

async function provisioned(host: ScopeHost, t: TenantId, type?: string, parent?: ScopeId): Promise<ScopeId> {
  const s = scopeId.parse(ulid());
  await host.provisionScope(staff, {
    tenantId: t,
    scopeId: s,
    vertical: 'scope-types',
    ...(type ? { scopeType: type } : {}),
    ...(parent ? { parentScopeId: parent } : {}),
  });
  await host.admin.activateScope(staff, t, s);
  return s;
}

/** The host's `scopeTypeHasRole` (#2993): not on `ScopeHost`, which a vertical's door asks it through. */
const typeHasRole = (host: ScopeHost) => (scope: ScopeId, role: string) =>
  (host as unknown as { scopeTypeHasRole(scope: ScopeId, role: string): Promise<boolean> }).scopeTypeHasRole(scope, role);

const modulesApplied = async (host: ScopeHost, t: TenantId, s: ScopeId) =>
  [...new Set((await host.admin.scopeAppliedMigrations(staff, t, s)).map((m) => m.moduleId))].filter((id) => id.startsWith('@test/scope-type-')).sort();

/**
 * A host given `SCOPE_TYPE_PERMISSIONS`: each scope runs its type's modules, and its type stays.
 * `makeFixture` returns that host with `SCOPE_TYPE_MODULES` registered. Since #2995 a `record` scope
 * is a child of a home scope, so the host must have `getChildScope`.
 */
export function scopeTypesContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`scope types (#2993): ${adapterName}`, () => {
    const state = {} as {
      fixture: ScopeHostFixture;
      host: ScopeHost;
      t: TenantId;
      home: ScopeId;
      record: ScopeId;
      open: (s: ScopeId) => Promise<ScopeStub>;
    };
    beforeAll(async () => {
      state.fixture = await makeFixture();
      state.host = state.fixture.host;
      state.t = await tenantOn(state.host);
      state.home = await provisioned(state.host, state.t);
      // #2995: a `record` scope is a child of a home scope, reached through its parent's door.
      state.record = await provisioned(state.host, state.t, 'record', state.home);
      state.open = (s) =>
        s === state.record
          ? state.host.getChildScope!({ parentScopeId: state.home, actor: { kind: 'person', principal: someone } }, state.t, s)
          : state.host.getScope(someone, state.t, s);
    });
    afterAll(async () => {
      await state.fixture.cleanup();
    });

    it("migrates each scope with its own type's modules only, so it carries no other type's tables", async () => {
      await state.open(state.home);
      await state.open(state.record);
      expect(await modulesApplied(state.host, state.t, state.home)).toEqual([SCOPE_TYPE_CLINIC_MODULE_ID]);
      expect(await modulesApplied(state.host, state.t, state.record)).toEqual([SCOPE_TYPE_RECORD_MODULE_ID]);
    });

    it("runs a type's own operation, and answers another type's as unknown", async () => {
      const home = await state.open(state.home);
      const record = await state.open(state.record);
      await expect(home.invoke('scope-type/book', { id: 'b1' })).resolves.toEqual({ id: 'b1' });
      await expect(record.invoke('scope-type/note', { id: 'n1' })).resolves.toEqual({ id: 'n1' });
      await expect(home.invoke('scope-type/note', { id: 'n2' })).rejects.toMatchObject({ code: 'not_found' });
      await expect(record.invoke('scope-type/book', { id: 'b2' })).rejects.toMatchObject({ code: 'not_found' });
    });

    it("refuses a start of another type's job as no job there, before its key is asked (D-85)", async () => {
      const home = await state.open(state.home);
      await expect(home.invoke('scope-type/start-job', { job: SCOPE_TYPE_RECORD_JOB })).rejects.toMatchObject({
        code: 'validation_failed',
        message: expect.stringMatching(/is not a job/),
      });
      expect(await state.host.jobRuns(state.t, state.home)).toEqual([]);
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

    it("records the type on the scope's record, and names none for a home scope", async () => {
      expect((await state.host.admin.getScopeRecord(staff, state.t, state.record))?.scopeType).toBe('record');
      expect(await state.host.admin.getScopeRecord(staff, state.t, state.home)).not.toHaveProperty('scopeType');
    });

    it("seats a role at a scope only when its type holds it; a role no type names is the door's own", async () => {
      // #2993 part 3: the clinic's role does not exist on a record, nor the record's on the clinic.
      for (const key of [SCOPE_TYPE_CLINIC_ROLE, SCOPE_TYPE_RECORD_ROLE, 'scope-type-custom']) {
        await state.host.admin.defineRole(staff, state.t, { key, permissions: [permissionKey.parse('perm:scope-type')], source: 'vertical' });
      }
      const seat = (scope: ScopeId, roleKey: string) =>
        state.host.admin.assignRole(staff, { principalId: principalId.parse(ulid()), roleKey, node: { tenantId: state.t, scopeId: scope } });
      // #4137: said as itself, so a platform retrying a reconcile can tell it cannot pass on a retry.
      const outsideType = { code: 'forbidden', extensions: { reason: ROLE_NOT_ON_SCOPE_TYPE } };
      await expect(seat(state.home, SCOPE_TYPE_RECORD_ROLE)).rejects.toMatchObject(outsideType);
      await expect(seat(state.record, SCOPE_TYPE_CLINIC_ROLE)).rejects.toMatchObject(outsideType);
      await expect(seat(state.home, SCOPE_TYPE_CLINIC_ROLE)).resolves.toBeUndefined();
      await expect(seat(state.record, SCOPE_TYPE_RECORD_ROLE)).resolves.toBeUndefined();
      await expect(seat(state.record, 'scope-type-custom')).resolves.toBeUndefined();
      // The person's door asks the same question.
      await expect(state.host.canAssign(state.t, state.record, someone, SCOPE_TYPE_CLINIC_ROLE)).rejects.toMatchObject({ code: 'forbidden' });
      // Asked without seating (a vertical's service accounts are seated only in the roles a scope has).
      const asked = [[state.home, SCOPE_TYPE_RECORD_ROLE], [state.record, SCOPE_TYPE_CLINIC_ROLE], [state.home, SCOPE_TYPE_CLINIC_ROLE], [state.record, 'scope-type-custom']] as const;
      expect(await Promise.all(asked.map(([scope, role]) => typeHasRole(state.host)(scope, role)))).toEqual([false, false, true, true]);
    });

    it("gives a copy its source's type, so the copy runs the modules its tables belong to", async () => {
      const copy = await state.host.snapshotScope(staff, state.t, state.record);
      expect((await state.host.admin.getScopeRecord(staff, state.t, copy))?.scopeType).toBe('record');
      const scope = await state.host.getScope(someone, state.t, copy);
      await expect(scope.invoke('scope-type/note', { id: 'n-copy' })).resolves.toEqual({ id: 'n-copy' });
      await expect(scope.invoke('scope-type/book', { id: 'b-copy' })).rejects.toMatchObject({ code: 'not_found' });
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
      const home = await provisioned(state.host, state.t, 'home');
      // An existing scope's record reads as it always did, and it re-provisions as it always did.
      expect(await state.host.admin.getScopeRecord(staff, state.t, home)).not.toHaveProperty('scopeType');
      await expect(
        state.host.provisionScope(staff, { tenantId: state.t, scopeId: home, vertical: 'scope-types' }),
      ).resolves.toBeUndefined();
      const s = scopeId.parse(ulid());
      await expect(
        state.host.provisionScope(staff, { tenantId: state.t, scopeId: s, vertical: 'scope-types', scopeType: 'record' }),
      ).rejects.toMatchObject({ code: 'validation_failed' });
      const listed = await state.host.admin.listScopes(staff, { tenantId: state.t });
      expect(listed.map((x) => x.id)).not.toContain(s);
      // Every role exists on every scope of a host with no types.
      expect(await typeHasRole(state.host)(home, 'scope-type-custom')).toBe(true);
    });
  });
}
