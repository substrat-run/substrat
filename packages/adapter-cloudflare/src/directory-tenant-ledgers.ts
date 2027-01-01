/**
 * A tenant's ledgers of what happened to it: its failures (`_substrat_ops_failures`), scheduled runs
 * (`_substrat_sweep_runs`), model and build usage, its own markup rows, and the findings made from them
 * with the rules that suppress some. As the units both stores run: the one directory (`ControlPlaneDO`)
 * and, for a tenant whose directory reads are cut over (K-68 step 3e, `directory-cutover.ts`), the
 * tenant's own `TenantDirectoryDO`. The sixteenth family.
 *
 * They move together because a finding is counted in the transaction that records its evidence (#1748).
 * A row with no tenant is the platform's and is never in an object; nor is the grouped issue, which
 * counts every tenant's failures and is written by the directory when it applies the tenant's row.
 *
 * A retention step here names each row it removed, so the directory's copy follows. `touchedBy` is for
 * the findings alone, a set bounded by its own retention; the other tables name their rows by id.
 */
import {
  BUILD_USAGE_RETENTION_DAYS,
  createFindingRule,
  findingOfOpsFailure,
  findingOfSweepRun,
  listFindingRules,
  listFindings,
  MARKUP_INSERT_SQL,
  MARKUP_SELECT_SQL,
  MODEL_USAGE_RETENTION_DAYS,
  observeFinding,
  opsFailureReferenceWhere,
  OPS_FAILURE_RETENTION_DAYS,
  pruneFindings,
  redactSubjectDirectoryText,
  revokeFindingRule,
  setFindingStatus,
  SWEEP_REPEAT,
  SWEEP_RUN_RETENTION_DAYS,
  ulid,
  type FindingAudit,
  type SupportGrantAudit,
  type FindingChange,
  type FindingObservation,
  type FindingPruneReport,
  type MarkupScheduleRecord,
  type RedactionSql,
  type SubjectTextTarget,
  type BuildUsageInput,
  type TenantBuildUsageFilter,
  type TenantBuildUsageRow,
  type TenantModelUsageMeterFilter,
  type TenantModelUsageMeterRow,
} from '@substrat-run/kernel';
import { connectorSweepStreaksStatement, type ConnectorSweepAttemptRow, type ConnectorSweepStreakRow } from '@substrat-run/kernel';
import type {
  FindingEntry,
  FindingFilter,
  FindingRuleEntry,
  FindingRuleInput,
  FindingStatusInput,
  OpsFailureEntry,
  SweepRunEntry,
  TenantId,
} from '@substrat-run/contracts';
import { upstreamReferenceMarker } from '@substrat-run/contracts';
import { touchedBy, type RowsOf, type TouchStore } from './directory-touched-rows.js';
import { doRedactionSql } from './sql.js';
import type { ModelUsageQuery, ModelUsageRow, OpsFailureQuery, OpsFailureRow, SweepRunQuery, SweepRunRow } from './control-plane-do.js';

export const OPS_FAILURES = '_substrat_ops_failures';
const SWEEP_RUNS = '_substrat_sweep_runs';
const MODEL_USAGE = '_substrat_model_usage';
const BUILD_USAGE = '_substrat_build_usage';
const MARKUP = '_substrat_markup_schedule';
export const FINDINGS = '_substrat_findings';
export const FINDING_RULES = '_substrat_finding_rules';

/** An admin row as a unit hands it on: the directory's `recordAdmin` input, opaque here. */
export interface LedgerAdminEntry {
  id: string;
  [field: string]: unknown;
}

/** A store a unit writes: its SQL, its admin log, and the keys it wrote. */
export interface LedgerStore extends TouchStore {
  admin(entry: LedgerAdminEntry): void;
}

export const daysBefore = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

/** The ledgers whose rows expire by their `at`, each with its key and its days. */
export const EXPIRING_LEDGERS: readonly { table: string; key: string; days: number }[] = [
  { table: OPS_FAILURES, key: 'id', days: OPS_FAILURE_RETENTION_DAYS },
  { table: SWEEP_RUNS, key: 'id', days: SWEEP_RUN_RETENTION_DAYS },
  { table: MODEL_USAGE, key: 'id', days: MODEL_USAGE_RETENTION_DAYS },
  { table: BUILD_USAGE, key: 'build_id', days: BUILD_USAGE_RETENTION_DAYS },
];

