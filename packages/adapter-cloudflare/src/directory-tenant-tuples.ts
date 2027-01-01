/**
 * A tenant's tuples (`_substrat_tenant_tuples`: memberships, tenant-level role seats and grants) and
 * the removal fences beside them (`_substrat_membership_fences`, #1184), as SQL over any store that
 * holds the tables: the one directory (`ControlPlaneDO`) and, for a tenant whose directory reads are
 * cut over (K-68 step 3e, `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. Both run these
 * functions, so a membership change is bounded, a grant written and a revocation fenced the same way
 * wherever it lands: the cut-over moves where the rows are read and first written, never what the
 * code decides with them.
 *
 * Each unit is synchronous and runs inside the caller's transaction, so its reads and its writes are
 * one unit wherever it runs. What differs between the two stores is `TupleStore`: where an admin row
 * goes (the directory writes it; the object carries it to the directory with the write), whether the
 * tenant holds an org (the directory's table until orgs are cut over), and which keys a unit wrote
 * (the object records them owed).
 */
import {
  copyIsLater,
  MEMBERSHIP_COPIES_TABLE,
  MEMBERSHIP_COPY_POSITION_SQL,
  membershipCopyPlan,
  RECORD_MEMBERSHIP_COPY_SQL,
  tenantRoleKeyOf,
  type MembershipCopy,
  type MembershipCopyResult,
  MEMBERSHIP_FENCE_SINCE_SQL,
  memberAddedAudit,
  orgChangeBound,
  relationPrefixRange,
  RAISE_MEMBERSHIP_FENCE_SQL,
  reservedRoleRefusal,
  tenantCoverage,
  tenantHeldOf,
  type MembershipChange,
  type MembershipChangeResult,
  type PermissionTupleRow,
  type SwitchKind,
  type SwitchSql,
  type TenantDirectoryReader,
} from '@substrat-run/kernel';
import { readRole } from './directory-tenant-roles.js';
import { createOrgIn, listOrgRows, readOrgRow, type OrgRow } from './directory-tenant-orgs.js';
import {
  entitlementAuditOf,
  grantEntitlementIn,
  holdsEntitlement,
  listEntitlementRows,
  revokeEntitlementIn,
  type EntitlementGrantInput,
  type EntitlementGrantResult,
  type EntitlementRow,
} from './directory-tenant-entitlements.js';
import { dumpIdentityRows, linkIdentityIn, resolveIdentityIn, scopeIdentityLinkIn, unlinkIdentityIn, type IdentityRow } from './directory-tenant-identities.js';
import type { ConnectLink, ConnectLinkConsume } from '@substrat-run/contracts';
import type { ConnectLinkKeyRow } from '@substrat-run/kernel';
import {
  consumeConnectLinkIn,
  listConnectLinksIn,
  mintConnectLinkIn,
  readConnectLinkIn,
  restoreConnectLinkIn,
  revokeConnectLinkIn,
  type ConnectLinkConsumeInput,
  type ConnectLinkFilter,
  type ConnectLinkMint,
} from './directory-tenant-connect-links.js';
import {
  runConnectionOp,
  runConnectionRead,
  type ConnectionOp,
  type ConnectionOpResult,
  type ConnectionRead,
} from './directory-tenant-connections.js';
import { clearScopeReceiptIn, runScopeOp, runScopeRead, type ScopeOp, type ScopeOpResult, type ScopeRead } from './directory-tenant-scopes.js';
import { runHostnameOp, runHostnameRead, type HostnameOp, type HostnameOpResult, type HostnameRead } from './directory-tenant-hostnames.js';
import { runLifecycleOp, type LifecycleOp, type LifecycleOpResult } from './directory-tenant-lifecycle.js';
import { runSwitchOp, runSwitchRead, type SwitchOp, type SwitchOpResult, type SwitchRead, type SwitchReadResult } from './directory-tenant-switches.js';
import { runRecordOp, runRecordRead, type RecordOp, type RecordOpResult, type RecordRead, type RecordReadResult } from './directory-tenant-records.js';
import { runCopyOp, runCopyRead, type CopyOp, type CopyOpResult, type CopyRead } from './directory-tenant-copies.js';
import { runEnvironmentOpFor, runEnvironmentRead, type EnvironmentOp, type EnvironmentOpResult, type EnvironmentRead, type EnvironmentReadResult } from './directory-tenant-environments.js';
import { runLedgerOp, runLedgerRead, type LedgerOp, type LedgerOpResult, type LedgerRead, type LedgerReadResult } from './directory-tenant-ledgers.js';
import { readTenantRowIn, runPeerRead, runTenantRowOp, type PeerRead, type PeerReadResult, type TenantRowOp, type TenantRowOpResult } from './directory-tenant-row.js';
import { runStorageOp, runStorageRead, type StorageOp, type StorageOpResult, type StorageRead, type StorageReadResult } from './directory-tenant-storage.js';
import { runSupportGrantOp, runSupportGrantRead, type SupportGrantOp, type SupportGrantOpResult, type SupportGrantRead } from './directory-tenant-support-grants.js';
import { runMeterDayOp, runMeterDayRead, type MeterDayOp, type MeterDayOpResult, type MeterDayRead } from './directory-tenant-meter-days.js';
import type { HostnameRow, ScopeRow } from './control-plane-do.js';
import type { KeptAddresses } from '@substrat-run/kernel';
import type { CarriedWrite } from './directory-cutover.js';

