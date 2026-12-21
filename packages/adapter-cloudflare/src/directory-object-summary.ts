/**
 * K-68 (owner decision 2026-12-10): a tenant's directory object projects its summary into the
 * registry, which is where staff read the team list from (`directory-registry-tenants.ts` in the
 * kernel). No separate database: the registry takes one row per tenant.
 *
 * The object counts its changes to the three tables the summary is read from (`tenants`,
 * `hostnames`, `scopes`) with triggers, and a write that changed them arms the object's alarm. The
 * alarm sends one whole summary of the tenant, at most once an interval, so a change is in the list
 * within one interval of its write (D-77's five-minute bound). An object at rest is never woken (D-79).
 *
 * The alarm is shared with the D-78 export: each job keeps its own due time, and the alarm is set to
 * the earlier of the two (`armDirectoryObjectAlarm`).
 *
 * Off unless the deployment sets `DIRECTORY_TENANT_SUMMARY=on` and binds `DIRECTORY_REGISTRY`.
 */
import type { RegistryTenant, RegistryTenantSummary } from '@substrat-run/kernel';
import type { Jurisdiction } from '@substrat-run/contracts';
import { INSTALL_PROJECTION_STATE_TABLE } from './app-install-index.js';
import { CONNECTIONS_LAKE_STATE_TABLE } from './directory-connections-lake.js';

/** Shortest time between two summaries of one object: one minute inside D-77's five. */
const DEFAULT_INTERVAL_MS = 4 * 60_000;
/** How long a failed send is waited out first; doubled per failure in a row, up to the interval. */
const DEFAULT_RETRY_MS = 60_000;

export interface DirectorySummaryConfig {
  /** Hand one summary to the registry (`DirectoryRegistryDO.applyTenantSummary`). */
  send(summary: RegistryTenantSummary): Promise<{ applied: boolean }>;
  /** Shortest time between two summaries of one object. */
  intervalMs: number;
  /** How long a failed send is waited out. */
  retryMs: number;
}

/** The switch: `on` turns the projection on where the registry is bound. */
export const DIRECTORY_TENANT_SUMMARY_SWITCH = 'DIRECTORY_TENANT_SUMMARY';

/** The projection's configuration, or null when the switch is not `on`. The caller supplies the send. */
export function directorySummaryConfigOf(
  env: unknown,
  send: DirectorySummaryConfig['send'] | null,
): DirectorySummaryConfig | null {
  const on = Reflect.get((env ?? {}) as object, DIRECTORY_TENANT_SUMMARY_SWITCH) === 'on';
  return on && send ? { send, intervalMs: DEFAULT_INTERVAL_MS, retryMs: DEFAULT_RETRY_MS } : null;
}

// ── state ───────────────────────────────────────────────────────────────────────────────────────

/** The projection's own row. Not exported by D-78 and not counted as a change by it. */
export const DIRECTORY_SUMMARY_STATE_TABLE = '_substrat_directory_summary';
/** The tables whose changes the summary carries. */
const SUMMARISED_TABLES = ['tenants', 'hostnames', 'scopes'] as const;

