/**
 * A tenant's ledger of script copies (`scope_script_copies`, #1722), as the units both stores run: the one
 * directory (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step 3e,
 * `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. The fourteenth family.
 *
 * An entry is fenced on its scope's reap claim and erasure epoch, and a scope's move, reap claim and
 * erasure claim are fenced on its entries. The scopes are the object's before this family is (the ninth),
 * so a unit here finds both in one store.
 */
import {
  COPY_BACKFILL_SCOPE_SQL,
  COPY_BACKFILL_SQL,
  COPY_BACKFILL_SUPERSEDE_SQL,
  COPY_CLAIM_SQL,
  COPY_MOVE_CONFIRM_SQL,
  COPY_MOVE_RENEW_SQL,
  COPY_OPEN_MOVES_SQL,
  otherMoveUntil,
  COPY_SETTLE_GUARD_SQL,
  COPY_STRAND_INSERT_SQL,
  COPY_SIGN_IN_RECORDS_INSERT_SQL,
  SIGN_IN_RECORDS_MOVE_ID,
  STRANDED_MOVE_ID,
  copyBackfillParams,
  copyBackfillRefusal,
  copyMoveConfirmParams,
  copyMoveRenewParams,
  expiredScopeCopiesQuery,
  SCOPE_SCRIPT_COPY_COLUMNS,
  type CopyBackfillScopeRow,
  type ScopeCopyBackfillResult,
  type ScopeCopyMoveConfirmation,
  type ScopeCopyRole,
  type ScopeScriptCopyRow,
} from '@substrat-run/kernel';
import { substratError } from '@substrat-run/contracts';
import { touchedBy, type RowsOf, type TouchStore } from './directory-touched-rows.js';

export const SCOPE_COPIES = 'scope_script_copies';

/** An admin row as a unit hands it on: the directory's `recordAdmin` input, opaque here. */
export interface CopyAdminEntry {
  id: string;
  [field: string]: unknown;
}

/** A store a unit writes: its SQL, its admin log, and the keys it wrote. */
export interface CopyStore extends TouchStore {
  admin(entry: CopyAdminEntry): void;
}

const ofScope = (tenantId: string, scopeId: string): RowsOf => ({ table: SCOPE_COPIES, where: 'tenant_id = ? AND scope_id = ?', params: [tenantId, scopeId] });
const ofTenant = (tenantId: string, scopeId: string | undefined): RowsOf =>
  scopeId === undefined ? { table: SCOPE_COPIES, where: 'tenant_id = ?', params: [tenantId] } : ofScope(tenantId, scopeId);

/** `moving:<when>`: another move of the scope may still land until then, so nothing was recorded. */
export type CopyRecorded = 'written' | 'recorded' | 'reaping' | 'missing' | `moving:${string}`;

/** One entry of a move as its caller names it. */
export interface CopyKey {
  scopeId: string;
  scriptRef: string;
  moveId: string;
}

/** Open a move's entry, unless the scope's reap is claimed. `recorded`: this move's entry was there already. */
export function recordScopeCopyIn(
  store: CopyStore, tenantId: string, key: CopyKey, role: ScopeCopyRole | null, loadStamp: string | null, dueAt: number,
  /** The caller's own moves, for one recorded only while no other is open (`unlessMoving`). */
  own?: readonly string[] | null,
): CopyRecorded {
  if (own) {
    const open = store.sql.exec(COPY_OPEN_MOVES_SQL, tenantId, key.scopeId, new Date().toISOString()).toArray() as { move_id: string; lease_until: string }[];
    const until = otherMoveUntil(open, [...own, key.moveId]);
    if (until !== null) return `moving:${until}`;
  }
  const written = touchedBy(store, [ofScope(tenantId, key.scopeId)], () =>
    store.sql.exec(
      `INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state, role, load_stamp, lease_until)
       SELECT tenant_id, scope_id, ?, ?, 'pending', ?, ?, ? FROM scopes
       WHERE tenant_id = ? AND scope_id = ? AND reap_claimed_at IS NULL
       ON CONFLICT (tenant_id, scope_id, script_ref, move_id) DO NOTHING`,
      key.scriptRef, key.moveId, role, loadStamp, new Date(dueAt).toISOString(), tenantId, key.scopeId,
    ).rowsWritten > 0);
  if (written) return 'written';
  const scope = store.sql.exec('SELECT reap_claimed_at FROM scopes WHERE tenant_id = ? AND scope_id = ?', tenantId, key.scopeId)
    .toArray()[0] as { reap_claimed_at: string | null } | undefined;
  if (!scope) return 'missing';
  return scope.reap_claimed_at !== null ? 'reaping' : 'recorded'; // an idempotent retry of this move
}

