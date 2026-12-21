/**
 * K-68 step 3f, part B3 (owner decision 2026-12-21): the staff fleet's connection list reads a stream
 * from the tenant objects to the lake, not the directory's copy of every tenant's connections. Each
 * tenant object sends the connections it changed into the directory's lake stream (the one the
 * directory outbox ships to, `DIRECTORY_LAKE_STREAM`), as rows of their own data set, `connections`;
 * the control plane reads the latest version of each (`directory-lake-reads.ts`).
 *
 * The send has the shape of the other two projections of a tenant object (`directory-object-summary.ts`,
 * `app-install-index.ts`): triggers on `_substrat_connections` note each changed connection id, a write
 * that noted one makes a send due, and the object's one alarm sends, at most once an interval (four
 * minutes, inside D-77's five), so an object at rest is never woken (D-79). A send carries each noted
 * connection as it is then, or a tombstone where its row is gone.
 *
 * What leaves is an allow-list (`CONNECTIONS_LAKE_COLUMNS`), never the row: no label, error text, external
 * account reference, creator or granted scopes, and nothing of a connection's secrets, keys, grants or
 * connector state. The lake is a copy no erasure reaches (`directory-lake-projection.ts` in the kernel).
 *
 * Off unless the deployment sets `DIRECTORY_CONNECTIONS_LAKE=on` and binds `DIRECTORY_LAKE_STREAM`.
 */
import type { Jurisdiction } from '@substrat-run/contracts';
import type { PipelineLike } from './broker-lake.js';

/** The switch: `on` makes the tenant objects send their connections where the stream is bound. */
export const DIRECTORY_CONNECTIONS_LAKE_SWITCH = 'DIRECTORY_CONNECTIONS_LAKE';
/** The directory's lake stream, which these rows join as their own data set. */
export const DIRECTORY_LAKE_STREAM_BINDING = 'DIRECTORY_LAKE_STREAM';
/** The data set the rows carry in the directory's lake table. */
export const CONNECTIONS_LAKE_DATASET = 'connections';

/**
 * The columns of `_substrat_connections` the lake gets, and the only ones. `label`, `last_error`,
 * `external_account_ref`, `created_by`, `scopes` and `release_digest` stay in the object.
 */
export const CONNECTIONS_LAKE_COLUMNS = [
  'id', 'tenant_id', 'vertical', 'provider', 'status', 'last_ok_at', 'last_error_at', 'expires_at', 'created_at', 'revoked_at', 'owner_scope_id',
] as const;

/** Shortest time between two sends of one object: one minute inside D-77's five. */
const DEFAULT_INTERVAL_MS = 4 * 60_000;
/** How long a failed send is waited out first; doubled per failure in a row, up to the interval. */
const DEFAULT_RETRY_MS = 60_000;
/** Connections one send carries, and one alarm sends at most; the rest go an interval later. */
const SEND_BATCH = 100;
const SEND_MAX = 500;

export interface ConnectionsLakeConfig {
  /** Hand records, in the directory stream's shape, to the stream. Resolves once the stream has them. */
  send(records: Record<string, unknown>[]): Promise<void>;
  intervalMs: number;
  retryMs: number;
}

/** The send's configuration in a tenant object, or null where the switch is off or no stream is bound. */
export function connectionsLakeConfigOf(env: unknown): ConnectionsLakeConfig | null {
  const e = (env ?? {}) as Record<string, unknown>;
  if (e[DIRECTORY_CONNECTIONS_LAKE_SWITCH] !== 'on') return null;
  const stream = e[DIRECTORY_LAKE_STREAM_BINDING] as PipelineLike | undefined;
  if (!stream || typeof stream.send !== 'function') return null;
  return { send: (records) => stream.send(records), intervalMs: DEFAULT_INTERVAL_MS, retryMs: DEFAULT_RETRY_MS };
}

// ── state ───────────────────────────────────────────────────────────────────────────────────────

