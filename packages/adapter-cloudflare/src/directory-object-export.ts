/**
 * A directory object's incremental export (D-78, rfc/tenant-scale.md §13): each directory object (the
 * registry and every tenant's, K-68) exports ITSELF, from its own alarm, when it has changed since its
 * last export, and at most once an interval (a day unless configured). A tenant at rest exports nothing
 * and is never woken for it (D-79): only a write arms the alarm.
 *
 * "Incremental" is per object, not per row: the fleet exports only the objects that changed, and each
 * export is the whole of one object, which is small (one tenant's rows, or the registry's). Restoring
 * one is an import into a fresh object (`directory-object-restore.ts`).
 *
 * What it carries: every table of the object except the data sets that leave for the lake
 * (`DIRECTORY_LAKE_DATASETS`, K-70; D-78: "no export carries them"), this module's own state row, and the
 * dual-write's bookkeeping (`MIRROR_BOOKKEEPING`): a version per mirrored row, the log rows included, so it
 * is most of an object's rows and changes with every log row the directory sends. It says which copy of a
 * row an object holds, not anything about the tenant, and counted as a change it would export a tenant at
 * rest every day.
 *
 * Where it goes is configuration, never a choice made here:
 * - the copy IN the account is an R2 bucket the deployment binds (the directory backup bucket, under a
 *   prefix of its own, `directory-objects/`, which the daily copy's `directory/` listing never reads);
 * - the copy OUTSIDE the account (D-78's open choice for the owner: another Cloudflare account or another
 *   provider) is any S3-compatible endpoint the deployment names, written with credentials that need only
 *   write (`PutObject`). Unset, there is no outside copy, and the state row says so on every export.
 * An export counts as done only once every configured destination took it, so a failed outside copy is
 * retried, as a new export, rather than forgotten.
 *
 * How long an export is kept: 35 days from the day a newer one replaced it (owner decision 2026-12-08), and
 * the newest for as long as the object lives, whatever its age. An object at rest exports nothing, so an
 * age rule on the bucket would delete the only export it has; hence the object deletes its own in the
 * account's bucket (`expiredExportKeys`): right after it writes a new one, and, for an object that then goes
 * quiet, once more when the last export it wrote has replaced the others for 35 days. Switched off, an
 * object deletes nothing. The outside copy is written
 * with credentials that cannot delete, so how long it keeps an export is that bucket's own configuration.
 *
 * Residency (K-36): a tenant object in a jurisdiction (`eu`, `us`) is NOT exported, its writes do not
 * arm its alarm, and a skip already armed records why and arms nothing, because the one bucket configured here is not placed in a jurisdiction. A bucket per
 * jurisdiction is a configuration the owner adds; until then the daily directory copy (which already holds
 * every tenant) is what covers them.
 *
 * Off by default: without the switch, no state table, no trigger and no alarm exist, so an object behaves
 * exactly as before. With it on, each object counts its own changes with triggers (one single-row update
 * per written row), which is the whole of its cost at rest.
 */
import { DIRECTORY_LAKE_DATASETS } from '@substrat-run/kernel';
import type { Jurisdiction, ScopeDumpTable } from '@substrat-run/contracts';
import type { DirectoryObjectKind } from './directory-placement.js';
import { armDirectoryObjectAlarm, DIRECTORY_SUMMARY_STATE_TABLE } from './directory-object-summary.js';

/** The key prefix every export is written under, in both destinations. */
export const DIRECTORY_OBJECT_EXPORT_PREFIX = 'directory-objects/';
/** The format an export's body declares, so a reader refuses a body it does not know. */
export const DIRECTORY_OBJECT_EXPORT_FORMAT = 'substrat.directory-object-export/1';

const HOUR_MS = 3_600_000;
/** D-78's proposed cadence for a changed tenant: at most one export a day. */
const DEFAULT_INTERVAL_HOURS = 24;
/** How long a failed export is waited out before the alarm tries again. */
const DEFAULT_RETRY_MS = HOUR_MS;

