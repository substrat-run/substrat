import type { PlatformActorId } from '@substrat-run/contracts';
import type { RedactionSql } from './subject-redaction.js';
import type { HostAdmin } from './scope-host.js';
import { assertRowLimit } from './retention.js';
import { DIRECTORY_LAKE_UNSHIPPED_TEXT, projectDirectoryLakeRow } from './directory-lake-projection.js';
import { DIRECTORY_LAKE_ARCHIVED, sealAdminArchive, verifyAdminArchive, type AdminArchiveUnverified } from './directory-lake-archive.js';

/**
 * The directory's outbox to the lake (K-70, tenants × time data leaves the objects; step 2 of
 * docs/rfc/tenant-scale.md §12), as statements both adapters run against their directory.
 *
 * The directory keeps twelve data sets that grow with tenants times time: the admin log, the staff
 * access log, ops failures, sweep runs, model and build usage, the request, cost and meter days, and
 * the storage gauge's three kinds of day sample. Each is shipped to the lake the way a scope ships its events: a row is written into an
 * outbox in the SAME transaction as the row it records, and a drain ships the outbox in batches
 * and deletes what the sink confirmed. Nothing here prunes a source row. What is shipped stays in
 * the directory exactly as long as it did before; pruning to a window is a later, separate switch.
 *
 * **Captured by trigger, not by the writers.** An `AFTER INSERT` trigger on each captured table
 * (and `AFTER UPDATE` where rows change after they are written) copies the row into the outbox.
 * That keeps the guarantee K-70 asks of the admin log, written atomically with its change and
 * shipped after, without touching any of the writers: whatever transaction wrote the source row
 * wrote its outbox row, or neither. It also means a column added to a source table cannot be
 * forgotten the way #1237's was: the trigger's column list is derived from the table as built
 * (`ensureDirectoryLakeTriggers`), and re-derived whenever it differs.
 *
 * **Off unless switched on, per data set.** The triggers exist only for the data sets whose
 * capture is on (`_substrat_directory_capture`), and are dropped when it is switched off, so a
 * directory with capture off writes exactly what it wrote before this file existed. The two tables
 * below are created empty either way, because a directory restore builds every table it may load
 * from the directory's DDL.
 *
 * **What the lake gets.** Every version of a row the directory wrote while capture was on: an
 * update ships the row again, with a later `captured_at` and `seq`. A delete ships nothing, which
 * is what lets the directory prune a row the lake keeps. So a key's value in the lake is its
 * latest captured version, and an erasure that redacted a row in place (ops failures, sweep runs)
 * reaches the lake as a later version, not as the removal of the earlier one.
 *
 * **Not every column, for four data sets.** The outbox holds the whole row of the admin and access
 * logs, inside the directory like its source. What leaves it for the lake does not: the admin log's
 * `before`/`after` and the access log's `params` are projected per action and per read method on the
 * way out (`directory-lake-projection.ts`, #3481), because they can carry names, external ids and
 * typed text that no erasure reaches in the lake. The two failure logs' free text (an ops failure's
 * `message` and `reference`, a sweep run's `error`) is not even queued, and is dropped on the way out
 * from a row queued before it was not. Both reads below (`readDirectoryOutbox`, the backfill's page)
 * project, so a shipper cannot send a whole row.
 */

/** One captured data set: its table, its key, and the envelope columns the lake filters on. */
export interface DirectoryLakeDatasetSpec {
  table: string;
  /** The primary key, in order. One column ships as itself, more as a JSON array. */
  key: readonly string[];
  /** The row's own time: an ISO instant, or a UTC day. */
  at: string;
  tenant: string | null;
  scope: string | null;
  /** The column a reader most often filters on (an action, a method, an operation), or none. */
  kind: string | null;
  actor: string | null;
  /** Whether rows change after they are written, so an update is captured too. */
  updates: boolean;
  /** Columns the lake never gets: bookkeeping about the directory's copy, or free text that stays in it. */
  notShipped: readonly string[];
  /**
   * A further condition a row must meet before the window prune may delete it, beside the lake's own
   * confirmation, or none. Read by the prune and its census alike.
   */
  pruneWhere?: string;
}

export const DIRECTORY_LAKE_DATASETS = {
  admin_log: {
    table: '_substrat_admin_log', key: ['id'], at: 'at', tenant: 'tenant_id', scope: 'scope_id',
    kind: 'action', actor: 'actor', updates: false, notShipped: [],
  },
  // `drained_at` is the access log's own drain to R2 (K-24), stamped by an UPDATE: a fact about
  // that copy, and not a reason to ship the row a second time.
  // A row leaves the directory only once BOTH copies hold it (owner decision 2026-12-27): the lake's
  // (the window's verdict) and the file store's (`drained_at`). `pruneAccessLog` asks the lake in turn
  // (`accessLogLakeConfirmedCut`).
  access_log: {
    table: '_substrat_access_log', key: ['id'], at: 'at', tenant: 'tenant_id', scope: 'scope_id',
    kind: 'method', actor: 'actor', updates: false, notShipped: ['drained_at'], pruneWhere: 'drained_at IS NOT NULL',
  },
  // Updated in place by an erasure (`subject-redaction.ts`), so the redacted version ships too. Their
  // free text stays in the directory (`DIRECTORY_LAKE_UNSHIPPED_TEXT`, #3481), and the erasure's update
  // still ships a version: in a lake that took the text before, the key's latest version then has none.
  ops_failures: {
    table: '_substrat_ops_failures', key: ['id'], at: 'at', tenant: 'tenant_id', scope: 'scope_id',
    kind: 'operation', actor: 'actor', updates: true, notShipped: DIRECTORY_LAKE_UNSHIPPED_TEXT.ops_failures,
  },
  sweep_runs: {
    table: '_substrat_sweep_runs', key: ['id'], at: 'at', tenant: 'tenant_id', scope: 'scope_id',
    kind: 'kind', actor: null, updates: true, notShipped: DIRECTORY_LAKE_UNSHIPPED_TEXT.sweep_runs,
  },
  model_usage: {
    table: '_substrat_model_usage', key: ['id'], at: 'at', tenant: 'tenant_id', scope: 'scope_id',
    kind: 'model', actor: null, updates: false, notShipped: [],
  },
  build_usage: {
    table: '_substrat_build_usage', key: ['build_id'], at: 'at', tenant: 'tenant_id', scope: null,
    kind: 'vertical', actor: null, updates: false, notShipped: [],
  },
  // The three rollups upsert (`ON CONFLICT … DO UPDATE`), and cost days are re-attributed later.
  request_days: {
    table: '_substrat_request_days', key: ['day', 'tenant_id', 'vertical', 'scope_id'], at: 'day',
    tenant: 'tenant_id', scope: 'scope_id', kind: 'vertical', actor: null, updates: true, notShipped: [],
  },
  cost_days: {
    table: '_substrat_cost_days', key: ['day', 'script', 'scope_id', 'object_class', 'object_id', 'dimension'],
    at: 'day', tenant: 'tenant_id', scope: 'scope_id', kind: 'dimension', actor: null, updates: true, notShipped: [],
  },
  meter_days: {
    table: '_substrat_meter_days', key: ['day', 'tenant_id'], at: 'day', tenant: 'tenant_id', scope: null,
    kind: 'status', actor: null, updates: true, notShipped: [],
  },
  // The storage gauge's day samples (#1524, #2212, #2501), upserted when a day is read again. Shipped
  // so a tenant's alarm may prune its own past retention only once the lake holds them (owner decision
  // 2026-12-21, `pruneTenantScopeStorageRows`). No history reader reads them from the lake, so the
  // window prune refuses them (`DIRECTORY_LAKE_HISTORY_READ`).
  scope_storage: {
    table: '_substrat_scope_storage', key: ['scope_id', 'day'], at: 'day', tenant: 'tenant_id', scope: 'scope_id',
    kind: null, actor: null, updates: true, notShipped: [],
  },
  scope_store_storage: {
    table: '_substrat_scope_store_storage', key: ['scope_id', 'binding', 'day'], at: 'day', tenant: 'tenant_id', scope: 'scope_id',
    kind: 'binding', actor: null, updates: true, notShipped: [],
  },
  scope_attachment_storage: {
    table: '_substrat_scope_attachment_storage', key: ['scope_id', 'day'], at: 'day', tenant: 'tenant_id', scope: 'scope_id',
    kind: null, actor: null, updates: true, notShipped: [],
  },
} as const satisfies Record<string, DirectoryLakeDatasetSpec>;

