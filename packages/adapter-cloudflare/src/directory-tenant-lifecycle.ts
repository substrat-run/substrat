/**
 * A tenant's lifecycle rows, as the units both stores run: the one directory (`ControlPlaneDO`) and, for
 * a tenant whose directory reads are cut over (K-68 step 3e, `directory-cutover.ts`), the tenant's own
 * `TenantDirectoryDO`. The eleventh family: how often a scope's or the tenant's status changed
 * (`lifecycle_revisions`, #1713), what each scope's deployment acknowledged (`scope_lifecycle_receipts`),
 * when it was last asked for its tenant record (`scope_tenant_asks`, #2016), and a delivery that keeps
 * failing (`scope_lifecycle_failures`, #3119).
 *
 * A revision is counted in the transaction of the change it counts. A scope's change is the object's
 * (`applyTransitionIn`, the ninth family), so its count is too. The tenant's status is written with its count
 * where the object holds the tenant's row (the eighteenth family, `directory-tenant-row.ts`); for a tenant
 * flipped before that it is carried (`tenantStatusSet`), and the directory writes both in the fallback's one transaction.
 *
 * `directory:epoch` is nobody's: each object mints its own (`directory-placement.ts`), and the directory
 * writes its own as before.
 */
import type { TenantStatus } from '@substrat-run/contracts';
import type { CarriedWrite } from './directory-cutover.js';
import { writeTenantStatusIn } from './directory-tenant-row.js';

export const LIFECYCLE_REVISIONS = 'lifecycle_revisions';
/** The delivery bookkeeping of one scope, each keyed by the scope id alone. */
export const LIFECYCLE_DELIVERY_TABLES = ['scope_lifecycle_receipts', 'scope_tenant_asks', 'scope_lifecycle_failures'] as const;

/**
 * #2016, Codex #2037 r2: the condition every delivery-bookkeeping write carries, in its own statement:
 * the scope (bound as the last parameter) still exists, is not reaped, and its tenant is not reaped.
 * A heal selects its targets, then writes its asks and its receipts after a network round trip; a
 * delete or a reap that commits in between has already forgotten the scope's rows
 * (`forgetLifecycleDeliveriesIn`), and an unconditional write would bring them back as orphans.
 */
const STILL_DELIVERED = `EXISTS (
  SELECT 1 FROM scopes s JOIN tenants t ON t.tenant_id = s.tenant_id
   WHERE s.scope_id = ? AND s.status <> 'reaped' AND t.status <> 'reaped'
)`;

/** #3119: the heal's wait after the second failure in a row against the same receipt and deployment,
 *  doubling with each further one up to the cap. The first failure waits for nothing. */
export const LIFECYCLE_RETRY_BASE_MS = 30 * 60 * 1000;
export const LIFECYCLE_RETRY_MAX_MS = 24 * 60 * 60 * 1000;

/** An admin row as a unit hands it on: the directory's `recordAdmin` input, opaque here. */
export interface LifecycleAdminEntry {
  id: string;
  [field: string]: unknown;
}

/** A store a unit writes: its SQL and the keys it wrote. */
export interface LifecycleStore {
  sql: SqlStorage;
  touched?(table: string, key: readonly string[]): void;
}

/** Count one lifecycle change of a scope or the tenant (#1713). Call inside the change's transaction. */
export function bumpLifecycleRevisionIn(store: LifecycleStore, subject: string): void {
  store.sql.exec(
    'INSERT INTO lifecycle_revisions (subject, revision) VALUES (?, 1) ON CONFLICT (subject) DO UPDATE SET revision = revision + 1',
    subject,
  );
  store.touched?.(LIFECYCLE_REVISIONS, [subject]);
}

/**
 * #5537: `<directory:epoch>:<scope:id count>` for `tenantId`'s named scopes; one with none counted is absent.
 * A restore of this store takes the counts back and mints an epoch, so this store's revision does not come again
 * after one. A cut-over tenant's object keeps its epoch across a directory restore, so the directory puts its own
 * in front of the object's answer (`ControlPlaneDO.scopeLifecycleRevisions`).
 */
