import {
  LAKE_LITERAL,
  adminLogEntry,
  modelUsageEntry,
  opsFailureEntry,
  pageOf,
  sweepRunEntry,
  upstreamReferenceMarker,
  type AdminLogEntry,
  type ModelUsageEntry,
  type OpsFailureEntry,
  type Page,
  type PlatformActorId,
  type ScopeId,
  type SweepRunEntry,
  type TenantId,
  connectionId,
  connectionProvider,
  connectionStatus,
  instant,
  tenantId as tenantIdSchema,
  z,
} from '@substrat-run/contracts';
import {
  DIRECTORY_LAKE_DATASETS,
  DIRECTORY_LAKE_DATASET_NAMES,
  DIRECTORY_LAKE_ARCHIVED,
  DIRECTORY_LAKE_PROJECTED,
  DIRECTORY_LAKE_UNSHIPPED_TEXT,
  DIRECTORY_LAKE_WINDOW_DAYS,
  directoryLakeWindowStart,
  ulidFloor,
  type AuditLogFilter,
  type DirectoryLakeDataset,
  type DirectoryLakeWindows,
  type HostAdmin,
  type ModelUsageFilter,
  type OpsFailureFilter,
  type SweepRunFilter,
} from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { LakeQueryEngine } from './lake-gateway.js';

/**
 * K-70 (tenants × time data leaves the objects), step 2 part 2: history beyond the directory's
 * window, read from the lake's directory table (`kernel.directory`, fed by the directory outbox,
 * `packages/kernel/src/directory-lake.ts`).
 *
 * **The split.** A read is cut at the window's start (`directoryLakeWindowStart`, 35 days before now):
 * rows from then on come from the directory, as today, and rows before it from the lake. The two
 * halves are disjoint by the row's own time and merged by id, so one page may hold rows from both and
 * its cursor (the last row's id) continues across the seam.
 *
 * **The switch** (`DirectoryLakeReads`), off by default, because the prune is what makes the lake
 * the only copy and it is not on yet:
 * - `off`: the directory answers everything, exactly as before.
 * - `compare`: the directory still answers everything; the part before the window is also read
 *   from the lake and the two are compared, the difference logged. The verify phase.
 * - `on`: the part before the window comes from the lake. Turned on before the prune, then the
 *   prune; switched back off, the directory answers again for what it still holds.
 * `off`, `compare` or `on` alone speaks for every data set, so `on` alone is for a lake every one of
 * them has been backfilled into: a data set the lake does not hold reads there as an empty history,
 * and a sum over it as a low bill. Until then the switch names each data set with its mode
 * (`ops_failures:on,model_usage:compare`), and one it does not name is `off`.
 *
 * A data set whose lake row is a projection (the admin log, #3481) is read as `compare` under `on`:
 * its lake copy is not the whole row, so it never answers for the directory. Once the admin log is
 * windowed (`DirectoryHistoryDeps.windows` names it, which only an allowed prune does,
 * `prunableDirectoryDatasets`), the rows before its window are no longer in the directory, and `on`
 * reads them from the lake: each as its projection, the whole row being in the sealed archive.
 *
 * **Isolation**, as `lake-gateway.ts` holds it for events: no caller supplies SQL; every value is a
 * literal from `LAKE_LITERAL`'s alphabet or refused; the data set and, for a tenant's read, the
 * tenant are the first conjuncts; and every row the engine answers is checked against both, a
 * mismatch failing the whole read.
 *
 * **Versions.** The lake keeps every version of a row; a read keeps one per `row_key`, the latest
 * by `captured_at` then `seq` (a backfilled row has no `seq`). The admin log never updates a row,
 * so its versions are copies of one row, but the rule is the data set's, not the admin log's.
 *
 * **Which reads.** One seam (`readDirectoryHistory`), one spec per data set keyed by a ULID id:
 * - admin log: `GET /admin-log` and the tenant export (#3405);
 * - ops failures: `GET /ops-failures` (the console's failures view, the `reference` lookup, the
 *   CLI's `status`, the dashboard's failure groups);
 * - sweep runs: `GET /sweep-runs` (the console's Sweeps);
 * - model usage: `GET /model-usage` (the console's ledger); and, through `model-usage-history.ts`,
 *   the reads that need every line of a window: the summary, a team's month and the reconciliation.
 * Every other reader of these data sets asks for rows inside the window (a `since` of days, or the
 * newest few), which the directory keeps. The day-keyed rollups (request, cost and meter days) are read
 * across the window by `rollup-history.ts`, since a day of theirs may be read again and replaced whole.
 *
 * **Filters the envelope does not carry** (a vertical, a code, a unit) are judged on the stored row
 * after the query, so a read may scan several lake pages to fill one; past a bound the page is short
 * and its cursor continues the scan (`DirectoryHistoryPage.resume`).
 */
export type DirectoryLakeReads = 'off' | 'compare' | 'on';

/** The switch: one mode for every data set, or a mode per data set it names, the rest `off`. */
export type DirectoryLakeReadsSetting = DirectoryLakeReads | Readonly<Partial<Record<DirectoryLakeDataset, DirectoryLakeReads>>>;

/** How one data set's history is read under the switch. */
export const directoryLakeReadsFor = (setting: DirectoryLakeReadsSetting, dataset: DirectoryLakeDataset): DirectoryLakeReads =>
  typeof setting === 'string' ? setting : (setting[dataset] ?? 'off');

const isReads = (v: string | undefined): v is DirectoryLakeReads => v === 'off' || v === 'compare' || v === 'on';

/** The switch as the environment spells it. A value, a data set or a mode this code does not know is refused. */
export function parseDirectoryLakeReads(value: string | undefined): DirectoryLakeReadsSetting {
  const v = (value ?? '').trim();
  if (v === '') return 'off';
  if (isReads(v)) return v;
  const named: Partial<Record<DirectoryLakeDataset, DirectoryLakeReads>> = {};
  for (const item of v.split(',')) {
    const [name, mode, ...more] = item.trim().split(':');
    const dataset = DIRECTORY_LAKE_DATASET_NAMES.find((d) => d === name);
    if (!dataset || !isReads(mode) || more.length > 0 || named[dataset] !== undefined) {
      throw new Error(`directory lake reads: expected off, compare or on, or a list of <data set>:<mode> naming each once, got ${v}`);
    }
    named[dataset] = mode;
  }
  return named;
}

/** The lake's directory table — `LAKES.directory` in `scripts/lake-provision.mjs`. */
const DIRECTORY_LAKE_TABLE = 'kernel.directory';

const COLUMNS = ['seq', 'dataset', 'row_key', 'tenant_id', 'scope_id', 'at', 'kind', 'actor', 'captured_at', 'row'] as const;

/** The filters a directory lake read may carry; each maps to one envelope column. */
export interface DirectoryLakeFilter {
  tenantId?: string;
  scopeId?: string;
  actor?: string;
  /** One value, or any of several (`kind IN (…)`). */
  kind?: string | readonly string[];
  /** Inclusive lower and exclusive upper bound on the row's own time (ISO 8601). */
  since?: string;
  until?: string;
  /** Keyset on `row_key`, exclusive, in the read's order. */
  cursor?: string;
  order: 'asc' | 'desc';
  limit: number;
}

