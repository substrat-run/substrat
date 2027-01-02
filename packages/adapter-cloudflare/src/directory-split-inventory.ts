/**
 * Every transaction site in `control-plane-do.ts`, and where it lands when the directory splits
 * (K-68, directory split; rfc/tenant-scale.md §7.2). Step 3a's inventory: steps 3b to 3f rewrite
 * these sites, and this is the list they work from.
 *
 * Kept honest by `test/directory-split-inventory.test.ts`, which reads `control-plane-do.ts` and
 * refuses any difference, per method, between this list and the file: a transaction, a
 * `writeAndAudit` call, or an `audited`/`auditedConnectLink` call added, moved or removed without a
 * row here is red. Change the row in the same PR as the site.
 *
 * `lands` (the object after the split, rfc §7.1):
 * - `registry` (G), `tenant` (D), `both` (by row: the RFC's words are in `note`), `lake` (L, K-70);
 * - `every`: schema maintenance, which each object runs over its own tables;
 * - `retired`: the whole-directory backup and restore, replaced per object by D-78.
 *
 * `crossing`:
 * - `none`: one object, one transaction, as today;
 * - `intent-first`: the change spans two objects, and commits its intent in the deciding object
 *   first (rfc §7.3; `@substrat-run/kernel`'s `directory-crossing`);
 * - `projection`: authoritative in one object, and copied to another after it commits.
 */
export type Lands = 'registry' | 'tenant' | 'both' | 'lake' | 'every' | 'retired';
export type Crossing = 'none' | 'intent-first' | 'projection';

export interface SiteRow {
  /** The `ControlPlaneDO` member the site is in. */
  method: string;
  /** How many sites that member holds. */
  sites: number;
  /** The rfc §7.2 group. */
  group: string;
  lands: Lands;
  crossing: Crossing;
  note?: string;
}

const row = (method: string, group: string, lands: Lands, crossing: Crossing = 'none', note?: string, sites = 1): SiteRow => ({
  method, sites, group, lands, crossing, ...(note ? { note } : {}),
});

const SCHEMA = 'Schema and maintenance';
const BACKUP = 'Backup and restore';
const DRIVERS = 'Store drivers';
const TENANT = 'A tenant’s state';
const ROLLUPS = 'Rollups and logs';
const REPORTS = 'Platform reports';
const HOSTNAMES = 'Hostnames';
const SCOPE_STORES = 'App scope stores';
const ROUTING = 'Routing read model';
const MIRROR = 'Dual-write (step 3b)';

/**
 * `transactionSync` and `storage.transaction` sites: 56 in code (the rfc's 48, plus the routing read
 * model's two, #3395, the dual-write's one, step 3b, the paged restore's stage, #3494, the archive
 * of a scope with its children, #2995, the cut-over's one, step 3e, and a cut-over tenant's
 * connection grant written here after its connection was judged in the tenant's object, step 3e).
 */
