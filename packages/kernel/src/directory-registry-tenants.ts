/**
 * K-68's staff team list, read from the registry (owner decision 2026-12-10: no separate database).
 * The registry holds one summary row per tenant, PROJECTED by the tenant's own directory object, so
 * nothing in it is decided here: a staff action opens the tenant's object, which is authoritative.
 * Which tenant holds a hostname needs no row of its own: the registry's hostname claim already says.
 *
 * A projection is a whole summary of one tenant, and the registry takes it or keeps what it has: a
 * lower version than the row holds changes nothing, and the same version again changes nothing. So a
 * lost or repeated send is safe to send again, and the order sends land in does not matter. A tenant
 * that is gone stays as a `deleted` row carrying its version, so a stale summary sent before the
 * removal cannot bring it back. A removal that arrives before any summary of its tenant is kept as a
 * tombstone too, with an empty slug and name, for the same reason. A version is the projecting
 * object's own counter.
 *
 * Every read says when its rows were true (`asOf`, `consistency: 'eventual'`): an object sends its
 * summary at most every few minutes, inside D-77's five, so the list trails the objects by that much.
 *
 * Written against `SwitchSql`, like the registry's claims (`directory-crossing.ts`), so the registry
 * object runs it on its own storage.
 */
import type { SwitchSql } from './system-switch.js';

export const REGISTRY_TENANTS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS _substrat_registry_tenants (
    tenant_id             TEXT PRIMARY KEY,
    slug                  TEXT NOT NULL,
    name                  TEXT NOT NULL,
    name_search           TEXT NOT NULL,
    status                TEXT NOT NULL,
    jurisdiction          TEXT NOT NULL,
    created_at            TEXT NOT NULL,
    provisioned_by_tenant TEXT,
    scope_count           INTEGER NOT NULL,
    hostname_count        INTEGER NOT NULL,
    version               INTEGER NOT NULL,
    as_of                 TEXT NOT NULL,
    deleting_at           TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS _substrat_registry_tenants_slug ON _substrat_registry_tenants (slug)',
  'CREATE INDEX IF NOT EXISTS _substrat_registry_tenants_provisioned_by ON _substrat_registry_tenants (provisioned_by_tenant)',
];

/**
 * Columns added to `_substrat_registry_tenants` after its first build, as `[table, column definition]`:
 * a registry built before them takes each with `ALTER TABLE … ADD COLUMN`, tolerating one it has.
 */
export const REGISTRY_TENANTS_COLUMNS: readonly (readonly [string, string])[] = [
  // K-68 step 3f, part B3: when the tenant entered `deleting`, so the staff list read here can stand in for the copy's.
  ['_substrat_registry_tenants', 'deleting_at TEXT'],
];

/** The status a tenant that is gone keeps in the list, so an older summary cannot bring it back. */
export const REGISTRY_TENANT_DELETED = 'deleted';
/** The most tenants one page of the list carries. */
export const REGISTRY_TENANTS_PAGE_MAX = 200;

/** One tenant, as its directory object reads it. */
export interface RegistryTenant {
  slug: string;
  name: string;
  status: string;
  jurisdiction: string;
  createdAt: string;
  provisionedByTenant: string | null;
  scopeCount: number;
  hostnameCount: number;
  /**
   * When the tenant last entered `deleting`, or null. Optional: a tenant object built before it sends
   * none, which is read as null until that object's next summary.
   */
  deletingAt?: string | null;
}

/** A whole summary of one tenant, as its directory object sends it. `tenant: null` says it is gone. */
export interface RegistryTenantSummary {
  tenantId: string;
  /** The projecting object's own counter: a higher one replaces a lower, never the other way. */
  version: number;
  /** When the object read what it sends, ISO 8601. */
  asOf: string;
  tenant: RegistryTenant | null;
}

/**
 * How a name is stored for the search (`name_search`), and how the search text is read: one fold, so
 * the two meet. SQLite's own `lower` folds ASCII only.
 */
const searchFold = (text: string): string => text.normalize('NFC').toLowerCase();

function assertSummary(s: RegistryTenantSummary): void {
  if (!s.tenantId) throw new Error('registry tenants: a summary names its tenant');
  if (!Number.isSafeInteger(s.version) || s.version < 1) throw new Error(`registry tenants: a version is a positive integer, got ${s.version}`);
  if (Number.isNaN(Date.parse(s.asOf))) throw new Error(`registry tenants: asOf is a time, got ${s.asOf}`);
}

/**
 * Apply one summary. Returns whether it changed the list: false for an older or repeated one. A
 * removal always leaves a tombstone at its version, so a summary older than it that arrives late is
 * refused, whether or not the list held the tenant before.
 */