/**
 * A row key as a SQL string literal, or null when the lake's alphabet does not hold it. A key of one
 * column is its value. A key of several is a JSON array of text parts as `json_array` writes it, and
 * is asked for only when it is exactly that: the number of parts the data set's key has, each empty
 * (a rollup's "no scope", "no object") or inside the alphabet, and nothing else in the text. What is
 * added to the checked parts is then `[`, `]`, `"` and `,` alone, none of which can end the literal.
 */
export function lakeKeyLiteral(rowKey: string, columns: number): string | null {
  if (columns === 1) return LAKE_LITERAL.test(rowKey) ? `'${rowKey}'` : null;
  let parts: unknown;
  try {
    parts = JSON.parse(rowKey);
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || parts.length !== columns) return null;
  if (!parts.every((p) => typeof p === 'string' && (p === '' || LAKE_LITERAL.test(p)))) return null;
  return JSON.stringify(parts) === rowKey ? `'${rowKey}'` : null;
}

function literal(value: string): string {
  if (!LAKE_LITERAL.test(value)) throw new Error('directory lake: refusing a literal outside the lake alphabet');
  return `'${value}'`;
}

/** One page of one data set's rows as SQL. One row over the limit, so duplicates cannot end a walk early. */
export function compileDirectoryLakeQuery(dataset: DirectoryLakeDataset, filter: DirectoryLakeFilter): string {
  if (!Number.isInteger(filter.limit) || filter.limit < 1) throw new Error('directory lake: limit must be a positive integer');
  const where = [`dataset = ${literal(dataset)}`];
  if (filter.tenantId !== undefined) where.push(`tenant_id = ${literal(filter.tenantId)}`);
  if (filter.scopeId !== undefined) where.push(`scope_id = ${literal(filter.scopeId)}`);
  if (filter.actor !== undefined) where.push(`actor = ${literal(filter.actor)}`);
  if (filter.kind !== undefined) {
    const kinds = typeof filter.kind === 'string' ? [filter.kind] : [...filter.kind];
    if (kinds.length === 0) throw new Error('directory lake: an empty kind list matches nothing; ask for no filter instead');
    where.push(kinds.length === 1 ? `kind = ${literal(kinds[0]!)}` : `kind IN (${kinds.map(literal).join(', ')})`);
  }
  if (filter.since !== undefined) where.push(`at >= ${literal(filter.since)}`);
  if (filter.until !== undefined) where.push(`at < ${literal(filter.until)}`);
  if (filter.cursor !== undefined) {
    const after = lakeKeyLiteral(filter.cursor, DIRECTORY_LAKE_DATASETS[dataset].key.length);
    if (after === null) throw new Error('directory lake: refusing a cursor outside the lake alphabet');
    where.push(`row_key ${filter.order === 'desc' ? '<' : '>'} ${after}`);
  }
  const order = filter.order === 'desc' ? 'DESC' : 'ASC';
  // Twice the page, so a key's other versions (a retried batch, a backfill beside a capture) cannot
  // shorten a page that has more rows behind it.
  return (
    `SELECT ${COLUMNS.join(', ')} FROM ${DIRECTORY_LAKE_TABLE} WHERE ${where.join(' AND ')} ` +
    `ORDER BY row_key ${order} LIMIT ${filter.limit * 2 + 1}`
  );
}

/** A row the engine handed back outside the data set or tenant asked about. */
export class DirectoryLakeMismatchError extends Error {
  constructor(what: string) {
    super(`directory lake: the query engine returned a row outside ${what}; the read is refused whole`);
    this.name = 'DirectoryLakeMismatchError';
  }
}

/** One lake row, reduced to what a reader needs: its key, its capture time, and the source row as stored. */
export interface DirectoryLakeRecord {
  rowKey: string;
  /** When the directory queued this version of the row, and its place in that queue. */
  capturedMs: number;
  seq: number;
  row: Record<string, unknown>;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Number(v) : -1);
const capturedMs = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : Number.NaN);

/**
 * One page of a data set's rows from the lake, one per key (its latest version), in the read's
 * order, at most `limit`. Answers whether the lake held more past the page.
 */
export async function queryDirectoryLake(
  engine: LakeQueryEngine,
  dataset: DirectoryLakeDataset,
  filter: DirectoryLakeFilter,
): Promise<{ records: DirectoryLakeRecord[]; more: boolean }> {
  const answered = await engine.query(compileDirectoryLakeQuery(dataset, filter));
  for (const raw of answered) {
    if (raw['dataset'] !== dataset) throw new DirectoryLakeMismatchError(`data set ${dataset}`);
    if (filter.tenantId !== undefined && raw['tenant_id'] !== filter.tenantId) throw new DirectoryLakeMismatchError(`tenant ${filter.tenantId}`);
  }
  return latestVersions(answered, filter.limit);
}

/**
 * One version per key of a page the engine answered (asked for twice the page and one more): the latest
 * by `captured_at` then `seq`, in the engine's order, at most `limit`.
 */
function latestVersions(answered: readonly Record<string, unknown>[], limit: number): { records: DirectoryLakeRecord[]; more: boolean } {
  const latest = new Map<string, { at: number; seq: number; raw: Record<string, unknown> }>();
  const keys: string[] = [];
  for (const raw of answered) {
    const key = String(raw['row_key']);
    const at = capturedMs(raw['captured_at']);
    const seq = num(raw['seq']);
    const held = latest.get(key);
    if (!held) keys.push(key);
    if (!held || at > held.at || (at === held.at && seq > held.seq)) latest.set(key, { at, seq, raw });
  }
  // The engine's order is kept; the last key may have versions past the page, so it is dropped
  // when the answer was full, and the page ends before it.
  const full = answered.length > limit * 2;
  const usable = full ? keys.slice(0, -1) : keys;
  const records = usable.slice(0, limit).map((key) => {
    const { raw, at: capturedMs, seq } = latest.get(key)!;
    const row = typeof raw['row'] === 'string' ? (JSON.parse(raw['row']) as Record<string, unknown>) : (raw['row'] as Record<string, unknown>);
    return { rowKey: key, capturedMs, seq, row };
  });
  return { records, more: full || usable.length > limit };
}

// ── the fleet's connections (K-68 step 3f, part B3) ──────────────────────────────────────────────

/**
 * The data set the tenant objects send their connections as (`directory-connections-lake.ts` in the
 * Cloudflare adapter): not one the directory's outbox captures, so not a `DirectoryLakeDataset`. Each
 * version is a connection's allow-listed columns, or a tombstone (`deleted: true`) once its row is gone.
 */
export const CONNECTIONS_LAKE_DATASET = 'connections';

/**
 * One page of every tenant's connections as SQL, the latest version of each. Unlike `compileDirectoryLakeQuery` it names no
 * tenant: the fleet's list is the one read that spans them, so it is compiled for this data set only.
 * Every value is a literal from the lake's alphabet, and the data set is the first conjunct.
 */
export function compileFleetConnectionsLakeQuery(filter: { cursor?: string; limit: number }): string {
  if (!Number.isInteger(filter.limit) || filter.limit < 1) throw new Error('directory lake: limit must be a positive integer');
  const where = [`dataset = ${literal(CONNECTIONS_LAKE_DATASET)}`];
  if (filter.cursor !== undefined) where.push(`row_key > ${literal(filter.cursor)}`);
  // Only each connection's latest version is answered: a busy one sends a version every interval, so a
  // walk over versions would grow with time rather than with connections. The engine ranks them.
  const latest = `SELECT ${COLUMNS.join(', ')}, ROW_NUMBER() OVER (PARTITION BY row_key ORDER BY captured_at DESC, seq DESC) AS version_rank ` +
    `FROM ${DIRECTORY_LAKE_TABLE} WHERE ${where.join(' AND ')}`;
  return `SELECT ${COLUMNS.join(', ')} FROM (${latest}) AS latest WHERE version_rank = 1 ORDER BY row_key ASC LIMIT ${filter.limit * 2 + 1}`;
}