/** How long an export is kept after a newer one of the same object replaced it (owner decision 2026-12-08). */
export const DIRECTORY_OBJECT_EXPORT_KEEP_DAYS = 35;

/** Where an export is written: an R2 bucket binding, or the S3-compatible sink below. */
export interface ExportSink {
  put(key: string, body: ArrayBuffer, meta: { contentType: string; contentEncoding: string }): Promise<unknown>;
}

/** The account's own copy, which an object also deletes its expired exports from. */
export interface ExportStore extends ExportSink {
  /** Every key under a prefix. */
  list(prefix: string): Promise<string[]>;
  delete(keys: string[]): Promise<unknown>;
}

export interface DirectoryObjectExportConfig {
  /** Shortest time between two exports of one object. */
  intervalMs: number;
  /** How long a failed export is waited out. */
  retryMs: number;
  /** The copy in the account. */
  inAccount: ExportStore;
  /** The copy outside it, or null when none is configured. */
  outside: ExportSink | null;
}

/** The environment the control plane gives its directory objects; every field optional. */
export interface DirectoryObjectExportEnv {
  DIRECTORY_OBJECT_EXPORT?: string;
  DIRECTORY_OBJECT_EXPORT_HOURS?: string;
  DIRECTORY_BACKUPS?: R2Bucket;
  DIRECTORY_OBJECT_EXPORT_OUTSIDE_URL?: string;
  DIRECTORY_OBJECT_EXPORT_OUTSIDE_REGION?: string;
  DIRECTORY_OBJECT_EXPORT_OUTSIDE_KEY_ID?: string;
  DIRECTORY_OBJECT_EXPORT_OUTSIDE_SECRET?: string;
}

/**
 * The export's configuration from the environment, or null when it is off. On only with the switch set
 * to `on` AND the in-account bucket bound; the outside copy only with its URL and both credentials.
 */
export function directoryObjectExportConfigOf(env: unknown): DirectoryObjectExportConfig | null {
  const e = (env ?? {}) as DirectoryObjectExportEnv;
  if (e.DIRECTORY_OBJECT_EXPORT !== 'on' || !e.DIRECTORY_BACKUPS) return null;
  const hours = Number(e.DIRECTORY_OBJECT_EXPORT_HOURS);
  const intervalHours = Number.isFinite(hours) && hours >= 1 ? hours : DEFAULT_INTERVAL_HOURS;
  const bucket = e.DIRECTORY_BACKUPS;
  const inAccount: ExportStore = {
    put: (key, body, meta) => bucket.put(key, body, { httpMetadata: meta }),
    // One page (1000 keys): an object writes one export a day, so about 36 are there at once.
    list: async (prefix) => (await bucket.list({ prefix })).objects.map((o) => o.key),
    delete: (keys) => bucket.delete(keys),
  };
  const outside =
    e.DIRECTORY_OBJECT_EXPORT_OUTSIDE_URL && e.DIRECTORY_OBJECT_EXPORT_OUTSIDE_KEY_ID && e.DIRECTORY_OBJECT_EXPORT_OUTSIDE_SECRET
      ? s3CompatibleSink({
          url: e.DIRECTORY_OBJECT_EXPORT_OUTSIDE_URL,
          region: e.DIRECTORY_OBJECT_EXPORT_OUTSIDE_REGION ?? 'auto',
          keyId: e.DIRECTORY_OBJECT_EXPORT_OUTSIDE_KEY_ID,
          secret: e.DIRECTORY_OBJECT_EXPORT_OUTSIDE_SECRET,
        })
      : null;
  return { intervalMs: intervalHours * HOUR_MS, retryMs: DEFAULT_RETRY_MS, inAccount, outside };
}

// ── state ───────────────────────────────────────────────────────────────────────────────────────

const STATE_TABLE = '_substrat_directory_export';

/** The dual-write's own tables in an object (`directory-mirror-apply.ts`), which no export carries or counts. */
const MIRROR_BOOKKEEPING: ReadonlySet<string> = new Set(['directory_mirror_rows', 'directory_mirror_parked']);