export function applyRegistryTenantSummaryIn(sql: SwitchSql, s: RegistryTenantSummary): { applied: boolean } {
  assertSummary(s);
  // Stored in UTC, so the page's oldest `asOf` is the oldest instant, whatever offset was sent.
  const asOf = new Date(s.asOf).toISOString();
  const before = sql.all('SELECT version FROM _substrat_registry_tenants WHERE tenant_id = ?', s.tenantId)[0] as { version: number } | undefined;
  if (before && Number(before.version) >= s.version) return { applied: false };
  if (s.tenant === null) {
    if (before) {
      // A tombstone keeps the last name and slug it had, so a staff read can still say what was removed.
      sql.run(
        `UPDATE _substrat_registry_tenants SET status = ?, scope_count = 0, hostname_count = 0, deleting_at = NULL, version = ?, as_of = ? WHERE tenant_id = ?`,
        REGISTRY_TENANT_DELETED, s.version, asOf, s.tenantId,
      );
    } else {
      // A removal ahead of every summary of its tenant: no name to keep, but its version still holds.
      sql.run(
        `INSERT INTO _substrat_registry_tenants
           (tenant_id, slug, name, name_search, status, jurisdiction, created_at, provisioned_by_tenant, scope_count, hostname_count, version, as_of)
         VALUES (?, '', '', '', ?, '', ?, NULL, 0, 0, ?, ?)`,
        s.tenantId, REGISTRY_TENANT_DELETED, asOf, s.version, asOf,
      );
    }
    return { applied: true };
  }
  const t = s.tenant;
  sql.run(
    `INSERT INTO _substrat_registry_tenants
       (tenant_id, slug, name, name_search, status, jurisdiction, created_at, provisioned_by_tenant, scope_count, hostname_count, version, as_of, deleting_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id) DO UPDATE SET slug = excluded.slug, name = excluded.name, name_search = excluded.name_search,
       status = excluded.status, jurisdiction = excluded.jurisdiction, created_at = excluded.created_at,
       provisioned_by_tenant = excluded.provisioned_by_tenant, scope_count = excluded.scope_count,
       hostname_count = excluded.hostname_count, version = excluded.version, as_of = excluded.as_of, deleting_at = excluded.deleting_at`,
    s.tenantId, t.slug, t.name, searchFold(t.name), t.status, t.jurisdiction, t.createdAt, t.provisionedByTenant,
    t.scopeCount, t.hostnameCount, s.version, asOf, t.deletingAt ?? null,
  );
  return { applied: true };
}

/** One tenant as the list holds it, and when that was true. */
export interface RegistryTenantEntry extends RegistryTenant {
  tenantId: string;
  asOf: string;
}

export interface RegistryTenantPage {
  tenants: RegistryTenantEntry[];
  /** The oldest `asOf` among the rows: the whole page was true at least then. Null on an empty page. */
  asOf: string | null;
  consistency: 'eventual';
  /** The last tenant id of the page, to pass as `after`; null on the last page. */
  nextCursor: string | null;
}

export interface RegistryTenantQuery {
  /** A slug prefix, or a part of the name, case-insensitive. */
  search?: string;
  /** One status; by default every status but `deleted`. */
  status?: string;
  /** Tenants provisioned by this one (D-80). */
  provisionedByTenant?: string;
  /** Resume after this tenant id. */
  after?: string;
  limit: number;
}

/**
 * A page of the list, in tenant id order. The search is a slug prefix (a range, so the slug index
 * serves it) or a part of the name (`instr` over the folded name, never `LIKE`: a Durable Object's SQLite refuses a
 * pattern past 50 bytes).
 */
export function listRegistryTenantsIn(sql: SwitchSql, q: RegistryTenantQuery): RegistryTenantPage {
  if (!Number.isSafeInteger(q.limit) || q.limit < 1 || q.limit > REGISTRY_TENANTS_PAGE_MAX) {
    throw new Error(`registry tenants: a page is 1 to ${REGISTRY_TENANTS_PAGE_MAX} tenants, got ${q.limit}`);
  }
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (q.status !== undefined) {
    where.push('status = ?');
    params.push(q.status);
  } else {
    where.push('status <> ?');
    params.push(REGISTRY_TENANT_DELETED);
  }
  if (q.provisionedByTenant !== undefined) {
    where.push('provisioned_by_tenant = ?');
    params.push(q.provisionedByTenant);
  }
  const search = q.search === undefined ? undefined : searchFold(q.search.trim());
  if (search) {
    where.push('((slug >= ? AND slug < ?) OR instr(name_search, ?) > 0)');
    params.push(search, search + String.fromCharCode(0xffff), search);
  }
  if (q.after !== undefined) {
    where.push('tenant_id > ?');
    params.push(q.after);
  }
  const rows = sql.all(
    `SELECT tenant_id, slug, name, status, jurisdiction, created_at, provisioned_by_tenant, scope_count, hostname_count, as_of, deleting_at
     FROM _substrat_registry_tenants WHERE ${where.join(' AND ')} ORDER BY tenant_id LIMIT ?`,
    ...params, q.limit + 1,
  );
  const page = rows.slice(0, q.limit);
  const tenants: RegistryTenantEntry[] = page.map((r) => ({
    tenantId: String(r.tenant_id),
    slug: String(r.slug),
    name: String(r.name),
    status: String(r.status),
    jurisdiction: String(r.jurisdiction),
    createdAt: String(r.created_at),
    provisionedByTenant: r.provisioned_by_tenant === null ? null : String(r.provisioned_by_tenant),
    scopeCount: Number(r.scope_count),
    hostnameCount: Number(r.hostname_count),
    deletingAt: r.deleting_at === null || r.deleting_at === undefined ? null : String(r.deleting_at),
    asOf: String(r.as_of),
  }));
  const asOf = tenants.reduce<string | null>((oldest, t) => (oldest === null || t.asOf < oldest ? t.asOf : oldest), null);
  return { tenants, asOf, consistency: 'eventual', nextCursor: rows.length > q.limit ? tenants[tenants.length - 1]!.tenantId : null };
}