/** A connection as the lake holds it: the columns its tenant object sends, no more. */
const connectionLakeRow = z.object({
  id: connectionId,
  tenant_id: tenantIdSchema,
  vertical: z.string().min(1),
  provider: connectionProvider,
  status: connectionStatus,
  last_ok_at: instant.nullable(),
  last_error_at: instant.nullable(),
  expires_at: instant.nullable(),
  created_at: instant,
  revoked_at: instant.nullable(),
  owner_scope_id: z.string().nullable(),
});
export type ConnectionLakeRow = z.infer<typeof connectionLakeRow>;

/** How many keys one step of the fleet walk asks for, and how many steps it may take before it refuses. */
export const FLEET_CONNECTIONS_LAKE_PAGE = 500;
export const FLEET_CONNECTIONS_LAKE_PAGES = 40;

/** What the fleet's connections read from the lake answers. */
export interface FleetConnectionsLakeRead {
  /** The latest version of each connection that is neither removed nor revoked, by id. */
  connections: ConnectionLakeRow[];
  /**
   * The newest `captured_at` among the versions read (removed and revoked ones too), or null when the
   * lake held none. Each row is its tenant object's as of its own capture, and an object sends a change
   * within an interval (four minutes) of it, so this says how far the feed has reached, not that every
   * row was true then.
   */
  asOf: string | null;
}

/**
 * Every tenant's connections from the lake, walked by connection id to the end. Refused whole when the
 * engine answers a row of another data set, or a row naming another key or tenant than its envelope;
 * and past `pages` steps, rather than answering part of the fleet as all of it.
 */
export async function readFleetConnectionsLake(
  engine: LakeQueryEngine,
  scan: { page: number; pages: number } = { page: FLEET_CONNECTIONS_LAKE_PAGE, pages: FLEET_CONNECTIONS_LAKE_PAGES },
): Promise<FleetConnectionsLakeRead> {
  const connections: ConnectionLakeRow[] = [];
  let newest = -1;
  let cursor: string | undefined;
  for (let i = 0; i < scan.pages; i++) {
    const answered = await engine.query(compileFleetConnectionsLakeQuery({ limit: scan.page, ...(cursor !== undefined ? { cursor } : {}) }));
    for (const raw of answered) {
      if (raw['dataset'] !== CONNECTIONS_LAKE_DATASET) throw new DirectoryLakeMismatchError(`data set ${CONNECTIONS_LAKE_DATASET}`);
      const row = (typeof raw['row'] === 'string' ? JSON.parse(raw['row']) : raw['row']) as Record<string, unknown> | null;
      if (row?.['id'] !== raw['row_key'] || row?.['tenant_id'] !== raw['tenant_id']) throw new DirectoryLakeMismatchError(`connection ${String(raw['row_key'])}`);
    }
    const { records, more } = latestVersions(answered, scan.page);
    for (const r of records) {
      newest = Math.max(newest, r.capturedMs);
      if (r.row['deleted'] === true) continue;
      const row = connectionLakeRow.parse(r.row);
      if (row.revoked_at === null) connections.push(row);
    }
    // A full answer of one key's versions alone leaves nothing usable: the walk cannot pass that key, so it
    // is refused (the route then reads the copy) rather than ended there with the rest of the fleet missing.
    if (more && records.length === 0) {
      throw new Error(`directory lake: connection ${String(answered[0]?.['row_key'])} has more versions than one step reads (${scan.page * 2 + 1}); the read is refused rather than cut`);
    }
    if (!more) return { connections, asOf: newest < 0 ? null : new Date(newest).toISOString() };
    cursor = records[records.length - 1]!.rowKey;
  }
  throw new Error(`directory lake: the fleet's connections run past ${scan.pages * scan.page} keys; the read is refused rather than cut`);
}

/** An admin-log row as the directory stores it (snake_case, JSON columns as text), as an entry. */
export function adminLogEntryOfLakeRow(row: Record<string, unknown>): AdminLogEntry {
  const json = (v: unknown) => (v === null || v === undefined ? null : typeof v === 'string' ? JSON.parse(v) : v);
  return adminLogEntry.parse({
    id: row['id'],
    actor: row['actor'],
    action: row['action'],
    tenantId: row['tenant_id'] ?? null,
    scopeId: row['scope_id'] ?? null,
    vertical: row['vertical'] ?? null,
    before: json(row['before']),
    after: json(row['after']),
    causedBy: row['caused_by'] ?? null,
    onBehalfOf: json(row['on_behalf_of']),
    at: row['at'],
  });
}

/** What a history read needs, per request. */
export interface DirectoryHistoryDeps {
  admin: HostAdmin;
  actor: PlatformActorId;
  lake: LakeQueryEngine | undefined;
  mode: DirectoryLakeReadsSetting;
  nowMs: number;
  /** Where a compare's difference is reported. `console.warn` in the worker. */
  report?: (line: Record<string, unknown>) => void;
  /** The lake scan's bound; `DIRECTORY_LAKE_SCAN_PAGE` rows a step, `DIRECTORY_LAKE_SCAN_PAGES` steps. */
  scan?: { page: number; pages: number };
  /**
   * The data sets pruned to a window of their own (the admin log's, K-70), in days: the read splits
   * there, as the prune does. A projected data set named here is read `on` under `on`, since the
   * directory no longer holds its rows before the window.
   */
  windows?: DirectoryLakeWindows;
}

/** The name #3405 shipped, kept for its callers. */
export type AdminLogHistoryDeps = DirectoryHistoryDeps;

/** The page fields every history read carries. `limit` is required: a history read is a page. */
export interface DirectoryHistoryFilter {
  since?: string;
  until?: string;
  cursor?: string;
  order?: 'asc' | 'desc';
  limit: number;
}

/**
 * One data set's history read: how a filter maps onto the lake's envelope columns, which rows
 * pass the filters the envelope does not carry, and how a stored row becomes the entry the
 * directory read returns. Only data sets keyed by a ULID `id` fit, because the cursor is the
 * entry's id on both sides of the seam and `row_key` is that id in the lake.
 */
export interface DirectoryHistorySpec<E, F extends DirectoryHistoryFilter> {
  dataset: DirectoryLakeDataset;
  /** The order the directory read uses when the filter names none. */
  defaultOrder: 'asc' | 'desc';
  /** The filters the envelope columns carry, compiled into the lake query. */
  envelope(filter: F): Pick<DirectoryLakeFilter, 'tenantId' | 'scopeId' | 'actor' | 'kind'>;
  /**
   * The rows of one scanned lake page that pass the filters the envelope cannot carry, judged on
   * the stored row (its columns as the directory holds them). Given the page, not one row, because
   * a filter may relate rows to each other (`referenceInText` finds a pair). None: every row passes.
   */
  select?(filter: F, rows: readonly Record<string, unknown>[]): readonly Record<string, unknown>[];
  /**
   * Whether the filter reads a column the lake row does not hold (`DIRECTORY_LAKE_UNSHIPPED_TEXT`), so
   * the lake cannot be asked for it and the directory answers alone, without a `compare`. None: never.
   */
  lakeCannot?(filter: F): boolean;
  entryOf(row: Record<string, unknown>): E;
  idOf(entry: E): string;
  atOf(entry: E): string;
}