const STATE_DDL = [
  `CREATE TABLE IF NOT EXISTS ${STATE_TABLE} (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    change_seq      INTEGER NOT NULL DEFAULT 0,
    exported_seq    INTEGER NOT NULL DEFAULT 0,
    exported_at     TEXT,
    exported_key    TEXT,
    outside         INTEGER NOT NULL DEFAULT 0,
    due_at          TEXT,
    attempted_at    TEXT,
    failures        INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT,
    trigger_tables  TEXT,
    expire_at       TEXT
  )`,
  `INSERT OR IGNORE INTO _substrat_directory_export (id) VALUES (1)`,
];

/** Whether the state row has its `expire_at`: a table from before replaced exports expired by themselves has none. */
const hasExpireAt = (sql: SqlStorage): boolean => sql.exec(`SELECT 1 FROM pragma_table_info('${STATE_TABLE}') WHERE name = 'expire_at'`).toArray().length > 0;

/** What an object knows about its own exports. */
export interface DirectoryObjectExportState {
  /** Rows written to the exported tables since the counting began. */
  changeSeq: number;
  /** `changeSeq` as of the last export every destination took. */
  exportedSeq: number;
  exportedAt: string | null;
  exportedKey: string | null;
  /** Whether that export was also copied outside the account. */
  outside: boolean;
  /** When the alarm is armed for the next export, or null when none is owed. */
  dueAt: string | null;
  attemptedAt: string | null;
  failures: number;
  /** Why the last attempt did not export, or null after one that did. */
  lastError: string | null;
}

interface StateRow {
  change_seq: number;
  exported_seq: number;
  exported_at: string | null;
  exported_key: string | null;
  outside: number;
  due_at: string | null;
  attempted_at: string | null;
  failures: number;
  last_error: string | null;
  trigger_tables: string | null;
  /** When every export the last one replaced is past its time, or null when it replaced none that is left. */
  expire_at: string | null;
}

function readRow(sql: SqlStorage): StateRow {
  return sql.exec(`SELECT * FROM ${STATE_TABLE} WHERE id = 1`).one() as unknown as StateRow;
}

/**
 * With the export switched off, an alarm armed while it was on clears the armed time it leaves behind, so
 * the state row says nothing is due. Does nothing where the export was never on here.
 */
export function clearDirectoryObjectExportDue(sql: SqlStorage): void {
  if (sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, STATE_TABLE).toArray().length === 0) return;
  sql.exec(`UPDATE ${STATE_TABLE} SET due_at = NULL WHERE id = 1 AND due_at IS NOT NULL`);
  if (hasExpireAt(sql)) sql.exec(`UPDATE ${STATE_TABLE} SET expire_at = NULL WHERE id = 1 AND expire_at IS NOT NULL`);
}

/** The object's export state, or null when the export was never switched on here. */
export function readDirectoryObjectExportState(sql: SqlStorage): DirectoryObjectExportState | null {
  const exists = sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, STATE_TABLE).toArray().length > 0;
  if (!exists) return null;
  const r = readRow(sql);
  return {
    changeSeq: r.change_seq, exportedSeq: r.exported_seq, exportedAt: r.exported_at, exportedKey: r.exported_key,
    outside: r.outside === 1, dueAt: r.due_at, attemptedAt: r.attempted_at, failures: r.failures, lastError: r.last_error,
  };
}

/** The tables an export carries: everything but the lake's data sets, this module's, the projection's and the dual-write's rows, and the runtime's. */
export function exportedTables(sql: SqlStorage): string[] {
  const lake = new Set<string>(Object.values(DIRECTORY_LAKE_DATASETS).map((d) => d.table));
  const names = sql
    .exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*' ORDER BY name`)
    .toArray()
    .map((r) => String(r.name));
  // K-68's projection keeps its own row, which is not the tenant's record.
  return names.filter((n) => n !== STATE_TABLE && n !== DIRECTORY_SUMMARY_STATE_TABLE && !MIRROR_BOOKKEEPING.has(n) && !lake.has(n));
}

