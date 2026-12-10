/**
 * K-68: a tenant's directory object projects itself into the cross-tenant index — the one D1
 * database staff lists and hostname lookups read instead of walking tenants
 * (`packages/kernel/src/cross-tenant-index.ts`).
 *
 * The object counts its changes to the three tables the index carries (`tenants`, `hostnames`,
 * `scopes`) with triggers, and a write that changed them arms the object's alarm. The alarm sends one
 * whole snapshot of the tenant, at most once an interval, so a change is in the index within one
 * interval of its write (D-77's five-minute bound). An object at rest is never woken (D-79).
 *
 * The alarm is shared with the D-78 export: each job keeps its own due time, and the alarm is set to
 * the earlier of the two (`armDirectoryObjectAlarm`).
 *
 * Off unless the deployment sets `CROSS_TENANT_INDEX_PROJECT=on` AND binds `CROSS_TENANT_INDEX`.
 */
import {
  applyCrossTenantIndexProjection,
  CROSS_TENANT_INDEX_HOSTNAMES_MAX,
  type CrossTenantIndexDb,
  type CrossTenantIndexHostname,
  type CrossTenantIndexProjection,
} from '@substrat-run/kernel';
import type { Jurisdiction } from '@substrat-run/contracts';

/** Shortest time between two projections of one object: one minute inside D-77's five. */
const DEFAULT_INTERVAL_MS = 4 * 60_000;
/** How long a failed projection is waited out first; doubled per failure in a row, up to the interval. */
const DEFAULT_RETRY_MS = 60_000;

export interface DirectoryIndexConfig {
  db: CrossTenantIndexDb;
  /** Shortest time between two projections of one object. */
  intervalMs: number;
  /** How long a failed projection is waited out. */
  retryMs: number;
}

/** The environment the control plane gives its directory objects; every field optional. */
export interface DirectoryIndexEnv {
  CROSS_TENANT_INDEX_PROJECT?: string;
  CROSS_TENANT_INDEX?: CrossTenantIndexDb;
}

/** The projection's configuration from the environment, or null when it is off. */
export function directoryIndexConfigOf(env: unknown): DirectoryIndexConfig | null {
  const e = (env ?? {}) as DirectoryIndexEnv;
  if (e.CROSS_TENANT_INDEX_PROJECT !== 'on' || !e.CROSS_TENANT_INDEX) return null;
  return { db: e.CROSS_TENANT_INDEX, intervalMs: DEFAULT_INTERVAL_MS, retryMs: DEFAULT_RETRY_MS };
}

// ── state ───────────────────────────────────────────────────────────────────────────────────────

/** The projection's own row. Not exported by D-78 and not counted as a change by it. */
export const DIRECTORY_INDEX_STATE_TABLE = '_substrat_directory_index';
/** The tables whose changes the index carries. */
const INDEXED_TABLES = ['tenants', 'hostnames', 'scopes'] as const;

const STATE_DDL = [
  `CREATE TABLE IF NOT EXISTS ${DIRECTORY_INDEX_STATE_TABLE} (
    id                INTEGER PRIMARY KEY CHECK (id = 1),
    change_seq        INTEGER NOT NULL DEFAULT 0,
    projected_seq     INTEGER NOT NULL DEFAULT 0,
    projected_at      TEXT,
    projected_version INTEGER NOT NULL DEFAULT 0,
    projected_live    INTEGER NOT NULL DEFAULT 0,
    due_at            TEXT,
    attempted_at      TEXT,
    failures          INTEGER NOT NULL DEFAULT 0,
    last_error        TEXT
  )`,
  `INSERT OR IGNORE INTO ${DIRECTORY_INDEX_STATE_TABLE} (id) VALUES (1)`,
];

interface StateRow {
  change_seq: number;
  projected_seq: number;
  projected_at: string | null;
  projected_version: number;
  projected_live: number;
  due_at: string | null;
  attempted_at: string | null;
  failures: number;
  last_error: string | null;
}

