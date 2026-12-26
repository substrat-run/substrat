import type { AccessLogMethod, EntityGrantShape, ModuleManifest, RelayAnswer, SignedPlatformProof, SignedRelayProof, SourceReadRedeemBody, SourceReadRedeemed, SourceReadSettleBody, SourceUploadRedeemBody, SourceUploadRedeemed, SourceUploadSettleBody } from '@substrat-run/contracts';
import { restoreChunksOf } from './directory-restore-chunks.js';
import type { DueScheduleGate, LoadProjection, LoadRoleRepair, PurgeSweepMode, RoleJudge, TenantVerdict, TogetherAnswerWire } from './scope-do.js';
import { freshnessOutcome, freshnessRecordDue } from './freshness-verdict.js';
import { env as ambientEnv } from 'cloudflare:workers';
import { isRewindRefusal, REWIND_REFUSED } from './rewind-refusal.js';
import { isSystemDoorMoved, SYSTEM_DOOR_MOVED, SYSTEM_DOOR_REGATES, type SystemDoorMoved } from './system-door.js';
import { EXECUTOR_ROUTE_NOT_DUE, type ExecutorRouteNotDue } from './executor-route.js';
import {
  delegatedReadParams,
  operationSeriesCount,
  fromWireFailure,
  CAPTURE_REFUSALS,
  isSubstratError,
  type ErrorCode,
  type WireFailure,
  exportReadInput,
  exportedBatch,
  importBatch,
  importResult,
  pushedImport,
  type PushedImport,
  importState,
  type ExportedBatch,
  type ExportReadInput,
  type ImportBatch,
  type ImportResult,
  type ImportState,
  importsOfManifestJson,
  connectionLandingsOfManifestJson,
  connectorsOfManifestJson,
  exportsOfManifestJson,
  assertNoBindingShapeBreak,
  assertScopeTypesKept,
  type ExportBreak,
  type ManifestImports,
  type ManifestConnectionLandings,
  type ManifestConnectors,
  importCursorMove,
  importCursorMoveAt,
  importCursorMoved,
  type ImportCursorMove,
  type ImportCursorMoveAt,
  type ImportCursorMoved,
  accessLogEntry,
  adminLogEntry,
  opsFailureEntry,
  opsFailureFingerprint,
  issueEntry,
  findingEntry,
  findingRuleEntry,
  supportGrantEntry,
  supportGrantInput,
  supportReadInput,
  type SupportGrantEntry,
  type SupportGrantInput,
  type SupportReadInput,
  type SupportReadOpening,
  type FindingEntry,
  type FindingFilter,
  type FindingRuleEntry,
  type FindingRuleInput,
  type FindingStatusInput,
  sweepRunEntry,
  sweepRunsPayload,
  modelUsageEntry,
  type AttachmentRecord,
  type UploadLinkView,
  type BlobStoreHandle,
  createTenantInput,
  identityLink,
  identityPool,
  createOrgInput,
  promotionAcknowledgement,
  promotionNeeds,
  type JudgedVersion,
  bindAcknowledgement,
  bindHostnameInput,
  channelHistoryEntry,
  hostnameBinding,
  storedVersionInput,
  storedDeployManifest,
  publishedAdmission,
  registerVerticalInput,
  vertical as verticalSchema,
  verticalServingState,
  verticalTraceSampling,
  type VerticalTraceSampling,
  deploymentWireAuth,
  type DeploymentWireAuth,
  verticalChannel,
  verticalVersion,
  connection,
  capabilityExchange,
  mintedCapability,
  boundedBecomeMint,
  boundedBindLinkMint,
  boundedBecomeRevoke,
  boundedUnbind,
  entityRef,
  becomeLinkState,
  principalBecomeCapabilityInput,
  principalBindLinkInput,
  capabilityGrant,
  entityGrantRevoke,
  entityGrantRevokeRequest,
  type EntityGrantRevokeRequest,
  principalId,
  connectionGrant,
  connectionRevoke,
  connectionGrantRecord,
  connectionSecret,
  systemGrant,
  systemSwitch,
  systemSwitchOutcome,
  systemScheduleEntry,
  systemSwitchRecord,
  entitlementGrant,
  entitlementGrantInput,
  capabilityFilter,
  instant,
  meterReading,
  scopeStorageSample,
  requestDay,
  requestRollupDay,
  costDay,
  meterDay,
  meterDayTake,
  staleScope,
  staleScopeTake,
  verticalOwnerPeriod,
  subjectRef,
  createConnectionInput,
  connectLinkFilter,
  connectLinkKey,
  consumeConnectLinkInput,
  mintConnectLinkInput,
  projectedConnectionGrant,
  projectedConnectionKey,
  moduleManifest,
  org as orgSchema,
  orgMembership,
  resolvedIdentity,
  identityMembership,
  roleDefinition,
  scope as scopeSchema,
  tenant as tenantSchema,
  tenantStatus,
  tenantId as tenantIdSchema,
  tenantRole,
  type WrittenAdminAction,
  type ConnectLink,
  type ConnectLinkConsume,
  type ConnectLinkFilter,
  type ConnectLinkKey,
  type ConsumeConnectLinkInput,
  type MintConnectLinkInput,
  type Instant,
  type BeginImpersonationInput,
  type ImpersonationFilter,
  type ImpersonationSession,
  type ImpersonationSessionId,
  type Connection,
  type ConnectionFilter,
  type ConnectionGrant,
  type ConnectionRevoke,
  type ConnectionId,
  type ConnectionSecret,
  type ModuleId,
  type ScheduleSpec,
  type SystemGrant,
  type SystemSwitch,
  type SystemSwitchResult,
  type SystemSwitchOutcome,
  type SystemScheduleEntry,
  type PeerGrantsEntry,
  type PeerGrantsStatusEntry,
  type SystemGrantsStatusEntry,
  type CreateConnectionInput,
  type AccessLogEntry,
  type AdminLogEntry,
  type OpsFailureEntry,
  type IssueEntry,
  type EntityHistoryInput,
  type EventCauseInput,
  delegatedReadRecord,
  ownerTransferAudit,
  memberChangeAudit,
  peerBindingAudit,
  connectionBindingAudit,
  connectionShareAudit,
  copyMarkAudit,
  orphanSweepAudit,
  studioRecordBackfillAudit,
  studioRemovalKeptAudit,
  deliveryRedriveAudit,
  builderSenderErasureAudit,
  facetMoveAudit,
  brokerDeadLetterAudit,
  brokerQueueMoveAudit,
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
  type SweepRunEntry,
  type SweepRunsPayload,
  type FreshnessSpec,
  type ModelUsageEntry,
  type ModelUsageSummary,
  type MarkupRow,
  type MarkupRowInput,
  type CapabilityGrant,
  type CreateOrgInput,
  type CreateTenantInput,
  type DomainEvent,
  type EntitlementGrant,
  type EntityRef,
  type IdentityLink,
  type IdentityMembership,
  type IdentityPool,
  type ListPage,
  type MeterReading,
  type ScopeStorageSample,
  type StorageGauge,
  type RequestDay,
  type RequestRollupDay,
  type CostDay,
  type MeterDay,
  type MeterDayTake,
  type StaleScope,
  type StaleScopeTake,
  type VerticalOwnerPeriod,
  type ProjectedConnectionGrant,
  type ProjectedConnectionKey,
  type ProjectedIdentityLink,
  type Node,
  type Org,
  type OrgId,
  type PermissionKey,
  type PlatformActorId,
  type OnBehalfOf,
  type BecomeCapabilityInput,
  type BoundedBecomeMint,
  type BoundedBecomeRevoke,
  type BoundedUnbind,
  type BecomeLinkState,
  type PrincipalBecomeCapabilityInput,
  type PrincipalBindLinkInput,
  type BoundedBindLinkMint,
  type CapabilityExchangeOptions,
  type CapabilityExchange,
  type CapabilityId,
  type CapabilityFilter,
  type CapabilityPage,
  type CapabilityRecord,
  type MintedCapability,
  type PrincipalId,
  type ProcessRunStatus,
  type PromotionAcknowledgement,
  type BindHostnameInput,
  type HostnameBinding,
  type StoredVersionInput,
  type RegisterVerticalInput,
  type Vertical,
  type VerticalVersion,
  type ResolvedIdentity,
  type QueryScopeInput,
  type BoundQueryScopeInput,
  type ScopeQueryParams,
  scopeQueryParams,
  type ReadScopeTableInput,
  type RoleAssignment,
  type RoleDefinition,
  type Scope,
  type DirectoryDump,
  type DirectoryCopyByReference,
  type DirectoryDumpPage,
  type ScopeDump,
  type ScopeDumpInput,
  type ScopeDumpTable,
  type ScopeDumpChange,
  type ScopeDumpChanges,
  type ScopeDumpPage,
  type ScopeDumpPageTable,
  type ScopeDumpSample,
  type ScopeCopyEstimate,
  type ScopeLineage,
  subjectShredReceipt,
  subjectAccessReceipt,
  type SubjectShredReceipt,
  type DependentErasure,
  type OwedDependentErasure,
  type SubjectReadPage,
  type SubjectReadRequest,
  type ScopeId,
  connectorDispatchKind,
  type ConnectorDispatchPayload,
  type PlatformRequestEntry,
  type PlatformRequestPage,
  type PlatformRequestFilter,
  type PlatformRequestId,
  type PlatformRequestStatus,
  type PlatformRequestFailure,
  type ScopeStatus,
  type ScopeTable,
  type DenialFilter,
  type DenialSummary,
  type PermissionDenial,
  type RefusalFilter,
  type RefusalRecord,
  type ScopeQueryResult,
  type ScopeTablePage,
  type Tenant,
  type TenantId,
  type TenantRole,
  type TenantStatus,
  type TenantStoreHandle,
  callsOfManifestJson,
  outboundOfManifestJson,
  SCOPE_GATE_REASONS,
  substratError,
  MODULE_OBJECTS_NOT_CARRIED,
  type ModuleObjectsRecord,
  errorCodeOf,
  redrainEventsInput,
  coverage,
  peerCoverage,
  peerGrantsEntry,
  peerSwitch,
  peerSwitchOutcome,
  verticalCaller,
  verticalResolution,
  peerInstanceResolution,
  peerBinding as peerBindingSchema,
  appEnvironment as appEnvironmentSchema,
  type AppEnvironment,
  type EnvironmentServing,
  type EnvironmentServeAcknowledgement,
  type EnvironmentServeChange,
  environmentServeAcknowledgement,
  type EnvironmentEffects,
  type ConnectionReach,
  environmentEffects as environmentEffectsSchema,
  connectionReach as connectionReachSchema,
  type ConnectorRecording,
  type RecordedConnector,
  type PeerRecording,
  verticalSlug,
  entityObjectRef,
  entityOfGrantObject,
  type Coverage,
  type PeerCoverage,
  type PeerSpec,
  type OfferSpec,
  type PeerSwitch,
  type PeerSwitchOutcome,
  type PeerSwitchResult,
  type VerticalCaller,
  type VerticalResolution,
  type DeclaredMigration,
  ATTACHMENT_BLOB_BINDING,
  blobStoreBindingName,
  lifecycleDelivery,
  scopeLifecycle,
  type LifecycleDelivery,
  type ScopeLifecycle,
  type StoredScopeLifecycle,
  storeDriverDumpPageBytes,
  OUTSIDE_CONNECTOR_RELEASE_ACTIONS,
  OUTSIDE_RELEASE_HOLDERS_MAX,
  type OutsideConnectorStart,
  type OutsideConnectorStartAsk,
  connectionId,
  studioBuilderAdmission,
  studioInstallConfirmation,
} from '@substrat-run/contracts';
import { normalizeHostname, toRouteTarget } from './route-resolver.js';
import {
  prePromoteSnapshotExpiresAt,
  jobSystemKeysOf,
  jobKeySeats,
  platformCalledOfferKeysOf,
  platformCalledOffererOf,
  containerPassRegistration,
  registeredContainerPasses,
  serveContainerPassDoor,
  passDoorRequestOf,
  type ContainerPassDoorDeps,
  type ContainerPassLauncher,
  type DetachedPassTicket,
  type SystemAttachments,
  environmentPinRefusal,
  environmentReapRefusal,
} from '@substrat-run/kernel';
import { BEFORE_CONNECTIONS_END_MS, beforeConnectionsEnd, refuseWhileManaging, type BeforeConnectionsEnd, type ConnectionsEnding } from '@substrat-run/kernel';
import { withStoreAppHold } from '@substrat-run/kernel';
import type { AttachmentTextCarryPage, AttachmentTextCarryRow } from '@substrat-run/kernel';
import { sourceReadRefused, sourceUploadRefused } from '@substrat-run/kernel';
import { breakingWithinMajorRefusal, earlierMajorReleaseTarget, earlierMajorsOf, releaseWithinMajorRefusal, type SupersedeMajor } from '@substrat-run/kernel';
import { classify as classifyRelease } from '@substrat-run/model-view/bump';
import { ACCESS_SUMMARY_METHOD, AccessSummarySlot, openAccessSummary, type AccessSummaryKeeper } from '@substrat-run/kernel';
import type {
  DirectoryLakeBackfillPage,
  DirectoryLakeCensusPage,
  DirectoryLakeCensusReadOptions,
  DirectoryLakeArchiveState,
  DirectoryLakeArchivePage,
  DirectoryLakeBackfillReadOptions,
  DirectoryLakeCaptureOptions,
  DirectoryLakeCaptureResult,
  DirectoryLakeCaptureState,
  DirectoryLakeDataset,
  DirectoryLakePruneRefusal,
  DirectoryLakeRow,
} from '@substrat-run/kernel';
import {
  CONNECTOR_DISPATCH_REQUESTED_BY,
  markupRecordValues,
  markupScheduleOf,
  newMarkupRow,
  type MarkupScheduleRecord,
} from '@substrat-run/kernel';
import {
  attachmentBlobKey,
  normalizeUploadMediaType,
  redeemOrReplayUploadLink,
  type RedeemedUploadLink,
  type UploadLinkInspection,
  type UploadLinkRedeemInput,
  attachmentSha256,
  bytesStream,
  isSizedByteStream,
  openAttachmentByteStream,
  putAttachmentBytes,
  refuseEntitlement,
  requiredEntitlementFor,
  declaredEntitlementHeld,
  declaredEntitlementSource,
  type DeclaredEntitlementSource,
  assertReadsTogether,
  READ_TOGETHER_LIMITS,
  readTableSchema,
  type LiveUpgradeRequest,
  type ReadShape,
  type ReadTable,
  type ReadTogetherOptions,
  type TogetherAnswer,
  type TogetherRead,
  type OperationEntitlement,
  foldMeterReading,
  parseValidationRecords,
  readableScopes,
  resolveScopeRecord,
  provisionedScopeType,
  // #2995: the parent link a provision-child writes, and the doors it decides.
  childCallerActor,
  childDoorRefusal,
  appStoreProofMinter,
  childStoreCallerActor,
  isAppStoreProofMinter,
  type ChildDoorActor,
  childScopeRefusal,
  claimsHome,
  directAccessRefusal,
  parentlessScopeRefusal,
  provisionedParent,
  type ChildScopeCaller,
  // #2993 part 3: the modules (and seats) a scope of each declared type has.
  HOME_SCOPE_TYPE,
  ownerRoleOfScopeType,
  scopeTypeRoleRefusal,
  roleNotOnScopeType,
  scopeTypePlanOf,
  scopeTypePlanOfManifest,
  scopeTypeRuns,
  type ScopeTypePlan,
  ulid,
  SCHEDULE_CLAIM_MS,
  withheldOpsFailure,
  type CarriedAway,
  type KeptCopy,
  type LoadMarker,
  KEPT_COPY_REFUSAL,
  capabilityTokenHash,
  checkBecomeInput,
  assertBecomeLinkStateIds,
  plausibleSessionToken,
  type AccessLogFilter,
  type AuditLogFilter,
  type OpsFailureFilter,
  type OpsFailureInput,
  type AuditedOperationRef,
  type AuditedOperationRow,
  type IssueFilter,
  type TelemetryPruneReport,
  type AppliedMigration,
  type SweepRunFilter,
  type SweepRunInput,
  type ModelUsageFilter,
  type ModelUsageInput,
  type ModelUsageWindow,
  type ModelUsagePricing,
  type BuildUsageInput,
  type TenantBuildUsageFilter,
  type TenantBuildUsageRow,
  type TenantModelUsageMeterFilter,
  type TenantModelUsageMeterRow,
  foldModelUsage,
  type BlobStoreProvisionInput,
  type BlobStoreRecord,
  type ScopeAttachments,
  type AttachmentUploadInput,
  type OpenedAttachment,
  type OpenedAttachmentStream,
  type AttachmentOpenOptions,
  type TenantBlobStore,
  type ExecutorDeadLetter,
  type ExecutorDrainReport,
  type ExecutorHandler,
  type ExecutorOutcome,
  type MembershipChange,
  type MembershipChangeResult,
  type MembershipCopy,
  type MembershipCopyResult,
  type ScopeMembershipChange,
  type ScopeMembershipResult,
  type ScopeMembershipState,
  type ExecutorOwed,
  EXECUTOR_OWED_LIMIT,
  type ScopeRoleWriter,
  type ExecutorScope,
  type ExecutorRetryPolicy,
  type MigrateScopeOutcome,
  type MigrationFrontier,
  backoffAt,
  resolveRetryPolicy,
  executorOutcomeOf,
  isDeliveryRefusal,
  refusalJournalText,
  isSecretBoxConfigured,
  unconfiguredSecretBox,
  createSubjectKeys,
  isAdminArchiveOwner,
  type DirectoryOutboxReadOptions,
  guardSecretBox,
  assertEnvironmentSetting,
  openEnvironmentSecretRows,
  type EnvironmentSecretRow,
  type EnvironmentSettingWrite,
  type SealedSecret,
  secretBoxCanaryPreflight,
  secretBoxCanaryReceipt,
  type SecretBoxCanaryMode,
  type SecretBoxCanaryPreflightReport,
  generateSealingKeyPair,
  openSealed,
  ImpersonationRefused,
  assertSessionUsable,
  impersonationRowValues,
  mapImpersonationRow,
  newImpersonationSession,
  type ImpersonationRow,
  type SubjectKeys,
  type ConnectorContext,
  type ConnectorHandler,
  type ConnectorOptions,
  type FetchLike,
  type SecretBox,
  type HostAdmin,
  type ScopeSeatResult,
  type ConnectionNamedBy,
  type ConnectionOfTenant,
  type ReconcileOutcome,
  type ModuleRegistration,
  type OperationHandler,
  type PermissionChecker,
  type ProvisionScopeInput,
  type RoleFilter,
  type ScheduleRegistration,
  type ScheduleRunReport,
  type ScheduleTick,
  type ScheduleStateKind,
  type ScopeFilter,
  type FleetScopeFilter,
  type FleetScopePage,
  type ScopeListing,
  type ScopeHost,
  type ScopeStub,
  type PersonScopeOptions,
  type ScopeStubOptions,
  type InvokeOptions,
  type SqlValue,
  type TenantRelationalStore,
  type TenantStoreProvisionInput,
  type TenantStoreRecord,
  type FreshnessRegistration,
  type FreshnessReport,
  jobRunOf,
  jobPassOf,
  assertLeaseMs,
  runDueJobRuns,
  SYSTEM_DOOR_WAIT,
  startJobRun,
  assertWaitsNameProcesses,
  declaredJobsOf,
  PROCESS_NO_STARTER_NOTE,
  processStarterSubject,
  startedUnderOf,
  type ProcessPass,
  type ProcessPassHooks,
  type DeclaredJob,
  type JobDeclarations,
  attachmentTextJob,
  assertAttachmentExtractors,
  resolveAttachmentTextBounds,
  assertJobRegistrable,
  ATTACHMENT_TEXT_BACKFILL_JOB,
  ATTACHMENT_TEXT_JOB,
  ATTACHMENT_TEXT_RECHECK_JOB,
  kernelJobFor,
  attachmentTextBackfillJob,
  attachmentExtractorSetKey,
  attachmentTextRecheckJob,
  searchLimit,
  searchMatchExpression,
  type AttachmentExtractor,
  type AttachmentTextBackfillBatch,
  type AttachmentTextBounds,
  type AttachmentTextRecheckPage,
  type ExtractionOutcome,
  type JobDriveReport,
  type JobDueKey,
  type JobHandler,
  type JobRun,
  type JobRegistration,
  type JobRunClaim,
  type JobRunFilter,
  type JobPass,
  type JobPassOpen,
  type JobPassPage,
  type JobPassRow,
  type JobRunPatch,
  type JobRunScope,
  type JobRunRow,
  type JobRunStore,
  type JobStepRow,
  type StartJobRunInput,
  type LiveReadSurface,
  type SubjectRedactionCounts,
  type LegacySubjectRedactionCounts,
  type SubjectTextTarget,
  globalFetch,
  fetchLikeOf,
  deadlineFetch,
  openedRecorded,
  recordedConnectorFetch,
  assertRedrainWindow,
  platformRequestOf,
  type PendingPlatformRequestRawPage,
  type PlatformRequestRawRow,
  undrainedEventsOf,
  undrainedOffsetOf,
  type UndrainedEvents,
  type UndrainedRead,
  type OutboxSubscriber,
  outboxSubscribersOf,
  pruneInputOf,
  type SwitchOutcome,
  type SwitchedOff,
  type SystemSwitchReassert,
  type SystemSwitchReassertOptions,
  inUnitMovesToAudit,
  staleCarryRevertRow,
  staleCarryReverts,
  type SystemSwitchRecordFilter,
  type SystemSwitchRecordRow,
  type SwitchKind,
  type SwitchRecordPrior,
  type SwitchRecordWrite,
  type RecordedOffCarry,
  type SwitchCarryWire,
  recordedOffFromWire,
  peerSubjectRef,
  SWITCH_KINDS,
  reassertActionOf,
  reassertEntry,
  reassertOffRow,
  reassertOnRow,
  switchActionOf,
  switchAuditSubject,
  recordAuditOutcome,
  auditedCapabilityRevoke,
  auditedScopePermissionWrite,
  auditWarningOf,
  switchNotFoundMessage,
  recordWriteSuperseded,
  switchSubjectOf,
  switchSupersededMessage,
  withRecorded,
  type SystemScheduleState,
  type PeerGrantsRow,
  type SystemGrantsEntry,
  systemSwitchedOffMessage,
  tenantSystemSwitchedOffMessage,
  CrossVerticalRegistry,
  importCursorSourceOf,
  exportBreaksOf,
  exportBreakRefusal,
  assertPromoteReviewCurrent,
  promoteRaceRefusal,
  servingRaceRefusal,
  migratesFrom,
  servedFromRow,
  type ServedFrom,
  rebindRaceRefusal,
  type ExpectedServing,
  type ReviewedVersion,
  bindExportBreaksOf,
  bindExportBreakRefusal,
  scopeMoveOf,
  runningVersionOf,
  strandJudgmentsOf,
  boundShapesOfColumn,
  installReconciled,
  type InstallsReconciled,
  type ServingPointer,
  collectPeers,
  contractsColumnOf,
  peerBindingOf,
  type ContractBindingTo,
  type ContractBindingsApplied,
  type ContractBindingsOfTarget,
  peerCallerAt,
  peerSeats,
  type PeerSeatCap,
  connectorCallRecord,
  noopConnectorCallRecorder,
  recordConnectorCall,
  settleConnectionUse,
  splitManifestMigrations,
  publishedMigrationDigest,
  migrationChangeRefusal,
  recordedStoreClasses,
  type ConnectionUseOutcome,
  type ConnectorCallRecorder,
  unknownRoleError,
  type ScopeRoleHolder,
  assertRowLimit,
  assertRowOffset,
  emptyImportResult,
  type RelayScopeDoors,
  INERT_SCOPE_REASON,
  lifecycleReceipt,
  backgroundPauseRefusal,
  lifecycleRefusal,
  scopeNotHeldRefusal,
  unknownScopeRefusal,
  isPrimaryScope,
  isPrimaryScopeRow,
  sealingKeysForReach,
  asyncInvocationId,
  asyncLinePass,
  assertNoCallerPurge,
  parseScopeDelegation,
  delegationCeilingOf,
  heldKeysOf,
  type Holdings,
  type ScopeDelegation,
  purgeReportOf,
  purgeStillDue,
  cadenceSlackMs,
  assertBoundOperations,
  registerTrashTargets,
  assertModuleDeclared,
  noteDeclaredKeys,
  noteReservedKeys,
  reservedGrantRefusal,
  reservedRoleRefusal,
  reservedRoleSetRefusal,
  loadedFromScopeNote,
  reservedShapeRefusal,
  SEAT_HOLDING_SCOPE_STATUSES,
  dumpRoleRefusal,
  dumpRoleState,
  type DumpTable,
  type RoleState,
  type DeclaredPermissions,
  type PurgePass,
  type AsyncLinePass,
  type EmittedReport,
  type AsyncUnit,
  type FindingChange,
  type FindingPruneReport,
  memberAddedAudit,
  shapeTopUpBatch,
  type ConnectLinkKeyRow,
  type ScopeStorageAttempt,
  type ScopeStorageFilter,
  type ScopeStorageReadingInput,
  type RequestDayFilter,
  type RequestDayReadInput,
  type RequestRollupDayFilter,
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
  type TenantRequestMeterRow,
  type RequestMeterDayRow,
  type MeterDayFilter,
  type MeterDayTakeFilter,
  type MeterDayTakeInput,
  type StaleScopeFilter,
  type StaleScopeTakeFilter,
  type StaleScopeTakeInput,
  type StaleScopeTakeResult,
  type MeterDayTakeResult,
  type WokenMeterDayResult,
  type TenantStoragePruneResult,
  type MeterDayComparisonReading,
  verticalOwnerNow,
} from '@substrat-run/kernel';
import { fenceAttachmentSweep, missingAttachmentStore, sweepOrphanAttachments, unsettledCopyRefusal, type OrphanSweepReport, type OrphanSweepRequest } from '@substrat-run/kernel';
import { ConnectorRevokeUnsupported, releaseScopeHostnames } from '@substrat-run/kernel';
import { assertWireAuthFilter, wireAuthAccessTarget, COPY_RESTORE_FENCE_LAPSED, scopeScriptCopyOf, type CopyRestoreFence, type ScopeCopyMoveConfirmation, type ErasureEpochStamp, type SubjectErasureFence, type VerticalScopeStore, type DeploymentWireAuthFilter, type WireDownChannelRecord, type OutsideConnectorReleaseFilter, type OutsideConnectorReleaseRecord, type StudioAdmissionRecord, type PassReceiptPriorRecord, type StoreDriverAttestationRecord, type StoreDriverGoodRolloutRecord, type WireWalkPassRecord, type ScopeCopyBackfillResult, type ScopeCopyRole, type ScopeScriptCopyRow, type ScriptHolds } from '@substrat-run/kernel';
import { attributedView, isModuleErasureCounts, moduleErasurePlan, moduleRowsErased, callReservedStoreOperation, readStoreDump, writeStoreDump, callScopeStore, observeStoreCall, proofCheckedStoreInvoke, replayStoreErasures, storeOnBehalfUnverifiable, type ReservedStoreResult, scopeStoreLifecycleOf, scopeStoreRunnersOf, type ScopeStoreHostOptions, type ScopeStoreLifecycle, type ScopeStoreRunner, type ScopeStoreStubOptions, type StoreErasureReplay, type StoreStub } from '@substrat-run/kernel';
import { PLATFORM_BINDING_PREFIX, PLATFORM_STORE_CODE, SCOPE_STORE_ACTOR_HEADER, parseTraceparent, scopeSignIn, scopeStoreBindingName, scopeStoreObjectName, STORE_CALL_URL, storeAnswerOf, StoreError, TRACEPARENT_HEADER, type ReservedStoreOperation, type StoreRequest } from '@substrat-run/contracts';
import { currentTraceparent } from '@substrat-run/kernel/invocation-line';
import { callTraceIdOf } from '@substrat-run/kernel';
import type { PlatformRequestSettle, ShapeCursor } from '@substrat-run/kernel';
import type {
  StoreDriverApprovalRecord,
  StoreDriverHoldMode,
  StoreScriptQuietRecord,
  StoreDriverRebuildFailure,
  StoreDriverRebuildRecord,
  StoreDriverReleaseRecord,
  StoreDriverRevokeWalkRecord,
  StoreDriverRolloutAction,
  StoreDriverRolloutRecord,
  StoreDriverRolloutState,
  StoreDriverRolloutTarget,
  StoreDriverState,
} from '@substrat-run/kernel';
import {
  isOrangeToOrange,
  isUpgradeRequest,
  LIVE_PRINCIPAL_HEADER,
  LIVE_SCOPE_HEADER,
  LIVE_SUBSCRIBE_PATH,
  LIVE_TENANT_HEADER,
  LIVE_WITHIN_HEADER,
  LIVE_EXPIRES_HEADER,
  liveInstant,
  encodeLiveWithin,
  liveRefusalStatus,
  liveWithinOf,
  READS_EMAIL_HEADER,
  READS_SOCKET_PATH,
  READS_TABLE_HEADER,
  toHeaderText,
} from './live-reads.js';
import { tenantStoreDatabaseName, type D1TenantStores } from './d1.js';
import { blobStoreBucketName, r2TenantBlobStore, workerdSha256, type R2BlobStores } from './r2.js';
import type {
  AccessLogRow,
  AuditLogQuery,
  IssueQuery,
  OpsFailureQuery,
  SweepRunQuery,
  SweepRunRow,
  OpsFailureRow,
  ModelUsageQuery,
  ModelUsageRow,
  ChannelHistoryRow,
  ChannelRow,
  ConnectionDoRow,
  ConnectionGrantDoRow,
  EntitlementRow,
  HostnameRow,
  MemberTupleRow,
  OrgRow,
  RoleRow,
  RouteRow,
  ScopeRow,
  VerticalRow,
  VersionRow,
  VersionListRow,
  LifecycleTargetRow,
  RepliedMethod,
} from './control-plane-do.js';
import { unwrapReply, type DoReply } from './do-reply.js';
import {
  classMoveTarget,
  copyAndSeal,
  FACET_MOVE_CALL_HOLD_MS,
  definiteMoveFailure,
  FacetMoveError,
  FACET_MOVE_MAX_STALLS,
  servingScopeStub,
  stalledOut,
  SUPERSEDED_TRANSITION_REFUSAL,
  type CopyAndSealAnswer,
  type FacetMoveCheck,
  type FacetMoveCopyProgress,
  type FacetMoveRegistration,
  type FacetMoveSide,
  type ScopeClass,
} from './scope-facet-move.js';

/**
 * `CloudflareScopeHost` — the coordinator (design doc §5.7). It runs in the
 * Worker isolate; every scope's execution runs in a ScopeDO, and the whole
 * directory lives in the singleton ControlPlaneDO. This facade is the seam
 * between them.
 *
 * The directory is now DURABLE. `HostAdmin` is an ASYNCHRONOUS interface (D-14):
 * every method returns a Promise, which is exactly what lets the tenant
 * registry, scope lifecycle, roles, entitlements, identities, and the admin
 * audit log live in the ControlPlaneDO rather than in Worker-isolate memory — a
 * production coordinator is stateless across requests, so nothing directory-
 * shaped may be held here. Each admin method `await`s its RPCs directly (the
 * ControlPlaneDO is single-threaded, so write order is preserved) and audits
 * only when the effect actually changed something, mirroring the pure adapter's
 * idempotency. Provision and getScope gate against the ControlPlaneDO too.
 *
 * What the coordinator DOES keep in memory is registration-mechanics bookkeeping
 * (module ids, operation bindings, withdrawals, the entitlement key per
 * operation): that is code-time, derived from the bundled modules, not durable
 * directory state.
 *
 * Tuple ROUTING stays here (the scope-tuples-live-in-ScopeDO invariant the
 * checker depends on): scope-level tuples → the owning ScopeDO via
 * `scopeStub().writeTuple`; tenant-level tuples → `cp.writeTenantTuple`. Zod
 * parsing stays here too, so only clean data crosses to the DO and the DO throws
 * only plain Errors whose messages survive the RPC hop.
 */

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
      /** The `connector:<provider>` routing key a CP-less host enqueues under (#574 phase 3). */
      provider: string;
    };

/** DO row → contract shape. Never reads the secrets table — that is the split. */
const toConnection = (r: ConnectionDoRow): Connection =>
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
    releaseDigest: r.release_digest ?? null,
  });

export interface ControlPlaneStub {
  /** #113: one of `REPLIED_METHODS`, its refusal answered as data (`ControlPlaneDO.reply`). */
  reply<M extends RepliedMethod>(
    method: M,
    args: Parameters<ControlPlaneStub[M]>,
  ): Promise<DoReply<Awaited<ReturnType<ControlPlaneStub[M]>>>>;
  /** #1713: hosted scopes and their directory lifecycle (`ControlPlaneDO.lifecycleTargets`). */
  lifecycleTargets(filter: {
    tenantId?: string;
    scopeId?: string;
    drift?: boolean;
    unrecorded?: boolean;
    limit?: number;
  }): Promise<LifecycleTargetRow[]>;
  /** #1713: what a scope's deployment acknowledged holding; K-69 (#3540): and which deployment that was. */
  recordLifecycleReceipt(scopeId: string, delivered: string, at: string, tenantRecorded?: boolean, deployment?: string | null, tenantId?: string): Promise<void>;
  /** #2016: note the heal's tenant-record asks, success or failure, so the walk rotates. */
  recordTenantAsks(scopeIds: string[], at: string, tenantOf?: Readonly<Record<string, string>>): Promise<void>;
  /** #3119: count a failed delivery; `news` says whether it earns an ops-failure row. */
  recordLifecycleFailure(
    scopeId: string,
    wanted: string,
    deployment: string,
    error: string,
    at: string,
    tenantId?: string,
  ): Promise<{ failures: number; news: boolean; retryAt: string }>;
  /** #1713: raise the directory's epoch to at least this; answers the epoch now. */
  raiseLifecycleEpoch(atLeast: number): Promise<number>;
  createTenant(
    id: string,
    slug: string,
    name: string,
    createdAt: string,
    provisionedByTenant: string | null,
    audit: AdminEntry,
  ): Promise<Tenant | null>;
  setTenantStatus(tenantId: string, status: TenantStatus, audit: AdminEntry): Promise<string>;
  setTenantName(tenantId: string, name: string, audit: AdminEntry): Promise<string>;
  setServingHold(tenantId: string, until: string | null, audit: AdminEntry): Promise<{ payer: string; tenants: string[]; changed?: string[] }>;
  servingHoldOf(tenantId: string): Promise<string | null>;
  claimServingCheck(tenantId: string, at: string, notBefore: string): Promise<{ payer: string; notice: string | null; heldUntil: string | null; pausedUntil?: string | null } | null>;
  servingPayersDue(tenantIds: readonly string[], notBefore: string): Promise<string[]>;
  recordServingNotice(payer: string, notice: string): Promise<boolean>;
  setBackgroundPause(tenantId: string, until: string | null, audit: AdminEntry): Promise<{ payer: string; tenants: string[]; changed?: string[] }>;
  backgroundPauseOf(tenantId: string): Promise<string | null>;
  backgroundHoldOf(tenantId: string): Promise<string | null>;
  tenantStatusOf(tenantId: string): Promise<string | null>;
  reapTenant(tenantId: string, audit: AdminEntry, deletingBy?: string): Promise<string>;
  getTenant(tenantId: string): Promise<Tenant | undefined>;
  listTenants(page?: ListPage & { provisionedByTenant?: string }): Promise<Tenant[]>;
  getTenantStore(
    tenantId: string,
    vertical: string,
    binding: string,
  ): Promise<{ kind: string; ref: string } | undefined>;
  putTenantStore(row: {
    tenantId: string;
    vertical: string;
    binding: string;
    kind: string;
    ref: string;
    createdAt: string;
  }, audit?: AdminEntry): Promise<{ kind: string; ref: string }>;
  listTenantStores(filter: { tenantId?: string; vertical?: string }): Promise<
    {
      tenant_id: string;
      vertical: string;
      binding: string;
      driver: string;
      ref: string;
      created_at: string;
    }[]
  >;
  recordStoreDriverRelease(input: { driver: string; sha256: string; sourceCommit: string; actor: string; at: string }, audit?: AdminEntry): Promise<{
    record: StoreDriverReleaseRecord;
    created: boolean;
  }>;
  getStoreDriverRelease(driver: string, sha256: string): Promise<StoreDriverReleaseRecord | undefined>;
  storeDriverApprovals(driver: string): Promise<StoreDriverApprovalRecord[]>;
  liveStoreDriverApproval(driver: string, sha256: string): Promise<StoreDriverApprovalRecord | undefined>;
  approveStoreDriverReleaseAndAudit(input: {
    driver: string; sha256: string; reason: string;
    sourceReferences: StoreDriverApprovalRecord['sourceReferences'];
    isolationReview: StoreDriverApprovalRecord['isolationReview'];
    schema: number; foundation?: number; className: string; operations: readonly string[]; actor: string; at: string;
  }, audit: AdminEntry): Promise<StoreDriverApprovalRecord>;
  storeDriverRevokeWalk(approvalId: string): Promise<StoreDriverRevokeWalkRecord | undefined>;
  recordStoreDriverRevokeWalk(input: {
    approvalId: string; driver: string; holder: string; cursor: string | null;
    actor: string; reason: string; rolloutSeq: number;
  }): Promise<StoreDriverRevokeWalkRecord>;
  revokeStoreDriverReleaseAndAudit(input: {
    approvalId: string; driver: string; sha256: string; holder: string;
    actor: string; at: string; reason: string; emergency: boolean;
  }, audit: AdminEntry): Promise<StoreDriverApprovalRecord>;
  storeDriverState(driver: string): Promise<StoreDriverState>;
  storeDriverDeclarations(driver: string): Promise<{ verticals: { vertical: string; stores: VerticalScopeStore[] }[]; unreadable: string[] }>;
  storeDriverRolloutPending(input: { driver: string; sha256: string; action: StoreDriverRolloutAction; limit: number }): Promise<{
    verticals: StoreDriverRolloutTarget[];
    pending: number;
    walked: number;
    unreadable: string[];
  }>;
  storeDriverRolloutWalked(input: { driver: string; seq: number; limit: number }): Promise<{ verticals: StoreDriverRolloutTarget[]; walked: number }>;
  holdStoreDriver(input: { driver: string; holder: string; mode: StoreDriverHoldMode; ttlMs: number; renew?: boolean; rolloutSeq?: number }): Promise<boolean>;
  releaseStoreDriverHold(input: { driver: string; holder: string }): Promise<void>;
  storeScriptQuiet(input: { scriptName: string }): Promise<StoreScriptQuietRecord | null>;
  noteStoreScriptQuiet(input: { scriptName: string; driver: string; vertical: string }): Promise<StoreScriptQuietRecord>;
  clearStoreScriptQuiet(input: { scriptName: string } | { vertical: string }): Promise<void>;
  recordStoreScriptDeleted(input: { scriptName: string; driver: string; vertical: string; quietSince: string }, audit: AdminEntry): Promise<void>;
  beginStoreDriverRollout(input: {
    driver: string;
    sha256: string;
    action: StoreDriverRolloutAction;
    holder: string;
    actor: string;
    at: string;
  }, audit?: AdminEntry): Promise<StoreDriverRolloutRecord>;
  finishStoreDriverRollout(input: {
    driver: string;
    seq: number;
    holder: string;
    state: Exclude<StoreDriverRolloutState, 'rolling'>;
    detail: string | null;
    walked?: readonly StoreDriverRolloutTarget[];
    at: string;
  }, audit?: AdminEntry): Promise<StoreDriverRolloutRecord>;
  storeDriverRebuild(driver: string): Promise<StoreDriverRebuildRecord | undefined>;
  claimStoreDriverRebuild(input: { driver: string; fingerprint: string; holder: string; ttlMs: number; at: string; restart?: boolean; attestedBy?: string }): Promise<StoreDriverRebuildRecord | null>;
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
  }): Promise<StoreDriverRebuildRecord>;
  getBlobStore(
    tenantId: string,
    vertical: string,
    binding: string,
  ): Promise<{ kind: string; ref: string } | undefined>;
  putBlobStore(row: {
    tenantId: string;
    vertical: string;
    binding: string;
    kind: string;
    ref: string;
    createdAt: string;
  }, audit?: AdminEntry): Promise<{ kind: string; ref: string }>;
  listBlobStores(filter: { tenantId?: string; vertical?: string }): Promise<
    {
      tenant_id: string;
      vertical: string;
      binding: string;
      kind: string;
      ref: string;
      created_at: string;
    }[]
  >;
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
      /** #2993: the declared type, NULL for 'home'; absent from a host with no declared types. */
      scopeType?: string | null;
      /** #2995: the parent a provision-child names, fixed and judged again in the write's unit. */
      parentScopeId?: string;
      /**
       * #3625: an install (`true`), refused in the write's unit while the app has a home scope in the
       * tenant. #2993: `'sibling'`, a sibling of an app that declares scope types, refused the same way.
       */
      claimsHome?: boolean | 'sibling';
    },
    createdAt: string,
  ): Promise<boolean>;
  setMigrationState(
    scopeId: string,
    schemaVersion: string,
    failure: { version: string; error: string } | null,
    tenantId?: string,
  ): Promise<void>;
  listScopes(
    filter: { tenantId?: string; status?: string[]; vertical?: string; parentScopeId?: string } & ListPage,
  ): Promise<ScopeRow[]>;
  getScopeRecord(tenantId: string, scopeId: string): Promise<ScopeRow | undefined>;
  /** K-68 3f, B3: one page of every tenant's scopes from the install indexes; null where they are not read. */
  listFleetScopes(filter: { status?: string[]; limit: number; cursor?: string; order?: 'asc' | 'desc' }): Promise<{
    rows: ScopeRow[];
    nextCursor: string | null;
    asOf: string | null;
    apps: number;
  } | null>;
  /** #2178: `PROVISIONED_VERSIONS_SQL` — the versions the scopes a promote or a serve moves last reconciled. */
  provisionedVersionsOf(vertical: string, serving: ServingPointer | null, ownerTenant: string | null): Promise<InstallsReconciled[]>;
  /** #2993 part 4: the types other than `home` the vertical's unreaped scopes hold. */
  scopeTypesHeldBy(vertical: string, servingRef?: string): Promise<string[]>;
  /** The getScope gate's refusal as data, null when access is allowed (#1718). */
  scopeAccessRefusal(
    tenantId: string,
    scopeId: string,
  ): Promise<{ code: ErrorCode | null; message: string; reason?: string } | null | undefined>;
  /** A scope lifecycle transition, its refusal answered as data (#1718). */
  transitionScopeOrRefusal(
    tenantId: string,
    scopeId: string,
    from: string[],
    to: ScopeStatus,
    action: string,
  ): Promise<
    | { ok: true; status: string; vertical: string | null }
    | { ok: false; code: ErrorCode | null; message: string }
  >;
  /** #2995: archive a scope and its children in one unit; a refused parent archives none. */
  archiveScopeFamilyOrRefusal(
    tenantId: string,
    scopeId: string,
    from: string[],
    action: string,
  ): Promise<
    | { ok: true; status: string; vertical: string | null; children: { scopeId: string; status: string; vertical: string | null }[] }
    | { ok: false; code: ErrorCode | null; message: string }
  >;
  /** #2995: a scope's children in the given statuses, oldest first. */
  childScopeIds(tenantId: string, parentScopeId: string, statuses: string[]): Promise<string[]>;
  /** Kept for a coordinator from before #2447: the previous role, or null; a refusal is thrown. */
  defineRole(tenantId: string, role: RoleDefinition): Promise<RoleDefinition | null>;
  /** #2447: judged in the unit against `reservation` and the tenant's other roles; a refusal writes nothing. */
  defineRoleOrRefusal(
    tenantId: string,
    role: RoleDefinition,
    reservation: { reserved: string[]; declared: string[] },
    seatedInScopes: boolean,
    audit: AdminEntry,
  ): Promise<{ before: RoleDefinition | null } | { refused: string }>;
  listRoles(filter: { tenantId?: string; source?: string } & ListPage): Promise<RoleRow[]>;
  getRole(tenantId: string, key: string): Promise<RoleDefinition | undefined>;
  /** #2526: a tenant tuple and its admin row, in one unit. */
  writeTenantTuple(
    tenantId: string,
    subject: string,
    relation: string,
    object: string,
    expiresAt: string | null,
    audit: AdminEntry,
  ): Promise<void>;
  /** #2526: `assignRole` at the tenant node — the reservation judged, the tuple and its row. */
  assignTenantRole(tenantId: string, principal: string, roleKey: string, reserved: string[], audit: AdminEntry): Promise<{ refused?: string }>;
  /** #2526: a tenant tuple naming an org and its row, refused `not_found` without the org. */
  writeOrgTenantTuple(
    tenantId: string,
    orgId: string,
    subject: string,
    relation: string,
    object: string,
    expiresAt: string | null,
    audit: AdminEntry,
  ): Promise<void>;
  /** #1743: a tenant-level `system:` grant — answers the switched-off scopes; empty = written, with its row (#2526). */
  writeTenantSystemGrant(
    tenantId: string,
    moduleId: string,
    relation: string,
    expiresAt: string | null,
    audit: AdminEntry,
  ): Promise<string[]>;
  /** All of a tenant's identity links — for identity-link projection (#406). */
  dumpTenantIdentities(
    tenantId: string,
  ): Promise<{ provider: string; external_id: string; principal_id: string; scope_id: string | null }[]>;
  /** All of a tenant's tenant-level tuples (incl tombstones) — for scope-local projection. */
  dumpTenantTuples(
    tenantId: string,
  ): Promise<{ subject: string; relation: string; object: string; expires_at: string | null; revoked_at: string | null }[]>;
  readRoute(hostname: string): Promise<RouteRow | undefined>;
  /** #1706: "vertical Y in tenant T", by the kernel's one rule — see `HostAdmin.resolveVerticalInstance`. */
  resolveVerticalInstance(tenantId: string, vertical: string): Promise<VerticalResolution>;
  resolvePeerInstance(tenantId: string, callerScopeId: string, vertical: string): Promise<unknown>;
  peerBinding(tenantId: string, callerScopeId: string, vertical: string): Promise<{ /** Absent from a directory that predates the one name rule. */ vertical?: string; target_scope_id: string; invalidated: number; contracts?: string | null; people?: number | null } | undefined>;
  peerBindings(tenantId: string, callerScopeId: string): Promise<{ vertical: string; target_scope_id: string; invalidated: number; contracts?: string | null; people?: number | null }[]>;
  /** App contracts step 5: the live contract bindings pointing at a scope (kernel `contractBindingsToIn`). */
  contractBindingsTo(tenantId: string, targetScopeId: string): Promise<ContractBindingTo[]>;
  contractBindingTargets(): Promise<ContractBindingsOfTarget[]>;
  /**
   * `contracts` (step 5): the column's value as `contractsColumnOf` writes it; null keeps the row's.
   * `people` (K-63): record the target as the caller's people master (`true`), take it off (`false`),
   * or keep the row's (absent).
   */
  setPeerBinding(tenantId: string, callerScopeId: string, vertical: string, targetScopeId: string | null, contracts?: string | null, keepHeld?: boolean, people?: boolean | null, expectHeld?: boolean): Promise<
    { ok: true; changed: boolean; previous: string | null } |
    { ok: false; code: 'not_found' | 'conflict'; message: string }
  >;
  /** #3625 (K-64): the home scope of (tenant, app, environment), or null (kernel `homeScopeIn`). */
  homeScopeOf(tenantId: string, vertical: string, environment?: string): Promise<string | null>;
  /** D-83 (#3530 step 3): an app's environments, production first. */
  listEnvironments(tenantId: string, vertical: string): Promise<AppEnvironment[]>;
  /** Called through `reply`, so a refusal keeps its code. */
  defineEnvironmentAndAudit(
    input: { tenantId: string; vertical: string; name: string }, by: string, audit: AdminEntry,
  ): Promise<{ environment: AppEnvironment; created: boolean }>;
  removeEnvironmentAndAudit(input: { tenantId: string; vertical: string; name: string }, audit: AdminEntry): Promise<{ removed: boolean }>;
  /** #3530 step 4; called through `reply`. False when the record moved since `expected`. */
  setEnvironmentServingAndAudit(
    input: { tenantId: string; vertical: string; name: string },
    next: EnvironmentServing,
    expected: EnvironmentServing | null,
    audit: AdminEntry,
    claim?: string,
    acknowledge?: EnvironmentServeAcknowledgement,
    change?: EnvironmentServeChange,
  ): Promise<boolean>;
  /** #3530 step 4: an environment's serve lease; called through `reply`. */
  claimEnvironmentServe(input: { tenantId: string; vertical: string; name: string }, claim: string, leaseMs: number): Promise<boolean>;
  releaseEnvironmentServe(input: { tenantId: string; vertical: string; name: string }, claim: string): Promise<void>;
  /** #3530 step 6: an environment given connections of its own; called through `reply`. */
  setEnvironmentEffectsAndAudit(
    input: { tenantId: string; vertical: string; name: string }, effects: EnvironmentEffects, audit: AdminEntry,
  ): Promise<{ changed: boolean; before: EnvironmentEffects }>;
  /** D-83 (#3530): an environment's recording for an app with no pair; called through `reply`. */
  setEnvironmentPeerRecordingAndAudit(
    input: { tenantId: string; vertical: string; name: string }, target: string, recording: PeerRecording | null, audit: AdminEntry,
  ): Promise<{ changed: boolean; had: boolean }>;
  /** D-93 Q3: a connector recording an environment holds; called through `reply`. */
  setEnvironmentConnectorRecordingAndAudit(
    input: { tenantId: string; vertical: string; name: string }, provider: string, recording: ConnectorRecording | null, audit: AdminEntry,
  ): Promise<{ changed: boolean; had: boolean }>;
  /** D-83 (#3530): an environment paired with an environment of another name of a target app; called through `reply`. */
  setEnvironmentPeerPairAndAudit(
    input: { tenantId: string; vertical: string; name: string }, target: string, pair: string | null, audit: AdminEntry,
  ): Promise<{ changed: boolean; before: string | null }>;
  /** D-83 (#3530): an environment's own value for a declared setting; called through `reply`. */
  setEnvironmentSettingAndAudit(
    input: { tenantId: string; vertical: string; name: string }, key: string, value: string | null, audit: AdminEntry,
  ): Promise<EnvironmentSettingWrite>;
  /** D-83 (#3530): an environment's own secret for a declared setting, already sealed; called through `reply`. */
  setEnvironmentSecretAndAudit(
    input: { tenantId: string; vertical: string; name: string }, key: string, sealed: SealedSecret, at: string, audit: AdminEntry,
  ): Promise<EnvironmentSettingWrite>;
  /** D-83 (#3530): an environment's secrets, sealed as they are held. */
  environmentSecrets(input: { tenantId: string; vertical: string; name: string }): Promise<EnvironmentSecretRow[]>;
  /** #3530 step 6: which connections the scope's effects may go through. */
  connectionReach(tenantId: string, scopeId: string): Promise<ConnectionReach>;
  recordedConnector(tenantId: string, scopeId: string, provider: string): Promise<RecordedConnector | null>;
  /** #2526: the guard, the demotion, the bind and its row, one unit; called through `reply`. */
  bindHostnameInDirectory(h: {
    hostname: string; tenantId: string; scopeId: string;
    surface: string; region: string | null; canonical: boolean; createdAt: string;
  }, audit: AdminEntry): Promise<void>;
  setHostnameStatus(hostname: string, status: string, note: string | null, audit?: AdminEntry): Promise<boolean>;
  setHostnameIssuance(
    hostname: string,
    fields: {
      status: string;
      note: string | null;
      customHostnameId?: string | null;
      validationRecords: string | null;
    },
    audit?: AdminEntry,
  ): Promise<boolean>;
  deleteHostname(hostname: string, owner?: { tenantId: string; scopeId: string }, audit?: AdminEntry): Promise<{ tenant_id: string; scope_id: string; status: string } | null>;
  listHostnames(
    filter: { tenantId?: string; scopeId?: string; status?: string; verticalSlug?: string } & ListPage,
  ): Promise<HostnameRow[]>;
  readVertical(slug: string): Promise<VerticalRow | undefined>;
  insertVertical(slug: string, name: string, source: string, ownerTenant: string | null, envSpec: string | null, installSpec: string | null, listed: number, createdAt: string,
    audit: AdminEntry, builtForScope?: string | null): Promise<void>;
  /** #2501: every period of a slug's ownership, oldest first. */
  listVerticalOwners(slug: string): Promise<VerticalOwnerPeriod[]>;
  updateVerticalManifestMeta(slug: string, envSpec: string | null, installSpec: string | null, listed?: number | null): Promise<void>;
  updateVerticalListed(slug: string, listed: number, audit: AdminEntry): Promise<void>;
  updateVerticalPublishRequest(slug: string, requestedAt: string, audit: AdminEntry): Promise<void>;
  updateVerticalInstallsBlocked(slug: string, blocked: number, audit: AdminEntry): Promise<void>;
  updateVerticalTenantProvisioner(slug: string, granted: number, audit: AdminEntry): Promise<void>;
  updateVerticalEmailSender(slug: string, granted: number, audit: AdminEntry): Promise<void>;
  updateVerticalTraceSampling(slug: string, serving: number, previews: number, audit: AdminEntry): Promise<void>;
  deleteVertical(slug: string, audit: AdminEntry, until?: string): Promise<void>;
  listVerticals(page?: ListPage): Promise<VerticalRow[]>;
  readVersion(id: string): Promise<VersionRow | undefined>;
  insertVersion(v: {
    id: string; verticalSlug: string; version: string; manifestDigest: string;
    permissionDigest: string; migrationDigest: string; deploymentRef: string | null;
    admission: string; admissionNote: string | null; manifestJson: string | null;
    originJson: string | null;
    migrations: DeclaredMigration[] | null;
    bundleDigest?: string | null;
    createdAt: string;
  }, audit: AdminEntry): Promise<void>;
  verticalScopeStores(slug: string): Promise<VerticalScopeStore[]>;
  readVersionMigrations(
    id: string,
  ): Promise<{ verticalSlug: string; migrations: DeclaredMigration[] | null } | undefined>;
  deploymentPage(owner: TenantId, cursor: string, limit: number, actor: string, onBehalfOf: OnBehalfOf | null, repositories?: ReadonlyMap<string, import('@substrat-run/contracts').ProjectRepositoryStatus>): Promise<import('@substrat-run/kernel').DeploymentPage | null>;
  versionSummary(verticalSlug: string): Promise<{ versionsTotal: number; gitRepo: string | null }>;
  listVersions(verticalSlug: string, page?: ListPage): Promise<VersionListRow[]>;
  /** #2528: judged in the DO's unit, which fills the row's `before` and `after`. */
  admitVersion(id: string, audit: AdminEntry, review?: { digest: string }): Promise<void>;
  rejectVersion(id: string, note: string, audit: AdminEntry): Promise<void>;
  /** #3374 (c): judged in the DO's unit, which fills the row's `before` and `after`. */
  setVersionRetirement(verticalSlug: string, id: string, retiresAt: string, audit: AdminEntry): Promise<void>;
  /** Set once in the DO's unit, which fills the row's `before` and `after`. */
  markVersionBundlePruned(verticalSlug: string, id: string, audit: AdminEntry): Promise<string | null>;
  clearVersionBundlePruned(verticalSlug: string, id: string, markedAt: string, audit: AdminEntry): Promise<boolean>;
  bindScopeVersion(scopeId: string, versionId: string, verticalSlug: string, expectedVersionId?: string | null, expectedErasureEpoch?: number, confirmMove?: ScopeCopyMoveConfirmation, servingRef?: string, expectedServing?: ExpectedServing, audit?: AdminEntry, environmentAcknowledge?: EnvironmentServeAcknowledgement): Promise<boolean>;
  /** #3638: the same bind, called through `reply`, so a named environment's checkpoint refusal arrives typed. */
  bindScopeVersionJudged(scopeId: string, versionId: string, verticalSlug: string, expectedVersionId?: string | null, expectedErasureEpoch?: number, confirmMove?: ScopeCopyMoveConfirmation, servingRef?: string, expectedServing?: ExpectedServing, audit?: AdminEntry, environmentAcknowledge?: EnvironmentServeAcknowledgement): Promise<boolean>;
  servesNow(expected: ExpectedServing): Promise<boolean>;
  scopeErasureEpoch(tenantId: string, scopeId: string): Promise<number>;
  recordDependentErasures(tenantId: string, subjectId: string, outcomes: readonly DependentErasure[], audit: AdminEntry): Promise<void>;
  dueDependentErasures(now: string, limit: number): Promise<OwedDependentErasure[]>;
  holdDependentErasures(tenantId: string, subjectId: string, dependents: readonly { vertical: string; scopeId: string }[]): Promise<void>;
  claimSubjectErasure(tenantId: string, scopeId: string, fence: SubjectErasureFence): Promise<boolean>;
  recordScopeScriptCopy(tenantId: string, scopeId: string, scriptRef: string, moveId: string, role?: ScopeCopyRole | null, loadStamp?: string | null, leaseMs?: number): Promise<'recorded' | 'reaping' | 'missing' | 'invalid'>;
  backfillScopeScriptCopy(tenantId: string, scopeId: string, scriptRef: string, audit: AdminEntry): Promise<ScopeCopyBackfillResult>;
  claimExpiredScopeScriptCopies(input: { now: string; leaseUntil: string; owner: string; limit: number; tenantId?: string; scopeId?: string }): Promise<ScopeScriptCopyRow[]>;
  beginScopeScriptReap(tenantId: string, scopeId: string, expiredBy?: string, unlessEnvironment?: boolean): Promise<'claimed' | 'pending' | 'missing' | 'not-due' | `environment:${string}`>;
  markScopeStoresFenced(tenantId: string, scopeId: string, whileTenantDeleting: boolean, audit: AdminEntry,
    deadlines?: { archivedBy?: string; deletingBy?: string }): Promise<void>;
  scopeStoresFencedAt(tenantId: string, scopeId: string): Promise<string | null>;
  settleScopeScriptCopy(tenantId: string, scopeId: string, scriptRef: string, moveId: string, state: string, loadStamp: string | null, revision: string | null, claimedBy?: string): Promise<boolean>;
  touchScopeScriptCopy(tenantId: string, scopeId: string, scriptRef: string, moveId: string): Promise<void>;
  renewScopeScriptCopy(tenantId: string, scopeId: string, moveId: string, leaseMs?: number): Promise<{ renewedAt: number; leaseUntil: string } | null>;
  listScopeScriptCopies(filter: { tenantId?: string; scopeId?: string; state?: string; limit?: number;
    after?: { scriptRef: string; moveId: string } }): Promise<ScopeScriptCopyRow[]>;
  scriptHolds(input: { refs: readonly string[]; vertical: string; limit: number }): Promise<ScriptHolds>;
  markScopeProvisioned(scopeId: string, versionId: string | null, retirementsFinished?: boolean, boundShapes?: string[], audit?: AdminEntry, contracts?: string[], entitlements?: string[]): Promise<void>;
  setVerticalServing(
    slug: string,
    s: { ref: string; versionId: string; doClassesJson: string; migrationTag: string },
    audit: AdminEntry,
    expected?: ServedFrom,
    supersede?: SupersedeMajor,
  ): Promise<boolean>;
  setEarlierMajorServing(
    slug: string,
    major: number,
    s: { ref: string; versionId: string; doClasses: string[]; migrationTag: string },
    expected: { versionId: string; doClasses: string[]; migrationTag: string },
    audit: AdminEntry,
  ): Promise<boolean>;
  readMigrationsExtracted(id: string): Promise<{ verticalSlug: string; digest: string | null } | undefined>;
  recordMigrationsExtracted(id: string, digest: string, audit: AdminEntry): Promise<void>;
  recordWireAuth(row: DeploymentWireAuth, audit: AdminEntry): Promise<boolean>;
  recordWireWalk(audit: AdminEntry): Promise<void>;
  wireDownChannel(): Promise<WireDownChannelRecord | null>;
  outsideConnectorReleases(filter: OutsideConnectorReleaseFilter): Promise<OutsideConnectorReleaseRecord[]>;
  studioAdmission(tenantId: string, scopeId: string): Promise<StudioAdmissionRecord | null>;
  studioAdmittedScopes(tenantId: string, limit: number): Promise<string[]>;
  passReceiptPrior(tenantId: string, scopeId: string, receiptAdminId: string): Promise<PassReceiptPriorRecord | null>;
  storeDriverAttestation(driver: string, registrationDigest: string): Promise<StoreDriverAttestationRecord | null>;
  storeDriverGoodRollout(driver: string, seq: number): Promise<StoreDriverGoodRolloutRecord | null>;
  wireWalkPasses(limit: number): Promise<WireWalkPassRecord[]>;
  listWireAuth(filter: DeploymentWireAuthFilter): Promise<DeploymentWireAuth[]>;
  setScopeServingRef(scopeId: string, servingRef: string | null, expectedErasureEpoch?: number, confirmMove?: ScopeCopyMoveConfirmation, audit?: AdminEntry): Promise<boolean>;
  setScopeExpiresAt(scopeId: string, expiresAt: string | null, audit: AdminEntry): Promise<boolean | string>;
  /** K-67: false for a scope the tenant does not hold, or one reaped. */
  recordScopeSignIn(tenantId: string, scopeId: string, signIn: { issuer: string; clientId: string } | null, audit: AdminEntry, hold?: string, versionId?: string): Promise<boolean>;
  /** K-67: one sign-in delivery at a time per scope (`SIGN_IN_HOLD_MS`); #4134: none for a version the scope does not serve. */
  beginScopeSignIn(tenantId: string, scopeId: string, signIn: { issuer: string; clientId: string } | null, audit: AdminEntry, versionId?: string, unrecorded?: boolean): Promise<{ hold: string } | { refused: 'busy' | 'not_found' | 'recorded' }>;
  abandonScopeSignIn(tenantId: string, scopeId: string, hold: string): Promise<void>;
  keepAlivePendingScopeCopy(tenantId: string, scopeId: string, moveId: string, status: string,
    expectedExpiresAt: string | null, expiresAt: string | null, audit: AdminEntry): Promise<boolean>;
  /** #2555: `onlyWhile` removes the scope only if still in that status, judged in the DO's unit. */
  deleteScopeDirectory(scopeId: string, onlyWhile?: 'provisioning', tenantId?: string): Promise<boolean | void>;
  readChannel(verticalSlug: string, channel: string): Promise<ChannelRow | undefined>;
  promoteChannel(
    from: string | null, history: ChannelHistoryRow, unlistedOnly: boolean, audit: AdminEntry,
    /** #3539: the K-65 refusal this promote earns if the vertical is listed, judged in the unit. */
    breakingWithinMajor?: string | null,
  ): Promise<boolean>;
  recordEarlierMajorPromote(
    slug: string, major: number, from: string, versionId: string, unlistedOnly: boolean, audit: AdminEntry,
    breakingWithinMajor: string | null,
  ): Promise<boolean>;
  listChannels(verticalSlug: string, page?: ListPage): Promise<ChannelRow[]>;
  insertChannelHistory(h: ChannelHistoryRow): Promise<void>;
  listChannelHistory(
    verticalSlug: string,
    channel?: string,
    page?: ListPage,
  ): Promise<ChannelHistoryRow[]>;
  readOrg(tenantId: string, orgId: string): Promise<OrgRow | undefined>;
  createOrg(
    orgId: string,
    tenantId: string,
    slug: string,
    name: string,
    createdAt: string,
  ): Promise<boolean>;
  /** #2526: `createOrg` with its admin row, in one unit. */
  insertOrg(orgId: string, tenantId: string, slug: string, name: string, createdAt: string, audit: AdminEntry): Promise<boolean>;
  listOrgs(tenantId: string): Promise<OrgRow[]>;
  /** #1184: a bounded, fenced tenant-role add, as one DO unit. */
  applyMembership(change: MembershipChange, row: AdminEntry, orgRow?: AdminEntry, reserved?: readonly string[]): Promise<MembershipChangeResult>;
  /** K-82: the rollback copy of a scope's own roles into the tenant's, as one DO unit. */
  copyScopeMembership(copy: MembershipCopy, row: AdminEntry, reserved?: readonly string[]): Promise<MembershipCopyResult>;
  /**
   * #1184: a tenant-level removal — the K-21 tombstone, the removal fence and (only if it
   * changed anything) the audit row — as one DO unit. Returns whether anything changed.
   */
  revokeAndFence(tenantId: string, principal: string, relation: string, object: string, row: AdminEntry): Promise<boolean>;
  listMembers(
    tenantId: string,
    object: string,
    includeRevoked: boolean,
  ): Promise<MemberTupleRow[]>;
  grantEntitlement(
    tenantId: string,
    key: string,
    input: { expiresAt?: string | null; quota?: number | null; plan?: string | null },
    actor: string,
    audit?: AdminEntry,
  ): Promise<{ changed: boolean; before: EntitlementRow | null; after: EntitlementRow }>;
  revokeEntitlement(tenantId: string, key: string, audit?: AdminEntry): Promise<EntitlementRow | null>;
  tenantHoldsEntitlement(tenantId: string, key: string): Promise<boolean>;
  listEntitlements(tenantId: string): Promise<EntitlementRow[]>;
  fleetEntitlements(): Promise<(EntitlementRow & { tenant_id: string })[]>;
  /** The three projections §5's meters fold from (#38); narrowed when a tenant is given. */
  meterRows(tenantId?: string): Promise<{
    tenants: { tenant_id: string; slug: string; status: string }[];
    scopes: { tenant_id: string; status: string; archived_from_status: string | null }[];
    entitlements: { tenant_id: string; entitlement_key: string; plan: string | null; expires_at: string | null }[];
    /** #1524: the stored gauge's latest sample per non-reaped scope. */
    storage: ScopeStorageSample[];
    storageAttempts: ScopeStorageAttempt[];
    /** #2212: the latest sample per (scope, binding). */
    storeStorage: { tenantId: TenantId; bytes: number; readAt: string }[];
    /** #2501: the latest attachment sample per non-reaped scope. */
    attachmentStorage: { tenantId: TenantId; bytes: number }[];
  }>;
  readTenantStorageGauge(tenantId: TenantId, limit: number): Promise<{ gauge: StorageGauge; truncated: boolean }>;
  /** #1524: the stored storage gauge — kernel `storage-gauge.ts`, run inside the directory DO. */
  recordScopeStorage(readings: readonly ScopeStorageReadingInput[]): Promise<{ recorded: number }>;
  listScopeStorage(filter?: ScopeStorageFilter): Promise<ScopeStorageSample[]>;
  listScopeStorageAttempts(): Promise<ScopeStorageAttempt[]>;
  pruneScopeStorage(limit: number): Promise<number>;
  /** #2501: the daily request rollup — kernel `request-rollup.ts`, run inside the directory DO. */
  recordRequestDay(input: RequestDayReadInput): Promise<{ recorded: number }>;
  listRequestDays(filter?: RequestDayFilter): Promise<RequestDay[]>;
  listRequestRollupDays(filter?: RequestRollupDayFilter): Promise<RequestRollupDay[]>;
  listTenantRequestMeter(tenantId: TenantId, since: string, until: string, limit: number): Promise<TenantRequestMeterRow[]>;
  listRequestMeterDays(since: string, until: string): Promise<RequestMeterDayRow[]>;
  pruneRequestDays(limit: number, retentionMonths: number | null): Promise<number>;
  /** #3316: the daily Cloudflare cost rollup and the scope-object ledger — kernel `cost-rollup.ts`. */
  recordCostDay(input: CostDayReadInput): Promise<{ recorded: number }>;
  recordCostContainers(input: CostContainersInput): Promise<CostContainersResult>;
  listCostR2Due(window: { since: string; until: string }): Promise<string[]>;
  recordCostR2(input: CostR2Input): Promise<CostR2Result>;
  listCostDays(filter?: CostDayFilter): Promise<CostDay[]>;
  listCostRollupDays(filter?: CostRollupDayFilter): Promise<RequestRollupDay[]>;
  sumCostDays(filter: CostDayTotalsFilter): Promise<CostDayTotals>;
  pruneCostDays(limit: number, retentionMonths: number | null): Promise<number>;
  listScopeObjectsDue(input: { limit: number; retryMs: number }): Promise<ScopeObjectTarget[]>;
  recordScopeObject(input: ScopeObjectReadInput): Promise<void>;
  /** #2501: the daily meter snapshot — kernel `meter-days.ts`, run inside the directory DO. */
  recordMeterDay(input: MeterDayTakeInput): Promise<MeterDayTakeResult>;
  recordWokenMeterDay(input: { tenantId: TenantId; at: string }): Promise<WokenMeterDayResult>;
  pruneTenantScopeStorage(input: { tenantId: TenantId; at: string; limit: number }): Promise<TenantStoragePruneResult>;
  compareMeterDays(window: { since: string; until: string }): Promise<MeterDayComparisonReading>;
  listMeterDays(filter?: MeterDayFilter): Promise<MeterDay[]>;
  listMeterDayTakes(filter?: MeterDayTakeFilter): Promise<MeterDayTake[]>;
  pruneMeterDays(limit: number, retentionMonths: number | null): Promise<number>;
  /** #3313: the daily stale-scopes report — kernel `stale-scopes.ts`, run inside the directory DO. */
  recordStaleScopes(input: StaleScopeTakeInput): Promise<StaleScopeTakeResult>;
  listStaleScopes(filter?: StaleScopeFilter): Promise<StaleScope[]>;
  listStaleScopeTakes(filter?: StaleScopeTakeFilter): Promise<StaleScopeTake[]>;
  insertConnection(row: {
    id: string;
    tenantId: string;
    vertical: string;
    provider: string;
    label: string;
    externalAccountRef: string | null;
    scopes: string;
    expiresAt: string | null;
    createdBy: string;
    createdAt: string;
    keyId: string;
    ciphertext: string;
    ownerScopeId: string | null;
  }, audit?: AdminEntry): Promise<void>;
  listConnections(filter: {
    tenantId?: string;
    vertical?: string;
    provider?: string;
    externalAccountRef?: string;
    ownerScopeId?: string | null;
    includeRevoked?: boolean;
  }): Promise<ConnectionDoRow[]>;
  connectionTenant(by: ConnectionNamedBy): Promise<string | null>;
  readConnection(id: string, tenantId?: string): Promise<ConnectionDoRow | undefined>;
  /** #687: this connection's sealing-key rows — current and retired alike. */
  readConnectionKeys(connectionId: string, tenantId?: string): Promise<
    {
      key_id: string;
      public_key: string;
      wrapped_key_id: string;
      wrapped_private: string;
      retired_at: string | null;
    }[]
  >;
  /** #687: mint-if-absent; returns the CURRENT key after the write, so a lost race adopts the winner's. */
  insertConnectionKey(row: {
    connectionId: string;
    keyId: string;
    publicKey: string;
    wrappedKeyId: string;
    wrappedPrivate: string;
    createdAt: string;
  }, tenantId?: string): Promise<{ key_id: string; public_key: string } | undefined>;
  readLiveConnection(
    tenantId: string,
    vertical: string,
    provider: string,
    externalAccountRef?: string,
    ownerScopeId?: string,
  ): Promise<(ConnectionDoRow & { key_id: string; ciphertext: string }) | undefined>;
  updateConnectionSecret(
    id: string,
    keyId: string,
    ciphertext: string,
    expiresAt: string | null,
    at: string,
    audit?: AdminEntry,
  ): Promise<void>;
  revokeConnection(id: string, at: string, audit?: AdminEntry): Promise<boolean>;
  // connections.md §3.5.4 — a vertical's mailed connect links; the kernel's statements.
  insertConnectLink(row: {
    id: string;
    tenantId: string;
    scopeId: string;
    vertical: string;
    provider: string;
    createdBy: string;
    subjectRef: string | null;
    returnUrl: string | null;
    createdAt: string;
    expiresAt: string;
  }, audit: AdminEntry): Promise<ConnectLink>;
  readConnectLink(key: ConnectLinkKeyRow): Promise<ConnectLink | undefined>;
  listConnectLinks(
    filter: { tenantId: string; scopeId?: string; ids?: readonly string[]; provider?: string; outstandingOnly?: boolean },
    now: string,
  ): Promise<ConnectLink[]>;
  revokeConnectLink(key: ConnectLinkKeyRow, audit: AdminEntry): Promise<{ link: ConnectLink; changed: boolean } | undefined>;
  consumeConnectLink(
    input: ConnectLinkKeyRow & { provider: string; accountRef?: string; accountLabel?: string },
    now: string,
    audit: AdminEntry,
  ): Promise<ConnectLinkConsume>;
  restoreConnectLink(key: ConnectLinkKeyRow, now: string, audit: AdminEntry): Promise<ConnectLink | undefined>;
  /** #2526: `grantToConnection`'s directory half — the checks, the record, the tenant tuple, the row. */
  grantConnectionInDirectory(row: {
    connectionId: string;
    tenantId: string;
    permission: string;
    scopeId: string | null;
    expiresAt: string | null;
    grantedBy: string;
    grantedAt: string;
  }, audit: AdminEntry): Promise<{ vertical: string }>;
  /** #2732: `revokeFromConnection`'s directory half — the record tombstoned, the row when anything changed. */
  revokeConnectionGrantInDirectory(row: {
    connectionId: string;
    tenantId: string;
    permission: string;
    scopeId: string;
    revokedAt: string;
    tupleChanged: boolean;
  }, audit: AdminEntry): Promise<{ changed: boolean }>;
  listConnectionGrants(tenantId: string): Promise<ConnectionGrantDoRow[]>;
  // #1674, #2029: the kill switches' directory record — `system-switch-record.ts`. #2045 (Codex
  // r3): each write is also the call's write-ahead intent — the subject's owed mark and the scope's
  // cleared receipt land in the same transaction (`ControlPlaneDO.writeSwitchIntent`).
  recordSwitchedOff(row: SwitchRecordWrite): Promise<SwitchRecordPrior>;
  recordSwitchedOn(row: SwitchRecordWrite): Promise<SwitchRecordPrior>;
  restoreSwitchRecord(
    key: { kind: SwitchKind; tenantId: string; scopeId: string; key: string; operationId: string },
    prior: SwitchRecordPrior,
    /** #2045: also clear the call's own owed mark, in the same directory transaction. */
    clearOwed?: boolean,
  ): Promise<void>;
  listSystemSwitches(filter?: SystemSwitchRecordFilter): Promise<SystemSwitchRecordRow[]>;
  switchRecordsOf(kind: SwitchKind, tenantId: string, scopeId: string): Promise<[string, 'on' | 'off'][]>;
  /** K-70: who switched each subject off on the scope, why and when, for those the record holds OFF. */
  switchedOffByOf(kind: SwitchKind, tenantId: string, scopeId: string): Promise<[string, { actor: string; reason: string; at: string }][]>;
  /** #2045: each record row's position and fence together — what a move to the record reads, never the two apart. */
  switchRecordStatesOf(
    kind: SwitchKind,
    tenantId: string,
    scopeId: string,
  ): Promise<[string, { position: 'on' | 'off'; fence: string }][]>;
  /** #2045: the subjects owed a re-assert to their record — every switch call's, until the scope confirms it. */
  switchesOwedOf(kind: SwitchKind, tenantId: string, scopeId: string): Promise<[string, string][]>;
  clearSwitchOwed(kind: SwitchKind, tenantId: string, scopeId: string, key: string, fence: string): Promise<void>;
  tenantHeldOf(kind: SwitchKind, tenantId: string, keys: readonly string[], now: string): Promise<string[]>;
  recordConnectionUse(
    id: string,
    error: string | null,
    at: string,
    tenantId?: string,
  ): Promise<{ tenantId: string; vertical: string; provider: string } | null | void>;
  putConnectorState(id: string, key: string, value: string, at: string, tenantId?: string): Promise<void>;
  getConnectorState(id: string, key: string, tenantId?: string): Promise<string | undefined>;
  swapConnectorState(id: string, key: string, expected: string | null, value: string, at: string, tenantId?: string): Promise<boolean>;
  putConnectorStateFenced(
    id: string,
    fenceKey: string,
    expected: string | null,
    writes: readonly { key: string; value: string }[],
    at: string,
    tenantId?: string,
  ): Promise<boolean>;
  listConnectorState(id: string, prefix?: string, tenantId?: string): Promise<{ key: string; value: string }[]>;
  linkIdentity(
    provider: string,
    externalId: string,
    principal: string,
    tenantId: string,
    scopeId: string | null,
    createdAt: string,
    audit?: AdminEntry,
  ): Promise<boolean>;
  /** Delete a principal's identity link(s) in a tenant. Idempotent (returns whether it changed). */
  unlinkIdentity(tenantId: string, principal: string, audit?: AdminEntry): Promise<boolean>;
  readPool(
    provider: string,
  ): Promise<{ provider: string; topology: string; tenant_id: string | null } | undefined>;
  registerIdentityPool(
    provider: string,
    topology: string,
    tenantId: string | null,
    createdAt: string,
    audit?: AdminEntry,
  ): Promise<boolean>;
  identityTenants(provider: string, externalId: string): Promise<string[]>;
  identityTenantPage(
    provider: string, externalId: string, cursor: string | null,
    access: { actor: string; onBehalfOf: OnBehalfOf | null },
  ): Promise<{ topology: string | null; tenants: Tenant[]; next: string | null; oversized?: string }>;
  identityMemberships(
    provider: string,
    externalId: string,
    access: { id: string; actor: string; onBehalfOf: OnBehalfOf | null; at: string; publish?: boolean },
  ): Promise<{ topology: string | null; memberships: unknown[] }>;
  resolveIdentity(
    tenantId: string,
    provider: string,
    externalId: string,
  ): Promise<{ principal: string; scopeId: string | null } | undefined>;
  // K-42 (#868): the impersonation session store lives in the directory, beside
  // the admin log and for the same reason — it is a platform record about a
  // tenant, not tenant data, and a scope DO must not be able to mint one.
  writeImpersonation(values: (string | null)[], audit?: AdminEntry): Promise<void>;
  readImpersonation(id: string, tenantId?: string): Promise<ImpersonationRow | undefined>;
  endImpersonation(id: string, endedAt: string, audit?: AdminEntry): Promise<void>;
  listImpersonations(filter: unknown, now: string): Promise<ImpersonationRow[]>;
  recordAccess(entry: {
    id: string;
    actor: string;
    method: string;
    tenantId: string | null;
    scopeId: string | null;
    params: string | null;
    resultCount: number;
    onBehalfOf: OnBehalfOf | null;
    at: string;
  }): Promise<void>;
  accessLog(query: {
    actor?: string;
    tenantId?: string;
    method?: string;
    drained?: boolean;
  } & ListPage): Promise<AccessLogRow[]>;
  markAccessLogDrained(upToId: string, drainedAt: string, audit?: AdminEntry): Promise<number>;
  pruneAccessLog(limit: number, audit?: AdminEntry): Promise<number>;
  // K-70: the directory's outbox to the lake. The writers' admin entry is required.
  setDirectoryLakeCapture(datasets: readonly DirectoryLakeDataset[], audit: AdminEntry, options?: DirectoryLakeCaptureOptions): Promise<DirectoryLakeCaptureResult>;
  directoryLakeCapture(): Promise<DirectoryLakeCaptureState[]>;
  directoryOutbox(limit: number, options?: DirectoryOutboxReadOptions): Promise<DirectoryLakeRow[]>;
  // K-70: the admin archive's keys, one per owner. Storage only; the crypto is the kernel's.
  readAdminArchiveKey(owner: string): Promise<{ keyId: string | null; wrappedDek: string | null; shreddedAt: string | null } | undefined>;
  readAdminArchiveKeys(owners: readonly string[]): Promise<{ owner: string; keyId: string | null; wrappedDek: string | null; shreddedAt: string | null }[]>;
  insertAdminArchiveKey(owner: string, row: { keyId: string; wrappedDek: string; createdAt: string }): Promise<void>;
  shredAdminArchiveKey(owner: string, at: string, audit: AdminEntry): Promise<{ existed: boolean }>;
  ackDirectoryOutbox(upTo: number | { upToSeq: number; keep: readonly number[] }, ref: string, audit: AdminEntry): Promise<number>;
  directoryLakeBackfill(dataset: DirectoryLakeDataset, after: number, limit: number, options?: DirectoryLakeBackfillReadOptions): Promise<DirectoryLakeBackfillPage>;
  directoryLakeCensus(dataset: DirectoryLakeDataset, before: string, after: number, limit: number, options?: DirectoryLakeCensusReadOptions): Promise<DirectoryLakeCensusPage>;
  advanceDirectoryLakeBackfill(dataset: DirectoryLakeDataset, page: { after: number; next: number | null; done: boolean; since?: string }, audit: AdminEntry): Promise<DirectoryLakeCaptureState>;
  advanceDirectoryLakeArchiveBackfill(page: DirectoryLakeArchivePage, audit: AdminEntry): Promise<DirectoryLakeArchiveState>;
  pruneDirectoryLakeWindow(dataset: DirectoryLakeDataset | { dataset: DirectoryLakeDataset; verified: number[]; cursor?: number }, before: string, limit: number, audit: AdminEntry): Promise<{ pruned: number; refused: DirectoryLakePruneRefusal | null }>;
  // #37 — the per-subject key store. Storage only; the crypto is the kernel's.
  /** #3464: the directory's SecretBox canary, and the oldest secret it holds sealed (`guardSecretBox`). */
  readSecretBoxCanary(): Promise<{ keyId: string; ciphertext: string } | undefined>;
  insertSecretBoxCanary(row: { keyId: string; ciphertext: string; createdAt: string }): Promise<void>;
  oldestWrappedSecret(): Promise<{ keyId: string; ciphertext: string } | undefined>;
  readSubjectKey(
    scopeId: string,
    subjectId: string,
    tenantId?: string,
  ): Promise<{ keyId: string | null; wrappedDek: string | null; shreddedAt: string | null } | undefined>;
  /** #3464: several subjects' rows at once; a subject with no row is absent. */
  readSubjectKeys(
    scopeId: string,
    subjectIds: readonly string[],
    tenantId?: string,
  ): Promise<{ subjectId: string; keyId: string | null; wrappedDek: string | null; shreddedAt: string | null }[]>;
  /** Tombstoned subjects, in subject-id order. `cursor` is the last id already returned. */
  listShreddedSubjects(
    scopeId: string,
    tenantId: string,
    cursor: string | null,
  ): Promise<string[]>;
  insertSubjectKey(input: {
    scopeId: string;
    subjectId: string;
    tenantId: string;
    keyId: string;
    wrappedDek: string;
    createdAt: string;
  }): Promise<void>;
  tombstoneSubjectKey(input: {
    scopeId: string;
    subjectId: string;
    tenantId: string;
    at: string;
  }): Promise<{ existed: boolean }>;
  recordAdmin(entry: AdminEntry): Promise<void>;
  auditLog(query: AuditLogQuery): Promise<AdminLogEntry[]>;
  recordOpsFailure(row: OpsFailureRow): Promise<void>;
  settleUnrecordedOutcome(input: { actor: string; intentId: string; error: string }): Promise<boolean>;
  auditedOperations(refs: AuditedOperationRef[]): Promise<AuditedOperationRow[]>;
  /** #1632: subject erasure's directory half — `redactSubjectDirectoryText`. */
  redactSubjectText(target: SubjectTextTarget): Promise<void>;
  listOpsFailures(query: OpsFailureQuery): Promise<OpsFailureEntry[]>;
  recordSweepRun(row: SweepRunRow): Promise<void>;
  listSweepRuns(query: SweepRunQuery): Promise<SweepRunEntry[]>;
  listIssues(query: IssueQuery): Promise<unknown[]>;
  /** #1632: the telemetry retentions, run by the scheduled pass — `telemetryRetentionStatements`. */
  pruneTelemetry(limit: number): Promise<TelemetryPruneReport>;
  pruneFindings(limit: number, audit: AdminEntry): Promise<FindingPruneReport>;
  // #1748 — findings; audited here, as every directory mutation is.
  listFindings(filter: FindingFilter): Promise<FindingEntry[]>;
  setFindingStatus(
    tenantId: TenantId,
    id: string,
    status: FindingStatusInput,
    at: string,
    audit: AdminEntry,
  ): Promise<FindingChange | undefined>;
  createFindingRule(
    tenantId: TenantId,
    input: FindingRuleInput,
    createdBy: string,
    at: string,
    audit: AdminEntry,
  ): Promise<{ rule: FindingRuleEntry; suppressed: string[] }>;
  revokeFindingRule(
    tenantId: TenantId,
    ruleId: string,
    at: string,
    audit: AdminEntry,
  ): Promise<{ before: FindingRuleEntry; after: FindingRuleEntry } | undefined>;
  listFindingRules(tenantId: TenantId, activeAt: string | undefined, limit: number | undefined): Promise<FindingRuleEntry[]>;
  // D-92 Q3 — support grants; audited in the DO's unit, as the findings rules are.
  giveSupportGrant(tenantId: TenantId, input: SupportGrantInput, grantedBy: string, at: string, audit: AdminEntry): Promise<SupportGrantEntry>;
  revokeSupportGrant(tenantId: TenantId, grantId: string, revokedBy: string, at: string, audit: AdminEntry): Promise<SupportGrantEntry | undefined>;
  listSupportGrants(tenantId: TenantId, activeAt: string | undefined, limit: number | undefined): Promise<SupportGrantEntry[]>;
  openSupportRead(input: SupportReadInput, now: string, audit: AdminEntry): Promise<SupportReadOpening>;
  setIssueStatus(
    fingerprint: string,
    status: 'new' | 'resolved' | 'ignored',
    at: string,
    audit?: AdminEntry,
  ): Promise<{ before: unknown; after: unknown } | undefined>;
  recordModelUsage(row: ModelUsageRow): Promise<{ recorded: boolean }>;
  listModelUsage(query: ModelUsageQuery): Promise<ModelUsageRow[]>;
  listTenantModelUsageMeter(query: TenantModelUsageMeterFilter): Promise<TenantModelUsageMeterRow[]>;
  insertMarkupRowAndAudit(values: (string | number | null)[], audit: AdminEntry): Promise<void>;
  listMarkupRows(tenantId?: string): Promise<MarkupScheduleRecord[]>;
  recordBuildUsage(input: BuildUsageInput): Promise<{ recorded: boolean }>;
  listTenantBuildUsage(query: TenantBuildUsageFilter): Promise<TenantBuildUsageRow[]>;
  // #40 — the directory's own backup/restore pair.
  exportDump(): Promise<ScopeDumpTable[]>;
  exportDumpPage(
    cursor: string | null,
    opts?: { maxBytes?: number; byReference?: DirectoryCopyByReference },
  ): Promise<DirectoryDumpPage & { copiedTables?: number }>;
  importDump(tables: ScopeDumpTable[], audit?: AdminEntry): Promise<void>;
  // New replied names: an old DO does not recognize these, so it cannot ignore the audit row.
  putTenantStoreAndAudit: AuditRequired<ControlPlaneStub['putTenantStore']>;
  putBlobStoreAndAudit: AuditRequired<ControlPlaneStub['putBlobStore']>;
  recordStoreDriverReleaseAndAudit: AuditRequired<ControlPlaneStub['recordStoreDriverRelease']>;
  beginStoreDriverRolloutAndAudit: AuditRequired<ControlPlaneStub['beginStoreDriverRollout']>;
  finishStoreDriverRolloutAndAudit: AuditRequired<ControlPlaneStub['finishStoreDriverRollout']>;
  importDumpAndAudit: AuditRequired<ControlPlaneStub['importDump']>;
  // #3494: the paged restore. Pages are staged one RPC each, then committed in one directory unit.
  stageRestorePage(stageId: string, seq: number, tables: ScopeDumpTable[]): Promise<{ staged: boolean }>;
  commitStagedRestore(stageId: string, audit?: AdminEntry, opts?: { overwrite?: boolean }): Promise<{ tables: number; rows: number }>;
  commitStagedRestoreAndAudit: AuditRequired<ControlPlaneStub['commitStagedRestore']>;
  discardStagedRestore(stageId: string): Promise<{ discarded: boolean }>;
  registerIdentityPoolAndAudit: AuditRequired<ControlPlaneStub['registerIdentityPool']>;
  insertConnectionAndAudit: AuditRequired<ControlPlaneStub['insertConnection']>;
  updateConnectionSecretAndAudit: AuditRequired<ControlPlaneStub['updateConnectionSecret']>;
  revokeConnectionAndAudit: AuditRequired<ControlPlaneStub['revokeConnection']>;
  // #2614: an outside connector release chosen by a connection, and revoked while none holds it.
  selectConnectorReleaseAndAudit(id: string, from: string | null, to: string, audit: AdminEntry): Promise<boolean>;
  revokeOutsideReleaseUnlessSelected(provider: string, digest: string, max: number, audit: AdminEntry): Promise<{ connections: string[]; deliveries: string[] }>;
  // #2614: the provider's hold around an outside connector release (outside-connectors.md §3).
  beginOutsideConnectorStart(ask: OutsideConnectorStartAsk): Promise<OutsideConnectorStart>;
  endOutsideConnectorStart(startId: string): Promise<void>;
  settleOutsideConnectorDelivery(key: string): Promise<void>;
  outsideConnectorStartsPending(provider: string, digest: string): Promise<string | null>;
  linkIdentityAndAudit: AuditRequired<ControlPlaneStub['linkIdentity']>;
  unlinkIdentityAndAudit: AuditRequired<ControlPlaneStub['unlinkIdentity']>;
  markAccessLogDrainedAndAudit: AuditRequired<ControlPlaneStub['markAccessLogDrained']>;
  pruneAccessLogAndAudit: AuditRequired<ControlPlaneStub['pruneAccessLog']>;
  writeImpersonationAndAudit: AuditRequired<ControlPlaneStub['writeImpersonation']>;
  endImpersonationAndAudit: AuditRequired<ControlPlaneStub['endImpersonation']>;
  setIssueStatusAndAudit: AuditRequired<ControlPlaneStub['setIssueStatus']>;
}

type AuditRequired<F> = F extends (...args: infer A) => infer R ? (...args: Required<A>) => R : never;

interface AdminEntry {
  id: string;
  actor: string;
  action: string;
  /** Null for platform-level actions that target no tenant (K-23). */
  tenantId: string | null;
  /** The event that caused this action, when one did (K-22 §4.2). */
  causedBy: string | null;
  /** Who the actor acted for (#977), when an attributed view wrote the row. */
  onBehalfOf: OnBehalfOf | null;
  scopeId: string | null;
  vertical: string | null;
  before: unknown;
  after: unknown;
  at: string;
}


interface ScopeStubRpc {
  /**
   * #2993 part 3: fix the scope's type at its provision, judged by the class's declared types; the
   * type held. Migrates nothing, so it is called before anything else touches a new scope.
   */
  fixScopeTypeReply(requested: string | undefined, scopeId: ScopeId): Promise<DoReply<string>>;
  /** #2995: fix the scope's parent at its provision as a child; answers the parent held (`null`: none). */
  fixScopeParentReply(requested: string | undefined, scopeId: ScopeId): Promise<DoReply<string | null>>;
  /** #2993 part 3: the scope's type, `home` on a class with none declared. */
  scopeTypeHere(): Promise<string>;
  /** Many declared reads over one moment, as one person (`read-together.ts`). An error is an answer, as data. */
  readTogether(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    reads: TogetherRead[],
    entitlements: Record<string, string>,
    options: ReadTogetherOptions | undefined,
    impersonation: ImpersonationSession | undefined,
    verifiedEmail: string | null,
    delegation: ScopeDelegation | undefined,
    doorInstance: string | undefined,
  ): Promise<{ answers: TogetherAnswerWire[] } | { failure: WireFailure } | SystemDoorMoved>;
  /** Process v0: why a process run's next step may not run, or null (`processStepRefusal`, in the DO's queue). */
  processStepCheck(runId: string, tenantId: TenantId, scopeId: ScopeId): Promise<string | null>;
  /** RFC wire-signing §4: spend a signed call's nonce here (`claimWireNonceLocal`). */
  claimWireNonce(nonce: string, until: number): Promise<boolean>;
  /** #3466: a relayed message's proof, verified and taken by a scope's supervisor (`relaySignedLocal`). */
  relaySigned(proof: SignedRelayProof): Promise<RelayAnswer>;
  /** The applied-migration count if this call applied any, else null (nothing changed). */
  migrate(): Promise<number | null>;
  /**
   * A FRESH attempt of whatever is pending — clears the DO's memoised migration
   * promise first, so a warm instance's cached rejection is defeated (#49).
   * Same return contract as `migrate()`.
   */
  retryMigrations(): Promise<number | null>;
  /** Whether the scope is classified a copy (#2005, #2009): what a CP-less coordinator reads for primacy. */
  isCopy(): Promise<boolean>;
  /** Whether the scope is a clean-room copy (#3108): a copy loaded from no other scope. */
  isCleanRoomCopy(): Promise<boolean>;
  /** 25d A: when the world build open in the scope began, or null for none open. */
  worldBuildOpenedAt(): Promise<string | null>;
  /** 25d A: open a world build at `at`; false when one is open already. */
  openWorldBuild(at: string): Promise<boolean>;
  /** 25d A: close the world build opened at `at`; false when it was not the one open. */
  closeWorldBuild(at: string): Promise<boolean>;
  /** Mark the scope a copy (#2005); whether this call stamped it. */
  markCopy(): Promise<boolean>;
  /** The lifecycle the platform last delivered to this scope (#1713), or null for none. */
  lifecycle(): Promise<StoredScopeLifecycle | null>;
  /** #2016: how `tenantId` reads against the scope's record, and its lifecycle — one door's read. */
  admission(tenantId: TenantId): Promise<{
    verdict: TenantVerdict;
    lifecycle: StoredScopeLifecycle | null;
    /** #2995: the scope's type and parent as its storage holds them. */
    type: string;
    parent: string | null;
  }>;
  /** Store a delivered lifecycle unless a newer one is held (#1713, `writeLifecycle`); #2016: a
   *  scope `tenantId` is foreign to refuses it, a legacy one records its receipt. */
  setLifecycle(
    next: ScopeLifecycle,
    tenantId?: TenantId,
  ): Promise<LifecycleDelivery | { refused: 'tenant'; message: string }>;
  /** Clear a mistaken copy classification (#2005); a load's copied-events mark is kept (#2009). */
  clearCopyMark(expect?: LoadMarker): Promise<'cleared' | 'absent' | 'changed'>;
  /**
   * The executor's due events, decoded per row (#1636): a row that will not decode is in
   * `undecodable`, for the coordinator to dead-letter, and never in `events`.
   */
  pendingExecutorDeliveries(
    deliveryId: string,
    eventType: string,
    /** K-69: a pass leaving the scope's retries to its alarm; the scope then answers first attempts only, saying so (`retriesOnAlarm`). */
    leaveRetries?: boolean,
    /** K-69, K-74: the scope's own alarm draining; first attempts past their grace only, where its switch gives them to it. */
    alarmDrain?: boolean,
  ): Promise<{ events: DomainEvent[]; undecodable: { eventId: string; error: string }[]; retriesOnAlarm?: true; firstAttemptsOnAlarm?: true; overdue?: true }>;
  recordExecutorAttempt(
    eventId: string,
    deliveryId: string,
    error: string | null,
    nextAttemptAt: string | null,
    /**
     * #1525: the call THIS attempt ran in, or null. LAST, like every argument added
     * to an RPC on this interface (see `recordScheduleRun` below for what a leading
     * one costs). Defaulted in the DO, so an old coordinator that sends none records
     * null — the honest value, since that coordinator knew of no call.
     */
    invocationId?: string | null,
  ): Promise<number>;
  executorAttempts(eventId: string, deliveryId: string): Promise<number>;
  executorDeadLetters(): Promise<ExecutorDeadLetter[]>;
  executorOwed(deliveryId: string, eventType: string, limit: number): Promise<ExecutorOwed[]>;
  pendingPlatformRequests(): Promise<PlatformRequestRawRow[]>;
  pendingPlatformRequestPage(after: string | null): Promise<PendingPlatformRequestRawPage>;
  pendingPlatformRequestById(id: string): Promise<PlatformRequestRawRow | null>;
  /** #618: the intent JOURNAL (every status, newest first), where the read above is pending-only. */
  platformRequestHistory(filter?: PlatformRequestFilter): Promise<PlatformRequestRawRow[]>;
  settlePlatformRequest(
    id: string,
    status: 'pending' | 'done' | 'failed',
    result: string | null,
    lastError: string | null,
    /** #841 attribution, JSON-encoded. Defaulted in the DO so an older stub still binds. */
    lastFailure?: string | null,
  ): Promise<void>;
  /** #2102: a settle that writes an outcome event, in the settle's transaction. */
  settlePlatformRequestWithEvent(
    tenantId: TenantId,
    scopeId: ScopeId,
    id: PlatformRequestId,
    outcome: PlatformRequestSettle,
  ): Promise<void>;
  /** #574 phase 3: enqueue a `connector:<provider>` intent + journal the delivery, atomically. */
  routeExecutorEventToPlatform(
    eventId: string,
    deliveryId: string,
    kind: string,
    payload: string,
    requestedBy: string,
    /** #1525: the call this routing ran in, or null. LAST and defaulted, as above. */
    invocationId?: string | null,
    /** #3365: null when the scope holds no room for another routed delivery — not an attempt.
     *  #3676: `'not-due'` when the scope's journal no longer holds the delivery due — another
     *  pass routed it first. Nothing written, and not an attempt either. */
  ): Promise<PlatformRequestId | null | ExecutorRouteNotDue>;
  /** #3365: re-drive a `failed` connector intent; whether a row moved. */
  retryPlatformRequest(id: string): Promise<boolean>;
  /** #3365: re-drive a dead-lettered executor delivery; whether a row moved. */
  retryExecutorDelivery(eventId: string, deliveryId: string): Promise<boolean>;
  /** #1232: a CP-less pass's schedule outcomes as one batched intent. Null = dropped (backpressure). */
  enqueueSweepRuns(payload: string, requestedBy: string): Promise<PlatformRequestId | null>;
  /** The migration that failed on this instance, read on `migrate()`'s reject path. */
  migrationFailure(): Promise<{ version: string; error: string; applied: number } | null>;
  /** Approved steps use an RPC unavailable on scope objects from before the approval re-check. */
  invokeApprovedProcess(
    operation: string,
    input: unknown,
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    approvalPass: ProcessPass & { approval: string },
    requiredEntitlement?: string,
    options?: InvokeOptions,
  ): ReturnType<ScopeStubRpc['invoke']>;
  /** D-96: a call held to reads uses an RPC unavailable on scope objects that cannot hold it. */
  invokeReadOnly(
    operation: string,
    input: unknown,
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    delegation: ScopeDelegation & { readOnly: true },
    requiredEntitlement?: string,
    options?: InvokeOptions,
    verifiedEmail?: string | null,
    doorInstance?: string,
  ): ReturnType<ScopeStubRpc['invoke']>;
  invoke(
    operation: string,
    input: unknown,
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    connectionId?: string,
    /** The SKU the operation requires (#304) — enforced DO-side for a scope-local scope. */
    requiredEntitlement?: string,
    /** Set when the caller is a MODULE's system principal on a timer (#383). */
    systemModuleId?: string,
    /**
     * #113 phase 3: ask for failures as a value rather than a throw. A ScopeDO still
     * running older code ignores the argument and throws, which the caller handles —
     * so this is safe to deploy in either direction (see `scope-do.ts`).
     */
    failureEnvelope?: boolean,
    /**
     * #129, #116: the request preconditions to evaluate INSIDE the operation's
     * transaction. A ScopeDO running older code ignores the argument — which is
     * why the reply must say whether it honoured one; see `concurrency` and
     * `idempotency` below.
     */
    options?: InvokeOptions,
    /**
     * K-42 (#868): the impersonation session, resolved by the coordinator against
     * the directory and passed WHOLE. The DO cannot read the directory, and the
     * alternative — sending an id and having the DO trust it — would make a
     * session forgeable by anyone who can call the RPC. An older DO ignores the
     * argument, which is the SAFE direction here: it would run the operation as
     * the impersonated principal with no stamp, and the coordinator refuses that
     * outcome rather than accepting an unrecorded one (see `getImpersonatedScope`).
     */
    impersonation?: ImpersonationSession,
    /**
     * #1672: the HASH of a capability session token (the plaintext never crosses). The DO
     * resolves it to its capability inside its queue on every call. An older DO ignores the
     * argument and runs the call as the fresh placeholder principal the coordinator sent,
     * who holds nothing — and the coordinator refuses any success without `capability`.
     */
    capabilitySession?: string,
    /**
     * #1706: the calling PEER vertical, as the platform named it. The DO admits it inside its
     * queue on every call (`admitPeer`). An older DO ignores the argument and runs the call as
     * the fresh placeholder principal the coordinator sent, who holds nothing — and the
     * coordinator refuses any success without `vertical`.
     */
    verticalCaller?: VerticalCaller,
    /**
     * #1834: the instance the system door's gate read. The DO refuses the call on any other
     * instance (`SYSTEM_DOOR_MOVED`), and acknowledges with `systemDoor`.
     */
    systemDoorInstance?: string,
    /** K-61: the person's verified address, sent only for a stub `getScope` made. */
    verifiedEmail?: string | null,
    /** #3161: a person acting through another app — the ceiling on every check the call makes. */
    delegation?: ScopeDelegation,
    /**
     * #3466: the peer door's proof of a router-signed peer call, only while the supervisor's signed
     * peer switch is on. A supervised scope's supervisor verifies it and never hands it on.
     */
    signedPeer?: unknown,
    /** Process v0: the pass this invoke is a step of, set only by the door for a process run. */
    processPass?: ProcessPass,
  ): Promise<{
    result: unknown;
    /** #458: platform intents this invoke enqueued — the coordinator's drain-hint feed. */
    platformRequests: number;
    /** Present iff the operation failed and the DO understood `failureEnvelope`. */
    failure?: WireFailure;
    /**
     * K-42: present iff the DO understood `impersonation` — the acknowledgement the
     * coordinator refuses a success without. Unlike every other argument on this
     * RPC, one an old DO silently drops fails OPEN: the operation would run as the
     * impersonated principal with nothing stamped and no read-only bound.
     */
    impersonation?: { honoured: boolean };
    /**
     * #3161: present iff the DO understood `delegation`, on `impersonation`'s reasoning: an old DO
     * that dropped it would run the call with the person's whole holdings, uncapped.
     */
    delegation?: { honoured: boolean };
    /**
     * Present iff the DO understood `preconditions` and the operation declares
     * `concurrency` (#129).
     *
     * **Its absence is what makes version skew safe.** Every other argument added
     * to this RPC has been safe to ignore: an old DO that drops `failureEnvelope`
     * throws instead of returning a value, and the coordinator handles a throw. An
     * old DO that drops `ifMatch` would COMMIT THE WRITE and return 200 — the
     * caller's precondition silently unenforced, which is the exact lost update
     * the header was sent to prevent, now with a success telling the client it
     * did not happen.
     *
     * So the DO acknowledges rather than the coordinator assuming, and a
     * coordinator that sent `ifMatch` and got no acknowledgement refuses instead
     * of returning. Fail closed, in the one direction that would otherwise fail
     * open silently.
     */
    concurrency?: { version: string | null; ifMatchChecked: boolean };
    /**
     * Present iff the DO understood `idempotencyKey` (#116).
     *
     * Absent for the same reason and with a sharper consequence than
     * `concurrency` above: an old DO that drops the key does not skip a
     * comparison, it RUNS THE OPERATION — a second work order, on the retry the
     * header was sent to make free. So the acknowledgement is what the
     * coordinator refuses on, not something it infers.
     */
    idempotency?: { keyHonoured: boolean; replayed: boolean };
    /** #1672: present iff the DO understood `capabilitySession`, on `impersonation`'s reasoning. */
    capability?: { honoured: boolean };
    /** #1706: present iff the DO understood `verticalCaller`, on the same reasoning. */
    vertical?: { honoured: boolean };
    /** #1834: present iff the DO understood `systemDoorInstance`, on the same reasoning. */
    systemDoor?: { honoured: boolean };
    /**
     * #1834: the pin missed — this instance is not the one the door's gate read — so nothing ran.
     * Set only by the DO's pin check, never from an operation's failure: a handler cannot reach it.
     */
    systemDoorMoved?: true;
    /** #1705 PR 2: exported-type rows the commit added; absent means none (or an older DO). */
    exported?: number;
    /**
     * #1746: the events the call itself emitted, when `onEmitted` asked. Advisory, so an
     * older DO that drops it is safe: the invocation line reads "not recorded".
     */
    emitted?: { events: { type: string; entity: string }[]; total: number };
    /**
     * #2762: the call's `ctx.log` lines when `onLogLines` asked, on a failure's envelope too.
     * Advisory, like `emitted`: an older DO omits it and the invocation line reads "not recorded".
     */
    logLines?: number;
    /** D-90: the process runs the call started, when `onProcessStarted` asked. An older DO omits it. */
    jobsStarted?: { job: string; runId: string }[];
  }>;
  /** Trade a capability secret for a session or a principal (#1672) — the kernel's
   *  `exchangeCapability`, run in this scope's own storage. */
  exchangeCapability(
    secret: string,
    tenantId: TenantId,
    scopeId: ScopeId,
    mode?: 'act' | 'become' | 'bind',
    presenter?: PrincipalId,
  ): Promise<CapabilityExchange | null>;
  /** A member invite's link exchanged by its id (K-61 phase 3) — the kernel's `exchangeBecomeLinkById`. */
  exchangeBecomeLinkById(capabilityId: CapabilityId, tenantId: TenantId, scopeId: ScopeId, label: string): Promise<CapabilityExchange | null>;
  /** The platform's `become` mint (#1672), serialized in this scope's own storage. */
  mintBecomeCapability(input: BecomeCapabilityInput, actor: PlatformActorId): Promise<MintedCapability>;
  mintBecomeCapabilityAndAuditIntent(input: BecomeCapabilityInput, actor: PlatformActorId): Promise<MintedCapability>;
  /** The platform's revoke (#1672) — the record as it stood before, or null. */
  revokeCapabilityAsPlatform(id: string, actor: PlatformActorId): Promise<CapabilityRecord | null>;
  /** A principal's bounded `become` mint (#1686) — a member invite's link. */
  mintBecomeCapabilityBoundedFor(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    input: PrincipalBecomeCapabilityInput,
  ): Promise<BoundedBecomeMint>;
  /** A principal's bounded `bind` link mint (#2817) — binding an existing member to a record. */
  mintBindLinkBoundedFor(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    input: PrincipalBindLinkInput,
  ): Promise<BoundedBindLinkMint>;
  /** Revoke a `become` a principal minted (#1686); false for any other capability. */
  revokeBecomeCapabilityFor(tenantId: TenantId, scopeId: ScopeId, id: string, by: PrincipalId): Promise<BoundedBecomeRevoke>;
  /** A principal's bounded unbind of a binding shape's record (#1686). */
  unbindEntityHolderBoundedFor(tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, entity: EntityRef): Promise<BoundedUnbind>;
  /** Where each named `become` link stands (#1686). */
  becomeLinkStatesFor(tenantId: TenantId, scopeId: ScopeId, ids: string[]): Promise<BecomeLinkState[]>;
  /** The operator's read of this scope's capabilities (#1686) — records, never a hash. */
  listCapabilities(filter?: CapabilityFilter): Promise<CapabilityPage>;
  /** #1834: the system door's state read — where a module's schedules stand on this scope
   *  (#383, #1666), the kernel's `systemScheduleState` — and the instance that answered it. */
  systemDoorState(moduleId: string): Promise<{ state: SystemScheduleState; instance: string }>;
  /** #2029: the peer door's state read — where one peer stands on this scope (`subjectGrantState`
   *  over `vertical:<slug>`, `admitPeer`'s predicate) — and the instance that answered it. */
  peerDoorState(vertical: string): Promise<{ state: SystemScheduleState; instance: string }>;
  /** Move a module's schedule switch on this scope (#1666) — the kernel's
   *  `switchSystemSchedules`, as one serialized unit. */
  switchSystemSchedules(
    moduleId: string,
    scopeId: string,
    to: 'on' | 'off',
    at: string,
    /** #1823: the directory holds a live tenant-level grant for the module. */
    tenantHeld?: boolean,
    /** #2045: the switch call's fence — a move older than the one the scope applied is refused. */
    fence?: string,
  ): Promise<SwitchOutcome & { instance: string }>;
  /** Move one peer's kill switch on this scope (#1706) — the kernel's `switchPeer`. The
   *  instance that applied it rides along (#2029), for the rewind hold's release, as for
   *  `switchSystemSchedules`. The host and this object ship in one bundle. */
  switchPeer(
    vertical: string,
    scopeId: string,
    to: 'on' | 'off',
    at: string,
    /** #2030: the directory holds a live tenant-level grant for the peer. */
    tenantHeld?: boolean,
    /** #2045: as on `switchSystemSchedules`. */
    fence?: string,
  ): Promise<SwitchOutcome & { instance: string }>;
  /** Does a peer hold each key here now (#1706) — the checker's own `covers`. #2029: pinned to
   *  the instance the peer door's gate read; on any other the answer is `SystemDoorMoved`. */
  peerCovers(
    tenantId: TenantId,
    scopeId: ScopeId,
    vertical: string,
    permissions: PermissionKey[],
    doorInstance: string,
  ): Promise<PeerCoverage[] | SystemDoorMoved>;
  /** `ctx.canAssign`'s bound for a named principal (#1931); `null` for a role the tenant lacks. */
  canAssignFor(tenantId: TenantId, scopeId: ScopeId, principal: PrincipalId, roleKey: string, atTenant?: boolean): Promise<Coverage | null>;
  assignScopeRoleBoundedFor(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, assignee: PrincipalId, roleKey: string, writer?: ScopeRoleWriter,
  ): Promise<Coverage | null | { refused: string }>;
  /** #1150: the scope's role roster, and the two bounded writes over it — see `scope-do.ts`. */
  scopeRoleHoldersFor(scopeId: ScopeId, principal?: PrincipalId): Promise<ScopeRoleHolder[]>;
  changeScopeRoleBoundedFor(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId, from: string, to: string, writer?: ScopeRoleWriter,
  ): Promise<Coverage | 'not-held' | 'unknown-to' | { refused: string }>;
  /** #2430: why a role may not be conferred through a door here, or null — see `scope-do.ts`. */
  reservedRoleRefusalFor(tenantId: TenantId, roleKey: string, door: 'person' | 'platform'): Promise<string | null>;
  /** #2430: the same for `assignScopeRole`, which names no tenant — see `scope-do.ts`. */
  reservedRoleRefusalHere(roleKey: string, door: 'person' | 'platform'): Promise<string | null>;
  /** #2430: why a raw grant of these keys is refused against the scope class's reservations, or null. */
  reservedGrantRefusalFor(permissions: string[]): Promise<string | null>;
  /** #2430: why a reconcile of these declared shapes is refused against the scope class's reservations, or null. */
  reservedShapeRefusalFor(shapes: { entityType: string; permissions: string[] }[]): Promise<string | null>;
  /** #2430: which of these keys the scope class's modules reserve to a system principal. */
  reservedAmong(permissions: string[]): Promise<string[]>;
  /** #2447: what the scope class's modules reserve and declare. */
  reservationHere(): Promise<{ reserved: string[]; declared: string[] }>;
  /** #2447: the tenant's roles as the scope stores them, and the keys of those seated there. */
  /** `dropped` (#2531): the tombstones of the roles a projection dropped; absent from an older ScopeDO. */
  roleStateHere(tenantId: TenantId): Promise<RoleState>;
  revokeScopeRolesBoundedFor(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId, writer?: ScopeRoleWriter,
  ): Promise<{ coverage: Coverage; revoked: string[] }>;
  /** K-82: a scope-level membership executor's add or removal, as one task of the scope. */
  applyScopeMembershipFor(tenantId: TenantId, scopeId: ScopeId, change: ScopeMembershipChange): Promise<ScopeMembershipResult>;
  scopeMembershipStateFor(tenantId: TenantId, scopeId: ScopeId, principal: PrincipalId): Promise<ScopeMembershipState>;
  /** Every module this scope holds or has held system authority for, and where each
   *  stands (#1674) — the kernel's `systemGrantsStatus`, run in the scope's own storage. */
  systemGrantsStatus(): Promise<SystemGrantsEntry[]>;
  /** #1819: the rewind hold, on the `SWITCH_HOLDS_NAME` object only — see `scope-do.ts`. */
  switchHoldToken(): Promise<number>;
  switchHoldClaim(scopeId: string, moduleIds: string[], claimId: string, token: number): Promise<void>;
  switchHoldOn(scopeId: string, moduleId: string, claimIds: string[]): Promise<void>;
  switchHoldJoin(scopeId: string, moduleId: string, claimIds: string[]): Promise<void>;
  switchHoldYoungestMs(scopeId: string, claimId: string): Promise<number | null>;
  switchHoldArm(scopeId: string, claimId: string, doomed: string | null): Promise<void>;
  switchHoldDrop(scopeId: string, claimId: string): Promise<void>;
  switchHoldsAll(): Promise<{ scopeId: string; moduleId: string }[]>;
  switchHoldClaims(scopeId: string): Promise<SwitchHoldClaim[]>;
  switchHoldRelease(scopeId: string, moduleId: string | null, claimIds: string[] | null): Promise<void>;
  /** #1819: which instance is serving this scope, and whether it armed a rewind. */
  rewindProbe(): Promise<{ instance: string; armed: boolean }>;
  /** Where every peer this scope holds or has held grants for stands (#1706) — the kernel's
   *  `peerGrantsStatus`, run in the scope's own storage. */
  peerGrantsStatus(): Promise<PeerGrantsRow[]>;
  /** #3360: the checker's `holdings` for a principal, inside the scope's queue; null when it cannot answer. */
  principalHoldings(principal: PrincipalId, tenantId: TenantId, scopeId: ScopeId): Promise<Holdings | null>;
  /** D-90: a process run's status, as the person (`processRunStatusFor`), or null. */
  processRunStatus(principal: PrincipalId, tenantId: TenantId, scopeId: ScopeId, runId: string): Promise<ProcessRunStatus | null>;
  /** The kernel's `process.ts` rule 12: a run another app started by a queued call, as that app reads it, or null. */
  appProcessRunStatus(vertical: string, callerScope: ScopeId, tenantId: TenantId, scopeId: ScopeId, runId: string): Promise<ProcessRunStatus | null>;
  /** `grantToSystem`'s scope-level write (#1666): `false`, and nothing written, while the
   *  module's schedule kill switch is off on this scope. */
  writeSystemGrant(moduleId: string, relation: string, object: string, expiresAt: string | null): Promise<boolean>;
  writeSystemGrantAndAuditIntent(moduleId: string, relation: string, object: string, expiresAt: string | null): Promise<boolean>;
  /** The last time a schedule's operation ran on this scope (#383), or null if never. */
  scheduleLastRun(operation: string): Promise<string | null>;
  /** A claim on running one schedule here, with its last run read under it, or null while another run is under way. */
  claimScheduleRun(operation: string, claimMs: number): Promise<{ token: string; lastRunAt: string | null } | null>;
  /** Give back a claim `claimScheduleRun` handed out. */
  releaseScheduleRun(operation: string, token: string): Promise<void>;
  /** A claim on making one executor attempt, or null while another is under way or the delivery is no longer due. Absent on an older object. */
  claimExecutorAttempt?(eventId: string, deliveryId: string, claimMs: number): Promise<string | null>;
  /** Give back a claim `claimExecutorAttempt` handed out. */
  releaseExecutorAttempt?(eventId: string, deliveryId: string, token: string): Promise<void>;
  /** #3540: one `due: 'event'` schedule's state, and whether its alarm runs it (`DueScheduleGate`). */
  dueScheduleGate(operation: string, tenantId: TenantId, scopeId: ScopeId, mode?: PurgeSweepMode): Promise<DueScheduleGate>;
  /**
   * #119: one pass of a purge schedule — the DO picks what is due by its own clock and the declared
   * horizon, and purges it as the module's system principal. See the DO.
   */
  runPurgeSweep(
    operation: string,
    tenantId: TenantId,
    scopeId: ScopeId,
    systemDoorInstance: string,
    /** #2192: the schedule run's id, which every purge in the pass runs under. */
    runInvocationId?: string,
    /**
     * #2517: the platform requests the purge runs before this one in the tick enqueued. LAST and
     * optional for the positional-RPC reason above; a scope without it fails a refused head.
     */
    earlierPurgeRequests?: number,
    /**
     * #3540: who is asking — the scope's own alarm (`alarm`), or a pass whose sweeper can take that
     * alarm's call (`deferrable`). LAST and optional for the same reason; absent is a pass that cannot.
     */
    mode?: PurgeSweepMode,
  ): Promise<PurgePass | SystemDoorMoved>;
  /** #1232: the freshness evaluator's one-round-trip read — evidence + evaluator state per type. */
  freshnessProbe(
    types: string[],
  ): Promise<Record<string, { observedAt: string | null; stateAt: string | null; stateOutcome: string | null }>>;
  /** K-69: `freshnessProbe`, unless the scope takes the checks onto its alarm with these windows (hours per type). */
  freshnessByAlarm(
    windows: Record<string, number>,
  ): Promise<
    | { byAlarm: true; overdue?: true }
    | { probe: Record<string, { observedAt: string | null; stateAt: string | null; stateOutcome: string | null }> }
  >;
  /** Write one `_substrat_schedule_state` row (#383) — `unit` is either a schedule
   *  operation (`module/verb`: when it ran, how it ended) or a freshness key
   *  (`freshness:<eventType>`: when the verdict was recorded, and what it was).
   *  `kind` says which, and is passed rather than read off the key's shape (#1288):
   *  an operation may legally be spelled `freshness:…`, and only the caller knows.
   *
   *  **LAST, like every argument added to an RPC on this interface**, and for the
   *  reason `invoke`'s `concurrency` acknowledgement spells out above: an old DO
   *  drops a trailing argument it does not know, but binds a LEADING one positionally
   *  — `kind` would land in `unit`, `unit` in `at`, `at` in `status`, and the row
   *  written would be three values in the wrong columns with no error anywhere. The
   *  schedule's real key is then never written, so its cadence gate finds nothing and
   *  the operation runs again on every pass. Appended, an old DO simply records what
   *  it always recorded. The reverse skew — a new DO, an old coordinator sending no
   *  kind — hits `kind TEXT NOT NULL` and throws, which is the loud half and is left
   *  loud deliberately: a default here would be the derived-from-the-key guess #1288
   *  exists to remove.
   *
   *  `invocationId` (#1525) is appended for the same positional reason and defaulted
   *  in the DO, so an old coordinator that sends none records null — honestly, since
   *  that coordinator minted no id to send. The coordinator passes one only for a
   *  fired or failed schedule; a freshness verdict invokes nothing, so it has none. */
  recordScheduleRun(
    unit: string,
    at: string,
    status: 'ok' | 'failed' | 'skipped',
    kind: ScheduleStateKind,
    invocationId?: string | null,
  ): Promise<void>;
  // -- the resumable-run driver's store (#1577). Reads and writes only: every
  //    decision lives in the kernel, which the COORDINATOR drives, so the durable
  //    driver and the in-process one cannot disagree about what a pass means.
  //
  //    NEW methods rather than widened ones, so the version-skew hazard the
  //    `recordScheduleRun` note below spells out does not arise: a DO that predates
  //    this has no such method and throws, which is the loud half and the right one —
  //    it also has no `_substrat_job_runs` (the table is created by KERNEL_DDL on the
  //    constructor that would carry these), so a run started against it would have
  //    nowhere to live. Fail closed and visible, never a row written to nowhere.
  //    Two of them are single RPCs BECAUSE a DO serializes its RPCs, which is the
  //    only atomicity available across this seam: `jobRunStartOrJoin` (else two
  //    concurrent starts both insert, and no unique index exists to catch the
  //    second) and `jobCommitPass` (else an advanced cursor can outlive the ledger
  //    drop and the next pass reads a stale memo). Splitting either back into two
  //    calls silently reintroduces the race.
  jobRunStartOrJoin(
    moduleId: string,
    job: string,
    instance: string,
    row: JobRunRow,
  ): Promise<JobRunRow>;
  jobRunInsert(row: JobRunRow): Promise<void>;
  jobRunsDueKeys(now: string, max: number): Promise<JobDueKey[]>;
  jobRunList(filter: JobRunFilter): Promise<JobRunRow[]>;
  /** D-85, K-70: `scope` stamps the `job.pass-ended` of a pass the claim found vanished; a store from before sends none. */
  jobRunClaim(id: string, owner: string, leaseMs: number, scope?: JobRunScope): Promise<JobRunClaim | null>;
  jobRunBegin(id: string, owner: string, marginMs: number): Promise<boolean>;
  /** D-85: `scope` stamps a declared run's `job.run-ended` event; a store from before sends none. */
  jobRunMiss(id: string, owner: string, note: string, scope?: JobRunScope): Promise<{ misses: number; failed: boolean } | null>;
  jobRunPatch(id: string, patch: JobRunPatch, owner?: string, scope?: JobRunScope): Promise<boolean>;
  jobCommitPass(id: string, patch: JobRunPatch, owner?: string, scope?: JobRunScope): Promise<boolean>;
  jobStepBegin(runId: string, step: string, owner: string, leaseMs: number): Promise<{ held: boolean; row: JobStepRow | null }>;
  /** D-85: the pass record — opened by the scope's own switch, and read a page at a time. */
  jobPassOpen(open: JobPassOpen): Promise<boolean>;
  jobPassList(page: JobPassPage): Promise<JobPassRow[]>;
  /** #3823: a job's passes running now, other than one run's — a container pass's slot. */
  jobLivePasses(moduleId: string, job: string, exceptRunId: string): Promise<number>;
  /** D-85, K-70: one egress request on an open pass record, as the pass box reports it; the scope's switch decides. */
  jobPassEgress(runId: string, owner: string, host: string, bytes: number, requests?: number): Promise<boolean>;
  jobStepRecord(
    runId: string,
    step: string,
    result: string | null,
    attempts: number,
    lastError: string | null,
    at: string,
    owner?: string,
    leaseMs?: number,
  ): Promise<boolean>;
  /** This scope's live `connection:<id>` grant tuples (#726 gap 1) — the read-back.
   *  Unions the scope's own tuples with the projected tenant-level ones, because a
   *  scope check consults both (rule 2 inheritance). */
  listConnectionGrants(
    now: string,
  ): Promise<{ subject: string; relation: string; object: string; expires_at: string | null }[]>;
  /** A declared entity-grant shape's grant: marker plus keys, one unit (#2071). */
  grantEntityShape(principal: PrincipalId, entity: EntityRef, permissions: readonly string[]): Promise<void>;
  grantEntityShapeAndAuditIntent(principal: PrincipalId, entity: EntityRef, permissions: readonly string[]): Promise<void>;
  /** The same grant, unless a marker for it was ever written there: whether it granted. */
  grantEntityShapeOnce(principal: PrincipalId, entity: EntityRef, permissions: readonly string[]): Promise<boolean>;
  /** The same grant, unless anyone holds the shape's marker or a key of it there (#3378): whether it granted. */
  grantEntityShapeUnheld(principal: PrincipalId, entity: EntityRef, permissions: readonly string[]): Promise<boolean>;
  /**
   * One bounded pass of the shape reconcile with its events (#2071, retirements #2082), resuming
   * at `after` (#2083). A DO from before the cursor ignores `after`, answers `done` and no `next`.
   */
  topUpEntityGrantShapes(
    tenantId: string,
    scopeId: string,
    shapes: readonly EntityGrantShape[],
    limit: number,
    after: ShapeCursor | null,
  ): Promise<{ toppedUp: number; retired: number; retirementsLeftOpen?: number; next?: ShapeCursor | null; done: boolean; boundEver?: string[] }>;
  /** The EXPLICIT grant: `INSERT OR REPLACE`, so it clears a tombstone. */
  writeTuple(
    subject: string,
    relation: string,
    object: string,
    expiresAt: string | null,
    writer?: ScopeRoleWriter & { tenantId?: string },
  ): Promise<DoReply<null>>;
  writeTupleAndAuditIntent(subject: string, relation: string, object: string, expiresAt: string | null, writer?: ScopeRoleWriter & { tenantId?: string }): Promise<DoReply<null>>;
  writeRoleTupleUnlessRemoved(subject: string, relation: string, object: string, writer: ScopeRoleWriter & { tenantId?: string }): Promise<DoReply<string | null>>;
  /** Provisioning's write (#1659): creates a missing tuple, never un-revokes one. */
  seatTuple(
    subject: string,
    relation: string,
    object: string,
    expiresAt: string | null,
  ): Promise<void>;
  /** Provisioning's seat as one unit, then the recorded-off modules switched off in it (#1742). */
  seatTuples(
    tuples: { subject: string; relation: string; object: string; expires_at: string | null }[],
    switchOff?: RecordedOffCarry & { scopeId: string; at: string },
  ): Promise<SwitchedOff[]>;
  /** #2035: the ownerless reconcile's seat, with the tenant recorded last in the same unit; the
   *  refusal of a scope that no longer seats the tenant comes back as data. */
  seatTuplesFor(
    tenantId: TenantId,
    tuples: { subject: string; relation: string; object: string; expires_at: string | null }[],
    switchOff?: RecordedOffCarry & { scopeId: string; at: string },
    /** #3721: refreshed in the same unit, only where the scope already enforces entitlements. */
    entitlements?: { entitlement_key: string; expires_at: string | null; quota: number | null; plan: string | null }[],
    /** D-83: a named environment's sealing keys, replaced in the same unit. */
    connectionKeys?: { connection_id: string; provider: string; key_id: string; public_key: string }[],
    /** D-83: a named environment's peer cap, stored in the same unit; it bounds every later check. */
    peerCap?: PeerSeatCap,
  ): Promise<{ switchedOff: SwitchedOff[] } | { refused: 'tenant' }>;
  /** App contracts step 5b: the scope's bound markers converged on the directory's contract
   *  bindings to it, and each bound contract's offered keys seated, in one unit. */
  applyContractBindingsFor(
    tenantId: TenantId,
    scopeId: string,
    bindings: readonly ContractBindingTo[],
  ): Promise<ContractBindingsApplied | { refused: 'tenant' }>;
  /** Tombstone a scope tuple by exact (subject, relation, object). Idempotent. */
  revokeTuple(subject: string, relation: string, object: string, at: string, writer?: ScopeRoleWriter & { tenantId?: string }): Promise<boolean>;
  revokeTupleAndAuditIntent(subject: string, relation: string, object: string, at: string, writer?: ScopeRoleWriter & { tenantId?: string }): Promise<boolean>;
  /** #4857: a connection's key on ONE target here, taken off every other it held, in one unit. */
  writeConnectionKey(subject: string, relation: string, object: string, expiresAt: string | null): Promise<DoReply<null>>;
  /** #4857: a connection's key taken back here from whichever target holds it. Idempotent. */
  revokeConnectionKey(subject: string, relation: string, at: string): Promise<boolean>;
  /** #4857: converge the connection keys held on one entity on the delivered list. */
  convergeConnectionEntityKeys(keys: readonly { subject: string; relation: string; object: string; expiresAt: string | null }[]): Promise<number>;
  hasEffectiveRoleGrantFor(tenantId: string, subject: string): Promise<boolean>;
  /** Attachment surface, metadata half (#473) — see the ScopeDO methods of the same names.
   *  `connectionId` (#476) gates as a connection instead of `principal` when set. Each answers
   *  its refusal as data (#113), so its code survives the hop. */
  attachmentAddReply(
    record: AttachmentRecord,
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    connectionId?: string,
  ): Promise<DoReply<AttachmentRecord>>;
  /** The add's write gate alone (#2516): asked before a streamed body is read, so a refusal costs no
   *  object. Writes nothing; a refusal is recorded as the upload's own would be. */
  attachmentCheckWriteReply(
    entity: EntityRef,
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    connectionId?: string,
  ): Promise<DoReply<null>>;
  /** An upload-link redemption's metadata half: the add above, with the link spent in the same
   *  transaction. Its own verb so a DO that predates links refuses rather than ignores the secret. */
  attachmentRedeemUploadLinkReply(
    record: AttachmentRecord,
    secret: string,
    tenantId: TenantId,
    scopeId: ScopeId,
    /** #2315: recorded (as its hash) beside the spend, so a retry carrying it is a replay. */
    idempotencyKey?: string,
  ): Promise<DoReply<AttachmentRecord>>;
  /** #2314: the scope side of an orphan-sweep pass — condemn (or, dry, only read) the rowless ids. */
  orphanAttachmentsReply(ids: string[], now: string, tenantId: TenantId, condemn: boolean, vouched?: boolean, expectedVersionId?: string): Promise<DoReply<string[]>>;
  /** #2350: the licence half of a pass — record what a dry run listed, read it, or take ids out of it. */
  orphanSweepLicenceReply(op: 'record' | 'read' | 'consume', ids: string[], now: string, tenantId: TenantId, vouched?: boolean, expectedVersionId?: string): Promise<DoReply<string[]>>;
  /** #2314: the receipt's tenant (or null) and whether any attachment row is held; read without migrating. */
  sweepFenceFacts(): Promise<{ tenant: string | null; holdsAttachments: boolean }>;
  /** Track B (`scope-facet-move.ts`): what a move checks on each side. */
  moveCheck(): Promise<DoReply<FacetMoveCheck>>;
  /** Track B: the object form's record of which class serves the scope. */
  scopeClassHere(): Promise<ScopeClass>;
  /** Track B: serve a scope this object holds nothing of from the facet (`newScopes`). */
  beginSupervisedHere(): Promise<{ class: ScopeClass }>;
  /** Track B: move the route, once the side it leaves is sealed. */
  setScopeClassHere(to: ScopeClass, fence?: number): Promise<{ class: ScopeClass } | { refused: 'not-sealed' | 'no-rows' | 'superseded' }>;
  /** Track B: register a move the scope's own wake runs. */
  requestFacetMove(scopeId: string): Promise<{ registered: FacetMoveRegistration } | { refused: 'switched-off' | 'moved' | 'not-provisioned' }>;
  /** Track B: the class serving the scope, and a move registered on it. */
  facetMoveState(): Promise<{ class: ScopeClass; registration: FacetMoveRegistration | null }>;
  /** Track B: withdraw a move registered on the scope and not yet run. */
  withdrawFacetMove(): Promise<{ withdrawn: boolean; class: ScopeClass } | { refused: 'in-flight' | 'sealed' }>;
  /** Track B: wipe the unserved copy a move left in the facet, never a facet that serves. */
  wipeFacetCopy(): Promise<{ wiped: true } | { wiped: false; reason: 'none' | 'serving' | 'held' | 'changed' }>;
  /** Track B: wipe the unserved copy a rollback left in the object form, never one the facet's seal hands the scope to. */
  wipeObjectCopy(): Promise<{ wiped: true } | { wiped: false; reason: 'none' | 'serving' | 'held' | 'changed' }>;
  /** Track B: record a rollback's copy so far, under its claim's token. */
  noteFacetRollback(fence: number, copy: FacetMoveCopyProgress): Promise<{ noted: true } | { refused: 'superseded' }>;
  /** Track B: the copy a rollback whose run stopped recorded, for the next rollback to continue. */
  facetRollbackCopy(fence?: number): Promise<FacetMoveCopyProgress | null>;
  /** Track B: claim (or renew) the one move or rollback under way on the scope. */
  claimScopeTransition(
    id: string,
    to: ScopeClass,
    ttlMs?: number,
  ): Promise<{ claimed: true; fence: number } | { refused: 'held' | 'not-serving' }>;
  /** Track B: release that claim. */
  releaseScopeTransition(id: string): Promise<{ released: boolean }>;
  /**
   * Look an upload link up without spending it; `target` is judged before its state. With
   * `idempotencyKey`, a link spent by a redemption that carried it answers `replay` (#2315).
   */
  uploadLinkInspectReply(
    secret: string,
    tenantId: TenantId,
    scopeId: ScopeId,
    target?: EntityRef,
    idempotencyKey?: string,
  ): Promise<DoReply<UploadLinkInspection>>;
  /** #3139: who a download link reads `attachmentId` as — its minter, while it is live. */
  downloadLinkResolveReply(secret: string, attachmentId: string, tenantId: TenantId, scopeId: ScopeId): Promise<DoReply<PrincipalId>>;
  /** #2996 (K-64): spend a store proof on one call; refused `forbidden` unless it is live and matches. */
  storeProofRedeemReply(secret: string, binding: string, operation: string, principal: string): Promise<DoReply<null>>;
  /** B5: the router's ask whether a store proof is one this scope's door spent; confirmed once, refused `forbidden` otherwise. */
  storeProofConfirmReply(secret: string, binding: string, operation: string): Promise<DoReply<null>>;
  /** #4315: redeem a source read proof once, the minter's key checked again; refused `forbidden` otherwise. */
  sourceReadRedeemReply(scopeId: ScopeId, input: SourceReadRedeemBody): Promise<DoReply<SourceReadRedeemed>>;
  /** #4315: settle a redeemed read's audit row once; false when there was nothing to settle. */
  sourceReadSettleReply(input: Omit<SourceReadSettleBody, 'scopeId'>): Promise<DoReply<boolean>>;
  /** #4315: redeem a source upload proof once, the minter's key checked again; refused `forbidden` otherwise. */
  sourceUploadRedeemReply(scopeId: ScopeId, input: SourceUploadRedeemBody): Promise<DoReply<SourceUploadRedeemed>>;
  /** #4315: move an upload session on once; false when its state does not admit the move. */
  sourceUploadSettleReply(input: Omit<SourceUploadSettleBody, 'scopeId'>): Promise<DoReply<boolean>>;
  attachmentListReply(
    entity: EntityRef,
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    connectionId?: string,
  ): Promise<DoReply<AttachmentRecord[]>>;
  attachmentAuthorizeReply(
    attachmentId: string,
    mode: 'read' | 'write',
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    connectionId?: string,
    /** #726 remedy B: admit by ownership of THIS delivery's entity, resolved here. */
    forEventId?: string,
  ): Promise<DoReply<AttachmentRecord | null>>;
  /** Read-only attachment gate for a registered module's system principal. */
  systemAttachmentAuthorizeReply(
    attachmentId: string,
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
    /** #1834: the instance the system door's gate read; on any other it answers `SystemDoorMoved`. */
    systemDoorInstance?: string,
  ): Promise<DoReply<AttachmentRecord | null | SystemDoorMoved>>;
  /** #3434: remove as a registered module's system principal — the write or remove key, the system door's pin. */
  systemAttachmentRemoveReply(
    attachmentId: string,
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
    /** #1834: the instance the system door's gate read; on any other it answers `SystemDoorMoved`. */
    systemDoorInstance?: string,
  ): Promise<DoReply<AttachmentRecord | null | SystemDoorMoved>>;
  /** #3752: a module's own file, as its system principal — the target's write key, the system door's pin. */
  systemAttachmentAddReply(
    record: AttachmentRecord,
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
    /** #1834: the instance the system door's gate read; on any other it answers `SystemDoorMoved`. */
    systemDoorInstance?: string,
  ): Promise<DoReply<AttachmentRecord | SystemDoorMoved>>;
  attachmentRemoveReply(
    attachmentId: string,
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    connectionId?: string,
  ): Promise<DoReply<AttachmentRecord | null>>;
  /**
   * #1686: the capability session's reads — `sessionHash` resolved inside the DO's queue.
   * Each answers an envelope whose failure is DATA (`invoke`'s discipline): a throw across
   * this boundary would keep its message and lose its code.
   */
  capabilityAttachmentList(
    entity: EntityRef,
    sessionHash: string,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<DoReply<AttachmentRecord[]>>;
  capabilityAttachmentOpen(
    attachmentId: string,
    sessionHash: string,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<DoReply<AttachmentRecord | null>>;
  /** #1686: always a failure — the refusal of a write through a capability, recorded (K-35). */
  capabilityAttachmentRefuseWrite(
    sessionHash: string,
    tenantId: TenantId,
    scopeId: ScopeId,
    operation: 'attachments.upload' | 'attachments.remove',
    target: { entityType: string } | { attachmentId: string },
  ): Promise<DoReply<never>>;
  /** #1575: extracted-text search as `principal` (or the connection), its failure as data. */
  attachmentSearch(
    term: string,
    limit: number,
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    connectionId?: string,
  ): Promise<DoReply<AttachmentRecord[]>>;
  /** #1575: the same search through a capability session, as an envelope. */
  capabilityAttachmentSearch(
    term: string,
    limit: number,
    sessionHash: string,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<DoReply<AttachmentRecord[]>>;
  /** #1575: the extraction job's record read — no gate, the kernel's own derivation. */
  attachmentTextSource(attachmentId: string): Promise<AttachmentRecord | null>;
  /** #1575: write an extraction outcome; false when the attachment was removed meanwhile. */
  attachmentTextRecord(attachmentId: string, outcome: ExtractionOutcome): Promise<boolean>;
  /** #1575: start the backfill, and the recheck for `extractorSet` when given — one request (see the DO). */
  attachmentTextBackfillStart(extractorSet?: string): Promise<void>;
  /** #1575: one backfill batch after `after`, in one transaction. */
  attachmentTextBackfillBatch(after: string | null): Promise<AttachmentTextBackfillBatch>;
  /** One page of the recheck's walk after `after` — a read. */
  attachmentTextRecheckPage(after: string | null): Promise<AttachmentTextRecheckPage>;
  /** Re-queue these attachments, each only while still `unsupported` with no live run, in one transaction. */
  attachmentTextRequeueUnsupported(attachmentIds: readonly string[]): Promise<number>;
  /** Scope-local projection (scope-local-permissions.md): replace the tenant's roles + tuples and flip to local.
   *  `entitlements` (#304) rides the same snapshot — preserve-on-undefined, so a role-only re-projection
   *  leaves projected entitlements untouched. */
  applyProjection(
    tenantId: string,
    roles: { role_key: string; permissions: string; source: string; holder?: 'person' | 'system' | null }[],
    tuples: { subject: string; relation: string; object: string; expires_at: string | null; revoked_at: string | null }[],
    entitlements?: { entitlement_key: string; expires_at: string | null; quota: number | null; plan: string | null }[],
    /** Scope-level tuples (e.g. the owner grant) seated in the same unit as the flip (#332) —
     *  never un-revoked, except a `lockout_reseat` one on a scope with no effective role grant (#1659). */
    scopeTuples?: {
      subject: string;
      relation: string;
      object: string;
      expires_at: string | null;
      lockout_reseat?: boolean;
    }[],
    /** The tenant's identity links (#406) — same preserve-on-undefined convention as entitlements. */
    identities?: { provider: string; external_id: string; principal_id: string; scope_id: string | null }[],
    /** Live connections' PUBLIC sealing keys (#687) — same preserve-on-undefined convention. */
    connectionKeys?: { connection_id: string; provider: string; key_id: string; public_key: string }[],
    /** The recorded-off modules switched off after the seat, in the same unit (#1742). */
    switchOff?: RecordedOffCarry & { scopeId: string; at: string },
    serviceSubjects?: readonly string[],
  ): Promise<SwitchedOff[]>;
  /** #113: `applyProjection`, its refusal answered as data. */
  applyProjectionReply(...args: Parameters<ScopeStubRpc['applyProjection']>): Promise<DoReply<SwitchedOff[]>>;
  /** #2531: `applyProjectionReply` with the role set judged in the projection's unit. */
  applyJudgedProjectionReply(judge: RoleJudge, ...args: Parameters<ScopeStubRpc['applyProjection']>): Promise<DoReply<SwitchedOff[]>>;
  /** Resolve an external identity from this scope's projected links (#406) — the CP-less auth read. */
  resolveProjectedIdentity(
    tenantId: string,
    provider: string,
    externalId: string,
  ): Promise<{ principal: string; scopeId: string | null } | undefined>;
  /** Read-only introspection of this scope's DB (§5.4 admin-query RPC). */
  introspectTables(): Promise<ScopeTable[]>;
  introspectTable(table: string, limit: number, offset: number): Promise<ScopeTablePage>;
  /** #113: `introspectTable`, its refusal answered as data. */
  introspectTableReply(table: string, limit: number, offset: number): Promise<DoReply<ScopeTablePage>>;
  /** One read-only SQL statement, gated + rolled back inside the DO (#219). */
  introspectQuery(sql: string): Promise<ScopeQueryResult>;
  /** #113: `introspectQuery`, its refusal answered as data. */
  introspectQueryReply(sql: string): Promise<DoReply<ScopeQueryResult>>;
  /** The K-35 denial log, read back (#867) — raw rows and the bucketed view. */
  listDenials(filter?: DenialFilter): Promise<PermissionDenial[]>;
  summarizeDenials(filter?: DenialFilter): Promise<DenialSummary>;
  /** #1745: the refusal log, read back — refused lifecycle moves, newest first. */
  listRefusals(filter?: RefusalFilter): Promise<RefusalRecord[]>;
  /** Complete logical dump of this scope's DB (preview-and-snapshots.md §3). */
  exportDump(): Promise<ScopeDumpTable[]>;
  /**
   * Load a dump into this (freshly-provisioned) scope — the fork write side.
   * `destScopeId` re-points the dump's scope-level grants at the destination.
   */
  importDump(
    tables: ScopeDumpTable[],
    destScopeId?: ScopeId,
    opts?: {
      /** The recorded-off modules switched off on `destScopeId` after the replay, in its event (#1742). */
      switchOff?: RecordedOffCarry & { at: string };
      /** The scope the dump was captured from (#1869): only its node grants are re-pointed. */
      sourceScopeId?: ScopeId;
      /** The platform exported the dump itself: no fallback (`RepointSource.exact`). */
      exact?: boolean;
      /** #1722: the stamp this load leaves; without one it leaves none. */
      loadStamp?: string;
      /** #2005: the directory says the scope is not primary — mark it a copy. */
      markCopy?: boolean;
      /** #2016: the tenant the platform says the scope belongs to, recorded as its receipt. */
      provisionedFor?: TenantId;
    },
  ): Promise<SwitchedOff[]>;
  /** #1722: what a carry's restore into this store expects to find unchanged. */
  loadMarker(): Promise<LoadMarker>;
  /** #1722: `importDump` with its refusals (`changed` under `expect`, `kept`) answered as values. */
  importDumpChecked(
    tables: ScopeDumpTable[],
    destScopeId: ScopeId,
    opts: {
      switchOff?: RecordedOffCarry & { at: string };
      sourceScopeId?: ScopeId;
      exact?: boolean;
      loadStamp?: string;
      expect?: LoadMarker;
      markCopy?: boolean;
      provisionedFor?: TenantId;
      /** #1722: the copy move's lease; `lapsed` once `notAfter` has passed. */
      fence?: CopyRestoreFence;
    },
  ): Promise<
    | { refused: 'changed' | 'kept' | 'lapsed' }
    | { refused: 'tenant' | 'roles'; message: string }
    | { refused: false; switchedOff: SwitchedOff[]; rolesProjected?: true; moduleObjects?: ModuleObjectsRecord }
  >;
  /** #2531: `importDumpChecked` with the role repair judged and projected in the load's transaction. */
  importDumpJudged(
    tables: ScopeDumpTable[],
    destScopeId: ScopeId,
    opts: Parameters<ScopeStubRpc['importDumpChecked']>[2],
    roleRepair: LoadRoleRepair,
  ): ReturnType<ScopeStubRpc['importDumpChecked']>;
  /** #2555: a control-plane-full load, the destination's permission flags kept and the directory's state projected in it. */
  importDumpProjected(
    tables: ScopeDumpTable[],
    destScopeId: ScopeId,
    opts: { switchOff?: RecordedOffCarry & { at: string }; sourceScopeId?: ScopeId; exact?: boolean },
    projection: LoadProjection | null,
  ): Promise<DoReply<{ switchedOff: SwitchedOff[]; moduleObjects?: ModuleObjectsRecord } | { refusedRoles: string }>>;
  /** #2531: `commitStagedDumpChecked` with the role repair in the load's transaction. */
  commitStagedDumpJudged(
    stageId: string,
    destScopeId: ScopeId,
    opts: Parameters<ScopeStubRpc['importDumpChecked']>[2],
    roleRepair: LoadRoleRepair,
  ): Promise<Awaited<ReturnType<ScopeStubRpc['importDumpChecked']>> & { tables?: number }>;
  /** #1722: the kept-copy marker, or null. */
  keptCopy(): Promise<KeptCopy | null>;
  /** #1722: discard a kept copy at the revision the operator acted on. */
  discardKeptCopy(
    scopeId: ScopeId,
    revision: string | null,
    carriedAway: CarriedAway,
    markCopy?: boolean,
    loadStamp?: string | null,
  ): Promise<{ discarded: true } | { refused: 'changed' | 'not-kept' }>;
  /** #1722: `exportDump` and the store's load stamp, read in one call. */
  exportDumpStamped(): Promise<{ tables: ScopeDumpTable[]; loadStamp: string | null; revision: string | null }>;
  /** #2450: one page of `exportDumpStamped`; the first (`cursor` null) mints the load stamp. */
  exportDumpPage(cursor: string | null, opts?: { stamp?: boolean; maxBytes?: number; capture?: string; sample?: ScopeDumpSample }): Promise<DoReply<ScopeDumpPage>>;
  /** #2450: one batch of what was written since the capture's first page; `final` ends it. */
  exportDumpChanges(copyId: string, seq: number, opts?: { maxBytes?: number; sample?: ScopeDumpSample }): Promise<DoReply<ScopeDumpChanges>>;
  /** #3232: how many rows a copy would move, whole or under a sample of `rows`. Reads only. */
  estimateDump(opts?: { sample?: { rows: number } }): Promise<DoReply<ScopeCopyEstimate>>;
  /** #2450: end a capture, if it is open; the last one takes its triggers with it. */
  endDumpCapture(copyId: string): Promise<{ ended: boolean }>;
  /** #2450: stage one page for `commitStagedDumpChecked`; page 0 starts (and replaces) a stage. */
  stageDumpPage(stageId: string, seq: number, tables: ScopeDumpPageTable[], opts?: { transitionFence?: number }): Promise<DoReply<{ staged: boolean }>>;
  /** #2450: apply one batch of a capture's changes to the stage, in the stage's page sequence. */
  stageDumpChanges(stageId: string, seq: number, tables: ScopeDumpChange[], opts?: { transitionFence?: number }): Promise<DoReply<{ staged: boolean }>>;
  /** #2450: `importDumpChecked`, the rows read from the stage named. */
  commitStagedDumpChecked(
    stageId: string,
    destScopeId: ScopeId,
    opts: Parameters<ScopeStubRpc['importDumpChecked']>[2],
  ): Promise<Awaited<ReturnType<ScopeStubRpc['importDumpChecked']>> & { tables?: number }>;
  /** #2450: drop the stage, if it is still this one. */
  discardStagedDump(stageId: string): Promise<{ discarded: boolean }>;
  /** The older transfer routes' calls, under names of their own so a supervisor holds them to the control plane's signature. */
  exportDumpPagePlatform(cursor: string | null, opts?: { stamp?: boolean; maxBytes?: number; capture?: string; sample?: ScopeDumpSample }): Promise<DoReply<ScopeDumpPage>>;
  exportDumpChangesPlatform(copyId: string, seq: number, opts?: { maxBytes?: number; sample?: ScopeDumpSample }): Promise<DoReply<ScopeDumpChanges>>;
  stageDumpPagePlatform(stageId: string, seq: number, tables: ScopeDumpPageTable[]): Promise<DoReply<{ staged: boolean }>>;
  stageDumpChangesPlatform(stageId: string, seq: number, tables: ScopeDumpChange[]): Promise<DoReply<{ staged: boolean }>>;
  commitStagedDumpCheckedPlatform: ScopeStubRpc['commitStagedDumpChecked'];
  commitStagedDumpJudgedPlatform: ScopeStubRpc['commitStagedDumpJudged'];
  loadMarkerPlatform(): Promise<LoadMarker>;
  wipeCarriedPlatform(
    scopeId: ScopeId,
    expectLoadStamp: string | null,
    carriedAway: CarriedAway,
    opts?: { expectRevision?: string | null; protectIfChanged?: boolean; markCopy?: boolean },
  ): Promise<boolean>;
  keptCopyPlatform: ScopeStubRpc['keptCopy'];
  releaseKeptCopyPlatform: ScopeStubRpc['releaseKeptCopy'];
  discardStagedDumpPlatform(stageId: string): Promise<{ discarded: boolean }>;
  endDumpCapturePlatform(copyId: string): Promise<{ ended: boolean }>;
  revokeEntityGrantPlatform: ScopeStubRpc['revokeTuple'];
  revokeCapabilityPlatform: ScopeStubRpc['revokeCapabilityAsPlatform'];
  switchSystemSchedulesPlatform: ScopeStubRpc['switchSystemSchedules'];
  changeScopeRoleBoundedPlatform: ScopeStubRpc['changeScopeRoleBoundedFor'];
  revokeScopeRolesBoundedPlatform: ScopeStubRpc['revokeScopeRolesBoundedFor'];
  revokeScopeRolePlatform: ScopeStubRpc['revokeTuple'];
  systemGrantsStatusPlatform: ScopeStubRpc['systemGrantsStatus'];
  peerGrantsStatusPlatform: ScopeStubRpc['peerGrantsStatus'];
  /** #5260: one page of the scope's attachment text, for a carry onto another script. Reads only. */
  exportAttachmentTextPlatform(after: string | null, opts?: { maxBytes?: number }): Promise<DoReply<AttachmentTextCarryPage>>;
  /** #5260: take one page of a carried scope's attachment text, only for attachments of the same bytes. */
  takeAttachmentTextPlatform(
    rows: readonly AttachmentTextCarryRow[],
    opts: { first: boolean; last: boolean; expect?: LoadMarker },
  ): Promise<DoReply<{ refused: 'changed' } | { taken: number; queued?: number; marker: LoadMarker }>>;
  /** #1722: wipe a carried copy if nothing was loaded since `expectLoadStamp`; false when refused. */
  wipeCarried(
    scopeId: ScopeId,
    expectLoadStamp: string | null,
    carriedAway: CarriedAway,
    opts?: { expectRevision?: string | null; protectIfChanged?: boolean; markCopy?: boolean; transitionFence?: number; dropStage?: boolean },
  ): Promise<boolean>;
  /** #1722: clear a kept copy's marker where it is the live store, at the revision read. */
  releaseKeptCopy(
    revision: string | null,
    markCopy?: boolean,
    loadStamp?: string | null,
  ): Promise<{ released: true } | { refused: 'changed' | 'not-kept' }>;
  /** Wipe this scope's storage — the reap half of deleteSnapshot (§9). */
  destroyStorage(): Promise<void>;
  /**
   * Redact the spine payloads keyed to one data subject (#37); returns how many moved,
   * per table. Both spine copies of an event go in this one RPC (#1600) — the outbox row
   * and any platform intent this CP-less host routed the event into.
   *
   * **The `number` arm is version skew, not an alternative contract.** This RPC answered
   * with a bare outbox count until #1600, and an old DO on the other end of a new
   * coordinator still does — the skew this interface's own `recordScheduleRun` note
   * spells out, in the direction a RETURN type can carry it. The caller MUST fail on it
   * rather than read it as a count: an old DO redacts the outbox and leaves the intent
   * journal, which is precisely the defect #1600 exists to close, so treating its reply
   * as `{ events, intents: 0 }` would mint a receipt claiming an erasure that did not
   * happen. Typed as a union rather than cast at the call site so the skew has to be
   * handled to compile.
   *
   * **The `LegacySubjectRedactionCounts` arm is the same skew, one release later
   * (#1632).** A DO from after #1600 answers `{ events, intents }` and never looked at
   * the job-run tables, so it is refused the same way rather than read as `jobRuns: 0`.
   * And one from before the free-text half answers the job-run count without
   * `idempotencyResults` or `intentIds`, and is refused for the same reason.
   */
  redactSubject(
    subjectId: string,
  ): Promise<SubjectRedactionCounts | LegacySubjectRedactionCounts | number | { failure: WireFailure }>;
  /**
   * One page of what this scope holds about one data subject (D-74). Undefined on a ScopeDO from
   * before the read existed, which the caller refuses rather than reads as nothing held.
   */
  readSubject?(subjectId: string, page?: SubjectReadRequest): Promise<SubjectReadPage | { failure: WireFailure }>;
  /** PITR bookmarks recorded before migration passes (#286), newest first. */
  migrationBookmarks(limit?: number): Promise<{ bookmark: string; takenAt: string; pending: string[] }[]>;
  appliedMigrations(): Promise<AppliedMigration[]>;
  /** `SqlStorage.databaseSize` of this scope (#1524). */
  databaseSize(): Promise<number>;
  /** What this scope's attachment rows sum to (#2501). */
  attachmentBytes(): Promise<number>;
  entityHistory(input: {
    entityType: string;
    entityId: string;
    limit?: number;
    cursor?: string;
  }): Promise<Page<HistoryEntry>>;
  /** The Tier-2 read, and what it stepped over (#1636) — an object, because it crosses the RPC. */
  undrainedEventsRead(limit: number, offset?: number): Promise<UndrainedRead>;
  markEventsDrained(eventIds: readonly string[], at: string): Promise<number>;
  /** #1334: the retention prune; executors are the coordinator's to name. */
  pruneDrainedEvents(drainedBefore: string, limit: number, executors: readonly OutboxSubscriber[], due?: boolean): Promise<number>;
  /** #1705: the producer's release, decided by the DO's own registered exports. */
  /** #2029: `door`, the consumer peer's door — pinned to its gate's instance, or held off. */
  exportedEventsRead(
    input: ExportReadInput,
    tenantId: TenantId,
    scopeId: ScopeId,
    door: { instance: string } | { held: true },
  ): Promise<ExportedBatch | SystemDoorMoved>;
  /** #1705: what the DO's modules import, and its watermark per producer. */
  importStateRead(): Promise<ImportState>;
  /** #1705: apply a batch another vertical exported, under the watermark's compare-and-set.
   *  #2029: `doorInstance`, the instance the peer door's gate read; on any other the answer is
   *  `SystemDoorMoved` and nothing is applied. */
  importApply(
    batch: ImportBatch,
    tenantId: TenantId,
    scopeId: ScopeId,
    doorInstance: string,
  ): Promise<ImportResult | SystemDoorMoved>;
  /** K-74 (#3492): `importApply` for an event another app's broker pushed: no compare-and-set,
   *  no watermark move. */
  importPushed(
    pushed: PushedImport,
    tenantId: TenantId,
    scopeId: ScopeId,
    doorInstance: string,
  ): Promise<ImportResult | SystemDoorMoved>;
  /** #1705 PR 2: was this scope provisioned here for this tenant — read without migrating. */
  servesTenant(tenantId: TenantId): Promise<boolean>;
  /** #2035: whether the ownerless reconcile may seat this scope for the tenant — read only. */
  seatsTenant(tenantId: TenantId): Promise<boolean>;
  /** #2541: the size, or null when this deployment does not hold the scope — held check and read in one call. */
  databaseSizeIfHeld(): Promise<number | null>;
  /** #2541: the attachment bytes, or null when this deployment does not hold the scope — one call, as the size is. */
  attachmentBytesIfHeld(): Promise<number | null>;
  /**
   * #2544: the introspection reads that name only a scope id, each `null` when this deployment does
   * not hold the scope: the held check and the read in ONE call, as the two size reads are.
   */
  facetEventsIfHeld(input: EventFacetInput): Promise<EventFacetResult | null>;
  eventEffectsIfHeld(input: EventEffectsInput): Promise<EffectsTree | null>;
  invocationEventsIfHeld(input: InvocationEventsInput): Promise<InvocationEvents | null>;
  deadLettersIfHeld(input: DeadLettersInput): Promise<Page<DeadLetter> | null>;
  lifecycleFlowIfHeld(input: LifecycleFlowInput): Promise<LifecycleFlowResult | null>;
  operationSeriesIfHeld(input: OperationSeriesInput): Promise<OperationSeriesResult | null>;
  eventCauseIfHeld(input: EventCauseInput): Promise<CauseChain | null>;
  entityHistoryIfHeld(input: {
    entityType: string;
    entityId: string;
    limit?: number;
    cursor?: string;
  }): Promise<Page<HistoryEntry> | null>;
  appliedMigrationsIfHeld(): Promise<AppliedMigration[] | null>;
  migrationBookmarksIfHeld(): Promise<{ bookmark: string; takenAt: string; pending: string[] }[] | null>;
  introspectTablesIfHeld(): Promise<ScopeTable[] | null>;
  introspectTableIfHeld(table: string, limit: number, offset: number): Promise<DoReply<ScopeTablePage> | null>;
  introspectQueryIfHeld(sql: string, params?: ScopeQueryParams): Promise<DoReply<ScopeQueryResult> | null>;
  undrainedEventsReadIfHeld(limit: number, offset?: number): Promise<UndrainedRead | null>;
  redrainCountIfHeld(drainedBefore: string): Promise<number | null>;
  /** #1705 PR 3: the replay lever, on the scope's queue, in one transaction. */
  importCursorMove(input: ImportCursorMoveAt & { now: number }): Promise<ImportCursorMoved>;
  redrainEvents(drainedBefore: string): Promise<number>;
  /** How many rows that reopen WOULD touch, touching none of them (#1545). */
  redrainCount(drainedBefore: string): Promise<number>;
  facetEvents(input: EventFacetInput): Promise<EventFacetResult>;
  eventCause(input: EventCauseInput): Promise<CauseChain>;
  eventEffects(input: EventEffectsInput): Promise<EffectsTree>;
  invocationEvents(input: InvocationEventsInput): Promise<InvocationEvents>;
  deadLetters(input: DeadLettersInput): Promise<Page<DeadLetter>>;
  lifecycleFlow(input: LifecycleFlowInput): Promise<LifecycleFlowResult>;
  operationSeries(input: OperationSeriesInput): Promise<OperationSeriesResult>;
  /** Rewind storage to a bookmark (#286's backout) — completes on the DO's restart. */
  rewindToBookmark(bookmark: string, opts?: { force?: boolean }): Promise<{ rewindingTo: string; instance?: string }>;
}

/**
 * Where a connector's scope-side effects land when the scope is served by ANOTHER
 * deployment (#574). Set only on the shared control plane's host — its own SCOPE
 * namespace is the module-less placeholder, so a connector write-back executed
 * locally would land in a DO that runs no modules. Each method is expected to ride
 * the vertical's platform-secret-gated `/internal/connector-*` surface.
 *
 * The DIRECTORY gates (live connection, tenant/vertical match) still run in this
 * host before any delegated call; the PERMISSION check runs at the far end, in the
 * vertical's own ScopeDO, against the delivered `connection:<id>` tuple — the
 * platform cannot skip it any more than any other caller can.
 */
export interface ConnectorDelegation {
  /** Optional for older embedders; delegation configured without this fails closed. */
  grants?(args: { tenantId: TenantId; scopeId: ScopeId }): Promise<ProjectedConnectionGrant[]>;

  /** Invoke one operation in the serving deployment, as the connection. */
  invoke(args: {
    connectionId: ConnectionId;
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    operation: string;
    input: unknown;
  }): Promise<unknown>;
  /** Land provider bytes in the serving deployment, as the connection. */
  uploadAttachment(args: {
    connectionId: ConnectionId;
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    upload: AttachmentUploadInput;
  }): Promise<AttachmentRecord>;
  /**
   * Fetch ONE attachment's bytes back OUT of the serving deployment, as the
   * connection (#711) — the outbound leg's mirror of `uploadAttachment`.
   *
   * Needed because a signing connector has to send the vertical's own rendered
   * document, and the platform that runs the connector holds the credential but
   * not the bytes: the metadata row lives in the vertical's ScopeDO and the object
   * in the vertical's R2, neither of which the control plane can reach. So the read
   * crosses the same `/internal` seam the write does, permission-checked at the far
   * end against the connection's own grant.
   *
   * By id only. There is deliberately no delegated `list`: a connector that
   * searched for the document to send would need a rule for picking among an
   * instance's attachments, and the return path lands the sealed signed copy on
   * that same instance.
   */
  openAttachment(args: {
    connectionId: ConnectionId;
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    attachmentId: string;
    /**
     * The delivery this read is for (#726 remedy B). The serving deployment resolves it
     * against its OWN outbox to decide what may be read — so what crosses this seam is
     * the name of a delivery, not a claim about which entity the platform may reach.
     */
    eventId?: string;
  }): Promise<OpenedAttachment | null>;
  /**
   * `openAttachment`, with the bytes streamed across the seam and handed on as they arrive (#2514).
   * Optional for older embedders: without it a streamed open falls back to `openAttachment` and hands
   * the buffer on as a stream, which works and holds the file whole, as it always did.
   */
  openAttachmentStream?(args: Parameters<ConnectorDelegation['openAttachment']>[0]): Promise<OpenedAttachmentStream | null>;
  /** Write the scope-local `connection:<id>` grant tuple in the serving deployment. */
  grant(args: {
    connectionId: ConnectionId;
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    permission: PermissionKey;
    expiresAt?: string;
    /**
     * #4857: the key on this one entity of the scope. An implementation must deliver it where a
     * deployment built before it refuses (a route of its own), never in a body such a deployment
     * would read as a scope-wide grant.
     */
    entity?: EntityRef;
  }): Promise<void>;
  /**
   * Tombstone that tuple in the serving deployment (#2732), `grant`'s mirror: `true` when one was
   * live. Optional for older embedders, and a deployment whose vertical-host predates the verb
   * cannot take it: either way `revokeFromConnection` throws `ConnectorRevokeUnsupported`.
   */
  revoke?(args: { connectionId: ConnectionId; tenantId: TenantId; scopeId: ScopeId; vertical: string; permission: PermissionKey }): Promise<boolean>;
}

/**
 * The schedule kill switch's reach into the deployment actually serving a scope (#1666).
 *
 * A hosted scope's `system:<module>` grants live in its vertical's dispatch deployment,
 * and the shared control plane's own `SCOPE` namespace is the module-less placeholder: a
 * switch written there tombstones nothing a sweep will ever read. So the write crosses the
 * same platform-secret `/internal/*` seam the connector grant does (`/internal/system-switch`),
 * and the audit row stays on this side. Set only on the shared control plane's host.
 */
export interface SystemSwitchDelegation {
  switch(args: {
    tenantId: TenantId;
    scopeId: ScopeId;
    moduleId: ModuleId;
    to: 'on' | 'off';
    /**
     * #1823: the directory holds a live TENANT-level grant for the module. The deployment has
     * no directory to read it from, and a module whose only authority on the scope is that
     * grant must still be switchable there.
     */
    tenantHeld?: boolean;
    /** #2045: the switch call's fence. A deployment built before it strips it and applies the move. */
    fence?: string;
  }): Promise<SwitchOutcome>;
  /**
   * The read half (#1674): every module the deployment serving this scope holds or has
   * held system authority for, and where each stands. Same reach as `switch` — the same
   * `/internal/*` seam, the same deployment, the same "who actually holds the grants"
   * answer — so the two can never disagree about what a hosted scope's switch shows.
   */
  status(args: { tenantId: TenantId; scopeId: ScopeId }): Promise<SystemScheduleEntry[]>;
  /**
   * #2045 (Codex r3): does the deployment serving this scope honour the switch fence? Asked
   * BEFORE any switch call records or moves anything (`/internal/switch-fence`): `false` is a
   * deployment's own proof that it predates the fence (the route is absent), and the call is
   * refused. Anything that is not a clear answer throws.
   */
  fenceSupported(args: { tenantId: TenantId; scopeId: ScopeId }): Promise<boolean>;
}

/**
 * The lifecycle's reach into the deployment serving a scope (#1713). Suspending a scope or a
 * tenant changes the directory, which a CP-less vertical never reads, so the platform delivers
 * the scope's lifecycle over the same platform-secret `/internal/*` seam the switches cross
 * (`/internal/lifecycle`), and the deployment holds the scope's work by it. Set only on the
 * shared control plane's host.
 */
export interface LifecycleDelegation {
  deliver(args: { tenantId: TenantId; scopeId: ScopeId; lifecycle: ScopeLifecycle }): Promise<LifecycleDelivery>;
}

/**
 * D-88: the `assertLive` doors no request asked for, which a scope's background pause holds: the
 * retry driver, the job runner (container passes launch there), a run's start, a routed connector
 * delivery and a schedule's fire. A pass already running in a container finishes.
 */
const BACKGROUND_DOORS: ReadonlySet<string> = new Set(['drainDue', 'runDueJobs', 'startJobRun', 'dispatchConnector', 'runDueSchedules']);

/** Whether a delivered lifecycle holds a scope's background work: held (#1713), or paused now (D-88). */
const heldForBackground = (lifecycle: StoredScopeLifecycle | null): boolean =>
  lifecycleRefusal(lifecycle) !== null || backgroundPauseRefusal(lifecycle, new Date()) !== null;

/**
 * How far ahead of the clock a held lifecycle epoch may be and still be learned past (#1713). An
 * epoch is the time a directory restore minted it, so a legitimate one is behind its minter's
 * clock; the skew allows for clocks that disagree, and bounds what a forged answer can move.
 */
export const LIFECYCLE_EPOCH_SKEW_MS = 24 * 60 * 60 * 1000;

/**
 * #2016: how many served scopes one heal pass asks for their tenant record, beyond the drift and the
 * holds. Rotated least-recently-asked first, so a deployment that cannot answer yet (a build from
 * before the record) costs at most this many deliveries a pass and starves nothing.
 */
export const TENANT_UNRECORDED_PER_PASS = 50;

/** What one delivery pass did (#1713): a transition's push, or one heal sweep. */
export interface LifecycleDeliveryReport {
  /** Scopes the pass delivered to. */
  attempted: number;
  /** Deliveries the deployment acknowledged, its receipt recorded. */
  delivered: number;
  /** Deliveries that did not land: each is an ops-failure row, and the heal sweep asks again. */
  failed: number;
  /**
   * K-69 (#3540): scopes owed a retry, their first delivery after a restore, a hold's delivery to the
   * deployment that serves them now, a tenant-record ask (#2016) or a live delivery that never ran, handed to the
   * {@link LifecycleRetryOwner} instead of delivered here. Absent without an owner.
   */
  handedOver?: number;
}

/**
 * K-69 (#3540): one scope owed a delivery its {@link LifecycleRetryOwner} makes (a failed delivery's
 * retry, its first delivery after a directory restore, a hold's delivery to the deployment that serves
 * it now, its #2016 tenant-record ask, or a live delivery that never ran), and when it is due (epoch ms).
 */
export interface LifecycleRetryItem {
  tenantId: TenantId;
  scopeId: ScopeId;
  dueAt: number;
}

/**
 * K-69 (#3540): who retries a lifecycle delivery that failed, in place of the heal sweep. Set only on
 * the shared control plane's host, beside `lifecycleDelegation`, when the tenants' alarms own the
 * retry. A failed delivery is handed over as it fails (the event); the heal sweep then delivers none
 * of the scopes owed a retry and hands them over again, which recovers a handoff that was lost. The
 * owner runs each with {@link CloudflareScopeHost.retryLifecycle}.
 *
 * A scope's first delivery after a directory restore is the owner's too (`owedFirstDelivery`): a
 * restore is no event any one scope sees, so the sweep is what finds each and hands it over, and
 * the owner delivers it. One that fails then leaves a failure row and is a retry like any other.
 *
 * So is a hold its deployment has already acknowledged (`owedHoldRedelivery`). The sweep used to
 * deliver every held scope again on every pass, to put the hold back on a store a carry or a restore
 * landed without it. A store that takes a hold keeps it through every load into it, so the hold can
 * be missing only from a store that took none: one that serves the scope since it acknowledged. The
 * sweep delivers none of those holds: one acknowledged at the deployment that still serves the scope
 * is owed nothing, and one acknowledged elsewhere (or before the receipt named a deployment) is handed
 * over. A hold the deployment has not acknowledged stays the sweep's, so a hold that did not land is
 * never delayed.
 *
 * So is the #2016 tenant-record ask (`owedTenantAsk`). The sweep's rotation still finds the scopes
 * owed one, and hands each over, noted as asked, so the rotation moves on; it lists one again only
 * once its last ask is a re-look old ({@link LIFECYCLE_TENANT_ASK_RELOOK_MS}), which recovers a
 * handoff that was lost. A delivery that lands without the record is the event: it makes the next
 * ask due on the owner a re-look on. The owner asks with a delivery, and asks again a re-look on while
 * the deployment cannot record; one that fails is a retry on the directory's back-off (#3119).
 *
 * So is a live scope's delivery that never ran (`owedLiveDelivery`): a lift or a revision of a scope
 * the directory serves, whose receipt is another lifecycle and which no failure has been counted for.
 * Nothing the scope sees marks it, so the sweep is what finds it, and it hands it over, due now. It
 * stays owed until it lands, so a handoff that is lost is found again by the next sweep.
 *
 * And so is a hold its deployment has not acknowledged (`owedHoldDelivery`): a suspension, archive or
 * tenant hold whose own delivery never ran, or the first delivery of a hold after a restore. The
 * transition's delivery is the event, and it is immediate; a failed one is a retry. So the sweep finds
 * only a delivery that was lost, hands it over due now, and the alarm delivers it within the same
 * minute, where the sweep used to deliver it in the pass. It stays owed until the deployment
 * acknowledges it, so a lost handoff is found again. With an owner the sweep delivers nothing.
 */
export interface LifecycleRetryOwner {
  /** Make each item due on its tenant's owner. A throw is logged, and the next sweep hands the scope over again. */
  handOver(items: readonly LifecycleRetryItem[]): Promise<void>;
}

/**
 * K-69 (#3540): how soon after a failed delivery its first retry is due. The directory's own back-off
 * (#3119) waits nothing after a first failure, which the sweep read as "the next pass"; an alarm
 * looks again a minute on, then on the directory's back-off.
 */
export const LIFECYCLE_RETRY_FIRST_LOOK_MS = 60_000;

/**
 * K-69 (#3540), #2016: with a {@link LifecycleRetryOwner}, how long after a tenant-record ask the
 * next one is due while the deployment answers without the record. The sweep's rotation reaches each
 * such scope once a pass while fewer than {@link TENANT_UNRECORDED_PER_PASS} are owed one, so this is
 * the pass's period: the cadence the sweep asks at. An ask that fails waits on the directory's
 * back-off (#3119) instead, as any failed delivery does.
 */
export const LIFECYCLE_TENANT_ASK_RELOOK_MS = 15 * 60_000;

/**
 * #2016: whether the scope's deployment has not answered that it holds a record of the scope's
 * tenant: no receipt, or one without the record. The sweep's tenant-record walk reads the same.
 */
function owedTenantAsk(t: LifecycleTargetRow): boolean {
  return t.tenant_recorded !== 1;
}

/**
 * K-69 (#3540): whether a scope is owed its first lifecycle delivery after a directory restore. The
 * restore minted an epoch (`epoch > 0`), and the deployment has acknowledged nothing in it: no
 * receipt, or a receipt from another history, which is what a restored dump carries. No failure
 * has been counted since (a scope with one is owed a retry, and `retry_at` says so). A transition
 * whose own delivery was lost within the epoch is not one: its receipt names this epoch.
 */
function owedFirstDelivery(t: LifecycleTargetRow): boolean {
  if (t.retry_at !== null || t.epoch <= 0) return false;
  if (t.delivered === null) return true;
  // `lifecycleReceipt`: `scope/tenant@epoch.scope.tenant`, or no revision at all for a lifecycle
  // stored before revisions, which reads as another history.
  const held = /@(\d+)\.\d+\.\d+$/.exec(t.delivered);
  return held === null || Number(held[1]) !== t.epoch;
}

/** The receipt a deployment would acknowledge for this directory row (`lifecycleReceipt`). */
function targetReceipt(t: LifecycleTargetRow): string {
  return lifecycleReceipt({
    scope: t.scope_status as ScopeLifecycle['scope'],
    tenant: t.tenant_status as ScopeLifecycle['tenant'],
    revision: { epoch: t.epoch, scope: t.scope_rev, tenant: t.tenant_rev },
  });
}

/**
 * K-69 (#3540): whether a scope is held now, as the heal's drift reads it (`lifecycleTargets`: a scope
 * neither active nor archived, or a tenant not active), and its deployment acknowledged exactly the
 * directory's lifecycle. The sweep delivered each of these on every pass before an owner took them.
 */
function acknowledgedHold(t: LifecycleTargetRow): boolean {
  return heldInDirectory(t) && t.delivered !== null && t.delivered === targetReceipt(t);
}

/** Held, as the heal's drift reads it (`lifecycleTargets`): a scope neither active nor archived, or a tenant not active. */
function heldInDirectory(t: LifecycleTargetRow): boolean {
  return (t.scope_status !== 'active' && t.scope_status !== 'archived') || t.tenant_status !== 'active';
}

/**
 * K-69 (#3540): whether an acknowledged hold is owed another delivery: the deployment that acknowledged
 * it is not the one that serves the scope now (`deployment`), or the receipt is older than the
 * deployment it names. A store keeps a hold through every load into it (`settleLifecycleAfterLoad`), so
 * a store that never took one is the only place it can be missing, and that store serves the scope
 * only after its scope or its vertical moved. A scope owed a retry is that instead.
 */
function owedHoldRedelivery(t: LifecycleTargetRow): boolean {
  return t.retry_at === null && acknowledgedHold(t) && t.receipt_deployment !== t.deployment;
}

/**
 * K-69 (#3540): whether a scope that is not live in the directory (held, as `acknowledgedHold` reads
 * it, or archived) has a deployment that has not acknowledged exactly that lifecycle: no receipt,
 * another lifecycle, or one from another history. No failure has been counted since (that is a
 * retry). The sweep delivered these itself until the owner took them; a hold or an archive that did
 * not land is never left to wait on a cadence, because the owner's row is due now. An archive whose
 * lifecycle is acknowledged is owed nothing, and the drift does not list it.
 */
function owedHoldDelivery(t: LifecycleTargetRow): boolean {
  const live = t.scope_status === 'active' && t.tenant_status === 'active';
  return t.retry_at === null && !live && t.delivered !== targetReceipt(t);
}

/**
 * K-69 (#3540): whether the {@link LifecycleRetryOwner}'s run owes this scope a delivery: a retry, or
 * one of the deliveries the sweep hands over (a first delivery after a restore, an acknowledged hold
 * whose deployment moved, a #2016 tenant-record ask, a live delivery that never ran, a hold not
 * acknowledged yet). A later transition that landed owes none.
 */
function owedToOwner(t: LifecycleTargetRow): boolean {
  return (
    t.retry_at !== null ||
    owedFirstDelivery(t) ||
    owedHoldRedelivery(t) ||
    owedTenantAsk(t) ||
    owedLiveDelivery(t) ||
    owedHoldDelivery(t)
  );
}

/**
 * K-69 (#3540): whether a scope live in the directory (scope and tenant both active) is owed a
 * delivery its deployment never acknowledged: its receipt is another lifecycle (a lift or a revision
 * whose delivery never ran, say a worker that stopped between the transition and its delivery), no
 * failure has been counted since (that is a retry), and it is not its first delivery after a restore
 * (`owedFirstDelivery`). No receipt at all owes nothing here: before a restore, a deployment holding
 * no lifecycle runs live. A scope held in the directory is never this: a hold not acknowledged yet
 * is `owedHoldDelivery`.
 */
function owedLiveDelivery(t: LifecycleTargetRow): boolean {
  return (
    t.retry_at === null &&
    t.scope_status === 'active' &&
    t.tenant_status === 'active' &&
    t.delivered !== null &&
    t.delivered !== targetReceipt(t) &&
    !owedFirstDelivery(t)
  );
}

/**
 * The PEER kill switch's reach into the deployment actually serving a scope (#1706).
 *
 * `SystemSwitchDelegation` with the subject swapped, and it exists for the identical
 * reason: a hosted scope's `vertical:<slug>` grants — what one vertical may do when it
 * calls another's operations — live in its vertical's dispatch deployment, and the shared
 * control plane's own `SCOPE` namespace is the module-less placeholder. A switch written
 * there tombstones nothing a peer call will ever read, so the tenant would be told the peer
 * was cut off while every call it makes keeps being admitted. That is the one failure this
 * switch must never have.
 *
 * Separate from `SystemSwitchDelegation` rather than folded into it: they cross the same
 * `/internal/*` seam but answer about different subjects, and a deployment old enough to
 * serve one route and not the other must be able to say so per route. The audit rows for
 * both stay on this side. Set only on the shared control plane's host.
 */
export interface PeerSwitchDelegation {
  switch(args: {
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    to: 'on' | 'off';
    /**
     * #2030: the directory holds a live TENANT-level `vertical:` grant for the peer, which the
     * deployment has no directory to read. A deployment built before it strips the field and
     * answers `held: false` for a peer with nothing on the scope, as it always did.
     */
    tenantHeld?: boolean;
    /** #2045: as on `SystemSwitchDelegation.switch`. */
    fence?: string;
  }): Promise<SwitchOutcome>;
  /**
   * The read half: where every peer this scope holds or has held grants for stands. Same
   * reach as `switch` — the same seam, the same deployment, the same "who actually holds
   * the grants" answer — so the two can never disagree about what a hosted scope shows.
   * The bare position only: who switched a peer off, and why, is the admin log's, and the
   * admin log is the control plane's own store.
   */
  status(args: { tenantId: TenantId; scopeId: ScopeId }): Promise<PeerGrantsEntry[]>;
  /** #2045: as on `SystemSwitchDelegation.fenceSupported` — the same deployment, the same answer. */
  fenceSupported(args: { tenantId: TenantId; scopeId: ScopeId }): Promise<boolean>;
}

/**
 * The replay lever's reach (#1705 PR 3): move a hosted consumer's watermark in the deployment
 * that holds it. The shared control plane resolved the producer from its directory and wrote the
 * intent row, and the far end moves the cursor and the journal rows under the given `replayId`.
 * Set only on the shared control plane's host, like the switches. Unset, a scope served
 * elsewhere is refused `unavailable` rather than moved in the placeholder namespace, where
 * it would report a replay while the real watermark never moved.
 */
export interface ImportCursorDelegation {
  move(args: { tenantId: TenantId; scopeId: ScopeId; at: ImportCursorMoveAt }): Promise<ImportCursorMoved>;
}

/**
 * The operator's capability revoke, reaching the deployment that serves a scope (#1686). A
 * hosted scope's capability directory lives in its vertical's dispatch deployment, and the shared
 * control plane's own `SCOPE` namespace is the module-less placeholder: a revoke written there
 * would revoke nothing while the leaked link kept working. So it crosses the platform-secret
 * `/internal/*` seam the switches cross (`/internal/capabilities/revoke`), and the admin log
 * stays on this side. `served` is the directory's record of where the scope runs, read once by
 * the host, so the reach resolves the deployment without reading it again. The far end answers
 * the record as it stood before, or `null` when the scope holds no such capability. Set only on
 * the shared control plane's host.
 */
export interface CapabilityDelegation {
  revoke(args: {
    /** The scope's tenant: what the reach's prefixed-slug retry (#417) reads the tenant's slug by. */
    tenantId: TenantId;
    scopeId: ScopeId;
    served: { vertical: string; verticalVersionId: string | null; servingRef: string | null };
    capabilityId: CapabilityId;
    actor: PlatformActorId;
  }): Promise<CapabilityRecord | null>;
}

/**
 * Staff's revoke of one per-entity grant, reaching the deployment that serves a scope (#4586). The
 * capability revoke's reach for another verb: a hosted scope's tuples live in its app's dispatch
 * deployment, and the shared control plane's own `SCOPE` namespace is the module-less placeholder,
 * where a tombstone would take nothing while the person kept the access. It crosses
 * `/internal/entity-grants/revoke`; the admin rows stay on this side. Throws a `status` 501 error
 * when the deployment predates the route (nothing was revoked), which the host answers
 * `unavailable`. Set only on the shared control plane's host.
 */
export interface EntityGrantDelegation {
  revoke(args: Omit<EntityGrantRevokeRequest, 'tenantId' | 'scopeId'> & {
    tenantId: TenantId;
    scopeId: ScopeId;
    served: { vertical: string; verticalVersionId: string | null; servingRef: string | null };
  }): Promise<{ changed: boolean }>;
}

/**
 * The Tier-2 drain's reach into the deployment actually serving a scope (#1334).
 *
 * The same problem `ConnectorDelegation` solves, for the other direction: on the shared
 * control plane `env.SCOPE` is the module-less placeholder namespace, and a hosted
 * scope's outbox lives in its vertical's dispatch deployment. Without this, the sweep's
 * drain phase would construct one empty placeholder DO per active scope per tick, log
 * an access row for each, and ship nothing — which from the lake's side is
 * indistinguishable from a fleet with no events. The two verbs are the two the drain
 * is made of, deliberately kept apart (read, ship, then stamp); the audit rows for
 * both stay on the host's own `readUndrainedEvents` / `markEventsDrained`, whichever
 * branch served them — K-24's rule that an auditor cannot tell from the row.
 */
export interface EventDrainDelegation {
  /**
   * The oldest not-yet-drained events of one scope, from the deployment serving it — with
   * what that deployment's read stepped over (#1636) as the array's optional `skipped`,
   * when the deployment is new enough to say.
   */
  readUndrained(args: {
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    limit: number;
    /** #4479: start this many undrained rows in; the answer's `offset` says the deployment took it. */
    offset?: number;
  }): Promise<UndrainedEvents>;
  /** Stamp `drained_at` on shipped events in the serving deployment; returns how many changed. */
  markDrained(args: {
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    eventIds: readonly string[];
    drainedAt: string;
  }): Promise<number>;
  /**
   * Reopen rows stamped before `drainedBefore` in the serving deployment, so the drain
   * ships them again; returns how many (#1334). The third verb, and it must be delegated
   * for the same reason as the stamp it undoes: the rows live there, and clearing stamps
   * in the placeholder namespace would report success while reopening nothing.
   */
  redrain(args: {
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    drainedBefore: string;
    /**
     * Count and reopen nothing (#1545). It has to cross this seam like the instant does:
     * a delegated scope whose far end never hears the flag would reopen its window and
     * answer with a number that reads exactly like the count that was asked for.
     */
    countOnly?: boolean;
  }): Promise<number>;
  /**
   * The retention prune (#1334), where the rows are. `null`: the serving deployment predates
   * the verb, pruned nothing, and the pass skips it until it is redeployed. Optional, so a
   * delegation written before it still type-checks; absent reads as the same `null`.
   */
  prune?(args: {
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    drainedBefore: string;
    limit: number;
    due?: boolean;
  }): Promise<number | null>;
}

export interface CloudflareScopeHostOptions {
  /**
   * How long a caller's claim on one schedule's run lasts (`ScopeDO.claimScheduleRun`): callers that
   * overlap on a scope run a due schedule once, and a run that hangs holds it no longer than this.
   * Default `SCHEDULE_CLAIM_MS`; a test passes a short one.
   */
  scheduleClaimMs?: number;
  /**
   * #4315 (source-item-presign.md §5.8): work done as a connection just before it ends: before a revoke,
   * before the team turns `deleting`, and before a scope is archived (an app's uninstall). Run outside
   * any transaction and bounded (`beforeConnectionsEnd`): it never holds up or undoes the change. The
   * control plane passes the abort of the open uploads it started; absent, nothing runs.
   */
  beforeConnectionsEnd?: BeforeConnectionsEnd;
  /** How long a change waits for `beforeConnectionsEnd`. Default `BEFORE_CONNECTIONS_END_MS`; a test passes a short one. */
  beforeConnectionsEndMs?: number;
  /**
   * K-82: the scope class this host reaches declares its scopes' roles their own
   * (`defineScopeDO`'s `ownRoles`), so a membership executor may be mounted on this host at
   * `level: 'scope'`. Say it here only where the class says it too: the scope refuses the
   * executor's write (`notOwn`) when its class does not, whatever this host believes. Default off.
   */
  ownRoles?: boolean;
  /**
   * K-82, #1343 phase 2b: this host's entitlements as its code declares them. While `when()` answers
   * true (read at every gate; omitted, always), the coordinator's §4.3 gate answers from `keys`
   * alone: a key they name is held, and any other key is NOT, and the directory's stored grants are
   * not read. A switch that throws refuses the call. Give the scope class the same set
   * (`defineScopeDO`'s `declaredEntitlements`), so the scope's own gate agrees. Default: the
   * directory's grants, as before; nothing is written while on, so off needs no copy.
   * For the platform's own apps only (the dashboard): an app that passes it calls itself entitled to whatever it names, so it is not a supported option for a pushed app, and a generated entry never emits it (`PLATFORM_ONLY_HOST_OPTIONS` in model-emit).
   */
  declaredEntitlements?: { keys: readonly string[]; when?: () => boolean };
  /**
   * K-68: this host reads a login's teams from the routing read model's KV entry first
   * (`readLoginTeams`), so each `listIdentityMemberships` it makes asks the directory to publish
   * that login (`identityMemberships(…, { publish: true })`). Off by default: nothing is published.
   */
  publishLoginTeams?: boolean;
  /**
   * D-85 (#3752): where this host runs the passes of jobs placed in a container. Omitted, the launcher
   * the platform entry published in this script (`registeredContainerPasses`) — the supplied pass box —
   * and with none published, a container-placed job runs by the handler `registerJob` gave it, if any.
   */
  containerPasses?: ContainerPassLauncher;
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
   * Service accounts minted by this vertical, read before CP-less provisioning/reconcile
   * (#1896). Their roles still authorize work but do not prevent human lockout repair.
   * Keep this source complete; a failed read refuses provisioning before projection.
   */
  servicePrincipals?: (tenantId: TenantId, scopeId: ScopeId) => Promise<readonly PrincipalId[]>;
  scope: DurableObjectNamespace;
  /**
   * Track B (`scope-facet-move.ts`): the scope supervisor, exported under a class name of its own
   * beside the object form `scope` names, in an app that runs both. Given, every call to a scope
   * goes where the per-scope record of its class says (`servingScopeStub`), and the host can move a
   * scope into a facet and back. Absent (the default, and every
   * deployment today), every call goes to `scope`, as before.
   */
  supervisedScope?: DurableObjectNamespace;
  /**
   * Track B: which class a scope this deployment does not hold yet starts in, with `supervisedScope`
   * given. `'supervised'`: its first provision or load goes to a facet. A scope that already has rows
   * here stays where it is until it is moved. Absent: the object form, as before.
   */
  newScopes?: 'supervised';
  /**
   * The shared directory DO. Optional: a **CP-less** vertical (docs/architecture/scope-
   * local-permissions.md, Phase 3) runs with no control plane — it evaluates
   * permissions from its scopes' own storage, trusts the router-asserted node for
   * lifecycle/tenancy, and treats entitlements as enforced upstream at provision.
   * Its admin surface (createTenant, defineRole, tenant grants, …) is unavailable;
   * such a vertical provisions via `provisionScopeLocal` and is served via
   * `getScope`/`invoke`.
   */
  controlPlane?: DurableObjectNamespace;
  /**
   * Accepted for parity with the pure adapter's constructor. In milestone 1 the
   * ScopeDO owns permission evaluation (a checker function cannot cross the RPC
   * boundary), so this is informational only — the DO builds the tuple checker.
   */
  checker?: PermissionChecker;
  /**
   * Scope stores answered in this isolate (#2213). When a binding has a runner
   * here, `getScopeStore` uses it. A direct binding reads `SUBSTRAT_STORE_<BINDING>`
   * from the worker env, and only when `transport` is `'binding'`: an ambient
   * namespace is not a store this host was given. With no runner and no transport,
   * the call takes the platform hop (#2288), whether or not a control plane is given.
   * `runners: []` is no runner, so it takes the hop too; a test that wants the ambient
   * namespace says `transport: 'binding'`. `vertical`, when set,
   * is the only vertical this host serves. A deployed vertical has no control plane,
   * so that field is where the slug comes from.
   */
  scopeStores?: ScopeStoreHostOptions;
  /**
   * Seals per-tenant credentials at rest (#101). Lives on the COORDINATOR, not
   * in the ControlPlaneDO: the DO stores ciphertext and has never held a key.
   * Omitted, the host refuses to store a credential rather than storing one in
   * the clear.
   */
  secretBox?: SecretBox;
  /**
   * #3464: whether every seal first proves `secretBox` holds the directory's key, against a canary
   * the ControlPlaneDO keeps (`guardSecretBox`), and how a directory with none is seeded. Omitted or
   * `off`: no canary, as before. Ignored without a `secretBox` (which refuses every seal already) and
   * on a host with no control plane, which has no directory to keep one in.
   */
  secretBoxCanary?: SecretBoxCanaryMode;
  /**
   * Egress for connectors. Defaults to the runtime's `fetch`. Injectable so a
   * provider can be stood up in memory for tests and dev.
   */
  fetch?: FetchLike;
  /**
   * How long a streamed connector response body may go without a byte before it errors (#2518).
   * Defaults to `STREAM_IDLE_TIMEOUT_MS`. A buffered read stays under the connector's `timeoutMs`.
   * Here so a test can use a short window.
   */
  streamIdleTimeoutMs?: number;
  /**
   * #1819: how long one read of the rewind hold serves a pass. Defaults to `SWITCH_HOLD_SNAPSHOT_MS`;
   * the rewind's settle is derived from it (`switchHoldSettleMs`). Here so a test need not wait
   * the production seconds. Every host over one scope namespace must use the same value: the
   * settle one host waits is only safe against a snapshot no longer than its own. A positive,
   * finite number of milliseconds.
   */
  switchHoldSnapshotMs?: number;
  /**
   * #1691: where each connector call's data point goes, beside the health line
   * `recordConnectionUse` settles — on the platform, the control plane's Analytics
   * Engine dataset (`analyticsEngineConnectorCallRecorder`). Defaults to the no-op
   * recorder. Fire-and-forget: never awaited, and a throw is swallowed.
   */
  connectorCalls?: ConnectorCallRecorder;
  /**
   * Scope-local permissions (docs/architecture/scope-local-permissions.md, Phase 2). When
   * on, this host PROJECTS a tenant's roles + tenant-level tuples into its scopes on
   * every tenant-level write, and flips those scopes to evaluate permissions from
   * their own storage — taking the shared control-plane DO off the request hot path.
   * Default off: the RPC path is used and behaviour is exactly as before. Enabling
   * it for existing scopes wants a one-time `reconcileTenantProjection` back-fill.
   */
  scopeLocalPermissions?: boolean;
  /**
   * The verticals whose scopes this host's `scope` namespace serves (#1343, phase 2 of
   * `docs/briefs/dashboard-control-plane-retirement.md`). A projection (`fanOut`, and the one
   * `provisionScope` and `unarchiveScope` push) writes through `this.scopeStub`, so a scope of
   * any other vertical would be addressed in THIS namespace under its id: a Durable Object
   * nothing serves, created by a membership change. With the list set, a scope whose directory
   * row names another vertical (or none) is skipped: the vertical is always the one the
   * directory records, never one a caller or the scope supplies. Skipping is safe only for a
   * scope never projected, which keeps reading its permissions from the directory. A scope
   * already on its local projection (`permission_source = 'local'`) has no path back to the
   * directory, so skipping it would withhold every later revocation from it. Before a host
   * sets this, every scope it would exclude that is already projected needs its projection kept
   * current by whichever host serves it, or an explicit reconciliation. Unset: every scope the
   * directory lists, as before.
   */
  projectsVerticals?: readonly string[];
  /**
   * The live R2 client for per-tenant blob stores (#473) — `createR2BlobStores` with the
   * platform's Cloudflare credential. Same split as `tenantStores`: the ControlPlaneDO
   * keeps the ledger, this client mints. Omitted, `provisionBlobStore` refuses loudly.
   */
  blobStores?: R2BlobStores;
  /**
   * Worker-side reach to the per-tenant attachment bucket (#473): given a tenant, return
   * the `R2Bucket` binding carrying its attachments. Omitted, the host resolves it itself
   * (#1995): `env[blobStoreBindingName(ATTACHMENT_BLOB_BINDING, tenantId)]` off the
   * script's own env — the binding the platform attaches per installed tenant once the push
   * declares the store, which it does for any vertical whose modules declare attachment
   * targets. So a deployed vertical wires nothing, and the tenant is always the one this
   * host has already validated against the scope. Pass this only to point attachments
   * somewhere else (a test's bucket, a host with no such env). Resolving null, the
   * attachment surface refuses loudly rather than serving ungated bytes.
   */
  attachmentBuckets?: (tenantId: string) => unknown | null | Promise<unknown | null>;
  /**
   * The clock the orphan sweep (#2314) judges the age floor and its restore fence against, and
   * stamps a fence with. Omitted, the wall clock. It is a construction-time seam, for a test that
   * must step past seven days, and never a per-call option: a caller that could hand a pass its
   * own instant could step past the fence. The rest of this host takes no clock (#956).
   */
  orphanSweepClock?: () => string;
  /**
   * The live D1 client for per-tenant relational stores (#301) —
   * `createD1TenantStores` with the platform's Cloudflare credential. Lives on the
   * COORDINATOR like `secretBox`: the ControlPlaneDO keeps the ledger and has never
   * held the credential. Omitted (dev, CP-less verticals, a deployment with no D1
   * credential), `provisionTenantStore`/`openTenantStore` refuse loudly rather than
   * letting a declared `tenantStoreNeed` appear provisioned while no store exists.
   */
  tenantStores?: D1TenantStores;
  /**
   * #574: route a connector's scope write-back (invoke / attachment / grant) to the
   * deployment actually serving the scope. Set only on the shared control plane's
   * host; a vertical's own host (CP-full or CP-less) leaves it unset and executes
   * locally.
   */
  connectorDelegation?: ConnectorDelegation;
  /**
   * #1666: route the schedule kill switch (`revokeFromSystem` / `restoreToSystem`) to the
   * deployment actually serving the scope. Set only on the shared control plane's host,
   * like `connectorDelegation` and for the same reason; a vertical's own host leaves it
   * unset and switches in its own scope DO.
   */
  systemSwitchDelegation?: SystemSwitchDelegation;
  /**
   * #1706: route the peer kill switch (`revokeFromPeer` / `restoreToPeer`) to the deployment
   * actually serving the scope. Set only on the shared control plane's host, exactly like
   * `systemSwitchDelegation` and for the same reason; unset, a scope served elsewhere is
   * refused `unavailable` rather than switched in the placeholder namespace.
   */
  peerSwitchDelegation?: PeerSwitchDelegation;
  /**
   * #1713: deliver a scope's lifecycle to the deployment serving it, after every transition and
   * on the heal sweep (`healLifecycles`). Set only on the shared control plane's host; unset, the
   * directory still moves and nothing is delivered.
   */
  lifecycleDelegation?: LifecycleDelegation;
  /**
   * K-69 (#3540): who retries a failed lifecycle delivery, in place of the heal sweep
   * (`LifecycleRetryOwner`). Unset, the heal sweep retries it, as before.
   */
  lifecycleRetryOwner?: LifecycleRetryOwner;
  /**
   * #1705 PR 3: route the replay lever (`moveImportCursor`) to the deployment actually serving
   * the consumer scope. Set only on the shared control plane's host, like the switches.
   */
  importCursorDelegation?: ImportCursorDelegation;
  /**
   * #1686: route the operator's capability revoke (`HostAdmin.revokeCapability`) to the
   * deployment actually serving the scope. Set only on the shared control plane's host, like
   * the switches. Unset, a scope served elsewhere is refused `unavailable` rather than revoked
   * in the placeholder namespace, where the link it names does not exist.
   */
  capabilityDelegation?: CapabilityDelegation;
  /**
   * #4586: route staff's revoke of a per-entity grant (`HostAdmin.revokeEntityGrant`) to the
   * deployment serving the scope. Set only on the shared control plane's host. Unset, a scope
   * served elsewhere is refused `unavailable`, never tombstoned in the placeholder namespace.
   */
  entityGrantDelegation?: EntityGrantDelegation;
  /**
   * #1334: route the Tier-2 drain's read and stamp to the deployment actually serving
   * the scope. Set only on the shared control plane's host, exactly like
   * `connectorDelegation` and for the same reason — its own `SCOPE` namespace holds no
   * hosted scope's outbox. A vertical's own host leaves it unset and reads locally.
   */
  eventDrainDelegation?: EventDrainDelegation;
  /**
   * K-73: the access summary this host's reads join, shared by every host one scheduled pass builds.
   * Never shared across passes or with a request. Unset, the host has one of its own.
   */
  accessSummary?: AccessSummarySlot;
  /**
   * The vertical's declared permission surface (#2430): its `definePermissions(...)` value, the one
   * `substrat push` and `lint:permissions` read. Given, `registerModule` refuses a module its
   * `modules` leaves out, as the pure host does. The ScopeDO takes the same through
   * `defineScopeDO`'s third argument, since workerd constructs it and no option here reaches it.
   */
  permissions?: DeclaredPermissions;
  /**
   * **There is deliberately no `clock` here** (#956), and the absence is the fact.
   *
   * The pure adapter takes one (`SqliteScopeHostOptions.clock`): it is what
   * `ctx.now()` reads AND, since #1160, what the host judges elapsed time
   * against — tuple expiry, session expiry, entitlement expiry, schedule
   * cadence, a migration's `applied_at`. This host cannot offer the same option,
   * and the reason is that the elapsed-time reads split across a boundary an
   * options bag cannot cross:
   *
   *   - **Coordinator-side, and therefore reachable.** `resolveImpersonation`
   *     (`assertSessionUsable(record, new Date()…)`) and `runDueSchedules`
   *     (`const now = Date.now()`, compared against each schedule's cadence) run
   *     in this class. A `clock` option would reach both.
   *   - **DO-local, and therefore not.** `ctx.now()` (`scope-do.ts`, the `at`
   *     read once per invocation), the permission checker's tuple expiry
   *     (`checker.ts`, `now: () => new Date().toISOString()`), `systemScheduleState`,
   *     and the projected-entitlement reads. The ScopeDO is constructed by
   *     **workerd**, not by this class, which only ever holds a stub.
   *
   * So the honest option is not "a clock that works" but "a clock that moves
   * *some* of the host's judgements" — and that is worse than none. It would
   * carry the pure adapter's name and signature while silently disagreeing with
   * it on the one judgement the contract suite tests: a grant lapsing. `never`
   * makes a mistaken `clock:` a compile error rather than that.
   *
   * What this costs, stated rather than hidden: expiry-dependent behaviour is
   * held to the contract on the SQLite host only. `grantExpiryContractSuite`
   * (`packages/contract-tests/src/grant-expiry-suite.ts`) advances a
   * `manualClock` past a grant's `expiresAt` and asserts the denial; it mounts
   * on `adapter-sqlite` and NOT here, and its header carries the same reasoning
   * plus the two alternatives that were rejected. Both hosts run the same
   * predicate (`expires_at IS NULL OR expires_at > ?`); what differs is that on
   * one of them the transition can be reached without waiting for it.
   *
   * The day the ScopeDO can take a clock, this comment and that suite's mount
   * are the whole change.
   */
  clock?: never;
}

/**
 * K-3's refusal of a (tenant, scope) pair the host does not hold — the same answer for a scope that
 * does not exist and for one of another tenant (#1718), in one wording.
 */
/** How many times a pre-promote snapshot starts again on a source written under it, as a carry does (#2450). */
const SNAPSHOT_ATTEMPTS = 3;

/** How many change batches a snapshot catches up on before it starts again (#2450), as a carry does. */
const SNAPSHOT_CATCH_UP_BATCHES = 50;

const unknownScopeForTenant = (tenantId: string, scopeId: string) =>
  substratError('not_found', unknownScopeRefusal(tenantId, scopeId));

/**
 * #2035: the line a CP-less host writes when a door refuses a scope whose tenant is not recorded —
 * no receipt and no role rows. The caller gets the foreign pair's refusal unchanged, so this line is
 * the only place an operator tells a scope that has not converged from a wrong-tenant request.
 * Server-side only, and ids and the door's name only.
 */
const tenantUnrecordedRefusedLine =(tenantId: string, scopeId: string, door: string) => ({
  substrat: 'tenant-unrecorded-refused' as const,
  level: 'warn' as const,
  tenantId,
  scopeId,
  door,
  message: 'refused a scope whose tenant is not recorded; a reconcile, provision or load naming its tenant records it',
});

/** #2430: a delivered connection grant a provision or reconcile did not seat, and why it is reported. */
export interface SkippedConnectionGrant {
  connectionId: string;
  permission: string;
}

/**
 * #2430: the line a host writes when a provision or reconcile skips delivered connection grants that
 * name a key reserved to a system principal here. Ids and keys only.
 */
/**
 * #4857: the connection grants a provision or seat delivered, scope-wide and narrowed together. Absent
 * both, absent: `seatableConnectionGrants` tells "none delivered" from "an empty list".
 */
const deliveredConnectionGrants = (input: {
  connectionGrants?: ProjectedConnectionGrant[];
  connectionEntityGrants?: ProjectedConnectionGrant[];
}): ProjectedConnectionGrant[] | undefined =>
  input.connectionGrants || input.connectionEntityGrants
    ? [...(input.connectionGrants ?? []), ...(input.connectionEntityGrants ?? [])]
    : undefined;

const connectionGrantsSkippedLine = (tenantId: string, scopeId: string, skipped: readonly SkippedConnectionGrant[]) => ({
  substrat: 'connection-grants-skipped' as const,
  level: 'warn' as const,
  tenantId,
  scopeId,
  skipped,
  message: 'delivered connection grants naming a key reserved to a system principal were not seated',
});

/**
 * Refuse to mark a scope a copy unless the request classifies it non-primary (#2005). The
 * classification is the platform directory's; the vertical applies the same `isPrimaryScope` to
 * it, so a primary can be marked only by a request that misstates its lineage, never by default.
 */
/** A vertical's role definitions as a CP-less projection writes them (`applyProjection`'s rows). */
function projectedRoleRows(roles: readonly RoleDefinition[]): LoadRoleRepair['roles'] {
  return roles.map((r) => ({ role_key: r.key, permissions: JSON.stringify(r.permissions), source: r.source, holder: r.holder === 'system' ? 'system' : 'person' }));
}

/** #2555: what a control-plane-full load's second read did: re-projected, or could not (`convergeLoadedProjection`). */
type Reprojected = true | 'refused' | 'failed';

/** #2555: a control-plane-full load whose role set was refused in its unit (`loadProjected`), told apart by identity. */
const loadRoleRefusals = new WeakSet<Error>();

/**
 * #2555: what a refused second read tells staff. The load landed and judged the older set, and the
 * next fan-out, which is not judged (K-55), would write the refused definition over the seats.
 */
const SECOND_READ_REMEDY =
  "The load landed with the roles it judged, and holds only until the next fan-out: take the dump's seats in that role back, or define the role person-held again (K-55)";

/**
 * #2555: a load projection's directory state as one comparable text; its judge is not state. Each
 * list is compared as a set: the directory reads some of them in no fixed order.
 */
function projectionDigest({ judge: _judge, ...state }: LoadProjection): string {
  return JSON.stringify(Object.entries(state).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => JSON.stringify(x)).sort() : v]));
}

function assertCopyLineage(lineage: ScopeLineage): void {
  if (isPrimaryScope(lineage)) {
    throw substratError('conflict', 'mark-copy refused: the directory classifies this scope as primary, not as a copy');
  }
}

/**
 * A control-plane stand-in for a CP-less vertical (scope-local-permissions.md Phase 3).
 * The hot path a served scope actually touches becomes trust-the-upstream:
 *   - `scopeAccessRefusal` / `setMigrationState` → no-op: the router gates the scope's
 *     lifecycle + tenancy from the shared directory, and the vertical does not re-read a
 *     directory it does not have. Its own half of both gates reads the scope's storage
 *     instead (`validateScopeAccess`): the tenant the scope was provisioned for (#2016) and the lifecycle
 *     the platform delivered (#1713).
 *   - `tenantHoldsEntitlement` → true: the SKU was enforced on the shared control plane
 *     at provision (before `provisionInstance`), so a scope that EXISTS here was granted
 *     it upstream — a single-vertical deployment holds its own entitlements by construction.
 *   - `recordAdmin` / `recordAccess` → no-op: the shared control plane owns the audit spine.
 * Every other method throws — the admin directory surface genuinely is unavailable.
 */
/** #2995: a scope's type and parent as one door read them (`ScopeDO.admission` on a CP-less host). */
interface ScopeLinkHeld {
  type?: string;
  parent?: string | null;
}

function nullControlPlane(): ControlPlaneStub {
  const noop = async (): Promise<undefined> => undefined;
  const passthrough: Record<string, (...a: unknown[]) => Promise<unknown>> = {
    scopeAccessRefusal: noop,
    setMigrationState: noop,
    recordAdmin: noop,
    recordAccess: noop,
    tenantHoldsEntitlement: async () => true,
    // #1674, #2029: the switches' record is a DIRECTORY store, and a CP-less host has no
    // directory — the shared control plane that delegates here keeps it. Same posture as
    // `recordAdmin`: nothing to write, nothing recorded to read back.
    recordSwitchedOff: async () => null,
    recordSwitchedOn: async () => null,
    restoreSwitchRecord: noop,
    listSystemSwitches: async () => [],
    switchRecordsOf: async () => [],
    switchedOffByOf: async () => [],
    switchRecordStatesOf: async () => [],
    switchesOwedOf: async () => [],
    clearSwitchOwed: noop,
    // #1823: no tenant tuples here either — the platform reads them and sends `tenantHeld`.
    tenantHeldOf: async () => [],
  };
  const unavailable = (method: string) =>
    new Error(
      `control plane unavailable: '${method}' — this host is scope-local / CP-less ` +
        `(docs/architecture/scope-local-permissions.md, Phase 3)`,
    );
  // A directory write through `reply` (#113) is named for the write it carries, not for `reply`.
  passthrough.reply = async (method: unknown) => {
    throw unavailable(String(method));
  };
  return new Proxy({} as ControlPlaneStub, {
    get: (_t, prop) =>
      typeof prop === 'string' && prop in passthrough
        ? passthrough[prop]
        : async () => {
            throw unavailable(String(prop));
          },
  });
}

/**
 * #1819: the ONE object in a deployment's scope namespace that carries the rewind hold (see
 * "the rewind hold" on `CloudflareScopeHost`). A name no `ScopeId` can parse to, so it is
 * never a scope.
 */
export const SWITCH_HOLDS_NAME = 'substrat:switch-holds';

/**
 * #1819: how long one read of the hold serves a sweep pass. The pass reads the whole hold once
 * (it is normally empty) rather than once per scope, so a scope never rewound costs no RPC.
 */
export const SWITCH_HOLD_SNAPSHOT_MS = 2_000;

/**
 * #1819: how long a rewind waits between writing its hold and rewinding. This is what makes the
 * snapshot safe. The pass reads its snapshot only AFTER the scope's own state read, and re-reads
 * one older than `SWITCH_HOLD_SNAPSHOT_MS`. A state read that met rewound storage therefore
 * finished at least this long after the hold was written, so a snapshot taken before the hold
 * is past its age by then and is re-read. Each side measures a duration on its own clock;
 * nothing compares two clocks. Derived from the snapshot age, never set on its own, so no host
 * can be given a settle that does not outlast its snapshot (`switchHoldSnapshotMs`).
 */
export const switchHoldSettleMs = (snapshotMs: number): number => (snapshotMs * 3) / 2;
export const SWITCH_HOLD_SETTLE_MS = switchHoldSettleMs(SWITCH_HOLD_SNAPSHOT_MS);

/**
 * #1839: how many times a rewind waits again, after its settle, for a row a late OFF added to its
 * claim to be `SWITCH_HOLD_SETTLE_MS` old. The settle argument above holds per ROW, so a row
 * added during the settle needs its own full settle before the rewind arms. Each late OFF can
 * cost up to one more settle; past this many, the rewind is REFUSED rather than armed with a young
 * row, so a switch flapping through the wait cannot hold a rewind forever. See `settleClaim`.
 */
export const SWITCH_HOLD_EXTRA_WAITS = 3;

/**
 * #1819: how long a claim may stay `pending` before a switch move treats it as armed with no
 * doomed instance. A claim is pending from capture until its rewind armed or refused, which is
 * `SWITCH_HOLD_SETTLE_MS` times at most `1 + SWITCH_HOLD_EXTRA_WAITS`, plus a few calls. One still
 * pending long after that belongs to a rewinding request that died in between, and without this
 * bound its hold could never be released. The age is `held_at`, stamped on the hold object's
 * clock, against the releasing host's clock: minutes, not seconds.
 */
export const SWITCH_HOLD_PENDING_MAX_MS = 5 * 60_000;

/**
 * A move the deployment serving the scope applied, or may have, without attesting what the
 * platform needs from it (#2045 Codex r3): the switch fence (`fenced`), or for a tenant-held
 * module's OFF the evaluator that denies a tenant-level grant (`deniesTenantGrants`, #1823).
 *
 * The preflight (`switchTarget`'s `attestFence`) tells a deployment built before the fence apart
 * before anything is recorded or moved. On such a deployment only an ON is refused: the race the
 * fence closes is an older OFF landing after a newer ON, and with every ON refused there is no
 * newer ON to land after, so an OFF goes through unfenced (#2045 follow-up). A kill switch that
 * cannot be pulled until every vertical is re-pushed is the outage the fence must never cause.
 * An unfenced OFF keeps its write-ahead owed mark, so the first re-assert after the vertical is
 * redeployed moves the scope again under the record's fence.
 *
 * This error fires when a deployment that attested the fence answers a move without it — a
 * rollback to an old build between the preflight and the move — or when an ON reaches a
 * deployment without the fence. It is NOT compensated with an opposite move: an unfenced
 * compensation can undo a newer call's switch (Codex r3, finding 2). The call's record and its
 * write-ahead owed mark stay, and the call is refused.
 */
class UnattestedSwitch extends Error {}

/** A fenced move answered without `fenced`: the deployment predates the fence. */
const unfencedMessage = (scopeId: ScopeId): string =>
  `the deployment serving scope ${scopeId} predates the switch fence (#2045): it cannot refuse an older ` +
  `switch call's OFF landing after this ON, so no switch is turned on there. Switching off still works. ` +
  `Redeploy the app, then retry.`;

/**
 * The attachment write's compensation, after its bytes are in the store (#2311). The object
 * is deleted only when the ScopeDO ANSWERED a refusal: `replyOf` turns every DO-side throw
 * into a `failure` value, and the DO does not let a post-commit drain fault become one, so an
 * answered failure means the row did not commit. A rejected call is a transport failure with
 * the commit unknown. A delete there could leave a committed row without its bytes, so the
 * bytes are kept and the error rethrown. If nothing committed, the object is an orphan that
 * no row points at, which the sweep of #2314 is for.
 */
async function compensatingRefusal<T>(
  store: TenantBlobStore,
  key: string,
  call: () => Promise<DoReply<T>>,
): Promise<DoReply<T>> {
  const reply = await call();
  if (reply.failure) await store.delete(key).catch(() => {});
  return reply;
}

/**
 * Ask the scope's write gate before a streamed body is read (#2516). A scope DO from before the
 * verb exists cannot answer it, and a missing answer is never a pass: the call fails closed with a
 * retryable `unavailable` that says to redeploy, rather than skipping the gate and reading the body.
 */
export async function askAttachmentWriteGate(
  stub: Pick<ScopeStubRpc, 'attachmentCheckWriteReply'>,
  entity: EntityRef,
  principal: PrincipalId,
  tenantId: TenantId,
  scopeId: ScopeId,
  connectionId?: string,
): Promise<void> {
  let reply: DoReply<null>;
  try {
    reply = await stub.attachmentCheckWriteReply(entity, principal, tenantId, scopeId, connectionId);
  } catch (err) {
    // By shape, not wording: the scope answers every refusal as data (`replyOf`), so what is
    // THROWN here is a failure of the call itself, and a verb the receiver does not have is a
    // `TypeError` however workerd phrases it. A dropped connection is a plain `Error`, rethrown.
    if (err instanceof TypeError || (err as { name?: unknown } | null)?.name === 'TypeError') {
      throw substratError(
        'unavailable',
        `the deployment serving scope ${scopeId} predates the upload write check (#2516): a streamed upload ` +
          `is refused rather than read unchecked. Redeploy the app, then retry. Nothing was stored.`,
      );
    }
    throw err;
  }
  unwrapReply(reply);
}

/** A tenant-held module's OFF answered without `deniesTenantGrants` (#1823). */
const undeniedMessage = (scopeId: ScopeId, moduleId: string): string =>
  `the deployment serving scope ${scopeId} predates the kill switch's tenant-grant denial (#1823): ` +
  `module '${moduleId}' holds a tenant-level grant that its OFF would leave authorizing there. ` +
  `Redeploy the app, then retry.`;

/**
 * The attachment bucket a host resolves when it was handed no resolver (#1995): the
 * platform's per-tenant binding, read off this script's own env, named by the one shared
 * encoding (`blobStoreBindingName`) for the tenant the caller passed in.
 */
function ambientRecord(): Record<string, unknown> {
  return ambientEnv as unknown as Record<string, unknown>;
}

function ambientBinding(name: string): unknown {
  return ambientRecord()[name] ?? null;
}

function ambientAttachmentBucket(tenantId: string): unknown {
  return ambientBinding(blobStoreBindingName(ATTACHMENT_BLOB_BINDING, tenantId));
}

interface ScopeStoreNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): { fetch(input: RequestInfo, init?: RequestInit): Promise<Response> };
}

/**
 * One store call over an object's fetch, for the vertical's door and the platform's reserved
 * calls alike. A body that is not JSON, or a `{ result }` on a non-2xx, is the store's failure,
 * answered as a bad envelope.
 */
function storeObjectSend(object: ReturnType<ScopeStoreNamespace['get']>, actor: 'app' | 'platform'): (request: StoreRequest) => Promise<unknown> {
  return async (request) => {
    const response = await object.fetch('https://scope-store/', {
      method: 'POST',
      // K-67: who the call acts for, as a store entry hands a verified version 2 call's actor: the app
      // for its own host's call, the platform for a reserved operation. Never a person here, since no
      // router verified one. A driver that ties sessions to an actor reads it the same on every path.
      headers: { 'content-type': 'application/json', [SCOPE_STORE_ACTOR_HEADER]: actor },
      body: JSON.stringify(request),
    });
    // The same judgement the router makes on the platform hop (#2810).
    const answer = storeAnswerOf(response.status, await response.json().catch(() => undefined));
    if (!answer) throw new StoreError({ code: PLATFORM_STORE_CODE.badEnvelope, status: 502 });
    return answer;
  };
}

function isScopeStoreNamespace(value: unknown): value is ScopeStoreNamespace {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'idFromName') === 'function' &&
    typeof Reflect.get(value, 'get') === 'function'
  );
}

const SCOPE_STORE_BINDING_PREFIX = `${PLATFORM_BINDING_PREFIX}STORE_`;

/**
 * `platform` unless this host was handed another way to reach a store (#2288): a
 * non-empty `runners` list (in-process), or `transport: 'binding'`, which is the only
 * thing that reads an ambient `SUBSTRAT_STORE_*` namespace. A control plane does not
 * change the answer: whoever wants the direct namespace says so. An explicit
 * `'platform'` beside runners is refused, since the runners would never be used.
 */
function scopeStoreTransportOf(options: CloudflareScopeHostOptions): 'platform' | 'binding' {
  const runners = options.scopeStores?.runners?.length ?? 0;
  const transport = options.scopeStores?.transport;
  if (transport === 'platform' && runners > 0) {
    throw substratError('validation_failed', "scopeStores: transport 'platform' takes no runners; they would never be used");
  }
  if (transport) return transport;
  return runners > 0 ? 'binding' : 'platform';
}

/** Bindings this script declares by having a `SUBSTRAT_STORE_*` namespace. */
function ambientScopeStoreBindings(): string[] {
  const names: string[] = [];
  const env = ambientRecord();
  for (const key of Object.keys(env)) {
    if (!key.startsWith(SCOPE_STORE_BINDING_PREFIX)) continue;
    const binding = key.slice(SCOPE_STORE_BINDING_PREFIX.length);
    if (!/^[A-Z][A-Z0-9_]*$/.test(binding)) continue;
    if (!isScopeStoreNamespace(Reflect.get(env, key))) continue;
    names.push(binding);
  }
  return names;
}

/**
 * #1834: what a door's gate read: the subject's state, the instance, the hold. A module's (the
 * system door) or, since #2029, a peer vertical's (the peer door).
 */
interface SubjectDoorGate {
  state: SystemScheduleState;
  /** The scope instance that answered the state read; every call through the door is pinned to it. */
  instance: string;
  /** The rewind hold keeps the subject off (#1819). Not consulted for a subject already `off`. */
  held: boolean;
  /** The hold could not be read; the gate failed open, as `switchHeld` documents. */
  error?: string;
}

/**
 * #1834: an opened door. `through` runs one call gated and pinned (`openDoor`). `kind` and `key`
 * name the subject: a module (`system`, the system door) or a peer vertical (`peer`, #2029).
 */
interface SubjectDoor {
  kind: SwitchKind;
  key: string;
  /** `call` answers the DO's `SystemDoorMoved` when the pin missed; anything else is its answer. */
  through<T>(call: (instance: string) => Promise<T | SystemDoorMoved>): Promise<T>;
}

/**
 * #2029: scope instances whose door has read the rewind hold and found NO claim on the scope at
 * all, so their doors skip the hold read for the rest of the instance's life. Isolate-wide, because
 * a host lives for one request: without it, every peer call would read the deployment's one hold
 * object — an extra hop, on a single object, on the hot path of every scope never rewound.
 *
 * Safe because claims are only ever added for storage a LATER instance serves. A rewind writes its
 * claim before it arms, and arming restarts the scope, so its rewound storage is always served by a
 * new instance with a new id, which reads the hold afresh (`SWITCH_HOLD_SETTLE_MS` puts every row of
 * the claim before that instance existed). A join (`switchHoldJoin`) goes into a rewind's claim too,
 * so into that same later instance. An instance that read no claim therefore never gains one; claims
 * only leave it, by a switch move. Only a GOOD read is remembered: a read that failed open is not.
 * Bounded: past `CLEAR_SCOPE_INSTANCES_MAX` it is emptied, which costs a re-read, nothing else.
 */
const CLEAR_SCOPE_INSTANCES = new Set<string>();
const CLEAR_SCOPE_INSTANCES_MAX = 10_000;
const rememberClearInstance = (key: string): void => {
  if (CLEAR_SCOPE_INSTANCES.size >= CLEAR_SCOPE_INSTANCES_MAX) CLEAR_SCOPE_INSTANCES.clear();
  CLEAR_SCOPE_INSTANCES.add(key);
};

/**
 * #2045: a carry's fences, by tuple subject (`RecordedOffCarry.fences`): for each recorded-off
 * subject, the operation id of the call the record holds.
 */
const switchFencesCarried = (
  kinds: [SwitchKind, { keys: readonly string[]; fences: ReadonlyMap<string, string> }][],
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [kind, { keys, fences }] of kinds) {
    for (const key of keys) {
      const fence = fences.get(key);
      if (fence !== undefined) out[switchSubjectOf(kind, key)] = fence;
    }
  }
  return out;
};

/** #2029: how a door's refusals and a re-assert's name each kind of subject. */
const DOOR_WORDS = {
  system: { what: (key: string) => `module '${key}'`, door: 'system door', switchName: 'schedule', switched: 'schedules' },
  peer: { what: (key: string) => `peer app '${key}'`, door: 'peer door', switchName: 'peer', switched: 'peers' },
} as const satisfies Record<SwitchKind, { what(key: string): string; door: string; switchName: string; switched: string }>;

/** #2029: the rewind hold's key for one subject — a module's id, bare as #1819 stored it, or `vertical:<slug>`. */
const holdKeyOf = (kind: SwitchKind, key: string): string => (kind === 'system' ? key : peerSubjectRef(key));

/** #2541, #2544: a vertical-side read's answer, or the refusal when the scope's own object said it holds nothing (`null`). */
function heldOrRefused<T>(scopeId: ScopeId, answer: T | null): T {
  if (answer === null) throw substratError('conflict', scopeNotHeldRefusal(scopeId));
  return answer;
}

/** #1819: one rewind's claim on one held module, as the hold object stores it. */
export interface SwitchHoldClaim {
  claimId: string;
  moduleId: string;
  /** `pending` from capture until the rewind armed; `armed` once it did (or may have). */
  state: 'pending' | 'armed';
  /** The scope instance the rewind armed, whose writes the restart discards; null if none. */
  doomed: string | null;
  heldAt: string;
}

/** K-74, G and H (#3473): {@link CloudflareScopeHost.brokerRetirementVerdict}. */
export type BrokerRetirementVerdict = 'exempt' | 'unreadable' | 'withoutBroker' | 'withoutSweepHandOff' | 'leaves';

export class CloudflareScopeHost implements ScopeHost {
  readonly admin: HostAdmin;

  private readonly scopeNs: DurableObjectNamespace;
  /** Track B: the supervisor class beside the object form, or undefined (`supervisedScope`). */
  private readonly supervisedNs: DurableObjectNamespace | undefined;
  /** Track B: whether a scope nobody holds yet starts in a facet (`newScopes`). */
  private readonly newScopesSupervised: boolean;
  private readonly scopeStoreRunners: Map<string, ScopeStoreRunner>;
  private readonly scopeStoreVertical?: string;
  private readonly scopeStoreLifecycle: ScopeStoreLifecycle;
  private readonly scopeStoreDrivers: Readonly<Record<string, string>>;
  private readonly scopeStoreTransport: 'platform' | 'binding';
  private readonly cp: ControlPlaneStub;
  private readonly servicePrincipals: CloudflareScopeHostOptions['servicePrincipals'];

  /** No control plane bound — `this.cp` is the throwing null object (Phase 3, CP-less). */
  private readonly cpLess: boolean;
  /** `CloudflareScopeHostOptions.scheduleClaimMs`. */
  private readonly scheduleClaimMs: number;
  private readonly connectionsEnding: { hook: BeforeConnectionsEnd | undefined; ms: number };
  /** Project + evaluate permissions scope-locally (scope-local-permissions.md). */
  private readonly scopeLocalPermissions: boolean;
  /** `projectsVerticals`, or undefined for every scope. */
  private readonly projectsVerticals: ReadonlySet<string> | undefined;

  // Registration-mechanics bookkeeping (validation only — the DO executes).
  // Code-time, derived from the bundled modules, NOT durable directory state.
  private readonly moduleIds = new Set<string>();
  /** #2430: what a registered module declares `holder: 'system'` — `assignRole`'s refusal reads it. */
  private readonly reservedKeys = new Set<string>();
  /** #2447: every key a registered or listed module declares, marked or not — a role definition reads it. */
  private readonly declaredKeys = new Set<string>();
  /** #2430: the declared permission surface `registerModule` holds each module to, when given. */
  private readonly permissions: DeclaredPermissions | undefined;
  /**
   * #2993 part 3: the modules each declared scope type runs, from `permissions`. Undeclared: one
   * `home` type running every module, and this host neither reads nor asks any scope's type.
   */
  private readonly scopeTypePlan: ScopeTypePlan;
  /**
   * #1705: this deployment's cross-vertical declarations. The DO holds the handlers and makes
   * every decision. The coordinator keeps its own copy for two reasons: registration refuses
   * bad wiring at the same point as the pure host, and `importState` can answer "imports
   * nothing" without waking a DO.
   */
  private readonly crossVertical = new CrossVerticalRegistry();
  /** Module id → its declared recurring schedules (#383), for `registeredSchedules`/`runDueSchedules`. */
  private readonly moduleSchedules = new Map<string, ScheduleSpec[]>();
  /** #3752: the keys each module's declared jobs hold as its system principal (`jobSystemKeysOf`). */
  private readonly moduleSystemKeys = new Map<string, readonly string[]>();
  /** #3823: the keys each module's declared jobs hold (`jobSystemKeysOf`), which every drive seats (`jobKeySeats`). */
  private readonly moduleJobKeys = new Map<string, readonly string[]>();
  /** D-94: each registered module's `offers`, as declared, for `answerPlatformContractLocal`. */
  private readonly moduleOffers: { id: string; offers: readonly OfferSpec[] }[] = [];
  /** #1706: every registered module's `peers`, as declared — read as one union per peer. */
  private readonly peerSources: { moduleId: string; peers?: readonly PeerSpec[] }[] = [];
  /** #1232: declared freshness per module. Registered UNCONDITIONALLY — the schedule
   *  map is only populated for modules WITH schedules, and hanging freshness off it
   *  would drop a freshness-only module at registration. */
  private readonly moduleFreshness = new Map<string, FreshnessSpec[]>();
  /** Registered (module, version) pairs — the frontier `schemaVersion` counts toward (§5.3, #49). */
  private migrationTotal = 0;
  private readonly operations = new Set<string>();
  /** D-90: the operations declared to only read, for `servesQuery`. */
  private readonly queries = new Set<string>();
  private readonly predicateNames = new Map<string, string>(); // name → module
  /** Executor id → {eventType, handler} (K-22 §4.2). Coordinator-side, not in the DO. */
  private readonly secretBox: SecretBox;
  /** #3464: the canary mode `secretBox` was guarded with, which its preflight reports. */
  private readonly secretBoxCanaryMode: SecretBoxCanaryMode;
  private readonly fetchImpl: FetchLike;
  private readonly streamIdleMs: number | undefined;
  private readonly connectorCalls: ConnectorCallRecorder;
  /** The live D1 client for per-tenant stores (#301); undefined ⇒ refuse loudly. */
  private readonly tenantStores?: D1TenantStores;
  /** The live R2 client for per-tenant blob stores (#473); undefined ⇒ refuse loudly. */
  private readonly blobStores?: R2BlobStores;
  /** Worker-side attachment-bucket resolver (#473); the ambient per-tenant binding unless overridden (#1995). */
  private readonly attachmentBuckets: (tenantId: string) => unknown | null | Promise<unknown | null>;
  private readonly orphanSweepClock: () => string;
  /** The parsers attachment text is extracted with (K-43); the host's own, never imported here. */
  private readonly attachmentExtractors: readonly AttachmentExtractor[];
  /** D-85 (#3752): `CloudflareScopeHostOptions.containerPasses`. */
  private readonly containerPasses: ContainerPassLauncher | undefined;
  private readonly attachmentTextBounds: AttachmentTextBounds;
  private readonly executors = new Map<string, RegisteredEffector>();
  /**
   * `<moduleId>/<job>` → the pass body and its default step policy (#1577). Host
   * code like `executors`, and keyed the way a run row is: the coalescing key's
   * first two thirds, so a run read off the DO finds its handler by the columns it
   * already carries. The HANDLER stays on the coordinator — it holds credentials
   * and calls the internet, which is why the DO never sees it.
   */
  private readonly jobs = new Map<string, JobRegistration>();
  /** D-85: the modules that declare jobs, and every declared job by name (`declaredJobsOf`). */
  private readonly jobDeclarers: { manifest: ModuleManifest; jobs: JobDeclarations }[] = [];
  private declaredJobs: ReadonlyMap<string, DeclaredJob> = new Map();
  /**
   * The event an executor is effecting, stamped onto the admin rows it writes (K-22). Like
   * `onBehalfOf`, only ever set on a VIEW (`causedByView`, or `attributed` with a
   * `causedBy`), never on the host: a field set around the handler's `await` stamped every
   * admin call the host served meanwhile — a staff call included — with that event (#2055).
   */
  private readonly causedBy: string | null = null;
  /**
   * The person the actor acted for (#977). Never set on the host itself: only an
   * `attributed(…)` view answers it, so it cannot leak between requests.
   */
  private readonly onBehalfOf: OnBehalfOf | null = null;
  /** `CloudflareScopeHostOptions.publishLoginTeams`. */
  private readonly publishLoginTeams: boolean;
  /** K-82: `CloudflareScopeHostOptions.ownRoles`. */
  private readonly ownRoles: boolean;
  /** #1343 2b: `CloudflareScopeHostOptions.declaredEntitlements`, judged at construction. */
  private readonly declaredEntitlements: DeclaredEntitlementSource | undefined;
  /** K-73: the summary the actor's reads are folded into, if one is open (`summarizeAccess`). */
  private readonly accessSummary: AccessSummarySlot;
  private readonly withdrawn = new Map<string, string>(); // operation → module
  /** Operation → who binds it (module, SKU flag, its declared schedules) — the §4.3 gate's
   *  input, resolved per invoke by the kernel's `requiredEntitlementFor` (#1654). */
  private readonly operationEntitlement = new Map<string, OperationEntitlement>();
  /** #574: remote connector write-back for scopes served by another deployment. */
  private readonly connectorDelegation?: ConnectorDelegation;
  /** #1334: the Tier-2 drain's reach into the deployment serving a scope. */
  private readonly eventDrainDelegation?: EventDrainDelegation;
  /** #1666: the schedule kill switch's reach into the deployment serving a scope. */
  private readonly systemSwitchDelegation?: SystemSwitchDelegation;
  /** #1713: the lifecycle's reach into the deployment serving a scope. */
  private readonly lifecycleDelegation?: LifecycleDelegation;
  private readonly lifecycleRetryOwner?: LifecycleRetryOwner;
  /** #1706: the peer kill switch's reach into the deployment serving a scope. */
  private readonly peerSwitchDelegation?: PeerSwitchDelegation;
  /** #1705 PR 3: the replay lever's reach into the deployment serving a consumer scope. */
  private readonly importCursorDelegation?: ImportCursorDelegation;
  private readonly capabilityDelegation?: CapabilityDelegation;
  private readonly entityGrantDelegation?: EntityGrantDelegation;
  /**
   * #1819: the last read of the rewind hold, and when it was taken (before the read went out).
   * Per instance, so per pass: the host is built per request, and never outlives one.
   */
  private holdSnapshot: { at: number; held: Set<string>; scopes: Set<string>; good: boolean } | null = null;
  /**
   * #1819: the hold read in flight, and when it went out. The sweepers run up to eight scopes
   * at once on one host, and each can find the snapshot missing or old at the same moment; they
   * join this one read rather than each sending their own.
   */
  private holdRefresh: { at: number; done: Promise<{ error?: string }> } | null = null;
  /** #1819: `SWITCH_HOLD_SNAPSHOT_MS` and `SWITCH_HOLD_SETTLE_MS`, unless `switchHoldSnapshotMs` is given. */
  private readonly holdSnapshotMs: number;
  private readonly holdSettleMs: number;

  /**
   * MUST be constructed per request. Never cache an instance across requests.
   *
   * The stub below is a Durable Object stub, which is an I/O object owned by the
   * request that created it — reusing one throws "Cannot perform I/O on behalf of a
   * different request". Every worker in this repo rebuilds the host per request
   * (`hostFor(env)`), which is what makes this safe, and it is the only thing that
   * does. The router learned this the expensive way: it memoised a resolver that
   * closed over a stub, the first request after each cold start succeeded, and every
   * request after that returned 1101 in production.
   */
  constructor(options: CloudflareScopeHostOptions) {
    this.servicePrincipals = options.servicePrincipals;
    this.publishLoginTeams = options.publishLoginTeams === true;
    this.ownRoles = options.ownRoles === true;
    this.declaredEntitlements = options.declaredEntitlements
      ? declaredEntitlementSource(options.declaredEntitlements.keys, options.declaredEntitlements.when ?? (() => true))
      : undefined;
    this.accessSummary = options.accessSummary ?? new AccessSummarySlot();
    this.permissions = options.permissions;
    this.scopeTypePlan = scopeTypePlanOf(options.permissions);
    // #2430: what the declared surface reserves holds here too, whatever is registered under its ids.
    for (const m of options.permissions?.modules ?? []) {
      noteReservedKeys(this.reservedKeys, m.manifest);
      noteDeclaredKeys(this.declaredKeys, m.manifest);
    }
    this.secretBox = options.secretBox ?? unconfiguredSecretBox;
    this.secretBoxCanaryMode = options.secretBoxCanary ?? 'off';
    this.tenantStores = options.tenantStores;
    this.blobStores = options.blobStores;
    this.attachmentBuckets = options.attachmentBuckets ?? ambientAttachmentBucket;
    this.orphanSweepClock = options.orphanSweepClock ?? (() => new Date().toISOString());
    assertAttachmentExtractors(options.attachmentExtractors ?? []);
    this.attachmentExtractors = options.attachmentExtractors ?? [];
    this.containerPasses = options.containerPasses;
    this.attachmentTextBounds = resolveAttachmentTextBounds(options.attachmentTextBounds);
    // #2498: whatever fetch is injected, a sized stream body reaches it converted (`fetchLikeOf`).
    this.fetchImpl = fetchLikeOf(options.fetch ?? globalFetch);
    this.streamIdleMs = options.streamIdleTimeoutMs;
    this.holdSnapshotMs = options.switchHoldSnapshotMs ?? SWITCH_HOLD_SNAPSHOT_MS;
    // NaN or Infinity never expires a snapshot; zero or less settles for nothing.
    if (!Number.isFinite(this.holdSnapshotMs) || this.holdSnapshotMs <= 0) {
      throw new RangeError(`switchHoldSnapshotMs must be a positive, finite number of milliseconds, got ${this.holdSnapshotMs}`);
    }
    this.holdSettleMs = switchHoldSettleMs(this.holdSnapshotMs);
    this.connectorCalls = options.connectorCalls ?? noopConnectorCallRecorder;
    this.scopeLocalPermissions = options.scopeLocalPermissions ?? false;
    this.projectsVerticals = options.projectsVerticals ? new Set(options.projectsVerticals) : undefined;
    this.scopeNs = options.scope;
    this.supervisedNs = options.supervisedScope;
    this.newScopesSupervised = options.newScopes === 'supervised';
    if (this.newScopesSupervised && !this.supervisedNs) {
      throw new Error("newScopes: 'supervised' needs the scope supervisor class beside the object form (option supervisedScope)");
    }
    this.scopeStoreVertical = options.scopeStores?.vertical;
    this.scopeStoreDrivers = options.scopeStores?.drivers ?? {};
    this.scopeStoreTransport = scopeStoreTransportOf(options);
    this.scopeStoreRunners = scopeStoreRunnersOf(options.scopeStores);
    this.scopeStoreLifecycle = scopeStoreLifecycleOf(this.scopeStoreRunners);
    this.cpLess = !options.controlPlane;
    this.scheduleClaimMs = options.scheduleClaimMs ?? SCHEDULE_CLAIM_MS;
    this.connectionsEnding = { hook: options.beforeConnectionsEnd, ms: options.beforeConnectionsEndMs ?? BEFORE_CONNECTIONS_END_MS };
    this.cp = options.controlPlane
      ? (options.controlPlane.get(options.controlPlane.idFromName('control-plane')) as unknown as ControlPlaneStub)
      : nullControlPlane();
    // #3464: guarded after `cp`, which keeps the canary; its records are read at seal time only.
    if (options.secretBox && options.controlPlane) {
      this.secretBox = guardSecretBox(options.secretBox, this.secretBoxCanaryRecords(), this.secretBoxCanaryMode);
    }
    this.connectorDelegation = options.connectorDelegation;
    this.eventDrainDelegation = options.eventDrainDelegation;
    this.systemSwitchDelegation = options.systemSwitchDelegation;
    this.lifecycleDelegation = options.lifecycleDelegation;
    this.lifecycleRetryOwner = options.lifecycleRetryOwner;
    this.peerSwitchDelegation = options.peerSwitchDelegation;
    this.importCursorDelegation = options.importCursorDelegation;
    this.capabilityDelegation = options.capabilityDelegation;
    this.entityGrantDelegation = options.entityGrantDelegation;
    this.admin = this.buildAdmin();
  }

  // -- registration mechanics (validation only) -----------------------------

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
      provider: options?.provider ?? id,
    });
  }


  /**
   * Build the context a connector runs with. Tenant and vertical are AMBIENT —
   * taken from the event's scope, never from an argument — so a connector cannot
   * reach a credential another vertical connected even by accident.
   */
  private async connectorContext(
    tenantId: TenantId,
    scopeId: ScopeId,
    timeoutMs: number,
    /** The delivery this context is FOR (#726) — the dispatch capability's whole basis. */
    eventId: string,
  ): Promise<ConnectorContext> {
    const scope = await this.cp.getScopeRecord(tenantId, scopeId);
    const vertical = scope?.vertical ?? null;
    const admin = this.admin;
    // #2518: the call under `timeoutMs`, a streamed body under the idle window instead.
    const fetchImpl = deadlineFetch(this.fetchImpl, timeoutMs, { idleMs: this.streamIdleMs });
    return {
      admin,
      tenantId,
      scopeId,
      vertical: vertical ?? '',
      connection: async (provider: string, options?: { own?: boolean }) => {
        if (!vertical) {
          throw new Error(
            `scope ${scopeId} is bound to no app, so it has no connection namespace — ` +
              `provision it with an app before using connectors`,
          );
        }
        // #3530 step 6: `own` opens this scope's own connection, and never the tenant's.
        const open = options?.own
          ? await admin.openConnection(tenantId, vertical, provider, undefined, scopeId, { recorded: true })
          : await admin.openConnection(tenantId, vertical, provider);
        if (!open) {
          throw new Error(
            options?.own
              ? `scope ${scopeId} owns no live '${provider}' connection, and a dispatch held to its own opens no other`
              : `no live '${provider}' connection for tenant ${tenantId} / app '${vertical}'`,
          );
        }
        const network = open.recorded ? recordedConnectorFetch(open.recorded, provider) : fetchImpl;
        return {
          ...open,
          // The outbound read (#711), on THIS connection — authorized as the
          // credential the handler actually opened, so it cannot drift from it.
          //
          // No reentrancy hazard here: a connector runs on the COORDINATOR, never
          // inside the ScopeDO, so this is an ordinary RPC. What it does need is the
          // delegated read verb when the serving deployment is elsewhere (#574) —
          // the control plane holds the directory and the credential but not the
          // vertical's R2, so the bytes come back over the seam.
          // #726 gap 1: this connection's live grants IN THIS SCOPE, so a connector can
          // assert its preconditions at the top of a dispatch rather than meeting a
          // missing grant as a refusal several calls later.
          grants: async () =>
            (await this.connectionGrantsInScope(tenantId, scopeId))
              .filter((g) => g.connectionId === open.id)
              .map((g) => g.permission),
          openAttachment: async (attachmentId: string) =>
            (await this.getConnectorAttachments(open.id, scopeId, { eventId }, { tenantId })).open(attachmentId),
          openAttachmentStream: async (attachmentId: string) =>
            (await this.getConnectorAttachments(open.id, scopeId, { eventId }, { tenantId })).openStream(attachmentId),
          // #687: open a cell the scope sealed TO this connection. The keyId-indexed
          // map goes in, never out — a connector receives the plaintext of one cell,
          // not a private key it could mislay. Retired keys are in the map too, so a
          // request pending across a rotation still opens.
          unseal: async (sealed) => openSealed(await this.openSealingKeys(open.id, tenantId), sealed),
          fetch: async (input, init) => {
            // #1691: timed where the call is made, so the data point carries a duration.
            const started = Date.now();
            try {
              const res = await network(input, init);
              await admin.recordConnectionUse(
                open.id,
                settleConnectionUse(provider, Date.now() - started, { response: res }),
                { tenantId },
              );
              return res;
            } catch (err) {
              await admin.recordConnectionUse(
                open.id,
                settleConnectionUse(provider, Date.now() - started, { error: err }),
                { tenantId },
              );
              throw err;
            }
          },
        };
      },
    };
  }

  /**
   * #1184: the scope reads an executor's handler may make. Plain RPCs to the ScopeDO: the
   * handler runs here on the coordinator, after the DO's own task has returned.
   */
  private executorScope(tenantId: TenantId, scopeId: ScopeId): ExecutorScope {
    const stub = this.scopeStub(scopeId);
    return {
      history: async (entity, page) =>
        stub.entityHistory({ entityType: entity.entityType, entityId: entity.entityId, limit: page?.limit, cursor: page?.cursor }),
      covers: async (principal, roleKey, level) => {
        const bound = await stub.canAssignFor(tenantId, scopeId, principalId.parse(principal), roleKey, level === 'tenant');
        if (!bound) throw unknownRoleError(roleKey);
        return coverage.parse(bound);
      },
      // K-82: the scope's own task; the scope answers `notOwn` when its class does not declare it.
      applyScopeMembership: (change) => stub.applyScopeMembershipFor(tenantId, scopeId, change),
      // K-82's rollback copy: the roles and the position, read in one task of the scope.
      scopeMembershipOf: (principal) => stub.scopeMembershipStateFor(tenantId, scopeId, principal),
    };
  }

  /** K-82: whether a membership executor may be mounted here at `level: 'scope'` (`ownRoles`). */
  declaresOwnRoles(): boolean {
    return this.ownRoles;
  }

  /**
   * Drain this scope's outbox into the registered executors (K-22 §4.2).
   *
   * Runs on the coordinator because executors act through `HostAdmin`, which the
   * ScopeDO cannot reach. Prompt: called inline after the operation returns, so the
   * common case completes inside the request.
   *
   * **Failure is contained here (#100).** A throwing handler used to escape
   * `invoke()` after the scope had already committed, reporting an error for work
   * that succeeded. It now records a failed attempt, backs off, dead-letters at
   * `maxAttempts`, and isolates each event and each executor so one poison
   * delivery cannot wedge the ones behind it. At-least-once still requires
   * idempotent handlers.
   */
  private async drainExecutors(
    tenantId: TenantId,
    scopeId: ScopeId,
    /**
     * #1525: the call this drain pass is running in, or null.
     *
     * The coordinator is the ONLY side that knows. Executors run here, not in the DO,
     * so by the time the journal RPC arrives the DO's queued body has returned and its
     * own `invocationId` field reads null — an ambient read there would record "no
     * call" for every attempt an operation's own tail made.
     */
    invocationId: string | null,
    /** #1184: what each attempt did, for the emitting call's `onExecutorOutcomes`. */
    outcomes?: ExecutorOutcome[],
    /** K-69: the pass leaves this scope's retries to its alarm where the scope agrees (`drainDue`). */
    alarmRunsRetries = false,
    /** K-69, K-74: the scope's own alarm is draining (`drainDue`'s `alarmFirstAttempts`). */
    alarmDrain = false,
  ): Promise<ExecutorDrainReport> {
    const report: ExecutorDrainReport = {
      attempted: 0,
      delivered: 0,
      retrying: 0,
      deadLettered: 0,
      routedToPlatform: 0,
    };
    // K-69: a pass leaving the retries to the scope's alarm, on a host with no delivery: nothing of it is the pass's.
    if (this.executors.size === 0) return alarmRunsRetries && !alarmDrain ? { ...report, alarmOwned: true } : report;
    // #1901: one line per attempt, capped per pass. Written on the coordinator, where the
    // attempt runs — the DO only journals it.
    const lines = asyncLinePass();
    try {
      await this.drainExecutorsPass(tenantId, scopeId, invocationId, report, lines, outcomes, alarmRunsRetries, alarmDrain);
    } finally {
      lines.end();
    }
    return report;
  }

  private async drainExecutorsPass(
    tenantId: TenantId,
    scopeId: ScopeId,
    invocationId: string | null,
    report: ExecutorDrainReport,
    lines: AsyncLinePass,
    outcomes: ExecutorOutcome[] | undefined,
    alarmRunsRetries = false,
    alarmDrain = false,
  ): Promise<void> {
    const stub = this.scopeStub(scopeId);
    const scope = this.executorScope(tenantId, scopeId);
    // #2005: a non-primary scope (a fork, a snapshot, a preview of either kind) causes no
    // outbound effects, so its deliveries are journaled terminal with the reason and no
    // handler runs (`isInertScope`). A CP-less host's connector deliveries are the exception:
    // they are routed, and the drain decides (below). Asked on the first due event, once per
    // pass: most passes have none, and the directory is one global object.
    let inert: Promise<boolean> | undefined;
    const isInert = (): Promise<boolean> => (inert ??= this.isInertScope(tenantId, scopeId));
    // A suspension can land after `assertLive`, or between two deliveries. A live
    // verdict is never cached across this pass: each pending event meets the current
    // directory or, on a CP-less host, the scope's delivered lifecycle.
    const isHeld = async (): Promise<boolean> => this.cpLess
      ? this.lifecycleHeld(scopeId)
      : (await this.cp.scopeAccessRefusal(tenantId, scopeId)) !== null;
    // #3365: set at the first delivery that finds the scope's routed-delivery room full. Every
    // later connector delivery in this pass would meet the same answer, each a round trip that
    // records nothing, so routing stops for the pass and the drain the report asks for makes room.
    let roomFull = false;
    // K-69: whether every delivery's retries and first attempts were the scope's alarm's (`alarmOwned`).
    let alarmOwned = alarmRunsRetries && !alarmDrain;
    drain: for (const [id, executor] of this.executors) {
      if (roomFull && executor.kind === 'connector' && this.cpLess) {
        alarmOwned = false;
        continue;
      }
      const deliveryId = `executor:${id}`;
      // K-69: with `alarmRunsRetries`, the scope reads first attempts only where its alarm drains its
      // retries (`retriesOnAlarm` in the answer); the scope decides, so this drain asks no more of it.
      // K-69, K-74: the scope's own alarm says so, and the scope then reads first attempts past their grace only.
      const { events, undecodable, firstAttemptsOnAlarm, overdue } = alarmDrain
        ? await stub.pendingExecutorDeliveries(deliveryId, executor.eventType, alarmRunsRetries, true)
        : await stub.pendingExecutorDeliveries(deliveryId, executor.eventType, alarmRunsRetries);
      if (firstAttemptsOnAlarm !== true) alarmOwned = false;
      // K-69: an attempt that was due with no alarm for it, which this read re-armed.
      if (overdue === true) report.overdue = (report.overdue ?? 0) + 1;
      // #1636: an event the DO could not decode is dead-lettered for this executor at once,
      // and its handler never sees it. Terminal on the FIRST failure, unlike a handler's:
      // the decode is pure, so a retry cannot succeed. The rows behind it are delivered
      // below — the decode used to throw the whole list, on every pass.
      // #1901: an attempt's line. The attempt number is the one the journal is about to record.
      const unitOf = (eventId: string, attempt: number) => ({
        kind: 'consumer' as const,
        tenantId,
        scopeId,
        invocationId: asyncInvocationId(invocationId),
        operation: deliveryId,
        eventType: executor.eventType,
        eventId,
        attempt,
        startedAt: Date.now(),
      });
      const outcomeOf = (event: DomainEvent, outcome: ExecutorOutcome['outcome'], error?: unknown): void => {
        outcomes?.push(executorOutcomeOf(id, event, outcome, error));
      };
      for (const bad of undecodable) {
        if (await isHeld()) {
          report.lifecycleHeld = true;
          break drain;
        }
        report.attempted += 1;
        const attempt = await stub.recordExecutorAttempt(bad.eventId, deliveryId, bad.error, null, invocationId);
        report.deadLettered += 1;
        lines.write({ ...unitOf(bad.eventId, attempt), outcome: 'dead-lettered' });
      }
      for (const event of events) {
        if (await isHeld()) {
          report.lifecycleHeld = true;
          break drain;
        }
        report.attempted += 1;
        const startedAt = Date.now();
        // D-93, #3530 step 6: a CP-less host's connector delivery is routed in any case, and the
        // platform drain decides whether a copy's is inert, by the directory's `connectionReach` (the
        // rule every connection door asks): a named environment given connections of its own, or
        // answered from its recordings, is a copy this host cannot tell from a fork. Routing runs no
        // handler here, so nothing leaves the scope on this host's word.
        if (!(executor.kind === 'connector' && this.cpLess) && (await isInert())) {
          // No next attempt, like an undecodable row: a scope does not become primary.
          const attempt = await stub.recordExecutorAttempt(event.id, deliveryId, INERT_SCOPE_REASON, null, invocationId);
          report.inert = (report.inert ?? 0) + 1;
          outcomeOf(event, 'inert', INERT_SCOPE_REASON);
          // Its own outcome, never `delivered`: no handler ran (#2005).
          lines.write({ ...unitOf(event.id, attempt), startedAt, outcome: 'inert' });
          continue;
        }
        // #2055: the handler writes through a view bound to its event, never through the host.
        const caused = this.causedByView(event.id);
        // An attempt is journaled after its handler ran, so callers that overlap (an operation's tail, a
        // pass, the scope's alarm) would each run it. The scope hands the attempt to one of them, and to
        // none once it is journaled; a scope object that predates the claim is run as it was.
        const claim = await this.claimExecutorAttempt(stub, event.id, deliveryId);
        if (claim === null) {
          report.attempted -= 1;
          continue;
        }
        try {
          if (executor.kind === 'connector' && this.cpLess) {
            // #574 phase 3: this host cannot run a connector — no connection
            // directory, no credentials, no sanctioned egress. Route the delivery
            // onto the platform-requests surface instead: the DO enqueues the
            // `connector:<provider>` intent and journals the delivery as routed in
            // one atomic verb, and the platform's drain executes the handler with
            // the authority this host lacks. The intent row carries the retry
            // state from here on; the handler's own idempotency ledger absorbs
            // the at-least-once residue, as it already must in-process.
            const routed = await stub.routeExecutorEventToPlatform(
              event.id,
              deliveryId,
              connectorDispatchKind(executor.provider),
              JSON.stringify({ executorId: id, event } satisfies ConnectorDispatchPayload),
              CONNECTOR_DISPATCH_REQUESTED_BY,
              invocationId,
            );
            if (routed === null) {
              // #3365: no room. Not an attempt — nothing was journaled, so the delivery stays due
              // and the first pass after a drain routes it. The attempt counted here is undone.
              report.attempted -= 1;
              report.awaitingRoom = (report.awaitingRoom ?? 0) + 1;
              roomFull = true;
              continue drain;
            }
            if (routed === EXECUTOR_ROUTE_NOT_DUE) {
              // #3676: another pass acting on the same due read routed it first. The scope decided
              // that in the transaction that would have written, so nothing was: not an attempt,
              // and not a full room — the pass goes on to the next delivery.
              report.attempted -= 1;
              continue;
            }
            report.routedToPlatform! += 1;
            outcomeOf(event, 'routed');
            // Handed on, not run here: the platform's drain owns its attempts from now on.
            lines.write({ ...unitOf(event.id, 1), startedAt, outcome: 'routed' });
          } else if (executor.kind === 'connector') {
            await executor.handler(
              await caused.connectorContext(tenantId, scopeId, executor.timeoutMs, event.id),
              event,
            );
            const attempt = await stub.recordExecutorAttempt(event.id, deliveryId, null, null, invocationId);
            report.delivered += 1;
            outcomeOf(event, 'delivered');
            lines.write({ ...unitOf(event.id, attempt), startedAt, outcome: 'delivered' });
          } else {
            const result = await executor.handler(caused.admin, event, scope);
            // #1184: a refusal is the handler's own terminal decision — journaled with its
            // reason, no next attempt, listed by `executorDeadLetters` beside an exhausted one.
            const refused = isDeliveryRefusal(result) ? result : null;
            const text = refused && refusalJournalText(refused);
            const attempt = await stub.recordExecutorAttempt(event.id, deliveryId, text, null, invocationId);
            if (refused) {
              report.deadLettered += 1;
              outcomeOf(event, 'refused', refused.reason);
              lines.write({ ...unitOf(event.id, attempt), startedAt, outcome: 'dead-lettered', error: text });
            } else {
              report.delivered += 1;
              outcomeOf(event, 'delivered');
              lines.write({ ...unitOf(event.id, attempt), startedAt, outcome: 'delivered' });
            }
          }
        } catch (err) {
          const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
          // The DO owns the attempt count; the coordinator owns the policy, so it
          // reads the count to decide whether this attempt was the last.
          const prior = await stub.executorAttempts(event.id, deliveryId);
          const attempts = prior + 1;
          const exhausted = attempts >= executor.retry.maxAttempts;
          await stub.recordExecutorAttempt(
            event.id,
            deliveryId,
            message,
            exhausted ? null : backoffAt(attempts, executor.retry, new Date()),
            invocationId,
          );
          if (exhausted) report.deadLettered += 1;
          else report.retrying += 1;
          outcomeOf(event, exhausted ? 'dead-lettered' : 'retrying', err);
          lines.write({
            ...unitOf(event.id, attempts),
            startedAt,
            outcome: exhausted ? 'dead-lettered' : 'retrying',
            error: err,
          });
        } finally {
          if (claim !== 'unclaimed') {
            await stub.releaseExecutorAttempt?.(event.id, deliveryId, claim).catch((err: unknown) => {
              console.error('substrat: an executor claim was not given back; it lapses after its length', err);
            });
          }
        }
      }
    }
    // K-69: every delivery asked, and each answered that the scope's alarm holds it; a held scope proves nothing.
    if (alarmOwned && !report.lifecycleHeld) report.alarmOwned = true;
  }

  /** The scope's claim on one executor attempt (`ScopeDO.claimExecutorAttempt`), null where it is held, `unclaimed` from an object that predates it. */
  private async claimExecutorAttempt(stub: ScopeStubRpc, eventId: string, deliveryId: string): Promise<string | null | 'unclaimed'> {
    return Promise.resolve(stub.claimExecutorAttempt?.(eventId, deliveryId, this.scheduleClaimMs)).then(
      (claim) => (claim === undefined ? 'unclaimed' : claim),
      (err: unknown) => {
        if (err instanceof Error && /does not implement|is not a function/i.test(err.message)) return 'unclaimed' as const;
        throw err;
      },
    );
  }

  async drainDue(
    tenantId: TenantId,
    scopeId: ScopeId,
    /**
     * K-69: a sweeper's pass that leaves the scope's executor retries to the scope's alarm, where
     * the scope agrees (its `pendingExecutorDeliveries`); then this drain runs first attempts only. Absent, it
     * drains every due delivery, as before: a scope's own alarm, and an older sweeper, ask that way.
     */
    options?: {
      readonly alarmRunsRetries?: true;
      /**
       * K-69, K-74: the scope's own alarm is draining. Where `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` gives it
       * the first attempts, the scope answers only those past the grace an operation's tail has.
       */
      readonly alarmFirstAttempts?: true;
    },
  ): Promise<ExecutorDrainReport> {
    // Same lifecycle gate `getScope` applies (K-3): a suspended or archived scope
    // does not get its effects driven either.
    await this.assertLive(tenantId, scopeId, 'drainDue');
    await this.migrateAndRecord(tenantId, scopeId);
    // #1525: null, and honestly so — a sweep is not a call. An attempt this pass makes
    // records no invocation, which is what distinguishes it from the first attempt the
    // emitting operation's own tail made.
    return this.drainExecutors(tenantId, scopeId, null, undefined, options?.alarmRunsRetries === true, options?.alarmFirstAttempts === true);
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
   * D-14's DURABLE driver: the run store is RPC to the scope DO, and nothing else.
   *
   * The pass engine stays on the coordinator — it is the same kernel code the pure
   * adapter runs, so the two drivers cannot disagree about when a step is skipped or
   * when a run fails. What crosses into the DO is a row read and a row write, which
   * is also the only part that has to be durable.
   *
   * Every step costs a round trip, deliberately. Batching a pass's steps into one
   * write at the end would be cheaper and would lose exactly the work an eviction
   * mid-pass is supposed to keep — and a DO is evicted and revived constantly.
   */
  private jobStore(tenantId: TenantId, scopeId: ScopeId): JobRunStore {
    const stub = this.scopeStub(scopeId);
    // D-85: what the DO stamps a declared run's `job.run-ended` event with.
    const scope: JobRunScope = { tenantId, scopeId };
    return {
      startOrJoin: (key, row) => stub.jobRunStartOrJoin(key.moduleId, key.job, key.instance, row),
      dueKeys: (now, max) => stub.jobRunsDueKeys(now, max),
      claim: (id, owner, leaseMs) => stub.jobRunClaim(id, owner, leaseMs, scope),
      begin: (id, owner, marginMs) => stub.jobRunBegin(id, owner, marginMs),
      miss: (id, owner, note) => stub.jobRunMiss(id, owner, note, scope),
      list: (filter) => stub.jobRunList(filter),
      patch: (id, patch, owner) => stub.jobRunPatch(id, patch, owner, scope),
      commitPass: (id, patch, owner) => stub.jobCommitPass(id, patch, owner, scope),
      beginStep: (runId, name, owner, leaseMs) => stub.jobStepBegin(runId, name, owner, leaseMs),
      recordStep: (runId, name, result, attempts, lastError, at, owner, leaseMs) =>
        stub.jobStepRecord(runId, name, result, attempts, lastError, at, owner, leaseMs),
      // D-85: the scope object decides by its own switch (`SUBSTRAT_PASS_RECORDS`) whether to write one.
      openPass: (open) => stub.jobPassOpen(open),
      listPasses: (page) => stub.jobPassList(page),
      // #3823: the job's passes running now, by the scope object's clock.
      livePasses: (moduleId, job, exceptRunId) => stub.jobLivePasses(moduleId, job, exceptRunId),
      recordPassEgress: (runId, owner, host, bytes, requests) => stub.jobPassEgress(runId, owner, host, bytes, requests),
    };
  }

  /**
   * The extraction job's adapter half (#1575). The record and the outcome are RPCs to the
   * scope DO; the bytes are read here, where the per-tenant bucket is bound — the DO never
   * holds them. No permission gate on any of it: extraction is the kernel's own derivation,
   * and the person-facing gate is at search.
   */
  private attachmentTextHandler(tenantId: TenantId, scopeId: ScopeId): JobHandler {
    const stub = this.scopeStub(scopeId);
    return attachmentTextJob(
      {
        record: (attachmentId) => stub.attachmentTextSource(attachmentId),
        bytes: async (record) =>
          (await (await this.resolveAttachmentStore(tenantId)).get(attachmentBlobKey(scopeId, record.id)))?.body ??
          null,
        write: (attachmentId, outcome: ExtractionOutcome) => stub.attachmentTextRecord(attachmentId, outcome),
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
    await this.assertLive(tenantId, scopeId, 'startJobRun');
    await this.migrateAndRecord(tenantId, scopeId);
    return jobRunOf(
      await startJobRun(this.jobStore(tenantId, scopeId), input, ulid, () => new Date().toISOString()),
    );
  }

  /** Process v0: a run of a job its module declares a process — decided by the declaration, never the row. */
  private isProcessRun(run: Pick<JobRunRow, 'module_id' | 'job'>): boolean {
    const declared = this.declaredJobs.get(run.job);
    return declared?.moduleId === run.module_id && declared.declaration.process !== undefined;
  }

  /**
   * Process v0: the starter's door for one process pass — a person's stub, as `getScope` builds it
   * past its gates (`runDueJobs` asserted the scope live), marked with the pass so its writes may
   * touch the entity the run holds. `as` is an approver's, for the step they approved.
   */
  private async processDoor(run: JobRunRow, tenantId: TenantId, scopeId: ScopeId, as?: PrincipalId, approval?: string): Promise<ScopeStub> {
    if (!run.started_by || !run.lease_owner) throw substratError('forbidden', PROCESS_NO_STARTER_NOTE);
    const starter = processStarterSubject(run.started_by);
    if (as === undefined && starter.kind === 'vertical') {
      // The kernel's `process.ts` rule 12: a process another app started by a queued call runs
      // through that app's peer door, gated and pinned as its calls are (#2029), and the ScopeDO
      // admits the peer (declared, switched on, the operation allowed) on every step's invoke.
      const door = await this.openDoor('peer', starter.id, scopeId);
      return this.buildStub(
        tenantId, scopeId, undefined, undefined, door, undefined, undefined, undefined,
        { vertical: starter.id, scope: starter.scope }, null, undefined, undefined,
        { runId: run.id, owner: run.lease_owner, approval },
      );
    }
    // K-77 as amended 2026-12-11: the starter's steps run under the delegation the run started under,
    // through the calling app's peer door as `personDoor` opens it (the name `peers` uses, the rewind
    // hold, the pin), so the scope re-applies the ceiling and admits the app at every step. An
    // approver's door is their own.
    const under = as === undefined ? startedUnderOf(run.started_under) : undefined;
    const via = under?.via ? peerCallerAt(collectPeers(this.peerSources), under.via) : undefined;
    const door = via ? await this.openDoor('peer', via.vertical, scopeId) : undefined;
    return this.buildStub(
      tenantId, scopeId, as ?? (run.started_by as PrincipalId), undefined, door, undefined, undefined, undefined, undefined, null,
      under && via ? Object.freeze({ ...under, via }) : under, undefined, { runId: run.id, owner: run.lease_owner, approval },
    );
  }

  /**
   * Process: what a process pass needs beyond its starter's door — the approvals its job declares, an
   * approver's door, and the module's system door (`door`, the pass's own) for compensations, each
   * marked with the pass.
   */
  private processHooks(
    run: JobRunRow,
    tenantId: TenantId,
    scopeId: ScopeId,
    door: (pass: object) => Promise<SubjectDoor>,
  ): ProcessPassHooks {
    return {
      approvals: new Set(Object.keys(this.declaredJobs.get(run.job)?.declaration.process?.approvals ?? {})),
      openAs: async (principal, _pass, approval) => this.processDoor(run, tenantId, scopeId, principal as PrincipalId, approval),
      openCompensation: async (pass) => {
        if (!run.lease_owner) throw substratError('forbidden', PROCESS_NO_STARTER_NOTE);
        return this.buildStub(
          tenantId, scopeId, undefined, undefined, await door(pass), undefined, undefined, undefined, undefined, null,
          undefined, undefined, { runId: run.id, owner: run.lease_owner, compensation: true },
        );
      },
    };
  }

  async runDueJobs(
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: { maxPasses?: number; limit?: number },
  ): Promise<JobDriveReport> {
    // Same lifecycle gate as `drainDue`: a suspended scope's runs wait rather than
    // advance, and an archived one's never move again.
    await this.assertLive(tenantId, scopeId, 'runDueJobs');
    await this.migrateAndRecord(tenantId, scopeId);
    // #1575: the kernel's extraction jobs are this host's own, bound to this scope — no
    // deployment registers them, and none can shadow them. The backfill starts here, on
    // the drive, so a scope's first request never pays for attachments that predate it.
    const stub = this.scopeStub(scopeId);
    // The recheck likewise, in the same request, once per change of extractor set: what an
    // older set recorded `unsupported` and this one reads is queued again (`startAttachmentTextRecheck`).
    await stub.attachmentTextBackfillStart(attachmentExtractorSetKey(this.attachmentExtractors));
    // #3823: the keys the scope's modules' jobs declare, seated before any pass runs, in one unit with
    // the provision's statement: a scope provisioned before its module had the job holds them now, a
    // revoked key stays revoked and a switched-off module gets none (`jobKeySeats`).
    if (this.moduleJobKeys.size > 0) {
      const scopeType = this.scopeTypePlan.declared ? await this.scopeTypeAt(scopeId) : HOME_SCOPE_TYPE;
      const seats = jobKeySeats(
        [...this.moduleJobKeys]
          .filter(([id]) => scopeTypeRuns(this.scopeTypePlan, scopeType, id))
          .map(([id, jobKeys]) => ({ id, jobKeys })),
        scopeId,
      );
      if (seats.length > 0) await stub.seatTuples(seats);
    }
    const kernelJobs = {
      [ATTACHMENT_TEXT_JOB]: this.attachmentTextHandler(tenantId, scopeId),
      [ATTACHMENT_TEXT_BACKFILL_JOB]: attachmentTextBackfillJob({ queueBatch: (after) => stub.attachmentTextBackfillBatch(after) }),
      [ATTACHMENT_TEXT_RECHECK_JOB]: attachmentTextRecheckJob(
        {
          page: (after) => stub.attachmentTextRecheckPage(after),
          requeue: (ids) => stub.attachmentTextRequeueUnsupported(ids),
        },
        this.attachmentExtractors,
      ),
    };
    // #1834: the door is opened FOR a pass, so its "not now" is tied to that pass alone. #3443: one
    // door per pass, shared by `pass.scope()` and `pass.attachments()` — one gate, one answer.
    const doors = new WeakMap<object, Promise<SubjectDoor>>();
    const doorFor = (run: { module_id: string }, pass: object): Promise<SubjectDoor> => {
      let door = doors.get(pass);
      if (!door) {
        door = this.openSystemDoor(run.module_id as ModuleId, tenantId, scopeId, undefined, pass);
        doors.set(pass, door);
      }
      return door;
    };
    return runDueJobRuns({
      store: this.jobStore(tenantId, scopeId),
      handlerFor: (run) =>
        kernelJobFor(run, kernelJobs) ??
        // D-85 (#3752): a container placement hands the pass off; its end comes back through the door,
        // and the scope announces it (`job.run-ended`) in the transaction that writes it.
        containerPassRegistration(this.containerPasses ?? registeredContainerPasses(), run, {
          tenantId,
          scopeId,
          record: this.jobStore(tenantId, scopeId),
          // #3823: the job's slots in this scope.
          slots: this.jobStore(tenantId, scopeId),
          door: async (ticket) => this.containerPassDoorDeps(tenantId, scopeId, ticket),
        }) ??
        this.jobs.get(`${run.module_id}/${run.job}`),
      // D-85: a declared job's run with no handler here fails on its record instead of waiting forever.
      declared: (run) => this.declaredJobs.get(run.job)?.moduleId === run.module_id,
      now: () => new Date().toISOString(),
      // Process v0: a process run acts as the person who started it, through their door, re-checked
      // before every step by the scope (`processStepCheck`).
      openScope: async (run, pass) =>
        this.isProcessRun(run)
          ? this.processDoor(run, tenantId, scopeId)
          : this.buildStub(tenantId, scopeId, undefined, undefined, await doorFor(run, pass)),
      stepRefusal: (run) => (this.isProcessRun(run) ? () => stub.processStepCheck(run.id, tenantId, scopeId) : undefined),
      process: (run) => (this.isProcessRun(run) ? this.processHooks(run, tenantId, scopeId, (pass) => doorFor(run, pass)) : undefined),
      openSystemScope: async (run, pass) => this.buildStub(tenantId, scopeId, undefined, undefined, await doorFor(run, pass)),
      openAttachments: async (run, pass) =>
        this.systemAttachmentsThrough(await doorFor(run, pass), run.module_id as ModuleId, tenantId, scopeId),
      // #1834: only this host's own door refusals defer a pass, recognised by identity.
      deferral: (err, pass) => this.takeDoorWait(err, pass),
      maxPasses: options?.maxPasses,
      limit: options?.limit,
    });
  }

  /** D-85 (#3752): what one detached container pass's door works with: its run's store and its module's files. */
  private containerPassDoorDeps(tenantId: TenantId, scopeId: ScopeId, ticket: DetachedPassTicket): ContainerPassDoorDeps {
    return {
      store: this.jobStore(tenantId, scopeId),
      ticket,
      now: () => new Date().toISOString(),
      files: async () =>
        this.systemAttachmentsThrough(await this.openSystemDoor(ticket.moduleId, tenantId, scopeId), ticket.moduleId, tenantId, scopeId),
    };
  }

  /**
   * D-85 (#3752): the door one detached container pass reaches its run through, served by this
   * (the vertical's own) host, so the pass runs against the kernel the vertical shipped. The platform's
   * pass box calls it for every request its container makes to `run.substrat.internal`, with the
   * ticket the launch carried; `bundle` is the pass's code and `ended` tells the box the pass is over.
   * Every write is conditional on the ticket's lease, so a box that serves a stale ticket changes
   * nothing (`lease_lost`, 409).
   */
  async serveContainerPass(
    tenantId: TenantId,
    scopeId: ScopeId,
    ticket: DetachedPassTicket,
    request: Request,
    options: Pick<ContainerPassDoorDeps, 'bundle' | 'ended'> = {},
  ): Promise<Response> {
    const reply = await serveContainerPassDoor(passDoorRequestOf(request), {
      ...this.containerPassDoorDeps(tenantId, scopeId, ticket),
      ...options,
    });
    const body = reply.body === null || typeof reply.body === 'string' ? reply.body : (reply.body.stream as ReadableStream);
    return new Response(body, { status: reply.status, headers: reply.headers });
  }

  /**
   * D-85, K-70: count a request a detached container pass made through the one exit (`requests`, 1 by
   * default), or bytes its body delivered (`requests: 0`), on the pass's open record
   * (`JobRunStore.recordPassEgress`). The platform's pass box calls
   * it, beside `serveContainerPass`, only while `SUBSTRAT_PASS_RECORDS` is on; the scope object
   * judges the same switch again, and counts nothing for a ticket whose lease no longer holds.
   * Carried on the pass's `job.pass-ended` event.
   */
  async recordContainerPassEgress(
    tenantId: TenantId,
    scopeId: ScopeId,
    ticket: Pick<DetachedPassTicket, 'runId' | 'owner'>,
    egress: { host: string; bytes: number; requests?: number },
  ): Promise<boolean> {
    return this.jobStore(tenantId, scopeId).recordPassEgress!(ticket.runId, ticket.owner, egress.host, egress.bytes, egress.requests);
  }

  async jobRuns(tenantId: TenantId, scopeId: ScopeId, filter?: JobRunFilter): Promise<JobRun[]> {
    await this.validateScopeAccess(tenantId, scopeId, 'jobRuns');
    await this.migrateAndRecord(tenantId, scopeId);
    return (await this.jobStore(tenantId, scopeId).list(filter ?? {})).map(jobRunOf);
  }

  async jobPasses(tenantId: TenantId, scopeId: ScopeId, page?: JobPassPage): Promise<JobPass[]> {
    await this.validateScopeAccess(tenantId, scopeId, 'jobPasses');
    await this.migrateAndRecord(tenantId, scopeId);
    return (await this.jobStore(tenantId, scopeId).listPasses!(page ?? {})).map(jobPassOf);
  }

  async dispatchConnector(
    tenantId: TenantId,
    scopeId: ScopeId,
    handler: ConnectorHandler,
    event: DomainEvent,
    options?: { timeoutMs?: number },
  ): Promise<void> {
    // The platform half of a routed delivery (#574 phase 3). The same lifecycle gate as
    // `drainDue` — a suspended scope's routed intent waits, it does not execute — and the
    // same context build as the in-process path, so the handler cannot tell which host
    // ran it. On a CP-less host `connectorContext` throws from the null control plane:
    // fail closed, exactly the hole routing exists to avoid.
    await this.assertLive(tenantId, scopeId, 'dispatchConnector');
    // Built on a view bound to the event, so its admin rows carry it and nothing else the
    // host serves does (#2055).
    await handler(
      await this.causedByView(event.id).connectorContext(tenantId, scopeId, options?.timeoutMs ?? 30_000, event.id),
      event,
    );
  }

  async executorOwed(tenantId: TenantId, scopeId: ScopeId, executorId: string, limit = EXECUTOR_OWED_LIMIT): Promise<ExecutorOwed[]> {
    const executor = this.executors.get(executorId);
    if (!executor) throw new Error(`no executor '${executorId}' is registered on this host`);
    await this.validateScopeAccess(tenantId, scopeId, 'executorOwed');
    await this.migrateAndRecord(tenantId, scopeId);
    return this.scopeStub(scopeId).executorOwed(`executor:${executorId}`, executor.eventType, limit);
  }

  async executorDeadLetters(tenantId: TenantId, scopeId: ScopeId): Promise<ExecutorDeadLetter[]> {
    await this.validateScopeAccess(tenantId, scopeId, 'executorDeadLetters');
    await this.migrateAndRecord(tenantId, scopeId);
    return this.scopeStub(scopeId).executorDeadLetters();
  }

  /**
   * #1232: hand one pass's schedule outcomes to the scope's own intent journal —
   * the CP-less deployment's only road to `_substrat_sweep_runs`. Null = the
   * journal is full and the report was deliberately dropped, never queued late.
   */
  async enqueueSweepRuns(scopeId: ScopeId, payload: SweepRunsPayload): Promise<PlatformRequestId | null> {
    return this.scopeStub(scopeId).enqueueSweepRuns(
      JSON.stringify(sweepRunsPayload.parse(payload)),
      JSON.stringify({ system: 'scope-sweeper' }),
    );
  }

  async listPlatformRequests(tenantId: TenantId, scopeId: ScopeId): Promise<PlatformRequestEntry[]> {
    await this.validateScopeAccess(tenantId, scopeId, 'listPlatformRequests');
    await this.migrateAndRecord(tenantId, scopeId);
    // Tolerant (#1588, #1637): an undecodable row comes back naming why, never throws for the list.
    return (await this.scopeStub(scopeId).pendingPlatformRequests()).map(platformRequestOf);
  }

  async listPlatformRequestPage(tenantId: TenantId, scopeId: ScopeId, after: string | null): Promise<PlatformRequestPage> {
    await this.validateScopeAccess(tenantId, scopeId, 'listPlatformRequests');
    await this.migrateAndRecord(tenantId, scopeId);
    const page = await this.scopeStub(scopeId).pendingPlatformRequestPage(after);
    return { requests: page.rows.map(platformRequestOf), next: page.next, pending: page.pending };
  }

  async getPendingPlatformRequest(tenantId: TenantId, scopeId: ScopeId, id: string): Promise<PlatformRequestEntry | null> {
    await this.validateScopeAccess(tenantId, scopeId, 'listPlatformRequests');
    await this.migrateAndRecord(tenantId, scopeId);
    const row = await this.scopeStub(scopeId).pendingPlatformRequestById(id);
    return row ? platformRequestOf(row) : null;
  }

  /**
   * #3365: route this scope's due deliveries now, into whatever room a drain has just made — what
   * the platform's drain calls between rounds, so a backlog larger than the routed-delivery room
   * keeps moving inside one drain instead of a pass at a time. `drainDue`, answered as the two
   * numbers the drain reads.
   */
  async routeDueDeliveries(tenantId: TenantId, scopeId: ScopeId): Promise<{ routed: number; awaitingRoom: number }> {
    const report = await this.drainDue(tenantId, scopeId);
    return { routed: report.routedToPlatform ?? 0, awaitingRoom: report.awaitingRoom ?? 0 };
  }

  /** #3365: re-drive one `failed` connector intent (`retryPlatformRequest`). Whether a row moved. */
  async retryPlatformRequestLocal(tenantId: TenantId, scopeId: ScopeId, id: PlatformRequestId): Promise<boolean> {
    await this.validateScopeAccess(tenantId, scopeId, 'retryPlatformRequest');
    await this.migrateAndRecord(tenantId, scopeId);
    return this.scopeStub(scopeId).retryPlatformRequest(id);
  }

  /** #3365: re-drive one dead-lettered executor delivery (`retryExecutorDelivery`). Whether a row moved. */
  async retryExecutorDeliveryLocal(tenantId: TenantId, scopeId: ScopeId, eventId: string, executorId: string): Promise<boolean> {
    await this.validateScopeAccess(tenantId, scopeId, 'retryExecutorDelivery');
    await this.migrateAndRecord(tenantId, scopeId);
    return this.scopeStub(scopeId).retryExecutorDelivery(eventId, `executor:${executorId}`);
  }

  async listPlatformRequestHistory(
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: PlatformRequestFilter,
  ): Promise<PlatformRequestEntry[]> {
    await this.validateScopeAccess(tenantId, scopeId, 'listPlatformRequestHistory');
    await this.migrateAndRecord(tenantId, scopeId);
    return (await this.scopeStub(scopeId).platformRequestHistory(filter)).map(platformRequestOf);
  }

  async settlePlatformRequest(
    tenantId: TenantId,
    scopeId: ScopeId,
    id: PlatformRequestId,
    outcome: PlatformRequestSettle,
  ): Promise<void> {
    await this.validateScopeAccess(tenantId, scopeId, 'settlePlatformRequest');
    await this.migrateAndRecord(tenantId, scopeId);
    // #2102: an outcome event travels by the verb that writes it; every other settle keeps the
    // positional one, so it still reaches a DO class that predates the event.
    if (outcome.event) {
      await this.scopeStub(scopeId).settlePlatformRequestWithEvent(tenantId, scopeId, id, outcome);
      return;
    }
    await this.scopeStub(scopeId).settlePlatformRequest(
      id,
      outcome.status,
      outcome.result === undefined ? null : JSON.stringify(outcome.result),
      outcome.lastError ?? null,
      outcome.failure == null ? null : JSON.stringify(outcome.failure),
    );
  }

  migrationFrontier(): MigrationFrontier {
    return { total: this.migrationTotal };
  }

  /**
   * The reconciliation sweep's wake + retry (kernel-design §5.3, #49).
   *
   * Reaches the DO through `retryMigrations`, NOT `migrate`: the DO memoises
   * its migration promise, so a warm instance that failed once returns the
   * cached rejection to `migrate()` forever — the retry RPC clears that latch
   * and makes a fresh attempt (already-journaled versions are skipped, so it
   * can never double-apply). The directory recording mirrors
   * `migrateAndRecord`, with one deliberate difference: a `null` from the DO
   * (nothing pending here) writes NOTHING — this host may not run the scope's
   * modules at all (the control plane sweeping verticals' scopes), and a
   * foreign host must never clear a failure recorded by the deployment that
   * owns it.
   *
   * NOT `validateScopeAccess`: that gate refuses `provisioning`, and a scope
   * stuck in provisioning on a failed migration is precisely a sweep target.
   * Requires a control plane (the CP-less host trusts its router for lifecycle
   * and has no directory to read a status from).
   */
  async migrateScope(tenantId: TenantId, scopeId: ScopeId): Promise<MigrateScopeOutcome> {
    const rec = await this.cp.getScopeRecord(tenantId, scopeId);
    // K-3: a scope under another tenant is indistinguishable from one that does not exist.
    if (!rec) throw unknownScopeForTenant(tenantId, scopeId);
    if (rec.status !== 'active' && rec.status !== 'provisioning') {
      throw substratError('conflict', `scope not migratable (status: ${rec.status}): ${scopeId}`);
    }
    const stub = this.scopeStub(scopeId);
    try {
      const applied = await stub.retryMigrations();
      if (applied === null) return { status: 'noop' };
      await this.cp.setMigrationState(scopeId, String(applied), null, tenantId);
      return { status: 'migrated', schemaVersion: String(applied) };
    } catch (err) {
      // Best-effort read-back, as in migrateAndRecord: a scope broken enough to
      // fail may be broken enough not to answer, and the recorder must not
      // replace the migration error with its own.
      let failure: { version: string; error: string; applied: number } | null = null;
      try {
        failure = await stub.migrationFailure();
      } catch {
        // deliberately swallowed — the rethrow below carries the real signal
      }
      if (!failure) throw err;
      await this.cp.setMigrationState(scopeId, String(failure.applied), {
        version: failure.version,
        error: failure.error,
      }, tenantId);
      return { status: 'failed', failure: { version: failure.version, error: failure.error } };
    }
  }

  /**
   * Read-only introspection of a scope's OWN database, reaching the scope DO directly
   * (kernel-design §5.4's admin-query RPC). Unlike `admin.listScopeTables`, this does
   * NOT consult the control-plane directory — so it works in a **CP-less vertical**, the
   * deployment that actually holds the scope's data (its ScopeDO runs the modules). The
   * vertical's platform-gated `/internal/tables` route calls it; authorization is that
   * gate (the caller is the control plane, which did the K-3 check + audit on its side).
   */
  async introspectScopeTables(scopeId: ScopeId): Promise<ScopeTable[]> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).introspectTablesIfHeld());
  }

  /**
   * The Data view's table page (#2563): refused `conflict` with the shared sentence for a scope the
   * deployment does not hold, as the reads above are, never answered as an empty store. The carry
   * and its cleanup read a wiped copy's tombstone, which is not held by design: they use
   * `readTombstoneTable`.
   */
  async introspectScopeTable(scopeId: ScopeId, input: ReadScopeTableInput): Promise<ScopeTablePage> {
    const reply = heldOrRefused(
      scopeId,
      await this.scopeStub(scopeId).introspectTableIfHeld(input.table, input.limit, input.offset),
    );
    return unwrapReply(reply);
  }

  /**
   * A table of a store this deployment may no longer HOLD, for the carry and its cleanup, which ask
   * a wiped copy whether it carries the `carried_away` tombstone (#2563). Not guarded: a wiped copy
   * answers nothing else. Not for a screen or a console; those use `introspectScopeTable`.
   */
  async readTombstoneTable(scopeId: ScopeId, input: ReadScopeTableInput): Promise<ScopeTablePage> {
    return unwrapReply(await this.scopeStub(scopeId).introspectTableReply(input.table, input.limit, input.offset));
  }

  /** The SQL console's CP-less path (#219): guarded as the table page is (#2563). */
  async introspectScopeQuery(scopeId: ScopeId, input: BoundQueryScopeInput): Promise<ScopeQueryResult> {
    // #4737: bound values ride only when there are some, so a scope object from before them is asked as before.
    const stub = this.scopeStub(scopeId);
    const reply =
      input.params === undefined || input.params.length === 0
        ? await stub.introspectQueryIfHeld(input.sql)
        : await stub.introspectQueryIfHeld(input.sql, scopeQueryParams.parse(input.params));
    return unwrapReply(heldOrRefused(scopeId, reply));
  }

  /**
   * The K-35 denial log's CP-less path (#867) — same trust line as the reads above.
   * The rows live in the scope's own DO, in the vertical's deployment, so a hosted
   * scope's denials are reachable only through the vertical's platform-gated
   * `/internal/denials` routes; the K-3 check and the K-24 audit entry are the control
   * plane's, made before it calls.
   */
  async listDenialsLocal(scopeId: ScopeId, filter?: DenialFilter): Promise<PermissionDenial[]> {
    return this.scopeStub(scopeId).listDenials(filter);
  }

  async summarizeDenialsLocal(scopeId: ScopeId, filter?: DenialFilter): Promise<DenialSummary> {
    return this.scopeStub(scopeId).summarizeDenials(filter);
  }

  /**
   * The operator's capability read's CP-less path (#1686) — the denial log's trust line: the
   * directory rows live in the scope's own DO, in the vertical's deployment, reachable only
   * through its platform-gated `/internal/capabilities`; the K-3 check and the K-24 entry are
   * the control plane's, made before it calls. Records only — the DO's query selects no hash.
   */
  async listCapabilitiesLocal(scopeId: ScopeId, filter?: CapabilityFilter, tenantId?: TenantId): Promise<CapabilityPage> {
    // The tenant the platform reads for, when it names one: the scope is held to it (`refuseOutsideTenant`).
    if (tenantId !== undefined) await this.refuseOutsideTenant(tenantId, scopeId, 'listCapabilitiesLocal', 'read');
    return this.scopeStub(scopeId).listCapabilities(filter);
  }

  /**
   * The platform's `become` mint on the CP-less path (#1686) — `HostAdmin.mintCapability`'s
   * ScopeDO half, for the deployment that serves the scope. Its one caller is an owner claim
   * link, minted on the platform's instruction behind the vertical's platform-gated
   * `/internal/owner-claim`; the control plane made the K-3 check and keeps the admin log before
   * it called. Not a module verb: a module mints through `ctx.capabilities`, which mints `act`
   * capabilities only. Same lifecycle gate as the exchange, so a held scope mints nothing.
   */
  async mintCapabilityLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
    input: BecomeCapabilityInput,
    actor: PlatformActorId,
  ): Promise<MintedCapability> {
    // Checked on this side too, as `HostAdmin.mintCapability` does: a typed refusal thrown
    // across the RPC arrives as a bare message.
    checkBecomeInput(input, new Date().toISOString() as Instant);
    await this.assertLive(tenantId, scopeId, 'mintCapabilityLocal');
    await this.migrateAndRecord(tenantId, scopeId);
    return mintedCapability.parse(await this.scopeStub(scopeId).mintBecomeCapability(input, actor));
  }

  /**
   * The platform's revoke on the CP-less path (#1686) — how a re-minted claim link retires the
   * previous one, and the far end of the operator's revoke (`CapabilityDelegation`, behind
   * `/internal/capabilities/revoke`). The record as it stood before (revoked now, or already),
   * for the control plane's admin log; null when the scope holds no such capability. No
   * lifecycle gate: a revoke only narrows, so a held scope still takes one. Idempotent.
   */
  /**
   * The far end of staff's revoke of a per-entity grant (#4586), in the deployment that serves the
   * scope: `ctx.revoke`'s tombstone in this deployment's ScopeDO, named for the platform actor. The
   * control plane made the K-3 check and writes the admin rows; the scope is held to the request's
   * tenant here too (`refuseOutsideTenant`). Whether a live grant was taken.
   */
  async revokeEntityGrantLocal(raw: EntityGrantRevokeRequest): Promise<{ changed: boolean }> {
    const r = entityGrantRevokeRequest.parse(raw);
    await this.refuseOutsideTenant(r.tenantId, r.scopeId, 'revokeEntityGrantLocal', 'revoked');
    const changed = await this.scopeStub(r.scopeId).revokeEntityGrantPlatform(
      `principal:${r.principalId}`, `granted:${r.permission}`, entityObjectRef(r.entity, 'revokeEntityGrant'),
      new Date().toISOString(), { ...this.roleWriter('revokeEntityGrant', r.actor), tenantId: r.tenantId },
    );
    return { changed };
  }

  async revokeCapabilityLocal(
    scopeId: ScopeId,
    capabilityId: CapabilityId,
    actor: PlatformActorId,
    /** The tenant the platform revokes for: the scope is held to it. Absent from a control plane built
     *  before it rode the call, which is then answered as before, on its own K-3 check alone. */
    tenantId?: TenantId,
  ): Promise<CapabilityRecord | null> {
    if (tenantId !== undefined) await this.refuseOutsideTenant(tenantId, scopeId, 'revokeCapabilityLocal', 'revoked');
    return this.scopeStub(scopeId).revokeCapabilityPlatform(capabilityId, actor);
  }

  /**
   * The deployment side's K-3 pair check for the platform's scope doors: the revokes
   * (`revokeEntityGrantLocal`, `revokeCapabilityLocal`), a connection's grant and revoke
   * (`connectorGrantLocal`, `connectorRevokeLocal`), the schedule switch (`systemSwitchLocal`) and the
   * capability read (`listCapabilitiesLocal`). A deployed app serves every tenant that installed it from
   * one scope namespace, so it holds the scope to the tenant the call was made for rather than trusting
   * the control plane's check alone. Asked before anything is read or written. The pair only, no
   * lifecycle gate: a revoke only narrows, and a grant or a switch to a held scope is the platform's
   * own act, which these doors always admitted. CP-less, the scope's own receipt decides (`admission`,
   * read without migrating, so a refused scope's object stays as empty as it was), and a scope with no
   * tenant record is refused like a foreign one, as `validateScopeAccess` does; with a directory, the
   * directory's record.
   *
   * Refused `conflict` (409), never the K-3 `not_found` other doors answer: on these routes a 404 is
   * how an app built before them says so, and the control plane reads it as "push the app again" (or,
   * for a connection's revoke, "cannot unbind here yet"). A 409 proves nothing changed, and the caller
   * is answered the refusal, never a success.
   */
  private async refuseOutsideTenant(tenantId: TenantId, scopeId: ScopeId, door: string, nothing: string): Promise<void> {
    if (this.cpLess) {
      const { verdict } = await this.scopeStub(scopeId).admission(tenantId);
      if (verdict === 'recorded' || verdict === 'inferred') return;
      if (verdict === 'unknown') console.warn(JSON.stringify(tenantUnrecordedRefusedLine(tenantId, scopeId, door)));
    } else if (await this.cp.getScopeRecord(tenantId, scopeId)) {
      return;
    }
    throw substratError(
      'conflict',
      `${unknownScopeRefusal(tenantId, scopeId)}: this deployment does not hold the scope for that tenant, so nothing was ${nothing}`,
    );
  }

  /**
   * Copy one scope's data into a fresh scope DO, entirely within THIS deployment —
   * the data half of an orchestrated snapshot (preview-and-snapshots.md §9). Like the
   * introspection pair above it consults no control plane: the vertical's platform-
   * gated `/internal/snapshot` route calls it, and the directory half (provenance row,
   * activation, version bind) stays on the control plane's side. Because source and
   * destination sit in the same SCOPE namespace, no scope bytes ever leave the
   * deployment — the §9 property the trust line rests on.
   *
   * #2016: `tenantId`, the tenant the platform snapshots for (absent from an older platform). The
   * source must not be foreign to it — a copy never reads another tenant's scope — and the fork
   * records it as its own receipt, not the source's.
   *
   * Paged (#2450's verbs): the source serves a page at a time and the fork stages each one, then
   * loads the stage in one transaction, reading it back a batch at a time. Neither object, nor this
   * isolate, ever holds the whole dump, so a scope larger than a Durable Object's memory still copies
   * (it used to be one `exportDump` and one `importDump`, which ran the source out of memory on a
   * large scope and failed the promote that asked for the pre-promote snapshot). The copy is true at
   * one moment the way a carry's is (`transferScope` in control-plane-api): the source captures the
   * writes made after its first page and the fork catches up on them; a source that cannot capture
   * is read at a quiet moment, its write revision unchanged across the pages. A copy that does not
   * come true starts again, `SNAPSHOT_ATTEMPTS` times, and is then refused (409) with nothing loaded.
   * `maxBytes`: a smaller page, for a test that wants many.
   */
  async snapshotScopeLocal(
    sourceScopeId: ScopeId,
    destScopeId: ScopeId,
    tenantId?: TenantId,
    opts?: { maxBytes?: number },
  ): Promise<{ tables: number; pages: number }> {
    if (tenantId !== undefined && (await this.scopeStub(sourceScopeId).admission(tenantId)).verdict === 'foreign') {
      throw unknownScopeForTenant(tenantId, sourceScopeId);
    }
    await this.placeNewScope(destScopeId);
    const source = this.scopeStub(sourceScopeId);
    const dest = this.scopeStub(destScopeId);
    const size = opts?.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {};
    /** Whether `e` is the source's capture refusing for one of `kinds`, not another refusal. */
    const captureRefused = (e: unknown, ...kinds: (keyof typeof CAPTURE_REFUSALS)[]): boolean =>
      errorCodeOf(e) === 'precondition_failed' && e instanceof Error && kinds.some((k) => e.message.includes(CAPTURE_REFUSALS[k]));
    let capture = true;
    for (let attempt = 1; ; attempt++) {
      // The stage's id names the capture too, as a carry's does.
      const stageId = ulid();
      let captured = false;
      /** The copy, staged and caught up; false when the source moved under it and it starts again. */
      const staged = async (): Promise<{ pages: number } | false> => {
        let first: ScopeDumpPage;
        if (capture) {
          try {
            first = unwrapReply(await source.exportDumpPage(null, { ...size, capture: stageId }));
          } catch (e) {
            // A table no row trigger can key: this copy, and any restart, is read at a quiet moment.
            if (!captureRefused(e, 'expressionIndex')) throw e;
            capture = false;
            first = unwrapReply(await source.exportDumpPage(null, size));
          }
        } else {
          first = unwrapReply(await source.exportDumpPage(null, size));
        }
        captured = capture && first.captured === true;
        unwrapReply(await dest.stageDumpPage(stageId, 0, first.tables));
        let seq = 0;
        let pages = 1;
        for (let cursor = first.next; cursor !== null; ) {
          let page: ScopeDumpPage;
          try {
            page = unwrapReply(await source.exportDumpPage(cursor, captured ? { ...size, capture: stageId } : size));
          } catch (e) {
            // A capture that is gone (expired, its schema moved) cannot vouch for the pages.
            if (captured && captureRefused(e, 'gone', 'schemaMoved')) return false;
            throw e;
          }
          if (!captured && page.revision !== first.revision) return false;
          unwrapReply(await dest.stageDumpPage(stageId, ++seq, page.tables));
          pages++;
          cursor = page.next;
        }
        if (!captured) return { pages };
        for (let batch = 0; batch < SNAPSHOT_CATCH_UP_BATCHES; batch++) {
          let changes: ScopeDumpChanges;
          try {
            changes = unwrapReply(await source.exportDumpChanges(stageId, batch, size));
          } catch (e) {
            if (captureRefused(e, 'gone', 'schemaMoved')) return false;
            throw e;
          }
          if (changes.tables.length > 0) {
            // A number the stage already took (`staged: false`) is skipped, as a carry skips it.
            for (;;) {
              if (unwrapReply(await dest.stageDumpChanges(stageId, ++seq, changes.tables)).staged) break;
            }
          }
          if (changes.final) {
            captured = false; // The final batch ended the capture.
            return { pages };
          }
        }
        return false;
      };
      let done: { pages: number } | false;
      try {
        done = await staged();
      } catch (e) {
        await this.abandonSnapshot(source, dest, stageId, captured);
        throw e;
      }
      if (done === false) {
        await this.abandonSnapshot(source, dest, stageId, captured);
        if (attempt >= SNAPSHOT_ATTEMPTS) {
          throw substratError(
            'conflict',
            `scope ${sourceScopeId} took writes while each of ${SNAPSHOT_ATTEMPTS} attempts was copying it, so no snapshot ` +
              'was true at one moment and nothing was loaded (#2450). Retry when it is quieter.',
          );
        }
        continue;
      }
      // #2009: a snapshot is a fork by construction (the control plane's row names `forkedFrom`, so
      // the directory never calls it primary), and a load classifies nothing by itself: marked here.
      const out = await dest.commitStagedDumpChecked(stageId, destScopeId, {
        sourceScopeId,
        exact: true,
        markCopy: true,
        provisionedFor: tenantId,
      });
      if (out.refused === false) return { tables: out.tables ?? 0, pages: done.pages };
      // A refused load keeps its stage; nothing commits it, so it goes now.
      await this.abandonSnapshot(source, dest, stageId, false);
      if (out.refused === 'kept') throw substratError('conflict', KEPT_COPY_REFUSAL);
      if (out.refused === 'tenant' || out.refused === 'roles') throw substratError('conflict', out.message);
      if (out.refused === 'lapsed') throw substratError('precondition_failed', COPY_RESTORE_FENCE_LAPSED);
      throw substratError('precondition_failed', `the snapshot of scope ${sourceScopeId} was refused by its destination (${out.refused}); nothing was loaded`);
    }
  }

  /** A snapshot that stops, best effort: its stage discarded at the fork and its capture ended at the source. */
  private async abandonSnapshot(source: ScopeStubRpc, dest: ScopeStubRpc, stageId: string, captured: boolean): Promise<void> {
    await dest.discardStagedDump(stageId).catch(() => undefined);
    if (captured) await source.endDumpCapture(stageId).catch(() => undefined);
  }

  /**
   * Load a dump into one scope DO in THIS deployment (drop-then-replay) — the
   * CP-less write half of `exportScopeLocal`, behind the vertical's
   * `/internal/restore`. The control plane is the gate and the auditor; this end
   * just replaces its own bytes with the dump's, migration frontier included.
   */
  async restoreScopeLocal(
    scopeId: ScopeId,
    tables: ScopeDumpTable[],
    /** #1742: the directory's recorded-off modules, switched off on THIS scope in the replay's
     *  own event — a dump from before a switch was pulled brings its grants back live. #1869:
     *  `sourceScopeId`, the scope the dump was captured from, narrows the grant re-point to it;
     *  `exact` says the platform exported the dump itself, so the re-point never falls back.
     *  #1722: `loadStamp`, the stamp a carry leaves on the copy it lands, for a fenced wipe later,
     *  and `expect`, the marker the carry read here: the load is refused if the store moved since.
     *  #2005: `markCopy` — the directory's classification of the scope, sent when it is not
     *  primary; the restore then marks it a copy. Refused if it classifies a primary.
     *  #2016: `tenantId`, the tenant the platform restores for: recorded as the scope's receipt in
     *  the load's own transaction, and a store provisioned for another tenant refuses the load. */
    opts?: SwitchCarryWire & {
      sourceScopeId?: ScopeId;
      exact?: boolean;
      loadStamp?: string;
      expect?: LoadMarker;
      markCopy?: ScopeLineage;
      tenantId?: TenantId;
      /** #1722: the copy move's lease; the store refuses a load after `notAfter`. */
      fence?: CopyRestoreFence;
      /** #5260: a carry onto another script, whose attachment text follows the load page by page
       *  (`takeAttachmentTextLocal`): the load queues no extraction for the attachments it brings. */
      carriesAttachmentText?: boolean;
      /** #2531: the vertical's role definitions, the restore's role repair. Given (with `tenantId`),
       *  the repair is judged on the seats the load writes and projected in the load's own
       *  transaction, and the answer says `rolesProjected: true`; the caller then has no
       *  `projectRolesLocal` left to call. */
      roles?: RoleDefinition[];
    },
  ): Promise<{ tables: number; switchedOff?: SwitchedOff[]; rolesProjected?: true; moduleObjects?: ModuleObjectsRecord }> {
    const out = await this.loadLocal(scopeId, opts, (load, repair) =>
      repair ? this.scopeStub(scopeId).importDumpJudged(tables, scopeId, load, repair) : this.scopeStub(scopeId).importDumpChecked(tables, scopeId, load),
    );
    return { ...out, tables: tables.length };
  }

  /**
   * One page of this scope's dump from THIS deployment (#2450), behind the vertical's
   * `/internal/export-page`: `exportScopeStampedLocal` a page at a time, for a scope too large to
   * cross in one call. With `stamp`, the first page (`cursor` null) mints the load stamp.
   */
  async exportScopePageLocal(
    scopeId: ScopeId,
    cursor: string | null,
    /** `maxBytes`: a smaller page than `SCOPE_DUMP_PAGE_MAX_BYTES`, for a test that wants many.
     *  `capture`: a copy's id; its pages need no quiet moment (`exportScopeChangesLocal`). */
    opts?: { stamp?: boolean; maxBytes?: number; capture?: string; sample?: ScopeDumpSample },
  ): Promise<ScopeDumpPage> {
    return unwrapReply(
      await this.scopeStub(scopeId).exportDumpPagePlatform(cursor, {
        stamp: opts?.stamp === true,
        ...(opts?.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
        ...(opts?.capture !== undefined ? { capture: opts.capture } : {}),
        ...(opts?.sample !== undefined ? { sample: opts.sample } : {}),
      }),
    );
  }

  /**
   * How many rows a copy of this scope would move (#3232), behind the vertical's
   * `/internal/copy-estimate`: whole, or under a sample of `rows` per table. Reads only.
   */
  async estimateScopeCopyLocal(scopeId: ScopeId, opts?: { sample?: { rows: number } }): Promise<ScopeCopyEstimate> {
    return unwrapReply(await this.scopeStub(scopeId).estimateDump(opts?.sample ? { sample: opts.sample } : {}));
  }

  /**
   * One batch of what this scope took since the capture `copyId`'s first page (#2450), behind the
   * vertical's `/internal/export-changes`. Batch `seq` acknowledges those before it; the `final`
   * one ends the capture.
   */
  async exportScopeChangesLocal(
    scopeId: ScopeId,
    copyId: string,
    seq: number,
    opts?: { maxBytes?: number; sample?: ScopeDumpSample },
  ): Promise<ScopeDumpChanges> {
    return unwrapReply(await this.scopeStub(scopeId).exportDumpChangesPlatform(copyId, seq, {
      ...(opts?.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
      ...(opts?.sample !== undefined ? { sample: opts.sample } : {}),
    }));
  }

  /** End the capture `copyId` of this scope (#2450), if it is still open: a copy that stopped. */
  async endScopeCaptureLocal(scopeId: ScopeId, copyId: string): Promise<{ ended: boolean }> {
    return this.scopeStub(scopeId).endDumpCapturePlatform(copyId);
  }

  /** Stage one page of a dump into a scope in THIS deployment (#2450), for `restoreStagedScopeLocal`. */
  async stageScopePageLocal(scopeId: ScopeId, stageId: string, seq: number, tables: ScopeDumpPageTable[]): Promise<{ staged: boolean }> {
    if (seq === 0) await this.placeNewScope(scopeId);
    return unwrapReply(await this.scopeStub(scopeId).stageDumpPagePlatform(stageId, seq, tables));
  }

  /** Apply one batch of a capture's changes to the stage `stageId` (#2450), after its pages. */
  async stageScopeChangesLocal(scopeId: ScopeId, stageId: string, seq: number, tables: ScopeDumpChange[]): Promise<{ staged: boolean }> {
    return unwrapReply(await this.scopeStub(scopeId).stageDumpChangesPlatform(stageId, seq, tables));
  }

  /** `restoreScopeLocal` from the dump staged under `stageId` (#2450), with the same fences and answers. */
  async restoreStagedScopeLocal(
    scopeId: ScopeId,
    stageId: string,
    opts?: Parameters<CloudflareScopeHost['restoreScopeLocal']>[2],
  ): Promise<{ tables: number; switchedOff?: SwitchedOff[]; rolesProjected?: true; moduleObjects?: ModuleObjectsRecord }> {
    return this.loadLocal(scopeId, opts, (load, repair) =>
      repair
        ? this.scopeStub(scopeId).commitStagedDumpJudgedPlatform(stageId, scopeId, load, repair)
        : this.scopeStub(scopeId).commitStagedDumpCheckedPlatform(stageId, scopeId, load),
    );
  }

  /**
   * One page of this scope's attachment text (#5260), behind the vertical's `/internal/attachment-text`:
   * what a carry onto another script reads after its final batch, since no dump carries it. Each row
   * names the digest of the bytes it was read from. Reads only.
   */
  async exportAttachmentTextPageLocal(scopeId: ScopeId, after: string | null, opts?: { maxBytes?: number }): Promise<AttachmentTextCarryPage> {
    return unwrapReply(await this.scopeStub(scopeId).exportAttachmentTextPlatform(after, opts?.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}));
  }

  /**
   * Take one page of a carried scope's attachment text here (#5260), after the load that said it
   * `carriesAttachmentText`. Only a row whose attachment holds the same digest is taken; `first`
   * replaces whatever text this store held, and `last` queues extraction for every attachment left
   * without a row, so what was not carried is read again rather than left out of the index. `expect`:
   * the marker the previous call answered (or the one read after the load), refused as `changed` if
   * anything loaded or wrote here since.
   */
  async takeAttachmentTextLocal(
    scopeId: ScopeId,
    rows: readonly AttachmentTextCarryRow[],
    opts: { first: boolean; last: boolean; expect?: LoadMarker },
  ): Promise<{ refused: 'changed' } | { taken: number; queued?: number; marker: LoadMarker }> {
    return unwrapReply(
      await this.scopeStub(scopeId).takeAttachmentTextPlatform(rows, {
        first: opts.first,
        last: opts.last,
        ...(opts.expect ? { expect: opts.expect } : {}),
      }),
    );
  }

  /** Drop the dump staged under `stageId` (#2450), if it is still there. */
  async discardStagedScopeLocal(scopeId: ScopeId, stageId: string): Promise<{ discarded: boolean }> {
    return this.scopeStub(scopeId).discardStagedDumpPlatform(stageId);
  }

  /** The restore both `restoreScopeLocal` and `restoreStagedScopeLocal` run around their load. */
  private async loadLocal(
    scopeId: ScopeId,
    opts: Parameters<CloudflareScopeHost['restoreScopeLocal']>[2],
    run: (
      load: Parameters<ScopeStubRpc['importDumpChecked']>[2],
      repair: LoadRoleRepair | undefined,
    ) => Promise<Awaited<ReturnType<ScopeStubRpc['importDumpChecked']>> & { tables?: number }>,
  ): Promise<{ tables: number; switchedOff?: SwitchedOff[]; rolesProjected?: true; moduleObjects?: ModuleObjectsRecord }> {
    if (opts?.markCopy) assertCopyLineage(opts.markCopy);
    if (opts?.roles && !opts.tenantId) {
      throw substratError('validation_failed', 'restore refused: a role repair needs the tenant it is projected for; nothing was loaded');
    }
    await this.placeNewScope(scopeId);
    // #2531: the repair the load judges and projects in its own transaction.
    const repair = opts?.roles && opts.tenantId ? { tenantId: opts.tenantId, roles: projectedRoleRows(opts.roles), judge: this.roleJudge() } : undefined;
    // #2314: a load replaces the scope's rows, so the orphan sweep is fenced first, as for a rewind.
    await this.fenceOrphanSweep(scopeId, opts?.tenantId);
    const carry = opts ? recordedOffFromWire(opts) : undefined;
    const load = {
      switchOff: carry ? { at: new Date().toISOString(), ...carry } : undefined,
      sourceScopeId: opts?.sourceScopeId,
      exact: opts?.exact,
      loadStamp: opts?.loadStamp,
      markCopy: opts?.markCopy !== undefined,
      provisionedFor: opts?.tenantId,
      ...(opts?.carriesAttachmentText === true ? { carriesAttachmentText: true } : {}),
    };
    // The refusals come back as values (a throw over the RPC carries only its message) and are
    // thrown here, in the vertical's own isolate, so its route answers 409 or 412, not a fault.
    const out = await run(
      {
        ...load,
        ...(opts?.expect ? { expect: opts.expect } : {}),
        ...(opts?.fence ? { fence: opts.fence } : {}),
      },
      repair,
    );
    if (out.refused === false) {
      return {
        tables: out.tables ?? 0,
        ...(carry ? { switchedOff: out.switchedOff } : {}),
        // Only a load that ran the judged method can say the repair landed in it.
        ...(repair && out.rolesProjected === true ? { rolesProjected: true as const } : {}),
        ...(out.moduleObjects ? { moduleObjects: out.moduleObjects } : {}),
      };
    }
    if (out.refused === 'kept') throw substratError('conflict', KEPT_COPY_REFUSAL);
    if (out.refused === 'tenant') throw substratError('conflict', out.message);
    // #2531: the repair's role set, refused on the seats the load wrote; the whole load rolled back.
    if (out.refused === 'roles') {
      // #3721: the seats judged in the unit are the ones the dump brought; a copy of another scope's
      // data says which scope holds them, so the seat is not looked for in the scope being loaded.
      const from = loadedFromScopeNote(scopeId, opts?.sourceScopeId);
      throw substratError('conflict', `the app's roles cannot be defined here: ${out.message}${from ? `.${from}` : ''}`);
    }
    if (out.refused === 'lapsed') throw substratError('precondition_failed', COPY_RESTORE_FENCE_LAPSED);
    // A retry of a load that already committed (its answer was lost on the way back) is
    // refused by the marker that load itself moved. The store holding THIS request's stamp
    // says so: no other load writes it. Answered as applied, without `switchedOff`, so the
    // caller's re-assert after the bind covers the OFF positions.
    const now = await this.scopeStub(scopeId).loadMarker();
    if (!opts?.loadStamp || now.loadStamp !== opts.loadStamp) {
      throw substratError('precondition_failed', 'scope store changed since the carry read it; nothing was loaded (#1722)');
    }
    return { tables: out.tables ?? 0 };
  }

  /** The kept-copy marker of this scope's store in THIS deployment (#1722), or null. */
  async keptCopyLocal(scopeId: ScopeId): Promise<KeptCopy | null> {
    return this.scopeStub(scopeId).keptCopyPlatform();
  }

  /**
   * Discard the kept copy of a scope in THIS deployment (#1722), behind the vertical's
   * `/internal/kept-copy/discard`: the staff resolution, only at the write revision the operator
   * acted on. Answers whether it was discarded, or why not.
   */
  async discardKeptCopyLocal(
    scopeId: ScopeId,
    revision: string | null,
    carriedAway: CarriedAway,
    /** #2005: the directory's classification, sent when the scope is not primary. */
    markCopy?: ScopeLineage,
    /** #1722 (Codex #2008 r13): the load stamp read with `revision`; a replaced store is refused. */
    loadStamp?: string | null,
  ): Promise<{ discarded: true } | { refused: 'changed' | 'not-kept' }> {
    if (markCopy) assertCopyLineage(markCopy);
    return this.scopeStub(scopeId).discardKeptCopy(
      scopeId,
      revision,
      carriedAway,
      markCopy !== undefined,
      ...(loadStamp !== undefined ? [loadStamp] : []),
    );
  }

  /**
   * What a carry's restore into this scope's store expects to find unchanged (#1722), behind
   * the vertical's `/internal/load-marker`. Read before the carry checks the binding again; the
   * restore then carries it as `expect`, and is refused if the store was loaded or written since.
   */
  async loadMarkerLocal(scopeId: ScopeId): Promise<LoadMarker> {
    return this.scopeStub(scopeId).loadMarkerPlatform();
  }

  /**
   * Wipe the copy a carry left in THIS deployment (#1722), behind the vertical's
   * `/internal/wipe-carried`: only if nothing was loaded into the scope's DO since the stamp
   * the carry read (`expectLoadStamp`, null for a store no load has stamped). Non-terminal,
   * so a later bind back to this version can restore into it. False when refused.
   */
  async wipeCarriedLocal(
    scopeId: ScopeId,
    expectLoadStamp: string | null,
    carriedAway: CarriedAway,
    opts: {
      /** #1722: the write revision the carry's export read, so a write since refuses the wipe. */
      expectRevision?: string | null;
      /** #1722: the scope does not route here, so a copy changed in any way since is kept. */
      protectIfChanged?: boolean;
      /** #2005 (Codex #2008 r10): the directory's classification, sent when the scope is not
       *  primary — so a copy made before the marker leaves this wipe marked, tombstoned or kept. */
      markCopy?: ScopeLineage;
    } = {},
  ): Promise<boolean> {
    if (opts.markCopy) assertCopyLineage(opts.markCopy);
    return this.scopeStub(scopeId).wipeCarriedPlatform(scopeId, expectLoadStamp, carriedAway, {
      ...(opts.expectRevision !== undefined ? { expectRevision: opts.expectRevision } : {}),
      ...(opts.protectIfChanged !== undefined ? { protectIfChanged: opts.protectIfChanged } : {}),
      markCopy: opts.markCopy !== undefined,
    });
  }

  /** Release a kept copy that is the live store after all (#1722), at the revision read. */
  async releaseKeptCopyLocal(
    scopeId: ScopeId,
    revision: string | null,
    /** #2005: the directory's classification, sent when the scope is not primary. */
    markCopy?: ScopeLineage,
    /** #1722 (Codex #2008 r13): the load stamp read with `revision`; a replaced store is refused. */
    loadStamp?: string | null,
  ): Promise<{ released: true } | { refused: 'changed' | 'not-kept' }> {
    if (markCopy) assertCopyLineage(markCopy);
    return this.scopeStub(scopeId).releaseKeptCopyPlatform(revision, markCopy !== undefined, ...(loadStamp !== undefined ? [loadStamp] : []));
  }

  /**
   * Store the lifecycle the platform delivered for one scope in THIS deployment (#1713), behind
   * the vertical's `/internal/lifecycle`. Kept unless the scope already holds a newer one, so a
   * push that arrives late cannot undo a later transition. `applied` is what the platform's heal
   * sweep records as delivered; `changed` says the gate's answer moved.
   *
   * #2016: `tenantId`, the tenant the directory delivered it for (absent from an older platform).
   * A scope provisioned for another tenant refuses the delivery (`conflict`) and stores nothing;
   * a scope provisioned before the tenant receipt existed records it here, its role rows agreeing.
   */
  async setLifecycleLocal(
    scopeId: ScopeId,
    next: ScopeLifecycle,
    tenantId?: TenantId,
  ): Promise<LifecycleDelivery> {
    const out = await this.scopeStub(scopeId).setLifecycle(scopeLifecycle.parse(next), tenantId);
    if ('refused' in out) throw substratError('conflict', out.message);
    return lifecycleDelivery.parse(out);
  }

  /**
   * Mark one scope in THIS deployment a copy (#2005), behind the vertical's `/internal/mark-copy`:
   * the repair of a copy that predates the marker, which a CP-less coordinator reads for primacy.
   * The control plane decides which scopes (its directory says they are not primary) and audits.
   */
  /**
   * K-69: the platform's word that this deployment serves one scope for `tenantId`, held by the scope
   * itself (`ScopeDO.noteServed`), so its own alarm needs no sweeper's roster to tell (`ownPathHeld`).
   * The vertical's surface calls it where it notes the scope on its sweeper's roster: provision, seat
   * and reconcile. Made on the scope's object, whose alarm it gates; where a facet serves the scope,
   * the object refuses it and its supervisor keeps asking the sweeper.
   */
  async noteServedLocal(tenantId: TenantId, scopeId: ScopeId): Promise<{ noted: boolean }> {
    const stub = this.scopeNs.get(this.scopeNs.idFromName(scopeId)) as unknown as { noteServed(tenantId: TenantId): Promise<{ noted: boolean }> };
    return stub.noteServed(tenantId);
  }

  async markCopyLocal(scopeId: ScopeId, lineage: ScopeLineage): Promise<{ marked: boolean }> {
    assertCopyLineage(lineage);
    return { marked: await this.scopeStub(scopeId).markCopy() };
  }

  /**
   * Whether one scope in THIS deployment is a clean-room copy (#3108): classified a copy and loaded
   * from no other scope, as a clean-room preview is and a fork never is. The guard a seeded
   * preview's persona link is behind, read from the scope's own storage.
   */
  async isCleanRoomCopyLocal(scopeId: ScopeId): Promise<boolean> {
    return await this.scopeStub(scopeId).isCleanRoomCopy();
  }

  /**
   * 25d A: the world build open in one scope of THIS deployment, read from the scope's own storage:
   * when it began, or null when none is. The seeded preview's door reads it before it seats a world,
   * so a build still running, or one that never finished, is never read as built.
   */
  async worldBuildOpenedAtLocal(scopeId: ScopeId): Promise<string | null> {
    return await this.scopeStub(scopeId).worldBuildOpenedAt();
  }

  /** 25d A: open a world build in one scope at `at`, before its people are seated; false when one is open. */
  async openWorldBuildLocal(scopeId: ScopeId, at: string): Promise<boolean> {
    return await this.scopeStub(scopeId).openWorldBuild(at);
  }

  /** 25d A: close the world build opened at `at` once it has completed; false when it was not the one open. */
  async closeWorldBuildLocal(scopeId: ScopeId, at: string): Promise<boolean> {
    return await this.scopeStub(scopeId).closeWorldBuild(at);
  }

  /** Whether one scope in THIS deployment is classified a copy, read from its own storage (#4322). */
  async isCopyLocal(scopeId: ScopeId): Promise<boolean> {
    return await this.scopeStub(scopeId).isCopy();
  }

  /**
   * One page of subject access (D-74), read through this script's own DO binding. Not audited here:
   * `admin.readSubject` audits on this host, and the control plane audits a page it reads from a
   * vertical's deployment through `/internal/read-subject`.
   */
  async readSubjectLocal(scopeId: ScopeId, subjectId: string, page?: SubjectReadRequest): Promise<SubjectReadPage> {
    const stub = this.scopeStub(scopeId);
    // An RPC stub answers any method name, so an old ScopeDO is told apart by what it returns: one
    // without the read rejects the call, and that is refused rather than read as nothing held.
    const answer = await Promise.resolve(stub.readSubject?.(subjectId, page)).catch((err: unknown) => {
      if (err instanceof Error && /does not implement|is not a function/i.test(err.message)) return undefined;
      throw err;
    });
    if (answer === undefined) {
      throw substratError('unavailable', `scope ${scopeId} runs a ScopeDO from before subject access (D-74) — redeploy and retry`);
    }
    if ('failure' in answer && answer.failure) throw fromWireFailure(answer.failure);
    return answer as SubjectReadPage;
  }

  /** Scope-side half of an erasure, reached through this script's own DO binding. */
  async redactSubjectLocal(scopeId: ScopeId, subjectId: string): Promise<SubjectRedactionCounts> {
    const answer = await this.scopeStub(scopeId).redactSubject(subjectId);
    if (typeof answer === 'object' && 'failure' in answer && answer.failure) throw fromWireFailure(answer.failure);
    if (typeof answer === 'number' || !('jobRuns' in answer) || !('idempotencyResults' in answer) ||
        !Array.isArray(answer.intentIds) || !('vertical' in answer) || !isModuleErasureCounts(answer.vertical)) {
      throw substratError('unavailable', `scope ${scopeId} runs a DO whose subject erasure is incomplete — redeploy and retry`);
    }
    return answer as SubjectRedactionCounts;
  }

  /**
   * Clear a mistaken copy classification from one scope in THIS deployment (#2005), behind the
   * vertical's `/internal/clear-copy-mark`: staff's correction for a scope the directory says IS
   * primary. Refused for a scope classified a copy. A load's copied-events mark is never touched
   * (#2009), so a primary restored from another scope's backup runs its own effects again and
   * still never runs the work it copied.
   */
  async clearCopyMarkLocal(
    scopeId: ScopeId,
    lineage: ScopeLineage,
    /** #1722 (Codex #2008 r12–r13): the store as the caller means it, its load stamp and write
     *  revision, compared in the clear's own transaction; refused (412) if either moved. The
     *  platform's reconcile of a carry's destination sends it; staff send none. */
    expect?: LoadMarker,
  ): Promise<{ cleared: boolean }> {
    if (!isPrimaryScope(lineage)) {
      throw substratError('conflict', 'clear-copy-mark refused: the directory classifies this scope as a copy (a preview or a fork)');
    }
    const outcome = await this.scopeStub(scopeId).clearCopyMark(...(expect ? [expect] : []));
    if (outcome === 'changed') {
      throw substratError('precondition_failed', `clear-copy-mark refused: scope ${scopeId}'s store changed since its revision was read`);
    }
    return { cleared: outcome === 'cleared' };
  }

  /**
   * Re-apply the vertical's OWN role definitions to one scope, CP-lessly — the
   * repair half of `restoreScopeLocal`. A dump captured from a CP-FULL world
   * carries the scope's tuples but an EMPTY roles table (definitions live in
   * that world's directory), so a plain restore leaves grants the local checker
   * cannot expand: /me shows a role while every ctx.check denies. Roles are
   * code-defined and deterministic, so re-projecting after import is always
   * safe; scope-level tuples (the restored grants) are never touched.
   */
  async projectRolesLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
    roles: RoleDefinition[],
  ): Promise<void> {
    // #2447: the role set is defined here, so it is judged here, before anything is projected, and
    // (#2531) again inside the projection's unit, on the seats the scope holds as it writes.
    await this.refuseReservedRoleSet(roles, tenantId, scopeId);
    await this.projectJudged(tenantId, scopeId, projectedRoleRows(roles), []);
  }

  /**
   * #2531: what this host's own modules reserve and declare, for a unit that judges a role set in the
   * scope (`RoleJudge`); the scope class's are joined there.
   */
  private roleJudge(): RoleJudge {
    return { reserved: [...this.reservedKeys], declared: [...this.declaredKeys] };
  }

  /**
   * #2531: `applyProjectionReply` with the role set judged in its unit (`applyJudgedProjectionReply`).
   * A refusal there answers with the staff-facing prefix `refuseReservedRoleSet` gives a pre-check's.
   * A ScopeDO from before the judged method refuses the call itself, with nothing written.
   */
  private async projectJudged(
    tenantId: TenantId,
    scopeId: ScopeId,
    ...rest: Parameters<ScopeStubRpc['applyProjection']> extends [unknown, ...infer R] ? R : never
  ): Promise<SwitchedOff[]> {
    try {
      return unwrapReply(await this.scopeStub(scopeId).applyJudgedProjectionReply(this.roleJudge(), tenantId, ...rest));
    } catch (e) {
      if (errorCodeOf(e) === 'forbidden') {
        throw substratError('forbidden', `tenant ${tenantId}, scope ${scopeId}: the app's roles cannot be defined here: ${(e as Error).message}`);
      }
      throw e;
    }
  }

  /**
   * Wipe one scope DO's storage in THIS deployment — the reap half of an orchestrated
   * deleteSnapshot (§9). The fork-only refusal and the directory cleanup live on the
   * control plane, which calls the vertical's `/internal/delete-scope` before deleting
   * the row; this end just destroys its own bytes.
   */
  async deleteScopeLocal(scopeId: ScopeId, tenantId?: TenantId): Promise<void> {
    if (this.platformProof !== undefined) {
      // #3466: a supervisor may refuse the call at `destroyStorage`, so that runs first and the stores
      // are wiped only once it was admitted: a refusal then leaves the scope whole, stores included.
      // A failed wipe after it is retried as a whole, and destroying a destroyed scope is a no-op.
      await this.scopeStub(scopeId).destroyStorage();
      if (tenantId) await this.wipeScopeStores(tenantId, scopeId);
    } else {
      if (tenantId) await this.wipeScopeStores(tenantId, scopeId);
      await this.scopeStub(scopeId).destroyStorage();
    }
    // #1819: a deleted scope runs nothing; its claims go with it. Best effort, never a failed reap.
    await this.switchHoldsStub()
      .switchHoldRelease(scopeId, null, null)
      .catch(() => undefined);
  }

  /**
   * Dump one scope's tables from THIS deployment — the data half of a governed
   * `scope pull` (preview-and-snapshots.md §8/§9). Unlike the snapshot verb, this one
   * DOES move scope bytes across the boundary — that is its purpose, and why the
   * control-plane route in front of it is the gated, audited, masked-by-default
   * path (§6). The vertical's platform-gated `/internal/export` route calls it.
   */
  async exportScopeLocal(scopeId: ScopeId): Promise<ScopeDumpTable[]> {
    return this.scopeStub(scopeId).exportDump();
  }

  /**
   * `exportScopeLocal` with the store's load stamp, read in the same DO call (#1722): what a
   * carry's fenced wipe of the copy it leaves here expects. Behind the vertical's `/internal/export`.
   */
  async exportScopeStampedLocal(
    scopeId: ScopeId,
  ): Promise<{ tables: ScopeDumpTable[]; loadStamp: string | null; revision: string | null }> {
    return this.scopeStub(scopeId).exportDumpStamped();
  }

  /** Facet this host's own scope's outbox (#1239) — the vertical-host read. */
  async facetEventsLocal(scopeId: ScopeId, input: EventFacetInput): Promise<EventFacetResult> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).facetEventsIfHeld(input));
  }

  /** What one event set off (#1237) on this host's own scope — the vertical-host read. */
  async eventEffectsLocal(scopeId: ScopeId, input: EventEffectsInput): Promise<EffectsTree> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).eventEffectsIfHeld(input));
  }

  /** Everything one call emitted (#1237) on this host's own scope — the vertical-host read. */
  async invocationEventsLocal(scopeId: ScopeId, input: InvocationEventsInput): Promise<InvocationEvents> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).invocationEventsIfHeld(input));
  }

  /** Every delivery that gave up (#1525) on this host's own scope — the vertical-host read. */
  async deadLettersLocal(scopeId: ScopeId, input: DeadLettersInput): Promise<Page<DeadLetter>> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).deadLettersIfHeld(input));
  }

  /** One entity's lifecycle replayed (#1744) on this host's own scope — the vertical-host read. */
  async lifecycleFlowLocal(scopeId: ScopeId, input: LifecycleFlowInput): Promise<LifecycleFlowResult> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).lifecycleFlowIfHeld(input));
  }

  /** Business volumes per bucket (#1750) on this host's own scope — the vertical-host read. */
  async operationSeriesLocal(scopeId: ScopeId, input: OperationSeriesInput): Promise<OperationSeriesResult> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).operationSeriesIfHeld(input));
  }

  /** One event's causal chain (#1237) on this host's own scope — the vertical-host read. */
  async eventCauseLocal(scopeId: ScopeId, input: EventCauseInput): Promise<CauseChain> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).eventCauseIfHeld(input));
  }

  /** One record's event history (#1235) on this host's own scope — the vertical-host read. */
  async entityHistoryLocal(scopeId: ScopeId, input: EntityHistoryInput): Promise<Page<HistoryEntry>> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).entityHistoryIfHeld(input));
  }

  /** When this host's own scope applied each migration (#1236) — the vertical-host read. */
  async appliedMigrationsLocal(scopeId: ScopeId): Promise<AppliedMigration[]> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).appliedMigrationsIfHeld());
  }

  /**
   * This host's own scope's database size in bytes (#1524), the vertical-host read. A scope this
   * deployment does not hold is refused (#2541), not read as 0.
   */
  async databaseSizeLocal(scopeId: ScopeId): Promise<number> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).databaseSizeIfHeld());
  }

  /**
   * The Durable Object id this deployment's scope namespace derives for a scope (#3316): the hex
   * Cloudflare's analytics name an object by, which nothing outside this script can compute. The
   * platform records it so a billed row (rows written, duration) maps to its scope. `idFromName`
   * wakes nothing, so asking costs no request and reads no row; the scope is not asked whether it
   * is held here, because the platform asks the script its directory says holds the scope's data.
   */
  scopeObjectIdLocal(scopeId: ScopeId): string {
    return this.scopeNs.idFromName(scopeId).toString();
  }

  /**
   * The same id in the supervisor's class (#3466), where this deployment runs both scope classes; null
   * where it runs one. Cloudflare bills the two objects apart, and a scope in a facet uses both.
   */
  supervisedScopeObjectIdLocal(scopeId: ScopeId): string | null {
    return this.supervisedNs?.idFromName(scopeId).toString() ?? null;
  }

  /** This host's own scope's attachment bytes (#2501), the vertical-host read; refused as the size is. */
  async attachmentSizeLocal(scopeId: ScopeId): Promise<number> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).attachmentBytesIfHeld());
  }

  /**
   * Each scope store's size in this deployment (#2207). The control plane already
   * audited the ask; this end does not write the access log again.
   */
  async scopeStoreSizesLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ binding: string; bytes: number }[]> {
    this.refuseLocalStoresOnPlatform('size');
    return this.readScopeStoreSizes(tenantId, scopeId);
  }

  /**
   * Erase one subject from each scope store in this deployment (#2068). The control
   * plane calls this once on the serving script, then destroys the key itself.
   */
  async scopeStoreExportLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ binding: string; driver: string; tables: ScopeDumpTable[] }[]> {
    this.refuseLocalStoresOnPlatform('export');
    return this.exportScopeStores(tenantId, scopeId);
  }

  async scopeStoreImportLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
    stores: { binding: string; driver?: string; tables: ScopeDumpTable[] }[],
  ): Promise<void> {
    this.refuseUnusableScopeStores(stores);
    await this.importScopeStores(tenantId, scopeId, stores);
  }

  async scopeStoreEraseLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
    subjectId: string,
  ): Promise<{ binding: string; erased: number }[]> {
    this.refuseLocalStoresOnPlatform('erase');
    return this.eraseScopeStores(tenantId, scopeId, subjectId);
  }

  /**
   * On the platform hop this host holds no store object, so it cannot say what its stores
   * hold: an empty answer would read as "no stores" (#2242). It refuses instead, and the
   * control plane, which reaches the store script, is the one to ask.
   */
  private refuseLocalStoresOnPlatform(what: 'size' | 'export' | 'erase'): void {
    if (this.scopeStoreTransport === 'platform') {
      throw substratError(
        'unavailable',
        `this host reaches its scope stores through the platform and cannot ${what} them here; ask the control plane`,
      );
    }
  }

  /**
   * The oldest not-yet-drained events of this host's own scope (#1334) — the far end of
   * the control plane's `EventDrainDelegation`. Bounded the same way the audited verb is,
   * so a caller cannot ask this side for more than the other would.
   */
  async undrainedEventsLocal(scopeId: ScopeId, limit: number, offset?: number): Promise<UndrainedEvents> {
    const bounded = Math.min(Math.max(limit, 1), 1000);
    return undrainedEventsOf(heldOrRefused(scopeId, await this.scopeStub(scopeId).undrainedEventsReadIfHeld(bounded, undrainedOffsetOf(offset))));
  }

  /**
   * Stamp `drained_at` on this host's own scope (#1334) — the delegation's other half.
   * The instant is the control plane's, carried through, so the receipt it writes
   * beside its admin row names the same time the rows hold. No audit here: the
   * platform's `markEventsDrained` is the door, and this is what stands behind it.
   */
  async markEventsDrainedLocal(scopeId: ScopeId, eventIds: readonly string[], drainedAt: string): Promise<number> {
    return this.scopeStub(scopeId).markEventsDrained(eventIds, drainedAt);
  }

  /**
   * Reopen this host's own scope's drained rows (#1334) — the delegation's third half.
   * No audit here, as with the stamp: the platform's `redrainEvents` is the door.
   */
  async redrainEventsLocal(scopeId: ScopeId, drainedBefore: string): Promise<number> {
    return this.scopeStub(scopeId).redrainEvents(drainedBefore);
  }

  /**
   * The retention prune on this host's own scope (#1334) — the far end of the delegation's
   * `prune`. No audit here, as with the stamp: the platform's `pruneDrainedEvents` is the door.
   */
  async pruneDrainedEventsLocal(scopeId: ScopeId, drainedBefore: string, limit: number, due?: boolean): Promise<number> {
    return this.scopeStub(scopeId).pruneDrainedEvents(drainedBefore, limit, this.executorSubscribers(), due);
  }

  /** The executors an outbox row waits on before it may be pruned (#1334); the DO adds its consumers. */
  private executorSubscribers(): OutboxSubscriber[] {
    return outboxSubscribersOf([], this.executors);
  }

  /**
   * How many rows that reopen would touch, in this host's own scope (#1545) — the
   * read-only half a dry run asks for. A separate method rather than a flag on the one
   * above: the two return the same shape, so a lost argument would turn a count into a
   * reopen silently, and a name cannot be lost that way. No audit, like the reopen: the
   * platform's `redrainEvents` is the door, and a count egresses nothing to record.
   */
  async redrainCountLocal(scopeId: ScopeId, drainedBefore: string): Promise<number> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).redrainCountIfHeld(drainedBefore));
  }

  /**
   * RFC wire-signing §4: spend a signed call's nonce in this scope's own object, the one the
   * call's handler reaches through the same stub. The platform's entry calls it, through the host
   * the vertical registered, only after every other check of the envelope passed, and only for
   * the scope the verified envelope names. `true` once per nonce, `false` for a nonce already spent
   * or a claim after `until`, and a throw when the store is at its cap. The tenant is the one the
   * envelope names beside the scope; the object is keyed by the scope alone, so it is not read here.
   * No provisioned check: the call that provisions a scope spends its nonce there too.
   */
  async claimWireNonceLocal(_tenantId: TenantId, scopeId: ScopeId, nonce: string, until: number): Promise<boolean> {
    return this.scopeStub(scopeId).claimWireNonce(nonce, until);
  }

  /**
   * #3466 (broker RFC §6.2): hand a relayed message to the supervisor of the scope the router
   * resolved, as the door received it. The supervisor verifies the router's signature itself and
   * holds it to the instance it serves before its broker takes the message (`relaySigned`). A scope
   * served by the scope class as an object has no such method, so the call fails, and the sending
   * broker retries: the switch that sends relays here belongs only on a supervised deployment.
   */
  async relaySignedLocal(scopeId: ScopeId, proof: SignedRelayProof): Promise<RelayAnswer> {
    return this.scopeStub(scopeId).relaySigned(proof);
  }

  /**
   * The PITR bookmarks one scope recorded before its migration passes (#286) — the
   * rewind points a backout UI offers. Behind the vertical's platform-gated
   * `/internal/bookmarks`; the control plane is the gate and the auditor.
   */
  async migrationBookmarksLocal(
    scopeId: ScopeId,
  ): Promise<{ bookmark: string; takenAt: string; pending: string[] }[]> {
    return heldOrRefused(scopeId, await this.scopeStub(scopeId).migrationBookmarksIfHeld());
  }

  /**
   * Rewind one scope to a pre-migration bookmark (#286's backout) — schema AND data,
   * discarding every write since; the DO enforces the freshness window and restarts
   * itself to complete the restore. Behind the vertical's `/internal/rewind`.
   *
   * #1819: what the scope has switched off is held outside it first, so the rewound grants
   * run nothing until the switch is back in the scope. See `rewindHolding`.
   */
  async rewindScopeLocal(
    scopeId: ScopeId,
    bookmark: string,
    opts?: { force?: boolean; tenantId?: TenantId },
  ): Promise<{ rewindingTo: string }> {
    // #2314: the orphan sweep's fence first. The rewind can take rows away that a later restore
    // brings back, so their bytes must outlive the PITR window; no fence, no rewind.
    try {
      await this.fenceOrphanSweep(scopeId, opts?.tenantId);
    } catch (err) {
      throw new Error(`${REWIND_REFUSED}${err instanceof Error ? err.message : String(err)}`);
    }
    return this.rewindHolding(scopeId, () => this.scopeStub(scopeId).rewindToBookmark(bookmark, { force: opts?.force }));
  }

  /**
   * #2314: write the orphan sweep's restore fence for a scope whose state is about to be
   * replaced, into the tenant's attachment bucket, so no pass deletes its bytes while a row the
   * replacement takes away can still be restored. The tenant is the one named, else the scope's
   * own provision receipt. A scope whose tenant is neither holds no row the replacement could
   * take from it unless it holds an attachment row (a fresh scope, a clean-room preview), and
   * only then is it refused, because its bucket cannot be found. A tenant this script holds no
   * bucket for has no bytes here, so nothing is fenced. Throws when the fence cannot be written:
   * the caller refuses the replacement.
   */
  private async fenceOrphanSweep(scopeId: ScopeId, named?: TenantId): Promise<void> {
    let tenantId: TenantId | null = named ?? null;
    if (!tenantId) {
      const facts = await this.scopeStub(scopeId).sweepFenceFacts();
      if (!facts.tenant && !facts.holdsAttachments) return;
      tenantId = facts.tenant as TenantId | null;
    }
    if (!tenantId) {
      throw new Error(
        `the tenant of scope ${scopeId} is unknown (no provision receipt, and none was named), so the ` +
          `orphan-attachment sweep's restore fence (#2314) cannot be written. Reconcile the scope, or ` +
          `name its tenant, then retry`,
      );
    }
    const bucket = await this.attachmentBuckets(tenantId);
    if (!bucket) return;
    try {
      await fenceAttachmentSweep(r2TenantBlobStore(bucket), scopeId, this.orphanSweepClock());
    } catch (err) {
      throw new Error(
        `the orphan-attachment sweep's restore fence (#2314) could not be written for scope ${scopeId}: ` +
          `${err instanceof Error ? err.message : String(err)}. Nothing was replaced; retry once the attachment bucket answers`,
      );
    }
  }

  /**
   * #2314: one orphan-sweep pass over a scope's attachment bytes, judged by THIS deployment's
   * copy of the scope (`sweepOrphanAttachments` in the kernel has the guards). The caller is the
   * platform, and only for the deployment that serves the scope: the copy refuses to judge if it
   * is not the scope's provisioned primary, but a stale copy in an older version's script cannot
   * tell that it is stale.
   */
  async sweepOrphanAttachments(
    tenantId: TenantId,
    scopeId: ScopeId,
    request: OrphanSweepRequest = {},
  ): Promise<OrphanSweepReport> {
    // With a directory, it is the word on the scope, and it is read BEFORE the object is addressed,
    // since addressing a reaped or never-held object would wake an empty one: this tenant's, active,
    // a primary, and with no other script's copy that may hold rows this one lacks. A CP-less
    // deployment has none: its scope's own storage is the word (receipt, lifecycle, copy markers,
    // in the DO), and the copy ledger is the caller's to have read.
    let vouched = false;
    if (!this.cpLess) {
      const record = await this.cp.getScopeRecord(tenantId, scopeId);
      if (!record) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
      if (record.status !== 'active') {
        throw substratError('conflict', `refused: scope ${scopeId} is ${record.status}, and only an active scope's bytes are swept`);
      }
      if (!isPrimaryScopeRow(record)) {
        throw substratError('conflict', `refused: scope ${scopeId} is a copy, and a copy may not judge orphan attachments`);
      }
      // Every ledger entry of the scope, page by page, so no page can hide one: a pass needs all of
      // them settled (`SETTLED_COPY_STATES` is an allowlist), and stops at the first that is not.
      let after: { scriptRef: string; moveId: string } | undefined;
      for (;;) {
        const page = (await this.cp.listScopeScriptCopies({ tenantId, scopeId, limit: 100, ...(after ? { after } : {}) })).map(scopeScriptCopyOf);
        const unsettled = unsettledCopyRefusal(scopeId, page);
        if (unsettled) throw unsettled;
        const last = page[page.length - 1];
        if (page.length < 100 || !last) break;
        after = { scriptRef: last.scriptRef, moveId: last.moveId };
      }
      // The tenant's status too, as every door into a scope asks.
      await this.assertLive(tenantId, scopeId, 'sweepOrphanAttachments');
      vouched = true;
    } else if (request.copiesSettled !== true) {
      throw substratError(
        'conflict',
        `refused: this deployment cannot read the copy ledger, so a pass over scope ${scopeId} needs its caller ` +
          'to have found no unsettled copy of it (copiesSettled)',
      );
    }
    const stub = this.scopeStub(scopeId);
    const now = this.orphanSweepClock();
    const expected = request.expectedVersionId;
    const judge = (condemn: boolean) => async (ids: readonly string[], at: string) =>
      unwrapReply(await stub.orphanAttachmentsReply([...ids], at, tenantId, condemn, vouched, expected));
    // The scope's copy gives its verdict first, with no ids: every refusal it makes, and whether this
    // script is the one the platform routed the pass to, in the pass's own mode. So a destructive
    // pass routed to the wrong script is refused even when there is nothing to condemn.
    await judge(request.dryRun !== true)([], now);
    // A script with no attachment store for the tenant holds none of its bytes: a vertical whose
    // modules keep no files. Answered as that, marked, rather than the throw `resolveAttachmentStore`
    // makes for a write, so the platform's pass can tell it from a failure and from a store that held
    // nothing. A scope that holds an attachment row does keep files, so its missing store is a
    // misconfiguration, and it fails.
    const bucket = await this.attachmentBuckets(tenantId);
    if (!bucket) {
      if ((await stub.sweepFenceFacts()).holdsAttachments) throw missingAttachmentStore(tenantId, scopeId);
      return { listed: 0, candidates: 0, orphans: 0, deleted: 0, keys: [], dryRun: request.dryRun === true, bucket: 'none' };
    }
    const store = r2TenantBlobStore(bucket);
    const licence = (op: 'record' | 'read' | 'consume') => async (ids: readonly string[] = []) =>
      unwrapReply(await stub.orphanSweepLicenceReply(op, [...ids], now, tenantId, vouched, expected));
    return sweepOrphanAttachments(store, scopeId, {
      rowless: (ids) => judge(false)(ids, now),
      condemn: judge(true),
      license: async (ids) => {
        await licence('record')(ids);
      },
      licensed: () => licence('read')(),
      consume: async (ids) => {
        await licence('consume')(ids);
      },
    }, { now, ...(request.dryRun ? { dryRun: true } : {}), ...(request.limit !== undefined ? { limit: request.limit } : {}) });
  }

  registerModule(registration: ModuleRegistration): void {
    const manifest = moduleManifest.parse(registration.manifest);
    if (this.moduleIds.has(manifest.id)) {
      throw new Error(`module already registered: ${manifest.id}`);
    }
    assertModuleDeclared(this.permissions, manifest.id); // #2430
    // #2068: the same refusal the ScopeDO applies at code time, here at registration, so a
    // misdeclared erasure fails where it is registered on both hosts.
    moduleErasurePlan(registration);
    // D-85: the module's jobs, refused here as the scope object refuses them (a name taken, an undeclared key).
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
    // IN-SCOPE consumes only (#1705): a `from` entry is an import, handled under `imports`.
    const declaredConsumes = new Set(
      manifest.events.consumes.filter((c) => c.from === undefined).map((c) => c.type),
    );
    for (const eventType of Object.keys(registration.consumers ?? {})) {
      if (!declaredConsumes.has(eventType)) {
        throw new Error(
          `${manifest.id} registers a consumer for undeclared event type: ${eventType}`,
        );
      }
    }
    for (const name of Object.keys(registration.predicates ?? {})) {
      const existing = this.predicateNames.get(name);
      if (existing) {
        throw new Error(
          `guard predicate already contributed by ${existing}: ${name} (names are global)`,
        );
      }
      this.predicateNames.set(name, manifest.id);
    }
    // #1835: a forged `operations` is refused at construction too, before its scope ever wakes.
    assertBoundOperations(manifest.id, registration.operations);
    // #119: the trash rules, refused here too so a bad module fails at construction, not at its
    // scope's first wake. The scope holds the targets; the coordinator only needs the verdict.
    registerTrashTargets(
      manifest.id,
      new Set(Object.keys(registration.operations?.handlers ?? {})),
      registration.operations?.inputs,
      manifest.entityStates,
      manifest.schedules,
    );
    // #1705: after the checks above, so a refused module leaves nothing registered here.
    this.crossVertical.register(manifest, registration.imports, registration.withheld);
    this.moduleIds.add(manifest.id);
    if (registration.jobs) this.jobDeclarers.push({ manifest, jobs: registration.jobs });
    this.declaredJobs = jobs;
    // #3752: the keys its declared jobs' passes hold, and D-94: the keys its offers of a contract the
    // platform itself calls check. Its system principal holds both, seated with its schedules' keys.
    const systemKeys = [...new Set([...jobSystemKeysOf(registration.jobs), ...platformCalledOfferKeysOf(manifest.offers)])];
    if (systemKeys.length > 0) this.moduleSystemKeys.set(manifest.id, systemKeys);
    const jobKeys = jobSystemKeysOf(registration.jobs);
    if (jobKeys.length > 0) this.moduleJobKeys.set(manifest.id, jobKeys);
    if (manifest.offers?.length) this.moduleOffers.push({ id: manifest.id, offers: manifest.offers });
    for (const name of registration.operations?.queries ?? []) this.queries.add(name);
    noteReservedKeys(this.reservedKeys, manifest);
    noteDeclaredKeys(this.declaredKeys, manifest);
    if (manifest.schedules && manifest.schedules.length > 0) {
      this.moduleSchedules.set(manifest.id, manifest.schedules);
    }
    if (manifest.peers && manifest.peers.length > 0) {
      this.peerSources.push({ moduleId: manifest.id, peers: manifest.peers });
    }
    if (manifest.freshness && manifest.freshness.length > 0) {
      this.moduleFreshness.set(manifest.id, manifest.freshness);
    }
    this.migrationTotal += migrations.length;
    const ownOperations = new Set(Object.keys(registration.operations?.handlers ?? {}));
    for (const name of manifest.withdraws ?? []) {
      if (ownOperations.has(name)) {
        throw new Error(
          `${manifest.id} withdraws its own operation: ${name} (a module cannot withdraw itself — just don't register it)`,
        );
      }
      this.withdrawn.set(name, manifest.id);
      this.operations.delete(name);
      this.operationEntitlement.delete(name);
    }
    // #893: the facade validates what the DO will enforce. A schema declared for
    // an operation this module does not bind enforces nothing while reading as
    // coverage — refused here so it is caught at registration rather than never.
    const unboundInputs = Object.keys(registration.operations?.inputs ?? {}).filter(
      (name) => !ownOperations.has(name),
    );
    if (unboundInputs.length > 0) {
      throw new Error(
        `${manifest.id} declares operations.inputs for unbound operation(s): ` +
          `${unboundInputs.sort().join(', ')} — a schema on nothing reads as a parse that is not there`,
      );
    }
    const binding: OperationEntitlement = {
      moduleId: manifest.id,
      entitlementKey: manifest.entitlementKey,
      scheduledOperations: new Set((manifest.schedules ?? []).map((sch) => sch.operation)),
    };
    for (const name of Object.keys(registration.operations?.handlers ?? {})) {
      this.bindOperation(name);
      this.operationEntitlement.set(name, binding);
    }
  }

  defineOperation<I, O>(name: string, _handler: OperationHandler<I, O>): void {
    this.bindOperation(name);
  }

  private bindOperation(name: string): void {
    if (this.withdrawn.has(name)) return; // withdrawn by another manifest — never binds
    if (this.operations.has(name)) throw new Error(`operation already defined: ${name}`);
    this.operations.add(name);
  }

  // -- scope lifecycle ------------------------------------------------------

  // D-101: every write that creates or ends a scope of an app runs under that app's shared store hold
  // and clears its quiet records, so the store-script retention never deletes a script between a
  // scope coming or going and its own next look (`withStoreAppHold`). For a cut-over tenant the row
  // lands in the tenant's own object and reaches the directory's copy only after the drain; the window
  // this restarts is what covers that gap, since no delete follows a fresh quiet record.
  async provisionScope(actor: PlatformActorId, input: ProvisionScopeInput): Promise<void> {
    await withStoreAppHold(this.admin, actor, [input.vertical], () => this.provisionScopeCreating(actor, input));
  }

  /** `provisionScope`, answering whether this call created the directory row (#2555: an import's teardown). */
  private async provisionScopeCreating(actor: PlatformActorId, input: ProvisionScopeInput): Promise<boolean> {
    // Shared with the pure adapter so the defaults cannot drift between them.
    const record = resolveScopeRecord(input);
    // #2993: the type this provision gives the scope, by the kernel's rule, before anything is
    // written: an undeclared type, or one other than the type the directory records, is refused.
    // A host with no declared types reads nothing for it and takes 'home'. Part 4: a module-less
    // coordinator asked for another type of a vertical's scope judges it by the types the
    // vertical's deployed version declares (`verticalScopeTypePlan`); asked for none, or for
    // 'home', it reads nothing, as before.
    const own = this.scopeTypePlan;
    const plan = !own.declared && input.scopeType !== undefined && input.scopeType !== HOME_SCOPE_TYPE && record.vertical
      ? await this.verticalScopeTypePlan(record.vertical)
      : own;
    const typed = plan.declared;
    // #2995: a provision naming a parent reads the row too, for the link it may already hold.
    const recorded = typed || input.parentScopeId !== undefined ? await this.cp.getScopeRecord(input.tenantId, input.scopeId) : undefined;
    const scopeType = provisionedScopeType(
      plan,
      input.scopeType,
      recorded === undefined ? undefined : (recorded.scope_type ?? null),
      input.scopeId,
    );
    // #2995 (K-64): the parent link, judged before anything is written. A new child is held to its
    // parent's declared children, tenant, app, state and depth (`childScopeRefusal`); the directory
    // judges the parent's state and the link's fixedness again in the write's own unit, so an archive
    // of the parent landing between the two is refused there. Then (the owner's word on #3604's
    // fourth question) a new scope of a type other than home has a parent, unless it is a copy.
    const namedParent = recorded === undefined && input.parentScopeId === undefined
      ? null
      : provisionedParent(input.parentScopeId, recorded === undefined ? undefined : (recorded.parent_scope_id ?? null), input.scopeId);
    // #3625 (K-64): a new typed scope that names no parent is a child of its app's home scope, judged
    // below as any named parent is. Only where this host runs the scope's modules (`own.declared`) and so
    // fixes the link on the scope's own object itself: a module-less coordinator's vertical learns a link
    // from `/internal/provision`, which `provision-child` alone sends, so there it is named that way.
    const parentScopeId = recorded === undefined && namedParent === null && own.declared &&
        scopeType !== HOME_SCOPE_TYPE && record.forkedFrom === null && record.vertical !== null
      ? ((await this.cp.homeScopeOf(input.tenantId, record.vertical)) as ScopeId | null)
      : namedParent;
    if (recorded === undefined) {
      if (parentScopeId !== null) {
        const parent = await this.cp.getScopeRecord(input.tenantId, parentScopeId);
        const refusal = childScopeRefusal(
          plan,
          parentScopeId,
          parent && {
            tenantId: parent.tenant_id,
            status: parent.status,
            vertical: parent.vertical,
            type: parent.scope_type ?? HOME_SCOPE_TYPE,
            parentScopeId: parent.parent_scope_id ?? null,
            forkedFrom: parent.forked_from ?? null,
          },
          { tenantId: input.tenantId, vertical: record.vertical, type: scopeType },
        );
        if (refusal) throw refusal;
      }
      const parentless = parentlessScopeRefusal(scopeType, parentScopeId, record.forkedFrom, input.scopeId);
      if (parentless) throw parentless;
    }
    // #2993 (K-64): a sibling of an app that declares scope types claims the home as an install does,
    // judged by the directory in its own unit. Typed by this host's own declaration, or (a module-less
    // coordinator) by the vertical's deployed version's, read only for a sibling.
    const typedSibling = input.sibling === true && record.vertical !== null &&
      (plan.declared || (await this.verticalScopeTypePlan(record.vertical)).declared);
    const homeClaim = {
      vertical: record.vertical,
      type: scopeType,
      parentScopeId,
      forkedFrom: record.forkedFrom,
      kind: record.kind,
      install: input.install,
      sibling: input.sibling,
      typed: typedSibling,
    };
    // Fail-closed tenant gate throws out of the awaited cp call BEFORE migrate
    // or audit, so a rejected provision creates nothing and writes no audit row.
    const created = await this.directory('provisionScope',
      input.tenantId,
      input.scopeId,
      // #2993: the directory row records the type ('home' as NULL), and refuses a different one in
      // its own unit. An untyped host sends none and writes the row it always did.
      {
        ...(typed ? { ...record, scopeType: scopeType === HOME_SCOPE_TYPE ? null : scopeType } : record),
        // #2995: the link as the caller named it; the directory fixes it against its row. #3625: or the
        // home scope a typed scope's parent defaulted to above.
        ...(input.parentScopeId !== undefined
          ? { parentScopeId: input.parentScopeId }
          : recorded === undefined && parentScopeId !== null ? { parentScopeId } : {}),
        // #3625 (K-64): an install, which the directory refuses in its own unit while the app has a home
        // scope in the tenant (`secondHomeRefusal`). Sent only when it claims, so a write without it is
        // judged as before. #2993: `'sibling'` for a sibling of a typed app, refused in its own words.
        ...(claimsHome(homeClaim) ? { claimsHome: input.install === true ? true : ('sibling' as const) } : {}),
      },
      new Date().toISOString(),
    );
    await this.placeNewScope(input.scopeId);
    // #2993 part 3: the scope's own object records its type before anything migrates it, so its
    // first pass lays down only its type's tables. A host with no declared types asks nothing. A
    // coordinator judging by a vertical's types (part 4) does not either: the vertical's own
    // object is fixed by its `/internal/provision`, which the platform sends the type.
    if (own.declared) unwrapReply(await this.scopeStub(input.scopeId).fixScopeTypeReply(scopeType, input.scopeId));
    // #2995: and its parent, so a door of this host's own namespace judges a child as the directory does.
    if (own.declared && parentScopeId !== null) {
      unwrapReply(await this.scopeStub(input.scopeId).fixScopeParentReply(parentScopeId, input.scopeId));
    }
    // Instantiate the scope DO and trigger its lazy migration.
    await this.migrateAndRecord(input.tenantId, input.scopeId);
    // Scope-local permissions: a freshly-provisioned scope evaluates from its own
    // storage, so project the tenant's current roles/tuples into it (no-op when off,
    // or if migration threw above — a failed scope stays closed, never projected).
    await this.projectScope(input.tenantId, input.scopeId);
    // Project each registered module's SCHEDULE grants (#383): the system principal
    // holds exactly the permissions its schedules declared, on this scope, so
    // `ctx.check` resolves for scheduled work (the gate stays the check). Written to
    // the scope's own tuples, where the checker reads them — the same place the owner
    // grant and connection grants land. Idempotent, so a re-provision re-asserts them —
    // SEATED (#1659): a missing grant is recreated, a revoked one stays revoked. The
    // per-scope schedule kill switch is `revokeFromSystem` (#1666), and its OFF marker is
    // not a grant, so no reconcile can seat it away; `restoreToSystem` is the only way back.
    // (`grantToSystem` still clears a tuple's tombstone, but it does not move the switch.)
    const seats: { subject: string; relation: string; object: string; expires_at: string | null }[] = [];
    for (const moduleId of new Set([...this.moduleSchedules.keys(), ...this.moduleSystemKeys.keys()])) {
      // #2993 part 3: only the modules this scope's type runs seat their schedules' grants.
      if (!scopeTypeRuns(this.scopeTypePlan, scopeType, moduleId)) continue;
      const perms = new Set<string>();
      for (const s of this.moduleSchedules.get(moduleId) ?? []) for (const p of s.permissions) perms.add(p);
      // #3752, D-94: and the keys its declared jobs' passes and its platform-called offers hold.
      for (const p of this.moduleSystemKeys.get(moduleId) ?? []) perms.add(p);
      for (const perm of perms) {
        seats.push({ subject: `system:${moduleId}`, relation: `granted:${perm}`, object: `scope:${input.scopeId}`, expires_at: null });
      }
    }
    // #1706: every declared PEER holds its keys on the scope from provisioning on — the one
    // call (`peerSeats`) that makes "declared and installed" mean "live". Same seat as the
    // schedule grants above, so a grant a switch tombstoned stays tombstoned and a
    // switched-off peer gets nothing seated.
    for (const seat of peerSeats(collectPeers(this.peerSourcesOf(scopeType)), input.scopeId)) {
      seats.push({ subject: seat.subject, relation: seat.relation, object: seat.object, expires_at: null });
    }
    // #1674: re-assert the recorded OFF positions after the seat (`system-switch-record.ts`).
    // Only where this seat landed in the scope's real store — a CP-less host, or a scope
    // bound to no vertical. A scope a vertical's deployment serves is seated there, later,
    // and re-asserted after that deployment's reconcile instead.
    //
    // #1742: in the SAME unit as the seat, so no sweep can land between them; the re-assert
    // after it then finds them off, and audits what the unit moved.
    const ownStore = this.cpLess || record.vertical === null;
    const seatAt = new Date().toISOString();
    const carry = ownStore ? await this.recordedOffCarry(input.tenantId, input.scopeId, seatAt) : undefined;
    const switchedOff = await this.scopeStub(input.scopeId).seatTuples(
      seats,
      carry ? { scopeId: input.scopeId, at: seatAt, ...carry } : undefined,
    );
    if (ownStore) {
      await this.admin.reassertSystemSwitches(
        actor,
        { tenantId: input.tenantId, scopeId: input.scopeId },
        { appliedInUnit: switchedOff },
      );
    }
    // Audit a real provision only; an idempotent re-provision changed nothing.
    if (created) {
      await this.recordAdmin(
        actor,
        'provisionScope',
        { tenantId: input.tenantId, scopeId: input.scopeId, vertical: record.vertical },
        null,
        // #2993: a typed scope's audit row names its type, as on the pure host; a home scope's reads as it always did.
        // #2995: a child's names its parent.
        {
          ...record,
          ...(scopeType === HOME_SCOPE_TYPE ? {} : { scopeType }),
          ...(parentScopeId === null ? {} : { parentScopeId }),
        },
      );
    }
    return created;
  }

  /**
   * #2993 part 4: a vertical's scope types, as the version a new scope of it would run declares
   * them: the version its serving script serves, else the one its `prod` channel names. Read from
   * the stored manifest, unaudited, for the reason {@link versionImports} is. A vertical with no
   * such version, or one that declares no types, has the one `home` type.
   */
  private async verticalScopeTypePlan(slug: string): Promise<ScopeTypePlan> {
    const vertical = await this.cp.readVertical(slug);
    const versionId = vertical?.serving_version_id ?? (await this.cp.readChannel(slug, 'prod'))?.version_id;
    const version = versionId ? await this.cp.readVersion(versionId) : undefined;
    return scopeTypePlanOfManifest(version?.manifest_json);
  }

  /** #2993 part 3: the peer declarations of the modules a scope of `scopeType` runs. */
  private peerSourcesOf(scopeType: string): { moduleId: string; peers?: readonly PeerSpec[] }[] {
    return this.scopeTypePlan.declared
      ? this.peerSources.filter((p) => scopeTypeRuns(this.scopeTypePlan, scopeType, p.moduleId))
      : this.peerSources;
  }

  /**
   * #2993 part 3: the scope's type as its own object holds it, fixing it when `requested` names one.
   * Asked only when it can matter: this host declares types, or the caller named one (the object
   * judges that by its class's own declaration). Otherwise 'home', with no call, as before types.
   */
  private async scopeTypeAt(scopeId: ScopeId, requested?: string): Promise<string> {
    if (!this.scopeTypePlan.declared && requested === undefined) return HOME_SCOPE_TYPE;
    const stub = this.scopeStub(scopeId);
    return requested === undefined && this.scopeTypePlan.declared
      ? stub.scopeTypeHere()
      : unwrapReply(await stub.fixScopeTypeReply(requested, scopeId));
  }

  /**
   * #4137: a scope-role door's refusal as its throw. The scope answers the refusal as text, so the one
   * that is `scopeTypeRoleRefusal`'s is told apart here by asking it again for this scope, which costs
   * a read only on the way to a refusal. Said as itself (`roleNotOnScopeType`), so a platform
   * reconciling the scope ends the attempt rather than retrying a seat no retry can make.
   */
  private async roleSeatRefused(scopeId: ScopeId, roleKey: string, refusal: string) {
    if (this.scopeTypePlan.declared && scopeTypeRoleRefusal(this.scopeTypePlan, await this.scopeTypeAt(scopeId), roleKey) === refusal) {
      return roleNotOnScopeType(refusal);
    }
    return substratError('forbidden', refusal);
  }

  // Per-tenant relational stores (#301, PR-2 — the live D1 path). The coordinator holds
  // the platform's D1 credential (the same split secretBox uses: the DO records, it never
  // holds a key), the ControlPlaneDO serializes the ledger write, and the D1 REST client
  // does the actual mint. Unconfigured (dev without a CF credential, a CP-less vertical),
  // these fail loudly rather than silently no-op — a hosted vertical that declares a
  // `tenantStoreNeed` must not appear provisioned while its store does not exist.
  async provisionTenantStore(
    actor: PlatformActorId,
    input: TenantStoreProvisionInput,
  ): Promise<TenantStoreHandle> {
    const d1 = this.requireTenantStores(
      `provisionTenantStore(tenant=${input.tenantId} vertical=${input.vertical} binding=${input.binding})`,
    );
    // Fail closed on an unknown/non-active tenant, exactly as provisionScope does (§4.1's
    // "tenant is an FK string" hole). Checked here for the honest error; re-checked
    // inside the DO's ledger write, which is the serialization point that actually holds.
    const tenant = await this.cp.getTenant(input.tenantId);
    if (!tenant) {
      throw substratError('not_found', `cannot provision tenant store under unknown tenant: ${input.tenantId}`);
    }
    if (tenant.status !== 'active') {
      throw substratError('conflict',
        `cannot provision tenant store under non-active tenant (status: ${tenant.status}): ${input.tenantId}`,
      );
    }
    // Idempotent on (tenant, vertical, binding): a retried provision re-resolves the SAME
    // store rather than minting a second database (the K-31 ready-gate retries the whole
    // callback). An existing row short-circuits before any Cloudflare call and is NOT
    // re-audited — nothing changed.
    const existing = await this.cp.getTenantStore(input.tenantId, input.vertical, input.binding);
    if (existing) return { binding: input.binding, kind: 'relational', ref: existing.ref };
    // Mint the database, then record it. The name is deterministic so a provision that
    // crashed BETWEEN these two steps converges on the same database on retry (create
    // resolves a name collision to the existing id); the ledger row — not the name — is
    // the source of truth, carrying the D1 database_id Cloudflare assigned as the ref.
    const name = await tenantStoreDatabaseName(input.tenantId, input.vertical, input.binding);
    const ref = await d1.create(name);
    const stored = await this.directory('putTenantStoreAndAudit', {
      tenantId: input.tenantId,
      vertical: input.vertical,
      binding: input.binding,
      kind: 'relational',
      ref,
      createdAt: new Date().toISOString(),
    }, this.adminEntry(actor, 'provisionTenantStore', { tenantId: input.tenantId, vertical: input.vertical }, null,
      { binding: input.binding, kind: 'relational', ref }));
    if (stored.ref !== ref) {
      // A concurrent provision won the ledger write. One database is canonical — the
      // ledger's — so drop ours rather than orphan it (best-effort: a leaked delete
      // failure leaves an unreferenced empty database, never a wrong handle).
      await d1.remove(ref).catch(() => undefined);
      return { binding: input.binding, kind: 'relational', ref: stored.ref };
    }
    return { binding: input.binding, kind: 'relational', ref };
  }

  openTenantStore(handle: TenantStoreHandle): TenantRelationalStore {
    // The COORDINATOR-side open: out-of-band SQL over the D1 HTTP API — driving a store's
    // migrations externally, ops reads, tests. The request-time open happens in the
    // vertical's worker instead, against the real `d1` binding the platform attached to
    // the serving script (`env[tenantStoreBindingName(handle.binding, tenantId)]`, wrapped
    // by `d1TenantRelationalStore`) — which is also why `native` is null here: this store
    // has no in-process driver to hand out.
    const d1 = this.requireTenantStores(`openTenantStore(binding=${handle.binding})`);
    return {
      query: async <T>(sql: string, params: readonly SqlValue[] = []): Promise<T[]> =>
        (await d1.query(handle.ref, sql, params)).results as T[],
      exec: async (sql: string, params: readonly SqlValue[] = []) => ({
        changes: (await d1.query(handle.ref, sql, params)).changes,
      }),
      native: null,
    };
  }

  /** The injected D1 client, or a loud refusal naming what to configure — typed
   *  `unavailable` for the reason its blob-store twin below is (#828). */
  private requireTenantStores(what: string): D1TenantStores {
    if (!this.tenantStores) {
      throw substratError(
        'unavailable',
        `per-tenant stores are not configured on this host (#301): pass ` +
          `CloudflareScopeHostOptions.tenantStores (createD1TenantStores with the platform's ` +
          `Cloudflare credential) — refused ${what}`,
      );
    }
    return this.tenantStores;
  }

  async provisionBlobStore(
    actor: PlatformActorId,
    input: BlobStoreProvisionInput,
  ): Promise<BlobStoreHandle> {
    // Mirror of provisionTenantStore (#301) with R2 in place of D1: fail-closed tenant
    // gate, ledger idempotency, deterministic name so a crashed retry converges, DO
    // first-writer-wins with loser teardown.
    const r2 = this.requireBlobStores(
      `provisionBlobStore(tenant=${input.tenantId} vertical=${input.vertical} binding=${input.binding})`,
    );
    const tenant = await this.cp.getTenant(input.tenantId);
    if (!tenant) {
      throw substratError('not_found', `cannot provision blob store under unknown tenant: ${input.tenantId}`);
    }
    if (tenant.status !== 'active') {
      throw substratError('conflict',
        `cannot provision blob store under non-active tenant (status: ${tenant.status}): ${input.tenantId}`,
      );
    }
    const existing = await this.cp.getBlobStore(input.tenantId, input.vertical, input.binding);
    if (existing) return { binding: input.binding, kind: 'blob', ref: existing.ref };
    const name = await blobStoreBucketName(input.tenantId, input.vertical, input.binding);
    const ref = await r2.create(name);
    const stored = await this.directory('putBlobStoreAndAudit', {
      tenantId: input.tenantId,
      vertical: input.vertical,
      binding: input.binding,
      kind: 'blob',
      ref,
      createdAt: new Date().toISOString(),
    }, this.adminEntry(actor, 'provisionBlobStore', { tenantId: input.tenantId, vertical: input.vertical }, null,
      { binding: input.binding, kind: 'blob', ref }));
    if (stored.ref !== ref) {
      await r2.remove(ref).catch(() => undefined);
      return { binding: input.binding, kind: 'blob', ref: stored.ref };
    }
    return { binding: input.binding, kind: 'blob', ref };
  }

  /**
   * The injected R2 client, or a loud refusal naming what to configure.
   *
   * Typed `unavailable` (#828) for the reason `SecretBoxUnconfiguredError` is: this is a
   * DEPLOYMENT fact, not a fault in the caller's request — the same request succeeds
   * unchanged once the host is wired. Untyped, it reached the control-plane transport as
   * an unrecognised throw and was flattened to a bare `500 internal error`, so a message
   * that names its own fix was discarded at the boundary and the operator was left
   * unable to tell a missing client from a bad scope id.
   */
  private requireBlobStores(what: string): R2BlobStores {
    if (!this.blobStores) {
      throw substratError(
        'unavailable',
        `per-tenant blob stores are not configured on this host (#473): pass ` +
          `CloudflareScopeHostOptions.blobStores (createR2BlobStores with the platform's ` +
          `Cloudflare credential) — refused ${what}`,
      );
    }
    return this.blobStores;
  }

  async attachments(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ScopeAttachments> {
    // Same fail-closed lifecycle gate + lazy-migration as getScope (#473). The permission
    // gates and metadata facts live in the ScopeDO (per-scope serialization, spine event
    // in the same transaction); bytes go straight to the per-tenant R2 bucket through the
    // binding the vertical's worker resolved — never through the DO.
    await this.assertLive(tenantId, scopeId, 'attachments');
    await this.migrateAndRecord(tenantId, scopeId);
    const store = await this.resolveAttachmentStore(tenantId);
    return this.buildAttachmentSurface({ principal }, tenantId, scopeId, store);
  }

  async openDownloadLink(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    attachmentId: string,
    options?: AttachmentOpenOptions,
  ): Promise<OpenedAttachmentStream | null> {
    await this.assertLive(tenantId, scopeId, 'openDownloadLink');
    await this.migrateAndRecord(tenantId, scopeId);
    const minter = unwrapReply(await this.scopeStub(scopeId).downloadLinkResolveReply(secret, attachmentId, tenantId, scopeId));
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
    await this.assertLive(tenantId, scopeId, 'inspectUploadLink');
    await this.migrateAndRecord(tenantId, scopeId);
    return unwrapReply(
      await this.scopeStub(scopeId).uploadLinkInspectReply(secret, tenantId, scopeId, target, idempotencyKey),
    ).view;
  }

  async redeemUploadLink(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    input: UploadLinkRedeemInput,
  ): Promise<RedeemedUploadLink> {
    await this.assertLive(tenantId, scopeId, 'redeemUploadLink');
    await this.migrateAndRecord(tenantId, scopeId);
    const stub = this.scopeStub(scopeId);
    // The target first (the kernel judges it before the state), so a wrong path never reads as
    // gone; a replay (#2315) is answered from the inspection and never reaches the write.
    const inspect = async () =>
      unwrapReply(await stub.uploadLinkInspectReply(secret, tenantId, scopeId, input.entity, input.idempotencyKey));
    return redeemOrReplayUploadLink(inspect, input, async ({ view, mintedBy }) => {
      const store = await this.resolveAttachmentStore(tenantId);
      // A fresh id per request, so its key is its own: compensating a refusal can never remove
      // the bytes of the redemption that won the link.
      const id = ulid();
      const key = attachmentBlobKey(scopeId, id);
      const filename = view.filename ?? input.filename;
      // Recorded as it is judged: the essence, never a parameter or a stray space.
      const contentType = normalizeUploadMediaType(input.contentType);
      // Bytes first, row second, exactly as an upload: a refusal (size, type, a lost key, a link
      // someone else spent first) compensates the object away, and the link is unspent with it.
      // A lost reply keeps the bytes (`compensatingRefusal`), and a retry carrying the same
      // `Idempotency-Key` is answered as a replay (#2315).
      const record = await putAttachmentBytes(
        store,
        key,
        { id, entity: view.entity, filename, contentType, visibility: view.visibility, createdBy: mintedBy, createdAt: new Date().toISOString() },
        input.body,
        workerdSha256,
      );
      return unwrapReply(await compensatingRefusal(store, key, () =>
        stub.attachmentRedeemUploadLinkReply(record, secret, tenantId, scopeId, input.idempotencyKey),
      ));
    });
  }

  async getSystemAttachments(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<SystemAttachments> {
    // Reuse the system invoke door's module, tenant and lifecycle gate, and its rewind gate
    // (#1834). The DO authorizes each open against the attachment target's read permission as
    // system:<moduleId>; the worker reads bytes only after that gate succeeds. A remove (#3434)
    // is decided and committed in the DO (row + event, attributed to the module), and the bytes
    // are deleted here after it, as a person's remove deletes them. K-64 (#2995): a child is refused
    // as `getSystemScope` refuses it.
    await this.assertSystemDirectAccess(tenantId, scopeId);
    return this.systemAttachmentsThrough(await this.openSystemDoor(moduleId, tenantId, scopeId), moduleId, tenantId, scopeId);
  }

  /**
   * The system file surface over a door already opened — `getSystemAttachments`' own, or a job
   * pass's (#3443), which shares the door `pass.scope()` acts through so its "not now" defers the
   * pass whichever of the two the handler called.
   */
  private async systemAttachmentsThrough(
    door: SubjectDoor,
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<SystemAttachments> {
    const store = await this.resolveAttachmentStore(tenantId);
    const stub = this.scopeStub(scopeId);
    const authorize = (attachmentId: string) =>
      door.through<AttachmentRecord | null>(async (instance) =>
        unwrapReply(await stub.systemAttachmentAuthorizeReply(attachmentId, moduleId, tenantId, scopeId, instance)),
      );
    return {
      open: async (attachmentId) => {
        const record = await authorize(attachmentId);
        return record ? this.openAttachmentBytes(store, scopeId, record) : null;
      },
      // #3752: a container pass reads a file as it is read, never whole into the worker.
      openStream: async (attachmentId, options) => {
        const record = await authorize(attachmentId);
        return record ? openAttachmentByteStream(store, attachmentBlobKey(scopeId, record.id), record, workerdSha256, options?.range) : null;
      },
      // #3752: a module's own file (a container pass's output). Bytes first, row second, as every
      // upload: an answered refusal compensates the object away (`compensatingRefusal`).
      upload: async (input) => {
        const id = ulid();
        const key = attachmentBlobKey(scopeId, id);
        const fields = {
          id,
          entity: input.entity,
          filename: input.filename,
          contentType: input.contentType,
          visibility: input.visibility,
          createdBy: JSON.stringify({ system: moduleId }),
          createdAt: new Date().toISOString(),
        };
        const record = await putAttachmentBytes(store, key, fields, input.body, workerdSha256);
        return door.through<AttachmentRecord>(async (instance) =>
          unwrapReply(await compensatingRefusal(store, key, () => stub.systemAttachmentAddReply(record, moduleId, tenantId, scopeId, instance))),
        );
      },
      remove: async (attachmentId) => {
        const removed = await door.through<AttachmentRecord | null>(async (instance) =>
          unwrapReply(await stub.systemAttachmentRemoveReply(attachmentId, moduleId, tenantId, scopeId, instance)),
        );
        // Row (and event) first, bytes second: at worst an orphaned object, never a dangling row.
        if (removed) await store.delete(attachmentBlobKey(scopeId, removed.id)).catch(() => {});
        return removed;
      },
    };
  }

  async getConnectorAttachments(
    connectionId: ConnectionId,
    scopeId: ScopeId,
    forEvent?: { eventId: string },
    of?: ConnectionOfTenant,
  ): Promise<ScopeAttachments> {
    // The exact door `getConnectorScope` opens — same (tenant, vertical) gate — but it
    // returns the attachment surface instead of the invoke stub, gated as the connection
    // rather than a principal (#476).
    const conn = await this.cp.readConnection(connectionId, of?.tenantId);
    if (!conn) throw new Error(`connection not found: ${connectionId}`);
    if (conn.revoked_at) throw new Error(`connection ${connectionId} is revoked`);
    const scope = await this.cp.getScopeRecord(conn.tenant_id, scopeId);
    if (!scope) throw substratError('not_found', `unknown scope for connection: ${scopeId}`);
    if (scope.vertical !== conn.vertical) {
      throw new Error(
        `connection ${connectionId} is for app '${conn.vertical}' and scope ${scopeId} ` +
          `runs '${scope.vertical ?? 'none'}'`,
      );
    }
    await this.validateScopeAccess(conn.tenant_id as TenantId, scopeId, 'getConnectorAttachments');
    // #574: same delegation as getConnectorScope. `upload` is the verb the reconcile
    // path needs (landing the sealed PDF) and `open` the one the outbound path needs
    // (sending the vertical's own document, #711). `list` and `remove` still fail
    // loudly rather than pretending — and `list` stays undelegated on purpose, not
    // for want of plumbing: a connector picks the document it sends by id, so a
    // search seam would only create the ambiguity the id design removes.
    if (this.connectorDelegation) {
      const delegation = this.connectorDelegation;
      const tenant = conn.tenant_id as TenantId;
      const vertical = conn.vertical;
      const notDelegated = (verb: string) => async (): Promise<never> => {
        throw new Error(
          `connector attachment ${verb} is not delegated (#574) — upload and open are the ` +
            `verbs that cross the /internal seam to the serving deployment`,
        );
      };
      const openArgs = (attachmentId: string) => ({
        connectionId,
        tenantId: tenant,
        scopeId,
        vertical,
        attachmentId,
        // #726 remedy B: the delivery, resolved at the far end against the
        // deployment's own outbox. Absent outside a dispatch, where the ordinary
        // permission check still applies.
        eventId: forEvent?.eventId,
      });
      return {
        upload: (upload) =>
          delegation.uploadAttachment({ connectionId, tenantId: tenant, scopeId, vertical, upload }),
        open: (attachmentId) => delegation.openAttachment(openArgs(attachmentId)),
        // #2514: streamed over the seam when the embedder can. One that cannot reads the bytes whole,
        // as `open` does, and hands them on as a stream, so the verb still works and holds what it did.
        openStream: async (attachmentId) => {
          if (delegation.openAttachmentStream) return delegation.openAttachmentStream(openArgs(attachmentId));
          const opened = await delegation.openAttachment(openArgs(attachmentId));
          return opened && { record: opened.record, body: bytesStream(opened.body), contentType: opened.contentType };
        },
        list: notDelegated('list'),
        remove: notDelegated('remove'),
        // #1575: undelegated for `list`'s reason — a connector picks a document by id.
        search: notDelegated('search'),
      };
    }
    await this.migrateAndRecord(conn.tenant_id as TenantId, scopeId);
    const store = await this.resolveAttachmentStore(conn.tenant_id as TenantId);
    return this.buildAttachmentSurface(
      { connectionId },
      conn.tenant_id as TenantId,
      scopeId,
      store,
      forEvent,
    );
  }

  /** Resolve the per-tenant R2 blob store, or fail closed. */
  private async resolveAttachmentStore(tenantId: TenantId): Promise<TenantBlobStore> {
    const bucket = await this.attachmentBuckets(tenantId);
    if (!bucket) {
      throw new Error(
        `no attachment bucket resolved for tenant ${tenantId} (#473, #1995) — this script has no ` +
          `${blobStoreBindingName(ATTACHMENT_BLOB_BINDING, tenantId)} binding. An app whose modules declare ` +
          `attachmentTargets gets one per installed tenant once it is pushed with a CLI that declares the ` +
          `store (re-push); off the platform, pass CloudflareScopeHostOptions.attachmentBuckets.`,
      );
    }
    return r2TenantBlobStore(bucket);
  }

  /**
   * The `ScopeAttachments` surface, gated as either a principal or a connection (#473/#476).
   * The subject decides two things: `createdBy` on the record, and the `connectionId` threaded
   * to the DO so its permission gate resolves against `connection:<id>` grants (and a denial is
   * attributed to the connection, not a laundered principal). Bytes never cross the DO boundary.
   */
  private buildAttachmentSurface(
    subject:
      | { principal: PrincipalId }
      | { connectionId: ConnectionId }
      | { capabilitySession: string },
    tenantId: TenantId,
    scopeId: ScopeId,
    store: TenantBlobStore,
    /** The delivery admitting this surface's reads (#726 remedy B), when there is one. */
    forEvent?: { eventId: string },
  ): ScopeAttachments {
    const stub = this.scopeStub(scopeId);
    if ('capabilitySession' in subject) {
      // #1686: a capability session. Its own ScopeDO verbs rather than a trailing argument
      // on the principal ones, so a DO that predates them fails the call (no such RPC
      // method) instead of ignoring the session and checking as someone else. Writes go to
      // the DO only to be refused and recorded — never to the blob store.
      const hash = subject.capabilitySession;
      return {
        upload: async (input) =>
          unwrapReply(
            await stub.capabilityAttachmentRefuseWrite(hash, tenantId, scopeId, 'attachments.upload', {
              entityType: input.entity.entityType,
            }),
          ),
        list: async (entity) =>
          unwrapReply(await stub.capabilityAttachmentList(entity, hash, tenantId, scopeId)),
        open: async (attachmentId) => {
          const record = unwrapReply(
            await stub.capabilityAttachmentOpen(attachmentId, hash, tenantId, scopeId),
          );
          return record ? this.openAttachmentBytes(store, scopeId, record) : null;
        },
        openStream: async (attachmentId, options) => {
          const record = unwrapReply(
            await stub.capabilityAttachmentOpen(attachmentId, hash, tenantId, scopeId),
          );
          return record
            ? openAttachmentByteStream(store, attachmentBlobKey(scopeId, record.id), record, workerdSha256, options?.range)
            : null;
        },
        remove: async (attachmentId) =>
          unwrapReply(
            await stub.capabilityAttachmentRefuseWrite(hash, tenantId, scopeId, 'attachments.remove', {
              attachmentId,
            }),
          ),
        search: async (term, options) => {
          // Judged here too, so a short term reaches the caller as `SearchTermTooShort`
          // rather than as a message that crossed the RPC boundary. The DO judges again.
          searchMatchExpression(term, 'prefix');
          return unwrapReply(
            await stub.capabilityAttachmentSearch(term, searchLimit(options?.limit), hash, tenantId, scopeId),
          );
        },
      };
    }
    const connectionId = 'connectionId' in subject ? subject.connectionId : undefined;
    const createdBy = 'principal' in subject ? subject.principal : subject.connectionId;
    // The DO needs SOME principal-shaped value for `ctx.principal`; for a connection it is
    // the connection id, and the honest attribution rides the event actor — the same trick
    // `buildStub` uses for the invoke path.
    const asPrincipalId = ('principal' in subject
      ? subject.principal
      : (subject.connectionId as unknown as PrincipalId)) as PrincipalId;
    // The read gate, asked in the DO before the blob store is touched: a refused read never reaches it.
    const authorizeRead = async (attachmentId: string) =>
      unwrapReply(
        await stub.attachmentAuthorizeReply(attachmentId, 'read', asPrincipalId, tenantId, scopeId, connectionId, forEvent?.eventId),
      );
    return {
      upload: async (input) => {
        const id = ulid();
        const key = attachmentBlobKey(scopeId, id);
        const fields = {
          id,
          entity: input.entity,
          filename: input.filename,
          contentType: input.contentType,
          visibility: input.visibility,
          createdBy,
          createdAt: new Date().toISOString(),
        };
        // A streamed body is the case where bytes are the cost, so the write gate is asked before
        // the first one is read (#2516). The row's own check below stays: this one is only early.
        if (isSizedByteStream(input.body)) {
          await askAttachmentWriteGate(stub, input.entity, asPrincipalId, tenantId, scopeId, connectionId);
        }
        // Bytes first, row second — a crash between the two leaves an orphaned object (#2314);
        // a refused gate compensates, and only an answered refusal does (`compensatingRefusal`).
        // A streamed body is hashed and counted as R2 reads it (#2498).
        const record = await putAttachmentBytes(store, key, fields, input.body, workerdSha256);
        return unwrapReply(await compensatingRefusal(store, key, () =>
          stub.attachmentAddReply(record, asPrincipalId, tenantId, scopeId, connectionId),
        ));
      },
      list: async (entity) =>
        unwrapReply(await stub.attachmentListReply(entity, asPrincipalId, tenantId, scopeId, connectionId)),
      open: async (attachmentId) => {
        const record = await authorizeRead(attachmentId);
        return record ? this.openAttachmentBytes(store, scopeId, record) : null;
      },
      // #2514: the same gate, then the bytes as R2 reads them, checked against the record as they pass.
      openStream: async (attachmentId, options) => {
        const record = await authorizeRead(attachmentId);
        return record
          ? openAttachmentByteStream(store, attachmentBlobKey(scopeId, record.id), record, workerdSha256, options?.range)
          : null;
      },
      remove: async (attachmentId) => {
        const removed = unwrapReply(
          await stub.attachmentRemoveReply(attachmentId, asPrincipalId, tenantId, scopeId, connectionId),
        );
        if (removed) await store.delete(attachmentBlobKey(scopeId, removed.id)).catch(() => {});
        return removed;
      },
      search: async (term, options) => {
        if (forEvent) {
          // The delivery-admitted surface reads the ONE attachment its delivery names.
          throw new Error('attachments.search is not available on a delivery-scoped surface');
        }
        searchMatchExpression(term, 'prefix');
        return unwrapReply(
          await stub.attachmentSearch(term, searchLimit(options?.limit), asPrincipalId, tenantId, scopeId, connectionId),
        );
      },
    };
  }

  /**
   * The bytes of an attachment the ScopeDO has already AUTHORIZED, read from the blob store
   * and held to the record's sha256 — one path for every subject, so a capability's download
   * meets the same integrity checks a principal's does.
   */
  private async openAttachmentBytes(
    store: TenantBlobStore,
    scopeId: ScopeId,
    record: AttachmentRecord,
  ): Promise<OpenedAttachment> {
    const obj = await store.get(attachmentBlobKey(scopeId, record.id));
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
  }

  async importScope(
    actor: PlatformActorId,
    input: ProvisionScopeInput,
    dump: ScopeDumpInput,
  ): Promise<void> {
    await withStoreAppHold(this.admin, actor, [input.vertical], () => this.importScopeFrom(actor, input, dump, true));
  }

  /**
   * `importScope`, with its role judgement (#2555) when `judge`, made before the scope is created so a
   * refused import leaves nothing behind. A snapshot passes false: it is the platform's copy of a live
   * scope of this host, made at once, so its seats are the ones that scope holds now (K-55).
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
    if (judge) await this.refuseDumpRoles(input.tenantId, null, dump);
    // Create the destination scope (directory row + DO + lazy migrate); the DO then
    // replaces its provisioned schema with the dump wholesale (drop-then-replay), so
    // the end state is the dump, at the source's frontier. Provenance is stamped from
    // the dump unless the caller set it (§3: a fork always records its origin).
    // #2993 part 3: a copy is a scope of its source's type — the type names the tables the dump
    // carries. The caller's type when it names one, else the source's, when the directory holds it.
    const source = input.scopeType === undefined && this.scopeTypePlan.declared
      ? await this.cp.getScopeRecord(input.tenantId, dump.scopeId as ScopeId)
      : undefined;
    const copiedType = input.scopeType ?? (source ? (source.scope_type ?? HOME_SCOPE_TYPE) : undefined);
    const created = await this.provisionScopeCreating(actor, {
      ...input,
      ...(copiedType === undefined ? {} : { scopeType: copiedType }),
      forkedFrom: input.forkedFrom ?? (dump.scopeId as ScopeId),
      forkedAt: input.forkedAt ?? dump.capturedAt,
    });
    // A fork: its callers (snapshotScope) hand it a dump the platform exported.
    const load = { sourceScopeId: dump.scopeId as ScopeId, exact: true };
    // #2555: an import lands with the directory's current permission state, as a restore does. A
    // snapshot is left as it was: a same-instant copy of a live scope the fan-out keeps current.
    const projection = judge ? await this.loadProjectionFor(input.tenantId, input.vertical, input.scopeId) : undefined;
    let reprojected: Reprojected | undefined;
    if (projection === undefined) await this.scopeStub(input.scopeId).importDump(dump.tables, input.scopeId, load);
    else {
      try {
        await this.loadProjected(input.scopeId, dump.tables, load, projection, 'import');
      } catch (e) {
        if (loadRoleRefusals.has(e as Error)) await this.dropRefusedImport(actor, input.tenantId, input.scopeId, created);
        throw e;
      }
    }
    // The second read comes before the stores, so a scope taken down here has none of the dump's
    // store rows either.
    if (projection) {
      const converged = await this.convergeLoadedProjection(input.tenantId, input.scopeId, input.vertical, projection, 'import');
      reprojected = converged.reprojected;
      if ('error' in converged) {
        // A scope this call created is not activated, and goes as a refused import does. One that
        // existed has had its rows replaced by the committed load, so its stores follow the load
        // (as a restore's do) and the import is recorded first.
        if (created) await this.dropRefusedImport(actor, input.tenantId, input.scopeId, created);
        else {
          await this.importScopeStores(input.tenantId, input.scopeId, dump.stores);
          await this.recordImport(actor, input, dump, reprojected);
        }
        throw converged.error;
      }
    }
    await this.importScopeStores(input.tenantId, input.scopeId, dump.stores);
    await this.admin.activateScope(actor, input.tenantId, input.scopeId);
    await this.recordImport(actor, input, dump, reprojected);
  }

  private async recordImport(actor: PlatformActorId, input: ProvisionScopeInput, dump: ScopeDumpInput, reprojected: Reprojected | undefined): Promise<void> {
    await this.recordAdmin(
      actor,
      'importScope',
      { tenantId: input.tenantId, scopeId: input.scopeId },
      null,
      { sourceScopeId: dump.scopeId, tables: dump.tables.length, capturedAt: dump.capturedAt, ...(reprojected ? { reprojected } : {}) },
    );
  }

  async restoreScope(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    dump: ScopeDumpInput,
    opts?: { sourceScopeId?: ScopeId },
  ): Promise<StoreErasureReplay | void> {
    // Read for the store hold only, so unaudited: the held body reads and audits it as before.
    const rec = await this.cp.getScopeRecord(tenantId, scopeId);
    return withStoreAppHold(this.admin, actor, [rec?.vertical], () => this.restoreScopeHeld(actor, tenantId, scopeId, dump, opts));
  }

  private async restoreScopeHeld(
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
    // #2555: judged before the fence, so a refused restore moves nothing.
    await this.refuseDumpRoles(tenantId, scopeId, dump);
    // #2555: the directory's state the load projects, judged again in its unit against the seats it loads.
    const projection = await this.loadProjectionFor(tenantId, existing.vertical, scopeId);
    // #2314: the load replaces the scope's rows, so the orphan sweep is fenced first.
    await this.fenceOrphanSweep(scopeId, tenantId);
    // #1742: a dump from before a switch was pulled brings the module's grants back live, so
    // the directory's recorded-off modules go back off in the replay's own event. Only where
    // this is the scope's real store, as for the provision's seat above; a hosted scope is
    // restored in its deployment, which the platform carries the same list to.
    const ownStore = this.cpLess || existing.vertical === null;
    const replayAt = new Date().toISOString();
    const carry = ownStore ? await this.recordedOffCarry(tenantId, scopeId, replayAt) : undefined;
    const { switchedOff, moduleObjects } = await this.loadProjected(
      scopeId,
      dump.tables,
      { switchOff: carry ? { at: replayAt, ...carry } : undefined, sourceScopeId: opts?.sourceScopeId ?? (dump.scopeId as ScopeId) },
      projection,
      'restore',
    );
    await this.importScopeStores(tenantId, scopeId, dump.stores);
    const replay = await this.replayShreddedStoreErasures(
      actor,
      tenantId,
      scopeId,
      (opts?.sourceScopeId ?? dump.scopeId) as ScopeId,
    );
    // The load has committed, so a re-projection refused or failed is recorded with the restore and
    // the switches still go back off below; it is thrown last, loud.
    const converged = projection ? await this.convergeLoadedProjection(tenantId, scopeId, existing.vertical, projection, 'restore') : {};
    const reprojected = converged.reprojected;
    await this.recordAdmin(
      actor,
      'restoreScope',
      { tenantId, scopeId },
      null,
      {
        sourceScopeId: dump.scopeId,
        tables: dump.tables.length,
        capturedAt: dump.capturedAt,
        // #2820: only where this load IS the scope's store. A hosted scope is loaded again in its
        // deployment after this row is written, so what this copy took would say nothing true there.
        ...(ownStore ? { moduleObjects } : {}),
        ...replay,
        ...(reprojected ? { reprojected } : {}),
      },
    );
    if (carry) {
      await this.admin.reassertSystemSwitches(actor, { tenantId, scopeId }, { appliedInUnit: switchedOff });
    }
    if ('error' in converged) throw converged.error;
    return replay;
  }

  /**
   * #1742, #2029: what this host's own unit carries of the directory's record — the modules and
   * the peers recorded OFF on the scope, each with the ones held there only by a tenant-level
   * grant (#1823, #2030). Undefined when nothing is recorded off, so such a unit is unchanged.
   */
  private async recordedOffCarry(tenantId: TenantId, scopeId: ScopeId, at: string): Promise<RecordedOffCarry | undefined> {
    const [modules, peers] = await Promise.all([
      this.recordedOff('system', tenantId, scopeId, at),
      this.recordedOff('peer', tenantId, scopeId, at),
    ]);
    if (!modules.keys.length && !peers.keys.length) return undefined;
    return {
      moduleIds: modules.keys,
      tenantHeld: modules.tenantHeld,
      verticals: peers.keys,
      tenantHeldVerticals: peers.tenantHeld,
      fences: switchFencesCarried([
        ['system', modules],
        ['peer', peers],
      ]),
    };
  }

  /** The subjects of one kind the directory records OFF on the scope, and of those the tenant-held ones. */
  private async recordedOff(
    kind: SwitchKind,
    tenantId: TenantId,
    scopeId: ScopeId,
    at: string,
  ): Promise<{ keys: string[]; tenantHeld: string[]; fences: Map<string, string> }> {
    // #2045: the OFF rows and their fences in one read, so every key carried has its own row's fence.
    const fences = new Map(
      (await this.cp.switchRecordStatesOf(kind, tenantId, scopeId))
        .filter(([, row]) => row.position === 'off')
        .map(([key, row]) => [key, row.fence]),
    );
    const keys = [...fences.keys()];
    if (!keys.length) return { keys, tenantHeld: [], fences };
    return { keys, tenantHeld: await this.cp.tenantHeldOf(kind, tenantId, keys, at), fences };
  }

  async snapshotScope(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    opts?: { kind?: string; expiresAt?: string },
  ): Promise<ScopeId> {
    // Read for the store hold only, so unaudited: the held body reads and audits it as before.
    const rec = await this.cp.getScopeRecord(tenantId, scopeId);
    return withStoreAppHold(this.admin, actor, [rec?.vertical], () => this.snapshotScopeHeld(actor, tenantId, scopeId, opts));
  }

  private async snapshotScopeHeld(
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
    return snapshotId;
  }

  async deleteSnapshot(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    const rec = await this.cp.getScopeRecord(tenantId, scopeId);
    await withStoreAppHold(this.admin, actor, [rec?.vertical], () => this.deleteSnapshotHeld(actor, tenantId, scopeId));
  }

  private async deleteSnapshotHeld(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<void> {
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
    // Storage BEFORE the directory row: a crash between the two leaves a visible row
    // over empty storage — re-running deleteSnapshot converges — never orphaned bytes
    // with no record (the §9 hazard). Hostname rows go with the directory delete.
    await this.wipeScopeStores(tenantId, scopeId);
    await this.scopeStub(scopeId).destroyStorage();
    await this.cp.deleteScopeDirectory(scopeId, undefined, tenantId);
    await this.recordAdmin(actor, 'deleteSnapshot', { tenantId, scopeId }, null, {
      forkedFrom: rec.forkedFrom,
      forkedAt: rec.forkedAt,
      expiresAt: rec.expiresAt,
      kind: rec.kind,
    });
  }

  /**
   * Migrate a scope and project its resulting migration count into the directory
   * (§5.4: fleet questions never fan out). The ScopeDO reports null when nothing
   * was pending, which skips the write — otherwise every stub mint would cost an
   * extra control-plane RPC to store a number that did not change.
   *
   * A failure is recorded and then RETHROWN (#32): the scope still fails closed,
   * but the directory learns which `module@version` broke and how many attempts it
   * has taken, instead of keeping a stale `schema_version` that renders as healthy.
   */
  private async migrateAndRecord(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    const stub = this.scopeStub(scopeId);
    try {
      const applied = await stub.migrate();
      if (applied !== null) await this.cp.setMigrationState(scopeId, String(applied), null, tenantId);
    } catch (err) {
      // Best-effort: a scope that failed to migrate may also fail to answer, and a
      // broken recorder must not replace the migration error with its own — that
      // trades a diagnosable failure for a confusing one.
      try {
        const failure = await stub.migrationFailure();
        if (failure) {
          await this.cp.setMigrationState(scopeId, String(failure.applied), {
            version: failure.version,
            error: failure.error,
          }, tenantId);
        }
      } catch {
        // deliberately swallowed — the rethrow below is the real signal
      }
      throw err;
    }
  }

  async getScope(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: PersonScopeOptions,
  ): Promise<ScopeStub> {
    // #3161: refused before anything is read, so a malformed ceiling never yields a stub.
    const parsedDelegation = parseScopeDelegation(options?.delegation);
    // Lifecycle gates (control-plane.md §4.1/§4.2), the K-3 fail-closed path,
    // evaluated durably in the ControlPlaneDO. A throw propagates here.
    const held: ScopeLinkHeld = {};
    await this.assertLive(tenantId, scopeId, 'getScope', held);
    // #2995: a child whose type accepts its parent only is not reached by a direct request.
    if (this.scopeTypePlan.declared) {
      const link = this.cpLess ? held : await this.directoryLinkOf(tenantId, scopeId);
      const direct = directAccessRefusal(this.scopeTypePlan, link.type ?? HOME_SCOPE_TYPE, link.parent ?? null, scopeId);
      if (direct) throw direct;
    }
    return this.personDoor(principal, tenantId, scopeId, options, parsedDelegation);
  }

  /**
   * `ScopeHost.getChildScope` (#2995, K-64): the person's stub on a child, for host code of its parent,
   * between two of its own transactions. The link, the child's type and the parent's state are judged
   * first (`childDoorRefusal`), from the directory, or on a CP-less host from the two scopes' own
   * storage: the child holds its type and its parent (`fixScopeParentReply`), and the parent the
   * lifecycle the platform delivered it. A parent this deployment does not hold (a child on another
   * script) reads as unknown, so the call is refused rather than sent to an empty object. Then the
   * person's door runs as `getScope` runs it, and every check in the child is the person's own grants.
   * The app acting as itself (K-64), where the child's type accepts `app`, gets the module's system
   * door on the child instead, as `getSystemScope` opens it: every check its own `system:` grants there.
   */
  async getChildScope(
    caller: ChildScopeCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: PersonScopeOptions,
  ): Promise<ScopeStub> {
    const actor = childCallerActor(caller, options);
    const parsedDelegation = parseScopeDelegation(options?.delegation);
    await this.childDoor(caller, tenantId, scopeId, 'getChildScope', actor);
    if (actor.kind === 'app') {
      return this.buildStub(tenantId, scopeId, undefined, undefined, await this.openSystemDoor(actor.moduleId, tenantId, scopeId));
    }
    return this.personDoor(actor.principal, tenantId, scopeId, options, parsedDelegation);
  }

  /**
   * `ScopeHost.getChildScopeStore` (#2995, K-64): a child's store, for host code of its parent. The
   * link, the child's type, the parent's state and the child's lifecycle are judged as `getChildScope`
   * judges them; then the store door, spending a proof minted in the child as the caller's person, or,
   * for the app as itself where the child's type accepts `app`, one its module's system door minted.
   */
  async getChildScopeStore(
    caller: ChildScopeCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    binding: string,
    options?: ScopeStoreStubOptions,
  ): Promise<StoreStub> {
    const actor = childStoreCallerActor(caller, options);
    if (actor.kind === 'app' && !this.moduleIds.has(actor.moduleId)) {
      throw substratError('not_found', `module not registered on this host: ${actor.moduleId}`);
    }
    await this.childDoor(caller, tenantId, scopeId, 'getChildScopeStore', actor);
    return actor.kind === 'app'
      ? this.storeDoor(appStoreProofMinter(actor.moduleId) as PrincipalId, tenantId, scopeId, binding, options, 'system')
      : this.storeDoor(actor.principal, tenantId, scopeId, binding, options);
  }

  /**
   * #2995: what both child doors judge before anything runs: the caller is the child's own parent in
   * the tenant, the child's type accepts the actor (`parent` for a person, `app` for the app as itself,
   * K-64), the parent is active (`childDoorRefusal`), and the child is live. Read from the directory,
   * or on a CP-less host from the two scopes' own storage.
   */
  private async childDoor(caller: ChildScopeCaller, tenantId: TenantId, scopeId: ScopeId, door: string, actor: ChildDoorActor): Promise<void> {
    let child: { tenantId: string; type: string; parentScopeId: string | null } | undefined;
    let parent: { tenantId: string; status: string } | undefined;
    if (this.cpLess) {
      const held = (v: { verdict: string }) => v.verdict === 'recorded' || v.verdict === 'inferred';
      const c = await this.scopeStub(scopeId).admission(tenantId);
      const p = await this.scopeStub(caller.parentScopeId).admission(tenantId);
      child = held(c) ? { tenantId, type: c.type, parentScopeId: c.parent } : undefined;
      // Nothing delivered yet reads as live, as at every CP-less door; the child's own door below judges the tenant.
      parent = held(p) ? { tenantId, status: p.lifecycle?.scope ?? 'active' } : undefined;
    } else {
      const c = await this.cp.getScopeRecord(tenantId, scopeId);
      const p = await this.cp.getScopeRecord(tenantId, caller.parentScopeId);
      child = c && { tenantId: c.tenant_id, type: c.scope_type ?? HOME_SCOPE_TYPE, parentScopeId: c.parent_scope_id ?? null };
      parent = p && { tenantId: p.tenant_id, status: p.status };
    }
    const refusal = childDoorRefusal(this.scopeTypePlan, tenantId, caller.parentScopeId, scopeId, child, parent, actor.kind === 'app' ? 'app' : 'parent');
    if (refusal) throw refusal;
    await this.assertLive(tenantId, scopeId, door);
  }

  /** #2995: a scope's type and parent as the directory records them. */
  private async directoryLinkOf(tenantId: TenantId, scopeId: ScopeId): Promise<ScopeLinkHeld> {
    const rec = await this.cp.getScopeRecord(tenantId, scopeId);
    return { type: rec?.scope_type ?? HOME_SCOPE_TYPE, parent: rec?.parent_scope_id ?? null };
  }

  /** The person's door past the pair, lifecycle and reach checks: migrations, then the stub. */
  private async personDoor(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    options: PersonScopeOptions | undefined,
    parsedDelegation: ScopeDelegation | undefined,
  ): Promise<ScopeStub> {
    await this.migrateAndRecord(tenantId, scopeId);
    // #3161: a person's call arriving through a peer goes through that peer's door, as
    // `getVerticalScope` opens it (the name `peers` uses, the rewind hold, the pin), and the
    // ScopeDO admits the peer inside its queue on every invoke.
    if (parsedDelegation?.via) {
      const via = peerCallerAt(collectPeers(this.peerSources), parsedDelegation.via);
      const door = await this.openDoor('peer', via.vertical, scopeId);
      const delegation = Object.freeze({ ...parsedDelegation, via });
      return this.buildStub(tenantId, scopeId, principal, undefined, door, options, undefined, undefined, undefined, options?.verifiedEmail ?? null, delegation);
    }
    return this.buildStub(tenantId, scopeId, principal, undefined, undefined, options, undefined, undefined, undefined, options?.verifiedEmail ?? null, parsedDelegation);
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
    // #2995: a direct request, so a child whose type accepts its parent only refuses it, as `getScope`
    // does. Its store is reached through `getChildScopeStore`.
    if (this.scopeTypePlan.declared) {
      const link: ScopeLinkHeld = this.cpLess ? await this.scopeStub(scopeId).admission(tenantId) : await this.directoryLinkOf(tenantId, scopeId);
      const direct = directAccessRefusal(this.scopeTypePlan, link.type ?? HOME_SCOPE_TYPE, link.parent ?? null, scopeId);
      if (direct) throw direct;
    }
    return this.storeDoor(principal, tenantId, scopeId, binding, options);
  }

  /** The store door past the reach check: the transport, the binding, and the proof spent on the scope's queue. */
  private async storeDoor(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    binding: string,
    options?: ScopeStoreStubOptions,
    /** Who the call is for: a person, or the app as itself through a module (`system`, K-64). */
    subjectKind: 'principal' | 'system' = 'principal',
  ): Promise<StoreStub> {
    // #2996 (K-64): every path spends the proof on the scope's own queue before it sends the call,
    // whatever the transport. The scope object is in this worker's own namespace on each of them.
    const redeem = async (secret: string, operation: string): Promise<void> => {
      unwrapReply(await this.scopeStub(scopeId).storeProofRedeemReply(secret, binding, operation, principal));
    };
    if (this.scopeStoreTransport === 'platform') {
      return {
        tenantId,
        scopeId,
        subjectKind,
        invoke: proofCheckedStoreInvoke({
          binding,
          redeem,
          // The egress hop answers with the platform's own codes too (#2815).
          throughPlatform: true,
          send: async (request, proof) => {
            // #3368: the request's trace, so the call joins it through egress and the router.
            const trace = currentTraceparent();
            const response = await this.fetchImpl(STORE_CALL_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json', ...(parseTraceparent(trace) ? { [TRACEPARENT_HEADER]: trace! } : {}) },
              // The spent proof rides along, so the router can refuse a call that did not pass this door.
              // K-67: so does the person's token, which the router verifies, signs as the person and strips.
              body: JSON.stringify({
                scopeId,
                binding,
                operation: request.operation,
                input: request.input,
                proof,
                ...(options?.onBehalf ? { onBehalf: { token: options.onBehalf.token } } : {}),
              }),
            });
            try {
              return await response.json();
            } catch {
              throw new StoreError({ code: PLATFORM_STORE_CODE.badEnvelope, status: 502 });
            }
          },
          onStoreCall: options?.onStoreCall,
        }),
      };
    }
    // K-67: no router stands in front of a runner or a direct binding to verify a person's token.
    if (options?.onBehalf) throw storeOnBehalfUnverifiable("this host's store transport");
    // A missing binding is answered before any directory read. A CP-less host's
    // directory throws a plain Error, and a vertical with no store must not meet it.
    const runner = this.scopeStoreRunners.get(binding);
    const bound = runner ? undefined : ambientBinding(scopeStoreBindingName(binding));
    if (!runner && (this.scopeStoreRunners.size > 0 || !isScopeStoreNamespace(bound))) {
      throw substratError('not_found', `no scope store is bound for '${binding}'`);
    }
    const vertical = await this.scopeStoreVerticalOf(tenantId, scopeId);
    await this.assertLive(tenantId, scopeId, 'getScopeStore');
    if (runner) {
      await this.scopeStoreLifecycle.start();
      return {
        tenantId,
        scopeId,
        subjectKind,
        invoke: proofCheckedStoreInvoke({
          binding,
          redeem,
          send: (request) => runner.invoke({ tenantId, vertical, scopeId, binding }, request),
          onStoreCall: options?.onStoreCall,
        }),
      };
    }
    const namespace = bound as ScopeStoreNamespace;
    const objectName = scopeStoreObjectName(tenantId, vertical, scopeId, binding);
    const object = namespace.get(namespace.idFromName(objectName));
    return {
      tenantId,
      scopeId,
      subjectKind,
      invoke: proofCheckedStoreInvoke({ binding, redeem, send: storeObjectSend(object, 'app'), onStoreCall: options?.onStoreCall }),
    };
  }


  /**
   * Which vertical names the store object. With a control plane, the scope row.
   * Without one, {@link CloudflareScopeHostOptions.scopeStores} — the worker
   * already knows which vertical it is, and the directory is not there to ask.
   */
  private async scopeStoreVerticalOf(tenantId: TenantId, scopeId: ScopeId): Promise<string> {
    if (this.cpLess) {
      if (!this.scopeStoreVertical) {
        throw substratError(
          'unavailable',
          'a scope store on a host with no control plane needs scopeStores.vertical',
        );
      }
      return this.scopeStoreVertical;
    }
    const scope = await this.cp.getScopeRecord(tenantId, scopeId);
    const vertical = scope?.vertical;
    if (!vertical) {
      throw substratError('not_found', `scope ${scopeId} has no app, so it has no scope store`);
    }
    if (this.scopeStoreVertical !== undefined && vertical !== this.scopeStoreVertical) {
      throw substratError(
        'forbidden',
        `this host serves app '${this.scopeStoreVertical}', and scope ${scopeId} runs '${vertical}'`,
      );
    }
    return vertical;
  }

  /**
   * Configured runners, or the ambient namespaces when this host was told to use a
   * direct binding. The platform hop holds no object in this isolate, so an ambient
   * namespace is not one of its stores, and the admin's store paths answer for none: the
   * control plane reaches the platform's stores itself (see `eraseScopeStores`).
   */
  private scopeStoreBindingNames(): string[] {
    if (this.scopeStoreTransport === 'platform') return [];
    if (this.scopeStoreRunners.size > 0) return [...this.scopeStoreRunners.keys()];
    return ambientScopeStoreBindings();
  }

  /**
   * One reserved call. A configured runner is preferred; otherwise the ambient
   * namespace. `callReservedStoreOperation` refuses a name that is not reserved.
   */
  private async invokeReservedStore<O extends ReservedStoreOperation>(
    address: { tenantId: TenantId; vertical: string; scopeId: ScopeId; binding: string },
    operation: O,
    input?: unknown,
  ): Promise<ReservedStoreResult<O>> {
    const runner = this.scopeStoreRunners.get(address.binding);
    if (runner) {
      await this.scopeStoreLifecycle.start();
      return callReservedStoreOperation((request) => runner.invoke(address, request), operation, input);
    }
    if (this.scopeStoreRunners.size > 0) {
      throw substratError('not_found', `no scope store is bound for '${address.binding}'`);
    }
    const bound = ambientBinding(scopeStoreBindingName(address.binding));
    if (!isScopeStoreNamespace(bound)) {
      throw substratError('not_found', `no scope store is bound for '${address.binding}'`);
    }
    const objectName = scopeStoreObjectName(address.tenantId, address.vertical, address.scopeId, address.binding);
    const object = bound.get(bound.idFromName(objectName));
    return callReservedStoreOperation(storeObjectSend(object, 'platform'), operation, input);
  }

  /**
   * Each declared binding's `substrat.size`. No bindings means an empty list,
   * and that answer does not read the directory: a host with no store, including
   * one with no control plane, has nothing to size. Once a binding exists, the
   * scope is gated before any object is addressed: by the directory with a control
   * plane, and without one by the door's own gate (`assertLive`: the scope's
   * admission of the tenant and its delivered lifecycle), as `getScopeStore` is.
   */
  private async readScopeStoreSizes(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ binding: string; bytes: number }[]> {
    const bindings = this.scopeStoreBindingNames();
    if (bindings.length === 0) return [];
    if (!this.cpLess) await this.scopeRecordForRead(tenantId, scopeId);
    const vertical = await this.scopeStoreVerticalOf(tenantId, scopeId);
    if (this.cpLess) await this.assertLive(tenantId, scopeId, 'readScopeStoreSizes');
    const sizes: { binding: string; bytes: number }[] = [];
    for (const binding of bindings) {
      const { bytes } = await this.invokeReservedStore({ tenantId, vertical, scopeId, binding }, 'substrat.size');
      sizes.push({ binding, bytes });
    }
    return sizes;
  }

  /**
   * `substrat.erase` on each declared binding (#2068). A store error throws so the
   * caller can leave the subject key untouched. An empty answer means this host holds no
   * store object for the scope, never that it could not tell. On the platform hop that is
   * true by construction (`scopeStoreBindingNames` is empty): the stores live behind the
   * store script, and control-plane-api erases, exports, sizes and wipes them itself around
   * its calls to this host's admin (`shredSubject`, `exportScope`, `scopeStoreSizes`, the
   * wipe and the replay); an erasure reaches them before the host's shred destroys the key. Only the vertical-host `*Local` reads, which no control plane fronts,
   * refuse on the hop instead (`refuseLocalStoresOnPlatform`).
   */
  private async eraseScopeStores(
    tenantId: TenantId,
    scopeId: ScopeId,
    subjectId: string,
  ): Promise<{ binding: string; erased: number }[]> {
    const bindings = this.scopeStoreBindingNames();
    if (bindings.length === 0) return [];
    const vertical = await this.erasureStoreVertical(tenantId, scopeId);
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

  /** A runner's driver, or the driver declared for an ambient binding. Never invented. */
  private scopeStoreDriver(binding: string): string {
    const driver = this.scopeStoreRunners.get(binding)?.driver ?? this.scopeStoreDrivers[binding];
    if (!driver) {
      throw substratError('unavailable', `scope store '${binding}' has no declared driver`);
    }
    return driver;
  }

  /**
   * A dump's stores this host cannot load are refused before any write (#2211, L8): a
   * binding that is not bound, a driver other than the bound one, or any store at all for
   * a destination with no vertical (no store object can be named for it, so loading would
   * drop them), or a destination on a vertical other than the one this host is pinned to.
   * `vertical` undefined is a caller that cannot read the destination here;
   * `importScopeStores` then refuses a scope with no vertical itself, still before a store
   * write. A store with no `driver` is refused: the dump contract requires one, and an
   * unparsed dump would otherwise skip the driver comparison.
   */
  private refuseUnusableScopeStores(
    stores: readonly { binding: string; driver?: string }[] | undefined,
    vertical?: string | null,
  ): void {
    const listed = stores ?? [];
    if (listed.length === 0) return;
    if (vertical === null) {
      throw substratError('conflict', 'dump carries scope stores, and the destination scope has no app to hold them');
    }
    if (vertical !== undefined && this.scopeStoreVertical !== undefined && vertical !== this.scopeStoreVertical) {
      throw substratError(
        'forbidden',
        `this host serves app '${this.scopeStoreVertical}', and the destination scope runs '${vertical}'`,
      );
    }
    const bound = new Set(this.scopeStoreBindingNames());
    for (const store of listed) {
      if (!bound.has(store.binding)) {
        throw substratError('not_found', `dump names scope store '${store.binding}', which is not bound`);
      }
      if (!store.driver) {
        throw substratError('validation_failed', `dump's scope store '${store.binding}' names no driver`);
      }
      const driver = this.scopeStoreRunners.get(store.binding)?.driver ?? this.scopeStoreDrivers[store.binding];
      if (store.driver !== driver) {
        throw substratError(
          'conflict',
          `dump's scope store '${store.binding}' is driver '${store.driver}', and this host binds driver '${driver ?? 'undeclared'}'`,
        );
      }
    }
  }

  private async exportScopeStores(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ binding: string; driver: string; tables: ScopeDumpTable[] }[]> {
    // No binding is no store, answered before the directory read: a host with no control
    // plane cannot make that read, and a deployment with no store must not fail an export.
    const bindings = this.scopeStoreBindingNames();
    if (bindings.length === 0) return [];
    const vertical = await this.lifecycleStoreVertical(tenantId, scopeId);
    if (!vertical) return [];
    const stores: { binding: string; driver: string; tables: ScopeDumpTable[] }[] = [];
    for (const binding of bindings) {
      const address = { tenantId, vertical, scopeId, binding };
      const exported = await readStoreDump((operation, input) => this.invokeReservedStore(address, operation, input), storeDriverDumpPageBytes(this.scopeStoreDriver(binding)));
      stores.push({
        binding,
        driver: this.scopeStoreDriver(binding),
        tables: exported,
      });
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
    const vertical = await this.lifecycleStoreVertical(tenantId, scopeId);
    if (!vertical) {
      throw substratError('conflict', `dump carries scope stores, and scope ${scopeId} has no app to hold them`);
    }
    for (const store of listed) {
      const address = { tenantId, vertical, scopeId, binding: store.binding };
      await writeStoreDump((operation, input) => this.invokeReservedStore(address, operation, input), store.tables, storeDriverDumpPageBytes(this.scopeStoreDriver(store.binding)));
    }
  }

  /**
   * `substrat.erase` again for every tombstoned subject (#2207), on the target's and the
   * source's marks (`replayStoreErasures`). A target this host names no store for (no
   * binding, or no vertical a store is kept for) has nothing to replay into: nothing is read.
   */
  private async replayShreddedStoreErasures(
    actor: PlatformActorId,
    tenantId: TenantId,
    target: ScopeId,
    source: ScopeId,
  ): Promise<StoreErasureReplay | undefined> {
    if (this.scopeStoreBindingNames().length === 0) return undefined;
    if (!(await this.erasureStoreVertical(tenantId, target))) return undefined;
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
    const bindings = this.scopeStoreBindingNames();
    if (bindings.length === 0) return;
    const vertical = await this.lifecycleStoreVertical(tenantId, scopeId);
    if (!vertical) return;
    for (const binding of bindings) {
      await this.invokeReservedStore(
        { tenantId, vertical, scopeId, binding },
        'substrat.wipe',
      );
    }
  }

  /**
   * The vertical a store export, import or wipe names. With a control plane, the scope row
   * (`scopeRecordForRead`: unknown and reaped scopes refused, `null` for a scope with no
   * vertical, a vertical this host is not pinned to refused). Without one, there is no
   * directory to read: the host's configured vertical (`scopeStoreVerticalOf`).
   *
   * Never gated on the scope being active, on either host. These calls are the platform's own
   * lifecycle work on scopes that often are not: a reap backs up and wipes an archived scope, a
   * snapshot or a full pull may copy a suspended one, and a fork's stores land before it is
   * activated. The scope's tables are exported and imported on the same terms.
   */
  private async lifecycleStoreVertical(tenantId: TenantId, scopeId: ScopeId): Promise<string | null> {
    if (this.cpLess) return this.scopeStoreVerticalOf(tenantId, scopeId);
    const scope = await this.scopeRecordForRead(tenantId, scopeId);
    if (!scope.vertical) return null;
    if (this.scopeStoreVertical !== undefined && scope.vertical !== this.scopeStoreVertical) {
      throw substratError(
        'forbidden',
        `this host serves app '${this.scopeStoreVertical}', and scope ${scopeId} runs '${scope.vertical}'`,
      );
    }
    return scope.vertical;
  }

  /**
   * The vertical an erasure names a store for. With a control plane, the scope row
   * decides: no vertical, or not the vertical this host is pinned to, means no
   * store object of this host's is the scope's — an empty answer, which shred
   * needs for a scope that never had a vertical. With no control plane and no
   * `scopeStores.vertical`, the host cannot tell which objects are the scope's, so
   * it refuses `unavailable` as the size read and the door do, and the subject key
   * survives until the stores can be erased.
   */
  private async erasureStoreVertical(tenantId: TenantId, scopeId: ScopeId): Promise<string | undefined> {
    if (this.cpLess) return this.scopeStoreVerticalOf(tenantId, scopeId);
    const scope = await this.cp.getScopeRecord(tenantId, scopeId);
    const vertical = scope?.vertical ?? undefined;
    if (!vertical) return undefined;
    if (this.scopeStoreVertical !== undefined && vertical !== this.scopeStoreVertical) return undefined;
    return vertical;
  }

  /**
   * A scope stub whose authority is a CONNECTION (#97).
   *
   * Three gates, all inherited from what the connection already is rather than
   * declared again: it must be live, the scope must be in its tenant, and the
   * scope must run its vertical. A leaked provider token therefore reaches
   * exactly the scopes that connection was for.
   *
   * What it may then DO is an ordinary permission check against
   * `connection:<id>` grants — one enforcement path, one way to revoke.
   */
  async getConnectorScope(connectionId: ConnectionId, scopeId: ScopeId, of?: ConnectionOfTenant): Promise<ScopeStub> {
    const conn = await this.cp.readConnection(connectionId, of?.tenantId);
    if (!conn) throw new Error(`connection not found: ${connectionId}`);
    if (conn.revoked_at) throw new Error(`connection ${connectionId} is revoked`);
    const scope = await this.cp.getScopeRecord(conn.tenant_id, scopeId);
    if (!scope) throw substratError('not_found', `unknown scope for connection: ${scopeId}`);
    if (scope.vertical !== conn.vertical) {
      throw new Error(
        `connection ${connectionId} is for app '${conn.vertical}' and scope ${scopeId} ` +
          `runs '${scope.vertical ?? 'none'}'`,
      );
    }
    await this.validateScopeAccess(conn.tenant_id as TenantId, scopeId, 'getConnectorScope');
    // #574: a scope served by ANOTHER deployment (the shared control plane running the
    // connector pass for a dispatch vertical) — the write-back rides the delegation
    // seam; migration is the serving deployment's business, exactly like provision.
    if (this.connectorDelegation) {
      const delegation = this.connectorDelegation;
      const tenant = conn.tenant_id as TenantId;
      const vertical = conn.vertical;
      return {
        tenantId: tenant,
        scopeId,
        invoke: async <O, I>(operation: string, input?: I): Promise<O> =>
          (await delegation.invoke({
            connectionId,
            tenantId: tenant,
            scopeId,
            vertical,
            operation,
            input,
          })) as O,
      };
    }
    await this.migrateAndRecord(conn.tenant_id as TenantId, scopeId);
    return this.buildStub(conn.tenant_id as TenantId, scopeId, undefined, connectionId);
  }

  /**
   * Read a session and hold it to its own rules — the lookup behind both the door
   * and every invoke through it. Kept in one place so the two can never disagree
   * about what "still usable" means.
   */
  private async resolveImpersonation(
    session: ImpersonationSessionId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ImpersonationSession> {
    const row = await this.cp.readImpersonation(String(session), tenantId);
    if (!row) throw new ImpersonationRefused(`unknown impersonation session: ${session}`);
    const record = mapImpersonationRow(row);
    assertSessionUsable(record, new Date().toISOString() as Instant, { tenantId, scopeId });
    return record;
  }

  /**
   * The impersonation door (K-42, #868) — mirror of `getConnectorScope` and
   * `getSystemScope`. The session is the authority and it is read from the
   * directory, never described by the caller: a stub can only be minted by naming
   * a session somebody opened and the admin log already recorded.
   */
  async getImpersonatedScope(
    session: ImpersonationSessionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: ScopeStubOptions,
  ): Promise<ScopeStub> {
    const record = await this.resolveImpersonation(session, tenantId, scopeId);
    // The same lifecycle gate the principal door applies: a suspended tenant
    // refuses a support session exactly as it refuses a user.
    await this.assertLive(tenantId, scopeId, 'getImpersonatedScope');
    await this.migrateAndRecord(tenantId, scopeId);
    return this.buildStub(
      tenantId,
      scopeId,
      record.principal,
      undefined,
      undefined,
      options,
      record.id,
    );
  }

  /**
   * A scope stub whose authority is a MODULE on a timer (#383) — the scheduler's
   * door, mirror of `getConnectorScope`. The module must be registered on this host
   * and the scope must pass the ordinary lifecycle gate; authority is then a check
   * against `system:<moduleId>` grants inside the stub.
   */
  async getSystemScope(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ScopeStub> {
    // K-64 (#2995): host code's door, so a child whose type does not accept a direct request is
    // refused as `getScope` refuses it; the app reaches it as itself only through `getChildScope`,
    // where the type accepts `app`. The platform's own passes open `openSystemDoor` directly.
    await this.assertSystemDirectAccess(tenantId, scopeId);
    return this.buildStub(tenantId, scopeId, undefined, undefined, await this.openSystemDoor(moduleId, tenantId, scopeId));
  }

  /** `directAccessRefusal` on the scope's type and parent link, read as `getScope` reads them. */
  private async assertSystemDirectAccess(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    if (!this.scopeTypePlan.declared) return;
    const held: ScopeLinkHeld = {};
    if (this.cpLess) await this.assertLive(tenantId, scopeId, 'getSystemScope', held);
    const link = this.cpLess ? held : await this.directoryLinkOf(tenantId, scopeId);
    const direct = directAccessRefusal(this.scopeTypePlan, link.type ?? HOME_SCOPE_TYPE, link.parent ?? null, scopeId);
    if (direct) throw direct;
  }

  /**
   * #1834: the system door — the ONE place every entry acting as `system:<moduleId>` passes
   * through: a schedule's fire, a job run's `pass.scope()`, a module's attachment open. The
   * module must be registered here and the scope live, as before. Then the door GATES: the
   * scope's own state read for the module, and after it the rewind hold (#1819), in the order
   * `SWITCH_HOLD_SETTLE_MS` relies on. A module the hold keeps off is refused here, as a
   * schedule pass skips it.
   *
   * A gate read is about the instance that answered it, and a door can be held for as long as
   * a job pass runs. So every call through the door is PINNED to that instance: the DO refuses
   * one that lands on another (`SYSTEM_DOOR_MOVED`), since a PITR restore always restarts the
   * object, and the door gates again and retries. A restart within one call's round trip is
   * rare, so past `SYSTEM_DOOR_REGATES` it fails closed (`unavailable`). No clock is involved:
   * the gate and the call meet the same storage, or the call does not run.
   */
  private async openSystemDoor(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
    gated?: SubjectDoorGate,
    /** #1834: the job pass this door is opened for; its "not now" refusals are tied to it. */
    pass?: object,
  ): Promise<SubjectDoor> {
    if (!this.moduleIds.has(moduleId)) {
      throw substratError('not_found', `module not registered on this host: ${moduleId}`);
    }
    await this.assertLive(tenantId, scopeId, 'openSystemDoor');
    await this.migrateAndRecord(tenantId, scopeId);
    return this.openDoor('system', moduleId, scopeId, gated, pass);
  }

  /**
   * #1834: one door, for either kind of switched subject (#2029). The gate is read here unless the
   * caller read it (`runDueSchedules` reports a hold it could not read on its pass report); a held
   * subject is refused, and a call landing on another instance than the gate's re-gates, at most
   * `SYSTEM_DOOR_REGATES` times, then fails closed.
   *
   * The peer door (`kind: 'peer'`) is the system door's for a peer vertical. A PITR rewind to before
   * a peer was switched off brings its grants back live and its OFF marker gone, so the rewind holds
   * it outside the scope (`rewindHolding`, as for a module), and every peer entry — an invoke, a
   * delivery, a coverage read, an export read for it as consumer — opens this door after
   * `peerScopeGate`.
   */
  private async openDoor(
    kind: SwitchKind,
    key: string,
    scopeId: ScopeId,
    gated?: SubjectDoorGate,
    pass?: object,
  ): Promise<SubjectDoor> {
    const words = DOOR_WORDS[kind];
    const what = words.what(key);
    // A gate this door reads itself reports a hold it could not read; one handed in was the
    // caller's to report.
    const regate = async (): Promise<SubjectDoorGate> => {
      const fresh = await this.doorGate(kind, scopeId, key);
      if (fresh.error) console.error(`substrat: door of ${what} on ${scopeId}: ${fresh.error}`);
      return fresh;
    };
    let gate = gated ?? (await regate());
    return {
      kind,
      key,
      through: async <T>(call: (instance: string) => Promise<T | SystemDoorMoved>): Promise<T> => {
        for (let regates = 0; ; regates += 1) {
          if (gate.held) {
            // The hold ends when the switch is applied again: a job run waits it out without
            // spending its retries, because the driver defers on THIS refusal (`doorWait`).
            const held = substratError(
              'forbidden',
              `${what} is held off on this scope: it was rewound to before its ` +
                `${words.switchName} switch was turned off, and it stays off until ` +
                'the switch is applied again',
              { reason: SYSTEM_DOOR_WAIT },
            );
            this.heldRefusals.add(held);
            throw this.doorWait(pass, held);
          }
          const answer = await call(gate.instance);
          if (!isSystemDoorMoved(answer)) return answer;
          if (regates >= SYSTEM_DOOR_REGATES) {
            throw this.doorWait(pass,
              substratError(
                'unavailable',
                `the scope kept restarting under the ${words.door} of ${what} ` +
                  `(${regates + 1} attempts); nothing ran. Retry later`,
                { reason: SYSTEM_DOOR_WAIT },
              ),
            );
          }
          gate = await regate();
        }
      },
    };
  }

  /**
   * #1834: the refusals this host's system door threw that mean "not now" (a hold, a scope that
   * kept restarting), each tied by identity to the job pass whose door threw it. The job driver
   * defers a pass only on one of these, never on an error's shape, which any step or operation
   * could copy. A mark is ORIGIN and FRESHNESS together: it is consumed when the driver takes it,
   * and only the pass it names can take it, so a handler that keeps a refusal and throws it again
   * on a later pass is an ordinary failure there. Held weakly: an error nobody holds goes.
   */
  private readonly doorWaits = new WeakMap<object, object>();

  /**
   * #2029: the hold refusals this host's doors threw, by identity — so a peer delivery pauses its
   * edge, and a coverage read answers "holds nothing", on exactly those and on no error that only
   * looks like one. Held weakly, as `doorWaits` is.
   */
  private readonly heldRefusals = new WeakSet<object>();

  /** #2029: is `err` a hold refusal this host's door threw? */
  private isHeldRefusal(err: unknown): boolean {
    return typeof err === 'object' && err !== null && this.heldRefusals.has(err);
  }

  /** #1834: mark this door's own refusal as "not now" for the pass it was opened for, and hand it back. */
  private doorWait(pass: object | undefined, err: Error): Error {
    if (pass) this.doorWaits.set(err, pass);
    return err;
  }

  /** #1834: is `err` a "not now" this host's door threw on `pass`? Consumes the mark when it is. */
  private takeDoorWait(err: unknown, pass: object): boolean {
    if (typeof err !== 'object' || err === null || this.doorWaits.get(err) !== pass) return false;
    this.doorWaits.delete(err);
    return true;
  }

  /**
   * #1834: a door's gate — the scope's state read for the subject, the instance that answered it,
   * and then the rewind hold (#1819), for any subject the scope does not already have off. The
   * hold is read AFTER the state, which is the order `switchHeld` needs.
   *
   * `ungranted` reads the hold too (#2029): a subject held on the scope only by a TENANT-level
   * grant (#1823, #2030) comes back from a rewind with no scope grant and no marker, and the
   * tenant grant still authorizes it there. A rewind captured it off, so the hold must keep it so.
   */
  private async doorGate(kind: SwitchKind, scopeId: ScopeId, key: string): Promise<SubjectDoorGate> {
    const stub = this.scopeStub(scopeId);
    const { state, instance } = await (kind === 'system' ? stub.systemDoorState(key) : stub.peerDoorState(key));
    const cleared = `${scopeId} ${instance}`;
    if (state === 'off' || CLEAR_SCOPE_INSTANCES.has(cleared)) return { state, instance, held: false };
    const hold = await this.switchHeld(scopeId, holdKeyOf(kind, key));
    if (hold.scopeClear) rememberClearInstance(cleared);
    return { state, instance, held: hold.held, ...(hold.error ? { error: hold.error } : {}) };
  }

  /**
   * #1705: the consumer half. The same lifecycle gate as every door (K-3), then the ScopeDO
   * applies the batch, and the answer is re-parsed on this side of the RPC. Executors run here
   * afterwards, as they do after an invoke. A failure to drain them does not un-deliver a batch
   * that has committed, so it is contained, and the outbox is their backstop.
   */
  async deliverToPeer(tenantId: TenantId, scopeId: ScopeId, raw: ImportBatch): Promise<ImportResult> {
    const batch = importBatch.parse(raw);
    return this.applyImportThroughDoor(tenantId, scopeId, batch, batch.after, 'deliverToPeer', (instance) =>
      this.scopeStub(scopeId).importApply(batch, tenantId, scopeId, instance),
    );
  }

  /**
   * K-74 (#3492): an event another app's broker PUSHED here. `deliverToPeer`'s gates, door and
   * tail, and the ScopeDO's `importPushed`, which journals by event id and moves no watermark.
   * `source` is the caller the router verified, as the receiving broker read it.
   */
  async deliverPushedToPeer(tenantId: TenantId, scopeId: ScopeId, raw: PushedImport): Promise<ImportResult> {
    const pushed = pushedImport.parse(raw);
    return this.applyImportThroughDoor(tenantId, scopeId, pushed, null, 'deliverPushedToPeer', (instance) =>
      this.scopeStub(scopeId).importPushed(pushed, tenantId, scopeId, instance),
    );
  }

  /** A pushed event (#3492) for a scope served HERE, through the peer door's gate. */
  async importPushedLocal(tenantId: TenantId, scopeId: ScopeId, pushed: PushedImport): Promise<ImportResult> {
    await this.assertServesLocally(tenantId, scopeId, 'deliverPushedToPeer');
    return this.deliverPushedToPeer(tenantId, scopeId, pushed);
  }

  /**
   * The relay's doors over this host (#3492), for `relayScopeEnds` in the app's own broker: the
   * export read and the pushed import for a scope served HERE (`exportedEventsLocal`,
   * `importPushedLocal`), and the system door a resume target is invoked through. `requests` is
   * what the app's host code does with a request it is sent.
   */
  relayScopeDoors(requests?: RelayScopeDoors['requests']): RelayScopeDoors {
    return {
      readExports: (t, s, input) => this.exportedEventsLocal(t as TenantId, s as ScopeId, input),
      importPushed: (t, s, pushed) => this.importPushedLocal(t as TenantId, s as ScopeId, pushed),
      invokeAsSystem: async ({ module, tenantId: t, scopeId: s, operation, input, idempotencyKey }) =>
        // The platform's resume, not host code's door: it reaches a child as any scope (K-64).
        (await this.buildStub(t as TenantId, s as ScopeId, undefined, undefined, await this.openSystemDoor(module as ModuleId, t as TenantId, s as ScopeId))).invoke(
          operation,
          input,
          { idempotencyKey },
        ),
      ...(requests ? { requests } : {}),
    };
  }

  private async applyImportThroughDoor(
    tenantId: TenantId,
    scopeId: ScopeId,
    batch: PushedImport,
    /** The pulled batch's compare-and-set watermark, which a refusal answers with; null when pushed. */
    after: ImportBatch['after'],
    verb: 'deliverToPeer' | 'deliverPushedToPeer',
    apply: (instance: string) => Promise<ImportResult | SystemDoorMoved>,
  ): Promise<ImportResult> {
    // The peer door's own gate (#1706): K-3's pair check, the refusal for a scope served
    // elsewhere, the lifecycle check and the migration. A delivery is a write into the
    // consumer's scope, so it takes the gate an invoke through that door takes.
    const record = await this.peerScopeGate(tenantId, scopeId, verb);
    // #2004: a copy consumes no other vertical's events, at the door as in the sweep
    // (`scope-copy.ts`). A pause: nothing runs and the watermark stays.
    if (await this.isInertScope(tenantId, scopeId, record)) {
      return { ...emptyImportResult({ after }), paused: { reason: INERT_SCOPE_REASON } };
    }
    // #2029: the producer is a peer, so the delivery goes through its door: a producer the rewind
    // hold keeps off pauses the edge, exactly as a switched-off one does inside the DO.
    const door = await this.openDoor('peer', batch.source.vertical, scopeId);
    let applied: ImportResult;
    try {
      applied = await door.through(apply);
    } catch (err) {
      if (!this.isHeldRefusal(err)) throw err;
      return { ...emptyImportResult({ after }), paused: { reason: (err as Error).message } };
    }
    const result = importResult.parse(applied);
    if (result.delivered > 0) {
      try {
        await this.drainExecutors(tenantId, scopeId, null);
      } catch (err) {
        // outward-words-allow: a log line, searched by its words; a rename breaks a saved search
        console.error('substrat: executor drain after a cross-vertical delivery failed', err);
      }
    }
    return result;
  }

  /**
   * The exchange (#1672) — the same fail-closed (tenant, scope) and lifecycle gate as
   * `getScope`, then the kernel's `exchangeCapability` inside the ScopeDO, where the
   * capability row lives. The answer is re-parsed on this side of the RPC.
   */
  async exchangeCapability(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    options?: CapabilityExchangeOptions,
  ): Promise<CapabilityExchange | null> {
    await this.assertLive(tenantId, scopeId, 'exchangeCapability');
    await this.migrateAndRecord(tenantId, scopeId);
    const outcome = await this.scopeStub(scopeId).exchangeCapability(
      secret,
      tenantId,
      scopeId,
      options?.mode,
      options?.mode === 'bind' ? principalId.parse(options.presenter) : undefined,
    );
    return capabilityExchange.nullable().parse(outcome);
  }

  /**
   * A member invite's link exchanged by its id (K-61 phase 3) — for the worker door, which found
   * the invite by the address the issuer verified and holds no secret. The same fail-closed
   * (tenant, scope) and lifecycle gate as the secret's exchange, then the kernel's
   * `exchangeBecomeLinkById` inside the ScopeDO: a principal-minted plain `become` carrying `label` only.
   */
  async exchangeBecomeLinkById(
    tenantId: TenantId, scopeId: ScopeId, capabilityId: CapabilityId, label: string,
  ): Promise<CapabilityExchange | null> {
    await this.assertLive(tenantId, scopeId, 'exchangeBecomeLinkById');
    await this.migrateAndRecord(tenantId, scopeId);
    const outcome = await this.scopeStub(scopeId).exchangeBecomeLinkById(capabilityId, tenantId, scopeId, label);
    return capabilityExchange.nullable().parse(outcome);
  }

  /**
   * The capability door (#1672) — mirror of the connection, system and impersonation doors.
   * The token is shape-checked and hashed HERE; only its hash reaches the ScopeDO, which
   * re-resolves it to its capability on every invoke and acknowledges that it did.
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
    await this.assertLive(tenantId, scopeId, 'getCapabilityScope');
    await this.migrateAndRecord(tenantId, scopeId);
    const hash = await capabilityTokenHash(sessionToken);
    return this.buildStub(tenantId, scopeId, undefined, undefined, undefined, options, undefined, hash);
  }

  /**
   * The peer door (#1706) — mirror of the connection, system and capability doors. `caller`
   * is the platform's word (the router's, on the hosted path); the pair and lifecycle gate run
   * here, and the ScopeDO admits the peer inside its queue on every invoke and acknowledges it.
   */
  async getVerticalScope(
    caller: VerticalCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: ScopeStubOptions,
  ): Promise<ScopeStub> {
    return this.verticalStub(caller, tenantId, scopeId, options);
  }

  /** `getVerticalScope`'s body, which the peer door's signed call also takes (`signedPeer`, #3466). */
  private async verticalStub(
    caller: VerticalCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: ScopeStubOptions,
    signedPeer?: SignedRelayProof,
  ): Promise<ScopeStub> {
    // #2252: the caller as this vertical's `peers` names it, before the door's pin or the DO
    // reads it — so both key on the declared name, exactly as the seats and the switch do.
    const parsed = peerCallerAt(collectPeers(this.peerSources), verticalCaller.parse(caller));
    await this.peerScopeGate(tenantId, scopeId, 'getVerticalScope');
    // #2029: gated against the rewind hold and pinned, as the system door is.
    const door = await this.openDoor('peer', parsed.vertical, scopeId);
    return this.buildStub(tenantId, scopeId, undefined, undefined, door, options, undefined, undefined, parsed, null, undefined, signedPeer);
  }

  /**
   * Does peer `vertical` hold each key at this scope's node now (#1706) — the ScopeDO's own
   * checker, so it answers what an invoke would be told, switch included.
   */
  async peerCovers(
    tenantId: TenantId,
    scopeId: ScopeId,
    vertical: string,
    permissions: readonly PermissionKey[],
  ): Promise<PeerCoverage[]> {
    await this.peerScopeGate(tenantId, scopeId, 'peerCovers');
    const slug = verticalSlug.parse(vertical);
    // #2029: a peer the rewind hold keeps off holds nothing here, as a switched-off one doesn't.
    const door = await this.openDoor('peer', slug, scopeId);
    try {
      return peerCoverage
        .array()
        .parse(
          await door.through((instance) =>
            this.scopeStub(scopeId).peerCovers(tenantId, scopeId, slug, [...permissions], instance),
          ),
        );
    } catch (err) {
      if (this.isHeldRefusal(err)) return permissions.map((permission) => ({ permission, held: false }));
      throw err;
    }
  }

  /**
   * `ctx.canAssign`'s bound for a principal the host names (#1931) — the ScopeDO's own role read
   * and checker, so it answers what that principal's operation would be told. Gated like
   * `peerCovers`: the (tenant, scope) pair, the lifecycle, and the served-here refusal.
   */
  async canAssign(tenantId: TenantId, scopeId: ScopeId, principal: PrincipalId, roleKey: string): Promise<Coverage> {
    // CP-less, the gate below has no directory to hold the (tenant, scope) pair against, and a
    // scope asked under the wrong tenant would read that tenant's (empty) role table and answer
    // "no such role" — which the invite revoke treats as "confers nothing". The scope's own
    // provisioning receipt is K-3 here (#1738), read before anything migrates the DO, and the
    // refusal reads as the pure host's does: an unknown scope, not an unknown role.
    if (this.cpLess && !(await this.scopeStub(scopeId).servesTenant(tenantId))) {
      throw unknownScopeForTenant(tenantId, scopeId);
    }
    await this.peerScopeGate(tenantId, scopeId, 'canAssign');
    // #2430: the answer a person's door would give — a role carrying a reserved key is refused.
    const refused = await this.scopeStub(scopeId).reservedRoleRefusalFor(tenantId, roleKey, 'person');
    if (refused) throw substratError('forbidden', refused);
    const bound = await this.scopeStub(scopeId).canAssignFor(tenantId, scopeId, principalId.parse(principal), roleKey);
    if (!bound) throw unknownRoleError(roleKey);
    return coverage.parse(bound);
  }

  async assignScopeRoleBounded(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, assignee: PrincipalId, roleKey: string,
  ): Promise<Coverage> {
    if (this.cpLess && !(await this.scopeStub(scopeId).servesTenant(tenantId))) {
      throw unknownScopeForTenant(tenantId, scopeId);
    }
    await this.peerScopeGate(tenantId, scopeId, 'assignScopeRoleBounded');
    const by = principalId.parse(caller);
    const bound = await this.scopeStub(scopeId).assignScopeRoleBoundedFor(
      tenantId, scopeId, by, principalId.parse(assignee), roleKey, this.roleWriter('assignScopeRoleBounded', by),
    );
    if (!bound) throw unknownRoleError(roleKey);
    if ('refused' in bound) throw substratError('forbidden', bound.refused);
    return coverage.parse(bound);
  }

  async listScopeRoleHolders(tenantId: TenantId, scopeId: ScopeId, principal?: PrincipalId): Promise<ScopeRoleHolder[]> {
    await this.scopeRoleGate(tenantId, scopeId, 'listScopeRoleHolders');
    return this.scopeStub(scopeId).scopeRoleHoldersFor(scopeId, principal === undefined ? undefined : principalId.parse(principal));
  }

  async changeScopeRoleBounded(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId, from: string, to: string,
  ): Promise<Coverage> {
    return this.changeScopeRoleBoundedBy(false, tenantId, scopeId, caller, principal, from, to);
  }

  /** `changeScopeRoleBounded` for the platform's own member role move, which its supervisor holds to a signed call. */
  async changeScopeRoleBoundedPlatform(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId, from: string, to: string,
  ): Promise<Coverage> {
    return this.changeScopeRoleBoundedBy(true, tenantId, scopeId, caller, principal, from, to);
  }

  private async changeScopeRoleBoundedBy(
    platformCall: boolean, tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId, from: string, to: string,
  ): Promise<Coverage> {
    await this.scopeRoleGate(tenantId, scopeId, 'changeScopeRoleBounded');
    const target = principalId.parse(principal);
    const by = principalId.parse(caller);
    const stub = this.scopeStub(scopeId);
    const writer = this.roleWriter('changeScopeRoleBounded', by);
    const bound = await (platformCall
      ? stub.changeScopeRoleBoundedPlatform(tenantId, scopeId, by, target, from, to, writer)
      : stub.changeScopeRoleBoundedFor(tenantId, scopeId, by, target, from, to, writer));
    if (bound === 'not-held') throw substratError('conflict', `${target} does not hold '${from}' at this scope`);
    if (bound === 'unknown-to') throw unknownRoleError(to);
    if ('refused' in bound) throw substratError('forbidden', bound.refused);
    return coverage.parse(bound);
  }

  async revokeScopeRolesBounded(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId,
  ): Promise<{ coverage: Coverage; revoked: string[] }> {
    return this.revokeScopeRolesBoundedBy(false, tenantId, scopeId, caller, principal);
  }

  /** `revokeScopeRolesBounded` for the platform's own member removal, which its supervisor holds to a signed call. */
  async revokeScopeRolesBoundedPlatform(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId,
  ): Promise<{ coverage: Coverage; revoked: string[] }> {
    return this.revokeScopeRolesBoundedBy(true, tenantId, scopeId, caller, principal);
  }

  private async revokeScopeRolesBoundedBy(
    platformCall: boolean, tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId,
  ): Promise<{ coverage: Coverage; revoked: string[] }> {
    await this.scopeRoleGate(tenantId, scopeId, 'revokeScopeRolesBounded');
    const by = principalId.parse(caller);
    const stub = this.scopeStub(scopeId);
    const writer = this.roleWriter('revokeScopeRolesBounded', by);
    const result = await (platformCall
      ? stub.revokeScopeRolesBoundedPlatform(tenantId, scopeId, by, principalId.parse(principal), writer)
      : stub.revokeScopeRolesBoundedFor(tenantId, scopeId, by, principalId.parse(principal), writer));
    return { coverage: coverage.parse(result.coverage), revoked: result.revoked };
  }

  /**
   * A principal's `become` mint (#1686) — a member invite's link, minted by the member who
   * invites. The bound (`becomeMintCheck`: the caller holds everything the target holds here)
   * and the write are one ScopeDO task; a refusal is `{ ok: false, coverage }` and writes
   * nothing. Same gate as the scope-role verbs, which the invite grants with beside it.
   */
  async mintBecomeCapabilityBounded(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, input: PrincipalBecomeCapabilityInput,
  ): Promise<BoundedBecomeMint> {
    await this.scopeRoleGate(tenantId, scopeId, 'mintBecomeCapabilityBounded');
    return boundedBecomeMint.parse(
      await this.scopeStub(scopeId).mintBecomeCapabilityBoundedFor(
        tenantId, scopeId, principalId.parse(caller), principalBecomeCapabilityInput.parse(input),
      ),
    );
  }

  /**
   * A principal's `bind` link mint (#2817) — binding an existing member to a record, minted by
   * someone holding the binding's key on it. The bound (`bindLinkMintCheck`) and the write are one
   * ScopeDO task; a refusal writes nothing. Same gate as the scope-role verbs.
   */
  async mintBindLinkBounded(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, input: PrincipalBindLinkInput,
  ): Promise<BoundedBindLinkMint> {
    await this.scopeRoleGate(tenantId, scopeId, 'mintBindLinkBounded');
    return boundedBindLinkMint.parse(
      await this.scopeStub(scopeId).mintBindLinkBoundedFor(
        tenantId, scopeId, principalId.parse(caller), principalBindLinkInput.parse(input),
      ),
    );
  }

  /**
   * Revoke a `become` capability a principal minted (#1686) — what withdrawing a member invite
   * does to its link. `revoked` is false when it was already revoked or is not such a capability
   * (a platform-minted claim link, an `act` share). The kernel bounds `by` in the same ScopeDO
   * task: the link's minter, or someone holding everything its principal holds now.
   */
  async revokeBecomeCapability(
    tenantId: TenantId, scopeId: ScopeId, capabilityId: CapabilityId, by: PrincipalId,
  ): Promise<BoundedBecomeRevoke> {
    await this.scopeRoleGate(tenantId, scopeId, 'revokeBecomeCapability');
    return boundedBecomeRevoke.parse(
      await this.scopeStub(scopeId).revokeBecomeCapabilityFor(tenantId, scopeId, capabilityId, principalId.parse(by)),
    );
  }

  /**
   * Unbind a binding shape's record (#1686) — the lever beside a binding invite: its column
   * cleared and the shape its person held there through it taken back. The kernel bounds `caller`
   * in the same ScopeDO task (the binding's key on the record); a refusal writes nothing.
   */
  async unbindEntityHolderBounded(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, entity: EntityRef,
  ): Promise<BoundedUnbind> {
    await this.scopeRoleGate(tenantId, scopeId, 'unbindEntityHolderBounded');
    return boundedUnbind.parse(
      await this.scopeStub(scopeId).unbindEntityHolderBoundedFor(tenantId, scopeId, principalId.parse(caller), entityRef.parse(entity)),
    );
  }

  /**
   * Where each named `become` link stands (#1686) — what a pending-invite list shows beside each
   * invite, so a link the kernel revoked or that expired is never shown as open.
   */
  async becomeLinkStates(tenantId: TenantId, scopeId: ScopeId, ids: readonly CapabilityId[]): Promise<BecomeLinkState[]> {
    // Refused here, on the near side, where the typed refusal reaches the caller as one.
    assertBecomeLinkStateIds(ids);
    await this.scopeRoleGate(tenantId, scopeId, 'becomeLinkStates');
    if (ids.length === 0) return [];
    return (await this.scopeStub(scopeId).becomeLinkStatesFor(tenantId, scopeId, [...ids])).map((state) => becomeLinkState.parse(state));
  }

  /** The (tenant, scope) gate the scope-role verbs share — `assignScopeRoleBounded`'s two checks. */
  private async scopeRoleGate(tenantId: TenantId, scopeId: ScopeId, verb: string): Promise<void> {
    if (this.cpLess && !(await this.scopeStub(scopeId).servesTenant(tenantId))) {
      throw unknownScopeForTenant(tenantId, scopeId);
    }
    await this.peerScopeGate(tenantId, scopeId, verb);
  }

  /**
   * Where a peer verb (#1706) may reach a scope: its own ScopeDO, after the ordinary pair and
   * lifecycle gate. Refused, loudly, on the SHARED control plane for a scope bound to a
   * vertical, whose storage lives in that vertical's deployment — reaching through
   * `this.scopeStub` there would open an empty DO in the wrong namespace. On the hosted path a
   * peer reaches the target deployment itself, through the platform, never through this host.
   */
  private async peerScopeGate(tenantId: TenantId, scopeId: ScopeId, verb: string): Promise<ScopeRow | undefined> {
    // K-3's pair check runs HERE, not only inside the ControlPlaneDO (#1714 review). An error
    // thrown in a Durable Object arrives at the coordinator FLATTENED — its code and
    // extensions gone — so a typed refusal thrown there reaches a caller untyped, which this
    // door's own tenant-confinement test proved. A RECORD crosses intact, so the coordinator
    // reads the record and types the refusal itself. `validateScopeAccess` still runs below
    // and still owns the lifecycle half (a suspended tenant or scope).
    let record: ScopeRow | undefined;
    if (!this.cpLess) {
      record = await this.cp.getScopeRecord(tenantId, scopeId);
      if (!record) {
        throw unknownScopeForTenant(tenantId, scopeId);
      }
      this.assertServedHere(record, scopeId, verb);
    }
    await this.assertLive(tenantId, scopeId, 'peerScopeGate');
    await this.migrateAndRecord(tenantId, scopeId);
    return record;
  }

  /**
   * Whether this scope is held inert (#2005): a fork, a snapshot or a preview, which causes no
   * outbound effects and consumes no other vertical's events (#2004). The one primacy question
   * every such door asks. Where there is a directory its record answers (`record`, the one
   * `peerScopeGate` returns, when the caller has already read it). A CP-less host has none, so it asks the scope's own storage
   * whether it is classified a copy (`_substrat_copy_origin`'s `is_copy`, #2009, set on the
   * directory's word): a preview and a snapshot reach a hosted vertical as restores the
   * platform marks.
   */
  private isInertScope(tenantId: TenantId, scopeId: ScopeId, record?: ScopeRow): Promise<boolean> {
    if (this.cpLess) return this.scopeStub(scopeId).isCopy();
    if (record) return Promise.resolve(!isPrimaryScopeRow(record));
    return this.cp.getScopeRecord(tenantId, scopeId).then((row) => !isPrimaryScopeRow(row));
  }

  /**
   * The capability's attachment door (#1686) — `getCapabilityScope`'s gate, then the
   * attachment surface with only the session's HASH going on to the ScopeDO. The DO
   * resolves it inside its queue on every call, checks each read as `{ capability }` and
   * refuses each write; the bytes stay on this side, as on every attachment path.
   */
  async getCapabilityAttachments(
    sessionToken: string,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ScopeAttachments> {
    if (!plausibleSessionToken(sessionToken)) {
      throw substratError('unauthenticated', 'not a capability session token');
    }
    await this.assertLive(tenantId, scopeId, 'getCapabilityAttachments');
    await this.migrateAndRecord(tenantId, scopeId);
    const store = await this.resolveAttachmentStore(tenantId);
    const capabilitySession = await capabilityTokenHash(sessionToken);
    return this.buildAttachmentSurface({ capabilitySession }, tenantId, scopeId, store);
  }

  /**
   * Is this the SHARED control plane's host — the one whose own `SCOPE` namespace holds no
   * hosted scope's storage, and which routes scope writes to the serving deployment? The
   * delegations are set on that host and no other (their own docs say so), so any one of
   * them being present is the signal.
   */
  /**
   * Refuse a scope this host does not serve (#1706's door, and #1705's three cross-vertical
   * verbs).
   *
   * On the shared control plane `this.scopeStub` is the module-less placeholder namespace, so
   * reaching it for a scope bound to a vertical answers from an EMPTY Durable Object: a read
   * reports a hosted producer as having nothing to export, and a delivery would journal a
   * batch into a scope that is not the one it names. Both are wrong ANSWERS rather than
   * failures, which is the shape that goes unnoticed. One refusal, shared by the door's gate
   * and by the verbs that read a record of their own, so a caller never meets two of them.
   */
  private assertServedHere(record: { vertical: string | null }, scopeId: ScopeId, verb: string): void {
    if (this.servesScopesElsewhereNow && record.vertical !== null) {
      throw substratError(
        'unavailable',
        `${verb} cannot reach scope ${scopeId}: it is served by the '${record.vertical}' deployment, ` +
          'which a peer reaches through the platform, not through the shared control plane',
      );
    }
  }

  /** `ScopeHost.servesScopesElsewhere` (#1705 PR 3): any delegation set means the shared control plane. */
  servesScopesElsewhere(): boolean {
    return this.servesScopesElsewhereNow;
  }

  private get servesScopesElsewhereNow(): boolean {
    return Boolean(
      this.connectorDelegation ||
        this.systemSwitchDelegation ||
        this.peerSwitchDelegation ||
        this.eventDrainDelegation ||
        this.importCursorDelegation ||
        this.capabilityDelegation ||
        this.entityGrantDelegation,
    );
  }

  /**
   * Where a platform capability verb (#1672) may write: this host's own ScopeDO — refused,
   * loudly, on the shared control plane for a scope bound to a vertical, whose storage lives
   * in that vertical's deployment. Writing through `this.scopeStub` there would mint into
   * an empty DO of the wrong namespace, a capability nobody could ever exchange. The revoke
   * reaches a hosted scope through `capabilityDelegation` instead and asks here only when none is
   * configured; the mint has no such reach and no caller needing one, since an owner claim link
   * is minted by the deployment itself behind `/internal/owner-claim`.
   */
  private assertCapabilityScopeReach(rec: ScopeRow, scopeId: ScopeId, verb: string): void {
    if (this.servesScopesElsewhereNow && rec.vertical !== null) {
      throw substratError(
        'unavailable',
        `${verb} cannot reach scope ${scopeId}: it is served by the '${rec.vertical}' ` +
          'deployment, and this host has no reach into it',
      );
    }
  }

  private async capabilityScopeStub(rec: ScopeRow, scopeId: ScopeId, verb: string) {
    this.assertCapabilityScopeReach(rec, scopeId, verb);
    await this.migrateAndRecord(rec.tenant_id as TenantId, scopeId);
    return this.scopeStub(scopeId);
  }

  /**
   * The directory's record of a scope a platform capability verb addresses: `not_found`, or
   * `conflict` for a REAPED scope (`scopeRecordForRead`'s refusal). Its row is a tombstone and its
   * storage is gone, so addressing its DO — here or in the deployment — would construct an empty
   * one. An archived scope still answers: its bytes, and the capabilities in them, are there.
   */
  private async capabilityScopeRecord(tenantId: TenantId, scopeId: ScopeId): Promise<ScopeRow> {
    return this.scopeRecordForRead(tenantId, scopeId);
  }

  /** #1705: what this deployment imports — the sweep's reason to call no scope when it is empty. */
  registeredImports(): { from: string; type: string; schemaVersion: number }[] {
    return this.crossVertical.consumes();
  }

  registeredSchedules(): ScheduleRegistration[] {
    const out: ScheduleRegistration[] = [];
    for (const [moduleId, schedules] of this.moduleSchedules) {
      if (schedules.length > 0) out.push({ moduleId: moduleId as ModuleId, schedules });
    }
    return out;
  }

  registeredFreshness(): FreshnessRegistration[] {
    const out: FreshnessRegistration[] = [];
    for (const [moduleId, freshness] of this.moduleFreshness) {
      if (freshness.length > 0) out.push({ moduleId: moduleId as ModuleId, freshness });
    }
    return out;
  }

  /**
   * The freshness evaluator (#1232), CF half — same verdicts and gating as the pure
   * adapter's, over one `freshnessProbe` round trip to the scope DO. Aggregates
   * across EVERY registered module (two modules declaring one type share one
   * gating-state key and one dedupe unit — per-module evaluation would corrupt
   * both), collapsing duplicates to the tightest window; called once per scope,
   * any registered module's id as the entry ticket. NOT gated on the system
   * grant — see the kernel interface doc.
   */
  async checkFreshness(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
    /**
     * K-69: a sweeper's pass that leaves the scope's freshness checks to its alarm, where the scope
     * agrees (`freshnessByAlarm`); then this pass records nothing. Absent, it judges as before: the
     * scope's own alarm, and an older sweeper, ask that way.
     */
    options?: { readonly alarmRunsFreshness?: true },
  ): Promise<FreshnessReport> {
    const report: FreshnessReport = { checks: [] };
    if (!this.moduleIds.has(moduleId)) return report;
    if (!this.cpLess) {
      if (await this.cp.scopeAccessRefusal(tenantId, scopeId)) return report;
    } else if (heldForBackground(await this.validateScopeAccess(tenantId, scopeId, 'checkFreshness'))) {
      // #2016: the pair is held to the scope's own record first, so a sweep roster entry whose
      // tenant disagrees with the scope is refused before the probe reads or writes anything.
      // #1713: a held scope emits nothing, so judging it stale would only raise a false alarm.
      return report;
    }
    const stub = this.scopeStub(scopeId);
    const windows = new Map<string, number>();
    // #2993 part 3: only the modules this scope's type runs are judged on it.
    const scopeType = await this.scopeTypeAt(scopeId);
    for (const [freshnessModule, specs] of this.moduleFreshness) {
      if (!scopeTypeRuns(this.scopeTypePlan, scopeType, freshnessModule)) continue;
      for (const f of specs) {
        const prev = windows.get(f.eventType);
        if (prev === undefined || f.within.hours < prev) windows.set(f.eventType, f.within.hours);
      }
    }
    // K-69: nothing this scope's type judges, so nothing of it is the pass's either.
    if (windows.size === 0) return options?.alarmRunsFreshness ? { ...report, byAlarm: true } : report;
    // K-69: in the same one round trip, the scope may take the checks onto its alarm, with the
    // windows this host judges by; then the pass records nothing.
    let probe: Awaited<ReturnType<ScopeStubRpc['freshnessProbe']>>;
    if (options?.alarmRunsFreshness) {
      const taken = await stub.freshnessByAlarm(Object.fromEntries(windows));
      if ('byAlarm' in taken) return { ...report, byAlarm: true, ...(taken.overdue ? { overdue: true as const } : {}) };
      probe = taken.probe;
    } else {
      probe = await stub.freshnessProbe([...windows.keys()]);
    }
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    for (const [eventType, withinHours] of windows) {
      const p = probe[eventType] ?? { observedAt: null, stateAt: null, stateOutcome: null };
      const outcome = freshnessOutcome(p.observedAt, withinHours, now);
      if (!freshnessRecordDue(outcome, p.stateOutcome, p.stateAt, now)) continue;
      // #1288: 'freshness', said rather than inferred from the key's prefix.
      await stub.recordScheduleRun(`freshness:${eventType}`, nowIso, outcome, 'freshness');
      report.checks.push({ eventType, outcome, observedAt: p.observedAt, withinHours });
    }
    return report;
  }

  /**
   * The scope's claim on running one schedule (`ScopeDO.claimScheduleRun`), null while another run of
   * it is under way, or `unclaimed` from a scope object that predates the claim: it is run as it was
   * before, rather than every schedule of the pass failing on a method the object lacks.
   */
  private async claimScheduleRun(
    stub: ScopeStubRpc,
    operation: string,
  ): Promise<{ token: string; lastRunAt: string | null } | null | 'unclaimed'> {
    return Promise.resolve(stub.claimScheduleRun?.(operation, this.scheduleClaimMs)).then(
      (claim) => (claim === undefined ? 'unclaimed' : claim),
      (err: unknown) => {
        if (err instanceof Error && /does not implement|is not a function/i.test(err.message)) return 'unclaimed' as const;
        throw err;
      },
    );
  }

  /** Give the claim back. A failure here loses nothing: the claim lapses after its length. */
  private async releaseScheduleRun(stub: ScopeStubRpc, operation: string, token: string): Promise<void> {
    await stub.releaseScheduleRun(operation, token).catch((err: unknown) => {
      console.error('substrat: a schedule claim was not given back; it lapses after its length', err);
    });
  }

  async runDueSchedules(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
    /** #2517: what the sweep tick's earlier calls did to this scope (`ScopeHost.runDueSchedules`). */
    tick?: ScheduleTick,
  ): Promise<ScheduleRunReport> {
    const report: ScheduleRunReport = { fired: 0, skipped: 0, failed: 0, errors: [], runs: [] };
    const schedules = this.moduleSchedules.get(moduleId);
    if (!schedules || schedules.length === 0) return report;
    // Only run on a live scope of this tenant; a scope archived between the sweep's
    // enumeration and here simply has nothing due. A CP-less host has no directory
    // to ask (#461), so it reads the lifecycle the platform delivered to the scope (#1713), in
    // the same call that holds the pair to the scope's own record (#2016): a roster entry whose
    // tenant disagrees is refused before a grant, a cadence row or a run is read or written.
    if (!this.cpLess) {
      if (await this.cp.scopeAccessRefusal(tenantId, scopeId)) return report;
    } else if (heldForBackground(await this.validateScopeAccess(tenantId, scopeId, 'runDueSchedules'))) {
      // #1713: the lifecycle the platform delivered holds the scope. Every schedule is
      // `skipped` and no cadence row moves, as under the kill switch, so a schedule that
      // came due meanwhile fires once on the first pass after the scope is live again.
      for (const schedule of schedules) {
        report.skipped += 1;
        report.runs!.push({ operation: schedule.operation, outcome: 'skipped' });
      }
      report.lifecycleHeld = true;
      return report;
    }

    const stub = this.scopeStub(scopeId);
    // The grant IS the switch (#383), and the kill switch is its lever (#1666): the
    // kernel's `systemScheduleState`, the one predicate both adapters run. A scope that
    // never held the module's grant (a foreign vertical's) is a quiet no-op, exactly as
    // before. A scope switched OFF reports every schedule `skipped`, never `failed`, and
    // does not touch its cadence rows — so a restore fires a due schedule on the next pass.
    // #1819: a scope rewound to before its switch was pulled answers `on`, and the rewind held
    // the module outside the scope. Both are read by the system door's own gate (#1834), which
    // every fire below then goes through, pinned to the instance this read came from.
    const gate = await this.doorGate('system', scopeId, moduleId);
    if (gate.state === 'ungranted') return report;
    if (gate.error) report.errors.push({ operation: 'switch-hold', error: gate.error });
    if (gate.state === 'off' || gate.held) {
      for (const schedule of schedules) {
        report.skipped += 1;
        report.runs!.push({ operation: schedule.operation, outcome: 'skipped' });
      }
      report.switchedOff = true;
      return report;
    }
    const now = Date.now();
    const lines = asyncLinePass();
    let door: SubjectDoor | undefined;
    // #2431: what the fires below report through `onPlatformRequests` — the callback an HTTP
    // harness uses to flag the router kick (#458) — so the sweep that ran this pass can drain the
    // scope at once. `ScheduleRunReport.platformRequests` says what that does and does not count.
    let platformRequests = 0;
    const counted: ScopeStubOptions = { onPlatformRequests: (n) => (platformRequests += n) };
    // #2517: the part of that the purge runs enqueued, which is what defers a later purge head the
    // cap refuses (`runPurgePass`): this call's, on top of what the tick's earlier calls report.
    const earlierPurgeRequests = tick?.earlierPurgeRequests ?? 0;
    let purgeRequests = 0;
    // #3540: what this call is — the scope's own alarm, which runs only the purges it found due, or a
    // pass, which tells the scope whether its sweeper can take that alarm's call (`purgeMode`).
    // `dueAlarm` is the same alarm, through `runScopeDue`, which also asks for its due schedules.
    const alarm = tick?.purgeAlarm === true || tick?.dueAlarm === true;
    const purgeMode: PurgeSweepMode | undefined = alarm ? 'alarm' : tick?.alarmRunsPurges ? 'deferrable' : undefined;
    for (const schedule of schedules) {
      if (tick?.purgeAlarm && !schedule.purge) continue;
      // #3540: a `due: 'event'` schedule is the scope's to place — its alarm runs it once it has run
      // under that form — wherever the caller can take that alarm's call; its cadence decides otherwise.
      const byEvent = !schedule.purge && schedule.due === 'event';
      // K-69: an ordinary schedule is the scope's to place too, where the deployment says so.
      const asked = byEvent || (!schedule.purge && tick?.alarmRunsCadence === true);
      if (tick?.dueAlarm && !schedule.purge && !asked) continue;
      let byDate: number | undefined;
      let last: string | null;
      let slack = 0;
      if (asked && (tick?.dueAlarm || tick?.alarmRunsDue)) {
        const gate = await stub.dueScheduleGate(schedule.operation, tenantId, scopeId, tick.dueAlarm ? 'alarm' : 'deferrable');
        // By its cadence, the last run below says whether it is due: the alarm also wakes for other work.
        if (gate.byCadence) slack = cadenceSlackMs(schedule.cadence.everyMinutes);
        else if (gate.byAlarm || (tick.dueAlarm && (gate.dueAt === null || now < gate.dueAt))) {
          // Its alarm runs it, or it is not due by its date: nothing ran, no line, no cadence row.
          report.skipped += 1;
          // K-69: a pass's skip the scope's alarm holds, which lets a sweeper visit the scope as a net.
          if (gate.byAlarm) report.byAlarm = (report.byAlarm ?? 0) + 1;
          if (gate.overdue) report.overdue = (report.overdue ?? 0) + 1;
          // Not due, or being run by another caller: nothing ran, and no row says so.
          continue;
        }
        if (tick.dueAlarm && !gate.byCadence) byDate = gate.dueAt!;
        last = gate.lastRunAt;
      } else {
        last = await stub.scheduleLastRun(schedule.operation);
      }
      const lastRun = last ? Date.parse(last) : null;
      const dueAt = byDate ?? (lastRun === null ? -Infinity : lastRun + schedule.cadence.everyMinutes * 60_000);
      // #3540: the scope's alarm found the purge due by its rows, so the cadence does not gate it.
      if (now < dueAt - slack && !(alarm && schedule.purge)) {
        report.skipped += 1;
        // Not due, or being run by another caller: nothing ran, and no row says so.
        continue;
      }
      // Due. Callers that overlap on this scope (a pass, its own alarm, a manual call) each read the
      // last run above, and it is recorded only once the run has happened, so the run takes the
      // scope's claim on the schedule first: a caller meeting it is told the run is under way. Under
      // the claim the last run is read again, since the caller that held it may have run it since.
      const claim = await this.claimScheduleRun(stub, schedule.operation);
      const held = claim === 'unclaimed' ? null : claim;
      if (claim === null || (held !== null && held.lastRunAt !== last)) {
        if (held !== null) await this.releaseScheduleRun(stub, schedule.operation, held.token);
        report.skipped += 1;
        // Not due, or being run by another caller: nothing ran, and no row says so.
        continue;
      }
      try {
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
          // The gate above already answered for this pass; a fire that meets a restarted scope
          // is gated again by the door (#1834). The door is opened once, but the lifecycle is
          // read again before every later fire: the scope does not hold a directory lifecycle,
          // so a suspension after an earlier fire would otherwise not stop this one (#1713).
          if (door) await this.assertLive(tenantId, scopeId, 'runDueSchedules');
          door ??= await this.openSystemDoor(moduleId, tenantId, scopeId, gate);
          const scope = this.buildStub(tenantId, scopeId, undefined, undefined, door, counted);
          if (schedule.purge) {
            // #119: a purge horizon's schedule runs its operation once per due entity, each its own
            // call and transaction — and the SCOPE decides which are due and runs them, so purge
            // authority is never an argument any stub can pass (`runPurgeSweep`).
            // #2192: under the run's own id, so the purges and their deliveries join this run's line.
            // #2431, #2440: the scope reports the requests its purges enqueued (`pass.platformRequests`),
            // and the deliveries their events route to the platform are counted below, as an invoke's are.
            // #2517: with what the purge runs before this one in the tick enqueued, so a head the cap
            // refuses because they filled the queue is deferred to the next tick rather than failed.
            const pass = await door.through((instance) =>
              stub.runPurgeSweep(schedule.operation, tenantId, scopeId, instance, invocationId, earlierPurgeRequests + purgeRequests, purgeMode),
            );
            if (pass.byAlarm) {
              // #3540: the scope's own alarm runs it. Nothing ran here: no line, no cadence row.
              report.skipped += 1;
              report.byAlarm = (report.byAlarm ?? 0) + 1;
              if (pass.overdue) report.overdue = (report.overdue ?? 0) + 1;
              // Not due, or being run by another caller: nothing ran, and no row says so.
              continue;
            }
            if (pass.deferred) {
              // Ran nothing: no line, no cadence row, `skipped` like any run that did not happen.
              report.skipped += 1;
              report.deferred = (report.deferred ?? 0) + 1;
              report.runs!.push({ operation: schedule.operation, outcome: 'skipped' });
              continue;
            }
            platformRequests += pass.platformRequests ?? 0;
            purgeRequests += pass.platformRequests ?? 0;
            // The purges' events, delivered the way each invoke's own tail delivers them.
            const delivered = await this.drainExecutors(tenantId, scopeId, invocationId);
            platformRequests += delivered.routedToPlatform ?? 0;
            purgeRequests += delivered.routedToPlatform ?? 0;
            stillDue = purgeStillDue(pass);
            const outcome = purgeReportOf(schedule.operation, schedule.purge.entityType, pass);
            report.errors.push(...outcome.errors);
            if (outcome.failure) throw outcome.failure;
          } else {
            await scope.invoke(schedule.operation, schedule.input, { invocationId, onEmitted: (r) => (emitted = r) });
          }
          report.fired += 1;
        } catch (err) {
          // A lifecycle delivery can land after the first gate but before the
          // system door. That refusal ran nothing and must not advance cadence.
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
          dueAt: byDate === undefined && lastRun === null ? null : new Date(dueAt).toISOString(),
          latenessMs: byDate === undefined && lastRun === null ? null : Math.max(0, now - dueAt),
          ...(emitted ? { emitted } : {}),
        });
        report.runs!.push({ operation: schedule.operation, outcome: status === 'ok' ? 'ok' : 'failed' });
        if (stillDue) continue;
        // #1288: 'schedule', whatever this operation happens to be called — including
        // `freshness:<something>`, which is exactly the row the evaluator no longer eats.
        await stub.recordScheduleRun(
          schedule.operation,
          new Date(now).toISOString(),
          status,
          'schedule',
          invocationId,
        );
      } finally {
        if (held !== null) await this.releaseScheduleRun(stub, schedule.operation, held.token);
      }
    }
    lines.end();
    if (platformRequests > 0) report.platformRequests = platformRequests;
    if (purgeRequests > 0) report.purgeRequests = purgeRequests;
    return report;
  }

  /**
   * The coordinator's §4.3 gate: whether the tenant holds `key`. #1343 2b: while the host's declared
   * entitlements are on they are the whole answer, and the directory is not asked.
   */
  private async holdsEntitlement(tenantId: TenantId, key: string): Promise<boolean> {
    const declared = declaredEntitlementHeld(this.declaredEntitlements, key);
    return declared ?? (await this.cp.tenantHoldsEntitlement(tenantId, key));
  }

  /**
   * What an operation the tenant holds no SKU for is refused with. Required AND held (#691) — a second
   * CP read, but only on the denial path. The held keys go to the server-side line; the caller reads
   * the operation and the key (#3105).
   */
  private async entitlementRefusal(
    operation: string,
    requiredKey: string,
    tenantId: TenantId,
    scopeId: ScopeId,
    requestId: string | undefined,
  ): Promise<Error> {
    const now = new Date().toISOString();
    // #1343 2b: while the declared entitlements decide, the line names what the gate judged.
    const declared = this.declaredEntitlements?.active() === true ? this.declaredEntitlements.keys : undefined;
    const all = declared ? [] : await this.cp.listEntitlements(tenantId).catch(() => []);
    return refuseEntitlement({
      operation,
      requiredKey,
      held: declared
        ? declared.map((key) => ({ key, expired: false }))
        : all.map((r) => ({ key: r.entitlement_key, expired: r.expires_at !== null && r.expires_at <= now })),
      tenantId,
      scopeId,
      requestId,
    });
  }

  /** The stub body, shared by the principal, connection, system and impersonation doors. */
  private buildStub(
    tenantId: TenantId,
    scopeId: ScopeId,
    principal?: PrincipalId,
    connectionId?: ConnectionId,
    /**
     * #1834: the door this stub acts through. The ONLY way to make a stub acting as
     * `system:<moduleId>`: the module is the door's, and every invoke is gated and pinned by it.
     * #2029: a peer stub's door too (`openDoor('peer', …)`), gating and pinning each invoke the same way.
     */
    door?: SubjectDoor,
    options?: ScopeStubOptions,
    /**
     * K-42: the session this stub acts under. Re-read from the directory on
     * EVERY invoke rather than captured here — a stub is a capability and
     * nothing takes it away, so a session checked only at the door would be a
     * time box that never runs out for the one caller holding it, and
     * `endImpersonation` would stop nothing.
     */
    sessionId?: ImpersonationSessionId,
    /**
     * #1672: the HASH of a capability session token — the capability door hashed it and
     * the plaintext goes no further. The ScopeDO resolves it on every invoke, inside its
     * queue, and acknowledges it; see the refusal below for why the acknowledgement matters.
     */
    capabilitySession?: string,
    /**
     * #1706: the calling PEER vertical, as the platform named it. The ScopeDO admits it on
     * every invoke, inside its queue, and acknowledges it — the capability session's pattern.
     */
    verticalCaller?: VerticalCaller,
    /** K-61: a parameter of its own, so only `getScope` can hand one over and no other door can. */
    verifiedEmail: string | null = null,
    /** #3161: the same, for a person acting through another app. Already parsed by `getScope`. */
    delegation?: ScopeDelegation,
    /**
     * #3466: the peer door's proof of a router-signed peer call, handed on unread for a scope's
     * supervisor to verify (`SUBSTRAT_SUPERVISOR_SIGNED_PEER`). Only `verticalInvokeLocal` sets it.
     */
    signedPeer?: SignedRelayProof,
    /** Process v0: a process pass's stub for its starter (`processDoor`), never handed on. */
    processPass?: ProcessPass,
  ): ScopeStub {
    const stub = this.scopeStub(scopeId);
    const systemModuleId = door?.kind === 'system' ? (door.key as ModuleId) : undefined;
    const operationEntitlement = this.operationEntitlement;
    // The DO needs SOME principal-shaped value for `ctx.principal`; for a
    // connection it is the connection id, for a schedule the module id, and the
    // honest attribution rides on the event actor instead. For a capability it is a
    // FRESH id nobody holds anything under (#1672): the DO replaces it with the resolved
    // capability, and a DO too old to know that would act as nobody rather than as someone.
    // A peer vertical (#1706) gets a fresh id too, for the same reason: the DO acts as the
    // admitted `{ vertical, scope }`, and a DO too old to know that acts as nobody.
    const asPrincipalId = (principal ??
      (connectionId as unknown as PrincipalId) ??
      (systemModuleId as unknown as PrincipalId) ??
      (capabilitySession !== undefined || verticalCaller !== undefined
        ? principalId.parse(ulid())
        : undefined)) as PrincipalId;

    return {
      tenantId,
      scopeId,
      // #1746: the door decided it — the same precedence `asPrincipalId` uses below.
      subjectKind:
        principal !== undefined
          ? 'principal'
          : connectionId !== undefined
            ? 'connection'
            : systemModuleId !== undefined
              ? 'system'
              : capabilitySession !== undefined
                ? 'capability'
                : verticalCaller !== undefined
                  ? 'vertical'
                  : undefined,
      ...(delegation?.readOnly ? { readOnly: true as const } : {}),
      // #3360: a person's stub only. An impersonation session is another door.
      ...(principal !== undefined && sessionId === undefined
        ? {
            heldPermissions: async () => {
              const holdings = await stub.principalHoldings(principal, tenantId, scopeId);
              if (!holdings) throw substratError('unavailable', 'this permission checker cannot list a principal\'s holdings');
              return heldKeysOf(holdings, delegationCeilingOf(delegation));
            },
          }
        : {}),
      // #3140: a person's files ride the stub they act through: a person acting as themselves only.
      // The lifecycle gate and the blob store are the ones `attachments(principal, …)` meets.
      ...(principal !== undefined && sessionId === undefined && delegation === undefined && processPass === undefined
        ? {
            attachments: async (): Promise<ScopeAttachments> => {
              await this.assertLive(tenantId, scopeId, 'attachments');
              await this.migrateAndRecord(tenantId, scopeId);
              const store = await this.resolveAttachmentStore(tenantId);
              return this.buildAttachmentSurface({ principal }, tenantId, scopeId, store);
            },
          }
        : {}),
      // D-90: a person following a process they may read, acting as themselves: neither an
      // impersonation session nor a delegated call starts one (`process_start_not_own`).
      ...(principal !== undefined && sessionId === undefined && delegation === undefined && processPass === undefined
        ? { runStatus: (runId: string) => stub.processRunStatus(principal, tenantId, scopeId, runId) }
        : {}),
      // Rule 12 of the kernel's `process.ts`: the app that started a process by a queued call reads
      // its own run through its peer door, as the instance that started it. Never a person question.
      ...(verticalCaller !== undefined && verticalCaller.asks === undefined && processPass === undefined
        ? { runStatus: (runId: string) => stub.appProcessRunStatus(verticalCaller.vertical, verticalCaller.scope, tenantId, scopeId, runId) }
        : {}),
      ...(principal !== undefined && processPass === undefined
        ? {
            readTogether: async (reads: readonly TogetherRead[], readOptions?: ReadTogetherOptions): Promise<TogetherAnswer[]> => {
              // The same two entitlement gates `invoke` has: this one against the directory, and the
              // scope's own against what was projected to it.
              assertReadsTogether(reads, { ...READ_TOGETHER_LIMITS, ...readOptions?.limits });
              const entitlements: Record<string, string> = {};
              const refused = new Map<string, unknown>();
              for (const operation of new Set(reads.map((r) => r.operation))) {
                const requiredKey = requiredEntitlementFor(operation, operationEntitlement.get(operation), undefined);
                if (!requiredKey) continue;
                entitlements[operation] = requiredKey;
                if (await this.holdsEntitlement(tenantId, requiredKey)) continue;
                refused.set(operation, await this.entitlementRefusal(operation, requiredKey, tenantId, scopeId, readOptions?.invocationId));
              }
              const session = sessionId === undefined ? undefined : await this.resolveImpersonation(sessionId, tenantId, scopeId);
              const traceId = callTraceIdOf(readOptions?.traceId);
              const admitted = reads.filter((r) => !refused.has(r.operation));
              const send = (instance?: string) =>
                stub.readTogether(
                  principal, tenantId, scopeId, admitted, entitlements,
                  traceId === null ? readOptions : { ...readOptions, traceId },
                  session, verifiedEmail, delegation, instance,
                );
              const sent = door
                ? await door.through(async (instance) => {
                    const reply = await send(instance);
                    return 'systemDoorMoved' in reply ? SYSTEM_DOOR_MOVED : reply;
                  })
                : await send();
              if ('failure' in sent) throw fromWireFailure(sent.failure);
              if (!('answers' in sent)) throw substratError('unavailable', 'the scope restarted during the read; ask again');
              const byId = new Map(sent.answers.map((a) => [a.id, a]));
              return reads.map((r): TogetherAnswer => {
                const answer = byId.get(r.id);
                if (!answer) return { id: r.id, error: refused.get(r.operation) };
                return 'failure' in answer
                  ? { id: r.id, error: fromWireFailure(answer.failure), ...(answer.token === undefined ? {} : { token: answer.token }) }
                  : answer;
              });
            },
          }
        : {}),
      // #4361 row 6: a person acting as themselves. Impersonated, delegated and peer stubs poll.
      ...(principal !== undefined && processPass === undefined && sessionId === undefined && delegation === undefined && door === undefined
        ? {
            watchReads: (request: LiveUpgradeRequest, table: ReadTable) =>
              this.watchReads(request as Request, table, principal, tenantId, scopeId, verifiedEmail),
          }
        : {}),
      invoke: async <O, I>(
        operation: string,
        input?: I,
        invokeOptions?: InvokeOptions,
      ): Promise<O> => {
        // #119: purge authority is never an invoke option — only the scope's own `runPurgeSweep`
        // purges — and an options object naming a cutoff is refused outright.
        assertNoCallerPurge(invokeOptions);
        // Entitlement gate (§4.3): a module loads for a tenant only if the tenant holds its
        // SKU flag. The COORDINATOR gates the console-managed path against the shared CP
        // (`holdsEntitlement`, or the host's declared set while on, #1343 2b); for a hosted/CP-less scope that call is a trusting
        // no-op, so the SAME `requiredKey` is passed to the DO, which fails closed against
        // its PROJECTED entitlements (#304). One or the other enforces, never neither.
        //
        // EXCEPTION (#1654): a module's own declared schedule, through this system door,
        // demands no SKU — its `system:<moduleId>` grant is the switch, as it already is for
        // permissions (#383). `requiredEntitlementFor` holds the whole rule and why; it
        // answers `undefined` there, so neither the coordinator nor the DO asks. Every other
        // door passes no `systemModuleId` and is gated exactly as before.
        const requiredKey = requiredEntitlementFor(
          operation,
          operationEntitlement.get(operation),
          systemModuleId,
        );
        if (requiredKey && !(await this.holdsEntitlement(tenantId, requiredKey))) {
          throw await this.entitlementRefusal(operation, requiredKey, tenantId, scopeId, invokeOptions?.invocationId);
        }
        // K-42: resolved per invoke, so expiry and `endImpersonation` both bite.
        const session =
          sessionId === undefined ? undefined : await this.resolveImpersonation(sessionId, tenantId, scopeId);
        // §11: the call's trace, read HERE, where the request's async context still holds it.
        // The object runs the call outside that context, so it reads the trace it is carried and
        // stamps it on every event the call emits.
        const traceId = callTraceIdOf(invokeOptions?.traceId);
        const carried: InvokeOptions | undefined = traceId === null ? invokeOptions : { ...invokeOptions, traceId };
        const send = (systemDoorInstance?: string) => {
          if (processPass?.approval !== undefined) {
            // An older scope object cannot silently drop the check and commit the step.
            return stub.invokeApprovedProcess(
              operation, input, asPrincipalId, tenantId, scopeId,
              { ...processPass, approval: processPass.approval }, requiredKey, carried,
            );
          }
          if (delegation?.readOnly) {
            // D-96: nor the hold. An older object would commit the write and acknowledge the ceiling.
            return stub.invokeReadOnly(
              operation, input, asPrincipalId, tenantId, scopeId,
              { ...delegation, readOnly: true }, requiredKey, carried, verifiedEmail, systemDoorInstance,
            );
          }
          return stub.invoke(
            operation,
            input,
            asPrincipalId,
            tenantId,
            scopeId,
            connectionId,
            requiredKey,
            systemModuleId,
            true,
            carried,
            session,
            capabilitySession,
            verticalCaller,
            systemDoorInstance,
            verifiedEmail,
            delegation,
            signedPeer,
            processPass,
          );
        };
        // #1834: through the door (a module's, or #2029 a peer's), pinned to the instance its gate
        // read. A missed pin comes back as an answer, which `through` re-gates on.
        const envelope = door
          ? await door.through(async (instance) => {
              const sent = await send(instance);
              return sent.systemDoorMoved === true ? SYSTEM_DOOR_MOVED : sent;
            })
          : await send();
        // #2762: before the failure is rethrown, since a failed call's lines count too.
        if (envelope.logLines !== undefined) invokeOptions?.onLogLines?.(envelope.logLines);
        // The operation failed and the DO handed the error back as DATA — so it still
        // has its code and extensions, which a throw across this boundary would have
        // stripped down to a message (#113 §3). Rethrown here, where the caller expects
        // a throw: the envelope is the wire's shape, never the API's.
        if (envelope.failure) throw fromWireFailure(envelope.failure);
        // #129, and the order matters: the failure envelope is unwrapped FIRST, so a
        // legitimate `precondition_failed` reaches the caller as itself rather than
        // as the skew refusal below.
        //
        // Reaching here with an `ifMatch` and no acknowledgement means the DO did not
        // evaluate it — an instance still running code from before this landed. The
        // write has already committed; nothing here can undo it. What this refuses is
        // the SUCCESS: a caller told its conditional write succeeded, when in fact the
        // condition was never checked, will not retry and will not warn anyone.
        if (invokeOptions?.ifMatch !== undefined && envelope.concurrency?.ifMatchChecked !== true) {
          throw substratError(
            'unavailable',
            `${operation} ran on a scope host that did not evaluate If-Match — the write ` +
              'may have committed unconditionally. Retry once the scope has been migrated',
          );
        }
        // #116, the same shape and the sharper failure: an unacknowledged key means
        // the DO EXECUTED the operation rather than replaying a recording of it. The
        // write has committed and nothing here can undo it; what this refuses is the
        // success, because a caller told its retry was deduplicated will retry again.
        if (
          invokeOptions?.idempotencyKey !== undefined &&
          envelope.idempotency?.keyHonoured !== true
        ) {
          throw substratError(
            'unavailable',
            `${operation} ran on a scope host that did not honour Idempotency-Key — the ` +
              'operation may have executed a second time. Retry once the scope has been migrated',
          );
        }
        // K-42, and the same shape as the two skew refusals above with a sharper
        // reason: a DO too old to know about sessions ran this as the impersonated
        // principal with nothing stamped and no read-only bound. The write has
        // committed; what this refuses is the SUCCESS, because a support session
        // believed to be recorded and bounded is worse than no support session.
        // #1672, the same shape: a DO too old to know about capability sessions ignored the
        // hash and ran the call as the fresh placeholder principal, who holds nothing — so
        // the likely outcome is a refusal, but a SUCCESS here would have been decided
        // without the capability's grant, its allowlist or its liveness, and is refused.
        if (capabilitySession !== undefined && envelope.capability?.honoured !== true) {
          throw substratError(
            'unavailable',
            `${operation} ran on a scope host that did not understand capability sessions. ` +
              'Retry once the scope has been migrated',
          );
        }
        // #1706, the same shape: a DO too old to know about peer callers ran the call as the
        // fresh placeholder principal — without the peer's admission, its allowlist or its
        // switch. A success decided that way is refused.
        if (verticalCaller !== undefined && envelope.vertical?.honoured !== true) {
          throw substratError(
            'unavailable',
            `${operation} ran on a scope host that did not understand peer callers. ` +
              'Retry once the scope has been migrated',
          );
        }
        // #1834, the same shape: a DO too old to know the door's pin ran the call without
        // checking it met the storage the door's gate read.
        if (door !== undefined && envelope.systemDoor?.honoured !== true) {
          throw substratError(
            'unavailable',
            `${operation} ran on a scope host that did not understand the system door's pin. ` +
              'Retry once the scope has been migrated',
          );
        }
        // #3161, the same shape: a DO too old to know about delegation ran the call with the
        // person's whole holdings. A success decided without the ceiling is refused.
        if (delegation !== undefined && envelope.delegation?.honoured !== true) {
          throw substratError(
            'unavailable',
            `${operation} ran on a scope host that did not understand delegated calls. ` +
              'Retry once the scope has been migrated',
          );
        }
        if (session !== undefined && envelope.impersonation?.honoured !== true) {
          throw substratError(
            'unavailable',
            `${operation} ran on a scope host that did not understand impersonation — the ` +
              'operation may have run unrecorded and unbounded. Retry once the scope has ' +
              'been migrated',
          );
        }
        // K-42, the coordinator half of the pure adapter's post-commit guard: a
        // read-only session's transaction was rolled back, so it added nothing to
        // this scope's outbox — and draining anyway would run executors and
        // connectors as a side effect of a session that may not have side effects.
        // Whatever the outbox already held is the drain sweep's own backstop.
        // #1184: what this call's executors did inline, for `onExecutorOutcomes`.
        const executorOutcomes: ExecutorOutcome[] | undefined = invokeOptions?.onExecutorOutcomes ? [] : undefined;
        const drained =
          session?.mode === 'read-only'
            ? { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0, routedToPlatform: 0 }
            // #1525: this drain is part of the call that emitted the events — the
            // coordinator's half of the post-commit tail the DO ran the consumers in.
            : await this.drainExecutors(tenantId, scopeId, invokeOptions?.invocationId ?? null, executorOutcomes);
        // #458: the operation committed having enqueued platform intents — tell the
        // caller's harness so it can flag the response for the router kick (#381).
        // Routed connector deliveries (#574 phase 3) count too: the inline drain just
        // turned this operation's event into a `connector:<provider>` intent, and the
        // kick is what collapses its dispatch latency from sweep-cadence to seconds.
        // #3365: so do deliveries left waiting for room — the drain is what makes it, and without
        // the kick nothing but the 15-minute sweep would run one.
        const enqueued = envelope.platformRequests + (drained.routedToPlatform ?? 0);
        if (enqueued > 0 || (drained.awaitingRoom ?? 0) > 0) options?.onPlatformRequests?.(enqueued, scopeId);
        if ((envelope.exported ?? 0) > 0) options?.onExportedEvents?.(envelope.exported!);
        if (envelope.concurrency) invokeOptions?.onEntityVersion?.(envelope.concurrency.version);
        if (envelope.idempotency?.replayed) invokeOptions?.onIdempotentReplay?.();
        if (envelope.emitted) invokeOptions?.onEmitted?.(envelope.emitted);
        for (const started of envelope.jobsStarted ?? []) invokeOptions?.onProcessStarted?.(started);
        if (executorOutcomes && session?.mode !== 'read-only' && !envelope.idempotency?.replayed) {
          invokeOptions?.onExecutorOutcomes?.(executorOutcomes);
        }
        return envelope.result as O;
      },
    };
  }

  async close(): Promise<void> {
    await this.scopeStoreLifecycle.stop();
  }

  // -- admin surface --------------------------------------------------------

  /** #977: this host, with every admin row it writes naming who the actor acted for. */
  attributed(onBehalfOf: OnBehalfOf, options?: { causedBy?: string }): this {
    return attributedView(this, { onBehalfOf, causedBy: options?.causedBy }, this.buildAdmin);
  }

  /** #2055: this host, with every admin row it writes naming `eventId` as its cause. */
  private causedByView(eventId: string): this {
    return attributedView(this, { causedBy: eventId }, this.buildAdmin);
  }

  /** Ordered tenant rows for a central login, including non-active tenants as in getTenant. */
  async identityTenantRows(actor: PlatformActorId, provider: string, externalId: string): Promise<Tenant[]> {
    const tenants: Tenant[] = [];
    let cursor: string | null = null;
    do {
      const page = await this.cp.identityTenantPage(provider, externalId, cursor, { actor, onBehalfOf: this.onBehalfOf });
      if (page.topology === null) throw substratError('not_found', `identity pool '${provider}' is not registered`);
      if (page.topology !== 'central') throw substratError('forbidden', `identity pool '${provider}' is tenant-bound`);
      for (const row of page.tenants) tenants.push(tenantSchema.parse(row));
      if (page.oversized) {
        const tenant = await this.admin.getTenant(actor, tenantIdSchema.parse(page.oversized));
        if (tenant) tenants.push(tenant);
      }
      cursor = page.next;
    } while (cursor !== null);
    return tenants;
  }

  private buildAdmin(): HostAdmin {
    // The directory row → the `scope` contract. Parsed, not cast: the columns are
    // nullable in the DO's SQLite (ALTER TABLE cannot add NOT NULL to a populated
    // table) while the contract requires them, so this parse is where that gap is
    // held shut — and it is the same parse the pure adapter does, which is what
    // makes the shared contract suite meaningful.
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
    // A listed version carries its surfaces as lifted JSON text, not its manifest (#1677):
    // read on exactly `outboundOfManifestJson`'s terms, so the two reads agree.
    const stringListOfJson = (json: string | null): string[] | null => {
      if (!json) return null;
      try {
        const v = JSON.parse(json) as unknown;
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
      } catch {
        return null;
      }
    };
    const mapVersion = (r: VersionRow): VerticalVersion =>
      versionRecord(r, outboundOfManifestJson(r.manifest_json), callsOfManifestJson(r.manifest_json));
    const mapListedVersion = (r: VersionListRow): VerticalVersion =>
      versionRecord(r, stringListOfJson(r.outbound_json), stringListOfJson(r.calls_json));
    const versionRecord = (
      r: Omit<VersionRow, 'manifest_json'>,
      outbound: string[] | null,
      calls: string[] | null,
    ): VerticalVersion =>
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
        outbound,
        calls,
        bundleDigest: r.bundle_digest ?? null,
        retiresAt: r.retires_at ?? null,
        bundlePrunedAt: r.bundle_pruned_at ?? null,
        createdAt: r.created_at,
      });

    const mapOrg = (r: OrgRow): Org =>
      orgSchema.parse({
        id: r.org_id,
        tenantId: r.tenant_id,
        slug: r.slug,
        name: r.name,
        createdAt: r.created_at,
      });

    /**
     * Fail closed on an org that does not exist in this tenant. Scoped by tenant, not
     * just by id: an org from another tenant must read as absent, or grantToOrg would
     * reach across the boundary the record exists to make explicit.
     */
    const requireOrg = async (tenant: TenantId, id: OrgId): Promise<void> => {
      if (!(await this.cp.readOrg(tenant, id))) {
        throw substratError('not_found', `unknown org ${id} in tenant ${tenant}`);
      }
    };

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
        // Legacy NULL means "unconstrained", which is `global` now (K-32) — coerce
        // on read so an old directory row parses against the non-nullable enum.
        jurisdiction: r.jurisdiction ?? 'global',
        vertical: r.vertical,
        schemaVersion: r.schema_version,
        verticalVersionId: r.vertical_version_id,
        provisionedVersionId: r.provisioned_version_id ?? null,
        retirementsFinishedVersionId: r.retirements_finished_version_id ?? null,
        boundShapes: boundShapesOfColumn(r.bound_shapes),
        migrationFailure:
          r.migration_failed_version && r.migration_last_attempt_at
            ? {
                version: r.migration_failed_version,
                error: r.migration_error ?? '',
                attempts: r.migration_attempts,
                lastAttemptAt: r.migration_last_attempt_at,
              }
            : null,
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
    const scopeRows = (filter?: ScopeFilter): Promise<ScopeRow[]> =>
      this.cp.listScopes({
        tenantId: filter?.tenantId,
        status: filter?.status
          ? Array.isArray(filter.status)
            ? filter.status
            : [filter.status]
          : undefined,
        vertical: filter?.vertical,
        ...(filter?.parentScopeId ? { parentScopeId: filter.parentScopeId } : {}),
        limit: filter?.limit,
        cursor: filter?.cursor,
        order: filter?.order,
      });
    // The (version, scope) pair a bind and its impact read both start from, and the refusals
    // that come before any export-break question, in the order the bind makes them (#1756).
    const bindTarget = async (tenantId: string, scopeId: string, versionId: string) => {
      const v = await this.cp.readVersion(versionId);
      if (!v) throw substratError('not_found', `unknown version ${versionId}`);
      const scope = await this.cp.getScopeRecord(tenantId, scopeId);
      if (!scope) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
      // The refusal the registry exists for — but scoped to a SERVING bind. Admission
      // gates code reaching an install; a PREVIEW fork is the builder's own tenant's data
      // at a non-canonical URL, serving no install, so it may run pending PR code — the
      // same own-tenant blast radius that lets a private vertical self-admit. This is what
      // lets a LISTED vertical's builder still preview their own new code (marketplace-publish.md
      // §2; issue #509 ask (d)). Every other scope kind keeps the refusal.
      if (v.admission !== 'admitted' && scope.kind !== 'preview') {
        throw substratError(
          'conflict',
          `version ${versionId} is ${v.admission}, not admitted — it cannot be bound to a scope`,
        );
      }
      return { v, scope };
    };

    const transitionScope = async (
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
      // The DO answers a refusal as data (#1718): a throw from there would arrive here
      // flattened, its code gone. The pair check stays in the DO, in the same read as the
      // write, so a row deleted concurrently is still refused `not_found`.
      const before = await this.cp.transitionScopeOrRefusal(tenantId, scopeId, from, to, action);
      if (!before.ok) {
        throw before.code ? substratError(before.code, before.message) : new Error(before.message);
      }
      // The audit target carries the scope's vertical (control-plane.md §4.4:
      // "vertical stays null until §4.2 lifecycle actions that name one"). The DO
      // returns it with the previous status, so the trail cannot disagree with
      // the directory about which deployment the action touched.
      await this.recordAdmin(
        actor,
        action,
        { tenantId, scopeId, vertical: before.vertical },
        { status: before.status },
        { status: to, ...afterExtra },
      );
      // #1713: after the directory moved and the move was audited, never before or instead.
      await this.deliverLifecycles(actor, { scopeId });
    };

    const writeGrant = async (
      subject: string,
      permission: PermissionKey,
      node: Node,
      entity?: EntityRef,
      expiresAt?: string,
      audited = false,
    ): Promise<void> => {
      const writeTuple = async (scopeId: ScopeId, object: string) => {
        if (audited) unwrapReply(await this.scopeStub(scopeId).writeTupleAndAuditIntent(subject, `granted:${permission}`, object, expiresAt ?? null));
        else await this.writeScopeTuple(scopeId, subject, `granted:${permission}`, object, expiresAt ?? null);
      };
      if (entity) {
        await writeTuple(node.scopeId!, entityObjectRef(entity, 'HostAdmin')); // #1856
      } else if (node.scopeId) {
        await writeTuple(node.scopeId, `scope:${node.scopeId}`);
      } else {
        // #2526: a tenant-level grant is a directory tuple, written by the ControlPlaneDO in the
        // unit that writes its admin row — never through here.
        throw new Error('writeGrant: a tenant-level grant is written with its row in the ControlPlaneDO');
      }
    };

    /**
     * Where one scope's kill switch of one kind lands — the ONE rule the operator's switch and
     * the #1674 re-assert share, so a re-assert moves exactly the switch an operator's OFF would
     * have. `kind` is a module's schedule switch (#1666) or a peer's (#1706, #2029); `key` is the
     * module id or the peer's slug.
     *
     * Where the write lands is the whole point of the delegation branch. The shared control
     * plane's own `SCOPE` namespace is the module-less placeholder, so a hosted scope's switch
     * has to be moved in the deployment serving it, over that kind's delegation; writing it here
     * would report a switch pulled while every schedule kept firing, or every peer call kept
     * being admitted. A scope bound to no vertical (#1666 review) has no deployment to delegate
     * to: its store is the DO here, so the switch moves (or answers `held: false`) here too.
     * Delegating it would throw "no deployment serving scope" instead.
     */
    const switchTarget = async (kind: SwitchKind, tenantId: TenantId, scopeId: ScopeId) => {
      let vertical: string | null = null;
      if (!this.cpLess) {
        const rec = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!rec) throw unknownScopeForTenant(tenantId, scopeId);
        vertical = rec.vertical;
      }
      const hosted = this.cpLess || vertical !== null;
      const systemDelegation = kind === 'system' && hosted ? this.systemSwitchDelegation : undefined;
      const peerDelegation = kind === 'peer' && hosted ? this.peerSwitchDelegation : undefined;
      const delegated = systemDelegation !== undefined || peerDelegation !== undefined;
      // #1819: a scope whose store is here was rewound here, so `switchInScope` releases its
      // hold here too. A delegated move releases in the deployment serving the scope.
      // #1823 (#2030 for a peer): a subject whose only authority on the scope is a TENANT-level
      // grant has nothing in the scope's storage for the switch to find, so the directory says
      // whether it is held. A caller moving several reads them in one call and passes each in.
      // An OFF of a tenant-held MODULE is refused, after the far end answers, unless that answer
      // attests the evaluator that denies a tenant-level grant (`deniesTenantGrants`). A
      // deployment built before #1823 drops `tenantHeld`, still answers `held: true` (the module's
      // scope-level grants were there to switch), and keeps authorizing the tenant-level grant —
      // so its `held` alone would have the platform record a scope off that is not. A peer needs
      // no attestation: its door refuses on the marker in every build that has the peer switch at
      // all (`admitPeer` and `switchPeer` arrived together, #1714). Every OFF the platform drives
      // moves through here: an operator's (`switchSubjectAt`) and a re-assert's, which every carry
      // ends with.
      //
      // #2045 (Codex r3): whether a delegated deployment honours the switch fence is settled
      // BEFORE anything moves (`attestFence`, once per target), never after the fact by putting a
      // move back. Without the fence an ON is refused and an OFF goes through unfenced (see
      // `UnattestedSwitch`). A move a fenced deployment answers without the attestation still
      // throws, as defence in depth against a rollback between the preflight and the move.
      const delegation = systemDelegation ?? peerDelegation;
      let attested: Promise<boolean> | undefined;
      const attestFence = (): Promise<boolean> =>
        (attested ??= delegation ? delegation.fenceSupported({ tenantId, scopeId }) : Promise.resolve(true));
      const move = async (
        key: string,
        to: 'on' | 'off',
        at: string,
        tenantHeld: boolean | undefined,
        /** #2045: the switch call's fence — its operation id, or for a re-assert the record's. */
        fence: string,
      ): Promise<SwitchOutcome> => {
        const fenced = await attestFence();
        if (!fenced && to === 'on') throw new UnattestedSwitch(unfencedMessage(scopeId));
        const held = tenantHeld ?? (await this.cp.tenantHeldOf(kind, tenantId, [key], at)).length > 0;
        const outcome = await (systemDelegation
          ? systemDelegation.switch({ tenantId, scopeId, moduleId: key as ModuleId, to, tenantHeld: held, fence })
          : peerDelegation
            ? peerDelegation.switch({ tenantId, scopeId, vertical: key, to, tenantHeld: held, fence })
            : this.switchInScope(kind, scopeId, key, to, at, held, fence));
        // An unfenced OFF answers without `fenced`, and that is what the callers read it by.
        if (fenced && outcome.fenced !== true) throw new UnattestedSwitch(unfencedMessage(scopeId));
        if (outcome.superseded) return outcome;
        if (kind === 'system' && to === 'off' && held && outcome.held && outcome.deniesTenantGrants !== true) {
          throw new UnattestedSwitch(undeniedMessage(scopeId, key));
        }
        return outcome;
      };
      return { vertical, delegated, move, attestFence };
    };

    /**
     * One kill switch moved on one scope — the ONE body `revokeFromSystem` / `restoreToSystem`
     * (#1666) and `revokeFromPeer` / `restoreToPeer` (#1706) share, so the two levers cannot
     * disagree about the record, the audit, the readback or the undo (#2029). The audit row is
     * written HERE either way — a deployment's host is CP-less, and its `recordAdmin` is a no-op.
     */
    const switchSubjectAt = async (
      actor: PlatformActorId,
      kind: SwitchKind,
      node: { tenantId: TenantId; scopeId: ScopeId },
      key: string,
      reason: string,
      to: 'on' | 'off',
    ): Promise<{ operationId: string; outcome: SwitchOutcome; auditWarning?: string }> => {
      const { tenantId, scopeId } = node;
      const { vertical, delegated, move, attestFence } = await switchTarget(kind, tenantId, scopeId);
      const action = switchActionOf(kind, to);
      if (kind === 'peer') {
        // The peer door's gate (#1706): with a delegation, its lifecycle half (a suspended tenant
        // or scope cannot be switched), the `scopeStub` half being what the delegation replaces.
        // Without one, a hosted scope is refused `unavailable` rather than switched in the
        // placeholder namespace, where it would tombstone nothing a peer call reads.
        if (delegated) await this.validateScopeAccess(tenantId, scopeId, 'switchSubject');
        else await this.peerScopeGate(tenantId, scopeId, action);
      }
      // AUDIT FIRST (#1666 review): the intent row lands before anything moves, and the
      // outcome row after — every attempt, a repeat included. The scope's store and the
      // admin log are separate, so no order makes the pair atomic; this one fails toward
      // "an intent with no recorded outcome" and never toward "a switch that moved with no
      // audit row". A retry after a crash re-audits even though it answers `changed: false`.
      //
      // #2089: every outcome row goes through the kernel's `recordAuditOutcome`, as the control
      // plane's audited changes do. One that cannot be written is logged with the operation id,
      // never swallowed; the call still answers with its own error (or, applied, with success and
      // `auditWarning`), and the scheduled settle closes the intent as `unknown`.
      const operationId = ulid();
      const target = { tenantId, scopeId, vertical };
      const base = { operationId, ...switchAuditSubject(kind, key, to) };
      await this.recordAdmin(actor, action, target, null, { ...base, phase: 'intent', reason });
      const errorOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
      const recordOutcome = (row: { phase: 'applied' | 'refused' | 'failed' } & Record<string, unknown>) =>
        recordAuditOutcome(() => this.recordAdmin(actor, action, target, null, { ...base, ...row }), {
          flow: `${kind}-switch`,
          operationId,
          phase: row.phase,
        }, (message, fields) => console.error(message, fields));
      // #2045 (Codex r3): the deployment's fence is attested BEFORE anything is recorded or moved. An
      // ON on a deployment built before it is refused here, with nothing written anywhere but the
      // audit. An OFF goes on: the kill switch must work on every deployment (see `UnattestedSwitch`).
      try {
        if (!(await attestFence()) && to === 'on') {
          throw substratError('precondition_failed', `${unfencedMessage(scopeId)} Nothing was switched.`);
        }
      } catch (err) {
        await recordOutcome({ phase: 'refused', error: errorOf(err) });
        throw err;
      }
      // The directory's record (#1674; #2029 for a peer), written BEFORE the scope moves, both
      // ways — see `recordSwitchedOn` and (#1823) `recordSwitchedOff` for why that order is the
      // safe one. #2045 (Codex r3): the same write marks the subject owed and clears the scope's
      // reconcile receipt, so from here on the scope converges to this record whatever happens to
      // the move. The mark goes only when the scope confirms the move under this call's fence.
      const at = new Date().toISOString();
      const record = { kind, tenantId, scopeId, key, actor, reason, operationId, at };
      let prior: SwitchRecordPrior;
      try {
        prior = to === 'on' ? await this.cp.recordSwitchedOn(record) : await this.cp.recordSwitchedOff(record);
      } catch (err) {
        // Nothing has moved: fail the call here, audited. An ON must not switch a scope on
        // whose record still says off (the next reconcile would switch it back off), and an
        // OFF must not leave a scope off that the record does not know of (#1823).
        await recordOutcome({ phase: 'failed', error: errorOf(err) });
        throw err;
      }
      // #2045: a newer call on this subject has recorded its position already: this one writes
      // nothing, here or in the scope, and says so.
      if (recordWriteSuperseded(prior, record)) {
        await recordOutcome({ phase: 'refused', superseded: true });
        throw substratError('conflict', switchSupersededMessage(kind, scopeId, key, to));
      }
      let outcome: SwitchOutcome;
      try {
        try {
          outcome = await move(key, to, at, undefined, operationId);
        } catch (first) {
          if (first instanceof UnattestedSwitch) throw first;
          // #2045 (Codex r2): one retry under this call's own fence — idempotent, and refused by
          // the scope if a newer call has moved it meanwhile.
          outcome = await move(key, to, new Date().toISOString(), undefined, operationId);
        }
      } catch (err) {
        // The move threw twice, or was answered by a deployment that could not attest it. Either
        // way it may have landed, and an older call's move may still be in flight behind it, so no
        // readback can settle the scope and nothing is put back: the record is this call's position
        // under the newest fence, and its write-ahead mark makes the next re-assert move the scope
        // to it, under that fence, whichever way it lies now.
        await recordOutcome({
          phase: err instanceof UnattestedSwitch ? 'refused' : 'failed',
          error: errorOf(err),
          recordKept: true,
          reassertOwed: true,
        });
        if (err instanceof UnattestedSwitch) throw substratError('precondition_failed', err.message);
        throw err;
      }
      // #2045: the scope has applied a newer call on this subject, so this move wrote nothing. The
      // record is that newer call's too (its write overwrote this one's, mark included), so nothing
      // is undone and no mark is this call's to clear.
      if (outcome.superseded) {
        await recordOutcome({ phase: 'refused', superseded: true });
        throw substratError('conflict', switchSupersededMessage(kind, scopeId, key, to));
      }
      // A call that held nothing moved nothing, so its record write is undone: left `off`, it
      // would switch the subject off the day it is installed; left `on`, the next reconcile of
      // a wiped scope would leave it running. Retried once; a failure of both lands on the
      // outcome row as `recordError`, and the call says so.
      //
      // The scope confirmed this call's move (or that there was nothing to move), so its mark goes.
      // Held nothing, it goes WITH the undo, in one directory transaction: the row put back carries
      // the prior call's older id, and no later re-assert confirms under a fence older than this
      // call's mark. An undo that fails twice leaves the record AND the mark this call's, and the
      // next re-assert confirms both under it. Held, a failed clear is not the call's: the mark only
      // costs the next re-assert one idempotent move under this same record.
      //
      // An unfenced OFF that held something (a deployment built before the fence) confirmed nothing
      // under its fence, so its mark stays for the first re-assert after the vertical is redeployed.
      const unfenced = outcome.held && outcome.fenced !== true;
      let recordError: string | null = null;
      let owedError: string | null = null;
      if (!outcome.held) {
        const undo = () => this.cp.restoreSwitchRecord(record, prior, true);
        recordError = await undo().then(
          () => null,
          () => undo().then(() => null, errorOf),
        );
      } else if (!unfenced) {
        owedError = await this.cp.clearSwitchOwed(kind, tenantId, scopeId, key, operationId).then(() => null, errorOf);
      }
      const unrecorded = await recordOutcome({
        phase: outcome.held ? 'applied' : 'refused',
        changed: outcome.changed,
        permissions: outcome.permissions,
        ...(unfenced ? { unfenced: true, reassertOwed: true } : {}),
        ...(recordError ? { recordError } : {}),
        ...(owedError ? { owedError } : {}),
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
      const { operationId, outcome, auditWarning } = await switchSubjectAt(actor, 'system', input.node, input.moduleId, input.reason, to);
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
      const { operationId, outcome, auditWarning } = await switchSubjectAt(actor, 'peer', input.node, input.vertical, input.reason, to);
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
     * The status read's explanation (#1674): who switched each OFF subject off, why, and when, from
     * the switch's own record (`switchedOffByOf`, K-70), never from the admin log, which may keep only
     * a window. The record holds the newest call's actor, reason and time, and is undone for a call
     * that held nothing or threw, so a refused or failed attempt is never read as one.
     */
    const lastSwitchedOffBy = async (
      tenantId: TenantId,
      scopeId: ScopeId,
      kind: SwitchKind,
      subjects: Set<string>,
    ): Promise<Map<string, { actor: PlatformActorId; reason: string; at: Instant }>> => {
      const result = new Map<string, { actor: PlatformActorId; reason: string; at: Instant }>();
      for (const [subject, by] of await this.cp.switchedOffByOf(kind, tenantId, scopeId)) {
        if (subjects.has(subject)) result.set(subject, { actor: by.actor as PlatformActorId, reason: by.reason, at: by.at as Instant });
      }
      return result;
    };

    /** #1674's join, bound to the schedule switch — the shape every caller here used. */
    const lastSwitchedOff = async (
      tenantId: TenantId,
      scopeId: ScopeId,
      moduleIds: Set<string>,
    ): Promise<Map<string, { actor: PlatformActorId; reason: string; at: Instant }>> =>
      lastSwitchedOffBy(tenantId, scopeId, 'system', moduleIds);

    /**
     * The status read (#1674): every module this scope holds or has held system authority
     * for, and where each stands — the SAME predicate `switchSystem` gates its writes on
     * (`systemScheduleState`, walked over every held subject by the kernel's
     * `systemGrantsStatus`), so the read and the runner cannot disagree. For a hosted
     * scope, delegated exactly as the write is (see `switchSystem` above): a deployment
     * built before #1666's route answers the same "redeploy the vertical", never a wrong
     * `on`. The admin-log join happens HERE only — never on the deployment, which holds
     * no admin log of its own.
     */
    const systemGrantsStatusOf = async (
      actor: PlatformActorId,
      node: { tenantId: TenantId; scopeId: ScopeId },
    ): Promise<SystemGrantsStatusEntry[]> => {
      const { tenantId, scopeId } = node;
      let vertical: string | null = null;
      if (!this.cpLess) {
        const rec = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!rec) throw unknownScopeForTenant(tenantId, scopeId);
        vertical = rec.vertical;
      }
      // A hosted scope (a vertical bound, on a non-cpLess host) has no local storage worth
      // reading — its grants live in the deployment serving it, reachable only through the
      // delegation. Without one configured, the ternary below would silently fall to THIS
      // host's own placeholder DO and answer an unrelated (and likely empty) position as
      // if it were the scope's own — a fail-open wrong answer, not a fail-closed refusal.
      if (!this.cpLess && vertical !== null && !this.systemSwitchDelegation) {
        throw substratError(
          'unavailable',
          `no delegation configured for hosted scope ${scopeId} (app '${vertical}') — cannot read its schedule switches`,
        );
      }
      const delegation = this.cpLess || vertical !== null ? this.systemSwitchDelegation : undefined;
      // The scope's own position and the directory's record are independent reads.
      const [states, recordedRows] = await Promise.all([
        delegation
          ? delegation.status({ tenantId, scopeId })
          : this.scopeStub(scopeId).systemGrantsStatus().then((rows) => systemScheduleEntry.array().parse(rows)),
        this.cp.switchRecordsOf('system', tenantId, scopeId),
      ]);
      const offModules = new Set(states.filter((s) => s.schedules === 'off').map((s) => s.moduleId as string));
      const explanations =
        offModules.size > 0
          ? await lastSwitchedOff(tenantId, scopeId, offModules)
          : new Map<string, { actor: PlatformActorId; reason: string; at: Instant }>();
      const result = withRecorded(states, new Map(recordedRows)).map((s) => ({
        moduleId: s.moduleId as ModuleId,
        schedules: s.schedules,
        switchedOff: explanations.get(s.moduleId) ?? null,
        recorded: s.recorded,
      }));
      // K-24: reading the switch's position and any live incident reason is itself
      // access-logged, the same as every other HostAdmin read.
      await this.recordAccess(actor, 'systemGrantsStatus', { tenantId, scopeId }, null, result.length);
      return result;
    };

    /**
     * #1674: put the directory's OFF positions back into one scope — see
     * `HostAdmin.reassertSystemSwitches`. Every kind (#2029): the recorded-off modules, then the
     * recorded-off peers. Each moves through `switchTarget`, so it lands wherever an operator's
     * OFF would have — for a hosted scope, over that kind's `/internal/*` switch route.
     */
    const reassertSystemSwitchesOf = async (
      actor: PlatformActorId,
      node: { tenantId: TenantId; scopeId: ScopeId },
      opts?: SystemSwitchReassertOptions,
    ): Promise<SystemSwitchReassert[]> => {
      const results: SystemSwitchReassert[] = [];
      for (const kind of SWITCH_KINDS) results.push(...(await reassertKind(actor, kind, node, opts)));
      return results;
    };

    /** One kind's half of `reassertSystemSwitchesOf`. */
    const reassertKind = async (
      actor: PlatformActorId,
      kind: SwitchKind,
      node: { tenantId: TenantId; scopeId: ScopeId },
      opts?: SystemSwitchReassertOptions,
    ): Promise<SystemSwitchReassert[]> => {
      const { tenantId, scopeId } = node;
      const { vertical, delegated, move, attestFence } = await switchTarget(kind, tenantId, scopeId);
      const action = reassertActionOf(kind);
      const target = { tenantId, scopeId, vertical };
      const recorded = new Map(await this.cp.switchRecordsOf(kind, tenantId, scopeId));
      // #2045: every switch call's write-ahead mark, with the newest call that wrote it.
      const owed = new Map(await this.cp.switchesOwedOf(kind, tenantId, scopeId));
      // #1742 review: moves the deployment made from a stale list (restored ON after the list
      // was read), to undo before the OFF pass below.
      const reverts = staleCarryReverts(kind, recorded, opts?.appliedInUnit);
      // A hosted scope with no delegation configured (Copilot review): this host's own
      // namespace is the module-less placeholder, where the switch would answer `held: false`
      // quietly — a re-assert reported done, and a receipt written, while the deployment
      // serving the scope keeps its schedules running or its peer admitted. Refused loudly
      // instead, as the status read is, and only when a re-assert is owed: nothing recorded,
      // nothing to refuse.
      const reassertOwed = reverts.length > 0 || owed.size > 0 || [...recorded.values()].includes('off');
      if (reassertOwed && !this.cpLess && vertical !== null && !delegated) {
        throw substratError(
          'unavailable',
          `no delegation configured for hosted scope ${scopeId} (app '${vertical}') — cannot re-assert ` +
            `its switched-off ${DOOR_WORDS[kind].switched} in the deployment serving it`,
        );
      }
      // #2045 (Codex r3): a subject's mark goes only once the scope has confirmed a move under the
      // record's fence — a fenced answer that was not superseded. A throw anywhere below leaves
      // every mark not yet confirmed for the next pass.
      // An unfenced OFF (a deployment built before the fence) confirms nothing, so its mark stays.
      const confirm = async (key: string, fence: string, outcome: SwitchOutcome): Promise<void> => {
        if (owed.has(key) && !outcome.superseded && outcome.fenced === true) {
          await this.cp.clearSwitchOwed(kind, tenantId, scopeId, key, fence);
        }
      };
      // #2045 follow-up: on a deployment built before the fence no ON is sent (see
      // `UnattestedSwitch`). Every OFF below still moves, and the pass refuses at its end, so a
      // sweep records no receipt for a scope whose owed ON was not sent. Asked only when an ON is due.
      const onWithheld: string[] = [];
      const withholdOn = async (key: string): Promise<boolean> => {
        if (await attestFence()) return false;
        onWithheld.push(key);
        return true;
      };
      const at = new Date().toISOString();
      const reverted = new Set<string>();
      for (const key of reverts) {
        // Re-read immediately before the move: a staff OFF that completed since the read above
        // (record `off`) must not get a transient ON a due schedule, or a peer call, could use.
        // #2045: under the fence of the ON the record holds, which is the operator's own call — read
        // with the position, so it is that ON's fence and no other call's.
        const current = new Map(await this.cp.switchRecordStatesOf(kind, tenantId, scopeId)).get(key);
        if (current?.position !== 'on') continue;
        const fence = current.fence;
        if (await withholdOn(key)) continue;
        const outcome = await move(key, 'on', at, undefined, fence);
        reverted.add(key);
        if (outcome.changed) {
          await this.recordAdmin(actor, action, target, null, { operationId: ulid(), ...staleCarryRevertRow(kind, key, outcome) });
        }
        await confirm(key, fence, outcome);
      }
      // Read AFTER the reverts: an OFF that landed meanwhile is switched off below.
      const { keys, tenantHeld, fences } = await this.recordedOff(kind, tenantId, scopeId, at);
      // #1742: what the deployment already switched off inside its own unit, audited here —
      // the move below answers `changed: false` for it and would write no row. A move the
      // revert above undid is not credited as an in-unit OFF.
      for (const row of inUnitMovesToAudit(kind, keys, opts?.appliedInUnit, reverted)) {
        await this.recordAdmin(actor, action, target, null, { operationId: ulid(), ...row });
      }
      // #2045: every move here carries the fence of the call the record holds, so a scope a newer call
      // has moved since refuses it. A deployment from before the fence takes the OFF unfenced.
      const results: SystemSwitchReassert[] = [];
      const held = new Set(tenantHeld);
      for (const key of keys) {
        const fence = fences.get(key)!; // `recordedOff` read each key with its own row's fence
        const outcome = await move(key, 'off', at, held.has(key), fence);
        if (outcome.changed) {
          await this.recordAdmin(actor, action, target, null, {
            operationId: ulid(),
            ...reassertOffRow(kind, key, outcome.permissions),
            ...(outcome.fenced === true ? {} : { unfenced: true }),
          });
        }
        results.push(reassertEntry(kind, key, outcome));
        await confirm(key, fence, outcome);
      }
      // A subject marked owed converges to its record in either direction: OFF above, and here a
      // record of ON — sent whatever the scope reads now, because a scope that reads ON may still
      // be behind the record's fence, with an older call's OFF in flight that only the fence can
      // refuse (Codex r3, finding 1). Idempotent: an ON already in place changes nothing and moves
      // the fence. Every other record of ON keeps #1674's rule and turns nothing on.
      const settled = new Set([...keys, ...reverted]);
      const pending = [...owed.keys()].filter((key) => !settled.has(key));
      if (pending.length) {
        // Position and fence in one read: an ON is sent only under the fence of the ON it read.
        const now = new Map(await this.cp.switchRecordStatesOf(kind, tenantId, scopeId));
        for (const key of pending) {
          const row = now.get(key);
          if (row?.position !== 'on') {
            // No record (a call that held nothing, whose undo removed its row), or one that turned
            // OFF since the read above, which the next pass moves: nothing to send on this one. A
            // missing row's mark goes under its own id, so a newer call's mark stays.
            if (row === undefined) await this.cp.clearSwitchOwed(kind, tenantId, scopeId, key, owed.get(key)!);
            continue;
          }
          const fence = row.fence;
          if (await withholdOn(key)) continue;
          const outcome = await move(key, 'on', at, undefined, fence);
          if (outcome.changed) {
            await this.recordAdmin(actor, action, target, null, { operationId: ulid(), ...reassertOnRow(kind, key, outcome.permissions) });
            results.push(reassertEntry(kind, key, outcome));
          }
          await confirm(key, fence, outcome);
        }
      }
      if (onWithheld.length) {
        throw substratError(
          'precondition_failed',
          `${unfencedMessage(scopeId)} Its recorded OFF positions were applied; the owed ON of ` +
            `${onWithheld.map((k) => `'${k}'`).join(', ')} was not sent.`,
        );
      }
      return results;
    };

    /**
     * The peer switch's status read (#1706) — `systemGrantsStatusOf` with the subject
     * swapped, and delegated for the same reason the write is: a hosted scope's
     * `vertical:<slug>` grants live in the deployment serving it, and this host's own
     * namespace holds a placeholder no peer call ever consults. Reading the placeholder
     * would be confidently wrong rather than loudly unavailable, which on a kill switch's
     * status is the worse of the two, so a hosted scope with no delegation configured is
     * refused. The admin-log join happens HERE only — the deployment holds no admin log.
     */
    const peerGrantsStatusOf = async (
      actor: PlatformActorId,
      node: { tenantId: TenantId; scopeId: ScopeId },
    ): Promise<PeerGrantsStatusEntry[]> => {
      const { tenantId, scopeId } = node;
      let vertical: string | null = null;
      if (!this.cpLess) {
        const rec = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!rec) throw unknownScopeForTenant(tenantId, scopeId);
        vertical = rec.vertical;
      }
      if (!this.cpLess && vertical !== null && !this.peerSwitchDelegation) {
        throw substratError(
          'unavailable',
          `no delegation configured for hosted scope ${scopeId} (app '${vertical}') — cannot read which ` +
            `peers may call it`,
        );
      }
      const delegation = this.cpLess || vertical !== null ? this.peerSwitchDelegation : undefined;
      const states = delegation
        ? await delegation.status({ tenantId, scopeId })
        : peerGrantsEntry.array().parse(await this.scopeStub(scopeId).peerGrantsStatus());
      const offPeers = new Set(states.filter((p) => p.calls === 'off').map((p) => p.vertical as string));
      const explanations =
        offPeers.size > 0
          ? await lastSwitchedOffBy(tenantId, scopeId, 'peer', offPeers)
          : new Map<string, { actor: PlatformActorId; reason: string; at: Instant }>();
      const result = states.map((p) => ({
        vertical: p.vertical,
        calls: p.calls,
        switchedOff: explanations.get(p.vertical) ?? null,
      }));
      await this.recordAccess(actor, 'peerGrantsStatus', { tenantId, scopeId }, null, result.length);
      return result;
    };

    return {
      // #2069: a view of the view this admin was built over — the person added, its event kept.
      attributed: (onBehalfOf: OnBehalfOf) => this.attributed(onBehalfOf).admin,
      // #603: fixed at construction — a worker deployed without SECRET_BOX_KEY can never
      // store a credential, and saying so is what lets a transport answer 503 instead of 500.
      canStoreSecrets: isSecretBoxConfigured(this.secretBox),
      defineRole: async (actor, tenantId, role) => {
        const parsed = roleDefinition.parse(role);
        // #2447: judged in the ControlPlaneDO's unit, against this host's keys and the tenant's other
        // roles, so a role assigned through a door cannot be widened afterwards. A refusal writes
        // nothing, so a seat of the role as it was stored keeps working.
        const context = await this.definitionContext(tenantId, parsed);
        if (context.unreadable) throw substratError('forbidden', `role '${parsed.key}' cannot be judged: ${context.unreadable}`);
        // `defineRoleOrRefusal`, not the legacy `defineRole` an older coordinator reads. A ControlPlaneDO from
        // before #2447, met in a deploy's restart window, has no such method, so the call fails loudly rather
        // than being misread.
        // #2526: through `reply`, with the row, which the DO writes in the definition's unit, its
        // `before` the role it read there. A DO from before #2526 does not list the method, and refuses.
        const defined = await this.directory('defineRoleOrRefusal', tenantId, parsed, context.reservation, context.seatedInScopes,
          this.adminEntry(actor, 'defineRole', { tenantId }, null, parsed));
        if ('refused' in defined) throw substratError('forbidden', defined.refused);
        await this.fanOut(tenantId); // role definitions are projected into the tenant's scopes
      },
      listRoles: async (actor, filter?: RoleFilter): Promise<TenantRole[]> => {
        const rows = await this.cp.listRoles({
          tenantId: filter?.tenantId,
          source: filter?.source,
          limit: filter?.limit,
          cursor: filter?.cursor,
          order: filter?.order,
        });
        await this.recordAccess(actor, 'listRoles', { tenantId: filter?.tenantId ?? null }, filter, rows.length);
        // Parsed, not cast — the same parse the pure adapter does, which is what
        // makes the shared contract suite mean anything.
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
      assignRole: async (actor, assignment: RoleAssignment) => {
        // #2430: the platform's door — a role mixing reserved and other keys is refused (K-55).
        // At a scope node, read where the checker reads the role, against the scope class's own
        // reservations (it answers null when it has none). At the tenant node, against this host's,
        // in the ControlPlaneDO's unit that writes the tuple and its row (#2526).
        const { tenantId, scopeId } = assignment.node;
        if (!scopeId) {
          const assigned = await this.directory('assignTenantRole', tenantId, assignment.principalId, assignment.roleKey,
            [...this.reservedKeys], this.adminEntry(actor, 'assignRole', { tenantId, scopeId }, null, assignment));
          if (assigned.refused) throw substratError('forbidden', assigned.refused);
          // A tenant-level assignment changes the projected set and must fan out.
          await this.fanOut(tenantId);
          return;
        }
        if (await this.scopePermissionUsesLegacyPlaceholder(tenantId, scopeId)) {
          const refusal = await this.scopeStub(scopeId).reservedRoleRefusalFor(tenantId, assignment.roleKey, 'platform');
          if (refusal) throw await this.roleSeatRefused(scopeId, assignment.roleKey, refusal);
          await this.writeScopeTuple(scopeId, `principal:${assignment.principalId}`, `role:${assignment.roleKey}`, `scope:${scopeId}`, null, { ...this.roleWriter('assignRole', actor), tenantId });
          await this.recordAdmin(actor, 'assignRole', { tenantId, scopeId }, null, assignment);
          return;
        }
        const refusal = await auditedScopePermissionWrite({
          action: 'assignRole', request: { ...assignment },
          record: (after) => this.recordAdmin(actor, 'assignRole', { tenantId, scopeId }, null, after),
          write: async () => {
            const refusal = await this.scopeStub(scopeId).reservedRoleRefusalFor(tenantId, assignment.roleKey, 'platform');
            if (refusal) return refusal;
            unwrapReply(await this.scopeStub(scopeId).writeTupleAndAuditIntent(
              `principal:${assignment.principalId}`, `role:${assignment.roleKey}`, `scope:${scopeId}`, null, { ...this.roleWriter('assignRole', actor), tenantId },
            ));
            return null;
          },
          outcome: (refusal) => ({ phase: refusal ? 'refused' : 'applied', details: { changed: !refusal } }),
          logError: (message, fields) => console.error(message, fields),
        });
        if (refusal) throw await this.roleSeatRefused(scopeId, assignment.roleKey, refusal);
      },
      seatScopeRoleUnlessRemoved: async (actor, assignment: RoleAssignment): Promise<ScopeSeatResult> => {
        const { tenantId, scopeId } = assignment.node;
        if (!scopeId) throw substratError('validation_failed', 'seatScopeRoleUnlessRemoved seats at a scope node, never the tenant node');
        // Its write is the scope's own unit; a scope another host serves has none to judge it in.
        if (await this.scopePermissionUsesLegacyPlaceholder(tenantId, scopeId)) {
          throw substratError('conflict', `scope ${scopeId} is served elsewhere; seatScopeRoleUnlessRemoved writes in a scope this host serves`);
        }
        const answer = await auditedScopePermissionWrite<{ refusal: string } | { removedAt: string | null }>({
          action: 'assignRole', request: { ...assignment },
          record: (after) => this.recordAdmin(actor, 'assignRole', { tenantId, scopeId }, null, after),
          write: async () => {
            // #2430: the refusal `assignRole` makes, against the scope class's own reservations.
            const refusal = await this.scopeStub(scopeId).reservedRoleRefusalFor(tenantId, assignment.roleKey, 'platform');
            if (refusal) return { refusal };
            const removedAt = unwrapReply(await this.scopeStub(scopeId).writeRoleTupleUnlessRemoved(
              `principal:${assignment.principalId}`, `role:${assignment.roleKey}`, `scope:${scopeId}`,
              { ...this.roleWriter('seatScopeRoleUnlessRemoved', actor), tenantId },
            ));
            return { removedAt };
          },
          outcome: (a) => 'refusal' in a
            ? { phase: 'refused' }
            : a.removedAt ? { phase: 'refused', details: { removedAt: a.removedAt } } : { phase: 'applied', details: { changed: true } },
          logError: (message, fields) => console.error(message, fields),
        });
        if ('refusal' in answer) throw substratError('forbidden', answer.refusal);
        return answer.removedAt ? { seated: false, removedAt: answer.removedAt } : { seated: true };
      },
      unassignRole: async (actor, assignment: RoleAssignment) => {
        // Tombstone (K-21) — the checker skips revoked rows. A no-op returns false so
        // a repeat unassign is a refused no-op at a scope node, with no needless fan-out.
        const relation = `role:${assignment.roleKey}`;
        const { tenantId, scopeId } = assignment.node;
        if (!scopeId) {
          // One ControlPlaneDO method (#1184): the revoke, the removal fence (raised even when
          // nothing was held) and the audit row, so no add can land between any two of them.
          const changed = await this.cp.revokeAndFence(
            tenantId,
            assignment.principalId,
            relation,
            `tenant:${tenantId}`,
            this.adminEntry(actor, 'unassignRole', { tenantId, scopeId: null }, assignment, null),
          );
          // A tenant-level revoke changes the projected set — the tombstone must reach scopes.
          if (changed) await this.fanOut(tenantId);
          return;
        }
        if (await this.scopePermissionUsesLegacyPlaceholder(tenantId, scopeId)) {
          const changed = await this.scopeStub(scopeId).revokeTuple(
            `principal:${assignment.principalId}`, relation, `scope:${scopeId}`, new Date().toISOString(), { ...this.roleWriter('unassignRole', actor), tenantId },
          );
          if (changed) await this.recordAdmin(actor, 'unassignRole', { tenantId, scopeId }, assignment, null);
          return;
        }
        await auditedScopePermissionWrite({
          action: 'unassignRole', request: { ...assignment },
          record: (after) => this.recordAdmin(actor, 'unassignRole', { tenantId, scopeId }, assignment, after),
          write: () => this.scopeStub(scopeId).revokeTupleAndAuditIntent(
            `principal:${assignment.principalId}`, relation, `scope:${scopeId}`, new Date().toISOString(), { ...this.roleWriter('unassignRole', actor), tenantId },
          ),
          outcome: (changed) => ({ phase: changed ? 'applied' : 'refused', details: { changed } }),
          logError: (message, fields) => console.error(message, fields),
        });
      },
      grant: async (actor, raw: CapabilityGrant) => {
        // Parsed like its `grantToConnection`/`grantToSystem` siblings, not taken on
        // trust: the parse is where an `expiresAt` carrying a UTC offset is normalised
        // to Z text (#963), and liveness here is a lexicographic `expires_at > ?`.
        const grant = capabilityGrant.parse(raw);
        const legacy = !!grant.node.scopeId && await this.scopePermissionUsesLegacyPlaceholder(grant.node.tenantId, grant.node.scopeId);
        await this.refuseReservedGrant([grant.permission], legacy ? grant.node.scopeId! : null); // #2430
        const subject = `principal:${grant.principalId}`;
        const target = { tenantId: grant.node.tenantId, scopeId: grant.node.scopeId };
        if (!grant.node.scopeId && !grant.entity) {
          // #2526: a directory tuple, written with its row in one ControlPlaneDO unit. Tenant-level
          // → it changes the projected set, so it fans out.
          await this.directory('writeTenantTuple', grant.node.tenantId, subject, `granted:${grant.permission}`,
            `tenant:${grant.node.tenantId}`, grant.expiresAt ?? null, this.adminEntry(actor, 'grant', target, null, grant));
          await this.fanOut(grant.node.tenantId);
          return;
        }
        // Scope-level and entity grants write scope tuples (already local): no fan-out.
        if (legacy) {
          await writeGrant(subject, grant.permission, grant.node, grant.entity, grant.expiresAt);
          await this.recordAdmin(actor, 'grant', target, null, grant);
          return;
        }
        const refusal = await auditedScopePermissionWrite({
          action: 'grant', request: { ...grant },
          record: (after) => this.recordAdmin(actor, 'grant', target, null, after),
          write: async () => {
            const refusal = await this.scopeStub(grant.node.scopeId!).reservedGrantRefusalFor([grant.permission]);
            if (refusal) return refusal;
            await writeGrant(subject, grant.permission, grant.node, grant.entity, grant.expiresAt, true);
            return null;
          },
          outcome: (refusal) => ({ phase: refusal ? 'refused' : 'applied', details: { changed: !refusal } }),
          logError: (message, fields) => console.error(message, fields),
        });
        if (refusal) throw substratError('forbidden', refusal);
      },
      grantEntityShape: async (actor, grant) => {
        if (await this.scopePermissionUsesLegacyPlaceholder(grant.node.tenantId, grant.node.scopeId)) {
          await this.grantEntityShapeLocal(grant.node.scopeId, grant.principalId, grant.entity, grant.permissions);
          await this.recordAdmin(actor, 'grantEntityShape', grant.node, null, grant);
          return;
        }
        await this.refuseReservedGrant(grant.permissions, null);
        const refusal = await auditedScopePermissionWrite({
          action: 'grantEntityShape', request: { ...grant },
          record: (after) => this.recordAdmin(actor, 'grantEntityShape', grant.node, null, after),
          write: async () => {
            const refusal = await this.scopeStub(grant.node.scopeId).reservedGrantRefusalFor([...grant.permissions]);
            if (refusal) return refusal;
            await this.scopeStub(grant.node.scopeId).grantEntityShapeAndAuditIntent(grant.principalId, grant.entity, grant.permissions);
            return null;
          },
          outcome: (refusal) => ({ phase: refusal ? 'refused' : 'applied', details: { changed: !refusal } }),
          logError: (message, fields) => console.error(message, fields),
        });
        if (refusal) throw substratError('forbidden', refusal);
      },
      revokeEntityGrant: async (actor, raw) => {
        // #4586: `ctx.revoke`'s tombstone (K-21), made by the platform. Parsed and the object built
        // before anything is reached, so a kernel namespace as the entity type (`scope`, `tenant`)
        // is refused rather than aimed at a scope-wide grant. Where it lands is settled before the
        // audit opens, as the capability revoke's is: another tenant's scope is `not_found` and a
        // reaped one `conflict` (K-3), with nothing written.
        const revoke = entityGrantRevoke.parse(raw);
        const { tenantId, scopeId } = revoke.node;
        const object = entityObjectRef(revoke.entity, 'revokeEntityGrant');
        const rec = await this.scopeRecordForRead(tenantId, scopeId);
        const delegation = this.entityGrantDelegation;
        let write: () => Promise<boolean>;
        if (rec.vertical !== null && delegation) {
          // On the shared control plane an app's scope is a placeholder here: the tuple is in the
          // app's deployment, so the revoke goes there, between this side's intent and outcome.
          const served = { vertical: rec.vertical, verticalVersionId: rec.vertical_version_id, servingRef: rec.serving_ref };
          write = async () =>
            (await delegation.revoke({ tenantId, scopeId, served, principalId: revoke.principalId, permission: revoke.permission, entity: revoke.entity, actor })).changed;
        } else {
          if (this.servesScopesElsewhereNow && rec.vertical !== null) {
            // Never tombstoned in the placeholder, which would answer `changed: false` while the
            // person kept the access.
            throw substratError(
              'unavailable',
              `revokeEntityGrant cannot reach scope ${scopeId}: it is served by the '${rec.vertical}' deployment, ` +
                'and this host has no reach into it. Nothing was revoked.',
            );
          }
          write = () => this.scopeStub(scopeId).revokeTupleAndAuditIntent(
            `principal:${revoke.principalId}`, `granted:${revoke.permission}`, object, new Date().toISOString(),
            { ...this.roleWriter('revokeEntityGrant', actor), tenantId },
          );
        }
        try {
          const changed = await auditedScopePermissionWrite({
            action: 'revokeEntityGrant', request: { ...revoke },
            record: (after) => this.recordAdmin(actor, 'revokeEntityGrant', { tenantId, scopeId, vertical: rec.vertical }, revoke, after),
            write,
            outcome: (changed) => ({ phase: changed ? 'applied' : 'refused', details: { changed } }),
            logError: (message, fields) => console.error(message, fields),
          });
          return { changed };
        } catch (error) {
          // A deployment built before the route proves nothing changed (501): audited `refused`
          // above, and answered `unavailable`, since the app needs a new push. Any other failure may
          // have landed, so its intent stays open for the settle to close `unknown`.
          if ((error as { status?: unknown } | null)?.status === 501) {
            throw substratError('unavailable', error instanceof Error ? error.message : String(error));
          }
          throw error;
        }
      },
      reconcileEntityGrantShapes: async (actor, node, shapes, opts) => {
        // #2184: the bound types are the reconcile route's answer to the platform, not part of this
        // surface, which answers what the pure host's does.
        const { boundEver: _boundEver, ...result } = await this.topUpEntityGrantShapesLocal(node.tenantId, node.scopeId, shapes, opts?.batch);
        if (result.toppedUp > 0 || result.retired > 0) {
          await this.recordAdmin(actor, 'reconcileEntityGrantShapes', node, null, { shapes, ...result });
        }
        return result;
      },
      grantToConnection: async (actor: PlatformActorId, raw: ConnectionGrant) => {
        const grant = connectionGrant.parse(raw);
        const conn = await this.cp.readConnection(grant.connectionId, grant.node.tenantId);
        if (!conn) throw new Error(`connection not found: ${grant.connectionId}`);
        if (conn.revoked_at) {
          throw new Error(`connection ${grant.connectionId} is revoked — grant nothing to it`);
        }
        // A grant may not reach outside what the connection already is: it is
        // keyed (tenant, vertical, provider), and letting it hold a permission
        // elsewhere would make that key decorative. Another tenant's is refused by the
        // directory, which the read above names the node's tenant to.
        if (grant.node.scopeId) {
          const scope = await this.cp.getScopeRecord(grant.node.tenantId, grant.node.scopeId);
          if (!scope) {
            throw substratError('not_found', `unknown scope ${grant.node.scopeId} in tenant ${grant.node.tenantId}`);
          }
          if (scope.vertical !== conn.vertical) {
            throw new Error(
              `connection ${grant.connectionId} is for app '${conn.vertical}' and scope ` +
                `${grant.node.scopeId} runs '${scope.vertical ?? 'none'}'`,
            );
          }
        }
        // #2430: a connection acts for the external provider holding its token, so it is never
        // given a key reserved to a system principal — refused before the directory record, so a
        // refused grant is gathered by no later provision. Against this host's reservations, and
        // the scope class's when the scope is served here; a delegated scope's deployment judges
        // its own at delivery (`connectorGrantLocal`). A grant recorded before stays.
        await this.refuseReservedGrant([grant.permission], this.connectorDelegation ? null : (grant.node.scopeId ?? null));
        // #4857: refused before anything is written, so a malformed ref records nothing.
        const entityObject = grant.entity ? entityObjectRef(grant.entity, 'grantToConnection') : null;
        // #592: the directory-side record FIRST, so a grant whose tuple delivery
        // fails below is still gathered by the next provision/reconcile — the
        // repair channel — instead of vanishing. The tuple stays the only thing
        // the permission checker reads; this row is what the platform gathers
        // from so scopes provisioned AFTER the grant receive it too. #2526: the
        // record, the checks above made again, the admin row and — at the tenant
        // node — the tuple are one ControlPlaneDO unit.
        const { vertical } = await this.directory('grantConnectionInDirectory', {
          connectionId: grant.connectionId,
          tenantId: grant.node.tenantId,
          permission: grant.permission,
          scopeId: grant.node.scopeId ?? null,
          ...(entityObject ? { entity: entityObject } : {}),
          expiresAt: grant.expiresAt ?? null,
          grantedBy: grant.grantedBy,
          grantedAt: new Date().toISOString(),
        }, this.adminEntry(
          actor,
          'grantToConnection',
          { tenantId: grant.node.tenantId, scopeId: grant.node.scopeId, vertical: conn.vertical },
          null,
          {
            connectionId: grant.connectionId,
            provider: conn.provider,
            permission: grant.permission,
            node: grant.node,
            ...(grant.entity ? { entity: grant.entity } : {}),
          },
        ));
        if (!grant.node.scopeId) {
          // A tenant tuple changes the projected set, as its siblings' do: it fans out.
          await this.fanOut(grant.node.tenantId);
          return;
        }
        // #574: a scope-level grant is a SCOPE tuple, and the scope's DO lives in the
        // deployment serving it — for the shared control plane that is the vertical's
        // dispatch script, so the tuple write rides the delegation seam.
        if (this.connectorDelegation) {
          await this.connectorDelegation.grant({
            connectionId: grant.connectionId as ConnectionId,
            tenantId: grant.node.tenantId,
            scopeId: grant.node.scopeId,
            vertical,
            permission: grant.permission,
            expiresAt: grant.expiresAt,
            ...(grant.entity ? { entity: grant.entity } : {}),
          });
        } else {
          // #4857: one target per key per scope — the scope, or the entity named.
          await this.connectorGrantLocal(
            grant.connectionId as ConnectionId,
            grant.node.scopeId,
            grant.permission,
            grant.expiresAt,
            undefined,
            grant.entity,
          );
        }
      },

      revokeFromConnection: async (actor: PlatformActorId, raw: ConnectionRevoke) => {
        const revoke = connectionRevoke.parse(raw);
        const conn = await this.cp.readConnection(revoke.connectionId, revoke.node.tenantId);
        if (!conn) throw new Error(`connection not found: ${revoke.connectionId}`);
        if (!(await this.cp.getScopeRecord(revoke.node.tenantId, revoke.node.scopeId))) {
          throw substratError('not_found', `unknown scope ${revoke.node.scopeId} in tenant ${revoke.node.tenantId}`);
        }
        const connectionId = revoke.connectionId as ConnectionId;
        // #2732: the tuple first, where the scope is served, so a delivery that cannot happen
        // leaves the record (and with it the grant) exactly as it was.
        let tupleChanged: boolean;
        if (this.connectorDelegation) {
          if (!this.connectorDelegation.revoke) throw new ConnectorRevokeUnsupported(conn.vertical);
          tupleChanged = await this.connectorDelegation.revoke({
            connectionId,
            tenantId: revoke.node.tenantId,
            scopeId: revoke.node.scopeId,
            vertical: conn.vertical,
            permission: revoke.permission,
          });
        } else {
          tupleChanged = await this.connectorRevokeLocal(connectionId, revoke.node.scopeId, revoke.permission);
        }
        await this.directory('revokeConnectionGrantInDirectory', {
          connectionId: revoke.connectionId,
          tenantId: revoke.node.tenantId,
          permission: revoke.permission,
          scopeId: revoke.node.scopeId,
          revokedAt: new Date().toISOString(),
          tupleChanged,
        }, this.adminEntry(
          actor,
          'revokeFromConnection',
          { tenantId: revoke.node.tenantId, scopeId: revoke.node.scopeId, vertical: conn.vertical },
          { connectionId: revoke.connectionId, permission: revoke.permission, ...(revoke.revokedBy ? { revokedBy: revoke.revokedBy } : {}) },
          null,
        ));
      },

      grantToSystem: async (actor: PlatformActorId, raw: SystemGrant) => {
        // The scheduler's grant (#383) — mirror of grantToConnection. Narrow: one
        // module, one permission; tombstones on revoke; shows in the permission diff.
        const grant = systemGrant.parse(raw);
        const target = { tenantId: grant.node.tenantId, scopeId: grant.node.scopeId };
        const after = { moduleId: grant.moduleId, permission: grant.permission, node: grant.node };
        if (grant.node.scopeId) {
          if (await this.scopePermissionUsesLegacyPlaceholder(grant.node.tenantId, grant.node.scopeId)) {
            const written = await this.scopeStub(grant.node.scopeId).writeSystemGrant(
              grant.moduleId, `granted:${grant.permission}`, `scope:${grant.node.scopeId}`, grant.expiresAt ?? null,
            );
            if (!written) throw substratError('conflict', systemSwitchedOffMessage(grant.moduleId, grant.node.scopeId));
            await this.recordAdmin(actor, 'grantToSystem', target, null, after);
            return;
          }
          // #1666: refused while the module is switched off on this scope — checked and
          // written in one DO unit. Restore is the lever; a grant is not.
          const written = await auditedScopePermissionWrite({
            action: 'grantToSystem', request: { ...after, expiresAt: grant.expiresAt ?? null, grantedBy: grant.grantedBy },
            record: (row) => this.recordAdmin(actor, 'grantToSystem', target, null, row),
            write: () => this.scopeStub(grant.node.scopeId!).writeSystemGrantAndAuditIntent(
              grant.moduleId, `granted:${grant.permission}`, `scope:${grant.node.scopeId}`, grant.expiresAt ?? null,
            ),
            outcome: (written) => ({ phase: written ? 'applied' : 'refused', details: { changed: written } }),
            logError: (message, fields) => console.error(message, fields),
          });
          if (!written) {
            throw substratError('conflict', systemSwitchedOffMessage(grant.moduleId, grant.node.scopeId));
          }
          return;
        }
        // #1743: refused while the record holds the module off on any scope — checked and
        // written in one control-plane call, where the record and the tenant tuple both live,
        // and (#2526) the admin row with them.
        const off = await this.directory('writeTenantSystemGrant',
          grant.node.tenantId,
          grant.moduleId,
          `granted:${grant.permission}`,
          grant.expiresAt ?? null,
          this.adminEntry(actor, 'grantToSystem', target, null, after),
        );
        if (off.length > 0) {
          throw substratError('conflict', tenantSystemSwitchedOffMessage(grant.moduleId, off));
        }
        await this.fanOut(grant.node.tenantId);
      },

      // #1666: the schedule kill switch and its lever back — `system-switch.ts` is the
      // whole rule, shared with the pure adapter; this is the directory check, the reach
      // into the scope's storage, and the audit row around it.
      peerGrantsStatus: peerGrantsStatusOf,
      revokeFromPeer: async (actor: PlatformActorId, raw: PeerSwitch) => switchPeerAt(actor, raw, 'off'),
      restoreToPeer: async (actor: PlatformActorId, raw: PeerSwitch) => switchPeerAt(actor, raw, 'on'),
      revokeFromSystem: async (actor: PlatformActorId, raw: SystemSwitch) => switchSystem(actor, raw, 'off'),
      restoreToSystem: async (actor: PlatformActorId, raw: SystemSwitch) => switchSystem(actor, raw, 'on'),
      // #1674: the switch's status read — same gate, same delegation, and (unlike the
      // deployment it may delegate to) the admin log to explain an `off` entry.
      systemGrantsStatus: systemGrantsStatusOf,
      // #1674: the directory's record of the switch — the fleet read, and the re-assert a
      // scope that lost its marker gets after a wipe or a restore.
      listSystemSwitches: async (actor: PlatformActorId, filter?: SystemSwitchRecordFilter) => {
        const rows = await this.cp.listSystemSwitches(filter);
        await this.recordAccess(
          actor,
          'listSystemSwitches',
          { tenantId: (filter?.tenantId as TenantId | undefined) ?? null },
          filter ?? null,
          rows.length,
        );
        return rows.map((r) => systemSwitchRecord.parse(r));
      },
      tenantHeldSystemModules: async (actor: PlatformActorId, tenantId: TenantId, moduleIds: readonly ModuleId[]) => {
        const held = moduleIds.length
          ? await this.cp.tenantHeldOf('system', tenantId, moduleIds, new Date().toISOString())
          : [];
        await this.recordAccess(actor, 'tenantHeldSystemModules', { tenantId }, { moduleIds: [...moduleIds] }, held.length);
        return held as ModuleId[];
      },
      peerSwitchCarry: async (actor: PlatformActorId, node: { tenantId: TenantId; scopeId: ScopeId }) => {
        const {
          keys: switchedOffPeers,
          tenantHeld: tenantHeldPeers,
          fences: all,
        } = await this.recordedOff('peer', node.tenantId, node.scopeId, new Date().toISOString());
        const fences = Object.fromEntries(switchedOffPeers.map((v) => [v, all.get(v)!]));
        await this.recordAccess(actor, 'peerSwitchCarry', node, null, switchedOffPeers.length);
        return { switchedOffPeers, tenantHeldPeers, fences };
      },
      reassertSystemSwitches: reassertSystemSwitchesOf,
      // #1672 — the platform's two capability verbs. An intent precedes the scope write and
      // the outcome follows it. Neither the secret nor its hash is ever in before/after.
      mintCapability: async (
        actor: PlatformActorId,
        tenantId: TenantId,
        scopeId: ScopeId,
        input: BecomeCapabilityInput,
      ): Promise<MintedCapability> => {
        // Checked HERE as well as in the DO: a typed refusal thrown across the RPC arrives as
        // a bare message, and the caller would lose `validation_failed`. One function, so the
        // two sides cannot disagree about what a valid mint is.
        checkBecomeInput(input, new Date().toISOString() as Instant);
        await this.validateScopeAccess(tenantId, scopeId, 'mintCapability');
        const rec = await this.capabilityScopeRecord(tenantId, scopeId);
        // A hosted refusal precedes intent; the local migrate happens inside the audited write.
        this.assertCapabilityScopeReach(rec, scopeId, 'mintCapability');
        return auditedScopePermissionWrite({
          action: 'mintCapability', request: {
            mode: 'become',
            principal: input.principal,
            expiresAt: input.expiresAt,
            maxUses: input.maxUses,
            label: input.label ?? null,
          },
          record: (after) => this.recordAdmin(actor, 'mintCapability', { tenantId, scopeId, vertical: rec.vertical }, null, after),
          write: async () => (await this.capabilityScopeStub(rec, scopeId, 'mintCapability')).mintBecomeCapabilityAndAuditIntent(input, actor),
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
        // #1686: a hosted scope's directory is in the deployment serving it, reached through the
        // delegation; this host's own ScopeDO otherwise. Where it lands is settled before the
        // audit opens: a scope this host cannot reach is refused with nothing written.
        const rec = await this.capabilityScopeRecord(tenantId, scopeId);
        const { vertical } = rec;
        const delegation = this.capabilityDelegation;
        let revoke: () => Promise<CapabilityRecord | null>;
        if (vertical !== null && delegation) {
          const served = { vertical, verticalVersionId: rec.vertical_version_id, servingRef: rec.serving_ref };
          revoke = () => delegation.revoke({ tenantId, scopeId, served, capabilityId, actor });
        } else {
          const stub = await this.capabilityScopeStub(rec, scopeId, 'revokeCapability');
          revoke = () => stub.revokeCapabilityAsPlatform(capabilityId, actor);
        }
        // Intent first, then the outcome (#1666's grammar): a revoke whose answer is lost, or
        // whose outcome row cannot be written, is still on the admin log, and settles `unknown`.
        await auditedCapabilityRevoke({
          capabilityId,
          scopeId,
          record: (before, after) =>
            this.recordAdmin(actor, 'revokeCapability', { tenantId, scopeId, vertical }, before, after),
          revoke,
          logError: (message, fields) => console.error(message, fields),
        });
      },

      grantToOrg: async (actor, orgId, permission, node, entity) => {
        // The org must exist in the node's tenant. A grant to a phantom org looks
        // applied, resolves for nobody, and still shows up in the permission diff.
        await requireOrg(node.tenantId, orgId);
        const legacy = !!node.scopeId && await this.scopePermissionUsesLegacyPlaceholder(node.tenantId, node.scopeId);
        await this.refuseReservedGrant([permission], legacy ? node.scopeId! : null); // #2430: an org's members are people
        const target = { tenantId: node.tenantId, scopeId: node.scopeId };
        const after = { orgId, permission, node, entity };
        if (!node.scopeId && !entity) {
          // #2526: the org checked again, the tuple and its row, in one ControlPlaneDO unit.
          await this.directory('writeOrgTenantTuple', node.tenantId, orgId, `org:${orgId}`, `granted:${permission}`,
            `tenant:${node.tenantId}`, null, this.adminEntry(actor, 'grantToOrg', target, null, after));
          await this.fanOut(node.tenantId);
          return;
        }
        if (legacy) {
          await writeGrant(`org:${orgId}`, permission, node, entity);
          await this.recordAdmin(actor, 'grantToOrg', target, null, after);
          return;
        }
        const refusal = await auditedScopePermissionWrite({
          action: 'grantToOrg', request: after,
          record: (row) => this.recordAdmin(actor, 'grantToOrg', target, null, row),
          write: async () => {
            const refusal = await this.scopeStub(node.scopeId!).reservedGrantRefusalFor([permission]);
            if (refusal) return refusal;
            await writeGrant(`org:${orgId}`, permission, node, entity, undefined, true);
            return null;
          },
          outcome: (refusal) => ({ phase: refusal ? 'refused' : 'applied', details: { changed: !refusal } }),
          logError: (message, fields) => console.error(message, fields),
        });
        if (refusal) throw substratError('forbidden', refusal);
      },
      // -- vertical + version registry (#31) ---------------------------------

      // -- the hostname map (K-26) -------------------------------------------

      bindHostname: async (actor, input: BindHostnameInput) => {
        const parsed = bindHostnameInput.parse(input);
        // #2526: the scope, the holder whose status decides whether the name is reclaimable
        // (archived or reaped released it), the canonical's demotion, the bind and its row are one
        // ControlPlaneDO unit; the row's vertical is the scope's as that unit read it.
        await this.directory('bindHostnameInDirectory', {
          hostname: parsed.hostname,
          tenantId: parsed.tenantId,
          scopeId: parsed.scopeId,
          surface: parsed.surface,
          region: parsed.region,
          canonical: parsed.canonical,
          createdAt: new Date().toISOString(),
        }, this.adminEntry(actor, 'bindHostname', { tenantId: parsed.tenantId, scopeId: parsed.scopeId }, null, parsed));
      },
      // #2526: the three below read their row in the unit that writes it (refusing an unbound name
      // `not_found`, judging the no-op, filling the row's target and `before`), so the template
      // carries no tenant or scope of its own.
      setHostnameStatus: async (actor, raw: string, status, note?: string) => {
        const hostname = raw.toLowerCase(); // DNS is case-insensitive; the map is normalized
        await this.directory('setHostnameStatus', hostname, status, note ?? null,
          this.adminEntry(actor, 'setHostnameStatus', { tenantId: null }, null, { status, note: note ?? null }));
      },
      setHostnameIssuance: async (actor, raw, fields) => {
        const hostname = raw.toLowerCase(); // DNS is case-insensitive; the map is normalized
        await this.directory('setHostnameIssuance', hostname, {
          status: fields.status,
          note: fields.note ?? null,
          customHostnameId: fields.customHostnameId,
          validationRecords: fields.validationRecords.length ? JSON.stringify(fields.validationRecords) : null,
        }, this.adminEntry(actor, 'setHostnameIssuance', { tenantId: null }, null, { status: fields.status, note: fields.note ?? null }));
      },
      unbindHostname: async (actor, raw: string, owner) => {
        const hostname = raw.toLowerCase(); // DNS is case-insensitive; the map is normalized
        // The row the delete removed, so an owner is judged by the delete itself (#2285).
        await this.directory('deleteHostname', hostname, owner,
          this.adminEntry(actor, 'unbindHostname', { tenantId: null }, null, null));
      },
      listHostnames: async (actor, filter) => {
        const rows = await this.cp.listHostnames({
          tenantId: filter?.tenantId,
          scopeId: filter?.scopeId,
          status: filter?.status,
          verticalSlug: filter?.verticalSlug,
          limit: filter?.limit,
          cursor: filter?.cursor,
          order: filter?.order,
        });
        await this.recordAccess(
          actor,
          'listHostnames',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter,
          rows.length,
        );
        return rows.map(mapHostname);
      },
      // #1706: the directory's answer to "vertical Y in tenant T", in the ControlPlaneDO, by
      // the kernel's one rule. No actor, not logged — `resolveHostname`'s machine-path reason.
      resolveVerticalInstance: async (tenantId: TenantId, vertical: string): Promise<VerticalResolution> =>
        verticalResolution.parse(await this.cp.resolveVerticalInstance(tenantId, verticalSlug.parse(vertical))),
      resolvePeerInstance: async (tenantId: TenantId, callerScopeId: ScopeId, vertical: string) =>
        peerInstanceResolution.parse(await this.cp.resolvePeerInstance(tenantId, callerScopeId, verticalSlug.parse(vertical))),
      peerBinding: async (actor: PlatformActorId, tenantId: TenantId, callerScopeId: ScopeId, vertical: string) => {
        const row = await this.cp.peerBinding(tenantId, callerScopeId, verticalSlug.parse(vertical));
        await this.recordAccess(actor, 'peerBinding', { tenantId, scopeId: callerScopeId }, { vertical }, row ? 1 : 0);
        return row ? peerBindingSchema.parse(peerBindingOf(tenantId, callerScopeId, row.vertical ?? vertical, row)) : undefined;
      },
      peerBindings: async (actor: PlatformActorId, tenantId: TenantId, callerScopeId: ScopeId) => {
        const rows = await this.cp.peerBindings(tenantId, callerScopeId);
        await this.recordAccess(actor, 'peerBindings', { tenantId, scopeId: callerScopeId }, null, rows.length);
        return rows.map((r) => peerBindingSchema.parse(peerBindingOf(tenantId, callerScopeId, r.vertical, r)));
      },
      // App contracts step 5: the live contract bindings pointing at a scope, which its provision seats.
      contractBindingsTo: async (actor: PlatformActorId, tenantId: TenantId, targetScopeId: ScopeId) => {
        const rows = await this.cp.contractBindingsTo(tenantId, targetScopeId);
        await this.recordAccess(actor, 'contractBindingsTo', { tenantId, scopeId: targetScopeId }, null, rows.length);
        return rows;
      },
      contractBindingTargets: async (actor: PlatformActorId) => {
        const rows = await this.cp.contractBindingTargets();
        await this.recordAccess(actor, 'contractBindingTargets', {}, null, rows.length);
        return rows;
      },
      setPeerBinding: async (_actor: PlatformActorId, tenantId: TenantId, callerScopeId: ScopeId, vertical: string, targetScopeId: ScopeId | null, contracts?: readonly string[], how?: { readonly keepHeld?: boolean; readonly expectHeld?: boolean; readonly people?: boolean }) => {
        const answer = await this.cp.setPeerBinding(tenantId, callerScopeId, verticalSlug.parse(vertical), targetScopeId, contractsColumnOf(contracts), how?.keepHeld === true, how?.people ?? null, how?.expectHeld === true);
        if (!answer.ok) throw substratError(answer.code, answer.message);
        return { changed: answer.changed, previous: answer.previous as ScopeId | null };
      },
      // #3625 (K-64): the home scope of (tenant, app, environment). The rule is the kernel's (`home-scope.ts`).
      homeScopeOf: async (actor: PlatformActorId, tenantId: TenantId, vertical: string, environment?: string) => {
        const scopeId = await this.cp.homeScopeOf(tenantId, vertical, environment);
        await this.recordAccess(actor, 'homeScopeOf', { tenantId }, { vertical, environment: environment ?? 'prod' }, scopeId ? 1 : 0);
        return scopeId as ScopeId | null;
      },
      // D-83 (#3530 step 3): an app's environments. The rule is the kernel's (`app-environments.ts`).
      listEnvironments: async (actor: PlatformActorId, tenantId: TenantId, vertical: string) => {
        const rows = await this.cp.listEnvironments(tenantId, verticalSlug.parse(vertical));
        await this.recordAccess(actor, 'listEnvironments', { tenantId }, { vertical }, rows.length);
        return rows.map((r) => appEnvironmentSchema.parse(r));
      },
      defineEnvironment: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string }) => {
        const vertical = verticalSlug.parse(input.vertical);
        const out = await this.directory('defineEnvironmentAndAudit', { ...input, vertical }, actor,
          this.adminEntry(actor, 'defineEnvironment', { tenantId: input.tenantId, vertical }, null, null));
        return { environment: appEnvironmentSchema.parse(out.environment), created: out.created };
      },
      removeEnvironment: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string }) => {
        const vertical = verticalSlug.parse(input.vertical);
        return this.directory('removeEnvironmentAndAudit', { ...input, vertical },
          this.adminEntry(actor, 'removeEnvironment', { tenantId: input.tenantId, vertical }, null, null));
      },
      claimEnvironmentServe: async (_actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string },
        claim: string, leaseMs: number) =>
        this.directory('claimEnvironmentServe', { ...input, vertical: verticalSlug.parse(input.vertical) }, claim, leaseMs),
      releaseEnvironmentServe: async (_actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string }, claim: string) => {
        await this.cp.releaseEnvironmentServe({ ...input, vertical: verticalSlug.parse(input.vertical) }, claim);
      },
      setEnvironmentServing: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string },
        next: EnvironmentServing, expected: EnvironmentServing | null, claim?: string, acknowledge?: EnvironmentServeAcknowledgement,
        change?: EnvironmentServeChange) => {
        const vertical = verticalSlug.parse(input.vertical);
        // #3638: parsed here, judged in the directory's write that moves what the environment serves.
        const ack = acknowledge === undefined ? undefined : environmentServeAcknowledgement.parse(acknowledge);
        const moved = await this.directory('setEnvironmentServingAndAudit', { ...input, vertical }, next, expected,
          this.adminEntry(actor, 'setEnvironmentServing', { tenantId: input.tenantId, vertical }, null, null), claim, ack, change);
        if (!moved) {
          throw substratError('precondition_failed',
            `the environment '${input.name}' of '${vertical}' serves another record than the one this serve was diffed from: read it again`);
        }
      },
      // #3530 step 6: an environment given connections of its own, and the rule every connection door asks.
      setEnvironmentEffects: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string },
        effects: EnvironmentEffects) => {
        const vertical = verticalSlug.parse(input.vertical);
        return this.directory('setEnvironmentEffectsAndAudit', { ...input, vertical }, environmentEffectsSchema.parse(effects),
          this.adminEntry(actor, 'setEnvironmentEffects', { tenantId: input.tenantId, vertical }, null, null));
      },
      // D-93 Q3: a recording of a connector an environment holds.
      setEnvironmentConnectorRecording: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string },
        provider: string, recording: ConnectorRecording | null) => {
        const vertical = verticalSlug.parse(input.vertical);
        // Scrubbed and judged in the directory's write (kernel `setEnvironmentConnectorRecordingIn`), in the pure host's words.
        return this.directory('setEnvironmentConnectorRecordingAndAudit', { ...input, vertical }, provider, recording,
          this.adminEntry(actor, 'setEnvironmentConnectorRecording', { tenantId: input.tenantId, vertical }, null, null));
      },
      // D-83 (#3530): a recording an environment's calls to an app with no pair are answered from.
      setEnvironmentPeerRecording: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string },
        target: string, recording: PeerRecording | null) => {
        const vertical = verticalSlug.parse(input.vertical);
        // Judged in the directory's write (kernel `setEnvironmentPeerRecordingIn`), in the pure host's words.
        return this.directory('setEnvironmentPeerRecordingAndAudit', { ...input, vertical }, target, recording,
          this.adminEntry(actor, 'setEnvironmentPeerRecording', { tenantId: input.tenantId, vertical }, null, null));
      },
      // D-83 (#3530): an environment paired with an environment of another name of a target app.
      setEnvironmentPeerPair: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string },
        target: string, pair: string | null) => {
        const vertical = verticalSlug.parse(input.vertical);
        // Judged in the directory's write (kernel `setEnvironmentPeerPairIn`), in the pure host's words.
        return this.directory('setEnvironmentPeerPairAndAudit', { ...input, vertical }, target, pair,
          this.adminEntry(actor, 'setEnvironmentPeerPair', { tenantId: input.tenantId, vertical }, null, null));
      },
      // D-83 (#3530): an environment's own value for a declared setting.
      setEnvironmentSetting: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string },
        key: string, value: string | null) => {
        const vertical = verticalSlug.parse(input.vertical);
        // Judged in the directory's write (kernel `setEnvironmentSettingIn`), in the pure host's words.
        return this.directory('setEnvironmentSettingAndAudit', { ...input, vertical }, key, value,
          this.adminEntry(actor, 'setEnvironmentSetting', { tenantId: input.tenantId, vertical }, null, null));
      },
      // D-83 (#3530): an environment's own secret: sealed here, so the directory only ever holds ciphertext.
      setEnvironmentSecret: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string },
        key: string, value: string) => {
        const vertical = verticalSlug.parse(input.vertical);
        assertEnvironmentSetting(key, value);
        const sealed = await this.secretBox.seal(value);
        return this.directory('setEnvironmentSecretAndAudit', { ...input, vertical }, key, sealed, new Date().toISOString(),
          this.adminEntry(actor, 'setEnvironmentSetting', { tenantId: input.tenantId, vertical }, null, null));
      },
      openEnvironmentSecrets: async (actor: PlatformActorId, input: { tenantId: TenantId; vertical: string; name: string },
        keys: readonly string[]) => {
        const vertical = verticalSlug.parse(input.vertical);
        const out = await openEnvironmentSecretRows(this.secretBox, input.name, await this.cp.environmentSecrets({ ...input, vertical }), keys);
        // The K-24 receipt: the app and the keys opened, never a value.
        await this.recordAccess(actor, 'openEnvironmentSecrets', { tenantId: input.tenantId }, { vertical, keys: Object.keys(out) }, Object.keys(out).length);
        return out;
      },
      connectionReach: async (_actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId) =>
        connectionReachSchema.parse(await this.cp.connectionReach(tenantId, scopeId)),

      recordedConnector: async (_actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, provider: string) =>
        this.cp.recordedConnector(tenantId, scopeId, provider),
      resolveHostname: async (raw: string) =>
        // The router's per-request read. No actor, not logged — the same machine-path
        // carve-out resolveIdentity has (K-24). Shares its mapping with the router's
        // own resolver so the two cannot disagree on what resolves.
        toRouteTarget(await this.cp.readRoute(normalizeHostname(raw))),
      registerVertical: async (actor, input: RegisterVerticalInput) => {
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
        // Declared provisioner intent (#455) — the request half of the tenant-provisioner
        // capability; the grant is its own column, never part of this refreshable bag.
        if (parsed.provisions) installSpec.provisions = parsed.provisions;
        // Declared email-sender intent (#303) — the request half; the grant is its own column.
        if (parsed.sendsEmail) installSpec.sendsEmail = parsed.sendsEmail;
        // Where the scope lifecycle is held (#1713) — read by the lifecycle delivery's targets.
        if (parsed.lifecycle) installSpec.lifecycle = parsed.lifecycle;
        // D-84: the catalog's hint that the app is a plugin (`vertical.plugin`).
        if (parsed.plugin) installSpec.plugin = true;
        const installSpecJson = Object.keys(installSpec).length ? JSON.stringify(installSpec) : null;
        const existing = await this.cp.readVertical(parsed.slug);
        if (existing) {
          // D-94: a scope builder's push writes only to an app recorded as built for its scope. Judged
          // here, on the row this write is for: the app may have been registered by its tenant while
          // the push's bundle was uploading.
          if (parsed.builtForScope && existing.built_for_scope !== parsed.builtForScope) {
            throw substratError('conflict', `app '${parsed.slug}' was not built for scope ${parsed.builtForScope}`);
          }
          // Idempotent on an identical registration; a changed source OR owner conflicts —
          // claim-on-first-push (builder-plane.md): a slug's owner is fixed at first push.
          if (
            existing.source === parsed.source &&
            existing.name === parsed.name &&
            existing.owner_tenant === parsed.ownerTenant
          ) {
            // The env-spec evolves with the manifest — refresh it on an otherwise-identical
            // re-registration so a declared config change propagates without a conflict.
            // For BUILTIN verticals `listed` is seed metadata too (derived from the catalog's
            // `connected` flag), so it refreshes alongside — without this, rows registered
            // before they were listable stay unlisted forever (the empty-marketplace bug).
            // A pushed vertical's `listed` is the staff publish decision — never touched.
            await this.cp.updateVerticalManifestMeta(
              parsed.slug,
              envSpecJson,
              installSpecJson,
              parsed.source === 'builtin' ? (parsed.listed ? 1 : 0) : null,
            );
            return;
          }
          if (existing.owner_tenant !== parsed.ownerTenant) {
            throw substratError(
              'conflict',
              `app '${parsed.slug}' is owned by ${existing.owner_tenant ?? 'the platform'}, not ${parsed.ownerTenant ?? 'the platform'}`,
            );
          }
          throw substratError('conflict', `app '${parsed.slug}' is already registered as ${existing.source}`);
        }
        await this.directory('insertVertical', parsed.slug, parsed.name, parsed.source, parsed.ownerTenant, envSpecJson, installSpecJson, parsed.listed ? 1 : 0, verticalOwnerNow(),
          this.adminEntry(actor, 'registerVertical', { tenantId: null }, null, parsed), parsed.builtForScope ?? null);
      },
      listVerticals: async (actor, page) => {
        const rows = await this.cp.listVerticals(page);
        await this.recordAccess(actor, 'listVerticals', {}, page ?? null, rows.length);
        return rows.map(mapVertical);
      },
      publishVersion: async (actor, input: StoredVersionInput) => {
        // #3612: the stored input, whose `bundleDigest` only the control plane's own push sets.
        const parsed = storedVersionInput.parse(input);
        const owning = await this.cp.readVertical(parsed.verticalSlug);
        if (!owning) {
          throw substratError('not_found', `unknown app '${parsed.verticalSlug}'`);
        }
        // Lands PENDING — a push is not a deploy — except for a PRIVATE vertical
        // (tenant-owned, not listed), whose blast radius is its own tenant: there the
        // sandbox contract is the gate and the version self-admits, noted so the
        // publish seam can tell a staff vouch from this shortcut. The DO judges it again on the
        // vertical as the insert's unit reads it, and that is what the row and the version carry
        // (#2528); this read answers an older DO, which takes what it is sent.
        const { admission: landing, note: landingNote } = publishedAdmission(parsed.admissionBasis, { ownerTenant: owning.owner_tenant, listed: !!owning.listed });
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
        await this.directory('insertVersion', {
          ...audited,
          migrationDigest,
          manifestJson: split.manifestJson,
          migrations: split.migrations,
          originJson: origin ? JSON.stringify(origin) : null,
          admission: landing,
          admissionNote: landingNote,
          createdAt: new Date().toISOString(),
        }, this.adminEntry(actor, 'publishVersion', { tenantId: null }, null, {
          ...audited,
          // The digest the registry holds, which differs from the pushed one only for an unheld version.
          migrationDigest,
          ...(origin ? { origin } : {}),
          admission: landing,
        }));
      },
      verticalScopeStores: async (actor, verticalSlug: string) => {
        const stores = await this.directory('verticalScopeStores', verticalSlug);
        await this.recordAccess(actor, 'verticalScopeStores', {}, { verticalSlug }, stores.length);
        return stores;
      },
      deploymentPage: async (actor, owner, cursor, limit, repositories) =>
        this.cp.deploymentPage(owner, cursor, limit, actor, this.onBehalfOf, repositories),
      versionSummary: async (actor, verticalSlug) => {
        const summary = await this.cp.versionSummary(verticalSlug);
        await this.recordAccess(actor, 'listVersions', {}, { verticalSlug }, 1);
        return summary;
      },
      listVersions: async (actor, verticalSlug: string, page) => {
        const rows = await this.cp.listVersions(verticalSlug, page);
        await this.recordAccess(actor, 'listVersions', {}, { verticalSlug }, rows.length);
        return rows.map(mapListedVersion);
      },
      getVersion: async (actor, versionId: string, verticalSlug?: string) => {
        const row = await this.cp.readVersion(versionId);
        // A version of another vertical reads as absent when the caller named one.
        const hit = row && (verticalSlug === undefined || row.vertical_slug === verticalSlug) ? row : undefined;
        await this.recordAccess(actor, 'getVersion', {}, { versionId, verticalSlug }, hit ? 1 : 0);
        return hit ? mapVersion(hit) : undefined;
      },
      // #2528: each vertical write below is one DO call that reads the row's `before`, and runs its
      // guard, in the unit that writes; it refuses an unknown vertical with not_found.
      setVerticalListed: async (actor, slug: string, listed: boolean) => {
        // Listing is the moment other tenants start trusting this code, so the version they
        // would install must carry a real staff vouch — an auto-admitted prod version has never
        // been read by anyone but its author. The DO refuses one; it also resolves any pending
        // publish request.
        await this.directory('updateVerticalListed', slug, listed ? 1 : 0,
          this.adminEntry(actor, 'setVerticalListed', { tenantId: null }, null, { listed }));
      },
      requestPublish: async (actor, slug: string) => {
        await this.directory('updateVerticalPublishRequest', slug, new Date().toISOString(),
          this.adminEntry(actor, 'requestPublish', { tenantId: null }, null, { slug }));
      },
      setVerticalInstallsBlocked: async (actor, slug: string, blocked: boolean) => {
        await this.directory('updateVerticalInstallsBlocked', slug, blocked ? 1 : 0,
          this.adminEntry(actor, 'setVerticalInstallsBlocked', { tenantId: null }, null, { installsBlocked: blocked }));
      },
      setVerticalTenantProvisioner: async (actor, slug: string, granted: boolean) => {
        await this.directory('updateVerticalTenantProvisioner', slug, granted ? 1 : 0,
          this.adminEntry(actor, 'setVerticalTenantProvisioner', { tenantId: null }, null, { tenantProvisioner: granted }));
      },
      setVerticalEmailSender: async (actor, slug: string, granted: boolean) => {
        await this.directory('updateVerticalEmailSender', slug, granted ? 1 : 0,
          this.adminEntry(actor, 'setVerticalEmailSender', { tenantId: null }, null, { emailSender: granted }));
      },
      setVerticalTraceSampling: async (actor, slug: string, input: VerticalTraceSampling) => {
        const rates = verticalTraceSampling.parse(input);
        await this.directory('updateVerticalTraceSampling', slug, rates.serving, rates.previews,
          this.adminEntry(actor, 'setVerticalTraceSampling', { tenantId: null }, null, rates));
      },
      deleteVertical: async (actor, slug: string) => {
        // Refused while any restorable scope is bound (the DO counts them in the delete's unit).
        // `reaped` is terminal history and never blocks. Deployed dispatch scripts are NOT reaped
        // here — they become orphans for the cleanup script (#248). #2501: the period's `until`
        // is read here, on the clock its `since` was.
        await this.directory('deleteVertical', slug,
          this.adminEntry(actor, 'deleteVertical', { tenantId: null }, null, null), verticalOwnerNow());
      },
      listVerticalOwners: async (actor, slug: string) => {
        const periods = (await this.cp.listVerticalOwners(slug)).map((p) => verticalOwnerPeriod.parse(p));
        await this.recordAccess(actor, 'listVerticalOwners', { tenantId: null }, { slug }, periods.length);
        return periods;
      },
      admitVersion: async (actor, versionId: string, opts?: { review?: { digest: string } }) => {
        // Judged in the DO's unit (#2528): idempotent on an admitted version, except an AUTO-admitted
        // one, which it upgrades to a manual vouch; a rejected one is refused. The DO fills the row,
        // with the install review the admission was made on (#3613).
        await this.directory('admitVersion', versionId,
          this.adminEntry(actor, 'admitVersion', { tenantId: null }, null, null),
          ...(opts?.review ? [{ digest: opts.review.digest }] : []));
      },
      promotionImpact: async (actor, verticalSlug: string, channel, versionId: string): Promise<ExportBreak[]> => {
        const incoming = await this.cp.readVersion(versionId);
        if (!incoming || incoming.vertical_slug !== verticalSlug) {
          throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
        }
        const current = await this.cp.readChannel(verticalSlug, channel);
        const outgoing = current ? await this.cp.readVersion(current.version_id) : undefined;
        const breaks = outgoing
          ? await this.exportBreaksBetween(actor, verticalSlug, outgoing.manifest_json, incoming.manifest_json)
          : [];
        await this.recordAccess(actor, 'promotionImpact', { tenantId: null }, { verticalSlug, channel, versionId }, breaks.length);
        return breaks;
      },
      rejectVersion: async (actor, versionId: string, note: string) => {
        // Judged in the DO's unit (#2528): an admitted version is refused, a rejected one is a no-op.
        await this.directory('rejectVersion', versionId, note,
          this.adminEntry(actor, 'rejectVersion', { tenantId: null }, null, { admission: 'rejected', note }));
      },
      setVersionRetirement: async (actor, verticalSlug: string, versionId: string, retiresAt: string) => {
        // Judged in the DO's unit (#3374 (c)): at least 90 days out, never earlier. The DO fills the row.
        await this.directory('setVersionRetirement', verticalSlug, versionId, retiresAt,
          this.adminEntry(actor, 'setVersionRetirement', { tenantId: null }, null, null));
      },
      markVersionBundlePruned: async (actor, verticalSlug: string, versionId: string) => {
        // Set once in the DO's unit, which fills the row.
        return await this.directory('markVersionBundlePruned', verticalSlug, versionId,
          this.adminEntry(actor, 'pruneVersionBundle', { tenantId: null }, null, null));
      },
      clearVersionBundlePruned: async (actor, verticalSlug: string, versionId: string, markedAt: string) =>
        // A compare-and-set on the mark's date in the DO's unit, which fills the row.
        await this.directory('clearVersionBundlePruned', verticalSlug, versionId, markedAt,
          this.adminEntry(actor, 'unpruneVersionBundle', { tenantId: null }, null, null)),
      promoteVersion: async (
        actor,
        verticalSlug: string,
        channel,
        versionId: string,
        acknowledge?: PromotionAcknowledgement,
        options?: { unlistedOnly?: boolean; servesMajors?: boolean; earlierMajor?: number; judgeOnly?: boolean },
      ) => {
        const incoming = await this.cp.readVersion(versionId);
        if (!incoming) throw substratError('not_found', `unknown version ${versionId}`);
        if (incoming.vertical_slug !== verticalSlug) {
          throw substratError('conflict', `version ${versionId} belongs to '${incoming.vertical_slug}'`);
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
          : await (async () => {
              if (channel !== 'prod') throw substratError('validation_failed', 'an earlier major is released on prod alone');
              return earlierMajorReleaseTarget({
                vertical: verticalSlug,
                earlierJson: (await this.cp.readVertical(verticalSlug))?.earlier_majors,
                major: options.earlierMajor!,
                head: { version: incoming.version, deploymentRef: incoming.deployment_ref },
                servesMajors: options.servesMajors === true,
              });
            })();
        const current = target ? { version_id: target.versionId } : await this.cp.readChannel(verticalSlug, channel);
        const outgoing = current ? await this.cp.readVersion(current.version_id) : undefined;
        const ack = promotionAcknowledgement.parse(acknowledge ?? {});

        // The owning tenant's live scopes a PRIVATE prod promote re-points — below for an embedded
        // vertical, after the in-place serve for a dispatch-backed one (#321) — read before
        // anything moves so the #2178 gate can judge each one. A release into an earlier major
        // re-points none: only the installs on that major's script run it.
        const owning = channel === 'prod' ? await this.cp.readVertical(verticalSlug) : undefined;
        const owned =
          !target && owning && owning.owner_tenant !== null && !owning.listed
            ? (await this.cp.listScopes({ tenantId: owning.owner_tenant, vertical: verticalSlug, status: ['active'] })).filter(isPrimaryScopeRow)
            : [];

        // #2178, ahead of the acknowledgements below because none of them passes it. What the promote
        // moves something from: the channel's version, the version served in place (a prod promote
        // serves the incoming one next, and a failed serve leaves it behind the channel), and what each
        // re-pointed scope RUNS (`runningVersionOf`: on the serving script, the served version).
        const served = target
          ? { ref: target.ref, versionId: target.versionId }
          : channel === 'prod' && owning?.serving_ref && owning.serving_version_id
            ? { ref: owning.serving_ref, versionId: owning.serving_version_id }
            : null;
        // And what each scope it moves last reconciled (`PROVISIONED_VERSIONS_SQL`).
        await this.assertNoStrandFrom(
          [
            outgoing?.id,
            served?.versionId,
            ...owned.map((s) => runningVersionOf(mapScope(s), served)),
          ],
          incoming.id,
          incoming,
          served || owned.length > 0
            ? await this.cp.provisionedVersionsOf(verticalSlug, served, owned.length > 0 ? owning!.owner_tenant : null)
            : [],
        );

        // #3539 (K-65): a listed app takes no breaking change within its major. Ranked against what
        // the channel names and what the serving script runs (a failed serve leaves it behind), by
        // the rules `substrat changeset` writes with. Ahead of the acknowledgements, because none of
        // them passes it. Refused here when the vertical is listed as read above, and judged again in
        // the unit that moves the channel, so a listing that lands meanwhile is seen (#2565).
        const breakingWithinMajor = channel === 'prod'
          ? await this.releaseWithinMajor(
              verticalSlug,
              [outgoing, served ? await this.cp.readVersion(served.versionId) : undefined],
              incoming,
              // #3539 part 2: a new major is served beside the old one only by a caller that serves
              // in place, and only from a version with an archive script to serve from.
              options?.servesMajors === true && incoming.deployment_ref !== null,
            )
          : null;
        if (breakingWithinMajor && owning?.listed) throw breakingWithinMajorRefusal(breakingWithinMajor);

        // #2993 part 4: the incoming version declares every type the vertical's scopes hold. Ahead
        // of the acknowledgements, because none of them passes it.
        // K-65 (#3539): a release into an earlier major reaches the scopes on its script alone.
        assertScopeTypesKept(
          verticalSlug,
          await (target ? this.cp.scopeTypesHeldBy(verticalSlug, target.ref) : this.cp.scopeTypesHeldBy(verticalSlug)),
          incoming.manifest_json,
        );

        // #2333: the acknowledgements answer the review they were given against, or none at all.
        const reviewed = async (v: VersionRow): Promise<ReviewedVersion> => ({
          id: v.id,
          permissionDigest: v.permission_digest,
          migrationDigest: v.migration_digest,
          migrations: (await this.cp.readVersionMigrations(v.id))?.migrations ?? null,
          doClasses: recordedStoreClasses(v.manifest_json),
        });
        // The one rule the review read answers with too, so the two cannot disagree.
        const digestsOf = (v: VersionRow): JudgedVersion => ({ id: v.id, permissionDigest: v.permission_digest, migrationDigest: v.migration_digest });
        const needs = promotionNeeds(outgoing && digestsOf(outgoing), digestsOf(incoming));
        await assertPromoteReviewCurrent({
          ack,
          channel,
          baseId: outgoing?.id ?? null,
          permissionsChange: needs.permissionChange,
          migrationsChange: needs.migrationChange,
          read: async () => ({ base: outgoing ? await reviewed(outgoing) : null, incoming: await reviewed(incoming) }),
        });

        // §4's checkpoints, at the moment of exposure. A first promotion has
        // nothing to diff against — the gate is about change, not existence.
        if (outgoing) {
          if (needs.permissionChange && !ack.permissionChange) {
            throw substratError('conflict',
              `promotion changes the permission surface (${outgoing.permission_digest} → ` +
                `${incoming.permission_digest}) — acknowledge it explicitly to promote`,
            );
          }
          if (needs.migrationChange && !ack.migrationChange) {
            throw substratError('conflict', migrationChangeRefusal(outgoing.migration_digest, incoming.migration_digest));
          }
          // #1705 PR 3: an export an installed consumer imports, dropped or re-versioned.
          if (!ack.exportBreak) {
            const breaks = await this.exportBreaksBetween(actor, verticalSlug, outgoing.manifest_json, incoming.manifest_json);
            if (breaks.length > 0) throw substratError('precondition_failed', exportBreakRefusal(breaks));
          }
        }

        // K-79: judged, and nothing moved. The promote itself is judged again.
        if (options?.judgeOnly) return;

        // K-65 (#3539): a release into an earlier major moves no channel. Its admin row, the
        // acknowledgement's evidence, lands only while that major's script still runs the version its
        // gates were judged against, with the listing and the admission read in the DO's unit as a
        // prod promote's are. The caller then serves it on the script and records that.
        if (target) {
          const judged = await this.directory('recordEarlierMajorPromote', verticalSlug, target.major, target.versionId, versionId,
            options?.unlistedOnly === true, this.adminEntry(
              actor,
              'promoteVersion',
              { tenantId: null, vertical: verticalSlug },
              outgoing ? { versionId: outgoing.id, version: outgoing.version } : null,
              { channel, versionId, version: incoming.version, earlierMajor: target.major, acknowledged: ack },
            ), breakingWithinMajor);
          if (!judged) throw promoteRaceRefusal(channel);
          return;
        }

        const promotedAt = new Date().toISOString();
        // #2333: a compare-and-set. Every gate above — the review binding, the digest checkpoints,
        // the export breaks — was judged against `outgoing`, across awaits another promote can run
        // in. The control plane moves the pointer, and writes the timeline row (what makes rollback a
        // choice among recorded moments, and `at` the PITR anchor a data rollback would rewind to),
        // only if the pointer still names `outgoing`; the promote that lost the race is refused as
        // stale and writes nothing. Its admin row commits with the move, ahead of the rebinds below,
        // which record their own — and the acknowledgement is recorded, not just enforced.
        // #2565: the listing's rule and the `unlistedOnly` door are judged in that unit too.
        const moved = await this.directory('promoteChannel', outgoing?.id ?? null, {
          id: ulid(),
          vertical_slug: verticalSlug,
          channel,
          version_id: versionId,
          from_version_id: outgoing?.id ?? null,
          actor,
          at: promotedAt,
        }, options?.unlistedOnly === true, this.adminEntry(
          actor,
          'promoteVersion',
          { tenantId: null, vertical: verticalSlug },
          outgoing ? { versionId: outgoing.id, version: outgoing.version } : null,
          { channel, versionId, version: incoming.version, acknowledged: ack },
        ), breakingWithinMajor);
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
        // `deployment_ref`) serves in place off a stable script. Rebinding a legacy
        // scope's version HERE would reroute it to the incoming version's per-version
        // dispatch script — a fresh, empty Durable Object namespace — stranding its
        // data before the in-place serve can adopt it. So the control-plane-api promote
        // handler owns adopt-then-rebind for those, in the correct order (serve →
        // adopt legacy scopes onto the serving script → advance versions). We skip the
        // rebind here for them. An EMBEDDED vertical (no per-version script;
        // deployment_ref null — builtins, the contract tests) has no such hazard and
        // keeps the rebind here, which is the only place it happens for that path.
        for (const s of incoming.deployment_ref ? [] : owned) {
          if (s.vertical_version_id === versionId) continue;
          const prev = s.vertical_version_id ? await this.cp.readVersion(s.vertical_version_id) : undefined;
          if (prev && prev.migration_digest !== incoming.migration_digest) {
            await this.snapshotScope(actor, s.tenant_id as TenantId, s.scope_id as ScopeId, {
              // #3314: a rollback point, not a keepsake, so it expires and the snapshot GC reaps it.
              expiresAt: prePromoteSnapshotExpiresAt(Date.now()),
            });
          }
          await this.cp.bindScopeVersion(s.scope_id, versionId, verticalSlug,
            undefined, undefined, undefined, undefined, undefined,
            this.adminEntry(actor, 'bindScopeVersion',
              { tenantId: s.tenant_id as TenantId, scopeId: s.scope_id as ScopeId },
              prev ? { versionId: prev.id, version: prev.version } : null,
              { versionId, vertical: verticalSlug, version: incoming.version, via: 'promoteVersion' }));
        }
      },
      listChannels: async (actor, verticalSlug: string, page) => {
        // `prod` is the only live channel (#509 retired dev/staging). Filter before the parse
        // so a legacy dev/staging row — inert data a pre-retirement push may have left — never
        // reaches the now-`prod`-only `verticalChannel.parse` and throws.
        const rows = (await this.cp.listChannels(verticalSlug, page)).filter((r) => r.channel === 'prod');
        // The serving script runs ONE version (#286); surface it on the prod row so a
        // failed in-place serve (channel moved, serve did not) reads honestly instead of
        // claiming the new version is live (#321).
        const serving = (await this.cp.readVertical(verticalSlug))?.serving_version_id ?? null;
        await this.recordAccess(actor, 'listChannels', {}, { verticalSlug }, rows.length);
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
        const rows = await this.cp.listChannelHistory(verticalSlug, channel, page);
        await this.recordAccess(actor, 'listChannelHistory', {}, { verticalSlug, channel }, rows.length);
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
      listStoredChannelHistory: async (actor, verticalSlug: string) => {
        const rows = await this.cp.listChannelHistory(verticalSlug);
        await this.recordAccess(actor, 'listChannelHistory', {}, { verticalSlug }, rows.length);
        return rows.map((r) => ({
          id: r.id,
          verticalSlug: r.vertical_slug,
          channel: r.channel,
          versionId: r.version_id,
          fromVersionId: r.from_version_id,
          actor: r.actor,
          at: r.at,
        }));
      },
      bindingImpact: async (actor, tenantId, scopeId, versionId: string, opts): Promise<ExportBreak[]> => {
        const { v, scope } = await bindTarget(tenantId, scopeId, versionId);
        // #2178: a move no acknowledgement passes is refused here too, so a caller asking first
        // (an adopt, an Update) stops before anything is copied.
        await this.assertBindingShapesKept(mapScope(scope), v, opts?.servingRef);
        const breaks = await this.bindBreaks(actor, mapScope(scope), v, opts?.servingRef);
        await this.recordAccess(actor, 'bindingImpact', { tenantId, scopeId }, { versionId, ...opts }, breaks.length);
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
        if (opts?.expectedServing && !await this.cp.servesNow(opts.expectedServing)) throw lost();
        if (opts?.expectedErasureEpoch !== undefined && await this.cp.scopeErasureEpoch(tenantId, scopeId) !== opts.expectedErasureEpoch) {
          throw substratError('precondition_failed', 'scope erasure changed; reload the scope and retry');
        }
        const ack = bindAcknowledgement.parse(opts?.acknowledge ?? {});
        // #3638: what this bind acknowledges if the scope is a named environment's preview, judged in
        // the directory's write that moves it (kernel `environmentBindRefusalIn`).
        const envAck = opts?.environmentAcknowledge === undefined
          ? undefined
          : environmentServeAcknowledgement.parse(opts.environmentAcknowledge);
        // #2347: a route moving in the same write is judged with it, as `bindingImpact` is.
        const servingRef = opts?.servingRef;
        // #2178 first: no acknowledgement passes it, so none should be asked for ahead of it.
        await this.assertBindingShapesKept(mapScope(scope), v, servingRef);
        // #1756: an export an app in this tenant imports, dropped or re-versioned by what this
        // scope would run. Before the snapshot, so a refused bind leaves nothing behind.
        if (!ack.exportBreak) {
          const breaks = await this.bindBreaks(actor, mapScope(scope), v, servingRef);
          if (breaks.length > 0) throw substratError('precondition_failed', bindExportBreakRefusal(breaks));
        }
        // Fork-before-promote (§4): snapshot the pre-migration data if this rebind
        // crosses a migration boundary. Gated on a real digest change and on opt-in.
        if (opts?.snapshot && scope.vertical_version_id) {
          const outgoing = await this.cp.readVersion(scope.vertical_version_id);
          if (outgoing && outgoing.migration_digest !== v.migration_digest) {
            // #3314: a rollback point, not a keepsake, so it expires and the snapshot GC reaps it.
            await this.snapshotScope(actor, tenantId, scopeId, { expiresAt: prePromoteSnapshotExpiresAt(Date.now()) });
          }
        }
        const audit = this.adminEntry(actor, 'bindScopeVersion', { tenantId, scopeId },
          servingRef === undefined ? null : { servingRef: scope.serving_ref ?? null }, {
            versionId, vertical: v.vertical_slug, version: v.version,
            ...(servingRef !== undefined ? { servingRef } : {}),
            ...(opts?.expectedVersionId !== undefined ? { expectedVersionId: opts.expectedVersionId } : {}),
            ...(opts?.expectedServing ? { expectedServing: opts.expectedServing } : {}),
            // #3638: an environment's acknowledgement is recorded with this bind, as a serve's is with its record.
            ...(ack.exportBreak || envAck ? { acknowledged: { ...ack, ...envAck } } : {}),
          });
        // #3638: through `reply`, so an environment's checkpoint refusal arrives with its code and reason.
        if (!await this.directory('bindScopeVersionJudged', scopeId, versionId, v.vertical_slug, opts?.expectedVersionId,
          opts?.expectedErasureEpoch, opts?.confirmMove, servingRef, opts?.expectedServing, audit, envAck)) {
          // The erasure and copy-move conditions keep their own refusal: only a moved binding or a
          // moved serving version is the race a rebind's review answers.
          const now = await this.cp.getScopeRecord(tenantId, scopeId);
          const raced = (opts?.expectedVersionId !== undefined && (now?.vertical_version_id ?? null) !== opts.expectedVersionId)
            || (opts?.expectedServing !== undefined && !await this.cp.servesNow(opts.expectedServing));
          throw raced ? lost() : substratError('precondition_failed', 'scope binding changed; reload the scope and retry');
        }
      },
      recordScopeScriptCopy: async (_actor, tenantId, scopeId, scriptRef, moveId, opts) => {
        const result = await this.cp.recordScopeScriptCopy(tenantId, scopeId, scriptRef, moveId, opts?.role ?? null, opts?.loadStamp ?? null,
          ...(opts?.leaseMs !== undefined ? [opts.leaseMs] : []));
        if (result === 'invalid') throw substratError('conflict', 'copy script and move must name a real script');
        if (result === 'missing') throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        if (result === 'reaping') throw substratError('precondition_failed', `scope ${scopeId} is being reaped`);
      },
      markScopeStoresFenced: async (actor, tenantId, scopeId, opts) => {
        await this.directory('markScopeStoresFenced', tenantId, scopeId, opts?.whileTenantDeleting === true,
          this.adminEntry(actor, 'markScopeStoresFenced', { tenantId, scopeId }, null, { storesFenced: true }),
          opts?.archivedBy === undefined && opts?.deletingBy === undefined ? undefined : opts);
      },
      scopeStoresFencedAt: async (_actor, tenantId, scopeId) => this.cp.scopeStoresFencedAt(tenantId, scopeId),
      beginScopeScriptReap: async (_actor, tenantId, scopeId, opts) => {
        const result = await this.cp.beginScopeScriptReap(tenantId, scopeId, opts?.expiredBy, opts?.unlessEnvironment);
        if (result.startsWith('environment:')) throw environmentReapRefusal(result.slice('environment:'.length));
        if (result === 'missing') throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        if (result === 'not-due') throw substratError('precondition_failed', `scope ${scopeId} is no longer due to expire (pinned or renewed since it was listed); not reaped`);
        if (result === 'pending') throw substratError('precondition_failed', `scope ${scopeId} has a copy move in flight; retry reap after it settles`);
      },
      backfillScopeScriptCopy: async (actor, tenantId, scopeId, scriptRef, opts) => {
        if (!scriptRef) throw substratError('conflict', 'a backfilled copy must name a real script');
        // The audit row is written in the insert's own unit, stamped there with its erasure epoch.
        return this.cp.backfillScopeScriptCopy(tenantId, scopeId, scriptRef,
          this.adminEntry(actor, 'backfillScopeCopy', { tenantId, scopeId }, null, { scriptRef, fromLogId: opts?.fromLogId ?? null }));
      },
      claimExpiredScopeScriptCopies: async (_actor, input) =>
        (await this.cp.claimExpiredScopeScriptCopies(input)).map(scopeScriptCopyOf),
      settleScopeScriptCopy: async (_actor, tenantId, scopeId, scriptRef, moveId, state, marker, opts) =>
        this.cp.settleScopeScriptCopy(tenantId, scopeId, scriptRef, moveId, state, marker?.loadStamp ?? null, marker?.revision ?? null,
          opts?.claimedBy),
      touchScopeScriptCopy: async (_actor, tenantId, scopeId, scriptRef, moveId) =>
        this.cp.touchScopeScriptCopy(tenantId, scopeId, scriptRef, moveId),
      renewScopeScriptCopy: async (_actor, tenantId, scopeId, moveId, opts) =>
        this.cp.renewScopeScriptCopy(tenantId, scopeId, moveId, ...(opts?.leaseMs !== undefined ? [opts.leaseMs] : [])),
      listScopeScriptCopies: async (_actor, filter) => (await this.cp.listScopeScriptCopies(filter)).map(scopeScriptCopyOf),
      // #5265: by script name, from the directory's copy; it refuses while a tenant's object is ahead of it.
      scriptHolds: async (_actor, input) => this.cp.scriptHolds({ refs: [...input.refs], vertical: input.vertical, limit: input.limit }),
      /**
       * Record that this scope's provision has now run against `versionId` (#1172).
       *
       * Audited like every other directory write, and deliberately narrow: it takes the
       * version rather than deriving it, so the caller records what it actually
       * reconciled against rather than whatever the scope happens to be bound to by the
       * time the write lands.
       */
      markScopeProvisioned: async (actor, tenantId, scopeId, versionId: string | null, outcome?: ReconcileOutcome) => {
        const scope = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!scope) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        const finished = versionId !== null && outcome?.retirementsFinished === true;
        await this.cp.markScopeProvisioned(scopeId, versionId, finished, outcome?.boundShapes,
          this.adminEntry(actor, 'markScopeProvisioned', { tenantId, scopeId }, null, {
            versionId,
            ...(finished ? { retirementsFinished: true } : {}),
            ...(versionId !== null && outcome?.boundShapes ? { boundShapes: outcome.boundShapes } : {}),
          }), outcome?.contracts, outcome?.entitlements);
      },
      verticalServing: async (actor, verticalSlug: string) => {
        const r = await this.cp.readVertical(verticalSlug);
        if (!r) throw substratError('not_found', `unknown app '${verticalSlug}'`);
        await this.recordAccess(actor, 'verticalServing', {}, { verticalSlug }, r.serving_ref ? 1 : 0);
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
        const r = await this.cp.readVertical(verticalSlug);
        if (!r) throw substratError('not_found', `unknown app '${verticalSlug}'`);
        // K-65 (#3539): a release served on an earlier major's own script moves that major's entry alone.
        if (opts?.earlierMajor !== undefined) {
          const major = opts.earlierMajor;
          if (supersede) throw substratError('validation_failed', 'a serve records a new major or a release into an earlier one, not both');
          const entry = earlierMajorsOf(r.earlier_majors).find((m) => m.major === major);
          if (!expected || !entry || entry.versionId !== expected.versionId) throw servingRaceRefusal(verticalSlug);
          const incoming = await this.cp.readVersion(parsed.versionId);
          if (!incoming || incoming.vertical_slug !== verticalSlug) {
            throw substratError('not_found', `unknown version ${parsed.versionId} for app '${verticalSlug}'`);
          }
          // #2993 part 4 and #2178, as an in-place serve is judged, over the installs on that script.
          assertScopeTypesKept(verticalSlug, await this.cp.scopeTypesHeldBy(verticalSlug, entry.ref), incoming.manifest_json);
          await this.assertNoStrandFrom(
            [entry.versionId],
            incoming.id,
            incoming,
            await this.cp.provisionedVersionsOf(verticalSlug, { ref: entry.ref, versionId: entry.versionId }, null),
          );
          await this.directory('setEarlierMajorServing', verticalSlug, major, {
            ref: parsed.ref, versionId: parsed.versionId, doClasses: parsed.doClasses, migrationTag: parsed.migrationTag,
          }, { versionId: expected.versionId, doClasses: expected.doClasses, migrationTag: expected.migrationTag }, this.adminEntry(
            actor,
            'setVerticalServing',
            { tenantId: null },
            null,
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
        // #2178: every install on the serving script runs the new version from this moment. A new
        // major's first serve moves nobody onto its script: the installs stay on the earlier one.
        if (r.serving_version_id && !supersede) {
          const incoming = await this.cp.readVersion(parsed.versionId);
          if (incoming) {
            // #2993 part 4: and it declares every type their scopes hold.
            assertScopeTypesKept(verticalSlug, await this.cp.scopeTypesHeldBy(verticalSlug), incoming.manifest_json);
            await this.assertNoStrandFrom(
              [r.serving_version_id],
              incoming.id,
              incoming,
              r.serving_ref ? await this.cp.provisionedVersionsOf(verticalSlug, { ref: r.serving_ref, versionId: r.serving_version_id }, null) : [],
            );
          }
        }
        // #2528/#2577: a compare-and-set on the serving state the gate above judged, its class set
        // and tag included, across awaits another serve can run in. The DO fills the row's `before`
        // from the state it moves.
        const moved = await this.directory('setVerticalServing', verticalSlug, {
          ref: parsed.ref,
          versionId: parsed.versionId,
          doClassesJson: JSON.stringify(parsed.doClasses),
          migrationTag: parsed.migrationTag,
        }, this.adminEntry(
          actor,
          'setVerticalServing',
          { tenantId: null },
          null,
          {
            vertical: verticalSlug, ref: parsed.ref, versionId: parsed.versionId,
            ...(supersede ? { supersedes: { major: supersede.major, endsAt: supersede.endsAt } } : {}),
          },
        ), servedFromRow(r), supersede);
        if (!moved) throw servingRaceRefusal(verticalSlug);
      },
      versionManifest: async (actor, verticalSlug: string, versionId: string) => {
        const v = await this.cp.readVersion(versionId);
        if (!v || v.vertical_slug !== verticalSlug) {
          throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
        }
        await this.recordAccess(actor, 'versionManifest', {}, { verticalSlug, versionId }, v.manifest_json ? 1 : 0);
        return v.manifest_json;
      },
      versionMigrations: async (actor, verticalSlug: string, versionId: string) => {
        const v = await this.cp.readVersionMigrations(versionId);
        if (!v || v.verticalSlug !== verticalSlug) {
          throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
        }
        await this.recordAccess(actor, 'versionMigrations', {}, { verticalSlug, versionId }, v.migrations?.length ?? 0);
        return v.migrations;
      },
      versionMigrationsExtracted: async (actor, verticalSlug: string, versionId: string) => {
        const v = await this.cp.readMigrationsExtracted(versionId);
        if (!v || v.verticalSlug !== verticalSlug) {
          throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
        }
        await this.recordAccess(actor, 'versionMigrationsExtracted', {}, { verticalSlug, versionId }, v.digest ? 1 : 0);
        return v.digest;
      },
      recordMigrationsExtracted: async (actor, verticalSlug: string, versionId: string, digest: string) => {
        const v = await this.cp.readMigrationsExtracted(versionId);
        if (!v || v.verticalSlug !== verticalSlug) {
          throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
        }
        await this.cp.recordMigrationsExtracted(versionId, digest, this.adminEntry(
          actor,
          'recordMigrationsExtracted',
          { tenantId: null, vertical: verticalSlug },
          null,
          { vertical: verticalSlug, versionId, digest },
        ));
      },
      admitStudioBuilder: async (actor, input) => {
        const admission = studioBuilderAdmission.parse(input);
        if (!(await this.cp.getScopeRecord(admission.tenantId, admission.scopeId))) {
          throw substratError('not_found', `unknown scope ${admission.scopeId} in tenant ${admission.tenantId}`);
        }
        await this.recordAdmin(
          actor,
          'admitStudioBuilder',
          { tenantId: admission.tenantId, scopeId: admission.scopeId, vertical: admission.vertical },
          null,
          { vertical: admission.vertical, versionId: admission.versionId, issuer: admission.issuer, sub: admission.sub },
        );
      },
      storeDriverAttestation: async (actor, driver, registrationDigest) => {
        const record = await this.cp.storeDriverAttestation(driver, registrationDigest);
        await this.recordAccess(actor, 'storeDriverAttestation', { tenantId: null }, { driver, registrationDigest }, record ? 1 : 0);
        return record;
      },
      storeDriverGoodRollout: async (actor, driver, seq) => {
        const record = await this.cp.storeDriverGoodRollout(driver, seq);
        await this.recordAccess(actor, 'storeDriverGoodRollout', { tenantId: null }, { driver, seq }, record ? 1 : 0);
        return record;
      },
      wireWalkPasses: async (actor, limit) => {
        const rows = await this.cp.wireWalkPasses(limit);
        await this.recordAccess(actor, 'wireWalkPasses', { tenantId: null }, { limit }, rows.length);
        return rows;
      },
      studioAdmission: async (actor, tenantId, scopeId) => {
        const record = await this.cp.studioAdmission(tenantId, scopeId);
        await this.recordAccess(actor, 'studioAdmission', { tenantId, scopeId }, null, record ? 1 : 0);
        return record;
      },
      studioAdmittedScopes: async (actor, tenantId, limit) => {
        const scopes = (await this.cp.studioAdmittedScopes(tenantId, limit)).map((s) => s as ScopeId);
        await this.recordAccess(actor, 'studioAdmittedScopes', { tenantId }, { limit }, scopes.length);
        return scopes;
      },
      passReceiptPrior: async (actor, tenantId, scopeId, receiptAdminId) => {
        const record = await this.cp.passReceiptPrior(tenantId, scopeId, receiptAdminId);
        await this.recordAccess(actor, 'passReceiptPrior', { tenantId, scopeId }, { receiptAdminId }, record ? 1 : 0);
        return record;
      },
      confirmStudioInstall: async (actor, input) => {
        const { tenantId, scopeId, ...after } = studioInstallConfirmation.parse(input);
        if (!(await this.cp.getScopeRecord(tenantId, scopeId))) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        await this.recordAdmin(actor, 'confirmStudioInstall', { tenantId, scopeId, vertical: after.vertical }, null, after);
      },
      recordWireAuth: async (actor, input) => {
        const row = deploymentWireAuth.parse(input);
        const written = await this.cp.recordWireAuth(row, this.adminEntry(
          actor,
          'recordWireAuth',
          { tenantId: null, vertical: row.verticalSlug },
          null,
          { vertical: row.verticalSlug, deploymentRef: row.deploymentRef, versionId: row.versionId, record: row.record },
        ));
        // Thrown here, not in the directory's object, so the code survives the RPC.
        if (!written) throw substratError('not_found', `no capability record for '${row.deploymentRef}': app '${row.verticalSlug}' is not registered`);
      },
      listWireAuth: async (actor, input) => {
        // Judged here, before the call into the directory's object, so a refusal keeps its code; the
        // judged copy is what crosses the RPC and reaches the log (its own fields, the reach first).
        const filter = assertWireAuthFilter(input);
        const rows = await this.cp.listWireAuth(filter);
        await this.recordAccess(actor, 'listWireAuth', wireAuthAccessTarget(filter), filter, rows.length);
        return rows;
      },
      setScopeServingRef: async (actor, tenantId, scopeId, servingRef, opts) => {
        const scope = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!scope) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        const ack = bindAcknowledgement.parse(opts?.acknowledge ?? {});
        // #1756: onto (or off) a serving script, the scope runs other code before its pointer
        // moves. Judged here, so no caller that routes first and binds second passes unasked.
        const bound = scope.vertical_version_id ? await this.cp.readVersion(scope.vertical_version_id) : undefined;
        if (bound) await this.assertBindingShapesKept(mapScope(scope), bound, servingRef);
        if (!ack.exportBreak && bound) {
          const breaks = await this.bindBreaks(actor, mapScope(scope), bound, servingRef);
          if (breaks.length > 0) throw substratError('precondition_failed', bindExportBreakRefusal(breaks));
        }
        if (!await this.cp.setScopeServingRef(scopeId, servingRef, opts?.expectedErasureEpoch, opts?.confirmMove,
          this.adminEntry(actor, 'setScopeServingRef', { tenantId, scopeId },
            { servingRef: scope.serving_ref ?? null },
            { servingRef, ...(ack.exportBreak ? { acknowledged: ack } : {}) }))) {
          throw substratError('precondition_failed', 'scope erasure or reap changed; reload and retry');
        }
      },
      recordKeptCopyResolution: async (actor, tenantId, scopeId, r) => {
        const scope = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!scope) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        await this.recordAdmin(
          actor,
          'resolveKeptCopy',
          { tenantId, scopeId },
          { script: r.script, keptAt: r.keptAt, revision: r.revisionBefore },
          { action: r.action, liveScript: r.liveScript, revision: r.revisionAfter },
        );
      },
      setScopeExpiresAt: async (actor, tenantId, scopeId, expiresAt) => {
        const scope = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!scope) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        const set = await this.cp.setScopeExpiresAt(scopeId, expiresAt,
          this.adminEntry(actor, 'setScopeExpiresAt', { tenantId, scopeId },
            { expiresAt: scope.expires_at ?? null }, { expiresAt }));
        if (typeof set === 'string') throw environmentPinRefusal(set.slice('environment:'.length));
        if (!set) throw substratError('conflict', `scope ${scopeId} is being reaped; its expiry can no longer be moved`);
      },
      recordScopeSignIn: async (actor, tenantId, scopeId, signIn, hold, versionId) => {
        const next = signIn === null ? null : scopeSignIn.parse(signIn);
        // The directory judges the hold, compares with what is recorded (writing nothing, and leaving
        // no admin row, when they agree) and audits what it recorded: its before and after replace these.
        const written = await this.cp.recordScopeSignIn(tenantId, scopeId, next,
          this.adminEntry(actor, 'recordScopeSignIn', { tenantId, scopeId }, null, { signIn: next }), hold, versionId);
        if (!written) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
      },
      beginScopeSignIn: async (actor, tenantId, scopeId, signIn, versionId, options) => {
        const next = signIn === null ? null : scopeSignIn.parse(signIn);
        // A delivery that changes the record clears it first (the directory's before replaces this one).
        const begun = await this.cp.beginScopeSignIn(tenantId, scopeId, next,
          this.adminEntry(actor, 'recordScopeSignIn', { tenantId, scopeId }, null, { signIn: null }), versionId, options?.unrecorded === true);
        if ('hold' in begun) return begun.hold;
        if (begun.refused === 'busy' || begun.refused === 'recorded') return null;
        throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
      },
      abandonScopeSignIn: async (_actor, tenantId, scopeId, hold) => {
        await this.cp.abandonScopeSignIn(tenantId, scopeId, hold);
      },
      scopeSignIn: async (actor, tenantId, scopeId) => {
        const row = await this.cp.getScopeRecord(tenantId, scopeId);
        const found = row !== undefined && row.status !== 'reaped';
        await this.recordAccess(actor, 'getScopeRecord', { tenantId, scopeId }, null, found ? 1 : 0);
        if (!found) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        return row.sign_in_issuer && row.sign_in_client_id ? scopeSignIn.parse({ issuer: row.sign_in_issuer, clientId: row.sign_in_client_id }) : null;
      },
      keepAlivePendingScopeCopy: async (actor, tenantId, scopeId, moveId, status, expectedExpiresAt, expiresAt) => {
        return this.cp.keepAlivePendingScopeCopy(
          tenantId, scopeId, moveId, status, expectedExpiresAt, expiresAt,
          this.adminEntry(actor, 'setScopeExpiresAt', { tenantId, scopeId },
            { expiresAt: expectedExpiresAt }, { expiresAt }),
        );
      },
      scopeAppliedMigrations: async (actor, tenantId, scopeId) => {
        const scope = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!scope) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        const applied = await this.scopeStub(scopeId).appliedMigrations();
        await this.recordAccess(actor, 'scopeAppliedMigrations', { tenantId, scopeId }, null, applied.length);
        return applied;
      },
      scopeMigrationBookmarks: async (actor, tenantId, scopeId) => {
        const scope = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!scope) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        const bookmarks = await this.scopeStub(scopeId).migrationBookmarks();
        await this.recordAccess(actor, 'scopeMigrationBookmarks', { tenantId, scopeId }, null, bookmarks.length);
        return bookmarks;
      },
      scopeDatabaseSize: async (actor, tenantId, scopeId) => {
        // Reaped is refused, not read: addressing the deleted DO would recreate it.
        await this.scopeRecordForRead(tenantId, scopeId);
        const bytes = await this.scopeStub(scopeId).databaseSize();
        await this.recordAccess(actor, 'scopeDatabaseSize', { tenantId, scopeId }, null, 1);
        return bytes;
      },
      scopeStoreSizes: async (actor, tenantId, scopeId) => {
        const sizes = await this.readScopeStoreSizes(tenantId, scopeId);
        await this.recordAccess(actor, 'scopeStoreSizes', { tenantId, scopeId }, null, sizes.length);
        return sizes;
      },
      scopeAttachmentBytes: async (actor, tenantId, scopeId) => {
        // Reaped is refused, not read: addressing the deleted DO would recreate it.
        await this.scopeRecordForRead(tenantId, scopeId);
        const bytes = await this.scopeStub(scopeId).attachmentBytes();
        await this.recordAccess(actor, 'scopeAttachmentBytes', { tenantId, scopeId }, null, 1);
        return bytes;
      },
      rewindScope: async (actor, tenantId, scopeId, bookmark, opts) => {
        const scope = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!scope) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
        // Audit FIRST: a destructive rewind that fails halfway must still be on the
        // record — the entry names the intent; the DO's refusals name the outcome.
        await this.recordAdmin(actor, 'rewindScope', { tenantId, scopeId }, null, {
          bookmark,
          force: opts?.force ?? false,
          delegated: opts?.localApply === false,
        });
        if (opts?.localApply === false) {
          // The scope's data lives in a dispatch vertical's own deployment; the route
          // delegates the actual rewind to its `/internal/rewind`. Touching this
          // host's namespace here would PITR an unrelated, unused DO.
          return { rewindingTo: bookmark };
        }
        // #1819: the same rewind a dispatched vertical runs, holding what the scope switched off.
        return this.rewindScopeLocal(scopeId, bookmark, { force: opts?.force, tenantId });
      },
      createOrg: async (actor: PlatformActorId, input: CreateOrgInput) => {
        const parsed = createOrgInput.parse(input);
        // #2526: the org and its row in one unit; an org that exists already writes neither.
        await this.directory('insertOrg',
          parsed.id,
          parsed.tenantId,
          parsed.slug,
          parsed.name,
          new Date().toISOString(),
          this.adminEntry(actor, 'createOrg', { tenantId: parsed.tenantId }, null, parsed),
        );
      },
      listOrgs: async (actor, tenantId: TenantId) => {
        const orgs = (await this.cp.listOrgs(tenantId)).map(mapOrg);
        await this.recordAccess(actor, 'listOrgs', { tenantId }, null, orgs.length);
        return orgs;
      },
      getOrg: async (actor, tenantId: TenantId, orgId: OrgId) => {
        const r = await this.cp.readOrg(tenantId, orgId);
        await this.recordAccess(actor, 'getOrg', { tenantId }, { orgId }, r ? 1 : 0);
        return r ? mapOrg(r) : undefined;
      },
      addMember: async (actor, tenantId, principal, orgId, opts) => {
        const expiresAt = opts?.expiresAt ?? null;
        // #2526: the org's check, the tuple and its row, in one ControlPlaneDO unit.
        await this.directory('writeOrgTenantTuple', tenantId, orgId, `principal:${principal}`, 'member', `org:${orgId}`, expiresAt,
          this.adminEntry(actor, 'addMember', { tenantId }, null, memberAddedAudit(principal, orgId, expiresAt)));
        await this.fanOut(tenantId); // membership is a tenant-level tuple
      },
      applyMembership: async (actor, change) => {
        // The row is minted here, where attribution and `causedBy` live, and written by the
        // ControlPlaneDO in the same synchronous method as the fence, the bound and the tuple
        // (#1184): one DO unit, so nothing lands between the check and the write.
        const { tenantId, principal, roleKey, op, orgId } = change;
        const assignment = { principalId: principal, roleKey, node: { tenantId, scopeId: null } };
        const result = await this.cp.applyMembership(
          change,
          op === 'add'
            ? this.adminEntry(actor, 'assignRole', { tenantId, scopeId: null }, null, assignment)
            : this.adminEntry(actor, 'unassignRole', { tenantId, scopeId: null }, assignment, null),
          // #2047: the org's own row, when the change joins or leaves one. The unit fills in its
          // `before`/`after` and writes it only for what it does — a join's carries the expiry.
          orgId ? this.adminEntry(actor, op === 'add' ? 'addMember' : 'removeMember', { tenantId }, null, null) : undefined,
          // #2430: what this host's modules reserve, so the unit refuses an add of a role carrying it.
          [...this.reservedKeys],
        );
        // The tenant-level tuple, or its tombstone, reaches the projections.
        if (result.applied && (op === 'add' || result.changed)) await this.fanOut(tenantId);
        return result;
      },
      copyScopeMembership: async (actor, copy) => {
        // The row is minted here, where attribution and `causedBy` live; the ControlPlaneDO fills
        // its `before`/`after` and writes it in the unit, only when a role moved (K-82).
        const result = await this.cp.copyScopeMembership(
          copy,
          this.adminEntry(actor, 'copyScopeMembership', { tenantId: copy.tenantId, scopeId: null }, null, null),
          // #2430: the copy seats a person's role, so the unit refuses one carrying a reserved key.
          [...this.reservedKeys],
        );
        // The tenant-level tuples it moved reach the projections.
        if (result.applied && (result.granted.length > 0 || result.revoked.length > 0)) await this.fanOut(copy.tenantId);
        return result;
      },
      removeMember: async (actor, tenantId, principal, orgId) => {
        await requireOrg(tenantId, orgId);
        // Tombstone (K-21), never DELETE, with the removal fence in the same DO method
        // (#1184). A repeat revoke stays a silent no-op rather than a second audit row.
        const changed = await this.cp.revokeAndFence(
          tenantId,
          principal,
          'member',
          `org:${orgId}`,
          this.adminEntry(actor, 'removeMember', { tenantId }, { principal, orgId }, null),
        );
        if (changed) await this.fanOut(tenantId); // the tombstone must reach the projections
      },
      listMembers: async (actor, tenantId, orgId, options) => {
        await requireOrg(tenantId, orgId);
        const rows = await this.cp.listMembers(
          tenantId,
          `org:${orgId}`,
          options?.includeRevoked ?? false,
        );
        await this.recordAccess(actor, 'listMembers', { tenantId }, { orgId, ...options }, rows.length);
        return rows.map((r) =>
          orgMembership.parse({
            principal: r.subject.slice('principal:'.length),
            orgId,
            revokedAt: r.revoked_at,
            expiresAt: r.expires_at,
          }),
        );
      },
      createTenant: async (actor, input: CreateTenantInput) => {
        const parsed = createTenantInput.parse(input);
        // Idempotent: re-creating an existing tenant is a no-op, not audited. The DO writes the
        // row with the tenant it created as its `after`.
        await this.directory('createTenant',
          parsed.id,
          parsed.slug,
          parsed.name,
          new Date().toISOString(),
          parsed.provisionedByTenant ?? null,
          this.adminEntry(actor, 'createTenant', { tenantId: parsed.id }, null, null),
        );
      },
      setTenantStatus: async (actor, tenantId, status: TenantStatus) => {
        // #4315 (§5.8): a team turning `deleting` opens no connection from then on, so what can only be
        // done as its connections is done first, in this worker, before the directory's write, and only
        // for a delete the directory will admit.
        if (status === 'deleting' && (await this.deletingAdmitted(tenantId))) await this.beforeConnectionsEnd({ tenantId });
        // The DO fills the row's `before` with the status it read in the write's unit.
        await this.directory('setTenantStatus', tenantId, status,
          this.adminEntry(actor, 'setTenantStatus', { tenantId }, null, { status }));
        // #1713: every hosted scope under the tenant holds or resumes its work by this.
        await this.deliverLifecycles(actor, { tenantId });
      },
      setTenantName: async (actor, tenantId, name: string) => {
        // A rename to the current name writes nothing and is not audited; the DO fills `before`.
        await this.directory('setTenantName', tenantId, name,
          this.adminEntry(actor, 'setTenantName', { tenantId }, null, { name }));
      },
      setServingHold: async (actor, tenantId, until: string | null) => {
        // D-88: the DO decides the payer, writes the hold onto every tenant it pays for, and fills
        // the row's subject (the payer) and `before`. Unknown tenant: not_found.
        const held = await this.directory('setServingHold', tenantId, until,
          this.adminEntry(actor, 'setServingHold', { tenantId }, null, { until }));
        // #4280: the scopes of a CP-less app hold their background work while the team is held, as they
        // hold the pause: each changed tenant's scopes are delivered the hold now, and the heal sweep
        // delivers any this misses, since the write moved the tenant's revision. Never throws.
        for (const changed of held.changed ?? []) await this.deliverLifecycles(actor, { tenantId: changed as TenantId });
        return { payer: held.payer as TenantId, tenants: held.tenants.map((t) => t as TenantId) };
      },
      servingHoldOf: async (_actor, tenantId) => this.cp.servingHoldOf(tenantId),
      claimServingCheck: async (_actor, tenantId, at: string, notBefore: string) => {
        const claim = await this.cp.claimServingCheck(tenantId, at, notBefore);
        return claim && { ...claim, payer: claim.payer as TenantId };
      },
      servingPayersDue: async (_actor, tenantIds: readonly TenantId[], notBefore: string) =>
        (await this.cp.servingPayersDue(tenantIds, notBefore)).map((t) => t as TenantId),
      recordServingNotice: async (_actor, payer, notice: string) => this.cp.recordServingNotice(payer, notice),
      setBackgroundPause: async (actor, tenantId, until: string | null) => {
        // D-88: as setServingHold, on the pause's column.
        const paused = await this.directory('setBackgroundPause', tenantId, until,
          this.adminEntry(actor, 'setBackgroundPause', { tenantId }, null, { until }));
        // The scopes of a CP-less app hold the pause in their own storage, as they hold the lifecycle
        // (#1713): each changed tenant's scopes are delivered it now, and the heal sweep delivers any
        // this misses, since the write moved the tenant's revision. Never throws, as a transition's push.
        for (const changed of paused.changed ?? paused.tenants) await this.deliverLifecycles(actor, { tenantId: changed as TenantId });
        return { payer: paused.payer as TenantId, tenants: paused.tenants.map((t) => t as TenantId) };
      },
      backgroundPauseOf: async (_actor, tenantId) => this.cp.backgroundPauseOf(tenantId),
      backgroundHoldOf: async (_actor, tenantId) => this.cp.backgroundHoldOf(tenantId),
      tenantStatusOf: async (_actor, tenantId) => {
        const status = await this.cp.tenantStatusOf(tenantId);
        return status === null ? null : tenantStatus.parse(status);
      },
      reapTenant: async (actor, tenantId, opts) => {
        // Directory-side terminal reap (§4.8). The caller reaped every scope's storage
        // first (archive-if-needed → reapScope in the vertical deployment); the DO clears
        // the tenant's PII/config rows and flips the row to a `reaped` tombstone, keeping
        // the row + admin log. Only a `deleting` tenant may be reaped (checked in the DO).
        await this.directory('reapTenant', tenantId,
          this.adminEntry(actor, 'reapTenant', { tenantId }, null, { status: 'reaped' }), opts?.deletingBy);
      },
      listTenants: async (actor, filter): Promise<Tenant[]> => {
        const tenants = (await this.cp.listTenants(filter)).map((t) => tenantSchema.parse(t));
        // Enumerating every tenant on the platform is the read this log exists for; a manager's
        // list (D-80) is recorded against the manager.
        await this.recordAccess(actor, 'listTenants', { tenantId: filter?.provisionedByTenant ?? null }, filter ?? null, tenants.length);
        return tenants;
      },
      getTenant: async (actor, tenantId): Promise<Tenant | undefined> => {
        const t = await this.cp.getTenant(tenantId);
        await this.recordAccess(actor, 'getTenant', { tenantId }, null, t ? 1 : 0);
        return t ? tenantSchema.parse(t) : undefined;
      },
      listScopes: async (actor, filter?: ScopeFilter): Promise<Scope[]> => {
        const rows = await scopeRows(filter);
        await this.recordAccess(actor, 'listScopes', { tenantId: filter?.tenantId ?? null }, filter, rows.length);
        return rows.map(mapScope);
      },
      listFleetScopes: async (actor, filter: FleetScopeFilter): Promise<FleetScopePage | null> => {
        const status = filter.status ? (Array.isArray(filter.status) ? filter.status : [filter.status]) : undefined;
        const page = await this.cp.listFleetScopes({
          limit: filter.limit,
          ...(status ? { status } : {}),
          ...(filter.cursor ? { cursor: filter.cursor } : {}),
          ...(filter.order ? { order: filter.order } : {}),
        });
        if (!page) return null;
        await this.recordAccess(actor, 'listFleetScopes', { tenantId: null }, filter, page.rows.length);
        return { entries: page.rows.map(mapScope), nextCursor: page.nextCursor, asOf: page.asOf, consistency: 'eventual', apps: page.apps };
      },
      listScopesReadable: async (actor, filter?: ScopeFilter): Promise<ScopeListing> => {
        const rows = await scopeRows(filter);
        await this.recordAccess(actor, 'listScopesReadable', { tenantId: filter?.tenantId ?? null }, filter, rows.length);
        return readableScopes(rows, mapScope);
      },
      getScopeRecord: async (actor, tenantId, scopeId): Promise<Scope | undefined> => {
        const row = await this.cp.getScopeRecord(tenantId, scopeId);
        await this.recordAccess(actor, 'getScopeRecord', { tenantId, scopeId }, null, row ? 1 : 0);
        return row ? mapScope(row) : undefined;
      },
      listTenantStores: async (
        actor,
        filter?: { tenantId?: TenantId; vertical?: string },
      ): Promise<TenantStoreRecord[]> => {
        const rows = await this.cp.listTenantStores({
          tenantId: filter?.tenantId,
          vertical: filter?.vertical,
        });
        await this.recordAccess(
          actor,
          'listTenantStores',
          { tenantId: filter?.tenantId ?? null },
          filter ?? null,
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
        const rows = await this.cp.listBlobStores({
          tenantId: filter?.tenantId,
          vertical: filter?.vertical,
        });
        await this.recordAccess(
          actor,
          'listBlobStores',
          { tenantId: filter?.tenantId ?? null },
          filter ?? null,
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
      recordStoreDriverRelease: async (actor, input) => {
        const at = new Date().toISOString();
        const { record } = await this.directory('recordStoreDriverReleaseAndAudit', { ...input, actor, at },
          this.adminEntry(actor, 'uploadStoreDriverRelease', { tenantId: null }, null, null));
        return record;
      },
      getStoreDriverRelease: async (actor, driver, sha256) => {
        const record = await this.cp.getStoreDriverRelease(driver, sha256);
        await this.recordAccess(actor, 'getStoreDriverRelease', { tenantId: null }, { driver, sha256 }, record ? 1 : 0);
        return record;
      },
      storeDriverApprovals: async (actor, driver) => {
        const records = await this.cp.storeDriverApprovals(driver);
        await this.recordAccess(actor, 'storeDriverApprovals', { tenantId: null }, { driver }, records.length);
        return records;
      },
      liveStoreDriverApproval: async (actor, driver, sha256) => {
        const record = await this.cp.liveStoreDriverApproval(driver, sha256);
        await this.recordAccess(actor, 'liveStoreDriverApproval', { tenantId: null }, { driver, sha256 }, record ? 1 : 0);
        return record;
      },
      approveStoreDriverRelease: async (actor, input) => this.directory('approveStoreDriverReleaseAndAudit',
        { ...input, actor, at: new Date().toISOString() },
        this.adminEntry(actor, 'approveStoreDriverRelease', { tenantId: null }, null, null)),
      storeDriverRevokeWalk: async (actor, approvalId) => {
        const record = await this.cp.storeDriverRevokeWalk(approvalId);
        await this.recordAccess(actor, 'storeDriverRevokeWalk', { tenantId: null }, { approvalId }, record ? 1 : 0);
        return record;
      },
      recordStoreDriverRevokeWalk: async (actor, input) => this.directory('recordStoreDriverRevokeWalk', { ...input, actor }),
      revokeStoreDriverRelease: async (actor, input) => this.directory('revokeStoreDriverReleaseAndAudit',
        { ...input, actor, at: new Date().toISOString() },
        this.adminEntry(actor, 'revokeStoreDriverRelease', { tenantId: null }, null, null)),
      storeDriverState: async (actor, driver) => {
        const state = await this.cp.storeDriverState(driver);
        await this.recordAccess(actor, 'storeDriverState', { tenantId: null }, { driver }, state.rollouts.length);
        return state;
      },
      storeDriverDeclarations: async (actor, driver) => {
        const declared = await this.directory('storeDriverDeclarations', driver);
        await this.recordAccess(actor, 'storeDriverDeclarations', { tenantId: null }, { driver }, declared.verticals.length);
        return declared;
      },
      storeDriverRolloutPending: async (actor, input) => {
        const page = await this.directory('storeDriverRolloutPending', input);
        await this.recordAccess(actor, 'storeDriverRolloutPending', { tenantId: null }, { driver: input.driver, sha256: input.sha256, action: input.action }, page.verticals.length);
        return page;
      },
      storeDriverRolloutWalked: async (actor, input) => {
        const walked = await this.directory('storeDriverRolloutWalked', input);
        await this.recordAccess(actor, 'storeDriverRolloutWalked', { tenantId: null }, { driver: input.driver, seq: input.seq }, walked.verticals.length);
        return walked;
      },
      holdStoreDriver: async (_actor, input) => this.directory('holdStoreDriver', input),
      releaseStoreDriverHold: async (_actor, input) => {
        await this.cp.releaseStoreDriverHold(input);
      },
      // D-70, option 1: the store-script retention's quiet records, bookkeeping as a hold is; the delete is audited.
      storeScriptQuiet: async (_actor, input) => this.cp.storeScriptQuiet(input),
      noteStoreScriptQuiet: async (_actor, input) => this.cp.noteStoreScriptQuiet(input),
      clearStoreScriptQuiet: async (_actor, input) => {
        await this.cp.clearStoreScriptQuiet(input);
      },
      recordStoreScriptDeleted: async (actor, input) => {
        await this.cp.recordStoreScriptDeleted(input, this.adminEntry(actor, 'deleteStoreScript', { tenantId: null }, null, null));
      },
      beginStoreDriverRollout: async (actor, input) => {
        const row = await this.directory('beginStoreDriverRolloutAndAudit', { ...input, actor, at: new Date().toISOString() },
          this.adminEntry(actor, input.action === 'rollback' ? 'rollBackStoreDriver' : 'rollOutStoreDriver', { tenantId: null }, null, null));
        return row;
      },
      finishStoreDriverRollout: async (actor, input) => {
        const row = await this.directory('finishStoreDriverRolloutAndAudit', { ...input, at: new Date().toISOString() },
          this.adminEntry(actor, 'rollOutStoreDriver', { tenantId: null }, null, null));
        return row;
      },
      storeDriverRebuild: async (actor, driver) => {
        const rebuild = await this.cp.storeDriverRebuild(driver);
        await this.recordAccess(actor, 'storeDriverRebuild', { tenantId: null }, { driver }, rebuild ? 1 : 0);
        return rebuild;
      },
      claimStoreDriverRebuild: async (_actor, input) => this.directory('claimStoreDriverRebuild', { ...input, at: new Date().toISOString() }),
      advanceStoreDriverRebuild: async (_actor, input) => this.directory('advanceStoreDriverRebuild', { ...input, at: new Date().toISOString() }),
      recordStoreDriverRebuildRun: async (actor, entry) => {
        await this.recordAdmin(actor, 'rebuildStoreDriver', { tenantId: null }, null, entry);
      },
      recordWireWalk: async (actor, entry) => {
        // K-70: the row and the down channel's own record, in one unit of the directory.
        await this.cp.recordWireWalk(this.adminEntry(actor, 'walkWireAuth', { tenantId: null }, null, entry));
      },
      wireDownChannel: async (actor) => {
        const record = await this.cp.wireDownChannel();
        await this.recordAccess(actor, 'wireDownChannel', { tenantId: null }, null, record ? 1 : 0);
        return record;
      },
      recordOutsideConnectorRelease: async (actor, entry) => {
        await this.recordAdmin(actor, OUTSIDE_CONNECTOR_RELEASE_ACTIONS[entry.action], { tenantId: null }, null, entry);
      },
      outsideConnectorReleases: async (actor, filter) => {
        const records = await this.cp.outsideConnectorReleases(filter);
        await this.recordAccess(actor, 'outsideConnectorReleases', { tenantId: null }, filter, records.length);
        return records;
      },
      revokeOutsideConnectorReleaseUnlessSelected: async (actor, entry) => {
        const holders = await this.directory('revokeOutsideReleaseUnlessSelected', entry.provider, entry.digest, OUTSIDE_RELEASE_HOLDERS_MAX,
          this.adminEntry(actor, OUTSIDE_CONNECTOR_RELEASE_ACTIONS.revoke, { tenantId: null }, null, entry));
        return { connections: holders.connections.map((id) => connectionId.parse(id)), deliveries: holders.deliveries };
      },
      beginOutsideConnectorStart: async (ask) => this.cp.beginOutsideConnectorStart(ask),
      endOutsideConnectorStart: async (startId) => this.cp.endOutsideConnectorStart(startId),
      settleOutsideConnectorDelivery: async (key) => this.cp.settleOutsideConnectorDelivery(key),
      outsideConnectorStartsPending: async (provider, digest) => this.cp.outsideConnectorStartsPending(provider, digest),
      selectOutsideConnectorRelease: async (actor, selection) => {
        const row = await this.cp.readConnection(selection.connectionId);
        if (!row) throw new Error(`connection not found: ${selection.connectionId}`);
        return this.directory('selectConnectorReleaseAndAudit', selection.connectionId, selection.from, selection.to,
          this.adminEntry(actor, 'selectOutsideConnectorRelease', { tenantId: row.tenant_id as TenantId, vertical: row.vertical },
            { digest: selection.from },
            { id: selection.connectionId, provider: row.provider, digest: selection.to, approvalId: selection.approvalId }));
      },
      listScopeTables: async (actor, tenantId, scopeId): Promise<ScopeTable[]> => {
        // K-3 cross-check on the shared directory BEFORE reaching the scope DO: a pair
        // that does not resolve is unreachable, never another tenant's database.
        await this.scopeRecordForRead(tenantId, scopeId);
        const tables = await this.scopeStub(scopeId).introspectTables();
        await this.recordAccess(actor, 'listScopeTables', { tenantId, scopeId }, null, tables.length);
        return tables;
      },
      readExportedEvents: async (actor, tenantId, scopeId, raw): Promise<ExportedBatch> => {
        // #1705: the producer half. The DO decides what leaves, from its own registered
        // exports. This side gates the pair (K-3), parses both directions, and writes the
        // access row, because a platform read of domain data leaving a scope is one.
        const input = exportReadInput.parse(raw);
        // The read's own K-3 and reap gate, then the same refusal the door gives: on the
        // shared control plane this scope's outbox lives in its vertical's deployment, and
        // the placeholder here would report a hosted producer as having nothing to export.
        // Not `peerScopeGate`: a read must not migrate, and the phase makes this call once
        // per edge per pass, where an extra round trip is a fleet-wide cost.
        this.assertServedHere(await this.scopeRecordForRead(tenantId, scopeId), scopeId, 'readExportedEvents');
        const batch = await this.readExportsThroughDoor(input, tenantId, scopeId);
        await this.recordAccess(
          actor,
          'readExportedEvents',
          { tenantId, scopeId },
          { consumer: input.consumer, after: input.after, limit: input.limit },
          batch.events.length,
        );
        return batch;
      },
      importState: async (actor, tenantId, scopeId): Promise<ImportState> => {
        // Answered with no call at all when this deployment imports nothing: not the directory,
        // not the DO. "Imports nothing" is a fact about this code, and it names no scope, so it
        // tells a caller nothing about a (tenant, scope) pair it may not address.
        if (this.crossVertical.consumes().length === 0) return { consumes: [], cursors: [] };
        // Then the read's own gate, and the same refusal: a hosted scope's watermark lives in
        // its vertical's deployment, and the placeholder here would answer "never read
        // anything", which a pass would act on by re-delivering that edge from the start.
        this.assertServedHere(await this.scopeRecordForRead(tenantId, scopeId), scopeId, 'importState');
        const state = importState.parse(await this.scopeStub(scopeId).importStateRead());
        await this.recordAccess(actor, 'importState', { tenantId, scopeId }, null, state.cursors.length);
        return state;
      },
      moveImportCursor: async (actor, tenantId, scopeId, raw): Promise<ImportCursorMoved> =>
        this.moveImportCursorAt(actor, tenantId, scopeId, raw),
      readUndrainedEvents: async (actor, tenantId, scopeId, limit, options): Promise<UndrainedEvents> => {
        const record = await this.scopeRecordForRead(tenantId, scopeId);
        const bounded = Math.min(assertRowLimit('limit', limit ?? 200), 1000);
        const offset = undrainedOffsetOf(options?.offset);
        const from = offset > 0 ? { offset } : {};
        // #1334: on the shared control plane the scope's outbox is in its vertical's
        // deployment, and this host's own namespace is the module-less placeholder —
        // reading it would construct an empty DO and answer "nothing to ship". The
        // delegation is the reach; the access row below is written either way, so
        // the branch is invisible to an auditor (K-24).
        const events =
          this.eventDrainDelegation && record.vertical
            ? await this.eventDrainDelegation.readUndrained({
                tenantId,
                scopeId,
                vertical: record.vertical,
                limit: bounded,
                ...from,
              })
            : undrainedEventsOf(await this.scopeStub(scopeId).undrainedEventsRead(bounded, offset));
        await this.recordAccess(actor, 'readUndrainedEvents', { tenantId, scopeId }, { limit, ...from }, events.length);
        return events;
      },
      markEventsDrained: async (actor, tenantId, scopeId, eventIds): Promise<number> => {
        // The same refusal the reads carry: a reaped scope's storage is gone, and
        // addressing its DO would construct an empty one to stamp nothing in.
        const record = await this.scopeRecordForRead(tenantId, scopeId);
        if (eventIds.length === 0) return 0;
        const drainedAt = new Date().toISOString();
        // Delegated on the same rule as the read above: the stamp has to land where
        // the rows are, or the next tick reads and ships the same batch again.
        const drained =
          this.eventDrainDelegation && record.vertical
            ? await this.eventDrainDelegation.markDrained({
                tenantId,
                scopeId,
                vertical: record.vertical,
                eventIds,
                drainedAt,
              })
            : await this.scopeStub(scopeId).markEventsDrained(eventIds, drainedAt);
        // K-24's rule, one tier down (#1334): declaring domain payloads shipped is an
        // EGRESS, and the admin log is where "these events left the platform, at this
        // time, on this actor's say-so" is recorded. `drainAccessLog` audits the same
        // act for the smaller class of data; this one carries the larger. Only a
        // NONZERO change is recorded, so a retried pass that re-marks a batch it
        // already shipped writes no row claiming an egress that never happened.
        if (drained > 0) {
          await this.recordAdmin(
            actor,
            'drainEvents',
            { tenantId, scopeId },
            null,
            { drained, requested: eventIds.length, drainedAt },
          );
        }
        return drained;
      },
      pruneDrainedEvents: async (actor, tenantId, scopeId, raw): Promise<number | null> => {
        const input = pruneInputOf(raw, new Date().toISOString());
        const record = await this.scopeRecordForRead(tenantId, scopeId);
        // Delegated on the stamp's rule: the rows live in the vertical's deployment.
        const pruned =
          this.eventDrainDelegation && record.vertical
            ? ((await this.eventDrainDelegation.prune?.({
                tenantId,
                scopeId,
                vertical: record.vertical,
                drainedBefore: input.drainedBefore,
                limit: input.limit,
                ...(input.due === undefined ? {} : { due: input.due }),
              })) ?? null)
            : await this.scopeStub(scopeId).pruneDrainedEvents(input.drainedBefore, input.limit, this.executorSubscribers(), input.due);
        // Deleting a tenant's events is a mutation, so it is audited, and only when something went.
        // Written after the delete, with no intent row: a lost answer or a failed write leaves a
        // deletion unrecorded, accepted because the rows are already in the lake and a rerun is a no-op.
        if (pruned !== null && pruned > 0) {
          await this.recordAdmin(actor, 'pruneEvents', { tenantId, scopeId }, null, {
            pruned,
            drainedBefore: input.drainedBefore,
          });
        }
        return pruned;
      },
      redrainEvents: async (actor, tenantId, scopeId, input): Promise<number> => {
        // The same refusal the stamp carries: a reaped scope's storage is gone, and
        // addressing its DO would construct an empty one and report nothing reopened.
        const record = await this.scopeRecordForRead(tenantId, scopeId);
        const { drainedBefore, countOnly } = redrainEventsInput.parse(input);
        // The window rule at the HostAdmin boundary, not only at the control-plane door:
        // this verb is public, so an in-process caller reaches it without that route. Host
        // code, so the real clock is the right one to read (the DO host injects none).
        // Applied to a count too: a future instant is as meaningless to count as it is
        // dangerous to reopen, and one answer from this verb should not be reachable
        // through a door the other is refused at.
        assertRedrainWindow(drainedBefore, new Date().toISOString());
        // A COUNT reopens nothing, so it writes no receipt (#1545). Both rows below exist
        // for a second egress of a tenant's payloads: the intent because a reopen that
        // crashed before its outcome row would otherwise leave no trace, the outcome
        // because something moved. A count moves nothing and egresses nothing, and an
        // admin row saying a redrain was intended on a scope where none was is a false
        // statement about a tenant's data — the opposite of what the log is for.
        //
        // It IS a read, though, and K-24 admits no curated subset: every `HostAdmin` read
        // records actor, method, target and result count in the access log, so "who counted
        // every tenant's outbox" has an answer. The count itself is the result count — the
        // read returns one row, and the number in it is the fact worth having. The row lands
        // on THIS host whichever branch answered, like the drain's read.
        if (countOnly) {
          const redrainable =
            this.eventDrainDelegation && record.vertical
              ? await this.eventDrainDelegation.redrain({
                  tenantId,
                  scopeId,
                  vertical: record.vertical,
                  drainedBefore,
                  countOnly: true,
                })
              : await this.scopeStub(scopeId).redrainCount(drainedBefore);
          await this.recordAccess(
            actor,
            'redrainEvents',
            { tenantId, scopeId },
            { drainedBefore, countOnly: true },
            redrainable,
          );
          return redrainable;
        }
        // Audit FIRST, on `rewindScope`'s rule (K-33), because this has the same shape: the
        // mutation commits in a DO and the row is a separate write afterwards, so a failure
        // between them left a reopen that had happened with no receipt — and the retry could
        // not repair it, because the stamps were already clear and a second call returns 0
        // and writes nothing. The intent row is what cannot be lost that way; the outcome row
        // below still records how much actually moved. A second egress of a tenant's payloads
        // is exactly the thing K-24 must not lose track of.
        await this.recordAdmin(actor, 'redrainEvents', { tenantId, scopeId }, null, {
          intent: 'redrain',
          drainedBefore,
          delegated: Boolean(this.eventDrainDelegation && record.vertical),
        });
        // Delegated on the stamp's rule: the rows live in the vertical's deployment, and
        // clearing stamps in the placeholder namespace would succeed while reopening nothing.
        const redrained =
          this.eventDrainDelegation && record.vertical
            ? await this.eventDrainDelegation.redrain({
                tenantId,
                scopeId,
                vertical: record.vertical,
                drainedBefore,
              })
            : await this.scopeStub(scopeId).redrainEvents(drainedBefore);
        // The outcome beside the intent above — only when something changed, so a re-run over
        // a window already reopened adds no row claiming it moved anything.
        if (redrained > 0) {
          await this.recordAdmin(actor, 'redrainEvents', { tenantId, scopeId }, null, { redrained, drainedBefore });
        }
        return redrained;
      },
      facetEvents: async (actor, tenantId, scopeId, input: EventFacetInput): Promise<EventFacetResult> => {
        await this.scopeRecordForRead(tenantId, scopeId);
        const result = await this.scopeStub(scopeId).facetEvents(input);
        await this.recordAccess(
          actor,
          'facetEvents',
          { tenantId, scopeId },
          delegatedReadParams.facetEvents(input, result),
          result.buckets.length,
        );
        return result;
      },
      entityHistory: async (
        actor,
        tenantId,
        scopeId,
        input: EntityHistoryInput,
      ): Promise<Page<HistoryEntry>> => {
        // K-3 cross-check on the directory BEFORE the scope DO, like every read here.
        await this.scopeRecordForRead(tenantId, scopeId);
        const page = await this.scopeStub(scopeId).entityHistory(input);
        await this.recordAccess(
          actor,
          'entityHistory',
          { tenantId, scopeId },
          { entityType: input.entityType, entityId: input.entityId },
          page.entries.length,
        );
        return page;
      },
      eventCause: async (actor, tenantId, scopeId, input: EventCauseInput): Promise<CauseChain> => {
        // K-3 cross-check on the directory BEFORE the scope DO, like every read here.
        await this.scopeRecordForRead(tenantId, scopeId);
        const result = await this.scopeStub(scopeId).eventCause(input);
        await this.recordAccess(
          actor,
          'eventCause',
          { tenantId, scopeId },
          { eventId: input.eventId },
          result.chain.length,
        );
        return result;
      },
      eventEffects: async (actor, tenantId, scopeId, input: EventEffectsInput): Promise<EffectsTree> => {
        // K-3 cross-check on the directory BEFORE the scope DO, like every read here.
        await this.scopeRecordForRead(tenantId, scopeId);
        const tree = await this.scopeStub(scopeId).eventEffects(input);
        await this.recordAccess(actor, 'eventEffects', { tenantId, scopeId }, { eventId: input.eventId }, tree.count);
        return tree;
      },
      invocationEvents: async (actor, tenantId, scopeId, input: InvocationEventsInput): Promise<InvocationEvents> => {
        // K-3 cross-check on the directory BEFORE the scope DO, like every read here.
        await this.scopeRecordForRead(tenantId, scopeId);
        const read = await this.scopeStub(scopeId).invocationEvents(input);
        await this.recordAccess(
          actor, 'invocationEvents', { tenantId, scopeId }, { invocationId: input.invocationId }, read.events.length,
        );
        return read;
      },
      deadLetters: async (actor, tenantId, scopeId, input: DeadLettersInput): Promise<Page<DeadLetter>> => {
        // K-3 cross-check on the directory BEFORE the scope DO, like every read here.
        await this.scopeRecordForRead(tenantId, scopeId);
        const page = await this.scopeStub(scopeId).deadLetters(input);
        await this.recordAccess(actor, 'deadLetters', { tenantId, scopeId }, null, page.entries.length);
        return page;
      },
      lifecycleFlow: async (actor, tenantId, scopeId, input: LifecycleFlowInput): Promise<LifecycleFlowResult> => {
        await this.scopeRecordForRead(tenantId, scopeId);
        const flow = await this.scopeStub(scopeId).lifecycleFlow(input);
        await this.recordAccess(
          actor,
          'lifecycleFlow',
          { tenantId, scopeId },
          delegatedReadParams.lifecycleFlow(input),
          flow.observation.events,
        );
        return flow;
      },
      operationSeries: async (actor, tenantId, scopeId, input: OperationSeriesInput): Promise<OperationSeriesResult> => {
        await this.scopeRecordForRead(tenantId, scopeId);
        const series = await this.scopeStub(scopeId).operationSeries(input);
        await this.recordAccess(
          actor,
          'operationSeries',
          { tenantId, scopeId },
          delegatedReadParams.operationSeries(input),
          operationSeriesCount(series),
        );
        return series;
      },
      readScopeTable: async (
        actor,
        tenantId,
        scopeId,
        input: ReadScopeTableInput,
      ): Promise<ScopeTablePage> => {
        await this.scopeRecordForRead(tenantId, scopeId);
        // Checked here as well as in the ScopeDO, so the refusal keeps its code across the hop.
        assertRowLimit('limit', input.limit);
        assertRowOffset('offset', input.offset);
        const page = unwrapReply(await this.scopeStub(scopeId).introspectTableReply(input.table, input.limit, input.offset));
        await this.recordAccess(
          actor,
          'readScopeTable',
          { tenantId, scopeId },
          { table: input.table, limit: page.limit, offset: page.offset },
          page.rows.length,
        );
        return page;
      },
      listDenials: async (
        actor,
        tenantId,
        scopeId,
        filter?: DenialFilter,
      ): Promise<PermissionDenial[]> => {
        // K-3 cross-check on the shared directory BEFORE reaching the scope DO, as
        // every read here does: an unresolved pair is unreachable, never another
        // tenant's log.
        await this.scopeRecordForRead(tenantId, scopeId);
        const rows = await this.scopeStub(scopeId).listDenials(filter);
        await this.recordAccess(actor, 'listDenials', { tenantId, scopeId }, filter ?? null, rows.length);
        return rows;
      },
      // #1686: the operator's capability read. K-3 on the directory before the DO, like the
      // denial log. On the shared control plane a scope a vertical's own deployment serves
      // holds its storage THERE, and this namespace holds a placeholder: the control-plane
      // API asks the vertical (`listCapabilitiesLocal`), so this branch is the co-located one.
      listCapabilities: async (
        actor,
        tenantId,
        scopeId,
        filter?: CapabilityFilter,
      ): Promise<CapabilityPage> => {
        // Parsed here too: a typed refusal thrown inside the DO arrives as a bare message.
        const parsed = capabilityFilter.parse(filter ?? {});
        const rec = await this.scopeRecordForRead(tenantId, scopeId);
        this.assertServedHere(rec, scopeId, 'listCapabilities');
        const page = await this.scopeStub(scopeId).listCapabilities(parsed);
        await this.recordAccess(actor, 'listCapabilities', { tenantId, scopeId }, filter ?? null, page.entries.length);
        return page;
      },
      listRefusals: async (
        actor,
        tenantId,
        scopeId,
        filter?: RefusalFilter,
      ): Promise<RefusalRecord[]> => {
        // #1745: the denial log's discipline — K-3 on the directory before the DO is reached.
        await this.scopeRecordForRead(tenantId, scopeId);
        const rows = await this.scopeStub(scopeId).listRefusals(filter);
        await this.recordAccess(actor, 'listRefusals', { tenantId, scopeId }, filter ?? null, rows.length);
        return rows;
      },
      summarizeDenials: async (
        actor,
        tenantId,
        scopeId,
        filter?: DenialFilter,
      ): Promise<DenialSummary> => {
        await this.scopeRecordForRead(tenantId, scopeId);
        const summary = await this.scopeStub(scopeId).summarizeDenials(filter);
        await this.recordAccess(
          actor,
          'summarizeDenials',
          { tenantId, scopeId },
          filter ?? null,
          summary.buckets.length,
        );
        return summary;
      },
      queryScope: async (
        actor,
        tenantId,
        scopeId,
        input: QueryScopeInput,
      ): Promise<ScopeQueryResult> => {
        await this.scopeRecordForRead(tenantId, scopeId);
        const result = unwrapReply(await this.scopeStub(scopeId).introspectQueryReply(input.sql));
        // The statement is the logged argument: the access log is the evidence trail,
        // and for a console read the SQL is the whole story.
        await this.recordAccess(actor, 'queryScope', { tenantId, scopeId }, { sql: input.sql }, result.rows.length);
        return result;
      },
      exportScope: async (actor, tenantId, scopeId): Promise<ScopeDump> => {
        // K-3 cross-check on the shared directory BEFORE reaching the scope DO, exactly
        // as the introspection reads: an unresolved pair is unreachable, never another
        // tenant's database. The DO returns the tables; the coordinator, which knows the
        // scope's identity, stamps the dump.
        await this.scopeRecordForRead(tenantId, scopeId);
        const tables = await this.scopeStub(scopeId).exportDump();
        await this.recordAccess(actor, 'exportScope', { tenantId, scopeId }, null, tables.length);
        const stores = await this.exportScopeStores(tenantId, scopeId);
        return { tenantId, scopeId, capturedAt: new Date().toISOString(), tables, stores };
      },
      exportDirectory: async (actor): Promise<DirectoryDump> => {
        // No K-3 cross-check to make: there is one directory, and it is the thing that
        // WOULD answer such a check. The access-log entry carries no tenant for the same
        // reason (K-23) — this read's subject is every tenant at once.
        const tables = await this.cp.exportDump();
        await this.recordAccess(actor, 'exportDirectory', {}, null, tables.length);
        return { capturedAt: new Date().toISOString(), tables };
      },
      exportDirectoryPage: async (actor, cursor, opts): Promise<DirectoryDumpPage> => {
        const { copiedTables, ...page } = await this.cp.exportDumpPage(cursor, opts);
        // One access-log row per copy, as a whole export writes: its first page takes the copy, so
        // the count is every table the copy holds, and the params say it was paged, and how it carried
        // the tables it can read by reference (#3325).
        if (cursor === null) {
          await this.recordAccess(actor, 'exportDirectory', {}, { paged: true, byReference: opts?.byReference ?? 'off' },
            copiedTables ?? page.tables.length);
        }
        return page;
      },
      restoreDirectoryPaged: async (actor, copy): Promise<void> => {
        // #3494: the copy's pages are staged one RPC each, so no call carries more than a page and
        // this isolate never holds the whole copy; then one directory unit replaces the directory
        // from the stage, as `importDump` does from a dump. The before-state and the audit row are
        // `restoreDirectory`'s, for the same reasons.
        const before = (await this.cp.listTenants({ limit: 1000 })).length;
        const stageId = ulid();
        const names = new Set<string>();
        let seq = 0;
        try {
          for await (const page of copy.pages) {
            for (const chunk of restoreChunksOf(page)) {
              await this.directory('stageRestorePage', stageId, seq++, chunk);
            }
            for (const t of page) names.add(t.name);
          }
          if (seq === 0) throw substratError('validation_failed', `directory copy ${copy.capturedAt} has no pages to restore`);
          await this.directory('commitStagedRestoreAndAudit', stageId,
            this.adminEntry(actor, 'restoreDirectory', { tenantId: null },
              { tenants: before }, { capturedAt: copy.capturedAt, tables: names.size, paged: true, stagedPages: seq }),
            // The consent travels to the commit, which judges it against the directory as it is then.
            { overwrite: copy.overwrite === true });
        } catch (err) {
          // A restore that stopped part-way leaves the directory as it was; its stage goes too.
          await this.directory('discardStagedRestore', stageId).catch(() => undefined);
          throw err;
        }
      },
      restoreDirectory: async (actor, dump: DirectoryDump): Promise<void> => {
        // The before-state is read BEFORE the replace, because after it the old counts
        // are gone — and "restored over 12 tenants" is the fact an operator reviewing
        // this entry needs. The admin entry is written AFTER: the restore replaces the
        // admin log too, so an entry written first would be overwritten by the very act
        // it records, leaving the platform's most consequential write invisible.
        const before = (await this.cp.listTenants({ limit: 1000 })).length;
        await this.directory('importDumpAndAudit', dump.tables,
          this.adminEntry(actor, 'restoreDirectory', { tenantId: null },
            { tenants: before }, { capturedAt: dump.capturedAt, tables: dump.tables.length }));
      },
      activateScope: async (actor, tenantId, scopeId) => {
        // Idempotent on `active`, unaudited because nothing changed. Provisioning is
        // a two-phase creation that the reconciliation sweep re-runs (K-31), so a
        // retry of an already-finished instance must converge rather than throw.
        // Every OTHER state still refuses: reviving a suspended scope through here
        // would route around unsuspend and its audit entry.
        const current = await this.cp.getScopeRecord(tenantId, scopeId);
        if (current?.status === 'active') return;
        await transitionScope(actor, 'activateScope', tenantId, scopeId, ['provisioning'], 'active');
      },
      suspendScope: async (actor, tenantId, scopeId) =>
        transitionScope(actor, 'suspendScope', tenantId, scopeId, ['active'], 'suspended'),
      unsuspendScope: async (actor, tenantId, scopeId) =>
        transitionScope(actor, 'unsuspendScope', tenantId, scopeId, ['suspended'], 'active'),
      archiveScope: async (actor, tenantId, scopeId) => {
        // Also from `provisioning`: a scope whose provisioning never completed (a failed
        // create) must be abandonable, or its slug is stranded forever.
        //
        // #2995: lifecycle follows the link. The scope's children are archived with it, in the same
        // directory unit, each with its own audit row naming the parent; a refused parent archives
        // none. A child already archived stays as it is. Each is then delivered its lifecycle, as a
        // single archive is, so a child's own deployment stops serving it too.
        const from: ScopeStatus[] = ['provisioning', 'active', 'suspended'];
        // #4315 (§5.8): first what the team's connections can only do for the scope and the children archived
        // with it, while they are served, and only for an archive the directory will admit: the refusals of
        // `archiveScopeFamilyOrRefusal` (an unknown scope, one not in `from`) are judged here read-only first.
        const archiving = await this.cp.getScopeRecord(tenantId, scopeId);
        if (archiving && archiving.tenant_id === tenantId && (from as string[]).includes(archiving.status)) {
          const children = await this.cp.childScopeIds(tenantId, scopeId, from);
          await Promise.all([scopeId, ...children].map((s) => this.beforeConnectionsEnd({ tenantId, scopeId: s as ScopeId })));
        }
        const before = await this.cp.archiveScopeFamilyOrRefusal(tenantId, scopeId, from, 'archiveScope');
        if (!before.ok) throw before.code ? substratError(before.code, before.message) : new Error(before.message);
        for (const child of before.children) {
          await this.recordAdmin(
            actor,
            'archiveScope',
            { tenantId, scopeId: child.scopeId as ScopeId, vertical: child.vertical },
            { status: child.status },
            { status: 'archived', withParent: scopeId },
          );
        }
        await this.recordAdmin(actor, 'archiveScope', { tenantId, scopeId, vertical: before.vertical }, { status: before.status }, { status: 'archived' });
        for (const child of before.children) await this.deliverLifecycles(actor, { scopeId: child.scopeId as ScopeId });
        await this.deliverLifecycles(actor, { scopeId });
      },
      unarchiveScope: async (actor, tenantId, scopeId) => {
        // An archived scope is outside `fanOut`'s status filter (#1386), so every
        // tenant-level revoke that landed while it sat archived never reached its local
        // projection — and a bare flip would put that stale projection back on duty:
        // a principal removed from the tenant meanwhile keeps their access on the
        // unarchived scope until the next fan-out or sweep (#1473). So the flip is
        // preceded by a push of the tenant's CURRENT state into this one scope.
        //
        // Push BEFORE the flip, deliberately. A push that throws then leaves the scope
        // archived — where the coordinator already fails closed and the operator simply
        // retries — rather than active behind a projection nobody refreshed. And the
        // order is safe in every state the flip would refuse: on a live scope the push
        // is one idempotent write, and on a reaped scope the DO drops it (the reaped
        // marker survives `deleteAll()`), so nothing is resurrected.
        await this.projectScope(tenantId, scopeId);
        await transitionScope(actor, 'unarchiveScope', tenantId, scopeId, ['archived'], 'active');
        // And push AGAIN after it. The first push is a snapshot, and the directory does
        // not stop for it: a revoke that commits between that snapshot's read and the
        // flip fans out to every scope that is live at that moment — which this one is
        // not yet — so its own fan-out misses this scope and the flip puts the older
        // snapshot on duty. Once flipped, the scope is inside every later fan-out's
        // set, and a read taken now holds everything that committed before it; the
        // two together close the window, the way `fanOut` includes `provisioning`
        // scopes beside their own pull rather than leaving a gap between the two.
        // What remains is the race every pair of concurrent fan-outs has — snapshots
        // can land out of order — and the reconciliation sweep is what repairs that.
        await this.projectScope(tenantId, scopeId);
      },
      reapScope: async (actor, tenantId, scopeId, opts) => {
        // Reap an ARCHIVED scope's DO storage (Cloudflare never GCs a DO) while keeping
        // the directory row as a tombstone (§4.4). Storage BEFORE the status flip, the
        // same ordering deleteSnapshot keeps: a crash between the two leaves an `archived`
        // row over emptied storage and re-running converges, whereas flipping first would
        // strand live bytes under a `reaped` row that reap never revisits. The real wipe
        // for a CP-less scope (bytes in the vertical's own deployment) is done by the
        // caller via vertical.deleteScope before this; destroyStorage here wipes the
        // co-located SCOPE namespace (embedded / self-host / tests) and is a harmless
        // no-op when the bytes lived remotely.
        const rec = await this.cp.getScopeRecord(tenantId, scopeId);
        if (!rec) throw substratError('not_found', `unknown scope ${scopeId} in tenant ${tenantId}`);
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
        // released below instead; the interactive per-scope reap never sets it.
        const bound = opts?.force ? [] : await this.cp.listHostnames({ scopeId, limit: 1 });
        if (bound.length > 0) {
          throw substratError('conflict',
            `scope ${scopeId} still resolves hostname '${bound[0]!.hostname}' — ` +
              `unbind it before reaping (reap wipes storage and cannot be undone)`,
          );
        }
        // #2995: a child does not outlive its parent, and a hosted child's bytes live in its vertical's
        // deployment, which this host does not reach: whoever reaps the parent reaps each child first,
        // through the same sequence (`reapChildrenFirst` in control-plane-api). Refused before anything
        // is wiped; the directory refuses the flip too, in its own unit.
        const unreaped = await this.cp.childScopeIds(tenantId, scopeId, ['provisioning', 'active', 'suspended', 'archived']);
        if (unreaped.length > 0) {
          throw substratError('conflict',
            `scope ${scopeId} holds ${unreaped.length} child scope(s) not reaped (${unreaped.join(', ')}): a child is reaped before its parent`,
          );
        }
        // D-101: a reap ends a scope of its app, so it runs under the app's store hold and restarts the
        // store-script retention's quiet window.
        await withStoreAppHold(this.admin, actor, [rec.vertical], async () => {
          // Past every refusal, and before the flip: nothing visits a reaped scope again.
          if (opts?.force) await releaseScopeHostnames(this.admin, actor, { tenantId, id: scopeId });
          await this.wipeScopeStores(tenantId, scopeId);
          await this.scopeStub(scopeId).destroyStorage();
          // The recoverable copy the caller stored first (#493), named in the audit entry so
          // the trail answers "was there a backup" without correlating two timestamps.
          await transitionScope(actor, 'reapScope', tenantId, scopeId, ['archived'], 'reaped', {
            backupRef: opts?.backupRef ?? null,
          });
        });
      },
      // -- subject erasure (#37) ----------------------------------------------
      sealSubjectPayloads: async (actor, tenantId, scopeId, items) => {
        await this.assertScope(tenantId, scopeId);
        const sealed = await this.subjectKeysFor(tenantId, scopeId).sealMany(items);
        await this.recordAccess(
          actor,
          'sealSubjectPayloads',
          { tenantId, scopeId },
          { subjects: new Set(items.map((i) => i.subjectId)).size },
          sealed.filter((s) => s !== null).length,
        );
        return sealed;
      },
      openSubjectPayloads: async (actor, tenantId, scopeId, items) => {
        await this.assertScope(tenantId, scopeId);
        const opened = await this.subjectKeysFor(tenantId, scopeId).openMany(items);
        await this.recordAccess(
          actor,
          'openSubjectPayloads',
          { tenantId, scopeId },
          { subjects: new Set(items.map((i) => i.subjectId)).size },
          opened.filter((o) => o !== null).length,
        );
        return opened;
      },
      // #3464: read-only; the guard's `open` is the box's own, so nothing here can seed the canary. A
      // CP-less host has no directory to read, and its null control plane throws.
      secretBoxCanaryPreflight: async (actor) => {
        const report: SecretBoxCanaryPreflightReport = isSecretBoxConfigured(this.secretBox)
          ? { mode: this.secretBoxCanaryMode, keyConfigured: true, ...(await secretBoxCanaryPreflight(this.secretBox, this.secretBoxCanaryRecords())) }
          : { mode: this.secretBoxCanaryMode, keyConfigured: false };
        const receipt = secretBoxCanaryReceipt(report);
        await this.recordAccess(actor, 'secretBoxCanaryPreflight', {}, receipt.params, receipt.resultCount);
        return report;
      },
      listShreddedSubjects: async (actor, tenantId, scopeId, cursor) => {
        await this.assertScope(tenantId, scopeId);
        const rows = await this.cp.listShreddedSubjects(scopeId, tenantId, cursor ?? null);
        const subjects = rows.slice(0, 100);
        const nextCursor = rows.length > 100 ? (subjects[99] ?? null) : null;
        await this.recordAccess(actor, 'listShreddedSubjects', { tenantId, scopeId }, null, subjects.length);
        return { subjects, nextCursor };
      },
      readSubject: async (actor, tenantId, scopeId, subjectId, page): Promise<SubjectReadPage> => {
        // A reaped scope is refused before its ScopeDO is addressed: waking one would recreate the
        // spine an irreversible reap destroyed, and read back "nothing held" about a scope that is gone.
        // And one served by a vertical's deployment is refused on the shared control plane: its data
        // lives there, and this host's namespace would answer from a placeholder, incompletely.
        this.assertServedHere(await this.scopeRecordForRead(tenantId, scopeId), scopeId, 'readSubject');
        const read = await this.readSubjectLocal(scopeId, subjectId, page);
        await this.recordAccess(
          actor,
          'readSubject',
          { tenantId, scopeId },
          { subjectId },
          read.events.length + read.records.reduce((n, r) => n + r.rows.length, 0),
        );
        return read;
      },
      recordSubjectRead: async (actor, tenantId, scopeId, subjectId, count) => {
        await this.assertScope(tenantId, scopeId);
        await this.recordAccess(actor, 'readSubject', { tenantId, scopeId }, { subjectId }, count);
      },
      recordSubjectAccess: async (actor, tenantId, scopeId, receipt) => {
        await this.assertScope(tenantId, scopeId);
        await this.recordAdmin(actor, 'subjectAccess', { tenantId, scopeId }, null, subjectAccessReceipt.parse(receipt));
      },
      shredSubject: async (actor, tenantId, scopeId, subjectId, fence): Promise<SubjectShredReceipt> => {
        await this.assertScope(tenantId, scopeId);
        // #1722: a direct shred records the epoch it ran under, as an orchestrated one records the
        // epoch its claim compared, so the backfill can order every erasure. With a fence (#2285) it
        // claims what it read just before the key goes, and records the epoch that claim compared.
        const stamp: ErasureEpochStamp = { erasureEpoch: fence?.epoch ?? await this.cp.scopeErasureEpoch(tenantId, scopeId), path: 'direct' };
        // Redact the live spine FIRST, destroy the key LAST. Both halves are idempotent and
        // a crash between them converges on retry, so the order is decided by which
        // half-done state harms the person: dying after the redaction leaves ciphertext in
        // a backup that no key opens; destroying the key first would leave their PII in the
        // live database while the audit log already claims they were erased.
        // Both spine copies (#1600): the outbox row AND any platform intent this event was
        // routed into. One RPC, so a crash cannot land half of it.
        const redacted = await this.scopeStub(scopeId).redactSubject(subjectId);
        // A refusal answered as data (#2068) — a module's `onSubjectErased` hook threw or reached
        // past its own tables, and the DO rolled the whole redaction back. Rethrown with its code,
        // before the key.
        if (typeof redacted === 'object' && 'failure' in redacted && redacted.failure) {
          throw fromWireFailure(redacted.failure);
        }
        // An OLD ScopeDO answers with a bare number — it redacted the outbox and never
        // looked at the intent journal. Refused here, BEFORE the key is destroyed, and
        // that order is the whole point: the key is the irreversible half, so proceeding
        // would leave the subject's platform-retained copies permanently unreadable, their
        // name still sitting in `_substrat_platform_requests`, and no admin-log row at all
        // (the log is written after this). Refusing leaves an erasure that can simply be
        // re-run once the scope is redeployed. Loud rather than partial, the way this
        // interface's reverse skew is left loud on `recordScheduleRun`.
        if (typeof redacted === 'number') {
          throw substratError(
            'unavailable',
            `scope ${scopeId} runs a ScopeDO from before #1600, whose redaction does not reach ` +
              `_substrat_platform_requests — erasing now would destroy the subject key while ` +
              `leaving their payloads in the intent journal. Redeploy the app and re-run.`,
          );
        }
        // A DO from after #1600 and before #1632: it redacted the outbox and the intent
        // journal and never looked at the job-run tables. Refused BEFORE the key, for the
        // reason above — its reply read as `jobRuns: 0` would receipt an erasure that left
        // the person in a step's memo.
        if (!('jobRuns' in redacted) || typeof redacted.jobRuns !== 'number') {
          throw substratError(
            'unavailable',
            `scope ${scopeId} runs a ScopeDO from before #1632, whose redaction does not reach ` +
              `_substrat_job_runs or _substrat_job_steps — erasing now would destroy the subject ` +
              `key while leaving their data in the job-run tables. Redeploy the app and re-run.`,
          );
        }
        // A DO from before the free-text half (#1632): it never looked at the idempotency
        // ledger or a queued sweep record, and cannot name the intents the directory's drain
        // failures quote. Refused before the key, for the reason above.
        if (
          !('idempotencyResults' in redacted) ||
          typeof redacted.idempotencyResults !== 'number' ||
          !Array.isArray(redacted.intentIds)
        ) {
          throw substratError(
            'unavailable',
            `scope ${scopeId} runs a ScopeDO whose redaction does not reach _substrat_idempotency ` +
              `or a queued sweep-runs intent — erasing now would destroy the subject key while ` +
              `leaving their data in those rows. Redeploy the app and re-run.`,
          );
        }
        // A DO from before the module half (#2068): it redacted the spine and never ran a
        // module's declared erasure or its `onSubjectErased` hook. Refused before the key, for
        // the reason above — its reply read as "no module rows" would receipt an erasure that
        // left the person in the vertical's own tables, with the key already gone.
        if (!('vertical' in redacted) || !isModuleErasureCounts(redacted.vertical)) {
          throw substratError(
            'unavailable',
            `scope ${scopeId} runs a ScopeDO from before #2068, whose redaction does not reach a module's ` +
              `own tables — erasing now would destroy the subject key while leaving their data in the ` +
              `app's rows. Redeploy the app and re-run.`,
          );
        }
        const {
          events: eventsRedacted,
          intents: intentsRedacted,
          jobRuns: jobRunsRedacted,
          idempotencyResults,
          intentIds,
          vertical,
        } = redacted;
        // The directory's failure text (#1632) — a drain failure quoting one of those intents,
        // an issue's exemplar, a sweep record's error. Still before the key.
        await this.cp.redactSubjectText({ tenantId, scopeId, subjectId, intentIds });
        // Scope stores after the scope-side redaction and before the key (#2068).
        const storeErasures = await this.eraseScopeStores(tenantId, scopeId, subjectId);
        if (fence) await this.claimSubjectErasure(tenantId, scopeId, fence);
        const at = new Date().toISOString();
        const { existed } = await this.subjectKeysFor(tenantId, scopeId).destroy(subjectId, at);
        const receipt = subjectShredReceipt.parse({
          subjectId,
          eventsRedacted,
          intentsRedacted,
          jobRunsRedacted,
          ...vertical,
          storeErasures,
          keyDestroyed: existed,
          tombstoned: true,
        });
        // BOTH logs, deliberately: the admin log because this is a mutation, the access log
        // because it destroys evidence. An erasure is the one action where "who asked for
        // this to disappear" is itself part of the record.
        await this.recordAdmin(actor, 'shredSubject', { tenantId, scopeId }, stamp, receipt);
        // BOTH counts: the access log's number is "how much evidence this destroyed", and
        // an intent payload is a whole event's worth of it.
        await this.recordAccess(
          actor,
          'shredSubject',
          { tenantId, scopeId },
          { subjectId },
          eventsRedacted + intentsRedacted + jobRunsRedacted + idempotencyResults + moduleRowsErased(vertical),
        );
        return receipt;
      },
      scopeErasureEpoch: async (_actor, tenantId, scopeId) => this.cp.scopeErasureEpoch(tenantId, scopeId),
      recordDependentErasures: async (actor, tenantId, subjectId, outcomes) => {
        if (outcomes.length === 0) return;
        await this.cp.recordDependentErasures(tenantId, subjectId, outcomes,
          this.adminEntry(actor, 'eraseAtDependents', { tenantId }, null, { subjectId, dependents: outcomes }));
      },
      dueDependentErasures: async (actor, now, limit) => {
        const owed = await this.cp.dueDependentErasures(now, limit);
        await this.recordAccess(actor, 'dueDependentErasures', { tenantId: null }, { now, limit }, owed.length);
        return owed;
      },
      holdDependentErasures: async (_actor, tenantId, subjectId, dependents) => {
        if (dependents.length > 0) await this.cp.holdDependentErasures(tenantId, subjectId, dependents);
      },
      finalizeSubjectShred: async (actor, tenantId, scopeId, subjectId, redactions, expected, storeErasures = []): Promise<SubjectShredReceipt> => {
        await this.assertScope(tenantId, scopeId);
        if (redactions.length === 0) throw substratError('conflict', 'subject erasure has no confirmed scope redaction');
        await this.claimSubjectErasure(tenantId, scopeId, expected);
        const intentIds = [...new Set(redactions.flatMap((r) => r.intentIds))];
        await this.cp.redactSubjectText({ tenantId, scopeId, subjectId, intentIds });
        const { existed } = await this.subjectKeysFor(tenantId, scopeId).destroy(subjectId, new Date().toISOString());
        const receipt = subjectShredReceipt.parse({
          subjectId,
          eventsRedacted: redactions.reduce((n, r) => n + r.events, 0),
          intentsRedacted: redactions.reduce((n, r) => n + r.intents, 0),
          jobRunsRedacted: redactions.reduce((n, r) => n + r.jobRuns, 0),
          verticalRows: redactions.flatMap((r) => r.vertical.verticalRows),
          hookRows: redactions.flatMap((r) => r.vertical.hookRows),
          unreachedEntities: redactions.flatMap((r) => r.vertical.unreachedEntities),
          storeErasures,
          keyDestroyed: existed,
          tombstoned: true,
        });
        // The epoch the claim compared (#1722): the backfill orders itself against this erasure by it.
        await this.recordAdmin(actor, 'shredSubject', { tenantId, scopeId },
          { erasureEpoch: expected.epoch, path: 'orchestrated' } satisfies ErasureEpochStamp, receipt);
        await this.recordAccess(actor, 'shredSubject', { tenantId, scopeId }, { subjectId },
          redactions.reduce((n, r) => n + r.events + r.intents + r.jobRuns + r.idempotencyResults + moduleRowsErased(r.vertical), 0));
        return receipt;
      },

      // -- impersonation (K-42, #868) ----------------------------------------

      beginImpersonation: async (
        actor: PlatformActorId,
        input: BeginImpersonationInput,
      ): Promise<ImpersonationSession> => {
        // Fail closed on the scope before minting anything: a session naming a
        // scope that is not there is a credential for nothing, and issuing one
        // anyway leaves the admin log recording an access that could not happen.
        await this.assertScope(input.tenantId, input.scopeId);
        const session = newImpersonationSession(
          ulid(),
          actor,
          input,
          new Date().toISOString() as Instant,
        );
        await this.directory('writeImpersonationAndAudit', impersonationRowValues(session),
          this.adminEntry(actor, 'beginImpersonation', { tenantId: session.tenantId, scopeId: session.scopeId }, null, session));
        // BEFORE the session is usable, so the log entry precedes every row it
        // will ever touch. The reason rides in `after`: it is what a review reads
        // first, and a log saying a session opened but not why is half a record.
        return session;
      },

      endImpersonation: async (
        actor: PlatformActorId,
        id: ImpersonationSessionId,
        of?: { tenantId: TenantId },
      ): Promise<ImpersonationSession> => {
        // K-68: named, the read goes where that tenant's sessions are kept; unnamed, the directory looks it up.
        const row = await this.cp.readImpersonation(String(id), of?.tenantId);
        if (!row) throw new ImpersonationRefused(`unknown impersonation session: ${id}`);
        const before = mapImpersonationRow(row);
        // Idempotent: "stop that session" must not fail because somebody else
        // already stopped it.
        if (before.endedAt !== null) return before;
        const endedAt = new Date().toISOString();
        await this.directory('endImpersonationAndAudit', String(id), endedAt,
          this.adminEntry(actor, 'endImpersonation', { tenantId: before.tenantId, scopeId: before.scopeId },
            before, { ...before, endedAt }));
        const after = mapImpersonationRow((await this.cp.readImpersonation(String(id), before.tenantId))!);
        return after;
      },

      listImpersonations: async (
        actor: PlatformActorId,
        filter?: ImpersonationFilter,
      ): Promise<ImpersonationSession[]> => {
        const rows = await this.cp.listImpersonations(filter ?? {}, new Date().toISOString());
        const sessions = rows.map(mapImpersonationRow);
        // A staff READ, logged like every other one (K-24) — `result_count`
        // included, which is what separates "checked one session" from
        // "enumerated every support session on the platform".
        await this.recordAccess(
          actor,
          'listImpersonations',
          { tenantId: (filter?.tenantId ?? null) as TenantId | null },
          filter ?? null,
          sessions.length,
        );
        return sessions;
      },
      grantEntitlement: async (actor, tenantId, entitlementKey, plan?) => {
        const input = entitlementGrantInput.parse(plan ?? {});
        // #2526: the held grant (the row's `before`, and the no-op judgement), the upsert and the
        // row are one ControlPlaneDO unit, which fills `before` and `after`.
        const result = await this.directory('grantEntitlement', tenantId, entitlementKey, input, actor,
          this.adminEntry(actor, 'grantEntitlement', { tenantId }, null, null));
        if (!result.changed) return; // idempotent — an unchanged grant is not audited
        // #304: an entitlement change is a tenant-level write, so it fans out into the
        // tenant's projected scopes — the invalidation half of the OQ5 answer. A no-op
        // unless scope-local projection is on; the reconcile sweep repairs any drop. It runs
        // after the grant and its row have committed.
        await this.fanOut(tenantId);
      },
      revokeEntitlement: async (actor, tenantId, entitlementKey) => {
        // #2526: the delete and its row, `before` the grant it removed, are one unit.
        const removed = await this.directory('revokeEntitlement', tenantId, entitlementKey,
          this.adminEntry(actor, 'revokeEntitlement', { tenantId }, null, null));
        if (!removed) return; // nothing held, nothing changed
        // The revoke must reach the projected scopes so a running vertical stops honouring
        // the entitlement — a dropped fan-out here would leave it enforcing a stale grant.
        await this.fanOut(tenantId);
      },
      listEntitlements: async (actor, tenantId): Promise<EntitlementGrant[]> => {
        const rows = await this.cp.listEntitlements(tenantId);
        const grants = rows.map((r) =>
          entitlementGrant.parse({
            entitlementKey: r.entitlement_key,
            expiresAt: r.expires_at,
            quota: r.quota,
            plan: r.plan,
            grantedAt: r.granted_at,
            grantedBy: r.granted_by,
          }),
        );
        await this.recordAccess(actor, 'listEntitlements', { tenantId }, null, grants.length);
        return grants;
      },
      fleetEntitlements: async (actor) => {
        const rows = await this.cp.fleetEntitlements();
        await this.recordAccess(actor, 'fleetEntitlements', {}, null, rows.length);
        return rows.map((r) => ({
          tenantId: r.tenant_id as TenantId,
          ...entitlementGrant.parse({
            entitlementKey: r.entitlement_key,
            expiresAt: r.expires_at,
            quota: r.quota,
            plan: r.plan,
            grantedAt: r.granted_at,
            grantedBy: r.granted_by,
          }),
        }));
      },
      readMeters: async (actor, filter?: { tenantId?: TenantId }): Promise<MeterReading> => {
        const only = filter?.tenantId;
        const rows = await this.cp.meterRows(only);
        const reading = foldMeterReading({
          readAt: instant.parse(new Date().toISOString()),
          tenants: rows.tenants.map((r) => ({
            tenantId: r.tenant_id as TenantId,
            slug: r.slug,
            status: r.status as TenantStatus,
          })),
          scopes: rows.scopes.map((r) => ({
            tenantId: r.tenant_id as TenantId,
            status: r.status as ScopeStatus,
            archivedFromStatus: r.archived_from_status as ScopeStatus | null,
          })),
          entitlements: rows.entitlements.map((r) => ({
            tenantId: r.tenant_id as TenantId,
            entitlementKey: r.entitlement_key,
            plan: r.plan,
            expiresAt: r.expires_at,
          })),
          storage: rows.storage,
          storageAttempts: rows.storageAttempts,
          storeStorage: rows.storeStorage,
          attachmentStorage: rows.attachmentStorage,
        });
        // Tenants covered, not totals: "read one tenant's meter" and "metered the whole
        // fleet" are different acts, and K-24 exists to tell them apart.
        await this.recordAccess(
          actor,
          'readMeters',
          { tenantId: only ?? null },
          filter ?? null,
          reading.perTenant.length,
        );
        return meterReading.parse(reading);
      },
      readTenantStorageGauge: async (actor, tenantId, limit) => {
        const result = await this.cp.readTenantStorageGauge(tenantId, limit);
        await this.recordAccess(actor, 'readTenantStorageGauge', { tenantId }, { limit }, result.gauge.sampled);
        return result;
      },
      registerIdentityPool: async (actor, input: IdentityPool) => {
        const parsed = identityPool.parse(input);
        const created = await this.directory('registerIdentityPoolAndAudit',
          parsed.provider,
          parsed.topology,
          parsed.tenantId,
          new Date().toISOString(),
          this.adminEntry(actor, 'registerIdentityPool', { tenantId: parsed.tenantId }, null, parsed),
        );
        if (!created) return; // identical registration is idempotent, unaudited
        // Null tenant for a central pool: it belongs to no single tenant, which is
        // what made the admin log's tenantId nullable.
      },
      getIdentityPool: async (actor, provider: string) => {
        const r = await this.cp.readPool(provider);
        await this.recordAccess(actor, 'getIdentityPool', {}, { provider }, r ? 1 : 0);
        return r
          ? identityPool.parse({ provider: r.provider, topology: r.topology, tenantId: r.tenant_id })
          : undefined;
      },
      listIdentityTenants: async (actor, provider: string, externalId: string) => {
        const r = await this.cp.readPool(provider);
        if (!r) throw substratError('not_found', `identity pool '${provider}' is not registered`);
        if (r.topology !== 'central') {
          throw substratError('forbidden',
            `identity pool '${provider}' is tenant-bound — enumerating tenants is only ` +
              `meaningful on a central pool, where the same externalId is the same person`,
          );
        }
        const tenants = (await this.cp.identityTenants(provider, externalId)) as TenantId[];
        await this.recordAccess(actor, 'listIdentityTenants', {}, { provider }, tenants.length);
        return tenants;
      },
      listIdentityMemberships: async (
        actor,
        provider: string,
        externalId: string,
      ): Promise<IdentityMembership[]> => {
        // ONE round trip: the pool check, the join and the K-24 row all happen inside
        // the directory's own call. The id and timestamp are minted here, as
        // `recordAccess` mints them, so the log row is shaped exactly like its siblings.
        const { topology, memberships } = await this.cp.identityMemberships(provider, externalId, {
          id: ulid(),
          actor,
          onBehalfOf: this.onBehalfOf,
          at: new Date().toISOString(),
          ...(this.publishLoginTeams ? { publish: true } : {}),
        });
        if (topology === null) throw substratError('not_found', `identity pool '${provider}' is not registered`);
        if (topology !== 'central') {
          throw substratError('forbidden',
            `identity pool '${provider}' is tenant-bound — enumerating tenants is only ` +
              `meaningful on a central pool, where the same externalId is the same person`,
          );
        }
        return memberships.map((m) => identityMembership.parse(m));
      },
      listIdentityLinks: async (actor, tenantId): Promise<IdentityLink[]> => {
        const rows = await this.cp.dumpTenantIdentities(tenantId);
        const links = rows.map((r) =>
          identityLink.parse({
            provider: r.provider,
            externalId: r.external_id,
            principal: r.principal_id,
            tenantId,
            scopeId: r.scope_id ?? undefined,
          }),
        );
        await this.recordAccess(actor, 'listIdentityLinks', { tenantId }, null, links.length);
        return links;
      },
      // -- the integrations hub (#101) ---------------------------------------

      createConnection: async (actor, raw: CreateConnectionInput) => {
        const input = createConnectionInput.parse(raw);
        // Sealed HERE, on the coordinator: the DO never holds a SecretBox and has
        // never seen a plaintext credential.
        const sealed = await this.secretBox.seal(JSON.stringify(input.secret));
        const now = new Date().toISOString();
        await this.directory('insertConnectionAndAudit', {
          id: input.id,
          tenantId: input.tenantId,
          vertical: input.vertical,
          provider: input.provider,
          label: input.label,
          externalAccountRef: input.externalAccountRef ?? null,
          scopes: JSON.stringify(input.scopes),
          expiresAt: input.expiresAt ?? null,
          // The authorizing principal when supplied (a self-serve connect), else the
          // effecting platform actor. See connections.md §3.5.1 / createConnectionInput.
          createdBy: input.createdBy ?? actor,
          createdAt: now,
          keyId: sealed.keyId,
          ciphertext: sealed.ciphertext,
          ownerScopeId: input.ownerScopeId ?? null,
        }, this.adminEntry(actor, 'createConnection', { tenantId: input.tenantId, vertical: input.vertical }, null, {
          id: input.id,
          provider: input.provider,
          label: input.label,
          scopes: input.scopes,
          externalAccountRef: input.externalAccountRef ?? null,
          createdBy: input.createdBy ?? actor,
          ...(input.ownerScopeId ? { ownerScopeId: input.ownerScopeId } : {}),
          ...(input.typedHost ? { typedHost: input.typedHost } : {}),
        }));
        // METADATA ONLY — the admin log is append-only, so a credential written
        // here could never be removed.
      },

      connectionSealingKey: async (id: ConnectionId, of?: ConnectionOfTenant) => this.ensureSealingKey(id, of?.tenantId),

      connectionSealingKeys: async (tenantId: TenantId, vertical: string, scopeId?: ScopeId) => {
        // LIVE connections only. A revoked connection's key is KEPT (its pending
        // ciphertext must still open) but stops being projected, so a scope can no
        // longer seal to a credential that has been withdrawn. Tenant-owned only (#2732): a
        // scope's own connection is not projected into every scope of the vertical.
        const rows = await this.cp.listConnections({ tenantId, vertical, ownerScopeId: null });
        const out: ProjectedConnectionKey[] = [];
        for (const r of rows) out.push(await this.ensureSealingKey(r.id as ConnectionId, tenantId));
        if (!scopeId) return out;
        // #3530 step 6: the scope of an environment given connections of its own seals to its own
        // connection of a provider in place of the tenant's (`sealingKeysForReach`), the oldest per provider.
        const reach = connectionReachSchema.parse(await this.cp.connectionReach(tenantId, scopeId));
        if (reach !== 'own') return out;
        const owned = (await this.cp.listConnections({ tenantId, vertical, ownerScopeId: scopeId })).sort((a, b) =>
          String(a.created_at).localeCompare(String(b.created_at)),
        );
        const seen = new Set<string>();
        const own: ProjectedConnectionKey[] = [];
        for (const r of owned) {
          if (seen.has(r.provider)) continue;
          seen.add(r.provider);
          own.push(await this.ensureSealingKey(r.id as ConnectionId, tenantId));
        }
        return sealingKeysForReach(reach, out, own);
      },

      connectionTenant: async (by: ConnectionNamedBy) => (await this.cp.connectionTenant(by)) as TenantId | null,

      listConnections: async (actor, filter?: ConnectionFilter) => {
        const f = filter ?? {};
        const rows = await this.cp.listConnections(f);
        await this.recordAccess(actor, 'listConnections', {}, f, rows.length);
        return rows.map(toConnection);
      },

      listConnectionGrants: async (actor, tenantId: TenantId) => {
        // #592: live rows only — the gather source for provision/reconcile delivery,
        // and the readable "what may this connection invoke". A revoked connection's
        // grants are tombstoned by the revoke cascade and absent by construction.
        const rows = await this.cp.listConnectionGrants(tenantId);
        await this.recordAccess(actor, 'listConnectionGrants', { tenantId }, null, rows.length);
        return rows.map((r) => {
          const entity = entityOfGrantObject(r.entity);
          return connectionGrantRecord.parse({
            connectionId: r.connection_id,
            tenantId: r.tenant_id,
            vertical: r.vertical,
            permission: r.permission,
            scopeId: r.scope_id,
            ...(entity ? { entity } : {}),
            expiresAt: r.expires_at,
            grantedBy: r.granted_by,
            grantedAt: r.granted_at,
            revokedAt: r.revoked_at,
          });
        });
      },

      updateConnectionSecret: async (
        actor,
        id: ConnectionId,
        secret: ConnectionSecret,
        expiresAt?: string | null,
        opts?: { rotatedBy?: string; typedHost?: { from: string | null; to: string | null } } & Partial<ConnectionOfTenant>,
      ) => {
        const row = await this.cp.readConnection(id, opts?.tenantId);
        if (!row) throw new Error(`connection not found: ${id}`);
        const sealed = await this.secretBox.seal(JSON.stringify(connectionSecret.parse(secret)));
        const now = new Date().toISOString();
        await this.directory('updateConnectionSecretAndAudit',
          id,
          sealed.keyId,
          sealed.ciphertext,
          expiresAt === undefined ? row.expires_at : expiresAt,
          now,
          this.adminEntry(actor, 'updateConnectionSecret', { tenantId: row.tenant_id as TenantId, vertical: row.vertical }, opts?.typedHost ? { typedHost: opts.typedHost.from } : null, {
            id,
            provider: row.provider,
            rotatedAt: now,
            expiresAt: expiresAt === undefined ? row.expires_at : expiresAt,
            ...(opts?.rotatedBy ? { rotatedBy: opts.rotatedBy } : {}),
            ...(opts?.typedHost ? { typedHost: opts.typedHost.to } : {}),
          }),
        );
      },

      revokeConnection: async (actor, id: ConnectionId, of?: ConnectionOfTenant, opts?: { revokedBy?: string }) => {
        const first = await this.cp.readConnection(id, of?.tenantId);
        if (!first) throw new Error(`connection not found: ${id}`);
        // #4315 (§5.8): first what can only be done as the connection, while its credential is stored,
        // in this worker and never inside the directory's unit. A revoked one has nothing left to end.
        if (!first.revoked_at) await this.beforeConnectionsEnd({ tenantId: first.tenant_id as TenantId, connectionId: id });
        const row = (await this.cp.readConnection(id, of?.tenantId)) ?? first;
        const now = new Date().toISOString();
        const changed = await this.directory('revokeConnectionAndAudit', id, now,
          this.adminEntry(actor, 'revokeConnection', { tenantId: row.tenant_id as TenantId, vertical: row.vertical },
            { status: row.status }, { id, provider: row.provider, status: 'revoked', revokedAt: now, ...(opts?.revokedBy ? { revokedBy: opts.revokedBy } : {}) }));
        if (!changed) return; // idempotent, and a no-op is not audited
      },

      // -- a vertical's mailed connect links (connections.md §3.5.4) --------------
      // Parsed here, run in the ControlPlaneDO as the kernel's statements (shared with
      // the pure adapter). Each move writes its audit row in the DO's own unit, from the
      // row minted here (actor, attribution) — so a failed audit write rolls the move back.
      // The DO has no clock of its own on this path — `now` is the coordinator's, the same
      // wall clock every other directory write uses.

      mintConnectLink: async (actor, raw: MintConnectLinkInput) => {
        const input = mintConnectLinkInput.parse(raw);
        return this.cp.insertConnectLink(
          {
            id: ulid(),
            tenantId: input.tenantId,
            scopeId: input.scopeId,
            vertical: input.vertical,
            provider: input.provider,
            createdBy: input.createdBy,
            subjectRef: input.subjectRef ?? null,
            returnUrl: input.returnUrl ?? null,
            createdAt: new Date().toISOString(),
            expiresAt: input.expiresAt,
          },
          this.adminEntry(actor, 'mintConnectLink', { tenantId: input.tenantId }, null, null),
        );
      },

      getConnectLink: async (actor, raw: ConnectLinkKey) => {
        const key = connectLinkKey.parse(raw);
        const link = await this.cp.readConnectLink(key);
        await this.recordAccess(actor, 'getConnectLink', key, { id: key.id }, link ? 1 : 0);
        return link;
      },

      listConnectLinks: async (actor, raw: ConnectLinkFilter) => {
        const filter = connectLinkFilter.parse(raw);
        const links = await this.cp.listConnectLinks(filter, new Date().toISOString());
        await this.recordAccess(actor, 'listConnectLinks', filter, filter, links.length);
        return links;
      },

      revokeConnectLink: async (actor, raw: ConnectLinkKey) => {
        const key = connectLinkKey.parse(raw);
        // Idempotent, and a no-op is not audited (the statement hands back no row for one).
        const audit = this.adminEntry(actor, 'revokeConnectLink', { tenantId: key.tenantId }, null, null);
        return (await this.cp.revokeConnectLink(key, audit))?.link;
      },

      consumeConnectLink: async (actor, raw: ConsumeConnectLinkInput) => {
        const input = consumeConnectLinkInput.parse(raw);
        const audit = this.adminEntry(actor, 'consumeConnectLink', { tenantId: input.tenantId }, null, null);
        return this.cp.consumeConnectLink(input, new Date().toISOString(), audit);
      },

      restoreConnectLink: async (actor, raw: ConnectLinkKey) => {
        const key = connectLinkKey.parse(raw);
        const audit = this.adminEntry(actor, 'restoreConnectLink', { tenantId: key.tenantId }, null, null);
        return (await this.cp.restoreConnectLink(key, new Date().toISOString(), audit)) !== undefined;
      },

      openConnection: async (
        tenantId,
        vertical: string,
        provider: string,
        externalAccountRef?: string,
        ownerScopeId?: ScopeId,
        options?: { recorded?: true },
      ) => {
        const row = await this.cp.readLiveConnection(tenantId, vertical, provider, externalAccountRef, ownerScopeId);
        if (!row) return undefined;
        const secret = connectionSecret.parse(
          JSON.parse(
            await this.secretBox.open({ keyId: row.key_id, ciphertext: row.ciphertext }),
          ),
        );
        // D-93 Q4: read after the credential, so a choice made meanwhile is the one that holds.
        const recorded = ownerScopeId === undefined ? null : await this.cp.recordedConnector(tenantId, ownerScopeId, provider);
        return openedRecorded({
          id: row.id as ConnectionId,
          tenantId: row.tenant_id,
          vertical: row.vertical,
          provider: row.provider,
          secret,
          expiresAt: row.expires_at,
        }, recorded, options);
      },

      recordConnectionUse: async (id: ConnectionId, outcome: ConnectionUseOutcome, of?: ConnectionOfTenant) => {
        const row = await this.cp.recordConnectionUse(
          id,
          outcome.ok ? null : outcome.error,
          new Date().toISOString(),
          of?.tenantId,
        );
        // #1691: the line is settled — now the data point, off the identity the DO read
        // from the row (never the caller's input), fire-and-forget.
        if (row) recordConnectorCall(this.connectorCalls, connectorCallRecord(row, outcome));
      },

      putConnectorState: async (id: ConnectionId, key: string, value: unknown, of?: ConnectionOfTenant) => {
        // JSON on the coordinator; the DO stores an opaque string, the same
        // division that keeps the SecretBox off the DO.
        await this.cp.putConnectorState(id, key, JSON.stringify(value ?? null), new Date().toISOString(), of?.tenantId);
      },

      swapConnectorState: async (id: ConnectionId, key: string, expected: unknown, value: unknown, of?: ConnectionOfTenant) => {
        // The DO compares the stored string; `null` stands for "no row yet".
        const prior = expected === undefined ? null : JSON.stringify(expected);
        return this.cp.swapConnectorState(id, key, prior, JSON.stringify(value ?? null), new Date().toISOString(), of?.tenantId);
      },

      putConnectorStateFenced: async (
        id: ConnectionId,
        fence: { key: string; expected: unknown },
        writes: readonly { key: string; value: unknown }[],
        of?: ConnectionOfTenant,
      ) => {
        // JSON here, the fence compared and the batch written in ONE DO call, as swap compares.
        const expected = fence.expected === undefined ? null : JSON.stringify(fence.expected);
        const encoded = writes.map((w) => ({ key: w.key, value: JSON.stringify(w.value ?? null) }));
        return this.cp.putConnectorStateFenced(id, fence.key, expected, encoded, new Date().toISOString(), of?.tenantId);
      },

      getConnectorState: async (id: ConnectionId, key: string, of?: ConnectionOfTenant) => {
        const raw = await this.cp.getConnectorState(id, key, of?.tenantId);
        return raw === undefined ? undefined : (JSON.parse(raw) as unknown);
      },

      listConnectorState: async (id: ConnectionId, prefix?: string, of?: ConnectionOfTenant) => {
        // The DO stores opaque strings; JSON lives on the coordinator, the same
        // division get/put keep. Prefix filtering happened DO-side.
        const rows = await this.cp.listConnectorState(id, prefix, of?.tenantId);
        return rows.map((r) => ({ key: r.key, value: JSON.parse(r.value) as unknown }));
      },

      linkIdentity: async (actor, input: IdentityLink) => {
        const parsed = identityLink.parse(input);
        const pool = await this.cp.readPool(parsed.provider);
        if (!pool) {
          throw substratError('conflict',
            `identity pool '${parsed.provider}' is not registered — a pool must declare ` +
              `its topology before it may link (central vs tenant-bound decides whether ` +
              `the same externalId in two tenants is one person or two)`,
          );
        }
        if (pool.topology === 'tenant-bound' && pool.tenant_id !== parsed.tenantId) {
          throw substratError('conflict',
            `identity pool '${parsed.provider}' is bound to tenant ${pool.tenant_id} and cannot link into ${parsed.tenantId}`,
          );
        }
        const changed = await this.directory('linkIdentityAndAudit',
          parsed.provider,
          parsed.externalId,
          parsed.principal,
          parsed.tenantId,
          parsed.scopeId ?? null,
          new Date().toISOString(),
          this.adminEntry(actor, 'linkIdentity', { tenantId: parsed.tenantId, scopeId: parsed.scopeId }, null,
            { provider: parsed.provider, externalId: parsed.externalId, principal: parsed.principal }),
        );
        // Idempotent: an identity already bound is a no-op, not audited.
        if (!changed) return;
        // #406: an identity link is a tenant-level write, so it fans out into the tenant's
        // projected scopes exactly as entitlements do (#304) — a no-op unless scope-local
        // projection is on; the reconcile sweep repairs any drop.
        await this.fanOut(parsed.tenantId);
      },
      unlinkIdentity: async (actor, tenantId: TenantId, principal: PrincipalId) => {
        // DELETE by principal (audit is the log), so the caller who removed a member
        // can sever their login without knowing the external subject. Idempotent.
        const changed = await this.directory('unlinkIdentityAndAudit', tenantId, principal,
          this.adminEntry(actor, 'unlinkIdentity', { tenantId, scopeId: null }, { principal }, null));
        if (!changed) return;
        // The unlink must reach the projected scopes so the severed login stops resolving
        // there — this is what makes revocation durable at request time (#406); a dropped
        // fan-out is repaired by the reconcile sweep.
        await this.fanOut(tenantId);
      },
      resolveIdentity: async (
        tenantId,
        provider,
        externalId,
      ): Promise<ResolvedIdentity | undefined> => {
        const row = await this.cp.resolveIdentity(tenantId, provider, externalId);
        if (!row) return undefined;
        return resolvedIdentity.parse({ principal: row.principal, scopeId: row.scopeId });
      },
      /**
       * #1357: the K-24 row for a read this control plane delegated to a vertical.
       *
       * Routed through the SAME `recordAccess` the co-located branch uses rather than
       * writing the table directly — the id, the timestamp and the param truncation are
       * that helper's, so a delegated row and a co-located one are indistinguishable,
       * which is the point of the seam.
       */
      /**
       * K-73 (amends K-24; #3326): the platform's bookkeeping reads, one access-log row per pass.
       * The slot is shared with every view of this host, so a view neither forks it nor shadows it,
       * and with every other host given the same one.
       */
      summarizeAccess: async (actor) => {
        const slot = this.accessSummary;
        const nested = slot.current !== null;
        slot.current = openAccessSummary(slot.current, actor, new Date().toISOString(), ulid());
        if (nested || !slot.keeper) return;
        // Kept before the first read, so a pass that dies at any point has left that it began.
        await slot.keep(Date.now(), true);
        await this.recordUnfinishedSummaries(slot.keeper);
      },
      flushAccessSummary: async (actor) => {
        const s = this.accessSummary.current;
        if (!s || s.actor !== actor) return null;
        s.depth -= 1;
        if (s.depth > 0) return null;
        this.accessSummary.current = null;
        if (s.empty) {
          await this.accessSummary.drop(s.id);
          return null;
        }
        const result = s.result();
        // Straight to the directory, past `recordAccess`: the summary is not folded into itself, and
        // its params carry their own, wider cap.
        await this.cp.recordAccess({
          id: ulid(),
          actor,
          method: ACCESS_SUMMARY_METHOD,
          tenantId: null,
          scopeId: null,
          params: s.params(new Date().toISOString()),
          resultCount: result.resultCount,
          onBehalfOf: null,
          at: new Date().toISOString(),
        });
        // After the row: one that was not written leaves the copy, and the next pass writes it.
        await this.accessSummary.drop(s.id);
        return result;
      },
      recordDelegatedRead: async (actor, record) => {
        const parsed = delegatedReadRecord.parse(record);
        await this.recordAccess(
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
        await this.recordAdmin(actor, 'transferOwner', { tenantId, scopeId }, null, after);
      },
      /** #1150: one phase of a dashboard member change, written around the vertical's own. */
      recordMemberChange: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = memberChangeAudit.parse(entry);
        await this.recordAdmin(actor, 'manageScopeMember', { tenantId, scopeId }, null, after);
      },
      recordConnectionBindingChange: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = connectionBindingAudit.parse(entry);
        await this.recordAdmin(actor, 'bindConnectionScope', { tenantId, scopeId }, null, after);
      },
      recordConnectionShareChange: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = connectionShareAudit.parse(entry);
        await this.recordAdmin(actor, 'shareConnectionScope', { tenantId, scopeId }, null, after);
      },
      recordPeerBindingChange: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = peerBindingAudit.parse(entry);
        await this.recordAdmin(actor, 'setPeerBinding', { tenantId, scopeId }, null, after);
      },
      /** #2064: an audited operation's rows, by the operation-id index, in bounded batches. */
      auditedOperations: async (actor, refs) => {
        const rows = await this.cp.auditedOperations([...refs]);
        await this.recordAccess(actor, 'auditedOperations', {}, { operations: refs.length }, rows.length);
        return rows;
      },
      /** #2064: settle an intent with no outcome — one unit in the directory DO. */
      // `async`, like every other method here: a bare stub call hands the caller workerd's RPC
      // promise, which is callable (for pipelining) where `Promise<boolean>` is not (#2131).
      settleUnrecordedOutcome: async (actor, input) =>
        this.cp.settleUnrecordedOutcome({ actor, intentId: input.intentId, error: input.error }),
      recordProjectClone: async (actor, { tenantId, principal, slug, projectId, operationId, phase }) => {
        await this.recordAdmin(actor, 'issueProjectClone', { tenantId }, null, { principal, slug, projectId, operationId, phase });
      },
      /** #2005: one change to a scope's copy marker, written around the vertical's own change. */
      recordCopyMark: async (actor, entry) => {
        const { tenantId, scopeId, action, ...after } = copyMarkAudit.parse(entry);
        await this.recordAdmin(actor, action === 'mark' ? 'markScopeCopy' : 'clearScopeCopyMark', { tenantId, scopeId }, null, after);
      },
      /** #3365: one staff re-drive, written after the scope's own move. */
      recordDeliveryRedrive: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = deliveryRedriveAudit.parse(entry);
        await this.recordAdmin(actor, 'redriveDelivery', { tenantId, scopeId }, null, after);
      },
      /** #4379: one staff run of the builder studio's sender erasure. Platform-wide, counts only. */
      recordBuilderSenderErasure: async (actor, entry) => {
        await this.recordAdmin(actor, 'eraseBuilderSender', { tenantId: null }, null, builderSenderErasureAudit.parse(entry));
      },
      /** Track B: one staff move on a scope's place, written after the scope's own answer. */
      recordFacetMove: async (actor, entry) => {
        const { tenantId, scopeId, action, ...after } = facetMoveAudit.parse(entry);
        await this.recordAdmin(actor, action === 'request' ? 'requestScopeFacetMove' : action === 'withdraw' ? 'withdrawScopeFacetMove' : 'rollBackScopeFacet', { tenantId, scopeId }, null, after);
      },
      /** #3474: one resend or discard of a broker dead letter, written after the broker's own move. */
      recordBrokerDeadLetter: async (actor, entry) => {
        const { tenantId, scopeId, action, ...after } = brokerDeadLetterAudit.parse(entry);
        await this.recordAdmin(actor, action === 'resend' ? 'resendBrokerDeadLetter' : 'discardBrokerDeadLetter', { tenantId, scopeId }, null, after);
      },
      recordBrokerQueueMove: async (actor, entry) => {
        const { tenantId, scopeId, action, ...after } = brokerQueueMoveAudit.parse(entry);
        await this.recordAdmin(actor, action === 'resume' ? 'resumeBrokerReceiver' : 'sendBrokerMessageNow', { tenantId, scopeId }, null, after);
      },
      /** #2314: one orphan-attachment pass over a scope, written after the vertical's own pass. */
      recordOrphanSweep: async (actor, entry) => {
        const { tenantId, scopeId, ...after } = orphanSweepAudit.parse(entry);
        await this.recordAdmin(actor, 'sweepOrphanAttachments', { tenantId, scopeId }, null, after);
      },
      /** #4379: one page of the studio's backfill of removed projects, written after the studio's answer. */
      recordStudioRemovalKept: async (actor, entry) => {
        const { tenantId, ...after } = studioRemovalKeptAudit.parse(entry);
        await this.recordAdmin(actor, 'keepStudioRemovedProject', { tenantId }, null, after);
      },
      recordStudioRecordBackfill: async (actor, entry) => {
        await this.recordAdmin(actor, 'backfillStudioRemovedProjects', { tenantId: null }, null, studioRecordBackfillAudit.parse(entry));
      },
      accessLog: async (actor, filter?: AccessLogFilter): Promise<AccessLogEntry[]> => {
        const rows = await this.cp.accessLog({
          actor: filter?.actor,
          tenantId: filter?.tenantId,
          method: filter?.method,
          drained: filter?.drained,
          limit: filter?.limit,
          cursor: filter?.cursor,
          order: filter?.order,
        });
        // Reading the access log is itself a read. Recorded before returning, so
        // the row describing this call is not in its own result.
        await this.recordAccess(actor, 'accessLog', { tenantId: filter?.tenantId ?? null }, filter, rows.length);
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
        return this.directory('markAccessLogDrainedAndAudit', upToId, drainedAt,
          this.adminEntry(actor, 'drainAccessLog', { tenantId: null }, null, null));
      },
      pruneAccessLog: async (actor, limit: number): Promise<number> => {
        // Checked here as well as in the directory, so the refusal keeps its code across the hop.
        return this.directory('pruneAccessLogAndAudit', assertRowLimit('limit', limit),
          this.adminEntry(actor, 'pruneAccessLog', { tenantId: null }, null, null));
      },
      // K-70: the directory's outbox to the lake. Reads record their access row here, as every staff
      // read on this host does; the writers' admin rows are written in the directory's transaction.
      setDirectoryLakeCapture: async (actor, datasets, options) =>
        this.directory('setDirectoryLakeCapture', [...datasets],
          this.adminEntry(actor, 'setDirectoryLakeCapture', { tenantId: null }, null, null),
          ...(options ? [options] as const : [])),
      directoryLakeCapture: async (actor) => {
        const state = await this.cp.directoryLakeCapture();
        await this.recordAccess(actor, 'directoryLakeCapture', { tenantId: null }, null, state.length);
        return state;
      },
      directoryOutbox: async (actor, limit, options) => {
        // The option only where asked: a directory still on the code before it ignores it, and the
        // archive then refuses the rows that came without their whole copy (`sealAdminArchive`).
        const rows = options ? await this.cp.directoryOutbox(assertRowLimit('limit', limit), options) : await this.cp.directoryOutbox(assertRowLimit('limit', limit));
        await this.recordAccess(actor, 'directoryOutbox', { tenantId: null }, { limit }, rows.length);
        return rows;
      },
      // K-70: the admin log's whole archive, sealed per owner (`directory-lake-archive.ts`).
      sealAdminArchive: async (actor, items) => {
        const sealed = await createSubjectKeys(this.secretBox, {
          read: (owner) => this.cp.readAdminArchiveKey(owner),
          readMany: async (owners) => new Map((await this.cp.readAdminArchiveKeys(owners)).map(({ owner, ...row }) => [owner, row])),
          insert: (owner, row) => this.cp.insertAdminArchiveKey(owner, row),
          tombstone: () => Promise.reject(new Error('the archive is shredded through shredAdminArchive, never while sealing')),
        }).sealMany(items.map((i) => ({ subjectId: i.owner, plaintext: i.plaintext })));
        await this.recordAccess(actor, 'sealAdminArchive', { tenantId: null }, { subjects: new Set(items.map((i) => i.owner)).size }, items.length);
        return sealed;
      },
      shredAdminArchive: async (actor, owner) => {
        if (!isAdminArchiveOwner(owner)) throw substratError('validation_failed', `not an archive owner: ${owner}`);
        const { existed } = await this.cp.shredAdminArchiveKey(owner, new Date().toISOString(),
          this.adminEntry(actor, 'shredAdminArchive', { tenantId: null }, null, null));
        // Both logs, as a subject's shred: it destroys evidence.
        await this.recordAccess(actor, 'shredAdminArchive', { tenantId: null }, { owner }, existed ? 1 : 0);
        return { existed };
      },
      // K-70: sealed admin rows read back from the lake, opened to be compared before a prune. Never mints.
      // The access row is written whatever the opening does: one that throws part-way (a wrapping key
      // this box does not hold) still leaves a row, counting nothing opened.
      openAdminArchive: async (actor, items) => {
        let opened: (string | null)[] = [];
        try {
          opened = await createSubjectKeys(this.secretBox, {
            read: (owner) => this.cp.readAdminArchiveKey(owner),
            readMany: async (owners) => new Map((await this.cp.readAdminArchiveKeys(owners)).map(({ owner, ...row }) => [owner, row])),
            insert: () => Promise.reject(new Error('opening the admin archive never mints a key')),
            tombstone: () => Promise.reject(new Error('the archive is shredded through shredAdminArchive, never while opening')),
          }).openMany(items.map((i) => ({ subjectId: i.owner, sealed: { keyId: i.keyId, ciphertext: i.ciphertext } })));
          return opened;
        } finally {
          await this.recordAccess(actor, 'openAdminArchive', { tenantId: null }, { subjects: new Set(items.map((i) => i.owner)).size },
            opened.filter((o) => o !== null).length);
        }
      },
      // Rows to keep travel inside the first argument, never beside it. During a deploy this host can
      // reach a directory object still on the code before it: that ignores an extra argument and would
      // delete the refused rows, but refuses a position that is not a number, and then deletes nothing.
      ackDirectoryOutbox: async (actor, upToSeq, ref, keep = []) =>
        this.directory('ackDirectoryOutbox', keep.length > 0 ? { upToSeq, keep } : upToSeq, ref,
          this.adminEntry(actor, 'drainDirectoryOutbox', { tenantId: null }, null, null)),
      directoryLakeBackfill: async (actor, dataset, after, limit, options) => {
        const page = options
          ? await this.cp.directoryLakeBackfill(dataset, after, assertRowLimit('limit', limit), options)
          : await this.cp.directoryLakeBackfill(dataset, after, assertRowLimit('limit', limit));
        await this.recordAccess(actor, 'directoryLakeBackfill', { tenantId: null },
          { dataset, after, limit, ...(options?.archive ? { archive: true } : {}) }, page.rows.length);
        return page;
      },
      directoryLakeCensus: async (actor, dataset, before, after, limit, options) => {
        // The option only where asked: a directory still on the code before it ignores it and hands back
        // no whole rows, which `verifyAdminArchive` counts as unverified, so the prune keeps them.
        const page = options
          ? await this.cp.directoryLakeCensus(dataset, before, after, assertRowLimit('limit', limit), options)
          : await this.cp.directoryLakeCensus(dataset, before, after, assertRowLimit('limit', limit));
        await this.recordAccess(actor, 'directoryLakeCensus', { tenantId: null },
          { dataset, until: before, after, limit, ...(options?.whole ? { whole: true } : {}) }, page.rows.length);
        return page;
      },
      advanceDirectoryLakeBackfill: async (actor, dataset, page) =>
        this.directory('advanceDirectoryLakeBackfill', dataset, page,
          this.adminEntry(actor, 'backfillDirectoryLake', { tenantId: null }, null, null)),
      advanceDirectoryLakeArchiveBackfill: async (actor, page) =>
        this.directory('advanceDirectoryLakeArchiveBackfill', page,
          this.adminEntry(actor, 'backfillAdminArchive', { tenantId: null }, null, null)),
      // The verified rows travel inside the first argument, never beside it: a directory object still on
      // the code before it would ignore an extra argument and prune the admin log by the cut alone, but
      // refuses a data set that is not a name, and then deletes nothing.
      pruneDirectoryLakeWindow: async (actor, dataset, before, limit, options) =>
        this.directory('pruneDirectoryLakeWindow', options?.verified
          ? { dataset, verified: [...options.verified], ...(options.cursor !== undefined ? { cursor: options.cursor } : {}) }
          : dataset,
          before, assertRowLimit('limit', limit),
          this.adminEntry(actor, 'pruneDirectoryLake', { tenantId: null }, null, null)),
      auditLog: async (actor, filter?: AuditLogFilter): Promise<AdminLogEntry[]> => {
        const rows = await this.cp.auditLog({
          tenantId: filter?.tenantId,
          scopeId: filter?.scopeId,
          actor: filter?.actor,
          vertical: filter?.vertical,
          // Normalised to an array here so the DO has one shape to handle.
          action: filter?.action
            ? Array.isArray(filter.action)
              ? filter.action
              : [filter.action]
            : undefined,
          since: filter?.since,
          until: filter?.until,
          limit: filter?.limit,
          cursor: filter?.cursor,
          order: filter?.order,
        });
        // Reading the audit trail is itself audited.
        await this.recordAccess(
          actor,
          'auditLog',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter,
          rows.length,
        );
        return rows.map((r) => adminLogEntry.parse(r));
      },
      recordOpsFailure: async (entry: OpsFailureInput): Promise<void> => {
        // #2540: a pair's staff row is minted first, so the tenant's row lists above it.
        const detail = entry.tenantId && typeof entry.detail === 'string' ? { detail: entry.detail.slice(0, 2000), detail_id: ulid() } : {};
        await this.cp.recordOpsFailure({
          ...detail,
          id: ulid(),
          actor: entry.actor,
          operation: entry.operation,
          stage: entry.stage ?? null,
          tenant_id: entry.tenantId ?? null,
          scope_id: entry.scopeId ?? null,
          vertical: entry.vertical ?? null,
          version: entry.version ?? null,
          status: entry.status ?? null,
          // Bounded here, not trusted from the catch site: one runaway upstream body
          // must not become a runaway directory row (#559).
          message: entry.message.slice(0, 2000),
          reference: entry.reference ?? null,
          origin: entry.origin ?? null,
          code: entry.code ?? null,
          fingerprint: opsFailureFingerprint(entry),
          at: new Date().toISOString(),
        });
      },
      listOpsFailures: async (actor, filter?: OpsFailureFilter): Promise<OpsFailureEntry[]> => {
        const rows = await this.cp.listOpsFailures({
          tenantId: filter?.tenantId,
          scopeId: filter?.scopeId,
          vertical: filter?.vertical,
          version: filter?.version,
          operation: filter?.operation,
          code: filter?.code,
          fingerprint: filter?.fingerprint,
          reference: filter?.reference,
          referenceInText: filter?.referenceInText,
          since: filter?.since,
          until: filter?.until,
          limit: filter?.limit,
          cursor: filter?.cursor,
          order: filter?.order,
        });
        // Rows can name tenants and scopes, so reading them is recorded like the
        // audit trail's own reads (K-24).
        await this.recordAccess(
          actor,
          'listOpsFailures',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter,
          rows.length,
        );
        return rows.map((r) => opsFailureEntry.parse(r));
      },
      recordSweepRun: async (entry: SweepRunInput): Promise<void> => {
        await this.cp.recordSweepRun({
          id: ulid(),
          kind: entry.kind,
          unit: entry.unit,
          outcome: entry.outcome,
          tenant_id: entry.tenantId ?? null,
          scope_id: entry.scopeId ?? null,
          vertical: entry.vertical ?? null,
          version: entry.version ?? null,
          operation: entry.operation ?? null,
          connection_id: entry.connectionId ?? null,
          // Bounded here, not trusted from the sweep (the #559 rule).
          error: entry.error == null ? null : entry.error.slice(0, 2000),
          elapsed_ms: entry.elapsedMs ?? null,
          request_id: entry.requestId ?? null,
          event_type: entry.eventType ?? null,
          observed_at: entry.observedAt ?? null,
          platform_requests: entry.platformRequests == null ? null : JSON.stringify(entry.platformRequests),
          at: entry.at ?? new Date().toISOString(),
        });
      },
      listSweepRuns: async (actor, filter?: SweepRunFilter): Promise<SweepRunEntry[]> => {
        const rows = await this.cp.listSweepRuns({
          kind: filter?.kind,
          unit: filter?.unit,
          outcome: filter?.outcome,
          tenantId: filter?.tenantId,
          scopeId: filter?.scopeId,
          vertical: filter?.vertical,
          connectionId: filter?.connectionId,
          since: filter?.since,
          until: filter?.until,
          limit: filter?.limit,
          cursor: filter?.cursor,
          order: filter?.order,
        });
        // Rows can name tenants and scopes, so reading them is recorded (K-24).
        await this.recordAccess(
          actor,
          'listSweepRuns',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter,
          rows.length,
        );
        return rows.map((r) => sweepRunEntry.parse(r));
      },
      // Checked here as well as in the directory, so the refusal keeps its code across the hop.
      pruneTelemetry: async (_actor, limit: number): Promise<TelemetryPruneReport> =>
        this.cp.pruneTelemetry(assertRowLimit('limit', limit)),
      // #1748: the DO writes each stale resolution's audit row in the same unit, from this one.
      pruneFindings: async (actor, limit: number): Promise<FindingPruneReport> =>
        this.cp.pruneFindings(
          assertRowLimit('limit', limit),
          this.adminEntry(actor, 'resolveStaleFinding', { tenantId: null }, null, null),
        ),
      listIssues: async (actor, filter?: IssueFilter): Promise<IssueEntry[]> => {
        const rows = await this.cp.listIssues({
          status: filter?.status,
          operation: filter?.operation,
          code: filter?.code,
          limit: filter?.limit,
        });
        // Issues aggregate fleet-wide failures; the read is recorded like the rows' own (K-24).
        await this.recordAccess(actor, 'listIssues', {}, filter, rows.length);
        return rows.map((r) => issueEntry.parse(r));
      },
      setIssueStatus: async (actor, fingerprint, status): Promise<IssueEntry | undefined> => {
        const change = await this.directory('setIssueStatusAndAudit', fingerprint, status, new Date().toISOString(),
          this.adminEntry(actor, 'setIssueStatus', { tenantId: null }, null, null));
        if (!change) return undefined;
        const after = issueEntry.parse(change.after);
        // A lifecycle flip is recorded in the same directory unit as the state write.
        return after;
      },
      listFindings: async (actor, filter?: FindingFilter): Promise<FindingEntry[]> => {
        const rows = await this.cp.listFindings({ ...filter });
        await this.recordAccess(actor, 'listFindings', { tenantId: filter?.tenantId ?? null }, filter, rows.length);
        return rows.map((r) => findingEntry.parse(r));
      },
      // #1748: each findings mutation writes its audit row in the DO's own unit, from the row
      // minted here (actor, attribution) — so a failed audit write rolls the mutation back.
      setFindingStatus: async (actor, tenantId, id, status): Promise<FindingEntry | undefined> => {
        const audit = this.adminEntry(actor, 'setFindingStatus', { tenantId }, null, null);
        const change = await this.cp.setFindingStatus(tenantId, id, status, new Date().toISOString(), audit);
        return change ? findingEntry.parse(change.after) : undefined;
      },
      createFindingRule: async (actor, tenantId, input) => {
        const audit = this.adminEntry(actor, 'createFindingRule', { tenantId }, null, null);
        const created = await this.directory('createFindingRule', tenantId, input, actor, new Date().toISOString(), audit);
        return { rule: findingRuleEntry.parse(created.rule), suppressed: created.suppressed.length };
      },
      revokeFindingRule: async (actor, tenantId, ruleId): Promise<FindingRuleEntry | undefined> => {
        const audit = this.adminEntry(actor, 'revokeFindingRule', { tenantId }, null, null);
        const change = await this.cp.revokeFindingRule(tenantId, ruleId, new Date().toISOString(), audit);
        return change ? findingRuleEntry.parse(change.after) : undefined;
      },
      listFindingRules: async (actor, tenantId, filter): Promise<FindingRuleEntry[]> => {
        const rows = await this.cp.listFindingRules(
          tenantId,
          filter?.active ? new Date().toISOString() : undefined,
          filter?.limit,
        );
        await this.recordAccess(actor, 'listFindingRules', { tenantId }, filter, rows.length);
        return rows.map((r) => findingRuleEntry.parse(r));
      },
      // D-92 Q3: each change and each opened read writes its admin row in the DO's own unit, from the
      // row minted here (actor, attribution), so a failed audit write takes the change with it.
      giveSupportGrant: async (actor, tenantId, input) => {
        const parsed = supportGrantInput.parse(input);
        const audit = this.adminEntry(actor, 'giveSupportGrant', { tenantId, vertical: parsed.vertical }, null, null);
        return supportGrantEntry.parse(await this.directory('giveSupportGrant', tenantId, parsed, actor, new Date().toISOString(), audit));
      },
      revokeSupportGrant: async (actor, tenantId, grantId) => {
        const audit = this.adminEntry(actor, 'revokeSupportGrant', { tenantId }, null, null);
        const grant = await this.cp.revokeSupportGrant(tenantId, grantId, actor, new Date().toISOString(), audit);
        return grant ? supportGrantEntry.parse(grant) : undefined;
      },
      listSupportGrants: async (actor, tenantId, filter) => {
        const rows = await this.cp.listSupportGrants(tenantId, filter?.active ? new Date().toISOString() : undefined, filter?.limit);
        await this.recordAccess(actor, 'listSupportGrants', { tenantId }, filter, rows.length);
        return rows.map((r) => supportGrantEntry.parse(r));
      },
      openSupportRead: async (actor, input) => {
        const parsed = supportReadInput.parse(input);
        const audit = this.adminEntry(actor, 'readUnderSupportGrant', { tenantId: parsed.tenantId }, null, null);
        const opening = await this.cp.openSupportRead(parsed, new Date().toISOString(), audit);
        return opening.ok ? { ok: true, grant: supportGrantEntry.parse(opening.grant) } : opening;
      },
      recordScopeStorage: async (_actor, readings: readonly ScopeStorageReadingInput[]) =>
        this.cp.recordScopeStorage(readings),
      listScopeStorage: async (actor, filter?: ScopeStorageFilter) => {
        const rows = (await this.cp.listScopeStorage(filter)).map((r) => scopeStorageSample.parse(r));
        await this.recordAccess(
          actor,
          'listScopeStorage',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter ?? null,
          rows.length,
        );
        return rows;
      },
      listScopeStorageAttempts: async (actor) => {
        const rows = await this.cp.listScopeStorageAttempts();
        await this.recordAccess(actor, 'listScopeStorageAttempts', { tenantId: null }, null, rows.length);
        return rows;
      },
      pruneScopeStorage: async (_actor, limit: number) => this.cp.pruneScopeStorage(assertRowLimit('limit', limit)),
      recordRequestDay: async (_actor, input: RequestDayReadInput) => this.cp.recordRequestDay(input),
      listRequestDays: async (actor, filter?: RequestDayFilter) => {
        const rows = (await this.cp.listRequestDays(filter)).map((r) => requestDay.parse(r));
        await this.recordAccess(
          actor,
          'listRequestDays',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter ?? null,
          rows.length,
        );
        return rows;
      },
      listRequestRollupDays: async (actor, filter?: RequestRollupDayFilter) => {
        const rows = (await this.cp.listRequestRollupDays(filter)).map((r) => requestRollupDay.parse(r));
        await this.recordAccess(actor, 'listRequestRollupDays', { tenantId: null }, filter ?? null, rows.length);
        return rows;
      },
      listTenantRequestMeter: async (actor, tenantId, since, until, limit) => {
        const rows = await this.cp.listTenantRequestMeter(tenantId, since, until, limit);
        await this.recordAccess(actor, 'listTenantRequestMeter', { tenantId }, { since, until, limit }, rows.length);
        return rows;
      },
      listRequestMeterDays: async (actor, since, until) => {
        const rows = await this.cp.listRequestMeterDays(since, until);
        await this.recordAccess(actor, 'listRequestMeterDays', { tenantId: null }, { since, until }, rows.length);
        return rows;
      },
      pruneRequestDays: async (_actor, limit: number, retentionMonths: number | null) =>
        this.cp.pruneRequestDays(assertRowLimit('limit', limit), retentionMonths),
      recordCostDay: async (_actor, input: CostDayReadInput) => this.cp.recordCostDay(input),
      recordCostContainers: async (_actor, input: CostContainersInput) => this.cp.recordCostContainers(input),
      listCostR2Due: async (_actor, window: { since: string; until: string }) => this.cp.listCostR2Due(window),
      recordCostR2: async (_actor, input: CostR2Input) => this.cp.recordCostR2(input),
      listCostDays: async (actor, filter?: CostDayFilter) => {
        const rows = (await this.cp.listCostDays(filter)).map((r) => costDay.parse(r));
        await this.recordAccess(
          actor,
          'listCostDays',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter ?? null,
          rows.length,
        );
        return rows;
      },
      sumCostDays: async (actor, filter: CostDayTotalsFilter) => {
        const sums = await this.cp.sumCostDays(filter);
        await this.recordAccess(actor, 'sumCostDays', { tenantId: filter.tenantId ?? null }, filter, sums.totals.length);
        return sums;
      },
      listCostRollupDays: async (actor, filter?: CostRollupDayFilter) => {
        const rows = (await this.cp.listCostRollupDays(filter)).map((r) => requestRollupDay.parse(r));
        await this.recordAccess(actor, 'listCostRollupDays', { tenantId: null }, filter ?? null, rows.length);
        return rows;
      },
      pruneCostDays: async (_actor, limit: number, retentionMonths: number | null) =>
        this.cp.pruneCostDays(assertRowLimit('limit', limit), retentionMonths),
      listScopeObjectsDue: async (actor, input: { limit: number; retryMs: number }) => {
        const rows = await this.cp.listScopeObjectsDue({ limit: assertRowLimit('limit', input.limit), retryMs: input.retryMs });
        await this.recordAccess(actor, 'listScopeObjectsDue', { tenantId: null }, input, rows.length);
        return rows;
      },
      recordScopeObject: async (_actor, input: ScopeObjectReadInput) => this.cp.recordScopeObject(input),
      recordMeterDay: async (_actor, input: MeterDayTakeInput) => this.cp.recordMeterDay(input),
      listMeterDays: async (actor, filter?: MeterDayFilter) => {
        const rows = (await this.cp.listMeterDays(filter)).map((r) => meterDay.parse(r));
        await this.recordAccess(actor, 'listMeterDays', { tenantId: filter?.tenantId ?? null }, filter ?? null, rows.length);
        return rows;
      },
      listMeterDayTakes: async (actor, filter?: MeterDayTakeFilter) => {
        const rows = (await this.cp.listMeterDayTakes(filter)).map((r) => meterDayTake.parse(r));
        await this.recordAccess(actor, 'listMeterDayTakes', { tenantId: null }, filter ?? null, rows.length);
        return rows;
      },
      pruneMeterDays: async (_actor, limit: number, retentionMonths: number | null) =>
        this.cp.pruneMeterDays(assertRowLimit('limit', limit), retentionMonths),
      recordWokenMeterDay: async (_actor, input: { tenantId: TenantId; at: string }) => this.cp.recordWokenMeterDay(input),
      pruneTenantScopeStorage: async (_actor, input: { tenantId: TenantId; at: string; limit: number }) =>
        this.cp.pruneTenantScopeStorage({ ...input, limit: assertRowLimit('limit', input.limit) }),
      compareMeterDays: async (actor, window: { since: string; until: string }) => {
        const reading = await this.cp.compareMeterDays(window);
        await this.recordAccess(actor, 'compareMeterDays', { tenantId: null }, window, reading.days.length);
        return reading;
      },
      recordStaleScopes: async (_actor, input: StaleScopeTakeInput) => this.cp.recordStaleScopes(input),
      listStaleScopes: async (actor, filter?: StaleScopeFilter) => {
        const rows = (await this.cp.listStaleScopes(filter)).map((r) => staleScope.parse(r));
        await this.recordAccess(actor, 'listStaleScopes', { tenantId: filter?.tenantId ?? null }, filter ?? null, rows.length);
        return rows;
      },
      listStaleScopeTakes: async (actor, filter?: StaleScopeTakeFilter) => {
        const rows = (await this.cp.listStaleScopeTakes(filter)).map((r) => staleScopeTake.parse(r));
        await this.recordAccess(actor, 'listStaleScopeTakes', { tenantId: null }, filter ?? null, rows.length);
        return rows;
      },
      recordModelUsage: async (input: ModelUsageInput): Promise<{ recorded: boolean }> => {
        const l = input.line;
        return this.cp.recordModelUsage({
          id: ulid(),
          request_id: input.requestId,
          tenant_id: l.attribution.tenant,
          scope_id: l.attribution.scope,
          vertical: l.attribution.vertical,
          version: l.attribution.version,
          operation: l.attribution.operation,
          model: l.model,
          provider: l.provider,
          model_id: l.modelId,
          reported: l.reported ? 1 : 0,
          input_tokens: l.inputTokens,
          output_tokens: l.outputTokens,
          cached_input_tokens: l.cachedInputTokens,
          cache_write_tokens: l.cacheWriteTokens,
          list_usd: l.listUsd,
          at: l.at,
          elapsed_ms: l.elapsedMs,
          unit: l.unit ?? null,
          quantity: l.quantity ?? null,
          list_usd_per_1t_units: l.listUsdPer1TUnits ?? null,
        });
      },
      listModelUsage: async (actor, filter?: ModelUsageFilter): Promise<ModelUsageEntry[]> => {
        const rows = await this.cp.listModelUsage({ ...filter });
        await this.recordAccess(
          actor,
          'listModelUsage',
          { tenantId: filter?.tenantId ?? null, scopeId: filter?.scopeId ?? null },
          filter,
          rows.length,
        );
        return rows.map(modelUsageEntryOf);
      },
      listTenantModelUsageMeter: async (actor, filter: TenantModelUsageMeterFilter): Promise<TenantModelUsageMeterRow[]> => {
        const rows = await this.cp.listTenantModelUsageMeter(filter);
        await this.recordAccess(actor, 'listTenantModelUsageMeter', { tenantId: filter.tenantId },
          { since: filter.since, until: filter.until, limit: filter.limit }, rows.length);
        return rows;
      },
      recordBuildUsage: async (input: BuildUsageInput): Promise<{ recorded: boolean }> => this.cp.recordBuildUsage(input),
      listTenantBuildUsage: async (actor, filter: TenantBuildUsageFilter): Promise<TenantBuildUsageRow[]> => {
        const rows = await this.cp.listTenantBuildUsage(filter);
        await this.recordAccess(actor, 'listTenantBuildUsage', { tenantId: filter.tenantId },
          { since: filter.since, until: filter.until, limit: filter.limit }, rows.length);
        return rows;
      },
      summarizeModelUsage: async (actor, window: ModelUsageWindow, marginPercent: number, pricing?: ModelUsagePricing): Promise<ModelUsageSummary> => {
        const rows = await this.cp.listModelUsage({ ...window, order: 'asc' });
        await this.recordAccess(actor, 'summarizeModelUsage', { tenantId: window.tenantId ?? null }, window, rows.length);
        return foldModelUsage(rows.map(modelUsageEntryOf), { readAt: new Date().toISOString(), ...window, marginPercent, ...pricing });
      },
      setMarkup: async (actor: PlatformActorId, input: MarkupRowInput): Promise<MarkupRow> => {
        const row = newMarkupRow(input, { id: ulid(), now: new Date().toISOString(), actor });
        // The row and its admin row are one ControlPlaneDO unit (#2526).
        await this.cp.insertMarkupRowAndAudit(markupRecordValues(row),
          this.adminEntry(actor, 'setMarkup', { tenantId: row.tenantId }, null, row));
        return row;
      },
      listMarkup: async (actor: PlatformActorId, filter?: { tenantId?: TenantId }): Promise<MarkupRow[]> => {
        const rows = markupScheduleOf(await this.cp.listMarkupRows(filter?.tenantId));
        await this.recordAccess(actor, 'listMarkup', { tenantId: filter?.tenantId ?? null }, filter ?? null, rows.length);
        return rows;
      },
    };
  }

  // -- helpers --------------------------------------------------------------

  /** A directory write whose refusal must keep its code across the DO hop (#113). */
  private async directory<M extends RepliedMethod>(
    method: M,
    ...args: Parameters<ControlPlaneStub[M]>
  ): Promise<Awaited<ReturnType<ControlPlaneStub[M]>>> {
    return unwrapReply(await this.cp.reply(method, args));
  }

  /**
   * The getScope gate (control-plane.md §4.1/§4.2) — the pair check, then the tenant's and
   * the scope's lifecycle — thrown on THIS side of the RPC (#1718). The ControlPlaneDO
   * answers its refusal as data, because an error thrown there arrives here flattened, with
   * no code; a record crosses intact.
   *
   * A CP-less host's null control plane answers nothing: the router made the pair check from
   * the shared directory. The scope's own storage then makes it again (#2016), against the
   * tenant it was provisioned for (`ScopeDO.admission`), so a vertical that passes a scope id
   * under the wrong tenant meets K-3's refusal at the door instead of relying on the permission
   * gate's grant data to deny it.
   *
   * Answers with the lifecycle the CP-less scope holds (#1713), read in the same DO call as the
   * pair check, so an `assertLive` door still costs one round-trip; a door that reads the scope
   * without the lifecycle half pays the one DO call the pair check needs. Null with a directory,
   * whose refusal already covered the lifecycle.
   */
  private async validateScopeAccess(
    tenantId: TenantId,
    scopeId: ScopeId,
    /** The host method the call came through, named in `tenantUnrecordedRefusedLine` only. */
    door: string,
    /** #2995: filled, on a CP-less host, with the scope's type and parent as its storage holds them. */
    held?: ScopeLinkHeld,
  ): Promise<StoredScopeLifecycle | null> {
    const refusal = await this.cp.scopeAccessRefusal(tenantId, scopeId);
    if (refusal) {
      throw refusal.code
        ? substratError(refusal.code, refusal.message, refusal.reason ? { reason: refusal.reason } : undefined)
        : new Error(refusal.message);
    }
    if (!this.cpLess) return null;
    const { verdict, lifecycle, type, parent } = await this.scopeStub(scopeId).admission(tenantId);
    if (held) {
      held.type = type;
      held.parent = parent;
    }
    // #2035: a scope with no tenant record and no role rows has nothing to hold the pair against, so
    // it is refused like a foreign one. The platform's paths record the tenant without passing this
    // door — a provision or reconcile (every push runs one, #1172), a restore or snapshot, a
    // lifecycle delivery to a scope holding data — so a scope converges rather than staying shut.
    // The caller meets the foreign pair's refusal, word for word; only the log tells them apart.
    if (verdict === 'unknown') console.warn(JSON.stringify(tenantUnrecordedRefusedLine(tenantId, scopeId, door)));
    if (verdict === 'foreign' || verdict === 'unknown') throw unknownScopeForTenant(tenantId, scopeId);
    return lifecycle;
  }

  /**
   * THE lifecycle gate (#1713) at every door that runs a scope's work: a request's stubs and
   * attachments, a capability or impersonation session, a peer call or delivery, a subscription,
   * and the entry points no request asked for — the retry driver, the job runner, a schedule's
   * system stub, a routed connector delivery.
   *
   * `validateScopeAccess` first, which is the directory's gate where there is a directory. A
   * CP-less host has none, so it then reads the lifecycle the platform delivered to the scope's
   * own storage (`/internal/lifecycle`), judged by the kernel's `lifecycleRefusal` in the
   * directory's own words. The router refuses a suspended scope's requests first (#1730); this
   * is the deployment's own half, and the only one a timer or a retry ever meets.
   *
   * The admin and diagnostic reads (dead letters, job runs, platform requests, delivered
   * grants) keep `validateScopeAccess` alone: an operator still reads a suspended scope.
   */
  private async assertLive(tenantId: TenantId, scopeId: ScopeId, door: string, held?: ScopeLinkHeld): Promise<void> {
    const lifecycle = await this.validateScopeAccess(tenantId, scopeId, door, held);
    const refusal = lifecycleRefusal(lifecycle, { tenantId, scopeId });
    if (refusal) throw substratError('conflict', refusal, { reason: SCOPE_GATE_REASONS.notActive });
    // D-88: a paused scope's background doors are held as a suspended scope's are, so the work is
    // left due and the next pass after the pause runs it. A request's doors stay open: the scope
    // answers reads, and refuses a write itself (`allowancePauseWriteRefusal`).
    if (BACKGROUND_DOORS.has(door)) {
      const paused = backgroundPauseRefusal(lifecycle, new Date(), { tenantId, scopeId });
      if (paused) throw substratError('conflict', paused, { reason: SCOPE_GATE_REASONS.notActive });
    }
  }

  /**
   * Deliver the directory's lifecycle to the deployments serving the matching scopes (#1713):
   * one scope after its transition, a tenant's scopes after the tenant's, or the heal sweep's
   * drift. Each delivery carries the directory's revisions, read in the same query as the
   * statuses, so a late one cannot undo a later transition: the deployment keeps only a delivery
   * strictly newer than the one it holds.
   *
   * Never throws. A transition is the operator's lever in an incident, and the router refuses
   * the scope's requests once the directory moves (#1730) — at once on the directory read, and
   * within the read model's bound when the router reads routes from KV (#3395, K-72) — so a
   * deployment that cannot be reached must not refuse the lever. A failure writes no receipt, and the heal sweep delivers
   * again: on the next pass after the first failure, then backing off (#3119), so a scope that can
   * never be delivered to is not asked every pass for good. Only news is an ops-failure row — the
   * first failure against a receipt and a deployment, or another error than the last.
   *
   * K-69 (#3540): with a `lifecycleRetryOwner`, that retry is the owner's. A failed delivery is
   * handed over as it fails, and the heal sweep hands over, undelivered, the scopes it finds owed one,
   * the live scopes it finds owed their first delivery after a restore (`owedFirstDelivery`), and the
   * acknowledged holds whose deployment moved (`owedHoldRedelivery`). An acknowledged hold whose
   * deployment did not move is not delivered at all. The #2016 tenant-record asks are the owner's too
   * (`owedTenantAsk`): the sweep hands over the scopes its rotation lists and asks none, and a delivery
   * that lands without the record hands its next ask over a re-look on. So is a live scope's delivery
   * that never ran (`owedLiveDelivery`), and a hold not acknowledged yet (`owedHoldDelivery`), so with
   * an owner the sweep delivers nothing. `retry` is the owner's own run: only a scope `owedToOwner`,
   * delivered even when the receipt says nothing changed (a failure is owed whatever the receipt), and
   * never handed over again.
   */
  private async deliverLifecycles(
    actor: PlatformActorId,
    filter: { tenantId?: TenantId; scopeId?: ScopeId; drift?: boolean; limit?: number; retry?: boolean },
  ): Promise<LifecycleDeliveryReport> {
    const report: LifecycleDeliveryReport = { attempted: 0, delivered: 0, failed: 0 };
    const delegation = this.lifecycleDelegation;
    if (!delegation || this.cpLess) return report;
    const owner = filter.retry ? undefined : this.lifecycleRetryOwner;
    const handOver: LifecycleRetryItem[] = [];
    let targets: LifecycleTargetRow[];
    // #2016: the heal also asks the served scopes whose deployment has not answered that it holds a
    // record of the scope's tenant, a copy as much as a primary (no push reconciles a copy), until
    // each answers that it does. A bounded slice per pass, after the drift and the holds.
    const askTenant = new Set<string>();
    // K-69 (#3540): with an owner the ask is its own. These are the drift's scopes also owed one: one
    // the drift neither delivers nor hands over (an acknowledged hold) is handed over for its ask.
    const askOwner = new Set<string>();
    // K-69 (#3540): deliveries that landed without the tenant's record, each now an ask the owner repeats.
    const askedNow: { tenantId: TenantId; scopeId: ScopeId }[] = [];
    try {
      targets = await this.cp.lifecycleTargets(filter);
      if (filter.drift) {
        // With an owner, only the scopes whose last ask is a re-look old: a newer one is the owner's to repeat.
        const unrecorded = await this.cp.lifecycleTargets({
          unrecorded: true,
          limit: TENANT_UNRECORDED_PER_PASS,
          ...(owner ? { askedBefore: new Date(Date.now() - LIFECYCLE_TENANT_ASK_RELOOK_MS).toISOString() } : {}),
        });
        // Noted before asking (or handing the ask over), so an ask that fails (or a deployment that
        // never answers, or a handoff that is lost) rotates behind the scopes not asked yet, and the
        // next pass reaches them.
        if (unrecorded.length > 0) {
          await this.cp.recordTenantAsks(
            unrecorded.map((u) => u.scope_id),
            new Date().toISOString(),
            Object.fromEntries(unrecorded.map((u) => [u.scope_id, u.tenant_id])),
          );
        }
        const seen = new Set(targets.map((t) => t.scope_id));
        for (const u of unrecorded) {
          if (owner) {
            if (seen.has(u.scope_id)) askOwner.add(u.scope_id);
            else handOver.push({ tenantId: u.tenant_id as TenantId, scopeId: u.scope_id as ScopeId, dueAt: Date.now() });
            continue;
          }
          askTenant.add(u.scope_id);
          if (!seen.has(u.scope_id)) targets.push(u);
        }
      }
    } catch (err) {
      console.error('substrat: could not read the scopes to deliver a lifecycle to (#1713)', err);
      return report;
    }
    for (const first of targets) {
      const tenantId = first.tenant_id as TenantId;
      const scopeId = first.scope_id as ScopeId;
      if (filter.retry && !owedToOwner(first)) continue;
      // K-69 (#3540): the sweep's check. A scope owed a retry is its owner's, at once: the directory
      // only lists one whose back-off is over, or whose receipt or deployment moved since.
      if (filter.drift && owner && first.retry_at !== null) {
        handOver.push({ tenantId, scopeId, dueAt: Date.now() });
        continue;
      }
      let t = first;
      let lifecycle = this.lifecycleOfTarget(t);
      if (!lifecycle) {
        // A status this code does not know (a newer directory): delivering a guess could lift a hold.
        report.failed += 1;
        console.error(`substrat: scope ${scopeId} has a lifecycle this code cannot read (#1713)`);
        continue;
      }
      // K-69 (#3540): a live scope's first delivery after a restore is its owner's too. A scope the
      // heal asks for its tenant record is still delivered here.
      if (filter.drift && owner && !askTenant.has(scopeId) && lifecycleRefusal(lifecycle) === null && owedFirstDelivery(t)) {
        handOver.push({ tenantId, scopeId, dueAt: Date.now() });
        continue;
      }
      // K-69 (#3540): and so is a hold the deployment acknowledged, when the deployment serving the
      // scope moved since; one acknowledged where it is still served is owed nothing.
      if (filter.drift && owner && !askTenant.has(scopeId) && acknowledgedHold(t)) {
        if (owedHoldRedelivery(t) || askOwner.has(scopeId)) handOver.push({ tenantId, scopeId, dueAt: Date.now() });
        continue;
      }
      // K-69 (#3540): and so is a hold not acknowledged yet (`owedHoldDelivery`), due now, so a hold
      // that did not land waits on the alarm's minute and never on the sweep's cadence.
      if (filter.drift && owner && owedHoldDelivery(t)) {
        handOver.push({ tenantId, scopeId, dueAt: Date.now() });
        continue;
      }
      // K-69 (#3540): and so is a live scope's delivery that never ran (`owedLiveDelivery`): a lift or a
      // revision, never a hold. It stays owed until it lands, so a handoff that is lost is found again.
      if (filter.drift && owner && owedLiveDelivery(t)) {
        handOver.push({ tenantId, scopeId, dueAt: Date.now() });
        continue;
      }
      // A live scope whose deployment already acknowledged exactly this has nothing to receive,
      // and neither does one with no receipt in a directory never restored: a deployment holding
      // no lifecycle runs live. That keeps an activation, and every transition before a
      // deployment carries the route, from posting a delivery that changes nothing. After a
      // restore (epoch > 0) no receipt says nothing about what the deployment holds, so it is
      // delivered. A HOLD is always delivered, and so is a scope the heal asks for its tenant record.
      if (
        !filter.retry &&
        !askTenant.has(scopeId) &&
        lifecycleRefusal(lifecycle) === null &&
        (t.delivered === null ? t.epoch === 0 : t.delivered === lifecycleReceipt(lifecycle))
      ) {
        continue;
      }
      report.attempted += 1;
      try {
        let answer = await delegation.deliver({ tenantId, scopeId, lifecycle });
        // SINGLE AUTHORITY (the invariant this rests on): an environment has exactly one directory,
        // the singleton `CONTROL_PLANE.idFromName('control-plane')`. A "fresh directory" restore is
        // that same object restored after its storage was lost, never a second live writer, and
        // the raise below always re-reads the CURRENT store and delivers what it says. Two control
        // planes healing one dispatch namespace at once is a split brain that corrupts far more
        // than lifecycle, and is out of scope here; fencing it in lifecycle alone would guarantee
        // nothing.
        //
        // The scope refused us as OLDER while holding a revision this directory's history did not
        // write: an epoch ahead of ours, or ours with other counters. Only another history of the
        // directory delivers those — the one a fresh-directory restore replaced, whose epoch a
        // clock running behind (or a restore in the same millisecond) cannot outrank. A scope only
        // ever holds epochs a directory minted, so this directory learns past it: its epoch is
        // raised above the one held (monotonic, one statement), and the scope is delivered again.
        const held = answer.lifecycle.revision;
        const foreign =
          !answer.applied &&
          held !== undefined &&
          (held.epoch > lifecycle.revision.epoch ||
            (held.epoch === lifecycle.revision.epoch && lifecycleReceipt(answer.lifecycle) !== lifecycleReceipt(lifecycle)));
        // Bounded, because the deployment answering is the vertical's own code: only a directory
        // that has been restored can meet another history (epoch > 0), and a legitimate epoch is
        // a mint time, so one further ahead than the skew is forged or broken. Either way nothing
        // is raised; the refusal is an ops failure for an operator to look at.
        if (foreign && (lifecycle.revision.epoch === 0 || held!.epoch > Date.now() + LIFECYCLE_EPOCH_SKEW_MS)) {
          report.failed += 1;
          await this.admin
            .recordOpsFailure({
              actor,
              operation: 'scope.lifecycle',
              stage: 'foreign-epoch',
              tenantId,
              scopeId,
              message:
                `the deployment refused this directory's lifecycle while holding epoch ${held!.epoch} ` +
                `(this directory is at ${lifecycle.revision.epoch}); not raised past it — ` +
                (lifecycle.revision.epoch === 0
                  ? 'this directory has never been restored, so no other history should have written it'
                  : 'it is further ahead of the clock than any directory mints'),
            })
            .catch((e: unknown) => console.error('substrat: could not record a foreign lifecycle epoch (#1713)', e));
          continue;
        }
        if (foreign) {
          await this.cp.raiseLifecycleEpoch(held!.epoch + 1);
          const [again] = await this.cp.lifecycleTargets({ tenantId, scopeId });
          const next = again ? this.lifecycleOfTarget(again) : null;
          if (again && next) {
            t = again;
            lifecycle = next;
            answer = await delegation.deliver({ tenantId, scopeId, lifecycle });
          }
        }
        // The receipt is what the scope HOLDS: a newer delivery it kept instead is the truth. K-69
        // (#3540): with the deployment read before the delivery, so a move during it reads as moved.
        await this.cp.recordLifecycleReceipt(
          scopeId,
          lifecycleReceipt(answer.lifecycle),
          new Date().toISOString(),
          answer.tenantRecorded === true,
          t.deployment,
          tenantId,
        );
        report.delivered += 1;
        // K-69 (#3540), #2016: an answer without the tenant's record is the event that makes the next
        // ask due on the owner, a re-look on. The owner's own run answers when its next ask is instead.
        if (owner && answer.tenantRecorded !== true) {
          askedNow.push({ tenantId, scopeId });
          handOver.push({ tenantId, scopeId, dueAt: Date.now() + LIFECYCLE_TENANT_ASK_RELOOK_MS });
        }
      } catch (err) {
        report.failed += 1;
        const text = err instanceof Error ? err.message : String(err);
        // #3119: a repeat of the last failure is counted, not filed. If the count cannot be kept,
        // the row is filed: a missed failure is worse than a repeated one.
        const counted = await this.cp
          .recordLifecycleFailure(scopeId, lifecycleReceipt(lifecycle), t.deployment, text, new Date().toISOString(), tenantId)
          .catch((e: unknown) => {
            console.error('substrat: could not count a lifecycle delivery failure (#3119)', e);
            return null;
          });
        // K-69 (#3540): the failure is the event that makes its retry due on the owner, a minute on
        // or at the end of the directory's back-off, whichever is later.
        if (owner) {
          const retryAt = counted ? Date.parse(counted.retryAt) : 0;
          handOver.push({ tenantId, scopeId, dueAt: Math.max(retryAt, Date.now() + LIFECYCLE_RETRY_FIRST_LOOK_MS) });
        }
        if (counted && !counted.news) continue;
        try {
          // #2554: the throw is the deployment's or its runtime's text, and the deployment serving
          // a scope is the vertical's code, often another tenant's. The tenant's row says only what
          // happened; the text is staff's row, under the same reference.
          const missed = `the lifecycle (scope ${t.scope_status}, tenant ${t.tenant_status}) did not reach the deployment serving this scope; the heal sweep will deliver it again`;
          await this.admin.recordOpsFailure(
            withheldOpsFailure(
              { actor, operation: 'scope.lifecycle', stage: 'deliver', tenantId, scopeId },
              `${missed}: ${text}`,
              (reference) => `${missed} (reference ${reference})`,
            ),
          );
        } catch (recordErr) {
          console.error('substrat: could not record a lifecycle delivery failure (#1713)', recordErr);
        }
      }
    }
    if (askedNow.length > 0) {
      // Noted as asked, as the sweep notes its own, so its rotation does not hand the ask over again within a re-look.
      await this.cp
        .recordTenantAsks(
          askedNow.map((a) => a.scopeId),
          new Date().toISOString(),
          Object.fromEntries(askedNow.map((a) => [a.scopeId, a.tenantId])),
        )
        .catch((err: unknown) => console.error('substrat: could not note tenant-record asks (#2016)', err));
    }
    if (owner && handOver.length > 0) {
      try {
        await owner.handOver(handOver);
        report.handedOver = handOver.length;
      } catch (err) {
        // Never thrown, like a failed delivery: the failure row stays, and the next sweep hands it over again.
        console.error('substrat: could not hand lifecycle retries to their owner (#3540)', { scopes: handOver.length, err });
      }
    }
    return report;
  }

  /** One directory row as the lifecycle a delivery carries (#1713), or null for a status this code does not know. */
  private lifecycleOfTarget(t: LifecycleTargetRow): ScopeLifecycle | null {
    const parsed = scopeLifecycle.safeParse({
      scope: t.scope_status,
      tenant: t.tenant_status,
      at: new Date().toISOString(),
      revision: { epoch: t.epoch, scope: t.scope_rev, tenant: t.tenant_rev },
      // D-88: the tenant's pause rides its lifecycle; a lapsed one is sent too, and the scope judges it.
      ...(t.paused_until ? { pausedUntil: t.paused_until } : {}),
      // #4280: the tenant's serving hold rides it too, holding background work and no write.
      ...(t.held_until ? { heldUntil: t.held_until } : {}),
    });
    return parsed.success ? parsed.data : null;
  }

  /**
   * The heal sweep (#1713): deliver the lifecycle to every hosted scope whose deployment's
   * acknowledged state differs from the directory, and again to every scope held now — which is
   * what puts a hold back on a store a carry or a restore landed without it. Bounded per pass
   * (`limit`), drifted scopes first. Run from the shared control plane's cron. With a
   * `lifecycleRetryOwner` (K-69, #3540), the retries, the first deliveries after a restore, the
   * acknowledged holds whose deployment moved, the #2016 tenant-record asks and the live deliveries
   * that never ran are handed to it, undelivered, and an acknowledged hold whose deployment did not
   * move is delivered no more. So is a hold not acknowledged yet: with an owner the sweep delivers
   * nothing, and only finds and hands over.
   */
  async healLifecycles(actor: PlatformActorId, opts?: { limit?: number }): Promise<LifecycleDeliveryReport> {
    return this.deliverLifecycles(actor, { drift: true, limit: opts?.limit ?? 200 });
  }

  /**
   * K-69 (#3540): one retry of a scope's failed lifecycle delivery, its first delivery after a
   * directory restore, an acknowledged hold's delivery to the deployment that now serves it, its
   * #2016 tenant-record ask, or a live delivery that never ran, for its `lifecycleRetryOwner`. Re-reads
   * the directory and delivers only when the scope is still owed one of them (`owedToOwner`; a later transition that landed owes none), with the
   * delivery's own epoch handling and failure count; a first delivery that fails is a retry from then.
   * Answers when to look again (epoch ms): the directory's back-off after a failure, a re-look on
   * ({@link LIFECYCLE_TENANT_ASK_RELOOK_MS}) after a delivery that landed without the tenant's record,
   * or null when nothing more is owed. Throws only when the
   * directory cannot be read, so the owner keeps the retry.
   */
  async retryLifecycle(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<number | null> {
    const [owed] = await this.cp.lifecycleTargets({ tenantId, scopeId });
    if (!owed || !owedToOwner(owed)) return null;
    // #2016: noted before asking, as the sweep notes its own, so the sweep's rotation leaves it to this owner.
    if (owedTenantAsk(owed)) await this.cp.recordTenantAsks([scopeId], new Date().toISOString(), { [scopeId]: tenantId });
    const report = await this.deliverLifecycles(actor, { tenantId, scopeId, retry: true });
    if (report.failed === 0) {
      if (report.delivered === 0) return null;
      // Landed. A deployment that answered without the tenant's record is asked again a re-look on.
      const [after] = await this.cp.lifecycleTargets({ tenantId, scopeId });
      return after && owedTenantAsk(after) ? Date.now() + LIFECYCLE_TENANT_ASK_RELOOK_MS : null;
    }
    // A failure the directory did not count (a foreign epoch, a status this code cannot read) is
    // not a retry: the sweep finds that scope again itself, as it did before.
    const [after] = await this.cp.lifecycleTargets({ tenantId, scopeId });
    if (!after || after.retry_at === null) return null;
    return Math.max(Date.parse(after.retry_at), Date.now() + LIFECYCLE_RETRY_FIRST_LOOK_MS);
  }

  /**
   * Whether a CP-less host holds this scope's work (#1713): `assertLive`'s predicate, answered
   * rather than thrown, for the entry points that defer instead of refusing — a sweep pass, a
   * schedule run, an executor drain. Always false on a host with a directory, whose entry
   * points ask the directory themselves.
   */
  async lifecycleHeld(scopeId: ScopeId): Promise<boolean> {
    return this.cpLess && heldForBackground(await this.scopeStub(scopeId).lifecycle());
  }

  /**
   * K-3's cross-check on its own: the (tenant, scope) pair must exist and agree before a
   * subject-key operation touches anything. Without it a caller could reach another
   * tenant's keys by naming their scope id.
   */
  /** The erasure claim (`SUBJECT_ERASURE_CLAIM_SQL`); a scope that moved refuses with the key kept. */
  private async claimSubjectErasure(tenantId: TenantId, scopeId: ScopeId, fence: SubjectErasureFence): Promise<void> {
    if (!await this.cp.claimSubjectErasure(tenantId, scopeId, fence)) {
      throw substratError('precondition_failed', 'scope route or copy inventory changed during subject erasure; retry after it settles');
    }
  }

  private async assertScope(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    const rec = await this.cp.getScopeRecord(tenantId, scopeId);
    if (!rec) throw unknownScopeForTenant(tenantId, scopeId);
  }

  /**
   * The same K-3 cross-check, for a read that then opens the scope's STORAGE — every
   * introspection verb below. It adds one refusal the bare existence check cannot make:
   * a REAPED scope keeps its directory row as a tombstone (§4.4) while its storage is
   * gone, so the row resolves and the read looks legal. Addressing the DO anyway
   * CONSTRUCTS an empty one, and the answer comes back as a scope with no tables, no
   * events and no denials rather than as a scope that no longer exists — the read
   * quietly contradicting the reap that was meant to be irreversible. `archived` still
   * reads: its bytes are there, which is the whole distinction between the two states.
   */
  private async scopeRecordForRead(tenantId: TenantId, scopeId: ScopeId): Promise<ScopeRow> {
    const row = await this.cp.getScopeRecord(tenantId, scopeId);
    if (!row) throw unknownScopeForTenant(tenantId, scopeId);
    if (row.status === 'reaped') {
      throw substratError('conflict', `scope ${scopeId} is reaped — its storage is gone and cannot be read`);
    }
    return row;
  }

  /**
   * This scope's per-subject keys (#37). The crypto lives in the kernel
   * (`createSubjectKeys`); the adapter supplies only the three row operations, which here
   * are RPCs into the control-plane DO that holds the directory.
   */
  private subjectKeysFor(tenantId: TenantId, scopeId: ScopeId): SubjectKeys {
    return createSubjectKeys(this.secretBox, {
      read: (subjectId) => this.cp.readSubjectKey(scopeId, subjectId, tenantId),
      // One directory call per sealed batch rather than one per subject (#3464).
      readMany: async (subjectIds) =>
        new Map((await this.cp.readSubjectKeys(scopeId, subjectIds, tenantId)).map(({ subjectId, ...row }) => [subjectId, row])),
      insert: (subjectId, row) =>
        this.cp.insertSubjectKey({ scopeId, subjectId, tenantId, ...row }),
      tombstone: (subjectId, at) =>
        this.cp.tombstoneSubjectKey({ scopeId, subjectId, tenantId, at }),
    });
  }

  /**
   * Record a staff read (K-24). `params` is a bounded summary, capped so one query
   * cannot write an unbounded row.
   */
  /** #3464: the directory's SecretBox canary, kept by the ControlPlaneDO. Read at seal time, never before. */
  private secretBoxCanaryRecords() {
    return {
      read: () => this.cp.readSecretBoxCanary(),
      insert: (row: { keyId: string; ciphertext: string; createdAt: string }) => this.cp.insertSecretBoxCanary(row),
      oldestWrapped: () => this.cp.oldestWrappedSecret(),
    };
  }

  /**
   * #4315 (§5.8): whether the directory will admit `tenantId`'s move into `deleting`, judged read-only:
   * the tenant is there and neither deleting nor reaped, and manages no tenant that is not deleted. The
   * directory judges the same again in its write; this only keeps a refused delete from ending anything.
   */
  private async deletingAdmitted(tenantId: TenantId): Promise<boolean> {
    const tenant = await this.cp.getTenant(tenantId);
    if (!tenant || tenant.status === 'deleting' || tenant.status === 'reaped') return false;
    try {
      refuseWhileManaging(await this.cp.listTenants({ provisionedByTenant: tenantId }), 'deleted');
      return true;
    } catch {
      return false;
    }
  }

  /** #4315 (§5.8): the host's `beforeConnectionsEnd`, bounded, never throwing. */
  private beforeConnectionsEnd(ending: ConnectionsEnding): Promise<void> {
    return beforeConnectionsEnd(this.connectionsEnding.hook, ending, this, this.connectionsEnding.ms);
  }

  private async recordAccess(
    actor: PlatformActorId,
    method: AccessLogMethod,
    target: { tenantId?: TenantId | null; scopeId?: ScopeId | null },
    params: unknown,
    resultCount: number,
  ): Promise<void> {
    // K-73: an actor being summarized adds to its pass's one row instead of writing its own.
    // One made for a person (#2860) keeps its row, which names them; the summary has no place to.
    const summary = this.accessSummary.for(actor, this.onBehalfOf);
    if (summary) {
      summary.add(method, target, resultCount);
      await this.accessSummary.keep(Date.now());
      return;
    }
    await this.cp.recordAccess({
      id: ulid(),
      actor,
      method,
      tenantId: target.tenantId ?? null,
      scopeId: target.scopeId ?? null,
      params: params == null ? null : JSON.stringify(params).slice(0, 500),
      resultCount,
      // #2860: set only on an attributed VIEW, as on the admin log's rows.
      onBehalfOf: this.onBehalfOf,
      at: new Date().toISOString(),
    });
  }

  /**
   * K-73: the row of each pass that died with its summary open. A failure is said and leaves the copy
   * for the next pass. A process killed between the row and the drop writes the row twice, with the
   * same `since`: twice on record, never missing.
   */
  private async recordUnfinishedSummaries(keeper: AccessSummaryKeeper): Promise<void> {
    try {
      for (const kept of await keeper.unfinished()) {
        await this.cp.recordAccess({
          id: ulid(),
          actor: kept.actor,
          method: ACCESS_SUMMARY_METHOD,
          tenantId: null,
          scopeId: null,
          params: kept.params,
          resultCount: kept.resultCount,
          onBehalfOf: null,
          at: new Date().toISOString(),
        });
        await keeper.drop(kept.id);
      }
    } catch (err) {
      console.error('access summary: an unfinished pass was not recorded; the next one tries again', err);
    }
  }

  private async recordAdmin(
    actor: PlatformActorId,
    action: WrittenAdminAction,
    target: { tenantId: TenantId | null; scopeId?: ScopeId | null; vertical?: string | null },
    before: unknown,
    after: unknown,
  ): Promise<void> {
    await this.cp.recordAdmin(this.adminEntry(actor, action, target, before, after));
  }

  /**
   * One admin-log row, minted here where attribution and `causedBy` live — for `recordAdmin`,
   * and for a ControlPlaneDO method that writes its row in the same unit as its effect (#1184).
   */
  private adminEntry(
    actor: PlatformActorId,
    action: WrittenAdminAction,
    target: { tenantId: TenantId | null; scopeId?: ScopeId | null; vertical?: string | null },
    before: unknown,
    after: unknown,
  ): AdminEntry {
    return {
      id: ulid(),
      actor,
      action,
      tenantId: target.tenantId,
      causedBy: this.causedBy,
      onBehalfOf: this.onBehalfOf,
      scopeId: target.scopeId ?? null,
      vertical: target.vertical ?? null,
      before: before ?? null,
      after: after ?? null,
      at: new Date().toISOString(),
    };
  }

  /**
   * The scope's own answer to "what may this connection do here" (#726 gap 1).
   *
   * Read from the ScopeDO's delivered tuples rather than the directory's grant rows:
   * the two are different facts, and the one a caller wants when asking whether a
   * dispatch will be refused is what this deployment would actually enforce. The
   * directory's view stays on `HostAdmin.listConnectionGrants`.
   */
  async connectionGrantsInScope(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ProjectedConnectionGrant[]> {
    await this.validateScopeAccess(tenantId, scopeId, 'connectionGrantsInScope');
    if (this.connectorDelegation) {
      if (!this.connectorDelegation.grants) throw new Error('connector grant inspection is not configured for the serving deployment');
      return this.connectorDelegation.grants({ tenantId, scopeId });
    }
    await this.migrateAndRecord(tenantId, scopeId);
    const now = new Date().toISOString();
    // Both stores again, but the CF split is not the pure adapter's. The DO holds the
    // scope's own tuples plus whatever tenant-level ones were PROJECTED into it (the
    // CP-less shape); a scope with a live control plane has its tenant-level grants in
    // the directory instead, where the checker reads them from (`cp.tenantTuples`). Read
    // only the DO and a tenant-wide grant would be reported absent on exactly the
    // deployments that have a control plane — the fleet — while being enforced. A CP-less
    // host has no directory to ask, and its DO already holds the projection (#2892).
    const rows = [
      ...(await this.scopeStub(scopeId).listConnectionGrants(now)),
      ...(this.cpLess ? [] : await this.cp.dumpTenantTuples(tenantId))
        .filter(
          (r) =>
            r.subject.startsWith('connection:') &&
            r.relation.startsWith('granted:') &&
            r.revoked_at === null &&
            (r.expires_at === null || r.expires_at > now),
        )
        .map((r) => ({ subject: r.subject, relation: r.relation, object: r.object, expires_at: r.expires_at })),
    ];
    // One tuple per (connection, permission, target) however many stores answered.
    const seen = new Set<string>();
    return rows
      .filter((r) => {
        const key = `${r.subject}\u0000${r.relation}\u0000${r.object}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => a.subject.localeCompare(b.subject) || a.relation.localeCompare(b.relation))
      .map((r) => {
        // #4857: a key held on one entity is reported with it, never as if it reached the scope.
        const entity = entityOfGrantObject(r.object);
        return projectedConnectionGrant.parse({
          connectionId: r.subject.slice('connection:'.length),
          permission: r.relation.slice('granted:'.length),
          ...(entity ? { entity } : {}),
          ...(r.expires_at ? { expiresAt: r.expires_at } : {}),
        });
      });
  }

  private async writeScopeTuple(
    scopeId: ScopeId,
    subject: string,
    relation: string,
    object: string,
    expiresAt: string | null,
    /** K-82: who wrote it, and for which tenant, when the tuple is a person's scope role. */
    writer?: ScopeRoleWriter & { tenantId?: string },
  ): Promise<void> {
    unwrapReply(await this.scopeStub(scopeId).writeTuple(subject, relation, object, expiresAt, writer));
  }

  /**
   * K-82: who writes a person's scope role through `door`, for the record a scope whose roles are its
   * own keeps beside it, with this view's attribution (#977) when it has one.
   */
  private roleWriter(door: string, actor: string = 'unattributed'): ScopeRoleWriter {
    return {
      door,
      actor,
      ...(this.onBehalfOf ? { onBehalfOf: this.onBehalfOf } : {}),
      ...(this.causedBy ? { causedBy: this.causedBy } : {}),
    };
  }

  /**
   * The connection's CURRENT public sealing key, minted on first ask (#687).
   *
   * Mint-on-read rather than mint-only-at-connect, because the fleet already holds
   * live connections older than this feature — a Scrive credential in the fleet
   * carries years of real contracts, and "reconnect to acquire a keypair" is not a
   * migration anyone should have to run against production. Asking IS the
   * back-fill, and it is idempotent: the DO's insert loses silently against the
   * partial-unique index and re-reads the winner, so a race yields one key.
   *
   * Minted HERE, on the coordinator, for the reason the credential is: the DO has
   * never held a `SecretBox` and must never see an unsealed private half.
   */
  private async ensureSealingKey(connectionId: ConnectionId, tenantId?: TenantId): Promise<ProjectedConnectionKey> {
    const conn = await this.cp.readConnection(connectionId, tenantId);
    if (!conn) throw new Error(`connection not found: ${connectionId}`);
    const rows = await this.cp.readConnectionKeys(connectionId, conn.tenant_id);
    const current = rows.find((r) => r.retired_at === null);
    if (current) {
      return projectedConnectionKey.parse({
        connectionId,
        provider: conn.provider,
        keyId: current.key_id,
        publicKey: current.public_key,
      });
    }
    const pair = await generateSealingKeyPair(`connection:${connectionId}:${ulid()}`);
    const wrapped = await this.secretBox.seal(pair.privateKey);
    const won = await this.cp.insertConnectionKey({
      connectionId,
      keyId: pair.keyId,
      publicKey: pair.publicKey,
      wrappedKeyId: wrapped.keyId,
      wrappedPrivate: wrapped.ciphertext,
      createdAt: new Date().toISOString(),
    }, conn.tenant_id);
    return projectedConnectionKey.parse({
      connectionId,
      provider: conn.provider,
      keyId: won?.key_id ?? pair.keyId,
      publicKey: won?.public_key ?? pair.publicKey,
    });
  }

  /**
   * EVERY private half this connection holds, keyed by keyId — retired ones too.
   *
   * A ciphertext sealed before a rotation still names the key that sealed it, so
   * the opener has to hold the whole map or every request pending across a
   * rotation dead-letters. When rotation eventually DESTROYS a retired key its row
   * goes and the open fails loudly, which is the intended erasure (D-5), not an
   * accident.
   */
  private async openSealingKeys(connectionId: ConnectionId, tenantId: TenantId): Promise<Record<string, string>> {
    const rows = await this.cp.readConnectionKeys(connectionId, tenantId);
    const out: Record<string, string> = {};
    for (const r of rows) {
      out[r.key_id] = await this.secretBox.open({
        keyId: r.wrapped_key_id,
        ciphertext: r.wrapped_private,
      });
    }
    return out;
  }

  private scopeStub(scopeId: ScopeId): ScopeStubRpc {
    return servingScopeStub<ScopeStubRpc>(this.scopeNs, scopeId, this.supervisedNs, this.platformProof);
  }

  /**
   * #3466, Track B row 25: the control plane's proof of the door call this view serves; `null` when the
   * door holds the call to one and it carries none, `undefined` on a host that is no such view.
   */
  private platformProof: SignedPlatformProof | null | undefined;

  /**
   * #3466, Track B row 25: this host as it serves one door call the control plane made: every scope
   * call it makes hands a supervisor the control plane's proof of that call, for the methods the
   * supervisor holds to it (`PLATFORM_HELD_SCOPE_METHODS`). A view for the one request: it shares
   * everything with this host but the proof. The platform's door makes it only while
   * `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM` is on, with `null` for a call that carries no envelope, so a
   * held method is still made as held (and refused at a supervisor) and a delete still asks first.
   */
  withPlatformProof(proof: SignedPlatformProof | null): this {
    const view = Object.create(this) as this;
    view.platformProof = proof;
    return view;
  }

  /**
   * Track B: before the first provision or load of a scope writes anything, start it in the facet when
   * this host starts new scopes there. One call to the object form's object, which keeps a scope it
   * already holds; every later call follows the record it wrote.
   */
  private async placeNewScope(scopeId: ScopeId): Promise<void> {
    if (this.newScopesSupervised) await this.objectFormStub(scopeId).beginSupervisedHere();
  }

  /** The scope's object under the object form's class, whatever serves the scope. */
  private objectFormStub(scopeId: ScopeId): ScopeStubRpc {
    // Deterministic DO id in milestone 1. Production mints per-jurisdiction ids
    // via newUniqueId (K-7) and stores the mapping in the directory — deferred.
    return this.scopeNs.get(this.scopeNs.idFromName(scopeId)) as unknown as ScopeStubRpc;
  }

  /** The scope's object under the supervisor class, refused where none is configured. */
  private supervisedStub(scopeId: ScopeId, door: string): ScopeStubRpc {
    const supervised = this.supervisedNs;
    if (!supervised) {
      throw substratError('precondition_failed', `${door} needs the scope supervisor class beside the object form (option supervisedScope), and this host has none; nothing was moved`);
    }
    return supervised.get(supervised.idFromName(scopeId)) as unknown as ScopeStubRpc;
  }

  // -- Track B: an existing scope moved into a facet, and back (`scope-facet-move.ts`) ---------

  /** Which class serves this scope: the record in its object-form object. */
  async scopeClassLocal(scopeId: ScopeId): Promise<ScopeClass> {
    return this.objectFormStub(scopeId).scopeClassHere();
  }

  /**
   * Move one scope's data from its object-form object into a facet under the supervisor class, in
   * the corrected order: copy with a capture, check, tombstone the source fenced on what the copy
   * read, then move the route. A move that does not finish leaves the scope where it was, whole.
   */
  async moveScopeIntoFacetLocal(
    scopeId: ScopeId,
    /** `holdCallsMs`: how long a try that copied again holds the scope's calls at its seal (default `FACET_MOVE_CALL_HOLD_MS`, 0: never). */
    opts: { tenantId?: TenantId; maxBytes?: number; holdCallsMs?: number } = {},
  ): Promise<{ class: 'supervised' } & CopyAndSealAnswer> {
    const to = this.supervisedStub(scopeId, 'a move into a facet');
    const from = this.objectFormStub(scopeId);
    try {
      return await this.moveUnderTransition(scopeId, from, to, opts);
    } catch (err) {
      // A move that did not finish leaves no copy in the facet: wiped once the claim is released, and
      // only while the object form serves. One that cannot be wiped now stays marked for the next try,
      // an erasure or a deletion to reach. Through a stub of its own: `from` may be the one that saw the
      // object reset, and workerd refuses every later call on it.
      await this.objectFormStub(scopeId).wipeFacetCopy().catch(() => undefined);
      throw err;
    }
  }

  private async moveUnderTransition(
    scopeId: ScopeId,
    from: ScopeStubRpc,
    to: ScopeStubRpc,
    opts: { tenantId?: TenantId; maxBytes?: number; holdCallsMs?: number },
  ): Promise<{ class: 'supervised' } & CopyAndSealAnswer> {
    return this.underTransition(scopeId, from, 'supervised', async (beforeAttempt, fence) => {
      const tenantId = opts.tenantId ?? ((await from.sweepFenceFacts()).tenant as TenantId | null);
      if (!tenantId) throw substratError('precondition_failed', `scope ${scopeId} has no provision receipt to move under; nothing was moved`);
      const sealed = await copyAndSeal({
        scopeId,
        tenantId,
        from: from as unknown as FacetMoveSide,
        to: to as unknown as FacetMoveSide,
        toClass: 'supervised',
        beforeAttempt,
        fence,
        beforeLoad: () => this.fenceOrphanSweep(scopeId, tenantId),
        ...(opts.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
        // A busy scope: from this try's first copy again, the calls the route sends the object form wait at the seal.
        holdCallsMs: opts.holdCallsMs ?? FACET_MOVE_CALL_HOLD_MS,
      });
      const routed = await from.setScopeClassHere('supervised', fence);
      if ('refused' in routed) throw new FacetMoveError(`the source was sealed but the route did not move (${routed.refused})`);
      return { class: 'supervised' as const, ...sealed };
    });
  }

  /**
   * Roll a moved scope back: the same copy from its facet into the scope's own object-form object
   * (the only one its id names, a tombstone the load replaces), loaded there in bounded steps, checked,
   * the facet's copy tombstoned fenced, then the route moved back. The route stays on the facet until
   * the facet is sealed. Each boundary of the copy is recorded in the object form, so a rollback whose
   * run stopped (its request lost, its isolate evicted) is continued by the next, once its claim has
   * lapsed. One that fails leaves no copy in the object form: wiped once the claim is released, and
   * only while the facet serves.
   */
  async rollbackScopeFromFacetLocal(
    scopeId: ScopeId,
    /** `holdCallsMs`: how long a try that copied again holds the scope's calls at the supervisor's door, to
     *  the route moved back (default `FACET_MOVE_CALL_HOLD_MS`, 0: never), as a move into a facet holds them. */
    opts: { tenantId?: TenantId; maxBytes?: number; loadPieceRows?: number; holdCallsMs?: number } = {},
  ): Promise<{ class: 'object' } & CopyAndSealAnswer> {
    const from = this.supervisedStub(scopeId, 'a rollback out of a facet');
    const to = this.objectFormStub(scopeId);
    try {
      return await this.underTransition(scopeId, to, 'object', async (beforeAttempt, fence) => {
        const tenantId = opts.tenantId ?? ((await from.sweepFenceFacts()).tenant as TenantId | null);
        if (!tenantId) throw substratError('precondition_failed', `scope ${scopeId}'s facet has no provision receipt; nothing was rolled back`);
        // Taken up under this claim, counted as one more run from where it stopped.
        const resume = await to.facetRollbackCopy(fence);
        // Continued from the same point as often as it may and no further: given up, which wipes the copy
        // in the object form below while the facet serves. Never a copy the facet is sealed toward, which
        // holds the scope: that rollback only has its route left to move, and goes on to move it.
        if (resume && stalledOut(resume)) {
          const facet = unwrapReply(await (from as unknown as FacetMoveSide).moveCheck());
          if (facet.carriedAwayTo !== classMoveTarget('object')) {
            throw new FacetMoveError(
              `the rollback was continued ${FACET_MOVE_MAX_STALLS} times from the same point of its copy and got no further ` +
                `(after ${resume.pages} pages${resume.loading ? `, ${resume.loading} load steps` : ''}); its copy in the object form ` +
                'is wiped and the facet still serves the scope: roll back again to copy from the start',
            );
          }
        }
        // The route moves back inside the hold, so a call it held runs in the object form, not in the sealed facet.
        let routedBack = false;
        const routeBack = async (): Promise<void> => {
          const routed = await to.setScopeClassHere('object', fence);
          if ('refused' in routed) throw new FacetMoveError(`the facet was sealed but the route did not move back (${routed.refused})`);
          routedBack = true;
        };
        const sealed = await copyAndSeal({
          scopeId,
          tenantId,
          from: from as unknown as FacetMoveSide,
          to: to as unknown as FacetMoveSide,
          toClass: 'object',
          // A busy scope: from this try's first copy again, the calls the route sends the facet wait at the
          // supervisor's door, from the last page to the route moved back.
          holdCallsMs: opts.holdCallsMs ?? FACET_MOVE_CALL_HOLD_MS,
          afterSeal: routeBack,
          beforeAttempt,
          fence,
          beforeLoad: () => this.fenceOrphanSweep(scopeId, tenantId),
          onProgress: async (copy) => {
            if ('refused' in (await to.noteFacetRollback(fence, copy))) throw new FacetMoveError(SUPERSEDED_TRANSITION_REFUSAL);
          },
          ...(resume ? { resume } : {}),
          // An error that says nothing about the copy keeps it, for the next rollback to continue.
          keepOnError: (err) => !definiteMoveFailure(err),
          ...(opts.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
          ...(opts.loadPieceRows !== undefined ? { loadPieceRows: opts.loadPieceRows } : {}),
        });
        // A facet this rollback had sealed already (a retry after the answer was lost) has its route left to move.
        if (!routedBack) await routeBack();
        return { class: 'object' as const, ...sealed };
      });
    } catch (err) {
      // A copy left in the object form serves nothing and holds the scope's rows: wiped where it cannot
      // be continued (the rollback gave up, or a side refused it). An error that says nothing about it (a
      // lost connection, an object reset) keeps it and the record of how far it got, for the next
      // rollback to continue. Either way it stays marked, for an erasure or a deletion to reach. Through
      // a stub of its own, as the claim's release is: `to` may be the one that saw the object reset.
      if (definiteMoveFailure(err)) await this.objectFormStub(scopeId).wipeObjectCopy().catch(() => undefined);
      throw err;
    }
  }

  /**
   * Run one move or rollback under the scope's transition claim, held in its object-form object from
   * before the copy until the route is written, renewed before each attempt, released after. The
   * claim's fencing token goes with the load, the tombstone and the route, so an attempt whose lease
   * lapsed and was taken over writes none of them.
   */
  private async underTransition<T>(
    scopeId: ScopeId,
    objectForm: ScopeStubRpc,
    to: ScopeClass,
    run: (beforeAttempt: () => Promise<void>, fence: number) => Promise<T>,
  ): Promise<T> {
    const claim = ulid();
    const claimNow = async (): Promise<number> => {
      const out = await objectForm.claimScopeTransition(claim, to);
      if (!('refused' in out)) return out.fence;
      throw substratError(
        'precondition_failed',
        out.refused === 'held'
          ? `scope ${scopeId} has another move or rollback under way; nothing was copied`
          : to === 'supervised'
            ? `scope ${scopeId} is not served by its object form (a facet serves it, or a rollback is under way); nothing was moved`
            : `scope ${scopeId} is served by its object form already; nothing was rolled back`,
      );
    };
    const fence = await claimNow();
    try {
      return await run(async () => void (await claimNow()), fence);
    } finally {
      // Through a stub of its own: one that saw the object reset has every later call refused by workerd
      // ('Application called abort() to reset Durable Object.'), and the claim would hold every next move
      // and rollback off for its whole lease. The release names this run's claim, so one another run took
      // since this lease lapsed stays. One that cannot be made at all leaves the claim to its lease, and
      // never stands in for the run's own answer or error.
      await this.objectFormStub(scopeId).releaseScopeTransition(claim).catch(() => undefined);
    }
  }

  /** Register a move this scope's own wake runs (K-69), where the scope's switch is on. */
  async requestFacetMoveLocal(
    scopeId: ScopeId,
  ): Promise<{ registered: FacetMoveRegistration } | { refused: 'switched-off' | 'moved' | 'not-provisioned' }> {
    return this.objectFormStub(scopeId).requestFacetMove(scopeId);
  }

  /** Where one scope's move stands: the class serving it, and a move still owed. */
  async facetMoveStateLocal(scopeId: ScopeId): Promise<{ class: ScopeClass; registration: FacetMoveRegistration | null }> {
    return this.objectFormStub(scopeId).facetMoveState();
  }

  /** Withdraw a move registered on one scope and not yet run (a paused or stopped wave). */
  async withdrawFacetMoveLocal(scopeId: ScopeId): Promise<{ withdrawn: boolean; class: ScopeClass } | { refused: 'in-flight' | 'sealed' }> {
    return this.objectFormStub(scopeId).withdrawFacetMove();
  }

  /** The shared coordinator has only a placeholder ScopeDO for a scope served by another deployment.
   * Until a permission delegation seam exists, preserve its existing write and single-row audit path. */
  private async scopePermissionUsesLegacyPlaceholder(tenantId: TenantId, scopeId: ScopeId): Promise<boolean> {
    if (!this.servesScopesElsewhereNow) return false;
    return (await this.cp.getScopeRecord(tenantId, scopeId))?.vertical != null;
  }

  // -- the rewind hold (#1819) ------------------------------------------------
  // A PITR rewind to a bookmark from before a schedule kill switch was pulled brings the
  // module's `system:` grants back live, and nothing in the rewound storage says otherwise.
  // The scope's OFF modules are read while the pre-rewind storage still holds them, and each
  // rewind CLAIMS them on `SWITCH_HOLDS_NAME`, which the rewind cannot reach. A module is held
  // while any claim on it exists, and `runDueSchedules` skips a held module.
  //
  // #2029: the same for a PEER switched off (`vertical:<slug>`): the rewind claims the scope's
  // off peers beside its off modules, each under its hold key (`holdKeyOf`), and the peer door
  // refuses a held peer as the system door refuses a held module. Everything below holds for
  // both kinds; "module" reads as "subject".
  //
  // A claim is released only by a switch move KNOWN to survive its rewind (`switchInScope`): a
  // move on the restored storage, after the rewind armed. A move during the settle, or one the
  // doomed instance applied, lands in storage the restart discards, so it releases nothing. A
  // definite refusal drops only that rewind's own claim, so a concurrent rewind keeps its own.
  // An OFF landing in that same discarded storage joins the claims that would discard it (#1839).

  private switchHoldsStub(): ScopeStubRpc {
    return this.scopeNs.get(this.scopeNs.idFromName(SWITCH_HOLDS_NAME)) as unknown as ScopeStubRpc;
  }

  /**
   * Is this module held off on this scope? Read from one snapshot of the whole hold, re-read
   * once it is older than `SWITCH_HOLD_SNAPSHOT_MS`. Called only AFTER the scope's own state
   * read, which is the order `SWITCH_HOLD_SETTLE_MS` relies on.
   *
   * A failed read fails OPEN except for what this pass already knows is held. Failing closed
   * would turn one object's outage into every schedule of the deployment stopping; failing open
   * reopens only the gap this closes, for a rewind that lands during the outage, and the next
   * reconcile still switches that module off. The error is answered, for the pass to report.
   */
  private async switchHeld(
    scopeId: ScopeId,
    holdKey: string,
  ): Promise<{ held: boolean; error?: string; scopeClear?: true }> {
    const at = Date.now();
    let error: string | undefined;
    if (!this.holdSnapshot || at - this.holdSnapshot.at > this.holdSnapshotMs) {
      const inflight = this.holdRefresh;
      // Join a read that went out within the snapshot age of this consult: its result is then as
      // fresh as one this consult would take itself, which is what the settle argument needs.
      // Only the consult that sent the read reports its failure.
      if (inflight && at - inflight.at <= this.holdSnapshotMs) {
        await inflight.done;
      } else {
        const refresh = { at, done: this.refreshHolds(at) };
        this.holdRefresh = refresh;
        try {
          ({ error } = await refresh.done);
        } finally {
          if (this.holdRefresh === refresh) this.holdRefresh = null;
        }
      }
    }
    const snapshot = this.holdSnapshot;
    const held = snapshot?.held.has(`${scopeId} ${holdKey}`) ?? false;
    // #2029: a good read naming no row for this scope at all, for `doorGate`'s instance cache.
    const scopeClear = !error && snapshot?.good === true && !snapshot.scopes.has(scopeId);
    return { held, ...(error ? { error } : {}), ...(scopeClear ? { scopeClear: true as const } : {}) };
  }

  /** One read of the whole hold into the snapshot, stamped with when it went out. Never throws. */
  private async refreshHolds(at: number): Promise<{ error?: string }> {
    try {
      const rows = await this.switchHoldsStub().switchHoldsAll();
      // A slow read that lands after a newer one never replaces it.
      if (!this.holdSnapshot || at >= this.holdSnapshot.at) {
        this.holdSnapshot = {
          at,
          held: new Set(rows.map((r) => `${r.scopeId} ${r.moduleId}`)),
          scopes: new Set(rows.map((r) => r.scopeId)),
          good: true,
        };
      }
      return {};
    } catch (err) {
      const known = this.holdSnapshot?.held;
      const why = err instanceof Error ? err.message : String(err);
      // Deliberately re-stamped, so a failing hold object is retried once per snapshot age rather
      // than hammered per scope. For that long, other scopes reuse this possibly pre-hold set
      // silently, and only the consult that sent this read reports the error: the declared
      // fail-open, attributed once.
      if (!this.holdSnapshot || at >= this.holdSnapshot.at) {
        const scopes = new Set([...(known ?? [])].map((k) => k.slice(0, k.indexOf(' '))));
        this.holdSnapshot = { at, held: known ?? new Set(), scopes, good: false };
      }
      return {
        error: known
          ? `switch hold unreadable (${why}); the ${known.size} hold(s) from this pass's last good read ` +
            `still applied, any newer ones did not`
          : `switch hold unreadable (${why}); no earlier read in this pass, so no hold applied`,
      };
    }
  }

  /**
   * Move one module's switch in this host's own scope DO, and release the claims the move is
   * known to survive. The claims are read BEFORE the move (S0). A claim in S0 that was already
   * `armed` had its rewind armed before the move started, and a Durable Object has one live
   * instance at a time. So the instance that applied the move is either the doomed one (its
   * write is discarded: keep the claim) or one started after it, on the restored storage (the
   * write persists: release). A claim still `pending` in S0 may belong to a rewind that has not
   * armed yet, which would discard this move too: keep it, unless it is older than
   * `SWITCH_HOLD_PENDING_MAX_MS`. A claim created after S0 is never touched.
   *
   * An ON releases every claim in S0, surviving or not. A claim exists to keep off a module the
   * operator had off, and ON is their newer word: the directory records it before the move. If
   * the ON itself is discarded by a rewind, the scope comes back as the bookmark had it, and a
   * claim would then keep the module off while the directory and the status read both say ON.
   * The same call tombstones the module on the hold object (`switchHoldOn`), after the move: a
   * rewind that read the switch before this ON cannot claim the module from that read afterwards
   * (#1839). The release still covers only S0: a row a stale read inserted between S0 and the
   * tombstone, into a claim that did not hold the module at S0, stays. That window is a few calls,
   * and it errs toward OFF, until the next surviving move of the switch.
   *
   * An OFF that changed the switch JOINS the claims it would not survive (#1839): each claim in S0
   * or S1 (below) that is still pending (inside the bound), or armed with this move's instance as
   * its doomed one. Those are exactly the rewinds whose restart discards this OFF, and each of them captured
   * the module ON. The row takes the claim's state (`switchHoldJoin`, which never recreates a claim
   * with no rows left) and is stamped on the hold object's clock, and
   * a pending claim's rewind then waits for it to be a full settle old (`rewindHolding`). The
   * candidates are read twice, in S0 and again after the move (S1), so a claim written while
   * this move was queued is joined too. Both reads are scope-wide; S1 is taken only by an OFF
   * that changed the switch.
   *
   * A failed claims read does not stop the move. It is thrown after it, and the caller treats
   * that as a failed move, with the claims kept, which errs toward OFF. A failed join is thrown
   * the same way.
   *
   * An OFF then an ON of one module, milliseconds apart, can interleave so the ON's release reads
   * its claims before the OFF's join lands. The joined row then holds the module the operator just
   * turned ON, until the next surviving move of that switch releases it (another ON does).
   */
  private async switchInScope(
    kind: SwitchKind,
    scopeId: ScopeId,
    key: string,
    to: 'on' | 'off',
    at: string,
    tenantHeld = false,
    /** #2045: the switch call's fence; see `SWITCH_FENCES_DDL`. */
    fence?: string,
    /** The platform's own route reaches the scope by the name its supervisor holds to a signature. */
    platformCall = false,
  ): Promise<SwitchOutcome> {
    // #2029: a peer's claims live beside the modules', under its own hold key.
    const holdKey = holdKeyOf(kind, key);
    let scopeClaims: SwitchHoldClaim[] | undefined;
    let readError: unknown;
    try {
      scopeClaims = await this.switchHoldsStub().switchHoldClaims(scopeId);
    } catch (err) {
      readError = err;
    }
    const stub = this.scopeStub(scopeId);
    const { instance, ...outcome } = await (kind === 'system'
      ? (platformCall ? stub.switchSystemSchedulesPlatform(key, scopeId, to, at, tenantHeld, fence) : stub.switchSystemSchedules(key, scopeId, to, at, tenantHeld, fence))
      : stub.switchPeer(key, scopeId, to, at, tenantHeld, fence));
    if (!scopeClaims) throw readError;
    // #2045: a move the fence refused wrote nothing, so it is known to survive nothing and to
    // release nothing; the newer call that superseded it did whatever the hold needed.
    if (outcome.superseded) return outcome;
    const now = Date.now();
    const pendingLive = (c: SwitchHoldClaim) => c.state === 'pending' && now - Date.parse(c.heldAt) <= SWITCH_HOLD_PENDING_MAX_MS;
    const before = scopeClaims.filter((c) => c.moduleId === holdKey);
    if (to === 'on') {
      // Every ON, claims or not: its tombstone is what keeps a rewind's stale read from claiming
      // the module after this (#1839).
      this.holdSnapshot = null;
      await this.switchHoldsStub().switchHoldOn(scopeId, holdKey, before.map((c) => c.claimId));
    } else if (outcome.held && before.length > 0) {
      const survived = before.filter((c) => !pendingLive(c) && c.doomed !== instance);
      if (survived.length > 0) {
        this.holdSnapshot = null;
        await this.switchHoldsStub().switchHoldRelease(scopeId, holdKey, survived.map((c) => c.claimId));
      }
    }
    if (to === 'off' && outcome.changed) {
      // S1, read after the move: a claim written while this move was queued behind the capture
      // is in S1 only. S0 still counts: a claim pending in S0 may have armed with another
      // instance by S1, and this move may have landed before that arm.
      const after = await this.switchHoldsStub().switchHoldClaims(scopeId);
      const joins = new Set(
        [...scopeClaims, ...after].filter((c) => pendingLive(c) || c.doomed === instance).map((c) => c.claimId),
      );
      if (joins.size > 0) {
        this.holdSnapshot = null;
        await this.switchHoldsStub().switchHoldJoin(scopeId, holdKey, [...joins]);
      }
    }
    return outcome;
  }

  /**
   * Rewind one scope, claiming what it has switched off, and what an earlier rewind still holds on
   * it. The OFF modules are read and claimed BEFORE the rewind, while this storage still holds
   * them, and the rewind then waits until every row of its claim is `SWITCH_HOLD_SETTLE_MS` old
   * (`settleClaim`). Its claim is `armed` once the rewind arms, naming the doomed
   * instance. Only a DEFINITE refusal drops the claim, and only this rewind's own. Any other throw
   * may come after the DO armed the bookmark, so the claim is armed on what a probe finds: the
   * serving instance if it armed, else none. A probe that fails leaves the claim pending, and
   * `SWITCH_HOLD_PENDING_MAX_MS` bounds that.
   *
   * With nothing to claim, the rewind neither claims nor settles. An OFF that lands between that
   * status read and the arm (a few calls) is then NOT held at all: the rewound scope runs that
   * module until the next reconcile re-asserts the switch, #1819's gap for those milliseconds.
   * Closing it would make every rewind claim and settle, 3 s on each, to cover a few calls.
   */
  private async rewindHolding(
    scopeId: ScopeId,
    rewind: () => Promise<{ rewindingTo: string; instance?: string }>,
  ): Promise<{ rewindingTo: string }> {
    const holds = this.switchHoldsStub();
    // What this rewind must keep off: what the storage has off, AND what an earlier rewind still
    // holds here. A module held by an earlier rewind is ON in this storage (that is why it is
    // held), so the storage alone would give this rewind no claim on it. Then a re-assert that
    // lands on the instance THIS rewind dooms would release the earlier claim, and this
    // rewind's restart would discard the re-assert's write.
    // The token first: an ON that moves after these reads tombstones its module past it (#1839).
    const token = await holds.switchHoldToken();
    const [offInStorage, held] = await Promise.all([this.offInStorage(scopeId), holds.switchHoldsAll()]);
    const off = [...new Set([...offInStorage, ...held.filter((h) => h.scopeId === scopeId).map((h) => h.moduleId)])];
    if (off.length === 0) return { rewindingTo: (await rewind()).rewindingTo };
    const claimId = ulid();
    await holds.switchHoldClaim(scopeId, off, claimId, token);
    this.holdSnapshot = null;
    try {
      await this.settleClaim(holds, scopeId, claimId);
    } catch (err) {
      // Nothing was asked to arm: this rewind never happens, and what it claimed stays in storage.
      await holds.switchHoldDrop(scopeId, claimId).catch(() => undefined);
      throw err;
    }
    let result: { rewindingTo: string; instance?: string };
    try {
      result = await rewind();
    } catch (err) {
      if (isRewindRefusal(err)) {
        await holds.switchHoldDrop(scopeId, claimId).catch(() => undefined);
      } else {
        const probe = await this.scopeStub(scopeId)
          .rewindProbe()
          .catch(() => undefined);
        if (probe) await holds.switchHoldArm(scopeId, claimId, probe.armed ? probe.instance : null).catch(() => undefined);
      }
      throw err;
    }
    await holds.switchHoldArm(scopeId, claimId, result.instance ?? null).catch(() => undefined);
    return { rewindingTo: result.rewindingTo };
  }

  /**
   * The subjects this scope's own storage has switched off, as a rewind reads them before it arms:
   * its modules, and (#2029) its peers, each by its hold key (`holdKeyOf`).
   */
  private async offInStorage(scopeId: ScopeId): Promise<string[]> {
    const [modules, peers] = await Promise.all([
      this.scopeStub(scopeId).systemGrantsStatus().then((rows) => systemScheduleEntry.array().parse(rows)),
      this.scopeStub(scopeId).peerGrantsStatus().then((rows) => peerGrantsEntry.array().parse(rows)),
    ]);
    return [
      ...modules.filter((e) => e.schedules === 'off').map((e) => holdKeyOf('system', e.moduleId)),
      ...peers.filter((e) => e.calls === 'off').map((e) => holdKeyOf('peer', e.vertical)),
    ];
  }

  /**
   * #1839: wait until every row of this rewind's claim is `SWITCH_HOLD_SETTLE_MS` old. The settle
   * argument holds per row: a row younger than that when the rewound storage exists can be missed
   * by a pass whose hold snapshot was read just before it. So after the settle, each round reads
   * the scope's OFF modules again and claims them (an OFF that landed after the capture, in storage
   * this rewind discards), then asks the hold object how old the claim's youngest row is, joined
   * rows (`switchInScope`) included. The age is measured on the hold object's clock, the same one
   * that stamped the row; this host only sleeps the difference. Each status read is preceded by a
   * token read, so a module an operator turned ON after that read is not claimed from it
   * (`switchHoldClaim`).
   *
   * Bounded at `SWITCH_HOLD_EXTRA_WAITS` more waits: past that, the rewind is REFUSED, with the
   * refusal prefix. Nothing was asked to arm, so `rewindHolding` drops only this claim, and every
   * OFF pulled meanwhile stays in the scope's own storage. The owner retries, and the retry's
   * capture reads them all. Arming instead would leave a row younger than the settle, whose module
   * a pass with a snapshot read shortly before that row could run once on the rewound storage.
   *
   * What remains: an OFF whose join lands after the last age read and before the arm (a few calls),
   * or on the doomed instance in the moment between the arm and its restart. It is claimed, but by
   * a row younger than the settle: that module can run once, in a pass whose hold snapshot was read
   * in the `SWITCH_HOLD_SNAPSHOT_MS` before the row, until that snapshot expires. If the claim has
   * no rows by then, the OFF has nothing to join (`switchHoldJoin`), and in that same moment it is
   * not held at all. That happens when an ON emptied the claim, and also when a tombstone refused
   * every module the capture read, so the capture wrote no rows. An OFF before the last re-read is
   * claimed by the re-read.
   */
  private async settleClaim(holds: ScopeStubRpc, scopeId: ScopeId, claimId: string): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, this.holdSettleMs));
    for (let waits = 0; ; waits++) {
      const token = await holds.switchHoldToken();
      const off = await this.offInStorage(scopeId);
      if (off.length > 0) {
        await holds.switchHoldClaim(scopeId, off, claimId, token);
        this.holdSnapshot = null;
      }
      const youngest = await holds.switchHoldYoungestMs(scopeId, claimId);
      if (youngest === null || youngest >= this.holdSettleMs) return;
      if (waits === SWITCH_HOLD_EXTRA_WAITS) {
        throw new Error(
          `${REWIND_REFUSED}schedule switches kept being pulled off while this rewind waited for them to ` +
            `settle (${waits} extra waits); nothing was rewound, and those switches stay off. Retry the rewind`,
        );
      }
      // Never longer than one settle, even if the hold object's clock moved back under a restart.
      await new Promise((resolve) => setTimeout(resolve, this.holdSettleMs - Math.max(0, youngest)));
    }
  }

  // -- live reads (#938): the door ------------------------------------------
  // The coordinator's half of the live-read path. It decides two things and no more:
  // whether this CONNECTION can carry a push at all, and who is asking. What a
  // subscriber may then be told is decided in the scope DO, per event, per frame.

  /**
   * Subscribe a principal to this scope's changes — `ScopeHost.liveReads`.
   *
   * Present on this host and declared `never` on `SqliteScopeHost`: a live read needs
   * something that outlives a request and can be woken when an event lands, and on
   * Cloudflare that is the scope's own Durable Object. The seam's full reasoning is on
   * the contract (`ScopeHost.liveReads`), beside the `clock?: never` precedent it
   * mirrors.
   *
   * **Two kinds of refusal, and they are deliberately different shapes.** A request
   * that cannot carry a socket is answered with a `Response` (426, 501) — that is a
   * fact about the connection, addressed to the client. A scope that must not be
   * reached at all THROWS, exactly as `getScope` and the attachment door do, because
   * it is the same refusal an ordinary read of that scope would get and it should not
   * arrive as a different class of answer just because the caller asked for a socket.
   */
  readonly liveReads: LiveReadSurface<Request, Response> = {
    subscribe: async ({ tenantId, scopeId, principal, request, within, expiresAt }) => {
      // Decided before anything else, and thrown: a `within` that is neither a plain
      // EntityRef nor a value `vouchedWithin` built is a caller bug, and the two ways of
      // guessing at it both open a feed wider than was asked for (#1853).
      const narrowed = liveWithinOf(within);
      // The same for an expiry that is not an instant: read as "none", it would keep the
      // socket open past the session it was meant to end with (#938).
      const expires = expiresAt === undefined ? undefined : liveInstant(expiresAt);
      if (expiresAt !== undefined && !expires) {
        throw substratError('validation_failed', 'live reads: `expiresAt` must be an ISO 8601 instant');
      }
      if (!isUpgradeRequest(request)) {
        return liveRefusalStatus(426, 'live reads are a WebSocket surface', 'not-an-upgrade');
      }
      /**
       * The orange-to-orange refusal (#938).
       *
       * Cloudflare does not carry WebSockets across an O2O hop — the customer's own
       * proxied zone in front of ours — so an upgrade offered here would fail
       * somewhere the vertical cannot see, and the client would be left holding a
       * socket that never delivers. Refused at the door instead, with a reason the
       * client can read, so the fallback to polling is a thing it KNOWS it is doing
       * rather than a silence it has to infer.
       *
       * Per request, never per hostname: whether a tenant is O2O is decided by the
       * tenant's own DNS, which is theirs to change without telling us. Anything
       * cached would be a fact with an invisible expiry date; this header is correct
       * on the request after they change it.
       *
       * 501, not 426: 426 means "upgrade and try again", and trying again is exactly
       * what will not work. This connection cannot carry the thing that was asked for.
       */
      if (isOrangeToOrange(request)) {
        return liveRefusalStatus(
          501,
          'live reads are not available over this connection — the request arrived ' +
            'through a proxied customer zone, which does not carry WebSockets. Poll instead.',
          'poll',
        );
      }
      /**
       * The same fail-closed lifecycle gate + lazy migration every other door takes
       * (`getScope`, `attachments`; control-plane.md §4.1/§4.2, K-3).
       *
       * A subscription is a new way INTO a scope, and the permission filter downstream
       * answers a different question: it decides what a subscriber may see, not whether
       * this scope should be reachable at all. Without this, an unknown, cross-tenant,
       * suspended or archiving scope could still be addressed and handed a 101 — a
       * scope that refuses every ordinary read while quietly holding an open socket.
       *
       * On a CP-less vertical, `validateScopeAccess` is a no-op on the null control
       * plane, and `assertLive` reads the lifecycle the platform delivered to the
       * scope's own storage instead (#1713).
       *
       * `migrateAndRecord`, not the DO's own `ensureMigrations`: the DO migrates
       * itself when the socket opens either way, but only this reports the applied
       * count to the directory — so a scope whose first contact after a deploy is a
       * subscription does not go dark in the migration fleet view.
       */
      await this.assertLive(tenantId, scopeId, 'subscribe');
      await this.migrateAndRecord(tenantId, scopeId);
      // Asserted, not carried through from the client: the principal is the
      // vertical's own resolution of its session, and the tenant and scope are the
      // node the router resolved. Every inbound copy is replaced, for the reason the
      // router strips `x-substrat-*` before setting its own.
      const headers = new Headers(request.headers);
      headers.set(LIVE_PRINCIPAL_HEADER, principal);
      headers.set(LIVE_TENANT_HEADER, tenantId);
      headers.set(LIVE_SCOPE_HEADER, scopeId);
      if (narrowed) headers.set(LIVE_WITHIN_HEADER, encodeLiveWithin(narrowed));
      else headers.delete(LIVE_WITHIN_HEADER);
      if (expires) headers.set(LIVE_EXPIRES_HEADER, expires);
      else headers.delete(LIVE_EXPIRES_HEADER);
      const forwarded = new Request(
        new URL(LIVE_SUBSCRIBE_PATH, 'https://scope.substrat.internal'),
        // `new Request(url, { …, headers })` rather than `new Request(request, …)`:
        // the DO is addressed by its own path, not the client's, and the upgrade
        // headers that matter travel in `headers` above. Verified in workerd — a
        // reconstructed request keeps `Upgrade`, `Connection` and the
        // `Sec-WebSocket-*` pair, which is what makes the router's own
        // strip-and-assert safe on this path too.
        { method: 'GET', headers },
      );
      // Through `scopeStub`, deliberately, rather than a second `idFromName` here:
      // that method's own comment says the id derivation is milestone-one and that
      // production will mint per-jurisdiction ids from the directory. A copy of the
      // derivation would keep compiling on the day it changes and address a DIFFERENT
      // object — a subscriber watching an empty scope while its writes land elsewhere.
      // `ScopeStubRpc` describes the RPC methods and not `fetch`, which every stub has;
      // the cast widens the view of one object, it does not mint a second one.
      const stub = this.scopeStub(scopeId) as unknown as {
        fetch(request: Request): Promise<Response>;
      };
      return stub.fetch(forwarded);
    },
  };

  /**
   * The signal socket of `GET /api/reads` for one person (#4361 row 6, RFC live-client §4): the same
   * gates as `liveReads.subscribe`, then the object's own door. A read whose module needs an
   * entitlement the tenant does not hold is left off the table, as the batch refuses it here; the
   * object checks its own projection of the rest on every run, as it does for an ask.
   */
  private async watchReads(
    request: Request,
    table: ReadTable,
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    verifiedEmail: string | null,
  ): Promise<Response> {
    if (!isUpgradeRequest(request)) return liveRefusalStatus(426, 'signals for reads are a WebSocket surface', 'not-an-upgrade');
    if (isOrangeToOrange(request)) {
      return liveRefusalStatus(501, 'signals for reads cannot cross a proxied customer zone; poll instead', 'poll');
    }
    await this.assertLive(tenantId, scopeId, 'subscribe');
    await this.migrateAndRecord(tenantId, scopeId);
    const held = new Map<string, boolean>();
    const shapes: Record<string, ReadShape> = {};
    for (const [operation, shape] of Object.entries(readTableSchema.parse(table))) {
      const { entitlement: _fromApp, ...rest } = shape;
      const key = requiredEntitlementFor(operation, this.operationEntitlement.get(operation), undefined);
      if (key !== undefined) {
        if (!held.has(key)) held.set(key, await this.holdsEntitlement(tenantId, key));
        if (!held.get(key)) continue;
      }
      shapes[operation] = { ...rest, ...(key === undefined ? {} : { entitlement: key }) };
    }
    const headers = new Headers(request.headers);
    headers.set(LIVE_PRINCIPAL_HEADER, principal);
    headers.set(LIVE_TENANT_HEADER, tenantId);
    headers.set(LIVE_SCOPE_HEADER, scopeId);
    headers.set(READS_TABLE_HEADER, toHeaderText(JSON.stringify(shapes)));
    if (verifiedEmail !== null) headers.set(READS_EMAIL_HEADER, toHeaderText(verifiedEmail));
    else headers.delete(READS_EMAIL_HEADER);
    for (const name of [LIVE_WITHIN_HEADER, LIVE_EXPIRES_HEADER]) headers.delete(name);
    const stub = this.scopeStub(scopeId) as unknown as { fetch(request: Request): Promise<Response> };
    return stub.fetch(new Request(new URL(READS_SOCKET_PATH, 'https://scope.substrat.internal'), { method: 'GET', headers }));
  }

  // -- scope-local projection (docs/architecture/scope-local-permissions.md, Phase 2) --
  // The write side of the local reader (Phase 1): after any tenant-level change,
  // the coordinator PROJECTS the tenant's current roles + tenant-level tuples into
  // its scopes, which then evaluate permissions from their own storage. Cost moves
  // from the request hot path (every check) to the admin write path (rare).

  /** The tenant's current roles + tenant-level tuples + entitlements + identity links, in the
   *  shape the ScopeDO stores. Entitlements (#304) ride the same projection so a hosted scope
   *  reads plan/quota/expiry locally; expiry is applied at READ (in the scope), so the full list
   *  is carried. Identity links (#406) ride it too, so a scope resolves logins locally. */
  private async tenantProjection(
    tenantId: TenantId,
  ): Promise<{
    roles: { role_key: string; permissions: string; source: string; holder?: 'person' | 'system' | null }[];
    tuples: { subject: string; relation: string; object: string; expires_at: string | null; revoked_at: string | null }[];
    entitlements: { entitlement_key: string; expires_at: string | null; quota: number | null; plan: string | null }[];
    identities: { provider: string; external_id: string; principal_id: string; scope_id: string | null }[];
  }> {
    const [roleRows, tuples, entitlementRows, identities] = await Promise.all([
      this.cp.listRoles({ tenantId }),
      this.cp.dumpTenantTuples(tenantId),
      this.cp.listEntitlements(tenantId),
      this.cp.dumpTenantIdentities(tenantId),
    ]);
    return {
      roles: roleRows.map((r) => ({ role_key: r.role_key, permissions: r.permissions, source: r.source, holder: r.holder })),
      tuples,
      entitlements: entitlementRows.map((e) => ({
        entitlement_key: e.entitlement_key,
        expires_at: e.expires_at,
        quota: e.quota,
        plan: e.plan,
      })),
      identities,
    };
  }

  /**
   * The public sealing keys a scope of THIS vertical may seal to (#687), in the shape
   * the ScopeDO stores.
   *
   * Per (tenant, vertical) rather than per tenant, unlike everything else in the
   * projection: a connection is keyed (tenant, vertical, provider) because a vertical
   * is a blast-radius boundary (D-30), so projecting another vertical's key would hand
   * this scope a write channel into a credential it may not reach. `[]` for a scope
   * bound to no vertical — which then seals to nothing, the fail-closed direction.
   */
  private async connectionKeyRows(
    tenantId: TenantId,
    vertical: string | null | undefined,
    scopeId?: ScopeId,
  ): Promise<{ connection_id: string; provider: string; key_id: string; public_key: string }[]> {
    if (!vertical) return [];
    const keys = await this.admin.connectionSealingKeys(tenantId, vertical, scopeId);
    return keys.map((k) => ({
      connection_id: k.connectionId,
      provider: k.provider,
      key_id: k.keyId,
      public_key: k.publicKey,
    }));
  }

  /**
   * Whether a scope of `vertical` is this host's to project into (`projectsVerticals`). Both
   * callers pass the vertical from the directory's own row (`listScopes`, `getScopeRecord`).
   */
  private projectsInto(vertical: string | null): boolean {
    return this.projectsVerticals === undefined || (vertical !== null && this.projectsVerticals.has(vertical));
  }

  /**
   * Run one projection and write a line when it does not land. The write it follows has already
   * committed, and the failure reaches only whoever made it: as a 409 no worker logs, or as a delivery
   * the executor retries and then finds in place, without projecting again. Until the next projection
   * the scope decides on its older copy, a revoked role included, so the failure is said here, where
   * every path passes, and then thrown as before.
   *
   * Ids and error codes only, never the message: a store's refusal can quote the row it refused, and
   * a projection carries people's logins. `failed` is the scopes `run` named before it threw, and
   * empty when it threw before reaching one; a `code` is null for a throw the platform did not write.
   */
  private async projecting(tenantId: TenantId, run: (failed: { scopeId: ScopeId; code: string | null }[]) => Promise<void>): Promise<void> {
    const failed: { scopeId: ScopeId; code: string | null }[] = [];
    try {
      await run(failed);
    } catch (err) {
      console.error(JSON.stringify({ event: 'substrat.projection-failed', tenantId, code: errorCodeOf(err) ?? null, failed }));
      throw err;
    }
  }

  /** Project the tenant's current state into ONE scope + flip it to local. */
  private async projectScope(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    if (!this.scopeLocalPermissions) return;
    // The directory decides which tenant this scope belongs to (#1738): the scope's first
    // projection pins its `provisioned_for` receipt, so a tenant taken from a request rather
    // than from the record must not reach `applyProjection` — it would pin the wrong one for
    // good. Read first, so a pair the directory does not hold writes nothing.
    const scope = await this.cp.getScopeRecord(tenantId, scopeId);
    if (!scope) throw unknownScopeForTenant(tenantId, scopeId);
    if (!this.projectsInto(scope.vertical)) return;
    await this.projecting(tenantId, async (failed) => {
      const { roles, tuples, entitlements, identities } = await this.tenantProjection(tenantId);
      const connectionKeys = await this.connectionKeyRows(tenantId, scope.vertical, scopeId);
      try {
        unwrapReply(await this.scopeStub(scopeId).applyProjectionReply(
          tenantId,
          roles,
          tuples,
          entitlements,
          undefined,
          identities,
          connectionKeys,
        ));
      } catch (err) {
        failed.push({ scopeId, code: errorCodeOf(err) ?? null });
        throw err;
      }
    });
  }

  /**
   * Fan the tenant's current state out into ALL its scopes — called after any
   * tenant-level write so every projected scope converges. A dropped fan-out is
   * repaired by `reconcileTenantProjection` (the reconciliation sweep, §5/§9).
   */
  private async fanOut(tenantId: TenantId): Promise<void> {
    if (!this.scopeLocalPermissions) return;
    await this.projecting(tenantId, async (refused) => {
      const { roles, tuples, entitlements, identities } = await this.tenantProjection(tenantId);
      // Only scopes that can still EVALUATE a permission. Unfiltered, this projected
      // into `archived` and `reaped` rows too — and a reaped scope's storage was
      // deliberately `deleteAll()`d ("the bytes are gone, so there is no restore",
      // tenancy.ts), so writing a projection into its DO recreated storage for a scope
      // the platform believes dead. Silent, unbounded in the number of apps a tenant
      // has ever archived, and paid for on every membership change.
      //
      // `provisioning` is included: a scope mid-provision pulls the projection itself
      // at creation, and including it costs one idempotent write while excluding it
      // could race that pull. `suspended` is included because suspension is reversible
      // and a suspended scope must not come back with a stale projection.
      // Only scopes that can still EVALUATE a permission. Unfiltered, this projected
      // into `archived` and `reaped` rows too — and a reaped scope's storage was
      // deliberately `deleteAll()`d ("the bytes are gone, so there is no restore",
      // tenancy.ts), so writing a projection into its DO recreated storage for a scope
      // the platform believes dead. Silent, unbounded in the number of apps a tenant
      // has ever archived, and paid for on every membership change.
      //
      // `provisioning` is included: a scope mid-provision pulls the projection itself
      // at creation, and including it costs one idempotent write while excluding it
      // could race that pull. `suspended` is included because suspension is reversible
      // and a suspended scope must not come back with a stale projection.
      const scopes = (
        await this.cp.listScopes({
          tenantId,
          status: ['provisioning', 'active', 'suspended'],
        })
      ).filter((s) => this.projectsInto(s.vertical));
      // #687: connection keys are per (tenant, vertical), so they are resolved per scope
      // rather than once for the tenant — memoized, because a fan-out over twenty scopes
      // of one vertical must not mint or re-read twenty times.
      const keysByVertical = new Map<
        string,
        Promise<{ connection_id: string; provider: string; key_id: string; public_key: string }[]>
      >();
      // allSettled, not all (#1738): a scope that refuses (its `provisioned_for` receipt names
      // another tenant) must not stop its siblings converging, or one bad scope would freeze every
      // revoke for the tenant's healthy ones. The failure is still loud, after the rest have landed.
      const settled = await Promise.allSettled(
        scopes.map(async (s) => {
          const vertical = s.vertical ?? '';
          // #3530 step 6: a scope that is no install may be a named environment's, given connections of
          // its own, which seals to those: asked for itself, never shared with the vertical's installs.
          const primary = isPrimaryScopeRow(s as { kind: string | null; forked_from: string | null });
          const memo = primary ? vertical : `${vertical}\u0000${s.scope_id}`;
          if (!keysByVertical.has(memo)) {
            keysByVertical.set(memo, this.connectionKeyRows(tenantId, s.vertical, primary ? undefined : (s.scope_id as ScopeId)));
          }
          unwrapReply(await this.scopeStub(s.scope_id as ScopeId).applyProjectionReply(
            tenantId,
            roles,
            tuples,
            entitlements,
            undefined,
            identities,
            await keysByVertical.get(memo),
          ));
        }),
      );
      const failed = settled.flatMap((r, i) => (r.status === 'rejected' ? [{ scope: scopes[i]!.scope_id, reason: r.reason as unknown }] : []));
      if (failed.length === 0) return;
      refused.push(...failed.map((f) => ({ scopeId: f.scope as ScopeId, code: errorCodeOf(f.reason) ?? null })));
      // One aggregated error, so the caller learns which scopes did not converge and that the
      // rest did.
      const named = failed.map((f) => `${f.scope}: ${f.reason instanceof Error ? f.reason.message : String(f.reason)}`).join('; ');
      throw substratError(
        'conflict',
        `projection reached ${scopes.length - failed.length} of ${scopes.length} scopes of tenant ${tenantId}; not converged — ${named}`,
      );
    });
  }

  /**
   * Re-project a tenant's full state into every one of its scopes — the
   * reconciliation sweep + the back-fill for scopes provisioned before the flag was
   * on (scope-local-permissions.md §8/§9). Idempotent: a full replace that converges
   * whatever the prior projection was. Safe to run on a schedule or on demand.
   */
  async reconcileTenantProjection(tenantId: TenantId): Promise<void> {
    await this.fanOut(tenantId);
  }

  /**
   * Provision a scope WITHOUT a control plane (scope-local-permissions.md Phase 3) —
   * the entry a CP-less vertical's `/internal/provision` calls. The shared control
   * plane already owns this scope's directory row + entitlements (the dashboard wrote
   * them before calling the vertical); here the vertical sets up only the scope's OWN
   * state: migrate its modules, project the vertical's role definitions locally, project
   * the tenant's entitlements so the scope can read plan/quota/expiry at request time
   * (#304), grant the owner a role at scope level, and make the scope evaluate permissions
   * from its own storage. No tenant-level tuples, no control plane.
   */
  async provisionScopeLocal(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    owner: PrincipalId;
    /** The vertical's role definitions (projected so the local checker can expand them). */
    roles: RoleDefinition[];
    /**
     * Which role the owner is assigned, at SCOPE level: the app's one owner role. A scope type that
     * declares its own `ownerRole` (#3962) is seated in that instead.
     */
    ownerRoleKey: string;
    /** The tenant's entitlements, passed by the platform at provision (#304) — projected so
     *  the scope's per-operation gate + `ctx.entitlement` read them locally. Absent ⇒ none
     *  projected (the gate then fails closed for any gated operation until a projection lands). */
    entitlements?: EntitlementGrant[];
    /** The tenant's identity links, passed by the platform at provision (#406) — projected so
     *  the vertical's auth adapter resolves `(provider, externalId) → principal` from the
     *  scope's own storage (`resolveIdentityLocal`). Absent ⇒ untouched, so a provision path
     *  predating #406 never wipes links a fan-out or reconcile already delivered. */
    identityLinks?: ProjectedIdentityLink[];
    /** The tenant's connection grants for THIS scope (#592), gathered by the platform from
     *  the directory (tenant-wide rows materialized per scope) and written as the
     *  `connection:<id>` tuples `connectorInvokeLocal`'s permission check reads — the same
     *  tuple `connectorGrantLocal` writes at grant time, now also delivered at
     *  provision/reconcile so a scope provisioned AFTER `grantToConnection` holds it too.
     *  Additive like the owner grant; a revoked connection's grants simply stop being
     *  delivered, and every delegated call re-passes the platform's live-connection gate
     *  first, so a stale tuple cannot act. */
    connectionGrants?: ProjectedConnectionGrant[];
    /** #4857: the tenant's connection grants for THIS scope narrowed to one entity each, seated on
     *  that entity. Apart from `connectionGrants` so a deployment built before it ignores them,
     *  rather than dropping the entity and seating the key scope-wide. */
    connectionEntityGrants?: ProjectedConnectionGrant[];
    /** Live connections' PUBLIC sealing keys for this tenant's vertical (#687), gathered by
     *  the platform and projected so module code can `ctx.sealToConnection` — the channel a
     *  CP-less vertical uses to hand a connector a value the spine must not hold in the
     *  clear. Only ever public halves. Absent ⇒ untouched, so a provision path predating
     *  #687 never wipes keys a reconcile already delivered. */
    connectionKeys?: ProjectedConnectionKey[];
    /** The modules the directory records switched OFF on this scope (#1742), gathered by the
     *  platform from its record. Switched off again right after the seat, in the same DO unit,
     *  so a wiped scope's re-seated `system:` grants never run — not even once, before the
     *  platform's own re-assert arrives. Applies to THIS scope only, and only turns off. Absent
     *  ⇒ nothing is switched here, and the platform's re-assert after the call does it. */
    switchedOff?: readonly ModuleId[];
    /** #1823: of `switchedOff`, the modules held on this scope only by a tenant-level grant,
     *  which this deployment has no directory to read. Held for the in-unit OFF all the same. */
    tenantHeld?: readonly ModuleId[];
    /** #2029: the peers the directory records OFF here, and those held only by a tenant grant. */
    switchedOffPeers?: readonly string[];
    tenantHeldPeers?: readonly string[];
    /** #2045: each recorded-off subject's fence, by tuple subject. */
    switchFences?: Readonly<Record<string, string>>;
    /** #2993 part 3: the scope's type, as the platform's directory records it. Fixed at the scope's
     *  first provision and judged by the scope class's declared types; absent keeps the recorded one
     *  (`home` for a scope that has none), so a reconcile never names it. */
    scopeType?: string;
    /** #2995 (K-64): the scope's parent, when the platform provisions it as a child. Fixed once in the
     *  scope's own storage, after its type and before anything migrates; absent keeps the one held,
     *  so a reconcile never names it. A store provisioned without a parent is refused one later. */
    parentScopeId?: ScopeId;
    /** #2071: the declared entity-grant shapes, as the platform's reconcile sends them from the
     *  reached version's reviewed registry. Only a shape declared `bootstrap: true` is reconciled;
     *  a sharing one is skipped. Each holder is topped up to the shape as it is now, after the
     *  seat, in bounded passes. Never a revoked key; a key is taken back only when the shape
     *  declares it `retired` (#2082). Absent ⇒ no reconcile. */
    entityGrants?: readonly EntityGrantShape[];
    /** App contracts step 5b: the directory's live contract bindings to THIS scope, as the platform
     *  read them (`HostAdmin.contractBindingsTo`). Applied after the seat in their own unit: each
     *  listed install's bound marker is written (a tombstoned one revived, since the directory is
     *  the record), every live marker not listed is tombstoned, and each bound contract's offered
     *  keys are seated with `seatScopeTuple`. Absent ⇒ the markers are left as they are, so a
     *  platform predating step 5b never unbinds anything. */
    contractBindings?: readonly ContractBindingTo[];
  }): Promise<{
    /** #2993 part 3: the type the scope holds, when the call named one or it is not `home` (#4137). */
    scopeType?: string;
    /** #2995: the parent the scope holds, whether or not the call named it (#4137). Absent: it has none. */
    parentScopeId?: string;
    switchedOff?: SwitchedOff[];
    /** #2185: when `entityGrants` were reconciled, how many shapes' retirements this reconcile
     *  left open (`SHAPE_RETIRE_CONFIRMS_MAX`); 0 when every one finished. Absent when none ran. */
    retirementsLeftOpen?: number;
    /** #2184: when `entityGrants` were reconciled, every type this scope has ever bound
     *  (`shape-bound`, sticky), sorted. Absent when none ran, or from a ScopeDO that predates it. */
    boundShapeTypes?: string[];
    /** #2430: delivered connection grants not seated because they name a reserved key; absent when none. */
    skippedConnectionGrants?: SkippedConnectionGrant[];
    /** App contracts step 5b: with `contractBindings`, the markers written new and tombstoned. */
    contractBindings?: ContractBindingsApplied;
  }> {
    const carry = recordedOffFromWire(input);
    await this.placeNewScope(input.scopeId);
    // #2993 part 3: first, before anything can migrate the scope: its first pass must lay down only
    // its type's tables. A refused type writes nothing. A host and a call that name no type ask nothing.
    const scopeType = await this.scopeTypeAt(input.scopeId, input.scopeType);
    // #3962: the owner is seated in the role the scope's type declares for its owner, or else the
    // app's one owner role. When that one belongs to another type, carry on with the projections and
    // omit the seat. Existing seats stay in place.
    const ownerRoleKey = ownerRoleOfScopeType(this.scopeTypePlan, scopeType, input.ownerRoleKey);
    const ownerRoleApplies = !this.scopeTypePlan.declared || this.scopeTypePlan.roles.get(scopeType)?.has(ownerRoleKey) === true;
    // #2995: then its parent, also before anything migrates. Judged against the store, which holds the
    // link the first provision fixed; whether the parent may hold this child is the directory's call.
    // #4137: a scope of another type than `home` is asked for the one it holds, so a reconcile, which
    // names none, can say which child it ran for. Asking fixes nothing: only a named parent is written.
    const parentScopeId = input.parentScopeId === undefined && scopeType === HOME_SCOPE_TYPE
      ? undefined
      : unwrapReply(await this.scopeStub(input.scopeId).fixScopeParentReply(input.parentScopeId, input.scopeId));
    // #2430: refused before anything is written, rather than at the top-up after the projection.
    if (input.entityGrants) await this.refuseReservedShapes(input.entityGrants, input.scopeId);
    // #2447: the role set this provision defines, and the owner's seat in it — a person's seat, so
    // the person's door — are judged before anything is written. A refusal fails the provision and
    // writes nothing, so a seat a reconcile would have re-asserted is left exactly as it is.
    const reserved = await this.refuseReservedRoleSet(input.roles, input.tenantId, input.scopeId);
    const ownerRole = input.roles.find((r) => r.key === ownerRoleKey);
    const ownerRefusal = ownerRoleApplies && ownerRole ? reservedRoleRefusal(ownerRole, reserved, 'person') : null;
    if (ownerRefusal) throw substratError('forbidden', `the owner's seat: ${ownerRefusal}`);
    const connections = await this.seatableConnectionGrants(input.tenantId, input.scopeId, deliveredConnectionGrants(input));
    const services = await this.servicePrincipals?.(input.tenantId, input.scopeId);
    await this.migrateAndRecord(input.tenantId, input.scopeId); // create the module tables (setMigrationState no-ops on a null CP)
    // #2531: judged again in the projection's own unit, on the roles and seats the scope holds as it
    // writes, so a seat made since the pre-check above is seen. The module migrations above have
    // already run when that refuses; they are this host's own setup, and the projection writes nothing.
    const switchedOff = await this.projectJudged(
      input.tenantId,
      input.scopeId,
      projectedRoleRows(input.roles),
      [], // no tenant-level tuples — a CP-less vertical grants at scope level only
      // Only PROJECT (and thereby switch on strict enforcement) when the platform actually
      // supplies entitlements. Omitting them leaves the scope un-projected and trusting-
      // upstream, so a vertical whose provision path predates #304 is never denied — it
      // opts into enforcement the first time a projection carries entitlements (fanOut /
      // reconcile / a re-provision that passes them).
      input.entitlements
        ? input.entitlements.map((e) => ({
            entitlement_key: e.entitlementKey,
            expires_at: e.expiresAt,
            quota: e.quota,
            plan: e.plan,
          }))
        : undefined,
      // #332: the owner's scope-level role grant rides the SAME projection unit as the
      // enforcement flip, rather than a separate `writeTuple` after it. A drop between the two
      // used to leave the scope "roles projected, source=local, zero tuples" — enforcing nothing
      // but denials, with no builder-facing lever to fix it. Atomic now: grant and flip land
      // together, and the empty-tuple guard in `applyProjection` refuses the flip if they don't.
      //
      // #1659: every tuple here is SEATED — created if missing, left alone if revoked — so a
      // reconcile no longer undoes an operator's revoke. The owner's seat alone carries
      // `lockout_reseat`: it comes back over a revoke only when the scope would otherwise hold
      // no effective role grant — none whose role the vertical still defines — which is the
      // #332 lockout a reconcile exists to repair.
      [
        ...(ownerRoleApplies ? [{
          subject: `principal:${input.owner}`,
          relation: `role:${ownerRoleKey}`,
          object: `scope:${input.scopeId}`,
          expires_at: null,
          lockout_reseat: true,
        }] : []),
        ...this.declaredSeatsLocal(input.scopeId, connections.seat, scopeType),
      ],
      // #406: identity links, delivered by the platform with provisioning exactly as
      // entitlements are (#310). Preserve-on-undefined, so an absent field never wipes
      // links a prior fan-out or reconcile projected.
      input.identityLinks
        ? input.identityLinks.map((l) => ({
            provider: l.provider,
            external_id: l.externalId,
            principal_id: l.principal,
            scope_id: l.scopeId ?? null,
          }))
        : undefined,
      // #687: the tenant's connection sealing keys, delivered with provisioning exactly as
      // entitlements and identity links are. Preserve-on-undefined for the same reason: an
      // absent field must never wipe keys a prior reconcile projected, or a working
      // signature flow would break on an unrelated re-provision.
      input.connectionKeys
        ? input.connectionKeys.map((k) => ({
            connection_id: k.connectionId,
            provider: k.provider,
            key_id: k.keyId,
            public_key: k.publicKey,
          }))
        : undefined,
      // #1742: the recorded-off modules and (#2029) peers, switched off after the seat in the
      // same unit, on the scope this call provisions — the one the seat's tuples name.
      carry ? { scopeId: input.scopeId, at: new Date().toISOString(), ...carry } : undefined,
      services?.map((id) => `principal:${id}`),
    );
    const shapes = input.entityGrants
      ? await this.topUpEntityGrantShapesLocal(input.tenantId, input.scopeId, input.entityGrants)
      : null;
    const contractBindings = input.contractBindings
      ? await this.applyContractBindingsLocal(input.tenantId, input.scopeId, input.contractBindings)
      : undefined;
    if (!ownerRoleApplies) {
      console.warn(JSON.stringify({
        event: 'scope-provision-owner-role-skipped',
        tenantId: input.tenantId,
        scopeId: input.scopeId,
        scopeType,
        role: ownerRoleKey,
      }));
    }
    return {
      ...(input.scopeType !== undefined || scopeType !== HOME_SCOPE_TYPE ? { scopeType } : {}),
      ...(typeof parentScopeId === 'string' ? { parentScopeId } : {}),
      ...(carry ? { switchedOff } : {}),
      ...(shapes ? { retirementsLeftOpen: shapes.retirementsLeftOpen ?? 0 } : {}),
      ...(shapes?.boundEver ? { boundShapeTypes: shapes.boundEver } : {}),
      ...(connections.skipped.length ? { skippedConnectionGrants: connections.skipped } : {}),
      ...(contractBindings ? { contractBindings } : {}),
    };
  }

  /**
   * #2447: what a tenant's role definition is judged with, beyond the stored roles the ControlPlaneDO
   * reads in its own unit:
   * - the reservations of this host's modules, joined with the scope class's. Every scope on this
   *   binding is one class, so one of the tenant's scopes answers for all, and the fan-out after
   *   the write projects into exactly those scopes. A tenant with no scope yet is judged by this
   *   host's modules alone (a stated residual: its first scope's projection is not judged again);
   * - for a `holder: 'system'` definition of a key with no system-held definition stored (none at
   *   all included: a seat can outlive its role's row), whether anyone but a system principal holds a
   *   live scope-level seat in it in one of those scopes (the ControlPlaneDO reads the tenant-level
   *   seats). No scope is asked for seats otherwise.
   *
   * Every scope that is not reaped is read, a scope archived straight from `provisioning` included:
   * the platform's door seats into a provisioning scope, and unarchive brings the seat back. A DO
   * cannot be asked anything without waking it, and waking one that never ran would create storage it
   * never had (#1524), so such a scope is read only when its directory row records a migration
   * (`schema_version` past `'0'`). That is not a mark of instantiation: it counts the module
   * migrations applied, and is written only when a pass applied one, so a scope of a class with no
   * module migrations reads `'0'` though it holds a seat. One that records none is not read, and the
   * definition fails closed where that scope could decide it: `unreadable` names it, and the caller
   * refuses a definition its seats, or its class's reservations when no other scope gives them, would
   * decide. So while such a scope is the tenant's only one, every definition is refused until it is
   * unarchived or reaped. No product path reaches this today: the dashboard is the one Cloudflare
   * caller of `defineRole`, and its class has migrations.
   *
   * A stated residual: this half is read before the ControlPlaneDO's unit, not in it, so a scope-level
   * seat made in between is not seen. The tenant-level seats and the stored roles are read in the unit.
   */
  private async definitionContext(
    tenantId: TenantId,
    role: RoleDefinition,
  ): Promise<{ reservation: { reserved: string[]; declared: string[] }; seatedInScopes: boolean; unreadable: string | null }> {
    const listed = await this.cp.listScopes({ tenantId, status: [...SEAT_HOLDING_SCOPE_STATUSES] });
    const neverStored = (s: (typeof listed)[number]) =>
      (s.status === 'archived' || s.status === 'archiving') && s.archived_from_status === 'provisioning' && (s.schema_version ?? '0') === '0';
    const scopes = listed.filter((s) => !neverStored(s));
    const unreadableScope = listed.find(neverStored);
    const unreadable = unreadableScope
      ? `scope ${unreadableScope.scope_id} was archived straight from provisioning and records no migration, so its seats and its ` +
        `class's reservations cannot be read without creating storage it may never have had. Unarchive it (or reap it) first`
      : null;
    const reservation = { reserved: [...this.reservedKeys], declared: [...this.declaredKeys] };
    if (scopes.length > 0) {
      const here = await this.scopeStub(scopes[0]!.scope_id as ScopeId).reservationHere();
      reservation.reserved = [...new Set([...reservation.reserved, ...here.reserved])];
      reservation.declared = [...new Set([...reservation.declared, ...here.declared])];
    }
    let seatedInScopes = false;
    let seatsDecide = false;
    if (role.holder === 'system') {
      const stored = await this.cp.getRole(tenantId, role.key);
      if (stored?.holder !== 'system') {
        seatsDecide = true;
        for (const s of scopes) {
          if ((await this.scopeStub(s.scope_id as ScopeId).roleStateHere(tenantId)).seated.includes(role.key)) {
            seatedInScopes = true;
            break;
          }
        }
      }
    }
    // Fail closed only where the unread scope could decide: its seats (a system-held definition the
    // seats judge), or the class's reservations when no other scope gave them.
    const decides = unreadable !== null && ((seatsDecide && !seatedInScopes) || scopes.length === 0);
    return { reservation, seatedInScopes, unreadable: decides ? unreadable : null };
  }

  /**
   * #2447: why `roles` may not be defined on `scopeId`, judged as a set against this host's
   * reservations joined with the scope class's, or null. A restore asks it before it imports a dump,
   * which replaces whatever the scope stores now, so what the set is judged against is the DUMP's
   * roles and seats for `dump.tenantId` (`dumpRoleState`), when the caller has the dump in hand. A
   * staged restore has not (its pages are already in the scope), so it is judged as a set alone
   * here. The load given the vertical's `roles` judges again in its own transaction, against what
   * the dump brought (#2531), and `projectRolesLocal` does in its unit where the load did not.
   */
  async roleSetRefusalLocal(
    scopeId: ScopeId,
    roles: RoleDefinition[],
    dump?: { tenantId: TenantId; tables: readonly DumpTable[] },
  ): Promise<string | null> {
    const here = await this.scopeStub(scopeId).reservationHere();
    return reservedRoleSetRefusal(
      roles,
      { reserved: new Set([...this.reservedKeys, ...here.reserved]), declared: new Set([...this.declaredKeys, ...here.declared]) },
      dump ? dumpRoleState(dump.tables, dump.tenantId, new Date().toISOString()) : undefined,
    );
  }

  /**
   * #2555: refuse loading `dump` into a scope of `tenantId` (`dumpRoleRefusal`): the tenant's roles as
   * the directory stores them now, against the dump's role rows and seats, with this host's
   * reservations joined with the scope class's. The class is read at `scopeId` when the scope exists
   * (a restore), else at a live scope of the tenant (an import, whose scope is not created yet: asking
   * its object would create storage for a scope a refusal leaves unmade).
   *
   * Two stated residuals. The directory is read here and the dump is loaded in the scope's own call,
   * so a role defined between the two is not judged against the dump's seats. And an import for a
   * tenant with no live scope reads no class, so it is judged with this host's reservations alone: the
   * seat rule holds without them, and a key only the class reserves is not counted.
   */
  private async refuseDumpRoles(tenantId: TenantId, scopeId: ScopeId | null, dump: ScopeDumpInput): Promise<void> {
    const classScope =
      scopeId ?? ((await this.cp.listScopes({ tenantId, status: ['active', 'suspended'], limit: 1 }))[0]?.scope_id as ScopeId | undefined);
    const [rows, here] = await Promise.all([
      this.cp.listRoles({ tenantId }),
      classScope ? this.scopeStub(classScope).reservationHere() : { reserved: [], declared: [] },
    ]);
    const roles = rows.map((r) => ({ key: r.role_key, permissions: JSON.parse(r.permissions) as string[], ...(r.holder ? { holder: r.holder } : {}) }));
    const refusal = dumpRoleRefusal(
      roles,
      { reserved: new Set([...this.reservedKeys, ...here.reserved]), declared: new Set([...this.declaredKeys, ...here.declared]) },
      dump,
      new Date().toISOString(),
    );
    if (refusal) throw substratError('forbidden', refusal);
  }

  /**
   * #2555: what a control-plane-full restore or import projects into a scope of `vertical` in the
   * load's own transaction: the directory's current state for `tenantId`, exactly what a fan-out
   * sends (`tenantProjection` and the vertical's connection keys), with this host's reservations to
   * judge its roles by. Null on a host that does not project permissions into its scopes: there the
   * load only keeps the destination's permission flags.
   */
  private async loadProjectionFor(tenantId: TenantId, vertical: string | null | undefined, scopeId?: ScopeId): Promise<LoadProjection | null> {
    if (!this.scopeLocalPermissions) return null;
    // #3530 step 6: the keys the scope itself seals to, its own where it is an environment given its own.
    const [state, connectionKeys] = await Promise.all([this.tenantProjection(tenantId), this.connectionKeyRows(tenantId, vertical, scopeId)]);
    return { tenantId, ...state, connectionKeys, judge: this.roleJudge() };
  }

  /**
   * #2555: `importDumpProjected`, a failure rethrown with its code. The role set refused in the
   * load's unit is `forbidden`, worded for the verb (`restore refused: `, `import refused: `), and
   * told apart by identity (`loadRoleRefusals`); the scope keeps its rows.
   */
  private async loadProjected(
    scopeId: ScopeId,
    tables: ScopeDumpTable[],
    opts: Parameters<ScopeStubRpc['importDumpProjected']>[2],
    projection: LoadProjection | null,
    verb: 'restore' | 'import',
  ): Promise<{ switchedOff: SwitchedOff[]; moduleObjects: ModuleObjectsRecord }> {
    const loaded = unwrapReply(await this.scopeStub(scopeId).importDumpProjected(tables, scopeId, opts, projection));
    // #2820: what the load did with the dump's own objects; a store that does not say put none back.
    if ('switchedOff' in loaded) return { switchedOff: loaded.switchedOff, moduleObjects: loaded.moduleObjects ?? MODULE_OBJECTS_NOT_CARRIED };
    const refused = substratError('forbidden', `${verb} refused: ${loaded.refusedRoles}`);
    loadRoleRefusals.add(refused);
    throw refused;
  }

  /**
   * #2555: an import that cannot finish (its load refused its role set, or its re-projection
   * refused or failed) takes down the scope it created for itself: only one this call created
   * (`created`) and still `provisioning`, never activated, so an import pointed at an existing
   * scope never touches it. Its directory row goes, as the pure host takes such a scope down, so a
   * retry with the same id imports. The storage object is left for that retry's load to replace;
   * until then it holds what the provision projected into it (the tenant's roles, tuples,
   * entitlements, identity links and connection keys) and, after a load, the dump, and no
   * directory row leads a later tenant deletion to it. Best effort: the refusal is the answer
   * whatever this does. A teardown that fails is a staff-only ops row (no tenant on it), with the
   * scope left in `provisioning` for staff to reap. No admin row: the import never happened, and
   * its `provisionScope` row stays as the record of the attempt.
   */
  private async dropRefusedImport(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, created: boolean): Promise<void> {
    if (!created) return;
    try {
      // Judged again in the directory's own unit, so a concurrent call that activated it keeps it; the
      // read before it is what an older directory, which ignores the condition, is held to.
      if ((await this.cp.getScopeRecord(tenantId, scopeId))?.status !== 'provisioning') return;
      await this.cp.deleteScopeDirectory(scopeId, 'provisioning', tenantId);
    } catch (teardown) {
      await this.admin
        .recordOpsFailure({
          actor,
          operation: 'importScope',
          stage: 'refused-import-teardown',
          scopeId,
          message: `a refused import's scope could not be taken down: ${teardown instanceof Error ? teardown.message : String(teardown)}`,
        })
        .catch(() => {
          // Nothing more to do here: the refusal is still the answer.
        });
    }
  }

  /**
   * #2555: the directory read again once the load has committed. A tenant-level write made between
   * the first read and the load fanned out before the load replaced it, so when the directory has
   * moved, the scope is projected once more, judged in its own unit against the seats the load
   * brought (`applyJudgedProjectionReply`): a role the directory redefined in the window, which its
   * own door judged without those seats, is judged with them here. Once at most: a write after this
   * read fans out to the scope itself. Answers `reprojected` (`true` when it re-projected), and the
   * error with `'refused'` or `'failed'` when the re-projection could not land, which leaves the
   * scope on the set the load judged until the next fan-out, which is not judged (K-55); the
   * refusal says what staff do about it. Ordering projections by a per-tenant revision (#2595)
   * would make the second read unnecessary.
   */
  private async convergeLoadedProjection(
    tenantId: TenantId,
    scopeId: ScopeId,
    vertical: string | null | undefined,
    loaded: LoadProjection,
    verb: 'restore' | 'import',
  ): Promise<{ reprojected?: Reprojected; error?: unknown }> {
    try {
      const now = await this.loadProjectionFor(tenantId, vertical, scopeId);
      if (!now || projectionDigest(now) === projectionDigest(loaded)) return {};
      unwrapReply(await this.scopeStub(scopeId).applyJudgedProjectionReply(
        this.roleJudge(), tenantId, now.roles, now.tuples, now.entitlements, undefined, now.identities, now.connectionKeys,
      ));
      return { reprojected: true };
    } catch (error) {
      if (errorCodeOf(error) !== 'forbidden') return { reprojected: 'failed', error };
      return { reprojected: 'refused', error: substratError('forbidden', `${verb} refused: ${(error as Error).message}. ${SECOND_READ_REMEDY}`) };
    }
  }

  /**
   * #2446: the roles `scopeId` stores for `tenantId` and the role keys anyone but a system principal
   * holds a live seat in there: what `refuseReservedRoleSet` judges a reconcile's role set against
   * (`roleStateHere`), read for a promote to judge the incoming version's set with
   * (`releaseRoleSetRefusal`) before it moves the scope. Read-only, and names no principal.
   */
  async roleStateLocal(tenantId: TenantId, scopeId: ScopeId): Promise<RoleState> {
    return this.scopeStub(scopeId).roleStateHere(tenantId);
  }

  /**
   * B5 (owner decision 2026-12-08): whether a store call's proof is one `scopeId`'s door spent for
   * `binding` and `operation`, inside its minute, confirmed once (`confirmStoreProof`). The router asks
   * it through `/internal/store-proof-confirm` before it signs the call to the store. Throws the door's
   * `store_proof_refused` otherwise.
   */
  async storeProofConfirmLocal(scopeId: ScopeId, input: { proof: string; binding: string; operation: string }): Promise<void> {
    unwrapReply(await this.scopeStub(scopeId).storeProofConfirmReply(input.proof, input.binding, input.operation));
  }

  /**
   * #4315: redeem a source read proof in `scopeId` for the platform (`redeemSourceRead`), which the
   * deployment's `/internal/source-read/redeem` answers. Refused `forbidden` with `source_read_refused`
   * unless the proof is live, unspent, matches, and its minter still holds the declared key.
   */
  async sourceReadRedeemLocal(scopeId: ScopeId, input: SourceReadRedeemBody): Promise<SourceReadRedeemed> {
    // The scope must be the tenant's and live, read where every person's door reads it (the
    // directory, or a CP-less scope's own record). Any refusal there is the one refusal: a caller
    // learns nothing about a scope it named wrongly.
    try {
      await this.assertLive(input.tenantId, scopeId, 'sourceReadRedeem');
    } catch {
      throw sourceReadRefused();
    }
    return unwrapReply(await this.scopeStub(scopeId).sourceReadRedeemReply(scopeId, input));
  }

  /** #4315: settle a redeemed read's audit row in `scopeId` once (`settleSourceRead`). */
  async sourceReadSettleLocal(scopeId: ScopeId, input: Omit<SourceReadSettleBody, 'scopeId'>): Promise<boolean> {
    return unwrapReply(await this.scopeStub(scopeId).sourceReadSettleReply(input));
  }

  /**
   * #4315: redeem a source upload proof in `scopeId` for the platform (`redeemSourceUpload`), which the
   * deployment's `/internal/source-upload/redeem` answers. Refused `forbidden` with
   * `source_upload_refused` unless the proof is live, unspent, matches, and its minter still holds the
   * declared write key.
   */
  async sourceUploadRedeemLocal(scopeId: ScopeId, input: SourceUploadRedeemBody): Promise<SourceUploadRedeemed> {
    try {
      await this.assertLive(input.tenantId, scopeId, 'sourceUploadRedeem');
    } catch {
      throw sourceUploadRefused();
    }
    return unwrapReply(await this.scopeStub(scopeId).sourceUploadRedeemReply(scopeId, input));
  }

  /** #4315: move an upload session in `scopeId` on once (`settleSourceUpload`). */
  async sourceUploadSettleLocal(scopeId: ScopeId, input: Omit<SourceUploadSettleBody, 'scopeId'>): Promise<boolean> {
    return unwrapReply(await this.scopeStub(scopeId).sourceUploadSettleReply(input));
  }

  /**
   * #2447: refuse a role set a CP-less provision or restore defines on `scopeId` for `tenantId`
   * (`reservedRoleSetRefusal`), against this host's reservations joined with the scope class's,
   * and the roles the scope stores for the tenant now with their seats there. Answers the reserved
   * keys it judged with, for the seats the same call makes.
   *
   * The scope state is read in one RPC (`roleStateHere`) and written in another, so this is the
   * first check, for its detailed wording; the write judges the set again inside its own unit
   * (`projectJudged`, #2531), where a seat made between the two is seen.
   */
  private async refuseReservedRoleSet(roles: readonly RoleDefinition[], tenantId: TenantId, scopeId: ScopeId): Promise<ReadonlySet<string>> {
    const stub = this.scopeStub(scopeId);
    const [here, state] = await Promise.all([stub.reservationHere(), stub.roleStateHere(tenantId)]);
    const reserved = new Set([...this.reservedKeys, ...here.reserved]);
    const refusal = reservedRoleSetRefusal(
      roles,
      { reserved, declared: new Set([...this.declaredKeys, ...here.declared]) },
      // #2531: with the tombstones the scope keeps, so a system-held role a release dropped is judged
      // as the stored definition it was. A ScopeDO from before them answers none.
      { roles: state.roles, seated: new Set(state.seated), ...(state.dropped ? { dropped: state.dropped } : {}) },
    );
    // Named by tenant and scope as well as role: a release push admitted can be refused here at every
    // scope where the role is seated, and staff find each one by this line (K-55).
    if (refusal) throw substratError('forbidden', `tenant ${tenantId}, scope ${scopeId}: the app's roles cannot be defined here: ${refusal}`);
    return reserved;
  }

  /**
   * #2430: the delivered connection grants a provision or reconcile may seat, and those it skips. A
   * connection acts for the external provider holding its token, so a grant naming a key reserved
   * to a system principal here (this host's reservations, or the scope class's) is never seated.
   * The directory may have recorded it before these checks existed, so it is skipped and reported
   * (in the answer and as a warn line), never a failed provision: one such grant must not stop a
   * promote or a reconcile seating everything else.
   */
  private async seatableConnectionGrants(
    tenantId: TenantId,
    scopeId: ScopeId,
    grants: readonly ProjectedConnectionGrant[] | undefined,
  ): Promise<{ seat: readonly ProjectedConnectionGrant[] | undefined; skipped: SkippedConnectionGrant[] }> {
    if (!grants?.length) return { seat: grants, skipped: [] };
    const permissions = [...new Set(grants.map((g) => g.permission as string))];
    const reserved = new Set([
      ...permissions.filter((p) => this.reservedKeys.has(p)),
      ...(await this.scopeStub(scopeId).reservedAmong(permissions)),
    ]);
    if (reserved.size === 0) return { seat: grants, skipped: [] };
    const skipped = grants.filter((g) => reserved.has(g.permission)).map((g) => ({ connectionId: g.connectionId, permission: g.permission as string }));
    console.warn(JSON.stringify(connectionGrantsSkippedLine(tenantId, scopeId, skipped)));
    return { seat: grants.filter((g) => !reserved.has(g.permission)), skipped };
  }

  /**
   * The tuples this deployment's code declares for one scope, seated by every provision and
   * reconcile: each module's SCHEDULE grants (#383, #461 — without them the grant-is-the-switch
   * check makes every schedule a silent no-op), each declared PEER's keys (#1706, through the one
   * function that decides them), and the tenant's connection grants the platform delivered (#592,
   * the provision-time mirror of `connectorGrantLocal`).
   */
  private declaredSeatsLocal(
    scopeId: ScopeId,
    connectionGrants: readonly ProjectedConnectionGrant[] | undefined,
    /** #2993 part 3: only the modules this type runs seat their schedule and peer grants. */
    scopeType: string,
    /** D-83: a named environment's peer seat, bounded by its install. */
    peerCap?: PeerSeatCap,
  ): { subject: string; relation: string; object: string; expires_at: string | null }[] {
    return [
      ...[...new Set([...this.moduleSchedules.keys(), ...this.moduleSystemKeys.keys()])].filter((modId) => scopeTypeRuns(this.scopeTypePlan, scopeType, modId)).flatMap((modId) => {
        const perms = new Set<string>();
        for (const s of this.moduleSchedules.get(modId) ?? []) for (const p of s.permissions) perms.add(p);
        // #3752, D-94: and the keys its declared jobs' passes and its platform-called offers hold.
        for (const p of this.moduleSystemKeys.get(modId) ?? []) perms.add(p);
        return [...perms].map((perm) => ({ subject: `system:${modId}`, relation: `granted:${perm}`, object: `scope:${scopeId}`, expires_at: null }));
      }),
      ...peerSeats(collectPeers(this.peerSourcesOf(scopeType)), scopeId, peerCap).map((seat) => ({ ...seat, expires_at: null })),
      ...(connectionGrants ?? []).map((g) => ({
        subject: `connection:${g.connectionId}`,
        relation: `granted:${g.permission}`,
        // #4857: a grant narrowed to one entity is seated there, never at the scope.
        object: g.entity ? entityObjectRef(g.entity, 'connectionEntityGrants') : `scope:${scopeId}`,
        expires_at: g.expiresAt ?? null,
      })),
    ];
  }

  /**
   * The ownerless reconcile (#2263): what a reconcile does for a vertical that keeps no owner of
   * record, so a scope provisioned before a version's declarations still receives them. It SEATS
   * `declaredSeatsLocal` and re-applies the directory's recorded-off positions in the same unit
   * (#1742), and does nothing else: no owner seat, no projection (roles, entitlements, identity
   * links, sealing keys and tenant tuples are left exactly as they are), and no entity-grant
   * shape top-up or retirement. Every seat is `seatScopeTuple`'s, so a revoked grant stays revoked
   * and a switched-off subject gets nothing. It can therefore only add what the running code
   * declares, and never takes anything away but a recorded OFF.
   *
   * The one projection it carries is the tenant's entitlements (#3721), and only into a scope that
   * already enforces them: without it a key granted after provision never reached an ownerless
   * vertical's scope, since this is the only reconcile such a vertical gets and the coordinator's
   * fan-out is off. A scope still trusting upstream is left as it is, so enforcement is never
   * switched on here.
   *
   * D-83: and a named environment's sealing keys, when the caller hands them over. The environment's
   * script holds no owner record, so this is the only reconcile its scope gets, and a connection of its
   * own is worth nothing to a scope that cannot seal to it. Full replace, as a full reconcile does.
   *
   * Only a scope that serves `tenantId` is seated (K-3): this never provisions a scope, and never
   * writes into another tenant's. Like a full reconcile, it records the platform's tenant on a scope
   * that holds no receipt yet (`seatsTenant`, #2035), so a push converges an ownerless vertical's
   * scopes too — every door refuses a scope whose tenant nothing recorded. The receipt lands in the
   * seat's own unit, after the recorded-off positions: until then every door still refuses the
   * scope, and a seat that fails records nothing.
   */
  /**
   * D-83: this host applies a `peerCap` handed to `seatScopeLocal`, and stores it in the scope where it
   * bounds every later check. What `/internal/environment-seat` asks before it seats anything, so a host
   * built before the cap is refused rather than seating every declared peer.
   */
  readonly appliesPeerCap = true as const;

  async seatScopeLocal(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    connectionGrants?: ProjectedConnectionGrant[];
    /** #4857: as on provision — narrowed grants, seated on their entity. */
    connectionEntityGrants?: ProjectedConnectionGrant[];
    switchedOff?: readonly ModuleId[];
    tenantHeld?: readonly ModuleId[];
    switchedOffPeers?: readonly string[];
    tenantHeldPeers?: readonly string[];
    switchFences?: Readonly<Record<string, string>>;
    /** #3721: the tenant's entitlements as the platform gathered them. Absent ⇒ untouched. */
    entitlements?: EntitlementGrant[];
    /** App contracts step 5b: the directory's live contract bindings to THIS scope, as the platform
     *  read them (`HostAdmin.contractBindingsTo`). Applied after the seat in their own unit: each
     *  listed install's bound marker is written (a tombstoned one revived, since the directory is
     *  the record), every live marker not listed is tombstoned, and each bound contract's offered
     *  keys are seated with `seatScopeTuple`. Absent ⇒ the markers are left as they are, so a
     *  platform predating step 5b never unbinds anything. */
    contractBindings?: readonly ContractBindingTo[];
    /** D-83: a named environment's own sealing keys. Absent ⇒ untouched. */
    connectionKeys?: ProjectedConnectionKey[];
    /** D-83: a named environment's peers seat no more than its install holds (`peerSeatCapOf`). Absent ⇒ every declared key. */
    peerCap?: PeerSeatCap;
  }): Promise<{
    switchedOff?: SwitchedOff[];
    skippedConnectionGrants?: SkippedConnectionGrant[];
    contractBindings?: ContractBindingsApplied;
    /** D-83: how many of `connectionKeys` the scope now holds. Absent when none were handed over. */
    sealingKeys?: number;
    /** D-83: the peer seat was bounded by `peerCap`. */
    peerCapped?: true;
  }> {
    const stub = this.scopeStub(input.scopeId);
    if (!(await stub.seatsTenant(input.tenantId))) throw unknownScopeForTenant(input.tenantId, input.scopeId);
    const carry = recordedOffFromWire(input);
    const connections = await this.seatableConnectionGrants(input.tenantId, input.scopeId, deliveredConnectionGrants(input)); // #2430
    await this.migrateAndRecord(input.tenantId, input.scopeId);
    const seated = await stub.seatTuplesFor(
      input.tenantId,
      // #2993 part 3: the type the scope holds; this seat never names one.
      this.declaredSeatsLocal(input.scopeId, connections.seat, await this.scopeTypeAt(input.scopeId), input.peerCap),
      carry ? { scopeId: input.scopeId, at: new Date().toISOString(), ...carry } : undefined,
      input.entitlements?.map((e) => ({
        entitlement_key: e.entitlementKey,
        expires_at: e.expiresAt,
        quota: e.quota,
        plan: e.plan,
      })),
      input.connectionKeys?.map((k) => ({
        connection_id: k.connectionId,
        provider: k.provider,
        key_id: k.keyId,
        public_key: k.publicKey,
      })),
      input.peerCap,
    );
    // Reaped or recorded for another tenant since the check: K-3's refusal, naming no other tenant.
    if ('refused' in seated) throw unknownScopeForTenant(input.tenantId, input.scopeId);
    const { switchedOff } = seated;
    // #4857: a platform that delivers the narrowed grants delivers all of them, so the scope's keys on
    // one entity converge on that list. Absent ⇒ a platform from before, which knows none: left as they are.
    if (input.connectionEntityGrants) {
      await stub.convergeConnectionEntityKeys(
        (connections.seat ?? []).filter((g) => g.entity).map((g) => ({
          subject: `connection:${g.connectionId}`,
          relation: `granted:${g.permission}`,
          object: entityObjectRef(g.entity!, 'connectionEntityGrants'),
          expiresAt: g.expiresAt ?? null,
        })),
      );
    }
    const contractBindings = input.contractBindings
      ? await this.applyContractBindingsLocal(input.tenantId, input.scopeId, input.contractBindings)
      : undefined;
    return {
      ...(carry ? { switchedOff } : {}),
      ...(connections.skipped.length ? { skippedConnectionGrants: connections.skipped } : {}),
      ...(contractBindings ? { contractBindings } : {}),
      ...(input.connectionKeys ? { sealingKeys: input.connectionKeys.length } : {}),
      ...(input.peerCap ? { peerCapped: true as const } : {}),
    };
  }

  /**
   * App contracts step 5b: converge `scopeId`'s bound markers on the directory's contract bindings
   * to it, with the offered keys of each bound contract seated for the caller's app. Convergent:
   * a failure leaves the scope as the last apply left it, and the next reconcile carries the whole
   * list again. A scope that no longer serves `tenantId` is K-3's refusal.
   */
  async applyContractBindingsLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
    bindings: readonly ContractBindingTo[],
  ): Promise<ContractBindingsApplied> {
    const applied = await this.scopeStub(scopeId).applyContractBindingsFor(tenantId, scopeId, bindings);
    if ('refused' in applied) throw unknownScopeForTenant(tenantId, scopeId);
    return applied;
  }

  /**
   * Resolve an external identity from a scope's PROJECTED links (#406) — the CP-less
   * auth adapter's read path, the local equivalent of `HostAdmin.resolveIdentity` (same
   * exemption: a machine read on the request path, not audited). Reads only what the
   * platform projected into the scope (provision / reconcile / fan-out), so a miss means
   * "unknown login — deny": an un-projected scope can only refuse a legitimate login,
   * never admit a revoked one. A CP-full deployment keeps using `admin.resolveIdentity`;
   * this exists precisely for deployments where that surface is unavailable.
   */
  async resolveIdentityLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
    provider: string,
    externalId: string,
  ): Promise<ResolvedIdentity | undefined> {
    const row = await this.scopeStub(scopeId).resolveProjectedIdentity(tenantId, provider, externalId);
    if (!row) return undefined;
    return resolvedIdentity.parse({ principal: row.principal, scopeId: row.scopeId });
  }

  /**
   * Grant a principal a role at SCOPE level in a CP-less vertical — the MEMBER half of
   * `provisionScopeLocal`'s owner grant. An invite-accept flow calls this so a newly-invited
   * teammate's principal resolves the invited role's permissions from the scope's own
   * storage. Idempotent (writeTuple is INSERT OR REPLACE). `roleKey` must be one the scope
   * already projected (via `provisionScopeLocal`), or the local checker expands it to nothing.
   */
  async assignScopeRole(
    scopeId: ScopeId,
    principal: PrincipalId,
    roleKey: string,
    /** #2447: `person` when the caller knows it seats a person (the owner hand-over); the platform's door otherwise. */
    door: 'person' | 'platform' = 'platform',
  ): Promise<void> {
    // #2430: a platform door by default, as `HostAdmin.assignRole` is — a role mixing reserved and
    // other keys is refused, against the scope class's own reservations and the role as the checker
    // reads it for the tenant the scope's receipt names (`reservedRoleRefusalHere` says what happens
    // without one). The person's door also refuses any reserved key and a system-held role (#2447).
    const refusal = await this.scopeStub(scopeId).reservedRoleRefusalHere(roleKey, door);
    if (refusal) throw await this.roleSeatRefused(scopeId, roleKey, refusal);
    unwrapReply(await this.scopeStub(scopeId).writeTuple(`principal:${principal}`, `role:${roleKey}`, `scope:${scopeId}`, null, this.roleWriter('assignScopeRole')));
  }

  /**
   * Seat a service account's role in a COPY (#4322): `assignScopeRole`'s refusals, but provisioning's
   * write, which creates a missing seat and leaves a revoked one revoked, so a copy's account never
   * holds a role its source took back. Refused for a scope that is not a copy.
   */
  async seatCopyScopeRole(scopeId: ScopeId, principal: PrincipalId, roleKey: string): Promise<void> {
    const stub = this.scopeStub(scopeId);
    if (!(await stub.isCopy())) throw substratError('conflict', `scope ${scopeId} is not a copy; its service accounts are seated by its provision`);
    const refusal = await stub.reservedRoleRefusalHere(roleKey, 'platform');
    if (refusal) throw await this.roleSeatRefused(scopeId, roleKey, refusal);
    await stub.seatTuple(`principal:${principal}`, `role:${roleKey}`, `scope:${scopeId}`, null);
  }

  /**
   * #2447: why `roleKey` may not be seated at scope level through `door`, or null — the question
   * `assignScopeRole` asks before it writes, for a caller (the owner hand-over) that must ask it
   * before anything else moves.
   */
  async scopeRoleRefusal(scopeId: ScopeId, roleKey: string, door: 'person' | 'platform'): Promise<string | null> {
    return this.scopeStub(scopeId).reservedRoleRefusalHere(roleKey, door);
  }

  /**
   * #3962: the role the owner of `scopeId` is seated in: its type's declared `ownerRole`, or
   * `fallback`, the app's one owner role. The owner hand-over seats and revokes this one, so it moves
   * the seat provisioning made. A host that declares no types asks the scope nothing.
   */
  async ownerRoleOf(scopeId: ScopeId, fallback: string): Promise<string> {
    if (!this.scopeTypePlan.declared) return fallback;
    return ownerRoleOfScopeType(this.scopeTypePlan, await this.scopeTypeAt(scopeId), fallback);
  }

  /**
   * #2993: whether `roleKey` exists on `scopeId`'s type (`scopeTypeRoleRefusal` refuses nothing), so a
   * caller seating a list of roles (a vertical's service accounts) seats only these. A host that
   * declares no types asks the scope nothing.
   */
  async scopeTypeHasRole(scopeId: ScopeId, roleKey: string): Promise<boolean> {
    if (!this.scopeTypePlan.declared) return true;
    return scopeTypeRoleRefusal(this.scopeTypePlan, await this.scopeTypeAt(scopeId), roleKey) === null;
  }

  /**
   * Take a scope-level role back — the counterpart `assignScopeRole` went without (#1161).
   * A tombstone, exactly as `HostAdmin.unassignRole` writes for a scope-level assignment:
   * the row stays with `revoked_at` set and the local checker's walk skips it, so the
   * principal loses the role's permissions on the next check. `assignScopeRole` is
   * `INSERT OR REPLACE`, so a later re-assign clears the tombstone and grants again.
   *
   * Returns whether anything changed: a repeat revoke, or a revoke of a role that was never
   * assigned, is a silent `false` rather than an error, which lets a harness route stay
   * idempotent. Emits nothing on the scope outbox — the vertical whose flow revoked the
   * seat is the one that knows what to announce, and it emits from its own operation.
   * Guarded like `assignScopeRole`: at the harness route, not at this seam.
   *
   * What survives a reconcile (#1659), because the tombstone is only as durable as the next
   * write that is allowed to replace it:
   * - Provisioning does not clear it. `provisionScopeLocal` SEATS its tuples (the owner's
   *   role, the `system:` grants, the connection grants): it recreates a missing one and
   *   leaves a revoked one revoked, so a reconcile — every listed promote runs one — keeps
   *   your revoke.
   * - With ONE exception: the owner-of-record's seat is re-seated over a revoke when the
   *   scope would otherwise hold no effective role grant at all — a holder of a role the
   *   vertical no longer defines passes no check, so it does not count. A scope nobody can
   *   act in is the #332 lockout the reconcile exists to repair, so revoking the LAST holder
   *   is undone at the next reconcile. Seat the successor (in a role the vertical defines)
   *   before unseating the owner, and the revoke stands. The owner re-seated is the one the
   *   vertical's owner of record names. A hand-over by hand leaves that record on the ORIGINAL
   *   owner, who comes back if the successor is later revoked too; the platform's owner
   *   hand-over (`/internal/owner-transfer`, #1665) moves the record, and then the successor
   *   is the one re-seated. To lock a compromised owner out, suspend the scope; a seat revoke
   *   is not that lever.
   * - An explicit grant does clear it: `assignScopeRole` is `INSERT OR REPLACE`, and so is
   *   a vertical's `onProvision` hook that re-issues it — which re-seats whatever it names
   *   on every reconcile. Revoke the seats your own flow granted and does not re-grant.
   * On a CP-less host this records no admin-log row (there is no control plane to hold
   * one), so the row's `revoked_at` is the only evidence, and a re-assign replaces it.
   */
  /**
   * Does `principal` hold a role this scope can expand (#1665) — scope-level or projected from
   * the tenant, for a role the vertical still defines? What an owner hand-over asks of its
   * successor before anything moves: a member whose role was taken back is not one to hand to.
   */
  async hasScopeRoleLocal(tenantId: TenantId, scopeId: ScopeId, principal: PrincipalId): Promise<boolean> {
    return this.scopeStub(scopeId).hasEffectiveRoleGrantFor(tenantId, `principal:${principal}`);
  }

  async revokeScopeRole(scopeId: ScopeId, principal: PrincipalId, roleKey: string): Promise<boolean> {
    return this.scopeStub(scopeId).revokeTuple(
      `principal:${principal}`,
      `role:${roleKey}`,
      `scope:${scopeId}`,
      new Date().toISOString(),
      this.roleWriter('revokeScopeRole'),
    );
  }

  /** `revokeScopeRole` for the platform's own take-back of a seat, which its supervisor holds to a signed call. */
  async revokeScopeRolePlatform(scopeId: ScopeId, principal: PrincipalId, roleKey: string): Promise<boolean> {
    return this.scopeStub(scopeId).revokeScopeRolePlatform(
      `principal:${principal}`,
      `role:${roleKey}`,
      `scope:${scopeId}`,
      new Date().toISOString(),
      this.roleWriter('revokeScopeRole'),
    );
  }

  /**
   * Grant a principal an ENTITY-NARROWED permission in a CP-less vertical — the self-service
   * half of membership, the local equivalent of `HostAdmin.grant` with an `entity`. Where a
   * role reaches every entity in the scope, this reaches exactly one: an employee logging time
   * against their OWN record, a portal customer reading their OWN order. Writes the very tuple
   * the local checker's entity walk reads — `(principal:<id>, granted:<perm>, <type>:<id>)` —
   * so a grant issued here resolves identically to one the control plane fanned out. Idempotent
   * (writeTuple is INSERT OR REPLACE), so it is safe to re-issue on every link.
   */
  async grantEntityLocal(
    scopeId: ScopeId,
    principal: PrincipalId,
    permission: PermissionKey,
    entity: EntityRef,
  ): Promise<void> {
    await this.refuseReservedGrant([permission], scopeId); // #2430
    unwrapReply(await this.scopeStub(scopeId).writeTuple(
      `principal:${principal}`,
      `granted:${permission}`,
      entityObjectRef(entity, 'grantEntityLocal'), // #1856
      null,
    ));
  }

  /**
   * Give a person a declared entity-grant SHAPE on one entity in a CP-less vertical (#2071) —
   * `grantEntityLocal` for every key of the shape, plus the marker that makes them a holder of
   * it, in one unit. What a vertical calls where it used to loop `grantEntityLocal` over its
   * `ENTITY_GRANTS` keys: a key the shape gains later then reaches this person at the next
   * provision or reconcile (`provisionScopeLocal`'s `entityGrants`). Idempotent, and explicit
   * like `grantEntityLocal`: it brings back a key or a marker a revoke tombstoned.
   */
  async grantEntityShapeLocal(
    scopeId: ScopeId,
    principal: PrincipalId,
    entity: EntityRef,
    permissions: readonly PermissionKey[],
  ): Promise<void> {
    await this.refuseReservedGrant(permissions, scopeId); // #2430
    await this.scopeStub(scopeId).grantEntityShape(principal, entity, permissions);
  }

  /**
   * What a person is given on their own record when they arrive (#2071): every shape this host's
   * `permissions` declares `bootstrap` with `holder: 'self'`, on the entity whose id is their
   * principal id. Each is given once, ever, so a door can run this on every sign-in: a key or a
   * marker a revoke took stays taken. Answers the records it granted on; nothing when the host was
   * given no `permissions`.
   */
  async grantSelfShapesLocal(scopeId: ScopeId, principal: PrincipalId): Promise<EntityRef[]> {
    const shapes = (this.permissions?.entityGrants ?? []).filter((s) => s.bootstrap && s.holder === 'self');
    const granted: EntityRef[] = [];
    for (const shape of shapes) {
      const entity = { entityType: shape.entityType, entityId: principal };
      await this.refuseReservedGrant(shape.permissions, scopeId); // #2430
      if (await this.scopeStub(scopeId).grantEntityShapeOnce(principal, entity, shape.permissions)) granted.push(entity);
    }
    return granted;
  }

  /**
   * What an open sign-up gives a newcomer on the record the vertical's own operation made for them
   * (#3378): every shape this host's `permissions` declares `bootstrap` on the record's type, except
   * a `'self'` one (whose record is the principal itself, which `grantSelfShapesLocal` gives), each
   * only if NOBODY holds its marker or a key of it on that record, live or tombstoned. So an
   * operation that answers someone else's record gives the newcomer nothing there. True when every
   * such shape was given; false when one was held, the shapes before it standing (the door then
   * refuses the newcomer, whose principal nobody is bound to). `forbidden` when no such shape is
   * declared for the type, as `grantDeclaredShape` refuses.
   */
  async grantSignUpShapesLocal(scopeId: ScopeId, principal: PrincipalId, entity: EntityRef): Promise<boolean> {
    const shapes = (this.permissions?.entityGrants ?? []).filter(
      (s) => s.bootstrap && s.holder !== 'self' && s.entityType === entity.entityType,
    );
    if (shapes.length === 0) {
      throw substratError('forbidden', `no bootstrap shape is declared for '${entity.entityType}', so a sign-up gives nothing on it`);
    }
    for (const shape of shapes) {
      await this.refuseReservedGrant(shape.permissions, scopeId); // #2430
      if (!(await this.scopeStub(scopeId).grantEntityShapeUnheld(principal, entity, shape.permissions))) return false;
    }
    return true;
  }

  /**
   * #2430: refuse a raw grant of a reserved key (`reservedGrantRefusal`): against this host's
   * reservations, and at a scope node against the scope class's own, which may name more.
   */
  private async refuseReservedGrant(permissions: readonly PermissionKey[], scopeId: ScopeId | null): Promise<void> {
    const refusal =
      reservedGrantRefusal(permissions, this.reservedKeys) ??
      (scopeId ? await this.scopeStub(scopeId).reservedGrantRefusalFor([...permissions]) : null);
    if (refusal) throw substratError('forbidden', refusal);
  }

  /**
   * #2430: refuse a reconcile of declared shapes when one holds a reserved key in `permissions`
   * (`reservedShapeRefusal`): against this host's reservations, then the scope class's own.
   */
  private async refuseReservedShapes(shapes: readonly EntityGrantShape[], scopeId: ScopeId): Promise<void> {
    const refusal =
      reservedShapeRefusal(shapes, this.reservedKeys) ??
      (await this.scopeStub(scopeId).reservedShapeRefusalFor(shapes.map((s) => ({ entityType: s.entityType, permissions: [...s.permissions] }))));
    if (refusal) throw substratError('forbidden', refusal);
  }

  /**
   * Top every holder of each declared shape up to the shape as it is now (#2071), in bounded
   * passes — at most `batch` rows of work per scope transaction (default 500, at most 5000;
   * anything else is `validation_failed`), repeated until a pass finishes. Never re-grants a revoked
   * key; takes back only a key the shape declares `retired` (#2082). Returns how many
   * (person, entity) it topped up, how many it took retired keys from, and (only when nonzero) how
   * many shapes' retirements it left open for the next reconcile, and (#2184) every type the scope
   * has ever bound, from its last pass.
   */
  async topUpEntityGrantShapesLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
    shapes: readonly EntityGrantShape[],
    batch?: number,
  ): Promise<{ toppedUp: number; retired: number; retirementsLeftOpen?: number; boundEver?: string[] }> {
    const limit = shapeTopUpBatch(batch);
    await this.refuseReservedShapes(shapes, scopeId); // #2430
    let toppedUp = 0;
    let retired = 0;
    let retirementsLeftOpen = 0;
    // No early return for an empty registry: a pass with no shapes still makes the scope's record
    // of them match it (#1686), so a version that drops its last grantee or binding shape stops
    // refusing direct grants of its keys and stops binding — as the pure host's pass does.
    const stub = this.scopeStub(scopeId);
    // Each pass resumes where the last one stopped (#2083), until one reports nothing left. A DO
    // from before the cursor answers no `next`: its passes each start over, until it says `done`.
    let after: ShapeCursor | null = null;
    let boundEver: string[] | undefined;
    for (let more = true; more; ) {
      const pass = await stub.topUpEntityGrantShapes(tenantId, scopeId, shapes, limit, after);
      toppedUp += pass.toppedUp;
      retired += pass.retired;
      retirementsLeftOpen += pass.retirementsLeftOpen ?? 0; // a DO from before the cap reports none
      after = pass.next ?? null;
      more = pass.next === undefined ? !pass.done : pass.next !== null;
      // #2184: answered by the last pass only; a DO from before it answers none, which reads as unknown.
      boundEver = more ? undefined : pass.boundEver;
    }
    return { toppedUp, retired, ...(retirementsLeftOpen > 0 ? { retirementsLeftOpen } : {}), ...(boundEver ? { boundEver } : {}) };
  }

  // -- the connector write-back's far end (#574) -----------------------------
  // A CP-less dispatch vertical cannot run a connector, so the shared control
  // plane runs the pass FOR it and reaches back through the platform-secret-gated
  // `/internal/connector-*` surface — these are that surface's host methods. The
  // directory gates (live connection, tenant/vertical match) ran on the platform
  // side before the call; what runs HERE is the half only this deployment can
  // enforce: the scope's own permission check against its delivered
  // `connection:<id>` tuple, in the scope's own DO. Fail closed — no grant, no
  // effect — exactly as for any other caller. And the lifecycle delivered to the
  // scope (#1713): a held scope's invoke and bytes doors refuse, as every other door does.

  /** Invoke ONE operation in this deployment as a CONNECTION (#574). */
  async connectorInvokeLocal(
    connectionId: ConnectionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    operation: string,
    input?: unknown,
  ): Promise<unknown> {
    // #3235: one line per call, as for a consumer or a schedule run: the platform makes this call
    // over its internal surface, which no request line covers, so without it the app's Logs show
    // nothing of a connector landing records, failed or not. Ids, the operation, the outcome and
    // the kernel's code only: the input is the provider's data and the error's text stays where
    // the platform files it.
    const lines = asyncLinePass();
    const invocationId = asyncInvocationId(null);
    const startedAt = Date.now();
    let emitted: EmittedReport | undefined;
    const unit = (): Omit<AsyncUnit, 'outcome'> => ({
      kind: 'connector',
      tenantId,
      scopeId,
      invocationId,
      operation,
      startedAt,
      principalKind: 'connection',
      ...(emitted ? { emitted } : {}),
    });
    try {
      await this.assertLive(tenantId, scopeId, 'connectorInvokeLocal'); // #1713: a held scope runs no connector work either
      await this.migrateAndRecord(tenantId, scopeId);
      const result = await this.buildStub(tenantId, scopeId, undefined, connectionId).invoke(operation, input, {
        invocationId,
        onEmitted: (report) => {
          emitted = report;
        },
      });
      lines.write({ ...unit(), outcome: 'ok' });
      return result;
    } catch (err) {
      lines.write({ ...unit(), outcome: 'failed', error: err });
      throw err;
    } finally {
      lines.end();
    }
  }

  /** Land provider bytes in this deployment as a CONNECTION — the bytes leg (#574). */
  async connectorAttachmentUploadLocal(
    connectionId: ConnectionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    upload: AttachmentUploadInput,
  ): Promise<AttachmentRecord> {
    // The lifecycle gate every attachments door takes (#1713), ahead of the bucket: a held
    // scope's provider bytes wait for the delivery's retry rather than land (#1995).
    await this.assertLive(tenantId, scopeId, 'connectorAttachmentUploadLocal');
    await this.migrateAndRecord(tenantId, scopeId);
    const store = await this.resolveAttachmentStore(tenantId);
    return this.buildAttachmentSurface({ connectionId }, tenantId, scopeId, store).upload(upload);
  }

  /**
   * Hand ONE attachment's bytes back to the platform as a CONNECTION (#711) — the
   * read half of the bytes leg. Gated exactly like the write: the target's
   * `readPermission`, checked in this scope's own DO against the connection's
   * delivered `connection:<id>` tuple. `null` for an id this scope does not know,
   * so a caller falls back rather than failing a dispatch over a missing file.
   */
  async connectorAttachmentOpenLocal(
    connectionId: ConnectionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    attachmentId: string,
    eventId?: string,
  ): Promise<OpenedAttachment | null> {
    return (await this.connectorReadSurface(connectionId, tenantId, scopeId, eventId)).open(attachmentId);
  }

  /**
   * `connectorAttachmentOpenLocal`, with the bytes as a stream read from R2 as the platform reads
   * the response (#2514). The same gates, in the same order, before the bucket is touched.
   */
  async connectorAttachmentOpenStreamLocal(
    connectionId: ConnectionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    attachmentId: string,
    eventId?: string,
  ): Promise<OpenedAttachmentStream | null> {
    return (await this.connectorReadSurface(connectionId, tenantId, scopeId, eventId)).openStream(attachmentId);
  }

  /**
   * Take an attachment a connection landed back out, as that CONNECTION: the platform's answer to a
   * streamed upload whose stored bytes do not hash to the bytes it sent (RFC wire-signing §3.6, Q5).
   * The removal's own gate (the target's write key, or its `removePermission`), checked in the scope's
   * DO against the connection's delivered tuple, behind the lifecycle gate the upload took. The
   * removed record, or null for an id this scope does not know.
   */
  async connectorAttachmentRemoveLocal(
    connectionId: ConnectionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    attachmentId: string,
  ): Promise<AttachmentRecord | null> {
    await this.assertLive(tenantId, scopeId, 'connectorAttachmentRemoveLocal');
    await this.migrateAndRecord(tenantId, scopeId);
    const store = await this.resolveAttachmentStore(tenantId);
    return this.buildAttachmentSurface({ connectionId }, tenantId, scopeId, store).remove(attachmentId);
  }

  /** The attachment surface the platform's reads as a connection go through, behind their gates. */
  private async connectorReadSurface(
    connectionId: ConnectionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    eventId: string | undefined,
  ): Promise<ScopeAttachments> {
    // Same gate as the upload leg: a held scope's bytes are not read out of its bucket.
    await this.assertLive(tenantId, scopeId, 'connectorReadSurface');
    await this.migrateAndRecord(tenantId, scopeId);
    const store = await this.resolveAttachmentStore(tenantId);
    return this.buildAttachmentSurface(
      { connectionId },
      tenantId,
      scopeId,
      store,
      // #726 remedy B: the platform named a delivery; this deployment decides what that
      // delivery reaches, from its own spine row. Absent ⇒ the ordinary grant check.
      eventId === undefined ? undefined : { eventId },
    );
  }

  /**
   * The delivery half of `grantToConnection` for a scope served HERE (#574): write
   * the scope-local `connection:<id>` grant tuple the permission checker reads.
   * Revoking the whole connection needs no mirror — every delegated call re-passes the
   * platform's live-connection gate first, so it closes the door even while the tuple
   * remains. Taking one key back from a connection that stays live does: that is
   * {@link connectorRevokeLocal} (#2732). An explicit grant clears that tombstone, so a
   * re-grant grants again. `expiresAt` bounds the tuple itself.
   */
  async connectorGrantLocal(
    connectionId: ConnectionId,
    scopeId: ScopeId,
    permission: PermissionKey,
    expiresAt?: string,
    /** The tenant the platform grants for, which the scope is held to before anything is written
     *  (`refuseOutsideTenant`). Absent from a control plane built before it, which is answered as before. */
    tenantId?: TenantId,
    /** #4857: the one entity of the scope the key is held on; absent, the whole scope. Either way the
     *  key comes off any other target it held here, so a re-grant moves it. */
    entity?: EntityRef,
  ): Promise<void> {
    const object = entity ? entityObjectRef(entity, 'connectorGrantLocal') : `scope:${scopeId}`;
    if (tenantId !== undefined) await this.refuseOutsideTenant(tenantId, scopeId, 'connectorGrantLocal', 'granted');
    // #2430: against the reservations of the scope served here, as `grantToConnection` asks.
    await this.refuseReservedGrant([permission], scopeId);
    unwrapReply(
      await this.scopeStub(scopeId).writeConnectionKey(
        subjectRef({ kind: 'connection', id: connectionId }),
        `granted:${permission}`,
        object,
        expiresAt ?? null,
      ),
    );
  }

  /**
   * The delivery half of `revokeFromConnection` for a scope served HERE (#2732), the mirror of
   * {@link connectorGrantLocal}: tombstone the scope's `connection:<id>` grant tuple (K-21).
   * `true` when one was live, so a repeat is a no-op the caller does not audit.
   */
  async connectorRevokeLocal(
    connectionId: ConnectionId,
    scopeId: ScopeId,
    permission: PermissionKey,
    /** As {@link connectorGrantLocal}'s: the scope is held to it, and absent it is answered as before. */
    tenantId?: TenantId,
  ): Promise<boolean> {
    if (tenantId !== undefined) await this.refuseOutsideTenant(tenantId, scopeId, 'connectorRevokeLocal', 'revoked');
    // #4857: from whichever target the key is held on here, the scope or one entity of it.
    return this.scopeStub(scopeId).revokeConnectionKey(
      subjectRef({ kind: 'connection', id: connectionId }),
      `granted:${permission}`,
      new Date().toISOString(),
    );
  }

  /** #2045 (Codex r3): every switch mover here honours the fence — what `/internal/switch-fence` reports. */
  readonly switchFenced = true as const;

  /**
   * The far end of the schedule kill switch for a scope served HERE (#1666):
   * `/internal/system-switch` lands on this, from the shared control plane's
   * `revokeFromSystem` / `restoreToSystem`. It moves the switch in the scope's own DO and
   * answers what it did; it audits nothing, because the control plane that asked holds the
   * admin log and writes the row once this returns. `held: false` is an answer, not a
   * throw — see `systemSwitchOutcome`.
   */
  async systemSwitchLocal(
    scopeId: ScopeId,
    moduleId: ModuleId,
    to: 'on' | 'off',
    /** `tenantId`: the tenant the platform switches for, which the scope is held to before anything
     *  moves (`refuseOutsideTenant`). Absent from a control plane built before it: answered as before. */
    opts?: { tenantHeld?: boolean; fence?: string; tenantId?: TenantId },
  ): Promise<SystemSwitchOutcome> {
    if (opts?.tenantId !== undefined) await this.refuseOutsideTenant(opts.tenantId, scopeId, 'systemSwitchLocal', 'switched');
    // Parsed on the way out: this is the wire answer the platform reads, and the DO's
    // plain strings become the published shape here rather than on trust.
    // #1819: `switchInScope` releases a rewind's hold on the module once the switch lands.
    return systemSwitchOutcome.parse(
      await this.switchInScope('system', scopeId, moduleId, to, new Date().toISOString(), opts?.tenantHeld ?? false, opts?.fence, true),
    );
  }

  /**
   * The far end of the status read for a scope served HERE (#1674): `/internal/system-grants`
   * lands on this, from the shared control plane's `systemGrantsStatus`. No admin-log join
   * happens here — this deployment holds none — so it answers the bare per-module position
   * only, exactly like `systemSwitchLocal` answers a bare outcome; the platform joins its
   * own admin log onto this by moduleId once it returns.
   */
  async systemGrantsStatusLocal(scopeId: ScopeId): Promise<SystemScheduleEntry[]> {
    return systemScheduleEntry.array().parse(await this.scopeStub(scopeId).systemGrantsStatusPlatform());
  }

  /**
   * The far end of the peer switch's status read (#1706): `/internal/peer-grants` lands on
   * this, from the shared control plane's `peerGrantsStatus`. The bare per-peer position
   * only — who switched a peer off and why is the admin log's, and this deployment holds
   * none — so the platform joins its own log onto this by slug once it returns.
   */
  async peerGrantsStatusLocal(scopeId: ScopeId): Promise<PeerGrantsEntry[]> {
    return peerGrantsEntry.array().parse(await this.scopeStub(scopeId).peerGrantsStatusPlatform());
  }

  // -- the peer door's far end (#1706) ----------------------------------------
  // The platform identified the calling deployment (the router, at the hop the caller cannot
  // forge) and resolved THIS scope as the instance of this vertical in the caller's tenant;
  // it reaches here over the platform-secret-gated `/internal/vertical-invoke`. What runs
  // HERE is the half only this deployment can enforce: the peer's admission and its grants,
  // in the scope's own DO, on every call.

  /**
   * Invoke ONE operation in this deployment as a PEER vertical (#1706). `signedPeer` (#3466): the
   * router's envelope of the call, which the peer door hands on while `SUBSTRAT_SUPERVISOR_SIGNED_PEER`
   * is on, for a supervised scope's supervisor to verify. A scope served as an object ignores it.
   */
  async verticalInvokeLocal(
    caller: VerticalCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    operation: string,
    input?: unknown,
    options?: InvokeOptions,
    signedPeer?: SignedRelayProof,
  ): Promise<unknown> {
    return (await this.verticalStub(caller, tenantId, scopeId, undefined, signedPeer)).invoke(operation, input, options);
  }

  /**
   * D-90, K-77 step 3 (a proposed amendment): a process run the calling app started here by a queued
   * call, as that app reads it through its own peer door (`runStatus` on the peer stub), or null.
   */
  async verticalRunStatusLocal(caller: VerticalCaller, tenantId: TenantId, scopeId: ScopeId, runId: string): Promise<ProcessRunStatus | null> {
    const stub = await this.verticalStub(caller, tenantId, scopeId);
    return stub.runStatus ? stub.runStatus(runId) : null;
  }

  /**
   * D-90: whether `operation` is one this deployment declares a query (`operationQueriesOf`), or
   * undefined for a name no registered module binds, which the scope's own door then refuses.
   */
  servesQuery(operation: string): boolean | undefined {
    return this.operations.has(operation) ? this.queries.has(operation) : undefined;
  }

  /**
   * D-94: answer one operation of a contract the PLATFORM calls (`PLATFORM_CALLED_CONTRACTS`) in a
   * scope served here, as the system principal of the module that offers it, through the system
   * door every platform pass takes (`openSystemDoor`): the module registered, the scope live, its
   * switch on. Authority is the module's own grants, the keys its offer seated
   * (`platformCalledOfferKeysOf`); the operation still checks them. A contract or operation no
   * registered module offers is refused as a conflict: the deployment does not serve what its model
   * says, which a redeploy settles, and nothing ran.
   */
  async answerPlatformContractLocal(
    tenantId: TenantId,
    scopeId: ScopeId,
    contract: string,
    operation: string,
    input?: unknown,
    options?: InvokeOptions,
  ): Promise<unknown> {
    const offerer = platformCalledOffererOf(this.moduleOffers, contract, operation);
    if (offerer === null) {
      throw substratError('conflict', `no module of this deployment offers ${operation} for ${contract}`);
    }
    const door = await this.openSystemDoor(offerer as ModuleId, tenantId, scopeId);
    return this.buildStub(tenantId, scopeId, undefined, undefined, door).invoke(operation, input, options);
  }

  /**
   * Move one peer's kill switch on a scope served HERE (#1706) — the far end of
   * `revokeFromPeer` / `restoreToPeer` for a hosted scope. Nothing is audited here; the
   * platform writes the admin rows around this call, as for the schedule switch.
   * #2029: through `switchInScope`, so the move releases a rewind's hold on the peer once it
   * lands, as a module's does. #2030: `tenantHeld`, the platform's word that the peer holds a
   * live tenant-level grant, which this deployment has no directory to read.
   */
  async peerSwitchLocal(
    scopeId: ScopeId,
    vertical: string,
    to: 'on' | 'off',
    opts?: { tenantHeld?: boolean; fence?: string },
  ): Promise<PeerSwitchOutcome> {
    return peerSwitchOutcome.parse(
      await this.switchInScope(
        'peer',
        scopeId,
        verticalSlug.parse(vertical),
        to,
        new Date().toISOString(),
        opts?.tenantHeld ?? false,
        opts?.fence,
      ),
    );
  }

  // -- the cross-vertical far ends (#1705 PR 2) --------------------------------
  // The shared control plane runs the cross-vertical phase for every hosted edge and reaches the
  // scopes over `/internal/exported-events`, `/internal/import-state` and `/internal/import-events`,
  // which land here. The platform resolved the pair and the tenant; what runs HERE is what only
  // this deployment can decide: what its own code exports and to whom, and what its own code
  // imports and runs. Each verb first proves the scope is one this deployment serves
  // (`assertServesLocally`), because a CP-less host has no directory and an unprovisioned DO
  // answers every read with a plausible empty result.

  /** The producer's release after a watermark (#1705), for a scope served HERE. */
  async exportedEventsLocal(tenantId: TenantId, scopeId: ScopeId, raw: ExportReadInput): Promise<ExportedBatch> {
    const input = exportReadInput.parse(raw);
    await this.assertServesLocally(tenantId, scopeId, 'readExportedEvents');
    return this.readExportsThroughDoor(input, tenantId, scopeId);
  }

  /**
   * #2029: a producer's export read, through the CONSUMER's peer door: the consumer's grants on
   * this scope decide what leaves it, so a consumer the rewind hold keeps off must hold nothing
   * here, exactly as a switched-off one does. Gated and pinned like every door call; held, the
   * producer answers every key missing, so the edge pauses rather than reading past the hold.
   */
  private async readExportsThroughDoor(input: ExportReadInput, tenantId: TenantId, scopeId: ScopeId): Promise<ExportedBatch> {
    const stub = this.scopeStub(scopeId);
    const door = await this.openDoor('peer', input.consumer, scopeId);
    try {
      return exportedBatch.parse(await door.through((instance) => stub.exportedEventsRead(input, tenantId, scopeId, { instance })));
    } catch (err) {
      if (!this.isHeldRefusal(err)) throw err;
      return exportedBatch.parse(await stub.exportedEventsRead(input, tenantId, scopeId, { held: true }));
    }
  }

  /**
   * The consumer's imports and watermarks (#1705), for a scope served HERE. The served-here
   * check comes FIRST, before the "this deployment imports nothing" answer. That answer is a
   * fact about this code, but given for a scope this deployment does not serve, it would tell the
   * platform the scope imports nothing, when the truth is that the platform asked the wrong
   * deployment. The platform reads the former as a disagreement with its registry, and must
   * hear the latter as a refusal.
   */
  async importStateLocal(tenantId: TenantId, scopeId: ScopeId): Promise<ImportState> {
    await this.assertServesLocally(tenantId, scopeId, 'importState');
    if (this.crossVertical.consumes().length === 0) return { consumes: [], cursors: [] };
    return importState.parse(await this.scopeStub(scopeId).importStateRead());
  }

  /** Apply a producer's batch (#1705) to a scope served HERE, through the peer door's gate. */
  async importEventsLocal(tenantId: TenantId, scopeId: ScopeId, batch: ImportBatch): Promise<ImportResult> {
    await this.assertServesLocally(tenantId, scopeId, 'deliverToPeer');
    return this.deliverToPeer(tenantId, scopeId, batch);
  }

  /**
   * The replay lever's far end (#1705 PR 3), for a consumer scope served HERE. The platform
   * resolved the producer and wrote the intent row. What runs here is the move itself, in this
   * deployment's own store, under the platform's `replayId`. Nothing is audited here, as for the
   * switches: the admin rows are the platform's.
   */
  async importCursorLocal(tenantId: TenantId, scopeId: ScopeId, raw: ImportCursorMoveAt): Promise<ImportCursorMoved> {
    const input = importCursorMoveAt.parse(raw);
    await this.assertServesLocally(tenantId, scopeId, 'moveImportCursor');
    return this.moveInScope(scopeId, input);
  }

  /** The move in this host's own scope DO, on the real clock (host code may read it). */
  private async moveInScope(scopeId: ScopeId, at: ImportCursorMoveAt): Promise<ImportCursorMoved> {
    return importCursorMoved.parse(await this.scopeStub(scopeId).importCursorMove({ ...at, now: Date.now() }));
  }

  /**
   * `HostAdmin.moveImportCursor` (#1705 PR 3): the peer switch's shape. Resolve, audit the
   * intent, move where the scope's storage is (the delegation for a hosted scope, this host's
   * own DO otherwise), and audit the outcome. Every attempt leaves a row, and a failed one
   * says why.
   */
  private async moveImportCursorAt(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    raw: ImportCursorMove,
  ): Promise<ImportCursorMoved> {
    const move = importCursorMove.parse(raw);
    if (this.cpLess) {
      throw substratError(
        'unavailable',
        'moveImportCursor needs the directory to resolve the producer — the platform moves a watermark, ' +
          'and reaches this deployment through /internal/import-cursor',
      );
    }
    const rec = await this.cp.getScopeRecord(tenantId, scopeId);
    if (!rec) throw unknownScopeForTenant(tenantId, scopeId);
    const source = await importCursorSourceOf(
      (t, v) => this.admin.resolveVerticalInstance(t, v),
      { tenantId, scopeId, vertical: rec.vertical },
      move.from,
    );
    // Where the write lands is the peer switch's rule: a scope bound to a vertical is served by
    // that vertical's deployment, and its watermark lives there. Without a delegation that
    // refusal stands (`assertServedHere`) rather than a move in the placeholder namespace.
    const delegation = rec.vertical !== null ? this.importCursorDelegation : undefined;
    if (!delegation) this.assertServedHere(rec, scopeId, 'moveImportCursor');
    await this.validateScopeAccess(tenantId, scopeId, 'moveImportCursorAt');
    // #2114: the replay's id is also its audit `operationId`, so the scheduled settle pairs and
    // closes the lever's rows exactly as it does the kill switches'.
    const replayId = ulid();
    const target = { tenantId, scopeId, vertical: rec.vertical };
    const base = { operationId: replayId, replayId, mode: move.mode, from: move.from, source: source.scopeId };
    await this.recordAdmin(actor, 'moveImportCursor', target, null, { ...base, phase: 'intent', reason: move.reason });
    // #2114: every outcome row goes through the kernel's `recordAuditOutcome`, as the kill
    // switches' do (#2089). One that cannot be written is logged with the replay id, never
    // swallowed; the call still answers with the move's own error (or, applied, with the move and
    // `auditWarning`), and the scheduled settle closes the intent as `unknown`.
    const recordOutcome = (row: { phase: 'applied' | 'failed' } & Record<string, unknown>) =>
      recordAuditOutcome(() => this.recordAdmin(actor, 'moveImportCursor', target, null, { ...base, ...row }), {
        flow: 'import-cursor',
        operationId: replayId,
        phase: row.phase,
      }, (message, fields) => console.error(message, fields));
    const at: ImportCursorMoveAt = { move, source: source as ImportCursorMoveAt['source'], replayId };
    let moved: ImportCursorMoved;
    try {
      moved = delegation
        ? importCursorMoved.parse(await delegation.move({ tenantId, scopeId, at }))
        : await this.moveInScope(scopeId, at);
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
  }

  /** #1705 PR 3: the promote gate's question, over two stored manifests (`exportBreaksOf`). */
  private exportBreaksBetween(
    actor: PlatformActorId,
    producer: string,
    outgoingManifest: string | null,
    incomingManifest: string | null,
  ): Promise<ExportBreak[]> {
    return exportBreaksOf({
      admin: this.admin,
      actor,
      producer,
      outgoing: exportsOfManifestJson(outgoingManifest),
      incoming: exportsOfManifestJson(incomingManifest),
      readImports: (slug, versionId) => this.versionImports(slug, versionId),
    });
  }

  /**
   * #1756: the bind gate's question for one install (`bindExportBreaksOf`), from the directory.
   * The serving pointer is read only when the scope is on a serving script before or after the
   * move, the one case it decides anything, and the incoming version's manifest comes from the
   * row the caller already holds.
   */
  private async bindBreaks(
    actor: PlatformActorId,
    scope: Scope,
    incoming: VersionRow,
    servingRef?: string | null,
  ): Promise<ExportBreak[]> {
    return bindExportBreaksOf({
      admin: this.admin,
      actor,
      scope,
      incoming: { id: incoming.id, verticalSlug: incoming.vertical_slug },
      ...(servingRef !== undefined ? { servingRef } : {}),
      serving: await this.servingPointerOf(scope, servingRef),
      readExports: async (versionId) => exportsOfManifestJson(await this.manifestOf(versionId, incoming)),
      readImports: (slug, versionId) => this.versionImports(slug, versionId),
    });
  }

  /**
   * The serving pointer of `scope`'s vertical, read only when the scope is on a serving script
   * before or after a move (`servingRef`), the one case it decides what the scope runs.
   */
  private async servingPointerOf(scope: Scope, servingRef?: string | null): Promise<ServingPointer | null> {
    const vertical = scope.vertical && (scope.servingRef || servingRef) ? await this.cp.readVertical(scope.vertical) : undefined;
    return this.servingPointerFromVertical(vertical);
  }

  private servingPointerFromVertical(vertical: VerticalRow | null | undefined): ServingPointer | null {
    if (!vertical?.serving_ref || !vertical.serving_version_id) return null;
    // K-65 (#3539 part 2): an install on an earlier major runs that major's version.
    const earlier = earlierMajorsOf(vertical.earlier_majors).map((m) => ({ ref: m.ref, versionId: m.versionId }));
    return { ref: vertical.serving_ref, versionId: vertical.serving_version_id, ...(earlier.length ? { earlier } : {}) };
  }

  /**
   * Whether this scope can be selected by the additional-tenant broker rollout (K-74). An issuer's
   * broker binding alone does not prove that the issuer has a live mail receiver. A serving
   * reference the registry cannot place is unproven even if the scope has a bound version.
   * Like `versionImports`, this reads platform code metadata without an access row per wake.
   */
  async scopeSupportsTenantBrokerRollout(scope: Scope): Promise<boolean> {
    const verdict = await this.brokerRetirementVerdict(scope);
    return verdict === 'withoutSweepHandOff' || verdict === 'leaves';
  }

  /**
   * K-74, G (#3473): whether this scope may leave the drain (`DELIVERY_DRAIN_RETIRED`): it passes
   * {@link scopeSupportsTenantBrokerRollout}, and its running version was recorded at push as one
   * whose scopes hand a sweeper's report to their broker (`platformBrokerSweepHandOff`, #4281). A
   * version pushed before that record, or built on an older adapter-cloudflare, keeps the drain.
   */
  async scopeLeavesDrain(scope: Scope): Promise<boolean> {
    return (await this.brokerRetirementVerdict(scope)) === 'leaves';
  }

  /**
   * K-74, G and H (#3473): where this scope stands for leaving the drain, read from the stored
   * manifest of the version it runs. The two predicates above are views of it, and the fleet census
   * counts it, so the pass and the census cannot disagree about a scope.
   * - `exempt`: no app, the Auth Server or another issuer, whose mail takes its own path (D).
   * - `unreadable`: the app or its serving reference cannot be placed, no running version, or a
   *   manifest that is missing, not this app's or not an object.
   * - `withoutBroker`: the version does not carry the platform's broker (`platformBroker`).
   * - `withoutSweepHandOff`: it does, but was not recorded as handing a sweeper's report to it (#4281).
   * - `leaves`: both recorded.
   */
  async brokerRetirementVerdict(scope: Scope): Promise<BrokerRetirementVerdict> {
    if (!scope.vertical || scope.vertical.split('/').at(-1) === 'auth-server') return 'exempt';
    const vertical = await this.cp.readVertical(scope.vertical);
    if (!vertical) return 'unreadable';
    if (vertical.install_spec) {
      const provides = registerVerticalInput.shape.provides.parse(JSON.parse(vertical.install_spec).provides);
      if (provides?.includes('oidc-issuer')) return 'exempt';
    }
    const serving = this.servingPointerFromVertical(vertical);
    if (scope.servingRef && serving?.ref !== scope.servingRef && !serving?.earlier?.some((major) => major.ref === scope.servingRef)) {
      return 'unreadable';
    }
    const versionId = runningVersionOf(scope, serving);
    if (!versionId) return 'unreadable';
    const version = await this.cp.readVersion(versionId);
    if (!version?.manifest_json || version.vertical_slug !== scope.vertical || (!scope.servingRef && !version.deployment_ref)) return 'unreadable';
    const manifest: unknown = JSON.parse(version.manifest_json);
    if (manifest === null || typeof manifest !== 'object') return 'unreadable';
    const broker = storedDeployManifest.shape.platformBroker.safeParse(Reflect.get(manifest, 'platformBroker'));
    if (!broker.success || broker.data !== true) return 'withoutBroker';
    const recorded = storedDeployManifest.shape.platformBrokerSweepHandOff.safeParse(Reflect.get(manifest, 'platformBrokerSweepHandOff'));
    return recorded.success && recorded.data === true ? 'leaves' : 'withoutSweepHandOff';
  }

  /**
   * #3539 (K-65): the refusal promoting `incoming` over any of `bases` earns if the vertical is
   * listed, each distinct version judged once, or null. The first that refuses is the one named.
   */
  private async releaseWithinMajor(
    vertical: string,
    bases: readonly (VersionRow | undefined)[],
    incoming: VersionRow,
    servesMajors = false,
  ): Promise<string | null> {
    const side = (v: VersionRow) => ({ id: v.id, version: v.version, manifestJson: v.manifest_json });
    const seen = new Set<string>();
    const distinct = bases.filter((b): b is VersionRow => !!b && !seen.has(b.id) && !!seen.add(b.id));
    // A first promote (nothing named, nothing served) is judged against nothing.
    if (distinct.length === 0) return null;
    for (const base of distinct) {
      const refusal = releaseWithinMajorRefusal({ vertical, base: side(base), head: side(incoming), classify: classifyRelease, servesMajors });
      if (refusal) return refusal;
    }
    return null;
  }

  /** #2178: refuse running `incoming` where any of `froms` ran, each distinct version judged once. */
  private async assertNoStrandFrom(
    froms: readonly (string | null | undefined)[],
    afterId: string,
    held: VersionRow,
    receipts: readonly InstallsReconciled[] = [],
  ): Promise<void> {
    const after = await this.manifestOf(afterId, held);
    const judged = [...new Set(froms)].filter((f): f is string => !!f && f !== afterId);
    for (const from of judged) assertNoBindingShapeBreak(await this.manifestOf(from, held), after);
    // What each group of installs is judged from, and how (`strandJudgmentsOf`, one rule for both adapters).
    for (const r of receipts) {
      for (const j of strandJudgmentsOf(r, judged, afterId)) assertNoBindingShapeBreak(await this.manifestOf(j.from, held), after, j.opts);
    }
  }

  /** A version's stored manifest, from the row the caller already holds when it is that one. */
  private async manifestOf(versionId: string, held: VersionRow): Promise<string | null> {
    return versionId === held.id ? held.manifest_json : ((await this.cp.readVersion(versionId))?.manifest_json ?? null);
  }

  /**
   * #2178: refuse moving `scope` (a bind, or a route with `servingRef`) onto code that strands
   * people a link bound — any scope, fork or preview included, since bound people live in its own
   * spine. No acknowledgement passes it.
   */
  private async assertBindingShapesKept(scope: Scope, incoming: VersionRow, servingRef?: string | null): Promise<void> {
    const move = scopeMoveOf(scope, incoming.id, servingRef, await this.servingPointerOf(scope, servingRef));
    // A primary scope is also judged from the version it last reconciled: until then, a retirement
    // the running version declares has not reached it (`PROVISIONED_VERSIONS_SQL`).
    if (!move) return;
    const receipt = isPrimaryScope(scope) ? [installReconciled(scope, move.before)] : [];
    await this.assertNoStrandFrom([move.before], move.after, incoming, receipt);
  }

  /**
   * The served-here gate (#1705 PR 2), from whichever source of truth this host has.
   *
   * With a directory, the directory decides: the record must exist for this (tenant, scope), and
   * the shared control plane refuses a scope bound to a vertical (`assertServedHere`). Role rows
   * are not consulted, because a directory-backed host provisions without projecting them.
   *
   * CP-less, which is every pushed vertical, there is no directory. The scope must have been
   * provisioned in THIS deployment's namespace, for THIS tenant (`ScopeDO.servesTenant`).
   *
   * A scope this host does not hold is refused `conflict`, not `not_found`: over `/internal` a
   * 404 means "this deployment predates the route", and the platform reads it as exactly that.
   * One exception: the SHARED control plane (a directory host with delegations) refuses a scope
   * bound to a vertical `unavailable`, through `assertServedHere`, the same answer its peer door
   * gives. It never mounts these routes, so no `/internal` caller meets that answer.
   */
  private async assertServesLocally(tenantId: TenantId, scopeId: ScopeId, verb: string): Promise<void> {
    if (!this.cpLess) {
      const record = await this.cp.getScopeRecord(tenantId, scopeId);
      if (!record) {
        throw substratError('conflict', `${verb} cannot answer for scope ${scopeId}: the directory has no such scope for tenant ${tenantId}`);
      }
      this.assertServedHere(record, scopeId, verb);
      return;
    }
    if (!(await this.scopeStub(scopeId).servesTenant(tenantId))) {
      throw substratError(
        'conflict',
        `${verb} cannot answer for scope ${scopeId}: this deployment holds no scope provisioned for tenant ` +
          `${tenantId} under that id — the platform resolved the scope to a deployment that does not serve it`,
      );
    }
  }
  /**
   * What one pushed version imports from other verticals (#1705 PR 2), from its stored manifest:
   * the control plane's cross-vertical narrowing reads this to decide which scopes it calls.
   *
   * Deliberately NOT through `admin.versionManifest`, which writes an access-log row per read.
   * The narrowing asks once per distinct running version on every pass and every kick. Audited,
   * the log would grow with fleet × tick rate + request rate, for a read of the platform's own
   * code metadata (a version's declared edges, which a push put there), not of a tenant's data.
   * Throws `not_found` for a version the registry does not know under that vertical, which the
   * narrowing reports and treats as "cannot say" rather than "imports nothing".
   */
  async versionImports(verticalSlug: string, versionId: string): Promise<ManifestImports> {
    const v = await this.cp.readVersion(versionId);
    if (!v || v.vertical_slug !== verticalSlug) {
      throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
    }
    return importsOfManifestJson(v.manifest_json);
  }

  /**
   * What one pushed version declares about connection landings (#2316), from its stored manifest:
   * the connector pass reads it for each install's running version. Unaudited for the reason
   * {@link versionImports} is: it is the platform's own code metadata, read every pass.
   */
  async versionConnectionLandings(verticalSlug: string, versionId: string): Promise<ManifestConnectionLandings> {
    const v = await this.cp.readVersion(versionId);
    if (!v || v.vertical_slug !== verticalSlug) {
      throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
    }
    return connectionLandingsOfManifestJson(v.manifest_json);
  }

  /**
   * What one pushed version declares about vertical-defined connectors (vertical-connectors.md
   * §6.4), from its stored manifest: the connector proxy reads it for the running version on every
   * call. Unaudited for the reason {@link versionImports} is.
   */
  async versionConnectors(verticalSlug: string, versionId: string): Promise<ManifestConnectors> {
    const v = await this.cp.readVersion(versionId);
    if (!v || v.vertical_slug !== verticalSlug) {
      throw substratError('not_found', `unknown version ${versionId} for app '${verticalSlug}'`);
    }
    return connectorsOfManifestJson(v.manifest_json);
  }
}

/** A ledger row -> the wire entry, the attribution re-nested (#1054). */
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
    listUsdPer1TUnits: r.list_usd_per_1t_units ?? null,
  });
}