const TRIGGER_OPS = ['INSERT', 'UPDATE', 'DELETE'] as const;
const triggerName = (op: (typeof TRIGGER_OPS)[number], table: string): string => `${STATE_TABLE}_${op.toLowerCase()}_${table}`;

/**
 * Build the state row and the triggers that count changes. Run in the object's constructor, only with
 * the export on. The triggers are rebuilt only when the object's table list moved (a deploy that adds a
 * table, or leaves one out), so a construction after the first runs two statements.
 */
export function ensureDirectoryObjectExport(sql: SqlStorage): void {
  for (const stmt of STATE_DDL) sql.exec(stmt);
  if (!hasExpireAt(sql)) sql.exec(`ALTER TABLE ${STATE_TABLE} ADD COLUMN expire_at TEXT`);
  const tables = exportedTables(sql);
  const list = tables.join(',');
  const before = readRow(sql).trigger_tables;
  if (before === list) return;
  for (const table of (before ?? '').split(',').filter((t) => t !== '' && !tables.includes(t))) {
    for (const op of TRIGGER_OPS) sql.exec(`DROP TRIGGER IF EXISTS "${triggerName(op, table)}"`);
  }
  for (const table of tables) {
    for (const op of TRIGGER_OPS) {
      sql.exec(
        `CREATE TRIGGER IF NOT EXISTS "${triggerName(op, table)}" AFTER ${op} ON "${table}" ` +
          `BEGIN UPDATE ${STATE_TABLE} SET change_seq = change_seq + 1 WHERE id = 1; END`,
      );
    }
  }
  sql.exec(`UPDATE ${STATE_TABLE} SET trigger_tables = ? WHERE id = 1`, list);
}

/**
 * After a write: arm the alarm for the next export if the object changed since its last one and none is
 * armed yet. Due at once for an object never exported, else one interval after the last export. One
 * single-row read when nothing is owed, so it is cheap enough to run after every transaction.
 */
export function armDirectoryObjectExport(storage: DurableObjectStorage, config: DirectoryObjectExportConfig, nowMs: number): void {
  const r = readRow(storage.sql);
  // Armed already, unless the armed time has passed: an alarm that ran while the export was off, or was
  // lost, leaves a time behind that no alarm will clear, and taking it for armed would never export again.
  if (r.due_at !== null && Date.parse(r.due_at) >= nowMs) return;
  if (r.exported_at !== null && r.change_seq <= r.exported_seq) return;
  const due = r.exported_at === null ? nowMs : Math.max(nowMs, Date.parse(r.exported_at) + config.intervalMs);
  arm(storage, due);
}

/** The wait after the `failures`-th failed export in a row: `retryMs`, doubling, capped at the interval. */
export const retryDelayMs = (config: Pick<DirectoryObjectExportConfig, 'retryMs' | 'intervalMs'>, failures: number): number =>
  Math.min(config.retryMs * 2 ** Math.max(0, failures - 1), config.intervalMs);

function arm(storage: DurableObjectStorage, dueMs: number): void {
  storage.sql.exec(`UPDATE ${STATE_TABLE} SET due_at = ? WHERE id = 1`, new Date(dueMs).toISOString());
  // The earliest of the object's due times, so an export armed for tomorrow does not hold back an expiry due today.
  armDirectoryObjectAlarm(storage);
}

// ── the export ──────────────────────────────────────────────────────────────────────────────────

export interface DirectoryObjectIdentity {
  kind: DirectoryObjectKind;
  /** The tenant's id for a tenant object; null for the registry. */
  tenantId: string | null;
  jurisdiction: Jurisdiction;
}

/**
 * Whether this object has anywhere to export to: the registry, and a tenant object bound in the `global`
 * jurisdiction. A write to any other does not arm its alarm, so it is never woken for an export it
 * would only skip. An unbound tenant object has nothing to export yet.
 */