export type DirectoryLakeDataset = keyof typeof DIRECTORY_LAKE_DATASETS;

export const DIRECTORY_LAKE_DATASET_NAMES = Object.keys(DIRECTORY_LAKE_DATASETS) as [DirectoryLakeDataset, ...DirectoryLakeDataset[]];

export const isDirectoryLakeDataset = (name: string): name is DirectoryLakeDataset =>
  Object.prototype.hasOwnProperty.call(DIRECTORY_LAKE_DATASETS, name);

/**
 * The outbox and the capture switch. `seq` is AUTOINCREMENT so a number is never handed out twice,
 * even once every row below it has been shipped and deleted: the lake orders a key's versions by it.
 * `row` is the whole source row as a JSON object of its columns, values as stored.
 */
export const DIRECTORY_LAKE_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_directory_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    dataset TEXT NOT NULL,
    row_key TEXT NOT NULL,
    tenant_id TEXT,
    scope_id TEXT,
    at TEXT NOT NULL,
    kind TEXT,
    actor TEXT,
    captured_at TEXT NOT NULL,
    row TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS _substrat_directory_capture (
    dataset TEXT PRIMARY KEY,
    since TEXT NOT NULL,
    backfill_until INTEGER NOT NULL DEFAULT 0,
    backfill_after INTEGER NOT NULL DEFAULT 0,
    backfilled_at TEXT
  );
  CREATE TABLE IF NOT EXISTS _substrat_directory_archive (
    dataset TEXT PRIMARY KEY,
    since TEXT NOT NULL,
    backfill_until INTEGER NOT NULL DEFAULT 0,
    backfill_after INTEGER NOT NULL DEFAULT 0,
    backfilled_at TEXT
  );
  CREATE TABLE IF NOT EXISTS _substrat_directory_prune_cursor (
    dataset TEXT PRIMARY KEY,
    after INTEGER NOT NULL DEFAULT 0
  );
`;

/**
 * Where the admin log's verified prune resumes (K-70): the rowid its last page ended at, or 0 once a walk
 * reached the end. Without it every pass would start at the oldest row, and rows that can never be proven
 * (a reaped tenant's, whose key is shredded) would take every pass's budget before a provable row is read.
 */
function readPruneCursor(sql: RedactionSql, dataset: DirectoryLakeDataset): number {
  const [row] = sql(`SELECT after FROM _substrat_directory_prune_cursor WHERE dataset = ?`, [dataset]) as { after: number }[];
  return row?.after ?? 0;
}

function writePruneCursor(sql: RedactionSql, dataset: DirectoryLakeDataset, after: number): void {
  if (!Number.isSafeInteger(after) || after < 0) throw new Error(`directory lake: a prune cursor is a rowid, got ${after}`);
  sql(
    `INSERT INTO _substrat_directory_prune_cursor (dataset, after) VALUES (?, ?) ON CONFLICT (dataset) DO UPDATE SET after = excluded.after`,
    [dataset, after],
  );
}

/** One outbox row, or one backfilled source row in the same shape (`seq` null: it never queued). */
export interface DirectoryLakeRow {
  seq: number | null;
  dataset: DirectoryLakeDataset;
  rowKey: string;
  tenantId: string | null;
  scopeId: string | null;
  at: string;
  kind: string | null;
  actor: string | null;
  capturedAt: string;
  /**
   * The source row, a JSON object text: whole, except for the data sets the lake gets a projection of
   * (`DIRECTORY_LAKE_PROJECTED`), whose free-form columns keep only what their projection names.
   */
  row: string;
  /**
   * The source row before its projection, only where the reader asked for it (`{ whole: true }`) and
   * only for the admin log: what `sealAdminArchive` seals into the lake row's `_archive` (K-70). Never
   * shipped as it is: the sink ships `row`, and the sweep drops this before the batch leaves.
   */
  whole?: string;
}

/**
 * Which data sets capture, and since when; the highest source rowid when capture began (every row
 * above it was written with the trigger in place, so a backfill stops there); how far a real
 * backfill has shipped (the rowid its next page starts after); and `backfilledAt` once it is done.
 */
export interface DirectoryLakeCaptureState {
  dataset: DirectoryLakeDataset;
  since: string;
  backfillUntil: number;
  backfillAfter: number;
  backfilledAt: string | null;
  /** The admin log's whole archive (K-70), while it is on; ABSENT otherwise and for every other data set. */
  archive?: DirectoryLakeArchiveState;
}

/**
 * The admin log's whole archive (`directory-lake-archive.ts`), as the directory records it
 * (`_substrat_directory_archive`). On since `since`: every admin row written after that is captured
 * and drained with its sealed whole copy, so only the rows up to `backfillUntil` (the table's last
 * rowid when it turned on) need the archive's own backfill, which `backfilledAt` says reached the
 * end. Switched off, or the admin log's capture switched off or reset, the record is dropped: the
 * rows written meanwhile reached the lake without their whole copy, or not at all, so only a new
 * backfill can vouch for them.
 */
export interface DirectoryLakeArchiveState {
  since: string;
  backfillUntil: number;
  backfillAfter: number;
  backfilledAt: string | null;
}

/** What one reconcile of the capture switch changed. */
export interface DirectoryLakeCaptureResult {
  enabled: DirectoryLakeDataset[];
  disabled: DirectoryLakeDataset[];
  current: DirectoryLakeCaptureState[];
  /** Triggers rebuilt because the table they copy no longer had the columns they named. */
  rebuilt: number;
  /** What the reconcile did to the admin log's archive record. ABSENT when nothing. */
  archive?: 'enabled' | 'disabled';
}

/** One page of a backfill: the rows in outbox shape, and the cursor after them. */
export interface DirectoryLakeBackfillPage {
  dataset: DirectoryLakeDataset;
  rows: DirectoryLakeRow[];
  /** The last source rowid read, to pass as `after` next; null when the page was empty. */
  next: number | null;
  /** Whether the walk reached the table's end with this page. */
  done: boolean;
  /**
   * The admin archive's walk only (`{ archive: true }`): which archive record the page was read
   * against. Its advance hands it back, so a page read before the archive was switched off and on
   * again cannot move, or finish, the new record's walk. ABSENT otherwise.
   */
  archive?: DirectoryLakeArchiveWalk;
}

/**
 * One archive record, as a walk of it names it: when it began and the last admin rowid it must walk
 * to. A record dropped and recorded again differs in both, since the reconcile that records it again
 * writes an admin row of its own and runs later.
 */
export interface DirectoryLakeArchiveWalk {
  since: string;
  until: number;
}

/**
 * Where the drained rows go. Injected, like `EventSink`: the control plane binds a Pipelines
 * stream; a self-host may bind nothing, and then keeps capture off.
 *
 * `ship` MUST be durable before it resolves: a resolved ship is what licenses deleting the outbox
 * rows, and a sink that returned early would turn the lake's copy into a claim nobody can check.
 */
export interface DirectoryLakeSink {
  /** `refused`: the rows the lake cannot hold. The sink left them out and shipped the rest, so they must stay queued. */
  ship(rows: DirectoryLakeRow[]): Promise<{ ref: string; refused?: DirectoryLakeRow[] }>;
}

const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const quoteText = (text: string): string => `'${text.replaceAll("'", "''")}'`;
const triggerName = (verb: 'i' | 'u', dataset: DirectoryLakeDataset) => `_substrat_directory_capture_${verb}_${dataset}`;
const CAPTURED_AT = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

function columnsOf(sql: RedactionSql, table: string): string[] {
  return (sql(`SELECT name FROM pragma_table_info(?, 'main')`, [table]) as { name: string }[]).map((c) => c.name);
}

