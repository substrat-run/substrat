import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';

/**
 * K-68 step 3f: what was installed of one app and when is the admin log narrowed to the app
 * (`AuditLogFilter.vertical`). A scope's lifecycle rows carry its app in the row's `vertical` column,
 * so the provision is the install and the rows after it are what happened to it. The filter narrows
 * like the others, together with them, in either order and across pages; a row of another app, or
 * one naming no app, is never in it.
 */
export function adminLogAppSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`the admin log narrowed to one app (K-68 3f): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const tag = ulid().toLowerCase().slice(-10);
    const appA = `log-a-${tag}`;
    const appB = `log-b-${tag}`;
    let a1: ScopeId;
    let a2: ScopeId;
    let b1: ScopeId;

    const install = async (vertical: string): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(staff, t, s);
      return s;
    };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      await host.admin.createTenant(staff, { id: t, slug: `app-log-${tag}`, name: 'App log' });
      a1 = await install(appA);
      b1 = await install(appB);
      a2 = await install(appA);
      await host.admin.archiveScope(staff, t, a1);
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it("lists the app's rows alone, each install and what happened to it, in id order", async () => {
      const rows = await host.admin.auditLog(staff, { tenantId: t, vertical: appA });
      expect(rows.map((r) => [r.action, r.scopeId])).toEqual([
        ['provisionScope', a1],
        ['activateScope', a1],
        ['provisionScope', a2],
        ['activateScope', a2],
        ['archiveScope', a1],
      ]);
      expect(rows.every((r) => r.vertical === appA)).toBe(true);
      // The other app's install, and the tenant's own row (no app), are not in it.
      const other = await host.admin.auditLog(staff, { tenantId: t, vertical: appB });
      expect(other.map((r) => [r.action, r.scopeId])).toEqual([['provisionScope', b1], ['activateScope', b1]]);
    });

    it('narrows together with the action, and pages by id in either order', async () => {
      const installs = await host.admin.auditLog(staff, { vertical: appA, action: ['provisionScope'] });
      expect(installs.map((r) => r.scopeId)).toEqual([a1, a2]);
      const first = await host.admin.auditLog(staff, { vertical: appA, order: 'desc', limit: 2 });
      expect(first.map((r) => r.action)).toEqual(['archiveScope', 'activateScope']);
      const next = await host.admin.auditLog(staff, { vertical: appA, order: 'desc', limit: 2, cursor: first[1]!.id });
      expect(next.map((r) => [r.action, r.scopeId])).toEqual([['provisionScope', a2], ['activateScope', a1]]);
      expect(await host.admin.auditLog(staff, { vertical: `log-none-${tag}` })).toEqual([]);
    });
  });
}