/** What a tenant object knows about its projections. */
export interface DirectoryIndexState {
  changeSeq: number;
  projectedSeq: number;
  projectedAt: string | null;
  projectedVersion: number;
  /** Whether the last projection carried a live tenant, so a missing row now is a removal. */
  projectedLive: boolean;
  dueAt: string | null;
  attemptedAt: string | null;
  failures: number;
  lastError: string | null;
}

const hasTable = (sql: SqlStorage, name: string): boolean =>
  sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, name).toArray().length > 0;

const readRow = (sql: SqlStorage): StateRow =>
  sql.exec(`SELECT * FROM ${DIRECTORY_INDEX_STATE_TABLE} WHERE id = 1`).one() as unknown as StateRow;

/** The state row, or null where the projection was never on. Reads only. */
export function readDirectoryIndexState(sql: SqlStorage): DirectoryIndexState | null {
  if (!hasTable(sql, DIRECTORY_INDEX_STATE_TABLE)) return null;
  const r = readRow(sql);
  return {
    changeSeq: r.change_seq, projectedSeq: r.projected_seq, projectedAt: r.projected_at, projectedVersion: r.projected_version,
    projectedLive: r.projected_live === 1, dueAt: r.due_at, attemptedAt: r.attempted_at, failures: r.failures, lastError: r.last_error,
  };
}

/** An alarm that ran with the projection off clears its due time, so a later switch on arms afresh. */
export function clearDirectoryIndexDue(sql: SqlStorage): void {
  if (hasTable(sql, DIRECTORY_INDEX_STATE_TABLE)) sql.exec(`UPDATE ${DIRECTORY_INDEX_STATE_TABLE} SET due_at = NULL WHERE id = 1 AND due_at IS NOT NULL`);
}

/**
 * Build the state row and the triggers that count changes to the indexed tables. Run in a tenant
 * object's constructor, only with the projection on. Every statement is `IF NOT EXISTS`.
 */
export function ensureDirectoryIndexProjection(sql: SqlStorage): void {
  for (const stmt of STATE_DDL) sql.exec(stmt);
  for (const table of INDEXED_TABLES) {
    if (!hasTable(sql, table)) continue;
    for (const op of ['INSERT', 'UPDATE', 'DELETE'] as const) {
      sql.exec(
        `CREATE TRIGGER IF NOT EXISTS "${DIRECTORY_INDEX_STATE_TABLE}_${op.toLowerCase()}_${table}" AFTER ${op} ON "${table}" ` +
          `BEGIN UPDATE ${DIRECTORY_INDEX_STATE_TABLE} SET change_seq = change_seq + 1 WHERE id = 1; END`,
      );
    }
  }
}

// ── the one alarm ───────────────────────────────────────────────────────────────────────────────

/** The D-78 export's state table, whose due time shares the alarm. */
const EXPORT_STATE_TABLE = '_substrat_directory_export';

/**
 * Set the object's one alarm to the earliest due time either job holds (the D-78 export's, this
 * projection's), or leave it alone when neither is due. Each job's own arm sets the alarm to its own
 * time, so this runs after them and wins.
 */
export function armDirectoryObjectAlarm(storage: DurableObjectStorage): void {
  const due: number[] = [];
  for (const table of [EXPORT_STATE_TABLE, DIRECTORY_INDEX_STATE_TABLE]) {
    if (!hasTable(storage.sql, table)) continue;
    const [r] = storage.sql.exec(`SELECT due_at FROM ${table} WHERE id = 1 AND due_at IS NOT NULL`).toArray();
    if (r) due.push(Date.parse(String(r.due_at)));
  }
  if (due.length > 0) void storage.setAlarm(Math.min(...due));
}

function setDue(sql: SqlStorage, dueMs: number): void {
  sql.exec(`UPDATE ${DIRECTORY_INDEX_STATE_TABLE} SET due_at = ? WHERE id = 1`, new Date(dueMs).toISOString());
}