/** The envelope and the row, as SQL expressions over one row named by `ref` (`NEW`, or the table). */
function rowExpressions(spec: DirectoryLakeDatasetSpec, columns: readonly string[], ref: string) {
  const col = (c: string) => `${ref}.${quoteIdent(c)}`;
  const opt = (c: string | null) => (c === null ? 'NULL' : col(c));
  const shipped = columns.filter((c) => !spec.notShipped.includes(c));
  return {
    key: spec.key.length === 1 ? `CAST(${col(spec.key[0]!)} AS TEXT)` : `json_array(${spec.key.map(col).join(', ')})`,
    tenant: opt(spec.tenant),
    scope: opt(spec.scope),
    at: col(spec.at),
    kind: opt(spec.kind),
    actor: opt(spec.actor),
    row: `json_object(${shipped.map((c) => `${quoteText(c)}, ${col(c)}`).join(', ')})`,
  };
}

/**
 * The capture triggers a data set needs against the table as it is built now. Spelled as
 * `sqlite_master` keeps it (no IF NOT EXISTS, single spaces), so one in place can be compared
 * with the one this schema needs, text for text.
 */
export function directoryLakeTriggerSql(sql: RedactionSql, dataset: DirectoryLakeDataset): { name: string; sql: string }[] {
  const spec: DirectoryLakeDatasetSpec = DIRECTORY_LAKE_DATASETS[dataset];
  const columns = columnsOf(sql, spec.table);
  const required = [...spec.key, spec.at, spec.tenant, spec.scope, spec.kind, spec.actor].filter((c): c is string => c !== null);
  const missing = required.filter((c) => !columns.includes(c));
  if (missing.length > 0) {
    throw new Error(`directory lake: ${spec.table} has no column ${missing.join(', ')}; the ${dataset} capture cannot be built`);
  }
  const e = rowExpressions(spec, columns, 'NEW');
  const body =
    `INSERT INTO _substrat_directory_outbox (dataset, row_key, tenant_id, scope_id, at, kind, actor, captured_at, row) ` +
    `VALUES (${quoteText(dataset)}, ${e.key}, ${e.tenant}, ${e.scope}, ${e.at}, ${e.kind}, ${e.actor}, ${CAPTURED_AT}, ${e.row});`;
  const on = (verb: 'i' | 'u', event: string) => {
    const name = triggerName(verb, dataset);
    return { name, sql: `CREATE TRIGGER ${quoteIdent(name)} AFTER ${event} ON ${quoteIdent(spec.table)} BEGIN ${body} END` };
  };
  return spec.updates ? [on('i', 'INSERT'), on('u', 'UPDATE')] : [on('i', 'INSERT')];
}

function dropTriggers(sql: RedactionSql, dataset: DirectoryLakeDataset): void {
  for (const verb of ['i', 'u'] as const) sql(`DROP TRIGGER IF EXISTS ${quoteIdent(triggerName(verb, dataset))}`, []);
}

/** Build or rebuild one data set's triggers where the ones in place differ. Returns how many it wrote. */
function ensureTriggers(sql: RedactionSql, dataset: DirectoryLakeDataset): number {
  let written = 0;
  for (const t of directoryLakeTriggerSql(sql, dataset)) {
    const held = (sql(`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?`, [t.name]) as { sql: string }[])[0];
    if (held?.sql === t.sql) continue;
    sql(`DROP TRIGGER IF EXISTS ${quoteIdent(t.name)}`, []);
    sql(t.sql, []);
    written += 1;
  }
  return written;
}

const maxRowid = (sql: RedactionSql, dataset: DirectoryLakeDataset): number =>
  (sql(`SELECT COALESCE(MAX(rowid), 0) AS m FROM ${quoteIdent(DIRECTORY_LAKE_DATASETS[dataset].table)}`, []) as { m: number }[])[0]?.m ?? 0;

interface MarkRow { dataset: string; since: string; backfill_until: number; backfill_after: number; backfilled_at: string | null }

const markOf = (r: MarkRow): DirectoryLakeArchiveState => ({
  since: r.since,
  backfillUntil: r.backfill_until,
  backfillAfter: r.backfill_after,
  backfilledAt: r.backfilled_at,
});

/** The admin log's archive record, or undefined while the archive is off. */
export function readDirectoryLakeArchive(sql: RedactionSql): DirectoryLakeArchiveState | undefined {
  const [r] = sql(
    `SELECT dataset, since, backfill_until, backfill_after, backfilled_at FROM _substrat_directory_archive WHERE dataset = ?`,
    [DIRECTORY_LAKE_ARCHIVED],
  ) as MarkRow[];
  return r ? markOf(r) : undefined;
}

export function readDirectoryLakeCapture(sql: RedactionSql): DirectoryLakeCaptureState[] {
  const archive = readDirectoryLakeArchive(sql);
  return (sql(`SELECT dataset, since, backfill_until, backfill_after, backfilled_at FROM _substrat_directory_capture ORDER BY dataset`, []) as {
    dataset: string; since: string; backfill_until: number; backfill_after: number; backfilled_at: string | null;
  }[])
    .filter((r) => isDirectoryLakeDataset(r.dataset))
    .map((r) => ({
      dataset: r.dataset as DirectoryLakeDataset,
      since: r.since,
      backfillUntil: r.backfill_until,
      backfillAfter: r.backfill_after,
      backfilledAt: r.backfilled_at,
      ...(archive && r.dataset === DIRECTORY_LAKE_ARCHIVED ? { archive } : {}),
    }));
}

/**
 * Every capturing data set's triggers, held to its table as built. Run where a directory is
 * constructed (a deploy that added a column rebuilds the trigger before the first write) and before
 * every drain (a restore drops every table, and its triggers with it). Writes nothing when nothing
 * differs.
 */
export function ensureDirectoryLakeTriggers(sql: RedactionSql): number {
  let written = 0;
  for (const { dataset } of readDirectoryLakeCapture(sql)) written += ensureTriggers(sql, dataset);
  return written;
}

/** How a reconcile of the capture switch treats the admin log's archive. */
export interface DirectoryLakeCaptureOptions {
  /**
   * K-70: whether the admin log's whole archive is on. Undefined leaves its record as it is, unless
   * the admin log's capture is off, which drops it.
   */
  archive?: boolean;
}

/**
 * Reconcile the capture switch to `wanted`, in the caller's transaction. A data set switched on
 * gets its triggers and `since = now`; one switched off loses them (its queued rows stay queued and
 * still drain). Switching one back on resets `since` and its backfill mark: the rows written while
 * it was off reached no outbox, so only a new backfill can vouch for them.
 *
 * The admin log's archive record follows in the same transaction (`reconcileArchive`): it exists
 * only while the archive is on AND the admin log captures, and only from a capture that began no
 * later than it did.
 */
export function setDirectoryLakeCapture(
  sql: RedactionSql,
  wanted: readonly DirectoryLakeDataset[],
  now: string,
  options: DirectoryLakeCaptureOptions = {},
): DirectoryLakeCaptureResult {
  for (const d of wanted) if (!isDirectoryLakeDataset(d)) throw new Error(`directory lake: no data set named ${String(d)}`);
  const before = new Set(readDirectoryLakeCapture(sql).map((c) => c.dataset));
  const want = new Set(wanted);
  const enabled: DirectoryLakeDataset[] = [];
  const disabled: DirectoryLakeDataset[] = [];
  let rebuilt = 0;
  for (const dataset of DIRECTORY_LAKE_DATASET_NAMES) {
    if (want.has(dataset) && !before.has(dataset)) {
      // Read and written in the transaction that creates the triggers: no row lands between them.
      const until = maxRowid(sql, dataset);
      sql(
        `INSERT INTO _substrat_directory_capture (dataset, since, backfill_until, backfill_after, backfilled_at) VALUES (?, ?, ?, 0, NULL)`,
        [dataset, now, until],
      );
      ensureTriggers(sql, dataset);
      enabled.push(dataset);
    } else if (!want.has(dataset) && before.has(dataset)) {
      dropTriggers(sql, dataset);
      sql(`DELETE FROM _substrat_directory_capture WHERE dataset = ?`, [dataset]);
      disabled.push(dataset);
    } else if (want.has(dataset)) {
      rebuilt += ensureTriggers(sql, dataset);
    } else {
      // Off, and recorded off: a trigger left by a half-applied reconcile is dropped anyway.
      dropTriggers(sql, dataset);
    }
  }
  const archive = reconcileArchive(sql, options.archive, now);
  return { enabled, disabled, current: readDirectoryLakeCapture(sql), rebuilt, ...(archive ? { archive } : {}) };
}

