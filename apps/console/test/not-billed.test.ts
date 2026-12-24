import { describe, expect, it } from 'vitest';
import { NOT_BILLABLE_ENTITLEMENT, PAYMENT_METHOD_ENTITLEMENT, type EntitlementGrant, type Tenant, type TenantId } from '@substrat-run/contracts';
import { notBilledCost, notBilledTenants } from '../src/lib/not-billed';

const AT = '2027-01-20T12:00:00.000Z';
const tenant = (id: string, provisionedByTenant: string | null = null) => ({ id, slug: id, name: id, provisionedByTenant } as unknown as Tenant);
const grant = (entitlementKey: string, expiresAt: string | null, plan: string | null = null) =>
  ({ entitlementKey, expiresAt, plan, quota: null, grantedAt: '2027-01-10T00:00:00.000Z', grantedBy: 'staff' }) as unknown as EntitlementGrant;

describe('notBilledTenants (D-88, not billable)', () => {
  const tenants = [tenant('team'), tenant('managed', 'team'), tenant('nested', 'managed'), tenant('card'), tenant('ended')];
  const grants = new Map<TenantId, EntitlementGrant[]>([
    ['team' as TenantId, [grant(NOT_BILLABLE_ENTITLEMENT, null, 'internal demo team')]],
    ['card' as TenantId, [grant(PAYMENT_METHOD_ENTITLEMENT, null)]],
    // Ended earlier this month: the month it ended in is still not billed.
    ['ended' as TenantId, [grant(NOT_BILLABLE_ENTITLEMENT, '2027-01-05T00:00:00.000Z', 'trial')]],
  ]);

  it('names the marked team and every tenant it pays for, and not a team with only a card', () => {
    const out = notBilledTenants(tenants, grants, AT);
    expect([...out.keys()].sort()).toEqual(['ended', 'managed', 'nested', 'team']);
    expect(out.get('nested' as TenantId)).toMatchObject({ payer: 'team', mark: { reason: 'internal demo team', live: true } });
    expect(out.get('ended' as TenantId)?.mark.live).toBe(false);
  });

  it('sums what the tenants not billed cost', () => {
    const out = notBilledTenants(tenants, grants, AT);
    const rows = [{ tenantId: 'team', costUsd: '1.25' }, { tenantId: 'managed', costUsd: '0.5' }, { tenantId: 'card', costUsd: '9' }];
    expect(notBilledCost(rows, (r) => r.costUsd, out)).toBe('1.75');
  });
});
