import type { AccessLogMethod, AdminAction } from '@substrat-run/contracts';
import type { AdminLakeKeep, LakeKeep } from './directory-lake-projection.js';

/**
 * The directory lake's projection tables (#3481): for each admin action, the paths of `before` and
 * `after` the lake may hold, and for each access-log method, the paths of `params`. The rules are in
 * `directory-lake-projection.ts`. This file is the part a reviewer reads.
 *
 * **What a path may name:** ids (ULIDs and other platform ids, which K-37 treats as pseudonymous,
 * as the backups and the event lake do), statuses and other enums, counts, digests, times, and
 * names that are the platform's vocabulary (a permission key, a role key, a module, a provider, a
 * vertical's slug). **What it may not:** anything a person or a third party typed, or that names a
 * person or their account outside the platform. That covers a reason or a note, a label, a tenant's,
 * org's or scope's name or slug, a hostname, an identity provider's subject id, a provider's account
 * reference, a repository or branch name, an error's text, a staff query's SQL, and attachment keys.
 * `directory-lake-projection.test.ts` refuses a path ending in one of those names.
 *
 * Every action and every method has an entry: the types are keyed on `adminAction` and
 * `ACCESS_LOG_METHODS`, so a new one does not compile until it is given one, and the test holds the
 * tables to the lists at run time too. `NONE` is a deliberate entry: the lake keeps the row's envelope
 * and none of the column.
 */

const NONE: AdminLakeKeep = { before: [], after: [] };
const after = (...paths: string[]): AdminLakeKeep => ({ before: [], after: paths });
const both = (before: readonly string[], afterPaths: readonly string[]): AdminLakeKeep => ({ before, after: afterPaths });

/** The two-row audited operations (#2064): an intent, then an outcome, paired by `operationId`. */
const PHASE = ['operationId', 'phase', 'changed', 'superseded'] as const;
const NODE = ['node.tenantId', 'node.scopeId'] as const;
const STATUS = both(['status'], ['status']);
const ROLE = [...PHASE, ...NODE, 'principalId', 'orgId', 'roleKey', 'expiresAt'] as const;
/** #4586: one per-entity grant taken back — the request, and the phase it reached. */
const REVOKE = [...PHASE, ...NODE, 'principalId', 'permission', 'entity.entityType', 'entity.entityId'] as const;
const SWITCH_PEER = [...PHASE, 'vertical', 'calls', 'permissions'] as const;
const SWITCH_SYSTEM = [...PHASE, 'moduleId', 'permissions', 'schedules'] as const;
/** Never `plan`: it is stored as whatever string the grant was given. */
const ENTITLEMENT = ['entitlementKey', 'expiresAt', 'quota'] as const;
const SESSION = ['id', 'actor', 'principal', 'tenantId', 'scopeId', 'mode', 'startedAt', 'expiresAt', 'endedAt'] as const;
const LINK = ['id', 'provider', 'status'] as const;
const DRIVER = ['driver', 'sha256', 'sourceCommit', 'seq', 'action'] as const;
/** A store-driver release and its approval: never a reason, the review's evidence text or a repository. */
const RELEASE = [
  ...DRIVER, 'uploadedAt', 'uploadedBy', 'approvalId', 'approvedAt', 'approvedBy', 'className', 'foundation', 'operations', 'schema',
  'revokedAt', 'revokedBy', 'revokedEmergency', 'sourceReferences.commit',
  ...['envelopeChecked', 'noModuleStateChecked', 'reservedOperationsChecked'].map((k) => `isolationReview.${k}.checked`),
  ...['envelopeVerifiedOutsideDriver', 'noOutboundAccess', 'separateScriptPerTenant'].map((k) => `isolationReview.${k}.met`),
] as const;
/**
 * An outside connector's release (#2614): the provider, the digest, the approval's id and the
 * manifest's platform vocabulary (protocol major, roles, permission keys). Never a reason, the review's
 * evidence, a repository, the hosts it declares, or the package name and version the uploader typed.
 */
