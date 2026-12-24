import { addDecimal, NOT_BILLABLE_ENTITLEMENT, payerStandingOf, type EntitlementGrant, type NotBillableSpan, type Tenant, type TenantId } from '@substrat-run/contracts';

/**
 * Which tenants the platform does not bill (D-88 amendment, proposed, #3186), for the console's tenant
 * list, tenant page and Meters: a team staff marked not billable, and every tenant it pays for (D-80,
 * the root of the provisioning chain). Read from the grants the console already holds, through the one
 * rule every judge asks (`payerStandingOf`), so the console never calls a tenant not billed that the
 * plane would bill, or the other way round.
 */
export interface NotBilled {
  /** The team that pays, which carries the mark: the tenant itself, or its manager. */
  payer: TenantId;
  /** Its end, as the grant holds it. Staff's record (reason, set by, ended by) is the mark route's. */
  span: NotBillableSpan;
}

/** The deepest provisioning chain the plane allows (`PAYER_ANCESTORS_MAX`), with room to stop on a loop. */
const CHAIN_MAX = 8;

/** The root of `id`'s provisioning chain among `byId`, or `id` when its manager is not listed. */
function payerOf(id: TenantId, byId: ReadonlyMap<TenantId, Tenant>): TenantId {
  let at = id;
  for (let i = 0; i < CHAIN_MAX; i += 1) {
    const parent = byId.get(at)?.provisionedByTenant;
    if (!parent || !byId.has(parent)) return at;
    at = parent;
  }
  return at;
}

export function notBilledTenants(
  tenants: readonly Tenant[],
  entitlements: ReadonlyMap<TenantId, readonly EntitlementGrant[]>,
  at: string,
): Map<TenantId, NotBilled> {
  const byId = new Map(tenants.map((t) => [t.id, t]));
  const out = new Map<TenantId, NotBilled>();
  for (const t of tenants) {
    const payer = payerOf(t.id, byId);
    const standing = payerStandingOf(entitlements.get(payer) ?? [], at);
    if (standing.kind === 'not-billable') out.set(t.id, { payer, span: standing.span });
  }
  return out;
}

/** What not billing costs: the sum of `costUsd` over the rows whose tenant is not billed. */
export function notBilledCost<T extends { tenantId: string }>(rows: readonly T[], costOf: (row: T) => string, notBilled: ReadonlyMap<TenantId, NotBilled>): string {
  return rows.reduce((sum, r) => (notBilled.has(r.tenantId as TenantId) ? addDecimal(sum, costOf(r)) : sum), '0');
}

/**
 * Whether a grant is a SKU to list beside the others. The mark is not one: the Billing card, the Billing
 * column and Meters' not-billable figure show it, and its `plan` is staff's reason, not a tier.
 */
export const isSkuKey = (entitlementKey: string): boolean => entitlementKey !== NOT_BILLABLE_ENTITLEMENT;