/**
 * Prune-on-write (#559): the rows of one ledger past their days. The retention lives with the insert, so
 * the table stays bounded even where no scheduled pass runs. `only` leaves out the rows another store
 * prunes (the directory's copy of a cut-over tenant's).
 */
function expireIn(store: TouchStore, table: string, only?: string, limit?: number): number {
  const { key, days } = EXPIRING_LEDGERS.find((l) => l.table === table)!;
  const where = `at < ?${only ? ` AND (${only})` : ''}`;
  const bounded = limit === undefined ? where : `rowid IN (SELECT rowid FROM ${table} WHERE ${where} ORDER BY at LIMIT ${Math.trunc(limit)})`;
  const gone = store.sql.exec(`DELETE FROM ${table} WHERE ${bounded}${store.touched || limit !== undefined ? ` RETURNING ${key} AS key` : ''}`, daysBefore(days))
    .toArray() as { key: string }[];
  for (const row of gone) store.touched?.(table, [row.key]);
  return gone.length;
}

/** Count one occurrence on its finding, naming the one row it opens or moves. */
function observeIn(store: TouchStore, finding: FindingObservation, at: string): void {
  const row: RowsOf = { table: FINDINGS, where: 'tenant_id = ? AND kind = ? AND subject = ?', params: [finding.tenantId, finding.kind, finding.subject] };
  touchedBy(store, [row], () => observeFinding(doRedactionSql(store.sql), finding, at));
}

/** What a retention of the directory leaves to another store, per table (`DirectoryCutover.keptElsewhere`). */
export type OnlyHere = (table: string) => string | undefined;
const everyRow: OnlyHere = () => undefined;