/**
 * The archive record, held to its rule. Recorded on, it vouches that every admin row after
 * `backfillUntil` reached the outbox (capture was on from before the record) and will drain with its
 * sealed copy (the drain seals while the archive is on, and the record goes the moment it is off).
 * So it is dropped in the same transaction as the admin log's capture, and a capture switched on again
 * starts a new record, with a new walk.
 */
function reconcileArchive(sql: RedactionSql, wanted: boolean | undefined, now: string): DirectoryLakeCaptureResult['archive'] {
  const capture = (sql(`SELECT since FROM _substrat_directory_capture WHERE dataset = ?`, [DIRECTORY_LAKE_ARCHIVED]) as { since: string }[])[0];
  const held = readDirectoryLakeArchive(sql);
  const on = capture !== undefined && (wanted ?? held !== undefined);
  if (!on) {
    if (!held) return undefined;
    sql(`DELETE FROM _substrat_directory_archive WHERE dataset = ?`, [DIRECTORY_LAKE_ARCHIVED]);
    return 'disabled';
  }
  if (held) return undefined;
  // Read and written in one transaction with the capture it relies on: no admin row lands between.
  sql(
    `INSERT INTO _substrat_directory_archive (dataset, since, backfill_until, backfill_after, backfilled_at) VALUES (?, ?, ?, 0, NULL)`,
    [DIRECTORY_LAKE_ARCHIVED, now, maxRowid(sql, DIRECTORY_LAKE_ARCHIVED)],
  );
  return 'enabled';
}

interface OutboxRow {
  seq: number; dataset: string; row_key: string; tenant_id: string | null; scope_id: string | null;
  at: string; kind: string | null; actor: string | null; captured_at: string; row: string;
}

/** How a reader of the outbox wants its rows. */
export interface DirectoryOutboxReadOptions {
  /** Also hand back each admin row whole (`DirectoryLakeRow.whole`), for the archive (K-70). */
  whole?: boolean;
}

/** One outbox (or backfilled) row as the lake gets it: projected, where its data set is (#3481). */
const fromOutbox = (r: OutboxRow, options: DirectoryOutboxReadOptions = {}): DirectoryLakeRow => ({
  seq: r.seq,
  dataset: r.dataset as DirectoryLakeDataset,
  rowKey: r.row_key,
  tenantId: r.tenant_id,
  scopeId: r.scope_id,
  at: r.at,
  kind: r.kind,
  actor: r.actor,
  capturedAt: r.captured_at,
  row: projectDirectoryLakeRow(r.dataset, r.row),
  ...(options.whole && r.dataset === 'admin_log' ? { whole: r.row } : {}),
});

/** The oldest `limit` queued rows, in the order they were written. */
export function readDirectoryOutbox(sql: RedactionSql, limit: number, options: DirectoryOutboxReadOptions = {}): DirectoryLakeRow[] {
  assertRowLimit('limit', limit);
  return (sql(
    `SELECT seq, dataset, row_key, tenant_id, scope_id, at, kind, actor, captured_at, row
       FROM _substrat_directory_outbox ORDER BY seq LIMIT ?`,
    [limit],
  ) as OutboxRow[]).map((r) => fromOutbox(r, options));
}

/**
 * Delete the queued rows up to and including `upToSeq`, once the sink has confirmed them. `seq`
 * is handed out in write order, so rows queued during the shipment sort after it and stay. `keep`
 * are the numbers the sink refused: they stay queued, which also holds their data set's prune.
 */
export function ackDirectoryOutbox(sql: RedactionSql, upToSeq: number, keep: readonly number[] = []): number {
  if (!Number.isSafeInteger(upToSeq) || upToSeq < 0) throw new Error(`directory lake: upToSeq must be a whole number, got ${upToSeq}`);
  const where = keep.length > 0 ? `seq <= ? AND seq NOT IN (SELECT value FROM json_each(?))` : `seq <= ?`;
  const params = keep.length > 0 ? [upToSeq, JSON.stringify(keep)] : [upToSeq];
  const n = (sql(`SELECT COUNT(*) AS n FROM _substrat_directory_outbox WHERE ${where}`, params) as { n: number }[])[0]?.n ?? 0;
  if (n > 0) sql(`DELETE FROM _substrat_directory_outbox WHERE ${where}`, params);
  return n;
}

/** How a backfill page is read. */
export interface DirectoryLakeBackfillReadOptions {
  /**
   * K-70: the admin archive's own backfill. The walk ends where the archive began
   * (`DirectoryLakeArchiveState.backfillUntil`) rather than where capture did, and each row comes
   * with its whole copy (`DirectoryLakeRow.whole`) for `sealAdminArchive`. Refused while the archive is off.
   */
  archive?: boolean;
}

/**
 * One page of the rows a data set already held, in the outbox's shape, read by rowid after
 * `after` and up to the rowid its capture began at (or the table's end, for a data set not
 * capturing, which only a dry run reads). Rows above that were captured by the trigger, so a walk
 * never chases the rows its own receipts write. Writes nothing: the backfill ships a page directly rather than queueing it, because a
 * table's whole history through the outbox would cost the directory two writes a row for nothing.
 * A row also captured by its trigger reaches the lake twice; the lake keeps a key's latest version.
 */
export function readDirectoryLakeBackfill(
  sql: RedactionSql,
  dataset: DirectoryLakeDataset,
  after: number,
  limit: number,
  options: DirectoryLakeBackfillReadOptions = {},
): DirectoryLakeBackfillPage {
  assertRowLimit('limit', limit);
  if (!isDirectoryLakeDataset(dataset)) throw new Error(`directory lake: no data set named ${String(dataset)}`);
  if (!Number.isSafeInteger(after) || after < 0) throw new Error(`directory lake: after must be a whole number, got ${after}`);
  const spec: DirectoryLakeDatasetSpec = DIRECTORY_LAKE_DATASETS[dataset];
  const e = rowExpressions(spec, columnsOf(sql, spec.table), 't');
  let until: number;
  let walk: DirectoryLakeArchiveWalk | undefined;
  if (options.archive) {
    if (dataset !== DIRECTORY_LAKE_ARCHIVED) throw new Error(`directory lake: only ${DIRECTORY_LAKE_ARCHIVED} has a whole archive, not ${dataset}`);
    const archive = readDirectoryLakeArchive(sql);
    if (!archive) throw new Error('directory lake: the admin archive is off, so there is nothing for its backfill to walk to');
    until = archive.backfillUntil;
    walk = { since: archive.since, until };
  } else {
    until = readDirectoryLakeCapture(sql).find((c) => c.dataset === dataset)?.backfillUntil ?? maxRowid(sql, dataset);
  }
  const rows = sql(
    `SELECT t.rowid AS rid, ${e.key} AS row_key, ${e.tenant} AS tenant_id, ${e.scope} AS scope_id, ${e.at} AS at,
            ${e.kind} AS kind, ${e.actor} AS actor, ${CAPTURED_AT} AS captured_at, ${e.row} AS row
       FROM ${quoteIdent(spec.table)} t WHERE t.rowid > ? AND t.rowid <= ? ORDER BY t.rowid LIMIT ?`,
    [after, until, limit],
  ) as (Omit<OutboxRow, 'seq' | 'dataset'> & { rid: number })[];
  return {
    dataset,
    rows: rows.map(({ rid: _rid, ...r }) => fromOutbox({ ...r, seq: null as unknown as number, dataset }, { whole: options.archive === true })),
    next: rows.length === 0 ? null : rows[rows.length - 1]!.rid,
    done: rows.length < limit || rows[rows.length - 1]!.rid >= until,
    ...(walk ? { archive: walk } : {}),
  };
}

/**
 * Record that a real backfill shipped one page of a CAPTURING data set: the page read after
 * `after` and ending at `next`. Refused unless `after` is where the last recorded page ended, so
 * the walk the mark vouches for has no gap, and refused for a data set not capturing (a row
 * written after the walk passed it would then reach no outbox). `done` records `backfilledAt`.
 * Returns the state after the call; writes nothing when the page was already recorded.
 *
 * `since` names the capture the page was read against (`DirectoryLakeCaptureState.since`), and a page
 * read against another is refused, as the admin archive's walk is (`advanceDirectoryLakeArchiveBackfill`).
 * Capture switched off and on again while a page was being shipped resets the mark to rowid 0, so the
 * old page's `after` matches the new walk and would otherwise finish it, leaving the rows written while
 * capture was off in no outbox and in no backfill, and a prune that trusts the mark free to delete them.
 * Omitted, nothing is compared, as before.
 */
