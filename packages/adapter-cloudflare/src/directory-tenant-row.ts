/**
 * The tenant's own row (`tenants`: its name, its status, and D-88's serving hold and background pause
 * with the check's bookkeeping) and what its apps are bound to (`peer_bindings`), as the units both stores run: the one
 * directory (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step 3e,
 * `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. The eighteenth family.
 *
 * What stays the registry's: the id and the slug, which are claims, and so the creation of a tenant. The
 * dual-write goes on copying the row there, from the directory's copy. Which tenants a payer's hold
 * covers, and which scopes a binding may join, are judged by the directory on its copy, brought level in
 * the same exclusive step, and handed in.
 */
import { substratError } from '@substrat-run/contracts';
import type { EgressPolicyAnswer, EgressTenantPolicy, PeerInstanceResolution, ScopeId, ScopeStatus, TenantId, TenantStatus, VerticalResolution } from '@substrat-run/contracts';
import {
  scopeContractBindingsIn,
  contractListOf,
  egressPolicyIn,
  egressPolicyWrite,
  type EgressPolicyWrite,
  contractsColumnAfter,
  peopleColumnAfter,
  environmentPeerResolutionIn,
  isBoundPeerTarget,
  isPrimaryScopeRow,
  peerBindingFor,
  peerBindingCallerMay,
  peerBindingGoneMessage,
  peerBindingHeldMessage,
  peerBindingWrite,
  peerVerticalSpellings,
  resolvePeerInstanceFrom,
  resolveVerticalInstanceFrom,
  type ContractBindingTo,
  type PeerTenant,
  type SwitchSql,
  type VerticalInstanceCandidate,
} from '@substrat-run/kernel';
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

export const writeBackgroundPauseIn = (store: TouchStore, tenantId: string, until: string | null): boolean =>
  writeRow(store, tenantId, 'background_paused_until = ?', ' AND background_paused_until IS NOT ?', until, tenantId, until);

export const writeServingNoticeIn = (store: TouchStore, payer: string, notice: string): boolean =>
  writeRow(store, payer, 'serving_notice = ?', ' AND serving_notice IS NOT ?', notice, payer, notice);

/** D-91: whether the tenant's policy for one app changed, and what it was. */
export interface EgressPolicySet {
  changed: boolean;
  before: EgressPolicyAnswer;
}

/** The write of a tenant's egress policy judged on the tenant's row: a reaped tenant keeps none. */
export function judgeEgressPolicy(
  row: { status?: string | null; egress_policies?: string | null } | null | undefined,
  tenantId: string, vertical: string, policy: EgressTenantPolicy | null, carriedFrom?: string,
): EgressPolicyWrite {
  if (row?.status === 'reaped') throw substratError('conflict', `tenant ${tenantId} is reaped and keeps no list of outside hosts`);
  return egressPolicyWrite(row?.egress_policies ?? null, vertical, policy, carriedFrom);
}