export function scopeLifecycleRevisionsIn(sql: SqlStorage, tenantId: string, scopeIds: readonly string[]): Record<string, string> {
  const rows = sql
    .exec(
      `SELECT s.scope_id AS scope_id, COALESCE(e.revision, 0) AS epoch, r.revision AS revision
         FROM json_each(?) ids
         JOIN scopes s ON s.scope_id = ids.value AND s.tenant_id = ?
         JOIN lifecycle_revisions r ON r.subject = 'scope:' || s.scope_id
         LEFT JOIN lifecycle_revisions e ON e.subject = 'directory:epoch'`,
      JSON.stringify(scopeIds),
      tenantId,
    )
    .toArray() as unknown as { scope_id: string; epoch: number; revision: number }[];
  return Object.fromEntries(rows.map((r) => [r.scope_id, `${r.epoch}:${r.revision}`]));
}

/**
 * #1713 / #2016: drop the delivery bookkeeping of a scope that will never be delivered to again. A
 * hard-deleted fork's rows would otherwise outlive it, and every preview created and deleted would grow
 * these tables, and every directory dump, for good. A reaped scope keeps its tombstone row but leaves
 * every delivery walk, so its go too.
 */
export function forgetLifecycleDeliveriesIn(store: LifecycleStore, scopeId: string): void {
  // Each key is reported whether or not a row went here: a cut-over tenant's object reports it, and the
  // directory's fallback deletes the key in its copy too, where a row the object never held may stand.
  for (const table of LIFECYCLE_DELIVERY_TABLES) {
    store.sql.exec(`DELETE FROM ${table} WHERE scope_id = ?`, scopeId);
    store.touched?.(table, [scopeId]);
  }
}

/**
 * A removed fork's rows: its deliveries, and its transitions' count, which is read only beside its row
 * (the delivery walk joins it there) and never again, since a scope id is never minted twice. Kept, it
 * would outlive the row it is routed to its tenant through, and read as extra in the tenant's object.
 */
export function forgetScopeLifecycleIn(store: LifecycleStore, scopeId: string): void {
  forgetLifecycleDeliveriesIn(store, scopeId);
  const subject = `scope:${scopeId}`;
  store.sql.exec('DELETE FROM lifecycle_revisions WHERE subject = ?', subject);
  store.touched?.(LIFECYCLE_REVISIONS, [subject]);
}

/** #2016: note that the heal asked these scopes for their tenant record at `at`, before it asks. */
export function recordTenantAsksIn(store: LifecycleStore, scopeIds: readonly string[], at: string): void {
  for (const scopeId of scopeIds) {
    const written = store.sql.exec(
      `INSERT OR REPLACE INTO scope_tenant_asks (scope_id, asked_at) SELECT ?, ? WHERE ${STILL_DELIVERED}`,
      scopeId,
      at,
      scopeId,
    ).rowsWritten;
    if (written > 0) store.touched?.('scope_tenant_asks', [scopeId]);
  }
}

/** What `recordLifecycleReceipt` records. */
export interface LifecycleReceiptRecord {
  scopeId: string;
  delivered: string;
  at: string;
  tenantRecorded: boolean;
  deployment: string | null;
}

/** #1713: record what a scope's deployment acknowledged holding, and forget that it failed. */
export function recordLifecycleReceiptIn(store: LifecycleStore, r: LifecycleReceiptRecord): void {
  const written = store.sql.exec(
    `INSERT OR REPLACE INTO scope_lifecycle_receipts (scope_id, delivered, at, tenant_recorded, deployment)
     SELECT ?, ?, ?, ?, ? WHERE ${STILL_DELIVERED}`,
    r.scopeId,
    r.delivered,
    r.at,
    r.tenantRecorded ? 1 : 0,
    r.deployment,
    r.scopeId,
  ).rowsWritten;
  if (written > 0) store.touched?.('scope_lifecycle_receipts', [r.scopeId]);
  if (store.sql.exec('DELETE FROM scope_lifecycle_failures WHERE scope_id = ?', r.scopeId).rowsWritten > 0) {
    store.touched?.('scope_lifecycle_failures', [r.scopeId]);
  }
}

/** What `recordLifecycleFailure` counts. */
export interface LifecycleFailureRecord {
  scopeId: string;
  wanted: string;
  deployment: string;
  error: string;
  at: string;
}

/**
 * The count after one failure. `news`: whether it earns an ops-failure row; `unless-filed` leaves that to
 * the store of the failure ledger, which says whether this streak's error (`text`, since `firstAt`) is on it.
 */
export interface LifecycleFailureCount {
  failures: number;
  retryAt: string;
  firstAt: string;
  text: string;
  news: boolean | 'unless-filed';
}