export function advanceDirectoryLakeBackfill(
  sql: RedactionSql,
  dataset: DirectoryLakeDataset,
  page: { after: number; next: number | null; done: boolean; since?: string },
  now: string,
): { state: DirectoryLakeCaptureState; changed: boolean } {
  const held = readDirectoryLakeCapture(sql).find((c) => c.dataset === dataset);
  if (!held) throw new Error(`directory lake: ${dataset} is not capturing, so a backfill of it vouches for nothing`);
  if (page.since !== undefined && page.since !== held.since) {
    throw new Error(
      `directory lake: the page was read against the ${dataset} capture begun ${page.since}, and the capture now is the one begun ${held.since}; read the page again`,
    );
  }
  const changed = advanceMark(sql, '_substrat_directory_capture', dataset, dataset, held, page, now);
  return { state: changed ? readDirectoryLakeCapture(sql).find((c) => c.dataset === dataset)! : held, changed };
}

/** One shipped page of the admin archive's walk, with the record it was read against. */
export interface DirectoryLakeArchivePage {
  after: number;
  next: number | null;
  done: boolean;
  archive: DirectoryLakeArchiveWalk;
}

/**
 * `advanceDirectoryLakeBackfill`, for the admin archive's own backfill (`readDirectoryLakeBackfill`
 * with `{ archive: true }`): records that a page of whole admin rows, each sealed under its owner's
 * key, shipped. The same rules: no gap, and refused while the archive is off (a record dropped and
 * started again begins its walk at rowid 0). And refused for a page read against another record
 * (`page.archive`): a page shipped while the archive went off and on again starts at rowid 0 like the
 * new walk does, and would otherwise move it, or finish it short of the rows the new record covers.
 */
export function advanceDirectoryLakeArchiveBackfill(
  sql: RedactionSql,
  page: DirectoryLakeArchivePage,
  now: string,
): { state: DirectoryLakeArchiveState; changed: boolean } {
  const held = readDirectoryLakeArchive(sql);
  if (!held) throw new Error('directory lake: the admin archive is off, so a backfill of it vouches for nothing');
  if (page.archive?.since !== held.since || page.archive.until !== held.backfillUntil) {
    throw new Error(
      `directory lake: the page was read against the admin archive recorded ${page.archive?.since ?? '(unnamed)'} up to rowid ` +
        `${page.archive?.until ?? '?'}, and the archive now is the one recorded ${held.since} up to rowid ${held.backfillUntil}; read the page again`,
    );
  }
  const { after, next, done } = page;
  const changed = advanceMark(sql, '_substrat_directory_archive', DIRECTORY_LAKE_ARCHIVED, 'admin archive', held, { after, next, done }, now);
  return { state: changed ? readDirectoryLakeArchive(sql)! : held, changed };
}

/** One backfill mark moved past one shipped page, without a gap. Returns whether it wrote. */
function advanceMark(
  sql: RedactionSql,
  table: '_substrat_directory_capture' | '_substrat_directory_archive',
  dataset: DirectoryLakeDataset,
  name: string,
  held: { backfillAfter: number; backfilledAt: string | null },
  page: { after: number; next: number | null; done: boolean },
  now: string,
): boolean {
  // Once it reached the end, a later page vouches for nothing new: rows written since are captured.
  if (held.backfilledAt !== null) return false;
  const to = page.next ?? page.after;
  if (page.after !== held.backfillAfter) {
    throw new Error(`directory lake: the ${name} backfill resumes after rowid ${held.backfillAfter}, not ${page.after}`);
  }
  if (to < page.after) throw new Error(`directory lake: a backfill page cannot end (${to}) before it starts (${page.after})`);
  const backfilledAt = page.done ? now : null;
  if (to === held.backfillAfter && backfilledAt === null) return false;
  sql(`UPDATE ${table} SET backfill_after = ?, backfilled_at = COALESCE(backfilled_at, ?) WHERE dataset = ?`, [to, backfilledAt, dataset]);
  return true;
}

/** Why a prune of a data set did nothing this time, when it did nothing for a reason. */
export type DirectoryLakePruneRefusal = 'not-capturing' | 'not-backfilled' | 'not-archived' | 'queued-before-window' | 'not-verified';

/**
 * What a prune of one data set to `before` would rest on, read without writing. Each fact is one of
 * the prune's own guards, and `refused` is the first that fails (or `null`: the lake provably holds
 * every row older than the cut). `pruneDirectoryLakeWindow` decides from this and nothing else, so
 * the verdict and the prune cannot disagree.
 *
 * What it cannot see, because the directory does not hold it: which lake a finished backfill went
 * into (a lake table recreated without the capture reset still reads as backfilled here), and
 * whether the stream committed what it confirmed into the lake's table. The census reads the keys
 * that settle both (`readDirectoryLakeCensus`).
 */
export interface DirectoryLakePruneVerdict {
  dataset: DirectoryLakeDataset;
  /** The cut as the data set compares it: the instant, or its UTC day for a day-keyed data set. */
  cut: string;
  /** Whether the data set captures (`_substrat_directory_capture`). */
  capturing: boolean;
  /** When its backfill reached the end, while it captures; null until then. */
  backfilledAt: string | null;
  /**
   * The admin log only (K-70, the owner's decision of 2026-12-08): when its whole archive's backfill
   * reached the end, while the archive is on; null until then, and null while it is off. ABSENT for
   * every other data set. Until it is set, a prune of the admin log is refused (`not-archived`): the
   * lake would hold the projection of a pruned row but not the row.
   */
  archivedAt?: string | null;
  /** Whether any of its rows older than the cut is still queued, so not yet confirmed by the sink. */
  queuedBeforeCut: boolean;
  refused: DirectoryLakePruneRefusal | null;
}

/** A data set's own further prune condition, as a clause to append, or nothing. */
const pruneWhereOf = (spec: DirectoryLakeDatasetSpec): string => (spec.pruneWhere ? ` AND (${spec.pruneWhere})` : '');

/**
 * Why an access-log prune deletes nothing on a directory. On a host with a lake, the lake's refusal
 * (`not-capturing`, `not-backfilled`), or `queued-for-lake` for drained rows the lake has not confirmed yet. On a
 * host configured without one, `lake-not-bound` when its directory still captures the access log or holds rows
 * queued for its lake: the signature of a binding lost by mistake, not of a deployment that never had a lake. The
 * prune refuses against that contradiction; it does not infer a lake from it.
 */
export type AccessLogPruneHoldReason = 'not-capturing' | 'not-backfilled' | 'lake-not-bound' | 'queued-for-lake';

/**
 * The lake's half of an access-log row's two confirmations, for the file store's prune (`pruneAccessLog`).
 * `lake` is the host's configuration, never inferred from what is captured. Without a lake, the file store's
 * confirmation alone (`cut: null`), unless the directory contradicts it (`lake-not-bound`). With one: refused
 * while the access log is not captured or its backfill has not finished; otherwise `cut`, the time of the oldest
 * access-log row still queued for the lake, so every row before it has been shipped and acknowledged (`null`:
 * none is queued). A failed lake pass leaves its rows queued, so a row the lake never confirmed is never before
 * the cut. `reason: null`: no drained row to prune.
 *
 * Its cost does not grow with a stuck lake's backlog. The oldest drained row (the first by id, since the drain
 * stamps a prefix in id order) is read first, and when a row queued for the lake is no younger than it, nothing
 * can be pruned and nothing else is read. The exact cut, a scan of the queued rows, is read only when the prune
 * will delete something.
 */
export type AccessLogLakeConfirmation =
  | { prune: true; cut: string | null }
  | { prune: false; reason: AccessLogPruneHoldReason | null; oldestDrainedAt?: string };