/**
 * One page of a history read. `resume` is set when the lake was scanned as far as one read may go
 * (`DIRECTORY_LAKE_SCAN_PAGES`) without filling the page or reaching the end: the page is short,
 * and the walk continues after `resume`, which is then the page's cursor.
 */
export interface DirectoryHistoryPage<E> {
  entries: E[];
  resume: string | null;
  /**
   * Set when the read reached before the window, the directory no longer holds those rows, and the lake was not
   * read for them: the page answers only rows from `before` on. Absent: no half the answer needed was left out.
   */
  notRead?: DirectoryHistoryNotRead;
}

/**
 * K-68, K-70: the half of a history read that was not read, and why. Only the lake half can be: the directory half
 * fails the whole read when it fails. `switch`: the reads switch does not read the lake for this data set (`off`, or
 * `compare` on a data set pruned to its own window); `unbound`: this control plane has no lake to ask; `cannot`: the
 * filter reads a column the lake row does not hold; `failed`: the lake was asked and did not answer, which a read
 * reports only where its caller asked for the window alone (`DirectoryHistoryOptions.windowOnLakeFailure`).
 *
 * It covers a window the read is TOLD of (`windows`, from the prune settings), and nothing more. The worker hands the
 * admin log's window over only while its prune is allowed (its reads `on`, the archive on, the window and
 * `DIRECTORY_LAKE_PRUNE` set), so after a prune any change that ends it leaves the read with no window: it believes
 * the directory holds every row and answers short without saying so. Closing that makes the window a fact of the
 * build with the cut stored in the directory, which is not built; until then the window's settings are never unset
 * once the admin log has been pruned (`docs/architecture/directory-lake-archive.md`, the window's runbook).
 */
export interface DirectoryHistoryNotRead {
  half: 'lake';
  why: 'switch' | 'unbound' | 'cannot' | 'failed';
  /** The window's start: the page holds no row from before it. */
  before: string;
}

/** How one history read answers when its lake half fails. */
export interface DirectoryHistoryOptions {
  /**
   * A lake that fails answers the window's rows with `notRead`, instead of failing the read. Only for a page a
   * person reads: a sum or a whole walk must fail rather than count a part (`model-usage-history.ts`, the export).
   */
  windowOnLakeFailure?: boolean;
}

/**
 * How many lake rows one scan step asks for when rows are judged after the query (a `select`), and
 * how many steps one read may take. A filter the envelope does not carry may match few rows, so the
 * read scans; bounded, because each step is an R2 SQL query. Past the bound the page is short and
 * carries `resume`, never silently cut.
 */
export const DIRECTORY_LAKE_SCAN_PAGE = 200;
export const DIRECTORY_LAKE_SCAN_PAGES = 4;

/**
 * How long after it happened a row may be recorded and still be found by a page of rows inside the window:
 * a page whose ids are all this much newer than the window's start asks the directory alone, so a list of
 * the newest rows costs no lake query. A sum does not rest on this (`model-usage-history.ts`).
 */
export const DIRECTORY_LAKE_LATE_MS = 7 * 86_400_000;

const later = (a: string | undefined, b: string): string => (a !== undefined && a > b ? a : b);
const earlier = (a: string | undefined, b: string): string => (a !== undefined && a < b ? a : b);

/**
 * The rows before the window, from the lake, in the read's order, starting after `cursor`: up to
 * `need` entries, or fewer with `resume` when the scan reached its bound first. The read is
 * recorded once (K-70: a staff read of the lake is a `HostAdmin` read under K-24), after the
 * engine answered, also when a later step throws.
 */
async function lakeSegment<E, F extends DirectoryHistoryFilter>(
  deps: DirectoryHistoryDeps,
  lake: LakeQueryEngine,
  spec: DirectoryHistorySpec<E, F>,
  filter: F,
  windowStart: string,
  need: number,
  cursor: string | undefined,
  compare: boolean,
): Promise<DirectoryHistoryPage<E>> {
  const order = filter.order ?? spec.defaultOrder;
  const envelope = spec.envelope(filter);
  const { page, pages } = deps.scan ?? { page: DIRECTORY_LAKE_SCAN_PAGE, pages: DIRECTORY_LAKE_SCAN_PAGES };
  const step = spec.select ? Math.max(need, page) : need;
  const entries: E[] = [];
  let queries = 0;
  try {
    for (let i = 0; i < pages; i++) {
      const { records, more } = await queryDirectoryLake(lake, spec.dataset, {
        ...envelope,
        ...(filter.since !== undefined ? { since: filter.since } : {}),
        until: earlier(filter.until, windowStart),
        ...(cursor !== undefined ? { cursor } : {}),
        order,
        limit: step,
      });
      queries += 1;
      const kept = new Set(spec.select ? spec.select(filter, records.map((r) => r.row)) : records.map((r) => r.row));
      for (const r of records) {
        if (!kept.has(r.row)) continue;
        entries.push(spec.entryOf(r.row));
        if (entries.length >= need) return { entries, resume: null };
      }
      if (!more || records.length === 0) return { entries, resume: null };
      cursor = records[records.length - 1]!.rowKey;
    }
    return { entries, resume: cursor ?? null };
  } finally {
    if (queries > 0) {
      const { cursor: _c, limit: _l, ...params } = filter;
      await deps.admin.recordDelegatedRead(deps.actor, {
        method: 'lakeDirectory',
        tenantId: (envelope.tenantId ?? null) as TenantId | null,
        scopeId: (envelope.scopeId ?? null) as ScopeId | null,
        params: { dataset: spec.dataset, ...(compare ? { compare: true } : {}), ...params },
        resultCount: entries.length,
      });
    }
  }
}

/**
 * A data set's history, read across the directory's window and the lake behind it (the split and
 * the switch are described at the top of this file). `read` is the directory's own list read,
 * which answers everything while the switch is `off`, everything in `compare`, and the window in `on`.
 */
