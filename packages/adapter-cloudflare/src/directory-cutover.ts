/**
 * Step 3e of the directory split (K-68, directory split; rfc/tenant-scale.md §12): CUT OVER, per tenant.
 * A tenant whose comparison (3d) verified reads the cut-over tables from its own directory object, and
 * writes them there FIRST; the one directory (`ControlPlaneDO`) is still written, after the object,
 * as the fallback. A tenant whose flag is off, or that never verified, runs exactly as before.
 *
 * **What moves.** `CUTOVER_TABLES`, family by family:
 * - role definitions (`_substrat_roles`): `defineRoleOrRefusal` (and the legacy `defineRole`) write
 *   them first in the object, and `listRoles` (one tenant's) and `getRole` read them there;
 * - memberships and tenant-level grants (`_substrat_tenant_tuples`) with the removal fences beside them
 *   (`_substrat_membership_fences`): every unit that writes them (`writeTenantTuple`, `assignTenantRole`,
 *   `writeOrgTenantTuple`, `writeTenantSystemGrant`, `applyMembership`, `revokeAndFence`, a tenant-level
 *   `grantConnectionInDirectory`) runs in the object first (`directory-tenant-tuples.ts`), and every
 *   read of them (`tenantTuples`, `dumpTenantTuples`, `listMembers`, `tenantHeldOf`) is answered there;
 * - organizations (`orgs`, `directory-tenant-orgs.ts`): `createOrg` and `insertOrg` write them first in
 *   the object, `readOrg` and `listOrgs` read them there, and a unit naming an org (`writeOrgTenantTuple`,
 *   `applyMembership`) asks the object's own rows whether it exists;
 * - entitlements (`_substrat_entitlements`, `directory-tenant-entitlements.ts`): `grantEntitlement` and
 *   `revokeEntitlement` merge, judge and write them first in the object, with their admin row's
 *   `before`/`after`; `listEntitlements` (which the scopes' projection reads), `tenantHoldsEntitlement`
 *   and one tenant's `meterRows` read them there. The fleet's `meterRows` still reads the directory;
 * - identity links (`_substrat_identities`, `directory-tenant-identities.ts`): `linkIdentity` and
 *   `unlinkIdentity` judge and write them first in the object, and `resolveIdentity` and
 *   `dumpTenantIdentities` (which the scopes' identity projection reads) read them there. The
 *   cross-tenant login reads (`identityTenants`, `identityMemberships`) read every tenant's links at
 *   once, which no tenant's object holds, so they still read the directory's copy: for a cut-over
 *   tenant it is the fallback, behind the object only by a write still owed;
 * - connect links (`_substrat_connect_links`, `directory-tenant-connect-links.ts`): `insertConnectLink`,
 *   `revokeConnectLink`, `consumeConnectLink` and `restoreConnectLink` run the kernel's statements first
 *   in the object, with each move's admin row, and `readConnectLink` and `listConnectLinks` read them
 *   there. Every one is keyed by the tenant;
 * - a connection's record, sealed credential, sealing keys and connector state (`_substrat_connections`,
 *   `_substrat_connection_secrets`, `_substrat_connection_keys`, `_substrat_connector_state`,
 *   `directory-tenant-connections.ts`): every unit that writes them (`insertConnection`,
 *   `updateConnectionSecret`, `selectConnectorReleaseAndAudit`, `revokeConnection`, `insertConnectionKey`, `recordConnectionUse`, and the
 *   three connector-state writes) runs first in the object, and every read of one tenant's (`readConnection`,
 *   `readConnectionKeys`, `listConnections` naming a tenant, `readLiveConnection`, the connector-state
 *   reads) is answered there. They are addressed by connection id: the directory routes an id to its
 *   tenant from its own copy (a connection's tenant never changes), or, for one the object created whose
 *   fallback has not landed, from the route it recorded before asking (`directory_mirror_cutover_connections`).
 *   The fleet's `listConnections` (the sweep) still reads the directory's copy, the fallback;
 * - a connection's grants (`_substrat_connection_grants`, `directory-tenant-connections.ts`): `grantConnectionInDirectory`,
 *   `revokeConnectionGrantInDirectory` and a revocation's cascade judge and write them first in the object,
 *   and `listConnectionGrants` (the provision gather) reads them there. The table declares no primary key,
 *   so the dual-write keyed it by rowid, which two stores cannot both assign; it is keyed instead by what a
 *   row holds, (connection, permission, target) with `''` for a tenant-wide target (`MIRROR_DECLARED_KEYS`),
 *   the key its unique index already holds in both. A scope node's scope is still the directory's: it is
 *   read there and handed in, in one exclusive step. For a tenant flipped before this family the grants
 *   stay the directory's, and a revocation's cascade to them rides the object's write (`CarriedWrite`).
 * - scopes (`scopes`, `directory-tenant-scopes.ts`): every unit that writes them (`provisionScope`,
 *   `setMigrationState`, `transitionScopeOrRefusal`, `archiveScopeFamilyOrRefusal`, `setScopeExpiresAt`,
 *   `keepAlivePendingScopeCopy`, a move of its binding or route, `markScopeStoresFenced`,
 *   `beginScopeScriptReap`, `claimSubjectErasure`, `markScopeProvisioned`, `deleteScopeDirectory`, and a
 *   switch call's receipt clear) runs first in the object, and one tenant's reads (`getScopeRecord`,
 *   `listScopes` naming a tenant, `childScopeIds`) are answered there. Each write is one exclusive step:
 *   what only the directory holds (the tenant's status, the serving script, the copy ledger, a named
 *   environment, an owed switch) is judged here and handed in, and what only it writes beside the row
 *   (peer bindings, switch records, deliveries, storage, the lifecycle revision, hostname bindings, a
 *   confirmed copy move) rides the object's write (`CarriedWrite`). A scope id is routed to its tenant
 *   as a connection's is (`directory_mirror_cutover_scopes`). The fleet's reads (the sweeps, a promote's
 *   scope types, the per-request access gate) still read the directory's copy, the fallback; a directory
 *   write fenced on a scope's column (a copy ledger entry, an un-delete) waits for that copy to be level
 *   (`directory_mirror_cutover_behind`), since it would otherwise decide on a row the object moved on from.
 * - hostname bindings (`hostnames`, `directory-tenant-hostnames.ts`): a bind, a status or issuance step and
 *   an unbind (`bindHostnameInDirectory`, `setHostnameStatus`, `setHostnameIssuance`, `deleteHostname`) run
 *   first in the object, and so does the release of a removed scope's bindings (`deleteScopeDirectory`);
 *   one tenant's list (`listHostnames` naming a tenant) is answered there. A name is unique across the
 *   fleet, and its CLAIM stays where it was: the directory judges whether it is free, in the same exclusive
 *   step as a scope write, after bringing level the copy of every tenant that may hold it (the holder an
 *   owed bind routed it to, `directory_mirror_cutover_hostnames`). A name reclaimed from another tenant's
 *   released scope is removed from that tenant first, in its own object when it is cut over. The object
 *   records the registry crossing (a claim for a row it did not hold, a release for one it removed) with
 *   the row, as 3b's dual-write does for a row it applies, and the drain that lands the row marks the
 *   tenant's claims due, so the mirror's flush settles them. The router's route read stays on the copy.
 * - lifecycle rows (`lifecycle_revisions`, `scope_lifecycle_receipts`, `scope_tenant_asks`,
 *   `scope_lifecycle_failures`, `directory-tenant-lifecycle.ts`): a scope's transition is counted in the
 *   object with its row, and a removed or reaped scope's rows go there with it; a delivery's receipt, ask and
 *   failure (`recordLifecycleReceipt`, `recordTenantAsks`, `recordLifecycleFailure`) run first in the object,
 *   and so does a change of the tenant's status (`setTenantStatus`), whose own row is still the directory's and
 *   rides the write (`CarriedWrite`). The delivery walk (`lifecycleTargets`) joins the registry's rows, so it is
 *   answered from the directory's copy, brought level first for one tenant's.
 * - the ledgers nothing else is joined to (`tenant_stores`, `blob_stores`, `_substrat_subject_keys`,
 *   `_substrat_impersonations`, `directory-tenant-records.ts`): a minted store, an erasable subject's key and
 *   its shred, and a support session are written first in the object and one tenant's read there; whether
 *   the tenant may be given a store is judged in the directory, which holds its status. The fleet's lists
 *   still read the directory's copy.
 * - kill switches and owed work (`_substrat_system_switches`, `_substrat_peer_switches`, `_substrat_switch_owed`,
 *   `_substrat_dependent_erasures`, `directory-tenant-switches.ts`): a switch call's record, its owed mark and the
 *   scope's cleared receipt are one transaction in the object, and a reaped or removed scope's go with it. A
 *   switch write leaves the copy behind like a scope's, since the directory reads the marks when it records a
 *   provision. The fleet's read of switched-off schedules and the pass over owed erasures read the copy.
 * - the ledger of script copies (`scope_script_copies`, `directory-tenant-copies.ts`): an entry is opened,
 *   renewed, claimed and settled first in the object, and a move that confirms one settles it there with the
 *   scope's row. The fleet's claim of expired leases is split per cut-over tenant. Which tenants have one due,
 *   and the fleet's list, read the copy.
 * - an app's named environments and their secrets (`app_environments`, `environment_secrets`,
 *   `directory-tenant-environments.ts`): written and listed in the object. A serve is judged there on the two
 *   versions' digests, the registry's, which the directory hands in. Routing, the peer call's target and the
 *   delivery relay join the registry's rows, so they read the copy. Both families leave the copy behind like a
 *   scope's write, since a move and a reap are judged on it.
 * - the tenant's ledgers (`_substrat_ops_failures`, `_substrat_sweep_runs`, `_substrat_model_usage`,
 *   `_substrat_build_usage`, `_substrat_markup_schedule`, `_substrat_findings`, `_substrat_finding_rules`,
 *   `directory-tenant-ledgers.ts`): recorded, judged, redacted and pruned in the object, a finding with its
 *   evidence. A failure's grouped issue and the staff half of its pair are the platform's and ride its write
 *   (`CarriedWrite`); one the object could not be asked to record is kept as the platform's row. A row with
 *   no tenant stays here. The fleet's lists and the issue's evidence read the copy; a retention here skips a
 *   cut-over tenant's copy (`cutOverTenantsSql`) and asks its object when that copy shows expired rows.
 * - what its scopes take up (`_substrat_scope_storage`, `_substrat_scope_storage_attempts`,
 *   `_substrat_scope_store_storage`, `_substrat_scope_attachment_storage`) and the objects they are in
 *   (`_substrat_scope_objects`, `_substrat_scope_object_reads`), `directory-tenant-storage.ts`: a pass hands each
 *   tenant its own readings, pruned as the ledgers are. Which scope is due one is the fleet's to ask, of the copy.
 *   The cost days an object id attributes are the directory's and ride its write (`CarriedWrite`).
 * - the tenant's own row and its apps' bindings (`tenants`, `peer_bindings`, `directory-tenant-row.ts`): its name,
 *   status and serving hold, and which install each app calls. A tenant is created in the directory, whose claims
 *   its id and slug are, and handed back to it before it is reaped. Routing and the peer call's target join the
 *   registry's rows, so they read the copy, which is left behind like a scope's write and levelled when judged on.
 * - K-82's rollback copy positions and the tenant's support grants (`_substrat_membership_copies`,
 *   `_substrat_support_grants`), the nineteenth family. `copyScopeMembership` sets the person's tenant-node
 *   roles and records the copy's position in one unit in the object, beside the tuples it sets; a tenant flipped
 *   on before this family is refused the copy, since its positions are still here and its tuples are not.
 *   A support grant is given, revoked, listed and read under in the object (`directory-tenant-support-grants.ts`);
 *   which team develops the app is the registry's (`verticals`), read here and handed in.
 * - the tenant's daily meter readings (`_substrat_meter_days`, `_substrat_meter_days_woken`,
 *   `directory-tenant-meter-days.ts`), the twentieth family. The pass takes the day here, over every tenant
 *   that is not cut over, and asks each cut-over tenant's object for its row, read from what the object
 *   holds; a first wake's reading, one tenant's list and the retention run there too. Which days the pass
 *   took (`_substrat_meter_day_takes`) is the registry's and stays here. The fleet's list and the dual
 *   run's comparison read the copy.
 * Everything else the tenant owns is still read and decided in the directory and copied to the object
 * by 3b's dual-write. A family moves by adding its tables here, its reads and writes to the object, and
 * its dispatch in `ControlPlaneDO`; the triggers and the drop below then hold it without more code.
 *
 * **A tenant's tables are frozen at its flip on** (the flag's `tables`; none recorded reads as role
 * definitions alone, a flip from before the second family). The triggers, the `first` drop and the
 * drain read the tenant's own list, so a deploy that adds a family never widens a tenant already on:
 * a revocation still in the dual-write's outbox for it would otherwise be dropped as `first`.
 *
 * **What only the directory holds** is decided there and handed to the object's unit: whether an org
 * exists, for a tenant whose flip moved no orgs (orgs are never removed from a live tenant, so the
 * answer cannot go stale); the system switches
 * a `system:` grant is refused under, and the connection a connection grant names, are read in the same
 * exclusive step (`ControlPlaneDO.exclusive`, no other call into the directory between the read, the
 * object's write and its fallback). A connection grant's record, still the directory's, is carried with
 * the owed write (`CarriedWrite`) and written by the fallback in the same transaction as the tuple.
 *
 * **Off by default.** `DIRECTORY_CUTOVER` unset (or `off`) installs nothing and no tenant can be
 * flipped. `on` lets staff flip a tenant, one at a time (`cutOver`). Switching it back off flips no
 * tenant at once: each one on is drained back to the directory by the alarm, as a flip off does.
 *
 * **The gate, in code** (`refusal`, in the same transaction as the flag's write): the switch is on;
 * 3b's dual-write is on for every table a tenant object holds; 3d's comparison is on and its last
 * finished comparison of this tenant verified, with nothing in flight and neither rows nor routing
 * entries truncated, after the last table was switched on, within `verifyMaxAgeMs`, and its receipt (`DirectoryVerify.receiptOf`)
 * shows every table the flip freezes in (`CUTOVER_TABLES`) compared; 3c's backfill filled it if it ran; the
 * tenant is `active`; nothing for it is queued in the dual-write's outbox or its claim work; and the
 * object holds nothing parked (asked just before).
 *
 * **Where the flag lives.** In the directory (`directory_mirror_cutover`, which every dispatch reads
 * in the call's own transaction, and which a restore keeps, like the dual-write's version) and in the
 * registry (`directory_tenant_cutover`, recorded after each flip and retried by the alarm until it
 * agrees). The directory dispatches on its own row, always: the triggers and the call's transaction
 * read it, and no read of another object can be inside one. Which of the two DECIDES a flip is
 * `DIRECTORY_CUTOVER_AUTHORITY`:
 * - `directory` (unset, the default): a flip is decided in the directory, as above, and only recorded in
 *   the registry afterwards;
 * - `registry`: a flip is asked of the registry first, as a WANT on the tenant's record (`wanted`, with a
 *   per-tenant `wanted_seq`), and the directory ADOPTS it, at the flip's own call and from its alarm
 *   (`pendingWants`), through the same gate and the same code as a flip decided here. What it made of
 *   the want goes back to the registry (`settled_seq`): adopted, or refused with the gate's reason
 *   (`refusal`). A want the directory could not reach a verdict on (an object that did not answer) stays
 *   pending and is adopted again; a want on that arrives while the tenant drains back stays pending until
 *   the drain completes. A refused want is not retried: staff ask again. The parity read reports a want
 *   not yet adopted (`pending`), one refused (`refused`), and an adopted want the directory has since
 *   moved away from on its own (`overridden`: the switch turned off drains every tenant back).
 *
 * **A write, while a tenant is on.** (1) The directory takes a mirror version (`takeMirrorVersion`).
 * (2) The object runs the same code the directory runs (`directory-tenant-roles.ts`) in its own
 * transaction, decides, stamps each key it wrote with that version, and records the write in its
 * owed ledger (`directory_mirror_owed`, numbered `seq`). (3) The directory applies every owed write
 * after the `seq` it last applied, in `seq` order, in one transaction with each one's admin row (the
 * fallback), and the object drops what the directory confirmed. A step-3 failure does not fail the
 * write, which the object has made: the alarm drains it. A failure in (2) fails the write.
 *
 * **What keeps the two from crossing.** While a tenant is on:
 * - a BEFORE trigger on each cut-over table refuses any directory write of that tenant's rows except
 *   the fallback apply (marked by `directory_mirror_cutover_applying`, inside its transaction): a path
 *   that would write the directory first is refused, not silently diverged;
 * - every dual-write batch and 3c page read for the tenant is flagged `first`, and the object drops its
 *   changes to the cut-over tables: the directory's copy can lag the object by an owed write, and must
 *   never overwrite it;
 * - a page read before the flip (unflagged) is older than the version each first write stamps, so it
 *   is stale for the keys the object wrote.
 * 3d keeps comparing; a key the object still owes the directory is in flight there, not a difference.
 *
 * **Flip off** (`draining`, then `off`). Reads stay on the object and writes stay object-first while
 * the directory drains every owed write; the flip completes, in one transaction, only when the object
 * owes nothing and no first write is running in this directory. The directory then serves everything
 * again: it was written all along, and is now complete. Batches read after it are unflagged again.
 *
 * **Writes in flight at a flip.** On: a directory write not yet copied to the object holds its rows in
 * the outbox, so the gate refuses until the dual-write has delivered it. A directory method that read
 * before the flip and writes a cut-over table after it is refused by the trigger, and its caller retries
 * (into the object). Off: a first write the object made whose fallback has not landed is in the owed
 * ledger; `draining` waits for it, so nothing the object accepted is lost when reads return.
 */
