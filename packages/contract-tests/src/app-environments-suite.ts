import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type PlatformActorId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { previewScopeSlug, ulid, type ScopeHost } from '@substrat-run/kernel';

/** D-83 (#3530 step 3): what the environments suite needs of an adapter. */
export interface AppEnvironmentsFixture {
  host: ScopeHost;
  cleanup(): Promise<void>;
}

/**
 * An app's environments (D-83, #3530 step 3), on both adapters: production is what runs, with no
 * row and no step; a named environment is a name over the app's tagged, pinned preview.
 */
export function appEnvironmentsContractSuite(adapterName: string, makeFixture: () => Promise<AppEnvironmentsFixture>): void {
  describe(`an app's environments (D-83) [${adapterName}]`, () => {
    let fixture: AppEnvironmentsFixture;
    let host: ScopeHost;
    const staff: PlatformActorId = platformActorId.parse(ulid());
    const t: TenantId = tenantId.parse(ulid());
    const other: TenantId = tenantId.parse(ulid());
    const app = `env-${t.slice(-8).toLowerCase()}/crm`;
    const hostname = `crm-${t.toLowerCase()}.env.test.example`;
    let install: ScopeId;

    /** A scope provisioned the way an install or a preview is provisioned today. */
    const scope = async (tenant: TenantId, extra: Record<string, unknown> = {}): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: app, ...extra });
      await host.admin.activateScope(staff, tenant, s);
      return s;
    };
    const preview = (tag: string, extra: Record<string, unknown> = {}) =>
      scope(t, { kind: 'preview', slug: previewScopeSlug(app, tag), forkedFrom: install, forkedAt: new Date().toISOString(), ...extra });
    const names = async (tenant: TenantId = t) => (await host.admin.listEnvironments(staff, tenant, app)).map((e) => [e.name, e.production, e.scopeIds]);

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      for (const id of [t, other]) {
        await host.admin.createTenant(staff, { id, slug: `env-${id.slice(-10).toLowerCase()}`, name: 'Environments' });
      }
      install = await scope(t, { slug: 'crm' });
      await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: install, surface: 'app', region: null, canonical: true });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('an install provisioned as today reads as production, with no row and no step, and keeps serving', async () => {
      expect(await names()).toEqual([['prod', true, [install]]]);
      const [prod] = await host.admin.listEnvironments(staff, t, app);
      expect(prod).toMatchObject({ tenantId: t, vertical: app, createdAt: null, createdBy: null });
      // A tenant with no install of the app still has production, with no scopes.
      expect(await names(other)).toEqual([['prod', true, []]]);

      // Naming an environment beside it moves nothing production holds, and the install still serves.
      const staging = await preview('staging');
      await host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'staging' });
      expect((await host.admin.listEnvironments(staff, t, app))[0]).toEqual(prod);
      expect((await host.admin.listHostnames(staff, { scopeId: install })).map((h) => h.hostname)).toEqual([hostname]);
      expect((await host.admin.getScopeRecord(staff, t, install))?.status).toBe('active');
      await host.getScope(principalId.parse(ulid()), t, install); // the K-3 gate a request passes still passes
      await host.admin.removeEnvironment(staff, { tenantId: t, vertical: app, name: 'staging' });
      await host.deleteSnapshot(staff, t, staging);
    });

    it('refuses a name over no preview, an expiring preview, and production', async () => {
      const define = (name: string) => host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name });
      await expect(define('nothing-here')).rejects.toMatchObject({ code: 'not_found' });
      const expiring = await preview('expiring', { expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
      await expect(define('expiring')).rejects.toMatchObject({ code: 'conflict' });
      await expect(define('prod')).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(define('Not A Label')).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(host.admin.removeEnvironment(staff, { tenantId: t, vertical: app, name: 'prod' })).rejects.toMatchObject({ code: 'conflict' });
      // Another tenant's preview of the same tag is not this tenant's to name.
      await scope(other, { kind: 'preview', slug: previewScopeSlug(app, 'theirs') });
      await expect(define('theirs')).rejects.toMatchObject({ code: 'not_found' });
      expect(await names()).toEqual([['prod', true, [install]]]);
      await host.deleteSnapshot(staff, t, expiring);
    });

    it('names a pinned preview, once, audits the scope and never the name, and follows the tag across a refresh', async () => {
      const since = new Date(Date.now() - 1_000).toISOString();
      const first = await preview('qa');
      const defined = await host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'qa' });
      expect(defined.created).toBe(true);
      expect(defined.environment).toMatchObject({ name: 'qa', production: false, scopeIds: [first], createdBy: staff });
      expect((await host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'qa' })).created).toBe(false);
      expect(await names()).toEqual([['prod', true, [install]], ['qa', false, [first]]]);
      expect(await names(other)).toEqual([['prod', true, []]]);

      // One row for the two defines: the repeat wrote nothing.
      const rows = (await host.admin.auditLog(staff, { action: ['defineEnvironment'], since })).filter((r) => r.scopeId === first);
      expect(rows.map((r) => [r.tenantId, r.actor, r.vertical])).toEqual([[t, staff, app]]);
      expect(JSON.stringify(rows[0]!.after)).not.toContain('qa');

      // A refresh reaps the old preview and mints a new scope under the same tag: the name follows.
      await host.deleteSnapshot(staff, t, first);
      expect(await names()).toEqual([['prod', true, [install]], ['qa', false, []]]);
      const second = await preview('qa');
      expect(await names()).toEqual([['prod', true, [install]], ['qa', false, [second]]]);

      // Removing the name leaves the preview, an ordinary pinned preview again.
      expect(await host.admin.removeEnvironment(staff, { tenantId: t, vertical: app, name: 'qa' })).toEqual({ removed: true });
      expect(await host.admin.removeEnvironment(staff, { tenantId: t, vertical: app, name: 'qa' })).toEqual({ removed: false });
      expect(await names()).toEqual([['prod', true, [install]]]);
      expect((await host.admin.getScopeRecord(staff, t, second))?.status).toBe('active');
      const removed = (await host.admin.auditLog(staff, { action: ['removeEnvironment'], since })).filter((r) => r.scopeId === second);
      expect(removed).toHaveLength(1);
    });
  });
}