const OUTSIDE_RELEASE = [
  'provider', 'digest', 'approvalId', 'emergency', 'sourceReferences.commit',
  'manifest.protocolMajor', 'manifest.roles', 'manifest.grants',
  ...['egressLimitedToDeclaredHosts', 'credentialBehindRelay', 'resourceLimitsEnforced'].map((k) => `isolationReview.${k}.met`),
] as const;
/** A rollout or rollback of a store driver: never its detail text. */
const ROLLOUT = [...DRIVER, 'actor', 'state', 'startedAt', 'endedAt', 'fromSha256', 'previousGoodSha256'] as const;

export const ADMIN_LOG_LAKE_KEEP: { readonly [A in AdminAction]: AdminLakeKeep } = {
  // Roles, grants and membership: principal, org and role ids, permission keys.
  defineRole: both(['key', 'holder', 'permissions', 'source'], ['key', 'holder', 'permissions', 'source']),
  assignRole: after(...ROLE),
  unassignRole: both(ROLE, ROLE),
  grant: after(...PHASE, ...NODE, 'principalId', 'permission', 'entity.entityType', 'entity.entityId', 'expiresAt', 'grantedBy'),
  grantEntityShape: after(...PHASE, ...NODE, 'principalId', 'permission', 'permissions', 'entityType', 'entity.entityType', 'entity.entityId', 'grantedBy'),
  revokeEntityGrant: both(REVOKE, REVOKE),
  reconcileEntityGrantShapes: after(...NODE, 'shapes', 'retired', 'toppedUp'),
  grantToOrg: after(...PHASE, ...NODE, 'orgId', 'permission', 'entity.entityType', 'entity.entityId'),
  grantToSystem: after(...PHASE, ...NODE, 'moduleId', 'permission', 'expiresAt', 'grantedBy'),
  grantToConnection: after(...NODE, 'connectionId', 'provider', 'permission'),
  revokeFromConnection: both(['connectionId', 'permission', 'revokedBy'], ['provider']),
  createOrg: after('id', 'tenantId'),
  addMember: after('orgId', 'principal', 'expiresAt'),
  removeMember: both(['principal', 'orgId'], []),
  // K-82: a person's roles as a scope decided them, and that scope event's id.
  copyScopeMembership: both(['principal', 'roles'], ['principal', 'roles', 'scopeId', 'position']),
  transferOwner: after(...PHASE, 'from', 'to', 'abandon', 'outcome', 'fromRevoked'),
  rewindIssuer: after(...PHASE, 'change', 'point.id', 'point.takenAt', 'undo.id', 'undo.takenAt'),
  endIssuerRewind: after(...PHASE, 'change', 'rewindIds', 'signInsEnded', 'mailCancelled', 'shutOutAgain', 'administratorsRemoved', 'clientsStopped',
    'passwordsCleared', 'accountsRemoved', 'shutOutForAddress', 'kept.administrators', 'kept.clients'),
  pauseRegion: after('regionId', 'placedScopes'),
  resumeRegion: after('regionId'),
  manageScopeMember: after(...PHASE, 'change', 'caller', 'principal', 'roleKey', 'from', 'to', 'revoked', 'systemHeld'),
  // Kill switches and their restores: module, vertical and permission keys.
  reassertSystemSwitch: after(...SWITCH_SYSTEM, 'inUnit', 'staleCarry'),
  restoreToSystem: after(...SWITCH_SYSTEM),
  revokeFromSystem: after(...SWITCH_SYSTEM),
  reassertPeerSwitch: after(...SWITCH_PEER, 'inUnit'),
  restoreToPeer: after(...SWITCH_PEER),
  revokeFromPeer: after(...SWITCH_PEER),
  setPeerBinding: after(...PHASE, 'vertical', 'targetScopeId', 'previousScopeId', 'contracts', 'people'),
  // D-83: an environment's app and its preview's scope; never its name, which a person typed.
  defineEnvironment: after('vertical', 'scopeId'),
  removeEnvironment: both(['vertical', 'scopeId'], []),
  setEnvironmentServing: both(['ref', 'versionId'], ['vertical', 'scopeId', 'ref', 'versionId', 'acknowledged', 'supersededMajor', 'forgotten']),
  setEnvironmentEffects: both(['effects'], ['vertical', 'scopeId', 'effects']),
  // D-83 (#3530): the target app's slug and whether a recording is held; never the recording, which holds its data.
  setEnvironmentPeerRecording: both(['recorded'], ['vertical', 'scopeId', 'target', 'recorded']),
  // D-83 (#3530): the target app's slug and whether a pairing is held; never the pair's name, which a person typed.
  setEnvironmentPeerPair: both(['paired'], ['vertical', 'scopeId', 'target', 'paired']),
  // D-93 Q3: the provider's slug and whether a recording is held; never the recording.
  setEnvironmentConnectorRecording: both(['recorded'], ['vertical', 'scopeId', 'provider', 'recorded']),
  // D-83 (#3530): the declared key, whether a value is held and whether as a secret; never the value, which a person typed.
  setEnvironmentSetting: both(['set', 'secret'], ['vertical', 'scopeId', 'key', 'set', 'secret']),
  // Capabilities (#1672): never the label a sharer typed. The secret and its hash are never written.
  mintCapability: after(...PHASE, 'mode', 'principal', 'expiresAt', 'maxUses', 'capabilityId'),
  revokeCapability: both(
    [
      'id', 'principal', 'mode', 'action', 'operations', 'permissions', 'attachments', 'entity.entityType', 'entity.entityId',
      'expiresAt', 'maxUses', 'uses', 'mintedAt', 'mintedBy', 'lastUsedAt', 'revokedAt', 'revokedBy',
    ],
    [...PHASE, 'capabilityId', 'revoked', 'notFound'],
  ),
  // Tenants: never the name or slug a person chose.
  createTenant: after('id', 'status', 'createdAt', 'deletingAt', 'provisionedByTenant'),
  setTenantStatus: STATUS,
  setTenantName: NONE,
  // D-88: the hold's lapse instant and how many tenants it covers; the payer is the row's subject.
  setServingHold: both(['until'], ['until', 'tenants']),
  // D-88: the pause's lapse instant and how many tenants it covers; the payer is the row's subject.
  setBackgroundPause: both(['until'], ['until', 'tenants']),
  // D-91: the app; never the hosts, which a person typed.
  setEgressPolicy: after('vertical'),
  // The connections the reap revoked, by id, so the lake records them as it records each revoke.
  reapTenant: both(['status'], ['status', 'connectionsRevoked']),
  // Scopes: never the scope's name or slug.
  provisionScope: after('kind', 'vertical', 'storageShape', 'jurisdiction', 'forkedFrom', 'forkedAt', 'expiresAt'),
  activateScope: STATUS,
  suspendScope: STATUS,
  unsuspendScope: STATUS,
  archiveScope: STATUS,
  unarchiveScope: STATUS,
  reapScope: both(['status'], ['status', 'backupRef']),
  setScopeExpiresAt: both(['expiresAt'], ['expiresAt']),
  // K-67: an issuer is a hostname and a client id is the issuer's, so the lake keeps neither.
  recordScopeSignIn: NONE,
  setScopeServingRef: both(['servingRef'], ['servingRef', 'acknowledged']),
  bindScopeVersion: both(
    ['servingRef', 'version', 'versionId'],
    [
      'versionId', 'vertical', 'version', 'via', 'servingRef', 'expectedVersionId', 'expectedServing.ref', 'expectedServing.versionId',
      'expectedServing.vertical', 'acknowledged', 'approval.needed',
    ],
  ),
  markScopeProvisioned: after('versionId', 'withheldVersionId', 'withheldFor', 'retirementsFinished', 'boundShapes'),
  markScopeStoresFenced: both(['storesFencedAt'], ['storesFenced']),
  issueProjectClone: after('projectId', 'phase', 'operationId'),
  markScopeCopy: after('outcome'),
  clearScopeCopyMark: after('outcome'),
  backfillScopeCopy: both(['erasureEpoch'], ['scriptRef', 'fromLogId']),
  resolveKeptCopy: both(['script', 'keptAt', 'revision', 'signInRecords'], ['action', 'liveScript', 'revision', 'outcome']),
  importScope: after('sourceScopeId', 'tables', 'capturedAt', 'reprojected'),
  restoreScope: after(
    'sourceScopeId', 'tables', 'capturedAt', 'loadedFrom', 'masked', 'moduleObjects.carried', 'storeErasureIncomplete', 'storeErasuresReplayed', 'storeErasureSourceUnknown',
  ),
  rewindScope: after('bookmark', 'force', 'delegated'),
  rewindDirectoryObject: after('object', 'bookmark', 'at', 'force'),
  restoreDirectoryObject: after('object', 'key', 'force'),
  setDirectoryMirrorStopped: both(['stopped'], ['stopped']),
  deleteSnapshot: after('forkedFrom', 'forkedAt', 'expiresAt', 'kind'),
  provisionTenantStore: after('binding', 'kind', 'ref'),
  provisionBlobStore: after('binding', 'kind', 'ref'),
  moveImportCursor: after(...PHASE, 'replayId', 'mode', 'from', 'source', 'cursor', 'previous', 'archived'),
  redriveDelivery: after('intentId', 'eventId', 'executorId', 'moved'),
  eraseBuilderSender: after(
    'runId', 'dryRun', 'projects', 'threads', 'messages', 'historyEntries', 'titles',
    'unattributed.messages', 'unattributed.historyEntries', 'unattributed.titles',
    'agents.visited', 'agents.busy', 'agents.failed', 'more',
  ),
  requestScopeFacetMove: after('outcome', 'class'),
  withdrawScopeFacetMove: after('outcome', 'class'),
  rollBackScopeFacet: after('outcome', 'class'),
  requestScopeFacetRollback: after('outcome', 'class'),
  withdrawScopeFacetRollback: after('outcome', 'class'),
  resendBrokerDeadLetter: after('messageId', 'receiver', 'moved'),
  discardBrokerDeadLetter: after('messageId', 'receiver', 'moved'),
  resumeBrokerReceiver: after('receiver', 'moved'),
  sendBrokerMessageNow: after('messageId', 'receiver', 'moved'),
  // Not what `shut` read: recovery points and ids stay in the directory. Never the environment's name, which a person typed.
  moveDeliveryBroker: after('app', 'script', 'call', 'step', 'outcome', 'to', 'limit'),
  // #4379: ids and counts only; a project id is a ULID.
  backfillStudioRemovedProjects: after('dryRun', 'cursor', 'nextCursor', 'judged', 'removed', 'listed', 'unreadable', 'already', 'projectIds', 'alreadyIds', 'answered', 'askedIds'),
  keepStudioRemovedProject: after('projectId', 'dropped', 'answered'),
  sweepOrphanAttachments: after('dryRun', 'listed', 'candidates', 'orphans', 'deleted', 'fencedUntil'),
  // Hostnames: never the hostname itself, which can be a person's name, nor a note.
  bindHostname: after('tenantId', 'scopeId', 'surface', 'region', 'canonical'),
  unbindHostname: both(['status'], ['freed', 'limit', 'archivedScopeId']),
  setHostnameStatus: both(['status'], ['status']),
  setHostnameIssuance: both(['status'], ['status']),
  // The registry: a vertical's slug is the platform's name for it; never its display name, its
  // repository or its branch.
  // Its connectors' and settings' keys and flags, never their labels or descriptions.
  registerVertical: after(
    'slug', 'ownerTenant', 'source', 'listed', 'sendsEmail', 'entitlements', 'provides', 'provisions', 'ownerGrants',
    'connectors.provider', 'connectors.binds', 'connectors.dispatches', 'connectors.events', 'connectors.grants', 'connectors.sweeps',
    'connectors.fields.key', 'connectors.fields.secret', 'envSpec.key', 'envSpec.required', 'envSpec.secret',
  ),
  deleteVertical: both(['slug', 'ownerTenant', 'source'], []),
  publishVersion: after(
    'id', 'verticalSlug', 'version', 'manifestDigest', 'permissionDigest', 'migrationDigest', 'deploymentRef', 'admission',
    'origin.source', 'origin.gitCommit',
  ),
  requestPublish: after('slug'),
  admitVersion: both(['admission'], ['admission']),
  rejectVersion: both(['admission'], ['admission']),
  setVersionRetirement: both(['retiresAt'], ['versionId', 'retiresAt']),
  pruneVersionBundle: both(['bundlePrunedAt'], ['versionId', 'deploymentRef', 'bundlePrunedAt']),
  unpruneVersionBundle: both(['versionId', 'bundlePrunedAt'], ['bundlePrunedAt']),
  deleteStoreScript: both(['quietSince'], ['scriptName', 'driver', 'vertical']),
  // Why an approval was needed, never who gave it.
  promoteVersion: both(['versionId', 'version'], ['channel', 'versionId', 'version', 'acknowledged', 'approval.needed']),
  setVerticalServing: both(['ref', 'versionId'], ['vertical', 'ref', 'versionId']),
  setVerticalListed: both(['listed'], ['listed']),
  setVerticalInstallsBlocked: both(['installsBlocked'], ['installsBlocked']),
  setVerticalTenantProvisioner: both(['tenantProvisioner'], ['tenantProvisioner']),
  setVerticalEmailSender: both(['emailSender'], ['emailSender']),
  setVerticalTraceSampling: both(['serving', 'previews'], ['serving', 'previews']),
  recordMigrationsExtracted: after('vertical', 'versionId', 'digest'),
  // D-94: never the login's issuer or subject, which name a person's account at an issuer.
  admitStudioBuilder: after('vertical', 'versionId'),
  confirmStudioInstall: after('vertical', 'versionId', 'installScopeId', 'reviewDigest'),
  recordWireAuth: after(
    'vertical', 'deploymentRef', 'versionId', 'record.envelope', 'record.state', 'record.audience', 'record.routerKids',
    'record.platformKids', 'record.withheld', 'record.walkHold.at', 'record.walkHold.bindings', 'record.walkHold.more',
  ),
  setScriptScopeForm: both(['state'], ['vertical', 'deploymentRef', 'state']),
  // The scripts it reached, by deployment ref; never why one was refused, skipped or failed.
  walkWireAuth: after(
    'apply', 'confirm', 'startedAt', 'from', 'next', 'walked', 'updated', 'held', 'released', 'skipped.deploymentRef', 'failed.deploymentRef',
  ),
  // Store drivers.
  uploadStoreDriverRelease: after(...RELEASE),
  approveStoreDriverRelease: after(...RELEASE),
  revokeStoreDriverRelease: both(RELEASE, RELEASE),
  rollOutStoreDriver: after(...ROLLOUT),
  rollBackStoreDriver: after(...ROLLOUT),
  rebuildStoreDriver: after('driver', 'outcome', 'uploaded', 'walked', 'deployFinished'),
  // Outside connector releases.
  uploadOutsideConnectorRelease: after(...OUTSIDE_RELEASE),
  approveOutsideConnectorRelease: after(...OUTSIDE_RELEASE),
  revokeOutsideConnectorRelease: after(...OUTSIDE_RELEASE),
  selectOutsideConnectorRelease: both(['digest'], ['id', 'provider', 'digest', 'approvalId']),
  uploadStoreKindRelease: NONE,
  rollOutStoreKind: NONE,
  rollBackStoreKind: NONE,
  // The event drain and the directory's own drains.
  drainEvents: after('drained', 'requested', 'drainedAt'),
  // `by` names the scope's own alarm where it, not the pass, deleted (#3540 (c)); `at` is when its last run did.
  pruneEvents: after('pruned', 'drainedBefore', 'by', 'at', 'upTo'),
  redrainEvents: after('intent', 'drainedBefore', 'delegated', 'redrained'),
  drainAccessLog: after('drained', 'upToId', 'drainedAt', 'ref', 'rows'),
  pruneAccessLog: after('pruned'),
  setDirectoryLakeCapture: after('enabled', 'disabled', 'capturing', 'archive'),
  drainDirectoryOutbox: after('acked', 'upToSeq', 'ref'),
  backfillDirectoryLake: after('dataset', 'after', 'next', 'done'),
  backfillAdminArchive: after('after', 'next', 'done', 'archive.since', 'archive.until'),
  pruneDirectoryLake: after('dataset', 'pruned', 'before'),
  shredAdminArchive: after('owner', 'keyDestroyed', 'tombstoned'),
  restoreDirectory: after('capturedAt', 'tables', 'paged', 'stagedPages'),
  // Erasure and access (K-37): the subject's id is the pseudonymous key the witness exists to keep.
  // Never the case reference staff typed.
  subjectAccess: after(
    'subjectId', 'generatedAt', 'requesterVerified', 'jurisdiction', 'residencyExempt', 'events', 'erasedEvents', 'records',
    'stores', 'unreachedEntities', 'hookEntities', 'recipients',
  ),
  // K-63 (#3624): which dependents an erasure reached, and how. A failure's text can carry a
  // deployment's answer, so `error` stays in the directory.
  eraseAtDependents: after(
    'subjectId', 'dependents.vertical', 'dependents.scopeId', 'dependents.outcome', 'dependents.logins', 'dependents.seats',
    'dependents.attempts',
  ),
  // #37: which forks of an erased scope were held as owed, and how each stood then. Scope ids and outcomes
  // only; the notes are the platform's own words and stay in the directory.
  eraseAtForks: after('subjectId', 'forks.scopeId', 'forks.archived', 'forks.outcome'),
  // #37: one try at a subject erasure the platform owes. The reason is a status and the platform's own
  // phrase, and still stays in the directory, beside `eraseAtDependents`'s `error`.
  subjectShredOwed: after('subjectId', 'outcome', 'attempts', 'nextAt'),
  shredSubject: both(
    ['erasureEpoch', 'path'],
    [
      'subjectId', 'eventsRedacted', 'intentsRedacted', 'jobRunsRedacted', 'verticalRows', 'hookRows', 'unreachedEntities',
      'keyDestroyed', 'tombstoned', 'storeErasures.binding', 'storeErasures.erased',
    ],
  ),
  // Impersonation (K-42): who, as whom, when; never the reason staff typed.
  beginImpersonation: after(...SESSION),
  endImpersonation: both(SESSION, SESSION),
  // Entitlements, identities, connections and connect links: never an external subject id, an
  // account reference or a provider's organization number, a label, a folder or a failed phase's text.
  grantEntitlement: both(ENTITLEMENT, ENTITLEMENT),
  revokeEntitlement: both(ENTITLEMENT, ENTITLEMENT),
  registerIdentityPool: after('provider', 'topology', 'tenantId'),
  linkIdentity: after('provider', 'principal'),
  unlinkIdentity: both(['principal'], []),
  createConnection: after('id', 'provider', 'scopes', 'createdBy', 'ownerScopeId'),
  updateConnectionSecret: after('id', 'provider', 'rotatedAt', 'expiresAt', 'rotatedBy'),
  revokeConnection: both(['status'], ['id', 'provider', 'status', 'revokedAt']),
  bindConnectionScope: after(
    ...PHASE, 'connectionId', 'provider', 'operation', 'permission', 'kind', 'form', 'years', 'firstPass', 'writeback.read',
    'writeback.record', 'currency', 'window.fromYear', 'window.toYear', 'horizonYears', 'requestedBy',
  ),
  shareConnectionScope: after('connectionId', 'provider', 'shared', 'unbound', 'requestedBy'),
  mintConnectLink: after('id', 'provider', 'createdBy', 'expiresAt'),
  revokeConnectLink: both(['status'], LINK),
  consumeConnectLink: both(['status'], LINK),
  restoreConnectLink: both(['status'], LINK),
  // Findings, issues and the markup schedule: never a reason or a rule's subject.
  setIssueStatus: both(['fingerprint', 'status'], ['fingerprint', 'status']),
  setFindingStatus: both(['id', 'status'], ['id', 'status']),
  resolveStaleFinding: both(['id', 'status'], ['id', 'status', 'resolution']),
  createFindingRule: after(
    'rule.id', 'rule.tenantId', 'rule.kind', 'rule.operation', 'rule.code', 'rule.expiresAt', 'rule.createdBy', 'rule.createdAt', 'suppressed',
  ),
  revokeFindingRule: both(['id', 'expiresAt'], ['id', 'expiresAt']),
  // D-92 Q3: support grants and the reads under them. Ids, the app's slug and times; never the reason.
  giveSupportGrant: after('id', 'tenantId', 'vertical', 'granteeTenantId', 'readsFrom', 'expiresAt', 'grantedBy', 'grantedAt'),
  revokeSupportGrant: both(['id', 'revokedAt', 'expiresAt'], ['id', 'revokedAt']),
  readUnderSupportGrant: after('grantId', 'granteeTenantId', 'traceId', 'at'),
  setMarkup: after('id', 'tenantId', 'dimension', 'kind', 'effectiveFrom', 'percent', 'setAt', 'setBy'),
};