import { REGISTRY_OWNER, tenantOwnerOf } from '@substrat-run/kernel';
import { substratError, type RoleDefinition, type ScopeStatus, type TenantStatus } from '@substrat-run/contracts';
import type { ScopeCopyMoveConfirmation, ScopeObjectReadInput } from '@substrat-run/kernel';
import {
  MIRRORED_TABLES,
  NOT_MIRRORED,
  mirrorKeyWhereSql,
  mirrorOwnerRowsSql,
  quoteIdent,
  takeMirrorVersion,
  type DirectoryMirror,
  type MirrorChange,
} from './directory-mirror.js';
import { leavesClaimWork } from './directory-mirror-claims.js';
import { writeMirrorChange } from './directory-mirror-apply.js';
import type { ComparisonReceipt, DirectoryVerify } from './directory-mirror-verify.js';
import type { RoleFilterRows, RoleReservation, RoleRow } from './directory-tenant-roles.js';
import type { TupleOp, TupleOpResult, TupleRead } from './directory-tenant-tuples.js';
import type { OpsFailureRow } from './control-plane-do.js';
import { DIRECTORY_OBJECT_REWIND_REFUSED, type DirectoryObjectRewindInput, type DirectoryObjectRewound } from './directory-object-rewind.js';

/**
 * The tables a cut-over tenant's object writes first and serves, family by family, in the order they
 * moved: role definitions (the first family), then the tenant's tuples and the removal fences beside
 * them (memberships and tenant-level grants), then its organizations, then its entitlements, then its
 * identity links, then its connect links, then a connection's record, sealed credential, sealing keys and
 * connector state, then a connection's grants, then its scopes, then its hostname bindings, then its lifecycle rows, then its stores, erasure keys and support sessions, then its switch records and owed work, then its script copies, then its environments, then its ledgers of failures, runs, usage, markup and findings, then what its scopes take up, then its own row and its apps' bindings, then K-82's rollback copy positions and its support grants, then its daily meter readings. A flip on freezes the list as it stands into the
 * tenant's flag (`tables`), so a deploy that adds a family never widens a tenant already on: it gets
 * the new family at its next flip on, after a flip off has drained it back.
 */
export const CUTOVER_TABLES: readonly string[] = [
  '_substrat_roles',
  '_substrat_tenant_tuples',
  '_substrat_membership_fences',
  'orgs',
  '_substrat_entitlements',
  '_substrat_identities',
  '_substrat_connect_links',
  '_substrat_connections',
  '_substrat_connection_secrets',
  '_substrat_connection_keys',
  '_substrat_connector_state',
  '_substrat_connection_grants',
  // #4857: with the grants, as their family: a flip that froze the list before it existed leaves its tenant
  // refusing a key on one entity (`grantConnectionGrantFirst`) until a flip off and on brings it in.
  '_substrat_connection_entity_grants',
  'scopes',
  'hostnames',
  'lifecycle_revisions',
  'scope_lifecycle_receipts',
  'scope_tenant_asks',
  'scope_lifecycle_failures',
  'tenant_stores',
  'blob_stores',
  '_substrat_subject_keys',
  '_substrat_impersonations',
  '_substrat_system_switches',
  '_substrat_peer_switches',
  '_substrat_switch_owed',
  '_substrat_dependent_erasures',
  'scope_script_copies',
  'app_environments',
  'environment_secrets',
  '_substrat_ops_failures',
  '_substrat_sweep_runs',
  '_substrat_model_usage',
  '_substrat_build_usage',
  '_substrat_markup_schedule',
  '_substrat_findings',
  '_substrat_finding_rules',
  '_substrat_scope_storage',
  '_substrat_scope_storage_attempts',
  '_substrat_scope_store_storage',
  '_substrat_scope_attachment_storage',
  '_substrat_scope_objects',
  '_substrat_scope_object_reads',
  'tenants',
  'peer_bindings',
  '_substrat_membership_copies',
  '_substrat_support_grants',
  '_substrat_meter_days',
  '_substrat_meter_days_woken',
];
export const CUTOVER_TABLE_SET: ReadonlySet<string> = new Set(CUTOVER_TABLES);

/** The tables of a flag flipped on before the flag recorded them (step 3e's first family). */
const LEGACY_TABLES = '|_substrat_roles|';
/** `tables` as stored: `|a|b|`, so a trigger asks `instr` for one name without a pattern. */
const storedTables = (tables: readonly string[]): string => `|${tables.join('|')}|`;
const tablesOfStored = (stored: string | null): string[] => (stored ?? LEGACY_TABLES).split('|').filter((t) => t !== '');

export type CutoverState = 'on' | 'draining' | 'off';

/** A staff read of the gates for a future flip on. */
export interface CutoverPreflight {
  tenantId: string;
  status: 'ready' | 'blocked' | 'on' | 'draining';
  reason: string | null;
  /**
   * The tenant's tables a flip neither compares nor moves, whatever its object holds of them: the directory
   * keeps the only complete copy until K-68 3f moves each one's window (`RETIRED_MIRROR_ROUTES`).
   */
  notMirrored: readonly { table: string; reason: string }[];
}

/** The flag as the registry records it (`directory_tenant_cutover`). */
export interface CutoverRecord {
  tenantId: string;
  state: CutoverState;
  /** The mirror version the flip took: a record only replaces an older one. 0: a want, no flip recorded yet. */
  sinceVersion: number;
  changedAt: string;
  changedBy: string;
  /** The tenant's latest want, as the registry's reads answer it (never sent with a record); null or absent: none. */
  want?: CutoverWant | null;
}

/** Where the alarm's walk over pending wants stands: after this want, in (`at`, tenant) order. */
export interface WantCursor {
  at: string;
  tenantId: string;
}

/** A page of the registry's pending wants, and the registry instance (`CutoverWant.session`) that read it. */
export interface PendingWants {
  wants: CutoverWant[];
  session?: string;
}

/** Who decides a flip (`DIRECTORY_CUTOVER_AUTHORITY`): the directory itself, or the registry's want. */
export type CutoverAuthority = 'directory' | 'registry';

/**
 * A flip asked of the registry (`DIRECTORY_CUTOVER_AUTHORITY=registry`): the tenant's latest, its `seq`
 * counting the tenant's wants, and what the directory made of it.
 */
export interface CutoverWant {
  tenantId: string;
  to: 'on' | 'off';
  seq: number;
  at: string;
  by: string;
  /** `pending` until the directory adopts it or refuses it; a newer want replaces it, pending again. */
  outcome: 'pending' | 'adopted' | 'refused';
  /** The gate's reason, for `refused`; null otherwise. */
  refusal: string | null;
  /**
   * The registry's instance that answered with this want (`DirectoryObjectBase.session`): the directory
   * ignores an answer from an instance a rewind of the registry is about to replace.
   */
  session?: string;
}

/** An admin row as the directory writes it (`ControlPlaneDO.recordAdmin`'s input). */
export interface CutoverAdminEntry {
  id: string;
  [field: string]: unknown;
}

/**
 * A write the directory still owns that rides a first write to it, applied by the drain in the same
 * transaction as the write's rows: for a tenant flipped before its connection grants were cut over (the
 * eighth family), a tenant-level connection grant's record (`_substrat_connection_grants`) beside the
 * tuple the object wrote first, or a revoked connection's grant records tombstoned beside the revocation
 * the object made first.
 */
export type CarriedWrite =
  | {
      kind: 'connectionGrant';
      row: { connectionId: string; tenantId: string; vertical: string; permission: string; scopeId: null; expiresAt: string | null; grantedBy: string; grantedAt: string };
    }
  // The seventh family: a connection the object revoked first; its grant records, the directory's,
  // tombstone at the revoke time (#592's cascade) with the revocation's fallback.
  | { kind: 'connectionRevoked'; connectionId: string; at: string }
  // The ninth family (`directory-tenant-scopes.ts`): what the directory alone writes beside a scope's row.
  // A transition's: a peer binding to the scope invalidated, a reap's switch records, lifecycle deliveries
  // and storage window, and the lifecycle revision (#1713).
  // `lifecycle`: the object counted it and forgot its deliveries (the eleventh family), so those rows ride its write.
  // `switches`: it forgot the scope's switch records too (the thirteenth), here and on a removal; `storage`: its
  // storage window (the seventeenth); `peers`: invalidated the bindings to it (the eighteenth).
  | { kind: 'scopeTransitioned'; tenantId: string; scopeId: string; to: ScopeStatus; lifecycle?: true; switches?: true; storage?: true; peers?: true }
  // The eleventh family (`directory-tenant-lifecycle.ts`): the tenant's status, for a tenant flipped before its row was its object's.
  | { kind: 'tenantStatusSet'; tenantId: string; status: TenantStatus; deletingAt: string | null }
  // A move that confirmed a copy (#1722): the move's ledger entries settled, the backfilled ones superseded;
  // only for a tenant flipped before its copies were cut over (the fourteenth family), whose object settles them.
  | { kind: 'copyMoveConfirmed'; tenantId: string; scopeId: string; confirm: ScopeCopyMoveConfirmation; at: string }
  // A removed fork's: its peer bindings, hostname bindings, switch records, deliveries, storage window, failed
  // object-id reads and lifecycle revision, applied before the fork's row goes (#4128).
  | { kind: 'scopeDeleted'; scopeId: string; lifecycle?: true; switches?: true; storage?: true; peers?: true }
  // The sixteenth family (`directory-tenant-ledgers.ts`): a failure's grouped issue, and the staff row of its pair.
  | { kind: 'opsFailureRecorded'; row: OpsFailureRow }
  // The seventeenth (`directory-tenant-storage.ts`): the cost days stored for an object before its scope was known.
  | { kind: 'scopeObjectRecorded'; input: ScopeObjectReadInput };

/** One write the object made first, owed to the directory until it confirms. */
export interface OwedWrite {
  seq: number;
  changes: MirrorChange[];
  /** The write's admin rows, each `before` read by the object; written by the directory with the rows. */
  audits: CutoverAdminEntry[];
  /** What the directory writes beside the rows, in the same transaction. */
  carried: CarriedWrite[];
  /** An object from the first family's build answers one admin row here, and no `audits`. */
  audit?: CutoverAdminEntry | null;
}

export interface DefineRoleFirst {
  /** The directory version taken for this write (stamped on the keys it writes). */
  version: number;
  tenantId: string;
  role: RoleDefinition;
  reservation: RoleReservation;
  seatedInScopes: boolean;
  audit: CutoverAdminEntry | null;
  /**
   * Number the write's owed entry above this: the last write the directory applied, or more after a rewind
   * (`DirectoryCutover.firstWrite`). A rewound object's ledger goes back to the point, and the directory
   * skips every entry at or below what it applied, so an entry numbered from the ledger alone is lost.
   */
  owedAbove?: number;
}

export type RoleOutcome = { before: RoleDefinition | null } | { refused: string };

/** The second family: one unit of the tenant's tuples and fences, run in its object first. */
export interface TupleFirst {
  /** The directory version taken for this write (stamped on the keys it writes). */
  version: number;
  tenantId: string;
  op: TupleOp;
  /** What the directory writes beside the unit's rows when it applies them (`CarriedWrite`). */
  carried?: CarriedWrite[];
  /**
   * Number the write's owed entry above this: the last write the directory applied, or more after a rewind
   * (`DirectoryCutover.firstWrite`). A rewound object's ledger goes back to the point, and the directory
   * skips every entry at or below what it applied, so an entry numbered from the ledger alone is lost.
   */
  owedAbove?: number;
}

/** How the directory reaches a tenant's object and the registry (`durableCutoverSender`). */
export interface CutoverSender {
  defineRoleFirst(owner: string, input: DefineRoleFirst): Promise<{ outcome: RoleOutcome; seq: number | null }>;
  listRoles(owner: string, filter: RoleFilterRows): Promise<RoleRow[]>;
  getRole(owner: string, tenantId: string, key: string): Promise<RoleDefinition | undefined>;
  tupleFirst(owner: string, input: TupleFirst): Promise<{ result: TupleOpResult; seq: number | null }>;
  tupleRead(owner: string, tenantId: string, q: TupleRead): Promise<unknown>;
  /** Drop what the directory applied (`seq` ≤ `appliedSeq`); answer what it still owes, in `seq` order. */
  owedAfter(owner: string, appliedSeq: number): Promise<OwedWrite[]>;
  /** Changes the object holds parked (3b): a tenant with any is not flipped. */
  parked(owner: string): Promise<number>;
  record(row: CutoverRecord): Promise<void>;
  /** `DIRECTORY_CUTOVER_AUTHORITY=registry`: ask the registry for a flip; answers the want it now holds. */
  want(input: { tenantId: string; to: 'on' | 'off'; at: string; by: string }): Promise<CutoverWant>;
  /**
   * The wants the directory has not adopted or refused yet, oldest first, at most `limit`, after `after`
   * when given, and the registry instance that answered (an empty page carries it too).
   */
  pendingWants(limit: number, after?: WantCursor): Promise<PendingWants>;
  /**
   * What the directory made of the want `seq` asked at `at`: adopted (`refusal` null) or refused. A newer
   * want is untouched, and so is one of the same `seq` asked at another time (after a registry rewind).
   */
  settleWant(tenantId: string, seq: number, at: string, refusal: string | null): Promise<void>;
  /** The registry's claim of a name, or null: who it holds it for, as far as the registry knows. */
  readClaim?(namespace: 'hostname', key: string): Promise<{ holder: string } | null>;
}

// ---------------------------------------------------------------------------
// The object's half: the owed ledger (TenantDirectoryDO), and the registry's record.
// ---------------------------------------------------------------------------

export const CUTOVER_OBJECT_DDL = [
  `CREATE TABLE IF NOT EXISTS directory_mirror_owed (
     seq     INTEGER PRIMARY KEY,
     changes TEXT NOT NULL,
     audit   TEXT,
     at      TEXT NOT NULL
   )`,
  // `seq` only grows, across drops: the directory skips anything at or below the last it applied.
  `CREATE TABLE IF NOT EXISTS directory_mirror_owed_seq (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL)`,
];

export const CUTOVER_REGISTRY_DDL = [
  `CREATE TABLE IF NOT EXISTS directory_tenant_cutover (
     tenant_id     TEXT PRIMARY KEY,
     state         TEXT NOT NULL,
     since_version INTEGER NOT NULL,
     changed_at    TEXT NOT NULL,
     changed_by    TEXT NOT NULL
   )`,
];

/**
 * The registry's want of each tenant's flag (`DIRECTORY_CUTOVER_AUTHORITY=registry`), added to the record:
 * `wanted` (`on`/`off`, null for no want), counted per tenant by `wanted_seq`, asked at `wanted_at` by
 * `wanted_by`; `settled_seq` the want the directory last adopted or refused, and `refusal` its reason.
 * A want of a tenant never flipped is a row with `state` off at version 0.
 */
export const CUTOVER_REGISTRY_COLUMNS: readonly (readonly [table: string, column: string])[] = [
  ['directory_tenant_cutover', 'wanted TEXT'],
  ['directory_tenant_cutover', 'wanted_seq INTEGER'],
  ['directory_tenant_cutover', 'wanted_at TEXT'],
  ['directory_tenant_cutover', 'wanted_by TEXT'],
  ['directory_tenant_cutover', 'settled_seq INTEGER'],
  ['directory_tenant_cutover', 'refusal TEXT'],
];

/**
 * In the first write's transaction: record it owed, and answer its `seq`, the next above both this
 * object's ledger and `above` (what the directory has applied, `owedAbove`). The `audit` column holds
 * `{ audits, carried }`; a row the first family's build wrote holds one admin row there, or null.
 */