export async function readDirectoryHistory<E, F extends DirectoryHistoryFilter>(
  deps: DirectoryHistoryDeps,
  spec: DirectoryHistorySpec<E, F>,
  filter: F,
  read: (filter: F) => Promise<E[]>,
  options: DirectoryHistoryOptions = {},
): Promise<DirectoryHistoryPage<E>> {
  const { lake } = deps;
  // #3481: a projected data set's lake row is not the whole row (`DIRECTORY_LAKE_PROJECTED`), so the
  // lake never answers for it. `on` reads it as `compare`: the directory answers, and the lake is
  // still checked for holding every row.
  const own = deps.windows?.[spec.dataset];
  const projected = (DIRECTORY_LAKE_PROJECTED as readonly string[]).includes(spec.dataset) && own === undefined;
  const wanted = directoryLakeReadsFor(deps.mode, spec.dataset);
  const mode = wanted === 'on' && projected ? 'compare' : wanted;
  const ws = directoryLakeWindowStart(spec.dataset, deps.nowMs, own);
  // K-68, K-70: whether the directory still holds the rows before the window. It does not once the data set is pruned
  // to a window of its own (`windows`, the admin log's), nor where `on` reads a data set that is not projected, which
  // the prune may have cut. Where it does not and the read reaches before the window, a lake not read is said.
  const directoryHolds = own === undefined && (wanted !== 'on' || projected);
  const notRead = (why: DirectoryHistoryNotRead['why']): { notRead?: DirectoryHistoryNotRead } =>
    directoryHolds || (filter.since !== undefined && filter.since >= ws) ? {} : { notRead: { half: 'lake', why, before: ws } };
  const whole = async (why?: DirectoryHistoryNotRead['why']): Promise<DirectoryHistoryPage<E>> => ({
    entries: await read(filter),
    resume: null,
    ...(why ? notRead(why) : {}),
  });
  if (mode === 'off') return whole('switch');
  if (!lake) return whole('unbound');
  if (spec.lakeCannot?.(filter)) return whole('cannot');
  if (filter.since !== undefined && filter.since >= ws) return whole();
  const order = filter.order ?? spec.defaultOrder;
  // The lake half, or with `windowOnLakeFailure` nothing where it fails, which the page then says.
  const lakeHalf = async (need: number): Promise<DirectoryHistoryPage<E> | null> => {
    try {
      return await lakeSegment(deps, lake, spec, filter, ws, need, filter.cursor, false);
    } catch (err) {
      if (!options.windowOnLakeFailure) throw err;
      deps.report?.({ lakeFailed: spec.dataset, error: (err as Error).message });
      return null;
    }
  };

  if (mode === 'compare') {
    const answer = await read(filter);
    // The directory's rows before the window, against the lake's for the same filter from the same
    // cursor: the same set, whichever end of the page they sit at.
    const old = answer.filter((e) => spec.atOf(e) < ws);
    if (old.length > 0) {
      const first = spec.idOf(old[0]!);
      try {
        const got = await lakeSegment(deps, lake, spec, filter, ws, old.length, filter.cursor, true);
        const inLake = new Set(got.entries.map(spec.idOf));
        const missing = old.filter((e) => !inLake.has(spec.idOf(e))).map(spec.idOf);
        if (missing.length > 0 || got.entries.length !== old.length) {
          deps.report?.({
            compare: spec.dataset, directory: old.length, lake: got.entries.length, missing: missing.slice(0, 10), first,
            ...(got.resume !== null ? { scanBound: true } : {}),
          });
        }
      } catch (err) {
        deps.report?.({ compare: spec.dataset, error: (err as Error).message, first });
      }
    }
    // `compare` on a data set pruned to its own window: the directory no longer holds what the lake would answer.
    return { entries: answer, resume: null, ...notRead('switch') };
  }

  // `on`: the window from the directory, the rest from the lake. The two are split by a row's own time and
  // paged by its id, and the two orders differ: a row recorded late has a newer id than rows that happened
  // after it. So both are read from the page's own cursor and merged by id, never one after the other.
  if (filter.until !== undefined && filter.until <= ws) return (await lakeHalf(filter.limit)) ?? { entries: [], resume: null, ...notRead('failed') };
  const inWindow = await read({ ...filter, since: later(filter.since, ws) });
  const last = inWindow.at(-1);
  const lowest = order === 'asc' ? filter.cursor : inWindow.length >= filter.limit && last ? spec.idOf(last) : undefined;
  if (lowest !== undefined && lowest >= ulidFloor(Date.parse(ws) + DIRECTORY_LAKE_LATE_MS)) return { entries: inWindow, resume: null };
  const held = await lakeHalf(filter.limit);
  if (held === null) return { entries: inWindow.slice(0, filter.limit), resume: null, ...notRead('failed') };
  const { resume } = held;
  const follows = (a: string, b: string): boolean => (order === 'asc' ? a > b : a < b);
  // Past where a bounded scan stopped, the lake may hold rows this page has not seen: the next page reads on.
  const entries = [...inWindow, ...held.entries]
    .filter((e) => resume === null || !follows(spec.idOf(e), resume))
    .sort((a, b) => (follows(spec.idOf(a), spec.idOf(b)) ? 1 : -1))
    .slice(0, filter.limit);
  return { entries, resume: entries.length >= filter.limit ? null : resume };
}

/** A history page as the list routes answer it: `pageOf`'s cursor, or `resume` on a short page. */
export function historyPageOf<E>(page: DirectoryHistoryPage<E>, limit: number, idOf: (e: E) => string): Page<E> & { notRead?: DirectoryHistoryNotRead } {
  const out = pageOf(page.entries, limit, idOf);
  const paged = out.nextCursor === null && page.resume !== null ? { ...out, nextCursor: page.resume } : out;
  return page.notRead ? { ...paged, notRead: page.notRead } : paged;
}

// -- the data sets read this way ----------------------------------------------------------------

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const json = (v: unknown): unknown => (v === null || v === undefined ? null : typeof v === 'string' ? JSON.parse(v) : v);
/** A filter the directory applies only when it is non-empty (`if (filter?.x)` in both adapters). */
const given = (v: string | undefined): v is string => v !== undefined && v !== '';

export const ADMIN_LOG_HISTORY: DirectoryHistorySpec<AdminLogEntry, AuditLogFilter & DirectoryHistoryFilter> = {
  dataset: 'admin_log',
  defaultOrder: 'asc',
  envelope: (f) => ({
    ...(f.tenantId !== undefined ? { tenantId: f.tenantId } : {}),
    ...(f.scopeId !== undefined ? { scopeId: f.scopeId } : {}),
    ...(f.actor !== undefined ? { actor: f.actor } : {}),
    ...(f.action !== undefined ? { kind: f.action } : {}),
  }),
  // K-68 3f: the envelope has no app, so one app's rows are the stored row's own `vertical`, judged after
  // the query, as the directory's filter judges it (`if (filter.vertical)` in both adapters).
  select: (f, rows) => (given(f.vertical) ? rows.filter((r) => r['vertical'] === f.vertical) : [...rows]),
  entryOf: adminLogEntryOfLakeRow,
  idOf: (e) => e.id,
  atOf: (e) => e.at,
};

/** An ops-failure row as the directory stores it, as an entry (adapter-sqlite's `listOpsFailures`). */
export function opsFailureEntryOfLakeRow(row: Record<string, unknown>): OpsFailureEntry {
  return opsFailureEntry.parse({
    id: row['id'], actor: row['actor'], operation: row['operation'], stage: row['stage'] ?? null,
    tenantId: row['tenant_id'] ?? null, scopeId: row['scope_id'] ?? null, vertical: row['vertical'] ?? null,
    // The lake never gets the text (`DIRECTORY_LAKE_UNSHIPPED_TEXT`), so a lake row reads as having none. The lake
    // answers no page of this data set (`DIRECTORY_LAKE_PROJECTED`): a `compare` read only checks its ids.
    version: row['version'] ?? null, status: row['status'] ?? null, message: row['message'] ?? '',
    reference: row['reference'] ?? null, origin: row['origin'] ?? null, code: row['code'] ?? null,
    fingerprint: row['fingerprint'] ?? null, at: row['at'],
  });
}

