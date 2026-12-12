/**
 * The tenant's own row (`tenants`: its name, its status, and D-88's serving hold with the check's
 * bookkeeping) and what its apps are bound to (`peer_bindings`), as the units both stores run: the one
 * directory (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step 3e,
 * `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. The eighteenth family.
 *
 * What stays the registry's: the id and the slug, which are claims, and so the creation of a tenant. The
 * dual-write goes on copying the row there, from the directory's copy. Which tenants a payer's hold
 * covers, and which scopes a binding may join, are judged by the directory on its copy, brought level in
 * the same exclusive step, and handed in.
 */
import type { TenantStatus } from '@substrat-run/contracts';
import type { CutoverAdminEntry } from './directory-cutover.js';
import { touchedBy, type TouchStore } from './directory-touched-rows.js';

export const TENANTS = 'tenants';
export const PEER_BINDINGS = 'peer_bindings';

export interface TenantRowStore extends TouchStore {
  admin(entry: CutoverAdminEntry): void;
}

/** One statement over the tenant's row; whether it wrote. */
function writeRow(store: TouchStore, tenantId: string, set: string, where: string, ...params: (string | null)[]): boolean {
  const written = store.sql.exec(`UPDATE tenants SET ${set} WHERE tenant_id = ?${where}`, ...params).rowsWritten > 0;
  if (written) store.touched?.(TENANTS, [tenantId]);
  return written;
}

export const writeTenantStatusIn = (store: TouchStore, tenantId: string, status: TenantStatus, deletingAt: string | null): boolean =>
  writeRow(store, tenantId, 'status = ?, deleting_at = ?', '', status, deletingAt, tenantId);

export const writeTenantNameIn = (store: TouchStore, tenantId: string, name: string): boolean => writeRow(store, tenantId, 'name = ?', '', name, tenantId);

export const writeServingHoldIn = (store: TouchStore, tenantId: string, until: string | null): boolean =>
  writeRow(store, tenantId, 'serving_held_until = ?', ' AND serving_held_until IS NOT ?', until, tenantId, until);

export const writeServingNoticeIn = (store: TouchStore, payer: string, notice: string): boolean =>
  writeRow(store, payer, 'serving_notice = ?', ' AND serving_notice IS NOT ?', notice, payer, notice);

export interface ServingCheck {
  notice: string | null;
  heldUntil: string | null;
}

/** Claim the payer's serving check unless it ran after `notBefore`; what its row says then, or null. */
export function claimServingCheckIn(store: TouchStore, payer: string, at: string, notBefore: string): ServingCheck | null {
  if (!writeRow(store, payer, 'serving_checked_at = ?', ' AND (serving_checked_at IS NULL OR serving_checked_at <= ?)', at, payer, notBefore)) return null;
  return store.sql.exec('SELECT serving_notice AS notice, serving_held_until AS heldUntil FROM tenants WHERE tenant_id = ?', payer).one() as unknown as ServingCheck;
}

/** The rows of one caller a binding's write drops and the one it puts (`setPeerBinding`, judged by the directory). */
export interface PeerBindingWrite {
  callerScopeId: string;
  drop: readonly string[];
  /** `people` (K-63): 1 where the row records the target as the caller's people master. Absent from a write made before it: none. */
  put: { vertical: string; targetScopeId: string; contracts: string | null; people?: 1 | null } | null;
}

export function writePeerBindingIn(store: TouchStore, tenantId: string, write: PeerBindingWrite): void {
  touchedBy(store, [{ table: PEER_BINDINGS, where: 'tenant_id = ? AND caller_scope_id = ?', params: [tenantId, write.callerScopeId] }], () => {
    for (const vertical of write.drop) {
      store.sql.exec('DELETE FROM peer_bindings WHERE tenant_id = ? AND caller_scope_id = ? AND vertical = ?', tenantId, write.callerScopeId, vertical);
    }
    if (!write.put) return;
    store.sql.exec(
      `INSERT INTO peer_bindings (tenant_id, caller_scope_id, vertical, target_scope_id, contracts, people)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, caller_scope_id, vertical)
       DO UPDATE SET target_scope_id = excluded.target_scope_id, invalidated = 0, contracts = excluded.contracts, people = excluded.people`,
      tenantId, write.callerScopeId, write.put.vertical, write.put.targetScopeId, write.put.contracts, write.put.people ?? null,
    );
  });
}

/** A scope archived, reaped or removed: the bindings to it name nothing live. A binding joins two scopes of one tenant. */
export function invalidatePeerBindingsIn(store: TouchStore, targetScopeId: string): void {
  touchedBy(store, [{ table: PEER_BINDINGS, where: 'target_scope_id = ?', params: [targetScopeId] }], () =>
    store.sql.exec('UPDATE peer_bindings SET invalidated = 1 WHERE target_scope_id = ?', targetScopeId));
}

// -- step 3e: the units a cut-over tenant's object runs first -----------------

/** One unit of the eighteenth family, as the directory hands it to a cut-over tenant's object. The status goes with its count (`LifecycleOp`). */
export type TenantRowOp =
  | { kind: 'name'; name: string; audit: CutoverAdminEntry | null }
  /** `audit` is written whether or not this row changed: one of the payer's others may have. */
  | { kind: 'hold'; until: string | null; audit: CutoverAdminEntry | null }
  | { kind: 'check'; at: string; notBefore: string }
  | { kind: 'notice'; notice: string }
  | { kind: 'peer'; write: PeerBindingWrite };

export type TenantRowOpResult = { row: boolean | ServingCheck | null };

/** Run one op in the caller's transaction. */
export function runTenantRowOp(store: TenantRowStore, tenantId: string, op: TenantRowOp): TenantRowOpResult {
  switch (op.kind) {
    case 'name': {
      const written = writeTenantNameIn(store, tenantId, op.name);
      if (written && op.audit) store.admin(op.audit);
      return { row: written };
    }
    case 'hold': {
      const written = writeServingHoldIn(store, tenantId, op.until);
      if (op.audit) store.admin(op.audit);
      return { row: written };
    }
    case 'check':
      return { row: claimServingCheckIn(store, tenantId, op.at, op.notBefore) };
    case 'notice':
      return { row: writeServingNoticeIn(store, tenantId, op.notice) };
    case 'peer':
      writePeerBindingIn(store, tenantId, op.write);
      return { row: null };
    default:
      throw new Error(`unknown tenant row op ${(op as { kind: string }).kind}`);
  }
}

/** The tenant's row as the object holds it, every column. */
export const readTenantRowIn = (sql: SqlStorage, tenantId: string): Record<string, string | null> | null =>
  (sql.exec('SELECT * FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as Record<string, string | null> | undefined) ?? null;