export function accessLogLakeConfirmation(sql: RedactionSql, lake: boolean): AccessLogLakeConfirmation {
  const held = readDirectoryLakeCapture(sql).find((c) => c.dataset === 'access_log');
  if (!lake) {
    const queued = sql(`SELECT 1 AS q FROM _substrat_directory_outbox WHERE dataset = 'access_log' LIMIT 1`, []).length > 0;
    return held || queued ? { prune: false, reason: 'lake-not-bound', ...oldestDrained(sql) } : { prune: true, cut: null };
  }
  if (!held) return { prune: false, reason: 'not-capturing', ...oldestDrained(sql) };
  if (held.backfilledAt === null) return { prune: false, reason: 'not-backfilled', ...oldestDrained(sql) };
  const head = oldestDrained(sql).oldestDrainedAt;
  if (head === undefined) return { prune: false, reason: null };
  const blocked = sql(`SELECT 1 AS q FROM _substrat_directory_outbox WHERE dataset = 'access_log' AND at <= ? LIMIT 1`, [head]).length > 0;
  if (blocked) return { prune: false, reason: 'queued-for-lake', oldestDrainedAt: head };
  const oldest = sql(`SELECT MIN(at) AS at FROM _substrat_directory_outbox WHERE dataset = 'access_log'`, []) as { at: string | null }[];
  return { prune: true, cut: oldest[0]?.at ?? null };
}

/** The oldest access-log row's time, when it is drained: one row read. */
function oldestDrained(sql: RedactionSql): { oldestDrainedAt?: string } {
  const head = (sql(`SELECT at, drained_at FROM _substrat_access_log ORDER BY id LIMIT 1`, []) as { at: string; drained_at: string | null }[])[0];
  return head && head.drained_at !== null ? { oldestDrainedAt: head.at } : {};
}

/**
 * Why drained access-log rows stay in the directory, and the time of the oldest. `null` when no drained row is
 * held back. A read, for the pass's report, made only on a pass that pruned nothing.
 */
export interface AccessLogPruneHold {
  reason: AccessLogPruneHoldReason;
  oldestUnconfirmedAt: string;
}

export function accessLogPruneHoldOf(sql: RedactionSql, lake: boolean): AccessLogPruneHold | null {
  const c = accessLogLakeConfirmation(sql, lake);
  if (c.prune || c.reason === null || c.oldestDrainedAt === undefined) return null;
  return { reason: c.reason, oldestUnconfirmedAt: c.oldestDrainedAt };
}

export function directoryLakePruneVerdict(sql: RedactionSql, dataset: DirectoryLakeDataset, before: string): DirectoryLakePruneVerdict {
  if (!isDirectoryLakeDataset(dataset)) throw new Error(`directory lake: no data set named ${String(dataset)}`);
  const spec: DirectoryLakeDatasetSpec = DIRECTORY_LAKE_DATASETS[dataset];
  const cut = spec.at === 'day' ? before.slice(0, 10) : before;
  const held = readDirectoryLakeCapture(sql).find((c) => c.dataset === dataset);
  const queuedBeforeCut = sql(`SELECT 1 AS q FROM _substrat_directory_outbox WHERE dataset = ? AND at < ? LIMIT 1`, [dataset, cut]).length > 0;
  const archived = dataset === DIRECTORY_LAKE_ARCHIVED;
  const archivedAt = held?.archive?.backfilledAt ?? null;
  const refused: DirectoryLakePruneRefusal | null = !held
    ? 'not-capturing'
    : held.backfilledAt === null
      ? 'not-backfilled'
      : archived && archivedAt === null
        ? 'not-archived'
        : queuedBeforeCut
          ? 'queued-before-window'
          : null;
  return {
    dataset, cut, capturing: held !== undefined, backfilledAt: held?.backfilledAt ?? null,
    ...(archived ? { archivedAt } : {}),
    queuedBeforeCut, refused,
  };
}

/**
 * One page of the census (K-70, the owner's decision of 2026-12-08 on #3481): the keys of the rows a
 * prune of `dataset` to `before` would delete, read without writing, in the prune's own order and
 * under its own condition (`at` before the cut, by rowid), each spelled as the lake spells its
 * `row_key`. Whoever holds the lake checks every key against it. That settles the two facts the
 * prune verdict cannot see from the directory: a lake table recreated after its backfill finished
 * holds none of the old keys, and a row the stream confirmed but never committed is missing.
 *
 * `verdict` is the prune's own, read in the same call, so a census page says both what the
 * directory would refuse on and which keys the lake must hold.
 */
export interface DirectoryLakeCensusPage {
  dataset: DirectoryLakeDataset;
  verdict: DirectoryLakePruneVerdict;
  /** Each row older than the cut after `after`: its key as the lake holds it, and its own time. */
  rows: DirectoryLakeCensusRow[];
  /** The last source rowid read, to pass as `after` next; null when the page was empty. */
  next: number | null;
  /** Whether the walk reached the end of the rows older than the cut with this page. */
  done: boolean;
  /** With `{ resume: true }`: the rowid the page started after, read from the prune's cursor. ABSENT otherwise. */
  from?: number;
}

/** One row of a census page. */
export interface DirectoryLakeCensusRow {
  /**
   * The source row's rowid: what `pruneDirectoryLakeWindow`'s `verified` names. ABSENT from a directory
   * on the code before it, which then cannot hand the admin log a list to prune by, so prunes none of it.
   */
  seq?: number;
  rowKey: string;
  at: string;
  /** With `{ whole: true }`, for the admin log only (K-70): the row's tenant, whose archive key sealed it. */
  tenantId?: string | null;
  /** With `{ whole: true }`, for the admin log only: the whole source row as the archive sealed it. */
  whole?: string;
}

/** How a census page is read. */
export interface DirectoryLakeCensusReadOptions {
  /**
   * K-70: also hand back each admin row whole, with its tenant, so its sealed archive in the lake can be
   * opened and compared with it (`verifyAdminArchive`). Refused for every other data set.
   */
  whole?: boolean;
  /**
   * K-70: start where the admin log's verified prune left off (`_substrat_directory_prune_cursor`) instead
   * of at `after`, and from the first row again when nothing is left after it. Admin log only.
   */
  resume?: boolean;
}

export function readDirectoryLakeCensus(
  sql: RedactionSql,
  dataset: DirectoryLakeDataset,
  before: string,
  after: number,
  limit: number,
  options: DirectoryLakeCensusReadOptions = {},
): DirectoryLakeCensusPage {
  assertRowLimit('limit', limit);
  if (!Number.isSafeInteger(after) || after < 0) throw new Error(`directory lake: after must be a whole number, got ${after}`);
  const verdict = directoryLakePruneVerdict(sql, dataset, before);
  const whole = options.whole === true;
  const resume = options.resume === true;
  if ((whole || resume) && dataset !== DIRECTORY_LAKE_ARCHIVED) throw new Error(`directory lake: only ${DIRECTORY_LAKE_ARCHIVED} has a whole archive, not ${dataset}`);
  const spec: DirectoryLakeDatasetSpec = DIRECTORY_LAKE_DATASETS[dataset];
  const e = rowExpressions(spec, columnsOf(sql, spec.table), 't');
  const read = (from: number) => sql(
    `SELECT t.rowid AS rid, ${e.key} AS row_key, ${e.at} AS at${whole ? `, ${e.tenant} AS tenant_id, ${e.row} AS row` : ''}
       FROM ${quoteIdent(spec.table)} t
      WHERE ${e.at} < ? AND t.rowid > ?${pruneWhereOf(spec)} ORDER BY t.rowid LIMIT ?`,
    [verdict.cut, from, limit],
  ) as { rid: number; row_key: string; at: string; tenant_id?: string | null; row?: string }[];
  let from = resume ? readPruneCursor(sql, dataset) : after;
  let rows = read(from);
  // Nothing left after the cursor: the walk wraps to the first row.
  if (resume && rows.length === 0 && from > 0) rows = read((from = 0));
  return {
    ...(resume ? { from } : {}),
    dataset,
    verdict,
    rows: rows.map((r) => ({
      seq: r.rid,
      rowKey: String(r.row_key),
      at: r.at,
      ...(whole ? { tenantId: r.tenant_id ?? null, whole: r.row! } : {}),
    })),
    next: rows.length === 0 ? null : rows[rows.length - 1]!.rid,
    done: rows.length < limit,
  };
}