/** One failure row as it is stored. `message` is the row's own: a pair's two rows differ in it (#2540). */
export function insertOpsFailureRow(store: TouchStore, row: OpsFailureRow, id: string, tenantId: string | null, message: string): void {
  store.sql.exec(
    `INSERT INTO _substrat_ops_failures
       (id, actor, operation, stage, tenant_id, scope_id, vertical, version, status, message, reference, origin, code, fingerprint, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, row.actor, row.operation, row.stage, tenantId, row.scope_id, row.vertical, row.version, row.status, message,
    row.reference, row.origin, row.code, row.fingerprint, row.at,
  );
  store.touched?.(OPS_FAILURES, [id]);
}

/** The failure retention alone, for a write that lands a failure's platform half without its row. */
export function expireOpsFailuresIn(store: TouchStore, only: OnlyHere = everyRow): number {
  return expireIn(store, OPS_FAILURES, only(OPS_FAILURES));
}

/** A failure's row, its table's retention, and the tenant's Recurring finding (#1748), over its own occurrences only. */
export function recordOpsFailureIn(store: TouchStore, row: OpsFailureRow, only: OnlyHere = everyRow): void {
  insertOpsFailureRow(store, row, row.id, row.tenant_id, row.message);
  expireIn(store, OPS_FAILURES, only(OPS_FAILURES));
  if (row.fingerprint === null) return;
  const finding = findingOfOpsFailure({
    tenantId: row.tenant_id,
    scopeId: row.scope_id,
    operation: row.operation,
    stage: row.stage,
    code: row.code as Parameters<typeof findingOfOpsFailure>[0]['code'],
    vertical: row.vertical,
    version: row.version,
  });
  if (finding) observeIn(store, finding, row.at);
}

/**
 * The repeat rule both hosts hold a sweep-run entry to (`SWEEP_REPEAT` in the kernel): an entry that
 * repeats its unit's newest row inside its rule's window writes nothing. The windows, read off the rule
 * for what tests and readers here name.
 */
const windowOf = (name: string): number => SWEEP_REPEAT.rules.find((r) => r.name === name)!.windowMs;
export const CONNECTOR_OK_REPEAT_MS = windowOf('connector-ok');
export const PULSE_ROW_REFRESH_MS = windowOf('schedule-pulse');
export const SKIP_REPEAT_REFRESH_MS = windowOf('schedule-skip');
export const FAILURE_REPEAT_REFRESH_MS = windowOf('schedule-failure');

/** Whether `row` writes nothing under the shared rule, judged against the newest of the unit's rows its rule compares with. */
export function sweepRepeatHeld(
  store: TouchStore,
  row: SweepRunRow,
  /** The row the rule compares with, where the caller has already read it (a pulse's newest pulse). */
  read?: { outcome: string; error: string | null; version: string | null; at: string } | null,
): boolean {
  const entry = {
    kind: row.kind,
    outcome: row.outcome,
    error: row.error,
    scopeId: row.scope_id,
    version: row.version,
    ...(row.may_repeat === true ? { mayRepeat: true } : {}),
    at: row.at,
  };
  if (!SWEEP_REPEAT.ruleOf(entry)) return false;
  const newest =
    read !== undefined
      ? (read ?? undefined)
      : (store.sql
          .exec(`SELECT outcome, error, version, at FROM _substrat_sweep_runs WHERE kind = ? AND unit = ?${SWEEP_REPEAT.newestWhere(entry)} ORDER BY id DESC LIMIT 1`, row.kind, row.unit)
          .toArray()[0] as { outcome: string; error: string | null; version: string | null; at: string } | undefined);
  return SWEEP_REPEAT.held(entry, newest);
}

/**
 * A scope's liveness pulse (`schedulePulseDue`) is one `skipped` schedule entry with no error, sent in the
 * first three minutes of every ten, and what reads it is the time of the scope's newest row: the dashboard
 * calls a sweeper silent after thirty minutes (`SWEEPER_SILENT_AFTER_MS`). The shared repeat rule
 * (`sweepRepeatHeld`) writes nothing for a pulse inside `PULSE_ROW_REFRESH_MS` of the unit's newest pulse
 * (a failure of the same schedule between them does not break the hold, `SWEEP_REPEAT.newestWhere`).
 * Past it, while the app, version and operation are the same and no later row of the scope's has come in,
 * the pulse is the row's own time moved on and not a new row. What this leaves of the pulse's history: the
 * table keeps ONE row per scope, app and version with the time of its latest pulse (nothing reads several
 * back: a list of runs filters on `ok` or `failed`, the chart drops skipped rows, the failure digest's
 * watermark reads newest times); the retention is by that time, so the row lives as long as the scope
 * pulses; the lake, which captures an update of this table as it does an insert, receives a version of the
 * row for each move, so one id repeats there with a later time; and the per-tenant copy follows (`touched`).
 * A later row of the scope's (a real run) ends the move: the next pulse after it is a row of its own, so a
 * reader that takes the scope's newest row by id still finds it.
 */
const isPulse = (row: SweepRunRow): boolean => row.kind === 'schedule' && row.outcome === 'skipped' && row.error == null && row.scope_id != null;

/**
 * One run's row, and its finding: a failed schedule (Invariant) or a stale freshness verdict (Drift).
 * Only when the row was written: a replayed drain the unique index ignored is not a second occurrence.
 */
export function recordSweepRunIn(store: TouchStore, row: SweepRunRow, only: OnlyHere = everyRow): void {
  // A pulse's newest pulse, read once: it is the row the shared rule compares a pulse with (`compares: 'pulse'`)
  // and the row a pulse past its window moves on.
  const newest = isPulse(row)
    ? (store.sql
        .exec(
          `SELECT id, at, tenant_id, vertical, version, operation FROM _substrat_sweep_runs WHERE kind = 'schedule' AND unit = ? AND outcome = 'skipped' AND error IS NULL ORDER BY id DESC LIMIT 1`,
          row.unit,
        )
        .toArray()[0] as { id: string; at: string; tenant_id: string | null; vertical: string | null; version: string | null; operation: string | null } | undefined)
    : undefined;
  // Held first, by the shared rule: a pulse inside its window writes nothing.
  if (sweepRepeatHeld(store, row, isPulse(row) ? (newest ? { outcome: 'skipped', error: null, version: newest.version, at: newest.at } : null) : undefined)) return;
  if (isPulse(row)) {
    const age = newest ? Date.parse(row.at) - Date.parse(newest.at) : Infinity;
    // The scope's pulse again, for the same app and version: the row it already has says so with a newer time,
    // while no later row of the scope's has come in between.
    // One more row's worth of index entries (`at`'s), not a new row and its five indexes, and what reads the
    // pulse (the time of the scope's newest row) reads it from the same row, so an older reader is unaffected.
    // Only while it is also the scope's newest schedule row by id, whatever the operation or outcome: the dashboard's
    // liveness read takes the newest row by id, and a moved row keeps its id, so under a later run's row it would stop counting.
    // (A schedule row's unit is `<scope>:<operation>`, so the scope's rows are one range of the unit index.)
    // A skip scan over the scope's own units, one seek per unit, so the read costs about the number of operations the scope
    // has, not its rows (15 at 300 and at 900, measured) and not what its tenant's other scopes wrote since this pulse's id,
    // which a moved pulse keeps (it may be days old). Do not simplify it: the unit range with `id > ?` walks every row of
    // the scope (id is the index's third column, and with no later row it never stops early), and the tenant's
    // (tenant_id, id) index walks every row the tenant's other scopes wrote after the pulse.
    const laterRow = newest
      ? store.sql
          .exec(
            `WITH RECURSIVE u(unit) AS (
               SELECT MIN(unit) FROM _substrat_sweep_runs WHERE kind = 'schedule' AND unit >= ?1 AND unit < ?2
               UNION ALL
               SELECT (SELECT MIN(unit) FROM _substrat_sweep_runs WHERE kind = 'schedule' AND unit > u.unit AND unit < ?2) FROM u WHERE u.unit IS NOT NULL)
             SELECT 1 FROM u WHERE u.unit IS NOT NULL
               AND EXISTS (SELECT 1 FROM _substrat_sweep_runs r WHERE r.kind = 'schedule' AND r.unit = u.unit AND r.id > ?3)
             LIMIT 1`,
            `${row.scope_id}:`,
            `${row.scope_id};`,
            newest.id,
          )
          .toArray().length > 0
      : true;
    if (newest && !laterRow && age >= 0 && newest.tenant_id === row.tenant_id && newest.vertical === row.vertical && newest.version === row.version && newest.operation === row.operation) {
      store.sql.exec(`UPDATE _substrat_sweep_runs SET at = ? WHERE id = ?`, row.at, newest.id);
      store.touched?.(SWEEP_RUNS, [newest.id]);
      return;
    }
  }
  const { rowsWritten } = store.sql.exec(
    `INSERT OR IGNORE INTO _substrat_sweep_runs
       (id, kind, unit, outcome, tenant_id, scope_id, vertical, version, operation,
        connection_id, error, elapsed_ms, request_id, event_type, observed_at, platform_requests, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.id, row.kind, row.unit, row.outcome, row.tenant_id, row.scope_id, row.vertical, row.version, row.operation,
    row.connection_id, row.error, row.elapsed_ms, row.request_id, row.event_type, row.observed_at, row.platform_requests, row.at,
  );
  expireIn(store, SWEEP_RUNS, only(SWEEP_RUNS));
  if (rowsWritten === 0) return;
  store.touched?.(SWEEP_RUNS, [row.id]);
  const finding = findingOfSweepRun({
    kind: row.kind,
    unit: row.unit,
    outcome: row.outcome,
    tenantId: row.tenant_id,
    scopeId: row.scope_id,
    vertical: row.vertical,
    version: row.version,
    operation: row.operation,
    eventType: row.event_type,
  });
  if (finding) observeIn(store, finding, row.at);
}

/** #1054: idempotent on request_id — a replayed intent writes nothing. */
export function recordModelUsageIn(store: TouchStore, row: ModelUsageRow, only: OnlyHere = everyRow): boolean {
  const recorded = store.sql.exec(
    `INSERT OR IGNORE INTO _substrat_model_usage
       (id, request_id, tenant_id, scope_id, vertical, version, operation, model, provider, model_id,
        reported, input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, list_usd, at, elapsed_ms,
        unit, quantity, list_usd_per_1t_units)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.id, row.request_id, row.tenant_id, row.scope_id, row.vertical, row.version, row.operation, row.model, row.provider,
    row.model_id, row.reported, row.input_tokens, row.output_tokens, row.cached_input_tokens, row.cache_write_tokens,
    row.list_usd, row.at, row.elapsed_ms, row.unit, row.quantity,
    row.list_usd_per_1t_units ?? null,
  ).rowsWritten > 0;
  if (recorded) store.touched?.(MODEL_USAGE, [row.id]);
  expireIn(store, MODEL_USAGE, only(MODEL_USAGE));
  return recorded;
}

/** #2946: idempotent on the build id, so a repeated report counts the build once. */
export function recordBuildUsageIn(store: TouchStore, input: BuildUsageInput, only: OnlyHere = everyRow): boolean {
  const recorded = store.sql.exec(
    'INSERT OR IGNORE INTO _substrat_build_usage (build_id, tenant_id, vertical, build_ms, at) VALUES (?, ?, ?, ?, ?)',
    input.buildId, input.tenantId, input.vertical, input.ms, input.at,
  ).rowsWritten > 0;
  if (recorded) store.touched?.(BUILD_USAGE, [input.buildId]);
  expireIn(store, BUILD_USAGE, only(BUILD_USAGE));
  return recorded;
}

/** #3316: one markup row (`markupRecordValues`) with its admin row. */
export function insertMarkupIn(store: LedgerStore, values: readonly (string | number | null)[], audit: LedgerAdminEntry): void {
  store.sql.exec(MARKUP_INSERT_SQL, ...values);
  store.touched?.(MARKUP, [String(values[0])]);
  store.admin(audit);
}

/** The markup rows the tenant has of its own; `null` reads the platform's. */
export function markupRowsOf(sql: SqlStorage, tenantId: string | null): MarkupScheduleRecord[] {
  return sql.exec(`${MARKUP_SELECT_SQL} WHERE tenant_id IS ?`, tenantId).toArray() as unknown as MarkupScheduleRecord[];
}

/**
 * #1748: a findings mutation and the audit rows it hands back, in ONE unit, so an audit write that fails
 * rolls the mutation back. `audit` is the row the host minted, with its actor and attribution; each row
 * the mutation hands back is written as a copy under its own id.
 */
export function auditedFindings<R>(
  store: LedgerStore,
  audit: LedgerAdminEntry,
  run: (sql: RedactionSql, write: (row: FindingAudit | SupportGrantAudit) => void) => R,
): R {
  return run(doRedactionSql(store.sql), (a) =>
    store.admin({ ...audit, id: ulid(), action: a.action, tenantId: a.target.tenantId, vertical: a.target.vertical, before: a.before, after: a.after }),
  );
}

// -- reads: the same statement over either store -------------------------------

type Binding = string | number;

/** The rest of a keyset page over `id`: the `WHERE` made of `where`, the window, the order and the limit. */
function pageSql(
  table: string, where: string[], params: Binding[],
  query: { since?: string; until?: string; cursor?: string; order?: 'asc' | 'desc'; limit?: number },
  options: { windowByAt?: boolean } = {},
): { sql: string; params: Binding[] } {
  if (query.since) { where.push('at >= ?'); params.push(query.since); }
  if (query.until) { where.push('at < ?'); params.push(query.until); }
  // Default DESC: "last run", the recent-runs strip and the digest all read newest-first.
  const order = (query.order ?? 'desc') === 'desc' ? 'DESC' : 'ASC';
  if (query.cursor) { where.push(order === 'DESC' ? 'id < ?' : 'id > ?'); params.push(query.cursor); }
  // `windowByAt`: a window is read through the table's index on `at`, and only its rows are sorted. Ordered
  // by `id` as written, the planner walks the key in order to spare the sort and reads every row of the
  // table to find the window's; the unary `+` takes the key out of that choice, and changes no order.
  const by = options.windowByAt && (query.since || query.until) ? '+id' : 'id';
  let sql = `SELECT * FROM ${table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${by} ${order}`;
  if (query.limit !== undefined) { sql += ' LIMIT ?'; params.push(query.limit); }
  return { sql, params };
}

const equals = (where: string[], params: Binding[], column: string, value: string | undefined): void => {
  if (value === undefined) return;
  where.push(`${column} = ?`);
  params.push(value);
};

/** At most this many platform references one upstream handle resolves to (`upstreamReferencesIn`). */
export const UPSTREAM_REFERENCES_MAX = 50;

/**
 * The platform references an upstream handle names, read off the staff rows, which stay in the
 * directory: a cut-over tenant's object holds only the tenant's half of each pair, so it is asked by
 * these references and never sees the staff text. The kernel's predicate, minus the reference itself.
 */
export function upstreamReferencesIn(sql: SqlStorage, reference: string): string[] {
  return (sql
    .exec(
      `SELECT DISTINCT reference FROM ${OPS_FAILURES}
        WHERE tenant_id IS NULL AND reference IS NOT NULL AND instr(message, ?) = 1 LIMIT ?`,
      upstreamReferenceMarker(reference),
      UPSTREAM_REFERENCES_MAX,
    )
    .toArray() as { reference: string }[]).map((r) => r.reference);
}

/**
 * A tenant's failures. `resolved`, when given, replaces the reference predicate: the reference and
 * the platform references the directory resolved it to (`upstreamReferencesIn`).
 */
export function listOpsFailuresIn(sql: SqlStorage, query: OpsFailureQuery, resolved?: readonly string[]): OpsFailureEntry[] {
  const where: string[] = [];
  const params: Binding[] = [];
  equals(where, params, 'tenant_id', query.tenantId || undefined);
  equals(where, params, 'scope_id', query.scopeId || undefined);
  equals(where, params, 'vertical', query.vertical || undefined);
  equals(where, params, 'version', query.version || undefined);
  equals(where, params, 'operation', query.operation || undefined);
  equals(where, params, 'code', query.code || undefined);
  equals(where, params, 'fingerprint', query.fingerprint || undefined);
  if (query.reference && resolved !== undefined) {
    where.push('reference IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify([query.reference, ...resolved]));
  } else if (query.reference) {
    const byReference = opsFailureReferenceWhere(query.reference, query.referenceInText === true);
    where.push(byReference.sql);
    params.push(...byReference.params);
  }
  // A tenant, a scope, an app or a fingerprint has an index that ends at `id`, so its page stops at the limit
  // with no sort. Without one, a window is read through the index on `at`.
  const keyed = Boolean(query.tenantId || query.scopeId || query.vertical || query.fingerprint);
  const page = pageSql(OPS_FAILURES, where, params, query, { windowByAt: !keyed });
  return (sql.exec(page.sql, ...page.params).toArray() as unknown as OpsFailureRow[]).map((r) => ({
    id: r.id,
    actor: r.actor,
    operation: r.operation,
    stage: r.stage,
    tenantId: r.tenant_id,
    scopeId: r.scope_id,
    vertical: r.vertical,
    version: r.version,
    status: r.status,
    message: r.message,
    reference: r.reference,
    origin: r.origin,
    code: r.code,
    fingerprint: r.fingerprint,
    at: r.at,
  })) as OpsFailureEntry[];
}

export function listSweepRunsIn(sql: SqlStorage, query: SweepRunQuery): SweepRunEntry[] {
  const where: string[] = [];
  const params: Binding[] = [];
  equals(where, params, 'kind', query.kind);
  equals(where, params, 'unit', query.unit);
  equals(where, params, 'outcome', query.outcome);
  equals(where, params, 'tenant_id', query.tenantId);
  equals(where, params, 'scope_id', query.scopeId);
  equals(where, params, 'vertical', query.vertical);
  equals(where, params, 'connection_id', query.connectionId);
  const page = pageSql(SWEEP_RUNS, where, params, query);
  return (sql.exec(page.sql, ...page.params).toArray() as unknown as SweepRunRow[]).map((r) => ({
    id: r.id,
    kind: r.kind,
    unit: r.unit,
    outcome: r.outcome,
    tenantId: r.tenant_id,
    scopeId: r.scope_id,
    vertical: r.vertical,
    version: r.version,
    operation: r.operation,
    connectionId: r.connection_id,
    error: r.error,
    elapsedMs: r.elapsed_ms,
    eventType: r.event_type,
    observedAt: r.observed_at,
    platformRequests: r.platform_requests == null ? null : (JSON.parse(r.platform_requests) as unknown),
    at: r.at,
  })) as SweepRunEntry[];
}

export function connectorSweepStreaksIn(
  sql: SqlStorage, units: readonly string[], succeededSince: string, attempts: readonly ConnectorSweepAttemptRow[] = [],
): ConnectorSweepStreakRow[] {
  const read = connectorSweepStreaksStatement(units, succeededSince, attempts);
  return sql.exec(read.sql, ...read.params).toArray() as unknown as ConnectorSweepStreakRow[];
}

export function listModelUsageIn(sql: SqlStorage, query: ModelUsageQuery): ModelUsageRow[] {
  const where: string[] = [];
  const params: Binding[] = [];
  equals(where, params, 'tenant_id', query.tenantId || undefined);
  equals(where, params, 'scope_id', query.scopeId || undefined);
  equals(where, params, 'vertical', query.vertical || undefined);
  equals(where, params, 'model', query.model || undefined);
  const page = pageSql(MODEL_USAGE, where, params, query);
  return sql.exec(page.sql, ...page.params).toArray() as unknown as ModelUsageRow[];
}

/** One tenant's builds per app. `query` is canonical already: its instants and its limit are judged by the caller. */
export function buildUsageIn(sql: SqlStorage, query: TenantBuildUsageFilter): TenantBuildUsageRow[] {
  return sql.exec(
    `SELECT vertical, COUNT(*) AS builds, SUM(build_ms) AS ms
       FROM _substrat_build_usage
      WHERE tenant_id = ? AND at >= ? AND at < ?
      GROUP BY vertical ORDER BY vertical LIMIT ?`,
    query.tenantId, query.since, query.until, query.limit,
  ).toArray() as unknown as TenantBuildUsageRow[];
}

/** One tenant's metered model lines, newest first. `query` is canonical already, as `buildUsageIn`'s is. */
export function modelUsageMeterIn(sql: SqlStorage, query: TenantModelUsageMeterFilter): TenantModelUsageMeterRow[] {
  const cursor = query.cursor;
  const rows = sql.exec(
    `SELECT id, at, substr(vertical, 1, 64) AS vertical, substr(model, 1, 128) AS model,
            CASE WHEN length(vertical) > 64 OR length(model) > 128 THEN 1 ELSE 0 END AS label_truncated,
            reported, input_tokens, output_tokens
       FROM _substrat_model_usage
      WHERE tenant_id = ? AND at >= ? AND at < ?
        ${cursor ? 'AND (at < ? OR (at = ? AND id < ?))' : ''}
      ORDER BY at DESC, id DESC LIMIT ?`,
    query.tenantId, query.since, query.until,
    ...(cursor ? [cursor.at, cursor.at, cursor.id] : []),
    query.limit,
  ).toArray() as unknown as {
    id: string; at: string; vertical: string; model: string; label_truncated: number;
    reported: number; input_tokens: number; output_tokens: number;
  }[];
  return rows.map((row) => ({ id: row.id, at: row.at, vertical: row.vertical, model: row.model,
    labelTruncated: row.label_truncated !== 0, reported: row.reported !== 0,
    inputTokens: row.input_tokens, outputTokens: row.output_tokens }));
}

// -- step 3e: the units a cut-over tenant's object runs first -----------------

/** One unit of the sixteenth family, as the directory hands it to a cut-over tenant's object. */
export type LedgerOp =
  | { kind: 'opsFailure'; row: OpsFailureRow; audit: LedgerAdminEntry | null }
  | { kind: 'sweepRun'; row: SweepRunRow }
  | { kind: 'modelUsage'; row: ModelUsageRow }
  | { kind: 'buildUsage'; input: BuildUsageInput }
  | { kind: 'markup'; values: (string | number | null)[]; audit: LedgerAdminEntry }
  | { kind: 'findingStatus'; id: string; status: FindingStatusInput; at: string; audit: LedgerAdminEntry }
  | { kind: 'findingRule'; input: FindingRuleInput; createdBy: string; at: string; audit: LedgerAdminEntry }
  | { kind: 'endFindingRule'; ruleId: string; at: string; audit: LedgerAdminEntry }
  /** Retention of a tenant no write prunes: at most `limit` rows of each ledger, and the findings' own pass. */
  | { kind: 'expire'; limit: number }
  | { kind: 'pruneFindings'; limit: number; audit: LedgerAdminEntry }
  | { kind: 'redact'; target: SubjectTextTarget };

export type FindingRuleChange = { before: FindingRuleEntry; after: FindingRuleEntry };
export type FindingRuleCreated = { rule: FindingRuleEntry; suppressed: string[] };

export type LedgerOpResult = {
  ledger: boolean | number | FindingChange | FindingRuleCreated | FindingRuleChange | FindingPruneReport | Record<string, number> | null;
};

/** Run one op in the caller's transaction. */
export function runLedgerOp(store: LedgerStore, tenantId: string, op: LedgerOp): LedgerOpResult {
  const tenant = tenantId as TenantId;
  // A row names its tenant: one of another's is not this object's to write.
  const own = (named: unknown): void => {
    if (named !== tenantId) throw new Error(`a ledger row of ${String(named)} is not ${tenantId}'s`);
  };
  const findings: RowsOf = { table: FINDINGS, where: 'tenant_id = ?', params: [tenantId] };
  const rules: RowsOf = { table: FINDING_RULES, where: 'tenant_id = ?', params: [tenantId] };
  switch (op.kind) {
    case 'opsFailure':
      own(op.row.tenant_id);
      recordOpsFailureIn(store, op.row);
      if (op.audit) store.admin(op.audit);
      return { ledger: null };
    case 'sweepRun':
      own(op.row.tenant_id);
      recordSweepRunIn(store, op.row);
      return { ledger: null };
    case 'modelUsage':
      own(op.row.tenant_id);
      return { ledger: recordModelUsageIn(store, op.row) };
    case 'buildUsage':
      own(op.input.tenantId);
      return { ledger: recordBuildUsageIn(store, op.input) };
    case 'markup':
      own(op.values[1]);
      insertMarkupIn(store, op.values, op.audit);
      return { ledger: null };
    case 'findingStatus':
      return {
        ledger: touchedBy(store, [{ table: FINDINGS, where: 'tenant_id = ? AND id = ?', params: [tenantId, op.id] }], () =>
          auditedFindings(store, op.audit, (sql, write) => setFindingStatus(sql, tenant, op.id, op.status, op.at, write))) ?? null,
      };
    case 'findingRule':
      return {
        ledger: touchedBy(store, [findings, rules], () =>
          auditedFindings(store, op.audit, (sql, write) => createFindingRule(sql, tenant, op.input, op.createdBy, op.at, write))),
      };
    case 'endFindingRule':
      return {
        ledger: touchedBy(store, [rules], () =>
          auditedFindings(store, op.audit, (sql, write) => revokeFindingRule(sql, tenant, op.ruleId, op.at, write))) ?? null,
      };
    case 'expire':
      return { ledger: Object.fromEntries(EXPIRING_LEDGERS.map(({ table }) => [table, expireIn(store, table, undefined, op.limit)])) };
    case 'pruneFindings':
      return {
        ledger: touchedBy(store, [findings, rules], () =>
          auditedFindings(store, op.audit, (sql, write) => pruneFindings(sql, Date.now(), op.limit, write))),
      };
    case 'redact':
      own(op.target.tenantId);
      redactSubjectDirectoryText(doRedactionSql(store.sql), op.target, { part: 'tenant', wrote: (table, id) => store.touched?.(table, [id]) });
      return { ledger: null };
    default:
      throw new Error(`unknown ledger op ${(op as { kind: string }).kind}`);
  }
}

/** The family's reads of one tenant, as the directory asks its object. Each filter is judged before it is asked. */
export type LedgerRead =
  | { kind: 'opsFailures'; query: OpsFailureQuery; references?: string[] }
  | { kind: 'sweepRuns'; query: SweepRunQuery }
  | { kind: 'modelUsage'; query: ModelUsageQuery }
  | { kind: 'modelUsageMeter'; query: TenantModelUsageMeterFilter }
  | { kind: 'buildUsage'; query: TenantBuildUsageFilter }
  | { kind: 'markup' }
  | { kind: 'findings'; filter: FindingFilter }
  | { kind: 'findingRules'; activeAt: string | null; limit: number | null }
  | { kind: 'sweepStreaks'; units: string[]; succeededSince: string; attempts: ConnectorSweepAttemptRow[] };

export type LedgerReadResult =
  | OpsFailureEntry[]
  | SweepRunEntry[]
  | ModelUsageRow[]
  | TenantModelUsageMeterRow[]
  | TenantBuildUsageRow[]
  | MarkupScheduleRecord[]
  | FindingEntry[]
  | FindingRuleEntry[]
  | ConnectorSweepStreakRow[];

export function runLedgerRead(sql: SqlStorage, tenantId: string, q: LedgerRead): LedgerReadResult {
  const tenant = tenantId as TenantId;
  switch (q.kind) {
    case 'opsFailures':
      return listOpsFailuresIn(sql, { ...q.query, tenantId }, q.references);
    case 'sweepRuns':
      return listSweepRunsIn(sql, { ...q.query, tenantId });
    case 'modelUsage':
      return listModelUsageIn(sql, { ...q.query, tenantId });
    case 'modelUsageMeter':
      return modelUsageMeterIn(sql, { ...q.query, tenantId: tenant });
    case 'buildUsage':
      return buildUsageIn(sql, { ...q.query, tenantId: tenant });
    case 'markup':
      return markupRowsOf(sql, tenantId);
    case 'findings':
      return listFindings(doRedactionSql(sql), { ...q.filter, tenantId: tenant });
    case 'sweepStreaks':
      return connectorSweepStreaksIn(sql, q.units, q.succeededSince, q.attempts);
    case 'findingRules':
      return listFindingRules(doRedactionSql(sql), tenant, q.activeAt ?? undefined, q.limit ?? undefined);
    default:
      throw new Error(`unknown ledger read ${(q as { kind: string }).kind}`);
  }
}