/** The send's own row. Not exported by D-78 and not counted as a change by it. */
export const CONNECTIONS_LAKE_STATE_TABLE = '_substrat_connections_lake';
/** The connection ids changed since they were last sent, each with when and the change's number. Not exported by D-78. */
export const CONNECTIONS_LAKE_DUE_TABLE = '_substrat_connections_lake_due';

const STATE_DDL = [
  `CREATE TABLE IF NOT EXISTS ${CONNECTIONS_LAKE_STATE_TABLE} (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    change_seq   INTEGER NOT NULL DEFAULT 0,
    sent_at      TEXT,
    due_at       TEXT,
    attempted_at TEXT,
    failures     INTEGER NOT NULL DEFAULT 0,
    last_error   TEXT
  )`,
  `INSERT OR IGNORE INTO ${CONNECTIONS_LAKE_STATE_TABLE} (id) VALUES (1)`,
  `CREATE TABLE IF NOT EXISTS ${CONNECTIONS_LAKE_DUE_TABLE} (
    id         TEXT PRIMARY KEY,
    changed_at TEXT NOT NULL,
    change_seq INTEGER NOT NULL
  )`,
];

interface StateRow {
  change_seq: number;
  sent_at: string | null;
  due_at: string | null;
  attempted_at: string | null;
  failures: number;
  last_error: string | null;
}

/** What a tenant object knows of its sends to the lake. */
export interface ConnectionsLakeState {
  sentAt: string | null;
  dueAt: string | null;
  attemptedAt: string | null;
  failures: number;
  lastError: string | null;
  /** Connections changed since they were last sent. */
  pending: number;
}

const hasTable = (sql: SqlStorage, name: string): boolean =>
  sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, name).toArray().length > 0;

const readRow = (sql: SqlStorage): StateRow =>
  sql.exec(`SELECT * FROM ${CONNECTIONS_LAKE_STATE_TABLE} WHERE id = 1`).one() as unknown as StateRow;

/** The state, or null where the send was never on. Reads only. */
export function readConnectionsLakeState(sql: SqlStorage): ConnectionsLakeState | null {
  if (!hasTable(sql, CONNECTIONS_LAKE_STATE_TABLE)) return null;
  const r = readRow(sql);
  const { pending } = sql.exec(`SELECT COUNT(*) AS pending FROM ${CONNECTIONS_LAKE_DUE_TABLE}`).one() as { pending: number };
  return { sentAt: r.sent_at, dueAt: r.due_at, attemptedAt: r.attempted_at, failures: r.failures, lastError: r.last_error, pending: Number(pending) };
}

/** An alarm that ran with the send off clears its due time, so a later switch on arms afresh. */
export function clearConnectionsLakeDue(sql: SqlStorage): void {
  if (hasTable(sql, CONNECTIONS_LAKE_STATE_TABLE)) sql.exec(`UPDATE ${CONNECTIONS_LAKE_STATE_TABLE} SET due_at = NULL WHERE id = 1 AND due_at IS NOT NULL`);
}

const NOW_ISO = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

/**
 * Build the state, the due list and the triggers that fill it. Run in a tenant object's constructor,
 * only with the send on. Every statement is `IF NOT EXISTS`. The first time, every connection the object
 * holds is made due, so the lake gets them all once: the backfill of an object whose rows predate the switch.
 */
