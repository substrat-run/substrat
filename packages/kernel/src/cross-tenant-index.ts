/**
 * K-68's cross-tenant index (owner decision 2026-12-10: built first, before the write cut-over, 3f):
 * one D1 database the staff lists and search read instead of the tenant objects. It holds one row per
 * tenant and one per hostname, each PROJECTED by the tenant's own directory object, so nothing in it is
 * decided here: a staff action opens the tenant's object, which is authoritative.
 *
 * D1 has no interactive transaction (rfc/tenant-scale.md §6), which is why the index is written by
 * projection and never by a read-decide-write. One projection is one `batch()`, which D1 runs as one
 * SQL transaction, and every statement in it is guarded by the projection's version, so:
 *
 * - a projection is a whole snapshot of one tenant (its row and every hostname it binds), and the
 *   index takes it or keeps what it has: a lower version than the row holds changes nothing, and the
 *   same version again changes nothing it did not already say. So a lost or repeated send is safe to
 *   send again, and the order sends land in does not matter;
 * - a tenant that is gone stays as a `deleted` row (a tombstone) carrying its version, so a stale
 *   projection sent before the delete cannot bring it back.
 *
 * A version is the projecting object's own counter, so two tenants' versions say nothing about each
 * other. A hostname that moved between tenants (released by one, claimed by another through the
 * registry, K-68) is settled by `as_of`, the time each object read what it sent.
 *
 * Every read says when its rows were true (`asOf`, `consistency: 'eventual'`): a projection is sent at
 * most every five minutes (D-77's bound), so the index trails the objects by that much.
 *
 * The schema is applied from code (`ensureCrossTenantIndexSchema`), every statement `IF NOT EXISTS`,
 * so the database needs no migration run before a deploy.
 */

/** The slice of a worker's `D1Database` the index uses: prepared statements and `batch()`. */
export interface CrossTenantIndexDb {
  prepare(sql: string): CrossTenantIndexStatement;
  batch(statements: CrossTenantIndexStatement[]): Promise<unknown[]>;
}
export interface CrossTenantIndexStatement {
  bind(...values: unknown[]): CrossTenantIndexStatement;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
}

