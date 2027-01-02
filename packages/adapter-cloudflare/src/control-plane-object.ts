/**
 * #3466: the directory as a Durable Object with a written RPC surface (`ListedControlPlaneDO`).
 * Opt-in: nothing exports it under a binding's class name. A script that chooses to serves it in
 * place of `ControlPlaneDO` under the SAME export name, so its namespace, its stored objects and a
 * router's cross-script binding stay as they are; that wiring is an owner's step, not this file's.
 *
 * Its prototype holds only `CONTROL_PLANE_RPC_METHODS`, each handed to a `ControlPlaneDO`
 * constructed inside it (`listedObject`). Everything the class does on its own stays inside that
 * instance: its `blockConcurrencyWhile` backfill arm, its schema pass, the route-kick wrapping of
 * its prototype (`control-plane-do.ts`, which counts every method an outer call enters), its alarm.
 */
import type { DurableObject } from 'cloudflare:workers';
import type { ControlPlaneReader } from './checker.js';
import { ControlPlaneDO } from './control-plane-do.js';
import type { ControlPlaneStub } from './host.js';
import { listedObject, type ListedSurfaceIs, type PublicMethodOf } from './listed-object.js';
import type { RelaySubscribersReader } from './relay-subscribers.js';
import type { HostnameReader, PeerCallReader } from './route-resolver.js';

/**
 * The directory's RPC surface: every PUBLIC method of `ControlPlaneDO`, its alarm among them,
 * written out. Held to the class's public methods in both directions below, so a private or
 * protected name cannot be listed and a public method added to the class fails the typecheck until
 * it is listed here.
 */