export const DIRECTORY_TRANSACTION_SITES: readonly SiteRow[] = [
  row('alarm', SCHEMA, 'registry', 'none',
    'The #1764 backfill (rfc: `armVersionMigrationsBackfill`, which arms it). rfc §7.2 groups it with schema work run in every object; ' +
    'what it moves is `vertical_versions` → `vertical_version_migrations`, both placed in G, so it runs in the registry only.'),
  row('applyDirectorySchema', SCHEMA, 'every', 'none',
    'The switch records’ and the membership fences’ creation with their backfill from the admin log. A new object is built at today’s shape and has no history to backfill.', 2),
  row('rebuildAtomically', SCHEMA, 'every', 'none', 'Also the site of `ensureAdminLogTenantNullable` and `ensureSweepRunsIntentKind`, which the rfc counts separately.'),
  row('ensureDirectoryColumns', SCHEMA, 'every'),

  row('snapshotDirectory', BACKUP, 'retired', 'none', 'D-78: PITR and an incremental export per object.'),
  row('loadDump', BACKUP, 'retired', 'none', 'D-78: a tenant restores into a fresh object under a new epoch. The load both restores run: `importDump`\'s and the paged one\'s (#3494).'),
  row('setDirectoryMirrorStopped', BACKUP, 'retired', 'none', 'K-68: staff stops the dual-write, or lifts the stop, with its admin row. Goes with the dual-write once every tenant is cut over.'),
  row('stageRestorePage', BACKUP, 'retired', 'none', 'The paged restore (#3494): opening the stage, and staging one page. D-78: a tenant restores into a fresh object.', 2),

  row('recordStoreDriverRevokeWalk', DRIVERS, 'registry'),
  row('storeDriverState', DRIVERS, 'registry'),
  row('storeDriverDeclarations', DRIVERS, 'registry'),
  row('storeDriverRolloutPending', DRIVERS, 'registry'),
  row('storeDriverRolloutWalked', DRIVERS, 'registry'),
  row('holdStoreDriver', DRIVERS, 'registry'),
  row('noteStoreScriptQuiet', DRIVERS, 'registry'),
  row('claimStoreDriverRebuild', DRIVERS, 'registry'),
  row('advanceStoreDriverRebuild', DRIVERS, 'registry'),

  row('provisionScopeRow', TENANT, 'tenant', 'none',
    'A new scope’s row and the admin row of its creation, judged against the tenant’s other scopes and written in one unit: all D. ' +
    'The serving script it is born on is G’s (`verticals`), read here in the same unit. For a cut-over tenant the unit is its ' +
    'object’s (`provisionScopeIn`), and that script is read before the object is asked.'),
  row('transitionScopeOrRefusal', TENANT, 'tenant', 'none', 'Read-decide-write on the scope and its tenant’s status: both in D.'),
  row('activateScopeOn', TENANT, 'tenant', 'none', 'The same, with the scope’s version: what the app serves is the registry’s, judged in the same step.'),
  row('archiveScopeFamilyOrRefusal', TENANT, 'tenant', 'none', 'A scope and its children (#2995), and the kept addresses the team’s limit releases with them (#5796): one tenant’s rows, so one object.'),
  row('defineRoleOrRefusal', TENANT, 'tenant'),
  row('assignTenantRole', TENANT, 'tenant'),
  row('deleteScopeDirectory', TENANT, 'tenant'),
  row('backfillScopeScriptCopy', TENANT, 'tenant'),
  row('claimExpiredScopeScriptCopies', TENANT, 'tenant', 'none', 'Stops being a fleet-wide claim: each tenant object claims its own (K-69).'),
  row('settleScopeScriptCopy', TENANT, 'tenant'),
  row('environmentWrite', TENANT, 'tenant', 'none',
    'D-83 (#3530): every write of an environment, with its admin row. It reads the app’s scopes, which are the same tenant’s; the two ' +
    'versions a serve is judged between are G’s, read before the object is asked.'),
  row('applyMembership', TENANT, 'tenant'),
  row('copyScopeMembership', TENANT, 'tenant', 'none',
    'K-82, after the rfc: the rollback copy of a scope’s own roles into the tenant’s roles, with the position it applied. ' +
    'Run first in a cut-over tenant’s object with the tuples it sets (the nineteenth family); refused for a tenant flipped before it.'),
  row('revokeAndFence', TENANT, 'tenant'),
  row('auditedConnectLink', TENANT, 'tenant', 'none', 'Callers: `AUDITED_CALLERS`.'),
  row('audited', TENANT, 'tenant', 'none', 'Findings. Callers: `AUDITED_CALLERS`.'),
  row('grantConnectionInDirectory', TENANT, 'tenant'),
  row('grantConnectionFirst', TENANT, 'tenant', 'none',
    'K-68 step 3e: a cut-over tenant’s grant, its connection judged in the tenant’s object first; the record is the tenant’s (D).'),
  row('revokeConnectionGrantInDirectory', TENANT, 'tenant'),
  row('writeSwitchIntent', TENANT, 'tenant'),
  row('restoreSwitchRecord', TENANT, 'tenant'),
  row('holdOwedErasure', TENANT, 'tenant', 'none',
    '#37: a subject erasure the platform owes, held before anything is erased; the erased person’s tenant’s, in one object.'),
  row('putConnectorStateFenced', TENANT, 'tenant'),
  row('putStore', TENANT, 'tenant', 'none', 'Both store ledgers (`putTenantStore`, `putBlobStore`): a row, or the one already recorded, with its audit row.'),
  row('writeImpersonation', TENANT, 'tenant', 'none', 'A support session’s start, with its audit row.'),
  row('endImpersonation', TENANT, 'tenant', 'none', 'Its end, with its audit row.'),
  row('settleUnrecordedOutcome', TENANT, 'tenant'),

  row('recordScopeStorage', ROLLUPS, 'tenant', 'none', 'A window in D, shipped to L (K-70).'),
  row('recordStorageElsewhere', ROLLUPS, 'tenant', 'none', 'recordScopeStorage’s readings for a tenant cut back while the batch waited: written here, under the same guard.'),
  row('recordRequestDay', ROLLUPS, 'lake'),
  row('pruneRequestDays', ROLLUPS, 'lake'),
  row('recordCostDay', ROLLUPS, 'lake', 'none', 'The cost rollup writes L directly.'),
  row('recordCostContainers', ROLLUPS, 'lake'),
  row('recordCostR2', ROLLUPS, 'lake'),
  row('pruneCostDays', ROLLUPS, 'lake'),
  row('recordScopeObject', ROLLUPS, 'tenant', 'none', 'The object-id map: D, projected to X.'),
  row('recordMeterDay', ROLLUPS, 'tenant', 'none', 'A window in D, shipped to L; written on the tenant object’s first wake of a day (K-69). '
    + 'The pass takes the day here over every tenant not cut over, and asks each cut-over tenant’s object for its row (the twentieth family).'),
  row('recordMeterDayElsewhere', ROLLUPS, 'tenant', 'none', 'recordMeterDay’s row for a cut-over tenant cut back while the pass waited, or since the pass that took the day: read and written here, the first of the day standing.'),
  row('pruneMeterDays', ROLLUPS, 'tenant', 'none', 'A cut-over tenant’s object prunes its own, asked when its copy shows expired rows.'),
  row('pruneScopeStorage', ROLLUPS, 'tenant', 'none', 'K-69: the pass’s net over the directory’s samples, its lake verdict read in the same transaction as the delete; a cut-over tenant’s object prunes its own.'),
  row('pruneTelemetry', ROLLUPS, 'both', 'none', 'The sender’s text in the failure records and grouped issues about a mail, once old, in one unit (`clearMailFailureText`); the rows are where recordOpsFailure lands them. To be removed with it.'),
  row('pruneTenantScopeStorage', ROLLUPS, 'tenant', 'none', 'K-69: one tenant’s storage samples past retention, from its alarm, after its reading of the day and once the lake holds them; pruneScopeStorage stays the net.'),
  row('recordWokenMeterDay', ROLLUPS, 'tenant', 'none', 'K-69 dual run: one tenant’s reading on its object’s first wake of a day, beside recordMeterDay’s, until the comparison retires the pass’s. A cut-over tenant’s is taken in its object.'),
  row('recordOpsFailure', ROLLUPS, 'both', 'projection',
    'L, with a recent window in D and platform-level rows in G. A cut-over tenant’s row is written in its object first, and the staff row and the grouped issue follow here as its carried write. The second site keeps as the platform’s one a cut-over tenant’s object did not take.', 2),
  row('insertMarkupRowAndAudit', ROLLUPS, 'both', 'none', 'The rfc counts it in G; a per-tenant markup row is D’s (§3.1), with its admin row.'),
  row('recordSweepRun', ROLLUPS, 'tenant', 'none', 'The cadence guard’s last row in D; history to L.'),

  row('recordStaleScopes', REPORTS, 'registry', 'none', 'Computed from the index and Analytics Engine (rfc §8.2).'),
  row('recordWireWalk', REPORTS, 'registry', 'none',
    'K-70: a fleet walk pass’s admin row and the down channel’s own record (`_substrat_wire_down_channel`), caught up from it in one unit.'),

  row('bindHostnameInDirectory', HOSTNAMES, 'both', 'intent-first', 'Claim and confirm in G, bind in D (rfc §7.3).'),
  row('auditedHostnameUpdate', HOSTNAMES, 'both', 'intent-first', 'A change of scope or surface re-claims in G under the new crossing; issuance state is D’s alone.'),

  row('verticalScopeStores', SCOPE_STORES, 'registry'),

  // #3395 (K-72): the routing read model. Its writer is one function every source calls, so after the
  // split each object that holds route source rows (the registry: verticals; a tenant object: hostnames,
  // scopes, its tenant) runs these over its own tables and its own ledger.
  row('installRouteReadModel', ROUTING, 'every', 'none', 'The read model’s outbox, ledger and capture triggers, created with the object.'),
  row('publishRouteReadModel', ROUTING, 'every', 'none', 'The backfill: marks every key the object can publish dirty.'),
  row('constructor', MIRROR, 'retired', 'projection',
    'The transaction `directory-mirror.ts` installs its triggers and reads each flush batch in, and the one `directory-cutover.ts` ' +
    '(step 3e) flips a tenant, takes a first write’s version, applies its fallback and fences a registry rewind in. Both are the old directory’s side of ' +
    'the split: they exist only while both are written (3b–3e), and 3f’s reverse copy replaces them.', 2),

  row('writeAndAudit', '`writeAndAudit`', 'both', 'none', 'Split by caller: `WRITE_AND_AUDIT_CALLERS`.'),
  ...['markScopeSettings', 'markScopeMove'].map((m) => row(m, 'transactionSync → D', 'tenant', 'none',
    'A scope’s delivery lock (`scope_sign_in_detached`, D, beside the row it reads): judged and written in one unit, with no admin row. ' +
    'For a cut-over tenant that unit is its object’s (`markSettingsIn`, `markMoveIn`).')),
  row('setEgressPolicy', 'transactionSync → D', 'tenant', 'none', 'D-91: the tenant’s own egress policy for one app, on its row with the admin row, both D.'),
];

