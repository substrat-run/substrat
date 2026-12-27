/**
 * Who pays for a tenant (D-80, D-88): the root of its `provisionedByTenant` chain. A tenant no
 * manager provisioned pays for itself. A tenant a manager provisioned is paid for by that manager's
 * team, and a manager that was itself provisioned is paid for in turn, so the payer is the tenant
 * at the top of the chain. The owner of a team pays for all usage within it (the owner, 2026-12-09).
 *
 * Two spellings of one rule, held to each other by a shared test (adapter-sqlite's
 * `payer-of.test.ts`, over the real directory):
 *
 * - `payerOf` walks the chain through `HostAdmin.getTenant`, for TypeScript callers: the change
 *   gate and a team's month.
 * - `payerSql` is the same walk as a scalar subquery over the directory's `tenants` table, for SQL
 *   that cannot call TypeScript (a trigger in the directory). A fixed-depth join, not a recursive
 *   CTE, because SQLite refuses a WITH clause inside a trigger.
 *
 * Both stop after `PAYER_ANCESTORS_MAX` ancestors, and `provision-tenant` refuses a provisioner
 * already that deep, so no chain outgrows them. Both stop, too, at a parent with no row: the last
 * tenant that has one is the payer.
 */
import type { PlatformActorId, TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from './scope-host.js';

/**
 * The most ancestors a tenant may have: a manager, its manager, and one more. `provision-tenant`
 * refuses a provisioner that already has this many, so `payerOf` and `payerSql` always reach the root.
 */
export const PAYER_ANCESTORS_MAX = 3;

/**
 * The tenant that pays for `tenantId`: the root of its provisioning chain, itself when no manager
 * provisioned it, or null when no tenant has that id.
 */
export async function payerOf(
  admin: Pick<HostAdmin, 'getTenant'>,
  actor: PlatformActorId,
  tenantId: TenantId,
): Promise<TenantId | null> {
  return (await provisioningChain(admin, actor, tenantId))?.at(-1) ?? null;
}

/**
 * The tenant and its ancestors, nearest first, `PAYER_ANCESTORS_MAX` of them at most; null when no
 * tenant has that id. Its length less one is how many managers stand above the tenant.
 */
export async function provisioningChain(
  admin: Pick<HostAdmin, 'getTenant'>,
  actor: PlatformActorId,
  tenantId: TenantId,
): Promise<TenantId[] | null> {
  let current = await admin.getTenant(actor, tenantId);
  if (!current) return null;
  const chain: TenantId[] = [current.id];
  for (let i = 0; i < PAYER_ANCESTORS_MAX && current.provisionedByTenant; i++) {
    const parent = await admin.getTenant(actor, current.provisionedByTenant);
    if (!parent) break;
    chain.push(parent.id);
    current = parent;
  }
  return chain;
}

/**
 * `payerOf` as a scalar SQL subquery over `tenants (tenant_id, provisioned_by_tenant)`: the payer's
 * `tenant_id`, or NULL when no row has the id. `tenantIdExpr` is SQL, not a value: a placeholder
 * (`?`) or a column (`NEW.tenant_id`). Interpolate this rather than writing the join again, so the
 * rule has one definition.
 */
export function payerSql(tenantIdExpr: string): string {
  const ancestors = Array.from({ length: PAYER_ANCESTORS_MAX }, (_, i) => i + 1);
  const joins = ancestors
    .map((n) => `LEFT JOIN tenants payer_a${n} ON payer_a${n}.tenant_id = payer_a${n - 1}.provisioned_by_tenant`)
    .join(' ');
  const nearestLast = [...ancestors].reverse().map((n) => `payer_a${n}.tenant_id`);
  return `(SELECT COALESCE(${[...nearestLast, 'payer_a0.tenant_id'].join(', ')}) FROM tenants payer_a0 ${joins} WHERE payer_a0.tenant_id = ${tenantIdExpr})`;
}

/**
 * D-88: `HostAdmin.servingPayersDueOf` as one statement over `tenants`, which both directories run: for each
 * asked tenant (one JSON array parameter, since a Durable Object binds 100 at most), its payer, when a check
 * is due for that payer (none since the second parameter). In the payers' walk order, the longest unchecked
 * first: SQLite sorts a NULL, a payer never checked, before any date. Reads only.
 */
export const SERVING_PAYERS_DUE_OF_SQL = `SELECT asked.tenant_id AS tenantId, payer.tenant_id AS payer
  FROM (SELECT DISTINCT value AS tenant_id FROM json_each(?)) AS asked
  JOIN tenants payer ON payer.tenant_id = ${payerSql('asked.tenant_id')}
  WHERE payer.serving_checked_at IS NULL OR payer.serving_checked_at <= ?
  ORDER BY payer.serving_checked_at, payer.tenant_id, asked.tenant_id`;