export const CONTROL_PLANE_RPC_METHODS = [
  'kickDirectoryMirror', 'settleDirectoryMirror', 'directoryMirrorStatus', 'setDirectoryMirrorStopped', 'settleDirectoryBackfill',
  'directoryBackfillStatus', 'requestTenantSummaries', 'requestInstallProjections', 'compareInstallIndex', 'reprojectTenantInstalls', 'settleDirectoryVerify', 'directoryVerifyStatus', 'cutOverTenantDirectory',
  'directoryCutoverStatus', 'directoryCutoverPreflight', 'settleDirectoryCutover', 'directoryCutoverParity',
  'directoryTenantCutoverParity', 'directoryObjectBookmarks', 'rewindDirectoryObject', 'directoryObjectExports', 'restoreDirectoryObject', 'kickRouteReadModel', 'settleRouteReadModel', 'routeReadModelStatus',
  'publishRouteReadModel', 'reconcileRouteReadModel', 'alarm', 'exportDump', 'exportDumpPage', 'importDump',
  'stageRestorePage', 'commitStagedRestore', 'discardStagedRestore', 'createTenant', 'setTenantStatus',
  'reapTenant', 'setTenantName', 'setServingHold', 'servingHoldOf', 'claimServingCheck', 'servingPayersDue', 'servingPayersDueOf', 'recordServingNotice', 'setBackgroundPause', 'setEgressPolicy', 'egressPolicyOf', 'backgroundPauseOf', 'backgroundHoldOf', 'tenantStatusOf', 'getTenant', 'listTenants', 'directoryInventory', 'getTenantStore',
  'putTenantStore', 'listTenantStores', 'getBlobStore', 'putBlobStore', 'listBlobStores',
  'recordStoreDriverRelease', 'getStoreDriverRelease', 'storeDriverApprovals', 'liveStoreDriverApproval',
  'approveStoreDriverReleaseAndAudit', 'storeDriverRevokeWalk', 'recordStoreDriverRevokeWalk',
  'revokeStoreDriverReleaseAndAudit', 'storeDriverState', 'storeDriverDeclarations',
  'storeDriverRolloutPending', 'storeDriverRolloutWalked', 'holdStoreDriver', 'releaseStoreDriverHold',
  'storeScriptQuiet', 'noteStoreScriptQuiet', 'clearStoreScriptQuiet', 'recordStoreScriptDeleted',
  'beginStoreDriverRollout', 'finishStoreDriverRollout', 'storeDriverRebuild', 'claimStoreDriverRebuild',
  'advanceStoreDriverRebuild', 'provisionScope', 'setMigrationState', 'listScopes', 'appInstallsMark', 'listFleetScopes', 'scopeTypesHeldBy',
  'provisionedVersionsOf', 'getScopeRecord', 'scopeLifecycleRevisions', 'reply', 'validateScopeAccess', 'scopeAccessRefusal',
  'transitionScope', 'transitionScopeOrRefusal', 'activateScopeOn', 'archiveScopeFamilyOrRefusal', 'childScopeIds', 'defineRole',
  'defineRoleOrRefusal', 'listRoles', 'getRole', 'writeTenantTuple', 'assignTenantRole',
  'writeOrgTenantTuple', 'writeTenantSystemGrant', 'readHostname', 'resolveVerticalInstance',
  'resolvePeerInstance', 'peerBinding', 'peerBindings', 'contractBindingsTo', 'contractBindingTargets', 'fleetEntitlements', 'homeScopeOf', 'listEnvironments',
  'defineEnvironmentAndAudit', 'removeEnvironmentAndAudit', 'setEnvironmentServingAndAudit',
  'claimEnvironmentServe', 'releaseEnvironmentServe', 'setEnvironmentEffectsAndAudit', 'setEnvironmentPeerRecordingAndAudit', 'setEnvironmentConnectorRecordingAndAudit', 'setEnvironmentPeerPairAndAudit', 'setEnvironmentSettingAndAudit', 'setEnvironmentSecretAndAudit', 'environmentSecrets', 'connectionReach', 'recordedConnector',
  'setPeerBinding', 'peerCallTarget', 'gatedCaller', 'relaySubscribers', 'readRoute', 'readRegionRoute', 'demoteCanonical', 'upsertHostname',
  'bindHostnameInDirectory', 'setHostnameStatus', 'setHostnameIssuance', 'deleteHostname', 'listHostnames', 'keptAddresses',
  'readVertical', 'insertVertical', 'updateVerticalManifestMeta', 'updateVerticalListed',
  'updateVerticalPublishRequest', 'updateVerticalInstallsBlocked', 'updateVerticalTenantProvisioner',
  'updateVerticalEmailSender', 'updateVerticalTraceSampling', 'countScopesForVertical', 'deleteVertical', 'installIntentTruth',
  'listVerticalOwners', 'listVerticals', 'readVersion', 'insertVersion', 'verticalScopeStores',
  'readVersionMigrations', 'setVerticalServing', 'setEarlierMajorServing', 'readMigrationsExtracted',
  'recordMigrationsExtracted', 'recordWireAuth', 'scriptScopeForm', 'setScriptScopeForm', 'listWireAuth', 'deploymentPlatformHost', 'recordWireWalk', 'wireDownChannel', 'outsideConnectorReleases', 'studioAdmission', 'studioAdmittedScopes', 'passReceiptPrior', 'storeDriverAttestation', 'storeDriverGoodRollout', 'wireWalkPasses', 'setScopeServingRef', 'setScopeExpiresAt', 'recordScopeSignIn', 'beginScopeSignIn', 'abandonScopeSignIn', 'markScopeSettings', 'markScopeMove', 'releaseScopeMark',
  'keepAlivePendingScopeCopy', 'deploymentPage', 'versionSummary', 'listVersions', 'setAdmission', 'admitVersion', 'rejectVersion', 'setVersionRetirement', 'markVersionBundlePruned', 'clearVersionBundlePruned',
  'bindScopeVersionJudged', 'bindScopeVersion', 'servesNow', 'putTenantStoreAndAudit', 'putBlobStoreAndAudit',
  'recordStoreDriverReleaseAndAudit', 'beginStoreDriverRolloutAndAudit', 'finishStoreDriverRolloutAndAudit',
  'importDumpAndAudit', 'commitStagedRestoreAndAudit', 'registerIdentityPoolAndAudit',
  'insertConnectionAndAudit', 'updateConnectionSecretAndAudit', 'revokeConnectionAndAudit',
  'selectConnectorReleaseAndAudit', 'revokeOutsideReleaseUnlessSelected',
  'beginOutsideConnectorStart', 'endOutsideConnectorStart', 'settleOutsideConnectorDelivery', 'outsideConnectorStartsPending',
  // #3917: the secret box's canary row and its first-wrapped-secret probe.
  'readSecretBoxCanary', 'insertSecretBoxCanary', 'oldestWrappedSecret',
  'linkIdentityAndAudit', 'unlinkIdentityAndAudit', 'markAccessLogDrainedAndAudit', 'pruneAccessLogAndAudit',
  'deleteShippedAccessLog',
  'writeImpersonationAndAudit', 'endImpersonationAndAudit', 'setIssueStatusAndAudit',
  'recordDependentErasures', 'holdDependentErasures', 'dueDependentErasures', 'scopeErasureEpoch', 'bumpScopeErasureEpoch',
  'holdOwedErasure', 'recordOwedErasure', 'dueOwedErasures', 'claimOwedErasure', 'claimDependentErasure', 'owedErasures',
  'claimSubjectErasure', 'recordScopeScriptCopy', 'backfillScopeScriptCopy', 'renewScopeScriptCopy',
  'claimExpiredScopeScriptCopies', 'markScopeStoresFenced', 'scopeStoresFencedAt', 'beginScopeScriptReap', 'scopeReapClaimedAt',
  'settleScopeScriptCopy', 'touchScopeScriptCopy', 'nextScopeCopyDue', 'listDueScopeCopyTenants',
  'listScopeScriptCopies', 'scriptHolds', 'markScopeProvisioned', 'deleteScopeDirectory', 'readChannel', 'promoteChannel',
  'recordEarlierMajorPromote', 'listChannels', 'insertChannelHistory', 'listChannelHistory', 'readOrg',
  'createOrg', 'insertOrg', 'listOrgs', 'applyMembership', 'copyScopeMembership', 'revokeAndFence', 'revokeTenantTuple',
  'listMembers', 'tenantTuples', 'dumpTenantTuples', 'grantEntitlement', 'revokeEntitlement',
  'tenantHoldsEntitlement', 'listEntitlements', 'meterRows', 'readTenantStorageGauge', 'recordScopeStorage',
  'listScopeStorage', 'listScopeStorageAttempts', 'pruneScopeStorage', 'recordRequestDay', 'listRequestDays',
  'listRequestRollupDays', 'listTenantRequestMeter', 'listRequestMeterDays', 'pruneRequestDays',
  'recordCostDay', 'recordCostContainers', 'listCostR2Due', 'recordCostR2', 'listCostDays', 'sumCostDays', 'listCostRollupDays',
  'pruneCostDays', 'listScopeObjectsDue', 'recordScopeObject', 'recordMeterDay', 'recordWokenMeterDay', 'pruneTenantScopeStorage', 'compareMeterDays', 'listMeterDays',
  'listMeterDayTakes', 'pruneMeterDays', 'recordStaleScopes', 'listStaleScopes', 'listStaleScopeTakes',
  'readPool', 'registerIdentityPool', 'identityTenants', 'identityTenantPage', 'identityMemberships', 'insertConnection',
  'readConnectionKeys', 'insertConnectionKey', 'listConnections', 'connectionTenant', 'readConnection', 'readLiveConnection',
  'updateConnectionSecret', 'revokeConnection', 'insertConnectLink', 'readConnectLink', 'listConnectLinks',
  'revokeConnectLink', 'consumeConnectLink', 'restoreConnectLink', 'recordConnectionGrant',
  'grantConnectionInDirectory', 'revokeConnectionGrantInDirectory', 'recordSwitchedOff', 'recordSwitchedOn',
  'restoreSwitchRecord', 'tenantHeldOf', 'listSystemSwitches', 'switchRecordsOf', 'switchedOffByOf', 'switchRecordStatesOf',
  'switchesOwedOf', 'clearSwitchOwed', 'listConnectionGrants', 'recordConnectionUse', 'putConnectorState',
  'swapConnectorState', 'putConnectorStateFenced', 'getConnectorState', 'listConnectorState', 'linkIdentity',
  'unlinkIdentity', 'scopeIdentityLink', 'resolveIdentity', 'dumpTenantIdentities', 'recordAccess', 'accessLog',
  'markAccessLogDrained', 'setDirectoryLakeCapture', 'directoryLakeCapture', 'directoryOutbox',
  'ackDirectoryOutbox', 'directoryLakeBackfill', 'directoryLakeCensus', 'advanceDirectoryLakeBackfill',
  'advanceDirectoryLakeArchiveBackfill', 'pruneDirectoryLakeWindow',
  'pruneAccessLog', 'readSubjectKey', 'readSubjectKeys', 'listShreddedSubjects', 'insertSubjectKey',
  'tombstoneSubjectKey',
  // K-70: the admin archive's keys, one per owner.
  'readAdminArchiveKey', 'readAdminArchiveKeys', 'insertAdminArchiveKey', 'shredAdminArchiveKey', 'writeImpersonation', 'readImpersonation', 'endImpersonation', 'listImpersonations',
  'recordAdmin', 'auditLog', 'lifecycleTargets', 'raiseLifecycleEpoch', 'recordTenantAsks',
  'recordLifecycleReceipt', 'recordLifecycleFailure', 'recordOpsFailure', 'settleUnrecordedOutcome',
  'auditedOperations', 'redactSubjectText', 'listOpsFailures', 'recordSweepRun', 'recordSweepPulses', 'listSweepRuns', 'listConnectorSweepStreaks',
  'pruneTelemetry', 'pruneFindings', 'listFindings', 'setFindingStatus', 'createFindingRule',
  'revokeFindingRule', 'listFindingRules', 'giveSupportGrant', 'revokeSupportGrant', 'listSupportGrants', 'openSupportRead', 'listIssues', 'setIssueStatus', 'recordModelUsage',
  'recordBuildUsage', 'listTenantBuildUsage', 'listModelUsage', 'insertMarkupRowAndAudit', 'listMarkupRows',
  'listTenantModelUsageMeter',
  // The staff read of the alarm and what it waits on (a plain read).
  'armedWork',
] as const;

export type ControlPlaneRpcMethod = (typeof CONTROL_PLANE_RPC_METHODS)[number];

// Exactly the class's public methods, both ways.
void (null as unknown as ListedSurfaceIs<
  Exclude<PublicMethodOf<ControlPlaneDO>, ControlPlaneRpcMethod>,
  Exclude<ControlPlaneRpcMethod, PublicMethodOf<ControlPlaneDO>>
>);

/**
 * Every method a typed caller in this package reaches the directory through is listed: the host's
 * stub, the scope's permission reader, the router's hostname, peer-call and relay readers.
 */
void (null as unknown as ListedSurfaceIs<
  Exclude<
    | Extract<keyof ControlPlaneStub, string>
    | Extract<keyof ControlPlaneReader, string>
    | Extract<keyof HostnameReader, string>
    | Extract<keyof PeerCallReader, string>
    | Extract<keyof RelaySubscribersReader, string>,
    ControlPlaneRpcMethod
  >,
  never
>);

/** `ControlPlaneDO`, behind a prototype holding only its listed surface. */
export const ListedControlPlaneDO: new (ctx: DurableObjectState, env: unknown) => DurableObject<unknown> = listedObject(
  ControlPlaneDO,
  CONTROL_PLANE_RPC_METHODS,
);