/**
 * K-70's window, applied: delete up to `limit` of a data set's rows older than `before`, oldest
 * first, **only rows the lake already holds.** That is provable for a data set, not per row:
 *
 * - it captures, and its backfill reached the end (`backfilledAt`), so every row written before
 *   capture began was shipped by the backfill and every row since was queued by its trigger;
 * - and none of its queued rows is older than `before`, so every such row has been confirmed by
 *   the sink and acknowledged out of the outbox. A row changed after it shipped (an erasure's
 *   in-place redaction) is queued again with its own time, so it holds the prune until it ships.
 * - and, for the admin log, its whole archive is on and its own backfill reached the end
 *   (`DirectoryLakePruneVerdict.archivedAt`), so the lake holds every pruned admin row sealed whole,
 *   not only its projection (K-70, the owner's decision of 2026-12-08).
 *
 * Otherwise it deletes nothing and says why (`directoryLakePruneVerdict`, the same reads). A delete
 * queues nothing (no delete trigger), so the lake keeps every pruned row. Day-keyed data sets
 * compare the day with `before`'s UTC day.
 *
 * **The admin log is pruned row by row, never by the cut alone** (K-70, the owner's decision of
 * 2026-12-21: the archive is verified before anything is pruned). The verdict proves the archive's
 * walk ended; it cannot prove the lake committed a sealed copy of a given row, or that it opens to the
 * row. So the admin log deletes only the rows named in `verified`: rowids whose sealed copy the caller
 * has just read from the lake, opened with the owner's key and found equal to the directory's own row
 * (`verifyAdminArchive`). Without the list it deletes nothing (`not-verified`). A rowid in the list
 * that is not older than the cut is kept. `cursor` records where the next pass's walk resumes
 * (`readDirectoryLakeCensus`'s `resume`): the page's last rowid, or 0 when the page ended the walk.
 */