/**
 * After a write: record when the next projection is due if the indexed tables changed since the last
 * one and none is due yet. Due at once for an object never projected, else one interval after the last.
 * One single-row read when nothing is owed. The caller sets the alarm (`armDirectoryObjectAlarm`).
 */
export function armDirectoryIndexProjection(sql: SqlStorage, config: Pick<DirectoryIndexConfig, 'intervalMs'>, nowMs: number): void {
  const r = readRow(sql);
  // Due already, unless the time has passed: an alarm that ran with the projection off, or was lost,
  // leaves a time behind that no alarm will clear.
  if (r.due_at !== null && Date.parse(r.due_at) >= nowMs) return;
  if (r.projected_at !== null && r.change_seq <= r.projected_seq) return;
  setDue(sql, r.projected_at === null ? nowMs : Math.max(nowMs, Date.parse(r.projected_at) + config.intervalMs));
}

// ── the projection ──────────────────────────────────────────────────────────────────────────────

/** Whose object this is: only a bound tenant object in the `global` jurisdiction projects. */
export interface DirectoryIndexIdentity {
  tenantId: string | null;
  jurisdiction: Jurisdiction;
}

/**
 * Whether this object projects: a bound tenant object in the `global` jurisdiction, the only one
 * provisioning makes today. A tenant held in a jurisdiction is not copied into a database outside it.
 */
export const projectsFrom = (id: DirectoryIndexIdentity): boolean => id.tenantId !== null && id.jurisdiction === 'global';

export type DirectoryIndexOutcome =
  | { projected: { version: number; changeSeq: number; live: boolean; hostnames: number } }
  | { skipped: 'unchanged' | 'not-due' | 'unbound' | 'jurisdiction' | 'absent' | 'too-many-hostnames' }
  | { failed: string };

/**
 * The tenant as its object holds it, read with no await in between. `tenant: null` when the object
 * holds no row for it.
 */
export function readDirectoryIndexSnapshot(
  sql: SqlStorage,
  tenantId: string,
  jurisdiction: Jurisdiction,
): { changeSeq: number; tenant: CrossTenantIndexProjection['tenant']; hostnames: CrossTenantIndexHostname[] } {
  const changeSeq = readRow(sql).change_seq;
  const [t] = sql
    .exec(`SELECT slug, name, status, created_at, provisioned_by_tenant FROM tenants WHERE tenant_id = ?`, tenantId)
    .toArray() as { slug: string; name: string; status: string; created_at: string; provisioned_by_tenant: string | null }[];
  if (!t) return { changeSeq, tenant: null, hostnames: [] };
  const { n } = sql.exec(`SELECT COUNT(*) AS n FROM scopes WHERE tenant_id = ? AND status != 'reaped'`, tenantId).one() as { n: number };
  const hostnames = (sql
    .exec(`SELECT hostname, scope_id, surface, status FROM hostnames WHERE tenant_id = ? ORDER BY hostname`, tenantId)
    .toArray() as { hostname: string; scope_id: string; surface: string; status: string }[])
    .map((h) => ({ hostname: h.hostname, scopeId: h.scope_id, surface: h.surface, status: h.status }));
  return {
    changeSeq,
    tenant: {
      slug: t.slug, name: t.name, status: t.status, jurisdiction, createdAt: t.created_at,
      provisionedByTenant: t.provisioned_by_tenant, scopeCount: Number(n),
    },
    hostnames,
  };
}

/** The wait after the `failures`-th failure in a row: `retryMs`, doubling, capped at the interval. */
const retryDelayMs = (config: DirectoryIndexConfig, failures: number): number =>
  Math.min(config.retryMs * 2 ** Math.max(0, failures - 1), config.intervalMs);