export function recordOwedIn(
  sql: SqlStorage, changes: MirrorChange[], audits: readonly CutoverAdminEntry[], nowIso: string, carried: readonly CarriedWrite[] = [], above = 0,
): number {
  sql.exec(
    `INSERT INTO directory_mirror_owed_seq (id, seq) VALUES (1, MAX(1, ? + 1)) ON CONFLICT (id) DO UPDATE SET seq = MAX(seq + 1, ? + 1)`,
    above, above,
  );
  const seq = Number((sql.exec(`SELECT seq FROM directory_mirror_owed_seq WHERE id = 1`).one() as { seq: number }).seq);
  sql.exec(`INSERT INTO directory_mirror_owed (seq, changes, audit, at) VALUES (?, ?, ?, ?)`, seq, JSON.stringify(changes), JSON.stringify({ audits, carried }), nowIso);
  return seq;
}

function owedExtrasOf(stored: string | null): { audits: CutoverAdminEntry[]; carried: CarriedWrite[] } {
  if (stored === null) return { audits: [], carried: [] };
  const parsed = JSON.parse(stored) as { audits?: CutoverAdminEntry[]; carried?: CarriedWrite[] } & Partial<CutoverAdminEntry>;
  if (Array.isArray(parsed.audits)) return { audits: parsed.audits, carried: parsed.carried ?? [] };
  return { audits: [parsed as CutoverAdminEntry], carried: [] };
}

/** An owed write's admin rows, as either build of the object answers them. */
export const owedAuditsOf = (w: OwedWrite): CutoverAdminEntry[] => w.audits ?? (w.audit ? [w.audit] : []);

/** A tenant object's owed ledger: its last number, and how many owed writes are numbered above `appliedSeq`. */
export function owedLedgerIn(sql: SqlStorage, appliedSeq: number): { seq: number; unapplied: number } {
  const seq = Number((sql.exec(`SELECT seq FROM directory_mirror_owed_seq WHERE id = 1`).toArray()[0] as { seq: number } | undefined)?.seq ?? 0);
  const unapplied = Number((sql.exec(`SELECT COUNT(*) AS n FROM directory_mirror_owed WHERE seq > ?`, appliedSeq).one() as { n: number }).n);
  return { seq, unapplied };
}

/** How long a rewind waits for a cut-over tenant's running first writes before it is refused. */
export const REWIND_HOLD_WAIT_MS = 5_000;

/**
 * How long a rewind whose reply was lost keeps the tenant's first writes held, waiting to learn that the
 * object it asked is no longer mid-rewind: restarted, or done with the call (armed or not).
 */
export const REWIND_SETTLE_WAIT_MS = 30_000;

/** Owed writes one answer carries at most; the directory asks again until none is left. */
export const OWED_PAGE = 50;

export function owedAfterIn(sql: SqlStorage, appliedSeq: number): OwedWrite[] {
  sql.exec(`DELETE FROM directory_mirror_owed WHERE seq <= ?`, appliedSeq);
  return (sql.exec(`SELECT seq, changes, audit FROM directory_mirror_owed ORDER BY seq LIMIT ?`, OWED_PAGE).toArray() as { seq: number; changes: string; audit: string | null }[]).map(
    (r) => ({ seq: Number(r.seq), changes: JSON.parse(r.changes) as MirrorChange[], ...owedExtrasOf(r.audit) }),
  );
}

/** The keys of `table` among `keys` that the object still owes the directory (in flight for 3d). */
export function owedKeysIn(sql: SqlStorage, table: string, keys: readonly string[]): string[] {
  if (keys.length === 0) return [];
  const has = sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'directory_mirror_owed'`).toArray().length > 0;
  if (!has) return [];
  return (sql
    .exec(
      `SELECT DISTINCT json_extract(c.value, '$.key') AS k FROM directory_mirror_owed o, json_each(o.changes) c
        WHERE json_extract(c.value, '$.table') = ? AND json_extract(c.value, '$.key') IN (SELECT value FROM json_each(?))`,
      table, JSON.stringify(keys),
    )
    .toArray() as { k: string }[]).map((r) => r.k);
}

/** A cut-over table's row as it stands, as a mirror change keyed like the triggers key it. */
export function rowChangeOf(sql: SqlStorage, table: string, keyColumns: readonly string[], keyValues: readonly (string | number)[]): MirrorChange {
  const where = mirrorKeyWhereSql(keyColumns, null);
  const row = (sql.exec(`SELECT * FROM ${quoteIdent(table)} WHERE ${where}`, ...keyValues).toArray()[0] as Record<string, string | number | null> | undefined) ?? null;
  return { table, key: JSON.stringify(keyValues), row };
}

/** The registry's half: a record replaces only an older one. */
export function recordCutoverIn(sql: SqlStorage, row: CutoverRecord): void {
  sql.exec(
    `INSERT INTO directory_tenant_cutover (tenant_id, state, since_version, changed_at, changed_by) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id) DO UPDATE SET state = excluded.state, since_version = excluded.since_version,
         changed_at = excluded.changed_at, changed_by = excluded.changed_by
       WHERE excluded.since_version > directory_tenant_cutover.since_version`,
    row.tenantId, row.state, row.sinceVersion, row.changedAt, row.changedBy,
  );
}

interface RecordRow {
  tenant_id: string;
  state: CutoverState;
  since_version: number;
  changed_at: string;
  changed_by: string;
  wanted?: 'on' | 'off' | null;
  wanted_seq?: number | null;
  wanted_at?: string | null;
  wanted_by?: string | null;
  settled_seq?: number | null;
  refusal?: string | null;
}

function wantOf(r: RecordRow): CutoverWant | null {
  if (!r.wanted || r.wanted_seq == null) return null;
  const seq = Number(r.wanted_seq);
  const settled = r.settled_seq != null && Number(r.settled_seq) >= seq;
  return {
    tenantId: r.tenant_id,
    to: r.wanted,
    seq,
    at: r.wanted_at ?? '',
    by: r.wanted_by ?? '',
    outcome: !settled ? 'pending' : r.refusal != null ? 'refused' : 'adopted',
    refusal: settled ? (r.refusal ?? null) : null,
  };
}

const recordOf = (r: RecordRow): CutoverRecord => ({
  tenantId: r.tenant_id, state: r.state, sinceVersion: Number(r.since_version), changedAt: r.changed_at, changedBy: r.changed_by, want: wantOf(r),
});

export function readCutoverIn(sql: SqlStorage, tenantId: string): CutoverRecord | null {
  const r = sql.exec(`SELECT * FROM directory_tenant_cutover WHERE tenant_id = ?`, tenantId).toArray()[0] as RecordRow | undefined;
  return r ? recordOf(r) : null;
}

/**
 * The registry's half of a want: the tenant's latest replaces any earlier one, pending again with no
 * refusal. A tenant with no record gets one with no flip (`state` off at version 0). Answers the want.
 */
export function wantCutoverIn(sql: SqlStorage, input: { tenantId: string; to: 'on' | 'off'; at: string; by: string }): CutoverWant {
  if (input.to !== 'on' && input.to !== 'off') throw new Error(`directory cutover: ${String(input.to)} is not on or off`);
  sql.exec(
    `INSERT INTO directory_tenant_cutover (tenant_id, state, since_version, changed_at, changed_by, wanted, wanted_seq, wanted_at, wanted_by, settled_seq, refusal)
       VALUES (?, 'off', 0, ?, ?, ?, 1, ?, ?, NULL, NULL)
     ON CONFLICT (tenant_id) DO UPDATE SET wanted = excluded.wanted, wanted_seq = COALESCE(directory_tenant_cutover.wanted_seq, 0) + 1,
       wanted_at = MAX(excluded.wanted_at, COALESCE(directory_tenant_cutover.wanted_at, '')), wanted_by = excluded.wanted_by, refusal = NULL`,
    input.tenantId, input.at, input.by, input.to, input.at, input.by,
  );
  return readCutoverIn(sql, input.tenantId)!.want!;
}

/**
 * Wants not yet adopted or refused, oldest first, after `after` when given: the directory's alarm walks
 * them a page at a time, so a page of wants that keep failing does not hide the ones after it.
 */
export function pendingWantsIn(sql: SqlStorage, limit: number, after?: WantCursor | null): CutoverWant[] {
  const page = Math.max(1, Math.min(limit, PARITY_PAGE_MAX));
  const pending = `wanted IS NOT NULL AND COALESCE(settled_seq, 0) < wanted_seq`;
  const rows = (after
    ? sql.exec(
        `SELECT * FROM directory_tenant_cutover WHERE ${pending} AND (wanted_at > ? OR (wanted_at = ? AND tenant_id > ?)) ORDER BY wanted_at, tenant_id LIMIT ?`,
        after.at, after.at, after.tenantId, page,
      )
    : sql.exec(`SELECT * FROM directory_tenant_cutover WHERE ${pending} ORDER BY wanted_at, tenant_id LIMIT ?`, page)
  ).toArray() as unknown as RecordRow[];
  return rows.map(wantOf).filter((w): w is CutoverWant => w !== null);
}

/** Settle want `seq` of `tenantId`: only while it is the tenant's latest, so a newer want stays pending. */
export function settleWantIn(sql: SqlStorage, tenantId: string, seq: number, at: string, refusal: string | null): void {
  sql.exec(
    `UPDATE directory_tenant_cutover SET settled_seq = ?, refusal = ? WHERE tenant_id = ? AND wanted_seq = ? AND wanted_at = ?`,
    seq, refusal === null ? null : refusal.slice(0, 1000), tenantId, seq, at,
  );
}

/**
 * The order of two wants of one tenant: by when each was asked, then by `seq`. `seq` alone is not an
 * identity: a registry rewound on its own (D-78) numbers its next want from where it was restored to, so
 * a want asked after the rewind can carry a lower `seq` than one the directory saw before it. `wanted_at`
 * does not go back ({@link wantCutoverIn} keeps the later of the two), and a rewind restores it with the
 * rest, so a want asked after one is ordered after everything asked before.
 */
export function compareWants(a: { at: string; seq: number }, b: { at: string; seq: number }): number {
  return a.at < b.at ? -1 : a.at > b.at ? 1 : a.seq - b.seq;
}

/** Registry records one parity page reads at most. */
export const PARITY_PAGE_MAX = 500;

/**
 * The registry's records with a tenant id in `(after, upTo]` (to the end when `upTo` is null), in id
 * order, at most `limit` and `truncated` when more were there. Read-only: the parity read's half.
 */
export function cutoverRecordsIn(sql: SqlStorage, range: { after: string; upTo: string | null; limit: number }): { records: CutoverRecord[]; truncated: boolean } {
  const limit = Math.max(1, Math.min(range.limit, PARITY_PAGE_MAX));
  const rows = (range.upTo === null
    ? sql.exec(`SELECT * FROM directory_tenant_cutover WHERE tenant_id > ? ORDER BY tenant_id LIMIT ?`, range.after, limit + 1)
    : sql.exec(`SELECT * FROM directory_tenant_cutover WHERE tenant_id > ? AND tenant_id <= ? ORDER BY tenant_id LIMIT ?`, range.after, range.upTo, limit + 1)
  ).toArray() as unknown as RecordRow[];
  return {
    records: rows.slice(0, limit).map(recordOf),
    truncated: rows.length > limit,
  };
}

/**
 * How the registry's record of a tenant's flag stands against the directory's, which is authoritative
 * in 3e (the directory dispatches; the registry only records):
 * - `agrees`: the same flip (`sinceVersion`) and state;
 * - `draining`: the expected transition, not drift. The directory drains the tenant back (`draining`)
 *   and the registry still records the same flip as `on`: a flip off, or the alarm with
 *   `DIRECTORY_CUTOVER` off, moves `on` to `draining` without a new flip, and only the `off` that ends
 *   it is recorded (`settleDraining`), at a new version. Dispatch treats `draining` as on too
 *   (`tablesOf`: `state <> 'off'`). It lasts until the object's owed writes are applied;
 * - `missing`: the directory has a flag, the registry no record of it;
 * - `behind`: the registry holds an older flip than the directory's;
 * - `ahead`: the registry holds a newer flip than the directory has made (a restore, or drift);
 * - `differs`: the same flip in any other pair of states (no path writes one: drift);
 * - `extra`: the registry holds a record of a tenant the directory has no flag for.
 * And of the registry's want (`DIRECTORY_CUTOVER_AUTHORITY=registry`), judged first when there is one:
 * - `pending`: the directory has not adopted or refused the tenant's latest want yet: the expected
 *   transition, not drift (the flip's own call adopts it, and the alarm retries one it could not);
 * - `refused`: the directory refused it at the gate, whose reason the record keeps. Staff ask again;
 * - `overridden`: the directory adopted it and has since moved away on its own, which only the switch
 *   does (`DIRECTORY_CUTOVER` turned off drains every tenant back): the want says on, the tenant is not.
 * A record holding a want and no flip (`sinceVersion` 0) is no record of a flip: with no flag in the
 * directory either, the two agree.
 */
export type CutoverParityVerdict = 'agrees' | 'draining' | 'missing' | 'behind' | 'ahead' | 'differs' | 'extra' | 'pending' | 'refused' | 'overridden';

/** The verdicts that are not drift: a page lists every other one. */
const EXPECTED: ReadonlySet<CutoverParityVerdict> = new Set(['agrees', 'draining', 'pending']);

export interface CutoverParityRow {
  tenantId: string;
  verdict: CutoverParityVerdict;
  /** The directory's flag, or null for `extra`. */
  directory: { state: CutoverState; sinceVersion: number; recorded: boolean } | null;
  /** The registry's record, or null for `missing`; its want where it holds one. */
  registry: { state: CutoverState; sinceVersion: number; want?: CutoverWant | null } | null;
  /**
   * The directory has not yet recorded its latest flip, so `missing` or `behind` is the record still on
   * its way (the alarm retries it), not drift. False everywhere else.
   */
  recordPending: boolean;
}

/** One tenant's verdict, from the directory's flag and the registry's record (either may be absent). */
export function cutoverParityOf(
  tenantId: string,
  directory: { state: CutoverState; sinceVersion: number; recorded: boolean } | null,
  registry: { state: CutoverState; sinceVersion: number; want?: CutoverWant | null } | null,
): CutoverParityRow {
  const want = registry?.want ?? null;
  // A record of a want alone is no record of a flip.
  const flip = registry && registry.sinceVersion > 0 ? registry : null;
  const acting = directory?.state ?? 'off';
  let verdict: CutoverParityVerdict;
  if (want?.outcome === 'pending') verdict = 'pending';
  else if (want?.outcome === 'refused') verdict = 'refused';
  else if (want && (want.to === 'on' ? acting !== 'on' : acting === 'on')) verdict = 'overridden';
  else if (!directory) verdict = flip ? 'extra' : 'agrees';
  else if (!flip) verdict = 'missing';
  else if (flip.sinceVersion < directory.sinceVersion) verdict = 'behind';
  else if (flip.sinceVersion > directory.sinceVersion) verdict = 'ahead';
  else if (flip.state === directory.state) verdict = 'agrees';
  else verdict = directory.state === 'draining' && flip.state === 'on' ? 'draining' : 'differs';
  const recordPending = !!directory && !directory.recorded && (verdict === 'missing' || verdict === 'behind');
  return { tenantId, verdict, directory, registry, recordPending };
}

export interface CutoverParityPage {
  enabled: true;
  /** Tenants per verdict on this page, and how many of the `missing`/`behind` are a record still owed. */
  counts: Record<CutoverParityVerdict, number> & { recordPending: number };
  /** Every tenant on the page that is drift (neither `agrees` nor `draining`), in id order. */
  drift: CutoverParityRow[];
  /** The last tenant id this page covered: pass it as `after` for the next page; null when done. */
  next: string | null;
  /**
   * The registry held more records in this page's range than one read carries, so the page stops at the
   * last record read (`next`) rather than at the directory's last flag: a run of `extra` records.
   */
  truncated: boolean;
}

/**
 * Fold one page: the directory's flags and the registry's records over the same tenant-id range, each
 * tenant judged once (`cutoverParityOf`).
 */
export function cutoverParityPage(
  flags: readonly { tenantId: string; state: CutoverState; sinceVersion: number; recorded: boolean }[],
  records: readonly CutoverRecord[],
  next: string | null,
  truncated: boolean,
): CutoverParityPage {
  const byTenant = new Map<string, { d: (typeof flags)[number] | null; r: CutoverRecord | null }>();
  for (const f of flags) byTenant.set(f.tenantId, { d: f, r: null });
  for (const r of records) byTenant.set(r.tenantId, { d: byTenant.get(r.tenantId)?.d ?? null, r });
  const counts = { agrees: 0, draining: 0, missing: 0, behind: 0, ahead: 0, differs: 0, extra: 0, pending: 0, refused: 0, overridden: 0, recordPending: 0 };
  const drift: CutoverParityRow[] = [];
  for (const tenantId of [...byTenant.keys()].sort()) {
    const { d, r } = byTenant.get(tenantId)!;
    const row = cutoverParityOf(
      tenantId,
      d && { state: d.state, sinceVersion: d.sinceVersion, recorded: d.recorded },
      r && { state: r.state, sinceVersion: r.sinceVersion, want: r.want ?? null },
    );
    counts[row.verdict]++;
    if (row.recordPending) counts.recordPending++;
    if (!EXPECTED.has(row.verdict)) drift.push(row);
  }
  return { enabled: true, counts, drift, next, truncated };
}

/**
 * One tenant's standing, which a page cannot give: a page lists drift only, so a tenant in parity and a
 * tenant with nothing on either side both leave it silent.
 * - `parity`: `agrees` or `draining`, the registry's copy holds what the directory acts on;
 * - `record-pending`: the directory's latest flip is not recorded yet (the alarm retries it), so the
 *   registry's copy is behind for now: incomplete evidence, not parity and not drift;
 * - `no-evidence`: neither side holds a flag or a record (never flipped, or not a tenant at all): there
 *   is nothing to compare, which is not parity;
 * - `adopting`: the registry holds a want the directory has not adopted or refused yet (`pending`);
 * - `drift`: every other verdict.
 */
export type TenantCutoverStanding = 'parity' | 'record-pending' | 'no-evidence' | 'adopting' | 'drift';

export interface TenantCutoverParity {
  enabled: true;
  tenantId: string;
  /** The directory has a tenant row for this id: `no-evidence` of an unknown id is a wrong id, not an unflipped tenant. */
  known: boolean;
  standing: TenantCutoverStanding;
  /** The verdict a page would give, or null when neither side holds anything. */
  verdict: CutoverParityVerdict | null;
  /** The directory's whole flag row, or null. */
  directory: CutoverRow | null;
  /** The registry's record, or null. */
  registry: CutoverRecord | null;
  /**
   * What the tenant's rows were last compared on, for the tables its flag froze in (`cutoverCoverageOf`).
   * `standing` judges the two flags only. This is the data behind them. Null when the directory holds no flag.
   */
  coverage: CutoverDataCoverage | null;
}

/** One tenant judged from the directory's flag and the registry's record, either or both absent. */
export function tenantCutoverParityOf(
  tenantId: string,
  known: boolean,
  directory: CutoverRow | null,
  registry: CutoverRecord | null,
  coverage: CutoverDataCoverage | null = null,
): TenantCutoverParity {
  if (!directory && !registry) return { enabled: true, tenantId, known, standing: 'no-evidence', verdict: null, directory, registry, coverage };
  const row = cutoverParityOf(
    tenantId,
    directory && { state: directory.state, sinceVersion: directory.sinceVersion, recorded: directory.recorded },
    registry && { state: registry.state, sinceVersion: registry.sinceVersion, want: registry.want ?? null },
  );
  const standing: TenantCutoverStanding =
    row.verdict === 'pending' ? 'adopting' : EXPECTED.has(row.verdict) ? 'parity' : row.recordPending ? 'record-pending' : 'drift';
  return { enabled: true, tenantId, known, standing, verdict: row.verdict, directory, registry, coverage };
}

/**
 * How the tenant's last finished comparison (3d) covers the tables its flag froze in. The flags can
 * agree while the rows were never compared, so this is judged apart from them:
 * - `verified`: the comparison found nothing and compared every frozen table;
 * - `differs`: it found differences in the tenant's rows or read-model entries;
 * - `incomplete`: it found nothing, but some frozen tables are not shown compared (`uncompared`).
 *   Either its run started before the mirror switched them on (the gate refuses such a flip since
 *   #3842, so a tenant flipped before then may still show it), or no row keeps the tables it compared
 *   (it finished in an earlier run). Incomplete too when it stopped on an error, a range was truncated, or
 *   it had changes in flight (keys set aside unjudged, or read-model entries not compared);
 * - `none`: no comparison of the tenant has finished, or the comparison is off.
 */
export type CutoverCoverageStanding = 'verified' | 'differs' | 'incomplete' | 'none';

export interface CutoverDataCoverage {
  standing: CutoverCoverageStanding;
  /** When the comparison judged here finished, or null for `none`. */
  checkedAt: string | null;
  /** The frozen tables the comparison is shown to have compared, and the rest. */
  compared: string[];
  uncompared: string[];
  /** Why it is not `verified`, for staff; null when it is. */
  reason: string | null;
}

/** Why a receipt with changes in flight is not evidence: the gate's refusal (`refusal`) and this read's reason. */
const CHANGES_IN_FLIGHT = 'the last comparison of this tenant had changes in flight';
const ROUTES_TRUNCATED = 'the last comparison of this tenant read only part of its routing entries (truncated)';

/** The flag's frozen tables judged against the tenant's comparison receipt (`DirectoryVerify.receiptOf`). */
export function cutoverCoverageOf(frozen: readonly string[], receipt: ComparisonReceipt | null): CutoverDataCoverage {
  if (!receipt) {
    return { standing: 'none', checkedAt: null, compared: [], uncompared: [...frozen], reason: 'no comparison of this tenant has finished, or the comparison (DIRECTORY_VERIFY) is off' };
  }
  const { result, checkedAt } = receipt;
  // A comparison that stopped on an error read its tables only up to where it stopped.
  const read = receipt.tables && result.error === null ? new Set(receipt.tables) : new Set<string>();
  const compared = frozen.filter((t) => read.has(t));
  const uncompared = frozen.filter((t) => !read.has(t));
  const at = { checkedAt, compared, uncompared };
  if (result.missing + result.extra + result.differs > 0 || (result.entries?.differ ?? 0) > 0) {
    return { standing: 'differs', ...at, reason: 'the last comparison of this tenant found differences' };
  }
  if (result.error !== null) return { standing: 'incomplete', ...at, reason: `the last comparison of this tenant stopped on an error: ${result.error}` };
  if (result.truncated > 0) return { standing: 'incomplete', ...at, reason: 'the last comparison of this tenant read a range only in part (truncated)' };
  if (result.entries?.truncated) return { standing: 'incomplete', ...at, reason: ROUTES_TRUNCATED };
  if (!result.verified) return { standing: 'incomplete', ...at, reason: 'the last comparison of this tenant did not verify' };
  if (receipt.tables === null) {
    return { standing: 'incomplete', ...at, reason: 'the last comparison of this tenant finished in an earlier run, and no row keeps the tables it compared' };
  }
  if (uncompared.length > 0) return { standing: 'incomplete', ...at, reason: `the last comparison of this tenant did not compare ${uncompared.join(', ')}` };
  // A key in flight (queued, parked or moved since the read) was set aside, not judged, and entries read
  // while the outbox held changes were not compared at all: the receipt still says `verified`, but the
  // gate refuses it (`refusal`), and so does this read.
  if (result.inFlight > 0 || result.entries?.inFlight) {
    return { standing: 'incomplete', ...at, reason: CHANGES_IN_FLIGHT };
  }
  return { standing: 'verified', ...at, reason: null };
}

// ---------------------------------------------------------------------------
// The directory's half.
// ---------------------------------------------------------------------------

const FLAGS = 'directory_mirror_cutover';
const APPLYING = 'directory_mirror_cutover_applying';
const ROUTES = 'directory_mirror_cutover_connections';
const WALK = 'directory_mirror_cutover_walk';
const ADOPTIONS = 'directory_mirror_cutover_adoptions';
/** The walk's one row (`directory_mirror_cutover_walk`). */
interface Walk {
  epoch: number;
  fenced: string | null;
  rewinding: string | null;
  wanted_at: string | null;
  tenant_id: string | null;
}
const SCOPE_ROUTES = 'directory_mirror_cutover_scopes';
const BEHIND = 'directory_mirror_cutover_behind';
const HOSTNAME_ROUTES = 'directory_mirror_cutover_hostnames';

/**
 * Before a cut-over tenant's object creates connection `id`: route the id to its tenant. Answers whether
 * this call recorded the route: one already there was recorded by an earlier attempt, which the object
 * may have committed with its reply lost, so it stays until the fallback lands.
 */
export function routeConnectionIn(sql: SqlStorage, id: string, tenantId: string, at: string): boolean {
  return sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_connections (connection_id, tenant_id, at) VALUES (?, ?, ?)`, id, tenantId, at).rowsWritten > 0;
}

