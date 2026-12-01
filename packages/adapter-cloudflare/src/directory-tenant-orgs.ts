/**
 * A tenant's organizations (`orgs`, K-22), as SQL over any store that holds the table: the one
 * directory (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step 3e,
 * `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. Both run these functions, so an org is
 * created, its slug held unique in the tenant and its existence answered the same way wherever it lands.
 *
 * An org is never removed from a live tenant: only the tenant's reap deletes its rows, and a cut-over
 * tenant's reap is refused until it is flipped off. So "the org exists" read once stays true.
 */
import { substratError } from '@substrat-run/contracts';

export const ORGS = 'orgs';

export interface OrgRow {
  org_id: string;
  tenant_id: string;
  slug: string;
  name: string;
  created_at: string;
}

export function readOrgRow(sql: SqlStorage, tenantId: string, orgId: string): OrgRow | undefined {
  return sql.exec('SELECT * FROM orgs WHERE tenant_id = ? AND org_id = ?', tenantId, orgId).toArray()[0] as unknown as OrgRow | undefined;
}

export function listOrgRows(sql: SqlStorage, tenantId: string): OrgRow[] {
  return sql.exec('SELECT * FROM orgs WHERE tenant_id = ? ORDER BY slug', tenantId).toArray() as unknown as OrgRow[];
}

/**
 * Create an org, in the caller's transaction. False when it already exists (idempotent); throws
 * `conflict` when another org of the tenant holds the slug (slugs are unique per tenant).
 */
export function createOrgIn(
  store: { sql: SqlStorage; touched?(table: string, key: readonly string[]): void },
  orgId: string,
  tenantId: string,
  slug: string,
  name: string,
  createdAt: string,
): boolean {
  if (readOrgRow(store.sql, tenantId, orgId)) return false;
  const slugOwner = store.sql.exec('SELECT org_id FROM orgs WHERE tenant_id = ? AND slug = ?', tenantId, slug).toArray()[0] as
    | { org_id: string }
    | undefined;
  if (slugOwner) {
    throw substratError('conflict', `org slug '${slug}' already taken by ${slugOwner.org_id} (slugs are unique per tenant)`);
  }
  store.sql.exec('INSERT INTO orgs (org_id, tenant_id, slug, name, created_at) VALUES (?, ?, ?, ?, ?)', orgId, tenantId, slug, name, createdAt);
  store.touched?.(ORGS, [orgId]);
  return true;
}