export const OPS_FAILURE_HISTORY: DirectoryHistorySpec<OpsFailureEntry, OpsFailureFilter & DirectoryHistoryFilter> = {
  dataset: 'ops_failures',
  defaultOrder: 'desc',
  envelope: (f) => ({
    ...(given(f.tenantId) ? { tenantId: f.tenantId } : {}),
    ...(given(f.scopeId) ? { scopeId: f.scopeId } : {}),
    ...(given(f.operation) ? { kind: f.operation } : {}),
  }),
  select: (f, rows) => {
    // `reference`, as `opsFailureReferenceWhere` reads it: exact, or with `referenceInText` also both
    // rows of a pair whose row with no tenant begins with the handle. Judged within the scanned page:
    // a pair is written in one transaction, so its two ids are adjacent, and only a pair split by a
    // page boundary shows one row.
    let references: Set<unknown> | null = null;
    if (given(f.reference)) {
      references = new Set([f.reference]);
      if (f.referenceInText) {
        const marker = upstreamReferenceMarker(f.reference);
        for (const r of rows) {
          if (r['tenant_id'] == null && str(r['reference']) !== null && str(r['message'])?.startsWith(marker)) references.add(r['reference']);
        }
      }
    }
    const eq = (column: string, value: string | undefined) => (r: Record<string, unknown>) => !given(value) || r[column] === value;
    const tests = [eq('vertical', f.vertical), eq('version', f.version), eq('code', f.code), eq('fingerprint', f.fingerprint)];
    return rows.filter((r) => tests.every((t) => t(r)) && (references === null || references.has(r['reference'])));
  },
  // The reference and the message it is matched in never reach the lake (#3481 step 5).
  lakeCannot: (f) => given(f.reference),
  entryOf: opsFailureEntryOfLakeRow,
  idOf: (e) => e.id,
  atOf: (e) => e.at,
};

/** A sweep-run row as the directory stores it, as an entry (adapter-sqlite's `listSweepRuns`). */
export function sweepRunEntryOfLakeRow(row: Record<string, unknown>): SweepRunEntry {
  return sweepRunEntry.parse({
    id: row['id'], kind: row['kind'], unit: row['unit'], outcome: row['outcome'],
    tenantId: row['tenant_id'] ?? null, scopeId: row['scope_id'] ?? null, vertical: row['vertical'] ?? null,
    version: row['version'] ?? null, operation: row['operation'] ?? null, connectionId: row['connection_id'] ?? null,
    error: row['error'] ?? null, elapsedMs: row['elapsed_ms'] ?? null, eventType: row['event_type'] ?? null,
    observedAt: row['observed_at'] ?? null, platformRequests: json(row['platform_requests']), at: row['at'],
  });
}

export const SWEEP_RUN_HISTORY: DirectoryHistorySpec<SweepRunEntry, SweepRunFilter & DirectoryHistoryFilter> = {
  dataset: 'sweep_runs',
  defaultOrder: 'desc',
  // The directory narrows these whenever they are given, empty or not (`eq` in both adapters).
  envelope: (f) => ({
    ...(f.tenantId !== undefined ? { tenantId: f.tenantId } : {}),
    ...(f.scopeId !== undefined ? { scopeId: f.scopeId } : {}),
    ...(f.kind !== undefined ? { kind: f.kind } : {}),
  }),
  select: (f, rows) => {
    const tests = (
      [['unit', f.unit], ['outcome', f.outcome], ['vertical', f.vertical], ['connection_id', f.connectionId]] as const
    ).filter(([, v]) => v !== undefined);
    return rows.filter((r) => tests.every(([c, v]) => r[c] === v));
  },
  entryOf: sweepRunEntryOfLakeRow,
  idOf: (e) => e.id,
  atOf: (e) => e.at,
};

/** A model-usage row as the directory stores it, as an entry (`modelUsageEntryOf` in both adapters). */
export function modelUsageEntryOfLakeRow(row: Record<string, unknown>): ModelUsageEntry {
  return modelUsageEntry.parse({
    id: row['id'],
    requestId: row['request_id'],
    attribution: {
      tenant: row['tenant_id'], scope: row['scope_id'], vertical: row['vertical'], version: row['version'], operation: row['operation'],
    },
    model: row['model'], provider: row['provider'], modelId: row['model_id'], reported: row['reported'] === 1 || row['reported'] === true,
    inputTokens: row['input_tokens'], outputTokens: row['output_tokens'], cachedInputTokens: row['cached_input_tokens'],
    cacheWriteTokens: row['cache_write_tokens'], listUsd: row['list_usd'] ?? null, at: row['at'], elapsedMs: row['elapsed_ms'],
    unit: row['unit'] ?? null, quantity: row['quantity'] ?? null, listUsdPer1TUnits: row['list_usd_per_1t_units'] ?? null,
  });
}

export const MODEL_USAGE_HISTORY: DirectoryHistorySpec<ModelUsageEntry, ModelUsageFilter & DirectoryHistoryFilter> = {
  dataset: 'model_usage',
  defaultOrder: 'desc',
  envelope: (f) => ({
    ...(given(f.tenantId) ? { tenantId: f.tenantId } : {}),
    ...(given(f.scopeId) ? { scopeId: f.scopeId } : {}),
    ...(given(f.model) ? { kind: f.model } : {}),
  }),
  select: (f, rows) => (given(f.vertical) ? rows.filter((r) => r['vertical'] === f.vertical) : [...rows]),
  entryOf: modelUsageEntryOfLakeRow,
  idOf: (e) => e.id,
  atOf: (e) => e.at,
};

/**
 * The admin log, read across the directory's window and the lake behind it. `filter.limit` is
 * required here: a history read is a page, never the whole log.
 */
export async function readAdminLogHistoryPage(
  deps: DirectoryHistoryDeps,
  filter: AuditLogFilter & { limit: number },
  options?: DirectoryHistoryOptions,
): Promise<DirectoryHistoryPage<AdminLogEntry>> {
  return readDirectoryHistory(deps, ADMIN_LOG_HISTORY, filter, (f) => deps.admin.auditLog(deps.actor, f), options);
}

/** What has to change before the admin log's rows from before the window can be read again. */
const NOT_READ_UNTIL: Record<DirectoryHistoryNotRead['why'], string> = {
  switch: 'until DIRECTORY_LAKE_READS reads the admin log as on',
  unbound: 'until a lake is bound to this control plane',
  cannot: 'for a filter the lake row cannot answer',
  failed: 'until the lake answers; try again',
};

/** The refusal of a read that must be whole and was handed a page with a half left out. */
function adminLogNotReadRefusal(notRead: DirectoryHistoryNotRead, what: string): ControlPlaneError {
  return new ControlPlaneError(
    503,
    `the admin log before ${notRead.before} is kept in the lake, which was not read (${notRead.why}): ${what} is not given ${NOT_READ_UNTIL[notRead.why]}`,
  );
}

/**
 * `readAdminLogHistoryPage`'s entries alone, the shape #3405 shipped. A bare list cannot say a half was left out, so a
 * page that left one out (`notRead`) is refused instead of handed on short.
 */
export async function readAdminLogHistory(deps: DirectoryHistoryDeps, filter: AuditLogFilter & { limit: number }): Promise<AdminLogEntry[]> {
  const page = await readAdminLogHistoryPage(deps, filter);
  if (page.notRead) throw adminLogNotReadRefusal(page.notRead, 'the list');
  return page.entries;
}

/** How many rows one page of a whole-history walk asks for. */
const HISTORY_WALK_PAGE = 1_000;

/**
 * A tenant's whole admin log (the export), across the window and the lake. Off, or with no lake, while the
 * directory still holds every row, it is the one directory read it always was; otherwise it pages the history
 * read to its end. A page that left out the rows before the window (`notRead`) refuses the export, retryable:
 * an export is whole or it is not given.
 */