export function pruneDirectoryLakeWindow(
  sql: RedactionSql,
  dataset: DirectoryLakeDataset,
  before: string,
  limit: number,
  options: { verified?: readonly number[]; cursor?: number } = {},
): { pruned: number; refused: DirectoryLakePruneRefusal | null } {
  assertRowLimit('limit', limit);
  const verdict = directoryLakePruneVerdict(sql, dataset, before);
  if (verdict.refused !== null) return { pruned: 0, refused: verdict.refused };
  const { at } = DIRECTORY_LAKE_DATASETS[dataset];
  const table = quoteIdent(DIRECTORY_LAKE_DATASETS[dataset].table);
  if (dataset === DIRECTORY_LAKE_ARCHIVED) {
    const verified = options.verified;
    if (verified === undefined) return { pruned: 0, refused: 'not-verified' };
    // Where the next pass resumes, moved in the same transaction as the rows this page proved.
    if (options.cursor !== undefined) writePruneCursor(sql, dataset, options.cursor);
    if (verified.some((n) => !Number.isSafeInteger(n) || n < 1)) throw new Error('directory lake: a verified row is a rowid');
    if (verified.length === 0) return { pruned: 0, refused: null };
    const where = `${quoteIdent(at)} < ? AND rowid IN (SELECT value FROM json_each(?))`;
    const params = [verdict.cut, JSON.stringify(verified)];
    const doomed = sql(`SELECT rowid AS rid FROM ${table} WHERE ${where} ORDER BY rowid LIMIT ?`, [...params, limit]) as { rid: number }[];
    if (doomed.length === 0) return { pruned: 0, refused: null };
    sql(`DELETE FROM ${table} WHERE rowid IN (SELECT value FROM json_each(?))`, [JSON.stringify(doomed.map((d) => d.rid))]);
    return { pruned: doomed.length, refused: null };
  }
  const also = pruneWhereOf(DIRECTORY_LAKE_DATASETS[dataset]);
  const doomed = sql(`SELECT rowid AS rid FROM ${table} WHERE ${quoteIdent(at)} < ?${also} ORDER BY rowid LIMIT ?`, [verdict.cut, limit]) as { rid: number }[];
  if (doomed.length === 0) return { pruned: 0, refused: null };
  sql(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${quoteIdent(at)} < ?${also} ORDER BY rowid LIMIT ?)`, [verdict.cut, limit]);
  return { pruned: doomed.length, refused: null };
}

/**
 * The switch as the control plane's environment spells it: unset, empty or `off` captures
 * nothing; `all` captures every data set; otherwise a comma list of data set names, which is the
 * whole list. A list whose every name is written `+name` ADDS those data sets to `defaults` instead
 * (`+ops_failures,+sweep_runs`): capturing one more data set then cannot drop a default by being
 * left out of the list, which would stop its capture and reset its backfill mark. A list mixing
 * the two spellings is refused, and so is a name this code does not know, so a typo cannot read
 * as "on".
 */
export function parseDirectoryLakeCapture(
  value: string | undefined,
  defaults: readonly DirectoryLakeDataset[] = [],
): DirectoryLakeDataset[] {
  const text = (value ?? '').trim();
  if (text === '' || text === 'off') return [];
  if (text === 'all') return [...DIRECTORY_LAKE_DATASET_NAMES];
  const items = text.split(',').map((s) => s.trim()).filter((s) => s !== '');
  const adding = items.filter((s) => s.startsWith('+')).length;
  if (adding > 0 && adding !== items.length) {
    throw new Error('directory lake: a list is either the whole list or additions (+name) to the default, not both');
  }
  const names = [...new Set(adding > 0 ? items.map((s) => s.slice(1).trim()) : items)];
  const unknown = names.filter((n) => !isDirectoryLakeDataset(n));
  if (unknown.length > 0) {
    throw new Error(`directory lake: unknown data set ${unknown.join(', ')} (known: ${DIRECTORY_LAKE_DATASET_NAMES.join(', ')}, or all, or off)`);
  }
  return adding > 0 ? [...new Set([...defaults, ...(names as DirectoryLakeDataset[])])] : (names as DirectoryLakeDataset[]);
}

/**
 * K-70's proposed window: how many days of each captured data set the directory keeps once the
 * prune is switched on, and the boundary a history read splits at (directory after, lake before).
 * 35 days covers a billing period and a dispute. An open choice in K-70; one constant on purpose.
 */
export const DIRECTORY_LAKE_WINDOW_DAYS = 35;

/**
 * The start of a data set's window: rows at or after it are the directory's to answer and to keep, and
 * the prune, the census and the history reads all cut here. `DIRECTORY_LAKE_WINDOW_DAYS` back, except
 * for meter days, which K-70 keeps for the current and the previous billing period: a calendar month of
 * UTC days each, so from the first of the month before.
 */
export function directoryLakeWindowStart(dataset: DirectoryLakeDataset, nowMs: number, windowDays = DIRECTORY_LAKE_WINDOW_DAYS): string {
  if (dataset === 'meter_days') {
    const now = new Date(nowMs);
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString();
  }
  return new Date(nowMs - windowDays * 86_400_000).toISOString();
}

/** How many outbox rows one batch ships by default, and how many batches one pass may drain. */
export const DIRECTORY_LAKE_BATCH = 500;
export const DIRECTORY_LAKE_BATCHES_PER_PASS = 8;

/** Per data set, a window in days other than the default (`DirectoryLakeSweepOptions.windows`). */
export type DirectoryLakeWindows = Partial<Record<DirectoryLakeDataset, number>>;

export interface DirectoryLakeSweepOptions {
  sink: DirectoryLakeSink;
  /** The data sets that capture. Empty switches capture off; queued rows still drain. */
  capture: readonly DirectoryLakeDataset[];
  /**
   * The data sets whose rows older than the window are pruned once the lake holds them
   * (`pruneDirectoryLakeWindow`). Empty, the default, prunes nothing. The caller decides which may
   * be listed: one whose history readers do not read the lake yet must not be.
   */
  prune?: readonly DirectoryLakeDataset[];
  /** The window, in days; `DIRECTORY_LAKE_WINDOW_DAYS` by default. Meter days keep their billing periods. */
  windowDays?: number;
  /**
   * A data set's own window, in days, over `windowDays`. The admin log is never pruned on the default:
   * its window is the owner's choice (K-70), so it is pruned only with its own entry here, and listed
   * in `prune` without one it is left alone (`no-window`).
   */
  windows?: DirectoryLakeWindows;
  /** The pass's clock, for the window's start. */
  nowMs?: number;
  batch?: number;
  batchesPerPass?: number;
  /**
   * K-70: ship each admin row with its whole copy sealed under its owner's archive key
   * (`sealAdminArchive`). Off by default. On, a batch is never shipped without it: a host that cannot
   * seal (no `sealAdminArchive`, no key in its box) ships nothing and the rows stay queued.
   */
  archiveAdminLog?: boolean;
  /**
   * K-70: the lake's versions of admin rows, by key: each version's `row` column, read from the lake
   * the pass ships to. The admin log is pruned only through it (the owner's decision of 2026-12-21: the
   * archive is verified before anything is pruned): each page of rows older than the window is read
   * whole, their sealed copies are looked up here and opened (`verifyAdminArchive`), and only the rows
   * that open to the directory's own row are deleted. Absent, the admin log is not pruned (`not-verified`).
   */
  adminArchiveLake?: (rowKeys: readonly string[]) => Promise<ReadonlyMap<string, readonly string[]>>;
}

/** How many admin rows one verification reads and asks the lake for: one lake query of `row_key IN (…)`. */
export const DIRECTORY_LAKE_ARCHIVE_VERIFY_PAGE = 200;

export interface DirectoryLakeSweepReport {
  /** What the reconcile changed, or null when the host has no directory outbox. */
  capture: DirectoryLakeCaptureResult | null;
  shipped: number;
  acked: number;
  ref: string | null;
  /** Rows the lake cannot hold, still queued after this pass. ABSENT when none. They are offered again on every pass. */
  refused?: number;
  /** Per data set listed for pruning: rows pruned this pass, or why none were. */
  pruned?: Partial<Record<DirectoryLakeDataset, number | DirectoryLakePruneRefusal | 'no-window'>>;
  /** With the archive on: admin rows shipped with their sealed whole copy, and those whose owner's key was shredded. ABSENT when off. */
  archive?: { archived: number; shredded: number };
  /**
   * The admin log's verification before its prune: rows whose sealed copy opened to the directory's row,
   * and those kept, by why (`AdminArchiveUnverified`). ABSENT when the admin log was not walked.
   */
  archiveVerify?: { verified: number; unverified: Partial<Record<AdminArchiveUnverified, number>> };
}

/**
 * The pass's phase: reconcile the switch, then ship → confirm → delete, batch after batch while
 * each comes back full, up to `batchesPerPass`. A throw anywhere leaves the unconfirmed rows queued,
 * so the next pass ships them again (at least once, never fewer).
 */
export async function sweepDirectoryLake(
  admin: HostAdmin,
  actor: PlatformActorId,
  options: DirectoryLakeSweepOptions,
  out: DirectoryLakeSweepReport,
): Promise<void> {
  if (!admin.setDirectoryLakeCapture || !admin.directoryOutbox || !admin.ackDirectoryOutbox) return;
  const batch = options.batch ?? DIRECTORY_LAKE_BATCH;
  const batches = options.batchesPerPass ?? DIRECTORY_LAKE_BATCHES_PER_PASS;
  assertRowLimit('batch', batch);
  const archive = options.archiveAdminLog === true;
  out.capture = await admin.setDirectoryLakeCapture(actor, options.capture, { archive });
  if (archive && !admin.sealAdminArchive) throw new Error('directory lake: the admin archive is on, and this host cannot seal it');
  if (archive) out.archive = { archived: 0, shredded: 0 };
  for (let i = 0; i < batches; i++) {
    const read = await admin.directoryOutbox(actor, batch, archive ? { whole: true } : undefined);
    // `break`, never `return`: an empty outbox is a quiet directory, and its prune still runs.
    if (read.length === 0) break;
    let pending = read;
    if (archive) {
      const sealed = await sealAdminArchive(read, (items) => admin.sealAdminArchive!(actor, items));
      pending = sealed.rows;
      out.archive!.archived += sealed.archived;
      out.archive!.shredded += sealed.shredded;
    }
    const { ref, refused = [] } = await options.sink.ship(pending);
    // Refused rows are the oldest from here on, so every later batch of this pass meets them again.
    if (refused.length > 0) out.refused = refused.length;
    if (refused.length === pending.length) break;
    out.shipped += pending.length - refused.length;
    out.ref = ref;
    out.acked += await admin.ackDirectoryOutbox(actor, pending[pending.length - 1]!.seq!, ref, refused.map((r) => r.seq!));
    if (pending.length < batch) break;
  }
  // After the drain, so rows it just acknowledged count as shipped.
  if (options.prune && options.prune.length > 0 && admin.pruneDirectoryLakeWindow) {
    out.pruned = {};
    for (const dataset of options.prune) {
      const own = options.windows?.[dataset];
      if (dataset === DIRECTORY_LAKE_ARCHIVED && own === undefined) {
        out.pruned[dataset] = 'no-window';
        continue;
      }
      const before = directoryLakeWindowStart(dataset, options.nowMs ?? Date.now(), own ?? options.windowDays);
      if (dataset === DIRECTORY_LAKE_ARCHIVED) {
        out.pruned[dataset] = await pruneVerifiedAdminRows(admin, actor, options, before, Math.min(batch, DIRECTORY_LAKE_ARCHIVE_VERIFY_PAGE), batches, out);
        continue;
      }
      let total = 0;
      let refused: DirectoryLakePruneRefusal | null = null;
      for (let i = 0; i < batches; i++) {
        const r = await admin.pruneDirectoryLakeWindow(actor, dataset, before, batch);
        total += r.pruned;
        refused = r.refused;
        if (r.refused !== null || r.pruned < batch) break;
      }
      out.pruned[dataset] = total === 0 && refused !== null ? refused : total;
    }
  }
}

/**
 * The admin log's prune, page by page: read the rows older than the cut whole, prove each archived in the
 * lake (`verifyAdminArchive`), and delete only those (`pruneDirectoryLakeWindow`'s `verified`). A row that
 * does not prove out is kept and counted, and the walk goes past it. The walk resumes on the next pass
 * where this one stopped (the prune's cursor) and wraps to the first row at the end, so rows that never
 * prove out cost each walk one reading, and a provable row after them is reached within a walk.
 */
async function pruneVerifiedAdminRows(
  admin: HostAdmin,
  actor: PlatformActorId,
  options: DirectoryLakeSweepOptions,
  before: string,
  limit: number,
  pages: number,
  out: DirectoryLakeSweepReport,
): Promise<number | DirectoryLakePruneRefusal> {
  const lake = options.adminArchiveLake;
  if (!lake || !admin.directoryLakeCensus || !admin.openAdminArchive || !admin.pruneDirectoryLakeWindow) return 'not-verified';
  const tally: { verified: number; unverified: Partial<Record<AdminArchiveUnverified, number>> } = { verified: 0, unverified: {} };
  let total = 0;
  let refused: DirectoryLakePruneRefusal | null = null;
  let after = 0;
  for (let i = 0; i < pages; i++) {
    // The first page resumes where the last pass left off, so rows that never prove out are read once a
    // walk, not first on every pass.
    const page = await admin.directoryLakeCensus(actor, DIRECTORY_LAKE_ARCHIVED, before, after, limit, { whole: true, ...(i === 0 ? { resume: true } : {}) });
    if (page.verdict.refused !== null) {
      refused = page.verdict.refused;
      break;
    }
    if (page.rows.length === 0) break;
    out.archiveVerify = tally;
    const held = await lake([...new Set(page.rows.map((r) => r.rowKey))]);
    const v = await verifyAdminArchive(page.rows, held, (items) => admin.openAdminArchive!(actor, items));
    tally.verified += v.verified.length;
    for (const u of v.unverified) tally.unverified[u.reason] = (tally.unverified[u.reason] ?? 0) + 1;
    const ended = page.done || page.next === null;
    const r = await admin.pruneDirectoryLakeWindow(actor, DIRECTORY_LAKE_ARCHIVED, before, limit, { verified: v.verified, cursor: ended ? 0 : page.next! });
    total += r.pruned;
    if (r.refused !== null) {
      refused = r.refused;
      break;
    }
    if (ended) break;
    after = page.next!;
  }
  return total === 0 && refused !== null ? refused : total;
}
