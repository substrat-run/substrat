/**
 * Step 3b of the directory split (K-68, directory split; rfc/tenant-scale.md §12): DUAL-WRITE.
 * Every write to a row of the one directory (`ControlPlaneDO`) is also written to the object the
 * row is placed in after the split (`directory-placement.ts`): its tenant's `TenantDirectoryDO`, or
 * the `DirectoryRegistryDO`. The directory stays the only thing anything reads and the only place
 * anything is decided. The objects are a copy, written after the directory's transaction commits.
 *
 * **Off by default.** `DIRECTORY_MIRROR` unset (or `off`) installs nothing, so a directory writes
 * exactly what it wrote before this file existed. `all`, or a comma list of tables, switches it on.
 *
 * **Capture is triggers, as the routing read model's is (#3395).** An `AFTER INSERT/UPDATE/DELETE`
 * trigger on each mirrored table appends (table, key, target object) to `directory_mirror_outbox` in
 * the same transaction as the change, so no write path is missed and a path added later is covered
 * without anyone remembering to. The triggers only append: no JSON is read and no constraint can be
 * met (the outbox's key is its rowid), because a trigger that can fail is a directory write that can
 * fail. The row itself is NOT copied: a `vertical_versions` manifest copied into an outbox would
 * double the directory's largest writes and could carry a row past the object row limit.
 *
 * **The flush sends the CURRENT row, stamped with a version.** When the outermost directory method
 * returns, the flush reads a batch of the outbox and, in the same synchronous transaction, bumps the
 * directory's mirror version (one row a batch, not a row a write) and reads each key's row as it
 * stands. Every change in the batch carries that version. The invariant that makes this correct:
 * a row sent with version `v` reflects every directory write made before `v` was taken, and every
 * write after it will be sent with a larger version. So the object applies a change only if its
 * version is larger than the one it holds for that key, and keeps a tombstone (`deleted`) for a key
 * it removed. Order and idempotency per row follow: a resend, a reordered delivery, or a second flush
 * of the same key after a crash applies once and never goes back.
 *
 * A key's target is decided twice: at write time, by the trigger (so a delete knows where to go),
 * and again at flush time over the current row, by the same SQL. A key the trigger sent to an object
 * the current row is no longer placed in (a scope moved to another tenant, a row deleted) is sent
 * there as a delete. A row no object takes (a tenant-placed row with no tenant, rfc §3's sweep-run
 * units) is counted, never sent: `unplaced` in the flush report.
 *
 * **What is retried.** A send that fails leaves its outbox rows; they go to the back of the outbox
 * (so one unreachable object never holds back the others), and the alarm retries after
 * `MIRROR_RETRY_MS`. Only what an object confirmed is deleted from the outbox.
 *
 * **3c's backfill beside it** (`directory-mirror-backfill.ts`, behind `DIRECTORY_BACKFILL`). A backfill
 * page is read the same way: in one transaction, the rows and a new version (`takeMirrorVersion`),
 * then sent through the same `applyMirror`. A row written after the page was read has a larger version
 * and wins; one written before it is in the page already. A key deleted after the page was read left a
 * tombstone with a larger version, so the page cannot bring it back. The backfill and the dual-write
 * therefore need no coordination and no cursor shared between them. It drives itself from this
 * mirror's kick (`attachBackfill`), one pass after the outbox, and from the directory's alarm.
 *
 * **3d's comparison** (`directory-mirror-verify.ts`, behind `DIRECTORY_VERIFY`) reads, per owner, every
 * directory row whose `mirrorTargetsSql` names that owner (the same SQL the triggers and the flush use,
 * so the three cannot disagree about placement), and the object's own rows of the same key range, and
 * compares them key by key on `mirrorRowDigest`. A key with a row still in `directory_mirror_outbox`
 * for that object, or parked in it, or changed since the page was read, is in flight and reported
 * apart, not as a difference.
 */
import { REGISTRY_OWNER, tenantOwnerOf } from '@substrat-run/kernel';
import { DIRECTORY_PLACEMENT, type DirectoryObjectKind } from './directory-placement.js';
import type { MirrorClaimWork } from './directory-mirror-claims.js';
import type { MirrorCompareRequest, MirrorCompareResult } from './directory-mirror-verify.js';
import type { RouteSourceRead } from './route-read-model-publisher.js';
import { tableExists } from './table-exists.js';

/** The tables this owns in the directory. Excluded from a dump, kept across a restore. */
export const DIRECTORY_MIRROR_TABLE_GLOB = 'directory_mirror_*';
/** A crafted dump naming one of them is refused (`importDump`). */
export const isDirectoryMirrorTable = (name: string): boolean => name.toLowerCase().startsWith('directory_mirror_');

/** How soon a failed send is tried again, by the alarm. */
export const MIRROR_RETRY_MS = 10_000;
/** Outbox rows one batch reads, and one flush at most (the rest go on the next kick). */
export const MIRROR_BATCH = 100;
export const MIRROR_FLUSH_MAX_ROWS = 1_000;

// ---------------------------------------------------------------------------
// Where a row goes: one SQL expression per target, over a row named `ref` (`NEW`, `OLD` or `t`).
// Each yields an owner (`registry`, `tenant:<id>`, as the crossing ledger names them) or NULL.
// ---------------------------------------------------------------------------

/**
 * One target: its owner expression over a row named `ref`, and, per kind of owner it can name, an
 * INDEXED filter for the rows it names for one such owner (3c's backfill reads a tenant's rows with
 * it; `? IN (targets)` is ANDed beside it, so the filter narrows the read and never decides it).
 * A tenant filter binds the tenant id `binds` times.
 */
interface TargetSql {
  (ref: string): string;
  rows: { registry?: RowsFilter; tenant?: RowsFilter };
}
type RowsFilter = (ref: string) => { sql: string; binds: number };
const target = (sql: (ref: string) => string, rows: TargetSql['rows']): TargetSql => Object.assign(sql, { rows });

const tenantPrefix = tenantOwnerOf('');
const byTenantId: RowsFilter = (ref) => ({ sql: `${ref}."tenant_id" = ?`, binds: 1 });
const REGISTRY = target(() => `'${REGISTRY_OWNER}'`, { registry: () => ({ sql: '1', binds: 0 }) });
const TENANT = target((ref) => `'${tenantPrefix}' || ${ref}."tenant_id"`, { tenant: byTenantId });
/** rfc §3: "written in the object that changes (D or G)": a tenant's row in D, a platform row in G. */
const TENANT_OR_REGISTRY = target(
  (ref) => `CASE WHEN ${ref}."tenant_id" IS NULL THEN '${REGISTRY_OWNER}' ELSE '${tenantPrefix}' || ${ref}."tenant_id" END`,
  { registry: (ref) => ({ sql: `${ref}."tenant_id" IS NULL`, binds: 0 }), tenant: byTenantId },
);
const VIA_CONNECTION = target(
  (ref) => `'${tenantPrefix}' || (SELECT c.tenant_id FROM _substrat_connections c WHERE c.id = ${ref}."connection_id")`,
  { tenant: (ref) => ({ sql: `${ref}."connection_id" IN (SELECT c.id FROM _substrat_connections c WHERE c.tenant_id = ?)`, binds: 1 }) },
);
const viaScope = (column: string): TargetSql =>
  target((ref) => `'${tenantPrefix}' || (SELECT s.tenant_id FROM scopes s WHERE s.scope_id = ${ref}."${column}")`, {
    tenant: (ref) => ({ sql: `${ref}."${column}" IN (SELECT s.scope_id FROM scopes s WHERE s.tenant_id = ?)`, binds: 1 }),
  });
/** `tenant:<id>` is its tenant's; `scope:<id>` its scope's tenant's; `directory:epoch` is the store's own. */
const LIFECYCLE_SUBJECT = target(
  (ref) =>
    `CASE WHEN ${ref}."subject" GLOB 'tenant:*' THEN ${ref}."subject"
        WHEN ${ref}."subject" GLOB 'scope:*' THEN '${tenantPrefix}' || (SELECT s.tenant_id FROM scopes s WHERE s.scope_id = substr(${ref}."subject", 7))
   END`,
  {
    // One IN on the key, not an OR of two: SQLite walks an IN list in key order, so a page ends at its
    // LIMIT; an OR of two lookups is sorted whole on every page (K-68 A2).
    tenant: (ref) => ({
      sql: `${ref}."subject" IN (SELECT '${tenantPrefix}' || ? UNION ALL SELECT 'scope:' || s.scope_id FROM scopes s WHERE s.tenant_id = ?)`,
      binds: 2,
    }),
  },
);