/**
 * Record a pre-ledger copy, and its `backfillScopeCopy` audit row in the same unit (#1722): the row
 * carries the erasure epoch read here, which the backfill orders erasures by, so an entry with no
 * row (an audit write lost after the insert) would let a later run compare against an older epoch.
 */
export function backfillScopeCopyIn(store: CopyStore, tenantId: string, scopeId: string, scriptRef: string, audit: CopyAdminEntry): ScopeCopyBackfillResult {
  const written = touchedBy(store, [ofScope(tenantId, scopeId)], () =>
    store.sql.exec(COPY_BACKFILL_SQL, ...copyBackfillParams(tenantId, scopeId, scriptRef)).rowsWritten > 0);
  const scope = store.sql.exec(COPY_BACKFILL_SCOPE_SQL, tenantId, scopeId).toArray()[0] as CopyBackfillScopeRow | undefined;
  if (!written) return copyBackfillRefusal(scope);
  store.admin({ ...audit, before: { erasureEpoch: scope!.erasure_epoch } });
  return 'recorded';
}

/** #2450: renew every entry of a move at once, or none (`COPY_MOVE_RENEW_SQL`). */
export function renewScopeCopyIn(store: CopyStore, tenantId: string, scopeId: string, moveId: string, leaseUntil: string, now: string): boolean {
  return touchedBy(store, [ofScope(tenantId, scopeId)], () =>
    store.sql.exec(COPY_MOVE_RENEW_SQL, ...copyMoveRenewParams(tenantId, scopeId, moveId, leaseUntil, now)).rowsWritten > 0);
}

export interface CopyClaimInput {
  now: string;
  leaseUntil: string;
  owner: string;
  limit: number;
  tenantId?: string;
  scopeId?: string;
}

/** Claim the entries whose lease ran out, oldest first: the whole store's, one tenant's, or one scope's. */
export function claimExpiredScopeCopiesIn(store: CopyStore, input: CopyClaimInput): ScopeScriptCopyRow[] {
  const query = expiredScopeCopiesQuery(input, input.limit);
  const due = store.sql.exec(query.sql, ...query.params).toArray() as { tenant_id: string; scope_id: string; script_ref: string; move_id: string }[];
  const claimed: ScopeScriptCopyRow[] = [];
  for (const r of due) {
    const key = [r.tenant_id, r.scope_id, r.script_ref, r.move_id];
    if (store.sql.exec(COPY_CLAIM_SQL, input.owner, input.leaseUntil, ...key, input.now).rowsWritten === 0) continue;
    store.touched?.(SCOPE_COPIES, key);
    claimed.push(store.sql.exec(
      `SELECT ${SCOPE_SCRIPT_COPY_COLUMNS} FROM scope_script_copies WHERE tenant_id = ? AND scope_id = ? AND script_ref = ? AND move_id = ?`,
      ...key,
    ).one() as unknown as ScopeScriptCopyRow);
  }
  return claimed;
}

export interface CopySettle {
  state: string;
  loadStamp: string | null;
  revision: string | null;
  claimedBy: string | null;
  /** Only an entry still pending settles; absent from a caller before it. */
  ifPending?: boolean;
  /** #5537: on a settle to `stranded`, the storage class of the script; absent from a caller before it. */
  strandedClass?: string | null;
}

/**
 * Settle one entry; one that is done settles the backfilled entry of the same script with it. A stranded
 * entry never settles, and a settle to `stranded` under `STRANDED_MOVE_ID` writes the entry when none is there.
 */