/**
 * A read's filter: the keys a list or lookup names, none of them typed text. One list for every read,
 * since a key a read does not carry is simply absent; a method whose params need less (or more) has
 * its own entry below. Never `cursor`: it is the last row's sort key, which is a value from the data
 * for a list that pages by one (`listHostnames` pages by hostname), and the audit needs no position.
 */
const FILTER: LakeKeep = [
  'tenantId', 'scopeId', 'actor', 'principal', 'orgId', 'vertical', 'verticalSlug', 'version', 'versionId', 'servingRef', 'channel',
  'provider', 'moduleId', 'id', 'ids', 'approvalId', 'driver', 'sha256', 'seq', 'action', 'method', 'kind', 'status', 'outcome',
  'operation', 'code', 'fingerprint', 'unit', 'finding', 'dataset', 'table', 'entityType', 'entityTypes', 'entityId', 'eventId',
  'invocationId', 'consumer', 'subjectId', 'subjects', 'type', 'groupBy', 'reach', 'active', 'latest', 'includeRevoked',
  'entity', 'permission', 'source', 'attribution', 'position', 'moduleIds',
  'outstandingOnly', 'ownerScopeId', 'provisionedByTenant', 'countOnly', 'referenceInText', 'withheldPersonal', 'withheldReason', 'drained',
  'drainedBefore', 'since', 'until', 'after', 'limit', 'offset', 'order', 'operations', 'paged', 'byReference',
];