/** #3119: count a failed delivery (`ControlPlaneDO.recordLifecycleFailure` says what is news). */
export function recordLifecycleFailureIn(store: LifecycleStore, f: LifecycleFailureRecord): LifecycleFailureCount {
  const text = f.error.slice(0, 1000);
  const prev = store.sql
    .exec('SELECT wanted, deployment, error, failures, first_at FROM scope_lifecycle_failures WHERE scope_id = ?', f.scopeId)
    .toArray()[0] as { wanted: string; deployment: string; error: string; failures: number; first_at: string } | undefined;
  const same = prev !== undefined && prev.wanted === f.wanted && prev.deployment === f.deployment;
  // A fork carrying an expiry: one failing the same way across receipts and deployments is one streak,
  // begun at `first_at`. A delivery that lands drops the row and another error starts afresh, so a
  // streak is exactly one standing failure, and the ledger's row for it is its filing acknowledgement.
  const fork = prev !== undefined && prev.error === text && !same &&
    store.sql
      .exec('SELECT 1 FROM scopes WHERE scope_id = ? AND forked_from IS NOT NULL AND expires_at IS NOT NULL', f.scopeId)
      .toArray().length > 0;
  // The streak's start moves with the error, never with the retry count: A, B, A again is a new streak.
  const firstAt = prev !== undefined && prev.error === text && (same || fork) ? prev.first_at : f.at;
  const failures = same ? prev.failures + 1 : 1;
  const wait = failures < 2 ? 0 : Math.min(LIFECYCLE_RETRY_BASE_MS * 2 ** (failures - 2), LIFECYCLE_RETRY_MAX_MS);
  const retryAt = new Date(Date.parse(f.at) + wait).toISOString();
  const written = store.sql.exec(
    `INSERT OR REPLACE INTO scope_lifecycle_failures (scope_id, wanted, deployment, error, failures, first_at, retry_at)
     SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${STILL_DELIVERED}`,
    f.scopeId,
    f.wanted,
    f.deployment,
    text,
    failures,
    firstAt,
    retryAt,
    f.scopeId,
  ).rowsWritten;
  if (written > 0) store.touched?.('scope_lifecycle_failures', [f.scopeId]);
  const news = prev === undefined || prev.error !== text || (!same && (fork ? 'unless-filed' : true));
  return { failures, retryAt, firstAt, text, news };
}

// -- step 3e: the units a cut-over tenant's object runs first -----------------

/** One unit of the eleventh family, as the directory hands it to a cut-over tenant's object. */
export type LifecycleOp =
  | { kind: 'asks'; scopeIds: string[]; at: string }
  | { kind: 'receipt'; receipt: LifecycleReceiptRecord }
  | { kind: 'failure'; failure: LifecycleFailureRecord }
  /** The tenant's status, judged by the directory in the same exclusive step and counted here; `row`: written here too, else there. */
  | { kind: 'tenantStatus'; status: TenantStatus; deletingAt: string | null; row?: boolean; audit: LifecycleAdminEntry | null }
  /** D-88: the tenant's background pause is about to change, counted as a status change is, so its scopes are delivered it. */
  | { kind: 'tenantRevision' };

export type LifecycleOpResult = { lifecycle: LifecycleFailureCount | null };

/** The object's store, with what the directory writes beside the unit's rows. */
export interface LifecycleOpStore extends LifecycleStore {
  admin(entry: LifecycleAdminEntry): void;
  carry(write: CarriedWrite): void;
}

/** Run one op in the caller's transaction. */
export function runLifecycleOp(store: LifecycleOpStore, tenantId: string, op: LifecycleOp): LifecycleOpResult {
  switch (op.kind) {
    case 'asks':
      recordTenantAsksIn(store, op.scopeIds, op.at);
      return { lifecycle: null };
    case 'receipt':
      recordLifecycleReceiptIn(store, op.receipt);
      return { lifecycle: null };
    case 'failure':
      return { lifecycle: recordLifecycleFailureIn(store, op.failure) };
    case 'tenantStatus':
      bumpLifecycleRevisionIn(store, `tenant:${tenantId}`);
      if (op.row) writeTenantStatusIn(store, tenantId, op.status, op.deletingAt);
      else store.carry({ kind: 'tenantStatusSet', tenantId, status: op.status, deletingAt: op.deletingAt });
      if (op.audit) store.admin(op.audit);
      return { lifecycle: null };
    case 'tenantRevision':
      bumpLifecycleRevisionIn(store, `tenant:${tenantId}`);
      return { lifecycle: null };
    default:
      throw new Error(`unknown lifecycle op ${(op as { kind: string }).kind}`);
  }
}
