import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { LIVE_MODE_HEADER, PROBLEM_CONTENT_TYPE, problemForStatus, toWireFailure as wireFailureOf } from '@substrat-run/contracts';
import { expiresAfter, watchConnection, type WatchedConnection } from './read-signals.js';
import {
  PRODUCTION_ENVIRONMENT,
  accessLogEntry,
  adminLogEntry,
  delegatedReadParams,
  operationSeriesCount,
  opsFailureEntry,
  opsFailureFingerprint,
  issueEntry,
  type FindingEntry,
  type FindingFilter,
  type FindingRuleEntry,
  FRESHNESS_HEARTBEAT_MINUTES,
  sweepRunEntry,
  type FreshnessSpec,
  modelUsageEntry,
  ATTACHMENT_ADDED,
  ATTACHMENT_REMOVED,
  type AttachmentRecord,
  type UploadLinkPolicy,
  type UploadLinkView,
  type BlobStoreHandle,
  createTenantInput,
  domainEvent,
  domainEventInput,
  exportReadInput,
  importBatch,
  pushedImport,
  moduleId,
  importCursorMove,
  type ImportCursorMoved,
  exportsOfManifestJson,
  assertNoBindingShapeBreak,
  assertScopeTypesKept,
  importsOfManifestJson,
  connectionLandingsOfManifestJson,
  connectorsOfManifestJson,
  type ExportBreak,
  type ManifestImports,
  type ManifestConnectionLandings,
  type ManifestConnectors,
  type ExportedBatch,
  type ExportReadInput,
  type ImportBatch,
  type PushedImport,
  type ImportedEvent,
  type ImportResult,
  type ImportState,
  entitlementGrant,
  entitlementGrantInput,
  eventId,
  meterReading,
  platformRequestInput,
  platformRequestId,
  identityLink,
  identityPool,
  instant,
  isSubstratError,
  connection,
  capabilityGrant,
  connectionGrant,
  connectionRevoke,
  connectionGrantRecord,
  connectionSecret,
  systemGrant,
  systemSwitch,
  systemSwitchRecord,
  peerSwitch,
  verticalCaller,
  verticalSlug as verticalSlugOf,
  type Coverage,
  type PeerCoverage,
  type OfferSpec,
  type PeerSpec,
  type PeerSwitch,
  type PeerSwitchResult,
  type VerticalCaller,
  type VerticalResolution,
  subjectRef,
  requestFingerprint,
  createConnectionInput,
  connectLinkFilter,
  connectLinkKey,
  consumeConnectLinkInput,
  mintConnectLinkInput,
  projectedConnectionGrant,
  projectedConnectionKey,
  moduleManifest,
  type ModuleManifest,
  createOrgInput,
  promotionAcknowledgement,
  environmentServeAcknowledgement,
  bindAcknowledgement,
  bindHostnameInput,
  channelHistoryEntry,
  hostnameBinding,
  storedVersionInput,
  AUTO_ADMISSION_NOTE,
  admittedBundleAudit,
  publicReadOfJson,
  routeTarget,
  ROUTE_SCOPE_HOSTNAMES_MAX,
  registerVerticalInput,
  vertical as verticalSchema,
  verticalChannel,
  verticalVersion,
  objectRef,
  entityObjectRef,
  assertModuleEmittableType,
  assertKernelAuthoredType,
  grantRefFromProof,
  org as orgSchema,
  orgMembership,
  principalId,
  resolvedIdentity,
  identityMembership,
  roleDefinition,
  scope as scopeSchema,
  tenant as tenantSchema,
  tenantRole,
  type WrittenAdminAction,
  type AccessLogEntry,
  type CheckSubject,
  type BecomeCapabilityInput,
  type BoundedBecomeMint,
  type BoundedBindLinkMint,
  type CapabilityExchangeOptions,
  type PrincipalBindLinkInput,
  type BoundedBecomeRevoke,
  type BoundedUnbind,
  type BecomeLinkState,
  type PrincipalBecomeCapabilityInput,
  principalBecomeCapabilityInput,
  principalBindLinkInput,
  type Instant,
  type CapabilityExchange,
  type CapabilityFilter,
  type CapabilityId,
  type CapabilityPage,
  type MintedCapability,
  type Connection,
  type ConnectionGrant,
  type ConnectionRevoke,
  type ConnectionFilter,
  type ConnectionId,
  type ConnectionSecret,
  type CreateConnectionInput,
  type ConnectLinkFilter,
  type ConnectLinkKey,
  type ConsumeConnectLinkInput,
  type MintConnectLinkInput,
  type ModuleId,
  type ScheduleSpec,
  type SystemGrant,
  type PeerGrantsStatusEntry,
  type SystemGrantsStatusEntry,
  type SystemSwitch,
  type SystemSwitchResult,
  type AdminLogEntry,
  type OpsFailureEntry,
  type IssueEntry,
  type SweepRunEntry,
  type ModelUsageEntry,
  type ModelUsageSummary,
  type MarkupRow,
  type MarkupRowInput,
  type CapabilityGrant,
  type CreateTenantInput,
  type DomainEvent,
  type DomainEventInput,
  type EventAuthorization,
  type PlatformRequestInput,
  type PlatformRequestId,
  type PlatformRequestEntry,
  type PlatformRequestPage,
  type PlatformRequestFilter,
  type PlatformRequestStatus,
  type PlatformRequestFailure,
  type EntitlementGrant,
  type EntitlementGrantInput,
  type EntitlementView,
  type ProjectedConnectionGrant,
  type ProjectedConnectionKey,
  type EntityRef,
  type MeterReading,
  type CreateOrgInput,
  type IdentityLink,
  type IdentityMembership,
  type IdentityPool,
  type Node,
  type Org,
  type OrgId,
  type PermissionKey,
  type PlatformActorId,
  type OnBehalfOf,
  type PrincipalId,
  type PromotionAcknowledgement,
  type BindHostnameInput,
  type HostnameBinding,
  type StoredVersionInput,
  type RegisterVerticalInput,
  type Vertical,
  type VerticalVersion,
  type ResolvedIdentity,
  type QueryScopeInput,
  type ReadScopeTableInput,
  type RoleAssignment,
  type RoleDefinition,
  type Scope,
  type DirectoryDump,
  type ScopeDump,
  type ScopeDumpInput,
  type ScopeDumpTable,
  mergeDumpPages,
  type ScopeId,
  type ReservedStoreOperation,
  subjectShredReceipt,
  subjectAccessReceipt,
  type SubjectShredReceipt,
  type ScopeQueryResult,
  type ScopeStatus,
  type ScopeTable,
  type DenialFilter,
  type DenialSummary,
  type PermissionDenial,
  type RefusalFilter,
  type RefusalRecord,
  type BeginImpersonationInput,
  type ImpersonationFilter,
  type ImpersonationSession,
  type ImpersonationSessionId,
  type ScopeTablePage,
  type Tenant,
  type TenantId,
  type TenantRole,
  type TenantStatus,
  type TenantStoreHandle,
  type ListPage,
  SCOPE_TABLE_PAGE_DEFAULT,
  SCOPE_TABLE_PAGE_MAX,
  SCOPE_QUERY_ROW_MAX,
  verticalServingState,
  verticalTraceSampling,
  type VerticalTraceSampling,
  deploymentWireAuth,
  callsOfManifestJson,
  outboundOfManifestJson,
  listLimitOf,
  pageOf,
  countedPageOf,
  SCOPE_GATE_REASONS,
  substratError,
  STORE_PROOF_REFUSED,
  assertReplayableDump,
  DUMP_OBJECTS_QUERY,
  dumpObjectsAudit,
  dumpObjectsOf,
  isRuntimeTable,
  type DumpObjectRow,
  replayDumpObjects,
  type DumpObjectsPlan,
  delegatedReadRecord,
  ownerTransferAudit,
  memberChangeAudit,
  peerBindingAudit,
  connectionBindingAudit,
  copyMarkAudit,
  orphanSweepAudit,
  deliveryRedriveAudit,
  facetMoveAudit,
  brokerDeadLetterAudit,
  brokerQueueMoveAudit,
  redrainEventsInput,
  REDRAIN_BATCH,
  type OperationTarget,
  errorCodeOf,
  type EntityHistoryInput,
  type EventCauseInput,
  type EventEffectsInput,
  type EffectsTree,
  type InvocationEventsInput,
  type InvocationEvents,
  type DeadLettersInput,
  type DeadLetter,
  type LifecycleFlowInput,
  type LifecycleFlowResult,
  type OperationSeriesInput,
  type OperationSeriesResult,
  type CauseChain,
  type EventFacetInput,
  type EventFacetResult,
  type HistoryEntry,
  type Page,
  storeDriverDumpPageBytes,
  type AccessLogMethod,
  storeOperationKeyOf,
  OUTSIDE_CONNECTOR_RELEASE_ACTIONS,
  OUTSIDE_RELEASE_HOLDERS_MAX,
  type OutsideReleaseHolders,
  connectionId,
  type PeerBinding,
  studioBuilderAdmission,
  MAIL_IN_PROVIDER,
  studioInstallConfirmation,
  supportGrantInput,
  supportReadInput,
} from '@substrat-run/contracts';
import {
  actorOf,
  asPrincipal,
  assertAllowed,
  assertNoSecret,
  assertPermissionKey,
  CAPABILITY_DDL,
  UPLOAD_LINK_DDL,
  DOWNLOAD_LINK_DDL,
  STORE_PROOF_DDL,
  mintStoreProof,
  redeemStoreProof,
  confirmStoreProof,
  createAttachmentVerbs,
  inspectUploadLink,
  resolveDownloadLink,
  redeemUploadLinkInTransaction,
  redeemOrReplayUploadLink,
  COPY_ORIGIN_DDL,
  ENTITY_STATE_MOVES_DDL,
  CAPABILITY_EXCHANGE_OPERATION,
  CAPABILITY_BECOME_MINT_OPERATION,
  CAPABILITY_BIND_MINT_OPERATION,
  bindLinkMintCheck,
  mintBindLinkAsPrincipal,
  becomeMintCheck,
  mintBecomeCapabilityAsPrincipal,
  revokeBecomeCapabilityAsPrincipal,
  readBecomeLinkStates,
  ENTITY_UNBIND_OPERATION,
  allowedFor,
  unbindEntityHolderBounded,
  capabilityAttachmentWriteRefused,
  capabilityTokenHash,
  createCapabilityVerbs,
  createEntityEdgeVerbs,
  createEntityStateVerbs,
  createTrashedReads,
  CONTINUATION_POSITION_CAP,
  visibleContinuation,
  type ContinuationStore,
  type ContinuationKeys,
  type ContinuationPosition,
  searchStateWhere,
  uncheckedView,
  addStatePlans,
  addUpdatedStampPlans,
  watchUpdatedStamps,
  entityStateMigrations,
  assertNoCallerPurge,
  assertPlatformRequestRoom,
  INTENT_CAPS_BROKER,
  intentCapsLifted,
  isUnreachableParent,
  heldPurgePass,
  purgeDueAt,
  purgeDueOf,
  consumeScheduleDue,
  dueByEventSchedulesOf,
  noteScheduleDue,
  readScheduleDue,
  scheduleDueAt,
  type DueSchedule,
  purgeHeldBy,
  lifecycleRefusal,
  scopeNotHeldRefusal,
  type PurgeGateFacts,
  type PurgeDueSchedule,
  type PurgePass,
  purgeOnlyKeysOf,
  purgeReportOf,
  purgeStillDue,
  refuseTrashedTarget,
  assertBoundOperations,
  checkHeldOperationsOf,
  countChecks,
  noteUncheckedCompletion,
  assertReadsTogether,
  READ_TOGETHER_LIMITS,
  runReadsTogether,
  sharedReadChecksOf,
  answerToken,
  emptyRecord,
  isUpgradeRequest,
  judgeReadAnswers,
  markOutsideMembers,
  outsideGate,
  readTableSchema,
  stillClean,
  ReadSignalSession,
  WriteNotes,
  READ_SIGNAL_CLOSE,
  READ_SIGNAL_LIMITS,
  READ_SIGNALS_VERSION,
  type AcceptedReadSignals,
  type CheckedAt,
  type LiveUpgradeRequest,
  type ReadRecord,
  type ReadRecorder,
  type ReadSignalLimits,
  type ReadSignalPeer,
  type ReadSignalRun,
  type ReadTable,
  type ReadTogetherLimits,
  type SignalSocket,
  type SocketState,
  type TableSet,
  type TogetherFailure,
  type WatchedCheck,
  type HeldCursors,
  type ReadTogetherOptions,
  type TogetherAnswer,
  type TogetherRead,
  type CheckTally,
  registerTrashTargets,
  runPurgePass,
  withheldKeysFor,
  capCoverage,
  assertDelegatedRead,
  delegationCeilingOf,
  delegationThroughBindings,
  callRolesOf,
  withCallRoles,
  delegationStampOf,
  outsideCeiling,
  heldKeysOf,
  parseScopeDelegation,
  type ScopeDelegation,
  statefulTablesOf,
  afterMigration,
  afterRuntimeDdl,
  derivesAnything,
  repairDerivedObjects,
  StateColumnLost,
  type DerivedPlans,
  type EntityStatePlan,
  type UpdatedStampPlan,
  exchangeCapability as exchangeCapabilitySecret,
  exchangeBecomeLinkById,
  type CapabilityExchangeDeps,
  guardSecrets,
  mintBecomeCapability,
  plausibleSessionToken,
  readCapabilityPage,
  redactSecrets,
  redactSecretText,
  moduleLog,
  consoleLogSink,
  type ModuleLogSink,
  asyncInvocationId,
  asyncLinePass,
  consoleInvocationLineSink,
  type AsyncLinePass,
  type InvocationLineSink,
  resolveCapabilitySession,
  revokeCapabilityAsPlatform,
  assertReadOnlyQuery,
  attachmentBlobKey,
  attachmentSha256,
  isSizedByteStream,
  knownLengthStream,
  openAttachmentByteStream,
  putAttachmentBytes,
  type IncrementalSha256,
  type SizedByteStream,
  refuseEntitlement,
  requiredEntitlementFor,
  type OperationEntitlement,
  foldMeterReading,
  guardSpine,
  guardSqlLimits,
  DO_SQL_LIMITS,
  tooManyResultColumns,
  tooManyTableColumns,
  parseValidationRecords,
  readableScopes,
  resolveScopeRecord,
  ulid,
  ISSUE_RETENTION_DAYS,
  telemetryRetentionStatements,
  FINDINGS_DDL,
  ATTACHMENT_BYTES_SQL,
  SCOPE_STORAGE_DDL,
  forgetScopeStorage,
  listScopeAttachmentStorageRows,
  retireScopeStorage,
  listScopeStorageAttemptRows,
  listScopeStorageRows,
  listScopeStoreStorageRows,
  pruneScopeStorageRows,
  recordScopeStorageRows,
  readBoundedTenantStorageGauge,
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
  recordScopeObjectRow,
  scopeObjectsDueRows,
  type CostDayFilter,
  type CostDayTotals,
  type CostDayTotalsFilter,
  type CostDayReadInput,
  type CostContainersInput,
  type CostRollupDayFilter,
  type ScopeObjectReadInput,
  METER_DAYS_DDL,
  DIRECTORY_LAKE_DDL,
  ACCESS_SUMMARY_METHOD,
  AccessSummary,
  openAccessSummary,
  ackDirectoryOutbox,
  ensureDirectoryLakeTriggers,
  advanceDirectoryLakeArchiveBackfill,
  advanceDirectoryLakeBackfill,
  pruneDirectoryLakeWindow,
  readDirectoryLakeBackfill,
  readDirectoryLakeCensus,
  readDirectoryLakeCapture,
  readDirectoryOutbox,
  ADMIN_ARCHIVE_KEYS_DDL,
  adminArchiveKeyRecords,
  isAdminArchiveOwner,
  setDirectoryLakeCapture,
  type DirectoryLakeCaptureResult,
  STALE_SCOPES_DDL,
  listStaleScopeRows,
  listStaleScopeTakeRows,
  recordStaleScopeRows,
  type StaleScopeFilter,
  type StaleScopeTakeFilter,
  type StaleScopeTakeInput,
  VERTICAL_OWNERS_BACKFILL,
  VERTICAL_OWNERS_DDL,
  closeVerticalOwnerRow,
  listVerticalOwnerRows,
  openVerticalOwnerRow,
  verticalOwnerNow,
  listMeterDayRows,
  listMeterDayTakeRows,
  pruneMeterDayRows,
  recordMeterDayRows,
  type MeterDayFilter,
  type MeterDayTakeFilter,
  type MeterDayTakeInput,
  CONNECT_LINKS_DDL,
  OUTSIDE_CONNECTOR_HOLD_DDL,
  OUTSIDE_CONNECTOR_RELEASES_DDL,
  SCOPE_STUDIO_ADMISSIONS_DDL,
  readStudioAdmission,
  adminRecordCatchUpsOf,
  ALL_ADMIN_RECORD_CATCH_UPS,
  readOutsideConnectorReleases,
  beginOutsideConnectorStartIn,
  endOutsideConnectorStartIn,
  outsideConnectorStartsPendingIn,
  outsideReleaseHoldersIn,
  settleOutsideConnectorDeliveryIn,
  consumeConnectLinkRow,
  insertConnectLink,
  listConnectLinks as listConnectLinkRows,
  readConnectLink,
  restoreConnectLinkRow,
  revokeConnectLinkRow,
  type ConnectLinkAudit,
  createFindingRule,
  findingOfOpsFailure,
  findingOfSweepRun,
  pruneFindings,
  listFindingRules,
  listFindings,
  observeFinding,
  revokeFindingRule,
  setFindingStatus,
  type FindingAudit,
  SUPPORT_GRANTS_DDL,
  giveSupportGrant,
  listSupportGrants,
  openSupportRead,
  revokeSupportGrant,
  type SupportGrantAudit,
  type FindingPruneReport,
  assertRowLimit,
  assertRowOffset,
  type TelemetryPruneReport,
  OPS_FAILURE_RETENTION_DAYS,
  SWEEP_RUN_RETENTION_DAYS,
  SWEEP_RUNS_INTENT_INDEX,
  sweepRunsIntentHasKind,
  CONNECTIONS_LIVE_INDEX,
  connectionsLiveIndexHasOwner,
  type FreshnessReport,
  type FreshnessRegistration,
  type AccessLogFilter,
  type AttachmentUploadInput,
  type AuditLogFilter,
  type OpsFailureFilter,
  type OpsFailureInput,
  type IssueFilter,
  type SweepRunFilter,
  type SweepRunInput,
  type ModelUsageFilter,
  type ModelUsageInput,
  type ModelUsageWindow,
  type ModelUsagePricing,
  BUILD_USAGE_RETENTION_DAYS,
  type BuildUsageInput,
  type TenantBuildUsageFilter,
  type TenantBuildUsageRow,
  type TenantModelUsageMeterFilter,
  type TenantModelUsageMeterRow,
  MODEL_USAGE_RETENTION_DAYS,
  foldModelUsage,
  type BlobStoreProvisionInput,
  type BlobStoreRecord,
  type AttachmentOpenOptions,
  type OpenedAttachment,
  type OpenedAttachmentStream,
  type ScopeAttachments,
  type TenantBlobStore,
  type ConsumerHandler,
  type ExecutorDeadLetter,
  type ExecutorDrainReport,
  type MigrateScopeOutcome,
  type MigrationFrontier,
  type ExecutorHandler,
  type ExecutorOutcome,
  type ExecutorRetryPolicy,
  type ExecutorScope,
  backoffAt,
  platformRequestHistoryQuery,
  platformRequestOf,
  readPendingPlatformRequest,
  readPendingPlatformRequestPage,
  type PlatformRequestRawRow,
  PLATFORM_REQUEST_COLUMNS,
  PLATFORM_REQUEST_REDACTION_SQL,
  platformRequestRedactionParams,
  platformRequestRedactionQuery,
  intentPayloadCarriesSubject,
  redactSubjectJobRuns,
  eraseSubjectFromModules,
  readSubjectPage,
  moduleRowsErased,
  moduleErasurePlan,
  type ModuleErasurePlan,
  redactSubjectScopeText,
  redactSubjectDirectoryText,
  ISSUE_EXEMPLAR_OWNER_BACKFILL_SQL,
  issueExemplarOwner,
  type RedactionSql,
  JOB_RUN_PATCH_SQL,
  JOB_RUN_CLAIM_SQL,
  JOB_RUN_RENEW_SQL,
  JOB_RUN_BEGIN_SQL,
  JOB_RUN_MISS_SQL,
  JOB_RUN_MISS_SETTLE_SQL,
  admissionMissOutcome,
  JOB_STEP_RECORD_SQL,
  JOB_PASS_OPEN_SQL,
  JOB_PASS_STAMP_SQL,
  JOB_PASS_LIST_SQL,
  jobPassOf,
  jobPassPageArgs,
  type JobPass,
  type JobPassOpen,
  type JobPassPage,
  type JobPassRow,
  JOB_LEASE_EXPIRED_NOTE,
  assertLeaseMs,
  DELIVERY_ERROR_REDACTION_SQL,
  REDACTED_DELIVERY_NOTE,
  seatScopeTuple,
  applyScopeRoleChange,
  changeScopeRole,
  revokeScopeRoles,
  scopeRoleHolders,
  type RoleBound,
  type ScopeRoleHolder,
  assertModuleDeclared,
  noteDeclaredKeys,
  noteReservedKeys,
  dumpRoleRefusal,
  reservedGrantRefusal,
  reservedRoleDefinitionRefusal,
  reservedRoleRefusal,
  reservedShapeRefusal,
  SCOPE_SEATED_ROLES_SQL,
  SEAT_HOLDING_SCOPE_STATUSES,
  TENANT_SEATED_ROLES_SQL,
  type RoleState,
  type DeclaredPermissions,
  admitImport,
  bindingReleases,
  boundContractsOfApp,
  keysStillNeeded,
  stampReleased,
  type ImportHandler,
  admitPeer,
  applyContractBindings,
  personalWithheldFrom,
  withoutPersonal,
  boundOfferedKeys,
  PERSON_CONTRACT_OFFER,
  boundToPeerDeclarations,
  collectOffers,
  contractBindingTargetsIn,
  contractBindingsToIn,
  withPersonalUses,
  withPersonalUsesOfTargets,
  contractsColumnAfter,
  peopleColumnAfter,
  contractsColumnOf,
  peerBindingOf,
  peerCallerAt,
  collectPeers,
  peerSeats,
  resolveVerticalInstanceFrom,
  resolvePeerInstanceFrom,
  peerVerticalSpellings,
  peerBindingFor,
  peerBindingGoneMessage,
  peerBindingHeldMessage,
  peerBindingWrite,
  contractListOf,
  isBoundPeerTarget,
  type PeerTenant,
  type VerticalInstanceCandidate,
  type OfferDeclarations,
  type PeerDeclarations,
  peerGrantsStatus,
  systemGrantsStatus,
  systemScheduleState,
  systemSwitchedOff,
  systemSwitchedOffMessage,
  tenantSystemSwitchedOffMessage,
  PEER_SWITCHES_DDL,
  PEER_BINDINGS_DDL,
  APP_ENVIRONMENTS_DDL,
  ENVIRONMENT_SECRETS_DDL,
  assertEnvironmentSetting,
  environmentSecretsIn,
  environmentSettingAudit,
  openEnvironmentSecretRows,
  setEnvironmentSecretIn,
  claimEnvironmentServeIn,
  defineEnvironmentIn,
  ENVIRONMENT_SCRIPT_JOIN_SQL,
  environmentPeerResolutionIn,
  environmentsOf,
  homeParentOf,
  homeScopeIn,
  secondHomeRefusal,
  releaseEnvironmentServeIn,
  removeEnvironmentIn,
  setEnvironmentServingIn,
  environmentServeChangeAudit,
  environmentBindRefusalIn,
  setEnvironmentEffectsIn,
  setEnvironmentPeerRecordingIn,
  setEnvironmentConnectorRecordingIn,
  setEnvironmentPeerPairIn,
  setEnvironmentSettingIn,
  scrubbedPeerRecordingOf,
  connectionReachIn,
  environmentRecordedConnectorIn,
  openedRecorded,
  recordedConnectorFetch,
  sealingKeysForReach,
  deliveryEnvironmentIn,
  environmentOfScopeIn,
  SWITCH_OWED_DDL,
  DEPENDENT_ERASURES_DDL,
  DEPENDENT_ERASURE_DUE_SQL,
  DEPENDENT_ERASURE_HOLD_SQL,
  DEPENDENT_ERASURE_OWE_SQL,
  DEPENDENT_ERASURE_SETTLE_SQL,
  nextDependentErasureAt,
  SWITCH_FENCES_DDL,
  TABLE_OWNERS_DDL,
  assertMigrationLeavesLedgerAlone,
  recordOwnershipSteps,
  runMigrationStatements,
  executableSqlStatements,
  blankSqlComments,
  recordWriteSuperseded,
  switchFencesOf,
  switchSupersededMessage,
  SWITCH_KINDS,
  SYSTEM_SWITCHES_DDL,
  forgetSwitchesOf,
  listSystemSwitchRecords,
  moveSwitch,
  reassertActionOf,
  reassertEntry,
  reassertOffRow,
  recordSwitchedOff,
  recordSwitchedOn,
  restoreSwitchRecord,
  scopesSwitchedOffFor,
  switchActionOf,
  switchAuditSubject,
  recordAuditOutcome,
  auditedCapabilityRevoke,
  auditedScopePermissionWrite,
  auditWarningOf,
  switchNotFoundMessage,
  switchRecordsOf,
  switchedOffOf,
  switchesBackfillSqlOf,
  switchesTableExists,
  tenantHeldOf,
  tenantHoldsGrant,
  inUnitMovesToAudit,
  staleCarryRevertRow,
  staleCarryReverts,
  withRecorded,
  VERSION_MIGRATIONS_DDL,
  VERTICAL_SCOPE_STORES_DDL,
  forgetVerticalScopeStores,
  DEPLOYMENT_WIRE_AUTH_DDL,
  WIRE_DOWN_CHANNEL_CATCH_UP_SQL,
  readWireDownChannel,
  assertWireAuthFilter,
  deploymentWireAuthOf,
  forgetVerticalWireAuth,
  wireAuthAccessTarget,
  writeDeploymentWireAuth,
  indexVersionScopeStores,
  driverDeclarationsOf,
  verticalScopeStoresOf,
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
  recordStoreDriverReleaseIn,
  recordStoreDriverRevokeWalkIn,
  releaseStoreDriverHoldIn,
  revokeStoreDriverReleaseIn,
  liveStoreDriverApprovalIn,
  storeDriverApprovalsIn,
  storeDriverRevokeWalkIn,
  storeDriverReleaseIn,
  storeDriverStateIn,
  storeDriverRolloutPendingIn,
  storeDriverRolloutWalkedIn,
  splitManifestMigrations,
  splitVersionMigrationsBatch,
  versionMigrationsOf,
  versionMigrationsExtractedOf,
  recordVersionMigrationsExtracted,
  deriveVersionMigrationDigest,
  deploymentPage,
  versionSummary,
  publishedMigrationDigest,
  migrationChangeRefusal,
  writeVersionMigrations,
  type SystemSwitchReassert,
  type SystemSwitchReassertOptions,
  type SystemSwitchRecordFilter,
  type SwitchKind,
  type SwitchRecordPrior,
  type SwitchOutcome,
  type SwitchSql,
  OUTBOX_PRUNED_DDL,
  streamPosition,
  rowSequencesOf,
  outboxSubscribersOf,
  pruneDrainedOutbox,
  pruneInputOf,
  type PeerGrantsRow,
  type SystemGrantsEntry,
  type PlatformRequestRedactionCandidate,
  denialListQuery,
  refusalListQuery,
  mapRefusalRow,
  type RefusalDbRow,
  denialSummaryQuery,
  denialTotalsQuery,
  DENIAL_WINDOW_QUERY,
  mapDenialRow,
  mapDenialSummaryBuckets,
  type DenialRow,
  type DenialWindowRow,
  IMPERSONATION_COLUMNS,
  IMPERSONATION_DDL,
  ImpersonationRefused,
  assertImpersonationAdmitted,
  assertImpersonationWrites,
  assertModuleEnqueueableKind,
  assertSessionUsable,
  impersonationByIdQuery,
  impersonationListQuery,
  impersonationRowValues,
  impersonationStampOf,
  mapImpersonationRow,
  newImpersonationSession,
  type ImpersonationRow,
  resolveRetryPolicy,
  executorOutcomeOf,
  isDeliveryRefusal,
  refusalJournalText,
  membershipFencesBackfillSql,
  MEMBERSHIP_FENCES_DDL,
  membershipFencesTableExists,
  MEMBERSHIP_FENCE_SINCE_SQL,
  RAISE_MEMBERSHIP_FENCE_SQL,
  memberAddedAudit,
  orgChangeBound,
  tenantCoverage,
  type MembershipChangeResult,
  isSecretBoxConfigured,
  unconfiguredSecretBox,
  createSubjectKeys,
  guardSecretBox,
  OLDEST_WRAPPED_SECRET_SQL,
  SECRET_BOX_CANARY_DDL,
  SECRET_BOX_CANARY_ID,
  secretBoxCanaryPreflight,
  secretBoxCanaryReceipt,
  type SecretBoxCanaryMode,
  type SecretBoxCanaryPreflightReport,
  generateSealingKeyPair,
  noSealingKeyMessage,
  openSealed,
  sealTo,
  ConnectionSealingKeyUnavailableError,
  type SubjectKeys,
  type ConnectorContext,
  type ConnectorHandler,
  type ConnectorOptions,
  type Clock,
  type FetchLike,
  type SecretBox,
  type GuardPredicate,
  type HostAdmin,
  type ReconcileOutcome,
  type ModuleRegistration,
  type OperationContext,
  type OperationHandler,
  PermissionDenied,
  type Holdings,
  type PermissionChecker,
  type ProvisionScopeInput,
  type RoleFilter,
  type ScheduleRegistration,
  type ScheduleRunReport,
  type ScheduleTick,
  type ScopedSql,
  type ScopeFilter,
  type ScopeListing,
  type ScopeHost,
  type ScopeStub,
  type PersonScopeOptions,
  type ScopeStubOptions,
  type SqlMigration,
  type SqlValue,
  type TenantRelationalStore,
  type TenantStoreProvisionInput,
  type TenantStoreRecord,
  createAtomic,
  type RunSub,
  NotSearchable,
  NotListable,
  listIndexMigrations,
  listIndexPlans,
  listQuery,
  cursorOf,
  moduleMigrations,
  MIGRATION_DIGEST_FENCE_DDL,
  MIGRATION_DIGEST_MARK_LEGACY,
  assertJournalDumpCoherent,
  assertMigrationSql,
  migrationDivergence,
  migrationFailedError,
  migrationSetDivergence,
  migrationSteps,
  planMigrations,
  type MigrationPlan,
  type MigrationStep,
  type ListIndexPlan,
  type PageParams,
  isSearchIndexTable,
  rowCountTable,
  searchIndexMigrations,
  searchIndexPlans,
  searchLimit,
  searchMatchExpression,
  searchQuery,
  type SearchHit,
  type SearchIndexPlan,
  type SearchOptions,
  type AttachmentExtractor,
  type AttachmentTextBounds,
  ATTACHMENT_TEXT_DDL,
  ATTACHMENT_CONDEMNED_DDL,
  ATTACHMENT_SWEEP_LICENCE_DDL,
  ATTACHMENT_SWEEP_LICENCE_TABLE,
  clearOrphanSweepLicence,
  condemnLicensedOrphanAttachments,
  consumeOrphanSweepLicence,
  licensedOrphanIds,
  recordOrphanSweepLicence,
  refuseUnlicensedOrphanSweep,
  fenceAttachmentSweep,
  refuseCondemnedAttachment,
  refuseCondemnedInDump,
  rowlessAttachmentIds,
  sweepOrphanAttachments,
  missingAttachmentStore,
  SETTLED_COPY_STATES,
  unsettledCopyRefusal,
  type OrphanSweepReport,
  type OrphanSweepRequest,
  assertAttachmentExtractors,
  resolveAttachmentTextBounds,
  assertJobRegistrable,
  attachmentRecordOfRow,
  attachmentTextJob,
  enqueueAttachmentText,
  ATTACHMENT_TEXT_BACKFILL_JOB,
  ATTACHMENT_TEXT_JOB,
  ATTACHMENT_TEXT_RECHECK_JOB,
  kernelJobFor,
  queueAttachmentTextBackfill,
  startAttachmentTextBackfill,
  attachmentTextBackfillJob,
  attachmentExtractorSetKey,
  attachmentTextRecheckJob,
  readAttachmentTextRecheckPage,
  requeueUnsupportedAttachmentText,
  startAttachmentTextRecheck,
  reconcileAttachmentText,
  recordAttachmentText,
  searchAttachments,
  entityVersionQuery,
  entityVersionOf,
  assertIfMatch,
  OUTBOX_ENTITY_INDEX,
  ENTITY_SEQ_SQL,
  entitySeqParams,
  SCHEDULE_STATE_DDL,
  SCHEDULE_STATE_REBUILD,
  scheduleStateHasKind,
  VERTICAL_EVENTS_DDL,
  EXPORT_HOPS_SQL,
  emptyImportResult,
  type RelayScopeDoors,
  IMPORT_CURSORS_SQL,
  IMPORT_CURSOR_OF_SQL,
  OUTBOX_MARK_SQL,
  emittedSinceQuery,
  emittedReportOf,
  EMITTED_REPORT_CAP,
  noteTransitionInto,
  withTransitions,
  type TransitionTally,
  type EmittedReport,
  exportedSinceQuery,
  IMPORT_CURSOR_ADVANCE_SQL,
  IMPORT_RECORD_SQL,
  moveImportCursor,
  importCursorSourceOf,
  exportBreaksOf,
  exportBreakRefusal,
  assertPromoteReviewCurrent,
  promoteRaceRefusal,
  servingRaceRefusal,
  autoAdmittedProdRefusal,
  listedPromoteRefusal,
  rebindRaceRefusal,
  SERVES_NOW_CONDITION,
  SERVES_NOW_PREDICATE,
  servesNowParams,
  migratesFrom,
  servedFromRow,
  servesAsFrom,
  type ExpectedServing,
  type ReviewedVersion,
  bindExportBreaksOf,
  bindExportBreakRefusal,
  scopeMoveOf,
  runningVersionOf,
  isPrimaryScope,
  PROVISIONED_VERSIONS_SQL,
  installsReconciledOf,
  strandJudgmentsOf,
  provisionedVersionsParams,
  boundShapesColumn,
  boundShapesOfColumn,
  installReconciled,
  type InstallsReconciled,
  type ServingPointer,
  CrossVerticalRegistry,
  exportReadPlan,
  EXPORT_PREVIOUS_SQL,
  exportDue,
  exportReadQuery,
  planExportBatch,
  withheldNote,
  type ExportRow,
  WIRE_NONCE_DDL,
  WIRE_NONCE_FULL,
  claimWireNonceIn,
  isWireNonceTable,
  JOB_RUN_DDL,
  JOB_RUN_DUE_AT,
  jobRunListLimit,
  jobRunOf,
  runDueJobRuns,
  startJobRun,
  assertWaitsNameProcesses,
  createJobVerbs,
  declaredJobsOf,
  assertProcessReplay,
  processDelegationOf,
  processRunStatusFor,
  startedUnderOf,
  jobRunEndedOutbox,
  closeJobPass,
  loseSettledJobPasses,
  loseVanishedJobPasses,
  recordJobPassEgress,
  type JobPassEndedStamp,
  type JobPassSql,
  jobRunLedgerOutbox,
  JOB_LEDGER_READ_SQL,
  JOB_STEP_RECORDS_MAX,
  JOB_STEPS_DROP_SQL,
  type JobLedgerRow,
  PROCESS_NO_STARTER_NOTE,
  processStarterSubject,
  processStepRefusal,
  assertProcessApproval,
  assertProcessUnchanged,
  refuseHeldEntity,
  watchHeldTarget,
  type ProcessAnswerTally,
  survivingChanges,
  totalChanges,
  type ProcessPass,
  type ProcessPassHooks,
  type DeclaredJob,
  type JobDeclarations,
  type JobDriveReport,
  type JobDueKey,
  type JobHandler,
  type JobRun,
  type JobRunFilter,
  type JobRunKey,
  type JobRunPatch,
  type JobRegistration,
  type JobRunClaim,
  type JobRunRow,
  type JobRunStore,
  type JobStepRow,
  type StartJobRunInput,
  type EntityVersion,
  type EntityVersionRow,
  type InvokeOptions,
  IDEMPOTENCY_DDL,
  REFUSALS_TABLE_DDL,
  REFUSALS_INDEX,
  refusalInsert,
  refusalOf,
  markGuardRefusal,
  REFUSALS_REBUILD,
  refusalsAdmitGuards,
  assertIdempotencyKey,
  idempotencyLookupQuery,
  idempotencyPruneStatement,
  idempotencyRecordStatement,
  idempotencyOptedOutMessage,
  replayFor,
  globalFetch,
  fetchLikeOf,
  deadlineFetch,
  createUlid,
  type UlidMint,
  type IdempotencyRow,
  facetEvents,
  readHistory,
  walkEventCause,
  walkEventEffects,
  assertRedrainWindow,
  readInvocation,
  readDeadLetters,
  readLifecycleFlow,
  readOperationSeries,
  domainEventOf,
  readUndrainedOutbox,
  undrainedEventsOf,
  undrainedOffsetOf,
  type UndrainedEvents,
  connectorCallRecord,
  noopConnectorCallRecorder,
  recordConnectorCall,
  settleConnectionUse,
  type ConnectionUseOutcome,
  type ConnectorCallRecorder,
  unknownRoleError,
  type ConsumerDelivery,
  type StoreStub,
  type ScopeStoreStubOptions,
  callReservedStoreOperation,
  storesFencedRefusal,
  readStoreDump,
  writeStoreDump,
  type ReservedStoreResult,
  callScopeStore,
  observeStoreCall,
  proofCheckedStoreInvoke,
  storeOnBehalfUnverifiable,
  payerSql,
  replayStoreErasures,
  scopeStoreLifecycleOf,
  scopeStoreRunnersOf,
  type AppliedMigration,
  type ScopeStoreHostOptions,
  type ScopeStoreLifecycle,
  type ScopeStoreRunner,
  type StoreErasureReplay,
  versionRetirementJudgement,
} from '@substrat-run/kernel';
import { callTraceIdOf, handoffOutcome, reportHandoff, traceIdOf, type BrokerMessage, type BrokerTelemetrySink } from '@substrat-run/kernel';
import { readPersonProfile, type PersonProfileReader } from '@substrat-run/kernel';
// #2993: the modules a scope of each declared type runs, and the type a provision fixes.
import {
  childCallerActor,
  childDoorRefusal,
  appStoreProofMinter,
  childStoreCallerActor,
  isAppStoreProofMinter,
  childScopeRefusal,
  directAccessRefusal,
  HOME_SCOPE_TYPE,
  operationNotInScopeType,
  parentlessScopeRefusal,
  provisionedParent,
  provisionedScopeType,
  scopeTypePlanOf,
  scopeTypePlanOfManifest,
  scopeTypeRoleRefusal,
  scopeTypeRuns,
  type ChildScopeCaller,
  type ScopeTypePlan,
} from '@substrat-run/kernel';
import { currentTraceparent } from '@substrat-run/kernel/invocation-line';
import {
  attributedView,
  delegatedRevokeSql,
  writeExplicitTupleIn,
  grantEntityShapeIn,
  shapeTopUpBatch,
  topUpEntityGrantShapes,
  settlePlatformRequestIn,
  type PlatformRequestSettle,
} from '@substrat-run/kernel';
import {
  assertSameAttachmentGate,
  attachmentGateOf,
  decideAttachmentRemove,
  type AttachmentGate,
} from '@substrat-run/kernel';
import {
  DIRECTORY_CLAIMS_DDL,
  DIRECTORY_CROSSINGS_DDL,
  oneDatabaseDirectoryObjects,
  type DirectoryObjects,
} from '@substrat-run/kernel';
import { canonicalInstant, type ConnectionNamedBy } from '@substrat-run/kernel';
import {
  advanceMarks,
  handoffQueries,
  eventsOwed,
  NEWEST_EVENT_SQL,
  pastUnowedEvents,
  messagesOf,
  senderDeliveryOf,
  type DeliveryBroker,
  type HandoffMarks,
  type SenderDeliveryIndex,
} from '@substrat-run/kernel';
import {
  intentStateOf,
  intentStateQuery,
  eventLakeStateOf,
  eventLakeStateQuery,
  type EventLakeState,
  type DeliveryMode,
  type HandOffOptions,
  type IntentState,
} from '@substrat-run/kernel';
import {
  MARKUP_INSERT_SQL,
  MARKUP_SELECT_FOR_TENANT_SQL,
  MARKUP_SELECT_SQL,
  markupRecordValues,
  markupScheduleOf,
  newMarkupRow,
  type MarkupScheduleRecord,
} from '@substrat-run/kernel';
import { prePromoteSnapshotExpiresAt, jobSystemKeysOf, platformCalledOfferKeysOf, platformCalledOffererOf, containerPassRegistration, type ContainerPassLauncher, type SystemAttachments } from '@substrat-run/kernel';
import { breakingWithinMajorRefusal, earlierMajorReleaseTarget, earlierMajorsOf, releasedEarlierMajorJson, releaseWithinMajorRefusal, SCRIPT_SERVING_VERSION_SQL, supersededMajorsJson } from '@substrat-run/kernel';
import { classify as classifyRelease } from '@substrat-run/model-view/bump';
import {
  ADMIN_LOG_INDEXES_SQL,
  SETTLE_INTENT_SQL,
  SETTLE_OUTCOME_SQL,
  settleOutcomeParamsOf,
  readAuditedOperations,
  unknownOutcomeOf,
  type AuditedOperationSqlRow,
  type SettleIntentRow,
} from '@substrat-run/kernel';
import { INERT_SCOPE_REASON, isPrimaryScopeRow, normalizeUploadMediaType, type RedeemedUploadLink, type UploadLinkRedeemInput, type UploadTarget } from '@substrat-run/kernel';
import { opsFailureReferenceWhere } from '@substrat-run/kernel';
import {
  COPY_BACKFILL_SCOPE_SQL, COPY_BACKFILL_SQL, COPY_BACKFILL_SUPERSEDE_SQL, COPY_CLAIM_SQL, expiredScopeCopiesQuery, COPY_MOVE_RENEW_SQL, copyMoveRenewParams, PENDING_COPY_KEEP_ALIVE_SQL, pendingCopyKeepAliveParams, copyBackfillParams, copyBackfillRefusal, type CopyBackfillScopeRow, type ErasureEpochStamp, SUBJECT_ERASURE_CLAIM_SQL, subjectErasureClaimParams, type SubjectErasureFence, type ScopeCopyBackfillResult, COPY_MOVE_CONFIRM_SQL, COPY_MOVE_LIVE_PREDICATE, SCOPE_COPY_LEASE_MS,
  SCOPE_SCRIPT_COPY_COLUMNS, copyMoveConfirmParams, copyMoveLiveParams, scopeScriptCopyOf,
  type ScopeCopyMoveConfirmation, type ScopeScriptCopyRow,
} from '@substrat-run/kernel';
import { GRANT_CHILDREN_INDEX_DDL, SHAPE_MARKER_INDEX_DDL, grantedEntitiesForContext, type ShapeCursor } from '@substrat-run/kernel';
import { LEGACY_SCOPE_ROWS_BACKFILL, assertSpineTablesBuilt, capabilitiesForLoad, dumpRowsInsert, isSpineTable, loadDirectoryDump, repointScopeGrants, settleCopiedWork, emittedHere, spineColumnAdditions } from '@substrat-run/kernel';
import { ScopeActor } from './actor.js';
import { createTupleChecker, directoryTenantReader } from './checker.js';
import { decidedByOf, entityString, forgetInvocationTrace, invocationTrace, tracedSql } from './trace.js';

export { scopeStoreRunnersFor } from './scope-store-runners.js';
export { InProcessDeliveryBroker, type InProcessDeliveryBrokerOptions, type InProcessSubscription } from './delivery-broker.js';
export { relayEdgeSubscription, type RelayEdge } from './relay-edges.js';
export { devMailOutbox, MAIL_OUTBOX_ENV, type DevMailOutbox, type DevMailOutboxOptions, type OutboxNode } from './dev-mail-outbox.js';
export {
  devConnectorNetwork,
  devConnectorProfiles,
  DEV_PROFILE_ENVIRONMENT,
  DEV_RECORDING_FILE,
  type DevConnectorNetwork,
  type DevConnectorNetworkOptions,
  type DevConnectorProfile,
  type DevConnectorProfiles,
  type DevConnectorProfileTarget,
} from './dev-connector-network.js';

/**
 * A fault in the database itself (full, corrupt, I/O), as opposed to one statement failing.
 * The #1764 backfill logs and opens past a failed batch, but never past one of these.
 */
export function isStorageFault(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^SQLITE_(FULL|CORRUPT|IOERR|NOTADB)/.test(code);
}

/**
 * #1864: the kernel's own events (attachments, capability exchanges) written through the
 * context an operation runs in, WITHOUT `ctx.emit`'s refusal of kernel-authored types. Keyed
 * by the context object and never exported, so module code — which can reach `ctx` but not
 * this map — cannot write one. Registered as each context is built.
 */
/** #3540: what `purgeDueAt` needs of a purge schedule. Called only on a schedule that has `purge`. */
function purgeDueScheduleOf(schedule: ScheduleSpec): PurgeDueSchedule {
  return { operation: schedule.operation, entityType: schedule.purge!.entityType, everyMinutes: schedule.cadence.everyMinutes };
}

const kernelEmitters = new WeakMap<OperationContext, (event: DomainEventInput) => void>();

/**
 * Node's running SHA-256 (#2498), for a streamed upload — the kernel's `putAttachmentBytes` takes
 * it. `node:crypto` because Web Crypto has no running digest, and hashing the written file
 * afterwards would read it whole into memory, which is what streaming is for.
 */
function nodeSha256(): IncrementalSha256 {
  const hash = createHash('sha256');
  return {
    update: (chunk) => {
      hash.update(chunk);
    },
    hex: async () => hash.digest('hex'),
  };
}

/**
 * Write a sized stream to `path` one chunk at a time (#2498), so the file is never held whole,
 * held to its declared length as the store contract says: a stream that carries more or fewer
 * bytes leaves no file.
 */
async function writeStreamToFile(path: string, body: SizedByteStream): Promise<void> {
  const reader = knownLengthStream(body).getReader();
  const fd = openSync(path, 'w');
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) writeSync(fd, value);
    }
  } catch (err) {
    rmSync(path, { force: true });
    throw err;
  } finally {
    closeSync(fd);
  }
}

/**
 * A dropped stream's file handle, closed when the stream is collected (#2514): a consumer that neither
 * reads a stream to its end nor cancels it would otherwise hold the handle for the life of the process.
 * Best effort, since collection has no deadline; reading or cancelling is what closes it promptly.
 */
const unreadFiles = new FinalizationRegistry<{ close(): void }>((handle) => handle.close());

/**
 * The file at `path` as a stream read 64 KiB at a time as it is pulled (#2514), with its size, or
 * `null` when there is no such file. The file is opened here, so a key removed after the open is still
 * read whole from the open handle, and closed once the stream ends, errors or is cancelled, or (best
 * effort) once a stream nobody finished is collected.
 *
 * With `range` (#3139), only `range.length` bytes from `range.offset`; `size` is still the whole file's.
 */
function fileStream(
  path: string,
  range?: { offset: number; length: number },
): { stream: ReadableStream<Uint8Array>; size: number } | null {
  const CHUNK = 64 * 1024;
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (err) {
    // Removed between the read gate and here: the same answer as a key that was never there.
    if ((err as { code?: string }).code === 'ENOENT') return null;
    throw err;
  }
  const size = fstatSync(fd).size;
  let closed = false;
  const handle = {
    close: () => {
      if (!closed) closeSync(fd);
      closed = true;
    },
  };
  const close = handle.close;
  let position = range?.offset ?? 0;
  let left = range?.length ?? size;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        try {
          const want = range ? Math.min(CHUNK, left) : CHUNK;
          const chunk = new Uint8Array(want);
          const read = want === 0 ? 0 : readSync(fd, chunk, 0, want, range ? position : null);
          position += read;
          left -= read;
          if (read === 0) {
            close();
            controller.close();
            return;
          }
          controller.enqueue(chunk.subarray(0, read));
        } catch (err) {
          close();
          controller.error(err);
        }
      },
      cancel: close,
    },
    { highWaterMark: 0 },
  );
  unreadFiles.register(stream, handle);
  return { stream, size };
}

function kernelEmit(ctx: OperationContext, event: DomainEventInput): void {
  const write = kernelEmitters.get(ctx);
  if (!write) throw new Error('kernelEmit: not an operation context this host built');
  write(event);
}

/**
 * The spine tables a Durable Object's scope builds and this adapter's scope does not (#1883):
 * the roles, tenant-level tuples, entitlements, identity links and connection keys a node
 * scope keeps in its DIRECTORY, and the DO's own `_substrat_meta` and PITR bookmarks. A DO's
 * dump restored here skips them rather than refusing: every one is a projection the directory
 * already holds, or a record only a DO has a use for. Any OTHER spine table this kernel does
 * not build is still refused. The list is the difference between the two `KERNEL_DDL`s, and
 * `pnpm lint:spine-ddl` holds it to that, so a table added on one side cannot slip past.
 */
export const DO_SCOPE_ONLY_SPINE_TABLES: ReadonlySet<string> = new Set([
  '_substrat_connection_keys',
  '_substrat_entitlements',
  '_substrat_identity_links',
  '_substrat_meta',
  '_substrat_migration_bookmarks',
  '_substrat_roles',
  '_substrat_tenant_tuples',
]);

/**
 * The columns of table `name` as this scope's kernel (or the directory's schema) built it, or
 * `undefined` when it built no such table — what a restore judges a dump's spine tables against
 * (#1883, #1898), and on the directory every other table too (#1912).
 */
const builtColumnsOf = (db: Database.Database, name: string): string[] | undefined => {
  // A table, not a view or an index `pragma_table_info` would also answer for, and not one of
  // SQLite's own, which this code never built and an export never dumps: a dump naming one is
  // refused by name rather than failing on its write (#1912). `pragma_table_info` alone would
  // call `sqlite_master` built. Nor a runtime's own table (#3499), for the same reason.
  if (isRuntimeTable(name)) return undefined;
  const built = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? COLLATE NOCASE AND name NOT GLOB 'sqlite_*'`)
    .get(name);
  if (built === undefined) return undefined;
  return (db.prepare(`SELECT name FROM pragma_table_info(?)`).all(name) as { name: string }[]).map((c) => c.name);
};

/** The kernel's schedule-switch SQL (#1666), over one scope's database handle. */
const switchSqlOf = (db: Database.Database): SwitchSql => ({
  all: (sql, ...params) => db.prepare(sql).all(...params) as Record<string, unknown>[],
  run: (sql, ...params) => {
    db.prepare(sql).run(...params);
  },
});

/**
 * How many scopes may hold a read connection at once (#1624). Every open scope keeps its
 * write connection for the life of the host, so an uncapped reader per scope would double
 * the file handles a node deployment holds — and the lake drain alone reads every scope.
 * Past the cap the least recently read scope's reader is closed, and reopened on its next
 * read, which costs well under a millisecond.
 */
const READER_CAP = 32;

interface ScopeRuntime {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** #4591: this scope's signal sockets and write notes, with signals on; absent otherwise. */
  signals?: ScopeSignals;
  /** The scope's file — what `db` opened, and what `reader` opens beside it. */
  file: string;
  db: Database.Database;
  /**
   * #1624: a `{ readonly: true }` connection on the same file, for the `HostAdmin` reads.
   * Opened on the first read, closed with `db` — and dropped by the reader cap
   * (`READER_CAP`) when it is the least recently used — so null is its resting state.
   *
   * It exists because `invoke` holds a `BEGIN IMMEDIATE` open on `db` across its awaits,
   * so a read on `db` from outside the actor sees that invocation's uncommitted rows. The
   * file is WAL, so this connection sees the last COMMITTED state and nothing else.
   */
  reader: Database.Database | null;
  actor: ScopeActor;
  /** `module@version` → the SQL digest its journal row recorded, null for a row from before #2066. */
  appliedMigrations: Map<string, string | null>;
  /** Rows module SQL and the kernel's own lists returned since a batched read began; null outside one. */
  rowTally: { rows: number } | null;
  /**
   * #2090: this runtime has checked and repaired what the kernel derived onto the scope's tables
   * — on its first migration pass, or the last migration of one. Unset again by `migrateScope`,
   * which always repairs.
   */
  derivedRepaired: boolean;
  /**
   * The event-id mint for THIS scope (#1335). Per scope, not per host: `ORDER BY id`
   * is an ordering over one scope's outbox, so a busy scope's floor has no business
   * dragging a quiet one's ids forward. Seeded from the scope's own persisted maximum
   * in `runtime()`, which is what carries the floor across a `close()`/reopen.
   */
  mintEventId: UlidMint;
  /**
   * K-74: the intent-id mint for this scope, floored at its own highest intent, for the reason
   * `mintEventId` is floored at its highest event: the handoff reads intents past a mark with `id > ?`.
   */
  mintIntentId: UlidMint;
  /**
   * #1237: the invocation currently running in this scope, or null.
   *
   * Per-runtime, not per host: the host serves every scope in the process, and a
   * host-wide field would stamp one scope's events with another's invocation the moment
   * an operation awaited. Within one scope nothing can interleave: the actor serializes
   * invoke and dispatch alike. Set for the duration of one `invoke` and cleared after, so
   * a consumer running later carries none rather than the last caller's. A consumer's own
   * cause is not kept here: it is passed into the consumer's context (#2055).
   */
  invocationId: string | null;
  /**
   * §11: the W3C trace id of the `invoke` now running, or null outside one. Set and cleared
   * beside `invocationId`, for its reason: a consumer the call's tail runs inline is part of
   * the call, and a later drain is not.
   */
  traceId: string | null;
  /**
   * #2762: where the `invoke` now running counts its `ctx.log` lines, or null outside one — set
   * and cleared beside `invocationId`, so a consumer its tail runs inline counts and a later
   * dispatch does not.
   */
  logTally: { logLines: number } | null;
  /**
   * D-90: where the `invoke` now running notes the process runs it starts, or null outside one or
   * when its caller did not ask (`onProcessStarted`) — set and cleared beside `logTally`.
   */
  jobsStarted: { job: string; runId: string }[] | null;
  /**
   * D-90, the kernel's `process.ts` rule 12: the `invoke` now running is a queued peer call
   * (`InvokeOptions.queued`), on which the calling app may start a process — set and cleared beside
   * `jobsStarted`.
   */
  queued: boolean;
}

/** One `_substrat_attachments` row (#473), as SELECTed. */
interface AttachmentRow {
  id: string;
  entity_type: string;
  entity_id: string;
  filename: string;
  content_type: string;
  size: number;
  sha256: string;
  visibility: string;
  created_by: string;
  created_at: string;
}

interface RegisteredModule {
  id: string;
  migrations: SqlMigration[];
  /** `migrations` with their digests, and which are held to them (#2066). */
  steps: Promise<readonly MigrationStep[]>;
  consumers: { eventType: string; handler: ConsumerHandler }[];
  /** The module's declared recurring schedules (#383), empty if it declares none. */
  schedules: ScheduleSpec[];
  /** The module's declared freshness expectations (#1232), empty if none. */
  freshness: FreshnessSpec[];
  /** The module's declared peers (#1706), empty if it declares none. */
  peers: PeerSpec[];
  /** The contracts it offers (app contracts step 5), empty if it offers none. */
  offers: OfferSpec[];
  /** Keys its system principal holds only for its purge schedules (#119) — `purgeOnlyKeysOf`. */
  purgeOnlyKeys: ReadonlySet<string> | undefined;
  /**
   * Keys its system principal holds on every scope that runs it, besides its schedules': #3752, its
   * declared jobs' passes (`jobSystemKeysOf`); D-94, its offers of a contract the platform itself
   * calls (`platformCalledOfferKeysOf`).
   */
  systemKeys: readonly string[];
}

/** A manifest guard, bound to the module whose manifest declared it (K-17). */
interface DeclaredGuard {
  predicate: string;
  config: Record<string, unknown>;
  declaredBy: string;
}

export interface SqliteScopeHostOptions {
  /**
   * D-85 (#3752): where this host runs the passes of jobs placed in a container —
   * `localContainerPasses(...)` runs each in this process against the same door a hosted container
   * reaches. Omitted, a container-placed job is run by the handler `registerJob` gave it, if any.
   */
  containerPasses?: ContainerPassLauncher;
  /**
   * D-85: write a record of each container pass (`JobRunStore.openPass`): what it ran on, from when to
   * when, and how it ended, read back with `jobPasses`. The hosted switch is the scope object's
   * `SUBSTRAT_PASS_RECORDS=on`. Default off: no record is written.
   */
  passRecords?: boolean;
  /**
   * B18 (K-74, owner decision 2026-12-08): `broker` lets a scope's pending-intent cap give way, so it
   * refuses at nothing (the drain reads in pages, #4183), while its intents are its broker's: `deliveryBroker` given, the scope's mode `live`
   * (`applyDeliveryMode`) and production's broker (`intentCapsLifted`). The hosted switch is the scope
   * object's `SUBSTRAT_INTENT_CAPS=broker`. Default unset: the cap refuses as it always did.
   */
  intentCaps?: typeof INTENT_CAPS_BROKER;
  /**
   * Wrap each per-tenant attachment store this host opens (#2314): the per-tenant directory it
   * would use is handed in with its ref, and what comes back is used instead. For a deployment
   * that keeps bytes elsewhere, and for a test that must see (or hold) each store call, as the
   * orphan sweep's race is driven. Omitted, the directory is used as it is.
   */
  wrapBlobStore?: (store: TenantBlobStore, ref: string) => TenantBlobStore;
  /**
   * The parsers attachment text is extracted with (#1575, K-43) — `defaultAttachmentExtractors()`
   * from `@substrat-run/attachment-extractors`, or a list of the deployment's own. The kernel
   * and this adapter parse no file format; omitted, every upload records `unsupported`, with
   * that reason, which is a valid configuration rather than a broken one.
   */
  attachmentExtractors?: readonly AttachmentExtractor[];
  /**
   * Tighter bounds for attachment text extraction (#1575): input ceiling, text cap, time
   * budget. Each may only lower the kernel's default (`resolveAttachmentTextBounds`).
   */
  attachmentTextBounds?: Partial<AttachmentTextBounds>;
  /**
   * Directory holding one SQLite file per scope plus the directory database.
   *
   * **Owned by one JavaScript thread at a time** (#119). The first host to open it takes an
   * exclusive lock (`_host.lock`); further hosts on that thread share the directory (the
   * multi-vertical model, #1705), and the lock is released when the last of them closes — or by
   * the operating system when the process dies, so it never goes stale. A host in ANOTHER process,
   * or on another worker thread (which has its own claim map), is refused with `conflict` (reason
   * `host_dir_in_use`) naming the directory. Several guarantees
   * read the directory database and a scope's file with no `await` between the read and the commit
   * (the purge gate's last read, for one): nothing on this thread can interleave there, and
   * the lock is what keeps another thread or process from doing so.
   */
  dir: string;
  /**
   * Scope stores this host answers (#2213). A binding with no runner is refused.
   * Absent, every `getScopeStore` is refused after the directory check: this host
   * has no runner at all. `vertical`, when set, is the only vertical it serves.
   */
  scopeStores?: ScopeStoreHostOptions;
  /** Defaults to the built-in tuple checker (deny-by-default on empty tuples). */
  checker?: PermissionChecker;
  /**
   * Seals per-tenant credentials at rest (#101). Omitted, the host refuses to
   * store one at all rather than storing it in the clear — every other surface
   * keeps working, so a deployment that uses no connectors needs no key.
   */
  secretBox?: SecretBox;
  /**
   * #3464: whether every seal first proves `secretBox` holds the directory's key, against a canary
   * kept in the directory (`guardSecretBox`), and how a directory with none is seeded. Omitted or
   * `off`: no canary, as before. Ignored without a `secretBox`, which already refuses every seal.
   */
  secretBoxCanary?: SecretBoxCanaryMode;
  /**
   * Egress for connectors. Defaults to the runtime's `fetch`.
   *
   * Injectable so a test or a dev server can stand a provider up in memory —
   * which is the only way to exercise a connector end to end before real API
   * credentials exist, and remains the way to test failure paths a real
   * provider will not produce on demand.
   */
  fetch?: FetchLike;
  /**
   * How long a streamed connector response body may go without a byte before it errors (#2518).
   * Defaults to `STREAM_IDLE_TIMEOUT_MS`. A buffered read stays under the connector's `timeoutMs`.
   * Here so a test can use a short window.
   */
  streamIdleTimeoutMs?: number;
  /**
   * #1691: where each connector call's data point goes, beside the health line
   * `recordConnectionUse` settles. Defaults to the no-op recorder, so self-host keeps
   * the identical shape with nothing written; the hosted platform hands the Cloudflare
   * host an Analytics Engine recorder instead. Fire-and-forget — never awaited, and a
   * throw is swallowed.
   */
  connectorCalls?: ConnectorCallRecorder;
  /**
   * What `ctx.now()` reads (#812). Defaults to the wall clock.
   *
   * The same seam as `fetch`, for the same reason: a scenario that needs an
   * absence window to lapse, a metering period to roll, or a booking hold to
   * expire cannot get there by waiting. Hand in a frozen or scripted clock and
   * the interesting case becomes assertable.
   *
   * It is also what the host itself judges elapsed time against (#956), not only
   * what module code reads: tuple expiry in the built-in checker — so a grant with
   * an `expiresAt` actually stops granting when the clock passes it — plus session
   * expiry, entitlement expiry, schedule cadence and a migration's `applied_at`.
   * Wall-clock writes that only stamp *when something happened* (an outbox row, an
   * admin-log entry) are untouched and stay on the real clock.
   */
  clock?: Clock;
  /**
   * K-63: where `ctx.personProfile` reads the platform's profile copy of a person, for an app that
   * takes its people from another. A dev server passes its people store's read (the door's copy is
   * kept there, never in the scope); a test passes a fixture. Omitted, every read answers null, as
   * it should for an app that owns its people.
   */
  personProfiles?: PersonProfileReader;
  /**
   * #3540 (K-69's first step): `event` makes the derived purge schedules (`trash: { purgeAfterDays }`)
   * due by the trashed rows themselves, the Durable Object's `SUBSTRAT_PURGE_DUE=event` on this host.
   * A purge schedule then runs when its earliest due row is due by `clock` (`purgeDueAt`), not on its
   * cadence, so a pass finds nothing to do on a scope whose bins are empty or not yet due; and
   * `purgeAlarmAt` answers the instant a scope's alarm would stand at. This host has no alarm: the
   * pass is the one runner, so nothing can run a purge twice. `cadence` (the default) is as before.
   */
  purgeDue?: 'cadence' | 'event';
  /**
   * #1746: where `ctx.log` lines go. Defaults to the console, one JSON line per call, which
   * is what a deployment's log platform indexes. A test passes a collector.
   */
  logSink?: ModuleLogSink;
  /**
   * #1901: where the invocation lines of async work go — one per consumer delivery and
   * schedule run. Defaults to the console, as `logSink` does; a test passes a collector.
   */
  invocationLineSink?: InvocationLineSink;
  /**
   * The version REGISTRY id of the vertical version this host runs (#1242) — stamped
   * into the outbox `version` column at emit, the signals dimension (#1231) that joins
   * every event to the push that produced it. Handed in by the harness (dev server,
   * test), NEVER read from the co-located directory's `scopes` table: a value one
   * adapter could reach and the other cannot is exactly the dev-vs-production
   * divergence `lint:spine-ddl` exists to prevent, in the one form (values, not
   * schema) that gate cannot see. Omitted, every row reads NULL — unstamped.
   */
  versionId?: string;
  /**
   * #4591: signals for reads on this host (`GET /api/reads` as a socket, RFC live-client §4), off by
   * default as `SUBSTRAT_READ_SIGNALS` is on the hosted path. On, every statement the host's
   * connections run is judged by its text, and a commit that changed a watched read's tables tells
   * its page. The notes are this process's: a second process writing the same files is never seen,
   * so a host run as several processes leaves this off and its pages poll.
   */
  readSignals?: boolean;
  /** #4591: the signal sockets' limits; `READ_SIGNAL_LIMITS` when omitted. */
  readSignalLimits?: ReadSignalLimits;
  /**
   * The migration set digest stored for the version this host runs (#2349) — what the hosted
   * uploader injects as `SUBSTRAT_MIGRATIONS_DIGEST`. Handed in by the harness, as `versionId`
   * is. A migration pass with anything pending applies nothing unless the registered set
   * matches (`migrationSetDivergence`). Omitted, nothing is compared.
   */
  migrationsDigest?: string;
  /**
   * The vertical's declared permission surface (#2430): its `definePermissions(...)` value, the one
   * `substrat push` and `lint:permissions` read. Given, `registerModule` refuses a module its
   * `modules` leaves out, since nothing that module declares would be judged by either. Omitted,
   * nothing is compared (a test fixture, a host with no declared surface).
   */
  permissions?: DeclaredPermissions;
  /**
   * K-74: the delivery broker each scope hands its committed messages to — one per (tenant, app,
   * environment), which the harness resolves (`brokerName`), since one pure host may serve several
   * apps. Given, every commit hands off the events the scope emitted and the intents it raised past
   * its marks, right after the commit's own dispatch. Omitted, nothing is handed off: the broker is off.
   *
   * #3639 (D-83): `environment` is the one the directory decides (`deliveryEnvironmentIn`):
   * `PRODUCTION_ENVIRONMENT` for an install, the environment's name for the scope of a named
   * environment given connections of its own. Every other scope (a preview, a fork) hands off
   * nothing, and this is not asked for it.
   */
  deliveryBroker?: (ids: { tenantId: TenantId; scopeId: ScopeId; environment: string }) => DeliveryBroker;
  /**
   * #3474: where each handoff round's point goes (`reportHandoff`), as the Durable Object writes it
   * to `SUBSTRAT_BROKER_TELEMETRY`, and the app a scope hands off under — the harness knows it, as it
   * knows which broker to resolve. Omitted, nothing is reported.
   */
  brokerTelemetry?: { sink: BrokerTelemetrySink; appOf: (ids: { tenantId: TenantId; scopeId: ScopeId }) => string };
  /**
   * A5 (#3471): `always` (the default, and A1–A4's behaviour) hands off every commit naming no
   * mode, so the broker owes every receiver. `by-mode` hands off only while the scope's mode is
   * live (`applyDeliveryMode`), as a hosted scope does under its control plane.
   */
  deliveryHandoff?: 'always' | 'by-mode';
}

/**
 * The scope spine, as this adapter builds it — one of two hand-written copies (#969).
 *
 * The other is `KERNEL_DDL` in `adapter-cloudflare/src/scope-do.ts`, and the two must
 * describe the same schema: this side is dev, CI, self-host and escrow, that side is
 * production. So a new `_substrat_*` table both hosts need, or a new column on a table
 * they both build, is added HERE and THERE — and for a store created before it, to both
 * column-addition lists as well (`ensureSpineColumns` below, `applySpineColumnAdditions`
 * on the DO side).
 *
 * `pnpm lint:spine-ddl` (`tools/spine-ddl-drift.mjs`) is what refuses a divergence: it
 * executes each side's DDL plus those later ALTERs and compares the schemas a query would
 * actually meet — columns, indexes (including the ones a UNIQUE creates) and foreign keys.
 * Two things it does NOT judge. A table present on one side only is a note, not a failure,
 * because the adapters legitimately partition the spine differently. And triggers and CHECK
 * constraints are not compared at all; the spine has none today, so adding one here means
 * adding it there with nothing to catch you. Keeping the copies and gating them, rather
 * than moving the DDL into the kernel, is the recorded answer to #969;
 * `docs/architecture/kernel-design.md` §8 says why.
 */
const KERNEL_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_outbox (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    actor TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    pii_class TEXT NOT NULL,
    subject_id TEXT,
    payload TEXT,
    -- K-34: the checks the emitting operation passed (JSON [{permission, grant?}]).
    -- NULL on rows written before the field existed — honestly unrecorded, not empty.
    authorization TEXT,
    -- K-42: the staff actor + session an impersonated operation ran under (JSON
    -- session/by). NULL is the ordinary case — nobody was impersonating — and the
    -- actor column above stays the principal the permission model answered about.
    impersonation TEXT,
    -- #3176: the app that made this call FOR the person (JSON {actor}), when it was a
    -- delegated call (#3161). NULL is the ordinary case -- nobody acted for anyone -- and
    -- the actor column above stays the person, as it does under impersonation.
    delegation TEXT,
    -- #1231: the invoke() string this event was emitted from. NULL is two facts the
    -- spine cannot tell apart afterwards: a consumer emit (no operation ran), and a
    -- row written before the column.
    operation TEXT,
    -- #1242: the version REGISTRY id of the vertical version the host ran when this
    -- event was emitted (the signals version dimension, #1231). NULL = the host was
    -- handed no version id, or the row predates the column.
    version TEXT,
    -- #1237: the event this one was emitted in REACTION to — set whenever an emit
    -- happens while this scope is delivering an event to a module consumer. The
    -- spine already recorded what authority an operation held and what invocation
    -- it ran under; neither is cause, and a consumer emit has no operation at all,
    -- so a backwards walk used to stop dead at the first consumer hop. NULL =
    -- nothing was being delivered (an operation emitted it directly), or the row
    -- predates the column.
    caused_by TEXT,
    -- #1237: the INVOCATION this event belongs to, minted by the transport and carried
    -- on InvokeOptions. The spine could say what caused an event and which operation
    -- emitted it, and still not say which two events came from the same call — the
    -- runtime's request id is stamped by the log platform at ingestion, so no vertical
    -- code can read it. NULL = the transport minted none, or the row predates the column.
    invocation_id TEXT,
    -- Target architecture §11: the W3C trace id of the call this event was emitted during,
    -- the key a trace is followed by across the router, calls between apps and the broker,
    -- and into the lake past Workers Logs' retention. NULL = the call carried no trace, or
    -- the row predates the column.
    trace_id TEXT,
    -- K-75: the event's place in its entity's own stream, the count of the entity's events up to and
    -- including this one (kernel entity-seq.ts). NULL = the row predates the column; an entity with
    -- such rows is numbered from past them.
    entity_seq INTEGER,
    drained_at TEXT
  );
  -- #1232: the freshness evaluator's read — MAX(occurred_at) per type, every pass,
  -- over a table that is never pruned. Unindexed, that is a full history scan.
  CREATE INDEX IF NOT EXISTS _substrat_outbox_type_at ON _substrat_outbox (type, occurred_at);
  -- #1334: the drain's read — WHERE drained_at IS NULL ORDER BY id. No existing index
  -- starts with drained_at, so without this one SQLite walks the PRIMARY KEY from the
  -- oldest event forward, stepping over every row a previous pass already shipped. A
  -- drain RETAINS what it marks, so that prefix only grows: the cost of finding the next
  -- batch would rise with the scope's lifetime event count rather than with how far
  -- behind the drain is. Leading with drained_at makes the undrained rows a seekable
  -- range, and the trailing id gives the ORDER BY for free. IF NOT EXISTS in
  -- KERNEL_DDL, which every runtime() re-runs, so existing scopes get it on next wake.
  CREATE INDEX IF NOT EXISTS _substrat_outbox_drained ON _substrat_outbox (drained_at, id);
  -- D-74: subject access reads every event keyed to one person, and erasure redacts them, both by
  -- subject_id. Partial, so the many events with no subject pay nothing; the trailing id gives the
  -- access read its ORDER BY. IF NOT EXISTS, so existing scopes get it on next wake.
  CREATE INDEX IF NOT EXISTS _substrat_outbox_subject ON _substrat_outbox (subject_id, id) WHERE subject_id IS NOT NULL;
  -- platform-intents.md: durable intents a vertical enqueues (ctx.requestPlatform) for the platform
  -- to drain and execute with HostAdmin authority — the sandbox-clean way a vertical asks for a
  -- privileged action. Written by the kernel (spine), settled by the platform drain.
  CREATE TABLE IF NOT EXISTS _substrat_platform_requests (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    -- K-42: the staff actor + session, when the intent was raised under one.
    impersonation TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    -- #841: WHO refused, as JSON {origin, code, permission}. last_error says WHAT
    -- happened and always did; this says whether it was the provider's answer or our
    -- own refusal before egress -- the distinction the dashboard was guessing wrong.
    -- NULL = never classified (a row settled before this column, or one that never
    -- failed), which is not the same fact as an origin of 'unknown'.
    last_failure TEXT,
    result TEXT,
    requested_at TEXT NOT NULL,
    settled_at TEXT
  );
  -- K-35: refused permission checks. A denial rolls its operation back, so it is
  -- recorded here OUTSIDE that transaction, on the deny path — the one event where an
  -- actor's intent and the permission model visibly disagree, and which no other log
  -- witnesses (the admin log records changes, the outbox records allowed mutations).
  -- Drains rather than expires (K-24's split): drained_at marks a shipped row.
  CREATE TABLE IF NOT EXISTS _substrat_denials (
    id TEXT PRIMARY KEY,
    actor TEXT NOT NULL,
    permission TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    scope_id TEXT,
    operation TEXT,
    -- K-42: WHICH of the two actors was refused is exactly what this log is for.
    impersonation TEXT,
    -- #3176: the app a refused delegated call was made by (JSON {actor}). NULL = nobody.
    delegation TEXT,
    -- #1525: the INVOCATION this refusal happened during, the same id #1237 stamps on
    -- every event of a call. A denial joins to nothing but actor and time otherwise —
    -- the operation column names what was attempted, never WHICH attempt — so "what
    -- else did this request do" cannot reach a refusal, which is the one thing an
    -- incident asks about first. NULL = the transport carried no id (a seed, a test,
    -- an internal call, an attachment RPC), or the row predates the column.
    invocation_id TEXT,
    at TEXT NOT NULL,
    drained_at TEXT
  );
  ${IDEMPOTENCY_DDL}
  ${REFUSALS_TABLE_DDL}
  ${REFUSALS_INDEX}
  -- #1672: capabilities — authority carried by a secret (a link share), and the sessions
  -- an exchange trades that secret for. Spine (kernel-written), shared with the DO adapter
  -- from @substrat-run/kernel so the two cannot part company; the column comments are there.
  ${CAPABILITY_DDL}
  -- Upload links: a short-lived, single-use URL that lets a caller with no session upload ONE
  -- file to ONE entity. Spine (kernel-written), shared with the DO adapter from the kernel.
  ${UPLOAD_LINK_DDL}
  -- #3139: download links, a short-lived URL that lets a caller with no session read ONE file as
  -- the principal who minted it. Spine (kernel-written), shared with the DO adapter from the kernel.
  ${DOWNLOAD_LINK_DDL}
  -- #2996 (K-64): store proofs, a short-lived, single-use proof that an operation checked the key
  -- of one store operation. Spine (kernel-written), shared with the other adapter from the kernel.
  ${STORE_PROOF_DDL}
  -- #1686: where a copied scope's data came from, and the event id its own events start above.
  -- Shared with the other adapter from @substrat-run/kernel; the column comments are there.
  ${COPY_ORIGIN_DDL}
  ${OUTBOX_PRUNED_DDL}
  -- #119: the kernel's authorization for one archive/trash move, read by the derived update
  -- trigger. Shared with the other adapter from @substrat-run/kernel; the comments are there.
  ${ENTITY_STATE_MOVES_DDL}
  -- #383 / #1232 / #1288: the platform sweep's per-scope gating state, holding two
  -- families of row that the kind COLUMN — not the spelling of a key — tells apart.
  -- Spine (kernel-written), never a module migration. Shared with the DO adapter from
  -- @substrat-run/kernel, so the shape a rebuild produces and the shape a fresh store
  -- gets cannot part company; the column comments are in there.
  --
  -- HERE since #1288, rather than lazily in runDueSchedules/checkFreshness as it was:
  -- a table only one adapter's KERNEL_DDL declares is a one-sided NOTE to
  -- lint:spine-ddl, never a failure, so the copies this issue had to keep in step were
  -- the copies the gate could not see. Every scope db passes through runtime(), which
  -- runs this, so the lazy creates were load-bearing for nothing.
  ${SCHEDULE_STATE_DDL}
  -- #1577: the resumable-run driver's record and the step ledger of the pass it
  -- currently has in flight. Spine (kernel-written), never a module migration.
  -- Shared with the DO adapter from @substrat-run/kernel so the shape a self-host
  -- builds and the shape production builds cannot part company; the column
  -- comments, and the reason coalescing is NOT a unique index, are in there.
  ${JOB_RUN_DDL}
  -- #1705: cross-vertical delivery. The consumer's journal of what it received (envelope
  -- only) and its watermark per producer, plus the producer-side (type, id) outbox index the
  -- export read seeks on. Shared with the DO adapter from @substrat-run/kernel.
  ${VERTICAL_EVENTS_DDL}
  -- RFC wire-signing §4: the nonces of signed calls this scope accepted, and their count.
  -- Store-local, never dumped. Shared with the DO adapter from @substrat-run/kernel, where the
  -- column comments are (its time is integer seconds, the envelope's own unit).
  ${WIRE_NONCE_DDL}
  CREATE TABLE IF NOT EXISTS _substrat_migrations (
    module_id TEXT NOT NULL,
    version TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    duration_ms INTEGER,
    rows_changed INTEGER,
    -- #2066: SHA-256 of the SQL that ran (kernel migrationDigest). NULL on a row written
    -- before the column: unrecorded, accepted, never backfilled.
    sql_digest TEXT,
    PRIMARY KEY (module_id, version)
  );
  -- #2066: no new journal row without its digest (the kernel's comment says why).
  ${MIGRATION_DIGEST_FENCE_DDL}
  ${SWITCH_FENCES_DDL}
  ${TABLE_OWNERS_DDL}
  CREATE TABLE IF NOT EXISTS _substrat_tuples (
    subject TEXT NOT NULL,
    relation TEXT NOT NULL,
    object TEXT NOT NULL,
    expires_at TEXT,
    -- K-21: revocation TOMBSTONES. The row stays and the walk skips it, because a
    -- tuple that once granted access is evidence of why an access was allowed
    -- (K-4) and D-32's compliance product has to produce that evidence.
    revoked_at TEXT,
    PRIMARY KEY (subject, relation, object)
  );
  ${GRANT_CHILDREN_INDEX_DDL};
  ${SHAPE_MARKER_INDEX_DDL};
  CREATE TABLE IF NOT EXISTS _substrat_deliveries (
    event_id TEXT NOT NULL,
    consumer_module TEXT NOT NULL,
    -- For a TERMINAL row this is when it was delivered (or dead-lettered). For a
    -- row still retrying it is when it was last ATTEMPTED. The column predates
    -- retry state (#100) and is NOT NULL, so it carries both readings rather than
    -- forcing a table rebuild on every deployed scope.
    delivered_at TEXT NOT NULL,
    error TEXT,
    -- Retry state, executors only (#100). Consumers leave both at their defaults
    -- and keep the semantics they always had: a row means "do not deliver again".
    --   next_attempt_at IS NOT NULL  -> pending, due at that time
    --   next_attempt_at IS NULL      -> terminal: error IS NULL delivered, else dead
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    -- #1525: the invocation THIS ATTEMPT ran in, the same id #1237 stamps on every
    -- event of a call. Not the emitting event's — that one is already on the outbox
    -- and a delivery joins to it through event_id. What that join cannot say is
    -- which call attempted the DELIVERY, and for an executor the two differ by
    -- design: attempt one runs in the emitting call's post-commit tail, every retry
    -- afterwards in a drain that is a different call or none. Moves with the row on
    -- an upsert, like delivered_at, error and attempts — it describes the
    -- latest attempt, not the first. NULL = that attempt carried no call (a
    -- scheduled drain, an alarm, a seed, an attachment RPC), or the row predates
    -- the column.
    invocation_id TEXT,
    PRIMARY KEY (event_id, consumer_module)
  );
  -- Attachment metadata facts (#473): one row per object in the per-tenant blob store,
  -- keyed to the owning entity a module manifest declared as an attachmentTarget. Lives
  -- INSIDE the scope database on purpose — scope pull / restore / PITR carry the rows
  -- like any other scope fact; sha256 is the integrity witness for the bytes outside.
  CREATE TABLE IF NOT EXISTS _substrat_attachments (
    id TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    visibility TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS _substrat_attachments_entity
    ON _substrat_attachments (entity_type, entity_id);
  -- #1575: attachment text and its FTS5 index, shared from @substrat-run/kernel. After
  -- _substrat_attachments, whose delete trigger it adds.
  ${ATTACHMENT_TEXT_DDL}
  -- #2314: the orphan sweep's tombstones, shared from @substrat-run/kernel. An id here
  -- never takes an attachment row again: the insert path refuses it.
  ${ATTACHMENT_CONDEMNED_DDL}
  -- #2350: the orphan sweep's dry-run licence, shared from @substrat-run/kernel. Store-local:
  -- never dumped, and every load drops it.
  ${ATTACHMENT_SWEEP_LICENCE_DDL}
  -- #901: an entity's version is the ULID of the last event about it (a state move
  -- excepted, #2191), so the newest id per (entity_type, entity_id) is the read. The id
  -- column sits last so SQLite walks the matched range backwards instead of aggregating.
  ${OUTBOX_ENTITY_INDEX}
`;

/**
 * The scope spine a fresh scope gets, for a tool that replays a vertical's migrations outside a
 * host — `pnpm lint:migration-fence` (#115), whose reviewed spine migrations read and write it.
 */
export const SCOPE_SPINE_DDL: string = KERNEL_DDL;

/** An executor or a connector — same journal and retry, different argument. */
type RegisteredEffector =
  | {
      kind: 'executor';
      eventType: string;
      handler: ExecutorHandler;
      retry: Required<ExecutorRetryPolicy>;
    }
  | {
      kind: 'connector';
      eventType: string;
      handler: ConnectorHandler;
      retry: Required<ExecutorRetryPolicy>;
      timeoutMs: number;
    };

interface ConnectionRow {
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

/** Row → contract shape. Never reads the secrets table — that is the point of the split. */
const toConnection = (r: ConnectionRow): Connection =>
  connection.parse({
    id: r.id,
    tenantId: r.tenant_id,
    vertical: r.vertical,
    provider: r.provider,
    label: r.label,
    status: r.status,
    externalAccountRef: r.external_account_ref,
    scopes: JSON.parse(r.scopes) as string[],
    expiresAt: r.expires_at,
    lastOkAt: r.last_ok_at,
    lastError: r.last_error,
    lastErrorAt: r.last_error_at,
    createdBy: r.created_by,
    createdAt: r.created_at,
    revokedAt: r.revoked_at,
    ownerScopeId: r.owner_scope_id,
    releaseDigest: r.release_digest,
  });

interface TenantRow {
  tenant_id: string;
  slug: string;
  name: string;
  status: string;
  created_at: string;
  deleting_at: string | null;
  provisioned_by_tenant: string | null;
}

interface ScopeRow {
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
  /** #2185: absent on a row read before `ensureDirectoryColumns` added it. */
  retirements_finished_version_id?: string | null;
  /** #2184: added by `ensureDirectoryColumns` (`boundShapesColumn`). */
  bound_shapes?: string | null;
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
  /** #2993: the declared type, NULL for 'home'. */
  scope_type?: string | null;
  created_at: string;
}

/**
 * The four migration-health columns → the contract's nullable `migrationFailure`.
 * All-null is the healthy case (never attempted, or the last attempt succeeded and
 * cleared them); a version present means the scope failed closed and did not serve.
 *
 * Returns the *unparsed* shape — `scopeSchema.parse` brands `lastAttemptAt` into an
 * `Instant`, the same way every other row value in `mapScope` is branded on read.
 */
function mapMigrationFailure(r: {
  migration_failed_version: string | null;
  migration_error: string | null;
  migration_attempts: number;
  migration_last_attempt_at: string | null;
}): { version: string; error: string; attempts: number; lastAttemptAt: string } | null {
  if (!r.migration_failed_version || !r.migration_last_attempt_at) return null;
  return {
    version: r.migration_failed_version,
    error: r.migration_error ?? '',
    attempts: r.migration_attempts,
    lastAttemptAt: r.migration_last_attempt_at,
  };
}

interface HostnameRow {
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
  custom_hostname_id: string | null;
  validation_records: string | null;
}

const mapHostname = (r: HostnameRow): HostnameBinding =>
  hostnameBinding.parse({
    hostname: r.hostname,
    tenantId: r.tenant_id,
    scopeId: r.scope_id,
    verticalSlug: r.vertical_slug,
    surface: r.surface,
    region: r.region,
    status: r.status,
    statusNote: r.status_note,
    canonical: r.canonical === 1,
    createdAt: r.created_at,
    customHostnameId: r.custom_hostname_id,
    validationRecords: parseValidationRecords(r.validation_records),
  });

/**
 * Fold keyset page params (contracts pagination.ts) into an in-progress WHERE
 * build and return the `ORDER BY … [LIMIT ?]` tail. The cursor is EXCLUSIVE —
 * strictly after it ascending, strictly before it descending — and an unset
 * limit stays unbounded: internal callers mean "everything", and a silent cap
 * would let them mistake a page for the whole set.
 */
function keysetTail(
  where: string[],
  params: (string | number)[],
  key: string,
  page: ListPage | undefined,
  defaultOrder: 'asc' | 'desc' = 'asc',
): string {
  const order = (page?.order ?? defaultOrder) === 'desc' ? 'DESC' : 'ASC';
  if (page?.cursor) {
    where.push(order === 'DESC' ? `${key} < ?` : `${key} > ?`);
    params.push(page.cursor);
  }
  let tail = ` ORDER BY ${key} ${order}`;
  if (page?.limit !== undefined) {
    tail += ' LIMIT ?';
    params.push(assertRowLimit('limit', page.limit));
  }
  return tail;
}

interface VerticalRow {
  slug: string;
  name: string;
  source: string;
  owner_tenant: string | null;
  /** The vertical's declared env-spec, as a JSON string (or null). */
  env_spec: string | null;
  /** Registry-driven install (marketplace-publish.md): {entitlements, ownerGrants, provides,
   *  requires} as one JSON string (or null). */
  install_spec: string | null;
  /** Published to the public marketplace (0/1). Set on insert; the publish action updates it;
   *  a re-push refresh never touches it. */
  listed: number;
  /** A builder's pending publish request (ISO timestamp, or null). Set by requestPublish,
   *  cleared by setVerticalListed. */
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
  /** The stable serving script (#286): name, current version, DO-class/tag delta base. */
  serving_ref: string | null;
  serving_version_id: string | null;
  serving_do_classes: string | null;
  serving_migration_tag: string | null;
  /** K-65 (#3539 part 2): the earlier majors still served, JSON (`earlierMajors`); null for one major. */
  earlier_majors?: string | null;
  created_at: string;
}

interface VersionRow {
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
  /** The pushed DeployManifest (JSON) — the serving upload's metadata source (#286). */
  manifest_json: string | null;
  /** Push provenance (`versionOrigin` JSON) — null for a pre-tracking push. */
  origin_json: string | null;
  /** #3612: the sha256 the control plane took of the module bytes; null before it took one. */
  bundle_digest?: string | null;
  /** #3374 (c): the version's retirement date; null when none is set. */
  retires_at?: string | null;
  created_at: string;
}

interface ChannelRow {
  vertical_slug: string;
  channel: string;
  version_id: string;
  updated_at: string;
}

interface ChannelHistoryRow {
  id: string;
  vertical_slug: string;
  channel: string;
  version_id: string;
  from_version_id: string | null;
  actor: string;
  at: string;
}

interface OrgRow {
  org_id: string;
  tenant_id: string;
  slug: string;
  name: string;
  created_at: string;
}

interface AccessLogRow {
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

interface OpsFailureRow {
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
}

/** One issue row as stored (#1233) — see the issueEntry contract for field semantics. */
interface IssueRow {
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

interface SweepRunRow {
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
}

interface ModelUsageRow {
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
}

/** A ledger row → the wire entry, the attribution re-nested. Shared by both adapters' shape. */
function modelUsageEntryOf(r: ModelUsageRow): ModelUsageEntry {
  return modelUsageEntry.parse({
    id: r.id,
    requestId: r.request_id,
    attribution: {
      tenant: r.tenant_id,
      scope: r.scope_id,
      vertical: r.vertical,
      version: r.version,
      operation: r.operation,
    },
    model: r.model,
    provider: r.provider,
    modelId: r.model_id,
    reported: r.reported === 1,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cachedInputTokens: r.cached_input_tokens,
    cacheWriteTokens: r.cache_write_tokens,
    listUsd: r.list_usd,
    at: r.at,
    elapsedMs: r.elapsed_ms,
    unit: r.unit ?? null,
    quantity: r.quantity ?? null,
  });
}

/**
 * The policy a delivery that can never succeed is journaled under: one attempt, so the first
 * is the dead letter, and the Cloudflare coordinator records the same row with no next
 * attempt. An undecodable event (#1636) — a decode is pure, so a retry cannot succeed — and an
 * inert scope's delivery (#2005) — a scope does not become primary, so a retry decides the same.
 */
const TERMINAL_RETRY: Required<ExecutorRetryPolicy> = { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 };

interface OutboxRow {
  id: string;
  type: string;
  schema_version: number;
  occurred_at: string;
  tenant_id: string;
  scope_id: string;
  actor: string;
  entity_type: string;
  entity_id: string;
  pii_class: string;
  subject_id: string | null;
  authorization: string | null;
  /** K-42: the staff actor + session, when the event was raised under one. NULL is
   *  the ordinary case, and a row written before impersonation existed. */
  impersonation: string | null;
  /** #3176: the app a delegated call was made by. NULL = nobody acted for anyone. */
  delegation: string | null;
  /** #1231: the emitting operation. NULL = consumer emit, or predates the column. */
  operation: string | null;
  /** #1242: the version REGISTRY id the host ran at emit. NULL = host was handed no
   *  version id, or the row predates the column. Never decoded into the envelope —
   *  a fact about the process, not event data for module code. */
  version: string | null;
  /** #1237: the event this one reacted to. NULL = nothing was being delivered when
   *  it was emitted, or the row predates the column. */
  caused_by: string | null;
  /** #1237: the invocation this event was emitted during. NULL = none was carried. */
  invocation_id: string | null;
  /** §11: the W3C trace id of that call. NULL = none was carried, or the row predates it. */
  trace_id?: string | null;
  payload: string | null;
}

/**
 * The dispatch capability (#726 remedy B): a connector delivery may read the attachments
 * of the entity the DELIVERED EVENT names, and nothing else.
 *
 * The read a signing connector needs is inherently per-dispatch — the event names one
 * `documentAttachmentId`, `bindDocument` already refused to bind an attachment owned by
 * anything but the instance being signed, and `openAttachment` takes an id rather than a
 * search. Modelling that as a standing scope-wide `protocol:read` grant was the mismatch
 * this closes: the grant site has no entity leg, so the narrow check was being asked a
 * question the grant model could only answer broadly — and `protocol:read` also gates
 * `protocol/get`, `list-templates` and `list-for-entity`, none of which a connector
 * sending one named document has any business reaching.
 *
 * **Derived here, never asserted by the caller.** The entity comes from this scope's own
 * kernel-stamped spine row, looked up by event id. On the hosted path the platform runs
 * the connector, so an entity passed across the seam would be the platform's word for
 * what it is allowed to read; an event id it must resolve against the deployment's own
 * outbox is not. The platform can name any delivery; it cannot name an entity.
 *
 * **No fallback to the permission check.** Inside a dispatch this IS the authority. A
 * grant would only re-widen what the whole point is to narrow, and there is no read a
 * connector legitimately makes during a delivery that the delivery does not name.
 */
const admitByDelivery = (
  rt: ScopeRuntime,
  eventId: string,
  row: { entity_type: string; entity_id: string; id: string },
): void => {
  const event = rt.db
    .prepare('SELECT entity_type, entity_id FROM _substrat_outbox WHERE id = ?')
    .get(eventId) as { entity_type: string; entity_id: string } | undefined;
  if (!event) {
    throw new PermissionDenied(
      `attachment ${row.id}: delivery ${eventId} is not an event of this scope, so it ` +
        `carries no authority to read anything here`,
    );
  }
  if (event.entity_type !== row.entity_type || event.entity_id !== row.entity_id) {
    throw new PermissionDenied(
      `attachment ${row.id} belongs to ${row.entity_type}/${row.entity_id}, and this ` +
        `delivery is for ${event.entity_type}/${event.entity_id} — a connector may read ` +
        `the attachments of the entity its event names, and no others`,
    );
  }
};

/** One grant tuple as `connectionGrantsInScope` reads it — either tuple store, same shape. */
type TupleReadRow = { subject: string; relation: string; expires_at: string | null };

/**
 * #119: this thread's claim on each host directory it has open, by real path — the OS lock and
 * how many live hosts on this thread share it. Several hosts on ONE thread may share a directory
 * (that is how the pure adapter models several verticals on one platform directory, #1705): the
 * guarantees that read the directory and a scope's file together do so with no `await` in between,
 * and one thread's JS runs one task at a time, so nothing it runs can interleave there. A writer on
 * another thread or in ANOTHER process could. This map is module state, so each worker thread has
 * its own: a second thread opens its own `_host.lock` connection, and SQLite refuses it exactly as
 * it refuses another process.
 */
const PROCESS_HOST_DIRS = new Map<string, { lock: Database.Database; hosts: number }>();

/** A scope database's size in bytes: allocated pages, free ones included, which is what the file costs on disk (#1524). */
const databaseBytesOf = (db: Database.Database): number =>
  (db.pragma('page_count', { simple: true }) as number) * (db.pragma('page_size', { simple: true }) as number);

/** What a scope database's attachment rows sum to (#2501). */
const attachmentBytesOf = (db: Database.Database): number => (db.prepare(ATTACHMENT_BYTES_SQL).get() as { bytes: number }).bytes;

/** Every table in `db` by name, without a runtime's own (`isRuntimeTable`, #3499: a replicated file holds Litestream's). */
function tableNamesOf(db: Database.Database): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[])
    .map((r) => r.name)
    .filter((name) => !isRuntimeTable(name));
}

/**
 * The introspection reads, over an already-resolved connection: the bodies behind both the
 * directory-checked admin verbs and the `*Local` verbs a vertical's `/internal/*` routes call by
 * scope id alone (#2544). How the connection was reached, and what is recorded, stay with the caller.
 */
function scopeTablesOf(db: Database.Database): ScopeTable[] {
  const names = tableNamesOf(db);
  const known = new Set(names);
  const count = (sql: string) => (db.prepare(sql).get() as { c: number }).c;
  const tombstones = (name: string) =>
    (db.prepare(`SELECT name FROM pragma_table_info(?)`).all(name) as { name: string }[]).some((c) => c.name === 'revoked_at');
  return names.map((name) => ({
    name,
    rowCount: count(`SELECT COUNT(*) AS c FROM "${rowCountTable(name, known)}"`),
    system: isSystemTable(name),
    // #2531: rows whose `revoked_at` is null, for any table with that column (`ScopeTable.liveRowCount`; the Cloudflare adapter's twin).
    ...(tombstones(name) ? { liveRowCount: count(`SELECT COUNT(*) AS c FROM "${name}" WHERE revoked_at IS NULL`) } : {}),
  }));
}

function scopeTablePageOf(db: Database.Database, input: ReadScopeTableInput): ScopeTablePage {
  // Validate the table against the LIVE schema — an unknown name throws, it is
  // never interpolated blind. That validated name is the only thing that reaches
  // the query, so the quoted identifier below carries no user input.
  const known = new Set(tableNamesOf(db));
  if (!known.has(input.table)) throw substratError('not_found', `unknown table '${input.table}'`);
  // The ceiling clamps; a bound SQLite would misread (NaN, non-finite, fractional,
  // negative) is refused instead of reaching LIMIT / OFFSET (#1632).
  const limit = Math.min(assertRowLimit('limit', input.limit ?? SCOPE_TABLE_PAGE_DEFAULT), SCOPE_TABLE_PAGE_MAX);
  const offset = assertRowOffset('offset', input.offset ?? 0);
  const stmt = db.prepare(`SELECT * FROM "${input.table}" LIMIT ? OFFSET ?`).raw(true);
  const rows = (stmt.all(limit, offset) as unknown[][]).map((row) => row.map(cellToJson));
  const columns = stmt.columns().map((c) => c.name);
  const rowCount = (db.prepare(`SELECT COUNT(*) AS c FROM "${input.table}"`).get() as { c: number }).c;
  return { table: input.table, columns, rows, rowCount, limit, offset };
}

function scopeQueryOf(db: Database.Database, input: QueryScopeInput): { sql: string; reader: boolean; result: ScopeQueryResult } {
  // Layer 1, shared: the kernel's textual gate (single statement, read verbs
  // only) — the checked statement is the one that runs.
  const sql = assertReadOnlyQuery(input.sql);
  // Layer 2, authoritative: sqlite3_stmt_readonly via better-sqlite3. prepare()
  // itself rejects multi-statement strings and bad SQL with the driver's message.
  const stmt = db.prepare(sql);
  if (!stmt.readonly) throw substratError('validation_failed', 'read-only console: statement is not read-only');
  if (!stmt.reader) return { sql, reader: false, result: { columns: [], rows: [], truncated: false } };
  stmt.raw(true);
  const rows: unknown[][] = [];
  let truncated = false;
  // Iterate rather than .all(): the row cap bounds what leaves the DB, so an
  // over-broad SELECT costs a screenful, not the table.
  for (const row of stmt.iterate()) {
    if (rows.length >= SCOPE_QUERY_ROW_MAX) {
      truncated = true;
      break;
    }
    rows.push((row as unknown[]).map(cellToJson));
  }
  return { sql, reader: true, result: { columns: stmt.columns().map((c) => c.name), rows, truncated } };
}

function appliedMigrationsOf(db: Database.Database): AppliedMigration[] {
  const rows = db
    .prepare(
      `SELECT module_id, version, applied_at, duration_ms, rows_changed FROM _substrat_migrations
        ORDER BY applied_at DESC, rowid DESC`,
    )
    .all() as Array<{
    module_id: string;
    version: string;
    applied_at: string | null;
    duration_ms: number | null;
    rows_changed: number | null;
  }>;
  return rows.map((r) => ({
    moduleId: r.module_id,
    version: r.version,
    appliedAt: r.applied_at ?? null,
    durationMs: r.duration_ms,
    rowsChanged: r.rows_changed,
  }));
}

function undrainedEventsFrom(db: Database.Database, limit: number, offset?: number): UndrainedEvents {
  const page = db.prepare(
    `SELECT * FROM _substrat_outbox WHERE drained_at IS NULL AND ${emittedHere()} ORDER BY id LIMIT ? OFFSET ?`,
  );
  // The kernel's read, shared with the DO: the envelope and the columns lifted beside
  // it (#1242, #1237) are decoded once, and a row that will not decode is stepped over
  // rather than stalling the scope on it (#1636).
  return undrainedEventsOf(
    readUndrainedOutbox((at, count) => page.all(count, at) as OutboxRow[], Math.min(assertRowLimit('limit', limit), 1000), offset),
  );
}

const redrainCountOf = (db: Database.Database, drainedBefore: string): number =>
  (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM _substrat_outbox
          WHERE drained_at IS NOT NULL AND drained_at < ?`,
      )
      .get(drainedBefore) as { c: number }
  ).c;

/**
 * #119: claim a host directory for this process, for one live `SqliteScopeHost`. The first host in
 * the process takes an exclusive lock on `_host.lock` (a SQLite file: `locking_mode = EXCLUSIVE`
 * plus a write holds SQLite's file lock until the connection closes); later hosts in the process
 * share it, and the last `release()` drops it. The operating system drops it when the process
 * exits, however it exits, so it never goes stale. No busy timeout: another process's claim is
 * refused at once — `conflict`, reason `host_dir_in_use`, naming the directory — never queued.
 */
function claimHostDir(dir: string): { release(): void } {
  const key = realpathSync(dir);
  let claim = PROCESS_HOST_DIRS.get(key);
  if (!claim) {
    const lock = new Database(join(key, '_host.lock'), { timeout: 0 });
    try {
      lock.pragma('locking_mode = EXCLUSIVE');
      // No journal file beside the directory: the one write only takes the lock.
      lock.pragma('journal_mode = MEMORY');
      lock.exec('CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id = 1), pid INTEGER NOT NULL, at TEXT NOT NULL)');
      lock.prepare('INSERT OR REPLACE INTO owner (id, pid, at) VALUES (1, ?, ?)').run(process.pid, new Date().toISOString());
    } catch (err) {
      lock.close();
      const code = (err as { code?: string }).code;
      if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') {
        throw substratError('conflict', `host directory already in use by another process: ${key} — one process owns a host directory`, {
          reason: 'host_dir_in_use',
        });
      }
      throw err;
    }
    claim = { lock, hosts: 0 };
    PROCESS_HOST_DIRS.set(key, claim);
  }
  claim.hosts += 1;
  const held = claim;
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      held.hosts -= 1;
      if (held.hosts > 0) return;
      PROCESS_HOST_DIRS.delete(key);
      held.lock.close();
    },
  };
}

export class SqliteScopeHost implements ScopeHost {
  readonly admin: HostAdmin;
  /**
   * Live reads are not available on this host (#938) — `never`, not `undefined`.
   *
   * This is the `clock?: never` seam (`CloudflareScopeHostOptions`) pointing the other
   * way. There, the hosted adapter refuses an option it could only honour for half of
   * the host's judgements; here, the pure adapter refuses a surface it cannot honour at
   * all. A live read needs something that outlives a request and can be woken when an
   * event lands. On Cloudflare that is the scope's own Durable Object, which the runtime
   * keeps addressable between requests. This host is a function call inside somebody
   * else's process: nothing here survives the return, so the only honest answer is that
   * there is no subscription to hand out.
   *
   * `never` rather than an omission, and rather than a `subscribe` that throws, because
   * those two fail in the places this one does not: an omission makes
   * `host.liveReads?.subscribe(…)` compile and silently do nothing, and a thrower moves
   * the discovery to runtime, in production, on the one path nobody drove in a test.
   * The field is declared so that reaching for it is refused by the compiler at the call
   * site — the same argument the clock seam makes in its own comment.
   *
   * What this costs, stated rather than hidden: nothing in the fan-out is held to a
   * CONTRACT suite, because a contract suite asserts the two adapters agree and on this
   * they deliberately do not. The tests live on `adapter-cloudflare` instead, beside the
   * only host that can run them. The day a pure host grows a long-lived transport, this
   * comment and those tests' home are the whole change.
   */
  readonly liveReads?: never;
  private readonly dir: string;
  /** #119: this host's share of its process's claim on `dir` (`claimHostDir`), released by `close()`. */
  private readonly owner: { release(): void };
  private readonly checker: PermissionChecker;
  private readonly directory: Database.Database;

  /**
   * K-68 (directory split), rfc/tenant-scale.md §11: the seam the directory crossing contract suite
   * is written against, over THIS host's one directory database. Where the Cloudflare adapter has a
   * registry object and one directory object per tenant, every port here reads and writes
   * `_directory.sqlite`, and a crossing completes in one transaction (`runCrossingSync`). The two
   * tables are created on first use, so a directory that never asks is unchanged. Step 3a: nothing in
   * the host calls it yet.
   */
  directoryObjects(): DirectoryObjects {
    this.directory.exec(DIRECTORY_CLAIMS_DDL);
    this.directory.exec(DIRECTORY_CROSSINGS_DDL);
    const sql = {
      all: (q: string, ...p: (string | number | null)[]) => this.directory.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q: string, ...p: (string | number | null)[]) => {
        this.directory.prepare(q).run(...p);
      },
    };
    return oneDatabaseDirectoryObjects(sql, {
      now: () => Date.parse(this.clock()),
      transaction: (fn) => this.directory.transaction(fn)(),
    });
  }

  /** A private directory seam: module SQL and scope/directory exports never reach it. */
  private continuationStore(scopeId: ScopeId, writable: boolean): ContinuationStore {
    const pruneExpired = () => this.directory.prepare(
      'DELETE FROM private_continuation_positions WHERE expires_at <= ?',
    ).run(Date.parse(this.clock()));
    return {
      keys: async () => {
        const row = this.directory.prepare(
          'SELECT keyring FROM private_continuation_keys WHERE scope_id = ?',
        ).get(scopeId) as { keyring: string } | undefined;
        return row ? JSON.parse(row.keyring) as ContinuationKeys : null;
      },
      setKeys: async (keys) => {
        this.directory.prepare(
          `INSERT INTO private_continuation_keys (scope_id, keyring) VALUES (?, ?)
           ON CONFLICT(scope_id) DO UPDATE SET keyring = excluded.keyring`,
        ).run(scopeId, JSON.stringify(keys));
      },
      position: async (id, expiresAt) => {
        if (writable) pruneExpired();
        const row = this.directory.prepare(
          `SELECT ciphertext FROM private_continuation_positions
           WHERE scope_id = ? AND expires_at = ? AND locator = ?`,
        ).get(scopeId, expiresAt, id) as { ciphertext: string } | undefined;
        return row ? { sealed: JSON.parse(row.ciphertext) as ContinuationPosition['sealed'], expiresAt } : null;
      },
      setPosition: async (id, position) => {
        pruneExpired();
        this.directory.prepare(
          `INSERT INTO private_continuation_positions (scope_id, expires_at, locator, ciphertext)
           VALUES (?, ?, ?, ?)`,
        ).run(scopeId, position.expiresAt, id, JSON.stringify(position.sealed));
        this.directory.prepare(
          `DELETE FROM private_continuation_positions WHERE rowid IN (
             SELECT rowid FROM private_continuation_positions WHERE scope_id = ?
             ORDER BY rowid DESC LIMIT -1 OFFSET ?)`,
        ).run(scopeId, CONTINUATION_POSITION_CAP);
      },
    };
  }
  private readonly scopes = new Map<string, ScopeRuntime>();
  private readonly scopesById = new Map<string, ScopeRuntime>();
  /** The runtimes holding an open `reader` (#1624), least recently read first — `READER_CAP`'s LRU. */
  private readonly readers = new Map<string, ScopeRuntime>();
  /** Per-tenant relational stores (#301), opened lazily and cached by `ref` (the bare
   *  `.sqlite` filename). The pure-adapter analogue of a per-tenant D1 — one file per
   *  (tenant, vertical, binding), physically separate from the scope DBs. */
  private readonly tenantStoreDbs = new Map<string, Database.Database>();
  private readonly operations = new Map<string, OperationHandler<never, unknown>>();
  private readonly modules = new Map<string, RegisteredModule>();
  /** #2430: what a registered module declares `holder: 'system'` — the role doors' refusal reads it. */
  private readonly reservedKeys = new Set<string>();
  /** #2447: every key a registered or listed module declares, marked or not — a role definition reads it. */
  private readonly declaredKeys = new Set<string>();
  /** #2430: the declared permission surface `registerModule` holds each module to, when given. */
  private readonly permissions: DeclaredPermissions | undefined;
  /** #2993: which modules a scope of each declared type runs; `declared: false` runs every module. */
  private readonly scopeTypePlan: ScopeTypePlan;
  /** #2993: a provisioned scope's type, read once from its directory row. A type never changes. */
  private readonly scopeTypeCache = new Map<string, string>();
  /** #1705: what this deployment exports to other verticals and imports from them. */
  private readonly crossVertical = new CrossVerticalRegistry();
  /** operation name → guards declared before it, in registration order (K-17). */
  private readonly guards = new Map<string, DeclaredGuard[]>();
  /** predicate name → the module-contributed implementation. Names are global. */
  private readonly predicates = new Map<string, { module: string; handler: GuardPredicate }>();
  /** operation names whose default binding some manifest withdrew (K-17). */
  private readonly scopeStoreRunners: Map<string, ScopeStoreRunner>;
  private readonly scopeStoreVertical?: string;
  private readonly scopeStoreLifecycle: ScopeStoreLifecycle;
  private readonly withdrawn = new Map<string, string>(); // operation → withdrawing module
  private readonly relations = new Map<string, Set<string>>();
  /** entityType → its derived FTS5 index (#827). One entity type, one index. */
  private readonly searchPlans = new Map<string, SearchIndexPlan>();
  /** #811: the paged lists modules declare, by entity type. Same one-owner rule as search. */
  private readonly listPlans = new Map<string, ListIndexPlan>();
  /** #119: entity type → its archive/trash plan, from every registered module. */
  private readonly statePlans = new Map<string, EntityStatePlan>();
  /** #2166: entity type → the updated stamps the host holds, from every registered module. */
  private readonly updatedStampPlans = new Map<string, UpdatedStampPlan>();
  /** #2068: each registered module's erasure, in registration order — what `shredSubject` runs. */
  private readonly erasurePlans: ModuleErasurePlan[] = [];
  /** entityType → the declared attachment gate (#473): read key + write key (default: read). */
  private readonly attachmentTargets = new Map<string, AttachmentGate>();
  /** entityType → the `uploadLinks` policy its `attachmentTargets` entry declares; absent = no links. */
  private readonly uploadLinkPolicies = new Map<string, UploadLinkPolicy>();
  /** operation name → who binds it: the owning module, its entitlementKey and its declared
   *  schedules — the §4.3 gate's input, resolved per invoke by `requiredEntitlementFor` (#1654). */
  private readonly operationEntitlement = new Map<string, OperationEntitlement>();
  /**
   * #893: name → the declared input schema, parsed before guards and handler.
   * Populated only by `registerModule` — a bare `defineOperation` (tests, glue)
   * carries no declaration and stays unparsed, exactly as it carries no manifest
   * and stays ungated.
   */
  private readonly operationInput = new Map<string, { parse(value: unknown): unknown }>();
  /**
   * #129: name → the entity whose version an `If-Match` is compared against.
   * Populated only by `registerModule`, for the same reason `operationInput` is:
   * a bare `defineOperation` carries no declaration to read one off.
   */
  private readonly operationConcurrency = new Map<string, { entity: string; idFrom: string }>();
  /**
   * #119: name → the entity the operation addresses by id, its declared key and whether it
   * reaches a trashed one — what the host's trash refusal reads. Populated by `registerModule`.
   */
  private readonly operationTarget = new Map<string, OperationTarget>();
  /**
   * #116: the operations that declared `idempotency: false` — a set of refusals,
   * because that is what the declaration is. Every name NOT in here honours an
   * `Idempotency-Key`, which is the default and the reason it is a set of
   * exceptions rather than a map of participants.
   */
  private readonly operationIdempotencyOptOut = new Set<string>();
  /** #2821: the operations that declared `impersonation: 'refused'` — no session may invoke them. */
  private readonly operationImpersonationRefused = new Set<string>();
  /**
   * #2387: the operations held to a `ctx.check` — declared with a `permission`, handler authored
   * (`checkHeldOperationsOf`). One that returns without asking is recorded (`noteUncheckedCompletion`).
   */
  private readonly operationCheckHeld = new Set<string>();
  private readonly roles = new Map<string, RoleDefinition>(); // 'tenantId/roleKey'
  /** Executor id → {eventType, handler} (K-22 §4.2). Host code, not module code. */
  private readonly executors = new Map<string, RegisteredEffector>();

  /**
   * `<moduleId>/<job>` → the pass body and its default step policy (#1577). Host
   * code like `executors`, and keyed the way a run row is: the coalescing key's
   * first two thirds, so a run picked off the table finds its handler by the
   * columns it already carries.
   */
  private readonly jobs = new Map<string, JobRegistration>();
  /**
   * The event an executor is effecting, stamped onto the admin rows it writes (K-22). Like
   * `onBehalfOf`, only ever set on a VIEW (`causedByView`, or `attributed` with a
   * `causedBy`), never on the host: a field set around the handler's `await` stamped every
   * admin call the host served meanwhile — a staff call included — with that event (#2055).
   */
  private readonly causedBy: string | null = null;
  /**
   * #977: the person an attributed admin view's actions are taken for. Only ever set on a
   * VIEW (`attributed`, a Proxy whose `onBehalfOf` answers from the view), so a host shared across
   * requests never carries one request's person into another's audit row.
   */
  private readonly onBehalfOf: OnBehalfOf | null = null;
  /** K-73: the actor whose reads are being summarized, if any (`summarizeAccess`). */
  private readonly accessSummary: { current: AccessSummary | null } = { current: null };
  private readonly systemPrincipal: PrincipalId = principalId.parse(ulid());
  private readonly secretBox: SecretBox;
  /** #3464: the canary mode `secretBox` was guarded with, which its preflight reports. */
  private readonly secretBoxCanaryMode: SecretBoxCanaryMode;
  /** The parsers attachment text is extracted with (K-43); the host's own, never imported here. */
  private readonly attachmentExtractors: readonly AttachmentExtractor[];
  /** D-85 (#3752): `SqliteScopeHostOptions.containerPasses`. */
  private readonly containerPasses: ContainerPassLauncher | undefined;
  /** D-85: whether container passes are recorded (`SqliteScopeHostOptions.passRecords`). */
  private readonly passRecords: boolean;
  /** B18: `SqliteScopeHostOptions.intentCaps`. */
  private readonly intentCaps: boolean;
  private readonly wrapBlobStore: (store: TenantBlobStore, ref: string) => TenantBlobStore;
  private readonly attachmentTextBounds: AttachmentTextBounds;
  private readonly fetchImpl: FetchLike;
  private readonly streamIdleMs: number | undefined;
  private readonly connectorCalls: ConnectorCallRecorder;
  private readonly clock: Clock;
  /** K-63: `SqliteScopeHostOptions.personProfiles`, the read behind `ctx.personProfile`. */
  private readonly personProfiles: PersonProfileReader | undefined;
  /** #3540: whether purge schedules are due by their rows (`SqliteScopeHostOptions.purgeDue`). */
  private readonly purgeDueByEvent: boolean;
  /**
   * #3540: every registered schedule declared `due: 'event'`, by operation — what `ctx.scheduleDue`
   * may name, and the operations whose every run clears their date in its own transaction.
   */
  private readonly dueSchedules = new Map<string, DueSchedule>();
  /** D-85: the modules that declare jobs, and every declared job by name (`declaredJobsOf`). */
  private readonly jobDeclarers: { manifest: ModuleManifest; jobs: JobDeclarations }[] = [];
  private declaredJobs: ReadonlyMap<string, DeclaredJob> = new Map();
  private readonly versionId: string | null;
  /** #4591: `SqliteScopeHostOptions.readSignals`. */
  private readonly readSignals: boolean;
  private readonly readSignalLimits: ReadSignalLimits;
  /** #4591: the directory's connection as signals watch it, and the raw one; null with signals off. */
  private directoryWatch: { readonly connection: WatchedConnection; readonly raw: Database.Database } | null = null;
  /**
   * #4591: the read being recorded now, for the statements of the run that records it — on the
   * directory and on the scope alike. It follows the run's async context rather than sitting in a
   * field, because watched runs of different scopes interleave across an `await` (each scope's actor
   * serialises only its own), and one host-wide slot would hand one scope's directory reads to
   * another's record, or to none.
   */
  private readonly recordingRead = new AsyncLocalStorage<ReadRecord>();
  /** #4591: the read tables sockets were opened with, by hash. */
  private readonly readTables = new Map<string, ReadTable>();
  /**
   * #4361 row 7: name → the declared check of a read whose answer depends on the person only through
   * it (`sharedReadChecksOf`). A pass runs such a read once for everyone it admits.
   */
  private readonly operationSharedCheck = new Map<string, (ctx: OperationContext, input: unknown) => Promise<void>>();
  /** K-74: the broker each scope hands off to, or null (off). */
  private readonly deliveryBroker: ((ids: { tenantId: TenantId; scopeId: ScopeId; environment: string }) => DeliveryBroker) | null;
  private readonly brokerTelemetry: SqliteScopeHostOptions['brokerTelemetry'] | null;
  /** K-74: each scope's handoff marks, a cache of what its broker holds (`DeliveryBroker.marks`). */
  private readonly handoffMarks = new Map<string, HandoffMarks>();
  /** #3639: the environment each scope last handed off to, so erasure reaches that broker after the rule moved. */
  private readonly handoffEnvironments = new Map<string, string>();
  /** A5: `deliveryHandoff`, and each scope's mode (in memory, as the marks are). */
  private readonly deliveryHandoff: 'always' | 'by-mode';
  /**
   * A5: each live scope (absent: off); `lake` (A6, #3472) when the lake is its broker's, `relay`
   * (K-74) when its events go to the app's relay as well.
   */
  private readonly deliveryModes = new Map<string, { lake?: boolean; relay?: boolean }>();
  private readonly migrationsDigest: string | undefined;
  /** #1746: where `ctx.log` lines go — the console unless a caller (a test) says otherwise. */
  private readonly logSink: ModuleLogSink;
  /** #1901: where async work's invocation lines go. */
  private readonly invocationLineSink: InvocationLineSink;
  // The mint for event ids (#956) is NOT here: it lives on `ScopeRuntime`, one per
  // scope, seeded from that scope's persisted maximum (#1335). Its own monotonic
  // floor, because the timestamp it stamps comes from `this.clock` — a scripted
  // clock behind the wall clock would otherwise be dragged forward by the
  // process-wide `ulid()` that every other id here still uses.

  constructor(options: SqliteScopeHostOptions) {
    this.secretBoxCanaryMode = options.secretBoxCanary ?? 'off';
    this.secretBox = options.secretBox
      ? guardSecretBox(options.secretBox, this.secretBoxCanaryRecords(), this.secretBoxCanaryMode)
      : unconfiguredSecretBox;
    assertAttachmentExtractors(options.attachmentExtractors ?? []);
    this.attachmentExtractors = options.attachmentExtractors ?? [];
    this.containerPasses = options.containerPasses;
    this.passRecords = options.passRecords === true;
    this.intentCaps = options.intentCaps === INTENT_CAPS_BROKER;
    this.wrapBlobStore = options.wrapBlobStore ?? ((store) => store);
    this.attachmentTextBounds = resolveAttachmentTextBounds(options.attachmentTextBounds);
    // #2498: whatever fetch is injected, a sized stream body reaches it converted (`fetchLikeOf`).
    this.fetchImpl = fetchLikeOf(options.fetch ?? globalFetch);
    this.streamIdleMs = options.streamIdleTimeoutMs;
    this.connectorCalls = options.connectorCalls ?? noopConnectorCallRecorder;
    this.clock = options.clock ?? (() => instant.parse(new Date().toISOString()));
    this.personProfiles = options.personProfiles;
    this.purgeDueByEvent = options.purgeDue === 'event';
    this.versionId = options.versionId ?? null;
    this.readSignals = options.readSignals === true;
    this.readSignalLimits = options.readSignalLimits ?? READ_SIGNAL_LIMITS;
    this.deliveryBroker = options.deliveryBroker ?? null;
    this.deliveryHandoff = options.deliveryHandoff ?? 'always';
    this.brokerTelemetry = options.brokerTelemetry ?? null;
    this.migrationsDigest = options.migrationsDigest;
    this.permissions = options.permissions;
    this.scopeTypePlan = scopeTypePlanOf(options.permissions);
    // #2430: what the declared surface reserves holds here too, whatever is registered under its ids.
    for (const m of options.permissions?.modules ?? []) {
      noteReservedKeys(this.reservedKeys, m.manifest);
      noteDeclaredKeys(this.declaredKeys, m.manifest);
    }
    this.scopeStoreVertical = options.scopeStores?.vertical;
    this.scopeStoreRunners = scopeStoreRunnersOf(options.scopeStores);
    this.scopeStoreLifecycle = scopeStoreLifecycleOf(this.scopeStoreRunners);
    this.logSink = options.logSink ?? consoleLogSink;
    this.invocationLineSink = options.invocationLineSink ?? consoleInvocationLineSink;
    // Every option is read above and here, BEFORE the directory is claimed: an option that throws
    // (a getter, a bad value) then fails the constructor with nothing yet held.
    const customChecker = options.checker;
    this.dir = options.dir;
    mkdirSync(this.dir, { recursive: true });
    // #119: from the claim to the end of the constructor is ONE guard. A constructor that throws
    // leaves no host for anyone to close, so whatever it opened must be released here, and the
    // only way to keep that true as lines are added is that every line after the claim is inside
    // this `try`. Do not add work after it; add it inside, before `this.owner`.
    const owner = claimHostDir(this.dir);
    let directory: Database.Database | undefined;
    try {
      directory = new Database(join(this.dir, '_directory.sqlite'));
      this.directory = directory;
      this.directory.pragma('journal_mode = WAL');
      this.ensureDirectorySchema();
      this.loadRoles();
      // #4591: before anything holds the directory, so every statement on it is seen.
      if (this.readSignals) {
        const connection = watchConnection(directory, DIRECTORY_TABLES, {
          // Outside the recorded read: the pass a write queues is not part of it.
          wrote: (tables) => this.recordingRead.exit(() => {
            for (const rt of this.scopes.values()) if (rt.signals) noteScopeWrite(rt.signals, tables);
          }),
          recording: () => this.recordingRead.getStore() ?? null,
        });
        this.directoryWatch = { connection, raw: directory };
        this.directory = connection.db;
      }
      // #2263: whichever checker evaluates, a peer holds only what the running declaration names.
      this.checker = boundToPeerDeclarations(
        customChecker ??
        createTupleChecker({
          directory: this.directory,
          scopeDb: (scopeId) => this.scopesById.get(scopeId)?.db,
          getRole: (tenantId, key) => this.roles.get(`${tenantId}/${key}`),
          // #956: the evaluator judges `expires_at` against the host's clock, so a
          // scripted one can actually expire a grant. A caller-supplied `checker`
          // keeps its own time source — this only binds the built-in one.
          clock: () => this.clock(),
        }),
        () => this.peerDeclarations(),
        // App contracts step 5: a bound install holds the keys its live markers open on the scope checked.
        (caller, node) => {
          const db = node.scopeId ? this.scopesById.get(node.scopeId)?.db : undefined;
          return db ? boundOfferedKeys(switchSqlOf(db), this.offerDeclarations(), caller) : new Set<string>();
        },
        // D-96 (#3436): a person question holds the keys of the person contract this code offers.
        () => this.offerDeclarations().get(PERSON_CONTRACT_OFFER)?.permissions ?? new Set<string>(),
      );
      this.admin = this.buildAdmin();
      this.owner = owner;
    } catch (err) {
      // A host that never finished opening owns nothing: the next one may open the directory.
      directory?.close();
      owner.release();
      throw err;
    }
  }

  /**
   * The directory schema, applied on every open, and inside a restore's transaction onto an
   * emptied directory (#40, #1912).
   *
   * Extracted from the constructor so the two callers cannot drift: a dump taken before
   * a directory migration carries the OLD shape, so replaying it verbatim would roll the
   * schema backwards and the next read of a newer column would fail with a bare `no such
   * column`. Every statement is IF NOT EXISTS and `ensureDirectoryColumns` probes before
   * it alters, so this only ever adds back what a copy did not carry.
   *
   * It is also one of two hand-written copies of the directory spine (#969). The other is
   * `DIRECTORY_DDL` in `adapter-cloudflare/src/control-plane-do.ts`, and the two must
   * describe the same schema: this side is dev, CI, self-host and escrow, that side is
   * production. So a new directory table both adapters need, or a new column on a table
   * they both build, is added HERE and THERE — and for a directory created before it, to
   * both adapters' `ensureDirectoryColumns` as well.
   * `pnpm lint:spine-ddl` (`tools/spine-ddl-drift.mjs`) refuses a divergence by executing
   * each side's DDL plus those later ALTERs and comparing the schemas a query would
   * actually meet — columns, indexes and foreign keys. What it does not judge: a table
   * present on one side only, which it reports as a note because the adapters legitimately
   * partition the spine differently, and triggers or CHECK constraints, which it does not
   * compare at all (the spine has none).
   * Keeping the copies and gating them, rather than moving the DDL into the kernel, is the
   * recorded answer to #969; `docs/architecture/kernel-design.md` §8 says why.
   */
  private applyDirectorySchema(): void {
    execSqlStatements(this.directory, `
      -- The tenant registry (control-plane.md §4.1). Before this a tenant was an
      -- FK string on scope rows; now it is a real record with a lifecycle status.
      CREATE TABLE IF NOT EXISTS tenants (
        tenant_id TEXT PRIMARY KEY,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        -- When the tenant last entered the deleting state; NULL otherwise. The
        -- grace-window reap sweep ages a tenant off this (§4.8), mirroring archived_at.
        deleting_at TEXT,
        -- Provenance (#412): the tenant that provisioned this one via a manager
        -- vertical, or NULL for a direct staff create. A FK to another tenants row.
        provisioned_by_tenant TEXT REFERENCES tenants(tenant_id)
      );
      -- The scope directory (§3.2). slug/kind/name/vertical are nullable HERE but
      -- required (except vertical) by the scope contract: the column set must be
      -- identical whether the table was created fresh or ALTERed up from the
      -- pre-directory shape (see ensureDirectoryColumns), and SQLite cannot ADD a
      -- NOT NULL column without inventing a default for existing rows. Nothing
      -- writes null — provisionScope always resolves a value, and the backfill
      -- fills legacy rows — so Zod is the enforcement point on read.
      CREATE TABLE IF NOT EXISTS scopes (
        scope_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        parent_scope_id TEXT,
        -- #2993: the declared type this scope was provisioned as, fixed for its life. NULL is
        -- 'home', which every row from before scope types is.
        scope_type TEXT,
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
        provisioned_version_id TEXT,
        -- Last FAILED migration attempt (§5.3). All null / 0 = healthy. Written on
        -- the failure path so a scope that fails closed stops rendering as active;
        -- cleared on the next success. See applyPendingMigrations.
        migration_failed_version TEXT,
        migration_error TEXT,
        migration_attempts INTEGER NOT NULL DEFAULT 0,
        migration_last_attempt_at TEXT,
        -- Fork provenance (preview-and-snapshots.md §3): the scope this one was
        -- copied from, and when. Both null for a normally-provisioned scope.
        forked_from TEXT,
        forked_at TEXT,
        -- Retention horizon for forks (preview-and-snapshots.md §3): the GC sweep
        -- reaps a fork past this instant. Null = no expiry.
        expires_at TEXT,
        -- The dispatch script this scope's data lives in (#286). NULL = legacy
        -- per-version dispatch (the bound version's own script).
        serving_ref TEXT,
        -- When the scope last entered the archived state (§4.4). Drives the reap sweep's
        -- age filter; null for scopes that never archived, cleared on unarchive.
        archived_at TEXT,
        -- #1524: the status it was archived FROM. 'provisioning' = it never held data, so the
        -- storage gauge neither reads nor counts it. Written with archived_at, cleared with it.
        archived_from_status TEXT,
        created_at TEXT NOT NULL
      );
      -- #1722: additive copy inventory; historical audit backfill is a separate act.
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
      -- Private host state. Module SQL opens only the scope file, never this directory;
      -- neither table is included in directory exports or scope dumps (#2074).
      CREATE TABLE IF NOT EXISTS private_continuation_keys (
        scope_id TEXT PRIMARY KEY,
        keyring TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS private_continuation_positions (
        scope_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        locator TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        PRIMARY KEY (scope_id, expires_at, locator)
      );
      CREATE INDEX IF NOT EXISTS private_continuation_positions_expiry
        ON private_continuation_positions (expires_at);
      ${PEER_BINDINGS_DDL}
      -- D-83 (#3530 step 3): an app's named environments, each over its tagged, pinned preview.
      ${APP_ENVIRONMENTS_DDL}
      ${ENVIRONMENT_SECRETS_DDL}
      -- The hostname map (K-26). A single environment-wide router resolves against
      -- this before dispatching to the vertical's worker.
      --
      -- The surface column is why one hostname per scope was not enough: the shop
      -- fronts a storefront AND a back office from one scope. The region column is
      -- Regional Services, which Cloudflare configures per hostname — the reason
      -- residency lives here rather than in a router deployed per jurisdiction.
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
        -- Cloudflare-for-SaaS issuance (§4.7): CF's custom-hostname id + the DNS records
        -- to publish (JSON). NULL for a platform hostname / a still-pending custom domain.
        custom_hostname_id  TEXT,
        validation_records  TEXT
      );
      CREATE INDEX IF NOT EXISTS hostnames_scope ON hostnames (scope_id, surface);
      CREATE INDEX IF NOT EXISTS hostnames_status ON hostnames (status);
      -- Per-tenant relational stores (#301). One row per (tenant, vertical, binding): the
      -- platform-minted per-tenant store a vertical declared as a tenantStoreNeed. ref
      -- is the opaque store handle — a per-tenant .sqlite path token here, a D1
      -- database_id on Cloudflare. The row is the idempotency + reap ledger: a retried
      -- provision re-resolves the SAME ref rather than minting a second database, and the
      -- platform knows what to tear down when a tenant is reaped (no orphaned databases).
      CREATE TABLE IF NOT EXISTS tenant_stores (
        tenant_id  TEXT NOT NULL,
        vertical   TEXT NOT NULL,
        binding    TEXT NOT NULL,
        kind       TEXT NOT NULL,
        ref        TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, vertical, binding)
      );
      -- Per-tenant blob stores (#473) — the tenant_stores twin for attachment bytes.
      -- ref is the opaque handle: a per-tenant directory token here, an R2 bucket name
      -- on Cloudflare. Same idempotency + reap ledger role.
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
      -- The vertical + version registry (#31). A scope binds to a VERSION, so
      -- dev/staging/prod are the same vertical pinned differently, and a preview
      -- deployment is a version nothing has been promoted to yet.
      CREATE TABLE IF NOT EXISTS verticals (
        slug         TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        source       TEXT NOT NULL,
        -- The tenant that OWNS this vertical (builder-plane.md). NULL = platform-owned.
        -- Denormalized nullable column so ownership is queryable without parsing slugs.
        owner_tenant TEXT,
        -- The vertical's declared env-spec (moduleManifest.envSpec) as JSON, so a host or
        -- console can render a config form for any registered vertical. NULL = declares none.
        env_spec     TEXT,
        -- Registry-driven install (marketplace-publish.md §3): {entitlements, ownerGrants,
        -- provides, requires} as one JSON blob, so the dashboard installs without a hardcoded
        -- catalog entry. NULL = none declared.
        install_spec TEXT,
        -- Published to the public marketplace (marketplace-publish.md §2). 0 = private to
        -- owner_tenant. Its own column: set on insert, updated by the publish action, never
        -- clobbered by a re-push refresh.
        listed       INTEGER NOT NULL DEFAULT 0,
        -- A builder's pending publish request (marketplace-publish.md §5): ISO timestamp when
        -- the owner asked to be listed, awaiting staff review. NULL = none / resolved.
        publish_requested_at TEXT,
        -- New installs BLOCKED (staff kill-switch). 1 = hidden from the install catalog
        -- and provisioning refuses, for everyone including the owner. Existing scopes
        -- keep running — this gates provisioning, not serving.
        installs_blocked INTEGER NOT NULL DEFAULT 0,
        -- Tenant-provisioner capability (#412). 1 = this vertical's scopes may enqueue
        -- provision-tenant / set-entitlements intents the platform executes. A staff
        -- grant (set_vertical_tenant_provisioner), never set on insert or re-push.
        tenant_provisioner INTEGER NOT NULL DEFAULT 0,
        -- Email-sender capability (#303). 1 = this vertical's scopes may POST to the control
        -- plane's /internal/email/send relay and have transactional mail sent for them. A staff
        -- grant (set_vertical_email_sender), never set on insert or re-push.
        email_sender INTEGER NOT NULL DEFAULT 0,
        -- D-94: the scope a person the app holding it let build pushed this app for (a plugin),
        -- written at its registration by that push and never changed. NULL for every other app.
        built_for_scope TEXT,
        -- The owner's Workers trace rates (#3358), 0–1, for the serving script and for each
        -- version's archive (preview) script, NULL read as 0. Read at upload; set_vertical_trace_sampling only.
        trace_sampling REAL,
        preview_trace_sampling REAL,
        -- The ONE stable serving script (#286): the name every new scope's data DO
        -- lives in, the version it currently runs, and the DO-class/migration-tag
        -- base the next in-place upload diffs against.
        serving_ref TEXT,
        serving_version_id TEXT,
        serving_do_classes TEXT,
        serving_migration_tag TEXT,
        -- K-65 (#3539 part 2): each earlier major still served beside the current one, on a
        -- script of its own (JSON, oldest first: earlierMajor). NULL: one major, one script.
        earlier_majors TEXT,
        created_at   TEXT NOT NULL
      );
      -- admission: 'pending' until the gates pass. A push is not a deploy, and
      -- bind_scope_version refuses anything not admitted -- which is what makes
      -- that sentence structural rather than a convention.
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
        -- The pushed DeployManifest (JSON) — what a serve rebuilds upload metadata
        -- from (#286). NULL = pre-#286 push, archivable but never served in place.
        -- Stored WITHOUT its SQL migrations, which live in vertical_version_migrations (#1764).
        manifest_json     TEXT,
        -- How many migration rows the version stored. NULL = it carries no SQL to show.
        migration_count   INTEGER,
        -- 1 once the SQL is out of manifest_json. NULL = stored before #1764, not yet backfilled.
        migrations_split  INTEGER,
        -- 1 once migration_digest is the one derived from the stored migrations (#2339).
        -- NULL = stored before, still the pushed digest; derived on its next read.
        migration_digest_derived INTEGER,
        -- #2351: the digest of the migrations read from the version's bundle. NULL = never read.
        migrations_extracted TEXT,
        -- #3612: the sha256 the control plane took of the module bytes it stored. NULL = pushed before.
        bundle_digest     TEXT,
        -- #3374 (c): the date the version stops being served, set by staff (K-58 step 7). NULL = none.
        retires_at        TEXT,
        created_at        TEXT NOT NULL,
        UNIQUE (vertical_slug, version)
      );
      ${VERSION_MIGRATIONS_DDL}
      ${VERTICAL_SCOPE_STORES_DDL}
      ${DEPLOYMENT_WIRE_AUTH_DDL}
      -- Channels (#31 step 2): a named pointer per vertical. Promotion moves it,
      -- and promotion is where the migration and permission diffs fire — the
      -- moment a change reaches anyone, rather than the moment it was typed.
      CREATE TABLE IF NOT EXISTS vertical_channels (
        vertical_slug TEXT NOT NULL,
        channel       TEXT NOT NULL,
        version_id    TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        PRIMARY KEY (vertical_slug, channel)
      );
      -- The promotion timeline (append-only). The channel row remembers only where it
      -- points now; this remembers every move — what went live, what it replaced, who
      -- and exactly when. "at" is the PITR anchor a data rollback would rewind to
      -- (preview-and-snapshots.md §7). Never updated, never deleted except with the
      -- vertical itself.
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
      -- Organizations inside a tenant (K-22). Membership tuples point at these and
      -- grantToOrg targets them. Before this the id was a free-form string with no
      -- record, so a typo addressed a phantom org. The tenant_id column is also
      -- kernel-design §4.3's required orgId <-> tenantId join.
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
        -- K-21: see the note on _substrat_tuples. Membership lives here, so this
        -- is the column removeMember writes.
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
      -- Per-tenant SKU flags (control-plane.md §4.3). A module loads for a tenant
      -- only if the tenant holds its manifest.entitlementKey — default-deny.
      -- #33 widens the flag into a plan: expires_at is enforced at the gate
      -- (lazy-at-read, like tuple expiry); quota/plan are expression the builder
      -- portal consumes; granted_at/granted_by are stamped platform-side and
      -- NULL only on rows born before the widening.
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
      -- The identity seam (D-16; control-plane.md §6). An external identity
      -- (provider + external_id — an auth adapter at the edge) maps to a
      -- principal + home node. Provider-keyed so Better Auth, an OIDC issuer, or
      -- several at once coexist. Authentication input only — authorization stays
      -- in the tuples above.
      -- Registered identity pools (K-23). A provider declares its topology before it
      -- may link, so the directory knows whether the same externalId in two tenants is
      -- one human (central) or two (tenant-bound). tenant_id is non-null exactly when
      -- tenant-bound.
      CREATE TABLE IF NOT EXISTS _substrat_identity_pools (
        provider   TEXT PRIMARY KEY,
        topology   TEXT NOT NULL,
        tenant_id  TEXT,
        created_at TEXT NOT NULL
      );
      -- The integrations hub (#101). Keyed on (tenant, vertical, provider): a
      -- vertical is a blast-radius boundary (D-30) and verticals are built by
      -- different companies (D-33), so one vendor's host code must not reach a
      -- credential another vendor connected.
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
      -- kernel's fragment. On a directory that already has the index this is a no-op
      -- (IF NOT EXISTS matches the name), and ensureConnectionsLiveIndex re-keys it.
      ${CONNECTIONS_LIVE_INDEX}
      -- Sealed credentials, in their own table so that reading a connection's
      -- METADATA never touches ciphertext. Nothing above SecretBox sees plaintext.
      CREATE TABLE IF NOT EXISTS _substrat_connection_secrets (
        connection_id TEXT PRIMARY KEY,
        key_id        TEXT NOT NULL,
        ciphertext    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      -- Each connection's SEALING keypair (#687, design/signature-contact-carrier.md).
      -- The public half is projected into scopes so module code can seal a value TO
      -- this connector before emitting it; the private half is sealed under the host
      -- SecretBox exactly as the credential above is, and never leaves the directory.
      -- Keyed (connection_id, key_id) — a MAP from day one even holding one member,
      -- because widening a single-key column into a set later is a migration against
      -- live connections and starting with the map is free (D-4).
      CREATE TABLE IF NOT EXISTS _substrat_connection_keys (
        connection_id TEXT NOT NULL,
        key_id        TEXT NOT NULL,
        public_key    TEXT NOT NULL,
        wrapped_key_id TEXT NOT NULL,
        wrapped_private TEXT NOT NULL,
        created_at    TEXT NOT NULL,
        retired_at    TEXT,
        PRIMARY KEY (connection_id, key_id)
      );
      -- The CURRENT key a new seal uses. Partial-unique rather than a column on the
      -- connection: rotation retires a row and inserts a new current one, and old
      -- ciphertext stays openable because its own key_id row is still here.
      CREATE UNIQUE INDEX IF NOT EXISTS _substrat_connection_keys_current
        ON _substrat_connection_keys (connection_id) WHERE retired_at IS NULL;
      -- Connection grants as the directory records them (#592) — the durable half
      -- of grantToConnection, written alongside the enforcement tuple. The tuple
      -- lives where it is checked; this row is what provision/reconcile gather
      -- FROM, so a scope provisioned after the grant holds the same grants as one
      -- provisioned before it. Tombstoned by revokeConnection's cascade (K-21).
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
      -- A connector's own durable state (#101 gap 3), keyed by connection. The
      -- dispatch-idempotency ledger: (connection, event key) -> what was done,
      -- so a redelivery skips instead of repeating an outward effect. Directory-
      -- side because a connector cannot write the scope during its own dispatch.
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
      CREATE TABLE IF NOT EXISTS _substrat_identities (
        provider     TEXT NOT NULL,
        external_id  TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        tenant_id    TEXT NOT NULL,
        scope_id     TEXT,
        created_at   TEXT NOT NULL,
        PRIMARY KEY (tenant_id, provider, external_id)
      );
      -- Append-only control-plane audit trail (control-plane.md §4.4). Lives in
      -- the directory, not a scope DB: it records cross-tenant staff actions and
      -- is stamped host-side. Never UPDATEd, never DELETEd.
      -- Staff READS (K-24). Separate from the admin log because they are two
      -- things: a mutation is permanent evidence, a read is operational history.
      -- One table would force one retention policy on both, the stricter would
      -- win, and read noise would bury the mutation rows an auditor came for.
      --
      -- drained_at marks a row shipped to Tier 2. ONLY drained rows may be
      -- pruned: expiring on age alone would destroy evidence while calling
      -- itself retention. The sweep's ship→stamp→prune cycle is what closes the
      -- window (kernel sweepAccessLog); a deployment that configures no sink
      -- drains nothing and the window stays unbounded — still stated, but now
      -- something the operator opts out of rather than something imposed.
      CREATE TABLE IF NOT EXISTS _substrat_access_log (
        id           TEXT PRIMARY KEY,
        actor        TEXT NOT NULL,
        method       TEXT NOT NULL,
        tenant_id    TEXT,
        scope_id     TEXT,
        params       TEXT,
        -- What separates navigation from an incident: "called listScopes" against
        -- "enumerated 4,000 tenants". A log that cannot tell them apart is a log
        -- nobody reads.
        result_count INTEGER NOT NULL,
        -- #2860: the person a delegated read was made for (JSON OnBehalfOf), NULL when no
        -- customer session carried it.
        on_behalf_of TEXT,
        drained_at   TEXT,
        at           TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS _substrat_access_log_actor ON _substrat_access_log (actor, id);
      CREATE INDEX IF NOT EXISTS _substrat_access_log_tenant ON _substrat_access_log (tenant_id, id);
      -- Per-subject encryption keys (#37). In the DIRECTORY on purpose: these keys seal
      -- PII inside platform-retained copies of SCOPE databases, so keeping them in the
      -- scope DB would mean every backup carried both halves and a restore silently
      -- reversed every erasure it rolled past. master-plan.md:316 — "GDPR erasure claims
      -- are only as credible as the key store's independence".
      --
      -- The DEK is never stored raw: wrapped_dek is sealed by the host SecretBox, so a
      -- directory dump carries wrapped keys and the master key is somewhere else again.
      --
      -- A shred CLEARS wrapped_dek and stamps shredded_at, keeping the row. The row IS the
      -- tombstone: without it a later seal would mint a fresh key for the same subject and
      -- quietly restore readability the erasure was supposed to end. A key store that
      -- forgets who was erased can only erase them once.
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
      -- #3464: the canary every seal opens first when the host is told a mode (secret-box-canary.ts).
      ${SECRET_BOX_CANARY_DDL}
      -- K-70: one key per owner of the admin log's whole archive in the lake (directory-lake-archive.ts).
      ${ADMIN_ARCHIVE_KEYS_DDL}
      ${IMPERSONATION_DDL}
      ${SYSTEM_SWITCHES_DDL}
      ${MEMBERSHIP_FENCES_DDL}
      ${PEER_SWITCHES_DDL}
      ${SWITCH_OWED_DDL}
      -- K-63 (#3624): erasures owed to a master's dependents, kept until each door answers.
      ${DEPENDENT_ERASURES_DDL}
      CREATE TABLE IF NOT EXISTS _substrat_admin_log (
        id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        -- Nullable: a platform-level action targets no tenant (K-23).
        tenant_id TEXT,
        scope_id TEXT,
        vertical TEXT,
        before TEXT,
        after TEXT,
        -- The event that caused this action, when one did (K-22 §4.2). This is
        -- what joins the connector seam's two halves: the module's emit and the
        -- executor's effect. Null for a staff member acting directly.
        caused_by TEXT,
        -- #977: the person the action was taken for (JSON OnBehalfOf: principal, tenant,
        -- K-42 impersonation), read off a verified credential. Null when no customer
        -- session carried the call.
        on_behalf_of TEXT,
        at TEXT NOT NULL
      );
      -- Every admin-log index, from the kernel's one list (#2064), which the legacy
      -- rebuild below runs again after its rename.
      ${ADMIN_LOG_INDEXES_SQL}
      -- Operational failures (#559): what the platform could NOT do. Unlike the
      -- never-swept admin log above, this is retention-bounded telemetry, pruned
      -- on write (OPS_FAILURE_RETENTION_DAYS). reference carries the upstream
      -- provider's trace handle so a CI error line resolves to a row here.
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
      -- #1233: fingerprint-grouped failure classes ("issues"), materialized on
      -- every ops-failure insert. The row OWNS its counters: the evidence beneath
      -- it prunes at 90 days, and a count must survive its own exemplars.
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
      -- #1748: tenant findings and their suppress rules — kernel-owned DDL (findings.ts).
      ${FINDINGS_DDL}
      -- D-92 Q3: support grants, a tenant's time-bound trace read for one app's developer — kernel-owned DDL (support-grants.ts).
      ${SUPPORT_GRANTS_DDL}
      -- The durable sweep record (#1232): one row per unit outcome per pass —
      -- a connection swept/skipped/failed, a schedule fired/skipped/failed. What
      -- makes "when was this last swept" answerable after the log line rolls off.
      -- Retention-bounded harder than ops failures (SWEEP_RUN_RETENTION_DAYS):
      -- high-frequency telemetry whose job is the recent-runs strip.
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
        -- #1232 freshness rows: the judged event type (its own dimension, never
        -- the operation column) and the newest matching evidence. NULL on other kinds.
        event_type TEXT,
        observed_at TEXT,
        -- #1840 platform-request rows: the drain pass's fleet-wide totals, as JSON.
        -- NULL on every other kind.
        platform_requests TEXT,
        at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS _substrat_sweep_runs_unit ON _substrat_sweep_runs (kind, unit, id);
      -- (request_id, kind, unit) since #1572; a directory holding the older
      -- (request_id, unit) is rebuilt by ensureSweepRunsIntentKind, not by this line.
      ${SWEEP_RUNS_INTENT_INDEX}
      CREATE INDEX IF NOT EXISTS _substrat_sweep_runs_tenant ON _substrat_sweep_runs (tenant_id, id);
      CREATE INDEX IF NOT EXISTS _substrat_sweep_runs_at ON _substrat_sweep_runs (at);
      -- Model usage (#1054, meter 3): one line per model call a vertical made through
      -- the platform's model host, drained here as a model-usage intent. request_id is
      -- the intent id and UNIQUE, which is what makes a retried drain write nothing twice.
      -- Retention-bounded like ops failures (MODEL_USAGE_RETENTION_DAYS), pruned on write.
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
      -- K-70: the outbox to the lake and its capture switch — kernel-owned DDL, empty until switched on.
      ${DIRECTORY_LAKE_DDL}
      -- #3313: the daily stale-scopes report — one row per (scope, finding), kernel-owned DDL.
      ${STALE_SCOPES_DDL}
      -- #2501: who owned each vertical slug, period by period — kernel-owned DDL.
      ${VERTICAL_OWNERS_DDL}
      CREATE INDEX IF NOT EXISTS scopes_tenant ON scopes (tenant_id, scope_id);
    `, DIRECTORY_HELD_UNTIL_COLUMNS);
    this.ensureDirectoryColumns();
    // Held back above: each names a column `ensureDirectoryColumns` has just added.
    for (const statement of DIRECTORY_HELD_UNTIL_COLUMNS) this.directory.exec(statement);
    // K-70: a capture trigger held to its table as this code built it (a column added above ships).
    ensureDirectoryLakeTriggers(redactionSqlOf(this.directory));
  }

  /** `restoreDirectory`'s body (#40), shared with `restoreDirectoryPaged` (#3494). `after` joins the audit row's after-state. */
  private restoreDirectoryFrom(
    actor: PlatformActorId,
    dump: DirectoryDump,
    after: Record<string, unknown> = {},
    opts: { requireEmpty?: boolean } = {},
  ): void {
    // Counted before the replace — afterwards the old directory is gone, and
    // "restored over N tenants" is the fact the audit entry exists to carry.
    const before = (
      this.directory.prepare('SELECT COUNT(*) AS n FROM tenants').get() as { n: number }
    ).n;
    // #3494: a paged restore's consent, judged here, synchronously with the replacement below: no
    // await separates them, so a tenant created while the pages were read is seen and not dropped.
    if (opts.requireEmpty && before > 0) {
      throw substratError(
        'conflict',
        'the directory is not empty — a restore REPLACES it, so anything created since this copy was taken would be lost; pass overwrite=true to confirm',
      );
    }
    // The dump is untrusted input, as it is on the DO path (#1143). Its names reach SQL
    // as identifiers, and its `ddl`, never executed here since #1912, is still held to one
    // CREATE TABLE. Judged as a whole before the first DROP, so a refused dump leaves the
    // directory untouched.
    // Older backup producers and local migration fixtures may include these
    // tables. Ignore them entirely: neither their DDL nor their rows may set
    // a restored key epoch or make an old hidden locator valid again.
    const publicTables = dump.tables.filter((table) =>
      !['private_continuation_keys', 'private_continuation_positions'].includes(table.name.toLowerCase()));
    assertReplayableDump(publicTables);
    // One transaction, foreign keys deferred to commit: the dump is ordered by table NAME
    // (which says nothing about references — a `tenants` row can name another as
    // `provisioned_by_tenant`), and the DROPs themselves delete rows a populated child would
    // still be referencing. better-sqlite3 runs the function synchronously inside
    // BEGIN/COMMIT, and rolls back if it throws.
    this.directory.pragma('defer_foreign_keys = ON');
    this.directory.transaction(() => {
      const existing = this.directory
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'`)
        .all() as { name: string }[];
      for (const { name } of existing) {
        if (!isRuntimeTable(name)) this.directory.exec(`DROP TABLE IF EXISTS "${name}"`);
      }
      // The dump contributes rows only (#1912, extending #1898's spine rule to every table).
      // Every directory table is built by the pass a cold start runs, never from the dump's
      // DDL: these are the platform's own registries, so a dump's `DEFAULT 1` on
      // `verticals.tenant_provisioner`, a `COLLATE NOCASE` on `tenants.slug` or an extra
      // table that `REFERENCES tenants` would otherwise decide how the platform behaves
      // after the restore. A copy taken before a directory migration carries the OLD shape;
      // its rows go in by column name, so a column it lacks takes the running code's default.
      this.buildDirectorySchema();
      // Refuses a table this code does not build, adds unknown columns bare, loads the rows
      // by name, then the legacy scope and #1674 backfills, all inside this transaction.
      loadDirectoryDump(publicTables, {
        columnsOf: (name) => builtColumnsOf(this.directory, name),
        exec: (sql) => this.directory.exec(sql),
        now: () => this.clock(),
        insert: (sql, rows) => {
          const insert = this.directory.prepare(sql);
          for (const row of rows) insert.run(...(row as unknown[]));
        },
      });
      // The dump's rows have landed in the rebuilt tables. Append this restore's
      // own row before commit, so a failed insert rolls the imported state back.
      this.recordAdmin(
        actor,
        'restoreDirectory',
        { tenantId: null },
        { tenants: before },
        { capturedAt: dump.capturedAt, tables: dump.tables.length, ...after },
      );
    })();
    // #1764's split, over any version the dump stored before it.
    this.splitVersionMigrations();
    // Roles are held in memory (`loadRoles`), so a restore that only rewrote the
    // table would leave every permission check reading the PRE-restore roles until
    // the process restarted — the exact silent-divergence a recovery must not have.
    this.loadRoles();
  }

  /**
   * The directory's tables as this code builds them, carrying whatever the directory already
   * holds forward to that shape: a cold start's pass, and a restore's (#1898, #1912), which runs
   * it inside its transaction onto an emptied directory, before loading any row.
   */
  private buildDirectorySchema(): void {
    // A directory built before the store driver rename keeps its rows under the old names (and one
    // that ran pre-rename code again, a rollback, holds both names), and
    // `applyDirectorySchema` would only create empty tables beside them.
    const tables = (this.directory.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((t) => t.name);
    const hasRows = (table: string) => this.directory.prepare(`SELECT 1 FROM "${table}" LIMIT 1`).get() !== undefined;
    // Asked before the moves below, which drop a name with no rows.
    const bothNames = legacyStoreDriverConflict(tables, hasRows);
    if (bothNames) console.error(bothNames);
    for (const stmt of legacyStoreDriverRenames(tables, (table) => builtColumnsOf(this.directory, table), hasRows)) this.directory.exec(stmt);
    // #1764: `VERSION_MIGRATIONS_DDL` indexes these two columns, so a directory created
    // before them needs them before `applyDirectorySchema` reaches that statement.
    if (this.directory.prepare('PRAGMA table_info(vertical_versions)').all().length > 0) {
      this.ensureColumn(this.directory, 'vertical_versions', 'migration_count', 'migration_count INTEGER');
      this.ensureColumn(this.directory, 'vertical_versions', 'migrations_split', 'migrations_split INTEGER');
      this.ensureColumn(this.directory, 'vertical_versions', 'migration_digest_derived', 'migration_digest_derived INTEGER');
      this.ensureColumn(this.directory, 'vertical_versions', 'migrations_extracted', 'migrations_extracted TEXT');
      this.ensureColumn(this.directory, 'vertical_versions', 'bundle_digest', 'bundle_digest TEXT');
      this.ensureColumn(this.directory, 'vertical_versions', 'retires_at', 'retires_at TEXT');
    }
    this.applyDirectorySchema();
    // #2322: a migration's declared moves and discards, on a table created before they were carried.
    this.ensureColumn(this.directory, 'vertical_version_migrations', 'declarations', 'declarations TEXT');
  }

  /**
   * `applyDirectorySchema`, plus the backfill of the schedule switch's record (#1674) from
   * the admin log. Whether the table exists is asked BEFORE the DDL creates it, so the
   * backfill runs only on an application that creates the table: once on a directory that
   * never had it. A directory that already holds the table is never backfilled over. (A
   * restore whose dump predates the table builds it and backfills it inside its own
   * transaction, #1898, so this pass finds it there.)
   *
   * One transaction (Copilot review, #1674): the table and its backfill commit together, so
   * a backfill that fails leaves no table behind, and the next start tries again rather than
   * reading an empty table as already migrated.
   */
  private ensureDirectorySchema(): void {
    this.directory.transaction(() => {
      // Each kill switch's record (#1674, #2029) is backfilled on the pass that creates its table.
      const newRecords = SWITCH_KINDS.filter((kind) => !switchesTableExists(switchSqlOf(this.directory), kind));
      const fencesAreNew = !membershipFencesTableExists(switchSqlOf(this.directory));
      this.buildDirectorySchema();
      for (const kind of newRecords) this.directory.exec(switchesBackfillSqlOf(kind));
      // #1184: the removal fence, for everyone removed before it existed — the same once-only
      // gate — stamped now, by the host clock (`membershipFencesBackfillSql` says why).
      if (fencesAreNew) this.directory.exec(membershipFencesBackfillSql(this.clock()));
      // K-70: the down channel's own record, caught up from the newest applied walk row it lacks.
      this.directory.exec(WIRE_DOWN_CHANNEL_CATCH_UP_SQL);
      // K-70: every record an admin row is the source of, caught up the same way.
      for (const stmt of ALL_ADMIN_RECORD_CATCH_UPS) this.directory.exec(stmt);
    })();
    this.splitVersionMigrations();
  }

  /**
   * #1764: move the SQL out of every version stored before the split, on open and after a
   * restore. A batch per transaction, the same resumable step the Durable-Object adapter runs
   * per alarm. This adapter has no constructor budget to protect, so it runs them all at once.
   * A batch that fails is logged and the rest left for the next open: the host must still open,
   * and a version the backfill has not reached reads from its manifest.
   */
  private splitVersionMigrations(): void {
    const sql = switchSqlOf(this.directory);
    try {
      while (this.directory.transaction(() => splitVersionMigrationsBatch(sql))().more);
    } catch (err) {
      // The directory's own storage failing is not a backfill problem, and must not be
      // opened past as one.
      if (isStorageFault(err)) throw err;
      console.error('substrat: version-migrations backfill failed; unsplit versions read from their manifests', err);
    }
  }

  registerExecutor(
    id: string,
    eventType: string,
    handler: ExecutorHandler,
    retry?: ExecutorRetryPolicy,
  ): void {
    if (this.executors.has(id)) throw new Error(`executor '${id}' is already registered`);
    this.executors.set(id, {
      kind: 'executor',
      eventType,
      handler,
      retry: resolveRetryPolicy(retry),
    });
  }

  registerConnector(
    id: string,
    eventType: string,
    handler: ConnectorHandler,
    options?: ConnectorOptions,
  ): void {
    if (this.executors.has(id)) throw new Error(`executor '${id}' is already registered`);
    this.executors.set(id, {
      kind: 'connector',
      eventType,
      handler,
      retry: resolveRetryPolicy(options),
      timeoutMs: options?.timeoutMs ?? 30_000,
    });
  }

  /**
   * Build the context a connector runs with. Tenant and vertical are AMBIENT —
   * taken from the event's scope, never from an argument — so a connector cannot
   * reach a credential another vertical connected even by accident.
   *
   * `holdsActor` says whether the CALLER is already inside `rt.actor.enqueue`. It
   * decides how the connection's attachment read is built and nothing else: from
   * `dispatchExecutors` (true) the surface must not re-enqueue or the scope wedges;
   * from `dispatchConnector` (false) nothing is held, so the read takes an ordinary
   * serialized turn like every other reader. Getting this from the call site rather
   * than assuming the worse case is what keeps the platform-dispatch path under the
   * K-6 serialization the adapter promises.
   */
  private connectorContext(
    rt: ScopeRuntime,
    timeoutMs: number,
    holdsActor: boolean,
    /** The delivery this context is FOR (#726) — the dispatch capability's whole basis. */
    eventId: string,
  ): ConnectorContext {
    const vertical =
      (
        this.directory
          .prepare('SELECT vertical FROM scopes WHERE scope_id = ?')
          .get(rt.scopeId) as { vertical: string | null } | undefined
      )?.vertical ?? null;
    const admin = this.admin;
    // #2518: the call under `timeoutMs`, a streamed body under the idle window instead.
    const fetchImpl = deadlineFetch(this.fetchImpl, timeoutMs, { idleMs: this.streamIdleMs });
    return {
      admin,
      tenantId: rt.tenantId,
      scopeId: rt.scopeId,
      vertical: vertical ?? '',
      connection: async (provider: string, options?: { own?: boolean }) => {
        if (!vertical) {
          throw new Error(
            `scope ${rt.scopeId} is bound to no app, so it has no connection namespace — ` +
              `provision it with an app before using connectors`,
          );
        }
        // #3530 step 6: `own` opens this scope's own connection, and never the tenant's.
        const open = options?.own
          ? await admin.openConnection(rt.tenantId, vertical, provider, undefined, rt.scopeId, { recorded: true })
          : await admin.openConnection(rt.tenantId, vertical, provider);
        if (!open) {
          throw new Error(
            options?.own
              ? `scope ${rt.scopeId} owns no live '${provider}' connection, and a dispatch held to its own opens no other`
              : `no live '${provider}' connection for tenant ${rt.tenantId} / app '${vertical}'`,
          );
        }
        const network = open.recorded ? recordedConnectorFetch(open.recorded, provider) : fetchImpl;
        const readSurface = () =>
          this.buildAttachments(rt, { kind: 'connection', id: open.id }, this.attachmentStore(rt.tenantId, vertical), {
            reentrant: holdsActor,
            // #726 remedy (B): inside a dispatch the authority to read is the DELIVERY,
            // not a standing grant. See `admitByEvent` on `buildAttachments`.
            admitByEvent: eventId,
          });
        return {
          ...open,
          // The outbound read (#711), on THIS connection — so it is authorized as
          // the credential the handler actually opened, and cannot drift from it.
          //
          // `reentrant` is the whole subtlety. Inside `dispatchExecutors` we are
          // already in this scope's actor task, and the ordinary surface re-enqueues
          // per verb: the nested task would wait on the task holding it and the
          // invoke would never return (`test/connector-reads.test.ts`). Outside it —
          // `dispatchConnector` — nothing is held, so the read takes an ordinary
          // serialized turn and stays under K-6 like every other reader. Assuming
          // the reentrant case everywhere would have dropped serialization on a path
          // that never needed it.
          // #726 gap 1: this connection's live grants IN THIS SCOPE, so a connector can
          // assert its preconditions at the top of a dispatch rather than discovering a
          // missing grant as a refusal several calls later.
          grants: async () =>
            (await this.connectionGrantsInScope(rt.tenantId, rt.scopeId))
              .filter((g) => g.connectionId === open.id)
              .map((g) => g.permission),
          openAttachment: async (attachmentId: string) => readSurface().open(attachmentId),
          // #2514: the same read, its bytes a stream.
          openAttachmentStream: async (attachmentId: string) => readSurface().openStream(attachmentId),
          // #687: open a cell the scope sealed TO this connection. The keyId-indexed
          // map goes in, never out — a connector is handed the plaintext of one cell,
          // not a private key it could mislay. Retired keys are in the map too, so a
          // request pending across a rotation still opens.
          unseal: async (sealed) => openSealed(await this.openSealingKeys(open.id), sealed),
          fetch: async (input, init) => {
            // #1691: timed here, where the call is made, so the data point the host
            // records beside the health line carries a duration.
            const started = Date.now();
            try {
              const res = await network(input, init);
              // A 5xx is the provider failing; a 4xx is usually us. Both are
              // worth recording, because "the connection stopped working" is the
              // question a health view answers.
              await admin.recordConnectionUse(
                open.id,
                settleConnectionUse(provider, Date.now() - started, { response: res }),
                { tenantId: rt.tenantId },
              );
              return res;
            } catch (err) {
              await admin.recordConnectionUse(
                open.id,
                settleConnectionUse(provider, Date.now() - started, { error: err }),
                { tenantId: rt.tenantId },
              );
              throw err;
            }
          },
        };
      },
    };
  }

  registerModule(registration: ModuleRegistration): void {
    const manifest = moduleManifest.parse(registration.manifest);
    if (this.modules.has(manifest.id)) {
      throw new Error(`module already registered: ${manifest.id}`);
    }
    assertModuleDeclared(this.permissions, manifest.id); // #2430
    // #3488: the sender's delivery declarations, refused before anything is kept when two disagree.
    const senders = senderDeliveryOf([...this.senderManifests, manifest]);
    // #1835: the operations are the binder's own value, or the maps beside the handlers are a
    // copy nothing bound to them.
    assertBoundOperations(manifest.id, registration.operations);
    // #119: refused before anything is recorded, so a module the trash rules refuse leaves nothing.
    const trashTargets = registerTrashTargets(
      manifest.id,
      new Set(Object.keys(registration.operations?.handlers ?? {})),
      registration.operations?.inputs,
      manifest.entityStates,
      manifest.schedules,
    );
    // #2068: refused here, before anything is recorded, when the module claims an erasure it
    // cannot deliver (a hook with no reach declared, a `custom` entity with no hook).
    const erasure = moduleErasurePlan(registration);
    // D-85: the module's jobs, refused before anything is recorded (a name taken, an undeclared key).
    const jobs = declaredJobsOf([...this.jobDeclarers, { manifest, jobs: registration.jobs }]);
    // D-90: an operation declared to wait names a process of its own module.
    assertWaitsNameProcesses(manifest.id, registration.operations, registration.jobs);
    const migrations = registration.migrations ?? [];
    const seen = new Set<string>();
    for (const m of migrations) {
      if (seen.has(m.version)) {
        throw new Error(`duplicate migration version in ${manifest.id}: ${m.version}`);
      }
      seen.add(m.version);
    }
    // IN-SCOPE consumes only (#1705). A `from` entry names another vertical's export, and its
    // handler lives in `imports`. Letting it satisfy this check would let a local consumer of
    // the same type name register against a declaration that was reviewed as an import.
    const declaredConsumes = new Set(
      manifest.events.consumes.filter((c) => c.from === undefined).map((c) => c.type),
    );
    const consumers = Object.entries(registration.consumers ?? {}).map(
      ([eventType, handler]) => {
        if (!declaredConsumes.has(eventType)) {
          throw new Error(
            `${manifest.id} registers a consumer for undeclared event type: ${eventType}`,
          );
        }
        return { eventType, handler };
      },
    );
    // Guards (K-17): the manifest half is DECLARATION, the registration half is
    // the named predicate. They are deliberately resolved LATE — at invoke, not
    // here. Registration order is caller-controlled (a vertical may register
    // before the engine whose predicate it wires), so a fast-fail here would be
    // a lie: it would reject wiring that is merely early. The honest fail-closed
    // point is the invoke path — an unresolvable predicate BLOCKS the guarded
    // operation rather than silently letting it through, so a typo can never
    // widen the gate. What we DO enforce eagerly is the half we can see whole:
    // predicate names are global and may not collide.
    for (const [name, handler] of Object.entries(registration.predicates ?? {})) {
      const existing = this.predicates.get(name);
      if (existing) {
        throw new Error(
          `guard predicate already contributed by ${existing.module}: ${name} (names are global)`,
        );
      }
      this.predicates.set(name, { module: manifest.id, handler });
    }
    for (const guard of manifest.guards ?? []) {
      const forOperation = this.guards.get(guard.before) ?? [];
      forOperation.push({
        predicate: guard.predicate,
        config: guard.config,
        declaredBy: manifest.id,
      });
      this.guards.set(guard.before, forOperation);
    }
    // #827: the search indexes this module's `searchables` declare, appended
    // AFTER its own migrations — which is what makes the content table exist by
    // the time a trigger references it. Derived, never authored: a module does
    // not write the DDL for an index the kernel owns.
    const searchMigrations = searchIndexMigrations(manifest.id, manifest.searchables);
    for (const m of searchMigrations) {
      if (seen.has(m.version)) {
        throw new Error(`duplicate migration version in ${manifest.id}: ${m.version}`);
      }
      seen.add(m.version);
    }
    for (const plan of searchIndexPlans(manifest.id, manifest.searchables)) {
      const existing = this.searchPlans.get(plan.entityType);
      if (existing) {
        throw new Error(
          `search: '${plan.entityType}' is declared searchable by both '${existing.moduleId}' and ` +
            `'${plan.moduleId}' — one entity type, one index; rename one`,
        );
      }
      this.searchPlans.set(plan.entityType, plan);
    }
    // #811: the list indexes this module's `lists` declare — same placement and
    // the same reason as the search indexes above: appended AFTER the module's
    // own migrations, so `CREATE INDEX` names a table that exists.
    // #119: the archive/trash columns, and the plans the verbs and the reads consult.
    const stateMigrations = entityStateMigrations(manifest.id, manifest.entityStates);
    const listMigrations = listIndexMigrations(manifest.id, manifest.lists, manifest.entityStates);
    for (const m of [...stateMigrations, ...listMigrations]) {
      if (seen.has(m.version)) {
        throw new Error(`duplicate migration version in ${manifest.id}: ${m.version}`);
      }
      seen.add(m.version);
    }
    addStatePlans(this.statePlans, manifest.id, manifest.entityStates, manifest.permissions);
    addUpdatedStampPlans(this.updatedStampPlans, manifest.id, manifest.updatedStamps);
    for (const plan of listIndexPlans(manifest.id, manifest.lists, manifest.entityStates)) {
      const existing = this.listPlans.get(plan.entityType);
      if (existing) {
        throw new Error(
          `list: '${plan.entityType}' declares a paged list in both '${existing.moduleId}' and ` +
            `'${plan.moduleId}' — one entity type, one walk; rename one`,
        );
      }
      this.listPlans.set(plan.entityType, plan);
    }
    // #1705: validated whole and kept only if it passes, so a refused module leaves nothing.
    this.crossVertical.register(manifest, registration.imports, registration.withheld);
    this.peerUnion = undefined; // #2263: the next check reads the new module set's declarations
    this.offerUnion = undefined;
    this.senderManifests.push(manifest);
    this.senders = senders;
    this.modules.set(manifest.id, {
      id: manifest.id,
      // The order the kernel writes once (#1677): authored, then search, then list indexes.
      // The two derived sets are still computed above, for the duplicate-version refusals.
      migrations: moduleMigrations(registration),
      steps: migrationSteps(registration),
      consumers,
      schedules: manifest.schedules ?? [],
      freshness: manifest.freshness ?? [],
      peers: manifest.peers ?? [],
      offers: manifest.offers ?? [],
      purgeOnlyKeys: purgeOnlyKeysOf(manifest.schedules ?? []),
      systemKeys: [...new Set([...jobSystemKeysOf(registration.jobs), ...platformCalledOfferKeysOf(manifest.offers)])],
    });
    for (const [operation, schedule] of dueByEventSchedulesOf(manifest.schedules)) this.dueSchedules.set(operation, schedule);
    if (registration.jobs) this.jobDeclarers.push({ manifest, jobs: registration.jobs });
    this.declaredJobs = jobs;
    noteReservedKeys(this.reservedKeys, manifest);
    noteDeclaredKeys(this.declaredKeys, manifest);
    if (erasure) this.erasurePlans.push(erasure);
    for (const rel of manifest.entityRelations ?? []) {
      const parents = this.relations.get(rel.entityType) ?? new Set<string>();
      parents.add(rel.parentType);
      this.relations.set(rel.entityType, parents);
    }
    // Attachment targets (#473): entityType → the permission gate the kernel's attachment
    // surface enforces. Two modules re-declaring the same entityType with the SAME gate is
    // tolerated (idempotent); with different gates it is refused — ambiguous authority
    // over who may read an entity's attachments must not depend on registration order.
    for (const target of manifest.attachmentTargets) {
      const gate = attachmentGateOf(target);
      assertSameAttachmentGate(target.entityType, this.attachmentTargets.get(target.entityType), gate);
      this.attachmentTargets.set(target.entityType, gate);
      if (target.uploadLinks) {
        const known = this.uploadLinkPolicies.get(target.entityType);
        if (known && JSON.stringify(known) !== JSON.stringify(target.uploadLinks)) {
          throw new Error(`conflicting uploadLinks policies for attachment target '${target.entityType}'`);
        }
        this.uploadLinkPolicies.set(target.entityType, target.uploadLinks);
      }
    }
    // WITHDRAWAL (K-17): suppress another module's default binding. Order
    // independent — a manifest may withdraw an operation whose module has not
    // registered yet (recorded here, skipped at defineOperation) or one already
    // registered (removed from the map now). The name then behaves exactly like
    // an unregistered one: invoke → 'unknown operation', i.e. fail closed. The
    // engine's in-scope FUNCTION is untouched — withdrawal removes the binding,
    // not the capability, which is how a vertical re-offers the same transition
    // behind its own guarded operation.
    const ownOperations = new Set(Object.keys(registration.operations?.handlers ?? {}));
    for (const name of manifest.withdraws ?? []) {
      if (ownOperations.has(name)) {
        throw new Error(
          `${manifest.id} withdraws its own operation: ${name} (a module cannot withdraw itself — just don't register it)`,
        );
      }
      this.withdrawn.set(name, manifest.id);
      this.operations.delete(name);
    }
    // A declared input schema for an operation this module does not bind is a
    // schema that enforces nothing while reading as coverage — the same reason
    // `checksDeclaredElsewhere` refuses a stale exemption.
    const declaredInputs = registration.operations?.inputs ?? {};
    const unbound = Object.keys(declaredInputs).filter((name) => !ownOperations.has(name));
    if (unbound.length > 0) {
      throw new Error(
        `${manifest.id} declares operations.inputs for unbound operation(s): ` +
          `${unbound.sort().join(', ')} — a schema on nothing reads as a parse that is not there`,
      );
    }
    // Same rule for a declared precondition, and it matters more: a `concurrency`
    // on an unbound name is a guarantee nothing enforces, which is exactly the
    // belief #129 exists to stop anyone holding.
    const declaredConcurrency = registration.operations?.concurrency ?? {};
    const unguarded = Object.keys(declaredConcurrency).filter((name) => !ownOperations.has(name));
    if (unguarded.length > 0) {
      throw new Error(
        `${manifest.id} declares operations.concurrency for unbound operation(s): ` +
          `${unguarded.sort().join(', ')} — a precondition on nothing reads as a guard that is not there`,
      );
    }
    // #116: an opt-out on an unbound name is the same defect one paragraph up,
    // and reads worse — it looks like a deliberate exclusion of something that is
    // not there, so nobody goes looking for what actually honours the header.
    const declaredOptOuts = registration.operations?.idempotencyOptOuts ?? [];
    const impersonationRefused = registration.operations?.impersonationRefused ?? [];
    const unboundOptOuts = declaredOptOuts.filter((name) => !ownOperations.has(name));
    if (unboundOptOuts.length > 0) {
      throw new Error(
        `${manifest.id} declares idempotency: false for unbound operation(s): ` +
          `${[...unboundOptOuts].sort().join(', ')} — an opt-out on nothing reads as an ` +
          'exclusion someone decided, of an operation that does not exist',
      );
    }
    const entitlementBinding: OperationEntitlement = {
      moduleId: manifest.id,
      entitlementKey: manifest.entitlementKey,
      scheduledOperations: new Set((manifest.schedules ?? []).map((sch) => sch.operation)),
    };
    const checkHeld = checkHeldOperationsOf(registration.operations);
    const sharedChecks = sharedReadChecksOf(registration.operations);
    for (const [name, handler] of Object.entries(registration.operations?.handlers ?? {})) {
      this.defineOperation(name, handler);
      if (checkHeld.has(name) && this.operations.has(name)) this.operationCheckHeld.add(name);
      const sharedCheck = sharedChecks.get(name);
      if (sharedCheck && this.operations.has(name)) this.operationSharedCheck.set(name, sharedCheck);
      // Record which SKU flag gates this operation (§4.3). Bare defineOperation
      // bindings (tests, glue) carry no manifest and stay ungated.
      this.operationEntitlement.set(name, entitlementBinding);
      // #893: withdrawal removes the binding, so the schema follows the handler
      // rather than the name — a withdrawn operation has nothing to parse for.
      const schema = declaredInputs[name];
      if (schema && this.operations.has(name)) this.operationInput.set(name, schema);
      const guarded = declaredConcurrency[name];
      if (guarded && this.operations.has(name)) this.operationConcurrency.set(name, guarded);
      if (declaredOptOuts.includes(name) && this.operations.has(name)) {
        this.operationIdempotencyOptOut.add(name);
      }
      if (impersonationRefused.includes(name) && this.operations.has(name)) {
        this.operationImpersonationRefused.add(name);
      }
      const target = trashTargets.get(name);
      if (target && this.operations.has(name)) this.operationTarget.set(name, target);
    }
  }

  defineOperation<I, O>(name: string, handler: OperationHandler<I, O>): void {
    if (this.withdrawn.has(name)) return; // withdrawn by another manifest — never binds
    if (this.operations.has(name)) throw new Error(`operation already defined: ${name}`);
    this.operations.set(name, handler as OperationHandler<never, unknown>);
  }

  async provisionScope(actor: PlatformActorId, input: ProvisionScopeInput): Promise<void> {
    // Mandatory active tenant (control-plane.md §4.1/§4.2): a scope with no
    // tenant record is the "tenant is an FK string" hole the registry closes —
    // fail closed, never silently create the scope orphaned.
    const tenantRow = this.directory
      .prepare('SELECT status FROM tenants WHERE tenant_id = ?')
      .get(input.tenantId) as { status: string } | undefined;
    if (!tenantRow) {
      throw substratError('conflict', `cannot provision scope under unknown tenant: ${input.tenantId}`);
    }
    if (tenantRow.status !== 'active') {
      throw substratError('conflict',
        `cannot provision scope under non-active tenant (status: ${tenantRow.status}): ${input.tenantId}`,
      );
    }
    const record = resolveScopeRecord(input);
    // Idempotency is on the scope_id (§3.3: provisioning is idempotent and
    // journaled — safe to re-run), so an existing scope short-circuits before the
    // slug check: re-provisioning does not collide with itself.
    const existingRow = this.directory.prepare('SELECT scope_type, parent_scope_id FROM scopes WHERE scope_id = ?').get(input.scopeId) as
      | { scope_type: string | null; parent_scope_id: string | null }
      | undefined;
    const existing = existingRow !== undefined;
    // #2993: a declared type, and the one recorded if the scope exists. Refused before anything is written.
    // Part 4: a module-less coordinator asked for another type of a vertical's scope judges it by
    // the types the vertical's deployed version declares; this host's own objects still run as an
    // untyped host's do (`scopeTypeOf`).
    const plan =
      !this.scopeTypePlan.declared && input.scopeType !== undefined && input.scopeType !== HOME_SCOPE_TYPE && record.vertical
        ? this.verticalScopeTypePlan(record.vertical)
        : this.scopeTypePlan;
    const scopeType = provisionedScopeType(plan, input.scopeType, existingRow?.scope_type, input.scopeId);
    // #2995: the parent link, fixed at the first provision. A new child is held to its parent's declared
    // children, tenant, app, state and depth before its row is written. No await separates the check from
    // the INSERT below, so no archive of the parent can land between them.
    const namedParent = provisionedParent(input.parentScopeId, existing ? existingRow.parent_scope_id : undefined, input.scopeId);
    // #3625 (K-64): a new typed scope that names no parent is a child of its app's home scope, judged below as any
    // named parent is. On a host that declares its own types, as the Durable Object host does: a module-less
    // coordinator judging by a vertical's types names a link through provision-child, which tells the vertical.
    const parentScopeId = existing || namedParent !== null || !this.scopeTypePlan.declared
      ? namedParent
      : homeParentOf(switchSqlOf(this.directory), input.tenantId, { vertical: record.vertical, type: scopeType, forkedFrom: record.forkedFrom });
    // #2995 (the owner's word on #3604's fourth question): a new scope of a type other than home has a parent.
    const parentless = existing ? null : parentlessScopeRefusal(scopeType, parentScopeId, record.forkedFrom, input.scopeId);
    if (parentless) throw parentless;
    if (!existing && parentScopeId !== null) {
      const parent = this.directory
        .prepare('SELECT tenant_id, status, vertical, scope_type, parent_scope_id, forked_from FROM scopes WHERE scope_id = ?')
        .get(parentScopeId) as
        | { tenant_id: string; status: string; vertical: string | null; scope_type: string | null; parent_scope_id: string | null; forked_from: string | null }
        | undefined;
      const refusal = childScopeRefusal(
        plan,
        parentScopeId,
        parent && {
          tenantId: parent.tenant_id,
          status: parent.status,
          vertical: parent.vertical,
          type: parent.scope_type ?? HOME_SCOPE_TYPE,
          parentScopeId: parent.parent_scope_id,
          forkedFrom: parent.forked_from,
        },
        { tenantId: input.tenantId, vertical: record.vertical, type: scopeType },
      );
      if (refusal) throw refusal;
    }
    if (!existing) {
      // The `scopes_tenant_slug` UNIQUE index makes this fail closed either way;
      // checking first is what turns a SQLITE_CONSTRAINT into a sentence naming
      // the scope that already holds the slug. An `archived` scope (a deleted app) has
      // released its name, and `reaped` is past archived — both excluded so the slug can
      // be reclaimed by a new scope. The unique index is partial on the same predicate,
      // so a retained tombstone row never blocks the reuse this pre-check permits.
      const slugOwner = this.directory
        .prepare(
          "SELECT scope_id FROM scopes WHERE tenant_id = ? AND slug = ? AND status NOT IN ('archived', 'reaped')",
        )
        .get(input.tenantId, record.slug) as { scope_id: string } | undefined;
      if (slugOwner) {
        throw substratError('conflict',
          `scope slug '${record.slug}' already taken under tenant ${input.tenantId} ` +
            `by ${slugOwner.scope_id} (slugs are unique within a tenant)`,
        );
      }
      // #3625 (K-64): one home scope per (tenant, app, environment). A second install of the app is
      // refused; a copy, a preview and a child are not installs. #2993: nor is a sibling, except of an
      // app that declares scope types, by this host's own declaration or (a module-less coordinator)
      // by its deployed version's: there a sibling of type home is a second home, and a new scope is
      // a child instead. No await separates this read from the INSERT below.
      const typed = input.sibling === true && record.vertical !== null &&
        (plan.declared || this.verticalScopeTypePlan(record.vertical).declared);
      const secondHome = secondHomeRefusal(switchSqlOf(this.directory), input.tenantId, input.scopeId, {
        vertical: record.vertical,
        type: scopeType,
        parentScopeId,
        forkedFrom: record.forkedFrom,
        kind: record.kind,
        install: input.install,
        sibling: input.sibling,
        typed,
      });
      if (secondHome) throw secondHome;
      this.directory
        .prepare(
          `INSERT INTO scopes
             (scope_id, tenant_id, parent_scope_id, scope_type, slug, kind, name, vertical,
              storage_shape, jurisdiction, status, forked_from, forked_at, expires_at,
              serving_ref, created_at)
           -- 'provisioning', not 'active' (K-31): the directory row exists before the
           -- vertical has created the scope DO, and only activateScope says it has.
           -- serving_ref sub-selected (#286): a scope born while its vertical serves
           -- in place is born ON the serving script, so its routing points there.
           -- EXCEPTION (#527): a PREVIEW binds a specific (usually not-yet-serving)
           -- version and its data is restored into THAT version's per-version script;
           -- inheriting serving_ref would route it to the prod serving script instead
           -- (COALESCE(s.serving_ref, vv.deployment_ref)). A null slug matches no row,
           -- so the sub-select is NULL and routing falls through to the bound version.
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'provisioning', ?, ?, ?,
                   (SELECT serving_ref FROM verticals WHERE slug = ?), ?)`,
        )
        .run(
          input.scopeId,
          input.tenantId,
          parentScopeId,
          // NULL for 'home', the reading every row from before scope types has, so a host that
          // declares no types writes exactly the row it always did.
          scopeType === HOME_SCOPE_TYPE ? null : scopeType,
          record.slug,
          record.kind,
          record.name,
          record.vertical,
          record.storageShape,
          record.jurisdiction,
          record.forkedFrom,
          record.forkedAt,
          record.expiresAt,
          record.kind === 'preview' ? null : record.vertical,
          new Date().toISOString(),
        );
    }
    const rt = this.runtime(input.tenantId, input.scopeId);
    await this.applyPendingMigrations(rt);
    // Project each registered module's SCHEDULE grants (#383): a system principal
    // holds exactly the permissions its schedules declared, on this scope. This is
    // what makes `ctx.check` resolve for scheduled work — the gate stays the check.
    // Idempotent, so a re-provision re-asserts the same grants — SEATED (#1659), with the
    // statement the Cloudflare adapter seats with: a missing grant is recreated, a revoked
    // one stays revoked. Turning a scope's schedules off is `revokeFromSystem` (#1666), and
    // its OFF marker is not a grant, so no re-provision can seat it away; `restoreToSystem`
    // is the only way back (`grantToSystem` clears a tuple's tombstone, not the switch).
    //
    // One turn on the scope actor for the whole loop (#1678): a seat issued while an
    // invoke held its transaction open joined it, and a rollback un-seated the grant
    // after provisioning had returned. The switch check lives inside the seat statement.
    await rt.actor.turn(() => {
      // #2993: only the modules this scope's type runs seat their schedules' grants here.
      for (const mod of this.modulesOf(input.scopeId)) {
        const perms = new Set<string>();
        for (const s of mod.schedules) for (const p of s.permissions) perms.add(p);
        // #3752, D-94: and the keys its declared jobs' passes and its platform-called offers hold.
        for (const p of mod.systemKeys) perms.add(p);
        for (const perm of perms) {
          // A module switched off (#1666) gets nothing seated — see `seatScopeTuple`.
          const seat = seatScopeTuple(`system:${mod.id}`, `granted:${perm}`, `scope:${input.scopeId}`, null);
          rt.db.prepare(seat.sql).run(...seat.params);
        }
      }
      // #1706: every declared PEER holds its keys on the scope from provisioning on — the one
      // call that makes "declared and installed" mean "live" (`peerSeats`). Same seat, same
      // rules: a grant a switch tombstoned stays tombstoned, and a switched-off peer gets
      // nothing seated.
      for (const peer of peerSeats(this.scopeTypePlan.declared ? collectPeers(this.modulesOf(input.scopeId)) : this.peerDeclarations(), input.scopeId)) {
        const seat = seatScopeTuple(peer.subject, peer.relation, peer.object, null);
        rt.db.prepare(seat.sql).run(...seat.params);
      }
      // App contracts step 5b: the scope's bound markers converge on the directory's contract
      // bindings to it, and each bound contract's offered keys are seated the same way.
      this.seatContractBindingsInTurn(rt, input.tenantId, input.scopeId);
      // #1674: re-assert the recorded OFF positions after the seat, in the same turn
      // (`system-switch-record.ts`).
      this.reassertSwitchesInTurn(rt, actor, input.tenantId, input.scopeId);
    });
    // Audit a real provision only; an idempotent re-provision changed nothing.
    if (!existing) {
      this.recordAdmin(
        actor,
        'provisionScope',
        { tenantId: input.tenantId, scopeId: input.scopeId, vertical: record.vertical },
        null,
        // #2993: a typed scope's audit row names its type; a home scope's reads as it always did.
        // #2995: a child's names its parent.
        {
          ...record,
          ...(scopeType === HOME_SCOPE_TYPE ? {} : { scopeType }),
          ...(parentScopeId === null ? {} : { parentScopeId }),
        },
      );
    }
  }

  /**
   * `HostAdmin.reassertSystemSwitches`' body (#1674), run inside a turn the caller already
   * holds on the scope's actor: every module, and (#2029) every peer, the directory records OFF
   * on the scope is switched off again. Already off answers `changed: false` and writes nothing,
   * and a subject with no authority reaching the scope (no grant here, no tenant-level grant) is
   * left alone. Audited only when something moved, under each kind's re-assert action.
   *
   * `audit` receives each row. By default it writes to the admin log at once. A caller running
   * this inside a scope transaction that may still roll back (a restore's replay) collects
   * the rows and writes them once the transaction commits. The admin log is another
   * database, and a row must not outlive a move that was rolled back.
   */
  private reassertSwitchesInTurn(
    rt: ScopeRuntime,
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    opts?: SystemSwitchReassertOptions,
    audit: (action: WrittenAdminAction, after: Record<string, unknown>) => void = (action, after) =>
      this.recordAdmin(actor, action, { tenantId, scopeId }, null, after),
  ): SystemSwitchReassert[] {
    const at = new Date().toISOString();
    const directorySql = switchSqlOf(this.directory);
    const results: SystemSwitchReassert[] = [];
    for (const kind of SWITCH_KINDS) {
      const action = reassertActionOf(kind);
      // #2045: every move carries the fence of the call the record holds, so a scope moved since by
      // a newer call stays as that call put it.
      const fences = switchFencesOf(directorySql, kind, tenantId, scopeId);
      const move = (key: string, to: 'on' | 'off', tenantHeld?: boolean) =>
        rt.db.transaction(() =>
          moveSwitch(switchSqlOf(rt.db), kind, { key, scopeId, to, at, tenantHeld, fence: fences.get(key) }),
        )();
      // #1742 review: a move the deployment made from a stale list — the subject was restored
      // ON after the list was read — is undone first, so the operator's ON stands.
      const recorded = switchRecordsOf(directorySql, kind, tenantId, scopeId);
      // One synchronous turn: no switch can land between this read and the moves below.
      const reverted = new Set(staleCarryReverts(kind, recorded, opts?.appliedInUnit));
      for (const key of reverted) {
        const outcome = move(key, 'on');
        if (outcome.changed) audit(action, { operationId: ulid(), ...staleCarryRevertRow(kind, key, outcome) });
      }
      const recordedOff = switchedOffOf(directorySql, kind, tenantId, scopeId);
      // #1742: what a deployment already switched off inside its own unit, audited here — the
      // switch below answers `changed: false` for it and would write no row. A move the revert
      // above undid is not credited as an in-unit OFF.
      for (const row of inUnitMovesToAudit(kind, recordedOff, opts?.appliedInUnit, reverted)) {
        audit(action, { operationId: ulid(), ...row });
      }
      for (const key of recordedOff) {
        // #1823 (#2030): a subject whose only authority here is a tenant-level grant is held too.
        const outcome = move(key, 'off', tenantHoldsGrant(directorySql, kind, tenantId, key, this.clock()));
        if (outcome.changed) audit(action, { operationId: ulid(), ...reassertOffRow(kind, key, outcome.permissions) });
        results.push(reassertEntry(kind, key, outcome));
      }
    }
    return results;
  }

  async provisionTenantStore(
    actor: PlatformActorId,
    input: TenantStoreProvisionInput,
  ): Promise<TenantStoreHandle> {
    // Fail closed on an unknown/inactive tenant, exactly as provisionScope does: a store
    // for a tenant that does not exist is the same "FK string" hole (§4.1). A store is
    // minted only for a tenant the directory actually knows and is serving.
    const tenantRow = this.directory
      .prepare('SELECT status FROM tenants WHERE tenant_id = ?')
      .get(input.tenantId) as { status: string } | undefined;
    if (!tenantRow) {
      throw substratError('not_found', `cannot provision tenant store under unknown tenant: ${input.tenantId}`);
    }
    if (tenantRow.status !== 'active') {
      throw substratError('conflict',
        `cannot provision tenant store under non-active tenant (status: ${tenantRow.status}): ${input.tenantId}`,
      );
    }
    // Idempotent on (tenant, vertical, binding): a retried provision re-resolves the SAME
    // store rather than minting a second database (the K-31 ready-gate retries the whole
    // callback, so this must be safe to re-run). An existing row short-circuits before any
    // file is touched and is NOT re-audited — nothing changed.
    const existing = this.directory
      .prepare(
        'SELECT kind, ref FROM tenant_stores WHERE tenant_id = ? AND vertical = ? AND binding = ?',
      )
      .get(input.tenantId, input.vertical, input.binding) as
      | { kind: string; ref: string }
      | undefined;
    if (existing) {
      return { binding: input.binding, kind: 'relational', ref: existing.ref };
    }
    // The opaque handle `ref` is a bare `.sqlite` filename, prefixed `tstore__` so it can
    // never collide with a scope DB (`${tenantId}__${scopeId}.sqlite`). It is deterministic
    // from the key, but the row — not the convention — is the source of truth (on Cloudflare
    // the ref is a D1 database_id CF assigns, which is not derivable). ULID keeps two
    // verticals' identically-bound stores distinct even if a slug is ever reused. The
    // vertical is flattened to filename-safe characters: a builder-owned slug is
    // `<tenant>/<name>` (builder-plane.md), and a `/` in a bare filename is exactly what
    // the open guard below refuses.
    const safeVertical = input.vertical.replace(/[^A-Za-z0-9_-]+/g, '-');
    const ref = `tstore__${input.tenantId}__${safeVertical}__${input.binding}__${ulid()}.sqlite`;
    // Physically mint the database now, so a successful mint means the file exists (matching
    // "the platform mints the store"); the vertical then runs its OWN migrations against it.
    this.tenantStoreDb(ref);
    this.directoryWriteAndAudit(() => this.directory
      .prepare(
        `INSERT INTO tenant_stores (tenant_id, vertical, binding, kind, ref, created_at)
         VALUES (?, ?, ?, 'relational', ?, ?)`,
      )
      .run(input.tenantId, input.vertical, input.binding, ref, new Date().toISOString()).changes > 0,
    () => this.recordAdmin(
      actor,
      'provisionTenantStore',
      { tenantId: input.tenantId, vertical: input.vertical },
      null,
      { binding: input.binding, kind: 'relational', ref },
    ));
    return { binding: input.binding, kind: 'relational', ref };
  }

  openTenantStore(handle: TenantStoreHandle): TenantRelationalStore {
    // `ref` is platform-minted, but treat it as untrusted at the open boundary (parse,
    // don't trust): a bare filename only, so a crafted `ref` can never escape `this.dir`.
    if (handle.ref.includes('/') || handle.ref.includes('\\') || handle.ref.includes('..')) {
      throw new Error(`invalid tenant-store ref (must be a bare filename): ${handle.ref}`);
    }
    const db = this.tenantStoreDb(handle.ref);
    // Async wrappers over the sync driver: the CONTRACT is async (D1 is async on both
    // its worker-binding and HTTP paths), the pure adapter just resolves immediately.
    return {
      query: async <T = Record<string, SqlValue>>(
        sql: string,
        params: readonly SqlValue[] = [],
      ): Promise<T[]> => db.prepare(sql).all(...params) as T[],
      exec: async (sql: string, params: readonly SqlValue[] = []) => {
        const info = db.prepare(sql).run(...params);
        return { changes: info.changes };
      },
      native: db,
    };
  }

  /** Open (and cache) a per-tenant relational store file by its bare-filename `ref`. */
  private tenantStoreDb(ref: string): Database.Database {
    let db = this.tenantStoreDbs.get(ref);
    if (!db) {
      db = new Database(join(this.dir, ref));
      db.pragma('journal_mode = WAL');
      this.tenantStoreDbs.set(ref, db);
    }
    return db;
  }

  async provisionBlobStore(
    actor: PlatformActorId,
    input: BlobStoreProvisionInput,
  ): Promise<BlobStoreHandle> {
    // Same fail-closed tenant gate and (tenant, vertical, binding) idempotency as
    // provisionTenantStore (#301) — the blob store is the fourth store shape, not a
    // new lifecycle (#473).
    const tenantRow = this.directory
      .prepare('SELECT status FROM tenants WHERE tenant_id = ?')
      .get(input.tenantId) as { status: string } | undefined;
    if (!tenantRow) {
      throw substratError('not_found', `cannot provision blob store under unknown tenant: ${input.tenantId}`);
    }
    if (tenantRow.status !== 'active') {
      throw substratError('conflict',
        `cannot provision blob store under non-active tenant (status: ${tenantRow.status}): ${input.tenantId}`,
      );
    }
    const existing = this.directory
      .prepare('SELECT ref FROM blob_stores WHERE tenant_id = ? AND vertical = ? AND binding = ?')
      .get(input.tenantId, input.vertical, input.binding) as { ref: string } | undefined;
    if (existing) {
      return { binding: input.binding, kind: 'blob', ref: existing.ref };
    }
    // The opaque `ref` is a bare directory name under `dir`, prefixed `blob__` so it can
    // never collide with a scope DB or a tenant store file. On Cloudflare the ref is an
    // R2 bucket name; here it is a per-tenant directory — the same file-per-unit grain
    // the scope DBs use, so the whole path runs in dev/CI without Cloudflare.
    const safeVertical = input.vertical.replace(/[^A-Za-z0-9_-]+/g, '-');
    const ref = `blob__${input.tenantId}__${safeVertical}__${input.binding}__${ulid()}`;
    mkdirSync(join(this.dir, ref), { recursive: true });
    this.directoryWriteAndAudit(() => this.directory
      .prepare(
        `INSERT INTO blob_stores (tenant_id, vertical, binding, kind, ref, created_at)
         VALUES (?, ?, ?, 'blob', ?, ?)`,
      )
      .run(input.tenantId, input.vertical, input.binding, ref, new Date().toISOString()).changes > 0,
    () => this.recordAdmin(
      actor,
      'provisionBlobStore',
      { tenantId: input.tenantId, vertical: input.vertical },
      null,
      { binding: input.binding, kind: 'blob', ref },
    ));
    return { binding: input.binding, kind: 'blob', ref };
  }

  /** A `TenantBlobStore` over the per-tenant directory a `ref` names (#473). Keys are
   *  platform-derived (`attachmentBlobKey`), but both `ref` and key are still guarded at
   *  the open boundary (parse, don't trust) so neither can escape `this.dir`. */
  private blobStore(ref: string): TenantBlobStore {
    if (ref.includes('/') || ref.includes('\\') || ref.includes('..')) {
      throw new Error(`invalid blob-store ref (must be a bare directory name): ${ref}`);
    }
    const root = join(this.dir, ref);
    const resolveKey = (key: string): string => {
      if (key.startsWith('/') || key.includes('\\') || key.split('/').some((s) => s === '' || s === '.' || s === '..')) {
        throw new Error(`invalid blob key: ${key}`);
      }
      return join(root, key);
    };
    const walk = (d: string, rel: string, out: string[]): void => {
      if (!existsSync(d)) return;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(join(d, e.name), r, out);
        else if (!e.name.endsWith('.meta')) out.push(r);
      }
    };
    const contentTypeOf = (p: string): { contentType?: string } => {
      try {
        const meta = JSON.parse(readFileSync(`${p}.meta`, 'utf8')) as { contentType?: string | null };
        return meta.contentType != null ? { contentType: meta.contentType } : {};
      } catch {
        // No sidecar (or unreadable): the caller falls back to the metadata row.
        return {};
      }
    };
    return this.wrapBlobStore({
      put: async (key, body, opts) => {
        const p = resolveKey(key);
        mkdirSync(dirname(p), { recursive: true });
        if (isSizedByteStream(body)) await writeStreamToFile(p, body);
        else writeFileSync(p, body);
        writeFileSync(`${p}.meta`, JSON.stringify({ contentType: opts?.contentType ?? null }));
      },
      get: async (key) => {
        const p = resolveKey(key);
        let body: Uint8Array;
        try {
          body = new Uint8Array(readFileSync(p));
        } catch (err) {
          // Absent, or removed after the read gate: one answer either way, naming no host path (#2514).
          if ((err as { code?: string }).code === 'ENOENT') return null;
          throw err;
        }
        return { body, ...contentTypeOf(p) };
      },
      // #2514: the file read as the stream is read, never whole.
      getStream: async (key) => {
        const p = resolveKey(key);
        const file = fileStream(p);
        return file && { ...file, ...contentTypeOf(p) };
      },
      // #3139: a seek reads only the slice.
      getRangeStream: async (key, range) => {
        const p = resolveKey(key);
        const file = fileStream(p, range);
        return file && { ...file, ...contentTypeOf(p) };
      },
      delete: async (key) => {
        const p = resolveKey(key);
        rmSync(p, { force: true });
        rmSync(`${p}.meta`, { force: true });
      },
      list: async (prefix) => {
        const out: string[] = [];
        walk(root, '', out);
        return out.filter((k) => k.startsWith(prefix)).sort();
      },
    }, ref);
  }

  /** Resolve the blob store that carries a scope's attachments (#473): the platform-minted
   *  store for (tenant, the scope's vertical). Fails loudly when none was provisioned —
   *  the K-31 posture — and refuses ambiguity when several are, unless one is named
   *  ATTACHMENTS (the convention the deploy vocabulary documents). */
  private attachmentStore(tenantId: TenantId, vertical: string | null): TenantBlobStore {
    if (!vertical) {
      throw new Error('scope runs no app; attachments need the app\'s platform blob store (#473)');
    }
    const rows = this.directory
      .prepare('SELECT binding, ref FROM blob_stores WHERE tenant_id = ? AND vertical = ? ORDER BY binding')
      .all(tenantId, vertical) as { binding: string; ref: string }[];
    if (rows.length === 0) {
      throw new Error(
        `no blob store provisioned for (${tenantId}, ${vertical}) — declare runtimeNeeds.blobStores ` +
          `and provision it in the tenant lifecycle (provisionBlobStore, #473)`,
      );
    }
    const chosen = rows.length === 1 ? rows[0] : rows.find((r) => r.binding === 'ATTACHMENTS');
    if (!chosen) {
      throw new Error(
        `multiple blob stores provisioned for (${tenantId}, ${vertical}); name the one that ` +
          `carries attachments ATTACHMENTS`,
      );
    }
    return this.blobStore(chosen.ref);
  }

  async attachments(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ScopeAttachments> {
    // Same fail-closed (tenantId, scopeId) pair + lifecycle gates + lazy-migration
    // retry as minting a stub — getScope IS that gate, so go through it.
    await this.getScope(principal, tenantId, scopeId);
    const rt = this.runtime(tenantId, scopeId);
    const scopeRow = this.directory
      .prepare('SELECT vertical FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { vertical: string | null } | undefined;
    const store = this.attachmentStore(tenantId, scopeRow?.vertical ?? null);
    return this.buildAttachments(rt, asPrincipal(principal), store);
  }

  /** The declared write key and link policy of an attachment target — what `ctx.attachments` mints against. */
  private uploadTargetOf(entityType: string): UploadTarget | undefined {
    const gate = this.attachmentTargets.get(entityType);
    if (!gate) return undefined;
    const uploadLinks = this.uploadLinkPolicies.get(entityType);
    return uploadLinks ? { read: gate.read, write: gate.write, uploadLinks } : { read: gate.read, write: gate.write };
  }

  async openDownloadLink(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    attachmentId: string,
    options?: AttachmentOpenOptions,
  ): Promise<OpenedAttachmentStream | null> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const minter = await rt.actor.enqueue(() =>
      resolveDownloadLink({ sql: spineSql(rt.db), now: this.clock() }, secret, attachmentId),
    );
    // The file as the minter, through the read gate any open takes: their key is asked again now.
    return (await this.attachments(minter, tenantId, scopeId)).openStream(attachmentId, options);
  }

  async inspectUploadLink(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    target?: EntityRef,
    idempotencyKey?: string,
  ): Promise<UploadLinkView> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    return rt.actor.enqueue(
      async () =>
        (await inspectUploadLink({ sql: spineSql(rt.db), now: this.clock() }, secret, target, idempotencyKey)).view,
    );
  }

  /**
   * #2314: one orphan-sweep pass over a scope's attachment bytes (`sweepOrphanAttachments` in the
   * kernel has the guards). Only an active PRIMARY scope of `tenantId` is judged: a fork or a
   * preview holds another scope's rows, never this one's.
   */
  async sweepOrphanAttachments(
    tenantId: TenantId,
    scopeId: ScopeId,
    request: OrphanSweepRequest = {},
  ): Promise<OrphanSweepReport> {
    const row = this.directory
      .prepare('SELECT vertical, kind, forked_from FROM scopes WHERE scope_id = ? AND tenant_id = ?')
      .get(scopeId, tenantId) as { vertical: string | null; kind: string | null; forked_from: string | null } | undefined;
    if (row && !isPrimaryScopeRow(row)) {
      throw substratError('conflict', `refused: scope ${scopeId} is a copy, and a copy may not judge orphan attachments`);
    }
    const copies = this.directory
      .prepare(
        `SELECT script_ref AS scriptRef, state FROM scope_script_copies
          WHERE tenant_id = ? AND scope_id = ? AND state NOT IN (${SETTLED_COPY_STATES.map(() => '?').join(', ')})`,
      )
      .all(tenantId, scopeId, ...SETTLED_COPY_STATES) as { scriptRef: string; state: string }[];
    const unsettled = unsettledCopyRefusal(scopeId, copies);
    if (unsettled) throw unsettled;
    // Only an active scope: an archived or reaped one is not this pass's to judge.
    const rt = await this.openActiveScope(tenantId, scopeId);
    const now = this.clock();
    // #2350: a destructive pass needs the scope's own dry-run licence, asked before anything is
    // listed, so a pass with nothing to condemn is refused all the same.
    if (request.dryRun !== true) await rt.actor.enqueue(() => refuseUnlicensedOrphanSweep(spineSql(rt.db), now));
    // A scope with no blob store holds no bytes: answered as that, marked, after every guard above,
    // so the platform's pass tells it from a failure and from a store that held nothing.
    const stores = row?.vertical
      ? (this.directory.prepare('SELECT 1 FROM blob_stores WHERE tenant_id = ? AND vertical = ? LIMIT 1').get(tenantId, row.vertical) as unknown)
      : undefined;
    if (!stores) {
      // A scope that holds an attachment row does keep files: its missing store is a misconfiguration.
      const holds = await rt.actor.enqueue(() => {
        const table = rt.db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_substrat_attachments'`).get();
        return table !== undefined && rt.db.prepare('SELECT 1 FROM _substrat_attachments LIMIT 1').get() !== undefined;
      });
      if (holds) throw missingAttachmentStore(tenantId, scopeId);
      return { listed: 0, candidates: 0, orphans: 0, deleted: 0, keys: [], dryRun: request.dryRun === true, bucket: 'none' };
    }
    const store = this.attachmentStore(tenantId, row?.vertical ?? null);
    return sweepOrphanAttachments(store, scopeId, {
      rowless: async (ids) => rt.actor.enqueue(() => rowlessAttachmentIds(spineSql(rt.db), ids)),
      condemn: async (ids, at) =>
        rt.actor.enqueue(() => rt.db.transaction(() => condemnLicensedOrphanAttachments(spineSql(rt.db), ids, at))()),
      license: async (ids, at) => {
        await rt.actor.enqueue(() => rt.db.transaction(() => recordOrphanSweepLicence(spineSql(rt.db), ids, at))());
      },
      licensed: async () => rt.actor.enqueue(() => licensedOrphanIds(spineSql(rt.db))),
      consume: async (ids) => rt.actor.enqueue(() => rt.db.transaction(() => consumeOrphanSweepLicence(spineSql(rt.db), ids))()),
    }, {
      // The host's own clock, never a caller's: no request can step past the floor or the fence.
      now,
      ...(request.dryRun ? { dryRun: true } : {}),
      ...(request.limit !== undefined ? { limit: request.limit } : {}),
    });
  }

  /**
   * #2314: the orphan sweep's restore fence for a scope whose rows are about to be replaced. A
   * scope whose vertical has no blob store has no bytes, so nothing is fenced; a fence that cannot
   * be written throws, and the caller refuses the replacement.
   */
  private fenceOrphanSweep(tenantId: TenantId, scopeId: ScopeId, vertical: string | null): Promise<void> {
    const held = vertical
      ? this.directory.prepare('SELECT 1 FROM blob_stores WHERE tenant_id = ? AND vertical = ? LIMIT 1').get(tenantId, vertical)
      : undefined;
    if (!held) return Promise.resolve();
    return fenceAttachmentSweep(this.attachmentStore(tenantId, vertical), scopeId, this.clock());
  }

  async redeemUploadLink(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    input: UploadLinkRedeemInput,
  ): Promise<RedeemedUploadLink> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    // The target first (the kernel judges it before the state), so a wrong path never reads as
    // gone; a replay (#2315) is answered from the inspection and never reaches the write.
    const inspect = () =>
      rt.actor.enqueue(() =>
        inspectUploadLink({ sql: spineSql(rt.db), now: this.clock() }, secret, input.entity, input.idempotencyKey),
      );
    return redeemOrReplayUploadLink(inspect, input, async ({ view, mintedBy }) => {
      // The write is made AS the minter: the same gates `attachments()` puts in front of a person.
      await this.getScope(mintedBy, tenantId, scopeId);
      const scopeRow = this.directory
        .prepare('SELECT vertical FROM scopes WHERE scope_id = ?')
        .get(scopeId) as { vertical: string | null } | undefined;
      const files = this.buildAttachments(
        rt,
        asPrincipal(mintedBy),
        this.attachmentStore(tenantId, scopeRow?.vertical ?? null),
        { uploadLink: { secret, idempotencyKey: input.idempotencyKey } },
      );
      return files.upload({
        entity: view.entity,
        filename: view.filename ?? input.filename,
        // Recorded as it is judged: the essence, never a parameter or a stray space.
        contentType: normalizeUploadMediaType(input.contentType),
        visibility: view.visibility,
        body: input.body,
      });
    });
  }

  async getSystemAttachments(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<SystemAttachments> {
    // K-64 (#2995): host code's door, so a child is refused as `getSystemScope` refuses it.
    this.assertSystemDirectAccess(tenantId, scopeId);
    return this.systemAttachments(moduleId, tenantId, scopeId);
  }

  /** `getSystemAttachments` past the child check: the platform's own passes (a job's files) open it here. */
  private async systemAttachments(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<SystemAttachments> {
    // The same registered-module and lifecycle gate as a system invoke. The attachment
    // surface checks the target's keys as system:<moduleId>: the read key for `open`, the
    // write or remove key for `remove` (#3434), whose event is attributed to the module.
    await this.openSystemScope(moduleId, tenantId, scopeId, false);
    const rt = this.runtime(tenantId, scopeId);
    const row = this.directory
      .prepare('SELECT vertical FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { vertical: string | null } | undefined;
    const surface = this.buildAttachments(
      rt,
      { kind: 'system', id: moduleId },
      this.attachmentStore(tenantId, row?.vertical ?? null),
    );
    // #3752: `openStream` and `upload` for a container pass; the upload is the module's own file,
    // checked against the target's write key as system:<moduleId> like every verb here.
    return { open: surface.open, openStream: surface.openStream, remove: surface.remove, upload: surface.upload };
  }

  /**
   * The attachment surface (#473) — `attachmentTargets` consumed at last. Metadata facts
   * live in `_substrat_attachments` inside the scope DB and move under the scope's strict
   * serialization, permission-checked as the ambient principal with the owning entity as
   * the per-entity ref, with a spine event in the same transaction. Bytes go straight to
   * the per-tenant blob store — never through the scope pipe (the issue's point).
   */
  private buildAttachments(
    rt: ScopeRuntime,
    authority: CheckSubject | CapabilitySessionAuthority,
    store: TenantBlobStore,
    opts: {
      reentrant?: boolean;
      admitByEvent?: string;
      uploadLink?: { secret: string; idempotencyKey: string | undefined };
    } = {},
  ): ScopeAttachments {
    // #1686: a capability session is resolved per CALL, inside the call's own actor task —
    // the invoke door's discipline, so a revoke or an expiry refuses the next read on a
    // surface built before it. Throws `unauthenticated`/`forbidden` for a dead session or
    // an allowlist, before any key is checked (not a K-35 denial). A read takes no use.
    // THE ORDER, for every verb: the session (here, in the runner), then the target lookup,
    // then the check — so every `targetGate` call on a capability path sits inside a
    // `guarded` callback, and a dead link is told `unauthenticated` and nothing else.
    const capabilitySession = authority.kind === 'capability-session' ? authority.hash : undefined;
    const actingAs = (operation: string): CheckSubject =>
      authority.kind === 'capability-session'
        ? {
            kind: 'capability',
            id: resolveCapabilitySession(spineSql(rt.db), authority.hash, this.clock(), operation, true),
          }
        : authority;
    const node = { tenantId: rt.tenantId, scopeId: rt.scopeId };
    // #119 / #3434: a module's purge-only keys are withheld from its system principal on every
    // check but the purge sweep's own invoke, so an attachment verb made as the module (`open`,
    // `remove`) is never admitted by one: holding the purge key is not a licence over the files.
    const withheldFor = (subject: CheckSubject): ReadonlySet<string> | undefined =>
      subject.kind === 'system' ? withheldKeysFor(this.modules.get(subject.id)?.purgeOnlyKeys, undefined, false) : undefined;
    const contextFor = (subject: CheckSubject, operation: string): OperationContext =>
      this.operationContext(rt, subject, undefined, undefined, undefined, operation, [], this.clock(), undefined, withheldFor(subject));
    const targetGate = (entityType: string): AttachmentGate => {
      const gate = this.attachmentTargets.get(entityType);
      if (!gate) {
        throw new Error(
          `no registered module declares '${entityType}' in attachmentTargets — attachments bind ` +
            `only to declared entity types`,
        );
      }
      return gate;
    };
    // One attachment mutation/read = one serialized scope task, transactional exactly
    // like an operation invoke (including K-35 denial recording and prompt dispatch of
    // the events it emitted).
    const serialized = <T>(
      operation: string,
      fn: (ctx: OperationContext, subject: CheckSubject) => Promise<T>,
    ): Promise<T> =>
      rt.actor.enqueue(async () => {
        const subject = actingAs(operation);
        const ctx = contextFor(subject, operation);
        rt.db.exec('BEGIN IMMEDIATE');
        let result: T;
        try {
          result = await fn(ctx, subject);
          rt.db.exec('COMMIT');
        } catch (err) {
          rt.db.exec('ROLLBACK');
          // #1525: null. This task is the attachment RPC's own — no invoke set an id on
          // the runtime, and the actor guarantees no other task is mid-flight holding one.
          if (err instanceof PermissionDenied) this.recordDenial(rt, subject, operation, err, null);
          throw err;
        }
        // #1525: null, for the reason the denial two lines up records null — this task
        // is the attachment RPC's own and no invoke set an id on the runtime.
        // The write has COMMITTED, so a failed drain must not reach the caller as a refusal:
        // `upload` deletes the bytes on a refusal, which would leave this row without them
        // (and a redeemed link spent) (#2311). An undelivered event has no delivery row, so
        // the next drain in this scope delivers it.
        try {
          await this.dispatch(rt, null);
          await this.dispatchExecutors(rt, null);
        } catch (err) {
          console.error('substrat: consumer drain failed after an attachment committed', err);
        }
        // K-74: what the attachment's commit and its consumers emitted (never throws).
        await this.handOffCommitted(rt);
        return result;
      });

    /**
     * The REENTRANT runner (#711): no `enqueue`, no `BEGIN`. Used only for the
     * connector's dispatch-time read, which already runs inside the scope's actor
     * task — taking a second turn there is the deadlock `connector-reads.test.ts`
     * pins, and a transaction around a pure SELECT buys nothing that the enclosing
     * task's serialization has not already bought.
     *
     * Safe only for reads, which is why only reads are ever handed a surface built
     * this way: a write would need its own transaction and would emit a spine event
     * whose consumers must dispatch, and neither can happen here. A denial is still
     * recorded (K-35) — a fresh statement in autocommit, exactly as the serialized
     * runner does it after its ROLLBACK.
     */
    const reentrant = async <T>(
      operation: string,
      fn: (ctx: OperationContext, subject: CheckSubject) => Promise<T>,
    ): Promise<T> => {
      const subject = actingAs(operation);
      try {
        return await fn(contextFor(subject, operation), subject);
      } catch (err) {
        // #1525: the ENCLOSING call's id, deliberately. This runner takes no turn of its
        // own — it is the connector's dispatch-time read, already inside that call's
        // actor task — so its refusal belongs to that call, for the reason a consumer's
        // emit does (#1237): dispatch runs in the same post-commit tail and IS the call.
        if (err instanceof PermissionDenied)
          this.recordDenial(rt, subject, operation, err, rt.invocationId);
        throw err;
      }
    };

    const guarded = opts.reentrant ? reentrant : serialized;

    // The read gate, decided before the blob store is touched: a refused read never reaches it.
    const authorizeRead = (attachmentId: string): Promise<AttachmentRecord | null> =>
      guarded('attachments.open', async (ctx) => {
        const row = rt.db
          .prepare('SELECT * FROM _substrat_attachments WHERE id = ?')
          .get(attachmentId) as AttachmentRow | undefined;
        if (!row) return null;
        if (opts.admitByEvent !== undefined) {
          admitByDelivery(rt, opts.admitByEvent, row);
          return attachmentRecordOfRow(row);
        }
        const gate = targetGate(row.entity_type);
        assertAllowed(
          await ctx.check(gate.read, { entityType: row.entity_type, entityId: row.entity_id }),
        );
        return attachmentRecordOfRow(row);
      });

    return {
      upload: async (input) => {
        if (capabilitySession !== undefined) {
          // #1686: refused BEFORE the bytes go anywhere — through the serialized runner, so
          // the session is resolved first (a dead one is `unauthenticated`, no K-35 row) and
          // the refusal is recorded against `{ capability }` like any enforced denial. The
          // target lookup is INSIDE, after the session: a dead link learns nothing about
          // which entity types take attachments.
          return guarded('attachments.upload', async (_ctx, subject) => {
            throw capabilityAttachmentWriteRefused(
              subject.id as CapabilityId,
              'attachments.upload',
              node,
              targetGate(input.entity.entityType).write,
            );
          });
        }
        const gate = targetGate(input.entity.entityType);
        // A streamed body is the case where bytes are the cost, so the write gate is asked before
        // the first one is read (#2516). The row's own check below stays: this one is only early.
        if (isSizedByteStream(input.body)) {
          // A read that writes nothing: one actor turn, no transaction and no drain (the denial is
          // still recorded). Already inside the turn on a reentrant surface, which must not queue again.
          const askGate = () =>
            reentrant('attachments.upload', async (ctx) => {
              assertAllowed(await ctx.check(gate.write, input.entity));
            });
          await (opts.reentrant ? askGate() : rt.actor.enqueue(askGate));
        }
        const creator = authority as CheckSubject;
        const id = ulid();
        const key = attachmentBlobKey(rt.scopeId, id);
        const fields = {
          id,
          entity: input.entity,
          filename: input.filename,
          contentType: input.contentType,
          visibility: input.visibility,
          // #3752: a module's own file is authored by its actor, as the contract spells one.
          createdBy: creator.kind === 'system' ? JSON.stringify({ system: creator.id }) : creator.id,
          createdAt: new Date().toISOString(),
        };
        // Bytes first, row second: a crash between the two leaves an orphaned object that no
        // row points at (#2314). A refused check compensates the object away below; a drain
        // fault after the commit is not a refusal (`serialized` keeps it from becoming one).
        // A streamed body is hashed and counted as it is written (#2498).
        const record = await putAttachmentBytes(store, key, fields, input.body, nodeSha256);
        try {
          return await guarded('attachments.upload', async (ctx) => {
            assertAllowed(await ctx.check(gate.write, input.entity));
            // #2314: an id the orphan sweep condemned takes no row, in this same transaction.
            refuseCondemnedAttachment(spineSql(rt.db), record.id);
            rt.db
              .prepare(
                `INSERT INTO _substrat_attachments
                   (id, entity_type, entity_id, filename, content_type, size, sha256,
                    visibility, created_by, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                record.id,
                record.entity.entityType,
                record.entity.entityId,
                record.filename,
                record.contentType,
                record.size,
                record.sha256,
                record.visibility,
                record.createdBy,
                record.createdAt,
              );
            kernelEmit(ctx, {
              type: ATTACHMENT_ADDED,
              schemaVersion: 1,
              entity: input.entity,
              piiClass: 'none',
              payload: { attachment: record },
            });
            // #1575: queue its text extraction in the same transaction — a `pending` row
            // and a job run. Nothing is extracted here, so nothing here can fail the upload.
            enqueueAttachmentText(spineSql(rt.db), record.id, ulid(), this.clock());
            // An upload-link redemption spends its link HERE, in the same transaction as the
            // row it produced: a refusal anywhere above or below rolls the spend back.
            if (opts.uploadLink !== undefined) {
              await redeemUploadLinkInTransaction(
                { sql: spineSql(rt.db), now: this.clock(), emit: (event) => kernelEmit(ctx, event) },
                opts.uploadLink.secret,
                record,
                opts.uploadLink.idempotencyKey,
              );
            }
            return record;
          });
        } catch (err) {
          await store.delete(key).catch(() => {});
          throw err;
        }
      },
      list: async (entity) =>
        // The target lookup inside the runner, after `actingAs` (#1686): a capability's
        // session is decided before anything about the entity type is.
        guarded('attachments.list', async (ctx) => {
          const gate = targetGate(entity.entityType);
          assertAllowed(await ctx.check(gate.read, entity));
          const rows = rt.db
            .prepare(
              `SELECT * FROM _substrat_attachments WHERE entity_type = ? AND entity_id = ?
               ORDER BY id DESC`,
            )
            .all(entity.entityType, entity.entityId) as AttachmentRow[];
          return rows.map(attachmentRecordOfRow);
        }),
      open: async (attachmentId) => {
        const record = await authorizeRead(attachmentId);
        if (!record) return null;
        const obj = await store.get(attachmentBlobKey(rt.scopeId, record.id));
        if (!obj) {
          throw new Error(
            `attachment ${record.id}: bytes missing from the blob store — the metadata row ` +
              `survived something the object did not (rewind/reap); see the #473 integrity notes`,
          );
        }
        if ((await attachmentSha256(obj.body)) !== record.sha256) {
          throw new Error(`attachment ${record.id}: bytes do not match the recorded sha256`);
        }
        return { record, body: obj.body, contentType: obj.contentType ?? record.contentType };
      },
      // #2514: the same gate, then the file as it is read, checked against the record as it passes.
      // The bytes are read after the gate's turn has ended, so a long read holds no actor turn.
      openStream: async (attachmentId, options) => {
        const record = await authorizeRead(attachmentId);
        if (!record) return null;
        return openAttachmentByteStream(store, attachmentBlobKey(rt.scopeId, record.id), record, nodeSha256, options?.range);
      },
      remove: async (attachmentId) => {
        const removed = await guarded('attachments.remove', async (ctx, subject) => {
          const row = rt.db
            .prepare('SELECT * FROM _substrat_attachments WHERE id = ?')
            .get(attachmentId) as AttachmentRow | undefined;
          if (capabilitySession !== undefined) {
            // #1686: refused whether or not the id exists — one answer, so a holder learns
            // nothing about ids — but recorded only when there is a write key to record.
            throw capabilityAttachmentWriteRefused(
              subject.id as CapabilityId,
              'attachments.remove',
              node,
              row ? targetGate(row.entity_type).write : undefined,
            );
          }
          if (!row) return null;
          // #3434: the write key, or the target's remove key when it declares one.
          assertAllowed(
            await decideAttachmentRemove(
              (permission, entity) => ctx.check(permission, entity),
              targetGate(row.entity_type),
              { entityType: row.entity_type, entityId: row.entity_id },
            ),
          );
          rt.db.prepare('DELETE FROM _substrat_attachments WHERE id = ?').run(attachmentId);
          const record = attachmentRecordOfRow(row);
          kernelEmit(ctx, {
            type: ATTACHMENT_REMOVED,
            schemaVersion: 1,
            entity: record.entity,
            piiClass: 'none',
            payload: { attachment: record },
          });
          return record;
        });
        // Row (and event) first, bytes second: at worst an orphaned object, never a
        // dangling row.
        if (removed) await store.delete(attachmentBlobKey(rt.scopeId, removed.id)).catch(() => {});
        return removed;
      },
      // #1575: extracted text, gated per hit by the check `open` makes, before the limit.
      search: async (term, options) => {
        if (opts.admitByEvent !== undefined) {
          // The delivery-admitted surface reads the ONE attachment its delivery names; a
          // search would reach past it. Nothing builds this surface for anything but `open`.
          throw new Error('attachments.search is not available on a delivery-scoped surface');
        }
        // The term is judged before the turn: a refusal costs no queue slot.
        searchMatchExpression(term, 'prefix');
        // Authorized first, as this surface's subject, then matched over readable owners only.
        return guarded('attachments.search', (ctx) =>
          searchAttachments(
            spineSql(rt.db),
            { targets: this.attachmentTargets, check: (permission, entity) => ctx.check(permission, entity) },
            term,
            searchLimit(options?.limit),
          ),
        );
      },
    };
  }

  async importScope(
    actor: PlatformActorId,
    input: ProvisionScopeInput,
    dump: ScopeDumpInput,
  ): Promise<void> {
    await this.importScopeFrom(actor, input, dump, true);
  }

  /**
   * `importScope`, with its role judgement (#2555) when `judge`: once before the scope is created,
   * so a refused import leaves nothing behind, and again inside the load's transaction, so a role
   * defined since that read is judged too. That second refusal comes after the scope was created, so
   * the scope goes with it. A snapshot passes false: it is the platform's copy of a live scope of this
   * host, made at once, so its seats are the ones that scope holds now (K-55).
   */
  private async importScopeFrom(
    actor: PlatformActorId,
    input: ProvisionScopeInput,
    dump: ScopeDumpInput,
    judge: boolean,
  ): Promise<void> {
    // #2995: a copy carries no parent link. A link is written by provision-child alone, so a copy of a
    // child is a scope of its type with no parent, and nothing reaches it through the source's parent.
    if (input.parentScopeId !== undefined) {
      throw substratError('validation_failed', 'a copy carries no parent link: a child is provisioned through provision-child only');
    }
    this.refuseUnusableScopeStores(dump.stores, input.vertical ?? null);
    if (judge) this.refuseDumpRoles(input.tenantId, dump);
    let refusedInLoad = false;
    const recheck = judge
      ? () => {
          try {
            this.refuseDumpRoles(input.tenantId, dump);
          } catch (e) {
            refusedInLoad = true;
            throw e;
          }
        }
      : undefined;
    // Create the destination scope (directory row + storage). Its migration step
    // creates some tables; the dump then replaces them wholesale, so the end state
    // is the dump, not whatever the local module set would have built. Provenance is
    // stamped from the dump unless the caller already set it (§3: a fork always
    // records where it came from).
    // #2993 part 3: a copy is a scope of its source's type — the type names the tables the dump
    // carries. The caller's type when it names one, else the source's, when this directory holds it.
    const copiedType = input.scopeType ?? this.recordedScopeType(dump.scopeId as ScopeId);
    await this.provisionScope(actor, {
      ...input,
      ...(copiedType === undefined ? {} : { scopeType: copiedType }),
      forkedFrom: input.forkedFrom ?? (dump.scopeId as ScopeId),
      forkedAt: input.forkedAt ?? dump.capturedAt,
    });
    // A fork: its callers (snapshotScope) hand it a dump the platform exported.
    try {
      await this.loadDump(input.tenantId, input.scopeId, { ...dump, exact: true }, undefined, recheck);
    } catch (e) {
      // The scope was created for this import alone and holds nothing loaded, so it goes with the
      // refusal, and a retry meets no scope. Best effort: the refusal is the answer whatever the
      // teardown does, and a teardown that fails is a staff-only ops row (no tenant on it), with the
      // scope left in `provisioning` for staff to reap. No admin row is written for the teardown:
      // the import never happened, and its `provisionScope` row stays as the record of the attempt.
      if (refusedInLoad) {
        await this.dropScopeOutright(input.tenantId, input.scopeId).catch((teardown: unknown) => {
          try {
            this.writeOpsFailure({
              actor,
              operation: 'importScope',
              stage: 'refused-import-teardown',
              scopeId: input.scopeId,
              message: `a refused import's scope could not be taken down: ${teardown instanceof Error ? teardown.message : String(teardown)}`,
            });
          } catch {
            // Nothing more to do here: the refusal below is still the answer.
          }
        });
      }
      throw e;
    }
    await this.importScopeStores(input.tenantId, input.scopeId, dump.stores);
    await this.admin.activateScope(actor, input.tenantId, input.scopeId);
    this.recordAdmin(
      actor,
      'importScope',
      { tenantId: input.tenantId, scopeId: input.scopeId },
      null,
      { sourceScopeId: dump.scopeId, tables: dump.tables.length, capturedAt: dump.capturedAt },
    );
  }

  /** Drop-then-replay a dump into a scope's db, refreshing the migration frontier. */
  private async loadDump(
    tenantId: TenantId,
    scopeId: ScopeId,
    /** `scopeId` is the scope the dump was captured from: its node grants are re-pointed here.
     *  `exact`: the platform exported it, so the re-point never falls back (`RepointSource`). */
    dump: Pick<ScopeDump, 'scopeId' | 'tables'> & { exact?: boolean },
    /** Run inside the load's own transaction, after the replay (#1742) — the restore's re-assert
     *  of the switch. It throws to roll the load back. */
    afterLoad?: (rt: ScopeRuntime) => void,
    /** Run first inside the load's own transaction, before any drop (#2555): the role judgement,
     *  against the roles stored at the moment of the load. It throws to refuse with nothing moved. */
    beforeLoad?: () => void,
  ): Promise<DumpObjectsPlan> {
    const rt = this.runtime(tenantId, scopeId);
    const db = rt.db;
    // #2820: answers what it did with the dump's own indexes and triggers, for the restore's admin row.
    const load = db.transaction((dumped: ScopeDumpTable[]): DumpObjectsPlan => {
      beforeLoad?.();
      // Deferred foreign keys cover the WHOLE drop-then-replay, drops included.
      //
      // Two distinct FK hazards, and the second is why this cannot wrap the inserts alone:
      //
      //  - Replay order. A dump is ordered by table NAME, which says nothing about foreign
      //    keys: a vertical whose child sorts before its parent (`crm_bank_accounts` before
      //    `crm_vendors`) would fail on its first insert.
      //  - THE DROPS. `DROP TABLE` performs an implicit `DELETE FROM`, so dropping a parent
      //    while a child table still holds rows raises `FOREIGN KEY constraint failed`
      //    before any replacement row exists. This bites only when the TARGET already has
      //    data — an empty scope drops cleanly, a populated one does not, and overwriting
      //    real data is the whole point of restore.
      //
      // Deferral holds every check until this transaction commits, by which point the old
      // rows are gone and the new ones are in. It also covers what a topological sort
      // cannot express: FK cycles, and self-referencing rows within one table.
      db.pragma('defer_foreign_keys = ON');
      // A dump written before indexes were excluded may still carry them; skip those
      // too rather than failing a restore over data that is about to be recomputed.
      // Matched without case, as SQLite resolves a table name (#1883 review).
      // The wire nonce store is this store's own (RFC wire-signing §4): a dump that carries it is not
      // replayed, so a load starts it empty, as it starts a vertical's search index.
      const replayable = dumped.filter(
        (t) => !isRuntimeTable(t.name) && !isSearchIndexTable(t.name.toLowerCase()) && !isWireNonceTable(t.name),
      );
      // A Durable Object's dump carries spine tables this adapter keeps in its directory, or does
      // not keep at all; they are skipped by name, and any other unknown spine table is refused.
      const loadable = replayable.filter((t) => !DO_SCOPE_ONLY_SPINE_TABLES.has(t.name.toLowerCase()));
      // #2314: a row for an id the orphan sweep condemned here is refused, as the insert refuses it.
      // Judged on `loadable`, the very tables whose rows the replay below inserts, before any drop.
      refuseCondemnedInDump(spineSql(db), loadable);
      // Drop the current schema: a vertical's tables are rebuilt from the dump's DDL, the
      // spine from KERNEL_DDL (below). Only real tables (never `sqlite_*` internals, which
      // are auto-managed and un-droppable).
      const existing = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'`)
        .all() as { name: string }[];
      // Search index tables are left alone here and rebuilt below (#827). Dropping a
      // shadow table directly is an error, and dropping them in `sqlite_master` order
      // would reach one before its virtual table.
      for (const { name } of existing) {
        if (isRuntimeTable(name) || isSearchIndexTable(name.toLowerCase())) continue;
        db.exec(`DROP TABLE IF EXISTS "${name}"`);
      }
      // The dump is untrusted input (#1143): its names reach SQL as identifiers, and
      // `db.exec` would run every statement its `ddl` contains, not just the CREATE
      // TABLE. Judged as a whole before any of it executes — a check interleaved with
      // the replay has already let the earlier tables happen.
      const objects = assertReplayableDump(replayable);
      // A vertical's tables take the dump's own DDL. The spine never does (#1883): its tables
      // come from KERNEL_DDL, which also fills in any the dump omits (#321) — e.g.
      // `_substrat_migrations`, which the frontier refresh below reads — and the dump
      // contributes only rows, by column name (`dumpRowsInsert`). Otherwise a dump could
      // declare a column the checker compares on as COLLATE NOCASE. The column pass follows,
      // for the one outbox index KERNEL_DDL leaves to it.
      // Comment-blanked (#2068), as the Durable Object replays it: the dump's DDL is
      // `sqlite_master.sql` verbatim, and `prepare` still compiles exactly one statement.
      for (const t of loadable) if (!isSpineTable(t.name)) db.prepare(blankSqlComments(t.ddl)).run();
      execSqlStatements(db, KERNEL_DDL);
      this.ensureSpineColumns(db);
      const columnsOf = (name: string) => builtColumnsOf(db, name);
      assertSpineTablesBuilt(loadable.map((t) => t.name), columnsOf);
      assertJournalDumpCoherent(loadable);
      // A spine column this kernel does not know (a dump from a newer one) is kept, as a plain
      // untyped column the checker never reads.
      for (const t of loadable) {
        if (isSpineTable(t.name)) for (const alter of spineColumnAdditions(t, columnsOf(t.name))) db.exec(alter);
      }
      for (const t of loadable) {
        const insert = dumpRowsInsert(t, columnsOf);
        if (t.rows.length === 0) continue;
        const stmt = db.prepare(insert);
        for (const row of t.rows) stmt.run(...(row as unknown[]));
      }
      // #2350: the orphan sweep's licence describes this store's last dry run, never the dump's.
      // A dump does not carry it; a hand-made one that does is dropped here all the same, so a
      // loaded store's next pass is a dry run.
      clearOrphanSweepLicence(spineSql(db));
      // #2820: a module's own indexes and triggers went with the dropped tables, and its journal
      // says the migrations that made them ran. Put back from the dump, after the rows they judge
      // and before the kernel derives its own. One statement each, as `prepare` compiles one.
      replayDumpObjects(objects, (ddl) => db.prepare(blankSqlComments(ddl)).run());
      // #827 / #119 / #811: the search triggers, the archive/trash guard triggers, the purge
      // sweep's index and the derived list indexes went with the dropped tables, and the search index points at rows that are
      // gone. Put back, and the search index rebuilt, AFTER the rows — which may legitimately
      // arrive archived or trashed — as the dump's own journal says they were derived (#2090).
      // A plan whose table this dump did not carry is skipped: a restore must not invent one.
      repairDerivedObjects(spineSql(db), (ddl) => execSqlStatements(db, ddl), this.derivedPlans(), {
        after: 'the restored dump',
        absentTable: 'skip',
      });
      // #1575: attachment text is not in a dump, so a load left it as it was. Drop the
      // text of attachments the dump did not bring back, and queue extraction for those
      // it brought back without text — the bytes decide what that run finds.
      const switchSql = switchSqlOf(db);
      // #1686: nothing the source queued runs in a copy; a return leaves it all queued. BEFORE
      // the extraction queue below, which is this scope's own work, not the source's.
      settleCopiedWork(switchSql, scopeId, dump.scopeId, this.clock());
      reconcileAttachmentText(spineSql(db), ulid, this.clock());
      // Re-point scope-level grants at the scope they now live in. They are written as
      // `object = scope:<scopeId>`, so a fork, a restore into a different scope, or #286's
      // migration onto a stable script name all land rows naming a scope that is not this
      // one. Nothing errors — the rows insert fine — but the proof walk never matches them,
      // so `/me` reports a role while every `ctx.check` denies. Entity-level grants
      // (`object = customer:<id>`) are untouched: those ids travel with the dump.
      // Which rows move is `repointScopeGrants`'s (#1869): the dump's source scope, exactly.
      // (subject, relation, object) is the primary key, so a moved row can meet one the dump
      // already holds here; which one survives is that function's rule too (#1882), judged
      // at this host's clock as the checker judges expiry.
      repointScopeGrants(switchSql, scopeId, { scopeId: dump.scopeId, exact: dump.exact }, this.clock());
      // #1742: inside the replay's transaction, so a failure here rolls the whole load back and
      // the dump's grants never commit without the switch that should cover them.
      afterLoad?.(rt);
      return objects;
    });
    // On the scope actor (#1678): issued while an invoke held its transaction open, the
    // load was a SAVEPOINT inside it, and that invoke's rollback undid the restore after
    // this verb had audited it.
    return rt.actor.turn(() => {
      // #1686: a copy into another scope id loads no capability rows; a same-scope restore keeps them.
      const objects = load(capabilitiesForLoad(dump.tables, scopeId, dump.scopeId));
      // #1335 / #1686: ids resume above the outbox the dump brought, as on a reopen, so a copy's
      // own events sort above every copied one (`emittedHere()`). A top id that is no ULID leaves
      // the floor where it was.
      const top = (db.prepare('SELECT MAX(id) AS id FROM _substrat_outbox').get() as { id: string | null } | undefined)?.id;
      if (top) {
        try {
          rt.mintEventId.seedFrom(top);
        } catch {
          // Not a ULID: nothing this mint could have written, so there is no floor to keep.
        }
      }
      // The frontier came in with the dump — refresh the cached applied-migration set so
      // a later bind/migrate builds on the loaded state, not the previous one.
      rt.appliedMigrations = readAppliedMigrations(db);
      // The directory is a separate database, but the actor serializes the load
      // and the next invocation. Old locators must be gone before that next turn.
      this.directory.prepare('DELETE FROM private_continuation_positions WHERE scope_id = ?').run(scopeId);
      this.directory.prepare('DELETE FROM private_continuation_keys WHERE scope_id = ?').run(scopeId);
      return objects;
    });
  }

  async restoreScope(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    dump: ScopeDumpInput,
    opts?: { sourceScopeId?: ScopeId },
  ): Promise<StoreErasureReplay | void> {
    // Restore never creates a scope (that is importScope) — an unknown target fails closed.
    const existing = await this.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!existing) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
    this.refuseUnusableScopeStores(dump.stores, existing.vertical);
    // #2555: judged before the fence, so a refused restore moves nothing; again inside the load.
    this.refuseDumpRoles(tenantId, dump);
    // #2314: the load replaces the scope's rows, so the orphan sweep is fenced first.
    await this.fenceOrphanSweep(tenantId, scopeId, existing.vertical ?? null);
    // #1742: a dump from before a switch was pulled brings the module's grants back live, so
    // the directory's recorded-off modules go back off in the load's own turn, as a
    // provision's seat does — no schedule pass can run in between.
    // The re-assert's audit rows are written only once the load has committed.
    const rows: [WrittenAdminAction, Record<string, unknown>][] = [];
    // #1869: the re-point's source is the separate hint when given; the dump is otherwise as sent.
    const source = { tables: dump.tables, scopeId: opts?.sourceScopeId ?? dump.scopeId };
    const objects = await this.loadDump(
      tenantId,
      scopeId,
      source,
      (rt) => this.reassertSwitchesInTurn(rt, actor, tenantId, scopeId, undefined, (action, after) => rows.push([action, after])),
      () => this.refuseDumpRoles(tenantId, dump),
    );
    await this.importScopeStores(tenantId, scopeId, dump.stores);
    const replay = await this.replayShreddedStoreErasures(
      actor,
      tenantId,
      scopeId,
      (opts?.sourceScopeId ?? dump.scopeId) as ScopeId,
    );
    for (const [action, after] of rows) this.recordAdmin(actor, action, { tenantId, scopeId }, null, after);
    this.recordAdmin(
      actor,
      'restoreScope',
      { tenantId, scopeId },
      null,
      {
        sourceScopeId: dump.scopeId,
        tables: dump.tables.length,
        capturedAt: dump.capturedAt,
        moduleObjects: dumpObjectsAudit(objects),
        ...replay,
      },
    );
    return replay;
  }

  async snapshotScope(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    opts?: { kind?: string; expiresAt?: string },
  ): Promise<ScopeId> {
    const source = await this.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!source) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
    const dump = await this.admin.exportScope(actor, tenantId, scopeId);
    const snapshotId = ulid() as ScopeId;
    await this.importScopeFrom(
      actor,
      {
        tenantId,
        scopeId: snapshotId,
        kind: opts?.kind ?? 'archive',
        vertical: source.vertical,
        verticalSource: 'copy',
        jurisdiction: source.jurisdiction,
        expiresAt: opts?.expiresAt,
        // forkedFrom/forkedAt are stamped from the dump by importScope.
      },
      dump,
      false,
    );
    // Bind the snapshot to the source's current version so it is a runnable copy at the
    // same frontier (a fresh bind, so it never re-triggers the snapshot path).
    if (source.verticalVersionId) {
      await this.admin.bindScopeVersion(actor, tenantId, snapshotId, source.verticalVersionId);
    }
    await this.replayShreddedStoreErasures(actor, tenantId, snapshotId, scopeId);
    return snapshotId;
  }

  async deleteSnapshot(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    // The refusal that keeps this narrow: only a throwaway PREVIEW may be hard-deleted —
    // a FORK (`forkedFrom` set) or a clean-room preview (`kind === 'preview'`, source-less,
    // #509 ask (b)). A PRIMARY scope keeps the platform's tombstone-only rule (archive it).
    const rec = await this.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!rec) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
    if (!rec.forkedFrom && rec.kind !== 'preview') {
      throw substratError('forbidden',
        `scope ${scopeId} is not a fork or preview — only previews may be deleted; ` +
          `archive a primary scope instead`,
      );
    }
    await this.dropScopeOutright(tenantId, scopeId);
    this.recordAdmin(actor, 'deleteSnapshot', { tenantId, scopeId }, null, {
      forkedFrom: rec.forkedFrom,
      forkedAt: rec.forkedAt,
      expiresAt: rec.expiresAt,
      kind: rec.kind,
    });
  }

  /** `deleteSnapshot`'s teardown, without its refusal or its audit row: the scope's stores, file and directory rows. */
  private async dropScopeOutright(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    await this.wipeScopeStores(tenantId, scopeId);
    // Close and evict the runtime handle before touching the file.
    const rt = this.scopes.get(`${tenantId}/${scopeId}`);
    if (rt) this.closeRuntime(rt);
    // Order is the retry story: hostnames first (a reaped preview URL must stop
    // resolving), then the STORAGE, then the directory row — so a crash mid-way leaves
    // a visible row over empty storage (re-running deleteSnapshot converges), never
    // orphaned bytes with no record (the §9 hazard).
    this.directory.prepare('DELETE FROM hostnames WHERE scope_id = ?').run(scopeId);
    rmSync(join(this.dir, `${tenantId}__${scopeId}.sqlite`), { force: true });
    this.directory.transaction(() => {
      this.directory.prepare('UPDATE peer_bindings SET invalidated = 1 WHERE target_scope_id = ?').run(scopeId);
      forgetSwitchesOf(switchSqlOf(this.directory), scopeId);
      this.directory.prepare('DELETE FROM private_continuation_positions WHERE scope_id = ?').run(scopeId);
      this.directory.prepare('DELETE FROM private_continuation_keys WHERE scope_id = ?').run(scopeId);
      forgetScopeStorage(redactionSqlOf(this.directory), scopeId);
      this.directory.prepare('DELETE FROM scopes WHERE scope_id = ?').run(scopeId);
    })();
  }

  async getScope(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: PersonScopeOptions,
  ): Promise<ScopeStub> {
    // #3161: refused before anything is read, so a malformed ceiling never yields a stub. A peer it
    // arrived through is named as this vertical's `peers` names it, as `getVerticalScope` does.
    const parsedDelegation = parseScopeDelegation(options?.delegation);
    const delegation = parsedDelegation?.via
      ? Object.freeze({ ...parsedDelegation, via: peerCallerAt(this.peerDeclarations(), parsedDelegation.via) })
      : parsedDelegation;
    const row = this.directory
      .prepare('SELECT tenant_id, status, parent_scope_id FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { tenant_id: string; status: string; parent_scope_id: string | null } | undefined;
    if (!row || row.tenant_id !== tenantId) {
      throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    // #2995: a child whose type accepts its parent only is not reached by a direct request.
    const direct = directAccessRefusal(this.scopeTypePlan, this.scopeTypeOf(scopeId), row.parent_scope_id, scopeId);
    if (direct) throw direct;
    return this.personDoor(principal, tenantId, scopeId, row.status, options, delegation);
  }

  /**
   * `ScopeHost.getChildScope` (#2995): the person's stub on a child, for host code of its parent. The
   * link, the child's type and the parent's state are checked first (`childDoorRefusal`); then the
   * person's door runs as `getScope` runs it, with every check in the child the person's own. The app
   * acting as itself (K-64), where the child's type accepts `app`, gets the module's system door on the
   * child instead, every check its own `system:` grants there.
   */
  async getChildScope(
    caller: ChildScopeCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: PersonScopeOptions,
  ): Promise<ScopeStub> {
    const actor = childCallerActor(caller, options);
    const parsedDelegation = parseScopeDelegation(options?.delegation);
    const delegation = parsedDelegation?.via
      ? Object.freeze({ ...parsedDelegation, via: peerCallerAt(this.peerDeclarations(), parsedDelegation.via) })
      : parsedDelegation;
    const read = this.directory.prepare('SELECT tenant_id, status, parent_scope_id FROM scopes WHERE scope_id = ?');
    const child = read.get(scopeId) as { tenant_id: string; status: string; parent_scope_id: string | null } | undefined;
    const parent = read.get(caller.parentScopeId) as { tenant_id: string; status: string } | undefined;
    const refusal = childDoorRefusal(
      this.scopeTypePlan,
      tenantId,
      caller.parentScopeId,
      scopeId,
      child && { tenantId: child.tenant_id, type: this.scopeTypeOf(scopeId), parentScopeId: child.parent_scope_id },
      parent && { tenantId: parent.tenant_id, status: parent.status },
      actor.kind === 'app' ? 'app' : 'parent',
    );
    if (refusal) throw refusal;
    if (actor.kind === 'app') return this.openSystemScope(actor.moduleId, tenantId, scopeId, false, options);
    return this.personDoor(actor.principal, tenantId, scopeId, child!.status, options, delegation);
  }

  /** The person's door past the directory pair and the reach check: lifecycle gates, migrations, the stub. */
  private async personDoor(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    status: string,
    options: PersonScopeOptions | undefined,
    delegation: ScopeDelegation | undefined,
  ): Promise<ScopeStub> {
    const row = { status };
    // Lifecycle gates (control-plane.md §4.1/§4.2), all the K-3 fail-closed path.
    // The tenant record is mandatory: every scope has a tenant with a status
    // (provisioning enforces it), so a missing one is corruption, not a legacy
    // scope. A non-active tenant fails every scope under it; a non-active scope
    // fails on its own — this is what makes suspend/archive actually contain.
    const tenantRow = this.directory
      .prepare('SELECT status FROM tenants WHERE tenant_id = ?')
      .get(tenantId) as { status: string } | undefined;
    if (!tenantRow) {
      throw substratError('not_found', `scope has no tenant record: (${tenantId}, ${scopeId})`, {
        reason: SCOPE_GATE_REASONS.unrecorded,
      });
    }
    if (tenantRow.status !== 'active') {
      throw substratError('conflict', `tenant not active (status: ${tenantRow.status}): ${tenantId}`, { reason: SCOPE_GATE_REASONS.notActive });
    }
    // `provisioning` is handled BELOW rather than here, because a scope that never
    // finished setting up should still retry its migrations when touched — that lazy
    // retry, and the attempt counter a sweep backs off from, are the only self-healing
    // there is until #49 exists. `suspended` and `archived` are different: they are
    // deliberate states, and running migrations for them would be work on behalf of a
    // request that is going to be refused anyway.
    if (row.status !== 'active' && row.status !== 'provisioning') {
      throw substratError('conflict', `scope not active (status: ${row.status}): ${scopeId}`, { reason: SCOPE_GATE_REASONS.notActive });
    }

    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);

    if (row.status !== 'active') {
      // Migrations passed and it is still `provisioning`, so nothing has confirmed
      // the scope exists on the vertical's side (K-31). Refused, but only after the
      // retry above has had its chance — and if THAT is what failed, it threw with
      // the migration's own message, which is the one an operator needs.
      throw substratError('conflict', `scope not active (status: ${row.status}): ${scopeId}`, { reason: SCOPE_GATE_REASONS.notActive });
    }
    return this.buildStub(tenantId, scopeId, rt, asPrincipal(principal), options, undefined, false, options?.verifiedEmail ?? null, delegation);
  }

  async getScopeStore(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    binding: string,
    options?: ScopeStoreStubOptions,
  ): Promise<StoreStub> {
    // K-64: a proof the app minted as itself is spent only at the child door, where the child's type accepts `app`.
    if (isAppStoreProofMinter(principal)) {
      throw substratError('validation_failed', "a store is reached directly for a person: the app reaches a child's store as itself through getChildScopeStore");
    }
    // The directory check is the same one `getScope` makes, a parent-only child's refusal of a
    // direct request included (#2995). With no runners configured, the binding is refused after it.
    await this.getScope(principal, tenantId, scopeId);
    return this.storeDoor(principal, tenantId, scopeId, binding, options);
  }

  /**
   * `ScopeHost.getChildScopeStore` (#2995, K-64): a child's store, for host code of its parent. The
   * link, the child's type, the parent's state and the child's lifecycle are judged exactly as
   * `getChildScope` judges them; then the store door, spending a proof minted in the child as the
   * caller's person.
   */
  async getChildScopeStore(
    caller: ChildScopeCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    binding: string,
    options?: ScopeStoreStubOptions,
  ): Promise<StoreStub> {
    const actor = childStoreCallerActor(caller, options);
    // The app as itself: `getChildScope` judges the link, the type's `accepts: ['app']` and the module.
    await this.getChildScope(caller, tenantId, scopeId);
    return actor.kind === 'app'
      ? this.storeDoor(appStoreProofMinter(actor.moduleId) as PrincipalId, tenantId, scopeId, binding, options, 'system')
      : this.storeDoor(actor.principal, tenantId, scopeId, binding, options);
  }

  /** The store door past the reach check: the binding, the runner, and the proof spent on the scope's queue. */
  private async storeDoor(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    binding: string,
    options?: ScopeStoreStubOptions,
    /** Who the call is for: a person, or the app as itself through a module (`system`, K-64). */
    subjectKind: 'principal' | 'system' = 'principal',
  ): Promise<StoreStub> {
    // K-67: no router stands in front of an in-process runner to verify a person's token.
    if (options?.onBehalf) throw storeOnBehalfUnverifiable('the SQLite host');
    if (this.scopeStoreRunners.size === 0) {
      throw substratError('unavailable', `no scope-store runner is configured for binding '${binding}'`);
    }
    const vertical = this.scopeStoreVerticalOf(scopeId);
    const runner = this.scopeStoreRunners.get(binding);
    if (!runner) {
      throw substratError('not_found', `no scope store is bound for '${binding}'`);
    }
    await this.scopeStoreLifecycle.start();
    const rt = this.runtime(tenantId, scopeId);
    return {
      tenantId,
      scopeId,
      subjectKind,
      // #2996 (K-64): the proof is spent on the scope's own queue, then the runner is called.
      invoke: proofCheckedStoreInvoke({
        binding,
        redeem: (secret, operation) =>
          rt.actor.enqueue(() =>
            redeemStoreProof({ sql: spineSql(rt.db), now: this.clock() }, secret, { binding, operation, principal }),
          ),
        send: (request) => runner.invoke({ tenantId, vertical, scopeId, binding }, request),
        onStoreCall: options?.onStoreCall,
      }),
    };
  }

  /** The scope's vertical when it has one. No vertical means this host has no store to touch. */
  private scopeStoreVerticalIfPresent(scopeId: ScopeId): string | undefined {
    const row = this.directory.prepare('SELECT vertical FROM scopes WHERE scope_id = ?').get(scopeId) as
      | { vertical: string | null }
      | undefined;
    const vertical = row?.vertical;
    if (!vertical) return undefined;
    if (this.scopeStoreVertical !== undefined && vertical !== this.scopeStoreVertical) {
      throw substratError(
        'forbidden',
        `this host serves app '${this.scopeStoreVertical}', and scope ${scopeId} runs '${vertical}'`,
      );
    }
    return vertical;
  }

  /** The scope's vertical, refused when this host is limited to another one. */
  private scopeStoreVerticalOf(scopeId: ScopeId): string {
    const vertical = this.scopeStoreVerticalIfPresent(scopeId);
    if (!vertical) {
      throw substratError('not_found', `scope ${scopeId} has no app, so it has no scope store`);
    }
    return vertical;
  }

  /**
   * One reserved call on a declared binding. The vertical's stub never reaches
   * this; `callReservedStoreOperation` refuses a name that is not reserved.
   */
  private async invokeReservedStore<O extends ReservedStoreOperation>(
    address: { tenantId: TenantId; vertical: string; scopeId: ScopeId; binding: string },
    operation: O,
    input?: unknown,
  ): Promise<ReservedStoreResult<O>> {
    const runner = this.scopeStoreRunners.get(address.binding);
    if (!runner) throw substratError('not_found', `no scope store is bound for '${address.binding}'`);
    await this.scopeStoreLifecycle.start();
    return callReservedStoreOperation((request) => runner.invoke(address, request), operation, input);
  }

  /**
   * Each declared binding's `substrat.size`. No runners means an empty list,
   * and the scope is not opened to discover that.
   */
  private async readScopeStoreSizes(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ binding: string; bytes: number }[]> {
    const bindings = [...this.scopeStoreRunners.keys()];
    if (bindings.length === 0) return [];
    this.scopeReadDbFor(tenantId, scopeId);
    const vertical = this.scopeStoreVerticalOf(scopeId);
    const sizes: { binding: string; bytes: number }[] = [];
    for (const binding of bindings) {
      const { bytes } = await this.invokeReservedStore({ tenantId, vertical, scopeId, binding }, 'substrat.size');
      sizes.push({ binding, bytes });
    }
    return sizes;
  }

  /** The vertical whose stores this scope has on this host, or nothing when it has none. */
  private storeVerticalOf(scopeId: ScopeId): string | undefined {
    if (this.scopeStoreRunners.size === 0) return undefined;
    const row = this.directory.prepare('SELECT vertical FROM scopes WHERE scope_id = ?').get(scopeId) as
      | { vertical: string | null }
      | undefined;
    const vertical = row?.vertical ?? undefined;
    if (!vertical) return undefined;
    if (this.scopeStoreVertical !== undefined && vertical !== this.scopeStoreVertical) return undefined;
    return vertical;
  }

  /** The erasure claim (`SUBJECT_ERASURE_CLAIM_SQL`); a scope that moved refuses with the key kept. */
  private claimSubjectErasure(tenantId: TenantId, scopeId: ScopeId, fence: SubjectErasureFence): void {
    const claimed = this.directory.prepare(SUBJECT_ERASURE_CLAIM_SQL).run(...subjectErasureClaimParams(tenantId, scopeId, fence));
    if (claimed.changes === 0) {
      throw substratError('precondition_failed', 'scope route or copy inventory changed during subject erasure; retry after it settles');
    }
  }

  /**
   * `substrat.erase` on each declared binding. A store error throws, so the caller
   * can leave the subject key untouched. Fail closed (#2242): an empty answer means
   * this host KNOWS it holds nothing for the scope. It always can tell — the
   * directory names the scope's vertical, and the runners are this host's own — so
   * unlike a Cloudflare host with no control plane it has no "cannot tell" case.
   */
  private async eraseScopeStores(
    tenantId: TenantId,
    scopeId: ScopeId,
    subjectId: string,
  ): Promise<{ binding: string; erased: number }[]> {
    const bindings = [...this.scopeStoreRunners.keys()];
    // Shred calls this for every scope. No vertical names no store object, and a
    // vertical this host is not pinned to is one its runners never served: both hold
    // nothing here, and the key is still destroyed.
    const vertical = this.storeVerticalOf(scopeId);
    if (!vertical) return [];
    const erasures: { binding: string; erased: number }[] = [];
    for (const binding of bindings) {
      const { erased } = await this.invokeReservedStore(
        { tenantId, vertical, scopeId, binding },
        'substrat.erase',
        { subjectId },
      );
      erasures.push({ binding, erased });
    }
    return erasures;
  }

  /**
   * A dump's stores this host cannot load are refused before any write (#2211, L8): a
   * binding that is not bound, a store with no driver or a driver other than the bound runner's,
   * any store at all for a destination with no vertical (no store object can be named for
   * it, so loading would drop them), or a destination on a vertical other than the one this
   * host is pinned to.
   */
  private refuseUnusableScopeStores(
    stores: readonly { binding: string; driver?: string }[] | undefined,
    vertical: string | null,
  ): void {
    const listed = stores ?? [];
    if (listed.length === 0) return;
    if (vertical === null) {
      throw substratError('conflict', 'dump carries scope stores, and the destination scope has no app to hold them');
    }
    if (this.scopeStoreVertical !== undefined && vertical !== this.scopeStoreVertical) {
      throw substratError(
        'forbidden',
        `this host serves app '${this.scopeStoreVertical}', and the destination scope runs '${vertical}'`,
      );
    }
    for (const store of listed) {
      const runner = this.scopeStoreRunners.get(store.binding);
      if (!runner) {
        throw substratError('not_found', `dump names scope store '${store.binding}', which is not bound`);
      }
      if (!store.driver) {
        throw substratError('validation_failed', `dump's scope store '${store.binding}' names no driver`);
      }
      if (store.driver !== runner.driver) {
        throw substratError(
          'conflict',
          `dump's scope store '${store.binding}' is driver '${store.driver}', and this host binds driver '${runner.driver}'`,
        );
      }
    }
  }

  private async exportScopeStores(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ binding: string; driver: string; tables: ScopeDumpTable[] }[]> {
    const bindings = [...this.scopeStoreRunners.keys()];
    if (bindings.length === 0) return [];
    const vertical = this.scopeStoreVerticalIfPresent(scopeId);
    if (!vertical) return [];
    const stores: { binding: string; driver: string; tables: ScopeDumpTable[] }[] = [];
    for (const binding of bindings) {
      const runner = this.scopeStoreRunners.get(binding);
      if (!runner) throw substratError('not_found', `no scope store is bound for '${binding}'`);
      const address = { tenantId, vertical, scopeId, binding };
      const exported = await readStoreDump((operation, input) => this.invokeReservedStore(address, operation, input), storeDriverDumpPageBytes(runner.driver));
      stores.push({ binding, driver: runner.driver, tables: exported });
    }
    return stores;
  }

  private async importScopeStores(
    tenantId: TenantId,
    scopeId: ScopeId,
    stores: readonly { binding: string; tables: ScopeDumpTable[] }[] | undefined,
  ): Promise<void> {
    const listed = stores ?? [];
    if (listed.length === 0) return;
    const vertical = this.scopeStoreVerticalIfPresent(scopeId);
    if (!vertical) {
      throw substratError('conflict', `dump carries scope stores, and scope ${scopeId} has no app to hold them`);
    }
    for (const store of listed) {
      const runner = this.scopeStoreRunners.get(store.binding);
      if (!runner) throw substratError('not_found', `no scope store is bound for '${store.binding}'`);
      const address = { tenantId, vertical, scopeId, binding: store.binding };
      await writeStoreDump((operation, input) => this.invokeReservedStore(address, operation, input), store.tables, storeDriverDumpPageBytes(runner.driver));
    }
  }

  /**
   * `substrat.erase` again for every tombstoned subject (#2207), on the target's and the
   * source's marks (`replayStoreErasures`). A target this host names no store for (no
   * runner, or no vertical a store is kept for) has nothing to replay into: nothing is read.
   */
  private async replayShreddedStoreErasures(
    actor: PlatformActorId,
    tenantId: TenantId,
    target: ScopeId,
    source: ScopeId,
  ): Promise<StoreErasureReplay | undefined> {
    if (!this.storeVerticalOf(target)) return undefined;
    return replayStoreErasures({
      admin: this.admin,
      actor,
      tenantId,
      target,
      source,
      erase: async (subjectId) => (await this.eraseScopeStores(tenantId, target, subjectId)).length,
    });
  }

  /** `substrat.wipe` on each declared binding, before the scope's own storage goes. */
  private async wipeScopeStores(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    const bindings = [...this.scopeStoreRunners.keys()];
    if (bindings.length === 0) return;
    const vertical = this.scopeStoreVerticalIfPresent(scopeId);
    if (!vertical) return;
    for (const binding of bindings) {
      await this.invokeReservedStore({ tenantId, vertical, scopeId, binding }, 'substrat.wipe');
    }
  }

  /**
   * A scope stub whose authority is a CONNECTION (#97).
   *
   * Three gates, all inherited from what the connection already is rather than
   * declared again: the connection must be live, the scope must belong to its
   * tenant, and the scope must run its vertical. A leaked provider token
   * therefore reaches exactly the scopes that connection was for — the
   * isolation the (tenant, vertical, provider) key already asserts, enforced at
   * the only door that could have widened it.
   *
   * What the connection may then DO is an ordinary permission check against
   * `connection:<id>` grants. One enforcement path, one place to read it, one
   * way to revoke it.
   */
  async getConnectorScope(connectionId: ConnectionId, scopeId: ScopeId): Promise<ScopeStub> {
    const conn = this.connectionRow(connectionId);
    if (conn.revoked_at) {
      throw new Error(`connection ${connectionId} is revoked`);
    }
    const scope = this.directory
      .prepare('SELECT tenant_id, vertical, status FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { tenant_id: string; vertical: string | null; status: string } | undefined;
    if (!scope || scope.tenant_id !== conn.tenant_id) {
      // Same wording as the principal path: a scope in another tenant is
      // indistinguishable from one that does not exist.
      throw substratError('not_found', `unknown scope for connection: ${scopeId}`);
    }
    if (scope.vertical !== conn.vertical) {
      throw new Error(
        `connection ${connectionId} is for app '${conn.vertical}' and scope ${scopeId} ` +
          `runs '${scope.vertical ?? 'none'}'`,
      );
    }
    if (scope.status !== 'active') {
      throw substratError('conflict', `scope not active (status: ${scope.status}): ${scopeId}`, { reason: SCOPE_GATE_REASONS.notActive });
    }
    const rt = this.runtime(conn.tenant_id as TenantId, scopeId);
    await this.applyPendingMigrations(rt);
    return this.buildStub(conn.tenant_id as TenantId, scopeId, rt, {
      kind: 'connection',
      id: connectionId,
    });
  }

  async getConnectorAttachments(
    connectionId: ConnectionId,
    scopeId: ScopeId,
  ): Promise<ScopeAttachments> {
    // The exact door `getConnectorScope` opens — same (tenant, vertical, active)
    // gate — but it returns the attachment surface instead of the invoke stub, with
    // every gate checked as the connection rather than a principal (#476).
    const conn = this.connectionRow(connectionId);
    if (conn.revoked_at) {
      throw new Error(`connection ${connectionId} is revoked`);
    }
    const scope = this.directory
      .prepare('SELECT tenant_id, vertical, status FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { tenant_id: string; vertical: string | null; status: string } | undefined;
    if (!scope || scope.tenant_id !== conn.tenant_id) {
      throw substratError('not_found', `unknown scope for connection: ${scopeId}`);
    }
    if (scope.vertical !== conn.vertical) {
      throw new Error(
        `connection ${connectionId} is for app '${conn.vertical}' and scope ${scopeId} ` +
          `runs '${scope.vertical ?? 'none'}'`,
      );
    }
    if (scope.status !== 'active') {
      throw substratError('conflict', `scope not active (status: ${scope.status}): ${scopeId}`, { reason: SCOPE_GATE_REASONS.notActive });
    }
    const rt = this.runtime(conn.tenant_id as TenantId, scopeId);
    await this.applyPendingMigrations(rt);
    const store = this.attachmentStore(conn.tenant_id as TenantId, scope.vertical);
    return this.buildAttachments(rt, { kind: 'connection', id: connectionId }, store);
  }

  /** Read one session, or say so. The door and every invoke through it come here. */
  private readImpersonation(session: ImpersonationSessionId): ImpersonationSession {
    const q = impersonationByIdQuery(session);
    const row = this.directory.prepare(q.sql).get(...q.params) as ImpersonationRow | undefined;
    if (!row) throw new ImpersonationRefused(`unknown impersonation session: ${session}`);
    return mapImpersonationRow(row);
  }

  /**
   * The impersonation door (K-42) — mirror of `getConnectorScope`/`getSystemScope`.
   *
   * The session is the authority and it is read from the directory, never from
   * the caller: a stub cannot be minted by describing a session, only by naming
   * one somebody opened and the admin log recorded. Everything after that is an
   * ordinary invoke against the impersonated principal.
   */
  async getImpersonatedScope(
    session: ImpersonationSessionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: ScopeStubOptions,
  ): Promise<ScopeStub> {
    const record = this.readImpersonation(session);
    assertSessionUsable(record, this.clock(), { tenantId, scopeId });
    // Same lifecycle gates as the principal door, and reached the same way: a
    // suspended tenant refuses a support session exactly as it refuses a user.
    const scope = this.directory
      .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { tenant_id: string } | undefined;
    if (!scope || scope.tenant_id !== tenantId) {
      throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const refusal = this.scopeWorkRefusal(tenantId, scopeId);
    if (refusal) throw substratError('conflict', refusal, { reason: SCOPE_GATE_REASONS.notActive });
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    return this.buildStub(tenantId, scopeId, rt, asPrincipal(record.principal), options, record.id);
  }

  async getSystemScope(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
    /** #2431: observers, as `getScope` takes them — `runDueSchedules` counts its fires' requests through them. */
    options?: ScopeStubOptions,
  ): Promise<ScopeStub> {
    // K-64 (#2995): this is host code's door, so a child whose type does not accept a direct request
    // is refused here as `getScope` refuses it; the app reaches it as itself only through
    // `getChildScope`, where the type accepts `app`. The platform's own passes (a schedule's fire, a
    // job pass, the relay's resume) open `openSystemScope` directly, in a child as in any scope.
    this.assertSystemDirectAccess(tenantId, scopeId);
    return this.openSystemScope(moduleId, tenantId, scopeId, false, options);
  }

  /** `directAccessRefusal` on the scope's type and parent link; an unknown scope is left to the door. */
  private assertSystemDirectAccess(tenantId: TenantId, scopeId: ScopeId): void {
    const row = this.directory
      .prepare('SELECT tenant_id, parent_scope_id FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { tenant_id: string; parent_scope_id: string | null } | undefined;
    if (!row || row.tenant_id !== tenantId) return;
    const direct = directAccessRefusal(this.scopeTypePlan, this.scopeTypeOf(scopeId), row.parent_scope_id, scopeId);
    if (direct) throw direct;
  }

  /**
   * The system door's stub. `purge` (#119) is set only by `runPurgeSweep`, which never hands the
   * stub on: it is the one stub whose invokes may use the module's purge-only keys, and only on
   * the purge operation. Every stub any caller can get is built with it off.
   */
  private async openSystemScope(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
    purge: boolean,
    options?: ScopeStubOptions,
    /** Process: a compensation's stub (`processHooks`), marked with its pass, never handed on. */
    processPass?: ProcessPass,
  ): Promise<ScopeStub> {
    // The scheduler's door (#383) — mirror of getConnectorScope. The module must be
    // registered on this host (a schedule can only invoke its own vertical's ops),
    // and the scope must be active. Authority is then an ordinary check against
    // `system:<moduleId>` grants inside the stub; nothing here is a person.
    if (!this.modules.has(moduleId)) {
      throw substratError('not_found', `module not registered on this host: ${moduleId}`);
    }
    const scope = this.directory
      .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { tenant_id: string } | undefined;
    if (!scope || scope.tenant_id !== tenantId) {
      throw substratError('not_found', `unknown scope: ${scopeId}`);
    }
    const refusal = this.scopeWorkRefusal(tenantId, scopeId);
    if (refusal) throw substratError('conflict', refusal, { reason: SCOPE_GATE_REASONS.notActive });
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    return this.buildStub(tenantId, scopeId, rt, { kind: 'system', id: moduleId }, options, undefined, purge, null, undefined, processPass);
  }

  /**
   * #1705: the producer's release, decided by THIS deployment's own declarations. The admin
   * verb wraps it with the directory gate and the access row.
   *
   * The order is the safety argument. What leaves is `exports ∩ wants`, computed from the
   * modules registered here, and then only if the consumer's principal holds every key that
   * intersection needs. Only then is a row read. A missing key reads nothing, so the
   * watermark cannot move past events that authority would have released later.
   */
  private async readExports(tenantId: TenantId, scopeId: ScopeId, input: ExportReadInput): Promise<ExportedBatch> {
    const plan = exportReadPlan(this.crossVertical.exports(), input.wants);
    const quiet: ExportedBatch = {
      events: [],
      withheld: [],
      unexported: plan.unexported,
      paused: null,
      next: input.after,
      more: false,
    };
    if (plan.types.length === 0) return quiet;
    const rt = await this.openActiveScope(tenantId, scopeId);
    // Keep binding changes and switch moves out of the turn between admission and the batch.
    return rt.actor.enqueue(async () => {
      const released = input.offered?.length
        ? bindingReleases(
            this.crossVertical.exports(),
            this.scopeTypePlan.declared ? collectOffers(this.modulesOf(scopeId)) : this.offerDeclarations(),
            input.offered,
            boundContractsOfApp(switchSqlOf(rt.db), input.consumer),
          )
        : new Map<string, { contract: string; event: string }>();
      const keys = keysStillNeeded(this.crossVertical.exports(), plan.types, released) as PermissionKey[];
      const subject: CheckSubject = { kind: 'vertical', id: verticalSlugOf.parse(input.consumer), scope: scopeId };
      const coverage = await this.checker.covers(subject, keys, { tenantId, scopeId });
      if (!coverage.covered) return { ...quiet, paused: { missing: coverage.missing } };
      // The committed reader can be evicted during an await. Use it only synchronously.
      const db = this.scopeReadDbFor(tenantId, scopeId);
      const q = exportReadQuery(plan.types, input.after, input.limit);
      const rows = db.prepare(q.sql).all(...q.params) as ExportRow[];
      const hops = db.prepare(EXPORT_HOPS_SQL);
      const previous = db.prepare(EXPORT_PREVIOUS_SQL);
      const due = exportDue(this.crossVertical.exports(), input);
      const batch = planExportBatch({
        rows,
        wanted: plan.wanted,
        after: input.after,
        limit: input.limit,
        hopsBefore: (row) =>
          row.caused_by ? ((hops.get(row.caused_by) as { hops: number } | undefined)?.hops ?? 0) : 0,
        previousDue:
          due === null
            ? null
            : (row) => previous.get(row.entity_type, row.entity_id, row.id, due) as { number: number | null } | undefined,
      });
      return { ...batch, events: stampReleased(batch.events, released), unexported: plan.unexported, paused: null };
    });
  }

  /** #1705: this scope's watermark per producer, oldest source first. */
  private importCursors(db: Database.Database): ImportState['cursors'] {
    return (
      db.prepare(IMPORT_CURSORS_SQL).all() as {
        source_scope_id: string;
        source_vertical: string;
        cursor: string;
        updated_at: string;
      }[]
    ).map((r) => ({
      source: r.source_scope_id,
      vertical: r.source_vertical,
      cursor: r.cursor,
      updatedAt: r.updated_at,
    })) as ImportState['cursors'];
  }

  async deliverToPeer(tenantId: TenantId, scopeId: ScopeId, raw: ImportBatch): Promise<ImportResult> {
    // Parsed at the door, like an operation's input: HostAdmin callers are trusted to be the
    // platform, not to have built a well-formed batch.
    const batch = importBatch.parse(raw);
    return this.applyImport(tenantId, scopeId, batch, { after: batch.after, next: batch.next });
  }

  /**
   * K-74 (#3492): an event another app's broker PUSHED here, as the receiving broker hands it
   * on. `deliverToPeer`'s door, row for row (the inert-copy pause, the peer admission, a journal
   * row per (event, module), a dead letter per withheld row, the tail), with no compare-and-set
   * and no watermark move: pushed ahead of an earlier event, a moved watermark would make the
   * pull path skip that one. The pull path finds what this journaled and counts it a duplicate.
   * `source` is the caller the router verified, as the receiving broker read it from the envelope.
   */
  async deliverPushedToPeer(tenantId: TenantId, scopeId: ScopeId, raw: PushedImport): Promise<ImportResult> {
    return this.applyImport(tenantId, scopeId, pushedImport.parse(raw), null);
  }

  /**
   * The relay's doors over this host (#3492), for `relayScopeEnds`: the export read as the pull
   * path reads it (audited under `actor`), the pushed import, and the system door a resume target
   * is invoked through. `requests` is what the app's host code does with a request it is sent.
   */
  relayScopeDoors(actor: PlatformActorId, requests?: RelayScopeDoors['requests']): RelayScopeDoors {
    return {
      readExports: (t, s, input) => this.admin.readExportedEvents(actor, t as TenantId, s as ScopeId, input),
      importPushed: (t, s, pushed) => this.deliverPushedToPeer(t as TenantId, s as ScopeId, pushed),
      invokeAsSystem: async ({ module, tenantId: t, scopeId: s, operation, input, idempotencyKey }) =>
        (await this.openSystemScope(moduleId.parse(module), t as TenantId, s as ScopeId, false)).invoke(operation, input, { idempotencyKey }),
      ...(requests ? { requests } : {}),
    };
  }

  /**
   * One import, pulled (`edge`: the compare-and-set and the advance) or pushed (`edge` null:
   * neither). Everything else is the same door.
   */
  private async applyImport(
    tenantId: TenantId,
    scopeId: ScopeId,
    batch: PushedImport,
    edge: { after: ImportBatch['after']; next: ImportBatch['next'] } | null,
  ): Promise<ImportResult> {
    const source = batch.source;
    const rt = await this.openActiveScope(tenantId, scopeId);
    return rt.actor.enqueue(async () => {
      const result: ImportResult = emptyImportResult({ after: edge?.after ?? null });
      // #2004: a copy consumes no other vertical's events, at the door as in the sweep
      // (`scope-copy.ts`). A pause: nothing runs and the watermark stays.
      if (!this.isPrimaryInDirectory(scopeId)) return { ...result, paused: { reason: INERT_SCOPE_REASON } };
      // #1706's door, for a delivery (`operation: null`): the producer must be a declared peer
      // of this vertical with its switch on. Admitted inside the actor task, before anything
      // runs, so a switch pulled between two passes refuses the second. A refusal is a PAUSE:
      // nothing ran, the watermark stays, and the producer's outbox keeps the backlog.
      // D-89 (row 14 step 2): or its only handlers here are a use's, which run as this app.
      const admission = admitImport(
        switchSqlOf(rt.db),
        this.peerDeclarations(),
        { vertical: source.vertical, scope: source.scopeId },
        this.offerDeclarations(),
        this.crossVertical.wants(source.vertical, batch),
        edge === null,
      );
      if ('paused' in admission) return { ...result, paused: { reason: admission.paused } };
      const subject = admission.peer;
      // The compare-and-set. Inside the actor, so nothing moves the watermark between this
      // read and the advance at the end.
      const current =
        (rt.db.prepare(IMPORT_CURSOR_OF_SQL).get(source.scopeId) as { cursor: string } | undefined)?.cursor ?? null;
      if (edge === null) result.cursor = current as ImportResult['cursor'];
      else if (current !== edge.after) return { ...result, cursor: current as ImportResult['cursor'], stale: true };

      const at = new Date().toISOString();
      const record = rt.db.prepare(IMPORT_RECORD_SQL);
      const journaled = rt.db.prepare('SELECT 1 FROM _substrat_deliveries WHERE event_id = ? AND consumer_module = ?');
      const deadLetter = rt.db.prepare(
        `INSERT OR IGNORE INTO _substrat_deliveries
           (event_id, consumer_module, delivered_at, error, invocation_id)
         VALUES (?, ?, ?, ?, NULL)`,
      );

      // #1901: one line per (event, importing module), as for the scope's own consumers. The
      // handler runs as the producer's peer, so that is who the line says it ran as.
      const lines = asyncLinePass(this.invocationLineSink);
      const unitOf = (moduleId: string, eventId: string, eventType: string, principalKind: CheckSubject['kind'] = subject?.kind ?? 'system') => ({
        kind: 'consumer' as const,
        tenantId: rt.tenantId,
        scopeId: rt.scopeId,
        invocationId: asyncInvocationId(null),
        operation: moduleId,
        eventType,
        eventId,
        attempt: 1,
        startedAt: Date.now(),
        principalKind,
        versionId: this.versionId,
      });

      // Named and not carried: a dead letter per importing module, so the operator who reads
      // this scope's dead letters sees what the producer sent and why it did not arrive.
      for (const w of batch.withheld) {
        record.run(w.id, source.scopeId, source.vertical, w.type, w.schemaVersion, w.occurredAt,
          w.entity.entityType, w.entity.entityId, 0, w.reason, at);
        for (const { moduleId, handler } of this.crossVertical.withheldFor(source.vertical, w.type)) {
          const note = withheldNote(w.reason, source.vertical);
          const unit = unitOf(moduleId, w.id, w.type);
          // A use-only batch is admitted with no peer (D-89), and then no `from` import of the
          // source runs here, so neither does a withheld handler: it is the import's.
          if (!handler || !subject) {
            deadLetter.run(w.id, moduleId, at, note);
            lines.write({ ...unit, outcome: 'dead-lettered' });
            continue;
          }
          // K-75 (#4511): the module hears of it, in one transaction with the dead letter.
          if (journaled.get(w.id, moduleId)) continue;
          rt.db.exec('BEGIN IMMEDIATE');
          try {
            const ctx = this.deliveryContext(rt, subject, undefined, { causedBy: w.id, invocationId: unit.invocationId });
            const stamps = watchUpdatedStamps(spineSql(rt.db), this.updatedStampPlans);
            await handler(ctx, structuredClone({ ...w, source }));
            stamps?.assertHeld(ctx, `${moduleId} told ${w.type} was withheld`);
            deadLetter.run(w.id, moduleId, at, note);
            rt.db.exec('COMMIT');
            lines.write({ ...unit, outcome: 'dead-lettered' });
          } catch (err) {
            rt.db.exec('ROLLBACK');
            deadLetter.run(w.id, moduleId, new Date().toISOString(), `${note} Its withheld handler failed: ${String(err)}`);
            lines.write({ ...unit, outcome: 'dead-lettered', error: err });
          }
        }
        result.withheld += 1;
      }

      // One handler, in its own transaction: a failure is that handler's dead letter (v0, the
      // consumer's rule: one failure is terminal, and the events behind it still arrive).
      const runHandler = async (
        moduleId: string,
        e: PushedImport['events'][number],
        handler: ImportHandler,
        asPeer: CheckSubject | null,
        journalKey = moduleId,
      ): Promise<void> => {
        const { hops: _hops, ...fact } = e;
        const event: ImportedEvent = structuredClone({ ...fact, source });
        const unit = unitOf(moduleId, e.id, e.type, asPeer?.kind ?? 'system');
        rt.db.exec('BEGIN IMMEDIATE');
        try {
          // A `from` import runs as the producer's principal, admitted above: the handler's checks
          // are real ones, against the grants this vertical's `peers` gave it, and its emits carry
          // the actor `{ vertical, scope }` and the authorization they passed (K-34). A use's runs as
          // this app, as an in-scope consumer does (D-89 Q3). Either way what it emits was emitted
          // BECAUSE of the producer's event (#1237); the id resolves through `_substrat_imports`,
          // which the row above has just written.
          const delivery = { causedBy: e.id, invocationId: unit.invocationId };
          const ctx = asPeer
            ? this.deliveryContext(rt, asPeer, undefined, delivery)
            : this.deliveryContext(rt, asPrincipal(this.systemPrincipal), { system: moduleId }, delivery);
          const stamps = watchUpdatedStamps(spineSql(rt.db), this.updatedStampPlans);
          await handler(ctx, event);
          stamps?.assertHeld(ctx, `${moduleId} consuming ${e.type}`);
          rt.db
            .prepare(
              `INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, invocation_id)
               VALUES (?, ?, ?, NULL)`,
            )
            .run(e.id, journalKey, new Date().toISOString());
          rt.db.exec('COMMIT');
          result.delivered += 1;
          lines.write({ ...unit, outcome: 'delivered' });
        } catch (err) {
          rt.db.exec('ROLLBACK');
          deadLetter.run(e.id, journalKey, new Date().toISOString(), String(err));
          result.deadLettered += 1;
          lines.write({ ...unit, outcome: 'dead-lettered', error: err });
        }
      };

      for (const e of batch.events) {
        record.run(e.id, source.scopeId, source.vertical, e.type, e.schemaVersion, e.occurredAt,
          e.entity.entityType, e.entity.entityId, e.hops, null, at);
        let ran = false;
        for (const imp of subject ? this.crossVertical.handlersFor(source.vertical, e.type) : []) {
          if (journaled.get(e.id, imp.moduleId)) continue;
          ran = true;
          if (imp.schemaVersion !== e.schemaVersion) {
            // The producer released what the consumer's state asked for. A mismatch here means
            // this scope's code changed between the two, so it is refused by version (K-39)
            // exactly as the producer would have refused it.
            deadLetter.run(e.id, imp.moduleId, at, withheldNote('version', source.vertical));
            lines.write({ ...unitOf(imp.moduleId, e.id, e.type), outcome: 'dead-lettered' });
            result.deadLettered += 1;
            continue;
          }
          await runHandler(imp.moduleId, e, imp.handler, subject);
        }
        // D-89: the member of a used contract the producer stamped this event as.
        for (const use of e.offered ? this.crossVertical.useHandlersFor(e.offered.contract, e.offered.event) : []) {
          if (journaled.get(e.id, use.journalKey)) continue;
          ran = true;
          await runHandler(use.moduleId, e, use.handler, null, use.journalKey);
        }
        if (!ran) result.duplicates += 1;
      }

      // LAST, in this scope's store: a crash before here redelivers the batch, and the journal
      // rows above absorb it. A pushed event moves nothing (#3492).
      if (edge !== null) {
        rt.db.prepare(IMPORT_CURSOR_ADVANCE_SQL).run(source.scopeId, source.vertical, edge.next, at);
        result.cursor = edge.next;
      }
      lines.end();
      // What the handlers emitted reaches this scope's own consumers and executors in the same
      // tail, under the ordinary cascade cap.
      await this.dispatch(rt, null);
      await this.dispatchExecutors(rt, null);
      // K-74: what the import's commits and their consumers emitted (never throws), as the
      // Durable Object's `settleCommitted` hands it off.
      await this.handOffCommitted(rt);
      return result;
    });
  }

  /**
   * #2993 part 4: a vertical's scope types, as the version a new scope of it would run declares
   * them: the version it serves in place, else the one its `prod` channel names. A vertical with no
   * such version, or one that declares no types, has the one `home` type.
   */
  private verticalScopeTypePlan(slug: string): ScopeTypePlan {
    const serving = this.directory.prepare('SELECT serving_version_id FROM verticals WHERE slug = ?').get(slug) as
      | { serving_version_id: string | null }
      | undefined;
    const prod = this.directory
      .prepare("SELECT version_id FROM vertical_channels WHERE vertical_slug = ? AND channel = 'prod'")
      .get(slug) as { version_id: string } | undefined;
    const versionId = serving?.serving_version_id ?? prod?.version_id;
    return scopeTypePlanOfManifest(versionId ? this.manifestJsonOf(versionId, slug) : undefined);
  }

  /**
   * #2993 part 4: the types other than `home` the vertical's unreaped scopes hold, each once: what
   * a promote judges the incoming version's declared types against. K-65 (#3539): with `servingRef`,
   * only the scopes on that script, which is all a release into an earlier major reaches.
   */
  private scopeTypesHeldBy(vertical: string, servingRef?: string): string[] {
    const onScript = servingRef === undefined ? '' : ' AND serving_ref = ?';
    return (
      this.directory
        .prepare(
          `SELECT DISTINCT scope_type FROM scopes WHERE vertical = ?${onScript} AND scope_type IS NOT NULL AND status <> 'reaped' ORDER BY scope_type`,
        )
        .all(...(servingRef === undefined ? [vertical] : [vertical, servingRef])) as { scope_type: string }[]
    ).map((r) => r.scope_type);
  }

  /**
   * A stored version's manifest, unaudited: the platform reading its own code metadata (#1705).
   * `undefined` when the registry has no such version (under `slug`, when one is named).
   */
  private manifestJsonOf(versionId: string, slug?: string): string | null | undefined {
    const row = (
      slug === undefined
        ? this.directory.prepare('SELECT manifest_json FROM vertical_versions WHERE id = ?').get(versionId)
        : this.directory
            .prepare('SELECT manifest_json FROM vertical_versions WHERE id = ? AND vertical_slug = ?')
            .get(versionId, slug)
    ) as { manifest_json: string | null } | undefined;
    return row ? row.manifest_json : undefined;
  }

  /**
   * #1756: the bind gate's question for one install (`bindExportBreaksOf`), from the directory.
   * The serving pointer is read only when the scope is on a serving script before or after the
   * move, the one case it decides anything.
   */
  private bindBreaks(
    actor: PlatformActorId,
    scope: Scope,
    incoming: { id: string; verticalSlug: string },
    servingRef?: string | null,
  ): Promise<ExportBreak[]> {
    return bindExportBreaksOf({
      admin: this.admin,
      actor,
      scope,
      incoming: { id: incoming.id, verticalSlug: incoming.verticalSlug },
      ...(servingRef !== undefined ? { servingRef } : {}),
      serving: this.servingPointerOf(scope, servingRef),
      readExports: async (versionId) => exportsOfManifestJson(this.manifestJsonOf(versionId) ?? null),
      readImports: async (slug, versionId) => this.versionImports(slug, versionId),
    });
  }

  /**
   * The serving pointer of `scope`'s vertical, read only when the scope is on a serving script
   * before or after a move (`servingRef`), the one case it decides what the scope runs.
   */
  private servingPointerOf(scope: Scope, servingRef?: string | null): ServingPointer | null {
    return scope.vertical && (scope.servingRef || servingRef) ? this.servingPointerOfVertical(scope.vertical) : null;
  }

  /** What `slug` serves in place, or null when nothing is. */
  private servingPointerOfVertical(slug: string): ServingPointer | null {
    const v = this.directory
      .prepare('SELECT serving_ref, serving_version_id, earlier_majors FROM verticals WHERE slug = ?')
      .get(slug) as { serving_ref: string | null; serving_version_id: string | null; earlier_majors: string | null } | undefined;
    if (!v?.serving_ref || !v.serving_version_id) return null;
    // K-65 (#3539 part 2): an install on an earlier major runs that major's version.
    const earlier = earlierMajorsOf(v.earlier_majors).map((m) => ({ ref: m.ref, versionId: m.versionId }));
    return { ref: v.serving_ref, versionId: v.serving_version_id, ...(earlier.length ? { earlier } : {}) };
  }

  /**
   * #3539 (K-65): the refusal promoting `incoming` over any of `bases` earns if the vertical is
   * listed, each distinct version judged once, or null. The first that refuses is the one named.
   */
  private releaseWithinMajor(
    vertical: string,
    bases: readonly (VerticalVersion | undefined)[],
    incoming: VerticalVersion,
    servesMajors = false,
  ): string | null {
    const side = (v: VerticalVersion) => ({ id: v.id, version: v.version, manifestJson: this.manifestJsonOf(v.id) ?? null });
    const seen = new Set<string>();
    const distinct = bases.filter((b): b is VerticalVersion => !!b && !seen.has(b.id) && !!seen.add(b.id));
    if (distinct.length === 0) return null;
    const head = side(incoming);
    for (const base of distinct) {
      const refusal = releaseWithinMajorRefusal({ vertical, base: side(base), head, classify: classifyRelease, servesMajors });
      if (refusal) return refusal;
    }
    return null;
  }

  /**
   * #2178: refuse running `incomingId` where any of `froms` ran, each distinct version judged once,
   * and where installs last reconciled one of `receipts` — a refusal from those names them.
   */
  private assertNoStrandFrom(froms: readonly (string | null | undefined)[], incomingId: string, receipts: readonly InstallsReconciled[] = []): void {
    const incoming = this.manifestJsonOf(incomingId);
    const judged = [...new Set(froms)].filter((f): f is string => !!f && f !== incomingId);
    for (const from of judged) assertNoBindingShapeBreak(this.manifestJsonOf(from), incoming);
    // What each group of installs is judged from, and how (`strandJudgmentsOf`, one rule for both adapters).
    for (const r of receipts) for (const j of strandJudgmentsOf(r, judged, incomingId)) assertNoBindingShapeBreak(this.manifestJsonOf(j.from), incoming, j.opts);
  }

  /**
   * #2178: refuse moving `scope` (a bind, or a route with `servingRef`) onto code that strands
   * people a link bound — any scope, fork or preview included, since bound people live in its own
   * spine. No acknowledgement passes it.
   */
  private assertBindingShapesKept(scope: Scope, incomingId: string, servingRef?: string | null): void {
    const move = scopeMoveOf(scope, incomingId, servingRef, this.servingPointerOf(scope, servingRef));
    // A primary scope is also judged from the version it last reconciled: until then, a retirement
    // the running version declares has not reached it (`PROVISIONED_VERSIONS_SQL`).
    if (!move) return;
    const receipt = isPrimaryScope(scope) ? [installReconciled(scope, move.before)] : [];
    this.assertNoStrandFrom([move.before], move.after, receipt);
  }

  /** `PROVISIONED_VERSIONS_SQL` over the directory. */
  private provisionedVersionsOf(vertical: string, serving: ServingPointer | null, ownerTenant: string | null): InstallsReconciled[] {
    return installsReconciledOf(this.directory.prepare(PROVISIONED_VERSIONS_SQL).all(...provisionedVersionsParams(vertical, serving, ownerTenant)) as Record<string, unknown>[]);
  }

  /** What one version of `slug` imports, from the registry; `not_found` for a version it does not know. */
  private versionImports(slug: string, versionId: string): ManifestImports {
    const manifest = this.manifestJsonOf(versionId, slug);
    if (manifest === undefined) throw substratError('not_found', `unknown version ${versionId} for app '${slug}'`);
    return importsOfManifestJson(manifest);
  }

  /** #2316: what one version of `slug` declares about connection landings; `not_found` for a version it does not know. */
  async versionConnectionLandings(slug: string, versionId: string): Promise<ManifestConnectionLandings> {
    const manifest = this.manifestJsonOf(versionId, slug);
    if (manifest === undefined) throw substratError('not_found', `unknown version ${versionId} for app '${slug}'`);
    return connectionLandingsOfManifestJson(manifest);
  }

  /** What one version of `slug` declares about vertical-defined connectors (vertical-connectors.md §6.4); `not_found` for a version it does not know. */
  async versionConnectors(slug: string, versionId: string): Promise<ManifestConnectors> {
    const manifest = this.manifestJsonOf(versionId, slug);
    if (manifest === undefined) throw substratError('not_found', `unknown version ${versionId} for app '${slug}'`);
    return connectorsOfManifestJson(manifest);
  }

  /** #1705 PR 3: the promote gate's question, over two stored versions (`exportBreaksOf`). */
  private exportBreaksBetween(
    actor: PlatformActorId,
    producer: string,
    outgoingId: string,
    incomingId: string,
  ): Promise<ExportBreak[]> {
    return exportBreaksOf({
      admin: this.admin,
      actor,
      producer,
      outgoing: exportsOfManifestJson(this.manifestJsonOf(outgoingId)),
      incoming: exportsOfManifestJson(this.manifestJsonOf(incomingId)),
      readImports: async (slug, versionId) => this.versionImports(slug, versionId),
    });
  }

  /**
   * The lifecycle gate the capability doors share (#1672): the scope must exist in this
   * tenant, the tenant must be active, the scope must be active — K-3's fail-closed pair
   * check, worded as the principal door words it, so a scope in another tenant reads the
   * same as one that does not exist. Migrations are applied as on every door.
   */
  private async openActiveScope(tenantId: TenantId, scopeId: ScopeId): Promise<ScopeRuntime> {
    const scope = this.directory
      .prepare('SELECT tenant_id, status FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { tenant_id: string; status: string } | undefined;
    if (!scope || scope.tenant_id !== tenantId) {
      // TYPED (#1714 review): K-3's pair check is the confinement the capability and peer
      // doors rest on, so its refusal carries a code rather than being one more untyped
      // throw a test could pass on by accident. `not_found`, in the same words either way:
      // a scope of another tenant reads exactly as one that does not exist.
      throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const tenant = this.directory
      .prepare('SELECT status FROM tenants WHERE tenant_id = ?')
      .get(tenantId) as { status: string } | undefined;
    if (!tenant || tenant.status !== 'active') {
      throw substratError('conflict', `tenant not active (status: ${tenant?.status ?? 'missing'}): ${tenantId}`, { reason: SCOPE_GATE_REASONS.notActive });
    }
    if (scope.status !== 'active') {
      throw substratError('conflict', `scope not active (status: ${scope.status}): ${scopeId}`, { reason: SCOPE_GATE_REASONS.notActive });
    }
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    return rt;
  }

  /** A caller's `peer_bindings` rows, as the kernel's name rule reads them (`peerBindingFor`). */
  private heldPeerBindings(tenantId: TenantId, callerScopeId: ScopeId): PeerBinding[] {
    const rows = this.directory.prepare(
      'SELECT vertical, target_scope_id, invalidated, contracts, people FROM peer_bindings WHERE tenant_id = ? AND caller_scope_id = ? ORDER BY vertical',
    ).all(tenantId, callerScopeId) as { vertical: string; target_scope_id: string; invalidated: number; contracts: string | null; people: number | null }[];
    return rows.map((r) => peerBindingOf(tenantId, callerScopeId, r.vertical, r));
  }

  /**
   * The tenant a peer name is read in (#2252): the directory's own slug for that tenant, the one
   * prefix a push pinned to it registers under. Never parsed out of the name being matched.
   */
  private peerTenant(tenantId: TenantId): PeerTenant {
    const row = this.directory.prepare('SELECT slug FROM tenants WHERE tenant_id = ?').get(tenantId) as
      | { slug: string }
      | undefined;
    return { id: tenantId, slug: row?.slug ?? null };
  }

  /**
   * Every scope of the tenant registered under a spelling of the peer name `vertical` in
   * `tenant` (`peerVerticalSpellings`), for the kernel's resolvers to choose among (#2252).
   */
  private peerCandidates(tenant: PeerTenant, vertical: string): VerticalInstanceCandidate[] {
    const rows = this.directory
      .prepare(
        `SELECT scope_id, tenant_id, vertical, status, kind, forked_from, parent_scope_id, scope_type, created_at FROM scopes
          WHERE tenant_id = ? AND vertical IN (SELECT value FROM json_each(?))`,
      )
      .all(tenant.id, JSON.stringify(peerVerticalSpellings(vertical, tenant.slug))) as {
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

  /** The directory's current hold, read again when background work is about to run. */
  private scopeWorkRefusal(tenantId: TenantId, scopeId: ScopeId, allowProvisioning = false): string | null {
    const row = this.directory
      .prepare(`SELECT s.status AS scope, t.status AS tenant
                  FROM scopes s JOIN tenants t ON t.tenant_id = s.tenant_id
                  WHERE s.scope_id = ? AND s.tenant_id = ?`)
      .get(scopeId, tenantId) as { scope: string; tenant: string } | undefined;
    if (!row) return `unknown scope for tenant: (${tenantId}, ${scopeId})`;
    // A connector can serve provisioning work; suspension still holds it.
    if (allowProvisioning && row.scope === 'provisioning' && row.tenant === 'active') return null;
    return lifecycleRefusal(row as Parameters<typeof lifecycleRefusal>[0], { tenantId, scopeId });
  }

  /**
   * The exchange (#1672) — a secret traded for a session, or for the principal a `become`
   * capability yields. One serialized scope task and one transaction, so the use it takes
   * and the `capability.exercised` event recording it commit together or not at all; the
   * event's consumers then dispatch as an invoke's would.
   */
  async exchangeCapability(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    options?: CapabilityExchangeOptions,
  ): Promise<CapabilityExchange | null> {
    return this.exchangeIn(tenantId, scopeId, (deps) =>
      exchangeCapabilitySecret(
        deps,
        secret,
        options?.mode,
        options?.mode === 'bind' ? principalId.parse(options.presenter) : undefined,
      ),
    );
  }

  /**
   * A member invite's link exchanged by its id (K-61 phase 3) — for the worker door, which found
   * the invite by the address the issuer verified and holds no secret. The kernel's
   * `exchangeBecomeLinkById`: a principal-minted plain `become` carrying `label` only, every other
   * judgement the secret's exchange makes, in the same scope task and transaction.
   */
  async exchangeBecomeLinkById(
    tenantId: TenantId, scopeId: ScopeId, capabilityId: CapabilityId, label: string,
  ): Promise<CapabilityExchange | null> {
    return this.exchangeIn(tenantId, scopeId, (deps) => exchangeBecomeLinkById(deps, capabilityId, label));
  }

  /** One exchange: one serialized scope task, one transaction, then the consumers its event wakes. */
  private async exchangeIn(
    tenantId: TenantId,
    scopeId: ScopeId,
    exchange: (deps: CapabilityExchangeDeps) => Promise<CapabilityExchange | null>,
  ): Promise<CapabilityExchange | null> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    return rt.actor.enqueue(async () => {
      // ONE instant for the whole exchange: the row's `last_used_at`, the session's times and
      // the event's `occurredAt` are one fact, and two clock reads could disagree about it.
      const now = this.clock();
      rt.db.exec('BEGIN IMMEDIATE');
      let outcome: CapabilityExchange | null;
      try {
        outcome = await exchange(
          {
            sql: spineSql(rt.db),
            now,
            // Stamped `{ capability }` by the ordinary emit path, under the exchange's own
            // pseudo-operation name — the actor is the capability, as on every event it
            // goes on to cause.
            emit: (capability, event) =>
              kernelEmit(this.operationContext(
                rt,
                { kind: 'capability', id: capability },
                undefined,
                undefined,
                undefined,
                CAPABILITY_EXCHANGE_OPERATION,
                [],
                now,
              ), event),
            holdings: this.holdingsAt(tenantId, scopeId),
            allowed: (principal, permission, entity) => allowedFor(this.checker, principal, { tenantId, scopeId })(permission, entity),
          },
        );
        rt.db.exec('COMMIT');
      } catch (err) {
        rt.db.exec('ROLLBACK');
        throw err;
      }
      if (outcome) {
        await this.dispatch(rt, null);
        await this.dispatchExecutors(rt, null);
        // K-74: what the exchange's commit and its consumers emitted (never throws).
        await this.handOffCommitted(rt);
      }
      return outcome;
    });
  }

  /**
   * The capability door (#1672) — mirror of the connection and system doors. The token is
   * shape-checked and hashed HERE, and only its hash travels on: `buildStub` re-resolves it
   * to its capability on every invoke, so a revoke or an expiry refuses the very next call
   * on a stub minted before it.
   */
  async getCapabilityScope(
    sessionToken: string,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: ScopeStubOptions,
  ): Promise<ScopeStub> {
    if (!plausibleSessionToken(sessionToken)) {
      throw substratError('unauthenticated', 'not a capability session token');
    }
    const rt = await this.openActiveScope(tenantId, scopeId);
    const hash = await capabilityTokenHash(sessionToken);
    return this.buildStub(tenantId, scopeId, rt, { kind: 'capability-session', hash }, options);
  }

  /**
   * The capability's attachment door (#1686) — `getCapabilityScope`'s gate, then the
   * attachment surface with the session's hash as its authority. `buildAttachments`
   * re-resolves that hash on every call, reads are the checker's as `{ capability }`, and
   * writes are refused.
   */
  async getCapabilityAttachments(
    sessionToken: string,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ScopeAttachments> {
    if (!plausibleSessionToken(sessionToken)) {
      throw substratError('unauthenticated', 'not a capability session token');
    }
    const rt = await this.openActiveScope(tenantId, scopeId);
    const hash = await capabilityTokenHash(sessionToken);
    const scopeRow = this.directory
      .prepare('SELECT vertical FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { vertical: string | null } | undefined;
    const store = this.attachmentStore(tenantId, scopeRow?.vertical ?? null);
    return this.buildAttachments(rt, { kind: 'capability-session', hash }, store);
  }

  /**
   * Every registered module's `peers`, as one declaration per peer vertical (#1706). Built once
   * per registered module set and dropped by `registerModule` (#2263): the checker reads it on
   * every check, so it must be a lookup, never a rebuild.
   */
  private peerDeclarations(): PeerDeclarations {
    return (this.peerUnion ??= collectPeers(this.modules.values()));
  }
  private peerUnion: PeerDeclarations | undefined;
  /** App contracts step 5: every registered module's `offers`, one per contract — `peerDeclarations`' twin. */
  private offerDeclarations(): OfferDeclarations {
    return (this.offerUnion ??= collectOffers(this.modules.values()));
  }
  private offerUnion: OfferDeclarations | undefined;
  /** #3488: the registered manifests' sender declarations by type, which every handoff reads. */
  private senders: SenderDeliveryIndex = new Map();
  private readonly senderManifests: ModuleManifest[] = [];

  /**
   * D-94: answer one operation of a contract the PLATFORM calls (`PLATFORM_CALLED_CONTRACTS`), as the
   * system principal of the module that offers it, through the system door (`openSystemScope`): the
   * module registered, the scope this tenant's and live. Authority is the module's own grants, the
   * keys its offer seated (`platformCalledOfferKeysOf`); the operation still checks them. A contract
   * or operation no registered module offers is refused as a conflict, and nothing runs. The pure
   * host's twin of the Durable-Object host's method of the same name.
   */
  async answerPlatformContractLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
    contract: string,
    operation: string,
    input?: unknown,
    options?: InvokeOptions,
  ): Promise<unknown> {
    const offerer = platformCalledOffererOf(this.modules.values(), contract, operation);
    if (offerer === null) {
      throw substratError('conflict', `no module of this deployment offers ${operation} for ${contract}`);
    }
    return (await this.openSystemScope(offerer as ModuleId, tenantId, scopeId, false)).invoke(operation, input, options);
  }

  /**
   * The peer door (#1706) — mirror of the connection, system and capability doors. The caller is
   * the local broker's word (the platform's, on the pure host); the pair and lifecycle gate run
   * here, and `admitPeer` runs inside the scope's actor task on every invoke (`buildStub`).
   */
  async getVerticalScope(
    caller: VerticalCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: ScopeStubOptions,
  ): Promise<ScopeStub> {
    // #2252: the caller as this vertical's `peers` names it, as on the hosted door.
    const parsed = peerCallerAt(this.peerDeclarations(), verticalCaller.parse(caller));
    const rt = await this.openActiveScope(tenantId, scopeId);
    return this.buildStub(tenantId, scopeId, rt, { kind: 'vertical-peer', caller: parsed }, options);
  }

  /**
   * Does peer `vertical` hold each key at this scope's node right now (#1706) — the checker's own
   * `covers`, inside the scope's actor task so no invoke's open transaction is read half-done.
   * The subject's `scope` is the target scope only to satisfy the type: `covers` records nothing,
   * and the tuple ref it walks is the slug alone.
   */
  async peerCovers(
    tenantId: TenantId,
    scopeId: ScopeId,
    vertical: string,
    permissions: readonly PermissionKey[],
  ): Promise<PeerCoverage[]> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const subject: CheckSubject = { kind: 'vertical', id: verticalSlugOf.parse(vertical), scope: scopeId };
    const coverage = await rt.actor.enqueue(() =>
      this.checker.covers(subject, [...permissions], { tenantId, scopeId }),
    );
    const missing = new Set<string>(coverage.covered ? [] : coverage.missing);
    return permissions.map((permission) => ({ permission, held: !missing.has(permission) }));
  }

  /**
   * `ctx.canAssign`'s bound for a principal the host names (#1931) — the same resolution, inside
   * the scope's actor task so no invoke's open transaction is read half-done.
   */
  async canAssign(tenantId: TenantId, scopeId: ScopeId, principal: PrincipalId, roleKey: string): Promise<Coverage> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const subject = asPrincipal(principalId.parse(principal));
    return rt.actor.enqueue(() => {
      // #2993 part 3: a role of another scope type does not exist here.
      this.refuseRoleOutsideType(scopeId, roleKey);
      // #2430: the answer a person's door would give — a role carrying a reserved key is refused.
      this.refuseReservedRole(tenantId, roleKey, 'person');
      return this.assignmentBound(subject, tenantId, scopeId, roleKey);
    });
  }

  async assignScopeRoleBounded(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    assignee: PrincipalId,
    roleKey: string,
  ): Promise<Coverage> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const subject = asPrincipal(principalId.parse(caller));
    const target = principalId.parse(assignee);
    return rt.actor.turn(async () => {
      this.refuseRoleOutsideType(scopeId, roleKey); // #2993 part 3
      // #2430: read in the same serialized task as the bound and the grant.
      this.refuseReservedRole(tenantId, roleKey, 'person');
      const bound = await this.assignmentBound(subject, tenantId, scopeId, roleKey);
      if (bound.covered) applyScopeRoleChange(switchSqlOf(rt.db), scopeId, target, { revoke: [], grant: roleKey }, this.clock());
      return bound;
    });
  }

  async listScopeRoleHolders(tenantId: TenantId, scopeId: ScopeId, principal?: PrincipalId): Promise<ScopeRoleHolder[]> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const who = principal === undefined ? undefined : principalId.parse(principal);
    return rt.actor.enqueue(() => scopeRoleHolders(switchSqlOf(rt.db), scopeId, this.clock(), who));
  }

  async changeScopeRoleBounded(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    principal: PrincipalId,
    from: string,
    to: string,
  ): Promise<Coverage> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const target = principalId.parse(principal);
    const answer = await rt.actor.turn(() => {
      // #2430: the role moved TO is conferred by a person; the one moved from is only taken back.
      // Read in the same serialized task as the bound and the write.
      this.refuseRoleOutsideType(scopeId, to); // #2993 part 3
      this.refuseReservedRole(tenantId, to, 'person');
      return changeScopeRole(switchSqlOf(rt.db), scopeId, target, from, to, this.clock(), this.roleBound(caller, tenantId, scopeId), (run) => rt.db.transaction(run)());
    });
    if (answer === 'not-held') throw substratError('conflict', `${target} does not hold '${from}' at this scope`);
    if (answer === 'unknown-to') throw unknownRoleError(to);
    return answer;
  }

  async revokeScopeRolesBounded(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    principal: PrincipalId,
  ): Promise<{ coverage: Coverage; revoked: string[] }> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    return rt.actor.turn(() =>
      revokeScopeRoles(
        switchSqlOf(rt.db), scopeId, principalId.parse(principal), this.clock(), this.roleBound(caller, tenantId, scopeId),
        (run) => rt.db.transaction(run)(),
      ),
    );
  }

  /**
   * A principal's `become` mint (#1686) — a member invite's link. The kernel's `becomeMintCheck`
   * and the write in ONE scope turn and one transaction, so nothing the target or the caller
   * holds can move between the check and the mint; a refusal writes nothing. The mint is on the
   * spine as `capability.become-minted`, the caller its actor.
   */
  async mintBecomeCapabilityBounded(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    input: PrincipalBecomeCapabilityInput,
  ): Promise<BoundedBecomeMint> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const minter = principalId.parse(caller);
    const parsed = principalBecomeCapabilityInput.parse(input);
    const outcome = await rt.actor.turn(async (): Promise<BoundedBecomeMint> => {
      const checked = await becomeMintCheck({ sql: spineSql(rt.db), checker: this.checker }, minter, parsed.principal, { tenantId, scopeId }, parsed.bind);
      if (!checked.ok) return checked;
      const now = this.clock();
      rt.db.exec('BEGIN IMMEDIATE');
      try {
        const minted = await mintBecomeCapabilityAsPrincipal(
          {
            sql: spineSql(rt.db),
            now,
            emit: (event) =>
              kernelEmit(this.operationContext(
                rt, asPrincipal(minter), undefined, undefined, undefined, CAPABILITY_BECOME_MINT_OPERATION, [], now,
              ), event),
          },
          minter,
          parsed,
          checked.targetDigest,
        );
        rt.db.exec('COMMIT');
        return { ok: true, minted };
      } catch (err) {
        rt.db.exec('ROLLBACK');
        throw err;
      }
    });
    if (outcome.ok) {
      await this.dispatch(rt, null);
      await this.dispatchExecutors(rt, null);
    }
    return outcome;
  }

  /**
   * A principal's `bind` link mint (#2817) — binding an existing member to a record. The kernel's
   * `bindLinkMintCheck` and the write in ONE scope turn and one transaction; a refusal writes
   * nothing. On the spine as `capability.bind-minted` on the record, the caller its actor.
   */
  async mintBindLinkBounded(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    input: PrincipalBindLinkInput,
  ): Promise<BoundedBindLinkMint> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const minter = principalId.parse(caller);
    const parsed = principalBindLinkInput.parse(input);
    const outcome = await rt.actor.turn(async (): Promise<BoundedBindLinkMint> => {
      const checked = await bindLinkMintCheck({ sql: spineSql(rt.db), checker: this.checker }, minter, parsed.principal, { tenantId, scopeId }, parsed.entity);
      if (!checked.ok) return checked;
      const now = this.clock();
      rt.db.exec('BEGIN IMMEDIATE');
      try {
        const minted = await mintBindLinkAsPrincipal(
          {
            sql: spineSql(rt.db),
            now,
            emit: (event) =>
              kernelEmit(this.operationContext(
                rt, asPrincipal(minter), undefined, undefined, undefined, CAPABILITY_BIND_MINT_OPERATION, [], now,
              ), event),
          },
          minter,
          parsed,
        );
        rt.db.exec('COMMIT');
        return { ok: true, minted };
      } catch (err) {
        rt.db.exec('ROLLBACK');
        throw err;
      }
    });
    if (outcome.ok) {
      await this.dispatch(rt, null);
      await this.dispatchExecutors(rt, null);
    }
    return outcome;
  }

  /**
   * Revoke a `become` capability a principal minted (#1686) — withdrawing a member invite's
   * link, recorded with `by` as the revoker. `revoked` is false for anything else: a platform-minted
   * or an `act` capability is not this verb's. The kernel bounds `by` in the same turn: the link's
   * minter, or someone holding everything its principal holds now.
   */
  async revokeBecomeCapability(
    tenantId: TenantId,
    scopeId: ScopeId,
    capabilityId: CapabilityId,
    by: PrincipalId,
  ): Promise<BoundedBecomeRevoke> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    return rt.actor.turn(() =>
      revokeBecomeCapabilityAsPrincipal(
        { sql: spineSql(rt.db), checker: this.checker, node: { tenantId, scopeId }, now: this.clock() },
        capabilityId,
        principalId.parse(by),
      ),
    );
  }

  /**
   * Where each named `become` link stands (#1686) — what a pending-invite list shows, so a link the
   * kernel revoked or that expired is never shown as open. A read in the scope's task.
   */
  async becomeLinkStates(tenantId: TenantId, scopeId: ScopeId, ids: readonly CapabilityId[]): Promise<BecomeLinkState[]> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    return rt.actor.enqueue(() => readBecomeLinkStates(spineSql(rt.db), ids, this.clock(), this.holdingsAt(tenantId, scopeId)));
  }

  /**
   * Unbind a binding shape's record (#1686) — its column cleared, and the shape its person held
   * there through it taken back — as `caller`, who must hold the binding's key on the record. The
   * kernel's bound and the write in ONE scope turn and one transaction; a refusal writes nothing.
   * On the spine as `entity.holder-unbound`, the caller its actor.
   */
  async unbindEntityHolderBounded(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    entity: EntityRef,
  ): Promise<BoundedUnbind> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const by = principalId.parse(caller);
    const outcome = await rt.actor.turn(async (): Promise<BoundedUnbind> => {
      const now = this.clock();
      rt.db.exec('BEGIN IMMEDIATE');
      try {
        const answer = await unbindEntityHolderBounded(
          {
            sql: spineSql(rt.db),
            now,
            caller: by,
            allowed: allowedFor(this.checker, by, { tenantId, scopeId }),
            emit: (event) =>
              kernelEmit(this.operationContext(rt, asPrincipal(by), undefined, undefined, undefined, ENTITY_UNBIND_OPERATION, [], now), event),
          },
          entity,
        );
        rt.db.exec('COMMIT');
        return answer;
      } catch (err) {
        rt.db.exec('ROLLBACK');
        throw err;
      }
    });
    if (outcome.ok && outcome.unbound.length > 0) {
      await this.dispatch(rt, null);
      await this.dispatchExecutors(rt, null);
    }
    return outcome;
  }

  /** What a principal holds at this scope, for a `become` exchange (#1686); absent with a checker that cannot say. */
  private holdingsAt(tenantId: TenantId, scopeId: ScopeId): ((principal: PrincipalId) => Promise<Holdings>) | undefined {
    const checker = this.checker;
    return checker.holdings ? (principal) => checker.holdings!(asPrincipal(principal), { tenantId, scopeId }) : undefined;
  }

  /**
   * #2430: refuse conferring `roleKey` through `door` when the tenant's role carries a key a module
   * registered here reserves (`reservedRoleRefusal`). A role the tenant does not define is left to
   * the door's own answer for it.
   */
  private refuseReservedRole(tenantId: TenantId, roleKey: string, door: 'person' | 'platform'): void {
    const role = this.roles.get(`${tenantId}/${roleKey}`);
    const refusal = role ? reservedRoleRefusal(role, this.reservedKeys, door) : null;
    if (refusal) throw substratError('forbidden', refusal);
  }

  /**
   * #2993 part 3: refuse seating `roleKey` at a scope whose type does not hold it
   * (`scopeTypeRoleRefusal`). Nothing is refused on a host with no declared types, or for a role no
   * type names.
   */
  private refuseRoleOutsideType(scopeId: ScopeId, roleKey: string): void {
    const refusal = scopeTypeRoleRefusal(this.scopeTypePlan, this.scopeTypeOf(scopeId), roleKey);
    if (refusal) throw substratError('forbidden', refusal);
  }

  /**
   * #2993: whether `roleKey` exists on `scopeId`'s type — the question `refuseRoleOutsideType` answers
   * with a throw. A caller seating a list of roles (a vertical's service accounts) seats only these.
   */
  async scopeTypeHasRole(scopeId: ScopeId, roleKey: string): Promise<boolean> {
    return scopeTypeRoleRefusal(this.scopeTypePlan, this.scopeTypeOf(scopeId), roleKey) === null;
  }

  /**
   * #2447: refuse defining `role` for `tenantId` (`reservedRoleDefinitionRefusal`): against the keys
   * the modules registered or listed here reserve and declare, and the tenant's other roles.
   */
  private refuseReservedDefinition(tenantId: TenantId, role: RoleDefinition): void {
    const prefix = `${tenantId}/`;
    const tenantRoles = [...this.roles].filter(([k]) => k.startsWith(prefix)).map(([, r]) => r);
    const stored = this.roles.get(`${tenantId}/${role.key}`);
    // The seats are read only for the one case they decide: a system-held definition of a key with no
    // system-held definition stored (none at all included: a seat can outlive its role's row).
    const seated = stored?.holder !== 'system' && role.holder === 'system' && this.roleSeated(tenantId, role.key);
    const refusal = reservedRoleDefinitionRefusal(role, { reserved: this.reservedKeys, declared: this.declaredKeys }, tenantRoles, seated);
    if (refusal) throw substratError('forbidden', refusal);
  }

  /**
   * #2555: refuse loading `dump` into a scope of `tenantId` (`dumpRoleRefusal`): the tenant's roles
   * as this host stores them now, against the dump's role rows and seats, with the keys the modules
   * registered or listed here reserve and declare. Synchronous, so a caller inside the load's
   * transaction judges the roles stored at that moment.
   */
  private refuseDumpRoles(tenantId: TenantId, dump: Pick<ScopeDumpInput, 'tenantId' | 'tables'>): void {
    const prefix = `${tenantId}/`;
    const roles = [...this.roles].filter(([k]) => k.startsWith(prefix)).map(([, r]) => r);
    const refusal = dumpRoleRefusal(roles, { reserved: this.reservedKeys, declared: this.declaredKeys }, dump, this.clock());
    if (refusal) throw substratError('forbidden', refusal);
  }

  /**
   * #2447: does anyone but a system principal hold a live seat in `roleKey` in this tenant — a
   * tenant-level assignment, or a scope-level one in any of its scopes not reaped
   * (`SEAT_HOLDING_SCOPE_STATUSES`: an archived scope's seats come back on unarchive, one archived
   * straight from provisioning included)? A scope with no store on disk holds none and is not opened.
   */
  private roleSeated(tenantId: TenantId, roleKey: string): boolean {
    const now = this.clock();
    const holds = (rows: unknown[]) => (rows as { role_key: string }[]).some((r) => r.role_key === roleKey);
    if (holds(this.directory.prepare(TENANT_SEATED_ROLES_SQL).all(tenantId, now))) return true;
    const scopes = this.directory
      .prepare(`SELECT scope_id FROM scopes WHERE tenant_id = ? AND status IN (${SEAT_HOLDING_SCOPE_STATUSES.map(() => '?').join(', ')})`)
      .all(tenantId, ...SEAT_HOLDING_SCOPE_STATUSES) as { scope_id: string }[];
    return scopes.some((s) => {
      // Read without creating storage: a scope whose store is neither open nor on disk never held a
      // seat (a scope archived straight from provisioning may be one), and opening it would create it.
      const id = s.scope_id as ScopeId;
      if (!this.scopes.has(`${tenantId}/${id}`) && !existsSync(join(this.dir, `${tenantId}__${id}.sqlite`))) return false;
      return holds(this.runtime(tenantId, id).db.prepare(SCOPE_SEATED_ROLES_SQL).all(now));
    });
  }

  /**
   * #2446: the roles this host stores for `tenantId` and the role keys anyone but a system principal
   * holds a live seat in at `scopeId` (`SCOPE_SEATED_ROLES_SQL`): the Cloudflare host's
   * `roleStateLocal`, the state a CP-less reconcile judges a role set against and a promote judges the
   * incoming version's set with. It is deliberately narrower than this host's own `defineRole`
   * judgement (`roleSeated`), which also counts tenant-level seats and every other scope's: a
   * reconcile defines a scope's role set and reads that scope's seats only, and this answers what it
   * reads (`roleStateContractSuite` pins the two adapters to the same answer, a tenant-level seat
   * and another scope's seat excluded). Read-only: a scope with no store on disk holds no seat and is
   * not opened, so the read creates nothing.
   */
  async roleStateLocal(tenantId: TenantId, scopeId: ScopeId): Promise<RoleState> {
    const prefix = `${tenantId}/`;
    const roles = [...this.roles]
      .filter(([k]) => k.startsWith(prefix))
      .map(([, r]) => ({ key: r.key, permissions: [...r.permissions], ...(r.holder ? { holder: r.holder } : {}) }));
    const stored = this.scopes.has(`${tenantId}/${scopeId}`) || existsSync(join(this.dir, `${tenantId}__${scopeId}.sqlite`));
    const seated = stored
      ? [...new Set((this.runtime(tenantId, scopeId).db.prepare(SCOPE_SEATED_ROLES_SQL).all(this.clock()) as { role_key: string }[]).map((r) => r.role_key))]
      : [];
    return { roles, seated };
  }

  /**
   * B5 (owner decision 2026-12-08): the Cloudflare host's `storeProofConfirmLocal`, asked by scope id
   * alone: whether a store call's proof is one the scope's door spent for `binding` and `operation`,
   * inside its minute, confirmed once (`confirmStoreProof`), on the scope's own queue. A scope this
   * host does not hold (unknown, reaped, or with no storage) has no proof to confirm, and is refused
   * the same way, without its storage being created.
   */
  async storeProofConfirmLocal(scopeId: ScopeId, input: { proof: string; binding: string; operation: string }): Promise<void> {
    // Held as `heldReadDb` holds a scope: a reaped scope's tombstone, or a row with no storage, is
    // refused before `runtime()`, which would recreate its file.
    const row = this.directory.prepare('SELECT tenant_id, status FROM scopes WHERE scope_id = ?').get(scopeId) as
      | { tenant_id: string; status: string }
      | undefined;
    const held =
      row !== undefined &&
      row.status !== 'reaped' &&
      (this.scopes.has(`${row.tenant_id}/${scopeId}`) || existsSync(join(this.dir, `${row.tenant_id}__${scopeId}.sqlite`)));
    if (!row || !held) {
      throw substratError('forbidden', 'store call refused: it carries no live proof an operation minted for this store operation', {
        reason: STORE_PROOF_REFUSED,
      });
    }
    const rt = this.runtime(row.tenant_id as TenantId, scopeId);
    await rt.actor.enqueue(() => confirmStoreProof({ sql: spineSql(rt.db), now: this.clock() }, input.proof, input));
  }

  /**
   * The scope database's size in bytes, asked by scope id alone (#2541): the Cloudflare host's
   * `databaseSizeLocal`, which a vertical's `/internal/database-size` calls. Counts as
   * `scopeDatabaseSize` does. A scope this host does not hold is refused before any store is opened.
   */
  async databaseSizeLocal(scopeId: ScopeId): Promise<number> {
    return databaseBytesOf(this.heldReadDb(scopeId));
  }

  /** What the scope's attachment rows sum to (#2501), asked by scope id alone: refused as the size is (#2541). */
  async attachmentSizeLocal(scopeId: ScopeId): Promise<number> {
    return attachmentBytesOf(this.heldReadDb(scopeId));
  }

  // -- the introspection reads a vertical's `/internal/*` routes make by scope id alone (#2544) --------
  // The Cloudflare host's `*Local` verbs, refused from the directory before any store is opened
  // (`heldReadDb`), so a scope this host does not hold is `conflict`, never an empty answer and never
  // a store file created for it. No audit row, as there: the control plane that called is the auditor.

  async facetEventsLocal(scopeId: ScopeId, input: EventFacetInput): Promise<EventFacetResult> {
    return facetEvents({ sql: scopedSql(this.heldReadDb(scopeId)) }, input);
  }

  async eventEffectsLocal(scopeId: ScopeId, input: EventEffectsInput): Promise<EffectsTree> {
    return walkEventEffects({ sql: scopedSql(this.heldReadDb(scopeId)) }, input.eventId, input.maxNodes);
  }

  async invocationEventsLocal(scopeId: ScopeId, input: InvocationEventsInput): Promise<InvocationEvents> {
    return readInvocation({ sql: scopedSql(this.heldReadDb(scopeId)) }, input.invocationId, input.limit);
  }

  async deadLettersLocal(scopeId: ScopeId, input: DeadLettersInput): Promise<Page<DeadLetter>> {
    return readDeadLetters({ sql: scopedSql(this.heldReadDb(scopeId)) }, { limit: input.limit, cursor: input.cursor });
  }

  async lifecycleFlowLocal(scopeId: ScopeId, input: LifecycleFlowInput): Promise<LifecycleFlowResult> {
    return readLifecycleFlow({ sql: scopedSql(this.heldReadDb(scopeId)) }, input);
  }

  async operationSeriesLocal(scopeId: ScopeId, input: OperationSeriesInput): Promise<OperationSeriesResult> {
    return readOperationSeries({ sql: scopedSql(this.heldReadDb(scopeId)) }, input);
  }

  async eventCauseLocal(scopeId: ScopeId, input: EventCauseInput): Promise<CauseChain> {
    return walkEventCause({ sql: scopedSql(this.heldReadDb(scopeId)) }, input.eventId, input.maxDepth);
  }

  async entityHistoryLocal(scopeId: ScopeId, input: EntityHistoryInput): Promise<Page<HistoryEntry>> {
    return readHistory(
      { sql: scopedSql(this.heldReadDb(scopeId)) },
      { entityType: input.entityType, entityId: input.entityId },
      { limit: input.limit, cursor: input.cursor },
    );
  }

  async appliedMigrationsLocal(scopeId: ScopeId): Promise<AppliedMigration[]> {
    return appliedMigrationsOf(this.heldReadDb(scopeId));
  }

  /** No PITR on plain SQLite: an empty list for a held scope, as `scopeMigrationBookmarks` answers. */
  async migrationBookmarksLocal(scopeId: ScopeId): Promise<{ bookmark: string; takenAt: string; pending: string[] }[]> {
    this.heldReadDb(scopeId);
    return [];
  }

  async introspectScopeTables(scopeId: ScopeId): Promise<ScopeTable[]> {
    return scopeTablesOf(this.heldReadDb(scopeId));
  }

  /** The Data view's table page (#2563): refused `conflict` with the shared sentence for a scope this host does not hold. */
  async introspectScopeTable(scopeId: ScopeId, input: ReadScopeTableInput): Promise<ScopeTablePage> {
    return scopeTablePageOf(this.heldReadDb(scopeId), input);
  }

  /**
   * The carry's read of a wiped copy's tombstone (#2563). Plain SQLite has no carry and no wipe, so
   * a store it does not hold is one it does not have: this reads what `introspectScopeTable` reads.
   */
  async readTombstoneTable(scopeId: ScopeId, input: ReadScopeTableInput): Promise<ScopeTablePage> {
    return scopeTablePageOf(this.heldReadDb(scopeId), input);
  }

  /** The SQL console's CP-less path (#219), guarded as the table page is (#2563). */
  async introspectScopeQuery(scopeId: ScopeId, input: QueryScopeInput): Promise<ScopeQueryResult> {
    return scopeQueryOf(this.heldReadDb(scopeId), input).result;
  }

  async undrainedEventsLocal(scopeId: ScopeId, limit: number, offset?: number): Promise<UndrainedEvents> {
    return undrainedEventsFrom(this.heldReadDb(scopeId), Math.max(limit, 1), offset);
  }

  async redrainCountLocal(scopeId: ScopeId, drainedBefore: string): Promise<number> {
    return redrainCountOf(this.heldReadDb(scopeId), drainedBefore);
  }

  /**
   * RFC wire-signing §4: spend a signed call's nonce in this scope's own store, the hosted
   * object's `claimWireNonce` here: `true` once, `false` for a nonce already spent or a claim after
   * `until`, and a throw when the store is at its cap (after its purge committed). Judged against
   * this host's clock. No provisioned check, as on the hosted object: the call that provisions a
   * scope spends its nonce there too.
   */
  async claimWireNonceLocal(tenantId: TenantId, scopeId: ScopeId, nonce: string, until: number): Promise<boolean> {
    const rt = this.runtime(tenantId, scopeId);
    const answer = await rt.actor.enqueue(() =>
      rt.db.transaction(() => claimWireNonceIn(switchSqlOf(rt.db), nonce, until, Math.floor(Date.parse(this.clock()) / 1000)))(),
    );
    if (answer === 'full') throw substratError('unavailable', WIRE_NONCE_FULL);
    return answer;
  }

  /**
   * The read connection of a scope this host holds, for a read that names only the scope id (#2541),
   * with the directory read ONCE. Refused `conflict` before anything is opened: no row, a reaped one
   * (a tombstone whose store is gone), or a scope with no store open or on disk (archived straight
   * from provisioning, as the Cloudflare host's object holding nothing is), since `runtime()` would
   * create the store those leave absent.
   */
  private heldReadDb(scopeId: ScopeId): Database.Database {
    const row = this.directory.prepare('SELECT tenant_id, status FROM scopes WHERE scope_id = ?').get(scopeId) as
      | { tenant_id: string; status: string }
      | undefined;
    const stored = row !== undefined && (this.scopes.has(`${row.tenant_id}/${scopeId}`) || existsSync(join(this.dir, `${row.tenant_id}__${scopeId}.sqlite`)));
    if (!row || row.status === 'reaped' || !stored) throw substratError('conflict', scopeNotHeldRefusal(scopeId));
    return this.readDb(this.runtime(row.tenant_id as TenantId, scopeId));
  }

  /** #2430: refuse a raw grant of a key a module registered here reserves (`reservedGrantRefusal`). */
  private refuseReservedGrant(permissions: readonly string[]): void {
    const refusal = reservedGrantRefusal(permissions, this.reservedKeys);
    if (refusal) throw substratError('forbidden', refusal);
  }

  /** The caller's bound per role at the scope, `null` for a role this tenant does not define (#1150). */
  private roleBound(caller: PrincipalId, tenantId: TenantId, scopeId: ScopeId): RoleBound {
    const subject = asPrincipal(principalId.parse(caller));
    return async (roleKey) =>
      this.roles.has(`${tenantId}/${roleKey}`) ? this.assignmentBound(subject, tenantId, scopeId, roleKey) : null;
  }

  /**
   * §5.1's assignment bound, resolved against the SAME role table the checker expands
   * — not a vertical's compile-time `ROLES` array. A tenant's projected role is what
   * assignment would actually confer, and that is what has to be bounded. The one
   * resolution both `ctx.canAssign` and the host's `canAssign` answer from.
   */
  private async assignmentBound(
    subject: CheckSubject,
    tenantId: TenantId,
    /** Null for the tenant node — the executor's `level: 'tenant'` (#1184). */
    scopeId: ScopeId | null,
    roleKey: string,
    /** #3161: a delegated call's ceiling — a role carrying a key above it is not covered. */
    ceiling?: ReadonlySet<string>,
  ): Promise<Coverage> {
    const role = this.roles.get(`${tenantId}/${roleKey}`);
    if (!role) {
      throw unknownRoleError(roleKey);
    }
    return capCoverage(await this.checker.covers(subject, role.permissions, { tenantId, scopeId }), role.permissions, ceiling);
  }

  /**
   * #1705: what this deployment imports — the sweep's reason to call no scope when it is empty —
   * with each edge's declared receiver policy (K-74), which the local relay router answers with.
   */
  registeredImports(): ReturnType<CrossVerticalRegistry['consumes']> {
    return this.crossVertical.consumes();
  }

  /** #1705: the event types this deployment exports to other verticals, which the local relay mesh relays (K-74). */
  registeredExportTypes(): readonly string[] {
    return this.crossVertical.exportTypes();
  }

  registeredSchedules(): ScheduleRegistration[] {
    const out: ScheduleRegistration[] = [];
    for (const mod of this.modules.values()) {
      if (mod.schedules.length > 0) {
        out.push({ moduleId: mod.id as ModuleId, schedules: mod.schedules });
      }
    }
    return out;
  }

  registeredFreshness(): FreshnessRegistration[] {
    const out: FreshnessRegistration[] = [];
    for (const mod of this.modules.values()) {
      if (mod.freshness.length > 0) {
        out.push({ moduleId: mod.id as ModuleId, freshness: mod.freshness });
      }
    }
    return out;
  }

  /**
   * The freshness evaluator (#1232): judge each declared expectation against this
   * scope's own outbox, and return only what should be RECORDED — a verdict that
   * changed since the last recorded one, or one whose hourly heartbeat lapsed.
   * State rides `_substrat_schedule_state` under a `freshness:<eventType>` key
   * (operation names are `module/verb`, event types `ns.verb` — the prefix cannot
   * collide), reusing its columns as (last recorded at, last recorded outcome).
   * Aggregates across EVERY registered module, not just the asking one: two
   * modules declaring one type share a single gating-state key and a single
   * dedupe unit, so per-module evaluation would have them fighting over both —
   * flip-flopping state, and colliding rows the dedupe index silently eats.
   * Duplicates collapse to the TIGHTEST window; the caller invokes this once
   * per scope, with any registered module's id as the entry ticket.
   *
   * Deliberately NOT gated on the system grant — see the interface doc.
   */
  async checkFreshness(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<FreshnessReport> {
    const report: FreshnessReport = { checks: [] };
    if (!this.modules.has(moduleId)) return report;
    if (this.scopeWorkRefusal(tenantId, scopeId)) return report;

    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    // The gating-state table is KERNEL_DDL's since #1288 — `runtime()` above ran it,
    // so a freshness-only module on a scope no schedule ever swept finds the table
    // there rather than creating it here. The rows written below are the evaluator's,
    // `kind = 'freshness'`, keyed `freshness:<eventType>`: for those `last_run_at` /
    // `last_status` are the last RECORDED at and verdict — nothing ran.

    // Collapse duplicate event types to the tightest window, ACROSS modules.
    const windows = new Map<string, number>();
    for (const m of this.modulesOf(scopeId)) {
      for (const f of m.freshness) {
        const prev = windows.get(f.eventType);
        if (prev === undefined || f.within.hours < prev) windows.set(f.eventType, f.within.hours);
      }
    }
    if (windows.size === 0) return report;
    // The WHOLE evaluation is one turn on the scope actor (#1678 review): the outbox probe,
    // the previous verdict and the write that records the new one. Read outside the turn, the
    // probe saw a suspended operation's UNCOMMITTED event on this shared connection, then
    // waited here and persisted an `ok` for an event its rollback was about to remove.
    await rt.actor.turn(() => {
      const types = [...windows.keys()];
      const observed = new Map<string, string>();
      for (const row of rt.db
        .prepare(
          `SELECT type, MAX(occurred_at) AS at FROM _substrat_outbox
            WHERE type IN (SELECT value FROM json_each(?)) GROUP BY type`,
        )
        // One JSON array, the shape the DO twin needs for its 100-parameter limit (#1776).
        .all(JSON.stringify(types)) as { type: string; at: string | null }[]) {
        if (row.at !== null) observed.set(row.type, row.at);
      }

      const nowIso = this.clock();
      const now = Date.parse(nowIso);
      for (const [eventType, withinHours] of windows) {
        const observedAt = observed.get(eventType) ?? null;
        const outcome: FreshnessReport['checks'][number]['outcome'] =
          observedAt === null
            ? 'skipped' // never observed — the never-run analogue, not a failure
            : now - Date.parse(observedAt) <= withinHours * 3_600_000
              ? 'ok'
              : 'failed';
        const stateKey = `freshness:${eventType}`;
        // #1288: the evaluator's own row, named by kind. Before the column, a module
        // declaring a schedule called `freshness:<this type>` shared it — and the
        // verdict read back here was whichever of the two wrote last.
        const state = rt.db
          .prepare(
            `SELECT last_run_at, last_status FROM _substrat_schedule_state
              WHERE kind = 'freshness' AND schedule_op = ?`,
          )
          .get(stateKey) as { last_run_at: string | null; last_status: string | null } | undefined;
        const changed = state?.last_status !== outcome;
        const heartbeatDue =
          !state?.last_run_at ||
          now - Date.parse(state.last_run_at) > FRESHNESS_HEARTBEAT_MINUTES * 60_000;
        if (!changed && !heartbeatDue) continue;
        rt.db
          .prepare(
            `INSERT INTO _substrat_schedule_state (kind, schedule_op, last_run_at, last_status)
               VALUES ('freshness', ?, ?, ?)
             ON CONFLICT(kind, schedule_op) DO UPDATE SET last_run_at = excluded.last_run_at,
                                                          last_status = excluded.last_status`,
          )
          .run(stateKey, nowIso, outcome);
        report.checks.push({ eventType, outcome, observedAt, withinHours });
      }
    });
    return report;
  }


  async runDueSchedules(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
    /** #2517: what the sweep tick's earlier calls did to this scope (`ScopeHost.runDueSchedules`). */
    tick?: ScheduleTick,
  ): Promise<ScheduleRunReport> {
    const report: ScheduleRunReport = { fired: 0, skipped: 0, failed: 0, errors: [], runs: [] };
    const mod = this.modules.get(moduleId);
    if (!mod || mod.schedules.length === 0) return report;
    // #2993: a scope whose type does not run the module has nothing of it due.
    if (!this.runsOn(scopeId, moduleId)) return report;

    // The scope must be a live scope of this host. A non-active or missing scope is
    // not this driver's problem to raise — it simply has nothing due (the sweep
    // already enumerated `active` scopes; this guards a race where one archived
    // between enumeration and here).
    if (this.scopeWorkRefusal(tenantId, scopeId)) return report;

    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    // The grant IS the switch (#383), and the kill switch is its lever (#1666): the
    // kernel's `systemScheduleState`, the one predicate both adapters run. A scope that
    // never held the module's grant (a foreign vertical's) is a quiet no-op, exactly as
    // before. A scope switched OFF reports every schedule `skipped`, never `failed`, and
    // does not touch its cadence rows — so a restore fires a due schedule on the next pass.
    const nowIso = this.clock();
    // The whole gate — the switch state and every cadence row — is ONE turn, on the write
    // connection (#1624). Outside a turn it saw a suspended operation's uncommitted grant,
    // revoke or cadence row, and fired (or skipped) on a state its rollback was about to
    // undo. Not the read connection either: these reads decide a write (a fire, then its
    // cadence row), and a snapshot read ahead of the write's turn is the split #1678 closed.
    // One turn rather than one per read, because the first turn already waits out any
    // stranger; nothing but this loop writes a `kind = 'schedule'` row, so reading them all
    // up front answers what reading each just before its fire did.
    //
    // #1288: each schedule's own row. `kind` is what makes that true even when the operation
    // is spelled `freshness:<eventType>` — without it, the cadence gate read the evaluator's
    // last recorded verdict as a run of this operation.
    const gate = await rt.actor.turn(() => {
      const switched = systemScheduleState(switchSqlOf(rt.db), moduleId, nowIso);
      const lastRuns = new Map<string, string | null>();
      if (switched !== 'on') return { state: switched, lastRuns, purgeDue: new Map<string, number | null>(), eventDue: new Map<string, number | null>() };
      const read = rt.db.prepare(
        `SELECT last_run_at FROM _substrat_schedule_state
          WHERE kind = 'schedule' AND schedule_op = ?`,
      );
      for (const schedule of mod.schedules) {
        const row = read.get(schedule.operation) as { last_run_at: string | null } | undefined;
        lastRuns.set(schedule.operation, row?.last_run_at ?? null);
      }
      // #3540: under `purgeDue: 'event'`, when each purge schedule is due by its own rows — read in
      // the same turn as the cadence rows, for the reason that turn gives.
      const purgeDue = new Map<string, number | null>();
      if (this.purgeDueByEvent) {
        for (const schedule of mod.schedules) {
          if (!schedule.purge) continue;
          purgeDue.set(schedule.operation, purgeDueAt(spineSql(rt.db), this.statePlans, [purgeDueScheduleOf(schedule)], Date.parse(nowIso)));
        }
      }
      // #3540: under the same switch, when each `due: 'event'` schedule that has run under that form
      // is next due (null: nothing is). One that has not is absent, and its cadence decides.
      const eventDue = new Map<string, number | null>();
      if (this.purgeDueByEvent) {
        for (const schedule of mod.schedules) {
          const due = this.dueSchedules.get(schedule.operation);
          if (!due || schedule.purge) continue;
          const row = readScheduleDue(spineSql(rt.db), due);
          if (row.established) eventDue.set(schedule.operation, row.dueAt);
        }
      }
      return { state: switched, lastRuns, purgeDue, eventDue };
    });
    const state = gate.state;
    if (state === 'ungranted') return report;
    if (state === 'off') {
      for (const schedule of mod.schedules) {
        report.skipped += 1;
        report.runs!.push({ operation: schedule.operation, outcome: 'skipped' });
      }
      report.switchedOff = true;
      return report;
    }
    // The spine state table is KERNEL_DDL's (#1288) — kernel-owned (`_substrat_*`),
    // never a module migration, and created by `runtime()` above rather than lazily
    // here. This loop's rows are `kind = 'schedule'`, keyed by the operation
    // (`module/verb`, where `last_run_at`/`last_status` are when it RAN and how it
    // ended); the freshness evaluator's are `kind = 'freshness'` — see checkFreshness
    // for what the same two columns mean there.

    const now = Date.parse(nowIso);
    const lines = asyncLinePass(this.invocationLineSink);
    // #2431: what the fires below report through `onPlatformRequests` — the callback an HTTP
    // harness uses to flag the router kick (#458) — so the sweep that ran this pass can drain the
    // scope at once. `ScheduleRunReport.platformRequests` says what that does and does not count.
    let platformRequests = 0;
    const counted: ScopeStubOptions = { onPlatformRequests: (n) => (platformRequests += n) };
    // #2517: the part of that the purge runs enqueued, which is what defers a later purge head the
    // cap refuses (`runPurgePass`): this call's, on top of what the tick's earlier calls report.
    const earlierPurgeRequests = tick?.earlierPurgeRequests ?? 0;
    let purgeRequests = 0;
    const purgeCounted: ScopeStubOptions = {
      onPlatformRequests: (n) => {
        platformRequests += n;
        purgeRequests += n;
      },
    };
    for (const schedule of mod.schedules) {
      // #3540: the scope's alarm asks for its purges only (the Durable Object's `purgeAlarm`), or for
      // its purges and the `due: 'event'` schedules that have run under that form (`dueAlarm`).
      if (tick?.purgeAlarm && !schedule.purge) continue;
      if (tick?.dueAlarm && !schedule.purge && !gate.eventDue.has(schedule.operation)) continue;
      const lastRunAt = gate.lastRuns.get(schedule.operation) ?? null;
      const lastRun = lastRunAt ? Date.parse(lastRunAt) : null;
      // #3540: a purge due by event is due when its earliest row is (null: nothing binned is ever due),
      // and its lateness is measured from that row's date rather than from the cadence. A `due: 'event'`
      // schedule that has run under that form is due when the date its work wrote is.
      const byRows = schedule.purge
        ? this.purgeDueByEvent
          ? (gate.purgeDue.get(schedule.operation) ?? null)
          : undefined
        : gate.eventDue.has(schedule.operation)
          ? (gate.eventDue.get(schedule.operation) ?? null)
          : undefined;
      const dueAt =
        byRows !== undefined ? (byRows ?? Infinity) : lastRun === null ? -Infinity : lastRun + schedule.cadence.everyMinutes * 60_000;
      if (now < dueAt) {
        report.skipped += 1;
        report.runs!.push({ operation: schedule.operation, outcome: 'skipped' });
        continue;
      }
      // Due — invoke through the system door (a fresh stub per schedule keeps the
      // K-34 authorization accumulator clean, and the door re-checks the scope).
      // #1525: one id for THIS call, minted before the invoke so it is the same id
      // whether the operation succeeds or throws — an event or a denial the call
      // produces either way carries it, and so does the row below.
      const invocationId = ulid();
      let status: 'ok' | 'failed' = 'ok';
      // #1901: the run's line, under the call's own id — the one its `ctx.log` lines carry.
      const startedAt = Date.now();
      let emitted: EmittedReport | undefined;
      let failure: { error: unknown } | undefined;
      // #119, #2096: more of a purge horizon's lap is due — the schedule stays due, so the next pass continues it.
      let stillDue = false;
      try {
        if (schedule.purge) {
          // #119: a purge horizon's schedule runs its operation once per due entity, never once.
          // #2192: under the run's own id, so the purges and their deliveries join this run's line.
          // #2431: each purge is an invoke, and reports what it enqueued through `counted` like any other.
          // #2517: what the purge runs before this one in the tick enqueued, so a head the cap refuses
          // because they filled the queue is deferred to the next tick rather than failed.
          const pass = await this.runPurgeSweep(
            moduleId,
            tenantId,
            scopeId,
            schedule.operation,
            invocationId,
            purgeCounted,
            earlierPurgeRequests + purgeRequests,
          );
          if (pass.deferred) {
            // Ran nothing: no line, no cadence row, `skipped` like any run that did not happen.
            report.skipped += 1;
            report.deferred = (report.deferred ?? 0) + 1;
            report.runs!.push({ operation: schedule.operation, outcome: 'skipped' });
            continue;
          }
          stillDue = purgeStillDue(pass);
          const outcome = purgeReportOf(schedule.operation, schedule.purge.entityType, pass);
          report.errors.push(...outcome.errors);
          if (outcome.failure) throw outcome.failure;
        } else {
          const stub = await this.openSystemScope(moduleId, tenantId, scopeId, false, counted);
          await stub.invoke(schedule.operation, schedule.input, { invocationId, onEmitted: (r) => (emitted = r) });
        }
        report.fired += 1;
      } catch (err) {
        // The system door can meet a suspension after the cadence gate. A refused
        // fire did not run, so leave its row due for the first live pass.
        if (isSubstratError(err) && err.code === 'conflict' && err.extensions.reason === SCOPE_GATE_REASONS.notActive) {
          report.lifecycleHeld = true;
          report.skipped += 1;
          report.runs!.push({ operation: schedule.operation, outcome: 'skipped' });
          continue;
        }
        status = 'failed';
        failure = { error: err };
        report.failed += 1;
        if (!schedule.purge) {
          report.errors.push({
            operation: schedule.operation,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      lines.write({
        kind: 'schedule',
        tenantId,
        scopeId,
        invocationId,
        operation: schedule.operation,
        startedAt,
        outcome: status,
        ...failure,
        // Against the host's clock, which is what decided the run was due.
        dueAt: byRows != null ? new Date(byRows).toISOString() : lastRun === null || byRows !== undefined ? null : new Date(dueAt).toISOString(),
        latenessMs: byRows != null ? now - byRows : lastRun === null || byRows !== undefined ? null : now - dueAt,
        ...(emitted ? { emitted } : {}),
        versionId: this.versionId,
      });
      report.runs!.push({ operation: schedule.operation, outcome: status === 'ok' ? 'ok' : 'failed' });
      if (stillDue) continue;
      // On the scope actor (#1678): the cadence row joined whatever transaction an invoke
      // held open, so its rollback forgot the run and the next pass fired it AGAIN.
      await rt.actor.turn(() =>
        rt.db
          .prepare(
            `INSERT INTO _substrat_schedule_state (kind, schedule_op, last_run_at, last_status, invocation_id)
               VALUES ('schedule', ?, ?, ?, ?)
             ON CONFLICT(kind, schedule_op) DO UPDATE SET last_run_at = excluded.last_run_at,
                                                          last_status = excluded.last_status,
                                                          invocation_id = excluded.invocation_id`,
          )
          .run(schedule.operation, new Date(now).toISOString(), status, invocationId),
      );
    }
    lines.end();
    if (platformRequests > 0) report.platformRequests = platformRequests;
    if (purgeRequests > 0) report.purgeRequests = purgeRequests;
    return report;
  }

  /**
   * #3540: the instant this scope's purge alarm would stand at — the Durable Object arms its one
   * alarm for exactly this (`purgeDueAt`) — or null when nothing in its bins will ever be due, or
   * purges are not due by event on this host (`purgeDue`). This host has no alarm of its own: a
   * harness that wants the hosted shape sleeps until this instant and runs the pass.
   */
  async purgeAlarmAt(tenantId: TenantId, scopeId: ScopeId): Promise<string | null> {
    return this.alarmAt(tenantId, scopeId, false);
  }

  /**
   * #3540: the instant this scope's alarm would stand at for everything due by event — its purges
   * (`purgeAlarmAt`) and its `due: 'event'` schedules that have run under that form — or null when
   * nothing is, or nothing is due by event on this host (`purgeDue`). The pass runs them when due.
   */
  async dueAlarmAt(tenantId: TenantId, scopeId: ScopeId): Promise<string | null> {
    return this.alarmAt(tenantId, scopeId, true);
  }

  private async alarmAt(tenantId: TenantId, scopeId: ScopeId, withSchedules: boolean): Promise<string | null> {
    if (!this.purgeDueByEvent) return null;
    if (this.scopeWorkRefusal(tenantId, scopeId)) return null;
    const schedules = [...this.modules.values()].flatMap((m) => m.schedules.filter((s) => s.purge).map(purgeDueScheduleOf));
    const due = withSchedules ? [...this.dueSchedules.values()] : [];
    if (schedules.length === 0 && due.length === 0) return null;
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    const at = await rt.actor.turn(() => {
      const purges = schedules.length > 0 ? purgeDueAt(spineSql(rt.db), this.statePlans, schedules, Date.parse(this.clock())) : null;
      const events = scheduleDueAt(spineSql(rt.db), due);
      return purges === null ? events : events === null ? purges : Math.min(purges, events);
    });
    return at === null ? null : new Date(at).toISOString();
  }

  /**
   * One pass of a purge horizon's schedule on one scope (#119) — the Durable Object's
   * `runPurgeSweep`, mirrored. The caller names only which schedule: the module and the entity come
   * from the registered schedule, the cutoff from this host's clock and the declared horizon, the
   * ids from the scope's own bin, read in a turn. Then the purge operation is invoked once per id
   * through a purge stub (`openSystemScope`) that never leaves this method, each in its own
   * transaction and under the cutoff the host re-checks inside it (`refuseTrashedTarget`).
   */
  private async runPurgeSweep(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
    operation: string,
    /** #2192: the schedule run this pass belongs to; every purge in it runs under that id. */
    runInvocationId: string,
    /** #2431: how each purge reports the platform requests it enqueued. */
    counted?: ScopeStubOptions,
    /** #2517: platform requests the purge runs earlier in this tick enqueued. */
    earlierPurgeRequests = 0,
  ): Promise<PurgePass> {
    const entityType = this.modules
      .get(moduleId)
      ?.schedules.find((s) => s.operation === operation && s.purge)?.purge?.entityType;
    if (entityType === undefined) throw substratError('not_found', `no purge schedule of ${moduleId} runs ${operation}`);
    // The pair first, from the directory, before the scope's storage is opened for it.
    const owner = this.directory.prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?').get(scopeId) as
      | { tenant_id: string }
      | undefined;
    if (!owner || owner.tenant_id !== tenantId) throw substratError('not_found', `unknown scope: ${scopeId}`);
    this.directory.prepare('DELETE FROM private_continuation_positions WHERE expires_at <= ?')
      .run(Date.parse(this.clock()));
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    const now = this.clock();
    // #119: the gate the schedule run applies, applied by the sweep itself (`purgeHeldBy`), and
    // again inside each purge's transaction. A held scope selects nothing.
    const due = await rt.actor.turn(() => {
      const held = purgeHeldBy(this.purgeGateFacts(rt, moduleId, tenantId, scopeId));
      return held !== null
        ? { held }
        : purgeDueOf(spineSql(rt.db), this.statePlans, this.operationTarget, operation, entityType, now);
    });
    if ('held' in due) return heldPurgePass(due.held);
    const stub = await this.openSystemScope(moduleId, tenantId, scopeId, true, counted);
    return runPurgePass(
      operation,
      due,
      async (entityId) => {
        await stub.invoke(operation, { [due.idFrom]: entityId }, { invocationId: runInvocationId });
      },
      (write) => rt.actor.turn(() => write(spineSql(rt.db))),
      earlierPurgeRequests,
    );
  }

  /**
   * #119: the purge gate's facts (`PurgeGateFacts`) — the module's switch from the scope's own
   * storage, and the lifecycle, the primacy and the tenant from this host's directory, which is
   * their authority here.
   */
  private purgeGateFacts(rt: ScopeRuntime, moduleId: string, tenantId: TenantId, scopeId: ScopeId): PurgeGateFacts {
    const row = this.directory
      .prepare(
        `SELECT s.tenant_id AS tenant_id, s.status AS scope, t.status AS tenant
           FROM scopes s LEFT JOIN tenants t ON t.tenant_id = s.tenant_id WHERE s.scope_id = ?`,
      )
      .get(scopeId) as { tenant_id: string; scope: string; tenant: string | null } | undefined;
    return {
      switched: systemScheduleState(switchSqlOf(rt.db), moduleId, this.clock()),
      lifecycle: row ? lifecycleRefusal({ scope: row.scope, tenant: row.tenant ?? 'active' } as Parameters<typeof lifecycleRefusal>[0]) : null,
      copy: !this.isPrimaryInDirectory(scopeId),
      foreignTenant: row?.tenant_id !== tenantId,
    };
  }

  /** The stub body, shared by the principal, connection, system, impersonation and capability doors. */
  private buildStub(
    tenantId: TenantId,
    scopeId: ScopeId,
    rt: ScopeRuntime,
    /**
     * Who the stub acts as — or, for the capability door (#1672), the SESSION it holds,
     * which every invoke re-resolves to its capability inside the scope's actor task. A
     * capability resolved once at mint time would outlive its own revocation for exactly
     * the one caller holding the stub.
     */
    authority: CheckSubject | CapabilitySessionAuthority | VerticalPeerAuthority,
    options?: ScopeStubOptions,
    /**
     * K-42: the session this stub acts under. `subject` is already the
     * IMPERSONATED principal — that is what makes the permission model answer
     * about them with no override branch anywhere — and this is what every
     * record additionally keeps, plus the bound a read-only session is held to.
     */
    sessionId?: ImpersonationSessionId,
    /** #119: a purge stub — `openSystemScope`'s, built only by `runPurgeSweep`, never handed on. */
    purge = false,
    /** K-61: a parameter of its own, so only `getScope` can hand one over and no other door can. */
    verifiedEmail: string | null = null,
    /** #3161: the same, for a person acting through another app. Already parsed by `getScope`. */
    delegation?: ScopeDelegation,
    /** Process v0: a process pass's stub for its starter (`processDoor`), never handed on. */
    processPass?: ProcessPass,
  ): ScopeStub {
    const operations = this.operations;
    const ceiling = delegationCeilingOf(delegation);

    return {
      tenantId,
      scopeId,
      // #1746: the door decided it. A capability session and a peer door each resolve to
      // their subject per invoke, but the KIND is fixed when the stub is minted.
      subjectKind:
        authority.kind === 'capability-session'
          ? 'capability'
          : authority.kind === 'vertical-peer'
            ? 'vertical'
            : authority.kind,
      ...(delegation?.readOnly ? { readOnly: true as const } : {}),
      // #3360: a person's stub only. An impersonation session and a purge stub are other doors.
      ...(authority.kind === 'principal' && sessionId === undefined && !purge
        ? {
            heldPermissions: async () => {
              if (!this.checker.holdings) throw substratError('unavailable', 'this permission checker cannot list a principal\'s holdings');
              // In the scope's actor, as an invoke is: an invoke holds its transaction open across
              // awaits, and a read beside it could see a revoke that then rolls back. Called from a
              // door (`mountMcp`), never from inside an invoke, which would wait on itself.
              return rt.actor.enqueue(async () =>
                heldKeysOf(await this.checker.holdings!(authority, { tenantId, scopeId }), ceiling),
              );
            },
          }
        : {}),
      // D-90: a person following a process they may read. Not an impersonation session's or a
      // delegated stub's: neither starts a process (`process_start_not_own`).
      ...(authority.kind === 'principal' && sessionId === undefined && delegation === undefined && !purge && processPass === undefined
        ? {
            runStatus: (runId: string) =>
              rt.actor.enqueue(() =>
                processRunStatusFor(
                  {
                    sql: spineSql(rt.db),
                    jobs: this.declaredJobs,
                    subject: authority,
                    check: (permission, entity) => this.checker.check(authority, permission, { tenantId, scopeId }, entity),
                  },
                  runId,
                ),
              ),
          }
        : {}),
      // Rule 12 of the kernel's `process.ts`: the app that started a process by a queued call reads
      // its own run through its peer door, as the instance that started it. Never a person question.
      ...(authority.kind === 'vertical-peer' && authority.caller.asks === undefined && processPass === undefined
        ? {
            runStatus: (runId: string) => {
              const subject: CheckSubject = { kind: 'vertical', id: authority.caller.vertical, scope: authority.caller.scope };
              return rt.actor.enqueue(() =>
                processRunStatusFor(
                  {
                    sql: spineSql(rt.db),
                    jobs: this.declaredJobs,
                    subject,
                    check: (permission, entity) => this.checker.check(subject, permission, { tenantId, scopeId }, entity),
                  },
                  runId,
                ),
              );
            },
          }
        : {}),
      ...(authority.kind === 'principal' && !purge && processPass === undefined
        ? {
            readTogether: (reads: readonly TogetherRead[], readOptions?: ReadTogetherOptions) =>
              this.readTogether(rt, authority, reads, readOptions, { sessionId, verifiedEmail, delegation }),
          }
        : {}),
      // #4591: a person acting as themselves watches; an impersonated or a delegated stub polls.
      ...(authority.kind === 'principal' && sessionId === undefined && delegation === undefined && !purge && processPass === undefined
        ? {
            watchReads: (request: LiveUpgradeRequest, table: ReadTable) =>
              this.watchReads(rt, authority.id as PrincipalId, verifiedEmail ?? null, request, table),
          }
        : {}),
      invoke: async <O, I>(
        operation: string,
        input?: I,
        invokeOptions?: InvokeOptions,
      ): Promise<O> => {
        const handler = operations.get(operation);
        // #119: purge authority is never an invoke option — only a purge stub, which
        // `runPurgeSweep` builds and keeps, purges — and an options object naming a cutoff is
        // refused outright.
        try {
          assertNoCallerPurge(invokeOptions);
        } catch (err) {
          return Promise.reject(err);
        }
        // `not_found`, not a bare throw (#113) — the same code `adapter-cloudflare`
        // gives it, so a demo and a hosted vertical answer 404 for the same reason.
        if (!handler)
          return Promise.reject(substratError('not_found', `unknown operation: ${operation}`));
        // #2993: an operation of a module this scope's type does not run is unknown here.
        const declaredBy = this.operationEntitlement.get(operation)?.moduleId;
        if (declaredBy !== undefined && !this.runsOn(scopeId, declaredBy)) {
          return Promise.reject(operationNotInScopeType(operation, this.scopeTypeOf(scopeId)));
        }
        // K-42: re-read the session on EVERY invoke, not once when the stub was
        // minted. A stub is a capability and nothing takes it away, so a session
        // checked only at the door would be a time box the one caller holding it
        // never runs out of — and an `endImpersonation` would stop nothing.
        let session: ImpersonationSession | undefined;
        if (sessionId !== undefined) {
          try {
            session = this.readImpersonation(sessionId);
            assertSessionUsable(session, this.clock(), { tenantId, scopeId });
            // #2821: before the parse, the guards and the handler — and under read-only too.
            assertImpersonationAdmitted(session, operation, this.operationImpersonationRefused);
          } catch (err) {
            return Promise.reject(err);
          }
        }
        // #129. A precondition the operation never declared is REFUSED, not
        // ignored. A caller sending `If-Match` believes its write is serialised,
        // and quietly dropping the header leaves that belief intact while the
        // protection is absent — the one failure mode this mechanism exists to
        // prevent, arrived at through the mechanism itself.
        const guarded = this.operationConcurrency.get(operation);
        if (invokeOptions?.ifMatch !== undefined && !guarded) {
          return Promise.reject(
            new Error(
              `${operation} was called with If-Match but declares no \`concurrency\` — ` +
                'nothing would have been compared. Declare it, or drop the header',
            ),
          );
        }
        // #116. An operation that declared `idempotency: false` REFUSES a key
        // rather than ignoring one, and the reason is the reason every branch of
        // this feature is written the way it is: a caller who sent a key and got a
        // 200 believes the retry is safe, and here it is not — the response was
        // never recorded, so the second request would execute the operation again.
        const idempotencyKey = invokeOptions?.idempotencyKey;
        if (idempotencyKey !== undefined) {
          if (this.operationIdempotencyOptOut.has(operation)) {
            return Promise.reject(new Error(idempotencyOptedOutMessage(operation)));
          }
          // Refused BEFORE the queue: a key we cannot store must not take a turn
          // ahead of work that can.
          assertIdempotencyKey(idempotencyKey);
        }
        // Entitlement gate (control-plane.md §4.3): a module loads for a tenant
        // only if the tenant holds its SKU flag. Checked per invoke — the simple,
        // uncached path (K-OQ5); a DO-cached variant is a later benchmark call.
        // Fails closed the same way withdrawal does: the operation is unavailable.
        //
        // EXCEPTION (#1654): a module's own declared schedule, through the system door,
        // demands no SKU — its `system:<moduleId>` grant is the switch, as it already is
        // for permissions (#383). The kernel's `requiredEntitlementFor` holds the rule and
        // why, and the Cloudflare coordinator runs the same predicate. Every other door
        // (principal, connection, capability, peer, impersonation) is gated as before.
        const requiredKey = requiredEntitlementFor(
          operation,
          this.operationEntitlement.get(operation),
          authority.kind === 'system' ? authority.id : undefined,
        );
        if (requiredKey && !this.tenantHoldsEntitlement(tenantId, requiredKey)) {
          // #3105: the caller reads the operation and the key; the held keys go to the log line.
          return Promise.reject(
            refuseEntitlement({
              operation,
              requiredKey,
              held: this.heldEntitlements(tenantId),
              tenantId,
              scopeId,
              requestId: invokeOptions?.invocationId,
            }),
          );
        }
        // #458: per-invoke tally of `ctx.requestPlatform` calls. Reported to the
        // harness only after the enqueue task resolves — i.e. after COMMIT — so a
        // rolled-back intent never signals.
        // #2762: and the lifecycle moves `ctx.noteTransition` notes, when the caller asked for the
        // report they ride on. `ctx.atomic` restores both.
        const signals: { platformRequests: number } & TransitionTally = {
          platformRequests: 0,
          ...(invokeOptions?.onEmitted !== undefined ? { transitions: [] } : {}),
        };
        // #1705 PR 2: exported-type rows this invoke (and its consumers' tail) committed, for
        // `onExportedEvents`. Counted only in a deployment that exports something, and never
        // for a read-only session, which commits nothing.
        const exportTypes = session?.mode === 'read-only' ? [] : this.crossVertical.exportTypes();
        let exported = 0;
        // #129: read inside the transaction, reported after it commits — a tag
        // handed out for writes that were rolled back is a tag nobody may hold.
        let committedVersion: EntityVersion | null | undefined;
        // #116: reported after the task, like the version — a replay is a fact
        // about the response, and the response is not one until it is returned.
        let replayed = false;
        // #1746: what this call itself emitted, for `onEmitted`. Set only after a commit.
        let emittedReport: EmittedReport | undefined;
        // #1184: what this call's executors did inline, for `onExecutorOutcomes`.
        const executorOutcomes: ExecutorOutcome[] | undefined = invokeOptions?.onExecutorOutcomes ? [] : undefined;
        // #2762: this call's `ctx.log` lines, reported whether it committed or not.
        const logTally = { logLines: 0 };
        // D-90: the process runs this call starts, reported only once it commits — and recorded
        // with a keyed call's result, so its replay reports the same runs.
        const jobsStarted: { job: string; runId: string }[] | null =
          invokeOptions?.queued || invokeOptions?.onProcessStarted || idempotencyKey !== undefined ? [] : null;
        const invoked = await rt.actor.enqueue(async () => {
          // #1237: the invocation this call belongs to, for the duration of it. Set
          // INSIDE the actor task — the actor serializes invoke and dispatch alike, so
          // nothing else in this scope runs between here and the clear below. Cleared in
          // `finally` so a later consumer carries none rather than the last caller's,
          // which is the leak `causedBy` had to be moved off the host to avoid.
          rt.invocationId = invokeOptions?.invocationId ?? null;
          // §11: the call's trace, for the same span and the same reason.
          rt.traceId = callTraceIdOf(invokeOptions?.traceId);
          // #2762: counted for the same span, for the same reason.
          rt.logTally = logTally;
          rt.jobsStarted = jobsStarted;
          rt.queued = invokeOptions?.queued === true;
          // #2358: this call's trace, when `substrat dev` has installed a sink; undefined otherwise.
          const trace = invocationTrace(rt.invocationId);
          // #1672: the secrets this invocation mints — withheld from its idempotency recording,
          // and what the tripwire on its writes looks for. Declared here, outside the `try`, so the
          // trace's error step can withhold them from a message too.
          const minted: string[] = [];
          // #2358: the input error already recorded as a `validation` step, so the `error` step
          // below does not repeat its message.
          let refusedInput: unknown;
          // The outbox's insertion mark, inside the actor task so nothing else writes between it
          // and this invoke (`OUTBOX_MARK_SQL` says why rowid and not the id).
          const exportMark =
            exportTypes.length > 0 ? Number((rt.db.prepare(OUTBOX_MARK_SQL).get() as { mark: number }).mark) : null;
          // #1746: the same mark, taken only when the caller asked what this call emitted. A
          // read-only session commits nothing, so it has nothing to report and skips the read.
          const emittedMark =
            invokeOptions?.onEmitted !== undefined && session?.mode !== 'read-only'
              ? (exportMark ?? Number((rt.db.prepare(OUTBOX_MARK_SQL).get() as { mark: number }).mark))
              : null;
          try {
          // #1672: the capability door's session, re-resolved on EVERY invoke and inside the
          // actor task — so nothing can revoke between this read and the transaction below.
          // Refuses a stale session, a revoked or expired capability and an operation off its
          // allowlist before anything opens; none of those is a K-35 denial (no key checked).
          // #1706: the peer door's admission, on the same terms — every invoke, inside the
          // actor task. An undeclared peer, a switched-off one, or an operation off its
          // allowlist is refused `forbidden` before anything opens; no key was checked.
          // #3161: a person's call arriving through a peer passes that peer's admission too, on the
          // same terms and in the same place: declared, and switched on. No allowlist: the ceiling governs.
          if (delegation?.via) admitPeer(switchSqlOf(rt.db), this.peerDeclarations(), delegation.via, null, this.offerDeclarations());
          // D-89 (row 14): keys delegated through a binding count once the admitted install is found bound
          // here for their contract, read now, in this task; without such keys the stub's ceiling stands.
          // The resolved delegation is also the call's idempotency keyspace: a replay runs no check, so a
          // recording made while a binding held must be out of reach once it has ended.
          const keyedDelegation = delegation?.bound ? delegationThroughBindings(switchSqlOf(rt.db), this.peerDeclarations(), delegation) : delegation;
          const callCeiling = delegation?.bound ? delegationCeilingOf(keyedDelegation) : ceiling;
          const subject: CheckSubject =
            authority.kind === 'capability-session'
              ? {
                  kind: 'capability',
                  id: resolveCapabilitySession(spineSql(rt.db), authority.hash, this.clock(), operation),
                }
              : authority.kind === 'vertical-peer'
                ? admitPeer(switchSqlOf(rt.db), this.peerDeclarations(), authority.caller, operation, this.offerDeclarations())
                : authority;
          // D-89 (row 14 step 3-3): the personal fields a bound app whose use takes none is answered without.
          const withheldPersonal =
            authority.kind === 'vertical-peer'
              ? personalWithheldFrom(switchSqlOf(rt.db), this.peerDeclarations(), this.offerDeclarations(), authority.caller, operation, { via: false })
              : delegation?.via
                ? personalWithheldFrom(switchSqlOf(rt.db), this.peerDeclarations(), this.offerDeclarations(), delegation.via, operation, { via: true })
                : null;
          // Fresh per operation: the context carries the K-34 authorization accumulator,
          // which must not leak across operations (invokes are serialized per scope).
          // #119: the keys the module's system principal holds only for its purge schedules are
          // withheld from every call but the purge sweep's own invoke of the purge operation.
          const target = this.operationTarget.get(operation);
          // Through the system door only: the sweep's mark on any other subject's call means nothing.
          const purging = purge && subject.kind === 'system';
          const withheld =
            subject.kind === 'system'
              ? withheldKeysFor(this.modules.get(subject.id)?.purgeOnlyKeys, target, purging)
              : undefined;
          trace?.head({ operation, tenantId, scopeId, principalKind: subject.kind, principal: actorOf(subject) });
          const checks: CheckTally = { calls: 0 };
          const answers: ProcessAnswerTally = { rows: 0 };
          const ctx = this.operationContext(
            rt, subject, undefined, signals, session, operation, minted, undefined, undefined, withheld, checks, verifiedEmail, callCeiling,
            delegation, processPass, answers,
          );
          const clonedInput = structuredClone(input);
          // #893: parse, don't trust — at the scope door, from the operation's own
          // declaration. BEFORE `BEGIN`, so a malformed call never opens a
          // transaction, and before the guards, so a K-17 pre-condition reads the
          // same typed input the handler will.
          //
          // Every caller passes here: the HTTP mount, a scenario test, a seed, a
          // schedule. That is the point — parsing at the mount alone would leave
          // the demos' own suites exercising an unparsed path, and the wire is
          // where the untrusted input actually arrives.
          let parsed: unknown;
          try {
            parsed = this.operationInput.has(operation)
              ? (this.operationInput.get(operation) as { parse(v: unknown): unknown }).parse(clonedInput)
              : clonedInput;
          } catch (err) {
            // #2358: the issues a refused input carries, with the dotted path of each.
            const issues = (err as { issues?: { path: PropertyKey[]; message: string }[] } | null)?.issues;
            if (trace && Array.isArray(issues)) {
              trace.step({ type: 'validation', issues: issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })) });
              refusedInput = err;
            }
            throw err;
          }
          // #116: fingerprinted from the PARSED input, so a retry that omits an
          // optional field the original sent at its default value is still the
          // same request. Computed before `BEGIN` — it is a pure hash of what the
          // caller sent and has no business inside a transaction.
          const fingerprint =
            idempotencyKey === undefined
              ? undefined
              : await requestFingerprint(operation, parsed);
          rt.db.exec('BEGIN IMMEDIATE');
          let result: O;
          try {
            // #116: a retry is answered from the recording, and nothing else runs
            // — not the guards, not the handler, not the permission check inside
            // it. The row is keyed by SUBJECT, so a caller can only ever reach a
            // response it received itself; `idempotency.ts` states what that does
            // and does not promise about authorization.
            if (idempotencyKey !== undefined && fingerprint !== undefined) {
              const lookup = idempotencyLookupQuery(subject, idempotencyKey, keyedDelegation);
              const prior = (
                rt.db.prepare(lookup.sql).all(...lookup.params) as IdempotencyRow[]
              )[0];
              if (prior) {
                const replay = replayFor(idempotencyKey, fingerprint, prior);
                assertProcessReplay(spineSql(rt.db), replay.jobsStarted, delegation);
                rt.db.exec('COMMIT');
                // Only a guarded operation may report a tag (#129); an unguarded
                // one recorded null and must stay silent rather than announce it.
                if (guarded) committedVersion = replay.entityVersion;
                replayed = true;
                // D-90: the runs the original call started, so a retry follows them as it would have.
                jobsStarted?.push(...replay.jobsStarted);
                return replay.result as O;
              }
            }
            if (processPass?.approval !== undefined) {
              await assertProcessApproval(
                spineSql(rt.db), processPass, subject.kind === 'principal' ? subject.id : undefined,
                (job, moduleId) => {
                  const declared = this.declaredJobs.get(job);
                  return declared?.moduleId === moduleId ? declared.declaration.process : undefined;
                },
                ctx.check,
              );
            }
            // Process v1 (rule 10): a process's invoke — a step's, or a compensation's — re-reads the
            // change mark in its own transaction, so an admitted write that committed after the step's
            // re-check stops it here, and a compensation addressing that entity never undoes over it.
            if (processPass) assertProcessUnchanged(spineSql(rt.db), processPass, ctx.now(), target, parsed);
            // #129, and the SPLIT here is the whole subtlety: the version is
            // snapshotted before the handler, and compared after it.
            //
            // **Read before**, because the handler's own `emit` moves the version —
            // comparing afterwards against a value the operation itself just
            // changed would refuse every write. Inside the transaction, because a
            // version read outside the write's own transaction is
            // time-of-check/time-of-use: the value can move between the comparison
            // and the commit, and the write lands anyway.
            //
            // **Compare after**, because the permission check lives INSIDE the
            // handler (`assertAllowed(await ctx.check(…))`) and must be what
            // answers first. Refusing on the version before the handler runs makes
            // this operation a version oracle: a principal with no permission on
            // the entity sends `If-Match: *` and learns whether it exists, or sends
            // a tag and learns whether it has changed. Found by driving Callout's
            // two-dispatcher scenario over HTTP with the wrong principal, which
            // answered 412 where it owed 403.
            //
            // The cost is a refused write having done the handler's work first. It
            // is discarded with everything else — same transaction, same rollback —
            // so the only loss is effort on a path that was already failing.
            const ref = guarded ? this.concurrencyRef(operation, guarded, parsed) : undefined;
            const seen =
              ref && invokeOptions?.ifMatch !== undefined ? this.versionAt(rt, ref) : undefined;
            // #2166: what the guards and the handler emit about a stamped entity, held below.
            const stamps = watchUpdatedStamps(spineSql(rt.db), this.updatedStampPlans);
            // #119: an operation on a TRASHED entity it did not declare it reaches is refused
            // here, before the guards and the handler — the declared key first, so a caller
            // without it meets the same `forbidden` an active entity gives (`entity-trash.ts`).
            await refuseTrashedTarget(
              { sql: spineSql(rt.db), plans: this.statePlans, check: ctx.check, now: ctx.now() },
              operation,
              target,
              parsed,
              purging ? { gate: this.purgeGateFacts(rt, subject.id, tenantId, scopeId) } : undefined,
            );
            // #3540: a run of a due-by-event schedule's operation clears its date first, in this
            // transaction, and the handler writes the next one for what it leaves. A throw rolls the
            // clearing back with the rest, so the date it was due by is still there for the next try.
            if (this.dueSchedules.has(operation)) consumeScheduleDue(spineSql(rt.db), operation);
            // D-96: a call for a person that may only read is held to the rows it changed.
            const unchanged = delegation?.readOnly ? survivingChanges(spineSql(rt.db), answers) : undefined;
            // Manifest guards (K-17): pre-conditions, inside the operation's own
            // transaction, before the handler. A throw here blocks the operation
            // and rolls back exactly like a handler throw — fail closed.
            await this.runGuards(operation, ctx, parsed as I | undefined);
            // #2387: the handler's own checks only. A guard that asked a key is not the handler
            // asking, so the tally starts here.
            checks.calls = 0;
            // Process holds: an operation addressing a held entity is watched, so a write that
            // changes rows and announces nothing is refused like one that emits (`process.ts`).
            const heldWatch = watchHeldTarget(spineSql(rt.db), target, operation, parsed, ctx.now(), processPass, answers);
            result = await (handler as OperationHandler<I | undefined, O>)(ctx, parsed as I | undefined);
            // Before it is recorded, so a replay to the same caller is the same answer.
            if (withheldPersonal !== null) result = withoutPersonal(result, withheldPersonal) as O;
            // #2387: a declared-permission operation that asked nothing. Recorded; refused only
            // under a test run's flag, and then it rolls back like any throw from here.
            noteUncheckedCompletion(ctx, operation, checks, this.operationCheckHeld.has(operation));
            stamps?.assertHeld(ctx, operation);
            heldWatch?.assertUnchanged();
            // The queued reply can follow only one run. Check before commit, after savepoint rollbacks.
            if (rt.queued && jobsStarted?.some((run) => run.runId !== jobsStarted[0]?.runId)) {
              throw substratError('conflict', 'a queued peer call can start only one process', { reason: 'multiple_queued_processes' });
            }
            if (unchanged !== undefined) assertDelegatedRead(operation, survivingChanges(spineSql(rt.db), answers) - unchanged);
            // #119: the purge gate's AUTHORITATIVE read. Lifecycle, primacy and tenant live in the
            // directory, which this transaction does not cover and whose writers (a suspend, a
            // tenant status, a reclassification) do not take the scope's actor — so a hold could
            // commit while the handler above was awaiting. From here to `COMMIT` nothing awaits:
            // better-sqlite3 is synchronous and this process's JS single-threaded, so nothing in
            // this process — another host on the same directory included — can write between this
            // read and the commit of the delete; and this process owns the directory
            // (`claimHostDir`), so no other process can either.
            if (purging) {
              const held = purgeHeldBy(this.purgeGateFacts(rt, subject.id, tenantId, scopeId));
              if (held !== null) throw substratError('conflict', `${operation}: ${held}`, { reason: 'purge_held' });
            }
            if (ref && invokeOptions?.ifMatch !== undefined) {
              assertIfMatch(ref, invokeOptions.ifMatch, seen ?? null);
            }
            // The tag the caller gets back describes the row as THIS write left
            // it, so it is read after the handler and still under `BEGIN`.
            if (ref) committedVersion = this.versionAt(rt, ref);
            // #116: recorded INSIDE the transaction, which is what makes a failed
            // request retried rather than replayed — the operation threw, this row
            // rolls back with the writes it describes, and there is nothing for the
            // retry to find. The prune rides along: bounded work, on the only path
            // that adds a row.
            if (idempotencyKey !== undefined && fingerprint !== undefined) {
              const at = this.clock();
              const record = idempotencyRecordStatement(
                subject,
                idempotencyKey,
                operation,
                fingerprint,
                // #1672: a replay of a mint returns the placeholder, never the secret.
                redactSecrets(result, minted),
                committedVersion ?? null,
                at,
                keyedDelegation,
                jobsStarted ?? [],
              );
              rt.db.prepare(record.sql).run(...record.params);
              const prune = idempotencyPruneStatement(at);
              rt.db.prepare(prune.sql).run(...prune.params);
            }
            // K-42: a read-only session's transaction is ROLLED BACK, never
            // committed — the half of read-only that is a mechanism rather than a
            // promise. `ctx.emit` and the other effecting verbs refuse outright,
            // which is what a support engineer sees; this is what holds when a
            // handler writes a row with plain `ctx.sql.exec` and calls none of
            // them. Same shape as the scope console's read-only query on the DO.
            if (session?.mode === 'read-only') rt.db.exec('ROLLBACK');
            else rt.db.exec('COMMIT');
          } catch (err) {
            rt.db.exec('ROLLBACK');
            // K-35: a refused check rolled the operation back. Record it now — a fresh
            // statement in autocommit, AFTER the rollback, so the denial survives it.
            if (err instanceof PermissionDenied)
              // Inside the actor task that set it, so the field is this call's own (#1237).
              this.recordDenial(rt, subject, operation, err, rt.invocationId, session, delegation);
            // #1745: a refused transition, recorded the same way and for the same reason —
            // the rollback took every trace of the attempt with it.
            this.recordRefusal(rt, subject, operation, err, rt.invocationId, session);
            throw err;
          }
          // #1746: read BEFORE the drain below, so the rows above the mark are this
          // operation's own emits and none of its consumers'. A replay committed nothing.
          if (emittedMark !== null && !replayed) {
            const q = emittedSinceQuery(emittedMark, EMITTED_REPORT_CAP);
            emittedReport = withTransitions(
              emittedReportOf(rt.db.prepare(q.sql).all(...q.params) as Record<string, unknown>[]),
              signals.transitions,
            );
          }
          // Post-commit, still inside the actor task: drain outbox → consumers,
          // then → executors. Prompt dispatch (K-22 §4.2): the common case
          // completes inside this request, with the outbox as the retry backstop
          // if it does not.
          // A read-only session committed nothing, so there is nothing of its to
          // drain — and draining anyway would run consumers as a side effect of a
          // session that may not have side effects.
          if (session?.mode !== 'read-only') {
            // #1525: still inside the actor task that set it, so these deliveries are
            // this call's own work — the same tail its consumers' emits are stamped in.
            await this.dispatch(rt, rt.invocationId);
            await this.dispatchExecutors(rt, rt.invocationId, executorOutcomes);
            // K-74: after the consumers and executors, whose own emits and intents count too.
            // #3474: the rows this call wrote carry its trace.
            await this.handOffCommitted(rt, { invocationId: rt.invocationId ?? null, traceId: rt.traceId });
          }
          if (exportMark !== null && !replayed) {
            const q = exportedSinceQuery(exportTypes, exportMark);
            exported = Number((rt.db.prepare(q.sql).get(...q.params) as { n: number }).n);
          }
          return structuredClone(result);
          } catch (err) {
            // #2358: the error that ended the call, with the secrets this call minted withheld.
            // A refused input was recorded above, issue by issue. Its error's message is those
            // issues as JSON, which can carry the values that failed, so it is not repeated here.
            trace?.step({
              type: 'error',
              code: errorCodeOf(err) ?? null,
              message:
                err === refusedInput
                  ? 'input failed validation'
                  : redactSecretText(err instanceof Error ? err.message : String(err), minted),
              ...(err !== refusedInput && err instanceof Error && err.stack ? { stack: redactSecretText(err.stack, minted) } : {}),
            });
            throw err;
          } finally {
            forgetInvocationTrace(rt.invocationId);
            // Cleared on BOTH paths, inside the task. The actor runs one task at a
            // time, so a value left set here would be read by whichever task ran next
            // and did not set its own — a connector drain, say — stamping its events
            // with a call they had nothing to do with. The same leak `causedBy` was
            // moved off the host to avoid.
            rt.invocationId = null;
            rt.traceId = null;
            rt.logTally = null;
            rt.jobsStarted = null;
            rt.queued = false;
          }
        }).finally(() => invokeOptions?.onLogLines?.(logTally.logLines));
        if (signals.platformRequests > 0) options?.onPlatformRequests?.(signals.platformRequests, scopeId);
        if (exported > 0) options?.onExportedEvents?.(exported);
        if (committedVersion !== undefined) invokeOptions?.onEntityVersion?.(committedVersion);
        if (replayed) invokeOptions?.onIdempotentReplay?.();
        if (emittedReport) invokeOptions?.onEmitted?.(emittedReport);
        // A replay reports the runs its recording holds: the original call's, never a new one.
        if (jobsStarted) for (const started of jobsStarted) invokeOptions?.onProcessStarted?.(started);
        if (executorOutcomes && !replayed && session?.mode !== 'read-only') invokeOptions?.onExecutorOutcomes?.(executorOutcomes);
        return invoked;
      },
    };
  }

  /**
   * `ScopeStub.readTogether`: the kernel's `runReadsTogether` over this scope's one connection. A run
   * here is `invoke`'s run without what only a write needs: no idempotency, no `If-Match`, no drain.
   * With signals on (#4591), an ask is recorded as a hosted scope records it: a refusal gets its token,
   * a person's own answer is remembered for the `have` that names it, and asks are charged to an allowance.
   */
  private readTogether(
    rt: ScopeRuntime,
    subject: CheckSubject,
    reads: readonly TogetherRead[],
    options: ReadTogetherOptions | undefined,
    caller: { sessionId?: ImpersonationSessionId; verifiedEmail: string | null; delegation?: ScopeDelegation },
  ): Promise<TogetherAnswer[]> {
    const { tenantId, scopeId } = rt;
    const { delegation } = caller;
    const limits = { ...READ_TOGETHER_LIMITS, ...options?.limits };
    return rt.actor.enqueue(async () => {
      assertReadsTogether(reads, limits);
      rt.invocationId = options?.invocationId ?? null;
      rt.traceId = callTraceIdOf(options?.traceId);
      try {
        // The caller's own door, once for the batch: nothing can withdraw it while this task runs.
        const session = caller.sessionId === undefined ? undefined : this.readImpersonation(caller.sessionId);
        if (session) assertSessionUsable(session, this.clock(), { tenantId, scopeId });
        const signals = rt.signals;
        const person = subject.kind === 'principal' ? (subject.id as PrincipalId) : null;
        if (signals && person !== null && !signals.session.mayAsk(person)) {
          throw substratError('rate_limited', 'this person has asked for more rows this minute than a scope answers; ask again shortly');
        }
        const checkedAt = signals ? checkedAtOf(signals) : null;
        const ran = await this.readsInScope(rt, subject, reads, limits, session, caller, signals ? { stop: false } : undefined);
        const tokens = new Map<string, string>();
        if (signals && checkedAt) {
          const checked = await this.judgeAnswers(rt, signals, reads, ran, checkedAt);
          for (const check of checked) if (check.kind === 'refusal' && check.token !== null) tokens.set(check.id, check.token);
          if (person !== null) {
            signals.session.charge(person, [...ran.rows.values()].reduce((sum, n) => sum + n, 0));
            if (session === undefined && delegation === undefined) signals.session.rememberGiven(person, reads, checked);
          }
        }
        // K-35 and #1745, as `invoke` records them: after the rollback, so they survive it.
        for (const { operation, error } of ran.failures) {
          if (error instanceof PermissionDenied) {
            this.recordDenial(rt, subject, operation, error, rt.invocationId, session, delegation);
          }
          this.recordRefusal(rt, subject, operation, error, rt.invocationId, session);
        }
        return ran.answers.map((a) => {
          if (!('error' in a)) return a;
          const token = tokens.get(a.id);
          return token === undefined ? a : { ...a, token };
        });
      } finally {
        forgetInvocationTrace(rt.invocationId);
        rt.invocationId = null;
        rt.traceId = null;
      }
    });
  }

  /**
   * The reads of a batch, run in one transaction that never commits (`readTogether`'s body). With
   * `watch` each read is also recorded for the live filter (#4591, RFC live-client §5): the tables it
   * names in the scope and the directory, its clock, and every reach outside, which `watch.stop` turns
   * into a stop before the call. `watch.checkOnly` (#4361 row 7) runs only what comes before a shared
   * read's body and its declared check, and answers `null` where the check admits. Runs in the actor.
   */
  private async readsInScope(
    rt: ScopeRuntime,
    subject: CheckSubject,
    reads: readonly TogetherRead[],
    limits: ReadTogetherLimits,
    session: ImpersonationSession | undefined,
    caller: { verifiedEmail: string | null; delegation?: ScopeDelegation },
    watch?: { readonly clock?: Instant; readonly stop: boolean; readonly checkOnly?: boolean },
  ): Promise<{ answers: TogetherAnswer[]; failures: TogetherFailure[]; records: Map<string, ReadRecord>; rows: Map<string, number>; at: Instant }> {
    const { tenantId, scopeId } = rt;
    const { delegation } = caller;
    const tally = { rows: 0 };
    rt.rowTally = tally;
    const signals = rt.signals;
    try {
      if (delegation?.via) admitPeer(switchSqlOf(rt.db), this.peerDeclarations(), delegation.via, null, this.offerDeclarations());
      const at = watch?.clock ?? this.clock();
      const records = new Map<string, ReadRecord>();
      /** The read being recorded now, handed to every context its pages build. */
      let current: ReadRecorder | undefined;

      const run = async (operation: string, input: unknown, cursors: HeldCursors): Promise<unknown> => {
        const handler = this.operations.get(operation);
        if (!handler) throw substratError('not_found', `unknown operation: ${operation}`);
        const gate = this.operationEntitlement.get(operation);
        if (gate !== undefined && !this.runsOn(scopeId, gate.moduleId)) {
          throw operationNotInScopeType(operation, this.scopeTypeOf(scopeId));
        }
        if (session) assertImpersonationAdmitted(session, operation, this.operationImpersonationRefused);
        const requiredKey = requiredEntitlementFor(operation, gate, undefined);
        if (requiredKey && !this.tenantHoldsEntitlement(tenantId, requiredKey)) {
          throw refuseEntitlement({
            operation, requiredKey, held: this.heldEntitlements(tenantId), tenantId, scopeId, requestId: rt.invocationId ?? undefined,
          });
        }
        const checks: CheckTally = { calls: 0 };
        const ctx = this.operationContext(
          rt, subject, undefined, { platformRequests: 0 }, session, operation, [], at, undefined, undefined, checks,
          caller.verifiedEmail, delegationCeilingOf(delegationThroughBindings(switchSqlOf(rt.db), this.peerDeclarations(), delegation)), delegation,
        );
        const recorder = current;
        if (recorder) this.markRecorded(ctx, recorder, at);
        ctx.pageContinuation = () => cursors;
        const cloned = structuredClone(input);
        const schema = this.operationInput.get(operation) as { parse(v: unknown): unknown } | undefined;
        const parsed = schema ? schema.parse(cloned) : cloned;
        // `at`, not `ctx.now()`: an ordinary trash check reads no time. Only a purge held to its
        // horizon does, and its refusal turns into an answer when the horizon passes, so it marks the clock.
        await refuseTrashedTarget(
          {
            sql: spineSql(rt.db), plans: this.statePlans, check: ctx.check,
            get now() {
              if (recorder) recorder.record.clock = true;
              return at;
            },
          },
          operation, this.operationTarget.get(operation), parsed,
        );
        await this.runGuards(operation, ctx, parsed);
        checks.calls = 0;
        if (watch?.checkOnly) {
          const shared = this.operationSharedCheck.get(operation);
          if (!shared) throw new Error(`${operation}: its answer depends on who asks, so its check is not run alone`);
          await shared(ctx, parsed);
          return null;
        }
        const result = await (handler as OperationHandler<unknown, unknown>)(ctx, parsed);
        noteUncheckedCompletion(ctx, operation, checks, this.operationCheckHeld.has(operation));
        // D-89 (row 14 step 3-3): a person's read through a bound app whose use takes no personal data.
        const withheld = delegation?.via
          ? personalWithheldFrom(switchSqlOf(rt.db), this.peerDeclarations(), this.offerDeclarations(), delegation.via, operation, { via: true })
          : null;
        return structuredClone(withheld ? withoutPersonal(result, withheld) : result);
      };

      const rows = new Map<string, number>();
      const observe = async <T>(read: TogetherRead, fn: () => Promise<T>): Promise<T> => {
        const record = emptyRecord();
        (record.tables as Set<string>).add(DIRECTORY_ROLES);
        records.set(read.id, record);
        const was = current;
        current = { record, stop: watch!.stop };
        const before = tally.rows;
        try {
          return await this.recordingRead.run(record, fn);
        } finally {
          current = was;
          rows.set(read.id, tally.rows - before);
        }
      };

      if (signals) signals.quiet++;
      rt.db.exec('BEGIN IMMEDIATE');
      let done: Awaited<ReturnType<typeof runReadsTogether>>;
      try {
        done = await runReadsTogether(
          {
            discard: async (fn) => {
              rt.db.exec('SAVEPOINT substrat_read');
              try {
                return await fn();
              } finally {
                rt.db.exec('ROLLBACK TO substrat_read');
                rt.db.exec('RELEASE substrat_read');
              }
            },
            run,
            rowsRead: () => tally.rows,
            rowsChanged: () => totalChanges(spineSql(rt.db)),
            ...(watch && signals ? { observe } : {}),
          },
          reads,
          limits,
        );
      } finally {
        rt.db.exec('ROLLBACK');
        if (signals) {
          signals.quiet--;
          if (signals.quiet === 0 && signals.wroteWhileQuiet) {
            signals.wroteWhileQuiet = false;
            signals.session.noteWrite();
          }
        }
      }
      return { ...done, records, rows, at };
    } finally {
      rt.rowTally = null;
    }
  }

  /**
   * A recorded read's context (#4591, RFC live-client §5): `ctx.now()` marks the clock, and every member
   * whose value can come from outside the scope's database and its directory is marked as it is called.
   * The directory is read through the watched connection here, so it is not outside.
   */
  private markRecorded(ctx: OperationContext, recorder: ReadRecorder, at: Instant): void {
    const outside = outsideGate(recorder);
    const mutable = ctx as { -readonly [K in keyof OperationContext]: OperationContext[K] };
    mutable.now = () => {
      recorder.record.clock = true;
      return at;
    };
    if (this.personProfiles !== undefined) {
      const profile = ctx.personProfile;
      mutable.personProfile = (person) => {
        outside('a person profile');
        return profile(person);
      };
    }
    markOutsideMembers(ctx, outside, () => false);
  }

  /** Where the notes stand before a run: the revision is 0, since the notes never sleep (`ScopeSignals`). */
  private judgeAnswers(
    rt: ScopeRuntime,
    signals: ScopeSignals,
    reads: readonly TogetherRead[],
    ran: { answers: TogetherAnswer[]; records: Map<string, ReadRecord>; rows: Map<string, number>; at: Instant },
    checkedAt: CheckedAt,
  ): Promise<WatchedCheck[]> {
    void rt;
    const directory = this.directoryWatch;
    return judgeReadAnswers(reads, ran.answers, ran.records, ran.rows, ran.at, checkedAt, {
      turnRows: this.readSignalLimits.turnRows,
      expiresAfter: (tables, when) =>
        expiresAfter(signals.connection, signals.raw, '', tables, when) ||
        (directory !== null && expiresAfter(directory.connection, directory.raw, DIRECTORY_TABLES, tables, when)),
    });
  }

  /**
   * #4591 (RFC live-client §4 and §5): run watched reads as the socket's person, roll them back, and say
   * for each whether its answer is still the one the page holds, what it read and the mark it earned.
   * It records no denial and no refusal: the scope runs these on its own. Null when the run failed.
   */
  private checkWatched(rt: ScopeRuntime, state: SocketState, reads: TogetherRead[], run: ReadSignalRun): Promise<WatchedCheck[] | null> {
    const signals = rt.signals!;
    return rt.actor.enqueue(async () => {
      try {
        assertReadsTogether(reads, READ_TOGETHER_LIMITS);
        // Taken before anything runs: a write between here and a read's statement then reads as after.
        const checkedAt = checkedAtOf(signals);
        const ran = await this.readsInScope(
          rt, { kind: 'principal', id: state.principal }, reads, READ_TOGETHER_LIMITS, undefined, { verifiedEmail: state.email },
          {
            ...(run.clock !== undefined ? { clock: instant.parse(run.clock) } : {}),
            stop: run.stopOutside,
            ...(run.checkOnly === true ? { checkOnly: true } : {}),
          },
        );
        return await this.judgeAnswers(rt, signals, reads, ran, checkedAt);
      } catch (err) {
        console.error('substrat: read signals could not run watched reads', wireFailureOf(err).code);
        return null;
      }
    });
  }

  /**
   * `ScopeStub.watchReads` on the node host (#4591): a refusal before the upgrade as a `Response`, or
   * the socket accepted, for the runtime to complete the upgrade and attach the page's end. At most
   * `socketsPerPerson` sockets a person on a scope.
   */
  private async watchReads(
    rt: ScopeRuntime,
    principal: PrincipalId,
    email: string | null,
    request: LiveUpgradeRequest,
    table: ReadTable,
  ): Promise<ReturnType<typeof signalRefusal> | AcceptedReadSignals> {
    const signals = rt.signals;
    if (!signals) return signalRefusal(501, 'signals for reads are off on this host; poll instead', 'poll');
    if (!isUpgradeRequest(request)) return signalRefusal(426, 'signals for reads are a WebSocket surface', 'not-an-upgrade');
    if (this.scopeWorkRefusal(rt.tenantId, rt.scopeId) !== null) return signalRefusal(501, 'this scope is not active; poll instead', 'poll');
    const parsed = readTableSchema.parse(table);
    const hash = await answerToken(JSON.stringify(parsed));
    this.readTables.set(hash, parsed);
    const state: SocketState = {
      v: READ_SIGNALS_VERSION, principal, tenantId: rt.tenantId, scopeId: rt.scopeId, email,
      opened: Date.now(), version: this.versionId, table: hash, watches: [],
    };
    return {
      accepted: 'read-signals',
      attach: (peer) => {
        const socket: NodeSignalSocket = { state, tables: new Map(), peer, open: true };
        const held = [...signals.sockets].filter((s) => s.state.principal === principal).length;
        if (held >= this.readSignalLimits.socketsPerPerson) {
          socket.open = false;
          peer.close(READ_SIGNAL_CLOSE.tooMany, 'too many signal sockets for this person on this scope; poll instead');
          return { message: () => undefined, closed: () => undefined };
        }
        signals.sockets.add(socket);
        const view = sessionSocket(signals, socket);
        return {
          message: (text) => {
            if (!socket.open) return;
            if (text === 'ping') {
              peer.send('pong');
              return;
            }
            signals.session.message(view, text).catch((err: unknown) => {
              console.error('substrat: read signals could not take a message', wireFailureOf(err).code);
            });
          },
          closed: () => {
            socket.open = false;
            signals.sockets.delete(socket);
          },
        };
      },
    };
  }

  /** #4591: watch a scope's connection and give it its signal session (`runtime()`, signals on). */
  private watchScope(rt: ScopeRuntime): void {
    const raw = rt.db;
    // Built in two steps: the session's host reads the signals it belongs to.
    const signals = {
      notes: new WriteNotes(crypto.randomUUID()),
      raw,
      sockets: new Set<NodeSignalSocket>(),
      quiet: 0,
      wroteWhileQuiet: false,
    } as Omit<ScopeSignals, 'session' | 'connection'> as ScopeSignals;
    const mutable = signals as { -readonly [K in keyof ScopeSignals]: ScopeSignals[K] };
    mutable.connection = watchConnection(raw, '', {
      wrote: (tables) => this.recordingRead.exit(() => noteScopeWrite(signals, tables)),
      recording: () => this.recordingRead.getStore() ?? null,
    });
    mutable.session = new ReadSignalSession({
      on: () => this.readSignals,
      refused: () => this.scopeWorkRefusal(rt.tenantId, rt.scopeId) !== null,
      version: () => this.versionId,
      limits: () => this.readSignalLimits,
      tableOf: async (hash) => this.readTables.get(hash) ?? null,
      check: (state, reads, _entitlements, run) => this.checkWatched(rt, state, reads, run),
      clean: (at, tables) => stillClean(at, tables, signals.notes, 0),
      sharesAnswer: (operation) => this.operationSharedCheck.has(operation) && !this.guards.has(operation),
      sockets: () => [...signals.sockets].map((socket) => sessionSocket(signals, socket)),
    });
    rt.db = signals.connection.db;
    rt.signals = signals;
  }

  // -------------------------------------------------------------------------
  // Manifest-declared operation guards (K-17; engine-protocol.md §6, kernel-
  // design open question 11). Guards are keyed on OPERATIONS, never on engine
  // transitions: the kernel sees operations and must not learn engine
  // internals. They are UNCONDITIONAL gates — policy that depends on vertical
  // data stays vertical-composed glue inside the operation handler.
  // -------------------------------------------------------------------------

  /**
   * The entity a guarded operation's precondition is about (#129).
   *
   * `idFrom` is compile-checked to name an input field, and the host has already
   * parsed that input — so the field exists and has its declared type. What is
   * still possible is a field the schema lets the caller OMIT, and a precondition
   * with no row to read is not a weaker check but an absent one. Refused rather
   * than skipped: the caller sent `If-Match` and must not receive a 200 that
   * compared nothing.
   */
  private concurrencyRef(
    operation: string,
    guarded: { entity: string; idFrom: string },
    parsed: unknown,
  ): EntityRef {
    const id = (parsed as Record<string, unknown> | undefined)?.[guarded.idFrom];
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error(
        `${operation} declares concurrency over '${guarded.entity}' keyed by ` +
          `'${guarded.idFrom}', but the parsed input carries no such id — there is no ` +
          'row whose version could be compared',
      );
    }
    return { entityType: guarded.entity, entityId: id };
  }

  /** This scope's spine, read under whatever transaction the caller already opened. */
  private versionAt(rt: ScopeRuntime, ref: EntityRef): EntityVersion | null {
    const q = entityVersionQuery(ref);
    return entityVersionOf(rt.db.prepare(q.sql).all(...q.params) as EntityVersionRow[]);
  }

  private async runGuards(
    operation: string,
    ctx: OperationContext,
    input: unknown,
  ): Promise<void> {
    const declared = this.guards.get(operation);
    if (!declared) return;
    for (const guard of declared) {
      const predicate = this.predicates.get(guard.predicate);
      if (!predicate) {
        // Fail closed: a guard whose predicate cannot be resolved blocks the
        // operation. A dropped/misspelled predicate can never widen a gate.
        throw new Error(
          `unknown guard predicate: '${guard.predicate}' — declared by ${guard.declaredBy} ` +
            `before '${operation}'; no registered module contributes it (operation blocked)`,
        );
      }
      try {
        await predicate.handler(ctx, guard.config, input);
      } catch (err) {
        // #1745: a guard refusing is recorded after the rollback, as a transition is —
        // marked here, where which guard threw is still known. Always rethrown.
        markGuardRefusal(err, guard.predicate, operation);
        throw err;
      }
    }
  }

  async close(): Promise<void> {
    try {
      await this.scopeStoreLifecycle.stop();
    } finally {
      for (const rt of [...this.scopes.values()]) this.closeRuntime(rt);
      this.directory.close();
      this.owner.release();
    }
  }

  // -------------------------------------------------------------------------
  // Event dispatch (testrun spec §9.2.3): at-least-once, kernel-journaled,
  // consumers run as system-actor operations in their own transactions.
  // -------------------------------------------------------------------------

  /**
   * Run executors over this scope's outbox (K-22 §4.2) — the connector half of the
   * seam. Same at-least-once journal as consumers, keyed on a distinct delivery id
   * so an executor and a module consumer on the same event do not shadow each other.
   *
   * Runs OUTSIDE the scope's transaction, and deliberately so: the executor acts on
   * the directory, which is not part of the scope's serialization domain. The
   * atomicity that matters already happened — the event only exists because the
   * emitting transaction committed.
   *
   * **Failure is contained here (#100), three ways.** A throwing handler used to
   * escape `invoke()` after COMMIT, so a caller saw an error for work that had in
   * fact succeeded; it now records a failed attempt and returns. Failures back off
   * rather than re-running on every dispatch, so a permanently-poisoned event no
   * longer re-runs its side effects at request rate. And each event and each
   * executor is isolated, so one bad delivery cannot wedge the ones behind it —
   * which the old `ORDER BY o.id` loop did, permanently.
   *
   * At-least-once still requires idempotent handlers. Retry is the backstop, not a
   * substitute.
   */
  /**
   * #1184: the scope reads an executor's handler may make, built over `rt` directly. The
   * handler runs INSIDE this scope's actor task, so a host read that re-enqueued — the
   * public `canAssign`, `admin.entityHistory` — would wait on the task holding it.
   */
  private executorScope(rt: ScopeRuntime): ExecutorScope {
    return {
      history: async (entity, page) => readHistory({ sql: scopedSql(rt.db) }, entity, page),
      covers: (principal, roleKey, level) =>
        this.assignmentBound(asPrincipal(principalId.parse(principal)), rt.tenantId, level === 'scope' ? rt.scopeId : null, roleKey),
    };
  }

  private async dispatchExecutors(
    rt: ScopeRuntime,
    /**
     * #1525: the call this drain pass is running in, or null — PASSED, not read off
     * `rt.invocationId`, for the reason `recordDenial` states. The Cloudflare twin
     * has no ambient field to read here at all: its executors run on the coordinator
     * and journal over RPC, so the id has to travel as an argument on that side, and
     * a recorded fact whose correctness argument differs per adapter drifts.
     */
    invocationId: string | null,
    /** #1184: what each attempt did, for the emitting call's `onExecutorOutcomes`. */
    outcomes?: ExecutorOutcome[],
  ): Promise<ExecutorDrainReport> {
    const report: ExecutorDrainReport = {
      attempted: 0,
      delivered: 0,
      retrying: 0,
      deadLettered: 0,
    };
    if (this.executors.size === 0) return report;
    const lines = asyncLinePass(this.invocationLineSink);
    try {
      await this.dispatchExecutorsPass(rt, invocationId, report, lines, outcomes);
    } finally {
      lines.end();
    }
    return report;
  }

  private async dispatchExecutorsPass(
    rt: ScopeRuntime,
    invocationId: string | null,
    report: ExecutorDrainReport,
    lines: AsyncLinePass,
    outcomes: ExecutorOutcome[] | undefined,
  ): Promise<void> {
    // A request that started while live may commit after a suspension. Its outbox
    // stays due without an attempt, just as a scheduled retry does.
    if (this.scopeWorkRefusal(rt.tenantId, rt.scopeId)) {
      report.lifecycleHeld = true;
      return;
    }
    const now = new Date().toISOString();
    const scope = this.executorScope(rt);
    // #2005: a non-primary scope (a fork, a snapshot, a preview of either kind) causes no
    // outbound effects. Every executor is host code acting with platform authority — a
    // connector with the tenant's credential, a plain executor with `HostAdmin` — so its
    // deliveries are journaled terminal with the reason and the handler never runs.
    // Asked on the first due event, once per pass: most passes have none.
    let inert: boolean | undefined;
    const isInert = (): boolean => (inert ??= !this.isPrimaryInDirectory(rt.scopeId));
    for (const [id, executor] of this.executors) {
      const deliveryId = `executor:${id}`;
      // Due = never attempted, or retrying and past its next attempt time.
      // Terminal rows (next_attempt_at IS NULL) are excluded by the join.
      const rows = rt.db
        .prepare(
          `SELECT o.* FROM _substrat_outbox o
           LEFT JOIN _substrat_deliveries d
             ON d.event_id = o.id AND d.consumer_module = ?
           WHERE o.type = ? AND ${emittedHere('o.')}
             AND (d.event_id IS NULL
                  OR (d.next_attempt_at IS NOT NULL AND d.next_attempt_at <= ?))
           ORDER BY o.id`,
        )
        .all(deliveryId, executor.eventType, now) as OutboxRow[];

      for (const row of rows) {
        if (this.scopeWorkRefusal(rt.tenantId, rt.scopeId)) {
          report.lifecycleHeld = true;
          return;
        }
        report.attempted += 1;
        // #1901: this attempt's line. Its number is the one the journal records, which
        // `recordExecutorDelivery` answers — the Durable Object's RPC does the same.
        const unit = {
          kind: 'consumer' as const,
          tenantId: rt.tenantId,
          scopeId: rt.scopeId,
          invocationId: asyncInvocationId(invocationId),
          operation: deliveryId,
          eventType: executor.eventType,
          eventId: row.id,
          startedAt: Date.now(),
          versionId: this.versionId,
        };
        let event: DomainEvent;
        try {
          event = domainEventOf(row);
        } catch (err) {
          // #1636: an event that does not decode is dead-lettered for this executor at
          // once, and the handler never sees it. The decode sat above this loop's `try`,
          // so one bad row threw the executor's whole pending list on every pass. Terminal
          // on the FIRST failure, unlike a handler's: the decode is pure, of text already
          // in hand, so a retry cannot succeed — and only the decode is caught here, so a
          // handler's transient failure keeps its backoff below.
          const { attempts } = this.recordExecutorDelivery(rt, row.id, deliveryId, String(err), TERMINAL_RETRY, invocationId);
          report.deadLettered += 1;
          lines.write({ ...unit, attempt: attempts, outcome: 'dead-lettered' });
          continue;
        }
        const outcomeOf = (outcome: ExecutorOutcome['outcome'], error?: unknown): void => {
          outcomes?.push(executorOutcomeOf(id, event, outcome, error));
        };
        if (isInert()) {
          const { attempts } = this.recordExecutorDelivery(rt, row.id, deliveryId, INERT_SCOPE_REASON, TERMINAL_RETRY, invocationId);
          report.inert = (report.inert ?? 0) + 1;
          outcomeOf('inert', INERT_SCOPE_REASON);
          // Its own outcome, never `delivered`: no handler ran (#2005).
          lines.write({ ...unit, attempt: attempts, outcome: 'inert' });
          continue;
        }
        // #2055: the handler writes through a view bound to its event, never through the host.
        const caused = this.causedByView(event.id);
        try {
          let result: unknown;
          if (executor.kind === 'connector') {
            // `true`: dispatchExecutors is only ever reached from inside
            // `rt.actor.enqueue` (invoke's post-commit tail, or drainDue).
            await executor.handler(caused.connectorContext(rt, executor.timeoutMs, true, event.id), event);
          } else {
            result = await executor.handler(caused.admin, event, scope);
          }
          // #1184: a refusal is the handler's own terminal decision — journaled with its
          // reason, never retried, and listed by `executorDeadLetters` beside an exhausted one.
          const refused = isDeliveryRefusal(result) ? result : null;
          const text = refused && refusalJournalText(refused);
          const { attempts } = this.recordExecutorDelivery(
            rt, row.id, deliveryId, text, refused ? TERMINAL_RETRY : executor.retry, invocationId,
          );
          if (refused) {
            report.deadLettered += 1;
            outcomeOf('refused', refused.reason);
            lines.write({ ...unit, attempt: attempts, outcome: 'dead-lettered', error: text });
          } else {
            report.delivered += 1;
            outcomeOf('delivered');
            lines.write({ ...unit, attempt: attempts, outcome: 'delivered' });
          }
        } catch (err) {
          const { dead, attempts } = this.recordExecutorDelivery(
            rt,
            row.id,
            deliveryId,
            err instanceof Error ? (err.stack ?? err.message) : String(err),
            executor.retry,
            invocationId,
          );
          if (dead) report.deadLettered += 1;
          else report.retrying += 1;
          outcomeOf(dead ? 'dead-lettered' : 'retrying', err);
          lines.write({ ...unit, attempt: attempts, outcome: dead ? 'dead-lettered' : 'retrying', error: err });
        }
      }
    }
  }

  /**
   * Journal one executor attempt. Answers which attempt it was (#1901), and `dead` when
   * it was the last one — i.e. the delivery is now dead-lettered.
   *
   * Written AFTER the handler ran, so a crash mid-effect retries rather than
   * silently marking success. Claiming first would make delivery at-most-once and
   * lose an effect on any crash in between.
   */
  private recordExecutorDelivery(
    rt: ScopeRuntime,
    eventId: string,
    deliveryId: string,
    error: string | null,
    retry: Required<ExecutorRetryPolicy>,
    /** #1525: the call THIS attempt ran in, or null. Last, mirroring the DO's RPC. */
    invocationId: string | null,
  ): { dead: boolean; attempts: number } {
    const prior =
      (
        rt.db
          .prepare(
            'SELECT attempts FROM _substrat_deliveries WHERE event_id = ? AND consumer_module = ?',
          )
          .get(eventId, deliveryId) as { attempts: number } | undefined
      )?.attempts ?? 0;
    const attempts = prior + 1;
    const exhausted = attempts >= retry.maxAttempts;
    // Terminal on success or on exhaustion; otherwise schedule the next attempt.
    const nextAttemptAt =
      error === null || exhausted ? null : backoffAt(attempts, retry, new Date());
    rt.db
      .prepare(
        `INSERT INTO _substrat_deliveries
           (event_id, consumer_module, delivered_at, error, attempts, next_attempt_at,
            invocation_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (event_id, consumer_module) DO UPDATE SET
           delivered_at = excluded.delivered_at,
           error = excluded.error,
           attempts = excluded.attempts,
           next_attempt_at = excluded.next_attempt_at,
           -- #1525: overwritten, like the four above. The row describes the LATEST
           -- attempt, so a retry drained by a different call (or by none) must not
           -- keep claiming the call that made the first one.
           invocation_id = excluded.invocation_id`,
      )
      .run(
        eventId,
        deliveryId,
        new Date().toISOString(),
        error,
        attempts,
        nextAttemptAt,
        // #1525: the call this attempt ran in, as the caller named it.
        invocationId,
      );
    return { dead: error !== null && exhausted, attempts };
  }

  /** Whether the directory says `scopeId` is the real install (`isPrimaryScopeRow`, #2005). */
  private isPrimaryInDirectory(scopeId: ScopeId): boolean {
    return isPrimaryScopeRow(
      this.directory.prepare('SELECT kind, forked_from FROM scopes WHERE scope_id = ?').get(scopeId) as
        | { kind: string | null; forked_from: string | null }
        | undefined,
    );
  }

  async drainDue(tenantId: TenantId, scopeId: ScopeId): Promise<ExecutorDrainReport> {
    if (this.scopeWorkRefusal(tenantId, scopeId)) {
      return { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0, lifecycleHeld: true };
    }
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    // #1525: null, and honestly so — a sweep is not a call. An attempt this pass makes
    // records no invocation, which is what distinguishes it from the first attempt the
    // emitting operation's own tail made.
    return rt.actor.enqueue(() => this.dispatchExecutors(rt, null));
  }

  /** Process v0: a run of a job its module declares a process — decided by the declaration, never the row. */
  private isProcessRun(run: Pick<JobRunRow, 'module_id' | 'job'>): boolean {
    const declared = this.declaredJobs.get(run.job);
    return declared?.moduleId === run.module_id && declared.declaration.process !== undefined;
  }

  /**
   * Process v0: the starter's door for one process pass — the person's own door (`personDoor`, so
   * every lifecycle gate a request meets), marked with the pass so its writes may touch the entity
   * the run holds. A run with no starter has no door; its step refusal fails it before any invoke.
   * `as` is an approver's, for the step they approved (`pass.approval(name).scope()`).
   */
  private async processDoor(run: JobRunRow, tenantId: TenantId, scopeId: ScopeId, as?: PrincipalId, approval?: string): Promise<ScopeStub> {
    if (!run.started_by || !run.lease_owner) throw substratError('forbidden', PROCESS_NO_STARTER_NOTE);
    const starter = processStarterSubject(run.started_by);
    if (as === undefined && starter.kind === 'vertical') {
      // The kernel's `process.ts` rule 12: a process another app started by a queued call runs
      // through that app's peer door, so its admission (declared, switched on, the operation
      // allowed) is asked on every step's invoke, as on every call the app makes.
      const rt = await this.openActiveScope(tenantId, scopeId);
      return this.buildStub(
        tenantId, scopeId, rt, { kind: 'vertical-peer', caller: { vertical: starter.id, scope: starter.scope } },
        undefined, undefined, false, null, undefined, { runId: run.id, owner: run.lease_owner, approval },
      );
    }
    const row = this.directory.prepare('SELECT status FROM scopes WHERE scope_id = ?').get(scopeId) as { status: string } | undefined;
    // The person door's gates, then the same stub it builds, with the pass on it.
    const person = as ?? (run.started_by as PrincipalId);
    await this.personDoor(person, tenantId, scopeId, row?.status ?? 'unknown', undefined, undefined);
    const rt = this.runtime(tenantId, scopeId);
    // K-77 as amended 2026-12-11: the starter's steps run under the delegation the run started under,
    // re-applied here at every step (the ceiling, and the calling app at the peer door). An approver's
    // door is their own.
    const under = as === undefined ? startedUnderOf(run.started_under) : undefined;
    return this.buildStub(tenantId, scopeId, rt, asPrincipal(person), undefined, undefined, false, null, under, {
      runId: run.id,
      owner: run.lease_owner,
      approval,
    });
  }

  /**
   * Process: what a process pass needs beyond its starter's door — the approvals its job declares, an
   * approver's door, and the module's system door for compensations, each marked with the pass.
   */
  private processHooks(run: JobRunRow, tenantId: TenantId, scopeId: ScopeId): ProcessPassHooks {
    return {
      approvals: new Set(Object.keys(this.declaredJobs.get(run.job)?.declaration.process?.approvals ?? {})),
      openAs: (principal, _pass, approval) => this.processDoor(run, tenantId, scopeId, principal as PrincipalId, approval),
      openCompensation: async () => {
        if (!run.lease_owner) throw substratError('forbidden', PROCESS_NO_STARTER_NOTE);
        return this.openSystemScope(run.module_id as ModuleId, tenantId, scopeId, false, undefined, {
          runId: run.id,
          owner: run.lease_owner,
          compensation: true,
        });
      },
    };
  }

  /**
   * Process v0: the start key checked for the starter in the scope, in its own turn, and the hold's
   * expiry. Process v1: also a change the hold admitted and the deadline of a
   * run that holds nothing, off the run's terms read fresh in the scope's turn — other operations
   * write the change while the pass runs, after the claim this row was read at.
   */
  private async processStepRefusalOf(rt: ScopeRuntime, run: JobRunRow): Promise<string | null> {
    const startKey = this.declaredJobs.get(run.job)?.declaration.start.permission;
    return rt.actor.enqueue(async () => {
      const fresh = rt.db.prepare('SELECT hold_terms FROM _substrat_job_runs WHERE id = ?').get(run.id) as { hold_terms: string | null } | undefined;
      const note = await processStepRefusal(
        fresh ? { ...run, hold_terms: fresh.hold_terms } : run,
        this.clock(),
        async (starter) => startKey !== undefined &&
          (await this.checker.check(starter, startKey, { tenantId: rt.tenantId, scopeId: rt.scopeId })).allowed,
      );
      if (note !== null || run.started_under == null) return note;
      // A callback may act before its first invoke, or never invoke the scope at all.
      try {
        const via = startedUnderOf(run.started_under)?.via;
        const peers = this.peerDeclarations();
        if (via) admitPeer(switchSqlOf(rt.db), peers, peerCallerAt(peers, via), null, this.offerDeclarations());
        return null;
      } catch (error) {
        if (errorCodeOf(error) !== 'forbidden') throw error;
        return 'the calling app that started this process is no longer admitted';
      }
    });
  }

  registerJob(
    moduleId: ModuleId,
    name: string,
    handler: JobHandler,
    retry?: ExecutorRetryPolicy,
    options?: { leaseMs?: number },
  ): void {
    // #1575: the kernel's own jobs are dispatched before this registry is read.
    assertJobRegistrable(moduleId, name);
    assertLeaseMs(options?.leaseMs);
    const key = `${moduleId}/${name}`;
    if (this.jobs.has(key)) throw new Error(`job '${key}' is already registered`);
    this.jobs.set(key, { handler, retry, leaseMs: options?.leaseMs });
  }

  /**
   * D-14's in-process driver: the run store is direct SQL on the scope db.
   *
   * **The PASS stays outside the actor; every STORE OPERATION takes a turn on it.**
   * That split is the whole of the concurrency design here, and the first cut got
   * the second half wrong — it ran these statements on `rt.db` with no turn at all,
   * under a comment claiming they "interleave exactly as any other write does".
   * They do not. `invoke` opens a raw `BEGIN IMMEDIATE` on this same connection and
   * HOLDS IT ACROSS AWAITS (its guards, its handler), so a job-store statement
   * issued while some unrelated request was mid-operation landed INSIDE that
   * request's transaction — and rolled back with it. A step whose effect had
   * already happened would lose its ledger row and run a second time, for no reason
   * connected to the job at all.
   *
   * A turn each is the fix, and it keeps the property the original comment wanted:
   * a pass may take an hour, and holding the scope's lock for it would stop every
   * request on that scope, so the pass itself is never enqueued. Only the short
   * writes are. Nothing nests — a store operation never invokes, and the `invoke`s
   * a pass makes through `pass.scope()` take their own separate turns — so there is
   * no path by which this can deadlock against itself.
   */
  /**
   * `onEnded`: called after a write that ended a declared run committed its `job.run-ended` event
   * (D-85), so the drive delivers it once it is done.
   */
  /**
   * D-85, K-70: what a `job.pass-ended` written in `rt`'s scope is stamped with, or null while pass
   * records are off (`passRecords`): the job store's run writes and a subject erasure share it.
   */
  private passEndedStamp(rt: ScopeRuntime, now: string): JobPassEndedStamp | null {
    if (!this.passRecords) return null;
    const scope = this.directory.prepare('SELECT vertical FROM scopes WHERE scope_id = ?').get(rt.scopeId) as
      | { vertical: string | null }
      | undefined;
    return {
      tenantId: rt.tenantId,
      scopeId: rt.scopeId,
      now,
      mintEventId: (ms) => rt.mintEventId(ms),
      version: this.versionId,
      app: scope?.vertical || null,
    };
  }

  private jobStore(rt: ScopeRuntime, onEnded?: () => void): JobRunStore {
    const db = rt.db;
    const row = (v: unknown): JobRunRow | null => (v as JobRunRow | undefined) ?? null;
    // D-85: a declared run's end goes to the outbox in the transaction of the write that ended it.
    const runById = db.prepare('SELECT * FROM _substrat_job_runs WHERE id = ?');
    let endedHere = false;
    const readLedger = db.prepare(JOB_LEDGER_READ_SQL);
    const announceEnd = (id: string): void => {
      const ended = row(runById.get(id));
      if (!ended) return;
      const stamp = {
        tenantId: rt.tenantId,
        scopeId: rt.scopeId,
        now: now(),
        mintEventId: (ms: number) => rt.mintEventId(ms),
        version: this.versionId,
      };
      // §6 row 30: a process run's step ledger goes out first, so its end is the last word — built
      // first too, since the outbox is read in id order and the ids are minted as each event is built.
      // `jobRunLedgerOutbox` writes nothing for a run `jobRunEndedOutbox` would not announce.
      const ledger = ended.started_by ? (readLedger.all(id, JOB_STEP_RECORDS_MAX) as JobLedgerRow[]) : [];
      const records = jobRunLedgerOutbox(ended, ledger, stamp);
      const st = jobRunEndedOutbox(ended, stamp);
      if (!st) return;
      for (const rec of records) db.prepare(rec.sql).run(...rec.params);
      db.prepare(st.sql).run(...st.params);
      endedHere = true;
    };
    // The flag is read after the transaction commits, so a rolled-back end announces nothing.
    const afterCommit = <T>(fn: () => T): T => {
      endedHere = false;
      const out = fn();
      if (endedHere) onEnded?.();
      return out;
    };
    const findLive = db.prepare(
      `SELECT * FROM _substrat_job_runs
        WHERE module_id = ? AND job = ? AND instance = ? AND status = 'running'
        ORDER BY id DESC LIMIT 1`,
    );
    const insertRun = db.prepare(
      `INSERT INTO _substrat_job_runs
         (id, module_id, job, instance, payload, status, cursor, counters, attempts,
          last_error, started_at, updated_at, next_attempt_at, ended_at, subject_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    // A compare-and-set on `running` (#1632) and on the pass's lease (#2034): a pass that
    // outlived an erasure, or lost its run to a takeover, must not write back over it. The
    // kernel's statement, so both adapters hold the same line.
    const patchRun = db.prepare(JOB_RUN_PATCH_SQL);
    const patchArgs = (id: string, p: JobRunPatch, owner: string) =>
      [p.status, p.cursor, p.counters, p.attempts, p.lastError, p.updatedAt, p.nextAttemptAt, p.endedAt, id, owner] as const;
    const beganAt = db.prepare('SELECT lease_began_at FROM _substrat_job_runs WHERE id = ?');
    const beginRun = db.prepare(JOB_RUN_BEGIN_SQL);
    const missRun = db.prepare(JOB_RUN_MISS_SQL);
    const missSettle = db.prepare(JOB_RUN_MISS_SETTLE_SQL);
    // #2042 r4: every lease time is this host's clock as the statement runs, inside its turn —
    // never a time the drive computed, which a skew or a wait in the queue would make wrong.
    const now = (): string => this.clock();
    const plus = (at: string, ms: number): string => new Date(Date.parse(at) + ms).toISOString();
    const claimRun = db.prepare(JOB_RUN_CLAIM_SQL);
    const renewRun = db.prepare(JOB_RUN_RENEW_SQL);
    const recordStepRow = db.prepare(JOB_STEP_RECORD_SQL);
    // §6 row 30: an ended process keeps its ledger, the record of who acted.
    const dropSteps = db.prepare(JOB_STEPS_DROP_SQL);
    // D-85: the pass record rides on the run writes; with no open record each changes nothing.
    const openPassRow = db.prepare(JOB_PASS_OPEN_SQL);
    const stampPass = db.prepare(JOB_PASS_STAMP_SQL);
    // D-85, K-70: a pass record's close (and its loss at a takeover) announced as `job.pass-ended`,
    // in the transaction of the run write that ends it, while the switch is on (`job-pass-ledger.ts`).
    const passRecords = this.passRecords;
    const passDb: JobPassSql = {
      all: (sql, params) => db.prepare(sql).all(...params) as Record<string, unknown>[],
      run: (sql, params) => db.prepare(sql).run(...params).changes,
    };
    const passStamp = (): JobPassEndedStamp | null => this.passEndedStamp(rt, now());
    const endPass = (id: string, owner: string, outcome: 'committed' | 'failed'): void => {
      const stamp = passStamp();
      if (closeJobPass(passDb, { runId: id, owner, outcome, at: now() }, stamp) > 0 && stamp) endedHere = true;
    };
    const stepRow = db.prepare(
      'SELECT step, result, attempts, last_error FROM _substrat_job_steps WHERE run_id = ? AND step = ?',
    );
    // `db.transaction` on better-sqlite3 runs its body SYNCHRONOUSLY inside a real
    // SQLite transaction, so nothing — not another turn of the event loop, not
    // another caller of this host — can interleave between the read and the write.
    // That is what makes the two operations below atomic rather than merely ordered.
    const startOrJoinTx = db.transaction((key: JobRunKey, r: JobRunRow): JobRunRow => {
      const live = row(findLive.get(key.moduleId, key.job, key.instance));
      if (live) return live;
      insertRun.run(
        r.id, r.module_id, r.job, r.instance, r.payload, r.status, r.cursor, r.counters,
        r.attempts, r.last_error, r.started_at, r.updated_at, r.next_attempt_at, r.ended_at, r.subject_id ?? null,
      );
      return r;
    });
    const commitPassTx = db.transaction((id: string, p: JobRunPatch, owner: string): boolean => {
      // #2034: the ledger goes only with a patch that applied — a stale holder's commit must
      // not empty the ledger of the pass that took the run over.
      if (patchRun.run(...patchArgs(id, p, owner)).changes === 0) return false;
      endPass(id, owner, 'committed');
      if (p.status !== 'running') announceEnd(id);
      // After the end is announced (§6 row 30): the announcement reads the steps this drops.
      dropSteps.run(id, id);
      return true;
    });
    const patchTx = db.transaction((id: string, p: JobRunPatch, owner: string): boolean => {
      if (patchRun.run(...patchArgs(id, p, owner)).changes === 0) return false;
      // A pass's end that is not a commit is its failure (`failOutcome`).
      endPass(id, owner, 'failed');
      if (p.status !== 'running') announceEnd(id);
      return true;
    });
    // #2034: the claim, and whether it took over a lease, read in the same transaction.
    const claimTx = db.transaction((id: string, owner: string, leaseMs: number): JobRunClaim | null => {
      // #2042 r2, r4: a takeover is charged only when the lease it takes had BEGUN its pass.
      const before = beganAt.get(id) as { lease_began_at: string | null } | undefined;
      const at = now();
      const claimed = row(claimRun.get(owner, plus(at, leaseMs), at, JOB_LEASE_EXPIRED_NOTE, id, at));
      // D-85: a pass the claim took the run from vanished; its record closes as lost, announced.
      const stamp = claimed && passStamp();
      if (stamp && loseVanishedJobPasses(passDb, id, owner, stamp) > 0) endedHere = true;
      return claimed && { run: claimed, takeover: (before?.lease_began_at ?? null) !== null };
    });
    // #2042 r3, r4: an admission miss — the relative count, then the backoff or failure it calls for.
    const missTx = db.transaction((id: string, owner: string, note: string) => {
      const at = now();
      const counted = missRun.get(at, id, owner) as { admission_misses: number } | undefined;
      if (!counted) return null;
      const o = admissionMissOutcome(counted.admission_misses, at, note);
      const settled = missSettle.run(o.status, o.nextAttemptAt, o.endedAt, o.lastError, id, counted.admission_misses).changes > 0;
      if (settled && o.status === 'failed') announceEnd(id);
      return { misses: counted.admission_misses, failed: o.status === 'failed' };
    });
    const recordStepTx = db.transaction(
      (runId: string, name: string, result: string | null, attempts: number, lastError: string | null,
        at: string, owner: string, leaseMs: number): boolean => {
        const stamp = now();
        if (renewRun.run(plus(stamp, leaseMs), runId, owner).changes === 0) return false;
        stampPass.run(stamp, runId, owner);
        recordStepRow.run(runId, name, result, attempts, lastError, at, runId, owner);
        return true;
      },
    );
    // #2034: a step boundary renews the lease (and stamps an open pass record), in one transaction.
    const beginStepTx = db.transaction((runId: string, name: string, owner: string, leaseMs: number) => {
      const stamp = now();
      if (renewRun.run(plus(stamp, leaseMs), runId, owner).changes === 0) return { held: false, row: null };
      stampPass.run(stamp, runId, owner);
      return { held: true, row: (stepRow.get(runId, name) as JobStepRow | undefined) ?? null };
    });
    // Every store operation takes its own short turn on the scope actor, so no
    // statement here can land inside an `invoke`'s open transaction. `turn` is the
    // one place that happens; adding a method without it reintroduces the bug.
    const turn = <T>(fn: () => T): Promise<T> => rt.actor.enqueue(fn);
    return {
      startOrJoin: (key: JobRunKey, r: JobRunRow) => turn(() => startOrJoinTx(key, r)),
      claim: (id: string, owner: string, leaseMs: number) => turn(() => afterCommit(() => claimTx(id, owner, leaseMs))),
      // #2042 r4: BEGIN, the commitment point, judged by this host's clock as it runs.
      begin: (id: string, owner: string, marginMs: number) =>
        turn(() => {
          const at = now();
          return beginRun.run(at, id, owner, plus(at, marginMs)).changes > 0;
        }),
      miss: (id: string, owner: string, note: string) => turn(() => afterCommit(() => missTx(id, owner, note))),
      // #1834: the drive's one snapshot — keys only, in the order runs became due.
      dueKeys: (now: string, max: number) =>
        turn(() => db
          .prepare(
            `SELECT id, module_id, job FROM _substrat_job_runs
              WHERE status = 'running' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
              ORDER BY ${JOB_RUN_DUE_AT}, id LIMIT ?`,
          )
          .all(now, max) as JobDueKey[]),
      list: (filter: JobRunFilter) => turn(() => {
        const where: string[] = [];
        const params: SqlValue[] = [];
        for (const [column, value] of [
          ['module_id', filter.moduleId],
          ['job', filter.job],
          ['instance', filter.instance],
          ['status', filter.status],
        ] as const) {
          if (value !== undefined) {
            where.push(`${column} = ?`);
            params.push(value);
          }
        }
        params.push(jobRunListLimit(filter.limit));
        return db
          .prepare(
            `SELECT * FROM _substrat_job_runs
             ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
             ORDER BY id DESC LIMIT ?`,
          )
          .all(...params) as JobRunRow[];
      }),
      patch: (id: string, p: JobRunPatch, owner: string) => turn(() => afterCommit(() => patchTx(id, p, owner))),
      commitPass: (id: string, p: JobRunPatch, owner: string) => turn(() => afterCommit(() => commitPassTx(id, p, owner))),
      // #2034: a step boundary renews the lease; a pass that lost it reads nothing.
      beginStep: (runId: string, name: string, owner: string, leaseMs: number) =>
        turn(() => beginStepTx(runId, name, owner, leaseMs)),
      recordStep: (
        runId: string,
        name: string,
        result: string | null,
        attempts: number,
        lastError: string | null,
        at: string,
        owner: string,
        leaseMs: number,
      ) =>
        // Only while the run is still `running` (#1632) and this pass holds it (#2034), renewing
        // the lease in the same transaction — see `JOB_STEP_RECORD_SQL`.
        turn(() => recordStepTx(runId, name, result, attempts, lastError, at, owner, leaseMs)),
      // D-85: off, nothing is written and the pass starts, as before the record existed.
      openPass: (open: JobPassOpen) =>
        turn(() => {
          if (!passRecords) return true;
          const at = now();
          return openPassRow.run(open.id, open.runtime, open.instanceType, at, at, open.runId, open.owner).changes > 0;
        }),
      listPasses: (page: JobPassPage) => turn(() => db.prepare(JOB_PASS_LIST_SQL).all(...jobPassPageArgs(page)) as JobPassRow[]),
      // D-85, K-70: off, nothing is counted (no record is open to count it on).
      recordPassEgress: (runId: string, owner: string, host: string, bytes: number, requests?: number) =>
        turn(() => passRecords && recordJobPassEgress(passDb, runId, owner, host, bytes, requests)),
    };
  }

  /**
   * The extraction job's adapter half (#1575): the record and the bytes with no permission
   * gate — extraction is the kernel's own derivation, and the person-facing gate is at
   * search — and the outcome written in a turn of its own, like every job store write.
   */
  private attachmentTextHandler(rt: ScopeRuntime): JobHandler {
    return attachmentTextJob(
      {
        record: (attachmentId) =>
          rt.actor.enqueue(() => {
            const row = rt.db.prepare('SELECT * FROM _substrat_attachments WHERE id = ?').get(attachmentId) as
              | AttachmentRow
              | undefined;
            return row ? attachmentRecordOfRow(row) : null;
          }),
        bytes: async (record) => {
          const scope = this.directory.prepare('SELECT vertical FROM scopes WHERE scope_id = ?').get(rt.scopeId) as
            | { vertical: string | null }
            | undefined;
          const store = this.attachmentStore(rt.tenantId, scope?.vertical ?? null);
          return (await store.get(attachmentBlobKey(rt.scopeId, record.id)))?.body ?? null;
        },
        write: (attachmentId, outcome) =>
          rt.actor.enqueue(() => recordAttachmentText(spineSql(rt.db), attachmentId, outcome, this.clock())),
      },
      // K-43: the host's parsers, handed in — this adapter imports none.
      this.attachmentExtractors,
      this.attachmentTextBounds,
    );
  }

  async startJobRun(
    tenantId: TenantId,
    scopeId: ScopeId,
    input: StartJobRunInput,
  ): Promise<JobRun> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    return jobRunOf(await startJobRun(this.jobStore(rt), input, ulid, this.clock));
  }

  async runDueJobs(
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: { maxPasses?: number; limit?: number },
  ): Promise<JobDriveReport> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    // #1575: the kernel's extraction jobs are this host's own, bound to this scope — no
    // deployment registers them, and none can shadow them. The backfill starts here, on
    // the drive, so a scope's first request never pays for attachments that predate it.
    // The recheck likewise, in the same turn, once per change of extractor set: what an older
    // set recorded `unsupported` and this one reads is queued again (`startAttachmentTextRecheck`).
    const extractorSet = attachmentExtractorSetKey(this.attachmentExtractors);
    await rt.actor.enqueue(() => {
      startAttachmentTextBackfill(spineSql(rt.db), ulid(), this.clock());
      startAttachmentTextRecheck(spineSql(rt.db), extractorSet, ulid(), this.clock());
    });
    const kernelJobs = {
      [ATTACHMENT_TEXT_JOB]: this.attachmentTextHandler(rt),
      [ATTACHMENT_TEXT_BACKFILL_JOB]: attachmentTextBackfillJob({
        queueBatch: (after) =>
          rt.actor.enqueue(() =>
            rt.db.transaction(() => queueAttachmentTextBackfill(spineSql(rt.db), after, ulid, this.clock()))(),
          ),
      }),
      [ATTACHMENT_TEXT_RECHECK_JOB]: attachmentTextRecheckJob(
        {
          page: (after) => rt.actor.enqueue(() => readAttachmentTextRecheckPage(spineSql(rt.db), after)),
          requeue: (ids) =>
            rt.actor.enqueue(() =>
              rt.db.transaction(() => requeueUnsupportedAttachmentText(spineSql(rt.db), ids, ulid, this.clock()))(),
            ),
        },
        this.attachmentExtractors,
      ),
    };
    let ended = false;
    const report = await runDueJobRuns({
      store: this.jobStore(rt, () => {
        ended = true;
      }),
      handlerFor: (run) =>
        kernelJobFor(run, kernelJobs) ??
        // D-85 (#3752): a container placement hands the pass off; its end comes back through the door.
        containerPassRegistration(this.containerPasses, run, {
          tenantId,
          scopeId,
          // D-85: the pass record, behind `passRecords`.
          ...(this.passRecords ? { record: this.jobStore(rt) } : {}),
          door: async (ticket) => ({
            store: this.jobStore(rt, () => {
              void rt.actor.enqueue(async () => {
                await this.dispatch(rt, null);
                await this.dispatchExecutors(rt, null);
                await this.handOffCommitted(rt);
              });
            }),
            ticket,
            now: this.clock,
            files: () => this.systemAttachments(ticket.moduleId, tenantId, scopeId),
          }),
        }) ??
        this.jobs.get(`${run.module_id}/${run.job}`),
      // D-85: a declared job's run with no handler here fails on its record instead of waiting forever.
      declared: (run) => this.declaredJobs.get(run.job)?.moduleId === run.module_id,
      now: this.clock,
      // Process v0: a process run acts as the person who started it, through their door, re-checked.
      openScope: (run) =>
        this.isProcessRun(run) ? this.processDoor(run, tenantId, scopeId) : this.openSystemScope(run.module_id as ModuleId, tenantId, scopeId, false),
      stepRefusal: (run) => (this.isProcessRun(run) ? () => this.processStepRefusalOf(rt, run) : undefined),
      process: (run) => (this.isProcessRun(run) ? this.processHooks(run, tenantId, scopeId) : undefined),
      openSystemScope: (run) => this.openSystemScope(run.module_id as ModuleId, tenantId, scopeId, false),
      // #3443: the run's module's files, through the same gate `getSystemAttachments` opens.
      openAttachments: (run) => this.systemAttachments(run.module_id as ModuleId, tenantId, scopeId),
      maxPasses: options?.maxPasses,
      limit: options?.limit,
    });
    // D-85: a run that ended wrote `job.run-ended`; it reaches this scope's consumers now, as a
    // settle's outcome event does.
    if (ended) {
      await rt.actor.enqueue(async () => {
        await this.dispatch(rt, null);
        await this.dispatchExecutors(rt, null);
        await this.handOffCommitted(rt);
      });
    }
    return report;
  }

  async jobRuns(
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: JobRunFilter,
  ): Promise<JobRun[]> {
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    return (await this.jobStore(rt).list(filter ?? {})).map(jobRunOf);
  }

  async jobPasses(tenantId: TenantId, scopeId: ScopeId, page?: JobPassPage): Promise<JobPass[]> {
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    return (await this.jobStore(rt).listPasses!(page ?? {})).map(jobPassOf);
  }

  async dispatchConnector(
    tenantId: TenantId,
    scopeId: ScopeId,
    handler: ConnectorHandler,
    event: DomainEvent,
    options?: { timeoutMs?: number },
  ): Promise<void> {
    // The platform half of a routed `connector:<provider>` intent (#574 phase 3): run
    // ONE delivery with this host's directory, credentials and egress, no journal — the
    // intent row the caller settles is the journal. This adapter always holds its own
    // directory, so a node control plane can drain routed intents exactly as the
    // Cloudflare one does; the context build is the same one `dispatchExecutors` hands
    // an in-process connector.
    const refusal = this.scopeWorkRefusal(tenantId, scopeId, true);
    if (refusal) throw substratError('conflict', refusal, { reason: SCOPE_GATE_REASONS.notActive });
    const rt = this.runtime(tenantId, scopeId);
    // `false`: this path deliberately does NOT enqueue, so nothing is held and
    // the connection's reads take an ordinary serialized turn. Built on a view bound to
    // the event, so its admin rows carry it and nothing else the host serves does (#2055).
    await handler(this.causedByView(event.id).connectorContext(rt, options?.timeoutMs ?? 30_000, false, event.id), event);
  }

  /**
   * The scope's own answer to "what may this connection do here" (#726 gap 1) — read
   * from the delivered `connection:<id>` tuples, which is the same row the checker
   * walks, so this cannot disagree with what would be enforced.
   *
   * Live only: a tombstoned tuple (K-21) and one past `expires_at` are both unenforced,
   * and reporting either would make the read a worse answer than no read at all.
   */
  async connectionGrantsInScope(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ProjectedConnectionGrant[]> {
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    const now = new Date().toISOString();
    // BOTH tuple stores, because a scope check consults both: rule 2 inheritance means
    // a tenant-level grant (`grantToConnection` with `scopeId: null`) is enforced here
    // exactly as a scope-level one is. Reading only the scope's own table would answer
    // "not granted" where the checker answers allow — a read-back that disagrees with
    // enforcement is worse than none, since it is the read an operator would trust. GLOB,
    // not LIKE (#1869): case-sensitive, as the checker's match is.
    const rows = [
      ...(this.readDb(rt)
        .prepare(
          `SELECT subject, relation, expires_at FROM _substrat_tuples
           WHERE subject GLOB 'connection:*' AND relation GLOB 'granted:*'
             AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .all(now) as TupleReadRow[]),
      ...(this.directory
        .prepare(
          `SELECT subject, relation, expires_at FROM _substrat_tenant_tuples
           WHERE tenant_id = ? AND subject GLOB 'connection:*' AND relation GLOB 'granted:*'
             AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .all(tenantId, now) as TupleReadRow[]),
    ].sort((a, b) => a.subject.localeCompare(b.subject) || a.relation.localeCompare(b.relation));
    return rows.map((r) =>
      projectedConnectionGrant.parse({
        connectionId: r.subject.slice('connection:'.length),
        permission: r.relation.slice('granted:'.length),
        ...(r.expires_at ? { expiresAt: r.expires_at } : {}),
      }),
    );
  }

  migrationFrontier(): MigrationFrontier {
    let total = 0;
    for (const mod of this.modules.values()) total += mod.migrations.length;
    return { total };
  }

  /**
   * The reconciliation sweep's wake + retry (kernel-design §5.3, #49). Reuses
   * `applyPendingMigrations` — the one place migrations apply, so the journal,
   * the directory projection and the attempt counter behave exactly as a lazy
   * wake — but converts the outcome to a structured result: the sweep reports
   * and backs off, it does not catch exceptions to guess at states. The wake
   * paths (`getScope`, `invoke`) keep their throw, so operations on a failed
   * scope still fail closed.
   */
  async migrateScope(tenantId: TenantId, scopeId: ScopeId): Promise<MigrateScopeOutcome> {
    const row = this.directory
      .prepare('SELECT tenant_id, status FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { tenant_id: string; status: string } | undefined;
    // K-3: a scope under another tenant is indistinguishable from one that does not exist.
    if (!row || row.tenant_id !== tenantId) {
      throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    // `provisioning` allowed — a scope stuck there on a failed migration is a
    // sweep target. Suspended/archived are deliberate states; not disturbed.
    if (row.status !== 'active' && row.status !== 'provisioning') {
      throw substratError('conflict', `scope not migratable (status: ${row.status}): ${scopeId}`);
    }
    const rt = this.runtime(tenantId, scopeId);
    // Nothing pending FOR THIS HOST → noop, and deliberately no state write: a
    // host that does not run the scope's modules must never clear (or overwrite)
    // a failure recorded by the deployment that does.
    // A scope that applied different SQL (#2066) is not a noop: the pass below fails it.
    const plan = await planMigrations(this.modulesOf(rt.scopeId), rt.appliedMigrations);
    const pending = plan.pending.length > 0 || plan.diverged !== undefined;
    // #2090: with nothing pending, the pass still checks and repairs what the kernel derived —
    // the one way a scope stripped before that check existed is ever put right.
    if (!pending) rt.derivedRepaired = false;
    try {
      await this.applyPendingMigrations(rt, plan);
      if (!pending) return { status: 'noop' };
      return { status: 'migrated', schemaVersion: String(rt.appliedMigrations.size) };
    } catch {
      // `applyPendingMigrations` already projected the failure (finally-path);
      // read back what it recorded rather than re-deriving it here.
      const f = this.directory
        .prepare(
          'SELECT migration_failed_version, migration_error FROM scopes WHERE scope_id = ?',
        )
        .get(scopeId) as
        | { migration_failed_version: string | null; migration_error: string | null }
        | undefined;
      return {
        status: 'failed',
        failure: {
          version: f?.migration_failed_version ?? 'unknown',
          error: f?.migration_error ?? 'migration failed',
        },
      };
    }
  }

  async executorDeadLetters(tenantId: TenantId, scopeId: ScopeId): Promise<ExecutorDeadLetter[]> {
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    const rows = this.readDb(rt)
      .prepare(
        `SELECT d.event_id, d.consumer_module, d.attempts, d.error, d.delivered_at, o.type
         FROM _substrat_deliveries d
         JOIN _substrat_outbox o ON o.id = d.event_id
         WHERE d.consumer_module LIKE 'executor:%'
           AND d.error IS NOT NULL
           AND d.next_attempt_at IS NULL
         ORDER BY d.event_id`,
      )
      .all() as {
      event_id: string;
      consumer_module: string;
      attempts: number;
      error: string;
      delivered_at: string;
      type: string;
    }[];
    return rows.map((r) => ({
      eventId: r.event_id,
      executorId: r.consumer_module.slice('executor:'.length),
      eventType: r.type,
      attempts: r.attempts,
      error: r.error,
      lastAttemptAt: r.delivered_at,
    }));
  }

  async listPlatformRequests(tenantId: TenantId, scopeId: ScopeId): Promise<PlatformRequestEntry[]> {
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    const rows = this.readDb(rt)
      .prepare(
        `SELECT ${PLATFORM_REQUEST_COLUMNS}
           FROM _substrat_platform_requests WHERE status = 'pending' ORDER BY id`,
      )
      .all() as PlatformRequestRawRow[];
    // Tolerant (#1588, #1637): an undecodable row comes back naming why, never throws for the list.
    return rows.map(platformRequestOf);
  }

  async listPlatformRequestPage(tenantId: TenantId, scopeId: ScopeId, after: string | null): Promise<PlatformRequestPage> {
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    const db = this.readDb(rt);
    const page = readPendingPlatformRequestPage((sql, ...params) => db.prepare(sql).all(...params), after);
    return { requests: page.rows.map(platformRequestOf), next: page.next, pending: page.pending };
  }

  async getPendingPlatformRequest(tenantId: TenantId, scopeId: ScopeId, id: string): Promise<PlatformRequestEntry | null> {
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    const db = this.readDb(rt);
    const row = readPendingPlatformRequest((sql, ...params) => db.prepare(sql).all(...params), id);
    return row ? platformRequestOf(row) : null;
  }

  async listPlatformRequestHistory(
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: PlatformRequestFilter,
  ): Promise<PlatformRequestEntry[]> {
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    const q = platformRequestHistoryQuery(filter);
    return (this.readDb(rt).prepare(q.sql).all(...q.params) as PlatformRequestRawRow[]).map(
      platformRequestOf,
    );
  }

  async settlePlatformRequest(
    tenantId: TenantId,
    scopeId: ScopeId,
    id: PlatformRequestId,
    outcome: PlatformRequestSettle,
  ): Promise<void> {
    const rt = this.runtime(tenantId, scopeId);
    await this.applyPendingMigrations(rt);
    await rt.actor.enqueue(async () => {
      // The kernel's one settle (#2102): compare-and-set on `pending` (#1600 review), and the
      // outcome event written in the same transaction, only by the settle that moved the row.
      rt.db.transaction(() =>
        settlePlatformRequestIn(switchSqlOf(rt.db), id, outcome, {
          tenantId: rt.tenantId,
          scopeId: rt.scopeId,
          now: new Date().toISOString(),
          mintEventId: (ms) => rt.mintEventId(ms),
          version: this.versionId,
        }),
      )();
      // What the event announces reaches this scope's consumers and executors in the same
      // tail, as an import's events do. A settle that wrote none has nothing to deliver.
      if (outcome.event) {
        await this.dispatch(rt, null);
        await this.dispatchExecutors(rt, null);
      }
      // K-74: the settle's outcome event, and what its consumers emitted (never throws).
      await this.handOffCommitted(rt);
    });
  }

  /**
   * K-74: hand off what the scope's commits left to its delivery broker, past the scope's marks, and
   * move the marks over what the broker acknowledged. Runs inside the actor task after a commit, as
   * the dispatch does. Never throws: a handoff that fails is retried by the next commit, or by
   * `retryHandoffs`, and the broker drops what it already holds.
   */
  private async handOffCommitted(
    rt: ScopeRuntime,
    /** #3474: the invocation whose commit this follows, and its trace: its own rows carry the trace. */
    commit?: { invocationId: string | null; traceId: string | null },
  ): Promise<void> {
    if (!this.deliveryBroker) return;
    const ids = { tenantId: rt.tenantId, scopeId: rt.scopeId };
    const key = `${rt.tenantId}/${rt.scopeId}`;
    // A5 (#3471): under `by-mode`, only while the scope's mode is on, and under it.
    const mode = this.deliveryModes.get(key);
    if (this.deliveryHandoff === 'by-mode' && !mode) return;
    // #3639 (D-83): to the broker of the scope's environment, or to none: a preview or a fork, and an
    // environment nobody gave connections of its own, hand off nothing, as a hosted one is told `off`.
    const environment = deliveryEnvironmentIn(switchSqlOf(this.directory), rt.tenantId, rt.scopeId);
    if (environment === null) return;
    this.handoffEnvironments.set(key, environment);
    const options: HandOffOptions = mode
      ? {
          mode: 'live',
          // A6 (#3472): the lake is the broker's, so each event is also owed the lake receiver.
          ...(mode.lake ? { lake: true } : {}),
          // K-74: the relay is owed each event too, where the broker has one.
          ...(mode.relay ? { relay: true } : {}),
        }
      : {};
    // K-74: events owed no receiver are not handed off; the mark moves past them (`pastUnowedEvents`).
    const events = eventsOwed(options);
    /** #3474: the round now with the broker, so a throw reports what it tried. */
    let inFlight: { sent: BrokerMessage[]; startedAt: number } | null = null;
    try {
      const broker = this.deliveryBroker({ ...ids, environment });
      let marks = this.handoffMarks.get(key) ?? (await broker.marks(rt.tenantId, rt.scopeId));
      if (!events) marks = pastUnowedEvents(marks, (rt.db.prepare(NEWEST_EVENT_SQL).get() as { id: string } | undefined)?.id);
      // A backlog larger than one batch follows in the next round; bounded, so a commit never spins.
      for (let round = 0; round < 20; round++) {
        const sent = handoffQueries(marks, undefined, events).flatMap((q) =>
          messagesOf(q.kind, rt.db.prepare(q.sql).all(...q.params) as Record<string, unknown>[], ids, commit, this.senders),
        );
        if (sent.length === 0) break;
        inFlight = { sent, startedAt: Date.now() };
        const answer = await broker.handOff(sent, options);
        const next = advanceMarks(marks, sent, answer);
        this.reportHandoffRound(rt, inFlight, handoffOutcome(sent, answer), environment);
        inFlight = null;
        // An answer that acknowledges nothing new: stop; the next commit or `retryHandoffs` tries again.
        if (next.event === marks.event && next.intent === marks.intent) break;
        marks = next;
        this.handoffMarks.set(key, marks);
      }
      this.handoffMarks.set(key, marks);
    } catch (err) {
      if (inFlight) this.reportHandoffRound(rt, inFlight, 'failed', environment);
      console.error('substrat: delivery handoff failed; the next commit retries it', err);
    }
  }

  /**
   * #3639: the broker a scope's messages went to: the environment the directory says the scope belongs
   * to (`environmentOfScopeIn`, which does not follow its effects, so it outlives a restart and an
   * environment taken back to none), else the one this host last handed off to, else production's (a
   * scope that never handed off holds nothing in any). Only with `deliveryBroker` given.
   */
  private brokerOfScope(tenantId: TenantId, scopeId: ScopeId): DeliveryBroker {
    const environment =
      environmentOfScopeIn(switchSqlOf(this.directory), tenantId, scopeId) ??
      this.handoffEnvironments.get(`${tenantId}/${scopeId}`) ??
      PRODUCTION_ENVIRONMENT;
    return this.deliveryBroker!({ tenantId, scopeId, environment });
  }

  /** #3474: one point per handoff round, when `brokerTelemetry` is given. */
  private reportHandoffRound(
    rt: ScopeRuntime,
    round: { sent: BrokerMessage[]; startedAt: number },
    outcome: 'acked' | 'partial' | 'failed',
    /** #3639: the environment whose broker the round went to; production's names none. */
    environment: string,
  ): void {
    const t = this.brokerTelemetry;
    if (!t) return;
    const ids = { tenantId: rt.tenantId, scopeId: rt.scopeId };
    // Telemetry never fails the handoff it follows: the harness's `appOf` may throw.
    try {
      reportHandoff(
        t.sink,
        { ...ids, app: t.appOf(ids), ...(environment === PRODUCTION_ENVIRONMENT ? {} : { environment }) },
        { ...round, outcome, at: Date.now(), traceId: traceIdOf(currentTraceparent()) },
      );
    } catch (err) {
      console.error('substrat: delivery telemetry failed; the handoff continues', err);
    }
  }

  /**
   * B18 (K-74): whether this scope's pending-intent cap gives way to the broker-live ceiling, by the kernel's one rule over
   * what this host holds: its switch, its broker, the scope's mode and the environment its handoff
   * goes to (`deliveryEnvironmentIn`, the directory's read the handoff makes). A scope that hands off
   * nothing (a preview, a fork) keeps the cap.
   */
  private intentCapsLiftedFor(rt: ScopeRuntime): boolean {
    const mode = this.deliveryModes.has(`${rt.tenantId}/${rt.scopeId}`) ? 'live' : null;
    if (!this.intentCaps || !this.deliveryBroker || mode !== 'live') return false;
    const environment = deliveryEnvironmentIn(switchSqlOf(this.directory), rt.tenantId, rt.scopeId);
    if (environment === null) return false;
    return intentCapsLifted({
      switched: this.intentCaps,
      broker: true,
      mode,
      environment: environment === PRODUCTION_ENVIRONMENT ? null : environment,
    });
  }

  /**
   * A5 (#3471): the delivery mode for one scope, as a hosted scope's control plane answers it. Going
   * on from off seeds the handoff at what the scope holds now, so nothing committed while it was off
   * is handed off. Off stops the handoff. Only under
   * `deliveryHandoff: 'by-mode'` does it decide what is handed off; it is recorded either way.
   */
  async applyDeliveryMode(
    tenantId: TenantId,
    scopeId: ScopeId,
    mode: DeliveryMode,
    /** A6 (#3472): the lake is the broker's for this scope (`DELIVERY_BROKER_LAKE`); kept only beside live. */
    lake?: boolean,
    /** K-74: the scope's events go to its app's relay as well (`DELIVERY_BROKER_RELAY`); kept only beside live. */
    relay?: boolean,
  ): Promise<void> {
    const key = `${tenantId}/${scopeId}`;
    const rt = await this.openActiveScope(tenantId, scopeId);
    const owned = mode === 'live' && lake === true;
    const relayed = mode === 'live' && relay === true;
    await rt.actor.enqueue(async () => {
      const prior = this.deliveryModes.get(key);
      if (mode === 'off') {
        this.deliveryModes.delete(key);
        return;
      }
      if (prior) {
        prior.lake = owned;
        prior.relay = relayed;
        return;
      }
      const newest = (sql: string) => (rt.db.prepare(sql).get() as { id: string } | undefined)?.id;
      const seed: HandoffMarks = {};
      const event = newest(`SELECT id FROM _substrat_outbox WHERE ${emittedHere()} ORDER BY id DESC LIMIT 1`);
      const intent = newest(`SELECT id FROM _substrat_platform_requests WHERE ${emittedHere()} ORDER BY id DESC LIMIT 1`);
      if (event) seed.event = event;
      if (intent) seed.intent = intent;
      const known = this.handoffMarks.get(key) ?? {};
      this.handoffMarks.set(key, {
        ...((known.event ?? '') > (seed.event ?? '') ? { event: known.event } : seed.event ? { event: seed.event } : {}),
        ...((known.intent ?? '') > (seed.intent ?? '') ? { intent: known.intent } : seed.intent ? { intent: seed.intent } : {}),
      });
      this.deliveryModes.set(key, { lake: owned, relay: relayed });
      await this.handOffCommitted(rt);
    });
  }

  /** A5: an intent's state, for a broker's live receiver. */
  async intentDeliveryState(tenantId: TenantId, scopeId: ScopeId, id: string): Promise<IntentState> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const q = intentStateQuery(id);
    return intentStateOf(rt.db.prepare(q.sql).all(...q.params) as { status?: unknown }[]);
  }

  /** A6 (#3472): whether one event is in the lake yet, for a broker's lake receiver. */
  async eventLakeState(tenantId: TenantId, scopeId: ScopeId, id: string): Promise<EventLakeState> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    const q = eventLakeStateQuery(id);
    return eventLakeStateOf(rt.db.prepare(q.sql).all(...q.params) as { drained_at?: unknown }[]);
  }

  /**
   * K-74: hand off again whatever a scope's earlier handoff left unacknowledged — the pure host's
   * stand-in for the scope alarm that retries it on the Durable Object. Runs in the scope's actor.
   */
  async retryHandoffs(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    const rt = await this.openActiveScope(tenantId, scopeId);
    await rt.actor.enqueue(() => this.handOffCommitted(rt));
  }

  private async dispatch(
    rt: ScopeRuntime,
    /**
     * #1525: the call this drain is running in, or null — PASSED, for the reason
     * `dispatchExecutors` states. Every round of the loop belongs to it: a consumer's
     * own emit is delivered in the same tail, so the whole cascade is one call's work.
     */
    invocationId: string | null,
  ): Promise<void> {
    // #1901: one line per delivery, capped per drain.
    const lines = asyncLinePass(this.invocationLineSink);
    try {
      await this.dispatchRounds(rt, invocationId, lines);
    } finally {
      lines.end();
    }
  }

  private async dispatchRounds(rt: ScopeRuntime, invocationId: string | null, lines: AsyncLinePass): Promise<void> {
    for (let round = 0; round < 50; round++) {
      let deliveredAny = false;
      for (const mod of this.modulesOf(rt.scopeId)) {
        for (const consumer of mod.consumers) {
          const rows = rt.db
            .prepare(
              `SELECT * FROM _substrat_outbox o
               WHERE o.type = ? AND ${emittedHere('o.')}
                 AND NOT EXISTS (
                   SELECT 1 FROM _substrat_deliveries d
                   WHERE d.event_id = o.id AND d.consumer_module = ?
                 )
               ORDER BY o.id`,
            )
            .all(consumer.eventType, mod.id) as OutboxRow[];
          for (const row of rows) {
            // #1901: this delivery's line — the call's id when it runs in one, else its own.
            const unit = {
              kind: 'consumer' as const,
              tenantId: rt.tenantId,
              scopeId: rt.scopeId,
              invocationId: asyncInvocationId(invocationId),
              operation: mod.id,
              eventType: consumer.eventType,
              eventId: row.id,
              // A module consumer is tried once: a throw dead-letters it (v0).
              attempt: 1,
              startedAt: Date.now(),
              versionId: this.versionId,
            };
            let event: DomainEvent;
            try {
              event = domainEventOf(row);
            } catch (err) {
              // #1636: dead-letter an event that does not decode, exactly as a failed
              // handler is — the decode sat ABOVE the `try` below, so one bad row halted
              // every event of this type behind it, on every pass. The consumer is never
              // handed it: an event built from stand-ins is not one it may act on. Only
              // the decode is caught; the journal write is not, so a failure to record
              // this still surfaces as it would for a handler's dead letter.
              rt.db
                .prepare(
                  `INSERT INTO _substrat_deliveries
                     (event_id, consumer_module, delivered_at, error, invocation_id)
                   VALUES (?, ?, ?, ?, ?)`,
                )
                .run(row.id, mod.id, new Date().toISOString(), String(err), invocationId);
              // Never reached the handler, so nothing threw in it: a warning, not an error.
              lines.write({ ...unit, outcome: 'dead-lettered' });
              continue;
            }
            // #1237: anything this consumer emits was emitted BECAUSE of this event — where a
            // backwards walk used to stop. #1901: its `ctx.log` lines join this delivery's line.
            const ctx = this.deliveryContext(rt, asPrincipal(this.systemPrincipal), { system: mod.id }, {
              causedBy: event.id,
              invocationId: unit.invocationId,
            });
            rt.db.exec('BEGIN IMMEDIATE');
            try {
              const stamps = watchUpdatedStamps(spineSql(rt.db), this.updatedStampPlans);
              await consumer.handler(ctx, event);
              stamps?.assertHeld(ctx, `${mod.id} consuming ${event.type}`);
              rt.db
                .prepare(
                  `INSERT INTO _substrat_deliveries
                     (event_id, consumer_module, delivered_at, invocation_id)
                   VALUES (?, ?, ?, ?)`,
                )
                .run(event.id, mod.id, new Date().toISOString(), invocationId);
              rt.db.exec('COMMIT');
              deliveredAny = true;
              lines.write({ ...unit, outcome: 'delivered' });
            } catch (err) {
              rt.db.exec('ROLLBACK');
              // Dead-letter (v0): journal the failure so one poison event
              // can't wedge the loop. Real redelivery/backoff is a later cut.
              rt.db
                .prepare(
                  `INSERT INTO _substrat_deliveries
                     (event_id, consumer_module, delivered_at, error, invocation_id)
                   VALUES (?, ?, ?, ?, ?)`,
                )
                .run(event.id, mod.id, new Date().toISOString(), String(err), invocationId);
              lines.write({ ...unit, outcome: 'dead-lettered', error: err });
            }
          }
        }
      }
      if (!deliveredAny) return;
    }
  }

  /**
   * K-35: record a refused check into the scope's denial log. Called from the invoke
   * catch AFTER `ROLLBACK`, so this INSERT runs in autocommit and survives — the whole
   * point, since the denial is exactly the write the rolled-back operation could not make.
   */
  /**
   * #1745: record a refused transition or refusing guard the operation failed with, after its
   * rollback — the denial's discipline (above), for the lifecycle's and the guards' refusals.
   * Anything else is not one.
   */
  private recordRefusal(
    rt: ScopeRuntime,
    subject: CheckSubject,
    operation: string,
    err: unknown,
    invocationId: string | null,
    impersonation?: ImpersonationSession,
  ): void {
    const refused = refusalOf(err);
    if (!refused) return;
    const q = refusalInsert({
      tenantId: rt.tenantId,
      scopeId: rt.scopeId,
      refused,
      invokedOperation: operation,
      actor: JSON.stringify(actorOf(subject)),
      impersonation: impersonation ? JSON.stringify(impersonationStampOf(impersonation)) : null,
      invocationId,
      at: new Date().toISOString(),
    });
    rt.db.prepare(q.sql).run(...q.params);
  }

  private recordDenial(
    rt: ScopeRuntime,
    subject: CheckSubject,
    operation: string,
    err: PermissionDenied,
    /**
     * #1525: the invocation this refusal belongs to, or null — PASSED, not read off
     * `rt.invocationId` here.
     *
     * Every denial path on THIS adapter runs inside the scope's actor task, so reading
     * `rt.invocationId` would in fact be right at each one. It is passed anyway, to keep
     * one discipline across both adapters: the Cloudflare side has two denial paths that
     * run outside its queue, where the ambient read rests on an argument about workerd's
     * input gate rather than on anything local. A recorded fact whose correctness
     * argument differs per adapter is the kind that drifts, so on both sides the caller
     * says what it knows.
     */
    invocationId: string | null,
    /** K-42: the session the refused call ran under, when it ran under one. */
    impersonation?: ImpersonationSession,
    /** #3176: the delegation the refused call was made under, when it was made for a person. */
    delegation?: ScopeDelegation,
  ): void {
    // Only an ENFORCED denial (assertAllowed, which attaches the checked permission +
    // node) is recorded. A module's own hand-thrown `new PermissionDenied('…')` is its
    // policy, carries no permission key, and is left to the module.
    if (!err.permission || !err.node) return;
    const actor = actorOf(subject);
    rt.db
      .prepare(
        `INSERT INTO _substrat_denials
           (id, actor, permission, tenant_id, scope_id, operation, impersonation,
            delegation, invocation_id, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ulid(),
        JSON.stringify(actor),
        err.permission,
        err.node.tenantId,
        err.node.scopeId ?? null,
        operation,
        impersonation ? JSON.stringify(impersonationStampOf(impersonation)) : null,
        delegation ? JSON.stringify(delegationStampOf(delegation)) : null,
        // #1525: the call this refusal belongs to, as the caller named it.
        invocationId,
        new Date().toISOString(),
      );
  }

  // -------------------------------------------------------------------------
  // Admin surface (enforcement input, §9.2.5)
  // -------------------------------------------------------------------------

  /**
   * The single audit choke point (control-plane.md §4.4). EVERY control-plane
   * mutation — here and `provisionScope` — routes through this one method, so
   * "no mutation without a durable record" holds by construction rather than by
   * remembering a call per method. `before` is captured only where cheaply
   * readable; idempotent upserts with no cheap prior state pass `before: null`.
   */
  /**
   * Record a staff read (K-24). Called by every read on `HostAdmin`, which is why
   * they all take an actor: a read the log cannot attribute is unrepresentable.
   *
   * `params` is a bounded summary, not the raw filter — enough to know what was
   * asked, capped so one query cannot write an unbounded row.
   */
  /** The lines a filter names, in ledger order — shared by the list and the fold. */
  private selectModelUsage(filter?: ModelUsageFilter): ModelUsageEntry[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter?.tenantId) {
      where.push('tenant_id = ?');
      params.push(filter.tenantId);
    }
    if (filter?.scopeId) {
      where.push('scope_id = ?');
      params.push(filter.scopeId);
    }
    if (filter?.vertical) {
      where.push('vertical = ?');
      params.push(filter.vertical);
    }
    if (filter?.model) {
      where.push('model = ?');
      params.push(filter.model);
    }
    if (filter?.since) {
      where.push('at >= ?');
      params.push(filter.since);
    }
    if (filter?.until) {
      where.push('at < ?');
      params.push(filter.until);
    }
    const order = (filter?.order ?? 'desc') === 'desc' ? 'DESC' : 'ASC';
    if (filter?.cursor) {
      where.push(order === 'DESC' ? 'id < ?' : 'id > ?');
      params.push(filter.cursor);
    }
    let sql =
      'SELECT * FROM _substrat_model_usage' +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
      ` ORDER BY id ${order}`;
    if (filter?.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(assertRowLimit('limit', filter.limit));
    }
    const rows = this.directory.prepare(sql).all(...params) as ModelUsageRow[];
    return rows.map((r) => modelUsageEntryOf(r));
  }

  private recordAccess(
    actor: PlatformActorId,
    method: AccessLogMethod,
    target: { tenantId?: TenantId | null; scopeId?: ScopeId | null },
    params: unknown,
    resultCount: number,
  ): void {
    // K-73: an actor being summarized adds to its pass's one row instead of writing its own.
    const open = this.accessSummary.current;
    if (open && open.actor === actor) {
      open.add(method, target, resultCount);
      return;
    }
    const summary = params == null ? null : JSON.stringify(params).slice(0, 500);
    this.directory
      .prepare(
        `INSERT INTO _substrat_access_log
           (id, actor, method, tenant_id, scope_id, params, result_count, on_behalf_of, drained_at, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        ulid(),
        actor,
        method,
        target.tenantId ?? null,
        target.scopeId ?? null,
        summary,
        resultCount,
        // #2860: set only on an attributed VIEW, as on the admin log's rows.
        this.onBehalfOf === null ? null : JSON.stringify(this.onBehalfOf),
        new Date().toISOString(),
      );
  }

  /**
   * K-3's cross-check on its own: the (tenant, scope) pair must exist and agree before a
   * subject-key operation touches anything. `scopeDbFor` already does this for calls that
   * need the scope FILE; sealing and opening need only the directory, and skipping the
   * check there would let a caller reach another tenant's keys by naming their scope id.
   */
  private assertScope(tenantId: TenantId, scopeId: ScopeId): void {
    const rec = this.directory
      .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
      .get(scopeId) as { tenant_id: string } | undefined;
    if (!rec || rec.tenant_id !== tenantId) {
      throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
  }

  /** #3464: the directory's SecretBox canary, for `guardSecretBox`. Read at seal time, never before. */
  private secretBoxCanaryRecords() {
    return {
      read: () => {
        const row = this.directory
          .prepare('SELECT key_id, ciphertext FROM _substrat_secret_box_canary WHERE id = ?')
          .get(SECRET_BOX_CANARY_ID) as { key_id: string; ciphertext: string } | undefined;
        return row ? { keyId: row.key_id, ciphertext: row.ciphertext } : undefined;
      },
      insert: (row: { keyId: string; ciphertext: string; createdAt: string }) => {
        this.directory
          .prepare('INSERT OR IGNORE INTO _substrat_secret_box_canary (id, key_id, ciphertext, created_at) VALUES (?, ?, ?, ?)')
          .run(SECRET_BOX_CANARY_ID, row.keyId, row.ciphertext, row.createdAt);
      },
      oldestWrapped: () => {
        const row = this.directory.prepare(OLDEST_WRAPPED_SECRET_SQL).get() as { key_id: string; ciphertext: string } | undefined;
        return row ? { keyId: row.key_id, ciphertext: row.ciphertext } : undefined;
      },
    };
  }

  /**
   * This scope's per-subject keys (#37). The crypto lives in the kernel
   * (`createSubjectKeys`); what the adapter supplies is the three row operations against
   * its own directory table, which is the only part that differs between adapters.
   */
  private subjectKeysFor(tenantId: TenantId, scopeId: ScopeId): SubjectKeys {
    return createSubjectKeys(this.secretBox, {
      read: (subjectId) => {
        const row = this.directory
          .prepare(
            'SELECT key_id, wrapped_dek, shredded_at FROM _substrat_subject_keys WHERE scope_id = ? AND subject_id = ?',
          )
          .get(scopeId, subjectId) as
          | { key_id: string | null; wrapped_dek: string | null; shredded_at: string | null }
          | undefined;
        return row
          ? { keyId: row.key_id, wrappedDek: row.wrapped_dek, shreddedAt: row.shredded_at }
          : undefined;
      },
      // One statement per chunk of a sealed batch (#3464), under the bound parameter limit.
      readMany: (subjectIds) => {
        const out = new Map<string, { keyId: string | null; wrappedDek: string | null; shreddedAt: string | null }>();
        for (let i = 0; i < subjectIds.length; i += 90) {
          const chunk = subjectIds.slice(i, i + 90);
          const rows = this.directory
            .prepare(
              `SELECT subject_id, key_id, wrapped_dek, shredded_at FROM _substrat_subject_keys
                WHERE scope_id = ? AND subject_id IN (${chunk.map(() => '?').join(', ')})`,
            )
            .all(scopeId, ...chunk) as { subject_id: string; key_id: string | null; wrapped_dek: string | null; shredded_at: string | null }[];
          for (const r of rows) out.set(r.subject_id, { keyId: r.key_id, wrappedDek: r.wrapped_dek, shreddedAt: r.shredded_at });
        }
        return out;
      },
      insert: (subjectId, row) => {
        // `OR IGNORE` rather than `OR REPLACE`: two concurrent exports of the same subject
        // both mint, and the loser must not overwrite the winner's key — a replaced key
        // orphans everything the first one already sealed.
        this.directory
          .prepare(
            `INSERT OR IGNORE INTO _substrat_subject_keys
               (scope_id, subject_id, tenant_id, key_id, wrapped_dek, created_at, shredded_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL)`,
          )
          .run(scopeId, subjectId, tenantId, row.keyId, row.wrappedDek, row.createdAt);
      },
      tombstone: (subjectId, at) => {
        // The row survives with its key cleared. Upserted rather than updated, so shredding
        // a subject who was never exported still leaves the tombstone that stops a LATER
        // export from minting them a fresh key.
        const existing = this.directory
          .prepare(
            'SELECT wrapped_dek FROM _substrat_subject_keys WHERE scope_id = ? AND subject_id = ?',
          )
          .get(scopeId, subjectId) as { wrapped_dek: string | null } | undefined;
        this.directory
          .prepare(
            `INSERT INTO _substrat_subject_keys
               (scope_id, subject_id, tenant_id, key_id, wrapped_dek, created_at, shredded_at)
             VALUES (?, ?, ?, NULL, NULL, ?, ?)
             ON CONFLICT (scope_id, subject_id)
               DO UPDATE SET key_id = NULL, wrapped_dek = NULL, shredded_at = ?`,
          )
          .run(scopeId, subjectId, tenantId, at, at, at);
        return { existed: existing?.wrapped_dek != null };
      },
    });
  }

  /**
   * The connection's CURRENT public sealing key, minted on first ask (#687).
   *
   * Mint-on-read rather than mint-only-at-connect, because the fleet already
   * holds live connections older than this feature — a Scrive credential in the
   * fleet carries years of real contracts, and "reconnect to acquire a keypair" is not
   * a migration anyone should have to run against production. Asking IS the
   * back-fill, and it is idempotent: the partial-unique index makes a race
   * between two callers resolve to one current key rather than two.
   */
  /**
   * The public keys of the live connections `scopeId` owns (#3530 step 6), the oldest first, one per
   * provider: what an environment given connections of its own seals to in place of the tenant's.
   */
  private async ownSealingKeys(tenantId: string, vertical: string, scopeId: string): Promise<ProjectedConnectionKey[]> {
    const rows = this.directory
      .prepare(
        `SELECT id, provider FROM _substrat_connections
         WHERE tenant_id = ? AND vertical = ? AND owner_scope_id = ? AND revoked_at IS NULL
         ORDER BY created_at`,
      )
      .all(tenantId, vertical, scopeId) as { id: string; provider: string }[];
    const seen = new Set<string>();
    const out: ProjectedConnectionKey[] = [];
    for (const r of rows) {
      if (seen.has(r.provider)) continue;
      seen.add(r.provider);
      out.push(await this.ensureSealingKey(r.id));
    }
    return out;
  }

  private async ensureSealingKey(connectionId: string): Promise<ProjectedConnectionKey> {
    const conn = this.connectionRow(connectionId);
    const read = () =>
      this.directory
        .prepare(
          `SELECT key_id, public_key FROM _substrat_connection_keys
           WHERE connection_id = ? AND retired_at IS NULL`,
        )
        .get(connectionId) as { key_id: string; public_key: string } | undefined;
    const existing = read();
    if (existing) {
      return projectedConnectionKey.parse({
        connectionId,
        provider: conn.provider,
        keyId: existing.key_id,
        publicKey: existing.public_key,
      });
    }
    const pair = await generateSealingKeyPair(`connection:${connectionId}:${ulid()}`);
    // Sealed by the host SecretBox exactly as the credential is — the private half
    // is never at rest in the clear, and a stolen directory file yields neither.
    const wrapped = await this.secretBox.seal(pair.privateKey);
    try {
      this.directory
        .prepare(
          `INSERT INTO _substrat_connection_keys
             (connection_id, key_id, public_key, wrapped_key_id, wrapped_private, created_at, retired_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          connectionId,
          pair.keyId,
          pair.publicKey,
          wrapped.keyId,
          wrapped.ciphertext,
          new Date().toISOString(),
        );
    } catch (err) {
      // Lost the race. The winner's key is the current one, and using it is
      // correct — minting a second would orphan whatever the first already sealed.
      if (!/UNIQUE constraint failed/i.test((err as Error).message)) throw err;
      const won = read();
      if (!won) throw err;
      return projectedConnectionKey.parse({
        connectionId,
        provider: conn.provider,
        keyId: won.key_id,
        publicKey: won.public_key,
      });
    }
    return projectedConnectionKey.parse({
      connectionId,
      provider: conn.provider,
      keyId: pair.keyId,
      publicKey: pair.publicKey,
    });
  }

  /**
   * EVERY private half this connection holds, keyed by keyId — including retired
   * ones, which is the point of keeping them.
   *
   * A ciphertext sealed before a rotation still names the key that sealed it, so
   * the opener has to hold the whole map or every pending request older than the
   * rotation dead-letters. When rotation eventually destroys a retired key, its
   * row goes and the open fails LOUDLY (`SealedKeyUnavailableError`) — which is
   * the intended erasure, not an accident (D-5).
   */
  private async openSealingKeys(connectionId: string): Promise<Record<string, string>> {
    const rows = this.directory
      .prepare(
        `SELECT key_id, wrapped_key_id, wrapped_private FROM _substrat_connection_keys
         WHERE connection_id = ?`,
      )
      .all(connectionId) as { key_id: string; wrapped_key_id: string; wrapped_private: string }[];
    const out: Record<string, string> = {};
    for (const r of rows) {
      out[r.key_id] = await this.secretBox.open({
        keyId: r.wrapped_key_id,
        ciphertext: r.wrapped_private,
      });
    }
    return out;
  }

  /** Load a connection or fail loudly — update/revoke must not silently no-op. */
  private connectionRow(id: string): ConnectionRow {
    const row = this.directory
      .prepare('SELECT * FROM _substrat_connections WHERE id = ?')
      .get(id) as ConnectionRow | undefined;
    if (!row) throw new Error(`connection not found: ${id}`);
    return row;
  }

  /**
   * A findings mutation (#1748) and the audit rows it hands back, in ONE directory transaction:
   * an audit write that fails rolls the mutation back, so no verdict, rule or stale resolution
   * stands without its row.
   */
  private auditedFindings<R>(
    actor: PlatformActorId,
    run: (sql: RedactionSql, audit: (row: FindingAudit | SupportGrantAudit) => void) => R,
  ): R {
    return this.directory.transaction(() =>
      run(redactionSqlOf(this.directory), (a) => this.recordAdmin(actor, a.action, a.target, a.before, a.after)),
    )();
  }

  /**
   * A connect-link move and the audit row it hands back, in ONE directory transaction
   * (connections.md §3.5.4): a consume whose audit write failed must not leave the link spent
   * with no connection and no record.
   */
  private auditedConnectLink<R>(actor: PlatformActorId, run: (sql: RedactionSql, audit: (row: ConnectLinkAudit) => void) => R): R {
    return this.directory.transaction(() =>
      run(redactionSqlOf(this.directory), (a) =>
        this.recordAdmin(actor, a.action, a.target, a.before, a.after),
      ),
    )();
  }

  /**
   * #559: one ops-failure row with its issue and finding, in one transaction (a savepoint when
   * the caller holds one: #2064's settle writes it beside the `unknown` row it reports).
   */
  private writeOpsFailure(entry: OpsFailureInput): void {
    const at = new Date().toISOString();
    const fingerprint = opsFailureFingerprint(entry);
    // #1748: the evidence, its issue and its finding in ONE transaction — a detector that
    // throws takes the evidence with it, so the caller's retry observes it rather than finding
    // the row already there and the observation lost.
    // #2540: a tenant's row with a `detail` is a pair — the tenant's row says what was answered, and
    // a row with no tenant, which only staff read, carries the failure's own text. Counted once.
    const detail = entry.tenantId && typeof entry.detail === 'string' ? entry.detail : null;
    this.directory.transaction(() => {
      const insert = this.directory.prepare(
        `INSERT INTO _substrat_ops_failures
           (id, actor, operation, stage, tenant_id, scope_id, vertical, version, status, message, reference, origin, code, fingerprint, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const row = (tenantId: string | null, message: string) =>
        insert.run(
          ulid(),
          entry.actor,
          entry.operation,
          entry.stage ?? null,
          tenantId,
          entry.scopeId ?? null,
          entry.vertical ?? null,
          entry.version ?? null,
          entry.status ?? null,
          // Bounded here, not trusted from the catch site: one runaway upstream
          // body must not become a runaway directory row (#559).
          message.slice(0, 2000),
          entry.reference ?? null,
          entry.origin ?? null,
          entry.code ?? null,
          fingerprint,
          at,
        );
      if (detail !== null) row(null, detail);
      row(entry.tenantId ?? null, entry.message);
      // Prune-on-write (#559): retention lives here, not in a cron — every insert
      // pays for its own housekeeping, so the table stays bounded even where no
      // scheduled pass runs (this adapter has none).
      const horizon = new Date(Date.now() - OPS_FAILURE_RETENTION_DAYS * 86_400_000).toISOString();
      this.directory.prepare('DELETE FROM _substrat_ops_failures WHERE at < ?').run(horizon);
      // The issues materialization (#1233): the group's counters live on their
      // own row, bumped in the same call, because the evidence self-prunes above
      // and a count must survive its own exemplars. A fresh arrival regresses a
      // resolved issue; an ignored one stays ignored — that is what ignoring means.
      this.directory
        .prepare(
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
        )
        .run(
          fingerprint,
          entry.operation,
          entry.stage ?? null,
          entry.origin ?? null,
          entry.code ?? null,
          at,
          at,
          // The issues are staff's (#2540): a pair's exemplar is its own text, not the tenant's
          // sentence, and it is owned as the row it is copied from is, the platform's — so erasure
          // reaches it on an id match, as it reaches that row.
          (detail ?? entry.message).slice(0, 2000),
          detail !== null ? null : (entry.tenantId ?? null),
          issueExemplarOwner(detail !== null ? null : (entry.tenantId ?? null)),
          entry.vertical ?? null,
          entry.version ?? null,
        );
      const issueHorizon = new Date(Date.now() - ISSUE_RETENTION_DAYS * 86_400_000).toISOString();
      this.directory.prepare('DELETE FROM _substrat_issues WHERE last_seen < ?').run(issueHorizon);
      // #1748: the tenant's Recurring finding, over the tenant's own occurrences only.
      const finding = findingOfOpsFailure(entry);
      if (finding) observeFinding(redactionSqlOf(this.directory), finding, at);
    })();
  }

  private recordAdmin(
    actor: PlatformActorId,
    action: WrittenAdminAction,
    target: { tenantId: TenantId | null; scopeId?: ScopeId | null; vertical?: string | null },
    before: unknown,
    after: unknown,
    /** When the row says it happened; the wall clock unless the write took its time elsewhere (#1184). */
    at: string = new Date().toISOString(),
  ): void {
    // K-70: a row that is the source of a record of its own catches that record up in the same unit
    // (a savepoint inside a caller's transaction), so the record never trails the row.
    const catchUps = adminRecordCatchUpsOf(action);
    if (catchUps.length > 0) {
      this.directory.transaction(() => {
        this.insertAdminRow(actor, action, target, before, after, at);
        for (const stmt of catchUps) this.directory.exec(stmt);
      })();
      return;
    }
    this.insertAdminRow(actor, action, target, before, after, at);
  }

  private insertAdminRow(
    actor: PlatformActorId,
    action: WrittenAdminAction,
    target: { tenantId: TenantId | null; scopeId?: ScopeId | null; vertical?: string | null },
    before: unknown,
    after: unknown,
    at: string,
  ): void {
    this.directory
      .prepare(
        `INSERT INTO _substrat_admin_log
           (id, actor, action, tenant_id, scope_id, vertical, before, after, caused_by, on_behalf_of, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ulid(),
        actor,
        action,
        target.tenantId ?? null,
        target.scopeId ?? null,
        target.vertical ?? null,
        before == null ? null : JSON.stringify(before),
        after == null ? null : JSON.stringify(after),
        // #2055: like `onBehalfOf`, set only on a view, never on the host itself.
        this.causedBy,
        // #977: set only on an attributed view (`attributed`), never on the host itself.
        this.onBehalfOf === null ? null : JSON.stringify(this.onBehalfOf),
        at,
      );
  }

  private tenantHoldsEntitlement(tenantId: TenantId, key: string): boolean {
    // An expired grant fails closed, exactly as if revoked (#33) — evaluated
    // lazily at check time like tuple expiry (never swept; the row survives for
    // renewal). ISO instants compare lexically.
    return (
      this.directory
        .prepare(
          `SELECT 1 FROM _substrat_entitlements
           WHERE tenant_id = ? AND entitlement_key = ?
             AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .get(tenantId, key, this.clock()) !== undefined
    );
  }

  /** Every key the tenant is granted, expiry flagged — the denial's server-side line (#691, #3105). */
  private heldEntitlements(tenantId: TenantId): { key: string; expired: boolean }[] {
    const now = this.clock();
    return (
      this.directory
        .prepare(
          `SELECT entitlement_key, expires_at FROM _substrat_entitlements
           WHERE tenant_id = ? ORDER BY entitlement_key`,
        )
        .all(tenantId) as { entitlement_key: string; expires_at: string | null }[]
    ).map((r) => ({ key: r.entitlement_key, expired: r.expires_at !== null && r.expires_at <= now }));
  }

  /** #977: this host, with every admin row it writes naming who the actor acted for. */
  attributed(onBehalfOf: OnBehalfOf, options?: { causedBy?: string }): this {
    return attributedView(this, { onBehalfOf, causedBy: options?.causedBy }, this.buildAdmin);
  }

  /** #2055: this host, with every admin row it writes naming `eventId` as its cause. */
  private causedByView(eventId: string): this {
    return attributedView(this, { causedBy: eventId }, this.buildAdmin);
  }

  private buildAdmin(): HostAdmin {
    // #977: an admin whose audit rows say on whose behalf it acts. Built over a VIEW of this
    // host rather than by setting a field on it: the view inherits every method and every
    // shared structure (the directory, the maps), and owns only the attribution — plus its
    // own `admin`, so a host helper that calls `this.admin.…` from inside the view stays
    // attributed. Race-free by construction, whoever else is using the host.
    const mapTenant = (r: TenantRow): Tenant =>
      tenantSchema.parse({
        id: r.tenant_id,
        slug: r.slug,
        name: r.name,
        status: r.status,
        createdAt: r.created_at,
        deletingAt: r.deleting_at ?? null,
        provisionedByTenant: r.provisioned_by_tenant ?? null,
      });
    const readTenant = (id: TenantId): Tenant | undefined => {
      const r = this.directory.prepare('SELECT * FROM tenants WHERE tenant_id = ?').get(id) as
        | TenantRow
        | undefined;
      return r ? mapTenant(r) : undefined;
    };

    const readPool = (provider: string): IdentityPool | undefined => {
      const r = this.directory
        .prepare('SELECT provider, topology, tenant_id FROM _substrat_identity_pools WHERE provider = ?')
        .get(provider) as { provider: string; topology: string; tenant_id: string | null } | undefined;
      return r
        ? identityPool.parse({ provider: r.provider, topology: r.topology, tenantId: r.tenant_id })
        : undefined;
    };

    /**
     * A pool must be registered before it may link, and a tenant-bound pool may only
     * link into its own tenant. Resolution needs no equivalent check — K-22's
     * (tenantId, provider, externalId) key already scopes reads — so this is the one
     * place the topology is established rather than merely assumed.
     */
    const requirePoolServes = (provider: string, tenant: TenantId): void => {
      const pool = readPool(provider);
      if (!pool) {
        throw substratError('conflict',
          `identity pool '${provider}' is not registered — a pool must declare its ` +
            `topology before it may link (central vs tenant-bound decides whether the ` +
            `same externalId in two tenants is one person or two)`,
        );
      }
      if (pool.topology === 'tenant-bound' && pool.tenantId !== tenant) {
        throw substratError('conflict',
          `identity pool '${provider}' is bound to tenant ${pool.tenantId} and cannot link into ${tenant}`,
        );
      }
    };

    const mapVertical = (r: VerticalRow): Vertical =>
      verticalSchema.parse({
        slug: r.slug,
        name: r.name,
        source: r.source,
        ownerTenant: r.owner_tenant,
        ...(r.env_spec ? { envSpec: JSON.parse(r.env_spec) } : {}),
        ...(r.install_spec ? (JSON.parse(r.install_spec) as Record<string, unknown>) : {}),
        listed: !!r.listed,
        ...(r.publish_requested_at ? { publishRequestedAt: r.publish_requested_at } : {}),
        installsBlocked: !!r.installs_blocked,
        tenantProvisioner: !!r.tenant_provisioner,
        emailSender: !!r.email_sender,
        traceSampling: r.trace_sampling ?? 0,
        previewTraceSampling: r.preview_trace_sampling ?? 0,
        ...(r.serving_ref ? { servingRef: r.serving_ref } : {}),
        ...(r.serving_version_id ? { servingVersionId: r.serving_version_id } : {}),
        ...(r.earlier_majors ? { earlierMajors: earlierMajorsOf(r.earlier_majors) } : {}),
        ...(r.built_for_scope ? { builtForScope: r.built_for_scope } : {}),
        createdAt: r.created_at,
      });
    const readVertical = (slugValue: string): Vertical | undefined => {
      const r = this.directory
        .prepare('SELECT * FROM verticals WHERE slug = ?')
        .get(slugValue) as VerticalRow | undefined;
      return r ? mapVertical(r) : undefined;
    };
    /**
     * #2528: one vertical row update whose admin row takes its `before` (and whose guard runs, by
     * throwing) from the vertical as the write's own transaction reads it.
     */
    const updateVertical = (
      actor: PlatformActorId, action: WrittenAdminAction, slugValue: string, set: string, args: (string | number)[],
      judge: (existing: Vertical) => unknown, after: unknown,
    ): void => {
      let before: unknown = null;
      this.directoryWriteAndAudit(() => {
        const existing = readVertical(slugValue);
        if (!existing) throw substratError('not_found', `unknown app '${slugValue}'`);
        before = judge(existing);
        return this.directory.prepare(`UPDATE verticals SET ${set} WHERE slug = ?`).run(...args, slugValue).changes > 0;
      }, () => this.recordAdmin(actor, action, { tenantId: null }, before, after));
    };

    const mapVersion = (r: VersionRow): VerticalVersion =>
      verticalVersion.parse({
        id: r.id,
        verticalSlug: r.vertical_slug,
        version: r.version,
        manifestDigest: r.manifest_digest,
        permissionDigest: r.permission_digest,
        migrationDigest: r.migration_digest,
        deploymentRef: r.deployment_ref,
        admission: r.admission,
        admissionNote: r.admission_note,
        origin: r.origin_json ? JSON.parse(r.origin_json) : null,
        outbound: outboundOfManifestJson(r.manifest_json),
        calls: callsOfManifestJson(r.manifest_json),
        bundleDigest: r.bundle_digest ?? null,
        retiresAt: r.retires_at ?? null,
        createdAt: r.created_at,
      });
    // #2339: a version stored before the server derived migration digests is derived on its
    // first read, so no gate here ever compares the digest its push sent.
    const readVersion = async (id: string): Promise<VerticalVersion | undefined> => {
      const read = () =>
        this.directory.prepare('SELECT * FROM vertical_versions WHERE id = ?').get(id) as VersionRow | undefined;
      let r = read();
      if (r && r.migration_digest_derived === null) {
        await deriveVersionMigrationDigest(switchSqlOf(this.directory), id);
        r = read();
      }
      return r ? mapVersion(r) : undefined;
    };
    /** A version's admission, read synchronously so a transaction can judge it (#2528). */
    const versionAdmission = (id: string): { admission: string; admission_note: string | null; bundle_digest: string | null } => {
      const v = this.directory.prepare('SELECT admission, admission_note, bundle_digest FROM vertical_versions WHERE id = ?')
        .get(id) as { admission: string; admission_note: string | null; bundle_digest: string | null } | undefined;
      if (!v) throw substratError('not_found', `unknown version ${id}`);
      return v;
    };

    const mapOrg = (r: OrgRow): Org =>
      orgSchema.parse({
        id: r.org_id,
        tenantId: r.tenant_id,
        slug: r.slug,
        name: r.name,
        createdAt: r.created_at,
      });

    // Scoped by tenant, not just by id: an org id from another tenant must read as
    // absent here, or `grantToOrg` would reach across the boundary the record exists
    // to make explicit.
    const readOrg = (tenant: TenantId, id: OrgId): Org | undefined => {
      const r = this.directory
        .prepare('SELECT * FROM orgs WHERE tenant_id = ? AND org_id = ?')
        .get(tenant, id) as OrgRow | undefined;
      return r ? mapOrg(r) : undefined;
    };

    /**
     * Fail closed on an org that does not exist in this tenant. This is what the
     * record buys: before it, membership and grants accepted any string, so a typo
     * produced a tuple pointing at a phantom that silently granted nothing and
     * appeared in no listing.
     */
    const requireOrg = (tenant: TenantId, id: OrgId): void => {
      if (!readOrg(tenant, id)) {
        throw substratError('not_found', `unknown org ${id} in tenant ${tenant}`);
      }
    };

    // The directory row → the `scope` contract. Parsed, not cast: the columns are
    // nullable in SQLite (ALTER TABLE cannot add NOT NULL to a populated table)
    // while the contract requires them, so this parse is where that gap is held
    // shut. A null slug reaching here means the backfill missed a row — which
    // should fail loudly rather than surface as an untyped hole in the console.
    const mapScope = (r: ScopeRow): Scope =>
      scopeSchema.parse({
        id: r.scope_id,
        tenantId: r.tenant_id,
        parentScopeId: r.parent_scope_id,
        slug: r.slug,
        kind: r.kind,
        name: r.name,
        status: r.status,
        storageShape: r.storage_shape,
        // A row written before `global` existed as a name stored NULL for
        // "unconstrained"; that is exactly `global` now (K-32). Coerce on read so
        // a legacy row parses instead of throwing against the non-nullable enum —
        // the same "held shut at parse" the slug default above relies on.
        jurisdiction: r.jurisdiction ?? 'global',
        vertical: r.vertical,
        schemaVersion: r.schema_version,
        verticalVersionId: r.vertical_version_id,
        provisionedVersionId: r.provisioned_version_id ?? null,
        retirementsFinishedVersionId: r.retirements_finished_version_id ?? null,
        boundShapes: boundShapesOfColumn(r.bound_shapes),
        migrationFailure: mapMigrationFailure(r),
        forkedFrom: r.forked_from,
        forkedAt: r.forked_at,
        expiresAt: r.expires_at,
        ...(r.serving_ref ? { servingRef: r.serving_ref } : {}),
        archivedAt: r.archived_at ?? null,
        archivedFromStatus: (r.archived_from_status ?? null) as ScopeStatus | null,
        // #2993: a typed scope names its type; a home scope's record (NULL) is unchanged.
        ...(r.scope_type ? { scopeType: r.scope_type } : {}),
        createdAt: r.created_at,
      });
    // The directory rows `listScopes` and `listScopesReadable` map, filtered and paged alike.
    const scopeRows = (filter?: ScopeFilter): ScopeRow[] => {
      const where: string[] = [];
      const params: (string | number)[] = [];
      if (filter?.tenantId) {
        where.push('tenant_id = ?');
        params.push(filter.tenantId);
      }
      if (filter?.status) {
        const statuses = Array.isArray(filter.status) ? filter.status : [filter.status];
        // An empty array means "no status is acceptable" — match nothing, rather
        // than degenerating into an unfiltered read of the whole fleet.
        if (statuses.length === 0) return [];
        // One JSON array, the shape the DO twin needs for its 100-parameter limit (#1776).
        where.push('status IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(statuses));
      }
      if (filter?.vertical) {
        where.push('vertical = ?');
        params.push(filter.vertical);
      }
      if (filter?.parentScopeId) {
        where.push('parent_scope_id = ?');
        params.push(filter.parentScopeId);
      }
      const tail = keysetTail(where, params, 'scope_id', filter);
      const sql =
        'SELECT * FROM scopes' + (where.length ? ` WHERE ${where.join(' AND ')}` : '') + tail;
      return this.directory.prepare(sql).all(...params) as ScopeRow[];
    };
    // The (version, scope) pair a bind and its impact read both start from, and the refusals
    // that come before any export-break question, in the order the bind makes them (#1756).
    const bindTarget = async (tenantId: string, scopeId: string, versionId: string) => {
      const v = await readVersion(versionId);
      if (!v) throw substratError('not_found', `unknown version ${versionId}`);
      const scope = this.directory.prepare('SELECT * FROM scopes WHERE scope_id = ?').get(scopeId) as ScopeRow | undefined;
      if (!scope || scope.tenant_id !== tenantId) {
        throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
      }
      // The refusal this registry exists for. Without it, "a push lands pending"
      // is a convention, and D-30's argument is that we cannot afford conventions
      // where lockstep upgrades are the failure mode. Scoped to a SERVING bind, though:
      // a PREVIEW fork serves no install (the builder's own tenant's data, non-canonical
      // URL), so it may run pending PR code — the own-tenant blast radius that lets a
      // private vertical self-admit, and what lets a LISTED vertical's builder keep
      // previewing their own new code (issue #509 ask (d)).
      if (v.admission !== 'admitted' && scope.kind !== 'preview') {
        throw substratError(
          'conflict',
          `version ${versionId} is ${v.admission}, not admitted — it cannot be bound to a scope`,
        );
      }
      return { v, scope };
    };

    // Scope lifecycle transition (control-plane.md §4.2): validate ownership,
    // enforce the legal transition graph (fail closed on an illegal one), flip
    // the status, and audit before/after. un-archive is just another entry here
    // — an explicit, audited restore, never a silent flag flip.
    const transitionScope = (
      actor: PlatformActorId,
      action: WrittenAdminAction,
      tenantId: TenantId,
      scopeId: ScopeId,
      from: ScopeStatus[],
      to: ScopeStatus,
      // Extra `after` fields for transitions that carry more than the new status —
      // reap's `backupRef` (#493) is the first. Kept out of `before` deliberately: it
      // describes what the transition DID, not the state it left.
      afterExtra?: Record<string, unknown>,
    ) => {
      const row = this.directory
        .prepare('SELECT tenant_id, status, vertical, stores_fenced_at, parent_scope_id FROM scopes WHERE scope_id = ?')
        .get(scopeId) as
        | { tenant_id: string; status: string; vertical: string | null; stores_fenced_at: string | null; parent_scope_id: string | null }
        | undefined;
      if (!row || row.tenant_id !== tenantId) {
        throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
      }
      if (to === 'active' && row.stores_fenced_at !== null) {
        throw substratError('conflict', storesFencedRefusal(scopeId));
      }
      // #2995: a child does not outlive its parent. Archiving a parent archives its children, and
      // none of them comes back (an unarchive, or a late activation) while the parent is archived.
      if (to === 'active' && row.parent_scope_id !== null) {
        const parent = this.directory.prepare('SELECT status FROM scopes WHERE scope_id = ?').get(row.parent_scope_id) as
          | { status: string }
          | undefined;
        if (!parent || parent.status === 'archived' || parent.status === 'reaped') {
          throw substratError('conflict',
            `scope ${scopeId} is a child of ${row.parent_scope_id}, which is ${parent?.status ?? 'gone'}: a child does not outlive its parent`,
          );
        }
      }
      if (!from.includes(row.status as ScopeStatus)) {
        throw substratError('conflict',
          `illegal scope transition for ${action}: ${row.status} → ${to} ` +
            `(allowed from: ${from.join('|')})`,
        );
      }
      // One directory transaction: the status, the audit row and — on a reap — the scope's
      // switch records (#1674). Reaped is terminal, so a cleanup that failed after the flip
      // could never be retried; together, a failure leaves the scope where it was.
      this.directory.transaction(() => {
        // Stamp/clear archived_at so the reap sweep can age scopes (§4.4). Entering
        // `archived` records when; `unarchive` (→ active, a restore) clears it so a later
        // re-archive dates from the new event; `reaped` keeps it as terminal history.
        // #1524: the status it left is recorded beside the stamp and cleared with it.
        if (to === 'archived') {
          this.directory
            .prepare('UPDATE scopes SET status = ?, archived_at = ?, archived_from_status = ? WHERE scope_id = ?')
            .run(to, new Date().toISOString(), row.status, scopeId);
        } else if (to === 'active') {
          this.directory
            .prepare('UPDATE scopes SET status = ?, archived_at = NULL, archived_from_status = NULL WHERE scope_id = ?')
            .run(to, scopeId);
        } else {
          this.directory.prepare('UPDATE scopes SET status = ? WHERE scope_id = ?').run(to, scopeId);
        }
        if (to === 'archived' || to === 'reaped') {
          this.directory.prepare('UPDATE peer_bindings SET invalidated = 1 WHERE tenant_id = ? AND target_scope_id = ?').run(tenantId, scopeId);
        }
        if (to === 'reaped') {
          forgetSwitchesOf(switchSqlOf(this.directory), scopeId);
          // #2515: its storage is gone, and its measured days are kept for the invoice (retention ends them).
          retireScopeStorage(redactionSqlOf(this.directory), scopeId);
        }
        // The audit target carries the scope's vertical (control-plane.md §4.4:
        // "vertical stays null until §4.2 lifecycle actions that name one"). It is
        // read from the scope rather than passed in, so the trail cannot disagree
        // with the directory about which deployment the action touched.
        this.recordAdmin(
          actor,
          action,
          { tenantId, scopeId, vertical: row.vertical },
          { status: row.status },
          { status: to, ...afterExtra },
        );
      })();
    };
    // Reap an ARCHIVED scope's storage while keeping its directory row as a tombstone
    // (§4.4). Only `archived` may be reaped — an illegal source fails closed. The
    // STORAGE goes before the status flip (the ordering deleteSnapshot keeps): a crash
    // between leaves an `archived` row over an emptied file and re-running converges,
    // whereas flipping first would strand a live file under a `reaped` row reap never
    // revisits. Hostnames were released at archive and the row survives, so — unlike
    // deleteSnapshot — neither is touched here.
    const assertReapable = (tenantId: TenantId, scopeId: ScopeId, opts?: { force?: boolean }): void => {
      const rec = this.directory
        .prepare('SELECT tenant_id, status FROM scopes WHERE scope_id = ?')
        .get(scopeId) as { tenant_id: string; status: string } | undefined;
      if (!rec || rec.tenant_id !== tenantId) {
        throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
      }
      if (rec.status !== 'archived') {
        throw substratError('conflict',
          `scope ${scopeId} is ${rec.status}, not archived — only an archived scope may be reaped`,
        );
      }
      // A serving scope always holds ≥1 bound hostname; a truly-dead one has been
      // unbound. The dashboard delete path unbinds AT archive, but a bare console
      // `archiveScope` does not — so reap cannot ASSUME the release, it must verify it.
      // Refuse (fail closed) while any name still resolves here: unbinding first is a
      // visible, reversible step, and it is the wall that stops the irreversible wipe
      // from ever landing on an app that is still online (§4.4). `force` is the
      // deliberate-teardown bypass (tenant reap / retention sweep), where every name is
      // being released anyway; the interactive per-scope reap never sets it.
      const bound = opts?.force
        ? undefined
        : (this.directory
            .prepare('SELECT hostname FROM hostnames WHERE scope_id = ? LIMIT 1')
            .get(scopeId) as { hostname: string } | undefined);
      if (bound) {
        throw substratError('conflict',
          `scope ${scopeId} still resolves hostname '${bound.hostname}' — ` +
            `unbind it before reaping (reap wipes storage and cannot be undone)`,
        );
      }
    };
    const reapOne = async (
      actor: PlatformActorId,
      tenantId: TenantId,
      scopeId: ScopeId,
      opts?: { force?: boolean; backupRef?: string; withParent?: ScopeId },
    ): Promise<void> => {
      assertReapable(tenantId, scopeId, opts);
      // The reader goes with the writer (#1624): an open handle on a removed file keeps
      // reading the unlinked bytes, which is the reaped data answering as if it were live.
      const rt = this.scopes.get(`${tenantId}/${scopeId}`);
      if (rt) this.closeRuntime(rt);
      await this.wipeScopeStores(tenantId, scopeId);
      rmSync(join(this.dir, `${tenantId}__${scopeId}.sqlite`), { force: true });
      // The recoverable copy the caller stored first (#493), named in the audit entry so
      // the trail answers "was there a backup" without correlating two timestamps.
      await transitionScope(actor, 'reapScope', tenantId, scopeId, ['archived'], 'reaped', {
        backupRef: opts?.backupRef ?? null,
        ...(opts?.withParent ? { withParent: opts.withParent } : {}),
      });
    };

    const writeTenantTuple = (
      tenantId: string,
      subject: string,
      relation: string,
      object: string,
      expiresAt?: string | null,
    ) =>
      this.directory
        .prepare(
          `INSERT OR REPLACE INTO _substrat_tenant_tuples
             (tenant_id, subject, relation, object, expires_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(tenantId, subject, relation, object, expiresAt ?? null);

    // #1184: a tenant-level removal, for inside a directory transaction — the tombstone
    // (K-21), the removal fence, raised even when nothing was held so an add still on its way
    // cannot land after this, and the audit row (`audit`), which K-21 writes only when
    // something changed. The shape of the Durable-Object adapter's `revokeAndFence`.
    //
    // All three are stamped by the HOST clock, the one that stamps a scope event's `occurredAt`:
    // the fence is compared with an add's `occurredAt`, and two clocks would let a host clock
    // running ahead of the wall push a removal under the skew window (Codex round 3).
    let revokeStmt: Database.Statement | undefined;
    let fenceStmt: Database.Statement | undefined;
    const revokeAndFence = (tenantId: string, principal: string, relation: string, object: string, audit: (at: string) => void): boolean => {
      const now = this.clock();
      const changed =
        (revokeStmt ??= this.directory.prepare(
          `UPDATE _substrat_tenant_tuples SET revoked_at = ?
           WHERE tenant_id = ? AND subject = ? AND relation = ? AND object = ? AND revoked_at IS NULL`,
        )).run(now, tenantId, `principal:${principal}`, relation, object).changes > 0;
      (fenceStmt ??= this.directory.prepare(RAISE_MEMBERSHIP_FENCE_SQL)).run(tenantId, principal, now);
      if (changed) audit(now);
      return changed;
    };
    const revokeTenantRoleAndFence = (actor: PlatformActorId, assignment: RoleAssignment): boolean => {
      const { tenantId } = assignment.node;
      return revokeAndFence(tenantId, assignment.principalId, `role:${assignment.roleKey}`, `tenant:${tenantId}`, (at) =>
        this.recordAdmin(actor, 'unassignRole', { tenantId, scopeId: null }, assignment, null, at),
      );
    };
    // An org membership written or tombstoned with its audit row — `addMember` and `removeMember`,
    // and the membership executor's unit (#2047), one spelling each. Leaving raises the fence too.
    const joinOrg = (actor: PlatformActorId, tenantId: TenantId, principal: PrincipalId, orgId: OrgId, expiresAt: string | null): void => {
      writeTenantTuple(tenantId, `principal:${principal}`, 'member', `org:${orgId}`, expiresAt);
      this.recordAdmin(actor, 'addMember', { tenantId }, null, memberAddedAudit(principal, orgId, expiresAt));
    };
    const leaveOrgAndFence = (actor: PlatformActorId, tenantId: TenantId, principal: PrincipalId, orgId: OrgId): boolean =>
      revokeAndFence(tenantId, principal, 'member', `org:${orgId}`, (at) =>
        this.recordAdmin(actor, 'removeMember', { tenantId }, { principal, orgId }, null, at),
      );
    // The tenant-level reads the checker makes, synchronous, for the bound inside a unit.
    const directoryReader = directoryTenantReader({
      directory: this.directory,
      getRole: (tenantId, key) => this.roles.get(`${tenantId}/${key}`),
      clock: () => this.clock(),
    });

    // The EXPLICIT grant: `INSERT OR REPLACE` clears a tombstone, because a re-grant must
    // grant. Provisioning seats with `seatScopeTuple` instead, which never un-revokes
    // (#1659) — keep the two apart.
    const writeScopeTuple = (
      node: Node,
      subject: string,
      relation: string,
      object: string,
      expiresAt?: string,
    ) => {
      if (!node.scopeId) throw new Error('scope tuple requires node.scopeId');
      const rt = this.runtime(node.tenantId, node.scopeId);
      writeExplicitTupleIn(switchSqlOf(rt.db), subject, relation, object, { kind: 'replace', expiresAt: expiresAt ?? null });
    };

    const writeGrant = (
      subject: string,
      permission: PermissionKey,
      node: Node,
      entity?: EntityRef,
      expiresAt?: string,
    ) => {
      if (entity) {
        writeScopeTuple(
          node,
          subject,
          `granted:${permission}`,
          entityObjectRef(entity, 'HostAdmin'), // #1856: grant and grantToOrg both land here
          expiresAt,
        );
      } else if (node.scopeId) {
        writeScopeTuple(node, subject, `granted:${permission}`, `scope:${node.scopeId}`, expiresAt);
      } else {
        writeTenantTuple(
          node.tenantId,
          subject,
          `granted:${permission}`,
          `tenant:${node.tenantId}`,
          expiresAt,
        );
      }
    };

    /**
     * A node's write, on the scope actor when the node is a scope (#1678). `invoke` holds a
     * raw `BEGIN IMMEDIATE` on the scope's connection across awaits, so a bare statement
     * issued mid-invoke joined that transaction and rolled back with it — after the verb
     * had answered success and audited. `body` holds the check AND the write, synchronously,
     * so nothing moves between them. Tenant-level: a directory write, which no scope's
     * transaction can hold, so it runs as it always did.
     */
    const onNode = <T>(node: Node, body: () => T): Promise<T> =>
      node.scopeId
        ? this.runtime(node.tenantId, node.scopeId).actor.turn(body)
        : Promise.resolve().then(body);

    /**
     * `onNode`, with the write's admin row (#2526). At the tenant node the write is a directory
     * row, so it and its row are one directory transaction. At a scope node it is in the scope's
     * own store, which no directory transaction reaches, so intent precedes the scope write.
     */
    const auditedOnNode = async (
      node: Node, write: () => void, audit: () => void,
      scopeAudit: { actor: PlatformActorId; action: 'assignRole' | 'grant' | 'grantToOrg'; request: Record<string, unknown> },
    ): Promise<void> => {
      if (!node.scopeId) {
        this.directoryWriteAndAudit(() => { write(); return true; }, audit);
        return;
      }
      await auditedScopePermissionWrite({
        ...scopeAudit,
        record: (after) => this.recordAdmin(scopeAudit.actor, scopeAudit.action, node, null, after),
        write: () => onNode(node, write),
        logError: (message, fields) => console.error(message, fields),
      });
    };

    /**
     * One kill switch moved on one scope — the ONE body `revokeFromSystem` / `restoreToSystem`
     * (#1666, a module's `system:` authority) and `revokeFromPeer` / `restoreToPeer` (#1706, a
     * peer vertical's) share, so the two levers cannot disagree about the record, the audit or
     * the undo. `kind` says which; `key` is the module id or the peer's slug.
     */
    const switchSubject = async (
      actor: PlatformActorId,
      kind: SwitchKind,
      node: { tenantId: TenantId; scopeId: ScopeId },
      key: string,
      reason: string,
      to: 'on' | 'off',
    ): Promise<{ operationId: string; outcome: SwitchOutcome; auditWarning?: string }> => {
      const { tenantId, scopeId } = node;
      const scope = this.directory
        .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
        .get(scopeId) as { tenant_id: string } | undefined;
      if (!scope || scope.tenant_id !== tenantId) {
        throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
      }
      // AUDIT FIRST (#1666 review), exactly as the Cloudflare adapter: the intent row before
      // anything moves, the outcome row after, on every attempt. The directory and the
      // scope's file are separate databases, so a crash between them leaves an intent with
      // no recorded outcome — never a moved switch with no audit row. #2089: every outcome row
      // goes through the kernel's `recordAuditOutcome`, exactly as the Cloudflare adapter — one
      // that cannot be written is logged, never swallowed, and the settle closes its intent.
      const operationId = ulid();
      const action = switchActionOf(kind, to);
      const target = { tenantId, scopeId };
      const base = { operationId, ...switchAuditSubject(kind, key, to) };
      this.recordAdmin(actor, action, target, null, { ...base, phase: 'intent', reason });
      const recordOutcome = (row: { phase: 'applied' | 'refused' | 'failed' } & Record<string, unknown>) =>
        recordAuditOutcome(() => this.recordAdmin(actor, action, target, null, { ...base, ...row }), {
          flow: `${kind}-switch`,
          operationId,
          phase: row.phase,
        }, (message, fields) => console.error(message, fields));
      // The directory's record (#1674; #2029 for a peer), written BEFORE the scope moves, both
      // ways, and undone if the move throws or holds nothing — see `recordSwitchedOn` and
      // (#1823) `recordSwitchedOff` for why that order is the safe one.
      const at = new Date().toISOString();
      const directorySql = switchSqlOf(this.directory);
      const record = { kind, tenantId, scopeId, key, actor, reason, operationId, at };
      const errorOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
      let prior: SwitchRecordPrior;
      try {
        prior = to === 'on' ? recordSwitchedOn(directorySql, record) : recordSwitchedOff(directorySql, record);
      } catch (err) {
        // Nothing has moved: fail the call here, audited — the Cloudflare adapter's posture.
        await recordOutcome({ phase: 'failed', error: errorOf(err) });
        throw err;
      }
      // #2045: a newer call on this subject has recorded its position already: this one writes
      // nothing, here or in the scope, and says so.
      if (recordWriteSuperseded(prior, record)) {
        await recordOutcome({ phase: 'refused', superseded: true });
        throw substratError('conflict', switchSupersededMessage(kind, scopeId, key, to));
      }
      /** The record's undo, after the scope's move threw or held nothing: retried once, never swallowed. */
      const undoRecord = (): string | null => {
        const undo = () => restoreSwitchRecord(directorySql, record, prior);
        try {
          undo();
          return null;
        } catch {
          try {
            undo();
            return null;
          } catch (err) {
            return errorOf(err);
          }
        }
      };
      let outcome: SwitchOutcome;
      try {
        // A turn on the scope actor (#1666 review), exactly as the job store (#1577): `invoke`
        // holds a raw `BEGIN IMMEDIATE` on this same connection across awaits, so a bare
        // `db.transaction` issued mid-invoke became a SAVEPOINT inside it and rolled back
        // with it — after this verb had already audited `applied`. `turn` is re-entrant, so a
        // caller already inside one of this scope's tasks joins it rather than deadlocking.
        //
        // #1823 (#2030 for a peer): read in the same turn, so no tenant grant moves between the
        // read and the switch. The directory is this process's own database, so the read is
        // synchronous.
        const rt = this.runtime(tenantId, scopeId);
        outcome = await rt.actor.turn(() => {
          const tenantHeld = tenantHoldsGrant(directorySql, kind, tenantId, key, this.clock());
          return rt.db.transaction(() =>
            moveSwitch(switchSqlOf(rt.db), kind, { key, scopeId, to, at, tenantHeld, fence: operationId }),
          )();
        });
      } catch (err) {
        const recordError = undoRecord();
        await recordOutcome({ phase: 'failed', error: errorOf(err), ...(recordError ? { recordError } : {}) });
        throw err;
      }
      // #2045: the scope has applied a newer call on this subject, so this move wrote nothing. The
      // record is that newer call's too (its write overwrote this one's), so nothing is undone.
      if (outcome.superseded) {
        await recordOutcome({ phase: 'refused', superseded: true });
        throw substratError('conflict', switchSupersededMessage(kind, scopeId, key, to));
      }
      // A call that held nothing moved nothing (the subject has no authority reaching the
      // scope, its own or the tenant's), so its record write is undone: left `off`, it would
      // switch the subject off the day it is installed; left `on`, the next reconcile of a
      // wiped scope would leave it running.
      const recordError = outcome.held ? null : undoRecord();
      const unrecorded = await recordOutcome({
        phase: outcome.held ? 'applied' : 'refused',
        changed: outcome.changed,
        permissions: outcome.permissions,
        ...(recordError ? { recordError } : {}),
      });
      if (!outcome.held) {
        throw substratError(
          'not_found',
          switchNotFoundMessage(kind, scopeId, key, to) +
            (recordError ? `; and its directory record could not be put back (${recordError})` : ''),
        );
      }
      return { operationId, outcome, ...(unrecorded !== null ? { auditWarning: auditWarningOf('the switch', unrecorded) } : {}) };
    };

    /** #1666: move one module's schedule switch on one scope — see `HostAdmin.revokeFromSystem`. */
    const switchSystem = async (
      actor: PlatformActorId,
      raw: SystemSwitch,
      to: 'on' | 'off',
    ): Promise<SystemSwitchResult> => {
      const input = systemSwitch.parse(raw);
      const { operationId, outcome, auditWarning } = await switchSubject(actor, 'system', input.node, input.moduleId, input.reason, to);
      return {
        operationId,
        moduleId: input.moduleId,
        schedules: to,
        changed: outcome.changed,
        permissions: outcome.permissions as PermissionKey[],
        ...(auditWarning ? { auditWarning } : {}),
      };
    };

    /** #1706: move one PEER's kill switch on one scope — see `HostAdmin.revokeFromPeer`. */
    const switchPeerAt = async (
      actor: PlatformActorId,
      raw: PeerSwitch,
      to: 'on' | 'off',
    ): Promise<PeerSwitchResult> => {
      const input = peerSwitch.parse(raw);
      const { operationId, outcome, auditWarning } = await switchSubject(actor, 'peer', input.node, input.vertical, input.reason, to);
      return {
        operationId,
        vertical: input.vertical,
        calls: to,
        changed: outcome.changed,
        permissions: outcome.permissions as PermissionKey[],
        ...(auditWarning ? { auditWarning } : {}),
      };
    };

    /**
     * The status read's admin-log join (#1674): the `intent` row of the `revokeFromSystem`
     * still in force for each OFF module — actor, reason, when. Paired to its `applied` row
     * by `operationId`, so a refused or failed attempt (only possible on a module this
     * scope has never switched off before, per `switchSystemSchedules`'s `held` check, so
     * never the explanation for a module that is currently off) is never read as one.
     */
    const lastSwitchedOffBy = (
      tenantId: TenantId,
      scopeId: ScopeId,
      /** The revoking action, and the payload field naming its subject. */
      action: 'revokeFromSystem' | 'revokeFromPeer',
      key: 'moduleId' | 'vertical',
      subjects: Set<string>,
    ): Map<string, { actor: PlatformActorId; reason: string; at: Instant }> => {
      const moduleIds = subjects;
      const rows = this.directory
        .prepare(
          `SELECT actor, after, at FROM _substrat_admin_log
            WHERE tenant_id = ? AND scope_id = ? AND action = ?
            ORDER BY id DESC`,
        )
        .all(tenantId, scopeId, action) as { actor: string; after: string | null; at: string }[];
      const appliedOps = new Set<string>();
      for (const row of rows) {
        if (!row.after) continue;
        const payload = JSON.parse(row.after) as { phase?: string; operationId?: string };
        if (payload.phase === 'applied' && payload.operationId) appliedOps.add(payload.operationId);
      }
      const result = new Map<string, { actor: PlatformActorId; reason: string; at: Instant }>();
      for (const row of rows) {
        if (result.size === moduleIds.size) break;
        if (!row.after) continue;
        const payload = JSON.parse(row.after) as Record<string, unknown>;
        const subject = payload[key];
        if (payload.phase !== 'intent' || !payload.operationId || typeof subject !== 'string') continue;
        if (!moduleIds.has(subject) || result.has(subject)) continue;
        if (!appliedOps.has(String(payload.operationId)) || typeof payload.reason !== 'string') continue;
        result.set(subject, {
          actor: row.actor as PlatformActorId,
          reason: payload.reason,
          at: row.at as Instant,
        });
      }
      return result;
    };

    /** #1674's join, bound to the schedule switch — the shape every caller here used. */
    const lastSwitchedOff = (
      tenantId: TenantId,
      scopeId: ScopeId,
      moduleIds: Set<string>,
    ): Map<string, { actor: PlatformActorId; reason: string; at: Instant }> =>
      lastSwitchedOffBy(tenantId, scopeId, 'revokeFromSystem', 'moduleId', moduleIds);

    /**
     * The status read (#1674): every module this scope holds or has held system authority
     * for, and where each stands — the SAME predicate `switchSystem` gates its writes on
     * (`systemGrantsStatus`, over the scope's own storage), so the read and the runner
     * cannot disagree.
     */
    const systemGrantsStatusOf = async (
      actor: PlatformActorId,
      node: { tenantId: TenantId; scopeId: ScopeId },
    ): Promise<SystemGrantsStatusEntry[]> => {
      const { tenantId, scopeId } = node;
      const scope = this.directory
        .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
        .get(scopeId) as { tenant_id: string } | undefined;
      if (!scope || scope.tenant_id !== tenantId) {
        throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
      }
      const rt = this.runtime(tenantId, scopeId);
      const states: SystemGrantsEntry[] = await rt.actor.turn(() =>
        systemGrantsStatus(switchSqlOf(rt.db), new Date().toISOString()),
      );
      const offModules = new Set(states.filter((s) => s.schedules === 'off').map((s) => s.moduleId));
      const explanations = offModules.size > 0 ? lastSwitchedOff(tenantId, scopeId, offModules) : new Map();
      const recorded = switchRecordsOf(switchSqlOf(this.directory), 'system', tenantId, scopeId);
      const result = withRecorded(states, recorded).map((s) => ({
        moduleId: s.moduleId as ModuleId,
        schedules: s.schedules,
        switchedOff: explanations.get(s.moduleId) ?? null,
        recorded: s.recorded,
      }));
      // K-24: reading the switch's position and any live incident reason is itself
      // access-logged, the same as every other HostAdmin read.
      this.recordAccess(actor, 'systemGrantsStatus', { tenantId, scopeId }, null, result.length);
      return result;
    };

    /**
     * The peer switch's status read (#1706) — `systemGrantsStatusOf` with the subject
     * swapped: the kernel's `peerGrantsStatus` over the scope's own storage, which is the
     * SAME predicate `admitPeer` refuses a call on, then the admin log's explanation for
     * each peer that is off. The join belongs on this side because the admin log is the
     * control plane's store; the position alone is all a vertical's own deployment can say.
     */
    const peerGrantsStatusOf = async (
      actor: PlatformActorId,
      node: { tenantId: TenantId; scopeId: ScopeId },
    ): Promise<PeerGrantsStatusEntry[]> => {
      const { tenantId, scopeId } = node;
      const scope = this.directory
        .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
        .get(scopeId) as { tenant_id: string } | undefined;
      if (!scope || scope.tenant_id !== tenantId) {
        throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
      }
      const rt = this.runtime(tenantId, scopeId);
      const states: PeerGrantsRow[] = await rt.actor.turn(() =>
        peerGrantsStatus(switchSqlOf(rt.db), new Date().toISOString(), this.peerDeclarations(), this.offerDeclarations()),
      );
      const offPeers = new Set(states.filter((p) => p.calls === 'off').map((p) => p.vertical));
      const explanations =
        offPeers.size > 0 ? lastSwitchedOffBy(tenantId, scopeId, 'revokeFromPeer', 'vertical', offPeers) : new Map();
      const result = states.map((p) => ({
        vertical: verticalSlugOf.parse(p.vertical),
        calls: p.calls,
        switchedOff: explanations.get(p.vertical) ?? null,
      }));
      this.recordAccess(actor, 'peerGrantsStatus', { tenantId, scopeId }, null, result.length);
      return result;
    };

    return {
      // #2069: a view of the view this admin was built over — the person added, its event kept.
      attributed: (onBehalfOf: OnBehalfOf) => this.attributed(onBehalfOf).admin,
      // #603: fixed at construction — a host built without a box can never store a
      // credential, and saying so is what lets a transport answer 503 instead of 500.
      canStoreSecrets: isSecretBoxConfigured(this.secretBox),
      defineRole: async (actor: PlatformActorId, tenantId: TenantId, role: RoleDefinition) => {
        const parsed = roleDefinition.parse(role);
        // #2447: judged before the write, against this host's keys and the tenant's other roles, so a
        // role assigned through a door cannot be widened afterwards. A refusal writes nothing, so a
        // seat of the role as it was stored keeps working.
        // #2526: the judgement, the row's `before`, the write and the row are one directory unit.
        let before: RoleDefinition | null = null;
        this.directoryWriteAndAudit(() => {
          this.refuseReservedDefinition(tenantId, parsed);
          // The row as stored, read as `loadRoles` reads one.
          const stored = this.directory
            .prepare('SELECT permissions, source, holder FROM _substrat_roles WHERE tenant_id = ? AND role_key = ?')
            .get(tenantId, parsed.key) as { permissions: string; source: string; holder: 'person' | 'system' | null } | undefined;
          before = stored
            ? ({ key: parsed.key, permissions: JSON.parse(stored.permissions), source: stored.source, holder: stored.holder ?? undefined } as RoleDefinition)
            : null;
          this.directory
            .prepare(
              `INSERT OR REPLACE INTO _substrat_roles (tenant_id, role_key, permissions, source, holder)
               VALUES (?, ?, ?, ?, ?)`,
            )
            .run(tenantId, parsed.key, JSON.stringify(parsed.permissions), String(parsed.source), parsed.holder ?? 'person');
          return true;
        }, () => this.recordAdmin(actor, 'defineRole', { tenantId }, before, parsed));
        // The cache follows the commit, so a rolled-back definition is never served.
        this.roles.set(`${tenantId}/${parsed.key}`, { ...parsed, holder: parsed.holder ?? 'person' });
      },
      listRoles: async (actor, filter?: RoleFilter): Promise<TenantRole[]> => {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter?.tenantId) {
          where.push('tenant_id = ?');
          params.push(filter.tenantId);
        }
        if (filter?.source) {
          where.push('source = ?');
          params.push(filter.source);
        }
        const order = (filter?.order ?? 'asc') === 'desc' ? 'DESC' : 'ASC';
        if (filter?.cursor) {
          // Composite sort key `${tenantId}|${roleKey}` (pagination.ts) — the
          // tenant id is a ULID and never contains '|', so split on the FIRST.
          const split = filter.cursor.indexOf('|');
          const afterTenant = split === -1 ? filter.cursor : filter.cursor.slice(0, split);
          const afterKey = split === -1 ? '' : filter.cursor.slice(split + 1);
          const cmp = order === 'DESC' ? '<' : '>';
          where.push(`(tenant_id ${cmp} ? OR (tenant_id = ? AND role_key ${cmp} ?))`);
          params.push(afterTenant, afterTenant, afterKey);
        }
        let sql =
          'SELECT tenant_id, role_key, permissions, source, holder FROM _substrat_roles' +
          (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
          ` ORDER BY tenant_id ${order}, role_key ${order}`;
        if (filter?.limit !== undefined) {
          sql += ' LIMIT ?';
          params.push(assertRowLimit('limit', filter.limit));
        }
        const rows = this.directory.prepare(sql).all(...params) as {
          tenant_id: string;
          role_key: string;
          permissions: string;
          source: string;
          holder: 'person' | 'system' | null;
        }[];
        // Parsed, not cast: `permissions` is a JSON blob in a TEXT column, so the
        // contract is the only thing standing between a corrupted row and the
        // console rendering a role with permissions nobody declared.
        this.recordAccess(actor, 'listRoles', { tenantId: filter?.tenantId ?? null }, filter, rows.length);
        return rows.map((r) =>
          tenantRole.parse({
            tenantId: r.tenant_id,
            key: r.role_key,
            permissions: JSON.parse(r.permissions),
            source: r.source,
            holder: r.holder ?? undefined,
          }),
        );
      },
      assignRole: async (actor: PlatformActorId, assignment: RoleAssignment) => {
        const subject = `principal:${assignment.principalId}`;
        const { tenantId, scopeId } = assignment.node;
        // #2430: the platform's door — a role mixing reserved and other keys is refused (K-55).
        // Before the write opens a scope's file; synchronous with a tenant node's unit, so no
        // definition lands between the two.
        this.refuseReservedRole(tenantId, assignment.roleKey, 'platform');
        // #2993 part 3: a scope-level seat in a role of another scope type is refused. A tenant-level
        // one names no scope, so no type: the role reaches the scopes whose type holds it.
        if (scopeId) this.refuseRoleOutsideType(scopeId, assignment.roleKey);
        await auditedOnNode(assignment.node, () => {
          if (scopeId) writeScopeTuple(assignment.node, subject, `role:${assignment.roleKey}`, `scope:${scopeId}`);
          else writeTenantTuple(tenantId, subject, `role:${assignment.roleKey}`, `tenant:${tenantId}`);
        }, () => this.recordAdmin(actor, 'assignRole', { tenantId, scopeId }, null, assignment),
        { actor, action: 'assignRole', request: { ...assignment } });
      },
      unassignRole: async (actor: PlatformActorId, assignment: RoleAssignment) => {
        // Tombstone (K-21), never DELETE — the checker skips revoked_at rows, so the
        // assignment stops resolving while staying visible to audit. Guarded on
        // `revoked_at IS NULL` so a repeat unassign records a refused no-op.
        const scopeNode = assignment.node.scopeId;
        if (!scopeNode) {
          // One directory transaction (#1184): the revoke, the removal fence and the audit row.
          this.directory.transaction(() => revokeTenantRoleAndFence(actor, assignment))();
          return;
        }
        // On the scope actor (#1678): a revoke that joined a stranger's transaction and
        // rolled back with it left the role LIVE after the caller was told it was gone.
        await auditedScopePermissionWrite({
          action: 'unassignRole', request: { ...assignment },
          record: (after) => this.recordAdmin(actor, 'unassignRole', { tenantId: assignment.node.tenantId, scopeId: scopeNode }, assignment, after),
          write: () => onNode(assignment.node, () =>
            this.runtime(assignment.node.tenantId, scopeNode).db.prepare(
              `UPDATE _substrat_tuples SET revoked_at = ?
               WHERE subject = ? AND relation = ? AND object = ? AND revoked_at IS NULL`,
            ).run(new Date().toISOString(), `principal:${assignment.principalId}`, `role:${assignment.roleKey}`, `scope:${scopeNode}`).changes,
          ),
          outcome: (changes) => ({ phase: changes === 0 ? 'refused' : 'applied', details: { changed: changes !== 0 } }),
          logError: (message, fields) => console.error(message, fields),
        });
      },
      grant: async (actor: PlatformActorId, raw: CapabilityGrant) => {
        // Parsed like its `grantToConnection`/`grantToSystem` siblings, not taken on
        // trust: the parse is where an `expiresAt` carrying a UTC offset is normalised
        // to Z text (#963), and liveness here is a lexicographic `expires_at > ?`.
        const grant = capabilityGrant.parse(raw);
        this.refuseReservedGrant([grant.permission]); // #2430
        await auditedOnNode(
          grant.node,
          () => writeGrant(`principal:${grant.principalId}`, grant.permission, grant.node, grant.entity, grant.expiresAt),
          () => this.recordAdmin(actor, 'grant', { tenantId: grant.node.tenantId, scopeId: grant.node.scopeId }, null, grant),
          { actor, action: 'grant', request: { ...grant } },
        );
      },
      grantEntityShape: async (actor, grant) => {
        const { tenantId, scopeId } = grant.node;
        this.assertScope(tenantId, scopeId);
        this.refuseReservedGrant(grant.permissions); // #2430
        // One unit on the scope actor (#1678): the marker and its keys land together or not at all.
        await auditedScopePermissionWrite({
          action: 'grantEntityShape', request: { ...grant },
          record: (after) => this.recordAdmin(actor, 'grantEntityShape', { tenantId, scopeId }, null, after),
          write: () => {
            const rt = this.runtime(tenantId, scopeId);
            return rt.actor.turn(() =>
              rt.db.transaction(() => grantEntityShapeIn(switchSqlOf(rt.db), grant.principalId, grant.entity, grant.permissions))(),
            );
          },
          logError: (message, fields) => console.error(message, fields),
        });
      },
      reconcileEntityGrantShapes: async (actor, node, shapes, opts) => {
        const limit = shapeTopUpBatch(opts?.batch);
        const { tenantId, scopeId } = node;
        this.assertScope(tenantId, scopeId);
        // #2430: before any pass, so a refused registry tops nobody up and records no binding.
        const reserved = reservedShapeRefusal(shapes, this.reservedKeys);
        if (reserved) throw substratError('forbidden', reserved);
        const rt = this.runtime(tenantId, scopeId);
        let toppedUp = 0;
        let retired = 0;
        let retirementsLeftOpen = 0;
        // #2071: one bounded transaction per pass, so a large scope never holds one long; each
        // pass resumes where the last one stopped (#2083), until one reports nothing left.
        let after: ShapeCursor | null = null;
        do {
          const pass = await rt.actor.turn(() =>
            rt.db.transaction(() =>
              topUpEntityGrantShapes(switchSqlOf(rt.db), {
                tenantId,
                scopeId,
                shapes,
                now: new Date().toISOString(),
                limit,
                after,
                mintEventId: (ms) => rt.mintEventId(ms),
                version: this.versionId,
              }),
            )(),
          );
          toppedUp += pass.toppedUp;
          retired += pass.retired;
          retirementsLeftOpen += pass.retirementsLeftOpen;
          after = pass.next;
        } while (after);
        const result = { toppedUp, retired, ...(retirementsLeftOpen > 0 ? { retirementsLeftOpen } : {}) };
        if (toppedUp > 0 || retired > 0) {
          this.recordAdmin(actor, 'reconcileEntityGrantShapes', { tenantId, scopeId }, null, { shapes, ...result });
        }
        return result;
      },
      grantToConnection: async (actor: PlatformActorId, raw: ConnectionGrant) => {
        const grant = connectionGrant.parse(raw);
        const check = () => {
          const conn = this.connectionRow(grant.connectionId);
          if (conn.revoked_at) {
            throw new Error(`connection ${grant.connectionId} is revoked — grant nothing to it`);
          }
          // The grant may not reach outside what the connection already is. A
          // connection is keyed (tenant, vertical, provider); letting it hold a
          // permission in another tenant would make the key decorative.
          if (conn.tenant_id !== grant.node.tenantId) {
            throw new Error(
              `connection ${grant.connectionId} belongs to tenant ${conn.tenant_id} and cannot ` +
                `be granted anything in ${grant.node.tenantId}`,
            );
          }
          if (grant.node.scopeId) {
            const scope = this.directory
              .prepare('SELECT tenant_id, vertical FROM scopes WHERE scope_id = ?')
              .get(grant.node.scopeId) as { tenant_id: string; vertical: string | null } | undefined;
            if (!scope || scope.tenant_id !== grant.node.tenantId) {
              throw substratError('not_found', `unknown scope ${grant.node.scopeId} in tenant ${grant.node.tenantId}`);
            }
            if (scope.vertical !== conn.vertical) {
              throw new Error(
                `connection ${grant.connectionId} is for app '${conn.vertical}' and scope ` +
                  `${grant.node.scopeId} runs '${scope.vertical ?? 'none'}'`,
              );
            }
          }
          return conn;
        };
        // #2430: a connection acts for the external provider holding its token, so it is never
        // given a key reserved to a system principal — refused before the tuple and the directory
        // row, so a refused grant is gathered by no later provision. A grant recorded before stays.
        this.refuseReservedGrant([grant.permission]);
        // Once BEFORE the turn, so a refused grant never opens (and so creates) the scope's
        // file; then again inside it, in ONE body on the scope actor (#1678), so the tuple
        // cannot roll back with a stranger's transaction.
        check();
        const tuple = () =>
          writeGrant(
            subjectRef({ kind: 'connection', id: grant.connectionId }),
            grant.permission,
            grant.node,
            undefined,
            grant.expiresAt,
          );
        await onNode(grant.node, () => {
          // #2526: the check, the directory record (#592) and the admin row are one directory unit,
          // with the tuple too at the tenant node, where it is a directory row. A scope tuple lives
          // in the scope's own store and is written after the unit: if it fails, the call throws and
          // the record and its row stand without it. The Cloudflare host's reconcile re-seats a
          // tuple from the record; this host does not (#2586), so a re-grant is what delivers it.
          this.directory.transaction(() => {
            const conn = check();
            if (!grant.node.scopeId) tuple();
            this.directory
              .prepare(
                `INSERT OR REPLACE INTO _substrat_connection_grants
                   (connection_id, tenant_id, vertical, permission, scope_id, expires_at,
                    granted_by, granted_at, revoked_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
              )
              .run(
                grant.connectionId,
                grant.node.tenantId,
                conn.vertical,
                grant.permission,
                grant.node.scopeId ?? null,
                grant.expiresAt ?? null,
                grant.grantedBy,
                new Date().toISOString(),
              );
            this.recordAdmin(
              actor,
              'grantToConnection',
              { tenantId: grant.node.tenantId, scopeId: grant.node.scopeId, vertical: conn.vertical },
              null,
              {
                connectionId: grant.connectionId,
                provider: conn.provider,
                permission: grant.permission,
                node: grant.node,
              },
            );
          })();
          if (grant.node.scopeId) tuple();
        });
      },

      revokeFromConnection: async (actor: PlatformActorId, raw: ConnectionRevoke) => {
        const revoke = connectionRevoke.parse(raw);
        const conn = this.connectionRow(revoke.connectionId);
        if (conn.tenant_id !== revoke.node.tenantId) {
          throw new Error(`connection ${revoke.connectionId} belongs to tenant ${conn.tenant_id}, not ${revoke.node.tenantId}`);
        }
        const scope = this.directory
          .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
          .get(revoke.node.scopeId) as { tenant_id: string } | undefined;
        if (!scope || scope.tenant_id !== revoke.node.tenantId) {
          throw substratError('not_found', `unknown scope ${revoke.node.scopeId} in tenant ${revoke.node.tenantId}`);
        }
        const at = new Date().toISOString();
        // #2732: the tuple first, in the scope's own store and on its actor (#1678), then the
        // directory record (K-21, so no reconcile delivers it again) and the row, only if either moved.
        const tupleChanged = await onNode(revoke.node, () =>
          this.runtime(revoke.node.tenantId, revoke.node.scopeId).db
            .prepare(
              `UPDATE _substrat_tuples SET revoked_at = ?
               WHERE subject = ? AND relation = ? AND object = ? AND revoked_at IS NULL`,
            )
            .run(at, subjectRef({ kind: 'connection', id: revoke.connectionId }), `granted:${revoke.permission}`, `scope:${revoke.node.scopeId}`)
            .changes > 0,
        );
        this.directoryWriteAndAudit(
          () =>
            this.directory
              .prepare(
                `UPDATE _substrat_connection_grants SET revoked_at = ?
                 WHERE connection_id = ? AND tenant_id = ? AND permission = ? AND scope_id = ? AND revoked_at IS NULL`,
              )
              .run(at, revoke.connectionId, revoke.node.tenantId, revoke.permission, revoke.node.scopeId).changes > 0 || tupleChanged,
          () =>
            this.recordAdmin(
              actor,
              'revokeFromConnection',
              { tenantId: revoke.node.tenantId, scopeId: revoke.node.scopeId, vertical: conn.vertical },
              { connectionId: revoke.connectionId, permission: revoke.permission, ...(revoke.revokedBy ? { revokedBy: revoke.revokedBy } : {}) },
              { provider: conn.provider },
            ),
        );
      },

      grantToSystem: async (actor: PlatformActorId, raw: SystemGrant) => {
        // The scheduler's grant (#383) — mirror of grantToConnection. Narrow by
        // construction: it names one module and one permission, and (like every
        // grant) it tombstones on revoke and shows in the permission diff. No
        // provider/vertical cross-check as a connection has: a module's system
        // principal is bound to the module, and a scope only ever runs the modules
        // its own host registered.
        const grant = systemGrant.parse(raw);
        const write = () =>
          writeGrant(
            subjectRef({ kind: 'system', id: grant.moduleId }),
            grant.permission,
            grant.node,
            undefined,
            grant.expiresAt,
          );
        const scope = grant.node.scopeId;
        const audit = () => this.recordAdmin(
          actor,
          'grantToSystem',
          { tenantId: grant.node.tenantId, scopeId: grant.node.scopeId },
          null,
          { moduleId: grant.moduleId, permission: grant.permission, node: grant.node },
        );
        if (scope) {
          // #1666: refused while the module is switched off on this scope. The check and the
          // write share one synchronous body inside one turn on the scope actor, so no switch
          // can move between them — and (#1666 review) neither can land inside an unrelated
          // `invoke`'s open transaction and roll back with it after this verb returned. The
          // turn is re-entrant: from inside one of this scope's tasks it joins that task.
          // Restore is the lever; a grant is not.
          await auditedScopePermissionWrite({
            action: 'grantToSystem', request: { moduleId: grant.moduleId, permission: grant.permission, node: grant.node,
              expiresAt: grant.expiresAt ?? null, grantedBy: grant.grantedBy },
            record: (after) => this.recordAdmin(actor, 'grantToSystem', { tenantId: grant.node.tenantId, scopeId: scope }, null, after),
            write: () => {
              const rt = this.runtime(grant.node.tenantId, scope);
              return rt.actor.turn(() => {
                if (systemSwitchedOff(switchSqlOf(rt.db), grant.moduleId)) {
                  throw substratError('conflict', systemSwitchedOffMessage(grant.moduleId, scope));
                }
                write();
              });
            },
            logError: (message, fields) => console.error(message, fields),
          });
        } else {
          // Tenant-level: a directory write, which no scope's transaction can hold. #1743:
          // refused while the record holds the module off on any scope (`scopesSwitchedOffFor`);
          // the record, the tenant tuple and (#2526) the row share the directory, so this is one
          // transaction.
          this.directoryWriteAndAudit(() => {
            const off = scopesSwitchedOffFor(switchSqlOf(this.directory), grant.node.tenantId, grant.moduleId);
            if (off.length > 0) throw substratError('conflict', tenantSystemSwitchedOffMessage(grant.moduleId, off));
            write();
            return true;
          }, audit);
        }
      },

      // #1666: the schedule kill switch and its lever back — `system-switch.ts` is the
      // whole rule, shared with the Cloudflare adapter; this is the directory check, the
      // transaction and the audit row around it.
      revokeFromPeer: async (actor: PlatformActorId, raw: PeerSwitch) => switchPeerAt(actor, raw, 'off'),
      restoreToPeer: async (actor: PlatformActorId, raw: PeerSwitch) => switchPeerAt(actor, raw, 'on'),
      revokeFromSystem: async (actor: PlatformActorId, raw: SystemSwitch) => switchSystem(actor, raw, 'off'),
      restoreToSystem: async (actor: PlatformActorId, raw: SystemSwitch) => switchSystem(actor, raw, 'on'),
      // #1674: the switch's status read — same gate, the admin log to explain an `off`
      // entry. Nothing to delegate here: the pure adapter's scope storage IS the store.
      systemGrantsStatus: systemGrantsStatusOf,
      // #1674: the switch's directory record — the fleet read, and the re-assert (whose body
      // is `reassertSwitchesInTurn`; this is the scope check and the turn around it).
      listSystemSwitches: async (actor: PlatformActorId, filter?: SystemSwitchRecordFilter) => {
        const rows = listSystemSwitchRecords(switchSqlOf(this.directory), filter);
        this.recordAccess(
          actor,
          'listSystemSwitches',
          { tenantId: (filter?.tenantId as TenantId | undefined) ?? null },
          filter ?? null,
          rows.length,
        );
        return rows.map((r) => systemSwitchRecord.parse(r));
      },
      tenantHeldSystemModules: async (actor: PlatformActorId, tenantId: TenantId, moduleIds: readonly ModuleId[]) => {
        const now = this.clock();
        const held = tenantHeldOf(switchSqlOf(this.directory), 'system', tenantId, moduleIds, now) as ModuleId[];
        this.recordAccess(actor, 'tenantHeldSystemModules', { tenantId }, { moduleIds: [...moduleIds] }, held.length);
        return held;
      },
      peerSwitchCarry: async (actor: PlatformActorId, node: { tenantId: TenantId; scopeId: ScopeId }) => {
        const directorySql = switchSqlOf(this.directory);
        const switchedOffPeers = switchedOffOf(directorySql, 'peer', node.tenantId, node.scopeId);
        const tenantHeldPeers = tenantHeldOf(directorySql, 'peer', node.tenantId, switchedOffPeers, this.clock());
        const all = switchFencesOf(directorySql, 'peer', node.tenantId, node.scopeId);
        const fences = Object.fromEntries(switchedOffPeers.map((v) => [v, all.get(v)!]));
        this.recordAccess(actor, 'peerSwitchCarry', node, null, switchedOffPeers.length);
        return { switchedOffPeers, tenantHeldPeers, fences };
      },
      reassertSystemSwitches: async (
        actor: PlatformActorId,
        node: { tenantId: TenantId; scopeId: ScopeId },
        opts?: SystemSwitchReassertOptions,
      ) => {
        this.assertScope(node.tenantId, node.scopeId);
        const rt = this.runtime(node.tenantId, node.scopeId);
        return rt.actor.turn(() => this.reassertSwitchesInTurn(rt, actor, node.tenantId, node.scopeId, opts));
      },
      peerGrantsStatus: peerGrantsStatusOf,
      // #1672 — the platform's two capability verbs, both a turn on the scope actor
      // (#1678: every scope-level admin write takes one, so none lands mid-invoke inside a
      // stranger's transaction) and both in the admin log without the secret or its hash.
      mintCapability: async (
        actor: PlatformActorId,
        tenantId: TenantId,
        scopeId: ScopeId,
        input: BecomeCapabilityInput,
      ): Promise<MintedCapability> => {
        return auditedScopePermissionWrite({
          action: 'mintCapability', request: {
            mode: 'become',
            principal: input.principal,
            expiresAt: input.expiresAt,
            maxUses: input.maxUses,
            label: input.label ?? null,
          },
          record: (after) => this.recordAdmin(actor, 'mintCapability', { tenantId, scopeId }, null, after),
          write: async () => {
            const rt = await this.openActiveScope(tenantId, scopeId);
            return rt.actor.turn(() => mintBecomeCapability(spineSql(rt.db), input, actor, this.clock()));
          },
          outcome: (minted) => ({ phase: 'applied', details: { capabilityId: minted.id } }),
          onUnrecordedOutcome: (minted, error) => ({ ...minted, auditWarning: auditWarningOf('the capability mint', error) }),
          logError: (message, fields) => console.error(message, fields),
        });
      },
      revokeCapability: async (
        actor: PlatformActorId,
        tenantId: TenantId,
        scopeId: ScopeId,
        capabilityId: CapabilityId,
      ): Promise<void> => {
        const scope = this.directory
          .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
          .get(scopeId) as { tenant_id: string } | undefined;
        if (!scope || scope.tenant_id !== tenantId) {
          throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
        }
        const rt = this.runtime(tenantId, scopeId);
        await this.applyPendingMigrations(rt);
        // #1686: the same intent-then-outcome rows the hosted adapter writes around its revoke.
        await auditedCapabilityRevoke({
          capabilityId,
          scopeId,
          record: (before, after) => this.recordAdmin(actor, 'revokeCapability', { tenantId, scopeId }, before, after),
          revoke: async () =>
            (await rt.actor.turn(() =>
              rt.db.transaction(() => revokeCapabilityAsPlatform(spineSql(rt.db), capabilityId, actor, this.clock()))(),
            )) ?? null,
          logError: (message, fields) => console.error(message, fields),
        });
      },

      // #1686 — the operator's read of the directory `ctx.capabilities.list` reads. The
      // denial log's discipline: `scopeReadDbFor` is the K-3 cross-check, the read is the
      // kernel's one (`readCapabilityPage`: no `token_hash` column in it), and the read leaves a K-24 row.
      listCapabilities: async (
        actor,
        tenantId: TenantId,
        scopeId: ScopeId,
        filter?: CapabilityFilter,
      ): Promise<CapabilityPage> => {
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const page = readCapabilityPage(spineSql(db), filter);
        this.recordAccess(actor, 'listCapabilities', { tenantId, scopeId }, filter ?? null, page.entries.length);
        return page;
      },

      grantToOrg: async (actor, orgId, permission, node, entity) => {
        // The org must exist in the node's tenant. A grant to a phantom org is
        // worse than an error: it looks applied, resolves for nobody, and shows up
        // in the permission diff as though access were conferred.
        // Checked once before the turn, so a refusal opens no scope file; then again with
        // the write in one body, on the scope actor when the node is a scope (#1678).
        requireOrg(node.tenantId, orgId);
        this.refuseReservedGrant([permission]); // #2430: an org's members are people
        await auditedOnNode(
          node,
          () => {
            requireOrg(node.tenantId, orgId);
            writeGrant(`org:${orgId}`, permission, node, entity);
          },
          () => this.recordAdmin(actor, 'grantToOrg', { tenantId: node.tenantId, scopeId: node.scopeId }, null, { orgId, permission, node, entity }),
          { actor, action: 'grantToOrg', request: { orgId, permission, node, entity } },
        );
      },
      // -- vertical + version registry (#31) ---------------------------------

      // -- the hostname map (K-26) -------------------------------------------

      bindHostname: async (actor: PlatformActorId, input: BindHostnameInput) => {
        const parsed = bindHostnameInput.parse(input);
        // #2526: the scope, the holder it judges, the demotion, the bind and the row are one
        // directory unit, so a name bound elsewhere meanwhile is refused rather than moved.
        let vertical: string | null = null;
        this.directoryWriteAndAudit(() => {
          const scope = this.directory
            .prepare('SELECT tenant_id, vertical FROM scopes WHERE scope_id = ?')
            .get(parsed.scopeId) as { tenant_id: string; vertical: string | null } | undefined;
          if (!scope || scope.tenant_id !== parsed.tenantId) {
            throw substratError('not_found', `unknown scope ${parsed.scopeId} in tenant ${parsed.tenantId}`);
          }
          vertical = scope.vertical;
          const existing = this.directory
            .prepare(
              `SELECT h.scope_id AS scope_id, s.status AS scope_status
                 FROM hostnames h LEFT JOIN scopes s ON s.scope_id = h.scope_id
                WHERE h.hostname = ?`,
            )
            .get(parsed.hostname) as { scope_id: string; scope_status: string | null } | undefined;
          const holderReleased =
            existing?.scope_status === 'archived' || existing?.scope_status === 'reaped';
          if (existing && existing.scope_id !== parsed.scopeId && !holderReleased) {
            // A hostname is globally unique and routes to exactly one place. Silently
            // rebinding it would move another tenant's traffic. Exception: the holder is
            // ARCHIVED or REAPED (a deleted app, storage since wiped) — it released the
            // name, so the rebind reclaims it.
            throw substratError('conflict', `hostname '${parsed.hostname}' is already bound to another scope`);
          }
          // Exactly one canonical per (scope, surface): "which one do certs and
          // redirects use" has to have one answer, so a new canonical demotes the old.
          if (parsed.canonical) {
            this.directory
              .prepare('UPDATE hostnames SET canonical = 0 WHERE scope_id = ? AND surface = ?')
              .run(parsed.scopeId, parsed.surface);
          }
          this.directory
            .prepare(
              // INSERT OR REPLACE resets issuance columns — a (re)bind starts a fresh
              // lifecycle, so any prior CF hostname id / DNS records must not linger.
              `INSERT OR REPLACE INTO hostnames
                 (hostname, tenant_id, scope_id, vertical_slug, surface, region,
                  status, status_note, canonical, created_at, custom_hostname_id, validation_records)
               VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL, NULL)`,
            )
            .run(
              parsed.hostname,
              parsed.tenantId,
              parsed.scopeId,
              scope.vertical,
              parsed.surface,
              parsed.region,
              parsed.canonical ? 1 : 0,
              new Date().toISOString(),
            );
          return true;
        }, () => this.recordAdmin(
          actor,
          'bindHostname',
          { tenantId: parsed.tenantId, scopeId: parsed.scopeId, vertical },
          null,
          parsed,
        ));
      },
      setHostnameStatus: async (actor, raw: string, status, note?: string) => {
        const hostname = raw.toLowerCase(); // DNS is case-insensitive; the map is normalized
        // #2526: the row's read (its `before`, and the no-op judgement), the write and the
        // admin row are one directory unit.
        let row: { tenant_id: string; scope_id: string; status: string } | undefined;
        this.directoryWriteAndAudit(() => {
          row = this.directory
            .prepare('SELECT tenant_id, scope_id, status FROM hostnames WHERE hostname = ?')
            .get(hostname) as typeof row;
          if (!row) throw substratError('not_found', `unknown hostname '${hostname}'`);
          if (row.status === status) return false; // idempotent, and a no-op is not audited
          this.directory
            .prepare('UPDATE hostnames SET status = ?, status_note = ? WHERE hostname = ?')
            .run(status, note ?? null, hostname);
          return true;
        }, () => this.recordAdmin(
          actor,
          'setHostnameStatus',
          { tenantId: row!.tenant_id as TenantId, scopeId: row!.scope_id as ScopeId },
          { status: row!.status },
          { status, note: note ?? null },
        ));
      },
      setHostnameIssuance: async (actor, raw, fields) => {
        const hostname = raw.toLowerCase(); // DNS is case-insensitive; the map is normalized
        const recordsJson = fields.validationRecords.length
          ? JSON.stringify(fields.validationRecords)
          : null;
        // #2526: the row's read (its `before`, and the no-op judgement), the write and the
        // admin row are one directory unit.
        let row: { tenant_id: string; scope_id: string; status: string; custom_hostname_id: string | null; validation_records: string | null } | undefined;
        this.directoryWriteAndAudit(() => {
          row = this.directory
            .prepare(
              'SELECT tenant_id, scope_id, status, custom_hostname_id, validation_records FROM hostnames WHERE hostname = ?',
            )
            .get(hostname) as typeof row;
          if (!row) throw substratError('not_found', `unknown hostname '${hostname}'`);
          const idUnchanged =
            fields.customHostnameId === undefined || fields.customHostnameId === row.custom_hostname_id;
          // A poll that changes nothing is not an event — skip it, so the reconcile sweep
          // does not append a no-op admin-log row every interval.
          if (
            row.status === fields.status &&
            (row.validation_records ?? null) === recordsJson &&
            idUnchanged
          ) {
            return false;
          }
          if (fields.customHostnameId !== undefined) {
            this.directory
              .prepare(
                'UPDATE hostnames SET status = ?, status_note = ?, custom_hostname_id = ?, validation_records = ? WHERE hostname = ?',
              )
              .run(fields.status, fields.note ?? null, fields.customHostnameId, recordsJson, hostname);
          } else {
            this.directory
              .prepare(
                'UPDATE hostnames SET status = ?, status_note = ?, validation_records = ? WHERE hostname = ?',
              )
              .run(fields.status, fields.note ?? null, recordsJson, hostname);
          }
          return true;
        }, () => this.recordAdmin(
          actor,
          'setHostnameIssuance',
          { tenantId: row!.tenant_id as TenantId, scopeId: row!.scope_id as ScopeId },
          { status: row!.status },
          { status: fields.status, note: fields.note ?? null },
        ));
      },
      unbindHostname: async (actor, raw: string, owner) => {
        const hostname = raw.toLowerCase(); // DNS is case-insensitive; the map is normalized
        // One statement: the row it removes is the row it audits, and an owner is judged by the
        // delete itself, so a name rebound to another scope in between is left alone (#2285).
        // #2526: the delete and its admin row are one directory unit.
        let row: { tenant_id: string; scope_id: string; status: string } | undefined;
        this.directoryWriteAndAudit(() => {
          row = this.directory
            .prepare(`DELETE FROM hostnames WHERE hostname = ?${owner ? ' AND tenant_id = ? AND scope_id = ?' : ''}
              RETURNING tenant_id, scope_id, status`)
            .get(hostname, ...(owner ? [owner.tenantId, owner.scopeId] : [])) as typeof row;
          return row !== undefined; // idempotent, and a no-op is not audited
        }, () => this.recordAdmin(
          actor,
          'unbindHostname',
          { tenantId: row!.tenant_id as TenantId, scopeId: row!.scope_id as ScopeId },
          { hostname, status: row!.status },
          null,
        ));
      },
      listHostnames: async (actor, filter) => {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter?.tenantId) { where.push('tenant_id = ?'); params.push(filter.tenantId); }
        if (filter?.scopeId) { where.push('scope_id = ?'); params.push(filter.scopeId); }
        if (filter?.status) { where.push('status = ?'); params.push(filter.status); }
        if (filter?.verticalSlug) { where.push('vertical_slug = ?'); params.push(filter.verticalSlug); }
        const tail = keysetTail(where, params, 'hostname', filter);
        let sql = 'SELECT * FROM hostnames';
        if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
        sql += tail;
        const rows = this.directory.prepare(sql).all(...params) as HostnameRow[];
        this.recordAccess(
          actor,
          'listHostnames',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter,
          rows.length,
        );
        return rows.map(mapHostname);
      },
      // #1706: the directory's answer to "vertical Y in tenant T", by the kernel's one rule.
      // Names match EXACTLY: this is the cross-vertical edges' read (the import cursor's
      // producer). A peer call's tenant-pinned spelling is `resolvePeerInstance`'s (#2252).
      resolveVerticalInstance: async (tenantId: TenantId, vertical: string): Promise<VerticalResolution> => {
        const tenant: PeerTenant = { id: tenantId, slug: null };
        return resolveVerticalInstanceFrom(this.peerCandidates(tenant, vertical), tenant, vertical);
      },
      resolvePeerInstance: async (tenantId: TenantId, callerScopeId: ScopeId, vertical: string) => {
        // D-83 (#3530 step 5): a caller that is not an install is answered per environment.
        const tenant = this.peerTenant(tenantId);
        const perEnvironment = environmentPeerResolutionIn(switchSqlOf(this.directory), tenant, callerScopeId, vertical);
        if (perEnvironment) return perEnvironment;
        const candidates = this.peerCandidates(tenant, vertical);
        const binding = peerBindingFor(this.heldPeerBindings(tenantId, callerScopeId), candidates, tenant, vertical);
        return resolvePeerInstanceFrom(candidates, tenant, vertical, (binding?.targetScopeId as ScopeId | undefined) ?? null, binding?.invalidated, (binding?.contracts?.length ?? 0) > 0);
      },
      peerBinding: async (actor: PlatformActorId, tenantId: TenantId, callerScopeId: ScopeId, vertical: string) => {
        const tenant = this.peerTenant(tenantId);
        const row = peerBindingFor(this.heldPeerBindings(tenantId, callerScopeId), this.peerCandidates(tenant, vertical), tenant, vertical);
        this.recordAccess(actor, 'peerBinding', { tenantId, scopeId: callerScopeId }, { vertical }, row ? 1 : 0);
        return row;
      },
      peerBindings: async (actor: PlatformActorId, tenantId: TenantId, callerScopeId: ScopeId) => {
        const rows = this.heldPeerBindings(tenantId, callerScopeId);
        this.recordAccess(actor, 'peerBindings', { tenantId, scopeId: callerScopeId }, null, rows.length);
        return rows;
      },
      // App contracts step 5: the live contract bindings pointing at a scope, which its provision seats.
      contractBindingsTo: async (actor: PlatformActorId, tenantId: TenantId, targetScopeId: ScopeId) => {
        const rows = withPersonalUses(switchSqlOf(this.directory), contractBindingsToIn(switchSqlOf(this.directory), tenantId, targetScopeId));
        this.recordAccess(actor, 'contractBindingsTo', { tenantId, scopeId: targetScopeId }, null, rows.length);
        return rows;
      },
      contractBindingTargets: async (actor: PlatformActorId) => {
        const rows = withPersonalUsesOfTargets(switchSqlOf(this.directory), contractBindingTargetsIn(switchSqlOf(this.directory)));
        this.recordAccess(actor, 'contractBindingTargets', {}, null, rows.length);
        return rows;
      },
      // #3625 (K-64): the home scope of (tenant, app, environment). The rule is the kernel's (`home-scope.ts`).
      homeScopeOf: async (actor: PlatformActorId, tenantId: TenantId, vertical: string, environment?: string) => {
        const scopeId = homeScopeIn(switchSqlOf(this.directory), tenantId, vertical, environment);
        this.recordAccess(actor, 'homeScopeOf', { tenantId }, { vertical, environment: environment ?? 'prod' }, scopeId ? 1 : 0);
        return scopeId;
      },
      // D-83 (#3530 step 3): an app's environments. The rule is the kernel's (`app-environments.ts`).
      listEnvironments: async (actor: PlatformActorId, tenantId: TenantId, vertical: string) => {
        const rows = environmentsOf(switchSqlOf(this.directory), tenantId, vertical);
        this.recordAccess(actor, 'listEnvironments', { tenantId }, { vertical }, rows.length);
        return rows;
      },
      defineEnvironment: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string }) =>
        this.directory.transaction(() => {
          const out = defineEnvironmentIn(switchSqlOf(this.directory), input, { at: new Date().toISOString(), by: actor });
          if (out.created) {
            this.recordAdmin(actor, 'defineEnvironment', { tenantId: input.tenantId, scopeId: out.scopeId, vertical: input.vertical },
              null, { vertical: input.vertical, scopeId: out.scopeId });
          }
          return { environment: out.environment, created: out.created };
        })(),
      removeEnvironment: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string }) =>
        this.directory.transaction(() => {
          const out = removeEnvironmentIn(switchSqlOf(this.directory), input);
          if (out.removed) {
            this.recordAdmin(actor, 'removeEnvironment', { tenantId: input.tenantId, scopeId: out.scopeId, vertical: input.vertical },
              { vertical: input.vertical, scopeId: out.scopeId }, null);
          }
          return { removed: out.removed };
        })(),
      claimEnvironmentServe: async (_actor, input, claim, leaseMs) =>
        this.directory.transaction(() => {
          const now = Date.now();
          return claimEnvironmentServeIn(switchSqlOf(this.directory), input, claim,
            { now: new Date(now).toISOString(), until: new Date(now + leaseMs).toISOString() });
        })(),
      releaseEnvironmentServe: async (_actor, input, claim) => {
        releaseEnvironmentServeIn(switchSqlOf(this.directory), input, claim);
      },
      setEnvironmentServing: async (actor, input, next, expected, claim, acknowledge, change) =>
        this.directory.transaction(() => {
          // #3638: judged against what this environment serves, in the write that moves it.
          const ack = acknowledge === undefined ? undefined : environmentServeAcknowledgement.parse(acknowledge);
          const out = setEnvironmentServingIn(switchSqlOf(this.directory), input, next, expected, claim, ack, change);
          if (!out.moved) {
            throw substratError('precondition_failed',
              `the environment '${input.name}' of '${input.vertical}' serves another record than the one this serve was diffed from: read it again`);
          }
          this.recordAdmin(actor, 'setEnvironmentServing', { tenantId: input.tenantId, scopeId: out.scopeId, vertical: input.vertical },
            out.before ? { ref: out.before.ref, versionId: out.before.versionId } : null,
            // #3638: the acknowledgement is recorded with this environment's serve, as a promote's is with prod's.
            { vertical: input.vertical, scopeId: out.scopeId, ref: next.ref, versionId: next.versionId, ...(ack ? { acknowledged: ack } : {}),
              ...environmentServeChangeAudit(change) });
        })(),
      // #3530 step 6: an environment given connections of its own, and the rule every connection door asks.
      setEnvironmentEffects: async (actor, input, effects) =>
        this.directory.transaction(() => {
          const out = setEnvironmentEffectsIn(switchSqlOf(this.directory), input, effects);
          if (out.changed) {
            this.recordAdmin(actor, 'setEnvironmentEffects', { tenantId: input.tenantId, scopeId: out.scopeId, vertical: input.vertical },
              { effects: out.before }, { vertical: input.vertical, scopeId: out.scopeId, effects });
          }
          return { changed: out.changed, before: out.before };
        })(),
      connectionReach: async (_actor, tenantId, scopeId) => connectionReachIn(switchSqlOf(this.directory), tenantId, scopeId),

      recordedConnector: async (_actor, tenantId, scopeId, provider) =>
        environmentRecordedConnectorIn(switchSqlOf(this.directory), tenantId, scopeId, provider),
      // D-93 Q3: a recording of a connector an environment holds.
      setEnvironmentConnectorRecording: async (actor, input, provider, recording) =>
        this.directory.transaction(() => {
          const out = setEnvironmentConnectorRecordingIn(switchSqlOf(this.directory), input, provider, recording);
          if (out.changed) {
            this.recordAdmin(actor, 'setEnvironmentConnectorRecording', { tenantId: input.tenantId, scopeId: out.scopeId, vertical: input.vertical },
              { recorded: out.had }, { vertical: input.vertical, scopeId: out.scopeId, provider, recorded: recording !== null });
          }
          return { changed: out.changed, had: out.had };
        })(),
      // D-83 (#3530): a recording an environment's calls to an app with no pair are answered from.
      setEnvironmentPeerRecording: async (actor, input, target, raw) => {
        // Scrubbed here, whatever the recording's mark says (`scrubbedPeerRecordingOf`), before the transaction.
        const recording = await scrubbedPeerRecordingOf(raw);
        return this.directory.transaction(() => {
          const out = setEnvironmentPeerRecordingIn(switchSqlOf(this.directory), input, target, recording);
          if (out.changed) {
            this.recordAdmin(actor, 'setEnvironmentPeerRecording', { tenantId: input.tenantId, scopeId: out.scopeId, vertical: input.vertical },
              { recorded: out.had }, { vertical: input.vertical, scopeId: out.scopeId, target, recorded: recording !== null });
          }
          return { changed: out.changed, had: out.had };
        })();
      },
      setEnvironmentPeerPair: async (actor, input, target, pair) =>
        this.directory.transaction(() => {
          const out = setEnvironmentPeerPairIn(switchSqlOf(this.directory), input, target, pair);
          if (out.changed) {
            this.recordAdmin(actor, 'setEnvironmentPeerPair', { tenantId: input.tenantId, scopeId: out.scopeId, vertical: input.vertical },
              { paired: out.before !== null, pair: out.before }, { vertical: input.vertical, scopeId: out.scopeId, target, paired: pair !== null, pair });
          }
          return { changed: out.changed, before: out.before };
        })(),
      setEnvironmentSetting: async (actor, input, key, value) =>
        this.directory.transaction(() => {
          const out = setEnvironmentSettingIn(switchSqlOf(this.directory), input, key, value);
          // Names the key and whether a value is held; never the value, which a person typed.
          if (out.changed) {
            const row = environmentSettingAudit(input.vertical, key, out, { set: value !== null, secret: false });
            this.recordAdmin(actor, 'setEnvironmentSetting', { tenantId: input.tenantId, scopeId: out.scopeId, vertical: input.vertical },
              row.before, row.after);
          }
          return out;
        })(),
      setEnvironmentSecret: async (actor, input, key, value) => {
        assertEnvironmentSetting(key, value);
        const sealed = await this.secretBox.seal(value);
        return this.directory.transaction(() => {
          const out = setEnvironmentSecretIn(switchSqlOf(this.directory), input, key, sealed, new Date().toISOString());
          const row = environmentSettingAudit(input.vertical, key, out, { set: true, secret: true });
          this.recordAdmin(actor, 'setEnvironmentSetting', { tenantId: input.tenantId, scopeId: out.scopeId, vertical: input.vertical },
            row.before, row.after);
          return out;
        })();
      },
      openEnvironmentSecrets: async (actor, input, keys) => {
        const out = await openEnvironmentSecretRows(this.secretBox, input.name, environmentSecretsIn(switchSqlOf(this.directory), input), keys);
        // The K-24 receipt: the app and the keys opened, never a value.
        this.recordAccess(actor, 'openEnvironmentSecrets', { tenantId: input.tenantId },
          { vertical: input.vertical, keys: Object.keys(out) }, Object.keys(out).length);
        return out;
      },
      setPeerBinding: async (_actor: PlatformActorId, tenantId: TenantId, callerScopeId: ScopeId, vertical: string, targetScopeId: ScopeId | null, contracts?: readonly string[], how?: { readonly keepHeld?: boolean; readonly expectHeld?: boolean; readonly people?: boolean }) => {
        // Step 5b: the installs whose bound markers this write moves, converged once it commits.
        let touched: ScopeId[] = [];
        const out = this.directory.transaction(() => {
          const caller = this.directory.prepare(
            'SELECT tenant_id, status, kind, forked_from FROM scopes WHERE scope_id = ?',
          ).get(callerScopeId) as { tenant_id: string; status: string; kind: string | null; forked_from: string | null } | undefined;
          if (!caller || caller.tenant_id !== tenantId || caller.status !== 'active' || !isPrimaryScopeRow(caller)) {
            throw substratError('not_found', 'calling app is not a live primary scope in this tenant');
          }
          const tenant = this.peerTenant(tenantId);
          const rows = this.heldPeerBindings(tenantId, callerScopeId);
          const scopes = this.peerCandidates(tenant, vertical);
          const write = peerBindingWrite(rows, scopes, tenant, vertical, targetScopeId);
          // App contracts step 5: absent keeps the row's contracts, so moving a binding keeps what it was made for.
          const before = contractsColumnOf(write.held?.contracts);
          const held = contractsColumnAfter(contractsColumnOf(contracts), before);
          const previous = write.held?.targetScopeId ?? null;
          if (how?.expectHeld && (previous === null || previous !== targetScopeId || write.held?.invalidated === true)) {
            throw substratError('conflict', peerBindingGoneMessage);
          }
          // Backfill cannot replace a choice made under another spelling after the planning read.
          if (how?.people && (how.keepHeld || how.expectHeld) && rows.some((row) => row.people && row !== write.held)) {
            throw substratError('conflict', peerBindingGoneMessage);
          }
          // K-63: absent keeps the row's people record, so a binding moved to another install of the master stays its.
          const peopleBefore = write.held?.people === true ? 1 : null;
          const people = peopleColumnAfter(how?.people, peopleBefore);
          if (targetScopeId !== null) {
            // The rule a call resolves the binding by, with the contracts the row will hold, so none is
            // recorded that no call could reach: a child scope only for a contract (D-84 as D-94 amends it).
            const target = scopes.find((s) => s.id === targetScopeId);
            if (!target || !isBoundPeerTarget(target, scopes, tenant, vertical, !people && contractListOf(held).length > 0)) {
              throw substratError('not_found', 'target is not a live primary instance of this app in this tenant');
            }
          }
          if (how?.keepHeld && previous !== null && previous !== targetScopeId) throw substratError('conflict', peerBindingHeldMessage(previous));
          const changed = write.changed || (targetScopeId !== null && (held !== before || people !== peopleBefore));
          const drop = this.directory.prepare('DELETE FROM peer_bindings WHERE tenant_id = ? AND caller_scope_id = ? AND vertical = ?');
          for (const name of write.drop) drop.run(tenantId, callerScopeId, name);
          if (changed && targetScopeId !== null) {
            // One people master per caller. Keep the other app's ordinary binding and contracts.
            if (people === 1) this.directory.prepare(
              'UPDATE peer_bindings SET people = NULL WHERE tenant_id = ? AND caller_scope_id = ? AND vertical <> ? AND people = 1',
            ).run(tenantId, callerScopeId, vertical);
            this.directory.prepare(
              `INSERT INTO peer_bindings (tenant_id, caller_scope_id, vertical, target_scope_id, contracts, people)
               VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, caller_scope_id, vertical)
               DO UPDATE SET target_scope_id = excluded.target_scope_id, invalidated = 0, contracts = excluded.contracts, people = excluded.people`,
            ).run(tenantId, callerScopeId, vertical, targetScopeId, held, people);
          }
          const left = rows.filter((b) => b.contracts && (b.vertical === vertical || write.drop.includes(b.vertical))).map((b) => b.targetScopeId);
          if (changed) touched = [...new Set([...left, ...(held !== null && targetScopeId !== null ? [targetScopeId] : [])])];
          return { changed, previous };
        })();
        for (const target of touched) await this.convergeContractBindingsLocal(tenantId, target);
        return out;
      },
      resolveHostname: async (raw: string) => {
        // The router's per-request read. No actor, not logged — same carve-out as
        // resolveIdentity (K-24): this is a machine path, not a staff read.
        // Like readRoute in Cloudflare, require an active binding, correctly paired
        // active scope and active owning tenant. Refusal leaves the binding intact.
        const hostname = raw.toLowerCase();
        // Join the scope's dispatch script in the same read (orchestration.md §5.4).
        // A scope on the stable serving script (#286) routes THERE; falls back to the
        // bound version's own script. LEFT joins: neither resolves with null.
        // `outbound_json` mirrors the Cloudflare directory read (#303, D-46): the declared
        // outbound surface of the code this dispatch runs — the serving version's when the
        // stable serving script wins, the bound version's on the per-version fallback.
        const r = this.directory
          .prepare(
            `SELECT h.tenant_id, h.scope_id, h.vertical_slug, h.surface, h.region,
                    COALESCE(s.serving_ref, vv.deployment_ref) AS deployment_ref,
                    -- #3530 step 4: a scope on its environment's own script runs the version it is
                    -- bound to, which is what that script was last served (\`ae\`, null otherwise).
                    CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL
                         THEN json_extract(sv.manifest_json, '$.outbound')
                         ELSE json_extract(vv.manifest_json, '$.outbound') END AS outbound_json,
                    -- D-86: the public read of the same version, as the Cloudflare read lifts it.
                    CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL
                         THEN json_extract(sv.manifest_json, '$.publicRead')
                         ELSE json_extract(vv.manifest_json, '$.publicRead') END AS public_read_json,
                    s.kind, s.forked_from,
                    -- D-88: the tenant's own copy of its payer's serving hold, as the Cloudflare read lifts it.
                    t.serving_held_until,
                    -- #2005: the scope's own addresses, bounded as the Cloudflare read bounds them.
                    (SELECT json_group_array(sh.hostname) FROM (
                       -- Pinned like the Cloudflare read: a range on the scope, never every
                       -- active hostname through hostnames_status.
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
                AND s.status = 'active' AND t.status = 'active'`,
          )
          .get(hostname) as
          | {
              tenant_id: string;
              scope_id: string;
              vertical_slug: string | null;
              surface: string;
              region: string | null;
              deployment_ref: string | null;
              outbound_json: string | null;
              public_read_json: string | null;
              kind: string | null;
              forked_from: string | null;
              serving_held_until: string | null;
              scope_hostnames_json: string;
            }
          | undefined;
        if (!r) return undefined;
        let outboundHosts: string[] | null = null;
        if (r.outbound_json) {
          try {
            const parsed = JSON.parse(r.outbound_json) as unknown;
            if (Array.isArray(parsed)) {
              outboundHosts = parsed.filter((h): h is string => typeof h === 'string');
            }
          } catch {
            // Malformed JSON never breaks routing — the request dispatches unenforced.
          }
        }
        return routeTarget.parse({
          tenantId: r.tenant_id,
          scopeId: r.scope_id,
          verticalSlug: r.vertical_slug,
          deploymentRef: r.deployment_ref ?? null,
          surface: r.surface,
          region: r.region,
          outboundHosts,
          publicRead: publicReadOfJson(r.public_read_json),
          // #2005: the egress worker holds a fork or a preview to no third-party egress.
          primary: isPrimaryScopeRow(r),
          hostnames: JSON.parse(r.scope_hostnames_json) as string[],
          // D-88: a malformed hold reads as none and never breaks routing, as the Cloudflare read's does.
          servingHeldUntil: instant.safeParse(r.serving_held_until).data ?? null,
        });
      },
      registerVertical: async (actor: PlatformActorId, input: RegisterVerticalInput) => {
        const parsed = registerVerticalInput.parse(input);
        const envSpecJson = parsed.envSpec ? JSON.stringify(parsed.envSpec) : null;
        // The four registry-driven-install fields ride as one JSON blob (marketplace-publish.md §3).
        const installSpec: Record<string, unknown> = {};
        if (parsed.entitlements) installSpec.entitlements = parsed.entitlements;
        if (parsed.ownerGrants) installSpec.ownerGrants = parsed.ownerGrants;
        if (parsed.provides) installSpec.provides = parsed.provides;
        if (parsed.requires) installSpec.requires = parsed.requires;
        // The declared vertical-defined connectors (vertical-connectors.md §7.2), the dashboard's door.
        if (parsed.connectors) installSpec.connectors = parsed.connectors;
        if (parsed.provisions) installSpec.provisions = parsed.provisions;
        if (parsed.sendsEmail) installSpec.sendsEmail = parsed.sendsEmail;
        // Where the scope lifecycle is held (#1713) — read by the lifecycle delivery's targets.
        if (parsed.lifecycle) installSpec.lifecycle = parsed.lifecycle;
        if (parsed.surfaces) installSpec.surfaces = parsed.surfaces;
        const installSpecJson = Object.keys(installSpec).length ? JSON.stringify(installSpec) : null;
        const existing = readVertical(parsed.slug);
        if (existing) {
          // D-94: a scope builder's push writes only to an app recorded as built for its scope. Judged
          // here, on the row this write is for: the app may have been registered by its tenant while
          // the push's bundle was uploading.
          if (parsed.builtForScope && existing.builtForScope !== parsed.builtForScope) {
            throw substratError('conflict', `app '${parsed.slug}' was not built for scope ${parsed.builtForScope}`);
          }
          // Idempotent on an identical registration. A conflicting one throws:
          // changing a vertical's source silently rebinds what every scope on it
          // is understood to be running. A changed owner is the sharper form of that —
          // claim-on-first-push (builder-plane.md) fixes a slug's owner at first push.
          if (
            existing.source === parsed.source &&
            existing.name === parsed.name &&
            existing.ownerTenant === parsed.ownerTenant
          ) {
            // The env-spec is not identity — it evolves with the manifest, so refresh it
            // on an otherwise-identical re-registration (a builtin seed re-registers) so
            // a declared config change propagates without a conflict.
            this.directory
              .prepare('UPDATE verticals SET env_spec = ?, install_spec = ? WHERE slug = ?')
              .run(envSpecJson, installSpecJson, parsed.slug);
            // For BUILTIN verticals `listed` is seed metadata too (derived from the catalog's
            // `connected` flag), so it refreshes alongside — without this, rows registered
            // before they were listable stay unlisted forever (the empty-marketplace bug).
            // A pushed vertical's `listed` is the staff publish decision — never touched.
            if (parsed.source === 'builtin') {
              this.directory
                .prepare('UPDATE verticals SET listed = ? WHERE slug = ?')
                .run(parsed.listed ? 1 : 0, parsed.slug);
            }
            return;
          }
          if (existing.ownerTenant !== parsed.ownerTenant) {
            throw substratError(
              'conflict',
              `app '${parsed.slug}' is owned by ${existing.ownerTenant ?? 'the platform'}, not ${parsed.ownerTenant ?? 'the platform'}`,
            );
          }
          throw substratError('conflict',
            `app '${parsed.slug}' is already registered as ${existing.source}`,
          );
        }
        const createdAt = verticalOwnerNow();
        // #2501: the slug's ownership period opens with its row, in the same transaction.
        this.directoryWriteAndAudit(() => {
          const changed = this.directory
            .prepare(
              'INSERT INTO verticals (slug, name, source, owner_tenant, env_spec, install_spec, listed, built_for_scope, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            )
            .run(parsed.slug, parsed.name, parsed.source, parsed.ownerTenant, envSpecJson, installSpecJson, parsed.listed ? 1 : 0, parsed.builtForScope ?? null, createdAt)
            .changes > 0;
          if (changed) openVerticalOwnerRow(redactionSqlOf(this.directory), parsed.slug, parsed.ownerTenant, createdAt);
          return changed;
        },
          () => this.recordAdmin(actor, 'registerVertical', { tenantId: null }, null, parsed));
      },
      listVerticals: async (actor, page) => {
        const where: string[] = [];
        const params: (string | number)[] = [];
        const tail = keysetTail(where, params, 'slug', page);
        const sql =
          'SELECT * FROM verticals' + (where.length ? ` WHERE ${where.join(' AND ')}` : '') + tail;
        const rows = this.directory.prepare(sql).all(...params) as VerticalRow[];
        this.recordAccess(actor, 'listVerticals', {}, page ?? null, rows.length);
        return rows.map(mapVertical);
      },
      publishVersion: async (actor: PlatformActorId, input: StoredVersionInput) => {
        // #3612: the stored input, whose `bundleDigest` only the control plane's own push sets.
        const parsed = storedVersionInput.parse(input);
        const unknownVertical = () => substratError('not_found', `unknown app '${parsed.verticalSlug}'`);
        if (!readVertical(parsed.verticalSlug)) throw unknownVertical();
        // Lands PENDING — a push is not a deploy — except for a PRIVATE vertical
        // (tenant-owned, not listed), whose blast radius is its own tenant: there the
        // sandbox contract is the gate and the version self-admits, noted so the
        // publish seam can tell a staff vouch from this shortcut. Judged in the insert's
        // transaction (#2528), on the vertical as it reads it there.
        let selfAdmits = false;
        // The manifest is retained for the serving upload (#286), not audited — a whole
        // manifest per publish would drown the admin log in bundle metadata.
        const { manifestJson, origin, ...audited } = parsed;
        // The SQL migrations are stored apart from the manifest (#1764), so no read of the
        // version but the promote review's carries them.
        const split = splitManifestMigrations(manifestJson ?? null, 'push');
        // #2339: the digest a promote compares is the one derived from what is stored, never the pushed one.
        const migrationDigest = await publishedMigrationDigest({
          id: audited.id, migrationDigest: audited.migrationDigest, manifestJson: manifestJson ?? null, migrations: split.migrations,
        });
        this.directoryWriteAndAudit(() => {
          const owning = readVertical(parsed.verticalSlug);
          if (!owning) throw unknownVertical();
          selfAdmits = owning.ownerTenant !== null && !owning.listed;
          this.directory
            .prepare(
              `INSERT INTO vertical_versions
                 (id, vertical_slug, version, manifest_digest, permission_digest,
                  migration_digest, deployment_ref, admission, admission_note, manifest_json,
                  origin_json, migration_count, migrations_split, migration_digest_derived, bundle_digest, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
            )
            .run(
              audited.id,
              audited.verticalSlug,
              audited.version,
              audited.manifestDigest,
              audited.permissionDigest,
              migrationDigest,
              audited.deploymentRef,
              selfAdmits ? 'admitted' : 'pending',
              selfAdmits ? AUTO_ADMISSION_NOTE : null,
              split.manifestJson,
              origin ? JSON.stringify(origin) : null,
              split.migrations?.length ?? null,
              audited.bundleDigest ?? null,
              new Date().toISOString(),
            );
          writeVersionMigrations(switchSqlOf(this.directory), audited.id, split.migrations);
          // #2286: the version's scope-store bindings, refusing one moved to another driver, in the insert's transaction.
          indexVersionScopeStores(switchSqlOf(this.directory), audited.verticalSlug, audited.id, split.manifestJson);
          return true;
        }, () => this.recordAdmin(actor, 'publishVersion', { tenantId: null }, null, {
          ...audited,
          // The digest the registry holds, which differs from the pushed one only for an unheld version.
          migrationDigest,
          ...(origin ? { origin } : {}),
          admission: selfAdmits ? 'admitted' : 'pending',
        }));
      },
      verticalScopeStores: async (actor, verticalSlug: string) => {
        // One transaction: versions not indexed yet are indexed by the read (#2286).
        const stores = this.directory.transaction(() => verticalScopeStoresOf(switchSqlOf(this.directory), verticalSlug))();
        this.recordAccess(actor, 'verticalScopeStores', {}, { verticalSlug }, stores.length);
        return stores;
      },
      deploymentPage: async (actor, owner, cursor, limit, repositories) =>
        deploymentPage(switchSqlOf(this.directory), owner, cursor, limit,
          (method, params, count) => this.recordAccess(actor, method, {}, params, count), repositories),
      versionSummary: async (actor, verticalSlug) => {
        const summary = versionSummary(switchSqlOf(this.directory), verticalSlug);
        this.recordAccess(actor, 'listVersions', {}, { verticalSlug }, 1);
        return summary;
      },
      listVersions: async (actor, verticalSlug: string, page) => {
        const where: string[] = ['vertical_slug = ?'];
        const params: (string | number)[] = [verticalSlug];
        const tail = keysetTail(where, params, 'id', page);
        const sql = `SELECT * FROM vertical_versions WHERE ${where.join(' AND ')}${tail}`;
        let rows = this.directory.prepare(sql).all(...params) as VersionRow[];
        // #2339: a page holding versions whose digest is still the pushed one derives them first.
        const underived = rows.filter((r) => r.migration_digest_derived === null);
        if (underived.length > 0) {
          for (const r of underived) await deriveVersionMigrationDigest(switchSqlOf(this.directory), r.id);
          rows = this.directory.prepare(sql).all(...params) as VersionRow[];
        }
        this.recordAccess(actor, 'listVersions', {}, { verticalSlug }, rows.length);
        return rows.map(mapVersion);
      },
      getVersion: async (actor, versionId: string, verticalSlug?: string) => {
        const v = await readVersion(versionId);
        // A version of another vertical reads as absent when the caller named one.
        const hit = v && (verticalSlug === undefined || v.verticalSlug === verticalSlug) ? v : undefined;
        this.recordAccess(actor, 'getVersion', {}, { versionId, verticalSlug }, hit ? 1 : 0);
        return hit;
      },
      // #2528: each vertical write below reads its row's `before`, and runs its guard, inside the
      // transaction that writes (`updateVertical`).
      setVerticalListed: async (actor, slug: string, listed: boolean) => {
        // Resolve any pending publish request either way, and set the flag.
        updateVertical(actor, 'setVerticalListed', slug, 'listed = ?, publish_requested_at = NULL', [listed ? 1 : 0], (existing) => {
          // Listing is the moment other tenants start trusting this code, so the
          // version they would install must carry a real staff vouch — an auto-admitted
          // prod version has never been read by anyone but its author.
          if (listed) {
            const prod = this.directory
              .prepare(
                `SELECT v.id, v.admission_note FROM vertical_channels c JOIN vertical_versions v ON v.id = c.version_id
                  WHERE c.vertical_slug = ? AND c.channel = 'prod'`,
              )
              .get(slug) as { id: string; admission_note: string | null } | undefined;
            if (prod?.admission_note === AUTO_ADMISSION_NOTE) {
              throw autoAdmittedProdRefusal(slug, prod.id);
            }
          }
          return { listed: existing.listed };
        }, { listed });
      },
      requestPublish: async (actor, slug: string) => {
        updateVertical(actor, 'requestPublish', slug, 'publish_requested_at = ?', [new Date().toISOString()], () => null, { slug });
      },
      setVerticalInstallsBlocked: async (actor, slug: string, blocked: boolean) => {
        updateVertical(actor, 'setVerticalInstallsBlocked', slug, 'installs_blocked = ?', [blocked ? 1 : 0],
          (existing) => ({ installsBlocked: existing.installsBlocked }), { installsBlocked: blocked });
      },
      setVerticalTenantProvisioner: async (actor, slug: string, granted: boolean) => {
        updateVertical(actor, 'setVerticalTenantProvisioner', slug, 'tenant_provisioner = ?', [granted ? 1 : 0],
          (existing) => ({ tenantProvisioner: existing.tenantProvisioner }), { tenantProvisioner: granted });
      },
      setVerticalEmailSender: async (actor, slug: string, granted: boolean) => {
        updateVertical(actor, 'setVerticalEmailSender', slug, 'email_sender = ?', [granted ? 1 : 0],
          (existing) => ({ emailSender: existing.emailSender }), { emailSender: granted });
      },
      setVerticalTraceSampling: async (actor, slug: string, input: VerticalTraceSampling) => {
        const rates = verticalTraceSampling.parse(input);
        updateVertical(actor, 'setVerticalTraceSampling', slug, 'trace_sampling = ?, preview_trace_sampling = ?', [rates.serving, rates.previews],
          (existing) => ({ serving: existing.traceSampling, previews: existing.previewTraceSampling }), rates);
      },
      deleteVertical: async (actor, slug: string) => {
        // Deployed dispatch scripts are NOT reaped here — they become orphans for the
        // cleanup script (#248), never destroyed alongside a registry row.
        // #2501: one transaction, so the row and its ownership period close together; #2528: its
        // `before` and the bound-scope refusal are read in it too.
        let existing: Vertical | undefined;
        this.directoryWriteAndAudit(() => {
          existing = readVertical(slug);
          if (!existing) throw substratError('not_found', `unknown app '${slug}'`);
          // Refuse while any restorable scope is bound: a deleted registry row would strand
          // those scopes' version pins and routing. An `archived` scope (a deleted app) still
          // blocks — unarchive can bring it back — but the refusal names reap/restore, not
          // "delete", because the app itself is already gone. `reaped` is terminal history
          // and never blocks. The count names the blast radius.
          const bound = this.directory
            .prepare(
              'SELECT ' +
                "COUNT(*) FILTER (WHERE status NOT IN ('archived', 'reaped')) AS live, " +
                "COUNT(*) FILTER (WHERE status = 'archived') AS archived " +
                'FROM scopes WHERE vertical = ?',
            )
            .get(slug) as { live: number; archived: number };
          if (bound.live > 0) {
            throw substratError(
              'conflict',
              `app '${slug}' still backs ${bound.live} scope(s) — delete or rebind them first`,
            );
          }
          if (bound.archived > 0) {
            throw substratError(
              'conflict',
              `app '${slug}' still backs ${bound.archived} archived scope(s) — reap or restore them first`,
            );
          }
          this.directory.prepare('DELETE FROM vertical_channels WHERE vertical_slug = ?').run(slug);
          this.directory.prepare('DELETE FROM vertical_channel_history WHERE vertical_slug = ?').run(slug);
          this.directory
            .prepare(
              `DELETE FROM vertical_version_migrations
                WHERE version_id IN (SELECT id FROM vertical_versions WHERE vertical_slug = ?)`,
            )
            .run(slug);
          forgetVerticalScopeStores(switchSqlOf(this.directory), slug);
          forgetVerticalWireAuth(switchSqlOf(this.directory), slug);
          this.directory.prepare('DELETE FROM vertical_versions WHERE vertical_slug = ?').run(slug);
          const changed = this.directory.prepare('DELETE FROM verticals WHERE slug = ?').run(slug).changes > 0;
          if (changed) closeVerticalOwnerRow(redactionSqlOf(this.directory), slug, verticalOwnerNow());
          return changed;
        }, () => this.recordAdmin(
          actor,
          'deleteVertical',
          { tenantId: null },
          { slug, source: existing!.source, ownerTenant: existing!.ownerTenant },
          null,
        ));
      },
      listVerticalOwners: async (actor, slug: string) => {
        const periods = listVerticalOwnerRows(redactionSqlOf(this.directory), slug);
        this.recordAccess(actor, 'listVerticalOwners', { tenantId: null }, { slug }, periods.length);
        return periods;
      },
      // #2528: the admission is judged, and the row's `before` read, in the transaction that writes.
      admitVersion: async (actor, versionId: string, opts?: { review?: { digest: string } }) => {
        let row: { before: unknown; after: unknown } = { before: null, after: null };
        // #3613: the install review the admission was made on, beside the bundle digest.
        const reviewed = opts?.review ? { review: { digest: opts.review.digest } } : {};
        this.directoryWriteAndAudit(() => {
          const v = versionAdmission(versionId);
          if (v.admission === 'admitted') {
            // Idempotent — except an AUTO-admitted version, which this upgrades to a
            // manual vouch by clearing the note (what the publish seam requires).
            if (v.admission_note !== AUTO_ADMISSION_NOTE) return false;
            row = { before: { admission: v.admission, note: v.admission_note }, after: { admission: 'admitted', note: null, ...admittedBundleAudit(versionId, v.bundle_digest), ...reviewed } };
            return this.directory.prepare('UPDATE vertical_versions SET admission_note = NULL WHERE id = ?').run(versionId).changes > 0;
          }
          if (v.admission === 'rejected') {
            throw substratError('conflict', `version ${versionId} was rejected — publish a new one`);
          }
          row = { before: { admission: v.admission }, after: { admission: 'admitted', ...admittedBundleAudit(versionId, v.bundle_digest), ...reviewed } };
          return this.directory.prepare("UPDATE vertical_versions SET admission = 'admitted' WHERE id = ?").run(versionId).changes > 0;
        }, () => this.recordAdmin(actor, 'admitVersion', { tenantId: null }, row.before, row.after));
      },
      rejectVersion: async (actor, versionId: string, note: string) => {
        let before: unknown = null;
        this.directoryWriteAndAudit(() => {
          const v = versionAdmission(versionId);
          if (v.admission === 'admitted') {
            throw substratError('conflict', `version ${versionId} is already admitted — it may be bound`);
          }
          if (v.admission === 'rejected') return false; // idempotent
          before = { admission: v.admission };
          return this.directory
            .prepare("UPDATE vertical_versions SET admission = 'rejected', admission_note = ? WHERE id = ?")
            .run(note, versionId).changes > 0;
        }, () => this.recordAdmin(actor, 'rejectVersion', { tenantId: null }, before, { admission: 'rejected', note }));
      },
      // #3374 (c): judged on the row this unit reads, so two writes cannot pass each other's judgement.
      setVersionRetirement: async (actor, verticalSlug: string, versionId: string, retiresAt: string) => {
        let row: { before: unknown; after: unknown } = { before: null, after: null };
        this.directoryWriteAndAudit(() => {
          const v = this.directory.prepare('SELECT vertical_slug, retires_at FROM vertical_versions WHERE id = ?')
            .get(versionId) as { vertical_slug: string; retires_at: string | null } | undefined;
          if (!v || v.vertical_slug !== verticalSlug) throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
          const at = versionRetirementJudgement(versionId, v.retires_at, retiresAt, Date.now());
          if (at === null) return false;
          row = { before: { retiresAt: v.retires_at }, after: { versionId, retiresAt: at } };
          return this.directory.prepare('UPDATE vertical_versions SET retires_at = ? WHERE id = ?').run(at, versionId).changes > 0;
        }, () => this.recordAdmin(actor, 'setVersionRetirement', { tenantId: null }, row.before, row.after));
      },
      promotionImpact: async (actor, verticalSlug: string, channel, versionId: string): Promise<ExportBreak[]> => {
        const incoming = await readVersion(versionId);
        if (!incoming || incoming.verticalSlug !== verticalSlug) {
          throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
        }
        const current = this.directory
          .prepare('SELECT version_id FROM vertical_channels WHERE vertical_slug = ? AND channel = ?')
          .get(verticalSlug, channel) as { version_id: string } | undefined;
        const breaks = current ? await this.exportBreaksBetween(actor, verticalSlug, current.version_id, versionId) : [];
        this.recordAccess(actor, 'promotionImpact', { tenantId: null }, { verticalSlug, channel, versionId }, breaks.length);
        return breaks;
      },
      promoteVersion: async (
        actor,
        verticalSlug: string,
        channel,
        versionId: string,
        acknowledge?: PromotionAcknowledgement,
        options?: { unlistedOnly?: boolean; servesMajors?: boolean; earlierMajor?: number; judgeOnly?: boolean },
      ) => {
        const incoming = await readVersion(versionId);
        if (!incoming) throw substratError('not_found', `unknown version ${versionId}`);
        if (incoming.verticalSlug !== verticalSlug) {
          throw substratError('conflict', `version ${versionId} belongs to '${incoming.verticalSlug}'`);
        }
        if (incoming.admission !== 'admitted') {
          throw substratError(
            'conflict',
            `version ${versionId} is ${incoming.admission}, not admitted — it cannot be promoted`,
          );
        }
        // K-65 (#3539): a release that names an earlier major goes to that major's own script, and
        // every gate below is judged against the version that script runs, in place of the channel's.
        const target = options?.earlierMajor === undefined
          ? null
          : (() => {
              if (channel !== 'prod') throw substratError('validation_failed', 'an earlier major is released on prod alone');
              const row = this.directory.prepare('SELECT earlier_majors FROM verticals WHERE slug = ?')
                .get(verticalSlug) as { earlier_majors: string | null } | undefined;
              return earlierMajorReleaseTarget({
                vertical: verticalSlug,
                earlierJson: row?.earlier_majors,
                major: options.earlierMajor,
                head: { version: incoming.version, deploymentRef: incoming.deploymentRef },
                servesMajors: options.servesMajors === true,
              });
            })();
        const current = target
          ? { version_id: target.versionId }
          : (this.directory
              .prepare('SELECT version_id FROM vertical_channels WHERE vertical_slug = ? AND channel = ?')
              .get(verticalSlug, channel) as { version_id: string } | undefined);
        const outgoing = current ? await readVersion(current.version_id) : undefined;
        const ack = promotionAcknowledgement.parse(acknowledge ?? {});

        // The owning tenant's live scopes a PRIVATE prod promote re-points — below for an embedded
        // vertical, after the in-place serve for a dispatch-backed one (#321) — read before
        // anything moves so the #2178 gate can judge each one. A release into an earlier major
        // re-points none: only the installs on that major's script run it.
        const owning = channel === 'prod' ? readVertical(verticalSlug) : undefined;
        const owned =
          !target && owning && owning.ownerTenant !== null && !owning.listed
            ? (this.directory
                .prepare(
                  `SELECT * FROM scopes
                   WHERE vertical = ? AND tenant_id = ? AND status = 'active' AND forked_from IS NULL AND kind != 'preview'`,
                )
                .all(verticalSlug, owning.ownerTenant) as ScopeRow[])
            : [];

        // #2178, ahead of the acknowledgements below because none of them passes it. What the promote
        // moves something from: the channel's version, the version served in place (a prod promote
        // serves the incoming one next, and a failed serve leaves it behind the channel), and what each
        // re-pointed scope RUNS (`runningVersionOf`: on the serving script, the served version).
        const served = target
          ? { ref: target.ref, versionId: target.versionId }
          : channel === 'prod' ? this.servingPointerOfVertical(verticalSlug) : null;
        // And what each scope it moves last reconciled (`PROVISIONED_VERSIONS_SQL`).
        this.assertNoStrandFrom(
          [
            outgoing?.id,
            served?.versionId,
            ...owned.map((s) => runningVersionOf(mapScope(s), served)),
          ],
          versionId,
          served || owned.length > 0 ? this.provisionedVersionsOf(verticalSlug, served, owned.length > 0 ? owning!.ownerTenant : null) : [],
        );

        // #3539 (K-65): a listed app takes no breaking change within its major. Ranked against what
        // the channel names and what the serving script runs (a failed serve leaves it behind), by
        // the rules `substrat changeset` writes with. Ahead of the acknowledgements, because none of
        // them passes it. Refused here when the vertical is listed as read above, and judged again in
        // the unit that moves the channel, so a listing that lands meanwhile is seen (#2565).
        const breakingWithinMajor = channel === 'prod'
          ? this.releaseWithinMajor(
              verticalSlug,
              [outgoing, served ? await readVersion(served.versionId) : undefined],
              incoming,
              // #3539 part 2: a new major is served beside the old one only by a caller that serves
              // in place, and only from a version with an archive script to serve from.
              options?.servesMajors === true && incoming.deploymentRef !== null,
            )
          : null;
        if (breakingWithinMajor && owning?.listed) throw breakingWithinMajorRefusal(breakingWithinMajor);

        // #2993 part 4: the incoming version declares every type the vertical's scopes hold. Ahead
        // of the acknowledgements, because none of them passes it.
        // K-65 (#3539): a release into an earlier major reaches the scopes on its script alone.
        assertScopeTypesKept(
          verticalSlug,
          this.scopeTypesHeldBy(verticalSlug, target?.ref),
          this.manifestJsonOf(versionId, verticalSlug),
        );

        // #2333: the acknowledgements answer the review they were given against, or none at all.
        const reviewed = (v: VerticalVersion): ReviewedVersion => ({
          ...v,
          migrations: versionMigrationsOf(switchSqlOf(this.directory), v.id)?.migrations ?? null,
        });
        await assertPromoteReviewCurrent({
          ack,
          channel,
          baseId: outgoing?.id ?? null,
          permissionsChange: outgoing !== undefined && outgoing.permissionDigest !== incoming.permissionDigest,
          migrationsChange: outgoing !== undefined && outgoing.migrationDigest !== incoming.migrationDigest,
          read: async () => ({ base: outgoing ? reviewed(outgoing) : null, incoming: reviewed(incoming) }),
        });

        // §4's two checkpoints, fired where the blast radius is. A FIRST promotion
        // has nothing to diff against, so there is nothing to acknowledge — the
        // gate is about change, not about existence.
        if (outgoing) {
          if (outgoing.permissionDigest !== incoming.permissionDigest && !ack.permissionChange) {
            throw substratError('conflict',
              `promotion changes the permission surface (${outgoing.permissionDigest} → ` +
                `${incoming.permissionDigest}) — acknowledge it explicitly to promote`,
            );
          }
          if (outgoing.migrationDigest !== incoming.migrationDigest && !ack.migrationChange) {
            throw substratError('conflict', migrationChangeRefusal(outgoing.migrationDigest, incoming.migrationDigest));
          }
          // #1705 PR 3: an export an installed consumer imports, dropped or re-versioned.
          if (!ack.exportBreak) {
            const breaks = await this.exportBreaksBetween(actor, verticalSlug, outgoing.id, incoming.id);
            if (breaks.length > 0) throw substratError('precondition_failed', exportBreakRefusal(breaks));
          }
        }

        // K-79: judged, and nothing moved. The promote itself is judged again.
        if (options?.judgeOnly) return;

        // K-65 (#3539): a release into an earlier major moves no channel. Its gates were judged against
        // the version that major's script runs, so its admin row, the acknowledgement's evidence, lands
        // only while the script still runs it, with the listing and the admission read in that unit as
        // a prod promote reads them. The caller then serves it on the script and records that.
        if (target) {
          const judged = this.directoryWriteAndAudit(() => {
            const now = this.directory.prepare('SELECT earlier_majors FROM verticals WHERE slug = ?')
              .get(verticalSlug) as { earlier_majors: string | null } | undefined;
            if (earlierMajorsOf(now?.earlier_majors).find((m) => m.major === target.major)?.versionId !== target.versionId) return false;
            const listed = readVertical(verticalSlug)?.listed;
            if (listed && options?.unlistedOnly) throw listedPromoteRefusal();
            if (listed && breakingWithinMajor) throw breakingWithinMajorRefusal(breakingWithinMajor);
            if (listed && target.versionId !== versionId && versionAdmission(versionId).admission_note === AUTO_ADMISSION_NOTE) {
              throw autoAdmittedProdRefusal(verticalSlug, versionId);
            }
            return true;
          }, () => this.recordAdmin(
            actor,
            'promoteVersion',
            { tenantId: null, vertical: verticalSlug },
            outgoing ? { versionId: outgoing.id, version: outgoing.version } : null,
            { channel, versionId, version: incoming.version, earlierMajor: target.major, acknowledged: ack },
          ));
          if (!judged) throw promoteRaceRefusal(channel);
          return;
        }

        const promotedAt = new Date().toISOString();
        // #2333: a compare-and-set. Every gate above — the review binding, the digest checkpoints,
        // the export breaks — was judged against `outgoing`, across awaits another promote can run
        // in. So the pointer moves only if it still names `outgoing`, read and written in one
        // transaction; the promote that lost the race is refused as stale and writes nothing. Its admin
        // row commits with the move, ahead of the rebinds below, which record their own.
        const moved = this.directoryWriteAndAudit(() => {
          const now = this.directory
            .prepare('SELECT version_id FROM vertical_channels WHERE vertical_slug = ? AND channel = ?')
            .get(verticalSlug, channel) as { version_id: string } | undefined;
          if ((now?.version_id ?? null) !== (outgoing?.id ?? null)) return false;
          // #2565: the listing's rule and the builder's door, read where the listing could land.
          const listed = readVertical(verticalSlug)?.listed;
          if (listed && options?.unlistedOnly) throw listedPromoteRefusal();
          // #3539 (K-65): ranked above; whether the vertical is listed is this unit's to read.
          if (listed && channel === 'prod' && breakingWithinMajor) throw breakingWithinMajorRefusal(breakingWithinMajor);
          // A re-promote of what prod already names, and what serves (if anything does), moves
          // nothing, so it is not judged again. One whose serve would change what runs is.
          const serving = this.servingPointerOfVertical(verticalSlug)?.versionId ?? versionId;
          if (
            listed && channel === 'prod' && (outgoing?.id !== versionId || serving !== versionId) &&
            versionAdmission(versionId).admission_note === AUTO_ADMISSION_NOTE
          ) {
            throw autoAdmittedProdRefusal(verticalSlug, versionId);
          }
          this.directory
            .prepare(
              `INSERT INTO vertical_channels (vertical_slug, channel, version_id, updated_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT (vertical_slug, channel) DO UPDATE SET version_id = ?, updated_at = ?`,
            )
            .run(verticalSlug, channel, versionId, promotedAt, versionId, promotedAt);
          // The timeline row: what makes rollback a choice among recorded moments, and
          // `at` the PITR anchor a data rollback would rewind to.
          this.directory
            .prepare(
              `INSERT INTO vertical_channel_history
                 (id, vertical_slug, channel, version_id, from_version_id, actor, at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(ulid(), verticalSlug, channel, versionId, outgoing?.id ?? null, actor, promotedAt);
          return true;
        },
        // The acknowledgement is recorded, not just enforced: that is what turns
        // "someone reviewed the permission change" into evidence.
        () => this.recordAdmin(
          actor,
          'promoteVersion',
          { tenantId: null, vertical: verticalSlug },
          outgoing ? { versionId: outgoing.id, version: outgoing.version } : null,
          { channel, versionId, version: incoming.version, acknowledged: ack },
        ));
        if (!moved) throw promoteRaceRefusal(channel);

        // For a PRIVATE vertical, prod IS what the owner's apps run: re-point the
        // owning tenant's live scopes in the same act, so merge-to-main (push +
        // promote) is a complete deploy and a rollback promote reaches the running
        // app. D-30's lockstep concern is a SHARED vertical's many tenants, which a
        // private vertical cannot have — this fires for no one else. Snapshots and
        // forks (forked_from set) and all previews keep their frontier untouched. A rebind
        // that crosses a migration digest snapshots first (fork-before-promote, §4).
        //
        // EXCEPTION (#321): a DISPATCH-BACKED vertical (its version has a
        // `deploymentRef`) serves in place off a stable script. Rebinding a legacy
        // scope's version HERE would reroute it to the incoming version's per-version
        // dispatch script — a fresh, empty scope store — stranding its data before the
        // in-place serve can adopt it. The control-plane-api promote handler owns
        // adopt-then-rebind for those (serve → adopt legacy scopes → advance versions),
        // so we skip the rebind here. An EMBEDDED vertical (deploymentRef null) has no
        // per-version script and keeps the rebind here. See adapter-cloudflare parity.
        for (const s of incoming.deploymentRef ? [] : owned) {
          if (s.vertical_version_id === versionId) continue;
          const prev = s.vertical_version_id ? await readVersion(s.vertical_version_id) : undefined;
          if (prev && prev.migrationDigest !== incoming.migrationDigest) {
            await this.snapshotScope(actor, s.tenant_id as TenantId, s.scope_id as ScopeId, {
              // #3314: a rollback point, not a keepsake, so it expires and the snapshot GC reaps it.
              expiresAt: prePromoteSnapshotExpiresAt(Date.parse(this.clock())),
            });
          }
          this.directoryWriteAndAudit(() => this.directory
            .prepare('UPDATE scopes SET vertical_version_id = ?, vertical = ? WHERE scope_id = ?')
            .run(versionId, verticalSlug, s.scope_id).changes > 0,
            () => this.recordAdmin(
              actor,
              'bindScopeVersion',
              { tenantId: s.tenant_id as TenantId, scopeId: s.scope_id as ScopeId },
              prev ? { versionId: prev.id, version: prev.version } : null,
              { versionId, vertical: verticalSlug, version: incoming.version, via: 'promoteVersion' },
            ));
        }
      },
      listChannels: async (actor, verticalSlug: string, page) => {
        // `prod` is the only live channel (#509 retired dev/staging). Filtering here keeps a
        // legacy dev/staging row — inert data a pre-retirement push may have left — from
        // reaching the now-`prod`-only `verticalChannel.parse` below and throwing.
        const where: string[] = ['vertical_slug = ?', "channel = 'prod'"];
        const params: (string | number)[] = [verticalSlug];
        const tail = keysetTail(where, params, 'channel', page);
        const rows = this.directory
          .prepare(`SELECT * FROM vertical_channels WHERE ${where.join(' AND ')}${tail}`)
          .all(...params) as ChannelRow[];
        // The serving script runs ONE version (#286); surface it on the prod row so a
        // failed in-place serve reads honestly instead of claiming the new version is
        // live (#321). Parity with the Cloudflare host.
        const serving =
          (
            this.directory
              .prepare('SELECT serving_version_id FROM verticals WHERE slug = ?')
              .get(verticalSlug) as { serving_version_id: string | null } | undefined
          )?.serving_version_id ?? null;
        this.recordAccess(actor, 'listChannels', {}, { verticalSlug }, rows.length);
        return rows.map((r) =>
          verticalChannel.parse({
            verticalSlug: r.vertical_slug,
            channel: r.channel,
            versionId: r.version_id,
            updatedAt: r.updated_at,
            servingVersionId: r.channel === 'prod' ? serving : null,
          }),
        );
      },
      listChannelHistory: async (actor, verticalSlug: string, channel?, page?) => {
        const where: string[] = ['vertical_slug = ?'];
        const params: (string | number)[] = [verticalSlug];
        if (channel) {
          where.push('channel = ?');
          params.push(channel);
        }
        // Newest first is the shipped order, so 'desc' is the DEFAULT here.
        const tail = keysetTail(where, params, 'id', page, 'desc');
        const rows = this.directory
          .prepare(`SELECT * FROM vertical_channel_history WHERE ${where.join(' AND ')}${tail}`)
          .all(...params) as ChannelHistoryRow[];
        this.recordAccess(actor, 'listChannelHistory', {}, { verticalSlug, channel }, rows.length);
        return rows.map((r) =>
          channelHistoryEntry.parse({
            id: r.id,
            verticalSlug: r.vertical_slug,
            channel: r.channel,
            versionId: r.version_id,
            fromVersionId: r.from_version_id,
            actor: r.actor,
            at: r.at,
          }),
        );
      },
      bindingImpact: async (actor, tenantId, scopeId, versionId: string, opts): Promise<ExportBreak[]> => {
        const { v, scope } = await bindTarget(tenantId, scopeId, versionId);
        // #2178: a move no acknowledgement passes is refused here too, so a caller asking first
        // (an adopt, an Update) stops before anything is copied.
        this.assertBindingShapesKept(mapScope(scope), versionId, opts?.servingRef);
        const breaks = await this.bindBreaks(actor, mapScope(scope), v, opts?.servingRef);
        this.recordAccess(actor, 'bindingImpact', { tenantId, scopeId }, { versionId, ...opts }, breaks.length);
        return breaks;
      },
      bindScopeVersion: async (actor, tenantId, scopeId, versionId: string, opts) => {
        const { v, scope } = await bindTarget(tenantId, scopeId, versionId);
        // #2347: a rebind judged against both lineages loses its race as stale, so its client reads
        // the review again; any other conditional bind keeps the refusal it always had.
        const lost = () => opts?.expectedServing
          ? rebindRaceRefusal(opts.expectedServing.vertical)
          : substratError('precondition_failed', 'scope binding changed; reload the scope and retry');
        if (opts?.expectedVersionId !== undefined && scope.vertical_version_id !== opts.expectedVersionId) throw lost();
        if (opts?.expectedServing && !this.servesNow(opts.expectedServing)) throw lost();
        const epoch = this.directory.prepare('SELECT COALESCE(erasure_epoch, 0) AS erasure_epoch FROM scopes WHERE tenant_id = ? AND scope_id = ?')
          .get(tenantId, scopeId) as { erasure_epoch: number } | undefined;
        if (opts?.expectedErasureEpoch !== undefined && epoch?.erasure_epoch !== opts.expectedErasureEpoch) {
          throw substratError('precondition_failed', 'scope erasure changed; reload the scope and retry');
        }
        const ack = bindAcknowledgement.parse(opts?.acknowledge ?? {});
        // #3638: what this bind acknowledges if the scope is a named environment's preview.
        const envAck = opts?.environmentAcknowledge === undefined
          ? undefined
          : environmentServeAcknowledgement.parse(opts.environmentAcknowledge);
        // #2347: a route moving in the same write is judged with it, as `bindingImpact` is.
        const servingRef = opts?.servingRef;
        // #2178 first: no acknowledgement passes it, so none should be asked for ahead of it.
        this.assertBindingShapesKept(mapScope(scope), versionId, servingRef);
        // #1756: an export an app in this tenant imports, dropped or re-versioned by what this
        // scope would run. Before the snapshot, so a refused bind leaves nothing behind.
        if (!ack.exportBreak) {
          const breaks = await this.bindBreaks(actor, mapScope(scope), v, servingRef);
          if (breaks.length > 0) throw substratError('precondition_failed', bindExportBreakRefusal(breaks));
        }
        // Fork-before-promote (§4): snapshot the pre-migration data if this rebind
        // crosses a migration boundary. Gated on a real digest change — a code-only
        // rebind snapshots nothing — and on the caller opting in (until GC ships).
        if (opts?.snapshot && scope.vertical_version_id) {
          const outgoing = await readVersion(scope.vertical_version_id);
          if (outgoing && outgoing.migrationDigest !== v.migrationDigest) {
            // #3314: a rollback point, not a keepsake, so it expires and the snapshot GC reaps it.
            await this.snapshotScope(actor, tenantId, scopeId, { expiresAt: prePromoteSnapshotExpiresAt(Date.parse(this.clock())) });
          }
        }
        const audit = () => this.recordAdmin(actor, 'bindScopeVersion', { tenantId, scopeId },
          servingRef === undefined ? null : { servingRef: scope.serving_ref }, {
            versionId,
            vertical: v.verticalSlug,
            version: v.version,
            ...(servingRef !== undefined ? { servingRef } : {}),
            ...(opts?.expectedVersionId !== undefined ? { expectedVersionId: opts.expectedVersionId } : {}),
            ...(opts?.expectedServing ? { expectedServing: opts.expectedServing } : {}),
            // #3638: an environment's acknowledgement is recorded with this bind, as a serve's is with its record.
            ...(ack.exportBreak || envAck ? { acknowledged: { ...ack, ...envAck } } : {}),
          });
        // #3638 (D-83): a bind of a named environment's preview is judged against what that environment
        // serves, in the write that moves it, so a push carried onto it before its first own-script serve
        // is held to the checkpoints too.
        const judge = () => {
          const refusal = environmentBindRefusalIn(switchSqlOf(this.directory), tenantId, scopeId, versionId, envAck);
          if (refusal) throw refusal;
        };
        const moved = servingRef === undefined
          ? this.moveScopeRow('vertical_version_id = ?, vertical = ?', [versionId, v.verticalSlug], tenantId, scopeId, opts, audit, judge)
          : this.moveScopeRow('vertical_version_id = ?, vertical = ?, serving_ref = ?', [versionId, v.verticalSlug, servingRef], tenantId, scopeId, opts, audit, judge);
        if (!moved) {
          // The erasure and copy-move conditions keep their own refusal: only a moved binding or a
          // moved serving version is the race a rebind's review answers.
          const now = this.directory.prepare('SELECT vertical_version_id FROM scopes WHERE scope_id = ?').get(scopeId) as
            { vertical_version_id: string | null } | undefined;
          const raced = (opts?.expectedVersionId !== undefined && now?.vertical_version_id !== opts.expectedVersionId)
            || (opts?.expectedServing !== undefined && !this.servesNow(opts.expectedServing));
          throw raced ? lost() : substratError('precondition_failed', 'scope binding changed; reload the scope and retry');
        }
      },
      recordScopeScriptCopy: async (_actor, tenantId, scopeId, scriptRef, moveId, opts) => {
        if (!scriptRef || !moveId) throw substratError('conflict', 'copy script and move must name a real script');
        const result = this.directory.prepare(
          `INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state, role, load_stamp, lease_until)
           SELECT tenant_id, scope_id, ?, ?, 'pending', ?, ?, ? FROM scopes
           WHERE tenant_id = ? AND scope_id = ? AND reap_claimed_at IS NULL
           ON CONFLICT (tenant_id, scope_id, script_ref, move_id) DO NOTHING`,
        ).run(scriptRef, moveId, opts?.role ?? null, opts?.loadStamp ?? null,
          new Date(Date.now() + (opts?.leaseMs ?? SCOPE_COPY_LEASE_MS)).toISOString(), tenantId, scopeId);
        if (result.changes > 0) return;
        const scope = this.directory.prepare('SELECT reap_claimed_at FROM scopes WHERE tenant_id = ? AND scope_id = ?')
          .get(tenantId, scopeId) as { reap_claimed_at: string | null } | undefined;
        if (!scope) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        if (scope.reap_claimed_at !== null) throw substratError('precondition_failed', `scope ${scopeId} is being reaped`);
      },
      backfillScopeScriptCopy: async (actor, tenantId, scopeId, scriptRef, opts) => {
        if (!scriptRef) throw substratError('conflict', 'a backfilled copy must name a real script');
        // The audit row commits with the entry, stamped with the erasure epoch read in the same unit.
        return this.directory.transaction((): ScopeCopyBackfillResult => {
          const written = this.directory.prepare(COPY_BACKFILL_SQL).run(...copyBackfillParams(tenantId, scopeId, scriptRef)).changes > 0;
          const scope = this.directory.prepare(COPY_BACKFILL_SCOPE_SQL).get(tenantId, scopeId) as CopyBackfillScopeRow | undefined;
          if (!written) return copyBackfillRefusal(scope);
          this.recordAdmin(actor, 'backfillScopeCopy', { tenantId, scopeId }, { erasureEpoch: scope!.erasure_epoch },
            { scriptRef, fromLogId: opts?.fromLogId ?? null });
          return 'recorded';
        })();
      },
      renewScopeScriptCopy: async (_actor, tenantId, scopeId, moveId, opts) => {
        const renewedAt = Date.now();
        const leaseUntil = new Date(renewedAt + (opts?.leaseMs ?? SCOPE_COPY_LEASE_MS)).toISOString();
        const renewed = this.directory.prepare(COPY_MOVE_RENEW_SQL)
          .run(...copyMoveRenewParams(tenantId, scopeId, moveId, leaseUntil, new Date(renewedAt).toISOString())).changes > 0;
        return renewed ? { renewedAt, leaseUntil } : null;
      },
      claimExpiredScopeScriptCopies: async (_actor, input) => {
        const query = expiredScopeCopiesQuery(input, assertRowLimit('limit', input.limit));
        return this.directory.transaction(() => {
          const due = this.directory.prepare(query.sql).all(...query.params) as
            { tenant_id: string; scope_id: string; script_ref: string; move_id: string }[];
          const claimed: ScopeScriptCopyRow[] = [];
          for (const r of due) {
            if (this.directory.prepare(COPY_CLAIM_SQL).run(input.owner, input.leaseUntil,
              r.tenant_id, r.scope_id, r.script_ref, r.move_id, input.now).changes === 0) continue;
            claimed.push(this.directory.prepare(
              `SELECT ${SCOPE_SCRIPT_COPY_COLUMNS} FROM scope_script_copies
               WHERE tenant_id = ? AND scope_id = ? AND script_ref = ? AND move_id = ?`,
            ).get(r.tenant_id, r.scope_id, r.script_ref, r.move_id) as ScopeScriptCopyRow);
          }
          return claimed.map(scopeScriptCopyOf);
        })();
      },
      markScopeStoresFenced: async (actor, tenantId, scopeId, opts) => {
        // No await between the read and the write, so an unarchive is before or after.
        const scope = this.directory.prepare('SELECT status, archived_at, stores_fenced_at FROM scopes WHERE tenant_id = ? AND scope_id = ?')
          .get(tenantId, scopeId) as { status: string; archived_at: string | null; stores_fenced_at: string | null } | undefined;
        if (!scope) throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
        if (scope.stores_fenced_at !== null) return;
        if (scope.status !== 'archived') {
          throw substratError('conflict', `scope ${scopeId} is ${scope.status}, not archived, so its stores are not fenced`);
        }
        if (opts?.archivedBy !== undefined && (scope.archived_at === null || scope.archived_at > opts.archivedBy)) {
          throw substratError('conflict', `scope ${scopeId} has not passed its archive retention`);
        }
        if (opts?.whileTenantDeleting || opts?.deletingBy !== undefined) {
          const tenant = readTenant(tenantId);
          if (tenant?.status !== 'deleting') {
            throw substratError('conflict', `tenant ${tenantId} is no longer deleting, so the stores of scope ${scopeId} are not fenced`);
          }
          if (opts?.deletingBy !== undefined && (tenant.deletingAt === null || tenant.deletingAt > opts.deletingBy)) {
            throw substratError('conflict', `tenant ${tenantId} has not passed its delete grace`);
          }
        }
        this.directoryWriteAndAudit(() => this.directory.prepare(
          `UPDATE scopes SET stores_fenced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ? AND scope_id = ?`,
        ).run(tenantId, scopeId).changes > 0, () => this.recordAdmin(
          actor, 'markScopeStoresFenced', { tenantId, scopeId }, { storesFencedAt: null }, { storesFenced: true },
        ));
      },
      scopeStoresFencedAt: async (_actor, tenantId, scopeId) => (this.directory
        .prepare('SELECT stores_fenced_at FROM scopes WHERE tenant_id = ? AND scope_id = ?')
        .get(tenantId, scopeId) as { stores_fenced_at: string | null } | undefined)?.stores_fenced_at ?? null,
      beginScopeScriptReap: async (_actor, tenantId, scopeId, opts) => {
        // #3314: `expiredBy` claims only while the expiry is set and due, in the claim's own write.
        const expiredBy = opts?.expiredBy;
        const result = this.directory.prepare(
          `UPDATE scopes SET reap_claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE tenant_id = ? AND scope_id = ? AND reap_claimed_at IS NULL
             ${expiredBy === undefined ? '' : 'AND expires_at IS NOT NULL AND expires_at <= ?'}
             AND NOT EXISTS (SELECT 1 FROM scope_script_copies AS move
               WHERE move.tenant_id = scopes.tenant_id AND move.scope_id = scopes.scope_id
                 AND move.state = 'pending')`,
        ).run(tenantId, scopeId, ...(expiredBy === undefined ? [] : [expiredBy]));
        if (result.changes > 0) return;
        const scope = this.directory.prepare('SELECT reap_claimed_at, expires_at FROM scopes WHERE tenant_id = ? AND scope_id = ?')
          .get(tenantId, scopeId) as { reap_claimed_at: string | null; expires_at: string | null } | undefined;
        if (!scope) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        if (scope.reap_claimed_at !== null) return; // a reaper resumes its earlier claim
        if (expiredBy !== undefined && (scope.expires_at === null || scope.expires_at > expiredBy)) {
          throw substratError('precondition_failed', `scope ${scopeId} is no longer due to expire (pinned or renewed since it was listed); not reaped`);
        }
        throw substratError('precondition_failed', `scope ${scopeId} has a copy move in flight; retry reap after it settles`);
      },
      settleScopeScriptCopy: async (_actor, tenantId, scopeId, scriptRef, moveId, state, marker, opts) =>
        this.directory.transaction(() => {
          const settled = this.directory.prepare(
            `UPDATE scope_script_copies SET state = ?, load_stamp = ?, revision = ?,
               last_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE tenant_id = ? AND scope_id = ? AND script_ref = ? AND move_id = ?
               AND (state <> 'done' OR ? = 'done')
               ${opts?.claimedBy === undefined ? '' : "AND state = 'pending' AND lease_owner = ?"}`,
          ).run(state, marker?.loadStamp ?? null, marker?.revision ?? null, tenantId, scopeId, scriptRef, moveId, state,
            ...(opts?.claimedBy === undefined ? [] : [opts.claimedBy])).changes > 0;
          if (settled && state === 'done') this.directory.prepare(COPY_BACKFILL_SUPERSEDE_SQL).run(tenantId, scopeId);
          return settled;
        })(),
      touchScopeScriptCopy: async (_actor, tenantId, scopeId, scriptRef, moveId) => {
        this.directory.prepare(
          `UPDATE scope_script_copies SET last_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE tenant_id = ? AND scope_id = ? AND script_ref = ? AND move_id = ? AND state = 'eligible'`,
        ).run(tenantId, scopeId, scriptRef, moveId);
      },
      listScopeScriptCopies: async (_actor, filter) => {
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
        const limit = assertRowLimit('limit', filter.limit ?? 100);
        const order = filter.scopeId ? 'script_ref, move_id' : 'last_attempt_at, tenant_id, scope_id, script_ref';
        const rows = this.directory.prepare(
          `SELECT ${SCOPE_SCRIPT_COPY_COLUMNS} FROM scope_script_copies ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY ${order} LIMIT ?`,
        ).all(...args, limit) as ScopeScriptCopyRow[];
        return rows.map(scopeScriptCopyOf);
      },
      /**
       * Record that this scope's provision has now run against `versionId` (#1172).
       * Written only after a provision or reconcile succeeded — a receipt, never a hope.
       */
      markScopeProvisioned: async (actor, tenantId, scopeId, versionId: string | null, outcome?: ReconcileOutcome) => {
        const scope = this.directory
          .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
          .get(scopeId) as { tenant_id: string } | undefined;
        if (!scope || scope.tenant_id !== tenantId) {
          throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        }
        // #2185: both in one write — the retirements count as finished only for the version
        // this receipt names, and a receipt written without that answer clears them.
        const finished = versionId !== null && outcome?.retirementsFinished === true ? versionId : null;
        // #2184: and the binding shapes it reported bound, paired with this receipt's version.
        this.directoryWriteAndAudit(() => this.directory
          .prepare('UPDATE scopes SET provisioned_version_id = ?, retirements_finished_version_id = ?, bound_shapes = ? WHERE scope_id = ?')
          .run(versionId, finished, boundShapesColumn(versionId, outcome?.boundShapes, outcome?.contracts), scopeId).changes > 0,
          () => this.recordAdmin(actor, 'markScopeProvisioned', { tenantId, scopeId }, null, {
            versionId,
            ...(finished ? { retirementsFinished: true } : {}),
            ...(versionId !== null && outcome?.boundShapes ? { boundShapes: outcome.boundShapes } : {}),
          }));
      },
      verticalServing: async (actor, verticalSlug: string) => {
        const r = this.directory
          .prepare('SELECT * FROM verticals WHERE slug = ?')
          .get(verticalSlug) as VerticalRow | undefined;
        if (!r) throw substratError('not_found', `unknown app '${verticalSlug}'`);
        this.recordAccess(actor, 'verticalServing', {}, { verticalSlug }, r.serving_ref ? 1 : 0);
        if (!r.serving_ref || !r.serving_version_id || !r.serving_migration_tag) return null;
        return verticalServingState.parse({
          ref: r.serving_ref,
          versionId: r.serving_version_id,
          doClasses: r.serving_do_classes ? JSON.parse(r.serving_do_classes) : [],
          migrationTag: r.serving_migration_tag,
          // K-65 (#3539 part 2): what each earlier major's script runs.
          ...(r.earlier_majors
            ? { earlier: earlierMajorsOf(r.earlier_majors).map((m) => ({ ref: m.ref, versionId: m.versionId })) }
            : {}),
        });
      },
      setVerticalServing: async (actor, verticalSlug: string, state, expected, opts) => {
        const parsed = verticalServingState.parse(state);
        const supersede = opts?.supersede;
        const r = this.directory
          .prepare('SELECT * FROM verticals WHERE slug = ?')
          .get(verticalSlug) as VerticalRow | undefined;
        if (!r) throw substratError('not_found', `unknown app '${verticalSlug}'`);
        // K-65 (#3539): a release served on an earlier major's own script moves that major's entry alone.
        if (opts?.earlierMajor !== undefined) {
          const major = opts.earlierMajor;
          if (supersede) throw substratError('validation_failed', 'a serve records a new major or a release into an earlier one, not both');
          const entry = earlierMajorsOf(r.earlier_majors).find((m) => m.major === major);
          if (!expected || !entry || entry.versionId !== expected.versionId) throw servingRaceRefusal(verticalSlug);
          // #2993 part 4 and #2178, as an in-place serve is judged, over the installs on that script.
          assertScopeTypesKept(verticalSlug, this.scopeTypesHeldBy(verticalSlug, entry.ref), this.manifestJsonOf(parsed.versionId, verticalSlug));
          this.assertNoStrandFrom(
            [entry.versionId],
            parsed.versionId,
            this.provisionedVersionsOf(verticalSlug, { ref: entry.ref, versionId: entry.versionId }, null),
          );
          let was: unknown = null;
          this.directoryWriteAndAudit(() => {
            const now = this.directory.prepare('SELECT earlier_majors FROM verticals WHERE slug = ?')
              .get(verticalSlug) as { earlier_majors: string | null } | undefined;
            const held = earlierMajorsOf(now?.earlier_majors).find((m) => m.major === major);
            was = held ? { ref: held.ref, versionId: held.versionId } : null;
            const earlier = releasedEarlierMajorJson({
              vertical: verticalSlug, earlierJson: now?.earlier_majors, major, expected, next: parsed, at: this.clock(),
            });
            this.directory.prepare('UPDATE verticals SET earlier_majors = ? WHERE slug = ?').run(earlier, verticalSlug);
            return true;
          }, () => this.recordAdmin(
            actor,
            'setVerticalServing',
            { tenantId: null },
            was,
            { vertical: verticalSlug, ref: parsed.ref, versionId: parsed.versionId, earlierMajor: major },
          ));
          return;
        }
        // #2577: the caller's upload diffed its DO-class migration from `expected`'s class set and tag.
        if (expected !== undefined && !migratesFrom(r, expected)) throw servingRaceRefusal(verticalSlug);
        // K-65 (#3539 part 2): a new major supersedes exactly the serving state the caller read.
        if (supersede && (!expected || expected.ref !== r.serving_ref || expected.versionId !== r.serving_version_id)) {
          throw servingRaceRefusal(verticalSlug);
        }
        // #2993 part 4: every install on the serving script runs the new version from this moment,
        // so it declares every type their scopes hold.
        if (!supersede && r.serving_version_id) {
          assertScopeTypesKept(verticalSlug, this.scopeTypesHeldBy(verticalSlug), this.manifestJsonOf(parsed.versionId, verticalSlug));
        }
        // #2178: every install on the serving script runs the new version from this moment. A new
        // major's first serve moves nobody onto its script: the installs stay on the earlier one.
        if (!supersede) this.assertNoStrandFrom(
          [r.serving_version_id],
          parsed.versionId,
          r.serving_ref ? this.provisionedVersionsOf(verticalSlug, r.serving_version_id ? { ref: r.serving_ref, versionId: r.serving_version_id } : null, null) : [],
        );
        // #2528/#2577: a compare-and-set on the serving state the gate judged, its ref, version,
        // class set and tag (a serve and a re-serve can bring the ref and version back over a grown
        // class set), and the row's `before` read in the transaction that moves it, as the
        // Cloudflare host does.
        let before: unknown = null;
        let raced = false;
        this.directoryWriteAndAudit(() => {
          const now = this.directory
            .prepare('SELECT * FROM verticals WHERE slug = ?')
            .get(verticalSlug) as VerticalRow | undefined;
          if (!now) throw substratError('not_found', `unknown app '${verticalSlug}'`);
          before = now.serving_ref ? { ref: now.serving_ref, versionId: now.serving_version_id } : null;
          raced = !servesAsFrom(now, servedFromRow(r));
          if (raced) return false;
          const earlier = supersede
            ? supersededMajorsJson({
                vertical: verticalSlug,
                earlierJson: now.earlier_majors,
                current: {
                  ref: now.serving_ref,
                  versionId: now.serving_version_id,
                  doClasses: now.serving_do_classes ? (JSON.parse(now.serving_do_classes) as string[]) : [],
                  migrationTag: now.serving_migration_tag,
                },
                nextRef: parsed.ref,
                supersede,
              })
            : (now.earlier_majors ?? null);
          this.directory
            .prepare(
              `UPDATE verticals SET serving_ref = ?, serving_version_id = ?,
                      serving_do_classes = ?, serving_migration_tag = ?, earlier_majors = ? WHERE slug = ?`,
            )
            .run(parsed.ref, parsed.versionId, JSON.stringify(parsed.doClasses), parsed.migrationTag, earlier, verticalSlug);
          return true;
        }, () => this.recordAdmin(
          actor,
          'setVerticalServing',
          { tenantId: null },
          before,
          {
            vertical: verticalSlug, ref: parsed.ref, versionId: parsed.versionId,
            ...(supersede ? { supersedes: { major: supersede.major, endsAt: supersede.endsAt } } : {}),
          },
        ));
        if (raced) throw servingRaceRefusal(verticalSlug);
      },
      versionManifest: async (actor, verticalSlug: string, versionId: string) => {
        const v = this.directory
          .prepare('SELECT * FROM vertical_versions WHERE id = ?')
          .get(versionId) as VersionRow | undefined;
        if (!v || v.vertical_slug !== verticalSlug) {
          throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
        }
        this.recordAccess(actor, 'versionManifest', {}, { verticalSlug, versionId }, v.manifest_json ? 1 : 0);
        return v.manifest_json;
      },
      versionMigrations: async (actor, verticalSlug: string, versionId: string) => {
        const v = versionMigrationsOf(switchSqlOf(this.directory), versionId);
        if (!v || v.verticalSlug !== verticalSlug) {
          throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
        }
        this.recordAccess(actor, 'versionMigrations', {}, { verticalSlug, versionId }, v.migrations?.length ?? 0);
        return v.migrations;
      },
      versionMigrationsExtracted: async (actor, verticalSlug: string, versionId: string) => {
        const v = versionMigrationsExtractedOf(switchSqlOf(this.directory), versionId);
        if (!v || v.verticalSlug !== verticalSlug) {
          throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
        }
        this.recordAccess(actor, 'versionMigrationsExtracted', {}, { verticalSlug, versionId }, v.digest ? 1 : 0);
        return v.digest;
      },
      recordMigrationsExtracted: async (actor, verticalSlug: string, versionId: string, digest: string) => {
        const db = switchSqlOf(this.directory);
        const v = versionMigrationsExtractedOf(db, versionId);
        if (!v || v.verticalSlug !== verticalSlug) {
          throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
        }
        this.directoryWriteAndAudit(() => {
          recordVersionMigrationsExtracted(db, versionId, digest);
          return true;
        }, () => this.recordAdmin(actor, 'recordMigrationsExtracted', { tenantId: null, vertical: verticalSlug }, null, { vertical: verticalSlug, versionId, digest }));
      },
      admitStudioBuilder: async (actor, input) => {
        const admission = studioBuilderAdmission.parse(input);
        const scope = this.directory.prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?').get(admission.scopeId) as
          | { tenant_id: string }
          | undefined;
        if (!scope || scope.tenant_id !== admission.tenantId) {
          throw substratError('not_found', `unknown scope ${admission.scopeId} in tenant ${admission.tenantId}`);
        }
        this.recordAdmin(
          actor,
          'admitStudioBuilder',
          { tenantId: admission.tenantId, scopeId: admission.scopeId, vertical: admission.vertical },
          null,
          { vertical: admission.vertical, versionId: admission.versionId, issuer: admission.issuer, sub: admission.sub },
        );
      },
      studioAdmission: async (actor, tenantId, scopeId) => {
        const record = readStudioAdmission(switchSqlOf(this.directory), tenantId, scopeId);
        this.recordAccess(actor, 'studioAdmission', { tenantId, scopeId }, null, record ? 1 : 0);
        return record;
      },
      confirmStudioInstall: async (actor, input) => {
        const { tenantId, scopeId, ...after } = studioInstallConfirmation.parse(input);
        const scope = this.directory.prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?').get(scopeId) as { tenant_id: string } | undefined;
        if (!scope || scope.tenant_id !== tenantId) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        this.recordAdmin(actor, 'confirmStudioInstall', { tenantId, scopeId, vertical: after.vertical }, null, after);
      },
      recordWireAuth: async (actor, input) => {
        const row = deploymentWireAuth.parse(input);
        const written = this.directoryWriteAndAudit(() => writeDeploymentWireAuth(switchSqlOf(this.directory), row), () => this.recordAdmin(
          actor,
          'recordWireAuth',
          { tenantId: null, vertical: row.verticalSlug },
          null,
          { vertical: row.verticalSlug, deploymentRef: row.deploymentRef, versionId: row.versionId, record: row.record },
        ));
        if (!written) throw substratError('not_found', `no capability record for '${row.deploymentRef}': app '${row.verticalSlug}' is not registered`);
      },
      listWireAuth: async (actor, input) => {
        // The judged copy, not the caller's object: only its own fields, the reach first, reach the log.
        const filter = assertWireAuthFilter(input);
        const rows = deploymentWireAuthOf(switchSqlOf(this.directory), filter);
        this.recordAccess(actor, 'listWireAuth', wireAuthAccessTarget(filter), filter, rows.length);
        return rows;
      },
      setScopeServingRef: async (actor, tenantId, scopeId, servingRef, opts) => {
        const scope = this.directory.prepare('SELECT * FROM scopes WHERE scope_id = ?').get(scopeId) as ScopeRow | undefined;
        if (!scope || scope.tenant_id !== tenantId) {
          throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        }
        const ack = bindAcknowledgement.parse(opts?.acknowledge ?? {});
        // #1756: onto (or off) a serving script, the scope runs other code before its pointer
        // moves. Judged here, so no caller that routes first and binds second passes unasked.
        const bound = scope.vertical_version_id ? await readVersion(scope.vertical_version_id) : undefined;
        if (bound) this.assertBindingShapesKept(mapScope(scope), bound.id, servingRef);
        if (!ack.exportBreak && bound) {
          const breaks = await this.bindBreaks(actor, mapScope(scope), bound, servingRef);
          if (breaks.length > 0) throw substratError('precondition_failed', bindExportBreakRefusal(breaks));
        }
        if (!this.moveScopeRow('serving_ref = ?', [servingRef], tenantId, scopeId, opts,
          () => this.recordAdmin(actor, 'setScopeServingRef', { tenantId, scopeId },
            { servingRef: scope.serving_ref },
            { servingRef, ...(ack.exportBreak ? { acknowledged: ack } : {}) }))) {
          throw substratError('precondition_failed', 'scope erasure or reap changed; reload and retry');
        }
      },
      recordKeptCopyResolution: async (actor, tenantId, scopeId, r) => {
        const scope = this.directory
          .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
          .get(scopeId) as { tenant_id: string } | undefined;
        if (!scope || scope.tenant_id !== tenantId) {
          throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        }
        this.recordAdmin(
          actor,
          'resolveKeptCopy',
          { tenantId, scopeId },
          { script: r.script, keptAt: r.keptAt, revision: r.revisionBefore },
          { action: r.action, liveScript: r.liveScript, revision: r.revisionAfter },
        );
      },
      setScopeExpiresAt: async (actor, tenantId, scopeId, expiresAt) => {
        const scope = this.directory
          .prepare('SELECT tenant_id, expires_at FROM scopes WHERE scope_id = ?')
          .get(scopeId) as { tenant_id: string; expires_at: string | null } | undefined;
        if (!scope || scope.tenant_id !== tenantId) {
          throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        }
        const set = this.directoryWriteAndAudit(() => this.directory
          .prepare('UPDATE scopes SET expires_at = ? WHERE scope_id = ? AND reap_claimed_at IS NULL')
          .run(expiresAt, scopeId).changes > 0,
          () => this.recordAdmin(actor, 'setScopeExpiresAt', { tenantId, scopeId },
            { expiresAt: scope.expires_at }, { expiresAt }));
        if (!set) throw substratError('conflict', `scope ${scopeId} is being reaped; its expiry can no longer be moved`);
      },
      keepAlivePendingScopeCopy: async (actor, tenantId, scopeId, moveId, status, expectedExpiresAt, expiresAt) => {
        return this.directoryWriteAndAudit(() => this.directory.prepare(PENDING_COPY_KEEP_ALIVE_SQL)
          .run(...pendingCopyKeepAliveParams(expiresAt, tenantId, scopeId, status, expectedExpiresAt, moveId,
            new Date().toISOString())).changes > 0,
          () => this.recordAdmin(actor, 'setScopeExpiresAt', { tenantId, scopeId },
            { expiresAt: expectedExpiresAt }, { expiresAt }));
      },
      readUndrainedEvents: async (actor, tenantId, scopeId, limit, options): Promise<UndrainedEvents> => {
        // The COMMITTED outbox (#1624). On the shared connection this read saw an in-flight
        // operation's uncommitted event, the drain shipped it, and the rollback left the lake
        // — which is append-only — holding an event the scope never had. The mark that
        // follows needs no such care: it stamps only rows that exist and are undrained.
        const offset = undrainedOffsetOf(options?.offset);
        const events = undrainedEventsFrom(this.scopeReadDbFor(tenantId, scopeId), limit ?? 200, offset);
        this.recordAccess(actor, 'readUndrainedEvents', { tenantId, scopeId }, { limit, ...(offset > 0 ? { offset } : {}) }, events.length);
        return events;
      },
      markEventsDrained: async (actor, tenantId, scopeId, eventIds) => {
        // BEFORE the empty-batch shortcut, not after. "Nothing to mark" and "you may
        // not address this scope" are different answers, and returning 0 for an
        // unknown pair would make a caller's typo look like a successful no-op —
        // while the Cloudflare host, which resolves the record first, throws. An
        // empty batch must not open the scope file either, which is why this is the
        // directory-only check rather than `scopeDbFor`.
        this.assertScopeReachable(tenantId, scopeId);
        if (eventIds.length === 0) return 0;
        const db = this.scopeDbFor(tenantId, scopeId);
        const at = new Date().toISOString();
        // Only an UNDRAINED row is stamped, so a replayed batch cannot move an
        // earlier drain's timestamp forward and misreport when it shipped.
        const stmt = db.prepare(
          `UPDATE _substrat_outbox SET drained_at = ? WHERE id = ? AND drained_at IS NULL`,
        );
        // All-or-nothing. A PARTIAL mark is the one failure the ship→stamp order
        // cannot absorb: the next read resumes from the middle of a batch already
        // in the lake, and the object it writes overlaps the one already there —
        // the duplication the first-id object key exists to prevent.
        //
        // On the scope actor (#1678): issued mid-invoke, this transaction was a SAVEPOINT
        // inside the invoke's, and its rollback un-marked a batch already in the lake — so
        // the next pass shipped it again, the same duplicate by another road.
        const drained = await this.runtime(tenantId, scopeId).actor.turn(() =>
          db.transaction(() => {
            let n = 0;
            for (const id of eventIds) n += stmt.run(at, id).changes;
            return n;
          })(),
        );
        // K-24's rule, one tier down (#1334): declaring domain payloads shipped is an
        // EGRESS, and the admin log is where "these events left the platform, at this
        // time, on this actor's say-so" is recorded. `drainAccessLog` audits the same
        // act for the smaller class of data; this one carries the larger. Only a
        // NONZERO change is recorded, so a retried pass that re-marks a batch it
        // already shipped writes no row claiming an egress that never happened.
        if (drained > 0) {
          this.recordAdmin(
            actor,
            'drainEvents',
            { tenantId, scopeId },
            null,
            { drained, requested: eventIds.length, drainedAt: at },
          );
        }
        return drained;
      },
      pruneDrainedEvents: async (actor, tenantId, scopeId, raw) => {
        const input = pruneInputOf(raw, new Date().toISOString());
        this.assertScopeReachable(tenantId, scopeId);
        const db = this.scopeDbFor(tenantId, scopeId);
        // K-74: with a broker bound, only what it has acknowledged may go. Its marks are read
        // before the turn, which cannot await; a mark read early is only ever lower than the
        // truth, so the prune keeps more, never less.
        const handedOffThrough = this.deliveryBroker && (this.deliveryHandoff === 'always' || this.deliveryModes.has(`${tenantId}/${scopeId}`))
          ? ((this.handoffMarks.get(`${tenantId}/${scopeId}`) ??
              (await this.brokerOfScope(tenantId, scopeId).marks(tenantId, scopeId).catch(() => ({})))) as HandoffMarks).event ?? null
          : undefined;
        // On the scope actor, like the stamp: issued mid-invoke it would otherwise be a
        // SAVEPOINT inside the invoke's transaction, and roll back with it.
        const pruned = await this.runtime(tenantId, scopeId).actor.turn(() =>
          db.transaction(() =>
            pruneDrainedOutbox(switchSqlOf(db), {
              drainedBefore: input.drainedBefore,
              limit: input.limit,
              due: input.due ?? true,
              ...(handedOffThrough === undefined ? {} : { handedOffThrough }),
              subscribers: outboxSubscribersOf(this.modulesOf(scopeId), this.executors),
              exportTypes: this.crossVertical.exportTypes(),
            }),
          )(),
        );
        // Deleting a tenant's events is a mutation, so it is audited, and only when something went.
        // Written after the delete, with no intent row: a lost answer or a failed write leaves a
        // deletion unrecorded, accepted because the rows are already in the lake and a rerun is a no-op.
        if (pruned > 0) {
          this.recordAdmin(actor, 'pruneEvents', { tenantId, scopeId }, null, {
            pruned,
            drainedBefore: input.drainedBefore,
          });
        }
        return pruned;
      },
      readExportedEvents: async (actor, tenantId, scopeId, raw): Promise<ExportedBatch> => {
        // #1705: the producer's half. Parsed here, since HostAdmin is public and the control
        // plane is not the only caller: a limit or cursor nobody validated must not reach SQL.
        const input = exportReadInput.parse(raw);
        this.assertScopeReachable(tenantId, scopeId);
        const batch = await this.readExports(tenantId, scopeId, input);
        this.recordAccess(
          actor,
          'readExportedEvents',
          { tenantId, scopeId },
          { consumer: input.consumer, after: input.after, limit: input.limit },
          batch.events.length,
        );
        return batch;
      },
      importState: async (actor, tenantId, scopeId): Promise<ImportState> => {
        this.assertScopeReachable(tenantId, scopeId);
        const consumes = this.crossVertical.consumes();
        // A deployment that imports nothing answers without opening the scope. The sweep
        // asks this of every active scope on every pass that has the phase on.
        if (consumes.length === 0) return { consumes: [], cursors: [] };
        const cursors = this.importCursors(this.scopeReadDbFor(tenantId, scopeId));
        this.recordAccess(actor, 'importState', { tenantId, scopeId }, null, cursors.length);
        // The edges alone, as the hosted answer's parse leaves them: a declared receiver policy
        // (K-74) is the relay's to read, not this answer's.
        return {
          consumes: consumes.map(({ from, type, schemaVersion }) => ({ from, type, schemaVersion })),
          cursors,
        } as ImportState;
      },
      moveImportCursor: async (actor, tenantId, scopeId, raw): Promise<ImportCursorMoved> => {
        // #1705 PR 3: the replay lever. Parsed at the door: the acknowledgement literal is part
        // of the input, and a move without it never reaches the store.
        const move = importCursorMove.parse(raw);
        this.assertScopeReachable(tenantId, scopeId);
        const rec = this.directory.prepare('SELECT vertical FROM scopes WHERE scope_id = ?').get(scopeId) as {
          vertical: string | null;
        };
        const source = await importCursorSourceOf(
          (t, v) => this.admin.resolveVerticalInstance(t, v),
          { tenantId, scopeId, vertical: rec.vertical },
          move.from,
        );
        // #2114: the replay's id is also its audit `operationId`, so the scheduled settle pairs
        // and closes the lever's rows exactly as it does the kill switches'.
        const replayId = ulid();
        const target = { tenantId, scopeId };
        const base = { operationId: replayId, replayId, mode: move.mode, from: move.from, source: source.scopeId };
        this.recordAdmin(actor, 'moveImportCursor', target, null, { ...base, phase: 'intent', reason: move.reason });
        // #2114: every outcome row goes through the kernel's `recordAuditOutcome`, exactly as the
        // Cloudflare adapter and the kill switches (#2089): logged when it cannot be written, never
        // swallowed, and never in place of the move's own error or result.
        const recordOutcome = (row: { phase: 'applied' | 'failed' } & Record<string, unknown>) =>
          recordAuditOutcome(() => this.recordAdmin(actor, 'moveImportCursor', target, null, { ...base, ...row }), {
            flow: 'import-cursor',
            operationId: replayId,
            phase: row.phase,
          }, (message, fields) => console.error(message, fields));
        let moved: ImportCursorMoved;
        try {
          const rt = this.runtime(tenantId, scopeId);
          const now = Date.parse(this.clock());
          // One turn on the scope actor, which is where `deliverToPeer` runs: a delivery on this
          // edge is either wholly before the move or refused by its compare-and-set after it.
          moved = await rt.actor.turn(() =>
            rt.db.transaction(() =>
              moveImportCursor(switchSqlOf(rt.db), { move, source, replayId, now, imports: this.crossVertical.consumes() }),
            )(),
          );
        } catch (err) {
          await recordOutcome({ phase: 'failed', error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
        const unrecorded = await recordOutcome({
          phase: 'applied',
          previous: moved.previous,
          cursor: moved.cursor,
          archived: moved.archived,
        });
        return unrecorded === null ? moved : { ...moved, auditWarning: auditWarningOf('the move', unrecorded) };
      },
      redrainEvents: async (actor, tenantId, scopeId, input) => {
        // Directory check first, on mark's reasoning: "nothing to reopen" and "you may not
        // address this scope" are different answers.
        this.assertScopeReachable(tenantId, scopeId);
        const { drainedBefore, countOnly } = redrainEventsInput.parse(input);
        // The window rule, enforced HERE and not only at the control-plane door: this verb
        // is public `HostAdmin`, so the fleet script reaches it without passing that route.
        // The injected clock, so a test pins the boundary rather than racing it. A count is
        // held to it too — the two answers come from one verb and one door.
        assertRedrainWindow(drainedBefore, this.clock());
        const db = this.scopeDbFor(tenantId, scopeId);
        // A COUNT reopens nothing, writes nothing, and records nothing (#1545). The two
        // receipts below are there because a reopen is a second egress of a tenant's
        // payloads; a count egresses none, and an admin row claiming a redrain on a scope
        // that was only counted is a false statement in the one log that is evidence.
        //
        // UNBOUNDED, unlike the reopen under it: the batch exists because an UPDATE over
        // the whole window must fit one Durable-Object request on the other adapter, and an
        // aggregate materialises no rows. A capped count would answer "5000, or more",
        // which is not an answer.
        //
        // It IS a read, and K-24 takes all reads rather than a chosen subset, so it leaves
        // an access row — the count itself as the result count, which is the fact an
        // auditor asking "who counted this tenant's outbox, and how much was there" wants.
        if (countOnly) {
          // The committed count (#1624): a stranger's uncommitted drain mark is not a fact yet.
          const redrainable = redrainCountOf(this.scopeReadDbFor(tenantId, scopeId), drainedBefore);
          this.recordAccess(actor, 'redrainEvents', { tenantId, scopeId }, { drainedBefore, countOnly: true }, redrainable);
          return redrainable;
        }
        // Audit FIRST, matching the Cloudflare adapter and `rewindScope` (K-33): the row is
        // a separate statement outside the update's transaction, so a failure between them
        // would leave a reopen with no receipt — and the retry cannot repair it, because the
        // stamps are already clear and a second call returns 0. The outcome row below still
        // records how much moved.
        this.recordAdmin(actor, 'redrainEvents', { tenantId, scopeId }, null, {
          intent: 'redrain',
          drainedBefore,
        });
        // `drained_at` is ISO 8601 text written by `toISOString()` on both adapters — one
        // fixed-width UTC format — so a string comparison is a time comparison. STRICTLY
        // before: a row stamped at exactly `drainedBefore` went to the new table.
        //
        // BOUNDED, and the caller loops until this returns 0 (`REDRAIN_BATCH`). The outbox
        // is never pruned, so the unbounded form scales with the scope's whole history.
        // SQLite is built here without UPDATE...LIMIT, so the batch is a subselect over the
        // primary key — oldest first, so a partial run leaves a prefix rather than holes.
        //
        // On the scope actor (#1678), so a stranger's rollback cannot undo a reopen this
        // verb has already counted and receipted.
        const redrained = await this.runtime(tenantId, scopeId).actor.turn(
          () =>
            db
              .prepare(
                `UPDATE _substrat_outbox SET drained_at = NULL
                  WHERE id IN (
                    SELECT id FROM _substrat_outbox
                     WHERE drained_at IS NOT NULL AND drained_at < ?
                     ORDER BY id LIMIT ?
                  )`,
              )
              .run(drainedBefore, REDRAIN_BATCH).changes,
        );
        // The outcome beside the intent above — only when something changed, so a re-run
        // over an already reopened window leaves no row claiming it did something.
        if (redrained > 0) {
          this.recordAdmin(actor, 'redrainEvents', { tenantId, scopeId }, null, { redrained, drainedBefore });
        }
        return redrained;
      },
      facetEvents: async (actor, tenantId, scopeId, input) => {
        // `facetEvents` is the sanctioned read: an erased payload yields the same
        // NULL a missing field does, and only the helper counts them apart.
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const result = facetEvents({ sql: scopedSql(db) }, input);
        this.recordAccess(
          actor,
          'facetEvents',
          { tenantId, scopeId },
          delegatedReadParams.facetEvents(input, result),
          result.buckets.length,
        );
        return result;
      },
      entityHistory: async (actor, tenantId, scopeId, input) => {
        // `readHistory` over this scope's own outbox — the sanctioned read, and the
        // only one that decodes the envelope's nullable facts (an erased payload, an
        // unrecorded authorization chain, nobody impersonating) as facts rather than
        // as missing data.
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const page = readHistory(
          { sql: scopedSql(db) },
          { entityType: input.entityType, entityId: input.entityId },
          { limit: input.limit, cursor: input.cursor },
        );
        this.recordAccess(
          actor,
          'entityHistory',
          { tenantId, scopeId },
          { entityType: input.entityType, entityId: input.entityId },
          page.entries.length,
        );
        return page;
      },
      eventCause: async (actor, tenantId, scopeId, input) => {
        // #1237: the sanctioned walk. The helper owns the one distinction the whole
        // view rests on — a null cause with an operation is the beginning of the
        // chain, a null cause without one is the trail running out.
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const result = walkEventCause({ sql: scopedSql(db) }, input.eventId, input.maxDepth);
        this.recordAccess(
          actor,
          'eventCause',
          { tenantId, scopeId },
          { eventId: input.eventId },
          result.chain.length,
        );
        return result;
      },
      eventEffects: async (actor, tenantId, scopeId, input) => {
        // #1237 forward: the helper owns the two delivery traps — `delivered_at`
        // meaning two different things, and an empty list being ambiguous.
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const tree = walkEventEffects({ sql: scopedSql(db) }, input.eventId, input.maxNodes);
        this.recordAccess(actor, 'eventEffects', { tenantId, scopeId }, { eventId: input.eventId }, tree.count);
        return tree;
      },
      invocationEvents: async (actor, tenantId, scopeId, input) => {
        // #1237: one call's events, siblings included — what neither walk reaches.
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const read = readInvocation({ sql: scopedSql(db) }, input.invocationId, input.limit);
        this.recordAccess(actor, 'invocationEvents', { tenantId, scopeId }, { invocationId: input.invocationId }, read.events.length);
        return read;
      },
      deadLetters: async (actor, tenantId, scopeId, input) => {
        // #1525: every delivery that gave up, scope-wide — what the walks reach only by event.
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const page = readDeadLetters({ sql: scopedSql(db) }, { limit: input.limit, cursor: input.cursor });
        this.recordAccess(actor, 'deadLetters', { tenantId, scopeId }, null, page.entries.length);
        return page;
      },
      lifecycleFlow: async (actor, tenantId, scopeId, input) => {
        // #1744: one entity's lifecycle replayed over the outbox, for the process map.
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const flow = readLifecycleFlow({ sql: scopedSql(db) }, input);
        this.recordAccess(actor, 'lifecycleFlow', { tenantId, scopeId }, delegatedReadParams.lifecycleFlow(input), flow.observation.events);
        return flow;
      },
      operationSeries: async (actor, tenantId, scopeId, input) => {
        // #1750: business volumes per bucket, for Pulse.
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const series = readOperationSeries({ sql: scopedSql(db) }, input);
        this.recordAccess(actor, 'operationSeries', { tenantId, scopeId }, delegatedReadParams.operationSeries(input), operationSeriesCount(series));
        return series;
      },
      // Every row, newest first (#2553); `rowid DESC` orders migrations stamped in one millisecond.
      scopeAppliedMigrations: async (actor, tenantId, scopeId) => {
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const migrations = appliedMigrationsOf(db);
        this.recordAccess(actor, 'scopeAppliedMigrations', { tenantId, scopeId }, null, migrations.length);
        return migrations;
      },
      scopeMigrationBookmarks: async (actor, tenantId, scopeId) => {
        const scope = this.directory
          .prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?')
          .get(scopeId) as { tenant_id: string } | undefined;
        if (!scope || scope.tenant_id !== tenantId) {
          throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        }
        // No PITR on plain SQLite — an empty list, not an error: there is simply
        // nothing to offer. The backup/restore path (#278) is this host's rewind.
        this.recordAccess(actor, 'scopeMigrationBookmarks', { tenantId, scopeId }, null, 0);
        return [];
      },
      scopeDatabaseSize: async (actor, tenantId, scopeId) => {
        // #1524: the SQLite twin of a DO's `databaseSize`. It counts allocated pages,
        // free ones included, which is what the file costs on disk, not the live row bytes.
        const bytes = databaseBytesOf(this.scopeReadDbFor(tenantId, scopeId));
        this.recordAccess(actor, 'scopeDatabaseSize', { tenantId, scopeId }, null, 1);
        return bytes;
      },
      scopeStoreSizes: async (actor, tenantId, scopeId) => {
        const sizes = await this.readScopeStoreSizes(tenantId, scopeId);
        this.recordAccess(actor, 'scopeStoreSizes', { tenantId, scopeId }, null, sizes.length);
        return sizes;
      },
      scopeAttachmentBytes: async (actor, tenantId, scopeId) => {
        const bytes = attachmentBytesOf(this.scopeReadDbFor(tenantId, scopeId));
        this.recordAccess(actor, 'scopeAttachmentBytes', { tenantId, scopeId }, null, 1);
        return bytes;
      },
      rewindScope: async () => {
        throw new Error(
          'point-in-time rewind is not available on this host (PITR is a Durable-Object-plane mechanism) — use the backup restore path',
        );
      },
      createOrg: async (actor: PlatformActorId, input: CreateOrgInput) => {
        const parsed = createOrgInput.parse(input);
        // #2526: the checks, the insert and the row are one directory unit.
        this.directoryWriteAndAudit(() => {
          if (readOrg(parsed.tenantId, parsed.id)) return false; // idempotent, unaudited
          // Checked explicitly rather than left to the UNIQUE index: OR IGNORE would
          // swallow a collision from a DIFFERENT id and report success, silently not
          // creating the org the caller asked for. Fail closed instead (as createTenant).
          const slugOwner = this.directory
            .prepare('SELECT org_id FROM orgs WHERE tenant_id = ? AND slug = ?')
            .get(parsed.tenantId, parsed.slug) as { org_id: string } | undefined;
          if (slugOwner) {
            throw substratError('conflict',
              `org slug '${parsed.slug}' already taken by ${slugOwner.org_id} (slugs are unique per tenant)`,
            );
          }
          this.directory
            .prepare(
              'INSERT INTO orgs (org_id, tenant_id, slug, name, created_at) VALUES (?, ?, ?, ?, ?)',
            )
            .run(parsed.id, parsed.tenantId, parsed.slug, parsed.name, new Date().toISOString());
          return true;
        }, () => this.recordAdmin(actor, 'createOrg', { tenantId: parsed.tenantId }, null, parsed));
      },
      listOrgs: async (actor, tenantId: TenantId) => {
        const rows = (
          this.directory
            .prepare('SELECT * FROM orgs WHERE tenant_id = ? ORDER BY slug')
            .all(tenantId) as OrgRow[]
        ).map(mapOrg);
        this.recordAccess(actor, 'listOrgs', { tenantId }, null, rows.length);
        return rows;
      },
      getOrg: async (actor, tenantId: TenantId, orgId: OrgId) => {
        const o = readOrg(tenantId, orgId);
        this.recordAccess(actor, 'getOrg', { tenantId }, { orgId }, o ? 1 : 0);
        return o;
      },
      addMember: async (actor, tenantId, principal, orgId, opts) => {
        // INSERT OR REPLACE, so re-adding a revoked member clears the tombstone —
        // they are a member again. The add/revoke history is not lost: it lives in
        // the append-only admin log, which is where "what happened" belongs. The
        // tuple carries "what is true now" plus enough to explain a live proof.
        // #2526: the org's check, the tuple and the row are one directory unit.
        this.directory.transaction(() => {
          requireOrg(tenantId, orgId);
          joinOrg(actor, tenantId, principal, orgId, opts?.expiresAt ?? null);
        })();
      },
      applyMembership: async (actor, change) => {
        // ONE directory transaction, synchronous throughout (#1184): the fence (an add's), the
        // bound and the write. Nothing else on this host lands between them, and a failure
        // leaves none.
        const { tenantId, principal, roleKey, boundedBy } = change;
        const assignment = { principalId: principal, roleKey, node: { tenantId, scopeId: null } };
        return this.directory.transaction((): MembershipChangeResult => {
          if (change.op === 'add') {
            const fence = this.directory
              .prepare(MEMBERSHIP_FENCE_SINCE_SQL)
              .get(tenantId, principal, change.unlessRemovedSince) as { removed_at: string } | undefined;
            if (fence) return { applied: false, removedAt: fence.removed_at };
          }
          const role = directoryReader.getRole(tenantId, roleKey);
          if (!role) return { applied: false, unknownRole: roleKey };
          // #2430: an add is a person conferring a role on a person (a removal only takes one back).
          const reserved = change.op === 'add' ? reservedRoleRefusal(role, this.reservedKeys, 'person') : null;
          if (reserved) return { applied: false, reserved };
          const bound = tenantCoverage(directoryReader, tenantId, boundedBy, role.permissions);
          if (!bound.covered) return { applied: false, missing: bound.missing };
          // #2047: the org, bounded by `boundedBy`'s own live membership of it.
          const { orgId } = change;
          const org = orgId ? { orgId, ...orgChangeBound(directoryReader, tenantId, { ...change, orgId }) } : undefined;
          if (org) {
            if (!readOrg(tenantId, org.orgId)) return { applied: false, unknownOrg: org.orgId };
            if (!org.bounded) return { applied: false, notMember: org.orgId };
          }
          if (change.op === 'remove') {
            const roleTaken = revokeTenantRoleAndFence(actor, assignment);
            const orgLeft = !!org && leaveOrgAndFence(actor, tenantId, principal, org.orgId);
            return { applied: true, changed: roleTaken || orgLeft };
          }
          writeTenantTuple(tenantId, `principal:${principal}`, `role:${roleKey}`, `tenant:${tenantId}`);
          this.recordAdmin(actor, 'assignRole', { tenantId, scopeId: null }, null, assignment);
          if (org?.bounded) joinOrg(actor, tenantId, principal, org.orgId, org.expiresAt);
          return { applied: true };
        })();
      },
      removeMember: async (actor, tenantId, principal, orgId) => {
        requireOrg(tenantId, orgId);
        // Tombstone (K-21), never DELETE: a repeat revoke neither moves the timestamp nor writes
        // a second audit row. One transaction with the removal fence (#1184), which a no-op
        // raises too.
        this.directory.transaction(() => leaveOrgAndFence(actor, tenantId, principal, orgId))();
      },
      listMembers: async (actor, tenantId, orgId, options) => {
        requireOrg(tenantId, orgId);
        const rows = this.directory
          .prepare(
            `SELECT subject, revoked_at, expires_at FROM _substrat_tenant_tuples
             WHERE tenant_id = ? AND relation = 'member' AND object = ?
             ${options?.includeRevoked ? '' : 'AND revoked_at IS NULL'}
             ORDER BY subject`,
          )
          .all(tenantId, `org:${orgId}`) as { subject: string; revoked_at: string | null; expires_at: string | null }[];
        this.recordAccess(actor, 'listMembers', { tenantId }, { orgId, ...options }, rows.length);
        return rows.map((r) =>
          orgMembership.parse({
            principal: r.subject.slice('principal:'.length),
            orgId,
            revokedAt: r.revoked_at,
            expiresAt: r.expires_at,
          }),
        );
      },
      createTenant: async (actor: PlatformActorId, input: CreateTenantInput) => {
        const parsed = createTenantInput.parse(input);
        // Idempotent: re-creating an existing tenant is a no-op, and a no-op is
        // not audited — nothing changed.
        if (readTenant(parsed.id)) return;
        // Checked explicitly rather than left to `INSERT OR IGNORE` + the
        // `tenants_slug` UNIQUE index: OR IGNORE would swallow a collision from a
        // DIFFERENT id and return as though the create were idempotent, silently
        // not creating the tenant the caller asked for. Fail closed instead.
        const slugOwner = this.directory
          .prepare('SELECT tenant_id FROM tenants WHERE slug = ?')
          .get(parsed.slug) as { tenant_id: string } | undefined;
        // #2556: the refusal never names the owner. Another tenant holds it, and the text
        // reaches whoever asked (a manager vertical's intent journal among them).
        if (slugOwner) {
          throw substratError('conflict', `tenant slug '${parsed.slug}' is already taken (slugs are unique)`);
        }
        // D-88: a tenant provisioned under a held team is held with it: it takes its payer's hold.
        this.directoryWriteAndAudit(() => this.directory
          .prepare(
            `INSERT INTO tenants (tenant_id, slug, name, status, created_at, provisioned_by_tenant, serving_held_until)
             VALUES (?, ?, ?, 'active', ?, ?, (SELECT serving_held_until FROM tenants WHERE tenant_id = ${payerSql('?')}))`,
          )
          .run(
            parsed.id,
            parsed.slug,
            parsed.name,
            new Date().toISOString(),
            parsed.provisionedByTenant ?? null,
            parsed.provisionedByTenant ?? null,
          ).changes > 0,
          () => this.recordAdmin(actor, 'createTenant', { tenantId: parsed.id }, null, readTenant(parsed.id)));
      },
      setTenantStatus: async (actor: PlatformActorId, tenantId: TenantId, status: TenantStatus) => {
        if (!readTenant(tenantId)) throw substratError('not_found', `unknown tenant: ${tenantId}`);
        // `reaped` is terminal and destroys data — it is unreachable here and only
        // ever set by reapTenant, so a plain status flip cannot forge a tombstone
        // over live data (§4.8, the tenant analogue of reapScope's archived-only gate).
        if (status === 'reaped') {
          throw substratError('validation_failed',
            `tenant ${tenantId} cannot be set to 'reaped' via setTenantStatus — reap goes through reapTenant (control-plane.md §4.8)`,
          );
        }
        // Stamp/clear deleting_at so the grace-window sweep can age tenants (§4.8):
        // entering `deleting` stamps, leaving it (an un-delete) clears — exactly the
        // shape suspendScope/archiveScope use for archived_at. #2528: the row's `before` is the
        // status the write's own transaction reads.
        let before: Tenant | undefined;
        this.directoryWriteAndAudit(() => {
          before = readTenant(tenantId);
          if (!before) throw substratError('not_found', `unknown tenant: ${tenantId}`);
          if (before.status === 'deleting' && status !== 'deleting') {
            const fenced = this.directory.prepare(
              "SELECT scope_id FROM scopes WHERE tenant_id = ? AND stores_fenced_at IS NOT NULL AND status <> 'reaped' LIMIT 1",
            ).get(tenantId) as { scope_id: string } | undefined;
            if (fenced) throw substratError('conflict', `tenant ${tenantId} cannot be un-deleted: ${storesFencedRefusal(fenced.scope_id)}`);
          }
          if (before.status === 'reaped') throw substratError('conflict', `tenant ${tenantId} is reaped and cannot change status`);
          return (status === 'deleting'
            ? this.directory
              .prepare('UPDATE tenants SET status = ?, deleting_at = ? WHERE tenant_id = ?')
              .run(status, new Date().toISOString(), tenantId)
            : this.directory
              .prepare('UPDATE tenants SET status = ?, deleting_at = NULL WHERE tenant_id = ?')
              .run(status, tenantId)).changes > 0;
        }, () => this.recordAdmin(
          actor,
          'setTenantStatus',
          { tenantId },
          { status: before!.status },
          { status },
        ));
      },
      setTenantName: async (actor: PlatformActorId, tenantId: TenantId, name: string) => {
        // A no-op rename is not audited — nothing changed. #2528: judged, and `before` read, in the
        // write's own transaction.
        let before: Tenant | undefined;
        this.directoryWriteAndAudit(() => {
          before = readTenant(tenantId);
          if (!before) throw substratError('not_found', `unknown tenant: ${tenantId}`);
          return before.name !== name
            && this.directory.prepare('UPDATE tenants SET name = ? WHERE tenant_id = ?').run(name, tenantId).changes > 0;
        }, () => this.recordAdmin(actor, 'setTenantName', { tenantId }, { name: before!.name }, { name }));
      },
      setServingHold: async (actor: PlatformActorId, tenantId: TenantId, until: string | null) => {
        // D-88's serving ceiling: one statement writes the hold onto every tenant the payer of
        // `tenantId` pays for (`payerSql`), the payer included. A write that changes nothing is not
        // audited. The admin row names the payer, whichever of its tenants the caller named.
        if (!readTenant(tenantId)) throw substratError('not_found', `unknown tenant: ${tenantId}`);
        const payer = (this.directory.prepare(`SELECT ${payerSql('?')} AS payer`).get(tenantId) as { payer: TenantId }).payer;
        const covered = `${payerSql('tenants.tenant_id')} = ?`;
        const tenants = (this.directory.prepare(`SELECT tenant_id FROM tenants WHERE ${covered} ORDER BY tenant_id`).all(payer) as { tenant_id: TenantId }[])
          .map((r) => r.tenant_id);
        const before = (this.directory.prepare('SELECT serving_held_until AS until FROM tenants WHERE tenant_id = ?').get(payer) as { until: string | null }).until;
        this.directoryWriteAndAudit(
          () => this.directory.prepare(`UPDATE tenants SET serving_held_until = ? WHERE ${covered} AND serving_held_until IS NOT ?`)
            .run(until, payer, until).changes > 0,
          () => this.recordAdmin(actor, 'setServingHold', { tenantId: payer }, { until: before }, { until, tenants: tenants.length }),
        );
        return { payer, tenants };
      },
      servingHoldOf: async (_actor: PlatformActorId, tenantId: TenantId) =>
        (this.directory.prepare('SELECT serving_held_until AS until FROM tenants WHERE tenant_id = ?').get(tenantId) as { until: string | null } | undefined)?.until ?? null,
      claimServingCheck: async (_actor: PlatformActorId, tenantId: TenantId, at: string, notBefore: string) => {
        // D-88's serving ceiling: one statement claims the payer's check, so two writers of the same
        // team's usage in one window run one check between them.
        if (!readTenant(tenantId)) throw substratError('not_found', `unknown tenant: ${tenantId}`);
        const payer = (this.directory.prepare(`SELECT ${payerSql('?')} AS payer`).get(tenantId) as { payer: TenantId }).payer;
        const claimed = this.directory
          .prepare('UPDATE tenants SET serving_checked_at = ? WHERE tenant_id = ? AND (serving_checked_at IS NULL OR serving_checked_at <= ?)')
          .run(at, payer, notBefore).changes > 0;
        if (!claimed) return null;
        const row = this.directory.prepare('SELECT serving_notice AS notice, serving_held_until AS heldUntil FROM tenants WHERE tenant_id = ?')
          .get(payer) as { notice: string | null; heldUntil: string | null };
        return { payer, notice: row.notice, heldUntil: row.heldUntil };
      },
      servingPayersDue: async (_actor: PlatformActorId, tenantIds: readonly TenantId[], notBefore: string) =>
        // D-88's serving ceiling: SQLite sorts a NULL, a payer never checked, before any date.
        (this.directory.prepare(
          `SELECT tenant_id FROM tenants
            WHERE tenant_id IN (SELECT ${payerSql('asked.value')} FROM json_each(?) AS asked)
              AND (serving_checked_at IS NULL OR serving_checked_at <= ?)
            ORDER BY serving_checked_at, tenant_id`,
        ).all(JSON.stringify(tenantIds), notBefore) as { tenant_id: TenantId }[]).map((r) => r.tenant_id),
      recordServingNotice: async (_actor: PlatformActorId, payer: TenantId, notice: string) =>
        this.directory.prepare('UPDATE tenants SET serving_notice = ? WHERE tenant_id = ? AND serving_notice IS NOT ?').run(notice, payer, notice).changes > 0,
      listTenants: async (actor, filter): Promise<Tenant[]> => {
        const where: string[] = [];
        const params: (string | number)[] = [];
        // D-80: one manager's tenants only.
        if (filter?.provisionedByTenant) {
          where.push('provisioned_by_tenant = ?');
          params.push(filter.provisionedByTenant);
        }
        const tail = keysetTail(where, params, 'tenant_id', filter);
        const sql =
          'SELECT * FROM tenants' + (where.length ? ` WHERE ${where.join(' AND ')}` : '') + tail;
        const rows = (this.directory.prepare(sql).all(...params) as TenantRow[]).map(mapTenant);
        // Enumerating every tenant on the platform is the read this log exists for; a manager's
        // list is recorded against the manager.
        this.recordAccess(actor, 'listTenants', { tenantId: filter?.provisionedByTenant ?? null }, filter ?? null, rows.length);
        return rows;
      },
      getTenant: async (actor, tenantId: TenantId): Promise<Tenant | undefined> => {
        const t = readTenant(tenantId);
        this.recordAccess(actor, 'getTenant', { tenantId }, null, t ? 1 : 0);
        return t;
      },
      listScopes: async (actor, filter?: ScopeFilter): Promise<Scope[]> => {
        const scopes = scopeRows(filter).map(mapScope);
        this.recordAccess(
          actor,
          'listScopes',
          { tenantId: filter?.tenantId ?? null },
          filter,
          scopes.length,
        );
        return scopes;
      },
      listScopesReadable: async (actor, filter?: ScopeFilter): Promise<ScopeListing> => {
        const rows = scopeRows(filter);
        this.recordAccess(actor, 'listScopesReadable', { tenantId: filter?.tenantId ?? null }, filter, rows.length);
        return readableScopes(rows, mapScope);
      },
      listTenantStores: async (
        actor,
        filter?: { tenantId?: TenantId; vertical?: string },
      ): Promise<TenantStoreRecord[]> => {
        const where: string[] = [];
        const params: string[] = [];
        if (filter?.tenantId) {
          where.push('tenant_id = ?');
          params.push(filter.tenantId);
        }
        if (filter?.vertical) {
          where.push('vertical = ?');
          params.push(filter.vertical);
        }
        const rows = this.directory
          .prepare(
            'SELECT * FROM tenant_stores' +
              (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
              ' ORDER BY tenant_id, vertical, binding',
          )
          .all(...params) as {
          tenant_id: string;
          vertical: string;
          binding: string;
          kind: string;
          ref: string;
          created_at: string;
        }[];
        this.recordAccess(
          actor,
          'listTenantStores',
          { tenantId: filter?.tenantId ?? null },
          filter,
          rows.length,
        );
        return rows.map((r) => ({
          tenantId: r.tenant_id as TenantId,
          vertical: r.vertical,
          binding: r.binding,
          kind: 'relational',
          ref: r.ref,
          createdAt: r.created_at,
        }));
      },
      listBlobStores: async (
        actor,
        filter?: { tenantId?: TenantId; vertical?: string },
      ): Promise<BlobStoreRecord[]> => {
        const where: string[] = [];
        const params: string[] = [];
        if (filter?.tenantId) {
          where.push('tenant_id = ?');
          params.push(filter.tenantId);
        }
        if (filter?.vertical) {
          where.push('vertical = ?');
          params.push(filter.vertical);
        }
        const rows = this.directory
          .prepare(
            'SELECT * FROM blob_stores' +
              (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
              ' ORDER BY tenant_id, vertical, binding',
          )
          .all(...params) as {
          tenant_id: string;
          vertical: string;
          binding: string;
          kind: string;
          ref: string;
          created_at: string;
        }[];
        this.recordAccess(
          actor,
          'listBlobStores',
          { tenantId: filter?.tenantId ?? null },
          filter,
          rows.length,
        );
        return rows.map((r) => ({
          tenantId: r.tenant_id as TenantId,
          vertical: r.vertical,
          binding: r.binding,
          kind: 'blob',
          ref: r.ref,
          createdAt: r.created_at,
        }));
      },
      // -- store-driver releases, rollouts and holds (D-63, #2300) -------------------
      // The state is kernel code over the directory (store-driver-releases.ts), shared with the
      // Cloudflare control plane; each call is one transaction. A hold's expiry is judged against
      // this host's clock, so a test can let a lease lapse without waiting.
      recordStoreDriverRelease: async (actor, input) => {
        const at: string = this.clock();
        let result!: ReturnType<typeof recordStoreDriverReleaseIn>;
        this.directoryWriteAndAudit(() => {
          result = recordStoreDriverReleaseIn(switchSqlOf(this.directory), { ...input, actor, at });
          return result.created;
        }, () => this.recordAdmin(actor, 'uploadStoreDriverRelease', { tenantId: null }, null, result.record, at));
        return result.record;
      },
      getStoreDriverRelease: async (actor, driver, sha256) => {
        const record = storeDriverReleaseIn(switchSqlOf(this.directory), driver, sha256);
        this.recordAccess(actor, 'getStoreDriverRelease', { tenantId: null }, { driver, sha256 }, record ? 1 : 0);
        return record;
      },
      storeDriverApprovals: async (actor, driver) => {
        const records = storeDriverApprovalsIn(switchSqlOf(this.directory), driver);
        this.recordAccess(actor, 'storeDriverApprovals', { tenantId: null }, { driver }, records.length);
        return records;
      },
      liveStoreDriverApproval: async (actor, driver, sha256) => {
        const record = liveStoreDriverApprovalIn(switchSqlOf(this.directory), driver, sha256);
        this.recordAccess(actor, 'liveStoreDriverApproval', { tenantId: null }, { driver, sha256 }, record ? 1 : 0);
        return record;
      },
      approveStoreDriverRelease: async (actor, input) => {
        const at = this.clock();
        let record!: ReturnType<typeof approveStoreDriverReleaseIn>;
        this.directoryWriteAndAudit(() => {
          record = approveStoreDriverReleaseIn(switchSqlOf(this.directory), { ...input, approvalId: ulid(), actor, at });
          return true;
        }, () => this.recordAdmin(actor, 'approveStoreDriverRelease', { tenantId: null }, null, record, at));
        return record;
      },
      storeDriverRevokeWalk: async (actor, approvalId) => {
        const record = storeDriverRevokeWalkIn(switchSqlOf(this.directory), approvalId);
        this.recordAccess(actor, 'storeDriverRevokeWalk', { tenantId: null }, { approvalId }, record ? 1 : 0);
        return record;
      },
      recordStoreDriverRevokeWalk: async (actor, input) => this.directory.transaction(() =>
        recordStoreDriverRevokeWalkIn(switchSqlOf(this.directory), { ...input, actor, nowMs: Date.parse(this.clock()) }),
      )(),
      revokeStoreDriverRelease: async (actor, input) => {
        const at = this.clock();
        let before: ReturnType<typeof liveStoreDriverApprovalIn> | null = null;
        let record!: ReturnType<typeof revokeStoreDriverReleaseIn>;
        this.directoryWriteAndAudit(() => {
          before = liveStoreDriverApprovalIn(switchSqlOf(this.directory), input.driver, input.sha256) ?? null;
          record = revokeStoreDriverReleaseIn(switchSqlOf(this.directory), { ...input, actor, at, nowMs: Date.parse(at) });
          return true;
        }, () => this.recordAdmin(actor, 'revokeStoreDriverRelease', { tenantId: null }, before, record, at));
        return record;
      },
      storeDriverState: async (actor, driver) => {
        const state = storeDriverStateIn(switchSqlOf(this.directory), driver, Date.parse(this.clock()));
        this.recordAccess(actor, 'storeDriverState', { tenantId: null }, { driver }, state.rollouts.length);
        return state;
      },
      storeDriverDeclarations: async (actor, driver) => {
        const declared = this.directory.transaction(() => driverDeclarationsOf(switchSqlOf(this.directory), driver))();
        this.recordAccess(actor, 'storeDriverDeclarations', { tenantId: null }, { driver }, declared.verticals.length);
        return declared;
      },
      storeDriverRolloutPending: async (actor, input) => {
        const page = this.directory.transaction(() => storeDriverRolloutPendingIn(switchSqlOf(this.directory), input))();
        this.recordAccess(actor, 'storeDriverRolloutPending', { tenantId: null }, { driver: input.driver, sha256: input.sha256, action: input.action }, page.verticals.length);
        return page;
      },
      storeDriverRolloutWalked: async (actor, input) => {
        const walked = this.directory.transaction(() => storeDriverRolloutWalkedIn(switchSqlOf(this.directory), input))();
        this.recordAccess(actor, 'storeDriverRolloutWalked', { tenantId: null }, { driver: input.driver, seq: input.seq }, walked.verticals.length);
        return walked;
      },
      holdStoreDriver: async (_actor, input) =>
        this.directory.transaction(() =>
          holdStoreDriverIn(switchSqlOf(this.directory), { ...input, nowMs: Date.parse(this.clock()) }),
        )(),
      releaseStoreDriverHold: async (_actor, input) => {
        releaseStoreDriverHoldIn(switchSqlOf(this.directory), input);
      },
      beginStoreDriverRollout: async (actor, { registrationDigest, ...input }) => {
        const at: string = this.clock();
        let row!: ReturnType<typeof beginStoreDriverRolloutIn>;
        this.directoryWriteAndAudit(() => {
          row = beginStoreDriverRolloutIn(switchSqlOf(this.directory), { ...input, actor, at, nowMs: Date.parse(at) });
          return true;
        }, () => this.recordAdmin(actor, input.action === 'rollback' ? 'rollBackStoreDriver' : 'rollOutStoreDriver', { tenantId: null }, null, registrationDigest === undefined ? row : { ...row, registrationDigest }, at));
        return row;
      },
      finishStoreDriverRollout: async (actor, { registrationDigest, ...input }) => {
        const at: string = this.clock();
        let row!: ReturnType<typeof finishStoreDriverRolloutIn>;
        this.directoryWriteAndAudit(() => {
          row = finishStoreDriverRolloutIn(switchSqlOf(this.directory), { ...input, at, nowMs: Date.parse(at) });
          return true;
        }, () => this.recordAdmin(actor, row.action === 'rollback' ? 'rollBackStoreDriver' : 'rollOutStoreDriver', { tenantId: null }, null, registrationDigest === undefined ? row : { ...row, registrationDigest }, at));
        return row;
      },
      storeDriverRebuild: async (actor, driver) => {
        const rebuild = storeDriverRebuildIn(switchSqlOf(this.directory), driver);
        this.recordAccess(actor, 'storeDriverRebuild', { tenantId: null }, { driver }, rebuild ? 1 : 0);
        return rebuild;
      },
      claimStoreDriverRebuild: async (_actor, input) => {
        const at: string = this.clock();
        return this.directory.transaction(() =>
          claimStoreDriverRebuildIn(switchSqlOf(this.directory), { ...input, at, nowMs: Date.parse(at) }),
        )();
      },
      advanceStoreDriverRebuild: async (_actor, input) => {
        const at: string = this.clock();
        return this.directory.transaction(() =>
          advanceStoreDriverRebuildIn(switchSqlOf(this.directory), { ...input, at, nowMs: Date.parse(at) }),
        )();
      },
      recordStoreDriverRebuildRun: async (actor, entry) => {
        this.recordAdmin(actor, 'rebuildStoreDriver', { tenantId: null }, null, entry, this.clock());
      },
      recordWireWalk: async (actor, entry) => {
        // K-70: the row and the down channel's own record, in one transaction.
        this.directory.transaction(() => {
          this.recordAdmin(actor, 'walkWireAuth', { tenantId: null }, null, entry, this.clock());
          this.directory.exec(WIRE_DOWN_CHANNEL_CATCH_UP_SQL);
        })();
      },
      wireDownChannel: async (actor) => {
        const record = readWireDownChannel(switchSqlOf(this.directory));
        this.recordAccess(actor, 'wireDownChannel', { tenantId: null }, null, record ? 1 : 0);
        return record;
      },
      recordOutsideConnectorRelease: async (actor, entry) => {
        this.recordAdmin(actor, OUTSIDE_CONNECTOR_RELEASE_ACTIONS[entry.action], { tenantId: null }, null, entry, this.clock());
      },
      outsideConnectorReleases: async (actor, filter) => {
        const records = readOutsideConnectorReleases(switchSqlOf(this.directory), filter);
        this.recordAccess(actor, 'outsideConnectorReleases', { tenantId: null }, filter, records.length);
        return records;
      },
      revokeOutsideConnectorReleaseUnlessSelected: async (actor, entry) => {
        let holders: OutsideReleaseHolders = { connections: [], deliveries: [] };
        this.directoryWriteAndAudit(
          () => {
            const held = outsideReleaseHoldersIn(switchSqlOf(this.directory), entry.provider, entry.digest, OUTSIDE_RELEASE_HOLDERS_MAX, Date.parse(this.clock()));
            holders = { connections: held.connections.map((id) => connectionId.parse(id)), deliveries: held.deliveries };
            return holders.connections.length === 0 && holders.deliveries.length === 0;
          },
          () => this.recordAdmin(actor, OUTSIDE_CONNECTOR_RELEASE_ACTIONS.revoke, { tenantId: null }, null, entry, this.clock()),
        );
        return holders;
      },
      beginOutsideConnectorStart: async (ask) =>
        this.directory.transaction(() =>
          beginOutsideConnectorStartIn(switchSqlOf(this.directory), ask, { nowMs: Date.parse(this.clock()), startId: ulid() }),
        )(),
      endOutsideConnectorStart: async (startId) => {
        endOutsideConnectorStartIn(switchSqlOf(this.directory), startId);
      },
      settleOutsideConnectorDelivery: async (key) => {
        settleOutsideConnectorDeliveryIn(switchSqlOf(this.directory), key);
      },
      outsideConnectorStartsPending: async (provider, digest) =>
        outsideConnectorStartsPendingIn(switchSqlOf(this.directory), provider, digest, Date.parse(this.clock())),
      selectOutsideConnectorRelease: async (actor, selection) => {
        const row = this.connectionRow(selection.connectionId);
        return this.directoryWriteAndAudit(
          () => this.directory
            .prepare('UPDATE _substrat_connections SET release_digest = ? WHERE id = ? AND revoked_at IS NULL AND release_digest IS ?')
            .run(selection.to, selection.connectionId, selection.from).changes > 0,
          () => this.recordAdmin(
            actor,
            'selectOutsideConnectorRelease',
            { tenantId: row.tenant_id as TenantId, vertical: row.vertical },
            { digest: selection.from },
            { id: selection.connectionId, provider: row.provider, digest: selection.to, approvalId: selection.approvalId },
            this.clock(),
          ),
        );
      },
      getScopeRecord: async (actor, tenantId: TenantId, scopeId: ScopeId): Promise<Scope | undefined> => {
        const r = this.directory.prepare('SELECT * FROM scopes WHERE scope_id = ?').get(scopeId) as
          | ScopeRow
          | undefined;
        // Cross-check the pair (K-3): a scope that exists under a DIFFERENT tenant
        // reads as absent, never as itself. Same rule as getScope's stub mint.
        const found = r && r.tenant_id === tenantId;
        this.recordAccess(actor, 'getScopeRecord', { tenantId, scopeId }, null, found ? 1 : 0);
        if (!found) return undefined;
        return mapScope(r);
      },
      listScopeTables: async (actor, tenantId: TenantId, scopeId: ScopeId): Promise<ScopeTable[]> => {
        // K-3: the (tenantId, scopeId) pair is cross-checked before we open anything;
        // a scope under a different tenant is unreachable, never another tenant's DB.
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const tables = scopeTablesOf(db);
        this.recordAccess(actor, 'listScopeTables', { tenantId, scopeId }, null, tables.length);
        return tables;
      },
      readScopeTable: async (
        actor,
        tenantId: TenantId,
        scopeId: ScopeId,
        input: ReadScopeTableInput,
      ): Promise<ScopeTablePage> => {
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const page = scopeTablePageOf(db, input);
        this.recordAccess(actor, 'readScopeTable', { tenantId, scopeId }, { table: input.table, limit: page.limit, offset: page.offset }, page.rows.length);
        return page;
      },
      queryScope: async (
        actor,
        tenantId: TenantId,
        scopeId: ScopeId,
        input: QueryScopeInput,
      ): Promise<ScopeQueryResult> => {
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const { sql, reader, result } = scopeQueryOf(db, input);
        // A statement that reads nothing returns before any row is recorded, as it always has.
        if (!reader) return result;
        // The statement itself is the logged argument — the K-24 access log is the
        // evidence trail for what staff read, and here the read IS the SQL.
        this.recordAccess(actor, 'queryScope', { tenantId, scopeId }, { sql }, result.rows.length);
        return result;
      },
      // -- the denial log (K-35, #867) -------------------------------------
      // Same shape as the introspection reads above: `scopeDbFor` is the K-3
      // cross-check (a pair that does not resolve never opens a database), and every
      // read records to the K-24 access log. What differs is that these two answer a
      // question about the permission model rather than about the data.
      listDenials: async (
        actor,
        tenantId: TenantId,
        scopeId: ScopeId,
        filter?: DenialFilter,
      ): Promise<PermissionDenial[]> => {
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const q = denialListQuery(filter);
        const rows = (db.prepare(q.sql).all(...q.params) as DenialRow[]).map(mapDenialRow);
        this.recordAccess(actor, 'listDenials', { tenantId, scopeId }, filter ?? null, rows.length);
        return rows;
      },
      summarizeDenials: async (
        actor,
        tenantId: TenantId,
        scopeId: ScopeId,
        filter?: DenialFilter,
      ): Promise<DenialSummary> => {
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const b = denialSummaryQuery(filter);
        // Grouped as the filter asked (#1456), and the answer says which way.
        const grouped = mapDenialSummaryBuckets(b.groupBy, db.prepare(b.sql).all(...b.params));
        const t = denialTotalsQuery(filter);
        const totals = db.prepare(t.sql).get(...t.params) as { total: number; actors: number };
        // Unfiltered on purpose — these describe the log, not the query (denial-query.ts).
        const w = db.prepare(DENIAL_WINDOW_QUERY).get() as DenialWindowRow;
        this.recordAccess(
          actor,
          'summarizeDenials',
          { tenantId, scopeId },
          filter ?? null,
          grouped.buckets.length,
        );
        return {
          ...grouped,
          total: Number(totals.total),
          actors: Number(totals.actors),
          windowOldestAt: w.oldest_at ?? null,
          windowNewestAt: w.newest_at ?? null,
          drained: Number(w.drained ?? 0),
        };
      },
      // #1745: the refusal log, read like the denial log above — same K-3 cross-check,
      // same K-24 access row.
      listRefusals: async (
        actor,
        tenantId: TenantId,
        scopeId: ScopeId,
        filter?: RefusalFilter,
      ): Promise<RefusalRecord[]> => {
        const db = this.scopeReadDbFor(tenantId, scopeId);
        const q = refusalListQuery(filter);
        const rows = (db.prepare(q.sql).all(...q.params) as RefusalDbRow[]).map(mapRefusalRow);
        this.recordAccess(actor, 'listRefusals', { tenantId, scopeId }, filter ?? null, rows.length);
        return rows;
      },
      exportScope: async (actor, tenantId: TenantId, scopeId: ScopeId): Promise<ScopeDump> => {
        // K-3: cross-check the pair before opening anything (same as the introspection reads).
        const db = this.scopeReadDbFor(tenantId, scopeId);
        // Every real table, keeping the `_substrat_*` spine but dropping SQLite's own
        // `sqlite_*` internals — those are auto-managed and `CREATE TABLE sqlite_*` is
        // rejected on reload. `sql` is the CREATE statement, replayed to rebuild the schema.
        //
        // The derived search index (#827) is dropped too, and for the same class of
        // reason: its shadow tables cannot be replayed (the DO host rejects the name
        // outright), and it is recomputable — `loadDump` rebuilds it from the content
        // tables it just loaded. A dump carries the rows, never the index over them.
        //
        // The wire nonce store is dropped as well (RFC wire-signing §4): it describes calls this
        // store accepted, not the scope's data, so a load builds it empty.
        const defs = (
          db
            .prepare(
              `SELECT name, sql FROM sqlite_master
                WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND sql IS NOT NULL
                ORDER BY name`,
            )
            .all() as { name: string; sql: string }[]
        ).filter(({ name }) => !isRuntimeTable(name) && !isSearchIndexTable(name) && !isWireNonceTable(name));
        // #2820: each module table's own indexes and triggers ride with it; a spine table has none.
        const objects = dumpObjectsOf(db.prepare(DUMP_OBJECTS_QUERY).all() as DumpObjectRow[]);
        const tables: ScopeDumpTable[] = defs.map(({ name, sql }) => {
          // `.raw(true)` gives positional rows; cells stay as-is (blobs are Buffers, not
          // nulled as in a UI read) so the dump is byte-faithful. The name is from the live
          // schema, never user input, so the quoted identifier is safe.
          // #2350: the orphan sweep's licence is this store's own, so its rows never leave in a dump.
          const stmt = db
            .prepare(name === ATTACHMENT_SWEEP_LICENCE_TABLE ? `SELECT * FROM "${name}" WHERE 0` : `SELECT * FROM "${name}"`)
            .raw(true);
          const rows = stmt.all() as unknown[][];
          const columns = stmt.columns().map((c) => c.name);
          return { name, ddl: sql, columns, rows, ...objects(name) };
        });
        this.recordAccess(actor, 'exportScope', { tenantId, scopeId }, null, tables.length);
        const stores = await this.exportScopeStores(tenantId, scopeId);
        return { tenantId, scopeId, capturedAt: new Date().toISOString(), tables, stores };
      },
      // -- directory disaster recovery (#40) ----------------------------------
      // The self-hosted half of the same story. A self-host has no DO point-in-time
      // recovery to fall back on, so for that deployment shape this pair is not the
      // second line of defence — it is the only one.
      exportDirectory: async (actor): Promise<DirectoryDump> => {
        // The directory database, dumped by exactly the same rules as a scope file
        // above: real tables only, DDL from `sqlite_master`, positional rows with
        // blobs kept as bytes.
        const defs = this.directory
          .prepare(
            `SELECT name, sql FROM sqlite_master
              WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND sql IS NOT NULL
              ORDER BY name`,
          )
          .all() as { name: string; sql: string }[];
        const privateTables = new Set(['private_continuation_keys', 'private_continuation_positions']);
        const carried = defs.filter(({ name }) => !privateTables.has(name) && !isRuntimeTable(name));
        const tables: ScopeDumpTable[] = carried.map(({ name, sql }) => {
          const stmt = this.directory.prepare(`SELECT * FROM "${name}"`).raw(true);
          const rows = stmt.all() as unknown[][];
          const columns = stmt.columns().map((c) => c.name);
          return { name, ddl: sql, columns, rows };
        });
        // No tenant on the entry (K-23): this read's subject is every tenant at once.
        this.recordAccess(actor, 'exportDirectory', {}, null, tables.length);
        return { capturedAt: new Date().toISOString(), tables };
      },
      restoreDirectory: async (actor, dump: DirectoryDump): Promise<void> => {
        this.restoreDirectoryFrom(actor, dump);
      },
      // #3494: one local database and no RPC to cross, so the pages are joined and restored whole,
      // the audit row saying it was paged as the Durable Object host's does.
      restoreDirectoryPaged: async (actor, copy): Promise<void> => {
        const pages: (readonly ScopeDumpTable[])[] = [];
        for await (const page of copy.pages) pages.push(page);
        if (pages.length === 0) throw substratError('validation_failed', `directory copy ${copy.capturedAt} has no pages to restore`);
        this.restoreDirectoryFrom(actor, { capturedAt: copy.capturedAt, tables: mergeDumpPages(pages) },
          { paged: true, stagedPages: pages.length }, { requireEmpty: copy.overwrite !== true });
      },
      activateScope: async (actor, tenantId, scopeId) => {
        // Idempotent on `active`, unaudited because nothing changed. Provisioning is
        // a two-phase creation that the reconciliation sweep re-runs (K-31), so a
        // retry of an already-finished instance must converge rather than throw.
        // Every OTHER state still refuses: reviving a suspended scope through here
        // would route around unsuspend and its audit entry.
        const current = this.directory
          .prepare('SELECT status FROM scopes WHERE scope_id = ? AND tenant_id = ?')
          .get(scopeId, tenantId) as { status: string } | undefined;
        if (current?.status === 'active') return;
        await transitionScope(actor, 'activateScope', tenantId, scopeId, ['provisioning'], 'active');
      },
      suspendScope: async (actor, tenantId, scopeId) =>
        transitionScope(actor, 'suspendScope', tenantId, scopeId, ['active'], 'suspended'),
      unsuspendScope: async (actor, tenantId, scopeId) =>
        transitionScope(actor, 'unsuspendScope', tenantId, scopeId, ['suspended'], 'active'),
      archiveScope: async (actor, tenantId, scopeId) =>
        // Also from `provisioning`: a scope whose provisioning never completed (a failed
        // create) must be abandonable, or its slug is stranded forever (it can't reach a
        // terminal state that frees the name).
        //
        // #2995: lifecycle follows the link. The scope's children are archived with it, in the same
        // directory transaction, each with its own audit row naming the parent; a refused parent
        // archives none of them. A child already archived stays as it is.
        this.directory.transaction(() => {
          for (const child of this.childScopesOf(tenantId, scopeId, ['provisioning', 'active', 'suspended'])) {
            transitionScope(actor, 'archiveScope', tenantId, child, ['provisioning', 'active', 'suspended'], 'archived', { withParent: scopeId });
          }
          transitionScope(actor, 'archiveScope', tenantId, scopeId, ['provisioning', 'active', 'suspended'], 'archived');
        })(),
      unarchiveScope: async (actor, tenantId, scopeId) =>
        transitionScope(actor, 'unarchiveScope', tenantId, scopeId, ['archived'], 'active'),
      reapScope: async (actor, tenantId, scopeId, opts) => {
        // #2995: a child does not outlive its parent, so a parent's reap reaps its children first,
        // each as its own reap with its own audit row. Everything that could refuse is checked over
        // the parent AND its children before anything is wiped: each is archived (an archive of the
        // parent archived them), and none still resolves a hostname. A crash part-way leaves the
        // parent archived over fewer children, and running the reap again finishes it.
        const rec = this.directory.prepare('SELECT tenant_id FROM scopes WHERE scope_id = ?').get(scopeId) as
          | { tenant_id: string }
          | undefined;
        const children = rec?.tenant_id === tenantId ? this.childScopesOf(tenantId, scopeId, ['provisioning', 'active', 'suspended', 'archived']) : [];
        for (const child of children) assertReapable(tenantId, child, opts);
        assertReapable(tenantId, scopeId, opts);
        // A child's audit row names its parent and no backup: the caller's `backupRef` is a copy of the
        // parent, and naming it on a child would say a copy of the child was taken.
        for (const child of children) await reapOne(actor, tenantId, child, { force: opts?.force, withParent: scopeId });
        await reapOne(actor, tenantId, scopeId, opts);
      },
      // -- subject erasure (#37) ----------------------------------------------
      sealSubjectPayloads: async (actor, tenantId, scopeId, items) => {
        // K-3: the (tenant, scope) pair is cross-checked before any key is touched, the
        // same gate every introspection read passes.
        this.assertScope(tenantId, scopeId);
        const sealed = await this.subjectKeysFor(tenantId, scopeId).sealMany(items);
        // The count that matters for an incident is how many payloads left SEALED versus
        // how many were refused — a run that refused everything means a shredded subject's
        // data was about to be copied again.
        this.recordAccess(
          actor,
          'sealSubjectPayloads',
          { tenantId, scopeId },
          { subjects: new Set(items.map((i) => i.subjectId)).size },
          sealed.filter((s) => s !== null).length,
        );
        return sealed;
      },
      openSubjectPayloads: async (actor, tenantId, scopeId, items) => {
        this.assertScope(tenantId, scopeId);
        const opened = await this.subjectKeysFor(tenantId, scopeId).openMany(items);
        this.recordAccess(
          actor,
          'openSubjectPayloads',
          { tenantId, scopeId },
          { subjects: new Set(items.map((i) => i.subjectId)).size },
          opened.filter((o) => o !== null).length,
        );
        return opened;
      },
      // #3464: read-only; the guard's `open` is the box's own, so nothing here can seed the canary.
      secretBoxCanaryPreflight: async (actor) => {
        const report: SecretBoxCanaryPreflightReport = isSecretBoxConfigured(this.secretBox)
          ? { mode: this.secretBoxCanaryMode, keyConfigured: true, ...(await secretBoxCanaryPreflight(this.secretBox, this.secretBoxCanaryRecords())) }
          : { mode: this.secretBoxCanaryMode, keyConfigured: false };
        const receipt = secretBoxCanaryReceipt(report);
        this.recordAccess(actor, 'secretBoxCanaryPreflight', {}, receipt.params, receipt.resultCount);
        return report;
      },
      // `stamp` is the erasure epoch an orchestrated erasure's claim compared (#1722). A direct shred
      // claims nothing and records the epoch it ran under: the backfill orders erasures by them.
      listShreddedSubjects: async (actor, tenantId, scopeId, cursor) => {
        this.assertScope(tenantId, scopeId);
        const rows = this.directory
          .prepare(
            `SELECT subject_id FROM _substrat_subject_keys
              WHERE scope_id = ? AND tenant_id = ? AND shredded_at IS NOT NULL AND subject_id > ?
              ORDER BY subject_id LIMIT 101`,
          )
          .all(scopeId, tenantId, cursor ?? '') as { subject_id: string }[];
        const subjects = rows.slice(0, 100).map((row) => row.subject_id);
        const nextCursor = rows.length > 100 ? (subjects[99] ?? null) : null;
        this.recordAccess(actor, 'listShreddedSubjects', { tenantId, scopeId }, null, subjects.length);
        return { subjects, nextCursor };
      },
      readSubject: async (actor, tenantId, scopeId, subjectId, page) => {
        // Before the database is opened: a reaped scope's file must not be recreated by a read.
        this.assertScopeReachable(tenantId, scopeId);
        const db = this.scopeDbFor(tenantId, scopeId);
        // The declared entities are the scope's own tables, so they have to exist — the same
        // migrations an invoke, or an erasure, applies first.
        const rt = this.runtime(tenantId, scopeId);
        await this.applyPendingMigrations(rt);
        // One read transaction on the scope actor, so the page is consistent and no invoke's open
        // transaction is read half-written.
        const read = await rt.actor.turn(() =>
          db.transaction(() => readSubjectPage({ sql: spineSql(db), plans: this.erasurePlansOf(scopeId), subjectId, ...(page ? { page } : {}) }))(),
        );
        this.recordAccess(
          actor,
          'readSubject',
          { tenantId, scopeId },
          { subjectId },
          read.events.length + read.records.reduce((n, r) => n + r.rows.length, 0),
        );
        return read;
      },
      recordSubjectRead: async (actor, tenantId, scopeId, subjectId, count) => {
        this.assertScope(tenantId, scopeId);
        this.recordAccess(actor, 'readSubject', { tenantId, scopeId }, { subjectId }, count);
      },
      recordSubjectAccess: async (actor, tenantId, scopeId, receipt) => {
        this.assertScope(tenantId, scopeId);
        this.recordAdmin(actor, 'subjectAccess', { tenantId, scopeId }, null, subjectAccessReceipt.parse(receipt));
      },
      shredSubject: async (
        actor,
        tenantId,
        scopeId,
        subjectId,
        fence?: SubjectErasureFence,
        stamp?: ErasureEpochStamp,
        storeErasures?: readonly { binding: string; erased: number }[],
      ): Promise<SubjectShredReceipt> => {
        this.assertScope(tenantId, scopeId);
        const before: ErasureEpochStamp = stamp ?? {
          erasureEpoch: (this.directory.prepare(COPY_BACKFILL_SCOPE_SQL).get(tenantId, scopeId) as CopyBackfillScopeRow | undefined)
            ?.erasure_epoch ?? 0,
          path: 'direct',
        };
        // #2285: a direct shred with a fence claims what it read, as the finalize does; the epoch
        // it records is the one its claim compared.
        if (fence) before.erasureEpoch = fence.epoch;
        // Redact the live spine FIRST. Both halves are idempotent and a crash between them
        // converges on retry, so the order is decided by which half-done state harms the
        // person: dying after this leaves ciphertext in a backup that no key opens; dying
        // after destroying the key first would leave their PII in the operational database
        // while the audit log says they were erased.
        //
        // The payload goes, the envelope stays — id, type, entity, occurredAt and the
        // (pseudonymous) subject id. That is §5.3's line held exactly: "pseudonymous keys
        // and transaction facts remain". A consumer's timeline still shows that something
        // happened, to what, and when; it no longer shows who or what was said.
        const db = this.scopeDbFor(tenantId, scopeId);
        // #2068: the module half reaches the scope's own tables, so they have to exist — the
        // same migrations an invoke would apply first.
        const rt = this.runtime(tenantId, scopeId);
        await this.applyPendingMigrations(rt);
        // One instant for the whole erasure, read before the first write: the intent
        // tombstones below and the key's own tombstone should not disagree about when a
        // person was erased.
        const at = new Date().toISOString();
        // Both scope-side redactions in ONE turn on the scope actor (#1678): issued while an
        // invoke held its transaction open, they joined it, and its rollback put the
        // person's PII back after this verb had destroyed the key and receipted the erasure.
        //
        // And in ONE transaction (#2068): a module's `onSubjectErased` hook that throws rolls
        // the whole scope side back, the spine redaction with it, and the erasure throws
        // before the key below is touched — nothing receipts an erasure that did not happen.
        const scopeSql = redactionSqlOf(db);
        const { redacted, intentsRedacted, jobRunsRedacted, text, vertical } = await rt.actor.turn(() => db.transaction(() => ({
          // The module half first (#2068): the declared entities, then each hook, with the
          // search indexes over them under FTS5 secure-delete. The spine half follows in the same
          // transaction, so the order between them decides nothing but the reading order.
          // #2993 part 3: the modules this scope's type runs — another type's tables are not here.
          vertical: eraseSubjectFromModules({
            sql: spineSql(db),
            plans: this.erasurePlansOf(scopeId),
            searchPlans: this.derivedPlans(scopeId).search.values(),
            statefulTables: statefulTablesOf(this.derivedPlans(scopeId).state),
            subjectId,
            at,
            migrationSqlOf: (moduleId, version) =>
              this.modules.get(moduleId)?.migrations.find((m) => m.version === version)?.sql,
          }),
          redacted: db
            .prepare(
              `UPDATE _substrat_outbox SET payload = NULL
                WHERE subject_id = ? AND pii_class != 'none' AND payload IS NOT NULL`,
            )
            .run(subjectId),
          // The spine's OTHER copy of an event (#1600). A CP-less host routes a connector
          // delivery it cannot run into `_substrat_platform_requests` with the whole event
          // embedded, and nothing ever deletes those rows — so the same line has to be held
          // here, or the redaction above only moves the name one table across. Same
          // idempotence as the outbox half: a re-run finds the tombstones and changes
          // nothing.
          intentsRedacted: this.redactSubjectIntents(db, subjectId, at),
          // A failed delivery's error text about one of those events (#1632) — keyed by
          // event id, so the outbox predicate names it. Not a copy; not counted.
          deliveries: db
            .prepare(DELIVERY_ERROR_REDACTION_SQL)
            .run(REDACTED_DELIVERY_NOTE, REDACTED_DELIVERY_NOTE, subjectId),
          // The job-run tables (#1632): a run, its cursor or a step's memo can hold a copy
          // of the same event. The kernel's walk, so the DO runs the identical SQL.
          jobRunsRedacted: redactSubjectJobRuns(scopeSql, subjectId, at),
          // D-85: a container pass working on a run that walk settled ends with it. While pass records
          // are on, its record closes as lost at its last stamp and is announced (`job.pass-ended`).
          passesLost: ((stamp) =>
            stamp
              ? loseSettledJobPasses(
                  {
                    all: (q, params) => db.prepare(q).all(...params) as Record<string, unknown>[],
                    run: (q, params) => db.prepare(q).run(...params).changes,
                  },
                  stamp,
                )
              : 0)(this.passEndedStamp(rt, at)),
          // The free-text copies (#1632), and the tombstoned intents the directory half
          // follows. Last, so those ids include every intent tombstoned above.
          text: redactSubjectScopeText(scopeSql, subjectId, at),
        }))());
        const { idempotencyResults, intentIds } = text;
        // The directory's failure text (#1632) — a drain failure quoting one of those
        // intents, an issue's exemplar, a sweep record's error. Before the key, for the
        // ordering reason above.
        redactSubjectDirectoryText(redactionSqlOf(this.directory), { tenantId, scopeId, subjectId, intentIds });
        // #3484: the delivery broker's copies, after the spine (the scope's actor serializes this
        // erasure's turn with its handoffs, so every later handoff reads the outbox redacted) and
        // before the key. A broker that throws refuses the erasure here, with the key untouched.
        if (this.deliveryBroker) {
          // #3639: the broker of the scope's environment, where its handoffs went.
          await this.brokerOfScope(tenantId, scopeId).eraseSubject({ tenantId, scopeId, subjectId, at });
        }
        // Scope stores after the scope-side redaction and before the key (#2068). A store
        // that errors throws here, so the key below is untouched and a retry converges.
        // An orchestrated caller passes the serving script's result and this host does
        // not erase again.
        const erasures = storeErasures ?? (await this.eraseScopeStores(tenantId, scopeId, subjectId));
        if (fence) this.claimSubjectErasure(tenantId, scopeId, fence);
        const { existed } = await this.subjectKeysFor(tenantId, scopeId).destroy(subjectId, at);
        const receipt = subjectShredReceipt.parse({
          subjectId,
          eventsRedacted: redacted.changes,
          intentsRedacted,
          jobRunsRedacted,
          ...vertical,
          storeErasures: erasures,
          keyDestroyed: existed,
          tombstoned: true,
        });
        // BOTH logs, which is unusual and deliberate: the admin log because this is a
        // mutation, the access log because it destroys evidence. An erasure is the one
        // action where "who asked for this to disappear" is itself the record.
        this.recordAdmin(actor, 'shredSubject', { tenantId, scopeId }, before, receipt);
        // BOTH counts: the access log's number is "how much evidence this destroyed", and
        // an intent payload is a whole event's worth of it.
        this.recordAccess(
          actor,
          'shredSubject',
          { tenantId, scopeId },
          { subjectId },
          redacted.changes + intentsRedacted + jobRunsRedacted + idempotencyResults + moduleRowsErased(vertical),
        );
        return receipt;
      },
      scopeErasureEpoch: async (_actor, tenantId, scopeId) => {
        // NULL on every row from before the column (#1722): the same 0 every CAS compares against.
        const row = this.directory.prepare('SELECT COALESCE(erasure_epoch, 0) AS erasure_epoch FROM scopes WHERE tenant_id = ? AND scope_id = ?')
          .get(tenantId, scopeId) as { erasure_epoch: number } | undefined;
        if (!row) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        return row.erasure_epoch;
      },
      holdDependentErasures: async (_actor, tenantId, subjectId, dependents) => {
        const now = new Date().toISOString();
        this.directory.transaction(() => {
          for (const d of dependents) this.directory.prepare(DEPENDENT_ERASURE_HOLD_SQL).run(tenantId, subjectId, d.scopeId, d.vertical, now, now);
        })();
      },
      recordDependentErasures: async (actor, tenantId, subjectId, outcomes) => {
        if (outcomes.length === 0) return;
        const now = new Date().toISOString();
        this.directory.transaction(() => {
          for (const o of outcomes) {
            if (o.outcome === 'erased') {
              this.directory.prepare(DEPENDENT_ERASURE_SETTLE_SQL).run(tenantId, subjectId, o.scopeId);
            } else {
              this.directory
                .prepare(DEPENDENT_ERASURE_OWE_SQL)
                .run(tenantId, subjectId, o.scopeId, o.vertical, o.attempts, nextDependentErasureAt(now, o.attempts), o.error, now);
            }
          }
          this.recordAdmin(actor, 'eraseAtDependents', { tenantId }, null, { subjectId, dependents: outcomes }, now);
        })();
      },
      dueDependentErasures: async (actor, now, limit) => {
        const rows = this.directory.prepare(DEPENDENT_ERASURE_DUE_SQL).all(now, limit) as {
          tenant_id: string; subject_id: string; scope_id: string; vertical: string; attempts: number;
        }[];
        this.recordAccess(actor, 'dueDependentErasures', { tenantId: null }, { now, limit }, rows.length);
        return rows.map((r) => ({
          tenantId: r.tenant_id as TenantId, subjectId: r.subject_id, scopeId: r.scope_id as ScopeId, vertical: r.vertical, attempts: r.attempts,
        }));
      },
      finalizeSubjectShred: async (actor, tenantId, scopeId, subjectId, redactions, expected, storeErasures) => {
        if (redactions.length === 0) throw substratError('conflict', 'subject erasure has no confirmed scope redaction');
        this.claimSubjectErasure(tenantId, scopeId, expected);
        // The pure adapter has one co-located scope store. Its existing atomic shred is
        // the final local redaction and key destruction, after remote copies confirmed.
        const shred = this.admin.shredSubject as (
          ...args: [
            actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, subjectId: string,
            fence: SubjectErasureFence | undefined,
            stamp: ErasureEpochStamp,
            storeErasures: readonly { binding: string; erased: number }[] | undefined,
          ]
        ) => Promise<SubjectShredReceipt>;
        return shred(
          actor,
          tenantId,
          scopeId,
          subjectId,
          undefined,
          { erasureEpoch: expected.epoch, path: 'orchestrated' },
          storeErasures,
        );
      },

      // -- impersonation (K-42, #868) ----------------------------------------

      beginImpersonation: async (
        actor: PlatformActorId,
        input: BeginImpersonationInput,
      ): Promise<ImpersonationSession> => {
        // Fail closed on the scope before minting anything, exactly as the
        // principal door does: a session naming a scope that is not there is a
        // credential for nothing, and issuing one anyway means the admin log
        // records an access that could never have happened.
        this.assertScope(input.tenantId, input.scopeId);
        const session = newImpersonationSession(ulid(), actor, input, this.clock());
        this.directoryWriteAndAudit(() => this.directory
          .prepare(
            `INSERT INTO _substrat_impersonations
               (${IMPERSONATION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(...impersonationRowValues(session)).changes > 0,
        // BEFORE the session is returned, so the log entry precedes every row it
        // will ever touch. The reason rides in `after` — it is the field a review
        // reads first, and a log saying a session opened but not why is half a
        // record.
        () => this.recordAdmin(
          actor,
          'beginImpersonation',
          { tenantId: session.tenantId, scopeId: session.scopeId },
          null,
          session,
        ));
        return session;
      },

      endImpersonation: async (
        actor: PlatformActorId,
        id: ImpersonationSessionId,
        of?: { tenantId: TenantId },
      ): Promise<ImpersonationSession> => {
        const before = this.readImpersonation(id);
        // K-68: a session of another tenant than the one named is unknown, as on the hosted directory.
        if (of && before.tenantId !== of.tenantId) throw new ImpersonationRefused(`unknown impersonation session: ${id}`);
        // Idempotent: "stop that session" must not fail because somebody else
        // already stopped it, and it must not move the moment it stopped.
        if (before.endedAt !== null) return before;
        let after!: ImpersonationSession;
        this.directoryWriteAndAudit(() => {
          const changed = this.directory
            .prepare('UPDATE _substrat_impersonations SET ended_at = ? WHERE id = ?')
            .run(this.clock(), id).changes > 0;
          after = this.readImpersonation(id);
          return changed;
        }, () => this.recordAdmin(
          actor,
          'endImpersonation',
          { tenantId: after.tenantId, scopeId: after.scopeId },
          before,
          after,
        ));
        return after;
      },

      listImpersonations: async (
        actor: PlatformActorId,
        filter?: ImpersonationFilter,
      ): Promise<ImpersonationSession[]> => {
        const q = impersonationListQuery(filter, this.clock());
        const rows = this.directory.prepare(q.sql).all(...q.params) as ImpersonationRow[];
        const sessions = rows.map(mapImpersonationRow);
        // A staff READ, logged like every other one (K-24) — including the
        // `result_count`, which is what separates "checked one session" from
        // "enumerated every support session on the platform".
        this.recordAccess(
          actor,
          'listImpersonations',
          { tenantId: (filter?.tenantId ?? null) as TenantId | null },
          filter ?? null,
          sessions.length,
        );
        return sessions;
      },
      reapTenant: async (actor, tenantId, opts) => {
        // The terminal tenant reap (§4.8), the tenant analogue of reapScope. The
        // caller (the reap route / grace-window sweep) has already reaped every scope's
        // storage above the kernel; this clears the tenant's directory-side PII/config
        // and flips the row to a `reaped` tombstone. Only a `deleting` tenant may be
        // reaped — an illegal source fails closed, like reapScope's archived-only gate. #2528: that
        // gate and the row's `before` are read in the transaction that reaps.
        let before: Tenant | undefined;
        // Clear the tenant's directory-side rows. Idempotent (set-to-empty), so a crash
        // mid-reap converges on retry. KEPT as the tombstone: the `tenants` row itself
        // and `_substrat_admin_log` (the compliance witness — never swept). Scope rows
        // were already reaped individually and stay as their own tombstones.
        const tables = [
          '_substrat_identities', // PII: external subjects/emails bound to principals
          '_substrat_identity_pools', // the tenant's IdP topology declarations
          '_substrat_tenant_tuples', // membership + tenant-level grants
          '_substrat_roles', // operator-defined roles
          '_substrat_entitlements', // per-tenant SKU flags
          'orgs', // K-22 org records
          '_substrat_system_switches', // #1674: the schedule switch's record, per scope
          '_substrat_membership_fences', // #1184: the latest removal, per principal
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
        ];
        this.directoryWriteAndAudit(() => {
          before = readTenant(tenantId);
          if (!before) throw substratError('not_found', `unknown tenant: ${tenantId}`);
          if (before.status !== 'deleting') {
            throw substratError('conflict',
              `tenant ${tenantId} is ${before.status}, not deleting — only a deleting tenant may be reaped`,
            );
          }
          if (opts?.deletingBy !== undefined && (before.deletingAt === null || before.deletingAt > opts.deletingBy)) {
            throw substratError('conflict', `tenant ${tenantId} has not passed its delete grace`);
          }
          for (const table of tables) {
            this.directory.prepare(`DELETE FROM ${table} WHERE tenant_id = ?`).run(tenantId);
          }
          return this.directory
            .prepare(`UPDATE tenants SET status = 'reaped', deleting_at = NULL WHERE tenant_id = ?`)
            .run(tenantId).changes > 0;
        }, () => this.recordAdmin(
          actor,
          'reapTenant',
          { tenantId },
          { status: before!.status },
          { status: 'reaped' },
        ));
        // Evict the in-memory role cache for this tenant (the one directory table
        // mirrored in memory) so a reaped role never resolves after the DELETE.
        for (const cacheKey of [...this.roles.keys()]) {
          if (cacheKey.startsWith(`${tenantId}/`)) this.roles.delete(cacheKey);
        }
      },
      grantEntitlement: async (
        actor: PlatformActorId,
        tenantId: TenantId,
        entitlementKey: string,
        plan?: EntitlementGrantInput,
      ) => {
        const input = entitlementGrantInput.parse(plan ?? {});
        type Held = { expires_at: string | null; quota: number | null; plan: string | null };
        // #2526: the held grant (its `before`, and the no-op judgement), the write and the admin
        // row are one directory unit.
        let existing: Held | undefined;
        let next = { expiresAt: null as string | null, quota: null as number | null, plan: null as string | null };
        this.directoryWriteAndAudit(() => {
          existing = this.directory
            .prepare(
              'SELECT expires_at, quota, plan FROM _substrat_entitlements WHERE tenant_id = ? AND entitlement_key = ?',
            )
            .get(tenantId, entitlementKey) as Held | undefined;
          // PATCH semantics (entitlementGrantInput): omitted preserves, null clears —
          // a bare re-grant on an idempotent provisioning path must not erase a
          // trial's expiry and quietly turn it perpetual.
          next = {
            expiresAt: input.expiresAt !== undefined ? input.expiresAt : (existing?.expires_at ?? null),
            quota: input.quota !== undefined ? input.quota : (existing?.quota ?? null),
            plan: input.plan !== undefined ? input.plan : (existing?.plan ?? null),
          };
          // Idempotent: a grant that changes nothing is not audited.
          if (
            existing &&
            existing.expires_at === next.expiresAt &&
            existing.quota === next.quota &&
            existing.plan === next.plan
          ) {
            return false;
          }
          const now = new Date().toISOString();
          // granted_at/granted_by restamp on every effective change: a renewal is a
          // new grant act, and the full history is the admin log.
          this.directory
            .prepare(
              `INSERT INTO _substrat_entitlements
                 (tenant_id, entitlement_key, expires_at, quota, plan, granted_at, granted_by)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (tenant_id, entitlement_key) DO UPDATE SET
                 expires_at = excluded.expires_at,
                 quota = excluded.quota,
                 plan = excluded.plan,
                 granted_at = excluded.granted_at,
                 granted_by = excluded.granted_by`,
            )
            .run(tenantId, entitlementKey, next.expiresAt, next.quota, next.plan, now, actor);
          return true;
        }, () => this.recordAdmin(
          actor,
          'grantEntitlement',
          { tenantId },
          existing
            ? { entitlementKey, expiresAt: existing.expires_at, quota: existing.quota, plan: existing.plan }
            : null,
          { entitlementKey, ...next },
        ));
      },
      revokeEntitlement: async (actor: PlatformActorId, tenantId: TenantId, entitlementKey: string) => {
        // #2526: one statement removes the grant and answers what it held, which is the admin
        // row's `before`; the row commits with it.
        let removed: { expires_at: string | null; quota: number | null; plan: string | null } | undefined;
        this.directoryWriteAndAudit(() => {
          removed = this.directory
            .prepare(`DELETE FROM _substrat_entitlements WHERE tenant_id = ? AND entitlement_key = ?
              RETURNING expires_at, quota, plan`)
            .get(tenantId, entitlementKey) as typeof removed;
          return removed !== undefined; // nothing held, nothing changed
        }, () => this.recordAdmin(
          actor,
          'revokeEntitlement',
          { tenantId },
          { entitlementKey, expiresAt: removed!.expires_at, quota: removed!.quota, plan: removed!.plan },
          null,
        ));
      },
      listEntitlements: async (actor, tenantId: TenantId): Promise<EntitlementGrant[]> => {
        const grants = (
          this.directory
            .prepare(
              `SELECT entitlement_key, expires_at, quota, plan, granted_at, granted_by
               FROM _substrat_entitlements WHERE tenant_id = ? ORDER BY entitlement_key`,
            )
            .all(tenantId) as {
            entitlement_key: string;
            expires_at: string | null;
            quota: number | null;
            plan: string | null;
            granted_at: string | null;
            granted_by: string | null;
          }[]
        ).map((r) =>
          entitlementGrant.parse({
            entitlementKey: r.entitlement_key,
            expiresAt: r.expires_at,
            quota: r.quota,
            plan: r.plan,
            grantedAt: r.granted_at,
            grantedBy: r.granted_by,
          }),
        );
        this.recordAccess(actor, 'listEntitlements', { tenantId }, null, grants.length);
        return grants;
      },
      readMeters: async (actor, filter?: { tenantId?: TenantId }): Promise<MeterReading> => {
        // Three narrow reads, one fold (`foldMeterReading`) — the billable rule is the
        // kernel's, not this adapter's, so the Cloudflare directory cannot drift into
        // quoting a different number for the same fleet.
        const only = filter?.tenantId;
        const where = only ? ' WHERE tenant_id = ?' : '';
        const args = only ? [only] : [];
        const reading = foldMeterReading({
          readAt: instant.parse(new Date().toISOString()),
          tenants: (
            this.directory.prepare(`SELECT tenant_id, slug, status FROM tenants${where}`).all(...args) as {
              tenant_id: string;
              slug: string;
              status: string;
            }[]
          ).map((r) => ({ tenantId: r.tenant_id as TenantId, slug: r.slug, status: r.status as TenantStatus })),
          scopes: (
            this.directory.prepare(`SELECT tenant_id, status, archived_from_status FROM scopes${where}`).all(...args) as {
              tenant_id: string;
              status: string;
              archived_from_status: string | null;
            }[]
          ).map((r) => ({
            tenantId: r.tenant_id as TenantId,
            status: r.status as ScopeStatus,
            archivedFromStatus: r.archived_from_status as ScopeStatus | null,
          })),
          entitlements: (
            this.directory
              .prepare(`SELECT tenant_id, entitlement_key, plan, expires_at FROM _substrat_entitlements${where}`)
              .all(...args) as {
              tenant_id: string;
              entitlement_key: string;
              plan: string | null;
              expires_at: string | null;
            }[]
          ).map((r) => ({
            tenantId: r.tenant_id as TenantId,
            entitlementKey: r.entitlement_key,
            plan: r.plan,
            expiresAt: r.expires_at,
          })),
          // #1524: the stored gauge's latest sample per non-reaped scope. A directory read only.
          storage: listScopeStorageRows(redactionSqlOf(this.directory), { tenantId: only, latest: true }),
          storageAttempts: listScopeStorageAttemptRows(redactionSqlOf(this.directory), only),
          storeStorage: listScopeStoreStorageRows(redactionSqlOf(this.directory), only),
          attachmentStorage: listScopeAttachmentStorageRows(redactionSqlOf(this.directory), only),
        });
        // The count that matters for K-24 is how many TENANTS this reading covered —
        // "read the meter for one tenant" and "metered the whole fleet" are different
        // acts, and the totals alone would not tell them apart.
        this.recordAccess(actor, 'readMeters', { tenantId: only ?? null }, filter ?? null, reading.perTenant.length);
        return meterReading.parse(reading);
      },
      readTenantStorageGauge: async (actor, tenantId, limit) => {
        const result = readBoundedTenantStorageGauge(redactionSqlOf(this.directory), tenantId, limit);
        this.recordAccess(actor, 'readTenantStorageGauge', { tenantId }, { limit }, result.gauge.sampled);
        return result;
      },
      registerIdentityPool: async (actor: PlatformActorId, input: IdentityPool) => {
        const parsed = identityPool.parse(input);
        this.directoryWriteAndAudit(() => {
          const existing = readPool(parsed.provider);
          if (existing) {
            // Idempotent on an identical registration. A conflicting one is refused.
            if (existing.topology === parsed.topology && existing.tenantId === parsed.tenantId) {
              return false;
            }
            throw substratError('conflict',
              `identity pool '${parsed.provider}' is already registered as ${existing.topology}` +
                `${existing.tenantId ? ` for tenant ${existing.tenantId}` : ''}`,
            );
          }
          return this.directory
            .prepare(
              'INSERT INTO _substrat_identity_pools (provider, topology, tenant_id, created_at) VALUES (?, ?, ?, ?)',
            )
            .run(parsed.provider, parsed.topology, parsed.tenantId, new Date().toISOString()).changes > 0;
        }, () => this.recordAdmin(
          actor,
          'registerIdentityPool',
          // Null for a central pool: it belongs to no single tenant, which is what
          // made the admin log's tenantId nullable.
          { tenantId: parsed.tenantId },
          null,
          parsed,
        ));
      },
      getIdentityPool: async (actor, provider: string) => {
        const pool = readPool(provider);
        this.recordAccess(actor, 'getIdentityPool', {}, { provider }, pool ? 1 : 0);
        return pool;
      },
      listIdentityTenants: async (actor, provider: string, externalId: string) => {
        const pool = readPool(provider);
        if (!pool) throw substratError('not_found', `identity pool '${provider}' is not registered`);
        if (pool.topology !== 'central') {
          throw substratError('forbidden',
            `identity pool '${provider}' is tenant-bound — enumerating tenants is only ` +
              `meaningful on a central pool, where the same externalId is the same person`,
          );
        }
        const tenants = (
          this.directory
            .prepare(
              'SELECT tenant_id FROM _substrat_identities WHERE provider = ? AND external_id = ? ORDER BY tenant_id',
            )
            .all(provider, externalId) as { tenant_id: string }[]
        ).map((r) => r.tenant_id as TenantId);
        // Which tenants a given login touches — a cross-tenant question, and one
        // worth being able to ask who asked.
        this.recordAccess(actor, 'listIdentityTenants', {}, { provider }, tenants.length);
        return tenants;
      },
      listIdentityMemberships: async (
        actor,
        provider: string,
        externalId: string,
      ): Promise<IdentityMembership[]> => {
        const pool = readPool(provider);
        if (!pool) throw substratError('not_found', `identity pool '${provider}' is not registered`);
        if (pool.topology !== 'central') {
          throw substratError('forbidden',
            `identity pool '${provider}' is tenant-bound — enumerating tenants is only ` +
              `meaningful on a central pool, where the same externalId is the same person`,
          );
        }
        const rows = this.directory
          .prepare(
            `SELECT i.tenant_id, i.principal_id, s.scope_id, s.vertical, s.status AS scope_status
               FROM _substrat_identities i
               LEFT JOIN scopes s ON s.scope_id = i.scope_id AND s.tenant_id = i.tenant_id
              WHERE i.provider = ? AND i.external_id = ?
              ORDER BY i.tenant_id`,
          )
          .all(provider, externalId) as {
          tenant_id: string;
          principal_id: string;
          scope_id: string | null;
          vertical: string | null;
          scope_status: string | null;
        }[];
        const memberships = rows.flatMap((r) => {
          // A link whose tenant row is gone names nothing a caller could land in.
          const tenant = readTenant(r.tenant_id as TenantId);
          if (!tenant) return [];
          return [
            identityMembership.parse({
              tenant,
              principal: r.principal_id,
              scope:
                r.scope_id === null
                  ? null
                  : { id: r.scope_id, vertical: r.vertical, status: r.scope_status ?? 'active' },
            }),
          ];
        });
        // One row for the whole answer — the read this replaces logged one per tenant.
        this.recordAccess(actor, 'listIdentityMemberships', {}, { provider }, memberships.length);
        return memberships;
      },
      listIdentityLinks: async (actor, tid: TenantId) => {
        // The projection read (#406): what the platform gathers to deliver a tenant's
        // links with provisioning/reconcile — the same trust line entitlements ride
        // (#310). The pure adapter has no projection layer (single process — the
        // directory IS local), so this is a plain directory read, access-logged.
        const links = (
          this.directory
            .prepare(
              'SELECT provider, external_id, principal_id, scope_id FROM _substrat_identities WHERE tenant_id = ?',
            )
            .all(tid) as { provider: string; external_id: string; principal_id: string; scope_id: string | null }[]
        ).map((r) =>
          identityLink.parse({
            provider: r.provider,
            externalId: r.external_id,
            principal: r.principal_id,
            tenantId: tid,
            scopeId: r.scope_id ?? undefined,
          }),
        );
        this.recordAccess(actor, 'listIdentityLinks', { tenantId: tid }, null, links.length);
        return links;
      },
      // -- the integrations hub (#101) ---------------------------------------

      createConnection: async (actor: PlatformActorId, raw: CreateConnectionInput) => {
        const input = createConnectionInput.parse(raw);
        const sealed = await this.secretBox.seal(JSON.stringify(input.secret));
        const now = new Date().toISOString();
        this.directoryWriteAndAudit(() => {
          try {
          this.directory
            .prepare(
              `INSERT INTO _substrat_connections
                 (id, tenant_id, vertical, provider, label, status, external_account_ref,
                  scopes, expires_at, last_ok_at, last_error, last_error_at,
                  created_by, created_at, revoked_at, owner_scope_id)
               VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL, NULL, ?, ?, NULL, ?)`,
            )
            .run(
              input.id,
              input.tenantId,
              input.vertical,
              input.provider,
              input.label,
              input.externalAccountRef ?? null,
              JSON.stringify(input.scopes),
              input.expiresAt ?? null,
              // The authorizing principal when supplied (a self-serve connect), else the
              // effecting platform actor. See connections.md §3.5.1 / createConnectionInput.
              input.createdBy ?? actor,
              now,
              input.ownerScopeId ?? null,
            );
          } catch (err) {
          if (/UNIQUE constraint failed/i.test((err as Error).message)) {
            const account = input.externalAccountRef
              ? ` under account '${input.externalAccountRef}'`
              : '';
            const owner = input.ownerScopeId ? ` owned by scope ${input.ownerScopeId}` : '';
            throw new Error(
              `tenant ${input.tenantId} already has a live '${input.provider}' connection ` +
                `for app '${input.vertical}'${account}${owner} — revoke it before connecting another`,
            );
          }
          throw err;
          }
          this.directory
          .prepare(
            `INSERT INTO _substrat_connection_secrets (connection_id, key_id, ciphertext, updated_at)
             VALUES (?, ?, ?, ?)`,
          )
            .run(input.id, sealed.keyId, sealed.ciphertext, now);
          return true;
        }, () => {
        // METADATA ONLY. `_substrat_admin_log` is append-only, so a credential
        // written here could never be removed — the redaction is the point, and
        // it is structural rather than a rule someone has to remember.
        this.recordAdmin(
          actor,
          'createConnection',
          { tenantId: input.tenantId, vertical: input.vertical },
          null,
          {
            id: input.id,
            provider: input.provider,
            label: input.label,
            scopes: input.scopes,
            externalAccountRef: input.externalAccountRef ?? null,
            createdBy: input.createdBy ?? actor,
            ...(input.ownerScopeId ? { ownerScopeId: input.ownerScopeId } : {}),
          },
        );
        });
      },

      connectionSealingKey: (id: ConnectionId) => this.ensureSealingKey(id),

      connectionSealingKeys: async (tenantId: TenantId, vertical: string, scopeId?: ScopeId) => {
        // LIVE connections only. A revoked connection's key is kept (its pending
        // ciphertext must still open) but stops being projected, so a scope can no
        // longer seal to a credential that has been withdrawn. Tenant-owned only (#2732): a
        // scope's own connection is not projected into every scope of the vertical.
        const rows = this.directory
          .prepare(
            `SELECT id FROM _substrat_connections
             WHERE tenant_id = ? AND vertical = ? AND revoked_at IS NULL AND owner_scope_id IS NULL`,
          )
          .all(tenantId, vertical) as { id: string }[];
        const out: ProjectedConnectionKey[] = [];
        for (const r of rows) out.push(await this.ensureSealingKey(r.id));
        // #3530 step 6: the scope of an environment given connections of its own seals to its own.
        if (!scopeId) return out;
        return sealingKeysForReach(connectionReachIn(switchSqlOf(this.directory), tenantId, scopeId), out, await this.ownSealingKeys(tenantId, vertical, scopeId));
      },

      connectionTenant: async (by: ConnectionNamedBy) => {
        const row = (
          'connectionId' in by
            ? this.directory.prepare('SELECT tenant_id FROM _substrat_connections WHERE id = ?').get(by.connectionId)
            : this.directory.prepare('SELECT tenant_id FROM _substrat_connections WHERE provider = ? AND external_account_ref = ? LIMIT 1').get(MAIL_IN_PROVIDER, by.mailAddress)
        ) as { tenant_id: TenantId } | undefined;
        return row?.tenant_id ?? null;
      },

      listConnections: async (actor: PlatformActorId, filter?: ConnectionFilter) => {
        const f = filter ?? {};
        const where: string[] = [];
        const params: SqlValue[] = [];
        if (f.tenantId) (where.push('tenant_id = ?'), params.push(f.tenantId));
        if (f.vertical) (where.push('vertical = ?'), params.push(f.vertical));
        if (f.provider) (where.push('provider = ?'), params.push(f.provider));
        if (f.externalAccountRef) (where.push('external_account_ref = ?'), params.push(f.externalAccountRef));
        if (f.ownerScopeId === null) where.push('owner_scope_id IS NULL');
        else if (f.ownerScopeId) (where.push('owner_scope_id = ?'), params.push(f.ownerScopeId));
        if (!f.includeRevoked) where.push('revoked_at IS NULL');
        const rows = this.directory
          .prepare(
            `SELECT * FROM _substrat_connections
             ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
             ORDER BY tenant_id, vertical, provider`,
          )
          .all(...params) as ConnectionRow[];
        this.recordAccess(actor, 'listConnections', {}, f, rows.length);
        return rows.map(toConnection);
      },

      listConnectionGrants: async (actor: PlatformActorId, tenantId: TenantId) => {
        // #592: live rows only — the gather source for provision/reconcile delivery,
        // and the readable "what may this connection invoke". A revoked connection's
        // grants are tombstoned by the revoke cascade and absent by construction.
        const rows = this.directory
          .prepare(
            `SELECT * FROM _substrat_connection_grants
             WHERE tenant_id = ? AND revoked_at IS NULL
             ORDER BY connection_id, permission`,
          )
          .all(tenantId) as {
          connection_id: string;
          tenant_id: string;
          vertical: string;
          permission: string;
          scope_id: string | null;
          expires_at: string | null;
          granted_by: string;
          granted_at: string;
          revoked_at: string | null;
        }[];
        this.recordAccess(actor, 'listConnectionGrants', { tenantId }, null, rows.length);
        return rows.map((r) =>
          connectionGrantRecord.parse({
            connectionId: r.connection_id,
            tenantId: r.tenant_id,
            vertical: r.vertical,
            permission: r.permission,
            scopeId: r.scope_id,
            expiresAt: r.expires_at,
            grantedBy: r.granted_by,
            grantedAt: r.granted_at,
            revokedAt: r.revoked_at,
          }),
        );
      },

      updateConnectionSecret: async (
        actor: PlatformActorId,
        id: ConnectionId,
        secret: ConnectionSecret,
        expiresAt?: string | null,
        opts?: { rotatedBy?: string },
      ) => {
        const row = this.connectionRow(id);
        const sealed = await this.secretBox.seal(JSON.stringify(connectionSecret.parse(secret)));
        const now = new Date().toISOString();
        this.directoryWriteAndAudit(() => {
          this.directory
          .prepare(
            `UPDATE _substrat_connection_secrets
             SET key_id = ?, ciphertext = ?, updated_at = ? WHERE connection_id = ?`,
          )
          .run(sealed.keyId, sealed.ciphertext, now, id);
        // A refresh revives a connection that had lapsed or errored.
          this.directory
          .prepare(
            `UPDATE _substrat_connections
             SET status = 'active', expires_at = ?, last_error = NULL, last_error_at = NULL
             WHERE id = ?`,
          )
            .run(expiresAt === undefined ? row.expires_at : expiresAt, id);
          return true;
        }, () => {
        // The event, never the token. "Rotated at T" is the auditable fact — plus WHO
        // authorized it when the rotation was a tenant admin's act (§3.5.1's attribution,
        // rotate-side): the principal, never laundered into the actor column.
        this.recordAdmin(
          actor,
          'updateConnectionSecret',
          { tenantId: row.tenant_id as TenantId, vertical: row.vertical },
          null,
          {
            id,
            provider: row.provider,
            rotatedAt: now,
            expiresAt: expiresAt === undefined ? row.expires_at : expiresAt,
            ...(opts?.rotatedBy ? { rotatedBy: opts.rotatedBy } : {}),
          },
        );
        });
      },

      revokeConnection: async (actor: PlatformActorId, id: ConnectionId) => {
        const row = this.connectionRow(id);
        if (row.revoked_at) return; // idempotent, and a no-op is not audited
        const now = new Date().toISOString();
        this.directoryWriteAndAudit(() => {
          this.directory
          .prepare(`UPDATE _substrat_connections SET status = 'revoked', revoked_at = ? WHERE id = ?`)
          .run(now, id);
        // The sealed blob goes NOW. A tombstoned connection is evidence that a
        // grant existed (K-21); keeping the usable credential would make it a
        // liability instead. The row says what happened; the secret does not.
          this.directory
          .prepare('DELETE FROM _substrat_connection_secrets WHERE connection_id = ?')
          .run(id);
        // Connector state dies with the connection: it is that connection's
        // private bookkeeping and means nothing once it can no longer act.
          this.directory
          .prepare('DELETE FROM _substrat_connector_state WHERE connection_id = ?')
          .run(id);
        // #592: its grants tombstone (K-21 — evidence, not roster). Absent from the
        // next gather, so no later provision/reconcile delivers them again.
          this.directory
          .prepare(
            `UPDATE _substrat_connection_grants SET revoked_at = ?
             WHERE connection_id = ? AND revoked_at IS NULL`,
          )
            .run(now, id);
          return true;
        }, () => this.recordAdmin(
          actor,
          'revokeConnection',
          { tenantId: row.tenant_id as TenantId, vertical: row.vertical },
          { status: row.status },
          { id, provider: row.provider, status: 'revoked', revokedAt: now },
        ));
      },

      // -- a vertical's mailed connect links (connections.md §3.5.4) --------------
      // The statements are the kernel's (`connect-links.ts`), shared with the hosted
      // adapter; what is here is the clock, the parse at the edge, and the transaction:
      // each move commits with the audit row it hands back, or not at all.

      mintConnectLink: async (actor: PlatformActorId, raw: MintConnectLinkInput) => {
        const input = mintConnectLinkInput.parse(raw);
        return this.auditedConnectLink(actor, (sql, audit) =>
          insertConnectLink(
            sql,
            {
              id: ulid(),
              tenantId: input.tenantId,
              scopeId: input.scopeId,
              vertical: input.vertical,
              provider: input.provider,
              createdBy: input.createdBy,
              subjectRef: input.subjectRef ?? null,
              returnUrl: input.returnUrl ?? null,
              createdAt: this.clock(),
              expiresAt: input.expiresAt,
            },
            audit,
          ),
        );
      },

      getConnectLink: async (actor: PlatformActorId, raw: ConnectLinkKey) => {
        const key = connectLinkKey.parse(raw);
        const link = readConnectLink(redactionSqlOf(this.directory), key);
        this.recordAccess(actor, 'getConnectLink', key, { id: key.id }, link ? 1 : 0);
        return link;
      },

      listConnectLinks: async (actor: PlatformActorId, raw: ConnectLinkFilter) => {
        const filter = connectLinkFilter.parse(raw);
        const links = listConnectLinkRows(redactionSqlOf(this.directory), filter, this.clock());
        this.recordAccess(actor, 'listConnectLinks', filter, filter, links.length);
        return links;
      },

      revokeConnectLink: async (actor: PlatformActorId, raw: ConnectLinkKey) => {
        const key = connectLinkKey.parse(raw);
        // Idempotent, and a no-op is not audited (the statement hands back no row for one).
        return this.auditedConnectLink(actor, (sql, audit) => revokeConnectLinkRow(sql, key, audit))?.link;
      },

      consumeConnectLink: async (actor: PlatformActorId, raw: ConsumeConnectLinkInput) => {
        const input = consumeConnectLinkInput.parse(raw);
        return this.auditedConnectLink(actor, (sql, audit) => consumeConnectLinkRow(sql, input, this.clock(), audit));
      },

      restoreConnectLink: async (actor: PlatformActorId, raw: ConnectLinkKey) => {
        const key = connectLinkKey.parse(raw);
        const link = this.auditedConnectLink(actor, (sql, audit) => restoreConnectLinkRow(sql, key, this.clock(), audit));
        return link !== undefined;
      },

      openConnection: async (
        tenantId: TenantId,
        vertical: string,
        provider: string,
        externalAccountRef?: string,
        ownerScopeId?: ScopeId,
        options?: { recorded?: true },
      ) => {
        // #2732: a scope's own connection only when its owner is named; a tenant-level read
        // never counts one (scope-host.ts).
        const rows = this.directory
          .prepare(
            `SELECT * FROM _substrat_connections
             WHERE tenant_id = ? AND vertical = ? AND provider = ? AND revoked_at IS NULL
             ${externalAccountRef === undefined ? '' : 'AND external_account_ref = ?'}
             AND ${ownerScopeId === undefined ? 'owner_scope_id IS NULL' : 'owner_scope_id = ?'}
             LIMIT 2`,
          )
          .all(
            tenantId,
            vertical,
            provider,
            ...(externalAccountRef === undefined ? [] : [externalAccountRef]),
            ...(ownerScopeId === undefined ? [] : [ownerScopeId]),
          ) as ConnectionRow[];
        // Several live accounts and no selector: failing beats acting against
        // an arbitrary one of the tenant's provider accounts (scope-host.ts).
        if (rows.length > 1) {
          throw new Error(
            `tenant ${tenantId} has multiple live '${provider}' connections for app ` +
              `'${vertical}' — pass externalAccountRef to select one`,
          );
        }
        const row = rows[0];
        if (!row) return undefined;
        const sealed = this.directory
          .prepare('SELECT key_id, ciphertext FROM _substrat_connection_secrets WHERE connection_id = ?')
          .get(row.id) as { key_id: string; ciphertext: string } | undefined;
        if (!sealed) return undefined; // revoked mid-flight, or never sealed
        const secret = connectionSecret.parse(
          JSON.parse(await this.secretBox.open({ keyId: sealed.key_id, ciphertext: sealed.ciphertext })),
        );
        // D-93 Q4: read after the credential, so a choice made meanwhile is the one that holds.
        const recorded =
          ownerScopeId === undefined ? null : environmentRecordedConnectorIn(switchSqlOf(this.directory), tenantId, ownerScopeId, provider);
        return openedRecorded({
          id: row.id as ConnectionId,
          tenantId: row.tenant_id,
          vertical: row.vertical,
          provider: row.provider,
          secret,
          expiresAt: row.expires_at,
        }, recorded, options);
      },

      recordConnectionUse: async (id: ConnectionId, outcome: ConnectionUseOutcome) => {
        const now = new Date().toISOString();
        if (outcome.ok) {
          this.directory
            .prepare(
              `UPDATE _substrat_connections
               SET last_ok_at = ?, last_error = NULL, last_error_at = NULL,
                   status = CASE WHEN status = 'error' THEN 'active' ELSE status END
               WHERE id = ?`,
            )
            .run(now, id);
        } else {
          this.directory
            .prepare(
              `UPDATE _substrat_connections
               SET last_error = ?, last_error_at = ?,
                   status = CASE WHEN status = 'revoked' THEN status ELSE 'error' END
               WHERE id = ?`,
            )
            .run(outcome.error.slice(0, 2000), now, id);
        }
        // #1691: the line is settled — now the data point, off the row's own identity
        // (never the caller's input), fire-and-forget. With the no-op default there is
        // nothing to hand it, so the self-host path skips the read entirely.
        if (this.connectorCalls === noopConnectorCallRecorder) return;
        const row = this.directory
          .prepare('SELECT tenant_id, vertical, provider FROM _substrat_connections WHERE id = ?')
          .get(id) as { tenant_id: string; vertical: string; provider: string } | undefined;
        if (row) {
          recordConnectorCall(
            this.connectorCalls,
            connectorCallRecord(
              { tenantId: row.tenant_id, vertical: row.vertical, provider: row.provider },
              outcome,
            ),
          );
        }
      },

      putConnectorState: async (id: ConnectionId, key: string, value: unknown) => {
        this.directory
          .prepare(
            `INSERT INTO _substrat_connector_state (connection_id, state_key, value, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (connection_id, state_key)
             DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          )
          .run(id, key, JSON.stringify(value ?? null), new Date().toISOString());
      },

      swapConnectorState: async (id: ConnectionId, key: string, expected: unknown, value: unknown) => {
        const at = new Date().toISOString();
        const next = JSON.stringify(value ?? null);
        const result =
          expected === undefined
            ? this.directory
                .prepare(
                  `INSERT INTO _substrat_connector_state (connection_id, state_key, value, updated_at)
                   VALUES (?, ?, ?, ?) ON CONFLICT (connection_id, state_key) DO NOTHING`,
                )
                .run(id, key, next, at)
            : this.directory
                .prepare(
                  `UPDATE _substrat_connector_state SET value = ?, updated_at = ?
                   WHERE connection_id = ? AND state_key = ? AND value = ?`,
                )
                .run(next, at, id, key, JSON.stringify(expected));
        return result.changes > 0;
      },

      putConnectorStateFenced: async (
        id: ConnectionId,
        fence: { key: string; expected: unknown },
        writes: readonly { key: string; value: unknown }[],
      ) => {
        const at = new Date().toISOString();
        const read = this.directory.prepare(
          'SELECT value FROM _substrat_connector_state WHERE connection_id = ? AND state_key = ?',
        );
        const put = this.directory.prepare(
          `INSERT INTO _substrat_connector_state (connection_id, state_key, value, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (connection_id, state_key)
           DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        );
        // One directory transaction: the fence read and every write commit together, and a write
        // that throws rolls back the ones before it.
        return this.directory.transaction(() => {
          const held = read.get(id, fence.key) as { value: string } | undefined;
          const holds = fence.expected === undefined ? held === undefined : held?.value === JSON.stringify(fence.expected);
          if (!holds) return false;
          for (const w of writes) put.run(id, w.key, JSON.stringify(w.value ?? null), at);
          return true;
        })();
      },

      getConnectorState: async (id: ConnectionId, key: string) => {
        const row = this.directory
          .prepare('SELECT value FROM _substrat_connector_state WHERE connection_id = ? AND state_key = ?')
          .get(id, key) as { value: string } | undefined;
        return row ? (JSON.parse(row.value) as unknown) : undefined;
      },

      listConnectorState: async (id: ConnectionId, prefix?: string) => {
        const rows = this.directory
          .prepare(
            'SELECT state_key, value FROM _substrat_connector_state WHERE connection_id = ? ORDER BY state_key',
          )
          .all(id) as { state_key: string; value: string }[];
        // Prefix filter in JS: the key space per connection is small (one row per
        // dispatch), and it dodges LIKE/GLOB metacharacter escaping on the prefix.
        return rows
          .filter((r) => !prefix || r.state_key.startsWith(prefix))
          .map((r) => ({ key: r.state_key, value: JSON.parse(r.value) as unknown }));
      },

      linkIdentity: async (actor: PlatformActorId, input: IdentityLink) => {
        const parsed = identityLink.parse(input);
        requirePoolServes(parsed.provider, parsed.tenantId);
        // Read before write. `INSERT OR IGNORE` alone cannot tell "already bound to the
        // same principal" (idempotent) from "already bound to someone else" (a
        // collision), and silently ignoring the second resolves one person as another.
        this.directoryWriteAndAudit(() => {
          const existing = this.directory
          .prepare(
            `SELECT principal_id FROM _substrat_identities
             WHERE tenant_id = ? AND provider = ? AND external_id = ?`,
          )
          .get(parsed.tenantId, parsed.provider, parsed.externalId) as
          | { principal_id: string }
          | undefined;
          if (existing) {
            if (existing.principal_id === parsed.principal) return false; // idempotent, unaudited
            throw substratError('conflict',
              `identity ${parsed.provider}:${parsed.externalId} in tenant ${parsed.tenantId} ` +
                `is already bound to ${existing.principal_id}`,
            );
          }
          return this.directory
          .prepare(
            `INSERT INTO _substrat_identities
               (provider, external_id, principal_id, tenant_id, scope_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
            .run(
            parsed.provider,
            parsed.externalId,
            parsed.principal,
            parsed.tenantId,
            parsed.scopeId ?? null,
            new Date().toISOString(),
            ).changes > 0;
        }, () => this.recordAdmin(
          actor,
          'linkIdentity',
          { tenantId: parsed.tenantId, scopeId: parsed.scopeId },
          null,
          { provider: parsed.provider, externalId: parsed.externalId, principal: parsed.principal },
        ));
      },
      unlinkIdentity: async (actor: PlatformActorId, tenantId: TenantId, principal: PrincipalId) => {
        // DELETE, not a tombstone — the identity map is current state (audit is the log),
        // and re-inviting must be able to re-link a fresh principal for the same person.
        this.directoryWriteAndAudit(() => this.directory
          .prepare(`DELETE FROM _substrat_identities WHERE tenant_id = ? AND principal_id = ?`)
          .run(tenantId, principal).changes > 0,
        () => this.recordAdmin(actor, 'unlinkIdentity', { tenantId, scopeId: null }, { principal }, null));
      },
      resolveIdentity: async (
        tenantId: TenantId,
        provider: string,
        externalId: string,
      ): Promise<ResolvedIdentity | undefined> => {
        const row = this.directory
          .prepare(
            `SELECT principal_id, scope_id FROM _substrat_identities
             WHERE tenant_id = ? AND provider = ? AND external_id = ?`,
          )
          .get(tenantId, provider, externalId) as
          | { principal_id: string; scope_id: string | null }
          | undefined;
        if (!row) return undefined;
        return resolvedIdentity.parse({ principal: row.principal_id, scopeId: row.scope_id });
      },
      /**
       * #1357: the K-24 row for a read this control plane delegated to a vertical.
       * Through the SAME `recordAccess` the co-located branch uses, so the two are
       * indistinguishable in the log — which is what the seam is for.
       */
      /**
       * K-73 (amends K-24; #3326): the platform's bookkeeping reads, one access-log row per pass.
       * The slot is a box shared with every view of this host, so a view neither forks it nor
       * shadows it.
       */
      summarizeAccess: async (actor) => {
        this.accessSummary.current = openAccessSummary(this.accessSummary.current, actor, new Date().toISOString());
      },
      flushAccessSummary: async (actor) => {
        const s = this.accessSummary.current;
        if (!s || s.actor !== actor) return null;
        s.depth -= 1;
        if (s.depth > 0) return null;
        this.accessSummary.current = null;
        if (s.empty) return null;
        const result = s.result();
        // Straight to the table, past `recordAccess`: the summary is not folded into itself, and its
        // params carry their own, wider cap.
        this.directory
          .prepare(
            `INSERT INTO _substrat_access_log
               (id, actor, method, tenant_id, scope_id, params, result_count, on_behalf_of, drained_at, at)
             VALUES (?, ?, ?, NULL, NULL, ?, ?, NULL, NULL, ?)`,
          )
          .run(ulid(), actor, ACCESS_SUMMARY_METHOD, s.params(new Date().toISOString()), result.resultCount, new Date().toISOString());
        return result;
      },
      recordDelegatedRead: async (actor, record) => {
        const parsed = delegatedReadRecord.parse(record);
        this.recordAccess(
          actor,
          parsed.method,
          { tenantId: parsed.tenantId, scopeId: parsed.scopeId },
          parsed.params,
          parsed.resultCount,
        );
      },
      /**
       * #1665: one phase of an owner hand-over the control plane ran against the vertical that
       * holds the scope's owner seat. Parsed, then written as an ordinary `transferOwner` row:
       * the id and instant are stamped here, the actor is the request's.
       */
      recordOwnerTransfer: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = ownerTransferAudit.parse(entry);
        this.recordAdmin(actor, 'transferOwner', { tenantId, scopeId }, null, after);
      },
      /** #1150: one phase of a dashboard member change, written around the vertical's own. */
      recordMemberChange: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = memberChangeAudit.parse(entry);
        this.recordAdmin(actor, 'manageScopeMember', { tenantId, scopeId }, null, after);
      },
      recordConnectionBindingChange: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = connectionBindingAudit.parse(entry);
        this.recordAdmin(actor, 'bindConnectionScope', { tenantId, scopeId }, null, after);
      },
      recordPeerBindingChange: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = peerBindingAudit.parse(entry);
        this.recordAdmin(actor, 'setPeerBinding', { tenantId, scopeId }, null, after);
      },
      recordProjectClone: async (actor, { tenantId, principal, slug, projectId, operationId, phase }) => {
        this.recordAdmin(actor, 'issueProjectClone', { tenantId }, null, { principal, slug, projectId, operationId, phase });
      },
      /** #2005: one change to a scope's copy marker, written around the vertical's own change. */
      recordCopyMark: async (actor, entry) => {
        const { tenantId, scopeId, action, ...after } = copyMarkAudit.parse(entry);
        this.recordAdmin(actor, action === 'mark' ? 'markScopeCopy' : 'clearScopeCopyMark', { tenantId, scopeId }, null, after);
      },
      /** #3365: one staff re-drive, written after the scope's own move. */
      recordDeliveryRedrive: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = deliveryRedriveAudit.parse(entry);
        this.recordAdmin(actor, 'redriveDelivery', { tenantId, scopeId }, null, after);
      },
      /** Track B: one staff move on a scope's place, written after the scope's own answer. */
      recordFacetMove: async (actor, entry) => {
        const { tenantId, scopeId, action, ...after } = facetMoveAudit.parse(entry);
        this.recordAdmin(actor, action === 'request' ? 'requestScopeFacetMove' : action === 'withdraw' ? 'withdrawScopeFacetMove' : 'rollBackScopeFacet', { tenantId, scopeId }, null, after);
      },
      /** #3474: one resend or discard of a broker dead letter, written after the broker's own move. */
      recordBrokerDeadLetter: async (actor, entry) => {
        const { tenantId, scopeId, action, ...after } = brokerDeadLetterAudit.parse(entry);
        this.recordAdmin(actor, action === 'resend' ? 'resendBrokerDeadLetter' : 'discardBrokerDeadLetter', { tenantId, scopeId }, null, after);
      },
      /** #3877: one resume or send-now on the broker's queue, written after the broker's own move. */
      recordBrokerQueueMove: async (actor, entry) => {
        const { tenantId, scopeId, action, ...after } = brokerQueueMoveAudit.parse(entry);
        this.recordAdmin(actor, action === 'resume' ? 'resumeBrokerReceiver' : 'sendBrokerMessageNow', { tenantId, scopeId }, null, after);
      },
      /** #2314: one orphan-attachment pass over a scope, written after the vertical's own pass. */
      recordOrphanSweep: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = orphanSweepAudit.parse(entry);
        this.recordAdmin(actor, 'sweepOrphanAttachments', { tenantId, scopeId }, null, after);
      },
      accessLog: async (actor, filter?: AccessLogFilter): Promise<AccessLogEntry[]> => {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter?.actor) { where.push('actor = ?'); params.push(filter.actor); }
        if (filter?.tenantId) { where.push('tenant_id = ?'); params.push(filter.tenantId); }
        if (filter?.method) { where.push('method = ?'); params.push(filter.method); }
        if (filter?.drained !== undefined) {
          where.push(filter.drained ? 'drained_at IS NOT NULL' : 'drained_at IS NULL');
        }
        // Cursor + order mirror auditLog: the id is a ULID, so it IS the cursor.
        const tail = keysetTail(where, params, 'id', filter);
        let sql = 'SELECT * FROM _substrat_access_log';
        if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
        sql += tail;
        const rows = this.directory.prepare(sql).all(...params) as AccessLogRow[];
        // Reading the access log is itself a read. Recorded BEFORE the rows are
        // returned, so the row describing this call is not in its own result.
        this.recordAccess(actor, 'accessLog', { tenantId: filter?.tenantId ?? null }, filter, rows.length);
        return rows.map((r) =>
          accessLogEntry.parse({
            id: r.id,
            actor: r.actor,
            method: r.method,
            tenantId: r.tenant_id,
            scopeId: r.scope_id,
            params: r.params,
            resultCount: r.result_count,
            onBehalfOf: r.on_behalf_of ? JSON.parse(r.on_behalf_of) : null,
            drainedAt: r.drained_at,
            at: r.at,
          }),
        );
      },
      markAccessLogDrained: async (actor, upToId: string, drainedAt: string): Promise<number> => {
        // `drained_at IS NULL` makes the stamp idempotent: a retried pass that ships
        // the same batch twice re-stamps nothing and reports 0, so the admin log does
        // not grow a row claiming an egress that already happened.
        let drained = 0;
        this.directoryWriteAndAudit(() => {
          const info = this.directory
          .prepare(
            `UPDATE _substrat_access_log SET drained_at = ?
             WHERE id <= ? AND drained_at IS NULL`,
          )
          .run(drainedAt, upToId);
          drained = info.changes;
          return drained > 0;
        }, () => {
          // The payload is the APPLIED state, so it belongs in `after` (contracts'
          // adminLogEntry: before = prior state, after = the applied payload).
          this.recordAdmin(
            actor,
            'drainAccessLog',
            { tenantId: null },
            null,
            { drained, upToId, drainedAt },
          );
        });
        return drained;
      },
      pruneAccessLog: async (actor, limit: number): Promise<number> => {
        assertRowLimit('limit', limit);
        // ONLY drained rows. Age alone is not a licence to delete evidence.
        let pruned = 0;
        this.directoryWriteAndAudit(() => {
          const info = this.directory
          .prepare(
            `DELETE FROM _substrat_access_log WHERE id IN (
               SELECT id FROM _substrat_access_log WHERE drained_at IS NOT NULL ORDER BY id LIMIT ?
             )`,
          )
          .run(limit);
          pruned = info.changes;
          return pruned > 0;
        }, () => {
          // The payload is the APPLIED state, so it belongs in `after` (contracts'
          // adminLogEntry: before = prior state, after = the applied payload) — the
          // same shape as drainAccessLog's row above (#557).
          this.recordAdmin(actor, 'pruneAccessLog', { tenantId: null }, null, { pruned });
        });
        return pruned;
      },
      // K-70: the directory's outbox to the lake (`directory-lake.ts`). Each change and its admin row
      // commit together; reads record their access row first, as every staff read does.
      setDirectoryLakeCapture: async (actor, datasets, options) => {
        let result!: DirectoryLakeCaptureResult;
        this.directoryWriteAndAudit(() => {
          result = setDirectoryLakeCapture(redactionSqlOf(this.directory), datasets, new Date().toISOString(), options);
          return result.enabled.length > 0 || result.disabled.length > 0 || result.archive !== undefined;
        }, () => this.recordAdmin(actor, 'setDirectoryLakeCapture', { tenantId: null }, null, {
          enabled: result.enabled, disabled: result.disabled, capturing: result.current.map((c) => c.dataset),
          ...(result.archive ? { archive: result.archive } : {}),
        }));
        return result;
      },
      directoryLakeCapture: async (actor) => {
        const state = readDirectoryLakeCapture(redactionSqlOf(this.directory));
        this.recordAccess(actor, 'directoryLakeCapture', { tenantId: null }, null, state.length);
        return state;
      },
      directoryOutbox: async (actor, limit, options) => {
        const rows = readDirectoryOutbox(redactionSqlOf(this.directory), limit, options);
        this.recordAccess(actor, 'directoryOutbox', { tenantId: null }, { limit }, rows.length);
        return rows;
      },
      // K-70: the admin log's whole archive, sealed per owner (`directory-lake-archive.ts`).
      sealAdminArchive: async (actor, items) => {
        const sealed = await createSubjectKeys(this.secretBox, adminArchiveKeyRecords(redactionSqlOf(this.directory)))
          .sealMany(items.map((i) => ({ subjectId: i.owner, plaintext: i.plaintext })));
        this.recordAccess(actor, 'sealAdminArchive', { tenantId: null }, { subjects: new Set(items.map((i) => i.owner)).size }, items.length);
        return sealed;
      },
      shredAdminArchive: async (actor, owner) => {
        if (!isAdminArchiveOwner(owner)) throw substratError('validation_failed', `not an archive owner: ${owner}`);
        const at = new Date().toISOString();
        let existed = false;
        this.directoryWriteAndAudit(() => {
          ({ existed } = adminArchiveKeyRecords(redactionSqlOf(this.directory)).tombstone(owner, at));
          return true;
        }, () => this.recordAdmin(actor, 'shredAdminArchive', { tenantId: null }, null, { owner, keyDestroyed: existed, tombstoned: true }));
        // Both logs, as a subject's shred: it destroys evidence.
        this.recordAccess(actor, 'shredAdminArchive', { tenantId: null }, { owner }, existed ? 1 : 0);
        return { existed };
      },
      ackDirectoryOutbox: async (actor, upToSeq, ref, keep = []) => {
        let acked = 0;
        this.directoryWriteAndAudit(() => {
          acked = ackDirectoryOutbox(redactionSqlOf(this.directory), upToSeq, keep);
          return acked > 0;
        }, () => this.recordAdmin(actor, 'drainDirectoryOutbox', { tenantId: null }, null, { acked, upToSeq, ref, ...(keep.length > 0 ? { kept: keep.length } : {}) }));
        return acked;
      },
      directoryLakeBackfill: async (actor, dataset, after, limit, options) => {
        const page = readDirectoryLakeBackfill(redactionSqlOf(this.directory), dataset, after, limit, options);
        this.recordAccess(actor, 'directoryLakeBackfill', { tenantId: null },
          { dataset, after, limit, ...(options?.archive ? { archive: true } : {}) }, page.rows.length);
        return page;
      },
      directoryLakeCensus: async (actor, dataset, before, after, limit) => {
        const page = readDirectoryLakeCensus(redactionSqlOf(this.directory), dataset, before, after, limit);
        this.recordAccess(actor, 'directoryLakeCensus', { tenantId: null }, { dataset, until: before, after, limit }, page.rows.length);
        return page;
      },
      advanceDirectoryLakeBackfill: async (actor, dataset, page) => {
        let result!: ReturnType<typeof advanceDirectoryLakeBackfill>;
        this.directoryWriteAndAudit(() => {
          result = advanceDirectoryLakeBackfill(redactionSqlOf(this.directory), dataset, page, new Date().toISOString());
          return result.changed;
        }, () => this.recordAdmin(actor, 'backfillDirectoryLake', { tenantId: null }, null, { dataset, ...page }));
        return result.state;
      },
      advanceDirectoryLakeArchiveBackfill: async (actor, page) => {
        let result!: ReturnType<typeof advanceDirectoryLakeArchiveBackfill>;
        this.directoryWriteAndAudit(() => {
          result = advanceDirectoryLakeArchiveBackfill(redactionSqlOf(this.directory), page, new Date().toISOString());
          return result.changed;
        }, () => this.recordAdmin(actor, 'backfillAdminArchive', { tenantId: null }, null, { ...page }));
        return result.state;
      },
      pruneDirectoryLakeWindow: async (actor, dataset, before, limit) => {
        let result!: ReturnType<typeof pruneDirectoryLakeWindow>;
        this.directoryWriteAndAudit(() => {
          result = pruneDirectoryLakeWindow(redactionSqlOf(this.directory), dataset, before, limit);
          return result.pruned > 0;
        }, () => this.recordAdmin(actor, 'pruneDirectoryLake', { tenantId: null }, null, { dataset, pruned: result.pruned, before }));
        return result;
      },
      auditLog: async (actor, filter?: AuditLogFilter): Promise<AdminLogEntry[]> => {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter?.tenantId) {
          where.push('tenant_id = ?');
          params.push(filter.tenantId);
        }
        if (filter?.scopeId) {
          where.push('scope_id = ?');
          params.push(filter.scopeId);
        }
        if (filter?.actor) {
          where.push('actor = ?');
          params.push(filter.actor);
        }
        if (filter?.action) {
          const actions = Array.isArray(filter.action) ? filter.action : [filter.action];
          if (actions.length === 0) return []; // no action is acceptable — match nothing
          // One JSON array, the shape the DO twin needs for its 100-parameter limit (#1776).
          where.push('action IN (SELECT value FROM json_each(?))');
          params.push(JSON.stringify(actions));
        }
        if (filter?.since) {
          where.push('at >= ?');
          params.push(filter.since);
        }
        if (filter?.until) {
          where.push('at < ?');
          params.push(filter.until);
        }
        const order = filter?.order === 'desc' ? 'DESC' : 'ASC';
        if (filter?.cursor) {
          // ULID order is chronological, so the entry id IS the cursor: page
          // forward past it in asc, backward before it in desc.
          where.push(order === 'DESC' ? 'id < ?' : 'id > ?');
          params.push(filter.cursor);
        }
        let sql =
          'SELECT * FROM _substrat_admin_log' +
          (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
          ` ORDER BY id ${order}`;
        if (filter?.limit !== undefined) {
          sql += ' LIMIT ?';
          params.push(assertRowLimit('limit', filter.limit));
        }
        const rows = this.directory.prepare(sql).all(...params) as AdminLogRow[];
        // Reading the audit trail is itself audited. Who examined the record of
        // who did what is exactly the question an incident asks second.
        this.recordAccess(
          actor,
          'auditLog',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter,
          rows.length,
        );
        return rows.map((r) =>
          adminLogEntry.parse({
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
          }),
        );
      },
      recordOpsFailure: async (entry: OpsFailureInput): Promise<void> => {
        this.writeOpsFailure(entry);
      },
      /** #2064: an audited operation's rows, by the operation-id index, in bounded batches. */
      auditedOperations: async (actor, refs) => {
        const rows = readAuditedOperations(
          (sql, params) => this.directory.prepare(sql).all(...params) as AuditedOperationSqlRow[],
          refs,
        );
        this.recordAccess(actor, 'auditedOperations', {}, { operations: refs.length }, rows.length);
        return rows;
      },
      /** #2064: settle an intent with no outcome, in one transaction — see `audit-outcome.ts`. */
      settleUnrecordedOutcome: async (actor, input) =>
        this.directory.transaction(() => {
          const row = this.directory.prepare(SETTLE_INTENT_SQL).get(input.intentId) as SettleIntentRow | undefined;
          const outcome = unknownOutcomeOf(row, input.intentId, input.error);
          if (this.directory.prepare(SETTLE_OUTCOME_SQL).get(...settleOutcomeParamsOf(outcome.operation))) return false;
          this.recordAdmin(actor, outcome.action, outcome.target as never, null, outcome.after);
          this.writeOpsFailure({ ...outcome.failure, actor });
          return true;
        })(),
      listOpsFailures: async (actor, filter?: OpsFailureFilter): Promise<OpsFailureEntry[]> => {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter?.tenantId) {
          where.push('tenant_id = ?');
          params.push(filter.tenantId);
        }
        if (filter?.scopeId) {
          where.push('scope_id = ?');
          params.push(filter.scopeId);
        }
        if (filter?.vertical) {
          where.push('vertical = ?');
          params.push(filter.vertical);
        }
        if (filter?.version) {
          where.push('version = ?');
          params.push(filter.version);
        }
        if (filter?.operation) {
          where.push('operation = ?');
          params.push(filter.operation);
        }
        if (filter?.code) {
          where.push('code = ?');
          params.push(filter.code);
        }
        if (filter?.fingerprint) {
          where.push('fingerprint = ?');
          params.push(filter.fingerprint);
        }
        if (filter?.reference) {
          const byReference = opsFailureReferenceWhere(filter.reference, filter.referenceInText === true);
          where.push(byReference.sql);
          params.push(...byReference.params);
        }
        if (filter?.since) {
          where.push('at >= ?');
          params.push(filter.since);
        }
        if (filter?.until) {
          where.push('at < ?');
          params.push(filter.until);
        }
        // Default DESC, unlike the audit log: an operator asks "what broke lately".
        const order = (filter?.order ?? 'desc') === 'desc' ? 'DESC' : 'ASC';
        if (filter?.cursor) {
          // ULID order is chronological, so the entry id IS the cursor.
          where.push(order === 'DESC' ? 'id < ?' : 'id > ?');
          params.push(filter.cursor);
        }
        let sql =
          'SELECT * FROM _substrat_ops_failures' +
          (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
          ` ORDER BY id ${order}`;
        if (filter?.limit !== undefined) {
          sql += ' LIMIT ?';
          params.push(assertRowLimit('limit', filter.limit));
        }
        const rows = this.directory.prepare(sql).all(...params) as OpsFailureRow[];
        // Rows can name tenants and scopes, so reading them is recorded like the
        // audit trail's own reads (K-24).
        this.recordAccess(
          actor,
          'listOpsFailures',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter,
          rows.length,
        );
        return rows.map((r) =>
          opsFailureEntry.parse({
            id: r.id,
            actor: r.actor,
            operation: r.operation,
            stage: r.stage,
            tenantId: r.tenant_id,
            scopeId: r.scope_id,
            vertical: r.vertical,
            version: r.version,
            status: r.status,
            message: r.message,
            reference: r.reference,
            origin: r.origin,
            code: r.code,
            fingerprint: r.fingerprint,
            at: r.at,
          }),
        );
      },
      recordSweepRun: async (entry: SweepRunInput): Promise<void> => {
        const at = entry.at ?? new Date().toISOString();
        // #1748: the row and its finding in ONE transaction. A replayed drain the unique index
        // ignores observes nothing, which is right only because the first arrival's observation
        // committed with it, or did not commit at all.
        this.directory.transaction(() => {
          const { changes } = this.directory
            .prepare(
              `INSERT OR IGNORE INTO _substrat_sweep_runs
                 (id, kind, unit, outcome, tenant_id, scope_id, vertical, version, operation,
                  connection_id, error, elapsed_ms, request_id, event_type, observed_at, platform_requests, at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              ulid(),
              entry.kind,
              entry.unit,
              entry.outcome,
              entry.tenantId ?? null,
              entry.scopeId ?? null,
              entry.vertical ?? null,
              entry.version ?? null,
              entry.operation ?? null,
              entry.connectionId ?? null,
              // Bounded here, not trusted from the sweep: one runaway provider body
              // must not become a runaway directory row (the #559 rule).
              entry.error == null ? null : entry.error.slice(0, 2000),
              entry.elapsedMs ?? null,
              entry.requestId ?? null,
              entry.eventType ?? null,
              entry.observedAt ?? null,
              entry.platformRequests == null ? null : JSON.stringify(entry.platformRequests),
              at,
            );
          // Prune-on-write, like ops failures and for the same reason: the table stays
          // bounded even on a deployment whose scheduled pass is broken.
          const horizon = new Date(Date.now() - SWEEP_RUN_RETENTION_DAYS * 86_400_000).toISOString();
          this.directory.prepare('DELETE FROM _substrat_sweep_runs WHERE at < ?').run(horizon);
          // #1748: a failed schedule (Invariant) or a stale freshness verdict (Drift). Only when the
          // row was written: a replayed drain the unique index ignored is not a second occurrence.
          const finding = changes > 0 ? findingOfSweepRun(entry) : null;
          if (finding) observeFinding(redactionSqlOf(this.directory), finding, at);
        })();
      },
      listSweepRuns: async (actor, filter?: SweepRunFilter): Promise<SweepRunEntry[]> => {
        const where: string[] = [];
        const params: (string | number)[] = [];
        const eq = (col: string, v: string | undefined) => {
          if (v !== undefined) {
            where.push(`${col} = ?`);
            params.push(v);
          }
        };
        eq('kind', filter?.kind);
        eq('unit', filter?.unit);
        eq('outcome', filter?.outcome);
        eq('tenant_id', filter?.tenantId);
        eq('scope_id', filter?.scopeId);
        eq('vertical', filter?.vertical);
        eq('connection_id', filter?.connectionId);
        if (filter?.since) {
          where.push('at >= ?');
          params.push(filter.since);
        }
        if (filter?.until) {
          where.push('at < ?');
          params.push(filter.until);
        }
        // Default DESC: "last run" and the recent-runs strip both read newest-first.
        const order = (filter?.order ?? 'desc') === 'desc' ? 'DESC' : 'ASC';
        if (filter?.cursor) {
          where.push(order === 'DESC' ? 'id < ?' : 'id > ?');
          params.push(filter.cursor);
        }
        let sql =
          'SELECT * FROM _substrat_sweep_runs' +
          (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
          ` ORDER BY id ${order}`;
        if (filter?.limit !== undefined) {
          sql += ' LIMIT ?';
          params.push(assertRowLimit('limit', filter.limit));
        }
        const rows = this.directory.prepare(sql).all(...params) as SweepRunRow[];
        // Rows can name tenants and scopes, so reading them is recorded (K-24).
        this.recordAccess(
          actor,
          'listSweepRuns',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter,
          rows.length,
        );
        return rows.map((r) =>
          sweepRunEntry.parse({
            id: r.id,
            kind: r.kind,
            unit: r.unit,
            outcome: r.outcome,
            tenantId: r.tenant_id,
            scopeId: r.scope_id,
            vertical: r.vertical,
            version: r.version,
            operation: r.operation,
            connectionId: r.connection_id,
            error: r.error,
            elapsedMs: r.elapsed_ms,
            eventType: r.event_type,
            observedAt: r.observed_at,
            platformRequests: r.platform_requests == null ? null : (JSON.parse(r.platform_requests) as unknown),
            at: r.at,
          }),
        );
      },
      pruneTelemetry: async (_actor, limit: number): Promise<TelemetryPruneReport> => {
        // A negative LIMIT is no limit at all to SQLite (#1632): refused before any statement.
        assertRowLimit('limit', limit);
        const pruned: TelemetryPruneReport = { opsFailures: 0, issues: 0, sweepRuns: 0 };
        for (const { table, sql, params } of telemetryRetentionStatements(Date.now(), limit)) {
          pruned[table] = this.directory.prepare(sql).all(...params).length;
        }
        return pruned;
      },
      // #1748: one transaction, so a stale resolution never lands without its audit row.
      pruneFindings: async (actor, limit: number): Promise<FindingPruneReport> =>
        this.auditedFindings(actor, (sql, audit) => pruneFindings(sql, Date.now(), limit, audit)),
      listIssues: async (actor, filter?: IssueFilter): Promise<IssueEntry[]> => {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter?.status) {
          where.push('status = ?');
          params.push(filter.status);
        }
        if (filter?.operation) {
          where.push('operation = ?');
          params.push(filter.operation);
        }
        if (filter?.code) {
          where.push('code = ?');
          params.push(filter.code);
        }
        // No cursor by design: grouping IS the compression — cardinality is the
        // number of distinct failure shapes, not the number of failures.
        const sql =
          'SELECT * FROM _substrat_issues' +
          (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
          ' ORDER BY last_seen DESC, fingerprint LIMIT ?';
        params.push(assertRowLimit('limit', filter?.limit ?? 100));
        const rows = this.directory.prepare(sql).all(...params) as IssueRow[];
        // Issues aggregate fleet-wide failures; the read is recorded like the rows' own (K-24).
        this.recordAccess(actor, 'listIssues', {}, filter, rows.length);
        return rows.map((r) => issueEntry.parse(issueOf(r)));
      },
      setIssueStatus: async (actor, fingerprint, status): Promise<IssueEntry | undefined> => {
        let existing: IssueRow | undefined;
        let after: IssueEntry | undefined;
        this.directoryWriteAndAudit(() => {
          existing = this.directory
          .prepare('SELECT * FROM _substrat_issues WHERE fingerprint = ?')
          .get(fingerprint) as IssueRow | undefined;
          if (!existing) return false;
        const resolvedAt = status === 'resolved' ? new Date().toISOString() : null;
        // "Resolved under X": freeze the newest version at the verdict, so a later
        // regression can name the pair. A reopen or ignore clears it with the timestamp.
        const resolvedVersion = status === 'resolved' ? existing.last_version : null;
          this.directory
          .prepare('UPDATE _substrat_issues SET status = ?, resolved_at = ?, resolved_version = ? WHERE fingerprint = ?')
          .run(status, resolvedAt, resolvedVersion, fingerprint);
          after = issueEntry.parse(
          issueOf({ ...existing, status, resolved_at: resolvedAt, resolved_version: resolvedVersion }),
        );
          return true;
        }, () => {
        // A lifecycle flip is a staff mutation — audited with the diff (K-33).
        this.recordAdmin(
          actor,
          'setIssueStatus',
          { tenantId: null, vertical: after!.lastVertical },
          { fingerprint, status: existing!.status },
          { fingerprint, status: after!.status },
        );
        });
        return after;
      },
      listFindings: async (actor, filter?: FindingFilter): Promise<FindingEntry[]> => {
        const rows = listFindings(redactionSqlOf(this.directory), filter);
        this.recordAccess(actor, 'listFindings', { tenantId: filter?.tenantId ?? null }, filter, rows.length);
        return rows;
      },
      // #1748: every findings mutation runs in ONE transaction with its audit row (`audited`).
      setFindingStatus: async (actor, tenantId, id, status): Promise<FindingEntry | undefined> =>
        this.auditedFindings(actor, (sql, audit) => setFindingStatus(sql, tenantId, id, status, new Date().toISOString(), audit))
          ?.after,
      createFindingRule: async (actor, tenantId, input) => {
        const { rule, suppressed } = this.auditedFindings(actor, (sql, audit) =>
          createFindingRule(sql, tenantId, input, actor, new Date().toISOString(), audit),
        );
        return { rule, suppressed: suppressed.length };
      },
      revokeFindingRule: async (actor, tenantId, ruleId): Promise<FindingRuleEntry | undefined> =>
        this.auditedFindings(actor, (sql, audit) => revokeFindingRule(sql, tenantId, ruleId, new Date().toISOString(), audit))
          ?.after,
      listFindingRules: async (actor, tenantId, filter): Promise<FindingRuleEntry[]> => {
        const rows = listFindingRules(
          redactionSqlOf(this.directory),
          tenantId,
          filter?.active ? new Date().toISOString() : undefined,
          filter?.limit,
        );
        this.recordAccess(actor, 'listFindingRules', { tenantId }, filter, rows.length);
        return rows;
      },
      // D-92 Q3: support grants, each change and each opened read with its admin row in ONE
      // transaction (`auditedFindings`), judged against this host's clock.
      giveSupportGrant: async (actor, tenantId, input) =>
        this.auditedFindings(actor, (sql, audit) =>
          giveSupportGrant(sql, tenantId, supportGrantInput.parse(input), actor, this.clock(), audit)),
      revokeSupportGrant: async (actor, tenantId, grantId) =>
        this.auditedFindings(actor, (sql, audit) => revokeSupportGrant(sql, tenantId, grantId, actor, this.clock(), audit)),
      listSupportGrants: async (actor, tenantId, filter) => {
        const rows = listSupportGrants(redactionSqlOf(this.directory), tenantId, filter?.active ? this.clock() : undefined, filter?.limit);
        this.recordAccess(actor, 'listSupportGrants', { tenantId }, filter, rows.length);
        return rows;
      },
      openSupportRead: async (actor, input) =>
        this.auditedFindings(actor, (sql, audit) => openSupportRead(sql, supportReadInput.parse(input), this.clock(), audit)),
      recordModelUsage: async (input: ModelUsageInput): Promise<{ recorded: boolean }> => {
        const l = input.line;
        // INSERT OR IGNORE on the UNIQUE request id: the drain may replay a settled-then-
        // retried intent, and the second arrival must write nothing rather than bill twice.
        const res = this.directory
          .prepare(
            `INSERT OR IGNORE INTO _substrat_model_usage
               (id, request_id, tenant_id, scope_id, vertical, version, operation, model, provider, model_id,
                reported, input_tokens, output_tokens, cached_input_tokens, cache_write_tokens, list_usd, at, elapsed_ms,
                unit, quantity)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            ulid(),
            input.requestId,
            l.attribution.tenant,
            l.attribution.scope,
            l.attribution.vertical,
            l.attribution.version,
            l.attribution.operation,
            l.model,
            l.provider,
            l.modelId,
            l.reported ? 1 : 0,
            l.inputTokens,
            l.outputTokens,
            l.cachedInputTokens,
            l.cacheWriteTokens,
            l.listUsd,
            l.at,
            l.elapsedMs,
            l.unit ?? null,
            l.quantity ?? null,
          );
        const horizon = new Date(Date.now() - MODEL_USAGE_RETENTION_DAYS * 86_400_000).toISOString();
        this.directory.prepare('DELETE FROM _substrat_model_usage WHERE at < ?').run(horizon);
        return { recorded: res.changes > 0 };
      },
      recordScopeStorage: async (_actor, readings: readonly ScopeStorageReadingInput[]) => ({
        recorded: this.directory.transaction(() => recordScopeStorageRows(redactionSqlOf(this.directory), readings))(),
      }),
      listScopeStorage: async (actor, filter?: ScopeStorageFilter) => {
        const rows = listScopeStorageRows(redactionSqlOf(this.directory), filter);
        this.recordAccess(
          actor,
          'listScopeStorage',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter ?? null,
          rows.length,
        );
        return rows;
      },
      listScopeStorageAttempts: async (actor) => {
        const rows = listScopeStorageAttemptRows(redactionSqlOf(this.directory));
        this.recordAccess(actor, 'listScopeStorageAttempts', { tenantId: null }, null, rows.length);
        return rows;
      },
      pruneScopeStorage: async (_actor, limit: number) => pruneScopeStorageRows(redactionSqlOf(this.directory), Date.now(), limit),
      recordRequestDay: async (_actor, input: RequestDayReadInput) => ({
        recorded: this.directory.transaction(() => recordRequestDayRows(redactionSqlOf(this.directory), input))(),
      }),
      listRequestDays: async (actor, filter?: RequestDayFilter) => {
        const rows = listRequestDayRows(redactionSqlOf(this.directory), filter);
        this.recordAccess(
          actor,
          'listRequestDays',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter ?? null,
          rows.length,
        );
        return rows;
      },
      listRequestRollupDays: async (actor, filter?: RequestRollupDayFilter) => {
        const rows = listRequestRollupDayRows(redactionSqlOf(this.directory), filter);
        this.recordAccess(actor, 'listRequestRollupDays', { tenantId: null }, filter ?? null, rows.length);
        return rows;
      },
      listTenantRequestMeter: async (actor, tenantId, since, until, limit) => {
        const rows = readTenantRequestMeterRows(redactionSqlOf(this.directory), tenantId, since, until, limit);
        this.recordAccess(actor, 'listTenantRequestMeter', { tenantId }, { since, until, limit }, rows.length);
        return rows;
      },
      listRequestMeterDays: async (actor, since, until) => {
        const rows = readRequestMeterDayRows(redactionSqlOf(this.directory), since, until);
        this.recordAccess(actor, 'listRequestMeterDays', { tenantId: null }, { since, until }, rows.length);
        return rows;
      },
      pruneRequestDays: async (_actor, limit: number, retentionMonths: number | null) =>
        this.directory.transaction(() =>
          pruneRequestDayRows(redactionSqlOf(this.directory), Date.now(), limit, retentionMonths),
        )(),
      // #3316: the day is attributed through the directory in the transaction that records it.
      recordCostDay: async (_actor, input: CostDayReadInput) => ({
        recorded: this.directory.transaction(() => recordCostDayRows(redactionSqlOf(this.directory), input))(),
      }),
      recordCostContainers: async (_actor, input: CostContainersInput) =>
        this.directory.transaction(() => recordCostContainerRows(redactionSqlOf(this.directory), input))(),
      listCostDays: async (actor, filter?: CostDayFilter) => {
        const rows = listCostDayRows(redactionSqlOf(this.directory), filter);
        this.recordAccess(
          actor,
          'listCostDays',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter ?? null,
          rows.length,
        );
        return rows;
      },
      sumCostDays: async (actor, filter: CostDayTotalsFilter) => {
        const sums = sumCostDayRows(redactionSqlOf(this.directory), filter);
        this.recordAccess(actor, 'sumCostDays', { tenantId: filter.tenantId ?? null }, filter, sums.totals.length);
        return sums;
      },
      listCostRollupDays: async (actor, filter?: CostRollupDayFilter) => {
        const rows = listCostRollupDayRows(redactionSqlOf(this.directory), filter);
        this.recordAccess(actor, 'listCostRollupDays', { tenantId: null }, filter ?? null, rows.length);
        return rows;
      },
      pruneCostDays: async (_actor, limit: number, retentionMonths: number | null) =>
        this.directory.transaction(() => pruneCostDayRows(redactionSqlOf(this.directory), Date.now(), limit, retentionMonths))(),
      listScopeObjectsDue: async (actor, input: { limit: number; retryMs: number }) => {
        const rows = scopeObjectsDueRows(redactionSqlOf(this.directory), { nowMs: Date.now(), ...input });
        this.recordAccess(actor, 'listScopeObjectsDue', { tenantId: null }, input, rows.length);
        return rows;
      },
      recordScopeObject: async (_actor, input: ScopeObjectReadInput) => {
        this.directory.transaction(() => recordScopeObjectRow(redactionSqlOf(this.directory), input))();
      },
      // #2501: the snapshot reads and writes in one transaction, so its rows are one instant's reading.
      recordMeterDay: async (_actor, input: MeterDayTakeInput) =>
        this.directory.transaction(() => recordMeterDayRows(redactionSqlOf(this.directory), input))(),
      listMeterDays: async (actor, filter?: MeterDayFilter) => {
        const rows = listMeterDayRows(redactionSqlOf(this.directory), filter);
        this.recordAccess(actor, 'listMeterDays', { tenantId: filter?.tenantId ?? null }, filter ?? null, rows.length);
        return rows;
      },
      listMeterDayTakes: async (actor, filter?: MeterDayTakeFilter) => {
        const rows = listMeterDayTakeRows(redactionSqlOf(this.directory), filter);
        this.recordAccess(actor, 'listMeterDayTakes', { tenantId: null }, filter ?? null, rows.length);
        return rows;
      },
      pruneMeterDays: async (_actor, limit: number, retentionMonths: number | null) =>
        this.directory.transaction(() =>
          pruneMeterDayRows(redactionSqlOf(this.directory), Date.now(), limit, retentionMonths),
        )(),
      // #3313: the report reads and writes in one transaction, so its findings are one instant's.
      recordStaleScopes: async (_actor, input: StaleScopeTakeInput) =>
        this.directory.transaction(() => recordStaleScopeRows(redactionSqlOf(this.directory), input))(),
      listStaleScopes: async (actor, filter?: StaleScopeFilter) => {
        const rows = listStaleScopeRows(redactionSqlOf(this.directory), filter);
        this.recordAccess(actor, 'listStaleScopes', { tenantId: filter?.tenantId ?? null }, filter ?? null, rows.length);
        return rows;
      },
      listStaleScopeTakes: async (actor, filter?: StaleScopeTakeFilter) => {
        const rows = listStaleScopeTakeRows(redactionSqlOf(this.directory), filter);
        this.recordAccess(actor, 'listStaleScopeTakes', { tenantId: null }, filter ?? null, rows.length);
        return rows;
      },
      listModelUsage: async (actor, filter?: ModelUsageFilter): Promise<ModelUsageEntry[]> => {
        const rows = this.selectModelUsage(filter);
        this.recordAccess(
          actor,
          'listModelUsage',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter,
          rows.length,
        );
        return rows;
      },
      listTenantModelUsageMeter: async (actor, filter: TenantModelUsageMeterFilter): Promise<TenantModelUsageMeterRow[]> => {
        const cursor = filter.cursor;
        const since = canonicalInstant(filter.since);
        const until = canonicalInstant(filter.until);
        const rows = this.directory.prepare(
          `SELECT id, at, substr(vertical, 1, 64) AS vertical, substr(model, 1, 128) AS model,
                  CASE WHEN length(vertical) > 64 OR length(model) > 128 THEN 1 ELSE 0 END AS label_truncated,
                  reported, input_tokens, output_tokens
             FROM _substrat_model_usage
            WHERE tenant_id = ? AND at >= ? AND at < ?
              ${cursor ? 'AND (at < ? OR (at = ? AND id < ?))' : ''}
            ORDER BY at DESC, id DESC LIMIT ?`,
        ).all(filter.tenantId, since, until,
          ...(cursor ? [cursor.at, cursor.at, cursor.id] : []),
          Math.min(assertRowLimit('limit', filter.limit), 501)) as {
            id: string; at: string; vertical: string; model: string; label_truncated: number;
            reported: number; input_tokens: number; output_tokens: number;
          }[];
        this.recordAccess(actor, 'listTenantModelUsageMeter', { tenantId: filter.tenantId },
          { since, until, limit: filter.limit }, rows.length);
        return rows.map((row) => ({ id: row.id, at: row.at, vertical: row.vertical, model: row.model,
          labelTruncated: row.label_truncated !== 0, reported: row.reported !== 0,
          inputTokens: row.input_tokens, outputTokens: row.output_tokens }));
      },
      recordBuildUsage: async (input: BuildUsageInput): Promise<{ recorded: boolean }> => {
        const res = this.directory
          .prepare('INSERT OR IGNORE INTO _substrat_build_usage (build_id, tenant_id, vertical, build_ms, at) VALUES (?, ?, ?, ?, ?)')
          .run(input.buildId, input.tenantId, input.vertical, input.ms, input.at);
        const horizon = new Date(Date.now() - BUILD_USAGE_RETENTION_DAYS * 86_400_000).toISOString();
        this.directory.prepare('DELETE FROM _substrat_build_usage WHERE at < ?').run(horizon);
        return { recorded: res.changes > 0 };
      },
      listTenantBuildUsage: async (actor, filter: TenantBuildUsageFilter): Promise<TenantBuildUsageRow[]> => {
        const rows = this.directory.prepare(
          `SELECT vertical, COUNT(*) AS builds, SUM(build_ms) AS ms
             FROM _substrat_build_usage
            WHERE tenant_id = ? AND at >= ? AND at < ?
            GROUP BY vertical ORDER BY vertical LIMIT ?`,
        ).all(filter.tenantId, canonicalInstant(filter.since), canonicalInstant(filter.until), assertRowLimit('limit', filter.limit)) as TenantBuildUsageRow[];
        this.recordAccess(actor, 'listTenantBuildUsage', { tenantId: filter.tenantId },
          { since: filter.since, until: filter.until, limit: filter.limit }, rows.length);
        return rows;
      },
      summarizeModelUsage: async (actor, window: ModelUsageWindow, marginPercent: number, pricing?: ModelUsagePricing): Promise<ModelUsageSummary> => {
        const rows = this.selectModelUsage({ ...window, order: 'asc' });
        this.recordAccess(actor, 'summarizeModelUsage', { tenantId: window.tenantId ?? null }, window, rows.length);
        return foldModelUsage(rows, { readAt: new Date().toISOString(), ...window, marginPercent, ...pricing });
      },
      setMarkup: async (actor: PlatformActorId, input: MarkupRowInput): Promise<MarkupRow> => {
        const row = newMarkupRow(input, { id: ulid(), now: new Date().toISOString(), actor });
        // The row and its admin row are one directory unit (#2526).
        this.directoryWriteAndAudit(() => {
          this.directory.prepare(MARKUP_INSERT_SQL).run(...markupRecordValues(row));
          return true;
        }, () => this.recordAdmin(actor, 'setMarkup', { tenantId: row.tenantId }, null, row));
        return row;
      },
      listMarkup: async (actor: PlatformActorId, filter?: { tenantId?: TenantId }): Promise<MarkupRow[]> => {
        const records = (filter?.tenantId
          ? this.directory.prepare(MARKUP_SELECT_FOR_TENANT_SQL).all(filter.tenantId)
          : this.directory.prepare(MARKUP_SELECT_SQL).all()) as MarkupScheduleRecord[];
        const rows = markupScheduleOf(records);
        this.recordAccess(actor, 'listMarkup', { tenantId: filter?.tenantId ?? null }, filter ?? null, rows.length);
        return rows;
      },
    };
  }

  /**
   * The directory's own migration path (control-plane.md §7: "the directory
   * becomes a real database, with its own migrations"). It is not a module, so
   * it has no `SqlMigration[]` journal — but a dev directory created before the
   * scope record grew its naming columns must still open. ALTER in what's
   * missing, backfill legacy rows to the same defaults `provisionScope` applies,
   * then add the uniqueness the contract has always claimed ("slug — unique
   * within tenant"). Idempotent: on a fresh directory every column already
   * exists and every UPDATE matches nothing.
   */
  /**
   * Additive column migration for a table that already exists in someone's data
   * directory. `PRAGMA table_info` is available in the pure adapter (the DO adapter
   * has to attempt-and-tolerate instead — see its `ensureDirectoryColumns`).
   */
  /**
   * Move a scope's binding or route (#1722), conditionally: on the binding the caller read, on
   * the erasure epoch its carry read (a NULL epoch, from before the column, is 0) with no reap
   * claimed, and on its copy move still owning a live lease. The move's confirmation commits in
   * the same transaction as the row. False when any condition failed and nothing was written.
   */
  private moveScopeRow(
    set: string, setArgs: (string | null)[], tenantId: TenantId, scopeId: ScopeId,
    cond?: {
      expectedVersionId?: string | null; expectedErasureEpoch?: number; confirmMove?: ScopeCopyMoveConfirmation;
      expectedServing?: ExpectedServing;
    }, audit?: () => void,
    /** Judged first, in the write's own transaction: a throw refuses the move with nothing written. */
    judge?: () => void,
  ): boolean {
    const now = new Date().toISOString();
    return this.directoryWriteAndAudit(() => {
      judge?.();
      const moved = this.directory.prepare(
        `UPDATE scopes SET ${set} WHERE scope_id = ?
         ${cond?.expectedVersionId === undefined ? '' : 'AND vertical_version_id IS ?'}
         ${cond?.expectedErasureEpoch === undefined ? '' : 'AND COALESCE(erasure_epoch, 0) = ? AND reap_claimed_at IS NULL'}
         ${cond?.confirmMove === undefined ? '' : COPY_MOVE_LIVE_PREDICATE}
         ${cond?.expectedServing === undefined ? '' : SERVES_NOW_PREDICATE}`,
      ).run(...setArgs, scopeId,
        ...(cond?.expectedVersionId === undefined ? [] : [cond.expectedVersionId]),
        ...(cond?.expectedErasureEpoch === undefined ? [] : [cond.expectedErasureEpoch]),
        ...(cond?.confirmMove === undefined ? [] : copyMoveLiveParams(cond.confirmMove, now)),
        ...(cond?.expectedServing === undefined ? [] : servesNowParams(cond.expectedServing)));
      if (moved.changes === 0) return false;
      if (cond?.confirmMove) {
        this.directory.prepare(COPY_MOVE_CONFIRM_SQL).run(...copyMoveConfirmParams(cond.confirmMove, tenantId, scopeId, now));
        this.directory.prepare(COPY_BACKFILL_SUPERSEDE_SQL).run(tenantId, scopeId);
      }
      return true;
    }, audit);
  }

  /** The directory effect and its admin row either both commit or both roll back. */
  private directoryWriteAndAudit(write: () => boolean, audit?: () => void): boolean {
    return this.directory.transaction(() => {
      const changed = write();
      if (changed) audit?.();
      return changed;
    })();
  }

  /** #2347: whether a lineage's serving script still runs the version a rebind was judged against. */
  private servesNow(expected: ExpectedServing): boolean {
    return this.directory.prepare(`SELECT 1 FROM verticals WHERE ${SERVES_NOW_CONDITION}`).get(...servesNowParams(expected)) !== undefined;
  }

  private ensureColumn(db: Database.Database, table: string, column: string, ddl: string): boolean {
    // Without case, as SQLite resolves a column name: a restore may have added this column
    // already, untyped and spelled as a newer kernel's dump spelled it (#1883).
    const existing = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(
      (c) => c.name.toLowerCase() === column.toLowerCase(),
    );
    if (existing) return false;
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    } catch (err) {
      // A second opener of the same file can add it between the PRAGMA and here (#2066 review):
      // the column is there, which is all this wanted. The DO's ALTER pass tolerates it the same way.
      if (!/duplicate column name/i.test((err as Error).message)) throw err;
      return false;
    }
    return true;
  }

  /**
   * #1288: `_substrat_schedule_state`, rebuilt with `kind` in its key on a scope db
   * whose table predates the column. The statements are the kernel's, so the DO
   * adapter rebuilds byte-identically, and the detection is the `sqlite_master.sql`
   * read `ensureIdentityKey` already uses — PRAGMA would do here, but not there.
   */
  private ensureScheduleStateKind(db: Database.Database): void {
    this.rebuildIfStale(db, '_substrat_schedule_state', scheduleStateHasKind, SCHEDULE_STATE_REBUILD);
  }

  /**
   * #1745: `_substrat_refusals`, rebuilt to admit a guard row (a nullable `from_state`, plus
   * `guard` and `reason`) on a scope db whose table predates it.
   */
  private ensureRefusalsAdmitGuards(db: Database.Database): void {
    this.rebuildIfStale(db, '_substrat_refusals', refusalsAdmitGuards, REFUSALS_REBUILD);
  }

  /**
   * Run a kernel create-copy-drop-rename `script` over `table` when the stored DDL fails
   * `isCurrent` — the DO adapter's `rebuildIfStale`, so the two rebuild byte-identically.
   */
  private rebuildIfStale(
    db: Database.Database,
    table: string,
    isCurrent: (tableSql: string) => boolean,
    script: string,
  ): void {
    const row = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table) as { sql: string } | undefined;
    if (!row || isCurrent(row.sql)) return;
    // In a transaction, for the reason the kernel constants spell out: create-copy-
    // drop-rename has two intermediate states and BOTH are unrecoverable on the next
    // wake — one dies on the leftover scratch table, one silently orphans the rows
    // behind an empty table `CREATE TABLE IF NOT EXISTS` put back. `db.transaction`
    // nests as a SAVEPOINT, which is what makes this safe on the `loadDump` path too,
    // where the whole replay is already inside one.
    db.transaction(() => execSqlStatements(db, script))();
  }

  /**
   * #1573: run a create-copy-drop-rename against the directory as ONE transaction.
   * `exec` of four statements is four autocommits, and the state between DROP and
   * RENAME is the one to fear: the next open runs the bootstrap first, whose `CREATE
   * TABLE IF NOT EXISTS` puts an EMPTY table of the new shape back, detection then
   * reads that shape and concludes the migration is done — and every copied row stays
   * orphaned in the `_new` table, with nothing ever erroring. Atomic, neither
   * intermediate state is reachable, so there is no recovery path to write (or to
   * leave untested).
   *
   * `db.transaction` nests as a SAVEPOINT, as `ensureScheduleStateKind` (#1571) relies
   * on. Each script leads with `DROP TABLE IF EXISTS <table>_new` to absorb a scratch
   * table arriving from BELOW the transaction (a torn copy of the file) — belt, not the
   * fix. A restore no longer brings one: since #1898 a dump's `_substrat_*_new` is an unbuilt
   * spine table, and refused, and since this rebuild became atomic a consistent dump cannot
   * capture one.
   */
  private rebuildAtomically(script: string): void {
    this.directory.transaction(() => execSqlStatements(this.directory, script))();
  }

  /**
   * Rebuild `_substrat_identities` when it still carries the pre-K-22 global key.
   * A PRIMARY KEY cannot be ALTERed, so this is create-copy-drop-rename.
   *
   * The old shape is detected from `sqlite_master.sql` rather than `PRAGMA table_info`
   * (which reports PK membership but not composition readably), and because the same
   * check works on DO SQLite, where PRAGMA is restricted — so both adapters can use
   * one detection strategy.
   *
   * Rows carry `tenant_id` already, so the copy is lossless: what changes is which
   * columns are unique, not what is stored. Two pools that both issued `123` were
   * previously ONE row (the second link silently ignored); after the rebuild the
   * surviving row keeps its tenant and the other tenant's link can be made again.
   */
  private ensureIdentityKey(): void {
    const row = this.directory
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get('_substrat_identities') as { sql: string } | undefined;
    if (!row || row.sql.includes('PRIMARY KEY (tenant_id, provider, external_id)')) return;
    // #1573: one transaction — see `rebuildAtomically`.
    this.rebuildAtomically(`
      DROP TABLE IF EXISTS _substrat_identities_new;
      CREATE TABLE _substrat_identities_new (
        provider     TEXT NOT NULL,
        external_id  TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        tenant_id    TEXT NOT NULL,
        scope_id     TEXT,
        created_at   TEXT NOT NULL,
        PRIMARY KEY (tenant_id, provider, external_id)
      );
      INSERT OR IGNORE INTO _substrat_identities_new
        (provider, external_id, principal_id, tenant_id, scope_id, created_at)
        SELECT provider, external_id, principal_id, tenant_id, scope_id, created_at
        FROM _substrat_identities;
      DROP TABLE _substrat_identities;
      ALTER TABLE _substrat_identities_new RENAME TO _substrat_identities;
    `);
  }

  /**
   * Drop the admin log's `tenant_id NOT NULL` (K-23). SQLite cannot relax a column
   * constraint in place, so this is the same create-copy-drop-rename the identity key
   * uses, detected the same way — from `sqlite_master.sql`, which works on DO SQLite
   * too. Rows are copied verbatim: the log stays append-only in content, this only
   * widens what a future row may say. The DROP takes every index on the table with it, so
   * the same transaction rebuilds them from the kernel's list (#2064).
   */
  private ensureAdminLogTenantNullable(): void {
    const row = this.directory
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get('_substrat_admin_log') as { sql: string } | undefined;
    if (!row || !/tenant_id TEXT NOT NULL/.test(row.sql)) return;
    // #1573: one transaction — see `rebuildAtomically`.
    this.rebuildAtomically(`
      DROP TABLE IF EXISTS _substrat_admin_log_new;
      CREATE TABLE _substrat_admin_log_new (
        id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        tenant_id TEXT,
        scope_id TEXT,
        vertical TEXT,
        before TEXT,
        after TEXT,
        at TEXT NOT NULL
      );
      INSERT INTO _substrat_admin_log_new
        SELECT id, actor, action, tenant_id, scope_id, vertical, before, after, at
        FROM _substrat_admin_log;
      DROP TABLE _substrat_admin_log;
      ALTER TABLE _substrat_admin_log_new RENAME TO _substrat_admin_log;
      ${ADMIN_LOG_INDEXES_SQL}
    `);
  }

  /**
   * #1572: `_substrat_sweep_runs_intent` with `kind` in it, on a directory whose index
   * predates that. `CREATE UNIQUE INDEX IF NOT EXISTS` matches on the name alone, so the
   * bootstrap cannot do this: on an existing directory it sees the old index and skips,
   * and the schedule/freshness collision the new key refuses stays live for good.
   *
   * Detected from `sqlite_master.sql`, like the table rebuilds above, and replaced as
   * DROP-then-CREATE in one transaction (`rebuildAtomically`). Less rides on that than on
   * a table rebuild — the index holds no rows, and one dropped but not re-created comes
   * back on the next open, because the bootstrap creates it by name — but there is then
   * no committed directory with no dedupe key at all. The CREATE cannot meet a row it
   * refuses: every set of rows unique on (request_id, unit) is unique on the wider key.
   */
  private ensureSweepRunsIntentKind(): void {
    const row = this.directory
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
      .get('_substrat_sweep_runs_intent') as { sql: string } | undefined;
    // None at all (a fresh directory, or one whose index never got built): `applyDirectorySchema`
    // creates it from `DIRECTORY_HELD_UNTIL_COLUMNS` right after the columns.
    if (!row) return;
    if (sweepRunsIntentHasKind(row.sql)) return;
    this.rebuildAtomically(`
      DROP INDEX IF EXISTS _substrat_sweep_runs_intent;
      ${SWEEP_RUNS_INTENT_INDEX}
    `);
  }

  /**
   * #2732: `_substrat_connections_live_account` re-keyed on the owner, DROP-then-CREATE in one
   * transaction as `ensureSweepRunsIntentKind` does, so no committed directory is left without a
   * live key. The CREATE meets no row it refuses: every existing row has no owner.
   */
  private ensureConnectionsLiveIndex(): void {
    const row = this.directory
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
      .get('_substrat_connections_live_account') as { sql: string } | undefined;
    // None at all: created from `DIRECTORY_HELD_UNTIL_COLUMNS` right after the columns, as above.
    if (!row) return;
    if (connectionsLiveIndexHasOwner(row.sql)) return;
    this.rebuildAtomically(`
      DROP INDEX IF EXISTS _substrat_connections_live_account;
      ${CONNECTIONS_LIVE_INDEX}
    `);
  }

  private ensureDirectoryColumns(): void {
    this.ensureIdentityKey();
    this.ensureAdminLogTenantNullable();
    // The pre-account-aware live-uniqueness index: superseded by
    // _substrat_connections_live_account (created in the bootstrap DDL), which
    // adds the external-account leg so one tenant can hold the same provider
    // under several accounts. Existing data always satisfies the wider key.
    this.directory.exec('DROP INDEX IF EXISTS _substrat_connections_live');
    this.ensureColumn(this.directory, '_substrat_admin_log', 'caused_by', 'caused_by TEXT');
    // #977: after the rebuild above, like `caused_by`.
    this.ensureColumn(this.directory, '_substrat_admin_log', 'on_behalf_of', 'on_behalf_of TEXT');
    // #2860: the same person, on the access log's rows.
    this.ensureColumn(this.directory, '_substrat_access_log', 'on_behalf_of', 'on_behalf_of TEXT');
    // #1172: which version this scope's provision hook last ran against. Null on every
    // existing row, which reads as "unknown, reconcile once" rather than "up to date".
    this.ensureColumn(this.directory, 'scopes', 'provisioned_version_id', 'provisioned_version_id TEXT');
    // #2185: the version whose reconcile finished its retirements here. Null on every existing
    // row, which reads as "not finished": the sweep reconciles each such install once more.
    this.ensureColumn(this.directory, 'scopes', 'retirements_finished_version_id', 'retirements_finished_version_id TEXT');
    // #2184: null on every existing row, which reads as unknown (the sweep reconciles it once more).
    this.ensureColumn(this.directory, 'scopes', 'bound_shapes', 'bound_shapes TEXT');
    this.ensureColumn(this.directory, 'scopes', 'erasure_epoch', 'erasure_epoch INTEGER');
    this.ensureColumn(this.directory, 'scopes', 'reap_claimed_at', 'reap_claimed_at TEXT');
    this.ensureColumn(this.directory, 'scopes', 'stores_fenced_at', 'stores_fenced_at TEXT');
    // #2993: null on every existing row, which reads as 'home', the one type a scope had before.
    this.ensureColumn(this.directory, 'scopes', 'scope_type', 'scope_type TEXT');
    // K-67: the sign-in a scope's instance was delivered. The router that reads it is the hosted one, so
    // this host records none (`HostAdmin.recordScopeSignIn` is optional); the columns keep the two
    // directories one schema (`lint:spine-ddl`).
    this.ensureColumn(this.directory, 'scopes', 'sign_in_issuer', 'sign_in_issuer TEXT');
    this.ensureColumn(this.directory, 'scopes', 'sign_in_client_id', 'sign_in_client_id TEXT');
    // #3530 step 4: an environment's own serving script, NULL on every row (no script of its own).
    // Written out, not looped over the kernel's list: lint:spine-ddl reads each call.
    this.ensureColumn(this.directory, 'app_environments', 'serving_ref', 'serving_ref TEXT');
    this.ensureColumn(this.directory, 'app_environments', 'serving_version_id', 'serving_version_id TEXT');
    this.ensureColumn(this.directory, 'app_environments', 'serving_do_classes', 'serving_do_classes TEXT');
    this.ensureColumn(this.directory, 'app_environments', 'serving_migration_tag', 'serving_migration_tag TEXT');
    this.ensureColumn(this.directory, 'app_environments', 'serve_claim', 'serve_claim TEXT');
    this.ensureColumn(this.directory, 'app_environments', 'serve_claimed_until', 'serve_claimed_until TEXT');
    // #3530 step 6: the environment's choice of outside effects; NULL reads as `none`.
    this.ensureColumn(this.directory, 'app_environments', 'effects', 'effects TEXT');
    // D-83 with K-65: the scripts a listed app's environment left for a newer major; NULL reads as none.
    this.ensureColumn(this.directory, 'app_environments', 'earlier_majors', 'earlier_majors TEXT');
    // D-83 (#3530): the recordings an environment's calls to an app with no pair are answered from; NULL reads as none.
    this.ensureColumn(this.directory, 'app_environments', 'peer_recordings', 'peer_recordings TEXT');
    this.ensureColumn(this.directory, 'app_environments', 'peer_pairs', 'peer_pairs TEXT');
    // D-83 (#3530): the settings an environment holds of its own; NULL reads as none.
    this.ensureColumn(this.directory, 'app_environments', 'settings', 'settings TEXT');
    // D-93 Q3: the connector recordings an environment holds; NULL reads as none.
    this.ensureColumn(this.directory, 'app_environments', 'connector_recordings', 'connector_recordings TEXT');
    // App contracts step 5: the contracts a contract binding was made for (a JSON list); NULL on a peer or people binding.
    this.ensureColumn(this.directory, 'peer_bindings', 'contracts', 'contracts TEXT');
    // K-63: 1 where the tenant bound the target as the caller's people master; NULL on every other row and
    // on every row written before it. Nothing here rewrites a row: the people-binding backfill records them.
    this.ensureColumn(this.directory, 'peer_bindings', 'people', 'people INTEGER');
    // §4.8's grace-window timestamp on tenants (mirrors scopes' archived_at).
    this.ensureColumn(this.directory, 'tenants', 'deleting_at', 'deleting_at TEXT');
    this.ensureColumn(
      this.directory,
      'tenants',
      'provisioned_by_tenant',
      'provisioned_by_tenant TEXT REFERENCES tenants(tenant_id)',
    );
    // D-88's serving ceiling: when the tenant's payer's hold lapses (NULL = serving).
    this.ensureColumn(this.directory, 'tenants', 'serving_held_until', 'serving_held_until TEXT');
    this.ensureColumn(this.directory, 'tenants', 'serving_checked_at', 'serving_checked_at TEXT');
    this.ensureColumn(this.directory, 'tenants', 'serving_notice', 'serving_notice TEXT');
    // §4.7 custom-hostname issuance: CF's hostname id + the DNS records to publish (JSON).
    this.ensureColumn(this.directory, 'hostnames', 'custom_hostname_id', 'custom_hostname_id TEXT');
    this.ensureColumn(this.directory, 'hostnames', 'validation_records', 'validation_records TEXT');
    // K-21's tombstone on tenant-level tuples (membership lives here).
    this.ensureColumn(this.directory, '_substrat_tenant_tuples', 'revoked_at', 'revoked_at TEXT');
    // #2444: old role rows keep NULL and retain the key-only platform door decision.
    this.ensureColumn(this.directory, '_substrat_roles', 'holder', 'holder TEXT');
    // #3321: a line counting something other than tokens; NULL on every token line.
    this.ensureColumn(this.directory, '_substrat_model_usage', 'unit', 'unit TEXT');
    this.ensureColumn(this.directory, '_substrat_model_usage', 'quantity', 'quantity INTEGER');
    // #3175: the foundation version a store-driver release brings; NULL on every older approval.
    this.ensureColumn(this.directory, 'store_driver_approvals', 'foundation', 'foundation INTEGER');
    // builder-plane.md Phase 1b: who owns a vertical (NULL = platform-owned).
    this.ensureColumn(this.directory, 'verticals', 'owner_tenant', 'owner_tenant TEXT');
    this.ensureColumn(this.directory, 'verticals', 'env_spec', 'env_spec TEXT');
    // marketplace-publish.md §3: registry-driven install metadata (one JSON blob).
    this.ensureColumn(this.directory, 'verticals', 'install_spec', 'install_spec TEXT');
    this.ensureColumn(this.directory, 'verticals', 'listed', 'listed INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn(this.directory, 'verticals', 'publish_requested_at', 'publish_requested_at TEXT');
    this.ensureColumn(this.directory, 'verticals', 'installs_blocked', 'installs_blocked INTEGER NOT NULL DEFAULT 0');
    // #412: the tenant-provisioner capability — a staff grant on the registry row.
    this.ensureColumn(this.directory, 'verticals', 'tenant_provisioner', 'tenant_provisioner INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn(this.directory, 'verticals', 'email_sender', 'email_sender INTEGER NOT NULL DEFAULT 0');
    // D-94: the scope a scope builder's push registered the app for.
    this.ensureColumn(this.directory, 'verticals', 'built_for_scope', 'built_for_scope TEXT');
    // #3358: the owner's Workers trace rates.
    this.ensureColumn(this.directory, 'verticals', 'trace_sampling', 'trace_sampling REAL');
    this.ensureColumn(this.directory, 'verticals', 'preview_trace_sampling', 'preview_trace_sampling REAL');
    // #286: the stable serving script + what the next in-place upload diffs against.
    this.ensureColumn(this.directory, 'verticals', 'serving_ref', 'serving_ref TEXT');
    this.ensureColumn(this.directory, 'verticals', 'serving_version_id', 'serving_version_id TEXT');
    this.ensureColumn(this.directory, 'verticals', 'serving_do_classes', 'serving_do_classes TEXT');
    this.ensureColumn(this.directory, 'verticals', 'serving_migration_tag', 'serving_migration_tag TEXT');
    // K-65 (#3539 part 2): the earlier majors still served beside the current one.
    this.ensureColumn(this.directory, 'verticals', 'earlier_majors', 'earlier_majors TEXT');
    this.ensureColumn(this.directory, 'vertical_versions', 'manifest_json', 'manifest_json TEXT');
    // Push provenance (git CI vs a terminal) — null for a pre-tracking push.
    this.ensureColumn(this.directory, 'vertical_versions', 'origin_json', 'origin_json TEXT');
    // #1764's `migration_count` and `migrations_split` are added in `ensureDirectorySchema`,
    // BEFORE the DDL, because `VERSION_MIGRATIONS_DDL` indexes one of them.
    // #33: the SKU flag learns to express a plan. All nullable — a legacy row
    // reads as a perpetual boolean flag, exactly its pre-widening semantics.
    for (const [col, ddl] of [
      ['expires_at', 'expires_at TEXT'],
      ['quota', 'quota INTEGER'],
      ['plan', 'plan TEXT'],
      ['granted_at', 'granted_at TEXT'],
      ['granted_by', 'granted_by TEXT'],
    ] as const) {
      this.ensureColumn(this.directory, '_substrat_entitlements', col, ddl);
    }
    // The signals `version` stamp (#1231): a directory created before the column
    // must still open, and an old row's NULL reads as "predates the stamp".
    this.ensureColumn(this.directory, '_substrat_ops_failures', 'version', 'version TEXT');
    // The error shape (#1233): who refused + the taxonomy code, on a directory that predates them.
    this.ensureColumn(this.directory, '_substrat_ops_failures', 'origin', 'origin TEXT');
    this.ensureColumn(this.directory, '_substrat_ops_failures', 'code', 'code TEXT');
    // #1233: the grouping key + its exemplar-walk index — created only after the
    // column exists on every path, the sweep-runs pattern.
    this.ensureColumn(this.directory, '_substrat_ops_failures', 'fingerprint', 'fingerprint TEXT');
    // #1236: the regression's version pair, on a directory whose issues table predates it.
    this.ensureColumn(this.directory, '_substrat_issues', 'last_version', 'last_version TEXT');
    this.ensureColumn(this.directory, '_substrat_issues', 'resolved_version', 'resolved_version TEXT');
    // #1632: whose exemplar `last_message` is. Backfilled once, as the columns arrive, from
    // the retained ops-failure rows that prove it; every other row stays unknown. The columns
    // and the backfill commit together because this whole pass is `ensureDirectorySchema`'s
    // one transaction: the backfill's gate is "this call added the column", so a column
    // committed ahead of a backfill that then failed would read as migrated for good.
    this.ensureColumn(this.directory, '_substrat_issues', 'last_tenant_id', 'last_tenant_id TEXT');
    if (this.ensureColumn(this.directory, '_substrat_issues', 'last_owner_kind', 'last_owner_kind TEXT')) {
      this.directory.exec(ISSUE_EXEMPLAR_OWNER_BACKFILL_SQL);
    }
    this.directory.exec(
      'CREATE INDEX IF NOT EXISTS _substrat_ops_failures_fingerprint ON _substrat_ops_failures (fingerprint, id)',
    );
    // #1232: the drained batch's dedupe key, on a directory created before it. The
    // unique index rides here too — created after the column exists on every path.
    this.ensureColumn(this.directory, '_substrat_sweep_runs', 'request_id', 'request_id TEXT');
    this.ensureColumn(this.directory, '_substrat_sweep_runs', 'event_type', 'event_type TEXT');
    this.ensureColumn(this.directory, '_substrat_sweep_runs', 'observed_at', 'observed_at TEXT');
    this.ensureColumn(this.directory, '_substrat_sweep_runs', 'platform_requests', 'platform_requests TEXT');
    this.ensureSweepRunsIntentKind();
    // #2732: the connection's owner, and the live key re-made to include it. Null on every
    // existing row, which is a tenant-owned connection, keyed exactly as before.
    this.ensureColumn(this.directory, '_substrat_connections', 'owner_scope_id', 'owner_scope_id TEXT');
    this.ensureConnectionsLiveIndex();
    // #2614: the outside connector release a connection chose. Null on every existing row, which runs
    // the connector compiled into the platform.
    this.ensureColumn(this.directory, '_substrat_connections', 'release_digest', 'release_digest TEXT');
    const existing = new Set(
      (this.directory.prepare('PRAGMA table_info(scopes)').all() as { name: string }[]).map(
        (c) => c.name,
      ),
    );
    for (const [column, ddl] of [
      ['parent_scope_id', 'parent_scope_id TEXT'],
      ['slug', 'slug TEXT'],
      ['kind', 'kind TEXT'],
      ['name', 'name TEXT'],
      ['vertical', 'vertical TEXT'],
      ['vertical_version_id', 'vertical_version_id TEXT'],
      ['migration_failed_version', 'migration_failed_version TEXT'],
      ['migration_error', 'migration_error TEXT'],
      ['migration_attempts', 'migration_attempts INTEGER NOT NULL DEFAULT 0'],
      ['migration_last_attempt_at', 'migration_last_attempt_at TEXT'],
      ['forked_from', 'forked_from TEXT'],
      ['forked_at', 'forked_at TEXT'],
      ['expires_at', 'expires_at TEXT'],
      ['serving_ref', 'serving_ref TEXT'],
      ['archived_at', 'archived_at TEXT'],
      ['archived_from_status', 'archived_from_status TEXT'],
    ] as const) {
      if (!existing.has(column)) this.directory.exec(`ALTER TABLE scopes ADD COLUMN ${ddl}`);
    }
    for (const stmt of LEGACY_SCOPE_ROWS_BACKFILL) this.directory.exec(stmt);
    // #2501: an ownership period for every vertical registered before the history existed.
    this.directory.exec(VERTICAL_OWNERS_BACKFILL);
    // Created after the backfill: a UNIQUE index over NULL slugs would permit the
    // duplicates it exists to forbid (SQLite treats NULLs as distinct).
    //
    // PARTIAL on the live statuses: an `archived` scope (a deleted app) and a `reaped`
    // one keep their directory row as a tombstone but release their name (§4.4), so the
    // slug must be reclaimable while the row survives — matching the CF adapter, which
    // has no unique index and gates on the same pre-check. A full index would let the
    // tombstone block the reuse the contract intends. DROP-then-create so a DB carrying
    // the old full index (an escrow/self-host file) is migrated to the partial one.
    this.directory.exec('DROP INDEX IF EXISTS scopes_tenant_slug');
    this.directory.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS scopes_tenant_slug ON scopes (tenant_id, slug) " +
        "WHERE status NOT IN ('archived', 'reaped')",
    );
    this.directory.exec('CREATE UNIQUE INDEX IF NOT EXISTS tenants_slug ON tenants (slug)');
    this.directory.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS orgs_tenant_slug ON orgs (tenant_id, slug)',
    );
  }

  private loadRoles(): void {
    const rows = this.directory
      .prepare('SELECT tenant_id, role_key, permissions, source, holder FROM _substrat_roles')
      .all() as { tenant_id: string; role_key: string; permissions: string; source: string; holder: 'person' | 'system' | null }[];
    for (const r of rows) {
      this.roles.set(`${r.tenant_id}/${r.role_key}`, {
        key: r.role_key,
        permissions: JSON.parse(r.permissions),
        source: r.source,
        holder: r.holder ?? undefined,
      } as RoleDefinition);
    }
  }

  // -------------------------------------------------------------------------

  /**
   * `subject` decides BOTH the permission check and the event actor, so the two
   * can never disagree about who acted (#97). `overrideActor` remains for the
   * system-actor path, where the acting module is the honest answer.
   */
  /** The context a consumer or an import runs in: no operation, and the delivery it is for (#2055). */
  private deliveryContext(
    rt: ScopeRuntime,
    subject: CheckSubject,
    overrideActor: { system: string } | undefined,
    delivery: ConsumerDelivery,
  ): OperationContext {
    return this.operationContext(rt, subject, overrideActor, undefined, undefined, undefined, [], undefined, delivery);
  }

  private operationContext(
    rt: ScopeRuntime,
    subject: CheckSubject,
    overrideActor?: { system: string },
    /** #458: per-invoke tally of `ctx.requestPlatform` calls; absent for consumer dispatch. */
    signals?: { platformRequests: number } & TransitionTally,
    /**
     * K-42: the session this operation is running under, if any. Read here and
     * nowhere module code can reach — a vertical that could see it could branch
     * on it, and "hide this row when support is looking" is the one behaviour
     * this whole feature exists to make impossible.
     */
    impersonation?: ImpersonationSession,
    /**
     * #1231: the exact `invoke()` string this context runs on behalf of — stamped
     * onto every event it emits. Absent for consumer dispatch: a consumer runs on
     * behalf of no operation, and the emitted row's NULL says so.
     */
    operation?: string,
    /**
     * #1672: the secrets `ctx.capabilities.mint` hands out during this invocation. The
     * stub owns the array (it withholds them from the idempotency recording); this
     * context appends to it and holds `ctx.sql`, `ctx.emit` and `ctx.requestPlatform` to
     * it — the tripwire that catches a module persisting one by accident (not a boundary
     * against one that means to; see `assertNoSecret`).
     */
    minted: string[] = [],
    /**
     * #1672: the instant to stamp, when the caller already read one. The exchange passes the
     * instant its row write used, so the `capability.exercised` event's `occurredAt` and the
     * row's `last_used_at` are the same value — a second clock read could disagree.
     */
    at: Instant = this.clock(),
    /** #2055: the delivery a consumer's or an import's context runs for; absent otherwise. */
    delivery?: ConsumerDelivery,
    /**
     * #119: keys this context's checks refuse whatever the subject holds — a module's
     * purge-only keys, outside the purge sweep's own invoke (`purgeOnlyKeysOf`).
     */
    withheld?: ReadonlySet<string>,
    /** #2387: where this invocation's checks are counted; absent where nothing reads the count. */
    checks?: CheckTally,
    /** K-61: the person's verified address, from `getScope` alone. */
    verifiedEmail: string | null = null,
    /** #3161: a delegated call's ceiling — keys outside it are refused like `withheld`. */
    ceiling?: ReadonlySet<string>,
    /**
     * #3176: the delegation this invocation was made under, stamped on every event it emits
     * (sub-transactions and the kernel's own events included). Only `getScope`'s stub passes
     * one, so a consumer's, a schedule's or an import's context never carries it.
     */
    delegation?: ScopeDelegation,
    /**
     * Process v0: the pass this invoke is a step of (`process.ts`), which alone may write the entity
     * its run holds. Only a process pass's stub passes one, and the scope verifies its lease.
     */
    processPass?: ProcessPass,
    /** Process holds: where this invocation's answers to a process count their rows (`watchHeldTarget`). */
    answers?: ProcessAnswerTally,
  ): OperationContext {
    // For a connection, system, capability or peer-vertical subject this carries THAT id so
    // the type holds — it is not a person, and the event actor below says what it is instead.
    const principal = subject.id as PrincipalId;
    // D-96 (#3436): the roles a person holds for this one call, read from this scope's definitions.
    const carried = delegation?.roles;
    const checker = carried !== undefined && carried.length > 0 && subject.kind === 'principal'
      ? withCallRoles(this.checker, { principal: subject.id, scopeId: rt.scopeId }, () =>
          callRolesOf(carried, (key) => this.roles.get(`${rt.tenantId}/${key}`)))
      : this.checker;
    const relations = this.relations;
    const searchPlans = this.searchPlans;
    const listPlans = this.listPlans;
    const statePlans = this.statePlans;
    // K-34: the checks that passed in THIS operation. The context is created per invoke
    // (see buildStub), so this accumulates one operation's authorizations; `emit` snapshots
    // whatever has passed up to that point. A system/override actor is unconditionally
    // allowed, so its checks are not authorizations and are not recorded.
    const passed: EventAuthorization[] = [];
    // K-42: the two-actor stamp, computed once per operation. Every record this
    // operation writes about who did what carries it; nothing module code passes
    // can add it, change it or drop it.
    const stamp = impersonation ? impersonationStampOf(impersonation) : undefined;
    // #3176: the app acting for the person, computed once on the same terms.
    const delegationStamp = delegation ? delegationStampOf(delegation) : undefined;

    /**
     * The operation's instant (#812), read ONCE when the context is built.
     *
     * Everything the operation stamps — its own rows via `ctx.now()`, the
     * `occurredAt` on every event it emits, the `requested_at` on every platform
     * intent it enqueues — comes from here, so a row and the event announcing it
     * can never disagree about when. Reading the clock per-call would have made
     * `ctx.now()` deterministic only in the sense that each reading is separately
     * unpredictable.
     */

    /**
     * The scope host's half of `ctx.atomic` (#770) — everything else is the
     * kernel's (`createAtomic`). SQLite gives us savepoints, which nest inside
     * the operation's `BEGIN IMMEDIATE` and roll back independently.
     *
     * `ROLLBACK TO` does not pop the savepoint, so the `RELEASE` after it is
     * what keeps the stack balanced. It runs in its own try: if the enclosing
     * transaction has been aborted outright (`SQLITE_FULL`, `SQLITE_BUSY`, an
     * explicit `ON CONFLICT ROLLBACK`) the unwind fails too, and the caller is
     * far better served by the ORIGINAL error than by the one raised while
     * trying to recover from it.
     */
    const runSub: RunSub = async (depth, fn) => {
      const name = `substrat_sub_${depth}`;
      rt.db.exec(`SAVEPOINT ${name}`);
      let out: unknown;
      try {
        out = await fn();
      } catch (err) {
        try {
          rt.db.exec(`ROLLBACK TO ${name}`);
          rt.db.exec(`RELEASE ${name}`);
        } catch {
          /* the transaction itself is gone; the original error is the useful one */
        }
        throw err;
      }
      rt.db.exec(`RELEASE ${name}`);
      return out as never;
    };

    // Lifted out of the object literal so `grant` can reuse it: a delegation
    // check has to be the SAME check the operation itself passes, or the two
    // could disagree about what the caller holds.
    const decideUncounted: OperationContext['check'] = async (unparsed, entity?) => {
      // #1642: parsed before the override actor's early return, which never reaches
      // the checker — a cast key would otherwise become that path's proof relation.
      const permission = assertPermissionKey(unparsed);
      if (withheld?.has(permission) || outsideCeiling(ceiling, permission)) {
        return { allowed: false as const, checked: permission, node: { tenantId: rt.tenantId, scopeId: rt.scopeId } };
      }
      if (overrideActor) {
        return {
          allowed: true as const,
          proof: [
            {
              subject: objectRef.parse(
                `system:${overrideActor.system.replace(/[^a-zA-Z0-9_.-]/g, '-')}`,
              ),
              relation: `granted:${permission}`,
              object: objectRef.parse(`scope:${rt.scopeId}`),
            },
          ],
        };
      }
      const decision = await checker.check(
        subject,
        permission,
        { tenantId: rt.tenantId, scopeId: rt.scopeId },
        entity,
      );
      if (decision.allowed) {
        const grant = grantRefFromProof(permission, decision.proof);
        const entry: EventAuthorization = grant ? { permission, grant } : { permission };
        if (!passed.some((p) => p.permission === entry.permission && p.grant === entry.grant)) {
          passed.push(entry);
        }
      }
      return decision;
    };
    // #2387: every check this context makes is counted, the kernel's own verbs' included.
    const decideCheck = checks ? countChecks(decideUncounted, checks) : decideUncounted;
    // #2358: the same check, recorded. It reads the decision `decideCheck` already made and
    // changes nothing about it; the explanation of a refusal (which roles would have allowed it,
    // which the caller holds) is gathered only when a sink is installed.
    // Only inside a call that has an id on the runtime: a background delivery's fresh id would
    // open a trace nothing ever ends.
    const trace = invocationTrace(rt.invocationId);
    const runCheck: OperationContext['check'] = trace
      ? async (unparsed, entity?) => {
          const started = trace.now();
          const decision = await decideCheck(unparsed, entity);
          // Taken before the explanation below, which reads the role table and the checker's
          // holdings: the step times the check, not the work of describing a refusal.
          const durationMs = Math.max(0, Math.round(trace.now() - started));
          let requires: string[] = [];
          let callerHas: string[] = [];
          if (!decision.allowed) {
            try {
              const prefix = `${rt.tenantId}/`;
              requires = [...this.roles.entries()]
                .filter(([key, role]) => key.startsWith(prefix) && role.permissions.includes(decision.checked))
                .map(([, role]) => role.key);
              // On one entity, a grant on that entity would also have allowed it: say so, so the
              // trace does not point at assigning a role when the missing piece is a grant.
              if (entity) requires.push(`grant:${decision.checked}@${entityString(entity)}`);
              if (subject.kind === 'principal' && this.checker.holdings) {
                const held = await this.checker.holdings(asPrincipal(subject.id), { tenantId: rt.tenantId, scopeId: rt.scopeId });
                callerHas = [
                  ...held.roles,
                  ...held.granted.filter((p) => p === decision.checked).map((p) => `grant:${p}`),
                  ...held.narrowed
                    .filter((n) => n.permission === decision.checked)
                    .map((n) => `grant:${n.permission}@${entityString(n.entity)}`),
                ];
              }
            } catch {
              /* an explanation that cannot be gathered is left empty, never an error */
            }
          }
          trace.step({
            type: 'check',
            permission: decision.allowed ? String(unparsed) : decision.checked,
            entity: entityString(entity),
            allowed: decision.allowed,
            decidedBy: decision.allowed ? decidedByOf(decision.proof) : null,
            requires,
            callerHas,
            durationMs,
          });
          return decision;
        }
      : decideCheck;

    // #2430: the answer a person's door would give — a role carrying a reserved key is refused.
    const runCanAssign: OperationContext['canAssign'] = async (roleKey) => {
      this.refuseReservedRole(rt.tenantId, roleKey, 'person');
      return this.assignmentBound(subject, rt.tenantId, rt.scopeId, roleKey, ceiling);
    };

    // ctx.emit's writer, and the kernel's own events' (#1864): one path to the outbox, with the
    // reserved-type refusal applied to module code only. Never handed to module code as-is.
    const writeEvent = (event: DomainEventInput, author: 'module' | 'kernel'): void => {
      assertImpersonationWrites(impersonation, 'ctx.emit');
      const input = domainEventInput.parse(event);
      // #1864: a kernel-authored type is the kernel's to write — module code cannot forge one.
      if (author === 'module') assertModuleEmittableType(input.type);
      else assertKernelAuthoredType(input.type); // a new kernel event must join the reserved set
      // #1672: the COMPLETE parsed event — entity id, type and subject as well as payload.
      assertNoSecret('ctx.emit', input, minted);
      // Process v0: a write announcing itself on an entity a process holds is refused, unless it is
      // that process's own step or an operation the holding run admits.
      refuseHeldEntity(spineSql(rt.db), input.entity, at, processPass, operation);
      const full = domainEvent.parse({
        ...input,
        // #956: from the operation's instant, not the wall clock. `ORDER BY id`
        // is how the outbox and every timeline page, so an id whose timestamp
        // disagreed with its own `occurredAt` sorted the log by a clock nothing
        // else in the operation used.
        id: eventId.parse(rt.mintEventId(Date.parse(at))),
        occurredAt: at,
        tenantId: rt.tenantId,
        scopeId: rt.scopeId,
        actor: overrideActor ?? actorOf(subject),
        ...(passed.length ? { authorization: passed.map((p) => ({ ...p })) } : {}),
        ...(stamp ? { impersonation: stamp } : {}),
        ...(delegationStamp ? { delegation: delegationStamp } : {}),
        // #1231: kernel-stamped like the two above — `domainEventInput.parse`
        // already stripped anything module code tried to smuggle under this key.
        ...(operation ? { operation } : {}),
      });
      rt.db
        .prepare(
          `INSERT INTO _substrat_outbox
             (id, type, schema_version, occurred_at, tenant_id, scope_id, actor,
              entity_type, entity_id, pii_class, subject_id, authorization,
              impersonation, delegation, operation, version, caused_by, invocation_id, trace_id, entity_seq, payload)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${ENTITY_SEQ_SQL}, ?)`,
        )
        .run(
          full.id,
          full.type,
          full.schemaVersion,
          full.occurredAt,
          full.tenantId,
          full.scopeId,
          JSON.stringify(full.actor),
          full.entity.entityType,
          full.entity.entityId,
          full.piiClass,
          full.subjectId ?? null,
          full.authorization ? JSON.stringify(full.authorization) : null,
          full.impersonation ? JSON.stringify(full.impersonation) : null,
          full.delegation ? JSON.stringify(full.delegation) : null,
          full.operation ?? null,
          // #1242: host configuration, not envelope data — the version is a fact
          // about the process, so it never rides `DomainEvent` for module code to
          // branch on; it exists for the observability joins the column serves.
          this.versionId,
          // #1237: the delivery this context was built for, if any — passed in, never read
          // off the runtime or the host (#2055). A fact about the surrounding dispatch,
          // never envelope data module code could set or branch on.
          delivery?.causedBy ?? null,
          // #1237: a fact about the surrounding CALL, like the version above — never
          // envelope data module code could set or branch on.
          rt.invocationId,
          // §11: the call's trace, a fact about the call like the invocation above.
          rt.traceId,
          // K-75: the event's place in its entity's own stream.
          ...entitySeqParams(full.entity),
          full.payload === undefined ? null : JSON.stringify(full.payload),
        );
      // #2358: type and entity only; the payload stays out of the trace.
      trace?.step({ type: 'emit', eventType: full.type, entity: `${full.entity.entityType}:${full.entity.entityId}` });
    };
    // #2192: the call's invocation id, one reader for `ctx.log` and `ctx.requestId`.
    const requestIdNow = (): string | null => rt.invocationId ?? delivery?.invocationId ?? null;
    const seen = <T>(rows: T[]): T[] => {
      if (rt.rowTally) rt.rowTally.rows += rows.length;
      return rows;
    };
    const ctxRef: OperationContext = {
      tenantId: rt.tenantId,
      scopeId: rt.scopeId,
      principal,
      pageContinuation: (list, query) => visibleContinuation(
        this.continuationStore(rt.scopeId, impersonation?.mode !== 'read-only' && this.isPrimaryInDirectory(rt.scopeId)),
        { scopeId: rt.scopeId, principal: `${subject.kind}:${subject.id}`, operation: operation ?? 'kernel', list, query },
        () => Date.parse(this.clock()),
        () => ctxRef.log.info('legacy filtered-list cursor accepted', { list }),
        impersonation?.mode !== 'read-only' && this.isPrimaryInDirectory(rt.scopeId),
      ),
      // #2358: the outermost layer, so a statement refused by a guard below is recorded too.
      sql: tracedSql(
        guardSecrets(
          guardSqlLimits(
            scopedSql(
              rt.db,
              true,
              statefulTablesOf(statePlans),
              // #119 / #2090: after runtime DDL, inside this operation's transaction, what the kernel
              // derived onto any table is repaired — and a lost state column fails the operation.
              derivesAnything(this.derivedPlans(rt.scopeId))
                ? () => afterRuntimeDdl(spineSql(rt.db), (ddl) => execSqlStatements(rt.db, ddl), this.derivedPlans(rt.scopeId))
                : undefined,
              seen,
            ),
          ),
          minted,
        ),
        trace,
        (text) => redactSecretText(text, minted),
        (value) => redactSecrets(value, minted),
      ),
      now: () => at,
      // #1746/#1747: the host stamps who and where; module code supplies only the template
      // and its fields. The invocation id is read per call — it is set for the duration of
      // the actor task this context runs in.
      log: moduleLog(
        {
          tenantId: rt.tenantId,
          scopeId: rt.scopeId,
          operation: operation ?? null,
          invocationId: requestIdNow,
          // A consumer runs under the system override, so it logs as `system`.
          principalKind: overrideActor ? 'system' : subject.kind,
          // The string-safe redaction: `redactSecrets` parses its serialization back, and a
          // log's text is not JSON.
          redact: (text) => redactSecretText(text, minted),
          // #2762: counted only inside an `invoke` (and the tail it runs inline).
          onLine: () => {
            if (rt.logTally) rt.logTally.logLines += 1;
          },
        },
        trace
          ? (line) => {
              trace.step({ type: 'log', level: line.level, message: line.message });
              this.logSink(line);
            }
          : this.logSink,
      ),
      // #2192: the same id the log lines carry.
      get requestId() {
        return requestIdNow();
      },
      verifiedEmail,
      // K-63: the platform's profile copy, read for this scope only, through the one kernel function.
      personProfile: (person: PrincipalId) =>
        readPersonProfile(this.personProfiles, { tenantId: rt.tenantId, scopeId: rt.scopeId, principal: person }),
      emit: (event: DomainEventInput) => writeEvent(event, 'module'),
      requestPlatform: (request: PlatformRequestInput): PlatformRequestId => {
        assertImpersonationWrites(impersonation, 'ctx.requestPlatform');
        const input = platformRequestInput.parse(request);
        // #1672: the COMPLETE parsed request — its `kind` is persisted as surely as its payload.
        assertNoSecret('ctx.requestPlatform', input, minted);
        // #1474: a platform-authored kind (`sweep-runs`) is the platform's to enqueue, never
        // module code's — its drain handler writes schedule verdicts the dashboard trusts.
        assertModuleEnqueueableKind(input.kind);
        // Backpressure (platform-intents.md): refuse when the scope already holds too many pending
        // intents, so a stuck or runaway vertical cannot flood the platform drain. B18: a scope whose
        // intents its broker owns has the broker's back-pressure instead, and refuses at nothing: the
        // drain reads its pending intents in pages (#4183), so no read grows with them.
        const payloadText = JSON.stringify(input.payload ?? null);
        const requestedByText = JSON.stringify(overrideActor ?? actorOf(subject));
        const stampText = stamp ? JSON.stringify(stamp) : null;
        if (!this.intentCapsLiftedFor(rt)) {
          const pending = (
            rt.db
              .prepare(`SELECT COUNT(*) AS c FROM _substrat_platform_requests WHERE status = 'pending'`)
              .get() as { c: number }
          ).c;
          assertPlatformRequestRoom(pending);
        }
        const id = platformRequestId.parse(rt.mintIntentId());
        rt.db
          .prepare(
            `INSERT INTO _substrat_platform_requests
               (id, kind, payload, requested_by, impersonation, status, attempts, requested_at)
             VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`,
          )
          .run(
            id,
            input.kind,
            payloadText,
            requestedByText,
            stampText,
            at,
          );
        if (signals) signals.platformRequests += 1;
        return id;
      },
      // The read half of `requestPlatform` (#618) — this scope's own journal, so no tenancy
      // predicate is needed or possible: the runtime IS the scope.
      platformRequests: (filter?: PlatformRequestFilter): PlatformRequestEntry[] => {
        const q = platformRequestHistoryQuery(filter);
        return (rt.db.prepare(q.sql).all(...q.params) as PlatformRequestRawRow[]).map(
          platformRequestOf,
        );
      },
      // #901. This scope's own spine, so no tenancy predicate is needed or
      // possible — the runtime IS the scope. The version is the last event's
      // ULID; `null` means nothing has ever been emitted about the entity,
      // which is distinct from the entity not existing (nothing here knows).
      versionOf: (entity: EntityRef): EntityVersion | null => {
        const q = entityVersionQuery(entity);
        return entityVersionOf(
          rt.db.prepare(q.sql).all(...q.params) as EntityVersionRow[],
        );
      },
      check: runCheck,
      grantedEntities: async (unparsed, entityType, options) => {
        const permission = assertPermissionKey(unparsed);
        return grantedEntitiesForContext(
          checker, subject, permission, { tenantId: rt.tenantId, scopeId: rt.scopeId },
          entityType, options, runCheck, withheld, Boolean(overrideActor), ceiling,
        );
      },
      canAssign: runCanAssign,
      /**
       * #827. The plan is registration state, the index is scope state: an entity
       * type nobody declared is `NotSearchable` (a wiring mistake), and a declared
       * one whose index has not been provisioned in THIS scope cannot happen —
       * the DDL rides the same journal as the module's own migrations.
       */
      search: (entityType: string, term: string, options?: SearchOptions): SearchHit[] => {
        const plan = searchPlans.get(entityType);
        if (!plan) throw new NotSearchable(entityType);
        const q = searchQuery(
          plan,
          searchMatchExpression(term, plan.tokenizer),
          searchLimit(options?.limit),
          // #119: active rows unless the archive is asked for.
          searchStateWhere(statePlans, entityType, options?.view),
        );
        return seen(rt.db.prepare(q.sql).all(...q.params) as { id: string; rank: number }[]).map(
          (row) => ({ entityType, id: row.id, rank: row.rank }),
        );
      },
      /**
       * #811. The plan is registration state, the indexes are scope state — same
       * split as search, and the same consequence: an entity nobody declared is
       * `NotListable` (a wiring mistake), while a declared one whose indexes are
       * missing in THIS scope cannot happen, because the DDL rides the same
       * journal as the module's own migrations.
       */
      page: <T>(entityType: string, params: PageParams) => {
        const plan = listPlans.get(entityType);
        if (!plan) throw new NotListable(entityType);
        const limit = listLimitOf(params.limit);
        const q = listQuery(plan, {
          limit,
          sort: params.sort,
          order: params.order,
          cursor: params.cursor,
          filters: params.filters,
          // #119: the bin is the checked reader's, never this one's.
          view: uncheckedView('ctx.page', entityType, params.view),
        });
        const rows = seen(rt.db.prepare(q.sql).all(...(q.params as never[])) as Record<string, unknown>[]);
        // `pageOf`'s rule — a FULL page may have more, a short one is the end — with the
        // cursor minted from the row's COLUMN (plus the tie-break), and each row's own
        // cursor when asked (#2073: `pageVisible` may stop at a visible row mid-page).
        const mint = (row: T) =>
          cursorOf(row as Record<string, unknown>, q.sortColumn, plan.idColumn, q.order, q.view);
        // K-75: read in the same synchronous step as the rows, so no event falls between them: the
        // position, and each row's newest number (#4511).
        const at = params.position
          ? {
              position: streamPosition({ sql: spineSql(rt.db) }, params),
              rowSequences: rowSequencesOf({ sql: spineSql(rt.db) }, entityType, rows.map((r) => String((r as Record<string, unknown>)[plan.idColumn]))),
            }
          : {};
        if (!params.total) return { ...pageOf(rows as T[], limit, mint, params.rowCursors), ...at };
        const counted = rt.db.prepare(q.countSql).all(...(q.countParams as never[])) as {
          n: number;
        }[];
        return { ...countedPageOf(rows as T[], limit, mint, counted[0]?.n ?? 0, params.rowCursors), ...at };
      },
      /**
       * Narrow a permission this caller already holds onto one entity (#K-sharing).
       *
       * The verb user-initiated sharing needs, and the reason it did not exist:
       * every entity-narrowed grant in the fleet is made at SEED time by
       * `host.admin.grant`, so an app where a person shares their own record with
       * someone had no supported mechanism at all.
       *
       * Two guardrails make it non-escalating by construction:
       *
       * 1. **Entity-narrowed only.** `entity` is required, so module code can
       *    never write a scope-wide or tenant-wide grant.
       * 2. **You may only grant what you hold ON THAT ENTITY.** The caller's own
       *    decision is re-checked here rather than trusted, so an operation
       *    cannot hand out more than it was given — delegation, never elevation.
       *
       * A system/override actor is allowed by construction and therefore skips
       * guardrail 2 the same way its `check` does.
       */
      grant: async (principal: PrincipalId, permission: PermissionKey, entity: EntityRef) => {
        assertImpersonationWrites(impersonation, 'ctx.grant');
        entityObjectRef(entity, 'ctx.grant'); // #1856: a tuple the walk can read back
        // #2430: whoever the caller is — a system actor passes guardrail 2 by construction.
        this.refuseReservedGrant([permission]);
        const held = await runCheck(permission, entity);
        if (!held.allowed) {
          throw new PermissionDenied(
            `cannot grant '${permission}' on ${entity.entityType}:${entity.entityId} — ` +
              'the caller does not hold it there (a grant delegates, it never elevates)',
          );
        }
        // #2071: an explicit grant, so it clears a tombstone `revoke` left.
        writeExplicitTupleIn(switchSqlOf(rt.db), `principal:${principal}`, `granted:${permission}`, `${entity.entityType}:${entity.entityId}`, { kind: 'delegated' });
      },
      /**
       * Withdraw a grant this caller could have made. Same guardrails, same reason — but NOT
       * the #1856 grammar check `grant` and `link` make: a revoke writes nothing the walk
       * must read back, and a grant stored before that check existed must stay removable.
       */
      revoke: async (principal: PrincipalId, permission: PermissionKey, entity: EntityRef) => {
        assertImpersonationWrites(impersonation, 'ctx.revoke');
        const held = await runCheck(permission, entity);
        if (!held.allowed) {
          throw new PermissionDenied(
            `cannot revoke '${permission}' on ${entity.entityType}:${entity.entityId} — ` +
              'the caller does not hold it there',
          );
        }
        // K-21 (#2071): a tombstone, never a delete — a declared shape's top-up must be able
        // to tell a key taken back from one never held.
        const r = delegatedRevokeSql(principal, permission, `${entity.entityType}:${entity.entityId}`, at);
        rt.db.prepare(r.sql).run(...r.params);
      },
      // The invocation's changed rows (#4103 follow-up): a rolled-back sub-transaction's are recorded as
      // discarded, so a held entity's watch counts only what the operation kept.
      atomic: createAtomic(runSub, {
        passed,
        signals,
        ...(answers ? { changes: { tally: answers, total: () => totalChanges(spineSql(rt.db)) } } : {}),
        // D-90: a rolled-back sub-transaction's process starts are not the call's.
        started: () => rt.jobsStarted,
      }),
      noteTransition: noteTransitionInto(signals),
      // #3540: the schedule named is due no later than `at`, written in this operation's transaction.
      scheduleDue: (operation: string, due: Instant) => noteScheduleDue(spineSql(rt.db), this.dueSchedules, operation, due),
      // #2996 (K-64): the proof a store call needs, written once in the kernel. The declared key is
      // checked as the caller (a consumer's system actor is refused: its checks allow everything).
      storeProof: (binding: string, operation: string) =>
        mintStoreProof(
          {
            sql: spineSql(rt.db),
            subject,
            consumer: Boolean(overrideActor),
            // The mint's own instant, so the proof's minute starts when it is minted.
            now: this.clock(),
            check: runCheck,
            assertWrites: (verb) => assertImpersonationWrites(impersonation, verb),
            minted,
            keyOf: (b, o) => storeOperationKeyOf(this.permissions?.stores, b, o),
          },
          binding,
          operation,
        ),
      // #1672: mint / revoke / list, written once in the kernel. The raw spine seam (this
      // is the kernel's own write to `_substrat_capabilities`), the operation's OWN check —
      // the predicate `grant` shares — and `ctx.emit` for the minted/revoked events. A
      // consumer's override actor is passed as the system actor it is, so a consumer cannot
      // mint: its checks allow unconditionally, which would make "the minter holds it" vacuous.
      capabilities: createCapabilityVerbs({
        sql: spineSql(rt.db),
        subject: overrideActor ? { kind: 'system', id: overrideActor.system as ModuleId } : subject,
        now: at,
        check: runCheck,
        // D-96: a capability outlives the call, so it rests on what the minter holds without it.
        ...(checker !== this.checker
          ? {
              standing: (permission: PermissionKey, entity?: EntityRef) =>
                this.checker.check(subject, permission, { tenantId: rt.tenantId, scopeId: rt.scopeId }, entity),
            }
          : {}),
        emit: (event) => writeEvent(event, 'kernel'),
        isOperation: (name) => this.operations.has(name),
        assertWrites: (verb) => assertImpersonationWrites(impersonation, verb),
        minted,
      }),
      // Upload links: mint / revoke / list, written once in the kernel — the same four things
      // `capabilities` is handed, and the same consumer-is-system-actor rule.
      // D-85: start or join a declared job's run, in this transaction, checked as the caller.
      jobs: createJobVerbs({
        sql: spineSql(rt.db),
        // #2993: only the jobs of the modules this scope's type runs; the drive keeps the whole map.
        jobs: this.scopeTypePlan.declared
          ? new Map([...this.declaredJobs].filter(([, j]) => this.runsOn(rt.scopeId, j.moduleId)))
          : this.declaredJobs,
        check: (permission, entity) => runCheck(permission, entity),
        targetOf: (operation) => this.operationTarget.get(operation),
        now: at,
        mintId: ulid,
        assertWrites: (verb) => assertImpersonationWrites(impersonation, verb),
        subject: overrideActor ? { kind: 'system', id: overrideActor.system as ModuleId } : subject,
        ...(impersonation
          ? { onBehalf: 'impersonation' as const }
          : delegation || ceiling
            ? { onBehalf: 'delegation' as const, ...(processDelegationOf(delegation) ? { startedUnder: processDelegationOf(delegation)! } : {}) }
            : {}),
        // D-96: a process run outlives the call, so its start rests on what the person holds without it.
        ...(checker !== this.checker
          ? {
              standing: (permission: PermissionKey, entity?: EntityRef) =>
                this.checker.check(subject, permission, { tenantId: rt.tenantId, scopeId: rt.scopeId }, entity),
            }
          : {}),
        minted,
        ...(answers ? { answers } : {}),
        // §6 row 30: the call's trace, recorded on a run it starts.
        traceId: rt.traceId,
        // D-90: noted for the call's `onProcessStarted`, when it asked.
        onProcessStarted: (started) => rt.jobsStarted?.push(started),
        // D-90, rule 12: a queued peer call may start a process as the calling app.
        queued: rt.queued,
      }),
      attachments: createAttachmentVerbs({
        sql: spineSql(rt.db),
        subject: overrideActor ? { kind: 'system', id: overrideActor.system as ModuleId } : subject,
        now: at,
        check: runCheck,
        emit: (event) => writeEvent(event, 'kernel'),
        assertWrites: (verb) => assertImpersonationWrites(impersonation, verb),
        minted,
        targetOf: (entityType) => this.uploadTargetOf(entityType),
      }),
      // K-16 / #1864: link and relink, written once in the kernel over the raw spine seam.
      ...createEntityEdgeVerbs({
        sql: spineSql(rt.db),
        relations,
        now: at,
        emit: (event) => writeEvent(event, 'kernel'),
        assertWrites: (verb) => assertImpersonationWrites(impersonation, verb),
        isUnreachableParent: (entity) => isUnreachableParent(spineSql(rt.db), statePlans, entity),
      }),
      // #119: archive and trash, written once in the kernel. The raw seam, because the guarded
      // `ctx.sql` refuses the very columns these write; the operation's own check, so the
      // declared key's pass is one of its authorizations.
      ...createEntityStateVerbs({
        sql: spineSql(rt.db),
        plans: statePlans,
        now: at,
        check: runCheck,
        emit: (event) => writeEvent(event, 'kernel'),
        assertWrites: (verb) => assertImpersonationWrites(impersonation, verb),
      }),
      ...createTrashedReads({
        query: (q, params) => rt.db.prepare(q).all(...(params as never[])) as Record<string, unknown>[],
        listPlans,
        searchPlans,
        statePlans,
        check: runCheck,
        continuation: (entityType, params) => ctxRef.pageContinuation(
          `trash:${entityType}`, { ...params, view: 'trashed' },
        ),
      }),
      // #304: the request-time entitlement read. The pure adapter is single-process, so the
      // directory is local — no projection needed; it reads `_substrat_entitlements` straight,
      // with the same expiry-at-read filter as the gate (#33), and the SAME contract the DO
      // adapter satisfies through its scope-local projection. `plan`/`quota` are exposed, not
      // enforced — the kernel gates presence + expiry, the vertical decides what quota means.
      entitlement: async (key: string): Promise<EntitlementView | null> => {
        const row = this.directory
          .prepare(
            `SELECT entitlement_key, plan, quota, expires_at FROM _substrat_entitlements
             WHERE tenant_id = ? AND entitlement_key = ? AND (expires_at IS NULL OR expires_at > ?)`,
          )
          .get(rt.tenantId, key, this.clock()) as
          | { entitlement_key: string; plan: string | null; quota: number | null; expires_at: string | null }
          | undefined;
        return row
          ? { key: row.entitlement_key, plan: row.plan, quota: row.quota, expiresAt: row.expires_at as EntitlementView['expiresAt'] }
          : null;
      },
      entitlements: async (): Promise<EntitlementView[]> => {
        const rows = this.directory
          .prepare(
            `SELECT entitlement_key, plan, quota, expires_at FROM _substrat_entitlements
             WHERE tenant_id = ? AND (expires_at IS NULL OR expires_at > ?)`,
          )
          .all(rt.tenantId, this.clock()) as {
          entitlement_key: string;
          plan: string | null;
          quota: number | null;
          expires_at: string | null;
        }[];
        return rows.map((r) => ({
          key: r.entitlement_key,
          plan: r.plan,
          quota: r.quota,
          expiresAt: r.expires_at as EntitlementView['expiresAt'],
        }));
      },
      // #687: seal a value to the connector that will receive it. The pure adapter is
      // single-process, so the directory is right here — no projection needed, and the
      // SAME contract the DO adapter satisfies through its scope-local projection. The
      // division is deliberate and matches `entitlement` above: identical semantics,
      // adapter-appropriate storage. Only the PUBLIC half is ever read on this path.
      sealToConnection: async (provider: string, plaintext: string) => {
        const vertical =
          (
            this.directory
              .prepare('SELECT vertical FROM scopes WHERE scope_id = ?')
              .get(rt.scopeId) as { vertical: string | null } | undefined
          )?.vertical ?? null;
        const row = vertical
          ? (this.directory
              .prepare(
                `SELECT id FROM _substrat_connections
                 WHERE tenant_id = ? AND vertical = ? AND provider = ? AND revoked_at IS NULL
                   AND owner_scope_id IS NULL
                 ORDER BY created_at LIMIT 1`,
              )
              .get(rt.tenantId, vertical, provider) as { id: string } | undefined)
          : undefined;
        // #3530 step 6: the same rule the projection applies (`sealingKeysForReach`): the scope of an
        // environment given connections of its own seals to its own connection of the provider.
        const own =
          vertical && connectionReachIn(switchSqlOf(this.directory), rt.tenantId, rt.scopeId) === 'own'
            ? (await this.ownSealingKeys(rt.tenantId, vertical, rt.scopeId)).find((k) => k.provider === provider)
            : undefined;
        if (!row && !own) {
          throw new ConnectionSealingKeyUnavailableError(
            provider,
            noSealingKeyMessage(provider, rt.scopeId),
          );
        }
        const key = own ?? (await this.ensureSealingKey(row!.id));
        return sealTo({ keyId: key.keyId, publicKey: key.publicKey }, plaintext);
      },
    };
    kernelEmitters.set(ctxRef, (event) => writeEvent(event, 'kernel'));
    return ctxRef;
  }

  /** Every registered module's derivation plans — what `repairDerivedObjects` and its checks read. */
  private derivedPlans(scopeId?: ScopeId): DerivedPlans {
    const all = { state: this.statePlans, lists: this.listPlans, search: this.searchPlans };
    if (!this.scopeTypePlan.declared || scopeId === undefined) return all;
    // #2993: only what this scope's type runs was derived onto its tables.
    const own = <P extends { moduleId: string }>(plans: ReadonlyMap<string, P>) =>
      new Map([...plans].filter(([, plan]) => this.runsOn(scopeId, plan.moduleId)));
    return { state: own(all.state), lists: own(all.lists), search: own(all.search) };
  }

  /**
   * #2993: the declared type of a provisioned scope, from its directory row. `home` for a host that
   * declares no types, a row from before types, and a scope not provisioned yet (not cached, so its
   * provision decides). Cached once read, since a type never changes.
   */
  /** #2995: the ids of `parentScopeId`'s children in `tenantId` whose status is one of `statuses`, oldest first. */
  private childScopesOf(tenantId: TenantId, parentScopeId: ScopeId, statuses: readonly ScopeStatus[]): ScopeId[] {
    const rows = this.directory
      .prepare(
        `SELECT scope_id FROM scopes WHERE tenant_id = ? AND parent_scope_id = ? AND status IN (${statuses.map(() => '?').join(', ')})
          ORDER BY scope_id`,
      )
      .all(tenantId, parentScopeId, ...statuses) as { scope_id: string }[];
    return rows.map((r) => r.scope_id as ScopeId);
  }

  private scopeTypeOf(scopeId: ScopeId): string {
    if (!this.scopeTypePlan.declared) return HOME_SCOPE_TYPE;
    const cached = this.scopeTypeCache.get(scopeId);
    if (cached !== undefined) return cached;
    const row = this.directory.prepare('SELECT scope_type FROM scopes WHERE scope_id = ?').get(scopeId) as
      | { scope_type: string | null }
      | undefined;
    if (!row) return HOME_SCOPE_TYPE;
    const type = row.scope_type ?? HOME_SCOPE_TYPE;
    this.scopeTypeCache.set(scopeId, type);
    return type;
  }

  /**
   * #2993 part 3: the type this directory records for `scopeId`, for a copy of it to take. Undefined
   * on a host with no declared types (a copy provisions as it always did) and for a scope this
   * directory does not hold (a dump from elsewhere carries no type, so the caller names one).
   */
  private recordedScopeType(scopeId: ScopeId): string | undefined {
    if (!this.scopeTypePlan.declared) return undefined;
    const row = this.directory.prepare('SELECT scope_type FROM scopes WHERE scope_id = ?').get(scopeId) as
      | { scope_type: string | null }
      | undefined;
    return row ? (row.scope_type ?? HOME_SCOPE_TYPE) : undefined;
  }

  /** #2993: whether this scope's type runs the module. Every module runs on a host with no declared types. */
  private runsOn(scopeId: ScopeId, moduleId: string): boolean {
    return !this.scopeTypePlan.declared || scopeTypeRuns(this.scopeTypePlan, this.scopeTypeOf(scopeId), moduleId);
  }

  /** #2993 part 3: the erasure plans of the modules this scope's type runs, whose tables it holds. */
  private erasurePlansOf(scopeId: ScopeId): ModuleErasurePlan[] {
    return this.scopeTypePlan.declared ? this.erasurePlans.filter((p) => this.runsOn(scopeId, p.moduleId)) : this.erasurePlans;
  }

  /** #2993: the registered modules this scope's type runs, in registration order. */
  private modulesOf(scopeId: ScopeId): RegisteredModule[] {
    const all = [...this.modules.values()];
    return this.scopeTypePlan.declared ? all.filter((m) => this.runsOn(scopeId, m.id)) : all;
  }

  /**
   * #2090: a pass with nothing pending, once per runtime — check and repair what the kernel
   * derived onto the scope's tables, in a transaction of its own. Its migrations are journaled
   * and will never run again, so this is what reaches a scope stripped before the migration
   * pass checked. A lost state column fails the scope closed like a failed migration, named by
   * the journaled migration that added the column; every later call tries again and fails again.
   */
  private async repairDerived(rt: ScopeRuntime): Promise<void> {
    let failure: { version: string; error: string } | undefined;
    await rt.actor.enqueue(() => {
      rt.db.exec('BEGIN IMMEDIATE');
      try {
        repairDerivedObjects(spineSql(rt.db), (ddl) => execSqlStatements(rt.db, ddl), this.derivedPlans(rt.scopeId), {
          after: 'an applied migration',
        });
        rt.db.exec('COMMIT');
      } catch (err) {
        rt.db.exec('ROLLBACK');
        failure = { version: err instanceof StateColumnLost ? err.migration : 'kernel@derived-objects', error: (err as Error).message };
      }
    });
    if (failure) {
      this.recordMigrationState(rt, failure);
      throw migrationFailedError(failure.version, failure.error);
    }
    rt.derivedRepaired = true;
  }

  private async applyPendingMigrations(rt: ScopeRuntime, plan?: MigrationPlan): Promise<void> {
    // #2993: a scope applies only its type's modules' migrations, so it carries no other type's tables.
    const { pending, diverged } = plan ?? (await planMigrations(this.modulesOf(rt.scopeId), rt.appliedMigrations));
    if (diverged) {
      this.recordMigrationState(rt, diverged);
      throw migrationFailedError(diverged.version, diverged.error);
    }
    // Nothing pending → nothing to record. A scope provisioned before any module
    // registers legitimately sits at schema_version '0'. Still, once per runtime, what the
    // kernel derived onto the tables is checked and repaired (#2090).
    if (pending.length === 0) {
      if (!rt.derivedRepaired) await this.repairDerived(rt);
      return;
    }
    // #2349: before any SQL, the registered set is held to the one stored for this version.
    // Only here, so a scope with nothing pending never computes it.
    const unstored = await migrationSetDivergence(this.modules.values(), this.migrationsDigest);
    if (unstored) {
      const refused = { version: `${pending[0]!.moduleId}@${pending[0]!.migration.version}`, error: unstored };
      this.recordMigrationState(rt, refused);
      throw migrationFailedError(refused.version, refused.error);
    }
    // The failing `module@version` and its cause, captured structurally rather than
    // re-parsed out of the thrown message — the directory record has to name both.
    let failure: { version: string; error: string } | undefined;
    try {
      await rt.actor.enqueue(() => {
        for (const [i, { moduleId, migration, digest, authored }] of pending.entries()) {
          const key = `${moduleId}@${migration.version}`;
          if (rt.appliedMigrations.has(key)) continue;
          rt.db.exec('BEGIN IMMEDIATE');
          let recorded: string | null = digest;
          try {
            const already = rt.db
              .prepare('SELECT sql_digest FROM _substrat_migrations WHERE module_id = ? AND version = ?')
              .get(moduleId, migration.version) as { sql_digest: string | null } | undefined;
            if (already) {
              // Applied since this pass read the journal: held to the same digest rule.
              const error = migrationDivergence(already.sql_digest, digest, authored);
              if (error) throw new Error(error);
              recorded = already.sql_digest;
            } else {
              const started = performance.now();
              const before = (rt.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
              // #1898, #2066: a migration runs on the scope's own handle, not `ctx.sql`, so the
              // spine rules a migration is held to are applied here.
              assertMigrationSql(migration.sql, { key, digest, authored });
              // #2068: the ownership ledger is the kernel's — no migration may name it, not even to
              // read it (the spine rules above allow reads).
              assertMigrationLeavesLedgerAlone(migration.sql, `migration ${key}`);
              // #2068: one statement at a time, keeping the table set either side of each — the
              // same splitter the Durable Object runs, so both hosts execute identical statements.
              // #115: an authored one is also held to the data-loss fence, inside this transaction.
              const steps = runMigrationStatements(spineSql(rt.db), migration, (stmt) => rt.db.exec(stmt), { key, authored });
              assertTablesWithinColumnLimit(rt.db);
              // #2090: the state columns this migration must have left, and after the last of the
              // pass, the triggers and indexes a create-copy-rename rebuild dropped.
              const last = i === pending.length - 1;
              afterMigration(spineSql(rt.db), (ddl) => execSqlStatements(rt.db, ddl), this.derivedPlans(rt.scopeId), key, last);
              const after = (rt.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
              // After the count: `rows_changed` is the migration's own, never the kernel's bookkeeping.
              recordOwnershipSteps(spineSql(rt.db), moduleId, steps, this.clock());
              rt.db
                .prepare(
                  'INSERT INTO _substrat_migrations (module_id, version, applied_at, duration_ms, rows_changed, sql_digest) VALUES (?, ?, ?, ?, ?, ?)',
                )
                .run(
                  moduleId,
                  migration.version,
                  this.clock(),
                  Math.max(0, Math.round(performance.now() - started)),
                  after - before,
                  digest,
                );
            }
            rt.db.exec('COMMIT');
          } catch (err) {
            rt.db.exec('ROLLBACK');
            failure = { version: key, error: (err as Error).message };
            throw migrationFailedError(key, (err as Error).message);
          }
          rt.appliedMigrations.set(key, recorded);
        }
      });
      rt.derivedRepaired = true;
    } finally {
      // `finally`, not the success path: a scope that failed closed is exactly the
      // one the fleet needs to see, and projecting only on success is what let a
      // half-migrated scope keep a stale `schema_version` and render as healthy
      // (#32). The throw still propagates — recording is not recovering.
      this.recordMigrationState(rt, failure);
    }
  }

  /**
   * Project a scope's migration state into the directory — §5.4's "fleet questions
   * never fan out", so the index answers "which scopes are behind" and "which
   * failed" without waking anything.
   *
   * `appliedMigrations.size` is written on both paths: after a partial failure it
   * is the count that actually landed, which is more truthful than the pre-attempt
   * value. On success the failure columns are cleared, so `attempts` counts
   * *consecutive* failures — what the sweep's backoff (#49) needs.
   */
  private recordMigrationState(
    rt: ScopeRuntime,
    failure: { version: string; error: string } | undefined,
  ): void {
    const version = String(rt.appliedMigrations.size);
    if (!failure) {
      this.directory
        .prepare(
          `UPDATE scopes SET schema_version = ?, migration_failed_version = NULL,
             migration_error = NULL, migration_attempts = 0, migration_last_attempt_at = NULL
           WHERE scope_id = ?`,
        )
        .run(version, rt.scopeId);
      return;
    }
    this.directory
      .prepare(
        `UPDATE scopes SET schema_version = ?, migration_failed_version = ?,
           migration_error = ?, migration_attempts = migration_attempts + 1,
           migration_last_attempt_at = ?
         WHERE scope_id = ?`,
      )
      .run(version, failure.version, failure.error, new Date().toISOString(), rt.scopeId);
  }

  /**
   * The scope's own database handle, after cross-checking the (tenantId, scopeId)
   * pair against the directory (K-3). A scope that is absent, or lives under a
   * DIFFERENT tenant, throws — the introspection reads never open another tenant's
   * DB, and never CREATE one for an id that was never provisioned.
   */
  /**
   * Whether this (tenant, scope) pair may be reached at all — the DIRECTORY half of
   * `scopeDbFor`, split out so a call that ends up touching no rows still answers the
   * question. K-3 first: a scope under another tenant is indistinguishable from one
   * that does not exist. Then the reap.
   *
   * A reaped scope keeps its directory row as a tombstone while `reapScope` deletes
   * the file (§4.4). `runtime()` opens a database by CREATING it when absent, so
   * reading one would not merely answer emptily — it would put the file back,
   * resurrecting storage an irreversible reap destroyed, and every later read would
   * report a scope with no events rather than a scope that is gone. `archived` is
   * deliberately still reachable: its bytes exist, and that is the whole point of the
   * state.
   */
  private assertScopeReachable(tenantId: TenantId, scopeId: ScopeId): void {
    const r = this.directory.prepare('SELECT tenant_id, status FROM scopes WHERE scope_id = ?').get(scopeId) as
      | { tenant_id: string; status: string }
      | undefined;
    if (!r || r.tenant_id !== tenantId) throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    if (r.status === 'reaped') {
      throw substratError('conflict', `scope ${scopeId} is reaped — its storage is gone and cannot be read`);
    }
  }

  /**
   * The intent-journal half of `shredSubject` (#1600) — the DO's `redactSubject` twin.
   *
   * Row-by-row rather than one `UPDATE … WHERE`: the decision is structural (does this
   * payload embed an event the erasure redacts?) and SQL cannot make it, because an
   * intent payload is opaque JSON with no `pii_class` column to test. The SQL narrows to
   * the rows that could possibly match; the kernel predicate decides; the kernel's
   * statement writes. All three are shared with the Durable-Object adapter so the two
   * cannot drift about what a redacted intent is.
   *
   * Returns how many rows it redacted — zero on a re-run, the tombstones having already
   * stopped matching.
   */
  private redactSubjectIntents(db: Database.Database, subjectId: string, at: string): number {
    const q = platformRequestRedactionQuery(subjectId);
    const candidates = db.prepare(q.sql).all(...q.params) as PlatformRequestRedactionCandidate[];
    const write = db.prepare(PLATFORM_REQUEST_REDACTION_SQL);
    let redacted = 0;
    for (const row of candidates) {
      if (!intentPayloadCarriesSubject(row.payload, subjectId)) continue;
      write.run(...platformRequestRedactionParams(row.id, subjectId, at));
      redacted += 1;
    }
    return redacted;
  }

  private scopeDbFor(tenantId: TenantId, scopeId: ScopeId): Database.Database {
    this.assertScopeReachable(tenantId, scopeId);
    return this.runtime(tenantId, scopeId).db;
  }

  /**
   * The connection a `HostAdmin` READ runs on (#1624) — `scopeDbFor`'s twin, with the
   * same K-3 and reap gate in front of it.
   *
   * From OUTSIDE the scope's actor it is the scope's read-only connection. `invoke` holds
   * a `BEGIN IMMEDIATE` open on the shared connection across its awaits, so a read there
   * saw a stranger's uncommitted rows: a lake drain shipped an event that then rolled
   * back — permanently, since the lake is append-only — and an export captured one into a
   * backup. The file is WAL, so the reader sees exactly what was committed.
   *
   * From INSIDE one of the scope's actor tasks (an executor handed `HostAdmin`, reading
   * its own scope) it is the shared connection, as before. The only transaction open
   * there is the caller's own unit — the actor serializes everything else — so reading
   * it is reading your own writes, which is the answer the caller is owed and the one it
   * had. `ScopeActor.turn` makes the same call for the writers (#1678).
   */
  private scopeReadDbFor(tenantId: TenantId, scopeId: ScopeId): Database.Database {
    this.assertScopeReachable(tenantId, scopeId);
    return this.readDb(this.runtime(tenantId, scopeId));
  }

  /**
   * `scopeReadDbFor` without the directory gate, for the host-side reads that already
   * resolved their runtime — the platform-intent drain's `listPlatformRequests` among them,
   * where a stranger's uncommitted intent was a platform effect about to be carried out for
   * an operation that then rolled back.
   */
  private readDb(rt: ScopeRuntime): Database.Database {
    if (rt.actor.holds()) return rt.db;
    const key = `${rt.tenantId}/${rt.scopeId}`;
    if (rt.reader) {
      // Most recently used goes to the back of the insertion order, which is the cap's LRU.
      this.readers.delete(key);
      this.readers.set(key, rt);
      return rt.reader;
    }
    // `runtime()` opened the writer first, in WAL, so the file and its `-shm` exist.
    rt.reader = new Database(rt.file, { readonly: true, fileMustExist: true });
    this.readers.set(key, rt);
    // The cap: a lake drain sweeps every scope, and without it every open scope would end
    // up holding two connections. The oldest reader is closed; the next read reopens it.
    while (this.readers.size > READER_CAP) {
      const [oldest, victim] = this.readers.entries().next().value as [string, ScopeRuntime];
      this.readers.delete(oldest);
      victim.reader?.close();
      victim.reader = null;
    }
    return rt.reader;
  }

  /**
   * Close a scope's connections and forget its runtime — the reader with the writer, so
   * neither outlives the file a reap or a snapshot delete is about to remove.
   */
  private closeRuntime(rt: ScopeRuntime): void {
    const key = `${rt.tenantId}/${rt.scopeId}`;
    // #4591: a page whose scope closed asks again, and finds it reopened.
    if (rt.signals) closeScopeSignals(rt.signals, READ_SIGNAL_CLOSE.again, 'this scope closed on this host; open again');
    rt.reader?.close();
    rt.reader = null;
    this.readers.delete(key);
    rt.db.close();
    this.scopes.delete(key);
    this.scopesById.delete(rt.scopeId);
  }

  /**
   * The additive spine-column migrations, shared by `runtime()` and the dump replay.
   * KERNEL_DDL is all IF NOT EXISTS, so a scope DB created before a column keeps the
   * old shape until this runs on its next wake. `loadDump` runs it too, after rebuilding
   * the spine from KERNEL_DDL: there it adds no column, since a restore never brings a
   * legacy spine table (#1883), but it also creates `_substrat_outbox_invocation`, which
   * KERNEL_DDL deliberately does not and the restore's DROP of the outbox took with it.
   */
  private ensureSpineColumns(db: Database.Database): void {
    // Every column here is nullable with no DEFAULT (`attempts` is grandfathered): a restore may
    // have added it bare already, and then `ensureColumn` finds it and adds nothing (#1883).
    // `lint:spine-ddl` refuses one that is not.
    // #1763: old journal rows keep NULL, meaning their cost was never recorded.
    this.ensureColumn(db, '_substrat_migrations', 'duration_ms', 'duration_ms INTEGER');
    this.ensureColumn(db, '_substrat_migrations', 'rows_changed', 'rows_changed INTEGER');
    // #2066: the rows already there get the legacy mark, never a digest — what they ran was never
    // measured. KERNEL_DDL's fence keeps any other NULL out, so the mark finds only those.
    this.ensureColumn(db, '_substrat_migrations', 'sql_digest', 'sql_digest TEXT');
    db.exec(MIGRATION_DIGEST_MARK_LEGACY);
    // KERNEL_DDL is all IF NOT EXISTS, so a scope DB created before K-21 keeps the
    // old shape — ALTER the tombstone in.
    this.ensureColumn(db, '_substrat_tuples', 'revoked_at', 'revoked_at TEXT');
    // #2126: NULL keeps every existing capability's attachment behavior unchanged.
    this.ensureColumn(db, '_substrat_capabilities', 'attachments', 'attachments TEXT');
    // #1686: NULL on every row already there — none is a principal-minted become.
    this.ensureColumn(db, '_substrat_capabilities', 'target_digest', 'target_digest TEXT');
    this.ensureColumn(db, '_substrat_capabilities', 'revoked_reason', 'revoked_reason TEXT');
    // #1686: NULL on every row already there — none carries an action.
    this.ensureColumn(db, '_substrat_capabilities', 'action', 'action TEXT');
    db.exec(GRANT_CHILDREN_INDEX_DDL);
    // Executor retry state (#100), same reasoning: scopes provisioned before it
    // already have the table. Defaults read as "terminal", which is exactly right
    // for the rows already there — every one of them is a completed delivery or a
    // consumer dead-letter.
    this.ensureColumn(db, '_substrat_deliveries', 'attempts', 'attempts INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn(db, '_substrat_deliveries', 'next_attempt_at', 'next_attempt_at TEXT');
    // #1525: the invocation an attempt ran in, on a scope DB created before the column.
    // Nullable, and the null is honestly "no call was carried" — which attempt produced
    // a delivery already journalled cannot be decided afterwards, exactly as #1237's
    // outbox column argued.
    this.ensureColumn(db, '_substrat_deliveries', 'invocation_id', 'invocation_id TEXT');
    // K-34: the authorization column on a scope DB created before it existed. Nullable,
    // so legacy outbox rows read as "unrecorded" — the honest value. (_substrat_denials
    // is a whole new table, so KERNEL_DDL's IF NOT EXISTS covers it with no ALTER.)
    this.ensureColumn(db, '_substrat_outbox', 'authorization', 'authorization TEXT');
    // #841: refusal attribution on a scope DB that predates it. Nullable, so every row
    // already settled reads as "nobody classified this" rather than claiming an origin
    // the drain never actually decided.
    this.ensureColumn(db, '_substrat_platform_requests', 'last_failure', 'last_failure TEXT');
    // K-42: the two-actor stamp on the three spine tables that record who did what,
    // for a scope DB created before impersonation existed. Nullable everywhere, and
    // the null means "nobody was impersonating" rather than "unrecorded" — every one
    // of those rows was written when there was no other possibility.
    this.ensureColumn(db, '_substrat_outbox', 'impersonation', 'impersonation TEXT');
    this.ensureColumn(db, '_substrat_platform_requests', 'impersonation', 'impersonation TEXT');
    this.ensureColumn(db, '_substrat_denials', 'impersonation', 'impersonation TEXT');
    // #3176: the delegated-call stamp, on K-42's terms: nullable, and the null on every row
    // already there means "nobody acted for anyone", since none of them could have.
    this.ensureColumn(db, '_substrat_outbox', 'delegation', 'delegation TEXT');
    this.ensureColumn(db, '_substrat_denials', 'delegation', 'delegation TEXT');
    // #1525: the invocation a refusal happened during, on a scope DB created before the
    // column. Nullable, and the null is honestly "no id was carried" — a past denial's
    // call cannot be decided afterwards, exactly as #1237's outbox column argued.
    this.ensureColumn(db, '_substrat_denials', 'invocation_id', 'invocation_id TEXT');
    // #1231: the emitting operation, on a scope DB created before the column. Nullable
    // so every legacy row reads as unrecorded rather than claiming a name nobody stamped.
    this.ensureColumn(db, '_substrat_outbox', 'operation', 'operation TEXT');
    // #1242: the signals `version` dimension on the outbox, for a scope DB created
    // before the column. NULL stays honest — unstamped, not a version nobody named.
    this.ensureColumn(db, '_substrat_outbox', 'version', 'version TEXT');
    // #1237: existing scopes get the cause column on their next wake, like the four
    // above. Rows already written keep NULL, which is honestly "unrecorded" — the
    // reason the column is nullable rather than defaulted.
    this.ensureColumn(db, '_substrat_outbox', 'caused_by', 'caused_by TEXT');
    // #1237: existing scopes get it on next wake. Rows already written keep NULL, which
    // honestly means "no invocation id was carried" — nothing can decide one afterwards.
    this.ensureColumn(db, '_substrat_outbox', 'invocation_id', 'invocation_id TEXT');
    // §11: the trace, on a scope DB built before the column. Rows already written keep NULL,
    // which honestly means "no trace was carried": a past call's trace cannot be recovered.
    this.ensureColumn(db, '_substrat_outbox', 'trace_id', 'trace_id TEXT');
    // K-75: the sequence column on a scope file from before it. Nullable and not filled in: an entity's
    // numbering starts at its next event, past the rows it has.
    this.ensureColumn(db, '_substrat_outbox', 'entity_seq', 'entity_seq INTEGER');
    // #1288: not an ensureColumn, because `kind` joins the schedule-state PRIMARY KEY
    // and no ALTER can widen a key. Rebuilt instead, from the kernel's statements.
    this.ensureScheduleStateKind(db);
    // #1745: likewise a rebuild — `from_state` loses its NOT NULL, which no ALTER can do.
    this.ensureRefusalsAdmitGuards(db);
    // #1525: the invocation a fired schedule ran in, on a scope DB created before the
    // column. Nullable, and the null is honestly "no call was carried" for every legacy
    // row — a past run's id cannot be recovered afterwards, exactly as the other #1525
    // columns above argued. AFTER `ensureScheduleStateKind`, not before: a pre-#1288
    // table has no `kind` column, and that call's rebuild already recreates the table
    // from the kernel's (now widened) DDL when it runs — so by the time this ALTER
    // executes, the table always already has `kind` in its key, never `invocation_id`.
    this.ensureColumn(db, '_substrat_schedule_state', 'invocation_id', 'invocation_id TEXT');
    // #2096: a purge horizon's lap in progress, on a scope DB built before the column. NULL is the
    // start of a lap — the honest reading of every row already there. After the #1288 rebuild, as above.
    this.ensureColumn(db, '_substrat_schedule_state', 'purge_cursor', 'purge_cursor TEXT');
    // #3540: a due-by-event schedule's next date, on a scope DB built before the column. NULL is "not
    // yet run under the form", so its cadence decides: the honest reading of every row already there.
    this.ensureColumn(db, '_substrat_schedule_state', 'due_at', 'due_at TEXT');
    this.ensureColumn(db, '_substrat_job_runs', 'subject_id', 'subject_id TEXT');
    // #2034: the lease, on a scope DB built before it. NULL = nobody holds the run.
    this.ensureColumn(db, '_substrat_job_runs', 'lease_owner', 'lease_owner TEXT');
    // #2042 r2, r4: whether the holder BEGAN its pass. NULL = it has not, which is right for any lease
    // already there: a takeover of it costs nothing.
    this.ensureColumn(db, '_substrat_job_runs', 'lease_began_at', 'lease_began_at TEXT');
    // #2042 r3: consecutive admission misses. NULL = none, right for every run already there.
    this.ensureColumn(db, '_substrat_job_runs', 'admission_misses', 'admission_misses INTEGER');
    // D-85: the declared job's definition version. NULL = a run of an undeclared job, or one before it.
    this.ensureColumn(db, '_substrat_job_runs', 'definition_version', 'definition_version INTEGER');
    // Track C process v0: the starter and the hold, on a scope DB built before them. NULL = not a
    // process and no hold, the honest reading of every run already there.
    this.ensureColumn(db, '_substrat_job_runs', 'started_by', 'started_by TEXT');
    this.ensureColumn(db, '_substrat_job_runs', 'hold_entity_type', 'hold_entity_type TEXT');
    this.ensureColumn(db, '_substrat_job_runs', 'hold_entity_id', 'hold_entity_id TEXT');
    this.ensureColumn(db, '_substrat_job_runs', 'hold_until', 'hold_until TEXT');
    // process.ts: what a hold covers beyond its first entity. NULL = nothing more, right for every run there.
    this.ensureColumn(db, '_substrat_job_runs', 'hold_terms', 'hold_terms TEXT');
    // §6 row 30: the trace of the call that started the run. NULL = none recorded, right for every run there.
    this.ensureColumn(db, '_substrat_job_runs', 'trace_id', 'trace_id TEXT');
    // K-77 as amended 2026-12-11: the delegation a process runs under. NULL = started directly, right for every run there.
    this.ensureColumn(db, '_substrat_job_runs', 'started_under', 'started_under TEXT');
    // D-90: the runs a keyed call started, replayed with it. NULL = none recorded, right for every row there.
    this.ensureColumn(db, '_substrat_idempotency', 'jobs_started', 'jobs_started TEXT');
    // #2009: the copy classification on a scope DB built before it (NULL reads as a copy; see
    // `COPY_ORIGIN_DDL`).
    this.ensureColumn(db, '_substrat_copy_origin', 'is_copy', 'is_copy INTEGER');
    // #2315: the hash of the key a redemption carried, on a scope DB built before it. NULL = the
    // spending request carried none, the honest reading of every link already spent.
    this.ensureColumn(db, '_substrat_upload_links', 'redeemed_key_hash', 'redeemed_key_hash TEXT');
    // #1237: `readInvocation`'s lookup — WHERE invocation_id = ? ORDER BY id — over an outbox
    // that is never pruned. No index leads with invocation_id, so without this one SQLite
    // walks the PRIMARY KEY from the oldest event until it reaches the call, and reading a
    // recent invocation costs the scope's lifetime event count. The trailing id gives the
    // ORDER BY for free, as it does on `_substrat_outbox_drained`.
    //
    // HERE, after the column is ensured, and deliberately NOT in KERNEL_DDL beside the
    // other outbox indexes. KERNEL_DDL runs FIRST on every wake, and on a scope created
    // before #1237 its `CREATE TABLE IF NOT EXISTS` does not add the column — so an index
    // naming invocation_id there throws "no such column" and every existing scope fails to
    // boot. `lint:spine-ddl` compares KERNEL_DDL's indexes only, so this one is held to
    // both adapters by the query-plan test rather than by that gate.
    db.exec('CREATE INDEX IF NOT EXISTS _substrat_outbox_invocation ON _substrat_outbox (invocation_id, id)');
  }

  /**
   * App contracts step 5b: converge a scope this host holds on the directory's contract bindings to
   * it, as its provision does, in one turn on its actor. A scope stored elsewhere (or nowhere yet) is
   * left alone: its next provision carries the list.
   */
  private async convergeContractBindingsLocal(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    if (!this.scopes.has(`${tenantId}/${scopeId}`) && !existsSync(join(this.dir, `${tenantId}__${scopeId}.sqlite`))) return;
    const rt = this.runtime(tenantId, scopeId);
    await rt.actor.turn(() => this.seatContractBindingsInTurn(rt, tenantId, scopeId));
  }

  /** Make the scope's bound markers the directory's list, on the caller's turn. */
  private seatContractBindingsInTurn(rt: ScopeRuntime, tenantId: TenantId, scopeId: ScopeId): void {
    const typed = this.scopeTypePlan.declared ? this.modulesOf(scopeId) : null;
    applyContractBindings(switchSqlOf(rt.db), {
      scopeId,
      bindings: withPersonalUses(switchSqlOf(this.directory), contractBindingsToIn(switchSqlOf(this.directory), tenantId, scopeId)),
      peers: typed ? collectPeers(typed) : this.peerDeclarations(),
      offers: typed ? collectOffers(typed) : this.offerDeclarations(),
      at: new Date().toISOString(),
    });
  }

  private runtime(tenantId: TenantId, scopeId: ScopeId): ScopeRuntime {
    const key = `${tenantId}/${scopeId}`;
    const existing = this.scopes.get(key);
    if (existing) return existing;
    const file = join(this.dir, `${tenantId}__${scopeId}.sqlite`);
    const db = new Database(file);
    // WAL is also what the read connection rests on (#1624): a reader sees the last
    // committed snapshot and never blocks, or is blocked by, the writer.
    db.pragma('journal_mode = WAL');
    execSqlStatements(db, KERNEL_DDL);
    this.ensureSpineColumns(db);
    const appliedMigrations = readAppliedMigrations(db);
    // #1335: the floor this scope's ids have to clear is the highest id already in
    // its outbox, not wherever the wall clock happens to be. Read once, here, because
    // this is the one place a scope's runtime is built — a reopened host, a revived
    // process and a first-ever open all arrive through it. `MAX(id)` on the primary
    // key is an index seek, and `db.exec(KERNEL_DDL)` above guarantees the table exists.
    const mintEventId = createUlid();
    const highest = (db.prepare('SELECT MAX(id) AS id FROM _substrat_outbox').get() as
      | { id: string | null }
      | undefined)?.id;
    if (highest) mintEventId.seedFrom(highest);
    const mintIntentId = createUlid();
    const highestIntent = (db.prepare('SELECT MAX(id) AS id FROM _substrat_platform_requests').get() as
      | { id: string | null }
      | undefined)?.id;
    if (highestIntent) mintIntentId.seedFrom(highestIntent);
    const created: ScopeRuntime = {
      tenantId,
      scopeId,
      file,
      db,
      reader: null,
      actor: new ScopeActor(),
      appliedMigrations,
      derivedRepaired: false,
      mintEventId,
      mintIntentId,
      invocationId: null,
      traceId: null,
      logTally: null,
      rowTally: null,
      jobsStarted: null,
      queued: false,
    };
    if (this.readSignals) this.watchScope(created);
    this.scopes.set(key, created);
    this.scopesById.set(scopeId, created);
    return created;
  }
}

/** #4591: what the directory's tables are called in a read's record and the write notes. */
const DIRECTORY_TABLES = 'directory:';
/** Roles are read from memory, loaded from this table: every recorded read is taken to have read it. */
const DIRECTORY_ROLES = `${DIRECTORY_TABLES}_substrat_roles`;

/** #4591: one open signal socket on the node host. */
interface NodeSignalSocket {
  state: SocketState;
  readonly tables: Map<string, TableSet>;
  readonly peer: ReadSignalPeer;
  open: boolean;
}

/**
 * #4591: one scope's signals on the node host. The notes never sleep while the host lives, so the
 * durable revision a hosted scope keeps for a woken object is never needed: it stands at 0.
 */
interface ScopeSignals {
  readonly session: ReadSignalSession;
  readonly notes: WriteNotes;
  readonly connection: WatchedConnection;
  /** The connection the notes do not wrap. */
  readonly raw: Database.Database;
  readonly sockets: Set<NodeSignalSocket>;
  /** Inside a run of reads rolled back, whose writes queue no pass. */
  quiet: number;
  /** A write met while quiet: one pass is queued when it ends, a spare pass and never a missed one. */
  wroteWhileQuiet: boolean;
}

/** A write is about to change `tables` in a scope with signals: note it, and queue a pass behind it. */
function noteScopeWrite(signals: ScopeSignals, tables: TableSet): void {
  signals.notes.wrote(tables);
  if (signals.quiet > 0) signals.wroteWhileQuiet = true;
  else signals.session.noteWrite();
}

/** Where a scope's notes stand now: a check takes this before it runs anything. */
function checkedAtOf(signals: ScopeSignals): CheckedAt {
  return { epoch: signals.notes.epoch, stamp: signals.notes.at, revision: 0 };
}

function closeScopeSignals(signals: ScopeSignals, code: number, reason: string): void {
  signals.session.stop();
  for (const socket of [...signals.sockets]) closeNodeSocket(signals, socket, code, reason);
}

function closeNodeSocket(signals: ScopeSignals, socket: NodeSignalSocket, code: number, reason: string): void {
  if (!socket.open) return;
  socket.open = false;
  signals.sockets.delete(socket);
  try {
    socket.peer.close(code, reason);
  } catch {
    // The page already went away.
  }
}

/** A node socket as the session reads and writes it. */
function sessionSocket(signals: ScopeSignals, socket: NodeSignalSocket): SignalSocket {
  return {
    state: () => (socket.open ? socket.state : null),
    tables: () => socket.tables,
    send: (frames, state) => {
      if (!socket.open) return;
      try {
        for (const frame of frames) socket.peer.send(JSON.stringify(frame));
        socket.state = state;
      } catch {
        // The page went away; its close comes through `closed`.
      }
    },
    close: (code, reason) => closeNodeSocket(signals, socket, code, reason),
  };
}

/** A refusal before the upgrade, as a browser reads it: a problem document with the mode to fall back to. */
function signalRefusal(status: number, detail: string, mode: string) {
  return new Response(JSON.stringify(problemForStatus(status, detail)), {
    status,
    headers: { 'content-type': PROBLEM_CONTENT_TYPE, [LIVE_MODE_HEADER]: mode },
  });
}

/** A scope's migration journal: `module@version` → the SQL digest it recorded (#2066). */
function readAppliedMigrations(db: Database.Database): Map<string, string | null> {
  const rows = db.prepare('SELECT module_id, version, sql_digest FROM _substrat_migrations').all() as {
    module_id: string;
    version: string;
    sql_digest: string | null;
  }[];
  return new Map(rows.map((r) => [`${r.module_id}@${r.version}`, r.sql_digest]));
}

/** The platform spine (`_substrat_*`) and SQLite internals — the UI groups these apart. */
function isSystemTable(name: string): boolean {
  return name.startsWith('_substrat') || name.startsWith('sqlite_');
}

/** SQLite cell → a JSON-safe value: bigints stringify, blobs read as null (contract). */
function cellToJson(v: unknown): unknown {
  if (v == null) return null;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return null;
  return v;
}

/** The kernel's erasure walks over one SQLite connection — a read returns its rows, a write none. */
function redactionSqlOf(db: Database.Database): RedactionSql {
  return (sql, params) => {
    const stmt = db.prepare(sql);
    if (stmt.reader) return stmt.all(...params);
    stmt.run(...params);
    return [];
  };
}

/**
 * The connection module code holds. `guardSpine` is what makes "never write
 * `_substrat_*`" a mechanism rather than a lint rule (#954) — the kernel's own
 * spine writes use `rt.db` directly and never pass through here.
 */
/**
 * Run a multi-statement DDL blob one statement at a time, as its comment-blanked text (#2068) —
 * the same statements and the same text the Durable Object executes, so both hosts store the
 * same DDL in `sqlite_master` and a later `ALTER TABLE … DROP COLUMN` rewrites the same thing.
 */
function execSqlStatements(db: Database.Database, sql: string, hold: readonly string[] = []): void {
  const statements = executableSqlStatements(sql);
  // A held statement the DDL does not carry would mean the two had parted company: refused, never
  // silently run twice or not at all.
  const missing = hold.filter((stmt) => !statements.includes(stmt));
  if (missing.length > 0) {
    throw new Error(`the DDL does not carry ${missing.length} statement(s) it holds back until the columns exist: ${missing[0]}`);
  }
  for (const statement of statements) if (!hold.includes(statement)) db.exec(statement);
}

/**
 * The directory bootstrap's statements that name a column `ensureDirectoryColumns` adds, held back
 * by EXACT statement until it has (#3993 is the Durable Object's twin, `planDirectoryDdl`). On a
 * directory whose table predates the column and has no copy of the index, `IF NOT EXISTS` does not
 * skip, and the bootstrap threw "no such column" on every open: the sweep-runs dedupe index names
 * `request_id` (#1232), the live-connection index `owner_scope_id` (#2732).
 */
const DIRECTORY_HELD_UNTIL_COLUMNS: readonly string[] = [
  ...executableSqlStatements(SWEEP_RUNS_INTENT_INDEX),
  ...executableSqlStatements(CONNECTIONS_LIVE_INDEX),
];

/**
 * The kernel's OWN spine access (#1672) — the same seam as `scopedSql` without `guardSpine`,
 * because these are the kernel's writes to `_substrat_capabilities`, which module code may
 * never make. Never handed to module code.
 */
function spineSql(db: Database.Database): ScopedSql {
  return {
    query: <T>(sql: string, params: readonly SqlValue[] = []): T[] =>
      db.prepare(sql).all(...params) as T[],
    exec: (sql: string, params: readonly SqlValue[] = []) => {
      const info = db.prepare(sql).run(...params);
      return { changes: info.changes };
    },
  };
}

/**
 * What the capability door hands `buildStub` in place of a subject (#1672): the HASH of the
 * session token an exchange issued. The plaintext token is hashed at the door and goes no
 * further; every invoke resolves the hash to its capability afresh.
 */
interface CapabilitySessionAuthority {
  kind: 'capability-session';
  hash: string;
}

/**
 * What the peer door hands `buildStub` in place of a subject (#1706): WHO is calling, as the
 * platform (here, the local broker) supplied it. Every invoke admits it afresh inside the scope's
 * actor task (`admitPeer`), so a switch pulled between two calls refuses the second.
 */
interface VerticalPeerAuthority {
  kind: 'vertical-peer';
  caller: VerticalCaller;
}

/**
 * Refuse a migration that left a table wider than a Durable Object allows (#1811). Judged on the
 * schema AFTER the migration ran, inside its transaction, so the throw rolls the migration back
 * and the scope fails closed as it would hosted — from `CREATE TABLE` and from `ADD COLUMN` alike,
 * with no parsing of the migration's text. `table_xinfo`, not `table_info`: the DO counts a
 * generated column and a virtual table's hidden columns, and `table_info` shows neither.
 */
function assertTablesWithinColumnLimit(db: Database.Database): void {
  const wide = db
    .prepare(
      `SELECT m.name AS name, COUNT(*) AS width FROM sqlite_master m, pragma_table_xinfo(m.name) c
        WHERE m.type = 'table' GROUP BY m.name HAVING COUNT(*) > ? ORDER BY m.name LIMIT 1`,
    )
    .get(DO_SQL_LIMITS.columns) as { name: string; width: number } | undefined;
  if (wide) throw new Error(tooManyTableColumns(wide.name, wide.width));
}

function scopedSql(
  db: Database.Database,
  judgeWidth = false,
  /** #119: the module tables carrying archive/trash columns — `guardSpine` refuses positional writes to them. */
  statefulTables?: ReadonlySet<string>,
  /** #119: the kernel's integrity check, run after any runtime DDL — see `guardSpine`. */
  afterDdl?: () => void,
  /** Passes on what a query returned, counting it for a batched read (`rowTally`). */
  seen: <T>(rows: T[]) => T[] = (rows) => rows,
): ScopedSql {
  // #1811: a Durable Object refuses a result set over its column cap, `exec` of a SELECT included.
  // The driver knows the width, so it is read off the prepared statement rather than parsed out
  // of the text (a `SELECT *` is as wide as the tables under it). Module SQL only, like the
  // other limits.
  const prepare = (sql: string) => {
    const stmt = db.prepare(sql);
    if (judgeWidth && stmt.reader) {
      const width = stmt.columns().length;
      if (width > DO_SQL_LIMITS.columns) throw new Error(tooManyResultColumns(width));
    }
    return stmt;
  };
  return guardSpine({
    query: <T>(sql: string, params: readonly SqlValue[] = []): T[] =>
      seen(prepare(sql).all(...params) as T[]),
    exec: (sql: string, params: readonly SqlValue[] = []) => {
      const stmt = prepare(sql);
      // Runtime DDL (a module's own `CREATE TABLE` / `ADD COLUMN` outside a migration) is judged
      // the same way a migration is: by what the schema is afterwards. `schema_version` moves on
      // exactly the statements that change it, so a plain write costs two header reads and no scan.
      const before = judgeWidth && !stmt.reader ? schemaVersion(db) : 0;
      const info = stmt.run(...params);
      if (judgeWidth && !stmt.reader && schemaVersion(db) !== before) assertTablesWithinColumnLimit(db);
      return { changes: info.changes };
    },
  }, statefulTables, afterDdl);
}

const schemaVersion = (db: Database.Database): number => db.pragma('schema_version', { simple: true }) as number;