export const ACCESS_LOG_LAKE_KEEP: { readonly [M in AccessLogMethod]: LakeKeep } = {
  accessLog: FILTER,
  // #4737: which declared read of which app; never the query staff typed.
  appStaffRead: ['read', 'app', 'outcome', 'status'],
  // How long the question was and how many turns; its words are in no row to begin with.
  assistantAsk: ['askId', 'chars', 'turns'],
  auditLog: FILTER,
  auditedOperations: FILTER,
  bindingImpact: FILTER,
  brokerDeadLetters: FILTER,
  brokerQueue: FILTER,
  compareMeterDays: FILTER,
  contractBindingTargets: FILTER,
  fleetEntitlements: FILTER,
  contractBindingsTo: FILTER,
  deadLetters: FILTER,
  directoryLakeBackfill: FILTER,
  directoryLakeCapture: FILTER,
  directoryLakeCensus: FILTER,
  directoryOutbox: FILTER,
  dueDependentErasures: FILTER,
  dueOwedErasures: FILTER,
  entityHistory: FILTER,
  eventCause: FILTER,
  eventEffects: FILTER,
  exportDirectory: FILTER,
  exportScope: FILTER,
  facetEvents: FILTER,
  getConnectLink: FILTER,
  getIdentityPool: FILTER,
  getOrg: FILTER,
  getScopeRecord: FILTER,
  getStoreDriverRelease: FILTER,
  getTenant: FILTER,
  getVersion: FILTER,
  homeScopeOf: FILTER,
  importState: FILTER,
  invocationEvents: FILTER,
  keptAddresses: FILTER,
  lakeDirectory: FILTER,
  lakeEvents: FILTER,
  lifecycleFlow: FILTER,
  listBlobStores: FILTER,
  listCapabilities: FILTER,
  listChannelHistory: FILTER,
  listChannels: FILTER,
  listConnectLinks: FILTER,
  listConnectionGrants: FILTER,
  // FILTER leaves out `externalAccountRef`, the provider's own account reference.
  listConnections: FILTER,
  listCostDays: FILTER,
  listCostRollupDays: FILTER,
  listDenials: FILTER,
  listEntitlements: FILTER,
  listEnvironments: FILTER,
  listFindingRules: FILTER,
  listFindings: FILTER,
  listFleetScopes: FILTER,
  listSupportGrants: FILTER,
  listHostnames: FILTER,
  listIdentityLinks: FILTER,
  listIdentityMemberships: FILTER,
  listIdentityTenants: FILTER,
  listImpersonations: FILTER,
  owedErasures: FILTER,
  listIssues: FILTER,
  listMarkup: FILTER,
  listMembers: FILTER,
  listMeterDayTakes: FILTER,
  listMeterDays: FILTER,
  listModelUsage: FILTER,
  // FILTER leaves out `reference`, which may be a search over failure text.
  listOpsFailures: FILTER,
  listOrgs: FILTER,
  listRefusals: FILTER,
  listRegistryTenants: FILTER,
  listRequestDays: FILTER,
  listRequestMeterDays: FILTER,
  listRequestRollupDays: FILTER,
  listRoles: FILTER,
  listScopeObjectsDue: FILTER,
  listScopeStorage: FILTER,
  listScopeStorageAttempts: FILTER,
  listScopeTables: FILTER,
  listScopes: FILTER,
  listScopesReadable: FILTER,
  listShreddedSubjects: FILTER,
  listStaleScopeTakes: FILTER,
  listStaleScopes: FILTER,
  listSweepRuns: FILTER,
  listConnectorSweepStreaks: FILTER,
  listSystemSwitches: FILTER,
  listTenantBuildUsage: FILTER,
  listTenantModelUsageMeter: FILTER,
  listTenantRequestMeter: FILTER,
  listTenantStores: FILTER,
  listTenants: FILTER,
  listVersions: FILTER,
  // The vertical's slug, as `verticalSlug` elsewhere.
  listVerticalOwners: [...FILTER, 'slug'],
  listVerticals: FILTER,
  listWireAuth: FILTER,
  liveStoreDriverApproval: FILTER,
  // D-83 (#3530): its params are the app and the declared keys opened; the lake keeps the method, actor and count alone.
  // K-70: counts only (owners, rows opened); the lake keeps the receipt's method, actor and count.
  openAdminArchive: FILTER,
  openEnvironmentSecrets: FILTER,
  openSubjectPayloads: FILTER,
  operationSeries: FILTER,
  // K-70: a release is named by the digest of its bytes, which is no one's data.
  outsideConnectorReleases: [...FILTER, 'digest', 'decided'],
  peerBinding: FILTER,
  peerBindings: FILTER,
  peerGrantsStatus: FILTER,
  peerSwitchCarry: FILTER,
  promotionImpact: FILTER,
  // The SQL staff ran against a scope: a literal in it is recorded verbatim, so none of it ships.
  queryScope: [],
  readExportedEvents: FILTER,
  readHostnameClaim: FILTER,
  readMeters: FILTER,
  readScopeTable: FILTER,
  readSubject: FILTER,
  readTenantStorageGauge: FILTER,
  readUndrainedEvents: FILTER,
  redrainEvents: FILTER,
  scopeAppliedMigrations: FILTER,
  scopeAttachmentBytes: FILTER,
  scopeDatabaseSize: FILTER,
  scopeMigrationBookmarks: FILTER,
  scopeStoreSizes: FILTER,
  // K-70: counts only (owners, rows); the lake keeps the receipt's method, actor and count.
  sealAdminArchive: FILTER,
  sealSubjectPayloads: FILTER,
  // #3464: its params are verdicts; the lake keeps the receipt's method, actor and count alone.
  secretBoxCanaryPreflight: FILTER,
  // K-70: the owner (`tenant:<id>` or `platform`) is a pseudonymous id, kept as `shredSubject` keeps its subject.
  shredAdminArchive: ['owner'],
  shredSubject: FILTER,
  // K-70: a registration digest names a configuration, no one's data.
  storeDriverAttestation: [...FILTER, 'registrationDigest'],
  storeDriverApprovals: FILTER,
  storeDriverDeclarations: FILTER,
  storeDriverGoodRollout: FILTER,
  storeDriverRebuild: FILTER,
  storeDriverRevokeWalk: FILTER,
  storeDriverRolloutPending: FILTER,
  storeDriverRolloutWalked: FILTER,
  storeDriverState: FILTER,
  studioAdmission: FILTER,
  studioAdmittedScopes: FILTER,
  // K-70: a receipt's admin id names a row of the admin log, no one's data.
  passReceiptPrior: [...FILTER, 'receiptAdminId'],
  sumCostDays: FILTER,
  summarizeDenials: FILTER,
  summarizeModelUsage: FILTER,
  // K-73's one row a pass: the window, counts, and reads per method (method names are code), and
  // whether the pass died before it ended.
  summarizedReads: ['since', 'until', 'tenants', 'scopes', 'reads', 'otherMethods', 'unfinished'],
  systemGrantsStatus: FILTER,
  tenantHeldSystemModules: FILTER,
  versionManifest: FILTER,
  versionMigrations: FILTER,
  versionMigrationsExtracted: FILTER,
  verticalScopeStores: FILTER,
  verticalServing: FILTER,
  wireDownChannel: FILTER,
  wireWalkPasses: FILTER,
};