export const TENANT_TUPLES = '_substrat_tenant_tuples';
export const MEMBERSHIP_FENCES = '_substrat_membership_fences';

/** One org membership as `listMembers` reads it (#2047: with its expiry). */
export interface MemberTupleRow {
  subject: string;
  revoked_at: string | null;
  expires_at: string | null;
}

/** An admin row as a unit hands it on: the directory's `recordAdmin` input, opaque here. */
export interface TupleAdminEntry {
  id: string;
  [field: string]: unknown;
}

export interface TupleStore {
  sql: SqlStorage;
  /** The unit's clock, ISO 8601. */
  now(): string;
  /** An admin row the unit writes with its rows. */
  admin(entry: TupleAdminEntry): void;
  /** Whether the tenant holds the org (orgs are never removed from a live tenant, only by its reap). */
  orgKnown(tenantId: string, orgId: string): boolean;
  /** A key the unit wrote (the object records it owed to the directory). */
  touched?(table: string, key: readonly string[]): void;
  /** A write only the directory makes, beside the unit's rows (the object carries it with the owed write). */
  carry?(write: CarriedWrite): void;
}

// -- reads ------------------------------------------------------------------

export function tenantTupleRows(sql: SqlStorage, tenantId: string, subject: string, relationPrefix: string): PermissionTupleRow[] {
  return sql
    .exec(
      `SELECT subject, relation, object, expires_at, revoked_at FROM _substrat_tenant_tuples
       WHERE tenant_id = ? AND subject = ? AND relation >= ? AND relation < ?`,
      tenantId,
      subject,
      ...relationPrefixRange(relationPrefix),
    )
    .toArray() as unknown as PermissionTupleRow[];
}

/** Every tenant-level tuple of the tenant, tombstones included (scope-local projection mirrors them). */
export function dumpTenantTupleRows(sql: SqlStorage, tenantId: string): PermissionTupleRow[] {
  return sql
    .exec(`SELECT subject, relation, object, expires_at, revoked_at FROM _substrat_tenant_tuples WHERE tenant_id = ?`, tenantId)
    .toArray() as unknown as PermissionTupleRow[];
}

/** Members of an org. Live only unless `includeRevoked` — revoked rows are evidence. */
export function listMemberRows(sql: SqlStorage, tenantId: string, object: string, includeRevoked: boolean): MemberTupleRow[] {
  return sql
    .exec(
      `SELECT subject, revoked_at, expires_at FROM _substrat_tenant_tuples
       WHERE tenant_id = ? AND relation = 'member' AND object = ?
       ${includeRevoked ? '' : 'AND revoked_at IS NULL'}
       ORDER BY subject`,
      tenantId,
      object,
    )
    .toArray() as unknown as MemberTupleRow[];
}

/** The tenant-level reads a bound asks inside a unit (#1184), over `sql`. */
export function tenantDirectoryReaderOver(sql: SqlStorage, now: () => string): TenantDirectoryReader {
  return {
    now,
    tenantTuples: (tenantId, subject, prefix) => tenantTupleRows(sql, tenantId, subject, prefix),
    getRole: (tenantId, key) => readRole(sql, tenantId, key),
  };
}

// -- writes -----------------------------------------------------------------