export interface MirrorRoute {
  targets: readonly TargetSql[];
  /**
   * 3c's indexed filter for the whole route, in place of the OR of its targets' (`mirrorOwnerRowsSql`):
   * for a route of several targets whose OR no index reads in key order. It may name more rows than the
   * targets do, never fewer; `? IN (targets)` beside it decides.
   */
  rows?: TargetSql['rows'];
  /** Why the route is not the placement's default, for the PR's owner list. */
  note?: string;
}

/** Placed tables whose route is not the default for their placement. */
const ROUTE_OVERRIDES: Readonly<Record<string, MirrorRoute | { notMirrored: string }>> = {
  tenants: { targets: [REGISTRY, TENANT], note: 'G keeps the projection §7.3 sends a status to; D is authoritative' },
  _substrat_access_log: { notMirrored: 'a log: written once, in the directory, until K-68 3f moves its window (RETIRED_MIRROR_ROUTES)' },
  _substrat_admin_log: { notMirrored: 'a log: written once, in the directory, until K-68 3f moves its window (RETIRED_MIRROR_ROUTES)' },
  _substrat_ops_failures: { targets: [TENANT_OR_REGISTRY] },
  _substrat_markup_schedule: { targets: [TENANT_OR_REGISTRY], note: 'G for defaults (no tenant); per-tenant rows in D' },
  _substrat_connection_secrets: { targets: [VIA_CONNECTION] },
  _substrat_connection_keys: { targets: [VIA_CONNECTION] },
  _substrat_connector_state: { targets: [VIA_CONNECTION] },
  scope_lifecycle_receipts: { targets: [viaScope('scope_id')] },
  scope_tenant_asks: { targets: [viaScope('scope_id')] },
  scope_lifecycle_failures: { targets: [viaScope('scope_id')] },
  _substrat_scope_object_reads: { targets: [viaScope('scope_id')] },
  lifecycle_revisions: {
    targets: [LIFECYCLE_SUBJECT],
    note: '`directory:epoch` is not mirrored: each object mints its own epoch (directory-placement.ts)',
  },
  peer_bindings: {
    targets: [TENANT, viaScope('target_scope_id')],
    // K-68 A2: the tenant's own bindings and those of every tenant that binds into one of its scopes, as
    // one IN on the key's first column, so a page is read in key order: the OR of the two targets was
    // sorted whole on every page. The other tenants' bindings into elsewhere are read and left out, from
    // the page's cursor on: a page that fills before another tenant's key range never reaches it, so a
    // fill walks such a tenant's bindings once (again only for a page ending inside its range, which takes
    // a page of its bindings into this tenant). No key-ordered read is narrower: a binding into this
    // tenant may sit anywhere in its owner's key order, and a row-value IN is not read as an index lookup.
    rows: {
      tenant: (ref) => ({
        sql:
          `${ref}."tenant_id" IN (SELECT ? UNION ALL SELECT p.tenant_id FROM peer_bindings p` +
          ` WHERE p.target_scope_id IN (SELECT s.scope_id FROM scopes s WHERE s.tenant_id = ?))`,
        binds: 2,
      }),
    },
    note: 'a cross-tenant binding lives in both tenants’ objects (placement: "both" read as both tenants)',
  },
  // Each object ships its own logs to the lake (K-70): copying the directory's queue would ship twice.
  _substrat_directory_outbox: { notMirrored: 'each object keeps and ships its own lake outbox (K-70)' },
  _substrat_directory_capture: { notMirrored: 'each object switches its own lake capture (K-70)' },
  _substrat_directory_archive: { notMirrored: 'each object records where its own admin archive began (K-70)' },
  _substrat_directory_prune_cursor: { notMirrored: 'each object resumes its own verified admin-log prune (K-70)' },
  _substrat_admin_archive_keys: { notMirrored: 'each object mints the archive keys of the admin rows it seals and ships (K-70)' },
  // K-67: a hold lasts a minute and is taken in the object the delivery's record is written in.
  scope_sign_in_holds: { notMirrored: 'a transient hold on one sign-in delivery, held where the record is written: the tenant’s object once its scopes are cut over (K-67, #4133)' },
  scope_sign_in_detached: { notMirrored: 'a transient record of a detached sign-in delivery, beside the holds (#4134)' },
  outside_connector_starts: { notMirrored: 'a lease on one call into an outside connector release, gone when the call returns (#2614)' },
  outside_connector_deliveries: { notMirrored: 'the release stamped on an outside connector delivery still owed, gone when it settles (#2614)' },
};

/**
 * K-68 3b, amended: the logs the dual-write copied row by row and no longer does. Nothing in an object reads
 * them, no flip moves them (they are in no `CUTOVER_TABLES` family), and the copy cost more rows than the log:
 * an access row was 12 rows written with its copy, an admin row 18, and each drained mark and retention prune
 * was copied again. Each is now written once, in the directory, which stays the only place that holds the
 * whole log and the only one that ships it (K-70).
 *
 * **The directory's rows are the only complete ones.** A copy an object holds stopped at the deploy that
 * retired the route, and is never compared (`DirectoryVerify` and the flip's gates say "not mirrored"), so
 * nothing may drop the directory's rows believing an object has them: K-68 3f moves each log's window into
 * the object that owns it, inside the flip's fence, before the directory stops writing it.
 *
 * The route stays here for one reason: a change queued before the deploy is still delivered as it was
 * placed, so the old copies end where the triggers stopped and none is sent again. To go back, move an
 * entry to `ROUTE_OVERRIDES`; the backfill then refills that table alone (#5289).
 */
export const RETIRED_MIRROR_ROUTES: Readonly<Record<string, MirrorRoute>> = {
  _substrat_access_log: { targets: [TENANT_OR_REGISTRY] },
  _substrat_admin_log: { targets: [TENANT_OR_REGISTRY] },
};

/** What a status says for each retired table, so a report never reads its absence as "equal". */
export const NOT_MIRRORED: readonly { table: string; reason: string }[] = Object.keys(RETIRED_MIRROR_ROUTES).map((table) => ({
  table,
  reason: 'not mirrored: the directory holds the only complete copy until K-68 3f moves it',
}));

/** The route of a mirrored table, or null for one no object takes a copy of. */
export function mirrorRouteOf(table: string): MirrorRoute | null {
  const placement = DIRECTORY_PLACEMENT[table];
  if (!placement) throw new Error(`directory mirror: ${table} has no placement (K-68)`);
  const override = ROUTE_OVERRIDES[table];
  if (override) return 'notMirrored' in override ? null : override;
  switch (placement.to) {
    case 'lake':
      return null;
    case 'registry':
      return { targets: [REGISTRY] };
    case 'tenant':
      return { targets: [TENANT] };
    case 'both':
      throw new Error(`directory mirror: ${table} is placed in both objects and has no route saying which rows go where`);
  }
}

/** Every table the mirror can copy, in placement order. */
export const MIRRORED_TABLES: readonly string[] = Object.keys(DIRECTORY_PLACEMENT).filter((t) => mirrorRouteOf(t) !== null);

/** The owner expressions of one row: what the triggers append and what 3d's comparison reads. */
export function mirrorTargetsSql(table: string, ref: string): string[] {
  // A retired route places only what was queued before it retired (`readCurrent`).
  const route = mirrorRouteOf(table) ?? RETIRED_MIRROR_ROUTES[table] ?? null;
  if (!route) throw new Error(`directory mirror: ${table} is not mirrored`);
  return route.targets.map((t) => t(ref));
}

/**
 * 3c: the indexed filter for the rows of `table` one owner of `kind` takes, OR-ed over the table's
 * targets, or null when no target of the table names that kind of owner (the table is not filled
 * there). A tenant filter binds the tenant id `binds` times; a registry filter binds nothing.
 */