export function ensureConnectionsLake(sql: SqlStorage): void {
  const first = !hasTable(sql, CONNECTIONS_LAKE_STATE_TABLE);
  for (const stmt of STATE_DDL) sql.exec(stmt);
  if (!hasTable(sql, '_substrat_connections')) return;
  // An upsert, not `OR REPLACE`: a trigger's own conflict clause yields to the outer statement's.
  const note = (ref: 'NEW' | 'OLD') =>
    `INSERT INTO ${CONNECTIONS_LAKE_DUE_TABLE} (id, changed_at, change_seq) ` +
    `VALUES (${ref}.id, ${NOW_ISO}, (SELECT change_seq FROM ${CONNECTIONS_LAKE_STATE_TABLE} WHERE id = 1)) ` +
    `ON CONFLICT (id) DO UPDATE SET changed_at = excluded.changed_at, change_seq = excluded.change_seq;`;
  const bump = `UPDATE ${CONNECTIONS_LAKE_STATE_TABLE} SET change_seq = change_seq + 1 WHERE id = 1;`;
  const bodies = { INSERT: `${bump} ${note('NEW')}`, UPDATE: `${bump} ${note('OLD')} ${note('NEW')}`, DELETE: `${bump} ${note('OLD')}` } as const;
  for (const op of ['INSERT', 'UPDATE', 'DELETE'] as const) {
    sql.exec(`CREATE TRIGGER IF NOT EXISTS "${CONNECTIONS_LAKE_STATE_TABLE}_${op.toLowerCase()}" AFTER ${op} ON "_substrat_connections" BEGIN ${bodies[op]} END`);
  }
  if (first) {
    sql.exec(`INSERT OR IGNORE INTO ${CONNECTIONS_LAKE_DUE_TABLE} (id, changed_at, change_seq) SELECT id, ${NOW_ISO}, 0 FROM _substrat_connections`);
  }
}

const setDue = (sql: SqlStorage, dueMs: number): void => {
  sql.exec(`UPDATE ${CONNECTIONS_LAKE_STATE_TABLE} SET due_at = ? WHERE id = 1`, new Date(dueMs).toISOString());
};

const anyDue = (sql: SqlStorage): boolean => sql.exec(`SELECT 1 FROM ${CONNECTIONS_LAKE_DUE_TABLE} LIMIT 1`).toArray().length > 0;

/**
 * After a write: make a send due if a connection is waiting and none is due yet. Due at once for an
 * object that never sent, else one interval after the last send. The caller sets the alarm.
 */
export function armConnectionsLake(sql: SqlStorage, config: Pick<ConnectionsLakeConfig, 'intervalMs'>, nowMs: number): void {
  const r = readRow(sql);
  // Due already, unless the time has passed: an alarm that ran with the send off, or was lost, leaves a
  // time behind that no alarm will clear.
  if (r.due_at !== null && Date.parse(r.due_at) >= nowMs) return;
  if (!anyDue(sql)) return;
  setDue(sql, r.sent_at === null ? nowMs : Math.max(nowMs, Date.parse(r.sent_at) + config.intervalMs));
}

// ── the send ────────────────────────────────────────────────────────────────────────────────────

export type ConnectionsLakeOutcome =
  | { sent: { records: number; tombstones: number } }
  | { skipped: 'nothing-due' | 'not-due' | 'unbound' | 'jurisdiction' }
  | { failed: string; sent: number };

const retryDelayMs = (config: ConnectionsLakeConfig, failures: number): number =>
  Math.min(config.retryMs * 2 ** Math.max(0, failures - 1), config.intervalMs);

/** One connection's record in the directory stream's shape (`broker-lake.ts` sends its counts the same way). */
function streamRecord(id: string, tenantId: string, row: Record<string, unknown> | null, changedAt: string, nowMs: number): Record<string, unknown> {
  const at = Date.parse(changedAt);
  const record = {
    seq: null,
    dataset: CONNECTIONS_LAKE_DATASET,
    row_key: id,
    tenant_id: tenantId,
    scope_id: row === null ? null : ((row.owner_scope_id as string | null) ?? null),
    at: Number.isNaN(at) ? nowMs : at,
    kind: row === null ? 'delete' : 'upsert',
    actor: null,
    captured_at: nowMs,
    row: row ?? { id, tenant_id: tenantId, deleted: true },
  };
  return { ...record, bytes: new TextEncoder().encode(JSON.stringify(record)).length };
}