/** A tenant tuple, upserted (a re-grant un-tombstones it). */
export function writeTenantTupleIn(store: TupleStore, tenantId: string, subject: string, relation: string, object: string, expiresAt: string | null): void {
  store.sql.exec(
    `INSERT OR REPLACE INTO _substrat_tenant_tuples
       (tenant_id, subject, relation, object, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    tenantId,
    subject,
    relation,
    object,
    expiresAt,
  );
  store.touched?.(TENANT_TUPLES, [tenantId, subject, relation, object]);
}

/** Tombstone a tenant tuple by its exact (subject, relation, object). Whether a live row changed. */
export function revokeTenantTupleIn(store: TupleStore, tenantId: string, subject: string, relation: string, object: string, at: string): boolean {
  const changed =
    store.sql.exec(
      `UPDATE _substrat_tenant_tuples SET revoked_at = ?
       WHERE tenant_id = ? AND subject = ? AND relation = ? AND object = ?
         AND revoked_at IS NULL`,
      at,
      tenantId,
      subject,
      relation,
      object,
    ).rowsWritten > 0;
  if (changed) store.touched?.(TENANT_TUPLES, [tenantId, subject, relation, object]);
  return changed;
}

/**
 * A tenant-level removal (#1184): the tombstone, the principal's removal fence (raised whether or
 * not anything was held, so a removal of someone whose add is on its way still wins), and the admin
 * row, written only when something changed. The time is minted here, in the unit.
 */
export function revokeAndFenceIn(store: TupleStore, tenantId: string, principal: string, relation: string, object: string, row: TupleAdminEntry): boolean {
  const at = store.now();
  const changed = revokeTenantTupleIn(store, tenantId, `principal:${principal}`, relation, object, at);
  store.sql.exec(RAISE_MEMBERSHIP_FENCE_SQL, tenantId, principal, at);
  store.touched?.(MEMBERSHIP_FENCES, [tenantId, principal]);
  if (changed) store.admin({ ...row, at });
  return changed;
}

/**
 * `assignRole` at the tenant node (#2526): the role's reservation judged against the role as stored
 * (`reserved`: a role mixing system-reserved keys with others is refused, #2430), then the tuple and
 * its admin row. A refusal writes nothing. A role not defined here is not judged.
 */
export function assignTenantRoleIn(
  store: TupleStore,
  tenantId: string,
  principal: string,
  roleKey: string,
  reserved: readonly string[],
  audit: TupleAdminEntry,
): { refused?: string } {
  const role = reserved.length > 0 ? readRole(store.sql, tenantId, roleKey) : undefined;
  const refused = role ? reservedRoleRefusal(role, new Set(reserved), 'platform') : null;
  if (refused) return { refused };
  writeTenantTupleIn(store, tenantId, `principal:${principal}`, `role:${roleKey}`, `tenant:${tenantId}`, null);
  store.admin(audit);
  return {};
}

/**
 * A membership change as one unit (#1184, `HostAdmin.applyMembership`): an add's removal fence, the
 * role (and its reservation, #2430), the bound (`boundedBy` covering every permission the role
 * carries, against the tuples and the role as they stand now), the org when the change names one
 * (#2047: bounded by `boundedBy`'s own live membership of it), then the writes and their admin rows.
 */
export function applyMembershipIn(
  store: TupleStore,
  change: MembershipChange,
  row: TupleAdminEntry,
  orgRow: TupleAdminEntry | undefined,
  reserved: readonly string[],
): MembershipChangeResult {
  const { tenantId, principal, roleKey, boundedBy, orgId } = change;
  const reader = tenantDirectoryReaderOver(store.sql, () => store.now());
  if (change.op === 'add') {
    const fence = store.sql.exec(MEMBERSHIP_FENCE_SINCE_SQL, tenantId, principal, change.unlessRemovedSince).toArray()[0] as
      | { removed_at: string }
      | undefined;
    if (fence) return { applied: false, removedAt: fence.removed_at };
  }
  const role = readRole(store.sql, tenantId, roleKey);
  if (!role) return { applied: false, unknownRole: roleKey };
  const refused = change.op === 'add' ? reservedRoleRefusal(role, new Set(reserved), 'person') : null;
  if (refused) return { applied: false, reserved: refused };
  const bound = tenantCoverage(reader, tenantId, boundedBy, role.permissions);
  if (!bound.covered) return { applied: false, missing: bound.missing };
  const org = orgId ? { orgId, row: orgRow, ...orgChangeBound(reader, tenantId, { ...change, orgId }) } : undefined;
  if (org) {
    if (!org.row) throw new Error('applyMembership: an org change needs its audit row');
    if (!store.orgKnown(tenantId, org.orgId)) return { applied: false, unknownOrg: org.orgId };
    if (!org.bounded) return { applied: false, notMember: org.orgId };
  }
  if (change.op === 'remove') {
    const roleTaken = revokeAndFenceIn(store, tenantId, principal, `role:${roleKey}`, `tenant:${tenantId}`, row);
    const orgLeft =
      !!org && revokeAndFenceIn(store, tenantId, principal, 'member', `org:${org.orgId}`, { ...org.row!, before: { principal, orgId: org.orgId } });
    return { applied: true, changed: roleTaken || orgLeft };
  }
  const at = store.now();
  writeTenantTupleIn(store, tenantId, `principal:${principal}`, `role:${roleKey}`, `tenant:${tenantId}`, null);
  store.admin({ ...row, at });
  if (org?.bounded) {
    writeTenantTupleIn(store, tenantId, `principal:${principal}`, 'member', `org:${org.orgId}`, org.expiresAt);
    store.admin({ ...org.row!, after: memberAddedAudit(principal, org.orgId, org.expiresAt), at });
  }
  return { applied: true };
}

/**
 * K-82's rollback copy as one unit (`HostAdmin.copyScopeMembership`): the position held for the
 * person and scope, each role's reservation (#2430: the copy seats a person's role), then the
 * person's tenant-node roles set to the scope's, the position recorded, and the admin row when a role
 * moved. No bound and no fence: the scope decided, and a role taken here is tombstoned without one.
 */
export function copyMembershipIn(
  store: TupleStore,
  copy: MembershipCopy,
  row: TupleAdminEntry,
  reserved: readonly string[],
): MembershipCopyResult {
  const { tenantId, scopeId, principal, position, roles } = copy;
  const held = (store.sql.exec(MEMBERSHIP_COPY_POSITION_SQL, tenantId, scopeId, principal).toArray()[0] as { position: string } | undefined)?.position ?? null;
  if (!copyIsLater(held, position)) return { applied: false, heldAt: held! };
  const reservedKeys = new Set(reserved);
  for (const roleKey of roles) {
    const role = readRole(store.sql, tenantId, roleKey);
    if (!role) return { applied: false, unknownRole: roleKey };
    const refused = reservedRoleRefusal(role, reservedKeys, 'person');
    if (refused) return { applied: false, reserved: refused };
  }
  const heldRoles = tenantTupleRows(store.sql, tenantId, `principal:${principal}`, 'role:')
    .filter((t) => t.revoked_at === null)
    .flatMap((t) => tenantRoleKeyOf(t.relation, t.object, tenantId) ?? [])
    .sort();
  const plan = membershipCopyPlan(heldRoles, roles);
  const at = store.now();
  for (const roleKey of plan.grant) writeTenantTupleIn(store, tenantId, `principal:${principal}`, `role:${roleKey}`, `tenant:${tenantId}`, null);
  for (const roleKey of plan.revoke) revokeTenantTupleIn(store, tenantId, `principal:${principal}`, `role:${roleKey}`, `tenant:${tenantId}`, at);
  store.sql.exec(RECORD_MEMBERSHIP_COPY_SQL, tenantId, scopeId, principal, position);
  store.touched?.(MEMBERSHIP_COPIES_TABLE, [tenantId, scopeId, principal]);
  if (plan.grant.length > 0 || plan.revoke.length > 0) {
    store.admin({
      ...row,
      before: { principal, roles: heldRoles },
      after: { principal, roles: [...new Set(roles)].sort(), scopeId, position },
      at,
    });
  }
  return { applied: true, granted: plan.grant, revoked: plan.revoke };
}

// -- step 3e: the units a cut-over tenant's object runs first -----------------

/**
 * One unit of a cut-over family (tuples and fences, then orgs, then entitlements, then identity links,
 * then connect links, then a connection's record, credential, keys and state, then its grants, then a scope, then a hostname binding), as the directory hands it to a cut-over
 * tenant's object (`tupleFirst`). Whatever the directory alone holds is decided there first and handed
 * in: whether an org exists while orgs are still the directory's (`orgKnown`; an org is never removed
 * from a live tenant, so the answer cannot go stale; null once orgs are the object's, which then reads
 * its own), the system switches a `system:` grant is refused under (asked in the same exclusive step as
 * the write).
 */
export type TupleOp =
  | { kind: 'write'; subject: string; relation: string; object: string; expiresAt: string | null; audit: TupleAdminEntry | null }
  | { kind: 'assignRole'; principal: string; roleKey: string; reserved: string[]; audit: TupleAdminEntry }
  | { kind: 'membership'; change: MembershipChange; row: TupleAdminEntry; orgRow: TupleAdminEntry | null; reserved: string[]; orgKnown: boolean | null }
  | { kind: 'revokeAndFence'; principal: string; relation: string; object: string; row: TupleAdminEntry }
  // The third family: orgs, judged in the object.
  | { kind: 'orgTuple'; orgId: string; subject: string; relation: string; object: string; expiresAt: string | null; audit: TupleAdminEntry }
  | { kind: 'createOrg'; orgId: string; slug: string; name: string; createdAt: string; audit: TupleAdminEntry | null }
  // The fourth family: entitlements, merged and judged a no-op in the object. The admin row's
  // `before`/`after` are filled here from what the unit read and wrote, as the directory fills them.
  | { kind: 'grantEntitlement'; key: string; input: EntitlementGrantInput; actor: string; audit: TupleAdminEntry | null }
  | { kind: 'revokeEntitlement'; key: string; audit: TupleAdminEntry | null }
  // The fifth family: identity links, judged a no-op or a conflict in the object.
  | { kind: 'linkIdentity'; provider: string; externalId: string; principal: string; scopeId: string | null; createdAt: string; audit: TupleAdminEntry | null }
  | { kind: 'unlinkIdentity'; principal: string; audit: TupleAdminEntry | null }
  | { kind: 'scopeIdentityLink'; provider: string; externalId: string; principal: string; scopeId: string; audit: TupleAdminEntry | null }
  // The sixth family: connect links, minted, revoked, spent and restored in the object with the
  // kernel's statements. Each admin row is completed here from what the move changed.
  | { kind: 'mintConnectLink'; row: ConnectLinkMint; audit: TupleAdminEntry }
  | { kind: 'revokeConnectLink'; key: ConnectLinkKeyRow; audit: TupleAdminEntry }
  | { kind: 'consumeConnectLink'; input: ConnectLinkConsumeInput; now: string; audit: TupleAdminEntry }
  | { kind: 'restoreConnectLink'; key: ConnectLinkKeyRow; now: string; audit: TupleAdminEntry }
  // The seventh family: a connection's record, sealed credential, sealing keys and connector state
  // (`directory-tenant-connections.ts`), judged in the object; the eighth, its grants, the same way.
  | { kind: 'connection'; op: ConnectionOp }
  // The ninth family: a scope's row (`directory-tenant-scopes.ts`), judged in the object; what the
  // directory alone holds was judged in its exclusive step, and what it alone writes rides as `carry`.
  | { kind: 'scope'; op: ScopeOp }
  // The tenth family: a hostname binding (`directory-tenant-hostnames.ts`); whether the name is free was
  // judged in the directory's exclusive step, and the object records the registry claim with the row.
  | { kind: 'hostname'; op: HostnameOp }
  // The eleventh family: a lifecycle write (`directory-tenant-lifecycle.ts`).
  | { kind: 'lifecycle'; op: LifecycleOp }
  // The twelfth family: a store, a subject's key, a support session (`directory-tenant-records.ts`).
  | { kind: 'record'; op: RecordOp }
  // The thirteenth family: a kill switch's record, an owed erasure (`directory-tenant-switches.ts`).
  | { kind: 'switch'; op: SwitchOp }
  // The fourteenth family: an entry of a scope's script copies (`directory-tenant-copies.ts`).
  | { kind: 'copy'; op: CopyOp }
  // The fifteenth family: an app's named environment (`directory-tenant-environments.ts`).
  | { kind: 'environment'; op: EnvironmentOp }
  // The sixteenth family: the tenant's failures, runs, usage, markup and findings (`directory-tenant-ledgers.ts`).
  | { kind: 'ledger'; op: LedgerOp }
  // The seventeenth family: what its scopes take up, and the objects they are in (`directory-tenant-storage.ts`).
  | { kind: 'storage'; op: StorageOp }
  // The eighteenth family: the tenant's own row and its apps' bindings (`directory-tenant-row.ts`).
  | { kind: 'tenantRow'; op: TenantRowOp }
  // The nineteenth family: K-82's rollback copy (`copyMembershipIn`), its position beside the tuples it
  // sets; and a support grant (`directory-tenant-support-grants.ts`).
  | { kind: 'membershipCopy'; copy: MembershipCopy; row: TupleAdminEntry; reserved: string[] }
  | { kind: 'supportGrant'; op: SupportGrantOp }
  // The twentieth family: the tenant's daily meter readings (`directory-tenant-meter-days.ts`).
  | { kind: 'meterDay'; op: MeterDayOp };

/**
 * What each op answers: `write` nothing, `assignRole` its refusal, `membership` its result,
 * `revokeAndFence` whether it changed, `orgTuple` nothing or an unknown org, `createOrg` whether it
 * created or the slug's conflict (refusals cross the hop as data, so their code survives it),
 * `grantEntitlement` its before/after, `revokeEntitlement` the row it removed, `linkIdentity` whether it
 * linked or the binding's conflict, `unlinkIdentity` whether it removed anything, a connect-link move
 * the link it moved (`null` for none; a revocation with whether it changed it), a consume its outcome,
 * a connection unit its `connection` answer (`ConnectionOpResult`).
 */
export type TupleOpResult =
  | Record<string, never>
  | { refused?: string }
  | MembershipChangeResult
  | { changed: boolean }
  | { unknownOrg?: true }
  | { created: boolean }
  | { conflict: string }
  | { grant: EntitlementGrantResult }
  | { revoked: EntitlementRow | null }
  | { linked: boolean }
  | { unlinked: boolean }
  | { scoped: boolean }
  | { connectLink: ConnectLink | null }
  | { connectLinkMove: { link: ConnectLink; changed: boolean } | null }
  | { consumed: ConnectLinkConsume }
  | ConnectionOpResult
  | ScopeOpResult
  | HostnameOpResult
  | LifecycleOpResult
  | RecordOpResult
  | SwitchOpResult
  | CopyOpResult
  | EnvironmentOpResult
  | LedgerOpResult
  | StorageOpResult
  | TenantRowOpResult
  | MembershipCopyResult
  | SupportGrantOpResult
  | MeterDayOpResult;

/** A connect-link unit names its tenant in its key: one of another tenant's is not this object's to run. */
function sameTenant(tenantId: string, named: string): void {
  if (named !== tenantId) throw new Error(`a connect link of ${named} is not ${tenantId}'s`);
}

/** Run one op in the caller's transaction. */
export function runTupleOp(store: TupleStore, tenantId: string, op: TupleOp): TupleOpResult {
  switch (op.kind) {
    case 'write':
      writeTenantTupleIn(store, tenantId, op.subject, op.relation, op.object, op.expiresAt);
      if (op.audit) store.admin(op.audit);
      return {};
    case 'assignRole':
      return assignTenantRoleIn(store, tenantId, op.principal, op.roleKey, op.reserved, op.audit);
    case 'membership':
      if (op.change.tenantId !== tenantId) throw new Error(`a membership change of ${op.change.tenantId} is not ${tenantId}'s`);
      return applyMembershipIn(store, op.change, op.row, op.orgRow ?? undefined, op.reserved);
    case 'revokeAndFence':
      return { changed: revokeAndFenceIn(store, tenantId, op.principal, op.relation, op.object, op.row) };
    case 'orgTuple':
      if (!store.orgKnown(tenantId, op.orgId)) return { unknownOrg: true };
      writeTenantTupleIn(store, tenantId, op.subject, op.relation, op.object, op.expiresAt);
      store.admin(op.audit);
      return {};
    case 'createOrg': {
      let created: boolean;
      try {
        created = createOrgIn(store, op.orgId, tenantId, op.slug, op.name, op.createdAt);
      } catch (err) {
        // Thrown before any write: answered as data, so the directory rethrows it with its code.
        if ((err as { code?: unknown }).code === 'conflict') return { conflict: (err as Error).message };
        throw err;
      }
      if (created && op.audit) store.admin(op.audit);
      return { created };
    }
    case 'grantEntitlement': {
      const grant = grantEntitlementIn(store, tenantId, op.key, op.input, op.actor, store.now());
      if (grant.changed && op.audit) {
        store.admin({
          ...op.audit,
          before: grant.before ? entitlementAuditOf(op.key, grant.before) : null,
          after: { ...entitlementAuditOf(op.key, grant.after), ...(op.input.note !== undefined ? { note: op.input.note } : {}) },
        });
      }
      return { grant };
    }
    case 'revokeEntitlement': {
      const revoked = revokeEntitlementIn(store, tenantId, op.key);
      if (revoked && op.audit) store.admin({ ...op.audit, before: entitlementAuditOf(op.key, revoked) });
      return { revoked };
    }
    case 'linkIdentity': {
      let linked: boolean;
      try {
        linked = linkIdentityIn(store, op.provider, op.externalId, op.principal, tenantId, op.scopeId, op.createdAt);
      } catch (err) {
        // Thrown before any write: answered as data, so the directory rethrows it with its code.
        if ((err as { code?: unknown }).code === 'conflict') return { conflict: (err as Error).message };
        throw err;
      }
      if (linked && op.audit) store.admin(op.audit);
      return { linked };
    }
    case 'unlinkIdentity': {
      const unlinked = unlinkIdentityIn(store, tenantId, op.principal);
      if (unlinked && op.audit) store.admin(op.audit);
      return { unlinked };
    }
    case 'scopeIdentityLink': {
      const scoped = scopeIdentityLinkIn(store, tenantId, op.provider, op.externalId, op.principal, op.scopeId);
      if (scoped && op.audit) store.admin(op.audit);
      return { scoped };
    }
    case 'mintConnectLink':
      sameTenant(tenantId, op.row.tenantId);
      return { connectLink: mintConnectLinkIn(store, op.row, op.audit) };
    case 'revokeConnectLink':
      sameTenant(tenantId, op.key.tenantId);
      return { connectLinkMove: revokeConnectLinkIn(store, op.key, op.audit) ?? null };
    case 'consumeConnectLink':
      sameTenant(tenantId, op.input.tenantId);
      return { consumed: consumeConnectLinkIn(store, op.input, op.now, op.audit) };
    case 'restoreConnectLink':
      sameTenant(tenantId, op.key.tenantId);
      return { connectLink: restoreConnectLinkIn(store, op.key, op.now, op.audit) ?? null };
    case 'scope': {
      const carry = store.carry;
      if (!carry) throw new Error('a scope unit runs only where its carried writes are kept');
      return runScopeOp({ sql: store.sql, admin: (entry) => store.admin(entry), carry, touched: store.touched }, tenantId, op.op);
    }
    case 'hostname':
      return runHostnameOp({ sql: store.sql, admin: (entry) => store.admin(entry), touched: store.touched }, tenantId, op.op);
    case 'lifecycle': {
      const carry = store.carry;
      if (!carry) throw new Error('a lifecycle unit runs only where its carried writes are kept');
      return runLifecycleOp({ sql: store.sql, admin: (entry) => store.admin(entry), carry, touched: store.touched }, tenantId, op.op);
    }
    case 'record':
      return runRecordOp({ sql: store.sql, admin: (entry) => store.admin(entry), touched: store.touched }, tenantId, op.op);
    case 'switch': {
      const own = { sql: store.sql, admin: (entry: TupleAdminEntry) => store.admin(entry), touched: store.touched };
      return runSwitchOp(own, tenantId, op.op, (scopeId) => clearScopeReceiptIn(own, scopeId));
    }
    case 'copy':
      return runCopyOp({ sql: store.sql, admin: (entry) => store.admin(entry), touched: store.touched }, tenantId, op.op);
    case 'environment':
      return runEnvironmentOpFor({ sql: store.sql, admin: (entry) => store.admin(entry), touched: store.touched }, tenantId, op.op);
    case 'ledger':
      return runLedgerOp({ sql: store.sql, admin: (entry) => store.admin(entry), touched: store.touched }, tenantId, op.op);
    case 'storage':
      return runStorageOp({ sql: store.sql, touched: store.touched }, tenantId, op.op);
    case 'tenantRow':
      return runTenantRowOp({ sql: store.sql, admin: (entry) => store.admin(entry), touched: store.touched }, tenantId, op.op);
    case 'membershipCopy':
      if (op.copy.tenantId !== tenantId) throw new Error(`a membership copy of ${op.copy.tenantId} is not ${tenantId}'s`);
      return copyMembershipIn(store, op.copy, op.row, op.reserved);
    case 'supportGrant':
      return runSupportGrantOp({ sql: store.sql, admin: (entry) => store.admin(entry), touched: store.touched }, tenantId, op.op);
    case 'meterDay':
      return runMeterDayOp({ sql: store.sql, touched: store.touched }, tenantId, op.op);
    case 'connection':
      return runConnectionOp(store, (entry) => store.admin(entry), tenantId, op.op, (subject, relation, object, expiresAt) =>
        writeTenantTupleIn(store, tenantId, subject, relation, object, expiresAt),
      );
    default:
      // An op this build does not know (a newer directory against an older object) writes nothing.
      throw new Error(`unknown tuple op ${(op as { kind: string }).kind}`);
  }
}

/** The family's reads, as the directory asks a cut-over tenant's object (`tupleRead`). */
export type TupleRead =
  | { kind: 'tuples'; subject: string; relationPrefix: string }
  | { kind: 'dump' }
  | { kind: 'members'; object: string; includeRevoked: boolean }
  | { kind: 'held'; switchKind: SwitchKind; keys: string[]; now: string }
  | { kind: 'org'; orgId: string }
  | { kind: 'orgs' }
  | { kind: 'entitlements' }
  | { kind: 'holdsEntitlement'; key: string; now: string }
  | { kind: 'identity'; provider: string; externalId: string }
  | { kind: 'identities' }
  | { kind: 'connectLink'; key: ConnectLinkKeyRow }
  | { kind: 'connectLinks'; filter: ConnectLinkFilter; now: string }
  | { kind: 'connectionRead'; q: ConnectionRead }
  | { kind: 'scopeRead'; q: ScopeRead }
  | { kind: 'hostnameRead'; q: HostnameRead }
  | { kind: 'recordRead'; q: RecordRead }
  | { kind: 'switchRead'; q: SwitchRead }
  | { kind: 'copyRead'; q: CopyRead }
  | { kind: 'environmentRead'; q: EnvironmentRead }
  | { kind: 'ledgerRead'; q: LedgerRead }
  | { kind: 'storageRead'; q: StorageRead }
  | { kind: 'tenantRow' }
  | { kind: 'peerRead'; q: PeerRead }
  | { kind: 'supportGrantRead'; q: SupportGrantRead }
  | { kind: 'meterDayRead'; q: MeterDayRead };

export function runTupleRead(
  sql: SqlStorage,
  kernelSql: SwitchSql,
  tenantId: string,
  q: TupleRead,
):
  | PermissionTupleRow[]
  | MemberTupleRow[]
  | string[]
  | OrgRow
  | OrgRow[]
  | EntitlementRow[]
  | IdentityRow[]
  | ConnectLink
  | ConnectLink[]
  | { principal: string; scopeId: string | null }
  | ReturnType<typeof runConnectionRead>
  | ReturnType<typeof runScopeRead>
  | HostnameRow[]
  | HostnameRow
  | KeptAddresses
  | RecordReadResult
  | SwitchReadResult
  | ReturnType<typeof runCopyRead>
  | EnvironmentReadResult
  | LedgerReadResult
  | StorageReadResult
  | ReturnType<typeof readTenantRowIn>
  | PeerReadResult
  | ReturnType<typeof runSupportGrantRead>
  | ReturnType<typeof runMeterDayRead>
  | boolean
  | null {
  switch (q.kind) {
    case 'tuples':
      return tenantTupleRows(sql, tenantId, q.subject, q.relationPrefix);
    case 'dump':
      return dumpTenantTupleRows(sql, tenantId);
    case 'members':
      return listMemberRows(sql, tenantId, q.object, q.includeRevoked);
    case 'held':
      return tenantHeldOf(kernelSql, q.switchKind, tenantId, q.keys, q.now);
    case 'org':
      return readOrgRow(sql, tenantId, q.orgId) ?? null;
    case 'orgs':
      return listOrgRows(sql, tenantId);
    case 'entitlements':
      return listEntitlementRows(sql, tenantId);
    case 'holdsEntitlement':
      return holdsEntitlement(sql, tenantId, q.key, q.now);
    case 'identity':
      // An unlinked subject is answered null: `undefined` is not a value every hop keeps.
      return resolveIdentityIn(sql, tenantId, q.provider, q.externalId) ?? null;
    case 'identities':
      return dumpIdentityRows(sql, tenantId);
    case 'connectLink':
      sameTenant(tenantId, q.key.tenantId);
      // An absent link is answered null: `undefined` is not a value every hop keeps.
      return readConnectLinkIn(sql, q.key) ?? null;
    case 'connectLinks':
      sameTenant(tenantId, q.filter.tenantId);
      return listConnectLinksIn(sql, q.filter, q.now);
    case 'connectionRead':
      return runConnectionRead(sql, tenantId, q.q);
    case 'scopeRead':
      return runScopeRead(sql, tenantId, q.q);
    case 'hostnameRead':
      return runHostnameRead(sql, tenantId, q.q);
    case 'recordRead':
      return runRecordRead(sql, tenantId, q.q);
    case 'switchRead':
      return runSwitchRead(sql, tenantId, q.q);
    case 'copyRead':
      return runCopyRead(sql, tenantId, q.q);
    case 'environmentRead':
      return runEnvironmentRead(sql, tenantId, q.q);
    case 'ledgerRead':
      return runLedgerRead(sql, tenantId, q.q);
    case 'storageRead':
      return runStorageRead(sql, tenantId, q.q);
    case 'tenantRow':
      return readTenantRowIn(sql, tenantId);
    case 'peerRead':
      return runPeerRead(sql, kernelSql, tenantId, q.q);
    case 'supportGrantRead':
      return runSupportGrantRead(sql, tenantId, q.q);
    case 'meterDayRead':
      return runMeterDayRead(sql, tenantId, q.q);
  }
}