/** A creation the object refused, whose route this call recorded: the id names nothing, and routes nowhere. */
export function unrouteConnectionIn(sql: SqlStorage, id: string): void {
  sql.exec(`DELETE FROM ${ROUTES} WHERE connection_id = ?`, id);
}

/**
 * The tenant connection `id` belongs to: the directory's copy (a connection's tenant never changes),
 * else the route a first creation recorded, else null. Only while the cut-over is installed.
 */
export function connectionTenantIn(sql: SqlStorage, id: string): string | null {
  const row = sql
    .exec(`SELECT tenant_id FROM _substrat_connections WHERE id = ? UNION ALL SELECT tenant_id FROM ${ROUTES} WHERE connection_id = ? LIMIT 1`, id, id)
    .toArray()[0] as { tenant_id: string } | undefined;
  return row?.tenant_id ?? null;
}

/**
 * The ninth family: before a cut-over tenant's object provisions scope `id`, route the id to its tenant,
 * as a connection's is (`routeConnectionIn`). Answers whether this call recorded the route.
 */
export function routeScopeIn(sql: SqlStorage, id: string, tenantId: string, at: string): boolean {
  return sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_scopes (scope_id, tenant_id, at) VALUES (?, ?, ?)`, id, tenantId, at).rowsWritten > 0;
}

/** A provision the object refused, whose route this call recorded: the id names nothing, and routes nowhere. */
export function unrouteScopeIn(sql: SqlStorage, id: string): void {
  sql.exec(`DELETE FROM ${SCOPE_ROUTES} WHERE scope_id = ?`, id);
}

/**
 * The tenant scope `id` belongs to: the directory's copy (a scope's tenant never changes), else the route
 * a first provision recorded, else null. Only while the cut-over is installed.
 */
export function scopeTenantIn(sql: SqlStorage, id: string): string | null {
  const row = sql
    .exec(`SELECT tenant_id FROM scopes WHERE scope_id = ? UNION ALL SELECT tenant_id FROM ${SCOPE_ROUTES} WHERE scope_id = ? LIMIT 1`, id, id)
    .toArray()[0] as { tenant_id: string } | undefined;
  return row?.tenant_id ?? null;
}

/**
 * The tenth family: before a cut-over tenant's object binds `hostname`, route the name to that tenant, so
 * a call naming it (and a bind elsewhere judging whether it is free) finds the object while the fallback is
 * owed. Answers whether this call recorded the route; one already there names a bind still owed.
 */
export function routeHostnameIn(sql: SqlStorage, hostname: string, tenantId: string, at: string): boolean {
  return sql.exec(
    `INSERT INTO directory_mirror_cutover_hostnames (hostname, tenant_id, at) VALUES (?, ?, ?)
       ON CONFLICT (hostname) DO UPDATE SET tenant_id = excluded.tenant_id, at = excluded.at WHERE tenant_id != excluded.tenant_id`,
    hostname, tenantId, at,
  ).rowsWritten > 0;
}

/** A bind the object refused, whose route this call recorded: the name routes nowhere new. */
export function unrouteHostnameIn(sql: SqlStorage, hostname: string): void {
  sql.exec(`DELETE FROM ${HOSTNAME_ROUTES} WHERE hostname = ?`, hostname);
}

/**
 * The tenant `hostname` is bound in: the route an owed bind recorded (newer than the copy: a name can move
 * between tenants), else the directory's copy, else null. Only while the cut-over is installed.
 */
export function hostnameTenantIn(sql: SqlStorage, hostname: string): string | null {
  const routed = sql.exec(`SELECT tenant_id FROM ${HOSTNAME_ROUTES} WHERE hostname = ?`, hostname).toArray()[0] as { tenant_id: string } | undefined;
  if (routed) return routed.tenant_id;
  const held = sql.exec(`SELECT tenant_id FROM hostnames WHERE hostname = ?`, hostname).toArray()[0] as { tenant_id: string } | undefined;
  return held?.tenant_id ?? null;
}

/**
 * The tables whose rows name no tenant, and the expression that finds it, as the dual-write routes them: a
 * connection's credential, keys and state are its tenant's through the connection; a scope's deliveries
 * and the failed reads of its object id through the scope; a lifecycle revision by its subject (`directory:epoch` is no tenant's, so never frozen).
 */
const VIA_CONNECTION: ReadonlySet<string> = new Set(['_substrat_connection_secrets', '_substrat_connection_keys', '_substrat_connector_state']);
const VIA_SCOPE: ReadonlySet<string> = new Set(['scope_lifecycle_receipts', 'scope_tenant_asks', 'scope_lifecycle_failures', '_substrat_scope_object_reads']);
const tenantOfRow = (table: string, ref: string): string => {
  if (VIA_CONNECTION.has(table)) return `(SELECT c.tenant_id FROM _substrat_connections c WHERE c.id = ${ref}."connection_id")`;
  if (VIA_SCOPE.has(table)) return `(SELECT s.tenant_id FROM scopes s WHERE s.scope_id = ${ref}."scope_id")`;
  if (table === 'lifecycle_revisions') {
    return `(CASE WHEN ${ref}."subject" GLOB 'tenant:*' THEN substr(${ref}."subject", 8) WHEN ${ref}."subject" GLOB 'scope:*' THEN (SELECT s.tenant_id FROM scopes s WHERE s.scope_id = substr(${ref}."subject", 7)) END)`;
  }
  return `${ref}."tenant_id"`;
};

const DIRECTORY_DDL = [
  `CREATE TABLE IF NOT EXISTS ${FLAGS} (
     tenant_id        TEXT PRIMARY KEY,
     state            TEXT NOT NULL CHECK (state IN ('on', 'draining', 'off')),
     since_version    INTEGER NOT NULL,
     applied_seq      INTEGER NOT NULL DEFAULT 0,
     verified_at      TEXT,
     changed_at       TEXT NOT NULL,
     changed_by       TEXT NOT NULL,
     recorded_version INTEGER,
     tables           TEXT
   )`,
  // A row only inside the fallback apply's transaction: the triggers let that one writer through.
  `CREATE TABLE IF NOT EXISTS ${APPLYING} (id INTEGER PRIMARY KEY CHECK (id = 1))`,
  // The seventh family: a connection a cut-over tenant's object is asked to create, routed to that
  // tenant before the object writes it, so a call naming its id finds the object while the fallback is
  // still owed. Pruned once the directory's copy holds the connection.
  `CREATE TABLE IF NOT EXISTS directory_mirror_cutover_connections (connection_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, at TEXT NOT NULL)`,
  // `DIRECTORY_CUTOVER_AUTHORITY=registry`: the alarm's walk over the registry's pending wants. Where it
  // stands (`wanted_at`, `tenant_id`; null: at the oldest), kept across passes and restarts, so a page of
  // wants that keep failing cannot hide the rest; the registry's `epoch` as this directory knows it,
  // moved on by each rewind of the registry; and `fenced`, the registry instance the last rewind replaces
  // on its restart, whose answers come from the storage before the restore and are ignored; and
  // `rewinding`, the instance a rewind is in progress for, so a second one is refused until it resolves.
  `CREATE TABLE IF NOT EXISTS ${WALK} (id INTEGER PRIMARY KEY CHECK (id = 1), epoch INTEGER NOT NULL DEFAULT 0,
     fenced TEXT, rewinding TEXT, wanted_at TEXT, tenant_id TEXT)`,
  // `DIRECTORY_CUTOVER_AUTHORITY=registry`: the last want of each tenant this directory decided, by its
  // identity in the registry (`wanted_at`, `seq`), and the verdict (`refusal` null: adopted). Written in
  // the transaction that decides it, before the registry is told, so telling the registry is a delivery
  // that can be repeated and never a second decision: a lost reply, a restart, or a registry rewound to
  // the want still pending each get this verdict again. One row per tenant, replaced by its next want.
  // It is also the order of a tenant's wants across restarts: a want older than the one recorded, in the
  // same `epoch` of the registry, is not applied.
  `CREATE TABLE IF NOT EXISTS ${ADOPTIONS} (tenant_id TEXT PRIMARY KEY, wanted_at TEXT NOT NULL, seq INTEGER NOT NULL, refusal TEXT,
     decided_at TEXT NOT NULL, delivered_at TEXT, epoch INTEGER NOT NULL DEFAULT 0)`,
  // The ninth family: a scope a cut-over tenant's object is asked to provision, routed the same way.
  `CREATE TABLE IF NOT EXISTS ${SCOPE_ROUTES} (scope_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, at TEXT NOT NULL)`,
  // The ninth family: a tenant whose object may hold a scope write this directory's copy does not, set
  // before the object is asked and cleared by the drain that finds nothing owed. A directory decision that
  // reads a scope's column to fence its own write (a copy ledger entry, an un-delete) is refused while it is
  // set, rather than made against a row the object has moved on from. `since` orders the alarm's queue of
  // them: set when marked, and moved to the pass's time when a drain leaves the tenant still behind.
  `CREATE TABLE IF NOT EXISTS ${BEHIND} (tenant_id TEXT PRIMARY KEY, since TEXT NOT NULL)`,
  // The tenth family: a name a cut-over tenant's object is asked to bind, routed to that tenant until the
  // directory's copy holds the binding.
  `CREATE TABLE IF NOT EXISTS ${HOSTNAME_ROUTES} (hostname TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, at TEXT NOT NULL)`,
];

const triggerName = (verb: 'i' | 'u' | 'd', table: string): string => `dcutover_${verb}_${table}`;

/** The tenants whose `table` is their object's, as a subquery: what the triggers refuse, and what a retention here leaves alone. */
export const cutOverTenantsSql = (table: string): string =>
  `SELECT tenant_id FROM ${FLAGS} WHERE state <> 'off' AND instr(COALESCE(tables, '${LEGACY_TABLES}'), '|${table}|') > 0`;

/**
 * The tenants flipped back off at or after the instant `since` (an SQL expression) whose flip had frozen
 * `table` in, as a subquery: what was left to their objects then is this directory's again. Read whatever
 * the switch; null when no flip ever froze a table, so there is none.
 */
export function cutBackTenantsSql(sql: SqlStorage, table: string, since: string): string | null {
  const columns = sql.exec(`SELECT 1 FROM pragma_table_info('${FLAGS}') WHERE name = 'tables'`).toArray();
  if (columns.length === 0) return null;
  return `SELECT tenant_id FROM ${FLAGS} WHERE state = 'off' AND instr(COALESCE(tables, '${LEGACY_TABLES}'), '|${table}|') > 0 AND changed_at >= ${since}`;
}

/** The refusing triggers of one cut-over table, spelled as `sqlite_master` keeps them. */
export function cutoverTriggerSql(table: string): { name: string; sql: string }[] {
  // Only a tenant whose flip froze this table in (`tables`; NULL is the first family alone).
  const live = (ref: string) =>
    `${tenantOfRow(table, ref)} IN (${cutOverTenantsSql(table)})`;
  const body = `BEGIN SELECT RAISE(ABORT, 'directory cut-over (K-68 step 3e): this tenant''s ${table} is written in its own directory object first; flip it off first'); END`;
  const outside = `NOT EXISTS (SELECT 1 FROM ${APPLYING})`;
  const t = quoteIdent(table);
  return [
    { name: triggerName('i', table), sql: `CREATE TRIGGER ${triggerName('i', table)} BEFORE INSERT ON ${t} WHEN ${live('NEW')} AND ${outside} ${body}` },
    { name: triggerName('u', table), sql: `CREATE TRIGGER ${triggerName('u', table)} BEFORE UPDATE ON ${t} WHEN (${live('OLD')} OR ${live('NEW')}) AND ${outside} ${body}` },
    { name: triggerName('d', table), sql: `CREATE TRIGGER ${triggerName('d', table)} BEFORE DELETE ON ${t} WHEN ${live('OLD')} AND ${outside} ${body}` },
  ];
}

/** Whether any tenant's flag is not off: a restore is refused, and the alarm has draining to do. */
export function cutoverLive(sql: SqlStorage): boolean {
  const has = sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, FLAGS).toArray().length > 0;
  return has && sql.exec(`SELECT 1 FROM ${FLAGS} WHERE state <> 'off' LIMIT 1`).toArray().length > 0;
}

/** Whether this directory ever built the registry's walk: it held a cut-over, whose verdicts a rewind must still fence. */
function hasWalkIn(sql: SqlStorage): boolean {
  return sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, WALK).toArray().length > 0;
}

/** The walk's row as `sql` holds it: the registry's epoch as this directory knows it, the fence, the cursor. */
function walkIn(sql: SqlStorage): Walk {
  return (sql.exec(`SELECT epoch, fenced, rewinding, wanted_at, tenant_id FROM ${WALK} WHERE id = 1`).toArray()[0] as Walk | undefined) ?? {
    epoch: 0,
    fenced: null,
    rewinding: null,
    wanted_at: null,
    tenant_id: null,
  };
}

function setWalkIn(sql: SqlStorage, walk: Walk): void {
  sql.exec(
    `INSERT INTO directory_mirror_cutover_walk (id, epoch, fenced, rewinding, wanted_at, tenant_id) VALUES (1, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET epoch = excluded.epoch, fenced = excluded.fenced, rewinding = excluded.rewinding,
       wanted_at = excluded.wanted_at, tenant_id = excluded.tenant_id`,
    walk.epoch, walk.fenced, walk.rewinding, walk.wanted_at, walk.tenant_id,
  );
}

/**
 * The walk's half of a registry rewind ({@link DirectoryCutover.registryRewound}), in the caller's
 * transaction: the epoch moves on, `session` is fenced and claimed as the rewind in progress, and the walk
 * starts from the oldest want. Returns the fence it replaced.
 */
function rewindWalkIn(sql: SqlStorage, session?: string): string | null {
  const walk = walkIn(sql);
  // One rewind at a time: a rewind of this very instance in progress (not refused, and no new instance
  // has answered since, which a rewind of a new id shows) refuses the second, durably across restarts.
  if (session !== undefined && walk.rewinding === session) {
    throw new Error(`${DIRECTORY_OBJECT_REWIND_REFUSED}a registry rewind is already in progress; ask again once it has been refused or the registry has restarted`);
  }
  setWalkIn(sql, { ...walk, epoch: walk.epoch + 1, fenced: session ?? walk.fenced, rewinding: session ?? walk.rewinding, wanted_at: null, tenant_id: null });
  return walk.fenced;
}

/** {@link DirectoryCutover.registryRewindNotScheduled}'s write, in the caller's transaction. */
function rewindNotScheduledIn(sql: SqlStorage, session: string, prior: string | null): void {
  const walk = walkIn(sql);
  if (walk.rewinding === session) setWalkIn(sql, { ...walk, fenced: walk.fenced === session ? prior : walk.fenced, rewinding: null });
}

/**
 * The directory's flags with a tenant id after `after`, in id order, at most `limit`, whatever the
 * switch: a flag flipped off stays a row, and the registry holds a record of it. Read-only; none when
 * no tenant was ever flipped (the table is not there).
 */
export function cutoverFlagsPage(sql: SqlStorage, after: string, limit: number): CutoverRow[] {
  const select = flagSelect(sql);
  if (!select) return [];
  const rows = sql.exec(`${select} WHERE tenant_id > ? ORDER BY tenant_id LIMIT ?`, after, limit).toArray() as unknown as FlagRow[];
  return rows.map(rowOf);
}

/** One tenant's flag, whatever the switch, or null (never flipped, or no tenant was ever flipped). Read-only. */
export function cutoverFlagIn(sql: SqlStorage, tenantId: string): CutoverRow | null {
  const select = flagSelect(sql);
  if (!select) return null;
  const [row] = sql.exec(`${select} WHERE tenant_id = ?`, tenantId).toArray() as unknown as FlagRow[];
  return row ? rowOf(row) : null;
}

/** The flags' SELECT as this build's table holds them, or null when the table is not there. */
function flagSelect(sql: SqlStorage): string | null {
  const has = sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, FLAGS).toArray().length > 0;
  if (!has) return null;
  // The `tables` column may be absent on a flag table from the first family's build: read it when there.
  const columns = new Set((sql.exec(`SELECT name FROM pragma_table_info('${FLAGS}')`).toArray() as { name: string }[]).map((c) => c.name));
  return `SELECT *${columns.has('tables') ? '' : ', NULL AS tables'} FROM ${FLAGS}`;
}

function dropCutoverTriggers(sql: SqlStorage): void {
  const triggers = sql.exec(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'dcutover_*'`).toArray() as { name: string }[];
  for (const { name } of triggers) sql.exec(`DROP TRIGGER IF EXISTS ${quoteIdent(name)}`);
}

