import { toRouteTarget } from './route-resolver.js';
import { tableExists } from './table-exists.js';
import { reconcileOwnedByTenant, scopeCopyOwnedByTenant, tenantDueWorkName, type ReconcileOwnerEnv, type ScopeCopyOwnerEnv, type TenantDueItem, type TenantDueWorkDo } from './tenant-due-work-do.js';
import { DurableObject } from 'cloudflare:workers';
import {
  membershipFencesBackfillSql,
  MEMBERSHIP_FENCES_DDL,
  MEMBERSHIP_COPIES_DDL,
  MEMBERSHIP_COPIES_TABLE,
  type MembershipCopy,
  type MembershipCopyResult,
  MEMBERSHIP_FENCES_TABLE,
  membershipFencesTableExists,
  type MembershipChange,
  type MembershipChangeResult,
  IMPERSONATION_DDL,
  impersonationRowValues,
  ISSUE_RETENTION_DAYS,
  telemetryRetentionStatements,
  FINDINGS_DDL,
  SUPPORT_GRANTS_DDL,
  SCOPE_STORAGE_DDL,
  retireScopeStorage,
  storageRetentionHorizon,
  listScopeStorageAttemptRows,
  listScopeStorageRows,
  pruneDirectoryScopeStorageRows,
  recordScopeStorageRows,
  readBoundedTenantStorageGauge,
  type ScopeStorageAttempt,
  type ScopeStorageFilter,
  type ScopeStorageReadingInput,
  REQUEST_ROLLUP_DDL,
  listRequestDayRows,
  listRequestRollupDayRows,
  pruneRequestDayRows,
  recordRequestDayRows,
  readTenantRequestMeterRows,
  readRequestMeterDayRows,
  type RequestDayFilter,
  type RequestDayReadInput,
  type RequestRollupDayFilter,
  COST_ROLLUP_DDL,
  listCostDayRows,
  listCostRollupDayRows,
  sumCostDayRows,
  pruneCostDayRows,
  recordCostDayRows,
  recordCostContainerRows,
  recordCostR2Rows,
  costR2DueRows,
  attributeScopeObjectCost,
  recordScopeObjectRow,
  scopeObjectsDueRows,
  type CostDayFilter,
  type CostDayTotals,
  type CostDayTotalsFilter,
  type CostDayReadInput,
  type CostContainersInput,
  type CostR2Input,
  type CostR2Result,
  type CostContainersResult,
  type CostRollupDayFilter,
  type ScopeObjectReadInput,
  type ScopeObjectTarget,
  METER_DAYS_DDL,
  STALE_SCOPES_DDL,
  listStaleScopeRows,
  listStaleScopeTakeRows,
  recordStaleScopeRows,
  type StaleScopeFilter,
  type StaleScopeTakeFilter,
  type StaleScopeTakeInput,
  type StaleScopeTakeResult,
  VERTICAL_OWNERS_BACKFILL,
  VERTICAL_OWNERS_DDL,
  closeVerticalOwnerRow,
  listVerticalOwnerRows,
  openVerticalOwnerRow,
  assertScriptNamesFree,
  verticalOwnerNow,
  listMeterDayRows,
  listMeterDayTakeRows,
  pruneMeterDayRows,
  billingRollupHorizon,
  recordWokenMeterDayRows,
  recordPassMeterDayRow,
  compareMeterDayRows,
  pruneTenantScopeStorageRows,
  recordMeterDayRows,
  DIRECTORY_LAKE_DDL,
  ackDirectoryOutbox,
  ensureDirectoryLakeTriggers,
  advanceDirectoryLakeArchiveBackfill,
  advanceDirectoryLakeBackfill,
  pruneDirectoryLakeWindow,
  type DirectoryLakePruneRefusal,
  readDirectoryLakeBackfill,
  readDirectoryLakeCensus,
  readDirectoryLakeCapture,
  readDirectoryOutbox,
  ADMIN_ARCHIVE_KEYS_DDL,
  adminArchiveKeyRecords,
  adminArchiveOwnerOf,
  type DirectoryOutboxReadOptions,
  setDirectoryLakeCapture,
  type DirectoryLakeBackfillPage,
  type DirectoryLakeCensusPage,
  type DirectoryLakeCensusReadOptions,
  type DirectoryLakeArchiveState,
  type DirectoryLakeArchivePage,
  type DirectoryLakeBackfillReadOptions,
  type DirectoryLakeCaptureOptions,
  type DirectoryLakeCaptureResult,
  type DirectoryLakeCaptureState,
  type DirectoryLakeDataset,
  type DirectoryLakeRow,
  type MeterDayFilter,
  type MeterDayTakeFilter,
  type MeterDayTakeInput,
  type MeterDayTakeResult,
  type WokenMeterDayResult,
  type TenantStoragePruneResult,
  type MeterDayComparisonReading,
  CONNECT_LINKS_DDL,
  OUTSIDE_CONNECTOR_HOLD_DDL,
  OUTSIDE_CONNECTOR_RELEASES_DDL,
  SCOPE_STUDIO_ADMISSIONS_DDL,
  PASS_RECEIPT_RECORDS_DDL,
  readPassReceiptPrior,
  type PassReceiptPriorRecord,
  readStudioAdmission,
  readStudioAdmittedScopes,
  type StudioAdmissionRecord,
  STORE_DRIVER_DEPLOY_RECORDS_DDL,
  WIRE_WALK_PASSES_DDL,
  readWireWalkPasses,
  type WireWalkPassRecord,
  readStoreDriverAttestation,
  readStoreDriverGoodRollout,
  type StoreDriverAttestationRecord,
  type StoreDriverGoodRolloutRecord,
  ALL_ADMIN_RECORD_CATCH_UPS,
  adminRecordCatchUpsAfter,
  adminRecordCatchUpsOf,
  readOutsideConnectorReleases,
  type OutsideConnectorReleaseFilter,
  type OutsideConnectorReleaseRecord,
  beginOutsideConnectorStartIn,
  endOutsideConnectorStartIn,
  outsideConnectorStartsPendingIn,
  outsideReleaseHoldersIn,
  settleOutsideConnectorDeliveryIn,
  type ConnectLinkKeyRow,
  assertFindingPage,
  assertFindingRuleExpiry,
  createFindingRule,
  appOwnerIn,
  assertSupportGrantWindow,
  giveSupportGrant,
  listSupportGrants,
  openSupportRead,
  revokeSupportGrant,
  type SupportGrantAudit,
  FINDING_RETENTION_DAYS,
  pruneFindings,
  listFindingRules,
  listFindings,
  revokeFindingRule,
  setFindingStatus,
  type FindingChange,
  type FindingPruneReport,
  type FindingAudit,
  type RedactionSql,
  assertRowLimit,
  type TelemetryPruneReport,
  OPS_FAILURE_HELD_SQL,
  type StoredMailMode,
  clearMailFailureText,
  OPS_FAILURE_RETENTION_DAYS,
  SWEEP_RUN_RETENTION_DAYS,
  SWEEP_RUNS_INTENT_INDEX,
  sweepRunsIntentHasKind,
  CONNECTIONS_LIVE_INDEX,
  connectionsLiveIndexHasOwner,
  PEER_SWITCHES_DDL,
  PEER_BINDINGS_DDL,
  contractBindingTargetsIn,
  scopeContractBindingsIn,
  type JudgedBinding,
  environmentScopesBoundFromIn,
  environmentScopesOfAppsIn,
  namedEnvironmentScopeIn,
  withPersonalUses,
  withPersonalUsesOfTargets,
  type ContractBindingTo,
  type ContractBindingsOfTarget,
  APP_ENVIRONMENTS_DDL,
  egressPolicyIn,
  egressPolicyHeld,
  ENVIRONMENT_SECRETS_DDL,
  environmentSecretsIn,
  type EnvironmentSecretRow,
  type EnvironmentSettingWrite,
  type SealedSecret,
  ENVIRONMENT_SCRIPT_JOIN_SQL,
  environmentsOf,
  HOME_SCOPE_TYPE,
  homeScopeIn,
  secondHomeRefusal,
  environmentBindRefusalIn,
  environmentPinnedNameIn,
  environmentPreviewOfScopeIn,
  environmentCheckpointRefusal,
  environmentServedVersionIn,
  checkpointSideIn,
  scrubbedPeerRecordingOf,
  connectionReachIn,
  environmentRecordedConnectorIn,
  SWITCH_OWED_DDL,
  DEPENDENT_ERASURES_DDL,
  DEPENDENT_ERASURE_DUE_OF_SQL,
  nextDependentErasureAt,
  DEPENDENT_ERASURE_DUE_SQL,
  DEPENDENT_ERASURE_LIST_SQL,
  OWED_ERASURES_DDL,
  OWED_ERASURE_LIST_SQL,
  OWED_ERASURE_SQL,
  OWED_ERASURE_SUBJECTS_SQL,
  claimOwedErasureIn,
  dueOwedErasureOf,
  holdOwedErasureIn,
  owedErasureOf,
  recordOwedErasureIn,
  type DueOwedErasure,
  type OwedErasureAttempt,
  type OwedErasureRow,
  type OwedErasureSql,
  scopeOwesSwitch,
  switchesOwedOf,
  SWITCH_KINDS,
  SYSTEM_SWITCHES_DDL,
  OLDEST_WRAPPED_SECRET_SQL,
  SECRET_BOX_CANARY_DDL,
  SECRET_BOX_CANARY_ID,
  listSystemSwitchRecords,
  scopesSwitchedOffFor,
  switchRecordStatesOf,
  switchRecordsOf,
  switchedOffByOf,
  switchesBackfillSqlOf,
  switchesDdlOf,
  switchesTableExists,
  switchesTableOf,
  tenantHeldOf,
  VERSION_MIGRATIONS_DDL,
  VERTICAL_SCOPE_STORES_DDL,
  DEPLOYMENT_WIRE_AUTH_DDL,
  WIRE_DOWN_CHANNEL_CATCH_UP_SQL,
  readWireDownChannel,
  type WireDownChannelRecord,
  deploymentWireAuthOf,
  deploymentPlatformHostOf,
  type DeploymentPlatformHost,
  forgetVerticalWireAuth,
  writeDeploymentWireAuth,
  type DeploymentWireAuthFilter,
  STORE_DRIVER_RELEASES_DDL,
  approveStoreDriverReleaseIn,
  legacyStoreDriverConflict,
  legacyStoreDriverRenames,
  beginStoreDriverRolloutIn,
  finishStoreDriverRolloutIn,
  holdStoreDriverIn,
  advanceStoreDriverRebuildIn,
  claimStoreDriverRebuildIn,
  storeDriverRebuildIn,
  driverDeclarationsOf,
  recordStoreDriverReleaseIn,
  recordStoreDriverRevokeWalkIn,
  releaseStoreDriverHoldIn,
  storeScriptQuietIn,
  noteStoreScriptQuietIn,
  clearStoreScriptQuietIn,
  type StoreScriptQuietRecord,
  revokeStoreDriverReleaseIn,
  liveStoreDriverApprovalIn,
  storeDriverApprovalsIn,
  storeDriverRevokeWalkIn,
  storeDriverReleaseIn,
  storeDriverStateIn,
  storeDriverRolloutPendingIn,
  storeDriverRolloutWalkedIn,
  type StoreDriverHoldMode,
  type StoreDriverRebuildFailure,
  type StoreDriverRebuildRecord,
  type StoreDriverReleaseRecord,
  type StoreDriverApprovalRecord,
  type StoreDriverRevokeWalkRecord,
  type StoreDriverRolloutAction,
  type StoreDriverRolloutRecord,
  type StoreDriverRolloutState,
  type StoreDriverRolloutTarget,
  type StoreDriverState,
  forgetVerticalScopeStores,
  indexVersionScopeStores,
  verticalScopeStoresOf,
  type VerticalScopeStore,
  splitVersionMigrationsBatch,
  versionMigrationsOf,
  versionMigrationsExtractedOf,
  recordVersionMigrationsExtracted,
  versionsAwaitSplit,
  versionsAwaitDigest,
  deriveMigrationDigestsBatch,
  deriveVersionMigrationDigest,
  deploymentPage,
  versionSummary,
  writeVersionMigrations,
  type SystemSwitchRecordFilter,
  type SwitchKind,
  type SwitchRecordPrior,
  type SwitchRecordWrite,
  type SwitchSql,
  type SystemSwitchRecordRow,
  MODEL_USAGE_RETENTION_DAYS,
  BUILD_USAGE_RETENTION_DAYS,
  type BuildUsageInput,
  type TenantBuildUsageFilter,
  type TenantBuildUsageRow,
  type TenantModelUsageMeterFilter,
  type TenantModelUsageMeterRow,
  DO_SQL_LIMITS,
  ulid,
  isPrimaryScopeRow,
  type PeerTenant,
  resolveVerticalInstanceFrom,
  LEGACY_SCOPE_ROWS_BACKFILL,
  loadDirectoryDump,
  HELD_CONNECTION_REVOCATIONS_SQL,
  reapplyConnectionRevocations,
  HELD_SUBJECT_KEY_TOMBSTONES_SQL,
  HELD_ADMIN_ARCHIVE_KEY_TOMBSTONES_SQL,
  HELD_OWED_ERASURES_SQL,
  HELD_DEPENDENT_ERASURES_SQL,
  HELD_SCOPE_EPOCHS_SQL,
  reapplyKeyTombstones,
  type HeldKeyTombstones,
  REAP_CONNECTIONS_PER_UNIT,
  reapConnectionsLeftRefusal,
  type HeldConnectionRevocation,
  storesFencedRefusal,
  type ImpersonationRow,
  redactSubjectDirectoryText,
  ISSUE_EXEMPLAR_OWNER_BACKFILL_SQL,
  issueExemplarOwner,
  type SubjectTextTarget,
  SETTLE_INTENT_SQL,
  SETTLE_OUTCOME_SQL,
  settleOutcomeParamsOf,
  unknownOutcomeOf,
  type SettleIntentRow,
  ADMIN_LOG_INDEX_DDL,
  ADMIN_LOG_INDEXES_SQL,
  adminActionCondition,
  readAuditedOperations,
  type AuditedOperationRef,
  type AuditedOperationRow,
  type AuditedOperationSqlRow,
  type DirectoryDumpRows,
  heldHostnameSql,
  hostnameHoldLapsed,
  hostnameIsHeld,
  type KeptAddresses,
} from '@substrat-run/kernel';
import { connectorSweepAttemptsStatement, type ConnectorSweepAttemptRow, type ConnectorSweepStreakQuery, type ConnectorSweepStreakRow } from '@substrat-run/kernel';
import {
  MARKUP_INSERT_SQL,
  MARKUP_SELECT_FOR_TENANT_SQL,
  MARKUP_SELECT_SQL,
  type MarkupScheduleRecord,
} from '@substrat-run/kernel';
import { replyOf, type DoReply } from './do-reply.js';
import { rowBytes, switchSqlOver } from './scope-do.js';
import {
  DIRECTORY_COPY_BY_REFERENCE,
  quoteIdent,
  referenceCompareSql,
  referenceExtraSql,
  type DirectoryReferenceKind,
} from './directory-copy-reference.js';
import {
  blankSqlComments,
  boundShapesColumn,
  executableSqlStatements,
  installsReconciledOf,
  PROVISIONED_VERSIONS_SQL,
  provisionedVersionsParams,
  REGISTRY_OWNER,
  tenantOwnerOf,
  type InstallsReconciled,
  type ServingPointer,
  versionRetirementJudgement,
} from '@substrat-run/kernel';
import {
  expiredScopeCopiesQuery, PENDING_COPY_KEEP_ALIVE_SQL, pendingCopyKeepAliveParams, SUBJECT_ERASURE_CLAIM_SQL, subjectErasureClaimParams, type SubjectErasureFence, type ScopeCopyBackfillResult, COPY_MOVE_LIVE_PREDICATE, SCOPE_COPY_LEASE_MS, SERVES_NOW_CONDITION, SERVES_NOW_PREDICATE, servesNowParams, type ExpectedServing, servesAsFrom, type ServedFrom,
  copyMoveLiveParams,
  moveMarkOf,
  type ScopeCopyMoveConfirmation, type ScopeCopyRole, type ScopeScriptCopyRow,
} from '@substrat-run/kernel';
import type { ConnectionNamedBy } from '@substrat-run/kernel';
import { autoAdmittedProdRefusal, breakingWithinMajorRefusal, bundlePrunedMoveRefusal, earlierMajorsOf, listedPromoteRefusal, ON_EARLIER_MAJOR_SQL, opsFailureReferenceWhere, releasedEarlierMajorJson, SCRIPT_SERVING_VERSION_SQL, supersededMajorsJson, type SupersedeMajor } from '@substrat-run/kernel';
import { SCRIPT_HOLDS_INDEX_DDL, retentionWindowDays, scopeRetentionDays, scriptHoldsIn, type ScriptHolds } from '@substrat-run/kernel';
import { armAlarmNoLaterThan, runAlarm, setAlarmAfterRunning, STANDING_ALARM_STALE_MS } from '@substrat-run/kernel/alarm';
import { canonicalInstant, payerSql, provisionedParent, SERVING_PAYERS_DUE_OF_SQL, refuseUnderDeletedManager, refuseWhileManaging } from '@substrat-run/kernel';
import { doBuiltColumnsOf, doRedactionSql } from './sql.js';
import {
  ROUTE_READ_MODEL_TABLE_GLOB,
  RouteReadModelPublisher,
  routeKvWriterOf,
  routeReadRowOf,
  uninstallRouteReadModel,
  type RouteKvWriter,
  type RouteReadModelFlush,
  type RouteSourceRead,
  type RouteReadModelStatus,
} from './route-read-model-publisher.js';
import { readIdentityMemberships } from './login-teams-read-model.js';
import { readPeerCallTarget, type PeerCallTargetRow } from './peer-call-target.js';
import { readGatedCaller, type GatedCallerAnswer } from './gated-caller.js';
import { readRelaySubscribers, type RelaySubscribersRow } from './relay-subscribers.js';
// K-68 step 3b: the directory's dual-write to the registry and the tenant objects (off by default).
import { DIRECTORY_MIRROR_TABLE_GLOB, directoryMirrorFor, isDirectoryMirrorTable, MIRROR_PAGE_INDEXES, NOT_MIRRORED, type DirectoryMirror, type MirrorFlush, type MirrorStatus, type MirrorStop } from './directory-mirror.js';
import { durableMirrorSender, durableRegistryReads, durableTenantClaims } from './directory-objects.js';
import { confirmTenantKeys, leaseTenantKeys, TENANT_CLAIM_LEASE_MS, parseTenantClaims, releaseTenantKeys, tenantClaimKeys, type TenantClaimsPort } from './directory-tenant-claims.js';
import {
  appInstallIndexNamespaceOf,
  appInstallIndexStub,
  compareInstallPage,
  installIndexReadsOf,
  installIndexReadsModeOf,
  installIntentsOn,
  installIndexWalksOn,
  INSTALL_INDEX_CLOSED,
  INSTALL_CLOSE_LEASE_MS,
  DIRECTORY_INSTALL_INTENTS_SWITCH,
  DIRECTORY_INSTALL_INDEX_WALKS_SWITCH,
  type InstallIntent,
  type HeldRead,
  type InstallsHeld,
  type IntentTruth,
  installProjectionConfigOf,
  scopeTypesHeldIn,
  scopesBetweenIn,
  diffProvisionedVersions,
  diffScopePages,
  diffScopeTypes,
  logInstallDiff,
  type AppInstallIndexDO,
  type InstallIndexComparison,
  type InstallReadDiff,
  type InstallIndexStatus,
  type InstallProjectionState,
} from './app-install-index.js';

/** K-68 step 3f, part B: what a rewound or restored tenant object answered when asked to send its apps again. */
export interface InstallReprojection {
  outcome: DirectorySummaryRequestOutcome | 'restarting' | 'failed';
  /** The apps it had sent before, each sent again (empty where it holds none now). */
  apps: string[];
  error?: string;
}
/** The two calls a rewound or restored tenant object is asked for its installs. */
type InstallProjectingStub = {
  installProjectionStatus(): Promise<InstallProjectionState | null>;
  reprojectInstalls(apps: readonly string[], notSession?: string): Promise<{ outcome: DirectorySummaryRequestOutcome | 'restarting' }>;
};
/** How many times a restarting object is asked. */
const INSTALL_REPROJECT_ATTEMPTS = 10;
/** #5265: the most tenants a script-holds read drains before it reads; more is refused, to be tried again. */
const SCRIPT_HOLDS_DRAIN_MAX = 10;
/** D-91: the most tenants' objects one call to delete an app asks, a step each; the call made again asks the rest. */
const APP_DELETE_TENANTS_MAX = 100;
/** K-68 3f, B3: the largest page of the fleet's scopes one read of the install indexes answers, and how many it reads at once. */
const FLEET_SCOPES_PAGE_MAX = 200;
const FLEET_SCOPES_FANOUT = 8;
/** Tenant objects `listConnectorSweepStreaks` asks at a time. */
const SWEEP_STREAK_FANOUT = 8;
/**
 * The slug index as this code wants it, the whole statement: partial, so a tombstoned scope releases its
 * name (§4.4). Written as `sqlite_master` keeps it (no IF NOT EXISTS), so the one in place is compared
 * with it text for text, and any other definition, a later change to this one included, is rebuilt once.
 */
const SCOPES_TENANT_SLUG_INDEX = "CREATE UNIQUE INDEX scopes_tenant_slug ON scopes (tenant_id, slug) WHERE status NOT IN ('archived', 'reaped')";
const sameSql = (a: string | undefined, b: string): boolean => a !== undefined && a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
export type { RoleRow } from './directory-tenant-roles.js';
import { directoryBackfillFor, type BackfillLimits, type BackfillOwner, type BackfillStatus, type DirectoryBackfill } from './directory-mirror-backfill.js';
import type { MirrorBackfillPass } from './directory-mirror.js';
import { directoryVerifyFor, type DirectoryVerify, type VerifyLimits, type VerifyOwner, type VerifyStatus } from './directory-mirror-verify.js';
// K-68 step 3e: a tenant's role definitions read from, and first written to, its own object (off by default).
import { scopeTenantIn, routeScopeIn, unrouteScopeIn, hostnameTenantIn, routeHostnameIn, unrouteHostnameIn } from './directory-cutover.js';
import {
  bindHostnameIn,
  deleteHostnameIn,
  HOSTNAMES,
  hostnameRefusalError,
  listHostnamesIn,
  readHostnameIn,
  setHostnameIssuanceIn,
  setHostnameStatusIn,
  readKeptAddressesIn,
  releaseKeptOverLimitIn,
  type HostnameAdminEntry,
  type HostnameBind,
  type HostnameIssuance,
  type HostnameListFilter,
  type HostnameOp,
  type HostnameOpResult,
  type HostnameStore,
  type KeptHostname,
  type RemovedHostname,
} from './directory-tenant-hostnames.js';
import {
  bumpLifecycleRevisionIn,
  scopeLifecycleRevisionsIn,
  forgetLifecycleDeliveriesIn,
  forgetScopeLifecycleIn,
  LIFECYCLE_DELIVERY_TABLES,
  LIFECYCLE_REVISIONS,
  recordLifecycleFailureIn,
  recordLifecycleReceiptIn,
  recordTenantAsksIn,
  type LifecycleAdminEntry,
  type LifecycleFailureCount,
  type LifecycleOp,
  type LifecycleOpResult,
  type LifecycleStore,
} from './directory-tenant-lifecycle.js';
import {
  clearSwitchOwedIn,
  forgetSwitchesIn,
  claimDependentErasureIn,
  holdDependentErasuresIn,
  recordDependentErasuresIn,
  restoreSwitchRecordIn,
  SWITCH_OWED,
  writeSwitchIntentIn,
  type SwitchAdminEntry,
  type SwitchOp,
  type SwitchOpResult,
  type SwitchRead,
  type SwitchStore,
} from './directory-tenant-switches.js';
import {
  endImpersonationIn,
  IMPERSONATIONS,
  impersonationTenantOf,
  insertSubjectKeyIn,
  listImpersonationsIn,
  listShreddedSubjectsIn,
  listStoresIn,
  putStoreIn,
  readImpersonationIn,
  readStoreIn,
  readSubjectKeysIn,
  SUBJECT_KEYS,
  tombstoneSubjectKeyIn,
  writeImpersonationIn,
  type ImpersonationValues,
  type RecordAdminEntry,
  type RecordOp,
  type RecordOpResult,
  type RecordRead,
  type RecordStore,
  type StoreInsert,
  type StoreKey,
  type StoreListFilter,
  type StoreRow,
  type StoreTable,
  type SubjectKeyInsert,
  type SubjectKeyRow,
  type SubjectShred,
} from './directory-tenant-records.js';
import {
  backfillScopeCopyIn,
  claimExpiredScopeCopiesIn,
  confirmCopyMoveIn,
  copyMoveLiveIn,
  listScopeCopiesIn,
  nextScopeCopyDueIn,
  recordScopeCopyIn,
  renewScopeCopyIn,
  SCOPE_COPIES,
  settleScopeCopyIn,
  touchScopeCopyIn,
  type CopyClaimInput,
  type CopyOp,
  type CopyOpResult,
  type CopyRead,
  type CopyRecorded,
  type CopyStore,
} from './directory-tenant-copies.js';
import {
  APP_ENVIRONMENTS,
  environmentRefusalError,
  runEnvironmentOp,
  type EnvironmentAnswers,
  type EnvironmentOp,
  type EnvironmentOpResult,
  type EnvironmentRead,
  type PreviewServed,
} from './directory-tenant-environments.js';
import {
  auditedFindings,
  buildUsageIn,
  daysBefore,
  EXPIRING_LEDGERS,
  FINDING_RULES,
  FINDINGS,
  insertMarkupIn,
  insertOpsFailureRow,
  listModelUsageIn,
  listOpsFailuresIn,
  upstreamReferencesIn,
  expireOpsFailuresIn,
  listSweepRunsIn,
  connectorSweepStreaksIn,
  markupRowsOf,
  modelUsageMeterIn,
  OPS_FAILURES,
  recordBuildUsageIn,
  recordModelUsageIn,
  recordOpsFailureIn,
  recordSweepRunIn,
  type FindingRuleChange,
  type FindingRuleCreated,
  type LedgerAdminEntry,
  type LedgerOp,
  type LedgerOpResult,
  type LedgerRead,
  type LedgerStore,
} from './directory-tenant-ledgers.js';
import { SUPPORT_GRANTS, type AppOwner, type SupportGrantOp, type SupportGrantOpResult } from './directory-tenant-support-grants.js';
import { METER_DAYS, type MeterDayOp, type MeterDayOpResult } from './directory-tenant-meter-days.js';
import {
  forgetScopeStorageIn,
  SCOPE_STORAGE,
  STORAGE_DAYS,
  storageMeterRowsIn,
  type StorageMeterRows,
  type StorageOp,
  type StorageOpResult,
  type StorageRead,
  type TenantStorageGauge,
} from './directory-tenant-storage.js';
import {
  claimServingCheckIn,
  invalidatePeerBindingsIn,
  judgePeerBindingIn,
  PEER_BINDINGS,
  peerBindingOfIn,
  peerBindingsIn,
  peerCandidatesIn,
  peerTenantIn,
  resolvePeerInstanceIn,
  TENANTS,
  writePeerBindingIn,
  writeBackgroundPauseIn,
  judgeEgressPolicy,
  setEgressPolicyIn,
  type EgressPolicySet,
  writeServingHoldIn,
  writeServingNoticeIn,
  writeTenantNameIn,
  writeTenantStatusIn,
  type PeerBindingJudgment,
  type PeerBindingSet,
  type PeerBindingWrite,
  type PeerRead,
  type ServingCheck,
  type TenantRowOp,
  type TenantRowOpResult,
} from './directory-tenant-row.js';
import {
  archiveScopeFamilyIn,
  unjudgedArchiveIn,
  childScopeIdsIn,
  claimScopeReapIn,
  claimSubjectErasureIn,
  bumpErasureEpochIn,
  clearScopeReceiptIn,
  deleteScopeIn,
  fenceScopeStoresIn,
  keepAliveScopeIn,
  keysetTail,
  listScopesIn,
  markScopeProvisionedIn,
  moveScopeIn,
  provisionScopeIn,
  readScopeRecordIn,
  SCOPES,
  scopeMoveSetSql,
  scopeRefusalError,
  setMigrationStateIn,
  recordScopePluginIn,
  pluginClaimRefusalIn,
  refusePluginMoveIn,
  setScopeExpiresAtIn,
  recordedSignInIn,
  setScopeSignInIn,
  signInOfRow,
  transitionScopeIn,
  activateScopeOnIn,
  type ActivationOutcome,
  ownedOnWire,
  type FamilyArchiveOutcome,
  type ReapClaim,
  type ScopeAdminEntry,
  type ScopeCreated,
  type ScopeMoveSet,
  type ScopeOp,
  type ScopeOpResult,
  type ScopeRead,
  type ScopeSignIn,
  type ScopeStore,
  type TransitionOutcome,
  type OwnedBeside,
} from './directory-tenant-scopes.js';
import {
  abandonSignInIn,
  DETACHED_SIGN_IN_HOLD,
  detachedInFlightIn,
  detachedSignInOfIn,
  sameSignIn,
  signInElsewhereIn,
  signInFlipUntil,
  markSettingsIn, markMoveIn, moveMarkStandsIn, releaseMarkIn, type MoveMarked, type SettingsMarked, signInHoldOfIn,
  signInRecordOfIn,
  undetached,
  type RecordedSignIn,
  type SignInBegun,
} from './directory-tenant-sign-in.js';
import { connectionTenantIn, CUTOVER_RETRY_MS, cutBackTenantsSql, cutoverCoverageOf, cutOverTenantsSql, cutoverFlagIn, cutoverFlagsPage, cutoverLive, cutoverParityPage, directoryCutoverFor, PARITY_PAGE_MAX, REWIND_SETTLE_WAIT_MS, tenantCutoverParityOf, type CarriedWrite, type CutoverParityPage, type CutoverAdminEntry, type CutoverPreflight, type CutoverRow, type CutoverStatus, type DirectoryCutover, type TenantCutoverParity, rewindRegistryFenced, routeConnectionIn, unrouteConnectionIn } from './directory-cutover.js';
import {
  CONNECTION_ENTITY_GRANTS,
  CONNECTION_GRANTS,
  CONNECTIONS,
  getConnectorStateIn,
  judgeGrantConnection,
  listConnectionGrantsIn,
  recordConnectionGrantIn,
  revokeConnectionGrantIn,
  scopeVerticalRefusal,
  insertConnectionIn,
  insertConnectionKeyIn,
  listConnectionsIn,
  listConnectorStateIn,
  putConnectorStateFencedIn,
  putConnectorStateIn,
  mailAddressTenantIn,
  readConnectionIn,
  readConnectionKeysIn,
  readLiveConnectionIn,
  recordConnectionUseIn,
  revokeConnectionIn,
  swapConnectorStateIn,
  tombstoneConnectionGrantsIn,
  selectConnectorReleaseIn,
  updateConnectionSecretIn,
  type ConnectionAdminEntry,
  type ConnectionFilter,
  type ConnectionInsert,
  type ConnectionKeyInsert,
  type ConnectionKeyRow,
  type ConnectionOp,
  type ConnectionOpResult,
  type ConnectionRead,
  type LiveConnectionRow,
} from './directory-tenant-connections.js';
// K-68 step 3e, the second family: a tenant's tuples and removal fences (directory-tenant-tuples.ts).
import {
  applyMembershipIn,
  copyMembershipIn,
  assignTenantRoleIn,
  dumpTenantTupleRows,
  listMemberRows,
  revokeAndFenceIn,
  revokeTenantTupleIn,
  TENANT_TUPLES,
  tenantTupleRows,
  writeTenantTupleIn,
  type MemberTupleRow,
  type TupleAdminEntry,
  type TupleOp,
  type TupleOpResult,
  type TupleStore,
} from './directory-tenant-tuples.js';
export type { MemberTupleRow } from './directory-tenant-tuples.js';
// K-68 step 3e, the third family: a tenant's organizations (directory-tenant-orgs.ts).
import { createOrgIn, listOrgRows, ORGS, readOrgRow, type OrgRow } from './directory-tenant-orgs.js';
export type { OrgRow } from './directory-tenant-orgs.js';
// K-68 step 3e, the fourth family: a tenant's entitlements (directory-tenant-entitlements.ts).
import {
  ENTITLEMENTS,
  entitlementAuditOf,
  grantEntitlementIn,
  holdsEntitlement,
  listEntitlementRows,
  revokeEntitlementIn,
  type EntitlementGrantInput,
  type EntitlementGrantResult,
  type EntitlementRow,
} from './directory-tenant-entitlements.js';
export type { EntitlementRow } from './directory-tenant-entitlements.js';
// K-68 step 3e, the fifth family: a tenant's identity links (directory-tenant-identities.ts).
import { dumpIdentityRows, IDENTITIES, linkIdentityIn, resolveIdentityIn, scopeIdentityLinkIn, unlinkIdentityIn, type IdentityRow } from './directory-tenant-identities.js';
// K-68 step 3e, the sixth family: a tenant's connect links (directory-tenant-connect-links.ts).
import {
  CONNECT_LINKS,
  consumeConnectLinkIn,
  listConnectLinksIn,
  mintConnectLinkIn,
  readConnectLinkIn,
  restoreConnectLinkIn,
  revokeConnectLinkIn,
  type ConnectLinkAdminEntry,
  type ConnectLinkConsumeInput,
  type ConnectLinkFilter,
  type ConnectLinkMint,
  type ConnectLinkStore,
} from './directory-tenant-connect-links.js';
/** A cut-over unit's result that does not carry the answer its op asks for. */
const NOT_ANSWERED: unique symbol = Symbol('not answered');
import { meterPlatformEntries, platformObjectWork, type PlatformObjectWork } from './platform-object-work.js';
import { platformAccessPairs, type AccessPairs } from './platform-access-pairs.js';
import { durableCutoverSender, registryStub, tenantDirectoryStub, type DirectoryRegistryDO, type DirectorySummaryRequestOutcome, type TenantDirectoryDO } from './directory-objects.js';
// D-78: point-in-time restore of a directory object, the first recovery tool.
import { DIRECTORY_OBJECT_RESTORE_REFUSED, erasedSubjectsIn, type DirectoryObjectRestored, type DirectoryObjectRestoreInput, type DirectoryRefill } from './directory-object-restore.js';
import { DIRECTORY_OBJECT_REWIND_REFUSED, DIRECTORY_OBJECT_REWIND_TIME_HELD, type DirectoryObjectBookmarkForTime, type DirectoryObjectBookmarks, type DirectoryObjectRewindInput, type DirectoryObjectRewound } from './directory-object-rewind.js';
import { defineRoleRow, listRoleRows, readRole, type RoleRow } from './directory-tenant-roles.js';
import type {
  EgressTenantPolicy,
  EgressPolicyAnswer,
  AdminLogEntry,
  OnBehalfOf,
  PrincipalId,
  DeclaredMigration,
  ListPage,
  OpsFailureEntry,
  SweepRunEntry,
  RoleDefinition,
  DirectoryCopyByReference,
  DirectoryCopyReferenceCheck,
  DirectoryDumpPage,
  ScopeDumpTable,
  ScopeId,
  ScopeStatus,
  ScopeStorageSample,
  RequestDay,
  RequestRollupDay,
  CostDay,
  MeterDay,
  MeterDayTake,
  StaleScope,
  StaleScopeTake,
  VerticalOwnerPeriod,
  Tenant,
  TenantId,
  AppEnvironment,
  EnvironmentServing,
  EnvironmentServeAcknowledgement,
  EnvironmentServeChange,
  EnvironmentEffects,
  ConnectorRecording,
  RecordedConnector,
  PeerRecording,
  ConnectionReach,
  TenantStatus,
  PeerInstanceResolution,
  VerticalResolution,
  ErrorCode,
  ScopePlugin,
} from '@substrat-run/contracts';
import type { DependentErasure, OutsideConnectorStart, OutsideConnectorStartAsk, OwedDependentErasure, RouteTarget } from '@substrat-run/contracts';
import { admittedBundleAudit, assertReplayableDump, AUTO_ADMISSION_NOTE, isAutoAdmissionNote, publishedAdmission, type VersionAdmissionBasis, instant, isRuntimeTable, isSubstratError, membershipCopyInput, opsFailureFingerprint, ROUTE_SCOPE_HOSTNAMES_MAX, SCOPE_DUMP_PAGE_MAX_BYTES, SCOPE_GATE_REASONS, substratError, toWireFailure } from '@substrat-run/contracts';
import { shippedAccessIds } from './shipped-access-ids.js';
import { accessLogShipmentFields, type AccessLogShipment } from '@substrat-run/kernel';
import type { AccessLogMethod, DeploymentWireAuth, FindingEntry, FindingFilter, FindingRuleEntry, FindingRuleInput, FindingStatusInput, SupportGrantEntry, SupportGrantInput, SupportReadInput, SupportReadOpening } from '@substrat-run/contracts';
import type { ConnectLink, ConnectLinkConsume } from '@substrat-run/contracts';

/**
 * The durable directory (control-plane.md §4). One singleton DO, backed by its
 * own SQLite, is the WHOLE directory: the tenant registry, scope lifecycle,
 * roles, tenant-level relation tuples, entitlements, identities, and the admin
 * audit log. The coordinator (`CloudflareScopeHost`) is a stateless async router
 * that `await`s RPCs to here — nothing directory-shaped lives in the Worker
 * isolate anymore. A ScopeDO's permission checker reads `getRole`/`tenantTuples`
 * from here for the tenant-level rows it cannot reach locally.
 *
 * Every method is synchronous DO SQL; the RPC layer makes them awaitable. The
 * fail-closed cases THROW plain `Error`s (never a ZodError — the coordinator does
 * all the Zod parsing before calling in), so the message survives the RPC hop.
 * Effect methods return what the coordinator needs for the audit entry to spare
 * it a read round-trip.
 *
 * Tuple placement follows the pure adapter's checker verbatim (§4.2): scope +
 * entity tuples in the ScopeDO, tenant tuples + roles here.
 */

interface TupleRow {
  subject: string;
  relation: string;
  object: string;
  expires_at: string | null;
  revoked_at: string | null;
}

/** The tenants a payer's serving hold was set on (`setServingHold`). */
export interface ServingHoldSet {
  payer: string;
  tenants: string[];
  /** D-88: the tenants whose pause or hold this write changed, each with its lifecycle revision moved. */
  changed?: string[];
}

export type ServingCheckClaim = { payer: string } & ServingCheck;

export type { PeerBindingSet } from './directory-tenant-row.js';

interface TenantRow {
  tenant_id: string;
  slug: string;
  name: string;
  status: string;
  created_at: string;
  deleting_at: string | null;
  provisioned_by_tenant: string | null;
}

/** The raw role row; `permissions` is a JSON blob in a TEXT column. */
/** A connection row as the DO stores it (#101). Never carries the credential. */
export interface ConnectionDoRow {
  id: string;
  tenant_id: string;
  vertical: string;
  provider: string;
  label: string;
  status: string;
  external_account_ref: string | null;
  scopes: string;
  expires_at: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  created_by: string;
  created_at: string;
  revoked_at: string | null;
  owner_scope_id: string | null;
  release_digest: string | null;
}

/** `grantToConnection`'s directory half, as the coordinator hands it in (#2526). */
export type ConnectionGrantInput = {
  connectionId: string;
  tenantId: string;
  permission: string;
  scopeId: string | null;
  /** #4857: the one entity of `scopeId` the key is held on, as `<entityType>:<entityId>`; absent, the whole target. */
  entity?: string | null;
  expiresAt: string | null;
  grantedBy: string;
  grantedAt: string;
};

/** A connection grant as the DO records it (#592) — the gather source for delivery. */
export interface ConnectionGrantDoRow {
  connection_id: string;
  tenant_id: string;
  vertical: string;
  permission: string;
  scope_id: string | null;
  expires_at: string | null;
  granted_by: string;
  granted_at: string;
  revoked_at: string | null;
  /** #4857: null (or absent on a row read before the column) is the whole target. */
  entity?: string | null;
}

/** The raw directory row; the coordinator maps it through the `scope` contract. */
export interface ScopeRow {
  scope_id: string;
  tenant_id: string;
  parent_scope_id: string | null;
  slug: string;
  kind: string;
  name: string;
  vertical: string | null;
  storage_shape: string;
  jurisdiction: string | null;
  status: string;
  schema_version: string;
  vertical_version_id: string | null;
  provisioned_version_id: string | null;
  /** #2185: added by `SCOPE_COLUMNS_ADDED`. */
  retirements_finished_version_id: string | null;
  /** #2184: added by `SCOPE_COLUMNS_ADDED` (`boundShapesColumn`). */
  bound_shapes: string | null;
  migration_failed_version: string | null;
  migration_error: string | null;
  migration_attempts: number;
  migration_last_attempt_at: string | null;
  forked_from: string | null;
  forked_at: string | null;
  expires_at: string | null;
  /** The dispatch script this scope's data lives in (#286); null = per-version dispatch. */
  serving_ref: string | null;
  /** When the scope last entered `archived` (§4.4); null if never archived. */
  archived_at: string | null;
  /** The status it was archived from (#1524); null when not archived or archived before it was recorded. */
  archived_from_status?: string | null;
  /** #2993: added by `SCOPE_COLUMNS_ADDED`; the declared type, NULL for 'home'. */
  scope_type?: string | null;
  /** K-67: added by `SCOPE_COLUMNS_ADDED`; the sign-in the instance was delivered, or null. */
  sign_in_issuer?: string | null;
  sign_in_client_id?: string | null;
  /** D-84: the plugins this home scope holds (`recordScopePlugin`), JSON. */
  plugins?: string | null;
  created_at: string;
}

export interface HostnameRow {
  hostname: string;
  tenant_id: string;
  scope_id: string;
  vertical_slug: string | null;
  surface: string;
  region: string | null;
  status: string;
  status_note: string | null;
  canonical: number;
  created_at: string;
  /** Cloudflare-for-SaaS custom-hostname id (§4.7); null for a platform hostname. */
  custom_hostname_id: string | null;
  /** DNS records to publish, as a JSON array of dnsRecord; null/empty for a platform hostname. */
  validation_records: string | null;
}

/**
 * What `readRoute` hands the router: only what a dispatch needs.
 *
 * No `status` (the read filters on it) and no scope status (the router never
 * re-checks suspension — `getScope` owns that, inside the vertical).
 */
export interface RouteRow {
  tenant_id: string;
  scope_id: string;
  vertical_slug: string | null;
  surface: string;
  region: string | null;
  /** The scope's bound version's dispatch script, joined in the read. */
  deployment_ref: string | null;
  /** The dispatched code's declared outbound surface (#303) as JSON text. */
  outbound_json: string | null;
  /** The dispatched code's declared outgoing peer calls (#1706) as JSON text. */
  calls_json: string | null;
  /** Scope stores declared on that same manifest (#2207). Null when the version has none. */
  scope_stores_json: string | null;
  /** K-67: the sign-in recorded for the scope (`recordScopeSignIn`), both null when none is. */
  sign_in_issuer: string | null;
  sign_in_client_id: string | null;
  /** D-88: when the tenant's serving hold lapses (`setServingHold`), null when it is not held. */
  serving_held_until: string | null;
  /** The public read the same version declares (D-86) as JSON text. Null when it declares none. */
  public_read_json: string | null;
  /** Whether the scope is the real install (`isPrimaryScope`, #2005), decided HERE, where the
   *  kernel is — the router's routing entry deliberately depends on contracts alone. The
   *  egress worker holds a fork or a preview to no third-party egress on it. */
  primary: boolean;
  /** Every active hostname of the same scope (#2005), at most `ROUTE_SCOPE_HOSTNAMES_MAX` — the
   *  addresses a non-primary scope may write to, its sibling surfaces included. */
  scope_hostnames: string[];
}

/**
 * The router's per-request directory read (`readRoute`), lifted out so its plan can be asked for
 * (#2005): the scope's hostname set is a correlated subquery on the hot path every request takes,
 * and it must stay a range read on `hostnames_scope`, never a scan.
 */
const routeSql = (regional: boolean) => `SELECT ${regional ? `
                CASE WHEN s.serving_ref IS NULL OR ae.serving_ref IS NOT NULL THEN vv.id
                     WHEN s.serving_ref = vr.serving_ref OR ${ON_EARLIER_MAJOR_SQL} THEN sv.id
                     ELSE NULL END AS release_id,` : ''} h.tenant_id, h.scope_id, h.vertical_slug, h.surface, h.region,
                COALESCE(s.serving_ref, vv.deployment_ref) AS deployment_ref,
                -- #3530 step 4: a scope on its environment's own script (\`ae\`) runs the version it is
                -- bound to, which is what that script was last served: its policy is that version's.
                CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL
                     THEN json_extract(sv.manifest_json, '$.outbound')
                     ELSE json_extract(vv.manifest_json, '$.outbound') END AS outbound_json,
                CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL
                     THEN json_extract(sv.manifest_json, '$.calls')
                     ELSE json_extract(vv.manifest_json, '$.calls') END AS calls_json,
                -- D-86: the public read of the version the scope's script runs, as \`outbound\` is.
                CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL
                     THEN json_extract(sv.manifest_json, '$.publicRead')
                     ELSE json_extract(vv.manifest_json, '$.publicRead') END AS public_read_json,
                -- #2207: the stores of the version the scope's script runs. A scope pinned to a
                -- script other than its vertical's current serving one (stamped at provision, a
                -- fork kept on its copy's script) runs a version this row cannot name: NULL, so
                -- its store calls are refused. The control plane reads the same rule
                -- (scopeStoresOf in control-plane-api). A scope on an earlier major's script runs
                -- that major's version (K-65, #3539), which the row names: its stores.
                CASE WHEN s.serving_ref IS NULL OR ae.serving_ref IS NOT NULL
                     THEN json_extract(vv.manifest_json, '$.scopeStores')
                     WHEN s.serving_ref = vr.serving_ref OR ${ON_EARLIER_MAJOR_SQL}
                     THEN json_extract(sv.manifest_json, '$.scopeStores')
                     ELSE NULL END AS scope_stores_json,
                -- K-67: the sign-in the scope's instance was delivered, which a person's token is verified against.
                s.sign_in_issuer, s.sign_in_client_id,
                -- D-88: the tenant's own copy of its payer's serving hold (K-68: no other tenant's row).
                t.serving_held_until,
                s.kind, s.forked_from,
                (SELECT json_group_array(sh.hostname) FROM (
                   -- INDEXED BY: unpinned, the planner reads hostnames_status — every active
                   -- hostname in the fleet, per request. A range on the scope is what it is.
                   SELECT hostname FROM hostnames INDEXED BY hostnames_scope
                    WHERE scope_id = s.scope_id AND status = 'active'
                    ORDER BY hostname LIMIT ${ROUTE_SCOPE_HOSTNAMES_MAX}
                 ) sh) AS scope_hostnames_json
           FROM hostnames h
           JOIN scopes s ON s.scope_id = h.scope_id AND s.tenant_id = h.tenant_id
           JOIN tenants t ON t.tenant_id = s.tenant_id
           LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id
           LEFT JOIN verticals vr ON vr.slug = s.vertical
           -- K-65 (#3539 part 2): the version the scope's script runs, an earlier major's included.
           LEFT JOIN vertical_versions sv ON sv.id = ${SCRIPT_SERVING_VERSION_SQL}
           ${ENVIRONMENT_SCRIPT_JOIN_SQL}
          WHERE h.hostname = ? AND h.status = 'active'
            AND s.status = 'active' AND t.status = 'active'${regional ? `
            AND h.vertical_slug = s.vertical AND h.region IS NULL
            AND (s.jurisdiction IS NULL OR s.jurisdiction = 'global')` : ''}`;

export const READ_ROUTE_SQL = routeSql(false);

/**
 * K-68 step 3f: who answers the router's miss read (`readRoute`) for a tenant cut over with every table the
 * read joins. Unset or `off`, this directory's copy, for every tenant; `compare`, the copy, with a line where
 * the tenant's object answers otherwise; `object`, the tenant's object, and the copy where it cannot be asked.
 * A tenant not cut over is answered by the copy in every mode.
 */
export const ROUTE_READS_SWITCH = 'DIRECTORY_ROUTE_READS';
/** How long the router's miss read waits for a tenant's object before the copy answers (`routeReadLimits`). */
export const ROUTE_READ_TIMEOUT_MS = 500;
/** How many `compare` comparisons may run at once; one past it is skipped and counted. */
export const ROUTE_READ_COMPARES_IN_FLIGHT = 8;

/** `p`, or a rejection once `ms` has passed. A `p` that loses the race has its rejection handled, not left loose. */
function withinMs<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  p.catch(() => undefined);
  return Promise.race([p, late]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}
/** At most one route-read line a minute of each kind (`routeReadNote`). */
const ROUTE_READ_NOTE_MS = 60_000;

/** The fields in which two route reads differ, by name; empty when they agree (both absent included). */
export function routeRowDifference(a: RouteRow | undefined, b: RouteRow | undefined): string[] {
  if (!a || !b) return a === b ? [] : ['route'];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => JSON.stringify((a as unknown as Record<string, unknown>)[k] ?? null) !== JSON.stringify((b as unknown as Record<string, unknown>)[k] ?? null)).sort();
}
const REGION_ROUTE_SQL = routeSql(true);

// #1706: the peer-call read lives beside the read model that publishes from it (#3395).
export type { PeerCallTargetRow, PeerCallerState, PeerCandidateRow } from './peer-call-target.js';

export interface VerticalRow {
  slug: string;
  name: string;
  source: string;
  owner_tenant: string | null;
  /** The vertical's declared env-spec, as a JSON string (or null). */
  env_spec: string | null;
  /** Registry-driven install (marketplace-publish.md): {entitlements, ownerGrants, provides,
   *  requires} as one JSON string (or null). */
  install_spec: string | null;
  /** Published to the public marketplace (0/1); set on insert, never touched by a re-push. */
  listed: number;
  /** A builder's pending publish request (ISO timestamp, or null). */
  publish_requested_at: string | null;
  /** New installs blocked (0/1) — the staff kill-switch; gates provisioning, not serving. */
  installs_blocked: number;
  /** Tenant-provisioner capability (0/1, #412) — staff grant; never touched by a re-push. */
  tenant_provisioner: number;
  /** Email-sender capability (0/1, #303) — staff grant; never touched by a re-push. */
  email_sender: number;
  /** D-94: the scope a scope builder's push registered this app for; never changed. */
  built_for_scope: string | null;
  /** The owner's Workers trace rates (0–1, #3358) — serving and preview scripts; NULL reads as 0. Never touched by a re-push. */
  trace_sampling: number | null;
  preview_trace_sampling: number | null;
  /** The stable serving script's name (#286); null = no serving script yet. */
  serving_ref: string | null;
  /** The version whose bundle the serving script currently runs (may trail prod). */
  serving_version_id: string | null;
  /** DO classes the serving script declares, as a JSON array — the in-place delta base. */
  serving_do_classes: string | null;
  /** The serving script's current DO-migration tag (`v1`, `v2`, …). */
  serving_migration_tag: string | null;
  /** K-65 (#3539 part 2): the earlier majors still served, JSON (`earlierMajors`); null for one major. */
  earlier_majors?: string | null;
  created_at: string;
}

export interface VersionRow {
  id: string;
  vertical_slug: string;
  version: string;
  manifest_digest: string;
  permission_digest: string;
  migration_digest: string;
  /** 1 once `migration_digest` is the derived one (#2339); NULL = still the pushed one. */
  migration_digest_derived: number | null;
  deployment_ref: string | null;
  admission: string;
  admission_note: string | null;
  /** The pushed DeployManifest (JSON) — promote/backout rebuild upload metadata from it. */
  manifest_json: string | null;
  /** Push provenance (`versionOrigin` JSON) — null for a pre-tracking push. */
  origin_json: string | null;
  /** #3612: the sha256 the control plane took of the module bytes; null before it took one. */
  bundle_digest?: string | null;
  /** #3374 (c): the version's retirement date; null when none is set. */
  retires_at?: string | null;
  /** When the archive-script retention deleted the version's archive script; null while it is kept. */
  bundle_pruned_at?: string | null;
  created_at: string;
}

/**
 * A version as the LIST reads it (#1677): every column but `manifest_json`, with only the two
 * manifest fields the record carries lifted out as JSON text. A manifest carries the version's
 * whole SQL migration set, so listing whole manifests moves every version's SQL across the DO
 * RPC for a page that shows none of it.
 */
export type VersionListRow = Omit<VersionRow, 'manifest_json'> & {
  outbound_json: string | null;
  calls_json: string | null;
  /** `platformKernelScope` as JSON text: `false`, or null. */
  kernel_scope_json: string | null;
};

export interface ChannelRow {
  vertical_slug: string;
  channel: string;
  version_id: string;
  updated_at: string;
}

export interface ChannelHistoryRow {
  id: string;
  vertical_slug: string;
  channel: string;
  version_id: string;
  from_version_id: string | null;
  actor: string;
  at: string;
}

/** The rows §5's meters are folded from (`ControlPlaneDO.meterRows`). */
export interface MeterRows {
  tenants: { tenant_id: string; slug: string; status: string }[];
  scopes: { tenant_id: string; status: string; archived_from_status: string | null }[];
  entitlements: { tenant_id: string; entitlement_key: string; plan: string | null; expires_at: string | null }[];
  storage: ScopeStorageSample[];
  storageAttempts: ScopeStorageAttempt[];
  storeStorage: { tenantId: TenantId; bytes: number; readAt: string }[];
  /** #2501: the latest attachment sample per non-reaped scope. */
  attachmentStorage: { tenantId: TenantId; bytes: number }[];
}

export interface AccessLogRow {
  id: string;
  actor: string;
  method: string;
  tenant_id: string | null;
  scope_id: string | null;
  params: string | null;
  result_count: number;
  on_behalf_of: string | null;
  drained_at: string | null;
  at: string;
}

interface AdminLogRow {
  id: string;
  actor: string;
  action: string;
  tenant_id: string | null;
  scope_id: string | null;
  vertical: string | null;
  before: string | null;
  after: string | null;
  caused_by: string | null;
  on_behalf_of: string | null;
  at: string;
}

/** One ops-failure row, fully stamped by the coordinator (`id`/`at` included). */
export interface OpsFailureRow {
  id: string;
  actor: string;
  operation: string;
  stage: string | null;
  tenant_id: string | null;
  scope_id: string | null;
  vertical: string | null;
  version: string | null;
  status: number | null;
  message: string;
  reference: string | null;
  origin: string | null;
  code: string | null;
  fingerprint: string | null;
  at: string;
  /**
   * #2540: the failure's own text when `message` is only what was answered: written on a second row
   * with no tenant (`id` + `detail_id`), and the issue's exemplar. Absent from an older coordinator.
   */
  detail?: string | null;
  detail_id?: string;
  /** `OpsFailureInput.once`: nothing is written where the ledger holds a row like it. */
  once?: boolean;
}

/** One issue row as stored (#1233) — see the issueEntry contract for field semantics. */
export interface IssueRow {
  fingerprint: string;
  operation: string;
  stage: string | null;
  origin: string | null;
  code: string | null;
  status: string;
  seen_count: number;
  first_seen: string;
  last_seen: string;
  last_message: string;
  last_vertical: string | null;
  last_version: string | null;
  resolved_version: string | null;
  resolved_at: string | null;
}

/** The issues filter, flattened for the RPC hop (#1233). */
export interface IssueQuery {
  status?: string;
  operation?: string;
  code?: string;
  limit?: number;
}

/** snake_case row → the camelCase `issueEntry` shape (#1233). */
function issueOf(r: IssueRow): unknown {
  return {
    fingerprint: r.fingerprint,
    operation: r.operation,
    stage: r.stage,
    origin: r.origin,
    code: r.code,
    status: r.status,
    count: r.seen_count,
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
    lastMessage: r.last_message,
    lastVertical: r.last_vertical,
    lastVersion: r.last_version,
    resolvedVersion: r.resolved_version,
    resolvedAt: r.resolved_at,
  };
}

/** The ops-failures filter, flattened for the RPC hop (#559). */
export interface ModelUsageRow {
  id: string;
  request_id: string;
  tenant_id: string;
  scope_id: string;
  vertical: string;
  version: string;
  operation: string;
  model: string;
  provider: string;
  model_id: string;
  reported: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cache_write_tokens: number;
  list_usd: string | null;
  at: string;
  elapsed_ms: number;
  /** #3321: NULL on a token line. */
  unit: string | null;
  quantity: number | null;
  /** #4724: NULL on a token line, an unpriced one, and a unit line recorded before it. */
  list_usd_per_1t_units: string | null;
}

/** The model-usage filter, flattened for the RPC hop (#1054). */
export interface ModelUsageQuery {
  tenantId?: string;
  scopeId?: string;
  vertical?: string;
  model?: string;
  since?: string;
  until?: string;
  limit?: number;
  cursor?: string;
  order?: 'asc' | 'desc';
}

/** One sweep-run row, fully stamped by the coordinator (#1232). */
export interface SweepRunRow {
  id: string;
  kind: string;
  unit: string;
  outcome: string;
  tenant_id: string | null;
  scope_id: string | null;
  vertical: string | null;
  version: string | null;
  operation: string | null;
  connection_id: string | null;
  error: string | null;
  elapsed_ms: number | null;
  request_id: string | null;
  event_type: string | null;
  observed_at: string | null;
  /** #1840: a `platform-request` row's drain totals, as JSON text. NULL on every other kind. */
  platform_requests: string | null;
  at: string;
  /** The sender's `mayRepeat` (kernel `SweepRunInput`): never stored, read by `recordSweepRunIn`'s repeat rule. */
  may_repeat?: boolean;
}

/** The sweep-run filter, flattened for the RPC hop (#1232). */
export interface SweepRunQuery {
  kind?: string;
  unit?: string;
  outcome?: string;
  tenantId?: string;
  scopeId?: string;
  vertical?: string;
  connectionId?: string;
  since?: string;
  until?: string;
  limit?: number;
  cursor?: string;
  order?: 'asc' | 'desc';
}

export interface OpsFailureQuery {
  tenantId?: string;
  scopeId?: string;
  vertical?: string;
  version?: string;
  operation?: string;
  code?: string;
  fingerprint?: string;
  reference?: string;
  /** #2540: staff's search — `OpsFailureFilter.referenceInText`. */
  referenceInText?: boolean;
  since?: string;
  until?: string;
  limit?: number;
  cursor?: string;
  order?: 'asc' | 'desc';
}

/** The audit filter, flattened for the RPC hop (`action` always an array or absent). */
export interface AuditLogQuery {
  tenantId?: string;
  scopeId?: string;
  actor?: string;
  vertical?: string;
  action?: string[];
  since?: string;
  until?: string;
  limit?: number;
  cursor?: string;
  order?: 'asc' | 'desc';
}

/**
 * A kernel `UPDATE scopes SET … WHERE …` statement's condition as a read of the row it would write, for a
 * statement whose SET takes no parameter (K-68 step 3e: a cut-over tenant's claim judged here, on this
 * copy, before the object writes the row). Refuses any other statement rather than misreading it.
 */
function scopeUpdateProbe(update: string): string {
  const where = update.indexOf('WHERE');
  const set = /^\s*UPDATE scopes SET ([^?]*?)\s+WHERE/.exec(update);
  if (!set || where < 0) throw new Error('a scope probe reads an UPDATE scopes whose SET takes no parameter');
  return `SELECT 1 FROM scopes ${update.slice(where)}`;
}

/** `directoryInventory`'s answer: counts only, never a row value (#1343). */
export interface DirectoryInventory {
  /** Every table of the directory, by name, with its row count. */
  tables: Array<{ table: string; rows: number }>;
  /** Tenants by lifecycle status (`active`, `deleting`, …): a status with none is absent. */
  tenantsByStatus: Record<string, number>;
}

/**
 * The admin row of a receipt that was not kept because the scope owes a switch re-assert (#2045). It names no
 * version, as the scope's own row does, so no reader takes it for a receipt, and says which was withheld.
 */
const withheldReceiptEntry = (audit: AdminEntryInput | undefined, versionId: string | null): AdminEntryInput | undefined =>
  audit && { ...audit, after: { versionId: null, withheldVersionId: versionId, withheldFor: 'switch-owed' } };

/** The shape the coordinator hands `recordAdmin`; before/after are arbitrary JSON. */
export interface AdminEntryInput {
  id: string;
  actor: string;
  action: string;
  /** Null for platform-level actions that target no tenant (K-23). */
  tenantId: string | null;
  /** The event that caused this action, when one did (K-22 §4.2). */
  causedBy?: string | null;
  /** The person a service credential acted for (#977), when the transport knew one. */
  onBehalfOf?: OnBehalfOf | null;
  scopeId: string | null;
  vertical: string | null;
  before: unknown;
  after: unknown;
  at: string;
}

/**
 * The directory spine, as this adapter builds it — one of two hand-written copies (#969).
 *
 * The other is `applyDirectorySchema()` in `adapter-sqlite/src/index.ts`, and the two must
 * describe the same schema: this side is production, that side is dev, CI, self-host and
 * escrow. So a new directory or `_substrat_*` table both adapters need, or a new column on
 * a table they both build, is added HERE and THERE — and for a directory created before it,
 * to both column-addition lists as well (`ensureDirectoryColumns` below, and the pure
 * adapter's method of the same name).
 *
 * `pnpm lint:spine-ddl` (`tools/spine-ddl-drift.mjs`) is what refuses a divergence: it
 * executes each side's DDL plus those later ALTERs and compares the schemas a query would
 * actually meet — columns, indexes (including the ones a UNIQUE creates) and foreign keys.
 * Two things it does NOT judge. A table present on one side only is a note, not a failure,
 * because the adapters legitimately partition the spine differently (this one projects
 * tenant tuples, roles and entitlements into each scope where the pure adapter keeps one
 * shared directory). And triggers and CHECK constraints are not compared at all; the spine
 * has none today, so adding one here means adding it there with nothing to catch you.
 * Keeping the copies and gating them, rather than moving the DDL into the kernel, is the
 * recorded answer to #969; `docs/architecture/kernel-design.md` §8 says why.
 */
/** Which scopes `lifecycleTargets` answers. */
interface LifecycleTargetFilter {
  tenantId?: string;
  scopeId?: string;
  drift?: boolean;
  /** #2016: only the served scopes whose deployment has not answered that it holds a record of
   *  the scope's tenant, whatever their kind, least recently asked first. */
  unrecorded?: boolean;
  /** K-69 (#3540): with `unrecorded`, only the scopes never asked or last asked at or before this instant. */
  askedBefore?: string;
  limit?: number;
}

/** #1713: one hosted scope, its directory lifecycle, and what its deployment last acknowledged. */
export interface LifecycleTargetRow {
  tenant_id: string;
  scope_id: string;
  scope_status: string;
  tenant_status: string;
  /** `lifecycleReceipt` of the acknowledged state, or null when none was. */
  delivered: string | null;
  /** The directory's epoch, and its revisions of the scope's status and the tenant's (0 when never changed). */
  epoch: number;
  scope_rev: number;
  tenant_rev: number;
  /** #3119: the deployment serving the scope as the directory names it (`lifecycleDeployment`). */
  deployment: string;
  /**
   * K-69 (#3540): when a failed delivery to this scope may next be retried (#3119), or null when no
   * delivery to it has failed since its last receipt. A scope with one is owed a retry, which a
   * deployment may hand to the tenant's alarm.
   */
  retry_at: string | null;
  /**
   * K-69 (#3540): the deployment that acknowledged `delivered` (what `deployment` was when the
   * receipt was written), or null when there is no receipt or it was written before this was kept.
   */
  receipt_deployment: string | null;
  /** #2016: whether that deployment answered that it holds a record of the scope's tenant (1), did not (0), or null with no receipt. */
  tenant_recorded: number | null;
  /** #2016: when the scope was last asked for that record, or null when never. */
  asked_at: string | null;
  /** D-88: the tenant's background pause (`setBackgroundPause`), or null; absent from a directory before it. */
  paused_until?: string | null;
  /** D-88 (#4280): the tenant's serving hold (`setServingHold`), or null; absent from a directory before it. */
  held_until?: string | null;
}

/**
 * #3119: what a delivery to the scope `s` reaches, as far as the directory can tell — the script its
 * route names and the version its vertical's serving script runs. A failure is held against it, so
 * a push or a promote that changes either lets the heal deliver again at once. Wider than the route
 * the delivery takes, never narrower: a change it does not reflect only waits out the back-off.
 * Reads `vv` (the scope's version) and `v` (its vertical).
 */
const LIFECYCLE_DEPLOYMENT = "COALESCE(s.serving_ref, vv.deployment_ref, '') || '|' || COALESCE(v.serving_version_id, '')";

export { LIFECYCLE_RETRY_BASE_MS, LIFECYCLE_RETRY_MAX_MS } from './directory-tenant-lifecycle.js';

const DIRECTORY_DDL = `
  -- The ';' in this comment is a deliberate tripwire; the DDL must go through
  -- splitSqlStatements, and a naive split(';') fails the directory at construction.
  CREATE TABLE IF NOT EXISTS tenants (
    tenant_id TEXT PRIMARY KEY,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    -- When the tenant last entered the deleting state; NULL otherwise. The
    -- grace-window reap sweep ages a tenant off this (§4.8), mirroring archived_at.
    deleting_at TEXT,
    -- Provenance (#412): the tenant that provisioned this one via a manager vertical,
    -- or NULL for a direct staff create. A FK to another tenants row.
    provisioned_by_tenant TEXT REFERENCES tenants(tenant_id)
  );
  -- slug/kind/name/vertical are nullable here but required (except vertical) by
  -- the scope contract — the column set must match whether the table was created
  -- fresh or ALTERed up (see ensureDirectoryColumns), and SQLite cannot ADD a NOT
  -- NULL column to a populated table. Zod is the enforcement point on read.
  CREATE TABLE IF NOT EXISTS scopes (
    scope_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    parent_scope_id TEXT,
    slug TEXT,
    kind TEXT,
    name TEXT,
    vertical TEXT,
    storage_shape TEXT NOT NULL DEFAULT 'A',
    jurisdiction TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    schema_version TEXT NOT NULL DEFAULT '0',
    vertical_version_id TEXT,
    erasure_epoch INTEGER,
    -- #1722: set once a reap has started draining this scope's script copies, and never
    -- cleared: only deleting the row ends it. While set, no copy move is recorded or bound.
    reap_claimed_at TEXT,
    -- D-71: set immediately before the first substrat.fence on a scope whose row outlives it, and never
    -- cleared. While set, the scope cannot be unarchived and its tenant cannot be un-deleted.
    stores_fenced_at TEXT,
    -- Last FAILED migration attempt (§5.3). All null / 0 = healthy. Written on the
    -- failure path so a scope that fails closed stops rendering as active, and
    -- cleared on the next success. See ScopeDO.applyPendingMigrations.
    -- (No semicolons in this comment — see the NOTE below.)
    migration_failed_version TEXT,
    migration_error TEXT,
    migration_attempts INTEGER NOT NULL DEFAULT 0,
    migration_last_attempt_at TEXT,
    forked_from TEXT,
    forked_at TEXT,
    expires_at TEXT,
    -- When the scope last entered the archived state (§4.4). Drives the reap sweep's age
    -- filter (archived longer than N days); null for scopes that never archived. Stamped
    -- by transitionScope on the edge into archived, cleared on unarchive.
    archived_at TEXT,
    -- #1524: the status it was archived FROM. 'provisioning' = it never held data, so the
    -- storage gauge neither reads nor counts it. Written with archived_at, cleared with it.
    archived_from_status TEXT,
    -- The scope's data lives in THIS dispatch script (#286). NULL = legacy per-version
    -- dispatch (the bound version's own script). Set at provision once the vertical has
    -- a serving script, or by adopt-serving when a legacy scope's data is moved over.
    serving_ref TEXT,
    created_at TEXT NOT NULL
  );
  -- #1722: durable inventory of per-script copies. A fresh directory has no rows;
  -- the historical audit-log backfill runs separately, after this additive migration.
  CREATE TABLE IF NOT EXISTS scope_script_copies (
    tenant_id TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    script_ref TEXT NOT NULL,
    move_id TEXT NOT NULL,
    state TEXT NOT NULL,
    load_stamp TEXT,
    revision TEXT,
    last_attempt_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    -- 'source' | 'destination'. A pending entry belongs to its move until lease_until; a
    -- sweep that claims it after that sets lease_owner (kernel scope-copy-ledger.ts).
    role TEXT,
    lease_until TEXT,
    lease_owner TEXT,
    PRIMARY KEY (tenant_id, scope_id, script_ref, move_id)
  );
  CREATE INDEX IF NOT EXISTS scope_script_copies_state ON scope_script_copies (state, scope_id);
  -- K-67: one sign-in delivery at a time per scope (beginScopeSignIn). Held from before the
  -- delivery until its record (recordScopeSignIn), at most SIGN_IN_HOLD_MS. A hold left past its
  -- until unreleased (a delivery that failed or never recorded) opens a window, to taint_until
  -- (SIGN_IN_TAINT_MS), in which every delivery is tainted and records null; a released row
  -- (token '') stays only while that window is open.
  CREATE TABLE IF NOT EXISTS scope_sign_in_holds (
    scope_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    token TEXT NOT NULL,
    until TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0,
    taint_until TEXT
  );
  -- #4134: a detached sign-in delivery in flight, one into a version's own deployment begun while the
  -- scope served another (beginScopeSignIn). Until taint_until (SIGN_IN_HOLD_MS + SIGN_IN_TAINT_MS
  -- from its begin), a delivery into that version the scope then serves records null, since the
  -- detached one may land after it. Its record deletes the row; one abandoned keeps it to its window.
  CREATE TABLE IF NOT EXISTS scope_sign_in_detached (
    token TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    version_id TEXT NOT NULL,
    taint_until TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS scope_sign_in_detached_scope ON scope_sign_in_detached (scope_id, version_id, taint_until);
  ${PEER_BINDINGS_DDL}
  -- D-83 (#3530 step 3): an app's named environments, each over its tagged, pinned preview.
  ${APP_ENVIRONMENTS_DDL}
  ${ENVIRONMENT_SECRETS_DDL}
  CREATE TABLE IF NOT EXISTS hostnames (
    hostname      TEXT PRIMARY KEY,
    tenant_id     TEXT NOT NULL,
    scope_id      TEXT NOT NULL,
    vertical_slug TEXT,
    surface       TEXT NOT NULL,
    region        TEXT,
    status        TEXT NOT NULL,
    status_note   TEXT,
    canonical     INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    -- Cloudflare-for-SaaS issuance (§4.7): the custom-hostname id CF returns, and the
    -- DNS records the tenant must publish (JSON array of dnsRecord). NULL for a platform
    -- hostname (it rides the wildcard cert) and for a custom domain still pending.
    custom_hostname_id  TEXT,
    validation_records  TEXT
  );
  CREATE INDEX IF NOT EXISTS hostnames_scope ON hostnames (scope_id, surface);
  -- The reconcile sweep polls every hostname mid-issuance (pending/verifying) — an
  -- index keeps that pass from scanning the whole map as the fleet grows.
  CREATE INDEX IF NOT EXISTS hostnames_status ON hostnames (status);
  -- Per-tenant relational stores (#301), one row per (tenant, vertical, binding) -- the
  -- platform-minted per-tenant store a vertical declared as a tenantStoreNeed. ref is
  -- the opaque store handle (a D1 database_id here, a .sqlite path token on the pure
  -- adapter). The row is the idempotency + reap ledger, and what the deploy path reads
  -- to re-derive the serving script's tenant-store D1 bindings on every upload -- a
  -- retried provision re-resolves the SAME ref rather than minting a second database,
  -- and the platform knows what to tear down when a tenant is reaped.
  CREATE TABLE IF NOT EXISTS tenant_stores (
    tenant_id  TEXT NOT NULL,
    vertical   TEXT NOT NULL,
    binding    TEXT NOT NULL,
    kind       TEXT NOT NULL,
    ref        TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, vertical, binding)
  );
  -- Per-tenant blob stores (#473) -- the tenant_stores twin for attachment bytes. ref is
  -- an R2 bucket name (buckets are addressed by name; there is no separate id). Same
  -- idempotency + deploy-rederive + reap ledger roles.
  CREATE TABLE IF NOT EXISTS blob_stores (
    tenant_id  TEXT NOT NULL,
    vertical   TEXT NOT NULL,
    binding    TEXT NOT NULL,
    kind       TEXT NOT NULL,
    ref        TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, vertical, binding)
  );
  -- A store driver's stored releases, rollouts and holds (D-63, #2300).
  ${STORE_DRIVER_RELEASES_DDL}
  CREATE TABLE IF NOT EXISTS verticals (
    slug         TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    source       TEXT NOT NULL,
    owner_tenant TEXT,
    -- The vertical's declared env-spec (moduleManifest.envSpec) as JSON — a host/console
    -- renders a config form from it for any registered vertical. NULL = declares none.
    env_spec     TEXT,
    -- Registry-driven install (marketplace-publish.md §3): {entitlements, ownerGrants,
    -- provides, requires} as one JSON blob. NULL = none declared.
    install_spec TEXT,
    -- Published to the public marketplace (marketplace-publish.md §2). Own column: set on
    -- insert, updated by the publish action, never clobbered by a re-push refresh.
    listed       INTEGER NOT NULL DEFAULT 0,
    -- A builder's pending publish request (marketplace-publish.md §5): ISO timestamp, awaiting
    -- staff review. NULL = none / resolved.
    publish_requested_at TEXT,
    -- New installs BLOCKED (staff kill-switch). 1 = hidden from the install catalog and
    -- provisioning refuses, for everyone including the owner. Gates provisioning, not serving.
    installs_blocked INTEGER NOT NULL DEFAULT 0,
    -- Tenant-provisioner capability (#412). 1 = this vertical's scopes may enqueue
    -- provision-tenant / set-entitlements intents the platform executes. A staff grant,
    -- never set on insert or touched by a re-push refresh.
    tenant_provisioner INTEGER NOT NULL DEFAULT 0,
    -- Email-sender capability (#303). 1 = this vertical's scopes may relay transactional
    -- mail through the control plane. A staff grant, never set on insert or by a re-push.
    email_sender INTEGER NOT NULL DEFAULT 0,
    -- D-94: the scope a person the app holding it let build pushed this app for (a plugin),
    -- written at its registration by that push and never changed. NULL for every other app.
    built_for_scope TEXT,
    -- The owner's Workers trace rates (#3358), 0–1, for the serving script and for each
    -- version's archive (preview) script, NULL read as 0. Read at upload, never set on insert or by a re-push.
    trace_sampling REAL,
    preview_trace_sampling REAL,
    -- The ONE stable serving script (#286) and what it currently runs. serving_ref is
    -- the script name every new scope's data DO lives in; serving_version_id is the
    -- version whose bundle was last uploaded onto it (may trail the prod channel if a
    -- serve-upload failed and awaits retry). serving_do_classes (JSON array) and
    -- serving_migration_tag are what the NEXT in-place upload diffs its DO-class
    -- migrations against — directory-recorded so no deploy ever guesses Cloudflare state.
    serving_ref TEXT,
    serving_version_id TEXT,
    serving_do_classes TEXT,
    serving_migration_tag TEXT,
    -- K-65 (#3539 part 2): each earlier major still served beside the current one, on a script
    -- of its own (JSON, oldest first: earlierMajor). NULL: one major, one script.
    earlier_majors TEXT,
    created_at   TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS vertical_versions (
    id                TEXT PRIMARY KEY,
    vertical_slug     TEXT NOT NULL,
    version           TEXT NOT NULL,
    manifest_digest   TEXT NOT NULL,
    permission_digest TEXT NOT NULL,
    migration_digest  TEXT NOT NULL,
    deployment_ref    TEXT,
    admission         TEXT NOT NULL,
    admission_note    TEXT,
    -- The full DeployManifest as pushed (JSON). What promote/backout rebuild the
    -- serving upload's metadata from — the archive script stores the module BYTES,
    -- this stores the shape (entry, compat, doClasses, bindings). NULL = pre-#286 push.
    -- Stored WITHOUT its SQL migrations, which live in vertical_version_migrations (#1764).
    manifest_json     TEXT,
    -- How many migration rows the version stored. NULL = it carries no SQL to show.
    migration_count   INTEGER,
    -- 1 once the SQL is out of manifest_json. NULL = stored before #1764, not yet backfilled.
    migrations_split  INTEGER,
    -- 1 once migration_digest is the one derived from the stored migrations (#2339).
    -- NULL = stored before, still the pushed digest; backfilled, and derived on read until then.
    migration_digest_derived INTEGER,
    -- #2351: the digest of the migrations read from the version's bundle. NULL = never read.
    migrations_extracted TEXT,
    -- #3612: the sha256 the control plane took of the module bytes it stored. NULL = pushed before.
    bundle_digest     TEXT,
    -- #3374 (c): the date the version stops being served, set by staff (K-58 step 7). NULL = none.
    retires_at        TEXT,
    -- When the archive-script retention deleted the version's archive script. NULL = kept.
    bundle_pruned_at  TEXT,
    created_at        TEXT NOT NULL,
    UNIQUE (vertical_slug, version)
  );
  ${VERSION_MIGRATIONS_DDL}
  ${VERTICAL_SCOPE_STORES_DDL}
  ${DEPLOYMENT_WIRE_AUTH_DDL}
  CREATE TABLE IF NOT EXISTS vertical_channels (
    vertical_slug TEXT NOT NULL,
    channel       TEXT NOT NULL,
    version_id    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (vertical_slug, channel)
  );
  -- The promotion timeline (append-only). The channel row remembers only where it
  -- points now; this remembers every move. "at" is the PITR anchor a data rollback
  -- would rewind to (preview-and-snapshots.md §7).
  CREATE TABLE IF NOT EXISTS vertical_channel_history (
    id              TEXT PRIMARY KEY,
    vertical_slug   TEXT NOT NULL,
    channel         TEXT NOT NULL,
    version_id      TEXT NOT NULL,
    from_version_id TEXT,
    actor           TEXT NOT NULL,
    at              TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS vch_vertical_channel
    ON vertical_channel_history (vertical_slug, channel);
  CREATE TABLE IF NOT EXISTS orgs (
    org_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS _substrat_tenant_tuples (
    tenant_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    relation TEXT NOT NULL,
    object TEXT NOT NULL,
    expires_at TEXT,
    -- K-21: revocation TOMBSTONES. The row stays and the walk skips it, because a
    -- tuple that once granted access is evidence of why an access was allowed
    -- (K-4) and D-32's compliance product must produce that evidence.
    -- (No semicolons in this comment — see the NOTE below.)
    revoked_at TEXT,
    PRIMARY KEY (tenant_id, subject, relation, object)
  );
  CREATE TABLE IF NOT EXISTS _substrat_roles (
    tenant_id TEXT NOT NULL,
    role_key TEXT NOT NULL,
    permissions TEXT NOT NULL,
    source TEXT NOT NULL,
    holder TEXT,
    PRIMARY KEY (tenant_id, role_key)
  );
  -- #33 widens the SKU flag into a plan: expires_at is enforced at the gate
  -- (lazy-at-read); quota/plan are expression the builder portal consumes;
  -- granted_at/granted_by NULL only on rows born before the widening.
  CREATE TABLE IF NOT EXISTS _substrat_entitlements (
    tenant_id TEXT NOT NULL,
    entitlement_key TEXT NOT NULL,
    expires_at TEXT,
    quota INTEGER,
    plan TEXT,
    granted_at TEXT,
    granted_by TEXT,
    PRIMARY KEY (tenant_id, entitlement_key)
  );
  CREATE TABLE IF NOT EXISTS _substrat_identity_pools (
    provider   TEXT PRIMARY KEY,
    topology   TEXT NOT NULL,
    tenant_id  TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS _substrat_connections (
    id                   TEXT PRIMARY KEY,
    tenant_id            TEXT NOT NULL,
    vertical             TEXT NOT NULL,
    provider             TEXT NOT NULL,
    label                TEXT NOT NULL,
    status               TEXT NOT NULL,
    external_account_ref TEXT,
    scopes               TEXT NOT NULL,
    expires_at           TEXT,
    last_ok_at           TEXT,
    last_error           TEXT,
    last_error_at        TEXT,
    created_by           TEXT NOT NULL,
    created_at           TEXT NOT NULL,
    revoked_at           TEXT,
    owner_scope_id       TEXT,
    release_digest       TEXT
  );
  -- One LIVE connection per (tenant, vertical, provider, account, owner): see the
  -- kernel's fragment. Held back by planDirectoryDdl until owner_scope_id exists; on a
  -- directory that already has the index it is a no-op (IF NOT EXISTS matches the name),
  -- and ensureConnectionsLiveIndex re-keys it.
  ${CONNECTIONS_LIVE_INDEX}
  CREATE TABLE IF NOT EXISTS _substrat_connection_secrets (
    connection_id TEXT PRIMARY KEY,
    key_id        TEXT NOT NULL,
    ciphertext    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  -- Each connection's SEALING keypair (#687, design/signature-contact-carrier.md).
  -- The PUBLIC half is projected into scopes so module code can seal a value TO this
  -- connector before emitting it; the private half is sealed under the host SecretBox
  -- exactly as the credential is, and never leaves the directory. Keyed
  -- (connection_id, key_id) — a MAP from day one even holding one member, because
  -- widening a single-key column into a set later is a migration against live
  -- connections and starting with the map is free (D-4).
  CREATE TABLE IF NOT EXISTS _substrat_connection_keys (
    connection_id   TEXT NOT NULL,
    key_id          TEXT NOT NULL,
    public_key      TEXT NOT NULL,
    wrapped_key_id  TEXT NOT NULL,
    wrapped_private TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    retired_at      TEXT,
    PRIMARY KEY (connection_id, key_id)
  );
  -- The CURRENT key a new seal uses. Partial-unique rather than a column on the
  -- connection: rotation retires a row and inserts a new current one, and old
  -- ciphertext stays openable because its own key_id row is still here.
  CREATE UNIQUE INDEX IF NOT EXISTS _substrat_connection_keys_current
    ON _substrat_connection_keys (connection_id) WHERE retired_at IS NULL;
  -- Connection grants as the directory records them (#592) — the durable half of
  -- grantToConnection, written alongside the enforcement tuple. The tuple lives
  -- where it is checked (the scope's own DO); this row is what provision/reconcile
  -- gather FROM, so a scope provisioned after the grant holds the same grants as
  -- one provisioned before it. Tombstoned by revokeConnection's cascade (K-21).
  CREATE TABLE IF NOT EXISTS _substrat_connection_grants (
    connection_id TEXT NOT NULL,
    tenant_id     TEXT NOT NULL,
    vertical      TEXT NOT NULL,
    permission    TEXT NOT NULL,
    scope_id      TEXT,
    expires_at    TEXT,
    granted_by    TEXT NOT NULL,
    granted_at    TEXT NOT NULL,
    revoked_at    TEXT
  );
  -- One row per (connection, permission, target) — COALESCEd so the NULL
  -- (tenant-wide) target collides with itself and a re-grant upserts in place.
  CREATE UNIQUE INDEX IF NOT EXISTS _substrat_connection_grants_key
    ON _substrat_connection_grants (connection_id, permission, COALESCE(scope_id, ''));
  -- #4857: a connection's key held on ONE entity of a scope (entity is <entityType>:<entityId>).
  -- A table of its own rather than a column on the one above: code from before the entity existed
  -- reads that table alone and would deliver a narrowed row as a scope-wide grant. A (connection,
  -- permission, scope) is live in at most one of the two; each write tombstones the other's row.
  CREATE TABLE IF NOT EXISTS _substrat_connection_entity_grants (
    connection_id TEXT NOT NULL,
    tenant_id     TEXT NOT NULL,
    vertical      TEXT NOT NULL,
    permission    TEXT NOT NULL,
    scope_id      TEXT NOT NULL,
    entity        TEXT NOT NULL,
    expires_at    TEXT,
    granted_by    TEXT NOT NULL,
    granted_at    TEXT NOT NULL,
    revoked_at    TEXT,
    PRIMARY KEY (connection_id, permission, scope_id)
  );
  CREATE TABLE IF NOT EXISTS _substrat_connector_state (
    connection_id TEXT NOT NULL,
    state_key     TEXT NOT NULL,
    value         TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (connection_id, state_key)
  );
  -- A vertical's mailed connect links (connections.md §3.5.4) — kernel-owned DDL, so
  -- both adapters build the same table.
  ${CONNECT_LINKS_DDL}
  -- #2614: the provider's hold around an outside connector release, and the release stamped on
  -- each delivery still owed (outside-connectors.md §3) — kernel-owned DDL, as above.
  ${OUTSIDE_CONNECTOR_HOLD_DDL}
  -- K-70: each outside connector release's own record, caught up from its admin rows.
  ${OUTSIDE_CONNECTOR_RELEASES_DDL}
  -- K-70: each live scope's studio admission, caught up from its admin rows (after scopes, which its trigger reads).
  ${SCOPE_STUDIO_ADMISSIONS_DDL}
  -- K-70: the row before each provision receipt, and each scope's newest receipt or switch.
  ${PASS_RECEIPT_RECORDS_DDL}
  -- K-70: a store driver's attestations and good rollouts, caught up from their admin rows.
  ${STORE_DRIVER_DEPLOY_RECORDS_DDL}
  -- K-70: the fleet walk's passes the last confirming walk is judged from.
  ${WIRE_WALK_PASSES_DDL}
  CREATE TABLE IF NOT EXISTS _substrat_identities (
    provider     TEXT NOT NULL,
    external_id  TEXT NOT NULL,
    principal_id TEXT NOT NULL,
    tenant_id    TEXT NOT NULL,
    scope_id     TEXT,
    created_at   TEXT NOT NULL,
    PRIMARY KEY (tenant_id, provider, external_id)
  );
  CREATE TABLE IF NOT EXISTS _substrat_access_log (
    id           TEXT PRIMARY KEY,
    actor        TEXT NOT NULL,
    method       TEXT NOT NULL,
    tenant_id    TEXT,
    scope_id     TEXT,
    params       TEXT,
    result_count INTEGER NOT NULL,
    on_behalf_of TEXT,
    drained_at   TEXT,
    at           TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS _substrat_access_log_tenant ON _substrat_access_log (tenant_id, id);
  -- Per-subject encryption keys (#37). In the DIRECTORY, never in the scope DO whose rows
  -- they protect: these keys seal PII inside platform-retained COPIES of a scope, so a key
  -- kept beside its ciphertext would be restored by the same dump that restores the
  -- ciphertext, and every erasure a restore rolled past would silently reverse itself.
  -- wrapped_dek is sealed by the host SecretBox, so the directory holds no raw key either.
  -- A shred clears the key and stamps shredded_at, KEEPING the row as the tombstone that
  -- stops a later export from minting the same subject a working key again.
  CREATE TABLE IF NOT EXISTS _substrat_subject_keys (
    scope_id     TEXT NOT NULL,
    subject_id   TEXT NOT NULL,
    tenant_id    TEXT NOT NULL,
    key_id       TEXT,
    wrapped_dek  TEXT,
    created_at   TEXT NOT NULL,
    shredded_at  TEXT,
    PRIMARY KEY (scope_id, subject_id)
  );
  -- #3464: the canary every seal opens first when the host is told a mode (kernel secret-box-canary.ts).
  -- One row, sealed by the coordinator's SecretBox; this object holds only its ciphertext.
  ${SECRET_BOX_CANARY_DDL}
  -- K-70: one key per owner of the admin log's whole archive in the lake (kernel directory-lake-archive.ts).
  -- Wrapped by the coordinator's SecretBox; a shred keeps the row as the tombstone.
  ${ADMIN_ARCHIVE_KEYS_DDL}
  ${IMPERSONATION_DDL}
  ${SYSTEM_SWITCHES_DDL}
  ${MEMBERSHIP_FENCES_DDL}
  -- K-82: the position of each person's rollback copy from a scope whose roles are its own.
  ${MEMBERSHIP_COPIES_DDL}
  ${PEER_SWITCHES_DDL}
  ${SWITCH_OWED_DDL}
  -- K-63 (#3624): erasures owed to a master's dependents, kept until each door answers.
  ${DEPENDENT_ERASURES_DDL}
  -- #37: subject erasures the platform owes, kept until every copy has answered.
  ${OWED_ERASURES_DDL}
  CREATE TABLE IF NOT EXISTS _substrat_admin_log (
    id TEXT PRIMARY KEY,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    -- Nullable for platform-level actions that target no tenant (K-23).
    tenant_id TEXT,
    scope_id TEXT,
    vertical TEXT,
    before TEXT,
    after TEXT,
    -- The event that caused this action, when one did (K-22 §4.2) — the join
    -- between the connector seam's emit half and its effect half.
    caused_by TEXT,
    -- The person the actor acted for, as JSON (#977) - principal, tenant and any
    -- K-42 impersonation stamp. NULL when the actor acted for itself.
    on_behalf_of TEXT,
    at TEXT NOT NULL
  );
  -- Every admin-log index, from the kernel's one list (#2064), which the legacy
  -- rebuild runs again after its rename.
  -- NOTE: keep every comment in this DDL free of semicolons. The constructor
  -- splits this string on the statement separator, and a semicolon inside a
  -- comment strands a comment-only fragment that execs as "no statement".
  ${ADMIN_LOG_INDEXES_SQL}
  -- Operational failures (#559) - what the platform could NOT do, and why. NOT the
  -- admin log (that is the never-swept compliance witness of successful mutations)
  -- but retention-bounded telemetry, pruned on write after OPS_FAILURE_RETENTION_DAYS.
  -- reference holds the upstream provider's trace handle (Cloudflare's
  -- "internal error - reference <id>") so a CI error line resolves to a row here.
  CREATE TABLE IF NOT EXISTS _substrat_ops_failures (
    id TEXT PRIMARY KEY,
    actor TEXT NOT NULL,
    operation TEXT NOT NULL,
    stage TEXT,
    tenant_id TEXT,
    scope_id TEXT,
    vertical TEXT,
    version TEXT,
    status INTEGER,
    message TEXT NOT NULL,
    reference TEXT,
    origin TEXT,
    code TEXT,
    fingerprint TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS _substrat_ops_failures_vertical ON _substrat_ops_failures (vertical, id);
  CREATE INDEX IF NOT EXISTS _substrat_ops_failures_tenant ON _substrat_ops_failures (tenant_id, id);
  CREATE INDEX IF NOT EXISTS _substrat_ops_failures_reference ON _substrat_ops_failures (reference);
  CREATE INDEX IF NOT EXISTS _substrat_ops_failures_at ON _substrat_ops_failures (at);
  -- The failures of one scope for one operation, newest first: the event drain asks it per scope it cannot
  -- read (fileNotHeld), the lifecycle delivery per failure, and a miss walked every row. Partial, so a
  -- row naming no scope pays nothing, and scope_id = ? is enough for SQLite to use it.
  CREATE INDEX IF NOT EXISTS _substrat_ops_failures_scope ON _substrat_ops_failures (scope_id, operation, id) WHERE scope_id IS NOT NULL;
  -- #1233: fingerprint-grouped failure classes ("issues"), materialized on every
  -- ops-failure insert. The row OWNS its counters: the evidence beneath it prunes
  -- at 90 days, and a count must survive its own exemplars. Lifecycle in status;
  -- 'regressed' is written only by ingest (a fresh arrival on a resolved issue).
  CREATE TABLE IF NOT EXISTS _substrat_issues (
    fingerprint TEXT PRIMARY KEY,
    operation TEXT NOT NULL,
    stage TEXT,
    origin TEXT,
    code TEXT,
    status TEXT NOT NULL DEFAULT 'new',
    seen_count INTEGER NOT NULL DEFAULT 0,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    last_message TEXT NOT NULL,
    -- #1632: whose ops failure last_message was copied from, written in the same
    -- statement as the message: last_owner_kind is 'tenant' (last_tenant_id names it) or
    -- 'platform' (the platform's own row; last_tenant_id NULL). NULL kind = unknown, an
    -- issue from before the columns that no retained row attributes.
    last_tenant_id TEXT,
    last_owner_kind TEXT,
    last_vertical TEXT,
    last_version TEXT,
    resolved_version TEXT,
    resolved_at TEXT
  );
  CREATE INDEX IF NOT EXISTS _substrat_issues_seen ON _substrat_issues (last_seen);
  -- #1748: tenant findings and their suppress rules - kernel-owned DDL (findings.ts).
  ${FINDINGS_DDL}
  -- D-92 Q3: support grants - kernel-owned DDL (support-grants.ts).
  ${SUPPORT_GRANTS_DDL}
  -- The durable sweep record (#1232): one row per unit outcome per pass - a
  -- connection swept/skipped/failed, a schedule fired/skipped/failed. What makes
  -- "when was this last swept" answerable after the log line rolls off. Pruned on
  -- write after SWEEP_RUN_RETENTION_DAYS - high-frequency telemetry whose job is
  -- the recent-runs strip.
  CREATE TABLE IF NOT EXISTS _substrat_sweep_runs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    unit TEXT NOT NULL,
    outcome TEXT NOT NULL,
    tenant_id TEXT,
    scope_id TEXT,
    vertical TEXT,
    version TEXT,
    operation TEXT,
    connection_id TEXT,
    error TEXT,
    elapsed_ms INTEGER,
    -- #1232: the platform-intent id a drained batch arrived under (NULL for the
    -- direct sweep path). The unique index below is what makes a replayed drain
    -- write nothing twice; NULLs are distinct, so direct writes never collide.
    request_id TEXT,
    -- #1232 freshness rows: the judged event type (its own dimension, never the
    -- operation column) and the newest matching evidence. NULL on other kinds.
    event_type TEXT,
    observed_at TEXT,
    -- #1840 platform-request rows: the drain pass's fleet-wide totals, as JSON. NULL on
    -- every other kind.
    platform_requests TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS _substrat_sweep_runs_unit ON _substrat_sweep_runs (kind, unit, id);
  -- (request_id, kind, unit) since #1572; a directory holding the older
  -- (request_id, unit) is rebuilt by ensureSweepRunsIntentKind, not by this line.
  ${SWEEP_RUNS_INTENT_INDEX}
  CREATE INDEX IF NOT EXISTS _substrat_sweep_runs_tenant ON _substrat_sweep_runs (tenant_id, id);
  CREATE INDEX IF NOT EXISTS _substrat_sweep_runs_at ON _substrat_sweep_runs (at);
  -- Model usage (#1054, meter 3): one line per model call a vertical made through the
  -- platform's model host, drained here as a model-usage intent. request_id is the intent
  -- id and UNIQUE, which is what makes a retried drain write nothing twice. Retention-
  -- bounded like ops failures (MODEL_USAGE_RETENTION_DAYS), pruned on write.
  CREATE TABLE IF NOT EXISTS _substrat_model_usage (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    tenant_id TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    vertical TEXT NOT NULL,
    version TEXT NOT NULL,
    operation TEXT NOT NULL,
    model TEXT NOT NULL,
    provider TEXT NOT NULL,
    model_id TEXT NOT NULL,
    reported INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cached_input_tokens INTEGER NOT NULL,
    cache_write_tokens INTEGER NOT NULL,
    list_usd TEXT,
    at TEXT NOT NULL,
    elapsed_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS _substrat_model_usage_tenant ON _substrat_model_usage (tenant_id, at);
  CREATE INDEX IF NOT EXISTS _substrat_model_usage_tenant_page ON _substrat_model_usage (tenant_id, at, id);
  CREATE INDEX IF NOT EXISTS _substrat_model_usage_at ON _substrat_model_usage (at);
  -- #2946: one row per successful source build, retention-bounded and pruned on write.
  CREATE TABLE IF NOT EXISTS _substrat_build_usage (
    build_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    vertical TEXT NOT NULL,
    build_ms INTEGER NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS _substrat_build_usage_tenant ON _substrat_build_usage (tenant_id, at);
  CREATE INDEX IF NOT EXISTS _substrat_build_usage_at ON _substrat_build_usage (at);
  -- #3316: the markup schedule, what a tenant is charged over cost. Rows are added, never
  -- edited (newMarkupRow); a NULL target column means "every". The owner's seed is read
  -- beneath these rows, never stored (markupScheduleOf).
  CREATE TABLE IF NOT EXISTS _substrat_markup_schedule (
    id TEXT PRIMARY KEY,
    tenant_id TEXT,
    dimension TEXT,
    kind TEXT,
    effective_from TEXT NOT NULL,
    percent INTEGER,
    reason TEXT NOT NULL,
    set_at TEXT NOT NULL,
    set_by TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS _substrat_markup_schedule_tenant ON _substrat_markup_schedule (tenant_id, effective_from);
  -- #1524: the stored storage gauge — one row per (scope, UTC day), kernel-owned DDL.
  ${SCOPE_STORAGE_DDL}
  -- #2501: the daily request rollup — one row per (UTC day, tenant, vertical, scope), kernel-owned DDL.
  ${REQUEST_ROLLUP_DDL}
  -- #3316: the daily Cloudflare cost rollup and each scope's Durable Object id, kernel-owned DDL.
  ${COST_ROLLUP_DDL}
  -- #2501: the daily meter snapshot — one row per (UTC day, tenant), kernel-owned DDL.
  ${METER_DAYS_DDL}
  ${DIRECTORY_LAKE_DDL}
  -- #3313: the daily stale-scopes report — one row per (scope, finding), kernel-owned DDL.
  ${STALE_SCOPES_DDL}
  -- #2501: who owned each vertical slug, period by period — kernel-owned DDL.
  ${VERTICAL_OWNERS_DDL}
  CREATE INDEX IF NOT EXISTS scopes_tenant ON scopes (tenant_id, scope_id);
  -- #1713: the lifecycle each hosted scope's deployment last acknowledged, as
  -- "<scope status>/<tenant status>" (lifecycleReceipt). A CP-less deployment has no
  -- directory, so the platform delivers a scope's lifecycle to it, and the heal sweep
  -- re-delivers wherever this differs from the directory. No row reads as active/active,
  -- which is what a deployment holding no lifecycle runs as.
  -- #2016: tenant_recorded, whether that deployment answered that the scope holds a record of its
  -- tenant (1) or not (0); NULL is never asked. The heal keeps delivering to any served scope, a
  -- copy as much as a primary, until it answers 1.
  -- K-69 (#3540): deployment, what served the scope when the delivery was read (lifecycleDeployment);
  -- NULL for a receipt written before it was kept. A hold acknowledged at the deployment that still
  -- serves the scope is held by its store; one acknowledged elsewhere may not be.
  CREATE TABLE IF NOT EXISTS scope_lifecycle_receipts (
    scope_id TEXT PRIMARY KEY,
    delivered TEXT NOT NULL,
    at TEXT NOT NULL,
    tenant_recorded INTEGER,
    deployment TEXT
  );
  -- #2016: when the heal last asked a scope for its tenant record, whatever came of it. Kept apart
  -- from the receipt, which only an answer writes, so a scope whose deployment never answers still
  -- rotates behind the rest of the walk instead of heading it every pass.
  CREATE TABLE IF NOT EXISTS scope_tenant_asks (
    scope_id TEXT PRIMARY KEY,
    asked_at TEXT NOT NULL
  );
  -- #3119: a scope whose delivery keeps failing, against what it failed: the receipt the directory
  -- wanted, the deployment it was sent to (lifecycleDeployment), the last error, and how many times
  -- in a row. The heal leaves the scope out until retry_at, the wait doubling with each repeat, and
  -- a repeat of the same error files no ops-failure row. A delivery that lands drops the row. A
  -- transition (another receipt wanted) or a redeploy (another deployment) starts afresh.
  CREATE TABLE IF NOT EXISTS scope_lifecycle_failures (
    scope_id TEXT PRIMARY KEY,
    wanted TEXT NOT NULL,
    deployment TEXT NOT NULL,
    error TEXT NOT NULL,
    failures INTEGER NOT NULL,
    first_at TEXT NOT NULL,
    retry_at TEXT NOT NULL
  );
  -- #1713: the lifecycle's revisions, one counter per subject ("scope:<id>" counts a
  -- scope's status transitions, "tenant:<id>" a tenant's status changes), each bumped in
  -- the same transaction as the change it counts, and "directory:epoch", the history the
  -- directory is in, minted afresh by every restore (importDump). A deployment orders
  -- deliveries by them, never by a clock. No row reads as 0.
  CREATE TABLE IF NOT EXISTS lifecycle_revisions (
    subject TEXT PRIMARY KEY,
    revision INTEGER NOT NULL
  );
`;

/**
 * `DIRECTORY_DDL`, split once into what runs before the column additions and after (#1764).
 * Checked at module load: it is a constant, so a drift is a build that never works rather
 * than a directory that quietly skips or double-runs a statement.
 */
/**
 * K-73: the access log's index by actor, dropped (`ensureDirectoryColumns`, and each directory object's
 * schema): no read outside the tests filtered on it, and every log row paid an entry in it.
 */
export const ACCESS_LOG_ACTOR_INDEX_DROP = 'DROP INDEX IF EXISTS _substrat_access_log_actor';

export const DIRECTORY_DDL_PLAN = assertDirectoryDdlPlan(planDirectoryDdl(DIRECTORY_DDL));

/** The scope columns added after the directory's first shape shipped. */
const SCOPE_COLUMNS_ADDED = [
  'parent_scope_id TEXT',
  'slug TEXT',
  'kind TEXT',
  'name TEXT',
  'vertical TEXT',
  'vertical_version_id TEXT',
  'erasure_epoch INTEGER',
  'reap_claimed_at TEXT',
  'stores_fenced_at TEXT',
  'provisioned_version_id TEXT',
  // #2185: null on every existing row, which reads as "not finished" (the sweep reconciles it once more).
  'retirements_finished_version_id TEXT',
  // #2184: null on every existing row, which reads as unknown (the sweep reconciles it once more).
  'bound_shapes TEXT',
  'migration_failed_version TEXT',
  'migration_error TEXT',
  'migration_attempts INTEGER NOT NULL DEFAULT 0',
  'migration_last_attempt_at TEXT',
  'forked_from TEXT',
  'forked_at TEXT',
  'expires_at TEXT',
  'serving_ref TEXT',
  'archived_at TEXT',
  'archived_from_status TEXT',
  // #2993: the declared type a scope was provisioned as. Null on every row, which reads as 'home':
  // this host provisions no other type yet, and the pure directory writes 'home' as null too.
  'scope_type TEXT',
  // K-67: the sign-in the scope's instance was last delivered (`recordScopeSignIn`). Null on every
  // existing row, which records none: nothing is backfilled, a scope's next delivery records it.
  'sign_in_issuer TEXT',
  'sign_in_client_id TEXT',
  // D-84: the plugins inside the app whose home scope this is (`recordScopePlugin`), JSON. Null on every existing row.
  'plugins TEXT',
] as const;

/**
 * A directory DDL's statements in the order `applyDirectorySchema` runs them: `loop` before
 * the column additions, `afterColumns` after. `VERSION_MIGRATIONS_DDL` indexes a column a
 * directory from before #1764 gets only from those additions, so its statements are held back.
 *
 * Held back by EXACT statement, never by a name a statement contains: a later statement that
 * merely mentions the table runs in the loop like any other, rather than being skipped. And
 * `missing` names any held-back statement the DDL does not carry, which would mean the
 * fragment and the DDL had parted company (its test holds it empty).
 */
export function planDirectoryDdl(ddl: string): { loop: string[]; afterColumns: string[]; missing: string[] } {
  const all = executableSqlStatements(ddl);
  // The sweep-runs dedupe index names `request_id` (#1232) and `kind` (#1572). On a directory whose
  // `_substrat_sweep_runs` predates `request_id`, the loop meets the index before
  // `ensureDirectoryColumns` adds the column: "no such column: request_id", on every construction,
  // so the column is never added and the directory never starts again (the test directory, from
  // 2026-09-07, #3395). Held back to run once the columns exist. The live-connection index names
  // `owner_scope_id` (#2732) the same way: a directory whose `_substrat_connections` has neither the
  // column nor the index (the test dashboard's) met it in the loop and could not start.
  const afterColumns = [
    ...executableSqlStatements(VERSION_MIGRATIONS_DDL),
    ...executableSqlStatements(SWEEP_RUNS_INTENT_INDEX),
    ...executableSqlStatements(CONNECTIONS_LIVE_INDEX),
  ];
  const held = new Set(afterColumns);
  return {
    loop: all.filter((stmt) => !held.has(stmt)),
    afterColumns,
    missing: afterColumns.filter((stmt) => !all.includes(stmt)),
  };
}

/** Refuses a plan whose held-back statements the DDL does not carry; returns it otherwise. */
export function assertDirectoryDdlPlan<P extends { missing: string[] }>(plan: P): P {
  if (plan.missing.length > 0) {
    throw new Error(
      `the directory DDL does not carry ${plan.missing.length} statement(s) it holds back until the columns exist (VERSION_MIGRATIONS_DDL, the sweep-runs and live-connection indexes) — ` +
        `interpolate the fragment whole: ${plan.missing[0]}`,
    );
  }
  return plan;
}

/**
 * The pause before each #1764 backfill batch. A batch holds the directory DO, which every
 * control-plane request goes through, so batches are spaced rather than run back to back.
 */
const BACKFILL_PAUSE_MS = 1000;
/** #3395: how soon a routing read model publish that KV refused is tried again. */
export const ROUTE_PUBLISH_RETRY_MS = 10_000;
/** The longest a failing #1764 backfill waits before it tries again. */
const BACKFILL_BACKOFF_MAX_MS = 60 * 60 * 1000;
// K-67: the sign-in hold's times, with the hold's judgement (`directory-tenant-sign-in.ts`).
export { SIGN_IN_HOLD_MS, SIGN_IN_TAINT_MS } from './directory-tenant-sign-in.js';

/** How long a hostname stays bound after its scope is archived: the quarter hour the scheduled pass took at most. */
const ORPHAN_HOSTNAME_GRACE_MS = 15 * 60_000;

/**
 * The actor a directory's own ops-failure rows carry: the directory DO acting for itself, with
 * no request behind it. A fixed ULID, as the sweeper's is.
 */
export const DIRECTORY_ACTOR = '01JZ00000000000000000000DR';
/** The cut-over tenants one retention pass asks to prune their own rows; the next pass finds the rest. */
const PRUNE_TENANTS = 25;

/** The operation a failing #1764 backfill is recorded under in `_substrat_ops_failures`. */
export const BACKFILL_OPERATION = 'directory.version-migrations-backfill';

/**
 * Where the #1764 backfill keeps how many batches have failed in a row: in the DO's storage,
 * not in the instance, so an eviction between failures does not reset the backoff (or keep
 * `backoff-capped` from ever being reached). Cleared only after a batch succeeds.
 */
export const BACKFILL_FAILURES_KEY = 'versionMigrationsBackfillFailures';

/**
 * What `ControlPlaneDO.armedWork()` reads for staff: the stored alarm and, per kind of work the alarm arms for, whether
 * work waits, how many, its due time where the directory keeps one, and whether that time is past. For
 * `version-migrations-backfill` the count is the failed runs in a row, when there are any.
 */
export interface DirectoryArmedWork {
  /** The alarm stored (ms since the epoch), null when none; it may lie in the past. */
  alarmAt: number | null;
  readAt: number;
  /** When the instance that answered started. Close to `readAt`: its start may have just re-armed the alarm, so the read is no evidence either way. */
  startedAt: number;
  kinds: Record<string, { waiting: boolean; count: number | 'not counted'; dueAt: number | 'no due time kept'; pastDue: boolean | 'no due time kept' }>;
}

/** Where the admin-record catch-ups' stamp is kept (`ControlPlaneDO.catchUpStampAfter`). */
export const CATCH_UP_STAMP_KEY = 'adminRecordCatchUpStamp';
/** How many admin rows a start may catch up after the stamp before it moves the stamp. */
export const CATCH_UP_STAMP_STEP = 500;
/** The catch-ups this code runs, whole and after a rowid: a stamp written by other ones is not trusted. */
const CATCH_UP_STATEMENTS = [...ALL_ADMIN_RECORD_CATCH_UPS, ...adminRecordCatchUpsAfter(0)].join('\n');
interface CatchUpStamp {
  statements: string;
  /** The directory's epoch when it was written (`lifecycleEpoch`), which every restore since #2020 mints anew. */
  epoch: number;
  rowid: number;
  id: string;
}

/** How long the backfill waits after its `failures`-th failure in a row: doubling, capped. */
export function backfillBackoffMs(failures: number): number {
  return Math.min(BACKFILL_PAUSE_MS * 2 ** failures, BACKFILL_BACKOFF_MAX_MS);
}

/** The directory writes `ControlPlaneDO.reply` answers for (#113): each refuses with a typed throw. */
export const REPLIED_METHODS = [
  'createTenant',
  'setTenantStatus',
  'setServingHold',
  'setBackgroundPause',
  'setEgressPolicy',
  'markScopeStoresFenced',
  'reapTenant',
  'setTenantName',
  'putTenantStore',
  'putBlobStore',
  'provisionScope',
  'createOrg',
  'registerIdentityPool',
  'linkIdentity',
  // D-84: refuse what the scope no longer records, and a scope that holds a plugin moved to another script, with conflict.
  'recordScopePlugin',
  'setScopeServingRef',
  // #1748: refuses an expiry outside its bounds with validation_failed.
  'createFindingRule',
  // D-92 Q3: refuses a window out of bounds or an app with no other developer (validation_failed),
  // an app the tenant has no scope of (not_found), and one live grant too many (conflict).
  'giveSupportGrant',
  // #2286: refuses a scope-store binding moved to another driver with conflict, and an unreadable manifest with unavailable.
  'insertVersion',
  'verticalScopeStores',
  // #2300: a store driver's release, rollout and hold writes refuse with conflict, not_found,
  // validation_failed or unavailable.
  'recordStoreDriverRelease',
  'approveStoreDriverReleaseAndAudit',
  'recordStoreDriverRevokeWalk',
  'revokeStoreDriverReleaseAndAudit',
  'storeDriverDeclarations',
  // #2312: a rollout page refuses a limit that is not positive, and an unknown rollout.
  'storeDriverRolloutPending',
  'storeDriverRolloutWalked',
  'holdStoreDriver',
  'beginStoreDriverRollout',
  'finishStoreDriverRollout',
  // #2309: a fleet rebuild's lease write refuses with conflict or validation_failed.
  'claimStoreDriverRebuild',
  'advanceStoreDriverRebuild',
  // #2528: the vertical writes that read their row's `before` and their guards in the unit that
  // writes, refusing an unknown vertical or version with not_found and a failed guard with conflict.
  'updateVerticalListed',
  'updateVerticalPublishRequest',
  'updateVerticalInstallsBlocked',
  'updateVerticalTenantProvisioner',
  'updateVerticalEmailSender',
  'updateVerticalTraceSampling',
  // Refuses a slug whose script names another slug holds or held, with conflict.
  'insertVertical',
  'deleteVertical',
  'admitVersion',
  'rejectVersion',
  // #3374 (c): refuses an unknown version with not_found, an earlier date with conflict, a sooner one
  // with validation_failed. A new name, so a DO from before refuses it rather than writing nothing.
  'setVersionRetirement',
  // Refuses an unknown version with not_found. A new name, so a DO from before refuses it rather than
  // writing nothing.
  'markVersionBundlePruned',
  'clearVersionBundlePruned',
  'setVerticalServing',
  // #2565: refuses a listed vertical's prod with forbidden (`unlistedOnly`) or conflict (an
  // auto-admitted version). A DO from before lists it not, so the current coordinator fails closed.
  'promoteChannel',
  // K-65 (#3539): a release into an earlier major, judged and then recorded, each in its unit. New
  // names, so a DO from before refuses them rather than moving prod or the newest major's record.
  'recordEarlierMajorPromote',
  'setEarlierMajorServing',
  // #2526: the role, grant and org writes at a tenant node, each with its admin row in its unit. A
  // DO from before lists none of them, so the current coordinator fails closed against it. That is
  // why the org write is `insertOrg` and not `createOrg` with a trailing row: an older DO lists
  // `createOrg` and would drop the row and create the org.
  'defineRoleOrRefusal',
  'assignTenantRole',
  'writeTenantTuple',
  'writeOrgTenantTuple',
  'writeTenantSystemGrant',
  'grantConnectionInDirectory',
  // #2732: new, so a DO from before refuses it rather than revoking without the row.
  'revokeConnectionGrantInDirectory',
  'insertOrg',
  // #2526: the hostname and entitlement writes, each reading its row and judging its no-op in the
  // unit that writes it and its admin row. A DO from before lists none of them, so the current
  // coordinator fails closed against it; a coordinator from before calls them directly, without
  // the trailing row, and gets the bare write it always did.
  'bindHostnameInDirectory',
  'setHostnameStatus',
  'setHostnameIssuance',
  'deleteHostname',
  'grantEntitlement',
  'revokeEntitlement',
  // #2479: these names are new even where the bare method above already exists. A DO from
  // before the audit unit must refuse the name, not drop a trailing audit argument and commit.
  'putTenantStoreAndAudit',
  'putBlobStoreAndAudit',
  // #3638: a bind judged by a named environment's checkpoints in its write. New, so a DO from before
  // refuses it rather than commit the bind unjudged with the acknowledgement dropped.
  'bindScopeVersionJudged',
  // New, so a DO from before refuses it rather than activate a scope without the version it was sent.
  'activateScopeOn',
  'recordStoreDriverReleaseAndAudit',
  'beginStoreDriverRolloutAndAudit',
  'finishStoreDriverRolloutAndAudit',
  'importDumpAndAudit',
  // #3494: the paged restore's three steps.
  'stageRestorePage',
  'commitStagedRestoreAndAudit',
  'discardStagedRestore',
  'registerIdentityPoolAndAudit',
  'insertConnectionAndAudit',
  'updateConnectionSecretAndAudit',
  'revokeConnectionAndAudit',
  'selectConnectorReleaseAndAudit',
  'revokeOutsideReleaseUnlessSelected',
  'linkIdentityAndAudit',
  'unlinkIdentityAndAudit',
  'markAccessLogDrainedAndAudit',
  'pruneAccessLogAndAudit',
  'deleteShippedAccessLog',
  // K-70: the directory outbox's writes, each with its admin row in the same transaction.
  'setDirectoryLakeCapture',
  'ackDirectoryOutbox',
  'advanceDirectoryLakeBackfill',
  'advanceDirectoryLakeArchiveBackfill',
  'pruneDirectoryLakeWindow',
  'writeImpersonationAndAudit',
  'endImpersonationAndAudit',
  'setIssueStatusAndAudit',
  // D-83 (#3530 step 3): an environment named or unnamed, with its admin row in the same transaction.
  'defineEnvironmentAndAudit',
  'removeEnvironmentAndAudit',
  // #3530 step 4: an environment's own serving script recorded, with its admin row.
  'setEnvironmentServingAndAudit',
  'claimEnvironmentServe',
  // #3530 step 6: an environment given connections of its own, with its admin row.
  'setEnvironmentEffectsAndAudit',
  // D-83 (#3530): an environment's recording for an app with no pair, with its admin row.
  'setEnvironmentPeerRecordingAndAudit',
  // D-93 Q3: a connector recording an environment holds, with its admin row.
  'setEnvironmentConnectorRecordingAndAudit',
  'setEnvironmentPeerPairAndAudit',
  // D-83 (#3530): an environment's own value for a declared setting, with its admin row.
  'setEnvironmentSettingAndAudit',
  'setEnvironmentSecretAndAudit',
] as const;
export type RepliedMethod = (typeof REPLIED_METHODS)[number];

/**
 * #1713: the directory's epoch describes THIS store's history, not its data, so it never leaves in
 * a dump. A restore mints its own from the store it lands in (`importDump`).
 */
const directoryDumpWhere = (table: string): string => (table === 'lifecycle_revisions' ? `subject <> 'directory:epoch'` : '1');

/**
 * A paged copy's snapshot (#2868): `_directory_copy` names the copy, `_directory_copy_tables` lists
 * its tables (their DDL and columns as the copy found them), and `_directory_copy_rows_<ord>` holds
 * each table's rows, under neutral column names so every one pages by its own rowid. Written in one synchronous turn
 * by a copy's first page, so the copy is of one instant whatever is written while its pages are
 * read, and dropped by its last page, or by the next copy's first. Never in a dump.
 */
const COPY_GLOB = '_directory_copy*';
const COPY_TABLE = '_directory_copy';
const COPY_TABLES_TABLE = '_directory_copy_tables';
const copyRowsTable = (ord: number): string => `_directory_copy_rows_${ord}`;

/**
 * A paged restore's stage (#3494): `_directory_restore` names the restore and the next page it
 * takes, `_directory_restore_tables` lists the staged tables (each one's DDL, columns and row count
 * as the copy's pages carried them), and `_directory_restore_rows_<ord>` holds each table's rows,
 * untyped, so every cell is kept as it arrived. A copy of today's directory is far larger than one
 * RPC (32 MiB) or an isolate (128 MB), so its pages are staged one call at a time and the restore
 * then loads from here in one transaction. This store's own, never its data: no dump carries it,
 * a dump naming it is refused, and the restore's drops leave it to the load that reads it.
 */
const RESTORE_GLOB = '_directory_restore*';
const RESTORE_TABLE = '_directory_restore';
const RESTORE_TABLES_TABLE = '_directory_restore_tables';
const restoreRowsTable = (ord: number): string => `_directory_restore_rows_${ord}`;
/**
 * How long a stage holds off another restore's first page, counted from its last page. A restore
 * stages its pages back to back, seconds apart, so a stage idle this long was abandoned (its caller
 * cut off or gone), and the next restore may replace it: an operator retrying a restore that was
 * cut off waits minutes, not hours.
 */
export const RESTORE_STAGE_MAX_AGE_MS = 15 * 60_000;
/** The most staged rows a restore's load reads at a time: one batch is held, never a table. */
const RESTORE_READ_BATCH = 200;
/** The most bytes of cells one batch of staged rows holds; a single larger row is read alone. */
const RESTORE_READ_BATCH_BYTES = 8 * 1024 * 1024;
/** The refusal of a restore whose stage is not (or no longer) the one this directory holds. */
export const RESTORE_STAGE_GONE = 'this directory restore is no longer staged here: another restore replaced it, or it was discarded';
/** The refusal of a second restore while one is being staged. */
export const RESTORE_STAGE_IN_PROGRESS = 'another directory restore is being staged here; retry when it has finished or expired';
/** A restore without `overwrite` meeting a directory that holds tenants: the route's own words. */
export const RESTORE_OVERWRITE_REFUSAL =
  'the directory is not empty — a restore REPLACES it, so anything created since this copy was taken would be lost; pass overwrite=true to confirm';

/**
 * What either restore holds a dump's tables to before it touches anything (#1143, #3395, #3494):
 * names that reach SQL as identifiers and a `ddl` of one CREATE TABLE, and no table this store
 * keeps for itself. The routing read model's tables describe KV, the dual-write's describe the
 * objects, and a restore's stage is the restore's own: none is in a dump this code exported, so
 * one a dump names (in any case: SQLite's names are) is crafted. Pure validation: a refused dump
 * touches nothing.
 */
function assertLoadableDirectoryDump(tables: readonly { name: string; ddl: string; columns: readonly string[] }[]): void {
  assertReplayableDump(tables as ScopeDumpTable[], { maxColumns: DO_SQL_LIMITS.columns });
  const own = tables.find((t) => {
    const name = t.name.toLowerCase();
    return name.startsWith('route_read_model_') || isDirectoryMirrorTable(t.name) || name.startsWith(RESTORE_TABLE);
  });
  if (own) throw substratError('validation_failed', `refusing this dump: it names ${own.name}, a table no directory dump carries`);
}
/**
 * How many rows a dump page reads at a time. Small, because a batch is held whole before the byte
 * cap is asked: `vertical_versions` keeps every pushed manifest, and a few hundred of them would
 * be the isolate.
 */
const DIRECTORY_READ_BATCH = 32;

/** Where a directory dump page resumes (#2868). */
interface DirectoryDumpCursor {
  copyId: string;
  ord: number;
  /** The last snapshot rowid read from table `ord`. */
  after: number;
}

/** A row of `_directory_copy_tables` (#2868); the reference columns are #3325's, null on a copy before them. */
interface CopiedTableDef {
  ord: number;
  name: string;
  ddl: string;
  columns: string;
  reference?: DirectoryReferenceKind | null;
  horizon?: number | null;
  row_count?: number | null;
  /** Set when rows of a by-reference table were replaced while this copy was open (`markReferenceReplaced`). */
  touched?: number | null;
}

function decodeDirectoryDumpCursor(cursor: string): DirectoryDumpCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    parsed = null;
  }
  const c = parsed as Partial<DirectoryDumpCursor> | null;
  if (!c || typeof c.copyId !== 'string' || !Number.isSafeInteger(c.ord) || !Number.isSafeInteger(c.after)) {
    throw substratError('validation_failed', 'not a directory dump page cursor');
  }
  return c as DirectoryDumpCursor;
}

/**
 * How long after the write an install's reconcile is due on its tenant's alarm (K-69): past the bind,
 * provision or switch call that made it due, which writes its own receipt last, and past the wake of an
 * install somebody is using, whose own ask settles it first.
 */
const RECONCILE_DUE_AFTER_MS = 2 * 60_000;

/** The getScope gate's refusal, answered as data (#1718). */
export type ScopeAccessRefusal = { code: ErrorCode | null; message: string; reason?: string };
type ScopeGateRow = { tenant_id: string; status: string; migration_failed_version: string | null; migration_error: string | null };

/**
 * The getScope gate (control-plane.md §4.1/§4.2) over the two rows it reads, wherever they are kept: the
 * scope must be the tenant's, and both active, the tenant judged first. Null means access is allowed.
 */
export function scopeAccessRefusalOf(tenantId: string, scopeId: string, scope: ScopeGateRow | undefined, tenantStatus: string | undefined): ScopeAccessRefusal | null {
  if (!scope || scope.tenant_id !== tenantId) {
    return { code: 'not_found', message: `unknown scope for tenant: (${tenantId}, ${scopeId})` };
  }
  if (tenantStatus === undefined) {
    return { code: 'not_found', message: `scope has no tenant record: (${tenantId}, ${scopeId})`, reason: SCOPE_GATE_REASONS.unrecorded };
  }
  if (tenantStatus !== 'active') {
    return { code: 'conflict', message: `tenant not active (status: ${tenantStatus}): ${tenantId}`, reason: SCOPE_GATE_REASONS.notActive };
  }
  if (scope.status !== 'active') {
    // A scope stuck in provisioning because its migrations failed must say so. Reporting only "not active" is
    // true and useless: it sends an operator looking for a missing activation when the cause is a broken
    // migration, which is already recorded on this very row.
    if (scope.migration_failed_version) {
      return {
        code: null,
        message: `migration failed for ${scope.migration_failed_version} — scope fails closed: ${scope.migration_error ?? 'unknown error'}`,
      };
    }
    return { code: 'conflict', message: `scope not active (status: ${scope.status}): ${scopeId}`, reason: SCOPE_GATE_REASONS.notActive };
  }
  return null;
}


/** An install refused because its app's index is closed for a delete (`INSTALL_INDEX_CLOSED`), across the RPC hop. */
const closedForDelete = (err: unknown): boolean => err instanceof Error && err.message.includes(INSTALL_INDEX_CLOSED);

/** The part of a delete's lease it keeps in hand: a sixth, so 10 s of the production minute. */
const installCloseMarginMs = (leaseMs: number): number => Math.ceil(leaseMs / 6);

/** `TENANT_RETENTION_DAYS`: a whole number of days, `0` included (its reap is the tenant's own, Art. 17); the kernel's one reading of a window. */
const tenantDays = retentionWindowDays;

export class ControlPlaneDO extends DurableObject {
  private readonly sql: SqlStorage;
  /** The rows each RPC method reads and writes, as points in the scope-work dataset; none where the environment binds no dataset (`platform-object-work.ts`). */
  private readonly objectWork: PlatformObjectWork | undefined;
  /** Whose reads the access rows record, per (who, method) and window (`platform-access-pairs.ts`); none without the dataset. */
  private readonly accessPairs: AccessPairs | undefined;
  /** The directory's store as the kernel's SQL handle — the switch record's helpers (#1674). */
  private readonly kernelSql: ReturnType<typeof switchSqlOver>;
  /** Settles once the constructor's #1764 backfill check has run (awaited by the tests). */
  readonly backfillArmed: Promise<void>;

  /** After the directory commits, the pass can recover a failed handoff. */
  private async handOverTenantDueWork(tenantId: string, items: readonly TenantDueItem[]): Promise<void> {
    const env = this.env as ScopeCopyOwnerEnv & { TENANT_DUE_WORK?: DurableObjectNamespace; HOSTNAME_OWNER?: string };
    const ns = env.TENANT_DUE_WORK;
    if (!ns || items.length === 0) return;
    const { kind } = items[0]!;
    // Each caller of copies and reconciles has asked its own owner rule; a hostname's is asked here. Reaps are
    // the tenant's alarm's wherever the due-work object is bound (K-69, #3650): they have no switch any more.
    if (kind === 'hostname' && env.HOSTNAME_OWNER !== 'tenant') return;
    try {
      const owner = ns.get(ns.idFromName(tenantDueWorkName(tenantId))) as unknown as TenantDueWorkDo;
      await owner.ensure(tenantId, items);
    } catch (err) {
      console.error('directory could not arm tenant due work', { tenantId, err });
    }
  }

  private async handOverScopeCopy(tenantId: string, dueAt: number): Promise<void> {
    if (scopeCopyOwnedByTenant(this.env as ScopeCopyOwnerEnv, tenantId)) {
      await this.handOverTenantDueWork(tenantId, [{ kind: 'copies', unit: tenantId, dueAt }]);
    }
  }

  /**
   * K-69 (`RECONCILE_OWNER`): `result` once the write behind it has made an install's reconcile due on
   * its tenant's alarm, where the write happened (`wrote`). In the same RPC, as the copy handoff is:
   * a detached one can be lost once the caller's RPC ends. Switched off, `result` as it came.
   *
   * The alarm judges the install again with the reconcile's own rule, so a row armed for an install
   * that is up to date by then reads one directory row and wakes nothing. `receipt` is a write that only
   * records what a reconcile did: it arms when it leaves something owed, so a finished one arms nothing,
   * and it leaves a standing back-off alone, where every other write is new work and ends it.
   *
   * A cut-over tenant's write committed in its own object, and this copy of the row may be behind it: the
   * row then only says whose scope it is, and the alarm judges the rest.
   */
  private armingReconcile<T>(result: T | Promise<T>, scopeId: string, when: { wrote?: (result: T) => boolean; receipt?: boolean } = {}): T | Promise<T> {
    if (!reconcileOwnedByTenant(this.env as ReconcileOwnerEnv)) return result;
    const arm = async (settled: T): Promise<T> => {
      if (when.wrote && !when.wrote(settled)) return settled;
      const row = this.sql.exec<{ tenant_id: string; kind: string | null; forked_from: string | null; bound: number; open: number }>(
        `SELECT tenant_id, kind, forked_from,
                (status = 'active' AND vertical IS NOT NULL AND (vertical_version_id IS NOT NULL OR serving_ref IS NOT NULL)) AS bound,
                (provisioned_version_id IS NULL OR retirements_finished_version_id IS NOT provisioned_version_id OR bound_shapes IS NULL) AS open
           FROM scopes WHERE scope_id = ?`,
        scopeId,
      ).toArray()[0];
      // D-83 with D-89: a named environment's scope is seated from its install's contract bindings, so it is
      // armed beside them; its alarm runs the environment's own seat (`reconcileEnvironmentScope`).
      if (!row || (!isPrimaryScopeRow(row) && namedEnvironmentScopeIn(this.kernelSql, row.tenant_id, scopeId) === null)) return settled;
      if (this.scopesCutOver(row.tenant_id) || (row.bound === 1 && (!when.receipt || row.open === 1))) {
        await this.handOverTenantDueWork(row.tenant_id, [
          { kind: 'reconcile', unit: scopeId, dueAt: Date.now() + RECONCILE_DUE_AFTER_MS, ...(when.receipt ? {} : { fresh: true }) },
        ]);
      }
      return settled;
    };
    return result instanceof Promise ? result.then(arm) : arm(result);
  }

  /** `armingReconcile` for several installs (a null is none), one after the other. */
  private armingReconciles<T>(result: T | Promise<T>, scopeIds: readonly (string | null)[], when: { wrote?: (result: T) => boolean } = {}): T | Promise<T> {
    return [...new Set(scopeIds)].reduce<T | Promise<T>>((settled, id) => (id === null ? settled : this.armingReconcile(settled, id, when)), result);
  }

  /**
   * #4795, K-69 (`RECONCILE_OWNER`): `result` once the write behind it has made every active install of the tenant due. A scope's
   * gate reads the entitlements its last reconcile left in it, so a grant, and a revoke above all, is done only
   * when each has been reconciled. The caller's own delivery (`deliverEntitlements`) usually gets there first,
   * and the alarm then finds the receipt naming the new list; this is what reaches the install it did not.
   */
  private armingEntitlements<T>(result: T | Promise<T>, tenantId: string, wrote: (result: T) => boolean): T | Promise<T> {
    if (!reconcileOwnedByTenant(this.env as ReconcileOwnerEnv)) return result;
    const arm = async (settled: T): Promise<T> => {
      if (!wrote(settled)) return settled;
      const dueAt = Date.now() + RECONCILE_DUE_AFTER_MS;
      // A cut-over tenant's copy may lag its own object, so there the status is the alarm's to judge, as above.
      const installs = this.sql.exec<{ scope_id: string; kind: string | null; forked_from: string | null }>(
        "SELECT scope_id, kind, forked_from FROM scopes WHERE tenant_id = ? AND (? OR status = 'active') AND vertical IS NOT NULL",
        tenantId, this.scopesCutOver(tenantId) ? 1 : 0,
      ).toArray().filter(isPrimaryScopeRow);
      await this.handOverTenantDueWork(tenantId, installs.map((s) => ({ kind: 'reconcile', unit: s.scope_id, dueAt, fresh: true })));
      return settled;
    };
    return result instanceof Promise ? result.then(arm) : arm(result);
  }

  /** The installs a caller's live contract bindings point at: each delivers another list once the caller is retired or returns. */
  private contractTargetsOf(tenantId: string, callerScopeIds: readonly string[]): string[] {
    return callerScopeIds.flatMap((caller) =>
      this.sql.exec<{ target_scope_id: string }>(
        'SELECT DISTINCT target_scope_id FROM peer_bindings WHERE tenant_id = ? AND caller_scope_id = ? AND contracts IS NOT NULL AND invalidated = 0', tenantId, caller,
      ).toArray().map((r) => r.target_scope_id));
  }

  /**
   * D-83 with D-89: the named environments' scopes bound from what a change moves (`environmentScopesOfAppsIn`
   * for the installs a binding points at, `environmentScopesBoundFromIn` for a caller's side), armed beside the
   * installs it re-arms, so an environment never holds a contract, personal data or a person production's
   * install no longer does. Only the due work arms (K-69, `RECONCILE_OWNER`); with it off, a scope is seated
   * again at its own next seat (a define, a serve, a `scope provision`), as before.
   */
  /** Whether a named environment is bound for the contracts it derives from production: only with K-69's due work. */
  private environmentBindingsHeld(): boolean {
    return reconcileOwnedByTenant(this.env as ReconcileOwnerEnv);
  }

  private environmentsOfTargets(tenantId: string, targets: readonly (string | null)[]): string[] {
    return environmentScopesOfAppsIn(this.kernelSql, tenantId, targets);
  }

  private environmentsBoundFrom(tenantId: string, callers: readonly string[]): string[] {
    return environmentScopesBoundFromIn(this.kernelSql, tenantId, callers);
  }

  /** The same for one app in one tenant, read through any of its scopes there. */
  private environmentsOfApp(tenantId: string, vertical: string, side: 'target' | 'caller'): string[] {
    const ids = this.sql.exec<{ scope_id: string }>('SELECT scope_id FROM scopes WHERE tenant_id = ? AND vertical = ? LIMIT 1', tenantId, vertical)
      .toArray().map((r) => r.scope_id);
    return side === 'target' ? this.environmentsOfTargets(tenantId, ids) : this.environmentsBoundFrom(tenantId, ids);
  }

  private armTenantDueWork(tenantId: string, items: readonly TenantDueItem[]): void {
    this.ctx.waitUntil(this.handOverTenantDueWork(tenantId, items));
  }

  /**
   * K-69 (#3540): the hostnames still bound to scopes just archived, each due on the tenant's alarm,
   * which unbinds it. A quarter hour on, as late as the pass would have, so a forced archive that
   * unbinds them itself, or is undone at once, finds the alarm with nothing to do.
   */
  private armOrphanHostnames(tenantId: string, scopeIds: readonly string[]): void {
    if (Reflect.get(this.env as object, 'HOSTNAME_OWNER') !== 'tenant') return;
    const dueAt = Date.now() + ORPHAN_HOSTNAME_GRACE_MS;
    this.ctx.waitUntil((async () => {
      const bound: string[] = [];
      for (const scopeId of scopeIds) {
        for (const row of await this.listHostnames({ tenantId, scopeId })) bound.push(row.hostname);
      }
      await this.handOverTenantDueWork(tenantId, bound.map((unit) => ({ kind: 'hostname', unit, dueAt })));
    })().catch((err: unknown) => console.error('directory could not arm orphan hostnames', { tenantId, err })));
  }

  private autoReapAt(setting: 'SCOPE_RETENTION_DAYS' | 'TENANT_RETENTION_DAYS', at: number): number | undefined {
    const raw = Reflect.get(this.env as object, setting) as string | undefined;
    // The scope window is the kernel's one reading of it: a day at least, since its sweep takes no copy.
    const days = setting === 'SCOPE_RETENTION_DAYS' ? scopeRetentionDays(raw) : tenantDays(raw);
    if (days === undefined) return undefined;
    const dueAt = at + days * 86_400_000;
    return dueAt <= 8.64e15 ? dueAt : undefined;
  }

  /**
   * A temporary copy's removal, due on its tenant's alarm at its expiry. Armed from the write itself: the tenant
   * is the one the write named and the expiry is the one it wrote, so a directory row that did not land (or a
   * read of it that finds none) leaves the alarm armed all the same. The alarm judges the row again when it
   * wakes, and a scope that is not a copy answers `done`, so a row armed for one holds nothing. A scope with no
   * expiry arms nothing.
   */
  private armSnapshotReap(tenantId: string, scopeId: string, expiresAt: string | null): void {
    if (expiresAt === null) return;
    const dueAt = Date.parse(expiresAt);
    if (Number.isFinite(dueAt)) this.armTenantDueWork(tenantId, [{ kind: 'snapshot', unit: scopeId, dueAt }]);
  }

  /** A provision's own record says whether the scope is a temporary copy: a fork, or a preview. */
  private armProvisionedSnapshotReap(tenantId: string, scopeId: string, record: { kind: string; forkedFrom: string | null; expiresAt: string | null }): void {
    if (record.forkedFrom !== null || record.kind === 'preview') this.armSnapshotReap(tenantId, scopeId, record.expiresAt);
  }

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.objectWork = platformObjectWork(ctx, env, 'ControlPlaneDO');
    this.accessPairs = platformAccessPairs(ctx, env, 'ControlPlaneDO');
    this.sql = this.objectWork?.sql ?? ctx.storage.sql;
    this.kernelSql = switchSqlOver(this.sql);
    this.applyDirectorySchema();
    this.installRouteReadModel(routeKvWriterOf(Reflect.get(env as object, 'ROUTES')));
    this.directoryMirror = directoryMirrorFor(env, durableMirrorSender(env), {
      sql: this.sql,
      transaction: (fn) => ctx.storage.transactionSync(fn),
      quiet: () => this.routeCallDepth === 0,
      armRetry: async (at) => {
        await armAlarmNoLaterThan(ctx.storage, at);
      },
    });
    this.directoryBackfill = directoryBackfillFor(env, this.directoryMirror, this.directoryBackfillLimits());
    const backfill = this.directoryBackfill;
    this.directoryVerify = directoryVerifyFor(env, this.directoryMirror, this.directoryVerifyLimits(), backfill ? (owner) => backfill.filled(owner) : undefined);
    this.directoryCutoverStorage = { sql: this.sql, transaction: (fn) => ctx.storage.transactionSync(fn) };
    this.directoryCutover = directoryCutoverFor(env, durableCutoverSender(env), {
      ...this.directoryCutoverStorage,
      mirror: this.directoryMirror,
      verify: this.directoryVerify,
      recordAdmin: (entry) => this.recordAdmin(entry as unknown as AdminEntryInput),
      applyCarried: (write) => this.applyCarried(write),
      armRetry: async (at) => {
        await armAlarmNoLaterThan(ctx.storage, at);
      },
      // #4122: the alarm pass's rotation resumes where it stood after a restart.
      rotation: {
        get: <T>(key: string) => ctx.storage.get<T>(key),
        put: <T>(key: string, value: T) => ctx.storage.put<T>(key, value),
      },
      ...this.directoryCutoverOptions(),
    });
    this.backfillArmed = ctx.blockConcurrencyWhile(async () => {
      await this.armVersionMigrationsBackfill();
      // K-68 step 3c: the backfill's passes ride the alarm (directory-mirror-backfill.ts).
      if (this.directoryMirror?.backfillWanted() || this.directoryCutover?.wanted()) {
        const at = Date.now() + 1_000;
        await armAlarmNoLaterThan(ctx.storage, at);
      } else if (this.directoryCutover?.readsWants()) {
        // K-68 3e: the registry decides, and may hold a want nothing local knows of; one pass reads them.
        const at = Date.now() + CUTOVER_RETRY_MS;
        await armAlarmNoLaterThan(ctx.storage, at);
      }
    });
  }

  // -- K-68 step 3b: the dual-write to the split's objects (directory-mirror.ts) -----

  /** Set where `DIRECTORY_MIRROR` is on and the two object namespaces are bound; null otherwise. */
  private readonly directoryMirror: DirectoryMirror | null;

  /** Flush what the outbox holds. Called when the outermost method returns, like the route kick. */
  kickDirectoryMirror(): void {
    this.directoryMirror?.kick();
  }

  /** Drain the outbox now, for a caller (and a test) that must see the copy land. */
  async settleDirectoryMirror(): Promise<MirrorFlush | null> {
    return this.directoryMirror ? this.directoryMirror.settle() : null;
  }

  directoryMirrorStatus(): MirrorStatus | { enabled: false; stopped?: MirrorStop } {
    const stopped = this.directoryMirror?.stopped();
    if (stopped) return { enabled: false, stopped };
    return this.directoryMirror ? this.directoryMirror.status() : { enabled: false };
  }

  /**
   * Staff: stop the dual-write, its backfill and its comparison at once, or lift the stop
   * (`DirectoryMirror.stop`). Unlike turning `DIRECTORY_MIRROR` off, it does not wait for this object to be
   * rebuilt, and it holds across restarts until it is lifted, whatever the switch says. Refused while a
   * tenant is cut over or draining: the mirror carries its fallback. Audited in the same transaction, after
   * the triggers are gone, so the stop's own row is not queued.
   */
  async setDirectoryMirrorStopped(stopped: boolean, actor: string): Promise<MirrorStatus | { enabled: false; stopped?: MirrorStop } | { refused: string }> {
    const mirror = this.directoryMirror;
    if (!mirror) return { refused: 'the dual-write (DIRECTORY_MIRROR) is off in this object, so there is nothing to stop or resume' };
    const before = mirror.stopped();
    if ((before !== null) !== stopped) {
      if (stopped && cutoverLive(this.sql)) return { refused: 'a tenant is cut over or draining, and the dual-write carries its fallback; flip the tenants back first' };
      try {
        this.ctx.storage.transactionSync(() => {
          if (stopped) mirror.stop(actor);
          else mirror.resume();
          this.recordAdmin({
            id: ulid(), actor, action: 'setDirectoryMirrorStopped', tenantId: null, scopeId: null, vertical: null,
            before: { stopped: before !== null }, after: { stopped }, at: new Date().toISOString(),
          });
        });
      } catch (err) {
        mirror.readStop();
        throw err;
      }
      if (mirror.backfillWanted()) await this.armAlarmBy(Date.now() + 1_000);
    }
    return this.directoryMirrorStatus();
  }

  // -- K-68 step 3c: the backfill into the split's objects (directory-mirror-backfill.ts) -----

  /** Set where `DIRECTORY_BACKFILL` is on beside the mirror; null otherwise. */
  private readonly directoryBackfill: DirectoryBackfill | null;

  /** The backfill's page and pass budget: the production defaults, smaller in a test directory. */
  protected directoryBackfillLimits(): Partial<BackfillLimits> | undefined {
    return undefined;
  }

  /** Run backfill passes now until none is wanted or one makes no progress (staff, and tests). */
  async settleDirectoryBackfill(maxPasses?: number): Promise<MirrorBackfillPass[] | null> {
    return this.directoryMirror && this.directoryBackfill ? this.directoryMirror.settleBackfill(maxPasses, this.directoryBackfill) : null;
  }

  /** Where the backfill stands, and a page of owners (per tenant: filled or not) after `after`. */
  directoryBackfillStatus(query: { after?: string; limit?: number } = {}): (BackfillStatus & { owners: BackfillOwner[] }) | { enabled: false } {
    if (!this.directoryBackfill) return { enabled: false };
    return { ...this.directoryBackfill.status(), owners: this.directoryBackfill.owners(query) };
  }

  /**
   * K-68: the backfill of the staff team list. A page of the tenants whose objects the backfill has
   * filled, each asked to project its summary into the registry if the registry has never had it
   * (`requestSummary`): a tenant at rest since `DIRECTORY_TENANT_SUMMARY` was switched on enters the
   * list without waiting for its next write. A staff pass run once and paged by `after` (the last
   * owner of the previous page), never a schedule (K-69); an object not filled yet is not asked, since
   * asking would create it, and the backfill's own fill arms it. Each object then sends from its own
   * alarm, so the answer counts what was asked, not what arrived.
   */
  async requestTenantSummaries(query: { after?: string; limit?: number } = {}): Promise<
    | { enabled: false; reason: string }
    | { enabled: true; asked: number; outcomes: Record<DirectorySummaryRequestOutcome | 'failed', number>; unfilled: number; next: string | null }
  > {
    return this.askFilledTenantObjects(query, 'directory summary', (stub) => stub.requestSummary());
  }

  /** A page of the tenant objects the backfill filled, each asked once (`requestTenantSummaries`, `requestInstallProjections`). */
  private async askFilledTenantObjects(
    query: { after?: string; limit?: number },
    what: string,
    ask: (stub: DurableObjectStub<TenantDirectoryDO>) => Promise<{ outcome: DirectorySummaryRequestOutcome }>,
  ): Promise<
    | { enabled: false; reason: string }
    | { enabled: true; asked: number; outcomes: Record<DirectorySummaryRequestOutcome | 'failed', number>; unfilled: number; next: string | null }
  > {
    if (!this.directoryBackfill) return { enabled: false, reason: 'the directory backfill is off, so no tenant object is known to be filled' };
    const tenants = Reflect.get(this.env as object, 'TENANT_DIRECTORY') as DurableObjectNamespace<TenantDirectoryDO> | undefined;
    if (!tenants || typeof Reflect.get(tenants, 'idFromName') !== 'function') return { enabled: false, reason: 'the split’s tenant objects are not bound' };
    const page = this.directoryBackfill.owners({ ...(query.after ? { after: query.after } : {}), limit: Math.min(query.limit ?? 50, 100) });
    const prefix = tenantOwnerOf('');
    const outcomes: Record<DirectorySummaryRequestOutcome | 'failed', number> = { off: 0, 'not-projecting': 0, projected: 0, due: 0, failed: 0 };
    let asked = 0;
    let unfilled = 0;
    const owed = page.filter((o) => o.owner.startsWith(prefix) && (o.filledAt !== null || (unfilled++, false)));
    // A few at a time: each is one RPC to another object, and the page is bounded above.
    for (let i = 0; i < owed.length; i += 10) {
      await Promise.all(owed.slice(i, i + 10).map(async ({ owner }) => {
        asked++;
        try {
          const { outcome } = await ask(tenantDirectoryStub(tenants, owner.slice(prefix.length), 'global'));
          outcomes[outcome]++;
        } catch (err) {
          console.error(`${what} backfill: a tenant object could not be asked`, owner, err);
          outcomes.failed++;
        }
      }));
    }
    return { enabled: true, asked, outcomes, unfilled, next: page.length > 0 ? page[page.length - 1]!.owner : null };
  }

  // -- K-68 step 3d: the comparison of the directory with the split's objects (directory-mirror-verify.ts) --

  /** Set where `DIRECTORY_VERIFY` is on beside the mirror; null otherwise. */
  private readonly directoryVerify: DirectoryVerify | null;

  /** The comparison's page and pass budget and its interval: the production defaults, smaller in a test directory. */
  protected directoryVerifyLimits(): Partial<VerifyLimits> | undefined {
    return undefined;
  }

  /** Run comparison passes now until the run is done or one makes no progress (staff, and tests). */
  async settleDirectoryVerify(maxPasses?: number): Promise<MirrorBackfillPass[] | null> {
    return this.directoryMirror && this.directoryVerify ? this.directoryMirror.settleBackfill(maxPasses, this.directoryVerify) : null;
  }

  /** The last comparison, per run and per owner: a page after `after`, or the one `owner` names. */
  directoryVerifyStatus(query: { after?: string; owner?: string; limit?: number } = {}): (VerifyStatus & { owners: VerifyOwner[] }) | { enabled: false } {
    if (!this.directoryVerify) return { enabled: false };
    return { ...this.directoryVerify.status(), owners: this.directoryVerify.owners(query) };
  }

  // -- K-68 step 3e: reads cut over per tenant, writes first to its object (directory-cutover.ts) --

  /** Set where `DIRECTORY_CUTOVER` is on, or a tenant is not off yet; null otherwise. */
  private readonly directoryCutover: DirectoryCutover | null;
  /** The cut-over's storage and transaction, which the registry's rewind fences in when no cut-over is built (#4126). */
  private readonly directoryCutoverStorage: { sql: SqlStorage; transaction: <T>(fn: () => T) => T };

  /** The cut-over's comparison age limit: the production default, other in a test directory. */
  protected directoryCutoverOptions(): { verifyMaxAgeMs?: number } {
    return {};
  }

  /**
   * Flip a tenant's directory reads (and first writes) of the cut-over tables to its own object, or
   * back. On is gated in code (`DirectoryCutover.refusal`): the dual-write on, the tenant's last
   * comparison clean, nothing in flight. Off drains every write the object made first into this
   * directory before reads return here. Staff only (the worker's route). With
   * `DIRECTORY_CUTOVER_AUTHORITY=registry` the flip is asked of the registry first and adopted here,
   * its refusal settled back in the registry (`DirectoryCutover.cutOver`).
   */
  async cutOverTenantDirectory(tenantId: string, to: 'on' | 'off', actor: string): Promise<{ row: CutoverRow } | { refused: string }> {
    if (!this.directoryCutover) return { refused: 'the directory cut-over is off (DIRECTORY_CUTOVER), or the split’s objects are not bound' };
    try {
      return { row: await this.directoryCutover.cutOver(tenantId, to, actor) };
    } catch (err) {
      // A refusal crosses the hop as data: a throw would reach the worker without its code.
      if ((err as { code?: unknown })?.code === 'conflict') return { refused: (err as Error).message };
      throw err;
    }
  }

  /** Where each tenant's flag stands: a page after `after`, or the one `tenantId` names. */
  directoryCutoverStatus(query: { tenantId?: string; after?: string; limit?: number } = {}): CutoverStatus | { enabled: false } {
    return this.directoryCutover ? this.directoryCutover.status(query) : { enabled: false };
  }

  /** Staff can read whether a flip on currently passes the gate without attempting it. */
  async directoryCutoverPreflight(tenantId: string): Promise<CutoverPreflight> {
    if (!this.directoryCutover) {
      return { tenantId, status: 'blocked', reason: 'the directory cut-over is off (DIRECTORY_CUTOVER), or the split’s objects are not bound', notMirrored: NOT_MIRRORED };
    }
    return this.directoryCutover.preflight(tenantId);
  }

  /** The alarm's cut-over pass, now (staff, and tests): drains, flips off it can complete, registry records. */
  async settleDirectoryCutover(): Promise<CutoverStatus | { enabled: false }> {
    if (!this.directoryCutover) return { enabled: false };
    await this.directoryCutover.retry();
    return this.directoryCutover.status();
  }

  /**
   * Whether the registry's record of each tenant's flag agrees with this directory's, which is the one
   * acted on in 3e (`directory-cutover.ts`, `cutoverParityOf`): a page of tenants in id order after
   * `after`, the drift among them, and where the next page starts. Staff only, and only when asked: it
   * runs on no alarm, writes nothing on either side, and changes no dispatch, so a disagreement is
   * reported here and nowhere acted on. Works whatever `DIRECTORY_CUTOVER` says, since a flag flipped
   * off stays on record; refused only where the registry is not bound.
   */
  async directoryCutoverParity(query: { after?: string; limit?: number } = {}): Promise<CutoverParityPage | { enabled: false; reason: string }> {
    const registry = Reflect.get(this.env as object, 'DIRECTORY_REGISTRY') as DurableObjectNamespace<DirectoryRegistryDO> | undefined;
    if (!registry || typeof Reflect.get(registry, 'idFromName') !== 'function') return { enabled: false, reason: 'DIRECTORY_REGISTRY is not bound' };
    const limit = Math.max(1, Math.min(Math.trunc(query.limit ?? 100) || 100, PARITY_PAGE_MAX));
    const after = query.after ?? '';
    const flags = cutoverFlagsPage(this.sql, after, limit);
    // The same range on both sides: up to this page's last flag, or to the end when the page is the last.
    const upTo = flags.length === limit ? flags.at(-1)!.tenantId : null;
    const { records, truncated } = await registryStub(registry).tenantCutoversIn({ after, upTo, limit });
    if (truncated) {
      // The registry holds more in the range than one read carries: the page ends at its last record, so
      // no flag past it is judged against a record not read.
      const boundary = records.at(-1)!.tenantId;
      return cutoverParityPage(flags.filter((f) => f.tenantId <= boundary), records, boundary, true);
    }
    return cutoverParityPage(flags, records, upTo, false);
  }

  /**
   * One tenant's standing in the parity above (`tenantCutoverParityOf`): the directory's flag and the
   * registry's record side by side, and whether they agree, the record is still on its way, neither side
   * holds anything, or they drift. A page lists drift only, so this is the read that tells a tenant in
   * parity from one with no evidence. `coverage` says whether the tenant's rows of the tables its flag
   * froze in were compared by its last finished comparison (3d), from that comparison's own receipt: the
   * flags can agree while a frozen table was never read. Reads only, on both sides, and only when asked;
   * refused only where the registry is not bound, as the page is.
   */
  async directoryTenantCutoverParity(tenantId: string): Promise<TenantCutoverParity | { enabled: false; reason: string }> {
    const registry = Reflect.get(this.env as object, 'DIRECTORY_REGISTRY') as DurableObjectNamespace<DirectoryRegistryDO> | undefined;
    if (!registry || typeof Reflect.get(registry, 'idFromName') !== 'function') return { enabled: false, reason: 'DIRECTORY_REGISTRY is not bound' };
    const known = this.sql.exec('SELECT 1 FROM tenants WHERE tenant_id = ?', tenantId).toArray().length > 0;
    const flag = cutoverFlagIn(this.sql, tenantId);
    const record = await registryStub(registry).tenantCutover(tenantId);
    // The data behind the flags: the frozen tables against the tenant's last comparison, from its receipt.
    const coverage = flag ? cutoverCoverageOf(flag.tables, this.directoryVerify?.receiptOf(tenantOwnerOf(tenantId)) ?? null) : null;
    return tenantCutoverParityOf(tenantId, known, flag, record, coverage);
  }

  // -- D-78: point-in-time restore of a directory object ----------------------------

  /**
   * The object a staff door names: `registry`, or a tenant's id (its object, addressed `global` as the
   * split's other paths address it). Null with the reason where the split's objects are not bound or the
   * tenant is not one this directory knows.
   */
  private directoryObjectOf(target: string):
    | {
        stub: {
          bookmarks(at?: string): Promise<DirectoryObjectBookmarks & { forTime?: DirectoryObjectBookmarkForTime }>;
          rewind(input: DirectoryObjectRewindInput, session?: string, appliedSeq?: number): Promise<DirectoryObjectRewound>;
          rewindState(): Promise<{ session: string; rewinding?: boolean; rewound?: boolean }>;
          exports: TenantDirectoryDO['exports'];
          restoreExport: TenantDirectoryDO['restoreExport'];
          installProjectionStatus(): Promise<InstallProjectionState | null>;
          reprojectInstalls(apps: readonly string[], notSession?: string): Promise<{ outcome: DirectorySummaryRequestOutcome | 'restarting' }>;
        };
        tenantId: string | null;
      }
    | { refused: string } {
    const registry = Reflect.get(this.env as object, 'DIRECTORY_REGISTRY') as DurableObjectNamespace<DirectoryRegistryDO> | undefined;
    const tenants = Reflect.get(this.env as object, 'TENANT_DIRECTORY') as DurableObjectNamespace<TenantDirectoryDO> | undefined;
    if (!registry || !tenants || typeof Reflect.get(registry, 'idFromName') !== 'function' || typeof Reflect.get(tenants, 'idFromName') !== 'function') {
      return { refused: 'the split’s directory objects are not bound' };
    }
    if (target === 'registry') return { stub: registryStub(registry) as never, tenantId: null };
    if (this.sql.exec('SELECT 1 FROM tenants WHERE tenant_id = ?', target).toArray().length === 0) return { refused: `unknown tenant ${target}` };
    return { stub: tenantDirectoryStub(tenants, target, 'global') as never, tenantId: target };
  }

  /**
   * Staff: the bookmarks a directory object recorded before its schema changes, and its storage's now. With
   * `at`, also the bookmark Cloudflare gives for that time and the recorded ones it sorts before, so a time
   * can be looked at before a rewind names it. Reads only.
   */
  async directoryObjectBookmarks(target: string, at?: string): Promise<(DirectoryObjectBookmarks & { forTime?: DirectoryObjectBookmarkForTime }) | { refused: string }> {
    const object = this.directoryObjectOf(target);
    if ('refused' in object) return object;
    try {
      return await object.stub.bookmarks(at);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes(DIRECTORY_OBJECT_REWIND_REFUSED)) return { refused: message.slice(message.indexOf(DIRECTORY_OBJECT_REWIND_REFUSED) + DIRECTORY_OBJECT_REWIND_REFUSED.length) };
      throw err;
    }
  }

  /**
   * Staff: restore a directory object's whole storage to a point in time (D-78), on `rewindScope`'s rule
   * (K-33). Audited FIRST, in this directory's admin log: a destructive rewind that fails half-way must
   * still be on the record, so the row names the intent and the answer names the outcome. Without
   * `force`, the target must be a bookmark the object recorded within 24 hours, and a tenant whose
   * cut-over flag is not `off` is refused: its object holds writes the directory may not, and a rewind
   * loses them. A refusal crosses the hop as data, as the cut-over's does.
   */
  async rewindDirectoryObject(
    target: string,
    input: DirectoryObjectRewindInput,
    actor: string,
  ): Promise<(DirectoryObjectRewound & { installs?: InstallReprojection; owedLost?: number; refill: DirectoryRefill }) | { refused: string }> {
    const object = this.directoryObjectOf(target);
    if ('refused' in object) return object;
    // Known before anything runs: no audit row and no forgotten comparison for a rewind that cannot happen.
    if (input.at !== undefined) return { refused: DIRECTORY_OBJECT_REWIND_TIME_HELD };
    if (object.tenantId !== null && !input.force) {
      const flag = cutoverFlagIn(this.sql, object.tenantId);
      if (flag && flag.state !== 'off') {
        return { refused: `tenant ${object.tenantId} is cut over (${flag.state}): its object holds writes a rewind would lose; force if that loss is intended` };
      }
    }
    if (object.tenantId !== null) {
      const refused = await this.registerCopyInstalls(object.tenantId, 'rewind');
      if (refused) return refused;
    }
    this.recordAdmin({
      id: ulid(), actor, action: 'rewindDirectoryObject', tenantId: object.tenantId, scopeId: null, vertical: null, before: null,
      after: { object: object.tenantId === null ? 'registry' : 'tenant', bookmark: input.bookmark ?? null, at: input.at ?? null, force: input.force ?? false },
      at: new Date().toISOString(),
    });
    // What the last comparison saw is not what the object will hold.
    const owner = object.tenantId === null ? REGISTRY_OWNER : tenantOwnerOf(object.tenantId);
    this.directoryVerify?.forget(owner);
    try {
      // K-68 step 3e, the registry deciding: its wants go back with it, so the cut-over is fenced BEFORE the
      // registry can schedule the restore, and reconciles with the registry's view once it has landed.
      if (object.tenantId === null) {
        const rewound = await rewindRegistryFenced(object.stub, this.directoryCutover, input, this.directoryCutoverStorage);
        return { ...rewound, refill: await this.refill(owner) };
      }
      // K-68 step 3f, part B: the apps the object had sent, read before its record of them goes back.
      const sent = await this.installAppsSent(object.stub);
      const rewound = await this.rewindTenantObject(object.tenantId, object.stub, input, () => this.directoryObjectOf(object.tenantId!));
      if ('refused' in rewound) return rewound;
      const refill = await this.refill(owner);
      return { ...rewound, refill, installs: await this.reprojectInstalls(() => this.tenantObjectStub(object.tenantId!), sent, rewound.session) };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes(DIRECTORY_OBJECT_REWIND_REFUSED)) return { refused: message.slice(message.indexOf(DIRECTORY_OBJECT_REWIND_REFUSED) + DIRECTORY_OBJECT_REWIND_REFUSED.length) };
      throw err;
    }
  }

  /**
   * Rewind a tenant's object. One that is cut over (its flag not `off`) numbers the writes this directory
   * applies, and a rewind takes its ledger back to the point, below what was applied; the drain skips every
   * entry at or below that. So its first writes are held while the rewind is asked (`holdForRewind`), the
   * object is told the applied mark, and the number its ledger had reached is what its next writes are
   * numbered above (`raiseOwedFloor`). The rewound instance refuses any first write until it restarts.
   * The writes it owed and this directory had not applied are lost unless the point holds them: the
   * answer counts them (`owedLost`). A tenant that is not cut over is rewound as it always was.
   *
   * A reply lost after the object armed leaves no floor, so the floor cannot be what keeps a write from
   * being skipped. What does: a drain answer read before the hold ended and applied after it is dropped
   * (`DirectoryCutover.drain`); the armed instance answers no owed read; and the rewind is addressed to
   * the instance read before it, so a late one cannot arm the restarted object. With the reply lost, the
   * hold stays until the object is past the call, restarted or done with it (`rewindSettled`), so no drain
   * after the release reads an instance that can still arm, and the refill is asked unless the object says
   * it never armed. The owed writes the point lacks are lost then too, uncounted.
   */
  private async rewindTenantObject(
    tenantId: string,
    stub: {
      rewind(input: DirectoryObjectRewindInput, session?: string, appliedSeq?: number): Promise<DirectoryObjectRewound>;
      rewindState(): Promise<{ session: string; rewinding?: boolean }>;
    },
    input: DirectoryObjectRewindInput,
    fresh: () => { stub: { rewindState(): Promise<{ session: string; rewinding?: boolean; rewound?: boolean }> } } | { refused: string },
  ): Promise<(DirectoryObjectRewound & { owedLost?: number }) | { refused: string }> {
    const cutover = this.directoryCutover;
    const cut = cutover && (cutoverFlagIn(this.sql, tenantId)?.state ?? 'off') !== 'off' ? cutover : null;
    if (!cut) return stub.rewind(input);
    const release = await cut.holdForRewind(tenantId);
    if (!release) return { refused: `tenant ${tenantId} has first writes still running in its object; try again` };
    try {
      // Read once the writes are held. A drain may still apply past it, but only an answer the object gave
      // before it armed, and before any write the restored object numbers: one applied later is dropped.
      const applied = cutoverFlagIn(this.sql, tenantId)?.appliedSeq ?? 0;
      const { session } = await stub.rewindState();
      let rewound: DirectoryObjectRewound;
      try {
        rewound = await stub.rewind(input, session, applied);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // The object may have armed and restarted to the point: the refill an answered rewind asks is asked
        // here too, which costs a resend where it had not.
        if (!message.includes(DIRECTORY_OBJECT_REWIND_REFUSED) && (await this.rewindSettled(tenantId, session, fresh)) !== 'not armed') {
          await this.refill(tenantOwnerOf(tenantId)).catch(() => undefined);
        }
        throw err;
      }
      if (!rewound.ledger) return rewound;
      cut.raiseOwedFloor(tenantId, rewound.ledger.seq);
      if (rewound.ledger.unapplied > 0) {
        console.error(JSON.stringify({ directoryObjectRewind: tenantId, owedLost: rewound.ledger.unapplied, appliedSeq: applied, ledgerSeq: rewound.ledger.seq }));
      }
      return { ...rewound, owedLost: rewound.ledger.unapplied };
    } finally {
      release();
    }
  }

  /**
   * After a rewind's reply was lost: wait until the object asked (`session`) is past the call, restarted
   * or no longer running it, so no drain after the hold reads an instance that may still arm. An armed
   * one answers no owed read. Answers `not armed` only where that instance says so; a restart reads as
   * `armed`, an eviction being the one other cause. Gives up after `REWIND_SETTLE_WAIT_MS`, logged: the
   * object was unreachable.
   */
  private async rewindSettled(
    tenantId: string,
    session: string,
    fresh: () => { stub: { rewindState(): Promise<{ session: string; rewinding?: boolean; rewound?: boolean }> } } | { refused: string },
  ): Promise<'armed' | 'not armed' | 'unknown'> {
    const until = Date.now() + REWIND_SETTLE_WAIT_MS;
    while (Date.now() < until) {
      const object = fresh();
      const state = 'refused' in object ? null : await object.stub.rewindState().catch(() => null);
      if (state && state.session !== session) return 'armed';
      if (state && state.rewinding !== true) return state.rewound === true ? 'armed' : 'not armed';
      await new Promise((r) => setTimeout(r, 25));
    }
    console.error(JSON.stringify({ directoryObjectRewind: tenantId, unsettled: session, waitedMs: REWIND_SETTLE_WAIT_MS }));
    return 'unknown';
  }

  /**
   * K-68 step 3f, part B: the apps a tenant object had sent to their install indexes, read before a rewind
   * or a restore takes its record of them back. Empty where the projection was never on or the object
   * cannot answer; the comparison then shows what is left behind.
   */
  private async installAppsSent(stub: InstallProjectingStub): Promise<string[]> {
    try {
      return ((await stub.installProjectionStatus())?.apps ?? []).map((a) => a.vertical);
    } catch (err) {
      console.error('install index: the apps a tenant object sent could not be read before its rewind', err);
      return [];
    }
  }

  /**
   * K-68 step 3f, part B: ask a rewound or restored tenant object to send every app again
   * (`reprojectInstalls`). After a rewind the restore lands on the object's restart, so the call is
   * repeated while the instance that answered the rewind (`notSession`) still runs, or the call fails
   * across the restart, a few times a second apart, each time through a new stub (`stubOf`): one that
   * has thrown may be broken for good. One still not taken is answered as such, for staff to
   * repeat (`POST /api/directory-split/install-index/reproject/:tenantId`).
   */
  private async reprojectInstalls(stubOf: () => InstallProjectingStub, apps: string[], notSession?: string): Promise<InstallReprojection> {
    // A deployment that does not project, for an object that never sent: nothing to ask, nothing to wait for.
    if (apps.length === 0 && !installProjectionConfigOf(this.env)) return { outcome: 'off', apps };
    let last: InstallReprojection = { outcome: 'restarting', apps };
    for (let attempt = 0; attempt < INSTALL_REPROJECT_ATTEMPTS; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, this.installReprojectGapMs()));
      try {
        const { outcome } = await stubOf().reprojectInstalls(apps, notSession);
        last = { outcome, apps };
        if (outcome !== 'restarting') return last;
      } catch (err) {
        last = { outcome: 'failed', apps, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) };
      }
    }
    return last;
  }

  /**
   * K-68 step 3f: the install index's ask about one tenant's overdue intents (`IntentSettleAsk`). Which of
   * `scopeIds` are not rows of app `vertical` where the tenant's rows are true: its object once its scopes
   * are cut over, this copy before (`getScopeRecord`), never the object's mirror of this copy, which can be
   * any time behind. The index settles those; for the rest the tenant object is asked once to send the app
   * again, whose rows settle them by their presence. A read that fails throws, and the index asks again.
   */
  async installIntentTruth(tenantId: string, vertical: string, scopeIds: readonly string[]): Promise<IntentTruth> {
    const asked = scopeIds.slice(0, 100);
    const absent: string[] = [];
    for (const scopeId of asked) {
      const row = await this.getScopeRecord(tenantId, scopeId);
      if (!row || row.vertical !== vertical) absent.push(scopeId);
    }
    if (absent.length === asked.length) return { absent, outcome: 'settled' };
    try {
      return { absent, outcome: (await this.tenantObjectStub(tenantId).reprojectInstalls([vertical])).outcome };
    } catch (err) {
      return { absent, outcome: `failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}` };
    }
  }

  /**
   * K-68 step 3f, the second condition: before the object of a tenant not cut over is rewound or restored,
   * every install this copy holds for it (not reaped) is registered in its app's index, since the object's
   * resend afterwards can lack installs the copy holds, which no write registered. The intents settle as any
   * does: by the rows' presence once the object is level again, or by the copy's answer that one has left.
   * With intents off, or for a tenant cut over (its object is its truth), nothing is registered. An index
   * that cannot be reached refuses the rewind or restore, before it is audited or asked.
   */
  private async registerCopyInstalls(tenantId: string, what: string): Promise<{ refused: string } | null> {
    if (!installIntentsOn(this.env) || this.scopesCutOver(tenantId)) return null;
    const byApp = new Map<string, InstallIntent[]>();
    for (const r of this.sql.exec(
      `SELECT scope_id, vertical FROM scopes WHERE tenant_id = ? AND vertical IS NOT NULL AND status <> 'reaped' ORDER BY vertical, scope_id`, tenantId,
    ).toArray() as { scope_id: string; vertical: string }[]) {
      (byApp.get(r.vertical) ?? byApp.set(r.vertical, []).get(r.vertical)!).push({ intentId: ulid(), tenantId, scopeId: r.scope_id, vertical: r.vertical });
    }
    const ns = appInstallIndexNamespaceOf(this.env);
    for (const [vertical, intents] of byApp) {
      try {
        if (!ns) throw new Error(`${DIRECTORY_INSTALL_INTENTS_SWITCH} is on and no install index is bound`);
        await appInstallIndexStub(ns, vertical).registerInstallIntents(intents);
      } catch (err) {
        if (closedForDelete(err)) {
          return { refused: `app '${vertical}' is being deleted, so tenant ${tenantId}'s object was not ${what === 'rewind' ? 'rewound' : 'restored'} and nothing was written. Try again in a minute.` };
        }
        console.error(`install index: the installs of '${vertical}' could not be registered before a ${what}, which was refused`, err);
        return { refused: `the install index of app '${vertical}' could not be reached, so tenant ${tenantId}'s object was not ${what === 'rewind' ? 'rewound' : 'restored'} and nothing was written. Try again.` };
      }
    }
    return null;
  }

  /** A new stub of one tenant's directory object: never one held across its restart. */
  private tenantObjectStub(tenantId: string): InstallProjectingStub {
    const tenants = Reflect.get(this.env as object, 'TENANT_DIRECTORY') as DurableObjectNamespace<TenantDirectoryDO>;
    return tenantDirectoryStub(tenants, tenantId, 'global') as unknown as InstallProjectingStub;
  }

  /** The wait between two asks of a restarting object: a second, shorter in a test directory. */
  protected installReprojectGapMs(): number {
    return 1_000;
  }

  /**
   * Staff: K-68 step 3f, part B: ask one tenant's object to send every app it knows of again, and each
   * of `apps` (one it may have sent and no longer knows of, as the comparison shows it), empty where it
   * holds none. For a rewind or a restore whose own ask was not taken.
   */
  async reprojectTenantInstalls(tenantId: string, apps: string[] = []): Promise<InstallReprojection | { refused: string }> {
    const object = this.tenantObjectOf(tenantId);
    if ('refused' in object) return object;
    return this.reprojectInstalls(() => this.tenantObjectStub(tenantId), [...new Set([...apps, ...(await this.installAppsSent(object.stub))])]);
  }

  /** Staff: a tenant's exports in the account, newest first (D-78). Reads only. */
  async directoryObjectExports(tenantId: string): Promise<{ exports: string[] } | { refused: string }> {
    const object = this.tenantObjectOf(tenantId);
    return 'refused' in object ? object : { exports: await object.stub.exports(tenantOwnerOf(tenantId), 'global', tenantId) };
  }

  /**
   * Staff: load one of a tenant's exports into its directory object (D-78, `directory-object-restore.ts`).
   * Audited FIRST, as a rewind is. A tenant whose cut-over flag is not `off` is refused with or without
   * `force`: its object numbers the writes this directory applies, and a restore would lose the ones still
   * owed. Its last comparison is forgotten before the object is asked and again after, so no flip rests
   * on what the object held before. A refusal crosses the hop as data.
   */
  async restoreDirectoryObject(
    tenantId: string,
    input: DirectoryObjectRestoreInput,
    actor: string,
  ): Promise<(DirectoryObjectRestored & { installs?: InstallReprojection; refill: DirectoryRefill }) | { refused: string }> {
    const object = this.tenantObjectOf(tenantId);
    if ('refused' in object) return object;
    const flag = cutoverFlagIn(this.sql, tenantId);
    if (flag && flag.state !== 'off') return { refused: `tenant ${tenantId} is cut over (${flag.state}): flip it off first` };
    const refused = await this.registerCopyInstalls(tenantId, 'restore');
    if (refused) return refused;
    const owner = tenantOwnerOf(tenantId);
    this.directoryVerify?.forget(owner);
    this.recordAdmin({
      id: ulid(), actor, action: 'restoreDirectoryObject', tenantId, scopeId: null, vertical: null, before: null,
      after: { object: 'tenant', key: input.key, force: input.force ?? false }, at: new Date().toISOString(),
    });
    try {
      const sent = await this.installAppsSent(object.stub);
      const restored = await object.stub.restoreExport(owner, 'global', tenantId, { ...input, owedAbove: flag?.appliedSeq ?? 0, erased: erasedSubjectsIn(this.sql, tenantId) });
      // K-68 step 3f, part B: the restore replaced the object's rows in place; every app it held is sent again.
      const installs = await this.reprojectInstalls(() => this.tenantObjectStub(tenantId), sent);
      this.directoryVerify?.forget(owner);
      // The answer says whether anything will send the rows written since the export: only the backfill does.
      return { ...restored, installs, refill: await this.refill(owner) };
    } catch (err) {
      this.directoryVerify?.forget(owner);
      await this.refill(owner);
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes(DIRECTORY_OBJECT_RESTORE_REFUSED)) return { refused: message.slice(message.indexOf(DIRECTORY_OBJECT_RESTORE_REFUSED) + DIRECTORY_OBJECT_RESTORE_REFUSED.length) };
      throw err;
    }
  }

  /**
   * Have a restored or rewound object filled again, by the alarm's pass: nothing else may run one for hours.
   * Not at once, since a rewound object restarts just after it answers, and would lose a page it took before.
   * Only the backfill refills, and the answer says whether it will: not where it is not attached
   * (`DIRECTORY_BACKFILL` or `DIRECTORY_MIRROR` off), nor while staff have stopped the mirror, when the fill
   * is recorded but no pass runs until the mirror is resumed.
   */
  private async refill(owner: string): Promise<DirectoryRefill> {
    const backfill = this.directoryBackfill;
    if (!backfill) return { asked: false, why: 'the backfill is off (DIRECTORY_BACKFILL beside DIRECTORY_MIRROR): nothing sends again what the directory wrote after this point; switch it on and do this again' };
    const tables = [...backfill.fillAgain(owner)];
    if (tables.length === 0) return { asked: false, why: 'DIRECTORY_BACKFILL names no table the mirror copies: nothing is sent again' };
    const stop = this.directoryMirror?.stopped();
    if (stop) {
      return { asked: false, why: `the mirror is stopped (by ${stop.by} at ${stop.at}): the refill is recorded and runs only once staff resume it with POST /api/directory-split/mirror {"to": "resume"}` };
    }
    if (this.directoryMirror?.backfillWanted()) await this.armAlarmBy(Date.now() + 1_000);
    return { asked: true, tables };
  }

  private async armAlarmBy(at: number): Promise<void> {
    await armAlarmNoLaterThan(this.ctx.storage, at);
  }

  /** The object a restore names: a tenant's. The registry holds every tenant's keys, and its recovery is a rewind. */
  private tenantObjectOf(tenantId: string): ReturnType<ControlPlaneDO['directoryObjectOf']> {
    return tenantId === 'registry' ? { refused: 'an export restores a tenant’s object; the registry is rewound' } : this.directoryObjectOf(tenantId);
  }

  // -- the routing read model (#3395) -------------------------------------------

  /** Set where a `ROUTES` KV namespace is bound; null otherwise, and the read model is off. */
  private routePublisher: RouteReadModelPublisher | null = null;
  /** #3494: the restore stage's cleanup in flight, which every stage door awaits (`dropRestoreStage`). */
  private restoreCleanup: Promise<void> = Promise.resolve();
  private routeFlushing: Promise<void> | null = null;
  private routeFlushAgain = false;
  /**
   * How many calls are still in their directory work (see `ROUTE_KICK_EXEMPT`). A flush computes
   * entries synchronously from the directory, so it only starts, and only reads a group of keys,
   * while this is 0. Otherwise it could read a transaction before it commits and publish a snapshot
   * of a write that later rolls back.
   */
  routeCallDepth = 0;

  /**
   * K-68 step 3f: a route this directory's copy holds no active name for, read where its cut-over tenant's
   * rows are, so the read model keeps a route whose tenant's copy was dropped rather than unpublish it.
   * The tenant is the one this copy routes the name to (an owed bind), else the registry's live claim on
   * it. `undefined` when no tenant is cut over, or the name's tenant is not: the copy's answer stands.
   */
  private async routeSourceElsewhere(hostname: string): Promise<RouteSourceRead | undefined> {
    if (!this.directoryCutover?.anyCutOver()) return undefined;
    const tenantId = hostnameTenantIn(this.sql, hostname) ?? (await durableRegistryReads(this.env)?.hostnameClaim(hostname))?.tenantId ?? null;
    if (tenantId === null || !this.hostnamesCutOver(tenantId)) return undefined;
    const sources = durableMirrorSender(this.env)?.routeSources;
    if (!sources) return undefined;
    return (await sources(tenantOwnerOf(tenantId), [hostname]))[0];
  }

  /**
   * On where a KV namespace is bound, off (triggers dropped, outbox emptied) where none is. A
   * directory that had no triggers before marks every key dirty, so switching on IS the backfill;
   * `publishRouteReadModel` is the operator's handle on the same thing.
   */
  private installRouteReadModel(kv: RouteKvWriter | null): void {
    if (!kv) {
      uninstallRouteReadModel(this.sql);
      return;
    }
    const publisher = new RouteReadModelPublisher(this.sql, kv, (hostname) => this.routeSourceElsewhere(hostname), {
      // K-68 step 3f: the peer re-evaluation reads each changed app's install index too, beside the copy.
      ...(installIndexWalksOn(this.env) ? { installTenants: (vertical: string) => this.installTenantsOfIndex(vertical) } : {}),
    });
    this.ctx.storage.transactionSync(() => {
      if (publisher.install()) publisher.markAll();
      // K-63: peer answers KV holds from before the people binding was the only way are computed again, once.
      publisher.applyPeopleMasterPosition();
    });
    this.routePublisher = publisher;
    // The ledger must describe THIS namespace before anything is published against it. Checked in the
    // background, so no directory call waits on a KV read; publishing waits for it instead.
    this.routeLedgerVerified = false;
    this.routeLedgerCheck = (async () => {
      try {
        await publisher.verifyNamespace();
        this.routeLedgerVerified = true;
        this.kickRouteReadModel();
      } catch (err) {
        console.error('route read model: the namespace check failed, retrying from the alarm', err);
        this.routeRetryAfter = Date.now() + ROUTE_PUBLISH_RETRY_MS;
        await this.armRouteReadModelRetry().catch(() => undefined);
      }
    })();
  }

  /** One app's tenants as its install index holds them, for the peer re-evaluation; throws where none is bound. */
  private async installTenantsOfIndex(vertical: string): Promise<string[]> {
    const ns = appInstallIndexNamespaceOf(this.env);
    if (!ns) throw new Error(`${DIRECTORY_INSTALL_INDEX_WALKS_SWITCH} is on and no install index is bound`);
    return appInstallIndexStub(ns, vertical).installTenants();
  }

  /** The ledger has been checked against the bound namespace (`verifyNamespace`). */
  private routeLedgerVerified = false;
  /** That check, for a caller that must see publishing settle (`settleRouteReadModel`). */
  private routeLedgerCheck: Promise<void> = Promise.resolve();
  /** After a failed publish, nothing publishes before this time but the alarm (`ROUTE_PUBLISH_RETRY_MS`). */
  private routeRetryAfter = 0;

  /** The alarm's half of the retry: check the namespace again if that failed, then publish. */
  private async retryRouteReadModel(): Promise<void> {
    const publisher = this.routePublisher;
    if (!publisher) return;
    this.routeRetryAfter = 0;
    if (!this.routeLedgerVerified) {
      try {
        await publisher.verifyNamespace();
        this.routeLedgerVerified = true;
      } catch (err) {
        console.error('route read model: the namespace check failed again', err);
        this.routeRetryAfter = Date.now() + ROUTE_PUBLISH_RETRY_MS;
        await this.armRouteReadModelRetry().catch(() => undefined);
        return;
      }
    }
    this.kickRouteReadModel();
  }

  /** The flush may read the directory: none of this object's methods is running. */
  private readonly routeQuiet = (): boolean => this.routeCallDepth === 0;

  /**
   * Publish what the outbox holds, one flush at a time: a kick that lands mid-flush runs one more
   * round after it, so a change made during a flush is never left waiting for the next one. Called
   * when the last running method of this class returns (`kickRouteReadModelAfterEveryCall`); a kick
   * while one is still running waits for that return, so a flush never reads a write whose
   * transaction has not committed. A KV failure arms the alarm.
   */
  kickRouteReadModel(): void {
    const publisher = this.routePublisher;
    if (!publisher || this.routeCallDepth > 0 || !this.routeLedgerVerified) return;
    // After a failure, only the alarm retries: a directory write meanwhile must not retry KV at once.
    if (Date.now() < this.routeRetryAfter) return;
    if (this.routeFlushing) {
      this.routeFlushAgain = true;
      return;
    }
    if (!publisher.pending()) return;
    void this.ownRouteFlush(async () => {
      let result: RouteReadModelFlush;
      do {
        this.routeFlushAgain = false;
        result = await publisher.flush(undefined, this.routeQuiet);
        // A deferred flush is restarted by the method it deferred to, when that one returns.
      } while (!result.deferred && (this.routeFlushAgain || result.remaining > 0));
      return result;
    }).catch(async (err) => {
      console.error('route read model: publish failed, retrying from the alarm', err);
      this.routeRetryAfter = Date.now() + ROUTE_PUBLISH_RETRY_MS;
      await this.armRouteReadModelRetry().catch(() => undefined);
    });
  }

  /**
   * Run `flush` as THE flush: after any running one, and with every kick meanwhile queued behind it
   * as one more round. The only way a flush starts, so two never race the same key in KV.
   */
  private async ownRouteFlush<T>(flush: () => Promise<T>): Promise<T> {
    while (this.routeFlushing) await this.routeFlushing;
    let result!: T;
    let failure: unknown;
    let failed = false;
    this.routeFlushing = (async () => {
      try {
        result = await flush();
      } catch (err) {
        failure = err;
        failed = true;
      }
    })();
    try {
      await this.routeFlushing;
    } finally {
      this.routeFlushing = null;
    }
    // A kick that arrived during this flush asked for another round.
    if (this.routeFlushAgain) {
      this.routeFlushAgain = false;
      this.kickRouteReadModel();
    }
    if (failed) throw failure;
    return result;
  }

  /** A retry no later than `ROUTE_PUBLISH_RETRY_MS` from now. An earlier alarm is kept. */
  private async armRouteReadModelRetry(): Promise<void> {
    const at = Date.now() + ROUTE_PUBLISH_RETRY_MS;
    await armAlarmNoLaterThan(this.ctx.storage, at);
  }

  /** The current flush, for a caller (and a test) that must see it land. */
  async settleRouteReadModel(): Promise<void> {
    await this.routeLedgerCheck;
    this.kickRouteReadModel();
    while (this.routeFlushing) await this.routeFlushing;
  }

  /** The read model's counts, for the backfill script and staff. */
  routeReadModelStatus(): RouteReadModelStatus | { enabled: false } {
    return this.routePublisher ? this.routePublisher.status() : { enabled: false };
  }

  /**
   * The one-off backfill (scripts/route-read-model-backfill.mjs). A dry run reports what the read
   * model holds and would hold, and writes nothing. `apply` marks every key dirty and publishes up
   * to `maxKeys` now; the rest is published by the flush rounds that follow, and the status says
   * how many are left.
   */
  async publishRouteReadModel(opts: { apply?: boolean; maxKeys?: number } = {}): Promise<{
    status: RouteReadModelStatus | { enabled: false };
    flushed: RouteReadModelFlush | null;
  }> {
    const publisher = this.routePublisher;
    if (!publisher || !opts.apply) return { status: this.routeReadModelStatus(), flushed: null };
    this.ctx.storage.transactionSync(() => publisher.markAll());
    // As THE flush, so a kick meanwhile queues a round instead of racing it.
    let flushed: RouteReadModelFlush;
    try {
      flushed = await this.ownRouteFlush(() => publisher.flush(opts.maxKeys ?? 2_000, this.routeQuiet));
    } catch (err) {
      // As the automatic path does: the alarm retries, and the caller still sees the refusal.
      this.routeRetryAfter = Date.now() + ROUTE_PUBLISH_RETRY_MS;
      await this.armRouteReadModelRetry().catch(() => undefined);
      throw err;
    }
    // What this call's bound left queued is published by the rounds that follow, not left for the
    // next directory write or the scheduled pass.
    if (flushed.remaining > 0) this.kickRouteReadModel();
    return { status: publisher.status(), flushed };
  }

  /**
   * The scheduled pass's drift repair: one slice of every source. What it finds is queued in the
   * outbox (durable) and a flush is started, not awaited: the pass must not wait behind a publish
   * backlog, such as a large backfill over slow KV. A flush that fails arms the alarm retry, and a
   * caller that must see the publish land calls `settleRouteReadModel`.
   */
  async reconcileRouteReadModel(opts: { limit?: number } = {}): Promise<{ checked: number; queued: number } | null> {
    const publisher = this.routePublisher;
    if (!publisher) return null;
    const result = await publisher.reconcile(opts.limit);
    this.kickRouteReadModel();
    return result;
  }

  /**
   * Schedule the #1764 backfill when a version still carries its SQL in its manifest.
   *
   * Only the probe runs here, never the backfill: this is on the constructor's path, and a
   * directory DO that cannot construct is a control plane that is down. The probe reads the
   * partial index of versions not yet split, so it costs the same for ten versions or ten
   * thousand. The alarm then moves a bounded batch per run. A restore arms its own new episode
   * instead (`importDump`).
   */
  private async armVersionMigrationsBackfill(): Promise<void> {
    if (!versionsAwaitSplit(this.kernelSql) && !versionsAwaitDigest(this.kernelSql)) return;
    // An alarm already set is kept: it is the backfill's own next run, and a backoff retry
    // pulled forward to 1 s by any ordinary request would make the backoff meaningless.
    // Unless it stands well past, never fired: then it is set again, as every alarm here is (`armAlarmNoLaterThan`).
    const current = await this.ctx.storage.getAlarm();
    if (current !== null && current >= Date.now() - STANDING_ALARM_STALE_MS) return;
    await setAlarmAfterRunning(this.ctx.storage, Date.now() + BACKFILL_PAUSE_MS);
  }

  /**
   * One bounded batch of the #1764 backfill, then re-arm while versions are left. A batch
   * and its progress marks commit together, so a run that fails moved nothing.
   *
   * A failure is caught and the alarm re-armed with a doubling backoff (capped at an hour),
   * rather than thrown: workerd's own alarm retries give up after a few attempts, and the
   * backfill would then stay stopped until the DO was next constructed. Nothing is lost
   * meanwhile, because a version the backfill has not reached reads from its manifest.
   */
  /** The handler's sets know the time it runs for (`runAlarm`): a next alarm is always later than it. */
  override async alarm(info?: AlarmInvocationInfo): Promise<void> {
    await runAlarm(this.ctx.storage, info, () => this.#alarm());
  }

  async #alarm(): Promise<void> {
    // #3395: the routing read model's retry. It lifts the backoff (and redoes a failed namespace
    // check); the flush itself starts when this alarm returns, as after any directory method.
    await this.retryRouteReadModel().catch((err: unknown) => console.error('route read model: retry failed', err));
    // K-68 step 3b: the dual-write's retry after a send an object refused.
    this.directoryMirror?.retry();
    // K-68 step 3e: fallback writes still owed, flips off waiting on them, and the registry's record.
    await this.directoryCutover?.retry().catch((err: unknown) => console.error('directory cutover: the alarm pass failed', err));
    let more: boolean;
    try {
      more = this.ctx.storage.transactionSync(() => splitVersionMigrationsBatch(this.kernelSql)).more;
      // #2339: then re-derive the migration digests of versions stored before the server did.
      // Not in the transaction: the digest is computed between its read and its guarded write.
      more = (await deriveMigrationDigestsBatch(this.kernelSql)).more || more;
    } catch (err) {
      const failures = ((await this.ctx.storage.get<number>(BACKFILL_FAILURES_KEY)) ?? 0) + 1;
      await this.ctx.storage.put(BACKFILL_FAILURES_KEY, failures);
      const delay = backfillBackoffMs(failures);
      console.error(`substrat: version-migrations backfill failed, retrying in ${delay} ms`, err);
      // Visible where staff look, not only in logs: once when it starts failing, and once
      // more when the backoff reaches its cap (a backfill that is stuck, not unlucky).
      const stage =
        failures === 1 ? 'first-failure'
        : delay === BACKFILL_BACKOFF_MAX_MS && backfillBackoffMs(failures - 1) < delay ? 'backoff-capped'
        : null;
      if (stage) {
        try {
          this.recordOpsFailure({
            id: ulid(), actor: DIRECTORY_ACTOR, operation: BACKFILL_OPERATION, stage,
            tenant_id: null, scope_id: null, vertical: null, version: null, status: null,
            message: `failed ${failures} time(s) in a row, retrying in ${delay} ms: ${String(err)}`.slice(0, 2000),
            reference: null, origin: null, code: null,
            fingerprint: opsFailureFingerprint({ operation: BACKFILL_OPERATION, stage }), at: new Date().toISOString(),
          });
        } catch (recordErr) {
          console.error('substrat: could not record the version-migrations backfill failure', recordErr);
        }
      }
      await setAlarmAfterRunning(this.ctx.storage, Date.now() + delay);
      return;
    }
    if ((await this.ctx.storage.get<number>(BACKFILL_FAILURES_KEY)) !== undefined) {
      await this.ctx.storage.delete(BACKFILL_FAILURES_KEY);
    }
    if (more) await setAlarmAfterRunning(this.ctx.storage, Date.now() + BACKFILL_PAUSE_MS);
  }

  /**
   * The DDL, then the migrations for a directory that predates part of it. Run on every
   * construction. A directory restore runs `buildDirectorySchema` inside its own transaction
   * instead (`importDump`).
   *
   * Each kill switch's record (#1674, and #2029's for a peer) is backfilled from the admin log
   * on a run that creates its table, and its table is created in the SAME transaction as the
   * backfill (Copilot review): the gate is "the table does not exist yet", so a table committed
   * ahead of a backfill that then failed would read as already migrated on every later run. On
   * such a run its statements are held back from the loop below and run with the backfill.
   */
  private applyDirectorySchema(): void {
    const newRecords = SWITCH_KINDS.filter((kind) => !switchesTableExists(this.kernelSql, kind));
    const fencesAreNew = !membershipFencesTableExists(this.kernelSql);
    this.buildDirectorySchema({ holdSwitchRecords: newRecords, holdFences: fencesAreNew });
    for (const kind of newRecords) {
      this.ctx.storage.transactionSync(() => {
        for (const stmt of executableSqlStatements(switchesDdlOf(kind))) this.sql.exec(stmt);
        this.sql.exec(switchesBackfillSqlOf(kind));
      });
    }
    // #1184: the removal fence and its backfill from the admin log, together, the same way.
    if (fencesAreNew) {
      this.ctx.storage.transactionSync(() => {
        for (const stmt of executableSqlStatements(MEMBERSHIP_FENCES_DDL)) this.sql.exec(stmt);
        // Stamped now, inside this unit (`membershipFencesBackfillSql` says why).
        this.sql.exec(membershipFencesBackfillSql(new Date().toISOString()));
      });
    }
    // K-70: the down channel's own record, caught up from the newest applied walk row it lacks.
    this.sql.exec(WIRE_DOWN_CHANNEL_CATCH_UP_SQL);
    // K-70: every record an admin row is the source of, caught up the same way: the whole log once, then
    // at each start only the rows after the last one caught up (`catchUpStampAfter`).
    const after = this.catchUpStampAfter();
    for (const stmt of after === null ? ALL_ADMIN_RECORD_CATCH_UPS : adminRecordCatchUpsAfter(after)) this.sql.exec(stmt);
    this.keepCatchUpStamp(after);
    // K-70: a capture trigger held to its table as built (a column a deploy added ships from the
    // first write). Writes nothing while capture is off, or when every trigger already matches.
    ensureDirectoryLakeTriggers(doRedactionSql(this.sql));
  }

  /**
   * The rowid every admin row at or below which the records are caught up with, or null where the whole
   * log must be read: no stamp, a stamp from code whose catch-ups differ from these (a deploy that changes
   * one reads the whole log once), a stamp from another epoch (a restore, by this code or by code older
   * than the stamp, mints a new one), or a stamp whose row is not the one it named (the log was replaced).
   * A restore and an import also clear it in their unit (`loadDump`); a rewind of this object's storage
   * takes the stamp back with the rows it describes.
   */
  private catchUpStampAfter(): number | null {
    const stamp = this.ctx.storage.kv.get<CatchUpStamp>(CATCH_UP_STAMP_KEY);
    if (!stamp || stamp.statements !== CATCH_UP_STATEMENTS || stamp.epoch !== this.lifecycleEpoch() || !Number.isSafeInteger(stamp.rowid)) return null;
    const row = this.sql.exec('SELECT id FROM _substrat_admin_log WHERE rowid = ?', stamp.rowid).toArray()[0] as { id: string } | undefined;
    return row?.id === stamp.id ? stamp.rowid : null;
  }

  /**
   * Stamp the log's newest row after a whole catch-up, and after a partial one once the rows after the
   * stamp exceed `CATCH_UP_STAMP_STEP`: a start between writes nothing, and reads at most that many rows.
   */
  private keepCatchUpStamp(after: number | null): void {
    const newest = this.sql.exec('SELECT rowid AS rowid, id FROM _substrat_admin_log ORDER BY rowid DESC LIMIT 1').toArray()[0] as { rowid: number; id: string } | undefined;
    if (!newest) return;
    if (after !== null && newest.rowid - after <= CATCH_UP_STAMP_STEP) return;
    this.ctx.storage.kv.put<CatchUpStamp>(CATCH_UP_STAMP_KEY, { statements: CATCH_UP_STATEMENTS, epoch: this.lifecycleEpoch(), rowid: newest.rowid, id: newest.id });
  }

  /**
   * The directory's tables as this code builds them, carrying whatever the directory already
   * holds forward to that shape: the construction's pass, and a restore's (#1898, #1912), which
   * runs it inside its transaction onto an emptied directory, before loading any row.
   * `holdSwitchRecords` leaves those kinds' record statements (#1674, #2029) to the caller, which
   * creates each table with its backfill; `holdFences` does the same for #1184's removal fence.
   */
  private buildDirectorySchema({ holdSwitchRecords, holdFences = false }: { holdSwitchRecords: readonly SwitchKind[]; holdFences?: boolean }): void {
    // A directory built before the store driver rename keeps its rows under the old names (and one
    // that ran pre-rename code again, a rollback, holds both names), and
    // the DDL below would only create empty tables beside them. Probed, not attempted: an empty
    // `SELECT` reads the columns here, and an emptied directory (a restore) has nothing to move.
    const tables = (this.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray() as unknown as { name: string }[]).map((t) => t.name);
    const hasRows = (table: string) => this.sql.exec(`SELECT 1 FROM "${table}" LIMIT 1`).toArray().length > 0;
    // Asked before the moves below, which drop a name with no rows.
    const bothNames = legacyStoreDriverConflict(tables, hasRows);
    if (bothNames) console.error(bothNames);
    for (const stmt of legacyStoreDriverRenames(tables, (table) => doBuiltColumnsOf(this.sql, table), hasRows)) this.sql.exec(stmt);
    const held = holdSwitchRecords.map(switchesTableOf);
    for (const stmt of DIRECTORY_DDL_PLAN.loop) {
      if (held.some((table) => stmt.includes(table))) continue;
      if (holdFences && stmt.includes(MEMBERSHIP_FENCES_TABLE)) continue;
      this.sql.exec(stmt);
    }
    this.ensureDirectoryColumns();
    // #1764's, held back by `planDirectoryDdl`: its index names a column added just above.
    for (const stmt of DIRECTORY_DDL_PLAN.afterColumns) this.sql.exec(stmt);
    // #2322: a migration's declared moves and discards, on a table created before they were carried.
    this.addColumn('vertical_version_migrations', 'declarations TEXT');
    // #2444: existing role rows retain NULL and the old key-only door decision.
    this.addColumn('_substrat_roles', 'holder TEXT');
    // #3321: a line counting something other than tokens; NULL on every token line.
    this.addColumn('_substrat_model_usage', 'unit TEXT');
    this.addColumn('_substrat_model_usage', 'quantity INTEGER');
    // #4724: the rate a unit line was priced at; NULL on every line recorded before it.
    this.addColumn('_substrat_model_usage', 'list_usd_per_1t_units TEXT');
    // #3175: the foundation version a store-driver release brings; NULL on every older approval.
    this.addColumn('store_driver_approvals', 'foundation INTEGER');
    // K-68 A2: a tenant's page of a mirrored table is an index range (3c, 3d). The directory's alone.
    for (const stmt of MIRROR_PAGE_INDEXES) this.sql.exec(stmt);
  }

  /**
   * The directory's own migration path (control-plane.md §7). A singleton DO that
   * was created before the scope record grew its naming columns keeps its storage
   * across a deploy, so the DDL above — all `IF NOT EXISTS` — would leave it on
   * the old shape. ALTER the columns in, backfill to the same defaults
   * `resolveScopeRecord` applies, then add the uniqueness the contract claims.
   *
   * The ALTER is attempted-and-tolerated rather than guarded by a column probe:
   * DO SQLite restricts PRAGMA, so `table_info` is not reliably available here
   * (the pure adapter, which has it, probes instead). A duplicate column is the
   * expected steady state on every cold start after the first — anything else
   * rethrows.
   */
  /** Attempt-and-tolerate ALTER — DO SQLite restricts PRAGMA, so no column probe. */
  /** True when this call added the column; false when it was already there. */
  private addColumn(table: string, ddl: string): boolean {
    try {
      this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      return true;
    } catch (err) {
      if (!/duplicate column name/i.test((err as Error).message)) throw err;
      return false;
    }
  }

  /**
   * #1573: run a create-copy-drop-rename as ONE transaction. Autocommit would make each
   * statement durable on its own, and the state between DROP and RENAME is the one to
   * fear: the next construction runs `DIRECTORY_DDL` first, whose `CREATE TABLE IF NOT
   * EXISTS` puts an EMPTY table of the new shape back, detection then reads that shape
   * and concludes the migration is done — and every copied row stays orphaned in the
   * `_new` table, with nothing ever erroring. Atomic, neither intermediate state is
   * reachable, so there is no recovery path to write (or to leave untested).
   *
   * `transactionSync`, as `ScopeDO.ensureScheduleStateKind` (#1571) uses it: the runtime
   * refuses a manual BEGIN through `sql.exec`, and this body has no `await`, which is
   * the one case the sync API is for. The caller is the constructor, so it must be
   * synchronous anyway. Each list leads with `DROP TABLE IF EXISTS <table>_new` to absorb
   * a scratch table arriving from BELOW the transaction — belt, not the fix. A restore no
   * longer brings one: since #1898 a dump's `_substrat_*_new` is an unbuilt spine table, and
   * refused, and since this rebuild became atomic a consistent dump cannot capture one.
   */
  private rebuildAtomically(statements: readonly string[]): void {
    this.ctx.storage.transactionSync(() => {
      for (const stmt of statements) this.sql.exec(blankSqlComments(stmt));
    });
  }

  /**
   * Rebuild `_substrat_identities` when it still carries the pre-K-22 global key
   * (§4.3: a globally-keyed identity mapping is a cross-tenant identity bleed). A
   * PRIMARY KEY cannot be ALTERed, so this is create-copy-drop-rename.
   *
   * Detected from `sqlite_master.sql`, which works here as well as in the pure
   * adapter — DO SQLite restricts PRAGMA, so this is the one detection strategy both
   * adapters can share. Rows already carry `tenant_id`, so the copy is lossless.
   */
  private ensureIdentityKey(): void {
    const row = this.sql
      .exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", '_substrat_identities')
      .toArray()[0] as unknown as { sql: string } | undefined;
    if (!row || row.sql.includes('PRIMARY KEY (tenant_id, provider, external_id)')) return;
    this.rebuildAtomically([
      'DROP TABLE IF EXISTS _substrat_identities_new',
      `CREATE TABLE _substrat_identities_new (
         provider     TEXT NOT NULL,
         external_id  TEXT NOT NULL,
         principal_id TEXT NOT NULL,
         tenant_id    TEXT NOT NULL,
         scope_id     TEXT,
         created_at   TEXT NOT NULL,
         PRIMARY KEY (tenant_id, provider, external_id)
       )`,
      `INSERT OR IGNORE INTO _substrat_identities_new
         (provider, external_id, principal_id, tenant_id, scope_id, created_at)
         SELECT provider, external_id, principal_id, tenant_id, scope_id, created_at
         FROM _substrat_identities`,
      'DROP TABLE _substrat_identities',
      'ALTER TABLE _substrat_identities_new RENAME TO _substrat_identities',
    ]);
  }

  /**
   * Drop the admin log's `tenant_id NOT NULL` (K-23) — same create-copy-drop-rename
   * as the identity key, detected the same way. Rows copy verbatim.
   */
  private ensureAdminLogTenantNullable(): void {
    const row = this.sql
      .exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", '_substrat_admin_log')
      .toArray()[0] as unknown as { sql: string } | undefined;
    if (!row || !/tenant_id TEXT NOT NULL/.test(row.sql)) return;
    this.rebuildAtomically([
      'DROP TABLE IF EXISTS _substrat_admin_log_new',
      `CREATE TABLE _substrat_admin_log_new (
         id TEXT PRIMARY KEY,
         actor TEXT NOT NULL,
         action TEXT NOT NULL,
         tenant_id TEXT,
         scope_id TEXT,
         vertical TEXT,
         before TEXT,
         after TEXT,
         at TEXT NOT NULL
       )`,
      `INSERT INTO _substrat_admin_log_new
         SELECT id, actor, action, tenant_id, scope_id, vertical, before, after, at
         FROM _substrat_admin_log`,
      'DROP TABLE _substrat_admin_log',
      'ALTER TABLE _substrat_admin_log_new RENAME TO _substrat_admin_log',
      // The DROP took every index on the table: rebuild them from the kernel's list (#2064).
      ...ADMIN_LOG_INDEX_DDL,
    ]);
  }

  /**
   * #1572: `_substrat_sweep_runs_intent` with `kind` in it, on a directory DO whose index
   * predates that. `DIRECTORY_DDL`'s `CREATE UNIQUE INDEX IF NOT EXISTS` matches on the
   * name alone, so on a DO that has run before it sees the old index and skips — and the
   * schedule/freshness collision the new key refuses stays live in production for good.
   *
   * Detected from `sqlite_master.sql`, as the table rebuilds above are, and replaced as
   * DROP-then-CREATE in one `transactionSync`. Less rides on that than on a table rebuild
   * — the index holds no rows, and one dropped but not re-created comes back on the next
   * construction, because `DIRECTORY_DDL` creates it by name — but there is then no
   * committed directory with no dedupe key at all. The CREATE cannot meet a row it
   * refuses: every set of rows unique on (request_id, unit) is unique on the wider key.
   */
  private ensureSweepRunsIntentKind(): void {
    const row = this.sql
      .exec(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
        '_substrat_sweep_runs_intent',
      )
      .toArray()[0] as unknown as { sql: string } | undefined;
    // None at all (a fresh or restored directory, or one whose index never got built): the held-back
    // `DIRECTORY_DDL_PLAN.afterColumns` creates it right after this. Nothing to rebuild, and a restore's
    // async transaction could not hold the `transactionSync` a rebuild takes.
    if (!row) return;
    if (sweepRunsIntentHasKind(row.sql)) return;
    this.rebuildAtomically(['DROP INDEX IF EXISTS _substrat_sweep_runs_intent', SWEEP_RUNS_INTENT_INDEX]);
  }

  /**
   * #2732: `_substrat_connections_live_account` re-keyed on the owner, DROP-then-CREATE in one
   * `transactionSync` as `ensureSweepRunsIntentKind` does, so no committed directory is left
   * without a live key. The CREATE meets no row it refuses: every existing row has no owner.
   */
  private ensureConnectionsLiveIndex(): void {
    const row = this.sql
      .exec("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?", '_substrat_connections_live_account')
      .toArray()[0] as unknown as { sql: string } | undefined;
    // None at all (a fresh or restored directory, or one whose index never got built): the held-back
    // `DIRECTORY_DDL_PLAN.afterColumns` creates it right after this, as for the sweep-runs index.
    if (!row) return;
    if (connectionsLiveIndexHasOwner(row.sql)) return;
    this.rebuildAtomically(['DROP INDEX IF EXISTS _substrat_connections_live_account', CONNECTIONS_LIVE_INDEX]);
  }

  private ensureDirectoryColumns(): void {
    this.ensureIdentityKey();
    this.ensureAdminLogTenantNullable();
    // The pre-account-aware live-uniqueness index: superseded by
    // _substrat_connections_live_account (in the DDL above), which adds the
    // external-account leg so one tenant can hold the same provider under
    // several accounts. Existing rows always satisfy the wider key.
    this.sql.exec('DROP INDEX IF EXISTS _substrat_connections_live');
    // K-73: the access log's index by actor served only a filtered read tests make; the drain to R2
    // reads by primary key. Each log row paid an index entry for it, at rest several thousand an hour.
    // Added back by restoring the CREATE in the DDL above (it rebuilds from the rows on the next construction).
    this.sql.exec(ACCESS_LOG_ACTOR_INDEX_DROP);
    for (const ddl of SCOPE_COLUMNS_ADDED) {
      this.addColumn('scopes', ddl);
    }
    // §4.8's grace-window timestamp on tenants (mirrors scopes' archived_at).
    this.addColumn('tenants', 'deleting_at TEXT');
    // #2016: whether a scope's deployment holds a record of its tenant (see the table's DDL).
    this.addColumn('scope_lifecycle_receipts', 'tenant_recorded INTEGER');
    // K-69 (#3540): the deployment that acknowledged the receipt (see the table's DDL).
    this.addColumn('scope_lifecycle_receipts', 'deployment TEXT');
    // #412 provenance: the manager tenant that provisioned this one (NULL = direct staff).
    this.addColumn('tenants', 'provisioned_by_tenant TEXT REFERENCES tenants(tenant_id)');
    // D-88's serving ceiling: when the tenant's payer's hold lapses (NULL = serving). See setServingHold.
    this.addColumn('tenants', 'serving_held_until TEXT');
    // D-88's serving ceiling, on the payer only: when its check last ran (the 15-minute throttle) and
    // the notice its owners were last sent ('YYYY-MM:warn' or 'YYYY-MM:stop', once a month each).
    this.addColumn('tenants', 'serving_checked_at TEXT');
    this.addColumn('tenants', 'serving_notice TEXT');
    // D-88's hard cap at the allowance: when the tenant's payer's background pause lapses (NULL =
    // running). Written as the hold is, onto every tenant the payer pays for. See setBackgroundPause.
    this.addColumn('tenants', 'background_paused_until TEXT');
    // D-91: the tenant's own egress policy per app (kernel `egress-policy.ts`). NULL narrows nothing.
    this.addColumn('tenants', 'egress_policies TEXT');
    // #3540: why a scope's last storage reading failed, as a code (kernel `ScopeVisitFailure`). NULL: it did not, or from before.
    this.addColumn('_substrat_scope_storage_attempts', 'error_code TEXT');
    // §4.7 custom-hostname issuance: CF's hostname id + the DNS records to publish (JSON).
    this.addColumn('hostnames', 'custom_hostname_id TEXT');
    this.addColumn('hostnames', 'validation_records TEXT');
    // K-21's tombstone on tenant-level tuples (membership lives here).
    this.addColumn('_substrat_tenant_tuples', 'revoked_at TEXT');
    this.addColumn('_substrat_admin_log', 'caused_by TEXT');
    // #977: who a service credential acted for.
    this.addColumn('_substrat_admin_log', 'on_behalf_of TEXT');
    // #2860: the same person, on the access log's rows.
    this.addColumn('_substrat_access_log', 'on_behalf_of TEXT');
    // The signals `version` stamp (#1231): a DO that predates the column ALTERs it in.
    this.addColumn('_substrat_ops_failures', 'version TEXT');
    // The error shape (#1233): who refused + the taxonomy code, on a DO that predates them.
    this.addColumn('_substrat_ops_failures', 'origin TEXT');
    this.addColumn('_substrat_ops_failures', 'code TEXT');
    // #1233: the grouping key + its exemplar-walk index. The index rides here, not
    // in the DDL above: the DDL runs BEFORE this ledger, and an index on a column
    // an old DO has not ALTERed in yet would fail the constructor.
    this.addColumn('_substrat_ops_failures', 'fingerprint TEXT');
    // #1236: the regression's version pair, on a DO whose issues table predates it.
    this.addColumn('_substrat_issues', 'last_version TEXT');
    this.addColumn('_substrat_issues', 'resolved_version TEXT');
    // #1632: whose exemplar `last_message` is. Backfilled once, as the columns arrive, from
    // the retained ops-failure rows that prove it; every other row stays unknown. The columns
    // and the backfill are ONE transaction: the backfill's gate is "this call added the
    // column", so a column committed ahead of a backfill that then failed would read as
    // migrated on every later start and leave the legacy rows unattributed for good.
    this.ctx.storage.transactionSync(() => {
      this.addColumn('_substrat_issues', 'last_tenant_id TEXT');
      if (this.addColumn('_substrat_issues', 'last_owner_kind TEXT')) {
        this.sql.exec(ISSUE_EXEMPLAR_OWNER_BACKFILL_SQL);
      }
    });
    this.sql.exec(
      'CREATE INDEX IF NOT EXISTS _substrat_ops_failures_fingerprint ON _substrat_ops_failures (fingerprint, id)',
    );
    // #1232: the drained batch's dedupe key + its unique index, on a DO that predates
    // them. The index rides here so it is created only after the column exists.
    this.addColumn('_substrat_sweep_runs', 'request_id TEXT');
    this.addColumn('_substrat_sweep_runs', 'event_type TEXT');
    this.addColumn('_substrat_sweep_runs', 'observed_at TEXT');
    this.addColumn('_substrat_sweep_runs', 'platform_requests TEXT');
    this.ensureSweepRunsIntentKind();
    // #2732: the connection's owner, and the live key re-made to include it. Null on every
    // existing row, which is a tenant-owned connection, keyed exactly as before.
    this.addColumn('_substrat_connections', 'owner_scope_id TEXT');
    this.ensureConnectionsLiveIndex();
    // #2614: the outside connector release a connection chose. Null on every existing row, which runs
    // the connector compiled into the platform.
    this.addColumn('_substrat_connections', 'release_digest TEXT');
    // builder-plane.md: which tenant owns a vertical (NULL = platform-owned).
    this.addColumn('verticals', 'owner_tenant TEXT');
    // The vertical's declared env-spec (moduleManifest.envSpec) as JSON, for config forms.
    this.addColumn('verticals', 'env_spec TEXT');
    // marketplace-publish.md §3: registry-driven install metadata (one JSON blob).
    this.addColumn('verticals', 'install_spec TEXT');
    this.addColumn('verticals', 'listed INTEGER NOT NULL DEFAULT 0');
    this.addColumn('verticals', 'publish_requested_at TEXT');
    this.addColumn('verticals', 'installs_blocked INTEGER NOT NULL DEFAULT 0');
    // #412: the tenant-provisioner capability — a staff grant on the registry row.
    this.addColumn('verticals', 'tenant_provisioner INTEGER NOT NULL DEFAULT 0');
    // #303: the email-sender capability — a staff grant on the registry row.
    this.addColumn('verticals', 'email_sender INTEGER NOT NULL DEFAULT 0');
    // D-94: the scope a scope builder's push registered the app for.
    this.addColumn('verticals', 'built_for_scope TEXT');
    // #3358: the owner's Workers trace rates.
    this.addColumn('verticals', 'trace_sampling REAL');
    this.addColumn('verticals', 'preview_trace_sampling REAL');
    this.addColumn('verticals', 'serving_ref TEXT');
    this.addColumn('verticals', 'serving_version_id TEXT');
    this.addColumn('verticals', 'serving_do_classes TEXT');
    this.addColumn('verticals', 'serving_migration_tag TEXT');
    // K-65 (#3539 part 2): the earlier majors still served beside the current one.
    this.addColumn('verticals', 'earlier_majors TEXT');
    this.addColumn('vertical_versions', 'manifest_json TEXT');
    // Push provenance (git CI vs a terminal), as pushed-alongside JSON. NULL = pushed
    // before origin tracking, or by an old CLI.
    this.addColumn('vertical_versions', 'origin_json TEXT');
    // #1764: the SQL migrations moved out of the manifest, and the backfill's progress.
    this.addColumn('vertical_versions', 'migration_count INTEGER');
    this.addColumn('vertical_versions', 'migrations_split INTEGER');
    // #2339: whether the migration digest is the derived one; NULL rows are backfilled.
    this.addColumn('vertical_versions', 'migration_digest_derived INTEGER');
    // #2351: the digest of the migrations read from the bundle; NULL = never read.
    this.addColumn('vertical_versions', 'migrations_extracted TEXT');
    // #3612: the sha256 the control plane took of the module bytes; NULL = pushed before.
    this.addColumn('vertical_versions', 'bundle_digest TEXT');
    // #3374 (c): the version's retirement date; NULL = none set.
    this.addColumn('vertical_versions', 'retires_at TEXT');
    // When the archive-script retention deleted the version's archive script; NULL = kept.
    this.addColumn('vertical_versions', 'bundle_pruned_at TEXT');
    // #33: the SKU flag learns to express a plan. All nullable — a legacy row
    // reads as a perpetual boolean flag, exactly its pre-widening semantics.
    this.addColumn('_substrat_entitlements', 'expires_at TEXT');
    this.addColumn('_substrat_entitlements', 'quota INTEGER');
    this.addColumn('_substrat_entitlements', 'plan TEXT');
    this.addColumn('_substrat_entitlements', 'granted_at TEXT');
    this.addColumn('_substrat_entitlements', 'granted_by TEXT');
    // #3530 step 4: an environment's own serving script; NULL on every row (no script of its own).
    // Written out, not looped over the kernel's list: lint:spine-ddl reads each call, and
    // directory-placement.ts's copy (`APP_ENVIRONMENT_SERVING_COLUMNS`) is held to these by directory-objects.
    this.addColumn('app_environments', 'serving_ref TEXT');
    this.addColumn('app_environments', 'serving_version_id TEXT');
    this.addColumn('app_environments', 'serving_do_classes TEXT');
    this.addColumn('app_environments', 'serving_migration_tag TEXT');
    this.addColumn('app_environments', 'serve_claim TEXT');
    this.addColumn('app_environments', 'serve_claimed_until TEXT');
    // #3530 step 6: the environment's choice of outside effects (`APP_ENVIRONMENT_EFFECTS_COLUMNS`); NULL reads as `none`.
    this.addColumn('app_environments', 'effects TEXT');
    // D-83 with K-65: the scripts a listed app's environment left for a newer major (`APP_ENVIRONMENT_EARLIER_MAJORS_COLUMNS`).
    this.addColumn('app_environments', 'earlier_majors TEXT');
    // D-83 (#3530): the recordings an environment's calls to an app with no pair are answered from
    // (`APP_ENVIRONMENT_PEER_RECORDINGS_COLUMNS`); NULL reads as none.
    this.addColumn('app_environments', 'peer_recordings TEXT');
    // D-83 (#3530): the environment of each target app an environment is paired with in place of the one
    // of its own name (`APP_ENVIRONMENT_PEER_PAIRS_COLUMNS`); NULL reads as paired by name.
    this.addColumn('app_environments', 'peer_pairs TEXT');
    // D-83 (#3530): the settings an environment holds of its own (`APP_ENVIRONMENT_SETTINGS_COLUMNS`); NULL
    // reads as none.
    this.addColumn('app_environments', 'settings TEXT');
    // D-93 Q3: the connector recordings an environment holds (`APP_ENVIRONMENT_CONNECTOR_RECORDINGS_COLUMNS`);
    // NULL reads as none.
    this.addColumn('app_environments', 'connector_recordings TEXT');
    // App contracts step 5: the contracts a contract binding was made for (a JSON list); NULL on a peer or
    // people binding.
    this.addColumn('peer_bindings', 'contracts TEXT');
    // K-63: 1 where the tenant bound the target as the caller's people master; NULL on every other row and
    // on every row written before it, which the people-binding backfill records (nothing here rewrites one).
    this.addColumn('peer_bindings', 'people INTEGER');
    // #5537: the storage class of the script a stranded copy is in (the scope binding's `class_name` in the
    // version's stored manifest), written only with a `stranded` entry; NULL on every other row and where unknown.
    this.addColumn('scope_script_copies', 'stranded_class TEXT');
    for (const stmt of LEGACY_SCOPE_ROWS_BACKFILL) this.sql.exec(stmt);
    // #2501: an ownership period for every vertical registered before the history existed.
    this.sql.exec(VERTICAL_OWNERS_BACKFILL);
    // After the backfill: a UNIQUE index over NULL slugs would permit the
    // duplicates it exists to forbid (SQLite treats NULLs as distinct).
    //
    // PARTIAL on the live statuses: an `archived` scope (a deleted app) and a `reaped`
    // one keep their directory row as a tombstone but release their name (§4.4), so a new
    // scope must be able to reclaim the slug while the tombstone survives — the same
    // predicate `provisionScope`'s slug pre-check uses. A full index would let the
    // tombstone block the reuse the contract intends. A directory DO carrying any other
    // definition is migrated across a deploy, and only that one: building the index writes an
    // entry for every live scope, so the index as wanted is left as it is. None at all (a fresh
    // or restored directory, inside a restore's async transaction, which cannot hold
    // `transactionSync`) is a plain CREATE; a held one that differs is DROP-then-CREATE in one
    // `transactionSync`, as `ensureSweepRunsIntentKind` does, so a CREATE that fails leaves the
    // old index in place rather than none.
    const slugIndex = this.sql
      .exec("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'scopes_tenant_slug'")
      .toArray()[0] as unknown as { sql: string } | undefined;
    if (!slugIndex) this.sql.exec(SCOPES_TENANT_SLUG_INDEX);
    else if (!sameSql(slugIndex.sql, SCOPES_TENANT_SLUG_INDEX)) {
      this.rebuildAtomically(['DROP INDEX IF EXISTS scopes_tenant_slug', SCOPES_TENANT_SLUG_INDEX]);
    }
    this.sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS tenants_slug ON tenants (slug)');
    this.sql.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS orgs_tenant_slug ON orgs (tenant_id, slug)',
    );
    // #5265: the deleted-app script guard reads by script name (`scriptHolds`); each names a column added above.
    for (const statement of SCRIPT_HOLDS_INDEX_DDL) this.sql.exec(statement);
  }

  // -- disaster recovery (#40) -----------------------------------------------

  /**
   * A COMPLETE dump of the directory — the read half of the platform's own backup
   * (control-plane.md §4.9). Structurally identical to `ScopeDO.exportDump`, and for
   * the same reasons: no `.backup()` on DO SQLite, so this is the logical row-dump,
   * consistent because a DO is single-threaded (no concurrent writer to tear it).
   *
   * The whole database, including `_substrat_admin_log` and `_substrat_access_log`: a
   * directory restored without its audit spine is a platform that cannot say what it
   * did before the restore, which is the opposite of what a recovery is for.
   */
  exportDump(): ScopeDumpTable[] {
    return this.dumpTableDefs().map(({ name, sql }) => {
      const cursor = this.sql.exec(`SELECT * FROM "${name}" WHERE ${directoryDumpWhere(name)}`);
      const columns = cursor.columnNames;
      const rows = Array.from(cursor.raw(), (row) => row as unknown[]);
      return { name, ddl: sql, columns, rows };
    });
  }

  /**
   * One page of `exportDump` (#2868): the tables in the same order, each table's rows in order,
   * until about `maxBytes` of cells are read (a single larger row rides alone). The whole dump
   * outgrew this object's isolate, mostly through `vertical_versions`, which keeps every pushed
   * manifest. The first page (`cursor` null) copies every table into a snapshot in one turn, in
   * SQLite rather than in this isolate, and every page reads that snapshot: a row written, replaced
   * or removed while the pages are read, or a column added by a deploy in between, is not seen by
   * any of them. The last page drops the snapshot. `copiedTables` (first page only) is how many
   * tables the copy holds, for the access log.
   *
   * #3325: with `byReference: 'on'` the tables of `DIRECTORY_COPY_BY_REFERENCE` are not copied but
   * read live up to the rowid each held at the first page, which is most of what the snapshot
   * wrote; with `'verify'` they are copied as before and the last page reports what a by-reference
   * read would have held (`referenceCheck`). The first page also returns the directory's PITR
   * bookmark at the copy's instant (`bookmark`), whatever the mode. Under `on`, a page that reads a
   * by-reference table to its end says how many rows are left under its horizon (`referenceRemaining`),
   * which the copy's taker holds what it was handed to.
   */
  async exportDumpPage(
    cursor: string | null,
    opts: { maxBytes?: number; byReference?: DirectoryCopyByReference } = {},
  ): Promise<DirectoryDumpPage & { copiedTables?: number }> {
    const maxBytes = opts.maxBytes ?? SCOPE_DUMP_PAGE_MAX_BYTES;
    // #3422: a copy whose pass was cut off leaves its whole snapshot here. Dropped inside the
    // snapshot's own transaction, it doubled that transaction, which then failed every retry.
    if (cursor === null) await this.dropLeftoverSnapshot();
    const taken = cursor === null ? this.snapshotDirectory(opts.byReference ?? 'off') : null;
    // Right after the snapshot's transaction: the storage call holds this object's input gate, so
    // no write lands between the copy's instant and the bookmark's.
    const bookmark = taken ? await this.currentBookmark() : undefined;
    const at = taken?.cursor ?? decodeDirectoryDumpCursor(cursor!);
    const copy = this.hasCopyTable()
      ? (this.sql.exec(`SELECT * FROM ${COPY_TABLE}`).toArray()[0] as
          | { copy_id: string; captured_at: string; mode?: DirectoryCopyByReference | null }
          | undefined)
      : undefined;
    if (!copy || copy.copy_id !== at.copyId) {
      throw substratError('conflict', 'this directory copy is gone: a later copy replaced it, or a restore cleared it; start again');
    }
    const mode = copy.mode ?? 'off';
    // `SELECT *`: a copy begun by the code before #3325 has no reference columns, and reads as `off`.
    const defs = (this.sql
      .exec(`SELECT * FROM ${COPY_TABLES_TABLE} WHERE ord >= ? ORDER BY ord`, at.ord)
      .toArray() as unknown as CopiedTableDef[]);
    // Every table not read to its end yet, not only this page's: a paused copy then ends on the page it resumes
    // with, and its taker starts a new one at once.
    if (mode === 'on') this.assertReferencesNotReplaced(defs);
    const tables: ScopeDumpTable[] = [];
    const remaining: { table: string; rows: number }[] = [];
    let bytes = 0;
    let next: string | null = null;
    for (const def of defs) {
      const { ord, name, ddl } = def;
      const columns = JSON.parse(def.columns) as string[];
      const live = mode === 'on' && def.reference != null;
      if (live) this.assertReferenceUnaltered(def);
      const readSql = live
        ? `SELECT rowid, ${columns.map(quoteIdent).join(', ')} FROM ${quoteIdent(name)}
            WHERE rowid > ? AND rowid <= ${Number(def.horizon)} AND (${directoryDumpWhere(name)}) ORDER BY rowid LIMIT ?`
        : `SELECT rowid, * FROM "${copyRowsTable(ord)}" WHERE rowid > ? ORDER BY rowid LIMIT ?`;
      let last = ord === at.ord ? at.after : 0;
      const rows: unknown[][] = [];
      let full = false;
      for (;;) {
        // In batches, each read to its end: a part-read cursor keeps its table locked.
        const read = Array.from(this.sql.exec(readSql, last, DIRECTORY_READ_BATCH).raw(), (raw) => raw as unknown[]);
        for (const cells of read) {
          const row = cells.slice(1);
          rows.push(row);
          last = Number(cells[0]);
          bytes += rowBytes(row);
          if (bytes >= maxBytes) {
            full = true;
            break;
          }
        }
        if (full || read.length < DIRECTORY_READ_BATCH) break;
      }
      // Read to its end, in this turn: what the table still holds of the rows it held at the copy's instant. An
      // append-only table must hold them all; a log table's count goes to the copy's taker, which has every page.
      if (live && !full) {
        const rowsNow = this.referenceRemaining(def);
        if (def.reference === 'append-only') this.assertReferenceComplete(def, rowsNow);
        remaining.push({ table: name, rows: rowsNow });
      }
      tables.push({ name, ddl, columns, rows });
      if (full) {
        next = JSON.stringify({ copyId: at.copyId, ord, after: last } satisfies DirectoryDumpCursor);
        break;
      }
    }
    // A full page that ended on the last row of the last table still says `next`; the page after
    // it is empty, and is the one that drops the snapshot.
    // Read before the last page drops the snapshot: a copy of one page is both its first and its last.
    const referenceTables = taken && mode === 'on' ? this.referenceTables() : undefined;
    let referenceCheck: DirectoryCopyReferenceCheck[] | undefined;
    if (next === null) {
      if (mode === 'verify') referenceCheck = this.checkReferences();
      this.dropDirectorySnapshot();
    }
    return {
      capturedAt: copy.captured_at,
      tables,
      next,
      ...(taken ? { copiedTables: taken.tables, bookmark } : {}),
      ...(referenceTables ? { referenceTables } : {}),
      ...(remaining.length ? { referenceRemaining: remaining } : {}),
      ...(referenceCheck ? { referenceCheck } : {}),
    };
  }

  /** #3389: each table this copy reads by reference, with the rows it held at the copy's instant. */
  private referenceTables(): { table: string; kind: 'append-only' | 'log'; rows: number }[] {
    const defs = this.sql
      .exec(`SELECT * FROM ${COPY_TABLES_TABLE} WHERE reference IS NOT NULL ORDER BY ord`)
      .toArray() as unknown as CopiedTableDef[];
    return defs.map((d) => ({ table: d.name, kind: d.reference!, rows: Number(d.row_count) }));
  }

  /** The storage's PITR bookmark now, or null where there is no PITR (local dev, tests) or it failed. */
  private async currentBookmark(): Promise<string | null> {
    const storage = this.ctx.storage as unknown as { getCurrentBookmark?: () => Promise<string> };
    if (typeof storage.getCurrentBookmark !== 'function') return null;
    try {
      return await storage.getCurrentBookmark();
    } catch {
      return null;
    }
  }

  /** #3325: a by-reference table is read across pages only while no deploy has altered or rebuilt it. */
  private assertReferenceUnaltered(def: CopiedTableDef): void {
    const now = this.sql.exec(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`, def.name).toArray()[0] as
      | { sql: string }
      | undefined;
    if (now?.sql !== def.ddl) {
      throw substratError('conflict', `directory table ${def.name} was altered while this copy was read; start again`);
    }
  }

  /**
   * Rows of a by-reference table were deleted and written again. The new rows may take the rowids the old ones
   * had, in another order, so pages read before and after would carry one key twice and another never, with the
   * count unchanged. Marked in the copy's own list, in the writer's transaction; with no copy open nothing is written.
   */
  private markReferenceReplaced(table: string): void {
    if (!tableExists(this.sql, COPY_TABLES_TABLE)) return;
    // `SELECT *`: a copy begun by earlier code has no such column, and reads this table from its snapshot.
    const def = this.sql.exec(`SELECT * FROM ${COPY_TABLES_TABLE} WHERE name = ?`, table).toArray()[0] as unknown as CopiedTableDef | undefined;
    if (!def?.reference || def.touched !== null) return;
    this.sql.exec(`UPDATE _directory_copy_tables SET touched = 1 WHERE ord = ?`, def.ord);
  }

  /** No by-reference table among `defs` had rows replaced since the copy began (`markReferenceReplaced`). */
  private assertReferencesNotReplaced(defs: readonly CopiedTableDef[]): void {
    const replaced = defs.find((d) => d.touched);
    if (replaced) {
      throw substratError('conflict', `directory table ${replaced.name} had rows replaced while this copy was read; start again`);
    }
  }

  /** The rows a by-reference table holds now under its horizon: one count, a row read for each of them. */
  private referenceRemaining(def: CopiedTableDef): number {
    const { n } = this.sql
      .exec(`SELECT count(*) AS n FROM ${quoteIdent(def.name)} WHERE rowid <= ? AND (${directoryDumpWhere(def.name)})`, Number(def.horizon))
      .one() as { n: number };
    return Number(n);
  }

  /** #3325: an append-only table read by reference lost no row under its horizon while it was read. */
  private assertReferenceComplete(def: CopiedTableDef, n: number): void {
    if (n !== Number(def.row_count)) {
      throw substratError(
        'conflict',
        `directory table ${def.name} lost ${Number(def.row_count) - n} row(s) while this copy was read; start again`,
      );
    }
  }

  /**
   * #3325, `verify`: each by-reference table's snapshot, keyed by the source rowid, against the live
   * table now, the latest any by-reference page could have read it. Run on the last page, before the
   * snapshot is dropped.
   */
  private checkReferences(): DirectoryCopyReferenceCheck[] {
    const defs = this.sql
      .exec(`SELECT * FROM ${COPY_TABLES_TABLE} WHERE reference IS NOT NULL ORDER BY ord`)
      .toArray() as unknown as CopiedTableDef[];
    return defs.map((def) => {
      const columns = JSON.parse(def.columns) as string[];
      const kind = def.reference!;
      const now = this.sql.exec(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`, def.name).toArray()[0] as
        | { sql: string }
        | undefined;
      if (now?.sql !== def.ddl) {
        return { table: def.name, kind, snapshotRows: Number(def.row_count), missing: 0, changed: 0, changedColumns: {}, extra: 0, ddlChanged: true };
      }
      const copy = copyRowsTable(def.ord);
      const r = this.sql.exec(referenceCompareSql(copy, def.name, columns)).one() as Record<string, number>;
      const changedColumns: Record<string, number> = {};
      columns.forEach((col, i) => {
        if (Number(r[`d${i}`]) > 0) changedColumns[col] = Number(r[`d${i}`]);
      });
      const extra = (this.sql.exec(referenceExtraSql(copy, def.name), Number(def.horizon)).one() as { n: number }).n;
      return {
        table: def.name, kind, snapshotRows: Number(r.snapshotRows), missing: Number(r.missing),
        changed: Number(r.changed), changedColumns, extra: Number(extra), ddlChanged: false,
      };
    });
  }

  private hasCopyTable(): boolean {
    return tableExists(this.sql, COPY_TABLE);
  }

  /**
   * Copy every dumped table into a fresh snapshot (#2868), and return the cursor of its first page
   * and how many tables it holds. One synchronous transaction, so no write lands between two
   * tables' reads. A snapshot a copy left unfinished is dropped before it (`dropLeftoverSnapshot`,
   * #3422); the drop here only catches one a concurrent first page made in between.
   *
   * #3325: under `on`, a by-reference table is not copied; its horizon (largest rowid) and row
   * count are recorded instead, which costs no row written. Under `verify` it is copied as before,
   * each row at its source rowid, so the last page can compare it with the live table.
   */
  private snapshotDirectory(mode: DirectoryCopyByReference): { cursor: DirectoryDumpCursor; tables: number } {
    const copyId = crypto.randomUUID();
    const capturedAt = new Date().toISOString();
    return this.ctx.storage.transactionSync(() => {
      this.dropDirectorySnapshot();
      this.sql.exec(`CREATE TABLE ${COPY_TABLE} (copy_id TEXT NOT NULL, captured_at TEXT NOT NULL, mode TEXT NOT NULL)`);
      this.sql.exec(`INSERT INTO _directory_copy (copy_id, captured_at, mode) VALUES (?, ?, ?)`, copyId, capturedAt, mode);
      this.sql.exec(
        `CREATE TABLE ${COPY_TABLES_TABLE} (ord INTEGER PRIMARY KEY, name TEXT NOT NULL, ddl TEXT NOT NULL, columns TEXT NOT NULL,
           reference TEXT, horizon INTEGER, row_count INTEGER, touched INTEGER)`,
      );
      const defs = this.dumpTableDefs();
      defs.forEach(({ name, sql }, ord) => {
        const probe = this.sql.exec(`SELECT * FROM "${name}" WHERE 0`);
        probe.toArray();
        const columns = probe.columnNames;
        const where = directoryDumpWhere(name);
        const reference = mode === 'off' ? undefined : DIRECTORY_COPY_BY_REFERENCE[name]?.kind;
        let horizon: number | null = null;
        let rowCount: number | null = null;
        if (reference) {
          const r = this.sql.exec(`SELECT coalesce(max(rowid), 0) AS h, count(*) AS n FROM "${name}" WHERE ${where}`).one() as {
            h: number;
            n: number;
          };
          horizon = Number(r.h);
          rowCount = Number(r.n);
        }
        if (!reference || mode === 'verify') {
          // Untyped columns: no affinity, so every value is copied exactly as the table holds it.
          const neutral = columns.map((_, i) => `c${i}`).join(', ');
          this.sql.exec(`CREATE TABLE "${copyRowsTable(ord)}" (${neutral})`);
          // A by-reference table under `verify` keeps each row at its source rowid, for the last page's join.
          const rows = reference ? `(rowid, ${neutral}) SELECT rowid, *` : 'SELECT *';
          this.sql.exec(`INSERT INTO "${copyRowsTable(ord)}" ${rows} FROM "${name}" WHERE ${where}`);
        }
        this.sql.exec(
          `INSERT INTO _directory_copy_tables (ord, name, ddl, columns, reference, horizon, row_count) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ord, name, sql, JSON.stringify(columns), reference ?? null, horizon, rowCount,
        );
      });
      return { cursor: { copyId, ord: 0, after: 0 }, tables: defs.length };
    });
  }

  /**
   * #3422: drop the snapshot a copy left unfinished, one table per turn. Writes with no `await`
   * between them commit as one transaction, so each drop is followed by a timer, which ends the turn
   * and commits it. The snapshot's own transaction then has nothing left to drop. A failed
   * snapshot rolls back only its own writes, so the leftover stays gone.
   */
  private async dropLeftoverSnapshot(): Promise<void> {
    const tables = this.sql
      .exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB ?`, COPY_GLOB)
      .toArray() as unknown as { name: string }[];
    for (const { name } of tables) {
      this.sql.exec(`DROP TABLE IF EXISTS "${name}"`);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  private dropDirectorySnapshot(): void {
    const tables = this.sql
      .exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB ?`, COPY_GLOB)
      .toArray() as unknown as { name: string }[];
    for (const { name } of tables) this.sql.exec(`DROP TABLE IF EXISTS "${name}"`);
  }

  /**
   * The tables a dump carries, by name. Not the runtime's own (`isRuntimeTable`; the #1764
   * backfill's alarm creates `_cf_METADATA`), which are not the directory's and which it refuses
   * to drop on restore. Nor the routing read model's (#3395), which record what KV holds.
   */
  private dumpTableDefs(): { name: string; sql: string }[] {
    return (this.sql
      .exec(
        `SELECT name, sql FROM sqlite_master
          WHERE type = 'table' AND name NOT GLOB 'sqlite_*'
            AND name NOT GLOB ? AND name NOT GLOB ? AND name NOT GLOB ? AND name NOT GLOB ? AND sql IS NOT NULL
          ORDER BY name`,
        COPY_GLOB,
        // #3395: the read model's ledger describes KV, not the directory (route-read-model-publisher.ts).
        ROUTE_READ_MODEL_TABLE_GLOB,
        // K-68 step 3b: the dual-write's queue and version describe the objects (directory-mirror.ts).
        DIRECTORY_MIRROR_TABLE_GLOB,
        // #3494: a restore being staged is the next directory, not this one.
        RESTORE_GLOB,
      )
      .toArray() as unknown as { name: string; sql: string }[])
      .filter(({ name }) => !isRuntimeTable(name));
  }


  /**
   * Replace the directory with a dump — the break-glass write half (#40).
   *
   * Drop-then-load in one transaction, with `defer_foreign_keys` as `ScopeDO.importDump` has it:
   * the dump is ordered by table NAME (which says nothing about foreign keys — a `tenants` row
   * can name another as `provisioned_by_tenant`), and the DROPs themselves perform an implicit
   * DELETE that a populated child table would refuse. Deferral holds every check to commit, by
   * which point the old rows are gone and the new ones are all in.
   *
   * The dump contributes rows only (#1912, extending #1898's spine rule to every table). Every
   * directory table is built by the pass a construction runs, from `DIRECTORY_DDL`, and never
   * from the dump's DDL: these are the platform's own registries, so a dump's `DEFAULT 1` on
   * `verticals.tenant_provisioner`, a `COLLATE NOCASE` on `tenants.slug` or an extra table that
   * `REFERENCES tenants` would otherwise decide how the platform behaves after the restore. A
   * copy taken before a directory migration carries the OLD shape; its rows go in by column
   * name, so a column it lacks takes the running code's default, and the legacy rows it may hold
   * are filled in afterwards, inside the same transaction. A refusal anywhere in it leaves the
   * directory as it was.
   */
  async importDump(tables: ScopeDumpTable[], audit?: AdminEntryInput): Promise<void> {
    assertLoadableDirectoryDump(tables);
    await this.loadDump(tables, audit);
  }

  /**
   * The load both restores run (#3494): `importDump`'s, over rows handed in whole, and
   * `commitStagedRestore`'s, over rows read from the stage a batch at a time. The tables have
   * been held to `assertLoadableDirectoryDump` before they reach it.
   */
  private async loadDump(
    tables: readonly { name: string; ddl: string; columns: string[]; rows: DirectoryDumpRows }[],
    audit: AdminEntryInput | undefined,
    opts: { requireEmpty?: boolean } = {},
  ): Promise<void> {
    await this.ctx.storage.transaction(async () => {
      // The log is replaced: the next start reads it whole (`catchUpStampAfter`).
      this.ctx.storage.kv.delete(CATCH_UP_STAMP_KEY);
      // #3494: the paged restore's consent, judged in the unit that replaces the directory. Its pages
      // took a while to stage, and a tenant created meanwhile is not one anyone agreed to drop.
      if (opts.requireEmpty && this.sql.exec('SELECT 1 FROM tenants LIMIT 1').toArray().length > 0) {
        throw substratError('conflict', RESTORE_OVERWRITE_REFUSAL);
      }
      // K-68 step 3e: a tenant on its own object is not in a dump's past; flip every one off first.
      if (cutoverLive(this.sql)) {
        throw substratError('conflict', 'a tenant’s directory reads are cut over to its own object (K-68 step 3e): flip every tenant off before a restore');
      }
      // #1713: the epoch this directory was in, read before the drops take it.
      const epochBefore = this.lifecycleEpoch();
      // #4828 (1): the revocations this directory holds, read before the drops take them, and applied
      // again once the dump has landed: a copy older than a revoke never brings it back.
      const revocations = this.sql.exec(HELD_CONNECTION_REVOCATIONS_SQL).toArray() as unknown as HeldConnectionRevocation[];
      // The key tombstones too: a key shredded after the copy was taken stays shredded.
      const tombstones: HeldKeyTombstones = {
        subjects: this.sql.exec(HELD_SUBJECT_KEY_TOMBSTONES_SQL).toArray() as unknown as HeldKeyTombstones['subjects'],
        archives: this.sql.exec(HELD_ADMIN_ARCHIVE_KEY_TOMBSTONES_SQL).toArray() as unknown as HeldKeyTombstones['archives'],
        // And the erasures still owed, which may have no tombstone yet.
        owed: this.sql.exec(HELD_OWED_ERASURES_SQL).toArray() as unknown as NonNullable<HeldKeyTombstones['owed']>,
        dependents: this.sql.exec(HELD_DEPENDENT_ERASURES_SQL).toArray() as unknown as NonNullable<HeldKeyTombstones['dependents']>,
        // And the copy fence: no scope's erasure epoch falls back to the copy's.
        epochs: this.sql.exec(HELD_SCOPE_EPOCHS_SQL).toArray() as unknown as NonNullable<HeldKeyTombstones['epochs']>,
      };
      this.sql.exec('PRAGMA defer_foreign_keys = ON');
      // The runtime's own tables stay: dropping one is refused (SQLITE_AUTH), as `exportDump` says.
      // The routing read model's ledger survives too (#3395): it says what KV holds, which the
      // restore does not change, and the re-publish below needs it to delete what KV no longer may.
      const existing = this.sql
        .exec(
          `SELECT name FROM sqlite_master
            WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB ? AND name NOT GLOB ?
              AND name NOT GLOB ?`,
          ROUTE_READ_MODEL_TABLE_GLOB,
          // K-68 step 3b: the dual-write's version must never go back, so its tables survive too.
          DIRECTORY_MIRROR_TABLE_GLOB,
          // #3494: a staged restore is read by this very load, so its stage outlives the drops.
          RESTORE_GLOB,
        )
        .toArray() as unknown as { name: string }[];
      for (const { name } of existing) if (!isRuntimeTable(name)) this.sql.exec(`DROP TABLE IF EXISTS "${name}"`);
      // Every table from this code's DDL, onto an empty directory, so none of the pass's
      // rebuilds fires (each would reach `transactionSync`, which this async transaction cannot
      // hold): every table is created on the current shape.
      this.buildDirectorySchema({ holdSwitchRecords: [] });
      // #3395: the dropped tables took their triggers with them. Back before the load, so the
      // rows the dump brings in are captured like any other write.
      this.routePublisher?.install();
      // Refuses a table this code does not build, adds unknown columns bare, loads the rows by
      // name, then the legacy scope and #1674 backfills, all inside this transaction.
      loadDirectoryDump(tables, {
        columnsOf: (name) => doBuiltColumnsOf(this.sql, name),
        exec: (sql) => this.sql.exec(sql),
        now: () => new Date().toISOString(),
        maxColumns: DO_SQL_LIMITS.columns,
        insert: (sql, rows) => {
          for (const row of rows) this.sql.exec(sql, ...(row as unknown[]));
        },
      });
      reapplyConnectionRevocations((sql, ...params) => this.sql.exec(sql, ...params).rowsWritten, revocations);
      // #37: the epoch raise and the held rows are written before the mirror's triggers are back (below), so no
      // change is sent for them; `markRestored` starts a new refill of every tenant object instead, and that
      // refill carries the raised epochs (directory-backfill.test.ts holds it), so no object keeps a lower fence.
      reapplyKeyTombstones((sql, ...params) => this.sql.exec(sql, ...params).rowsWritten, tombstones);
      // #1713: a restore is a new history. Its lifecycle counters went back with it, so it
      // mints an epoch newer than the one this store was in — and than any minted on a store it
      // no longer remembers (a fresh directory restored from a copy), since an epoch is a time.
      // A dump never carries one (`exportDump`); a hand-made dump that does is outranked too.
      // Every deployment then takes this history's deliveries, whatever its counters say.
      this.sql.exec(
        "INSERT OR REPLACE INTO lifecycle_revisions (subject, revision) VALUES ('directory:epoch', ?)",
        Math.max(epochBefore + 1, this.lifecycleEpoch() + 1, Date.now()),
      );
      // Append the restore's own row after the dump rows have landed in the rebuilt
      // admin table, inside this same import transaction.
      if (audit) this.recordAdmin(audit);
      // #3395: every key the restored directory routes, and every key KV was given before it —
      // a route the restored directory does not hold is deleted, not left serving.
      this.routePublisher?.markAll();
      // K-68 step 3b: the triggers went with the tables. Back AFTER the load, so the restore writes
      // what it wrote before; the objects now differ from the restored directory, which is recorded
      // for 3c's backfill to fill again, not sent row by row.
      this.directoryMirror?.install();
      this.directoryMirror?.markRestored();
      // K-68 step 3e: the cut-over's triggers went with the cut-over tables.
      this.directoryCutover?.install();
    });
    // A restore is a new #1764 backfill episode. It replaced the data the old failure count and
    // backoff were about, so neither may delay or silence it: the count is cleared and the next
    // batch armed outright, a pause away. (An ordinary construction keeps a pending alarm; this
    // does not.) A dump taken before the backfill lands unsplit versions, so it runs again.
    // The restore has committed by now, so failing to arm must not report it as failed: the
    // next construction arms the backfill, since it finds none set.
    try {
      await this.ctx.storage.delete(BACKFILL_FAILURES_KEY);
      if (versionsAwaitSplit(this.kernelSql) || versionsAwaitDigest(this.kernelSql)) {
        await setAlarmAfterRunning(this.ctx.storage, Date.now() + BACKFILL_PAUSE_MS);
      }
    } catch (err) {
      console.error('substrat: the restore committed, but its version-migrations backfill was not armed', err);
    }
  }

  // -- paged restore (#3494) ----------------------------------------------------

  /**
   * Stage one page of a directory copy for `commitStagedRestoreAndAudit` (#3494). A copy of today's
   * directory is hundreds of megabytes, and one RPC carries 32 MiB, so a restore hands its pages
   * over one call at a time. The rows go into this store's own stage tables, untyped, so every cell
   * is kept as it arrived; nothing of the directory is touched until the commit.
   *
   * Pages arrive in order from 0. A page already staged answers `staged: false` and changes
   * nothing, so a retried page is harmless; one that skips ahead is refused. A table's DDL and
   * columns are held to what its first page carried, since a copy is of one instant. Page 0 of
   * another restore is refused while this stage is being written to; a stage left idle for
   * `RESTORE_STAGE_MAX_AGE_MS` was abandoned, and is dropped for the new one.
   */
  async stageRestorePage(stageId: string, seq: number, tables: ScopeDumpTable[]): Promise<{ staged: boolean }> {
    if (typeof stageId !== 'string' || stageId.length === 0) throw substratError('validation_failed', 'a restore stage needs an id');
    if (!Number.isSafeInteger(seq) || seq < 0) throw substratError('validation_failed', 'a restore page is numbered from 0');
    // The identifiers reach SQL below as text, so they are held to the replay rules first.
    assertLoadableDirectoryDump(tables);
    await this.restoreCleanup;
    const held = this.restoreHead();
    if (seq === 0 && held?.stageId !== stageId) {
      if (held && Date.now() - Date.parse(held.touchedAt) <= RESTORE_STAGE_MAX_AGE_MS) {
        throw substratError('conflict', RESTORE_STAGE_IN_PROGRESS);
      }
      // What an abandoned restore staged can be a whole directory: dropped a table a turn (#3422),
      // never inside the transaction that opens the new stage.
      await this.dropRestoreStage();
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(`CREATE TABLE ${RESTORE_TABLE} (stage_id TEXT NOT NULL, next_seq INTEGER NOT NULL, touched_at TEXT NOT NULL)`);
        this.sql.exec(
          `CREATE TABLE ${RESTORE_TABLES_TABLE} (ord INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, ddl TEXT NOT NULL,
             columns TEXT NOT NULL, row_count INTEGER NOT NULL)`,
        );
        this.sql.exec(`INSERT INTO ${RESTORE_TABLE} (stage_id, next_seq, touched_at) VALUES (?, 0, ?)`, stageId, new Date().toISOString());
      });
    }
    return this.ctx.storage.transactionSync(() => {
      const head = this.restoreHead();
      if (head?.stageId !== stageId) throw substratError('precondition_failed', RESTORE_STAGE_GONE);
      if (seq < head.nextSeq) return { staged: false };
      if (seq > head.nextSeq) throw substratError('precondition_failed', `restore page ${seq} arrived before page ${head.nextSeq}`);
      for (const t of tables) {
        const columns = JSON.stringify(t.columns);
        const found = this.sql
          .exec(`SELECT ord, ddl, columns FROM ${RESTORE_TABLES_TABLE} WHERE name = ?`, t.name)
          .toArray()[0] as { ord: number; ddl: string; columns: string } | undefined;
        let ord: number;
        if (!found) {
          ord = Number((this.sql.exec(`SELECT COUNT(*) AS n FROM ${RESTORE_TABLES_TABLE}`).one() as { n: number }).n);
          this.sql.exec(
            `INSERT INTO ${RESTORE_TABLES_TABLE} (ord, name, ddl, columns, row_count) VALUES (?, ?, ?, ?, 0)`,
            ord, t.name, t.ddl, columns,
          );
          // Untyped columns: no affinity, so a cell is stored exactly as it came.
          this.sql.exec(`CREATE TABLE "${restoreRowsTable(ord)}" (${t.columns.map((_, i) => `c${i}`).join(', ')})`);
        } else if (found.ddl !== t.ddl || found.columns !== columns) {
          throw substratError('precondition_failed', `table ${t.name} changed between the copy's pages; nothing more was staged`);
        } else {
          ord = Number(found.ord);
        }
        const insert = `INSERT INTO "${restoreRowsTable(ord)}" VALUES (${t.columns.map(() => '?').join(', ')})`;
        for (const row of t.rows) {
          if (row.length !== t.columns.length) {
            throw substratError('validation_failed', `a row of ${t.name} holds ${row.length} cells for ${t.columns.length} columns`);
          }
          this.sql.exec(insert, ...(row as unknown[]));
        }
        this.sql.exec(`UPDATE ${RESTORE_TABLES_TABLE} SET row_count = row_count + ? WHERE ord = ?`, t.rows.length, ord);
      }
      this.sql.exec(`UPDATE ${RESTORE_TABLE} SET next_seq = ?, touched_at = ?`, seq + 1, new Date().toISOString());
      return { staged: true };
    });
  }

  /**
   * Replace the directory with the copy staged under `stageId` (#3494): `importDump`'s load, its
   * rows read from the stage a batch at a time rather than handed over whole, in the same one
   * transaction with the same refusals, epoch and audit row. `overwrite` is the caller's consent to
   * replace a directory holding tenants; without it one that holds any is refused (`conflict`)
   * inside that transaction, before the first drop. A refused or failed load leaves the
   * directory as it was, and keeps the stage. The stage is dropped after the load commits, a table
   * a turn: dropped inside it, it would be a second directory's worth of work in the one unit.
   */
  async commitStagedRestore(
    stageId: string,
    audit?: AdminEntryInput,
    opts: { overwrite?: boolean } = {},
  ): Promise<{ tables: number; rows: number }> {
    await this.restoreCleanup;
    if (this.restoreHead()?.stageId !== stageId) throw substratError('precondition_failed', RESTORE_STAGE_GONE);
    const staged = this.sql
      .exec(`SELECT ord, name, ddl, columns, row_count FROM ${RESTORE_TABLES_TABLE} ORDER BY ord`)
      .toArray() as unknown as { ord: number; name: string; ddl: string; columns: string; row_count: number }[];
    const tables = staged.map((t) => ({
      name: t.name,
      ddl: t.ddl,
      columns: JSON.parse(t.columns) as string[],
      rows: this.stagedRestoreRows(Number(t.ord), Number(t.row_count), (JSON.parse(t.columns) as string[]).length),
    }));
    assertLoadableDirectoryDump(tables);
    // Without `overwrite`, a directory that holds a tenant now is refused, and the stage kept.
    await this.loadDump(tables, audit, { requireEmpty: opts.overwrite !== true });
    try {
      await this.dropRestoreStage();
    } catch (err) {
      // The restore has committed; a stage left behind is dropped by the next restore's first page.
      console.error('substrat: the directory restore committed, but its stage was not dropped', err);
    }
    return { tables: tables.length, rows: tables.reduce((n, t) => n + t.rows.length, 0) };
  }

  /** Drop the stage of a restore that gave up (#3494), if it is still `stageId`'s. */
  async discardStagedRestore(stageId: string): Promise<{ discarded: boolean }> {
    await this.restoreCleanup;
    if (this.restoreHead()?.stageId !== stageId) return { discarded: false };
    await this.dropRestoreStage();
    return { discarded: true };
  }

  /** The restore this directory has staged (#3494), or null. */
  private restoreHead(): { stageId: string; nextSeq: number; touchedAt: string } | null {
    if (!tableExists(this.sql, RESTORE_TABLE)) return null;
    const row = this.sql.exec(`SELECT stage_id, next_seq, touched_at FROM ${RESTORE_TABLE}`).toArray()[0] as
      | { stage_id: string; next_seq: number; touched_at: string }
      | undefined;
    return row ? { stageId: row.stage_id, nextSeq: Number(row.next_seq), touchedAt: row.touched_at } : null;
  }

  /**
   * Drop a restore's stage, one table per turn (#3422's reason: a stage can hold a whole directory).
   * The head first, so a drop cut off part-way leaves no stage that refuses the next restore, only
   * rows tables its first page drops.
   *
   * Each drop yields a turn, and another call can run in it, so drops are chained on
   * `restoreCleanup` and every stage door awaits that before it reads the head: a new stage is never
   * opened while an earlier cleanup still holds a list of tables to drop.
   */
  private dropRestoreStage(): Promise<void> {
    const run = this.restoreCleanup.then(() => this.dropRestoreStageTables());
    this.restoreCleanup = run.catch(() => undefined);
    return run;
  }

  private async dropRestoreStageTables(): Promise<void> {
    const tables = this.sql
      .exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB ? ORDER BY name = ? DESC, name`, RESTORE_GLOB, RESTORE_TABLE)
      .toArray() as unknown as { name: string }[];
    for (const { name } of tables) {
      this.sql.exec(`DROP TABLE IF EXISTS "${name}"`);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  /**
   * One staged table's rows, in the order they were staged, a batch at a time (#3494). A batch is
   * bounded by bytes as well as rows: a staged `vertical_versions` row is a whole pushed manifest,
   * so 200 of them could be more than the isolate. Each batch's rows are sized in SQLite first
   * (rowids and lengths only), then read up to `RESTORE_READ_BATCH_BYTES`; a single larger row is
   * read alone. Each iteration reads from the start, so the rows can be walked more than once.
   */
  private stagedRestoreRows(ord: number, count: number, columns: number): DirectoryDumpRows {
    const sql = this.sql;
    const table = `"${restoreRowsTable(ord)}"`;
    const size = Array.from({ length: columns }, (_, i) => `COALESCE(LENGTH(CAST(c${i} AS BLOB)), 0)`).join(' + ') || '0';
    return {
      length: count,
      *[Symbol.iterator]() {
        let after = 0;
        for (;;) {
          const sized = sql
            .exec(`SELECT rowid AS r, ${size} AS b FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`, after, RESTORE_READ_BATCH)
            .toArray() as { r: number; b: number }[];
          if (sized.length === 0) return;
          let upTo = Number(sized[0]!.r);
          let bytes = Number(sized[0]!.b);
          for (const { r, b } of sized.slice(1)) {
            if (bytes + Number(b) > RESTORE_READ_BATCH_BYTES) break;
            bytes += Number(b);
            upTo = Number(r);
          }
          // Read whole before yielding: the load writes between yields, and no cursor is held open across them.
          const batch = Array.from(sql.exec(`SELECT * FROM ${table} WHERE rowid > ? AND rowid <= ? ORDER BY rowid`, after, upTo).raw(), (row) => row as unknown[]);
          for (const row of batch) yield row;
          after = upTo;
        }
      },
    };
  }

  // -- tenant registry (control-plane.md §4.1) --------------------------------

  private mapTenant(r: TenantRow): Tenant {
    return {
      id: r.tenant_id,
      slug: r.slug,
      name: r.name,
      status: r.status,
      createdAt: r.created_at,
      deletingAt: r.deleting_at ?? null,
      provisionedByTenant: r.provisioned_by_tenant ?? null,
    } as Tenant;
  }

  private readTenant(tenantId: string): Tenant | undefined {
    const row = this.sql
      .exec('SELECT * FROM tenants WHERE tenant_id = ?', tenantId)
      .toArray()[0] as TenantRow | undefined;
    return row ? this.mapTenant(row) : undefined;
  }

  /**
   * Idempotent on the id; return the new tenant, or null if it already existed. `audit` is the
   * coordinator's row, written in the insert's unit with the tenant as its `after`.
   */
  createTenant(
    id: string,
    slug: string,
    name: string,
    createdAt: string,
    provisionedByTenant: string | null = null,
    audit?: AdminEntryInput,
  ): Tenant | null | Promise<Tenant | null> {
    const claims = this.tenantClaims();
    if (claims) return this.createTenantClaimed(claims, id, slug, name, createdAt, provisionedByTenant, audit);
    return this.createTenantJudged(id, slug, name, createdAt, provisionedByTenant, audit);
  }

  /**
   * K-68 step 3f, part B2: the registry the directory asks to decide a tenant's creation and removal, or
   * null while `DIRECTORY_TENANT_CLAIMS` leaves them to this copy. Switched on with no registry bound, it
   * refuses rather than decide on the copy: a uniqueness the owner moved to the registry is never quietly
   * judged here again.
   */
  /** K-68 3f, B2: tenants whose reap is between its judgement and its end, with the registry asked meanwhile. */
  private readonly retiringTenants = new Set<string>();

  private tenantClaims(): TenantClaimsPort | null {
    if (parseTenantClaims(Reflect.get(this.env as object, 'DIRECTORY_TENANT_CLAIMS')) === 'copy') return null;
    const port = durableTenantClaims(this.env);
    if (!port) throw substratError('unavailable', 'DIRECTORY_TENANT_CLAIMS=registry, but no directory registry is bound');
    return port;
  }

  /**
   * K-68 step 3f, part B2 (`directory-tenant-claims.ts`): the registry leases the id and the slug first, the
   * row is written here, then the registry confirms. A retry of a create that wrote its row confirms what
   * a crash between the two left leased.
   */
  private async createTenantClaimed(
    claims: TenantClaimsPort,
    id: string,
    slug: string,
    name: string,
    createdAt: string,
    provisionedByTenant: string | null,
    audit?: AdminEntryInput,
  ): Promise<Tenant | null> {
    const confirm = async (): Promise<void> => {
      const { confirmed, refusals } = await confirmTenantKeys(claims, { tenantId: id, slug });
      if (!confirmed) console.error(JSON.stringify({ msg: 'directory: the registry did not confirm a new tenant’s claims', tenantId: id, refusals }));
    };
    const held = this.readTenant(id);
    if (held) {
      // A retry confirms what a crash left leased, but never for a tenant the registry removed: its id stays a
      // tombstone and its slug free. A reaped row says so here; otherwise the registry is asked (the copy's row
      // can lag a cut-over tenant's), and the confirm itself stops at a removed id. A `deleting` tenant the
      // registry has not removed keeps its claims, so an un-delete finds them held.
      if (held.slug === slug && held.status !== 'reaped' && !(await claims.tenantRetired(id))) await confirm();
      return null; // idempotent — nothing created
    }
    // This copy's own refusal first: it keeps its unique slug until it is dropped, and asking it costs no lease.
    this.refuseTakenSlug(slug);
    await leaseTenantKeys(claims, { tenantId: id, slug, leaseMs: TENANT_CLAIM_LEASE_MS });
    let created: Tenant | null;
    try {
      // Judged again: other calls ran while the registry answered.
      created = await this.createTenantJudged(id, slug, name, createdAt, provisionedByTenant, audit);
    } catch (err) {
      await this.settleLostTenantLease(claims, id, slug);
      throw err;
    }
    if (created) {
      await confirm();
      return created;
    }
    // A create of the same id wrote its row while the registry answered (the input gate opens across the call).
    await this.settleLostTenantLease(claims, id, slug, confirm);
    return null;
  }

  /**
   * What a create whose row was not written does with its leases. Both leases carry the tenant's one claim
   * id, so a concurrent create of the same id leased the same id claim: once its row is written the id is
   * its, and only this create's own slug is released. A row with this slug is the same create retried, and
   * is confirmed. No row at all: nothing holds either lease but this create, and both go.
   */
  private async settleLostTenantLease(
    claims: TenantClaimsPort,
    id: string,
    slug: string,
    confirm?: () => Promise<void>,
  ): Promise<void> {
    const row = this.readTenant(id);
    if (!row) return releaseTenantKeys(claims, { tenantId: id, slug });
    if (row.slug === slug) return confirm?.();
    await claims.releaseClaim(tenantClaimKeys(id, slug).slug).catch(() => undefined);
  }

  /** #2556: the refusal never names the owner. Another tenant holds it, and the text reaches whoever asked. */
  private refuseTakenSlug(slug: string): void {
    const slugOwner = this.sql
      .exec('SELECT tenant_id FROM tenants WHERE slug = ?', slug)
      .toArray()[0] as { tenant_id: string } | undefined;
    if (slugOwner) {
      throw substratError('conflict', `tenant slug '${slug}' is already taken (slugs are unique)`);
    }
  }

  private createTenantJudged(
    id: string,
    slug: string,
    name: string,
    createdAt: string,
    provisionedByTenant: string | null = null,
    audit?: AdminEntryInput,
  ): Tenant | null | Promise<Tenant | null> {
    if (this.readTenant(id)) return null; // idempotent — nothing created
    return this.withRelatives(provisionedByTenant ? [provisionedByTenant] : [], ([manager]) => {
      refuseUnderDeletedManager(manager, id, 'created');
      return this.createTenantHere(id, slug, name, createdAt, provisionedByTenant, audit);
    });
  }

  private createTenantHere(
    id: string,
    slug: string,
    name: string,
    createdAt: string,
    provisionedByTenant: string | null,
    audit?: AdminEntryInput,
  ): Tenant | null {
    if (this.readTenant(id)) return null; // asked again: `withRelatives` may have waited
    // Checked explicitly rather than left to `INSERT OR IGNORE` + the
    // `tenants_slug` UNIQUE index: OR IGNORE would swallow a collision from a
    // DIFFERENT id and report the create as idempotent, silently not creating the
    // tenant the caller asked for. Fail closed instead.
    this.refuseTakenSlug(slug);
    // D-88: a tenant provisioned under a held or paused team is held or paused with it: it takes its
    // payer's hold and pause.
    this.writeAndAudit(() => this.sql.exec(
      `INSERT INTO tenants (tenant_id, slug, name, status, created_at, provisioned_by_tenant, serving_held_until, background_paused_until)
       VALUES (?, ?, ?, 'active', ?, ?, (SELECT serving_held_until FROM tenants WHERE tenant_id = ${payerSql('?')}),
               (SELECT background_paused_until FROM tenants WHERE tenant_id = ${payerSql('?')}))`,
      id,
      slug,
      name,
      createdAt,
      provisionedByTenant,
      provisionedByTenant,
      provisionedByTenant,
    ).rowsWritten > 0, audit && (() => ({ ...audit, after: this.readTenant(id) })));
    return this.readTenant(id) ?? null;
  }

  // -- K-68 step 3e, the eighteenth family: the tenant's own row and its bindings (`directory-tenant-row.ts`) --
  // A cut-over tenant's name, status, serving hold and peer bindings are judged here, on this copy brought
  // level, and written in its own object first. Its creation stays here: the id and the slug are claims.

  /** Whether the tenant's own row is its object's. */
  private tenantRowCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, TENANTS) ?? false;
  }

  /** Inside `scopeStep`: a later judgement here needs the row this writes, so the copy is marked behind until it holds it. */
  private tenantRowFirst<T extends TenantRowOpResult['row']>(tenantId: string, op: TenantRowOp): Promise<T> {
    return this.directoryCutover!.scopeWrite<TenantRowOpResult>(tenantId, { kind: 'tenantRow', op }).then((r) => r.row as T);
  }

  private tenantRowRead(tenantId: string): Promise<(TenantRow & { serving_held_until: string | null; background_paused_until?: string | null; egress_policies?: string | null }) | null> {
    return this.directoryCutover!.tupleRead(tenantId, { kind: 'tenantRow' });
  }

  /** A read of this copy that joins the registry's rows, brought level first where an owed write left it behind. */
  private whenLevel<T>(tenantId: string, read: () => T): T | Promise<T> {
    return this.directoryCutover?.scopesBehind(tenantId) ? this.scopeStep(tenantId, async () => read()) : read();
  }

  /**
   * K-68 step 3f: the tenant's own row as a judgment in a scope step reads it. Where the row is its object's
   * (the eighteenth family) it is read there, so no judgment of a cut-over tenant needs this directory's copy
   * of it, which 3f drops; else from this copy. Level either way: the step drained what the object owed.
   */
  private async tenantJudged(tenantId: string): Promise<Tenant | undefined> {
    if (!this.tenantRowCutOver(tenantId)) return this.readTenant(tenantId);
    const row = await this.tenantRowRead(tenantId);
    return row ? this.mapTenant(row) : undefined;
  }

  /** The tenants `tenantId` provisioned, by id. A tenant's provisioner never changes, so this copy's ids are always right. */
  private managedIds(tenantId: string): string[] {
    return (this.sql.exec('SELECT tenant_id FROM tenants WHERE provisioned_by_tenant = ? ORDER BY tenant_id', tenantId).toArray() as { tenant_id: string }[])
      .map((r) => r.tenant_id);
  }

  /**
   * Judge and write one tenant on the rows of its relatives: its manager, or the tenants it manages. `fn`
   * runs with nothing between those reads and its write. A relative whose own object may hold a status this
   * copy does not (`scopesBehind`) is read there, inside one exclusive step.
   */
  private withRelatives<T>(ids: readonly string[], fn: (rows: (Tenant | undefined)[]) => T): T | Promise<T> {
    if (!ids.some((id) => this.directoryCutover?.scopesBehind(id))) return fn(ids.map((id) => this.readTenant(id)));
    return this.exclusive(async () => fn(await this.relativesJudged(ids)));
  }

  /** `withRelatives`' rows, for a caller already inside an exclusive step. */
  private async relativesJudged(ids: readonly string[]): Promise<(Tenant | undefined)[]> {
    const rows: (Tenant | undefined)[] = [];
    for (const id of ids) rows.push(this.directoryCutover?.scopesBehind(id) ? await this.tenantJudged(id) : this.readTenant(id));
    return rows;
  }

  /** The relatives a move to `status` is judged on: into `deleting` the tenants it manages, out of it its manager. */
  private statusRelatives(tenantId: string, status: TenantStatus): string[] {
    if (status === 'deleting') return this.managedIds(tenantId);
    const manager = this.readTenant(tenantId)?.provisionedByTenant;
    return manager ? [manager] : [];
  }

  /** K-68 step 3f: one tenant's scopes as a judgment in a scope step reads them: its object's where they are its object's, else this copy's. */
  private async scopesJudged(tenantId: string, filter: { status?: string[] } = {}): Promise<ScopeRow[]> {
    if (!this.scopesCutOver(tenantId)) return listScopesIn(this.sql, { ...filter, tenantId });
    return this.scopeRead<ScopeRow[]>(tenantId, { kind: 'scopes', filter: { ...filter, tenantId } });
  }

  /** Throw if absent; else UPDATE and return the previous status, which `audit`'s `before` records. */
  setTenantStatus(tenantId: string, status: TenantStatus, audit?: AdminEntryInput): string | Promise<string> {
    // K-68 step 3f, part B2: a tenant the registry has removed (its id tombstoned, its slug freed) cannot
    // leave `deleting`: the registry does not take it back.
    // Asked of every move but into `deleting`: the copy's row may lag a cut-over tenant's, and the move is rare.
    const claims = status !== 'deleting' ? this.tenantClaims() : null;
    if (claims) {
      return this.refuseRetiredUndelete(claims, tenantId).then(() => this.setTenantStatusJudged(tenantId, status, audit));
    }
    return this.setTenantStatusJudged(tenantId, status, audit);
  }

  /**
   * Refuse an un-delete of a tenant whose removal the registry has decided, or is deciding now: a reap holds
   * `retiringTenants` across its call to the registry, so an un-delete crossing that wait is refused too.
   */
  private async refuseRetiredUndelete(claims: TenantClaimsPort, tenantId: string): Promise<void> {
    const refuse = () => substratError('conflict', `tenant ${tenantId} cannot be un-deleted: the registry has removed it, so only its reap can follow`);
    if (this.retiringTenants.has(tenantId)) throw refuse();
    if (await claims.tenantRetired(tenantId)) throw refuse();
    if (this.retiringTenants.has(tenantId)) throw refuse();
  }

  private setTenantStatusJudged(tenantId: string, status: TenantStatus, audit?: AdminEntryInput): string | Promise<string> {
    const armDeleting = (before: string, now: number): string => {
      if (status === 'deleting') {
        const dueAt = this.autoReapAt('TENANT_RETENTION_DAYS', now);
        // #4379: the removal of its studio workspace with it, in one handoff, so a tenant reap is never
        // armed without it. It waits for the reap, and a deployment with no studio drops it.
        if (dueAt !== undefined) this.armTenantDueWork(tenantId, [{ kind: 'tenant', unit: tenantId, dueAt }, { kind: 'studio', unit: tenantId, dueAt }]);
      }
      return before;
    };
    // Entering `deleting` stamps deleting_at, so the grace-window sweep can age tenants (§4.8); leaving it
    // (an un-delete) clears it — the same shape transitionScope uses for archived_at.
    const deletingAt = (now: number) => (status === 'deleting' ? new Date(now).toISOString() : null);
    if (this.lifecycleCutOver(tenantId)) {
      // K-68: counted in the tenant's object first, judged here in the same exclusive step; the row is written there too, or rides the write.
      return this.scopeStep(tenantId, async () => {
        // K-68 step 3f, part B2: a reap judged in this step before this one marks the tenant retiring, and the
        // registry is removing it: an un-delete that passed its check before then is refused here.
        if (status !== 'deleting' && this.retiringTenants.has(tenantId)) {
          throw substratError('conflict', `tenant ${tenantId} cannot be un-deleted: the registry has removed it, so only its reap can follow`);
        }
        // K-68 step 3f: judged on the rows its object holds, where they are its object's.
        const held = await this.tenantJudged(tenantId);
        const fenced = held?.status === 'deleting' && status !== 'deleting' && this.scopesCutOver(tenantId)
          ? (await this.scopesJudged(tenantId)).find((s) => (s as ScopeRow & { stores_fenced_at?: string | null }).stores_fenced_at && s.status !== 'reaped') ?? null
          : undefined;
        const relatives = await this.relativesJudged(this.statusRelatives(tenantId, status));
        const before = this.judgeTenantStatus(tenantId, status, relatives, held, fenced);
        const now = Date.now();
        await this.lifecycleFirst(tenantId, {
          kind: 'tenantStatus', status, deletingAt: deletingAt(now), row: this.tenantRowCutOver(tenantId),
          audit: audit ? ({ ...audit, before: { status: before } } as unknown as LifecycleAdminEntry) : null,
        });
        return armDeleting(before, now);
      });
    }
    return this.withRelatives(this.statusRelatives(tenantId, status), (relatives) => {
      const before = this.judgeTenantStatus(tenantId, status, relatives);
      const now = Date.now();
      this.writeAndAudit(() => {
        const moved = writeTenantStatusIn({ sql: this.sql }, tenantId, status, deletingAt(now));
        bumpLifecycleRevisionIn(this.lifecycleStore, `tenant:${tenantId}`); // #1713, with the change it counts
        return moved;
      }, audit && { ...audit, before: { status: before } });
      return armDeleting(before, now);
    });
  }

  /**
   * Whether the tenant may take `status` now: its status as it stands, or the refusal thrown. A cut-over
   * tenant's step hands in its row and its first fenced scope as its object holds them (`held`, `fenced`;
   * K-68 step 3f); otherwise both are read from this copy. `relatives` are `statusRelatives`' rows.
   */
  private judgeTenantStatus(
    tenantId: string,
    status: TenantStatus,
    relatives: readonly (Tenant | undefined)[],
    held: Tenant | undefined = this.readTenant(tenantId),
    fenced?: { scope_id: string } | null,
  ): string {
    const before = held;
    if (!before) throw substratError('not_found', `unknown tenant: ${tenantId}`);
    // `reaped` is terminal and destroys data — unreachable here, only ever set by
    // reapTenant, so a plain status flip cannot forge a tombstone over live data
    // (§4.8, the tenant analogue of reapScope's archived-only gate).
    if (status === 'reaped') {
      throw substratError('validation_failed',
        `tenant ${tenantId} cannot be set to 'reaped' via setTenantStatus — reap goes through reapTenant (control-plane.md §4.8)`,
      );
    }
    if (before.status === 'deleting' && status !== 'deleting') {
      // K-68 step 3e: fenced on the scopes' stores fence, read from this copy unless the step handed it in.
      let found = fenced;
      if (found === undefined) {
        this.refuseWhileScopesBehind(tenantId);
        found = (this.sql.exec(
          "SELECT scope_id FROM scopes WHERE tenant_id = ? AND stores_fenced_at IS NOT NULL AND status <> 'reaped' LIMIT 1",
          tenantId,
        ).toArray()[0] as { scope_id: string } | undefined) ?? null;
      }
      if (found) throw substratError('conflict', `tenant ${tenantId} cannot be un-deleted: ${storesFencedRefusal(found.scope_id)}`);
    }
    if (before.status === 'reaped') throw substratError('conflict', `tenant ${tenantId} is reaped and cannot change status`);
    if (status === 'deleting' && before.status !== 'deleting') {
      refuseWhileManaging(relatives.filter((t) => t !== undefined), 'deleted');
    }
    if (status !== 'deleting' && before.status === 'deleting') refuseUnderDeletedManager(relatives[0], tenantId, 'un-deleted');
    return before.status;
  }

  /**
   * The terminal tenant reap (§4.8), the tenant analogue of reapScope. The caller
   * has already reaped every scope's storage above the DO; this clears the tenant's
   * directory-side PII/config rows and flips the row to a `reaped` tombstone. Only a
   * `deleting` tenant may be reaped — an illegal source fails closed. Returns the
   * previous status (for the audit before/after). Idempotent: set-to-empty DELETEs
   * plus the status flip converge on a re-run after a partial failure.
   *
   * A cut-over tenant is handed back first (K-68): its object's writes are drained into this copy, which is
   * what the reap empties, and the dual-write carries the removals. One not drained yet is refused, and the
   * next reap pass finds it handed back.
   */
  reapTenant(tenantId: string, audit?: AdminEntryInput, deletingBy?: string): string | Promise<string> {
    const claims = this.tenantClaims();
    if (claims) {
      // K-68 step 3f, part B2: the registry decides the tenant is gone first (its id tombstoned, its slug
      // released); the reap here follows. One refused here is asked again by the reap pass, and the
      // registry's half answers the same the second time.
      // Held from the judgement to the end of the reap here: an un-delete crossing the registry's wait is refused.
      // A cut-over tenant's status is its object's, and this copy's row can lag it: judged there, inside the
      // exclusive step an un-delete's write takes too, so the two are ordered (an un-delete's step refuses a
      // tenant marked here, and a reap judged after it sees it active).
      const judgedHere = (held?: Tenant): Tenant => {
        const judged = this.judgeTenantReap(tenantId, deletingBy, held);
        this.retiringTenants.add(tenantId);
        return judged;
      };
      const judged: Promise<Tenant> = this.lifecycleCutOver(tenantId)
        ? this.scopeStep(tenantId, async () => judgedHere(await this.tenantJudged(tenantId)))
        : Promise.resolve(judgedHere()); // judged now, as before the switch: a refusal throws here
      return judged
        .then((tenant) => claims.retireTenant({ tenantId, slug: tenant.slug }))
        .then((retired) => {
          if (retired.id === 'held' || retired.slug === 'held') {
            console.error(JSON.stringify({ msg: 'directory: another tenant holds a removed tenant’s claim in the registry', tenantId, retired }));
          }
          return this.reapTenantJudged(tenantId, audit, deletingBy);
        })
        .finally(() => this.retiringTenants.delete(tenantId));
    }
    return this.reapTenantJudged(tenantId, audit, deletingBy);
  }

  /** The reap once the registry, where it decides, has: a cut-over tenant handed back first, then emptied here. */
  private reapTenantJudged(tenantId: string, audit?: AdminEntryInput, deletingBy?: string): string | Promise<string> {
    if (this.directoryCutover && this.directoryCutover.tablesOf(tenantId) !== null) {
      this.judgeTenantReap(tenantId, deletingBy);
      return this.directoryCutover.cutOver(tenantId, 'off', audit?.actor ?? DIRECTORY_ACTOR).then((row) => {
        if (row.state !== 'off') throw substratError('conflict', `tenant ${tenantId} is still being handed back by its own directory object: reap it again`);
        return this.reapTenantHere(tenantId, audit, deletingBy);
      });
    }
    return this.reapTenantHere(tenantId, audit, deletingBy);
  }

  private judgeTenantReap(tenantId: string, deletingBy?: string, held: Tenant | undefined = this.readTenant(tenantId)): Tenant {
    const before = held;
    if (!before) throw substratError('not_found', `unknown tenant: ${tenantId}`);
    if (before.status !== 'deleting') {
      throw substratError('conflict',
        `tenant ${tenantId} is ${before.status}, not deleting — only a deleting tenant may be reaped`,
      );
    }
    if (deletingBy !== undefined && (before.deletingAt === null || before.deletingAt > deletingBy)) {
      throw substratError('conflict', `tenant ${tenantId} has not passed its delete grace`);
    }
    // This copy's rows: under a deleting manager none is added or un-deleted, so one can only be behind on its
    // own delete, and the reap it holds up is asked again.
    refuseWhileManaging(this.managedIds(tenantId).flatMap((id) => this.readTenant(id) ?? []), 'reaped');
    return before;
  }

  private reapTenantHere(tenantId: string, audit?: AdminEntryInput, deletingBy?: string): string {
    const before = this.judgeTenantReap(tenantId, deletingBy);
    // The team's live connections, revoked through the ordinary revoke's own unit, a bounded number a
    // call (`REAP_CONNECTIONS_PER_UNIT`); the ids revoked are named in this call's audit row.
    let revoked: string[] = [];
    let more = false;
    // KEPT as the tombstone: the `tenants` row itself and `_substrat_admin_log` (the
    // compliance witness — never swept). Scope rows were already reaped individually.
    // One unit with the flip and `audit`, whose `before` is the status read here.
    this.writeAndAudit(() => {
      const live = (this.sql.exec(
        'SELECT id FROM _substrat_connections WHERE tenant_id = ? AND revoked_at IS NULL ORDER BY id LIMIT ?',
        tenantId,
        REAP_CONNECTIONS_PER_UNIT + 1,
      ).toArray() as { id: string }[]).map((r) => r.id);
      more = live.length > REAP_CONNECTIONS_PER_UNIT;
      revoked = live.slice(0, REAP_CONNECTIONS_PER_UNIT);
      const at = new Date().toISOString();
      for (const id of revoked) revokeConnectionIn({ sql: this.sql }, id, at, true);
      // The sealing keys of every revoked connection of the team go with it (a revoke alone keeps them).
      this.sql.exec(
        'DELETE FROM _substrat_connection_keys WHERE connection_id IN (SELECT id FROM _substrat_connections WHERE tenant_id = ? AND revoked_at IS NOT NULL)',
        tenantId,
      );
      // Some still live: these commit, the reap is refused below, and the next one goes on.
      if (more) return revoked.length > 0;
      for (const table of [
        '_substrat_identities', // PII: external subjects/emails bound to principals
        '_substrat_identity_pools', // the tenant's IdP topology declarations
        '_substrat_tenant_tuples', // membership + tenant-level grants
        '_substrat_roles', // operator-defined roles
        '_substrat_entitlements', // per-tenant SKU flags
        'orgs', // K-22 org records
        '_substrat_system_switches', // #1674: the schedule switch's record, per scope
        '_substrat_membership_fences', // #1184: the latest removal, per principal
        '_substrat_membership_copies', // K-82: each person's rollback copy position, per scope
        '_substrat_peer_switches', // #2029: the peer switch's record, per scope
        'peer_bindings', // #1720: a tenant's explicit caller-to-target choices
        'app_environments', // D-83: the names over the tenant's pinned previews
        'environment_secrets', // D-83: and the secrets those environments hold of their own
        '_substrat_switch_owed', // #2045: subjects owed a re-assert, per scope
        '_substrat_findings', // #1748: the tenant's findings
        '_substrat_finding_rules', // #1748: the tenant's suppress rules
        '_substrat_scope_storage', // #1524: storage samples of scopes whose storage is gone
        '_substrat_scope_storage_attempts', // #1524: and the phase's last try at each
        '_substrat_scope_store_storage', // #2212: scope-store samples, gone with the tenant
        '_substrat_scope_attachment_storage', // #2501: attachment samples, gone with the tenant
        '_substrat_connect_links', // a vertical's mailed connect links not yet spent
      ]) {
        this.sql.exec(`DELETE FROM ${table} WHERE tenant_id = ?`, tenantId);
      }
      // Each scope's reap released its names; any bound to one since go here. Through the scopes, whose
      // index narrows it: `hostnames` has none on the tenant.
      // A held name stays, its team's for a while after the team itself (`hostnameHoldLapsed`).
      this.sql.exec(
        `DELETE FROM hostnames WHERE scope_id IN (SELECT scope_id FROM scopes WHERE tenant_id = ?) AND NOT ${heldHostnameSql('hostnames')}`,
        tenantId,
      );
      // K-70 (the owner, 2026-12-17): the tenant's admin archive lives as long as the tenant. Its key
      // goes with the reap and its tombstone stays, so no row of the tenant is ever sealed readable again.
      adminArchiveKeyRecords(doRedactionSql(this.sql)).tombstone(adminArchiveOwnerOf(tenantId), new Date().toISOString());
      const reaped = this.sql.exec(
        "UPDATE tenants SET status = 'reaped', deleting_at = NULL, egress_policies = NULL WHERE tenant_id = ?",
        tenantId,
      ).rowsWritten > 0;
      // Its scopes were reaped one by one, each forgetting its own; any left over go here.
      for (const table of LIFECYCLE_DELIVERY_TABLES) {
        this.sql.exec(`DELETE FROM ${table} WHERE scope_id IN (SELECT scope_id FROM scopes WHERE tenant_id = ?)`, tenantId);
      }
      bumpLifecycleRevisionIn(this.lifecycleStore, `tenant:${tenantId}`); // #1713
      return reaped;
    }, audit && (() => ({
      ...audit,
      before: { status: before.status },
      after: { ...(more ? { status: before.status } : (audit.after as object | null)), ...(revoked.length > 0 ? { connectionsRevoked: revoked } : {}) },
    })));
    if (more) throw substratError('conflict', reapConnectionsLeftRefusal(tenantId, revoked.length));
    return before.status;
  }

  /**
   * Rename the DISPLAY name (never the slug); throw if absent; return the previous name. A rename
   * to the name it already has writes nothing, `audit` included; otherwise `audit`'s `before` is
   * the name read here.
   */
  setTenantName(tenantId: string, name: string, audit?: AdminEntryInput): string | Promise<string> {
    const held = (before: Tenant | undefined = this.readTenant(tenantId)): Tenant => {
      if (!before) throw substratError('not_found', `unknown tenant: ${tenantId}`);
      return before;
    };
    const entry = (before: Tenant) => audit && { ...audit, before: { name: before.name } };
    if (this.tenantRowCutOver(tenantId)) {
      return this.scopeStep(tenantId, async () => {
        const before = held(await this.tenantJudged(tenantId));
        if (before.name !== name) await this.tenantRowFirst(tenantId, { kind: 'name', name, audit: cutoverEntryOf(entry(before)) });
        return before.name;
      });
    }
    const before = held();
    this.writeAndAudit(() => before.name !== name && writeTenantNameIn({ sql: this.sql }, tenantId, name), entry(before));
    return before.name;
  }

  getTenant(tenantId: string): Tenant | undefined | Promise<Tenant | undefined> {
    if (this.tenantRowCutOver(tenantId)) return this.tenantRowRead(tenantId).then((r) => (r ? this.mapTenant(r) : undefined));
    return this.readTenant(tenantId);
  }

  /**
   * D-88's serving ceiling (`HostAdmin.setServingHold`): one statement writes the hold onto every
   * tenant the payer of `tenantId` pays for (`payerSql`, the one definition of who pays), the payer
   * included, so each tenant's route reads only its own row. Writes nothing, and audits nothing,
   * when every row already holds `until`. The route read model's trigger re-marks their hostnames.
   */
  setServingHold(tenantId: string, until: string | null, audit?: AdminEntryInput): ServingHoldSet | Promise<ServingHoldSet> {
    if (!this.readTenant(tenantId)) throw substratError('not_found', `unknown tenant: ${tenantId}`);
    const payer = (this.sql.exec(`SELECT ${payerSql('?')} AS payer`, tenantId).toArray()[0] as { payer: string }).payer;
    const covered = `${payerSql('tenants.tenant_id')} = ?`;
    const tenants = (this.sql.exec(`SELECT tenant_id FROM tenants WHERE ${covered} ORDER BY tenant_id`, payer).toArray() as { tenant_id: string }[])
      .map((r) => r.tenant_id);
    // The row names the payer, whichever of its tenants the caller named.
    const entry = () => audit && { ...audit, tenantId: payer, before: { until: this.heldUntilHere(payer) }, after: { until, tenants: tenants.length } };
    // #4280: a held team's scopes hold their background work, so a change of a tenant's hold is a change of
    // its lifecycle revision and is delivered as the pause is (see `setBackgroundPause`, counted the same way).
    const changed = tenants.filter((t) => this.heldUntilHere(t) !== until);
    if (tenants.some((t) => this.tenantRowCutOver(t)) || changed.some((t) => this.lifecycleCutOver(t))) {
      return this.setServingHoldApart(payer, tenants, until, entry).then((due) => ({ payer, tenants, changed: due }));
    }
    if (changed.length === 0) return { payer, tenants, changed };
    this.writeAndAudit(() => {
      for (const t of changed) bumpLifecycleRevisionIn(this.lifecycleStore, `tenant:${t}`);
      return this.sql.exec(`UPDATE tenants SET serving_held_until = ? WHERE ${covered} AND serving_held_until IS NOT ?`, until, payer, until).rowsWritten > 0;
    }, entry());
    return { payer, tenants, changed };
  }

  private heldUntilHere(tenantId: string): string | null {
    return (this.sql.exec('SELECT serving_held_until AS until FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as { until: string | null } | undefined)?.until ?? null;
  }

  /**
   * The same hold where one of the payer's tenants keeps its own row: a write for each, the payer's first and
   * the admin row with it. A failure on the way throws, and the call made again sets the rest.
   */
  private async setServingHoldApart(payer: string, tenants: readonly string[], until: string | null, entry: () => AdminEntryInput | undefined): Promise<string[]> {
    for (const t of tenants) if (this.directoryCutover!.scopesBehind(t)) await this.scopeStep(t, async () => undefined);
    const due = tenants.filter((t) => this.heldUntilHere(t) !== until);
    if (due.length === 0) return due;
    const audit = entry();
    for (const t of [payer, ...due.filter((d) => d !== payer)]) {
      const row = t === payer ? audit : undefined;
      // Counted first, where the tenant's lifecycle rows are written (#4280, as `setBackgroundPauseApart`).
      if (due.includes(t)) {
        if (this.lifecycleCutOver(t)) await this.lifecycleFirst(t, { kind: 'tenantRevision' });
        else bumpLifecycleRevisionIn(this.lifecycleStore, `tenant:${t}`);
      }
      if (this.tenantRowCutOver(t)) {
        await this.scopeStep(t, () => this.tenantRowFirst(t, { kind: 'hold', until, audit: cutoverEntryOf(row) }));
      } else {
        this.writeAndAudit(() => (writeServingHoldIn({ sql: this.sql }, t, until), true), row);
      }
    }
    return due;
  }

  /**
   * D-88's serving ceiling check, its throttle (`HostAdmin.claimServingCheck`): one statement claims
   * the payer's check unless it ran after `notBefore`. Bookkeeping, not audited.
   */
  claimServingCheck(tenantId: string, at: string, notBefore: string): ServingCheckClaim | null | Promise<ServingCheckClaim | null> {
    if (!this.readTenant(tenantId)) throw substratError('not_found', `unknown tenant: ${tenantId}`);
    const payer = (this.sql.exec(`SELECT ${payerSql('?')} AS payer`, tenantId).toArray()[0] as { payer: string }).payer;
    const claim = (row: ServingCheck | null) => row && { payer, notice: row.notice, heldUntil: row.heldUntil, pausedUntil: row.pausedUntil ?? null };
    if (this.tenantRowCutOver(payer)) {
      return this.scopeStep(payer, () => this.tenantRowFirst<ServingCheck | null>(payer, { kind: 'check', at, notBefore })).then(claim);
    }
    return claim(claimServingCheckIn({ sql: this.sql }, payer, at, notBefore));
  }

  /**
   * D-88's serving ceiling: the payers a check is due for, the longest unchecked first
   * (`HostAdmin.servingPayersDue`). The ids are one JSON parameter, since a Durable Object binds 100 at
   * most, and SQLite sorts a NULL, a payer never checked, before any date.
   */
  servingPayersDue(tenantIds: readonly string[], notBefore: string): string[] {
    return (this.sql.exec(
      `SELECT tenant_id FROM tenants
        WHERE tenant_id IN (SELECT ${payerSql('asked.value')} FROM json_each(?) AS asked)
          AND (serving_checked_at IS NULL OR serving_checked_at <= ?)
        ORDER BY serving_checked_at, tenant_id`,
      JSON.stringify(tenantIds), notBefore,
    ).toArray() as { tenant_id: string }[]).map((r) => r.tenant_id);
  }

  /** D-88: `servingPayersDue` with who pays for each asked tenant (`HostAdmin.servingPayersDueOf`), one statement both directories run. */
  servingPayersDueOf(tenantIds: readonly string[], notBefore: string): { tenantId: string; payer: string }[] {
    return (this.sql.exec(SERVING_PAYERS_DUE_OF_SQL, JSON.stringify(tenantIds), notBefore).toArray() as { tenantId: string; payer: string }[])
      .map((r) => ({ tenantId: r.tenantId, payer: r.payer }));
  }

  /** D-88: the notice a payer's owners are sent, and whether it changed (`HostAdmin.recordServingNotice`). */
  recordServingNotice(payer: string, notice: string): boolean | Promise<boolean> {
    if (this.tenantRowCutOver(payer)) return this.scopeStep(payer, () => this.tenantRowFirst<boolean>(payer, { kind: 'notice', notice }));
    return writeServingNoticeIn({ sql: this.sql }, payer, notice);
  }

  /** The serving hold on a tenant's own row (`setServingHold`), or null. */
  servingHoldOf(tenantId: string): string | null | Promise<string | null> {
    if (this.tenantRowCutOver(tenantId)) return this.tenantRowRead(tenantId).then((r) => r?.serving_held_until ?? null);
    const row = this.sql.exec('SELECT serving_held_until AS until FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as { until: string | null } | undefined;
    return row?.until ?? null;
  }

  /**
   * D-88's hard cap at the allowance (`HostAdmin.setBackgroundPause`): the serving hold's write, on the
   * pause's column. One statement onto every tenant the payer of `tenantId` pays for, or, where one of
   * them keeps its own row (K-68), a write for each, the payer's first with the admin row.
   */
  setBackgroundPause(tenantId: string, until: string | null, audit?: AdminEntryInput): ServingHoldSet | Promise<ServingHoldSet> {
    if (!this.readTenant(tenantId)) throw substratError('not_found', `unknown tenant: ${tenantId}`);
    const payer = (this.sql.exec(`SELECT ${payerSql('?')} AS payer`, tenantId).toArray()[0] as { payer: string }).payer;
    const covered = `${payerSql('tenants.tenant_id')} = ?`;
    const tenants = (this.sql.exec(`SELECT tenant_id FROM tenants WHERE ${covered} ORDER BY tenant_id`, payer).toArray() as { tenant_id: string }[])
      .map((r) => r.tenant_id);
    const entry = () => audit && { ...audit, tenantId: payer, before: { until: this.pausedUntilHere(payer) }, after: { until, tenants: tenants.length } };
    // A change of a tenant's pause is a change of its lifecycle revision, so its scopes are delivered
    // the pause as a status change is (#1713). Counted before the write: a count with no change after it
    // only delivers the same state again, where a change with no count would never reach the scopes.
    const changed = tenants.filter((t) => this.pausedUntilHere(t) !== until);
    if (tenants.some((t) => this.tenantRowCutOver(t)) || changed.some((t) => this.lifecycleCutOver(t))) {
      return this.setBackgroundPauseApart(payer, tenants, until, entry).then((due) => ({ payer, tenants, changed: due }));
    }
    if (changed.length === 0) return { payer, tenants, changed };
    this.writeAndAudit(() => {
      for (const t of changed) bumpLifecycleRevisionIn(this.lifecycleStore, `tenant:${t}`);
      return this.sql.exec(`UPDATE tenants SET background_paused_until = ? WHERE ${covered} AND background_paused_until IS NOT ?`, until, payer, until).rowsWritten > 0;
    }, entry());
    return { payer, tenants, changed };
  }

  private pausedUntilHere(tenantId: string): string | null {
    return (this.sql.exec('SELECT background_paused_until AS until FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as { until: string | null } | undefined)?.until ?? null;
  }

  /** `setServingHoldApart`, for the pause. */
  private async setBackgroundPauseApart(payer: string, tenants: readonly string[], until: string | null, entry: () => AdminEntryInput | undefined): Promise<string[]> {
    for (const t of tenants) if (this.directoryCutover!.scopesBehind(t)) await this.scopeStep(t, async () => undefined);
    const due = tenants.filter((t) => this.pausedUntilHere(t) !== until);
    if (due.length === 0) return due;
    const audit = entry();
    for (const t of [payer, ...due.filter((d) => d !== payer)]) {
      const row = t === payer ? audit : undefined;
      // Counted first, where the tenant's lifecycle rows are written (see `setBackgroundPause`).
      if (due.includes(t)) {
        if (this.lifecycleCutOver(t)) await this.lifecycleFirst(t, { kind: 'tenantRevision' });
        else bumpLifecycleRevisionIn(this.lifecycleStore, `tenant:${t}`);
      }
      if (this.tenantRowCutOver(t)) {
        await this.scopeStep(t, () => this.tenantRowFirst(t, { kind: 'pause', until, audit: cutoverEntryOf(row) }));
      } else {
        this.writeAndAudit(() => (writeBackgroundPauseIn({ sql: this.sql }, t, until), true), row);
      }
    }
    return due;
  }

  /** D-91: the tenant's own egress policy for one app, set or taken away with its admin row (`HostAdmin.setEgressPolicy`). */
  setEgressPolicy(tenantId: string, vertical: string, policy: EgressTenantPolicy | null, audit?: AdminEntryInput): EgressPolicySet | Promise<EgressPolicySet> {
    if (!this.readTenant(tenantId)) throw substratError('not_found', `unknown tenant: ${tenantId}`);
    // One kept for a name no app has would be the next app's of that name. Asked in the step that writes.
    const judgeApp = () => {
      if (policy !== null && !this.readVertical(vertical)) throw substratError('not_found', `unknown app '${vertical}'`);
    };
    if (this.tenantRowCutOver(tenantId)) {
      return this.scopeStep(tenantId, async () => {
        judgeApp();
        // Judged here first, so a refusal keeps its code: one thrown in the object crosses the hop as text.
        judgeEgressPolicy(await this.tenantRowRead(tenantId), tenantId, vertical, policy);
        return this.tenantRowFirst<EgressPolicySet>(tenantId, { kind: 'egress', vertical, policy, audit: cutoverEntryOf(audit) });
      });
    }
    judgeApp();
    const store = { sql: this.sql, admin: (entry: unknown) => this.recordAdmin(entry as AdminEntryInput) };
    return this.ctx.storage.transactionSync(() => setEgressPolicyIn(store, tenantId, vertical, policy, cutoverEntryOf(audit)));
  }

  /** D-91: the tenant's own egress policy for one app (`HostAdmin.egressPolicyOf`). */
  egressPolicyOf(tenantId: string, vertical: string): EgressPolicyAnswer | Promise<EgressPolicyAnswer> {
    if (this.tenantRowCutOver(tenantId)) return this.tenantRowRead(tenantId).then((r) => egressPolicyIn(r?.egress_policies ?? null, vertical));
    const row = this.sql.exec('SELECT egress_policies AS held FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as { held: string | null } | undefined;
    return egressPolicyIn(row?.held ?? null, vertical);
  }

  /** D-91: the tenants keeping an egress policy for `vertical`, by this directory's copy of their rows, those with their own object apart. */
  private egressPolicyHolders(vertical: string): { here: string[]; apart: string[] } {
    const out = { here: [] as string[], apart: [] as string[] };
    const rows = this.sql.exec('SELECT tenant_id, egress_policies AS held FROM tenants WHERE egress_policies IS NOT NULL').toArray() as { tenant_id: string; held: string }[];
    for (const r of rows) if (egressPolicyHeld(r.held, vertical)) out[this.tenantRowCutOver(r.tenant_id) ? 'apart' : 'here'].push(r.tenant_id);
    return out;
  }

  /** The background pause on a tenant's own row (`setBackgroundPause`), or null. */
  backgroundPauseOf(tenantId: string): string | null | Promise<string | null> {
    if (this.tenantRowCutOver(tenantId)) return this.tenantRowRead(tenantId).then((r) => r?.background_paused_until ?? null);
    return this.pausedUntilHere(tenantId);
  }

  /**
   * What a tenant's background work waits for (`HostAdmin.backgroundHoldOf`, #4280): the later of its
   * pause and its serving hold, in one read of its own row, or null for neither.
   */
  backgroundHoldOf(tenantId: string): string | null | Promise<string | null> {
    const later = (r: { background_paused_until?: string | null; serving_held_until?: string | null } | null | undefined): string | null => {
      const [paused, held] = [r?.background_paused_until ?? null, r?.serving_held_until ?? null];
      return paused === null ? held : held === null || paused >= held ? paused : held;
    };
    if (this.tenantRowCutOver(tenantId)) return this.tenantRowRead(tenantId).then(later);
    return later(this.sql.exec('SELECT background_paused_until, serving_held_until FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as
      { background_paused_until: string | null; serving_held_until: string | null } | undefined);
  }

  /** A tenant's status on its own row (`HostAdmin.tenantStatusOf`), its object's where the row is cut over; null for none. */
  tenantStatusOf(tenantId: string): string | null | Promise<string | null> {
    if (this.tenantRowCutOver(tenantId)) return this.tenantRowRead(tenantId).then((r) => r?.status ?? null);
    return (this.sql.exec('SELECT status FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as { status: string } | undefined)?.status ?? null;
  }

  listTenants(page?: ListPage & { provisionedByTenant?: string }): Tenant[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    // D-80: one manager's tenants only.
    if (page?.provisionedByTenant) {
      where.push('provisioned_by_tenant = ?');
      params.push(page.provisionedByTenant);
    }
    const tail = keysetTail(where, params, 'tenant_id', page);
    const sql =
      'SELECT * FROM tenants' + (where.length ? ` WHERE ${where.join(' AND ')}` : '') + tail;
    return (this.sql.exec(sql, ...params).toArray() as unknown as TenantRow[]).map((r) =>
      this.mapTenant(r),
    );
  }

  /**
   * How many rows each table of this directory holds, and its tenants by status (#1343).
   * Counts only: no row value, id or name leaves this method, which is why it writes no
   * access-log row (K-24 records reads of records, and this reads none).
   *
   * Every table the schema holds is counted, read off `sqlite_master` rather than a list
   * here, so a table nobody remembered writing is counted too. That is the point: before a
   * directory is retired, a table with rows and no owner is the thing to find. The
   * runtime's own tables and SQLite's are not the directory's and are skipped.
   */
  directoryInventory(): DirectoryInventory {
    const names = (this.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")
      .toArray() as Array<{ name: string }>).map((r) => r.name).filter((name) => !isRuntimeTable(name));
    const tables = names.map((table) => ({
      table,
      // The name is the schema's own, never input; quoted as an identifier all the same.
      rows: Number((this.sql.exec(`SELECT COUNT(*) AS n FROM "${table.replaceAll('"', '""')}"`).one() as { n: number }).n),
    }));
    const tenantsByStatus = Object.fromEntries(
      (this.sql.exec('SELECT status, COUNT(*) AS n FROM tenants GROUP BY status ORDER BY status').toArray() as Array<{ status: string; n: number }>)
        .map((r) => [r.status, Number(r.n)]),
    );
    return { tables, tenantsByStatus };
  }

  // -- per-tenant relational stores (#301) ------------------------------------
  // The ledger only: minting the actual database (a live D1 create) is the
  // coordinator's job — it holds the platform's Cloudflare credential, this DO
  // never has (the same split secretBox uses for keys).

  getTenantStore(tenantId: string, vertical: string, binding: string) {
    return this.readStore('tenant_stores', { tenantId, vertical, binding });
  }

  /**
   * Record a minted store — FIRST WRITER WINS (`putStoreIn`): two concurrent provisions converge on one
   * canonical row, and the loser can tear its orphan mint down. Fails closed on an unknown/non-active
   * tenant, exactly as provisionScope does.
   */
  putTenantStore(row: StoreInsert, audit?: AdminEntryInput): { kind: string; ref: string } | Promise<{ kind: string; ref: string }> {
    return this.putStore('tenant_stores', 'tenant store', row, audit);
  }

  listTenantStores(filter: StoreListFilter): StoreRow[] | Promise<StoreRow[]> {
    return this.listStores('tenant_stores', filter);
  }

  // -- per-tenant blob stores (#473) ------------------------------------------
  // Ledger only, exactly like tenant_stores above: minting the actual bucket (a live
  // R2 create) is the coordinator's job — it holds the platform's credential.

  getBlobStore(tenantId: string, vertical: string, binding: string) {
    return this.readStore('blob_stores', { tenantId, vertical, binding });
  }

  /** Record a minted blob store, as `putTenantStore` records a relational one. */
  putBlobStore(row: StoreInsert, audit?: AdminEntryInput): { kind: string; ref: string } | Promise<{ kind: string; ref: string }> {
    return this.putStore('blob_stores', 'blob store', row, audit);
  }

  listBlobStores(filter: StoreListFilter): StoreRow[] | Promise<StoreRow[]> {
    return this.listStores('blob_stores', filter);
  }

  // -- K-68 step 3e, the twelfth family: the tenant's own ledgers (`directory-tenant-records.ts`) ----
  // Each row names its tenant, so a cut-over tenant's is read from and first written to its object with no
  // route to keep. The fleet's lists (no tenant named) still read this copy, the fallback.

  /** Whether `table`, of the twelfth family, is the tenant's object's. */
  private recordsCutOver(tenantId: string, table: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, table) ?? false;
  }

  private recordFirst<T>(tenantId: string, op: RecordOp): Promise<T> {
    return this.directoryCutover!.tupleWrite<RecordOpResult>(tenantId, { kind: 'record', op }).then((r) => r.record as T);
  }

  private recordRead<T>(tenantId: string, q: RecordRead): Promise<T> {
    return this.directoryCutover!.tupleRead<T>(tenantId, { kind: 'recordRead', q });
  }

  /** This directory as a `RecordStore`. */
  private recordStore(): RecordStore {
    return { sql: this.sql, admin: (entry) => this.recordAdmin(entry as unknown as AdminEntryInput) };
  }

  private readStore(table: StoreTable, key: StoreKey): { kind: string; ref: string } | undefined | Promise<{ kind: string; ref: string } | undefined> {
    if (!this.recordsCutOver(key.tenantId, table)) return readStoreIn(this.sql, table, key);
    return this.recordRead<{ kind: string; ref: string } | null>(key.tenantId, { kind: 'store', table, key }).then((r) => r ?? undefined);
  }

  private listStores(table: StoreTable, filter: StoreListFilter): StoreRow[] | Promise<StoreRow[]> {
    if (filter.tenantId && this.recordsCutOver(filter.tenantId, table)) {
      return this.recordRead<StoreRow[]>(filter.tenantId, { kind: 'stores', table, vertical: filter.vertical ?? null });
    }
    return listStoresIn(this.sql, table, filter);
  }

  private putStore(table: StoreTable, what: string, row: StoreInsert, audit?: AdminEntryInput): { kind: string; ref: string } | Promise<{ kind: string; ref: string }> {
    const judge = (tenant: { status: string } | undefined = this.readTenant(row.tenantId)) => {
      if (!tenant) throw substratError('not_found', `cannot provision ${what} under unknown tenant: ${row.tenantId}`);
      if (tenant.status !== 'active') {
        throw substratError('conflict', `cannot provision ${what} under non-active tenant (status: ${tenant.status}): ${row.tenantId}`);
      }
    };
    const entry = (audit as unknown as RecordAdminEntry | undefined) ?? null;
    if (this.recordsCutOver(row.tenantId, table)) {
      // One step: the status judged here still holds when the object records the store.
      return this.scopeStep(row.tenantId, async () => {
        judge(await this.tenantJudged(row.tenantId));
        return this.recordFirst<{ kind: string; ref: string }>(row.tenantId, { kind: 'store', table, row, audit: entry });
      });
    }
    return this.ctx.storage.transactionSync(() => {
      judge();
      return putStoreIn(this.recordStore(), table, row, entry);
    });
  }

  // -- store-driver releases, rollouts and holds (D-63, #2300) ---------------------
  // Kernel code over the directory (store-driver-releases.ts), shared with the SQLite host. Each
  // call is one transaction, and the object runs one at a time, so a hold is taken atomically.

  recordStoreDriverRelease(input: { driver: string; sha256: string; sourceCommit: string; actor: string; at: string }, audit?: AdminEntryInput): {
    record: StoreDriverReleaseRecord;
    created: boolean;
  } {
    let result!: ReturnType<typeof recordStoreDriverReleaseIn>;
    this.writeAndAudit(() => {
      result = recordStoreDriverReleaseIn(this.kernelSql, input);
      return result.created;
    }, audit ? () => ({ ...audit, after: result.record }) : undefined);
    return result;
  }

  getStoreDriverRelease(driver: string, sha256: string): StoreDriverReleaseRecord | undefined {
    return storeDriverReleaseIn(this.kernelSql, driver, sha256);
  }

  storeDriverApprovals(driver: string): StoreDriverApprovalRecord[] {
    return storeDriverApprovalsIn(this.kernelSql, driver);
  }

  liveStoreDriverApproval(driver: string, sha256: string): StoreDriverApprovalRecord | undefined {
    return liveStoreDriverApprovalIn(this.kernelSql, driver, sha256);
  }

  approveStoreDriverReleaseAndAudit(input: {
    driver: string; sha256: string; reason: string;
    sourceReferences: StoreDriverApprovalRecord['sourceReferences'];
    isolationReview: StoreDriverApprovalRecord['isolationReview'];
    schema: number; foundation?: number; className: string; operations: readonly string[]; actor: string; at: string;
  }, audit: AdminEntryInput): StoreDriverApprovalRecord {
    let record!: StoreDriverApprovalRecord;
    this.writeAndAudit(() => {
      record = approveStoreDriverReleaseIn(this.kernelSql, { ...input, approvalId: ulid() });
      return true;
    }, () => ({ ...audit, after: record }));
    return record;
  }

  storeDriverRevokeWalk(approvalId: string): StoreDriverRevokeWalkRecord | undefined {
    return storeDriverRevokeWalkIn(this.kernelSql, approvalId);
  }

  recordStoreDriverRevokeWalk(input: {
    approvalId: string; driver: string; holder: string; cursor: string | null;
    actor: string; reason: string; rolloutSeq: number;
  }): StoreDriverRevokeWalkRecord {
    return this.ctx.storage.transactionSync(() => recordStoreDriverRevokeWalkIn(this.kernelSql, { ...input, nowMs: Date.now() }));
  }

  revokeStoreDriverReleaseAndAudit(input: {
    approvalId: string; driver: string; sha256: string; holder: string;
    actor: string; at: string; reason: string; emergency: boolean;
  }, audit: AdminEntryInput): StoreDriverApprovalRecord {
    let before: StoreDriverApprovalRecord | null = null;
    let record!: StoreDriverApprovalRecord;
    this.writeAndAudit(() => {
      before = liveStoreDriverApprovalIn(this.kernelSql, input.driver, input.sha256) ?? null;
      record = revokeStoreDriverReleaseIn(this.kernelSql, { ...input, nowMs: Date.now() });
      return true;
    }, () => ({ ...audit, before, after: record }));
    return record;
  }

  storeDriverState(driver: string): StoreDriverState {
    return this.ctx.storage.transactionSync(() => storeDriverStateIn(this.kernelSql, driver, Date.now()));
  }

  storeDriverDeclarations(driver: string): { verticals: { vertical: string; stores: VerticalScopeStore[] }[]; unreadable: string[] } {
    return this.ctx.storage.transactionSync(() => driverDeclarationsOf(this.kernelSql, driver));
  }

  storeDriverRolloutPending(input: { driver: string; sha256: string; action: StoreDriverRolloutAction; limit: number }): {
    verticals: StoreDriverRolloutTarget[];
    pending: number;
    walked: number;
    unreadable: string[];
  } {
    return this.ctx.storage.transactionSync(() => storeDriverRolloutPendingIn(this.kernelSql, input));
  }

  storeDriverRolloutWalked(input: { driver: string; seq: number; limit: number }): { verticals: StoreDriverRolloutTarget[]; walked: number } {
    return this.ctx.storage.transactionSync(() => storeDriverRolloutWalkedIn(this.kernelSql, input));
  }

  holdStoreDriver(input: { driver: string; holder: string; mode: StoreDriverHoldMode; ttlMs: number; renew?: boolean; rolloutSeq?: number }): boolean {
    return this.ctx.storage.transactionSync(() => holdStoreDriverIn(this.kernelSql, { ...input, nowMs: Date.now() }));
  }

  releaseStoreDriverHold(input: { driver: string; holder: string }): void {
    releaseStoreDriverHoldIn(this.kernelSql, input);
  }

  /** D-70, option 1: the store-script retention's quiet record of a script (`store_script_quiet`). */
  storeScriptQuiet(input: { scriptName: string }): StoreScriptQuietRecord | null {
    return storeScriptQuietIn(this.kernelSql, input.scriptName);
  }

  noteStoreScriptQuiet(input: { scriptName: string; driver: string; vertical: string }): StoreScriptQuietRecord {
    return this.ctx.storage.transactionSync(() => noteStoreScriptQuietIn(this.kernelSql, { ...input, at: new Date().toISOString() }));
  }

  clearStoreScriptQuiet(input: { scriptName: string } | { vertical: string }): void {
    clearStoreScriptQuietIn(this.kernelSql, input);
  }

  /** The retention deleted the script: its record goes, with the delete's admin row in the same unit. */
  recordStoreScriptDeleted(input: { scriptName: string; driver: string; vertical: string; quietSince: string }, audit: AdminEntryInput): void {
    this.writeAndAudit(() => {
      clearStoreScriptQuietIn(this.kernelSql, { scriptName: input.scriptName });
      return true;
    }, () => ({
      ...audit,
      before: { quietSince: input.quietSince },
      after: { scriptName: input.scriptName, driver: input.driver, vertical: input.vertical },
    }));
  }

  beginStoreDriverRollout(input: {
    driver: string;
    sha256: string;
    action: StoreDriverRolloutAction;
    holder: string;
    actor: string;
    at: string;
    registrationDigest?: string;
  }, audit?: AdminEntryInput): StoreDriverRolloutRecord {
    const { registrationDigest, ...rest } = input;
    let row!: StoreDriverRolloutRecord;
    this.writeAndAudit(() => {
      row = beginStoreDriverRolloutIn(this.kernelSql, { ...rest, nowMs: Date.now() });
      return true;
    }, audit ? () => ({ ...audit, after: registrationDigest === undefined ? row : { ...row, registrationDigest } }) : undefined);
    return row;
  }

  finishStoreDriverRollout(input: {
    driver: string;
    seq: number;
    holder: string;
    state: Exclude<StoreDriverRolloutState, 'rolling'>;
    detail: string | null;
    walked?: readonly StoreDriverRolloutTarget[];
    at: string;
    registrationDigest?: string;
  }, audit?: AdminEntryInput): StoreDriverRolloutRecord {
    const { registrationDigest, ...rest } = input;
    let row!: StoreDriverRolloutRecord;
    this.writeAndAudit(() => {
      row = finishStoreDriverRolloutIn(this.kernelSql, { ...rest, nowMs: Date.now() });
      return true;
    }, audit ? () => ({ ...audit, action: row.action === 'rollback' ? 'rollBackStoreDriver' : 'rollOutStoreDriver', after: registrationDigest === undefined ? row : { ...row, registrationDigest } }) : undefined);
    return row;
  }

  storeDriverRebuild(driver: string): StoreDriverRebuildRecord | undefined {
    return storeDriverRebuildIn(this.kernelSql, driver);
  }

  claimStoreDriverRebuild(input: { driver: string; fingerprint: string; holder: string; ttlMs: number; at: string; restart?: boolean; attestedBy?: string }): StoreDriverRebuildRecord | null {
    return this.ctx.storage.transactionSync(() => claimStoreDriverRebuildIn(this.kernelSql, { ...input, nowMs: Date.now() }));
  }

  advanceStoreDriverRebuild(input: {
    driver: string;
    fingerprint: string;
    holder: string;
    cursor: string | null;
    failures: readonly StoreDriverRebuildFailure[];
    done: boolean;
    verified?: boolean;
    ttlMs: number;
    release?: boolean;
    at: string;
  }): StoreDriverRebuildRecord {
    return this.ctx.storage.transactionSync(() => advanceStoreDriverRebuildIn(this.kernelSql, { ...input, nowMs: Date.now() }));
  }

  // -- scope lifecycle (control-plane.md §4.1/§4.2) ---------------------------

  /**
   * Mandatory active tenant: a scope with no tenant record is the "tenant is an
   * FK string" hole the registry closes — fail closed. INSERT OR IGNORE the
   * scope with status 'active'; return whether it was newly created. `audit` is the creation's admin
   * row, written in the row's own unit and answered `'recorded'` (`provisionScopeIn`).
   */
  provisionScope(
    tenantId: string,
    scopeId: string,
    record: {
      slug: string;
      kind: string;
      name: string;
      vertical: string | null;
      storageShape: string;
      jurisdiction: string | null;
      forkedFrom: string | null;
      forkedAt: string | null;
      expiresAt: string | null;
      /**
       * #2993: the declared type the host fixed, NULL for 'home'. Absent from a host with no declared
       * types, which writes the row it always did (NULL) and judges no existing one.
       */
      scopeType?: string | null;
      /**
       * #2995 (K-64): the parent a `provision-child` names, as requested. Fixed when the row is first
       * written and never moved (`provisionedParent`, judged here against the row in the write's own
       * unit). For a new row the parent is judged again here too — of this tenant, `active`, no copy
       * and no child — so an archive of the parent cannot land between the host's check and this
       * write. The host has judged the types already. Absent: no parent named.
       */
      parentScopeId?: string;
      /**
       * #3625 (K-64): the host judged this provision an install (`claimsHome`): parentless, of type
       * `home`, primary, naming its app itself. Refused here, in the write's own unit, while the app has a
       * live home scope in the tenant, so two installs racing cannot both pass. Absent: not judged, as
       * every write was before it. #2993: `'sibling'`, a sibling of an app that declares scope types
       * (the host read the types), which claims the home as an install does and is refused in its own words.
       */
      claimsHome?: boolean | 'sibling';
    },
    createdAt: string,
    audit?: AdminEntryInput,
  ): ScopeCreated | Promise<ScopeCreated> {
    // K-68 step 3f, option A: an install of an app is registered in the app's index before its row commits.
    if (record.vertical && installIntentsOn(this.env)) {
      return this.withInstallIntent(record.vertical, (register) => this.provisionScopeRow(tenantId, scopeId, record, createdAt, audit, register));
    }
    return this.provisionScopeRow(tenantId, scopeId, record, createdAt, audit);
  }

  /**
   * `provisionScope`'s write. With `register` (option A), a scope not held yet is registered in its app's
   * index first; an id already held writes nothing (idempotency is on the id), so it registers nothing and
   * needs no index. Judged on this copy where it is the truth, inside the scope step (after the drain) where not.
   */
  private provisionScopeRow(
    tenantId: string, scopeId: string, record: Parameters<ControlPlaneDO['provisionScope']>[2], createdAt: string,
    audit?: AdminEntryInput, register?: InstallIntentRegister,
  ): ScopeCreated | Promise<ScopeCreated> {
    // K-68 step 3e (the ninth family): a cut-over tenant's scope is judged and written first in its object.
    if (this.scopesCutOver(tenantId)) return this.provisionScopeFirst(tenantId, scopeId, record, createdAt, audit, register);
    this.judgeProvisionTenant(tenantId);
    // An id routed to a cut-over tenant whose fallback is still owed is that tenant's, as one this copy holds is.
    if (this.scopeIdHeldElsewhere(tenantId, scopeId)) return false;
    // Registered, then judged again from the start: the wait let other writes in.
    if (register && !this.copyHoldsScope(scopeId)) {
      return register(tenantId, scopeId).then(() => this.provisionScopeRow(tenantId, scopeId, record, createdAt, audit));
    }
    // Idempotency is on the scope_id (§3.3: idempotent and journaled — safe to re-run), so an existing
    // scope short-circuits before the slug check: re-provisioning must not collide with itself.
    const created = this.ctx.storage.transactionSync(() =>
      provisionScopeIn(this.scopeStore(), tenantId, scopeId, record, createdAt, this.inheritedServingRef(record), (audit ?? null) as unknown as ScopeAdminEntry | null));
    if (created) this.armProvisionedSnapshotReap(tenantId, scopeId, record);
    return created;
  }

  /**
   * Whether scope id `scopeId` is another tenant's: this copy holds it under another tenant, or routes it to
   * one whose provision is still owed (`scopeTenantIn`). A provision naming it writes nothing and answers
   * `false`, as this directory always answered an id it already held. Written either way, the later
   * fallback would find the row by its id and hand the scope to the other tenant.
   */
  private scopeIdHeldElsewhere(tenantId: string, scopeId: string): boolean {
    if (!this.directoryCutover) return false;
    const holder = scopeTenantIn(this.sql, scopeId);
    return holder !== null && holder !== tenantId;
  }

  /** A scope is provisioned under an active tenant only: `held` is its row (this copy's, or for a cut-over tenant its object's). */
  private judgeProvisionTenant(tenantId: string, held: { status: string } | undefined = this.readTenant(tenantId)): void {
    const tenantRow = held;
    if (!tenantRow) {
      throw substratError('conflict', `cannot provision scope under unknown tenant: ${tenantId}`);
    }
    if (tenantRow.status !== 'active') {
      throw substratError('conflict',
        `cannot provision scope under non-active tenant (status: ${tenantRow.status}): ${tenantId}`,
      );
    }
  }

  /**
   * A scope born while its vertical serves in place (#286) is born ON the serving script — provisioning
   * dispatches there — so its routing points there from row one: per-scope truth that later serves can't
   * disturb. EXCEPTION (#527): a PREVIEW must NOT inherit the serving script. A preview forks into, and
   * binds, a specific (usually not-yet-serving) version's per-version dispatch script, which is where
   * `orchestratedPreview` restores its data. Inheriting `serving_ref` would make `readRoute`'s
   * `COALESCE(s.serving_ref, vv.deployment_ref)` route the preview to the PROD serving script (prod code,
   * and a fresh/empty DO in that script) instead of the version it just bound. Read here, where the
   * vertical's row is, and handed to the unit that writes the scope.
   */
  private inheritedServingRef(record: { kind: string; vertical: string | null }): string | null {
    const slug = record.kind === 'preview' ? null : record.vertical;
    if (slug === null) return null;
    const row = this.sql.exec('SELECT serving_ref FROM verticals WHERE slug = ?', slug).toArray()[0] as { serving_ref: string | null } | undefined;
    return row?.serving_ref ?? null;
  }

  /**
   * A cut-over tenant's provision: the tenant and the serving script judged here, the scope's id routed to
   * the tenant (so a call naming it finds the object while the fallback is owed), then the scope judged and
   * written in the object, in one exclusive step. A refusal removes the route if this call recorded it.
   * One an earlier attempt recorded (its call failed before the object committed) goes too, once the
   * drain after the refusal found nothing owed and this copy holds no scope by that id (#4122): the id
   * names nothing, and kept, it would refuse every other tenant's provision of it (`scopeIdHeldElsewhere`).
   */
  private provisionScopeFirst(
    tenantId: string, scopeId: string, record: Parameters<ControlPlaneDO['provisionScope']>[2], createdAt: string,
    audit?: AdminEntryInput, register?: InstallIntentRegister,
  ): Promise<ScopeCreated> {
    return this.scopeStep(tenantId, async () => {
      this.judgeProvisionTenant(tenantId, await this.tenantJudged(tenantId));
      // The object holds only this tenant's scopes, so an id another tenant holds is judged here.
      if (this.scopeIdHeldElsewhere(tenantId, scopeId)) return false;
      // Option A: after the step's drain this copy meets the object's rows, so an id it does not hold is new.
      if (register && !this.copyHoldsScope(scopeId)) await register(tenantId, scopeId);
      const servingRef = this.inheritedServingRef(record);
      const routed = scopeTenantIn(this.sql, scopeId) === null && routeScopeIn(this.sql, scopeId, tenantId, new Date().toISOString());
      let created: ScopeCreated;
      try {
        created = await this.scopeFirst<ScopeCreated>(tenantId, { kind: 'provision', scopeId, record, createdAt, servingRef, audit: (audit ?? null) as unknown as ScopeAdminEntry | null });
      } catch (err) {
        if (isSubstratError(err) && (routed || this.abandonedScopeRoute(tenantId, scopeId))) unrouteScopeIn(this.sql, scopeId);
        throw err;
      }
      if (created) this.armProvisionedSnapshotReap(tenantId, scopeId, record);
      return created;
    });
  }

  /**
   * Whether scope id `scopeId`'s route to `tenantId` names no scope: the tenant's object owes this copy
   * nothing (the drain that clears `scopesBehind` found nothing owed), and this copy holds no row by that id.
   * Read inside the tenant's exclusive scope step, after a provision the object refused.
   */
  private abandonedScopeRoute(tenantId: string, scopeId: string): boolean {
    if (this.directoryCutover!.scopesBehind(tenantId)) return false;
    if (this.sql.exec('SELECT 1 FROM scopes WHERE scope_id = ?', scopeId).toArray().length > 0) return false;
    return scopeTenantIn(this.sql, scopeId) === tenantId;
  }

  /**
   * The scope's migration state, projected into the directory so the fleet
   * question ("which scopes are behind?") is answerable from the index alone —
   * §5.4's "fleet questions never fan out". Written by the coordinator after the
   * ScopeDO reports what it applied.
   *
   * Written on the FAILURE path too (#32): projecting only on success is what let
   * a half-migrated scope keep a stale `schema_version` and render as healthy.
   * `failure` null clears the columns, so `migration_attempts` counts *consecutive*
   * failures — what the reconciliation sweep's backoff (#49) needs.
   */
  setMigrationState(
    scopeId: string,
    schemaVersion: string,
    failure: { version: string; error: string } | null,
    tenantId?: string,
  ): void | Promise<void> {
    const at = new Date().toISOString();
    const cut = this.scopeCutOverTenant(scopeId, 'setMigrationState', tenantId);
    if (cut !== null) {
      return this.scopeStep(cut, () => this.scopeFirst<null>(cut, { kind: 'migrationState', scopeId, schemaVersion, failure, at })).then(() => undefined);
    }
    setMigrationStateIn(this.scopeStore(), scopeId, schemaVersion, failure, at);
  }

  listScopes(
    filter: {
      tenantId?: string;
      status?: string[];
      vertical?: string;
      /** #2995: the children of this scope only. */
      parentScopeId?: string;
      /** K-68 3f: a read of one app's installs that only shows its answer, by name (`ScopeFilter.unsettled`). Without it, refused while one is being added, where the index answers alone. */
      unsettled?: string;
    } & ListPage,
  ): ScopeRow[] | Promise<ScopeRow[]> {
    // K-68 step 3e: one cut-over tenant's scopes are its object's; the fleet's are read here, the fallback.
    if (filter.tenantId && this.scopesCutOver(filter.tenantId)) return this.scopeRead<ScopeRow[]>(filter.tenantId, { kind: 'scopes', filter });
    // K-68 step 3f, part B: one app's installs across tenants are its install index's.
    if (!filter.tenantId && filter.vertical) {
      const vertical = filter.vertical;
      const { unsettled, ...page } = filter;
      return this.fromInstallIndex('listScopes', vertical, (index) => index.listScopes(page) as Promise<ScopeRow[]>, () => listScopesIn(this.sql, page),
        (copy, index) => diffScopePages(copy, index, page),
        { held: (index) => index.listScopesHeld(page) as Promise<HeldRead<ScopeRow[]>>, settled: unsettled === undefined });
    }
    return listScopesIn(this.sql, filter);
  }

  /**
   * K-68 step 3f: the app's install index's mark (`HostAdmin.appInstallsMark`), for a walk in pages that must not
   * miss an install. Null unless the index answers alone (`DIRECTORY_INSTALL_INDEX_READS=index`): elsewhere the
   * copy answers, which holds an install's row as it commits. Refused, as the reads it brackets are, without
   * `DIRECTORY_INSTALL_INTENTS` or when the index cannot be read.
   */
  async appInstallsMark(vertical: string): Promise<string | null> {
    const ns = installIndexReadsOf(this.env);
    if (!ns || installIndexReadsModeOf(this.env) !== 'index') return null;
    if (!installIntentsOn(this.env)) {
      throw substratError('unavailable',
        `the installs of app '${vertical}' are read from its install index alone, which needs ${DIRECTORY_INSTALL_INTENTS_SWITCH} on; ` +
          'it is off, so the index can lack an install and the read is refused');
    }
    try {
      return await appInstallIndexStub(ns, vertical).installsMark();
    } catch (err) {
      console.error(`install index: appInstallsMark of '${vertical}' could not be read, and the read was refused`, err);
      throw substratError('unavailable', `the install index of app '${vertical}' could not be read. Try again.`);
    }
  }

  /**
   * K-68 step 3f, part B: one read of an app's installs. The directory's copy answers it while the copy is
   * kept. Where `DIRECTORY_INSTALL_INDEX_READS` is on, the app's install index is read beside it in shadow
   * and compared (`diff`), the difference logged as counts only, naming no install, tenant or app, at most
   * once a minute per read (`logInstallDiff`). Neither side's rows are merged: the index can lack an
   * install (its feed is late) and can hold one the copy has moved, removed or deleted (its row stale),
   * so a union would hide no install but would show ones that are gone, to a promote's gates and to walks that write.
   * An index that cannot be read is logged; the copy answers either way.
   *
   * D-101: the store-script retention (`storeScriptHoldsOf` in control-plane-api) reads `listScopes` through
   * here to decide that no install of an app is left, and deletes the app's store script on that answer.
   * Its read is settled, as every read of one app's installs is unless it names itself `unsettled`, so where the index answers alone (`=index`, `fromInstallIndexAlone`) it gets
   * index rows plus no open intent or a refusal, never a list lacking an install; `app-install-index.test.ts`
   * pins the shadow half and `app-install-index-alone.test.ts` the other.
   */
  private fromInstallIndex<T>(
    what: string,
    vertical: string,
    fromIndex: (index: DurableObjectStub<AppInstallIndexDO>) => Promise<T>,
    fromCopy: () => T,
    diff: (copy: T, index: T) => InstallReadDiff,
    alone: { held: (index: DurableObjectStub<AppInstallIndexDO>) => Promise<HeldRead<T>>; settled: boolean },
  ): T | Promise<T> {
    const ns = installIndexReadsOf(this.env);
    if (!ns) return fromCopy();
    if (installIndexReadsModeOf(this.env) === 'index') return this.fromInstallIndexAlone(what, vertical, ns, alone, fromCopy, diff);
    return fromIndex(appInstallIndexStub(ns, vertical)).then(
      (index) => {
        // The copy is read after the index answered, in one synchronous step, so it is never older than the index's read.
        const copy = fromCopy();
        logInstallDiff(what, diff(copy, index), Date.now());
        return copy;
      },
      (err: unknown) => {
        console.error(`install index: ${what} of '${vertical}' failed in shadow; the directory's copy answered`, err);
        return fromCopy();
      },
    );
  }

  /**
   * K-68 step 3f, `DIRECTORY_INSTALL_INDEX_READS=index`: the app's install index answers alone, and the copy is
   * compared with it in shadow, by counts, as the other mode compares the index. It is what a read is once the
   * copy is no longer written, so it never falls back to the copy:
   * - without `DIRECTORY_INSTALL_INTENTS` the index can lack an install that has landed in its tenant's object and
   *   not yet been projected, so every such read is refused;
   * - an index that cannot be read refuses the read;
   * - a read whose caller acts on a complete answer (`settled`) is refused while an install of the app is being
   *   added (an open intent, counted in the same read), since that install is not yet a row here.
   * Each refusal is `unavailable`, to be tried again. A late row errs one way only: an install moved, removed or
   * reaped in its object is still held here until its tenant's next projection, which only refuses more.
   */
  private async fromInstallIndexAlone<T>(
    what: string,
    vertical: string,
    ns: DurableObjectNamespace<AppInstallIndexDO>,
    alone: { held: (index: DurableObjectStub<AppInstallIndexDO>) => Promise<HeldRead<T>>; settled: boolean },
    fromCopy: () => T,
    diff: (copy: T, index: T) => InstallReadDiff,
  ): Promise<T> {
    if (!installIntentsOn(this.env)) {
      throw substratError('unavailable',
        `the installs of app '${vertical}' are read from its install index alone, which needs ${DIRECTORY_INSTALL_INTENTS_SWITCH} on; ` +
          'it is off, so the index can lack an install and the read is refused');
    }
    let read: HeldRead<T>;
    try {
      read = await alone.held(appInstallIndexStub(ns, vertical));
    } catch (err) {
      console.error(`install index: ${what} of '${vertical}' could not be read, and the read was refused`, err);
      throw substratError('unavailable', `the install index of app '${vertical}' could not be read. Try again.`);
    }
    if (alone.settled && read.adding > 0) {
      throw substratError('unavailable', `app '${vertical}' has ${read.adding} install(s) being added — try again once they have settled`);
    }
    // The copy, while it is still written, is compared after the index answered: counts only, as the shadow mode logs them.
    logInstallDiff(what, diff(fromCopy(), read.value), Date.now());
    return read.value;
  }

  /**
   * K-68 step 3f, part B3: one page of every tenant's scopes, read from the apps' install indexes instead
   * of this copy, where `DIRECTORY_FLEET_LISTS=registry` and the index reads are on; null otherwise, and
   * null (logged) where an index could not be read, for the caller to read the copy. The apps are this
   * registry's; each index answers a page after the cursor, and the pages are merged in scope id order,
   * so the cursor is a scope id as the copy's is. A scope with no app is in no index, and not here.
   */
  async listFleetScopes(filter: { status?: string[]; limit: number; cursor?: string; order?: 'asc' | 'desc' }): Promise<{
    rows: ScopeRow[];
    nextCursor: string | null;
    asOf: string | null;
    apps: number;
  } | null> {
    if (Reflect.get(this.env as object, 'DIRECTORY_FLEET_LISTS') !== 'registry') return null;
    const ns = installIndexReadsOf(this.env);
    if (!ns) return null;
    const limit = Math.max(1, Math.min(filter.limit, FLEET_SCOPES_PAGE_MAX));
    const desc = filter.order === 'desc';
    const apps = (this.sql.exec('SELECT slug FROM verticals ORDER BY slug').toArray() as { slug: string }[]).map((r) => r.slug);
    const page = { limit, ...(filter.cursor ? { cursor: filter.cursor } : {}), ...(filter.order ? { order: filter.order } : {}) };
    try {
      const reads: { rows: ScopeRow[]; oldestAsOf: string | null }[] = [];
      // A few indexes at a time: one RPC each, and an environment holds tens of apps, not thousands.
      for (let i = 0; i < apps.length; i += FLEET_SCOPES_FANOUT) {
        reads.push(...(await Promise.all(apps.slice(i, i + FLEET_SCOPES_FANOUT).map(async (vertical) => {
          const index = appInstallIndexStub(ns, vertical);
          // One read: two calls could let a projection land between the rows and the time that dates them.
          const { rows, status } = await index.listScopesWithStatus({ vertical, ...(filter.status ? { status: filter.status } : {}), ...page });
          return { rows: rows as ScopeRow[], oldestAsOf: status.oldestAsOf };
        }))));
      }
      const merged = reads.flatMap((r) => r.rows).sort((a, b) => (a.scope_id < b.scope_id ? -1 : a.scope_id > b.scope_id ? 1 : 0) * (desc ? -1 : 1));
      const rows = merged.slice(0, limit);
      // More after this page: rows left over, or an index that filled its page and may hold more.
      const more = merged.length > limit || reads.some((r) => r.rows.length === limit);
      const asOfs = reads.map((r) => r.oldestAsOf).filter((a): a is string => a !== null).sort();
      return { rows, nextCursor: more && rows.length > 0 ? rows[rows.length - 1]!.scope_id : null, asOf: asOfs[0] ?? null, apps: apps.length };
    } catch (err) {
      console.error('install index: the fleet’s scopes could not be read from the indexes, answered from the directory’s copy', err);
      return null;
    }
  }

  /**
   * #2993 part 4: the scope types other than `home` that the vertical's scopes hold, every tenant's
   * and every status but `reaped`, each once. What a promote judges the incoming version's declared
   * types against. A vertical none of whose scopes is typed answers `[]`.
   */
  scopeTypesHeldBy(vertical: string, servingRef?: string): string[] | Promise<string[]> {
    // K-65 (#3539): with `servingRef`, the scopes on that script alone: all a release into an earlier
    // major reaches. A DO from before ignores it and judges every scope, which only refuses more.
    // K-68 step 3f, part B: the app's install index, where its reads are on.
    return this.fromInstallIndex('scopeTypesHeldBy', vertical, (index) => index.scopeTypesHeldBy(vertical, servingRef) as Promise<string[]>,
      () => scopeTypesHeldIn(this.sql, vertical, servingRef), diffScopeTypes,
      // A promote judges its incoming types against this: an install being added may hold one, so it is settled.
      { held: (index) => index.scopeTypesHeld(vertical, servingRef) as Promise<HeldRead<string[]>>, settled: true });
  }

  /**
   * #2178: `PROVISIONED_VERSIONS_SQL` over the directory — one row per version, however many scopes.
   * K-68 step 3f, part B: the app's install index compared beside it, where its reads are on (K-69's count).
   */
  provisionedVersionsOf(vertical: string, serving: ServingPointer | null, ownerTenant: string | null): InstallsReconciled[] | Promise<InstallsReconciled[]> {
    return this.fromInstallIndex('provisionedVersionsOf', vertical,
      (index) => index.provisionedVersionsOf(vertical, serving, ownerTenant) as Promise<InstallsReconciled[]>,
      () => installsReconciledOf(this.sql.exec(PROVISIONED_VERSIONS_SQL, ...provisionedVersionsParams(vertical, serving, ownerTenant)).toArray()),
      diffProvisionedVersions,
      // A promote's reconcile count: an install being added is not counted yet, so it is settled.
      { held: (index) => index.provisionedVersionsHeld(vertical, serving, ownerTenant) as Promise<HeldRead<InstallsReconciled[]>>, settled: true });
  }

  /**
   * K-68 step 3f, part B: one page of the comparison of an app's install index with this directory's
   * copy of the app's scope rows, by scope id after `after`. Reads only; staff run it page by page
   * (`next`) before `DIRECTORY_INSTALL_INDEX_READS` is turned on. Null where no index is bound.
   */
  async compareInstallIndex(
    vertical: string,
    query: { after?: string; limit?: number } = {},
  ): Promise<(InstallIndexComparison & { index: InstallIndexStatus }) | { enabled: false; reason: string }> {
    const ns = appInstallIndexNamespaceOf(this.env);
    if (!ns) return { enabled: false, reason: 'APP_INSTALL_INDEX is not bound' };
    const limit = Math.max(1, Math.min(query.limit ?? 200, 500));
    const copy = scopesBetweenIn(this.sql, vertical, query.after ?? null, null, limit);
    // The index's rows over the same range: up to the copy's last id when the page is full, else to the end.
    const through = copy.length === limit ? String(copy[copy.length - 1]!.scope_id) : null;
    const index = appInstallIndexStub(ns, vertical);
    const [theirs, status] = await Promise.all([index.scopesBetween(query.after ?? null, through, 1_000), index.status()]);
    const page = compareInstallPage(vertical, copy, theirs as Record<string, unknown>[], limit);
    const named = [...new Set([...page.missing, ...page.extra, ...page.differing].map((r) => r.tenantId))];
    return { ...page, tenants: await index.tenants(named), index: status };
  }

  /**
   * K-68 step 3f, part B: the backfill of the apps' install indexes. A page of the tenants whose objects
   * the backfill has filled, each asked to project its installs if it never has
   * (`requestInstallProjection`), so a tenant at rest since `DIRECTORY_INSTALL_INDEX` was switched on is
   * listed without waiting for its next write. Run by staff page by page, never on a schedule (K-69).
   */
  async requestInstallProjections(query: { after?: string; limit?: number } = {}): Promise<
    | { enabled: false; reason: string }
    | { enabled: true; asked: number; outcomes: Record<DirectorySummaryRequestOutcome | 'failed', number>; unfilled: number; next: string | null }
  > {
    return this.askFilledTenantObjects(query, 'install projection', (stub) => stub.requestInstallProjection());
  }

  /**
   * Cross-checks the pair (K-3): a scope under a DIFFERENT tenant reads as absent. A cut-over tenant's
   * from its object (3e); a decision in this object reads its own copy (`readScopeRecordIn`).
   */
  getScopeRecord(tenantId: string, scopeId: string): ScopeRow | undefined | Promise<ScopeRow | undefined> {
    if (this.scopesCutOver(tenantId)) return this.scopeRead<ScopeRow | null>(tenantId, { kind: 'scope', scopeId }).then((r) => r ?? undefined);
    return readScopeRecordIn(this.sql, tenantId, scopeId);
  }

  /** #5537: the status changes counted for these scopes, from wherever the tenant's counts are written. */
  scopeLifecycleRevisions(tenantId: string, scopeIds: string[]): Record<string, string> | Promise<Record<string, string>> {
    if (this.lifecycleCutOver(tenantId)) {
      // The object's epoch is its own, and a restore of this directory does not move it: this one's goes in front.
      const epoch = this.lifecycleEpoch();
      return this.scopeRead<Record<string, string>>(tenantId, { kind: 'revisions', scopeIds }).then((held) =>
        Object.fromEntries(Object.entries(held).map(([scopeId, revision]) => [scopeId, `${epoch}:${revision}`])));
    }
    return scopeLifecycleRevisionsIn(this.sql, tenantId, scopeIds);
  }

  /**
   * A directory write, its refusal answered as DATA (#113): the typed throws in these methods
   * would reach the coordinator flattened, so it calls them through here and rethrows the
   * refusal with its code (`unwrapReply`). Called directly, they still throw — a coordinator
   * from before this change does — and that caller reads the code folded into the message.
   */
  async reply<M extends RepliedMethod>(
    method: M,
    args: Parameters<ControlPlaneDO[M]>,
  ): Promise<DoReply<Awaited<ReturnType<ControlPlaneDO[M]>>>> {
    return replyOf(() => {
      // An RPC argument, so held to the list rather than trusted to be one of its names.
      if (!REPLIED_METHODS.includes(method)) throw new Error(`not a replied directory method: ${String(method)}`);
      const run = this[method] as (...a: unknown[]) => Awaited<ReturnType<ControlPlaneDO[M]>>;
      return run.apply(this, args);
    });
  }

  /**
   * The getScope gate (control-plane.md §4.1/§4.2): validate the scope belongs
   * to the tenant and both records are active, or throw the fail-closed reason.
   *
   * Kept for a coordinator from before #1718, which still calls it. The current one
   * calls `scopeAccessRefusal` instead, because a throw from here reaches it untyped.
   */
  validateScopeAccess(tenantId: string, scopeId: string): void | Promise<void> {
    const settle = (refusal: ScopeAccessRefusal | null): void => {
      if (refusal) throw new Error(refusal.message);
    };
    const refusal = this.scopeAccessRefusal(tenantId, scopeId);
    return refusal instanceof Promise ? refusal.then(settle) : settle(refusal);
  }

  /**
   * The same gate, answering its refusal as DATA (#1718). An error thrown in a Durable
   * Object arrives at the coordinator flattened, its code gone, so a typed throw here
   * would still reach the caller untyped (#1714 measured it). A record crosses intact, so
   * the coordinator throws the refusal itself, typed (#113: every refusal but a failed
   * migration carries its code). Null means access is allowed.
   */
  scopeAccessRefusal(tenantId: string, scopeId: string): ScopeAccessRefusal | null | Promise<ScopeAccessRefusal | null> {
    // K-68 step 3f: a cut-over tenant's scope and its own row are judged where they are written, so the
    // gate every request to its scopes passes needs nothing of this directory's copy, which 3f drops.
    const scopes = this.scopesCutOver(tenantId);
    const row = this.tenantRowCutOver(tenantId);
    if (!scopes && !row) {
      const scope = this.sql.exec('SELECT tenant_id, status, migration_failed_version, migration_error FROM scopes WHERE scope_id = ?', scopeId)
        .toArray()[0] as ScopeGateRow | undefined;
      return scopeAccessRefusalOf(tenantId, scopeId, scope, this.readTenantStatus(tenantId)?.status);
    }
    return (async () => {
      const scope = scopes ? ((await this.scopeRead<ScopeRow | null>(tenantId, { kind: 'scope', scopeId })) ?? undefined) : readScopeRecordIn(this.sql, tenantId, scopeId);
      const tenant = row ? await this.tenantRowRead(tenantId) : this.readTenantStatus(tenantId);
      return scopeAccessRefusalOf(tenantId, scopeId, scope, tenant?.status);
    })();
  }

  private readTenantStatus(tenantId: string): { status: string } | undefined {
    return this.sql.exec('SELECT status FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as { status: string } | undefined;
  }

  /**
   * Validate ownership, enforce the legal transition graph (fail closed on an
   * illegal one), flip the status. Returns the previous status AND the scope's
   * vertical — both for the audit entry, sparing the coordinator a read
   * round-trip. `action` rides along only to name the illegal-transition message.
   *
   * Kept for a coordinator from before #1718, which still calls it. The current one
   * calls `transitionScopeOrRefusal` instead, because a throw from here reaches it untyped.
   */
  transitionScope(
    tenantId: string,
    scopeId: string,
    from: string[],
    to: ScopeStatus,
    action: string,
  ): { status: string; vertical: string | null } | Promise<{ status: string; vertical: string | null }> {
    const settle = (outcome: TransitionOutcome) => {
      if (!outcome.ok) throw new Error(outcome.message);
      return { status: outcome.status, vertical: outcome.vertical };
    };
    const outcome = this.transitionScopeOrRefusal(tenantId, scopeId, from, to, action);
    return outcome instanceof Promise ? outcome.then(settle) : settle(outcome);
  }

  /**
   * The same transition, answering its refusal as DATA (#1718) — for the reason
   * `scopeAccessRefusal` does. The pair check has to be answered HERE, in the same
   * synchronous read as the write it guards: a coordinator-side pre-read cannot stand in
   * for it, since the row can be deleted (`deleteScopeDirectory`) between the two.
   */
  transitionScopeOrRefusal(
    tenantId: string,
    scopeId: string,
    from: string[],
    to: ScopeStatus,
    action: string,
  ): TransitionOutcome | Promise<TransitionOutcome> {
    const at = new Date().toISOString();
    // K-69: an install that became active may have been bound before it was, or have slept through promotes.
    const became = (outcome: TransitionOutcome | Promise<TransitionOutcome>) =>
      this.armingReconciles(outcome, [
        to === 'active' ? scopeId : null, ...this.contractTargetsOf(tenantId, [scopeId]), ...this.environmentsBoundFrom(tenantId, [scopeId]),
      ], { wrote: (o) => o.ok });
    if (this.scopesCutOver(tenantId)) {
      return became(this.scopeStep(tenantId, () => this.scopeFirst<TransitionOutcome>(tenantId, { kind: 'transition', scopeId, from, to, action, at, ...ownedOnWire(this.besideScope(tenantId)) })));
    }
    // One transaction: the status and — on a reap — the scope's switch records (#1674).
    // Reaped is terminal, so a cleanup that failed after the flip could never be retried.
    return became(this.ctx.storage.transactionSync(() => transitionScopeIn(this.scopeStore(), tenantId, scopeId, from, to, action, at)));
  }

  /**
   * `HostAdmin.activateScope` with a version: the version and the status in one unit, where the scope and what its
   * app serves are what the caller read. `null` where one of them moved: nothing was written.
   */
  activateScopeOn(
    tenantId: string, scopeId: string, versionId: string, vertical: string,
    expected: { versionId: string | null; servingRef: string | null; serving?: ExpectedServing },
    audit: AdminEntryInput,
  ): Promise<ActivationOutcome> {
    const at = new Date().toISOString();
    const on = {
      set: { versionId, vertical },
      cond: { expectedVersionId: expected.versionId, onScript: expected.servingRef, onApp: vertical },
      audit: audit as unknown as ScopeAdminEntry,
      // #4134: as a move does, since the version now served may still take a detached delivery's late write.
      clearSignIn: { audit: detachedClearEntry(audit) as unknown as ScopeAdminEntry, ifDetached: { flipUntil: this.signInFlipUntil(tenantId) } },
    };
    // This directory's own, in the unit that writes: a release serves before it lists the installs to move, so it
    // either makes this fail or finds the install active. A cut-over tenant's write is a call away, in one exclusive
    // step with this (`scopeStep`), so no serve starts between the two.
    const judged = () => {
      this.assertNotBundlePruned(versionId);
      return expected.serving === undefined || this.servesNow(expected.serving);
    };
    const write = this.scopesCutOver(tenantId)
      ? this.scopeStep(tenantId, async () => judged()
          ? this.scopeFirst<ActivationOutcome>(tenantId, { kind: 'activateOn', scopeId, on, at, ...ownedOnWire(this.besideScope(tenantId)) })
          : null)
      : this.ctx.storage.transactionSync(() => judged() ? activateScopeOnIn(this.scopeStore(), tenantId, scopeId, on, at) : null);
    return Promise.resolve(this.armingReconciles(write, [
      scopeId, ...this.contractTargetsOf(tenantId, [scopeId]), ...this.environmentsBoundFrom(tenantId, [scopeId]),
    ], { wrote: (o) => o?.ok === true }));
  }

  /**
   * #2995 (K-64): archive a scope AND its children, in one unit, so a child never outlives its parent
   * by a crash between two writes. The parent is judged as `transitionScopeOrRefusal` judges it; each
   * child in `from` is archived with it, and a child already archived or reaped is left as it is. A
   * refused parent archives none. Answers the parent's previous state and each child's, for the
   * coordinator's audit rows and its lifecycle deliveries.
   */
  archiveScopeFamilyOrRefusal(
    tenantId: string,
    scopeId: string,
    from: string[],
    action: string,
    /** #4401: `ArchiveScopeOptions.judgedBindings`, or null to judge none. */
    judged: JudgedBinding[] | null = null,
    /** #5796: the admin row a release over the team's limit of kept addresses is written from. Without it nothing is released. */
    release: AdminEntryInput | null = null,
  ): FamilyArchiveOutcome | Promise<FamilyArchiveOutcome> {
    const at = new Date().toISOString();
    const armArchived = (outcome: FamilyArchiveOutcome): FamilyArchiveOutcome | Promise<FamilyArchiveOutcome> => {
      if (!outcome.ok) return outcome;
      const archived = [scopeId, ...outcome.children.map((child) => child.scopeId)];
      const dueAt = this.autoReapAt('SCOPE_RETENTION_DAYS', Date.now());
      if (dueAt !== undefined) this.armTenantDueWork(tenantId, archived.map((unit) => ({ kind: 'retention', unit, dueAt })));
      this.armOrphanHostnames(tenantId, archived);
      return this.armingReconciles<FamilyArchiveOutcome>(outcome, [...this.contractTargetsOf(tenantId, archived), ...this.environmentsBoundFrom(tenantId, archived)]);
    };
    if (this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, async () => {
        const beside = this.besideScope(tenantId);
        // #4401: the bindings are judged by the store that holds them. Here, that is before the object is asked,
        // and in this exclusive step, which `setPeerBinding` takes too.
        const unjudged = judged && !beside.peers ? unjudgedArchiveIn(this.sql, tenantId, scopeId, from, judged) : null;
        if (unjudged) return unjudged;
        const entry = release as unknown as (ScopeAdminEntry & CutoverAdminEntry) | null;
        const op: ScopeOp = {
          kind: 'archiveFamily', scopeId, from, action, at, ...ownedOnWire(beside), ...(judged && beside.peers ? { judged } : {}),
          ...(entry && this.hostnamesCutOver(tenantId) ? { release: entry } : {}),
        };
        if (!entry || op.release) return this.scopeFirst<FamilyArchiveOutcome>(tenantId, op);
        // The hostnames are still this directory's: it releases in the fallback's transaction, with the scopes' rows.
        this.keptReleases.set(entry.id, []);
        try {
          const outcome = await this.scopeFirst<FamilyArchiveOutcome>(tenantId, op, [{ kind: 'keptOverLimit', tenantId, scopeId, archivedAt: at, audit: entry }]);
          const released = this.keptReleases.get(entry.id)!;
          return outcome.ok && released.length > 0 ? { ...outcome, released } : outcome;
        } finally {
          this.keptReleases.delete(entry.id);
        }
      }).then(armArchived);
    }
    return armArchived(this.ctx.storage.transactionSync(() => archiveScopeFamilyIn(this.scopeStore(), tenantId, scopeId, from, action, at, judged ?? undefined, release as unknown as ScopeAdminEntry | null)));
  }

  /** What a carried `keptOverLimit` released, for the archive waiting on it; one the alarm applies has nobody waiting. */
  private readonly keptReleases = new Map<string, string[]>();

  /** #5796: the carried release of a tenant whose scopes are its object's and whose hostnames are still here. */
  private releaseKeptCarried(write: Extract<CarriedWrite, { kind: 'keptOverLimit' }>): void {
    const family = this.sql.exec<{ scope_id: string }>(
      'SELECT scope_id FROM scopes WHERE tenant_id = ? AND (scope_id = ? OR parent_scope_id = ?) AND archived_at = ?',
      write.tenantId, write.scopeId, write.scopeId, write.archivedAt,
    ).toArray().map((r) => r.scope_id);
    const archived = [write.scopeId, ...family.filter((id) => id !== write.scopeId)];
    const released = releaseKeptOverLimitIn(this.hostnameStore(), write.tenantId, archived, write.audit);
    if (this.keptReleases.has(write.audit.id)) this.keptReleases.set(write.audit.id, released);
  }

  /** #5796: what the tenant's archived apps keep, its limit, and what archiving each of `archiving` now would release. */
  keptAddresses(tenantId: string, archiving: readonly string[]): KeptAddresses | Promise<KeptAddresses> {
    if (this.hostnamesCutOver(tenantId)) return this.directoryCutover!.tupleRead<KeptAddresses>(tenantId, { kind: 'hostnameRead', q: { kind: 'kept', archiving } });
    return readKeptAddressesIn(this.sql, tenantId, archiving);
  }

  /**
   * #2995: the ids of `parentScopeId`'s children in `tenantId` whose status is one of `statuses`, oldest
   * first. What a coordinator reaps before their parent: a child does not outlive it.
   */
  childScopeIds(tenantId: string, parentScopeId: string, statuses: string[]): string[] | Promise<string[]> {
    if (this.scopesCutOver(tenantId)) return this.scopeRead<string[]>(tenantId, { kind: 'children', parentScopeId, statuses });
    return childScopeIdsIn(this.sql, tenantId, parentScopeId, statuses);
  }

  /**
   * What this directory writes beside a transition of a scope's row (`scopeTransitioned`, carried from a
   * cut-over tenant's object): a peer binding to an archived or reaped scope invalidated; a reaped scope's
   * switch records (#1674), lifecycle deliveries and storage window (#2515: its measured days are kept for
   * the invoice); and the lifecycle revision (#1713), with the status it counts. `lifecycle`: the object
   * counted it and forgot the deliveries itself (the eleventh family), and those rows ride its write; `switches`
   * likewise for the switch records (the thirteenth), `storage` for the storage window (the seventeenth) and
   * `peers` for the bindings (the eighteenth).
   */
  private scopeTransitionSides(tenantId: string, scopeId: string, to: ScopeStatus, own: OwnedBeside): void {
    if (!own.peers && (to === 'archived' || to === 'reaped')) invalidatePeerBindingsIn({ sql: this.sql }, scopeId);
    if (to === 'reaped') {
      // K-67: a reaped scope signs nobody in, and its tombstone keeps no issuer.
      this.sql.exec('UPDATE scopes SET sign_in_issuer = NULL, sign_in_client_id = NULL WHERE scope_id = ?', scopeId);
      this.sql.exec('DELETE FROM scope_sign_in_holds WHERE scope_id = ?', scopeId);
      this.sql.exec('DELETE FROM scope_sign_in_detached WHERE scope_id = ?', scopeId);
      if (!own.switches) forgetSwitchesIn({ sql: this.sql }, scopeId);
      if (!own.lifecycle) forgetLifecycleDeliveriesIn(this.lifecycleStore, scopeId);
      if (!own.storage) retireScopeStorage(doRedactionSql(this.sql), scopeId);
    }
    if (!own.lifecycle) bumpLifecycleRevisionIn(this.lifecycleStore, `scope:${scopeId}`);
  }

  /** The families beside a scope's row that the tenant's object moves itself (`ScopeStore`). */
  private besideScope(tenantId: string): OwnedBeside {
    return {
      ...(this.lifecycleCutOver(tenantId) ? { lifecycle: true as const } : {}),
      ...(this.switchesCutOver(tenantId) ? { switches: true as const } : {}),
      ...(this.storageCutOver(tenantId) ? { storage: true as const } : {}),
      ...(this.directoryCutover?.cutOverFor(tenantId, PEER_BINDINGS) ? { peers: true as const } : {}),
    };
  }

  // -- K-68 step 3e, the ninth family: a cut-over tenant's scopes -------------------
  // A tenant whose flip froze `scopes` in judges and writes its scopes first in its own object, with the
  // same units (`directory-tenant-scopes.ts`), and reads one tenant's there. Each write is one exclusive
  // step (`scopeStep`): what only this directory holds (the tenant's status, the vertical's serving
  // script, the copy ledger, a named environment, an owed switch) is judged here first and handed in, and
  // what only it writes beside the row rides the object's write to the fallback (`CarriedWrite`). Writes
  // addressed by scope id alone are routed to the tenant by this directory's copy, or by the route a first
  // provision recorded (`scopeTenantIn`).

  /** Whether the tenant's scopes are read from, and first written to, its own object (the ninth family). */
  private scopesCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, SCOPES) ?? false;
  }

  /**
   * The cut-over tenant scope `scopeId` is routed to, or null when its tenant's scopes are written here.
   *
   * K-68: a caller that names the scope's tenant (`named`) is held to it. A scope's tenant never changes,
   * so a name that disagrees with the directory's copy is a caller's bug and is refused before anything is
   * written, whichever store holds the scope. That is what lets 3f route by the name and drop the lookup;
   * until then a call that names none is logged once per method in this instance.
   */
  private scopeCutOverTenant(scopeId: string, method: string, named: string | null | undefined): string | null {
    this.holdScopeToTenant(scopeId, method, named);
    if (!this.directoryCutover) return null;
    // K-68 step 3f: a call naming a tenant whose scopes are its object's is routed by the name. The object
    // answers only for a scope of its own tenant, so nothing here needs this copy's row of it.
    if (named && this.scopesCutOver(named)) return named;
    const tenantId = scopeTenantIn(this.sql, scopeId);
    return tenantId !== null && this.scopesCutOver(tenantId) ? tenantId : null;
  }

  /** The check half of {@link scopeCutOverTenant}, for a scope's rows no tenant is cut over for yet. */
  private holdScopeToTenant(scopeId: string, method: string, named: string | null | undefined): void {
    if (named) {
      const held = this.sql.exec<{ tenant_id: string }>('SELECT tenant_id FROM scopes WHERE scope_id = ?', scopeId).toArray()[0]?.tenant_id
        ?? (this.directoryCutover ? scopeTenantIn(this.sql, scopeId) : null);
      if (held !== null && held !== named) throw new Error(`scope ${scopeId} does not belong to tenant ${named}`);
    } else if (!this.unnamedScopeCalls.has(method)) {
      this.unnamedScopeCalls.add(method);
      console.warn(JSON.stringify({ msg: 'directory: a scope call named no tenant', method }));
    }
  }

  /** The scope methods that were called naming no tenant in this instance (`holdScopeToTenant`). */
  private readonly unnamedScopeCalls = new Set<string>();

  /** This directory as a `ScopeStore`: its rows, its admin log, and what it writes beside a scope's row, at once. */
  private scopeStore(): ScopeStore {
    return {
      sql: this.sql,
      admin: (entry) => this.recordAdmin(entry as unknown as AdminEntryInput),
      carry: (write) => this.applyCarried(write),
    };
  }

  /**
   * One exclusive step of a cut-over tenant's scope write. A tenant whose object may hold a scope write
   * this copy does not is drained first (`catchUpScopes`), so what the step reads here meets the object's
   * row; every scope first write runs in one, which is what lets a drain that finds nothing owed clear it.
   * `before` is a first write that judges nothing here and must be made even when that drain fails.
   */
  private scopeStep<T>(tenantId: string, fn: () => Promise<T>, before?: () => Promise<unknown>): Promise<T> {
    return this.exclusive(async () => {
      await before?.();
      await this.directoryCutover!.catchUpScopes(tenantId);
      return fn();
    });
  }

  /** A cut-over scope unit's answer (inside `scopeStep`); its refusal rethrown with its code. */
  private scopeFirst<T>(tenantId: string, op: ScopeOp, carried?: CarriedWrite[]): Promise<T> {
    return this.directoryCutover!.scopeWrite<TupleOpResult>(tenantId, { kind: 'scope', op }, carried).then((r) => {
      if (!r || !('scope' in r)) throw new Error(`tenant object did not run ${op.kind} for ${tenantId}: it predates the scope cut-over`);
      const answer = (r as ScopeOpResult).scope;
      if ('refused' in answer) throw scopeRefusalError(answer.refused);
      return answer.value as T;
    });
  }

  /** A cut-over tenant's scope read, answered by its object. */
  private scopeRead<R>(tenantId: string, q: ScopeRead): Promise<R> {
    return this.directoryCutover!.tupleRead<R>(tenantId, { kind: 'scopeRead', q });
  }

  /**
   * A directory write fenced on a cut-over tenant's scope column (a copy ledger entry, an un-delete) is
   * refused while its object may hold a scope write this copy does not: decided on that row, it could undo
   * the object's decision. Retryable: the alarm drains it, as `catchUpScopes` does in an async caller.
   */
  private refuseWhileScopesBehind(tenantId: string): void {
    if (!this.directoryCutover?.scopesBehind(tenantId)) return;
    void this.directoryCutover.armDrain();
    throw substratError('unavailable', `tenant ${tenantId}'s directory object holds scope writes not yet applied here; try again`);
  }

  // K-68 step 3e, the tenth family: a cut-over tenant's hostname bindings (`directory-tenant-hostnames.ts`).
  // Each write runs in a scope step (`scopeStep`): the bind reads a scope, and its judgement of whether the
  // name is free reads this copy, so both are brought level first. A write addressed by name alone is
  // routed by the route an owed bind recorded, else by this copy (`hostnameTenantIn`).

  /** Whether the tenant's hostname bindings are read from, and first written to, its own object. */
  private hostnamesCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, HOSTNAMES) ?? false;
  }

  /**
   * The cut-over tenant `hostname` is bound in, or null when its binding is written here. K-68 step 3f: a
   * name this copy neither holds nor routes is routed by the tenant the call names (`named`), where that
   * tenant's bindings are its object's; the object answers only for a name of its own.
   */
  private hostnameCutOverTenant(hostname: string, named?: string | null): string | null {
    if (!this.directoryCutover) return null;
    const tenantId = hostnameTenantIn(this.sql, hostname) ?? (named && this.hostnamesCutOver(named) ? named : null);
    return tenantId !== null && this.hostnamesCutOver(tenantId) ? tenantId : null;
  }

  /** This directory as a `HostnameStore`. */
  private hostnameStore(): HostnameStore {
    return { sql: this.sql, admin: (entry) => this.recordAdmin(entry as unknown as AdminEntryInput) };
  }

  /** A cut-over hostname unit's answer (inside `scopeStep`); its refusal rethrown with its code. */
  private hostnameFirst<T>(tenantId: string, op: HostnameOp): Promise<T> {
    return this.directoryCutover!.scopeWrite<TupleOpResult>(tenantId, { kind: 'hostname', op }).then((r) => {
      if (!r || !('hostname' in r)) throw new Error(`tenant object did not run hostname ${op.kind} for ${tenantId}: it predates the hostname cut-over`);
      const answer = (r as HostnameOpResult).hostname;
      if ('refused' in answer) throw hostnameRefusalError(answer.refused);
      return answer.value as T;
    });
  }

  // -- roles (checker rule 1) -------------------------------------------------

  /**
   * Kept for a coordinator from before #2447, which calls it and reads the previous role (for the
   * audit `before`) or null. The definition is judged as `defineRoleOrRefusal` judges it, and a
   * refusal is THROWN, so such a coordinator cannot read it as the previous role and audit a change
   * that never happened.
   */
  defineRole(tenantId: string, role: RoleDefinition): RoleDefinition | null | Promise<RoleDefinition | null> {
    const settle = (outcome: { before: RoleDefinition | null } | { refused: string }): RoleDefinition | null => {
      if ('refused' in outcome) throw new Error(outcome.refused);
      return outcome.before;
    };
    const outcome = this.defineRoleOrRefusal(tenantId, role);
    return outcome instanceof Promise ? outcome.then(settle) : settle(outcome);
  }

  /**
   * INSERT OR REPLACE; answer the previous role (for the audit `before`) or null. Judged first, in
   * the same unit (#2447, `reservedRoleDefinitionRefusal`): against `reservation`, what the
   * coordinator's modules reserve and declare, and the tenant's roles as stored now, so no
   * concurrent definition lands between the read and the write. Whether the key is seated decides a
   * system-held definition of a key with no system-held definition stored (none at all included): its tenant-level seats are read here, in the unit, and
   * `seatedInScopes` carries what the coordinator read off the tenant's scopes. A refusal is answered
   * as data, so its text survives the hop, and writes nothing. The current coordinator calls this one
   * (the same split as `transitionScope` and `transitionScopeOrRefusal`), through `reply` (#2526),
   * with `audit`: the row, its `before` the role read here, commits with the definition. A
   * coordinator from before #2526 passes none and records its own.
   */
  defineRoleOrRefusal(
    tenantId: string,
    role: RoleDefinition,
    reservation: { reserved: readonly string[]; declared: readonly string[] } = { reserved: [], declared: [] },
    seatedInScopes = false,
    audit?: AdminEntryInput,
  ): { before: RoleDefinition | null } | { refused: string } | Promise<{ before: RoleDefinition | null } | { refused: string }> {
    // K-68 step 3e: a cut-over tenant's role is judged and written in its own object first, the
    // directory's copy and the admin row after it (`directory-cutover.ts`). Asked in the method's
    // first synchronous step, so the flag and the write that follows it are of the same moment.
    if (this.directoryCutover?.isCutOver(tenantId)) {
      return this.directoryCutover.defineRole(tenantId, role, reservation, seatedInScopes, (audit as unknown as CutoverAdminEntry | undefined) ?? null);
    }
    return this.ctx.storage.transactionSync(() => {
      const outcome = defineRoleRow(this.sql, tenantId, role, reservation, seatedInScopes, new Date().toISOString());
      if (audit && 'before' in outcome) this.recordAdmin({ ...audit, before: outcome.before });
      return outcome;
    });
  }

  /** Raw rows; the coordinator parses them through the `tenantRole` contract. One cut-over tenant's are its object's (3e). */
  listRoles(filter: { tenantId?: string; source?: string } & ListPage): RoleRow[] | Promise<RoleRow[]> {
    if (filter.tenantId && this.directoryCutover?.isCutOver(filter.tenantId)) return this.directoryCutover.listRoles(filter.tenantId, filter);
    return listRoleRows(this.sql, filter);
  }

  /** A role as stored; a cut-over tenant's from its object (3e). The decisions in this object read `readRole` directly. */
  getRole(tenantId: string, key: string): RoleDefinition | undefined | Promise<RoleDefinition | undefined> {
    if (this.directoryCutover?.isCutOver(tenantId)) return this.directoryCutover.getRole(tenantId, key);
    return readRole(this.sql, tenantId, key);
  }

  // -- tenant-level tuples (checker rules 1, 2, 4) ----------------------------
  // K-68 step 3e (the second family): a tenant whose flip froze its tuples in reads them from, and
  // writes them first to, its own object (`directory-cutover.ts`). Every unit below runs the same code
  // in either store (`directory-tenant-tuples.ts`); which one is asked in the method's first
  // synchronous step, so the flag and the write that follows it are of the same moment.

  /** Whether the tenant's tuples and removal fences are read from, and first written to, its own object. */
  private tuplesCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, TENANT_TUPLES) ?? false;
  }

  /** Whether the tenant's organizations are read from, and first written to, its own object (the third family). */
  private orgsCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, ORGS) ?? false;
  }

  /** Whether the tenant's entitlements are read from, and first written to, its own object (the fourth family). */
  private entitlementsCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, ENTITLEMENTS) ?? false;
  }

  /** Whether the tenant's identity links are read from, and first written to, its own object (the fifth family). */
  private identitiesCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, IDENTITIES) ?? false;
  }

  /** This directory as a `TupleStore`: its rows, its admin log, its orgs. */
  private tupleStore(): TupleStore {
    return {
      sql: this.sql,
      now: () => new Date().toISOString(),
      admin: (entry) => this.recordAdmin(entry as unknown as AdminEntryInput),
      orgKnown: (tenantId, orgId) => !!readOrgRow(this.sql, tenantId, orgId),
    };
  }

  /**
   * Run `fn` with no other call into this object between its first step and its end. For a cut-over
   * tenant's unit that reads what this directory still writes (a system switch, a connection) and
   * writes first in the tenant's object: the read, the object's write and the fallback are then one
   * step for every other call here, as the synchronous unit is for a tenant not cut over. A failure
   * is answered after the step, never thrown inside it (a throw there resets the object).
   */
  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const out = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        return { value: await fn() };
      } catch (error) {
        return { error };
      }
    });
    if ('error' in out) throw out.error;
    return out.value;
  }

  /**
   * A tenant tuple, upserted. With `audit` (#2526, `grant` at the tenant node, called through
   * `reply`), its admin row commits in the same transaction; without, as a coordinator from before
   * #2526 calls it, it is the bare write.
   */
  writeTenantTuple(
    tenantId: string,
    subject: string,
    relation: string,
    object: string,
    expiresAt: string | null,
    audit?: AdminEntryInput,
  ): void | Promise<void> {
    if (this.tuplesCutOver(tenantId)) {
      return this.directoryCutover!.tupleWrite(tenantId, {
        kind: 'write', subject, relation, object, expiresAt, audit: (audit as unknown as TupleAdminEntry | undefined) ?? null,
      }).then(() => undefined);
    }
    const write = () => {
      writeTenantTupleIn(this.tupleStore(), tenantId, subject, relation, object, expiresAt);
      return true;
    };
    if (audit) this.writeAndAudit(write, audit);
    else write();
  }

  /**
   * #2526: `assignRole` at the tenant node — the role's reservation judged (`reserved`, what the
   * coordinator's modules reserve to a system principal: a role mixing them with other keys is
   * refused, #2430), the tuple and its admin row, in one unit. A refusal is answered as data and
   * writes nothing. A role not defined here is not judged, as before.
   */
  assignTenantRole(
    tenantId: string,
    principal: string,
    roleKey: string,
    reserved: readonly string[],
    audit: AdminEntryInput,
  ): { refused?: string } | Promise<{ refused?: string }> {
    if (this.tuplesCutOver(tenantId)) {
      return this.directoryCutover!.tupleWrite(tenantId, {
        kind: 'assignRole', principal, roleKey, reserved: [...reserved], audit: audit as unknown as TupleAdminEntry,
      });
    }
    return this.ctx.storage.transactionSync(() =>
      assignTenantRoleIn(this.tupleStore(), tenantId, principal, roleKey, reserved, audit as unknown as TupleAdminEntry),
    );
  }

  /**
   * #2526: a tenant tuple that names an org — `grantToOrg` at the tenant node, and `addMember` —
   * with its admin row, in one unit, refused `not_found` when the org is not in the tenant. For a
   * cut-over tenant the org is asked here first: an org is never removed from a live tenant, so the
   * answer still holds when the object writes.
   */
  writeOrgTenantTuple(
    tenantId: string,
    orgId: string,
    subject: string,
    relation: string,
    object: string,
    expiresAt: string | null,
    audit: AdminEntryInput,
  ): void | Promise<void> {
    const unknown = () => substratError('not_found', `unknown org ${orgId} in tenant ${tenantId}`);
    if (this.orgsCutOver(tenantId)) {
      // The org and the tuple are both the object's: it judges the one and writes the other in one unit.
      return this.directoryCutover!.tupleWrite<{ unknownOrg?: true }>(tenantId, {
        kind: 'orgTuple', orgId, subject, relation, object, expiresAt, audit: audit as unknown as TupleAdminEntry,
      }).then((r) => {
        if (r.unknownOrg) throw unknown();
      });
    }
    if (this.tuplesCutOver(tenantId)) {
      if (!readOrgRow(this.sql, tenantId, orgId)) throw unknown();
      return this.directoryCutover!.tupleWrite(tenantId, {
        kind: 'write', subject, relation, object, expiresAt, audit: audit as unknown as TupleAdminEntry,
      }).then(() => undefined);
    }
    this.writeAndAudit(() => {
      if (!readOrgRow(this.sql, tenantId, orgId)) throw unknown();
      writeTenantTupleIn(this.tupleStore(), tenantId, subject, relation, object, expiresAt);
      return true;
    }, audit);
  }

  /**
   * #1743: a tenant-level `system:<module>` grant, refused while the record holds the module
   * off on any scope (`scopesSwitchedOffFor`). Synchronous, so the read and the write are one
   * DO unit; for a cut-over tenant, one exclusive step (`exclusive`), the switch read here and the
   * grant written first in the object. Answers the switched-off scopes; non-empty means nothing was
   * written. With `audit` (#2526, through `reply`), the row commits with the tuple, and a refusal
   * records none.
   */
  writeTenantSystemGrant(
    tenantId: string,
    moduleId: string,
    relation: string,
    expiresAt: string | null,
    audit?: AdminEntryInput,
  ): string[] | Promise<string[]> {
    if (this.tuplesCutOver(tenantId)) {
      return this.exclusive(async () => {
        const off = this.switchesCutOver(tenantId)
          ? await this.switchRead<string[]>(tenantId, { kind: 'switchedOffFor', moduleId })
          : scopesSwitchedOffFor(this.kernelSql, tenantId, moduleId);
        if (off.length > 0) return off;
        await this.directoryCutover!.tupleWrite(tenantId, {
          kind: 'write', subject: `system:${moduleId}`, relation, object: `tenant:${tenantId}`, expiresAt,
          audit: (audit as unknown as TupleAdminEntry | undefined) ?? null,
        });
        return [];
      });
    }
    let off: string[] = [];
    this.writeAndAudit(() => {
      off = scopesSwitchedOffFor(this.kernelSql, tenantId, moduleId);
      if (off.length > 0) return false;
      writeTenantTupleIn(this.tupleStore(), tenantId, `system:${moduleId}`, relation, `tenant:${tenantId}`, expiresAt);
      return true;
    }, audit);
    return off;
  }

  // -- the hostname map (K-26) ------------------------------------------------

  /** The admin read: the bare hostname row, for the bind/status/unbind paths. */
  readHostname(hostname: string): HostnameRow | undefined {
    return readHostnameIn(this.sql, hostname);
  }

  /**
   * "The instance of vertical Y in tenant T" (#1706) — the directory's half of addressing a
   * peer by slug. Reads every scope of that tenant bound to that vertical and hands them to the
   * kernel's one rule (`resolveVerticalInstanceFrom`: primary, active, exactly one), so this,
   * the pure host and any future caller cannot disagree about what resolves. Like
   * `readRoute`, this reads scope status: a suspended or archived instance is not a
   * callable one, and nothing downstream of this answer re-checks it on the hosted path (#1713).
   *
   * Names match EXACTLY (`slug: null`): this is the cross-vertical edges' read (the import
   * cursor's producer), which keeps exact matching. A peer call's tenant-pinned spelling is
   * `resolvePeerInstance`'s and `peerCallTarget`'s (#2252).
   */
  resolveVerticalInstance(tenantId: string, vertical: string): VerticalResolution | Promise<VerticalResolution> {
    if (this.peersCutOver(tenantId)) return this.peerRead(tenantId, { kind: 'vertical', vertical });
    const tenant: PeerTenant = { id: tenantId as TenantId, slug: null };
    return resolveVerticalInstanceFrom(peerCandidatesIn(this.sql, tenant, vertical), tenant, vertical);
  }

  /**
   * K-68 step 3f: whether a tenant's peer reads are its object's: its bindings (with its own row, the same
   * family), the scopes they join and the environments a caller that is no install is answered per. Then
   * none of them reads this directory's copy, which 3f drops.
   */
  private peersCutOver(tenantId: string): boolean {
    return (this.directoryCutover?.cutOverFor(tenantId, PEER_BINDINGS) ?? false) && this.scopesCutOver(tenantId) && this.environmentsCutOver(tenantId);
  }

  /** A peer read, in a cut-over tenant's object (`runPeerRead`). */
  private peerRead<T>(tenantId: string, q: PeerRead): Promise<T> {
    return this.directoryCutover!.tupleRead<T>(tenantId, { kind: 'peerRead', q });
  }

  /** Binding is read at call execution, so a queued invoke follows the current explicit choice. */
  resolvePeerInstance(tenantId: string, callerScopeId: string, vertical: string): PeerInstanceResolution | Promise<PeerInstanceResolution> {
    if (this.peersCutOver(tenantId)) return this.peerRead(tenantId, { kind: 'resolve', callerScopeId, vertical });
    return this.whenLevel(tenantId, () => resolvePeerInstanceIn(this.sql, this.kernelSql, peerTenantIn(this.sql, tenantId), callerScopeId, vertical));
  }

  /** The caller's row for the app `vertical` names, under whichever of the app's names it stands. */
  peerBinding(tenantId: string, callerScopeId: string, vertical: string) {
    if (this.peersCutOver(tenantId)) return this.peerRead<ReturnType<typeof peerBindingOfIn>>(tenantId, { kind: 'binding', callerScopeId, vertical });
    return this.whenLevel(tenantId, () => peerBindingOfIn(this.sql, peerTenantIn(this.sql, tenantId), callerScopeId, vertical));
  }

  peerBindings(tenantId: string, callerScopeId: string) {
    if (this.peersCutOver(tenantId)) return this.peerRead<ReturnType<typeof peerBindingsIn>>(tenantId, { kind: 'bindings', callerScopeId });
    return this.whenLevel(tenantId, () => peerBindingsIn(this.sql, tenantId, callerScopeId));
  }

  /** App contracts step 5: the live contract bindings pointing at a scope, which its provision seats. */
  // D-89 (row 14 step 3-3): each with the contracts its caller runs a use of with personal data, read
  // here from the versions, which the tenant's own object does not hold (`withPersonalUses`).
  contractBindingsTo(tenantId: string, targetScopeId: string): ContractBindingTo[] | Promise<ContractBindingTo[]> {
    // D-83 with D-89: a named environment's scope is bound from production's bindings only where the tenant's
    // reconciles run from its alarm, which takes back at once what production lets go
    // (`ENVIRONMENT_CONTRACT_BINDINGS_WAIT`). Without it, nothing: its next seat tombstones what it held.
    if (!this.environmentBindingsHeld() && namedEnvironmentScopeIn(this.kernelSql, tenantId, targetScopeId) !== null) return [];
    if (this.peersCutOver(tenantId)) {
      return this.peerRead<ContractBindingTo[]>(tenantId, { kind: 'contractsTo', targetScopeId }).then((rows) => withPersonalUses(this.kernelSql, rows));
    }
    return this.whenLevel(tenantId, () => withPersonalUses(this.kernelSql, scopeContractBindingsIn(this.kernelSql, tenantId, targetScopeId)));
  }

  /** The same for every install that holds one: what the provision reconcile compares each receipt with. */
  /** #4795: every tenant's entitlements, from the directory's own rows (a cut-over tenant's copy included). */
  fleetEntitlements(): (EntitlementRow & { tenant_id: string })[] {
    return this.sql
      .exec(`SELECT tenant_id, entitlement_key, expires_at, quota, plan, granted_at, granted_by FROM _substrat_entitlements`)
      .toArray() as unknown as (EntitlementRow & { tenant_id: string })[];
  }

  contractBindingTargets(): ContractBindingsOfTarget[] {
    return withPersonalUsesOfTargets(this.kernelSql, contractBindingTargetsIn(this.kernelSql));
  }

  /** #3625 (K-64): the home scope of (tenant, app, environment), or null (kernel `homeScopeIn`). */
  homeScopeOf(tenantId: TenantId, vertical: string, environment?: string): ScopeId | null | Promise<ScopeId | null> {
    if (this.environmentsCutOver(tenantId)) return this.environmentRead(tenantId, { kind: 'homeScope', vertical, environment: environment ?? null });
    return homeScopeIn(this.kernelSql, tenantId, vertical, environment);
  }

  /** D-83 (#3530 step 3): the app's environments in the tenant, production first (kernel `environmentsOf`). */
  listEnvironments(tenantId: TenantId, vertical: string): AppEnvironment[] | Promise<AppEnvironment[]> {
    if (this.environmentsCutOver(tenantId)) return this.environmentRead(tenantId, { kind: 'environments', vertical });
    return environmentsOf(this.kernelSql, tenantId, vertical);
  }

  // -- K-68 step 3e, the fifteenth family: an app's named environments (`directory-tenant-environments.ts`) --

  /** Whether the tenant's environments are read from, and first written to, its own object. */
  private environmentsCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, APP_ENVIRONMENTS) ?? false;
  }

  private environmentRead<T>(tenantId: string, q: EnvironmentRead): Promise<T> {
    return this.directoryCutover!.tupleRead<T>(tenantId, { kind: 'environmentRead', q });
  }

  /**
   * One environment write with its admin row, in one transaction: here, or first in a cut-over tenant's
   * object, in a scope step, since the object's unit reads the app's scopes and this copy judges a bind on
   * the environment. `op` is built inside the step, so what it reads here is level with the object.
   */
  private environmentWrite<K extends EnvironmentOp['kind']>(
    tenantId: string, op: () => Extract<EnvironmentOp, { kind: K }>,
    /** K-68 step 3f: the op as a cut-over tenant's is built, reading what it needs in its object; else `op`. */
    inObject?: () => Promise<Extract<EnvironmentOp, { kind: K }>>,
  ): EnvironmentAnswers[K] | Promise<EnvironmentAnswers[K]> {
    if (this.environmentsCutOver(tenantId)) {
      return this.scopeStep(tenantId, async () => {
        const { environment } = await this.directoryCutover!.scopeWrite<EnvironmentOpResult>(tenantId, { kind: 'environment', op: inObject ? await inObject() : op() });
        if ('refused' in environment) throw environmentRefusalError(environment.refused);
        return environment.answer as EnvironmentAnswers[K];
      });
    }
    const here = (): EnvironmentAnswers[K] => this.ctx.storage.transactionSync(() =>
      runEnvironmentOp({ sql: this.sql, admin: (entry) => this.recordAdmin(entry as unknown as AdminEntryInput) }, op()) as EnvironmentAnswers[K]);
    // D-83: a tenant whose scopes are cut over and whose environments are not yet (they are separate
    // families) writes a scope's reap claim and expiry first in its object, in a scope step, and this copy
    // learns them only once the step's owed write drains. The environment write runs in that same step, so
    // it never lands between a claim's read of the name and its write, and reads the claim once drained.
    if (this.scopesCutOver(tenantId)) return this.scopeStep(tenantId, async () => here());
    return here();
  }

  /**
   * Name the app's preview tagged `name` an environment: read, decided and written in one
   * transaction with its admin row, which names the preview's scope and never the name. A name that
   * is already one writes nothing and no row.
   */
  defineEnvironmentAndAudit(
    input: { tenantId: TenantId; vertical: string; name: string },
    by: string,
    audit: AdminEntryInput,
  ): EnvironmentAnswers['define'] | Promise<EnvironmentAnswers['define']> {
    return this.environmentWrite<'define'>(input.tenantId, () => ({ kind: 'define', input, at: new Date().toISOString(), by, audit: entryOf(audit) }));
  }

  /** Take an environment's name off its preview, with its admin row; the preview stays. */
  removeEnvironmentAndAudit(input: { tenantId: TenantId; vertical: string; name: string }, audit: AdminEntryInput): { removed: boolean } | Promise<{ removed: boolean }> {
    return this.environmentWrite<'remove'>(input.tenantId, () => ({ kind: 'remove', input, audit: entryOf(audit) }));
  }

  /**
   * #3530 step 4: record what an environment's own serving script now runs, compare-and-set on the
   * record the upload diffed from (kernel `setEnvironmentServingIn`), with its admin row in the
   * same transaction. False, with nothing written and no row, when the record moved since.
   */
  setEnvironmentServingAndAudit(
    input: { tenantId: TenantId; vertical: string; name: string },
    next: EnvironmentServing,
    expected: EnvironmentServing | null,
    audit: AdminEntryInput,
    claim?: string,
    /** #3638: what this serve acknowledges in this environment, judged and recorded here. */
    acknowledge?: EnvironmentServeAcknowledgement,
    /** D-83 with K-65: a newer major's fresh script, and earlier majors whose scripts are gone. */
    change?: EnvironmentServeChange,
  ): boolean | Promise<boolean> {
    const op = (served: string | null) => ({
      kind: 'serving' as const, input, next, expected, claim: claim ?? null, acknowledge: acknowledge ?? null, change: change ?? null,
      digests: [next.versionId, served].flatMap((id) => (id === null ? [] : checkpointSideIn(this.kernelSql, id) ?? [])),
      audit: entryOf(audit),
    });
    const moved = this.environmentWrite<'serving'>(
      input.tenantId, () => op(environmentServedVersionIn(this.kernelSql, input)),
      // K-68 step 3f: what the environment serves is its object's; a version's checkpoints are this directory's.
      async () => op(await this.environmentRead<string | null>(input.tenantId, { kind: 'servedVersion', vertical: input.vertical, name: input.name })),
    );
    // D-83 with D-89: what the environment now runs names what its uses take, so its pairs are armed.
    return this.armingReconciles(moved, this.environmentsOfApp(input.tenantId, input.vertical, 'caller'), { wrote: (m) => m });
  }

  /**
   * #3530 step 4: take an environment's serve lease (kernel `claimEnvironmentServeIn`), so its serves
   * run one at a time. Unaudited: it moves nothing a reader sees, and the serve it guards is audited.
   */
  claimEnvironmentServe(input: { tenantId: TenantId; vertical: string; name: string }, claim: string, leaseMs: number): boolean | Promise<boolean> {
    return this.environmentWrite<'claimServe'>(input.tenantId, () => {
      const now = Date.now();
      return { kind: 'claimServe', input, claim, now: new Date(now).toISOString(), until: new Date(now + leaseMs).toISOString() };
    });
  }

  /** #3530 step 4: give the lease back, if `claim` still holds it. */
  releaseEnvironmentServe(input: { tenantId: TenantId; vertical: string; name: string }, claim: string): void | Promise<void> {
    const released = this.environmentWrite<'releaseServe'>(input.tenantId, () => ({ kind: 'releaseServe', input, claim }));
    if (released) return released.then(() => undefined);
  }

  /**
   * #3530 step 6: give a named environment connections of its own, or take that back (kernel
   * `setEnvironmentEffectsIn`), with its admin row in the same transaction. No row when nothing changed.
   */
  setEnvironmentEffectsAndAudit(
    input: { tenantId: TenantId; vertical: string; name: string },
    effects: EnvironmentEffects,
    audit: AdminEntryInput,
  ): EnvironmentAnswers['effects'] | Promise<EnvironmentAnswers['effects']> {
    return this.environmentWrite<'effects'>(input.tenantId, () => ({ kind: 'effects', input, effects, audit: entryOf(audit) }));
  }

  /**
   * D-83 (#3530): give a named environment a recording for `target`, or take it away (kernel
   * `setEnvironmentPeerRecordingIn`), with its admin row in the same transaction. No row when nothing
   * changed. The row names the target and whether a recording is held, never the recording. The
   * recording is scrubbed here, whatever its mark says (`scrubbedPeerRecordingOf`), before the transaction.
   */
  async setEnvironmentPeerRecordingAndAudit(
    input: { tenantId: TenantId; vertical: string; name: string },
    target: string,
    raw: PeerRecording | null,
    audit: AdminEntryInput,
  ): Promise<{ changed: boolean; had: boolean }> {
    const recording = await scrubbedPeerRecordingOf(raw);
    return this.environmentWrite<'peerRecording'>(input.tenantId, () => ({ kind: 'peerRecording', input, target, recording, audit: entryOf(audit) }));
  }

  /**
   * D-93 Q3: give a named environment a recording of the connector `provider`, or take it away (kernel
   * `setEnvironmentConnectorRecordingIn`, which scrubs it whatever its mark says), with its admin row in
   * the same transaction. The row names the provider, never the recording. No row when nothing changed.
   */
  setEnvironmentConnectorRecordingAndAudit(
    input: { tenantId: TenantId; vertical: string; name: string },
    provider: string,
    recording: ConnectorRecording | null,
    audit: AdminEntryInput,
  ): { changed: boolean; had: boolean } | Promise<{ changed: boolean; had: boolean }> {
    return this.environmentWrite<'connectorRecording'>(input.tenantId, () => ({ kind: 'connectorRecording', input, provider, recording, audit: entryOf(audit) }));
  }

  /**
   * D-83 (#3530): pair a named environment with `target`'s environment `pair`, or by name again (kernel
   * `setEnvironmentPeerPairIn`), with its admin row in the same transaction. No row when nothing changed.
   */
  setEnvironmentPeerPairAndAudit(
    input: { tenantId: TenantId; vertical: string; name: string },
    target: string,
    pair: string | null,
    audit: AdminEntryInput,
  ): EnvironmentAnswers['peerPair'] | Promise<EnvironmentAnswers['peerPair']> {
    // D-83 with D-89: a pair moved moves which of the target app's environments is bound from production.
    return this.armingReconciles(
      this.environmentWrite<'peerPair'>(input.tenantId, () => ({ kind: 'peerPair', input, target, pair, audit: entryOf(audit) })),
      this.environmentsOfApp(input.tenantId, target, 'target'), { wrote: (o) => o.changed },
    );
  }

  /**
   * D-83 (#3530): a named environment's own value for the setting `key`, or that taken away (kernel
   * `setEnvironmentSettingIn`), with its admin row in the same transaction. The row names the key, never
   * the value. No row when nothing changed.
   */
  setEnvironmentSettingAndAudit(
    input: { tenantId: TenantId; vertical: string; name: string },
    key: string,
    value: string | null,
    audit: AdminEntryInput,
  ): EnvironmentSettingWrite | Promise<EnvironmentSettingWrite> {
    return this.environmentWrite<'setting'>(input.tenantId, () => ({ kind: 'setting', input, key, value, audit: entryOf(audit) }));
  }

  /**
   * D-83 (#3530): a named environment's own SECRET for the setting `key` (kernel `setEnvironmentSecretIn`),
   * sealed by the coordinator before it got here, with its admin row in the same transaction.
   */
  setEnvironmentSecretAndAudit(
    input: { tenantId: TenantId; vertical: string; name: string },
    key: string,
    sealed: SealedSecret,
    at: string,
    audit: AdminEntryInput,
  ): EnvironmentSettingWrite | Promise<EnvironmentSettingWrite> {
    return this.environmentWrite<'secret'>(input.tenantId, () => ({ kind: 'secret', input, key, sealed, at, audit: entryOf(audit) }));
  }

  /** D-83 (#3530): a named environment's secrets, sealed as they are held; the coordinator opens them to deliver. */
  environmentSecrets(input: { tenantId: TenantId; vertical: string; name: string }): EnvironmentSecretRow[] | Promise<EnvironmentSecretRow[]> {
    if (this.environmentsCutOver(input.tenantId)) return this.environmentRead(input.tenantId, { kind: 'secrets', input });
    return environmentSecretsIn(this.kernelSql, input);
  }

  /** #3530 step 6: which connections the scope's effects may go through (kernel `connectionReachIn`). */
  connectionReach(tenantId: TenantId, scopeId: string): ConnectionReach | Promise<ConnectionReach> {
    if (this.environmentsCutOver(tenantId)) return this.environmentRead(tenantId, { kind: 'reach', scopeId });
    return connectionReachIn(this.kernelSql, tenantId, scopeId);
  }

  /** D-93 Q4: what answers the scope's own connections' calls to `provider` (kernel `environmentRecordedConnectorIn`). */
  recordedConnector(tenantId: TenantId, scopeId: string, provider: string): RecordedConnector | null | Promise<RecordedConnector | null> {
    if (this.environmentsCutOver(tenantId)) return this.environmentRead(tenantId, { kind: 'recorded', scopeId, provider });
    return environmentRecordedConnectorIn(this.kernelSql, tenantId, scopeId, provider);
  }

  /** Directory write and endpoint checks share this DO's serialized unit. */
  setPeerBinding(
    tenantId: string, callerScopeId: string, vertical: string, targetScopeId: string | null, contracts: string | null = null, keepHeld = false,
    /** K-63: record the target as the caller's people master, take that off, or keep the row's (null). */
    people: boolean | null = null,
    /** Change only the live row already naming `targetScopeId`; refuse (`conflict`) when it went. */
    expectHeld = false,
  ): PeerBindingSet | Promise<PeerBindingSet> {
    const judge = () =>
      judgePeerBindingIn(this.sql, peerTenantIn(this.sql, tenantId), callerScopeId, vertical, targetScopeId, contracts, keepHeld, people ?? undefined, expectHeld);
    // #4401: an archive judges the bindings and writes the scope in one exclusive step, so a bind takes the
    // step wherever the scopes are the tenant object's, whichever store holds the bindings.
    const boundInObject = this.directoryCutover?.cutOverFor(tenantId, PEER_BINDINGS) ?? false;
    if (boundInObject || this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, async () => {
        // K-68 step 3f: judged on what the tenant's object holds, where its peer reads are its object's.
        const { answer, write, rearm } = this.peersCutOver(tenantId)
          ? await this.peerRead<PeerBindingJudgment>(tenantId, {
            kind: 'judge', callerScopeId, vertical, targetScopeId, contracts, keepHeld,
            ...(people !== null ? { people } : {}), ...(expectHeld ? { expectHeld } : {}),
          })
          : judge();
        if (write && boundInObject) await this.tenantRowFirst(tenantId, { kind: 'peer', write });
        else if (write) writePeerBindingIn({ sql: this.sql }, tenantId, write);
        return rearm ? this.armingReconciles(answer, [...rearm, ...this.environmentsOfTargets(tenantId, rearm)]) : answer;
      });
    }
    const { answer, write, rearm } = judge();
    if (write) writePeerBindingIn({ sql: this.sql }, tenantId, write);
    return rearm ? this.armingReconciles(answer, [...rearm, ...this.environmentsOfTargets(tenantId, rearm)]) : answer;
  }

  /**
   * D-91 (broker RFC §6.4, §8.1): whether the scope a platform exit named on a call through the egress
   * gate is that tenant's scope of that app, whether it is active, and whether it is the install, as
   * dispatch decides it (`readGatedCaller`). The router's `PeerCalls.gatedCaller` asks it for the fence,
   * which takes the scope's kind from here and never from the call. A read: nothing is published.
   *
   * Brought level first (`whenLevel`): a cut-over tenant's suspension is written in its own object before
   * this copy, so a copy behind would still read the scope or the tenant as active.
   */
  gatedCaller(tenantId: string, scopeId: string, app: string): GatedCallerAnswer | Promise<GatedCallerAnswer> {
    return this.whenLevel(tenantId, () => readGatedCaller(this.sql, { tenantId, scopeId, app }));
  }

  /**
   * Everything the router needs to place ONE peer call (#1706), in one round trip: the CALLER's
   * own scope record, and the target instance of `vertical` in that tenant with the script and
   * dispatch parameters that instance runs under (`readPeerCallTarget`, which the routing read
   * model publishes from too).
   *
   * `publish` (#3395, K-72) is the router's read-model miss: a dispatchable answer is queued for
   * publishing unless it is published already. A directory that predates it ignores the argument.
   * The answer is the same either way.
   *
   * `environments` (D-83, #3530 step 5) is a router that dispatches a named environment's pair as a
   * scope that is no install: only it is answered with the pair (`readPeerCallTarget`).
   *
   * `explain` (#3707) is `PEER_READ_MODEL=on`, the one router that logs why it asked: a residency-pinned
   * call's answer then says `pinned: true` (K-36), since it will never be published. Without it the
   * answer is the row it always was, so `off`'s and `compare`'s answers are unchanged.
   *
   * `recorded` (D-83, #3530) is a router switched to answer a named environment with no pair from its
   * recording (`ENVIRONMENT_RECORDED_PEER_CALLS`): only it is handed the recording, on that answer alone.
   *
   * `scopeId` (D-96) is the scope the call names: the target is that scope, or the answer is
   * `not-installed`. A directory from before ignores it, so the router checks the target it is given.
   */
  peerCallTarget(
    tenantId: string,
    callerScopeId: string,
    callerVertical: string,
    vertical: string,
    opts?: { publish?: boolean; environments?: boolean; explain?: boolean; recorded?: boolean; scopeId?: string; serving?: string },
  ): PeerCallTargetRow {
    const read = readPeerCallTarget(this.sql, tenantId, callerScopeId, callerVertical, vertical, {
      environments: opts?.environments === true,
      recorded: opts?.recorded === true,
      // D-89 with D-83: an environment's contract call goes through its app's binding only while
      // environments are bound for contracts at all, the one switch every derived binding reads.
      environmentBindings: this.environmentBindingsHeld(),
      ...(opts?.scopeId === undefined ? {} : { scopeId: opts.scopeId }),
      ...(opts?.serving === undefined ? {} : { serving: opts.serving }),
    });
    // D-96: an answer for the install a caller serves belongs to that one call, so it is never published.
    if (opts?.publish === true && opts.serving === undefined && this.routePublisher) {
      // Optional, as `readRoute`'s: a fill that cannot be queued must not fail a read that succeeded.
      // This method's own return starts the flush (`kickRouteReadModelAfterEveryCall`).
      try {
        this.routePublisher.requestPeerPublish({ tenantId, callerScopeId, callerVertical, vertical, ...(opts.scopeId === undefined ? {} : { scopeId: opts.scopeId }) }, read);
      } catch (err) {
        console.error('route read model: could not queue a peer-call miss for publishing', err);
      }
    }
    // #3707: a pinned answer is never published, and only this read knows it is pinned. Said only to a
    // router that asks (`on`), so every other router's answer is the row it always was.
    if (opts?.explain === true && read.source.pinned) return { ...read.row, pinned: true };
    return read.row;
  }

  /**
   * A sending broker's `subscribers` (K-74), for the router's supervisor relay entrypoint: which apps
   * of the caller's tenant import `type` from the caller's app, each with the receiver policy its
   * running version declares (`readRelaySubscribers`). A read, in two SQL statements. The router asks
   * it only for a binding it admits, which no deployment is given yet (#3491).
   *
   * `environments` (D-83, #3530) is a router switched to relay between two environments' brokers
   * (`ENVIRONMENT_BROKER_RELAY`): only it is answered for a named environment's caller, with the apps
   * whose pair of that environment imports the type.
   */
  relaySubscribers(
    tenantId: string,
    callerScopeId: string,
    callerVertical: string,
    type: string,
    opts?: { environments?: boolean },
  ): RelaySubscribersRow {
    return readRelaySubscribers(this.sql, tenantId, callerScopeId, callerVertical, type, {
      environments: opts?.environments === true,
      // D-83 with D-89: an environment's derived bindings only where its alarm takes them back at once.
      environmentBindings: this.environmentBindingsHeld(),
    });
  }

  /**
   * Request-path gate: only an active hostname, correctly paired active scope and active
   * owning tenant resolve (#1713). No lifecycle fields cross the wire: refusal is the existing
   * unresolved route. CP-less direct/background calls and already-dispatched requests are
   * outside this gate.
   *
   * `publish` (#3395) is the router's read-model miss: the route is queued for publishing
   * unless it is published already. The answer is the same either way.
   */
  readRoute(hostname: string, opts?: { publish?: boolean }): RouteRow | undefined | Promise<RouteRow | undefined> {
    const copied = this.routeRow(hostname, false);
    const mode = Reflect.get(this.env as object, ROUTE_READS_SWITCH) as string | undefined;
    // Unswitched, the hot path is what it was: one statement, answered in the same turn.
    if (mode !== 'compare' && mode !== 'object') return this.routeAnswered(hostname, copied, opts);
    return this.readRouteSwitched(hostname, copied, mode, opts);
  }

  /**
   * `readRoute` with `DIRECTORY_ROUTE_READS` on. Under `compare` the copy answers at once and the
   * comparison runs after it, off the request (`compareRouteRead`). Under `object` the tenant's object
   * answers, given `routeReadLimits().timeoutMs`; past it, or on a throw, the copy answers as it stands
   * (`routeCopyAsItStands`).
   */
  private async readRouteSwitched(hostname: string, copied: RouteRow | undefined, mode: 'compare' | 'object', opts?: { publish?: boolean }): Promise<RouteRow | undefined> {
    if (mode === 'compare') {
      this.compareRouteRead(hostname, copied);
      return this.routeAnswered(hostname, copied, opts);
    }
    const { timeoutMs } = this.routeReadLimits();
    let there: { tenantId: string; row: RouteRow | undefined } | undefined;
    try {
      there = await withinMs(this.routeReadElsewhere(hostname), timeoutMs);
    } catch (err) {
      this.routeReadNote('error', () => console.error('directory: a cut-over tenant’s object could not be asked for a route, the copy answered', err));
      return this.routeAnswered(hostname, this.routeCopyAsItStands(hostname, copied), opts);
    }
    return this.routeAnswered(hostname, there ? there.row : copied, opts);
  }

  /** The route reads' bounds: the production defaults, other in a test directory. */
  protected routeReadLimits(): { timeoutMs: number; comparesInFlight: number } {
    return { timeoutMs: ROUTE_READ_TIMEOUT_MS, comparesInFlight: ROUTE_READ_COMPARES_IN_FLIGHT };
  }

  /** The comparisons still running (`compareRouteRead`), at most `routeReadLimits().comparesInFlight`. */
  private readonly routeCompares = new Set<Promise<void>>();

  /**
   * `compare`'s half after the answer: the tenant's object asked for the route the copy gave, within the
   * timeout, and a difference logged by field name. Past its bound of comparisons running, one is skipped
   * and counted, so a slow object holds no more than that many asks open.
   */
  private compareRouteRead(hostname: string, copied: RouteRow | undefined): void {
    const { timeoutMs, comparesInFlight } = this.routeReadLimits();
    if (this.routeCompares.size >= comparesInFlight) {
      this.routeReadNote('skipped', (suppressed) => console.warn(JSON.stringify({ msg: 'directory: route read comparisons at their bound, one skipped', suppressed })));
      return;
    }
    const run: Promise<void> = (async () => {
      const there = await withinMs(this.routeReadElsewhere(hostname), timeoutMs);
      if (!there) return;
      const fields = routeRowDifference(copied, there.row);
      if (fields.length === 0) return;
      // Counts and field names only: neither the name nor any value leaves the directory in a log line.
      this.routeReadNote('differs', (suppressed) => console.warn(JSON.stringify({
        msg: 'directory: route read differs between the directory’s copy and the tenant’s object, the copy answered',
        tenant: there.tenantId, copy: copied ? 'route' : 'none', object: there.row ? 'route' : 'none', fields, suppressed,
      })));
    })()
      .catch((err: unknown) => this.routeReadNote('error', () => console.error('directory: a cut-over tenant’s object could not be asked for a route, the copy answered', err)))
      .finally(() => this.routeCompares.delete(run));
    this.routeCompares.add(run);
    this.ctx.waitUntil(run);
  }

  /**
   * `object`'s fallback: the copy's answer as it stands. It is not drained first, as `readRegionRoute` drains:
   * a drain is an exclusive step (`scopeStep`, `blockConcurrencyWhile`) that asks the same tenant object, and
   * this fallback is taken exactly when that object is slow or down, so the drain would hold every call to
   * this directory, for every tenant, behind it. Where the copy may lack a write its object holds
   * (`scopesBehind`, a suspension among them), a line says so; the cut-over's alarm drains it.
   */
  private routeCopyAsItStands(hostname: string, copied: RouteRow | undefined): RouteRow | undefined {
    const tenantId = copied?.tenant_id ?? hostnameTenantIn(this.sql, hostname);
    if (tenantId && this.directoryCutover?.scopesBehind(tenantId)) {
      this.routeReadNote('behind', (suppressed) => console.error(JSON.stringify({
        msg: 'directory: a route’s copy may be behind its tenant’s object, which could not be asked; the copy answered as it stands',
        tenant: tenantId, suppressed,
      })));
    }
    return copied;
  }

  /**
   * K-68 step 3f: a hostname's route read where its tenant's rows are, for a tenant cut over with every
   * table the route read joins (its hostnames, its scopes, its own row and its environments), the version
   * and serving policy read from the registry's rows here (`routeReadRowOf`). The tenant is the one this
   * copy routes the name to, else the registry's live claim on it. `undefined` when no such tenant holds
   * the name: the copy's answer stands. Throws when the object cannot be asked.
   */
  private async routeReadElsewhere(hostname: string): Promise<{ tenantId: string; row: RouteRow | undefined } | undefined> {
    if (!this.directoryCutover?.anyCutOver()) return undefined;
    const tenantId = hostnameTenantIn(this.sql, hostname) ?? (await durableRegistryReads(this.env)?.hostnameClaim(hostname))?.tenantId ?? null;
    if (tenantId === null || !this.routesCutOver(tenantId)) return undefined;
    const read = await this.tenantRouteSource(tenantId, hostname);
    if (read === undefined) return undefined;
    return { tenantId, row: (read ? routeReadRowOf(read, this.sql) : null) ?? undefined };
  }

  /** One hostname's route source in a cut-over tenant's object (`routeSources`); `undefined` where none is bound. */
  private async tenantRouteSource(tenantId: string, hostname: string): Promise<RouteSourceRead | null | undefined> {
    const sources = durableMirrorSender(this.env)?.routeSources;
    if (!sources) return undefined;
    return (await sources(tenantOwnerOf(tenantId), [hostname]))[0] ?? null;
  }

  /** Whether every table the route read joins is a tenant's object's (`routeReadElsewhere`). */
  private routesCutOver(tenantId: string): boolean {
    return this.hostnamesCutOver(tenantId) && this.scopesCutOver(tenantId) && this.tenantRowCutOver(tenantId) && this.environmentsCutOver(tenantId);
  }

  /** The last minute's route-read notes, per kind: at most one line a minute each, the rest counted. */
  private routeReadNotes = new Map<string, { at: number; suppressed: number }>();
  private routeReadNote(kind: string, log: (suppressed: number) => void): void {
    const now = Date.now();
    const held = this.routeReadNotes.get(kind);
    if (held && now - held.at < ROUTE_READ_NOTE_MS) {
      held.suppressed++;
      return;
    }
    this.routeReadNotes.set(kind, { at: now, suppressed: 0 });
    log(held?.suppressed ?? 0);
  }

  /** The answer, queued for the read model on the router's miss (`publish`). */
  private routeAnswered(hostname: string, row: RouteRow | undefined, opts?: { publish?: boolean }): RouteRow | undefined {
    if (!row) return undefined;
    if (opts?.publish === true && this.routePublisher) {
      // Optional: a fill that cannot be queued (storage full) must not fail a read that succeeded. The
      // route stays unpublished, and the next miss asks again.
      try {
        this.routePublisher.requestPublish(hostname);
        this.kickRouteReadModel();
      } catch (err) {
        console.error('route read model: could not queue a miss for publishing', hostname, err);
      }
    }
    return row;
  }

  /** The release and policy must come from the same statement even during an in-place serve.
   * Until fleet residency is verified, exclude pinned routes. The publisher intersects
   * sibling names with the set of eligible routes before anything leaves the control plane. */
  async readRegionRoute(hostname: string, tenantId: string): Promise<{ target: RouteTarget; release: string } | undefined> {
    // A tenant object can have committed a suspension before the fallback copy
    // caught up. Drain under the same exclusive step as the read when behind.
    return this.whenLevel(tenantId, () => {
      const row = this.routeRow(hostname, true);
      if (row?.tenant_id !== tenantId || !row.release_id) return undefined;
      const target = toRouteTarget(row);
      return target?.primary && target.deploymentRef ? { target, release: row.release_id } : undefined;
    });
  }

  private routeRow(hostname: string, regional: boolean) {
    // Join the scope's dispatch script, so the router resolves it in the same one
    // directory read (orchestration.md §5.4). A scope whose data lives in the stable
    // serving script (#286) routes THERE — per-scope truth, because rerouting a scope
    // whose Durable Objects sit in a per-version script would resolve empty storage.
    // Falls back to the bound version's own script (legacy per-version dispatch); LEFT
    // joins: a scope with neither resolves with deployment_ref = null.
    //
    // `outbound_json` is the declared outbound surface of the CODE THIS DISPATCH RUNS
    // (#303, D-46): the serving script executes the registry's serving version, so when
    // serving_ref wins the list comes from THAT version's manifest, not the scope's
    // bound one (the two can skew mid-promote — the policy must follow the bundle).
    // The per-version fallback runs the bound version's bundle, so it reads vv's.
    // json_extract keeps the hot path from parsing whole manifests in JS: SQLite hands
    // back just the `outbound` array as JSON text, or NULL for a pre-#303 manifest —
    // which the egress worker treats as unenforced-but-metered.
    const row = this.sql
      .exec(regional ? REGION_ROUTE_SQL : READ_ROUTE_SQL, hostname)
      .toArray()[0] as unknown as
      | (Omit<RouteRow, 'primary' | 'scope_hostnames'> & {
          release_id?: string | null;
          kind: string;
          forked_from: string | null;
          scope_hostnames_json: string;
        })
      | undefined;
    if (!row) return undefined;
    // #2005: the predicate runs here, once, rather than travelling as two columns for the
    // router to re-derive — every reader of the directory answers it the same way.
    const { kind, forked_from, scope_hostnames_json, ...route } = row;
    return {
      ...route,
      primary: isPrimaryScopeRow({ kind, forked_from }),
      scope_hostnames: JSON.parse(scope_hostnames_json) as string[],
    };
  }

  /**
   * Demote any current canonical for this surface — exactly one may hold it. This and
   * `upsertHostname` are `bindHostnameInDirectory`'s steps; a coordinator from before #2526 still
   * calls them directly.
   */
  demoteCanonical(scopeId: string, surface: string): void {
    this.sql.exec(
      'UPDATE hostnames SET canonical = 0 WHERE scope_id = ? AND surface = ?',
      scopeId, surface,
    );
  }

  upsertHostname(h: {
    hostname: string; tenantId: string; scopeId: string; verticalSlug: string | null;
    surface: string; region: string | null; canonical: boolean; createdAt: string;
  }): void {
    // INSERT OR REPLACE resets issuance columns to NULL — a (re)bind starts a fresh
    // lifecycle, so any prior CF hostname id / DNS records must not linger onto the new
    // one. `pending` is the birth state; issuance moves it from there.
    this.sql.exec(
      `INSERT OR REPLACE INTO hostnames
         (hostname, tenant_id, scope_id, vertical_slug, surface, region,
          status, status_note, canonical, created_at, custom_hostname_id, validation_records)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL, NULL)`,
      h.hostname, h.tenantId, h.scopeId, h.verticalSlug, h.surface, h.region,
      h.canonical ? 1 : 0, h.createdAt,
    );
  }

  /**
   * #2526: `bindHostname` as one unit — the scope (in the tenant), the name's current holder and
   * whether it released the name (archived or reaped), the demotion of the surface's canonical,
   * the bind and its admin row, whose vertical is the scope's as read here. A name another live
   * scope holds is refused `conflict`, writing nothing; so is the demotion when the bind fails.
   */
  bindHostnameInDirectory(h: HostnameBind, audit: AdminEntryInput): void | Promise<void> {
    // K-68 step 3e, the tenth family: a cut-over tenant's binding is written in its own object first. A
    // name another cut-over tenant may hold (an owed bind's route, or this copy's row) is judged the same
    // way whichever tenant binds it, once that tenant is brought level: on this copy alone, a bind here
    // would take a name still owed to it, or replace its row here while its object kept the binding.
    if (this.hostnamesCutOver(h.tenantId) || this.hostnameHeldElsewhereCutOver(h)) return this.bindHostnameFirst(h, audit);
    this.ctx.storage.transactionSync(() => {
      if (!readScopeRecordIn(this.sql, h.tenantId, h.scopeId)) throw substratError('not_found', `unknown scope ${h.scopeId} in tenant ${h.tenantId}`);
      this.hostnameHolderToRelease(h);
      bindHostnameIn(this.hostnameStore(), h, audit as unknown as HostnameAdminEntry);
    });
  }

  /**
   * Whether `hostname` is free for `h`'s scope, judged on this directory's copy: a hostname routes to exactly
   * one place, and silently rebinding would move another tenant's traffic, so a name another live scope
   * holds is refused `conflict`. Exception: the holder is ARCHIVED or REAPED (a deleted app, storage since
   * wiped): it has released the name, so the rebind reclaims it. Answers the holder's row when it is another
   * tenant's, which a cut-over bind removes there first; a holder in the same tenant is replaced by the bind.
   */
  private hostnameHolderToRelease(
    h: HostnameBind,
    judged?: { row: HostnameRow | null; holder: ScopeRow | undefined },
  ): { row: HostnameRow; held: boolean } | null {
    const existing = judged ? judged.row : this.readHostname(h.hostname);
    if (!existing || existing.scope_id === h.scopeId) return null;
    const holder = judged ? judged.holder : readScopeRecordIn(this.sql, existing.tenant_id, existing.scope_id);
    if (holder?.status !== 'archived' && holder?.status !== 'reaped') {
      throw substratError('conflict', `hostname '${h.hostname}' is already bound to another scope`);
    }
    if (existing.tenant_id === h.tenantId) return null;
    // A released name that is held is its team's to bind again, and nobody else's (`hostnameIsHeld`).
    const held = hostnameIsHeld(existing, holder);
    if (held) {
      const team = this.sql.exec('SELECT status FROM tenants WHERE tenant_id = ?', existing.tenant_id).toArray()[0] as
        { status: string } | undefined;
      if (!hostnameHoldLapsed(team?.status, holder.archived_at, new Date())) {
        throw substratError('conflict', `hostname '${h.hostname}' is already bound to another scope`);
      }
    }
    return { row: existing, held };
  }

  /**
   * K-68 step 3f: the name's row and its holder's scope, where they are held: this copy's row, else the binding
   * tenant's own object where its bindings are cut over, else the object of the tenant the registry's claim
   * names (a hostname is the registry's claim, the owner's 2026-12-10 answer), brought level first. The
   * holder's scope is read where that tenant's scopes are. So a tenant whose copy is gone still holds its names.
   */
  private async hostnameRowJudged(h: HostnameBind): Promise<{ row: HostnameRow | null; holder: ScopeRow | undefined }> {
    const inObject = (tenantId: string) => this.hostnamesCutOver(tenantId)
      ? this.directoryCutover!.tupleRead<HostnameRow | null>(tenantId, { kind: 'hostnameRead', q: { kind: 'hostname', hostname: h.hostname } })
      : Promise.resolve(null);
    let row = this.readHostname(h.hostname) ?? await inObject(h.tenantId);
    if (!row) {
      const claim = await durableRegistryReads(this.env)?.hostnameClaim(h.hostname);
      if (claim && claim.tenantId !== h.tenantId) {
        await this.directoryCutover!.catchUpScopes(claim.tenantId);
        row = await inObject(claim.tenantId);
      }
    }
    if (!row || row.scope_id === h.scopeId) return { row: row ?? null, holder: undefined };
    return { row, holder: await this.getScopeRecord(row.tenant_id, row.scope_id) };
  }

  /**
   * Whether `h.hostname` may be held by a tenant other than `h`'s whose writes reach this copy late: one an
   * owed bind routed it to, or this copy's holder, while that tenant's bindings are cut over or it is behind.
   */
  private hostnameHeldElsewhereCutOver(h: HostnameBind): boolean {
    if (!this.directoryCutover) return false;
    const routed = hostnameTenantIn(this.sql, h.hostname);
    const held = this.readHostname(h.hostname)?.tenant_id ?? null;
    return [routed, held].some((other) =>
      other !== null && other !== h.tenantId && (this.hostnamesCutOver(other) || this.directoryCutover!.scopesBehind(other)));
  }

  /**
   * A bind judged in one exclusive step. Every tenant that may hold the name is brought level first (the one
   * an owed bind routed it to, then the copy's holder), so the judgement here meets what their objects hold.
   * A name reclaimed from another tenant's released scope is removed there first (its object's, when that
   * tenant's bindings are cut over: the release of its registry claim rides that write). A cut-over tenant's
   * bind is then written in its object, the name routed to it before the object is asked and unrouted when
   * it refuses; any other tenant's is written here, in the same step (its statements run with no await
   * between them, so they commit together).
   */
  private bindHostnameFirst(h: HostnameBind, audit: AdminEntryInput): Promise<void> {
    return this.scopeStep(h.tenantId, async () => {
      const routed = hostnameTenantIn(this.sql, h.hostname);
      if (routed !== null && routed !== h.tenantId) await this.directoryCutover!.catchUpScopes(routed);
      const copy = this.readHostname(h.hostname);
      if (copy && copy.tenant_id !== h.tenantId) await this.directoryCutover!.catchUpScopes(copy.tenant_id);
      // The binding tenant's scope, as its object holds it where its scopes are cut over (3f), else this copy,
      // level here (`scopeStep`): an unknown scope releases nothing.
      if (!(await this.getScopeRecord(h.tenantId, h.scopeId))) throw substratError('not_found', `unknown scope ${h.scopeId} in tenant ${h.tenantId}`);
      // K-68 step 3f: the holder found where its row is, so a copy that is gone hides no holder.
      const release = this.hostnameHolderToRelease(h, await this.hostnameRowJudged(h));
      if (release) {
        const owner = { tenantId: release.row.tenant_id, scopeId: release.row.scope_id };
        // A held row reaches here only once its hold has lapsed, and is released as such.
        const free = release.held;
        if (this.hostnamesCutOver(release.row.tenant_id)) {
          const answer = await this.hostnameFirst<RemovedHostname | KeptHostname | null>(release.row.tenant_id, {
            kind: 'delete', hostname: h.hostname, owner, audit: null, free,
          });
          // Held by the object's own reading, so the name is not ours to bind.
          if (answer && 'kept' in answer) throw substratError('conflict', `hostname '${h.hostname}' is already bound to another scope`);
          // Its fallback must have landed before the new binding is written here: the removal it owes
          // names the row by hostname alone, so applied later it would remove the binding made below.
          await this.directoryCutover!.catchUpScopes(release.row.tenant_id);
          // And its release must have reached the registry before the new claim does, or the claim is refused.
          await this.directoryCutover!.settleClaimsOf(release.row.tenant_id);
        } else deleteHostnameIn(this.hostnameStore(), h.hostname, owner, null, free);
      }
      if (!this.hostnamesCutOver(h.tenantId)) {
        bindHostnameIn(this.hostnameStore(), h, audit as unknown as HostnameAdminEntry);
        return;
      }
      // The registry's own view, which a retry of a refused bind needs: this copy no longer names the old holder.
      await this.directoryCutover!.settleReleaseOf(h.tenantId, h.hostname);
      const recorded = routeHostnameIn(this.sql, h.hostname, h.tenantId, new Date().toISOString());
      try {
        await this.hostnameFirst<null>(h.tenantId, { kind: 'bind', bind: h, audit: audit as unknown as HostnameAdminEntry });
      } catch (err) {
        if (recorded && isSubstratError(err)) unrouteHostnameIn(this.sql, h.hostname);
        throw err;
      }
    });
  }

  /**
   * With `audit` (#2526, through `reply`): the row is read here — refused `not_found` when the
   * name is not bound — and a status it already holds writes nothing and records nothing;
   * otherwise the update and its admin row, its target and `before` from that read, commit as
   * one unit. Answers whether it wrote. Without, as a coordinator from before #2526 calls it, the
   * bare update.
   */
  setHostnameStatus(hostname: string, status: string, note: string | null, audit?: AdminEntryInput): boolean | Promise<boolean> {
    const entry = (audit ?? null) as unknown as HostnameAdminEntry | null;
    const cut = this.hostnameCutOverTenant(hostname, audit?.tenantId);
    if (cut !== null) return this.scopeStep(cut, () => this.hostnameFirst<boolean>(cut, { kind: 'status', hostname, status, note, audit: entry }));
    return this.auditedHostnameUpdate(() => setHostnameStatusIn(this.hostnameStore(), hostname, status, note, entry), audit);
  }

  /**
   * #2526: a hostname update with its admin row. Without `audit`, the bare `write`. With it, one
   * unit: the row read (refused `not_found` when the name is not bound), nothing written and
   * nothing recorded when `unchanged` judges it so, else the write and the row, whose target and
   * `before` status are the row as read.
   */
  private auditedHostnameUpdate(update: () => boolean, audit?: AdminEntryInput): boolean {
    if (!audit) return update();
    return this.ctx.storage.transactionSync(update);
  }

  /**
   * Record the result of a Cloudflare-for-SaaS issuance step (§4.7) — the status the
   * poll resolved to, plus the CF hostname id and the DNS records to publish. The CF id
   * is written once (on create) and preserved on later reconciles (poll passes leave it
   * `undefined`); the DNS records and status are refreshed each pass. This is the only
   * writer that moves a hostname off `pending` into `verifying`/`active`/`failed` for a
   * custom domain.
   *
   * With `audit` (#2526, through `reply`): the row is read here — refused `not_found` when the
   * name is not bound — and a poll that finds nothing changed (the same status, the same records,
   * the id already set) writes nothing and records nothing; otherwise the update and its admin
   * row, its target and `before` from that read, commit as one unit. Answers whether it wrote.
   * Without, as a coordinator from before #2526 calls it, the bare update.
   */
  setHostnameIssuance(
    hostname: string,
    fields: {
      status: string;
      note: string | null;
      customHostnameId?: string | null;
      validationRecords: string | null;
    },
    audit?: AdminEntryInput,
  ): boolean | Promise<boolean> {
    // A poll that changes nothing is not an event, so the reconcile sweep does not flood the
    // admin log with no-op rows every interval (`setHostnameIssuanceIn`). No records are stored as NULL.
    const entry = (audit ?? null) as unknown as HostnameAdminEntry | null;
    const cut = this.hostnameCutOverTenant(hostname, audit?.tenantId);
    if (cut !== null) return this.scopeStep(cut, () => this.hostnameFirst<boolean>(cut, { kind: 'issuance', hostname, fields, audit: entry }));
    return this.auditedHostnameUpdate(() => setHostnameIssuanceIn(this.hostnameStore(), hostname, fields as HostnameIssuance, entry), audit);
  }

  /**
   * Delete a binding and answer the row it removed, or null. With `owner`, only while the row
   * still names that tenant and scope (#2285): the delete decides it, not an earlier read.
   * With `audit` (#2526, through `reply`), the admin row, its target and `before` from the row
   * removed, commits with the delete; a delete that removed nothing records nothing.
   */
  deleteHostname(
    hostname: string,
    owner?: { tenantId: string; scopeId: string },
    audit?: AdminEntryInput,
    free?: boolean,
  ): RemovedHostname | KeptHostname | null | Promise<RemovedHostname | KeptHostname | null> {
    const cut = this.hostnameCutOverTenant(hostname, owner?.tenantId ?? audit?.tenantId);
    if (cut !== null) {
      return this.scopeStep(cut, () => this.hostnameFirst<RemovedHostname | KeptHostname | null>(cut, {
        kind: 'delete', hostname, owner: owner ?? null, audit: (audit ?? null) as unknown as HostnameAdminEntry | null, free,
      }));
    }
    let answer: RemovedHostname | KeptHostname | null = null;
    let removed: RemovedHostname | null = null;
    this.writeAndAudit(() => {
      answer = deleteHostnameIn(this.hostnameStore(), hostname, owner ?? null, null, free);
      removed = answer !== null && !('kept' in answer) ? answer : null;
      return removed !== null;
    }, audit && (() => ({
      ...audit, tenantId: removed!.tenant_id, scopeId: removed!.scope_id, before: { hostname, status: removed!.status },
    })));
    return answer;
  }

  listHostnames(filter: HostnameListFilter): HostnameRow[] | Promise<HostnameRow[]> {
    // K-68 step 3e: one cut-over tenant's bindings are its object's; the fleet's list reads this copy.
    if (filter.tenantId && this.hostnamesCutOver(filter.tenantId)) {
      return this.directoryCutover!.tupleRead<HostnameRow[]>(filter.tenantId, { kind: 'hostnameRead', q: { kind: 'hostnames', filter } });
    }
    return listHostnamesIn(this.sql, filter);
  }

  // -- vertical + version registry (#31) --------------------------------------

  readVertical(slug: string): VerticalRow | undefined {
    return this.sql
      .exec('SELECT * FROM verticals WHERE slug = ?', slug)
      .toArray()[0] as unknown as VerticalRow | undefined;
  }

  insertVertical(slug: string, name: string, source: string, ownerTenant: string | null, envSpec: string | null, installSpec: string | null, listed: number, createdAt: string,
    audit?: AdminEntryInput, builtForScope?: string | null): void {
    // #2501: the slug's ownership period opens with its row, in the same transaction.
    this.writeAndAudit(() => {
      // Each script name belongs to one slug for good, judged beside the insert.
      assertScriptNamesFree(doRedactionSql(this.sql), slug);
      const changed = this.sql.exec(
        'INSERT INTO verticals (slug, name, source, owner_tenant, env_spec, install_spec, listed, built_for_scope, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        slug, name, source, ownerTenant, envSpec, installSpec, listed, builtForScope ?? null, createdAt,
      ).rowsWritten > 0;
      if (changed) openVerticalOwnerRow(doRedactionSql(this.sql), slug, ownerTenant, createdAt);
      return changed;
    }, audit);
  }

  /** Refresh a vertical's declared env-spec + install-spec (both evolve with the manifest).
   *  `listed` rides along ONLY for builtin re-seeds (null ⇒ leave it alone): a pushed
   *  vertical's `listed` is the staff publish decision, never touched by a re-push. */
  updateVerticalManifestMeta(slug: string, envSpec: string | null, installSpec: string | null, listed?: number | null): void {
    this.sql.exec('UPDATE verticals SET env_spec = ?, install_spec = ? WHERE slug = ?', envSpec, installSpec, slug);
    if (listed !== null && listed !== undefined) {
      this.sql.exec('UPDATE verticals SET listed = ? WHERE slug = ?', listed, slug);
    }
  }

  /**
   * Publish/unpublish a vertical to the public marketplace + resolve any pending request. Listing
   * refuses a prod version that is auto-admitted (only its author has read it), judged on the
   * channel as this unit reads it (#2528).
   */
  updateVerticalListed(slug: string, listed: number, audit?: AdminEntryInput): void {
    this.updateVertical(slug, 'listed = ?, publish_requested_at = NULL', [listed], (r) => {
      if (listed) {
        const prod = this.sql
          .exec(
            `SELECT v.id, v.admission_note FROM vertical_channels c JOIN vertical_versions v ON v.id = c.version_id
              WHERE c.vertical_slug = ? AND c.channel = 'prod'`,
            slug,
          )
          .toArray()[0] as { id: string; admission_note: string | null } | undefined;
        if (prod?.admission_note === AUTO_ADMISSION_NOTE) throw autoAdmittedProdRefusal(slug, prod.id);
      }
      return { listed: !!r.listed };
    }, audit);
  }

  /** Record a builder's pending publish request (marketplace-publish.md §5). */
  updateVerticalPublishRequest(slug: string, requestedAt: string, audit?: AdminEntryInput): void {
    this.updateVertical(slug, 'publish_requested_at = ?', [requestedAt], () => null, audit);
  }

  /** Block/unblock new installs of a vertical (staff kill-switch). */
  updateVerticalInstallsBlocked(slug: string, blocked: number, audit?: AdminEntryInput): void {
    this.updateVertical(slug, 'installs_blocked = ?', [blocked], (r) => ({ installsBlocked: !!r.installs_blocked }), audit);
  }

  /** Grant/revoke the tenant-provisioner capability (#412, staff grant). */
  updateVerticalTenantProvisioner(slug: string, granted: number, audit?: AdminEntryInput): void {
    this.updateVertical(slug, 'tenant_provisioner = ?', [granted], (r) => ({ tenantProvisioner: !!r.tenant_provisioner }), audit);
  }

  /** Grant/revoke the email-sender capability (#303, staff grant). */
  updateVerticalEmailSender(slug: string, granted: number, audit?: AdminEntryInput): void {
    this.updateVertical(slug, 'email_sender = ?', [granted], (r) => ({ emailSender: !!r.email_sender }), audit);
  }

  /** Set the owner's Workers trace rates (#3358). */
  updateVerticalTraceSampling(slug: string, serving: number, previews: number, audit?: AdminEntryInput): void {
    this.updateVertical(slug, 'trace_sampling = ?, preview_trace_sampling = ?', [serving, previews],
      (r) => ({ serving: r.trace_sampling ?? 0, previews: r.preview_trace_sampling ?? 0 }), audit);
  }

  /**
   * #2528: one vertical row update whose row reads its `before` (and runs its guard, by throwing)
   * from the vertical as this unit reads it, so neither can be stale against the write.
   */
  private updateVertical(slug: string, set: string, args: (string | number)[], judge: (r: VerticalRow) => unknown,
    audit?: AdminEntryInput): void {
    let before: unknown = null;
    this.writeAndAudit(() => {
      const r = this.readVertical(slug);
      if (!r) throw substratError('not_found', `unknown app '${slug}'`);
      before = judge(r);
      return this.sql.exec(`UPDATE verticals SET ${set} WHERE slug = ?`, ...args, slug).rowsWritten > 0;
    }, audit && (() => ({ ...audit, before })));
  }

  /**
   * How many scopes a vertical still backs, split by liveness — deleteVertical's refusal
   * reads this. `reaped` rows are excluded outright: a reaped scope is terminal history
   * and must never pin a registry row forever. `archived` counts separately: it can still
   * be restored (unarchiveScope), so it blocks, but the refusal names reap/restore as the
   * remaining step — the app was already deleted.
   */
  countScopesForVertical(slug: string): { live: number; archived: number } {
    const r = this.sql
      .exec(
        'SELECT ' +
          "COUNT(*) FILTER (WHERE status NOT IN ('archived', 'reaped')) AS live, " +
          "COUNT(*) FILTER (WHERE status = 'archived') AS archived " +
          'FROM scopes WHERE vertical = ?',
        slug,
      )
      .toArray()[0] as unknown as { live: number; archived: number } | undefined;
    return { live: r?.live ?? 0, archived: r?.archived ?? 0 };
  }

  /**
   * Remove a vertical's registry presence: channels, versions, the row. Refused while any
   * restorable scope is bound (`countScopesForVertical`): a deleted registry row would strand
   * those scopes' version pins and routing. That refusal and `audit`'s `before` are read in the
   * unit that deletes (#2528).
   *
   * K-68 step 3f: where `DIRECTORY_INSTALL_INDEX_WALKS` is on, the app's install index is read first
   * (`installsHeld`) and the delete is refused too while the index holds an install, live or archived,
   * or one being added (an open intent), or cannot be read. The copy is still read in the deleting unit
   * and refuses as before, so the index only adds refusals: an app is never deleted on one side's word
   * while the other holds an install. A difference between the two is logged as counts only.
   *
   * D-91: every tenant's own egress policy for the app goes with it, with an admin row on each such tenant,
   * so an app registered under the freed name later starts with none. A tenant whose row is its own object's
   * has it removed there first (`deleteVerticalApart`): one that cannot be reached refuses the delete. A delete
   * refused on the way may have taken some tenants' lists already, which only an app no tenant has installed
   * can meet, and the call made again takes the rest.
   */
  deleteVertical(slug: string, audit?: AdminEntryInput, until?: string, nameTenant = false): void | Promise<void> {
    // #2501: one transaction, so the row and its ownership period close together. `until` is the
    // host's stamp, on the clock the period's `since` (the row's created_at) was read on. It is
    // optional and trailing so a caller from before it, sending (slug, audit), still closes the
    // period, on this DO's own reading of that clock; anything but an instant is refused.
    const closedAt = until === undefined ? verticalOwnerNow() : instant.parse(until);
    // The deleting unit, in this method so the directory-split inventory finds its `writeAndAudit` here.
    // The registration this call is for, by its open ownership period (one each, never deleted): a later step
    // may find the name another's, once a second delete has ended.
    const registration = () => this.sql.exec('SELECT rowid AS id FROM _substrat_vertical_owners WHERE slug = ? AND until IS NULL', slug).toArray()[0]?.['id'];
    const begun = registration();
    const judge = (index?: InstallsHeld, log = false): NonNullable<ReturnType<ControlPlaneDO['readVertical']>> => {
      const existing = this.readVertical(slug);
      if (!existing || registration() !== begun) throw substratError('not_found', `unknown app '${slug}'`);
      // An `archived` scope (a deleted app) still blocks — unarchive can bring it back — but the
      // refusal names reap/restore, because the app itself is already gone.
      const bound = this.countScopesForVertical(slug);
      if (index && log) {
        logInstallDiff('app delete', {
          copyOnly: Math.max(0, bound.live - index.live) + Math.max(0, bound.archived - index.archived),
          indexOnly: Math.max(0, index.live - bound.live) + Math.max(0, index.archived - bound.archived),
        }, Date.now());
      }
      if (bound.live > 0) {
        throw substratError('conflict', `app '${slug}' still backs ${bound.live} scope(s) — delete or rebind them first`);
      }
      if (bound.archived > 0) {
        throw substratError('conflict',
          `app '${slug}' still backs ${bound.archived} archived scope(s) — reap or restore them first`);
      }
      if (index && index.live + index.archived > 0) {
        throw substratError('conflict',
          `app '${slug}': its install index holds ${index.live + index.archived} install(s) (${index.archived} archived) the directory's copy does not — ` +
            'delete, rebind or reap them first');
      }
      if (index && index.adding > 0) {
        throw substratError('conflict', `app '${slug}' has ${index.adding} install(s) being added — try again once they have settled`);
      }
      return existing;
    };
    const forgotten = (tenantId: string) =>
      cutoverEntryOf(audit && { ...audit, id: ulid(), action: 'setEgressPolicy', tenantId, vertical: slug });
    const deleteNow = (index?: InstallsHeld, closeHeld?: () => void): void => {
      let before: unknown = null;
      this.writeAndAudit(() => {
        const existing = judge(index, true);
        // The last judgment before the writes: the index's close still holds by this directory's own clock.
        closeHeld?.();
        before = { slug, source: existing.source, ownerTenant: existing.owner_tenant };
        this.sql.exec('DELETE FROM vertical_channels WHERE vertical_slug = ?', slug);
        this.sql.exec('DELETE FROM vertical_channel_history WHERE vertical_slug = ?', slug);
        this.sql.exec(
          `DELETE FROM vertical_version_migrations
            WHERE version_id IN (SELECT id FROM vertical_versions WHERE vertical_slug = ?)`,
          slug,
        );
        forgetVerticalScopeStores(this.kernelSql, slug);
        forgetVerticalWireAuth(this.kernelSql, slug);
        this.sql.exec('DELETE FROM vertical_versions WHERE vertical_slug = ?', slug);
        const changed = this.sql.exec('DELETE FROM verticals WHERE slug = ?', slug).rowsWritten > 0;
        if (changed) closeVerticalOwnerRow(doRedactionSql(this.sql), slug, closedAt);
        const store = { sql: this.sql, admin: (entry: unknown) => this.recordAdmin(entry as AdminEntryInput) };
        for (const t of this.egressPolicyHolders(slug).here) setEgressPolicyIn(store, t, slug, null, forgotten(t));
        return changed;
      }, audit && (() => ({ ...audit, before })));
    };
    // Where a tenant's own object keeps a policy for the app, or may (this copy is behind it), those go first,
    // one exclusive step for each, so the directory answers its other callers between two of them.
    const run = (index?: InstallsHeld, closeHeld?: () => void): void | Promise<void> => {
      const cutover = this.directoryCutover;
      const max = this.appDeleteTenantsMax();
      const first = cutover ? [...new Set([...cutover.behindTenants(max), ...this.egressPolicyHolders(slug).apart])].slice(0, max) : [];
      if (!cutover || first.length === 0) return deleteNow(index, closeHeld);
      return this.deleteVerticalApart(slug, first, () => judge(index), forgotten, () => deleteNow(index, closeHeld), nameTenant);
    };
    if (!installIndexWalksOn(this.env)) return run();
    // The index is closed to new installs in the unit that reads it, so none is registered between that read
    // and this delete. Reopened when the delete ends, whatever its outcome; one that never ends lapses with the lease.
    // Its lease is timed on this directory's own clock, from before the close is sent: the index's lease starts
    // no earlier, so a delete judged inside lease less margin is inside the index's lease too, whatever the two clocks say.
    const closureId = ulid();
    const leaseMs = this.installCloseLeaseMs();
    const sentAt = Date.now();
    return this.closeIndexForDelete(slug, closureId, leaseMs).then(async (held) => {
      try {
        await run(held, () => {
          const elapsed = Date.now() - sentAt;
          if (elapsed >= leaseMs - installCloseMarginMs(leaseMs)) {
            throw substratError('unavailable',
              `the close of app '${slug}'s install index took too long to answer (${elapsed} ms of its ${leaseMs} ms lease), ` +
                'so the app was not deleted. Try again.');
          }
        });
      } finally {
        await this.reopenIndexAfterDelete(slug, closureId);
      }
    });
  }

  /**
   * `deleteVertical` where tenants keep their own row (K-68): one exclusive step for each of `tenants`, which
   * brings this copy level with its object, judges the app, and takes the tenant's list for it. No step asks
   * more than one object. The app's row, and with it the name, goes last: the step that deletes asks no object
   * and refuses while a tenant is behind or a list is left in one, past the bound or saved on the way. A list
   * taken is not asked for again. A refusal may go to whoever owns the app, so it names the tenant it waits for
   * only where asked (`nameTenant`, for staff); the log always does, with the reason.
   */
  private async deleteVerticalApart(
    slug: string, tenants: readonly string[], judge: () => unknown, forgotten: (tenantId: string) => CutoverAdminEntry | null,
    deleteNow: () => void, nameTenant: boolean,
  ): Promise<void> {
    const cutover = this.directoryCutover!;
    const refused = (tenantId: string, reason: string, text: string, ...err: unknown[]) => {
      console.error(`app delete: '${slug}' was refused, to be tried again: ${reason}: ${tenantId}`, ...err);
      return substratError('unavailable', `app '${slug}' was not deleted: ${text}${nameTenant ? ` (team ${tenantId})` : ''}; try again`);
    };
    const notApplied = "a team's own row is not yet applied here";
    const reached = (tenantId: string, call: Promise<unknown>) =>
      call.catch((err: unknown) => { throw refused(tenantId, 'its object was not reached', notApplied, err); });
    for (const t of tenants) {
      await this.exclusive(async () => {
        await reached(t, cutover.catchUpScopes(t));
        judge();
        const row = this.sql.exec('SELECT egress_policies AS held FROM tenants WHERE tenant_id = ?', t).toArray()[0] as { held: string | null } | undefined;
        if (!this.tenantRowCutOver(t) || !egressPolicyHeld(row?.held ?? null, slug)) return;
        await reached(t, this.tenantRowFirst(t, { kind: 'egress', vertical: slug, policy: null, audit: forgotten(t) }));
      });
      // A step begun in the same turn goes ahead of every call that waited for this one.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await this.exclusive(async () => {
      judge();
      const [behind] = cutover.behindTenants(1);
      if (behind !== undefined) throw refused(behind, 'still behind its object', notApplied);
      const [holder] = this.egressPolicyHolders(slug).apart;
      if (holder !== undefined) throw refused(holder, 'its object still keeps a list for the app', "the teams' own lists for it are not all taken away yet");
      deleteNow();
    });
  }

  /** How many tenants' objects one call to delete an app asks. A host option: a test directory sets a small one. */
  protected appDeleteTenantsMax(): number {
    return APP_DELETE_TENANTS_MAX;
  }

  /**
   * Close the app's index to new installs and read what it holds, in one unit there (`closeForDelete`). An
   * index that cannot be reached, or none bound with the switch on, refuses the delete: it is never decided on
   * the copy alone once the index is asked. A close that did land and whose answer was lost lapses with its lease.
   */
  private async closeIndexForDelete(slug: string, closureId: string, leaseMs: number): Promise<InstallsHeld> {
    const ns = appInstallIndexNamespaceOf(this.env);
    try {
      if (!ns) throw new Error(`${DIRECTORY_INSTALL_INDEX_WALKS_SWITCH} is on and no install index is bound`);
      return await appInstallIndexStub(ns, slug).closeForDelete(closureId, leaseMs);
    } catch (err) {
      console.error(`install index: the installs of '${slug}' could not be read for its delete, which was refused`, err);
      throw substratError('unavailable',
        `the install index of app '${slug}' could not be read, so the app was not deleted and nothing was written. Try again.`);
    }
  }

  /**
   * How long a delete's close of its app's install index holds (`INSTALL_CLOSE_LEASE_MS`, a minute). A host
   * option: a test directory sets a small one rather than wait out a minute.
   */
  protected installCloseLeaseMs(): number {
    return INSTALL_CLOSE_LEASE_MS;
  }

  /** Lift this delete's own close, once it has ended. A failure is logged: the close lapses with its lease. */
  private async reopenIndexAfterDelete(slug: string, closureId: string): Promise<void> {
    const ns = appInstallIndexNamespaceOf(this.env);
    if (!ns) return;
    try {
      await appInstallIndexStub(ns, slug).reopenAfterDelete(closureId);
    } catch (err) {
      console.error(`install index: '${slug}' was not reopened after a delete that did not go through; it reopens when its close lapses`, err);
    }
  }

  /** #2501: every period of a slug's ownership, oldest first — kernel `vertical-owners.ts`. */
  listVerticalOwners(slug: string): VerticalOwnerPeriod[] {
    return listVerticalOwnerRows(doRedactionSql(this.sql), slug);
  }

  listVerticals(page?: ListPage): VerticalRow[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    const tail = keysetTail(where, params, 'slug', page);
    const sql =
      'SELECT * FROM verticals' + (where.length ? ` WHERE ${where.join(' AND ')}` : '') + tail;
    return this.sql.exec(sql, ...params).toArray() as unknown as VerticalRow[];
  }

  /**
   * One version. A version stored before the server derived migration digests (#2339) is derived
   * first, so a gate never compares the digest its push sent while the backfill has not reached it.
   */
  async readVersion(id: string): Promise<VersionRow | undefined> {
    const read = () =>
      this.sql.exec('SELECT * FROM vertical_versions WHERE id = ?', id).toArray()[0] as unknown as VersionRow | undefined;
    const row = read();
    if (row?.migration_digest_derived !== null) return row;
    await deriveVersionMigrationDigest(this.kernelSql, id);
    return read();
  }

  /**
   * A version and its SQL migrations (#1764), in one transaction. `manifestJson` arrives with
   * the SQL already split off (`splitManifestMigrations`); `migrations` is null for a version
   * that carries none to show.
   */
  insertVersion(v: {
    id: string; verticalSlug: string; version: string; manifestDigest: string;
    permissionDigest: string; migrationDigest: string; deploymentRef: string | null;
    admission: string; admissionNote: string | null; manifestJson: string | null;
    originJson: string | null;
    migrations: DeclaredMigration[] | null;
    /** #3612: absent from a caller older than the digest, which stores none. */
    bundleDigest?: string | null;
    /** Owner decision 2026-12-21: what the admission rests on; absent, the rule before it. */
    admissionBasis?: VersionAdmissionBasis;
    createdAt: string;
  }, audit?: AdminEntryInput): void {
    // #2528: whether it self-admits is judged on the vertical as this unit reads it — a PRIVATE
    // vertical (tenant-owned, not listed) self-admits, noted so the publish seam can tell a staff
    // vouch from this shortcut — whatever the caller judged from its own earlier read.
    let admission = v.admission;
    this.writeAndAudit(() => {
      const owning = this.readVertical(v.verticalSlug);
      if (!owning) throw substratError('not_found', `unknown app '${v.verticalSlug}'`);
      // Owner decision 2026-12-21: with a basis, a platform build admits and an upload waits,
      // whoever owns the app (`publishedAdmission`).
      const landed = publishedAdmission(v.admissionBasis, { ownerTenant: owning.owner_tenant, listed: !!owning.listed });
      admission = landed.admission;
      this.sql.exec(
        `INSERT INTO vertical_versions
           (id, vertical_slug, version, manifest_digest, permission_digest,
            migration_digest, deployment_ref, admission, admission_note, manifest_json,
            origin_json, migration_count, migrations_split, migration_digest_derived, bundle_digest, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
        v.id, v.verticalSlug, v.version, v.manifestDigest, v.permissionDigest,
        v.migrationDigest, v.deploymentRef, admission, landed.note, v.manifestJson,
        v.originJson, v.migrations?.length ?? null, v.bundleDigest ?? null, v.createdAt,
      );
      writeVersionMigrations(this.kernelSql, v.id, v.migrations);
      // #2286: the version's scope-store bindings, refusing one moved to another driver, in the insert's transaction.
      indexVersionScopeStores(this.kernelSql, v.verticalSlug, v.id, v.manifestJson);
      return true;
    }, audit && (() => ({ ...audit, after: { ...(audit.after as object), admission } })));
  }

  /** Every scope-store binding any version of the vertical declared (#2286); indexes versions not indexed yet. */
  verticalScopeStores(slug: string): VerticalScopeStore[] {
    return this.ctx.storage.transactionSync(() => verticalScopeStoresOf(this.kernelSql, slug));
  }

  /** One version's SQL migrations (#1764), or `undefined` for no such version. */
  readVersionMigrations(id: string): { verticalSlug: string; migrations: DeclaredMigration[] | null } | undefined {
    return versionMigrationsOf(this.kernelSql, id);
  }

  /**
   * Record what the serving script now runs — written only after a successful in-place upload, so
   * a failed serve leaves the trailing state visible. #2528: `expected` is the serving state the
   * caller's #2178 gate judged the move from (nulls: nothing served); the write lands only if the
   * row still holds it (`servesAsFrom`), and `audit`'s `before` is the serving state this unit read.
   * False when it moved. #2577 added the class set and tag to `expected`, since a serve and a
   * re-serve can bring the ref and version back over a grown class set. Each is optional, so a
   * coordinator from before still sends the ref and version alone and gets the CAS it always had;
   * `expected` is trailing, so one from before #2528 still writes unconditionally.
   */
  setVerticalServing(
    slug: string,
    s: { ref: string; versionId: string; doClassesJson: string; migrationTag: string },
    audit?: AdminEntryInput,
    expected?: ServedFrom,
    supersede?: SupersedeMajor,
  ): boolean | Promise<boolean> {
    let before: unknown = null;
    let raced = false;
    this.writeAndAudit(() => {
      const r = this.readVertical(slug);
      if (!r) throw substratError('not_found', `unknown app '${slug}'`);
      before = r.serving_ref ? { ref: r.serving_ref, versionId: r.serving_version_id } : null;
      raced = expected !== undefined && !servesAsFrom(r, expected);
      if (raced) return false;
      // The archive-script retention's mark, in the unit that moves what production serves.
      this.assertNotBundlePruned(s.versionId);
      // K-65 (#3539 part 2): a new major's first serve moves what the row serves to its earlier
      // majors, judged against this row, in the write that moves it.
      const earlier = supersede
        ? supersededMajorsJson({
            vertical: slug,
            earlierJson: r.earlier_majors,
            current: {
              ref: r.serving_ref,
              versionId: r.serving_version_id,
              doClasses: r.serving_do_classes ? (JSON.parse(r.serving_do_classes) as string[]) : [],
              migrationTag: r.serving_migration_tag,
            },
            nextRef: s.ref,
            supersede,
          })
        : (r.earlier_majors ?? null);
      this.sql.exec(
        `UPDATE verticals SET serving_ref = ?, serving_version_id = ?,
                serving_do_classes = ?, serving_migration_tag = ?, earlier_majors = ? WHERE slug = ?`,
        s.ref, s.versionId, s.doClassesJson, s.migrationTag, earlier, slug,
      );
      return true;
    }, audit && (() => ({ ...audit, before })));
    if (raced) return false;
    // D-83 with D-89: a promote moves the running version of every install born on the app's script, and so
    // what their bindings take; the environments bound from them are armed, in each tenant.
    const rows = this.sql.exec<{ tenant_id: string; scope_id: string }>(
      "SELECT tenant_id, scope_id FROM scopes WHERE vertical = ? AND status IN ('active', 'suspended')", slug,
    ).toArray();
    const environments = [...new Set(rows.map((r) => r.tenant_id))]
      .flatMap((t) => this.environmentsBoundFrom(t, rows.filter((r) => r.tenant_id === t).map((r) => r.scope_id)));
    return this.armingReconciles(true, environments);
  }

  /**
   * K-65 (#3539): record a release into an earlier major, served on its own script: only that major's
   * entry of `earlier_majors` moves, compare-and-set on `expected` (`releasedEarlierMajorJson`, which
   * refuses `precondition_failed`), and `audit`'s `before` is the entry this unit read.
   */
  setEarlierMajorServing(
    slug: string,
    major: number,
    s: { ref: string; versionId: string; doClasses: string[]; migrationTag: string },
    expected: { versionId: string; doClasses: string[]; migrationTag: string },
    audit: AdminEntryInput,
  ): boolean {
    let before: unknown = null;
    return this.writeAndAudit(() => {
      const r = this.readVertical(slug);
      if (!r) throw substratError('not_found', `unknown app '${slug}'`);
      this.assertNotBundlePruned(s.versionId);
      const held = earlierMajorsOf(r.earlier_majors).find((m) => m.major === major);
      before = held ? { ref: held.ref, versionId: held.versionId } : null;
      const earlier = releasedEarlierMajorJson({
        vertical: slug, earlierJson: r.earlier_majors, major, expected, next: s, at: new Date().toISOString(),
      });
      this.sql.exec('UPDATE verticals SET earlier_majors = ? WHERE slug = ?', earlier, slug);
      return true;
    }, () => ({ ...audit, before }));
  }

  /** #2351: the digest of the migrations read from a version's bundle, or `undefined` for no such version. */
  readMigrationsExtracted(id: string): { verticalSlug: string; digest: string | null } | undefined {
    return versionMigrationsExtractedOf(this.kernelSql, id);
  }

  /** #2351: record it, with its audit row. */
  recordMigrationsExtracted(id: string, digest: string, audit?: AdminEntryInput): void {
    this.writeAndAudit(() => {
      recordVersionMigrationsExtracted(this.kernelSql, id, digest);
      return true;
    }, audit);
  }

  /**
   * One upload's capability record (RFC wire-signing §7, Q8), replacing the script's earlier one. False,
   * with nothing written and no admin row, for a vertical the registry does not hold: the host answers
   * that `not_found` on its side of the RPC, so the code survives.
   */
  recordWireAuth(row: DeploymentWireAuth, audit?: AdminEntryInput): boolean {
    return this.writeAndAudit(() => writeDeploymentWireAuth(this.kernelSql, row), audit);
  }

  /**
   * One pass of the fleet walk's `walkWireAuth` row, and the down channel's own record caught up from
   * it, in one unit (K-70). Its own method: on the code before it, the host's `recordAdmin` wrote the
   * row alone, and the next construction's catch-up moves the record.
   */
  recordWireWalk(audit: AdminEntryInput): void {
    this.ctx.storage.transactionSync(() => {
      this.recordAdmin(audit);
      this.sql.exec(WIRE_DOWN_CHANNEL_CATCH_UP_SQL);
    });
  }

  /** The down channel the newest applied walk pass gave, from its own record (K-70). */
  wireDownChannel(): WireDownChannelRecord | null {
    return readWireDownChannel(this.kernelSql);
  }

  /**
   * One page of the stored capability records the filter's reach confines it to (one tenant's
   * verticals, or the fleet), by script name. The host judged the filter before the call; it is judged
   * again here (`deploymentWireAuthOf`), so no caller of the object reaches the table unconfined or
   * unbounded.
   */
  listWireAuth(filter: DeploymentWireAuthFilter): DeploymentWireAuth[] {
    return deploymentWireAuthOf(this.kernelSql, filter);
  }

  /**
   * K-64 (#4187): the platform host build the last upload of one script recorded, with the app it was
   * for; undefined for a script with no record. The router reads it, by the script a dispatch named, to
   * decide whether a store proof's confirmation came from platform code. Read-only, one row by key.
   */
  deploymentPlatformHost(deploymentRef: string): DeploymentPlatformHost | undefined {
    return deploymentPlatformHostOf(this.kernelSql, deploymentRef);
  }

  /** Point a scope's routing at the serving script its data now lives in (#286). False when a
   *  conditional move lost its compare-and-set; a scope that holds a plugin refuses (D-84). */
  setScopeServingRef(scopeId: string, servingRef: string | null, expectedErasureEpoch?: number,
    confirmMove?: ScopeCopyMoveConfirmation, audit?: AdminEntryInput): Promise<boolean> {
    return this.moveScopeRow({ servingRef }, scopeId, { expectedErasureEpoch, confirmMove }, audit);
  }

  /** Move a fork's GC deadline forward, or pin it (`null`) — preview-and-snapshots.md §9. False
   *  when a reap has claimed the row (#3314): its deadline no longer decides anything. */
  setScopeExpiresAt(scopeId: string, expiresAt: string | null, audit: AdminEntryInput): boolean | string | Promise<boolean | string> {
    // D-83: an expiry on a named environment's active preview is refused in the write that would set it,
    // answered as `environment:<name>` (the host builds the refusal), so an environment stays pinned.
    const armed = (written: boolean | string): boolean | string => {
      if (written === true && expiresAt !== null) {
        // The host names the tenant in the entry it writes. An entry that names none leaves only this copy to say whose the scope is.
        const owner = audit.tenantId ?? this.sql.exec<{ tenant_id: string }>('SELECT tenant_id FROM scopes WHERE scope_id = ?', scopeId).toArray()[0]?.tenant_id;
        if (owner) this.armSnapshotReap(owner, scopeId, expiresAt);
      }
      return written;
    };
    const cut = this.scopeCutOverTenant(scopeId, 'setScopeExpiresAt', audit.tenantId);
    if (cut !== null) {
      return this.scopeStep(cut, () => {
        // K-68: once the tenant's environments live in its object too, the unit there judges them beside the row.
        const judgeEnvironment = this.environmentsCutOver(cut);
        const pinned = judgeEnvironment ? null : environmentPinnedNameIn(this.kernelSql, cut, scopeId, expiresAt);
        if (pinned !== null) return Promise.resolve<boolean | string>(`environment:${pinned}`);
        return this.scopeFirst<boolean | string>(cut, { kind: 'expiresAt', scopeId, expiresAt, audit: audit as unknown as ScopeAdminEntry, judgeEnvironment });
      }).then(armed);
    }
    const pinned = audit.tenantId ? environmentPinnedNameIn(this.kernelSql, audit.tenantId, scopeId, expiresAt) : null;
    if (pinned !== null) return `environment:${pinned}`;
    return armed(this.writeAndAudit(() => setScopeExpiresAtIn(this.scopeStore(), scopeId, expiresAt, null), audit));
  }

  /** D-84: one plugin's entry on its app's home scope row (`HostAdmin.recordScopePlugin`), judged in the write. */
  recordScopePlugin(tenantId: string, scopeId: string, plugin: string, before: ScopePlugin | null, after: ScopePlugin | null, audit: AdminEntryInput): boolean | Promise<boolean> {
    if (this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, () =>
        this.scopeFirst<boolean>(tenantId, { kind: 'plugin', scopeId, plugin, before, after, audit: audit as unknown as ScopeAdminEntry }));
    }
    return this.writeAndAudit(() => recordScopePluginIn(this.scopeStore(), tenantId, scopeId, plugin, before, after, null), audit);
  }

  /**
   * K-67: record the sign-in a scope's instance was delivered, or clear it (`null`). False for a
   * scope the tenant does not hold, or one reaped. The route read model's trigger re-publishes the
   * scope's routes in the same write.
   *
   * With the hold `beginScopeSignIn` gave: judged, released and written in this one call, so no
   * other delivery's record lands between. A hold another delivery took after this one's lapsed, one
   * this delivery took tainted, or one past its time, records null: what the instance holds is then
   * not known. A hold past its time also opens the taint window as it is released, as a takeover of
   * it would have. Without
   * a hold (recording off), the delivery may have replaced what a held one in flight delivered, so
   * every hold of the scope is tainted, and that one records null too.
   *
   * #4134: with `versionId`, the delivery went into that version's own deployment. A scope bound to
   * another version is not served by the instance it reached, so nothing is written and only the hold
   * is released. A detached hold (`beginScopeSignIn` found the scope on another version) whose version
   * the scope serves now records null, as a delivery without a hold does: it was rebound meanwhile, so
   * which delivery the instance applied last is not known.
   *
   * K-68 step 3e (#4133): for a tenant whose scopes are cut over, the holds are its object's, beside the
   * row: the judgement, the hold's settlement and the row's write are one unit there (`recordSignInIn`).
   * A unit that fails lapses the hold instead (`abandonScopeSignIn`), so the next delivery opens a taint
   * window and records null, since this one may have reached the instance. A write without a hold taints
   * every hold in a unit of its own first, before the step's catch-up and whatever comes of the record:
   * that delivery has already replaced what a held one in flight delivered. Inside the window after a flip, the other side's holds
   * are not seen: every hold is taken tainted (`directory-tenant-sign-in.ts`).
   */
  recordScopeSignIn(
    tenantId: string,
    scopeId: string,
    signIn: ScopeSignIn | null,
    audit: AdminEntryInput,
    heldAs?: string,
    versionId?: string,
  ): boolean | Promise<boolean> {
    if (this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, async () => {
        try {
          return await this.scopeFirst<boolean>(tenantId, {
            kind: 'signInRecord', scopeId, signIn, heldAs: heldAs ?? null, versionId: versionId ?? null,
            audit: audit as unknown as ScopeAdminEntry, flipUntil: this.signInFlipUntil(tenantId),
          });
        } catch (err) {
          if (heldAs !== undefined && !heldAs.startsWith(DETACHED_SIGN_IN_HOLD)) {
            await this.scopeFirst<null>(tenantId, { kind: 'signInAbandon', scopeId, hold: heldAs }).catch(() => undefined);
          }
          throw err;
        }
      }, heldAs === undefined ? () => this.scopeFirst<null>(tenantId, { kind: 'signInTaint', scopeId }) : undefined);
    }
    const now = Date.now();
    const flipUntil = this.signInFlipUntil(tenantId);
    const served = this.recordedSignIn(tenantId, scopeId);
    const elsewhere = signInElsewhereIn(this.sql, served, heldAs, versionId, now);
    if (elsewhere !== undefined) return elsewhere;
    const { hold, signIn: recorded } = undetached(heldAs, signIn);
    const { next, settle } = signInRecordOfIn(this.sql, tenantId, scopeId, recorded, hold, served?.versionId ?? null, now, flipUntil);
    const before = served?.signIn;
    if (before === undefined) {
      settle();
      return false;
    }
    // Recording what is recorded writes nothing, and leaves no admin row.
    if (sameSignIn(before, next)) {
      settle();
      return true;
    }
    return this.writeAndAudit(() => {
      settle();
      return this.writeSignIn(tenantId, scopeId, next);
    }, { ...audit, before: { signIn: before }, after: { signIn: next } });
  }

  /**
   * K-67: hold the scope for one delivery of `signIn`, until its `recordScopeSignIn` or
   * `SIGN_IN_HOLD_MS`. `busy` while another delivery's hold is live.
   *
   * A delivery that changes what is recorded clears the record first, in this call (audited), so a
   * delivery whose record then fails leaves null rather than the sign-in it replaced.
   *
   * A hold left past its time without being released (a delivery abandoned, or one that never
   * recorded) may still land at the instance. Taking it over opens a window of `SIGN_IN_TAINT_MS`
   * in which every delivery is taken tainted and records null.
   *
   * #4134: a delivery into `versionId`'s own deployment, for a scope bound to another version, cannot
   * change what the scope serves: it gets a detached hold, which clears nothing and holds nobody back.
   * Its record writes nothing while the scope stays on another version, and records null if the scope
   * was rebound to it meanwhile. Until it records, and for `SIGN_IN_TAINT_MS` after one abandoned or
   * past its minute, every other delivery into that version the scope serves records null too: this
   * one may land after it (`scope_sign_in_detached`).
   *
   * K-68 step 3e (#4133): for a tenant whose scopes are cut over, the judgement, the record's clear and
   * the hold are one unit in its own object (`beginSignInIn`): a clear that fails takes no hold, and the
   * delivery is not made.
   *
   * W5b: with `unrecorded`, the hold is taken only while the scope has no record, and `recorded`
   * answered otherwise, having cleared nothing: an adoption of what an instance already holds never
   * clears a record a delivery made after it looked.
   */
  beginScopeSignIn(
    tenantId: string,
    scopeId: string,
    signIn: ScopeSignIn | null,
    audit: AdminEntryInput,
    versionId?: string,
    unrecorded?: boolean,
  ): SignInBegun | Promise<SignInBegun> {
    if (this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, () => this.scopeFirst<SignInBegun>(tenantId, {
        kind: 'signInBegin', scopeId, signIn, versionId: versionId ?? null, unrecorded: unrecorded === true,
        audit: audit as unknown as ScopeAdminEntry, flipUntil: this.signInFlipUntil(tenantId),
      }));
    }
    const now = Date.now();
    const served = this.recordedSignIn(tenantId, scopeId);
    if (served === undefined) return { refused: 'not_found' };
    if (unrecorded === true && served.signIn !== null) return { refused: 'recorded' };
    if (versionId !== undefined && served.versionId !== versionId) return { hold: detachedSignInOfIn(this.sql, tenantId, scopeId, versionId, now) };
    const before = served.signIn;
    const taken = signInHoldOfIn(this.sql, tenantId, scopeId, served.versionId, now, this.signInFlipUntil(tenantId));
    if ('refused' in taken) return taken;
    if (before === null || sameSignIn(before, signIn)) {
      taken.take();
      return { hold: taken.hold };
    }
    this.writeAndAudit(() => {
      taken.take();
      return this.writeSignIn(tenantId, scopeId, null);
    }, { ...audit, before: { signIn: before }, after: { signIn: null } });
    return { hold: taken.hold };
  }

  /**
   * K-67: a delivery under `hold` failed. The hold lapses now and its row stays, so the next
   * delivery may start at once and, since this one may still land at the instance, opens a taint
   * window. K-68 step 3e (#4133): in the tenant's own object, for a tenant whose scopes are cut over.
   */
  abandonScopeSignIn(tenantId: string, scopeId: string, hold: string): void | Promise<void> {
    if (this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, () => this.scopeFirst<null>(tenantId, { kind: 'signInAbandon', scopeId, hold })).then(() => undefined);
    }
    abandonSignInIn(this.sql, tenantId, scopeId, hold, Date.now());
  }

  /**
   * The scope's delivery lock (`directory-tenant-sign-in.ts`): mark a settings delivery as under way, until
   * `releaseScopeMark` or `SCOPE_MARK_MS`. Any number at once, none while the scope is being moved. Answers
   * what the scope was bound to in the same call. No admin row: it changes nothing the directory records.
   * K-68 step 3e (#4133): in the tenant's own object, for a tenant whose scopes are cut over.
   */
  markScopeSettings(tenantId: string, scopeId: string): SettingsMarked | Promise<SettingsMarked> {
    if (this.scopesCutOver(tenantId)) return this.scopeStep(tenantId, () => this.scopeFirst<SettingsMarked>(tenantId, { kind: 'settingsMark', scopeId }));
    return this.ctx.storage.transactionSync(() => markSettingsIn(this.sql, tenantId, scopeId, Date.now()));
  }

  /** The lock's other side: mark the scope as being moved, refused while a delivery or another move is under way. */
  markScopeMove(tenantId: string, scopeId: string, moveId: string): MoveMarked | Promise<MoveMarked> {
    const flippedAt = cutoverFlagIn(this.sql, tenantId)?.changedAt ?? null;
    if (this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, () => this.scopeFirst<MoveMarked>(tenantId, { kind: 'moveMark', scopeId, moveId, flippedAt }));
    }
    return this.ctx.storage.transactionSync(() => markMoveIn(this.sql, tenantId, scopeId, moveId, Date.now(), flippedAt));
  }

  releaseScopeMark(tenantId: string, scopeId: string, mark: string): void | Promise<void> {
    if (this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, () => this.scopeFirst<null>(tenantId, { kind: 'markRelease', scopeId, mark })).then(() => undefined);
    }
    releaseMarkIn(this.sql, tenantId, scopeId, mark);
  }

  /**
   * The end of the window after the tenant's last flip of its directory cut-over, in which neither side
   * sees the holds the other kept (`directory-tenant-sign-in.ts`); null for a tenant never flipped. Read
   * from the stored flag whatever the switch: a directory restarted with it off has no cut-over built,
   * and the window after the flip off still holds.
   */
  private signInFlipUntil(tenantId: string): string | null {
    return signInFlipUntil(cutoverFlagIn(this.sql, tenantId)?.changedAt);
  }

  /**
   * K-67: the sign-in recorded for a scope the tenant holds and has not reaped (null for none), with the
   * version it is bound to (#4134); undefined for no such scope.
   */
  private recordedSignIn(tenantId: string, scopeId: string): RecordedSignIn | undefined {
    return recordedSignInIn(this.sql, tenantId, scopeId);
  }

  private writeSignIn(tenantId: string, scopeId: string, signIn: ScopeSignIn | null): boolean {
    return setScopeSignInIn(this.scopeStore(), tenantId, scopeId, signIn, null);
  }

  /**
   * One atomic compare-and-set across the preview row and every entry of its copy move. For a cut-over
   * tenant, in one exclusive step: the move judged live here, on this directory's ledger, then the row's
   * compare-and-set in the tenant's object.
   */
  keepAlivePendingScopeCopy(tenantId: string, scopeId: string, moveId: string, status: string,
    expectedExpiresAt: string | null, expiresAt: string | null, audit: AdminEntryInput): boolean | Promise<boolean> {
    const now = new Date().toISOString();
    const armed = (written: boolean): boolean => {
      if (written) this.armSnapshotReap(tenantId, scopeId, expiresAt);
      return written;
    };
    if (this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, async () => {
        const live = this.sql.exec(`SELECT 1 FROM scopes WHERE tenant_id = ? AND scope_id = ? ${COPY_MOVE_LIVE_PREDICATE}`,
          tenantId, scopeId, ...copyMoveLiveParams({ moveId } as ScopeCopyMoveConfirmation, now)).toArray().length > 0;
        if (!live) return false;
        return this.scopeFirst<boolean>(tenantId, {
          kind: 'keepAlive', scopeId, status, expectedExpiresAt, expiresAt, audit: audit as unknown as ScopeAdminEntry,
        });
      }).then(armed);
    }
    return armed(this.writeAndAudit(() => this.sql.exec(PENDING_COPY_KEEP_ALIVE_SQL,
      ...pendingCopyKeepAliveParams(expiresAt, tenantId, scopeId, status, expectedExpiresAt, moveId,
        now)).rowsWritten > 0, audit));
  }

  deploymentPage(owner: TenantId, cursor: string, limit: number, actor: string, onBehalfOf: OnBehalfOf | null, repositories?: ReadonlyMap<string, import('@substrat-run/contracts').ProjectRepositoryStatus>) {
    return deploymentPage(this.kernelSql, owner, cursor, limit, (method, params, resultCount) =>
      this.recordAccess({
        id: ulid(), actor, method, tenantId: null, scopeId: null, params: JSON.stringify(params).slice(0, 500),
        resultCount, onBehalfOf, at: new Date().toISOString(),
      }), repositories);
  }

  versionSummary(verticalSlug: string): { versionsTotal: number; gitRepo: string | null } {
    return versionSummary(this.kernelSql, verticalSlug);
  }

  async listVersions(verticalSlug: string, page?: ListPage): Promise<VersionListRow[]> {
    const where: string[] = ['vertical_slug = ?'];
    const params: (string | number)[] = [verticalSlug];
    const tail = keysetTail(where, params, 'id', page);
    // Named columns, never `manifest_json` itself. `json_valid` first: a manifest that is not
    // JSON lists with null surfaces, as `outboundOfManifestJson` reads it, rather than
    // failing the whole page on `->`.
    const read = () =>
      this.sql
        .exec(
          `SELECT id, vertical_slug, version, manifest_digest, permission_digest, migration_digest,
                  migration_digest_derived, deployment_ref, admission, admission_note, origin_json, bundle_digest, retires_at, bundle_pruned_at, created_at,
                  CASE WHEN json_valid(manifest_json) THEN manifest_json -> '$.outbound' END AS outbound_json,
                  CASE WHEN json_valid(manifest_json) THEN manifest_json -> '$.calls' END AS calls_json,
                  CASE WHEN json_valid(manifest_json) THEN manifest_json -> '$.platformKernelScope' END AS kernel_scope_json
             FROM vertical_versions WHERE ${where.join(' AND ')}${tail}`,
          ...params,
        )
        .toArray() as unknown as VersionListRow[];
    const rows = read();
    // #2339: a page holding versions whose digest is still the pushed one derives them first.
    const underived = rows.filter((r) => r.migration_digest_derived === null);
    if (underived.length === 0) return rows;
    for (const r of underived) await deriveVersionMigrationDigest(this.kernelSql, r.id);
    return read();
  }

  /** Kept for a coordinator from before #2528, which judged the admission itself. */
  setAdmission(id: string, admission: string, note: string | null, audit?: AdminEntryInput): void {
    this.writeAndAudit(() => this.sql.exec(
      'UPDATE vertical_versions SET admission = ?, admission_note = ? WHERE id = ?',
      admission, note, id,
    ).rowsWritten > 0, audit);
  }

  /**
   * Admit a version, judged on its admission as this unit reads it (#2528). Idempotent on an
   * admitted one — except an AUTO-admitted version, which this upgrades to a manual vouch by
   * clearing the note (what the publish seam requires). A rejected one is refused.
   */
  admitVersion(id: string, audit?: AdminEntryInput, review?: { digest: string }): void {
    let row: { before: unknown; after: unknown } = { before: null, after: null };
    // #3613: the install review the admission was made on, beside the bundle digest.
    const reviewed = review ? { review: { digest: review.digest } } : {};
    this.writeAndAudit(() => {
      const v = this.versionAdmission(id);
      if (v.admission === 'admitted') {
        if (!isAutoAdmissionNote(v.admission_note)) return false;
        row = { before: { admission: v.admission, note: v.admission_note }, after: { admission: 'admitted', note: null, ...admittedBundleAudit(id, v.bundle_digest), ...reviewed } };
      } else if (v.admission === 'rejected') {
        throw substratError('conflict', `version ${id} was rejected — publish a new one`);
      } else {
        row = { before: { admission: v.admission }, after: { admission: 'admitted', ...admittedBundleAudit(id, v.bundle_digest), ...reviewed } };
      }
      return this.sql.exec("UPDATE vertical_versions SET admission = 'admitted', admission_note = NULL WHERE id = ?", id)
        .rowsWritten > 0;
    }, audit && (() => ({ ...audit, ...row })));
  }

  /** Reject a version, judged as `admitVersion` is: an admitted one is refused, a rejected one is a no-op. */
  rejectVersion(id: string, note: string, audit?: AdminEntryInput): void {
    let before: unknown = null;
    this.writeAndAudit(() => {
      const v = this.versionAdmission(id);
      if (v.admission === 'admitted') throw substratError('conflict', `version ${id} is already admitted — it may be bound`);
      if (v.admission === 'rejected') return false;
      before = { admission: v.admission };
      return this.sql.exec("UPDATE vertical_versions SET admission = 'rejected', admission_note = ? WHERE id = ?", note, id)
        .rowsWritten > 0;
    }, audit && (() => ({ ...audit, before, after: { admission: 'rejected', note } })));
  }

  /**
   * #3374 (c): set a version's retirement date, judged by `versionRetirementJudgement` on the row this
   * unit reads. A version of another vertical is `not_found`; the same date again records nothing.
   */
  setVersionRetirement(verticalSlug: string, id: string, retiresAt: string, audit?: AdminEntryInput): void {
    let row: { before: unknown; after: unknown } = { before: null, after: null };
    this.writeAndAudit(() => {
      const v = this.sql.exec('SELECT vertical_slug, retires_at FROM vertical_versions WHERE id = ?', id)
        .toArray()[0] as { vertical_slug: string; retires_at: string | null } | undefined;
      if (!v || v.vertical_slug !== verticalSlug) throw substratError('not_found', `unknown version ${id} for app '${verticalSlug}'`);
      const at = versionRetirementJudgement(id, v.retires_at, retiresAt, Date.now());
      if (at === null) return false;
      row = { before: { retiresAt: v.retires_at }, after: { versionId: id, retiresAt: at } };
      return this.sql.exec('UPDATE vertical_versions SET retires_at = ? WHERE id = ?', at, id).rowsWritten > 0;
    }, audit && (() => ({ ...audit, ...row })));
  }

  /**
   * Record that the archive-script retention deleted a version's archive script. Set once in this unit:
   * a version already marked keeps its date and records nothing. A version of another vertical is
   * `not_found`.
   */
  markVersionBundlePruned(verticalSlug: string, id: string, audit?: AdminEntryInput): string | null {
    let row: { before: unknown; after: unknown } = { before: null, after: null };
    let wrote: string | null = null;
    this.writeAndAudit(() => {
      const v = this.sql.exec('SELECT vertical_slug, deployment_ref, bundle_pruned_at FROM vertical_versions WHERE id = ?', id)
        .toArray()[0] as { vertical_slug: string; deployment_ref: string | null; bundle_pruned_at: string | null } | undefined;
      if (!v || v.vertical_slug !== verticalSlug) throw substratError('not_found', `unknown version ${id} for app '${verticalSlug}'`);
      if (v.bundle_pruned_at !== null) return false;
      const at = new Date().toISOString();
      row = { before: { bundlePrunedAt: null }, after: { versionId: id, deploymentRef: v.deployment_ref, bundlePrunedAt: at } };
      const changed = this.sql.exec('UPDATE vertical_versions SET bundle_pruned_at = ? WHERE id = ? AND bundle_pruned_at IS NULL', at, id).rowsWritten > 0;
      if (changed) wrote = at;
      return changed;
    }, audit && (() => ({ ...audit, ...row })));
    return wrote;
  }

  /**
   * The archive-script retention's mark, read in the unit that moves a scope, a channel or the serving
   * record onto the version: the mark and the move serialize (`bundlePrunedMoveRefusal`).
   */
  private assertNotBundlePruned(versionId: string): void {
    const pruned = (this.sql.exec('SELECT bundle_pruned_at FROM vertical_versions WHERE id = ?', versionId).toArray()[0] as
      { bundle_pruned_at: string | null } | undefined)?.bundle_pruned_at;
    if (pruned) throw bundlePrunedMoveRefusal(versionId, pruned);
  }

  /** The retention's undo of its own mark: a compare-and-set on the date the mark wrote. */
  clearVersionBundlePruned(verticalSlug: string, id: string, markedAt: string, audit?: AdminEntryInput): boolean {
    let cleared = false;
    this.writeAndAudit(() => {
      const v = this.sql.exec('SELECT vertical_slug FROM vertical_versions WHERE id = ?', id).toArray()[0] as { vertical_slug: string } | undefined;
      if (!v || v.vertical_slug !== verticalSlug) throw substratError('not_found', `unknown version ${id} for app '${verticalSlug}'`);
      cleared = this.sql.exec('UPDATE vertical_versions SET bundle_pruned_at = NULL WHERE id = ? AND bundle_pruned_at = ?', id, markedAt).rowsWritten > 0;
      return cleared;
    }, audit && (() => ({ ...audit, before: { versionId: id, bundlePrunedAt: markedAt }, after: { bundlePrunedAt: null } })));
    return cleared;
  }

  private versionAdmission(id: string): { admission: string; admission_note: string | null; bundle_digest: string | null } {
    const v = this.sql.exec('SELECT admission, admission_note, bundle_digest FROM vertical_versions WHERE id = ?', id)
      .toArray()[0] as { admission: string; admission_note: string | null; bundle_digest: string | null } | undefined;
    if (!v) throw substratError('not_found', `unknown version ${id}`);
    return v;
  }

  /**
   * False when a conditional bind lost its compare-and-set (the host throws, as above). #2347:
   * `servingRef` moves the route in the same write, and `expectedServing` holds it to what the
   * target lineage's serving script runs, read in this same synchronous transaction.
   */
  bindScopeVersionJudged(...args: Parameters<ControlPlaneDO['bindScopeVersion']>): Promise<boolean> {
    return this.bindScopeVersion(...args);
  }

  /**
   * The bind itself. A coordinator from before #3638 calls it directly; the current one calls
   * `bindScopeVersionJudged` through `reply`, so an environment's checkpoint refusal reaches it typed.
   */
  bindScopeVersion(scopeId: string, versionId: string, verticalSlug: string, expectedVersionId?: string | null,
    expectedErasureEpoch?: number, confirmMove?: ScopeCopyMoveConfirmation, servingRef?: string,
    expectedServing?: ExpectedServing, audit?: AdminEntryInput,
    /** #3638: what this bind acknowledges if the scope is a named environment's preview. */
    environmentAcknowledge?: EnvironmentServeAcknowledgement): Promise<boolean> {
    // #3638 (D-83): a bind of a named environment's preview is judged against what that environment
    // serves, in this write, so a push carried onto it before its first own-script serve is held to the
    // checkpoints too. Every bind is judged, whatever the caller sent: an older coordinator's sends none.
    const judge = (tenantId: string | undefined): void | Promise<void> => {
      // The archive-script retention's mark, read in the unit that moves the scope: a bind and the mark
      // serialize, so a scope never comes onto a script the retention is about to delete.
      this.assertNotBundlePruned(versionId);
      if (tenantId && this.scopesCutOver(tenantId) && this.environmentsCutOver(tenantId)) {
        // K-68 step 3f: the environment the scope previews, and what it serves, are read in the tenant's object.
        return this.environmentRead<PreviewServed | null>(tenantId, { kind: 'previewServed', scopeId }).then((preview) => {
          const refusal = preview && this.environmentBindRefusalOf(preview, versionId, environmentAcknowledge);
          if (refusal) throw refusal;
        });
      }
      const refusal = tenantId ? environmentBindRefusalIn(this.kernelSql, tenantId, scopeId, versionId, environmentAcknowledge) : null;
      if (refusal) throw refusal;
    };
    return this.moveScopeRow(
      servingRef === undefined ? { versionId, vertical: verticalSlug } : { versionId, vertical: verticalSlug, servingRef },
      scopeId, { expectedVersionId, expectedErasureEpoch, confirmMove, expectedServing }, audit, judge,
    );
  }

  /**
   * `environmentBindRefusalIn`'s second half, on the preview its first half read in a cut-over tenant's
   * object: a version's checkpoints are this directory's.
   */
  private environmentBindRefusalOf(preview: PreviewServed, versionId: string, acknowledge: EnvironmentServeAcknowledgement | undefined): Error | null {
    const incoming = checkpointSideIn(this.kernelSql, versionId);
    if (preview.served === null || incoming === null) return null;
    return environmentCheckpointRefusal(preview.env.name, checkpointSideIn(this.kernelSql, preview.served), incoming, acknowledge);
  }

  /** #2347: whether a lineage's serving script still runs the version a rebind was judged against. */
  servesNow(expected: ExpectedServing): boolean {
    return this.sql.exec(`SELECT 1 FROM verticals WHERE ${SERVES_NOW_CONDITION}`, ...servesNowParams(expected)).toArray().length > 0;
  }

  /**
   * Move a scope's binding or route (#1722), conditionally: on the binding the caller read, on
   * the erasure epoch its carry read (a NULL epoch, from before the column, is 0) with no reap
   * claimed, and on its copy move still owning a live lease. The move's confirmation commits in
   * the same transaction as the row. False when any condition failed and nothing was written.
   */
  private async moveScopeRow(
    set: ScopeMoveSet, scopeId: string,
    cond: {
      expectedVersionId?: string | null; expectedErasureEpoch?: number; confirmMove?: ScopeCopyMoveConfirmation;
      expectedServing?: ExpectedServing;
    }, audit?: AdminEntryInput,
    /**
     * Judged first, in the write's own transaction, with the scope's tenant: a throw refuses the move with nothing
     * written. A promise only for a tenant whose scopes are cut over, which is judged in a scope step.
     */
    judge?: (tenantId: string | undefined) => void | Promise<void>,
  ): Promise<boolean> {
    // K-68 step 3f, option A: a move onto an app the row is not of yet is registered in that app's index
    // first. A move within the app (every version bind of an install) adds nothing to it and registers nothing.
    const vertical = set.vertical;
    if (vertical === undefined || !installIntentsOn(this.env)) return this.moveScopeRowNow(set, scopeId, cond, audit, judge);
    if (this.scopeCutOverTenant(scopeId, 'moveScopeRow', audit?.tenantId) === null) {
      // This copy is the truth: judged on it before the write.
      const entering = this.tenantEnteringApp(scopeId, vertical, audit?.tenantId ?? undefined);
      if (entering === null) return this.moveScopeRowNow(set, scopeId, cond, audit, judge);
      return this.withInstallIntent(vertical, async (register) => {
        await register(entering, scopeId);
        return this.moveScopeRowNow(set, scopeId, cond, audit, judge);
      });
    }
    // A cut-over tenant's: judged inside its scope step, after the drain that brings this copy to the
    // object's rows (`scopeStep`), so a move the object made that this copy had not applied yet is seen.
    return this.withInstallIntent(vertical, (register) => this.moveScopeRowNow(set, scopeId, cond, audit, async (tenantId) => {
      await judge?.(tenantId);
      const entering = this.tenantEnteringApp(scopeId, vertical, tenantId);
      if (entering !== null) await register(entering, scopeId);
    }));
  }

  /**
   * The tenant of a scope a move would bring onto `vertical`, or null where the row is of that app already.
   * Read on this copy, where it is the truth or after the scope step's drain; a scope it does not hold is
   * taken as entering, of the tenant the caller or its route names (none known: null, and the move finds
   * no row to write).
   */
  private tenantEnteringApp(scopeId: string, vertical: string, named: string | undefined): string | null {
    const row = this.sql.exec('SELECT tenant_id, vertical FROM scopes WHERE scope_id = ?', scopeId).toArray()[0] as
      | { tenant_id: string; vertical: string | null }
      | undefined;
    if (row) return row.vertical === vertical ? null : row.tenant_id;
    return named ?? scopeTenantIn(this.sql, scopeId);
  }

  /** Whether this copy holds a row of scope id `scopeId`, of any tenant. */
  private copyHoldsScope(scopeId: string): boolean {
    return this.sql.exec('SELECT 1 FROM scopes WHERE scope_id = ?', scopeId).toArray().length > 0;
  }

  /**
   * K-68 step 3f, option A: a write that may add an install to app `vertical`, handed `register`, which it
   * calls before the row that adds one commits. The index's rows and its open intents together hold every
   * install: a stop between the two leaves an intent and no row, which the index settles
   * (`settleInstallIntentsIn`) and never lists. A write that wrote nothing (refused, or answered `false`)
   * gives its intent up at once. An index that cannot be reached, or is switched on and not bound, refuses
   * the write before anything is written: what is already installed runs and moves within its app as
   * before, since none of that registers anything.
   */
  private async withInstallIntent<T extends ScopeCreated>(vertical: string, write: (register: InstallIntentRegister) => T | Promise<T>): Promise<T> {
    const ns = appInstallIndexNamespaceOf(this.env);
    const registered: string[] = [];
    const index = ns ? appInstallIndexStub(ns, vertical) : null;
    const register: InstallIntentRegister = async (tenantId, scopeId) => {
      const intentId = ulid();
      try {
        if (!index) throw new Error(`${DIRECTORY_INSTALL_INTENTS_SWITCH} is on and no install index is bound`);
        await index.registerInstallIntent({ intentId, tenantId, scopeId, vertical });
      } catch (err) {
        if (closedForDelete(err)) {
          throw substratError('unavailable',
            `app '${vertical}' is being deleted, so scope ${scopeId} was not added to it and nothing was written. ` +
              'Try again in a minute: the app is open again if its delete was refused, and gone if it went through.');
        }
        console.error(`install index: an install of '${vertical}' could not be registered, and was refused`, err);
        throw substratError('unavailable',
          `the install index of app '${vertical}' could not be reached, so scope ${scopeId} was not added to the app and nothing was written; ` +
            'the app’s existing installs are not affected. Try again.');
      }
      registered.push(intentId);
    };
    const abandon = async () => {
      for (const intentId of registered) {
        await (index!.abandonInstallIntent(intentId) as Promise<unknown>).catch((e: unknown) => {
          console.error('install index: the intent of an install not written was not given up; its projection settles it', e);
        });
      }
    };
    let wrote: T;
    try {
      wrote = await write(register);
    } catch (err) {
      // Refused: nothing committed, so the intent names nothing. Any other failure may have committed in
      // a tenant's object, and the intent is left to its projection.
      if (isSubstratError(err)) await abandon();
      throw err;
    }
    if (!wrote) await abandon();
    return wrote;
  }

  /** `moveScopeRow`'s write, once any intent is registered. */
  private async moveScopeRowNow(
    set: ScopeMoveSet, scopeId: string,
    cond: {
      expectedVersionId?: string | null; expectedErasureEpoch?: number; confirmMove?: ScopeCopyMoveConfirmation;
      expectedServing?: ExpectedServing;
    }, audit?: AdminEntryInput,
    judge?: (tenantId: string | undefined) => void | Promise<void>,
  ): Promise<boolean> {
    const cut = this.scopeCutOverTenant(scopeId, 'moveScopeRow', audit?.tenantId);
    // D-83 with D-89: the scope's version names what its contract bindings take, its environments' pairs' too.
    if (cut !== null) {
      return this.armingReconciles(this.moveScopeRowFirst(cut, set, scopeId, cond, audit, judge), [scopeId, ...this.environmentsBoundFrom(cut, [scopeId])], { wrote: (moved) => moved });
    }
    const now = new Date().toISOString();
    const { sql: setSql, args: setArgs } = scopeMoveSetSql(set, cond.confirmMove !== undefined);
    let confirmedTenant: string | undefined;
    const written = this.writeAndAudit(() => {
      const tenant = (this.sql.exec('SELECT tenant_id FROM scopes WHERE scope_id = ?', scopeId).toArray()[0] as { tenant_id: string } | undefined)?.tenant_id;
      judge?.(tenant);
      refusePluginMoveIn(this.sql, scopeId, set, cond.confirmMove !== undefined);
      const marked = cond.confirmMove?.marked ? cond.confirmMove.moveId : undefined;
      if (marked !== undefined && !moveMarkStandsIn(this.sql, tenant ?? '', scopeId, marked, Date.now())) return false;
      const moved = this.sql.exec(
        `UPDATE scopes SET ${setSql} WHERE scope_id = ?
         ${cond.expectedVersionId === undefined ? '' : 'AND vertical_version_id IS ?'}
         ${cond.expectedErasureEpoch === undefined ? '' : 'AND COALESCE(erasure_epoch, 0) = ? AND reap_claimed_at IS NULL'}
         ${cond.confirmMove === undefined ? '' : COPY_MOVE_LIVE_PREDICATE}
         ${cond.expectedServing === undefined ? '' : SERVES_NOW_PREDICATE}`,
        ...setArgs, scopeId,
        ...(cond.expectedVersionId === undefined ? [] : [cond.expectedVersionId]),
        ...(cond.expectedErasureEpoch === undefined ? [] : [cond.expectedErasureEpoch]),
        ...(cond.confirmMove === undefined ? [] : copyMoveLiveParams(cond.confirmMove, now)),
        ...(cond.expectedServing === undefined ? [] : servesNowParams(cond.expectedServing)),
      );
      if (moved.rowsWritten === 0) return false;
      if (set.versionId !== undefined && tenant !== undefined
        && detachedInFlightIn(this.sql, scopeId, set.versionId, Date.now(), this.signInFlipUntil(tenant))) {
        // #4134: the version now served may still take a detached delivery's late write: trust no recorded sign-in.
        const before = this.recordedSignIn(tenant, scopeId)?.signIn ?? null;
        if (before !== null) {
          this.writeSignIn(tenant, scopeId, null);
          if (audit) this.recordAdmin(detachedClearAudit(audit, before));
        }
      }
      if (marked !== undefined) releaseMarkIn(this.sql, tenant!, scopeId, moveMarkOf(marked));
      if (cond.confirmMove) {
        confirmCopyMoveIn(this.copyStore(), tenant!, scopeId, cond.confirmMove, now);
        if (cond.confirmMove.source === 'eligible') confirmedTenant = tenant;
      }
      return true;
    }, audit);
    if (confirmedTenant !== undefined) {
      // Keep the copy handoff in this RPC. A detached handoff can be lost once the caller's
      // RPC ends, leaving the copy in the directory until the next reserve pass.
      await this.handOverScopeCopy(confirmedTenant, Date.parse(now));
    }
    const tenant = this.sql.exec<{ tenant_id: string }>('SELECT tenant_id FROM scopes WHERE scope_id = ?', scopeId).toArray()[0]?.tenant_id;
    return this.armingReconciles(written, [scopeId, ...(tenant ? this.environmentsBoundFrom(tenant, [scopeId]) : [])], { wrote: (moved) => moved });
  }

  /**
   * A cut-over tenant's move, in one exclusive step: what this directory holds judged here (a named
   * environment's checkpoints, the copy move's lease on this ledger, the lineage's serving script), then
   * the row's compare-and-set in the tenant's object, which settles the copy move with it (or, flipped before
   * its copies were cut over, leaves the confirmation riding its fallback).
   */
  private async moveScopeRowFirst(
    tenantId: string, set: ScopeMoveSet, scopeId: string,
    cond: { expectedVersionId?: string | null; expectedErasureEpoch?: number; confirmMove?: ScopeCopyMoveConfirmation; expectedServing?: ExpectedServing },
    audit: AdminEntryInput | undefined, judge: ((tenantId: string | undefined) => void | Promise<void>) | undefined,
  ): Promise<boolean> {
    let now = '';
    const moved = await this.scopeStep(tenantId, async () => {
      await judge?.(tenantId);
      now = new Date().toISOString(); // the step may have waited its turn
      // K-68 step 3f: each half where its rows are, never this directory's copy of the scope: the lineage's
      // serving script on this directory's own `verticals`, the copy move's lease on the ledger that holds it.
      // The scope itself is the object's compare-and-set's to find.
      if (cond.expectedServing !== undefined && !this.servesNow(cond.expectedServing)) return false;
      if (cond.confirmMove !== undefined) {
        if (cond.confirmMove.notAfter !== undefined && now >= cond.confirmMove.notAfter) return false;
        const live = this.copiesCutOver(tenantId)
          ? await this.copyRead<boolean>(tenantId, { kind: 'moveLive', scopeId, moveId: cond.confirmMove.moveId, now })
          : copyMoveLiveIn(this.sql, tenantId, scopeId, cond.confirmMove.moveId, now);
        if (!live) return false;
      }
      // #4134: the version now served may still take a detached delivery's late write: the tenant's object
      // clears the recorded sign-in with the move, in its compare-and-set's transaction, so a refused move clears nothing.
      // It judges that on its own record of detached deliveries (#4133: the holds are its own), or the window after a flip.
      const clearSignIn = set.versionId !== undefined
        ? { audit: (audit ? detachedClearEntry(audit) : null) as unknown as ScopeAdminEntry | null, ifDetached: { flipUntil: this.signInFlipUntil(tenantId) } }
        : undefined;
      return this.scopeFirst<boolean>(tenantId, {
        kind: 'move', scopeId, set, ...(clearSignIn === undefined ? {} : { clearSignIn }),
        cond: {
          ...(cond.expectedVersionId === undefined ? {} : { expectedVersionId: cond.expectedVersionId }),
          ...(cond.expectedErasureEpoch === undefined ? {} : { expectedErasureEpoch: cond.expectedErasureEpoch }),
        },
        confirm: cond.confirmMove ? { move: cond.confirmMove, at: now, ...(this.copiesCutOver(tenantId) ? { copies: true as const } : {}) } : null,
        audit: (audit ?? null) as unknown as ScopeAdminEntry | null,
      });
    });
    if (moved && cond.confirmMove?.source === 'eligible') await this.handOverScopeCopy(tenantId, Date.parse(now));
    return moved;
  }

  // -- K-68 step 3e, the fourteenth family: the ledger of script copies (`directory-tenant-copies.ts`) --

  /** Whether the tenant's copy ledger is read from, and first written to, its own object. */
  private copiesCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, SCOPE_COPIES) ?? false;
  }

  /**
   * A cut-over tenant's copy unit, first in its object, in a scope step: the unit reads the scope's row,
   * and a move, a keep-alive and a reap claim are judged on this copy of the ledger.
   */
  private copyFirst<T extends CopyOpResult['copy']>(tenantId: string, op: CopyOp): Promise<T> {
    return this.scopeStep(tenantId, () =>
      this.directoryCutover!.scopeWrite<CopyOpResult>(tenantId, { kind: 'copy', op }).then((r) => r.copy as T));
  }

  /** This directory as a `CopyStore`. */
  private copyStore(): CopyStore {
    return { sql: this.sql, admin: (entry) => this.recordAdmin(entry as unknown as AdminEntryInput) };
  }

  /**
   * The directory effect and its admin row either both commit or both roll back. A thunk is
   * read after the write, in the same unit, for a row that carries what only the write knows.
   */
  private writeAndAudit(write: () => boolean, audit?: AdminEntryInput | (() => AdminEntryInput)): boolean {
    return this.ctx.storage.transactionSync(() => {
      const changed = write();
      if (changed && audit) this.recordAdmin(typeof audit === 'function' ? audit() : audit);
      return changed;
    });
  }

  /**
   * The coordinator calls these new RPC names for directory-only audited writes. The old names
   * remain callable by an older coordinator, which records its own row afterwards. An older DO
   * knows none of these names and refuses before the state write instead of dropping the row.
   */
  putTenantStoreAndAudit(...args: Required<Parameters<ControlPlaneDO['putTenantStore']>>): ReturnType<ControlPlaneDO['putTenantStore']> {
    return this.putTenantStore(...args);
  }
  putBlobStoreAndAudit(...args: Required<Parameters<ControlPlaneDO['putBlobStore']>>): ReturnType<ControlPlaneDO['putBlobStore']> {
    return this.putBlobStore(...args);
  }
  recordStoreDriverReleaseAndAudit(...args: Required<Parameters<ControlPlaneDO['recordStoreDriverRelease']>>): ReturnType<ControlPlaneDO['recordStoreDriverRelease']> {
    return this.recordStoreDriverRelease(...args);
  }
  beginStoreDriverRolloutAndAudit(...args: Required<Parameters<ControlPlaneDO['beginStoreDriverRollout']>>): ReturnType<ControlPlaneDO['beginStoreDriverRollout']> {
    return this.beginStoreDriverRollout(...args);
  }
  finishStoreDriverRolloutAndAudit(...args: Required<Parameters<ControlPlaneDO['finishStoreDriverRollout']>>): ReturnType<ControlPlaneDO['finishStoreDriverRollout']> {
    return this.finishStoreDriverRollout(...args);
  }
  importDumpAndAudit(...args: Required<Parameters<ControlPlaneDO['importDump']>>): ReturnType<ControlPlaneDO['importDump']> {
    return this.importDump(...args);
  }
  commitStagedRestoreAndAudit(
    ...args: Required<Parameters<ControlPlaneDO['commitStagedRestore']>>
  ): ReturnType<ControlPlaneDO['commitStagedRestore']> {
    return this.commitStagedRestore(...args);
  }
  registerIdentityPoolAndAudit(...args: Required<Parameters<ControlPlaneDO['registerIdentityPool']>>): ReturnType<ControlPlaneDO['registerIdentityPool']> {
    return this.registerIdentityPool(...args);
  }
  insertConnectionAndAudit(...args: Required<Parameters<ControlPlaneDO['insertConnection']>>): ReturnType<ControlPlaneDO['insertConnection']> {
    return this.insertConnection(...args);
  }
  updateConnectionSecretAndAudit(...args: Required<Parameters<ControlPlaneDO['updateConnectionSecret']>>): ReturnType<ControlPlaneDO['updateConnectionSecret']> {
    return this.updateConnectionSecret(...args);
  }
  revokeConnectionAndAudit(...args: Required<Parameters<ControlPlaneDO['revokeConnection']>>): ReturnType<ControlPlaneDO['revokeConnection']> {
    return this.revokeConnection(...args);
  }
  linkIdentityAndAudit(...args: Required<Parameters<ControlPlaneDO['linkIdentity']>>): ReturnType<ControlPlaneDO['linkIdentity']> {
    return this.linkIdentity(...args);
  }
  unlinkIdentityAndAudit(...args: Required<Parameters<ControlPlaneDO['unlinkIdentity']>>): ReturnType<ControlPlaneDO['unlinkIdentity']> {
    return this.unlinkIdentity(...args);
  }
  markAccessLogDrainedAndAudit(...args: Required<Parameters<ControlPlaneDO['markAccessLogDrained']>>): ReturnType<ControlPlaneDO['markAccessLogDrained']> {
    return this.markAccessLogDrained(...args);
  }
  pruneAccessLogAndAudit(...args: Required<Parameters<ControlPlaneDO['pruneAccessLog']>>): ReturnType<ControlPlaneDO['pruneAccessLog']> {
    return this.pruneAccessLog(...args);
  }
  writeImpersonationAndAudit(...args: Required<Parameters<ControlPlaneDO['writeImpersonation']>>): ReturnType<ControlPlaneDO['writeImpersonation']> {
    return this.writeImpersonation(...args);
  }
  endImpersonationAndAudit(...args: Required<Parameters<ControlPlaneDO['endImpersonation']>>): ReturnType<ControlPlaneDO['endImpersonation']> {
    return this.endImpersonation(...args);
  }
  setIssueStatusAndAudit(...args: Required<Parameters<ControlPlaneDO['setIssueStatus']>>): ReturnType<ControlPlaneDO['setIssueStatus']> {
    return this.setIssueStatus(...args);
  }

  /**
   * K-63 (#3624): what an erasure did at a master's dependents. An `erased` dependent leaves the
   * ledger, an `outstanding` one is kept with its next try; one admin row, in the same unit.
   */
  recordDependentErasures(tenantId: string, subjectId: string, outcomes: readonly DependentErasure[], audit: AdminEntryInput): void | Promise<void> {
    if (outcomes.length === 0) return;
    // K-69: an outcome still owed arms the tenant's `erasures` item at its next try, once the ledger has it.
    const owedAt = outcomes.filter((o) => o.outcome === 'outstanding').map((o) => nextDependentErasureAt(audit.at, o.attempts)).sort()[0];
    if (this.switchesCutOver(tenantId)) {
      return this.switchFirst(tenantId, { kind: 'erasures', subjectId, outcomes: [...outcomes], audit: audit as unknown as SwitchAdminEntry & { at: string } })
        .then(() => { if (owedAt) this.armOwedErasures(tenantId, owedAt); });
    }
    this.writeAndAudit(() => {
      recordDependentErasuresIn(this.switchStore(), tenantId, subjectId, outcomes, audit.at);
      return true;
    }, audit);
    if (owedAt) this.armOwedErasures(tenantId, owedAt);
  }

  /**
   * K-63 (#3624): hold each dependent as owed, before the master's erasure runs. The statements run
   * in one synchronous call, so the object commits them together. A row already owed is kept.
   */
  holdDependentErasures(tenantId: string, subjectId: string, dependents: readonly { vertical: string; scopeId: string }[]): void | Promise<void> {
    const now = new Date().toISOString();
    // K-69: the request asks each door itself straight after; the item is armed for the try after that, so a
    // request that dies before its outcomes are kept is retried from the tenant's alarm, not only the pass.
    const retryAt = nextDependentErasureAt(now, 1);
    if (this.switchesCutOver(tenantId)) {
      return this.switchFirst(tenantId, { kind: 'holdErasures', subjectId, dependents: [...dependents], now })
        .then(() => this.armOwedErasures(tenantId, retryAt));
    }
    holdDependentErasuresIn(this.switchStore(), tenantId, subjectId, dependents, now);
    this.armOwedErasures(tenantId, retryAt);
  }

  /** K-63 (#3624): the owed dependent erasures due at `now`, oldest due first, the whole fleet's or one tenant's: from this copy. */
  dueDependentErasures(now: string, limit: number, tenantId?: string): OwedDependentErasure[] {
    const rows = tenantId === undefined
      ? this.sql.exec(DEPENDENT_ERASURE_DUE_SQL, now, limit)
      : this.sql.exec(DEPENDENT_ERASURE_DUE_OF_SQL, tenantId, now, limit);
    return rows.toArray().map((r) => ({
      tenantId: r.tenant_id as OwedDependentErasure['tenantId'],
      subjectId: r.subject_id as string,
      scopeId: r.scope_id as OwedDependentErasure['scopeId'],
      vertical: r.vertical as string,
      attempts: r.attempts as number,
      nextAt: r.next_at as string,
    }));
  }

  /**
   * K-63 with K-69: claim a due owed dependent erasure for one try, where the tenant's ledger is written: its
   * own object once cut over (an object that predates the claim answers none, and the claim throws, leaving
   * the row for a later run), this directory otherwise.
   */
  claimDependentErasure(tenantId: string, subjectId: string, scopeId: string, readNextAt: string, until: string): boolean | Promise<boolean> {
    if (this.switchesCutOver(tenantId)) {
      return this.directoryCutover!.tupleWrite<SwitchOpResult>(tenantId, { kind: 'switch', op: { kind: 'claimErasure', subjectId, scopeId, readNextAt, until } })
        .then((r) => {
          if (typeof r?.claimed !== 'boolean') throw new Error(`tenant object did not claim a dependent erasure for ${tenantId}: it predates the claim`);
          return r.claimed;
        });
    }
    return claimDependentErasureIn(this.switchStore(), tenantId, subjectId, scopeId, readNextAt, until);
  }

  /**
   * #37: hold a subject erasure as owed before anything is erased, and answer the row as it stands.
   * Written here, in the directory, for every tenant: the ledger moves to the tenant's object with the
   * admin log's writer, as its admin rows are written with it.
   */
  holdOwedErasure(tenantId: string, scopeId: string, subjectId: string, actors: readonly string[] | null, found?: readonly string[]): DueOwedErasure {
    const now = new Date().toISOString();
    const held = this.ctx.storage.transactionSync(() => holdOwedErasureIn(this.owedErasureSql(), { tenantId, scopeId, subjectId }, actors, now, found));
    this.armOwedErasures(tenantId, held.nextAt);
    return held;
  }

  /**
   * K-69: the tenant's alarm owes its `erasures` item from a row's next try, after the ledger committed,
   * as a copy's is armed. The item tries the tenant's due rows and re-arms at the earliest left; the pass
   * keeps its own phase, so an arm that is lost here is the pass's to find.
   */
  private armOwedErasures(tenantId: string, nextAt: string): void {
    const dueAt = Date.parse(nextAt);
    // The item runs only where the alarm reaches what an erasure calls: the copy cleanup's rule.
    if (Number.isFinite(dueAt) && scopeCopyOwnedByTenant(this.env as ScopeCopyOwnerEnv, tenantId)) {
      this.armTenantDueWork(tenantId, [{ kind: 'erasures', unit: tenantId, dueAt }]);
    }
  }

  /** #37: one try at an owed erasure, with its admin row when the try is worth one, in one unit. */
  recordOwedErasure(tenantId: string, scopeId: string, subjectId: string, attempt: OwedErasureAttempt, audit: AdminEntryInput): DueOwedErasure | null {
    let recorded: ReturnType<typeof recordOwedErasureIn> = { owed: null, audit: null };
    this.writeAndAudit(() => {
      recorded = recordOwedErasureIn(this.owedErasureSql(), { tenantId, scopeId, subjectId }, attempt, audit.at);
      return recorded.audit !== null;
    }, () => ({ ...audit, after: recorded.audit }));
    if (recorded.owed) this.armOwedErasures(tenantId, recorded.owed.nextAt);
    return recorded.owed;
  }

  /** #37: the owed subject erasures due at `now`, oldest due first: the whole fleet's, or one tenant's. */
  dueOwedErasures(now: string, limit: number, tenantId?: string): DueOwedErasure[] {
    const rows = tenantId === undefined
      ? this.sql.exec(OWED_ERASURE_SQL.due, now, limit)
      : this.sql.exec(OWED_ERASURE_SQL.dueOf, tenantId, now, limit);
    return (rows.toArray() as unknown as OwedErasureRow[]).map(dueOwedErasureOf);
  }

  /** #37: claim a due owed erasure for one try (`claimOwedErasureIn`). */
  claimOwedErasure(tenantId: string, scopeId: string, subjectId: string, readNextAt: string, until: string): boolean {
    return claimOwedErasureIn(this.owedErasureSql(), { tenantId, scopeId, subjectId }, readNextAt, until);
  }

  /** #37: what a tenant is owed in erasures, at its scopes and at its masters' dependents, as rows. */
  owedErasures(tenantId: string): { erasures: ReturnType<typeof owedErasureOf>[]; dependents: Record<string, unknown>[] } {
    return {
      erasures: (this.sql.exec(OWED_ERASURE_LIST_SQL, tenantId).toArray() as unknown as OwedErasureRow[]).map(owedErasureOf),
      dependents: this.sql.exec(DEPENDENT_ERASURE_LIST_SQL, tenantId).toArray().map((r) => ({
        tenantId: r.tenant_id, subjectId: r.subject_id, vertical: r.vertical, scopeId: r.scope_id,
        attempts: Number(r.attempts), firstAt: r.first_at, nextAt: r.next_at, reason: r.last_error,
      })),
    };
  }

  private owedErasureSql(): OwedErasureSql {
    return {
      one: (q, ...params) => this.sql.exec(q, ...params).toArray()[0] as unknown as OwedErasureRow | undefined,
      run: (q, ...params) => void this.sql.exec(q, ...params),
    };
  }

  scopeErasureEpoch(tenantId: string, scopeId: string): number | Promise<number> {
    // NULL on every row from before the column (#1722): the same 0 every CAS compares against.
    const epochOf = (row: { erasure_epoch: number | null } | null | undefined): number => {
      if (!row) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
      return row.erasure_epoch ?? 0;
    };
    // K-68 step 3f: a cut-over tenant's scope is read where it is written, so the CAS never needs the copy.
    if (this.scopesCutOver(tenantId)) return this.scopeRead<{ erasure_epoch: number | null } | null>(tenantId, { kind: 'scope', scopeId }).then(epochOf);
    return epochOf(this.sql.exec('SELECT erasure_epoch FROM scopes WHERE tenant_id = ? AND scope_id = ?', tenantId, scopeId)
      .toArray()[0] as { erasure_epoch: number | null } | undefined);
  }

  /** `HostAdmin.bumpScopeErasureEpoch`: the epoch moved by one, for a cut-over tenant in its object first (as the claim is), the epoch now. */
  bumpScopeErasureEpoch(tenantId: string, scopeId: string): number | Promise<number> {
    const now = (epoch: number | null): number => {
      if (epoch === null) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
      return epoch;
    };
    if (this.scopesCutOver(tenantId)) return this.scopeStep(tenantId, () => this.scopeFirst<number | null>(tenantId, { kind: 'bumpErasure', scopeId })).then(now);
    return now(bumpErasureEpochIn(this.scopeStore(), tenantId, scopeId));
  }

  /**
   * The erasure claim (`SUBJECT_ERASURE_CLAIM_SQL`): false when the scope moved since the fence was read.
   * For a cut-over tenant, in one exclusive step: the whole claim's condition judged here, on this copy of
   * the scope with this directory's copy ledger and serving pointers, then the scope's own half in its
   * object, held to the vertical this step read.
   */
  claimSubjectErasure(tenantId: string, scopeId: string, fence: SubjectErasureFence): boolean | Promise<boolean> {
    if (this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, async () => {
        const held = this.sql.exec(scopeUpdateProbe(SUBJECT_ERASURE_CLAIM_SQL), ...subjectErasureClaimParams(tenantId, scopeId, fence)).toArray().length > 0;
        if (!held) return false;
        const { vertical } = this.sql.exec('SELECT vertical FROM scopes WHERE scope_id = ?', scopeId).one() as { vertical: string | null };
        return this.scopeFirst<boolean>(tenantId, { kind: 'claimErasure', scopeId, fence, vertical });
      });
    }
    return this.sql.exec(SUBJECT_ERASURE_CLAIM_SQL, ...subjectErasureClaimParams(tenantId, scopeId, fence)).rowsWritten > 0;
  }

  async recordScopeScriptCopy(tenantId: string, scopeId: string, scriptRef: string, moveId: string,
    role: ScopeCopyRole | null = null, loadStamp: string | null = null, leaseMs: number = SCOPE_COPY_LEASE_MS,
    /** The caller's own moves: recorded only while no other move of the scope is open. */
    own?: readonly string[] | null,
  ): Promise<'recorded' | 'reaping' | 'missing' | 'invalid' | `moving:${string}`> {
    if (!scriptRef || !moveId) return 'invalid';
    const dueAt = Date.now() + leaseMs;
    const key = { scopeId, scriptRef, moveId };
    let recorded: CopyRecorded;
    if (this.copiesCutOver(tenantId)) {
      recorded = await this.copyFirst<CopyRecorded>(tenantId, { kind: 'record', key, role, loadStamp, dueAt, ...(own ? { own } : {}) });
    } else {
      // K-68 step 3e: the entry is fenced on the scope's reap claim, read from this copy; a cut-over tenant's
      // is first brought level with its object.
      if (this.directoryCutover && this.scopesCutOver(tenantId)) await this.directoryCutover.catchUpScopes(tenantId);
      recorded = recordScopeCopyIn(this.copyStore(), tenantId, key, role, loadStamp, dueAt, own);
    }
    if (recorded !== 'written') return recorded;
    await this.handOverScopeCopy(tenantId, dueAt);
    return 'recorded';
  }

  /**
   * Record a pre-ledger copy, and its `backfillScopeCopy` audit row in the same unit (#1722): the row
   * carries the erasure epoch read here, which the backfill orders erasures by, so an entry with no
   * row (an audit write lost after the insert) would let a later run compare against an older epoch.
   */
  backfillScopeScriptCopy(tenantId: string, scopeId: string, scriptRef: string, audit: AdminEntryInput): ScopeCopyBackfillResult | Promise<ScopeCopyBackfillResult> {
    if (this.copiesCutOver(tenantId)) return this.copyFirst<ScopeCopyBackfillResult>(tenantId, { kind: 'backfill', scopeId, scriptRef, audit: entryOf(audit) });
    // K-68 step 3e: fenced on the scope's reap claim and erasure epoch, read from this copy.
    this.refuseWhileScopesBehind(tenantId);
    return this.ctx.storage.transactionSync(() => backfillScopeCopyIn(this.copyStore(), tenantId, scopeId, scriptRef, entryOf(audit)));
  }

  /** #2450: renew every entry of a move at once, or none (`COPY_MOVE_RENEW_SQL`). */
  renewScopeScriptCopy(tenantId: string, scopeId: string, moveId: string, leaseMs: number = SCOPE_COPY_LEASE_MS):
    { renewedAt: number; leaseUntil: string } | null | Promise<{ renewedAt: number; leaseUntil: string } | null> {
    const renewedAt = Date.now();
    const leaseUntil = new Date(renewedAt + leaseMs).toISOString();
    const answer = (renewed: boolean) => (renewed ? { renewedAt, leaseUntil } : null);
    const now = new Date(renewedAt).toISOString();
    if (this.copiesCutOver(tenantId)) return this.copyFirst<boolean>(tenantId, { kind: 'renew', scopeId, moveId, leaseUntil, now }).then(answer);
    return answer(renewScopeCopyIn(this.copyStore(), tenantId, scopeId, moveId, leaseUntil, now));
  }

  claimExpiredScopeScriptCopies(input: CopyClaimInput): ScopeScriptCopyRow[] | Promise<ScopeScriptCopyRow[]> {
    const limit = assertRowLimit('limit', input.limit);
    const here = (tenantId: string | undefined, max: number) => this.ctx.storage.transactionSync(() =>
      claimExpiredScopeCopiesIn(this.copyStore(), { ...input, limit: max, ...(tenantId === undefined ? {} : { tenantId }) }));
    const { now, leaseUntil, owner } = input;
    const first = (tenantId: string, max: number) =>
      this.copyFirst<ScopeScriptCopyRow[]>(tenantId, { kind: 'claim', now, leaseUntil, owner, limit: max, scopeId: input.scopeId ?? null });
    if (input.tenantId !== undefined) return this.copiesCutOver(input.tenantId) ? first(input.tenantId, limit) : here(input.tenantId, limit);
    // The fleet's claim: a cut-over tenant's is its object's to make, so the tenants due are claimed one by one.
    // Each tenant's claim commits on its own, so one that fails (its object unreachable or mid-flip, or its
    // scopes not caught up) is logged and skipped: the rows already claimed still reach the caller, which
    // holds their leases, and the tenants after it are still claimed. Its own rows wait for the next pass.
    const query = expiredScopeCopiesQuery(input, limit);
    const due = [...new Set((this.sql.exec(query.sql, ...query.params).toArray() as { tenant_id: string }[]).map((r) => r.tenant_id))];
    if (!due.some((t) => this.copiesCutOver(t))) return here(undefined, limit);
    return (async () => {
      const claimed: ScopeScriptCopyRow[] = [];
      for (const t of due) {
        if (claimed.length >= limit) break;
        if (!this.copiesCutOver(t)) {
          claimed.push(...here(t, limit - claimed.length));
          continue;
        }
        try {
          claimed.push(...(await first(t, limit - claimed.length)));
        } catch (err) {
          console.error('directory: a cut-over tenant’s expired copies could not be claimed; skipped this pass', { tenantId: t, err });
        }
      }
      return claimed;
    })();
  }

  /** `HostAdmin.markScopeStoresFenced`: read and written in one synchronous step, so an unarchive is before or after. */
  markScopeStoresFenced(tenantId: string, scopeId: string, whileTenantDeleting: boolean, audit?: AdminEntryInput,
    deadlines?: { archivedBy?: string; deletingBy?: string },
  ): void | Promise<void> {
    if (this.scopesCutOver(tenantId)) {
      return this.scopeStep(tenantId, async () => {
        // K-68 step 3f: the tenant's status as its object holds it, where its row is its object's.
        const refusal = this.storesFenceTenantRefusal(tenantId, scopeId, whileTenantDeleting, deadlines?.deletingBy, await this.tenantJudged(tenantId));
        await this.scopeFirst<boolean>(tenantId, {
          kind: 'fenceStores', scopeId, archivedBy: deadlines?.archivedBy ?? null,
          tenantRefusal: refusal ? toWireFailure(refusal) : null, audit: (audit ?? null) as unknown as ScopeAdminEntry | null,
        });
      });
    }
    const refusal = this.storesFenceTenantRefusal(tenantId, scopeId, whileTenantDeleting, deadlines?.deletingBy);
    this.writeAndAudit(() => fenceScopeStoresIn(this.scopeStore(), tenantId, scopeId, deadlines?.archivedBy, refusal, null),
      audit && { ...audit, before: { storesFencedAt: null } });
  }

  /** The tenant's half of a stores fence: still deleting, and past its grace when one is named. Raised after the scope's own. */
  private storesFenceTenantRefusal(
    tenantId: string, scopeId: string, whileTenantDeleting: boolean, deletingBy: string | undefined,
    tenant: Tenant | undefined = this.readTenant(tenantId),
  ): Error | null {
    if (!whileTenantDeleting && deletingBy === undefined) return null;
    if (tenant?.status !== 'deleting') {
      return substratError('conflict', `tenant ${tenantId} is no longer deleting, so the stores of scope ${scopeId} are not fenced`);
    }
    if (deletingBy !== undefined && (tenant.deletingAt === null || tenant.deletingAt > deletingBy)) {
      return substratError('conflict', `tenant ${tenantId} has not passed its delete grace`);
    }
    return null;
  }

  scopeStoresFencedAt(tenantId: string, scopeId: string): string | null | Promise<string | null> {
    // K-68 step 3f: a cut-over tenant's scopes are read in its object.
    if (this.scopesCutOver(tenantId)) {
      return this.scopeRead<(ScopeRow & { stores_fenced_at?: string | null }) | null>(tenantId, { kind: 'scope', scopeId })
        .then((r) => r?.stores_fenced_at ?? null);
    }
    const scope = this.sql.exec('SELECT stores_fenced_at FROM scopes WHERE tenant_id = ? AND scope_id = ?', tenantId, scopeId)
      .toArray()[0] as { stores_fenced_at: string | null } | undefined;
    return scope?.stores_fenced_at ?? null;
  }

  scopeReapClaimedAt(tenantId: string, scopeId: string): string | null | Promise<string | null> {
    // K-68 step 3f: a cut-over tenant's scopes are read in its object.
    if (this.scopesCutOver(tenantId)) {
      return this.scopeRead<(ScopeRow & { reap_claimed_at?: string | null }) | null>(tenantId, { kind: 'scope', scopeId })
        .then((r) => r?.reap_claimed_at ?? null);
    }
    const scope = this.sql.exec('SELECT reap_claimed_at FROM scopes WHERE tenant_id = ? AND scope_id = ?', tenantId, scopeId)
      .toArray()[0] as { reap_claimed_at: string | null } | undefined;
    return scope?.reap_claimed_at ?? null;
  }

  /** #3314: `expiredBy` claims only while the expiry is set and due, in the claim's own write. */
  beginScopeScriptReap(tenantId: string, scopeId: string, expiredBy?: string, unlessEnvironment?: boolean): ReapClaim | Promise<ReapClaim> {
    // D-83: a push's claim (`unlessEnvironment`) is refused for a named environment's preview, judged in
    // the claim's own unit and answered as `environment:<name>`; `defineEnvironmentIn` refuses a claimed
    // preview in its own, so a tag named while a push runs is never reaped by it.
    if (this.scopesCutOver(tenantId)) {
      // K-68 step 3e: the copy ledger is read here, in the same exclusive step as the object's claim.
      return this.scopeStep(tenantId, async () => {
        const judgeInObject = !!unlessEnvironment && this.environmentsCutOver(tenantId);
        if (unlessEnvironment && !judgeInObject) {
          const env = environmentPreviewOfScopeIn(this.kernelSql, tenantId, scopeId);
          if (env) return `environment:${env.name}` as const;
        }
        // K-68 step 3f: in the tenant's object where its copy ledger is.
        const copiesPending = this.copiesCutOver(tenantId)
          ? (await this.copyRead<ScopeScriptCopyRow[]>(tenantId, { kind: 'copies', filter: { tenantId, scopeId, state: 'pending', limit: 1 } })).length > 0
          : this.sql.exec(
            `SELECT 1 FROM scope_script_copies WHERE tenant_id = ? AND scope_id = ? AND state = 'pending' LIMIT 1`, tenantId, scopeId,
          ).toArray().length > 0;
        return this.scopeFirst<ReapClaim>(tenantId, { kind: 'claimReap', scopeId, expiredBy: expiredBy ?? null, copiesPending, unlessEnvironment: judgeInObject });
      });
    }
    if (unlessEnvironment) {
      const claimed = this.sql.exec('SELECT reap_claimed_at FROM scopes WHERE tenant_id = ? AND scope_id = ?', tenantId, scopeId)
        .toArray()[0] as { reap_claimed_at: string | null } | undefined;
      const env = claimed?.reap_claimed_at ? null : environmentPreviewOfScopeIn(this.kernelSql, tenantId, scopeId);
      if (env) return `environment:${env.name}`;
    }
    const plugin = pluginClaimRefusalIn(this.sql, tenantId, scopeId);
    if (plugin) return plugin;
    const written = this.sql.exec(
      `UPDATE scopes SET reap_claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE tenant_id = ? AND scope_id = ? AND reap_claimed_at IS NULL
         ${expiredBy === undefined ? '' : 'AND expires_at IS NOT NULL AND expires_at <= ?'}
         AND NOT EXISTS (SELECT 1 FROM scope_script_copies AS move
           WHERE move.tenant_id = scopes.tenant_id AND move.scope_id = scopes.scope_id
             AND move.state = 'pending')`,
      tenantId, scopeId, ...(expiredBy === undefined ? [] : [expiredBy]),
    );
    if (written.rowsWritten > 0) return 'claimed';
    const scope = this.sql.exec('SELECT reap_claimed_at, expires_at FROM scopes WHERE tenant_id = ? AND scope_id = ?', tenantId, scopeId)
      .toArray()[0] as { reap_claimed_at: string | null; expires_at: string | null } | undefined;
    if (!scope) return 'missing';
    if (scope.reap_claimed_at !== null) return 'claimed'; // a reaper resumes its earlier claim
    if (expiredBy !== undefined && (scope.expires_at === null || scope.expires_at > expiredBy)) return 'not-due';
    return 'pending';
  }

  async settleScopeScriptCopy(
    tenantId: string, scopeId: string, scriptRef: string, moveId: string, state: string,
    loadStamp: string | null, revision: string | null, claimedBy?: string, strandedClass?: string | null, ifPending?: boolean,
  ): Promise<boolean> {
    const key = { scopeId, scriptRef, moveId };
    const to = { state, loadStamp, revision, claimedBy: claimedBy ?? null, ...(ifPending ? { ifPending } : {}), ...(state === 'stranded' ? { strandedClass: strandedClass ?? null } : {}) };
    const written = this.copiesCutOver(tenantId)
      ? await this.copyFirst<boolean>(tenantId, { kind: 'settle', key, to })
      : this.ctx.storage.transactionSync(() => settleScopeCopyIn(this.copyStore(), tenantId, key, to));
    if (written && state === 'eligible') {
      await this.handOverScopeCopy(tenantId, Date.now());
    }
    return written;
  }

  touchScopeScriptCopy(tenantId: string, scopeId: string, scriptRef: string, moveId: string): void | Promise<void> {
    const key = { scopeId, scriptRef, moveId };
    if (this.copiesCutOver(tenantId)) return this.copyFirst<null>(tenantId, { kind: 'touch', key }).then(() => undefined);
    touchScopeCopyIn(this.copyStore(), tenantId, key);
  }

  /**
   * A plain read for staff: the alarm this directory has stored, and what it is waiting to run for. It sets, moves and
   * deletes no alarm, runs no pass and writes nothing. The directory keeps a due time for a kind only where one is
   * stored; every other kind says `no due time kept`, which is not zero, and a count a kind does not keep says `not counted`.
   */
  /** When this instance was constructed: its constructor arms the alarm where work waits, so a read soon after it is no evidence of a lost one. */
  private readonly startedAt = Date.now();

  async armedWork(): Promise<DirectoryArmedWork> {
    const readAt = Date.now();
    const noTime = 'no due time kept' as const;
    const kind = (waiting: boolean, count: number | 'not counted', dueAt: number | typeof noTime = noTime): DirectoryArmedWork['kinds'][string] => ({
      waiting,
      count,
      dueAt,
      pastDue: dueAt === noTime ? noTime : dueAt < readAt,
    });
    const outbox = this.routePublisher
      ? Number((this.sql.exec('SELECT COUNT(DISTINCT key) AS n FROM route_read_model_outbox').one() as { n: number }).n)
      : 0;
    const failures = (await this.ctx.storage.get<number>(BACKFILL_FAILURES_KEY)) ?? 0;
    return {
      alarmAt: await this.ctx.storage.getAlarm(),
      readAt,
      startedAt: this.startedAt,
      kinds: {
        'route-read-model': kind(outbox > 0 || this.routeRetryAfter > 0, this.routePublisher ? outbox : 'not counted', this.routeRetryAfter > 0 ? this.routeRetryAfter : noTime),
        'mirror-backfill': kind(this.directoryMirror?.backfillWanted() ?? false, 'not counted'),
        cutover: kind(this.directoryCutover?.wanted() ?? false, 'not counted'),
        // The mirror's own send retry: rows queued to other objects, due when its back-off ends.
        'mirror-outbox': kind(
          this.directoryMirror ? this.directoryMirror.queuedCount() > 0 || this.directoryMirror.retryAt() !== null : false,
          this.directoryMirror ? this.directoryMirror.queuedCount() : 'not counted',
          this.directoryMirror?.retryAt() ?? noTime,
        ),
        'version-migrations-backfill': kind(versionsAwaitSplit(this.kernelSql) || versionsAwaitDigest(this.kernelSql) || failures > 0, failures > 0 ? failures : 'not counted'),
      },
    };
  }

  nextScopeCopyDue(tenantId: string, now: string, scopeId?: string): string | null | Promise<string | null> {
    if (this.copiesCutOver(tenantId)) return this.copyRead(tenantId, { kind: 'nextDue', now, scopeId: scopeId ?? null });
    return nextScopeCopyDueIn(this.sql, tenantId, now, scopeId);
  }

  /** Which tenants have a copy due, from this copy; each one's own rows are its object's where it is cut over. */
  listDueScopeCopyTenants(input: { after: string; by: string; now: string; limit: number }): { tenantId: string; dueAt: string }[] {
    return this.sql.exec<{ tenantId: string; dueAt: string }>(
      `SELECT tenant_id AS tenantId,
              MIN(CASE WHEN state = 'eligible' THEN ? ELSE COALESCE(lease_until, ?) END) AS dueAt
       FROM scope_script_copies
       WHERE tenant_id > ?
         AND (state = 'eligible' OR (state = 'pending' AND (lease_until IS NULL OR lease_until <= ?)))
       GROUP BY tenant_id ORDER BY tenant_id LIMIT ?`,
      input.now, input.now, input.after, input.by, assertRowLimit('limit', input.limit),
    ).toArray();
  }

  private copyRead<T>(tenantId: string, q: CopyRead): Promise<T> {
    return this.directoryCutover!.tupleRead<T>(tenantId, { kind: 'copyRead', q });
  }

  /** The fleet's list, from this copy; one tenant's, when cut over, from its object. */
  listScopeScriptCopies(filter: { tenantId?: string; scopeId?: string; state?: string; limit?: number;
    after?: { scriptRef: string; moveId: string }; afterCopy?: { scopeId: string; scriptRef: string } | null }): ScopeScriptCopyRow[] | Promise<ScopeScriptCopyRow[]> {
    const bounded = { ...filter, limit: assertRowLimit('limit', filter.limit ?? 100) };
    if (filter.tenantId && this.copiesCutOver(filter.tenantId)) return this.copyRead(filter.tenantId, { kind: 'copies', filter: bounded });
    return listScopeCopiesIn(this.sql, bounded);
  }

  /**
   * #5265: what the directory holds of some script names, across every tenant, read by name from this
   * copy (kernel `scriptHoldsIn`). A cut-over tenant's scope, copy-ledger and environment writes land in
   * its object first and reach this copy after (`scopeWrite`, which marks the tenant behind until they
   * do), so the read runs in one exclusive step: every tenant behind is drained first, and the read is
   * refused, never answered from a copy that may lack a write, while one still is. That exclusivity is
   * what makes "none behind" still true when the read runs: every first write runs in a scope step.
   *
   * The read relies on this copy being kept, as store-script retention does (`fromInstallIndex`): the step
   * that stops writing it moves this reader first.
   */
  scriptHolds(input: { refs: readonly string[]; vertical: string; limit: number }): ScriptHolds | Promise<ScriptHolds> {
    const read = () => scriptHoldsIn((statement, ...params) => this.sql.exec(statement, ...params).toArray() as Record<string, unknown>[], input);
    const cutover = this.directoryCutover;
    if (!cutover) return read();
    return this.exclusive(async () => {
      const behind = cutover.behindTenants(SCRIPT_HOLDS_DRAIN_MAX + 1);
      if (behind.length > SCRIPT_HOLDS_DRAIN_MAX) {
        await cutover.armDrain();
        throw substratError('unavailable', `more than ${SCRIPT_HOLDS_DRAIN_MAX} tenants' directory objects hold writes not yet applied here; try again`);
      }
      for (const tenantId of behind) await cutover.catchUpScopes(tenantId);
      if (cutover.behindTenants(1).length > 0) throw substratError('unavailable', "a tenant's directory object holds writes not yet applied here; try again");
      return read();
    });
  }

  /**
   * Record which version this scope's provision last ran against (#1172).
   *
   * Written after a provision or a reconcile SUCCEEDS, never before: the whole value of
   * the field is that it is a receipt. Marked optimistically it would silence the sweep
   * for a repair that failed, which is the one outcome that must keep being retried.
   */
  markScopeProvisioned(scopeId: string, versionId: string | null, retirementsFinished?: boolean, boundShapes?: string[],
    audit?: AdminEntryInput, contracts?: string[], entitlements?: string[], routedBy?: { ref: string | null }): void | Promise<void> {
    // #2045: a scope owed a switch re-assert keeps no receipt, so the sweep reconciles it again
    // until its re-assert has settled every mark — including a mark written while this
    // reconcile ran, after its re-assert had read none.
    // #2185: in the same write, the version whose retirements finished — this receipt's, or none.
    // #2184: and the binding shapes it reported bound, paired with this receipt's version.
    // App contracts step 5b: and the contract bindings it delivered, which the sweep compares with the rows now.
    // A receipt cleared by its caller (a restore, a rewind) is new work: the scope's data was replaced.
    // Judged on the argument as passed, since an owed switch clears a run's own receipt below.
    const receipt = versionId !== null;
    const cut = this.scopeCutOverTenant(scopeId, 'markScopeProvisioned', audit?.tenantId);
    if (cut !== null) {
      // K-68 step 3e: the owed mark is read here, in the same exclusive step as the object's write.
      return this.armingReconcile(this.scopeStep(cut, () => {
        const withheld = versionId !== null && scopeOwesSwitch(this.kernelSql, scopeId);
        const kept = withheld ? null : versionId;
        return this.scopeFirst<boolean>(cut, {
          kind: 'provisioned', scopeId, versionId: kept, retirementsFinished: retirementsFinished ?? null, boundShapes: boundShapes ?? null, contracts: contracts ?? null,
          entitlements: entitlements ?? null, routedBy: routedBy ?? null,
          audit: (withheld ? withheldReceiptEntry(audit, versionId) : audit ?? null) as unknown as ScopeAdminEntry | null,
        });
      }).then(() => undefined), scopeId, { receipt });
    }
    if (versionId !== null && scopeOwesSwitch(this.kernelSql, scopeId)) {
      audit = withheldReceiptEntry(audit, versionId);
      versionId = null;
    }
    this.writeAndAudit(() => markScopeProvisionedIn(this.scopeStore(), scopeId, versionId, retirementsFinished, boundShapes, null, contracts, entitlements, routedBy), audit);
    return this.armingReconcile(undefined, scopeId, { receipt });
  }

  /**
   * Remove a reaped fork's directory presence: hostname bindings + the scope row
   * (preview-and-snapshots.md §9). The coordinator's deleteSnapshot calls this AFTER
   * wiping the scope DO's storage — the fork-only refusal lives there, not here.
   * #2555: with `onlyWhile`, only a scope still in that status is removed, judged in the same unit,
   * so a scope another call activated in between keeps its row; answers whether it was removed.
   */
  deleteScopeDirectory(scopeId: string, onlyWhile?: 'provisioning', tenantId?: string): boolean | Promise<boolean> {
    const cut = this.scopeCutOverTenant(scopeId, 'deleteScopeDirectory', tenantId);
    if (cut !== null) {
      return this.scopeStep(cut, () => this.scopeFirst<boolean>(cut, { kind: 'delete', scopeId, onlyWhile: onlyWhile ?? null, hostnames: this.hostnamesCutOver(cut), ...ownedOnWire(this.besideScope(cut)) }));
    }
    return this.ctx.storage.transactionSync(() => deleteScopeIn(this.scopeStore(), scopeId, onlyWhile));
  }

  /** What this directory holds of a removed fork (`scopeDeleted`): its peer and hostname bindings, switch records, deliveries and storage window. */
  private scopeDeletionSides(scopeId: string, own: OwnedBeside): void {
    if (!own.peers) invalidatePeerBindingsIn({ sql: this.sql }, scopeId);
    this.sql.exec('DELETE FROM hostnames WHERE scope_id = ?', scopeId);
    // These and (#1713) its deliveries and its transitions' count: the object removed them itself when they are its own.
    if (!own.switches) forgetSwitchesIn({ sql: this.sql }, scopeId);
    if (!own.lifecycle) forgetScopeLifecycleIn(this.lifecycleStore, scopeId);
    // #4128: a removed scope's object id is never read again, so its failed attempts go with its storage
    // window. Kept, the row outlives the scope it is routed to its tenant through, and reads as extra in
    // the tenant's object.
    if (!own.storage) forgetScopeStorageIn({ sql: this.sql }, scopeId);
    this.sql.exec('DELETE FROM scope_sign_in_holds WHERE scope_id = ?', scopeId);
  }

  readChannel(verticalSlug: string, channel: string): ChannelRow | undefined {
    return this.sql
      .exec(
        'SELECT * FROM vertical_channels WHERE vertical_slug = ? AND channel = ?',
        verticalSlug, channel,
      )
      .toArray()[0] as unknown as ChannelRow | undefined;
  }

  /**
   * #2333: move a channel's pointer, and record the move, only if it still names `from` (null: the
   * channel has none yet). A compare-and-set in one synchronous transaction, so no other promote
   * runs between the read and the write: a promote judged its gates against `from` across awaits,
   * and the one that lost the race is told so (`false`) and writes nothing, `audit` included.
   *
   * #2565: the vertical's `listed` is read in the same unit — refusing a listed vertical when
   * `unlistedOnly`, and an auto-admitted version as a listed vertical's new prod. It replaces
   * `moveChannel`, which judged neither: a new name, so a DO from before refuses the call and a
   * coordinator from before finds no `moveChannel` to call. Both fail closed.
   *
   * #3539: `breakingWithinMajor` is the K-65 refusal the coordinator ranked the promote to earn, if
   * any, thrown here only when the vertical is listed. A DO from before ignores it; the coordinator
   * refuses on the listing it read itself first, so only a listing landing inside that window passes.
   */
  promoteChannel(
    from: string | null,
    history: ChannelHistoryRow,
    unlistedOnly: boolean,
    audit: AdminEntryInput,
    breakingWithinMajor?: string | null,
  ): boolean {
    return this.writeAndAudit(() => {
      const now = this.readChannel(history.vertical_slug, history.channel);
      if ((now?.version_id ?? null) !== from) return false;
      // The archive-script retention's mark, in the unit that moves the channel.
      this.assertNotBundlePruned(history.version_id);
      const vertical = this.readVertical(history.vertical_slug);
      const listed = vertical?.listed;
      if (listed && unlistedOnly) throw listedPromoteRefusal();
      // #3539 (K-65): the coordinator ranked the promote; whether the vertical is listed is this unit's
      // to read, so a listing that landed while it ranked is seen. A private app's promote is not judged.
      if (listed && history.channel === 'prod' && breakingWithinMajor) throw breakingWithinMajorRefusal(breakingWithinMajor);
      // A re-promote of what prod already names, and what serves (if anything does), moves
      // nothing, so it is not judged again. One whose serve would change what runs is.
      const serving = vertical?.serving_ref && vertical.serving_version_id ? vertical.serving_version_id : history.version_id;
      if (
        listed && history.channel === 'prod' && (from !== history.version_id || serving !== history.version_id) &&
        this.versionAdmission(history.version_id).admission_note === AUTO_ADMISSION_NOTE
      ) {
        throw autoAdmittedProdRefusal(history.vertical_slug, history.version_id);
      }
      this.sql.exec(
        `INSERT INTO vertical_channels (vertical_slug, channel, version_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (vertical_slug, channel) DO UPDATE SET version_id = ?, updated_at = ?`,
        history.vertical_slug, history.channel, history.version_id, history.at, history.version_id, history.at,
      );
      this.insertChannelHistory(history);
      return true;
    }, audit);
  }

  /**
   * K-65 (#3539): the unit of a release into an earlier major, which moves no channel: its admin row
   * lands only while major `major`'s script still runs `from`, the version its gates were judged
   * against, with the listing and the admission read here as `promoteChannel` reads them for prod.
   * False, with nothing written, when that script moved.
   */
  recordEarlierMajorPromote(
    slug: string,
    major: number,
    from: string,
    versionId: string,
    unlistedOnly: boolean,
    audit: AdminEntryInput,
    breakingWithinMajor: string | null,
  ): boolean {
    return this.writeAndAudit(() => {
      const vertical = this.readVertical(slug);
      if (earlierMajorsOf(vertical?.earlier_majors).find((m) => m.major === major)?.versionId !== from) return false;
      const listed = vertical?.listed;
      if (listed && unlistedOnly) throw listedPromoteRefusal();
      if (listed && breakingWithinMajor) throw breakingWithinMajorRefusal(breakingWithinMajor);
      if (listed && from !== versionId && this.versionAdmission(versionId).admission_note === AUTO_ADMISSION_NOTE) {
        throw autoAdmittedProdRefusal(slug, versionId);
      }
      return true;
    }, audit);
  }

  listChannels(verticalSlug: string, page?: ListPage): ChannelRow[] {
    const where: string[] = ['vertical_slug = ?'];
    const params: (string | number)[] = [verticalSlug];
    const tail = keysetTail(where, params, 'channel', page);
    return this.sql
      .exec(`SELECT * FROM vertical_channels WHERE ${where.join(' AND ')}${tail}`, ...params)
      .toArray() as unknown as ChannelRow[];
  }

  insertChannelHistory(h: ChannelHistoryRow): void {
    this.sql.exec(
      `INSERT INTO vertical_channel_history
         (id, vertical_slug, channel, version_id, from_version_id, actor, at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      h.id, h.vertical_slug, h.channel, h.version_id, h.from_version_id, h.actor, h.at,
    );
  }

  listChannelHistory(verticalSlug: string, channel?: string, page?: ListPage): ChannelHistoryRow[] {
    const where: string[] = ['vertical_slug = ?'];
    const params: (string | number)[] = [verticalSlug];
    if (channel) {
      where.push('channel = ?');
      params.push(channel);
    }
    // Newest first is the shipped order, so 'desc' is the DEFAULT here.
    const tail = keysetTail(where, params, 'id', page, 'desc');
    return this.sql
      .exec(`SELECT * FROM vertical_channel_history WHERE ${where.join(' AND ')}${tail}`, ...params)
      .toArray() as unknown as ChannelHistoryRow[];
  }

  // -- organizations (K-22) ---------------------------------------------------

  // K-68 step 3e (the third family): a tenant whose flip froze its orgs in reads them from, and
  // creates them first in, its own object (`directory-tenant-orgs.ts`, the same code in either store).

  readOrg(tenantId: string, orgId: string): OrgRow | undefined | Promise<OrgRow | undefined> {
    if (this.orgsCutOver(tenantId)) {
      return this.directoryCutover!.tupleRead<OrgRow | null>(tenantId, { kind: 'org', orgId }).then((r) => r ?? undefined);
    }
    return readOrgRow(this.sql, tenantId, orgId);
  }

  /** Returns false when the org already exists (idempotent); throws on slug collision. */
  createOrg(orgId: string, tenantId: string, slug: string, name: string, createdAt: string): boolean | Promise<boolean> {
    if (this.orgsCutOver(tenantId)) return this.createOrgFirst(orgId, tenantId, slug, name, createdAt, null);
    return createOrgIn({ sql: this.sql }, orgId, tenantId, slug, name, createdAt);
  }

  /**
   * #2526: `createOrg` with its admin row, in one unit; an org that already exists writes nothing,
   * the row included. A new name rather than a trailing argument on `createOrg`, which an older
   * ControlPlaneDO already lists in `REPLIED_METHODS`: there the argument would be dropped and the
   * org created with no row, where an unknown method fails closed.
   */
  insertOrg(orgId: string, tenantId: string, slug: string, name: string, createdAt: string, audit: AdminEntryInput): boolean | Promise<boolean> {
    if (this.orgsCutOver(tenantId)) return this.createOrgFirst(orgId, tenantId, slug, name, createdAt, audit);
    return this.writeAndAudit(() => createOrgIn({ sql: this.sql }, orgId, tenantId, slug, name, createdAt), audit);
  }

  /** A cut-over tenant's org, created first in its object; a slug's conflict is rethrown here with its code. */
  private async createOrgFirst(
    orgId: string,
    tenantId: string,
    slug: string,
    name: string,
    createdAt: string,
    audit: AdminEntryInput | null,
  ): Promise<boolean> {
    const r = await this.directoryCutover!.tupleWrite<{ created: boolean } | { conflict: string }>(tenantId, {
      kind: 'createOrg', orgId, slug, name, createdAt, audit: audit as unknown as TupleAdminEntry | null,
    });
    if ('conflict' in r) throw substratError('conflict', r.conflict);
    return r.created;
  }

  listOrgs(tenantId: string): OrgRow[] | Promise<OrgRow[]> {
    if (this.orgsCutOver(tenantId)) return this.directoryCutover!.tupleRead<OrgRow[]>(tenantId, { kind: 'orgs' });
    return listOrgRows(this.sql, tenantId);
  }

  /**
   * A membership change as ONE DO unit (#1184) — `HostAdmin.applyMembership`. Synchronous, so
   * no other request into this object runs between its reads and its writes: an add's removal
   * fence, then the bound — `boundedBy` covering every permission `roleKey` carries, against the
   * tuples and the role as they stand now (`tenantCoverage`) — then the write: the TENANT role
   * and its audit row for an add, `revokeAndFence`'s three for a removal. The coordinator mints
   * the rows (id, actor, attribution, `causedBy`): the role's, and the org's when the change
   * names one (#2047) — then the org is bounded here too (`boundedBy` a live member of it) and
   * joined or left in the same unit, a join expiring no later than `boundedBy`'s own membership.
   * The org row's `before`/`after` are written here, since only the unit knows the expiry.
   * `reserved` (#2430) is what the coordinator's modules reserve to a system principal: an add of
   * a role carrying one is a person conferring it, refused in the unit (`reservedRoleRefusal`).
   * For a cut-over tenant (K-68 step 3e) the same unit runs in its object, whose tuples, fences and
   * roles are the ones written first; whether the org exists is asked here, where orgs are kept.
   */
  applyMembership(
    change: MembershipChange,
    row: AdminEntryInput,
    orgRow?: AdminEntryInput,
    reserved: readonly string[] = [],
  ): MembershipChangeResult | Promise<MembershipChangeResult> {
    if (this.tuplesCutOver(change.tenantId)) {
      return this.directoryCutover!.tupleWrite(change.tenantId, {
        kind: 'membership',
        change,
        row: row as unknown as TupleAdminEntry,
        orgRow: (orgRow as unknown as TupleAdminEntry | undefined) ?? null,
        reserved: [...reserved],
        // Orgs moved with the tuples: the object reads its own. Otherwise the directory answers here.
        orgKnown: this.orgsCutOver(change.tenantId) ? null : !!change.orgId && !!readOrgRow(this.sql, change.tenantId, change.orgId),
      });
    }
    return this.ctx.storage.transactionSync(() =>
      applyMembershipIn(this.tupleStore(), change, row as unknown as TupleAdminEntry, orgRow as unknown as TupleAdminEntry | undefined, reserved),
    );
  }

  /**
   * K-82's rollback copy as ONE DO unit — `HostAdmin.copyScopeMembership`, synchronous: the position
   * held, each role's reservation (`reserved`, #2430), then the person's tenant-node roles set to the
   * scope's, the position and, when a role moved, the coordinator's row with its `before`/`after`
   * filled here. A cut-over tenant's copy is run first in its object, position and tuples in one unit
   * (K-68 step 3e, the nineteenth family). A tenant flipped on before that family is refused: its tuples
   * are its object's and its positions still this directory's, and one unit cannot write both. Flipping
   * it off and on again moves the positions with the tuples.
   */
  copyScopeMembership(
    copy: MembershipCopy,
    row: AdminEntryInput,
    reserved: readonly string[] = [],
  ): MembershipCopyResult | Promise<MembershipCopyResult> {
    const parsed = membershipCopyInput.parse(copy);
    if (this.tuplesCutOver(parsed.tenantId)) {
      if (!this.directoryCutover!.cutOverFor(parsed.tenantId, MEMBERSHIP_COPIES_TABLE)) {
        throw new Error(
          `the membership copy (K-82) of ${parsed.tenantId} is kept in the directory, and its tuples are its object's: ` +
            'it was flipped on before the copy moved with them (K-68 step 3e); flip it off and on again',
        );
      }
      return this.directoryCutover!.tupleWrite<MembershipCopyResult>(parsed.tenantId, {
        kind: 'membershipCopy',
        copy: parsed,
        row: row as unknown as TupleAdminEntry,
        reserved: [...reserved],
      });
    }
    return this.ctx.storage.transactionSync(() =>
      copyMembershipIn(this.tupleStore(), parsed, row as unknown as TupleAdminEntry, reserved),
    );
  }

  /**
   * A tenant-level removal as ONE DO unit (#1184) — `unassignRole` at the tenant node, and
   * `removeMember`: the tombstone, the principal's removal fence, and the audit row, which
   * K-21 writes only when something changed. The fence is raised either way: a removal of
   * someone whose add is still on its way takes nothing, and must still win. One method, so
   * no add can run between the revoke and the fence. Returns whether anything changed.
   *
   * The time is minted in the unit, never taken from `row.at`: the coordinator mints its row
   * before an awaited RPC, and a queue delay in between would age the fence by however long the
   * call waited, which an add's cutoff would read as a removal from before its window (Codex
   * round 3). The fence is compared with an add's `occurredAt`, stamped by the ScopeDO's clock.
   * Both are this platform's own NTP-disciplined time, sub-second apart, which is far inside
   * `MEMBERSHIP_REMOVAL_SKEW_MS`.
   */
  revokeAndFence(
    tenantId: string,
    principal: string,
    relation: string,
    object: string,
    row: AdminEntryInput,
  ): boolean | Promise<boolean> {
    if (this.tuplesCutOver(tenantId)) {
      return this.directoryCutover!.tupleWrite<{ changed: boolean }>(tenantId, {
        kind: 'revokeAndFence', principal, relation, object, row: row as unknown as TupleAdminEntry,
      }).then((r) => r.changed);
    }
    return this.ctx.storage.transactionSync(() =>
      revokeAndFenceIn(this.tupleStore(), tenantId, principal, relation, object, row as unknown as TupleAdminEntry),
    );
  }

  /** Tombstone any tenant tuple by its exact (subject, relation, object). Returns
   *  whether a live row changed, so a repeat revoke is a silent no-op. A cut-over tenant's is
   *  refused here (K-68 step 3e: its tuples are written in its object first). */
  revokeTenantTuple(
    tenantId: string,
    subject: string,
    relation: string,
    object: string,
    at: string,
  ): boolean {
    return revokeTenantTupleIn(this.tupleStore(), tenantId, subject, relation, object, at);
  }

  /** Members of an org. Live only unless `includeRevoked` — revoked rows are evidence. */
  listMembers(
    tenantId: string,
    object: string,
    includeRevoked: boolean,
  ): MemberTupleRow[] | Promise<MemberTupleRow[]> {
    if (this.tuplesCutOver(tenantId)) return this.directoryCutover!.tupleRead(tenantId, { kind: 'members', object, includeRevoked });
    return listMemberRows(this.sql, tenantId, object, includeRevoked);
  }

  tenantTuples(tenantId: string, subject: string, relationPrefix: string): TupleRow[] | Promise<TupleRow[]> {
    if (this.tuplesCutOver(tenantId)) return this.directoryCutover!.tupleRead(tenantId, { kind: 'tuples', subject, relationPrefix });
    return tenantTupleRows(this.sql, tenantId, subject, relationPrefix);
  }

  /**
   * ALL of a tenant's tenant-level tuples — the read behind scope-local projection
   * (docs/architecture/scope-local-permissions.md). Includes tombstoned rows so the
   * projection mirrors the directory exactly and the checker's own `live()` filter
   * drops them identically. Not on the request hot path — this runs on the admin
   * write path, projecting into a tenant's scopes. A cut-over tenant's are its object's, so a
   * revocation it made first is projected even while its fallback is still owed here.
   */
  dumpTenantTuples(tenantId: string): TupleRow[] | Promise<TupleRow[]> {
    if (this.tuplesCutOver(tenantId)) return this.directoryCutover!.tupleRead(tenantId, { kind: 'dump' });
    return dumpTenantTupleRows(this.sql, tenantId);
  }

  // -- entitlements (control-plane.md §4.3) -----------------------------------
  // #33: the flag carries plan fields. The PATCH merge (omitted preserves, null
  // clears) lives HERE so there is exactly one implementation per adapter; the
  // host audits from the before/after this returns.

  // K-68 step 3e (the fourth family): a tenant whose flip froze its entitlements in reads them from,
  // and grants and revokes them first in, its own object (`directory-tenant-entitlements.ts`, the same
  // code in either store). The scopes' projection reads `listEntitlements`, so it follows.

  /**
   * Upsert; returns before/after for the host's audit row, `changed: false` when
   * the merged result equals what the row already carried (not audited upstream).
   * With `audit` (#2526, through `reply`), an effective change commits with its admin row,
   * `before` and `after` the grant as read and written here; an unchanged grant records none.
   */
  grantEntitlement(
    tenantId: string,
    key: string,
    input: EntitlementGrantInput,
    actor: string,
    audit?: AdminEntryInput,
  ): EntitlementGrantResult | Promise<EntitlementGrantResult> {
    if (this.entitlementsCutOver(tenantId)) {
      return this.armingEntitlements(this.directoryCutover!.tupleWrite<{ grant: EntitlementGrantResult }>(tenantId, {
        kind: 'grantEntitlement', key, input, actor, audit: (audit ?? null) as unknown as TupleAdminEntry | null,
      }).then((r) => {
        // An object from before this family answers no grant, having written nothing.
        if (!r?.grant) throw new Error(`tenant object did not grant ${key}: it predates the entitlement cut-over`);
        return r.grant;
      }), tenantId, (r) => r.changed);
    }
    let result!: EntitlementGrantResult;
    this.writeAndAudit(() => {
      result = grantEntitlementIn({ sql: this.sql }, tenantId, key, input, actor, new Date().toISOString());
      return result.changed;
    }, audit && (() => ({
      ...audit,
      before: result.before ? entitlementAuditOf(key, result.before) : null,
      after: { ...entitlementAuditOf(key, result.after), ...(input.note !== undefined ? { note: input.note } : {}) },
    })));
    return this.armingEntitlements(result, tenantId, (r) => r.changed);
  }

  /**
   * DELETE; returns the removed row (the host's audit `before`), null if none. With `audit`
   * (#2526, through `reply`), the admin row, `before` the row removed, commits with the delete;
   * a revoke of nothing held records nothing.
   */
  revokeEntitlement(tenantId: string, key: string, audit?: AdminEntryInput): EntitlementRow | null | Promise<EntitlementRow | null> {
    if (this.entitlementsCutOver(tenantId)) {
      return this.armingEntitlements(this.directoryCutover!.tupleWrite<{ revoked: EntitlementRow | null }>(tenantId, {
        kind: 'revokeEntitlement', key, audit: (audit ?? null) as unknown as TupleAdminEntry | null,
      }).then((r) => {
        if (!r || !('revoked' in r)) throw new Error(`tenant object did not revoke ${key}: it predates the entitlement cut-over`);
        return r.revoked;
      }), tenantId, (r) => r !== null);
    }
    let existing: EntitlementRow | null = null;
    this.writeAndAudit(() => {
      existing = revokeEntitlementIn({ sql: this.sql }, tenantId, key);
      return existing !== null;
    }, audit && (() => ({ ...audit, before: entitlementAuditOf(key, existing!) })));
    return this.armingEntitlements<EntitlementRow | null>(existing, tenantId, (r) => r !== null);
  }

  tenantHoldsEntitlement(tenantId: string, key: string): boolean | Promise<boolean> {
    const now = new Date().toISOString();
    if (this.entitlementsCutOver(tenantId)) {
      return this.directoryCutover!.tupleRead<boolean>(tenantId, { kind: 'holdsEntitlement', key, now });
    }
    return holdsEntitlement(this.sql, tenantId, key, now);
  }

  listEntitlements(tenantId: string): EntitlementRow[] | Promise<EntitlementRow[]> {
    if (this.entitlementsCutOver(tenantId)) return this.directoryCutover!.tupleRead<EntitlementRow[]>(tenantId, { kind: 'entitlements' });
    return listEntitlementRows(this.sql, tenantId);
  }

  /**
   * The rows §5's meters are folded from (#38) — tenants, their scopes' statuses, and
   * the entitlement store, optionally narrowed to one tenant.
   *
   * Three projections, not three tables: only the columns the fold reads cross the RPC
   * boundary, so metering the fleet does not copy every scope record into the caller.
   * The arithmetic itself is `foldMeterReading` in the kernel — the billable rule is one
   * definition shared with the SQLite adapter, never a second `GROUP BY` in a second
   * dialect.
   *
   * One cut-over tenant's entitlements and storage are read from its object (K-68 step 3e). The fleet's are read
   * here: a cut-over tenant's copy is the fallback, behind the object only by a write still owed.
   */
  meterRows(tenantId?: string): MeterRows | Promise<MeterRows> {
    const rows = this.meterRowsHere(tenantId);
    if (!tenantId || !this.entitlementsCutOver(tenantId)) return rows;
    return this.meterRowsOf(tenantId, rows);
  }

  private async meterRowsOf(tenantId: string, rows: MeterRows): Promise<MeterRows> {
    const [held, storage, tenant, scopes] = await Promise.all([
      this.directoryCutover!.tupleRead<EntitlementRow[]>(tenantId, { kind: 'entitlements' }),
      this.storageCutOver(tenantId) ? this.storageRead<StorageMeterRows>(tenantId, { kind: 'meter' }) : null,
      // K-68 step 3f: its own row and its scopes from its object too, where they are its object's.
      this.tenantRowCutOver(tenantId) ? this.tenantRowRead(tenantId) : undefined,
      this.scopesCutOver(tenantId) ? this.scopeRead<ScopeRow[]>(tenantId, { kind: 'scopes', filter: { tenantId } }) : null,
    ]);
    return {
      ...rows,
      ...(tenant !== undefined ? { tenants: tenant ? [{ tenant_id: tenant.tenant_id, slug: tenant.slug, status: tenant.status }] : [] } : {}),
      ...(scopes ? { scopes: scopes.map((s) => ({ tenant_id: tenantId, status: s.status, archived_from_status: s.archived_from_status ?? null })) } : {}),
      entitlements: held.map((e) => ({ tenant_id: tenantId, entitlement_key: e.entitlement_key, plan: e.plan, expires_at: e.expires_at })),
      ...storage,
    };
  }

  private meterRowsHere(tenantId?: string): MeterRows {
    const where = tenantId ? ' WHERE tenant_id = ?' : '';
    const args = tenantId ? [tenantId] : [];
    return {
      tenants: this.sql
        .exec(`SELECT tenant_id, slug, status FROM tenants${where}`, ...args)
        .toArray() as unknown as { tenant_id: string; slug: string; status: string }[],
      scopes: this.sql
        .exec(`SELECT tenant_id, status, archived_from_status FROM scopes${where}`, ...args)
        .toArray() as unknown as { tenant_id: string; status: string; archived_from_status: string | null }[],
      entitlements: this.sql
        .exec(`SELECT tenant_id, entitlement_key, plan, expires_at FROM _substrat_entitlements${where}`, ...args)
        .toArray() as unknown as {
        tenant_id: string;
        entitlement_key: string;
        plan: string | null;
        expires_at: string | null;
      }[],
      // #1524: the stored gauge's latest sample per non-reaped scope. A directory read only.
      ...storageMeterRowsIn(this.sql, tenantId),
    };
  }

  // -- K-68 step 3e, the seventeenth family: what its scopes take up (`directory-tenant-storage.ts`) ----
  // A cut-over tenant's storage windows and object ids are read from and first written to its own object.
  // The fleet's reads (which scope is due a reading, an object id) are of this directory's copy.

  /** Whether the tenant's storage windows and object ids are its object's. */
  private storageCutOver(tenantId: string | undefined): tenantId is string {
    return tenantId !== undefined && (this.directoryCutover?.cutOverFor(tenantId, SCOPE_STORAGE) ?? false);
  }

  private storageFirst(tenantId: string, op: StorageOp, carried?: CarriedWrite[]): Promise<number> {
    return this.directoryCutover!.tupleWrite<StorageOpResult>(tenantId, { kind: 'storage', op }, carried).then((r) => r.stored);
  }

  private storageRead<T>(tenantId: string, q: StorageRead): Promise<T> {
    return this.directoryCutover!.tupleRead<T>(tenantId, { kind: 'storageRead', q });
  }

  readTenantStorageGauge(tenantId: TenantId, limit: number): TenantStorageGauge | Promise<TenantStorageGauge> {
    assertRowLimit('limit', limit);
    if (this.storageCutOver(tenantId)) return this.storageRead(tenantId, { kind: 'gauge', limit });
    return readBoundedTenantStorageGauge(doRedactionSql(this.sql), tenantId, limit);
  }

  // -- the stored storage gauge (#1524) — kernel `storage-gauge.ts` --------------
  recordScopeStorage(readings: readonly ScopeStorageReadingInput[]): { recorded: number } | Promise<{ recorded: number }> {
    const elsewhere = new Map<string, ScopeStorageReadingInput[]>();
    const here = readings.filter((reading) => {
      if (!this.storageCutOver(reading.tenantId)) return true;
      elsewhere.set(reading.tenantId, [...(elsewhere.get(reading.tenantId) ?? []), reading]);
      return false;
    });
    const recorded = this.ctx.storage.transactionSync(() => recordScopeStorageRows(doRedactionSql(this.sql), here));
    if (elsewhere.size === 0) return { recorded };
    return this.recordStorageElsewhere(elsewhere).then((held) => ({ recorded: recorded + held }));
  }

  /** Each tenant's readings, in its object. One that does not answer loses its readings alone: its scopes stay due. */
  private async recordStorageElsewhere(byTenant: ReadonlyMap<string, ScopeStorageReadingInput[]>): Promise<number> {
    let recorded = 0;
    for (const [tenantId, readings] of byTenant) {
      // Asked again for each: a tenant cut back while an earlier one was awaited is written here, where the
      // row's own `read_at` guard judges its readings against the newest it holds.
      if (!this.storageCutOver(tenantId)) {
        recorded += this.ctx.storage.transactionSync(() => recordScopeStorageRows(doRedactionSql(this.sql), readings));
        continue;
      }
      try {
        recorded += await this.storageFirst(tenantId, { kind: 'readings', readings });
      } catch (err) {
        console.error(`storage: ${tenantId}'s directory object did not record its readings; its scopes are read again`, err);
      }
    }
    return recorded;
  }

  listScopeStorage(filter?: ScopeStorageFilter): ScopeStorageSample[] | Promise<ScopeStorageSample[]> {
    if (filter?.limit !== undefined) assertRowLimit('limit', filter.limit);
    if (this.storageCutOver(filter?.tenantId)) return this.storageRead(filter!.tenantId!, { kind: 'samples', filter: filter! });
    return listScopeStorageRows(doRedactionSql(this.sql), filter);
  }

  listScopeStorageAttempts(): ScopeStorageAttempt[] {
    return listScopeStorageAttemptRows(doRedactionSql(this.sql));
  }

  pruneScopeStorage(limit: number): number | Promise<number> {
    const now = Date.now();
    // The lake's verdict and the delete in one transaction, so nothing is queued between them.
    let pruned = this.ctx.storage.transactionSync(() => pruneDirectoryScopeStorageRows(doRedactionSql(this.sql), now, limit, this.hereOnly));
    const due = this.expiredElsewhere('storage', STORAGE_DAYS.map((table) => ({ table, where: 'day < ?', params: [storageRetentionHorizon(now)] })));
    if (due.length === 0) return pruned;
    return this.pruneElsewhere(due, (tenantId) => this.storageFirst(tenantId, { kind: 'prune', limit }), (gone) => {
      pruned += gone;
    }).then(() => pruned);
  }

  // -- the daily request rollup (#2501) — kernel `request-rollup.ts` -------------
  recordRequestDay(input: RequestDayReadInput): { recorded: number } {
    return { recorded: this.ctx.storage.transactionSync(() => recordRequestDayRows(doRedactionSql(this.sql), input)) };
  }

  listRequestDays(filter?: RequestDayFilter): RequestDay[] {
    return listRequestDayRows(doRedactionSql(this.sql), filter);
  }

  listRequestRollupDays(filter?: RequestRollupDayFilter): RequestRollupDay[] {
    return listRequestRollupDayRows(doRedactionSql(this.sql), filter);
  }

  listTenantRequestMeter(tenantId: TenantId, since: string, until: string, limit: number) {
    return readTenantRequestMeterRows(doRedactionSql(this.sql), tenantId, since, until, limit);
  }

  listRequestMeterDays(since: string, until: string) {
    return readRequestMeterDayRows(doRedactionSql(this.sql), since, until);
  }

  pruneRequestDays(limit: number, retentionMonths: number | null): number {
    return this.ctx.storage.transactionSync(() =>
      pruneRequestDayRows(doRedactionSql(this.sql), Date.now(), limit, retentionMonths),
    );
  }

  // -- the daily Cloudflare cost rollup (#3316) — kernel `cost-rollup.ts` -----------
  // Attributed through the directory inside the transaction that records the day.
  recordCostDay(input: CostDayReadInput): { recorded: number } {
    return {
      recorded: this.ctx.storage.transactionSync(() => {
        // A successful read replaces the rows its day holds: those an earlier pass's script count left.
        const replaces = !('error' in input) && this.sql.exec(`SELECT 1 FROM _substrat_cost_days WHERE day = ? LIMIT 1`, input.day).toArray().length > 0;
        const recorded = recordCostDayRows(doRedactionSql(this.sql), input);
        if (replaces) this.markReferenceReplaced('_substrat_cost_days');
        return recorded;
      }),
    };
  }

  recordCostContainers(input: CostContainersInput): CostContainersResult {
    return this.ctx.storage.transactionSync(() => recordCostContainerRows(doRedactionSql(this.sql), input));
  }

  listCostR2Due(window: { since: string; until: string }): string[] {
    return costR2DueRows(doRedactionSql(this.sql), window);
  }

  recordCostR2(input: CostR2Input): CostR2Result {
    return this.ctx.storage.transactionSync(() => recordCostR2Rows(doRedactionSql(this.sql), input));
  }

  listCostDays(filter?: CostDayFilter): CostDay[] {
    return listCostDayRows(doRedactionSql(this.sql), filter);
  }

  sumCostDays(filter: CostDayTotalsFilter): CostDayTotals {
    return sumCostDayRows(doRedactionSql(this.sql), filter);
  }

  listCostRollupDays(filter?: CostRollupDayFilter): RequestRollupDay[] {
    return listCostRollupDayRows(doRedactionSql(this.sql), filter);
  }

  pruneCostDays(limit: number, retentionMonths: number | null): number {
    return this.ctx.storage.transactionSync(() => pruneCostDayRows(doRedactionSql(this.sql), Date.now(), limit, retentionMonths));
  }

  listScopeObjectsDue(input: { limit: number; retryMs: number }): ScopeObjectTarget[] {
    return scopeObjectsDueRows(doRedactionSql(this.sql), { nowMs: Date.now(), ...input });
  }

  recordScopeObject(input: ScopeObjectReadInput): void | Promise<void> {
    // The cost days the id attributes are this directory's, and ride the object's write.
    if (this.storageCutOver(input.tenantId)) {
      return this.storageFirst(input.tenantId, { kind: 'objectId', input }, [{ kind: 'scopeObjectRecorded', input }]).then(() => undefined);
    }
    this.ctx.storage.transactionSync(() => recordScopeObjectRow(doRedactionSql(this.sql), input));
  }

  // -- the daily meter snapshot (#2501) — kernel `meter-days.ts` -------------------
  // One transaction: the snapshot's reads and its rows are one instant of the directory.
  //
  // K-68 step 3e, the twentieth family (`directory-tenant-meter-days.ts`): a cut-over tenant's readings are
  // taken, listed and pruned in its own object, from the rows it holds. The pass takes the day here over
  // every other tenant, then asks each cut-over tenant's object for its row. The fleet's list and the dual
  // run's comparison read this directory's copy.

  /** Whether the tenant's meter readings are its object's. */
  private meterDaysCutOver(tenantId: string | undefined): tenantId is string {
    return tenantId !== undefined && (this.directoryCutover?.cutOverFor(tenantId, METER_DAYS) ?? false);
  }

  private meterDayFirst<T extends MeterDayOpResult['meterDay']>(tenantId: string, op: MeterDayOp): Promise<T> {
    return this.directoryCutover!.tupleWrite<MeterDayOpResult>(tenantId, { kind: 'meterDay', op }).then((r) => r.meterDay as T);
  }

  recordMeterDay(input: MeterDayTakeInput): MeterDayTakeResult | Promise<MeterDayTakeResult> {
    const elsewhere = this.directoryCutover && !('error' in input) ? cutOverTenantsSql(METER_DAYS) : undefined;
    const taken = this.ctx.storage.transactionSync(() => recordMeterDayRows(doRedactionSql(this.sql), input, elsewhere));
    if ('error' in input) return taken;
    // Asked on every pass of the day, not only the one that took it: an object that did not answer is
    // asked again, and one that already holds its row writes nothing. With no cut-over built too, since
    // a tenant cut back after the day was taken may still be owed its row.
    const due = this.meterDayDueElsewhere(taken.day);
    if (due.length === 0) return taken;
    return this.recordMeterDayElsewhere(due, input.at).then((recorded) => ({ ...taken, tenants: taken.tenants + recorded }));
  }

  /** Where the pass's last page of cut-over tenants owed a row ended. In memory: a reset starts it over. */
  private meterDayDueAfter = '';

  /**
   * The tenants whose row of `day` was left to their objects, that are not reaped and have no row of it
   * here: those cut over, and those cut back since the day was taken. At most `PRUNE_TENANTS` a pass, from where the last page ended and wrapping: one whose object keeps failing, or whose row is
   * written but not yet drained here, does not hold the page.
   */
  private meterDayDueElsewhere(day: string): string[] {
    const left = [
      this.directoryCutover ? cutOverTenantsSql(METER_DAYS) : null,
      cutBackTenantsSql(this.sql, METER_DAYS, '(SELECT taken_at FROM _substrat_meter_day_takes WHERE day = ?1)'),
    ].filter((s) => s !== null);
    if (left.length === 0) return [];
    const page = (after: string, limit: number): string[] => (this.sql.exec(
      `SELECT t.tenant_id FROM tenants t
        WHERE t.status <> 'reaped' AND t.tenant_id IN (${left.join(' UNION ')}) AND t.tenant_id > ?2
          AND NOT EXISTS (SELECT 1 FROM ${METER_DAYS} d WHERE d.day = ?1 AND d.tenant_id = t.tenant_id)
        ORDER BY t.tenant_id LIMIT ${limit}`,
      day,
      after,
    ).toArray() as { tenant_id: string }[]).map((r) => r.tenant_id);
    const after = this.meterDayDueAfter;
    const tenants = page(after, PRUNE_TENANTS);
    if (tenants.length < PRUNE_TENANTS && after !== '') tenants.push(...page('', PRUNE_TENANTS - tenants.length).filter((t) => t <= after));
    this.meterDayDueAfter = tenants.at(-1) ?? '';
    return tenants;
  }

  /** Each tenant's row of the pass's day, in its object, or here once cut back. One that fails is asked again by the next pass. */
  private async recordMeterDayElsewhere(tenants: readonly string[], at: string): Promise<number> {
    let recorded = 0;
    for (const tenantId of tenants) {
      const input = { tenantId: tenantId as TenantId, at };
      try {
        // Asked again for each: a tenant cut back, between passes or while an earlier one was awaited, is
        // read and written here.
        if (!this.meterDaysCutOver(tenantId)) {
          if (this.ctx.storage.transactionSync(() => recordPassMeterDayRow(doRedactionSql(this.sql), input)).recorded) recorded++;
          continue;
        }
        if ((await this.meterDayFirst<WokenMeterDayResult>(tenantId, { kind: 'pass', at })).recorded) recorded++;
      } catch (err) {
        console.error(`meter days: ${tenantId}'s reading was not taken; the next pass asks again`, err);
      }
    }
    return recorded;
  }

  listMeterDays(filter?: MeterDayFilter): MeterDay[] | Promise<MeterDay[]> {
    if (this.meterDaysCutOver(filter?.tenantId)) {
      if (filter!.limit !== undefined) assertRowLimit('limit', filter!.limit); // refused here, with its code
      return this.directoryCutover!.tupleRead<MeterDay[]>(filter!.tenantId!, { kind: 'meterDayRead', q: { kind: 'list', filter: filter! } });
    }
    return listMeterDayRows(doRedactionSql(this.sql), filter);
  }

  listMeterDayTakes(filter?: MeterDayTakeFilter): MeterDayTake[] {
    return listMeterDayTakeRows(doRedactionSql(this.sql), filter);
  }

  pruneMeterDays(limit: number, retentionMonths: number | null): number | Promise<number> {
    const now = Date.now();
    let pruned = this.ctx.storage.transactionSync(() =>
      pruneMeterDayRows(doRedactionSql(this.sql), now, limit, retentionMonths, this.hereOnly),
    );
    const horizon = billingRollupHorizon(now, retentionMonths);
    if (horizon === null) return pruned;
    const due = this.expiredElsewhere('meterDays', [METER_DAYS, '_substrat_meter_days_woken'].map((table) => ({ table, where: 'day < ?', params: [horizon] })));
    if (due.length === 0) return pruned;
    return this.pruneElsewhere(due, (tenantId) => this.meterDayFirst<number>(tenantId, { kind: 'prune', limit, months: retentionMonths }), (gone) => {
      pruned += gone;
    }).then(() => pruned);
  }

  // K-69 dual run (owner decision 2026-12-21): one tenant's reading on its due-work object's first wake
  // of a day, read from this directory as the pass's snapshot is, so the two compare like for like. A
  // cut-over tenant's is read and written in its object, as its row of the pass's is.
  recordWokenMeterDay(input: { tenantId: TenantId; at: string }): WokenMeterDayResult | Promise<WokenMeterDayResult> {
    if (this.meterDaysCutOver(input.tenantId)) return this.meterDayFirst<WokenMeterDayResult>(input.tenantId, { kind: 'woken', at: input.at });
    return this.ctx.storage.transactionSync(() => recordWokenMeterDayRows(doRedactionSql(this.sql), input));
  }

  // K-69 (owner decision 2026-12-21): one tenant's storage samples past retention, from its alarm, once
  // its reading of the day is committed and the lake holds them. A cut-over tenant's are its object's
  // first, where nothing is captured, so they stay the pass's.
  pruneTenantScopeStorage(input: { tenantId: TenantId; at: string; limit: number }): TenantStoragePruneResult {
    if (this.storageCutOver(input.tenantId)) return { pruned: 0, refused: 'cut-over' };
    return this.ctx.storage.transactionSync(() => pruneTenantScopeStorageRows(doRedactionSql(this.sql), input));
  }

  compareMeterDays(window: { since: string; until: string }): MeterDayComparisonReading {
    return compareMeterDayRows(doRedactionSql(this.sql), window);
  }

  // -- the daily stale-scopes report (#3313) — kernel `stale-scopes.ts` ------------
  // One transaction: the report's reads and its rows are one instant of the directory.
  recordStaleScopes(input: StaleScopeTakeInput): StaleScopeTakeResult {
    return this.ctx.storage.transactionSync(() => recordStaleScopeRows(doRedactionSql(this.sql), input));
  }

  listStaleScopes(filter?: StaleScopeFilter): StaleScope[] {
    return listStaleScopeRows(doRedactionSql(this.sql), filter);
  }

  listStaleScopeTakes(filter?: StaleScopeTakeFilter): StaleScopeTake[] {
    return listStaleScopeTakeRows(doRedactionSql(this.sql), filter);
  }

  // -- identity pools (K-23) --------------------------------------------------

  readPool(provider: string): { provider: string; topology: string; tenant_id: string | null } | undefined {
    return this.sql
      .exec('SELECT provider, topology, tenant_id FROM _substrat_identity_pools WHERE provider = ?', provider)
      .toArray()[0] as unknown as
      | { provider: string; topology: string; tenant_id: string | null }
      | undefined;
  }

  /** Returns false when an identical registration already exists; throws on a conflicting one. */
  registerIdentityPool(
    provider: string,
    topology: string,
    tenantId: string | null,
    createdAt: string,
    audit?: AdminEntryInput,
  ): boolean {
    return this.writeAndAudit(() => {
    const existing = this.readPool(provider);
    if (existing) {
      if (existing.topology === topology && existing.tenant_id === tenantId) return false;
      throw substratError('conflict',
        `identity pool '${provider}' is already registered as ${existing.topology}` +
          `${existing.tenant_id ? ` for tenant ${existing.tenant_id}` : ''}`,
      );
    }
    this.sql.exec(
      'INSERT INTO _substrat_identity_pools (provider, topology, tenant_id, created_at) VALUES (?, ?, ?, ?)',
      provider,
      topology,
      tenantId,
      createdAt,
    );
    return true;
    }, audit);
  }

  identityTenants(provider: string, externalId: string): string[] {
    return (
      this.sql
        .exec(
          'SELECT tenant_id FROM _substrat_identities WHERE provider = ? AND external_id = ? ORDER BY tenant_id',
          provider,
          externalId,
        )
        .toArray() as unknown as { tenant_id: string }[]
    ).map((r) => r.tenant_id);
  }

  /**
   * The builder's listIdentityTenants + getTenant reads, including their access rows.
   * The cross-tenant link index stays here after cutover, but the tenant row may move.
   * Bound both the index scan per page and the reply. A single oversized tenant uses
   * the original getTenant RPC (and its access record) at the host.
   */
  async identityTenantPage(
    provider: string,
    externalId: string,
    cursor: string | null,
    access: { actor: string; onBehalfOf: OnBehalfOf | null },
  ): Promise<{ topology: string | null; tenants: Tenant[]; next: string | null; oversized?: string }> {
    const topology = this.readPool(provider)?.topology ?? null;
    if (topology !== 'central') return { topology, tenants: [], next: null };
    const limit = 16;
    const ids = this.sql.exec(
      `SELECT tenant_id FROM _substrat_identities
        WHERE provider = ? AND external_id = ? AND tenant_id > ?
        ORDER BY tenant_id LIMIT ?`,
      provider, externalId, cursor ?? '', limit + 1,
    ).toArray().map(row => String(row.tenant_id));
    const more = ids.length > limit;
    if (more) ids.pop();
    const next = more ? ids[limit - 1]! : null;
    if (cursor === null) {
      // Preserve the list audit even if a subsequent tenant read fails. Only an
      // overflowing first page needs a count, and only for the remaining range.
      const remaining = next === null ? 0 : Number(this.sql.exec(
        `SELECT count(*) AS n FROM _substrat_identities
          WHERE provider = ? AND external_id = ? AND tenant_id > ?`,
        provider, externalId, next,
      ).one().n);
      this.recordAccess({
        ...access, id: ulid(), at: new Date().toISOString(), method: 'listIdentityTenants',
        tenantId: null, scopeId: null, params: JSON.stringify({ provider }).slice(0, 500), resultCount: ids.length + remaining,
      });
    }
    const tenants: Tenant[] = [];
    if (!ids.length) return { topology, tenants, next: null };
    // Join only the bounded keys, preserving missing rows for their zero-result access records.
    const rows = this.sql.exec(
      `SELECT page.value AS tenant_id, t.slug, t.name, t.status, t.created_at, t.deleting_at, t.provisioned_by_tenant
         FROM json_each(?) page LEFT JOIN tenants t ON t.tenant_id = page.value ORDER BY page.key`,
      JSON.stringify(ids),
    );
    // The envelope and two fixed-length tenant IDs take less than 256 bytes.
    let remaining = 1024 * 1024 - 256;
    for (const row of rows) {
      const id = String(row.tenant_id);
      const tenant = this.tenantRowCutOver(id)
        ? await this.getTenant(id)
        : row.slug == null ? undefined : this.mapTenant(row as unknown as TenantRow);
      if (tenant) {
        const size = new TextEncoder().encode(JSON.stringify(tenant)).length + 1;
        if (size > remaining) return { topology, tenants, oversized: id, next: id };
        remaining -= size;
        tenants.push(tenant);
      }
      this.recordAccess({
        ...access, id: ulid(), at: new Date().toISOString(), method: 'getTenant',
        tenantId: id, scopeId: null, params: null, resultCount: tenant ? 1 : 0,
      });
    }
    return { topology, tenants, next };
  }

  /**
   * `identityTenants`, with each tenant row, the login's principal in it and the link's
   * scope attached — AND the K-24 access row for the read, all in this one call. The
   * point is the round trip: every piece here is a read the host could already make,
   * but from a Worker each is its own RPC, and a caller resolving a login across N
   * tenants was paying 2N+ of them per request. The pool's topology rides back so the
   * host refuses a non-central pool without a `readPool` hop of its own; nothing is
   * read or logged for one (`memberships` is empty), matching `listIdentityTenants`,
   * which throws before it records.
   */
  identityMemberships(
    provider: string,
    externalId: string,
    access: { id: string; actor: string; onBehalfOf: OnBehalfOf | null; at: string; publish?: boolean; linkScope?: boolean },
  ): {
    topology: string | null;
    memberships: {
      tenant: Tenant;
      principal: string;
      scope: { id: string; vertical: string | null; status: string } | null;
      /** Only when `access.linkScope` asks (#1343 phase 6): the scope the link names, row or not. */
      linkScopeId?: string | null;
    }[];
  } {
    // One read, shared with the read model's login entry (K-68), so KV and this answer cannot differ.
    const { topology, memberships } = readIdentityMemberships(this.sql, provider, externalId, { linkScope: access.linkScope === true });
    if (topology !== 'central') return { topology, memberships: [] };
    this.recordAccess({
      id: access.id,
      actor: access.actor,
      method: 'listIdentityMemberships',
      tenantId: null,
      scopeId: null,
      params: JSON.stringify({ provider }),
      resultCount: memberships.length,
      onBehalfOf: access.onBehalfOf,
      at: access.at,
    });
    // K-68: a caller that reads this login's teams from KV next time asks for them to be published.
    // Optional, as `readRoute`'s: a fill that cannot be queued must not fail a read that succeeded,
    // and the next read asks again.
    if (access.publish === true) {
      try {
        this.routePublisher?.requestLoginPublish(provider, externalId);
      } catch (err) {
        console.error('route read model: could not queue a login for publishing', err);
      }
    }
    return { topology, memberships };
  }

  // -- identities (D-16; control-plane.md §6) ---------------------------------

  /**
   * Bind an identity within a tenant. Returns false when the key already maps to the
   * SAME principal (idempotent, unaudited); throws when it maps to a DIFFERENT one.
   *
   * Read before write: `INSERT OR IGNORE` alone cannot tell those two apart, and
   * silently ignoring a genuine collision resolves one person as another.
   */
  // -- the integrations hub (#101) -------------------------------------------
  //
  // The DO owns the rows; the coordinator owns the SecretBox, so ciphertext
  // arrives already sealed and leaves still sealed. This DO has never seen a
  // plaintext credential and cannot.

  // K-68 step 3e (the seventh family): a tenant whose flip froze a connection's record, sealed
  // credential, sealing keys and connector state in reads them from, and writes them first in, its own
  // object, with the same units (`directory-tenant-connections.ts`). They are addressed by connection id,
  // so the dispatch first routes the id to its tenant (`connectionTenantIn`). A connection's grants are the
  // eighth family (`grantsCutOver`), keyed by (connection, permission, target) in both stores. For a tenant
  // flipped before it they stay here: a revocation's cascade to them rides the object's write
  // (`CarriedWrite`'s `connectionRevoked`).

  /** Whether the tenant's connections are read from, and first written to, its own object (the seventh family). */
  private connectionsCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, CONNECTIONS) ?? false;
  }

  /**
   * Whether the tenant's connection grants are its object's (the eighth family). A flip freezes every
   * family of its build, so a tenant with its grants in has its connections and tuples in too.
   */
  private grantsCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, CONNECTION_GRANTS) ?? false;
  }

  /**
   * The cut-over tenant connection `id` is routed to, or null when its tenant's connections are read here.
   *
   * K-68: a caller that names the connection's tenant (`named`) is held to it. A connection's tenant never
   * changes, so a name that disagrees with the directory's copy is a caller's bug and is refused before
   * anything is read or written, whichever store holds the connection. That is what lets 3f route by the
   * name and drop the lookup: until then the name is checked, and a call that names none is logged once
   * per method in this instance, so the callers left to convert can be found.
   */
  private connectionCutOverTenant(id: string, named?: string, method?: string): string | null {
    if (named !== undefined) {
      const held = this.sql.exec<{ tenant_id: string }>('SELECT tenant_id FROM _substrat_connections WHERE id = ?', id).toArray()[0]?.tenant_id
        ?? (this.directoryCutover ? connectionTenantIn(this.sql, id) : null);
      if (held !== null && held !== named) throw new Error(`connection ${id} does not belong to tenant ${named}`);
    } else if (method !== undefined && !this.unnamedConnectionCalls.has(method)) {
      this.unnamedConnectionCalls.add(method);
      console.warn(JSON.stringify({ msg: 'directory: a connection call named no tenant', method }));
    }
    if (!this.directoryCutover) return null;
    // K-68 step 3f: a call naming a tenant whose connections are its object's is routed by the name. The
    // object answers only for a connection of its own tenant, so nothing here needs this copy's row of it.
    if (named !== undefined && this.connectionsCutOver(named)) return named;
    const tenantId = connectionTenantIn(this.sql, id);
    return tenantId !== null && this.connectionsCutOver(tenantId) ? tenantId : null;
  }

  /** The connection methods that were called naming no tenant in this instance (`connectionCutOverTenant`). */
  private readonly unnamedConnectionCalls = new Set<string>();

  /** A cut-over unit's answer, or a throw when the object predates this family (it wrote nothing). */
  private connectionFirst(tenantId: string, op: ConnectionOp, carried?: CarriedWrite[]): Promise<ConnectionOpResult['connection']> {
    return this.directoryCutover!.tupleWrite<TupleOpResult>(tenantId, { kind: 'connection', op }, carried).then((r) => {
      if (!r || !('connection' in r)) throw new Error(`tenant object did not run ${op.kind} for ${tenantId}: it predates the connection cut-over`);
      return (r as ConnectionOpResult).connection;
    });
  }

  /** A cut-over tenant's connection read, answered by its object. */
  private connectionRead<R>(tenantId: string, q: ConnectionRead): Promise<R> {
    return this.directoryCutover!.tupleRead<R>(tenantId, { kind: 'connectionRead', q });
  }

  insertConnection(row: ConnectionInsert, audit?: AdminEntryInput): void | Promise<void> {
    if (this.connectionsCutOver(row.tenantId)) return this.insertConnectionFirst(row, audit);
    this.writeAndAudit(() => {
      const out = insertConnectionIn({ sql: this.sql }, row);
      if (out.refused !== undefined) throw new Error(out.refused);
      return true;
    }, audit);
  }

  /**
   * A cut-over tenant's new connection: its id routed to the tenant first (so a call naming it finds the
   * object while the fallback is owed), then created there. A refusal (a live one already holds the
   * account) is thrown as the directory throws it, and removes the route if this call recorded it: a
   * retry of a creation the object committed is refused by that same row, which the route still names.
   */
  private async insertConnectionFirst(row: ConnectionInsert, audit?: AdminEntryInput): Promise<void> {
    const routed = routeConnectionIn(this.sql, row.id, row.tenantId, new Date().toISOString());
    const answer = await this.connectionFirst(row.tenantId, { kind: 'insertConnection', row, audit: (audit ?? null) as unknown as ConnectionAdminEntry | null });
    if ('refused' in answer) {
      if (routed) unrouteConnectionIn(this.sql, row.id);
      throw new Error(answer.refused);
    }
  }

  /** This connection's key rows — every one, current and retired (#687). */
  readConnectionKeys(connectionId: string, tenantId?: string): ConnectionKeyRow[] | Promise<ConnectionKeyRow[]> {
    const cut = this.connectionCutOverTenant(connectionId, tenantId, 'readConnectionKeys');
    if (cut !== null) return this.connectionRead<ConnectionKeyRow[]>(cut, { kind: 'connectionKeys', id: connectionId });
    return readConnectionKeysIn(this.sql, connectionId);
  }

  /**
   * Insert a minted keypair, returning the CURRENT key after the write (#687).
   *
   * Returns rather than voids because minting races: two provisions of the same
   * tenant can ask at once, and the loser must adopt the winner's key — a second
   * current key would orphan whatever the first already sealed. `OR IGNORE`
   * against the partial-unique index makes losing silent, and the re-read makes
   * it correct.
   */
  insertConnectionKey(row: ConnectionKeyInsert, tenantId?: string): { key_id: string; public_key: string } | undefined | Promise<{ key_id: string; public_key: string } | undefined> {
    const cut = this.connectionCutOverTenant(row.connectionId, tenantId, 'insertConnectionKey');
    if (cut !== null) {
      return this.connectionFirst(cut, { kind: 'insertConnectionKey', row }).then((r) => {
        if (!('key' in r)) throw new Error(`tenant object answered insertConnectionKey with ${JSON.stringify(r)}`);
        return r.key ?? undefined;
      });
    }
    return insertConnectionKeyIn({ sql: this.sql }, row);
  }

  /**
   * One tenant's connections are its object's once cut over; the fleet's (no tenant named, the sweep)
   * are read here, the fallback, behind the object only by a write still owed.
   */
  listConnections(filter: ConnectionFilter): ConnectionDoRow[] | Promise<ConnectionDoRow[]> {
    if (filter.tenantId && this.connectionsCutOver(filter.tenantId)) {
      return this.connectionRead<ConnectionDoRow[]>(filter.tenantId, { kind: 'connections', filter });
    }
    return listConnectionsIn(this.sql, filter);
  }

  /**
   * K-68: the tenant a provider's callback (a connection id) or a delivered mail (its address's minted
   * tag) is for (`HostAdmin.connectionTenant`). Each tenant's object claims both in the registry
   * (`directory-mirror-claims.ts`), so the lookup needs no copy of any tenant's connections once 3f
   * drops this directory's. `DIRECTORY_CONNECTION_LOOKUP` says who answers: unset or `off`, this copy;
   * `compare`, this copy, with a line where the registry says otherwise; `registry`, the registry, and
   * this copy where it has no claim or cannot be asked, since a message turned away is lost.
   */
  async connectionTenant(by: ConnectionNamedBy): Promise<string | null> {
    const here = () =>
      'connectionId' in by
        ? this.directoryCutover ? connectionTenantIn(this.sql, by.connectionId) : (readConnectionIn(this.sql, by.connectionId)?.tenant_id ?? null)
        : mailAddressTenantIn(this.sql, by.mailAddress);
    const lookup = Reflect.get(this.env as object, 'DIRECTORY_CONNECTION_LOOKUP') as string | undefined;
    const registry = lookup === 'compare' || lookup === 'registry' ? durableRegistryReads(this.env) : null;
    if (!registry) return here();
    let claimed: string | null;
    try {
      claimed = await registry.connectionTenant(by);
    } catch (err) {
      console.error('directory: the registry could not be asked for a connection’s tenant', err);
      return here();
    }
    if (lookup === 'registry' && claimed !== null) return claimed;
    const held = here();
    if (held !== claimed) {
      // Neither the id nor the tag: a tag is an address somebody can write to.
      console.warn(JSON.stringify({ msg: 'directory: the registry and the directory name different tenants for a connection', by: Object.keys(by)[0], directory: held, registry: claimed }));
    }
    return held;
  }

  readConnection(id: string, tenantId?: string): ConnectionDoRow | undefined | Promise<ConnectionDoRow | undefined> {
    const cut = this.connectionCutOverTenant(id, tenantId, 'readConnection');
    if (cut !== null) return this.connectionRead<ConnectionDoRow | null>(cut, { kind: 'connection', id }).then((r) => r ?? undefined);
    return readConnectionIn(this.sql, id);
  }

  /** The live connection for a triple (narrowed to one account when given), plus its sealed blob — the connector read. */
  readLiveConnection(
    tenantId: string,
    vertical: string,
    provider: string,
    externalAccountRef?: string,
    ownerScopeId?: string,
  ): LiveConnectionRow | undefined | Promise<LiveConnectionRow | undefined> {
    const read = (): LiveConnectionRow | undefined | Promise<LiveConnectionRow | undefined> => {
      if (this.connectionsCutOver(tenantId)) {
        return this.connectionRead<LiveConnectionRow | null>(tenantId, {
          kind: 'liveConnection', vertical, provider,
          ...(externalAccountRef === undefined ? {} : { externalAccountRef }),
          ...(ownerScopeId === undefined ? {} : { ownerScopeId }),
        }).then((r) => r ?? undefined);
      }
      return readLiveConnectionIn(this.sql, tenantId, vertical, provider, externalAccountRef, ownerScopeId);
    };
    // A team that is not active opens no connection: a suspended one's are kept for its return. Its status
    // is its object's where the row is cut over (K-68), this copy's otherwise.
    const notActive = (status: string | undefined) => status !== undefined && status !== 'active';
    if (this.tenantRowCutOver(tenantId)) {
      return this.tenantRowRead(tenantId).then((row) => (notActive(row?.status) ? undefined : read()));
    }
    const status = (this.sql.exec('SELECT status FROM tenants WHERE tenant_id = ?', tenantId).toArray()[0] as { status: string } | undefined)?.status;
    return notActive(status) ? undefined : read();
  }

  updateConnectionSecret(
    id: string,
    keyId: string,
    ciphertext: string,
    expiresAt: string | null,
    at: string,
    audit?: AdminEntryInput,
  ): void | Promise<void> {
    const cut = this.connectionCutOverTenant(id, audit?.tenantId ?? undefined, 'updateConnectionSecret');
    if (cut !== null) {
      return this.connectionFirst(cut, {
        kind: 'updateConnectionSecret', id, keyId, ciphertext, expiresAt, at, audit: (audit ?? null) as unknown as ConnectionAdminEntry | null,
      }).then(() => undefined);
    }
    this.writeAndAudit(() => {
      updateConnectionSecretIn({ sql: this.sql }, id, keyId, ciphertext, expiresAt, at);
      return true;
    }, audit);
  }

  /**
   * #2614 (outside-connectors.md §3, Q2): a connection's move to a release, when it is live and still
   * holds `from`. False writes nothing, the admin row included. A cut-over tenant's moves in its object.
   */
  selectConnectorReleaseAndAudit(id: string, from: string | null, to: string, audit: AdminEntryInput): boolean | Promise<boolean> {
    const cut = this.connectionCutOverTenant(id, audit.tenantId ?? undefined, 'selectConnectorReleaseAndAudit');
    if (cut !== null) {
      return this.connectionFirst(cut, { kind: 'selectConnectorRelease', id, from, to, audit: audit as unknown as ConnectionAdminEntry })
        .then((r) => 'changed' in r && r.changed);
    }
    return this.writeAndAudit(() => selectConnectorReleaseIn({ sql: this.sql }, id, from, to), audit);
  }

  /**
   * A normal revoke of an outside release (§3): its row, only while no live connection holds the digest,
   * judged and written in one unit. Answers the holders, at most `max`; none is a written revoke. For a
   * cut-over tenant this reads the directory's copy of its connections, behind by at most a write still
   * owed: a selection that slips past it is refused at every use, since the digest has no live approval.
   */
  revokeOutsideReleaseUnlessSelected(provider: string, digest: string, max: number, audit: AdminEntryInput): { connections: string[]; deliveries: string[] } {
    let holders: { connections: string[]; deliveries: string[] } = { connections: [], deliveries: [] };
    this.writeAndAudit(() => {
      const held = outsideReleaseHoldersIn(this.kernelSql, provider, digest, max, Date.now());
      holders = { connections: [...held.connections], deliveries: [...held.deliveries] };
      return holders.connections.length === 0 && holders.deliveries.length === 0;
    }, audit);
    return holders;
  }

  /**
   * #2614 (outside-connectors.md §3): a start of a call into an outside release, the provider's shared
   * hold. Its statements run in one turn with no await between them, so they commit together. Fleet
   * machinery, unaudited, as the drain is.
   */
  beginOutsideConnectorStart(ask: OutsideConnectorStartAsk): OutsideConnectorStart {
    return beginOutsideConnectorStartIn(this.kernelSql, ask, { nowMs: Date.now(), startId: ulid() });
  }

  /** #2614: a start's call returned. */
  endOutsideConnectorStart(startId: string): void {
    endOutsideConnectorStartIn(this.kernelSql, startId);
  }

  /** #2614: a delivery settled, and the release it was stamped with is no longer held by it. */
  settleOutsideConnectorDelivery(key: string): void {
    settleOutsideConnectorDeliveryIn(this.kernelSql, key);
  }

  /** #2614: what a written revoke waits for, the latest lease end of the release's starts in flight. */
  outsideConnectorStartsPending(provider: string, digest: string): string | null {
    return outsideConnectorStartsPendingIn(this.kernelSql, provider, digest, Date.now());
  }

  /**
   * Tombstone the connection and DELETE the sealed blob.
   *
   * The row is evidence that a grant existed (K-21); the usable credential would
   * only be a liability. Returns false when already revoked, so the caller can
   * skip an audit row for a no-op. A cut-over tenant's is revoked first in its object, and its grant
   * records (this directory's) tombstone with the fallback.
   */
  revokeConnection(id: string, at: string, audit?: AdminEntryInput): boolean | Promise<boolean> {
    const cut = this.connectionCutOverTenant(id, audit?.tenantId ?? undefined, 'revokeConnection');
    if (cut !== null) {
      const auditRow = (audit ?? null) as unknown as ConnectionAdminEntry | null;
      // The eighth family: the grant records tombstone with it in the object; before it, here, carried.
      const unit = this.grantsCutOver(cut)
        ? this.connectionFirst(cut, { kind: 'revokeConnectionWithGrants', id, at, audit: auditRow })
        : this.connectionFirst(cut, { kind: 'revokeConnection', id, at, audit: auditRow }, [{ kind: 'connectionRevoked', connectionId: id, at }]);
      return unit.then((r) => {
        if ('missing' in r) throw new Error(r.missing);
        return 'changed' in r && r.changed;
      });
    }
    return this.writeAndAudit(() => revokeConnectionIn({ sql: this.sql }, id, at, true), audit);
  }

  // -- a vertical's mailed connect links (connections.md §3.5.4) ------------------
  // The kernel's statements (`connect-links.ts`), shared with the pure adapter, run through the units
  // in `directory-tenant-connect-links.ts`. Each runs inside this single-threaded object with no await
  // between its read and its write, which is what makes consume's single-use hold across racing
  // callbacks here; the UPDATE's own WHERE holds it again regardless. `now` is the coordinator's. A
  // move and the audit row it hands back commit in one unit: `audit` is the row the host minted
  // (actor, attribution), completed from what the move changed.
  //
  // K-68 step 3e (the sixth family): a tenant whose flip froze its connect links in reads them from,
  // and mints, revokes, spends and restores them first in, its own object, with the same units. Each
  // unit is one synchronous transaction there too, so single-use holds in the object as it does here.

  /** Whether the tenant's connect links are read from, and first written to, its own object (the sixth family). */
  private connectLinksCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, CONNECT_LINKS) ?? false;
  }

  /** A cut-over unit's answer, or a throw when the object predates this family (it wrote nothing). */
  private connectLinkFirst<R>(tenantId: string, op: TupleOp, pick: (r: TupleOpResult) => R | typeof NOT_ANSWERED): Promise<R> {
    return this.directoryCutover!.tupleWrite<TupleOpResult>(tenantId, op).then((r) => {
      const answer = r ? pick(r) : NOT_ANSWERED;
      if (answer === NOT_ANSWERED) throw new Error(`tenant object did not run ${op.kind} for ${tenantId}: it predates the connect-link cut-over`);
      return answer;
    });
  }

  insertConnectLink(row: ConnectLinkMint, audit: AdminEntryInput): ConnectLink | Promise<ConnectLink> {
    if (this.connectLinksCutOver(row.tenantId)) {
      return this.connectLinkFirst(row.tenantId, { kind: 'mintConnectLink', row, audit: audit as unknown as TupleAdminEntry }, (r) =>
        'connectLink' in r && r.connectLink ? r.connectLink : NOT_ANSWERED,
      );
    }
    return this.auditedConnectLink((store) => mintConnectLinkIn(store, row, audit as unknown as ConnectLinkAdminEntry));
  }

  readConnectLink(key: ConnectLinkKeyRow): ConnectLink | undefined | Promise<ConnectLink | undefined> {
    if (this.connectLinksCutOver(key.tenantId)) {
      return this.directoryCutover!.tupleRead<ConnectLink | null>(key.tenantId, { kind: 'connectLink', key }).then((r) => r ?? undefined);
    }
    return readConnectLinkIn(this.sql, key);
  }

  listConnectLinks(filter: ConnectLinkFilter, now: string): ConnectLink[] | Promise<ConnectLink[]> {
    if (this.connectLinksCutOver(filter.tenantId)) {
      return this.directoryCutover!.tupleRead<ConnectLink[]>(filter.tenantId, { kind: 'connectLinks', filter, now });
    }
    return listConnectLinksIn(this.sql, filter, now);
  }

  revokeConnectLink(
    key: ConnectLinkKeyRow,
    audit: AdminEntryInput,
  ): { link: ConnectLink; changed: boolean } | undefined | Promise<{ link: ConnectLink; changed: boolean } | undefined> {
    if (this.connectLinksCutOver(key.tenantId)) {
      return this.connectLinkFirst(key.tenantId, { kind: 'revokeConnectLink', key, audit: audit as unknown as TupleAdminEntry }, (r) =>
        'connectLinkMove' in r ? (r.connectLinkMove ?? undefined) : NOT_ANSWERED,
      );
    }
    return this.auditedConnectLink((store) => revokeConnectLinkIn(store, key, audit as unknown as ConnectLinkAdminEntry));
  }

  consumeConnectLink(input: ConnectLinkConsumeInput, now: string, audit: AdminEntryInput): ConnectLinkConsume | Promise<ConnectLinkConsume> {
    if (this.connectLinksCutOver(input.tenantId)) {
      return this.connectLinkFirst(input.tenantId, { kind: 'consumeConnectLink', input, now, audit: audit as unknown as TupleAdminEntry }, (r) =>
        'consumed' in r ? r.consumed : NOT_ANSWERED,
      );
    }
    return this.auditedConnectLink((store) => consumeConnectLinkIn(store, input, now, audit as unknown as ConnectLinkAdminEntry));
  }

  restoreConnectLink(key: ConnectLinkKeyRow, now: string, audit: AdminEntryInput): ConnectLink | undefined | Promise<ConnectLink | undefined> {
    if (this.connectLinksCutOver(key.tenantId)) {
      return this.connectLinkFirst(key.tenantId, { kind: 'restoreConnectLink', key, now, audit: audit as unknown as TupleAdminEntry }, (r) =>
        'connectLink' in r ? (r.connectLink ?? undefined) : NOT_ANSWERED,
      );
    }
    return this.auditedConnectLink((store) => restoreConnectLinkIn(store, key, now, audit as unknown as ConnectLinkAdminEntry));
  }

  /** This directory as a connect-link store, in one transaction with the move's admin row. */
  private auditedConnectLink<R>(run: (store: ConnectLinkStore) => R): R {
    return this.ctx.storage.transactionSync(() =>
      run({ sql: this.sql, admin: (entry) => this.recordAdmin(entry as unknown as AdminEntryInput) }),
    );
  }

  /**
   * Record a connection grant directory-side (#592) — written by `grantToConnection`
   * alongside the enforcement tuple, upserting in place on re-grant (the unique
   * (connection, permission, target) index). This row is what provision/reconcile
   * gather FROM; the tuple stays the only thing the permission checker reads.
   */
  recordConnectionGrant(row: {
    connectionId: string;
    tenantId: string;
    vertical: string;
    permission: string;
    scopeId: string | null;
    entity?: string | null;
    expiresAt: string | null;
    grantedBy: string;
    grantedAt: string;
  }): void {
    recordConnectionGrantIn({ sql: this.sql }, row);
  }

  /**
   * #2526: `grantToConnection`'s directory half as one unit — the connection (live, in the grant's
   * tenant) and, at a scope node, the scope (in that tenant, running the connection's vertical)
   * judged as they stand now, the record (`recordConnectionGrant`), the tenant tuple at the tenant
   * node, and the admin row, whose vertical and provider are the connection's as read here. A
   * scope node's tuple is delivered by the coordinator after this commits; the record is what a
   * reconcile re-seats it from when that delivery fails. Answers the connection's vertical.
   */
  grantConnectionInDirectory(
    row: ConnectionGrantInput,
    audit: AdminEntryInput,
  ): { vertical: string } | Promise<{ vertical: string }> {
    if (this.grantsCutOver(row.tenantId)) {
      // #4857: a key on one entity is recorded in its own table, which moves with the grants. A tenant whose
      // flip froze the list before that table existed holds no copy of it in its object: refused there,
      // before anything is written, rather than recorded in a store a flip off would not drain back.
      if (row.entity && !this.directoryCutover?.cutOverFor(row.tenantId, CONNECTION_ENTITY_GRANTS)) {
        throw substratError(
          'precondition_failed',
          `tenant ${row.tenantId} cannot record a connection's key on one entity until its directory is flipped off and on again`,
        );
      }
      return this.grantConnectionGrantFirst(row, audit);
    }
    if (this.connectionCutOverTenant(row.connectionId, row.tenantId, 'grantConnectionInDirectory') !== null || (!row.scopeId && this.tuplesCutOver(row.tenantId))) {
      return this.grantConnectionFirst(row, audit);
    }
    return this.ctx.storage.transactionSync(() => this.grantConnectionHere(row, this.judgedConnection(row, readConnectionIn(this.sql, row.connectionId)), audit));
  }

  /** The connection a grant names, judged: live, and in the grant's tenant. */
  private judgedConnection(row: ConnectionGrantInput, conn: ConnectionDoRow | undefined): ConnectionDoRow {
    const judged = judgeGrantConnection(row, conn);
    if ('refused' in judged) throw new Error(judged.refused);
    return judged.conn;
  }

  /**
   * The grant's rows here, in the caller's transaction, for a connection already judged: at a scope
   * node the scope judged as it stands, the record, at a tenant node the tuple (only where the tenant's
   * tuples are this directory's), and the admin row. A connection its object revoked after it was judged
   * and whose fallback has landed already tombstones the record at once, as the revocation's cascade did.
   */
  private grantConnectionHere(row: ConnectionGrantInput, conn: ConnectionDoRow, audit: AdminEntryInput): { vertical: string } {
    if (row.scopeId) {
      const scope = readScopeRecordIn(this.sql, row.tenantId, row.scopeId);
      if (!scope) throw substratError('not_found', `unknown scope ${row.scopeId} in tenant ${row.tenantId}`);
      const refused = scopeVerticalRefusal(row.connectionId, conn, row.scopeId, scope.vertical ?? null);
      if (refused) throw new Error(refused);
    }
    this.recordConnectionGrant({ ...row, vertical: conn.vertical });
    const here = readConnectionIn(this.sql, row.connectionId);
    if (here?.revoked_at) tombstoneConnectionGrantsIn({ sql: this.sql }, row.connectionId, here.revoked_at);
    if (!row.scopeId) {
      writeTenantTupleIn(this.tupleStore(), row.tenantId, `connection:${row.connectionId}`, `granted:${row.permission}`, `tenant:${row.tenantId}`, row.expiresAt);
    }
    const after = (audit.after ?? {}) as Record<string, unknown>;
    this.recordAdmin({ ...audit, vertical: conn.vertical, after: { ...after, provider: conn.provider } });
    return { vertical: conn.vertical };
  }

  /**
   * K-68 step 3e: a connection grant of a cut-over tenant, as one exclusive step (`exclusive`), so no
   * revocation lands between the judgement and the write. The connection is judged as it stands: in the
   * tenant's object once its connections are cut over (the seventh family), else here. A tenant-level
   * grant of a tenant whose tuples are cut over writes the tuple first in the object, and the record
   * (`_substrat_connection_grants`, still this directory's) is carried with it to the fallback, which
   * writes the record, the tuple and the admin row in one transaction; if the fallback is applied after a
   * revocation, `applyCarried` tombstones the record as that revoke's cascade would have. Any other grant
   * (a scope node's, which writes no tuple) is written here, after the judgement, in one transaction.
   */
  private grantConnectionFirst(row: ConnectionGrantInput, audit: AdminEntryInput): Promise<{ vertical: string }> {
    return this.exclusive(async () => {
      const cut = this.connectionCutOverTenant(row.connectionId, row.tenantId, 'grantConnectionInDirectory');
      const conn = this.judgedConnection(
        row,
        cut !== null
          ? ((await this.connectionRead<ConnectionDoRow | null>(cut, { kind: 'connection', id: row.connectionId })) ?? undefined)
          : readConnectionIn(this.sql, row.connectionId),
      );
      if (row.scopeId || !this.tuplesCutOver(row.tenantId)) {
        return this.ctx.storage.transactionSync(() => this.grantConnectionHere(row, conn, audit));
      }
      const after = (audit.after ?? {}) as Record<string, unknown>;
      await this.directoryCutover!.tupleWrite(
        row.tenantId,
        {
          kind: 'write', subject: `connection:${row.connectionId}`, relation: `granted:${row.permission}`, object: `tenant:${row.tenantId}`,
          expiresAt: row.expiresAt,
          audit: { ...audit, vertical: conn.vertical, after: { ...after, provider: conn.provider } } as unknown as TupleAdminEntry,
        },
        [{ kind: 'connectionGrant', row: { ...row, scopeId: null, vertical: conn.vertical } }],
      );
      return { vertical: conn.vertical };
    });
  }

  /**
   * K-68 step 3e, the eighth family: a grant of a tenant whose flip froze its connection grants in (and
   * with them its connections and tuples, which moved before them), judged and written first in its
   * object: the connection as the object holds it, the record, at a tenant node the tuple, and the admin
   * row, in one transaction there, then the fallback here. A scope node's scope is read where its
   * tenant's scopes are held (the object's once its scopes are, K-68 step 3f) and handed in, in one
   * exclusive step (`exclusive`), so no move of the
   * scope lands between the read and the object's write. A connection this directory routes to another
   * tenant is refused here, in the words the object would use if it held it.
   */
  private grantConnectionGrantFirst(row: ConnectionGrantInput, audit: AdminEntryInput): Promise<{ vertical: string }> {
    return this.exclusive(async () => {
      const routed = connectionTenantIn(this.sql, row.connectionId);
      if (routed !== null && routed !== row.tenantId) {
        throw new Error(`connection ${row.connectionId} belongs to tenant ${routed} and cannot be granted anything in ${row.tenantId}`);
      }
      let scopeVertical: string | null = null;
      if (row.scopeId) {
        // The ninth family: a cut-over tenant's scopes are its object's, read there (3f), not on this copy.
        const scope = await this.getScopeRecord(row.tenantId, row.scopeId);
        if (!scope) throw substratError('not_found', `unknown scope ${row.scopeId} in tenant ${row.tenantId}`);
        scopeVertical = scope.vertical ?? null;
      }
      const answer = await this.connectionFirst(row.tenantId, {
        kind: 'grantConnection',
        row: { connectionId: row.connectionId, tenantId: row.tenantId, permission: row.permission, scopeId: row.scopeId ?? null, expiresAt: row.expiresAt, grantedBy: row.grantedBy, grantedAt: row.grantedAt },
        scopeVertical,
        audit: audit as unknown as ConnectionAdminEntry,
      });
      if ('refused' in answer) throw new Error(answer.refused);
      if (!('granted' in answer)) throw new Error(`tenant object answered grantConnection with ${JSON.stringify(answer)}`);
      return answer.granted;
    });
  }

  /**
   * K-68 step 3e: a write the directory still owns that rode a first write (`CarriedWrite`), in the
   * fallback's transaction. A connection revoked since the grant was judged tombstones the record at
   * its revoke time (#592's cascade): the grant came first, and the revoke took it. A connection the
   * object revoked first tombstones its grant records here (`connectionRevoked`).
   */
  private applyCarried(write: CarriedWrite): void {
    // The ninth family: what this directory writes beside a scope's row.
    if (write.kind === 'scopeTransitioned') return this.scopeTransitionSides(write.tenantId, write.scopeId, write.to, write);
    if (write.kind === 'keptOverLimit') return this.releaseKeptCarried(write);
    if (write.kind === 'copyMoveConfirmed') return confirmCopyMoveIn(this.copyStore(), write.tenantId, write.scopeId, write.confirm, write.at);
    if (write.kind === 'scopeDeleted') return this.scopeDeletionSides(write.scopeId, write);
    if (write.kind === 'opsFailureRecorded') {
      this.recordOpsFailureIssue(write.row);
      // The retention a failure's write runs, over the rows that are this directory's alone.
      expireOpsFailuresIn(this.ledgerStore(), this.hereOnly);
      return;
    }
    if (write.kind === 'scopeObjectRecorded') return attributeScopeObjectCost(doRedactionSql(this.sql), write.input);
    if (write.kind === 'tenantStatusSet') {
      writeTenantStatusIn({ sql: this.sql }, write.tenantId, write.status, write.deletingAt);
      return;
    }
    if (write.kind === 'connectionRevoked') {
      tombstoneConnectionGrantsIn({ sql: this.sql }, write.connectionId, write.at);
      return;
    }
    if (write.kind !== 'connectionGrant') throw new Error(`directory cutover: no carried write ${(write as { kind: string }).kind}`);
    this.recordConnectionGrant(write.row);
    const conn = readConnectionIn(this.sql, write.row.connectionId);
    if (conn?.revoked_at) {
      this.sql.exec(
        `UPDATE _substrat_connection_grants SET revoked_at = ?
          WHERE connection_id = ? AND permission = ? AND scope_id IS NULL AND revoked_at IS NULL`,
        conn.revoked_at, write.row.connectionId, write.row.permission,
      );
    }
  }

  /**
   * #2526: `revokeFromConnection`'s directory half as one unit, after the scope's tuple was
   * delivered gone. The scope-level record is tombstoned (K-21), so the additive reconcile never
   * re-seats it, and the admin row is written only when something changed: the record here, or the
   * tuple the coordinator already removed (`tupleChanged`). Answers whether the record moved.
   *
   * K-68 step 3e: the record is this directory's for every tenant. A connection a cut-over tenant's
   * object created whose fallback has not landed is drained here first, so the copy read below holds it.
   */
  revokeConnectionGrantInDirectory(
    row: { connectionId: string; tenantId: string; permission: string; scopeId: string; revokedAt: string; tupleChanged: boolean },
    audit: AdminEntryInput,
  ): { changed: boolean } | Promise<{ changed: boolean }> {
    // The eighth family: a cut-over tenant's grant records are its object's, judged and tombstoned there.
    if (this.grantsCutOver(row.tenantId)) {
      return this.connectionFirst(row.tenantId, { kind: 'revokeConnectionGrant', row, audit: audit as unknown as ConnectionAdminEntry }).then((r) => {
        if ('missing' in r) throw new Error(r.missing);
        return { changed: 'changed' in r && r.changed };
      });
    }
    const cut = this.connectionCutOverTenant(row.connectionId, row.tenantId, 'revokeConnectionGrantInDirectory');
    if (cut !== null && !readConnectionIn(this.sql, row.connectionId)) {
      return this.directoryCutover!.drain(cut).then(() => {
        if (!readConnectionIn(this.sql, row.connectionId)) throw new Error(`connection not found: ${row.connectionId}`);
        return this.revokeConnectionGrantInDirectory(row, audit);
      });
    }
    return this.ctx.storage.transactionSync(() => {
      const conn = readConnectionIn(this.sql, row.connectionId);
      if (!conn) throw new Error(`connection not found: ${row.connectionId}`);
      const changed = revokeConnectionGrantIn({ sql: this.sql }, row);
      if (changed || row.tupleChanged) {
        const after = (audit.after ?? {}) as Record<string, unknown>;
        this.recordAdmin({ ...audit, vertical: conn.vertical, after: { ...after, provider: conn.provider } });
      }
      return { changed };
    });
  }

  // -- the kill switches' record (#1674, #2029) — `system-switch-record.ts` is the whole rule ---

  /** OFF's write, before the scope's switch moves (#1823). Answers the row as it was. */
  recordSwitchedOff(row: SwitchRecordWrite): SwitchRecordPrior | Promise<SwitchRecordPrior> {
    return this.writeSwitchIntent(row, 'off');
  }

  /** ON's write, before the scope moves. Answers the row as it was, for a call that held nothing to restore. */
  recordSwitchedOn(row: SwitchRecordWrite): SwitchRecordPrior | Promise<SwitchRecordPrior> {
    return this.writeSwitchIntent(row, 'on');
  }

  /**
   * #2045 (Codex r3): a switch call's record, its owed mark and the scope's cleared receipt, in ONE
   * transaction (`writeSwitchIntentIn`). Nothing that happens to the move after this (a throw, a lost
   * answer, a failed clear) can leave the scope apart from its record with no mark to repair it.
   */
  private writeSwitchIntent(row: SwitchRecordWrite, to: 'on' | 'off'): SwitchRecordPrior | Promise<SwitchRecordPrior> {
    const { tenantId, scopeId } = row;
    if (this.switchesCutOver(tenantId)) return this.armingReconcile(this.scopeStep(tenantId, () => this.switchFirst(tenantId, { kind: 'intent', row, to })), scopeId);
    const intent = (clearsReceipt: boolean) => this.ctx.storage.transactionSync(() =>
      writeSwitchIntentIn(this.switchStore(), row, to, (scope) => {
        if (clearsReceipt) clearScopeReceiptIn(this.scopeStore(), scope);
      }));
    // K-68 step 3e: a tenant flipped when only its scopes were its object's: the receipt is cleared there FIRST,
    // then the record and its mark here, in one exclusive step. A receipt cleared with no record after it costs
    // one more reconcile; a record and mark with the receipt standing would leave a mark nothing settles.
    if (this.scopesCutOver(tenantId)) {
      return this.armingReconcile(this.scopeStep(tenantId, async () => {
        await this.scopeFirst<null>(tenantId, { kind: 'clearReceipt', scopeId });
        return intent(false);
      }), row.scopeId);
    }
    return this.armingReconcile(intent(true), row.scopeId);
  }

  // -- K-68 step 3e, the thirteenth family: switch records and owed work (`directory-tenant-switches.ts`) --

  /** Whether the tenant's switch records and owed work are read from, and first written to, its own object. */
  private switchesCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, SWITCH_OWED) ?? false;
  }

  /**
   * Run a unit first in the tenant's object. A switch call's leaves this copy behind until it lands
   * (`scopeWrite`), since a provision's receipt is judged on the marks read here (`markScopeProvisioned`).
   */
  private switchFirst(tenantId: string, op: SwitchOp): Promise<SwitchRecordPrior> {
    const write: TupleOp = { kind: 'switch', op };
    const ran = op.kind === 'intent'
      ? this.directoryCutover!.scopeWrite<SwitchOpResult>(tenantId, write)
      : this.directoryCutover!.tupleWrite<SwitchOpResult>(tenantId, write);
    return ran.then((r) => r.prior);
  }

  private switchRead<T>(tenantId: string, q: SwitchRead): Promise<T> {
    return this.directoryCutover!.tupleRead<T>(tenantId, { kind: 'switchRead', q });
  }

  /** This directory as a `SwitchStore`. */
  private switchStore(): SwitchStore {
    return { sql: this.sql, admin: (entry) => this.recordAdmin(entry as unknown as AdminEntryInput) };
  }

  /**
   * Put a row back as the switch call's record write found it — the move that followed it held
   * nothing. #2045: with `clearOwed`, the call's own owed mark goes in the same transaction. The
   * row put back carries the PRIOR call's operation id, which is the fence every later re-assert
   * confirms under, and a mark newer than that fence is never cleared by one; so a mark left behind
   * by a separate clear that failed would keep the scope un-receipted on every pass.
   */
  restoreSwitchRecord(
    key: { kind: SwitchKind; tenantId: string; scopeId: string; key: string; operationId: string },
    prior: SwitchRecordPrior,
    clearOwed = false,
  ): void | Promise<void> {
    if (this.switchesCutOver(key.tenantId)) {
      const { kind, tenantId, scopeId, operationId } = key;
      return this.switchFirst(tenantId, { kind: 'restore', call: { kind, tenantId, scopeId, key: key.key, operationId }, prior, clearOwed }).then(() => undefined);
    }
    this.ctx.storage.transactionSync(() => restoreSwitchRecordIn(this.switchStore(), key, prior, clearOwed));
  }

  /**
   * #1823 (#2030 for a peer): which of these subjects the tenant holds a live TENANT-level grant
   * for — what the switch passes the scope as `tenantHeld`, so a subject whose only authority
   * there is a tenant tuple is still switchable. Read here, where the tenant tuples live.
   */
  tenantHeldOf(kind: SwitchKind, tenantId: string, keys: readonly string[], now: string): string[] | Promise<string[]> {
    // K-68 step 3e: a cut-over tenant's grants are its object's.
    if (this.tuplesCutOver(tenantId)) return this.directoryCutover!.tupleRead(tenantId, { kind: 'held', switchKind: kind, keys: [...keys], now });
    return tenantHeldOf(this.kernelSql, kind, tenantId, keys, now);
  }

  /** The fleet read, from this copy; one tenant's, when cut over, from its object. */
  listSystemSwitches(filter?: SystemSwitchRecordFilter): SystemSwitchRecordRow[] | Promise<SystemSwitchRecordRow[]> {
    if (filter?.tenantId && this.switchesCutOver(filter.tenantId)) return this.switchRead(filter.tenantId, { kind: 'list', filter });
    return listSystemSwitchRecords(this.kernelSql, filter);
  }

  /** One scope's recorded positions of one kind, by subject — the status read's `recorded` join. */
  switchRecordsOf(kind: SwitchKind, tenantId: string, scopeId: string): [string, 'on' | 'off'][] | Promise<[string, 'on' | 'off'][]> {
    if (this.switchesCutOver(tenantId)) return this.switchRead(tenantId, { kind: 'records', switchKind: kind, scopeId });
    return [...switchRecordsOf(this.kernelSql, kind, tenantId, scopeId)];
  }

  /** K-70: who switched each subject of one kind off on one scope, why and when, from the record — the status read's explanation. */
  switchedOffByOf(
    kind: SwitchKind,
    tenantId: string,
    scopeId: string,
  ): [string, { actor: string; reason: string; at: string }][] | Promise<[string, { actor: string; reason: string; at: string }][]> {
    if (this.switchesCutOver(tenantId)) return this.switchRead(tenantId, { kind: 'switchedOffBy', switchKind: kind, scopeId });
    return [...switchedOffByOf(this.kernelSql, kind, tenantId, scopeId)];
  }

  /** #2045: each record row's position and fence, by subject, read together — `switchRecordStatesOf`. */
  switchRecordStatesOf(
    kind: SwitchKind, tenantId: string, scopeId: string,
  ): [string, { position: 'on' | 'off'; fence: string }][] | Promise<[string, { position: 'on' | 'off'; fence: string }][]> {
    if (this.switchesCutOver(tenantId)) return this.switchRead(tenantId, { kind: 'states', switchKind: kind, scopeId });
    return [...switchRecordStatesOf(this.kernelSql, kind, tenantId, scopeId)];
  }

  /** #2045: the subjects of one kind owed a re-assert on one scope. */
  switchesOwedOf(kind: SwitchKind, tenantId: string, scopeId: string): [string, string][] | Promise<[string, string][]> {
    if (this.switchesCutOver(tenantId)) return this.switchRead(tenantId, { kind: 'owed', switchKind: kind, scopeId });
    return [...switchesOwedOf(this.kernelSql, kind, tenantId, scopeId)];
  }

  /** #2045: the scope confirmed a move of this subject under `fence` — `clearSwitchOwed`. */
  clearSwitchOwed(kind: SwitchKind, tenantId: string, scopeId: string, key: string, fence: string): void | Promise<void> {
    const subject = { kind, tenantId, scopeId, key };
    if (this.switchesCutOver(tenantId)) return this.switchFirst(tenantId, { kind: 'clearOwed', subject, fence }).then(() => undefined);
    clearSwitchOwedIn(this.switchStore(), subject, fence);
  }

  /**
   * The tenant's LIVE connection grants (#592) — the provision/reconcile gather read; a cut-over tenant's from
   * its object. With `takenBackOn`, the ones taken back on that scope instead.
   */
  listConnectionGrants(tenantId: string, takenBackOn?: string): ConnectionGrantDoRow[] | Promise<ConnectionGrantDoRow[]> {
    const of = takenBackOn === undefined ? {} : { takenBackOn };
    if (this.grantsCutOver(tenantId)) return this.connectionRead<ConnectionGrantDoRow[]>(tenantId, { kind: 'connectionGrants', ...of });
    return listConnectionGrantsIn(this.sql, tenantId, takenBackOn);
  }

  /**
   * Settle the health line, and answer with the row's identity (#1691) — the coordinator
   * records one connector-call data point from it, and must take the tenant, vertical and
   * provider from the ROW rather than from anything its caller handed it. `null` when no
   * row has that id. A cut-over tenant's is settled first in its object: one hop more per
   * connector call, for a tenant flipped on only (3f's dispatch removes it).
   */
  recordConnectionUse(
    id: string,
    error: string | null,
    at: string,
    tenantId?: string,
  ): { tenantId: string; vertical: string; provider: string } | null | Promise<{ tenantId: string; vertical: string; provider: string } | null> {
    const cut = this.connectionCutOverTenant(id, tenantId, 'recordConnectionUse');
    if (cut !== null) {
      return this.connectionFirst(cut, { kind: 'recordConnectionUse', id, error, at }).then((r) => {
        if (!('identity' in r)) throw new Error(`tenant object answered recordConnectionUse with ${JSON.stringify(r)}`);
        return r.identity;
      });
    }
    return recordConnectionUseIn({ sql: this.sql }, id, error, at);
  }

  /** A cut-over tenant's connector-state write's answer: whether it wrote (a plain put always does). */
  private connectorStateFirst(tenantId: string, op: ConnectionOp): Promise<boolean> {
    return this.connectionFirst(tenantId, op).then((r) => {
      if (!('swapped' in r)) throw new Error(`tenant object answered ${op.kind} with ${JSON.stringify(r)}`);
      return r.swapped;
    });
  }

  putConnectorState(id: string, key: string, value: string, at: string, tenantId?: string): void | Promise<void> {
    const cut = this.connectionCutOverTenant(id, tenantId, 'putConnectorState');
    if (cut !== null) return this.connectorStateFirst(cut, { kind: 'putConnectorState', id, key, value, at }).then(() => undefined);
    putConnectorStateIn({ sql: this.sql }, id, key, value, at);
  }

  /** Compare-and-set, atomic because the DO runs one call at a time. `expected` null: only if absent. */
  swapConnectorState(id: string, key: string, expected: string | null, value: string, at: string, tenantId?: string): boolean | Promise<boolean> {
    const cut = this.connectionCutOverTenant(id, tenantId, 'swapConnectorState');
    if (cut !== null) return this.connectorStateFirst(cut, { kind: 'swapConnectorState', id, key, expected, value, at });
    return swapConnectorStateIn({ sql: this.sql }, id, key, expected, value, at);
  }

  /**
   * Put every one of `writes` only if `fenceKey` still holds `expected` (null: only if absent).
   * Synchronous with no `await`, so no other call runs between the fence read and the writes; and
   * in `transactionSync`, so a write that throws takes the ones before it back with it. A cut-over
   * tenant's runs as one transaction in its object, with the same guarantees there.
   */
  putConnectorStateFenced(
    id: string,
    fenceKey: string,
    expected: string | null,
    writes: readonly { key: string; value: string }[],
    at: string,
    tenantId?: string,
  ): boolean | Promise<boolean> {
    const cut = this.connectionCutOverTenant(id, tenantId, 'putConnectorStateFenced');
    if (cut !== null) return this.connectorStateFirst(cut, { kind: 'putConnectorStateFenced', id, fenceKey, expected, writes: [...writes], at });
    return this.ctx.storage.transactionSync(() => putConnectorStateFencedIn({ sql: this.sql }, id, fenceKey, expected, writes, at));
  }

  getConnectorState(id: string, key: string, tenantId?: string): string | undefined | Promise<string | undefined> {
    const cut = this.connectionCutOverTenant(id, tenantId, 'getConnectorState');
    if (cut !== null) return this.connectionRead<string | null>(cut, { kind: 'connectorState', id, key }).then((r) => r ?? undefined);
    return getConnectorStateIn(this.sql, id, key);
  }

  listConnectorState(id: string, prefix?: string, tenantId?: string): { key: string; value: string }[] | Promise<{ key: string; value: string }[]> {
    const cut = this.connectionCutOverTenant(id, tenantId, 'listConnectorState');
    if (cut !== null) {
      return this.connectionRead<{ key: string; value: string }[]>(cut, { kind: 'connectorStates', id, ...(prefix === undefined ? {} : { prefix }) });
    }
    return listConnectorStateIn(this.sql, id, prefix);
  }

  // -- identity links (K-22/K-23) ----------------------------------------------
  // K-68 step 3e (the fifth family): a tenant whose flip froze its identity links in reads them from,
  // and links and unlinks them first in, its own object (`directory-tenant-identities.ts`, the same
  // code in either store). The cross-tenant login reads above stay here: no tenant's object holds them.

  /**
   * Bind `provider:externalId` to `principal` in the tenant. False when the same binding is already
   * held (no admin row); a conflict when another principal holds it. With `audit`, a new link commits
   * with its admin row.
   */
  linkIdentity(
    provider: string,
    externalId: string,
    principal: string,
    tenantId: string,
    scopeId: string | null,
    createdAt: string,
    audit?: AdminEntryInput,
  ): boolean | Promise<boolean> {
    if (this.identitiesCutOver(tenantId)) {
      return this.directoryCutover!.tupleWrite<{ linked: boolean } | { conflict: string }>(tenantId, {
        kind: 'linkIdentity', provider, externalId, principal, scopeId, createdAt, audit: (audit ?? null) as unknown as TupleAdminEntry | null,
      }).then((r) => {
        if (r && 'conflict' in r) throw substratError('conflict', r.conflict);
        // An object from before this family answers nothing, having written nothing.
        if (!r || !('linked' in r)) throw new Error(`tenant object did not link ${provider}:${externalId}: it predates the identity cut-over`);
        return r.linked;
      });
    }
    return this.writeAndAudit(() => linkIdentityIn({ sql: this.sql }, provider, externalId, principal, tenantId, scopeId, createdAt), audit);
  }

  /** Remove a principal's identity link(s) in a tenant. Returns whether a row was
   *  deleted so a no-op stays silent (idempotent). */
  unlinkIdentity(tenantId: string, principal: string, audit?: AdminEntryInput): boolean | Promise<boolean> {
    if (this.identitiesCutOver(tenantId)) {
      return this.directoryCutover!.tupleWrite<{ unlinked: boolean }>(tenantId, {
        kind: 'unlinkIdentity', principal, audit: (audit ?? null) as unknown as TupleAdminEntry | null,
      }).then((r) => {
        if (!r || !('unlinked' in r)) throw new Error(`tenant object did not unlink ${principal}: it predates the identity cut-over`);
        return r.unlinked;
      });
    }
    return this.writeAndAudit(() => unlinkIdentityIn({ sql: this.sql }, tenantId, principal), audit);
  }

  /**
   * Name `scopeId` on the link `provider:externalId` that `principal` holds in the tenant with no scope,
   * in one statement (`scopeIdentityLinkIn`), so the link is never absent while it moves (#1343 phase 4:
   * the links the dashboard's `/api/me` mirror wrote named no scope). False, with no admin row, when there
   * is no such link: a link naming a scope already is never moved.
   */
  scopeIdentityLink(
    tenantId: string,
    provider: string,
    externalId: string,
    principal: string,
    scopeId: string,
    audit?: AdminEntryInput,
  ): boolean | Promise<boolean> {
    if (this.identitiesCutOver(tenantId)) {
      return this.directoryCutover!.tupleWrite<{ scoped: boolean }>(tenantId, {
        kind: 'scopeIdentityLink', provider, externalId, principal, scopeId, audit: (audit ?? null) as unknown as TupleAdminEntry | null,
      }).then((r) => {
        // An object from before this write answers nothing, having written nothing.
        if (!r || !('scoped' in r)) throw new Error(`tenant object did not scope ${provider}:${externalId}: it predates the write`);
        return r.scoped;
      });
    }
    return this.writeAndAudit(() => scopeIdentityLinkIn({ sql: this.sql }, tenantId, provider, externalId, principal, scopeId), audit);
  }

  resolveIdentity(
    tenantId: string,
    provider: string,
    externalId: string,
  ): { principal: string; scopeId: string | null } | undefined | Promise<{ principal: string; scopeId: string | null } | undefined> {
    if (this.identitiesCutOver(tenantId)) {
      return this.directoryCutover!
        .tupleRead<{ principal: string; scopeId: string | null } | null>(tenantId, { kind: 'identity', provider, externalId })
        .then((r) => r ?? undefined);
    }
    return resolveIdentityIn(this.sql, tenantId, provider, externalId);
  }

  /**
   * ALL of a tenant's identity links — the read behind identity-link projection
   * (#406), symmetric with `dumpTenantTuples` above. No tombstones to carry:
   * `unlinkIdentity` hard-deletes (the admin log is the audit), so the projection
   * is a full replace and a removed link is simply absent from the next snapshot.
   * Not on the request hot path — this runs on the admin write path, projecting
   * into a tenant's scopes, and at provision/reconcile gathering. A cut-over
   * tenant's are its object's (3e).
   */
  dumpTenantIdentities(tenantId: string): IdentityRow[] | Promise<IdentityRow[]> {
    if (this.identitiesCutOver(tenantId)) return this.directoryCutover!.tupleRead<IdentityRow[]>(tenantId, { kind: 'identities' });
    return dumpIdentityRows(this.sql, tenantId);
  }

  // -- admin audit log (control-plane.md §4.4) --------------------------------

  /** Append one audit row. before/after are arbitrary JSON, stringified here. */
  /** Staff READS (K-24). Separate table, separate lifetime — see control-plane.md §4.6. */
  recordAccess(entry: {
    id: string;
    actor: string;
    method: AccessLogMethod;
    tenantId: string | null;
    scopeId: string | null;
    params: string | null;
    resultCount: number;
    /** #2860: who the read was made for, when an attributed view recorded it. */
    onBehalfOf?: OnBehalfOf | null;
    at: string;
  }): void {
    this.sql.exec(
      `INSERT INTO _substrat_access_log
         (id, actor, method, tenant_id, scope_id, params, result_count, on_behalf_of, drained_at, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      entry.id,
      entry.actor,
      entry.method,
      entry.tenantId,
      entry.scopeId,
      entry.params,
      entry.resultCount,
      entry.onBehalfOf == null ? null : JSON.stringify(entry.onBehalfOf),
      entry.at,
    );
    // Every access row passes here: a host's call, a summary's row, and the rows another method writes itself.
    this.accessPairs?.note(entry.actor, entry.method);
  }

  accessLog(query: {
    actor?: string;
    tenantId?: string;
    method?: string;
    drained?: boolean;
  } & ListPage): AccessLogRow[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.actor) { where.push('actor = ?'); params.push(query.actor); }
    if (query.tenantId) { where.push('tenant_id = ?'); params.push(query.tenantId); }
    if (query.method) { where.push('method = ?'); params.push(query.method); }
    if (query.drained !== undefined) {
      where.push(query.drained ? 'drained_at IS NOT NULL' : 'drained_at IS NULL');
    }
    // Cursor + order mirror auditLog: the id is a ULID, so it IS the cursor.
    const tail = keysetTail(where, params, 'id', query);
    let sql = 'SELECT * FROM _substrat_access_log';
    if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
    sql += tail;
    return this.sql.exec(sql, ...params).toArray() as unknown as AccessLogRow[];
  }

  /**
   * Stamp `drained_at` on undrained rows up to `upToId`. The `IS NULL` guard makes a
   * retried shipment idempotent — it re-stamps nothing and returns 0 (K-24).
   */
  markAccessLogDrained(upToId: string, drainedAt: string, audit?: AdminEntryInput): number {
    let drained = 0;
    this.writeAndAudit(() => {
    const doomed = (
      this.sql
        .exec(
          'SELECT id FROM _substrat_access_log WHERE id <= ? AND drained_at IS NULL',
          upToId,
        )
        .toArray() as unknown as { id: string }[]
    ).map((r) => r.id);
    for (const id of doomed) {
      this.sql.exec('UPDATE _substrat_access_log SET drained_at = ? WHERE id = ?', drainedAt, id);
    }
    drained = doomed.length;
    return drained > 0;
    }, audit ? () => ({ ...audit, after: { drained, upToId, drainedAt } }) : undefined);
    return drained;
  }

  // -- K-70: the directory's outbox to the lake (`directory-lake.ts`) --------
  // The writers take their admin entry as a required argument: a name an old DO does not know is
  // refused by `reply`, so none of them can be called on one that would drop the row.

  /** `options` last: an object on the code before it ignores it, and leaves the archive record off. */
  setDirectoryLakeCapture(
    datasets: readonly DirectoryLakeDataset[],
    audit: AdminEntryInput,
    options?: DirectoryLakeCaptureOptions,
  ): DirectoryLakeCaptureResult {
    let result!: DirectoryLakeCaptureResult;
    this.writeAndAudit(() => {
      result = setDirectoryLakeCapture(doRedactionSql(this.sql), datasets, new Date().toISOString(), options);
      return result.enabled.length > 0 || result.disabled.length > 0 || result.archive !== undefined;
    }, () => ({ ...audit, after: {
      enabled: result.enabled, disabled: result.disabled, capturing: result.current.map((c) => c.dataset),
      ...(result.archive ? { archive: result.archive } : {}),
    } }));
    return result;
  }

  directoryLakeCapture(): DirectoryLakeCaptureState[] {
    return readDirectoryLakeCapture(doRedactionSql(this.sql));
  }

  directoryOutbox(limit: number, options?: DirectoryOutboxReadOptions): DirectoryLakeRow[] {
    return readDirectoryOutbox(doRedactionSql(this.sql), limit, options);
  }

  // -- K-70: the admin archive's keys. Storage only; the crypto is the coordinator's (`createSubjectKeys`).

  readAdminArchiveKey(owner: string): { keyId: string | null; wrappedDek: string | null; shreddedAt: string | null } | undefined {
    return adminArchiveKeyRecords(doRedactionSql(this.sql)).read(owner);
  }

  /** Several owners' rows at once; an owner with no row is absent. */
  readAdminArchiveKeys(owners: readonly string[]): { owner: string; keyId: string | null; wrappedDek: string | null; shreddedAt: string | null }[] {
    return [...adminArchiveKeyRecords(doRedactionSql(this.sql)).readMany(owners)].map(([owner, row]) => ({ owner, ...row }));
  }

  insertAdminArchiveKey(owner: string, row: { keyId: string; wrappedDek: string; createdAt: string }): void {
    adminArchiveKeyRecords(doRedactionSql(this.sql)).insert(owner, row);
  }

  /** Destroy one owner's archive key and keep its tombstone, with its admin row in the same transaction. */
  shredAdminArchiveKey(owner: string, at: string, audit: AdminEntryInput): { existed: boolean } {
    let existed = false;
    this.writeAndAudit(() => {
      ({ existed } = adminArchiveKeyRecords(doRedactionSql(this.sql)).tombstone(owner, at));
      return true;
    }, () => ({ ...audit, after: { owner, keyDestroyed: existed, tombstoned: true } }));
    return { existed };
  }

  /** `upTo` is an object when the sink refused rows: see the host's `ackDirectoryOutbox`. */
  ackDirectoryOutbox(upTo: number | { upToSeq: number; keep: readonly number[] }, ref: string, audit: AdminEntryInput): number {
    const { upToSeq, keep } = typeof upTo === 'number' ? { upToSeq: upTo, keep: [] } : upTo;
    let acked = 0;
    this.writeAndAudit(() => {
      acked = ackDirectoryOutbox(doRedactionSql(this.sql), upToSeq, keep);
      return acked > 0;
    }, () => ({ ...audit, after: { acked, upToSeq, ref, ...(keep.length > 0 ? { kept: keep.length } : {}) } }));
    return acked;
  }

  /** `options` last: an object on the code before it ignores it and hands back no whole rows, which `sealAdminArchive` refuses. */
  directoryLakeBackfill(dataset: DirectoryLakeDataset, after: number, limit: number, options?: DirectoryLakeBackfillReadOptions): DirectoryLakeBackfillPage {
    return readDirectoryLakeBackfill(doRedactionSql(this.sql), dataset, after, limit, options);
  }

  /** `options` last: an object on the code before it ignores it and hands back no whole rows, which `verifyAdminArchive` keeps. */
  directoryLakeCensus(dataset: DirectoryLakeDataset, before: string, after: number, limit: number, options?: DirectoryLakeCensusReadOptions): DirectoryLakeCensusPage {
    return readDirectoryLakeCensus(doRedactionSql(this.sql), dataset, before, after, limit, options);
  }

  advanceDirectoryLakeBackfill(
    dataset: DirectoryLakeDataset,
    page: { after: number; next: number | null; done: boolean; since?: string },
    audit: AdminEntryInput,
  ): DirectoryLakeCaptureState {
    let result!: ReturnType<typeof advanceDirectoryLakeBackfill>;
    this.writeAndAudit(() => {
      result = advanceDirectoryLakeBackfill(doRedactionSql(this.sql), dataset, page, new Date().toISOString());
      return result.changed;
    }, () => ({ ...audit, after: { dataset, ...page } }));
    return result.state;
  }

  /**
   * The admin archive's own backfill mark. Its own method, never an option on the one above: an object
   * on the code before it would ignore the option and move the capture mark instead.
   */
  advanceDirectoryLakeArchiveBackfill(
    page: DirectoryLakeArchivePage,
    audit: AdminEntryInput,
  ): DirectoryLakeArchiveState {
    let result!: ReturnType<typeof advanceDirectoryLakeArchiveBackfill>;
    this.writeAndAudit(() => {
      result = advanceDirectoryLakeArchiveBackfill(doRedactionSql(this.sql), page, new Date().toISOString());
      return result.changed;
    }, () => ({ ...audit, after: { ...page } }));
    return result.state;
  }

  /** The admin log's verified rows come inside `target`: see the host's `pruneDirectoryLakeWindow`. */
  pruneDirectoryLakeWindow(
    target: DirectoryLakeDataset | { dataset: DirectoryLakeDataset; verified: number[]; cursor?: number },
    before: string,
    limit: number,
    audit: AdminEntryInput,
  ): { pruned: number; refused: DirectoryLakePruneRefusal | null } {
    const { dataset, verified, cursor } = typeof target === 'string' ? { dataset: target, verified: undefined, cursor: undefined } : target;
    let result!: ReturnType<typeof pruneDirectoryLakeWindow>;
    this.writeAndAudit(() => {
      result = pruneDirectoryLakeWindow(doRedactionSql(this.sql), dataset, before, limit,
        verified ? { verified, ...(cursor !== undefined ? { cursor } : {}) } : {});
      return result.pruned > 0;
    }, () => ({ ...audit, after: { dataset, pruned: result.pruned, before } }));
    return result;
  }

  /**
   * The stamp and the prune of one confirmed shipment as one delete (K-24), of exactly the rows the sink
   * holds, by id: a row is removed only once its own shipment is confirmed. A row an earlier release stamped is `pruneAccessLog`'s. Both admin entries are
   * required, and written in their usual shapes in the delete's transaction, or neither.
   */
  deleteShippedAccessLog(ids: readonly string[], drainedAt: string, drainAudit: AdminEntryInput, pruneAudit: AdminEntryInput, shipment?: AccessLogShipment): number {
    const upToId = shippedAccessIds(ids);
    const stored = accessLogShipmentFields(shipment);
    let left = 0;
    this.writeAndAudit(() => {
      for (const id of ids) {
        left += this.sql.exec('DELETE FROM _substrat_access_log WHERE id = ? AND drained_at IS NULL', id).rowsWritten > 0 ? 1 : 0;
      }
      // The egress first, as the stamp wrote it; the prune's entry is the unit's own, after it.
      if (left > 0) this.recordAdmin({ ...drainAudit, after: { drained: left, upToId, drainedAt, ...stored } });
      return left > 0;
    }, () => ({ ...pruneAudit, after: { pruned: left } }));
    return left;
  }

  /** ONLY drained rows. Age alone is not a licence to delete evidence (K-24). */
  pruneAccessLog(limit: number, audit?: AdminEntryInput): number {
    let pruned = 0;
    this.writeAndAudit(() => {
    assertRowLimit('limit', limit);
    const doomed = (
      this.sql
        .exec(
          'SELECT id FROM _substrat_access_log WHERE drained_at IS NOT NULL ORDER BY id LIMIT ?',
          limit,
        )
        .toArray() as unknown as { id: string }[]
    ).map((r) => r.id);
    for (const id of doomed) {
      this.sql.exec('DELETE FROM _substrat_access_log WHERE id = ?', id);
    }
    pruned = doomed.length;
    return pruned > 0;
    }, audit ? () => ({ ...audit, after: { pruned } }) : undefined);
    return pruned;
  }

  // -- the SecretBox canary (#3464) ------------------------------------------
  // The three row operations `guardSecretBox` needs, each one statement outside any transaction, as
  // the subject keys' are. The crypto, and the decision, are the coordinator's.

  readSecretBoxCanary(): { keyId: string; ciphertext: string } | undefined {
    const row = (
      this.sql
        .exec('SELECT key_id, ciphertext FROM _substrat_secret_box_canary WHERE id = ?', SECRET_BOX_CANARY_ID)
        .toArray() as unknown as { key_id: string; ciphertext: string }[]
    )[0];
    return row ? { keyId: row.key_id, ciphertext: row.ciphertext } : undefined;
  }

  /** `OR IGNORE`: the first canary stays, and the coordinator reads back which one that is. */
  insertSecretBoxCanary(row: { keyId: string; ciphertext: string; createdAt: string }): void {
    this.sql.exec(
      'INSERT OR IGNORE INTO _substrat_secret_box_canary (id, key_id, ciphertext, created_at) VALUES (?, ?, ?, ?)',
      SECRET_BOX_CANARY_ID,
      row.keyId,
      row.ciphertext,
      row.createdAt,
    );
  }

  oldestWrappedSecret(): { keyId: string; ciphertext: string } | undefined {
    const row = (this.sql.exec(OLDEST_WRAPPED_SECRET_SQL).toArray() as unknown as { key_id: string; ciphertext: string }[])[0];
    return row ? { keyId: row.key_id, ciphertext: row.ciphertext } : undefined;
  }

  // -- per-subject keys (#37) -------------------------------------------------
  // The three row operations `createSubjectKeys` needs. The crypto is the kernel's; what
  // lives here is storage, which is the only part that differs between adapters.

  readSubjectKey(
    scopeId: string,
    subjectId: string,
    tenantId?: string,
  ): Omit<SubjectKeyRow, 'subjectId'> | undefined | Promise<Omit<SubjectKeyRow, 'subjectId'> | undefined> {
    const one = ([row]: SubjectKeyRow[]) => (row ? { keyId: row.keyId, wrappedDek: row.wrappedDek, shreddedAt: row.shreddedAt } : undefined);
    const rows = this.subjectKeys(scopeId, [subjectId], 'readSubjectKey', tenantId);
    return rows instanceof Promise ? rows.then(one) : one(rows);
  }

  /**
   * #3464: several subjects' key rows in one call, for a sealer that seals a whole lake batch at
   * once. Read-only and outside any transaction, like `readSubjectKey`.
   */
  readSubjectKeys(scopeId: string, subjectIds: readonly string[], tenantId?: string): SubjectKeyRow[] | Promise<SubjectKeyRow[]> {
    return this.subjectKeys(scopeId, subjectIds, 'readSubjectKeys', tenantId);
  }

  private subjectKeys(scopeId: string, subjectIds: readonly string[], method: string, named: string | undefined): SubjectKeyRow[] | Promise<SubjectKeyRow[]> {
    this.holdScopeToTenant(scopeId, method, named);
    // A subject's tombstone outlives its scope's row, so the tenant the caller names is enough.
    const tenantId = named ?? (this.directoryCutover ? scopeTenantIn(this.sql, scopeId) : null);
    if (tenantId && this.recordsCutOver(tenantId, SUBJECT_KEYS)) {
      return this.recordRead<SubjectKeyRow[]>(tenantId, { kind: 'subjectKeys', scopeId, subjectIds: [...subjectIds] });
    }
    return readSubjectKeysIn(this.sql, scopeId, subjectIds);
  }

  /**
   * The scope's tombstoned subjects, a page (and one more) after `cursor` in subject order; with `owed`,
   * merged with those owed an erasure there (`_substrat_owed_erasures`). An owed erasure may have
   * redacted the scope before its key was shredded, so it has no tombstone, and a load must erase it
   * again all the same. The ledger stays here after the keys' cut-over (it moves with the admin log),
   * so the two pages are read apart and merged.
   */
  listShreddedSubjects(scopeId: string, tenantId: string, cursor: string | null, owed = false): string[] | Promise<string[]> {
    const owing = owed
      ? (this.sql.exec(OWED_ERASURE_SUBJECTS_SQL, scopeId, tenantId, cursor ?? '').toArray() as unknown as { subject_id: string }[]).map((row) => row.subject_id)
      : [];
    const merge = (shredded: readonly string[]): string[] =>
      owing.length === 0 ? [...shredded] : [...new Set([...shredded, ...owing])].sort().slice(0, 101);
    if (this.recordsCutOver(tenantId, SUBJECT_KEYS)) return this.recordRead<string[]>(tenantId, { kind: 'shredded', scopeId, cursor }).then(merge);
    return merge(listShreddedSubjectsIn(this.sql, scopeId, tenantId, cursor));
  }

  /** Mint a subject's key, once (`insertSubjectKeyIn`). */
  insertSubjectKey(input: SubjectKeyInsert): void | Promise<void> {
    if (this.recordsCutOver(input.tenantId, SUBJECT_KEYS)) {
      return this.recordFirst<null>(input.tenantId, { kind: 'subjectKey', key: input }).then(() => undefined);
    }
    insertSubjectKeyIn(this.recordStore(), input);
  }

  /** Shred a subject's key and keep its tombstone (`tombstoneSubjectKeyIn`). */
  tombstoneSubjectKey(input: SubjectShred): { existed: boolean } | Promise<{ existed: boolean }> {
    if (this.recordsCutOver(input.tenantId, SUBJECT_KEYS)) {
      return this.recordFirst<{ existed: boolean }>(input.tenantId, { kind: 'shredSubject', shred: input });
    }
    return tombstoneSubjectKeyIn(this.recordStore(), input);
  }

  // -- impersonation sessions (K-42, #868) ------------------------------------
  // The directory is where a session lives, for the same reason the admin log is
  // here: it is a platform record about a tenant, not tenant data. A scope DO
  // never reads these — the coordinator resolves the session and hands the DO the
  // two actors, which keeps the DO's invoke free of a directory round-trip.

  /** Insert a session the coordinator minted. Returns nothing; the caller holds it. */
  writeImpersonation(values: ImpersonationValues, audit?: AdminEntryInput): void | Promise<void> {
    const entry = (audit as unknown as RecordAdminEntry | undefined) ?? null;
    const tenantId = impersonationTenantOf(values);
    if (this.recordsCutOver(tenantId, IMPERSONATIONS)) {
      return this.recordFirst<null>(tenantId, { kind: 'impersonate', values, audit: entry }).then(() => undefined);
    }
    this.ctx.storage.transactionSync(() => writeImpersonationIn(this.recordStore(), values, entry));
  }

  /**
   * One session by id, or undefined. The door's lookup and every invoke's re-read.
   * K-68: with `tenantId`, another tenant's session answers as one that does not exist, and a cut-over
   * tenant's is its object's. By id alone (a staff member ending one) it is this copy's.
   */
  readImpersonation(id: string, tenantId?: string): ImpersonationRow | undefined | Promise<ImpersonationRow | undefined> {
    if (tenantId !== undefined && this.recordsCutOver(tenantId, IMPERSONATIONS)) {
      return this.recordRead<ImpersonationRow | null>(tenantId, { kind: 'impersonation', id }).then((r) => r ?? undefined);
    }
    return readImpersonationIn(this.sql, id, tenantId);
  }

  /** Close a session. Idempotent — a row already ended keeps its first `ended_at`. */
  endImpersonation(id: string, endedAt: string, audit?: AdminEntryInput): void | Promise<void> {
    const entry = (audit as unknown as RecordAdminEntry | undefined) ?? null;
    const tenantId = audit?.tenantId ?? readImpersonationIn(this.sql, id)?.tenant_id;
    if (tenantId && this.recordsCutOver(tenantId, IMPERSONATIONS)) {
      return this.recordFirst<null>(tenantId, { kind: 'endImpersonation', id, endedAt, audit: entry }).then(() => undefined);
    }
    this.ctx.storage.transactionSync(() => endImpersonationIn(this.recordStore(), id, endedAt, entry));
  }

  listImpersonations(filter: unknown, now: string): ImpersonationRow[] | Promise<ImpersonationRow[]> {
    const tenantId = (filter as { tenantId?: string } | null)?.tenantId;
    if (tenantId && this.recordsCutOver(tenantId, IMPERSONATIONS)) return this.recordRead<ImpersonationRow[]>(tenantId, { kind: 'impersonations', filter, now });
    return listImpersonationsIn(this.sql, filter, now);
  }

  recordAdmin(entry: AdminEntryInput): void {
    this.sql.exec(
      `INSERT INTO _substrat_admin_log
         (id, actor, action, tenant_id, scope_id, vertical, before, after, caused_by, on_behalf_of, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.id,
      entry.actor,
      entry.action,
      entry.tenantId,
      entry.scopeId,
      entry.vertical,
      entry.before == null ? null : JSON.stringify(entry.before),
      entry.after == null ? null : JSON.stringify(entry.after),
      entry.causedBy ?? null,
      entry.onBehalfOf == null ? null : JSON.stringify(entry.onBehalfOf),
      entry.at,
    );
    // K-70: a row that is the source of a record of its own catches that record up in the same unit:
    // synchronous statements with no await between them, inside whatever transaction the caller holds.
    for (const stmt of adminRecordCatchUpsOf(entry.action)) this.sql.exec(stmt);
  }

  /** A store driver's newest attestation under one registration digest, from its own record (K-70). */
  storeDriverAttestation(driver: string, registrationDigest: string): StoreDriverAttestationRecord | null {
    return readStoreDriverAttestation(this.kernelSql, driver, registrationDigest);
  }

  /** The row a store driver's rollout ended good on, from its own record (K-70). */
  storeDriverGoodRollout(driver: string, seq: number): StoreDriverGoodRolloutRecord | null {
    return readStoreDriverGoodRollout(this.kernelSql, driver, seq);
  }

  /** The fleet walk's kept passes, newest first, from their own record (K-70). */
  wireWalkPasses(limit: number): WireWalkPassRecord[] {
    return readWireWalkPasses(this.kernelSql, limit);
  }

  /** A scope's newest studio admission, from its own record (K-70). */
  studioAdmission(tenantId: string, scopeId: string): StudioAdmissionRecord | null {
    return readStudioAdmission(this.kernelSql, tenantId, scopeId);
  }

  /** #4379: a tenant's scopes with a studio admission on record, by id (K-70). */
  studioAdmittedScopes(tenantId: string, limit: number): string[] {
    return readStudioAdmittedScopes(this.kernelSql, tenantId, limit);
  }

  /** The row before a provision receipt on its install, from its own record (K-70). */
  passReceiptPrior(tenantId: string, scopeId: string, receiptAdminId: string): PassReceiptPriorRecord | null {
    return readPassReceiptPrior(this.kernelSql, tenantId, scopeId, receiptAdminId);
  }

  /** Outside connector releases' own records, as the filter confines them (K-70). */
  outsideConnectorReleases(filter: OutsideConnectorReleaseFilter): OutsideConnectorReleaseRecord[] {
    return readOutsideConnectorReleases(this.kernelSql, filter);
  }

  auditLog(query: AuditLogQuery): AdminLogEntry[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.tenantId) {
      where.push('tenant_id = ?');
      params.push(query.tenantId);
    }
    if (query.scopeId) {
      where.push('scope_id = ?');
      params.push(query.scopeId);
    }
    if (query.actor) {
      where.push('actor = ?');
      params.push(query.actor);
    }
    if (query.vertical) {
      // K-68 3f: one app's rows, on the partial `_substrat_admin_log_vertical` index.
      where.push('vertical = ?');
      params.push(query.vertical);
    }
    if (query.action) {
      if (query.action.length === 0) return []; // no action is acceptable — match nothing
      // The four filters above are the only ones pushed so far: each has an index of its own.
      const condition = adminActionCondition(query.action, where.length > 0);
      where.push(condition.sql);
      params.push(...condition.params);
    }
    if (query.since) {
      where.push('at >= ?');
      params.push(query.since);
    }
    if (query.until) {
      where.push('at < ?');
      params.push(query.until);
    }
    const order = query.order === 'desc' ? 'DESC' : 'ASC';
    if (query.cursor) {
      // ULID order is chronological, so the entry id IS the cursor.
      where.push(order === 'DESC' ? 'id < ?' : 'id > ?');
      params.push(query.cursor);
    }
    let sql =
      'SELECT * FROM _substrat_admin_log' +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
      ` ORDER BY id ${order}`;
    if (query.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(assertRowLimit('limit', query.limit));
    }
    const rows = this.sql.exec(sql, ...params).toArray() as unknown as AdminLogRow[];
    return rows.map(
      (r) =>
        ({
          id: r.id,
          actor: r.actor,
          action: r.action,
          tenantId: r.tenant_id,
          scopeId: r.scope_id,
          vertical: r.vertical,
          before: r.before === null ? null : JSON.parse(r.before),
          after: r.after === null ? null : JSON.parse(r.after),
          causedBy: r.caused_by,
          onBehalfOf: r.on_behalf_of ? JSON.parse(r.on_behalf_of) : null,
          at: r.at,
        }) as AdminLogEntry,
    );
  }

  /**
   * #1713: the scopes whose lifecycle a deployment must hold, with their lifecycle as this
   * directory holds it. A scope with a vertical (only a deployment serves one), past provisioning
   * and not reaped (a reaped store must not be recreated by a delivery), under a tenant that is
   * not reaped, of a vertical that does not declare its lifecycle held at the router. `scopeId` narrows it to one scope and `tenantId` to one tenant's scopes, the
   * fan-out of a tenant transition. With `drift`, only the scopes the heal sweep must deliver to:
   * a receipt that differs from the directory, and every scope held now. Re-delivering a held
   * scope every pass is what puts a hold back on a store a carry or a restore landed without it,
   * and held scopes are few. Drifted rows first, so held ones never starve them.
   */
  lifecycleTargets(filter: LifecycleTargetFilter): LifecycleTargetRow[] | Promise<LifecycleTargetRow[]> {
    // K-68: the walk joins the registry's rows (the vertical, its version), so it is answered from this copy
    // for a cut-over tenant too, brought level first when an owed transition left it behind.
    const { tenantId } = filter;
    if (tenantId && this.lifecycleCutOver(tenantId) && this.directoryCutover!.scopesBehind(tenantId)) {
      return this.scopeStep(tenantId, async () => this.lifecycleTargetsHere(filter));
    }
    return this.lifecycleTargetsHere(filter);
  }

  private lifecycleTargetsHere(filter: LifecycleTargetFilter): LifecycleTargetRow[] {
    const where = [
      's.vertical IS NOT NULL',
      "s.status NOT IN ('provisioning', 'reaped')",
      "t.status <> 'reaped'",
      // A vertical that declares its lifecycle held at the router (`lifecycleHold`) has no route
      // to deliver to and nothing a delivery would hold: none of its scopes is a target, for a
      // transition, the heal's drift, or the #2016 tenant-record ask alike.
      `COALESCE(CASE WHEN json_valid(v.install_spec) THEN json_extract(v.install_spec, '$.lifecycle') END, '') <> 'router'`,
    ];
    const params: (string | number)[] = [];
    if (filter.tenantId) {
      where.push('s.tenant_id = ?');
      params.push(filter.tenantId);
    }
    if (filter.scopeId) {
      where.push('s.scope_id = ?');
      params.push(filter.scopeId);
    }
    const epoch = this.lifecycleEpoch();
    // What the deployment would acknowledge now (`lifecycleReceipt`): the statuses and the full
    // revision. No receipt is drift only after a restore (epoch > 0), when what the deployment
    // holds is unknown; before any, a live scope with no receipt runs as its deployment does.
    const acked =
      "s.status || '/' || t.status || '@' || CAST(? AS INTEGER) || '.' || COALESCE(rs.revision, 0) || '.' || COALESCE(rt.revision, 0)";
    // CAST: a bound JS number reaches DO SQLite as a REAL, and would concatenate as '0.0'.
    const drifted = `(r.delivered IS NULL AND CAST(? AS INTEGER) > 0) OR r.delivered <> ${acked}`;
    const driftParams = [epoch, epoch];
    if (filter.drift) {
      where.push(`(${drifted} OR s.status NOT IN ('active', 'archived') OR t.status <> 'active')`);
      params.push(...driftParams);
    }
    if (filter.unrecorded) where.push('COALESCE(r.tenant_recorded, 0) <> 1');
    if (filter.askedBefore !== undefined) {
      where.push('(a.asked_at IS NULL OR a.asked_at <= ?)');
      params.push(filter.askedBefore);
    }
    // #3119: the heal leaves out a scope backing off from the receipt it still wants, at the
    // deployment it still has. A transition's own delivery (scopeId, tenantId) never waits.
    if (filter.drift || filter.unrecorded) {
      where.push(
        `(f.scope_id IS NULL OR f.wanted <> ${acked} OR f.deployment <> ${LIFECYCLE_DEPLOYMENT} OR f.retry_at <= ?)`,
      );
      params.push(epoch, new Date().toISOString());
    }
    // The unrecorded walk rotates on the ask, not the answer: never asked first, then the one asked
    // longest ago, so a scope that answers 0, or never answers at all, cannot starve the rest of a
    // bounded pass.
    // K-69 (#3540): after the drift, a held scope acknowledged at a deployment that no longer serves
    // it (or at one not recorded) before one whose store took its hold where it is still served, so a
    // bounded pass reaches the holds that may have been lost first.
    const order = filter.unrecorded
      ? 'a.asked_at IS NOT NULL, a.asked_at, s.scope_id'
      : `CASE WHEN ${drifted} THEN 0 WHEN r.deployment IS NOT ${LIFECYCLE_DEPLOYMENT} THEN 1 ELSE 2 END, s.scope_id`;
    if (!filter.unrecorded) params.push(...driftParams);
    params.push(filter.limit ?? 1000);
    return this.sql
      .exec(
        `SELECT s.tenant_id, s.scope_id, s.status AS scope_status, t.status AS tenant_status, r.delivered,
                ${epoch} AS epoch, COALESCE(rs.revision, 0) AS scope_rev, COALESCE(rt.revision, 0) AS tenant_rev,
                ${LIFECYCLE_DEPLOYMENT} AS deployment, f.retry_at, r.deployment AS receipt_deployment,
                r.tenant_recorded, a.asked_at, t.background_paused_until AS paused_until,
                t.serving_held_until AS held_until
           FROM scopes s
           JOIN tenants t ON t.tenant_id = s.tenant_id
           LEFT JOIN verticals v ON v.slug = s.vertical
           LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id
           LEFT JOIN scope_lifecycle_receipts r ON r.scope_id = s.scope_id
           LEFT JOIN scope_lifecycle_failures f ON f.scope_id = s.scope_id
           LEFT JOIN scope_tenant_asks a ON a.scope_id = s.scope_id
           LEFT JOIN lifecycle_revisions rs ON rs.subject = 'scope:' || s.scope_id
           LEFT JOIN lifecycle_revisions rt ON rt.subject = 'tenant:' || s.tenant_id
          WHERE ${where.join(' AND ')}
          ORDER BY ${order}
          LIMIT ?`,
        ...params,
      )
      .toArray() as unknown as LifecycleTargetRow[];
  }

  /** #1713: the directory's epoch (`lifecycleRevision.epoch`): 0 until a restore mints one. */
  private lifecycleEpoch(): number {
    const row = this.sql
      .exec("SELECT revision FROM lifecycle_revisions WHERE subject = 'directory:epoch'")
      .toArray()[0] as { revision: number } | undefined;
    return row?.revision ?? 0;
  }

  /**
   * #1713: raise the directory's epoch to at least `atLeast`, never lower it, and answer the epoch
   * now. One statement, so concurrent heals that each learned a held epoch settle on the highest.
   * Called when a scope refuses this directory's delivery while holding an epoch another history
   * of the directory minted (a fresh-directory restore whose clock ran behind the old one's).
   */
  raiseLifecycleEpoch(atLeast: number): number {
    if (!Number.isSafeInteger(atLeast) || atLeast < 0) throw new Error(`not an epoch: ${atLeast}`);
    // An epoch is a mint time: one a day past the clock is forged or broken, and never raised to.
    if (atLeast > Date.now() + 24 * 60 * 60 * 1000) throw new Error(`epoch ${atLeast} is ahead of the clock; not raised`);
    this.sql.exec(
      `INSERT INTO lifecycle_revisions (subject, revision) VALUES ('directory:epoch', ?)
         ON CONFLICT (subject) DO UPDATE SET revision = MAX(revision, excluded.revision)`,
      atLeast,
    );
    return this.lifecycleEpoch();
  }

  /** #2016: note that the heal asked these scopes for their tenant record at `at`, before it asks. */
  recordTenantAsks(scopeIds: string[], at: string, tenantOf?: Readonly<Record<string, string>>): void | Promise<void> {
    const here: string[] = [];
    const cut = new Map<string, string[]>();
    for (const scopeId of scopeIds) {
      const tenantId = this.lifecycleCutOverTenant(scopeId, 'recordTenantAsks', tenantOf?.[scopeId]);
      if (tenantId === null) here.push(scopeId);
      else cut.set(tenantId, [...(cut.get(tenantId) ?? []), scopeId]);
    }
    recordTenantAsksIn(this.lifecycleStore, here, at);
    if (cut.size === 0) return;
    // One tenant's object that cannot note its asks does not keep the others from being asked: its scopes
    // are found again by the next pass, unrotated.
    return Promise.all([...cut].map(([tenantId, ids]) =>
      this.lifecycleFirst(tenantId, { kind: 'asks', scopeIds: ids, at })
        .catch((err: unknown) => console.error('directory: a tenant’s object did not note its tenant-record asks (#2016)', err)),
    )).then(() => undefined);
  }

  /** #1713: record what a scope's deployment acknowledged holding (`lifecycleReceipt`), #2016:
   *  whether it answered that the scope holds a record of its tenant, and K-69 (#3540): which
   *  deployment that was (`LifecycleTargetRow.deployment` as the delivery read it), null when unknown. */
  recordLifecycleReceipt(
    scopeId: string,
    delivered: string,
    at: string,
    tenantRecorded = false,
    deployment: string | null = null,
    tenantId?: string,
  ): void | Promise<void> {
    const receipt = { scopeId, delivered, at, tenantRecorded, deployment };
    const cut = this.lifecycleCutOverTenant(scopeId, 'recordLifecycleReceipt', tenantId);
    if (cut !== null) return this.lifecycleFirst(cut, { kind: 'receipt', receipt }).then(() => undefined);
    recordLifecycleReceiptIn(this.lifecycleStore, receipt);
  }

  /**
   * #3119: count a failed delivery of `wanted` to `deployment`, and answer whether it is news — the
   * first against this receipt and deployment, or another error than the last — which is when the
   * host files an ops-failure row. The first failure waits for nothing, so a passing outage heals on
   * the next pass as before. Each repeat waits twice as long as the one before, up to the cap.
   *
   * A fork carrying an expiry (a snapshot or a preview, which the reap removes at that expiry) files a
   * standing failure once: a newer receipt or another deployment is not news on its own, only another
   * error, or a failure after a delivery landed (which clears the count), or an error the ledger does
   * not hold yet (its row's write failed). A snapshot its deployment never held fails every delivery
   * the same way, and re-filing it on each of its tenant's transitions said nothing new. The count and
   * its back-off are unchanged.
   */
  recordLifecycleFailure(
    scopeId: string,
    wanted: string,
    deployment: string,
    error: string,
    at: string,
    tenantId?: string,
  ): { failures: number; news: boolean; retryAt: string } | Promise<{ failures: number; news: boolean; retryAt: string }> {
    const failure = { scopeId, wanted, deployment, error, at };
    const answer = (count: LifecycleFailureCount) => ({
      failures: count.failures,
      news: count.news === 'unless-filed' ? !this.lifecycleFailureFiled(scopeId, count.firstAt, count.text) : count.news,
      retryAt: count.retryAt,
    });
    const cut = this.lifecycleCutOverTenant(scopeId, 'recordLifecycleFailure', tenantId);
    if (cut !== null) {
      return this.lifecycleFirst(cut, { kind: 'failure', failure }).then((count) => {
        if (!count) throw new Error(`tenant object answered no count for a lifecycle failure of ${scopeId}`);
        return answer(count);
      });
    }
    return answer(recordLifecycleFailureIn(this.lifecycleStore, failure));
  }

  /**
   * Whether this streak's error is on the failure ledger, which is this directory's whoever holds the
   * count: a row filed at or after the streak began (the host stamps both, filing after counting). A row
   * from an earlier streak, before a delivery landed, does not count, and a write that failed leaves the
   * error news until one lands. `instr`, not LIKE: the text is input.
   */
  private lifecycleFailureFiled(scopeId: string, firstAt: string, text: string): boolean {
    return this.sql
      .exec(
        `SELECT 1 FROM _substrat_ops_failures
          WHERE scope_id = ? AND operation = 'scope.lifecycle' AND stage = 'deliver' AND at >= ? AND instr(message, ?) > 0
          LIMIT 1`,
        scopeId,
        firstAt,
        text,
      )
      .toArray().length > 0;
  }

  // -- K-68 step 3e, the eleventh family: a cut-over tenant's lifecycle rows (`directory-tenant-lifecycle.ts`).
  // Its scopes' transitions count themselves in the object, with the scope's row; a delivery's bookkeeping
  // is one write of its own, judged on the scope as the object holds it, so it needs no scope step; a change
  // of the tenant's status, whose row is still written here, is counted there and carries the status.

  /** This directory as a `LifecycleStore`. */
  private get lifecycleStore(): LifecycleStore {
    return { sql: this.sql };
  }

  /** Whether the tenant's lifecycle rows are first written to its own object. */
  private lifecycleCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, LIFECYCLE_REVISIONS) ?? false;
  }

  /** The cut-over tenant whose object holds `scopeId`'s lifecycle rows, or null when they are written here. */
  private lifecycleCutOverTenant(scopeId: string, method: string, named: string | null | undefined): string | null {
    const tenantId = this.scopeCutOverTenant(scopeId, method, named);
    return tenantId !== null && this.lifecycleCutOver(tenantId) ? tenantId : null;
  }

  private lifecycleFirst(tenantId: string, op: LifecycleOp): Promise<LifecycleFailureCount | null> {
    const write: TupleOp = { kind: 'lifecycle', op };
    // The tenant's status is written by the fallback: until it is, this copy is behind (`scopeStep`).
    const ran = op.kind === 'tenantStatus'
      ? this.directoryCutover!.scopeWrite<LifecycleOpResult>(tenantId, write)
      : this.directoryCutover!.tupleWrite<LifecycleOpResult>(tenantId, write);
    return ran.then((r) => r.lifecycle);
  }

  // -- K-68 step 3e, the sixteenth family: what happened to a tenant (`directory-tenant-ledgers.ts`) ----
  // A cut-over tenant's failures, runs, usage, markup and findings are read from and first written to its
  // own object. A row with no tenant, the grouped issues and the fleet's lists are this directory's.

  /** Whether the tenant's ledgers are its object's. */
  private ledgersCutOver(tenantId: string | null | undefined): tenantId is string {
    return tenantId != null && (this.directoryCutover?.cutOverFor(tenantId, OPS_FAILURES) ?? false);
  }

  private ledgerFirst<T extends LedgerOpResult['ledger']>(tenantId: string, op: LedgerOp, carried?: CarriedWrite[]): Promise<T> {
    return this.directoryCutover!.tupleWrite<LedgerOpResult>(tenantId, { kind: 'ledger', op }, carried).then((r) => r.ledger as T);
  }

  private ledgerRead<T>(tenantId: string, q: LedgerRead): Promise<T> {
    return this.directoryCutover!.tupleRead<T>(tenantId, { kind: 'ledgerRead', q });
  }

  /** This directory as a `LedgerStore`. */
  private ledgerStore(): LedgerStore {
    return { sql: this.sql, admin: (entry) => this.recordAdmin(entry as unknown as AdminEntryInput) };
  }

  /** What a retention here leaves alone: the copy of a cut-over tenant's rows, which its object prunes. */
  private readonly hereOnly = (table: string): string | undefined =>
    this.directoryCutover ? `tenant_id IS NULL OR tenant_id NOT IN (${cutOverTenantsSql(table)})` : undefined;

  recordOpsFailure(row: OpsFailureRow): void | Promise<void> {
    if (this.ledgersCutOver(row.tenant_id)) {
      return this.opsFailureFirst(row.tenant_id, row, null).catch((err) => {
        // The object did not answer, which may be the very failure being recorded: it is kept as the
        // platform's, which staff read, rather than lost. Under an id of its own: an object that wrote the
        // row and lost the reply still has its pair's id to land here with the fallback.
        console.error(`recording a failure of ${row.tenant_id} in its directory object failed; kept as the platform's`, err);
        this.ctx.storage.transactionSync(() =>
          this.insertOpsFailure({ ...row, id: ulid(), tenant_id: null, message: row.detail ?? row.message, detail: null }));
      });
    }
    // #1748: the evidence, its issue and its finding in ONE unit — a detector that throws takes
    // the evidence with it, so the caller's retry observes it rather than losing the observation.
    this.ctx.storage.transactionSync(() => this.insertOpsFailure(row));
  }

  /** A cut-over tenant's failure, in its object; the pair's staff row and the issue land here with its fallback. */
  private opsFailureFirst(tenantId: string, row: OpsFailureRow, audit: LedgerAdminEntry | null): Promise<void> {
    return this.ledgerFirst<null>(tenantId, { kind: 'opsFailure', row, audit }, [{ kind: 'opsFailureRecorded', row }]).then(() => undefined);
  }

  /**
   * #2064: settle an audited-change intent with no outcome — read it, and only if no outcome row
   * exists for its operation, write the `unknown` row and its ops-failure row. One unit, so two
   * racing passes settle once and the digest row cannot be lost. See the kernel's `audit-outcome.ts`.
   */
  settleUnrecordedOutcome(input: { actor: string; intentId: string; error: string }): boolean | Promise<boolean> {
    const judge = () => {
      const row = this.sql.exec(SETTLE_INTENT_SQL, input.intentId).toArray()[0] as unknown as SettleIntentRow | undefined;
      const outcome = unknownOutcomeOf(row, input.intentId, input.error);
      if (this.sql.exec(SETTLE_OUTCOME_SQL, ...settleOutcomeParamsOf(outcome.operation)).toArray().length > 0) return null;
      const at = new Date().toISOString();
      const failure = { ...outcome.failure, actor: input.actor };
      return {
        operation: outcome.operation,
        audit: { id: ulid(), actor: input.actor, action: outcome.action, ...outcome.target, before: null, after: outcome.after, at },
        failure: {
          id: ulid(),
          actor: input.actor,
          operation: failure.operation,
          stage: failure.stage ?? null,
          tenant_id: failure.tenantId ?? null,
          scope_id: failure.scopeId ?? null,
          vertical: failure.vertical ?? null,
          version: null,
          status: null,
          message: failure.message.slice(0, 2000),
          reference: failure.reference ?? null,
          origin: null,
          code: null,
          fingerprint: opsFailureFingerprint(failure),
          at,
        } satisfies OpsFailureRow,
      };
    };
    const tenantId = judge()?.failure.tenant_id;
    if (this.ledgersCutOver(tenantId)) {
      // The outcome row lands with the failure's fallback, so each pass is judged after the last one's has.
      return this.scopeStep(tenantId, async () => {
        const settled = judge();
        if (!settled) return false;
        await this.directoryCutover!.scopeWrite(tenantId, {
          kind: 'ledger', op: { kind: 'opsFailure', row: settled.failure, audit: settled.audit },
        }, [{ kind: 'opsFailureRecorded', row: settled.failure }]);
        // Settled once this directory holds the outcome. A fallback still owed is not yet: the next pass
        // catches it up first, and then judges the intent settled rather than settling it again.
        return this.sql.exec(SETTLE_OUTCOME_SQL, ...settleOutcomeParamsOf(settled.operation)).toArray().length > 0;
      });
    }
    return this.ctx.storage.transactionSync(() => {
      const settled = judge();
      if (!settled) return false;
      this.recordAdmin(settled.audit as AdminEntryInput);
      this.insertOpsFailure(settled.failure);
      return true;
    });
  }

  /** #2064: an audited operation's rows, by the operation-id index, in bounded batches. */
  auditedOperations(refs: AuditedOperationRef[]): AuditedOperationRow[] {
    return readAuditedOperations(
      (sql, params) => this.sql.exec(sql, ...params).toArray() as unknown as AuditedOperationSqlRow[],
      refs,
    );
  }

  /** The body of `recordOpsFailure`, for a caller already inside a transaction. */
  private insertOpsFailure(row: OpsFailureRow): void {
    if (row.once && row.tenant_id === null && this.sql.exec(OPS_FAILURE_HELD_SQL, row.fingerprint, row.scope_id, row.vertical, row.version).toArray().length > 0) return;
    recordOpsFailureIn(this.ledgerStore(), row, this.hereOnly);
    this.recordOpsFailureIssue(row);
  }

  /**
   * What is the platform's of a failure: the pair's staff row, and the grouped issue. With the failure's
   * own row here, or with its fallback for a tenant whose object holds that row (`opsFailureRecorded`).
   */
  private recordOpsFailureIssue(row: OpsFailureRow): void {
    // #2540: a tenant's row with a `detail` is a pair — the tenant's row says what was answered, and
    // a row with no tenant, which only staff read, carries the failure's own text. Counted once.
    const detail = row.tenant_id && row.detail_id && typeof row.detail === 'string' ? row.detail.slice(0, 2000) : null;
    if (detail !== null) insertOpsFailureRow(this.ledgerStore(), row, row.detail_id!, null, detail);
    // The issues materialization (#1233): the group's counters live on their own
    // row, bumped in the same call, because the evidence self-prunes and a
    // count must survive its own exemplars. A fresh arrival regresses a resolved
    // issue; an ignored one stays ignored — that is what ignoring means.
    if (row.fingerprint === null) return;
    this.sql.exec(
      `INSERT INTO _substrat_issues
         (fingerprint, operation, stage, origin, code, status, seen_count, first_seen, last_seen, last_message, last_tenant_id, last_owner_kind, last_vertical, last_version, resolved_version, resolved_at)
       VALUES (?, ?, ?, ?, ?, 'new', 1, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
       ON CONFLICT (fingerprint) DO UPDATE SET
         seen_count = seen_count + 1,
         last_seen = excluded.last_seen,
         last_message = excluded.last_message,
         last_tenant_id = excluded.last_tenant_id,
         last_owner_kind = excluded.last_owner_kind,
         last_vertical = COALESCE(excluded.last_vertical, last_vertical),
         last_version = COALESCE(excluded.last_version, last_version),
         origin = COALESCE(excluded.origin, origin),
         status = CASE WHEN status = 'resolved' THEN 'regressed' ELSE status END`,
      row.fingerprint,
      row.operation,
      row.stage,
      row.origin,
      row.code,
      row.at,
      row.at,
      // The issues are staff's (#2540): a pair's exemplar is its own text, not the tenant's
      // sentence, and it is owned as the row it is copied from is, the platform's — so erasure
      // reaches it on an id match, as it reaches that row.
      detail ?? row.message,
      detail !== null ? null : row.tenant_id,
      issueExemplarOwner(detail !== null ? null : row.tenant_id),
      row.vertical,
      row.version,
    );
    const issueHorizon = new Date(Date.now() - ISSUE_RETENTION_DAYS * 86_400_000).toISOString();
    this.sql.exec('DELETE FROM _substrat_issues WHERE last_seen < ?', issueHorizon);
  }

  /**
   * #1632: subject erasure's directory half — the failure text this directory keeps about a
   * scope's subject. The kernel's walk, so the SQLite host runs the identical statements.
   */
  redactSubjectText(target: SubjectTextTarget): void | Promise<void> {
    if (this.ledgersCutOver(target.tenantId)) {
      return this.ledgerFirst<null>(target.tenantId, { kind: 'redact', target }).then(async () => {
        // Every write the object owes this directory first, an older failure's staff text among them, so the
        // platform pass below meets it; one not applied leaves the erasure to be asked again.
        if (!(await this.directoryCutover!.drain(target.tenantId).catch(() => false))) {
          await this.directoryCutover!.armDrain().catch(() => undefined);
          throw substratError('unavailable', `the directory's copy of ${target.tenantId}'s failures is behind; the erasure is retried`);
        }
        redactSubjectDirectoryText(doRedactionSql(this.sql), target, { part: 'platform' });
      });
    }
    redactSubjectDirectoryText(doRedactionSql(this.sql), target);
  }

  listOpsFailures(query: OpsFailureQuery): OpsFailureEntry[] | Promise<OpsFailureEntry[]> {
    if (query.limit !== undefined) assertRowLimit('limit', query.limit);
    if (!this.ledgersCutOver(query.tenantId)) return listOpsFailuresIn(this.sql, query);
    // An upstream handle is resolved here, where the staff rows are, and the object is asked by references.
    const references = query.reference && query.referenceInText === true ? upstreamReferencesIn(this.sql, query.reference) : undefined;
    return this.ledgerRead(query.tenantId, { kind: 'opsFailures', query, ...(references ? { references } : {}) });
  }

  /**
   * A script's whole liveness pulse in one call: each named scope the directory holds gets the row a pulse of
   * its own would (`recordSweepRunIn` holds it back while the scope's newest is young), so a tenant cut over
   * keeps its own object's rows. The list is the sender's word and is judged here: a scope is vouched for only
   * when the SAME script serves it as serves the scope whose queue carried the report (one script serves
   * all of its tenants, and no other copy's scopes), and `at` is never later than now, so a forged
   * future time cannot hold off the honest pulses behind it. A scope of another vertical or version, a reaped
   * or an unknown one is passed over.
   */
  async recordSweepPulses(input: { carrierScopeId: string; vertical: string | null; version: string | null; at: string; requestedAt: string; pulses: { scopeId: string; operation: string }[] }): Promise<{ held: number }> {
    if (input.vertical === null || input.pulses.length === 0) return { held: 0 };
    // "The same script" is the one that SERVES the scope (`readRoute`'s own expression), not the version the
    // scope is bound to: on a shared serving script a scope runs the served version whatever its binding
    // says, and other tenants of a listed app keep older bindings.
    const SCRIPT = 'COALESCE(s.serving_ref, vv.deployment_ref)';
    const carrier = this.sql
      .exec(
        `SELECT s.vertical AS vertical, ${SCRIPT} AS script FROM scopes s LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id WHERE s.scope_id = ? AND s.status <> 'reaped'`,
        input.carrierScopeId,
      )
      .toArray()[0] as unknown as { vertical: string | null; script: string | null } | undefined;
    if (!carrier || carrier.vertical !== input.vertical || carrier.script === null) return { held: 0 };
    const operations = new Map(input.pulses.map((p) => [p.scopeId, p.operation]));
    const scopes = this.sql
      .exec(
        `SELECT s.scope_id AS scope_id, s.tenant_id AS tenant_id FROM scopes s LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id
          WHERE s.scope_id IN (SELECT value FROM json_each(?)) AND s.vertical = ? AND ${SCRIPT} = ? AND s.status <> 'reaped'`,
        JSON.stringify([...operations.keys()]),
        input.vertical,
        carrier.script,
      )
      .toArray() as unknown as { scope_id: string; tenant_id: string }[];
    // The time is the earliest of what the report says, when its request was made, and now: a report cannot
    // stamp a time that holds off the pulses behind it.
    const now = new Date().toISOString();
    const at = [input.at, input.requestedAt, now].reduce((a, b) => (b < a ? b : a));
    if (scopes.length < operations.size) console.warn(JSON.stringify({ msg: 'directory: a sweep report named scopes its own script does not serve', named: operations.size, dropped: operations.size - scopes.length }));
    for (const s of scopes) {
      const operation = operations.get(s.scope_id)!;
      await this.recordSweepRun({
        id: ulid(), kind: 'schedule', unit: `${s.scope_id}:${operation}`, outcome: 'skipped', tenant_id: s.tenant_id, scope_id: s.scope_id,
        vertical: input.vertical, version: input.version, operation, connection_id: null, error: null, elapsed_ms: null,
        request_id: null, event_type: null, observed_at: null, platform_requests: null, at,
      });
    }
    return { held: scopes.length };
  }

  recordSweepRun(row: SweepRunRow): void | Promise<void> {
    if (this.ledgersCutOver(row.tenant_id)) return this.ledgerFirst<null>(row.tenant_id, { kind: 'sweepRun', row }).then(() => undefined);
    // #1748: the row and its finding in ONE unit, so a replayed drain the unique index ignores
    // never meets a row whose observation did not commit.
    this.ctx.storage.transactionSync(() => recordSweepRunIn(this.ledgerStore(), row, this.hereOnly));
  }

  listSweepRuns(query: SweepRunQuery): SweepRunEntry[] | Promise<SweepRunEntry[]> {
    if (query.limit !== undefined) assertRowLimit('limit', query.limit);
    return this.ledgersCutOver(query.tenantId)
      ? this.ledgerRead(query.tenantId, { kind: 'sweepRuns', query })
      : listSweepRunsIn(this.sql, query);
  }

  /**
   * `listConnectorSweepStreaks`: one statement for every connection whose rows are here. A cut-over
   * tenant's outcome rows are in its own object, so it is asked there, once, and handed the attempt
   * rows this directory keeps (they carry no tenant). At most `SWEEP_STREAK_FANOUT` tenants are asked
   * at a time.
   */
  listConnectorSweepStreaks(query: ConnectorSweepStreakQuery): ConnectorSweepStreakRow[] | Promise<ConnectorSweepStreakRow[]> {
    const byTenant = new Map<string, string[]>();
    for (const c of query.connections) byTenant.set(c.tenantId, [...(byTenant.get(c.tenantId) ?? []), c.id]);
    const here: string[] = [];
    const moved: [string, string[]][] = [];
    for (const [tenantId, units] of byTenant) {
      if (this.ledgersCutOver(tenantId)) moved.push([tenantId, units]);
      else here.push(...units);
    }
    const own = connectorSweepStreaksIn(this.sql, here, query.succeededSince);
    if (moved.length === 0) return own;
    const read = connectorSweepAttemptsStatement(moved.flatMap(([, units]) => units));
    const attempts = this.sql.exec(read.sql, ...read.params).toArray() as unknown as ConnectorSweepAttemptRow[];
    const ask = ([tenantId, units]: [string, string[]]) =>
      this.ledgerRead<ConnectorSweepStreakRow[]>(tenantId, {
        kind: 'sweepStreaks', units, succeededSince: query.succeededSince,
        attempts: attempts.filter((a) => units.includes(a.unit)),
      });
    return (async () => {
      const theirs: ConnectorSweepStreakRow[] = [];
      for (let i = 0; i < moved.length; i += SWEEP_STREAK_FANOUT) {
        theirs.push(...(await Promise.all(moved.slice(i, i + SWEEP_STREAK_FANOUT).map(ask))).flat());
      }
      return [...own, ...theirs];
    })();
  }

  /** The fingerprint-grouped failure classes (#1233), most recently seen first. */
  /** #1632: the telemetry retentions, on the scheduled pass's clock — `telemetryRetentionStatements`. */
  pruneTelemetry(limit: number, mailText?: StoredMailMode): TelemetryPruneReport | Promise<TelemetryPruneReport> {
    // A negative LIMIT is no limit at all to SQLite (#1632): refused before any statement.
    assertRowLimit('limit', limit);
    const pruned: TelemetryPruneReport = { opsFailures: 0, issues: 0, sweepRuns: 0 };
    for (const { table, sql, params } of telemetryRetentionStatements(Date.now(), limit, (t) => (t === '_substrat_issues' ? undefined : this.hereOnly(t)))) {
      pruned[table] = this.sql.exec(sql, ...params).toArray().length;
    }
    if (mailText) {
      pruned.mailFailures = this.ctx.storage.transactionSync(() =>
        clearMailFailureText(switchSqlOver(this.sql), { now: new Date().toISOString(), mode: mailText, limit }));
    }
    // A cut-over tenant's rows are pruned by its object, which prunes on write; one with no write since is
    // found here by its copy's expired rows, so a tenant with nothing to prune is not asked.
    const due = this.expiredElsewhere('telemetry', EXPIRING_LEDGERS.map(({ table, days }) => ({ table, where: 'at < ?', params: [daysBefore(days)] })));
    if (due.length === 0) return pruned;
    return this.pruneElsewhere(due, (tenantId) => this.ledgerFirst<Record<string, number>>(tenantId, { kind: 'expire', limit }), (gone) => {
      pruned.opsFailures += gone[OPS_FAILURES] ?? 0;
      pruned.sweepRuns += gone._substrat_sweep_runs ?? 0;
    }).then(() => pruned);
  }

  /** Where each retention's last page of cut-over tenants ended (`expiredElsewhere`). In memory: a reset starts it over. */
  private readonly pruneAfter = new Map<string, string>();

  /**
   * The cut-over tenants whose copied rows `sets` name some of, at most `PRUNE_TENANTS` a pass, in tenant
   * order from where the pass's last page ended and wrapping at the end: tenants whose objects keep
   * refusing cannot hold the page, and they still get their turn again.
   */
  private expiredElsewhere(pass: string, sets: readonly { table: string; where: string; params: string[] }[]): string[] {
    if (!this.directoryCutover) return [];
    const union = sets
      .map(({ table, where }) => `SELECT tenant_id FROM ${table} WHERE tenant_id IN (${cutOverTenantsSql(table)}) AND (${where})`)
      .join(' UNION ALL ');
    const page = (after: string, limit: number): string[] => (this.sql.exec(
      `SELECT DISTINCT tenant_id FROM (${union}) WHERE tenant_id > ? ORDER BY tenant_id LIMIT ${limit}`,
      ...sets.flatMap((s) => s.params),
      after,
    ).toArray() as { tenant_id: string }[]).map((r) => r.tenant_id);
    const after = this.pruneAfter.get(pass) ?? '';
    const tenants = page(after, PRUNE_TENANTS);
    if (tenants.length < PRUNE_TENANTS && after !== '') {
      tenants.push(...page('', PRUNE_TENANTS - tenants.length).filter((t) => t <= after));
    }
    this.pruneAfter.set(pass, tenants.at(-1) ?? '');
    return tenants;
  }

  /** Ask each tenant's object to prune; one that does not answer is left for the next pass, which finds it again. */
  private async pruneElsewhere<T>(tenants: readonly string[], prune: (tenantId: string) => Promise<T>, add: (gone: T) => void): Promise<void> {
    for (const tenantId of tenants) {
      try {
        add(await prune(tenantId));
      } catch (err) {
        console.error(`retention: ${tenantId}'s directory object did not prune; the next pass asks again`, err);
      }
    }
  }

  /** #1748: the findings retention pass, in one unit with its audit rows. */
  pruneFindings(limit: number, audit: AdminEntryInput): FindingPruneReport | Promise<FindingPruneReport> {
    assertRowLimit('limit', limit);
    const report = this.audited(audit, (sql, write) => pruneFindings(sql, Date.now(), limit, write, this.hereOnly));
    const before = daysBefore(FINDING_RETENTION_DAYS);
    const due = this.expiredElsewhere('findings', [
      // What `pruneFindings` acts on: a quiet finding to resolve, or a closed one past both of its horizons.
      { table: FINDINGS, where: "last_seen < ? AND (status IN ('open', 'acked') OR resolved_at IS NULL OR resolved_at < ?)", params: [before, before] },
      { table: FINDING_RULES, where: 'expires_at < ?', params: [before] },
    ]);
    if (due.length === 0) return report;
    return this.pruneElsewhere(due, (tenantId) => this.ledgerFirst<FindingPruneReport>(tenantId, { kind: 'pruneFindings', limit, audit: entryOf(audit) }), (gone) => {
      report.deleted += gone.deleted;
      report.staled += gone.staled;
      report.rulesDeleted += gone.rulesDeleted;
    }).then(() => report);
  }

  /** #1748: a findings mutation and the audit rows it hands back, in ONE unit (`auditedFindings`). */
  private audited<R>(audit: AdminEntryInput, run: (sql: RedactionSql, write: (row: FindingAudit | SupportGrantAudit) => void) => R): R {
    return this.ctx.storage.transactionSync(() => auditedFindings(this.ledgerStore(), entryOf(audit), run));
  }

  /** #1748: findings, most recently seen first — `listFindings`. */
  listFindings(filter: FindingFilter): FindingEntry[] | Promise<FindingEntry[]> {
    if (this.ledgersCutOver(filter.tenantId)) {
      assertFindingPage(filter); // refused here: a code does not survive the hop from the object
      return this.ledgerRead(filter.tenantId, { kind: 'findings', filter });
    }
    return listFindings(doRedactionSql(this.sql), filter);
  }

  /** #1748: a verdict on one tenant finding, audited in the same unit. Undefined for an unknown one. */
  setFindingStatus(
    tenantId: TenantId,
    id: string,
    status: FindingStatusInput,
    at: string,
    audit: AdminEntryInput,
  ): FindingChange | undefined | Promise<FindingChange | undefined> {
    if (this.ledgersCutOver(tenantId)) {
      return this.ledgerFirst<FindingChange | null>(tenantId, { kind: 'findingStatus', id, status, at, audit: entryOf(audit) }).then((c) => c ?? undefined);
    }
    return this.audited(audit, (sql, write) => setFindingStatus(sql, tenantId, id, status, at, write));
  }

  /** #1748: a suppress rule, applied to the findings it covers now, audited in the same unit. */
  createFindingRule(
    tenantId: TenantId,
    input: FindingRuleInput,
    createdBy: string,
    at: string,
    audit: AdminEntryInput,
  ): FindingRuleCreated | Promise<FindingRuleCreated> {
    if (this.ledgersCutOver(tenantId)) {
      assertFindingRuleExpiry(input.expiresAt, at); // refused here, with its code, as `listFindings` is
      return this.ledgerFirst<FindingRuleCreated>(tenantId, { kind: 'findingRule', input, createdBy, at, audit: entryOf(audit) });
    }
    return this.audited(audit, (sql, write) => createFindingRule(sql, tenantId, input, createdBy, at, write));
  }

  /** #1748: end a rule now, audited in the same unit. */
  revokeFindingRule(
    tenantId: TenantId,
    ruleId: string,
    at: string,
    audit: AdminEntryInput,
  ): FindingRuleChange | undefined | Promise<FindingRuleChange | undefined> {
    if (this.ledgersCutOver(tenantId)) {
      return this.ledgerFirst<FindingRuleChange | null>(tenantId, { kind: 'endFindingRule', ruleId, at, audit: entryOf(audit) }).then((c) => c ?? undefined);
    }
    return this.audited(audit, (sql, write) => revokeFindingRule(sql, tenantId, ruleId, at, write));
  }

  // -- K-68 step 3e, the nineteenth family's support grants (`directory-tenant-support-grants.ts`) -----
  // A cut-over tenant's grants are judged, written and read in its own object. Which team develops the
  // app is the registry's (`verticals`), read here and handed in.

  /** Whether the tenant's support grants are its object's. */
  private supportGrantsCutOver(tenantId: string): boolean {
    return this.directoryCutover?.cutOverFor(tenantId, SUPPORT_GRANTS) ?? false;
  }

  private supportGrantFirst<T>(tenantId: string, op: SupportGrantOp): Promise<T> {
    return this.directoryCutover!.tupleWrite<SupportGrantOpResult>(tenantId, { kind: 'supportGrant', op }).then((r) => {
      if (r.refused) throw substratError(r.refused.code as Parameters<typeof substratError>[0], r.refused.message);
      return r.supportGrant as T;
    });
  }

  /** The team that develops `vertical` now, from this directory's `verticals`. */
  private appOwner(vertical: string): AppOwner {
    return { vertical, owner: appOwnerIn(doRedactionSql(this.sql))(vertical) };
  }

  /** D-92 Q3: a tenant's support grant for one app's developer, audited in the same unit. */
  giveSupportGrant(
    tenantId: TenantId,
    input: SupportGrantInput,
    grantedBy: string,
    at: string,
    audit: AdminEntryInput,
  ): SupportGrantEntry | Promise<SupportGrantEntry> {
    if (this.supportGrantsCutOver(tenantId)) {
      assertSupportGrantWindow(input, at); // refused here, with its code, before the hop
      const op: SupportGrantOp = { kind: 'give', input, grantedBy, at, app: this.appOwner(input.vertical), audit: entryOf(audit) };
      return this.supportGrantFirst<SupportGrantEntry>(tenantId, op);
    }
    return this.audited(audit, (sql, write) => giveSupportGrant(sql, tenantId, input, grantedBy, at, write));
  }

  /** D-92 Q3: end one of a tenant's support grants now, audited in the same unit. */
  revokeSupportGrant(
    tenantId: TenantId,
    grantId: string,
    revokedBy: string,
    at: string,
    audit: AdminEntryInput,
  ): SupportGrantEntry | undefined | Promise<SupportGrantEntry | undefined> {
    if (this.supportGrantsCutOver(tenantId)) {
      return this.supportGrantFirst<SupportGrantEntry | null>(tenantId, { kind: 'revoke', grantId, revokedBy, at, audit: entryOf(audit) })
        .then((g) => g ?? undefined);
    }
    return this.audited(audit, (sql, write) => revokeSupportGrant(sql, tenantId, grantId, revokedBy, at, write));
  }

  /** D-92 Q3: a tenant's support grants, newest first. */
  listSupportGrants(tenantId: TenantId, activeAt: string | undefined, limit: number | undefined): SupportGrantEntry[] | Promise<SupportGrantEntry[]> {
    if (this.supportGrantsCutOver(tenantId)) {
      if (limit !== undefined) assertRowLimit('limit', limit); // refused here, with its code
      return this.directoryCutover!.tupleRead<SupportGrantEntry[]>(tenantId, {
        kind: 'supportGrantRead',
        q: { kind: 'list', activeAt: activeAt ?? null, limit: limit ?? null },
      });
    }
    return listSupportGrants(doRedactionSql(this.sql), tenantId, activeAt, limit);
  }

  /**
   * D-92 Q3: judge one read under a support grant, and write its admin row in the same unit on a yes. For
   * a cut-over granting tenant the grant's app is read from its object first, then its owner here: a
   * grant's app never changes, so the owner handed in is the one the object's judgement needs.
   */
  openSupportRead(input: SupportReadInput, now: string, audit: AdminEntryInput): SupportReadOpening | Promise<SupportReadOpening> {
    if (this.supportGrantsCutOver(input.tenantId)) {
      return this.directoryCutover!
        .tupleRead<string | null>(input.tenantId, { kind: 'supportGrantRead', q: { kind: 'appOf', grantId: input.grantId } })
        .then((vertical) =>
          this.supportGrantFirst<SupportReadOpening>(input.tenantId, {
            kind: 'open', input, now, app: vertical === null ? null : this.appOwner(vertical), audit: entryOf(audit),
          }));
    }
    return this.audited(audit, (sql, write) => openSupportRead(sql, input, now, write));
  }

  /** #1748: a tenant's suppress rules. */
  listFindingRules(tenantId: TenantId, activeAt: string | undefined, limit: number | undefined): FindingRuleEntry[] | Promise<FindingRuleEntry[]> {
    if (this.ledgersCutOver(tenantId)) {
      if (limit !== undefined) assertRowLimit('limit', limit);
      return this.ledgerRead(tenantId, { kind: 'findingRules', activeAt: activeAt ?? null, limit: limit ?? null });
    }
    return listFindingRules(doRedactionSql(this.sql), tenantId, activeAt, limit);
  }

  listIssues(query: IssueQuery): unknown[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.status) {
      where.push('status = ?');
      params.push(query.status);
    }
    if (query.operation) {
      where.push('operation = ?');
      params.push(query.operation);
    }
    if (query.code) {
      where.push('code = ?');
      params.push(query.code);
    }
    // No cursor by design: grouping IS the compression — cardinality is the number
    // of distinct failure shapes, not the number of failures.
    let sql =
      'SELECT * FROM _substrat_issues' +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
      ' ORDER BY last_seen DESC, fingerprint LIMIT ?';
    params.push(assertRowLimit('limit', query.limit ?? 100));
    const rows = this.sql.exec(sql, ...params).toArray() as unknown as IssueRow[];
    return rows.map((r) => issueOf(r));
  }

  /** The lifecycle write (#1233). Returns before/after for the caller's audit, or undefined. */
  setIssueStatus(
    fingerprint: string,
    status: 'new' | 'resolved' | 'ignored',
    at: string,
    audit?: AdminEntryInput,
  ): { before: unknown; after: unknown } | undefined {
    let existing: IssueRow | undefined;
    let after: IssueRow | undefined;
    this.writeAndAudit(() => {
    const rows = this.sql
      .exec('SELECT * FROM _substrat_issues WHERE fingerprint = ?', fingerprint)
      .toArray() as unknown as IssueRow[];
    existing = rows[0];
    if (!existing) return false;
    const resolvedAt = status === 'resolved' ? at : null;
    // "Resolved under X": freeze the newest version at the verdict, so a later
    // regression can name the pair. A reopen or ignore clears it with the timestamp.
    const resolvedVersion = status === 'resolved' ? existing.last_version : null;
    this.sql.exec(
      'UPDATE _substrat_issues SET status = ?, resolved_at = ?, resolved_version = ? WHERE fingerprint = ?',
      status,
      resolvedAt,
      resolvedVersion,
      fingerprint,
    );
    after = { ...existing, status, resolved_at: resolvedAt, resolved_version: resolvedVersion };
    return true;
    }, audit ? () => ({ ...audit, vertical: after!.last_vertical,
      before: { fingerprint, status: existing!.status },
      after: { fingerprint, status: after!.status } }) : undefined);
    return existing && after ? { before: issueOf(existing), after: issueOf(after) } : undefined;
  }

  /** #1054: idempotent on request_id — a replayed intent writes nothing. */
  recordModelUsage(row: ModelUsageRow): { recorded: boolean } | Promise<{ recorded: boolean }> {
    if (this.ledgersCutOver(row.tenant_id)) return this.ledgerFirst<boolean>(row.tenant_id, { kind: 'modelUsage', row }).then((recorded) => ({ recorded }));
    return { recorded: recordModelUsageIn(this.ledgerStore(), row, this.hereOnly) };
  }

  /** #2946: idempotent on the build id, so a repeated report counts the build once. */
  recordBuildUsage(input: BuildUsageInput): { recorded: boolean } | Promise<{ recorded: boolean }> {
    if (this.ledgersCutOver(input.tenantId)) return this.ledgerFirst<boolean>(input.tenantId, { kind: 'buildUsage', input }).then((recorded) => ({ recorded }));
    return { recorded: recordBuildUsageIn(this.ledgerStore(), input, this.hereOnly) };
  }

  listTenantBuildUsage(filter: TenantBuildUsageFilter): TenantBuildUsageRow[] | Promise<TenantBuildUsageRow[]> {
    const query = { ...filter, since: canonicalInstant(filter.since), until: canonicalInstant(filter.until), limit: assertRowLimit('limit', filter.limit) };
    return this.ledgersCutOver(query.tenantId) ? this.ledgerRead(query.tenantId, { kind: 'buildUsage', query }) : buildUsageIn(this.sql, query);
  }

  listModelUsage(query: ModelUsageQuery): ModelUsageRow[] | Promise<ModelUsageRow[]> {
    if (query.limit !== undefined) assertRowLimit('limit', query.limit);
    return this.ledgersCutOver(query.tenantId) ? this.ledgerRead(query.tenantId, { kind: 'modelUsage', query }) : listModelUsageIn(this.sql, query);
  }

  /**
   * #3316: one markup row and its `setMarkup` admin row, one unit. The host built and judged the
   * row (`newMarkupRow`); this only stores it. A name no older DO has, so an older one refuses
   * the call rather than storing the row without its admin row. A row with no tenant is the platform's.
   */
  insertMarkupRowAndAudit(values: (string | number | null)[], audit: AdminEntryInput): void | Promise<void> {
    const tenantId = values[1] as string | null;
    if (this.ledgersCutOver(tenantId)) return this.ledgerFirst<null>(tenantId, { kind: 'markup', values, audit: entryOf(audit) }).then(() => undefined);
    this.ctx.storage.transactionSync(() => insertMarkupIn(this.ledgerStore(), values, entryOf(audit)));
  }

  /** #3316: the stored markup rows, all or those that can price one tenant (its own and the platform's). */
  listMarkupRows(tenantId?: string): MarkupScheduleRecord[] | Promise<MarkupScheduleRecord[]> {
    if (this.ledgersCutOver(tenantId)) {
      const platform = markupRowsOf(this.sql, null);
      return this.ledgerRead<MarkupScheduleRecord[]>(tenantId, { kind: 'markup' }).then((own) => [...platform, ...own]);
    }
    return (tenantId
      ? this.sql.exec(MARKUP_SELECT_FOR_TENANT_SQL, tenantId)
      : this.sql.exec(MARKUP_SELECT_SQL)
    ).toArray() as unknown as MarkupScheduleRecord[];
  }

  listTenantModelUsageMeter(filter: TenantModelUsageMeterFilter): TenantModelUsageMeterRow[] | Promise<TenantModelUsageMeterRow[]> {
    const query = {
      ...filter, since: canonicalInstant(filter.since), until: canonicalInstant(filter.until), limit: Math.min(assertRowLimit('limit', filter.limit), 501),
    };
    return this.ledgersCutOver(query.tenantId) ? this.ledgerRead(query.tenantId, { kind: 'modelUsageMeter', query }) : modelUsageMeterIn(this.sql, query);
  }
}

meterPlatformEntries(ControlPlaneDO, (self) => (self as { objectWork?: PlatformObjectWork }).objectWork);

/** K-68 step 3f, option A: register an install of scope `scopeId` in `tenantId` before the row that adds it commits. */
type InstallIntentRegister = (tenantId: string, scopeId: string) => Promise<void>;

/**
 * #3395: when the last counted directory call returns, publish what its writes queued.
 *
 * The capture is the triggers (route-read-model-publisher.ts), which miss no write path; this is
 * the matching half for the publish, so it cannot be forgotten either: a method added later is
 * covered without naming it. The check is one read of an outbox that is empty almost always. It
 * runs once the method's promise settles, so a flush never reads the writes of a transaction its
 * own call has not finished. `readRoute` is the hot path and kicks only when it queued something.
 */
// The publishing methods drive the flush themselves, and count as no running method while they do.
const ROUTE_KICK_EXEMPT = new Set([
  'constructor', 'readRoute', 'kickRouteReadModel', 'settleRouteReadModel', 'publishRouteReadModel',
  'reconcileRouteReadModel', 'routeReadModelStatus', 'ownRouteFlush', 'routeQuiet',
  // The staff read of the alarm and what it waits on: it must not start the flushes whose backlog it reads.
  'armedWork',
  // The copy RPCs wait for the owner after their writes commit. The synchronous write helpers
  // take the guard, so this tenant's acknowledgment cannot hold up routes or mirror writes.
  'setScopeServingRef', 'bindScopeVersion', 'bindScopeVersionJudged', 'moveScopeRow',
  // K-68 step 3f, option A: the move's own write half, and the intent around a write, wait for it the same way.
  'moveScopeRowNow', 'withInstallIntent',
  'recordScopeScriptCopy', 'settleScopeScriptCopy', 'handOverScopeCopy', 'handOverTenantDueWork',
  // The retry path: its own return must not start a flush, or a failure is retried at once rather than
  // after `ROUTE_PUBLISH_RETRY_MS`; the alarm starts it (`retryRouteReadModel`).
  'armRouteReadModelRetry', 'retryRouteReadModel',
  // K-68 step 3b: the dual-write's flush is kicked by the same return, and drives itself.
  'kickDirectoryMirror', 'settleDirectoryMirror',
  // K-68 step 3c: the backfill runs inside the mirror's flush, and must see the directory quiet.
  'settleDirectoryBackfill', 'directoryBackfillStatus', 'directoryBackfillLimits',
  // K-68: the summary backfill writes nothing here and awaits other objects; it must not hold the directory busy.
  'requestTenantSummaries',
  // K-68 step 3f, part B: the install index's backfill and comparison, the same way.
  'requestInstallProjections', 'compareInstallIndex', 'reprojectTenantInstalls',
  // K-68 step 3d: the comparison runs the same way.
  'settleDirectoryVerify', 'directoryVerifyStatus', 'directoryVerifyLimits',
  'directoryCutoverPreflight',
  // D-78: a directory object's bookmarks and its rewind touch no route.
  'directoryObjectBookmarks', 'rewindDirectoryObject', 'directoryObjectExports', 'restoreDirectoryObject',
]);
for (const name of Object.getOwnPropertyNames(ControlPlaneDO.prototype)) {
  if (ROUTE_KICK_EXEMPT.has(name)) continue;
  const descriptor = Object.getOwnPropertyDescriptor(ControlPlaneDO.prototype, name);
  if (!descriptor || typeof descriptor.value !== 'function') continue;
  const original = descriptor.value as (this: ControlPlaneDO, ...args: unknown[]) => unknown;
  Object.defineProperty(ControlPlaneDO.prototype, name, {
    ...descriptor,
    value: function (this: ControlPlaneDO, ...args: unknown[]): unknown {
      // Counted in and out, so only the OUTERMOST return kicks: a private helper returning inside a
      // transaction (`bumpLifecycleRevision` within `writeAndAudit`) must not start a flush there.
      const leave = (): void => {
        this.routeCallDepth -= 1;
        if (this.routeCallDepth === 0) {
          this.kickRouteReadModel();
          this.kickDirectoryMirror();
        }
      };
      this.routeCallDepth += 1;
      let out: unknown;
      try {
        out = original.apply(this, args);
      } catch (err) {
        leave();
        throw err;
      }
      if (out instanceof Promise) return out.finally(leave);
      leave();
      return out;
    },
  });
}


/**
 * #4134: the admin row of a sign-in a move cleared because the version it serves now may still take a
 * detached delivery's late write: the move's own entry, as a `recordScopeSignIn` from the record to none.
 */
function detachedClearAudit(audit: AdminEntryInput, before: ScopeSignIn): AdminEntryInput {
  return { ...detachedClearEntry(audit), before: { signIn: before }, after: { signIn: null } };
}

/** An admin row as a tenant unit hands it on (`directory-tenant-*.ts`). */
/** An admin row as a cut-over tenant's object takes it, or none. */
const cutoverEntryOf = (audit: AdminEntryInput | undefined): CutoverAdminEntry | null => (audit ? (audit as unknown as CutoverAdminEntry) : null);

const entryOf = (audit: AdminEntryInput): { id: string; [field: string]: unknown } => audit as unknown as { id: string; [field: string]: unknown };

/** The same row before it knows the record: a cut-over tenant's object fills `before` and `after` (`moveScopeIn`). */
function detachedClearEntry(audit: AdminEntryInput): AdminEntryInput {
  return { ...audit, id: ulid(), action: 'recordScopeSignIn' };
}

