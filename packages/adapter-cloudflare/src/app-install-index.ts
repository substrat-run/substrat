/**
 * K-68 step 3f, part B (owner decision 2026-12-21): an app's installs are listed in an install index of
 * the app's own, one Durable Object per app, which the tenant objects feed when they are written. The
 * fleet's lists of one app's installs, and K-69's count of how far a promote's reconcile has reached
 * them, read the index instead of the directory's copy of every tenant's scopes. The lake keeps the
 * history and serves staff search; there is no D1 index.
 *
 * The feed has the shape of the staff team list's (`directory-object-summary.ts`): a tenant object
 * counts its changes to `scopes` with triggers, a write that changed them makes a projection due, and
 * the object's one alarm sends it, at most once an interval (four minutes, inside D-77's five), so an
 * object at rest is never woken (D-79). A projection is the tenant's whole set of scope rows of one app,
 * sent to that app's index, which replaces the tenant's rows with them. Only an app whose rows changed
 * since the last send is sent (a digest per app), and an app the tenant no longer holds is sent empty
 * once, which the index keeps as a tombstone, so a late older send cannot bring the rows back.
 *
 * The index's table is the directory's own `scopes` table, built from the same DDL, so the reads the
 * directory answers for one app (`listScopesIn`, `PROVISIONED_VERSIONS_SQL`, the scope types held)
 * run on it unchanged.
 *
 * Two switches, both off unless the deployment sets them:
 * - `DIRECTORY_INSTALL_INDEX=on` (with `APP_INSTALL_INDEX` bound): the tenant objects project.
 * - `DIRECTORY_INSTALL_INDEX_READS=on`: the directory reads one app's index beside its copy, in shadow.
 *   While the copy is kept the copy answers every read and the index is compared with it, by counts
 *   only (`diffScopePages` and its two siblings): a late index row cannot hide an install, and a stale
 *   one cannot reach a promote's gates or a walk over the app's installs.
 * - `DIRECTORY_INSTALL_INDEX_READS=index`: the index answers those reads alone and the copy is compared with
 *   it in shadow, the other way round. It needs `DIRECTORY_INSTALL_INTENTS` on, so that the index's rows and
 *   its open intents together hold every install: without it every such read is refused. An index that
 *   cannot be read refuses the read, never the copy answering for it. A read whose caller acts on an
 *   empty or complete answer (the scope types a promote keeps, a promote's reconcile count, a settled
 *   list) is refused, to be tried again, while an install of the app is being added.
 * - `DIRECTORY_INSTALL_INDEX_WALKS=on`: the app delete's refusal and the peer re-evaluation, the two walks
 *   judged in the directory's own transaction, read the index too; the index only adds while the copy is kept.
 */
import { DurableObject } from 'cloudflare:workers';
import { PROVISIONED_VERSIONS_SQL, installsReconciledOf, provisionedVersionsParams, type InstallsReconciled, type ServingPointer } from '@substrat-run/kernel';
import type { Jurisdiction } from '@substrat-run/contracts';
import { directoryObjectSchema, tableOfStatement } from './directory-placement.js';
import { listScopesIn, type ScopeListFilter } from './directory-tenant-scopes.js';
import type { ScopeRow } from './control-plane-do.js';
import { tableExists } from './table-exists.js';
import { runAlarm, setAlarmAfterRunning } from '@substrat-run/kernel/alarm';

// ── switches and addressing ─────────────────────────────────────────────────────────────────────

/** `on` makes the tenant objects project their installs into the apps' indexes. */
export const DIRECTORY_INSTALL_INDEX_SWITCH = 'DIRECTORY_INSTALL_INDEX';
/** `on` makes the directory answer one app's fleet reads from its index. */
export const DIRECTORY_INSTALL_INDEX_READS_SWITCH = 'DIRECTORY_INSTALL_INDEX_READS';
/** The deployment's binding of the index's namespace. */
export const APP_INSTALL_INDEX_BINDING = 'APP_INSTALL_INDEX';

/** An app's index's name in its namespace: one object per app. */
export const appInstallIndexNameOf = (vertical: string): string => `app:${vertical}`;

const isNamespace = (value: unknown): value is DurableObjectNamespace =>
  typeof value === 'object' && value !== null && typeof Reflect.get(value, 'idFromName') === 'function' && typeof Reflect.get(value, 'get') === 'function';

/** The deployment's index namespace, or null where it binds none. */
export function appInstallIndexNamespaceOf(env: unknown): DurableObjectNamespace<AppInstallIndexDO> | null {
  const ns = Reflect.get((env ?? {}) as object, APP_INSTALL_INDEX_BINDING);
  return isNamespace(ns) ? (ns as DurableObjectNamespace<AppInstallIndexDO>) : null;
}

/** One app's index. A stub per call: never held across requests. */
export function appInstallIndexStub(ns: DurableObjectNamespace<AppInstallIndexDO>, vertical: string): DurableObjectStub<AppInstallIndexDO> {
  return ns.get(ns.idFromName(appInstallIndexNameOf(vertical)));
}

const switchOn = (env: unknown, name: string): boolean => Reflect.get((env ?? {}) as object, name) === 'on';

/**
 * `on` makes the two walks over one app's installs that are judged in the directory's own transaction read
 * the app's index too: the app delete's refusal (`installsHeld`) and the peer re-evaluation on a version or
 * serving change (`installTenants`). While the copy is kept, the index only adds: a delete is refused when
 * either side holds an install, or the index holds one being added, or cannot be read; and the index's
 * tenants are re-evaluated beside the copy's. Each difference is logged as counts. A delete closes the index
 * to new installs before it reads it (`closeForDelete`); that refuses an install only where installs are
 * registered, so the guarantee that every install is counted or refused needs `DIRECTORY_INSTALL_INTENTS`
 * (with the feed) on too. With this switch on and intents off, the close refuses nothing and the copy,
 * read in the deleting unit, is what holds.
 */
export const DIRECTORY_INSTALL_INDEX_WALKS_SWITCH = 'DIRECTORY_INSTALL_INDEX_WALKS';

/** How the directory reads one app's installs: `shadow` (`on`, the copy answers) or `index` (the index answers alone). */
export type InstallIndexReadsMode = 'shadow' | 'index';

/** The value of `DIRECTORY_INSTALL_INDEX_READS` as a mode; null when it is off (unset or any other value). */
export function installIndexReadsModeOf(env: unknown): InstallIndexReadsMode | null {
  const value = Reflect.get((env ?? {}) as object, DIRECTORY_INSTALL_INDEX_READS_SWITCH);
  return value === 'on' ? 'shadow' : value === 'index' ? 'index' : null;
}

/** Whether the directory reads one app's fleet from its index, in either mode: the switch set, and the namespace bound. */
export function installIndexReadsOf(env: unknown): DurableObjectNamespace<AppInstallIndexDO> | null {
  return installIndexReadsModeOf(env) ? appInstallIndexNamespaceOf(env) : null;
}

/**
 * Whether the app delete and the peer re-evaluation read the index (`DIRECTORY_INSTALL_INDEX_WALKS`). Switched
 * on with no namespace bound, the delete is refused as one whose index cannot be read is: never decided on the
 * copy alone once the switch says the index is asked.
 */
export function installIndexWalksOn(env: unknown): boolean {
  return switchOn(env, DIRECTORY_INSTALL_INDEX_WALKS_SWITCH);
}

// ── what a tenant object sends ──────────────────────────────────────────────────────────────────

/** One tenant's whole set of scope rows of one app, as its object sends it. */
export interface TenantInstalls {
  tenantId: string;
  vertical: string;
  /** Above every version this object sent the app, even after its storage was rewound. */
  version: number;
  /** When the rows were read in the tenant's object. */
  asOf: string;
  /** Every row of the tenant's `scopes` with this `vertical`, reaped ones included. Empty: none any more. */
  scopes: Record<string, unknown>[];
}

// ── the index ───────────────────────────────────────────────────────────────────────────────────