export async function readWholeAdminLog(deps: DirectoryHistoryDeps, filter: AuditLogFilter): Promise<AdminLogEntry[]> {
  const windowed = deps.windows?.admin_log !== undefined;
  if (!windowed && (directoryLakeReadsFor(deps.mode, 'admin_log') === 'off' || !deps.lake)) return deps.admin.auditLog(deps.actor, filter);
  const out: AdminLogEntry[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await readAdminLogHistoryPage(deps, {
      ...filter,
      order: 'asc',
      limit: HISTORY_WALK_PAGE,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    if (page.notRead) throw adminLogNotReadRefusal(page.notRead, 'the export');
    out.push(...page.entries);
    const next = historyPageOf(page, HISTORY_WALK_PAGE, (e) => e.id).nextCursor;
    if (next === null) return out;
    cursor = next;
  }
}

/**
 * The data sets whose every history reader reads the lake before the window (this file), so the
 * directory may prune them to it. Listing one here only ALLOWS its prune: `DIRECTORY_LAKE_PRUNE`
 * must still name it, reads must be `on`, and the kernel still refuses a data set that is not
 * captured and backfilled (`pruneDirectoryLakeWindow`). The access log is allowed differently
 * (`DIRECTORY_LAKE_WINDOWED_ON_COPY`).
 *
 * - `ops_failures`: `GET /ops-failures`, which every history reader goes through (#3425). The other
 *   readers ask for days (the connection-health and backlog counts, the digest, the refile checks).
 * - `sweep_runs`: `GET /sweep-runs` (#3425). The cadence guards read the last outcome per unit, and
 *   the table is already pruned on write at `SWEEP_RUN_RETENTION_DAYS`, inside the window.
 *   Both are refused all the same since #3481 step 5: their lake rows leave out the text
 *   (`DIRECTORY_LAKE_UNSHIPPED_TEXT`), so they are projected (`DIRECTORY_LAKE_PROJECTED`) and the
 *   directory keeps them, the lake answering none of their reads (`on` reads them as `compare`).
 *
 * - `model_usage`: the ledger list, and every sum or walk over a window that can start before the
 *   directory's (`model-usage-history.ts`). The readers left on the directory look back 30 days at
 *   most: the tenant's usage view, its reviews, and the reviews' daily spend limit.
 * - `request_days`, `cost_days`, `meter_days`: the day lists and the platform's usage and cost figures
 *   (`rollup-history.ts`). Two readers stay on the directory: a tenant's usage view looks back 30 days,
 *   and the stale-scopes report asks for idle days, and holds its judgement back on a day whose rows have left.
 * - `build_usage`: its one reader is a tenant's last 30 days, inside the window.
 *
 * Not listed, and why:
 * - `admin_log`: its lake row is a projection that leaves out the free text and the external ids in
 *   `before` and `after` (#3481), so the directory keeps the whole record until the lake holds it
 *   whole too, in the admin archive (K-70, the owner's decision of 2026-12-08). It is allowed on its own
 *   terms (`prunableDirectoryDatasets`'s `adminLog`). Its history reads go through this file all the
 *   same, and `on` reads it as `compare` until its window is allowed.
 * - `access_log`: windowed on its lake copy instead (`DIRECTORY_LAKE_WINDOWED_ON_COPY`).
 */
export const DIRECTORY_LAKE_HISTORY_READ: readonly DirectoryLakeDataset[] = [
  'ops_failures', 'sweep_runs', 'model_usage', 'build_usage', 'request_days', 'cost_days', 'meter_days',
];

/**
 * The data sets the directory windows on their lake copy although that copy is a projection: the
 * access log alone, by the owner's decision of 2026-12-08 (#3481, K-70). The admin log is not, and
 * keeps every row until the lake holds a whole archive of it.
 *
 * The access log has no product reader of its history, so nothing waits on `DIRECTORY_LAKE_READS`.
 * Its own drain to R2 (K-24) still runs, and `pruneAccessLog` still deletes each row once drained,
 * so what this adds is a bound when that drain falls behind: a row older than the window is pruned
 * once the lake holds it (the kernel's verdict: captured, backfilled, nothing older still queued),
 * drained to R2 or not. Such a row is then kept only in the lake, as its projection.
 *
 * The census (`directory-lake-census.ts`) is read before the switch names it: the verdict cannot
 * see which lake a backfill went into, or whether the stream committed what it confirmed. So the
 * switch must name it: `DIRECTORY_LAKE_PRUNE=all`, which a setting made before this data set could
 * be pruned may already say, does not include it.
 */
export const DIRECTORY_LAKE_WINDOWED_ON_COPY: readonly DirectoryLakeDataset[] = ['access_log'];

/**
 * The decisions that read the admin log as their own record, not as history: each asks for the newest
 * row of an action, or walks every row, with no `since` the window would keep. A pruned row changes
 * what they decide, and none of them reads through `readDirectoryHistory`, so `DIRECTORY_LAKE_READS`
 * does not reach them. While any is listed the admin log is not pruned, whatever the switches say
 * (`prunableDirectoryDatasets`). A reader leaves the list when what it decides from has a record of its
 * own that no window prunes, written in the same unit as its admin row.
 *
 * Moved to a record of their own: the down channel the newest applied fleet walk gave
 * (`wireDownChannel`, `_substrat_wire_down_channel`), and an outside connector release's upload and
 * approval (`outsideConnectorReleases`, `outside_connector_releases`), and whether a reaped scope was
 * ever let into the studio (`studioAdmission`, `scope_studio_admissions`), and a store driver's deploy
 * attestation and good rollout (`storeDriverAttestation`, `storeDriverGoodRollout`), and the fleet walk's
 * passes the last confirming walk is judged from (`wireWalkPasses`, `wire_walk_passes`), and the row
 * before each provision receipt (`passReceiptPrior`, `pass_receipt_priors` and `scope_reconcile_marks`),
 * and who switched a module's system or peer authority off, which the status read takes from the switch
 * records (`switchedOffByOf`).
 *
 * Retired rather than moved: the copy-ledger backfill (`POST /scope-copies/backfill`, #1722), which
 * found the scripts a scope lived in before the copy ledger existed from its provisioning, binding and
 * serving rows. The route and its walk are gone; an environment where it has not walked the whole log
 * runs it from an earlier release before its window is switched on (`directory-lake-archive.md`).
 *
 * The readers that ask for a `since` inside the window (the sweep's dry-run check, the serving rows the
 * wire's down channel counts, the audited-change feed and the outcome settle it drives) are not listed:
 * the directory keeps those rows. Nor are the one-time backfills that built a table from the admin log
 * when the table was created (the membership fences, the system and peer switch records).
 */
export const ADMIN_LOG_RECORD_READERS: readonly { reader: string; decides: string }[] = [];

/**
 * Of the data sets the prune switch lists, those that may be pruned now: the access log, windowed on
 * its lake copy (`DIRECTORY_LAKE_WINDOWED_ON_COPY`), and those whose history is read from the lake
 * (`DIRECTORY_LAKE_HISTORY_READ`) while reads are `on`. The rest are refused with the reason, so a
 * switch set ahead of its reader prunes nothing a console still needs. `spelledAll` says the switch
 * read `all` rather than a list: a data set windowed on its copy is then refused, since only a
 * switch that names it says its census was read.
 *
 * The admin log (K-70) is allowed only when all of these hold, and refused with the first that does not:
 * the switch names it (`all` does not, as for the access log: its census is read first); its whole
 * archive is on (`adminLog.archive`); its window has been chosen (`adminLog.windowDays`, which has no
 * default); and its reads are `on`, so a staff read of its history turns to the lake for the rows the
 * prune takes. And it stays refused while any decision reads it as its own record
 * (`ADMIN_LOG_RECORD_READERS`, empty today; the check stays for the next one). The kernel then still refuses it (`not-archived`)
 * until the archive's own backfill has walked every admin row the lake held only as a projection.
 */
export function prunableDirectoryDatasets(
  wanted: readonly DirectoryLakeDataset[],
  setting: DirectoryLakeReadsSetting,
  spelledAll = false,
  adminLog: { archive: boolean; windowDays: number | null } = { archive: false, windowDays: null },
  lakeRetention: DirectoryLakeRetention = { kind: 'undeclared' },
): { allowed: DirectoryLakeDataset[]; refused: { dataset: DirectoryLakeDataset; reason: string }[] } {
  const allowed: DirectoryLakeDataset[] = [];
  const refused: { dataset: DirectoryLakeDataset; reason: string }[] = [];
  for (const dataset of wanted) {
    // A window prune of an audit or ledger log deletes rows the lake then holds alone, so it starts only against a declared
    // retention that outlasts them. The two storage-sample prunes (`pruneTenantScopeStorageRows` and the pass's own) are not
    // window prunes and do not come through here: samples, not an audit record.
    const retention = lakeRetentionRefusal(lakeRetention, dataset === DIRECTORY_LAKE_ARCHIVED ? adminLog.windowDays ?? DIRECTORY_LAKE_WINDOW_DAYS : DIRECTORY_LAKE_WINDOW_DAYS);
    if (retention) {
      refused.push({ dataset, reason: retention });
      continue;
    }
    const reads = directoryLakeReadsFor(setting, dataset);
    if (dataset === DIRECTORY_LAKE_ARCHIVED) {
      if (spelledAll) refused.push({ dataset, reason: 'the admin log is pruned only when the switch names it, after its census; all does not' });
      else if (!adminLog.archive) refused.push({ dataset, reason: 'its whole archive is off (DIRECTORY_LAKE_ADMIN_ARCHIVE), so the lake holds only its projection (#3481)' });
      else if (adminLog.windowDays === null) refused.push({ dataset, reason: 'no window is chosen for it (DIRECTORY_LAKE_ADMIN_WINDOW_DAYS)' });
      else if (reads !== 'on') refused.push({ dataset, reason: `DIRECTORY_LAKE_READS is ${reads} for it, not on` });
      else if (ADMIN_LOG_RECORD_READERS.length > 0) {
        refused.push({ dataset, reason: `decisions still read it as their own record: ${ADMIN_LOG_RECORD_READERS.map((r) => r.reader).join('; ')}` });
      } else allowed.push(dataset);
    } else if (DIRECTORY_LAKE_WINDOWED_ON_COPY.includes(dataset)) {
      if (spelledAll) refused.push({ dataset, reason: 'it is windowed on its lake copy, so the switch must name it after the census; all does not' });
      else allowed.push(dataset);
    }
    else if (dataset === 'ops_failures' || dataset === 'sweep_runs') {
      // #3481 step 5: the lake gets these rows without their text, and only the access log is windowed on a
      // copy that is not whole (the owner's decision of 2026-12-08). Refused whoever names it, so nothing is lost.
      const columns = DIRECTORY_LAKE_UNSHIPPED_TEXT[dataset];
      const text = `${columns.join(' and ')} never ${columns.length > 1 ? 'reach' : 'reaches'}`;
      refused.push({ dataset, reason: `its ${text} the lake, and only the access log is pruned on a copy that is not whole (owner's decision of 2026-12-08), so the directory keeps every ${dataset} row (#3481)` });
    } else if ((DIRECTORY_LAKE_PROJECTED as readonly string[]).includes(dataset)) {
      refused.push({ dataset, reason: 'its lake row is a projection, so the directory keeps the whole record (#3481)' });
    } else if (!DIRECTORY_LAKE_HISTORY_READ.includes(dataset)) refused.push({ dataset, reason: 'its history readers do not read the lake yet' });
    else if (reads !== 'on') refused.push({ dataset, reason: `DIRECTORY_LAKE_READS is ${reads} for it, not on` });
    else allowed.push(dataset);
  }
  return { allowed, refused };
}

/**
 * What the lake's retention is DECLARED to be (`DIRECTORY_LAKE_RETENTION_DAYS`): `none` (nothing in the lake
 * expires, which is the stated policy: `apps/docs/book/13-audit-and-the-lake.md`), or a number of days. It is a
 * declaration, not a fact: the code cannot read the bucket's lifecycle rules (the R2 binding exposes none), so a
 * rule set by hand on the bucket is not seen. A person confirms the bucket's rules before any prune is switched
 * on, and writes down what they found here. Unset is `undeclared`; anything not exactly `none` or a whole number
 * is `invalid`, and neither is ever read as `none`.
 */
export type DirectoryLakeRetention =
  | { kind: 'undeclared' }
  | { kind: 'invalid'; value: string }
  | { kind: 'none' }
  | { kind: 'days'; days: number };

/** How many days beyond a window the lake must keep what a prune took: the copies' own reach (30) and a margin. */
export const DIRECTORY_LAKE_RETENTION_MARGIN_DAYS = 30;

export function parseDirectoryLakeRetention(value: string | undefined): DirectoryLakeRetention {
  const v = (value ?? '').trim();
  if (v === '') return { kind: 'undeclared' };
  if (v === 'none') return { kind: 'none' };
  const days = /^[0-9]+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(days) && days > 0 && days <= 36_500 ? { kind: 'days', days } : { kind: 'invalid', value: v.slice(0, 40) };
}

/** Why a prune with this `windowDays` may not start against `retention`, or null when it may. */
export function lakeRetentionRefusal(retention: DirectoryLakeRetention, windowDays: number): string | null {
  if (retention.kind === 'none') return null;
  if (retention.kind === 'undeclared') return 'the lake\'s retention is not declared (DIRECTORY_LAKE_RETENTION_DAYS: none, or the days it keeps), and a pruned row lives only there';
  if (retention.kind === 'invalid') return `DIRECTORY_LAKE_RETENTION_DAYS is "${retention.value}", which is neither none nor a whole number of days, so it is not read as none`;
  const needed = windowDays + DIRECTORY_LAKE_RETENTION_MARGIN_DAYS;
  return retention.days >= needed ? null : `the lake is declared to keep ${retention.days} days, less than this window (${windowDays}) plus ${DIRECTORY_LAKE_RETENTION_MARGIN_DAYS}`;
}

/**
 * The admin log's window, as the environment spells it (`DIRECTORY_LAKE_ADMIN_WINDOW_DAYS`): unset,
 * empty or `off` is no window, so nothing of the admin log is pruned. Otherwise a whole number of days,
 * at least the window every other data set keeps (`DIRECTORY_LAKE_WINDOW_DAYS`) and at most ten years.
 * The owner chose 13 months (2026-12-21, K-70), set as 397 days, the longest 13 calendar months can be;
 * anything outside the bounds is refused, so a typo cannot read as a window.
 */
export function parseDirectoryLakeAdminWindow(value: string | undefined): number | null {
  const v = (value ?? '').trim();
  if (v === '' || v === 'off') return null;
  const days = /^[0-9]+$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(days) || days < DIRECTORY_LAKE_WINDOW_DAYS || days > 3650) {
    throw new Error(`directory lake: the admin window is a whole number of days from ${DIRECTORY_LAKE_WINDOW_DAYS} to 3650, or off; got ${v}`);
  }
  return days;
}
