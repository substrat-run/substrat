import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, tenantId, type EgressTenantPolicy, type TenantId } from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';

export interface EgressPolicyFixture {
  host: ScopeHost;
  cleanup(): Promise<void>;
}

/** A tenant's own egress policy per app (D-91's answer 4), as both directories store, audit and answer it. */
export function egressPolicyContractSuite(adapterName: string, makeFixture: () => Promise<EgressPolicyFixture>): void {
  describe(`a tenant's egress policy (D-91) [${adapterName}]`, () => {
    let fixture: EgressPolicyFixture;
    let admin: ScopeHost['admin'];
    const staff = platformActorId.parse(ulid());
    const APP = 'acme/crm';
    const DENY: EgressTenantPolicy = { deny: ['api.example.com', '*.files.example'] };

    const team = async (): Promise<TenantId> => {
      const id = tenantId.parse(ulid());
      await admin.createTenant(staff, { id, slug: `egress-${id.toLowerCase()}`, name: 'Egress' });
      return id;
    };
    const set = (t: TenantId, policy: EgressTenantPolicy | null, app = APP) => admin.setEgressPolicy!(staff, t, app, policy);
    const held = (t: TenantId, app = APP) => admin.egressPolicyOf!(staff, t, app);
    const audited = async (t: TenantId) =>
      (await admin.auditLog(staff, { tenantId: t, action: ['setEgressPolicy'] })).map((r) => ({ actor: r.actor, before: r.before, after: r.after }));

    beforeAll(async () => {
      fixture = await makeFixture();
      admin = fixture.host.admin;
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    it('is none until one is set, then holds for that tenant and that app alone', async () => {
      const [t, other] = [await team(), await team()];
      expect(await held(t)).toBeNull();
      expect(await set(t, DENY)).toEqual({ changed: true, before: null });
      expect([await held(t), await held(t, 'acme/board'), await held(other)]).toEqual([DENY, null, null]);

      // Another app's write, and another tenant's, leave it as it was.
      await set(t, { allow: ['one.example.com'] }, 'acme/board');
      await set(other, { deny: ['two.example.com'] });
      expect([await held(t), await held(t, 'acme/board'), await held(other)]).toEqual([DENY, { allow: ['one.example.com'] }, { deny: ['two.example.com'] }]);
      await set(other, null);
      expect(await held(t)).toEqual(DENY);
    });

    it('audits who changed it, with the policy before and after, and nothing for a write that changes nothing', async () => {
      const t = await team();
      await set(t, DENY);
      expect(await set(t, DENY)).toEqual({ changed: false, before: DENY });
      // Lists that narrow nothing are none: stored as nothing, and taking the policy away.
      expect(await set(t, { deny: [] })).toEqual({ changed: true, before: DENY });
      expect(await set(t, null)).toEqual({ changed: false, before: null });
      expect(await held(t)).toBeNull();
      const rows = await audited(t);
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(expect.arrayContaining([
        { actor: staff, before: { policy: null }, after: { vertical: APP, policy: DENY } },
        { actor: staff, before: { policy: DENY }, after: { vertical: APP, policy: null } },
      ]));
    });

    it('refuses a host in any other spelling, an empty allow list, an unknown key and an unknown tenant, and stores nothing', async () => {
      const t = await team();
      const refused: unknown[] = [
        ...['API.example.com', 'api.example.com.', ' api.example.com', '*', 'https://api.example.com', 'api.example.com:443', '10.0.0.1', 'localhost'].map((h) => ({ deny: [h] })),
        { allow: ['API.example.com'] }, { allow: [] }, { allowed: ['api.example.com'] },
      ];
      for (const policy of refused) await expect(set(t, policy as EgressTenantPolicy), JSON.stringify(policy)).rejects.toThrow();
      expect([await held(t), await audited(t)]).toEqual([null, []]);
      await expect(set(tenantId.parse(ulid()), DENY)).rejects.toMatchObject({ code: 'not_found' });
    });

    it('goes when the tenant is reaped', async () => {
      const t = await team();
      await set(t, DENY);
      await admin.setTenantStatus(staff, t, 'deleting');
      expect(await held(t)).toEqual(DENY);
      await admin.reapTenant(staff, t);
      expect(await held(t)).toBeNull();
    });
  });
}