/** The index's own tables. `scopes` is the directory's. */
const INDEX_SELF_TABLE = '_substrat_install_index_self';
const INDEX_TENANTS_TABLE = '_substrat_install_index_tenants';

const INDEX_OWN_DDL = [
  `CREATE TABLE IF NOT EXISTS ${INDEX_SELF_TABLE} (
    id       INTEGER PRIMARY KEY CHECK (id = 1),
    vertical TEXT NOT NULL,
    bound_at TEXT NOT NULL
  )`,
  // One row per tenant that ever sent: the version that holds, and when its rows were true. A tenant
  // with no installs left keeps its row (installs 0), so an older send is still refused.
  `CREATE TABLE IF NOT EXISTS ${INDEX_TENANTS_TABLE} (
    tenant_id  TEXT PRIMARY KEY,
    version    INTEGER NOT NULL,
    as_of      TEXT NOT NULL,
    installs   INTEGER NOT NULL,
    applied_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS _substrat_install_index_scopes_tenant ON scopes (tenant_id)',
];

/**
 * The directory's `scopes` table, as a tenant object builds it: its `CREATE` and the columns ALTERed in
 * after, and nothing else of the directory's (its indexes and its K-70 triggers name other tables).
 */
function scopesTableSchema(): ({ exec: string } | { addColumn: readonly [string, string] })[] {
  return directoryObjectSchema('tenant').filter((step) =>
    'exec' in step
      ? /^\s*CREATE\s+TABLE/i.test(step.exec) && tableOfStatement(step.exec) === 'scopes'
      : step.addColumn[0] === 'scopes',
  );
}

function addColumn(sql: SqlStorage, table: string, column: string): void {
  try {
    sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`);
  } catch (err) {
    if (!/duplicate column name/i.test((err as Error).message)) throw err;
  }
}

/** Build the index's tables. Every statement is `IF NOT EXISTS` and every column tolerated. */
export function ensureInstallIndexSchema(sql: SqlStorage): void {
  for (const step of scopesTableSchema()) {
    if ('exec' in step) sql.exec(step.exec);
    else addColumn(sql, step.addColumn[0], step.addColumn[1]);
  }
  for (const stmt of INDEX_OWN_DDL) sql.exec(stmt);
}

/** The columns of a table, in order (`columnNames` of an empty read: DO SQLite restricts PRAGMA). */
const columnsOf = (sql: SqlStorage, table: string): string[] => sql.exec(`SELECT * FROM ${table} LIMIT 0`).columnNames;

const quoteId = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/**
 * Take one tenant's installs of this index's app, replacing the rows it held for the tenant. An older
 * or repeated version changes nothing. Refused: a send for another app, or carrying a row of another
 * tenant or app. A column the index does not know is left out (a tenant object of a later deploy);
 * one it knows and the row lacks takes its default.
 */