/**
 * Run one projection if one is owed: what the object's alarm does. Clears the due time first; on a
 * skip for time, makes it due when it is; on a failure, records why and makes it due after a backoff;
 * on a success, records it and, if writes landed while the index was being written, makes the next
 * due an interval on. Never throws for the index's failure: the state row is the record. The caller
 * sets the alarm afterwards (`armDirectoryObjectAlarm`).
 */
export async function runDirectoryIndexProjection(
  sql: SqlStorage,
  id: DirectoryIndexIdentity,
  config: DirectoryIndexConfig,
  nowMs: number,
): Promise<DirectoryIndexOutcome> {
  const now = new Date(nowMs).toISOString();
  sql.exec(`UPDATE ${DIRECTORY_INDEX_STATE_TABLE} SET due_at = NULL, attempted_at = ? WHERE id = 1`, now);
  const before = readRow(sql);
  if (before.projected_at !== null && before.change_seq <= before.projected_seq) return { skipped: 'unchanged' };
  if (before.projected_at !== null && nowMs < Date.parse(before.projected_at) + config.intervalMs) {
    setDue(sql, Date.parse(before.projected_at) + config.intervalMs);
    return { skipped: 'not-due' };
  }
  if (id.tenantId === null) return { skipped: 'unbound' };
  if (!projectsFrom(id)) {
    // Not made due again: a write does not arm it either, so an object at rest is never woken for a skip.
    sql.exec(`UPDATE ${DIRECTORY_INDEX_STATE_TABLE} SET last_error = ? WHERE id = 1`, `not projected: the index holds no tenant of jurisdiction ${id.jurisdiction}`);
    return { skipped: 'jurisdiction' };
  }

  const snapshot = readDirectoryIndexSnapshot(sql, id.tenantId, id.jurisdiction);
  // An object that never held its tenant's row (the mirror off, or the tenant not backfilled yet) has
  // nothing to say about it: sending `null` would tombstone a tenant that exists.
  if (snapshot.tenant === null && before.projected_live !== 1) {
    sql.exec(`UPDATE ${DIRECTORY_INDEX_STATE_TABLE} SET last_error = ? WHERE id = 1`, 'not projected: this object holds no row for its tenant yet');
    return { skipped: 'absent' };
  }
  if (snapshot.hostnames.length > CROSS_TENANT_INDEX_HOSTNAMES_MAX) {
    // Not made due again: the next write decides, so a tenant over the cap costs no wake an interval.
    sql.exec(
      `UPDATE ${DIRECTORY_INDEX_STATE_TABLE} SET last_error = ? WHERE id = 1`,
      `not projected: ${snapshot.hostnames.length} hostnames, over the index's ${CROSS_TENANT_INDEX_HOSTNAMES_MAX}`,
    );
    return { skipped: 'too-many-hostnames' };
  }
  // Above every version this object sent, even after its storage was rewound to before some of them.
  const version = Math.max(nowMs, before.projected_version + 1);
  const live = snapshot.tenant !== null;
  try {
    await applyCrossTenantIndexProjection(config.db, { tenantId: id.tenantId, version, asOf: now, tenant: snapshot.tenant, hostnames: snapshot.hostnames });
  } catch (e) {
    const reason = `projection failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
    sql.exec(`UPDATE ${DIRECTORY_INDEX_STATE_TABLE} SET failures = failures + 1, last_error = ? WHERE id = 1`, reason);
    setDue(sql, nowMs + retryDelayMs(config, readRow(sql).failures));
    return { failed: reason };
  }
  sql.exec(
    `UPDATE ${DIRECTORY_INDEX_STATE_TABLE} SET projected_seq = ?, projected_at = ?, projected_version = ?, projected_live = ?, failures = 0, last_error = NULL WHERE id = 1`,
    snapshot.changeSeq, now, version, live ? 1 : 0,
  );
  armDirectoryIndexProjection(sql, config, nowMs);
  return { projected: { version, changeSeq: snapshot.changeSeq, live, hostnames: snapshot.hostnames.length } };
}