/** The switch: unset, empty or `off` flips nothing; `on` lets staff flip a tenant. Anything else is refused. */
export function parseDirectoryCutover(value: unknown): boolean {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '' || text === 'off') return false;
  if (text === 'on') return true;
  throw new Error(`directory cutover: ${text} is not on or off`);
}

/**
 * Who decides a flip: unset, empty or `directory` keeps today's (the directory decides, the registry
 * records); `registry` makes a flip a want the registry holds and the directory adopts. Anything else is
 * refused.
 */
export function parseCutoverAuthority(value: unknown): CutoverAuthority {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '' || text === 'directory') return 'directory';
  if (text === 'registry') return 'registry';
  throw new Error(`directory cutover: ${text} is not directory or registry`);
}

export interface CutoverRow {
  tenantId: string;
  state: CutoverState;
  sinceVersion: number;
  appliedSeq: number;
  /** When the comparison that admitted the flip on had finished. */
  verifiedAt: string | null;
  changedAt: string;
  changedBy: string;
  /** The registry holds this row's flip (its `sinceVersion`). */
  recorded: boolean;
  /** The tables the last flip on froze in. */
  tables: string[];
}

interface FlagRow {
  tenant_id: string;
  state: CutoverState;
  since_version: number;
  applied_seq: number;
  verified_at: string | null;
  changed_at: string;
  changed_by: string;
  recorded_version: number | null;
  tables: string | null;
}

const rowOf = (r: FlagRow): CutoverRow => ({
  tenantId: r.tenant_id,
  state: r.state,
  sinceVersion: Number(r.since_version),
  appliedSeq: Number(r.applied_seq),
  verifiedAt: r.verified_at,
  changedAt: r.changed_at,
  changedBy: r.changed_by,
  recorded: r.recorded_version !== null && Number(r.recorded_version) === Number(r.since_version),
  tables: tablesOfStored(r.tables),
});

export interface CutoverStatus {
  enabled: boolean;
  /** Who decides a flip (`DIRECTORY_CUTOVER_AUTHORITY`). */
  authority: CutoverAuthority;
  /** Tenants on, draining, and off with a flip on record. */
  on: number;
  draining: number;
  off: number;
  tenants: CutoverRow[];
}

export interface DirectoryCutoverOptions {
  sql: SqlStorage;
  transaction: <T>(fn: () => T) => T;
  sender: CutoverSender;
  /** `DIRECTORY_CUTOVER` is on: a tenant may be flipped on. Off, every tenant on is drained back. */
  switchedOn: boolean;
  /** `DIRECTORY_CUTOVER_AUTHORITY`: who decides a flip. `directory` when absent. */
  authority?: CutoverAuthority;
  /** Pending wants one alarm pass reads (`CUTOVER_ALARM_TENANTS` by default). */
  wantPage?: number;
  mirror: DirectoryMirror | null;
  verify: DirectoryVerify | null;
  /** The directory's own admin-row write and its existence read, for the fallback apply. */
  recordAdmin: (entry: CutoverAdminEntry) => void;
  /** A write the directory still owns that rode a first write (`CarriedWrite`), in the fallback apply's transaction. */
  applyCarried: (write: CarriedWrite) => void;
  /** Arm the directory's alarm no later than `at`. */
  armRetry: (at: number) => Promise<void>;
  /**
   * Where the alarm pass keeps its rotation over the tenants it is not draining as behind (#4122): the
   * directory object's storage in production, so a restart resumes the lap. Memory when absent.
   */
  rotation?: CutoverRotationStore;
  now?: () => number;
  /** How old a comparison may be and still admit a flip on. A day by default. */
  verifyMaxAgeMs?: number;
}

/** A key-value store for the pass's rotation; `DurableObjectStorage` is one. */
export interface CutoverRotationStore {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

const memoryRotation = (): CutoverRotationStore => {
  const held = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => held.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => {
      held.set(key, value);
    },
  };
};

/** The last tenant the pass's rotation visited, as `[changed_at, tenant_id]`; null (or absent) at the start of a lap. */
const ROTATION_AFTER = 'directory-cutover:rotation-after';
/** Set when the alarm is re-armed because work remains; a lap that ends with it set starts another. */
const ROTATION_DIRTY = 'directory-cutover:rotation-dirty';

/** How soon the alarm drains again after a fallback that failed, or a drain that is not done. */
export const CUTOVER_RETRY_MS = 10_000;
/** Tenants the alarm drains (and records in the registry) per pass, and pending wants it adopts. */
export const CUTOVER_ALARM_TENANTS = 50;
/** How soon the alarm reads the next page of pending wants after a full one. */
export const CUTOVER_CONTINUE_MS = 1_000;
/** Owed pages one drain reads at most before leaving the rest to the alarm. */
const DRAIN_PAGES = 20;

const tenantPrefix = tenantOwnerOf('');
const conflict = (message: string): Error => substratError('conflict', message);
/** The gate's refusal (or a parked change), as opposed to an object that did not answer. */
const isRefusal = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === 'conflict';
const parkedReason = (count: number): string => `its object holds ${count} parked change(s)`;

/** The directory's half of 3e, one per `ControlPlaneDO` instance while the switch is on or a tenant is not off. */
export class DirectoryCutover {
  private readonly sql: SqlStorage;
  /** First writes running in this directory, per tenant: a flip off completes only at zero. */
  private readonly running = new Map<string, number>();
  /** Holds of a rewind of the tenant's object, per tenant: no first write starts (`holdForRewind`). */
  private readonly rewinding = new Map<string, number>();
  /**
   * Per tenant, bumped when a rewind's hold ends. A drain drops an answer it read before a change of it:
   * the object may have given that answer from the storage the restore replaces, and applied after the
   * restored object numbered a new write, it would move the applied mark past that write, which the next
   * drain then skips. One applied while the hold stands is applied before any such write. In memory, as
   * the drains are: a reset of the directory ends them.
   */
  private readonly rewindEpoch = new Map<string, number>();
  /**
   * The last number a rewound object had given an owed write when its rewind was armed, per tenant: what
   * a first write is numbered above until the directory has applied past it (`raiseOwedFloor`). Held in
   * memory on purpose: with the answers from before the restore dropped (`rewindEpoch`) and refused by the
   * rewound instance, the applied mark alone is a safe floor once this directory resets.
   */
  private readonly owedFloor = new Map<string, number>();