export const exportsFrom = (id: DirectoryObjectIdentity): boolean =>
  id.kind === 'registry' || (id.tenantId !== null && id.jurisdiction === 'global');

export type DirectoryObjectExportOutcome =
  | { exported: { key: string; changeSeq: number; bytes: number; outside: boolean } }
  | { skipped: 'unchanged' | 'not-due' | 'unbound' | 'jurisdiction' }
  | { failed: string };

/** A blob cell, which JSON cannot carry, as base64 under a key no SQLite value has. */
function cellOf(value: unknown): unknown {
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return { $bytes: btoa(s) };
  }
  return value;
}

/** Every exported table, as `ScopeDumpTable`s, read synchronously so no write lands between two tables. */
export function dumpDirectoryObject(sql: SqlStorage): ScopeDumpTable[] {
  const ddl = new Map(
    sql.exec(`SELECT name, sql FROM sqlite_master WHERE type = 'table'`).toArray().map((r) => [String(r.name), String(r.sql)]),
  );
  return exportedTables(sql).map((name) => {
    const cursor = sql.exec(`SELECT * FROM "${name}"`);
    const columns = cursor.columnNames;
    const rows = Array.from(cursor.raw(), (row) => (row as unknown[]).map(cellOf));
    return { name, ddl: ddl.get(name) ?? '', columns, rows };
  });
}

/** `2026-12-07T10:15:00.000Z` → `20261207T101500000Z`: a key segment with nothing to escape. */
const stampOf = (iso: string): string => iso.replace(/[-:.]/g, '');

/** The prefix a tenant's exports are written under. */
export const tenantExportPrefix = (tenantId: string, jurisdiction: Jurisdiction): string =>
  `${DIRECTORY_OBJECT_EXPORT_PREFIX}tenant/${jurisdiction}/${encodeURIComponent(tenantId)}/`;

/** The prefix one object's exports are written under: by kind, jurisdiction and owner. */
const exportPrefixOf = (id: DirectoryObjectIdentity): string =>
  id.kind === 'registry' ? `${DIRECTORY_OBJECT_EXPORT_PREFIX}registry/` : tenantExportPrefix(id.tenantId ?? '', id.jurisdiction);

/** The key an export is written under: its object's prefix, then time and change count. */
export function directoryObjectExportKey(id: DirectoryObjectIdentity, capturedAt: string, changeSeq: number): string {
  return `${exportPrefixOf(id)}${stampOf(capturedAt)}-${changeSeq}.json.gz`;
}

/**
 * Of one object's export keys, those a newer export replaced more than `DIRECTORY_OBJECT_EXPORT_KEEP_DAYS`
 * ago. The newest is never among them, however old it is. A key that is not an export's is left alone and
 * replaces nothing.
 */
export function expiredExportKeys(prefix: string, keys: readonly string[], nowMs: number): string[] {
  const cut = stampOf(new Date(nowMs - DIRECTORY_OBJECT_EXPORT_KEEP_DAYS * 24 * HOUR_MS).toISOString());
  const exports = keys
    .filter((k) => k.startsWith(prefix) && EXPORT_NAME.test(k.slice(prefix.length)))
    .map((key) => ({ key, stamp: key.slice(prefix.length).split('-')[0]! }))
    .sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : 0));
  return exports.filter((_, i) => i + 1 < exports.length && exports[i + 1]!.stamp < cut).map((e) => e.key);
}
const EXPORT_NAME = /^\d{8}T\d{9}Z-\d+\.json\.gz$/;