/**
 * The members that call `writeAndAudit`: the 46 rfc §7.2 splits (19 G, 21 D, 2 L, 4 crossing), and the four
 * step 2 added afterwards (#3403's outbox shipping, #3406's window prune), which each object runs over its own,
 * and D-83's six (#3530 steps 3, 4 and 6) and K-63's one (#3624), each in the tenant's object, and K-65's two (#3539),
 * on the vertical's row in the registry, and #3374 (c)'s one and the archive-script retention's one, on a version's row there.
 */
export const WRITE_AND_AUDIT_CALLERS: readonly SiteRow[] = [
  ...['recordStoreDriverRelease', 'approveStoreDriverReleaseAndAudit', 'revokeStoreDriverReleaseAndAudit', 'beginStoreDriverRollout',
    'finishStoreDriverRollout', 'insertVertical', 'updateVertical', 'insertVersion', 'setVerticalServing',
    'recordMigrationsExtracted', 'recordWireAuth', 'setScriptScopeForm', 'setAdmission', 'admitVersion', 'rejectVersion', 'promoteChannel',
    'registerIdentityPool', 'setIssueStatus'].map((m) => row(m, 'writeAndAudit → G', 'registry')),
  ...['recordEarlierMajorPromote', 'setEarlierMajorServing'].map((m) =>
    row(m, 'writeAndAudit → G', 'registry', 'none', 'K-65 (#3539): a release into an earlier major, judged and recorded on the app’s row in G.')),
  row('deleteVertical', 'writeAndAudit → crossing', 'both', 'projection',
    'The registry’s rows in G. D-91: each tenant’s own egress policy for the app is removed from its row in D first, one step for each with an admin row there (deleteVerticalApart); an unreachable D refuses the delete, and the call made again takes the rest.'),
  row('setVersionRetirement', 'writeAndAudit → G', 'registry', 'none', '#3374 (c): a version’s retirement date, judged and recorded on the version’s row in G.'),
  row('markVersionBundlePruned', 'writeAndAudit → G', 'registry', 'none', 'The archive-script retention: that a version’s archive script was deleted, recorded once on the version’s row in G.'),
  row('recordStoreScriptDeleted', 'writeAndAudit → G', 'registry', 'none', 'D-70 option 1: the store-script retention’s delete, its quiet record removed with the admin row, in G beside the store driver.'),
  row('clearVersionBundlePruned', 'writeAndAudit → G', 'registry', 'none', 'The archive-script retention’s undo of its own mark, a compare-and-set on the version’s row in G.'),
  row('revokeOutsideReleaseUnlessSelected', 'writeAndAudit → G', 'registry', 'none', '#2614: a release’s revoke in G, judged over every tenant’s connections, which it reads from G’s copy.'),
  ...['setTenantName', 'writeTenantTuple', 'writeOrgTenantTuple', 'writeTenantSystemGrant',
    'setScopeExpiresAt', 'keepAlivePendingScopeCopy', 'moveScopeRowNow', 'markScopeStoresFenced', 'markScopeProvisioned', 'insertOrg',
    'grantEntitlement', 'revokeEntitlement', 'insertConnection', 'updateConnectionSecret', 'selectConnectorReleaseAndAudit', 'revokeConnection', 'linkIdentity',
    'unlinkIdentity', 'scopeIdentityLink'].map((m) => row(m, 'writeAndAudit → D', 'tenant')),
  row('recordScopeSignIn', 'writeAndAudit → D', 'tenant', 'none',
    'K-67: the sign-in a scope’s instance was delivered, on the scope’s row, with its admin row; its delivery’s hold ' +
    '(`scope_sign_in_holds`, D, beside the row) released or tainted in the same transaction. For a cut-over tenant (step 3e, #4133) ' +
    'the holds are its object’s: the judgement, the hold’s settlement and the row are one unit there (`recordSignInIn`).'),
  row('beginScopeSignIn', 'writeAndAudit → D', 'tenant', 'none',
    'K-67: a delivery that changes the scope’s sign-in clears it, with its admin row, as it takes the hold. For a cut-over tenant ' +
    '(step 3e, #4133) the clear and the hold are one unit in its object (`beginSignInIn`).'),
  row('recordDependentErasures', 'writeAndAudit → D', 'tenant', 'none',
    'K-63 (#3624): an erasure owed to a master’s dependents is the erased person’s tenant’s, in one object, with its admin row.'),
  row('recordOwedErasure', 'writeAndAudit → D', 'tenant', 'none',
    '#37: one try at a subject erasure the platform owes, with its admin row. Written in the directory for every tenant; it moves ' +
    'to the tenant’s object with the admin log’s writer (step 3f, B5).'),
  row('markAccessLogDrained', 'writeAndAudit → L', 'lake', 'none', 'Log housekeeping: the access log ships to L (K-70).'),
  ...['ackDirectoryOutbox', 'advanceDirectoryLakeBackfill', 'advanceDirectoryLakeArchiveBackfill', 'setDirectoryLakeCapture'].map((m) =>
    row(m, 'writeAndAudit → each object’s outbox (#3403)', 'both', 'none', 'K-70 shipping: every object ships its own outbox, so it runs in whichever holds it.')),
  row('pruneDirectoryLakeWindow', 'writeAndAudit → each object’s window (#3406)', 'both', 'none',
    'K-70: the prune to the window runs in each object over the data sets it holds, once the lake holds them.'),
  row('pruneAccessLog', 'writeAndAudit → L', 'lake', 'none', 'Log housekeeping.'),
  row('deleteShippedAccessLog', 'writeAndAudit → L', 'lake', 'none', 'Log housekeeping: the stamp and the prune of one shipment as one delete.'),
  row('shredAdminArchiveKey', 'writeAndAudit → each object’s archive keys', 'both', 'none',
    'K-70: an owner’s archive key is held where its admin rows are written: a tenant’s in its object, the platform’s in the registry.'),
  row('createTenantHere', 'writeAndAudit → crossing', 'both', 'intent-first',
    'Claim id and slug in G, create the tenant object with its record, owner seat and admin row, confirm in G. ' +
    'A provisioner creating a managed tenant (#412) is the seventh crossing, D → D, through its platform intent. ' +
    'Built behind `DIRECTORY_TENANT_CLAIMS=registry` (off; `directory-tenant-claims.ts`): G leases id and slug, the row is written, G confirms.'),
  row('setServingHold', 'writeAndAudit → crossing', 'both', 'projection',
    'D-88: decided on the payer’s row in its D, and written onto every tenant it pays for, so each D reads its own; a changed tenant’s lifecycle revision moves with it, as setBackgroundPause’s (#4280); one D each after the split.'),
  row('setServingHoldApart', 'writeAndAudit → crossing', 'both', 'projection',
    'setServingHold where one of the payer’s tenants keeps its own row (K-68): each tenant’s object written in turn, the payer’s first with the admin row; a failure throws and the call made again sets the rest.'),
  row('setBackgroundPause', 'writeAndAudit → crossing', 'both', 'projection',
    'D-88’s hard cap at the allowance: setServingHold’s write on the pause’s column, onto every tenant the payer pays for, so each D reads its own.'),
  row('setBackgroundPauseApart', 'writeAndAudit → crossing', 'both', 'projection',
    'setBackgroundPause where one of the payer’s tenants keeps its own row (K-68), as setServingHoldApart.'),
  row('setTenantStatusJudged', 'writeAndAudit → crossing', 'both', 'projection', 'Authoritative in D; projected to G, X and the edge read model (D-77). Nothing decides from the copy. With `DIRECTORY_TENANT_CLAIMS=registry`, `setTenantStatus` first refuses an un-delete of a tenant the registry removed.'),
  row('reapTenantHere', 'writeAndAudit → crossing', 'both', 'intent-first', 'Driven by the tenant object; hostnames released in G, then the slug; the id kept as a tombstone. `reapTenant` hands a tenant still cut over back to the directory first. Behind `DIRECTORY_TENANT_CLAIMS=registry` (off), G tombstones the id and frees the slug before the rows are emptied.'),
  row('deleteHostname', 'writeAndAudit → crossing', 'both', 'intent-first', 'Unbind in D, then release the claim in G.'),
];