export function mirrorOwnerRowsSql(table: string, ref: string, kind: DirectoryObjectKind): { sql: string; binds: number } | null {
  const route = mirrorRouteOf(table);
  if (!route) throw new Error(`directory mirror: ${table} is not mirrored`);
  const whole = route.rows?.[kind];
  if (whole) return whole(ref);
  if (route.rows) return null;
  const filters = route.targets.map((t) => t.rows[kind]?.(ref)).filter((f): f is { sql: string; binds: number } => f !== undefined);
  if (filters.length === 0) return null;
  return { sql: filters.map((f) => `(${f.sql})`).join(' OR '), binds: filters.reduce((n, f) => n + f.binds, 0) };
}

/** The object kind an owner names. */
export const objectKindOfOwner = (owner: string): DirectoryObjectKind => (owner === REGISTRY_OWNER ? 'registry' : 'tenant');

/**
 * The switch as the control plane's environment spells it: unset, empty or `off` mirrors nothing;
 * `all` mirrors every table; otherwise a comma list of `MIRRORED_TABLES`. A name it does not know
 * is refused rather than ignored, so a typo cannot read as "on".
 */
export function parseDirectoryMirror(value: unknown): string[] {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '' || text === 'off') return [];
  if (text === 'all') return [...MIRRORED_TABLES];
  // A retired table named in a list is left out, not refused: the list was right when it was written.
  const names = [...new Set(text.split(',').map((s) => s.trim()).filter((s) => s !== ''))].filter((n) => !(n in RETIRED_MIRROR_ROUTES));
  const unknown = names.filter((n) => !MIRRORED_TABLES.includes(n));
  if (unknown.length > 0) throw new Error(`directory mirror: unknown or unmirrored table ${unknown.join(', ')} (or all, or off)`);
  return names;
}

// ---------------------------------------------------------------------------
// The directory's half: tables, triggers, the flush.
// ---------------------------------------------------------------------------

/**
 * K-68 A2: the indexes a tenant's page of a mirrored table is read on (`readOwnerRows`, 3c's backfill
 * and 3d's comparison). A page is `WHERE <the owner filter> AND (key) > (cursor) ORDER BY key LIMIT ?`,
 * and without an index on (tenant_id, key) each page either sorted all of the tenant's rows in the table
 * or walked the key's index rejecting other tenants' rows on the way. With one, a page is an index range
 * that ends at its LIMIT. The plan probe (`test/directory-query-plans.test.ts`) found 26 such reads and
 * refuses any of them coming back; the two these do not answer, `lifecycle_revisions` and `peer_bindings`,
 * were an OR of two lookups and are one IN on the key instead (their `rows` above).
 *
 * Built by the directory only, after its schema (`buildDirectorySchema`), never in a directory object:
 * an object holds one tenant, so its pages are its own rows already. Each is `IF NOT EXISTS`, so a
 * directory that holds them builds nothing, and one that does not reads each table once, and once more
 * for the sort that feeds the index, and writes an entry per row (`test/directory-page-indexes.test.ts`
 * measures it). No table is rewritten.
 *
 * A key column equal to the filter (`_substrat_meter_days_woken`'s `tenant_id`) is not repeated: equality
 * on it orders nothing. `_substrat_connection_grants` is keyed by an expression
 * (`MIRROR_DECLARED_KEYS`), so its index names the same expression. The three tables a connection holds
 * (`_substrat_connection_secrets`, `_keys`, `_connector_state`) carry no tenant: their page finds the
 * tenant's connections through `_substrat_connections_mirror_page` and then searches their own key.
 */
export const MIRROR_PAGE_INDEXES: readonly string[] = [
  ['_substrat_markup_schedule', 'tenant_id, id'],
  ['scope_studio_admissions', 'tenant_id, scope_id'],
  ['orgs', 'tenant_id, org_id'],
  ['_substrat_model_usage', 'tenant_id, id'],
  ['_substrat_build_usage', 'tenant_id, build_id'],
  ['_substrat_connect_links', 'tenant_id, id'],
  ['_substrat_findings', 'tenant_id, id'],
  ['_substrat_finding_rules', 'tenant_id, id'],
  ['_substrat_support_grants', 'tenant_id, id'],
  ['_substrat_scope_storage', 'tenant_id, scope_id, day'],
  ['_substrat_scope_attachment_storage', 'tenant_id, scope_id, day'],
  ['_substrat_scope_store_storage', 'tenant_id, scope_id, binding, day'],
  ['scope_reconcile_marks', 'tenant_id, scope_id'],
  ['pass_receipt_priors', 'tenant_id, receipt_admin_id'],
  ['hostnames', 'tenant_id, hostname'],
  ['_substrat_connections', 'tenant_id, id'],
  ['_substrat_connection_grants', "tenant_id, connection_id, permission, COALESCE(scope_id, '')"],
  ['_substrat_connection_entity_grants', 'tenant_id, connection_id, permission, scope_id'],
  ['_substrat_subject_keys', 'tenant_id, scope_id, subject_id'],
  ['_substrat_scope_storage_attempts', 'tenant_id, scope_id'],
  ['_substrat_scope_objects', 'tenant_id, object_id'],
  ['_substrat_meter_days_woken', 'tenant_id, day'],
].map(([table, columns]) => `CREATE INDEX IF NOT EXISTS ${table}_mirror_page ON ${table} (${columns})`);

const OUTBOX = 'directory_mirror_outbox';
const STATE = 'directory_mirror_state';
const TABLES = 'directory_mirror_tables';
/** Owners whose registry claim work is not drained yet; 3c's backfill records into it as the flush does. */
export const MIRROR_CLAIMS_DUE_TABLE = 'directory_mirror_claims_due';
const CLAIMS_DUE = MIRROR_CLAIMS_DUE_TABLE;
/** A row while staff has stopped the mirror (`DirectoryMirror.stop`), whatever `DIRECTORY_MIRROR` says. */
const STOP = 'directory_mirror_stop';

const SOURCE_DDL = [
  // Append-only: `id` is the rowid, so no trigger insert can meet a constraint. No index: the flush
  // reads by id and acks by id, so an index would be one more row written for every directory write.
  `CREATE TABLE IF NOT EXISTS ${OUTBOX} (id INTEGER PRIMARY KEY, tbl TEXT NOT NULL, row_key TEXT NOT NULL, target TEXT NOT NULL)`,
  // `version` only grows: a flush batch (or a 3c backfill page) takes the next one. Kept across a
  // restore (it describes the objects, not the directory), so a version is never handed out twice.
  `CREATE TABLE IF NOT EXISTS ${STATE} (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, restored_at TEXT)`,
  // Which tables mirror, and since when: a row written before `since` reached no object (3c fills it).
  `CREATE TABLE IF NOT EXISTS ${TABLES} (tbl TEXT PRIMARY KEY, since TEXT NOT NULL)`,
  // Owners whose object handed back registry claim work (part 2): drained after the rows, page by
  // page until the object has none, so work beyond one page, or a round that failed, is never left
  // waiting for that tenant's next write. A row per owner with work, written once until it is done.
  `CREATE TABLE IF NOT EXISTS ${CLAIMS_DUE} (owner TEXT PRIMARY KEY, since TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ${STOP} (id INTEGER PRIMARY KEY CHECK (id = 1), stopped_at TEXT NOT NULL, stopped_by TEXT NOT NULL)`,
];

export const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const triggerName = (verb: 'i' | 'u' | 'd', table: string): string => `dmirror_${verb}_${table}`;

/**
 * A key term naming a nullable column, keyed as `COALESCE(column, '')`: a key must hold no NULL, since
 * no cursor resumes after one (`readOwnerRows`), and `IS` and ordering would treat it apart.
 */
const COALESCED = 'coalesce:';

/**
 * The tables that declare no primary key but a UNIQUE key every store derives from the row itself,
 * keyed by it rather than by `rowid`, which each store assigns on its own. K-68 step 3e moves such a
 * table only once it is keyed here: a row first written in a tenant object would otherwise take a rowid
 * the directory may already have given another tenant's row.
 *
 * - `_substrat_connection_grants`: one row per (connection, permission, target), the target `''` for the
 *   tenant-wide grant, exactly as its unique index `_substrat_connection_grants_key` holds it in the
 *   directory and in every tenant object (the same DDL). A re-grant upserts the same key.
 */