/**
 * Send what is due: what the object's alarm does. Reads the waiting ids and their rows in one
 * synchronous step, then sends them in batches. An id is taken off the list only once its batch is in
 * the stream and only if it did not change again while the batch was on its way (the object takes other
 * calls during the send), so a change is never lost. A failure is recorded and retried after a backoff.
 * Never throws for the stream's failure: the state row is the record. The caller sets the alarm.
 */
export async function runConnectionsLake(
  sql: SqlStorage,
  id: { tenantId: string | null; jurisdiction: Jurisdiction },
  config: ConnectionsLakeConfig,
  nowMs: number,
): Promise<ConnectionsLakeOutcome> {
  const now = new Date(nowMs).toISOString();
  sql.exec(`UPDATE ${CONNECTIONS_LAKE_STATE_TABLE} SET due_at = NULL, attempted_at = ? WHERE id = 1`, now);
  const before = readRow(sql);
  if (!anyDue(sql)) return { skipped: 'nothing-due' };
  if (before.sent_at !== null && nowMs < Date.parse(before.sent_at) + config.intervalMs) {
    setDue(sql, Date.parse(before.sent_at) + config.intervalMs);
    return { skipped: 'not-due' };
  }
  if (id.tenantId === null) return { skipped: 'unbound' };
  // As the staff team list: a tenant held in a jurisdiction is not copied out of it.
  if (id.jurisdiction !== 'global') {
    sql.exec(`UPDATE ${CONNECTIONS_LAKE_STATE_TABLE} SET last_error = ? WHERE id = 1`, `not sent: the lake takes no connection of jurisdiction ${id.jurisdiction}`);
    return { skipped: 'jurisdiction' };
  }
  const tenantId = id.tenantId;

  // One synchronous read: the waiting ids and each one's row as it is now.
  const due = sql.exec(`SELECT id, changed_at, change_seq FROM ${CONNECTIONS_LAKE_DUE_TABLE} ORDER BY id LIMIT ?`, SEND_MAX).toArray() as
    { id: string; changed_at: string; change_seq: number }[];
  const rows = new Map(
    (sql
      .exec(`SELECT ${CONNECTIONS_LAKE_COLUMNS.join(', ')} FROM _substrat_connections WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(due.map((d) => d.id)))
      .toArray() as Record<string, unknown>[]).map((r) => [String(r.id), r]),
  );

  let records = 0;
  let tombstones = 0;
  for (let i = 0; i < due.length; i += SEND_BATCH) {
    const batch = due.slice(i, i + SEND_BATCH);
    try {
      await config.send(batch.map((d) => streamRecord(d.id, tenantId, rows.get(d.id) ?? null, d.changed_at, nowMs)));
    } catch (e) {
      const reason = `send failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
      sql.exec(`UPDATE ${CONNECTIONS_LAKE_STATE_TABLE} SET failures = failures + 1, last_error = ? WHERE id = 1`, reason);
      setDue(sql, nowMs + retryDelayMs(config, readRow(sql).failures));
      return { failed: reason, sent: records };
    }
    for (const d of batch) {
      sql.exec(`DELETE FROM ${CONNECTIONS_LAKE_DUE_TABLE} WHERE id = ? AND change_seq = ?`, d.id, d.change_seq);
      records++;
      if (!rows.has(d.id)) tombstones++;
    }
  }
  sql.exec(`UPDATE ${CONNECTIONS_LAKE_STATE_TABLE} SET sent_at = ?, failures = 0, last_error = NULL WHERE id = 1`, now);
  // Changes that landed during the send, and ids past this send's bound, go an interval on.
  armConnectionsLake(sql, config, nowMs);
  return { sent: { records, tombstones } };
}

/** For the export's exclusions: the send's tables are bookkeeping, never data. */
export const CONNECTIONS_LAKE_TABLES: readonly string[] = [CONNECTIONS_LAKE_STATE_TABLE, CONNECTIONS_LAKE_DUE_TABLE];