  /**
   * Hold the tenant's first writes for a rewind of its object: none starts from now, and the ones running
   * (their drains included) are waited for, up to `waitMs`. Answers the release, or null when some were still
   * running (nothing is held then). Both live in this instance, so a reset of the directory releases them
   * with the writes. Each hold is its own: a second rewind's release does not lift the first's.
   */
  async holdForRewind(tenantId: string, waitMs = REWIND_HOLD_WAIT_MS): Promise<(() => void) | null> {
    this.rewinding.set(tenantId, (this.rewinding.get(tenantId) ?? 0) + 1);
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      const n = (this.rewinding.get(tenantId) ?? 1) - 1;
      if (n === 0) this.rewinding.delete(tenantId);
      else this.rewinding.set(tenantId, n);
      this.bumpRewindEpoch(tenantId);
    };
    const until = this.now() + waitMs;
    while ((this.running.get(tenantId) ?? 0) > 0 && this.now() < until) await new Promise((r) => setTimeout(r, 10));
    if ((this.running.get(tenantId) ?? 0) > 0) {
      release();
      return null;
    }
    return release;
  }

  private bumpRewindEpoch(tenantId: string): void {
    this.rewindEpoch.set(tenantId, (this.rewindEpoch.get(tenantId) ?? 0) + 1);
  }

  /** A rewind of the tenant's object was armed when its ledger stood at `seq`: number first writes above it. */
  raiseOwedFloor(tenantId: string, seq: number): void {
    this.owedFloor.set(tenantId, Math.max(this.owedFloor.get(tenantId) ?? 0, seq));
  }
  /** Adoptions of the registry's wants, one at a time per tenant: the tail of each tenant's queue. */
  private readonly adoptions = new Map<string, Promise<unknown>>();
  /**
   * The newest want this instance has SEEN of each tenant, decided or not, in {@link compareWants} order.
   * The order itself is durable: a tenant's last decided want is its `directory_mirror_cutover_adoptions`
   * row, which a restart keeps ({@link isNewest} reads both). This adds only the wants seen and not decided
   * yet, such as a newer want asked while an older one the alarm read waits in the queue; a restart loses
   * them with the calls that carried them. A rewind of the registry clears it ({@link registryRewound}).
   */
  private readonly newestWant = new Map<string, { at: string; seq: number }>();

  private readonly rotation: CutoverRotationStore;

  constructor(readonly options: DirectoryCutoverOptions) {
    this.sql = options.sql;
    this.rotation = options.rotation ?? memoryRotation();
  }

  /**
   * Arm the alarm because work remains (a write whose fallback failed, a drain not done, a record the
   * registry lacks), and mark the pass's lap so it runs another full one: the tenant this is about is
   * reached within a lap, wherever the rotation stood.
   */
  private async rearm(at: number): Promise<void> {
    await this.rotation.put(ROTATION_DIRTY, true);
    await this.options.armRetry(at);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private iso(ms = this.now()): string {
    return new Date(ms).toISOString();
  }

  /** Tables and triggers, in the caller's transaction; run on construction and after a restore. */
  install(): void {
    for (const stmt of DIRECTORY_DDL) this.sql.exec(stmt);
    // A flag table from the first family's build has no `tables`: its rows read as that family alone.
    const columns = this.sql.exec(`SELECT name FROM pragma_table_info('${FLAGS}')`).toArray() as { name: string }[];
    if (!columns.some((c) => c.name === 'tables')) this.sql.exec(`ALTER TABLE ${FLAGS} ADD COLUMN tables TEXT`);
    // A crash between the marker's insert and its delete is impossible (one transaction), but a
    // restore copies nothing of it either way: the marker is never left standing.
    this.sql.exec(`DELETE FROM ${APPLYING}`);
    for (const table of CUTOVER_TABLES) {
      for (const t of cutoverTriggerSql(table)) {
        const held = this.sql.exec(`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?`, t.name).toArray()[0] as { sql: string } | undefined;
        if (held?.sql === t.sql) continue;
        this.sql.exec(`DROP TRIGGER IF EXISTS ${t.name}`);
        this.sql.exec(t.sql);
      }
    }
  }

  /** The tables the tenant's last flip on froze in, whatever its state now. */
  private frozenTablesOf(tenantId: string): string[] {
    const r = this.sql.exec(`SELECT tables FROM ${FLAGS} WHERE tenant_id = ?`, tenantId).toArray()[0] as { tables: string | null } | undefined;
    return tablesOfStored(r?.tables ?? null);
  }

  private flag(tenantId: string): FlagRow | null {
    return (this.sql.exec(`SELECT * FROM ${FLAGS} WHERE tenant_id = ?`, tenantId).toArray()[0] as FlagRow | undefined) ?? null;
  }

  /** The tables the tenant reads and first-writes in its object (on, or draining back), or null when it is off. */
  tablesOf(tenantId: string): readonly string[] | null {
    const r = this.sql.exec(`SELECT tables FROM ${FLAGS} WHERE tenant_id = ? AND state <> 'off'`, tenantId).toArray()[0] as { tables: string | null } | undefined;
    return r ? tablesOfStored(r.tables) : null;
  }

  /** The tenant reads and first-writes `table` in its object: its flip on froze `table` in, and it is not off. */
  cutOverFor(tenantId: string, table: string): boolean {
    return this.tablesOf(tenantId)?.includes(table) ?? false;
  }

  /** Whether any tenant reads and first-writes in its object now (on, or draining back). One row read. */
  anyCutOver(): boolean {
    return this.sql.exec(`SELECT 1 FROM ${FLAGS} WHERE state <> 'off' LIMIT 1`).toArray().length > 0;
  }

  /** The tenant reads and first-writes its role definitions in its object (the first family). */
  isCutOver(tenantId: string): boolean {
    return this.cutOverFor(tenantId, '_substrat_roles');
  }

  /** For the dual-write's batches and 3c's pages: the tables an owner's batch is flagged `first` for, or null. */
  firstOf(owner: string): readonly string[] | null {
    if (owner === REGISTRY_OWNER || !owner.startsWith(tenantPrefix)) return null;
    return this.tablesOf(owner.slice(tenantPrefix.length));
  }

  /** Why `tenantId` may not be flipped on now, or null. Synchronous: run in the flip's transaction. */
  refusal(tenantId: string): string | null {
    const { mirror, verify } = this.options;
    if (!this.options.switchedOn) return 'DIRECTORY_CUTOVER is off';
    if (!mirror) return 'the dual-write (DIRECTORY_MIRROR) is off';
    const mirrored = mirror.status().tables;
    const since = new Map(mirrored.map((t) => [t.table, t.since]));
    const missing = MIRRORED_TABLES.filter((t) => mirrorOwnerRowsSql(t, 't', 'tenant') !== null && !since.has(t));
    if (missing.length > 0) return `the dual-write does not copy ${missing.join(', ')}`;
    if (!verify) return 'the comparison (DIRECTORY_VERIFY) is off';
    const status = this.sql.exec(`SELECT status FROM tenants WHERE tenant_id = ?`, tenantId).toArray()[0] as { status: string } | undefined;
    if (!status) return `unknown tenant: ${tenantId}`;
    if (status.status !== 'active') return `the tenant is ${status.status}, not active`;
    const owner = tenantOwnerOf(tenantId);
    const [report] = verify.owners({ owner });
    const result = report?.result;
    if (!report || !result || report.checkedAt === null) return 'the comparison has not finished for this tenant';
    if (!result.verified) return 'the last comparison of this tenant found differences';
    if (result.inFlight > 0 || result.entries?.inFlight) return `${CHANGES_IN_FLIGHT}; compare again`;
    if (result.entries?.truncated) return ROUTES_TRUNCATED;
    if (result.filled === false) return 'the backfill had not filled this tenant when it was compared';
    const lastSince = [...since.values()].sort().at(-1) ?? '';
    if (report.checkedAt < lastSince) return 'the last comparison is older than a table the dual-write copies';
    // Finishing after every switch-on is not having read every table: a run fixes its tables when it
    // starts (`DirectoryVerify.ensureRun`), so a table switched on while it walked is not compared in
    // it, even for a tenant it reaches later. The flip freezes in every CUTOVER_TABLES entry, so the
    // comparison judged must show each of them read (#3842).
    const receipt = verify.receiptOf(owner);
    if (!receipt?.tables) return 'the last comparison of this tenant finished in an earlier run, and no row keeps the tables it compared; compare again';
    const read = new Set(receipt.tables);
    const uncompared = CUTOVER_TABLES.filter((t) => !read.has(t));
    if (uncompared.length > 0) return `the last comparison of this tenant did not compare ${uncompared.join(', ')}; compare again`;
    if (Date.parse(report.checkedAt) < this.now() - (this.options.verifyMaxAgeMs ?? 24 * 60 * 60 * 1000)) return 'the last comparison is too old; compare again';
    if (this.sql.exec(`SELECT 1 FROM directory_mirror_outbox WHERE target = ? LIMIT 1`, owner).toArray().length > 0) {
      return 'the dual-write has changes for this tenant not yet delivered';
    }
    if (this.sql.exec(`SELECT 1 FROM directory_mirror_claims_due WHERE owner = ? LIMIT 1`, owner).toArray().length > 0) {
      return 'the dual-write has registry claim work for this tenant not yet done';
    }
    return null;
  }

  private preflightGate(tenantId: string): CutoverPreflight {
    const state = this.flag(tenantId)?.state;
    if (state === 'on' || state === 'draining') return { tenantId, status: state, reason: null, notMirrored: NOT_MIRRORED };
    const reason = this.refusal(tenantId);
    return { tenantId, status: reason === null ? 'ready' : 'blocked', reason, notMirrored: NOT_MIRRORED };
  }

  /** Ask the same gates as a flip on, without changing either object's marker or data. */
  async preflight(tenantId: string): Promise<CutoverPreflight> {
    const before = this.preflightGate(tenantId);
    if (before.status !== 'ready') return before;
    const parked = await this.options.sender.parked(tenantOwnerOf(tenantId)).catch(() => undefined);
    // The local conditions can change while the tenant object answers. A real flip will check again.
    const after = this.preflightGate(tenantId);
    if (after.status !== 'ready') return after;
    if (parked === undefined) return { tenantId, status: 'blocked', reason: "the tenant object's parked changes could not be read", notMirrored: NOT_MIRRORED };
    if (parked > 0) return { tenantId, status: 'blocked', reason: parkedReason(parked), notMirrored: NOT_MIRRORED };
    return after;
  }

  /**
   * Flip a tenant on (gated, `refusal`) or off (draining, then off once the directory holds every
   * write the object made first). Answers the tenant's row as it stands after the call. With the
   * registry deciding (`DIRECTORY_CUTOVER_AUTHORITY=registry`), the flip is asked of the registry first
   * and then adopted here (`adopt`): if the registry cannot be reached, nothing is flipped.
   */
  async cutOver(tenantId: string, to: 'on' | 'off', actor: string): Promise<CutoverRow> {
    if (this.authority === 'registry') {
      // The alarm is armed BEFORE the want is written, and it is durable: a want the registry commits
      // whose reply is lost, or a directory restarted before it adopts one, is still adopted by the
      // alarm's pass (`retry`), which nothing local would otherwise arm (`wanted` reads local flags only).
      await this.options.armRetry(this.now() + CUTOVER_RETRY_MS);
      // The registry's epoch as this directory knows it, taken before the want is written: a rewind of the
      // registry while this call is out (the want may be gone with it) fences what this call goes on to do.
      const epoch = this.walk().epoch;
      let want: CutoverWant;
      try {
        want = await this.options.sender.want({ tenantId, to, at: this.iso(), by: actor });
      } catch (err) {
        // The registry may have committed it all the same: a pass after this failure finds it.
        await this.options.armRetry(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
        throw err;
      }
      // Answered by the registry instance a rewind is replacing: the restore has not landed, and takes this
      // want with it. Nothing is adopted; staff ask again once the registry has restarted.
      if (this.fencedOut(want)) throw conflict(`directory cutover for ${tenantId}: the registry is being rewound and has not restarted yet; ask again`);
      return this.adopt(want, epoch);
    }
    return this.apply(tenantId, to, null, actor, 0);
  }

  private get authority(): CutoverAuthority {
    return this.options.authority ?? 'directory';
  }

  /**
   * Adopt the registry's want: the same flip as one decided here (`apply`), then what came of it back to
   * the registry. A refusal settles it refused and is thrown on; an object that did not answer leaves it
   * pending, for the alarm. A want on while the tenant drains back stays pending until the drain is done.
   */
  private adopt(want: CutoverWant, epoch: number): Promise<CutoverRow> {
    // A want read before a rewind of the registry orders nothing after it.
    if (this.walk().epoch === epoch) this.noteWant(want);
    // One adoption at a time per tenant, the staff call's and the alarm's alike, in the order they came.
    const prior = this.adoptions.get(want.tenantId) ?? Promise.resolve();
    const run = prior.then(() => this.adoptNow(want, epoch));
    const tail = run.catch(() => undefined);
    this.adoptions.set(want.tenantId, tail);
    void tail.then(() => {
      if (this.adoptions.get(want.tenantId) === tail) this.adoptions.delete(want.tenantId);
    });
    return run;
  }

  /** Whether `want` is still the newest of its tenant this directory has seen. */
  private isNewest(want: CutoverWant): boolean {
    const seen = this.newestWant.get(want.tenantId);
    if (seen && compareWants(seen, want) > 0) return false;
    const decided = this.sql
      .exec(`SELECT wanted_at AS at, seq FROM ${ADOPTIONS} WHERE tenant_id = ? AND epoch = ?`, want.tenantId, this.walk().epoch)
      .toArray()[0] as { at: string; seq: number } | undefined;
    return !decided || compareWants(decided, want) <= 0;
  }

  /** The walk's row: the registry's epoch as this directory knows it, the instance a rewind fenced, the cursor. */
  private walk(): Walk {
    return walkIn(this.sql);
  }

  private setWalk(walk: Walk): void {
    setWalkIn(this.sql, walk);
  }

  /**
   * Whether `want` came from the registry instance the last rewind replaces on its restart: an answer
   * from the storage before the restore, whose want the restore may remove.
   */
  private fencedOut(want: CutoverWant): boolean {
    return want.session !== undefined && want.session === this.walk().fenced;
  }

  private noteWant(want: CutoverWant): void {
    if (!this.isNewest(want)) return;
    this.newestWant.set(want.tenantId, { at: want.at, seq: want.seq });
  }

  /**
   * Whether `want`, read from the registry in `epoch`, may still change anything: the registry has not
   * been rewound since (its want may be gone with the rewind, and the registry's view now decides), and
   * no newer want of the tenant is known. Asked in the transaction that writes the flag.
   */
  private isCurrent(want: CutoverWant, epoch: number): boolean {
    return this.walk().epoch === epoch && !this.fencedOut(want) && this.isNewest(want);
  }

  private async adoptNow(want: CutoverWant, epoch: number): Promise<CutoverRow> {
    // Read before a rewind of the registry: the reconcile after the rewind decides on the registry's view,
    // and this changes nothing, delivers nothing, and answers the tenant as it stands.
    if (this.walk().epoch !== epoch || this.fencedOut(want)) {
      const flag = this.flag(want.tenantId);
      return flag ? rowOf(flag) : this.offRow(want.tenantId);
    }
    // Decided already (a copy of it was queued while it was decided, its delivery failed or its reply was
    // lost, or the registry was rewound to it still pending): its verdict is delivered again and answers
    // as it did. The gate is not asked again: what it says now is not what it said then.
    const kept = this.kept(want);
    if (kept) {
      await this.deliver(want);
      if (kept.refusal !== null) throw conflict(kept.refusal);
      const flag = this.flag(want.tenantId);
      return flag ? rowOf(flag) : this.offRow(want.tenantId);
    }
    let row: CutoverRow;
    try {
      // The want is checked again where the flip is written (`apply`): a newer want of the tenant, asked
      // while this one waited on its object, is the one applied, and this one changes nothing.
      row = await this.apply(want.tenantId, want.to, want, want.by, epoch);
    } catch (err) {
      // A refusal `apply` recorded is delivered; anything else leaves the want pending, for the alarm.
      if (isRefusal(err) && this.kept(want)) await this.deliver(want);
      else if (!isRefusal(err)) await this.options.armRetry(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
      throw err;
    }
    // Superseded, or the registry rewound since it was read: the newer want, or the reconcile, settles.
    if (!this.isCurrent(want, epoch)) return row;
    // A want on while the tenant drains back is not decided yet: it stays pending until the drain is done.
    if (want.to === 'on' && row.state !== 'on') {
      await this.options.armRetry(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
      return row;
    }
    // Adopted, whether this call wrote the flag (and recorded the verdict with it) or found it as wanted.
    this.options.transaction(() => this.keep(want, null));
    await this.deliver(want);
    return row;
  }

  /**
   * Record the verdict on `want`, inside the caller's transaction. A verdict already recorded for this
   * very want stands: the first decision is the one delivered, however often a copy of the want arrives.
   */
  private keep(want: CutoverWant, refusal: string | null): void {
    this.sql.exec(
      `INSERT INTO directory_mirror_cutover_adoptions (tenant_id, wanted_at, seq, refusal, decided_at, delivered_at, epoch) VALUES (?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT (tenant_id) DO UPDATE SET wanted_at = excluded.wanted_at, seq = excluded.seq, refusal = excluded.refusal,
         decided_at = excluded.decided_at, delivered_at = NULL, epoch = excluded.epoch
       WHERE NOT (${ADOPTIONS}.wanted_at = excluded.wanted_at AND ${ADOPTIONS}.seq = excluded.seq)`,
      want.tenantId, want.at, want.seq, refusal === null ? null : refusal.slice(0, 1000), this.iso(), this.walk().epoch,
    );
  }

  /** The verdict recorded on this very want (its tenant, `wanted_at` and `seq`), if it was decided. */
  private kept(want: CutoverWant): { refusal: string | null } | null {
    return (
      (this.sql
        .exec(`SELECT refusal FROM ${ADOPTIONS} WHERE tenant_id = ? AND wanted_at = ? AND seq = ?`, want.tenantId, want.at, want.seq)
        .toArray()[0] as { refusal: string | null } | undefined) ?? null
    );
  }

  /**
   * Deliver the recorded verdict on `want` to the registry. Repeatable: the registry settles only the want
   * it still holds (its `seq` and `wanted_at`). One that fails leaves the want pending there, and the alarm
   * that reads it delivers the same verdict again.
   */
  private async deliver(want: CutoverWant): Promise<void> {
    const kept = this.kept(want);
    if (!kept) return;
    try {
      await this.options.sender.settleWant(want.tenantId, want.seq, want.at, kept.refusal);
      this.options.transaction(() =>
        this.sql.exec(`UPDATE ${ADOPTIONS} SET delivered_at = ? WHERE tenant_id = ? AND wanted_at = ? AND seq = ?`, this.iso(), want.tenantId, want.at, want.seq),
      );
    } catch (err) {
      console.error(`directory cutover: delivering the verdict on ${want.tenantId}'s want ${want.seq} to the registry failed; the alarm delivers it again`, err);
      await this.options.armRetry(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
    }
  }

  /**
   * The registry was rewound (D-78, `ControlPlaneDO.rewindDirectoryObject`, the one door that rewinds it).
   * Its wants are as they were at the point it went back to, so the order this directory knew means
   * nothing: the epoch moves on (a recorded verdict of an earlier epoch orders nothing, and is still
   * delivered for its own want), fencing every adoption already under way. The restore lands on the
   * registry's restart, after this call: until then the old instance still answers, from the storage as
   * it was, so its `session` (the rewind's answer) is fenced and every answer it gives is ignored, by the
   * staff call and the pass alike, which is a barrier that needs no confirmation. The walk starts from
   * the oldest want and a pass is armed. That pass delivers the recorded verdict on a want this directory
   * decided and the rewind restored pending, and decides any other want afresh, so the two agree again on
   * the registry's view. A registry-held generation could not do this: the restore discards whatever the
   * registry wrote before it landed.
   */
  async registryRewound(session?: string): Promise<string | null> {
    // The pass is armed before the fence and the claim are committed: an arm that fails leaves neither,
    // since the registry is then never asked, and a fence nothing schedules a restore for has no way out.
    await this.options.armRetry(this.now() + CUTOVER_RETRY_MS);
    this.newestWant.clear();
    return this.options.transaction(() => rewindWalkIn(this.sql, session));
  }

  /**
   * The rewind fenced for `session` was refused, so no restore was scheduled: its answers are good again. The epoch stays moved on; that only sends what was under way
   * through the pass once more.
   */
  registryRewindNotScheduled(session: string, prior: string | null): void {
    this.options.transaction(() => rewindNotScheduledIn(this.sql, session, prior));
  }



  /**
   * The flip itself, wherever it was decided. For a registry's `want`, whether it is still the tenant's
   * newest is asked in the transaction that writes the flag, so a superseded want writes nothing, and the
   * verdict on it is recorded in that same transaction (adopted, or refused with the reason).
   */
  private async apply(tenantId: string, to: 'on' | 'off', want: CutoverWant | null, actor: string, epoch: number): Promise<CutoverRow> {
    const owner = tenantOwnerOf(tenantId);
    const current = (): boolean => want === null || this.isCurrent(want, epoch);
    if (to === 'on') {
      const held = this.flag(tenantId);
      if (held && held.state !== 'off') return rowOf(held);
      // Asked before the transaction (an RPC cannot be inside it). A change parks only from a batch,
      // and a batch for this tenant holds outbox rows until it is acknowledged, which the gate refuses.
      const parked = await this.options.sender.parked(owner);
      if (parked > 0) {
        const reason = `directory cutover refused for ${tenantId}: ${parkedReason(parked)}`;
        if (want) this.options.transaction(() => current() && this.keep(want, reason));
        throw conflict(reason);
      }
      const outcome = this.options.transaction((): boolean | { refused: string } => {
        // A flip that won the race while this one awaited its object (the alarm adopting the same want)
        // stands: this one changes nothing.
        const flag = this.flag(tenantId);
        if (flag && flag.state !== 'off') return false;
        if (!current()) return false;
        const refused = this.refusal(tenantId);
        if (refused) {
          const reason = `directory cutover refused for ${tenantId}: ${refused}`;
          if (want) this.keep(want, reason);
          return { refused: reason };
        }
        const version = takeMirrorVersion(this.sql);
        const [report] = this.options.verify!.owners({ owner });
        this.sql.exec(
          `INSERT INTO directory_mirror_cutover (tenant_id, state, since_version, applied_seq, verified_at, changed_at, changed_by, recorded_version, tables)
             VALUES (?, 'on', ?, 0, ?, ?, ?, NULL, ?)
           ON CONFLICT (tenant_id) DO UPDATE SET state = 'on', since_version = excluded.since_version, verified_at = excluded.verified_at,
             changed_at = excluded.changed_at, changed_by = excluded.changed_by, tables = excluded.tables`,
          tenantId, version, report?.checkedAt ?? null, this.iso(), actor, storedTables(CUTOVER_TABLES),
        );
        if (want) this.keep(want, null);
        return true;
      });
      if (typeof outcome === 'object') throw conflict(outcome.refused);
      if (outcome) await this.recordInRegistry(tenantId);
      // A superseded want of a tenant never flipped leaves no flag at all.
      const after = this.flag(tenantId);
      return after ? rowOf(after) : this.offRow(tenantId);
    }
    const held = this.flag(tenantId);
    if (!held || held.state === 'off') return held ? rowOf(held) : this.offRow(tenantId);
    // A superseded want leaves the tenant as it is.
    if (!current()) return rowOf(held);
    if (held.state === 'on') {
      this.options.transaction(() => {
        this.sql.exec(`UPDATE ${FLAGS} SET state = 'draining', changed_at = ?, changed_by = ? WHERE tenant_id = ? AND state = 'on'`, this.iso(), actor, tenantId);
        if (want) this.keep(want, null);
      });
    }
    await this.settleDraining(tenantId, actor);
    return rowOf(this.flag(tenantId)!);
  }

  private offRow(tenantId: string): CutoverRow {
    return { tenantId, state: 'off', sinceVersion: 0, appliedSeq: 0, verifiedAt: null, changedAt: '', changedBy: '', recorded: true, tables: [] };
  }

  /** Drain, then complete the flip off when nothing is owed and no first write is running here. */
  private async settleDraining(tenantId: string, actor: string): Promise<CutoverState> {
    let drained = false;
    try {
      drained = await this.drain(tenantId);
    } catch (err) {
      console.error(`directory cutover: draining ${tenantId} failed; the alarm tries again`, err);
    }
    // No await between the drain's answer and this transaction: nothing can start a first write in between.
    const done = drained && (this.running.get(tenantId) ?? 0) === 0 && this.options.transaction(() => {
      const held = this.flag(tenantId);
      if (!held || held.state !== 'draining') return false;
      this.sql.exec(
        `UPDATE ${FLAGS} SET state = 'off', since_version = ?, changed_at = ?, changed_by = ? WHERE tenant_id = ?`,
        takeMirrorVersion(this.sql), this.iso(), actor, tenantId,
      );
      return true;
    });
    if (done) await this.recordInRegistry(tenantId);
    else await this.rearm(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
    return this.flag(tenantId)?.state ?? 'off';
  }

  /**
   * Apply every write the object owes this directory, in `seq` order, each with its admin row, in one
   * transaction a page. Answers whether the object owes nothing more.
   */
  async drain(tenantId: string): Promise<boolean> {
    const owner = tenantOwnerOf(tenantId);
    for (let page = 0; page < DRAIN_PAGES; page++) {
      // Not with an answer read before a rewind's hold ended: it may be from the storage the restore
      // replaces (`rewindEpoch`). What the restored object owes is drained on the next pass. The rewound
      // instance answers no owed read, so one read after the release is from the restored storage.
      const epoch = this.rewindEpoch.get(tenantId) ?? 0;
      const applied = this.flag(tenantId)?.applied_seq ?? 0;
      const owed = await this.options.sender.owedAfter(owner, Number(applied));
      if ((this.rewindEpoch.get(tenantId) ?? 0) !== epoch) return false;
      if (owed.length === 0) {
        // Nothing owed: the directory's copy holds every scope write the object made. No other scope
        // write can be between its object's commit and this read: each runs in one exclusive step.
        if (this.scopesBehind(tenantId)) this.options.transaction(() => this.sql.exec(`DELETE FROM ${BEHIND} WHERE tenant_id = ?`, tenantId));
        return true;
      }
      const claimed = this.options.transaction(() => {
        // Re-read in the transaction: a concurrent drain may have applied some of these already.
        const from = Number(this.flag(tenantId)?.applied_seq ?? 0);
        const fresh = owed.filter((w) => w.seq > from).sort((a, b) => a.seq - b.seq);
        if (fresh.length === 0) return false;
        let claimsDue = false;
        // The tables the tenant's flip froze in: an owed change to any other is not the object's to make.
        const tables = new Set(this.frozenTablesOf(tenantId));
        this.sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_applying (id) VALUES (1)`);
        try {
          for (const w of fresh) {
            const carried = w.carried ?? [];
            // A scope's removal from what only this directory holds runs while its row is still here, in the
            // order `deleteScopeIn` gives it (#4128): a row routed to its tenant through the scope (a lifecycle
            // receipt, an ask, a failed object-id read) finds no tenant once the row has gone, and its removal
            // would never reach the tenant's object.
            for (const write of carried) if (write.kind === 'scopeDeleted') this.options.applyCarried(write);
            for (const change of w.changes) {
              if (!tables.has(change.table)) throw new Error(`directory cutover: ${change.table} is not a cut-over table of ${tenantId}`);
              // The object recorded the registry claim (or release) with the row: the mirror's flush settles it.
              // Asked before the write, which is what makes this copy hold the row.
              if (leavesClaimWork(change, () => this.sql.exec(`SELECT 1 FROM _substrat_connections WHERE id = ?`, (JSON.parse(change.key) as string[])[0]).toArray().length > 0)) claimsDue = true;
              writeMirrorChange(this.sql, change);
              // A connection's route is no longer needed once the directory's copy holds its record.
              if (change.table === '_substrat_connections' && change.row !== null) unrouteConnectionIn(this.sql, String((JSON.parse(change.key) as unknown[])[0]));
              // Nor a scope's, once its copy holds the row (or its removal: the id names nothing then).
              if (change.table === 'scopes') unrouteScopeIn(this.sql, String((JSON.parse(change.key) as unknown[])[0]));
              // A name's, once its copy holds the binding or its removal.
              if (change.table === 'hostnames') unrouteHostnameIn(this.sql, String((JSON.parse(change.key) as unknown[])[0]));
            }
            for (const write of carried) if (write.kind !== 'scopeDeleted') this.options.applyCarried(write);
            // An admin row is written once: a replay after a lost acknowledgement finds it there.
            for (const audit of owedAuditsOf(w)) {
              if (this.sql.exec(`SELECT 1 FROM _substrat_admin_log WHERE id = ?`, audit.id).toArray().length === 0) this.options.recordAdmin(audit);
            }
          }
          this.sql.exec(`UPDATE ${FLAGS} SET applied_seq = ? WHERE tenant_id = ?`, fresh.at(-1)!.seq, tenantId);
          // Due in the same transaction as the rows, as the mirror records an acknowledged batch's claims.
          if (claimsDue && this.options.mirror) {
            this.sql.exec(`INSERT OR IGNORE INTO directory_mirror_claims_due (owner, since) VALUES (?, ?)`, owner, this.iso());
          }
          return claimsDue;
        } finally {
          this.sql.exec(`DELETE FROM ${APPLYING}`);
        }
      });
      if (claimed) this.options.mirror?.kick();
    }
    return false;
  }

  /**
   * Run `first` as a first write of `tenantId` (counted while it runs), then drain its fallback. The write's
   * owed entry is numbered above `owedAbove`, read in the same transaction as its version: the last entry
   * this directory applied, or the floor a rewind of the object set (`raiseOwedFloor`), whichever is higher.
   * A rewound object's ledger restarts from the point's number, and the drain skips every entry at or below
   * what it applied, so a write numbered from that ledger alone would be dropped. Refused while a rewind
   * of the tenant is being asked (`holdForRewind`).
   */
  private async firstWrite<T>(tenantId: string, first: (owner: string, version: number, owedAbove: number) => Promise<T>, marksBehind = false): Promise<T> {
    const owner = tenantOwnerOf(tenantId);
    if (this.rewinding.has(tenantId)) throw substratError('unavailable', `tenant ${tenantId}'s directory object is being rewound; try again`);
    const { version, owedAbove } = this.options.transaction(() => {
      // Set before the object is asked: a reply lost, or this directory reset mid-call, leaves it standing.
      if (marksBehind) this.sql.exec(`INSERT OR IGNORE INTO directory_mirror_cutover_behind (tenant_id, since) VALUES (?, ?)`, tenantId, this.iso());
      return {
        version: takeMirrorVersion(this.sql),
        owedAbove: Math.max(Number(this.flag(tenantId)?.applied_seq ?? 0), this.owedFloor.get(tenantId) ?? 0),
      };
    });
    this.running.set(tenantId, (this.running.get(tenantId) ?? 0) + 1);
    try {
      let out: T;
      try {
        out = await first(owner, version, owedAbove);
      } catch (err) {
        // The object may have committed before its reply was lost: arm the alarm, which drains what it owes.
        await this.rearm(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
        throw err;
      }
      try {
        await this.drain(tenantId);
      } catch (err) {
        // The object made the write; the directory's copy follows from the alarm.
        console.error(`directory cutover: the fallback write of ${tenantId} failed; the alarm applies it`, err);
        await this.rearm(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
      }
      return out;
    } finally {
      const n = (this.running.get(tenantId) ?? 1) - 1;
      if (n === 0) this.running.delete(tenantId);
      else this.running.set(tenantId, n);
    }
  }

  // -- the first family: role definitions ------------------------------------

  async defineRole(tenantId: string, role: RoleDefinition, reservation: RoleReservation, seatedInScopes: boolean, audit: CutoverAdminEntry | null): Promise<RoleOutcome> {
    return this.firstWrite(tenantId, async (owner, version, owedAbove) =>
      (await this.options.sender.defineRoleFirst(owner, { version, tenantId, role, reservation, seatedInScopes, audit, owedAbove })).outcome,
    );
  }

  listRoles(tenantId: string, filter: RoleFilterRows): Promise<RoleRow[]> {
    return this.options.sender.listRoles(tenantOwnerOf(tenantId), { ...filter, tenantId });
  }

  getRole(tenantId: string, key: string): Promise<RoleDefinition | undefined> {
    return this.options.sender.getRole(tenantOwnerOf(tenantId), tenantId, key);
  }

  // -- the second family: the tenant's tuples and removal fences -----------------

  /**
   * One unit of the family (`runTupleOp`), run first in the tenant's object, then its fallback. The
   * caller has decided whatever only the directory holds; a unit that also reads what the directory
   * writes (a system switch, a connection) is run inside `ControlPlaneDO`'s exclusive step.
   */
  async tupleWrite<R extends TupleOpResult>(tenantId: string, op: TupleOp, carried?: CarriedWrite[]): Promise<R> {
    return this.firstWrite(tenantId, async (owner, version, owedAbove) =>
      (await this.options.sender.tupleFirst(owner, { version, tenantId, op, owedAbove, ...(carried && carried.length > 0 ? { carried } : {}) })).result as R,
    );
  }

  tupleRead<R>(tenantId: string, q: TupleRead): Promise<R> {
    return this.options.sender.tupleRead(tenantOwnerOf(tenantId), tenantId, q) as Promise<R>;
  }

  // -- the ninth family: the tenant's scopes ---------------------------------------

  /**
   * Whether the tenant's object may hold a scope write this directory's copy does not (`BEHIND`). A
   * directory write fenced on a scope's column refuses while it is set; the alarm drains it.
   */
  scopesBehind(tenantId: string): boolean {
    return this.sql.exec(`SELECT 1 FROM ${BEHIND} WHERE tenant_id = ?`, tenantId).toArray().length > 0;
  }

  /** #5265: up to `limit` tenants whose objects may hold a scope write this copy does not (`scopesBehind`). */
  behindTenants(limit: number): string[] {
    return this.sql.exec<{ tenant_id: string }>(`SELECT tenant_id FROM ${BEHIND} ORDER BY tenant_id LIMIT ?`, limit).toArray().map((r) => r.tenant_id);
  }

  /**
   * Bring this directory's copy of the tenant's scopes level with its object before a scope write's
   * exclusive step judges anything here: drain what the object owes when an earlier scope write may have
   * left some (`scopesBehind`). One that cannot be drained is refused, to be tried again.
   */
  async catchUpScopes(tenantId: string): Promise<void> {
    if (!this.scopesBehind(tenantId)) return;
    if (await this.drain(tenantId).catch(() => false)) return;
    await this.armDrain();
    throw substratError('unavailable', `tenant ${tenantId}'s directory object holds scope writes not yet applied here; try again`);
  }

  /**
   * Settle the tenant's registry claim work now (`DirectoryMirror.settleClaimsOf`), ahead of every other
   * owner's: a name it released is free in the registry before another tenant's claim of it is settled,
   * which the order a flush keeps cannot promise (an older entry due for the claimant runs first, and its
   * refusal is final). Refused, to be tried again, when it cannot be.
   */
  async settleClaimsOf(tenantId: string): Promise<void> {
    const mirror = this.options.mirror;
    if (!mirror) return;
    if (await mirror.settleClaimsOf(tenantOwnerOf(tenantId)).catch(() => false)) return;
    await this.armDrain();
    throw substratError('unavailable', `tenant ${tenantId}'s release of a name has not reached the registry yet; try again`);
  }

  /**
   * Before a claim of `hostname` for `tenantId` is made: the registry may still hold it for another tenant
   * whose release of it has not been settled there (a bind refused after that tenant's removal landed here
   * leaves this copy naming no one, so a retry cannot know it from the copy; and a holder that is not cut
   * over, whose removal is written here and reaches its object only through the outbox). That tenant's
   * rows still in the outbox are sent and its claim work settled first, and the bind refused, to be tried
   * again, when either cannot be (or the registry cannot be asked). A claim that stands after it is left
   * to the claim's own refusal, as before.
   */
  async settleReleaseOf(tenantId: string, hostname: string): Promise<void> {
    const read = this.options.sender.readClaim;
    if (!read || !this.options.mirror) return;
    let held: { holder: string } | null;
    try {
      held = await read('hostname', hostname);
    } catch {
      throw substratError('unavailable', `the registry could not say who holds ${hostname}; try again`);
    }
    if (held && held.holder !== tenantId) await this.settleClaimsOf(held.holder);
  }

  /** Arm the alarm to drain what the objects owe, soon. */
  async armDrain(): Promise<void> {
    await this.rearm(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
  }

  /**
   * One scope unit (`runScopeOp`), run first in the tenant's object, then its fallback, inside
   * `ControlPlaneDO`'s exclusive step (`scopeStep`), after `catchUpScopes` unless it judges nothing there. The tenant is marked behind
   * before the object is asked, and the drain that finds nothing owed clears it.
   */
  async scopeWrite<R extends TupleOpResult>(tenantId: string, op: TupleOp, carried?: CarriedWrite[]): Promise<R> {
    return this.firstWrite(
      tenantId,
      async (owner, version, owedAbove) => (await this.options.sender.tupleFirst(owner, { version, tenantId, op, owedAbove, ...(carried && carried.length > 0 ? { carried } : {}) })).result as R,
      true,
    );
  }

  // -- the registry's record, the alarm, status --------------------------------

  private async recordInRegistry(tenantId: string): Promise<boolean> {
    const held = this.flag(tenantId);
    if (!held) return true;
    try {
      await this.options.sender.record({
        tenantId, state: held.state, sinceVersion: Number(held.since_version), changedAt: held.changed_at, changedBy: held.changed_by,
      });
    } catch (err) {
      console.error(`directory cutover: recording ${tenantId}'s flag in the registry failed; the alarm tries again`, err);
      await this.rearm(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
      return false;
    }
    this.options.transaction(() =>
      this.sql.exec(`UPDATE ${FLAGS} SET recorded_version = ? WHERE tenant_id = ? AND since_version = ?`, held.since_version, tenantId, held.since_version),
    );
    return true;
  }

  /**
   * With the registry deciding, the pass this directory owes when it starts: a want the registry holds
   * wakes nothing local (`wanted` reads local flags only), such as one asked while the setting was off.
   * A pass that finds none arms nothing after it.
   */
  readsWants(): boolean {
    return this.authority === 'registry';
  }

  /** Work the alarm has: a tenant draining, one on with the switch off, owed writes, an unrecorded flip. */
  wanted(): boolean {
    return (
      this.sql.exec(
        `SELECT 1 FROM ${FLAGS} WHERE state = 'draining' OR recorded_version IS NULL OR recorded_version <> since_version ${this.options.switchedOn ? '' : `OR state = 'on'`}
         UNION ALL SELECT 1 FROM ${BEHIND} LIMIT 1`,
      ).toArray().length > 0
    );
  }

  /**
   * The alarm's pass: drain every tenant not off (a write whose fallback failed), complete the flips
   * off it can, drain back every tenant on while the switch is off, and record what the registry lacks.
   *
   * Two queues share a pass (#4122). Tenants marked behind, oldest marker first, take at most half of it:
   * their scope writes are refused until they are drained, and a copy backfill or a tenant un-delete
   * answers `unavailable` meanwhile, so they cannot wait behind healthy tenants. One whose drain does not
   * finish goes to the back of that queue. The rest of the pass, and whatever share the behind queue left,
   * is a rotation over every other tenant not off or not recorded, by `(changed_at, tenant_id)`: each pass
   * starts after the last tenant the previous one visited and wraps to the start, so no state of a flag or
   * its record ranks one tenant below another. A pass that does not finish its lap arms the next one, and a
   * lap that ended with the alarm re-armed for work (`rearm`) runs another full one, so a tenant with work
   * is reached within a lap: at most ceil(tenants / share) passes.
   */
  async retry(): Promise<void> {
    // The registry decides: adopt what it wants that this directory has not adopted or refused yet.
    if (this.authority === 'registry') {
      // A page after where the last pass stopped: a full page saves its last want and reads the next one
      // a second later; a short one is the end, and the walk starts from the oldest want again. A walk
      // that ends after a cursor arms one more pass from the start: a want that failed on an earlier page
      // had its own retry swallowed by the earlier continuation, and is tried again there.
      const page = this.options.wantPage ?? CUTOVER_ALARM_TENANTS;
      const at = this.walk();
      const after = at.wanted_at !== null && at.tenant_id !== null ? { at: at.wanted_at, tenantId: at.tenant_id } : null;
      let wants: CutoverWant[] = [];
      try {
        const read = await this.options.sender.pendingWants(page, after ?? undefined);
        wants = read.wants;
        if (read.session !== undefined && read.session === this.walk().fenced) {
          // The registry a rewind is replacing answered: its restore has not landed. Nothing is read; the
          // pass comes back once it has restarted.
          wants = [];
          await this.options.armRetry(this.now() + CUTOVER_RETRY_MS);
          throw new Error('the registry is being rewound and has not restarted yet');
        }
        const last = wants.at(-1);
        this.options.transaction(() => {
          const walk = this.walk();
          const full = wants.length >= page ? last : undefined;
          this.setWalk({ ...walk, wanted_at: full?.at ?? null, tenant_id: full?.tenantId ?? null });
        });
        if (wants.length >= page) await this.options.armRetry(this.now() + CUTOVER_CONTINUE_MS);
        else if (after) await this.options.armRetry(this.now() + CUTOVER_RETRY_MS);
      } catch (err) {
        console.error(`directory cutover: reading the registry's pending wants failed; the alarm tries again`, err);
        await this.options.armRetry(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
      }
      // Every want on the page is known before any is awaited: a tenant's older want still under way (a
      // staff call waiting on its object) then finds the newer one where it would write the flag.
      if (this.walk().epoch === at.epoch) for (const want of wants) this.noteWant(want);
      for (const want of wants) {
        try {
          await this.adopt(want, at.epoch);
        } catch (err) {
          // A refusal is recorded and final. Anything else left the want pending: the alarm comes back for it.
          if (!isRefusal(err)) {
            console.error(`directory cutover: adopting ${want.tenantId}'s want ${want.seq} failed; the alarm tries again`, err);
            await this.options.armRetry(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
          }
        }
      }
    }
    const share = Math.ceil(CUTOVER_ALARM_TENANTS / 2);
    const behindRows = this.sql.exec(
      `SELECT f.*, 1 AS behind FROM ${FLAGS} f JOIN ${BEHIND} b ON b.tenant_id = f.tenant_id ORDER BY b.since LIMIT ?`,
      share,
    ).toArray() as unknown as (FlagRow & { behind: number })[];
    const room = CUTOVER_ALARM_TENANTS - behindRows.length;
    const lap = (cond: string, args: string[], limit: number) =>
      this.sql.exec(
        `SELECT f.*, 0 AS behind FROM ${FLAGS} f
         WHERE f.tenant_id NOT IN (SELECT tenant_id FROM ${BEHIND})
           AND (f.state <> 'off' OR f.recorded_version IS NULL OR f.recorded_version <> f.since_version) ${cond}
         ORDER BY f.changed_at, f.tenant_id LIMIT ?`,
        ...args, limit,
      ).toArray() as unknown as (FlagRow & { behind: number })[];
    const after = (await this.rotation.get<[string, string] | null>(ROTATION_AFTER)) ?? null;
    let otherRows = after ? lap('AND (f.changed_at, f.tenant_id) > (?, ?)', after, room) : lap('', [], room);
    // Fewer than the room left after the cursor: this pass ends the lap, and the rest of the room starts the next.
    const lapEnds = otherRows.length < room;
    if (lapEnds && after) otherRows = [...otherRows, ...lap('AND (f.changed_at, f.tenant_id) <= (?, ?)', after, room - otherRows.length)];
    const last = otherRows.at(-1);
    await this.rotation.put<[string, string] | null>(ROTATION_AFTER, last ? [last.changed_at, last.tenant_id] : null);
    // A lap ending with work re-armed in it runs another; the mark is cleared first, so this pass's own re-arms count.
    const anotherLap = lapEnds && ((await this.rotation.get<boolean>(ROTATION_DIRTY)) ?? false);
    if (lapEnds) await this.rotation.put(ROTATION_DIRTY, false);
    const rows = [...behindRows, ...otherRows];
    for (const r of rows) {
      try {
        if (r.state === 'on' && !this.options.switchedOn) {
          this.options.transaction(() =>
            this.sql.exec(`UPDATE ${FLAGS} SET state = 'draining', changed_at = ?, changed_by = 'directory:switch-off' WHERE tenant_id = ? AND state = 'on'`, this.iso(), r.tenant_id),
          );
        }
        const state = this.flag(r.tenant_id)?.state;
        if (state === 'draining') await this.settleDraining(r.tenant_id, 'directory:drain');
        else if ((state === 'on' || Number(r.behind) === 1) && !(await this.drain(r.tenant_id))) await this.rearm(this.now() + CUTOVER_RETRY_MS);
        const held = this.flag(r.tenant_id);
        if (held && (held.recorded_version === null || Number(held.recorded_version) !== Number(held.since_version))) await this.recordInRegistry(r.tenant_id);
      } catch (err) {
        console.error(`directory cutover: the alarm's pass over ${r.tenant_id} failed`, err);
        await this.rearm(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
      } finally {
        // Still behind after its turn: to the back of the queue, so the ones after it are reached.
        if (Number(r.behind) === 1 && this.scopesBehind(r.tenant_id)) {
          this.options.transaction(() => this.sql.exec(`UPDATE ${BEHIND} SET since = ? WHERE tenant_id = ?`, this.iso(), r.tenant_id));
        }
      }
    }
    // The behind queue filled its share, the lap is not done, or another lap is owed: the next pass comes soon.
    if (behindRows.length === share || !lapEnds || anotherLap) await this.options.armRetry(this.now() + CUTOVER_RETRY_MS).catch(() => undefined);
  }

  status(query: { tenantId?: string; after?: string; limit?: number } = {}): CutoverStatus {
    const limit = Math.max(1, Math.min(query.limit ?? 100, 500));
    const counts = this.sql.exec(
      `SELECT SUM(state = 'on') AS on_, SUM(state = 'draining') AS draining, SUM(state = 'off') AS off FROM ${FLAGS}`,
    ).one() as { on_: number | null; draining: number | null; off: number | null };
    const rows = (query.tenantId
      ? this.sql.exec(`SELECT * FROM ${FLAGS} WHERE tenant_id = ?`, query.tenantId)
      : this.sql.exec(`SELECT * FROM ${FLAGS} WHERE tenant_id > ? ORDER BY tenant_id LIMIT ?`, query.after ?? '', limit)
    ).toArray() as unknown as FlagRow[];
    return {
      enabled: this.options.switchedOn,
      authority: this.authority,
      on: Number(counts.on_ ?? 0),
      draining: Number(counts.draining ?? 0),
      off: Number(counts.off ?? 0),
      tenants: rows.map(rowOf),
    };
  }
}

/**
 * The directory's cut-over as its environment sets it. Null, with its triggers dropped, when the
 * switch is off and no tenant is on or draining. A tenant not off keeps it, switch or not, so the
 * alarm can drain it back. Null too (its triggers kept, so a tenant on is refused directory writes
 * rather than diverging) when the objects are not bound. Called once, from `ControlPlaneDO`'s constructor.
 */
export function directoryCutoverFor(
  env: unknown,
  sender: CutoverSender | null,
  options: Omit<DirectoryCutoverOptions, 'switchedOn' | 'sender' | 'authority'>,
): DirectoryCutover | null {
  let on: boolean;
  try {
    on = parseDirectoryCutover(Reflect.get(env as object, 'DIRECTORY_CUTOVER'));
  } catch (err) {
    console.error('directory cutover: DIRECTORY_CUTOVER refused, no tenant may be flipped:', (err as Error).message);
    on = false;
  }
  let authority: CutoverAuthority;
  try {
    authority = parseCutoverAuthority(Reflect.get(env as object, 'DIRECTORY_CUTOVER_AUTHORITY'));
  } catch (err) {
    // The directory decides, as before the setting: a flip still works, and no want is adopted.
    console.error('directory cutover: DIRECTORY_CUTOVER_AUTHORITY refused, the directory decides:', (err as Error).message);
    authority = 'directory';
  }
  const live = cutoverLive(options.sql);
  if (!on && !live) {
    options.transaction(() => dropCutoverTriggers(options.sql));
    return null;
  }
  if (!sender) {
    console.error('directory cutover: DIRECTORY_REGISTRY / TENANT_DIRECTORY are not bound; no tenant is flipped or drained');
    return null;
  }
  // With the switch off the directory only drains tenants back, and the registry decides nothing: a want
  // asked of it stays pending, unread, to be adopted once the switch is on again, rather than refused here.
  const cutover = new DirectoryCutover({ ...options, sender, switchedOn: on, authority: on ? authority : 'directory' });
  options.transaction(() => cutover.install());
  if (options.mirror) options.mirror.firstOf = (owner) => cutover.firstOf(owner);
  return cutover;
}

/** The registry as the rewind door reaches it: its instance, and the rewind addressed to that instance. */
export interface RewindableRegistry {
  rewindState(): Promise<{ session: string }>;
  rewind(input: DirectoryObjectRewindInput, session?: string): Promise<DirectoryObjectRewound>;
}

/**
 * Rewind the registry (D-78) with the cut-over fenced FIRST (K-68 step 3e): the registry's instance is read,
 * fenced ({@link DirectoryCutover.registryRewound}), and only then asked to schedule its restore, addressed
 * to that very instance (a restarted one refuses). A reply lost after the restore was scheduled leaves the
 * fence standing, so nothing under way, and nothing that instance still answers, is adopted, until an
 * instance with a new id answers. The fence comes off only on an explicit refusal, which proves no restore
 * was scheduled. Any other failure leaves it: the call may still be running and schedule one, and an
 * instance that never restarts holds the pass back, which staff see, rather than letting a want the
 * restore removed cut a tenant over.
 */
export async function rewindRegistryFenced(
  registry: RewindableRegistry,
  cutover: DirectoryCutover | null,
  input: DirectoryObjectRewindInput,
  storage: Pick<DirectoryCutoverOptions, 'sql' | 'transaction'>,
): Promise<DirectoryObjectRewound> {
  // #4126: with no cut-over built (the switch off, no tenant on), a directory that held one keeps its
  // walk and its recorded verdicts. The rewind still moves the epoch and fences, here in its storage, or a
  // verdict recorded before it would outrank the want the rewind restored once the switch is on again,
  // leaving that want pending for good. A directory that never held one has nothing to fence.
  const fence = cutover
    ? { rewound: (session: string) => cutover.registryRewound(session), notScheduled: (session: string, prior: string | null) => cutover.registryRewindNotScheduled(session, prior) }
    : hasWalkIn(storage.sql)
      ? {
          rewound: async (session: string) => storage.transaction(() => rewindWalkIn(storage.sql, session)),
          notScheduled: (session: string, prior: string | null) => storage.transaction(() => rewindNotScheduledIn(storage.sql, session, prior)),
        }
      : null;
  if (!fence) return registry.rewind(input);
  const { session } = await registry.rewindState();
  const prior = await fence.rewound(session);
  try {
    return await registry.rewind(input, session);
  } catch (err) {
    if ((err instanceof Error ? err.message : String(err)).includes(DIRECTORY_OBJECT_REWIND_REFUSED)) fence.notScheduled(session, prior);
    throw err;
  }
}