/** The members that call `audited` (findings) and `auditedConnectLink` (connect links): all D. */
export const AUDITED_CALLERS: readonly SiteRow[] = [
  'insertConnectLink', 'revokeConnectLink', 'consumeConnectLink', 'restoreConnectLink',
  'pruneFindings', 'setFindingStatus', 'createFindingRule', 'revokeFindingRule',
  // D-92 Q3: support grants, and the read under one, which judges and records in one unit.
  'giveSupportGrant', 'revokeSupportGrant', 'openSupportRead',
].map((m) => row(m, 'audited / auditedConnectLink', 'tenant'));

/**
 * The rfc counts 53 transaction sites: a text search, which also matched five comments. These are
 * the five names it gives that hold no site of their own, so the 48 it names, with #3395's two, are the whole list.
 */
export const RFC_COUNTED_NOT_SITES: readonly { name: string; why: string }[] = [
  { name: 'addColumn', why: 'a comment above `rebuildAtomically` mentions `transactionSync`; `addColumn` itself runs one ALTER' },
  { name: 'ensureAdminLogTenantNullable', why: 'calls `rebuildAtomically`, the site' },
  { name: 'ensureSweepRunsIntentKind', why: 'calls `rebuildAtomically`, the site' },
  { name: 'importDump (sync)', why: '`importDump` held one async `transaction` (now in `loadDump`, #3494); the sync one counted is a comment inside it' },
  { name: 'swapConnectorState', why: 'one compare-and-set `UPDATE … WHERE`, atomic without a transaction; the count matched the comment on `putConnectorStateFenced`' },
];