export const CROSS_TENANT_INDEX_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS index_tenants (
    tenant_id TEXT PRIMARY KEY,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    jurisdiction TEXT NOT NULL,
    created_at TEXT NOT NULL,
    provisioned_by_tenant TEXT,
    scope_count INTEGER NOT NULL,
    hostname_count INTEGER NOT NULL,
    version INTEGER NOT NULL,
    as_of TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS index_tenants_slug ON index_tenants (slug)',
  'CREATE INDEX IF NOT EXISTS index_tenants_provisioned_by ON index_tenants (provisioned_by_tenant)',
  `CREATE TABLE IF NOT EXISTS index_hostnames (
    hostname TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    surface TEXT NOT NULL,
    status TEXT NOT NULL,
    version INTEGER NOT NULL,
    as_of TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS index_hostnames_tenant ON index_hostnames (tenant_id)',
];

/** The status a tenant that is gone keeps in the index, so an older projection cannot bring it back. */
export const CROSS_TENANT_INDEX_DELETED = 'deleted';

/** How many hostnames one projection carries; past it the tenant's projection is refused, never cut. */
export const CROSS_TENANT_INDEX_HOSTNAMES_MAX = 400;

/** One tenant's row, as its object reads it. */
export interface CrossTenantIndexTenant {
  slug: string;
  name: string;
  status: string;
  jurisdiction: string;
  createdAt: string;
  provisionedByTenant: string | null;
  scopeCount: number;
}

/** One hostname the tenant binds. */
export interface CrossTenantIndexHostname {
  hostname: string;
  scopeId: string;
  surface: string;
  status: string;
}

/**
 * A whole snapshot of one tenant, as its directory object sends it. `tenant: null` says the tenant is
 * gone: the index keeps a tombstone and drops its hostnames.
 */
export interface CrossTenantIndexProjection {
  tenantId: string;
  /** The projecting object's own counter: a higher one replaces a lower, never the other way. */
  version: number;
  /** When the object read what it sends, ISO 8601. */
  asOf: string;
  tenant: CrossTenantIndexTenant | null;
  hostnames: readonly CrossTenantIndexHostname[];
}

const schemaApplied = new WeakSet<object>();

/** Builds the index's tables once per binding and isolate. Every statement is `IF NOT EXISTS`. */
export async function ensureCrossTenantIndexSchema(db: CrossTenantIndexDb): Promise<void> {
  if (schemaApplied.has(db)) return;
  await db.batch(CROSS_TENANT_INDEX_DDL.map((sql) => db.prepare(sql)));
  schemaApplied.add(db);
}

function assertProjection(p: CrossTenantIndexProjection): void {
  if (!p.tenantId) throw new Error('cross-tenant index: a projection names its tenant');
  if (!Number.isSafeInteger(p.version) || p.version < 1) throw new Error(`cross-tenant index: a version is a positive integer, got ${p.version}`);
  if (Number.isNaN(Date.parse(p.asOf))) throw new Error(`cross-tenant index: asOf is a time, got ${p.asOf}`);
  if (p.tenant === null && p.hostnames.length > 0) throw new Error('cross-tenant index: a tenant that is gone binds no hostname');
  if (p.hostnames.length > CROSS_TENANT_INDEX_HOSTNAMES_MAX) {
    throw new Error(`cross-tenant index: ${p.hostnames.length} hostnames in one projection; at most ${CROSS_TENANT_INDEX_HOSTNAMES_MAX}`);
  }
}

/** True in a statement while no newer projection of the tenant is in the index. `?1` tenant, `?2` version. */
const NOT_SUPERSEDED = 'NOT EXISTS (SELECT 1 FROM index_tenants WHERE tenant_id = ?1 AND version > ?2)';

/**
 * The statements that apply one projection, in order, for one `batch()`. The tenant's row first, so
 * every hostname statement after it can ask whether this projection is still the newest.
 */
export function crossTenantIndexStatements(db: CrossTenantIndexDb, p: CrossTenantIndexProjection): CrossTenantIndexStatement[] {
  assertProjection(p);
  const t = p.tenant;
  const row = t === null
    // A tombstone keeps the last name and slug it had, so a staff read can still say what was deleted.
    ? db.prepare(
        `INSERT INTO index_tenants (tenant_id, slug, name, status, jurisdiction, created_at, provisioned_by_tenant, scope_count, hostname_count, version, as_of)
         VALUES (?1, '', '', ?3, '', ?4, NULL, 0, 0, ?2, ?4)
         ON CONFLICT (tenant_id) DO UPDATE SET status = excluded.status, scope_count = 0, hostname_count = 0, version = excluded.version, as_of = excluded.as_of
         WHERE excluded.version > index_tenants.version`,
      ).bind(p.tenantId, p.version, CROSS_TENANT_INDEX_DELETED, p.asOf)
    : db.prepare(
        `INSERT INTO index_tenants (tenant_id, slug, name, status, jurisdiction, created_at, provisioned_by_tenant, scope_count, hostname_count, version, as_of)
         VALUES (?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?2, ?11)
         ON CONFLICT (tenant_id) DO UPDATE SET slug = excluded.slug, name = excluded.name, status = excluded.status,
           jurisdiction = excluded.jurisdiction, created_at = excluded.created_at, provisioned_by_tenant = excluded.provisioned_by_tenant,
           scope_count = excluded.scope_count, hostname_count = excluded.hostname_count, version = excluded.version, as_of = excluded.as_of
         WHERE excluded.version > index_tenants.version`,
      ).bind(p.tenantId, p.version, t.slug, t.name, t.status, t.jurisdiction, t.createdAt, t.provisionedByTenant, t.scopeCount, p.hostnames.length, p.asOf);
  const statements = [
    row,
    // Every older row of this tenant goes; the snapshot's rows come back below at its version.
    db.prepare(`DELETE FROM index_hostnames WHERE tenant_id = ?1 AND version < ?2 AND ${NOT_SUPERSEDED}`).bind(p.tenantId, p.version),
  ];
  for (const h of p.hostnames) {
    statements.push(
      db.prepare(
        // A hostname another tenant holds is replaced only by a later reading (`as_of`), since two
        // tenants' versions are not comparable; this tenant's own row by a version not older.
        `INSERT INTO index_hostnames (hostname, tenant_id, scope_id, surface, status, version, as_of)
         SELECT ?3, ?1, ?4, ?5, ?6, ?2, ?7 WHERE ${NOT_SUPERSEDED}
         ON CONFLICT (hostname) DO UPDATE SET tenant_id = excluded.tenant_id, scope_id = excluded.scope_id, surface = excluded.surface,
           status = excluded.status, version = excluded.version, as_of = excluded.as_of
         WHERE (index_hostnames.tenant_id = excluded.tenant_id AND excluded.version >= index_hostnames.version)
            OR (index_hostnames.tenant_id <> excluded.tenant_id AND excluded.as_of > index_hostnames.as_of)`,
      ).bind(p.tenantId, p.version, h.hostname.toLowerCase(), h.scopeId, h.surface, h.status, p.asOf),
    );
  }
  return statements;
}

/** Applies one projection as one transaction. Safe to repeat, and to apply out of order. */
export async function applyCrossTenantIndexProjection(db: CrossTenantIndexDb, p: CrossTenantIndexProjection): Promise<void> {
  const statements = crossTenantIndexStatements(db, p);
  await ensureCrossTenantIndexSchema(db);
  await db.batch(statements);
}

/** One tenant as the index holds it, and when that was true. */
export interface CrossTenantIndexEntry {
  tenantId: string;
  slug: string;
  name: string;
  status: string;
  jurisdiction: string;
  createdAt: string;
  provisionedByTenant: string | null;
  scopeCount: number;
  hostnameCount: number;
  asOf: string;
}

export interface CrossTenantIndexPage {
  tenants: CrossTenantIndexEntry[];
  /** The oldest `asOf` among the rows: the whole page was true at least then. Null on an empty page. */
  asOf: string | null;
  consistency: 'eventual';
  /** The last tenant id of the page, to pass as `after`; null on the last page. */
  nextCursor: string | null;
}

export interface CrossTenantIndexQuery {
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

export const CROSS_TENANT_INDEX_PAGE_MAX = 200;

interface TenantRow {
  tenant_id: string;
  slug: string;
  name: string;
  status: string;
  jurisdiction: string;
  created_at: string;
  provisioned_by_tenant: string | null;
  scope_count: number;
  hostname_count: number;
  as_of: string;
}

/**
 * A page of the index's tenants, in tenant id order. The search is a slug prefix (a range, so the
 * slug index serves it) or a part of the name (`instr`, never `LIKE`: a pattern from input is what a
 * Durable Object's SQLite refuses past 50 bytes).
 */
export async function readCrossTenantIndex(db: CrossTenantIndexDb, q: CrossTenantIndexQuery): Promise<CrossTenantIndexPage> {
  if (!Number.isSafeInteger(q.limit) || q.limit < 1 || q.limit > CROSS_TENANT_INDEX_PAGE_MAX) {
    throw new Error(`cross-tenant index: a page is 1 to ${CROSS_TENANT_INDEX_PAGE_MAX} tenants, got ${q.limit}`);
  }
  await ensureCrossTenantIndexSchema(db);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.status !== undefined) {
    where.push('status = ?');
    params.push(q.status);
  } else {
    where.push('status <> ?');
    params.push(CROSS_TENANT_INDEX_DELETED);
  }
  if (q.provisionedByTenant !== undefined) {
    where.push('provisioned_by_tenant = ?');
    params.push(q.provisionedByTenant);
  }
  const search = q.search?.trim().toLowerCase();
  if (search) {
    where.push(`((slug >= ? AND slug < ?) OR instr(lower(name), ?) > 0)`);
    params.push(search, search + String.fromCharCode(0xffff), search);
  }
  if (q.after !== undefined) {
    where.push('tenant_id > ?');
    params.push(q.after);
  }
  const { results = [] } = await db
    .prepare(
      `SELECT tenant_id, slug, name, status, jurisdiction, created_at, provisioned_by_tenant, scope_count, hostname_count, as_of
       FROM index_tenants WHERE ${where.join(' AND ')} ORDER BY tenant_id LIMIT ?`,
    )
    .bind(...params, q.limit + 1)
    .all<TenantRow>();
  const page = results.slice(0, q.limit);
  const tenants = page.map((r) => ({
    tenantId: r.tenant_id,
    slug: r.slug,
    name: r.name,
    status: r.status,
    jurisdiction: r.jurisdiction,
    createdAt: r.created_at,
    provisionedByTenant: r.provisioned_by_tenant,
    scopeCount: Number(r.scope_count),
    hostnameCount: Number(r.hostname_count),
    asOf: r.as_of,
  }));
  const asOf = tenants.reduce<string | null>((oldest, t) => (oldest === null || t.asOf < oldest ? t.asOf : oldest), null);
  return { tenants, asOf, consistency: 'eventual', nextCursor: results.length > q.limit ? page[page.length - 1]!.tenant_id : null };
}

/** Which tenant the index says binds a hostname, and when that was true; null where none does. */
export async function lookupCrossTenantIndexHostname(
  db: CrossTenantIndexDb,
  hostname: string,
): Promise<{ hostname: string; tenantId: string; scopeId: string; surface: string; status: string; asOf: string; consistency: 'eventual' } | null> {
  await ensureCrossTenantIndexSchema(db);
  const { results = [] } = await db
    .prepare('SELECT hostname, tenant_id, scope_id, surface, status, as_of FROM index_hostnames WHERE hostname = ?')
    .bind(hostname.toLowerCase())
    .all<{ hostname: string; tenant_id: string; scope_id: string; surface: string; status: string; as_of: string }>();
  const r = results[0];
  return r ? { hostname: r.hostname, tenantId: r.tenant_id, scopeId: r.scope_id, surface: r.surface, status: r.status, asOf: r.as_of, consistency: 'eventual' } : null;
}