export function applyTenantInstallsIn(sql: SqlStorage, input: TenantInstalls, nowMs: number): { applied: boolean } {
  const [self] = sql.exec(`SELECT vertical FROM ${INDEX_SELF_TABLE} WHERE id = 1`).toArray() as { vertical: string }[];
  if (self && self.vertical !== input.vertical) throw new Error(`install index of '${self.vertical}' refuses a send for '${input.vertical}'`);
  for (const row of input.scopes) {
    if (row.tenant_id !== input.tenantId || row.vertical !== input.vertical) {
      throw new Error(`install index refuses a row of another tenant or app (scope ${String(row.scope_id)})`);
    }
  }
  const now = new Date(nowMs).toISOString();
  if (!self) sql.exec(`INSERT INTO ${INDEX_SELF_TABLE} (id, vertical, bound_at) VALUES (1, ?, ?)`, input.vertical, now);
  const [held] = sql.exec(`SELECT version FROM ${INDEX_TENANTS_TABLE} WHERE tenant_id = ?`, input.tenantId).toArray() as { version: number }[];
  if (held && held.version >= input.version) return { applied: false };

  sql.exec('DELETE FROM scopes WHERE tenant_id = ?', input.tenantId);
  const known = new Set(columnsOf(sql, 'scopes'));
  for (const row of input.scopes) {
    const cols = Object.keys(row).filter((c) => known.has(c));
    sql.exec(
      `INSERT INTO scopes (${cols.map(quoteId).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      ...cols.map((c) => row[c] as SqlStorageValue),
    );
  }
  sql.exec(
    `INSERT INTO ${INDEX_TENANTS_TABLE} (tenant_id, version, as_of, installs, applied_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id) DO UPDATE SET version = excluded.version, as_of = excluded.as_of, installs = excluded.installs, applied_at = excluded.applied_at`,
    input.tenantId, input.version, input.asOf, input.scopes.length, now,
  );
  settleInstallIntentsIn(sql, input.tenantId, input.scopes.map((r) => String(r.scope_id)), input.asOf);
  return { applied: true };
}

// ── intents: an install registered before its row commits ───────────────────────────────────────

/**
 * Option A of the 2026-12-21 decision's follow-up: an install is registered in its app's index BEFORE
 * the scope row that adds it to the app commits (a provision naming the app, or a move onto it from
 * another app or none), so the index's rows and open intents together hold every install, whatever the
 * feed's lag. An intent is never a row: no read of the index lists it as an install.
 *
 * An intent is settled, and removed, three ways:
 * - by the writer, at once, when its write was refused (a `SubstratError`) or answered `false`: nothing
 *   was committed;
 * - by a projection of its tenant, read at or after the intent's registration, that holds the scope (the
 *   row arrived);
 * - by the directory's answer, once `settle_after` has passed, that the scope is not the app's where the
 *   tenant's rows are true (its object once cut over, the copy before): the write never committed (a stop
 *   between the intent and the row), or committed and left the app since. The index's alarm asks for it
 *   (`installIntentTruth`), so an intent left by a stop is settled even for a tenant that writes nothing
 *   more. A projection lacking the scope settles nothing: for a tenant not cut over its rows are the
 *   mirror's, which can be behind (the first of the two conditions docs/target-architecture.md set).
 *
 * Behind `DIRECTORY_INSTALL_INTENTS=on`, which needs the feed (`DIRECTORY_INSTALL_INDEX=on`) to settle;
 * off unless a deployment sets both. Its table is created by the first registration, so an index whose
 * switch was never on holds no new table.
 */
export const DIRECTORY_INSTALL_INTENTS_SWITCH = 'DIRECTORY_INSTALL_INTENTS';

/** The index's intents. Created by the first registration. */
export const INSTALL_INTENTS_TABLE = '_substrat_install_index_intents';

/**
 * How long after its registration an intent waits before a projection lacking its scope settles it. Far
 * above the one RPC between the intent and the row's commit (`scopeStep`), so a write still in flight is
 * never taken for one that stopped.
 */
export const INSTALL_INTENT_LEASE_MS = 10 * 60_000;
/** Between two asks of a tenant object for an overdue intent's projection; doubled per ask, up to the lease. */
const INTENT_ASK_RETRY_MS = 60_000;
/** Tenants asked per alarm: the alarm is bounded, and runs again while any intent is overdue. */
const INTENT_ASKS_PER_ALARM = 25;

const INTENT_DDL = [
  `CREATE TABLE IF NOT EXISTS ${INSTALL_INTENTS_TABLE} (
    intent_id     TEXT PRIMARY KEY,
    tenant_id     TEXT NOT NULL,
    scope_id      TEXT NOT NULL,
    registered_at TEXT NOT NULL,
    settle_after  TEXT NOT NULL,
    asks          INTEGER NOT NULL DEFAULT 0,
    asked_at      TEXT,
    last_outcome  TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS ${INSTALL_INTENTS_TABLE}_tenant ON ${INSTALL_INTENTS_TABLE} (tenant_id, scope_id)`,
  `CREATE INDEX IF NOT EXISTS ${INSTALL_INTENTS_TABLE}_settle ON ${INSTALL_INTENTS_TABLE} (settle_after)`,
];

const hasIntents = (sql: SqlStorage): boolean => tableExists(sql, INSTALL_INTENTS_TABLE);

/** What a registration names: one install about to enter this index's app. */
export interface InstallIntent {
  intentId: string;
  tenantId: string;
  scopeId: string;
  vertical: string;
}

/** Register an install before its row commits. Refused for another app, as a send is. */
export function registerInstallIntentIn(sql: SqlStorage, intent: InstallIntent, nowMs: number): { settleAfter: string } {
  const [self] = sql.exec(`SELECT vertical FROM ${INDEX_SELF_TABLE} WHERE id = 1`).toArray() as { vertical: string }[];
  if (self && self.vertical !== intent.vertical) throw new Error(`install index of '${self.vertical}' refuses an intent for '${intent.vertical}'`);
  const closed = liveClosureIn(sql, nowMs);
  if (closed) throw new Error(`${INSTALL_INDEX_CLOSED}: app '${intent.vertical}' is being deleted (until ${closed.closedUntil})`);
  for (const stmt of INTENT_DDL) sql.exec(stmt);
  const now = new Date(nowMs).toISOString();
  if (!self) sql.exec(`INSERT INTO ${INDEX_SELF_TABLE} (id, vertical, bound_at) VALUES (1, ?, ?)`, intent.vertical, now);
  const settleAfter = new Date(nowMs + INSTALL_INTENT_LEASE_MS).toISOString();
  sql.exec(
    `INSERT OR IGNORE INTO ${INSTALL_INTENTS_TABLE} (intent_id, tenant_id, scope_id, registered_at, settle_after) VALUES (?, ?, ?, ?, ?)`,
    intent.intentId, intent.tenantId, intent.scopeId, now, settleAfter,
  );
  return { settleAfter };
}

/** The writer's settle: its write was refused, so its intent names nothing. Only that intent goes. */
export function abandonInstallIntentIn(sql: SqlStorage, intentId: string): { removed: boolean } {
  if (!hasIntents(sql)) return { removed: false };
  return { removed: sql.exec(`DELETE FROM ${INSTALL_INTENTS_TABLE} WHERE intent_id = ?`, intentId).rowsWritten > 0 };
}

/**
 * A projection of `tenantId`, its rows read at `asOf`, settles that tenant's intents whose scope it holds,
 * registered by then: the row is now among the index's own. Rows read before an intent was registered say
 * nothing of the write behind it (the scope may since have left the app and be coming back), so they
 * settle none.
 *
 * A projection never settles an intent by LACKING its scope. For a tenant not cut over its rows are the
 * mirror's, which can be any time behind (or rewound with its object), so a lack in them is no evidence
 * that the write never committed: that is the first condition docs/target-architecture.md sets. An intent
 * is settled by absence only on the directory's answer (`settleAbsentIntentsIn`), which reads the tenant's
 * rows where they are true.
 */
export function settleInstallIntentsIn(sql: SqlStorage, tenantId: string, scopeIds: readonly string[], asOf: string): number {
  if (!hasIntents(sql)) return 0;
  return sql.exec(
    `DELETE FROM ${INSTALL_INTENTS_TABLE} WHERE tenant_id = ? AND scope_id IN (SELECT value FROM json_each(?)) AND registered_at <= ?`,
    tenantId, JSON.stringify(scopeIds), asOf,
  ).rowsWritten;
}

/**
 * The directory's answer for an overdue tenant (`IntentSettleAsk`): of the scopes asked, `absent` are not
 * the app's where the tenant's rows are true (its object once cut over, the directory's copy before). Settles
 * those intents that were already past `settle_after` at `cutoff`, the moment the index asked, so an intent
 * registered or still in its lease while the answer travelled is never taken for a stop.
 */
export function settleAbsentIntentsIn(sql: SqlStorage, tenantId: string, absent: readonly string[], cutoff: string): number {
  if (!hasIntents(sql) || absent.length === 0) return 0;
  return sql.exec(
    `DELETE FROM ${INSTALL_INTENTS_TABLE} WHERE tenant_id = ? AND scope_id IN (SELECT value FROM json_each(?)) AND settle_after <= ?`,
    tenantId, JSON.stringify(absent), cutoff,
  ).rowsWritten;
}

/** The scopes of one tenant's intents past `settle_after` at `nowMs`: what the alarm asks the directory about. */
export function overdueIntentScopesIn(sql: SqlStorage, tenantId: string, nowMs: number): string[] {
  if (!hasIntents(sql)) return [];
  return (sql.exec(
    `SELECT DISTINCT scope_id FROM ${INSTALL_INTENTS_TABLE} WHERE tenant_id = ? AND settle_after <= ? ORDER BY scope_id LIMIT 100`,
    tenantId, new Date(nowMs).toISOString(),
  ).toArray() as { scope_id: string }[]).map((r) => r.scope_id);
}

// ── the delete's close: no new install while an app delete reads its index ────────────────────────

/**
 * An app's delete closes its index to new installs before it reads it (`closeForDelete`), in one unit with
 * that read, so an install is either registered before the close, and counted, or refused after it: never
 * registered between the read and the delete. A close is a lease, not a flag: one row per close, keyed by the
 * delete's `closure_id`, each with its own `closed_until`, and the index is closed while any row is live. The
 * directory lifts its own row when its delete ends, whatever the outcome (`reopenAfterDelete`), and a row
 * whose delete never ends lapses. Since each row holds on its own, one delete's reopen never lifts another's
 * close, and a late close of an earlier attempt neither replaces nor shortens a newer one.
 *
 * The lease is the directory's to set (`closeForDelete(closureId, leaseMs)`): the directory also judges its
 * own delete against it, timed on its own clock from before it sent the close, and refuses a delete whose
 * close answered too late (`ControlPlaneDO.installCloseLeaseMs`). The table is created by the first close.
 *
 * Refusing installs needs them to be registered: it holds only where `DIRECTORY_INSTALL_INTENTS` is on too.
 */
export const INSTALL_CLOSURES_TABLE = '_substrat_install_index_closures';

/** A delete's close, in production: far above the one directory unit between the close and the delete. */
export const INSTALL_CLOSE_LEASE_MS = 60_000;
/** The longest close the index takes, whatever it is asked: a close can never stick. */
const INSTALL_CLOSE_LEASE_MAX_MS = 5 * 60_000;

/** The words an install refused by a close carries across the RPC hop; the directory answers them readably. */
export const INSTALL_INDEX_CLOSED = 'install index closed for a delete';

const CLOSURES_DDL = `CREATE TABLE IF NOT EXISTS ${INSTALL_CLOSURES_TABLE} (
  closure_id   TEXT PRIMARY KEY,
  closed_at    TEXT NOT NULL,
  closed_until TEXT NOT NULL
)`;

const hasClosures = (sql: SqlStorage): boolean => tableExists(sql, INSTALL_CLOSURES_TABLE);

/** Until when the index is closed (the latest live row's `closed_until`), or null: no live row. */
export function liveClosureIn(sql: SqlStorage, nowMs: number): { closedUntil: string } | null {
  if (!hasClosures(sql)) return null;
  const { until } = sql.exec(`SELECT MAX(closed_until) AS until FROM ${INSTALL_CLOSURES_TABLE} WHERE closed_until > ?`, new Date(nowMs).toISOString())
    .one() as { until: string | null };
  return until === null ? null : { closedUntil: until };
}

/**
 * Close the index for one delete and read what it holds, in one unit. Adds (or renews) this delete's own row;
 * every other row stays as it is. Lapsed rows are dropped on the way.
 */
export function closeForDeleteIn(sql: SqlStorage, closureId: string, leaseMs: number, nowMs: number): InstallsHeld & { closedUntil: string } {
  if (!Number.isFinite(leaseMs) || leaseMs <= 0) throw new Error(`a delete's close needs a positive lease, not ${leaseMs}`);
  sql.exec(CLOSURES_DDL);
  const now = new Date(nowMs).toISOString();
  sql.exec(`DELETE FROM ${INSTALL_CLOSURES_TABLE} WHERE closed_until <= ?`, now);
  const closedUntil = new Date(nowMs + Math.min(leaseMs, INSTALL_CLOSE_LEASE_MAX_MS)).toISOString();
  sql.exec(
    `INSERT INTO ${INSTALL_CLOSURES_TABLE} (closure_id, closed_at, closed_until) VALUES (?, ?, ?)
     ON CONFLICT (closure_id) DO UPDATE SET closed_at = excluded.closed_at, closed_until = excluded.closed_until`,
    closureId, now, closedUntil,
  );
  return { ...installsHeldIn(sql), closedUntil };
}

/** Lift one delete's own close; every other close stays. */
export function reopenAfterDeleteIn(sql: SqlStorage, closureId: string): { reopened: boolean } {
  if (!hasClosures(sql)) return { reopened: false };
  return { reopened: sql.exec(`DELETE FROM ${INSTALL_CLOSURES_TABLE} WHERE closure_id = ?`, closureId).rowsWritten > 0 };
}

/** What an index holds of intents. */
export interface InstallIntentStatus {
  open: number;
  /** Past `settle_after`, waiting for their tenant's projection. */
  overdue: number;
  oldestRegisteredAt: string | null;
  /** The last answer a tenant object gave for an overdue intent, where it was not `due`. */
  lastOutcome: string | null;
}

export function installIntentStatusIn(sql: SqlStorage, nowMs: number): InstallIntentStatus {
  if (!hasIntents(sql)) return { open: 0, overdue: 0, oldestRegisteredAt: null, lastOutcome: null };
  const r = sql.exec(
    `SELECT COUNT(*) AS open, COUNT(*) FILTER (WHERE settle_after <= ?) AS overdue, MIN(registered_at) AS oldest,
       (SELECT last_outcome FROM ${INSTALL_INTENTS_TABLE} WHERE last_outcome IS NOT NULL ORDER BY asked_at DESC LIMIT 1) AS outcome
     FROM ${INSTALL_INTENTS_TABLE}`,
    new Date(nowMs).toISOString(),
  ).one() as { open: number; overdue: number; oldest: string | null; outcome: string | null };
  return { open: Number(r.open), overdue: Number(r.overdue), oldestRegisteredAt: r.oldest, lastOutcome: r.outcome };
}

/**
 * The tenants whose overdue intents are due an ask now: past `settle_after`, and not asked within the
 * retry (doubled per ask, up to the lease). At most `INTENT_ASKS_PER_ALARM`.
 */
export function overdueIntentTenantsIn(sql: SqlStorage, nowMs: number): string[] {
  if (!hasIntents(sql)) return [];
  const rows = sql.exec(
    `SELECT tenant_id, MAX(asks) AS asks, MAX(asked_at) AS asked_at FROM ${INSTALL_INTENTS_TABLE}
     WHERE settle_after <= ? GROUP BY tenant_id ORDER BY MIN(settle_after)`,
    new Date(nowMs).toISOString(),
  ).toArray() as { tenant_id: string; asks: number; asked_at: string | null }[];
  return rows
    .filter((r) => r.asked_at === null || Date.parse(r.asked_at) + Math.min(INTENT_ASK_RETRY_MS * 2 ** Math.max(0, Number(r.asks) - 1), INSTALL_INTENT_LEASE_MS) <= nowMs)
    .slice(0, INTENT_ASKS_PER_ALARM)
    .map((r) => r.tenant_id);
}

/** Record an ask's answer on a tenant's overdue intents. */
export function recordIntentAskIn(sql: SqlStorage, tenantId: string, outcome: string, nowMs: number): void {
  const now = new Date(nowMs).toISOString();
  sql.exec(
    `UPDATE ${INSTALL_INTENTS_TABLE} SET asks = asks + 1, asked_at = ?, last_outcome = ? WHERE tenant_id = ? AND settle_after <= ?`,
    now, outcome.slice(0, 300), tenantId, now,
  );
}

/** When the index's alarm should next run for its intents, or null when none is open. */
export function nextIntentAlarmIn(sql: SqlStorage, nowMs: number): number | null {
  if (!hasIntents(sql)) return null;
  const { next } = sql.exec(`SELECT MIN(settle_after) AS next FROM ${INSTALL_INTENTS_TABLE}`).one() as { next: string | null };
  if (next === null) return null;
  return Math.max(Date.parse(next), nowMs + (Date.parse(next) <= nowMs ? INTENT_ASK_RETRY_MS : 0));
}

/**
 * The directory's answer about one tenant's overdue intents: which of the scopes asked are not the app's
 * where the tenant's rows are true, and how the ask to its object to send the app again went (`due`, `off`,
 * `not-projecting`, `failed: …`), which brings the rows of the ones that are.
 */
export interface IntentTruth {
  absent: string[];
  outcome: string;
}

/** Ask the directory about one tenant's overdue intents (`ControlPlaneDO.installIntentTruth`). */
export type IntentSettleAsk = (tenantId: string, vertical: string, scopeIds: readonly string[]) => Promise<IntentTruth>;

/** The deployment's ask, through the directory's namespace (the singleton `control-plane`); null where none is bound. */
export function intentSettleAskOf(env: unknown): IntentSettleAsk | null {
  const directory = Reflect.get((env ?? {}) as object, 'CONTROL_PLANE');
  if (!isNamespace(directory)) return null;
  return async (tenantId, vertical, scopeIds) => {
    const ns = directory as DurableObjectNamespace;
    const stub = ns.get(ns.idFromName('control-plane')) as unknown as {
      installIntentTruth(tenantId: string, vertical: string, scopeIds: readonly string[]): Promise<IntentTruth>;
    };
    return stub.installIntentTruth(tenantId, vertical, scopeIds);
  };
}

/**
 * Whether the directory registers intents: the switch on and the feed on. Whether the index is bound is
 * not asked here: switched on and not bound, a write that would add an install is refused, as one whose
 * index cannot be reached is, rather than committed with no intent.
 */
export function installIntentsOn(env: unknown): boolean {
  return switchOn(env, DIRECTORY_INSTALL_INTENTS_SWITCH) && switchOn(env, DIRECTORY_INSTALL_INDEX_SWITCH);
}

/** One tenant the index has heard from. */
export interface InstallIndexTenant {
  tenantId: string;
  version: number;
  /** When the tenant's rows here were true in its object. */
  asOf: string;
  installs: number;
}

/** What an index holds: its app, how many tenants and rows, and the oldest tenant's rows' time. */
export interface InstallIndexStatus {
  vertical: string | null;
  tenants: number;
  installs: number;
  /** The oldest `asOf` among tenants with installs: every row here was true at least then. */
  oldestAsOf: string | null;
}

export function installIndexStatusIn(sql: SqlStorage): InstallIndexStatus {
  const [self] = sql.exec(`SELECT vertical FROM ${INDEX_SELF_TABLE} WHERE id = 1`).toArray() as { vertical: string }[];
  const t = sql.exec(`SELECT COUNT(*) AS tenants, MIN(CASE WHEN installs > 0 THEN as_of END) AS oldest FROM ${INDEX_TENANTS_TABLE}`).one() as { tenants: number; oldest: string | null };
  const { installs } = sql.exec('SELECT COUNT(*) AS installs FROM scopes').one() as { installs: number };
  return { vertical: self?.vertical ?? null, tenants: Number(t.tenants), installs: Number(installs), oldestAsOf: t.oldest };
}

/**
 * One app's installs, one per tenant object (K-68 step 3f, part B). Its rows are what the tenant
 * objects sent; it decides nothing and wakes nothing.
 */
export class AppInstallIndexDO extends DurableObject {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.sql = ctx.storage.sql;
    this.settleAsk = intentSettleAskOf(env);
    ctx.storage.transactionSync(() => ensureInstallIndexSchema(this.sql));
  }

  /** Take one tenant's installs (`applyTenantInstallsIn`), settling that tenant's intents with them. */
  applyTenantInstalls(input: TenantInstalls): { applied: boolean } {
    return this.ctx.storage.transactionSync(() => applyTenantInstallsIn(this.sql, input, Date.now()));
  }

  /** Asks a tenant object to send this app's rows again; set from the deployment, replaced in tests. */
  private settleAsk: IntentSettleAsk | null;

  /** Register an install before its row commits (`registerInstallIntentIn`), and arm the alarm that settles it. */
  async registerInstallIntent(intent: InstallIntent): Promise<{ settleAfter: string }> {
    const out = this.ctx.storage.transactionSync(() => registerInstallIntentIn(this.sql, intent, Date.now()));
    await this.armIntentAlarm();
    return out;
  }

  /** The writer's settle of a refused write (`abandonInstallIntentIn`). */
  abandonInstallIntent(intentId: string): { removed: boolean } {
    return this.ctx.storage.transactionSync(() => abandonInstallIntentIn(this.sql, intentId));
  }

  intentStatus(): InstallIntentStatus {
    return installIntentStatusIn(this.sql, Date.now());
  }

  private async armIntentAlarm(): Promise<void> {
    const next = nextIntentAlarmIn(this.sql, Date.now());
    if (next === null) return;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > next) await setAlarmAfterRunning(this.ctx.storage, next);
  }

  /**
   * The index's own alarm (K-69: work in the object that owns it): for each tenant with an overdue intent,
   * ask the directory which of those scopes are not the app's where the tenant's rows are true, and settle
   * those (`settleAbsentIntentsIn`); the directory also asks the tenant object to send the app again, whose
   * rows settle the rest by their presence. The answer is recorded on the intents left open, read in
   * `intentStatus`, and asked again after a backoff. Never throws.
   */
  /** The handler's sets know the time it runs for (`runAlarm`): a next alarm is always later than it. */
  async alarm(info?: AlarmInvocationInfo): Promise<void> {
    await runAlarm(this.ctx.storage, info, () => this.#alarm());
  }

  async #alarm(): Promise<void> {
    const [self] = this.sql.exec(`SELECT vertical FROM ${INDEX_SELF_TABLE} WHERE id = 1`).toArray() as { vertical: string }[];
    const ask = this.settleAsk;
    if (self && ask) {
      const nowMs = Date.now();
      const cutoff = new Date(nowMs).toISOString();
      for (const tenantId of overdueIntentTenantsIn(this.sql, nowMs)) {
        const scopeIds = overdueIntentScopesIn(this.sql, tenantId, nowMs);
        let outcome: string;
        let absent: readonly string[] = [];
        try {
          const truth = await ask(tenantId, self.vertical, scopeIds);
          absent = truth.absent;
          const held = scopeIds.length - absent.length;
          outcome = held > 0 ? `held: ${held} install(s) the directory holds, awaiting their rows; ${truth.outcome}` : truth.outcome;
        } catch (err) {
          outcome = `failed: ${err instanceof Error ? err.message : String(err)}`;
        }
        this.ctx.storage.transactionSync(() => {
          settleAbsentIntentsIn(this.sql, tenantId, absent, cutoff);
          recordIntentAskIn(this.sql, tenantId, outcome, Date.now());
        });
      }
    }
    const next = nextIntentAlarmIn(this.sql, Date.now());
    if (next !== null) await setAlarmAfterRunning(this.ctx.storage, next);
  }

  /**
   * Several installs registered at once, before a write that may add them without an intent of its own: a
   * rewind or restore of a tenant's object, whose resend can lack installs the directory holds (the second
   * condition docs/target-architecture.md sets). Each settles as any intent does.
   */
  async registerInstallIntents(intents: readonly InstallIntent[]): Promise<{ registered: number }> {
    this.ctx.storage.transactionSync(() => {
      for (const intent of intents) registerInstallIntentIn(this.sql, intent, Date.now());
    });
    await this.armIntentAlarm();
    return { registered: intents.length };
  }

  /**
   * What the app delete's refusal reads (`ControlPlaneDO.deleteVertical`), on the copy's rule: installs not
   * reaped, split as live and archived, and the installs being added (open intents).
   */
  installsHeld(): InstallsHeld {
    return installsHeldIn(this.sql);
  }

  /** A delete's close and read, in one unit (`closeForDeleteIn`), for the lease the directory sets. */
  closeForDelete(closureId: string, leaseMs: number): InstallsHeld & { closedUntil: string } {
    return this.ctx.storage.transactionSync(() => closeForDeleteIn(this.sql, closureId, leaseMs, Date.now()));
  }

  /** A delete's reopen of its own close (`reopenAfterDeleteIn`). */
  reopenAfterDelete(closureId: string): { reopened: boolean } {
    return this.ctx.storage.transactionSync(() => reopenAfterDeleteIn(this.sql, closureId));
  }

  /** The tenants the peer re-evaluation walks: those with an active install here, or one being added. */
  installTenants(): string[] {
    return installTenantsIn(this.sql);
  }

  /** `listScopes` for this app, paged and filtered as the directory pages it. */
  listScopes(filter: ScopeListFilter): ScopeRow[] {
    return listScopesIn(this.sql, filter);
  }

  /** `PROVISIONED_VERSIONS_SQL` over this app's installs: K-69's count of a promote's reconcile. */
  provisionedVersionsOf(vertical: string, serving: ServingPointer | null, ownerTenant: string | null): InstallsReconciled[] {
    return installsReconciledOf(this.sql.exec(PROVISIONED_VERSIONS_SQL, ...provisionedVersionsParams(vertical, serving, ownerTenant)).toArray());
  }

  /** The scope types other than `home` this app's live installs hold (`ControlPlaneDO.scopeTypesHeldBy`). */
  scopeTypesHeldBy(vertical: string, servingRef?: string): string[] {
    return scopeTypesHeldIn(this.sql, vertical, servingRef);
  }

  /** A page of this app's rows by scope id, for the comparison with the directory's copy. */
  scopesBetween(after: string | null, through: string | null, limit: number): Record<string, unknown>[] {
    return scopesBetweenIn(this.sql, null, after, through, limit);
  }

  /** The tenants the index has heard from, by id. */
  tenants(ids: readonly string[]): InstallIndexTenant[] {
    if (ids.length === 0) return [];
    return (this.sql
      .exec(`SELECT tenant_id, version, as_of, installs FROM ${INDEX_TENANTS_TABLE} WHERE tenant_id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids.slice(0, 500)))
      .toArray() as { tenant_id: string; version: number; as_of: string; installs: number }[])
      .map((r) => ({ tenantId: r.tenant_id, version: Number(r.version), asOf: r.as_of, installs: Number(r.installs) }));
  }

  status(): InstallIndexStatus {
    return installIndexStatusIn(this.sql);
  }

  /**
   * The three reads the directory answers from the index alone (`DIRECTORY_INSTALL_INDEX_READS=index`), each with
   * the installs being added counted in the same synchronous read, so no intent lands between the two.
   */
  listScopesHeld(filter: ScopeListFilter): HeldRead<ScopeRow[]> {
    return { value: listScopesIn(this.sql, filter), adding: installsHeldIn(this.sql).adding };
  }

  scopeTypesHeld(vertical: string, servingRef?: string): HeldRead<string[]> {
    return { value: scopeTypesHeldIn(this.sql, vertical, servingRef), adding: installsHeldIn(this.sql).adding };
  }

  provisionedVersionsHeld(vertical: string, serving: ServingPointer | null, ownerTenant: string | null): HeldRead<InstallsReconciled[]> {
    return {
      value: installsReconciledOf(this.sql.exec(PROVISIONED_VERSIONS_SQL, ...provisionedVersionsParams(vertical, serving, ownerTenant)).toArray()),
      adding: installsHeldIn(this.sql).adding,
    };
  }

  /**
   * The mark a walk in pages compares before its first page and after its last (`HostAdmin.appInstallsMark`): the
   * sum of every tenant's applied version, which rises with each send that changes the tenant's rows here (and an
   * intent settles into an install only by such a send), and the installs being added. A tenant's version only
   * rises, and its row is kept when it has no installs left, so the sum never comes back to an earlier value.
   */
  installsMark(): string {
    const { sum } = this.sql.exec(`SELECT COALESCE(SUM(version), 0) AS sum FROM ${INDEX_TENANTS_TABLE}`).one() as { sum: number };
    return `${sum}:${installsHeldIn(this.sql).adding}`;
  }

  /** A page of scopes and the index's status from one synchronous read, so the status dates exactly those rows. */
  listScopesWithStatus(filter: ScopeListFilter): { rows: ScopeRow[]; status: InstallIndexStatus } {
    return { rows: listScopesIn(this.sql, filter), status: installIndexStatusIn(this.sql) };
  }
}

/** One read of the index and the installs being added at the time of it (open intents). */
export interface HeldRead<T> {
  value: T;
  adding: number;
}

/** What an app's installs are, for its delete's refusal: the copy's split (`countScopesForVertical`) and the intents. */
export interface InstallsHeld {
  live: number;
  archived: number;
  /** Open intents: installs registered and not yet a row here, or not yet settled. */
  adding: number;
}

export function installsHeldIn(sql: SqlStorage): InstallsHeld {
  const r = sql.exec(
    `SELECT COUNT(*) FILTER (WHERE status NOT IN ('archived', 'reaped')) AS live, COUNT(*) FILTER (WHERE status = 'archived') AS archived FROM scopes`,
  ).one() as { live: number; archived: number };
  const adding = hasIntents(sql) ? Number((sql.exec(`SELECT COUNT(*) AS n FROM ${INSTALL_INTENTS_TABLE}`).one() as { n: number }).n) : 0;
  return { live: Number(r.live), archived: Number(r.archived), adding };
}

/** The tenants with an active install of the app here, or an install being added, by id. */
export function installTenantsIn(sql: SqlStorage): string[] {
  const intents = hasIntents(sql) ? ` UNION SELECT tenant_id FROM ${INSTALL_INTENTS_TABLE}` : '';
  return (sql.exec(`SELECT tenant_id FROM scopes WHERE status = 'active'${intents} ORDER BY tenant_id`).toArray() as { tenant_id: string }[])
    .map((r) => r.tenant_id);
}

/** The scope types held: the one statement the directory and the index both run. */
export function scopeTypesHeldIn(sql: SqlStorage, vertical: string, servingRef?: string): string[] {
  const onScript = servingRef === undefined ? '' : ' AND serving_ref = ?';
  return sql
    .exec(
      `SELECT DISTINCT scope_type FROM scopes WHERE vertical = ?${onScript} AND scope_type IS NOT NULL AND status <> 'reaped' ORDER BY scope_type`,
      ...(servingRef === undefined ? [vertical] : [vertical, servingRef]),
    )
    .toArray()
    .map((r) => String((r as { scope_type: string }).scope_type));
}

/** Rows by scope id in `(after, through]`, at most `limit`; `vertical` null reads every row (the index holds one app). */
export function scopesBetweenIn(
  sql: SqlStorage,
  vertical: string | null,
  after: string | null,
  through: string | null,
  limit: number,
): Record<string, unknown>[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (vertical !== null) {
    where.push('vertical = ?');
    params.push(vertical);
  }
  if (after !== null) {
    where.push('scope_id > ?');
    params.push(after);
  }
  if (through !== null) {
    where.push('scope_id <= ?');
    params.push(through);
  }
  params.push(limit);
  return sql.exec(`SELECT * FROM scopes${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY scope_id LIMIT ?`, ...params).toArray() as Record<string, unknown>[];
}

// ── the reads, while the copy is kept ───────────────────────────────────────────────────────────

/**
 * While the copy is kept it answers every read of one app's installs, and the index is read beside it
 * in shadow, compared by counts only. Neither direction of a union holds: the index is fed up to an
 * interval late (never, for a tenant at rest until the backfill asks it), so alone it can lack an
 * install; and a row it holds stale (an install moved to another version or script, suspended,
 * removed, or a fork the copy hard-deleted) would reach a promote's gates and the walks that write,
 * since the copy's filter cannot drop a row it does not return. The copy is what answered before the
 * index existed, so it hides nothing and shows nothing stale. `copyOnly` and `indexOnly` count what
 * one held and the other did not.
 */
export interface InstallReadDiff {
  copyOnly: number;
  indexOnly: number;
}

/**
 * Two pages of one keyset read (`listScopesIn`, same filter, cursor, order and limit), one from each
 * side, compared by scope id. A side counts as lacking a row only inside the range its own page
 * covered (everything after the cursor when the page was not full).
 */
export function diffScopePages<R extends { scope_id: string }>(
  copy: readonly R[],
  index: readonly R[],
  page: { limit?: number; order?: 'asc' | 'desc' },
): InstallReadDiff {
  const desc = page.order === 'desc';
  const before = (a: string, b: string) => (desc ? a > b : a < b);
  const reach = (rows: readonly R[]) => (page.limit !== undefined && rows.length >= page.limit ? rows[rows.length - 1]!.scope_id : null);
  const within = (id: string, last: string | null) => last === null || id === last || before(id, last);
  const [copyIds, indexIds] = [new Set(copy.map((r) => r.scope_id)), new Set(index.map((r) => r.scope_id))];
  const [copyReach, indexReach] = [reach(copy), reach(index)];
  return {
    copyOnly: [...copyIds].filter((id) => !indexIds.has(id) && within(id, indexReach)).length,
    indexOnly: [...indexIds].filter((id) => !copyIds.has(id) && within(id, copyReach)).length,
  };
}

/** The scope types held (`scopeTypesHeldIn`), compared. */
export function diffScopeTypes(copy: readonly string[], index: readonly string[]): InstallReadDiff {
  const [c, i] = [new Set(copy), new Set(index)];
  return { copyOnly: copy.filter((t) => !i.has(t)).length, indexOnly: index.filter((t) => !c.has(t)).length };
}

/** `PROVISIONED_VERSIONS_SQL`'s groups, compared by their key and count. */
export function diffProvisionedVersions(copy: readonly InstallsReconciled[], index: readonly InstallsReconciled[]): InstallReadDiff {
  const keyOf = (g: InstallsReconciled) => JSON.stringify([g.versionId, g.runningVersionId, g.retirementsFinished, g.boundShapes, g.installs]);
  const [c, i] = [new Set(copy.map(keyOf)), new Set(index.map(keyOf))];
  return { copyOnly: [...c].filter((k) => !i.has(k)).length, indexOnly: [...i].filter((k) => !c.has(k)).length };
}

/** How often one read's difference is logged per isolate: once a window, with how many were not. */
export const INSTALL_DIFF_LOG_WINDOW_MS = 60_000;
const diffLogged = new Map<string, { at: number; quiet: number }>();

/** Log a read's difference as counts only, at most once a window per read; null where nothing differed or it was held back. */
export function logInstallDiff(what: string, diff: InstallReadDiff, nowMs: number): { copyOnly: number; indexOnly: number; notLogged: number } | null {
  if (diff.copyOnly === 0 && diff.indexOnly === 0) return null;
  const last = diffLogged.get(what);
  if (last && nowMs - last.at < INSTALL_DIFF_LOG_WINDOW_MS) {
    last.quiet++;
    return null;
  }
  const line = { ...diff, notLogged: last?.quiet ?? 0 };
  diffLogged.set(what, { at: nowMs, quiet: 0 });
  console.warn(`install index: ${what} differs from the directory's copy, which answered`, line);
  return line;
}

/** For tests: forget what was logged. */
export function resetInstallDiffLog(): void {
  diffLogged.clear();
}

// ── the comparison ──────────────────────────────────────────────────────────────────────────────

/** How many scope ids a comparison page names under each heading, at most. */
const COMPARISON_NAMES_MAX = 50;

/** One page of the comparison of an app's index with the directory's copy. */
export interface InstallIndexComparison {
  vertical: string;
  /** Rows of the copy in this page. */
  compared: number;
  /** In the copy, not in the index. */
  missing: { scopeId: string; tenantId: string }[];
  /** In the index, not in the copy. */
  extra: { scopeId: string; tenantId: string }[];
  /** In both, with the columns whose values differ. */
  differing: { scopeId: string; tenantId: string; columns: string[] }[];
  /** How many there were of each, beyond the names listed. */
  counts: { missing: number; extra: number; differing: number };
  /**
   * The index's time for each tenant named above: a difference with a tenant whose rows are newer in the
   * copy than its `asOf` here, by less than the projection's interval, is the feed's lag, not a fault.
   */
  tenants: InstallIndexTenant[];
  /** The last scope id of this page, to pass as `after` for the next; null when the copy is done. */
  next: string | null;
}

/**
 * Compare one page of the copy's rows of an app with the index's rows over the same range of scope ids.
 * `copy` is the copy's page (by scope id, at most `limit`), `index` the index's rows in the same range.
 * Only the columns both hold are compared.
 */
export function compareInstallPage(
  vertical: string,
  copy: readonly Record<string, unknown>[],
  index: readonly Record<string, unknown>[],
  limit: number,
): Omit<InstallIndexComparison, 'tenants'> {
  const byId = new Map(index.map((r) => [String(r.scope_id), r]));
  const seen = new Set<string>();
  const missing: InstallIndexComparison['missing'] = [];
  const differing: InstallIndexComparison['differing'] = [];
  const counts = { missing: 0, extra: 0, differing: 0 };
  const shared = copy.length > 0 && index.length > 0 ? Object.keys(copy[0]!).filter((c) => c in index[0]!) : [];
  for (const row of copy) {
    const id = String(row.scope_id);
    seen.add(id);
    const there = byId.get(id);
    if (!there) {
      if (counts.missing++ < COMPARISON_NAMES_MAX) missing.push({ scopeId: id, tenantId: String(row.tenant_id) });
      continue;
    }
    const columns = shared.filter((c) => (row[c] ?? null) !== (there[c] ?? null));
    if (columns.length > 0 && counts.differing++ < COMPARISON_NAMES_MAX) differing.push({ scopeId: id, tenantId: String(row.tenant_id), columns });
  }
  const extra: InstallIndexComparison['extra'] = [];
  for (const row of index) {
    const id = String(row.scope_id);
    if (!seen.has(id) && counts.extra++ < COMPARISON_NAMES_MAX) extra.push({ scopeId: id, tenantId: String(row.tenant_id) });
  }
  return { vertical, compared: copy.length, missing, extra, differing, counts, next: copy.length < limit ? null : String(copy[copy.length - 1]!.scope_id) };
}

// ── the tenant object's projection ──────────────────────────────────────────────────────────────

/** Shortest time between two projections of one object: one minute inside D-77's five. */
const DEFAULT_INTERVAL_MS = 4 * 60_000;
/** How long a failed send is waited out first; doubled per failure in a row, up to the interval. */
const DEFAULT_RETRY_MS = 60_000;

export interface InstallProjectionConfig {
  /** Hand one tenant's installs of one app to that app's index. */
  send(input: TenantInstalls): Promise<{ applied: boolean }>;
  intervalMs: number;
  retryMs: number;
}

/** The projection's configuration in a tenant object, or null where the switch is off or no index is bound. */
export function installProjectionConfigOf(env: unknown): InstallProjectionConfig | null {
  const ns = switchOn(env, DIRECTORY_INSTALL_INDEX_SWITCH) ? appInstallIndexNamespaceOf(env) : null;
  if (!ns) return null;
  return {
    send: (input) => appInstallIndexStub(ns, input.vertical).applyTenantInstalls(input) as Promise<{ applied: boolean }>,
    intervalMs: DEFAULT_INTERVAL_MS,
    retryMs: DEFAULT_RETRY_MS,
  };
}

/** The projection's own state row. Not exported by D-78. */
export const INSTALL_PROJECTION_STATE_TABLE = '_substrat_install_projection';
/** What was last sent of each app: its version, digest and row count. Not exported by D-78. */
export const INSTALL_PROJECTED_TABLE = '_substrat_install_projected';

const PROJECTION_DDL = [
  `CREATE TABLE IF NOT EXISTS ${INSTALL_PROJECTION_STATE_TABLE} (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    change_seq    INTEGER NOT NULL DEFAULT 0,
    projected_seq INTEGER NOT NULL DEFAULT 0,
    projected_at  TEXT,
    due_at        TEXT,
    attempted_at  TEXT,
    failures      INTEGER NOT NULL DEFAULT 0,
    last_error    TEXT
  )`,
  `INSERT OR IGNORE INTO ${INSTALL_PROJECTION_STATE_TABLE} (id) VALUES (1)`,
  `CREATE TABLE IF NOT EXISTS ${INSTALL_PROJECTED_TABLE} (
    vertical TEXT PRIMARY KEY,
    version  INTEGER NOT NULL,
    digest   TEXT NOT NULL,
    installs INTEGER NOT NULL,
    sent_at  TEXT NOT NULL
  )`,
];

interface ProjectionRow {
  change_seq: number;
  projected_seq: number;
  projected_at: string | null;
  due_at: string | null;
  attempted_at: string | null;
  failures: number;
  last_error: string | null;
}

/** What a tenant object knows of its projections. */
export interface InstallProjectionState {
  changeSeq: number;
  projectedSeq: number;
  projectedAt: string | null;
  dueAt: string | null;
  attemptedAt: string | null;
  failures: number;
  lastError: string | null;
  /** Each app sent, with the rows it carried last. */
  apps: { vertical: string; version: number; installs: number; sentAt: string }[];
}

const hasTable = tableExists;

const readRow = (sql: SqlStorage): ProjectionRow =>
  sql.exec(`SELECT * FROM ${INSTALL_PROJECTION_STATE_TABLE} WHERE id = 1`).one() as unknown as ProjectionRow;

/** The state, or null where the projection was never on. Reads only. */
export function readInstallProjectionState(sql: SqlStorage): InstallProjectionState | null {
  if (!hasTable(sql, INSTALL_PROJECTION_STATE_TABLE)) return null;
  const r = readRow(sql);
  const apps = (sql.exec(`SELECT vertical, version, installs, sent_at FROM ${INSTALL_PROJECTED_TABLE} ORDER BY vertical`).toArray() as
    { vertical: string; version: number; installs: number; sent_at: string }[])
    .map((a) => ({ vertical: a.vertical, version: Number(a.version), installs: Number(a.installs), sentAt: a.sent_at }));
  return {
    changeSeq: r.change_seq, projectedSeq: r.projected_seq, projectedAt: r.projected_at, dueAt: r.due_at,
    attemptedAt: r.attempted_at, failures: r.failures, lastError: r.last_error, apps,
  };
}

/** An alarm that ran with the projection off clears its due time, so a later switch on arms afresh. */
export function clearInstallProjectionDue(sql: SqlStorage): void {
  if (hasTable(sql, INSTALL_PROJECTION_STATE_TABLE)) sql.exec(`UPDATE ${INSTALL_PROJECTION_STATE_TABLE} SET due_at = NULL WHERE id = 1 AND due_at IS NOT NULL`);
}

/** Build the state and the triggers that count changes to `scopes`. Run in a tenant object's constructor, only with the projection on. */
export function ensureInstallProjection(sql: SqlStorage): void {
  for (const stmt of PROJECTION_DDL) sql.exec(stmt);
  if (!hasTable(sql, 'scopes')) return;
  for (const op of ['INSERT', 'UPDATE', 'DELETE'] as const) {
    sql.exec(
      `CREATE TRIGGER IF NOT EXISTS "${INSTALL_PROJECTION_STATE_TABLE}_${op.toLowerCase()}_scopes" AFTER ${op} ON "scopes" ` +
        `BEGIN UPDATE ${INSTALL_PROJECTION_STATE_TABLE} SET change_seq = change_seq + 1 WHERE id = 1; END`,
    );
  }
}

const setDue = (sql: SqlStorage, dueMs: number): void => {
  sql.exec(`UPDATE ${INSTALL_PROJECTION_STATE_TABLE} SET due_at = ? WHERE id = 1`, new Date(dueMs).toISOString());
};

/**
 * After a write: make a projection due if `scopes` changed since the last one and none is due yet. Due at
 * once for an object never projected, else one interval after the last. The caller sets the alarm.
 */
export function armInstallProjection(sql: SqlStorage, config: Pick<InstallProjectionConfig, 'intervalMs'>, nowMs: number): void {
  const r = readRow(sql);
  if (r.due_at !== null && Date.parse(r.due_at) >= nowMs) return;
  if (r.projected_at !== null && r.change_seq <= r.projected_seq) return;
  setDue(sql, r.projected_at === null ? nowMs : Math.max(nowMs, Date.parse(r.projected_at) + config.intervalMs));
}

/**
 * Make a projection due for an object that never projected, without a write: the backfill of a tenant at
 * rest since the switch was turned on. Idempotent. Answers what it found.
 */
export function requestInstallProjectionIn(sql: SqlStorage, config: Pick<InstallProjectionConfig, 'intervalMs'>, nowMs: number): 'projected' | 'due' {
  const r = readRow(sql);
  if (r.projected_at !== null && r.change_seq <= r.projected_seq) return 'projected';
  armInstallProjection(sql, config, nowMs);
  return 'due';
}

/**
 * Make every app this object knows of, and each of `apps`, due to be sent again whatever it last sent,
 * and the projection due at once. For an object whose storage was rewound or restored (D-78): its record
 * of what it sent went back with it, so a digest it holds may match rows the index no longer has, and an
 * app it sent only after the bookmark is one it no longer knows. `apps` is what it had sent before (read
 * by the directory's door before the rewind); an app it holds no rows of now is sent empty. The index
 * takes the resend, since a version is at least the time it was sent.
 *
 * It counts as a change, as a write to `scopes` does: a pass that is sending while this arrives records
 * the count it started from, so what is forced here is still owed when that pass finishes.
 */
export function forceInstallProjectionIn(sql: SqlStorage, apps: readonly string[], nowMs: number): void {
  sql.exec(`UPDATE ${INSTALL_PROJECTED_TABLE} SET digest = ''`);
  for (const vertical of apps) {
    sql.exec(`INSERT OR IGNORE INTO ${INSTALL_PROJECTED_TABLE} (vertical, version, digest, installs, sent_at) VALUES (?, 0, '', 0, ?)`, vertical, new Date(nowMs).toISOString());
  }
  sql.exec(`UPDATE ${INSTALL_PROJECTION_STATE_TABLE} SET change_seq = change_seq + 1, projected_at = NULL WHERE id = 1`);
  setDue(sql, nowMs);
}

export type InstallProjectionOutcome =
  | { projected: { changeSeq: number; sent: number; applied: number; unchanged: number } }
  | { skipped: 'unchanged' | 'not-due' | 'unbound' | 'jurisdiction' }
  | { failed: string; sent: number };

const retryDelayMs = (config: InstallProjectionConfig, failures: number): number =>
  Math.min(config.retryMs * 2 ** Math.max(0, failures - 1), config.intervalMs);

async function digestOf(rows: readonly Record<string, unknown>[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(rows));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Send what is owed: what the object's alarm does. Reads the tenant's rows of every app it holds or
 * last sent in one synchronous step, then sends each app whose rows changed since its last send. A
 * failure is recorded and retried after a backoff; the apps already sent are not sent again. Never
 * throws for an index's failure: the state row is the record. The caller sets the alarm afterwards.
 */
export async function runInstallProjection(
  sql: SqlStorage,
  id: { tenantId: string | null; jurisdiction: Jurisdiction },
  config: InstallProjectionConfig,
  nowMs: number,
): Promise<InstallProjectionOutcome> {
  const now = new Date(nowMs).toISOString();
  sql.exec(`UPDATE ${INSTALL_PROJECTION_STATE_TABLE} SET due_at = NULL, attempted_at = ? WHERE id = 1`, now);
  const before = readRow(sql);
  if (before.projected_at !== null && before.change_seq <= before.projected_seq) return { skipped: 'unchanged' };
  if (before.projected_at !== null && nowMs < Date.parse(before.projected_at) + config.intervalMs) {
    setDue(sql, Date.parse(before.projected_at) + config.intervalMs);
    return { skipped: 'not-due' };
  }
  if (id.tenantId === null) return { skipped: 'unbound' };
  // As the staff team list: a tenant held in a jurisdiction is not copied into a global object.
  if (id.jurisdiction !== 'global') {
    sql.exec(`UPDATE ${INSTALL_PROJECTION_STATE_TABLE} SET last_error = ? WHERE id = 1`, `not projected: an install index lists no tenant of jurisdiction ${id.jurisdiction}`);
    return { skipped: 'jurisdiction' };
  }
  const tenantId = id.tenantId;

  // One synchronous read: the change count and every row it covers.
  const changeSeq = before.change_seq;
  const rows = sql.exec('SELECT * FROM scopes WHERE tenant_id = ? AND vertical IS NOT NULL ORDER BY vertical, scope_id', tenantId).toArray() as Record<string, unknown>[];
  const sent = new Map((sql.exec(`SELECT vertical, version, digest FROM ${INSTALL_PROJECTED_TABLE}`).toArray() as
    { vertical: string; version: number; digest: string }[]).map((r) => [r.vertical, r]));
  const byApp = new Map<string, Record<string, unknown>[]>();
  for (const v of sent.keys()) byApp.set(v, []);
  for (const row of rows) {
    const v = String(row.vertical);
    (byApp.get(v) ?? byApp.set(v, []).get(v)!).push(row);
  }

  let sentCount = 0;
  let applied = 0;
  let unchanged = 0;
  for (const [vertical, scopes] of [...byApp].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const digest = await digestOf(scopes);
    const last = sent.get(vertical);
    if (last?.digest === digest) {
      unchanged++;
      continue;
    }
    const version = Math.max(nowMs, (last?.version ?? 0) + 1);
    try {
      const answer = await config.send({ tenantId, vertical, version, asOf: now, scopes });
      sentCount++;
      if (answer.applied) applied++;
    } catch (e) {
      const reason = `projection of '${vertical}' failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
      sql.exec(`UPDATE ${INSTALL_PROJECTION_STATE_TABLE} SET failures = failures + 1, last_error = ? WHERE id = 1`, reason);
      setDue(sql, nowMs + retryDelayMs(config, readRow(sql).failures));
      return { failed: reason, sent: sentCount };
    }
    sql.exec(
      `INSERT INTO ${INSTALL_PROJECTED_TABLE} (vertical, version, digest, installs, sent_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (vertical) DO UPDATE SET version = excluded.version, digest = excluded.digest, installs = excluded.installs, sent_at = excluded.sent_at`,
      vertical, version, digest, scopes.length, now,
    );
  }
  sql.exec(
    `UPDATE ${INSTALL_PROJECTION_STATE_TABLE} SET projected_seq = ?, projected_at = ?, failures = 0, last_error = NULL WHERE id = 1`,
    changeSeq, now,
  );
  // Writes that landed while the indexes were being written make the next one due an interval on.
  armInstallProjection(sql, config, nowMs);
  return { projected: { changeSeq, sent: sentCount, applied, unchanged } };
}

/** For the copy-reference and placement tables: the projection's tables are bookkeeping, never data. */
export const INSTALL_PROJECTION_TABLES: readonly string[] = [INSTALL_PROJECTION_STATE_TABLE, INSTALL_PROJECTED_TABLE];
