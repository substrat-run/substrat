import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  scopeId,
  tenantId,
  STUDIO_BUILDER_CONTRACT,
  type ModuleId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { ulid, type InvokeOptions } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import {
  PLATFORM_CONTRACT_APP_CONTRACT as APP_CONTRACT,
  PLATFORM_CONTRACT_MODULE_ID as MODULE_ID,
  platformContractMod,
} from './platform-contract-module.js';

/** The door both hosts carry beside the kernel's `ScopeHost`; vertical-host's interface names it. */
interface AnswersPlatformContracts {
  answerPlatformContractLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
    contract: string,
    operation: string,
    input?: unknown,
    options?: InvokeOptions,
  ): Promise<unknown>;
}

/**
 * D-94, against both adapters: a contract the PLATFORM calls (`PLATFORM_CALLED_CONTRACTS`) is answered
 * by the module that offers it, as that module's system principal, holding the keys the offer
 * seated at provision. An offer of any other contract seats nothing for the system principal and is
 * not answerable through this door: another app's contract runs only for a bound install.
 *
 * The fixture is `platformContractMod`, in the kit's module list so a Durable Object runs it.
 */
export function platformContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`a contract the platform calls (D-94): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const answer = (contract: string, operation: string, input: unknown) =>
      (fixture.host as unknown as AnswersPlatformContracts).answerPlatformContractLocal(t, s, contract, operation, input);
    const refusal = (p: Promise<unknown>) => p.then(() => 'answered', (e: unknown) => errorCodeOf(e));

    beforeAll(async () => {
      fixture = await makeFixture();
      fixture.host.registerModule(platformContractMod);
      await fixture.host.admin.createTenant(staff, { id: t, slug: 'platform-contract', name: 'Platform contract' });
      await fixture.host.admin.grantEntitlement(staff, t, 'platform-contract');
      await fixture.host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'platform-contract-vertical' });
      await fixture.host.admin.activateScope(staff, t, s);
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it("answers the offered operation as the offering module, with the key its offer seated", async () => {
      await expect(answer(STUDIO_BUILDER_CONTRACT, 'pc/may-build', { sub: 'builder' })).resolves.toEqual({ allowed: true });
      await expect(answer(STUDIO_BUILDER_CONTRACT, 'pc/may-build', { sub: 'visitor' })).resolves.toEqual({ allowed: false });
    });

    it('answers nothing the platform does not call or the offer does not name, and seats no app-contract key', async () => {
      expect(await refusal(answer(STUDIO_BUILDER_CONTRACT, 'pc/notes', {}))).toBe('conflict');
      expect(await refusal(answer(APP_CONTRACT, 'pc/notes', {}))).toBe('conflict');
      // The app contract's key is seated only for a bound install, never for the system principal.
      const system = await fixture.host.getSystemScope(MODULE_ID as ModuleId, t, s);
      expect(await refusal(system.invoke('pc/notes'))).toBe('permission_denied');
    });

    it("writes a studio admission to the holding tenant's admin log, and refuses a scope that is not its", async () => {
      const admission = { tenantId: t, scopeId: s, vertical: 'platform-contract-vertical', versionId: 'v-1', issuer: 'https://login.acme.test', sub: 'person-1' };
      await fixture.host.admin.admitStudioBuilder!(staff, admission);
      const rows = await fixture.host.admin.auditLog(staff, { action: ['admitStudioBuilder'], tenantId: t });
      expect(rows).toEqual([
        expect.objectContaining({
          tenantId: t,
          scopeId: s,
          vertical: admission.vertical,
          after: { vertical: admission.vertical, versionId: 'v-1', issuer: admission.issuer, sub: 'person-1' },
        }),
      ]);
      // K-70: the scope's own record of it, written with the row, which a reap reads instead of the log.
      expect(await fixture.host.admin.studioAdmission!(staff, t, s)).toEqual({ adminId: rows[0]!.id, at: rows[0]!.at });
      const elsewhere = { ...admission, scopeId: scopeId.parse(ulid()) };
      expect(await refusal(fixture.host.admin.admitStudioBuilder!(staff, elsewhere))).toBe('not_found');
      expect(await fixture.host.admin.studioAdmission!(staff, t, elsewhere.scopeId)).toBeNull();
      // #4379: the tenant's admitted scopes, which the studio's backfill asks before it calls a project removed.
      expect(await fixture.host.admin.studioAdmittedScopes!(staff, t, 20)).toEqual([s]);
      expect(await fixture.host.admin.studioAdmittedScopes!(staff, tenantId.parse(ulid()), 20)).toEqual([]);
    });

    it("writes a page of the studio's backfill of removed projects to the admin log, naming no tenant", async () => {
      const page = { dryRun: true, cursor: null, nextCursor: 'P2', judged: 2, removed: 1, listed: 1, unreadable: 0, already: 1, projectIds: ['P1'], alreadyIds: ['P0'], answered: true, askedIds: ['P1', 'P2'] };
      await fixture.host.admin.recordStudioRecordBackfill!(staff, page);
      const rows = await fixture.host.admin.auditLog(staff, { action: ['backfillStudioRemovedProjects'] });
      expect(rows).toEqual([expect.objectContaining({ actor: staff, tenantId: null, scopeId: null, after: page })]);
      await expect(fixture.host.admin.recordStudioRecordBackfill!(staff, { ...page, judged: -1 })).rejects.toThrow();
    });

    it("writes a studio removal mark staff dropped to the admin log, under the mark's team", async () => {
      await fixture.host.admin.recordStudioRemovalKept!(staff, { projectId: 'P1', tenantId: t, dropped: true, answered: true });
      await fixture.host.admin.recordStudioRemovalKept!(staff, { projectId: 'P9', tenantId: null, dropped: false, answered: false });
      const rows = await fixture.host.admin.auditLog(staff, { action: ['keepStudioRemovedProject'] });
      expect(rows.map((r) => ({ tenantId: r.tenantId, after: r.after }))).toEqual(
        expect.arrayContaining([
          { tenantId: t, after: { projectId: 'P1', dropped: true, answered: true } },
          { tenantId: null, after: { projectId: 'P9', dropped: false, answered: false } },
        ]),
      );
      expect(rows).toHaveLength(2);
    });

    it('writes a region pause and resume to the admin log as platform rows', async () => {
      await fixture.host.admin.recordRegionPause(staff, { regionId: 'west', paused: true, placedScopes: 2 });
      await fixture.host.admin.recordRegionPause(staff, { regionId: 'west', paused: false });
      const rows = await fixture.host.admin.auditLog(staff, { action: ['pauseRegion', 'resumeRegion'] });
      expect(rows.map((r) => [r.action, r.tenantId, r.after])).toEqual(
        expect.arrayContaining([['pauseRegion', null, { regionId: 'west', placedScopes: 2 }], ['resumeRegion', null, { regionId: 'west' }]]),
      );
      expect(rows).toHaveLength(2);
    });

    it("writes an install confirmed in the studio to the holding tenant's admin log, and refuses a scope that is not its", async () => {
      const after = { vertical: 'acme/store-plugin', versionId: 'v-1', issuer: 'https://login.acme.test', sub: 'person-1', installScopeId: scopeId.parse(ulid()), reviewDigest: 'a'.repeat(64) };
      await fixture.host.admin.confirmStudioInstall!(staff, { tenantId: t, scopeId: s, ...after });
      const rows = await fixture.host.admin.auditLog(staff, { action: ['confirmStudioInstall'], tenantId: t });
      expect(rows).toEqual([expect.objectContaining({ tenantId: t, scopeId: s, vertical: after.vertical, after })]);
      expect(await refusal(fixture.host.admin.confirmStudioInstall!(staff, { tenantId: t, scopeId: scopeId.parse(ulid()), ...after }))).toBe('not_found');
    });
  });
}