export const MIRROR_DECLARED_KEYS: Readonly<Record<string, readonly string[]>> = {
  _substrat_connection_grants: ['connection_id', 'permission', `${COALESCED}scope_id`],
};

/** A table's key: its declared primary key, in order, a declared key (`MIRROR_DECLARED_KEYS`), or its rowid. */
export function mirrorKeyColumns(sql: SqlStorage, table: string): string[] {
  const cols = sql.exec(`SELECT name, pk FROM pragma_table_info(?)`, table).toArray() as { name: string; pk: number }[];
  if (cols.length === 0) throw new Error(`directory mirror: no table ${table}`);
  const pk = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  if (pk.length > 0) return pk;
  const declared = MIRROR_DECLARED_KEYS[table];
  return declared ? [...declared] : ['rowid'];
}

/**
 * A saved key cursor (a backfill's or a comparison's `after`) as the table is keyed now, or null to read
 * the table from its start. A cursor saved before the table took a declared key holds its rowid, one value
 * where the key now has three (`_substrat_connection_grants`): bound as it is, SQLite refuses the row value,
 * and the owner would fail on it at every retry. A page is versioned and idempotent, and a comparison runs
 * again anyway, so reading the table again is safe.
 */
export function mirrorCursorOf(after: string | null, keys: readonly string[]): MirrorValue[] | null {
  if (after === null) return null;
  const cursor = JSON.parse(after) as MirrorValue[];
  return Array.isArray(cursor) && cursor.length === keys.length ? cursor : null;
}

/** One key term's SQL over `ref` (a table alias), or over the bare table when `ref` is null. */
export function mirrorKeyTermSql(term: string, ref: string | null): string {
  const at = ref === null ? '' : `${ref}.`;
  if (term === 'rowid') return `${at}rowid`;
  if (term.startsWith(COALESCED)) return `COALESCE(${at}${quoteIdent(term.slice(COALESCED.length))}, '')`;
  return `${at}${quoteIdent(term)}`;
}

/** The `WHERE` that finds a key's row, its values bound in key order. */
export const mirrorKeyWhereSql = (keys: readonly string[], ref: string | null): string =>
  keys.map((k) => `${mirrorKeyTermSql(k, ref)} ${k === 'rowid' ? '=' : 'IS'} ?`).join(' AND ');

/** A row's key as the triggers spell it (`row_key`): the change key every side compares. */
export const mirrorKeySql = (keys: readonly string[], ref: string): string =>
  `json_array(${keys.map((k) => mirrorKeyTermSql(k, ref)).join(', ')})`;

/**
 * A key written before its table was keyed by `MIRROR_DECLARED_KEYS` (its `rowid`, one value), as the
 * declared key, read off the change's row, which drops its `rowid`. Null for such a delete: the table's
 * rows are replaced by an upsert, never deleted, and a replacement row was captured under its own key.
 * Any other change is answered as it is.
 */
export function rekeyedMirrorChange(change: MirrorChange): MirrorChange | null {
  const declared = MIRROR_DECLARED_KEYS[change.table];
  if (!declared || (JSON.parse(change.key) as unknown[]).length === declared.length) return change;
  if (change.row === null) return null;
  const { rowid: _rowid, ...row } = change.row;
  const key = declared.map((k) => (k.startsWith(COALESCED) ? (row[k.slice(COALESCED.length)] ?? '') : (row[k] ?? null)));
  return { table: change.table, key: JSON.stringify(key), row };
}

/**
 * A row as a capture read returns it (`SELECT t.*, [t.rowid AS "__mirror_rowid",] <targets> AS
 * "__mirror_t<i>"`, and 3c's `"__mirror_key"`): the row an object applies, and the owners its targets
 * name. One decoder for the flush and the backfill, so the two cannot disagree about a row's shape.
 */
export function decodeMirrorRow(table: string, found: Record<string, unknown>): { row: Record<string, MirrorValue>; owners: Set<string> } {
  const row: Record<string, MirrorValue> = {};
  const owners = new Set<string>();
  for (const [column, value] of Object.entries(found)) {
    if (column.startsWith('__mirror_t')) {
      if (typeof value === 'string') owners.add(value);
      continue;
    }
    if (column === '__mirror_key') continue;
    if (value instanceof ArrayBuffer) throw new Error(`directory mirror: ${table}.${column} holds a BLOB, which the mirror does not carry`);
    row[column === '__mirror_rowid' ? 'rowid' : column] = value as MirrorValue;
  }
  return { row, owners };
}

/**
 * 3d: a row's digest, the same on both sides: SHA-256 over the row's columns in name order, so a
 * column order that differs between a directory and an object built later does not read as a change.
 */