const STATE_DDL = [
  `CREATE TABLE IF NOT EXISTS _substrat_directory_summary (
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
  `INSERT OR IGNORE INTO _substrat_directory_summary (id) VALUES (1)`,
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

/** What a tenant object knows about its summaries. */
export interface DirectorySummaryState {
  changeSeq: number;
  projectedSeq: number;
  projectedAt: string | null;
  projectedVersion: number;
  /** Whether the last summary carried a live tenant, so a missing row now is a removal. */
  projectedLive: boolean;
  dueAt: string | null;
  attemptedAt: string | null;
  failures: number;
  lastError: string | null;
}

const hasTable = (sql: SqlStorage, name: string): boolean =>
  sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, name).toArray().length > 0;

const readRow = (sql: SqlStorage): StateRow =>
  sql.exec(`SELECT * FROM ${DIRECTORY_SUMMARY_STATE_TABLE} WHERE id = 1`).one() as unknown as StateRow;

/** The state row, or null where the projection was never on. Reads only. */
export function readDirectorySummaryState(sql: SqlStorage): DirectorySummaryState | null {
  if (!hasTable(sql, DIRECTORY_SUMMARY_STATE_TABLE)) return null;
  const r = readRow(sql);
  return {
    changeSeq: r.change_seq, projectedSeq: r.projected_seq, projectedAt: r.projected_at, projectedVersion: r.projected_version,
    projectedLive: r.projected_live === 1, dueAt: r.due_at, attemptedAt: r.attempted_at, failures: r.failures, lastError: r.last_error,
  };
}

/** An alarm that ran with the projection off clears its due time, so a later switch on arms afresh. */
export function clearDirectorySummaryDue(sql: SqlStorage): void {
  if (hasTable(sql, DIRECTORY_SUMMARY_STATE_TABLE)) sql.exec(`UPDATE ${DIRECTORY_SUMMARY_STATE_TABLE} SET due_at = NULL WHERE id = 1 AND due_at IS NOT NULL`);
}

/**
 * Build the state row and the triggers that count changes to the summarised tables. Run in a tenant
 * object's constructor, only with the projection on. Every statement is `IF NOT EXISTS`.
 */
export function ensureDirectorySummaryProjection(sql: SqlStorage): void {
  for (const stmt of STATE_DDL) sql.exec(stmt);
  for (const table of SUMMARISED_TABLES) {
    if (!hasTable(sql, table)) continue;
    for (const op of ['INSERT', 'UPDATE', 'DELETE'] as const) {
      sql.exec(
        `CREATE TRIGGER IF NOT EXISTS "${DIRECTORY_SUMMARY_STATE_TABLE}_${op.toLowerCase()}_${table}" AFTER ${op} ON "${table}" ` +
          `BEGIN UPDATE ${DIRECTORY_SUMMARY_STATE_TABLE} SET change_seq = change_seq + 1 WHERE id = 1; END`,
      );
    }
  }
}

// ── the one alarm ───────────────────────────────────────────────────────────────────────────────

/** The D-78 export's state table, whose due time shares the alarm. */
const EXPORT_STATE_TABLE = '_substrat_directory_export';

/**
 * Set the object's one alarm to the earliest due time any job holds (the D-78 export's next one and
 * the expiry of the exports it replaced, this projection's, the install index's, the connections' send to the lake), or leave it alone when none is due. Each job's own arm sets the alarm to its own
 * time, so this runs after them and wins.
 */
export function armDirectoryObjectAlarm(storage: DurableObjectStorage): void {
  const due: number[] = [];
  for (const table of [EXPORT_STATE_TABLE, DIRECTORY_SUMMARY_STATE_TABLE, INSTALL_PROJECTION_STATE_TABLE, CONNECTIONS_LAKE_STATE_TABLE]) {
    if (!hasTable(storage.sql, table)) continue;
    const [r] = storage.sql.exec(`SELECT * FROM ${table} WHERE id = 1`).toArray();
    for (const at of [r?.due_at, r?.expire_at]) if (typeof at === 'string') due.push(Date.parse(at));
  }
  if (due.length > 0) void storage.setAlarm(Math.min(...due));
}

function setDue(sql: SqlStorage, dueMs: number): void {
  sql.exec(`UPDATE ${DIRECTORY_SUMMARY_STATE_TABLE} SET due_at = ? WHERE id = 1`, new Date(dueMs).toISOString());
}

/**
 * After a write: record when the next summary is due if the summarised tables changed since the last
 * one and none is due yet. Due at once for an object never projected, else one interval after the last.
 * One single-row read when nothing is owed. The caller sets the alarm (`armDirectoryObjectAlarm`).
 */
export function armDirectorySummaryProjection(sql: SqlStorage, config: Pick<DirectorySummaryConfig, 'intervalMs'>, nowMs: number): void {
  const r = readRow(sql);
  // Due already, unless the time has passed: an alarm that ran with the projection off, or was lost,
  // leaves a time behind that no alarm will clear.
  if (r.due_at !== null && Date.parse(r.due_at) >= nowMs) return;
  if (r.projected_at !== null && r.change_seq <= r.projected_seq) return;
  setDue(sql, r.projected_at === null ? nowMs : Math.max(nowMs, Date.parse(r.projected_at) + config.intervalMs));
}

// ── the projection ──────────────────────────────────────────────────────────────────────────────

/** Whose object this is: only a bound tenant object in the `global` jurisdiction projects. */
export interface DirectorySummaryIdentity {
  tenantId: string | null;
  jurisdiction: Jurisdiction;
}

/**
 * Whether this object projects: a bound tenant object in the `global` jurisdiction, the only one
 * provisioning makes today. A tenant held in a jurisdiction is not copied into the registry.
 */
export const projectsFrom = (id: DirectorySummaryIdentity): boolean => id.tenantId !== null && id.jurisdiction === 'global';

export type DirectorySummaryOutcome =
  | { projected: { version: number; changeSeq: number; live: boolean; applied: boolean } }
  | { skipped: 'unchanged' | 'not-due' | 'unbound' | 'jurisdiction' | 'absent' }
  | { failed: string };

/** The tenant as its object holds it, read with no await in between. `tenant: null` with no row for it. */
export function readDirectorySummarySnapshot(
  sql: SqlStorage,
  tenantId: string,
  jurisdiction: Jurisdiction,
): { changeSeq: number; tenant: RegistryTenant | null } {
  const changeSeq = readRow(sql).change_seq;
  const [t] = sql
    .exec(`SELECT slug, name, status, created_at, provisioned_by_tenant, deleting_at FROM tenants WHERE tenant_id = ?`, tenantId)
    .toArray() as { slug: string; name: string; status: string; created_at: string; provisioned_by_tenant: string | null; deleting_at: string | null }[];
  if (!t) return { changeSeq, tenant: null };
  const { scopes } = sql.exec(`SELECT COUNT(*) AS scopes FROM scopes WHERE tenant_id = ? AND status != 'reaped'`, tenantId).one() as { scopes: number };
  const { hostnames } = sql.exec(`SELECT COUNT(*) AS hostnames FROM hostnames WHERE tenant_id = ?`, tenantId).one() as { hostnames: number };
  return {
    changeSeq,
    tenant: {
      slug: t.slug, name: t.name, status: t.status, jurisdiction, createdAt: t.created_at,
      provisionedByTenant: t.provisioned_by_tenant, scopeCount: Number(scopes), hostnameCount: Number(hostnames),
      deletingAt: t.deleting_at ?? null,
    },
  };
}

/** The wait after the `failures`-th failure in a row: `retryMs`, doubling, capped at the interval. */
const retryDelayMs = (config: DirectorySummaryConfig, failures: number): number =>
  Math.min(config.retryMs * 2 ** Math.max(0, failures - 1), config.intervalMs);

/**
 * Send one summary if one is owed: what the object's alarm does. Clears the due time first; on a skip
 * for time, makes it due when it is; on a failure, records why and makes it due after a backoff; on a
 * success, records it and, if writes landed while the registry was being written, makes the next due
 * an interval on. Never throws for the registry's failure: the state row is the record. The caller
 * sets the alarm afterwards (`armDirectoryObjectAlarm`).
 */
export async function runDirectorySummaryProjection(
  sql: SqlStorage,
  id: DirectorySummaryIdentity,
  config: DirectorySummaryConfig,
  nowMs: number,
): Promise<DirectorySummaryOutcome> {
  const now = new Date(nowMs).toISOString();
  sql.exec(`UPDATE ${DIRECTORY_SUMMARY_STATE_TABLE} SET due_at = NULL, attempted_at = ? WHERE id = 1`, now);
  const before = readRow(sql);
  if (before.projected_at !== null && before.change_seq <= before.projected_seq) return { skipped: 'unchanged' };
  if (before.projected_at !== null && nowMs < Date.parse(before.projected_at) + config.intervalMs) {
    setDue(sql, Date.parse(before.projected_at) + config.intervalMs);
    return { skipped: 'not-due' };
  }
  if (id.tenantId === null) return { skipped: 'unbound' };
  if (!projectsFrom(id)) {
    // Not made due again: a write does not arm it either, so an object at rest is never woken for a skip.
    sql.exec(`UPDATE ${DIRECTORY_SUMMARY_STATE_TABLE} SET last_error = ? WHERE id = 1`, `not projected: the registry lists no tenant of jurisdiction ${id.jurisdiction}`);
    return { skipped: 'jurisdiction' };
  }

  const snapshot = readDirectorySummarySnapshot(sql, id.tenantId, id.jurisdiction);
  // An object that never held its tenant's row (the mirror off, or the tenant not backfilled yet) has
  // nothing to say about it: sending `null` would mark a tenant that exists as removed.
  if (snapshot.tenant === null && before.projected_live !== 1) {
    sql.exec(`UPDATE ${DIRECTORY_SUMMARY_STATE_TABLE} SET last_error = ? WHERE id = 1`, 'not projected: this object holds no row for its tenant yet');
    return { skipped: 'absent' };
  }
  // Above every version this object sent, even after its storage was rewound to before some of them.
  const version = Math.max(nowMs, before.projected_version + 1);
  const live = snapshot.tenant !== null;
  let applied: boolean;
  try {
    ({ applied } = await config.send({ tenantId: id.tenantId, version, asOf: now, tenant: snapshot.tenant }));
  } catch (e) {
    const reason = `projection failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
    sql.exec(`UPDATE ${DIRECTORY_SUMMARY_STATE_TABLE} SET failures = failures + 1, last_error = ? WHERE id = 1`, reason);
    setDue(sql, nowMs + retryDelayMs(config, readRow(sql).failures));
    return { failed: reason };
  }
  sql.exec(
    `UPDATE ${DIRECTORY_SUMMARY_STATE_TABLE} SET projected_seq = ?, projected_at = ?, projected_version = ?, projected_live = ?, failures = 0, last_error = NULL WHERE id = 1`,
    snapshot.changeSeq, now, version, live ? 1 : 0,
  );
  armDirectorySummaryProjection(sql, config, nowMs);
  return { projected: { version, changeSeq: snapshot.changeSeq, live, applied } };
}