async function gzip(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

/**
 * Run one export if one is owed: what the object's alarm does. Clears the armed time first; on a skip
 * for time, re-arms for when it is due; on a failure, records why and re-arms after `retryMs`; on a
 * success, records the export and, if writes landed while the destinations were being written, arms the
 * next one an interval on, then deletes its exports past their time. Never throws for a destination's
 * failure: the state row is the record.
 */
export async function runDirectoryObjectExport(
  storage: DurableObjectStorage,
  id: DirectoryObjectIdentity,
  config: DirectoryObjectExportConfig,
  nowMs: number,
): Promise<DirectoryObjectExportOutcome> {
  const sql = storage.sql;
  const now = new Date(nowMs).toISOString();
  sql.exec(`UPDATE ${STATE_TABLE} SET due_at = NULL, attempted_at = ? WHERE id = 1`, now);
  const before = readRow(sql);
  if (before.exported_at !== null && before.change_seq <= before.exported_seq) return { skipped: 'unchanged' };
  if (before.exported_at !== null && nowMs < Date.parse(before.exported_at) + config.intervalMs) {
    arm(storage, Date.parse(before.exported_at) + config.intervalMs);
    return { skipped: 'not-due' };
  }
  if (id.kind === 'tenant' && id.tenantId === null) return { skipped: 'unbound' };
  if (id.jurisdiction !== 'global') {
    // Not re-armed: nothing changes for it until a destination is configured, and a write does not arm
    // it either (`exportsFrom`), so an object at rest is never woken for a skip (D-79).
    sql.exec(`UPDATE ${STATE_TABLE} SET last_error = ? WHERE id = 1`, `not exported: no destination is configured for jurisdiction ${id.jurisdiction}`);
    return { skipped: 'jurisdiction' };
  }

  // The snapshot: the change count and every table, read with no await between them.
  const changeSeq = readRow(sql).change_seq;
  const tables = dumpDirectoryObject(sql);
  const body = await gzip(
    JSON.stringify({ format: DIRECTORY_OBJECT_EXPORT_FORMAT, kind: id.kind, tenantId: id.tenantId, jurisdiction: id.jurisdiction, capturedAt: now, changeSeq, tables }),
  );
  const key = directoryObjectExportKey(id, now, changeSeq);
  const meta = { contentType: 'application/json', contentEncoding: 'gzip' };
  try {
    await config.inAccount.put(key, body, meta);
    if (config.outside) await config.outside.put(key, body, meta);
  } catch (e) {
    const reason = `export failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
    sql.exec(`UPDATE ${STATE_TABLE} SET failures = failures + 1, last_error = ? WHERE id = 1`, reason);
    // Backed off per failure in a row, up to one interval: a destination that keeps refusing costs an
    // object no more wakes, nor copies in the account, than its usual cadence would.
    arm(storage, nowMs + retryDelayMs(config, readRow(sql).failures));
    return { failed: reason };
  }
  sql.exec(
    `UPDATE ${STATE_TABLE} SET exported_seq = ?, exported_at = ?, exported_key = ?, outside = ?, failures = 0, last_error = ? WHERE id = 1`,
    changeSeq, now, key, config.outside ? 1 : 0, config.outside ? null : 'no copy outside the account is configured',
  );
  armDirectoryObjectExport(storage, config, nowMs);
  // After the new export is recorded, so a failure here costs it nothing.
  await deleteExpiredExports(storage, id, config, nowMs);
  return { exported: { key, changeSeq, bytes: body.byteLength, outside: config.outside !== null } };
}

/**
 * Delete this object's exports past their time, and arm the alarm for the ones that will be: the export
 * just written replaced every older one, so `DIRECTORY_OBJECT_EXPORT_KEEP_DAYS` from now they can all go.
 * An object written again before then exports again, which moves the time; one gone quiet wakes once for it
 * (D-79: ageing out is due work). A failure is logged and tried again an interval on.
 */
async function deleteExpiredExports(storage: DurableObjectStorage, id: DirectoryObjectIdentity, config: DirectoryObjectExportConfig, nowMs: number): Promise<void> {
  const prefix = exportPrefixOf(id);
  let expireMs: number | null;
  try {
    const keys = await config.inAccount.list(prefix);
    const expired = expiredExportKeys(prefix, keys, nowMs);
    if (expired.length > 0) await config.inAccount.delete(expired);
    const left = keys.filter((k) => EXPORT_NAME.test(k.slice(prefix.length))).length - expired.length;
    // A second past it: an export goes when it was replaced longer ago than the days it is kept.
    expireMs = left > 1 ? nowMs + DIRECTORY_OBJECT_EXPORT_KEEP_DAYS * 24 * HOUR_MS + 1_000 : null;
  } catch (e) {
    console.error('directory object export: expired exports not deleted', e);
    expireMs = nowMs + config.intervalMs;
  }
  storage.sql.exec(`UPDATE ${STATE_TABLE} SET expire_at = ? WHERE id = 1`, expireMs === null ? null : new Date(expireMs).toISOString());
  armDirectoryObjectAlarm(storage);
}

/** What the object's alarm does beside the export: delete replaced exports when their time has come. */
export async function expireDirectoryObjectExports(storage: DurableObjectStorage, id: DirectoryObjectIdentity, config: DirectoryObjectExportConfig, nowMs: number): Promise<void> {
  const { expire_at: at } = readRow(storage.sql);
  if (at !== null && Date.parse(at) <= nowMs) await deleteExpiredExports(storage, id, config, nowMs);
}

// ── the S3-compatible sink, for the copy outside the account ─────────────────────────────────────

export interface S3CompatibleTarget {
  /** The bucket's URL, path style: `https://<endpoint>/<bucket>`. */
  url: string;
  region: string;
  keyId: string;
  secret: string;
}

const encoder = new TextEncoder();

const hex = (buf: ArrayBuffer): string => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

async function sha256Hex(data: ArrayBuffer | string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? encoder.encode(data) : data));
}

