import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type PlatformActorId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { previewScopeSlug, ulid, type ScopeHost } from '@substrat-run/kernel';
import type { AppEnvironmentsFixture } from './app-environments-suite.js';

/**
 * The home scope (K-64, D-75, #3625), on both adapters: one per (tenant, app, environment), found
 * without a scope id (`HostAdmin.homeScopeOf`), and a second install (`install: true`) refused. Takes the environments
 * suite's fixture: a host with a directory and no modules of its own. A typed child's parent
 * defaulting to the home scope is held by `childScopesContractSuite`, which has the types.
 */
export function homeScopeContractSuite(adapterName: string, makeFixture: () => Promise<AppEnvironmentsFixture>): void {
  describe(`the home scope (K-64, #3625) [${adapterName}]`, () => {
    let fixture: AppEnvironmentsFixture;
    let host: ScopeHost;
    const staff: PlatformActorId = platformActorId.parse(ulid());
    const app = `home-${ulid().slice(-8).toLowerCase()}/crm`;

    const tenant = async (): Promise<TenantId> => {
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `home-${t.slice(-10).toLowerCase()}`, name: 'Home scope' });
      return t;
    };
    /** A scope provisioned through the host's primitive, as a sibling, a copy, a preview and every earlier install were. */
    const scope = async (t: TenantId, extra: Record<string, unknown> = {}): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: app, ...extra });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    /** A scope provisioned as an install door provisions one. */
    const install = (t: TenantId) => scope(t, { install: true });
    const homeOf = (t: TenantId, environment?: string) => host.admin.homeScopeOf(staff, t, app, environment);
    const ids = async (t: TenantId) => (await host.admin.listScopes(staff, { tenantId: t })).map((s) => s.id);

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('an install is its home scope, found without its id; another tenant, app or environment has none', async () => {
      const [t, other] = [await tenant(), await tenant()];
      expect(await homeOf(t)).toBeNull();
      const installed = await install(t);
      expect([await homeOf(t), await homeOf(t, 'prod')]).toEqual([installed, installed]);
      expect(await homeOf(other)).toBeNull();
      expect(await host.admin.homeScopeOf(staff, t, `${app}-other`)).toBeNull();
      expect(await homeOf(t, 'staging')).toBeNull();
    });

    it('refuses a second install and records nothing; a scope beside it, a copy and a preview are no install', async () => {
      const t = await tenant();
      const installed = await install(t);
      const second = scopeId.parse(ulid());
      await expect(host.provisionScope(staff, { tenantId: t, scopeId: second, vertical: app, install: true })).rejects.toMatchObject({ code: 'conflict' });
      expect(await ids(t)).not.toContain(second);
      // A re-provision of the install itself is not a second one.
      await expect(host.provisionScope(staff, { tenantId: t, scopeId: installed, vertical: app, install: true })).resolves.toBeUndefined();
      // Neither a sibling nor a copy nor a preview claims the home, even when it says it is an install. A
      // sibling of an app that declares no types stays an ordinary scope (#2993: D-83 leaves several installs open).
      const copyOf = { install: true, verticalSource: 'copy', forkedFrom: installed, forkedAt: new Date().toISOString() };
      await scope(t, { verticalSource: 'copy', sibling: true });
      await scope(t, { kind: 'archive', ...copyOf });
      await scope(t, { kind: 'preview', slug: previewScopeSlug(app, 'pr-1'), ...copyOf });
      expect(await homeOf(t)).toBe(installed);
    });

    it('keeps several installs working: the earliest is home, and archiving it hands the role to the next', async () => {
      const t = await tenant();
      const first = await install(t);
      // What a tenant that installed the app twice before #3625 holds: two parentless home scopes.
      const later = await scope(t);
      expect(await homeOf(t)).toBe(first);
      await host.admin.archiveScope(staff, t, first);
      expect(await homeOf(t)).toBe(later);
      await expect(host.provisionScope(staff, { tenantId: t, scopeId: scopeId.parse(ulid()), vertical: app, install: true })).rejects.toMatchObject({ code: 'conflict' });
      await host.admin.unarchiveScope(staff, t, first);
      expect(await homeOf(t)).toBe(first);
      // With no install live, the app may be installed again, and that install is home.
      await host.admin.archiveScope(staff, t, first);
      await host.admin.archiveScope(staff, t, later);
      const again = await install(t);
      expect(await homeOf(t)).toBe(again);
    });

    it("a named environment's home scope is its own preview, and production's stays the install", async () => {
      const t = await tenant();
      const installed = await install(t);
      const staging = await scope(t, { kind: 'preview', slug: previewScopeSlug(app, 'staging'), forkedFrom: installed, forkedAt: new Date().toISOString() });
      expect(await homeOf(t, 'staging')).toBeNull();
      await host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'staging' });
      expect([await homeOf(t, 'staging'), await homeOf(t)]).toEqual([staging, installed]);
    });
  });
}