export function settleScopeCopyIn(store: CopyStore, tenantId: string, key: CopyKey, to: CopySettle): boolean {
  return touchedBy(store, [ofScope(tenantId, key.scopeId)], () => {
    const strandedClass = to.state === 'stranded' ? (to.strandedClass ?? null) : null;
    const settled = store.sql.exec(
      `UPDATE scope_script_copies SET state = ?, load_stamp = COALESCE(?, CASE role WHEN 'destination' THEN load_stamp END), revision = ?,
         stranded_class = CASE WHEN ? = 'stranded' THEN ? ELSE stranded_class END,
         last_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE tenant_id = ? AND scope_id = ? AND script_ref = ? AND move_id = ?
         AND ${COPY_SETTLE_GUARD_SQL}
         ${to.ifPending ? "AND state = 'pending'" : ''}
         ${to.claimedBy === null ? '' : "AND state = 'pending' AND lease_owner = ?"}`,
      to.state, to.loadStamp, to.revision, to.state, strandedClass, tenantId, key.scopeId, key.scriptRef, key.moveId, to.state,
      ...(to.claimedBy === null ? [] : [to.claimedBy]),
    ).rowsWritten > 0;
    if (settled && to.state === 'done') store.sql.exec(COPY_BACKFILL_SUPERSEDE_SQL, tenantId, key.scopeId);
    if (!settled && to.state === 'stranded' && key.moveId === STRANDED_MOVE_ID) {
      return store.sql.exec(COPY_STRAND_INSERT_SQL, tenantId, key.scopeId, key.scriptRef, strandedClass).rowsWritten > 0;
    }
    if (!settled && to.state === 'eligible' && key.moveId === SIGN_IN_RECORDS_MOVE_ID) {
      return store.sql.exec(COPY_SIGN_IN_RECORDS_INSERT_SQL, tenantId, key.scopeId, key.scriptRef).rowsWritten > 0;
    }
    return settled;
  });
}

/** Note an attempt on an entry a sweep is to erase. */
export function touchScopeCopyIn(store: CopyStore, tenantId: string, key: CopyKey): void {
  touchedBy(store, [ofScope(tenantId, key.scopeId)], () => {
    store.sql.exec(
      `UPDATE scope_script_copies SET last_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE tenant_id = ? AND scope_id = ? AND script_ref = ? AND move_id = ? AND state = 'eligible'`,
      tenantId, key.scopeId, key.scriptRef, key.moveId,
    );
  });
}

/** A bind that routed the scope onto a copy move's destination settles the move's entries (#1722), in its transaction. */
export function confirmCopyMoveIn(store: TouchStore, tenantId: string, scopeId: string, confirm: ScopeCopyMoveConfirmation, at: string): void {
  touchedBy(store, [ofScope(tenantId, scopeId)], () => {
    store.sql.exec(COPY_MOVE_CONFIRM_SQL, ...copyMoveConfirmParams(confirm, tenantId, scopeId, at));
    store.sql.exec(COPY_BACKFILL_SUPERSEDE_SQL, tenantId, scopeId);
  });
}

/** When the tenant's (or one scope's) next entry is due: an eligible one now, a pending one when its lease ends. */
export function nextScopeCopyDueIn(sql: SqlStorage, tenantId: string, now: string, scopeId: string | undefined): string | null {
  const rows = ofTenant(tenantId, scopeId);
  return sql.exec<{ dueAt: string | null }>(
    `SELECT MIN(CASE WHEN state = 'eligible' THEN ? ELSE COALESCE(lease_until, ?) END) AS dueAt
     FROM scope_script_copies WHERE ${rows.where} AND state IN ('eligible', 'pending')`,
    now, now, ...rows.params,
  ).one().dueAt;
}

export interface CopyListFilter {
  tenantId?: string;
  scopeId?: string;
  state?: string;
  limit: number;
  after?: { scriptRef: string; moveId: string };
  afterCopy?: { scopeId: string; scriptRef: string } | null;
}

export function listScopeCopiesIn(sql: SqlStorage, filter: CopyListFilter): ScopeScriptCopyRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (filter.tenantId) { where.push('tenant_id = ?'); args.push(filter.tenantId); }
  if (filter.scopeId) { where.push('scope_id = ?'); args.push(filter.scopeId); }
  if (filter.state) { where.push('state = ?'); args.push(filter.state); }
  if (filter.after) {
    if (!filter.tenantId || !filter.scopeId) throw substratError('validation_failed', 'copy cursor requires tenant and scope');
    where.push('(script_ref > ? OR (script_ref = ? AND move_id > ?))');
    args.push(filter.after.scriptRef, filter.after.scriptRef, filter.after.moveId);
  }
  if (filter.afterCopy) {
    where.push('scope_id >= ? AND (scope_id > ? OR script_ref > ?)');
    args.push(filter.afterCopy.scopeId, filter.afterCopy.scopeId, filter.afterCopy.scriptRef);
  }
  const order = filter.scopeId ? 'script_ref, move_id' : filter.afterCopy !== undefined ? 'scope_id, script_ref, move_id' : 'last_attempt_at, tenant_id, scope_id, script_ref';
  return sql.exec(
    `SELECT ${SCOPE_SCRIPT_COPY_COLUMNS} FROM scope_script_copies ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY ${order} LIMIT ?`, ...args, filter.limit,
  ).toArray() as unknown as ScopeScriptCopyRow[];
}