async function hmac(key: BufferSource, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, encoder.encode(data));
}

/** RFC 3986 encoding of one path segment, as SigV4 wants it (`encodeURIComponent` leaves `!'()*`). */
const encodeSegment = (s: string): string =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * AWS Signature Version 4 for one request with no query string: the `Authorization` header over the
 * headers given (each lower-case, `host` and `x-amz-date` among them). Exported for its test against
 * AWS's published example.
 */
export async function signV4(input: {
  method: string;
  path: string;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  service: string;
  keyId: string;
  secret: string;
}): Promise<string> {
  const amzDate = input.headers['x-amz-date']!;
  const day = amzDate.slice(0, 8);
  const names = Object.keys(input.headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), v.trim()]));
  const signedHeaders = names.join(';');
  const canonical = [input.method, input.path, '', ...names.map((n) => `${n}:${lower[n]}`), '', signedHeaders, input.payloadHash].join('\n');
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonical)].join('\n');
  let key = await hmac(encoder.encode(`AWS4${input.secret}`), day);
  for (const part of [input.region, input.service, 'aws4_request']) key = await hmac(key, part);
  const signature = hex(await hmac(key, toSign));
  return `AWS4-HMAC-SHA256 Credential=${input.keyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

/**
 * A sink that `PUT`s each export to an S3-compatible bucket (R2 in another account, or another
 * provider), signed with SigV4. Needs only the right to write objects. `fetchImpl` is the runtime's.
 */
export function s3CompatibleSink(target: S3CompatibleTarget, fetchImpl: typeof fetch = (...a) => fetch(...a), now: () => Date = () => new Date()): ExportSink {
  const base = new URL(target.url.replace(/\/+$/, ''));
  return {
    async put(key, body, meta) {
      const path = `${base.pathname}/${key.split('/').map(encodeSegment).join('/')}`;
      const payloadHash = await sha256Hex(body);
      const amzDate = now().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      // `host` is signed but not sent: the runtime sets it from the URL.
      const sent: Record<string, string> = {
        'content-type': meta.contentType,
        'content-encoding': meta.contentEncoding,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
      };
      const authorization = await signV4({
        method: 'PUT', path, headers: { ...sent, host: base.host }, payloadHash, region: target.region, service: 's3', keyId: target.keyId, secret: target.secret,
      });
      const res = await fetchImpl(`${base.origin}${path}`, { method: 'PUT', headers: { ...sent, authorization }, body });
      if (!res.ok) throw new Error(`the outside copy answered ${res.status}`);
    },
  };
}
