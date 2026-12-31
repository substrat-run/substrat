import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  platformActorId, scopeId, tenantId, type PlatformActorId, type ScopeId, type TenantId,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';

export interface HeldHostnamesFixture {
  host: ScopeHost;
  /** Rewrite when `scope` was archived, in the directory, so the hold's length can be judged. */
  setArchivedAt(scope: ScopeId, at: string): Promise<void>;
  cleanup(): Promise<void>;
}

/**
 * A platform address an archived app keeps (`hostnameIsHeld`), on both adapters: the row stays,
 * serves nothing, is not listed unless asked, and only its team can bind the name again.
 */
export function heldHostnamesContractSuite(adapterName: string, makeFixture: () => Promise<HeldHostnamesFixture>): void {
  describe(`a platform address an archived app keeps [${adapterName}]`, () => {
    let fixture: HeldHostnamesFixture;
    let host: ScopeHost;
    const staff: PlatformActorId = platformActorId.parse(ulid());
    const mine: TenantId = tenantId.parse(ulid());
    const theirs: TenantId = tenantId.parse(ulid());

    const team = async (id: TenantId): Promise<void> => {
      await host.admin.createTenant(staff, { id, slug: `held-${id.slice(-10).toLowerCase()}`, name: 'Held' });
    };
    const app = async (tenant: TenantId, extra: Record<string, unknown> = {}): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: s, jurisdiction: 'eu', ...extra });
      await host.admin.activateScope(staff, tenant, s);
      return s;
    };
    const name = (label = 'crm'): string => `${label}-${ulid().toLowerCase()}.held.example.com`;
    const bind = (hostname: string, tenant: TenantId, scope: ScopeId): Promise<void> =>
      host.admin.bindHostname(staff, { hostname, tenantId: tenant, scopeId: scope, surface: 'app', region: null, canonical: false });
    const serve = async (hostname: string, tenant: TenantId, scope: ScopeId): Promise<void> => {
      await bind(hostname, tenant, scope);
      await host.admin.setHostnameStatus(staff, hostname, 'active');
    };
    const listed = async (scope: ScopeId, held?: 'include' | 'only'): Promise<string[]> =>
      (await host.admin.listHostnames(staff, { scopeId: scope, ...(held ? { held } : {}) })).map((h) => h.hostname);
    /** Another team's bind, refused as a name in use is: nothing says it is kept, or for whom. */
    const refusedToOthers = async (hostname: string): Promise<void> => {
      const scope = await app(theirs);
      await expect(bind(hostname, theirs, scope)).rejects.toMatchObject({
        code: 'conflict',
        message: expect.stringMatching(/already bound to another scope/),
      });
    };
    const unbinds = async (scope: ScopeId) => host.admin.auditLog(staff, { scopeId: scope, action: 'unbindHostname' });

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      await team(mine);
      await team(theirs);
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('stays through the archive: unserved, unlisted, kept by an unbind, refused to others, served again on unarchive', async () => {
      const s = await app(mine);
      const hostname = name();
      await serve(hostname, mine, s);
      // What a delete read before the archive: the delete itself decides, after it.
      expect(await listed(s)).toEqual([hostname]);
      await host.admin.archiveScope(staff, mine, s);

      expect(await host.admin.resolveHostname(hostname)).toBeUndefined();
      expect(await listed(s)).toEqual([]);
      expect(await listed(s, 'include')).toEqual([hostname]);
      expect(await listed(s, 'only')).toEqual([hostname]);
      expect(await host.admin.unbindHostname(staff, hostname)).toBe('kept');
      expect(await host.admin.unbindHostname(staff, hostname, { tenantId: mine, scopeId: s })).toBe('kept');
      expect(await unbinds(s)).toEqual([]);
      await refusedToOthers(hostname);

      await host.admin.unarchiveScope(staff, mine, s);
      expect(await host.admin.resolveHostname(hostname)).toMatchObject({ scopeId: s });
      expect(await listed(s, 'only')).toEqual([]);
      // A live app's name removed by hand is released, as before.
      expect(await host.admin.unbindHostname(staff, hostname)).toBe('removed');
    });

    it('is the same team’s to bind to another app, where it stays when the first returns', async () => {
      const first = await app(mine);
      const second = await app(mine);
      const hostname = name();
      await serve(hostname, mine, first);
      await host.admin.archiveScope(staff, mine, first);

      await serve(hostname, mine, second);
      await host.admin.unarchiveScope(staff, mine, first);
      expect(await listed(first)).toEqual([]);
      expect(await host.admin.resolveHostname(hostname)).toMatchObject({ scopeId: second });
    });

    it('holds only a platform name that served its own app', async () => {
      const s = await app(mine);
      const source = await app(mine);
      const fork = await app(mine, { kind: 'preview', forkedFrom: source, forkedAt: new Date().toISOString() });
      const preview = name('crm--pr1');
      const pending = name('pending');
      const custom = name('custom');
      const forked = name('forked');
      await serve(preview, mine, s);
      await bind(pending, mine, s);
      await bind(custom, mine, s);
      await host.admin.setHostnameIssuance(staff, custom, { status: 'active', customHostnameId: `cf-${ulid()}`, validationRecords: [] });
      await serve(forked, mine, fork);
      await host.admin.archiveScope(staff, mine, s);
      await host.admin.archiveScope(staff, mine, fork);

      expect((await listed(s)).sort()).toEqual([preview, custom, pending].sort());
      expect(await listed(fork)).toEqual([forked]);
      for (const hostname of [preview, pending, custom, forked]) {
        await bind(hostname, theirs, await app(theirs));
      }
    });

    it('survives the scope’s reap and the team’s, and is free 12 months after the archive', async () => {
      const t = tenantId.parse(ulid());
      await team(t);
      const s = await app(t);
      const hostname = name();
      await serve(hostname, t, s);
      await host.admin.setTenantStatus(staff, t, 'deleting');
      await host.admin.archiveScope(staff, t, s);

      await host.admin.reapScope(staff, t, s);
      expect(await listed(s, 'only')).toEqual([hostname]);
      await refusedToOthers(hostname);
      await host.admin.reapTenant(staff, t);
      expect((await host.admin.listHostnames(staff, { tenantId: t, held: 'only' })).map((h) => h.hostname)).toEqual([hostname]);
      await refusedToOthers(hostname);

      const archived = (daysPast12Months: number): string => {
        const at = new Date();
        at.setUTCMonth(at.getUTCMonth() - 12);
        at.setUTCDate(at.getUTCDate() - daysPast12Months);
        return at.toISOString();
      };
      await fixture.setArchivedAt(s, archived(-2));
      await refusedToOthers(hostname);
      await fixture.setArchivedAt(s, archived(2));
      const next = await app(theirs);
      await serve(hostname, theirs, next);
      expect(await host.admin.resolveHostname(hostname)).toMatchObject({ tenantId: theirs, scopeId: next });
    });

    it('does not lapse while its team exists, however old the archive', async () => {
      const s = await app(mine);
      const hostname = name();
      await serve(hostname, mine, s);
      await host.admin.archiveScope(staff, mine, s);
      await fixture.setArchivedAt(s, '2000-01-01T00:00:00.000Z');
      await refusedToOthers(hostname);
    });

    it('is released by naming the holder that was seen, logged as freed', async () => {
      const s = await app(mine);
      const live = await app(mine);
      const hostname = name();
      const serving = name('serving');
      await serve(hostname, mine, s);
      await serve(serving, mine, live);
      await host.admin.archiveScope(staff, mine, s);
      const holder = { tenantId: mine, scopeId: s };

      await expect(host.admin.unbindHostname(staff, hostname, undefined, { free: true })).rejects.toMatchObject({ code: 'validation_failed' });
      expect(await host.admin.unbindHostname(staff, hostname, { tenantId: theirs, scopeId: s }, { free: true })).toBe('absent');
      // A release never takes a name that is serving.
      expect(await host.admin.unbindHostname(staff, serving, { tenantId: mine, scopeId: live }, { free: true })).toBe('absent');
      expect(await host.admin.resolveHostname(serving)).toMatchObject({ scopeId: live });
      expect(await listed(s, 'only')).toEqual([hostname]);

      expect(await host.admin.unbindHostname(staff, hostname, holder, { free: true })).toBe('removed');
      expect((await unbinds(s)).map((e) => e.after)).toEqual([{ freed: true }]);
      await bind(hostname, theirs, await app(theirs));
    });
  });
}