// -- step 3e: the units a cut-over tenant's object runs first -----------------

/** One unit of the fourteenth family, as the directory hands it to a cut-over tenant's object. */
export type CopyOp =
  | { kind: 'record'; key: CopyKey; role: ScopeCopyRole | null; loadStamp: string | null; dueAt: number; own?: readonly string[] | null }
  | { kind: 'backfill'; scopeId: string; scriptRef: string; audit: CopyAdminEntry }
  | { kind: 'renew'; scopeId: string; moveId: string; leaseUntil: string; now: string }
  | { kind: 'claim'; now: string; leaseUntil: string; owner: string; limit: number; scopeId: string | null }
  | { kind: 'settle'; key: CopyKey; to: CopySettle }
  | { kind: 'touch'; key: CopyKey };

export type CopyOpResult = { copy: CopyRecorded | ScopeCopyBackfillResult | boolean | ScopeScriptCopyRow[] | null };

/** Run one op in the caller's transaction. */
export function runCopyOp(store: CopyStore, tenantId: string, op: CopyOp): CopyOpResult {
  switch (op.kind) {
    case 'record':
      return { copy: recordScopeCopyIn(store, tenantId, op.key, op.role, op.loadStamp, op.dueAt, op.own) };
    case 'backfill':
      return { copy: backfillScopeCopyIn(store, tenantId, op.scopeId, op.scriptRef, op.audit) };
    case 'renew':
      return { copy: renewScopeCopyIn(store, tenantId, op.scopeId, op.moveId, op.leaseUntil, op.now) };
    case 'claim':
      return {
        copy: claimExpiredScopeCopiesIn(store, {
          now: op.now, leaseUntil: op.leaseUntil, owner: op.owner, limit: op.limit, tenantId, ...(op.scopeId === null ? {} : { scopeId: op.scopeId }),
        }),
      };
    case 'settle':
      return { copy: settleScopeCopyIn(store, tenantId, op.key, op.to) };
    case 'touch':
      touchScopeCopyIn(store, tenantId, op.key);
      return { copy: null };
    default:
      throw new Error(`unknown copy op ${(op as { kind: string }).kind}`);
  }
}

/** The family's reads, as the directory asks a cut-over tenant's object. */
export type CopyRead =
  | { kind: 'copies'; filter: CopyListFilter }
  | { kind: 'nextDue'; now: string; scopeId: string | null }
  | { kind: 'moveLive'; scopeId: string; moveId: string; now: string };

/**
 * Whether a copy move still owns a live lease on the scope (kernel `COPY_MOVE_LIVE_PREDICATE`, on the ledger
 * alone): it has entries, and every one is pending, unclaimed by a sweep, and leased past `now`.
 */
export function copyMoveLiveIn(sql: SqlStorage, tenantId: string, scopeId: string, moveId: string, now: string): boolean {
  const row = sql.exec(
    `SELECT COUNT(*) AS entries,
            COUNT(CASE WHEN state <> 'pending' OR lease_owner IS NOT NULL OR lease_until IS NULL OR lease_until <= ? THEN 1 END) AS lapsed
       FROM scope_script_copies WHERE tenant_id = ? AND scope_id = ? AND move_id = ?`,
    now, tenantId, scopeId, moveId,
  ).one() as { entries: number; lapsed: number };
  return row.entries > 0 && row.lapsed === 0;
}

export function runCopyRead(sql: SqlStorage, tenantId: string, q: CopyRead): ScopeScriptCopyRow[] | string | boolean | null {
  switch (q.kind) {
    case 'copies':
      return listScopeCopiesIn(sql, { ...q.filter, tenantId });
    case 'nextDue':
      return nextScopeCopyDueIn(sql, tenantId, q.now, q.scopeId ?? undefined);
    case 'moveLive':
      return copyMoveLiveIn(sql, tenantId, q.scopeId, q.moveId, q.now);
    default:
      throw new Error(`unknown copy read ${(q as { kind: string }).kind}`);
  }
}