/** The tenant's own egress policy for `vertical`, judged on the row and written to it, with its admin row when it changed. */
export function setEgressPolicyIn(store: TenantRowStore, tenantId: string, vertical: string, policy: EgressTenantPolicy | null, audit: CutoverAdminEntry | null, carriedFrom?: string): EgressPolicySet {
  const row = store.sql.exec('SELECT egress_policies, status FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as { egress_policies: string | null; status: string } | undefined;
  const { changed, before, column } = judgeEgressPolicy(row, tenantId, vertical, policy, carriedFrom);
  if (!changed) return { changed, before };
  writeRow(store, tenantId, 'egress_policies = ?', '', column, tenantId);
  if (audit) store.admin({ ...audit, before: { policy: before }, after: { vertical, policy: egressPolicyIn(column, vertical), ...(carriedFrom ? { carriedFrom } : {}) } });
  return { changed, before };
}

export interface ServingCheck {
  notice: string | null;
  heldUntil: string | null;
  /** D-88's background pause. Absent from a tenant object built before the column. */
  pausedUntil?: string | null;
}

/** Claim the payer's serving check unless it ran after `notBefore`; what its row says then, or null. */
export function claimServingCheckIn(store: TouchStore, payer: string, at: string, notBefore: string): ServingCheck | null {
  if (!writeRow(store, payer, 'serving_checked_at = ?', ' AND (serving_checked_at IS NULL OR serving_checked_at <= ?)', at, payer, notBefore)) return null;
  return store.sql.exec(
    'SELECT serving_notice AS notice, serving_held_until AS heldUntil, background_paused_until AS pausedUntil FROM tenants WHERE tenant_id = ?', payer,
  ).one() as unknown as ServingCheck;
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
    // A new choice replaces only the old marker, never the other app's contracts.
    if (write.put.people === 1) store.sql.exec(
      'UPDATE peer_bindings SET people = NULL WHERE tenant_id = ? AND caller_scope_id = ? AND vertical <> ? AND people = 1',
      tenantId, write.callerScopeId, write.put.vertical,
    );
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
  /** D-88's background pause, as `hold`. */
  | { kind: 'pause'; until: string | null; audit: CutoverAdminEntry | null }
  /** D-91: the tenant's own egress policy for one app. */
  | { kind: 'egress'; vertical: string; policy: EgressTenantPolicy | null; audit: CutoverAdminEntry | null; carriedFrom?: string }
  | { kind: 'check'; at: string; notBefore: string }
  | { kind: 'notice'; notice: string }
  | { kind: 'peer'; write: PeerBindingWrite };

export type TenantRowOpResult = { row: boolean | ServingCheck | EgressPolicySet | null };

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
    case 'pause': {
      const written = writeBackgroundPauseIn(store, tenantId, op.until);
      if (op.audit) store.admin(op.audit);
      return { row: written };
    }
    case 'egress':
      return { row: setEgressPolicyIn(store, tenantId, op.vertical, op.policy, op.audit, op.carriedFrom) };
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

// -- K-68 step 3f: what a peer call and a binding are judged on, read from whichever store holds them -----------

/** What `setPeerBinding` answers; a refusal is data, with its code. */
export type PeerBindingSet =
  | { ok: true; changed: boolean; previous: string | null }
  | { ok: false; code: 'not_found' | 'conflict'; message: string };

/** A binding judged: the answer, the rows the write drops and puts (none for a refusal or no change), the targets to re-arm. */
export interface PeerBindingJudgment {
  answer: PeerBindingSet;
  write?: PeerBindingWrite;
  rearm?: (string | null)[];
}

/** The tenant a peer call is read in, with the store's own slug for it (#2252). */
export function peerTenantIn(sql: SqlStorage, tenantId: string): PeerTenant {
  const row = sql.exec('SELECT slug FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as { slug: string | null } | undefined;
  return { id: tenantId as TenantId, slug: row?.slug ?? null };
}

/**
 * Every scope of the tenant registered under a spelling of the peer name `vertical` in
 * `tenant` (`peerVerticalSpellings`, #2252), for the kernel's resolvers to choose among.
 */
export function peerCandidatesIn(sql: SqlStorage, tenant: PeerTenant, vertical: string): VerticalInstanceCandidate[] {
  const rows = sql.exec(
    `SELECT scope_id, tenant_id, vertical, status, kind, forked_from, parent_scope_id, scope_type, created_at FROM scopes
     WHERE tenant_id = ? AND vertical IN (SELECT value FROM json_each(?))`,
    tenant.id, JSON.stringify(peerVerticalSpellings(vertical, tenant.slug)),
  ).toArray() as unknown as {
    scope_id: string; tenant_id: string; vertical: string | null; status: string;
    kind: string | null; forked_from: string | null;
    parent_scope_id: string | null; scope_type: string | null; created_at: string;
  }[];
  return rows.map((r) => ({
    id: r.scope_id as ScopeId,
    tenantId: r.tenant_id as TenantId,
    vertical: r.vertical,
    status: r.status as ScopeStatus,
    kind: r.kind ?? '',
    forkedFrom: (r.forked_from as ScopeId | null) ?? null,
    parentScopeId: (r.parent_scope_id as ScopeId | null) ?? null,
    ...(r.scope_type ? { scopeType: r.scope_type } : {}),
    createdAt: r.created_at,
  }));
}

/** The caller's rows, as they are held. */
export function peerBindingsIn(sql: SqlStorage, tenantId: string, callerScopeId: string) {
  return sql.exec(
    'SELECT vertical, target_scope_id, invalidated, contracts, people FROM peer_bindings WHERE tenant_id = ? AND caller_scope_id = ? ORDER BY vertical',
    tenantId, callerScopeId,
  ).toArray() as { vertical: string; target_scope_id: string; invalidated: number; contracts: string | null; people: number | null }[];
}

/** The caller's rows, as the kernel's name rule reads them. */
function heldPeerBindingsIn(sql: SqlStorage, tenantId: string, callerScopeId: string) {
  return peerBindingsIn(sql, tenantId, callerScopeId).map((b) => ({ ...b, targetScopeId: b.target_scope_id, invalidated: b.invalidated === 1 }));
}

/** Binding is read at call execution, so a queued invoke follows the current explicit choice. */
export function resolvePeerInstanceIn(sql: SqlStorage, kernelSql: SwitchSql, tenant: PeerTenant, callerScopeId: string, vertical: string): PeerInstanceResolution {
  // D-83 (#3530 step 5): a caller that is not an install is answered per environment.
  const perEnvironment = environmentPeerResolutionIn(kernelSql, tenant, callerScopeId, vertical);
  if (perEnvironment) return perEnvironment;
  const candidates = peerCandidatesIn(sql, tenant, vertical);
  const binding = peerBindingFor(heldPeerBindingsIn(sql, tenant.id, callerScopeId), candidates, tenant, vertical);
  return resolvePeerInstanceFrom(candidates, tenant, vertical, (binding?.targetScopeId as ScopeId | undefined) ?? null, binding?.invalidated, contractListOf(binding?.contracts).length > 0);
}

/** The caller's row for the app `vertical` names, under whichever of the app's names it stands. */
export function peerBindingOfIn(sql: SqlStorage, tenant: PeerTenant, callerScopeId: string, vertical: string) {
  const row = peerBindingFor(heldPeerBindingsIn(sql, tenant.id, callerScopeId), peerCandidatesIn(sql, tenant, vertical), tenant, vertical);
  return row ? { vertical: row.vertical, target_scope_id: row.target_scope_id, invalidated: row.invalidated ? 1 : 0, contracts: row.contracts, people: row.people } : null;
}

/** The endpoint checks, and the rows the write drops and puts; no `write` for a refusal or where nothing changes. */
export function judgePeerBindingIn(
  sql: SqlStorage, tenant: PeerTenant, callerScopeId: string, vertical: string, targetScopeId: string | null, contracts: string | null, keepHeld: boolean,
  /** K-63: record the target as the caller's people master (true), take it off (false), or keep the row's (absent). */
  people?: boolean,
  /** Change only the live row already naming `targetScopeId`; refuse (`conflict`) when it went. */
  expectHeld = false,
): PeerBindingJudgment {
  const refused = (code: 'not_found' | 'conflict', message: string) => ({ answer: { ok: false as const, code, message } });
  const caller = sql.exec(
    'SELECT tenant_id, status, kind, forked_from FROM scopes WHERE scope_id = ?', callerScopeId,
  ).toArray()[0] as { tenant_id: string; status: string; kind: string | null; forked_from: string | null } | undefined;
  // A suspended caller may only clear (#4401): a team delete releases two suspended apps bound to each other.
  if (!caller || caller.tenant_id !== tenant.id || !peerBindingCallerMay(caller.status, targetScopeId) || !isPrimaryScopeRow(caller)) {
    return refused('not_found', 'calling app is not a live primary scope in this tenant');
  }
  const scopes = peerCandidatesIn(sql, tenant, vertical);
  const rows = heldPeerBindingsIn(sql, tenant.id, callerScopeId);
  const write = peerBindingWrite(rows, scopes, tenant, vertical, targetScopeId as ScopeId | null);
  // App contracts step 5: null keeps the row's contracts, so moving a binding keeps what it was made for.
  const held = contractsColumnAfter(contracts, write.held?.contracts);
  const previous = write.held?.target_scope_id ?? null;
  if (expectHeld && (previous === null || previous !== targetScopeId || write.held?.invalidated === true)) {
    return refused('conflict', peerBindingGoneMessage);
  }
  // Backfill cannot replace a choice made under another spelling after the planning read.
  if (people && (keepHeld || expectHeld) && rows.some((row) => row.people === 1 && row !== write.held)) {
    return refused('conflict', peerBindingGoneMessage);
  }
  // K-63: absent keeps the row's people record, so a binding moved to another install of the master stays its.
  const peopleHeld = peopleColumnAfter(people, write.held?.people);
  if (targetScopeId !== null) {
    // The rule a call resolves the binding by, with the contracts the row will hold, so none is
    // recorded that no call could reach: a child scope only for a contract (D-84 as D-94 amends it).
    const target = scopes.find((s) => s.id === targetScopeId);
    if (!target || !isBoundPeerTarget(target, scopes, tenant, vertical, !peopleHeld && contractListOf(held).length > 0)) {
      return refused('not_found', 'target is not a live primary instance of this app in this tenant');
    }
  }
  if (keepHeld && previous !== null && previous !== targetScopeId) {
    return refused('conflict', peerBindingHeldMessage(previous));
  }
  const changed = write.changed || (targetScopeId !== null && (held !== (write.held?.contracts ?? null) || peopleHeld !== (write.held?.people === 1 ? 1 : null)));
  const put = changed && targetScopeId !== null ? { vertical, targetScopeId, contracts: held, people: peopleHeld } : null;
  // A contract binding moved: what the old target and the new one last delivered names another list.
  const rearm = changed && (held !== null || !!write.held?.contracts) ? [previous, targetScopeId] : undefined;
  return {
    answer: { ok: true, changed, previous },
    ...(put || write.drop.length > 0 ? { write: { callerScopeId, drop: [...write.drop], put } } : {}),
    ...(rearm ? { rearm } : {}),
  };
}

/** A peer read, as the directory asks a cut-over tenant's object. The tenant's slug is the object's own. */
export type PeerRead =
  | { kind: 'resolve'; callerScopeId: string; vertical: string }
  | { kind: 'binding'; callerScopeId: string; vertical: string }
  | { kind: 'bindings'; callerScopeId: string }
  | { kind: 'judge'; callerScopeId: string; vertical: string; targetScopeId: string | null; contracts: string | null; keepHeld: boolean; people?: boolean; expectHeld?: boolean }
  | { kind: 'vertical'; vertical: string }
  | { kind: 'contractsTo'; targetScopeId: string };

export type PeerReadResult =
  | PeerInstanceResolution | ReturnType<typeof peerBindingOfIn> | ReturnType<typeof peerBindingsIn> | PeerBindingJudgment | VerticalResolution | ContractBindingTo[];

export function runPeerRead(sql: SqlStorage, kernelSql: SwitchSql, tenantId: string, q: PeerRead): PeerReadResult {
  switch (q.kind) {
    case 'resolve':
      return resolvePeerInstanceIn(sql, kernelSql, peerTenantIn(sql, tenantId), q.callerScopeId, q.vertical);
    case 'binding':
      return peerBindingOfIn(sql, peerTenantIn(sql, tenantId), q.callerScopeId, q.vertical);
    case 'bindings':
      return peerBindingsIn(sql, tenantId, q.callerScopeId);
    case 'judge':
      return judgePeerBindingIn(sql, peerTenantIn(sql, tenantId), q.callerScopeId, q.vertical, q.targetScopeId, q.contracts, q.keepHeld, q.people, q.expectHeld === true);
    case 'vertical': {
      // As `resolveVerticalInstance` asks it: by the name as written, no slug spelling.
      const tenant: PeerTenant = { id: tenantId as TenantId, slug: null };
      return resolveVerticalInstanceFrom(peerCandidatesIn(sql, tenant, q.vertical), tenant, q.vertical);
    }
    case 'contractsTo':
      return scopeContractBindingsIn(kernelSql, tenantId, q.targetScopeId);
    default:
      throw new Error(`unknown peer read ${(q as { kind: string }).kind}`);
  }
}