export async function mirrorRowDigest(row: Record<string, MirrorValue>): Promise<string> {
  const text = JSON.stringify(Object.keys(row).sort().map((k) => [k, row[k]]));
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(bytes.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The triggers one table needs, spelled as `sqlite_master` keeps them (compared text for text). */
export function directoryMirrorTriggerSql(sql: SqlStorage, table: string): { name: string; sql: string }[] {
  const keys = mirrorKeyColumns(sql, table);
  const rows = (ref: string) => mirrorTargetsSql(table, ref).map((target) => `SELECT ${mirrorKeySql(keys, ref)} AS k, ${target} AS x`);
  // UNION, not UNION ALL: an update that changes neither key nor target appends one row, not two.
  const append = (refs: string[]) =>
    `INSERT INTO ${OUTBOX} (tbl, row_key, target) SELECT '${table}', k, x FROM (${refs.flatMap(rows).join(' UNION ')}) WHERE x IS NOT NULL;`;
  const t = quoteIdent(table);
  return [
    { name: triggerName('i', table), sql: `CREATE TRIGGER ${triggerName('i', table)} AFTER INSERT ON ${t} BEGIN ${append(['NEW'])} END` },
    { name: triggerName('u', table), sql: `CREATE TRIGGER ${triggerName('u', table)} AFTER UPDATE ON ${t} BEGIN ${append(['OLD', 'NEW'])} END` },
    { name: triggerName('d', table), sql: `CREATE TRIGGER ${triggerName('d', table)} AFTER DELETE ON ${t} BEGIN ${append(['OLD'])} END` },
  ];
}

/**
 * The DDL of every trigger whose name matches `glob`, as `sqlite_master` keeps it, by name: one read
 * of the schema for an installer that compares a few hundred triggers, where a lookup per trigger read
 * the whole schema each time (`sqlite_master` has no index), about 320,000 rows a cold start.
 */
export function heldTriggerSql(sql: SqlStorage, glob: string): Map<string, string> {
  const rows = sql.exec(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name GLOB ?`, glob).toArray() as { name: string; sql: string }[];
  return new Map(rows.map((r) => [r.name, r.sql]));
}

function dropTriggers(sql: SqlStorage, table: string): void {
  for (const verb of ['i', 'u', 'd'] as const) sql.exec(`DROP TRIGGER IF EXISTS ${triggerName(verb, table)}`);
}

/** Switch the mirror off on a directory that had it: its triggers go; its queue and version stay. */
export function uninstallDirectoryMirror(sql: SqlStorage): void {
  // One read on every construction of a directory that never had the mirror, not 3 drops a table.
  const triggers = sql.exec(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'dmirror_*'`).toArray() as { name: string }[];
  for (const { name } of triggers) sql.exec(`DROP TRIGGER IF EXISTS ${quoteIdent(name)}`);
  if (tableExists(sql, TABLES)) sql.exec(`DELETE FROM ${TABLES}`);
}

/** Take the next version, inside the caller's transaction (a flush batch, a 3c backfill page). */
export function takeMirrorVersion(sql: SqlStorage): number {
  sql.exec(`UPDATE ${STATE} SET version = version + 1 WHERE id = 1`);
  return Number((sql.exec(`SELECT version FROM ${STATE} WHERE id = 1`).one() as { version: number }).version);
}

/** A column value as the directory stores it. The directory holds no BLOB column (checked on read). */
export type MirrorValue = string | number | null;

/** One key's change, as an object applies it: the row as it stands, or null for a delete. */
export interface MirrorChange {
  table: string;
  /** The key's values as a JSON array, in the table's key order (`mirrorKeyColumns`). */
  key: string;
  row: Record<string, MirrorValue> | null;
}

/** One send: every change carries the batch's version. */
export interface MirrorBatch {
  version: number;
  changes: MirrorChange[];
  /**
   * K-68 step 3e (`directory-cutover.ts`): the owner's directory reads were cut over when this batch
   * (or 3c page) was READ, so the tenant object writes the cut-over tables first and the directory's
   * copy of them is only its fallback. The object drops those tables' changes from such a batch: a
   * copy the directory took while it lagged would otherwise overwrite what the object wrote first.
   * Absent everywhere the cut-over is off, which is what an object from before step 3e reads.
   */
  first?: true;
  /**
   * With `first`: the tables the owner writes first, as its flip on froze them. A batch with `first`
   * and none (a directory from before the second family) means role definitions alone.
   */
  firstTables?: string[];
  /**
   * A 3c page only: the key ranges the page read whole, per table. In each, the directory held no key of the
   * owner's other than the page's own changes when the page took its version, so the object removes the keys
   * it holds there that the page lacks and that it took at an older version (`directory-mirror-apply.ts`), only
   * when the batch also says `removes`:
   * a row the directory deleted while the dual-write was stopped or off, which no change will ever carry. Never
   * a table the owner writes first (`first`), and never a range the read did not finish.
   */
  ranges?: MirrorRange[];
  /**
   * `DIRECTORY_REFILL_REMOVE` was on in the directory that sent this batch, a flush batch as much as a 3c page.
   * A removal the object parked (`directory-mirror-apply.ts`) is retried only after a batch that says so; after
   * any other, the parked removal is dropped and the copy stays, so off removes nothing, parked or not, and
   * 3d still reports the copy as extra. Absent from a directory with the switch off, or from before it.
   */
  removes?: true;
}

/** One table's key range a 3c page read whole: `(after, upTo]` in key order, null `after` from the start, null `upTo` to the end. */
export interface MirrorRange {
  table: string;
  after: string | null;
  upTo: string | null;
}

/** Keys of a mirrored table an object writes itself and the directory never sends: never compared, never removed. */
export const MIRROR_OBJECT_OWN_ROWS: Readonly<Record<string, string>> = { lifecycle_revisions: `t."subject" = 'directory:epoch'` };

/** The `first` fields of a batch or 3c page for an owner whose cut-over tables are `tables` (null: not cut over). */
export function firstFieldsOf(tables: readonly string[] | null): { first?: true; firstTables?: string[] } {
  return tables && tables.length > 0 ? { first: true, firstTables: [...tables] } : {};
}

/** What an object did with a batch (`applyMirrorBatch`). */
export interface MirrorApplyResult {
  applied: number;
  /** Already held at this version or a later one. */
  stale: number;
  /** Refused by the object's schema (a parent not there yet, mostly), kept and retried there. */
  parked: number;
  /** Rows parked earlier that applied this time. */
  healed: number;
  /** Rows the apply wrote in the object, as its cursors counted them. */
  rowsWritten: number;
  /** A tenant object's open claim work (part 2, `directory-mirror-claims.ts`), retried after every send. */
  claims?: MirrorClaimWork;
  /**
   * A 3c page's `ranges`: keys the object removed for this answer, for the pass's own report only. What staff
   * read is the object's own count (`MirrorTargetStatus.removed`): an answer can be lost after the removal.
   */
  removed?: number;
  /** A range held more than one page removes or reads: the page must be sent again before its cursor moves. */
  rangesCut?: true;
  /** Parked removals this batch dropped because it did not say `removes` (the switch off): their copies stay. */
  droppedRemovals?: number;
}

/** What one round of claim work did (`MirrorSender.settleClaims`). */
export interface MirrorClaimReport {
  /** Crossings driven to `done`, and to `failed` (a refusal: a difference for 3d, not a decision). */
  claimed: number;
  refused: number;
  released: number;
  /** Calls that threw; the work stays recorded in its object and is handed back on the next send. */
  errors: number;
}

/** How the directory reaches the objects: an RPC stub per owner on Cloudflare. */
export interface MirrorSender {
  send(owner: string, batch: MirrorBatch): Promise<MirrorApplyResult>;
  /** Drive the claim work the objects handed back: every release, then every crossing, then the releases left. */
  settleClaims?(work: readonly { owner: string; claims: MirrorClaimWork }[]): Promise<MirrorClaimReport>;
  /** One page of a tenant object's open claim work, asked again until it is empty. */
  claimWork?(owner: string): Promise<MirrorClaimWork>;
  /** 3d (`directory-mirror-verify.ts`): an object's rows of one key range, compared with the directory's digests. */
  compare?(owner: string, req: MirrorCompareRequest): Promise<MirrorCompareResult>;
  /** 3d: a tenant object's route reads, one per hostname. */
  routeSources?(owner: string, hostnames: readonly string[]): Promise<RouteSourceRead[]>;
  /** 3d: the registry's version fields, by version id. */
  versionPolicies?(ids: readonly string[]): Promise<Record<string, unknown>[]>;
  /** 3d: the registry's serving-policy entries, by vertical slug. */
  servingPolicies?(slugs: readonly string[]): Promise<(Record<string, unknown> | null)[]>;
}

/** How many owners one flush drains claim work for, and how many pages each at most. */
export const MIRROR_CLAIM_OWNERS_PER_FLUSH = 20;
export const MIRROR_CLAIM_PAGES_PER_OWNER = 10;

export interface MirrorFlush {
  /** Outbox rows read and acknowledged. */
  read: number;
  acked: number;
  /** Changes sent, and what the objects did with them. */
  sent: number;
  applied: number;
  stale: number;
  parked: number;
  healed: number;
  /** Rows the directory had no object for (a tenant-placed row without a tenant). */
  unplaced: number;
  /** The registry claims the batches' objects handed back, driven after each batch. */
  claims: MirrorClaimReport;
  /** Rows written by the flush itself, in the directory (version, acks) and in the objects. */
  rowsWrittenDirectory: number;
  rowsWrittenObjects: number;
  /** Stopped because a directory method was running; that method's return restarts it. */
  deferred: boolean;
  /** Owners whose send failed this flush; their rows went to the back of the outbox. */
  failed: string[];
}

export interface MirrorStatus {
  enabled: true;
  tables: { table: string; since: string }[];
  version: number;
  restoredAt: string | null;
  queued: number;
  oldestQueuedId: number | null;
  /** Owners whose registry claim work is not drained yet. */
  claimsDue: number;
  /** Tables an object may hold an old copy of that is no longer kept level (`RETIRED_MIRROR_ROUTES`). */
  notMirrored: readonly { table: string; reason: string }[];
}

/** Who stopped the mirror, and when. */
export interface MirrorStop {
  at: string;
  by: string;
}

interface OutboxRow {
  id: number;
  tbl: string;
  row_key: string;
  target: string;
}

interface ReadBatch {
  ids: number[];
  version: number;
  /** Per owner: its changes, and the outbox ids they stand for. */
  byOwner: Map<string, { changes: MirrorChange[]; ids: number[]; first: readonly string[] | null }>;
  unplaced: number;
}

const emptyFlush = (): MirrorFlush => ({
  read: 0, acked: 0, sent: 0, applied: 0, stale: 0, parked: 0, healed: 0, unplaced: 0,
  claims: { claimed: 0, refused: 0, released: 0, errors: 0 },
  rowsWrittenDirectory: 0, rowsWrittenObjects: 0, deferred: false, failed: [],
});

/** One pass of 3c's backfill (`directory-mirror-backfill.ts`), as the mirror drives it. */
export interface MirrorBackfillPass {
  /** Pages sent and acknowledged, and the rows they carried. */
  pages: number;
  rows: number;
  /** Owners this pass finished filling, and owners whose page an object refused (retried later). */
  filled: number;
  failed: number;
  /** A page recorded registry claim work, which the flush after the pass drains. */
  claims: boolean;
  /** Work is left: the next pass is due at `nextAt`. */
  more: boolean;
  nextAt: number | null;
  /** Stopped because a directory method was running; that method's return starts the next pass. */
  deferred: boolean;
  rowsWrittenDirectory: number;
  rowsWrittenObjects: number;
}

/** What the mirror needs of 3c's backfill (and 3d's comparison): whether a pass is wanted, and one pass. */
export interface MirrorBackfillRunner {
  wanted(): boolean;
  pass(): Promise<MirrorBackfillPass>;
}

export interface DirectoryMirrorOptions {
  sql: SqlStorage;
  /** The mirrored tables (`parseDirectoryMirror`), non-empty. */
  tables: readonly string[];
  sender: MirrorSender;
  transaction: <T>(fn: () => T) => T;
  /** No directory method is running, so a read sees only committed writes. */
  quiet: () => boolean;
  /** Arm the directory's alarm no later than `at` (an earlier one is kept). */
  armRetry: (at: number) => Promise<void>;
  now?: () => number;
}

/** The directory's half, one per `ControlPlaneDO` instance while the switch is on. */
export class DirectoryMirror {
  /** `DIRECTORY_REFILL_REMOVE`, set by the backfill attached to this mirror: every batch says whether it is on. */
  refillRemoves = false;
  private readonly sql: SqlStorage;
  private readonly keys = new Map<string, string[]>();
  private flushing: Promise<unknown> | null = null;
  private again = false;
  private retryAfter = 0;
  /** The last flush's account, for status and tests. */
  last: MirrorFlush | null = null;

  /**
   * The work that rides this mirror's kick, in attach order: 3c's backfill where `DIRECTORY_BACKFILL`
   * is on, 3d's comparison where `DIRECTORY_VERIFY` is. `due` is set on attach, by the alarm
   * (`retry`), and after a deferred pass.
   */
  private readonly runners: { runner: MirrorBackfillRunner; due: boolean }[] = [];

  /**
   * K-68 step 3e: the tables an owner writes first while its directory reads are cut over, or null
   * (`directory-cutover.ts` sets it), asked inside the transaction that reads a batch or a 3c page.
   * Null while the cut-over is off.
   */
  firstOf: ((owner: string) => readonly string[] | null) | null = null;

  readonly options: DirectoryMirrorOptions;
  /** Set while staff has stopped the mirror; held in storage too, so a restart keeps it (`install`). */
  private stop_: MirrorStop | null = null;

  constructor(options: DirectoryMirrorOptions) {
    this.sql = options.sql;
    // The flush, the backfill and the comparison each ask `quiet` before every batch and page, so a stop
    // reaches a pass already running at its next one.
    this.options = { ...options, quiet: () => this.stop_ === null && options.quiet() };
  }

  /** The stop in force, or null. */
  stopped(): MirrorStop | null {
    return this.stop_;
  }

  /**
   * Stop mirroring now, in this live object, in the caller's transaction. `DIRECTORY_MIRROR` is read once,
   * when the object is built, and a changed secret does not rebuild it at once: on 2026-12-22 the directory
   * went on mirroring for four minutes after the switch was off. The triggers go, so nothing more is queued,
   * and nothing more is sent than the batch in flight. What is queued stays. Like the switch, a stop loses
   * the changes made while it holds: `resume` takes a new `since`, and the backfill fills again.
   */
  stop(by: string): void {
    this.stop_ ??= { at: new Date(this.now()).toISOString(), by };
    this.sql.exec(`INSERT OR IGNORE INTO ${STOP} (id, stopped_at, stopped_by) VALUES (1, ?, ?)`, this.stop_.at, this.stop_.by);
    uninstallDirectoryMirror(this.sql);
  }

  /** The stop as storage holds it: on construction, and after a transaction that rolled a stop or resume back. */
  readStop(): MirrorStop | null {
    const row = this.sql.exec(`SELECT stopped_at, stopped_by FROM ${STOP} WHERE id = 1`).toArray()[0] as { stopped_at: string; stopped_by: string } | undefined;
    return (this.stop_ = row ? { at: row.stopped_at, by: row.stopped_by } : null);
  }

  /** Lift a stop, in the caller's transaction. The caller arms the alarm for the backfill it makes due. */
  resume(): void {
    this.sql.exec(`DELETE FROM ${STOP}`);
    this.install();
  }

  /** 3c, 3d: drive this runner from the mirror's own kick, one pass at a time, after the outbox. */
  attachBackfill(runner: MirrorBackfillRunner): void {
    this.runners.push({ runner, due: runner.wanted() });
  }

  /** A runner wants a pass now (the caller arms the alarm so it gets one). */
  backfillWanted(): boolean {
    return this.stop_ === null && this.runners.some((r) => r.runner.wanted());
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /**
   * Create the tables and hold the triggers to the switch, in the caller's transaction: a table
   * switched on gets its triggers and `since = now`, one switched off loses them. Writes nothing
   * when nothing changed. Run on construction and after a restore (whose drops took the triggers).
   */
  install(): { enabled: string[]; disabled: string[] } {
    for (const stmt of SOURCE_DDL) this.sql.exec(stmt);
    this.sql.exec(`INSERT OR IGNORE INTO ${STATE} (id, version, restored_at) VALUES (1, 0, NULL)`);
    if (this.readStop()) {
      uninstallDirectoryMirror(this.sql);
      return { enabled: [], disabled: [] };
    }
    const before = new Set((this.sql.exec(`SELECT tbl FROM ${TABLES}`).toArray() as { tbl: string }[]).map((r) => r.tbl));
    const want = new Set(this.options.tables);
    const enabled: string[] = [];
    const disabled: string[] = [];
    const at = new Date(this.now()).toISOString();
    const held = heldTriggerSql(this.sql, 'dmirror_*');
    for (const table of MIRRORED_TABLES) {
      if (!want.has(table)) {
        dropTriggers(this.sql, table);
        if (before.has(table)) {
          this.sql.exec(`DELETE FROM ${TABLES} WHERE tbl = ?`, table);
          disabled.push(table);
        }
        continue;
      }
      for (const t of directoryMirrorTriggerSql(this.sql, table)) {
        if (held.get(t.name) === t.sql) continue;
        this.sql.exec(`DROP TRIGGER IF EXISTS ${t.name}`);
        this.sql.exec(t.sql);
      }
      if (!before.has(table)) {
        this.sql.exec(`INSERT INTO ${TABLES} (tbl, since) VALUES (?, ?)`, table, at);
        enabled.push(table);
      }
    }
    // A retired table this directory copied: its triggers go and so does its switch-on record, as for a table
    // switched off. Its queued changes are still sent; the objects' copies and the directory's rows stay.
    for (const table of Object.keys(RETIRED_MIRROR_ROUTES)) {
      if (!before.has(table)) continue;
      dropTriggers(this.sql, table);
      this.sql.exec(`DELETE FROM ${TABLES} WHERE tbl = ?`, table);
      disabled.push(table);
    }
    return { enabled, disabled };
  }

  /** A restore replaced the directory: every object now differs from it until 3c fills them again. */
  markRestored(): void {
    this.sql.exec(`UPDATE ${STATE} SET restored_at = ? WHERE id = 1`, new Date(this.now()).toISOString());
  }

  /** Rows queued to send to the other objects (a plain read, for staff). */
  queuedCount(): number {
    return Number((this.sql.exec(`SELECT COUNT(*) AS n FROM ${OUTBOX}`).one() as { n: number }).n);
  }

  /** When the send retry set after a failed send is due, or null when none is held (in memory; a plain read). */
  retryAt(): number | null {
    return this.retryAfter > 0 ? this.retryAfter : null;
  }

  pending(): boolean {
    return (
      this.sql.exec(`SELECT 1 FROM ${OUTBOX} LIMIT 1`).toArray().length > 0 ||
      this.sql.exec(`SELECT 1 FROM ${CLAIMS_DUE} LIMIT 1`).toArray().length > 0
    );
  }

  status(): MirrorStatus {
    const state = this.sql.exec(`SELECT version, restored_at FROM ${STATE} WHERE id = 1`).one() as { version: number; restored_at: string | null };
    const q = this.sql.exec(`SELECT COUNT(*) AS n, MIN(id) AS oldest FROM ${OUTBOX}`).one() as { n: number; oldest: number | null };
    return {
      enabled: true,
      tables: (this.sql.exec(`SELECT tbl, since FROM ${TABLES} ORDER BY tbl`).toArray() as { tbl: string; since: string }[]).map((r) => ({ table: r.tbl, since: r.since })),
      version: Number(state.version),
      restoredAt: state.restored_at,
      queued: Number(q.n),
      oldestQueuedId: q.oldest === null ? null : Number(q.oldest),
      claimsDue: Number((this.sql.exec(`SELECT COUNT(*) AS n FROM ${CLAIMS_DUE}`).one() as { n: number }).n),
      notMirrored: NOT_MIRRORED,
    };
  }

  private keyColumns(table: string): string[] {
    let keys = this.keys.get(table);
    if (!keys) {
      keys = mirrorKeyColumns(this.sql, table);
      this.keys.set(table, keys);
    }
    return keys;
  }

  /**
   * An outbox key as the table is keyed now. One queued before its table was keyed by
   * `MIRROR_DECLARED_KEYS` names a `rowid`: the row it names, keyed as declared, or null when no row
   * holds that rowid any more (an upsert replaced it, and the replacement was queued under its own key).
   */
  private currentKeyOf(table: string, key: string): string | null {
    const keys = this.keyColumns(table);
    if (!MIRROR_DECLARED_KEYS[table] || (JSON.parse(key) as unknown[]).length === keys.length) return key;
    const [rowid] = JSON.parse(key) as MirrorValue[];
    const found = this.sql.exec(`SELECT ${mirrorKeySql(keys, 't')} AS k FROM ${quoteIdent(table)} t WHERE t.rowid = ?`, rowid).toArray()[0] as { k: string } | undefined;
    return found?.k ?? null;
  }

  /** The row a key names as it stands, and the owners it is placed in now. */
  private readCurrent(table: string, key: string): { row: Record<string, MirrorValue> | null; owners: Set<string> } {
    const keys = this.keyColumns(table);
    const values = JSON.parse(key) as MirrorValue[];
    const where = mirrorKeyWhereSql(keys, 't');
    const targets = mirrorTargetsSql(table, 't').map((expr, i) => `${expr} AS "__mirror_t${i}"`);
    const rowid = keys[0] === 'rowid' ? ', t.rowid AS "__mirror_rowid"' : '';
    const found = this.sql.exec(`SELECT t.*${rowid}, ${targets.join(', ')} FROM ${quoteIdent(table)} t WHERE ${where}`, ...values).toArray()[0] as
      | Record<string, unknown>
      | undefined;
    if (!found) return { row: null, owners: new Set() };
    return decodeMirrorRow(table, found);
  }

  /** One batch, read in one transaction: the version, then each key's current row. */
  private readBatch(limit: number, only?: string): ReadBatch | null {
    const rows = (only === undefined
      ? this.sql.exec(`SELECT id, tbl, row_key, target FROM ${OUTBOX} ORDER BY id LIMIT ?`, limit)
      : this.sql.exec(`SELECT id, tbl, row_key, target FROM ${OUTBOX} WHERE target = ? ORDER BY id LIMIT ?`, only, limit)
    ).toArray() as unknown as OutboxRow[];
    if (rows.length === 0) return null;
    const version = takeMirrorVersion(this.sql);
    const byOwner: ReadBatch['byOwner'] = new Map();
    const current = new Map<string, ReturnType<DirectoryMirror['readCurrent']>>();
    const seen = new Set<string>();
    let unplaced = 0;
    for (const r of rows) {
      // 3e: read in the batch's transaction, so the flag and the rows are of the same moment.
      const slot = byOwner.get(r.target) ?? { changes: [], ids: [], first: this.firstOf?.(r.target) ?? null };
      byOwner.set(r.target, slot);
      slot.ids.push(r.id);
      const rowKey = this.currentKeyOf(r.tbl, r.row_key);
      if (rowKey === null) continue;
      // Once per (owner, key) a batch, in the order the keys were first written.
      const once = `${r.target}\u0000${r.tbl}\u0000${rowKey}`;
      if (seen.has(once)) continue;
      seen.add(once);
      const keyId = `${r.tbl}\u0000${rowKey}`;
      let now = current.get(keyId);
      if (!now) {
        now = this.readCurrent(r.tbl, rowKey);
        current.set(keyId, now);
        if (now.row && now.owners.size === 0) unplaced += 1;
      }
      slot.changes.push({ table: r.tbl, key: rowKey, row: now.owners.has(r.target) ? now.row : null });
    }
    return { ids: rows.map((r) => r.id), version, byOwner, unplaced };
  }

  /**
   * Send what the outbox holds, batch by batch, up to `maxRows`. Throws once every send it started
   * has settled when any was refused: what an object confirmed is acknowledged, the rest has moved
   * to the back of the outbox.
   */
  async flush(maxRows = MIRROR_FLUSH_MAX_ROWS): Promise<MirrorFlush> {
    const out = emptyFlush();
    const failed = new Map<string, unknown>();
    await this.sendBatches(out, failed, maxRows);
    // The rows are in; the claims they made are host code's (rfc §7.3), never inside a transaction.
    if (!out.deferred) await this.drainClaims(out, failed);
    out.failed = [...failed.keys()];
    this.last = out;
    if (failed.size > 0) {
      const [first] = failed.values();
      throw new Error(`directory mirror: ${failed.size} object(s) refused a batch; retried from the alarm. First: ${String(first)}`);
    }
    return out;
  }

  /**
   * The outbox's rows, batch by batch, up to `maxRows`: what an object confirmed is acknowledged, the rest
   * moved to the back. With `only`, that owner's rows alone, and not held to `quiet` (`settleClaimsOf`).
   */
  private async sendBatches(out: MirrorFlush, failed: Map<string, unknown>, maxRows: number, only?: string): Promise<void> {
    while (out.read < maxRows) {
      if (only === undefined && !this.options.quiet()) {
        out.deferred = true;
        break;
      }
      const batch = this.options.transaction(() => this.readBatch(Math.min(MIRROR_BATCH, maxRows - out.read), only));
      if (!batch) break;
      out.rowsWrittenDirectory += 1; // the version
      out.read += batch.ids.length;
      out.unplaced += batch.unplaced;
      const owners = [...batch.byOwner.keys()].filter((owner) => !failed.has(owner));
      const settled = await Promise.allSettled(
        owners.map((owner) => {
          const slot = batch.byOwner.get(owner)!;
          return this.options.sender.send(owner, {
            version: batch.version, changes: slot.changes, ...firstFieldsOf(slot.first), ...(this.refillRemoves ? { removes: true as const } : {}),
          });
        }),
      );
      const ack: number[] = [];
      const back: number[] = [];
      const claimsDue: string[] = [];
      for (const [owner, slot] of batch.byOwner) {
        const i = owners.indexOf(owner);
        const r = i >= 0 ? settled[i]! : null;
        if (r && r.status === 'fulfilled') {
          ack.push(...slot.ids);
          out.sent += slot.changes.length;
          out.applied += r.value.applied;
          out.stale += r.value.stale;
          out.parked += r.value.parked;
          out.healed += r.value.healed;
          out.rowsWrittenObjects += r.value.rowsWritten;
          const claims = r.value.claims;
          if (claims && (claims.crossings.length > 0 || claims.releases.length > 0)) claimsDue.push(owner);
        } else {
          if (r && r.status === 'rejected') failed.set(owner, r.reason);
          back.push(...slot.ids);
        }
      }
      if (back.length > 0) {
        // To the back: fresh rows behind everything queued, the rows this attempt read removed.
        const list = JSON.stringify(back);
        out.rowsWrittenDirectory += this.options.transaction(() => {
          const moved = this.sql.exec(
            `INSERT INTO ${OUTBOX} (tbl, row_key, target) SELECT tbl, row_key, target FROM ${OUTBOX} WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`,
            list,
          ).rowsWritten;
          return moved + this.sql.exec(`DELETE FROM ${OUTBOX} WHERE id IN (SELECT value FROM json_each(?))`, list).rowsWritten;
        });
      }
      if (ack.length > 0) {
        // The owners with claim work are recorded due in the same transaction as the ack, so a row is
        // never acknowledged while the claims it made are scheduled nowhere.
        out.rowsWrittenDirectory += this.options.transaction(() => {
          const at = new Date(this.now()).toISOString();
          let n = 0;
          for (const owner of claimsDue) n += this.sql.exec(`INSERT OR IGNORE INTO ${CLAIMS_DUE} (owner, since) VALUES (?, ?)`, owner, at).rowsWritten;
          return n + this.sql.exec(`DELETE FROM ${OUTBOX} WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ack)).rowsWritten;
        });
        out.acked += ack.length;
      }
      // A batch that landed nothing while an object refuses: stop, and let the alarm try again.
      if (ack.length === 0 && failed.size > 0) break;
    }
  }

  /**
   * Drain the registry claim work of the owners recorded due, page by page, until each object reports
   * none. A round that throws, or settles nothing while work is left, is a failure: the owner stays
   * due and the flush throws, so the alarm retries it. A refusal settles its crossing and is progress.
   */
  private async drainClaims(out: MirrorFlush, failed: Map<string, unknown>): Promise<void> {
    const { sender } = this.options;
    if (!sender.settleClaims || !sender.claimWork) return;
    const due = this.sql.exec(`SELECT owner FROM ${CLAIMS_DUE} ORDER BY since, owner LIMIT ?`, MIRROR_CLAIM_OWNERS_PER_FLUSH).toArray() as { owner: string }[];
    for (const { owner } of due) {
      if (this.stop_) return;
      if (failed.has(owner)) continue;
      try {
        await this.claimsOf(owner, out);
      } catch (err) {
        console.error('directory mirror: registry claims failed, retried from the alarm', err);
        failed.set(owner, err);
      }
    }
  }

  /**
   * One owner's claim work, page by page (`drainClaims`): answers whether the owner has none left, and
   * throws when a round makes no progress.
   */
  private async claimsOf(owner: string, out: MirrorFlush): Promise<boolean> {
    const sender = this.options.sender;
    if (!sender.settleClaims || !sender.claimWork) return true;
    let empty = false;
    for (let page = 0; page < MIRROR_CLAIM_PAGES_PER_OWNER; page++) {
      if (this.stop_) return false;
      const work = await sender.claimWork(owner);
      if (work.crossings.length === 0 && work.releases.length === 0) {
        empty = true;
        break;
      }
      const c = await sender.settleClaims([{ owner, claims: work }]);
      out.claims.claimed += c.claimed;
      out.claims.refused += c.refused;
      out.claims.released += c.released;
      out.claims.errors += c.errors;
      if (c.errors > 0 || c.claimed + c.refused + c.released === 0) {
        throw new Error(`registry claim work of ${owner} made no progress (${c.errors} error(s))`);
      }
    }
    // Drained, or more pages than one flush gives an owner: those stay due for the next flush.
    if (empty) out.rowsWrittenDirectory += this.sql.exec(`DELETE FROM ${CLAIMS_DUE} WHERE owner = ?`, owner).rowsWritten;
    return empty;
  }

  /**
   * Settle one owner's claim work now, in the flush's turn, ahead of the order `drainClaims` keeps
   * (`since`). A name the owner released is free in the registry before another owner's claim of it is
   * settled, which that order cannot promise. The owner's rows still in the outbox are sent first, so a
   * removal written here (a holder that is not cut over) has reached its object and recorded its release.
   * Not held to `quiet`: it reads that owner's rows alone, each as it stands, as a flush would. Answers
   * whether nothing is left for the owner, in the outbox or as claim work.
   */
  async settleClaimsOf(owner: string): Promise<boolean> {
    return this.own(async () => {
      const out = emptyFlush();
      const failed = new Map<string, unknown>();
      await this.sendBatches(out, failed, MIRROR_FLUSH_MAX_ROWS, owner);
      if (failed.size > 0 || this.sql.exec(`SELECT 1 FROM ${OUTBOX} WHERE target = ? LIMIT 1`, owner).toArray().length > 0) return false;
      return this.claimsOf(owner, out);
    });
  }

  /**
   * Called when the directory's outermost method returns. One flush at a time: a kick during a
   * flush runs one more round after it. After a failure only the alarm retries (`retry`).
   */
  kick(): void {
    if (this.stop_) return;
    if (this.now() < this.retryAfter) return;
    if (this.flushing) {
      this.again = true;
      return;
    }
    const due = this.runners.some((r) => r.due);
    if (!due && !this.pending()) return;
    void this.own(async () => {
      let result: MirrorFlush;
      do {
        this.again = false;
        result = await this.flush();
        // 3c, 3d: one pass of each due runner after the outbox, never instead of it, and only while quiet.
        for (const slot of this.runners) {
          if (result.deferred || !slot.due) continue;
          slot.due = false;
          await this.backfillPass(slot);
        }
      } while (!result.deferred && (this.again || result.read >= MIRROR_FLUSH_MAX_ROWS));
      return result;
    }).catch(async (err) => {
      console.error('directory mirror: a send failed, retrying from the alarm', err);
      this.retryAfter = this.now() + MIRROR_RETRY_MS;
      await this.options.armRetry(this.now() + MIRROR_RETRY_MS).catch(() => undefined);
    });
  }

  /**
   * One backfill pass, then the flush that drains the claim work its pages recorded, then the alarm
   * for the next pass while work is left. A pass that a running method deferred is due again on that
   * method's return.
   */
  private async backfillPass(slot: { runner: MirrorBackfillRunner; due: boolean }): Promise<MirrorBackfillPass> {
    const pass = await slot.runner.pass();
    if (pass.deferred) slot.due = true;
    if (pass.claims) await this.flush();
    if (pass.more && !pass.deferred) await this.options.armRetry(pass.nextAt ?? this.now());
    return pass;
  }

  /** The alarm's half: lift the backoff, mark a backfill pass due, and flush. */
  retry(): void {
    this.retryAfter = 0;
    for (const slot of this.runners) if (slot.runner.wanted()) slot.due = true;
    this.kick();
  }

  /**
   * Run backfill passes until none is wanted, or one makes no progress (an owner waiting out its
   * retry, a running method): for a caller, and a test, that must see the fill land.
   */
  async settleBackfill(maxPasses = 10_000, runner?: MirrorBackfillRunner): Promise<MirrorBackfillPass[]> {
    const passes: MirrorBackfillPass[] = [];
    const slot = this.runners.find((r) => (runner ? r.runner === runner : true));
    if (!slot) return passes;
    const backfill = slot.runner;
    this.retryAfter = 0;
    for (let i = 0; i < maxPasses && backfill.wanted(); i++) {
      const pass = await this.own(() => this.backfillPass(slot));
      passes.push(pass);
      if (pass.deferred || (pass.pages === 0 && pass.filled === 0 && pass.failed === 0)) break;
    }
    return passes;
  }

  /** Wait until the outbox is drained, or a flush fails (for a caller, and a test, that must see it land). */
  async settle(): Promise<MirrorFlush | null> {
    this.retryAfter = 0;
    let last: MirrorFlush | null = null;
    while (this.pending()) {
      last = await this.own(() => this.flush());
      if (last.deferred) break;
    }
    return last;
  }

  private async own<T>(flush: () => Promise<T>): Promise<T> {
    while (this.flushing) await this.flushing.catch(() => undefined);
    const run = flush();
    this.flushing = run;
    try {
      return await run;
    } finally {
      this.flushing = null;
    }
  }
}

/**
 * The directory's mirror as its environment sets it: null (and every mirror trigger dropped) when
 * `DIRECTORY_MIRROR` is off, refused, or the objects are not bound; otherwise installed and ready to
 * kick. Called once, from `ControlPlaneDO`'s constructor.
 */
export function directoryMirrorFor(
  env: unknown,
  sender: MirrorSender | null,
  options: Omit<DirectoryMirrorOptions, 'tables' | 'sender'>,
): DirectoryMirror | null {
  let tables: string[];
  try {
    tables = parseDirectoryMirror(Reflect.get(env as object, 'DIRECTORY_MIRROR'));
  } catch (err) {
    console.error('directory mirror: DIRECTORY_MIRROR refused, the mirror stays off:', (err as Error).message);
    tables = [];
  }
  if (tables.length > 0 && !sender) {
    console.error('directory mirror: DIRECTORY_MIRROR is on but DIRECTORY_REGISTRY / TENANT_DIRECTORY are not bound; the mirror stays off');
  }
  if (tables.length === 0 || !sender) {
    options.transaction(() => uninstallDirectoryMirror(options.sql));
    return null;
  }
  const mirror = new DirectoryMirror({ ...options, tables, sender });
  options.transaction(() => mirror.install());
  return mirror;
}
