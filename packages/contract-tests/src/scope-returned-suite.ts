import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type PlatformRequestId, type ScopeId } from '@substrat-run/contracts';
import { ulid, type AfterScopeReturns, type ScopeHost } from '@substrat-run/kernel';
import { contractTestBareOps, testMod } from './modules.js';
import type { ScopeHostFixture } from './scope-host-suite.js';

/** What the suite hands the host it asks for. */
export interface ScopeReturnedHostOptions {
  afterScopeReturns: AfterScopeReturns;
}

/**
 * A held scope brought back runs the host's `afterScopeReturns` once the scope is active: what waited in it
 * while it was held can run there and then. So does a held tenant made active again, for each of its active
 * scopes. No other move runs it, and a hook that throws leaves the scope active.
 */
export function scopeReturnedContractSuite(
  adapterName: string,
  makeFixture: (options: ScopeReturnedHostOptions) => Promise<ScopeHostFixture>,
): void {
  describe(`work done once a held scope is active again: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const seen: ScopeId[] = [];
    let throws = false;

    beforeAll(async () => {
      fixture = await makeFixture({
        afterScopeReturns: async (scope, h) => {
          seen.push(scope.scopeId);
          if (throws) throw new Error('the hook failed (test)');
          // As a drain does: list what waits, and settle it.
          for (const r of await h.listPlatformRequests(scope.tenantId, scope.scopeId)) {
            await h.settlePlatformRequest(scope.tenantId, scope.scopeId, r.id as PlatformRequestId, { status: 'done' });
          }
        },
      });
      host = fixture.host;
      host.registerModule(testMod);
      host.defineOperation('platform/request', contractTestBareOps['platform/request']!);
      await host.admin.createTenant(staff, { id: t, slug: `sr-${t.slice(-10).toLowerCase()}`, name: 'Returned' });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it.each([
      ['suspendScope', 'unsuspendScope'],
      ['archiveScope', 'unarchiveScope'],
    ] as const)('an intent kept through %s runs directly after %s', async (hold, bringBack) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, kind: 'served' } as never);
      await host.admin.activateScope(staff, t, s);
      const scope = await host.getScope(principalId.parse(ulid()), t, s);
      await scope.invoke('platform/request', { kind: 'test.waits', payload: {} });
      seen.length = 0;
      await host.admin[hold](staff, t, s);
      expect(seen).toEqual([]);
      await host.admin[bringBack](staff, t, s);
      expect(seen).toEqual([s]);
      expect(await host.listPlatformRequests(t, s)).toEqual([]);
      // Not a return: the scope is active already, and the move is refused.
      await expect(host.admin[bringBack](staff, t, s)).rejects.toMatchObject({ code: 'conflict' });
      expect(seen).toEqual([s]);

      throws = true;
      try {
        await host.admin[hold](staff, t, s);
        await host.admin[bringBack](staff, t, s);
      } finally {
        throws = false;
      }
      expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('active');
    });

    it('a tenant active again runs it for each of its active scopes, and a tenant that was active does not', async () => {
      const own = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: own, slug: `sr-${own.toLowerCase()}`, name: 'Returned tenant' });
      const [a, b, held] = [scopeId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
      for (const s of [a, b, held]) {
        await host.provisionScope(staff, { tenantId: own, scopeId: s, kind: 'served' } as never);
        await host.admin.activateScope(staff, own, s);
      }
      await host.admin.suspendScope(staff, own, held);
      seen.length = 0;
      await host.admin.setTenantStatus(staff, own, 'active');
      await host.admin.setTenantStatus(staff, own, 'suspended');
      expect(seen).toEqual([]);
      throws = true;
      try {
        await host.admin.setTenantStatus(staff, own, 'active');
      } finally {
        throws = false;
      }
      expect([...seen].sort()).toEqual([a, b].sort());
      expect((await host.admin.getTenant(staff, own))?.status).toBe('active');
    });
  });
}
