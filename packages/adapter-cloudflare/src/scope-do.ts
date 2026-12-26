import type { EntityGrantShape, FacetMoveRunProgress, FacetRouteBackHeld, FacetRouteByWake, RoleDefinition } from '@substrat-run/contracts';
import { REWIND_REFUSED } from './rewind-refusal.js';
import { EXECUTOR_ROUTE_NOT_DUE, type ExecutorRouteNotDue } from './executor-route.js';
import { SYSTEM_DOOR_MOVED, type SystemDoorMoved } from './system-door.js';
import { DurableObject } from 'cloudflare:workers';
import {
  PRODUCTION_ENVIRONMENT,
  ATTACHMENT_ADDED,
  ATTACHMENT_REMOVED,
  CAPTURE_REFUSALS,
  attachmentRecord,
  type AttachmentRecord,
  type UploadLinkPolicy,
  type UploadLinkView,
  type SourceReadRedeemBody,
  type SourceReadRedeemed,
  type SourceReadSettleBody,
  type SourceUploadRedeemBody,
  type SourceUploadRedeemed,
  type SourceUploadSettleBody,
  domainEvent,
  domainEventInput,
  eventId,
  instant,
  objectRef,
  entityObjectRef,
  assertModuleEmittableType,
  assertKernelAuthoredType,
  toWireFailure,
  type WireFailure,
  grantRefFromProof,
  principalId,
  principalBecomeCapabilityInput,
  principalBindLinkInput,
  scopeId as scopeIdOf,
  tenantId as tenantIdOf,
  platformRequestInput,
  platformRequestId,
  MAX_PENDING_SWEEP_RUNS,
  SWEEP_RUNS_KIND,
  type DomainEvent,
  type DomainEventInput,
  type PlatformRequestInput,
  type PlatformRequestId,
  type PlatformRequestEntry,
  type PlatformRequestFilter,
  type Coverage,
  type EntitlementView,
  type Decision,
  type EntityRef,
  type EventAuthorization,
  type PermissionKey,
  type PrincipalId,
  type ProcessRunStatus,
  type VerticalSlug,
  type ScopeId,
  type ScopeDumpTable,
  type ScopeDumpChange,
  type ScopeDumpChanges,
  type ScopeDumpPage,
  type ScopeDumpPageTable,
  type ScopeDumpSample,
  type ScopeCopyEstimate,
  SCOPE_DUMP_PAGE_MAX_BYTES,
  type ScopeQueryResult,
  type ScopeTable,
  type DenialFilter,
  type DenialSummary,
  type PermissionDenial,
  type RefusalFilter,
  type RefusalRecord,
  type ScopeTablePage,
  type TenantId,
  SCOPE_TABLE_PAGE_MAX,
  SCOPE_QUERY_ROW_MAX,
  listLimitOf,
  pageOf,
  countedPageOf,
  requestFingerprint,
  substratError,
  errorCodeOf,
  assertReplayableDump,
  DUMP_OBJECTS_QUERY,
  dumpObjectsOf,
  isRuntimeTable,
  type DumpObjectRow,
  replayDumpObjects,
  dumpObjectsAudit,
  type DumpObjectsPlan,
  type ModuleObjectsRecord,
  type ScopeDumpObject,
  REDRAIN_BATCH,
  storeOperationKeyOf,
  SCOPE_DUE_HOST_KEY,
  FRESHNESS_HEARTBEAT_MINUTES,
  scopeQueryParams,
  type ScopeQueryParams,
} from '@substrat-run/contracts';
import {
  ulid,
  DO_SQL_LIMITS,
  unknownRoleError,
  createUlid,
  type UlidMint,
  assertAllowed,
  ConnectionSealingKeyUnavailableError,
  noSealingKeyMessage,
  sealTo,
  assertReadOnlyQuery,
  refuseEntitlement,
  platformRequestHistoryQuery,
  pruneSweepReports,
  platformRequestOf,
  type PendingPlatformRequestRawPage,
  type PlatformRequestRawRow,
  PLATFORM_REQUEST_COLUMNS,
  readPendingPlatformRequest,
  readPendingPlatformRequestPage,
  PLATFORM_REQUEST_REDACTION_SQL,
  platformRequestRedactionParams,
  platformRequestRedactionQuery,
  intentPayloadCarriesSubject,
  redactSubjectJobRuns,
  eraseSubjectFromModules,
  readSubjectPage,
  moduleErasurePlan,
  type ModuleErasurePlan,
  redactSubjectScopeText,
  assertRowLimit,
  assertRowOffset,
  JOB_RUN_PATCH_SQL,
  JOB_RUN_CLAIM_SQL,
  JOB_RUN_RENEW_SQL,
  JOB_RUN_BEGIN_SQL,
  JOB_RUN_MISS_SQL,
  JOB_RUN_MISS_SETTLE_SQL,
  admissionMissOutcome,
  JOB_LEASE_EXPIRED_NOTE,
  JOB_STEP_RECORD_SQL,
  JOB_PASS_OPEN_SQL,
  JOB_RUN_LIVE_PASSES_SQL,
  JOB_PASS_STAMP_SQL,
  JOB_PASS_LIST_SQL,
  jobPassPageArgs,
  PASS_RECORDS_ON,
  type JobPassOpen,
  type JobPassPage,
  type JobPassRow,
  DELIVERY_ERROR_REDACTION_SQL,
  REDACTED_DELIVERY_NOTE,
  type PlatformRequestRedactionCandidate,
  type SubjectRedactionCounts,
  seatScopeTuple,
  delegatedRevokeSql,
  writeExplicitTupleIn,
  grantEntityShapeIn,
  grantEntityShapeOnceIn,
  grantEntityShapeUnheldIn,
  topUpEntityGrantShapes,
  applyScopeMembershipIn,
  scopeMembershipStateIn,
  withoutTenantRoles,
  declaredRoleSource,
  declaredEntitlementSource,
  scopeMembershipTakenIn,
  byCheckedNode,
  EXECUTOR_OWED_LIMIT,
  type ExecutorOwed,
  applyScopeRoleChange,
  recordScopeMembership,
  scopeRoleTupleOf,
  type ScopeMembershipChange,
  type ScopeMembershipResult,
  type ScopeMembershipState,
  type ScopeMembershipWrite,
  type ScopeRoleWriter,
  changeScopeRole,
  revokeScopeRoles,
  scopeRoleHolders,
  type RoleBound,
  type ScopeRoleHolder,
  assertModuleDeclared,
  noteDeclaredKeys,
  noteReservedKeys,
  SCOPE_SEATED_ROLES_SQL,
  type RoleState,
  type RoleShape,
  inUnitRoleRefusal,
  loadedRoleSetRefusedRole,
  reservedRoleSetRefusedRole,
  reservedGrantRefusal,
  reservedRoleRefusal,
  reservedShapeRefusal,
  type DeclaredPermissions,
  effectiveRoleGrantQuery,
  switchRecordedOff,
  switchSystemSchedules,
  peerGrantsStatus,
  systemGrantsStatus,
  systemScheduleState,
  systemSwitchedOff,
  type SwitchOutcome,
  type SwitchSql,
  type OutboxSubscriber,
  OUTBOX_PRUNED_DDL,
  streamPosition,
  rowSequencesOf,
  outboxSubscribersOf,
  pruneDrainedOutbox,
  prunableOutbox,
  outboxPruneHourStart,
  outboxPruneLapOpen,
  outboxPruneSummaryOf,
  outboxSubscriberDigest,
  OUTBOX_PRUNE_BATCH,
  OUTBOX_RETENTION_DAYS,
  type OutboxPruneAlarmAnswer,
  type SwitchedOff,
  type PeerGrantsRow,
  type SystemGrantsEntry,
  type SystemScheduleState,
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
  type ScopedSql,
  PermissionDenied,
  assertImpersonationAdmitted,
  allowancePauseWriteRefusal,
  assertImpersonationWrites,
  assertModuleEnqueueableKind,
  impersonationStampOf,
  type ConsumerHandler,
  type GuardPredicate,
  type ModuleRegistration,
  type OperationContext,
  type OperationHandler,
  type PermissionChecker,
  type Holdings,
  type SqlMigration,
  createAtomic,
  type RunSub,
  NotSearchable,
  isSearchIndexTable,
  countDumpRows,
  planDumpSample,
  sampleFilters,
  sampleGraph,
  rowCountTable,
  searchIndexPlans,
  NotListable,
  listIndexPlans,
  moduleMigrations,
  REGISTERED_MIGRATIONS,
  registeredMigrationsOf,
  MIGRATION_DIGEST_FENCE_DDL,
  MIGRATION_DIGEST_MARK_LEGACY,
  assertJournalDumpCoherent,
  assertMigrationSql,
  migrationDivergence,
  migrationFailedError,
  migrationSetDivergence,
  migrationSteps,
  planMigrations,
  type MigrationStep,
  // #2993 part 3: the scope's type, recorded here and read at wake, decides which modules it runs.
  HOME_SCOPE_TYPE,
  SCOPE_TYPE_META_KEY,
  // #2995: and its parent, recorded here beside it, which the doors of a CP-less host read.
  PARENT_SCOPE_META_KEY,
  provisionedParent,
  operationNotInScopeType,
  provisionedScopeType,
  scopeTypePlanOf,
  scopeTypeRoleRefusal,
  scopeTypeRuns,
  listQuery,
  cursorOf,
  type ListIndexPlan,
  type PageParams,
  searchLimit,
  searchMatchExpression,
  searchQuery,
  type SearchHit,
  type SearchIndexPlan,
  type SearchOptions,
  ATTACHMENT_TEXT_DDL,
  ATTACHMENT_BYTES_SQL,
  ATTACHMENT_CONDEMNED_DDL,
  ATTACHMENT_SWEEP_LICENCE_DDL,
  ATTACHMENT_SWEEP_LICENCE_TABLE,
  WIRE_NONCE_DDL,
  WIRE_NONCE_FULL,
  carryWireNoncesIn,
  claimWireNonceIn,
  isWireNonceTable,
  isWireNonceWrite,
  type WireNonceClaim,
  type WireNonceMemo,
  executorWalks,
  readDueExecutorRows,
  clearOrphanSweepLicence,
  condemnLicensedOrphanAttachments,
  consumeOrphanSweepLicence,
  licensedOrphanIds,
  recordOrphanSweepLicence,
  refuseUnlicensedOrphanSweep,
  refuseCondemnedAttachment,
  refuseCondemnedInDump,
  rowlessAttachmentIds,
  attachmentRecordOfRow,
  enqueueAttachmentText,
  reconcileAttachmentText,
  readAttachmentTextPage,
  ATTACHMENT_TEXT_TAKE_MAX_ROWS,
  takeAttachmentTextPage,
  attachmentTextCensus,
  type AttachmentTextCarryPage,
  type AttachmentTextCarryRow,
  queueAttachmentTextBackfill,
  startAttachmentTextBackfill,
  type AttachmentTextBackfillBatch,
  readAttachmentTextRecheckPage,
  requeueUnsupportedAttachmentText,
  startAttachmentTextRecheck,
  type AttachmentTextRecheckPage,
  recordAttachmentText,
  searchAttachments,
  type AttachmentRowShape,
  type ExtractionOutcome,
  IDEMPOTENCY_DDL,
  REFUSALS_TABLE_DDL,
  REFUSALS_INDEX,
  refusalInsert,
  refusalOf,
  markGuardRefusal,
  REFUSALS_REBUILD,
  refusalsAdmitGuards,
  assertIdempotencyKey,
  assertPermissionKey,
  idempotencyLookupQuery,
  idempotencyPruneStatement,
  idempotencyRecordStatement,
  idempotencyOptedOutMessage,
  replayFor,
  type IdempotencyRow,
  entityVersionQuery,
  entityVersionOf,
  assertIfMatch,
  type InvokeOptions,
  OUTBOX_ENTITY_INDEX,
  ENTITY_SEQ_SQL,
  entitySeqParams,
  SCHEDULE_STATE_DDL,
  ScheduleClaims,
  SCHEDULE_STATE_REBUILD,
  scheduleStateHasKind,
  VERTICAL_EVENTS_DDL,
  EXPORT_HOPS_SQL,
  emptyImportResult,
  IMPORT_CURSORS_SQL,
  IMPORT_CURSOR_OF_SQL,
  OUTBOX_MARK_SQL,
  exportedSinceQuery,
  emittedSinceQuery,
  emittedReportOf,
  EMITTED_REPORT_CAP,
  noteTransitionInto,
  withTransitions,
  type TransitionTally,
  type EmittedReport,
  IMPORT_CURSOR_ADVANCE_SQL,
  IMPORT_RECORD_SQL,
  moveImportCursor,
  CrossVerticalRegistry,
  exportReadPlan,
  EXPORT_PREVIOUS_SQL,
  exportDue,
  exportReadQuery,
  planExportBatch,
  withheldNote,
  type ExportRow,
  JOB_RUN_DDL,
  JOB_RUN_DUE_AT,
  jobRunListLimit,
  SYSTEM_DOOR_WAIT,
  type EntityVersion,
  type EntityVersionRow,
  type JobRunFilter,
  type JobRunPatch,
  type JobRunScope,
  type JobRunClaim,
  type JobRunRow,
  type JobDueKey,
  type JobStepRow,
  type LiveChange,
  type LiveNudge,
  ancestorsWithin,
  type ScheduleStateKind,
} from '@substrat-run/kernel';
import type {
  PeerCoverage,
  OfferSpec,
  PeerSpec,
  VerticalCaller,
  BecomeCapabilityInput,
  BoundedBecomeMint,
  BoundedBindLinkMint,
  BoundedBecomeRevoke,
  BoundedUnbind,
  BecomeLinkState,
  PrincipalBecomeCapabilityInput,
  PrincipalBindLinkInput,
  CapabilityExchange,
  CapabilityId,
  CapabilityFilter,
  CapabilityPage,
  CapabilityRecord,
  CheckSubject,
  ExportedBatch,
  ExportReadInput,
  ImportBatch,
  ImportedEvent,
  PushedImport,
  ImportResult,
  ImportState,
  ImportCursorMoveAt,
  ImportCursorMoved,
  ImpersonationSession,
  Instant,
  MintedCapability,
  ModuleId,
  OperationTarget,
  PlatformActorId,
} from '@substrat-run/contracts';
import {
  isUpgradeRequest,
  readSubscription,
  LIVE_DECIDE_ATTEMPTS,
  LIVE_FANOUT_LIMIT,
  LIVE_PRINCIPAL_HEADER,
  LIVE_SCOPE_HEADER,
  LIVE_SUBSCRIBE_PATH,
  LIVE_TENANT_HEADER,
  LIVE_WITHIN_HEADER,
  LIVE_EXPIRES_HEADER,
  LIVE_CLOSE,
  LIVE_SOCKETS_PER_PRINCIPAL,
  decodeLiveWithin,
  liveInstant,
  liveRefusal,
  liveRefusalStatus,
  fromHeaderText,
  READS_EMAIL_HEADER,
  READS_SOCKET_PATH,
  READS_TABLE_HEADER,
  type LiveSubscription,
  type LiveWithin,
} from './live-reads.js';
import { replyOf, unwrapReply, type DoReply } from './do-reply.js';
import { listedScopeObject } from './scope-object.js';
import {
  assertNotSupervised,
  HOLDS_DATA_TABLES,
  SCOPE_RPC,
  SUPERVISOR_OWNED_METHODS,
  type SCOPE_CALL_TENANT_ARG,
  type SCOPE_TENANT_QUESTIONS,
  type ScopeRpcMethod,
  type SupervisorOwnedMethod,
  type LiveAdmission,
  type LiveAdmitRequest,
  type ReadsAdmission,
  type ReadsMessageAnswer,
  type ReadsPassAnswer,
  type ReadsSocketTurn,
  type SupervisedReadsSocket,
  type LiveCatchUp,
  type LiveSocketsHandle,
  type SupervisedLiveSocket,
  type SupervisedReply,
  type ScopeBrokerMethod,
  type ScopeDirectoryMethod,
  type ScopePlatformCall,
  type ScopePlatformSwitches,
  noForwardedMethod,
} from './scope-facets.js';
import { argsWithSignedTables } from './signed-dump.js';
import {
  FACET_COPY_KEY,
  FACET_MOVE_KEY,
  FACET_MOVE_MAX_STALLS,
  FACET_MOVE_STALL_MS,
  FacetMoveStalled,
  facetMoveStalledFor,
  noteFacetMoveStopped,
  FACET_ROLLBACK_KEY,
  FACET_ROLLBACK_REQUEST_KEY,
  FACET_ROUTE_BY_WAKE_KEY,
  type FacetRollbackFence,
  type FacetRollbackRequest,
  type FacetRollbackRequestAnswer,
  type FacetRollbackWithdrawn,
  facetRollbackDueAt,
  type RouteBackRefusal,
  ROUTE_BACK_STATE,
  OBJECT_COPY_KEY,
  type FacetMoveCopyProgress,
  type FacetRollbackProgress,
  SCOPE_CLASS_KEY,
  SCOPE_TRANSITION_KEY,
  SCOPE_TRANSITION_LEASE_MS,
  type ScopeTransitionClaim,
  type ServedCall,
  classMoveTarget,
  copyAndSeal,
  facetMoveBackoffMs,
  FacetMoveClaimLost,
  FacetMoveError,
  definiteMoveFailure,
  FacetMovePaused,
  FACET_MOVE_MAX_COPIED_TRIES,
  FACET_MOVE_OBJECT_LIMIT_BYTES,
  facetMoveSizeRefusal,
  facetMoveTriesDetail,
  facetMoveProgressOf,
  type FacetMoveStopped,
  type FacetMoveRequestAnswer,
  FACET_MOVE_WAKE_BUDGET_MS,
  facetMoveWakeLeaseMs,
  FACET_MOVE_CALL_HOLD_MS,
  facetMoveDueAt,
  lifecycleKey,
  stalledOnce,
  stalledOut,
  SEALED_SOURCE_CAPTURE_REFUSAL,
  SCOPE_TRANSITION_FENCE_KEY,
  SCOPE_TRANSITION_ISSUED_KEY,
  SUPERSEDED_TRANSITION_REFUSAL,
  type FacetMoveCheck,
  type FacetMoveProgressFacts,
  type FacetMoveRegistration,
  type FacetMoveSide,
  type FacetMoveWakeOptions,
  type ScopeClass,
  type ScopeClassRecord,
  type ScopeWorkState,
} from './scope-facet-move.js';
import { CallDoor } from './call-door.js';
import { OperationQueue } from './serialization.js';
import type { AnalyticsEngineDatasetLike } from './connector-calls.js';
import { reconcileOnWake } from './reconcile-on-wake.js';
import { asyncLocalStorageClass, meterScopeWorkEntries, ScopeWorkMeter, type ScopeWorkCount } from './scope-work.js';
import { assertNoRuntimeStorage, doScopedSql, doBuiltColumnsOf, doRedactionSql, doSpineSql } from './sql.js';
import { tableExists } from './table-exists.js';
import {
  actorOf,
  admitImport,
  admitPeer,
  bindingReleases,
  boundContractsOfApp,
  keysStillNeeded,
  stampReleased,
  type ImportHandler,
  applyContractBindings,
  personalWithheldFrom,
  withoutPersonal,
  boundOfferedKeys,
  PERSON_CONTRACT_OFFER,
  boundToPeerDeclarations,
  capPeerDeclarations,
  ENVIRONMENT_PEER_CAP_META_KEY,
  type PeerSeatCap,
  collectOffers,
  collectPeers,
  switchPeer,
  peerSubjectRef,
  subjectGrantState,
  type RecordedOffCarry,
  type ContractBindingTo,
  type ContractBindingsApplied,
  type OfferDeclarations,
  type PeerDeclarations,
  assertNoSecret,
  CAPABILITY_DDL,
  UPLOAD_LINK_DDL,
  DOWNLOAD_LINK_DDL,
  STORE_PROOF_DDL,
  mintStoreProof,
  SOURCE_READ_DDL,
  mintSourceRead,
  redeemSourceRead,
  settleSourceRead,
  sourceReadRefused,
  type SourceReadPolicy,
  SOURCE_UPLOAD_DDL,
  continueSourceUpload,
  mintSourceUpload,
  redeemSourceUpload,
  settleSourceUpload,
  sourceUploadRefused,
  type SourceWritePolicy,
  redeemStoreProof,
  confirmStoreProof,
  createAttachmentVerbs,
  inspectUploadLink,
  resolveDownloadLink,
  redeemUploadLinkInTransaction,
  type UploadLinkInspection,
  COPY_ORIGIN_DDL,
  ENTITY_STATE_MOVES_DDL,
  SWITCH_FENCES_DDL,
  SCOPE_MEMBERSHIP_DDL,
  TABLE_OWNERS_DDL,
  assertMigrationLeavesLedgerAlone,
  recordOwnershipSteps,
  runMigrationStatements,
  splitSqlStatements,
  executableSqlStatements,
  blankSqlComments,
  type TableStep,
  CAPABILITY_EXCHANGE_OPERATION,
  CAPABILITY_BECOME_MINT_OPERATION,
  becomeMintCheck,
  mintBecomeCapabilityAsPrincipal,
  CAPABILITY_BIND_MINT_OPERATION,
  bindLinkMintCheck,
  mintBindLinkAsPrincipal,
  revokeBecomeCapabilityAsPrincipal,
  readBecomeLinkStates,
  ENTITY_UNBIND_OPERATION,
  allowedFor,
  unbindEntityHolderBounded,
  capabilityAttachmentWriteRefused,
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
  assertNoCallerPurge,
  isUnreachableParent,
  PURGE_ALARM_MIN_GAP_MS,
  PURGE_BATCH,
  PURGE_DUE_BY_EVENT,
  CADENCE_DUE_BY_ALARM,
  cadenceDueAt,
  consumeScheduleDue,
  dueByEventSchedulesOf,
  noteScheduleDue,
  readScheduleDue,
  scheduleDueAt,
  type DueSchedule,
  assertWaitsNameProcesses,
  createJobVerbs,
  PROCESS_NO_STARTER_NOTE,
  processStepRefusal,
  assertProcessApproval,
  assertProcessUnchanged,
  refuseHeldEntity,
  watchHeldTarget,
  type ProcessAnswerTally,
  survivingChanges,
  totalChanges,
  type ProcessPass,
  declaredJobsOf,
  assertProcessReplay,
  processDelegationOf,
  startedUnderOf,
  peerCallerAt,
  processRunStatusFor,
  jobRunDueAt,
  jobRunEndedOutbox,
  startThenRun,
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
  JOB_DEFER_MS,
  type DeclaredJob,
  type JobDeclarations,
  heldPurgePass,
  purgeDueAt,
  readPurgeLap,
  lifecycleRefusal,
  pausedSql,
  pausedUntilAt,
  purgeHeldBy,
  type PurgeGateFacts,
  assertModuleIdNotReserved,
  assertPlatformRequestRoom,
  CONNECTOR_DISPATCH_REQUESTED_BY,
  MODULE_INTENT_ROOM_PARAMS,
  MODULE_INTENT_ROOM_SQL,
  INTENT_CAPS_BROKER,
  intentCapsLifted,
  MAX_PENDING_CONNECTOR_DISPATCHES,
  purgeDueOf,
  purgeOnlyKeysOf,
  runPurgePass,
  type PurgePass,
  refuseTrashedTarget,
  assertBoundOperations,
  checkHeldOperationsOf,
  sharedReadChecksOf,
  countChecks,
  noteUncheckedCompletion,
  assertReadsTogether,
  READ_TOGETHER_LIMITS,
  answerToken,
  runReadsTogether,
  type HeldCursors,
  type ReadTogetherLimits,
  type ReadTogetherOptions,
  type TogetherAnswer,
  type TogetherFailure,
  type TogetherRead,
  type CheckTally,
  registerTrashTargets,
  withheldKeysFor,
  capCoverage,
  delegationCeilingOf,
  delegationThroughBindings,
  callRolesOf,
  withCallRoles,
  delegationStampOf,
  outsideCeiling,
  assertDelegatedRead,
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
  exchangeCapability,
  exchangeBecomeLinkById,
  type CapabilityExchangeDeps,
  guardSecrets,
  mintBecomeCapability,
  redactSecrets,
  redactSecretText,
  moduleLog,
  asyncInvocationId,
  asyncLinePass,
  type AsyncLinePass,
  resolveCapabilitySession,
  revokeCapabilityAsPlatform,
  readCapabilityPage,
  domainEventOf,
  facetEvents,
  readDeadLetters,
  readLifecycleFlow,
  readOperationSeries,
  readHistory,
  readInvocation,
  readUndrainedOutbox,
  walkEventCause,
  walkEventEffects,
  type UndrainedRead,
  type ConsumerDelivery,
} from '@substrat-run/kernel';
import { assertSameAttachmentGate, attachmentGateOf, decideAttachmentRemove, type AttachmentGate } from '@substrat-run/kernel';
import { readPersonProfile, type PersonProfileAt } from '@substrat-run/kernel';
import {
  EVERY_TABLE, OutsideStopped, WriteNotes, changesSchema, emptyRecord, recordStatement, schemaOf, tablesNamed,
  tablesWritten, textMarks, type CheckedAt, type ReadRecord, type SchemaRow, type ScopeSchema,
  type TableSet, type TextMarks,
} from '@substrat-run/kernel';
import {
  READ_SIGNAL_CLOSE, READ_SIGNAL_LIMITS, READ_SIGNALS_ON, READ_SIGNALS_VERSION, readTableSchema, stillClean,
  type ReadSignalLimits, type ReadTable,
} from '@substrat-run/kernel';
import { READS_TAG } from './read-signals.js';
import {
  judgeReadAnswers, markOutsideMembers, ReadSignalSession, socketStateOf, type ReadRecorder, type SignalSocket, type SocketState,
  type WatchedCheck,
} from '@substrat-run/kernel';
import type { ScopeWorkTrigger } from '@substrat-run/kernel';
import { COPY_RESTORE_FENCE_LAPSED, copyRestoreFenceLapsed, orphanSweepVersionRefusal, type CopyRestoreFence } from '@substrat-run/kernel';
import type {
  DrainedEvent,
  EventFacetInput,
  EventFacetResult,
  HistoryEntry,
  EventId,
  CauseChain,
  EffectsTree,
  InvocationEvents,
  DeadLetter,
  LifecycleFlowInput,
  LifecycleFlowResult,
  OperationSeriesInput,
  OperationSeriesResult,
  Page,
  LifecycleDelivery,
  ScopeLifecycle,
  StoredScopeLifecycle,
  SubjectReadPage,
  SubjectReadRequest,
} from '@substrat-run/contracts';
import { createDoTupleChecker, createLocalControlPlaneReader, scopeTupleReader, type ControlPlaneReader } from './checker.js';
import { clearSettledIntentIn, settlePlatformRequestIn, type PlatformRequestSettle } from '@substrat-run/kernel';
import { loadDropsRowsOf, SCOPE_COPY_LEASE_MS, ulidTime } from '@substrat-run/kernel';
import { uniqueIndexParts } from './unique-index-sql.js';
import { cutRowsInsert } from './capture-cut-sql.js';
import { GENERATED_COLUMNS_SQL, quotedColumnList, withoutGeneratedColumns } from '@substrat-run/kernel';
import { callTraceIdOf, handoffOutcome, reportHandoff, traceIdOf, type BrokerMessage, type BrokerTelemetrySink } from '@substrat-run/kernel';
import { currentTraceparent } from '@substrat-run/kernel/invocation-line';
import { analyticsBrokerSink, brokerTelemetryDataset } from './broker-telemetry.js';
import {
  DELIVERY_HANDOFF_KEY,
  DELIVERY_MODE_KEY,
  HANDOFF_ROUNDS,
  deliveryModeAfter,
  handoffAfterFailure,
  handoffDue,
  handoffPending,
  mergeHandoff,
  sameMarks,
  type DeliveryModeState,
  type HandoffState,
} from './delivery-handoff.js';
import { registerPlatformDeliveryBroker } from './delivery-broker-platform.js';
import { advanceMarks, brokerName, deliveryModeOf, eventsOwed, handoffQueries, messagesOf, NEWEST_EVENT_SQL, pastUnowedEvents, senderDeliveryOf } from '@substrat-run/kernel';
import {
  DELIVERY_HANDOFF_ENV,
  intentStateOf,
  intentStateQuery,
  eventLakeStateOf,
  eventLakeStateQuery,
  type EventLakeState,
  type DeliveryMode,
  type HandOffOptions,
  type HandoffMarks,
  type IntentState,
} from '@substrat-run/kernel';
import type { DeliveryBrokerRpc } from './delivery-broker-do.js';
import { scopePromptOf, type ScopePromptEnv } from './scope-prompt.js';
import { SCOPE_SWEEPER_NAME, kickPlatformDrain, runScopeDueWork, type ScopePurgeAnswer, type ScopeSweepHost } from './scope-sweeper-do.js';
import { OUTBOX_PRUNE_ALARM_KEY, outboxPruneAlarmStateOf, outboxPruneWakeWanted, type OutboxPruneAlarmState } from './outbox-prune-alarm.js';
import { freshnessNextDue } from './freshness-verdict.js';
import { SCOPE_WAKE_KEY, keepRegisteredMeanwhile, kickControlPlane, runWake, wakeAfterCommit, wakeDueAt, type CommitWork, type ScopeWakeState, type WakeAnswer, type WakeKick, type WakeWork } from './scope-wake.js';
import { CARRIED_AWAY_KEY, COPY_MARK_CLEARED_KEY, KEPT_COPY_REFUSAL, KEPT_DIVERGENT_KEY, LOAD_STAMP_KEY, STORE_LOCAL_META_KEYS, WRITE_REVISION_KEY, carriedAwayDump, isCopyMarkInsert, isWriteStatement, type CarriedAway, type KeptCopy, type LoadMarker, assertSpineTablesBuilt, clearCopyMarker, dumpRowsInsert, isSpineTable, markCopyOrigin, repointScopeGrants, settleCopiedWork, emittedHere, IS_COPY_SQL, CLEAN_ROOM_COPY_SQL, isCopyLoad, isLifecycleWrite, readLifecycle, settleLifecycleAfterLoad, writeLifecycle, spineColumnAdditions, type RepointSource } from '@substrat-run/kernel';
import { GRANT_CHILDREN_INDEX_DDL, SHAPE_MARKER_INDEX_DDL, grantedEntitiesForContext, type ShapeCursor } from '@substrat-run/kernel';
import {
  allRequirementsQuery,
  anyRequirementQuery,
  assertHeldForMark,
  contextFence,
  entityOfRef,
  fencedRootsOf,
  fencedRowsPredicate,
  registerContextFence,
  releaseKeySql,
  requireKeySql,
  requirementsAbove,
  type Requirement,
} from '@substrat-run/kernel';

/**
 * `defineScopeDO` — one Durable Object per scope, the CF analogue of a single
 * `SqliteScopeHost` scope runtime (D-14). It closes over a CODE-TIME module set
 * (a DO cannot receive handler closures over RPC), builds the kernel spine in
 * its own SQLite, and runs each operation inside `ctx.storage.transaction` — the
 * async transaction API that commits on success and rolls back on a throw even
 * across an `await` (verified in workerd), the direct analogue of the pure
 * adapter's `BEGIN IMMEDIATE … COMMIT/ROLLBACK`.
 *
 * The coordinator (`CloudflareScopeHost`) owns the directory, the entitlement
 * gate, and audit; the DO owns per-scope execution: migrations, guards,
 * handlers, emits, the outbox→consumer dispatch loop, entity links, and local
 * permission evaluation (scope tuples here, tenant tuples via ControlPlaneDO).
 */

export interface ScopeDoEnv {
  /**
   * The shared directory DO — the source of tenant-level tuples + roles for a
   * scope whose `permission_source` is still 'control-plane'. Optional: a scope
   * that has been projected (or a CP-less vertical, docs/architecture/scope-local-
   * permissions.md) evaluates permissions locally and needs no binding.
   */
  CONTROL_PLANE?: DurableObjectNamespace;
  /**
   * The version REGISTRY id of the vertical version this script serves (#1242) —
   * injected at deploy as a `plain_text` binding, refreshed by every in-place serve,
   * and stamped into the outbox `version` column at emit (the signals dimension,
   * #1231). Optional: a script deployed before the binding existed, or a test
   * worker, stamps NULL.
   */
  SUBSTRAT_VERSION_ID?: string;
  /**
   * The migration set digest of the version this script serves (#2349), injected at upload
   * beside `SUBSTRAT_VERSION_ID` for a version whose migrations the control plane stores. A pass
   * with migrations pending applies none unless its registered set matches. Optional: an unheld
   * version, a script uploaded before the binding, or a test worker compares nothing.
   */
  SUBSTRAT_MIGRATIONS_DIGEST?: string;
  /**
   * #3316: the Analytics Engine dataset each invocation's rows are counted into, by origin
   * (`scope-work.ts`). Injected at upload; without it nothing is counted and no entry is wrapped
   * at run time beyond one property read.
   */
  SUBSTRAT_SCOPE_WORK?: AnalyticsEngineDatasetLike;
  /** #3316: the vertical's slug, injected at upload beside the dataset, stamped on each point. */
  SUBSTRAT_VERTICAL?: string;
  /** #3316: `live` on the serving script, `preview` on a version's own script, as the upload says. */
  SUBSTRAT_SCRIPT_KIND?: string;
  /**
   * K-69: the control plane's origin and the platform secret, injected into every pushed vertical.
   * With both, a scope that commits work for the platform (a pending intent, an unshipped event)
   * arms its alarm and asks for its own drain (`scope-wake.ts`). Without them nothing is armed: a
   * self-host or a test worker leaves the work to its sweep, as before.
   */
  CONTROL_PLANE_URL?: string;
  PLATFORM_SECRET?: string;
  /** K-58 step 6 (#3374): the control plane's drain door, which the same asks go over where it is bound (`scopePromptOf`). */
  SUBSTRAT_SCOPE_PROMPTS?: ScopePromptEnv['SUBSTRAT_SCOPE_PROMPTS'];
  /**
   * K-74: the app's delivery brokers (`defineDeliveryBrokerDO`), one per (tenant, app). Bound, every
   * commit hands off the events the scope emitted and the intents it raised; unbound, nothing is
   * handed off and delivery stays the control plane's drain. A5 (#3471): the upload binds the
   * platform's (`SubstratDeliveryBrokerDO`), and a scope hands off only while the control plane
   * says the scope is live (`DELIVERY_MODE_KEY`), unless `SUBSTRAT_DELIVERY_HANDOFF`.
   */
  SUBSTRAT_DELIVERY_BROKER?: DurableObjectNamespace;
  /**
   * A5: `always` hands off whatever the control plane says, owing every receiver, as A1–A4 did: for
   * a test worker or a self-hosted script with no control plane. The uploader never sets it.
   */
  SUBSTRAT_DELIVERY_HANDOFF?: string;
  /**
   * #3474: the Analytics Engine dataset the handoff and the broker write their points into
   * (`BROKER_TELEMETRY_BINDING`). Unbound, nothing is written.
   */
  SUBSTRAT_BROKER_TELEMETRY?: AnalyticsEngineDatasetLike;
  /**
   * #3540 (K-69's first step): `event` makes the derived purge schedules (`trash: { purgeAfterDays }`)
   * due by the trashed rows themselves. The scope arms its one alarm for its earliest due row, and the
   * alarm runs them for this scope alone, through the vertical's own host once a pass has left them to
   * it, or by asking this deployment's scope sweeper (`SWEEPER`) to; the sweeper's pass then runs
   * none, and only re-arms the alarm, which makes it the safety net. Unset (the default), or with no
   * `SWEEPER` bound, the pass runs them on their cadence, as before. The hosted control plane's
   * uploader binds it on every script it uploads or serves (`PURGE_DUE_BINDING`).
   */
  SUBSTRAT_PURGE_DUE?: string;
  /**
   * K-69 (#3540): `alarm`, with `SUBSTRAT_PURGE_DUE=event`, runs this scope's ordinary schedules from
   * its own alarm too: a fixed cadence is due at its last run plus the cadence, and the sweeper's pass
   * only re-arms the alarm. Unset (the default), the pass runs them, as before. The hosted control
   * plane's uploader binds it on every script it uploads or serves (`CADENCE_DUE_BINDING`).
   */
  SUBSTRAT_CADENCE_DUE?: string;
  /**
   * K-69, K-74: `alarm` gives this scope's executor first attempts an owner other than the sweeper,
   * where its alarm already takes the retries (`SUBSTRAT_CADENCE_DUE=alarm` and a pass's word): a first
   * attempt the operation's own tail did not make (an isolate lost between the commit and the drain)
   * is made by the alarm, `executorFirstAttemptGraceMs` after its event, and the pass then reads none.
   * Unset (the default), the pass makes them, as before; nothing binds it yet (`EXECUTOR_FIRST_DUE_BINDING`).
   */
  SUBSTRAT_EXECUTOR_FIRST_DUE?: string;
  /**
   * D-85: `on` records each container pass of this scope's job runs (`jobPassOpen`): what it ran on,
   * from when to when, and how it ended. Unset (the default), no pass record is written. The uploader
   * binds it from the control plane's `VERTICAL_PASS_RECORDS` (`PASS_RECORDS_BINDING`).
   */
  SUBSTRAT_PASS_RECORDS?: string;
  /**
   * B18 (K-74, owner decision 2026-12-08): `broker` lets this scope's pending-intent caps stop
   * refusing while its intents are its broker's: the broker bound and the scope told `live` for
   * production (`intentCapsLifted`). Unset (the default), the caps refuse as they always did. The
   * uploader binds it for the apps the control plane's `VERTICAL_INTENT_CAPS_BROKER` names
   * (`INTENT_CAPS_BINDING`).
   */
  SUBSTRAT_INTENT_CAPS?: string;
  /** #3540: the deployment's scope sweeper (`defineScopeSweeperDO`), bound as the platform binds it. */
  SWEEPER?: DurableObjectNamespace;
  /**
   * Track B (`scope-facet-move.ts`): `on` lets a scope as an object move itself into a facet on its
   * own wake, once a move is registered on it (`requestFacetMove`). Unset (the default), a registered
   * move stays inert. Set in no environment.
   */
  SUBSTRAT_SCOPE_FACET_MOVE?: string;
  /**
   * #4361 row 6 (RFC live-client §4): `on` opens the signal socket of `GET /api/reads` on this scope,
   * and the passes behind it. Unset (the default), the socket answers `501` and pages poll. Bound by
   * the uploader for the apps the control plane's `VERTICAL_READ_SIGNALS` names (`READ_SIGNALS_BINDING`),
   * which only TEST's control plane sets.
   */
  SUBSTRAT_READ_SIGNALS?: string;
  /**
   * Track B: the supervisor class a scope moves into, in an app that runs both classes: the scope
   * supervisor exported under a class name of its own beside the object form. Bound by no upload.
   */
  SCOPE_SUPERVISED?: DurableObjectNamespace;
}

/**
 * #3540: who asks a scope for a purge pass (`runPurgeSweep`). `alarm` is the scope's own alarm,
 * through its sweeper; `deferrable` is a pass whose sweeper can take that alarm's call, so a scope
 * whose purges are due by event answers it `byAlarm`. Absent is a pass that cannot, which is run.
 */
export type PurgeSweepMode = 'alarm' | 'deferrable';

/**
 * #3540: the storage KV key of the scope's purge alarm — the pair the alarm asks its sweeper to run,
 * which a commit names and the alarm does not otherwise know, and the instant before which no purge
 * run is asked again (`notBefore`, set after a run that made no progress). KV, not SQL, as the wake's
 * state is: what the scope's rows say is due is read from them every time (`purgeDueAt`).
 */
export const PURGE_ALARM_KEY = 'substrat:purge-alarm';
/**
 * K-69: the margin a pass's arm judges a lost or late alarm by (`armAlarmBy`): work due by now plus this,
 * with the alarm unset or set more than this after it. Above an alarm's ordinary firing delay, so an
 * alarm about to fire is not one.
 */
export const OVERDUE_SLACK_MS = 30_000;
/**
 * K-69: where a pass's arm found work due that the alarm did not cover (`armAlarmBy`), until a pass's
 * answer takes it (`takeOverdueSeen`). KV, so it is the object's alone.
 */
export const OVERDUE_SEEN_KEY = 'substrat:alarm-overdue-seen';

/** #3540: what `PURGE_ALARM_KEY` holds. */
export interface PurgeAlarmState {
  readonly tenantId: TenantId;
  readonly scopeId: ScopeId;
  readonly notBefore?: number;
  /**
   * K-69: `notBefore` is a whole cadence after a run that was refused or failed. A pass that finds an
   * ordinary schedule due got through the gates that refused it, so it ends the wait.
   */
  readonly untilPass?: true;
  /**
   * A pass said this scope's sweeper takes `runScopeDue` (`ScheduleTick.alarmRunsDue`), so the alarm
   * covers the `due: 'event'` schedules as well as the purges, and asks that call. Absent, it covers
   * the purges alone, through `runScopePurges`, which every sweeper carrying #3580 answers.
   */
  readonly schedules?: true;
  /**
   * A pass said it leaves this scope's due work to the alarm (`runPurgeSweep` or `dueScheduleGate`
   * asked `deferrable`), so the alarm may run that work itself, through the vertical's own host
   * (`SCOPE_DUE_HOST_KEY`), with no sweeper in between. Absent, the alarm asks the sweeper, as before:
   * a pass from a sweeper older than #3580 runs the purges itself, and two runners would be one too many.
   * `schedules` implies it, since only a deferring pass writes that.
   */
  readonly passDefers?: true;
  /**
   * K-69: a pass said it leaves this scope's executor retries to the alarm (`leavesExecutorRetries`),
   * and the pass now asks the drain for first attempts only. From then on, where `SUBSTRAT_CADENCE_DUE`
   * puts the scope's work on its alarm, the alarm drains the retries as they fall due, through the
   * vertical's own host. Only a pass's word sets it: a sweeper older than the call drains every
   * retry itself, and two runners would be one too many.
   */
  readonly retries?: true;
  /**
   * K-69: a pass left this scope's freshness checks to the alarm (`freshnessByAlarm`), with the windows
   * it judges by, in hours per event type: the alarm runs the check through the vertical's own host
   * when a verdict can change or its heartbeat is due, and a commit that emits a type last judged
   * stale wakes it. Only a pass's word sets it, as `retries`; the pass sends the windows each time.
   */
  readonly freshness?: Readonly<Record<string, number>>;
  /**
   * K-69, K-74: a pass left this scope's executor first attempts to the alarm as well, under
   * `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm`: the deliveries it asked about, by delivery id, with the event
   * type each reads. The alarm makes a first attempt its tail missed once the grace has passed, and the
   * pass reads none. Set beside `retries` only, and only by a pass's word; the alarm's own drain
   * rewrites it with what its host registers, so an executor removed from the app stops arming it.
   */
  readonly firstAttempts?: Readonly<Record<string, string>>;
  /**
   * K-69, K-74: the alarm's own drain did not run through for a first attempt that stayed undelivered
   * (`firstBackoff`), so it asks again later, not at the floor's minute: `misses` runs in a row
   * (the wait doubles with each, to an hour), `until` the epoch millisecond it asks again, and
   * `newest` the newest first attempt already due when the drain began, so one written after it (a
   * commit, or one made while the drain ran) is a new intent: the wake still tracks its own due time,
   * and a commit clears this at once. A drain that runs through clears it too. A field of this
   * record, as `firstAttempts` is: no table, no column.
   */
  readonly firstBackoff?: { readonly misses: number; readonly until: number; readonly newest: string };
  /**
   * K-69: when the alarm's own run last began, epoch milliseconds. Work due by then is work that run met:
   * an alarm it set later for that work (a back-off, a full journal's wait, a held claim) is waiting, not
   * late, so a pass's arm does not call it lost (`armAlarmBy`). An alarm that is unset is still judged.
   */
  readonly metAt?: number;
}

/** K-69, K-74: the longest the alarm waits to ask for a first attempt its drain could not make. */
export const EXECUTOR_FIRST_BACKOFF_MAX_MS = 60 * 60_000;
/** K-69, K-74: the wait after `misses` drains in a row that did not run through: 2, 4, 8 … minutes, to the hour. */
export const executorFirstBackoffMs = (misses: number): number =>
  Math.min(PURGE_ALARM_MIN_GAP_MS * 2 ** Math.min(misses, 20), EXECUTOR_FIRST_BACKOFF_MAX_MS);

/** K-69, K-74: the script binding that puts executor first attempts on the scope's alarm. Unbound everywhere today. */
export const EXECUTOR_FIRST_DUE_BINDING = 'SUBSTRAT_EXECUTOR_FIRST_DUE';
/** K-69, K-74: its one value. */
export const EXECUTOR_FIRST_DUE_BY_ALARM = 'alarm';
/**
 * K-69, K-74: how long after its event a first attempt is the operation's own tail's, before the alarm
 * makes it. Longer than a tail takes (an executor's handler, bounded by its timeout), so the alarm does
 * not make an attempt the tail is still making; and no longer than a lost attempt waited for the pass.
 */
export const EXECUTOR_FIRST_ATTEMPT_GRACE_MS = 5 * 60_000;

const earliestOf = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));

/** #3540: what `dueScheduleGate` answers the host about one `due: 'event'` schedule. */
export interface DueScheduleGate {
  /** When its operation last ran here, for its cadence where its cadence decides. */
  readonly lastRunAt: string | null;
  /** Whether it has run under the form (`readScheduleDue`). */
  readonly established: boolean;
  /** When it is next due, in epoch milliseconds, or null: nothing is, or it is not established. */
  readonly dueAt: number | null;
  /** The pass runs nothing: the scope's alarm runs it, and was armed for it. */
  readonly byAlarm?: true;
  /** K-69: with `byAlarm`, the alarm's work was already overdue and the alarm unset or later: the pass re-armed it. */
  readonly overdue?: true;
  /** To the scope's alarm: this schedule is the alarm's, and its cadence says when (`CADENCE_DUE_BINDING`). */
  readonly byCadence?: true;
}

/**
 * A move side run in place, each call made in a turn of its own, as a call from another object is. A load
 * piece turns foreign keys off (`PRAGMA foreign_keys`), which SQLite ignores inside a transaction, and writes
 * made earlier in the same turn are still in the one the runtime opens around them; one macrotask closes it.
 */
function inOwnTurn(side: FacetMoveSide): FacetMoveSide {
  return new Proxy(side, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/** What a rollback asks the facet beyond `FacetMoveSide`, through the supervisor that forwards it. */
interface RollbackFacet {
  fenceRollback(fence: number): Promise<FacetRollbackFence>;
  sweepFenceFacts(): Promise<{ tenant: string | null }>;
  databaseSize(): Promise<number>;
}

interface RegisteredModule {
  id: string;
  migrations: SqlMigration[];
  /** `migrations` with their digests, and which are held to them (#2066). */
  steps: Promise<readonly MigrationStep[]>;
  consumers: { eventType: string; handler: ConsumerHandler }[];
}

/** A scope's migration journal: `module@version` → the SQL digest it recorded (#2066). */
function readAppliedMigrations(sql: SqlStorage): Map<string, string | null> {
  const rows = sql.exec('SELECT module_id, version, sql_digest FROM _substrat_migrations').toArray() as unknown as {
    module_id: string;
    version: string;
    sql_digest: string | null;
  }[];
  return new Map(rows.map((r) => [`${r.module_id}@${r.version}`, r.sql_digest]));
}

interface DeclaredGuard {
  predicate: string;
  config: Record<string, unknown>;
  declaredBy: string;
}

/** One `connection:<id>` grant tuple as the read-back reads it (#726) — either store. */
interface ConnectionGrantTupleRow {
  subject: string;
  relation: string;
  /** #4857: `scope:<id>`/`tenant:<id>`, or the one entity the key is held on. */
  object: string;
  expires_at: string | null;
}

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
  /** #1242: the version REGISTRY id the script ran at emit. NULL = deployed without
   *  the binding, or the row predates the column. Never decoded into the envelope —
   *  a fact about the process, not event data for module code. */
  version: string | null;
  /** #1237: the event this one reacted to. NULL = nothing was being delivered when
   *  it was emitted, or the row predates the column. */
  caused_by: string | null;
  /** #1237: the invocation this event was emitted during. NULL = none was carried. */
  invocation_id: string | null;
  payload: string | null;
}

/**
 * The key marking a scope DO whose storage was destroyed (`destroyStorage`).
 * Written after `deleteAll()` so it survives the wipe, and never cleared: `reaped`
 * is terminal, so this is the DO's own permanent answer to "am I dead", available
 * without asking the directory.
 */
const REAPED_MARKER = '_substrat_reaped';

/**
 * K-69: the roster's word, held by the scope (`noteServed`): the tenant the platform said this
 * deployment serves the scope for, written where it notes the scope on its sweeper's roster
 * (provision, seat, reconcile) and nowhere else. KV, so no dump carries it to a copy, and `deleteAll`
 * takes it with the scope. Read only where `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm`: there the scope's own
 * alarm acts on nothing without it (`ownPathHeld`).
 */
export const SCOPE_SERVED_KEY = 'substrat:scope-served';

/**
 * The `_substrat_meta` key of the tenant a scope was provisioned for (#1738): written by the first
 * projection, never re-pointed, and what every door's pair check holds a request to (#2016).
 */
const PROVISIONED_FOR_KEY = 'provisioned_for';
/**
 * The `_substrat_meta` key of a sample world's build that is open in a seeded preview (25d A): its
 * start, an ISO instant, written before the world's people are seated and removed once the build has
 * completed. No key is no build open, which is how a scope seeded before the key reads. It is data,
 * not this store's bookkeeping, so a dump carries it and a reused preview's next script reads it.
 * Module code may read it through `ctx.sql`, as it may any spine table, and never write it: `ctx.sql`
 * refuses a write to `_substrat_*`, so only the three methods below change it.
 */
const WORLD_BUILD_META_KEY = 'world_build';


/** #3316, #3466: at most this many of a facet's counts wait for a call to carry them. */
const SCOPE_WORK_PENDING_CAP = 64;

/** A facet's meter stamps nothing (its supervisor does), so its identity is empty and never read. */
const NO_SCOPE_WORK_IDENTITY = {
  tenant: () => null,
  vertical: null,
  scopeId: null,
  objectId: null,
  versionId: null,
  kind: null,
} as const;

/** #2016: the refusal of a write that would re-point a scope's tenant, in one wording. */
const tenantReceiptRefusal = (held: string, asked: string): string =>
  `refused: this scope was provisioned for tenant ${held}, not ${asked}`;

// #2016: the spine tables whose rows say a scope holds state (`ScopeDO.holdsData`) are
// `HOLDS_DATA_TABLES`, shared with the supervisor's forward fence (`scope-facets.ts`).

/** #2016: how a tenant reads against a scope's record (`ScopeDO.tenantVerdict`). */
export type TenantVerdict = 'recorded' | 'inferred' | 'foreign' | 'unknown';

/** #2016: why `tenantId` is foreign to a scope (`held`, the receipt `tenantVerdict` read), in one wording. */
const foreignTenant = (held: string | null, tenantId: string): string =>
  held !== null
    ? tenantReceiptRefusal(held, tenantId)
    : `refused: this scope holds role rows for another tenant and none for ${tenantId}`;

/** #2016: the load refusals `tenantReceiptRefusal` raised, told apart by identity, not by text. */
const tenantRefusals = new WeakSet<Error>();
/** #1722: a load refused because its copy move's lease ran out (`CopyRestoreFence`), told apart
 *  from a store that moved, since the host must not read it as an applied retry. */
const fenceRefusals = new WeakSet<Error>();
/** #2531: a role set refused inside the unit writing it (`refuseRoleSetInUnit`), told apart by identity. */
const roleRefusals = new WeakSet<Error>();

/**
 * #2531: what a unit that writes a role set judges it with, beyond what this scope holds: the
 * reservations of the caller's host (its registered modules and its `permissions`). This class's own
 * are joined in the unit. The set itself is the one the unit writes.
 */
export type RoleJudge = { reserved: string[]; declared: string[] };

/**
 * A unit's judgement, never on the wire: the caller's `judge`, and `loaded` (#2555) when only the
 * roles the scope's state seats, stores or keeps a tombstone of are asked about
 * (`loadedRoleSetRefusedRole`), as this class judges a control-plane-full load of the directory's set.
 */
type UnitJudgement = { judge: RoleJudge; loaded?: boolean };

/** A role row as `applyProjection` writes it. */
type ProjectedRoleRow = { role_key: string; permissions: string; source: string; holder?: 'person' | 'system' | null };
/** One projected entitlement as `_substrat_entitlements` holds it (#304). */
export type ProjectedEntitlementRow = { entitlement_key: string; expires_at: string | null; quota: number | null; plan: string | null };
/** One connection's public sealing key as the scope's `_substrat_connection_keys` holds it (#687). */
export type ProjectedConnectionKeyRow = { connection_id: string; provider: string; key_id: string; public_key: string };

/**
 * One projected table's statements, written out in full so no table name is ever computed (an
 * INSERT with a computed target is what `lint:attachment-writers` refuses). `keys` and `values`
 * are the columns after `tenant_id`, in the order `select` returns them and `insert` and `remove`
 * bind them.
 */
type ProjectedTable = {
  readonly keys: readonly string[];
  readonly values: readonly string[];
  readonly select: string;
  readonly remove: string;
  readonly insert: string;
};
const PROJECTED_TENANT_TUPLES: ProjectedTable = {
  keys: ['subject', 'relation', 'object'],
  values: ['expires_at', 'revoked_at'],
  select: 'SELECT subject, relation, object, expires_at, revoked_at FROM _substrat_tenant_tuples WHERE tenant_id = ?',
  remove: 'DELETE FROM _substrat_tenant_tuples WHERE tenant_id = ? AND subject = ? AND relation = ? AND object = ?',
  insert: 'INSERT OR REPLACE INTO _substrat_tenant_tuples (tenant_id, subject, relation, object, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)',
};
const PROJECTED_ENTITLEMENTS: ProjectedTable = {
  keys: ['entitlement_key'],
  values: ['expires_at', 'quota', 'plan'],
  select: 'SELECT entitlement_key, expires_at, quota, plan FROM _substrat_entitlements WHERE tenant_id = ?',
  remove: 'DELETE FROM _substrat_entitlements WHERE tenant_id = ? AND entitlement_key = ?',
  insert: 'INSERT OR REPLACE INTO _substrat_entitlements (tenant_id, entitlement_key, expires_at, quota, plan) VALUES (?, ?, ?, ?, ?)',
};
const PROJECTED_IDENTITY_LINKS: ProjectedTable = {
  keys: ['provider', 'external_id'],
  values: ['principal_id', 'scope_id'],
  select: 'SELECT provider, external_id, principal_id, scope_id FROM _substrat_identity_links WHERE tenant_id = ?',
  remove: 'DELETE FROM _substrat_identity_links WHERE tenant_id = ? AND provider = ? AND external_id = ?',
  insert: 'INSERT OR REPLACE INTO _substrat_identity_links (tenant_id, provider, external_id, principal_id, scope_id) VALUES (?, ?, ?, ?, ?)',
};
const PROJECTED_CONNECTION_KEYS: ProjectedTable = {
  keys: ['connection_id'],
  values: ['provider', 'key_id', 'public_key'],
  select: 'SELECT connection_id, provider, key_id, public_key FROM _substrat_connection_keys WHERE tenant_id = ?',
  remove: 'DELETE FROM _substrat_connection_keys WHERE tenant_id = ? AND connection_id = ?',
  insert: 'INSERT OR REPLACE INTO _substrat_connection_keys (tenant_id, connection_id, provider, key_id, public_key) VALUES (?, ?, ?, ?, ?)',
};

/**
 * Converge one tenant's rows of a projected table on `want`, writing only the difference: a stored
 * row the snapshot leaves out is deleted, a missing or differing one is written, and an equal one is
 * not touched. The same end state as deleting the tenant's rows and inserting `want` (a duplicate key
 * in `want` ends as its last row, as `INSERT OR REPLACE` left it), without the four or so rows written
 * per unchanged row a full replace costs on every fan-out and reconcile. The difference is taken
 * against the STORED rows, so a row edited behind the projection's back is still repaired. No write
 * statement runs when nothing differs, so an unchanged projection does not even bump the write revision.
 */
function convergeTenantRows(sql: SqlStorage, table: ProjectedTable, tenantId: string, want: readonly Record<string, unknown>[]): void {
  const keyOf = (row: Record<string, unknown>) => JSON.stringify(table.keys.map((k) => row[k] ?? null));
  const desired = new Map<string, Record<string, unknown>>();
  for (const row of want) desired.set(keyOf(row), row);
  const stored = new Map<string, Record<string, unknown>>();
  for (const row of sql.exec(table.select, tenantId)) stored.set(keyOf(row), row);
  for (const [key, row] of stored) {
    if (!desired.has(key)) sql.exec(table.remove, tenantId, ...table.keys.map((k) => row[k]));
  }
  for (const [key, row] of desired) {
    const held = stored.get(key);
    if (held && table.values.every((v) => (held[v] ?? null) === (row[v] ?? null))) continue;
    sql.exec(table.insert, tenantId, ...[...table.keys, ...table.values].map((c) => row[c]));
  }
}

/**
 * #2555: the directory's current permission state for one scope, as a fan-out projects it
 * (`tenantProjection` and the vertical's connection keys), written by a control-plane-full load in
 * its own transaction after the dump's rows are in. The roles are judged there against the state
 * the dump has just brought, with `judge`'s reservations joined with the class's.
 */
export type LoadProjection = {
  tenantId: TenantId;
  roles: ProjectedRoleRow[];
  tuples: { subject: string; relation: string; object: string; expires_at: string | null; revoked_at: string | null }[];
  entitlements: { entitlement_key: string; expires_at: string | null; quota: number | null; plan: string | null }[];
  identities: { provider: string; external_id: string; principal_id: string; scope_id: string | null }[];
  connectionKeys: ProjectedConnectionKeyRow[];
  judge: RoleJudge;
};

/**
 * #2531: a load's role repair, judged and written in the load's own transaction after the dump's
 * rows are in: the vertical's role set for `tenantId`, projected as `projectRolesLocal` projects it.
 * #2555's second step can pass the directory's set through the same field.
 */
export type LoadRoleRepair = { tenantId: TenantId; roles: ProjectedRoleRow[]; judge: RoleJudge };

/** `ProjectedRoleRow` as the reserved-key rule reads it. */
const roleShapeOfRow = (r: ProjectedRoleRow): RoleShape => ({
  key: r.role_key,
  permissions: JSON.parse(r.permissions) as string[],
  ...(r.holder === 'system' ? { holder: 'system' as const } : r.holder == null ? {} : { holder: 'person' as const }),
});

/**
 * The scope spine, as this adapter builds it — one of two hand-written copies (#969).
 *
 * The other is `KERNEL_DDL` in `adapter-sqlite/src/index.ts`, and the two must describe
 * the same schema: this side is production, that side is dev, CI, self-host and escrow.
 * So a new `_substrat_*` table both hosts need, or a new column on a table they both
 * build, is added HERE and THERE — and for a store created before it, to both
 * column-addition lists as well (`applySpineColumnAdditions` below, `ensureSpineColumns`
 * on the pure side).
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
  -- The ';' in this comment is a deliberate tripwire; the DDL must go through
  -- splitSqlStatements, and a naive split(';') fails every scope at construction.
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
    -- NULL on rows written before the field existed -- honestly unrecorded, not empty.
    authorization TEXT,
    -- K-42: the staff actor + session an impersonated operation ran under (JSON
    -- session/by). NULL is the ordinary case -- nobody was impersonating -- and the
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
    -- #1242: the version REGISTRY id of the vertical version the script served when
    -- this event was emitted (the signals version dimension, #1231). NULL = the
    -- script was deployed without the binding, or the row predates the column.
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
  -- #1232: the freshness evaluator's read - MAX(occurred_at) per type, every pass,
  -- over a table that is never pruned. Unindexed, that is a full history scan.
  CREATE INDEX IF NOT EXISTS _substrat_outbox_type_at ON _substrat_outbox (type, occurred_at);
  -- #1334: the drain's read - WHERE drained_at IS NULL ORDER BY id. No existing index
  -- starts with drained_at, so without this one SQLite walks the PRIMARY KEY from the
  -- oldest event forward, stepping over every row a previous pass already shipped. A
  -- drain RETAINS what it marks, so that prefix only grows: the cost of finding the next
  -- batch would rise with the scope's lifetime event count rather than with how far
  -- behind the drain is. Leading with drained_at makes the undrained rows a seekable
  -- range, and the trailing id gives the ORDER BY for free. IF NOT EXISTS in the spine
  -- DDL, which every wake re-runs, so existing scopes get it too.
  CREATE INDEX IF NOT EXISTS _substrat_outbox_drained ON _substrat_outbox (drained_at, id);
  -- D-74: subject access reads every event keyed to one person, and erasure redacts them, both by
  -- subject_id. Partial, so the many events with no subject pay nothing; the trailing id gives the
  -- access read its ORDER BY. IF NOT EXISTS in the spine DDL, so existing scopes get it on wake.
  CREATE INDEX IF NOT EXISTS _substrat_outbox_subject ON _substrat_outbox (subject_id, id) WHERE subject_id IS NOT NULL;
  -- platform-intents.md: durable intents a vertical enqueues (ctx.requestPlatform) for the platform
  -- to drain and execute with HostAdmin authority -- the sandbox-clean way a vertical asks for a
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
  -- #4282: every read of the pending intents (the drain page, the caps, the alarm, the settle of a copy)
  -- filters on status = 'pending', and settled rows stay. Partial, so it holds the pending rows alone
  -- and a settled one pays nothing; an index ends in the rowid, which is the order and the cursor of the page.
  -- IF NOT EXISTS in the spine DDL, so existing scopes get it on wake.
  CREATE INDEX IF NOT EXISTS _substrat_platform_requests_pending ON _substrat_platform_requests (status) WHERE status = 'pending';
  -- K-35: refused permission checks. A denial rolls its operation back, so it is
  -- recorded here OUTSIDE that transaction, on the deny path -- the one event where an
  -- actor's intent and the permission model visibly disagree, witnessed by no other log.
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
    -- every event of a call. A denial joins to nothing but actor and time otherwise --
    -- the operation column names what was attempted, never WHICH attempt -- so "what
    -- else did this request do" cannot reach a refusal, which is the one thing an
    -- incident asks about first. NULL = the transport carried no id (a seed, a test,
    -- an internal call, an attachment RPC), or the row predates the column.
    invocation_id TEXT,
    at TEXT NOT NULL,
    drained_at TEXT
  );
  -- #383 / #1232 / #1288: the platform sweep's per-scope gating state, holding two
  -- families of row that the kind COLUMN -- not the spelling of a key -- tells
  -- apart. Spine (kernel-written), never a module migration. Shared with the pure
  -- adapter from @substrat-run/kernel, so the shape a rebuild produces and the shape
  -- a fresh store gets cannot part company; the column comments are in there.
  ${SCHEDULE_STATE_DDL}
  -- #1577: the resumable-run driver's record and the step ledger of the pass it
  -- currently has in flight. Spine (kernel-written), never a module migration.
  -- Shared with the pure adapter from @substrat-run/kernel so the shape production
  -- builds and the shape a self-host builds cannot part company; the column
  -- comments, and the reason coalescing is NOT a unique index, are in there.
  ${JOB_RUN_DDL}
  -- #1705: cross-vertical delivery. The consumer's journal of what it received (envelope
  -- only) and its watermark per producer, plus the producer-side (type, id) outbox index the
  -- export read seeks on. Shared with the pure adapter from @substrat-run/kernel.
  ${VERTICAL_EVENTS_DDL}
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
  -- #286: the PITR bookmark taken immediately BEFORE a migration pass runs on a
  -- scope that already holds data -- the precise rewind point a backout restores
  -- to. Rows live in the same storage they describe, so a rewind erases the rows
  -- taken after its target, which is exactly right. "pending" names what was about
  -- to apply (module@version list, JSON) for the deployments UI.
  CREATE TABLE IF NOT EXISTS _substrat_migration_bookmarks (
    bookmark TEXT PRIMARY KEY,
    taken_at TEXT NOT NULL,
    pending TEXT NOT NULL
  );
  ${SWITCH_FENCES_DDL}
  ${SCOPE_MEMBERSHIP_DDL}
  ${TABLE_OWNERS_DDL}
  CREATE TABLE IF NOT EXISTS _substrat_tuples (
    subject TEXT NOT NULL,
    relation TEXT NOT NULL,
    object TEXT NOT NULL,
    expires_at TEXT,
    -- K-21: revocation tombstones rather than deletes -- the row stays, the walk
    -- skips it, and it remains readable as evidence.
    revoked_at TEXT,
    PRIMARY KEY (subject, relation, object)
  );
  ${GRANT_CHILDREN_INDEX_DDL};
  ${SHAPE_MARKER_INDEX_DDL};
  CREATE TABLE IF NOT EXISTS _substrat_deliveries (
    event_id TEXT NOT NULL,
    consumer_module TEXT NOT NULL,
    -- Terminal row: when it was delivered (or dead-lettered). Retrying row: when
    -- it was last ATTEMPTED. The column predates retry state (#100) and is NOT
    -- NULL, so it carries both readings rather than forcing a rebuild.
    delivered_at TEXT NOT NULL,
    error TEXT,
    -- Retry state, executors only (#100). Consumers leave the defaults.
    --   next_attempt_at IS NOT NULL  -> pending, due at that time
    --   next_attempt_at IS NULL      -> terminal: error IS NULL delivered, else dead
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    -- #1525: the invocation THIS ATTEMPT ran in, the same id #1237 stamps on every
    -- event of a call. Not the emitting event's -- that one is already on the outbox
    -- and a delivery joins to it through event_id. What that join cannot say is
    -- which call attempted the DELIVERY, and for an executor the two differ by
    -- design: attempt one runs in the emitting call's post-commit tail, every retry
    -- afterwards in a drain that is a different call or none. Moves with the row on
    -- an upsert, like delivered_at, error and attempts -- it describes the
    -- latest attempt, not the first. NULL = that attempt carried no call (a
    -- scheduled drain, an alarm, a seed, an attachment RPC), or the row predates
    -- the column.
    invocation_id TEXT,
    PRIMARY KEY (event_id, consumer_module)
  );
  -- K-69: the executor retries still to make, by when they are due. Partial, so it holds those rows alone
  -- and a delivered or dead row pays nothing: a drain and the alarm find the due retries without walking
  -- the journal or the outbox. IF NOT EXISTS in the spine DDL, so existing scopes get it on wake.
  CREATE INDEX IF NOT EXISTS _substrat_deliveries_retry_due ON _substrat_deliveries (next_attempt_at) WHERE next_attempt_at IS NOT NULL;
  -- Scope-local permissions (docs/architecture/scope-local-permissions.md): the
  -- tenant-level tuples + role definitions PROJECTED into this scope, so the
  -- checker evaluates permissions from local storage instead of reading the shared
  -- control-plane DO per request. Empty until a scope is projected (Phase 2) — until
  -- then permission_source stays 'control-plane' and the RPC path is used.
  CREATE TABLE IF NOT EXISTS _substrat_tenant_tuples (
    tenant_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    relation TEXT NOT NULL,
    object TEXT NOT NULL,
    expires_at TEXT,
    -- K-21 tombstone, mirroring _substrat_tuples: the row stays, the walk skips it.
    revoked_at TEXT,
    PRIMARY KEY (tenant_id, subject, relation, object)
  );
  CREATE TABLE IF NOT EXISTS _substrat_roles (
    tenant_id TEXT NOT NULL,
    role_key TEXT NOT NULL,
    permissions TEXT NOT NULL,
    source TEXT NOT NULL,
    holder TEXT,
    -- A removed role tombstones rather than deletes — a tombstoned role reads as
    -- absent (grants nothing) but stays as evidence.
    revoked_at TEXT,
    PRIMARY KEY (tenant_id, role_key)
  );
  -- Small scope-local key/value store. Today: 'permission_source' ∈
  -- {'control-plane','local'} — which reader the checker uses (default 'control-plane').
  CREATE TABLE IF NOT EXISTS _substrat_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  -- The tenant's entitlements PROJECTED into this scope (#304), so a hosted vertical
  -- reads plan/quota/expiry at request time from local storage instead of a forbidden
  -- control-plane binding — the same projection-on-write model as roles/tuples above,
  -- settling kernel open-question 5 (cache = the projection, invalidated by the fan-out).
  -- No audit columns (granted_at/granted_by stay control-plane-side) and no tombstone:
  -- applyProjection full-replaces, so a revoked grant is simply absent from the next
  -- snapshot. Empty until projected — a console-managed scope reads over RPC instead.
  CREATE TABLE IF NOT EXISTS _substrat_entitlements (
    tenant_id TEXT NOT NULL,
    entitlement_key TEXT NOT NULL,
    expires_at TEXT,
    quota INTEGER,
    plan TEXT,
    PRIMARY KEY (tenant_id, entitlement_key)
  );
  -- The tenant's identity links PROJECTED into this scope (#406), so a CP-less
  -- vertical's auth adapter resolves (provider, externalId) → principal from local
  -- storage at request time instead of a static map compiled into the bundle — the
  -- same projection-on-write model as entitlements above. Keyed like the directory's
  -- _substrat_identities (K-22: tenant-scoped, never global). No audit columns
  -- (created_at and the link/unlink trail stay control-plane-side) and no tombstone:
  -- applyProjection full-replaces, so an unlinked identity is simply absent from the
  -- next snapshot — absence resolves to nothing, which is the fail-closed direction.
  CREATE TABLE IF NOT EXISTS _substrat_identity_links (
    tenant_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    external_id TEXT NOT NULL,
    principal_id TEXT NOT NULL,
    scope_id TEXT,
    PRIMARY KEY (tenant_id, provider, external_id)
  );

  -- Each live connection's PUBLIC sealing key, PROJECTED into this scope (#687), so
  -- module code can seal a value TO a connector before emitting it — the one channel
  -- a CP-less vertical has for handing a connector something the spine must not hold
  -- in the clear. Same projection-on-write model as entitlements and identity links
  -- above, and the same full-replace: a revoked connection's key is simply absent
  -- from the next snapshot, and absence makes sealToConnection refuse, which is the
  -- fail-closed direction.
  --
  -- **Only ever the public half.** Projecting a secret key into a scope is exactly the
  -- failure kernel-design §13.1 names — a key restored by the same dump that restores
  -- its ciphertext reverses every erasure the restore rolled past. The private half
  -- stays in the directory; this row lets the scope WRITE to a connector, never read.
  CREATE TABLE IF NOT EXISTS _substrat_connection_keys (
    tenant_id     TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    provider      TEXT NOT NULL,
    key_id        TEXT NOT NULL,
    public_key    TEXT NOT NULL,
    PRIMARY KEY (tenant_id, connection_id)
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
  -- #116: the request-dedupe table, kernel-owned so no vertical migrates for it.
  ${IDEMPOTENCY_DDL}
  -- #1745: refused transitions, recorded after the rollback like a denial. Kernel-owned.
  ${REFUSALS_TABLE_DDL}
  ${REFUSALS_INDEX}
  -- #1672: capabilities — authority carried by a secret (a link share), and the sessions
  -- an exchange trades that secret for. Shared with the pure adapter from
  -- @substrat-run/kernel so the two cannot part company; the column comments are there.
  ${CAPABILITY_DDL}
  -- Upload links: a short-lived, single-use URL that lets a caller with no session upload ONE
  -- file to ONE entity. Shared with the pure adapter from @substrat-run/kernel.
  ${UPLOAD_LINK_DDL}
  -- #3139: download links, a short-lived URL that lets a caller with no session read ONE file as
  -- the principal who minted it. Shared with the pure adapter from @substrat-run/kernel.
  ${DOWNLOAD_LINK_DDL}
  -- #2996 (K-64): store proofs, a short-lived, single-use proof that an operation checked the key
  -- of one store operation. Spine (kernel-written), shared with the other adapter from the kernel.
  ${STORE_PROOF_DDL}
  ${SOURCE_READ_DDL}
  ${SOURCE_UPLOAD_DDL}
  -- #1686: where a copied scope's data came from, and the event id its own events start above.
  -- Shared with the other adapter from @substrat-run/kernel; the column comments are there.
  ${COPY_ORIGIN_DDL}
  ${OUTBOX_PRUNED_DDL}
  -- #119: the kernel's authorization for one archive/trash move, read by the derived update
  -- trigger. Shared with the other adapter from @substrat-run/kernel; the comments are there.
  ${ENTITY_STATE_MOVES_DDL}
  -- RFC wire-signing §4: the nonces of signed calls this scope accepted, and their count.
  -- Store-local: never dumped, written on the bookkeeping path. Shared with the pure adapter
  -- from @substrat-run/kernel, where the column comments are.
  ${WIRE_NONCE_DDL}
`;

/**
 * Workers RPC carries a plain `Error`'s MESSAGE faithfully and nothing else. A custom
 * subclass (e.g. Zod's `ZodError`, whose `message` is a getter over its issues) arrives
 * on the coordinator side as just its class name, so re-wrap any non-plain error as a
 * plain `Error` before it crosses — the message (which for a ZodError includes the
 * failing path/detail) survives, and contract matchers assert on it.
 *
 * **`name` is NOT a second channel, and this was measured, not assumed** (#113 phase 2,
 * `test/error-taxonomy.test.ts`). Setting `name` on the rewrapped error does not deliver
 * a `name` on the far side: workerd folds it into the message as `"<name>: <message>"`
 * and resets `name` to `'Error'`. So carrying the error taxonomy's code this way would
 * rewrite every error message on the Cloudflare path — `permission denied: perm:use`
 * becomes `PermissionDenied: permission denied: perm:use` — for every log line, every
 * vertical's `onError`, and every UI string.
 *
 * The consequence, stated so it is not re-derived: across THIS boundary a throw carries
 * its message and nothing more. Structure has to travel as a VALUE, which is the
 * discriminated `{ ok, error }` envelope the error-model RFC names as §3's successor.
 * In-process — the SQLite adapter, a handler in the same isolate — the real class
 * arrives and `errorCodeOf` reads it directly.
 */
/**
 * #1864: the kernel's own events (attachments, capability exchanges) written through the
 * context an operation runs in, WITHOUT `ctx.emit`'s refusal of kernel-authored types. Keyed
 * by the context object and never exported, so module code — which can reach `ctx` but not
 * this map — cannot write one. Registered as each context is built.
 */
const kernelEmitters = new WeakMap<OperationContext, (event: DomainEventInput) => void>();

function kernelEmit(ctx: OperationContext, event: DomainEventInput): void {
  const write = kernelEmitters.get(ctx);
  if (!write) throw new Error('kernelEmit: not an operation context this host built');
  write(event);
}

/** What `importDump` takes beside the tables (and `commitStagedDump`, #2450). */
type ImportDumpOptions = {
  /** The directory's recorded-off modules (#1742), switched off on `destScopeId` right after
   *  the replay re-points the grants, in the same event: a dump from before the switch was
   *  pulled carries the grants live and no marker. Needs `destScopeId`, the scope restored. */
  switchOff?: RecordedOffCarry & { at: string };
  /** The scope the dump was captured FROM (#1869), whose grants the re-point moves. */
  sourceScopeId?: ScopeId;
  /** The platform exported this dump itself, so the re-point never falls back (`RepointSource`). */
  exact?: boolean;
  /** #1722: the stamp this load leaves (`LOAD_STAMP_KEY`) — a carry names one, so the copy
   *  it lands can later be wiped under a fence. Without one, a load leaves no stamp. */
  loadStamp?: string;
  /** #1722: load only if this store still holds this load stamp (null: none) and, when
   *  `revision` is given, this write revision (null: never written). Compared inside the
   *  load's transaction, before the first drop; a mismatch throws `precondition_failed`
   *  and the store is untouched. */
  expect?: {
    loadStamp: string | null;
    revision?: string | null;
    /** D-83 (Track B): and whether this store is marked a copy (`is_copy = 1`), which a mark changes
     *  without moving the revision. A move's seal names what its check read, so a mark since refuses it. */
    markedCopy?: boolean;
    /** D-88 (Track B): and the lifecycle this store holds (`lifecycleKey`, null: none), which a delivery
     *  changes without moving the revision. A move's seal names what its check read, so one since refuses it. */
    lifecycle?: string | null;
  };
  /** #1722: the staff resolution of a kept copy, the one load a kept copy takes. It must be
   *  one (the marker set) at this write revision, the one the operator acted on. */
  resolveKept?: { revision: string | null; loadStamp?: string | null };
  /** #2005: the directory says this scope is not primary, so mark it a copy in its own
   *  storage (`markCopyOrigin`) — a carry of a copy that predates the marker brings none. */
  markCopy?: boolean;
  /** #2016: the tenant the platform says this scope belongs to. Recorded as its receipt; a
   *  store whose receipt names another tenant refuses the load (`conflict`) untouched. */
  provisionedFor?: TenantId;
  /** #1722: a copy move's lease (`CopyRestoreFence`). Read against this store's own clock
   *  inside the load's transaction: past `notAfter`, the load is refused and nothing is
   *  written, since a sweep, reap or erasure may already have settled the move. */
  fence?: CopyRestoreFence;
  /** Track B (scope-facets.md §6): a scope class move's fencing token (`ScopeTransitionClaim.fence`).
   *  Inside the load's transaction, a token lower than the highest this object has admitted, or than
   *  the last its own claim issued, is a superseded attempt's: refused as `lapsed`, nothing written. */
  transitionFence?: number;
  /** #2531: the role repair, judged on the seats the load has just written and projected in the
   *  load's transaction. Reached only through `importDumpJudged` / `commitStagedDumpJudged`. */
  roleRepair?: LoadRoleRepair;
  /** #2531: told when the repair was written in the load (it is not on a reaped store). Set by the
   *  judged methods in this object, never sent over the wire. */
  onRolesProjected?: () => void;
  /** #2555: the directory's current permission state, judged and projected last in the load's
   *  transaction. Reached only through `importDumpProjected`; not on a reaped store. */
  projection?: LoadProjection;
  /** #2555: this store's `permission_source` and `entitlements_enforced` stay as they were before
   *  the load, never the dump's. Reached only through `importDumpProjected`. */
  keepPermissionFlags?: boolean;
  /** #2820: told what the load did with the dump's own indexes and triggers, so its answer can say.
   *  Set by the methods in this object, never sent over the wire. */
  onObjects?: (plan: DumpObjectsPlan) => void;
  /**
   * D-83: a scope class move only (`copyAndSeal`). The peer cap the source held when the move read
   * it, as the move's own state and never a dump's row: the load writes it in place of this store's
   * own, since a move is the same scope changing where it lives. `value: null` leaves none, so a
   * store marked a copy reads as capped to nothing. Absent (every other load) ⇒ the store keeps its own.
   */
  movedPeerCap?: { value: string | null };
  /**
   * Track B: a scope class move only (`copyAndSeal`). The scope's attachment text goes with the move
   * (`takeAttachmentTextPage`, after the load), so the load queues no extraction for the attachments
   * it brings back: it only drops the text of attachments it did not. #5260: so does a carry onto
   * another script, whose text pages end with a take that queues what no row stood for. Absent (a
   * restore, a fork) ⇒ the load re-queues extraction as before (`reconcileAttachmentText`).
   */
  carriesAttachmentText?: boolean;
};

/** What a load in pieces takes (`loadStagedStep`): a move's own, and the size of a piece. */
type StagedLoadOptions = Pick<ImportDumpOptions, 'sourceScopeId' | 'exact' | 'markCopy' | 'provisionedFor' | 'expect' | 'transitionFence' | 'movedPeerCap' | 'carriesAttachmentText'> & {
  /** At most this many rows a step (`STAGED_LOAD_PIECE_ROWS`). */
  pieceRows?: number;
  /**
   * Each row of a table with a rowid keeps the rowid it was staged under, which a capture's pages and changes
   * name it by in the source (`stageRows`), so the loaded store takes the capture's later changes by rowid before
   * it closes (`applyLoadedChanges`). Read off the first step and kept with the load. Only for a stage a capture
   * filled.
   */
  keepRowids?: boolean;
};

/** #2555: the `_substrat_meta` keys a control-plane-full load keeps from the destination. */
const PERMISSION_FLAG_KEYS = ['permission_source', 'entitlements_enforced'] as const;

/** A load's answer, its refusals as values (#1722). `roles` (#2531): the repair's role set was refused in the unit. */
type CheckedLoad =
  | { refused: 'changed' | 'kept' | 'lapsed' }
  | { refused: 'tenant' | 'roles'; message: string }
  | { refused: false; switchedOff: SwitchedOff[]; rolesProjected?: true; moduleObjects?: ModuleObjectsRecord };

/** #2450: a commit or a page naming a stage this store no longer holds. */
const STAGE_GONE = 'the staged load is not here any more (another carry replaced it, or it was already loaded); nothing was loaded';
/** A page or a change batch for a stage whose load in pieces has begun (`loadStagedStep`). */
const STAGE_LOADING = 'the staged load is already being loaded here; nothing more was staged';
/** A competing page zero must leave the stage a live copy owns intact. */
const STAGE_IN_PROGRESS = 'a different staged load is in progress; retry after its copy finishes';
// Failed, cancelled and superseded jobs normally discard their stages. This is only a backstop
// for a lost job record: six hours of copying plus one 30-minute lease while done and a possible
// two-lease finish claim. At the default lease, the stage is reclaimable after 7.5 hours, when
// no job can still load it.
const STAGE_MAX_AGE_MS = 6 * 3_600_000 + 3 * SCOPE_COPY_LEASE_MS;

/** A table a load replays (#2450): its schema, and its rows, read when the load reaches them. */
type LoadTable = { name: string; ddl: string; columns: string[]; objects?: ScopeDumpObject[]; rows: () => Iterable<unknown[]> };

/**
 * A staged load's own tables (#2450): `_substrat_stage` (which load, and the next page it takes),
 * `_substrat_stage_tables` (each staged table's name, DDL and columns), `_substrat_stage_objects`
 * (below) and one `_substrat_stage_rows_<n>` per staged table. They hold a carry's pages until the
 * load commits from them, so they are this store's, never its data: no dump carries them, and a
 * load's drops leave them to the commit that reads them.
 */
const STAGE_GLOB = '_substrat_stage*';
const STAGE_TABLES_DDL = [
  `CREATE TABLE _substrat_stage (stage_id TEXT NOT NULL, next_seq INTEGER NOT NULL)`,
  `CREATE TABLE _substrat_stage_tables (ord INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, ddl TEXT NOT NULL, columns TEXT NOT NULL)`,
];
/**
 * #2820: each staged table's own indexes and triggers, for a table whose pages carried them. Created
 * by every page if missing, so a stage opened before it existed still takes pages, and commits with
 * none: as a dump written before objects were carried.
 */
const STAGE_OBJECTS_DDL = `CREATE TABLE IF NOT EXISTS _substrat_stage_objects (name TEXT PRIMARY KEY, objects TEXT NOT NULL)`;
const stageRowsTable = (ord: number): string => `_substrat_stage_rows_${ord}`;
/** How many staged rows a commit reads at a time. */
const STAGE_READ_BATCH = 500;
/** What a load read of this store before its drops took it (`loadOpen`), for its last part (`loadClose`). */
type LoadOpened = {
  before: LoadMarker;
  lifecycleBefore: ReturnType<typeof readLifecycle>;
  receiptBefore: string | null;
  typeBefore: string | null;
  parentBefore: string | null;
  capBefore: string | null;
  flagsBefore: readonly (readonly [string, string | null])[];
};

/**
 * Track B (scope-facets.md §6): a move's load into a facet, or a rollback's into the object form, begun
 * and not yet finished (`loadStagedStep`). Kept in this store's own key-value storage, which no load drops and no dump
 * carries, and written in the same transaction as the step it records. While it is held the store
 * serves nothing (`ensureMigrations`): its tables hold part of a scope.
 */
const STAGED_LOAD_KEY = 'substrat:staged-load';
/**
 * The scope class move's token a stage was opened under (`stagePage`), beside the stage it names: a
 * stage a superseded move or rollback opened is one a later claim may replace. Key-value storage, so
 * no table changes; dropped with the stage.
 */
const STAGE_FENCE_KEY = 'substrat:stage-fence';
/** The revision the stage's last page or change batch ended at, as its stager named it: where a round of changes starts. */
const STAGE_REVISION_KEY = 'substrat:stage-revision';
type StagedLoadState = {
  /** The stage the rows come from: a step naming another begins again. */
  stageId: string;
  destScopeId: string;
  sourceScopeId?: string;
  exact?: boolean;
  markCopy?: boolean;
  provisionedFor?: string;
  opened: LoadOpened;
  /** `rows`: loading table `table` (in name order) after stage rowid `after`; `check`: the foreign
   *  keys of table `table` onwards; `close`: everything in and checked, the last part next. */
  phase: 'rows' | 'check' | 'close';
  table: number;
  after: number | null;
  /** Rows keep their staged rowids (`StagedLoadOptions.keepRowids`). */
  keepRowids?: boolean;
  /** The last round of the capture's changes applied to the loaded rows (`applyLoadedChanges`). */
  round?: LoadedRound;
  /** Why this load takes no rounds of changes, decided when it opened (`roundsRefusalOf`). */
  roundsRefused?: string;
};
/** One round of a capture's changes, as `applyLoadedChanges` takes it: its batch number and the revisions it spans. */
type LoadedRound = { seq: number; fromRevision: string | null; toRevision: string | null };
/** `{ roundsRefused }` where there is a reason, nothing otherwise. */
const optionalRefusal = (reason: string | null): { roundsRefused?: string } => (reason === null ? {} : { roundsRefused: reason });
/** Whether a dumped table's rows have a rowid a capture names them by: not WITHOUT ROWID, and no column takes the name. */
const hasRowid = (table: { ddl: string; columns: readonly string[] }): boolean =>
  !/\bWITHOUT\s+ROWID\b/i.test(table.ddl) && !table.columns.some((c) => ROWID_NAMES.has(c.toLowerCase()));
/** How many rows one step of a load in pieces inserts at most. */
export const STAGED_LOAD_PIECE_ROWS = 5_000;
const STAGED_LOAD_REFUSAL =
  'a load into this store is not finished (a scope move loads it in pieces); it serves nothing until the load ' +
  'finishes, or the copy is wiped';

/** How many rows a dump page reads from a table at a time; each batch is read to its end. */
const DUMP_READ_BATCH = 500;

/**
 * A capture's own tables and triggers (#2450): what lets a copy page a scope that never stops
 * taking writes. `_substrat_capture` holds one row per copy reading this store (its id, when it was
 * last asked for, the schema its pages read), `_substrat_capture_changes` the rows written since
 * (table, rowid, and the batch that served it, null until one did), and three triggers per dumped
 * table log every insert, update and delete there, once for every open capture. They exist only
 * while a capture is open: the last one to end drops them all. Never in a dump.
 */
const CAPTURE_GLOB = '_substrat_capture*';
const CAPTURE_TABLES_DDL = [
  `CREATE TABLE IF NOT EXISTS _substrat_capture (copy_id TEXT PRIMARY KEY, touched_at INTEGER NOT NULL, schema TEXT NOT NULL, triggers INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS _substrat_capture_changes (
     copy_id TEXT NOT NULL, tbl TEXT NOT NULL, rid INTEGER NOT NULL, batch INTEGER,
     PRIMARY KEY (copy_id, tbl, rid)) WITHOUT ROWID`,
];
/**
 * How long a capture nobody asks for stays open: one copy lease. A copy's job renews its lease at
 * least every quarter of it, and asks the source at every step, so a capture this idle belongs to
 * a copy that has stopped, and its triggers would only cost every write a log row.
 */
const CAPTURE_IDLE_MS = SCOPE_COPY_LEASE_MS;
/** How many logged rows one batch of changes serves at most, before its byte cap. */
const CAPTURE_BATCH_ROWS = 2_000;
/**
 * The batch from which a copy still behind is cut (#2450). A set of rows larger than one batch that
 * the app keeps rewriting is logged again as fast as it is served, so the log never runs empty. The
 * batches before this one drain what the pages left behind, so the cut holds little more than what
 * was written since the last batch. Below the 50 batches of a moving source a copier reads before it gives
 * up; a cut's own batches all answer the cut's revision, so however many they are, none counts.
 */
const CAPTURE_CUT_BATCH = 10;
/** A cut copy's log is kept under this name, which no trigger writes to: its rows stay as they were cut. */
const cutLogOf = (copyId: string): string => `cut:${copyId}`;
/** The rows of the `n`th dumped table, as copy `copyId`'s cut found them. */
const cutRowsTable = (copyId: string, n: number | ''): string => `_substrat_capture_cut_${copyId}_${n}`;
/** Rowids per `IN (…)`: a Durable Object's SQLite binds at most 100 parameters to a statement. */
const CAPTURE_IN_CHUNK = 90;
const CAPTURE_GONE = CAPTURE_REFUSALS.gone;
const CAPTURE_SCHEMA_MOVED = CAPTURE_REFUSALS.schemaMoved;
const CAPTURE_EXPRESSION_INDEX = CAPTURE_REFUSALS.expressionIndex;
/** A write the capture path takes: one whose target is a capture table or a capture trigger. */
const CAPTURE_STATEMENT =
  /^\s*(?:CREATE TABLE IF NOT EXISTS|INSERT INTO|UPDATE|DELETE FROM|DROP TABLE IF EXISTS|CREATE TRIGGER|DROP TRIGGER IF EXISTS)\s+"?_substrat_capture(?:\b|_)/;
const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const quoteText = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/** One unique index's key columns, each with the collation the index compares it under. */
type UniqueKey = {
  /** Each key term: a column, or (an index on an expression) the expression's own text. */
  terms: ({ column: string; collation: string } | { expression: string; collation: string })[];
  /** A partial index's WHERE. A row a `REPLACE` on this key deletes is in the index, so it meets it. */
  where: string | null;
  /** The match is not a seek on this index, so a held row meets the WHERE before an expression too. */
  guarded?: true;
};

/**
 * The rowids of the rows `table` holds that equal the incoming row on `key` (#2450), as a subquery.
 * `incoming` answers a column of the incoming row: `NEW.<column>` in a trigger.
 *
 * An expression names its table's columns bare, so each side runs it in a FROM of its own: the held
 * row's in the table, the incoming row's in a one-row table of the same name and columns. No name can
 * then reach a table around it. The text is as the index has it, so SQLite seeks that index.
 *
 * A partial index never evaluates its expressions on a row its WHERE leaves out, and they may fail on
 * one (`json_extract` on text that is no JSON). So the incoming row meets the WHERE first, in a CASE,
 * which SQLite evaluates in order; a row left out matches nothing. A held row is found by a seek on the
 * index, which holds no row left out. Where another plan is chosen (`uniqueKeysOf` asks), the held row
 * takes the same CASE (`guarded`), at the cost of the seek.
 *
 * A key of plain columns holds only the held row to the WHERE: a trigger that logs one row too many loses
 * nothing. `incomingInIndex` holds the incoming row to it too, for a caller that deletes what matches
 * (`applyLoadedChanges`): a row the index leaves out conflicts with none, and the row equal to it inside the
 * index must stay.
 */
function heldRowsOn(
  table: string,
  columns: readonly string[],
  key: UniqueKey,
  incoming: (column: string) => string,
  opts: { incomingInIndex?: true } = {},
): string {
  const row = `(SELECT ${columns.map((c) => `${incoming(c)} AS ${quoteIdent(c)}`).join(', ')}) AS ${table}`;
  const inIndex = (expression: string) => (key.where === null ? `(${expression}\n)` : `CASE WHEN (${key.where}\n) THEN (${expression}\n) END`);
  const match = key.terms.map((term) =>
    'column' in term
      ? `${quoteIdent(term.column)} = ${incoming(term.column)} COLLATE ${quoteIdent(term.collation)}`
      : // A newline before each bracket: the text may end in a line comment.
        `${key.guarded ? `(${inIndex(term.expression)})` : `(${term.expression}\n)`} = (SELECT ${inIndex(term.expression)} FROM ${row}) COLLATE ${quoteIdent(term.collation)}`,
  );
  const whereOf = key.where === null ? [] : [`(${key.where}\n)`, ...(opts.incomingInIndex ? [`(SELECT (${key.where}\n) FROM ${row})`] : [])];
  return `SELECT rowid AS rid FROM ${table} WHERE ${[...whereOf, ...match].join(' AND ')}`;
}

/**
 * The triggers that log `name`'s writes for every open capture (#2450). A write logs the rowid it
 * touched (an update both the old and the new, should it move the row), once per capture however
 * often the row is written, and clears the batch that served it, so it is served again. A table
 * read by offset has no rowid to log, and logs `0`: the whole table is sent again.
 *
 * A row a `REPLACE` resolution deletes (`INSERT OR REPLACE`, `REPLACE INTO`, `UPDATE OR REPLACE`
 * onto another key) fires no delete trigger while recursive triggers are off, so for each of
 * `uniqueKeys` a BEFORE trigger also logs every row equal to the incoming one on that key: the row
 * the resolution is about to delete (`heldRowsOn`). Logging a row that then survives is harmless: a
 * batch reads every row as it is.
 *
 * A delete and a plain insert rather than `INSERT OR REPLACE`: inside a trigger, the outer
 * statement's conflict handling wins, so an upsert's update (the write revision's own bump is one)
 * would turn the replace into an abort, and fail the write it logs.
 */
function captureTriggers(name: string, byRowid: boolean, columns: readonly string[], uniqueKeys: readonly UniqueKey[]): { name: string; sql: string }[] {
  const tbl = quoteText(name);
  const table = quoteIdent(name);
  // Keyed on the log's primary key, copy first, so neither statement scans the log.
  const clear = (rids: string) =>
    `DELETE FROM _substrat_capture_changes WHERE copy_id IN (SELECT copy_id FROM _substrat_capture) AND tbl = ${tbl} AND rid IN (${rids}); `;
  const log = (rid: string) =>
    clear(rid) + `INSERT INTO _substrat_capture_changes (copy_id, tbl, rid, batch) SELECT copy_id, ${tbl}, ${rid}, NULL FROM _substrat_capture;`;
  const logHeld = (key: UniqueKey) => {
    const held = heldRowsOn(table, columns, key, (column) => `NEW.${quoteIdent(column)}`);
    return (
      clear(held) +
      `INSERT INTO _substrat_capture_changes (copy_id, tbl, rid, batch) SELECT c.copy_id, ${tbl}, h.rid, NULL FROM _substrat_capture c, (${held}) h;`
    );
  };
  // Spelled as `sqlite_master` keeps it (no IF NOT EXISTS, one space after CREATE TRIGGER), so a
  // trigger in place can be compared with the one this schema needs, text for text.
  const on = (kind: string, when: 'AFTER' | 'BEFORE', event: string, body: string) => {
    const trigger = `_substrat_capture_${kind}_${name}`;
    return { name: trigger, sql: `CREATE TRIGGER ${quoteIdent(trigger)} ${when} ${event} ON ${table} BEGIN ${body} END` };
  };
  const triggers = [
    on('i', 'AFTER', 'INSERT', log(byRowid ? 'NEW.rowid' : '0')),
    on('u', 'AFTER', 'UPDATE', byRowid ? log('OLD.rowid') + ' ' + log('NEW.rowid') : log('0')),
    on('d', 'AFTER', 'DELETE', log(byRowid ? 'OLD.rowid' : '0')),
  ];
  if (byRowid && uniqueKeys.length > 0) {
    const held = uniqueKeys.map(logHeld).join(' ');
    triggers.push(on('bi', 'BEFORE', 'INSERT', held), on('bu', 'BEFORE', 'UPDATE', held));
  }
  return triggers;
}

/** The names under which SQLite answers a table's rowid, unless a column takes one. */
const ROWID_NAMES: ReadonlySet<string> = new Set(['rowid', '_rowid_', 'oid']);

/**
 * The rows of `name` a dump carries, as a WHERE clause and its bindings. #1722: the load stamp and
 * the write revision describe THIS store, so they never leave in a dump (`exportDumpStamped` hands
 * the stamp over beside one); every load writes its own. #2350: the orphan sweep's licence is this
 * store's own, so its rows never leave either, and (K-69) nor do the executor walk stamps.
 */
/** `dumpRowFilter`, narrowed by a sample's filter for the table when it has one (#3232). */
function sampledRowFilter(name: string, filters: ReadonlyMap<string, string> | undefined): { where: string; bindings: unknown[] } {
  const base = dumpRowFilter(name);
  const sampled = filters?.get(name);
  return sampled ? { where: `(${base.where}) AND (${sampled})`, bindings: base.bindings } : base;
}

function dumpRowFilter(name: string): { where: string; bindings: unknown[] } {
  if (name === '_substrat_meta') {
    // K-69: an executor walk stamp records what this store's drains read, so it never leaves either.
    return {
      where: `key NOT IN (${STORE_LOCAL_META_KEYS.map(() => '?').join(', ')}) AND ${executorWalks.notInDump}`,
      bindings: [...STORE_LOCAL_META_KEYS],
    };
  }
  if (name === ATTACHMENT_SWEEP_LICENCE_TABLE) return { where: '0', bindings: [] };
  return { where: '1', bindings: [] };
}

/** An estimate of a row's size on the wire, for sizing a dump page (#2450). Over, never under. */
export function rowBytes(row: readonly unknown[]): number {
  let n = 0;
  for (const cell of row) {
    if (typeof cell === 'string') n += cell.length * 3 + 2;
    else if (cell instanceof ArrayBuffer || ArrayBuffer.isView(cell)) n += (cell as ArrayBuffer).byteLength * 4 + 2;
    else n += 24;
  }
  return n;
}

/** Where a dump page resumes (#2450): a table, and the last rowid (or offset) read from it. */
type DumpCursor = { table: string; after: number };
const encodeDumpCursor = (at: DumpCursor): string => JSON.stringify([at.table, at.after]);
function decodeDumpCursor(cursor: string): DumpCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    parsed = null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' || !Number.isSafeInteger(parsed[1])) {
    throw substratError('validation_failed', 'not a dump page cursor');
  }
  return { table: parsed[0], after: parsed[1] as number };
}

/**
 * The scope DO's write revision (#1722): the one SQL handle this object writes through, and the
 * one way it opens a transaction, so a writer or a transaction added later cannot slip past it.
 * A carry's conditional restore compares the revision, so every change to the store has to move
 * it: an UPDATE in place (a drain receipt, a redrain) as surely as an emitted event (Codex #2008
 * r2). `suspended` is the wake's idempotent DDL, a load's drop-and-replay and a migration's own
 * statements, which advance it themselves.
 *
 * **Atomic with the write (Codex #2008 r4).** The bump runs synchronously, right BEFORE the first
 * write that needs it, on the same connection: inside a `transactionSync` or `transaction` it
 * commits or rolls back with that transaction's writes, and outside one it joins the same
 * coalesced batch. A bump that fails throws before the write runs, so no write lands under the old
 * revision. Nothing is deferred to a later commit.
 *
 * **Once per run, not per statement** (a bump per statement cost 28.7–32.4% on a write-heavy
 * operation, `write-revision-cost.test.ts`). After a bump, later writes skip it while they are
 * covered by it: until the run ends (a microtask clears the flag at its first await or its end)
 * and until a transaction boundary. Entering a transaction clears it, so each committing
 * transaction holds a bump of its own; leaving one clears it too, so after a rollback (which took
 * the bump with it) or a commit the next write bumps again. Clearing more often only over-counts,
 * and over-counting only refuses a restore that could have landed.
 */
/** The table the revision bump writes, as the write notes name it (#4361 row 6). */
const REVISION_TABLE: ReadonlySet<string> = new Set(['_substrat_meta']);

class WriteRevision {
  /** Whether the current run, in the current transaction scope, already holds a bump. */
  private covered = false;
  /** Inside `bookkeeping`: the one path whose writes advance no revision. */
  private keeping = false;
  /** A statement's text is almost always a constant, so its answer is remembered (bounded). */
  private readonly writes = new Map<string, boolean>();
  /**
   * Every write statement run through this handle since the object woke, in memory (#938, Codex
   * #2077 r4) — counted per STATEMENT, bookkeeping and suspended ones included, where the durable
   * revision above is bumped once per run. A live fan-out pass decides who may hear a frame across
   * awaits; it reads this immediately before deciding and again immediately before sending, with
   * no await between that second read and the send, and decides again when it moved. Per statement
   * because a decision taken between a transaction's first write (its bump) and a later one (the
   * revoke itself) must not read as current. Over-counting (a rolled-back write, a write no check
   * reads) only costs a pass a re-check.
   */
  private written = 0;
  /** Inside `untracked`: a capture's own bookkeeping, which nothing here counts. */
  private bypass = false;
  /** The cursors a batched read opened, for the rows they read (`rowsRead` grows as one is drained); null outside one. */
  private cursors: { readonly rowsRead: number }[] | null = null;
  /**
   * Which tables each write could change, since the notes were started (#4361 row 6, RFC live-client
   * §4 step 1). Null until something watches a read: before that nothing would read them.
   */
  private notes: WriteNotes | null = null;
  /** The read being recorded now, or null: the tables every statement names, and its text marks. */
  private recorder: ReadRecord | null = null;
  /** The schema the notes and the recorder judge names by, until a statement changes it. */
  private schemaNow: ScopeSchema | null = null;
  /** Called on every write outside `quietly` (#4361 row 6): the scope's signal pass is queued from it. */
  onWrite: (() => void) | null = null;
  /** Inside `quietly`: reads run and rolled back, whose writes queue no pass. */
  private quiet = 0;
  /**
   * A write met inside `quietly`. Usually the read's own, but a write from outside the queue may land
   * between its awaits, so one pass is queued when it ends: a spare pass, never a missed one.
   */
  private wroteWhileQuiet = false;
  /** A statement's tables and marks, by its text (bounded, cleared with the schema). */
  private readonly named = new Map<string, { read: TableSet; written: TableSet; marks: TextMarks }>();
  /** Schema-changing statements run so far: a transaction that ran one and rolled back forgets the schema. */
  private schemaChanges = 0;
  readonly sql: SqlStorage;
  /** The handle every statement runs on: the runtime's, under the scope-work meter when there is one (#3316). */
  private readonly raw: SqlStorage;

  constructor(
    runtime: SqlStorage,
    private readonly storage: DurableObjectStorage,
    private readonly suspended: () => boolean,
    /** Why this store takes no write at all right now, or null (a `carried_away` copy, #1722). */
    private readonly refusal: () => string | null,
    /** Run before every write statement (#2450: an idle capture's triggers go before the write). */
    private readonly beforeWrite: () => void = () => undefined,
    /**
     * #3316: the scope-work meter's counting wrapper, put UNDER everything here, so the revision's
     * own bump and the capture's bypass are counted with the statement that caused them.
     */
    counted?: (runtime: SqlStorage) => SqlStorage,
  ) {
    const raw = counted ? counted(runtime) : runtime;
    this.raw = raw;
    const run = (query: string, ...bindings: unknown[]) => {
      if (this.isWrite(query)) {
        const ddl = changesSchema(query);
        if (ddl) this.schemaChanges += 1;
        if (this.notes !== null) this.note(query, ddl);
        else if (ddl) this.forgetSchema();
      }
      if (this.bypass) {
        // Enforced, not trusted, as `bookkeeping` is: a write here that is not the capture's own
        // would be one the revision never saw.
        if (this.isWrite(query) && !CAPTURE_STATEMENT.test(query)) {
          throw substratError('internal', `the capture path takes only the capture's own statements (#2450), not: ${query.slice(0, 80)}`);
        }
        return raw.exec(query, ...bindings);
      }
      const write = this.isWrite(query);
      if (write) {
        this.written++;
        this.beforeWrite();
        // #4361 row 6: a pass after the commit. Not for a read's own write, which is rolled back.
        if (this.quiet === 0) this.onWrite?.();
        else this.wroteWhileQuiet = true;
      }
      if (this.keeping && write) {
        // Bookkeeping takes the copy-marker insert, the lifecycle delivery (#1713), the wire
        // nonce claim's own statements (RFC wire-signing §4) and an executor walk stamp (what a drain
        // read, never data; a load drops it) and nothing else: any other write here would be one the
        // revision never saw, which is the hole this class exists to close.
        if (!isCopyMarkInsert(query) && !isLifecycleWrite(query) && !isWireNonceWrite(query) && !executorWalks.isWrite(query, bindings)) {
          throw substratError('internal', `the bookkeeping path takes only the copy-marker insert, the lifecycle delivery, the wire nonce claim and an executor walk stamp (#1722, #1713), not: ${query.slice(0, 80)}`);
        }
        return raw.exec(query, ...bindings);
      }
      if (write && !this.suspended()) {
        const refused = this.refusal();
        if (refused) throw substratError('conflict', refused);
        if (!this.covered) this.bump();
      }
      return raw.exec(query, ...bindings);
    };
    const exec = (query: string, ...bindings: unknown[]) => {
      if (this.recorder !== null) {
        const seen = this.statement(query);
        recordStatement(this.recorder, seen.read, seen.marks, bindings);
      }
      const cursor = run(query, ...bindings);
      this.cursors?.push(cursor);
      return cursor;
    };
    this.sql = new Proxy(raw, {
      get(target, prop) {
        if (prop === 'exec') return exec;
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  }

  /**
   * Store bookkeeping that is not the scope's data: marking the store a copy (#2005, Codex #2008
   * r10). That only ever restricts what the store may run and changes no data, so it advances no
   * write revision: a backfill that marks a carry's source between its export and its wipe must
   * not read as a write the carry did not copy (that would keep the copy for nothing). Enforced,
   * not trusted: any write in here but the marker insert (`isCopyMarkInsert`), the lifecycle
   * delivery (`isLifecycleWrite`, #1713) or a wire nonce claim (`isWireNonceWrite`, RFC
   * wire-signing §4: a nonce describes a call this store accepted, not its data) throws. Clearing a
   * marker is NOT bookkeeping (r11): it loosens the store, so it is a write a carry fences on.
   */
  bookkeeping<T>(run: () => T): T {
    const was = this.keeping;
    this.keeping = true;
    try {
      return run();
    } finally {
      this.keeping = was;
    }
  }

  /**
   * A copy's capture of this store (#2450): its log, its triggers and its clock. That is what this
   * store records about a copy reading it, never its data, so it advances no write revision and
   * meets no refusal: a capture must open, renew and end on a store whatever state it is in. Only
   * the capture's own statements run here; the triggers it creates log the scope's writes, which
   * still go through the counted path above.
   */
  untracked<T>(run: () => T): T {
    const was = this.bypass;
    this.bypass = true;
    try {
      return run();
    } finally {
      this.bypass = was;
    }
  }

  /** `storage.transactionSync`, at a transaction boundary. */
  transactionSync<T>(run: () => T): T {
    this.covered = false;
    const changes = this.schemaChanges;
    try {
      return this.storage.transactionSync(run);
    } catch (err) {
      this.forgetRolledBackSchema(changes);
      throw err;
    } finally {
      this.covered = false;
    }
  }

  /** `storage.transaction`, at a transaction boundary. */
  async transaction<T>(run: () => Promise<T>): Promise<T> {
    this.covered = false;
    const changes = this.schemaChanges;
    try {
      return await this.storage.transaction(run);
    } catch (err) {
      this.forgetRolledBackSchema(changes);
      throw err;
    } finally {
      this.covered = false;
    }
  }

  /**
   * A rolled-back transaction (`ctx.atomic`'s included) that changed the schema leaves the cached one
   * describing a schema SQLite no longer has. Only then: a batched read always rolls back.
   */
  private forgetRolledBackSchema(changes: number): void {
    if (this.schemaChanges !== changes) this.forgetSchema();
  }

  private bump(): void {
    // No catch: a bump that cannot be written fails the write it was for.
    this.raw.exec(
      `INSERT INTO _substrat_meta (key, value) VALUES (?, '1')
       ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
      WRITE_REVISION_KEY,
    );
    // The bump runs on `raw`, past the notes: a read of the revision row must still see it move.
    this.notes?.wrote(REVISION_TABLE);
    this.covered = true;
    queueMicrotask(() => {
      this.covered = false;
    });
  }

  /** Run `fn`, giving it the rows read through this handle since it began. One at a time. */
  async countingRows<T>(fn: (rowsRead: () => number) => Promise<T>): Promise<T> {
    const cursors: { readonly rowsRead: number }[] = [];
    this.cursors = cursors;
    try {
      return await fn(() => cursors.reduce((sum, c) => sum + c.rowsRead, 0));
    } finally {
      this.cursors = null;
    }
  }

  /** How many write statements this handle has run (see `written`). */
  get statementsWritten(): number {
    return this.written;
  }

  /** The write notes, started on first use (#4361 row 6). A check takes `at` before it runs anything. */
  startNotes(): WriteNotes {
    this.notes ??= new WriteNotes(crypto.randomUUID());
    return this.notes;
  }

  /** The write notes if something started them; null after a sleep, before anything watches. */
  get notesNow(): WriteNotes | null {
    return this.notes;
  }

  /** Run `fn`, whose writes are rolled back, without queuing a signal pass for them. */
  async quietly<T>(fn: () => Promise<T>): Promise<T> {
    this.quiet++;
    try {
      return await fn();
    } finally {
      this.quiet--;
      if (this.quiet === 0 && this.wroteWhileQuiet) {
        this.wroteWhileQuiet = false;
        this.onWrite?.();
      }
    }
  }

  /**
   * The scope's lifecycle as this transaction sees it (D-88), read past the recorder and the notes:
   * the platform's own judgement of an invocation, never a table the module's read depends on.
   */
  lifecycleNow(): ReturnType<typeof readLifecycle> {
    return readLifecycle(switchSqlOver(this.raw));
  }

  /** The durable write revision as this transaction sees it. Never leaves the scope. */
  revisionNow(): number {
    const row = this.raw.exec('SELECT value FROM _substrat_meta WHERE key = ?', WRITE_REVISION_KEY).toArray()[0] as { value?: string } | undefined;
    return Number(row?.value ?? 0);
  }

  /** Run `fn` with every statement it sends through this handle recorded into `record`. One at a time. */
  async recording<T>(record: ReadRecord, fn: () => Promise<T>): Promise<T> {
    const was = this.recorder;
    this.recorder = record;
    try {
      return await fn();
    } finally {
      this.recorder = was;
    }
  }

  /**
   * Whether any of `tables` is a kernel table holding a row that expires after `at` (RFC live-client
   * §5): a check that read it can change with time alone, and nothing commits when time passes.
   */
  expiresAfter(tables: TableSet, at: string): boolean {
    const schema = this.schema();
    for (const table of schema.expiring) {
      if (tables !== EVERY_TABLE && !tables.has(table)) continue;
      const quoted = '"' + table.replaceAll('"', '""') + '"';
      const hit = this.raw.exec(`SELECT 1 FROM ${quoted} WHERE expires_at > ? LIMIT 1`, at).toArray();
      if (hit.length > 0) return true;
    }
    return false;
  }

  private note(query: string, ddl: boolean): void {
    // A schema change can change every table, and what the names in later statements mean.
    if (ddl) {
      this.notes!.wrote(EVERY_TABLE);
      this.forgetSchema();
      return;
    }
    this.notes!.wrote(this.statement(query).written);
  }

  private statement(query: string): { read: TableSet; written: TableSet; marks: TextMarks } {
    let seen = this.named.get(query);
    if (seen === undefined) {
      const schema = this.schema();
      const write = this.isWrite(query);
      seen = {
        read: tablesNamed(query, schema),
        written: write ? tablesWritten(query, schema) : new Set<string>(),
        marks: textMarks(query, schema),
      };
      if (this.named.size >= 512) this.named.clear();
      this.named.set(query, seen);
    }
    return seen;
  }

  private forgetSchema(): void {
    this.schemaNow = null;
    this.named.clear();
  }

  private schema(): ScopeSchema {
    this.schemaNow ??= schemaOf(this.raw.exec('SELECT type, name, tbl_name, sql FROM sqlite_master').toArray() as unknown as SchemaRow[]);
    return this.schemaNow;
  }

  private isWrite(query: string): boolean {
    let known = this.writes.get(query);
    if (known === undefined) {
      known = isWriteStatement(query);
      if (this.writes.size >= 512) this.writes.clear();
      this.writes.set(query, known);
    }
    return known;
  }
}

/** A batched read's answer as it crosses to the coordinator: an error as data, so it keeps its code (#113). */
export type TogetherAnswerWire =
  | Exclude<TogetherAnswer, { error: unknown }>
  /** `token` names a refusal (#4361 row 6). */
  | { readonly id: string; readonly failure: WireFailure; readonly token?: string };

/**
 * Listed methods `serveCall` never serves: the two doors themselves, and the hold on them (`holdCalls`),
 * which a call through the door would wait out behind the very hold it means to end.
 */
const NOT_SERVED: ReadonlySet<string> = new Set(['serveCall', 'serveSigned', 'holdCalls', 'releaseCalls']);

/** What a write into a wiped copy answers (#1722): the scope's data lives in another script now. */
const CARRIED_AWAY_WRITE_REFUSAL =
  'this copy of the scope was carried to another script and wiped (#1722); it takes no writes — ' +
  'a request that reaches it was routed before the move';
/** Why a sealed store refuses a mark as a copy: the scope is served elsewhere, and the mark belongs there. */
const CARRIED_AWAY_MARK_REFUSAL =
  'this copy of the scope was sealed (carried or moved away) and serves nothing; nothing was marked — ' +
  'mark it again, where the scope is served now';

function toRpcError(err: unknown): Error {
  if (err instanceof Error) {
    return err.constructor === Error ? err : new Error(err.message);
  }
  return new Error(String(err));
}

/** A throwing RPC kept for a coordinator from before #113: `fn`'s refusal, as `toRpcError` rebuilds it. */
async function thrownForRpc<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toRpcError(err);
  }
}

/** The check subject for an attachment gate (#476): the connection when the connector door
 *  set one, else the principal — mirrors the invoke path's subject selection. */
/**
 * The entity a guarded operation's precondition is about (#129).
 *
 * `idFrom` is compile-checked to name an input field and the host has already
 * parsed that input, so the field exists with its declared type. What remains
 * possible is a field the schema lets the caller OMIT — and a precondition with no
 * row to read is not a weaker check but an absent one, indistinguishable from one
 * that passed. Refused rather than skipped.
 *
 * A module-level function rather than a method, so the pure adapter and this one
 * are demonstrably answering with the same rule.
 */
function concurrencyRefOf(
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

/**
 * What a capability attachment verb (#1686) answers: its value, or its failure as DATA —
 * `invoke`'s envelope discipline, since a throw across the RPC keeps only its message.
 */
export type CapabilityAttachmentReply<T> = DoReply<T>;

function attachSubject(principal: PrincipalId, connectionId?: string): CheckSubject {
  return connectionId ? { kind: 'connection', id: connectionId } : { kind: 'principal', id: principal };
}

/** The platform spine (`_substrat_*`) and SQLite internals — the UI groups these apart. */
function isSystemTable(name: string): boolean {
  return name.startsWith('_substrat') || name.startsWith('sqlite_');
}

/** SQLite cell → a JSON-safe value: bigints stringify, blobs (ArrayBuffer) read as null. */
function cellToJson(v: unknown): unknown {
  if (v == null) return null;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof ArrayBuffer || v instanceof Uint8Array) return null;
  return v;
}

/**
 * Split a SQL blob (a migration, the kernel/directory DDL) into its statements,
 * honouring SQL syntax.
 *
 * The DO's `SqlStorage.exec` runs one statement per call, so a multi-statement
 * blob is split on `;`. A naive `sql.split(';')` breaks the moment a `;` appears inside a
 * `--`/`/* *​/` comment or a string literal — it truncates the statement and the DO
 * reports "incomplete input". The SQLite adapter never hit this because
 * better-sqlite3's `exec` takes the whole blob; this is what made a migration that
 * passed on SQLite fail only on Durable Objects (the divergence this fix closes).
 *
 * So this is a small SQL-aware scanner: it skips line and block comments, copies
 * string literals through verbatim (including the `''` escape), and splits only on
 * a top-level `;`. Comments are dropped from the emitted statements — which also
 * means a trailing comment can never become a comment-only "statement" that
 * `exec` rejects. Blank fragments are skipped.
 *
 * **A trigger body is not top level.** `CREATE TRIGGER … BEGIN …; …; END;` carries
 * semicolons that belong to the trigger, and splitting on them produces four
 * fragments that are each a syntax error — the same "incomplete input" this
 * function exists to prevent, from the other direction. So inside a `CREATE
 * TRIGGER` the scanner keeps accumulating until a `;` that follows `END`. Found by
 * #827's derived search index, which is the first thing in the repo to emit a
 * trigger: it passed on better-sqlite3 (whose `exec` takes the whole blob) and
 * failed every scope on the DO host.
 */

/**
 * The kernel's two-method SQL handle (`SwitchSql`) over a Durable Object's storage — what the
 * shared switch rules (#1666) and the directory's switch record (#1674) run through. One
 * wrapper for both DOs, as the pure adapter has one `switchSqlOf`.
 */
export function switchSqlOver(sql: SqlStorage): SwitchSql {
  return {
    all: (q, ...params) => sql.exec(q, ...params).toArray() as Record<string, unknown>[],
    run: (q, ...params) => {
      sql.exec(q, ...params);
    },
  };
}

/** The splitter both adapters run migrations through — the kernel's, re-exported for this package's callers. */
export { splitSqlStatements };

/**
 * #1834: the pin missed. Thrown only by `assertSystemDoor`, and module-private, so no operation can
 * throw one: the two RPCs a door call reaches turn it into the `SystemDoorMoved` ANSWER, by class
 * identity, and an operation's own error, whatever its text, stays a failure.
 */
class SystemDoorMovedError extends Error {}

/** #1834: the brand only `assertSystemDoor` sets, so nothing else can make a `SystemDoorPass`. */
const SYSTEM_DOOR_PASSED: unique symbol = Symbol('system door passed');

/**
 * What one live fan-out pass writes to (#938, Track B): a socket the object holds, or one its
 * supervisor holds for a facet. Shaped like the socket, so the pass reads one way for both.
 */
interface LiveTarget {
  /** The last event this target had passed when the pass began; rows above it are its business. */
  readonly since: string;
  /** Where this pass leaves it: never behind `since`, and only past a row decided for it. */
  cursor: string;
  /**
   * A supervised socket resumes from its cursor, so a row still moving after every decision
   * attempt stops its walk short (the next pass decides it again) rather than being passed over.
   * The object's own sockets keep their rule: such a row is left to the client's poll.
   */
  readonly strict: boolean;
  deserializeAttachment(): unknown;
  send(frame: string): void;
  close(code: number, reason: string): void;
}

/** One of the object's own hibernatable sockets, as a pass target that starts at `since`. */
function liveTargetOfSocket(ws: WebSocket, since: string): LiveTarget {
  return {
    since,
    cursor: since,
    strict: false,
    deserializeAttachment: () => ws.deserializeAttachment(),
    send: (frame) => ws.send(frame),
    close: (code, reason) => ws.close(code, reason),
  };
}

/**
 * Track B (#3466): is `name` a method a subclass of the platform's scope class adds (a fixture's
 * probe), found below `base`? What a facet's `supervisedCall` runs besides the listed RPC surface:
 * never a member of the platform class itself, so none of its private helpers, never an owned door,
 * never an `Object.prototype` member, never a field. As the broker facet's `addedBelow`.
 */
function addedBelow(object: object, name: string, base: object): boolean {
  if (SUPERVISOR_OWNED_METHODS.has(name)) return false;
  for (let p = Object.getPrototypeOf(object) as object | null; p !== null && p !== base; p = Object.getPrototypeOf(p) as object | null) {
    if (p === Object.prototype) return false;
    const d = Object.getOwnPropertyDescriptor(p, name);
    if (d) return typeof d.value === 'function';
  }
  return false;
}

/** What one turn of a held socket collects, for the facet's answer (`ReadsSocketTurn`). */
function heldTurn(): { state: SocketState | null; frames: string[]; close?: { code: number; reason: string } } {
  return { state: null, frames: [] };
}

/** A held socket's turn as the facet answers it. */
function turnOf(turn: ReturnType<typeof heldTurn>): ReadsSocketTurn {
  return { state: turn.state, frames: turn.frames, ...(turn.close ? { close: turn.close } : {}) };
}

/** Close a socket, if it is still there. */
function closeQuietly(ws: Pick<WebSocket, 'close'>, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Already gone.
  }
}

/** #4361 row 6: where the read tables of open signal sockets are kept, and how many. */
const READ_TABLES_KEY = 'substrat:read-tables';
const READ_TABLES_KEPT = 8;
/** Close a live socket whose session has ended (#938). */
function closeSessionEnded(ws: Pick<WebSocket, 'close'>): void {
  try {
    ws.close(LIVE_CLOSE.revoked, 'the session that opened this subscription has ended');
  } catch {
    // Already gone.
  }
}

/** #1834: proof that this call passed the system door's check, naming the module it acts as. */
interface SystemDoorPass {
  readonly moduleId: string;
  readonly [SYSTEM_DOOR_PASSED]: true;
}

/**
 * K-63: the read behind `ctx.personProfile` on this adapter, handed the scope object's env, since
 * workerd constructs the object and only its env reaches the store the profile copy is kept in.
 */
export type ScopePersonProfiles<E = ScopeDoEnv> = (env: E, at: PersonProfileAt) => Promise<unknown>;

export function defineScopeDO<E = ScopeDoEnv>(
  modules: ModuleRegistration[],
  bareOps: Record<string, OperationHandler<never, unknown>>,
  /**
   * #2430: `permissions` is the vertical's `definePermissions(...)` value, the one `substrat push`
   * and `lint:permissions` read. Given, a module in `modules` that its list leaves out is refused
   * when the class is defined, as `registerModule` refuses one on either host.
   *
   * #3466: `rpc: 'listed'` serves the scope behind a prototype holding only its listed RPC surface
   * and the runtime's hooks (`listedScopeObject`), so none of the class's internal helpers is RPC.
   * Opt-in: absent, the class is returned as before.
   *
   * K-63: `personProfiles` is where `ctx.personProfile` reads the platform's profile copy of a
   * person, handed the object's env: for an app that takes its people from another, the tenant's
   * identity directory in the same script, which the generated entry names. Absent, every read
   * answers null.
   *
   * Track B (row 27 step 4): `facetMoveWake` is how much of a registered move one wake copies
   * before it pauses at the next page boundary (`budgetMs`, default `FACET_MOVE_WAKE_BUDGET_MS`),
   * and the page size (`maxBytes`, the exporter's default). Only a test gives either.
   *
   * K-69, K-74: `executorFirstAttemptGraceMs` is how long after its event a first attempt is left to the
   * operation's own tail before the alarm makes it, where `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` (default
   * `EXECUTOR_FIRST_ATTEMPT_GRACE_MS`). Only a test gives it.
   *
   * K-82: `ownRoles` declares this scope's roles its own, so it effects membership in its own
   * store. At such a scope every door that gives or takes a person's scope role records, in its own
   * task, a `membership.roles-changed` event on the person's `membership` entity and a row in the
   * scope's admin log, and a take raises the person's removal fence to that event's id. A function
   * of the object's env, read at each write, so a switch in env can turn it on and off. Absent, or
   * answering false, nothing is recorded, exactly as before.
   *
   * K-82, #1343 phase 2b: `declaredRoles` makes a check inside this scope resolve a role against the
   * definitions the code declares (`roles`) rather than the stored ones, while `when` answers true (a
   * function of the object's env, read at each check; omitted, always). A check at the tenant node
   * still reads the stored definition. Who holds a role is read where it was, so a removal takes
   * effect as before, and a role door's bound at the scope reads the same definition. Judged at
   * definition with `defineRole`'s reserved-key rule, against the modules `permissions` lists and the
   * class registers. Absent: stored definitions, exactly as before.
   *
   * K-82, #1343 phase 2b: `declaredEntitlements` makes this scope's §4.3 gate answer from `keys` alone
   * while `when` answers true (a function of the object's env, read at each gate; omitted, always): a
   * key they name is held, any other key is NOT, and the projected `_substrat_entitlements` rows are
   * not read. It gates whatever the scope's permission source, so it never trusts upstream for a key
   * the set does not name. Give the coordinator the same set (`CloudflareScopeHost`'s
   * `declaredEntitlements`). Judged at definition. Absent: the projected grants, exactly as before.
   * For the platform's own apps only (the dashboard): an app that passes it calls itself entitled to whatever it names, so it is not a supported option for a pushed app, and a generated entry never emits it (`PLATFORM_ONLY_HOST_OPTIONS` in model-emit).
   */
  options: {
    permissions?: DeclaredPermissions;
    rpc?: 'listed';
    personProfiles?: ScopePersonProfiles<E>;
    facetMoveWake?: FacetMoveWakeOptions;
    executorFirstAttemptGraceMs?: number;
    ownRoles?: boolean | ((env: E) => boolean);
    declaredRoles?: { roles: readonly RoleDefinition[]; when?: boolean | ((env: E) => boolean) };
    declaredEntitlements?: { keys: readonly string[]; when?: boolean | ((env: E) => boolean) };
  } = {},
): new (ctx: DurableObjectState, env: ScopeDoEnv) => DurableObject<ScopeDoEnv> {
  if (options.rpc !== undefined && options.rpc !== 'listed') throw new Error(`defineScopeDO: unknown rpc '${String(options.rpc)}'`);
  const read = options.personProfiles;
  const Scope = scopeClass(
    modules,
    bareOps,
    {
      ...(options.permissions === undefined ? {} : { permissions: options.permissions }),
      ...(read === undefined ? {} : { personProfiles: (env: ScopeDoEnv, at: PersonProfileAt) => read(env as unknown as E, at) }),
      ...(options.facetMoveWake === undefined ? {} : { facetMoveWake: options.facetMoveWake }),
      ...(options.executorFirstAttemptGraceMs === undefined ? {} : { executorFirstAttemptGraceMs: options.executorFirstAttemptGraceMs }),
      ...(options.ownRoles === undefined ? {} : { ownRoles: ownRolesOf(options.ownRoles) }),
      ...(options.declaredRoles === undefined
        ? {}
        : {
            declaredRoles: {
              roles: options.declaredRoles.roles,
              when: ownRolesOf(options.declaredRoles.when ?? true),
            },
          }),
      ...(options.declaredEntitlements === undefined
        ? {}
        : {
            declaredEntitlements: {
              keys: options.declaredEntitlements.keys,
              when: ownRolesOf(options.declaredEntitlements.when ?? true),
            },
          }),
    },
    'object',
  );
  return options.rpc === 'listed' ? listedScopeObject(Scope) : Scope;
}

/**
 * K-82: the writer a tuple RPC records when its caller named none: the RPC as the door, and an actor
 * saying nobody was named, rather than a guess.
 */
function unattributedWriter(door: string): ScopeRoleWriter {
  return { door, actor: 'unattributed' };
}

/**
 * K-82: who writes a person's scope role through a tuple RPC, and the tenant they write it for. The
 * tenant is the door's, since a scope provisioned through the directory holds no receipt naming it.
 */
export type TupleRoleWriter = ScopeRoleWriter & { tenantId?: string };

/** K-82: `defineScopeDO`'s `ownRoles`, as the class reads it: a function of the object's env. */
function ownRolesOf<E>(declared: boolean | ((env: E) => boolean)): (env: ScopeDoEnv) => boolean {
  return typeof declared === 'function' ? (env) => declared(env as unknown as E) === true : () => declared;
}

/**
 * Track B (broker RFC §6, #3466): the same scope class, to run as a FACET a scope supervisor
 * (`defineScopeSupervisorDO`) loads through the Worker Loader. Switched: nothing on `main` builds
 * a scope bundle with it, so every deployed scope still runs `defineScopeDO`.
 *
 * Three differences, each because a facet cannot do what the object does:
 *
 * - **The alarm is the supervisor's.** A facet cannot set one (workerd: "Facets currently cannot
 *   set alarms", `spikes/scope-facet-wakeups`). The one place the class arms (`armAlarmBy`) records
 *   the instant instead, and the supervisor reads it back with the call's answer.
 * - **The sockets are the supervisor's.** A socket a facet accepts dies with the facet, so a
 *   rollout would drop every live reader. The facet decides who may subscribe (`liveAdmit`) and
 *   what each socket is owed (`liveCatchUp`); the supervisor holds the sockets and sends.
 * - **It is reached through `supervisedCall`**, which returns the wake and the scope's tenant with
 *   the value. Its env is empty: no binding reaches it, and nothing in it reaches the network.
 */
export function defineScopeFacet(
  modules: ModuleRegistration[],
  bareOps: Record<string, OperationHandler<never, unknown>>,
  options: { permissions?: DeclaredPermissions } = {},
): new (ctx: DurableObjectState, env: ScopeDoEnv) => DurableObject<ScopeDoEnv> {
  return scopeClass(modules, bareOps, options, 'facet');
}

/** Where the scope class runs: as its own Durable Object (today), or as a supervisor's facet. */
type ScopeRuntime = 'object' | 'facet';

function scopeClass(
  modules: ModuleRegistration[],
  bareOps: Record<string, OperationHandler<never, unknown>>,
  // A facet is given no `personProfiles`: its env is empty, so nothing it holds reaches the copy.
  options: {
    permissions?: DeclaredPermissions;
    personProfiles?: ScopePersonProfiles;
    facetMoveWake?: FacetMoveWakeOptions;
    /** K-69, K-74: the grace a first attempt is left to its tail (`EXECUTOR_FIRST_ATTEMPT_GRACE_MS`). */
    executorFirstAttemptGraceMs?: number;
    /** K-82: whether this scope's roles are its own, read from the object's env at each write. */
    ownRoles?: (env: ScopeDoEnv) => boolean;
    /** #1343 2b: the declared role definitions a check inside the scope reads while `when` answers true. */
    declaredRoles?: { roles: readonly RoleDefinition[]; when: (env: ScopeDoEnv) => boolean };
    /** #1343 2b: the declared entitlements the scope's gate answers from while `when` answers true. */
    declaredEntitlements?: { keys: readonly string[]; when: (env: ScopeDoEnv) => boolean };
  },
  runtime: ScopeRuntime,
): new (ctx: DurableObjectState, env: ScopeDoEnv) => DurableObject<ScopeDoEnv> {
  const facetMoveWake = { budgetMs: FACET_MOVE_WAKE_BUDGET_MS, ...options.facetMoveWake };
  const firstAttemptGraceMs = options.executorFirstAttemptGraceMs ?? EXECUTOR_FIRST_ATTEMPT_GRACE_MS;
  // At definition, not at construction: a worker whose module list drifted fails at its first
  // import, rather than at the first scope it wakes.
  for (const registration of modules) assertModuleDeclared(options.permissions, registration.manifest.id);
  // #1343 2b: judged once, at the worker's first import, as `defineRole` judges a stored definition.
  const declaredRoles = options.declaredRoles
    ? declaredRoleSource(options.declaredRoles.roles, reservedByListedAndRegistered(options.permissions, modules), () => true)
    : undefined;
  // #1343 2b: judged once, at the worker's first import; the switch is read from env at each gate.
  const declaredEntitlements = options.declaredEntitlements
    ? declaredEntitlementSource(options.declaredEntitlements.keys, () => true)
    : undefined;
  // #3488: the sender's delivery declarations by type, which every handoff reads. Two modules
  // declaring one type differently fail here, at the worker's first import.
  const senders = senderDeliveryOf(modules.map((m) => m.manifest));
  // A5 (#3471): the broker the platform's supplied class forwards to is this kernel's. #3491: with the
  // app's modules, so a broker whose script binds the relay's transport relays through the app's doors.
  // A facet's registration names none: a facet's env is empty, and its broker never relays.
  registerPlatformDeliveryBroker(runtime === 'object' ? { modules, ...(options.permissions ? { permissions: options.permissions } : {}) } : undefined);
  // What the declared surface reserves holds in every instance too, whatever registers under its ids.
  const declaredReserved = new Set<string>();
  const declaredListed = new Set<string>();
  // #2993 part 3: which modules (and roles) a scope of each declared type has. A class given no
  // declared types has one 'home' type running every module, and reads no type at all.
  const scopeTypePlan = scopeTypePlanOf(options.permissions);
  for (const m of options.permissions?.modules ?? []) {
    noteReservedKeys(declaredReserved, m.manifest);
    noteDeclaredKeys(declaredListed, m.manifest);
  }
  const ScopeDO = class ScopeDO extends DurableObject<ScopeDoEnv> {
    /**
     * #2351: the migrations this class registers, read by the control plane, which evaluates the
     * bundle in an isolate with no bindings and calls this before it stores the version. The same
     * list `registerModule` keeps for each module (`moduleMigrations`).
     */
    static [REGISTERED_MIGRATIONS](): ReturnType<typeof registeredMigrationsOf> {
      return registeredMigrationsOf(modules);
    }
    private readonly sql: SqlStorage;
    private continuationOrder = 0;
    /** DO storage KV is private to the adapter; neither module SQL nor dumps can read it. */
    private continuationStore(writable: boolean, tally?: ProcessAnswerTally): ContinuationStore {
      const positionKey = (id: string, expiresAt: number) =>
        `continuation:position:${String(expiresAt).padStart(13, '0')}:${id}`;
      // The object's KV shares the connection module SQL writes on, so its rows are in the same count.
      // They are the walk's own place, not a change the operation made (`survivingChanges`).
      const own = async <T>(write: () => Promise<T>): Promise<T> => {
        if (!tally) return write();
        const before = totalChanges(doSpineSql(this.sql));
        const done = await write();
        tally.discarded = (tally.discarded ?? 0) + totalChanges(doSpineSql(this.sql)) - before;
        return done;
      };
      return {
        keys: async () => (await this.ctx.storage.get<ContinuationKeys>('continuation:keys')) ?? null,
        setKeys: (keys) => own(() => this.ctx.storage.put('continuation:keys', keys)),
        position: async (id, expiresAt) => {
          if (writable) await own(() => this.pruneContinuationPositions());
          return (await this.ctx.storage.get<ContinuationPosition>(positionKey(id, expiresAt))) ?? null;
        },
        setPosition: (id, position) => own(async () => {
          // Several budget stops can land in one millisecond. Keep insertion
          // order explicit so the cap always evicts the first locator minted.
          this.continuationOrder = Math.max(Date.now() * 1_000, this.continuationOrder + 1);
          await this.ctx.storage.put(positionKey(id, position.expiresAt), {
            ...position, order: this.continuationOrder,
          });
          await this.pruneContinuationPositions();
        }),
      };
    }
    private async pruneContinuationPositions(): Promise<void> {
      const positions = await this.ctx.storage.list<ContinuationPosition & { order?: number }>({ prefix: 'continuation:position:' });
      const live = [...positions].filter(([, record]) => record.expiresAt > Date.now())
        .sort((a, b) => (a[1].order ?? 0) - (b[1].order ?? 0));
      const evict = new Set<string>(live.slice(0, Math.max(0, live.length - CONTINUATION_POSITION_CAP)).map(([name]) => name));
      for (const [name, record] of positions) {
        if (record.expiresAt <= Date.now() || evict.has(name)) await this.ctx.storage.delete(name);
      }
    }
    private readonly queue = new OperationQueue();
    private readonly operations = new Map<string, OperationHandler<never, unknown>>();
    /**
     * #893: name → the declared input schema, parsed before guards and handler.
     * Port of the pure adapter's map; `defineOperation` bindings with no
     * declaration behind them stay unparsed, as they stay ungated.
     */
    private readonly operationInput = new Map<string, { parse(value: unknown): unknown }>();
    /** #129: name → the entity whose version an `If-Match` is compared against. */
    private readonly operationConcurrency = new Map<string, { entity: string; idFrom: string }>();
    /** #119: name → the entity it addresses by id — the host's trash refusal reads it. */
    private readonly operationTarget = new Map<string, OperationTarget>();
    /** #119: module id → the keys its system principal holds only for its purge schedules. */
    private readonly purgeOnlyKeys = new Map<string, ReadonlySet<string> | undefined>();
    /** #119: a purge schedule's operation → the module that declared it and the entity it purges. */
    private readonly purgeSchedules = new Map<string, { moduleId: string; entityType: string; everyMinutes: number }>();
    /**
     * #3540: every registered schedule declared `due: 'event'`, by operation — what `ctx.scheduleDue`
     * may name, and the operations whose every run clears their date in its own transaction.
     */
    private readonly dueSchedules = new Map<string, DueSchedule>();
    /** K-69 (#3540): every registered schedule but the purges, with its module: what the alarm runs on a cadence. */
    private readonly cadenceSchedules = new Map<string, DueSchedule & { readonly moduleId: string }>();
    /** D-85: the modules that declare jobs, and every declared job by name (`declaredJobsOf`). */
    private readonly jobDeclarers: { manifest: ModuleRegistration['manifest']; jobs: JobDeclarations }[] = [];
    private declaredJobs: ReadonlyMap<string, DeclaredJob> = new Map();
    /**
     * #3540: true while this scope's alarm is waiting on its sweeper's purge run. The purges that
     * run meanwhile commit through `settleCommitted`, and must not arm the alarm the handler is about
     * to set from what the run left.
     */
    #purgeAlarmRunning = false;
    /** K-69: whether that run was asked for by a fixed cadence alone, which is what the bill counts it as. */
    #alarmByCadence = false;
    /** K-69, K-74: the deliveries the alarm's own drain asked about this run (`pendingExecutorDeliveries`), else null. */
    #firstAttemptsAsked: Map<string, string> | null = null;
    /** K-69: the scope's own alarm is running, whose arms for what it leaves due are no lost alarm (`armAlarmBy`). */
    /** K-69: the alarm runs now in progress; while one runs, an unset alarm is not a lost one (`armAlarmBy`). */
    #alarmRuns = 0;
    /**
     * Who is running which of this scope's schedules right now (`claimScheduleRun`). In memory only:
     * every caller of the scope meets here, and an evicted object simply forgets its claims.
     */
    readonly #scheduleClaims = new ScheduleClaims();
    /** The executor attempts under way here, by delivery and event (`claimExecutorAttempt`). In memory only, like the schedule claims. */
    readonly #executorClaims = new ScheduleClaims();
    /** #116: the operations that declared `idempotency: false` — refusals, not participants. */
    private readonly operationIdempotencyOptOut = new Set<string>();
    /** #2821: the operations that declared `impersonation: 'refused'` — no session may invoke them. */
    private readonly operationImpersonationRefused = new Set<string>();
    /** #2387: the operations held to a `ctx.check` — the pure adapter's set, from the same kernel read. */
    private readonly operationCheckHeld = new Set<string>();
    /**
     * #4361 row 7 (RFC live-client §8): name → the declared check of a read whose answer depends on the
     * person only through it (`sharedReadChecksOf`). A pass runs such a read once for everyone it admits.
     */
    private readonly operationSharedCheck = new Map<string, (ctx: OperationContext, input: unknown) => Promise<void>>();
    private readonly modules = new Map<string, RegisteredModule>();
    /** #2993 part 3: a bound operation → the module that declared it, which the scope's type runs or not. */
    private readonly operationModule = new Map<string, string>();
    /**
     * #2993 part 3: this scope's type, read once from `_substrat_meta` (a type never changes; the
     * fix and a load are the only writers, and both set it here). Undefined until first read.
     */
    private scopeTypeHeld: string | undefined;
    /** #2995: this scope's parent as its store holds it (`null`: none), read once; a load clears it. */
    private scopeParentHeld: string | null | undefined;
    /**
     * #2430: what a registered module, or a module the class's declared `permissions` lists, declares
     * `holder: 'system'` — the role and grant doors' refusals read it.
     */
    private readonly reservedKeys = new Set<string>(declaredReserved);
    /** #2447: every key those modules declare, marked or not — a role definition projected here reads it. */
    private readonly declaredKeys = new Set<string>(declaredListed);
    /** #1705: what this deployment exports to other verticals and imports from them. */
    private readonly crossVertical = new CrossVerticalRegistry();
    /**
     * #1706: every registered module's `peers`, as declared. The door's admission reads the
     * union (`collectPeers`), built once on first use: registration finishes in the
     * constructor, before any call can reach the door.
     */
    private readonly peerSources: { peers?: readonly PeerSpec[] }[] = [];
    private peerUnion: PeerDeclarations | undefined;
    private get peers(): PeerDeclarations {
      return capPeerDeclarations((this.peerUnion ??= collectPeers(this.peerSources)), this.storedPeerCap());
    }
    /**
     * D-83: the cap a named environment's seat stored (`ENVIRONMENT_PEER_CAP_META_KEY`), read on each use,
     * so a seat that replaced it is what the next check meets. One that does not parse caps every peer to
     * nothing: fail closed. So does none at all in a store the directory marked a copy (`is_copy = 1`: a
     * fork, a clean room, a snapshot, every store of a named environment's), since the cap is store-local
     * and a carry onto a new version lands without one: until its seat, or for good if the seat fails, it
     * answers its peers with nothing rather than with every declared key. An install is never marked, so
     * it is never capped; nor is a legacy row whose `is_copy` predates the column (NULL).
     */
    private storedPeerCap(): PeerSeatCap | undefined {
      const raw = this.hasTable('_substrat_meta') ? this.metaValue(ENVIRONMENT_PEER_CAP_META_KEY) : null;
      if (raw === null || raw === undefined) return this.markedCopy() ? {} : undefined;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const out: Record<string, string[]> = {};
        for (const [k, v] of Object.entries(parsed)) if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string');
        return out;
      } catch {
        return {};
      }
    }
    /** Whether the directory marked this store a copy, `is_copy = 1` alone (`storedPeerCap`). */
    private markedCopy(): boolean {
      return this.hasTable('_substrat_copy_origin') && this.sql.exec('SELECT 1 FROM _substrat_copy_origin WHERE id = 1 AND is_copy = 1').toArray().length > 0;
    }
    /**
     * App contracts step 5: every registered module's `offers`. A caller bound here for one of them
     * (a live `bound:<contract>` marker naming its install) is admitted to its operations.
     */
    private readonly offerSources: { moduleId: string; offers: readonly OfferSpec[] }[] = [];
    private offerUnion: OfferDeclarations | undefined;
    private get offers(): OfferDeclarations {
      return (this.offerUnion ??= collectOffers(this.offerSources));
    }
    private readonly guards = new Map<string, DeclaredGuard[]>();
    private readonly predicates = new Map<string, { module: string; handler: GuardPredicate }>();
    private readonly withdrawn = new Map<string, string>();
    private readonly relations = new Map<string, Set<string>>();
    /** entityType → its derived FTS5 index (#827). One entity type, one index. */
    private readonly searchPlans = new Map<string, SearchIndexPlan>();
    /** #811: the paged lists modules declare, by entity type. Same one-owner rule. */
    private readonly listPlans = new Map<string, ListIndexPlan>();
    /** #119: entity type → its archive/trash plan, from every registered module. */
    private readonly statePlans = new Map<string, EntityStatePlan>();
    /** #2166: entity type → the updated stamps the host holds, from every registered module. */
    private readonly updatedStampPlans = new Map<string, UpdatedStampPlan>();
    /** #2068: each registered module's erasure, in registration order — what `redactSubject` runs. */
    private readonly erasurePlans: ModuleErasurePlan[] = [];
    /** entityType → the declared attachment gate (#473): read key, write key (default: read), remove key (#3434). */
    private readonly attachmentTargets = new Map<string, AttachmentGate>();
    /** entityType → the `uploadLinks` policy its `attachmentTargets` entry declares; absent = no links. */
    private readonly uploadLinkPolicies = new Map<string, UploadLinkPolicy>();
    /** #4315: file-source provider → the key that reads its items, and the entity it is checked on. */
    private readonly sourceReadPolicies = new Map<string, SourceReadPolicy>();
    /** #4315: file-source provider → the key, entity type, size and types its uploads are held to. */
    private readonly sourceWritePolicies = new Map<string, SourceWritePolicy>();
    /**
     * entityType → the declared live-read gate (#938): the key a subscriber must hold
     * ON THAT ENTITY before a change to it is announced. Absent = announced to nobody;
     * `fanOutLive` treats a miss as silence, never as "unguarded".
     */
    private readonly liveTargets = new Map<string, PermissionKey>();
    private readonly checker: PermissionChecker;
    private readonly systemPrincipal: PrincipalId = principalId.parse(ulid());
    /**
     * The mint for event ids (#956) — its own monotonic floor, so the id's timestamp
     * is the operation's instant rather than whatever an unrelated wall-clock `ulid()`
     * in this isolate last stamped. The DO reads the wall clock today, so the two
     * agree; the seam is here for when it does not (the issue's other half).
     *
     * One DO is one scope, so this is already the per-scope mint #1335 asks for. What
     * it is NOT, on its own, is durable: a DO is evicted and revived constantly, and
     * NTP steps the wall clock backwards by small real amounts. The constructor
     * raises the floor to the outbox's own maximum, so a revived DO cannot mint
     * underneath rows it already stored.
     */
    private readonly mintEventId: UlidMint = createUlid();
    /**
     * K-74: the intent-id mint for THIS scope, floored at its own highest intent as `mintEventId` is at
     * its highest event. The handoff reads intents past a mark with `id > ?`, so an intent minted
     * below one already handed off (a clock stepped back across a restart) would never be handed off.
     * Per scope, never the process-wide mint: seeding that from one scope would move every other
     * scope's ids forward.
     */
    private readonly mintIntentId: UlidMint = createUlid();
    /** `module@version` → the SQL digest its journal row recorded, null for a row from before #2066. */
    private applied = new Map<string, string | null>();
    private migrationPromise?: Promise<boolean>;
    /** Latch: the applied count is reported to the directory once per DO instance. */
    private schemaVersionReported = false;
    /** The migration that failed on this instance, read back by `migrationFailure`. */
    private lastFailure: { version: string; error: string } | null = null;
    /** Passes of `applyPendingMigrations` that had work to do — see `migrationAttemptsOnInstance`. */
    private migrationRuns = 0;
    /** K-69: this instance's wake wrote a `provision-reconcile` intent no invoke has reported yet. */
    private reconcileAskUnsignalled = false;
    /**
     * TEST-ONLY (#1860): no production code reads this. An exact `'ping'` is answered
     * by `setWebSocketAutoResponse` without reaching `webSocketMessage` at all, and
     * this count is how a test proves that from outside the object — read through
     * `runInDurableObject` — rather than assuming the runtime's documented behaviour.
     */
    private webSocketMessagesHandled = 0;
    /** #4361 row 6: the signal socket's limits. A field so a test may shorten them. */
    protected readSignalLimits: ReadSignalLimits = READ_SIGNAL_LIMITS;
    /** #4591: the signal sockets' session; the kernel's, so both adapters answer a page the same way. */
    readonly signals: ReadSignalSession = new ReadSignalSession({
      on: () => this.signalsOn(),
      refused: () => this.signalsRefused(),
      version: () => this.env.SUBSTRAT_VERSION_ID ?? null,
      limits: () => this.readSignalLimits,
      tableOf: (hash) => this.readTableOf(hash),
      check: (state, reads, entitlements, run) => this.runWatched(state, reads, entitlements, run),
      clean: (at, tables) => stillClean(at, tables, this.revision.notesNow ?? new WriteNotes('asleep'), this.revision.revisionNow()),
      sharesAnswer: (operation) => this.operationSharedCheck.has(operation) && !this.guards.has(operation),
      // A facet holds no socket: its supervisor does, and asks it for each message and pass (row 9).
      sockets: () => (runtime === 'facet' ? [] : this.readsSockets().map((ws) => this.objectSocket(ws))),
    });
    /** Which tables each watch's last run read, per socket. In memory: a sleep forgets it. */
    private readonly watchTables = new WeakMap<WebSocket, Map<string, TableSet>>();
    /** #4361 row 9: the same for the sockets a facet's supervisor holds, by their tag. */
    private readonly heldWatchTables = new Map<string, Map<string, TableSet>>();
    /** #4361 row 9: drawn when a facet starts, so its supervisor tells a restart from no write. */
    private readonly facetStart = crypto.randomUUID();
    /** #4361 row 9: every write a facet has seen since it started (`noteWriteForSignals`). */
    private facetWrites = 0;
    /** The read tables sockets were opened with, by hash (kept in storage too, `READ_TABLES_KEY`). */
    private readonly readTables = new Map<string, ReadTable>();
    /**
     * #1722: while true, a write does not advance the write revision. True through the wake's
     * own idempotent DDL (which every wake re-runs, and which changes nothing) and through a
     * load's drop-and-replay, which sets the revision itself once the store is rebuilt.
     */
    private revisionSuspended = true;
    /**
     * RFC wire-signing §4 (#5385): what this object remembers about its nonce store between claims, so a
     * claim pays no count. This object is the store's only writer, which is what makes the memo safe.
     */
    private wireNonceMemo: WireNonceMemo = {};
    /**
     * #1722 (Codex #2008 r7): whether this store is a copy a carry wiped (it holds the
     * `carried_away` tombstone). Such a store takes no write: a stale request still routed here
     * after the wipe would land a write that belongs to no live copy. A load, a rollback's
     * restore, ends it. Read on every wake and after every load.
     */
    private carriedAwayCopy = false;
    /** Track B: a move's load in pieces is begun here and not finished (`STAGED_LOAD_KEY`): serve nothing. */
    private loadInPieces = false;
    /** #1722: the write revision, and the one way this object opens a transaction. */
    private readonly revision: WriteRevision;
    /** #3316: this object's rows by origin, or undefined when the upload bound no dataset. */
    private readonly scopeWork: ScopeWorkMeter | undefined;
    /** #3316: the tenant each point names, once known. */
    private scopeWorkTenantId: string | null = null;

    /**
     * #3316: the tenant this scope was provisioned for, for the scope-work points — read with the
     * meter paused, the one read it does not count: two indexed lookups per point until the scope is
     * provisioned, then none again in this wake.
     */
    private scopeWorkTenant(): string | null {
      if (this.scopeWorkTenantId !== null || !this.scopeWork) return this.scopeWorkTenantId;
      try {
        this.scopeWorkTenantId = this.scopeWork.uncounted(() => this.provisionedFor());
      } catch {
        // A point with no tenant is still a count; the scope and object ids name it.
      }
      return this.scopeWorkTenantId;
    }

    /**
     * Track B: the earliest instant (epoch ms) this facet asked to be woken at and the supervisor
     * has not yet read back (`supervisedCall`). Memory only, by design: if the object resets before
     * the supervisor reads it, the alarm the supervisor armed before the call fires instead, and
     * every alarm user re-arms from what the store holds.
     */
    #facetWakeAt: number | null = null;
    /** Track B: the tenant this facet's scope was provisioned for, once read (it never changes). */
    #facetTenant: string | null = null;
    /**
     * #3466: what each supervised call now inside this facet carries (`ScopePlatformCall`), newest
     * last. A facet's env is empty, so this is the only way its platform switches and reach arrive:
     * per call, and gone with it. Every path that reaches out runs inside a call; with none inside,
     * every switch reads off, as a facet's always did.
     */
    #platformCalls: ScopePlatformCall[] = [];
    /**
     * B18: the delivery mode this object last read or wrote under `DELIVERY_MODE_KEY`, kept so the
     * synchronous intent paths can ask `intentCapsLifted` without a storage read. Undefined until the
     * first migration pass reads it, and every write of the key sets it. Unread or unknown reads as
     * off, which keeps the caps: the safe side.
     */
    #deliveryModeSeen: { mode: 'shadow' | 'live'; environment: string | null } | null | undefined = undefined;
    /**
     * #3316, #3466: a facet's counts made while no call was inside (its constructor's own rows, work
     * a call left running), handed on with the next call that carries the switch, or dropped by one
     * that does not. Memory only, and capped: a reset loses them, as an object's dataset refusing a
     * write loses its point.
     */
    #scopeWorkPending: ScopeWorkCount[] = [];
    /**
     * Track B, a busy scope's move (`FACET_MOVE_CALL_HOLD_MS`): the hold on this object's door, which the
     * calls the route sends (`serveCall`, `serveSigned`) wait out once each, ended by the move or by its
     * own timer at the bound. Memory only: a reset ends it, and the calls it held with it, none of them run.
     */
    readonly #door = new CallDoor();

    /** Run one call that came through the door: after the hold on it, if any, which it waits out once. */
    #throughDoor<T>(body: () => Promise<T>): Promise<T> {
      return this.#door.through(body);
    }
    /**
     * #3466: which call a read belongs to. Each supervised call and catch-up pass runs in its own
     * async context holding what it carried, so a read made after an await uses its own call's handle
     * even when another call (an alarm, a probe) entered meanwhile and is still inside. Emptied when
     * the call ends, so work it left running reaches nothing. Without `AsyncLocalStorage` (a facet
     * loaded with no node flag; the platform loads its own with `nodejs_compat`), the newest call
     * inside, as before.
     */
    readonly #platformScope = (() => {
      const Als = asyncLocalStorageClass();
      return Als ? new Als<{ call: ScopePlatformCall | null }>() : null;
    })();

    /** Run `body` as the call that carried `live`, live for exactly as long as it runs. */
    async #asPlatformCall<T>(live: ScopePlatformCall | null, body: () => Promise<T>): Promise<T> {
      const held = { call: live };
      if (live) this.enterPlatformCall(live);
      try {
        return await (this.#platformScope ? this.#platformScope.run(held, body) : body());
      } finally {
        held.call = null;
        if (live) this.#platformCalls.splice(this.#platformCalls.lastIndexOf(live), 1);
      }
    }

    /** What the call this code runs for carried, else (outside any call's context) the newest inside. */
    #currentPlatformCall(): ScopePlatformCall | null {
      const held = this.#platformScope?.getStore();
      return held !== undefined ? held.call : (this.#platformCalls.at(-1) ?? null);
    }

    constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
      super(ctx, env);
      // Track B's rollback fence (`scope-facets.ts`): an object a scope supervisor served keeps the
      // scope's rows in its facet, not here. Refused before a single table is made, so a script
      // rolled back to this class neither answers from empty storage nor marks the object as a
      // scope's own. A facet's storage never holds the marker, so this is the object's check only.
      if (runtime === 'object') assertNotSupervised(ctx.storage);
      // #1860: the client's 45s keep-alive (demos/ticket0/app/src/feed.ts) answered at
      // the runtime level, before this object wakes for it. Without this, every idle
      // subscriber's ping still reaches `webSocketMessage` and pins the DO in memory —
      // exactly the hibernation cost `acceptWebSocket` (below) exists to avoid.
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
      // #3316: the rows each invocation runs, by origin, into Analytics Engine — only when the
      // upload bound a dataset. Built first, so the wake's own statements below are counted (`wake`).
      // A facet has no dataset of its own: it counts always, and hands each count to its supervisor
      // when the call inside carries the switch (owner decision 2026-12-08, #3466). The supervisor
      // stamps who ran it, so the identity here is never read.
      const scopeWork = env.SUBSTRAT_SCOPE_WORK;
      this.scopeWork = runtime === 'facet'
        ? new ScopeWorkMeter((count) => this.facetScopeWork(count), NO_SCOPE_WORK_IDENTITY)
        : scopeWork
        ? new ScopeWorkMeter(scopeWork, {
            tenant: () => this.scopeWorkTenant(),
            vertical: env.SUBSTRAT_VERTICAL ?? null,
            scopeId: ctx.id.name ?? null,
            objectId: ctx.id.toString(),
            versionId: env.SUBSTRAT_VERSION_ID ?? null,
            kind: env.SUBSTRAT_SCRIPT_KIND ?? null,
          })
        : undefined;
      // #1722: the ONE handle this object writes through and the one way it opens a transaction,
      // so every write advances the write revision a carry's restore is fenced on, inside the
      // transaction that commits it. Nothing else here may take the raw handle or open a
      // transaction on `ctx.storage` itself (`carried-copy.test.ts` in the kernel holds that).
      this.revision = new WriteRevision(
        ctx.storage.sql,
        ctx.storage,
        () => this.revisionSuspended,
        () => (this.carriedAwayCopy ? CARRIED_AWAY_WRITE_REFUSAL : null),
        () => this.expireIdleCaptures(),
        this.scopeWork ? (runtime) => this.scopeWork!.counting(runtime) : undefined,
      );
      this.sql = this.revision.sql;
      for (const stmt of executableSqlStatements(KERNEL_DDL)) {
        this.sql.exec(stmt);
      }
      this.applySpineColumnAdditions();
      // #5385: a store from before the nonce ledger has its live rows carried into it, in one
      // transaction, before any claim can run. Every start: it writes nothing once there is nothing new.
      this.revision.transactionSync(() => carryWireNoncesIn(this.switchSql(), Math.floor(Date.now() / 1000), this.wireNonceMemo));
      this.revisionSuspended = false;
      this.carriedAwayCopy = this.metaValue(CARRIED_AWAY_KEY) !== null;
      this.loadInPieces = ctx.storage.kv.get(STAGED_LOAD_KEY) !== undefined;
      // #2450: the triggers and tables an expiry emptied but could not drop go here, if no capture
      // is open, before any request runs.
      this.revision.untracked(() => {
        if (this.hasTable('_substrat_capture')) this.dropCaptureIfIdle();
      });

      for (const registration of modules) this.registerModule(registration);
      for (const [name, handler] of Object.entries(bareOps)) this.defineOperation(name, handler);

      // Which migrations have already run (a warm DO wakes with rows here).
      this.applied = readAppliedMigrations(this.sql);
      // #4361 row 6: every write from here on may queue a signal pass.
      this.revision.onWrite = () => this.noteWriteForSignals();

      // #1335: and where this DO's event ids have to resume from. A revived DO would
      // otherwise start its floor at the wall clock, and a clock that has stepped back
      // — an NTP correction is small but real — mints underneath rows already stored,
      // which `ORDER BY id` hands to nobody. Read here for the reason the migrations
      // above are: this is the code every wake runs, and `MAX(id)` on the primary key
      // is an index seek. An empty outbox leaves the floor where it was.
      const highest = (
        this.sql.exec('SELECT MAX(id) AS id FROM _substrat_outbox').toArray() as unknown as {
          id: string | null;
        }[]
      )[0]?.id;
      if (highest) this.mintEventId.seedFrom(highest);
      const highestIntent = (
        this.sql.exec('SELECT MAX(id) AS id FROM _substrat_platform_requests').toArray() as unknown as {
          id: string | null;
        }[]
      )[0]?.id;
      if (highestIntent) this.mintIntentId.seedFrom(highestIntent);

      // #2263: a peer holds only what this code's declaration names, whatever the tuples say. The
      // union is this class's code-time module set, so a promote (new code) is a new union.
      this.checker = this.checkerOver();
    }

    /**
     * The checker over the object's own reader, or a recorded read's, whose reader marks the directory
     * (#4361 row 6). K-82: two evaluators, picked by the node a check asks at. Inside the scope a
     * person's tenant-node role confers nothing when the scope's roles are its own; at the tenant
     * node that role is the node's own, so it answers there.
     */
    private checkerOver(outside?: (what: string) => void): PermissionChecker {
      const over = (tenantRoles: 'own-roles' | 'keep') =>
        createDoTupleChecker({ scopeSql: this.sql, controlPlane: this.controlPlaneReader(outside, tenantRoles) });
      return boundToPeerDeclarations(
        byCheckedNode(over('own-roles'), over('keep')),
        () => this.peers,
        // App contracts step 5: a bound install holds the keys its live markers open here.
        (caller) => boundOfferedKeys(this.switchSql(), this.offers, caller),
        // D-96 (#3436): a person question holds the keys of the person contract this code offers.
        () => this.offers.get(PERSON_CONTRACT_OFFER)?.permissions ?? new Set<string>(),
      );
    }

    // -- module registration (port of SqliteScopeHost.registerModule) ---------

    private registerModule(registration: ModuleRegistration): void {
      const manifest = registration.manifest;
      // A module may not take the routing's system name: its requests would pass for routed ones.
      assertModuleIdNotReserved(manifest.id);
      // #2412: one id, one registration — the refusal the coordinator and the pure host make, so a
      // module list they would turn away cannot start here.
      if (this.modules.has(manifest.id)) {
        throw new Error(`module already registered: ${manifest.id}`);
      }
      // #1835: the binder's own value, or nothing registers — as in the pure adapter.
      assertBoundOperations(manifest.id, registration.operations);
      // #119: refused before anything is recorded, as in the pure adapter.
      const trashTargets = registerTrashTargets(
        manifest.id,
        new Set(Object.keys(registration.operations?.handlers ?? {})),
        registration.operations?.inputs,
        manifest.entityStates,
        manifest.schedules,
      );
      // D-85: refused before anything else is recorded (a name taken, an undeclared key).
      const jobs = declaredJobsOf([...this.jobDeclarers, { manifest, jobs: registration.jobs }]);
      // D-90: an operation declared to wait names a process of its own module.
      assertWaitsNameProcesses(manifest.id, registration.operations, registration.jobs);
      if (registration.jobs) this.jobDeclarers.push({ manifest, jobs: registration.jobs });
      this.declaredJobs = jobs;
      this.purgeOnlyKeys.set(manifest.id, purgeOnlyKeysOf(manifest.schedules ?? []));
      for (const [operation, due] of dueByEventSchedulesOf(manifest.schedules)) this.dueSchedules.set(operation, due);
      for (const schedule of manifest.schedules ?? []) {
        if (!schedule.purge) {
          this.cadenceSchedules.set(schedule.operation, {
            moduleId: manifest.id,
            operation: schedule.operation,
            everyMinutes: schedule.cadence.everyMinutes,
          });
        }
        if (schedule.purge) {
          this.purgeSchedules.set(schedule.operation, {
            moduleId: manifest.id,
            entityType: schedule.purge.entityType,
            everyMinutes: schedule.cadence.everyMinutes,
          });
        }
      }
      // #2068: refused before anything is recorded, as on the pure host.
      const erasure = moduleErasurePlan(registration);
      if (manifest.peers?.length) this.peerSources.push({ peers: manifest.peers });
      if (manifest.offers?.length) this.offerSources.push({ moduleId: manifest.id, offers: manifest.offers });
      // #827: the FTS indexes `searchables` declares, appended after the module's
      // own migrations so the content table exists when the trigger references it.
      // Same derivation as the pure adapter — both call the kernel, neither owns
      // an opinion about the DDL.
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
      // #119: the archive/trash plans, refusing a second owner of one entity type.
      addStatePlans(this.statePlans, manifest.id, manifest.entityStates, manifest.permissions);
      addUpdatedStampPlans(this.updatedStampPlans, manifest.id, manifest.updatedStamps);
      // #811: the list indexes `lists` declares, same placement and same reason.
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
      // #1705: the same registry, the same refusals, as the coordinator and the pure host.
      this.crossVertical.register(manifest, registration.imports, registration.withheld);
      this.modules.set(manifest.id, {
        id: manifest.id,
        // The order the kernel writes once (#1677): authored, then search, then list indexes.
        migrations: moduleMigrations(registration),
        steps: migrationSteps(registration),
        consumers: Object.entries(registration.consumers ?? {}).map(([eventType, handler]) => ({
          eventType,
          handler,
        })),
      });
      noteReservedKeys(this.reservedKeys, manifest);
      noteDeclaredKeys(this.declaredKeys, manifest);
      if (erasure) this.erasurePlans.push(erasure);
      for (const [name, handler] of Object.entries(registration.predicates ?? {})) {
        this.predicates.set(name, { module: manifest.id, handler });
      }
      for (const guard of manifest.guards ?? []) {
        const forOperation = this.guards.get(guard.before) ?? [];
        forOperation.push({ predicate: guard.predicate, config: guard.config, declaredBy: manifest.id });
        this.guards.set(guard.before, forOperation);
      }
      for (const rel of manifest.entityRelations ?? []) {
        const parents = this.relations.get(rel.entityType) ?? new Set<string>();
        parents.add(rel.parentType);
        this.relations.set(rel.entityType, parents);
      }
      // Attachment targets (#473): entityType → the gate the attachment surface enforces.
      // Re-declaring with the same gate is idempotent; a different gate is refused —
      // ambiguous authority must not depend on registration order (mirror of the pure
      // adapter, which validates the same way).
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
      // #4315: which key reads a file-source provider's items, and on which entity. Two modules
      // declaring one provider alike is idempotent; differently is refused (mirror of the pure adapter).
      for (const read of manifest.sourceReads ?? []) {
        const policy: SourceReadPolicy = { permission: read.permission as PermissionKey, entityType: read.entityType };
        const known = this.sourceReadPolicies.get(read.provider);
        if (known && JSON.stringify(known) !== JSON.stringify(policy)) {
          throw new Error(`conflicting sourceReads for provider '${read.provider}'`);
        }
        this.sourceReadPolicies.set(read.provider, policy);
      }
      // #4315: which key uploads to a file-source provider's storage, on which entity, how large and
      // which types. Declared alike twice is idempotent; differently is refused, as reads are.
      for (const write of manifest.sourceWrites ?? []) {
        const policy: SourceWritePolicy = {
          permission: write.permission as PermissionKey,
          entityType: write.entityType,
          maxBytes: write.maxBytes,
          contentTypes: write.contentTypes ?? null,
        };
        const known = this.sourceWritePolicies.get(write.provider);
        if (known && JSON.stringify(known) !== JSON.stringify(policy)) {
          throw new Error(`conflicting sourceWrites for provider '${write.provider}'`);
        }
        this.sourceWritePolicies.set(write.provider, policy);
      }
      // Live-read targets (#938): entityType → the read key a subscriber must pass ON
      // THAT ENTITY before a change to it is announced. Validated exactly like the
      // attachment gate above, and for a sharper reason: two modules disagreeing about
      // which key guards an entity type would make "who may watch this" depend on
      // registration order, and the losing declaration would be the one that was meant
      // to be stricter. An entity type nobody declares is announced to nobody.
      for (const target of manifest.liveTargets ?? []) {
        const existing = this.liveTargets.get(target.entityType);
        if (existing && existing !== target.readPermission) {
          throw new Error(
            `conflicting liveTargets for '${target.entityType}': ` +
              `(${existing}) vs (${target.readPermission})`,
          );
        }
        this.liveTargets.set(target.entityType, target.readPermission);
      }
      // #2412: a module's own handler must not be silently unbound by its own manifest. The check
      // sits inside the loop, so names earlier in the list are already deleted when it throws —
      // as on the other two hosts, and harmless because the constructor throw discards the instance.
      const ownOps = new Set(Object.keys(registration.operations?.handlers ?? {}));
      for (const name of manifest.withdraws ?? []) {
        if (ownOps.has(name)) {
          throw new Error(
            `${manifest.id} withdraws its own operation: ${name} (a module cannot withdraw itself — just don't register it)`,
          );
        }
        this.withdrawn.set(name, manifest.id);
        this.operations.delete(name);
      }
      // #893: a schema declared for an operation this module does not bind
      // enforces nothing while reading as coverage — refused, as in the pure adapter.
      const declaredInputs = registration.operations?.inputs ?? {};
      const unbound = Object.keys(declaredInputs).filter((name) => !ownOps.has(name));
      if (unbound.length > 0) {
        throw new Error(
          `${manifest.id} declares operations.inputs for unbound operation(s): ` +
            `${unbound.sort().join(', ')} — a schema on nothing reads as a parse that is not there`,
        );
      }
      // Same rule for a declared precondition, and it matters more: a
      // `concurrency` on an unbound name is a guarantee nothing enforces.
      const declaredConcurrency = registration.operations?.concurrency ?? {};
      const unguarded = Object.keys(declaredConcurrency).filter((name) => !ownOps.has(name));
      if (unguarded.length > 0) {
        throw new Error(
          `${manifest.id} declares operations.concurrency for unbound operation(s): ` +
            `${unguarded.sort().join(', ')} — a precondition on nothing reads as a guard that is not there`,
        );
      }
      // #116: same rule again for an opt-out — one on an unbound name reads as a
      // deliberate exclusion of an operation that is not there.
      const declaredOptOuts = registration.operations?.idempotencyOptOuts ?? [];
      const impersonationRefused = registration.operations?.impersonationRefused ?? [];
      const unboundOptOuts = declaredOptOuts.filter((name) => !ownOps.has(name));
      if (unboundOptOuts.length > 0) {
        throw new Error(
          `${manifest.id} declares idempotency: false for unbound operation(s): ` +
            `${[...unboundOptOuts].sort().join(', ')} — an opt-out on nothing reads as an ` +
            'exclusion someone decided, of an operation that does not exist',
        );
      }
      const checkHeld = checkHeldOperationsOf(registration.operations);
      const sharedChecks = sharedReadChecksOf(registration.operations);
      for (const [name, handler] of Object.entries(registration.operations?.handlers ?? {})) {
        this.defineOperation(name, handler);
        if (this.operations.has(name)) this.operationModule.set(name, manifest.id);
        if (checkHeld.has(name) && this.operations.has(name)) this.operationCheckHeld.add(name);
        const sharedCheck = sharedChecks.get(name);
        if (sharedCheck && this.operations.has(name)) this.operationSharedCheck.set(name, sharedCheck);
        // The schema follows the HANDLER, not the name: a withdrawn operation
        // never binds, and has nothing to parse for.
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

    private defineOperation(name: string, handler: OperationHandler<never, unknown>): void {
      if (this.withdrawn.has(name)) return; // withdrawn by another manifest — never binds
      // The coordinator and the pure host refuse a repeat the same way (`bindOperation`): a second
      // registration would otherwise replace the first without a word.
      if (this.operations.has(name)) throw new Error(`operation already defined: ${name}`);
      this.operations.set(name, handler);
    }

    // -- RPC surface ----------------------------------------------------------

    /**
     * Trigger lazy migration (the coordinator calls this at provision time).
     * Returns the applied-migration count if this call applied any, else null —
     * the coordinator projects the count into the directory's `schema_version`
     * and skips the write when nothing changed.
     *
     * `ensureMigrations` memoises its promise, so every later call on a warm DO
     * resolves to the SAME `true` without applying anything — until something
     * clears the memo (`retryMigrations`, `importDump`), which is a fresh pass and
     * may apply. Reporting on each of the cached ones would bill a control-plane
     * RPC per stub mint to store a number that has not moved — hence the
     * once-per-instance latch.
     */
    async migrate(): Promise<number | null> {
      const applied = await this.ensureMigrations();
      await this.armDueFacetMove();
      if (!applied || this.schemaVersionReported) return null;
      this.schemaVersionReported = true;
      return this.applied.size;
    }

    /**
     * A registered move that no alarm covers is woken by whatever reaches this object next: a sweeper's
     * visit and every call migrate it first (`migrate`). Arms only earlier, at the move's due time (now, or
     * the end of its back-off), so with an alarm in place it writes nothing; a move that stopped by itself
     * is a person's to ask again, and arms nothing. One kv read where no move is registered.
     */
    private async armDueFacetMove(): Promise<void> {
      if (runtime === 'facet') return;
      const registration = this.ctx.storage.kv.get<FacetMoveRegistration>(FACET_MOVE_KEY);
      if (!registration || registration.stopped) return;
      // The wake's own gate: with the switch off (the kill switch) or no tenant, its wake gives up at once,
      // and arming it on every call would cost an alarm write and an empty run per call. The registration
      // stays, so the first call after the switch is on again arms it.
      if (!this.facetMoveRunnable()) return;
      await this.armAlarmBy(Math.max(facetMoveDueAt(registration), Date.now()));
    }

    /**
     * A FRESH migration attempt — the reconciliation sweep's retry affordance
     * (kernel-design §5.3, #49).
     *
     * `ensureMigrations` memoises its promise, and a REJECTED promise stays
     * assigned: every later `migrate()` on a warm instance returns the same
     * cached rejection without re-attempting (deliberate on the success path —
     * see `migrate` — but it means a sweep that "wakes" a failed scope through
     * the ordinary door retries nothing). This clears the latch and re-runs
     * `applyPendingMigrations`: already-journaled versions are skipped by the
     * `applied` set and the in-transaction re-check, so a concurrent or repeated
     * retry can never double-apply — the worst case is a redundant no-op pass.
     *
     * Same return contract as `migrate()`: the applied count when this call
     * applied any, else null; a still-failing migration rejects (and refreshes
     * `lastFailure` for the coordinator's read).
     */
    async retryMigrations(): Promise<number | null> {
      this.migrationPromise = undefined;
      this.lastFailure = null;
      // The reported latch is NOT reset: a successful retry returns the fresh
      // count below, and the coordinator records it on this same call.
      const applied = await this.ensureMigrations();
      return applied ? this.applied.size : null;
    }

    /**
     * How many times THIS instance has actually executed a migration pass —
     * the observable that distinguishes a fresh attempt from the memoised
     * rejection. The directory's `attempts` counter cannot: the coordinator
     * increments it whenever `migrate()` rejects, cached or not. Test/diagnostic
     * surface; the sweep itself never reads it.
     */
    migrationAttemptsOnInstance(): number {
      return this.migrationRuns;
    }

    /**
     * The last failed migration attempt on this instance, with the count that did
     * land before it. The coordinator reads this on `migrate()`'s rejection path to
     * record what failed (#32) — an extra RPC only when a scope is already broken.
     *
     * Instance state, not storage: `ensureMigrations` memoises its promise, so a
     * failed instance keeps returning the same rejection and this stays in step
     * with it. A restarted DO re-attempts and repopulates.
     */
    migrationFailure(): { version: string; error: string; applied: number } | null {
      return this.lastFailure ? { ...this.lastFailure, applied: this.applied.size } : null;
    }

    /**
     * This scope's database size in bytes (#1524): `SqlStorage.databaseSize`, which Cloudflare
     * bills on. Its one caller is an on-demand storage reading, never a sweep, because reaching
     * it wakes this DO.
     */
    databaseSize(): number {
      return this.sql.databaseSize;
    }

    /**
     * This scope's attachment bytes (#2501): what its attachment rows sum to
     * (`ATTACHMENT_BYTES_SQL`). Read without migrating, as `databaseSize` is. The constructor lays
     * the spine, so the table is always there, and a copy wiped of its rows reads 0.
     */
    attachmentBytes(): number {
      return (this.sql.exec(ATTACHMENT_BYTES_SQL).toArray()[0] as { bytes: number }).bytes;
    }

    /**
     * The PITR bookmarks this scope recorded before migration passes (#286),
     * newest first — what a backout UI offers as rewind points. Rows taken after
     * a rewind's target no longer exist post-rewind, by construction (they live
     * in the storage the rewind restores).
     */
    /**
     * When each migration ran (#1236), newest first. `applied_at` has been
     * written since this table shipped and selected by nobody — the frontier
     * readers want `(module_id, version)` only — so "when did this scope's
     * schema change" had no answer. A pre-column row reads null, a fact.
     *
     * Every row, never a page (#2553): the caller treats the list as the scope's whole
     * migration history, and a cap truncated it silently once a scope passed 100 rows.
     * A row is a few short columns (~150 B on the wire) and every row is an authored
     * migration a push shipped, so the set is bounded by authored migrations × pushes:
     * hundreds of rows, tens of KB, far under the RPC and response limits.
     *
     * `rowid DESC` breaks a tie: each migration reads its own clock, so neighbours can
     * share a millisecond, and the rowid is the order they were written in. `module_id,
     * version` ascending would read those oldest-first.
     */
    appliedMigrations(): {
      moduleId: string;
      version: string;
      appliedAt: string | null;
      durationMs: number | null;
      rowsChanged: number | null;
    }[] {
      return this.sql
        .exec(
          `SELECT module_id, version, applied_at, duration_ms, rows_changed FROM _substrat_migrations
            ORDER BY applied_at DESC, rowid DESC`,
        )
        .toArray()
        .map((r) => ({
          moduleId: r.module_id as string,
          version: r.version as string,
          appliedAt: (r.applied_at as string | null) ?? null,
          durationMs: (r.duration_ms as number | null) ?? null,
          rowsChanged: (r.rows_changed as number | null) ?? null,
        }));
    }

    /**
     * The events not yet shipped to Tier 2 (#1334), oldest first — and what the read
     * stepped over (#1636). `ORDER BY id` is chronological (ULID) and stable, so a drain
     * resumes where it stopped.
     *
     * The kernel's read, shared with the pure adapter: a row that will not decode is
     * neither returned nor stamped, and the rows behind it still come back. An object
     * rather than an array because it crosses the RPC — a property on an array would not.
     */
    undrainedEventsRead(limit: number, offset?: number): UndrainedRead {
      return readUndrainedOutbox(
        (at, count) =>
          this.sql
            .exec(
              `SELECT * FROM _substrat_outbox WHERE drained_at IS NULL AND ${emittedHere()} ORDER BY id LIMIT ? OFFSET ?`,
              count,
              at,
            )
            .toArray() as unknown as OutboxRow[],
        limit,
        offset,
      );
    }

    /**
     * The same read as a bare array, for a coordinator deployed before
     * `undrainedEventsRead` (#1636) — kept so that pairing still drains, and still steps
     * over a bad row rather than stalling on it. It just cannot say that it did.
     */
    undrainedEvents(limit: number): DrainedEvent[] {
      return this.undrainedEventsRead(limit).events;
    }

    /**
     * Stamp `drained_at` on shipped events (#1334). Idempotent — a re-mark is a no-op,
     * and the returned count is how that becomes observable: the coordinator writes its
     * `drainEvents` admin receipt only when this is nonzero, so a retried pass records
     * no egress it did not actually perform.
     */
    /**
     * #1705: the producer's release to `input.consumer`, decided by THIS deployment's own
     * declarations. The pure adapter's `readExports`, row for row. The plan and the decision
     * are the kernel's, so the two hosts cannot release different rows from the same outbox.
     *
     * On the queue, so no operation is mid-transaction while the outbox is read. An event
     * must not reach another vertical before the transaction that wrote it has committed.
     */
    async exportedEventsRead(
      input: ExportReadInput,
      tenantId: TenantId,
      scopeId: ScopeId,
      /**
       * #2029: the consumer is a peer, so the read is gated by its door. `instance` pins it to the
       * gate's read, as every door call is; `held` says the rewind hold keeps the consumer off, and
       * then it holds nothing here: every key is missing, the answer a switched-off consumer gets.
       */
      door?: { instance: string } | { held: true },
    ): Promise<ExportedBatch | SystemDoorMoved> {
      const held = door !== undefined && 'held' in door;
      if (!held && this.peerDoorMoved(input.consumer, door?.instance)) return SYSTEM_DOOR_MOVED;
      await this.ensureMigrations();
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
      if (held) return { ...quiet, paused: { missing: plan.keys as PermissionKey[] } };
      const due = exportDue(this.crossVertical.exports(), input);
      // Decide the binding, switch and key coverage in the same turn that reads the batch.
      return this.queue.enqueue(async () => {
        const released = input.offered?.length
          ? bindingReleases(
              this.crossVertical.exports(),
              scopeTypePlan.declared ? collectOffers(this.offerSources.filter((m) => this.runs(m.moduleId))) : this.offers,
              input.offered,
              boundContractsOfApp(this.switchSql(), input.consumer),
            )
          : new Map<string, { contract: string; event: string }>();
        const keys = keysStillNeeded(this.crossVertical.exports(), plan.types, released) as PermissionKey[];
        const coverage = await this.checker.covers({ kind: 'vertical', id: input.consumer, scope: scopeId }, keys, { tenantId, scopeId });
        if (!coverage.covered) return { ...quiet, paused: { missing: coverage.missing } };
        const q = exportReadQuery(plan.types, input.after, input.limit);
        const rows = this.sql.exec(q.sql, ...q.params).toArray() as unknown as ExportRow[];
        const batch = planExportBatch({
          rows,
          wanted: plan.wanted,
          after: input.after,
          limit: input.limit,
          hopsBefore: (row) =>
            row.caused_by
              ? (((this.sql.exec(EXPORT_HOPS_SQL, row.caused_by).toArray()[0] as { hops: number } | undefined)?.hops) ?? 0)
              : 0,
          previousDue:
            due === null
              ? null
              : (row) =>
                  this.sql.exec(EXPORT_PREVIOUS_SQL, row.entity_type, row.entity_id, row.id, due).toArray()[0] as
                    | { number: number | null }
                    | undefined,
        });
        return { ...batch, events: stampReleased(batch.events, released), unexported: plan.unexported, paused: null };
      });
    }

    /** #1705: what this deployment imports, and this scope's watermark per producer. */
    async importStateRead(): Promise<ImportState> {
      await this.ensureMigrations();
      const consumes = this.crossVertical.consumes();
      if (consumes.length === 0) return { consumes: [], cursors: [] };
      const cursors = this.sql
        .exec(IMPORT_CURSORS_SQL)
        .toArray()
        .map((r) => ({
          source: r.source_scope_id as string,
          vertical: r.source_vertical as string,
          cursor: r.cursor as string,
          updatedAt: r.updated_at as string,
        }));
      return { consumes, cursors } as ImportState;
    }

    /**
     * #1705 PR 2 / #1738: does this DO hold a scope PROVISIONED here for `tenantId`?
     *
     * A CP-less deployment has no directory to ask whether it serves a scope. What it does
     * have is what provisioning wrote. A scope this deployment never provisioned has none of
     * it: its DO is empty, and a cross-vertical verb answering from it is a wrong answer rather
     * than a failure: a watermark of "never read", or a delivery journaled into a scope that is
     * not the install.
     *
     * The answer is the `provisioned_for` RECEIPT `applyProjection` writes (#1738): the tenant
     * this scope was provisioned for, stated rather than inferred. A receipt decides alone, so
     * a scope holding a receipt for ANOTHER tenant is refused whatever role rows sit in it (K-3's
     * pair check), and a stray role row can no longer make a scope serve a tenant it was never
     * provisioned for.
     *
     * A scope with NO receipt was provisioned before it existed (a load never brings the dump's:
     * it describes the scope the dump came from, and the store keeps its own, #2016). Only then
     * is the old inference used: `provisionScopeLocal` projected role definitions under the
     * tenant, so a `_substrat_roles` row for it says the same thing. The next projection
     * (reconcile, or the restore's repair) or lifecycle delivery writes the receipt, after which
     * the inference is never consulted again.
     *
     * Read without migrating, so asking about a foreign scope leaves its DO as empty as it found it.
     */
    async servesTenant(tenantId: TenantId): Promise<boolean> {
      const { verdict } = this.tenantVerdict(tenantId);
      return verdict === 'recorded' || verdict === 'inferred';
    }

    /**
     * #2035: whether the ownerless reconcile may seat this scope for `tenantId` — it serves it, or
     * the platform's word may record it where a lifecycle delivery's would (`backfills`). False for a
     * foreign scope and for a DO nothing provisioned or loaded here. Read only, without migrating:
     * the receipt is written by `seatTuplesFor`, which judges this rule again in the unit that
     * applies the seat and the recorded-off positions, so no door admits the scope before they
     * hold, and a failed seat records nothing.
     */
    seatsTenant(tenantId: TenantId): boolean {
      const { verdict } = this.tenantVerdict(tenantId);
      return verdict === 'recorded' || this.backfills(verdict);
    }

    /**
     * #2016: whether the platform's word may record the tenant on a scope with no receipt — one
     * provisioned before the receipt (its role rows agree), or one whose tenant nothing recorded
     * although it holds data (a load from a world that keeps its roles elsewhere). A DO never
     * provisioned here records nothing, or `servesTenant` would answer for a scope it does not hold.
     */
    private backfills(verdict: TenantVerdict): boolean {
      return verdict === 'inferred' || (verdict === 'unknown' && this.holdsData());
    }

    /**
     * #2541: this scope's database size, or null when the deployment does not hold it. The held
     * check and the read are ONE call: a reap or wipe cannot land between them, so a scope that
     * stopped being held is answered "not held", never with a number.
     */
    async databaseSizeIfHeld(): Promise<number | null> {
      return (await this.holdsScope()) ? this.databaseSize() : null;
    }

    /** #2541: this scope's attachment bytes, or null when the deployment does not hold it; one call, as the size is. */
    async attachmentBytesIfHeld(): Promise<number | null> {
      return (await this.holdsScope()) ? this.attachmentBytes() : null;
    }

    /**
     * #2544: the introspection reads that name only a scope id, each as the held check and the read
     * in ONE call (as the size reads above are): `null` says the deployment does not hold this scope,
     * never an empty answer. The read itself is the one the unguarded method makes.
     */
    private async ifHeld<T>(read: () => T | Promise<T>): Promise<T | null> {
      return (await this.holdsScope()) ? read() : null;
    }

    facetEventsIfHeld(input: EventFacetInput): Promise<EventFacetResult | null> {
      return this.ifHeld(() => this.facetEvents(input));
    }

    eventEffectsIfHeld(input: { eventId: EventId; maxNodes?: number }): Promise<EffectsTree | null> {
      return this.ifHeld(() => this.eventEffects(input));
    }

    invocationEventsIfHeld(input: { invocationId: string; limit?: number }): Promise<InvocationEvents | null> {
      return this.ifHeld(() => this.invocationEvents(input));
    }

    deadLettersIfHeld(input: { limit?: number; cursor?: string }): Promise<Page<DeadLetter> | null> {
      return this.ifHeld(() => this.deadLetters(input));
    }

    lifecycleFlowIfHeld(input: LifecycleFlowInput): Promise<LifecycleFlowResult | null> {
      return this.ifHeld(() => this.lifecycleFlow(input));
    }

    operationSeriesIfHeld(input: OperationSeriesInput): Promise<OperationSeriesResult | null> {
      return this.ifHeld(() => this.operationSeries(input));
    }

    eventCauseIfHeld(input: { eventId: EventId; maxDepth?: number }): Promise<CauseChain | null> {
      return this.ifHeld(() => this.eventCause(input));
    }

    entityHistoryIfHeld(input: {
      entityType: string;
      entityId: string;
      limit?: number;
      cursor?: string;
    }): Promise<Page<HistoryEntry> | null> {
      return this.ifHeld(() => this.entityHistory(input));
    }

    appliedMigrationsIfHeld() {
      return this.ifHeld(() => this.appliedMigrations());
    }

    migrationBookmarksIfHeld() {
      return this.ifHeld(() => this.migrationBookmarks());
    }

    introspectTablesIfHeld(): Promise<ScopeTable[] | null> {
      return this.ifHeld(() => this.introspectTables());
    }

    /**
     * #2563: the table page and the SQL console, each as the held check and the read in ONE call.
     * They answer as a `DoReply` (a refusal keeps its code across the hop, #113), `null` outside it
     * for a scope the deployment does not hold. The carry's reader of a wiped copy's tombstone does
     * not come through here: that copy is not held, by design, and it asks `introspectTableReply`.
     */
    introspectTableIfHeld(table: string, limit: number, offset: number): Promise<DoReply<ScopeTablePage> | null> {
      return this.ifHeld(() => this.introspectTableReply(table, limit, offset));
    }

    introspectQueryIfHeld(sql: string, params?: ScopeQueryParams): Promise<DoReply<ScopeQueryResult> | null> {
      return this.ifHeld(() => this.introspectQueryReply(sql, params));
    }

    undrainedEventsReadIfHeld(limit: number, offset?: number): Promise<UndrainedRead | null> {
      return this.ifHeld(() => this.undrainedEventsRead(limit, offset));
    }

    redrainCountIfHeld(drainedBefore: string): Promise<number | null> {
      return this.ifHeld(() => this.redrainCount(drainedBefore));
    }

    /**
     * #2541: whether this object is a scope the deployment holds, asked by a read that names only a
     * scope id. False for a DO nothing provisioned or loaded here (never provisioned), for a reaped
     * scope's name addressed again (its tombstone), and for a copy a carry wiped, whose rows went
     * with the wipe. Held otherwise: a provision receipt or role rows, or state (`holdsData`). Read
     * without migrating, so a refusal leaves the DO as it found it.
     */
    private async holdsScope(): Promise<boolean> {
      if (this.carriedAwayCopy || (await this.isReaped())) return false;
      return this.provisionedFor() !== null || this.holdsRoles() || this.holdsData();
    }

    /** Whether the scope holds any role row, of whichever tenant; read without migrating. */
    private holdsRoles(): boolean {
      return this.hasTable('_substrat_roles') && this.sql.exec('SELECT 1 FROM _substrat_roles LIMIT 1').toArray().length > 0;
    }

    /**
     * #2016: what one door into this scope needs from its storage on a CP-less host, in ONE call —
     * how `tenantId` reads against the scope (`tenantVerdict`), and the lifecycle the platform
     * delivered (#1713). The coordinator refuses a foreign or an `unknown` pair before any guard,
     * handler or store lookup runs, and logs the `unknown` refusal (#2035). Read without migrating, like
     * `servesTenant`.
     */
    admission(tenantId: TenantId): {
      verdict: TenantVerdict;
      lifecycle: StoredScopeLifecycle | null;
      /** #2995: this scope's type and its parent (`null`: none), which a CP-less host's doors judge by. */
      type: string;
      parent: string | null;
    } {
      return {
        verdict: this.tenantVerdict(tenantId).verdict,
        lifecycle: readLifecycle(this.switchSql()),
        type: this.scopeType(),
        parent: this.scopeParent(),
      };
    }

    /**
     * #1738 / #2016: this scope's tenant against `tenantId` — the one reading behind the served-here
     * gate, every door's pair check and the lifecycle delivery's back-fill.
     *
     *  - `recorded`: the `provisioned_for` receipt names `tenantId`.
     *  - `foreign`: the receipt names another tenant, or — on a scope provisioned before receipts
     *    existed — the scope holds role rows and none of them is `tenantId`'s.
     *  - `inferred`: no receipt, and a role row for `tenantId` (what `provisionScopeLocal` projected
     *    before the receipt existed).
     *  - `unknown`: no receipt and no role rows — never provisioned here, or loaded from a world
     *    that keeps its roles elsewhere and not yet repaired. Nothing to hold the pair against.
     *
     * `held` is the receipt read, so a refusal can name it. Read without migrating, so asking about
     * a foreign scope leaves its DO as empty as it found it.
     */
    private tenantVerdict(tenantId: string): { verdict: TenantVerdict; held: string | null } {
      const held = this.provisionedFor();
      if (held !== null) return { verdict: held === tenantId ? 'recorded' : 'foreign', held };
      if (!this.hasTable('_substrat_roles')) return { verdict: 'unknown', held };
      if (this.sql.exec('SELECT 1 FROM _substrat_roles WHERE tenant_id = ? LIMIT 1', tenantId).toArray().length > 0) {
        return { verdict: 'inferred', held };
      }
      const anyRole = this.sql.exec('SELECT 1 FROM _substrat_roles LIMIT 1').toArray().length > 0;
      return { verdict: anyRole ? 'foreign' : 'unknown', held };
    }

    /**
     * #2016: whether a scope with no receipt and no role rows holds state — rather than being a DO
     * nothing ever provisioned or loaded here. Only such a scope takes its tenant from a lifecycle
     * delivery: recording one in an empty DO would make `servesTenant` answer for a scope this
     * deployment does not hold.
     *
     * Every provision since #1738 writes the receipt itself (that IS the durable provision marker),
     * so this only ever judges a scope from before it, or a load from an older platform. A module
     * with no SQL migrations still leaves spine state, so any of it counts, not migrations alone:
     * applied migrations, scope tuples (its grants, `system:` ones included), events, schedule state.
     */
    private holdsData(): boolean {
      return HOLDS_DATA_TABLES.some(
        (table) => this.hasTable(table) && this.sql.exec(`SELECT 1 FROM ${table} LIMIT 1`).toArray().length > 0,
      );
    }

    /** K-82: whether this scope's roles are its own (`defineScopeDO`'s `ownRoles`), read now. */
    private ownsRoles(): boolean {
      return options.ownRoles?.(this.env) === true;
    }

    /**
     * K-82: run `write` as one unit when this scope's roles are its own, so the role, its event, its
     * admin row and the fence commit together or not at all; as it always ran otherwise.
     */
    private inRoleUnit<T>(write: () => T): T {
      return this.ownsRoles() ? this.revision.transactionSync(write) : write();
    }

    /**
     * K-82: at a scope whose roles are its own, the record a write of one person's scope roles
     * leaves, in the caller's task (`recordScopeMembership`): the event, the admin rows and, on a
     * take, the fence. Nothing at any other scope. `tenantId` is the door's, or else the receipt's;
     * a scope naming neither refuses, since an event names its tenant.
     */
    private recordMembershipHere(tenantId: string | null, scopeId: string, write: ScopeMembershipWrite): void {
      if (!this.ownsRoles()) return;
      const tenant = tenantId ?? this.provisionedFor();
      if (!tenant) {
        throw substratError('conflict', `scope ${scopeId} declares its roles its own and names no tenant: provision it before writing a role in it`);
      }
      recordScopeMembership(
        this.switchSql(),
        {
          tenantId: tenant as TenantId,
          scopeId: scopeId as ScopeId,
          now: new Date().toISOString(),
          mintEventId: (ms) => this.mintEventId(ms),
          version: this.env.SUBSTRAT_VERSION_ID ?? null,
        },
        write,
      );
    }

    /** #1738: the tenant this scope's `provisioned_for` receipt names, or null; read without migrating. */
    private provisionedFor(): string | null {
      return this.hasTable('_substrat_meta') ? this.metaValue(PROVISIONED_FOR_KEY) : null;
    }

    private hasTable(name: string): boolean {
      return tableExists(this.sql, name);
    }

    /** #1705 PR 2: the outbox's insertion mark (`OUTBOX_MARK_SQL`). */
    private outboxMark(): number {
      return Number((this.sql.exec(OUTBOX_MARK_SQL).toArray()[0] as { mark: number } | undefined)?.mark ?? 0);
    }

    /** #1705 PR 2: exported-type rows added above `mark`. */
    private exportedSince(types: readonly string[], mark: number): number {
      const q = exportedSinceQuery(types, mark);
      return Number((this.sql.exec(q.sql, ...q.params).toArray()[0] as { n: number } | undefined)?.n ?? 0);
    }

    /**
     * #1705: apply a batch another vertical exported. The pure adapter's `deliverToPeer`
     * body, on this scope's queue: the compare-and-set on the watermark, a dead letter per
     * importing module for each withheld event, one storage transaction per (event, module)
     * with its journal row, the watermark moved last, then the post-commit tail.
     *
     * The coordinator parses the batch before it gets here and runs the executors after.
     * Executors live on the coordinator here, as they do after an invoke.
     */
    async importApply(
      batch: ImportBatch,
      tenantId: TenantId,
      scopeId: ScopeId,
      /** #2029: the instance the peer door's gate read for the producer; on another, nothing applies. */
      doorInstance?: string,
    ): Promise<ImportResult | SystemDoorMoved> {
      return this.applyImport(batch, tenantId, scopeId, doorInstance, { after: batch.after, next: batch.next });
    }

    /**
     * K-74 (#3492): an event another app's broker PUSHED here. `importApply`'s body with no
     * compare-and-set and no watermark move, so a pushed event that arrives ahead of an earlier
     * one cannot make the pull path skip that one; the pull path finds this one journaled.
     */
    async importPushed(
      pushed: PushedImport,
      tenantId: TenantId,
      scopeId: ScopeId,
      doorInstance?: string,
    ): Promise<ImportResult | SystemDoorMoved> {
      return this.applyImport(pushed, tenantId, scopeId, doorInstance, null);
    }

    /** One import, pulled (`edge`: the compare-and-set and the advance) or pushed (`edge` null). */
    private async applyImport(
      batch: PushedImport,
      tenantId: TenantId,
      scopeId: ScopeId,
      doorInstance: string | undefined,
      edge: { after: ImportBatch['after']; next: ImportBatch['next'] } | null,
    ): Promise<ImportResult | SystemDoorMoved> {
      const source = batch.source;
      if (this.peerDoorMoved(source.vertical, doorInstance)) return SYSTEM_DOOR_MOVED;
      await this.ensureMigrations();
      return await this.queue.enqueue(async () => {
        const liveSince = this.liveHighWaterMark();
        const result: ImportResult = emptyImportResult({ after: edge?.after ?? null });
        // #1706's door, for a delivery (`operation: null`), inside the queued body: the producer
        // is a declared peer with its switch on, or nothing runs and the edge pauses.
        // D-89 (row 14 step 2): or its only handlers here are a use's, which run as this app.
        const admission = admitImport(
          this.switchSql(),
          this.peers,
          { vertical: source.vertical, scope: source.scopeId },
          this.offers,
          this.crossVertical.wants(source.vertical, batch),
          edge === null,
        );
        if ('paused' in admission) return { ...result, paused: { reason: admission.paused } };
        const peerSubject = admission.peer;
        const current =
          ((this.sql.exec(IMPORT_CURSOR_OF_SQL, source.scopeId).toArray()[0] as { cursor: string } | undefined)
            ?.cursor ?? null);
        if (edge === null) result.cursor = current as ImportResult['cursor'];
        else if (current !== edge.after) return { ...result, cursor: current as ImportResult['cursor'], stale: true };

        const at = new Date().toISOString();
        const journaled = (id: string, moduleId: string): boolean =>
          this.sql
            .exec('SELECT 1 FROM _substrat_deliveries WHERE event_id = ? AND consumer_module = ?', id, moduleId)
            .toArray().length > 0;
        const deadLetter = (id: string, moduleId: string, when: string, error: string): void => {
          this.sql.exec(
            `INSERT OR IGNORE INTO _substrat_deliveries
               (event_id, consumer_module, delivered_at, error, invocation_id)
             VALUES (?, ?, ?, ?, NULL)`,
            id,
            moduleId,
            when,
            error,
          );
        };

        // #1901: one line per (event, importing module), as for the scope's own consumers.
        // The handler runs as the producer's peer, so that is who the line says it ran as.
        const lines = asyncLinePass();
        const unitOf = (moduleId: string, eventId: string, eventType: string, principalKind: CheckSubject['kind'] = peerSubject?.kind ?? 'system') => ({
          kind: 'consumer' as const,
          tenantId,
          scopeId,
          invocationId: asyncInvocationId(null),
          operation: moduleId,
          eventType,
          eventId,
          attempt: 1,
          startedAt: Date.now(),
          principalKind,
          versionId: this.env.SUBSTRAT_VERSION_ID ?? null,
        });

        for (const w of batch.withheld) {
          this.sql.exec(IMPORT_RECORD_SQL, w.id, source.scopeId, source.vertical, w.type, w.schemaVersion,
            w.occurredAt, w.entity.entityType, w.entity.entityId, 0, w.reason, at);
          for (const { moduleId, handler } of this.crossVertical.withheldFor(source.vertical, w.type)) {
            const note = withheldNote(w.reason, source.vertical);
            const unit = unitOf(moduleId, w.id, w.type);
            // A use-only batch is admitted with no peer (D-89), and then no `from` import of the
            // source runs here, so neither does a withheld handler: it is the import's.
            if (!handler || !peerSubject) {
              deadLetter(w.id, moduleId, at, note);
              lines.write({ ...unit, outcome: 'dead-lettered' });
              continue;
            }
            // K-75 (#4511): the module hears of it, in one transaction with the dead letter.
            if (journaled(w.id, moduleId)) continue;
            try {
              await this.revision.transaction(async () => {
                const ctx = this.importContext(tenantId, scopeId, peerSubject, { causedBy: w.id, invocationId: unit.invocationId });
                const stamps = watchUpdatedStamps(doSpineSql(this.sql), this.updatedStampPlans);
                await handler(ctx, structuredClone({ ...w, source }));
                stamps?.assertHeld(ctx, `${moduleId} told ${w.type} was withheld`);
                deadLetter(w.id, moduleId, at, note);
              });
              lines.write({ ...unit, outcome: 'dead-lettered' });
            } catch (err) {
              deadLetter(w.id, moduleId, new Date().toISOString(), `${note} Its withheld handler failed: ${String(err)}`);
              lines.write({ ...unit, outcome: 'dead-lettered', error: err });
            }
          }
          result.withheld += 1;
        }

        // One handler, in its own transaction; a failure is its dead letter (v0), outside the
        // rolled-back transaction.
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
          try {
            await this.revision.transaction(async () => {
              // A `from` import runs as the producer's principal: real checks against the grants
              // this vertical's `peers` gave it; its emits carry `{ vertical, scope }` and what they
              // passed. A use's runs as this app, as an in-scope consumer does (D-89 Q3). What it
              // emits was emitted BECAUSE of the producer's event (#1237).
              const delivery = { causedBy: e.id, invocationId: unit.invocationId };
              const ctx = asPeer
                ? this.importContext(tenantId, scopeId, asPeer, delivery)
                : this.consumerContext(tenantId, scopeId, moduleId, delivery);
              const stamps = watchUpdatedStamps(doSpineSql(this.sql), this.updatedStampPlans);
              await handler(ctx, event);
              stamps?.assertHeld(ctx, `${moduleId} consuming ${e.type}`);
              this.sql.exec(
                `INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, invocation_id)
                 VALUES (?, ?, ?, NULL)`,
                e.id,
                journalKey,
                new Date().toISOString(),
              );
            });
            result.delivered += 1;
            lines.write({ ...unit, outcome: 'delivered' });
          } catch (err) {
            deadLetter(e.id, journalKey, new Date().toISOString(), String(err));
            result.deadLettered += 1;
            lines.write({ ...unit, outcome: 'dead-lettered', error: err });
          }
        };

        for (const e of batch.events) {
          this.sql.exec(IMPORT_RECORD_SQL, e.id, source.scopeId, source.vertical, e.type, e.schemaVersion,
            e.occurredAt, e.entity.entityType, e.entity.entityId, e.hops, null, at);
          let ran = false;
          for (const imp of peerSubject ? this.crossVertical.handlersFor(source.vertical, e.type) : []) {
            if (journaled(e.id, imp.moduleId)) continue;
            ran = true;
            if (imp.schemaVersion !== e.schemaVersion) {
              deadLetter(e.id, imp.moduleId, at, withheldNote('version', source.vertical));
              lines.write({ ...unitOf(imp.moduleId, e.id, e.type), outcome: 'dead-lettered' });
              result.deadLettered += 1;
              continue;
            }
            await runHandler(imp.moduleId, e, imp.handler, peerSubject);
          }
          // D-89: the member of a used contract the producer stamped this event as.
          for (const use of e.offered ? this.crossVertical.useHandlersFor(e.offered.contract, e.offered.event) : []) {
            if (journaled(e.id, use.journalKey)) continue;
            ran = true;
            await runHandler(use.moduleId, e, use.handler, null, use.journalKey);
          }
          if (!ran) result.duplicates += 1;
        }

        // A pushed event moves nothing (#3492).
        if (edge !== null) {
          this.sql.exec(IMPORT_CURSOR_ADVANCE_SQL, source.scopeId, source.vertical, edge.next, at);
          result.cursor = edge.next;
        }
        lines.end();
        await this.settleCommitted(tenantId, scopeId, liveSince, null);
        return result;
      });
    }

    /**
     * #1705: the context an import handler runs in: the peer door's subject, as the invoke path
     * passes it (#1706). `principal` is a placeholder that the subject never reads, and there is
     * no operation, so the emitted rows' `operation` is NULL, as it is for any consumer.
     */
    /** A module consumer's context: the system override, and the delivery it runs for (#2055). */
    private consumerContext(tenantId: TenantId, scopeId: ScopeId, moduleId: string, delivery: ConsumerDelivery): OperationContext {
      return this.operationContext(
        this.systemPrincipal,
        tenantId,
        scopeId,
        { system: moduleId },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        [],
        undefined,
        undefined,
        delivery,
      );
    }

    private importContext(
      tenantId: TenantId,
      scopeId: ScopeId,
      peerSubject: CheckSubject,
      delivery: ConsumerDelivery,
    ): OperationContext {
      return this.operationContext(
        principalId.parse(ulid()),
        tenantId,
        scopeId,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        [],
        undefined,
        peerSubject,
        delivery,
      );
    }

    async markEventsDrained(eventIds: readonly string[], at: string): Promise<number> {
      if (eventIds.length === 0) return 0;
      return await this.queue.enqueue(() => {
        // Counted BEFORE the stamps, not from the cursors after them. `rowsWritten`
        // is what workerd physically wrote, INDEX entries included, so stamping two
        // rows reports four once `_substrat_outbox_drained` exists — a receipt built
        // on it would claim twice the egress it performed, and would drift again
        // with any future index. The queue has this scope to itself, so a count
        // taken here is the count the loop below goes on to change.
        //
        // The ids travel as ONE JSON array (#1776): a DO binds at most 100 parameters, and a
        // drain batch is 200 by default, so one `?` per id failed every default drain. `IN` over
        // a subquery is a set test, as the list was, so a repeated id is still counted once.
        const drained = (
          this.sql
            .exec(
              `SELECT COUNT(*) AS c FROM _substrat_outbox
                WHERE drained_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
              JSON.stringify(eventIds),
            )
            .toArray()[0] as { c: number }
        ).c;
        for (const id of eventIds) {
          // Only an UNDRAINED row is stamped, so a replayed batch cannot move an
          // earlier drain's timestamp forward and misreport when it shipped.
          this.sql.exec(
            `UPDATE _substrat_outbox SET drained_at = ? WHERE id = ? AND drained_at IS NULL`,
            at,
            id,
          );
        }
        return drained;
      });
    }

    /**
     * The retention prune (#1334): the kernel's `pruneDrainedOutbox`, on the queue and in one
     * transaction, so the rows, their deliveries and the pruned-through floor go together.
     * #3540: a plain prune forgets the alarm prune's state, so a pass that no longer compares
     * (`pruneDrainedEventsCompared`) leaves no alarm prune behind it.
     */
    async pruneDrainedEvents(
      drainedBefore: string,
      limit: number,
      executors: readonly OutboxSubscriber[],
      due = true,
    ): Promise<number> {
      const handedOffThrough = await this.pruneHandedOffThrough();
      const pruned = await this.queue.enqueue(() =>
        this.revision.transactionSync(() =>
          pruneDrainedOutbox(this.switchSql(), {
            drainedBefore,
            limit,
            due,
            ...(handedOffThrough === undefined ? {} : { handedOffThrough }),
            // Executors run on the coordinator, which names them; the consumers are this DO's own.
            subscribers: [...outboxSubscribersOf(this.modulesRun(), []), ...executors],
            exportTypes: this.crossVertical.exportTypes(),
          }),
        ),
      );
      if ((await this.ctx.storage.get<OutboxPruneAlarmState>(OUTBOX_PRUNE_ALARM_KEY)) !== undefined) {
        await this.ctx.storage.delete(OUTBOX_PRUNE_ALARM_KEY);
      }
      return pruned;
    }

    /**
     * K-74: with a broker bound, only what it has acknowledged may go: the scope's own marks,
     * which are only ever at or below what the broker holds, so the prune keeps more, never less.
     * A5: only while this scope hands off at all; off, the broker holds nothing it still owes.
     */
    private async pruneHandedOffThrough(): Promise<string | null | undefined> {
      return this.platformSwitches().broker && (await this.handoffOptions()) !== null
        ? ((await this.ctx.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY))?.marks?.event ?? null)
        : undefined;
    }

    /**
     * #3540: the subscribers this scope's alarm would prune with, named without a pass: its modules'
     * consumers and the executors its own vertical's host registers (`dueRunHost`), and their digest.
     * Unavailable where the bundle gives the scope no host, in a facet (whose env builds none), or where
     * naming them fails: the alarm then judges nothing, so it could prune nothing.
     */
    private async alarmPruneSubscribers(): Promise<{ subscribers: OutboxSubscriber[]; digest: string } | { unavailable: string }> {
      if (runtime === 'facet') return { unavailable: "a facet's env builds no host, so its executors are not known here" };
      const host = this.dueRunHost();
      if (!host) return { unavailable: 'this bundle registers no scope host that names its executors' };
      if (typeof host.outboxExecutorSubscribers !== 'function') return { unavailable: "this bundle's scope host does not name its executors" };
      try {
        const subscribers = [...outboxSubscribersOf(this.modulesRun(), []), ...host.outboxExecutorSubscribers()];
        return { subscribers, digest: await outboxSubscriberDigest(subscribers) };
      } catch (err) {
        return { unavailable: `naming the executors failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) };
      }
    }

    /**
     * #3540: arm the alarm prune's next run, in the scope's one alarm slot: only when nothing else is due
     * within a day (`outboxPruneWakeWanted`), and through `armAlarmBy`, which never moves the alarm later.
     */
    private async armOutboxPrune(at: number): Promise<void> {
      if (runtime === 'facet') return;
      if (!outboxPruneWakeWanted(await this.ctx.storage.getAlarm(), Date.now())) return;
      await this.armAlarmBy(at);
    }

    /**
     * #3540: the pass's prune, as `pruneDrainedEvents`, with this scope's alarm prune set beside it. A
     * compare visit arms the alarm prune where nothing has, and in the same transaction, over the same rows,
     * judges what the alarm's own inputs (its retention cutoff, its hour, its subscribers) would take next to
     * what the pass's call takes. Only the pass's call deletes: the alarm's judgement writes nothing.
     */
    async pruneDrainedEventsCompared(
      drainedBefore: string,
      limit: number,
      executors: readonly OutboxSubscriber[],
      due = true,
    ): Promise<{ pruned: number; alarm: OutboxPruneAlarmAnswer }> {
      const scope = scopeIdOf.safeParse(this.ctx.id.name);
      const handedOffThrough = await this.pruneHandedOffThrough();
      const passSubscribers = [...outboxSubscribersOf(this.modulesRun(), []), ...executors];
      const alarmIn = await this.alarmPruneSubscribers();
      const now = Date.now();
      let state = await this.ctx.storage.get<OutboxPruneAlarmState>(OUTBOX_PRUNE_ALARM_KEY);
      const passDigest = await outboxSubscriberDigest(passSubscribers);
      const answer: OutboxPruneAlarmAnswer = { state: outboxPruneAlarmStateOf(state, now) };
      // Unknown is never agreement: a visit that cannot name the executors, and a last run that could not.
      if ('unavailable' in alarmIn) answer.unavailable = alarmIn.unavailable;
      else if (state?.unavailable !== undefined) answer.unavailable = `its last run: ${state.unavailable}`.slice(0, 300);
      if (!('unavailable' in alarmIn)) {
        if (state?.last && state.last.digest !== alarmIn.digest) answer.digestChanged = true;
        // On every compare visit, inside the prune hour or not: the pass's subscribers against the alarm's.
        if (passDigest !== alarmIn.digest) answer.subscribersDiffer = true;
      }
      if (!state && scope.success && !('unavailable' in alarmIn)) {
        // The first compare visit arms it: an idle scope that never hands anything off is armed here too.
        // The latest prune hour started at or before now, so the next starts a day after it.
        state = { armedFor: outboxPruneHourStart(scope.data, now) + 86_400_000 };
        await this.ctx.storage.put(OUTBOX_PRUNE_ALARM_KEY, state);
        await this.armOutboxPrune(state.armedFor);
      } else if (state) {
        // A wake lost since is armed again; one still set, or another within the day, writes nothing.
        await this.armOutboxPrune(state.armedFor);
      }
      const alarmBefore = now - OUTBOX_RETENTION_DAYS * 86_400_000;
      const alarmDue = scope.success && now - outboxPruneHourStart(scope.data, now) < 3_600_000;
      const exportTypes = this.crossVertical.exportTypes();
      const broker = handedOffThrough === undefined ? {} : { handedOffThrough };
      const done = await this.queue.enqueue(() =>
        this.revision.transactionSync(() => {
          const sql = this.switchSql();
          const passInput = { drainedBefore, limit, due, ...broker, subscribers: passSubscribers, exportTypes };
          let compare: OutboxPruneAlarmAnswer['compare'];
          if (!('unavailable' in alarmIn) && (due || alarmDue || outboxPruneLapOpen(sql))) {
            const passIds = prunableOutbox(sql, passInput);
            const alarmIds = prunableOutbox(sql, {
              drainedBefore: new Date(alarmBefore).toISOString(),
              limit,
              due: alarmDue,
              ...broker,
              subscribers: alarmIn.subscribers,
              exportTypes,
            });
            const inAlarm = new Set(alarmIds);
            const inPass = new Set(passIds);
            compare = {
              pass: outboxPruneSummaryOf(passIds, passDigest),
              alarm: outboxPruneSummaryOf(alarmIds, alarmIn.digest),
              onlyPass: passIds.filter((id) => !inAlarm.has(id)).length,
              onlyAlarm: alarmIds.filter((id) => !inPass.has(id)).length,
              cutoffMs: alarmBefore - Date.parse(drainedBefore),
              ...(due !== alarmDue ? { dueDiffers: true } : {}),
            };
          }
          return { pruned: pruneDrainedOutbox(sql, passInput), compare };
        }),
      );
      if (done.compare) answer.compare = done.compare;
      return { pruned: done.pruned, alarm: answer };
    }

    /**
     * #3540: the alarm prune's half of `alarm()`, armed by a compare visit. Once its hour has come it
     * judges, with the kernel's condition and its own inputs, what it would prune, and keeps that for the
     * next compare visit: it deletes nothing. Then it arms its next hour, a day on.
     */
    private async runOutboxPruneAlarm(): Promise<void> {
      try {
        const state = await this.ctx.storage.get<OutboxPruneAlarmState>(OUTBOX_PRUNE_ALARM_KEY);
        const scope = scopeIdOf.safeParse(this.ctx.id.name);
        if (!state || !scope.success) return;
        const now = Date.now();
        if (now < state.armedFor) {
          await this.armOutboxPrune(state.armedFor);
          return;
        }
        await this.ensureMigrations();
        const alarmIn = await this.alarmPruneSubscribers();
        const handedOffThrough = await this.pruneHandedOffThrough();
        const next: OutboxPruneAlarmState = { armedFor: outboxPruneHourStart(scope.data, now) + 86_400_000, ranAt: now };
        if ('unavailable' in alarmIn) next.unavailable = alarmIn.unavailable;
        else {
          const ids = await this.queue.enqueue(() =>
            prunableOutbox(this.switchSql(), {
              drainedBefore: new Date(now - OUTBOX_RETENTION_DAYS * 86_400_000).toISOString(),
              limit: OUTBOX_PRUNE_BATCH,
              due: true,
              ...(handedOffThrough === undefined ? {} : { handedOffThrough }),
              subscribers: alarmIn.subscribers,
              exportTypes: this.crossVertical.exportTypes(),
            }),
          );
          next.last = outboxPruneSummaryOf(ids, alarmIn.digest);
        }
        await this.ctx.storage.put(OUTBOX_PRUNE_ALARM_KEY, next);
        await this.armOutboxPrune(next.armedFor);
      } catch (err) {
        // Never thrown into the shared alarm: the next compare visit sees it overdue.
        console.error('substrat: the alarm prune could not judge', err);
      }
    }

    /**
     * Reopen rows stamped strictly before `drainedBefore`, so the drain ships them again
     * (#1334). The kernel contract says why the instant is required; this is the mechanism.
     *
     * Counted BEFORE the update, on `markEventsDrained`'s reasoning: `rowsWritten` includes
     * index entries, and `_substrat_outbox_drained` leads with `drained_at`, so clearing N
     * rows reports more than N writes. The queue has this scope to itself, so the count
     * taken here is the count the update goes on to change.
     *
     * BOUNDED at `REDRAIN_BATCH`, and the caller loops until this returns 0. The outbox is
     * never pruned, so "every stamped row before an instant" grows with the scope's whole
     * lifetime — and this runs inside ONE Durable Object request, against a fixed budget.
     * Unbounded, a big enough scope would exceed it, and exceed it again on every retry, so
     * the one scope that most needs reopening could never make progress. Oldest first, so a
     * partial run leaves a prefix of the window rather than holes scattered through it.
     */
    async redrainEvents(drainedBefore: string): Promise<number> {
      return await this.queue.enqueue(() => {
        // The batch is chosen by ONE subquery, written once, that both statements read. It
        // used to be chosen as a list of ids bound back one `?` each, which a DO refuses past
        // 100 parameters (#1776) while the batch is 5000. The two statements run in the same
        // synchronous turn, so nothing writes between them, and `ORDER BY id` over the primary
        // key makes the LIMIT pick the same rows twice: the count is the rows the update clears.
        const batch = `SELECT id FROM _substrat_outbox
                        WHERE drained_at IS NOT NULL AND drained_at < ?
                        ORDER BY id LIMIT ?`;
        const reopened = (
          this.sql.exec(`SELECT COUNT(*) AS c FROM (${batch})`, drainedBefore, REDRAIN_BATCH).toArray()[0] as {
            c: number;
          }
        ).c;
        if (reopened === 0) return 0;
        this.sql.exec(
          `UPDATE _substrat_outbox SET drained_at = NULL WHERE id IN (${batch})`,
          drainedBefore,
          REDRAIN_BATCH,
        );
        return reopened;
      });
    }

    /**
     * How many rows `redrainEvents` WOULD reopen for the same instant (#1545), reopening
     * none of them. A separate verb rather than a flag on the one above, deliberately: the
     * two answers are indistinguishable once they are numbers, so the caller that asks for
     * a count must not be able to reach the reopen by losing an argument on the way.
     *
     * UNBOUNDED where the reopen is batched. The batch exists because an UPDATE over the
     * whole window rewrites every row and its index entries inside ONE Durable Object
     * request, against a fixed budget. An aggregate materialises no rows, so that budget is
     * not the binding constraint — and a partial count would be worse than useless: the
     * number is the whole point, and "5000, or possibly more" answers nothing.
     */
    async redrainCount(drainedBefore: string): Promise<number> {
      return (
        this.sql
          .exec(
            `SELECT COUNT(*) AS c FROM _substrat_outbox
              WHERE drained_at IS NOT NULL AND drained_at < ?`,
            drainedBefore,
          )
          .toArray()[0] as { c: number }
      ).c;
    }

    /**
     * Facet this scope's own outbox (#1239) — `facetEvents`, which is the
     * sanctioned read: an erased payload yields the same NULL a missing field
     * does, and only the helper keeps them apart.
     */
    facetEvents(input: EventFacetInput): EventFacetResult {
      return facetEvents({ sql: doScopedSql(this.sql) }, input);
    }

    /**
     * One record's event history (#1235) — `readHistory` over this scope's own
     * outbox, which is the sanctioned read and the only one that decodes the
     * envelope's nullable facts correctly (an erased payload, an unrecorded
     * authorization chain, nobody impersonating). A hand-rolled SELECT here would
     * read each of those as missing data, which is the whole reason the helper
     * exists.
     */
    entityHistory(input: {
      entityType: string;
      entityId: string;
      limit?: number;
      cursor?: string;
    }): Page<HistoryEntry> {
      return readHistory(
        { sql: doScopedSql(this.sql) },
        { entityType: input.entityType, entityId: input.entityId },
        { limit: input.limit, cursor: input.cursor },
      );
    }

    /**
     * #1237: walk one event's causal chain backwards, inside the DO where the outbox
     * lives. The kernel helper owns every judgement — most of all that a null cause
     * WITH an operation is the beginning of the chain while a null cause without one
     * is the trail running out.
     */
    eventCause(input: { eventId: EventId; maxDepth?: number }): CauseChain {
      return walkEventCause({ sql: doScopedSql(this.sql) }, input.eventId, input.maxDepth);
    }

    /** #1237 forward: what one event set off, inside the DO where the outbox lives. */
    eventEffects(input: { eventId: EventId; maxNodes?: number }): EffectsTree {
      return walkEventEffects({ sql: doScopedSql(this.sql) }, input.eventId, input.maxNodes);
    }

    /** #1237: everything one call emitted, inside the DO where the outbox lives. */
    invocationEvents(input: { invocationId: string; limit?: number }): InvocationEvents {
      return readInvocation({ sql: doScopedSql(this.sql) }, input.invocationId, input.limit);
    }

    /** #1525: every delivery in this scope that gave up, inside the DO where both tables live. */
    deadLetters(input: { limit?: number; cursor?: string }): Page<DeadLetter> {
      return readDeadLetters({ sql: doScopedSql(this.sql) }, { limit: input.limit, cursor: input.cursor });
    }

    /** #1744: one entity's lifecycle replayed over this scope's outbox, where it lives. */
    lifecycleFlow(input: LifecycleFlowInput): LifecycleFlowResult {
      return readLifecycleFlow({ sql: doScopedSql(this.sql) }, input);
    }

    /** #1750: business volumes per bucket, counted over this scope's outbox. */
    operationSeries(input: OperationSeriesInput): OperationSeriesResult {
      return readOperationSeries({ sql: doScopedSql(this.sql) }, input);
    }

    migrationBookmarks(limit = 20): { bookmark: string; takenAt: string; pending: string[] }[] {
      return this.sql
        .exec(
          `SELECT bookmark, taken_at, pending FROM _substrat_migration_bookmarks
            ORDER BY taken_at DESC LIMIT ?`,
          limit,
        )
        .toArray()
        .map((r) => ({
          bookmark: r.bookmark as string,
          takenAt: r.taken_at as string,
          pending: JSON.parse((r.pending as string) ?? '[]') as string[],
        }));
    }

    /**
     * Rewind this scope's ENTIRE storage — schema and data — to a bookmark (#286's
     * backout). The honest caveat travels in the refusals: PITR restores everything,
     * so every write since the bookmark is discarded. Without `force` the bookmark
     * must be one this scope recorded before a migration and younger than 24h — the
     * first-hours backout window where "nothing happened since" is plausible; later
     * regret belongs to #278's considered restore path. `force` admits any bookmark
     * Cloudflare still holds (30 days), for a staff `getBookmarkForTime` flow.
     *
     * The restore completes on restart: the DO aborts shortly after answering, and
     * the next request finds the storage as it was at the bookmark.
     */
    async rewindToBookmark(
      bookmark: string,
      opts?: { force?: boolean },
    ): Promise<{ rewindingTo: string; instance: string }> {
      const storage = this.ctx.storage as unknown as {
        onNextSessionRestoreBookmark?: (b: string) => Promise<string>;
      };
      if (typeof storage.onNextSessionRestoreBookmark !== 'function') {
        throw new Error(`${REWIND_REFUSED}point-in-time rewind is not available on this host (PITR is production-plane only)`);
      }
      const row = this.sql
        .exec('SELECT taken_at FROM _substrat_migration_bookmarks WHERE bookmark = ?', bookmark)
        .toArray()[0] as { taken_at: string } | undefined;
      if (!opts?.force) {
        if (!row) {
          throw new Error(
            `${REWIND_REFUSED}unknown bookmark — not one this scope recorded before a migration ` +
              '(force admits any bookmark Cloudflare holds)',
          );
        }
        const ageMs = Date.now() - Date.parse(row.taken_at);
        if (ageMs > 24 * 60 * 60 * 1000) {
          throw new Error(
            `${REWIND_REFUSED}bookmark is ${Math.round(ageMs / 3_600_000)}h old — rewinding discards EVERY write since; ` +
              `use the backup restore path (#278), or force if the loss is intended`,
          );
        }
      }
      // #1819: arming from BEFORE the call, so a probe that lands while it is in flight answers
      // armed. Left set if the call throws: that is not a refusal, and it may have armed.
      this.rewindArming = true;
      // #4361 row 6: a rewind turns the revision back, so every signal socket closes first (RFC §4).
      this.closeReadsSockets(READ_SIGNAL_CLOSE.again, 'the scope is being rewound; open another');
      const confirmed = await storage.onNextSessionRestoreBookmark(bookmark);
      // #1819: from here, everything this instance writes is discarded at the restart.
      this.rewindArmed = true;
      // Answer first, then restart to complete the restore — an immediate abort
      // would take the RPC response down with it.
      setTimeout(() => this.ctx.abort(), 100);
      // #1819: which instance is doomed, so the host can tell a switch move made here from one
      // made on the restored storage after the restart.
      return { rewindingTo: confirmed ?? bookmark, instance: this.instanceId };
    }

    /**
     * The scope's live `connection:<id>` grant tuples (#726 gap 1) — the read half of
     * the delivery `applyProjection` and `writeTuple` make.
     *
     * Read from the same rows the checker walks, so the answer is what would actually be
     * enforced HERE rather than what the directory believes was delivered. Tombstoned
     * (K-21) and expired tuples are excluded: neither is enforced, and reporting either
     * would make this read worse than none.
     */
    async listConnectionGrants(now: string): Promise<ConnectionGrantTupleRow[]> {
      return this.queue.enqueue(() => {
        // BOTH stores, because a scope check consults both: rule 2 inheritance makes a
        // tenant-level grant enforceable here exactly as a scope-level one is, and the
        // projected `_substrat_tenant_tuples` is where this DO holds them. A read-back
        // that disagreed with enforcement would be worse than none. GLOB, not LIKE (#1869):
        // case-sensitive, as the checker's match is.
        const rows = [
          ...(this.sql
            .exec(
              `SELECT subject, relation, object, expires_at FROM _substrat_tuples
               WHERE subject GLOB 'connection:*' AND relation GLOB 'granted:*'
                 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
              now,
            )
            .toArray() as unknown as ConnectionGrantTupleRow[]),
          ...(this.sql
            .exec(
              `SELECT subject, relation, object, expires_at FROM _substrat_tenant_tuples
               WHERE subject GLOB 'connection:*' AND relation GLOB 'granted:*'
                 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
              now,
            )
            .toArray() as unknown as ConnectionGrantTupleRow[]),
        ];
        return rows.sort(
          (a, b) => a.subject.localeCompare(b.subject) || a.relation.localeCompare(b.relation),
        );
      });
    }

    /**
     * Admin scope-tuple write (role assignment / grant scoped to this scope) — the
     * EXPLICIT grant. `INSERT OR REPLACE`, so it clears a tombstone: a re-grant grants.
     * Provisioning does not come through here; it seats with `seatTuple` (#1659).
     */
    async writeTuple(
      subject: string,
      relation: string,
      object: string,
      expiresAt: string | null,
      /** K-82: who wrote it, for the record a scope role leaves at a scope whose roles are its own. */
      writer?: TupleRoleWriter,
    ): Promise<DoReply<null>> {
      return replyOf(() => this.queue.enqueue(() => this.inRoleUnit(() => {
        writeExplicitTupleIn(this.switchSql(), subject, relation, object, { kind: 'replace', expiresAt });
        const role = scopeRoleTupleOf(subject, relation, object);
        if (role) {
          this.recordMembershipHere(writer?.tenantId ?? null, role.scopeId, {
            ...(writer ?? unattributedWriter('writeTuple')),
            principal: role.principal,
            granted: [role.roleKey],
            revoked: [],
            take: false,
          });
        }
        return null;
      })));
    }

    /**
     * K-82: `writeTuple` of one person's scope role, made only when their latest membership record
     * here is not a take (`scopeMembershipTakenIn`), judged in the same unit as the write. Answers
     * that record's id, having written nothing, when it is (`HostAdmin.seatScopeRoleUnlessRemoved`).
     */
    async writeRoleTupleUnlessRemoved(
      subject: string, relation: string, object: string, writer: TupleRoleWriter,
    ): Promise<DoReply<string | null>> {
      return replyOf(() => this.queue.enqueue(() => this.inRoleUnit(() => {
        const role = scopeRoleTupleOf(subject, relation, object);
        if (!role) throw substratError('validation_failed', 'writeRoleTupleUnlessRemoved writes one person\'s role at this scope');
        const taken = scopeMembershipTakenIn(this.switchSql(), principalId.parse(role.principal));
        if (taken) return taken;
        writeExplicitTupleIn(this.switchSql(), subject, relation, object, { kind: 'replace', expiresAt: null });
        this.recordMembershipHere(writer.tenantId ?? null, role.scopeId, {
          ...writer,
          principal: role.principal,
          granted: [role.roleKey],
          revoked: [],
          take: false,
        });
        return null;
      })));
    }

    /** An older ScopeDO refuses this new RPC before the audited coordinator changes a tuple. */
    async writeTupleAndAuditIntent(
      subject: string, relation: string, object: string, expiresAt: string | null, writer?: TupleRoleWriter,
    ): Promise<DoReply<null>> {
      return this.writeTuple(subject, relation, object, expiresAt, writer);
    }

    /**
     * Provisioning's scope-tuple write (#1659): create the row if it is missing, follow the
     * platform's expiry if it is live, and leave it alone if it was revoked — so a re-run
     * provision cannot undo an operator's revoke — and seat nothing at all for a module
     * whose schedule kill switch is off (#1666). `seatScopeTuple` is the statement, shared
     * with `applyProjection`'s `scopeTuples` and with the pure adapter.
     */
    async seatTuple(
      subject: string,
      relation: string,
      object: string,
      expiresAt: string | null,
    ): Promise<void> {
      await this.queue.enqueue(() => {
        const seat = seatScopeTuple(subject, relation, object, expiresAt);
        this.sql.exec(seat.sql, ...seat.params);
      });
    }

    /**
     * Provisioning's seat of many tuples as ONE unit, then the directory's recorded-off
     * modules switched off in it (#1742) — the CP-full mirror of what `applyProjection` does
     * for a CP-less provision. One tuple per `seatTuple` call left a window between the seat
     * and the re-assert in which a sweep could run the grants just seated.
     */
    async seatTuples(
      tuples: { subject: string; relation: string; object: string; expires_at: string | null }[],
      switchOff?: RecordedOffCarry & { scopeId: string; at: string },
    ): Promise<SwitchedOff[]> {
      return this.queue.enqueue(() => this.revision.transactionSync(() => this.seatIn(tuples, switchOff)));
    }

    /**
     * #2035: the ownerless reconcile's seat — `seatTuples`' unit, with the tenant recorded LAST in
     * it. The receipt opens every door, so it lands with the seat and the recorded-off positions or
     * not at all. `seatsTenant`'s rule is judged again before the unit's first write (the seat's
     * own tuples would read as state), against what holds now: a scope reaped or recorded for
     * another tenant since the host asked is refused untouched, as data, so the host answers K-3's
     * uniform refusal and no other tenant is named.
     */
    async seatTuplesFor(
      tenantId: TenantId,
      tuples: { subject: string; relation: string; object: string; expires_at: string | null }[],
      switchOff?: RecordedOffCarry & { scopeId: string; at: string },
      /**
       * #3721: the tenant's entitlements as the platform gathered them for this reconcile. Written
       * in the same unit, full replace, and ONLY where the scope already enforces entitlements
       * (`entitlements_enforced`): there a grant made after provision otherwise never arrives,
       * because the coordinator's fan-out is off and this is the only reconcile an ownerless
       * vertical gets. A scope still trusting upstream is left as it is, so this seat never
       * switches enforcement on. Absent ⇒ untouched, as before.
       */
      entitlements?: ProjectedEntitlementRow[],
      /** D-83: a named environment's own sealing keys, full replace in the same unit. Absent ⇒ untouched. */
      connectionKeys?: ProjectedConnectionKeyRow[],
      /** D-83: a named environment's peer cap, stored in the same unit, replacing the one before. Absent ⇒ untouched. */
      peerCap?: PeerSeatCap,
    ): Promise<{ switchedOff: SwitchedOff[] } | { refused: 'tenant' }> {
      const seated = await this.seatInUnit(tenantId, tuples, switchOff, entitlements, connectionKeys, peerCap);
      if (!('refused' in seated)) await this.armDueAtProjection(tenantId);
      return seated;
    }

    /** `seatTuplesFor`'s unit. */
    private seatInUnit(...[tenantId, tuples, switchOff, entitlements, connectionKeys, peerCap]: Parameters<ScopeDO['seatTuplesFor']>): Promise<{ switchedOff: SwitchedOff[] } | { refused: 'tenant' }> {
      return this.queue.enqueue(async () => {
        // Read before the unit, as `projectInUnit` reads it.
        const reaped = await this.isReaped();
        return this.revision.transactionSync(() => {
          if (reaped || !this.seatsTenant(tenantId)) return { refused: 'tenant' as const };
          // D-83: the cap goes in before the seat, in the same unit, so no check between them meets the old one.
          if (peerCap !== undefined) {
            this.sql.exec(`INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES (?, ?)`, ENVIRONMENT_PEER_CAP_META_KEY, JSON.stringify(peerCap));
          }
          const switchedOff = this.seatIn(tuples, switchOff);
          if (entitlements !== undefined && this.entitlementsEnforced()) this.replaceEntitlementsIn(tenantId, entitlements);
          if (connectionKeys !== undefined) this.replaceConnectionKeysIn(tenantId, connectionKeys);
          this.sql.exec(`INSERT OR IGNORE INTO _substrat_meta (key, value) VALUES (?, ?)`, PROVISIONED_FOR_KEY, tenantId);
          return { switchedOff };
        });
      });
    }

    /**
     * App contracts step 5b: converge this scope's bound markers on the directory's contract
     * bindings to it, and seat each bound contract's offered keys for the caller's app
     * (`applyContractBindings`). Its own unit, after the provision or seat that carried the list.
     * A scope that does not serve `tenantId` is refused, as `seatTuplesFor` refuses it.
     */
    async applyContractBindingsFor(
      tenantId: TenantId,
      scopeId: string,
      bindings: readonly ContractBindingTo[],
    ): Promise<ContractBindingsApplied | { refused: 'tenant' }> {
      return this.queue.enqueue(async () => {
        const reaped = await this.isReaped();
        return this.revision.transactionSync(() => {
          if (reaped || !this.seatsTenant(tenantId)) return { refused: 'tenant' as const };
          return applyContractBindings(this.switchSql(), {
            scopeId,
            bindings,
            peers: this.peers,
            offers: this.offers,
            at: new Date().toISOString(),
          });
        });
      });
    }

    /**
     * The scope's connection sealing keys (#687), fully replaced, in the caller's unit: a revoked
     * connection's key stops being projected and `sealToConnection` starts refusing, the same
     * fail-closed direction an unlinked identity takes.
     */
    private replaceConnectionKeysIn(tenantId: string, connectionKeys: readonly ProjectedConnectionKeyRow[]): void {
      convergeTenantRows(this.sql, PROJECTED_CONNECTION_KEYS, tenantId, connectionKeys);
    }

    /** The tenant's projected entitlements, fully replaced, in the caller's unit (only the difference is written). */
    private replaceEntitlementsIn(tenantId: string, entitlements: readonly ProjectedEntitlementRow[]): void {
      convergeTenantRows(this.sql, PROJECTED_ENTITLEMENTS, tenantId, entitlements);
    }

    /** The seat and the recorded-off positions, in the caller's unit. */
    private seatIn(
      tuples: { subject: string; relation: string; object: string; expires_at: string | null }[],
      switchOff?: RecordedOffCarry & { scopeId: string; at: string },
    ): SwitchedOff[] {
      for (const t of tuples) {
        const seat = seatScopeTuple(t.subject, t.relation, t.object, t.expires_at);
        this.sql.exec(seat.sql, ...seat.params);
      }
      return switchOff ? switchRecordedOff(this.switchSql(), switchOff) : [];
    }

    /** A declared entity-grant shape's grant to one person on one entity (#2071), as ONE unit. */
    async grantEntityShape(principal: PrincipalId, entity: EntityRef, permissions: readonly string[]): Promise<void> {
      await this.queue.enqueue(() =>
        this.revision.transactionSync(() => grantEntityShapeIn(this.switchSql(), principal, entity, permissions)),
      );
    }

    async grantEntityShapeAndAuditIntent(principal: PrincipalId, entity: EntityRef, permissions: readonly string[]): Promise<void> {
      return this.grantEntityShape(principal, entity, permissions);
    }

    /** The same grant to someone who never had it on this entity (`grantEntityShapeOnceIn`): whether it granted. */
    async grantEntityShapeOnce(principal: PrincipalId, entity: EntityRef, permissions: readonly string[]): Promise<boolean> {
      return this.queue.enqueue(() =>
        this.revision.transactionSync(() => grantEntityShapeOnceIn(this.switchSql(), principal, entity, permissions)),
      );
    }

    /** The same grant on a record nobody holds it on yet (`grantEntityShapeUnheldIn`, #3378): whether it granted. */
    async grantEntityShapeUnheld(principal: PrincipalId, entity: EntityRef, permissions: readonly string[]): Promise<boolean> {
      return this.queue.enqueue(() =>
        this.revision.transactionSync(() => grantEntityShapeUnheldIn(this.switchSql(), principal, entity, permissions)),
      );
    }

    /**
     * One bounded pass of a declared shape's reconcile (#2071), with its events, in ONE
     * transaction: how many it topped up, how many it took retired keys from (#2082), and where
     * the next pass resumes (#2083), `null` once the scope is done.
     *
     * A host from before #2083 passes no `after` at all (a new one passes `null` to start) and
     * loops until `done`, starting each call over. A bounded pass started over never gets past a
     * window of finished markers, so that host would call forever; for it, this call runs the
     * whole reconcile here instead, a transaction per pass, and answers `done: true`. Drop the
     * branch and `done` once no host that predates the cursor can address a ScopeDO built from this.
     */
    async topUpEntityGrantShapes(
      tenantId: string,
      scopeId: string,
      shapes: readonly EntityGrantShape[],
      limit: number,
      after?: ShapeCursor | null,
    ): Promise<{ toppedUp: number; retired: number; retirementsLeftOpen: number; next: ShapeCursor | null; done: boolean; boundEver?: string[] }> {
      const pass = (from: ShapeCursor | null) =>
        this.queue.enqueue(() =>
          this.revision.transactionSync(() =>
            topUpEntityGrantShapes(this.switchSql(), {
              tenantId,
              scopeId,
              shapes,
              now: new Date().toISOString(),
              limit,
              after: from,
              mintEventId: (ms) => this.mintEventId(ms),
              version: this.env.SUBSTRAT_VERSION_ID ?? null,
            }),
          ),
        );
      if (after !== undefined) {
        const one = await pass(after);
        return { ...one, done: one.next === null };
      }
      let [toppedUp, retired, retirementsLeftOpen, from] = [0, 0, 0, null as ShapeCursor | null];
      let boundEver: string[] | undefined;
      do {
        const one = await pass(from);
        toppedUp += one.toppedUp;
        retired += one.retired;
        retirementsLeftOpen += one.retirementsLeftOpen;
        from = one.next;
        boundEver = one.boundEver;
      } while (from);
      return { toppedUp, retired, retirementsLeftOpen, next: null, done: true, ...(boundEver ? { boundEver } : {}) };
    }

    /**
     * The dispatch capability's admission (#726 remedy B): this delivery may read the
     * attachments of the entity its own spine row names, and no others.
     *
     * Refuses an unknown event id rather than falling through to a permission check —
     * "we could not resolve the delivery" must never widen into "so check the grant
     * instead", which is how a narrowing becomes a no-op.
     */
    private admitByDelivery(eventId: string, record: AttachmentRecord): void {
      const row = this.sql
        .exec(
          'SELECT entity_type, entity_id FROM _substrat_outbox WHERE id = ?',
          eventId,
        )
        .toArray()[0] as { entity_type: string; entity_id: string } | undefined;
      if (!row) {
        throw new PermissionDenied(
          `attachment ${record.id}: delivery ${eventId} is not an event of this scope, so ` +
            `it carries no authority to read anything here`,
        );
      }
      if (row.entity_type !== record.entity.entityType || row.entity_id !== record.entity.entityId) {
        throw new PermissionDenied(
          `attachment ${record.id} belongs to ${record.entity.entityType}/${record.entity.entityId}, ` +
            `and this delivery is for ${row.entity_type}/${row.entity_id} — a connector may read ` +
            `the attachments of the entity its event names, and no others`,
        );
      }
    }

    /** Does `subject` hold a role this scope can expand (#1665)? The #1659 lockout predicate
     *  narrowed to one holder: a live role tuple, scope or tenant level, for a current role. */
    async hasEffectiveRoleGrantFor(tenantId: string, subject: string): Promise<boolean> {
      const q = effectiveRoleGrantQuery(tenantId, new Date().toISOString(), subject);
      const row = this.sql.exec(q.sql, ...q.params).toArray()[0] as { effective: number } | undefined;
      return row?.effective === 1;
    }

    /**
     * #4857: a connection's key in this scope, held on ONE target — `scope:<id>` or one entity of it.
     * In one unit: the key comes off every other target it holds here, then the explicit grant is
     * written (`INSERT OR REPLACE`, so a re-grant clears a tombstone). A re-grant on another entity
     * therefore moves the key, and never leaves it on two.
     */
    async writeConnectionKey(subject: string, relation: string, object: string, expiresAt: string | null): Promise<DoReply<null>> {
      if (!subject.startsWith('connection:') || !relation.startsWith('granted:')) {
        return replyOf(() => {
          throw substratError('validation_failed', 'writeConnectionKey writes one connection\'s granted key');
        });
      }
      return replyOf(() => this.queue.enqueue(() => this.inRoleUnit(() => {
        this.sql.exec(
          `UPDATE _substrat_tuples SET revoked_at = ?
           WHERE subject = ? AND relation = ? AND object <> ? AND revoked_at IS NULL`,
          new Date().toISOString(),
          subject,
          relation,
          object,
        );
        writeExplicitTupleIn(this.switchSql(), subject, relation, object, { kind: 'replace', expiresAt });
        return null;
      })));
    }

    /**
     * #4857: converge the connection keys this scope holds on ONE entity on the list the platform
     * delivered (`connectionEntityGrants`, gathered from the directory's records). In one unit: a live
     * connection key on an entity the list does not name is tombstoned — a record a restore by older
     * code dropped, or a revoke it never saw — and each listed key is written explicitly, as
     * `writeConnectionKey` does, so one a reconcile raced is back at the next. Keys at the scope or the
     * tenant are not touched: those are `connectionGrants`', and the seat is additive for them.
     * Answers how many keys came off.
     */
    async convergeConnectionEntityKeys(
      keys: readonly { subject: string; relation: string; object: string; expiresAt: string | null }[],
    ): Promise<number> {
      for (const k of keys) {
        if (!k.subject.startsWith('connection:') || !k.relation.startsWith('granted:') || /^(scope|tenant):/.test(k.object)) {
          throw substratError('validation_failed', 'convergeConnectionEntityKeys takes connection keys held on one entity');
        }
      }
      const listed = new Set(keys.map((k) => `${k.subject}\n${k.relation}\n${k.object}`));
      return this.queue.enqueue(() => this.inRoleUnit(() => {
        const at = new Date().toISOString();
        const live = this.sql.exec(
          `SELECT subject, relation, object FROM _substrat_tuples
           WHERE subject LIKE 'connection:%' AND relation LIKE 'granted:%'
             AND object NOT LIKE 'scope:%' AND object NOT LIKE 'tenant:%' AND revoked_at IS NULL`,
        ).toArray() as { subject: string; relation: string; object: string }[];
        let removed = 0;
        for (const t of live) {
          if (listed.has(`${t.subject}\n${t.relation}\n${t.object}`)) continue;
          removed += this.sql.exec(
            `UPDATE _substrat_tuples SET revoked_at = ? WHERE subject = ? AND relation = ? AND object = ? AND revoked_at IS NULL`,
            at, t.subject, t.relation, t.object,
          ).rowsWritten;
        }
        for (const k of keys) {
          this.sql.exec(
            `UPDATE _substrat_tuples SET revoked_at = ?
             WHERE subject = ? AND relation = ? AND object <> ? AND revoked_at IS NULL`,
            at, k.subject, k.relation, k.object,
          );
          writeExplicitTupleIn(this.switchSql(), k.subject, k.relation, k.object, { kind: 'replace', expiresAt: k.expiresAt });
        }
        return removed;
      }));
    }

    /**
     * #4857: take a connection's key back in this scope from whichever target it is held on — the
     * scope or one entity of it. `true` when one was live, so a repeat is a no-op nobody audits.
     */
    async revokeConnectionKey(subject: string, relation: string, at: string): Promise<boolean> {
      if (!subject.startsWith('connection:') || !relation.startsWith('granted:')) {
        throw substratError('validation_failed', 'revokeConnectionKey takes back one connection\'s granted key');
      }
      return this.queue.enqueue(() =>
        this.sql.exec(
          `UPDATE _substrat_tuples SET revoked_at = ?
           WHERE subject = ? AND relation = ? AND revoked_at IS NULL`,
          at,
          subject,
          relation,
        ).rowsWritten > 0,
      );
    }

    /** Tombstone a scope tuple (K-21) — the row stays, the walk skips it. Returns
     *  whether anything changed so a repeat revoke is a silent no-op. */
    async revokeTuple(
      subject: string,
      relation: string,
      object: string,
      at: string,
      /** K-82: who took it, for the record a scope role leaves at a scope whose roles are its own. */
      writer?: TupleRoleWriter,
    ): Promise<boolean> {
      return this.queue.enqueue(() => this.inRoleUnit(() => {
        const before = this.sql
          .exec(
            `SELECT 1 FROM _substrat_tuples
             WHERE subject = ? AND relation = ? AND object = ? AND revoked_at IS NULL`,
            subject,
            relation,
            object,
          )
          .toArray();
        const changed = before.length > 0;
        if (changed) {
          this.sql.exec(
            `UPDATE _substrat_tuples SET revoked_at = ?
             WHERE subject = ? AND relation = ? AND object = ? AND revoked_at IS NULL`,
            at,
            subject,
            relation,
            object,
          );
        }
        // K-82: a take is recorded, and raises the fence, whether or not anything was held.
        const role = scopeRoleTupleOf(subject, relation, object);
        if (role) {
          this.recordMembershipHere(writer?.tenantId ?? null, role.scopeId, {
            ...(writer ?? unattributedWriter('revokeTuple')),
            principal: role.principal,
            granted: [],
            revoked: changed ? [role.roleKey] : [],
            take: true,
          });
        }
        return changed;
      }));
    }

    async revokeTupleAndAuditIntent(subject: string, relation: string, object: string, at: string, writer?: TupleRoleWriter): Promise<boolean> {
      return this.revokeTuple(subject, relation, object, at, writer);
    }

    /** The scope-local entitlement gate (#304): what `invoke` and `readTogether` ask before an operation runs. */
    private assertEntitled(
      operation: string,
      requiredEntitlement: string | undefined,
      tenantId: TenantId,
      scopeId: ScopeId,
      requestId: string | undefined,
    ): void {
      if (!requiredEntitlement) return;
      // #1343 2b: while the host's declared entitlements are on, they are the whole answer, whatever
      // this scope's permission source: no projected row is read, and no key they omit is trusted.
      if (declaredEntitlements && options.declaredEntitlements!.when(this.env)) {
        if (declaredEntitlements.keys.includes(requiredEntitlement)) return;
        throw refuseEntitlement({
          operation,
          requiredKey: requiredEntitlement,
          held: declaredEntitlements.keys.map((key) => ({ key, expired: false })),
          tenantId,
          scopeId,
          requestId,
        });
      }
      if (this.permissionSource() !== 'local' || !this.entitlementsEnforced()) return;
      const held = this.sql
        .exec(
          `SELECT 1 FROM _substrat_entitlements
           WHERE tenant_id = ? AND entitlement_key = ? AND (expires_at IS NULL OR expires_at > ?)`,
          tenantId,
          requiredEntitlement,
          new Date().toISOString(),
        )
        .toArray()[0];
      if (!held) {
        // The whole projected set, so the operator's line names required AND held (#691);
        // the caller reads the operation and the key only (#3105). Only read on the failure
        // path — the hot path stays the single lookup above.
        const now = new Date().toISOString();
        const all = this.sql
          .exec(
            `SELECT entitlement_key, expires_at FROM _substrat_entitlements
             WHERE tenant_id = ? ORDER BY entitlement_key`,
            tenantId,
          )
          .toArray() as { entitlement_key: string; expires_at: string | null }[];
        throw refuseEntitlement({
          operation,
          requiredKey: requiredEntitlement,
          held: all.map((r) => ({
            key: r.entitlement_key,
            expired: r.expires_at !== null && r.expires_at <= now,
          })),
          tenantId,
          scopeId,
          requestId,
        });
      }
    }

    /**
     * `ScopeStub.readTogether` on this object: the kernel's `runReadsTogether` in one queued body and one
     * storage transaction that never commits. A run here is `invoke`'s run without what only a write
     * needs: no idempotency, no `If-Match`, no drain. A method of its own, so an object running older
     * code refuses the call and never runs a read without the session or the ceiling it was sent with.
     */
    async readTogether(
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      reads: TogetherRead[],
      /** The entitlement each operation needs, where it needs one — `invoke`'s `requiredEntitlement`. */
      entitlements: Record<string, string>,
      options: ReadTogetherOptions | undefined,
      impersonation: ImpersonationSession | undefined,
      verifiedEmail: string | null,
      delegation: ScopeDelegation | undefined,
      /** #2029: the instance the peer door's gate read, for a person acting through another app. */
      doorInstance: string | undefined,
    ): Promise<{ answers: TogetherAnswerWire[] } | { failure: WireFailure } | typeof SYSTEM_DOOR_MOVED> {
      try {
        const limits = { ...READ_TOGETHER_LIMITS, ...options?.limits };
        assertReadsTogether(reads, limits);
        const delegated = parseScopeDelegation(delegation);
        await this.ensureMigrations();
        return await this.queue.enqueue(async () => {
          this.invocationId = options?.invocationId ?? null;
          this.traceId = callTraceIdOf(options?.traceId);
          try {
            // #4361 row 6: with signals on, an ask is recorded, so a refusal gets its token and a person's
            // own answer is remembered for the `have` that names it. Asks are charged to an allowance.
            const signals = this.signalsOn();
            const own = signals && impersonation === undefined && delegated === undefined && doorInstance === undefined;
            if (signals && !this.signals.mayAsk(principal)) {
              throw substratError('rate_limited', 'this person has asked for more rows this minute than a scope answers; ask again shortly');
            }
            const notes = signals ? this.revision.startNotes() : null;
            const checkedAt: CheckedAt | null = notes ? { epoch: notes.epoch, stamp: notes.at, revision: this.revision.revisionNow() } : null;
            const ran = await this.readsInScope(
              principal, tenantId, scopeId, reads, entitlements, limits, impersonation, verifiedEmail, delegated, doorInstance,
              signals ? { stop: false } : undefined,
            );
            const { answers, failures } = ran;
            const tokens = new Map<string, string>();
            if (checkedAt) {
              const checked = await this.judgeAnswers(reads, answers, ran.records, ran.rows, ran.at, checkedAt);
              for (const check of checked) if (check.kind === 'refusal' && check.token !== null) tokens.set(check.id, check.token);
              this.signals.charge(principal, checked.reduce((sum, c) => sum + c.shown, 0), checked.reduce((sum, c) => sum + c.rows, 0));
              if (own) this.signals.rememberGiven(principal, reads, checked);
            }
            // K-35 and #1745, as `invoke` records them: after the rollback, so they survive it.
            const subject: CheckSubject = { kind: 'principal', id: principal };
            for (const { operation, error } of failures) {
              if (error instanceof PermissionDenied) {
                this.recordDenial(subject, tenantId, operation, error, this.invocationId, impersonation, delegated);
              }
              this.recordRefusal(subject, tenantId, scopeId, operation, error, this.invocationId, impersonation);
            }
            return {
              answers: answers.map((a) => {
                if (!('error' in a)) return a;
                const token = tokens.get(a.id);
                return { id: a.id, failure: toWireFailure(a.error), ...(token === undefined ? {} : { token }) };
              }),
            };
          } finally {
            this.invocationId = null;
            this.traceId = null;
          }
        });
      } catch (err) {
        if (err instanceof SystemDoorMovedError) return SYSTEM_DOOR_MOVED;
        return { failure: toWireFailure(err) };
      }
    }

    /**
     * The reads of a batch, run in one storage transaction that never commits (`readTogether`'s body).
     * With `watch` each read is also recorded for the live filter (#4361 row 6): what it read, its
     * clock, and every reach outside the scope, which `watch.stop` turns into a stop before the call.
     * `watch.checkOnly` (#4361 row 7) runs only what comes before a shared read's body and its declared
     * check, and answers `null` where the check admits: the body is run once, for another person.
     * Runs inside the queue; the caller owns `invocationId` and `traceId`.
     */
    private async readsInScope(
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      reads: TogetherRead[],
      entitlements: Record<string, string>,
      limits: ReadTogetherLimits,
      impersonation: ImpersonationSession | undefined,
      verifiedEmail: string | null,
      delegated: ReturnType<typeof parseScopeDelegation>,
      doorInstance: string | undefined,
      watch?: { readonly clock?: Instant; readonly stop: boolean; readonly checkOnly?: boolean },
    ): Promise<{ answers: TogetherAnswer[]; failures: TogetherFailure[]; records: Map<string, ReadRecord>; rows: Map<string, number>; at: Instant }> {
      if (delegated?.via !== undefined) {
        this.assertPeerDoor(delegated.via.vertical, doorInstance);
        admitPeer(this.switchSql(), this.peers, delegated.via, null, this.offers, { forPerson: true });
      }
      // D-89 (row 14): as on invoke, the keys delegated through a binding count only for a bound install.
      const readCeiling = delegationCeilingOf(delegationThroughBindings(this.switchSql(), this.peers, delegated));
      const at = watch?.clock ?? instant.parse(new Date().toISOString());
      const records = new Map<string, ReadRecord>();
      /** The read being recorded now, handed to every context its pages build. */
      let current: ReadRecorder | undefined;
      const run = async (operation: string, input: unknown, cursors: HeldCursors): Promise<unknown> => {
        const handler = this.operations.get(operation);
        if (!handler) throw substratError('not_found', `unknown operation: ${operation}`);
        const declaredBy = this.operationModule.get(operation);
        if (declaredBy !== undefined && !this.runs(declaredBy)) throw operationNotInScopeType(operation, this.scopeType());
        assertImpersonationAdmitted(impersonation, operation, this.operationImpersonationRefused);
        this.assertEntitled(operation, entitlements[operation], tenantId, scopeId, this.invocationId ?? undefined);
        const schema = this.operationInput.get(operation);
        const parsed = schema ? schema.parse(input) : input;
        const checks: CheckTally = { calls: 0 };
        const ctx = this.operationContext(
          principal, tenantId, scopeId, undefined, undefined, undefined, { platformRequests: 0 }, impersonation,
          operation, undefined, [], at, undefined, undefined, undefined, checks, verifiedEmail,
          readCeiling, delegated, undefined, undefined, current,
        );
        ctx.pageContinuation = () => cursors;
        // `at`, not `ctx.now()`: an ordinary trash check reads no time. Only a purge held to its
        // horizon does, and its refusal turns into an answer when the horizon passes, so it marks the clock.
        const recorder = current;
        await refuseTrashedTarget(
          {
            sql: doSpineSql(this.sql), plans: this.statePlans, check: ctx.check,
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
        const withheld = delegated?.via !== undefined
          ? personalWithheldFrom(this.switchSql(), this.peers, this.offers, delegated.via, operation, { via: true })
          : null;
        return withheld ? withoutPersonal(result, withheld) : result;
      };
      const rows = new Map<string, number>();
      let rowsNow: () => number = () => 0;
      const observe = async <T>(read: TogetherRead, fn: () => Promise<T>): Promise<T> => {
        const record = emptyRecord();
        records.set(read.id, record);
        const was = current;
        current = { record, stop: watch!.stop };
        const before = rowsNow();
        try {
          return await this.revision.recording(record, fn);
        } finally {
          current = was;
          rows.set(read.id, rowsNow() - before);
        }
      };

      let done: Awaited<ReturnType<typeof runReadsTogether>> | undefined;
      const rollback = new Error('batched read rollback');
      try {
        await this.revision.quietly(() => this.revision.transaction(() =>
          this.revision.countingRows(async (rowsRead) => {
            rowsNow = rowsRead;
            done = await runReadsTogether(
              {
                discard: async <T>(fn: () => Promise<T>) => {
                  // Thrown on success too: the runtime offers no other way to throw a transaction away.
                  let found: { value: T } | undefined;
                  try {
                    await this.revision.transaction(async () => {
                      found = { value: await fn() };
                      throw rollback;
                    });
                  } catch (err) {
                    if (err !== rollback) throw err;
                  }
                  return found!.value;
                },
                run,
                rowsRead,
                rowsChanged: () => totalChanges(doSpineSql(this.sql)),
                ...(watch ? { observe } : {}),
              },
              reads,
              limits,
            );
            throw rollback;
          }),
        ));
      } catch (err) {
        if (err !== rollback) throw err;
      }
      return { ...done!, records, rows, at };
    }

    /**
     * #4361 row 6 (RFC live-client §4 and §5): run watched reads as the person, roll them back, and say
     * for each whether its answer is still the one the page holds (`have`), what it read and the mark
     * it earned. `clock` holds `ctx.now()` where it stood at the answer the page holds; `stopOutside`
     * stops a run before it reaches outside the scope, as a pass on a commit does. It records no denial
     * and no refusal: the scope runs these on its own, and those records are about a person asking.
     * Its callers are the object's own socket and passes, and no message to a page carries `checkedAt`.
     * `private` is the compiler's only: on a class served without `rpc: 'listed'` (#3466) a stub holder
     * can still call it, as it can every other method here, and that holder already names the person.
     */
    private async checkWatched(
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      reads: TogetherRead[],
      entitlements: Record<string, string>,
      watch: { readonly clock?: string; readonly stopOutside?: boolean; readonly checkOnly?: boolean } | undefined,
      impersonation: ImpersonationSession | undefined,
      verifiedEmail: string | null,
      delegation: ScopeDelegation | undefined,
      doorInstance: string | undefined,
    ): Promise<{ checked: WatchedCheck[] } | { failure: WireFailure } | typeof SYSTEM_DOOR_MOVED> {
      try {
        assertReadsTogether(reads, READ_TOGETHER_LIMITS);
        const delegated = parseScopeDelegation(delegation);
        await this.ensureMigrations();
        return await this.queue.enqueue(async () => {
          const notes = this.revision.startNotes();
          // Taken before anything runs: a write between here and a read's statement then reads as after.
          const checkedAt: CheckedAt = { epoch: notes.epoch, stamp: notes.at, revision: this.revision.revisionNow() };
          const ran = await this.readsInScope(
            principal, tenantId, scopeId, reads, entitlements, READ_TOGETHER_LIMITS, impersonation, verifiedEmail, delegated, doorInstance,
            {
              ...(watch?.clock !== undefined ? { clock: instant.parse(watch.clock) } : {}),
              stop: watch?.stopOutside === true,
              ...(watch?.checkOnly === true ? { checkOnly: true } : {}),
            },
          );
          const { answers, records, rows, at } = ran;
          return { checked: await this.judgeAnswers(reads, answers, records, rows, at, checkedAt) };
        });
      } catch (err) {
        if (err instanceof SystemDoorMovedError) return SYSTEM_DOOR_MOVED;
        return { failure: toWireFailure(err) };
      }
    }

    // -- #4361 row 6: signals on the scope (RFC live-client §4, §5, §8) --------------------------------

    /**
     * Whether signals for reads are on here: `SUBSTRAT_READ_SIGNALS=on`, bound in TEST only. A facet,
     * whose env is empty, reads it off the supervised call it is inside (#4361 row 9).
     */
    private signalsOn(): boolean {
      if (runtime === 'facet') return this.platformSwitches().readSignals === true;
      return this.env.SUBSTRAT_READ_SIGNALS === READ_SIGNALS_ON;
    }

    /** The open signal sockets. */
    private readsSockets(): WebSocket[] {
      return this.ctx.getWebSockets(READS_TAG);
    }

    /** The #938 live subscriptions: every socket but a signal socket, which their fan-out never reads. */
    private liveSubscriptionSockets(): WebSocket[] {
      const all = this.ctx.getWebSockets();
      return all.length === 0 ? all : all.filter((ws) => !this.ctx.getTags(ws).includes(READS_TAG));
    }

    /**
     * Every write lands here (`WriteRevision.onWrite`), its own and the platform's: a role, a projected
     * grant, an erasure, the lifecycle delivery. A pass is queued behind it, so the writer never waits.
     */
    private noteWriteForSignals(): void {
      // A facet holds no socket: its supervisor reads the count off each reply and runs the pass (row 9).
      if (runtime === 'facet') {
        this.facetWrites++;
        return;
      }
      this.signals.noteWrite();
    }

    /** The scope's own refusal to be reached, as `assertLive` reads it: a suspended scope closes its sockets. */
    private signalsRefused(): boolean {
      return lifecycleRefusal(readLifecycle(this.switchSql())) !== null;
    }

    /**
     * Whether a signal socket may open (`READS_SOCKET_PATH`), and the state to keep with it. The host
     * gated the scope and resolved the person; the table names the reads the page may watch. A refusal
     * is what a browser can read: a status before the upgrade.
     */
    private async admitReads(request: Request): Promise<Response | SocketState> {
      if (!this.signalsOn()) return liveRefusalStatus(501, 'signals for reads are off on this scope; poll instead', 'poll');
      if (!isUpgradeRequest(request)) return liveRefusalStatus(426, 'signals for reads are a WebSocket surface', 'not-an-upgrade');
      const principal = request.headers.get(LIVE_PRINCIPAL_HEADER);
      const tenantId = request.headers.get(LIVE_TENANT_HEADER);
      const scopeId = request.headers.get(LIVE_SCOPE_HEADER);
      const tableText = fromHeaderText(request.headers.get(READS_TABLE_HEADER) ?? '');
      const emailHeader = request.headers.get(READS_EMAIL_HEADER);
      const email = emailHeader === null ? null : fromHeaderText(emailHeader);
      if (!principal || !tenantId || !scopeId || tableText === null || (emailHeader !== null && email === null)) {
        return liveRefusal('internal', 'signals for reads require an asserted person, tenant, scope and read table');
      }
      let table: ReadTable;
      try {
        table = readTableSchema.parse(JSON.parse(tableText));
      } catch {
        return liveRefusal('internal', 'signals for reads: unreadable read table');
      }
      await this.ensureMigrations();
      if (this.signalsRefused()) return liveRefusalStatus(501, 'this scope is not active; poll instead', 'poll');
      const who = { principal: principalId.parse(principal), tenantId: tenantIdOf.parse(tenantId), scopeId: scopeIdOf.parse(scopeId) };
      const hash = await answerToken(tableText);
      await this.keepReadTable(hash, tableText, table);
      return { v: READ_SIGNALS_VERSION, ...who, email, opened: Date.now(), version: this.env.SUBSTRAT_VERSION_ID ?? null, table: hash, watches: [] };
    }

    /** Open a signal socket on the object (`admitReads`), at most `socketsPerPerson` per person. */
    private async acceptReadsSocket(request: Request): Promise<Response> {
      const state = await this.admitReads(request);
      if (state instanceof Response) return state;
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      const held = this.readsSockets().filter((ws) => this.socketState(ws)?.principal === state.principal).length;
      if (held >= this.readSignalLimits.socketsPerPerson) {
        server.accept();
        server.close(READ_SIGNAL_CLOSE.tooMany, 'too many signal sockets for this person on this scope; poll instead');
        return new Response(null, { status: 101, webSocket: client });
      }
      // Hibernatable, as #938's: a scope with a page open sleeps between commits, its socket included.
      this.ctx.acceptWebSocket(server, [READS_TAG]);
      server.serializeAttachment(state);
      return new Response(null, { status: 101, webSocket: client });
    }

    /** The object's own signal socket, as a message and a pass see it. */
    private objectSocket(ws: WebSocket): SignalSocket {
      return {
        state: () => this.socketState(ws),
        tables: () => {
          let tables = this.watchTables.get(ws);
          if (!tables) this.watchTables.set(ws, (tables = new Map()));
          return tables;
        },
        send: (frames, state) => {
          try {
            for (const frame of frames) ws.send(JSON.stringify(frame));
            ws.serializeAttachment(state);
          } catch {
            // The socket went away; the runtime delivers its close.
          }
        },
        close: (code, reason) => closeQuietly(ws, code, reason),
      };
    }

    /** #4361 row 9: a socket the supervisor holds, whose turn collects into `turn`. */
    private heldSocket(held: SupervisedReadsSocket, turn: ReturnType<typeof heldTurn>): SignalSocket {
      const state = socketStateOf(held.state);
      return {
        state: () => state,
        tables: () => {
          let tables = this.heldWatchTables.get(held.sid);
          if (!tables) this.heldWatchTables.set(held.sid, (tables = new Map()));
          return tables;
        },
        send: (frames, next) => {
          for (const frame of frames) turn.frames.push(JSON.stringify(frame));
          turn.state = next;
        },
        close: (code, reason) => {
          turn.close ??= { code, reason };
        },
      };
    }

    /** A socket's state, or null for one that holds none (it is then closed by its caller). */
    private socketState(ws: WebSocket): SocketState | null {
      try {
        return socketStateOf(ws.deserializeAttachment());
      } catch {
        return null;
      }
    }

    /**
     * Keep a read table where a woken object finds it: in memory, and in storage under one key that
     * holds the last few (a deploy brings a new table). Not the scope's data: no revision, no copy.
     */
    private async keepReadTable(hash: string, text: string, table: ReadTable): Promise<void> {
      if (this.readTables.has(hash)) return;
      this.readTables.set(hash, table);
      const kept = (await this.ctx.storage.get<Record<string, string>>(READ_TABLES_KEY)) ?? {};
      if (kept[hash] !== undefined) return;
      const names = Object.keys(kept).slice(-(READ_TABLES_KEPT - 1));
      await this.ctx.storage.put(READ_TABLES_KEY, { ...Object.fromEntries(names.map((n) => [n, kept[n]!])), [hash]: text });
    }

    private async readTableOf(hash: string): Promise<ReadTable | null> {
      const known = this.readTables.get(hash);
      if (known) return known;
      const text = (await this.ctx.storage.get<Record<string, string>>(READ_TABLES_KEY))?.[hash];
      if (text === undefined) return null;
      const table = readTableSchema.parse(JSON.parse(text));
      this.readTables.set(hash, table);
      return table;
    }

    /** Close every signal socket: before a rewind or a load turns the revision back. */
    private closeReadsSockets(code: number, reason: string): void {
      for (const ws of this.readsSockets()) closeQuietly(ws, code, reason);
    }

    /** A message on a signal socket: `watch`, `unwatch` and `have` (`pageSignalSchema`), decided by the session. */
    private async onReadsMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
      if (message === 'ping') {
        ws.send('pong');
        return;
      }
      await this.signals.message(this.objectSocket(ws), message);
    }

    /** The session's run of watched reads (`ReadSignalHost.check`): `checkWatched` as the socket's person. */
    private async runWatched(
      state: SocketState,
      reads: TogetherRead[],
      entitlements: Record<string, string>,
      watch: { readonly stopOutside: boolean; readonly clock?: string; readonly checkOnly?: boolean },
    ): Promise<WatchedCheck[] | null> {
      const result = await this.checkWatched(
        state.principal, state.tenantId, state.scopeId, reads, entitlements, watch, undefined, state.email, undefined, undefined,
      );
      if (typeof result === 'object' && result !== null && 'checked' in result) return result.checked;
      console.error('substrat: read signals could not run watched reads', 'failure' in (result as object) ? (result as { failure: WireFailure }).failure.code : 'moved');
      return null;
    }

    /** What each answer of a recorded run says for the live filter (`judgeReadAnswers`), with this object's revision. */
    private judgeAnswers(
      reads: readonly TogetherRead[],
      answers: readonly TogetherAnswer[],
      records: ReadonlyMap<string, ReadRecord>,
      rows: ReadonlyMap<string, number>,
      at: Instant,
      checkedAt: CheckedAt,
    ): Promise<WatchedCheck[]> {
      return judgeReadAnswers(reads, answers, records, rows, at, checkedAt, {
        turnRows: this.readSignalLimits.turnRows,
        expiresAfter: (tables, when) => this.revision.expiresAfter(tables, when),
      });
    }

    /** The coordinator uses this name so an older deployment refuses before running the operation. */
    async invokeApprovedProcess(
      operation: string,
      input: unknown,
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      approvalPass: ProcessPass & { approval: string },
      requiredEntitlement?: string,
      invokeOptions?: InvokeOptions,
    ) {
      if (typeof approvalPass?.approval !== 'string') throw substratError('forbidden', 'approved process invoke requires a named approval');
      return this.invoke(
        operation, input, principal, tenantId, scopeId, undefined, requiredEntitlement, undefined, true,
        invokeOptions, undefined, undefined, undefined, undefined, undefined, undefined, undefined, approvalPass,
      );
    }

    /**
     * A delegated call that may only read (`ScopeDelegation.readOnly`, D-96). A method of its own for
     * `invokeApprovedProcess`'s reason: an object running older code drops the hold without a word and
     * commits the write, so it has to refuse before it runs anything.
     */
    async invokeReadOnly(
      operation: string,
      input: unknown,
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      delegation: ScopeDelegation & { readOnly: true },
      requiredEntitlement?: string,
      invokeOptions?: InvokeOptions,
      verifiedEmail?: string | null,
      /** #2029: the instance the peer door's gate read, for a person acting through another app. */
      doorInstance?: string,
    ) {
      if (delegation?.readOnly !== true) throw substratError('forbidden', 'a read-only invoke requires a read-only delegation');
      return this.invoke(
        operation, input, principal, tenantId, scopeId, undefined, requiredEntitlement, undefined, true,
        invokeOptions, undefined, undefined, undefined, doorInstance, verifiedEmail, delegation,
      );
    }

    async invoke(
      operation: string,
      input: unknown,
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      /**
       * Set when the caller is a CONNECTION rather than a person (#97). The
       * coordinator has already checked that the connection is live and matches
       * this scope's tenant and vertical; the DO uses it for the permission
       * subject and the event actor, so those two can never disagree.
       */
      connectionId?: string,
      /**
       * The SKU the operation's module requires (#304), passed by the coordinator from its
       * `operationEntitlement` map. Enforced HERE only for a scope-local (hosted) scope,
       * where the control plane is unreachable by the sandbox contract and the projected
       * entitlements are the source of truth. A console-managed scope is gated on the
       * coordinator against the shared CP, so this is left undefined / a no-op there.
       * Also undefined for a module's own declared schedule through the system door
       * (#1654): the coordinator resolves the key with the kernel's `requiredEntitlementFor`,
       * which exempts exactly that invoke, so the DO enforces whatever it is handed.
       */
      requiredEntitlement?: string,
      /**
       * Set when the caller is a MODULE acting on a timer (#383) — the scheduler's
       * subject. Like `connectionId` it is not a person: the DO uses it for the
       * permission subject (`system:<moduleId>` grants) and the event actor
       * (`{ system: <moduleId> }`), and `ctx.check` resolves it normally — no
       * override bypass. Mutually exclusive with `connectionId`.
       */
      systemModuleId?: string,
      /**
       * #113 phase 3: return failures as a VALUE instead of throwing them.
       *
       * Opt-in, and that is what makes it safe to deploy. A coordinator running new
       * code sets it; a ScopeDO instance still running OLD code simply ignores an extra
       * argument and throws exactly as it always did, which the coordinator still
       * handles. The reverse skew — old coordinator, new DO — cannot silently swallow
       * an error either, because without this flag the DO throws. No flag day, and no
       * window where a failure reads as a success.
       */
      failureEnvelope?: boolean,
      /**
       * #129: request preconditions, evaluated inside the operation's transaction.
       *
       * Unlike every other argument added to this RPC, silently ignoring this one
       * would fail OPEN — the write commits with nothing compared. The reply
       * therefore carries `concurrency.ifMatchChecked`, and a coordinator that
       * sent an `If-Match` and does not see it refuses the success. An old DO
       * cannot set the acknowledgement, which is exactly how the skew is caught.
       */
      invokeOptions?: InvokeOptions,
      /**
       * K-42: the session this call runs under, resolved by the coordinator from
       * the directory (which this DO cannot read) and passed WHOLE rather than as
       * an id. The coordinator has already checked it is live, unexpired and for
       * this scope; the DO uses it for the two-actor stamp and for the read-only
       * bound, and nothing here can be reached without it having been minted.
       */
      impersonation?: ImpersonationSession,
      /**
       * #1672: the HASH of a capability session token — the coordinator hashed the token
       * and the plaintext never crosses. Resolved to its capability INSIDE the queued body,
       * on every call, so a revoke between two calls refuses the second. `principal` is
       * then a random placeholder that holds nothing, and the reply carries
       * `capability.honoured`: an old DO that ignored this argument would run the call as
       * that placeholder, and the coordinator refuses a success without the acknowledgement.
       */
      capabilitySession?: string,
      /**
       * #1706: set when the caller is ANOTHER VERTICAL of the same tenant — the platform's
       * word for who is calling, carried through the coordinator. Admitted INSIDE the queued
       * body on every call (`admitPeer`: declared, switched on, operation allowlisted).
       * `principal` is then a random placeholder that holds nothing, and the reply carries
       * `vertical.honoured`: an old DO that ignored this argument would run the call as that
       * placeholder, and the coordinator refuses a success without the acknowledgement.
       */
      verticalCaller?: VerticalCaller,
      /**
       * #1834: set on a system-door call — the instance whose state read the door's gate
       * consulted the rewind hold against. On any other instance nothing runs and the answer is
       * `systemDoorMoved` instead, because a PITR restore always restarts this object, so another
       * instance may be rewound storage the gate never saw. The reply carries `systemDoor.honoured`.
       */
      systemDoorInstance?: string,
      /** K-61: the person's verified address, which only the coordinator's `getScope` sends. */
      verifiedEmail?: string | null,
      /**
       * #3161: the person is acting through another app, and `scope` caps every check the call
       * makes. Plain data, re-parsed here. An old DO that ignored it would run the call uncapped,
       * so the reply carries `delegation.honoured` and the coordinator refuses a success without it.
       */
      delegation?: ScopeDelegation,
      /**
       * #3466: the peer door's proof of a router-signed peer call (`SignedRelayProof`), passed on
       * only while `SUBSTRAT_SUPERVISOR_SIGNED_PEER` is on. A scope's supervisor verifies it before
       * the call reaches its facet (`admitSignedPeer`) and never hands it on; the scope itself never
       * reads it.
       */
      _signedPeer?: unknown,
      /**
       * Process v0 (`process.ts`): the pass this invoke is a step of, set only by the host's door for
       * a process run. It exempts the call from its run's hold, and only while the run's live lease
       * is the one it names (`processPassHolds`), so a stale or invented one exempts nothing.
       */
      processPass?: ProcessPass,
    ): Promise<{
      result: unknown;
      platformRequests: number;
      failure?: WireFailure;
      concurrency?: { version: string | null; ifMatchChecked: boolean };
      /** K-42: set iff this DO understood `impersonation`. See `invokeOrThrow`. */
      impersonation?: { honoured: boolean };
      /** #3161: set iff this DO understood `delegation`. */
      delegation?: { honoured: boolean };
      /** #1672: set iff this DO understood `capabilitySession`. */
      capability?: { honoured: boolean };
      /** #1706: set iff this DO understood `verticalCaller`. */
      vertical?: { honoured: boolean };
      /** #1834: set iff this DO understood `systemDoorInstance`. */
      systemDoor?: { honoured: boolean };
      /** #1834: the pin missed, so nothing ran — set only by `assertSystemDoor`, never by a failure. */
      systemDoorMoved?: true;
      /** #1705 PR 2: exported-type rows this commit added. Absent means none. */
      exported?: number;
      /**
       * #1746: the events this call itself emitted, when the caller asked (`onEmitted`).
       * Absent from an older DO, which the coordinator reads as "not recorded".
       */
      emitted?: EmittedReport;
      /**
       * #2762: the `ctx.log` lines the call wrote, when the caller asked (`onLogLines`) — on a
       * failure's envelope too. Absent from an older DO, which the coordinator reads as "not
       * recorded".
       */
      logLines?: number;
      /** D-90: the process runs this call started, when the caller asked (`onProcessStarted`). */
      jobsStarted?: { job: string; runId: string }[];
    }> {
      // #2762: filled by `ctx.log` while the queued body runs. Only reported when asked, so the
      // envelope of a caller that did not ask is what it was, and only once the queued body ran:
      // a call refused before it (an unknown operation, an input that fails its parse) is "not
      // recorded", as the SQLite host has it, never a `0`.
      const logTally = { logLines: 0, reached: false };
      const withLogLines = <T extends object>(envelope: T): T & { logLines?: number } =>
        invokeOptions?.onLogLines !== undefined && logTally.reached ? { ...envelope, logLines: logTally.logLines } : envelope;
      if (!failureEnvelope) {
        // Legacy path, byte-for-byte what it was: rewrapped so a non-plain error (a
        // ZodError, whose `message` is a getter) still arrives with its message.
        try {
          return await this.#invokeOrThrow(
            operation,
            input,
            principal,
            tenantId,
            scopeId,
            connectionId,
            requiredEntitlement,
            systemModuleId,
            invokeOptions,
            impersonation,
            capabilitySession,
            verticalCaller,
            systemDoorInstance,
            undefined,
            undefined,
            verifiedEmail,
            delegation,
            processPass,
          );
        } catch (err) {
          if (err instanceof SystemDoorMovedError) return { result: undefined, platformRequests: 0, ...SYSTEM_DOOR_MOVED };
          throw toRpcError(err);
        }
      }
      try {
        return withLogLines(
          await this.#invokeOrThrow(
            operation,
            input,
            principal,
            tenantId,
            scopeId,
            connectionId,
            requiredEntitlement,
            systemModuleId,
            invokeOptions,
            impersonation,
            capabilitySession,
            verticalCaller,
            systemDoorInstance,
            undefined,
            logTally,
            verifiedEmail,
            delegation,
            processPass,
          ),
        );
      } catch (err) {
        // #1834: the pin missed — an answer, never a failure an operation could have produced.
        if (err instanceof SystemDoorMovedError) return { result: undefined, platformRequests: 0, ...SYSTEM_DOOR_MOVED };
        // The ONE place the error keeps its structure: flattened here, rebuilt by the
        // coordinator. `toRpcError` is not applied — that exists to make a throw
        // survivable, and this is not a throw.
        return withLogLines({ result: undefined, platformRequests: 0, failure: toWireFailure(err) });
      }
    }

    /**
     * The operation path itself. Throws; `invoke` decides how that reaches the caller.
     *
     * `#`-private, not merely `private`: workerd's RPC exposes every method on the prototype,
     * and this one takes `purge` (#119), which only `runPurgeSweep` may set. A `#` method is not
     * on the prototype, so no stub can reach it.
     */
    async #invokeOrThrow(
      operation: string,
      input: unknown,
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      connectionId?: string,
      requiredEntitlement?: string,
      systemModuleId?: string,
      invokeOptions?: InvokeOptions,
      /** K-42: the session, resolved coordinator-side. See `invoke` above. */
      impersonation?: ImpersonationSession,
      /** #1672: a capability session's hash. See `invoke` above. */
      capabilitySession?: string,
      /** #1706: the calling vertical, as the platform named it. See `invoke` above. */
      verticalCaller?: VerticalCaller,
      /** #1834: the instance the system door's gate read. See `invoke` above. */
      systemDoorInstance?: string,
      /** #119: set only by `runPurgeSweep` on its own invokes — never an RPC argument. */
      purge?: boolean,
      /** #2762: where this call's `ctx.log` lines are counted — `invoke`'s, never an RPC argument. */
      logTally?: { logLines: number; reached: boolean },
      /** K-61: see `invoke` above. */
      verifiedEmail?: string | null,
      /** #3161: see `invoke` above. */
      delegation?: ScopeDelegation,
      /** Process v0: see `invoke` above. */
      processPass?: ProcessPass,
    ): Promise<{
      result: unknown;
      platformRequests: number;
      concurrency?: { version: string | null; ifMatchChecked: boolean };
      idempotency?: { keyHonoured: boolean; replayed: boolean };
      /**
       * K-42: the acknowledgement the coordinator's skew check reads, on the same
       * reasoning as `concurrency.ifMatchChecked` and with a sharper failure. Every
       * other argument added to this RPC has been safe for an old DO to ignore;
       * this one is not. A DO that dropped it would run the operation as the
       * impersonated principal with NO stamp on anything it wrote and NO read-only
       * bound — a support session that looks recorded and is not, which is the one
       * outcome this whole feature exists to prevent.
       */
      impersonation?: { honoured: boolean };
      /** #1672: the acknowledgement for `capabilitySession`, on `impersonation`'s reasoning. */
      capability?: { honoured: boolean };
      /** #1706: the acknowledgement for `verticalCaller`, on the same reasoning. */
      vertical?: { honoured: boolean };
      /** #1834: the acknowledgement for `systemDoorInstance`, on the same reasoning. */
      systemDoor?: { honoured: boolean };
      /** #3161: the acknowledgement for `delegation`, on the same reasoning. */
      delegation?: { honoured: boolean };
      /** #1705 PR 2: exported-type rows this commit added. Absent means none. */
      exported?: number;
      /**
       * #1746: the events this call itself emitted, when the caller asked (`onEmitted`).
       * Absent from an older DO, which the coordinator reads as "not recorded".
       */
      emitted?: EmittedReport;
    }> {
      // #3161: the RPC is a boundary of its own, so the ceiling is parsed here too, before anything.
      const delegated = parseScopeDelegation(delegation);
      let ceiling = delegationCeilingOf(delegated);
      await this.ensureMigrations();
      const handler = this.operations.get(operation);
      // `not_found`, not a bare throw (#113): every vertical hand-matched this message
      // to reach a 404, because the platform's own refusals were as untyped as anything
      // else. Naming the code once here is what lets those patterns go.
      if (!handler) throw substratError('not_found', `unknown operation: ${operation}`);
      // #2993 part 3: an operation of a module this scope's type does not run is unknown here.
      const declaredBy = this.operationModule.get(operation);
      if (declaredBy !== undefined && !this.runs(declaredBy)) throw operationNotInScopeType(operation, this.scopeType());
      // #2821: before the parse, the guards and the handler — and under read-only too.
      assertImpersonationAdmitted(impersonation, operation, this.operationImpersonationRefused);
      // #304 entitlement gate, scope-local path: fail closed on the projected view exactly as
      // the coordinator fails closed against the CP. Only active once entitlements have been
      // projected (the `entitlements_enforced` marker) — before that the scope trusts upstream,
      // exactly as it did pre-#304, so a not-yet-back-filled scope is never wrongly denied.
      this.assertEntitled(operation, requiredEntitlement, tenantId, scopeId, invokeOptions?.invocationId);
      // #893: parse, don't trust — at the scope door, from the operation's own
      // declaration. Outside the queue and outside the transaction: a malformed
      // call takes no turn and opens nothing. Guards read the parsed input too,
      // so a K-17 pre-condition sees what the handler will.
      // #119: purge authority is never an option a caller supplies.
      assertNoCallerPurge(invokeOptions);
      const declaredInput = this.operationInput.get(operation);
      const parsed = declaredInput ? declaredInput.parse(input) : input;
      // #129. Refused rather than ignored, for the reason the coordinator refuses an
      // unacknowledged one: a caller sending `If-Match` believes its write is
      // conditional, and a 200 that compared nothing leaves that belief in place.
      const guarded = this.operationConcurrency.get(operation);
      if (invokeOptions?.ifMatch !== undefined && !guarded) {
        throw new Error(
          `${operation} was called with If-Match but declares no \`concurrency\` — ` +
            'nothing would have been compared. Declare it, or drop the header',
        );
      }
      const guardedRef = guarded ? concurrencyRefOf(operation, guarded, parsed) : undefined;
      // #116. Refused rather than ignored, for the reason two paragraphs up: an
      // operation that opted out never records its response, so a caller who sent
      // a key and got a 200 believes a retry is safe when it would execute again.
      const idempotencyKey = invokeOptions?.idempotencyKey;
      if (idempotencyKey !== undefined) {
        if (this.operationIdempotencyOptOut.has(operation)) {
          throw new Error(idempotencyOptedOutMessage(operation));
        }
        assertIdempotencyKey(idempotencyKey);
      }
      // The subject a key is scoped to — the same three-way read `recordDenial`
      // makes below, hoisted because both need it. A key belongs to whoever sent
      // it: two principals choosing `1` must not reach each other's response.
      let idempotencySubjectRef: CheckSubject = systemModuleId
        ? { kind: 'system', id: systemModuleId as ModuleId }
        : connectionId
          ? { kind: 'connection', id: connectionId }
          : { kind: 'principal', id: principal };
      // Fingerprinted from the PARSED input (defaults applied), before the queue:
      // a pure hash of what the caller sent has no business inside a transaction.
      const fingerprint =
        idempotencyKey === undefined ? undefined : await requestFingerprint(operation, parsed);
      // `return await`, not a bare return: the work is QUEUED, and `try { return p }`
      // runs its `finally` when the RETURN executes rather than when `p` settles — so
      // the invocation id was cleared before the queued body had emitted anything.
      return await this.queue.enqueue(async () => {
        // #1237: the invocation this call belongs to, for the duration of it.
        //
        // Set INSIDE the queued body, which is the only region where one call holds the
        // DO to itself. The input gate reopens around every await, and there are two
        // before this point (`ensureMigrations`, `requestFingerprint`) — so assigning at
        // the top of the RPC let a second call overwrite the field while the first was
        // suspended, and the first would then emit under the second's id and clear it on
        // the way out. `OperationQueue` is what makes this a plain field rather than a
        // stack: the bodies do not interleave, so set-and-clear here brackets exactly
        // one call. Same placement as the SQLite adapter's actor task, for this reason.
        this.invocationId = invokeOptions?.invocationId ?? null;
        // §11: the call's trace, for the same span and the same reason.
        this.traceId = callTraceIdOf(invokeOptions?.traceId);
        // #2762: counted for the same span, for the same reason.
        this.logTally = logTally ?? null;
        if (logTally) logTally.reached = true;
        try {
        // #1834: before anything opens. This instance is the storage the call meets, for the
        // whole call: a restore restarts the object, so it cannot move under a running body.
        const systemDoor = this.assertSystemDoor(systemModuleId, systemDoorInstance);
        // #1672: the capability session, resolved on EVERY call and here — inside the queued
        // body, the one region where this call holds the DO to itself — so nothing can
        // revoke between this read and the transaction. Refuses a stale session, a revoked
        // or expired capability and an operation off its allowlist before anything opens;
        // none of those is a K-35 denial (no key was checked).
        let capabilityId: CapabilityId | undefined;
        if (capabilitySession !== undefined) {
          capabilityId = resolveCapabilitySession(
            doSpineSql(this.sql),
            capabilitySession,
            instant.parse(new Date().toISOString()),
            operation,
          );
          idempotencySubjectRef = { kind: 'capability', id: capabilityId };
        }
        // #1706: the peer door's admission, on the capability door's terms — every call,
        // here, before anything opens. An undeclared peer, a switched-off one and an
        // operation off its allowlist are refused `forbidden`; none is a K-35 denial.
        let peerSubject: CheckSubject | undefined;
        if (verticalCaller !== undefined) {
          // #2029: pinned to the instance the peer door's gate read against the rewind hold.
          this.assertPeerDoor(verticalCaller.vertical, systemDoorInstance);
          peerSubject = admitPeer(this.switchSql(), this.peers, verticalCaller, operation, this.offers);
          idempotencySubjectRef = peerSubject;
        }
        // #3161: a person's call arriving through a peer passes that peer's door too, on the same
        // terms: the pin, then declared and switched on. No allowlist: the ceiling governs.
        // D-89 (row 14): the delegation as resolved through the bindings is also the call's idempotency
        // keyspace: a replay runs no check, so a recording made while a binding held must be out of
        // reach once it has ended.
        let keyedDelegation = delegated;
        if (delegated?.via !== undefined) {
          this.assertPeerDoor(delegated.via.vertical, systemDoorInstance);
          admitPeer(this.switchSql(), this.peers, delegated.via, null, this.offers, { forPerson: true });
          // D-89 (row 14): keys delegated through a binding count once the admitted install is found bound
          // here for their contract, read now, in this call's serialized turn.
          if (delegated.bound) {
            keyedDelegation = delegationThroughBindings(this.switchSql(), this.peers, delegated);
            ceiling = delegationCeilingOf(keyedDelegation);
          }
        }
        // D-89 (row 14 step 3-3): the personal fields a bound app whose use takes none is answered without.
        const withheldPersonal =
          verticalCaller !== undefined
            ? personalWithheldFrom(this.switchSql(), this.peers, this.offers, verticalCaller, operation, { via: false })
            : delegated?.via !== undefined
              ? personalWithheldFrom(this.switchSql(), this.peers, this.offers, delegated.via, operation, { via: true })
              : null;
        // #1672: the secrets this call mints — withheld from its idempotency recording, and
        // what the tripwire on its writes looks for.
        const minted: string[] = [];
        /**
         * #938: the outbox's high-water mark BEFORE this call wrote anything, so the
         * post-commit fan-out can name exactly the events this call (and the consumers
         * it set off) added. Read here — inside the queued body, before the
         * transaction — because that is the region where this call holds the DO to
         * itself, the same reason `invocationId` is set here.
         *
         * A socket that connects between here and the fan-out is served whatever this
         * call committed, and one that connects while `null` was decided hears nothing
         * about it. Both are harmless and neither is worth a lock: a frame is an
         * invalidation, so hearing about a change from just before you subscribed costs
         * one redundant re-read, and missing one costs a wait for the client's poll —
         * which is the floor this whole surface sits on.
         */
        const liveSince = this.liveHighWaterMark();
        // #1705 PR 2: the outbox's insertion mark, so the envelope can say whether this
        // invoke (or a consumer in its tail) committed an exported type. Only in a deployment
        // that exports something, and never for a read-only session, which commits nothing.
        const exportTypes = impersonation?.mode === 'read-only' ? [] : this.crossVertical.exportTypes();
        const exportMark = exportTypes.length > 0 ? this.outboxMark() : null;
        // #1746: the same mark, when the caller asked what this call emitted. The callback
        // itself never runs here — its presence is the request, and the report travels
        // back in the envelope for the coordinator to deliver.
        const emittedMark =
          invokeOptions?.onEmitted !== undefined && impersonation?.mode !== 'read-only'
            ? (exportMark ?? this.outboxMark())
            : null;
        // D-90: the process runs this call starts, when the caller asked (`onProcessStarted`): the
        // callback's presence is the request, and the runs travel back in the envelope. A keyed
        // call collects them too, to record them with its result for its replay.
        this.jobsStarted = invokeOptions?.queued || invokeOptions?.onProcessStarted !== undefined || idempotencyKey !== undefined ? [] : null;
        const jobsStarted = this.jobsStarted;
        // D-90, the kernel's `process.ts` rule 12: a queued peer call, on which the calling app may
        // start a process. An older coordinator never sends it, so the start is refused as before.
        this.queued = invokeOptions?.queued === true;
        let result: unknown;
        let committedVersion: string | null = null;
        // #116: set when this invocation was answered from a recording rather
        // than run. Read after the transaction, where it decides both the
        // envelope's acknowledgement and whether there is anything to dispatch.
        let replayed = false;
        // #458: how many platform intents THIS invoke enqueued. Counted inside the
        // transaction, reported only after commit — a rolled-back intent is no signal.
        // The envelope return (below) is the DO↔coordinator wire for it; both sides
        // live in this package and deploy as one script, so the shape never skews.
        // #2762: and the lifecycle moves `ctx.noteTransition` notes, when the caller asked for the
        // report they ride on. `ctx.atomic` restores both.
        const signals: { platformRequests: number } & TransitionTally = {
          platformRequests: 0,
          ...(invokeOptions?.onEmitted !== undefined ? { transitions: [] } : {}),
        };
        /**
         * K-42: how a read-only session is made to BE read-only.
         *
         * Thrown on success, so the transaction never commits — the same
         * mechanism `queryScope`'s console uses, for the same reason: the DO's
         * `exec` exposes no read-only flag, so refusing to commit is the only
         * enforcement that survives a handler writing rows with plain SQL.
         * `ctx.emit` and the other effecting verbs refuse outright as well; that
         * is the half a support engineer sees, this is the half that holds.
         */
        const rollback = new Error('read-only impersonation rollback');
        // The async transaction is the K-4 boundary: guards + handler + emits
        // commit together, or a throw (from either) rolls domain writes AND
        // emitted events back as one — verified across `await` in workerd.
        try {
          // #119: a module's purge-only keys are withheld from its system principal on every
          // call but the purge sweep's own invoke of the purge operation.
          const target = this.operationTarget.get(operation);
          // #119: purge authority is the system door's, and only `runPurgeSweep` sets `purge`.
          const purging = purge === true && systemDoor !== undefined;
          const withheld = systemDoor
            ? withheldKeysFor(this.purgeOnlyKeys.get(systemDoor.moduleId), target, purging)
            : undefined;
          await this.revision.transaction(async () => {
            const checks: CheckTally = { calls: 0 };
            const answers: ProcessAnswerTally = { rows: 0 };
            const ctx = this.operationContext(
              principal,
              tenantId,
              scopeId,
              undefined,
              connectionId,
              systemDoor,
              signals,
              impersonation,
              operation,
              capabilityId,
              minted,
              undefined,
              peerSubject,
              undefined,
              withheld,
              checks,
              verifiedEmail,
              ceiling,
              delegated,
              processPass,
              answers,
            );
            // #116: a retry is answered from the recording, and nothing else runs
            // — not the guards, not the handler, not the permission check inside
            // it. Keyed by SUBJECT, so a caller only ever reaches its own
            // responses; `idempotency.ts` states what that does not promise.
            if (idempotencyKey !== undefined && fingerprint !== undefined) {
              const lookup = idempotencyLookupQuery(idempotencySubjectRef, idempotencyKey, keyedDelegation);
              const prior = this.sql.exec(lookup.sql, ...lookup.params).toArray()[0] as
                | IdempotencyRow
                | undefined;
              if (prior) {
                const replay = replayFor(idempotencyKey, fingerprint, prior);
                assertProcessReplay(doSpineSql(this.sql), replay.jobsStarted, delegated);
                result = replay.result;
                // Only a guarded operation may report a tag (#129).
                if (guardedRef) committedVersion = replay.entityVersion;
                replayed = true;
                // D-90: the runs the original call started, so a retry follows them as it would have.
                jobsStarted?.push(...replay.jobsStarted);
                return;
              }
            }
            if (processPass?.approval !== undefined) {
              await assertProcessApproval(
                doSpineSql(this.sql), processPass,
                idempotencySubjectRef.kind === 'principal' ? idempotencySubjectRef.id : undefined,
                (job, moduleId) => {
                  const declared = this.declaredJobs.get(job);
                  return declared?.moduleId === moduleId ? declared.declaration.process : undefined;
                },
                ctx.check,
              );
            }
            // Process v1 (rule 10): the pure adapter's in-transaction re-read of the change mark.
            if (processPass) assertProcessUnchanged(doSpineSql(this.sql), processPass, ctx.now(), target, parsed);
            // #129: snapshot the version BEFORE the handler, compare AFTER it.
            // Before, because the handler's own `emit` moves it; after, because the
            // permission check lives inside the handler and must answer first — a
            // precondition evaluated ahead of it turns the operation into a version
            // oracle for a principal who may not read the entity at all. The full
            // reasoning is on the pure adapter, which does the identical thing.
            const seen =
              guardedRef && invokeOptions?.ifMatch !== undefined
                ? this.versionAt(guardedRef)
                : undefined;
            // #119: the host's trash refusal, before the guards and the handler — the pure
            // adapter's, through the same kernel function.
            // #2166: what the guards and the handler emit about a stamped entity, held below.
            const stamps = watchUpdatedStamps(doSpineSql(this.sql), this.updatedStampPlans);
            await refuseTrashedTarget(
              { sql: doSpineSql(this.sql), plans: this.statePlans, check: ctx.check, now: ctx.now() },
              operation,
              target,
              parsed,
              purging ? { gate: this.purgeGateFacts(systemDoor!.moduleId, tenantId) } : undefined,
            );
            // #3540: a run of a due-by-event schedule's operation clears its date first, in this
            // transaction — the pure adapter's, through the same kernel function.
            if (this.dueSchedules.has(operation)) consumeScheduleDue(doSpineSql(this.sql), operation);
            // D-96: a call for a person that may only read is held to the rows it changed.
            const unchanged = delegated?.readOnly ? survivingChanges(doSpineSql(this.sql), answers) : undefined;
            await this.runGuards(operation, ctx, parsed);
            // #2387: the handler's own checks only — the pure adapter's reset, for its reason.
            checks.calls = 0;
            // Process holds: the pure adapter's watch on a write that announces nothing (`process.ts`).
            const heldWatch = watchHeldTarget(doSpineSql(this.sql), target, operation, parsed, ctx.now(), processPass, answers);
            result = await (handler as OperationHandler<unknown, unknown>)(ctx, parsed);
            // Before it is recorded, so a replay to the same caller is the same answer.
            if (withheldPersonal !== null) result = withoutPersonal(result, withheldPersonal);
            // #2387: the pure adapter's record, through the same kernel function.
            noteUncheckedCompletion(ctx, operation, checks, this.operationCheckHeld.has(operation));
            stamps?.assertHeld(ctx, operation);
            heldWatch?.assertUnchanged();
            // The queued reply can follow only one run. Check before commit, after savepoint rollbacks.
            if (this.queued && jobsStarted?.some((run) => run.runId !== jobsStarted[0]?.runId)) {
              throw substratError('conflict', 'a queued peer call can start only one process', { reason: 'multiple_queued_processes' });
            }
            if (unchanged !== undefined) assertDelegatedRead(operation, survivingChanges(doSpineSql(this.sql), answers) - unchanged);
            if (guardedRef && invokeOptions?.ifMatch !== undefined) {
              assertIfMatch(guardedRef, invokeOptions.ifMatch, seen ?? null);
            }
            // The tag describes the row as THIS write left it, so it is read after
            // the handler and still inside the transaction.
            if (guardedRef) committedVersion = this.versionAt(guardedRef);
            // #116: recorded INSIDE the transaction, which is what makes a failed
            // request retried rather than replayed — it rolls back with the writes
            // it describes. The prune rides along, on the only path that adds a row.
            if (idempotencyKey !== undefined && fingerprint !== undefined) {
              const at = new Date().toISOString();
              const record = idempotencyRecordStatement(
                idempotencySubjectRef,
                idempotencyKey,
                operation,
                fingerprint,
                // #1672: a replay of a mint returns the placeholder, never the secret.
                redactSecrets(result, minted),
                committedVersion,
                at,
                keyedDelegation,
                jobsStarted ?? [],
              );
              this.sql.exec(record.sql, ...record.params);
              const prune = idempotencyPruneStatement(at);
              this.sql.exec(prune.sql, ...prune.params);
            }
            if (impersonation?.mode === 'read-only') throw rollback;
          });
        } catch (err) {
          // The read-only unwind, not a failure: `result` was assigned before the
          // throw and is the answer, while every row the handler wrote is gone.
          //
          // The acknowledgements ride along unchanged, because they are about
          // whether this DO UNDERSTOOD the arguments, not about what committed —
          // and a coordinator that sent `If-Match` to a read-only session must not
          // be told the host is too old to have evaluated it. The version reported
          // is the rolled-back one, which is the honest answer: nothing moved.
          if (err === rollback) {
            return {
              result,
              platformRequests: 0,
              impersonation: { honoured: true },
              ...(delegation !== undefined ? { delegation: { honoured: true } } : {}),
              ...(capabilitySession !== undefined ? { capability: { honoured: true } } : {}),
              ...(verticalCaller !== undefined ? { vertical: { honoured: true } } : {}),
              ...(systemDoorInstance !== undefined ? { systemDoor: { honoured: true } } : {}),
              ...(idempotencyKey !== undefined
                ? { idempotency: { keyHonoured: true, replayed } }
                : {}),
              ...(guardedRef
                ? {
                    concurrency: {
                      version: committedVersion,
                      ifMatchChecked: invokeOptions?.ifMatch !== undefined,
                    },
                  }
                : {}),
            };
          }
          // K-35: the transaction has rolled back; record a refused check now, as its own
          // write (outside that transaction), so the denial survives the rollback.
          if (err instanceof PermissionDenied) {
            this.recordDenial(
              // The subject the call acted as — the capability's, once resolved above.
              idempotencySubjectRef,
              tenantId,
              operation,
              err,
              // Inside the queued body, which is the one region where this call holds
              // the DO to itself — so the field is this call's own (#1237).
              this.invocationId,
              impersonation,
              delegated,
            );
          }
          // #1745: a refused transition, recorded the same way — the rollback took the
          // attempt with it, and nothing else would remember it.
          this.recordRefusal(idempotencySubjectRef, tenantId, scopeId, operation, err, this.invocationId, impersonation);
          // The ORIGINAL error, deliberately: `invoke` flattens it for the envelope
          // (which keeps its code and extensions) or rewraps it for the legacy throw
          // path. Collapsing it here would lose the structure before either can look.
          throw err;
        }
        // Post-commit: drain the outbox to consumers, each delivery its own txn.
        // Skipped on a replay: nothing was written, so there is nothing this
        // invocation added to drain. Anything the ORIGINAL left undrained is the
        // outbox's own retry backstop, which is what that backstop is for.
        // Drain to consumers, then announce what landed (#938). Skipped whole on a
        // replay: nothing was written, so there is nothing this invocation added to
        // drain or to announce. Anything the ORIGINAL left undrained is the outbox's
        // own retry backstop, which is what that backstop is for.
        // #1525: still inside the queued body that set it, so these deliveries are this
        // call's own work — the same tail its consumers' emits are stamped in.
        // #1746: read BEFORE `settleCommitted` drains the consumers, so the rows above the
        // mark are this operation's own emits. A replay committed nothing.
        let emitted: EmittedReport | undefined;
        if (emittedMark !== null && !replayed) {
          const q = emittedSinceQuery(emittedMark, EMITTED_REPORT_CAP);
          emitted = withTransitions(emittedReportOf(this.sql.exec(q.sql, ...q.params).toArray()), signals.transitions);
        }
        if (!replayed) await this.settleCommitted(tenantId, scopeId, liveSince, this.invocationId);
        // After the tail, so an exported type a consumer emitted in it counts too.
        const exported = exportMark !== null && !replayed ? this.exportedSince(exportTypes, exportMark) : 0;
        return {
          result,
          // K-69: plus the intent this instance's wake wrote, once, so the router kicks its drain.
          platformRequests: signals.platformRequests + this.takeReconcileAsk(),
          // #1705 PR 2: the coordinator fires `onExportedEvents` from this. Omitted at 0, so
          // the envelope of a deployment that exports nothing is byte-for-byte what it was.
          ...(exported > 0 ? { exported } : {}),
          ...(emitted ? { emitted } : {}),
          // A replay carries the runs its recording holds: the original call's, never a new one.
          ...(jobsStarted && jobsStarted.length > 0 && invokeOptions?.onProcessStarted !== undefined ? { jobsStarted } : {}),
          ...(impersonation ? { impersonation: { honoured: true } } : {}),
          // #3161: the same, for a delegated person's ceiling.
          ...(delegation !== undefined ? { delegation: { honoured: true } } : {}),
          // #1672: the acknowledgement the coordinator's skew check reads — see `invoke`.
          ...(capabilitySession !== undefined ? { capability: { honoured: true } } : {}),
          // #1706: the same, for the peer door.
          ...(verticalCaller !== undefined ? { vertical: { honoured: true } } : {}),
          // #1834: the same, for the system door's instance pin.
          ...(systemDoorInstance !== undefined ? { systemDoor: { honoured: true } } : {}),
          // The acknowledgement the coordinator's skew check reads (#116), on the
          // same reasoning as `ifMatchChecked` below and with a sharper failure: a
          // DO too old to know about keys would EXECUTE THE OPERATION AGAIN and
          // return 200, which is the duplicate the header was sent to prevent.
          ...(idempotencyKey !== undefined
            ? { idempotency: { keyHonoured: true, replayed } }
            : {}),
          // The acknowledgement the coordinator's skew check reads. Present only
          // for a guarded operation, so an unguarded one costs nothing.
          ...(guardedRef
            ? {
                concurrency: {
                  version: committedVersion,
                  ifMatchChecked: invokeOptions?.ifMatch !== undefined,
                },
              }
            : {}),
        };
        } finally {
          // Cleared on BOTH paths. The DO outlives the request, so a value left set here
          // is read by whatever runs next — an alarm-driven drain, a consumer retry —
          // and stamps its events with a call they had nothing to do with. A wrong
          // recorded fact, which is worse than the honest NULL this column uses.
          this.invocationId = null;
          this.traceId = null;
          this.logTally = null;
          this.jobsStarted = null;
          this.queued = false;
        }
      });
    }

    // -- live reads (#938): the subscription half of the change feed ------------
    // The ONLY part of this DO addressed as a fetch target rather than over RPC, and
    // only because a WebSocket cannot cross RPC — a socket is not serializable, so the
    // one way to hand one back is a `Response` carrying a `webSocket`. Everything the
    // coordinator asserts on the way in is named in `live-reads.ts`, shared with
    // `host.ts` so the two ends cannot drift.

    /**
     * Accept a subscription to this scope's changes.
     *
     * The coordinator has already decided that this connection can carry a push at all
     * (the O2O check) and WHO is asking. What is decided here is nothing about
     * authority: a subscription is not an authorization, and accepting one grants the
     * subscriber no read it did not already have. Every frame is checked on its way
     * out, individually, against the tuple state at that moment — so a grant revoked
     * while the socket is open stops the frames it used to allow, which a
     * subscription-time check would not.
     *
     * **This adds no authority to a holder of the stub, and the question is worth
     * answering rather than leaving to be asked.** Being a public method, anything with
     * the `SCOPE` binding can call it and assert whatever principal it likes in the
     * headers. That is already true of `invoke`, which takes the principal as an
     * argument and acts on it: a stub is the key to the scope, which is precisely why
     * the router is not given one. The trust boundary is who holds the binding, not
     * what this method checks — and what it does NOT do is let a stub-holder read
     * anything the asserted principal could not, because the filter downstream re-checks
     * that principal against every frame.
     */
    /**
     * Who may subscribe, decided once for both runtimes (Track B): the scope as an object accepts
     * the socket itself (`fetch`), a facet answers its supervisor (`liveAdmit`). Every check that
     * guards the handshake is here, so neither door can drift from the other.
     */
    private async admitLive(
      request: Request,
    ): Promise<Response | { subscriber: { principal: PrincipalId; tenantId: TenantId; scopeId: ScopeId }; within?: LiveWithin; expiresAt?: string }> {
      const url = new URL(request.url);
      if (url.pathname !== LIVE_SUBSCRIBE_PATH) {
        // The DO has exactly one fetch surface. Anything else reaching here is a
        // coordinator bug, and a 404 says so without guessing at an intent.
        return liveRefusalStatus(404, 'this scope has no such surface');
      }
      if (!isUpgradeRequest(request)) {
        return liveRefusalStatus(426, 'live reads are a WebSocket surface', 'not-an-upgrade');
      }
      const principal = request.headers.get(LIVE_PRINCIPAL_HEADER);
      const tenantId = request.headers.get(LIVE_TENANT_HEADER);
      const scopeId = request.headers.get(LIVE_SCOPE_HEADER);
      if (!principal || !tenantId || !scopeId) {
        // Fail closed and loudly. An unnamed subscriber is one whose permissions
        // cannot be evaluated, and the only safe thing to do with a channel we cannot
        // filter is to refuse to open it. 500, not 400: the caller is the coordinator
        // in this same package, so a missing assertion is OUR bug, not the client's.
        return liveRefusal('internal', 'live reads require an asserted principal, tenant and scope');
      }
      // A narrowing the coordinator sent but this end cannot read is refused, never
      // dropped: dropping it would open the whole scope's feed — to a vouched
      // subscriber, one the principal's check was never going to filter (#1853).
      const withinHeader = request.headers.get(LIVE_WITHIN_HEADER);
      const within = withinHeader === null ? undefined : decodeLiveWithin(withinHeader);
      if (withinHeader !== null && !within) {
        return liveRefusal('internal', 'live reads: unreadable within narrowing');
      }
      // The same for an expiry: dropping it would keep the socket open past its session.
      const expiresHeader = request.headers.get(LIVE_EXPIRES_HEADER);
      const expiresAt = expiresHeader === null ? undefined : liveInstant(expiresHeader);
      if (expiresHeader !== null && !expiresAt) {
        return liveRefusal('internal', 'live reads: unreadable expiry');
      }
      // A subscriber arriving before the scope's migrations have run would be told
      // about events against a schema it cannot read back through. Same gate every
      // other entry point takes, for the same reason.
      await this.ensureMigrations();
      // `.parse`, not a cast: these three arrived as header strings, and the branded
      // ids are what every check downstream is keyed on. A malformed one would
      // otherwise be carried all the way to a `ctx.check` that quietly matches nothing —
      // which reads as "this subscriber may see nothing" and is indistinguishable from
      // a correct denial. Refused here instead, where it is still one subscriber's
      // problem. Throwing is right: the coordinator built this request.
      const subscriber = {
        principal: principalId.parse(principal),
        tenantId: tenantIdOf.parse(tenantId),
        scopeId: scopeIdOf.parse(scopeId),
      };
      // A checked root (#938) is gated here as well as on every pass: a subscriber who may
      // not watch it gets no socket at all, so its client meets a refusal rather than a
      // feed that would close on the first thing it had to say. A session already over is
      // refused the same way.
      const expired = expiresAt !== undefined && expiresAt <= new Date().toISOString();
      if (
        expired ||
        (within?.checked !== undefined && !(await this.mayWatchRoot(() => this.liveContext(subscriber), within)))
      ) {
        return liveRefusal('forbidden', 'live reads: the subscriber may not watch this root', 'forbidden');
      }
      return { subscriber, ...(within ? { within } : {}), ...(expiresAt ? { expiresAt } : {}) };
    }

    async fetch(request: Request): Promise<Response> {
      if (new URL(request.url).pathname === READS_SOCKET_PATH) return this.acceptReadsSocket(request);
      const admitted = await this.admitLive(request);
      if (admitted instanceof Response) return admitted;
      const { subscriber, within, expiresAt } = admitted;

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      /**
       * At most `LIVE_SOCKETS_PER_PRINCIPAL` sockets per principal on this scope (#938):
       * each is work on every post-commit pass. The extra one is accepted and closed at
       * once with `4429`, rather than refused with a status, because a browser never sees
       * a failed handshake's status — only a close code, which the client reads as "poll
       * and stop asking". Not hibernated, so it never joins the roster the fan-out walks.
       *
       * Counted over the sockets still live: one whose session has ended is closed here
       * first, so sockets that expired on an idle scope never hold a fresh session out.
       */
      const held = this.reapExpiredLive().filter((s) => s.principal === subscriber.principal).length;
      if (held >= LIVE_SOCKETS_PER_PRINCIPAL) {
        server.accept();
        server.close(LIVE_CLOSE.tooMany, 'too many live subscriptions for this principal; poll instead');
        return new Response(null, { status: 101, webSocket: client });
      }
      // HIBERNATABLE, not `server.accept()`. A scope with a watcher open would
      // otherwise be pinned in memory for as long as somebody has a tab open, which is
      // the cost model inverted: a support desk being WATCHED is the normal state.
      // Hibernation also fixes the worse half — an in-memory roster does not survive
      // eviction, so the socket would stay open and silently stop receiving, which is
      // indistinguishable from a quiet scope.
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({
        ...subscriber,
        since: new Date().toISOString(),
        ...(within ? { within } : {}),
        ...(expiresAt ? { expiresAt } : {}),
      } satisfies LiveSubscription);
      if (expiresAt) await this.armLiveExpiry();
      return new Response(null, { status: 101, webSocket: client });
    }

    /**
     * Close every live socket whose session has ended (`1008`), and return the
     * subscriptions still open (#938). Reads only the sockets' own attachments, never the
     * database, so it is as cheap on a scope nobody writes to as on a busy one.
     */
    private reapExpiredLive(now = new Date().toISOString()): LiveSubscription[] {
      const live: LiveSubscription[] = [];
      for (const ws of this.ctx.getWebSockets()) {
        let s: LiveSubscription | null = null;
        try {
          s = readSubscription(ws.deserializeAttachment());
        } catch {
          s = null;
        }
        if (!s) continue;
        if (s.expiresAt !== undefined && s.expiresAt <= now) {
          closeSessionEnded(ws);
          continue;
        }
        live.push(s);
      }
      return live;
    }

    /**
     * Arm the scope's alarm for the earliest session end among its live sockets (#938), so
     * an expired socket is closed on a scope nobody writes to — the fan-out closes them
     * too, but only on a pass, and an idle scope has none.
     *
     * Only ever moved EARLIER: an alarm already set before that instant is kept, and the
     * handler re-arms for whatever is next. Re-arming on a close is not needed: an alarm
     * that finds the socket already gone simply arms for the next one, or for nothing.
     *
     * The live reaper is this DO's only alarm use. A second one must share `alarm()` and
     * this "earliest wins" rule, not call `setAlarm` on its own. The alarm makes workerd
     * keep a `_cf_METADATA` table in the scope's SQLite; every table walk here skips the
     * runtime's own tables (`isRuntimeTable`) for that reason (`exportDump`, `importDump`, `introspectTables`).
     */
    private async armLiveExpiry(): Promise<void> {
      let earliest: string | undefined;
      for (const s of this.reapExpiredLive()) {
        if (s.expiresAt !== undefined && (earliest === undefined || s.expiresAt < earliest)) earliest = s.expiresAt;
      }
      if (earliest === undefined) return;
      await this.armAlarmBy(Date.parse(earliest));
    }

    /** The one alarm, moved only earlier: every user of it arms through here (#938, K-69). */
    /** K-69: whether an arm since the last pass's answer repaired a lost or late alarm (`OVERDUE_SEEN_KEY`); taken once. */
    private takeOverdueSeen(): boolean {
      if (runtime === 'facet' || this.ctx.storage.kv.get(OVERDUE_SEEN_KEY) === undefined) return false;
      this.ctx.storage.kv.delete(OVERDUE_SEEN_KEY);
      return true;
    }

    /** K-69: whether the alarm's own last run began at or after `at`, so met the work due then (`metAt`). */
    private async alarmMet(at: number): Promise<boolean> {
      const metAt = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))?.metAt;
      return metAt !== undefined && metAt >= at;
    }

    private async armAlarmBy(at: number, byPass = false): Promise<void> {
      if (runtime === 'facet') {
        // Track B: a facet has no alarm of its own. The supervisor reads this back with the call's
        // answer and arms its own, earliest wins, as below.
        if (this.#facetWakeAt === null || this.#facetWakeAt > at) this.#facetWakeAt = at;
        return;
      }
      const current = await this.ctx.storage.getAlarm();
      // K-69: a pass arming for work due now that the alarm does not cover (unset while no run is in
      // progress, or set well after it): a lost or late alarm, which this arm repairs. Noted until a
      // pass's answer takes it, so its sweeper sees what it rescued. Only a pass's arms are judged, and
      // passed as an argument rather than read off the object: a pass's calls interleave with the
      // alarm's own run, which arms for what it leaves due.
      // Set later is not late where the alarm's own run already met this work and chose to wait (`metAt`).
      let stuck = false;
      if (byPass && at <= Date.now() + OVERDUE_SLACK_MS) {
        // An alarm set well in the past with no run of it in progress never fired: late as well.
        stuck = current !== null && current < Date.now() - OVERDUE_SLACK_MS;
        const missing = current === null || stuck ? this.#alarmRuns === 0 : current > at + OVERDUE_SLACK_MS && !(await this.alarmMet(at));
        stuck &&= missing;
        if (missing) this.ctx.storage.kv.put(OVERDUE_SEEN_KEY, Date.now());
      }
      // A stuck one is set again, as an unset one is: either way the alarm is then due now, so the visit
      // re-arms what it found lost. A pass's arm only, so a scope with every due switch off never gets here.
      if (current === null || current > at || stuck) await this.ctx.storage.setAlarm(at);
    }

    /**
     * The scope's alarm, shared by its users: the live reaper (#938) closes what has expired, the
     * scope's wake (K-69, `scope-wake.ts`) asks for the drains its pending work is waiting on, the
     * broker handoff retries (K-74), and the purge alarm (#3540) asks for the purges its bins have
     * made due. Each re-arms for what it has next, earliest wins.
     */
    async alarm(): Promise<void> {
      // Track B (`scope-facet-move.ts`): an object whose scope a facet serves does no work of its
      // own, and a move registered on this scope runs first, on this wake.
      // Only in an app that binds the supervisor class beside this one: everywhere else, unchanged.
      if (runtime === 'object' && this.env.SCOPE_SUPERVISED && (await this.facetMoveOnWake())) return;
      this.#alarmRuns++;
      try {
        await this.armLiveExpiry();
        await this.runScopeWake();
        await this.retryHandoff();
        await this.runPurgeAlarm();
        // Last, so it sees what the others armed and asks no wake of its own if one is due within a day.
        await this.runOutboxPruneAlarm();
      } finally {
        this.#alarmRuns--;
      }
    }

    // -- Track B: the facet's doors for its supervisor (`defineScopeFacet`) ---------------

    /** A facet-only door refuses on the scope as an object: there, nothing supervises it. */
    private assertFacet(door: string): void {
      if (runtime !== 'facet') {
        throw new Error(`scope: '${door}' is a facet's door for its supervisor, and this scope runs as an object`);
      }
    }

    /** Track B: the tenant this facet's scope was provisioned for, read once it is known. */
    private facetTenant(): string | null {
      return (this.#facetTenant ??= this.provisionedFor());
    }

    /**
     * Track B: one call from the supervisor, by name, with the wake the call asked for and the
     * scope's tenant beside its value. The supervisor arms its own alarm from the first and names
     * the facet's isolate from the second. What it forwards is the supervisor's decision; here, the
     * same written surface is checked again (#3466): the alarm, the admission, the class's listed RPC
     * methods (`SCOPE_RPC_METHODS`), and a method a subclass adds below this class (a fixture's
     * probe, forwarded only when the supervisor is told to). Never one of this class's private
     * helpers, which are functions on the prototype all the same.
     *
     * A call that throws carries no wake: the supervisor keeps the alarm it armed before the call,
     * and the wake stays here for the next call to carry.
     */
    async supervisedCall(method: string, args: unknown[], platform?: ScopePlatformCall, routedUnder?: number): Promise<SupervisedReply> {
      this.assertFacet('supervisedCall');
      // A caller that remembered this facet as the scope's (`servingScopeStub`): a seal or a load since
      // the route moved here was admitted under a later token, whether or not the route came back.
      if (routedUnder !== undefined && routedUnder !== this.admittedTransitionFence()) return { value: undefined, wakeAt: null, tenant: this.facetTenant(), moved: true };
      const callable =
        method === 'alarm' ||
        method === 'liveAdmit' ||
        method === 'readsAdmit' ||
        (typeof method === 'string' && (SCOPE_RPC.has(method) || addedBelow(this, method, ScopeDO.prototype)));
      const fn = callable ? (this as unknown as Record<string, unknown>)[method] : undefined;
      if (typeof fn !== 'function') throw new Error(noForwardedMethod(String(method)));
      // #3466: the platform this call carries, live for exactly as long as the call is inside.
      const live = platform && typeof platform === 'object' ? platform : null;
      const value: unknown = await this.#asPlatformCall(live, async () =>
        (fn as (...a: unknown[]) => unknown).apply(this, Array.isArray(args) ? args : []),
      );
      const wakeAt = this.#facetWakeAt;
      this.#facetWakeAt = null;
      return { value, wakeAt, tenant: this.facetTenant(), ...(live?.switches.readSignals === true ? { writes: this.facetWriteMark() } : {}) };
    }

    /** #4361 row 9: which writes this facet has seen, as its supervisor compares them (`SupervisedReply.writes`). */
    private facetWriteMark(): string {
      return `${this.facetStart}:${this.facetWrites}`;
    }

    /**
     * Track B: may this request subscribe? The same checks as the object's own handshake
     * (`admitLive`). Admitted, the subscription to hold and the outbox's mark to start from, so a
     * socket hears every change that commits after it was let in. The supervisor accepts the socket.
     */
    async liveAdmit(asked: LiveAdmitRequest): Promise<LiveAdmission> {
      this.assertFacet('liveAdmit');
      const admitted = await this.admitLive(new Request(asked.url, { headers: asked.headers }));
      if (admitted instanceof Response) {
        return { admitted: false, status: admitted.status, headers: [...admitted.headers], body: await admitted.text() };
      }
      const mark =
        (this.sql.exec('SELECT MAX(id) AS id FROM _substrat_outbox').toArray()[0] as { id: string | null } | undefined)
          ?.id ?? '';
      const subscription: LiveSubscription = {
        ...admitted.subscriber,
        since: new Date().toISOString(),
        ...(admitted.within ? { within: admitted.within } : {}),
        ...(admitted.expiresAt ? { expiresAt: admitted.expiresAt } : {}),
      };
      return { admitted: true, subscription: { ...subscription }, cursor: mark };
    }

    /**
     * Track B: what each of the supervisor's sockets is owed since its own cursor, decided by the
     * same pass the object runs (`fanOutLiveTo`), sent back through `handle`. Strict: a socket's
     * cursor passes only rows decided for it, so a change committed while the supervisor was
     * resetting, hibernating or between passes is decided on the next pass, never skipped. A frame
     * may go out twice (a push lost after its send); the client reads a push as a hint to re-read,
     * so a duplicate costs a read and a gap would cost a stale screen.
     */
    async liveCatchUp(sockets: SupervisedLiveSocket[], handle: LiveSocketsHandle, platform?: ScopePlatformCall): Promise<LiveCatchUp> {
      this.assertFacet('liveCatchUp');
      // The pass checks each socket as a call would, so it carries what a call carries (the directory
      // a check reads, owner decision 2026-12-08), live for exactly as long as the pass runs.
      const live = platform && typeof platform === 'object' ? platform : null;
      return this.#asPlatformCall(live, () => this.liveCatchUpPass(sockets, handle));
    }

    /** `liveCatchUp`'s pass, with what the supervisor passed for it already in place. */
    private async liveCatchUpPass(sockets: SupervisedLiveSocket[], handle: LiveSocketsHandle): Promise<LiveCatchUp> {
      const cursors: Record<string, string> = {};
      let behind = false;
      const held = this.facetTenant();
      const groups = new Map<string, { tenantId: TenantId; scopeId: ScopeId; targets: (LiveTarget & { sid: string })[] }>();
      for (const socket of sockets) {
        cursors[socket.sid] = socket.cursor;
        const subscription = readSubscription(socket.attachment);
        // Unnamed, or named for another tenant than the scope's own: never fed (the pass skips the
        // first itself; the second is refused here, where the scope's own receipt is at hand).
        if (!subscription || (held !== null && subscription.tenantId !== held)) continue;
        const key = `${subscription.tenantId}\n${subscription.scopeId}`;
        let group = groups.get(key);
        if (!group) groups.set(key, (group = { tenantId: subscription.tenantId, scopeId: subscription.scopeId, targets: [] }));
        const { sid } = socket;
        group.targets.push({
          sid,
          since: socket.cursor,
          cursor: socket.cursor,
          strict: true,
          deserializeAttachment: () => socket.attachment,
          // Not awaited: the call is issued in order on the stub as the pass decides, which is what
          // keeps no await between a decision and its send. A failure is the socket's, and the
          // supervisor's next pass, or the client's reconnect from its cursor, covers it.
          send: (frame) => void Promise.resolve(handle.liveSend(sid, frame)).catch(() => undefined),
          close: (code, reason) => void Promise.resolve(handle.liveClose(sid, code, reason)).catch(() => undefined),
        });
      }
      for (const group of groups.values()) {
        const pass = await this.fanOutLiveTo(group.targets, group.tenantId, group.scopeId);
        behind ||= pass.behind;
        for (const t of group.targets) cursors[t.sid] = t.cursor;
      }
      return { cursors, behind };
    }

    /**
     * #4361 row 9: may this request open a signal socket? The object's own checks (`admitReads`),
     * forwarded like any call, so it carries the switch. Admitted, the state the supervisor keeps with
     * the socket it accepts, and how many one person may hold.
     */
    async readsAdmit(asked: LiveAdmitRequest): Promise<ReadsAdmission> {
      this.assertFacet('readsAdmit');
      const admitted = await this.admitReads(new Request(asked.url, { headers: asked.headers }));
      if (admitted instanceof Response) {
        return { admitted: false, status: admitted.status, headers: [...admitted.headers], body: await admitted.text() };
      }
      return { admitted: true, state: admitted, perPerson: this.readSignalLimits.socketsPerPerson, passMs: this.signals.passDelay() };
    }

    /**
     * #4361 row 9: one message on a socket the supervisor holds, decided as the object decides its own
     * (`ReadSignalSession.apply`). The frames, the state to keep and any close come back for the supervisor to
     * apply; a `ping` never reaches here.
     */
    async readsMessage(held: SupervisedReadsSocket, message: string, platform?: ScopePlatformCall): Promise<ReadsMessageAnswer> {
      this.assertFacet('readsMessage');
      const live = platform && typeof platform === 'object' ? platform : null;
      return this.#asPlatformCall(live, async () => {
        const turn = heldTurn();
        let pass = false;
        await this.signals.work(async () => {
          const signal = this.signals.read(message);
          if ('code' in signal) turn.close = { code: signal.code, reason: signal.reason };
          else pass = await this.signals.apply(this.heldSocket(held, turn), signal);
        });
        return { ...turnOf(turn), pass, passMs: this.signals.passDelay() };
      });
    }

    /**
     * #4361 row 9: one pass over every socket the supervisor holds (`ReadSignalSession.passOver`), with `since`, the
     * time the supervisor first saw a write it has not passed. Each socket's turn comes back, and the
     * facet's write mark at the start, which the supervisor compares later replies with.
     */
    async readsPass(held: SupervisedReadsSocket[], since: number | null, platform?: ScopePlatformCall): Promise<ReadsPassAnswer> {
      this.assertFacet('readsPass');
      const live = platform && typeof platform === 'object' ? platform : null;
      return this.#asPlatformCall(live, async () => {
        const writes = this.facetWriteMark();
        const turns = new Map(held.map((h) => [h.sid, heldTurn()] as const));
        // A socket the supervisor no longer holds keeps nothing here.
        for (const sid of this.heldWatchTables.keys()) if (!turns.has(sid)) this.heldWatchTables.delete(sid);
        let again = false;
        await this.signals.work(async () => {
          again = await this.signals.passOver(held.map((h) => this.heldSocket(h, turns.get(h.sid)!)), since);
        });
        return { turns: Object.fromEntries([...turns].map(([sid, turn]) => [sid, turnOf(turn)])), writes, again, passMs: this.signals.passDelay() };
      });
    }

    /**
     * #3466: the platform switches this scope runs under. As an object, its own env, exactly as it
     * always read them. As a facet, whose env is empty, what the supervised call inside carries
     * (`ScopePlatformCall`), and off with none inside. Every read of a platform switch goes here.
     */
    private platformSwitches(): ScopePlatformSwitches {
      if (runtime === 'facet') {
        return this.#currentPlatformCall()?.switches ?? { broker: false, sweeper: false, wake: false };
      }
      const env = this.env;
      return {
        broker: env.SUBSTRAT_DELIVERY_BROKER !== undefined,
        ...(env.SUBSTRAT_DELIVERY_HANDOFF !== undefined ? { deliveryHandoff: env.SUBSTRAT_DELIVERY_HANDOFF } : {}),
        ...(env.SUBSTRAT_PURGE_DUE !== undefined ? { purgeDue: env.SUBSTRAT_PURGE_DUE } : {}),
        ...(env.SUBSTRAT_CADENCE_DUE !== undefined ? { cadenceDue: env.SUBSTRAT_CADENCE_DUE } : {}),
        ...(env.SUBSTRAT_EXECUTOR_FIRST_DUE !== undefined ? { executorFirstDue: env.SUBSTRAT_EXECUTOR_FIRST_DUE } : {}),
        ...(env.SUBSTRAT_PASS_RECORDS !== undefined ? { passRecords: env.SUBSTRAT_PASS_RECORDS } : {}),
        ...(env.SUBSTRAT_INTENT_CAPS !== undefined ? { intentCaps: env.SUBSTRAT_INTENT_CAPS } : {}),
        sweeper: env.SWEEPER !== undefined,
        wake: scopePromptOf(env) !== null,
      };
    }

    /**
     * B18 (K-74, owner decision 2026-12-08): whether this scope's pending-intent caps give way, so
     * it refuses at nothing (the drain reads in pages, #4183):
     * the switch on (`SUBSTRAT_INTENT_CAPS`), the platform's broker bound, which the uploader binds only
     * for a version whose recorded `platformBroker` says so, and the control plane's last word to this
     * scope `live` for production's broker. Read from what this object holds, never from a new flag.
     */
    private intentCapsLifted(): boolean {
      const switches = this.platformSwitches();
      const seen = this.#deliveryModeSeen ?? null;
      return intentCapsLifted({
        switched: switches.intentCaps === INTENT_CAPS_BROKER,
        broker: switches.broker,
        mode: seen?.mode ?? null,
        environment: seen?.environment ?? null,
      });
    }

    /** B18: keep what `DELIVERY_MODE_KEY` now holds, for {@link intentCapsLifted}. */
    private noteDeliveryMode(state: DeliveryModeState | null): void {
      this.#deliveryModeSeen = state ? { mode: state.mode, environment: state.environment ?? null } : null;
    }

    /** B18: the first read of `DELIVERY_MODE_KEY`, unless a write already set it. A failed read keeps the caps. */
    private async loadDeliveryModeSeen(): Promise<void> {
      if (this.#deliveryModeSeen !== undefined) return;
      try {
        const state = (await this.ctx.storage.get<DeliveryModeState>(DELIVERY_MODE_KEY)) ?? null;
        if (this.#deliveryModeSeen === undefined) this.noteDeliveryMode(state);
      } catch (err) {
        console.error('substrat: delivery mode unread; the intent caps stay', err);
      }
    }

    /**
     * #3466: a supervised call (or catch-up pass) now inside: what it carries is live until it leaves,
     * and the counts made while none was inside go with it, or are dropped if it does not count.
     */
    private enterPlatformCall(live: ScopePlatformCall): void {
      this.#platformCalls.push(live);
      const pending = this.#scopeWorkPending.splice(0);
      for (const count of pending) this.sendScopeWork(live, count);
    }

    /** #3316, #3466: a facet's meter's sink. The call inside takes the count; with none, it waits. */
    private facetScopeWork(count: ScopeWorkCount): void {
      const live = this.#currentPlatformCall();
      if (live) this.sendScopeWork(live, count);
      else if (this.#scopeWorkPending.length < SCOPE_WORK_PENDING_CAP) this.#scopeWorkPending.push(count);
    }

    /** Hand one count to the supervisor, when the call counts. A failure never fails the work it counts. */
    private sendScopeWork(live: ScopePlatformCall, count: ScopeWorkCount): void {
      if (live.switches.scopeWork !== true || !live.handle) return;
      try {
        void Promise.resolve(live.handle.scopeWork(count)).catch(() => undefined);
      } catch {
        // A handle already disposed: the count is lost, as a refused point is.
      }
    }

    /** #3466: the supervisor's handle for the call inside, when its switches reach out. A facet's only reach. */
    private platformHandle() {
      return runtime === 'facet' ? (this.#currentPlatformCall()?.handle ?? null) : null;
    }

    /**
     * #3540, #3466: ask the sweeper to run this scope's due work (`runScopeDue`) or purges. As an
     * object, through its own `SWEEPER`; as a facet, through its supervisor, which holds the binding
     * and names the pair it pinned.
     */
    private async sweepVia(tenantId: TenantId, scopeId: ScopeId, schedules: boolean): Promise<ScopePurgeAnswer> {
      if (runtime === 'facet') {
        const handle = this.platformHandle();
        if (!handle) throw new Error('scope facet: no sweeper reaches this call');
        return handle.sweep(tenantId, scopeId, schedules);
      }
      const sweeper = this.env.SWEEPER!;
      const stub = sweeper.get(sweeper.idFromName(SCOPE_SWEEPER_NAME)) as unknown as {
        runScopePurges(tenantId: TenantId, scopeId: ScopeId): Promise<ScopePurgeAnswer>;
        runScopeDue(tenantId: TenantId, scopeId: ScopeId): Promise<ScopePurgeAnswer>;
      };
      return schedules ? stub.runScopeDue(tenantId, scopeId) : stub.runScopePurges(tenantId, scopeId);
    }

    /**
     * #3540: whether this scope's purges are due by event: the switch is `event`, a sweeper is bound
     * for the alarm to ask, and a registered module declares a purge horizon.
     */
    private purgeDueByEvent(): boolean {
      return this.dueByEventSwitched() && this.purgeSchedules.size > 0;
    }

    /** #3540: the switch is `event` and a sweeper is bound for the alarm to ask. */
    private dueByEventSwitched(): boolean {
      const switches = this.platformSwitches();
      return switches.purgeDue === PURGE_DUE_BY_EVENT && switches.sweeper;
    }

    /** K-69 (#3540): whether the alarm runs this scope's ordinary schedules too (`SUBSTRAT_CADENCE_DUE`). */
    private cadenceDueByAlarm(): boolean {
      return this.cadenceSchedules.size > 0 && this.platformSwitches().cadenceDue === CADENCE_DUE_BY_ALARM && this.dueByEventSwitched();
    }

    /**
     * #3540: whether a commit here can make something due: the switch, and a purge horizon, a
     * `due: 'event'` schedule or a job among the registered modules.
     */
    private commitMakesDue(): boolean {
      return this.dueByEventSwitched() && (this.purgeSchedules.size > 0 || this.dueSchedules.size > 0 || this.declaredJobs.size > 0);
    }

    /** #3540: whether this scope's alarm has any due work to run: what a commit can make due, or a cadence. */
    private dueAlarmApplies(): boolean {
      return this.commitMakesDue() || this.cadenceDueByAlarm();
    }

    /**
     * K-69 (#3540): what is running this scope's scheduled work now, for its scope-work points: its
     * own due alarm (`due`), or a fixed cadence (`cadence`): a sweeper's pass, or the alarm when only
     * a schedule's cadence asked for the run. Null where no due
     * alarm can run here, so a point is stamped only where the two can differ; without one, all of it
     * is the cadence's. Read when an entry starts, so a pass's call that lands on this object while
     * its alarm runs counts as `due`. Never throws: a count must not fail the work it counts.
     */
    private scopeWorkTrigger(): ScopeWorkTrigger | null {
      try {
        if (!this.dueAlarmApplies()) return null;
        return this.#purgeAlarmRunning && !this.#alarmByCadence ? 'due' : 'cadence';
      } catch {
        return null;
      }
    }

    /** #3540: when this scope's purges are next due, read from its own rows (`purgeDueAt`). */
    private purgeDueAtNow(now: number): number | null {
      const schedules = [...this.purgeSchedules].map(([operation, s]) => ({ operation, entityType: s.entityType, everyMinutes: s.everyMinutes }));
      return purgeDueAt(doSpineSql(this.sql), this.statePlans, schedules, now);
    }

    /**
     * #3540: when anything here is next due by event — the purges, and, once a pass has said its
     * sweeper takes `runScopeDue` (`schedules`), the `due: 'event'` schedules that have run under
     * that form (`scheduleDueAt`). Earliest wins.
     */
    private dueAtNow(
      now: number,
      schedules: boolean,
      retries = false,
      freshness: Readonly<Record<string, number>> | null = null,
      firstAttempts: Readonly<Record<string, string>> | null = null,
      /** K-69, K-74: while it backs off, only the first attempts newer than the ones it backs off from. */
      firstAfter: string | null = null,
    ): number | null {
      const purges = this.purgeDueByEvent() ? this.purgeDueAtNow(now) : null;
      const events = schedules && this.dueSchedules.size > 0 ? scheduleDueAt(doSpineSql(this.sql), this.dueSchedules.values()) : null;
      // D-85: a declared job's live runs, on the same condition as the schedules: the due work the
      // alarm runs (`runScopeDueWork`) drives them only once a pass has said its sweeper takes it.
      const jobs = schedules ? jobRunDueAt(doSpineSql(this.sql), this.declaredJobs) : null;
      // K-69: the executor retries a pass left to the alarm (`retriesOnAlarm`). Read by the alarm's
      // own run only: a commit adds no retry, and `recordExecutorAttempt` arms the one it writes.
      const retried = retries ? this.executorRetryDueAt() : null;
      // K-69: the freshness records the alarm runs (`freshnessOnAlarm`), read by its own run only.
      const fresh = freshness !== null ? this.freshnessDueAt(now, freshness) : null;
      // K-69, K-74: the first attempts a pass left to the alarm (`firstAttemptsOnAlarm`), read by its own run only.
      const first = firstAttempts !== null ? this.firstAttemptDueAt(firstAttempts, null, firstAfter) : null;
      const due = [purges, events, jobs, retried, fresh, first].filter((at): at is number => at !== null);
      return due.length === 0 ? null : Math.min(...due);
    }

    /** K-69: when this scope's earliest executor retry is due, in epoch milliseconds, or null for none. */
    private executorRetryDueAt(): number | null {
      const row = this.sql
        .exec(
          `SELECT next_attempt_at AS at FROM _substrat_deliveries
            WHERE next_attempt_at IS NOT NULL AND consumer_module LIKE 'executor:%'
            ORDER BY next_attempt_at LIMIT 1`,
        )
        .toArray()[0] as { at: string | null } | undefined;
      return row?.at ? Date.parse(row.at) : null;
    }

    /**
     * K-69: whether the alarm drains this scope's executor retries. The pass must have left them here
     * (`retries`, which only a pass writes), and left its due work to the alarm (`passDefers`); the
     * deployment must put that work on the alarm (`SUBSTRAT_CADENCE_DUE`), and the bundle must give
     * the alarm the vertical's own host, since the drain runs the executors the host registers. Any
     * one missing, the pass drains every retry, as before: turning the switch off is the rollback.
     */
    private retriesOnAlarm(state: PurgeAlarmState | null): boolean {
      return state?.retries === true && this.alarmTakesPassWork(state);
    }

    /** K-69, K-74: `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` on this script. */
    private executorFirstDueSwitched(): boolean {
      return this.platformSwitches().executorFirstDue === EXECUTOR_FIRST_DUE_BY_ALARM;
    }

    /**
     * K-69, K-74: whether the alarm may make this scope's executor first attempts: it takes the retries
     * already (`retriesOnAlarm`, so every gate a retry has holds here too) and the script says so. The
     * pass's word is `firstAttempts` on top of this (`firstAttemptsOnAlarm`). Switching it off is the
     * rollback: the pass reads the first attempts again at its next drain.
     */
    private firstAttemptsMayBeAlarms(state: PurgeAlarmState | null): boolean {
      return this.executorFirstDueSwitched() && this.retriesOnAlarm(state);
    }

    /** K-69, K-74: the deliveries whose first attempts a pass left to the alarm, or null where it left none. */
    private firstAttemptsOnAlarm(state: PurgeAlarmState | null): Readonly<Record<string, string>> | null {
      return state?.firstAttempts !== undefined && this.firstAttemptsMayBeAlarms(state) ? state.firstAttempts : null;
    }

    /**
     * K-69, K-74: when the earliest first attempt of these deliveries falls to the alarm: its event's
     * time plus the grace its tail has, or null for none. `since` bounds the events read (a commit's
     * own, `noteFirstAttemptDue`); null reads them by the drain's bound (`executorWalks.firstAttemptEdge`): the last
     * day's, or all of them once a day, and an unbounded ask that walked them all and found none stamps
     * the walk as a drain's does.
     */
    private firstAttemptDueAt(pairs: Readonly<Record<string, string>>, since: string | null, after: string | null = null): number | null {
      let earliest: number | null = null;
      const now = Date.now();
      for (const [deliveryId, eventType] of Object.entries(pairs)) {
        const spine = doSpineSql(this.sql);
        // Bookkeeping: an unbounded ask that walked everything and found nothing stamps the walk.
        const oldest = this.revision.bookkeeping(() =>
          executorWalks.firstAttemptEdge(spine, executorWalks.inMeta(spine), deliveryId, eventType, { now, edge: 'oldest', since, after }),
        );
        const at = oldest ? Date.parse(oldest) + firstAttemptGraceMs : null;
        if (at !== null && (earliest === null || at < earliest)) earliest = at;
      }
      return earliest;
    }

    /** K-69, K-74: the newest event of these deliveries that has no delivery yet, or null for none; read by the drain's bound. */
    private firstAttemptNewest(pairs: Readonly<Record<string, string>>, dueBy: string | null = null): string | null {
      let newest: string | null = null;
      const now = Date.now();
      for (const [deliveryId, eventType] of Object.entries(pairs)) {
        const spine = doSpineSql(this.sql);
        const at = executorWalks.firstAttemptEdge(spine, executorWalks.inMeta(spine), deliveryId, eventType, { now, edge: 'newest', dueBy });
        if (at && (newest === null || at > newest)) newest = at;
      }
      return newest;
    }

    /**
     * K-69, K-74: a pass that left the retries to the alarm (`leavesExecutorRetries`) leaves this
     * delivery's first attempts too, where `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm`. The delivery is
     * remembered (`firstAttempts`), the alarm is armed for its earliest one past the grace, and the pass
     * reads none, so no first attempt is the pass's and the alarm's both. A no changes nothing.
     */
    private async leavesFirstAttempts(deliveryId: string, eventType: string): Promise<boolean> {
      const held = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null;
      if (!held || !this.firstAttemptsMayBeAlarms(held)) return false;
      const handedOver = held.firstAttempts?.[deliveryId] === eventType;
      if (!handedOver) {
        await this.ctx.storage.put(PURGE_ALARM_KEY, {
          ...held,
          firstAttempts: { ...(held.firstAttempts ?? {}), [deliveryId]: eventType },
        } satisfies PurgeAlarmState);
      }
      const at = this.firstAttemptDueAt({ [deliveryId]: eventType }, null);
      // K-69: judged only where the alarm held it already; a first handover is not a lost alarm.
      if (at !== null) await this.armAlarmBy(at, handedOver);
      return true;
    }

    /**
     * K-69, K-74: after a commit, where the alarm makes the first attempts, arm it for the events this
     * commit wrote, the grace after them: if the operation's tail is lost, the alarm makes them; if not,
     * the alarm finds nothing left. Reads only the last grace's events, on `(type, occurred_at)`. Never
     * fails the commit: the pass beside it still arms the alarm (`leavesFirstAttempts`).
     */
    private async noteFirstAttemptDue(): Promise<void> {
      if (runtime === 'facet' || !this.executorFirstDueSwitched()) return;
      try {
        const held = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null;
        const pairs = this.firstAttemptsOnAlarm(held);
        if (pairs === null || !this.dueAlarmApplies() || this.isCopyRead()) return;
        if (held?.firstBackoff) {
          // Backing off from a first attempt the drain could not make: a commit that wrote nothing
          // newer than what it saw adds no wake. One that did is a new intent, and waits for nothing.
          const newest = this.firstAttemptNewest(pairs);
          if (newest === null || newest <= held.firstBackoff.newest) return;
          const { firstBackoff: _cleared, ...rest } = held;
          await this.ctx.storage.put(PURGE_ALARM_KEY, rest satisfies PurgeAlarmState);
        }
        const at = this.firstAttemptDueAt(pairs, new Date(Date.now() - firstAttemptGraceMs).toISOString());
        if (at !== null) await this.armAlarmBy(at);
      } catch (err) {
        console.error('substrat: executor first attempt not armed after a commit; the next pass arms it', err);
      }
    }

    /** K-69: the condition `retries` and `freshness` share: the alarm runs the pass's due work, with the vertical's own host. */
    private alarmTakesPassWork(state: PurgeAlarmState | null): boolean {
      return (
        runtime !== 'facet' &&
        state?.passDefers === true &&
        this.cadenceDueByAlarm() &&
        typeof (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SCOPE_DUE_HOST_KEY)] === 'function' &&
        // K-69: the scope's own roster gate, so a pass keeps the retries, first attempts and checks it holds.
        !this.ownPathHeld()
      );
    }

    /** K-69: the windows the alarm judges freshness by, where a pass left the checks to it (`freshness`), else null. */
    private freshnessOnAlarm(state: PurgeAlarmState | null): Readonly<Record<string, number>> | null {
      return state?.freshness !== undefined && this.alarmTakesPassWork(state) ? state.freshness : null;
    }

    /** K-69: when a freshness record is next due under these windows (`freshnessNextDue`), or null for none. */
    private freshnessDueAt(now: number, windows: Readonly<Record<string, number>>): number | null {
      const probe = this.readFreshnessProbe(Object.keys(windows));
      let earliest: number | null = null;
      for (const [eventType, hours] of Object.entries(windows)) {
        const at = freshnessNextDue(probe[eventType]!, hours, now);
        if (earliest === null || at < earliest) earliest = at;
      }
      return earliest;
    }

    /**
     * K-69: `freshnessProbe` for a pass that leaves the checks to this scope's alarm, with the windows
     * its host judges by. The alarm takes them on `leavesExecutorRetries`'s terms: it runs the pass's due
     * work already, with the vertical's own host, under `SUBSTRAT_CADENCE_DUE`, and no wait is open on
     * it. Then the windows are remembered (`freshness`), the alarm is armed for the next record due, and
     * the answer says so; the pass records nothing. Otherwise the probe, and the pass judges as before.
     */
    async freshnessByAlarm(windows: Record<string, number>): Promise<
      | { byAlarm: true; overdue?: true }
      | { probe: Record<string, { observedAt: string | null; stateAt: string | null; stateOutcome: string | null }> }
    > {
      const probe = () => ({ probe: this.readFreshnessProbe(Object.keys(windows)) });
      if (runtime === 'facet' || !this.dueAlarmApplies() || this.isCopyRead()) return probe();
      const held = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null;
      if (!held || !this.alarmTakesPassWork(held)) return probe();
      if (held.notBefore !== undefined && held.notBefore > Date.now()) return probe();
      const handedOver = JSON.stringify(held.freshness) === JSON.stringify(windows);
      if (!handedOver) {
        await this.ctx.storage.put(PURGE_ALARM_KEY, { ...held, freshness: { ...windows } } satisfies PurgeAlarmState);
      }
      const at = this.freshnessDueAt(Date.now(), windows);
      if (at !== null) await this.armAlarmBy(at, handedOver);
      return { byAlarm: true, ...(this.takeOverdueSeen() ? { overdue: true as const } : {}) };
    }

    /**
     * K-69: after a commit, where the alarm runs the freshness checks, wake it if a type it last judged
     * other than `ok` may be fresh now: the commit may have emitted it, and the pass that noticed within
     * its interval no longer looks. One read of the scope's few freshness records otherwise. Never fails
     * the commit: the heartbeat records the verdict within the hour anyway.
     */
    private async noteFreshnessDue(): Promise<void> {
      if (runtime === 'facet' || !this.cadenceDueByAlarm()) return;
      try {
        const held = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null;
        const windows = this.freshnessOnAlarm(held);
        if (windows === null || !this.dueAlarmApplies() || this.isCopyRead()) return;
        const stale = this.sql
          .exec(
            `SELECT 1 FROM _substrat_schedule_state
              WHERE kind = 'freshness' AND last_status <> 'ok' AND schedule_op IN (SELECT value FROM json_each(?)) LIMIT 1`,
            JSON.stringify(Object.keys(windows).map((t) => `freshness:${t}`)),
          )
          .toArray();
        if (stale.length === 0) return;
        const at = this.freshnessDueAt(Date.now(), windows);
        if (at !== null) await this.armAlarmBy(at);
      } catch (err) {
        console.error('substrat: freshness not armed after a commit; its heartbeat records it', err);
      }
    }

    /**
     * K-69: whether a pass may leave this scope's executor retries to the scope's alarm, asked by its
     * drain (`pendingExecutorDeliveries`), which then reads first attempts only. Yes where the alarm runs the pass's
     * due work already (`passDefers`) with the vertical's own host, `SUBSTRAT_CADENCE_DUE` puts that
     * work on it, and no wait is open on the alarm (`notBefore`): the pass drains everything until
     * the wait ends, so no retry waits longer than it did. A yes is remembered (`retries`), and the
     * alarm is armed for the earliest retry. A no changes nothing.
     */
    private async leavesExecutorRetries(): Promise<boolean> {
      if (runtime === 'facet' || !this.dueAlarmApplies() || this.isCopyRead()) return false;
      const held = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null;
      if (!held || !this.retriesOnAlarm({ ...held, retries: true })) return false;
      if (held.notBefore !== undefined && held.notBefore > Date.now()) return false;
      if (!held.retries) await this.ctx.storage.put(PURGE_ALARM_KEY, { ...held, retries: true } satisfies PurgeAlarmState);
      const at = this.executorRetryDueAt();
      if (at !== null) await this.armAlarmBy(at, held.retries === true);
      return true;
    }

    /** K-69: a retry just written is the alarm's to run, where the pass left retries to it. */
    private async armExecutorRetry(at: number): Promise<void> {
      try {
        const held = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null;
        if (!this.retriesOnAlarm(held) || !this.dueAlarmApplies() || this.isCopyRead()) return;
        await this.armAlarmBy(at);
      } catch (err) {
        console.error('substrat: executor retry not armed on the scope alarm; the next pass arms it (leavesExecutorRetries)', err);
      }
    }

    /**
     * K-69 (#3540): when the alarm's next schedule timed by its cadence is due, or null. A `due: 'event'`
     * schedule that has run under that form is left out, since `dueAtNow` answers for it. So is every
     * schedule of a module whose grants are gone or switched off here: the door would refuse the run, and
     * the pass arms the alarm again once they are back.
     */
    private cadenceDueAtNow(now: number, schedules: boolean): number | null {
      if (!schedules || !this.cadenceDueByAlarm()) return null;
      const sql = doSpineSql(this.sql);
      const on = new Map<string, boolean>();
      let earliest: number | null = null;
      for (const schedule of this.cadenceSchedules.values()) {
        if (this.dueSchedules.has(schedule.operation) && readScheduleDue(sql, schedule).established) continue;
        if (!on.has(schedule.moduleId)) {
          on.set(schedule.moduleId, systemScheduleState(this.switchSql(), schedule.moduleId, new Date(now).toISOString()) === 'on');
        }
        if (!on.get(schedule.moduleId)) continue;
        const at = cadenceDueAt(sql, schedule, now);
        if (earliest === null || at < earliest) earliest = at;
      }
      return earliest;
    }

    /**
     * #3540: arm the scope's alarm for its earliest due work, and record the pair the alarm will ask
     * for. Never before the `notBefore` a run with no progress left. A copy arms nothing: a fork, a
     * snapshot or a preview runs no schedule. Answers whether anything is armed.
     *
     * `takesSchedules` is a pass saying its sweeper can take `runScopeDue` (`ScheduleTick.alarmRunsDue`);
     * it is remembered, and only from then on does the alarm cover the `due: 'event'` schedules, so a
     * scope whose sweeper predates that call never arms for work it would not run.
     *
     * `fromPass` is a pass leaving the work to the alarm (`deferrable`), remembered as `passDefers`:
     * from then on the alarm may run it itself rather than ask the sweeper.
     *
     * `cadenceAt` is when the schedule a pass just left to the alarm is due by its cadence, and ends a
     * wait a refused or failed run left (`untilPass`). A commit moves no cadence, so only the pass and
     * the alarm's own re-arm look at them.
     */
    private async armPurgeAlarm(tenantId: TenantId, scopeId: ScopeId, takesSchedules = false, fromPass = false, cadenceAt?: number): Promise<boolean> {
      if (!this.dueAlarmApplies() || this.isCopyRead() || this.ownPathHeld()) return false;
      const held = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null;
      const schedules = takesSchedules || held?.schedules === true;
      const samePair = held?.tenantId === tenantId && held.scopeId === scopeId;
      const defers = fromPass || (samePair && held?.passDefers === true);
      const at = earliestOf(this.dueAtNow(Date.now(), schedules), cadenceAt ?? null);
      const lifted = cadenceAt !== undefined && held?.untilPass === true;
      const notBefore = lifted ? undefined : held?.notBefore;
      if (at === null && !(takesSchedules && !held?.schedules)) return false;
      const handover = !held || !samePair || (schedules && !held.schedules) || (defers && !held.passDefers) || lifted;
      if (handover) {
        await this.ctx.storage.put(PURGE_ALARM_KEY, {
          tenantId,
          scopeId,
          ...(notBefore !== undefined && samePair ? { notBefore, ...(held?.untilPass ? { untilPass: true as const } : {}) } : {}),
          ...(schedules ? { schedules: true as const } : {}),
          ...(defers ? { passDefers: true as const } : {}),
          ...(samePair && held?.retries ? { retries: true as const } : {}),
          ...(samePair && held?.freshness ? { freshness: held.freshness } : {}),
          ...(samePair && held?.firstAttempts ? { firstAttempts: held.firstAttempts } : {}),
        } satisfies PurgeAlarmState);
      }
      if (at === null) return false;
      // K-69: a pass's arm is judged only where the alarm held this work already.
      await this.armAlarmBy(Math.max(at, notBefore ?? 0), fromPass && !handover);
      return true;
    }

    /**
     * #3540: after a commit, arm the alarm for what is now earliest: a row it binned, or a date it
     * wrote with `ctx.scheduleDue`. Never fails the commit it follows: an alarm not armed costs
     * latency, and the sweeper's pass re-arms it (the safety net).
     */
    private async notePurgeDue(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
      if (this.#purgeAlarmRunning) return;
      // K-69: a type this commit emitted may be fresh again, where the alarm runs the checks.
      await this.noteFreshnessDue();
      // K-69, K-74: and an event it wrote is the alarm's to deliver if its tail is lost.
      await this.noteFirstAttemptDue();
      if (!this.commitMakesDue()) return;
      try {
        await this.armPurgeAlarm(tenantId, scopeId);
      } catch (err) {
        console.error('substrat: due alarm not armed after commit; the sweeper pass re-arms it', err);
      }
    }

    /**
     * K-69 (#3540): a scope provisioned or reconciled here arms its own due alarm at once, as a pass that
     * leaves its work to the alarm would (`takesSchedules`, `fromPass`), instead of waiting for its
     * sweeper's first pass to say so. Two conditions, each the pass's word stated another way:
     *
     * - the bundle registers the vertical's own host (`SCOPE_DUE_HOST_KEY`), which is what runs the
     *   work with no sweeper asked;
     * - the sweeper says its pass leaves that work to the scope (`leavesDueWorkToScopes`). It may be
     *   older than this scope (the platform supplies one), and an older pass may run the work itself,
     *   which together with the alarm would run it twice.
     *
     * Otherwise the pass's word stays the only one, as before. A pass that comes later finds the alarm
     * armed and leaves the work to it. Never fails the projection it follows: the pass arms it as before
     * (the safety net).
     */
    private async armDueAtProjection(tenantId: string): Promise<void> {
      if (runtime === 'facet' || typeof (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SCOPE_DUE_HOST_KEY)] !== 'function') return;
      const scope = scopeIdOf.safeParse(this.ctx.id.name);
      if (!scope.success) return;
      try {
        await this.ensureMigrations();
        if (!this.dueAlarmApplies() || this.isCopyRead()) return;
        if (!(await this.sweeperLeavesDueWork())) return;
        const cadenceAt = this.cadenceDueAtNow(Date.now(), true);
        await this.armPurgeAlarm(tenantId as TenantId, scope.data, true, true, cadenceAt ?? undefined);
      } catch (err) {
        console.error('substrat: due alarm not armed after a projection; the sweeper pass arms it', err);
      }
    }

    /**
     * K-69: the platform notes that this deployment serves the scope for `tenantId`, where it notes it
     * on its sweeper's roster (`noteScope`): after a provision, a seat or a reconcile, never after a
     * load. The roster stays platform-fed; this is its word held where the scope's own alarm can read
     * it, so the gate does not need a sweeper to ask (`ownPathHeld`). Refused, and nothing written,
     * for a reaped scope, one a facet serves, or one provisioned for another tenant or for none. Then
     * arms the scope's alarm as a provision does, since with the switch on it waited for this word.
     */
    async noteServed(tenantId: string): Promise<{ noted: boolean }> {
      if (runtime === 'facet' || (await this.isReaped())) return { noted: false };
      if ((await this.scopeClassHere()) === 'supervised') return { noted: false };
      const tenant = tenantIdOf.parse(tenantId);
      await this.ensureMigrations();
      if (this.provisionedFor() !== tenant) return { noted: false };
      this.ctx.storage.kv.put(SCOPE_SERVED_KEY, tenant);
      await this.armDueAtProjection(tenant);
      return { noted: true };
    }

    /**
     * K-69: where `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm`, whether the scope lacks the platform's word that it
     * is served here for the tenant it was provisioned for (`noteServed`). Then a pass keeps the work it
     * would leave to the alarm: the pass reaches only the scopes on its roster, and so may run it. A
     * read that fails counts as missing. Off the switch, and on a facet, never.
     */
    private servedNoteMissing(): boolean {
      if (runtime === 'facet' || !this.executorFirstDueSwitched()) return false;
      try {
        const noted = this.ctx.storage.kv.get<string>(SCOPE_SERVED_KEY);
        return noted === undefined || noted !== this.provisionedFor();
      } catch {
        return true;
      }
    }

    /**
     * K-69: the roster gate on the scope's own path, where `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm`. The scope's
     * alarm acts on nothing by itself (no schedule, purge, job, retry, first attempt or freshness check)
     * unless the platform noted it here (`servedNoteMissing`), and never as a copy (`isCopy`), as a store
     * a carry moved away from (`carried_away`, whose writes are refused) or as a reaped one. A fact it
     * cannot read holds it: a store with no copy classification table cannot say it is no copy. Facets
     * are not gated here: their supervisor asks the sweeper, whose roster still decides. Off the switch,
     * never held, so nothing changes.
     */
    private ownPathHeld(): boolean {
      if (runtime === 'facet' || !this.executorFirstDueSwitched()) return false;
      try {
        if (this.servedNoteMissing()) return true;
        if (!this.hasTable('_substrat_copy_origin') || this.isCopy()) return true;
        if (this.metaValue(CARRIED_AWAY_KEY) !== null) return true;
        return this.ctx.storage.kv.get<boolean>(REAPED_MARKER) === true;
      } catch {
        return true;
      }
    }

    /** What this scope's sweeper answered `leavesDueWorkToScopes`, once per instance: the bundle, and so the answer, changes only with a new instance. */
    #sweeperLeavesDue: boolean | undefined;

    /** Whether this scope's sweeper leaves its due work to the scope's alarm. False for a sweeper that cannot say. */
    private async sweeperLeavesDueWork(): Promise<boolean> {
      if (this.#sweeperLeavesDue !== undefined) return this.#sweeperLeavesDue;
      const sweeper = this.env.SWEEPER;
      if (!sweeper) return false;
      try {
        const stub = sweeper.get(sweeper.idFromName(SCOPE_SWEEPER_NAME)) as unknown as { leavesDueWorkToScopes(): Promise<boolean> };
        this.#sweeperLeavesDue = (await stub.leavesDueWorkToScopes()) === true;
      } catch {
        // A sweeper from before the method: its pass may still run the work itself.
        this.#sweeperLeavesDue = false;
      }
      return this.#sweeperLeavesDue;
    }

    /**
     * #3540: the vertical's own scope host, to run this scope's due work with: the one its
     * `mountPlatformSurface` builds its routes with and registers under `SCOPE_DUE_HOST_KEY`, built
     * from this object's env, which is the script's. Its door holds the tenant pair, the lifecycle,
     * the kill switch and the rewind hold, and its calls into this scope are calls like any other.
     * Null when the bundle registers none (a vertical-host older than the key, a self-host wiring its
     * own) or building it throws: the alarm then asks the sweeper, so the work is never stranded.
     */
    private dueRunHost(): ScopeSweepHost | null {
      // #3466: a facet's env is empty, so a host built from it reaches nothing: its supervisor asks
      // the sweeper instead (`sweepVia`).
      if (runtime === 'facet') return null;
      const hostFor = (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SCOPE_DUE_HOST_KEY)];
      if (typeof hostFor !== 'function') return null;
      try {
        return (hostFor as (env: ScopeDoEnv) => ScopeSweepHost)(this.env);
      } catch (err) {
        console.error('substrat: the due alarm could not build its host; asking the sweeper instead', err);
        return null;
      }
    }

    /**
     * #3540: the due alarm's half of `alarm()`. When something is due by event, the scope runs it for
     * itself alone — its purges, and its `due: 'event'` schedules once a pass has said its sweeper
     * takes `runScopeDue`, with its ordinary schedules where `SUBSTRAT_CADENCE_DUE` says so — through the host's door, with every gate a pass applies
     * (`runScopeDueWork`). Once a pass has said it leaves that work to the alarm (`passDefers`), the
     * scope runs it with the vertical's own host (`dueRunHost`), and no sweeper is asked; until then,
     * or when the bundle gives it no host, it asks its sweeper to (`runScopeDue`, or `runScopePurges`
     * before that call), which runs the same work after its roster check. Then it re-arms from what
     * its rows say now:
     *
     * - nothing left due (a restore cancelled it, or the run did it): nothing armed;
     * - a purge lap left open by a run that answered: due again at once, since that run made progress;
     * - otherwise never sooner than `PURGE_ALARM_MIN_GAP_MS`, or the shortest cadence when the
     *   sweeper could not be asked, so a run that cannot progress cannot spin the alarm;
     * - a run that was held (a lifecycle, a switch, a scope off the sweeper's roster): not re-armed, and
     *   no commit re-arms it within the cadence. The pass re-arms it when the scope's schedules run.
     *
     * Never throws: a thrown alarm is retried by the runtime.
     */
    private async runPurgeAlarm(): Promise<void> {
      try {
        const state = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null;
        if (!state) return;
        // The switch turned off, or the scope became a copy: the pass has it again, or nothing does.
        // K-69: so too where the scope's own roster gate holds it (`ownPathHeld`), with no sweeper asked.
        if (!this.dueAlarmApplies() || this.isCopyRead() || this.ownPathHeld()) {
          await this.ctx.storage.delete(PURGE_ALARM_KEY);
          return;
        }
        await this.ensureMigrations();
        const schedules = state.schedules === true;
        // K-69: dropped when this run has no host to drain the retries with, so the pass takes them back.
        let retriesKept = state.retries === true;
        let freshnessKept = state.freshness !== undefined;
        // K-69, K-74: the first attempts a pass left here, rewritten below with what this run's host asked about.
        let firstKept = state.firstAttempts;
        // K-69, K-74: the wait a drain that did not run through left (`firstBackoff`), kept while the first attempts are.
        let backoff = state.firstBackoff;
        const keep = (notBefore?: number, untilPass = false): PurgeAlarmState => ({
          tenantId: state.tenantId,
          scopeId: state.scopeId,
          ...(notBefore !== undefined ? { notBefore, ...(untilPass ? { untilPass: true as const } : {}) } : {}),
          ...(schedules ? { schedules: true as const } : {}),
          ...(state.passDefers ? { passDefers: true as const } : {}),
          ...(retriesKept ? { retries: true as const } : {}),
          ...(freshnessKept && state.freshness ? { freshness: state.freshness } : {}),
          ...(retriesKept && firstKept ? { firstAttempts: firstKept } : {}),
          ...(retriesKept && firstKept && backoff ? { firstBackoff: backoff } : {}),
          // K-69: the run met the work due by its start (`metAt`); written with the record it writes anyway.
          metAt: now,
        });
        // Nothing due: only a record that says the sweeper takes `runScopeDue` is worth keeping.
        const settle = async () => {
          if (schedules) await this.ctx.storage.put(PURGE_ALARM_KEY, keep());
          else await this.ctx.storage.delete(PURGE_ALARM_KEY);
        };
        // K-69: the executor retries, where a pass left them here (`leavesExecutorRetries`).
        const retries = this.retriesOnAlarm(state);
        // K-69: the freshness checks, where a pass left them here (`freshnessByAlarm`).
        const freshness = this.freshnessOnAlarm(state);
        // K-69, K-74: the first attempts, where a pass left them here (`leavesFirstAttempts`).
        const first = this.firstAttemptsOnAlarm(state);
        const now = Date.now();
        // While it backs off, the first attempts are not what is due: the wake waits for `until`.
        const backingOff = first !== null && backoff !== undefined && backoff.until > now;
        const eventAt = this.dueAtNow(now, schedules, retries, freshness, first, backingOff ? backoff!.newest : null);
        const at = earliestOf(earliestOf(eventAt, this.cadenceDueAtNow(now, schedules)), backingOff ? backoff!.until : null);
        if (at === null) {
          backoff = undefined;
          await settle();
          return;
        }
        const notBefore = state.notBefore ?? 0;
        if (at > now || notBefore > now) {
          await this.armAlarmBy(Math.max(at, notBefore));
          return;
        }
        let answer: ScopePurgeAnswer | { error: string };
        let dueSeen: string | null = null;
        this.#purgeAlarmRunning = true;
        this.#alarmByCadence = eventAt === null || eventAt > now;
        try {
          // Its own run once a pass has said it leaves the work here, so nothing else runs it; the
          // sweeper's call otherwise, and whenever this bundle gives the scope no host to run it with.
          const host = state.passDefers === true || schedules ? this.dueRunHost() : null;
          if (host) {
            const { tenantId, scopeId } = state;
            if (first !== null) {
              this.#firstAttemptsAsked = new Map();
              // The newest first attempt already due, read before the drain: an event committed while it runs
              // (no commit arms anything then) is newer, and a back-off from this run does not cover it.
              dueSeen = this.firstAttemptNewest(first, new Date(Date.now() - firstAttemptGraceMs).toISOString());
            }
            answer = await runScopeDueWork(host, tenantId, scopeId, schedules, {
              versionId: this.env.SUBSTRAT_VERSION_ID ?? null,
              cadence: this.cadenceDueByAlarm(),
              ...(retries ? { retries: true } : {}),
              ...(freshness !== null ? { freshness: true } : {}),
              kickPlatformDrain: () => this.ctx.waitUntil(kickPlatformDrain(this.env, tenantId, scopeId).catch(() => {})),
            });
          } else {
            // The sweeper's call drains no retry and judges no freshness: the next pass does both,
            // once the record says so.
            retriesKept = false;
            freshnessKept = false;
            answer = await this.sweepVia(state.tenantId, state.scopeId, schedules);
          }
        } catch (err) {
          answer = { error: err instanceof Error ? err.message : String(err) };
        } finally {
          this.#purgeAlarmRunning = false;
          this.#alarmByCadence = false;
        }
        // K-69: the gate again, now the run is over. A run takes awaits, and a carry, a copy mark or a
        // reap can land inside it: the scope is then not this deployment's to wake, and a record written
        // here would arm one more alarm for the gate to drop. Nothing is armed and no record is kept.
        if (this.ownPathHeld()) {
          this.#firstAttemptsAsked = null;
          await this.ctx.storage.delete(PURGE_ALARM_KEY);
          return;
        }
        // K-69, K-74: a drain that ran through is what the host registers now, so an executor the app
        // removed stops arming the alarm; one that did not keeps what the pass said.
        const asked = this.#firstAttemptsAsked;
        this.#firstAttemptsAsked = null;
        const ranThrough = 'ran' in answer && answer.drained === true;
        if (first !== null && asked !== null && ranThrough) firstKept = Object.fromEntries(asked);
        const firstNext = first !== null && retriesKept && firstKept ? firstKept : null;
        const after = Date.now();
        // K-69, K-74: a drain that ran through is a success, and ends the back-off. One that did not
        // (it threw, or the ask failed) while a first attempt it should have made is still due waits
        // longer each time, to the hour, instead of waking the scope every minute without end.
        if (ranThrough || firstNext === null) backoff = undefined;
        else if (!backingOff && !('held' in answer)) {
          const still = this.firstAttemptDueAt(firstNext, null);
          if (still !== null && still <= after) {
            const misses = (backoff?.misses ?? 0) + 1;
            backoff = { misses, until: after + executorFirstBackoffMs(misses), newest: dueSeen ?? '' };
          } else backoff = undefined;
        } else if (backoff !== undefined && !('held' in answer)) {
          // Woken during the back-off by a first attempt newer than it, which failed too: left as it was,
          // that attempt would stay due and re-arm the floor's minute until `until`. It is a miss.
          const newer = this.firstAttemptDueAt(firstNext, null, backoff.newest);
          if (newer !== null && newer <= after) {
            const misses = backoff.misses + 1;
            backoff = {
              misses,
              until: after + executorFirstBackoffMs(misses),
              newest: dueSeen !== null && dueSeen > backoff.newest ? dueSeen : backoff.newest,
            };
          }
        }
        const backingOffNext = backoff !== undefined && backoff.until > after;
        const nextEvent = this.dueAtNow(after, schedules, retries, freshness, firstNext, backingOffNext ? backoff!.newest : null);
        const next = earliestOf(earliestOf(nextEvent, this.cadenceDueAtNow(after, schedules)), backingOffNext ? backoff!.until : null);
        if (next === null) {
          backoff = undefined;
          await settle();
          return;
        }
        const timed = schedules ? (this.cadenceDueByAlarm() ? this.cadenceSchedules : this.dueSchedules).values() : [];
        const minutes = [...this.purgeSchedules.values(), ...timed].map((p) => p.everyMinutes);
        // K-69: a failed or held ask with freshness checks on the alarm waits at most their heartbeat.
        if (freshness !== null) minutes.push(FRESHNESS_HEARTBEAT_MINUTES);
        // D-85: while a job run is due, a failed or held ask waits a job's deferral, not a schedule's
        // cadence, and a scope whose only due work is its runs does not wait forever.
        if (schedules && jobRunDueAt(doSpineSql(this.sql), this.declaredJobs) !== null) minutes.push(JOB_DEFER_MS / 60_000);
        const cadence = after + Math.min(...minutes) * 60_000;
        if ('held' in answer) {
          // Not re-armed, and no commit re-arms it within the cadence: a held scope does not ask on
          // every write. The pass arms it again once the scope's schedules run.
          await this.ctx.storage.put(PURGE_ALARM_KEY, keep(cadence, true));
          return;
        }
        let floor: number;
        if ('error' in answer) {
          console.error('substrat: the due alarm could not ask its sweeper; asking again after the cadence', answer.error);
          floor = cadence;
        } else {
          const sql = doSpineSql(this.sql);
          const open = [...this.purgeSchedules.keys()].some((op) => readPurgeLap(sql, op).after !== null);
          // D-85: a job pass that left its run going (`progressed`) is an open lap too.
          floor = open || answer.progressed === true ? after : after + PURGE_ALARM_MIN_GAP_MS;
          // K-69: a cadence still due after a run that ran nothing was refused at the door. Asking again
          // every minute would wake the scope far oftener than its schedules do, so it waits a cadence.
          if (answer.ran === 0 && answer.failed === 0 && (nextEvent === null || nextEvent > after)) floor = Math.max(floor, cadence);
        }
        await this.ctx.storage.put(PURGE_ALARM_KEY, keep(floor, floor === cadence));
        await this.armAlarmBy(Math.max(next, floor));
      } catch (err) {
        console.error('substrat: due alarm failed; the sweeper pass re-arms it', err);
      }
    }

    /**
     * K-69: a scope with a control plane to ask (`scopePromptOf`) asks for its own drains, or null when
     * it has none. #3466: a facet asks through its supervisor, which holds the binding and the secret:
     * neither enters the facet.
     */
    private wakeKick(): ((body: WakeKick, timeoutMs?: number) => Promise<WakeAnswer | null>) | null {
      if (runtime === 'facet') {
        const handle = this.platformSwitches().wake ? this.platformHandle() : null;
        return handle ? (body, timeoutMs) => handle.kick(body, timeoutMs) : null;
      }
      const ask = scopePromptOf(this.env);
      if (!ask) return null;
      return (body, timeoutMs) => kickControlPlane(ask, body, timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined);
    }

    /**
     * K-69: what a commit left for the platform, read by index (`CommitWork`): the newest intent by
     * primary key, and whether an emitted event waits unshipped, by `_substrat_outbox_drained`.
     */
    private commitWork(): CommitWork {
      const newest = this.sql
        .exec('SELECT id FROM _substrat_platform_requests ORDER BY id DESC LIMIT 1')
        .toArray()[0] as { id: string } | undefined;
      const undrained = this.sql
        .exec(`SELECT 1 AS one FROM _substrat_outbox WHERE drained_at IS NULL AND ${emittedHere()} LIMIT 1`)
        .toArray();
      return { newestIntent: newest?.id ?? null, undrainedEvents: undrained.length > 0 };
    }

    /** K-69: at the alarm, also whether any intent is still pending, by `_substrat_platform_requests_pending`. */
    private wakeWork(): WakeWork {
      const pending = this.sql
        .exec(`SELECT 1 AS one FROM _substrat_platform_requests WHERE status = 'pending' LIMIT 1`)
        .toArray();
      return { ...this.commitWork(), pendingIntents: pending.length > 0 };
    }

    /**
     * K-69: after a commit, arm the scope's wake for the work it left. Never fails the commit it
     * follows: a wake not armed costs latency, and the pass (or its check) is the backstop.
     */
    private async noteScopeWake(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
      if (!this.wakeKick()) return;
      try {
        const prior = (await this.ctx.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY)) ?? null;
        const next = wakeAfterCommit(prior, { tenantId, scopeId }, this.commitWork(), Date.now());
        if (!next) return;
        await this.ctx.storage.put(SCOPE_WAKE_KEY, next);
        const at = wakeDueAt(next);
        if (at !== null) await this.armAlarmBy(at);
      } catch (err) {
        console.error('substrat: scope wake not armed after commit; the pass is the backstop', err);
      }
    }

    /** K-69: the wake's half of the alarm. Never throws: a thrown alarm is retried by the runtime. */
    private async runScopeWake(): Promise<void> {
      const kick = this.wakeKick();
      try {
        const state = (await this.ctx.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY)) ?? null;
        if (!state) return;
        if (!kick) {
          // The binding went away (a re-upload without it): nothing can be asked, so nothing is kept.
          await this.ctx.storage.delete(SCOPE_WAKE_KEY);
          return;
        }
        let answered: DeliveryMode | undefined;
        let answeredEnvironment: string | undefined;
        let answeredLake = false;
        let answeredRelay = false;
        let answeredPeer = false;
        const ran = await runWake(state, Date.now(), () => this.wakeWork(), async (body) => {
          const answer = await kick(body);
          // K-74: `shadow`, from a control plane from before, is off, however the answer reached here.
          answered = deliveryModeOf(answer?.broker);
          answeredEnvironment = answer?.brokerEnvironment;
          answeredLake = answer?.brokerLake === true;
          answeredRelay = answer?.brokerRelay === true;
          answeredPeer = answer?.brokerPeer === true;
          return answer;
        });
        // A5: the delivery mode the control plane holds for this tenant, on the same answer, and
        // (#3639) the named environment whose broker it hands off to, and (A6) whether the lake is
        // that broker's, and (K-74) whether its events go to the relay as well, and (D-90) whether its
        // queued peer calls are the broker's own to deliver.
        if (answered) {
          const wentLive = await this.applyDeliveryMode(
            state.tenantId, state.scopeId, answered, answeredEnvironment, answeredLake, answeredRelay, answeredPeer,
          );
          // K-74: asked for once. One that does not land leaves them to the wake's next look, armed below.
          if (wentLive && this.wakeWork().pendingIntents) {
            await kick({ tenantId: state.tenantId, scopeId: state.scopeId, platformRequests: true, events: false, source: 'scope', brokerEnvironments: true, broker: true }).catch(() => null);
          }
        }
        // The object took other calls while the kick was out: keep what a commit stored meanwhile.
        const next = keepRegisteredMeanwhile(state, ran, (await this.ctx.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY)) ?? null);
        if (!next) {
          await this.ctx.storage.delete(SCOPE_WAKE_KEY);
          return;
        }
        await this.ctx.storage.put(SCOPE_WAKE_KEY, next);
        const at = wakeDueAt(next);
        if (at !== null) await this.armAlarmBy(at);
      } catch (err) {
        console.error('substrat: scope wake failed; the pass is the backstop', err);
      }
    }

    /**
     * K-74: this scope's broker, or null when the script binds none (the broker is off). #3639
     * (D-83): its environment's, named by `environment`; production's (`<tenant>/<app>`, as before)
     * when it names none.
     */
    private deliveryBroker(tenantId: TenantId, environment?: string): DeliveryBrokerRpc | null {
      if (runtime === 'facet') {
        // #3466: through the supervisor, which reaches only the broker of the (tenant, app) it
        // pinned and refuses a call naming another tenant or scope.
        const handle = this.platformSwitches().broker ? this.platformHandle() : null;
        if (!handle) return null;
        const via = (method: ScopeBrokerMethod) => (...args: unknown[]) => handle.broker(environment, method, args);
        return { marks: via('marks'), handOff: via('handOff'), eraseSubject: via('eraseSubject') } as unknown as DeliveryBrokerRpc;
      }
      const ns = this.env.SUBSTRAT_DELIVERY_BROKER;
      if (!ns) return null;
      const app = this.env.SUBSTRAT_VERTICAL ?? 'vertical';
      return ns.get(ns.idFromName(brokerName(tenantId, app, environment))) as unknown as DeliveryBrokerRpc;
    }

    /**
     * #3639: the named environment whose broker this scope hands off to, or undefined for
     * production's: what the control plane last told it (`DELIVERY_MODE_KEY`), else what its last
     * handoff stored, which outlives the mode going off.
     */
    private async handoffEnvironment(): Promise<string | undefined> {
      const mode = (await this.ctx.storage.get<DeliveryModeState>(DELIVERY_MODE_KEY)) ?? null;
      if (mode) return mode.environment;
      return ((await this.ctx.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY)) ?? null)?.environment;
    }

    /**
     * K-74: hand off what the scope's commits left, past its marks, and keep the marks the broker
     * acknowledged. The marks live in storage KV (`DELIVERY_HANDOFF_KEY`), never SQL, as the wake's
     * state does: a cache of what the broker holds, which it answers for when they are lost. Never
     * fails the commit it follows.
     *
     * A retry is durable before the first broker call, so an object reset mid-handoff leaves one the
     * alarm runs. It is cleared only by a read that finds nothing left. A handoff that fails, that
     * makes no progress, or that stops at its round limit with work left keeps it, on
     * `HANDOFF_RETRY_MS`.
     */
    private async handOffCommitted(
      tenantId: TenantId,
      scopeId: ScopeId,
      /** #3474: the invocation whose commit this follows, and its trace: its own rows carry the trace. */
      commit?: { invocationId: string | null; traceId: string | null },
    ): Promise<void> {
      if (!this.platformSwitches().broker) return;
      // A5 (#3471): only while the scope is live, and under that mode.
      const options = await this.handoffOptions();
      if (options === null) return;
      // K-74: events owed no receiver are not handed off; the mark moves past them (`pastUnowedEvents`).
      const events = eventsOwed(options);
      // #3639: to the broker of the scope's environment, which every state this writes keeps.
      const environment = await this.handoffEnvironment();
      const broker = this.deliveryBroker(tenantId, environment)!;
      const ids = { tenantId, scopeId };
      const kept = { tenantId, scopeId, ...(environment ? { environment } : {}) };
      const stored = (await this.ctx.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY)) ?? null;
      let marks = stored?.marks;
      /** #3474: the round now with the broker, so a throw reports what it tried. */
      let inFlight: { sent: BrokerMessage[]; startedAt: number } | null = null;
      try {
        marks ??= await broker.marks(tenantId, scopeId);
        if (!events) {
          const newest = this.sql.exec(NEWEST_EVENT_SQL).toArray()[0] as { id: string } | undefined;
          marks = pastUnowedEvents(marks, newest?.id);
        }
        let retry: HandoffState | null = null;
        let drained = false;
        // A backlog larger than one batch follows in the next round; bounded, so a commit never spins.
        for (let round = 0; round < HANDOFF_ROUNDS; round++) {
          inFlight = null;
          const sent = handoffQueries(marks, undefined, events).flatMap((q) =>
            messagesOf(q.kind, this.sql.exec(q.sql, ...q.params).toArray() as Record<string, unknown>[], ids, commit, senders),
          );
          if (sent.length === 0) {
            drained = true;
            break;
          }
          if (!retry) {
            retry = handoffPending(stored, marks, Date.now(), kept);
            await this.keepHandoff(retry);
            await this.armAlarmBy(retry.due!);
          }
          inFlight = { sent, startedAt: Date.now() };
          const answer = await broker.handOff(sent, options);
          const next = advanceMarks(marks, sent, answer);
          this.reportHandoffRound(tenantId, scopeId, inFlight, handoffOutcome(sent, answer), environment);
          inFlight = null;
          // An answer that acknowledges nothing new: stop, and leave the retry armed.
          if (sameMarks(next, marks)) throw new Error('the broker acknowledged none of the handoff');
          marks = next;
          await this.keepHandoff({ ...retry, marks });
        }
        if (drained) {
          await this.keepHandoff({ ...kept, marks });
          return;
        }
        // The round limit, with work left: continue on the first step of the back-off.
        const more = handoffPending(null, marks, Date.now(), kept);
        await this.keepHandoff(more);
        await this.armAlarmBy(more.due!);
      } catch (err) {
        if (inFlight) this.reportHandoffRound(tenantId, scopeId, inFlight, 'failed', environment);
        console.error('substrat: delivery handoff failed; the scope alarm retries it', err);
        const next = handoffAfterFailure(stored, marks, Date.now(), kept);
        await this.keepHandoff(next);
        await this.armAlarmBy(next.due!);
      }
    }

    /**
     * A5: what a handoff names, or null when this scope hands off nothing (it is off, or holds a
     * shadow state from before K-74, read as off). `SUBSTRAT_DELIVERY_HANDOFF=always` hands off naming
     * no mode, owing every receiver (A1–A4).
     */
    private async handoffOptions(): Promise<HandOffOptions | null> {
      if (this.platformSwitches().deliveryHandoff === 'always') return {};
      const state = (await this.ctx.storage.get<DeliveryModeState>(DELIVERY_MODE_KEY)) ?? null;
      if (state?.mode !== 'live') return null;
      return {
        mode: 'live',
        // A6 (#3472): the lake is the broker's, so each event is also owed the lake receiver.
        ...(state.lake ? { lake: true } : {}),
        // K-74: the relay is owed each event too, where the broker has one.
        ...(state.relay ? { relay: true } : {}),
        // D-90 (§5): the broker delivers the scope's queued peer calls itself.
        ...(state.peer ? { peer: true } : {}),
      };
    }

    /** A5: what this scope holds now, past which a handoff seeded here starts. */
    private handoffSeed(): HandoffMarks {
      const event = this.sql.exec(`SELECT id FROM _substrat_outbox WHERE ${emittedHere()} ORDER BY id DESC LIMIT 1`).toArray()[0] as
        | { id: string }
        | undefined;
      const intent = this.sql.exec(`SELECT id FROM _substrat_platform_requests WHERE ${emittedHere()} ORDER BY id DESC LIMIT 1`).toArray()[0] as
        | { id: string }
        | undefined;
      return { ...(event ? { event: event.id } : {}), ...(intent ? { intent: intent.id } : {}) };
    }

    /**
     * A5 (#3471): the delivery mode the control plane holds for this scope's tenant, as its wake's
     * answer carried it. Going live from off seeds the handoff at what the scope holds now: the drain
     * delivers everything committed before, and the broker sees only what follows. Off stops the
     * handoff; what the broker already holds stays with it, owed the receivers it was owed.
     * Answers whether this made the scope live, from which on the drain holds its intents for the broker.
     *
     * Public for the platform and the suites; a caller in the script can only change which receivers
     * its own next messages are owed, never what the control plane lets the broker drive.
     */
    async applyDeliveryMode(
      tenantId: TenantId,
      scopeId: ScopeId,
      mode: DeliveryMode,
      environment?: string,
      lake?: boolean,
      relay?: boolean,
      /** D-90 (§5): the broker delivers this scope's queued peer calls itself (`wake.brokerPeer`). */
      peer?: boolean,
    ): Promise<boolean> {
      await this.ensureMigrations();
      // #3639: production is named by no environment, whichever way an answer spells it.
      const named = environment && environment !== PRODUCTION_ENVIRONMENT ? environment : undefined;
      const prior = (await this.ctx.storage.get<DeliveryModeState>(DELIVERY_MODE_KEY)) ?? null;
      const { next, seeded } = deliveryModeAfter(prior, mode, () => this.handoffSeed(), named, lake, relay, peer);
      if (next === prior) {
        this.noteDeliveryMode(prior);
        return false;
      }
      if (!next) {
        await this.ctx.storage.delete(DELIVERY_MODE_KEY);
        this.noteDeliveryMode(null);
        return false;
      }
      if (seeded) await this.keepHandoff({ tenantId, scopeId, ...(named ? { environment: named } : {}), marks: seeded });
      await this.ctx.storage.put(DELIVERY_MODE_KEY, next);
      this.noteDeliveryMode(next);
      return next.mode === 'live' && prior?.mode !== 'live';
    }

    /** A5: an intent's state, for the broker's live receiver. One primary-key read. */
    async intentDeliveryState(id: string): Promise<IntentState> {
      await this.ensureMigrations();
      const q = intentStateQuery(id);
      return intentStateOf(this.sql.exec(q.sql, ...q.params).toArray() as { status?: unknown }[]);
    }

    /** A6 (#3472): whether one event of this scope is in the lake yet, for the broker's lake receiver. One primary-key read. */
    async eventLakeState(id: string): Promise<EventLakeState> {
      await this.ensureMigrations();
      const q = eventLakeStateQuery(id);
      return eventLakeStateOf(this.sql.exec(q.sql, ...q.params).toArray() as { drained_at?: unknown }[]);
    }

    /** #3474: one point per handoff round, when the script binds `SUBSTRAT_BROKER_TELEMETRY`. */
    private reportHandoffRound(
      tenantId: TenantId,
      scopeId: ScopeId,
      round: { sent: BrokerMessage[]; startedAt: number },
      outcome: 'acked' | 'partial' | 'failed',
      /** #3639: the named environment whose broker the round went to; undefined for production's. */
      environment?: string,
    ): void {
      if (this.brokerSink === undefined) {
        const dataset = brokerTelemetryDataset(this.env);
        this.brokerSink = dataset ? analyticsBrokerSink(dataset) : null;
      }
      if (!this.brokerSink) return;
      reportHandoff(
        this.brokerSink,
        { tenantId, app: this.env.SUBSTRAT_VERTICAL ?? 'vertical', ...(environment ? { environment } : {}), scopeId },
        { ...round, outcome, at: Date.now(), traceId: traceIdOf(currentTraceparent()) },
      );
    }
    private brokerSink: BrokerTelemetrySink | null | undefined;

    /**
     * Store the handoff state, never moving a mark backwards: another commit's handoff may have
     * stored a later one while this one awaited the broker.
     */
    private async keepHandoff(next: HandoffState): Promise<void> {
      const fresh = (await this.ctx.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY)) ?? null;
      await this.ctx.storage.put(DELIVERY_HANDOFF_KEY, mergeHandoff(fresh, next));
    }

    /** K-74: the handoff's half of the alarm. Never throws. */
    private async retryHandoff(): Promise<void> {
      try {
        const state = (await this.ctx.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY)) ?? null;
        if (state?.due === undefined) return;
        // The alarm is shared: another of its users may have fired it first. Keep this one's time.
        if (!handoffDue(state, Date.now())) {
          await this.armAlarmBy(state.due);
          return;
        }
        const tenant = tenantIdOf.safeParse(state?.tenantId);
        const scope = scopeIdOf.safeParse(state?.scopeId);
        if (!tenant.success || !scope.success) return;
        await this.handOffCommitted(tenant.data, scope.data);
      } catch (err) {
        console.error('substrat: delivery handoff retry failed', err);
      }
    }

    /** The context a live subscriber's checks run in: its own principal, under `live.subscribe`. */
    private liveContext(subscriber: { principal: PrincipalId; tenantId: TenantId; scopeId: ScopeId }): OperationContext {
      return this.operationContext(
        subscriber.principal,
        subscriber.tenantId,
        subscriber.scopeId,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        'live.subscribe',
      );
    }

    /**
     * May this subscriber watch its `checkedWithin` root (#938)? Its own `ctx.check` of the
     * stated key on the root, the same walk a read of the root would make. A check that
     * throws is a refusal: an outage in the permission path must not become a feed.
     */
    private async mayWatchRoot(context: () => OperationContext, within: LiveWithin): Promise<boolean> {
      try {
        // Built inside the try: a context that cannot be built is a refusal too.
        const decision = await context().check(within.checked as PermissionKey, {
          entityType: within.entityType,
          entityId: within.entityId,
        });
        return decision.allowed;
      } catch {
        return false;
      }
    }

    /**
     * A subscriber said something.
     *
     * The channel is one-way by design — the server announces, the client re-reads
     * through the ordinary operation — so there is no client message that can cause a
     * read, a write, or a change of subscription. `ping`/`pong` is the whole protocol,
     * and it exists so an idle connection can be kept alive by either end.
     *
     * Deliberately NOT a place to let a client narrow or widen what it receives: a
     * filter the client chooses is a filter the client can choose wrongly, and the
     * only filter that matters here is the one it does not control.
     *
     * #1860: an exact `'ping'` is now answered by `setWebSocketAutoResponse` in the
     * constructor, at the runtime level, without waking this object — so this branch no
     * longer runs for it. Kept as the documented fallback for a client on an older
     * build, or a hop where the runtime's auto-response is unavailable.
     */
    async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
      this.webSocketMessagesHandled++;
      // #4361 row 6: a signal socket speaks `watch`, `unwatch` and `have`.
      if (this.ctx.getTags(ws).includes(READS_TAG)) return this.onReadsMessage(ws, message);
      // Ungated, and safe to be: the reply is the constant `'pong'` and carries no event, no
      // entity and no time, so it tells the socket nothing it did not already know. Every
      // frame that is about the scope's data goes out through `fanOutLive`'s gates instead.
      if (message === 'ping') ws.send('pong');
    }

    /**
     * The client hung up. Close our end so the runtime stops holding the subscription.
     *
     * The runtime passes `reason` and `wasClean` too; neither is read, so neither is
     * named — there is nothing to do differently for an unclean close, because the
     * socket is going away either way and the client's poll is what covers the gap.
     */
    webSocketClose(ws: WebSocket, code: number): void {
      // 1006 is reserved: it is what the runtime REPORTS for an abnormal closure and
      // is not a code anything may SEND, so echoing it back throws — on precisely the
      // path where the connection is already in trouble.
      try {
        ws.close(code === 1006 ? 1000 : code, 'scope closing the subscription');
      } catch {
        // Already gone. Nothing to do, and nothing worth reporting.
      }
    }

    /**
     * A socket failed. Logged and not rethrown: there is no caller to fail, and the
     * runtime delivers `webSocketClose` after this, which is what does the cleanup.
     */
    webSocketError(_ws: WebSocket, error: unknown): void {
      console.error('substrat: live-read socket error', error);
    }

    /**
     * The outbox's high-water mark before a committing path runs (#938), or `null`
     * when nobody is listening.
     *
     * `null` and `''` are different answers: `null` means no subscriber, so nothing is
     * read at all and a scope pays nothing for a feature it is not using; `''` is the
     * honest empty-outbox answer, and every ULID sorts above it.
     *
     * Read BEFORE the transaction by every caller, which is what makes the pair below
     * able to name exactly the events that path added.
     */
    private liveHighWaterMark(): string | null {
      if (this.liveSubscriptionSockets().length === 0) return null;
      return (
        (
          this.sql.exec('SELECT MAX(id) AS id FROM _substrat_outbox').toArray() as unknown as {
            id: string | null;
          }[]
        )[0]?.id ?? ''
      );
    }

    /**
     * What every committing path does after its transaction closes: drain the outbox
     * to consumers, then announce what landed to whoever may see it.
     *
     * **One step, because there is one rule.** The fan-out was wired into `invoke`
     * alone at first, and `attachmentAdd`/`attachmentRemove` commit and emit too —
     * `attachment.added` and `attachment.removed`, about a real entity. A watcher of
     * that entity would have missed them: no error, no gap it could see, just a screen
     * that did not update for one kind of change. That is the exact failure the
     * hibernation design exists to prevent, arriving through a different door, so the
     * answer is a step both doors take rather than a second call both must remember.
     *
     * Order is load-bearing: drain FIRST, announce after. A consumer's own emits are
     * changes too, and they land in the outbox above `liveSince` — so announcing first
     * would tell a subscriber about the cause and not the effect, and it would re-read
     * too early.
     */
    private async settleCommitted(
      tenantId: TenantId,
      scopeId: ScopeId,
      liveSince: string | null,
      /**
       * #1525: the call whose commit this is settling, or null — PASSED rather than
       * read off `this.invocationId` inside `dispatch`, so each of the three doors
       * says what it actually knows: `invoke` its own id, the two attachment verbs
       * null. Same discipline `recordDenial` adopted, and for the same reason.
       */
      invocationId: string | null,
    ): Promise<void> {
      await this.dispatch(tenantId, scopeId, invocationId);
      // K-69: after the consumers, whose own emits and intents count too.
      await this.noteScopeWake(tenantId, scopeId);
      // #3540: a row this commit binned may now be the earliest due.
      await this.notePurgeDue(tenantId, scopeId);
      // K-74: the same, for the delivery broker. #3474: the rows this call wrote carry its trace.
      // §11: the trace the call carried, which the outbox rows hold too, else the ambient one.
      await this.handOffCommitted(tenantId, scopeId, { invocationId, traceId: this.traceId ?? traceIdOf(currentTraceparent()) });
      if (liveSince === null) return;
      try {
        await this.fanOutLive(liveSince, tenantId, scopeId);
      } catch (err) {
        // The write has COMMITTED and the caller is owed its answer. A failure to
        // announce is a failure of a hint, and the client's poll is the floor
        // underneath it — so this is logged and never rethrown. Rethrowing would turn
        // a delivered write into a 500 the caller would reasonably retry.
        console.error('substrat: live-read fan-out failed after commit', err);
      }
    }

    /**
     * Announce what just committed, to whoever may see it (#938).
     *
     * **Three properties, and each is load-bearing.**
     *
     * *Post-commit.* Called after the operation's transaction has closed and after the
     * consumer drain, so nothing is announced that a rollback could take back and
     * nothing a consumer emitted is missed. A subscriber told about a row that then
     * vanished would re-read, find nothing, and have no way to tell that from a
     * deletion.
     *
     * *Filtered per subscriber, per event, after the check.* The declared
     * `liveTargets` key is checked ON THE EVENT'S OWN ENTITY, through `ctx.check` —
     * the same evaluator, the same entity-narrowed grants, the same parent walk as the
     * read the client is about to make. An entity type no module declared is announced
     * to nobody. Knowing that a row exists and changed at 14:02 is information about
     * that row, so the empty payload is not what makes this safe; this is.
     *
     * *Narrowed, when the subscription asked to be* (#1853). A socket opened `within` an
     * entity hears only rows that reach it through live parent edges — each row's
     * ancestors are walked once per pass, however many sockets ask. A vouched root
     * replaces the check above, and its frames are `LiveNudge`s.
     *
     * *Never able to fail the operation.* The write has committed and the caller has
     * its answer. A socket that has gone away mid-fan-out, or a check that cannot be
     * evaluated, costs a subscriber its live update — which it survives, because the
     * client's contract is that a push is a hint and the poll is the floor.
     */
    private async fanOutLive(
      sinceEventId: string,
      tenantId: TenantId,
      scopeId: ScopeId,
    ): Promise<void> {
      const sockets = this.liveSubscriptionSockets();
      if (sockets.length === 0) return;
      await this.fanOutLiveTo(
        sockets.map((ws) => liveTargetOfSocket(ws, sinceEventId)),
        tenantId,
        scopeId,
      );
    }

    /**
     * The pass `fanOutLive` describes, over any set of targets (Track B): the object's own sockets,
     * all from one mark, or a supervisor's, each from its own cursor. One page of
     * `LIVE_FANOUT_LIMIT` rows above the lowest mark; `behind` says rows remain past it.
     */
    private async fanOutLiveTo(
      targets: LiveTarget[],
      tenantId: TenantId,
      scopeId: ScopeId,
    ): Promise<{ behind: boolean }> {
      if (targets.length === 0) return { behind: false };
      const sinceEventId = targets.reduce((low, t) => (t.since < low ? t.since : low), targets[0]!.since);
      const rows = this.sql
        .exec(
          `SELECT id, type, entity_type, entity_id, occurred_at FROM _substrat_outbox
            WHERE id > ? ORDER BY id LIMIT ?`,
          sinceEventId,
          LIVE_FANOUT_LIMIT,
        )
        .toArray() as unknown as {
        id: string;
        type: string;
        entity_type: string;
        entity_id: string;
        occurred_at: string;
      }[];
      // Drop the undeclared entity types BEFORE any per-subscriber work. Not an
      // optimisation: it is the fail-closed rule stated once, in the one place that
      // decides, rather than relied upon inside the loop below.
      const behind = rows.length === LIVE_FANOUT_LIMIT;
      const last = rows.length > 0 ? rows[rows.length - 1]!.id : null;
      /** A target's cursor moved up to `upTo`, never back. */
      const advance = (t: LiveTarget, upTo: string | null) => {
        if (upTo !== null && upTo > t.cursor) t.cursor = upTo;
      };
      /** The highest row of this page below `id`: where a walk that stopped at `id` has reached. */
      const lastBelow = (id: string): string | null => {
        let below: string | null = null;
        for (const r of rows) if (r.id < id) below = r.id;
        return below;
      };
      const announceable = rows.filter((r) => this.liveTargets.has(r.entity_type));
      if (announceable.length === 0) {
        for (const t of targets) advance(t, last);
        return { behind };
      }

      /**
       * Is a row's entity beneath a `within` root (#1853)? Each row's ancestors are walked
       * once per pass, on first need, so a check per socket is a set lookup — every widget
       * visitor's root is a different session, and a walk per (row, socket) would read the
       * same parent edges once per visitor. Post-commit state: a `ctx.relink` in the same
       * operation has already moved the edge the walk follows.
       */
      const parents = scopeTupleReader(this.sql);
      /**
       * A checked root's gate, asked once per (principal, key, root) per pass (#938): a
       * principal holding that root in several tabs is one check, fanned out to each socket.
       */
      const rootChecks = new Map<string, Promise<boolean>>();
      /**
       * A row beneath a checked root that the key reaches only through a record whose shape
       * protects it (#2177): decided by the subscriber's own check of the key on the row, asked
       * once per (principal, key, row) per pass, under the same epoch rules as `rootChecks`.
       */
      const rowChecks = new Map<string, Promise<boolean>>();
      const ancestors = new Map<string, Promise<Set<string>>>();
      /**
       * K-85 (#4855): the marks above each row, read once per pass, and only in a scope that holds
       * any. A `within` subscriber's frame is otherwise decided by its root alone, which says
       * nothing about a mark below the root.
       */
      const marked = parents.hasRequirements();
      const marksAbove = new Map<string, Promise<Requirement[] | undefined>>();
      /**
       * How long the memos above may be trusted (#938, Codex #2077 r4, r5). They are decisions
       * about authorization (a grant, a parent edge), and a later socket or row awaits after
       * they are taken, so each carries the conditions it stays true under rather than the
       * pass chasing every way it could go stale. Opened at a decision's instant; the memos
       * are forgotten once any condition fails, and a decision is taken again when one fails
       * between it and its send (read against the clock right before the send):
       *
       * - `writes`: the store's write count. Any write at all, not only a grant: coarser than
       *   tracking the tables a check reads, so no write door added later can slip past it.
       * - `until`: the earliest `expires_at` after the instant it was opened, across every
       *   local store a check or the walk reads. Nothing that authorized a decision can lapse
       *   before it, and a lapse is no write. Scope-wide rather than the rows one decision
       *   relied on, because the checker does not report those: an over-short bound only costs
       *   a re-check.
       * - `remote`: the scope reads its tenant tuples, roles and org membership from the
       *   directory over RPC (`permission_source` not yet `local`), whose changes write
       *   nothing here and carry no bound this object can see. Then a root's gate is never
       *   remembered at all: asked for every socket and row, right before its send. What
       *   remains is the window the live-read freshness contract accepts — a revoke that
       *   lands during one evaluation can let that one nudge through, and the next does not.
       */
      interface Epoch {
        readonly writes: number;
        readonly until: string | null;
        readonly remote: boolean;
      }
      const openEpoch = (now: string): Epoch => ({
        writes: this.revision.statementsWritten,
        until: this.authorityLapsesAfter(now),
        remote: this.permissionSourceIsRemote(),
      });
      const holds = (e: Epoch, now: string) =>
        e.writes === this.revision.statementsWritten && (e.until === null || now < e.until);
      let epoch = openEpoch(new Date().toISOString());
      /** The epoch current at `now`, opening a new one (and forgetting every memo) if not. */
      const epochAt = (now: string): Epoch => {
        if (!holds(epoch, now)) {
          epoch = openEpoch(now);
          rootChecks.clear();
          rowChecks.clear();
          ancestors.clear();
        }
        return epoch;
      };
      /**
       * Is the row beneath the root? With a `key` (#2177), only along a path the key's own check
       * would climb: it stops at a record whose shape protects the key. Memoised per (row, key),
       * since the stop depends on it.
       */
      const reaches = async (
        row: (typeof announceable)[number],
        root: { entityType: string; entityId: string },
        now: string,
        key?: PermissionKey,
      ) => {
        const memo = `${row.id}\n${key ?? ''}`;
        let up = ancestors.get(memo);
        if (!up) {
          // A walk that cannot answer is a frame not sent — the same fail-closed rule as the check.
          // Walked at the decision's own instant; remembered only while its epoch holds.
          up = Promise.resolve()
            .then(() => ancestorsWithin(parents, { entityType: row.entity_type, entityId: row.entity_id }, now, key))
            .catch(() => new Set<string>());
          ancestors.set(memo, up);
        }
        return (await up).has(`${root.entityType}:${root.entityId}`);
      };

      for (const ws of targets) {
        /** The row this target's walk stopped short of (a strict target only), or null. */
        let stalledAt: string | null = null;
        let subscription: LiveSubscription | null = null;
        try {
          subscription = readSubscription(ws.deserializeAttachment());
        } catch {
          subscription = null;
        }
        // A socket we cannot name is a socket we cannot filter for. Skipped, never
        // sent to — see `readSubscription` for why every unusable shape fails closed.
        if (!subscription) continue;
        // A socket that outlived a scope rebind, or was somehow accepted for another
        // node, must not be fed this scope's events. Cheap, and it makes the identity
        // the frames are filtered against an explicit precondition rather than an
        // assumption about how the subscription was created.
        if (subscription.tenantId !== tenantId || subscription.scopeId !== scopeId) continue;
        // The session that opened it has ended (#938): closed before anything is sent,
        // whatever the subscriber's grants still say. Checked on every pass, so it holds for
        // every kind of subscription, not only the ones with a gate to ask — and asked
        // again, against a fresh clock, immediately before every send below, because the
        // walk and the checks between here and there await, and a session can end during
        // them.
        const { expiresAt } = subscription;
        const sessionEnded = () => expiresAt !== undefined && expiresAt <= new Date().toISOString();
        if (sessionEnded()) {
          closeSessionEnded(ws);
          continue;
        }
        const { within } = subscription;

        // One context per subscriber, not per event: `ctx.check` is the expensive part
        // and the context is only the subject it is evaluated for. Built on first use, so
        // a vouched subscriber — whose frames the walk alone decides — never builds one.
        //
        // A frame this subscriber does not pass is NOT recorded as a denial (K-35),
        // and that is deliberate: `recordDenial` is called on a refused REQUEST, where
        // somebody asked for something and was told no. Nobody asked for these. Logging
        // one row per unentitled subscriber per event would bury the denials that mean
        // something — a broken screen, or somebody walking the surface — under the
        // ordinary, correct working of a filter.
        //
        // The operation name is carried anyway, for the events a fan-out cannot emit
        // but a future reader of this context might.
        let ctx: OperationContext | undefined;
        const subscriber = subscription;
        const context = () => (ctx ??= this.liveContext(subscriber));
        /**
         * A checked root's gate (#938), asked at most once per (principal, key, root) per
         * pass (`rootChecks`) and only once a row beneath the root is about to be announced,
         * so an idle subscription costs no check. A refusal, or a check that throws, closes the socket before anything is
         * sent: the grant is gone, the principal is, or the root moved out of the grant's
         * reach. Closed rather than skipped, so the subscription does not sit there asking
         * on every pass, and the client's reconnect meets the handshake's 403. Held with the
         * write count it was decided under, and asked again once that has moved.
         */
        let rootVerdict: { epoch: Epoch; allowed: boolean } | undefined;
        /** What this subscriber is owed for one row, decided at `now` under epoch `e`. */
        const decide = async (
          row: (typeof announceable)[number],
          e: Epoch,
          now: string,
        ): Promise<LiveChange | LiveNudge | 'skip' | 'revoked'> => {
          // A remote authority's verdict is never reused: see `Epoch`.
          if (rootVerdict?.epoch !== e || e.remote) rootVerdict = undefined;
          // Narrowing first: it is memoised across sockets, and a row outside the root
          // is out whatever the principal holds.
          // A checked root walks with its key first (#2177). The keyed walk is the plain walk with
          // stops, so whatever it reaches the plain walk reaches too: a hit settles "beneath the
          // root" in one walk, and only a miss needs the plain walk to tell a row outside the root
          // from one the key reaches only through a record whose shape protects it.
          const key = within?.checked as PermissionKey | undefined;
          const keyed = within && key !== undefined ? await reaches(row, within, now, key) : false;
          if (within && !keyed && !(await reaches(row, within, now))) return 'skip';
          if (within?.checked !== undefined) {
            if (rootVerdict === undefined) {
              let check: Promise<boolean> | undefined;
              if (e.remote) {
                check = this.mayWatchRoot(context, within);
              } else {
                const key = `${subscriber.principal}\n${within.checked}\n${within.entityType}:${within.entityId}`;
                check = rootChecks.get(key);
                if (!check) rootChecks.set(key, (check = this.mayWatchRoot(context, within)));
              }
              rootVerdict = { epoch: e, allowed: await check };
            }
            if (!rootVerdict.allowed) return 'revoked';
            // The root check speaks for a row the key reaches through the root. A row it reaches
            // only through a record whose shape protects the key (#2177) is the subscriber's own
            // check on the row: a holder by role or by the record's shape is nudged, a holder by a
            // grant above the record is not — the answer `ctx.check` gives, by asking it.
            if (!keyed) {
              const ask = () =>
                context()
                  .check(within.checked as PermissionKey, { entityType: row.entity_type, entityId: row.entity_id })
                  .then((d) => d.allowed, () => false);
              let allowed: Promise<boolean> | undefined;
              if (e.remote) {
                allowed = ask();
              } else {
                const memo = `${subscriber.principal}\n${key}\n${row.id}`;
                allowed = rowChecks.get(memo);
                if (!allowed) rowChecks.set(memo, (allowed = ask()));
              }
              if (!(await allowed)) return 'skip';
            }
          }
          if (within && marked) {
            // K-85: a row beneath a mark reaches this subscriber only if it passes that mark, by
            // its own check, as every other read would. A walk too deep to answer refuses.
            const ref = `${row.entity_type}:${row.entity_id}`;
            let above = marksAbove.get(ref);
            if (!above) marksAbove.set(ref, (above = requirementsAbove(parents, ref, now)));
            const marks = await above;
            if (!marks) return 'skip';
            for (const m of marks) {
              const memo = `${subscriber.principal}\n${m.permission}\n${m.entity}`;
              // A remote authority's verdict is never reused (`Epoch`), so it is asked each time.
              let passes = e.remote ? undefined : rowChecks.get(memo);
              if (!passes) {
                passes = context().check(m.permission, entityOfRef(m.entity)).then((d) => d.allowed, () => false);
                if (!e.remote) rowChecks.set(memo, passes);
              }
              if (!(await passes)) return 'skip';
            }
          }
          if (within?.vouched !== undefined || within?.checked !== undefined) {
            // The root was vouched for or checked, so the walk above was the row filter —
            // and the subscriber holds no read on this row, so it is told only that
            // something beneath its root changed. Never which row, never how.
            return { kind: 'nudge', id: row.id, at: row.occurred_at };
          }
          // Non-null: `announceable` is exactly the rows whose type is in the map.
          const permission = this.liveTargets.get(row.entity_type) as PermissionKey;
          try {
            const decision = await context().check(permission, {
              entityType: row.entity_type,
              entityId: row.entity_id,
            });
            if (!decision.allowed) return 'skip';
          } catch {
            // A check that cannot answer is a check that refuses. The alternative —
            // treating an evaluator failure as an allow — turns an outage in the
            // permission path into a disclosure, which is the one failure mode this
            // surface must not have.
            return 'skip';
          }
          return {
            kind: 'change',
            id: row.id,
            type: row.type,
            entityType: row.entity_type,
            entityId: row.entity_id,
            at: row.occurred_at,
          };
        };

        rows: for (const row of announceable) {
          // Already passed by this target's own walk (a supervised socket resuming from its cursor).
          if (row.id <= ws.since) continue rows;
          for (let attempt = 0; attempt < LIVE_DECIDE_ATTEMPTS; attempt++) {
            const decidedAt = new Date().toISOString();
            const e = epochAt(decidedAt);
            const verdict = await decide(row, e, decidedAt);
            // Every gate as close to the send as it can be, with no await between these
            // reads and the send below — so nothing can land after them and before it.
            // The store wrote, or something the decision relied on lapsed, while it was being
            // taken (Codex #2077 r4, r5): decide again, from nothing remembered.
            if (!holds(e, new Date().toISOString())) continue;
            if (verdict === 'skip') continue rows;
            if (verdict === 'revoked') {
              try {
                ws.close(LIVE_CLOSE.revoked, 'the subscriber may no longer watch this root');
              } catch {
                // Already gone.
              }
              break rows;
            }
            // The clock is read again here too, after every await above.
            if (sessionEnded()) {
              closeSessionEnded(ws);
              break rows;
            }
            try {
              ws.send(JSON.stringify(verdict));
            } catch {
              // The socket went away between `getWebSockets()` and here. Stop writing to
              // this one and move on; the runtime will deliver `webSocketClose`.
              break rows;
            }
            continue rows;
          }
          // Still moving after every attempt: on the object this row is not announced, and the
          // client's poll — the floor under every push — picks it up. A supervised socket stops
          // here instead, its cursor short of this row, so its next pass decides it again.
          if (ws.strict) {
            stalledAt = row.id;
            break rows;
          }
        }
        advance(ws, stalledAt === null ? last : lastBelow(stalledAt));
      }
      return { behind };
    }

    // -- attachments (#473): the metadata half of the attachment surface --------
    // The coordinator (worker) holds the bytes and the per-tenant R2 binding; this
    // DO holds the permission gate and the metadata fact, under the same per-scope
    // serialization and transactional (row + spine event) semantics as an invoke.
    // Bytes never cross this boundary — only the small record does.

    private attachmentGate(entityType: string): AttachmentGate {
      const gate = this.attachmentTargets.get(entityType);
      if (!gate) {
        throw new Error(
          `no registered module declares '${entityType}' in attachmentTargets — attachments ` +
            `bind only to declared entity types`,
        );
      }
      return gate;
    }

    private attachmentRow(attachmentId: string): AttachmentRecord | null {
      const row = this.sql
        .exec('SELECT * FROM _substrat_attachments WHERE id = ?', attachmentId)
        .toArray()[0] as unknown as AttachmentRowShape | undefined;
      return row ? attachmentRecordOfRow(row) : null;
    }

    // The attachment verbs (#473) each have two doors onto one private body. The `…Reply`
    // door answers a refusal as DATA, so its code and extensions survive the hop (#113); the
    // plain one throws it as the bare `Error` `toRpcError` rebuilds, and is kept for a
    // coordinator from before #113.

    attachmentAdd(...args: Parameters<ScopeDO['addAttachment']>): Promise<AttachmentRecord> {
      return thrownForRpc(() => this.addAttachment(...args));
    }

    attachmentAddReply(...args: Parameters<ScopeDO['addAttachment']>): Promise<DoReply<AttachmentRecord>> {
      return replyOf(() => this.addAttachment(...args));
    }

    attachmentList(...args: Parameters<ScopeDO['listAttachments']>): Promise<AttachmentRecord[]> {
      return thrownForRpc(() => this.listAttachments(...args));
    }

    /**
     * Redeem an upload link: the attachment write of `attachmentAdd`, with the link spent in the
     * same transaction. Its OWN verb, never a trailing argument on `attachmentAdd`: a DO that
     * predates it fails the call (no such RPC method) instead of ignoring the secret and
     * writing an attachment a link never paid for. The write is checked as `record.createdBy`,
     * which the kernel holds to the link's minter inside the transaction.
     */
    attachmentRedeemUploadLinkReply(
      record: AttachmentRecord,
      secret: string,
      tenantId: TenantId,
      scopeId: ScopeId,
      idempotencyKey?: string,
    ): Promise<DoReply<AttachmentRecord>> {
      return replyOf(() =>
        this.addAttachment(record, record.createdBy as PrincipalId, tenantId, scopeId, undefined, {
          secret,
          idempotencyKey,
        }),
      );
    }

    /**
     * #2314: the scope side of one orphan-sweep pass over `ids`. With `condemn`, the ids no row
     * names are tombstoned in one transaction, which the attachment insert refuses from then on,
     * and only they may be deleted; without it (a dry run), they are only read.
     *
     * Only the copy that holds the scope's rows may judge them, so this refuses, before anything
     * is migrated: a reaped store, a scope whose delivered lifecycle is not active, a scope not
     * provisioned here for `tenantId`, a store that holds nothing (an object this namespace never
     * held, woken by this call), a copy a carry wiped or kept, and a fork or snapshot. Each of
     * those would read every object as an orphan. Any doubt refuses.
     */
    orphanAttachmentsReply(
      ids: string[],
      now: string,
      tenantId: TenantId,
      condemn: boolean,
      // Whether the coordinator's directory named this scope a primary of `tenantId`. Only that
      // stands in for a missing receipt: a scope provisioned on a host with a directory holds none.
      vouched = false,
      // The version the platform routed this pass to, judged against the version this script is
      // deployed as: this object shares the script's env, so it reads the binding the upload sets.
      expectedVersionId?: string,
    ): Promise<DoReply<string[]>> {
      return replyOf(async () => {
        const misrouted = orphanSweepVersionRefusal(this.env.SUBSTRAT_VERSION_ID ?? null, expectedVersionId, condemn);
        if (misrouted) throw misrouted;
        await this.refuseOrphanJudgement(tenantId, vouched);
        // The verdict alone (no ids, the host's first call) changes nothing: no migration, no repair.
        // A destructive pass's verdict also asks for this store's own dry-run licence (#2350), so a
        // pass with nothing to condemn is refused all the same.
        if (ids.length === 0) {
          if (condemn) await this.queue.enqueue(async () => refuseUnlicensedOrphanSweep(doSpineSql(this.sql), now));
          return [];
        }
        await this.ensureMigrations();
        return this.queue.enqueue(async () => {
          await this.refuseOrphanJudgement(tenantId, vouched);
          if (!condemn) return rowlessAttachmentIds(doSpineSql(this.sql), ids);
          return this.revision.transaction(async () => condemnLicensedOrphanAttachments(doSpineSql(this.sql), ids, now));
        });
      });
    }

    /**
     * #2350: the licence half of a pass, behind the same refusals as the judgement. `record` keeps
     * what a dry run listed as this store's licence; `read` answers the ids it lists; `consume` takes
     * ids out of it (what a destructive pass deleted, and what is gone some other way). Each write
     * happens only when it changes the licence, so a dry run that keeps finding the same orphans
     * leaves the write revision where it was. Only `read` answers ids; the others answer none.
     */
    orphanSweepLicenceReply(
      op: 'record' | 'read' | 'consume',
      ids: string[],
      now: string,
      tenantId: TenantId,
      vouched = false,
      expectedVersionId?: string,
    ): Promise<DoReply<string[]>> {
      return replyOf(async () => {
        const misrouted = orphanSweepVersionRefusal(this.env.SUBSTRAT_VERSION_ID ?? null, expectedVersionId, op !== 'record');
        if (misrouted) throw misrouted;
        await this.ensureMigrations();
        return this.queue.enqueue(async () => {
          await this.refuseOrphanJudgement(tenantId, vouched);
          if (op === 'read') return licensedOrphanIds(doSpineSql(this.sql));
          await this.revision.transaction(async () => {
            if (op === 'record') recordOrphanSweepLicence(doSpineSql(this.sql), ids, now);
            else consumeOrphanSweepLicence(doSpineSql(this.sql), ids);
          });
          return [];
        });
      });
    }

    /**
     * #2314: what the orphan sweep's fence needs from this storage, read without migrating: the
     * tenant its provision receipt names (or null), and whether it holds any attachment row.
     */
    async sweepFenceFacts(): Promise<{ tenant: string | null; holdsAttachments: boolean }> {
      return {
        tenant: this.provisionedFor(),
        holdsAttachments:
          this.hasTable('_substrat_attachments') &&
          this.sql.exec('SELECT 1 FROM _substrat_attachments LIMIT 1').toArray().length > 0,
      };
    }

    /** #2314: why this copy may not judge which attachment bytes are orphans, as a refusal. */
    private async refuseOrphanJudgement(tenantId: TenantId, vouched: boolean): Promise<void> {
      // First, and before any table is read: a reaped store holds none.
      if (await this.isReaped()) {
        throw substratError('conflict', 'refused: this scope copy may not judge orphan attachments, because its storage was reaped');
      }
      const { verdict } = this.tenantVerdict(tenantId);
      const lifecycle = readLifecycle(this.switchSql());
      const why = lifecycle && (lifecycle.scope !== 'active' || lifecycle.tenant !== 'active')
          ? `its lifecycle is not active (scope ${lifecycle.scope}, tenant ${lifecycle.tenant})`
          : verdict === 'foreign' || (verdict !== 'recorded' && !vouched)
            ? `it holds no provision receipt for tenant ${tenantId} (${verdict})`
            : verdict === 'unknown' && !this.holdsData()
              ? 'it holds nothing: this namespace does not hold the scope'
              : this.carriedAwayCopy
            ? 'it is a copy a carry wiped'
            : this.hasTable('_substrat_meta') && this.metaValue(KEPT_DIVERGENT_KEY)
              ? 'it is a kept copy'
              : this.hasTable('_substrat_copy_origin') && this.isCopy()
                ? 'it is a fork or a snapshot'
                : null;
      if (why) throw substratError('conflict', `refused: this scope copy may not judge orphan attachments, because ${why}`);
    }

    /** Look an upload link up without spending it — what the route judges a body against. */
    uploadLinkInspectReply(
      secret: string,
      _tenantId: TenantId,
      _scopeId: ScopeId,
      target?: EntityRef,
      idempotencyKey?: string,
    ): Promise<DoReply<UploadLinkInspection>> {
      return replyOf(async () => {
        await this.ensureMigrations();
        return await this.queue.enqueue(() =>
          inspectUploadLink(
            { sql: doSpineSql(this.sql), now: instant.parse(new Date().toISOString()) },
            secret,
            target,
            idempotencyKey,
          ),
        );
      });
    }

    /** #3139: who a download link reads `attachmentId` as — its minter, while it is live. */
    downloadLinkResolveReply(
      secret: string,
      attachmentId: string,
      _tenantId: TenantId,
      _scopeId: ScopeId,
    ): Promise<DoReply<PrincipalId>> {
      return replyOf(async () => {
        await this.ensureMigrations();
        return await this.queue.enqueue(() =>
          resolveDownloadLink(
            { sql: doSpineSql(this.sql), now: instant.parse(new Date().toISOString()) },
            secret,
            attachmentId,
          ),
        );
      });
    }

    /**
     * #2996 (K-64): spend a store proof on one call, on this scope's queue. The host's store stub
     * asks this before it sends the call, on every transport; see `redeemStoreProof`.
     */
    storeProofRedeemReply(
      secret: string,
      binding: string,
      operation: string,
      principal: string,
    ): Promise<DoReply<null>> {
      return replyOf(async () => {
        await this.ensureMigrations();
        await this.queue.enqueue(() =>
          redeemStoreProof(
            { sql: doSpineSql(this.sql), now: instant.parse(new Date().toISOString()) },
            secret,
            { binding, operation, principal },
          ),
        );
        return null;
      });
    }

    /**
     * B5 (owner decision 2026-12-08): the router's ask whether a store call's proof is one this
     * scope's door spent, for that binding and operation, inside its minute; confirmed once. See
     * `confirmStoreProof`.
     */
    storeProofConfirmReply(secret: string, binding: string, operation: string): Promise<DoReply<null>> {
      return replyOf(async () => {
        await this.ensureMigrations();
        await this.queue.enqueue(() =>
          confirmStoreProof({ sql: doSpineSql(this.sql), now: instant.parse(new Date().toISOString()) }, secret, { binding, operation }),
        );
        return null;
      });
    }

    /**
     * #4315: redeem a source read proof for the platform (`redeemSourceRead`): spent on this scope's
     * queue, then the minter's key checked again under the tenant the platform acts for. The host has
     * held the pair to the directory first (`assertLive`); here a scope this deployment does not hold,
     * or one recorded for another tenant, is refused too, like an unknown proof, before its storage is
     * migrated.
     */
    sourceReadRedeemReply(scopeId: ScopeId, input: SourceReadRedeemBody): Promise<DoReply<SourceReadRedeemed>> {
      return replyOf(async () => {
        if (!(await this.holdsScope()) || this.tenantVerdict(input.tenantId).verdict === 'foreign') throw sourceReadRefused();
        const tenantId = input.tenantId;
        await this.ensureMigrations();
        return redeemSourceRead(
          {
            sql: doSpineSql(this.sql),
            now: instant.parse(new Date().toISOString()),
            queue: (work) => this.queue.enqueue(work),
            readOf: (provider) => this.sourceReadPolicies.get(provider),
            checkAs: async (principal, permission, entity) =>
              (await this.checker.check({ kind: 'principal', id: principal as PrincipalId }, permission, { tenantId, scopeId }, entity)).allowed,
          },
          input.proof,
          input,
        );
      });
    }

    /** #4315: settle a redeemed read's audit row once (`settleSourceRead`); false when there was nothing to settle. */
    sourceReadSettleReply(input: Omit<SourceReadSettleBody, 'scopeId'>): Promise<DoReply<boolean>> {
      return replyOf(async () => {
        if (!(await this.holdsScope())) return false;
        await this.ensureMigrations();
        return this.queue.enqueue(() => settleSourceRead({ sql: doSpineSql(this.sql), now: instant.parse(new Date().toISOString()) }, input));
      });
    }

    /**
     * #4315: redeem a source upload proof for the platform (`redeemSourceUpload`): spent on this
     * scope's queue, then its minter's key checked again under the tenant the platform acts for. A
     * scope this deployment does not hold, or one recorded for another tenant, is refused like an
     * unknown proof.
     */
    sourceUploadRedeemReply(scopeId: ScopeId, input: SourceUploadRedeemBody): Promise<DoReply<SourceUploadRedeemed>> {
      return replyOf(async () => {
        if (!(await this.holdsScope()) || this.tenantVerdict(input.tenantId).verdict === 'foreign') throw sourceUploadRefused();
        const tenantId = input.tenantId;
        await this.ensureMigrations();
        return redeemSourceUpload(
          {
            sql: doSpineSql(this.sql),
            now: instant.parse(new Date().toISOString()),
            queue: (work) => this.queue.enqueue(work),
            writeOf: (provider) => this.sourceWritePolicies.get(provider),
            checkAs: async (principal, permission, entity) =>
              (await this.checker.check({ kind: 'principal', id: principal as PrincipalId }, permission, { tenantId, scopeId }, entity)).allowed,
          },
          input.proof,
          input,
        );
      });
    }

    /** #4315: move an upload session on once (`settleSourceUpload`); false when its state does not admit the move. */
    sourceUploadSettleReply(input: Omit<SourceUploadSettleBody, 'scopeId'>): Promise<DoReply<boolean>> {
      return replyOf(async () => {
        if (!(await this.holdsScope())) return false;
        await this.ensureMigrations();
        return this.queue.enqueue(() => settleSourceUpload({ sql: doSpineSql(this.sql), now: instant.parse(new Date().toISOString()) }, input.sessionId, input.event));
      });
    }

    attachmentListReply(...args: Parameters<ScopeDO['listAttachments']>): Promise<DoReply<AttachmentRecord[]>> {
      return replyOf(() => this.listAttachments(...args));
    }

    attachmentAuthorize(...args: Parameters<ScopeDO['authorizeAttachment']>): Promise<AttachmentRecord | null> {
      return thrownForRpc(() => this.authorizeAttachment(...args));
    }

    attachmentAuthorizeReply(
      ...args: Parameters<ScopeDO['authorizeAttachment']>
    ): Promise<DoReply<AttachmentRecord | null>> {
      return replyOf(() => this.authorizeAttachment(...args));
    }

    systemAttachmentAuthorize(
      ...args: Parameters<ScopeDO['authorizeSystemAttachment']>
    ): Promise<AttachmentRecord | null | SystemDoorMoved> {
      return thrownForRpc(() => this.authorizeSystemAttachment(...args));
    }

    systemAttachmentAuthorizeReply(
      ...args: Parameters<ScopeDO['authorizeSystemAttachment']>
    ): Promise<DoReply<AttachmentRecord | null | SystemDoorMoved>> {
      return replyOf(() => this.authorizeSystemAttachment(...args));
    }

    attachmentRemove(...args: Parameters<ScopeDO['removeAttachment']>): Promise<AttachmentRecord | null> {
      return thrownForRpc(() => this.removeAttachment(...args));
    }

    attachmentRemoveReply(...args: Parameters<ScopeDO['removeAttachment']>): Promise<DoReply<AttachmentRecord | null>> {
      return replyOf(() => this.removeAttachment(...args));
    }

    systemAttachmentRemove(
      ...args: Parameters<ScopeDO['removeSystemAttachment']>
    ): Promise<AttachmentRecord | null | SystemDoorMoved> {
      return thrownForRpc(() => this.removeSystemAttachment(...args));
    }

    systemAttachmentRemoveReply(
      ...args: Parameters<ScopeDO['removeSystemAttachment']>
    ): Promise<DoReply<AttachmentRecord | null | SystemDoorMoved>> {
      return replyOf(() => this.removeSystemAttachment(...args));
    }

    /** #3752: a module's own upload, as `system:<module>` (a container pass's `files.put`). */
    systemAttachmentAddReply(
      ...args: Parameters<ScopeDO['addSystemAttachment']>
    ): Promise<DoReply<AttachmentRecord | SystemDoorMoved>> {
      return replyOf(() => this.addSystemAttachment(...args));
    }

    /** Record an uploaded attachment: write gate + row + `attachment.added`, one txn. */
    private async addAttachment(
      record: AttachmentRecord,
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      // #476: when set, the gate is checked as this CONNECTION (not `principal`, which is
      // then only the ctx.principal placeholder the connector door passes).
      connectionId?: string,
      // An upload-link redemption: the link is spent in this same transaction, recording the
      // hash of the request's idempotency key (#2315).
      uploadLink?: { secret: string; idempotencyKey: string | undefined },
    ): Promise<AttachmentRecord> {
      await this.ensureMigrations();
      const parsed = attachmentRecord.parse(record);
      const gate = this.attachmentGate(parsed.entity.entityType);
      return this.queue.enqueue(async () => {
        // #938: this path commits and emits too, so it takes the same mark-then-settle
        // pair `invoke` takes. Inside the queued body and before the transaction, for
        // the reason it is read there: that is where this call holds the DO to itself.
        const liveSince = this.liveHighWaterMark();
        try {
          await this.revision.transaction(async () => {
            const ctx = this.operationContext(
              principal, tenantId, scopeId, undefined, connectionId,
              undefined, undefined, undefined, 'attachments.upload',
            );
            assertAllowed(await ctx.check(gate.write, parsed.entity));
            // #2314: an id the orphan sweep condemned takes no row, in this same transaction.
            refuseCondemnedAttachment(doSpineSql(this.sql), parsed.id);
            this.sql.exec(
              `INSERT INTO _substrat_attachments
                 (id, entity_type, entity_id, filename, content_type, size, sha256,
                  visibility, created_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              parsed.id,
              parsed.entity.entityType,
              parsed.entity.entityId,
              parsed.filename,
              parsed.contentType,
              parsed.size,
              parsed.sha256,
              parsed.visibility,
              parsed.createdBy,
              parsed.createdAt,
            );
            kernelEmit(ctx, {
              type: ATTACHMENT_ADDED,
              schemaVersion: 1,
              entity: parsed.entity,
              piiClass: 'none',
              payload: { attachment: parsed },
            });
            // #1575: queue its text extraction in the same transaction — a `pending` row
            // and a job run. Nothing is extracted here, so nothing here can fail the upload.
            enqueueAttachmentText(doSpineSql(this.sql), parsed.id, ulid(), new Date().toISOString());
            if (uploadLink !== undefined) {
              await redeemUploadLinkInTransaction(
                {
                  sql: doSpineSql(this.sql),
                  now: instant.parse(new Date().toISOString()),
                  emit: (event) => kernelEmit(ctx, event),
                },
                uploadLink.secret,
                parsed,
                uploadLink.idempotencyKey,
              );
            }
          });
        } catch (err) {
          if (err instanceof PermissionDenied) {
            this.recordDenial(attachSubject(principal, connectionId), tenantId, 'attachments.upload', err, null);
          }
          throw err;
        }
        // #1525: null. An attachment RPC carries no invocation, exactly as its denial
        // records none — so the deliveries it drains name no call rather than a wrong one.
        // The row has COMMITTED, so a failed drain must not reach the caller as a refusal:
        // the host deletes the bytes on a refusal, which would leave this row without them
        // (and a redeemed link spent). An undelivered event stays in the outbox with no
        // delivery row, so the next drain in this scope delivers it.
        try {
          await this.settleCommitted(tenantId, scopeId, liveSince, null);
        } catch (err) {
          console.error('substrat: consumer drain failed after an attachment committed', err);
        }
        return parsed;
      });
    }

    /**
     * The upload's write gate and nothing else (#2516): asked by the host before a streamed body is
     * read, so a connection that may not write costs no object. Checked and recorded exactly as
     * `addAttachment` does, which still checks again when the row is written.
     */
    private async checkAttachmentWrite(
      entity: EntityRef,
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      connectionId?: string,
    ): Promise<null> {
      await this.ensureMigrations();
      const gate = this.attachmentGate(entity.entityType);
      try {
        const ctx = this.operationContext(
          principal, tenantId, scopeId, undefined, connectionId,
          undefined, undefined, undefined, 'attachments.upload',
        );
        assertAllowed(await ctx.check(gate.write, entity));
      } catch (err) {
        if (err instanceof PermissionDenied) {
          this.recordDenial(attachSubject(principal, connectionId), tenantId, 'attachments.upload', err, null);
        }
        throw err;
      }
      return null;
    }

    attachmentCheckWriteReply(...args: Parameters<ScopeDO['checkAttachmentWrite']>): Promise<DoReply<null>> {
      return replyOf(() => this.checkAttachmentWrite(...args));
    }

    /** Records for one entity, newest first — read gate first. */
    private async listAttachments(
      entity: EntityRef,
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      connectionId?: string,
    ): Promise<AttachmentRecord[]> {
      await this.ensureMigrations();
      const gate = this.attachmentGate(entity.entityType);
      try {
        const ctx = this.operationContext(
          principal, tenantId, scopeId, undefined, connectionId,
          undefined, undefined, undefined, 'attachments.list',
        );
        assertAllowed(await ctx.check(gate.read, entity));
      } catch (err) {
        if (err instanceof PermissionDenied) {
          this.recordDenial(attachSubject(principal, connectionId), tenantId, 'attachments.list', err, null);
        }
        throw err;
      }
      const rows = this.sql
        .exec(
          `SELECT id FROM _substrat_attachments WHERE entity_type = ? AND entity_id = ?
           ORDER BY id DESC`,
          entity.entityType,
          entity.entityId,
        )
        .toArray() as unknown as { id: string }[];
      return rows.map((r) => this.attachmentRow(r.id)).filter((r): r is AttachmentRecord => r !== null);
    }

    /**
     * Authorize one attachment (`read` before bytes are served, `write` before a remove is
     * attempted elsewhere) and return its record — null for an id this scope does not know.
     */
    private async authorizeAttachment(
      attachmentId: string,
      mode: 'read' | 'write',
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      connectionId?: string,
      forEventId?: string,
    ): Promise<AttachmentRecord | null> {
      await this.ensureMigrations();
      const record = this.attachmentRow(attachmentId);
      if (!record) return null;
      // #726 remedy B: inside a connector dispatch the authority to read is the
      // DELIVERY, not a standing grant — see `admitByDelivery` in adapter-sqlite for
      // why, and note that the entity is resolved HERE, from this scope's own
      // kernel-stamped outbox row. The platform runs the connector and can name any
      // delivery; it cannot name an entity, which is what keeps the capability from
      // being the caller's assertion about its own reach.
      if (forEventId !== undefined && mode === 'read') {
        try {
          this.admitByDelivery(forEventId, record);
        } catch (err) {
          if (err instanceof PermissionDenied) {
            this.recordDenial(
              attachSubject(principal, connectionId),
              tenantId,
              'attachments.open',
              err,
              null,
            );
          }
          throw err;
        }
        return record;
      }
      const gate = this.attachmentGate(record.entity.entityType);
      try {
        const ctx = this.operationContext(
          principal, tenantId, scopeId, undefined, connectionId,
          undefined, undefined, undefined, 'attachments.open',
        );
        assertAllowed(await ctx.check(mode === 'read' ? gate.read : gate.write, record.entity));
      } catch (err) {
        if (err instanceof PermissionDenied) {
          this.recordDenial(attachSubject(principal, connectionId), tenantId, 'attachments.open', err, null);
        }
        throw err;
      }
      return record;
    }

    /**
     * #119 / #3434: a module's purge-only keys, withheld from its system principal's attachment
     * checks as from every system check but the purge sweep's own invoke — so holding the purge
     * key never admits an `open` or a `remove` of a file.
     */
    private systemAttachmentWithheld(moduleId: ModuleId): ReadonlySet<string> | undefined {
      return withheldKeysFor(this.purgeOnlyKeys.get(moduleId), undefined, false);
    }

    /** Authorize a job's read as its registered module, never as a person. */
    private async authorizeSystemAttachment(
      attachmentId: string,
      moduleId: ModuleId,
      tenantId: TenantId,
      scopeId: ScopeId,
      /** #1834: the instance the system door's gate read; see `invoke`. */
      systemDoorInstance?: string,
    ): Promise<AttachmentRecord | null | SystemDoorMoved> {
      await this.ensureMigrations();
      let systemDoor: SystemDoorPass;
      try {
        systemDoor = this.assertSystemDoor(moduleId, systemDoorInstance)!;
      } catch (err) {
        if (err instanceof SystemDoorMovedError) return SYSTEM_DOOR_MOVED;
        throw err;
      }
      if (!this.modules.has(moduleId)) {
        throw substratError('not_found', `module not registered in this scope: ${moduleId}`);
      }
      const record = this.attachmentRow(attachmentId);
      if (!record) return null;
      const gate = this.attachmentGate(record.entity.entityType);
      try {
        const ctx = this.operationContext(
          this.systemPrincipal, tenantId, scopeId, undefined, undefined,
          systemDoor, undefined, undefined, 'attachments.open',
          undefined, [], undefined, undefined, undefined, this.systemAttachmentWithheld(moduleId),
        );
        assertAllowed(await ctx.check(gate.read, record.entity));
      } catch (err) {
        if (err instanceof PermissionDenied) {
          this.recordDenial({ kind: 'system', id: moduleId }, tenantId, 'attachments.open', err, null);
        }
        throw err;
      }
      return record;
    }

    /** Remove an attachment's metadata fact: write gate + delete + `attachment.removed`. */
    private async removeAttachment(
      attachmentId: string,
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      connectionId?: string,
    ): Promise<AttachmentRecord | null> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () => {
        const record = this.attachmentRow(attachmentId);
        if (!record) return null;
        const gate = this.attachmentGate(record.entity.entityType);
        // #938: same mark-then-settle pair as the upload path above.
        const liveSince = this.liveHighWaterMark();
        try {
          await this.revision.transaction(async () => {
            const ctx = this.operationContext(
              principal, tenantId, scopeId, undefined, connectionId,
              undefined, undefined, undefined, 'attachments.remove',
            );
            // #3434: the write key, or the target's remove key when it declares one.
            assertAllowed(await decideAttachmentRemove((p, e) => ctx.check(p, e), gate, record.entity));
            this.sql.exec('DELETE FROM _substrat_attachments WHERE id = ?', attachmentId);
            kernelEmit(ctx, {
              type: ATTACHMENT_REMOVED,
              schemaVersion: 1,
              entity: record.entity,
              piiClass: 'none',
              payload: { attachment: record },
            });
          });
        } catch (err) {
          if (err instanceof PermissionDenied) {
            this.recordDenial(attachSubject(principal, connectionId), tenantId, 'attachments.remove', err, null);
          }
          throw err;
        }
        // #1525: null. An attachment RPC carries no invocation, exactly as its denial
        // records none — so the deliveries it drains name no call rather than a wrong one.
        await this.settleCommitted(tenantId, scopeId, liveSince, null);
        return record;
      });
    }

    /**
     * #3434: remove an attachment's metadata fact as a registered module's system principal — a
     * retention schedule deleting a file it never uploaded. The system door's pin first, exactly
     * as `authorizeSystemAttachment` and a system invoke take it; then the gate a person's remove
     * meets (the write key, or the declared remove key), checked as `system:<moduleId>`, so the
     * kill switch applies as it does to any system check, and the module's purge-only keys are
     * withheld (`systemAttachmentWithheld`). The row
     * and `attachment.removed` commit together, the event attributed to the module.
     */
    private async removeSystemAttachment(
      attachmentId: string,
      moduleId: ModuleId,
      tenantId: TenantId,
      scopeId: ScopeId,
      /** #1834: the instance the system door's gate read; see `invoke`. */
      systemDoorInstance?: string,
    ): Promise<AttachmentRecord | null | SystemDoorMoved> {
      await this.ensureMigrations();
      let systemDoor: SystemDoorPass;
      try {
        systemDoor = this.assertSystemDoor(moduleId, systemDoorInstance)!;
      } catch (err) {
        if (err instanceof SystemDoorMovedError) return SYSTEM_DOOR_MOVED;
        throw err;
      }
      if (!this.modules.has(moduleId)) {
        throw substratError('not_found', `module not registered in this scope: ${moduleId}`);
      }
      return this.queue.enqueue(async () => {
        const record = this.attachmentRow(attachmentId);
        if (!record) return null;
        const gate = this.attachmentGate(record.entity.entityType);
        const liveSince = this.liveHighWaterMark();
        try {
          await this.revision.transaction(async () => {
            const ctx = this.operationContext(
              this.systemPrincipal, tenantId, scopeId, undefined, undefined,
              systemDoor, undefined, undefined, 'attachments.remove',
              undefined, [], undefined, undefined, undefined, this.systemAttachmentWithheld(moduleId),
            );
            assertAllowed(await decideAttachmentRemove((p, e) => ctx.check(p, e), gate, record.entity));
            this.sql.exec('DELETE FROM _substrat_attachments WHERE id = ?', attachmentId);
            kernelEmit(ctx, {
              type: ATTACHMENT_REMOVED,
              schemaVersion: 1,
              entity: record.entity,
              piiClass: 'none',
              payload: { attachment: record },
            });
          });
        } catch (err) {
          if (err instanceof PermissionDenied) {
            this.recordDenial({ kind: 'system', id: moduleId }, tenantId, 'attachments.remove', err, null);
          }
          throw err;
        }
        await this.settleCommitted(tenantId, scopeId, liveSince, null);
        return record;
      });
    }

    /**
     * #3752: record a file a module wrote itself — a container pass's output — as `system:<module>`:
     * the target's write key, checked with the module's purge-only keys withheld, as `remove` is, and
     * refused while the module is switched off on this scope (the system door). The bytes are already in
     * the blob store; the host deletes them when this refuses. `createdBy` is the module's actor, JSON.
     */
    private async addSystemAttachment(
      record: AttachmentRecord,
      moduleId: ModuleId,
      tenantId: TenantId,
      scopeId: ScopeId,
      /** #1834: the instance the system door's gate read; see `invoke`. */
      systemDoorInstance?: string,
    ): Promise<AttachmentRecord | SystemDoorMoved> {
      await this.ensureMigrations();
      let systemDoor: SystemDoorPass;
      try {
        systemDoor = this.assertSystemDoor(moduleId, systemDoorInstance)!;
      } catch (err) {
        if (err instanceof SystemDoorMovedError) return SYSTEM_DOOR_MOVED;
        throw err;
      }
      if (!this.modules.has(moduleId)) {
        throw substratError('not_found', `module not registered in this scope: ${moduleId}`);
      }
      const parsed = attachmentRecord.parse(record);
      if (parsed.createdBy !== JSON.stringify({ system: moduleId })) {
        throw substratError('validation_failed', `a module's own file is created by ${JSON.stringify({ system: moduleId })}`);
      }
      const gate = this.attachmentGate(parsed.entity.entityType);
      return this.queue.enqueue(async () => {
        const liveSince = this.liveHighWaterMark();
        try {
          await this.revision.transaction(async () => {
            const ctx = this.operationContext(
              this.systemPrincipal, tenantId, scopeId, undefined, undefined,
              systemDoor, undefined, undefined, 'attachments.upload',
              undefined, [], undefined, undefined, undefined, this.systemAttachmentWithheld(moduleId),
            );
            assertAllowed(await ctx.check(gate.write, parsed.entity));
            refuseCondemnedAttachment(doSpineSql(this.sql), parsed.id);
            this.sql.exec(
              `INSERT INTO _substrat_attachments
                 (id, entity_type, entity_id, filename, content_type, size, sha256,
                  visibility, created_by, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              parsed.id,
              parsed.entity.entityType,
              parsed.entity.entityId,
              parsed.filename,
              parsed.contentType,
              parsed.size,
              parsed.sha256,
              parsed.visibility,
              parsed.createdBy,
              parsed.createdAt,
            );
            kernelEmit(ctx, {
              type: ATTACHMENT_ADDED,
              schemaVersion: 1,
              entity: parsed.entity,
              piiClass: 'none',
              payload: { attachment: parsed },
            });
            enqueueAttachmentText(doSpineSql(this.sql), parsed.id, ulid(), new Date().toISOString());
          });
        } catch (err) {
          if (err instanceof PermissionDenied) {
            this.recordDenial({ kind: 'system', id: moduleId }, tenantId, 'attachments.upload', err, null);
          }
          throw err;
        }
        try {
          await this.settleCommitted(tenantId, scopeId, liveSince, null);
        } catch (err) {
          console.error('substrat: consumer drain failed after an attachment committed', err);
        }
        return parsed;
      });
    }

    // -- attachment text (#1575) ---------------------------------------------------

    /**
     * Extracted-text search as `ctx`'s subject: authorized first — the check `open` makes,
     * the target's read key on the owning entity — then matched over readable owners only
     * (`searchAttachments`). The term and the limit are judged here again, never trusted
     * from the coordinator.
     */
    private searchAttachmentsAs(ctx: OperationContext, term: string, limit: number): Promise<AttachmentRecord[]> {
      return searchAttachments(
        doSpineSql(this.sql),
        { targets: this.attachmentTargets, check: (permission, entity) => ctx.check(permission, entity), fence: contextFence(ctx) },
        term,
        limit,
      );
    }

    /**
     * #1575: `ScopeAttachments.search` for a principal or a connection. Its failure travels as
     * DATA, the capability verbs' envelope, because a throw across this RPC keeps only its
     * message — and the too-many-owners refusal's `reason` is what a UI explains it by.
     */
    async attachmentSearch(
      term: string,
      limit: number,
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      connectionId?: string,
    ): Promise<CapabilityAttachmentReply<AttachmentRecord[]>> {
      await this.ensureMigrations();
      return replyOf(() => {
        const ctx = this.operationContext(
          principal, tenantId, scopeId, undefined, connectionId,
          undefined, undefined, undefined, 'attachments.search',
        );
        return this.searchAttachmentsAs(ctx, term, limit);
      });
    }

    /**
     * #1575: the extraction job's read of one record. No gate, deliberately — extraction
     * is the kernel's own derivation and the coordinator is its only caller; what a person
     * learns is gated at search.
     */
    async attachmentTextSource(attachmentId: string): Promise<AttachmentRecord | null> {
      await this.ensureMigrations();
      return this.attachmentRow(attachmentId);
    }

    /**
     * #1575: write one extraction outcome, guarded on the attachment still existing.
     * Through the queue, so it can never land inside an invoke's or an upload's open
     * transaction and roll back with it.
     */
    async attachmentTextRecord(attachmentId: string, outcome: ExtractionOutcome): Promise<boolean> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () =>
        this.revision.transactionSync(() =>
          recordAttachmentText(doSpineSql(this.sql), attachmentId, outcome, new Date().toISOString()),
        ),
      );
    }

    /**
     * #1575: start the scope's kernel walks over its attachments — the one-shot backfill, and
     * the recheck for `extractorSet` when the host names one — unless each is marked or the
     * scope holds no attachments (both read before they write, so a marked scope writes
     * nothing — and moves no write revision — on every drive). The set is the host's: the DO
     * holds no extractors.
     *
     * One call for both, because the drive makes it for every scope on every pass: a second
     * call would be a second DO request per scope per sweep. The name predates the recheck and
     * stays, so a host and a DO a deploy has not yet brought level still talk: an older DO
     * ignores the argument, and an older host sends none, which starts no recheck.
     */
    async attachmentTextBackfillStart(extractorSet?: string): Promise<void> {
      await this.ensureMigrations();
      await this.queue.enqueue(async () =>
        this.revision.transactionSync(() => {
          const at = new Date().toISOString();
          startAttachmentTextBackfill(doSpineSql(this.sql), ulid(), at);
          if (typeof extractorSet === 'string') startAttachmentTextRecheck(doSpineSql(this.sql), extractorSet, ulid(), at);
        }),
      );
    }

    /** #1575: one backfill batch, in one transaction (`queueAttachmentTextBackfill`). */
    async attachmentTextBackfillBatch(after: string | null): Promise<AttachmentTextBackfillBatch> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () =>
        this.revision.transactionSync(() =>
          queueAttachmentTextBackfill(doSpineSql(this.sql), after, ulid, new Date().toISOString()),
        ),
      );
    }

    /** One page of the recheck's walk — a read; which rows an extractor reads is the host's call. */
    async attachmentTextRecheckPage(after: string | null): Promise<AttachmentTextRecheckPage> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () => readAttachmentTextRecheckPage(doSpineSql(this.sql), after));
    }

    /** Re-queue these, each only while still `unsupported` with no live run, in one transaction (`requeueUnsupportedAttachmentText`). */
    async attachmentTextRequeueUnsupported(attachmentIds: readonly string[]): Promise<number> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () =>
        this.revision.transactionSync(() =>
          requeueUnsupportedAttachmentText(doSpineSql(this.sql), attachmentIds, ulid, new Date().toISOString()),
        ),
      );
    }

    // -- attachments through a capability (#1686) -------------------------------
    // The coordinator hashed the session token; only the hash arrives. Each verb resolves it
    // INSIDE the queue, as `invoke` does, so nothing can revoke between the resolution and
    // the check — and a revoke or an expiry refuses the very next call. Reads are the
    // ordinary checker's, as `{ capability }`: its keys, its subtree, its minter's authority
    // now. Writes are refused whatever the keys say. No verb here takes a use.

    /**
     * Resolve the session and run `fn` as the capability; a refused check lands in the
     * denial log against `{ capability }`. A dead session throws before `fn` (no K-35 row).
     *
     * THE ORDER, for every verb: the session (here), then the target lookup, then the
     * check. So `attachmentGate` is only ever called inside `fn`: a dead link is told
     * `unauthenticated` and learns nothing about which entity types take attachments.
     *
     * The answer is an ENVELOPE, `invoke`'s: a failure travels as a value (`toWireFailure`)
     * because a throw across this boundary keeps only its message, and the caller has to
     * tell `permission_denied` from `unauthenticated` from `forbidden` — a 403, a 401 and a
     * 403 of a different kind to whoever is downloading.
     */
    private asCapability<T>(
      sessionHash: string,
      tenantId: TenantId,
      scopeId: ScopeId,
      operation: string,
      fn: (ctx: OperationContext, capability: CapabilityId) => Promise<T>,
    ): Promise<CapabilityAttachmentReply<T>> {
      return this.queue.enqueue(async () => {
        let capability: CapabilityId;
        try {
          capability = resolveCapabilitySession(
            doSpineSql(this.sql),
            sessionHash,
            instant.parse(new Date().toISOString()),
            operation,
            true,
          );
        } catch (err) {
          return { failure: toWireFailure(err) };
        }
        try {
          const ctx = this.operationContext(
            // A placeholder the subject never reads, as on the invoke path: `capabilityId`
            // is what the context acts as.
            capability as unknown as PrincipalId,
            tenantId, scopeId, undefined, undefined, undefined, undefined, undefined, operation,
            capability,
          );
          return { value: await fn(ctx, capability) };
        } catch (err) {
          if (err instanceof PermissionDenied) {
            this.recordDenial({ kind: 'capability', id: capability }, tenantId, operation, err, null);
          }
          return { failure: toWireFailure(err) };
        }
      });
    }

    async capabilityAttachmentList(
      entity: EntityRef,
      sessionHash: string,
      tenantId: TenantId,
      scopeId: ScopeId,
    ): Promise<CapabilityAttachmentReply<AttachmentRecord[]>> {
      await this.ensureMigrations();
      return this.asCapability(sessionHash, tenantId, scopeId, 'attachments.list', async (ctx) => {
        const gate = this.attachmentGate(entity.entityType);
        assertAllowed(await ctx.check(gate.read, entity));
        const rows = this.sql
          .exec(
            `SELECT id FROM _substrat_attachments WHERE entity_type = ? AND entity_id = ?
             ORDER BY id DESC`,
            entity.entityType,
            entity.entityId,
          )
          .toArray() as unknown as { id: string }[];
        return rows
          .map((r) => this.attachmentRow(r.id))
          .filter((r): r is AttachmentRecord => r !== null);
      });
    }

    /** The record of an attachment the capability may read, or null for an unknown id. */
    async capabilityAttachmentOpen(
      attachmentId: string,
      sessionHash: string,
      tenantId: TenantId,
      scopeId: ScopeId,
    ): Promise<CapabilityAttachmentReply<AttachmentRecord | null>> {
      await this.ensureMigrations();
      return this.asCapability(sessionHash, tenantId, scopeId, 'attachments.open', async (ctx) => {
        const record = this.attachmentRow(attachmentId);
        if (!record) return null;
        const gate = this.attachmentGate(record.entity.entityType);
        assertAllowed(await ctx.check(gate.read, record.entity));
        return record;
      });
    }

    /** #1575: extracted-text search as the capability — its keys, its subtree, its minter now. */
    async capabilityAttachmentSearch(
      term: string,
      limit: number,
      sessionHash: string,
      tenantId: TenantId,
      scopeId: ScopeId,
    ): Promise<CapabilityAttachmentReply<AttachmentRecord[]>> {
      await this.ensureMigrations();
      return this.asCapability(sessionHash, tenantId, scopeId, 'attachments.search', (ctx) =>
        this.searchAttachmentsAs(ctx, term, limit),
      );
    }

    /**
     * Refuse an upload or a remove through a capability, and record it. Throws for an
     * unknown attachment id too — the same answer either way — but only a known target has
     * a write key for the denial log to record.
     */
    async capabilityAttachmentRefuseWrite(
      sessionHash: string,
      tenantId: TenantId,
      scopeId: ScopeId,
      operation: 'attachments.upload' | 'attachments.remove',
      target: { entityType: string } | { attachmentId: string },
    ): Promise<CapabilityAttachmentReply<never>> {
      await this.ensureMigrations();
      return this.asCapability(sessionHash, tenantId, scopeId, operation, async (_ctx, capability) => {
        const entityType =
          'entityType' in target
            ? target.entityType
            : this.attachmentRow(target.attachmentId)?.entity.entityType;
        throw capabilityAttachmentWriteRefused(
          capability,
          operation,
          { tenantId, scopeId },
          entityType === undefined ? undefined : this.attachmentGate(entityType).write,
        );
      });
    }

    /** The kernel's schedule-switch SQL (#1666), over this DO's storage. */
    private switchSql(): SwitchSql {
      return switchSqlOver(this.sql);
    }

    /**
     * Where a module's schedules stand on this scope (#383, #1666) — the kernel's
     * `systemScheduleState`, the predicate the pure adapter runs too: `on` with a live
     * `system:<moduleId>` grant, `off` while the kill switch's marker is live, whatever
     * else is, and `ungranted` on a scope that never ran the module (a foreign vertical's,
     * which the sweep skips quietly).
     */
    async systemScheduleState(moduleId: string): Promise<SystemScheduleState> {
      return systemScheduleState(this.switchSql(), moduleId, new Date().toISOString());
    }

    /**
     * #1834: the system door's state read — `systemScheduleState`, and the instance that
     * answered it. The door consults the rewind hold after this read and pins every call it
     * then makes to this instance (`assertSystemDoor`).
     */
    async systemDoorState(moduleId: string): Promise<{ state: SystemScheduleState; instance: string }> {
      return { state: await this.systemScheduleState(moduleId), instance: this.instanceId };
    }

    /**
     * #1834: the system door's check on this side, and the ONLY maker of the `SystemDoorPass`
     * the operation context needs to act as `system:<moduleId>`. A call acting as a module must
     * carry the instance the host's door gate read (refused without one: no door gated it), and
     * is refused on any other instance. A PITR restore always restarts this object, so a call
     * landing on a new instance may meet rewound storage whose module the gate never checked
     * against the rewind hold. Both are refused before anything opens; the moved one is the
     * module-private `SystemDoorMovedError`, which the RPC answers as `SystemDoorMoved`, so the door
     * gates again and retries. No module, no pass.
     */
    private assertSystemDoor(moduleId: string | undefined, expected: string | undefined): SystemDoorPass | undefined {
      if (moduleId === undefined) return undefined;
      this.assertDoorPin(`module '${moduleId}'`, 'system door', expected);
      return { moduleId, [SYSTEM_DOOR_PASSED]: true };
    }

    /** #2029: the peer door's pin, for a call acting as `vertical:<slug>` — `assertDoorPin`. */
    private assertPeerDoor(vertical: string, expected: string | undefined): void {
      this.assertDoorPin(`app '${vertical}'`, 'peer door', expected);
    }

    /**
     * #2029: the peer door's pin for an RPC that answers a missed pin as `SystemDoorMoved` rather
     * than through `invoke`'s envelope: true when it missed. A call with no pin still throws.
     */
    private peerDoorMoved(vertical: string, expected: string | undefined): boolean {
      try {
        this.assertPeerDoor(vertical, expected);
        return false;
      } catch (err) {
        if (err instanceof SystemDoorMovedError) return true;
        throw err;
      }
    }

    /**
     * #1834's pin, for any door (#2029: the peer door's too). A call acting as a switched subject
     * must carry the instance the host's door gate read, and is refused on any other instance —
     * the moved one as the module-private `SystemDoorMovedError`, so the door re-gates.
     */
    private assertDoorPin(what: string, door: 'system door' | 'peer door', expected: string | undefined): void {
      // Strict, and deliberately so: no pin means no door gated this call, so it is refused rather
      // than run unchecked. The one innocent caller is a worker a deploy behind, still running host
      // code from before the pin, during a rolling deploy. Its refusal is transient: the host and this
      // object ship in the same bundle, so the window lasts as long as the rollout. Nothing ran, and
      // the reason says "not now" (`SYSTEM_DOOR_WAIT`) to whoever reads it: a schedule fires on the
      // next pass, a job run retries on its next drive, and a peer caller retries.
      if (expected === undefined) {
        throw substratError('forbidden', `a call acting as ${what} reached this scope without passing the ${door}`, {
          reason: SYSTEM_DOOR_WAIT,
        });
      }
      if (expected !== this.instanceId) {
        throw new SystemDoorMovedError(`the scope restarted after the ${door}'s gate read it; gate it again`);
      }
    }

    /**
     * The pre-#1666 read, kept for ONE reason: a coordinator a deploy behind this DO still
     * calls it. It answers the new question, not the old one — the old predicate counted any
     * live `system:` tuple, and the kill switch's OFF marker is one, so an old coordinator
     * asking the old question would run a switched-off scope's schedules.
     */
    async hasSystemGrant(moduleId: string): Promise<boolean> {
      return (await this.systemScheduleState(moduleId)) === 'on';
    }

    /**
     * `grantToSystem`'s scope-level write (#1666): the explicit grant — `INSERT OR REPLACE`,
     * as `writeTuple` — EXCEPT while the module's schedule kill switch is off, when it writes
     * nothing and answers `false`. The check and the write are one queued unit, so no switch
     * can move between them. Restore is the lever; a grant is not.
     */
    async writeSystemGrant(
      moduleId: string,
      relation: string,
      object: string,
      expiresAt: string | null,
    ): Promise<boolean> {
      return this.queue.enqueue(() => {
        if (systemSwitchedOff(this.switchSql(), moduleId)) return false;
        writeExplicitTupleIn(this.switchSql(), `system:${moduleId}`, relation, object, { kind: 'replace', expiresAt });
        return true;
      });
    }

    async writeSystemGrantAndAuditIntent(moduleId: string, relation: string, object: string, expiresAt: string | null): Promise<boolean> {
      return this.writeSystemGrant(moduleId, relation, object, expiresAt);
    }

    /**
     * Move a module's schedule switch on this scope (#1666) — the kernel's
     * `switchSystemSchedules`, serialized on the queue with every other tuple write and run
     * as one `transactionSync`, so its reads and writes are one unit.
     */
    async switchSystemSchedules(
      moduleId: string,
      scopeId: string,
      to: 'on' | 'off',
      at: string,
      tenantHeld = false,
      /** #2045: the switch call's fence — the scope refuses a move older than the one it applied. */
      fence?: string,
    ): Promise<SwitchOutcome & { instance: string }> {
      const outcome = await this.queue.enqueue(() =>
        this.revision.transactionSync(() =>
          switchSystemSchedules(this.switchSql(), { moduleId, scopeId, to, at, tenantHeld, fence }),
        ),
      );
      // #1819: the instance that applied it, which the rewind hold's release rule reads.
      return { ...outcome, instance: this.instanceId };
    }

    /**
     * The replay lever on this scope (#1705 PR 3): the kernel's `moveImportCursor`, queued with
     * every `importApply` on this scope and run as one `transactionSync`. A delivery on the same
     * edge is therefore wholly before the move, or refused by its compare-and-set after it.
     * Migrated first: the rows a replay moves aside go to `_substrat_import_replays`.
     */
    async importCursorMove(input: ImportCursorMoveAt & { now: number }): Promise<ImportCursorMoved> {
      await this.ensureMigrations();
      // The consumer's own running imports decide whether the edge exists: read here, in the
      // deployment whose handlers would run, never from the platform's request.
      const imports = this.crossVertical.consumes();
      return this.queue.enqueue(() =>
        this.revision.transactionSync(() => moveImportCursor(this.switchSql(), { ...input, imports })),
      );
    }

    /**
     * Move one PEER's kill switch on this scope (#1706) — the kernel's `switchPeer`, which is
     * the schedule switch's statement with a `vertical:` subject. Queued, one transaction.
     */
    async switchPeer(
      vertical: string,
      scopeId: string,
      to: 'on' | 'off',
      at: string,
      /** #2030: the directory holds a live tenant-level `vertical:` grant for the peer. */
      tenantHeld = false,
      /** #2045: the switch call's fence — the scope refuses a move older than the one it applied. */
      fence?: string,
    ): Promise<SwitchOutcome & { instance: string }> {
      const outcome = await this.queue.enqueue(() =>
        this.revision.transactionSync(() =>
          switchPeer(this.switchSql(), { vertical, scopeId, to, at, tenantHeld, fence }),
        ),
      );
      // #2029: the instance that applied it, which the rewind hold's release rule reads.
      return { ...outcome, instance: this.instanceId };
    }

    /**
     * #2029: the peer door's state read — where one peer stands here (`subjectGrantState` over its
     * subject, the predicate `admitPeer` refuses on), and the instance that answered it. The door
     * consults the rewind hold after this read and pins every call it then makes to this instance.
     */
    async peerDoorState(vertical: string): Promise<{ state: SystemScheduleState; instance: string }> {
      return {
        state: subjectGrantState(this.switchSql(), peerSubjectRef(vertical), new Date().toISOString()),
        instance: this.instanceId,
      };
    }

    /**
     * Does peer `vertical` hold each key at this scope's node now (#1706) — the checker's own
     * `covers`, queued so no invoke's open transaction is read half-done. The subject's `scope`
     * is the target scope only to satisfy the type: `covers` records nothing, and the tuple ref
     * it walks is the slug alone.
     */
    async peerCovers(
      tenantId: TenantId,
      scopeId: ScopeId,
      vertical: string,
      permissions: PermissionKey[],
      /** #2029: the instance the peer door's gate read; on another, nothing is read. */
      doorInstance?: string,
    ): Promise<PeerCoverage[] | SystemDoorMoved> {
      if (this.peerDoorMoved(vertical, doorInstance)) return SYSTEM_DOOR_MOVED;
      return this.peerCoverage(tenantId, scopeId, vertical, permissions);
    }

    /** `peerCovers`' read, for this object's own callers, which gated the peer themselves. */
    private async peerCoverage(
      tenantId: TenantId,
      scopeId: ScopeId,
      vertical: string,
      permissions: PermissionKey[],
    ): Promise<PeerCoverage[]> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () => {
        const coverage = await this.checker.covers(
          { kind: 'vertical', id: vertical, scope: scopeId },
          permissions,
          { tenantId, scopeId },
        );
        const missing = new Set<string>(coverage.covered ? [] : coverage.missing);
        return permissions.map((permission) => ({ permission, held: !missing.has(permission) }));
      });
    }

    /**
     * `ctx.canAssign`'s bound for a principal the host names (#1931), queued like `peerCovers`
     * so no invoke's open transaction is read half-done. `null` when the tenant defines no such
     * role: a typed error thrown here would reach the host flattened, so the host types it.
     */
    async canAssignFor(
      tenantId: TenantId,
      scopeId: ScopeId,
      principal: PrincipalId,
      roleKey: string,
      /** #1184: bound at the TENANT node instead — a membership executor assigning tenant-wide. */
      atTenant = false,
    ): Promise<Coverage | null> {
      await this.ensureMigrations();
      return this.queue.enqueue(() =>
        this.assignmentBound({ kind: 'principal', id: principal }, tenantId, atTenant ? null : scopeId, roleKey),
      );
    }

    /**
     * Check and grant in one serialized scope task; a refusal never writes a tuple. `refused` (#2430)
     * is a role carrying a key reserved to a system principal, answered as data so its text survives
     * the hop and the coordinator types it.
     */
    async assignScopeRoleBoundedFor(
      tenantId: TenantId,
      scopeId: ScopeId,
      caller: PrincipalId,
      assignee: PrincipalId,
      roleKey: string,
      /** K-82: who writes, with the calling view's attribution; absent, the door and the caller alone. */
      writer?: ScopeRoleWriter,
    ): Promise<Coverage | null | { refused: string }> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () => {
        const refused = await this.reservedRoleRefusalFor(tenantId, roleKey, 'person');
        if (refused) return { refused };
        const bound = await this.assignmentBound({ kind: 'principal', id: caller }, tenantId, scopeId, roleKey);
        if (bound?.covered) {
          this.inRoleUnit(() => {
            applyScopeRoleChange(this.switchSql(), scopeId, assignee, { revoke: [], grant: roleKey }, new Date().toISOString());
            this.recordMembershipHere(tenantId, scopeId, {
              ...(writer ?? { door: 'assignScopeRoleBounded', actor: caller }), principal: assignee, granted: [roleKey], revoked: [], take: false,
            });
          });
        }
        return bound;
      });
    }

    /** The scope's live scope-level role assignments, or one principal's (#1150). */
    async scopeRoleHoldersFor(scopeId: ScopeId, principal?: PrincipalId): Promise<ScopeRoleHolder[]> {
      await this.ensureMigrations();
      return this.queue.enqueue(() => scopeRoleHolders(this.switchSql(), scopeId, new Date().toISOString(), principal));
    }

    /**
     * The kernel's `changeScopeRole` in one serialized scope task (#1150). Its two refusals come
     * back as values: an error thrown here crosses the RPC flattened, so the coordinator types them.
     */
    async changeScopeRoleBoundedFor(
      tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId, from: string, to: string,
      /** K-82: as `assignScopeRoleBoundedFor`'s. */
      writer?: ScopeRoleWriter,
    ): Promise<Coverage | 'not-held' | 'unknown-to' | { refused: string }> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () => {
        // #2430: the role moved TO is conferred by a person; the one moved from is only taken back.
        const refused = await this.reservedRoleRefusalFor(tenantId, to, 'person');
        if (refused) return { refused };
        return changeScopeRole(
          this.switchSql(), scopeId, principal, from, to, new Date().toISOString(), this.roleBound(caller, tenantId, scopeId),
          (run) => this.revision.transactionSync(run),
          // K-82: the role it takes raises the fence, in the same transaction as the move.
          (change) => this.recordMembershipHere(tenantId, scopeId, {
            ...(writer ?? { door: 'changeScopeRoleBounded', actor: caller }), principal, granted: change.granted, revoked: change.revoked, take: change.revoked.length > 0,
          }),
        );
      });
    }

    /**
     * #2430: why `roleKey` may not be conferred through `door` here, or null — the tenant's role as
     * the checker expands it (`controlPlaneReader`), against the keys this class's modules reserve.
     * A role the tenant does not define is left to the door's own answer for it. A person's door reads
     * the role even when this class reserves nothing (#2447): a role stored `holder: 'system'` is
     * never a person's, whatever this class knows. Accepted cost: on a class that reserves nothing, an
     * invite, a role change and a `canAssign` read the role here and again for the bound, which on a
     * scope still reading the shared directory is one more ControlPlaneDO round trip per call. These
     * doors are a person acting, not a hot path, so one read is not threaded through both.
     */
    async reservedRoleRefusalFor(tenantId: TenantId, roleKey: string, door: 'person' | 'platform'): Promise<string | null> {
      // #2993 part 3: a role the vertical declares on other scope types only does not exist here.
      const typed = scopeTypeRoleRefusal(scopeTypePlan, this.scopeType(), roleKey);
      if (typed) return typed;
      if (door === 'platform' && this.reservedKeys.size === 0) return null;
      const role = await this.controlPlaneReader().getRole(tenantId, roleKey);
      return role ? reservedRoleRefusal(role, this.reservedKeys, door) : null;
    }

    /**
     * #2430: `reservedRoleRefusalFor` for a caller that names no tenant — `assignScopeRole` — read
     * against the tenant this scope's provisioning receipt names.
     *
     * A scope from before receipts (#1738) names its tenants only through the role rows it was
     * projected (`tenantVerdict`'s inference), and each of those tenants is judged through the
     * same reader the checker expands the role with (`controlPlaneReader`): the scope's own rows
     * once it reads locally, the control plane's definition otherwise. So a stale or partial
     * projection is never what decides for a checker that does not read it. A scope with no role
     * row names no tenant: reading locally it expands nothing, so nothing is refused, but a checker
     * reading the control plane would expand whichever tenant's role a later call names, which this
     * door cannot know, so it refuses.
     */
    async reservedRoleRefusalHere(roleKey: string, door: 'person' | 'platform'): Promise<string | null> {
      // #2993 part 3: as `reservedRoleRefusalFor`, which the early return below would skip.
      const typed = scopeTypeRoleRefusal(scopeTypePlan, this.scopeType(), roleKey);
      if (typed) return typed;
      if (door === 'platform' && this.reservedKeys.size === 0) return null;
      const tenantId = this.provisionedFor();
      if (tenantId) return this.reservedRoleRefusalFor(tenantId as TenantId, roleKey, door);
      const tenants = this.hasTable('_substrat_roles')
        ? (this.sql.exec('SELECT DISTINCT tenant_id FROM _substrat_roles').toArray() as { tenant_id: string }[]).map((r) => r.tenant_id as TenantId)
        : [];
      for (const projected of tenants) {
        const refusal = await this.reservedRoleRefusalFor(projected, roleKey, door);
        if (refusal) return refusal;
      }
      // A class that reserves nothing has nothing to rule out here, at either door (#2447 keeps that).
      if (tenants.length === 0 && this.reservedKeys.size > 0 && this.permissionSourceIsRemote()) {
        return (
          `role '${roleKey}' cannot be judged here: this scope has no provisioning receipt and no projected role, and its ` +
          "checks read roles from the control plane, so which tenant's definition a check expands is unknown and a key " +
          'reserved to a system principal cannot be ruled out. Provision the scope first.'
        );
      }
      return null;
    }

    /** #2430: why a raw grant of `permissions` is refused against this class's reservations, or null. */
    async reservedGrantRefusalFor(permissions: string[]): Promise<string | null> {
      return reservedGrantRefusal(permissions, this.reservedKeys);
    }

    /** #2430: why a reconcile of declared `shapes` is refused against this class's reservations, or null. */
    async reservedShapeRefusalFor(shapes: { entityType: string; permissions: string[] }[]): Promise<string | null> {
      return reservedShapeRefusal(shapes, this.reservedKeys);
    }

    /**
     * #2447: the tenant's roles as this scope stores them, and the role keys anyone but a system
     * principal holds a live scope-level seat in here — what a role
     * set defined on this scope, or a role definition fanned out to it, is judged against.
     */
    async roleStateHere(tenantId: TenantId): Promise<RoleState> {
      return this.roleStateSync(tenantId);
    }

    /** `roleStateHere`, read synchronously, so a unit that writes roles or seats can judge on what it holds (#2531). */
    private roleStateSync(tenantId: string): RoleState {
      // Spine tables only (built in the constructor), so no module migration runs ahead of a provision's.
      const now = new Date().toISOString();
      const rows = this.hasTable('_substrat_roles')
        ? (this.sql.exec('SELECT role_key, permissions, holder, revoked_at FROM _substrat_roles WHERE tenant_id = ?', tenantId).toArray() as {
            role_key: string;
            permissions: string;
            holder: 'person' | 'system' | null;
            revoked_at: string | null;
          }[])
        : [];
      const shapeOf = (r: (typeof rows)[number]) => ({ key: r.role_key, permissions: JSON.parse(r.permissions) as string[], ...(r.holder ? { holder: r.holder } : {}) });
      const roles = rows.filter((r) => r.revoked_at === null).map(shapeOf);
      // #2531: the tombstones `applyProjection` leaves for the roles a projection dropped.
      const dropped = rows.filter((r) => r.revoked_at !== null).map(shapeOf);
      // Scope-level seats only. The tenant-level ones are the directory's (the ControlPlaneDO reads
      // them in its own unit), and this scope's projected copy can be stale: a fan-out skips an
      // archived scope, and a CP-less projection carries none.
      const seated = new Set(this.sql.exec(SCOPE_SEATED_ROLES_SQL, now).toArray().map((r) => (r as { role_key: string }).role_key));
      return { roles, seated: [...seated], dropped };
    }

    /**
     * #2531: the in-unit judgement. Throws when `roles`, the set the caller's unit is writing for
     * `tenantId`, is refused by the reserved-key rule (`reservedRoleSetRefusal`, one call) against the
     * roles, tombstones and seats this scope holds at that moment, with the caller's reservations
     * joined with this class's. Synchronous, so the unit it runs in cannot interleave with a write
     * between this read and its own writes; a refusal rolls the whole unit back.
     *
     * The answer is a fixed sentence naming the role key only, whoever reads it. The rule's own
     * wording is the pre-check's, which a caller still asks first for the common case.
     */
    private refuseRoleSetInUnit(tenantId: string, roles: readonly RoleShape[], { judge, loaded }: UnitJudgement): void {
      const state = this.roleStateSync(tenantId);
      const refused = (loaded ? loadedRoleSetRefusedRole : reservedRoleSetRefusedRole)(
        roles,
        { reserved: new Set([...judge.reserved, ...this.reservedKeys]), declared: new Set([...judge.declared, ...this.declaredKeys]) },
        { roles: state.roles, seated: new Set(state.seated), ...(state.dropped ? { dropped: state.dropped } : {}) },
      );
      if (refused === null) return;
      const error = substratError('forbidden', inUnitRoleRefusal(refused.key));
      roleRefusals.add(error);
      throw error;
    }

    /** #2447: what this class's modules reserve and declare — a coordinator judging a role definition joins its own. */
    async reservationHere(): Promise<{ reserved: string[]; declared: string[] }> {
      return { reserved: [...this.reservedKeys], declared: [...this.declaredKeys] };
    }

    /** #2430: which of `permissions` this class's modules reserve to a system principal. */
    async reservedAmong(permissions: string[]): Promise<string[]> {
      return permissions.filter((p) => this.reservedKeys.has(p));
    }

    /** The kernel's `revokeScopeRoles` in one serialized scope task (#1150). */
    async revokeScopeRolesBoundedFor(
      tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId,
      /** K-82: as `assignScopeRoleBoundedFor`'s. */
      writer?: ScopeRoleWriter,
    ): Promise<{ coverage: Coverage; revoked: string[] }> {
      await this.ensureMigrations();
      return this.queue.enqueue(() =>
        revokeScopeRoles(
          this.switchSql(), scopeId, principal, new Date().toISOString(), this.roleBound(caller, tenantId, scopeId),
          (run) => this.revision.transactionSync(run),
          // K-82: recorded, and the fence raised, even when the person held nothing here.
          (change) => this.recordMembershipHere(tenantId, scopeId, {
            ...(writer ?? { door: 'revokeScopeRolesBounded', actor: caller }), principal, granted: [], revoked: change.revoked, take: true,
          }),
        ),
      );
    }

    /**
     * K-82: a scope-level membership executor's add or removal, as ONE task of this scope
     * (`applyScopeMembershipIn`): the fence, the bound, the role and its record. A scope whose roles
     * are not its own answers `notOwn` and writes nothing, whatever the coordinator believed.
     */
    async applyScopeMembershipFor(tenantId: TenantId, scopeId: ScopeId, change: ScopeMembershipChange): Promise<ScopeMembershipResult> {
      await this.ensureMigrations();
      return this.queue.enqueue(async (): Promise<ScopeMembershipResult> => {
        if (!this.ownsRoles()) return { applied: false, notOwn: true };
        return applyScopeMembershipIn(
          {
            sql: this.switchSql(),
            stamp: {
              tenantId,
              scopeId,
              now: new Date().toISOString(),
              mintEventId: (ms) => this.mintEventId(ms),
              version: this.env.SUBSTRAT_VERSION_ID ?? null,
            },
            bound: this.roleBound(principalId.parse(change.boundedBy), tenantId, scopeId),
            // The person's door's own refusal: a reserved key, or a role of another scope type.
            refusal: (roleKey) => this.reservedRoleRefusalFor(tenantId, roleKey, 'person'),
            atomically: (run) => this.revision.transactionSync(run),
          },
          change,
        );
      });
    }

    /**
     * K-82's rollback copy reads a person's scope roles here and their position together, in one task
     * of this scope (`scopeMembershipStateIn`), so the copy names the state as of its position.
     */
    async scopeMembershipStateFor(tenantId: TenantId, scopeId: ScopeId, principal: PrincipalId): Promise<ScopeMembershipState> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () => scopeMembershipStateIn(this.switchSql(), scopeId, new Date().toISOString(), principalId.parse(principal)));
    }

    /** The caller's bound per role at the scope; `null` for a role the tenant does not define. */
    private roleBound(caller: PrincipalId, tenantId: TenantId, scopeId: ScopeId): RoleBound {
      return (roleKey) => this.assignmentBound({ kind: 'principal', id: caller }, tenantId, scopeId, roleKey);
    }

    /**
     * §5.1's assignment bound, resolved against the SAME role table the checker
     * expands — the tenant's projected role, not a vertical's compile-time `ROLES`
     * array, because the projected role is what assignment would actually confer.
     * The one resolution both `ctx.canAssign` and `canAssignFor` answer from; `null`
     * when the tenant defines no such role.
     */
    private async assignmentBound(
      subject: CheckSubject,
      tenantId: TenantId,
      scopeId: ScopeId | null,
      roleKey: string,
      /** #3161: a delegated call's ceiling — a role carrying a key above it is not covered. */
      ceiling?: ReadonlySet<string>,
    ): Promise<Coverage | null> {
      const role = await this.controlPlaneReader().getRole(tenantId, roleKey);
      if (!role) return null;
      return capCoverage(await this.checker.covers(subject, role.permissions, { tenantId, scopeId }), role.permissions, ceiling);
    }

    /**
     * Every module this scope holds or has held system authority for, and where each
     * stands (#1674) — the kernel's `systemGrantsStatus`, over this DO's own storage. A
     * plain read like `systemScheduleState` above, not queued: nothing here decides a
     * write.
     */
    async systemGrantsStatus(): Promise<SystemGrantsEntry[]> {
      return systemGrantsStatus(this.switchSql(), new Date().toISOString());
    }

    // -- the rewind hold (#1819) ------------------------------------------------
    // Two halves. On EVERY scope instance: its identity, and whether it has armed a rewind, so
    // the host can tell storage the rewind will discard from storage it restored. On ONE object
    // per deployment, the one named `SWITCH_HOLDS_NAME` and never a scope's own: the claims
    // themselves, because a rewind replaces the rewound scope's whole storage. The claims table
    // is created on first use, so no scope ever carries it. #2029: `module_id` holds a hold KEY —
    // a module id, bare as #1819 stored it, or a peer's `vertical:<slug>`, which no module id can
    // spell (a module id has no `:`).

    /** This instance, and nothing before or after it: a restart is a new id. */
    private readonly instanceId = crypto.randomUUID();
    /** Whether this instance armed a rewind: then its writes are discarded at the restart. */
    private rewindArmed = false;
    /** Whether this instance began arming one: set before the restore call, and never cleared. */
    private rewindArming = false;

    /**
     * Which instance is serving, and whether it armed a rewind or began to. For an ambiguous
     * rewind throw: arming counts as armed, because the restore call may yet land.
     */
    rewindProbe(): { instance: string; armed: boolean } {
      return { instance: this.instanceId, armed: this.rewindArmed || this.rewindArming };
    }

    /** Whether this instance has created the claims table; it never goes away once it exists. */
    private switchHoldsReady = false;

    private switchHoldsTable(): void {
      if (this.switchHoldsReady) return;
      this.sql.exec(
        `CREATE TABLE IF NOT EXISTS _substrat_switch_holds (
           scope_id TEXT NOT NULL,
           module_id TEXT NOT NULL,
           claim_id TEXT NOT NULL,
           state TEXT NOT NULL,
           doomed TEXT,
           held_at TEXT NOT NULL,
           PRIMARY KEY (scope_id, module_id, claim_id)
         )`,
      );
      // #1839: the ON tombstones, and the one counter that orders them against a rewind's reads.
      // This object's storage is never rewound, so the counter only ever goes up.
      this.sql.exec(
        `CREATE TABLE IF NOT EXISTS _substrat_switch_hold_ons (
           scope_id TEXT NOT NULL,
           module_id TEXT NOT NULL,
           seq INTEGER NOT NULL,
           PRIMARY KEY (scope_id, module_id)
         )`,
      );
      this.sql.exec(
        `CREATE TABLE IF NOT EXISTS _substrat_switch_hold_seq (
           id INTEGER PRIMARY KEY CHECK (id = 1),
           seq INTEGER NOT NULL
         )`,
      );
      this.switchHoldsReady = true;
    }

    /**
     * #1839: where the ON counter stands now. A rewind reads this BEFORE it reads the scope's status,
     * and hands it to `switchHoldClaim`: an ON tombstoned after it may have moved after that read.
     */
    switchHoldToken(): number {
      this.switchHoldsTable();
      const row = this.sql.exec('SELECT seq FROM _substrat_switch_hold_seq WHERE id = 1').toArray()[0] as
        | { seq: number }
        | undefined;
      return row?.seq ?? 0;
    }

    /**
     * #1839: an operator's ON has moved: release the claims it read before the move (S0) on this
     * module, and tombstone the module with the next count, in one transaction. Called only AFTER the
     * move, so a rewind whose token predates the tombstone may have read the switch before the ON;
     * `switchHoldClaim` then refuses that stale read's row. A row it inserted before this ran is
     * either one of the S0 claims (released here) or a claim created after S0, which is left alone.
     */
    switchHoldOn(scopeId: string, moduleId: string, claimIds: string[]): void {
      this.switchHoldsTable();
      this.revision.transactionSync(() => {
        const seq = (
          this.sql
            .exec(
              `INSERT INTO _substrat_switch_hold_seq (id, seq) VALUES (1, 1)
               ON CONFLICT (id) DO UPDATE SET seq = seq + 1 RETURNING seq`,
            )
            .toArray()[0] as { seq: number }
        ).seq;
        this.sql.exec(
          `INSERT INTO _substrat_switch_hold_ons (scope_id, module_id, seq) VALUES (?, ?, ?)
           ON CONFLICT (scope_id, module_id) DO UPDATE SET seq = excluded.seq`,
          scopeId,
          moduleId,
          seq,
        );
        for (const claimId of claimIds) {
          this.sql.exec(
            'DELETE FROM _substrat_switch_holds WHERE scope_id = ? AND module_id = ? AND claim_id = ?',
            scopeId,
            moduleId,
            claimId,
          );
        }
      });
    }

    /**
     * One rewind's claim on these modules, `pending` until the rewind has armed. Only the rewind
     * that owns the claim calls this, and only before it arms. Each new row is stamped with THIS
     * object's clock, and `switchHoldYoungestMs` measures against the same clock (#1839). A row
     * already there keeps its stamp.
     *
     * `token` is `switchHoldToken` as the rewind read it before the status read these modules came
     * from. A module tombstoned by an ON after that is skipped: the read may predate the ON, and
     * the ON is the operator's newer word (#1839).
     */
    switchHoldClaim(scopeId: string, moduleIds: string[], claimId: string, token: number): void {
      this.switchHoldsTable();
      const at = new Date().toISOString();
      this.revision.transactionSync(() => {
        for (const moduleId of moduleIds) {
          this.sql.exec(
            `INSERT OR IGNORE INTO _substrat_switch_holds (scope_id, module_id, claim_id, state, doomed, held_at)
             SELECT ?, ?, ?, 'pending', NULL, ?
              WHERE NOT EXISTS (
                SELECT 1 FROM _substrat_switch_hold_ons WHERE scope_id = ? AND module_id = ? AND seq > ?
              )`,
            scopeId,
            moduleId,
            claimId,
            at,
            scopeId,
            moduleId,
            token,
          );
        }
      });
    }

    /**
     * #1839: an OFF joins other rewinds' claims. The row takes its claim's state and doomed instance
     * from the claim's own rows, in this transaction, so it can never be staler than the claim; it
     * is stamped with this object's clock. A claim with no rows left is not joined: this cannot tell
     * a claim its rewind dropped (a refusal) from one an ON emptied, and a row created for a dropped
     * one would hold the module with no rewind behind it.
     */
    switchHoldJoin(scopeId: string, moduleId: string, claimIds: string[]): void {
      this.switchHoldsTable();
      const at = new Date().toISOString();
      this.revision.transactionSync(() => {
        for (const claimId of claimIds) {
          this.sql.exec(
            `INSERT OR IGNORE INTO _substrat_switch_holds (scope_id, module_id, claim_id, state, doomed, held_at)
             SELECT scope_id, ?, claim_id, state, doomed, ? FROM _substrat_switch_holds
              WHERE scope_id = ? AND claim_id = ? LIMIT 1`,
            moduleId,
            at,
            scopeId,
            claimId,
          );
        }
      });
    }

    /**
     * #1839: how long ago, on this object's clock, the youngest row of one claim was stamped; null
     * once the claim has no rows. The rewind waits on this, so its age and the stamp are read on
     * one clock and no two clocks are ever compared.
     */
    switchHoldYoungestMs(scopeId: string, claimId: string): number | null {
      this.switchHoldsTable();
      const row = this.sql
        .exec('SELECT MAX(held_at) AS youngest FROM _substrat_switch_holds WHERE scope_id = ? AND claim_id = ?', scopeId, claimId)
        .toArray()[0] as { youngest: string | null };
      return row.youngest ? Date.now() - Date.parse(row.youngest) : null;
    }

    /** The rewind armed (or may have): its claim is `armed`, naming the instance it doomed. */
    switchHoldArm(scopeId: string, claimId: string, doomed: string | null): void {
      this.switchHoldsTable();
      this.sql.exec(
        `UPDATE _substrat_switch_holds SET state = 'armed', doomed = ? WHERE scope_id = ? AND claim_id = ?`,
        doomed,
        scopeId,
        claimId,
      );
    }

    /** A definite refusal: this rewind's own claim goes, and no other. */
    switchHoldDrop(scopeId: string, claimId: string): void {
      this.switchHoldsTable();
      this.sql.exec('DELETE FROM _substrat_switch_holds WHERE scope_id = ? AND claim_id = ?', scopeId, claimId);
    }

    /** Every held (scope, module) in the deployment, one read for a whole sweep pass. */
    switchHoldsAll(): { scopeId: string; moduleId: string }[] {
      this.switchHoldsTable();
      return this.sql
        .exec('SELECT DISTINCT scope_id, module_id FROM _substrat_switch_holds')
        .toArray()
        .map((r) => ({ scopeId: r.scope_id as string, moduleId: r.module_id as string }));
    }

    /**
     * Every claim row on one scope, for a switch move to read before it moves: the release rule
     * reads the module's own rows, and an OFF (#1839) the scope's claims it would join.
     */
    switchHoldClaims(
      scopeId: string,
    ): { claimId: string; moduleId: string; state: 'pending' | 'armed'; doomed: string | null; heldAt: string }[] {
      this.switchHoldsTable();
      return this.sql
        .exec('SELECT claim_id, module_id, state, doomed, held_at FROM _substrat_switch_holds WHERE scope_id = ?', scopeId)
        .toArray()
        .map((r) => ({
          claimId: r.claim_id as string,
          moduleId: r.module_id as string,
          state: r.state as 'pending' | 'armed',
          doomed: (r.doomed as string | null) ?? null,
          heldAt: r.held_at as string,
        }));
    }

    /** Release these claims on one module, or every claim on the scope when `claimIds` is null. */
    switchHoldRelease(scopeId: string, moduleId: string | null, claimIds: string[] | null): void {
      this.switchHoldsTable();
      this.revision.transactionSync(() => {
        if (moduleId === null || claimIds === null) {
          this.sql.exec('DELETE FROM _substrat_switch_holds WHERE scope_id = ?', scopeId);
          this.sql.exec('DELETE FROM _substrat_switch_hold_ons WHERE scope_id = ?', scopeId);
          return;
        }
        for (const claimId of claimIds) {
          this.sql.exec(
            'DELETE FROM _substrat_switch_holds WHERE scope_id = ? AND module_id = ? AND claim_id = ?',
            scopeId,
            moduleId,
            claimId,
          );
        }
      });
    }

    /**
     * What a principal holds in this scope (#3360): the checker's own `holdings`, so it reads the
     * tuples a check walks, tenant-level ones included. `null` when the checker cannot answer.
     * Queued like a check, so it never sees a half-applied operation. A read for presentation
     * (which tools `mountMcp` lists); every invoke still checks.
     */
    /**
     * Process v0 (`process.ts`): why a process run's next step may not run, or null — its starter,
     * the hold's expiry, and the job's start key checked for the starter by this scope's checker, in
     * its queue. The coordinator asks before every step (`runJobPass`'s `stepRefusal`). Process v1:
     * also a change the hold admitted and a holdless run's deadline,
     * off its terms, read in the queue so a change an operation in flight may still roll back is
     * never read.
     */
    async processStepCheck(runId: string, tenantId: TenantId, scopeId: ScopeId): Promise<string | null> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () => {
        const run = this.sql
          .exec('SELECT job, module_id, started_by, started_under, hold_until, hold_terms FROM _substrat_job_runs WHERE id = ?', runId)
          .toArray()[0] as Pick<JobRunRow, 'job' | 'module_id' | 'started_by' | 'started_under' | 'hold_until' | 'hold_terms'> | undefined;
        if (!run) return PROCESS_NO_STARTER_NOTE;
        const declared = this.declaredJobs.get(run.job);
        const startKey = declared?.moduleId === run.module_id ? declared.declaration.start.permission : undefined;
        const note = await processStepRefusal(
          run,
          new Date().toISOString(),
          async (starter) => startKey !== undefined &&
            (await this.checker.check(starter, startKey, { tenantId, scopeId })).allowed,
        );
        if (note !== null || run.started_under == null) return note;
        // A callback may act before its first invoke, or never invoke the scope at all.
        try {
          const via = startedUnderOf(run.started_under)?.via;
          if (via) admitPeer(this.switchSql(), this.peers, peerCallerAt(this.peers, via), null, this.offers, { forPerson: true });
          return null;
        } catch (error) {
          if (errorCodeOf(error) !== 'forbidden') throw error;
          return 'the calling app that started this process is no longer admitted';
        }
      });
    }

    /**
     * `ScopeStub.runStatus` on this object (D-90): the kernel's `processRunStatusFor`, as the person, in
     * the queue so it reads what the last committed call left. A method of its own, never an option on
     * another: an object running older code refuses it rather than answering something else.
     */
    async processRunStatus(principal: PrincipalId, tenantId: TenantId, scopeId: ScopeId, runId: string): Promise<ProcessRunStatus | null> {
      await this.ensureMigrations();
      const subject = { kind: 'principal' as const, id: principal };
      return this.queue.enqueue(() =>
        processRunStatusFor(
          {
            sql: doSpineSql(this.sql),
            jobs: this.declaredJobs,
            subject,
            check: (permission, entity) => this.checker.check(subject, permission, { tenantId, scopeId }, entity),
          },
          runId,
        ),
      );
    }

    /**
     * `ScopeStub.runStatus` on a peer stub (the kernel's `process.ts` rule 12): the run another app
     * started here by a queued call, read by that app from the instance that started it, in the queue
     * as the person's read is. A method of its own, so an object running older code refuses it.
     */
    async appProcessRunStatus(vertical: string, callerScope: ScopeId, tenantId: TenantId, scopeId: ScopeId, runId: string): Promise<ProcessRunStatus | null> {
      await this.ensureMigrations();
      const subject: CheckSubject = { kind: 'vertical', id: vertical as VerticalSlug, scope: callerScope };
      return this.queue.enqueue(() =>
        processRunStatusFor(
          {
            sql: doSpineSql(this.sql),
            jobs: this.declaredJobs,
            subject,
            check: (permission, entity) => this.checker.check(subject, permission, { tenantId, scopeId }, entity),
          },
          runId,
        ),
      );
    }

    async principalHoldings(principal: PrincipalId, tenantId: TenantId, scopeId: ScopeId): Promise<Holdings | null> {
      if (!this.checker.holdings) return null;
      await this.ensureMigrations();
      return this.queue.enqueue(() => this.checker.holdings!({ kind: 'principal', id: principal }, { tenantId, scopeId }));
    }

    /**
     * Where every peer this scope holds or has held grants for stands (#1706) — the
     * kernel's `peerGrantsStatus`, over this DO's own storage, and the same plain
     * unqueued read as the line above: nothing here decides a write.
     */
    async peerGrantsStatus(): Promise<PeerGrantsRow[]> {
      return peerGrantsStatus(this.switchSql(), new Date().toISOString(), this.peers, this.offers);
    }

    /**
     * The exchange (#1672) — a capability's secret traded for a session, or for the
     * principal a `become` capability yields. Runs the kernel's `exchangeCapability`, the
     * function the pure adapter runs, in this DO: one queued body and one storage
     * transaction, so the use it takes and the `capability.exercised` event recording it
     * commit together or not at all; the event's consumers then settle as an invoke's do.
     *
     * The secret itself reaches this DO — it must, to be hashed and looked up — and goes
     * no further: nothing here stores or returns it.
     */
    async exchangeCapability(
      secret: string,
      tenantId: TenantId,
      scopeId: ScopeId,
      mode?: 'act' | 'become' | 'bind',
      /** #2817: a `bind` link's presenter, as the caller's own authentication resolved it. */
      presenter?: PrincipalId,
    ): Promise<CapabilityExchange | null> {
      return this.exchangeIn(tenantId, scopeId, (deps) =>
        exchangeCapability(deps, secret, mode, presenter === undefined ? undefined : principalId.parse(presenter)),
      );
    }

    /**
     * A member invite's link exchanged by its id (K-61 phase 3) — the kernel's
     * `exchangeBecomeLinkById`, for the worker door that found the invite by a verified address:
     * a principal-minted plain `become` carrying `label` only, every judgement the secret's exchange
     * makes, in the same queued body and storage transaction.
     */
    async exchangeBecomeLinkById(
      capabilityId: CapabilityId, tenantId: TenantId, scopeId: ScopeId, label: string,
    ): Promise<CapabilityExchange | null> {
      return this.exchangeIn(tenantId, scopeId, (deps) => exchangeBecomeLinkById(deps, capabilityId, label));
    }

    /** One exchange: one queued body, one storage transaction, then what its event settles. */
    private async exchangeIn(
      tenantId: TenantId,
      scopeId: ScopeId,
      exchange: (deps: CapabilityExchangeDeps) => Promise<CapabilityExchange | null>,
    ): Promise<CapabilityExchange | null> {
      await this.ensureMigrations();
      return await this.queue.enqueue(async () => {
        const liveSince = this.liveHighWaterMark();
        // ONE instant for the whole exchange: the row's `last_used_at`, the session's times
        // and the event's `occurredAt` are one fact, and two clock reads could disagree.
        const now = instant.parse(new Date().toISOString());
        let outcome: CapabilityExchange | null = null;
        await this.revision.transaction(async () => {
          outcome = await exchange(
            {
              sql: doSpineSql(this.sql),
              now,
              // Stamped `{ capability }` by the ordinary emit path, under the exchange's own
              // pseudo-operation name — the actor is the capability, as on every event it
              // goes on to cause.
              emit: (capability, event) =>
                kernelEmit(this.operationContext(
                  principalId.parse(ulid()),
                  tenantId,
                  scopeId,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  CAPABILITY_EXCHANGE_OPERATION,
                  capability,
                  [],
                  now,
                ), event),
              holdings: this.checker.holdings
                ? (principal) => this.checker.holdings!({ kind: 'principal', id: principal }, { tenantId, scopeId })
                : undefined,
              allowed: (principal, permission, entity) => allowedFor(this.checker, principal, { tenantId, scopeId })(permission, entity),
            },
          );
        });
        if (outcome) await this.settleCommitted(tenantId, scopeId, liveSince, null);
        return outcome;
      });
    }

    /**
     * A principal's `become` mint (#1686) — a member invite's link. The kernel's
     * `becomeMintCheck` and the write in ONE queued body and one storage transaction, so
     * nothing the target or the caller holds moves between the check and the mint; a refusal
     * writes nothing. On the spine as `capability.become-minted`, the caller its actor.
     */
    async mintBecomeCapabilityBoundedFor(
      tenantId: TenantId,
      scopeId: ScopeId,
      caller: PrincipalId,
      input: PrincipalBecomeCapabilityInput,
    ): Promise<BoundedBecomeMint> {
      await this.ensureMigrations();
      const minter = principalId.parse(caller);
      const parsed = principalBecomeCapabilityInput.parse(input);
      return await this.queue.enqueue(async (): Promise<BoundedBecomeMint> => {
        const checked = await becomeMintCheck({ sql: doSpineSql(this.sql), checker: this.checker }, minter, parsed.principal, { tenantId, scopeId }, parsed.bind);
        if (!checked.ok) return checked;
        const liveSince = this.liveHighWaterMark();
        const now = instant.parse(new Date().toISOString());
        let minted: MintedCapability | undefined;
        await this.revision.transaction(async () => {
          minted = await mintBecomeCapabilityAsPrincipal(
            {
              sql: doSpineSql(this.sql),
              now,
              emit: (event) =>
                kernelEmit(this.operationContext(
                  minter,
                  tenantId,
                  scopeId,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  CAPABILITY_BECOME_MINT_OPERATION,
                  undefined,
                  [],
                  now,
                ), event),
            },
            minter,
            parsed,
            checked.targetDigest,
          );
        });
        await this.settleCommitted(tenantId, scopeId, liveSince, null);
        return { ok: true, minted: minted! };
      });
    }

    /**
     * A principal's `bind` link mint (#2817) — binding an existing member to a record. The kernel's
     * `bindLinkMintCheck` and the write in ONE queued body and one storage transaction; a refusal
     * writes nothing. On the spine as `capability.bind-minted` on the record, the caller its actor.
     */
    async mintBindLinkBoundedFor(
      tenantId: TenantId,
      scopeId: ScopeId,
      caller: PrincipalId,
      input: PrincipalBindLinkInput,
    ): Promise<BoundedBindLinkMint> {
      await this.ensureMigrations();
      const minter = principalId.parse(caller);
      const parsed = principalBindLinkInput.parse(input);
      return await this.queue.enqueue(async (): Promise<BoundedBindLinkMint> => {
        const checked = await bindLinkMintCheck({ sql: doSpineSql(this.sql), checker: this.checker }, minter, parsed.principal, { tenantId, scopeId }, parsed.entity);
        if (!checked.ok) return checked;
        const liveSince = this.liveHighWaterMark();
        const now = instant.parse(new Date().toISOString());
        let minted: MintedCapability | undefined;
        await this.revision.transaction(async () => {
          minted = await mintBindLinkAsPrincipal(
            {
              sql: doSpineSql(this.sql),
              now,
              emit: (event) =>
                kernelEmit(this.operationContext(
                  minter,
                  tenantId,
                  scopeId,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  CAPABILITY_BIND_MINT_OPERATION,
                  undefined,
                  [],
                  now,
                ), event),
            },
            minter,
            parsed,
          );
        });
        await this.settleCommitted(tenantId, scopeId, liveSince, null);
        return { ok: true, minted: minted! };
      });
    }

    /**
     * Unbind a binding shape's record (#1686) — its column cleared and the shape its person held
     * there through it taken back — as `caller`, who must hold the binding's key on the record. The
     * kernel's bound and the write in ONE queued body and one storage transaction; a refusal writes
     * nothing. On the spine as `entity.holder-unbound`, the caller its actor.
     */
    async unbindEntityHolderBoundedFor(
      tenantId: TenantId,
      scopeId: ScopeId,
      caller: PrincipalId,
      entity: EntityRef,
    ): Promise<BoundedUnbind> {
      await this.ensureMigrations();
      const by = principalId.parse(caller);
      return await this.queue.enqueue(async (): Promise<BoundedUnbind> => {
        const liveSince = this.liveHighWaterMark();
        const now = instant.parse(new Date().toISOString());
        let answer: BoundedUnbind = { ok: true, unbound: [], revokedLinks: [] };
        await this.revision.transaction(async () => {
          answer = await unbindEntityHolderBounded(
            {
              sql: doSpineSql(this.sql),
              now,
              caller: by,
              allowed: allowedFor(this.checker, by, { tenantId, scopeId }),
              emit: (event) =>
                kernelEmit(this.operationContext(
                  by,
                  tenantId,
                  scopeId,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  ENTITY_UNBIND_OPERATION,
                  undefined,
                  [],
                  now,
                ), event),
            },
            entity,
          );
        });
        if (answer.ok && answer.unbound.length > 0) await this.settleCommitted(tenantId, scopeId, liveSince, null);
        return answer;
      });
    }

    /** Where each named `become` link stands (#1686) — a pending-invite list's read. */
    async becomeLinkStatesFor(tenantId: TenantId, scopeId: ScopeId, ids: string[]): Promise<BecomeLinkState[]> {
      await this.ensureMigrations();
      return this.queue.enqueue(() =>
        readBecomeLinkStates(
          doSpineSql(this.sql),
          ids,
          instant.parse(new Date().toISOString()),
          this.checker.holdings
            ? (principal) => this.checker.holdings!({ kind: 'principal', id: principal }, { tenantId, scopeId })
            : undefined,
        ),
      );
    }

    /**
     * Revoke a `become` capability a principal minted (#1686) — withdrawing a member invite's
     * link, with `by` recorded as the revoker. False for any other capability.
     */
    async revokeBecomeCapabilityFor(tenantId: TenantId, scopeId: ScopeId, id: string, by: PrincipalId): Promise<BoundedBecomeRevoke> {
      await this.ensureMigrations();
      return await this.queue.enqueue(() =>
        revokeBecomeCapabilityAsPrincipal(
          { sql: doSpineSql(this.sql), checker: this.checker, node: { tenantId, scopeId }, now: instant.parse(new Date().toISOString()) },
          id,
          principalId.parse(by),
        ),
      );
    }

    /**
     * The platform's mint (#1672, `HostAdmin.mintCapability`) — a `become` capability,
     * serialized on the queue with every other spine write. One INSERT, so it needs no
     * transaction of its own; the hash is computed before it.
     */
    async mintBecomeCapability(
      input: BecomeCapabilityInput,
      actor: PlatformActorId,
    ): Promise<MintedCapability> {
      await this.ensureMigrations();
      return await this.queue.enqueue(() =>
        mintBecomeCapability(doSpineSql(this.sql), input, actor, instant.parse(new Date().toISOString())),
      );
    }

    async mintBecomeCapabilityAndAuditIntent(input: BecomeCapabilityInput, actor: PlatformActorId): Promise<MintedCapability> {
      return this.mintBecomeCapability(input, actor);
    }

    /**
     * The platform's revoke (#1672, `HostAdmin.revokeCapability`) — of any capability in
     * this scope. Returns the record as it stood before, for the admin log, or `null`.
     */
    async revokeCapabilityAsPlatform(
      id: string,
      actor: PlatformActorId,
    ): Promise<CapabilityRecord | null> {
      await this.ensureMigrations();
      return await this.queue.enqueue(
        () =>
          this.revision.transactionSync(() =>
            revokeCapabilityAsPlatform(doSpineSql(this.sql), id, actor, instant.parse(new Date().toISOString())),
          ) ?? null,
      );
    }

    /**
     * The operator's read of this scope's capabilities (#1686). The kernel's one read
     * (`readCapabilityPage`): no `token_hash` selected, decoded to a record with no field to hold one.
     * Authorization and the K-3 cross-check happen on the coordinator first.
     */
    async listCapabilities(filter?: CapabilityFilter): Promise<CapabilityPage> {
      await this.ensureMigrations();
      return readCapabilityPage(doSpineSql(this.sql), filter);
    }

    /**
     * One pass of a purge horizon's schedule on this scope (#119): the oldest entities due for
     * purge, each deleted by the module's own `trashed: 'purges'` operation, one call and one
     * transaction per entity, as `system:<moduleId>`.
     *
     * The caller names only WHICH schedule. Everything that decides what is purged is this
     * object's: the module and the entity come from the registered schedule, the cutoff from this
     * object's clock and the entity's declared horizon, the ids from its own bin — and each purge
     * re-checks the cutoff inside its transaction (`refuseTrashedTarget`). Purge authority lives
     * here and nowhere else: `invoke` takes no purge argument, so a stub holding this namespace
     * cannot hand the system principal its purge-only key, and calling this early, often or from
     * outside the sweep can only purge what is genuinely due.
     *
     * Pinned like every system-door call (#1834): a missed pin answers `SystemDoorMoved` before
     * anything is read, and the coordinator's door gates again.
     */
    async runPurgeSweep(
      operation: string,
      tenantId: TenantId,
      /**
       * The node the purges' checks and events are stamped with. This object records no scope id of
       * its own, so it cannot hold this one to anything — and it routes nothing: the sweep runs on
       * the scope that received the call, whatever this says. A wrong one fails closed, since the
       * module's grant is seated on this scope's node and not on the one named.
       */
      scopeId: ScopeId,
      systemDoorInstance: string,
      /**
       * #2192: the schedule run this pass belongs to. Every purge in it runs under that id, so its
       * events, denials and deliveries join the run's own line. LAST and optional for the
       * positional-RPC reason `recordExecutorAttempt` gives; a coordinator without it gets a fresh
       * id per purge, as before.
       */
      runInvocationId?: string,
      /**
       * #2517: platform requests the purge runs earlier in the same tick enqueued. LAST and optional
       * for the same reason; absent means none, so a refused head is a failure as before.
       */
      earlierPurgeRequests?: number,
      /**
       * #3540: who asks (`PurgeSweepMode`). LAST and optional for the same reason; absent is a pass
       * whose sweeper cannot take a scope alarm's call, which is always run, as before.
       */
      mode?: PurgeSweepMode,
    ): Promise<PurgePass | SystemDoorMoved> {
      await this.ensureMigrations();
      const schedule = this.purgeSchedules.get(operation);
      if (!schedule) throw toRpcError(substratError('not_found', `no purge schedule runs ${operation} on this scope`));
      try {
        this.assertSystemDoor(schedule.moduleId, systemDoorInstance);
      } catch (err) {
        if (err instanceof SystemDoorMovedError) return SYSTEM_DOOR_MOVED;
        throw toRpcError(err);
      }
      await this.pruneContinuationPositions();
      // #119: the gate the coordinator applies before any schedule fires, applied here from what
      // this scope records of it (`purgeGateFacts`). A foreign tenant throws.
      const held = purgeHeldBy(this.purgeGateFacts(schedule.moduleId, tenantId));
      if (held !== null) return heldPurgePass(held);
      // #3540: due by event, and the pass's sweeper can take the alarm's call: the pass runs nothing
      // here, so a purge is never run by both. It arms the alarm instead, which is also how a bin
      // filled before the switch was turned on, or an alarm that was lost, comes to be armed.
      // K-69: not where the scope lacks the platform's word that it is served here: the pass runs it.
      if (mode === 'deferrable' && this.purgeDueByEvent() && !this.servedNoteMissing()) {
        await this.armPurgeAlarm(tenantId, scopeId, false, true);
        return { purged: 0, skipped: 0, errors: [], more: false, lapFailed: 0, byAlarm: true, ...(this.takeOverdueSeen() ? { overdue: true as const } : {}) };
      }
      const due = purgeDueOf(
        doSpineSql(this.sql),
        this.statePlans,
        this.operationTarget,
        operation,
        schedule.entityType,
        new Date().toISOString(),
        PURGE_BATCH,
      );
      // #2440: what each committed purge enqueued, from the same envelope an ordinary invoke's
      // caller reads. A purge that threw rolled back, and its intents with it.
      let platformRequests = 0;
      const pass = await runPurgePass(operation, due, async (entityId) => {
        const envelope = await this.#invokeOrThrow(
          operation,
          { [due.idFrom]: entityId },
          schedule.moduleId as unknown as PrincipalId,
          tenantId,
          scopeId,
          undefined,
          undefined,
          schedule.moduleId,
          { invocationId: runInvocationId ?? ulid() },
          undefined,
          undefined,
          undefined,
          systemDoorInstance,
          true,
        );
        platformRequests += envelope.platformRequests;
      }, (write) => write(doSpineSql(this.sql)), earlierPurgeRequests ?? 0);
      return platformRequests > 0 ? { ...pass, platformRequests } : pass;
    }

    /**
     * #119: the purge gate's facts (`PurgeGateFacts`), from this scope's own storage: the module's
     * switch, the lifecycle the platform delivered (#1713), the copy classification (#2009) and the
     * tenant receipt (`tenantVerdict` — only `foreign` is refused here). A directory-backed
     * deployment records no receipt and delivers neither a lifecycle nor a copy classification here,
     * so on one those read clear and `unknown` is its every scope: this object enforces the kill
     * switch, and the coordinator's gate is the authority for tenant, lifecycle, copy and the rewind
     * hold. On a CP-less host that gate has already refused an `unknown` pair at the door (#2035).
     */
    private purgeGateFacts(moduleId: string, tenantId: TenantId): PurgeGateFacts {
      const now = new Date().toISOString();
      return {
        switched: systemScheduleState(this.switchSql(), moduleId, now),
        lifecycle: lifecycleRefusal(readLifecycle(this.switchSql())),
        copy: this.isCopy(),
        foreignTenant: this.tenantVerdict(tenantId).verdict === 'foreign',
      };
    }

    /**
     * The last time a schedule's operation ran on this scope (#383), or null.
     *
     * `kind = 'schedule'` is not decoration (#1288): an operation may legally be
     * named `freshness:<something>`, and before the column this read answered with
     * the EVALUATOR's last recorded time for that event type — a cadence gate
     * driven by a verdict nothing ran.
     */
    /**
     * #3540: one `due: 'event'` schedule's state, for the host deciding who runs it (`DueScheduleGate`).
     * An ordinary schedule is asked about too where the deployment puts those on the alarm
     * (`ScheduleTick.alarmRunsCadence`). `mode` is who asks: `deferrable`, a pass whose sweeper takes `runScopeDue` — then, with the switch
     * on, the scope remembers that, and a schedule that has run under the form is left to its alarm
     * (`byAlarm`), which is armed for it; or `alarm`, the scope's own alarm through that call, which
     * only reads. Absent is a pass that cannot, answered with the state alone, as a cadence read.
     */
    async dueScheduleGate(operation: string, tenantId: TenantId, scopeId: ScopeId, mode?: PurgeSweepMode): Promise<DueScheduleGate> {
      await this.ensureMigrations();
      const due = this.dueSchedules.get(operation);
      const timed = this.cadenceDueByAlarm() ? this.cadenceSchedules.get(operation) : undefined;
      if (!due && !timed) return { lastRunAt: await this.scheduleLastRun(operation), established: false, dueAt: null };
      const read = readScheduleDue(doSpineSql(this.sql), (due ?? timed)!);
      // Only a run of a `due: 'event'` schedule puts it on that form.
      const row: DueScheduleGate = due ? read : { lastRunAt: read.lastRunAt, established: false, dueAt: null };
      const byCadence = timed !== undefined && !row.established;
      // K-69: nor where the scope's own roster gate holds it (`ownPathHeld`): the pass runs it, as for a copy.
      if (mode === 'deferrable' && this.dueByEventSwitched() && !this.isCopyRead() && !this.ownPathHeld()) {
        // The pair is the host's, which has already held it to this scope's record.
        const cadenceAt = byCadence ? cadenceDueAt(doSpineSql(this.sql), timed, Date.now()) : undefined;
        await this.armPurgeAlarm(tenantId, scopeId, true, true, cadenceAt);
        if (row.established || byCadence) return { ...row, byAlarm: true, ...(this.takeOverdueSeen() ? { overdue: true as const } : {}) };
      }
      return mode === 'alarm' && byCadence ? { ...row, byCadence: true } : row;
    }

    async scheduleLastRun(operation: string): Promise<string | null> {
      const row = this.sql
        .exec(
          `SELECT last_run_at FROM _substrat_schedule_state WHERE kind = 'schedule' AND schedule_op = ?`,
          operation,
        )
        .toArray()[0] as { last_run_at: string | null } | undefined;
      return row?.last_run_at ?? null;
    }

    /**
     * A caller's claim on running one schedule here, with its last run read under the claim, or null
     * while another caller's run of it is under way (`ScheduleClaims`). Callers overlap — a pass, this
     * scope's own alarm, a manual call — and each read the last run before deciding the schedule is
     * due, while a run is recorded only after it has happened, so that a run lost midway is run again.
     * The caller compares the last run read here with the one it decided on, and runs only if they
     * agree. `claimMs` is the caller's: a run that hangs, or a caller that went away, holds the
     * schedule no longer than that.
     */
    async claimScheduleRun(operation: string, claimMs: number): Promise<{ token: string; lastRunAt: string | null } | null> {
      const token = this.#scheduleClaims.take(operation, claimMs);
      if (token === null) return null;
      return { token, lastRunAt: await this.scheduleLastRun(operation) };
    }

    /**
     * A caller's claim on making one executor attempt, or null while another caller's attempt of the same
     * delivery is under way, or when the delivery is no longer due (a terminal row, or a retry not yet
     * due): the caller read its due list before another attempt was recorded. An attempt is journaled only
     * after its handler ran, so without this a tail and a pass that overlap both ran the handler, and an
     * outside system saw the event twice. Asked and taken in one call, so no attempt falls between.
     */
    async claimExecutorAttempt(eventId: string, deliveryId: string, claimMs: number): Promise<string | null> {
      if (!this.executorDeliveryDue(eventId, deliveryId, new Date().toISOString())) return null;
      return this.#executorClaims.take(`${deliveryId}\u0000${eventId}`, claimMs);
    }

    /** Give back the claim `claimExecutorAttempt` handed out, once the attempt is journaled. */
    async releaseExecutorAttempt(eventId: string, deliveryId: string, token: string): Promise<void> {
      this.#executorClaims.release(`${deliveryId}\u0000${eventId}`, token);
    }

    /** Give back the claim `claimScheduleRun` handed out, once its run is recorded or did not happen. */
    async releaseScheduleRun(operation: string, token: string): Promise<void> {
      this.#scheduleClaims.release(operation, token);
    }

    /**
     * #1232: everything the freshness evaluator needs about this scope, one round
     * trip regardless of how many types are declared — the newest matching event
     * per type, plus each type's recorded evaluator state (last recorded at +
     * outcome, kept in `_substrat_schedule_state` under `kind = 'freshness'`, which
     * since #1288 is what separates these rows from the schedule rows beside them —
     * the `freshness:` prefix on the key is retained but no longer load-bearing).
     */
    async freshnessProbe(types: string[]): Promise<
      Record<string, { observedAt: string | null; stateAt: string | null; stateOutcome: string | null }>
    > {
      return this.readFreshnessProbe(types);
    }

    /** `freshnessProbe`'s read, which the due alarm also reads (K-69, `freshnessDueAt`). */
    private readFreshnessProbe(
      types: string[],
    ): Record<string, { observedAt: string | null; stateAt: string | null; stateOutcome: string | null }> {
      const out: Record<string, { observedAt: string | null; stateAt: string | null; stateOutcome: string | null }> =
        {};
      for (const t of types) out[t] = { observedAt: null, stateAt: null, stateOutcome: null };
      if (types.length === 0) return out;
      // Each list travels as ONE bound JSON array (#1776): a DO binds at most 100 parameters,
      // and nothing caps how many event types the registered modules declare a window for.
      for (const row of this.sql
        .exec(
          `SELECT type, MAX(occurred_at) AS at FROM _substrat_outbox
            WHERE type IN (SELECT value FROM json_each(?)) GROUP BY type`,
          JSON.stringify(types),
        )
        .toArray() as unknown as { type: string; at: string | null }[]) {
        if (row.at !== null) out[row.type]!.observedAt = row.at;
      }
      const keys = types.map((t) => `freshness:${t}`);
      for (const row of this.sql
        .exec(
          `SELECT schedule_op, last_run_at, last_status FROM _substrat_schedule_state
            WHERE kind = 'freshness' AND schedule_op IN (SELECT value FROM json_each(?))`,
          JSON.stringify(keys),
        )
        .toArray() as unknown as { schedule_op: string; last_run_at: string | null; last_status: string | null }[]) {
        const t = row.schedule_op.slice('freshness:'.length);
        if (out[t]) {
          out[t]!.stateAt = row.last_run_at;
          out[t]!.stateOutcome = row.last_status;
        }
      }
      return out;
    }

    /**
     * Write one `_substrat_schedule_state` row (#383). Spine, kernel-written.
     *
     * `kind` is PASSED, never derived from the shape of `unit` (#1288) — deriving it
     * is precisely the convention this column replaced, and it is wrong for the one
     * input that matters: a schedule operation named `freshness:orders.placed` is a
     * schedule row, whatever its key looks like. `unit` is that row's key: a schedule
     * operation (`module/verb`, and then `at`/`status` are when it ran and how it
     * ended) or a freshness key (`freshness:<eventType>`, and then they are when the
     * verdict was recorded and what it was — nothing ran). See the bootstrap DDL.
     *
     * `kind` is LAST because this is a positional RPC — see the interface's own note
     * in `host.ts`. An old DO drops a trailing argument; a leading one it binds, and
     * every value after it lands one column to the left, silently.
     *
     * `invocationId` (#1525) is appended after `kind` for the same reason and defaulted
     * to null, so a coordinator that sends none — every freshness verdict, and every
     * caller predating this argument — records the honest "no call was carried".
     */
    async recordScheduleRun(
      unit: string,
      at: string,
      status: 'ok' | 'failed' | 'skipped',
      kind: ScheduleStateKind,
      invocationId?: string | null,
    ): Promise<void> {
      // A row written costs 1000 times a row read: write only when what readers use (the time, the
      // status, the call that ran) differs from the row already there.
      const current = this.sql
        .exec(`SELECT last_run_at, last_status, invocation_id FROM _substrat_schedule_state WHERE kind = ? AND schedule_op = ?`, kind, unit)
        .toArray()[0] as { last_run_at: string | null; last_status: string | null; invocation_id: string | null } | undefined;
      if (current && current.last_run_at === at && current.last_status === status && current.invocation_id === (invocationId ?? null)) return;
      this.sql.exec(
        `INSERT INTO _substrat_schedule_state (kind, schedule_op, last_run_at, last_status, invocation_id)
           VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(kind, schedule_op) DO UPDATE SET last_run_at = excluded.last_run_at,
                                                      last_status = excluded.last_status,
                                                      invocation_id = excluded.invocation_id`,
        kind,
        unit,
        at,
        status,
        invocationId ?? null,
      );
    }

    // -- the resumable-run driver's store (#1577) -----------------------------
    //
    // D-14's DURABLE driver, and the only half of it that lives in the DO: the run
    // record and the step ledger. Every decision — what coalescing means, when a
    // step is skipped, when a run fails — is in the kernel's `JobRunStore` callers,
    // which the coordinator drives; these are reads and writes and nothing else, so
    // the two drivers cannot disagree about any of it.
    //
    // Each step commits on its OWN round trip rather than the pass batching them at
    // the end. That is what a mid-pass eviction keeps, and a DO is evicted and
    // revived constantly — batching would lose exactly the work resume exists for.

    /**
     * Coalescing, as ONE round trip: the live (`running`) run for this key, or this
     * row inserted and returned.
     *
     * **The single RPC is the atomicity**, and that is the whole reason it is shaped
     * this way rather than as a `jobRunLive` the coordinator follows with a
     * `jobRunInsert`. A Durable Object serializes its RPCs, so the lookup and the
     * insert cannot be interleaved by another caller; split across two calls they
     * can, and two concurrent starts then both find nothing and both insert. The
     * schema carries no unique constraint to catch that, deliberately — a crashed
     * run must stay restartable — so the indivisibility has to come from here.
     */
    async jobRunStartOrJoin(
      moduleId: string,
      job: string,
      instance: string,
      row: JobRunRow,
    ): Promise<JobRunRow> {
      const live =
        (this.sql
          .exec(
            `SELECT * FROM _substrat_job_runs
              WHERE module_id = ? AND job = ? AND instance = ? AND status = 'running'
              ORDER BY id DESC LIMIT 1`,
            moduleId,
            job,
            instance,
          )
          .toArray()[0] as unknown as JobRunRow | undefined) ?? null;
      if (live) return live;
      // `transactionSync`, and the two writes inlined rather than reached through
      // `jobRunInsert`: an `await` between them is an output-gate boundary, and the
      // point of doing this in one RPC is that there is no boundary to be evicted
      // at. Same reason `SCHEDULE_STATE_REBUILD` insists on it.
      this.revision.transactionSync(() => {
        this.sql.exec(
          `INSERT INTO _substrat_job_runs
             (id, module_id, job, instance, payload, status, cursor, counters, attempts,
              last_error, started_at, updated_at, next_attempt_at, ended_at, subject_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          row.id, row.module_id, row.job, row.instance, row.payload, row.status, row.cursor,
          row.counters, row.attempts, row.last_error, row.started_at, row.updated_at,
          row.next_attempt_at, row.ended_at, row.subject_id ?? null,
        );
      });
      return row;
    }

    /**
     * #2034 (#2042 review r1): the FENCE for a coordinator from before leases. Its only caller is
     * that coordinator's drive, which re-reads a run here and then runs the pass WITHOUT claiming
     * it, so a row handed back could run beside a claimed pass. It answers "no such run" to it,
     * always: the old drive skips, and only a coordinator that claims ever drives. Nothing else
     * reads a run through this method (the operator read is `jobRunList`). The coordinator ships in
     * the same script as this class, so an old one exists only for a deploy's overlap.
     */
    async jobRunById(_id: string): Promise<JobRunRow | null> {
      return null;
    }

    /** Insert a fresh run. The coordinator has already refused a non-queue-safe payload. */
    async jobRunInsert(row: JobRunRow): Promise<void> {
      this.sql.exec(
        `INSERT INTO _substrat_job_runs
           (id, module_id, job, instance, payload, status, cursor, counters, attempts,
            last_error, started_at, updated_at, next_attempt_at, ended_at, subject_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id, row.module_id, row.job, row.instance, row.payload, row.status, row.cursor,
        row.counters, row.attempts, row.last_error, row.started_at, row.updated_at,
        row.next_attempt_at, row.ended_at, row.subject_id ?? null,
      );
    }

    /**
     * Was: `running` runs whose backoff has elapsed, oldest first, after `afterId` — the due read of
     * a coordinator from before #1834, which drove every row it returned. Now always empty (below).
     */
    async jobRunsDue(_now: string, _limit: number, _afterId?: string): Promise<JobRunRow[]> {
      // #2034 (#2042 review r1): fenced, as `jobRunById` is. Its only caller is a coordinator from
      // before #1834, which runs every row this returns without claiming it.
      return [];
    }

    /**
     * #1834: the drive's ONE snapshot of due runs — keys only, in the order they became due
     * (`JOB_RUN_DUE_AT`, then id). Spelled exactly as the pure adapter spells it. A coordinator
     * from before #2034 reads this too, but drives nothing from it: its re-read (`jobRunById`)
     * is fenced.
     */
    async jobRunsDueKeys(now: string, max: number): Promise<JobDueKey[]> {
      return this.sql
        .exec(
          `SELECT id, module_id, job FROM _substrat_job_runs
            WHERE status = 'running' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
            ORDER BY ${JOB_RUN_DUE_AT}, id LIMIT ?`,
          now,
          max,
        )
        .toArray() as unknown as JobDueKey[];
    }

    /** The operator read, newest first. */
    async jobRunList(filter: JobRunFilter): Promise<JobRunRow[]> {
      const where: string[] = [];
      const params: (string | number)[] = [];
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
      return this.sql
        .exec(
          `SELECT * FROM _substrat_job_runs
           ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY id DESC LIMIT ?`,
          ...params,
        )
        .toArray() as unknown as JobRunRow[];
    }

    /**
     * Write a pass outcome onto the run row — every column at once.
     *
     * Whole rather than partial, and that is the shape not an accident: a commit
     * writes cursor AND counters AND a cleared error AND a cleared backoff, and a
     * partial update that wrote three of the four would leave a run carrying the
     * last failure's error beside the new cursor, which reads as broken forever.
     */
    async jobRunPatch(id: string, patch: JobRunPatch, owner?: string, scope?: JobRunScope): Promise<boolean> {
      // A compare-and-set on `running` (#1632) and on the pass's lease (#2034) — see
      // `JOB_RUN_PATCH_SQL`. `owner` is optional: a coordinator from before leases
      // sends none, and patches the unleased rows it drives.
      return this.withJobRunEnd(scope, (announce, passEnded) => {
        if (this.sql.exec(JOB_RUN_PATCH_SQL, ...this.jobPatchArgs(id, patch, owner)).rowsWritten === 0) return false;
        // D-85: a pass's end that is not a commit is its failure (`failOutcome`).
        this.closePassRecord(id, owner, 'failed', scope, passEnded);
        if (patch.status !== 'running') announce(id);
        return true;
      });
    }

    /**
     * D-85: run `write` in ONE transaction, handing it `announce`, which writes a declared run's
     * `job.run-ended` event (`jobRunEndedOutbox`) beside the write that ended it. After the commit,
     * an announced end reaches this scope's consumers, as a settle's outcome event does. `scope` is
     * what the event is stamped with; a coordinator from before this change sends none, and its
     * writes announce nothing. `passEnded` is how a write that announced a pass's end
     * (`job.pass-ended`, `job-pass-ledger.ts`) asks for the same delivery.
     */
    private async withJobRunEnd<T>(
      scope: JobRunScope | undefined,
      write: (announce: (id: string) => void, passEnded: () => void) => T,
    ): Promise<T> {
      const liveSince = scope ? this.liveHighWaterMark() : null;
      let ended = false;
      const out = this.revision.transactionSync(() => {
        const announce = (id: string): void => {
          if (!scope) return;
          const run = this.sql.exec('SELECT * FROM _substrat_job_runs WHERE id = ?', id).toArray()[0] as unknown as JobRunRow | undefined;
          if (!run) return;
          const stamp = {
            tenantId: scope.tenantId,
            scopeId: scope.scopeId,
            now: new Date().toISOString(),
            mintEventId: (ms: number) => this.mintEventId(ms),
            version: this.env.SUBSTRAT_VERSION_ID ?? null,
          };
          // §6 row 30: a process run's step ledger goes out first, so its end is the last word — built
          // first too, since the outbox is read in id order and the ids are minted as each event is built.
          // `jobRunLedgerOutbox` writes nothing for a run `jobRunEndedOutbox` would not announce.
          const ledger = run.started_by
            ? (this.sql.exec(JOB_LEDGER_READ_SQL, id, JOB_STEP_RECORDS_MAX).toArray() as unknown as JobLedgerRow[])
            : [];
          const records = jobRunLedgerOutbox(run, ledger, stamp);
          const st = jobRunEndedOutbox(run, stamp);
          if (!st) return;
          for (const rec of records) this.sql.exec(rec.sql, ...rec.params);
          this.sql.exec(st.sql, ...st.params);
          ended = true;
          // #3822: a done run's declared `then` starts in this transaction; one whose payload is
          // refused is failed on its record and announced the same way.
          const then = startThenRun(doSpineSql(this.sql), run, this.declaredJobs, ulid, stamp.now);
          if (then.kind === 'failed') announce(then.run.id);
        };
        return write(announce, () => {
          ended = true;
        });
      });
      if (ended && scope) {
        // #1525: null — a pass's end is the platform's write, not a vertical caller's.
        await this.queue.enqueue(() => this.settleCommitted(scope.tenantId, scope.scopeId, liveSince, null));
      }
      return out;
    }

    private jobPatchArgs(id: string, patch: JobRunPatch, owner: string | undefined) {
      return [
        patch.status, patch.cursor, patch.counters, patch.attempts, patch.lastError,
        patch.updatedAt, patch.nextAttemptAt, patch.endedAt, id, owner ?? null,
      ] as const;
    }

    /**
     * #2034: the claim — `JOB_RUN_CLAIM_SQL`, and whether it took over a lease, read in ONE
     * `transactionSync`: the single round trip is what makes it indivisible, as in
     * `jobRunStartOrJoin`. Null = the run is no longer running and due.
     */
    async jobRunClaim(id: string, owner: string, leaseMs: number, scope?: JobRunScope): Promise<JobRunClaim | null> {
      // D-85, K-70: while pass records are on, a pass the claim took the run from vanished; its record
      // closes as lost at its last stamp, announced, in the claim's transaction. Off (or a coordinator
      // that sends no scope), the claim is the one statement pair it always was.
      const stamp = this.passStamp(scope);
      if (stamp && scope) {
        return this.withJobRunEnd(scope, (_announce, passEnded) => {
          const claim = this.claimRun(id, owner, leaseMs);
          if (claim && loseVanishedJobPasses(this.passDb, id, owner, stamp) > 0) passEnded();
          return claim;
        });
      }
      return this.revision.transactionSync(() => this.claimRun(id, owner, leaseMs));
    }

    /** #2034: `jobRunClaim`'s write, inside the caller's transaction. */
    private claimRun(id: string, owner: string, leaseMs: number): JobRunClaim | null {
      // #2042 r2, r4: a takeover is charged only when the lease it takes had BEGUN its pass.
      const before = this.sql.exec('SELECT lease_began_at FROM _substrat_job_runs WHERE id = ?', id).toArray()[0] as
        | { lease_began_at: string | null }
        | undefined;
      // #2042 r4: the due test and the expiry are THIS object's clock, never the coordinator's.
      const now = Date.now();
      const at = new Date(now).toISOString();
      const claimed = this.sql
        .exec(JOB_RUN_CLAIM_SQL, owner, new Date(now + leaseMs).toISOString(), at, JOB_LEASE_EXPIRED_NOTE, id, at)
        .toArray()[0] as unknown as JobRunRow | undefined;
      return claimed ? { run: claimed, takeover: (before?.lease_began_at ?? null) !== null } : null;
    }

    /**
     * #2042 r3, r4: an admission miss — `JOB_RUN_MISS_SQL` (the relative count) and
     * `JOB_RUN_MISS_SETTLE_SQL` (the backoff or failure that count calls for) in ONE transaction,
     * by this object's clock. Null = the claim no longer held the run, or had begun.
     */
    async jobRunMiss(
      id: string,
      owner: string,
      note: string,
      scope?: JobRunScope,
    ): Promise<{ misses: number; failed: boolean } | null> {
      return this.withJobRunEnd(scope, (announce) => {
        const at = new Date(Date.now()).toISOString();
        const counted = this.sql.exec(JOB_RUN_MISS_SQL, at, id, owner).toArray()[0] as
          | { admission_misses: number }
          | undefined;
        if (!counted) return null;
        const o = admissionMissOutcome(counted.admission_misses, at, note);
        const settled =
          this.sql.exec(JOB_RUN_MISS_SETTLE_SQL, o.status, o.nextAttemptAt, o.endedAt, o.lastError, id, counted.admission_misses)
            .rowsWritten > 0;
        if (settled && o.status === 'failed') announce(id);
        return { misses: counted.admission_misses, failed: o.status === 'failed' };
      });
    }

    /**
     * #2034 (#2042 r4): BEGIN a claimed pass — `JOB_RUN_BEGIN_SQL`, the commitment point: one
     * compare-and-set judged by this object's clock as it runs, never by a time the coordinator
     * computed. The coordinator invokes the handler if and only if this wrote.
     */
    async jobRunBegin(id: string, owner: string, marginMs: number): Promise<boolean> {
      const now = Date.now();
      return (
        this.sql.exec(JOB_RUN_BEGIN_SQL, new Date(now).toISOString(), id, owner, new Date(now + marginMs).toISOString())
          .rowsWritten > 0
      );
    }

    /**
     * #2034: a step boundary — renew the pass's lease, then read the step's ledger row, in one
     * round trip. A pass that lost its lease reads nothing and stops.
     */
    async jobStepBegin(
      runId: string,
      step: string,
      owner: string,
      leaseMs: number,
    ): Promise<{ held: boolean; row: JobStepRow | null }> {
      // #2042 r4: renewed to this object's now plus the lease.
      const stamp = Date.now();
      const until = new Date(stamp + leaseMs).toISOString();
      return this.revision.transactionSync(() => {
        if (this.sql.exec(JOB_RUN_RENEW_SQL, until, runId, owner).rowsWritten === 0) return { held: false, row: null };
        // D-85: the renewal stamps an open pass record.
        this.sql.exec(JOB_PASS_STAMP_SQL, new Date(stamp).toISOString(), runId, owner);
        return { held: true, row: this.stepRow(runId, step) };
      });
    }

    /**
     * One step's ledger row — a non-null `result` is what means completed. Not called by a
     * coordinator since #2034 (`jobStepBegin` reads it while renewing); kept for one a deploy behind.
     */
    async jobStepRow(runId: string, step: string): Promise<JobStepRow | null> {
      return this.stepRow(runId, step);
    }

    private stepRow(runId: string, step: string): JobStepRow | null {
      return (
        (this.sql
          .exec(
            'SELECT step, result, attempts, last_error FROM _substrat_job_steps WHERE run_id = ? AND step = ?',
            runId,
            step,
          )
          .toArray()[0] as unknown as JobStepRow | undefined) ?? null
      );
    }

    /** Record one step attempt. `result` non-null = it completed and must not re-run. */
    async jobStepRecord(
      runId: string,
      step: string,
      result: string | null,
      attempts: number,
      lastError: string | null,
      at: string,
      owner?: string,
      leaseMs?: number,
    ): Promise<boolean> {
      // Only while the run is still `running` (#1632) and the pass holds its lease (#2034),
      // renewing the lease — to this object's now plus `leaseMs` (#2042 r4) — in the same
      // transaction; see `JOB_STEP_RECORD_SQL`. A coordinator from before leases sends neither,
      // holds no lease, and renews nothing.
      return this.revision.transactionSync(() => {
        const stamp = Date.now();
        const until = leaseMs === undefined ? null : new Date(stamp + leaseMs).toISOString();
        if (until !== null && this.sql.exec(JOB_RUN_RENEW_SQL, until, runId, owner ?? null).rowsWritten === 0) {
          return false;
        }
        if (until !== null) this.sql.exec(JOB_PASS_STAMP_SQL, new Date(stamp).toISOString(), runId, owner ?? null);
        this.sql.exec(JOB_STEP_RECORD_SQL, runId, step, result, attempts, lastError, at, runId, owner ?? null);
        return true;
      });
    }

    /**
     * A COMMITTED pass: the run's new state and the dropping of its step ledger, in
     * ONE RPC so they cannot come apart.
     *
     * Same reasoning as `jobRunStartOrJoin` — the single round trip is the
     * atomicity. As two calls, a stop in between leaves the advanced cursor beside
     * the finished pass's memo rows, and a handler that reuses a step name across
     * passes (legal: the determinism rule binds names to the payload and prior
     * results, not to the cursor) then skips work it never did. The kernel's
     * `runJobPass` carries the full argument.
     */
    async jobCommitPass(id: string, patch: JobRunPatch, owner?: string, scope?: JobRunScope): Promise<boolean> {
      // `transactionSync` with both statements inline — NOT `await
      // this.jobRunPatch(...)` then the delete. The await is an output-gate
      // boundary, which is precisely the gap this method exists to close.
      return this.withJobRunEnd(scope, (announce, passEnded) => {
        // #2034: the ledger goes only with a patch that applied — a stale holder's commit must
        // not empty the ledger of the pass that took the run over.
        if (this.sql.exec(JOB_RUN_PATCH_SQL, ...this.jobPatchArgs(id, patch, owner)).rowsWritten === 0) return false;
        this.closePassRecord(id, owner, 'committed', scope, passEnded);
        if (patch.status !== 'running') announce(id);
        // §6 row 30: after the end is announced, which reads the steps this drops; an ended process
        // keeps the rows that name a person (`JOB_STEPS_DROP_SQL`).
        this.sql.exec(JOB_STEPS_DROP_SQL, id, id);
        return true;
      });
    }

    /**
     * D-85: close the run's open pass record, if `owner`'s pass has one, inside the caller's
     * transaction; while pass records are on, announce it (`job.pass-ended`) and call `passEnded`.
     */
    private closePassRecord(
      runId: string,
      owner: string | undefined,
      outcome: 'committed' | 'failed',
      scope: JobRunScope | undefined,
      passEnded: () => void,
    ): void {
      // A coordinator from before leases sends no owner; its pass opened no record, so none closes.
      if (owner === undefined) return;
      const stamp = this.passStamp(scope);
      const closed = closeJobPass(this.passDb, { runId, owner, outcome, at: new Date().toISOString() }, stamp);
      if (closed > 0 && stamp) passEnded();
    }

    /** D-85, K-70: the synchronous statements `job-pass-ledger.ts` runs, on this object's SQL. */
    private readonly passDb: JobPassSql = {
      all: (sql, params) => this.sql.exec(sql, ...params).toArray() as Record<string, unknown>[],
      run: (sql, params) => this.sql.exec(sql, ...params).rowsWritten,
    };

    /** D-85, K-70: what a `job.pass-ended` is stamped with, or null: the switch off, or no scope sent. */
    private passStamp(scope: JobRunScope | undefined): JobPassEndedStamp | null {
      if (!scope || this.platformSwitches().passRecords !== PASS_RECORDS_ON) return null;
      return {
        tenantId: scope.tenantId,
        scopeId: scope.scopeId,
        now: new Date().toISOString(),
        mintEventId: (ms) => this.mintEventId(ms),
        version: this.env.SUBSTRAT_VERSION_ID ?? null,
        app: this.env.SUBSTRAT_VERTICAL || null,
      };
    }

    /**
     * D-85, K-70: add egress (`requests`, 1 by default, and `bytes`) to `owner`'s open pass record on a
     * run (`recordJobPassEgress`), as the pass box reports it. False with the switch off, or with no
     * open record under that lease.
     */
    async jobPassEgress(runId: string, owner: string, host: string, bytes: number, requests?: number): Promise<boolean> {
      if (this.platformSwitches().passRecords !== PASS_RECORDS_ON) return false;
      return recordJobPassEgress(this.passDb, runId, owner, host, bytes, requests);
    }

    /**
     * D-85: open a container pass's record under its lease (`JOB_PASS_OPEN_SQL`), before its container
     * starts. True = start it; false = the pass lost its run. With the switch off
     * (`SUBSTRAT_PASS_RECORDS`), nothing is written and the pass starts.
     */
    async jobPassOpen(open: JobPassOpen): Promise<boolean> {
      if (this.platformSwitches().passRecords !== PASS_RECORDS_ON) return true;
      const at = new Date().toISOString();
      return (
        this.sql.exec(JOB_PASS_OPEN_SQL, open.id, open.runtime, open.instanceType, at, at, open.runId, open.owner).rowsWritten > 0
      );
    }

    /** #3823: how many of a job's runs other than one are running a pass now (`JOB_RUN_LIVE_PASSES_SQL`), by this object's clock. */
    async jobLivePasses(moduleId: string, job: string, exceptRunId: string): Promise<number> {
      const [row] = this.sql.exec(JOB_RUN_LIVE_PASSES_SQL, new Date().toISOString(), moduleId, job, exceptRunId).toArray();
      return Number((row as { n: number } | undefined)?.n ?? 0);
    }

    /** D-85: a page of this scope's pass records (`JOB_PASS_LIST_SQL`). */
    async jobPassList(page: JobPassPage): Promise<JobPassRow[]> {
      return this.sql.exec(JOB_PASS_LIST_SQL, ...jobPassPageArgs(page)).toArray() as unknown as JobPassRow[];
    }

    // -- guards (K-17) --------------------------------------------------------

    /** This scope's spine, read under whatever transaction the caller already opened. */
    private versionAt(ref: EntityRef): EntityVersion | null {
      const q = entityVersionQuery(ref);
      return entityVersionOf(this.sql.exec(q.sql, ...q.params).toArray() as unknown as EntityVersionRow[]);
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

    // -- migrations (port of applyPendingMigrations) --------------------------

    private ensureMigrations(): Promise<boolean> {
      // Track B: a store holding part of a load serves nothing, and runs no migration over it.
      if (this.loadInPieces) return Promise.reject(substratError('precondition_failed', STAGED_LOAD_REFUSAL));
      if (!this.migrationPromise) {
        // K-69: read before the pass, so a scope with nothing applied yet reads as a provision.
        const upgrade = this.applied.size > 0;
        // #3316: counted as the migration it is, not as whichever entry woke it — the first
        // operation after a promote runs the whole pass.
        const pass = this.scopeWork
          ? this.scopeWork.apart('migration-pass', 'migration', () => this.applyPendingMigrations())
          : this.applyPendingMigrations();
        // K-69: only after the pass SUCCEEDED — a scope failing closed asks for nothing, and the
        // rejection passes through untouched.
        this.migrationPromise = pass.then(async (applied) => {
          // B18: before the first intent this object writes, so a cap it lifts is lifted from the start.
          await this.loadDeliveryModeSeen();
          if (this.askReconcileOnWake(upgrade)) await this.wakeForPlatformIntent('reconcile-on-wake');
          return applied;
        });
      }
      return this.migrationPromise;
    }

    /**
     * K-69 (rfc/tenant-scale.md §7.5): the first wake on a version this scope has not asked about
     * writes one `provision-reconcile` intent (`reconcileOnWake`). Never throws: a scope that cannot
     * ask is still reached by the batched pass, and failing the request over it protects nothing.
     * True when it wrote the intent.
     */
    private askReconcileOnWake(upgrade: boolean): boolean {
      try {
        const asked = reconcileOnWake(this.sql, this.env.SUBSTRAT_VERSION_ID, upgrade, new Date().toISOString(), this.mintIntentId, this.intentCapsLifted());
        if (asked !== 'requested') return false;
        this.reconcileAskUnsignalled = true;
        return true;
      } catch (err) {
        console.warn('reconcile-on-wake: could not ask; the batched pass is the backstop', {
          error: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    }

    /**
     * K-69 (#3435): the ask is written by the migration pass, not by a committing door, so neither
     * of the commit's two kicks sees it. The router's flag rides only a committed invoke's response
     * (`takeReconcileAsk`), and a wake whose requests commit nothing (page loads, reads, OIDC
     * discovery) never carries one; the scope's own wake (`noteScopeWake`) runs only after a commit.
     * Left to those, the ask waited for the next pass. So the pass arms the scope's wake itself, as
     * a commit that enqueued an intent would: its alarm asks for the drain within seconds, whatever
     * request woke the scope. The router's flag still goes out on a committed invoke, which is
     * sooner; the alarm then finds the intent settled and asks nothing.
     *
     * The scope names itself as its stubs do (`idFromName(scopeId)`), and its tenant as the pair
     * check reads it (`tenantVerdict`): the `provisioned_for` receipt, or, on a scope from before
     * receipts, the one tenant its role rows name. Missing either, it arms nothing: the flag and the
     * pass remain. Never throws, as `noteScopeWake` does not.
     */
    private async wakeForPlatformIntent(what: string): Promise<void> {
      try {
        const tenant = tenantIdOf.safeParse(this.provisionedFor() ?? this.soleRoleTenant());
        const scope = scopeIdOf.safeParse(this.ctx.id.name);
        if (tenant.success && scope.success) await this.noteScopeWake(tenant.data, scope.data);
      } catch (err) {
        console.error(`${what}: scope wake not armed; the router flag and the pass remain`, err);
      }
      await this.handOffPlatformIntent(what);
    }

    /**
     * #3704: the ask has no commit's handoff to carry it to the delivery broker, for the same reason
     * it has no commit's kick. A scope that commits nothing after the wake would leave it past the
     * broker's marks until its next commit, so a live broker never heard of it. So it is handed off
     * here, as a commit's messages are.
     *
     * The ids are the ones the handoff state was kept under when the tenant's mode went on, as the
     * alarm's retry reads them (`retryHandoff`), not the receipt guess above: a scope with no handoff
     * state has no mode on, and nothing to hand off. Never throws. The handoff reads storage and SQL
     * only, never the migration pass this runs at the end of.
     */
    private async handOffPlatformIntent(what: string): Promise<void> {
      try {
        const state = (await this.ctx.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY)) ?? null;
        const tenant = tenantIdOf.safeParse(state?.tenantId);
        const scope = scopeIdOf.safeParse(state?.scopeId);
        if (!tenant.success || !scope.success) return;
        await this.handOffCommitted(tenant.data, scope.data);
      } catch (err) {
        console.error(`${what}: the intent was not handed off; the next commit or the alarm hands it off`, err);
      }
    }

    /** The one tenant this scope's role rows name, or null for none or several (`tenantVerdict`'s `inferred`). */
    private soleRoleTenant(): string | null {
      if (!this.hasTable('_substrat_roles')) return null;
      const rows = this.sql.exec('SELECT DISTINCT tenant_id FROM _substrat_roles LIMIT 2').toArray() as { tenant_id: string }[];
      return rows.length === 1 ? rows[0]!.tenant_id : null;
    }

    /** K-69: 1 once, on the first committed invoke after the wake asked, so its response flags a drain. */
    private takeReconcileAsk(): number {
      if (!this.reconcileAskUnsignalled) return 0;
      this.reconcileAskUnsignalled = false;
      return 1;
    }

    /**
     * The derivation plans of the modules this scope runs — what `repairDerivedObjects` and its
     * checks read. #2993 part 3: a typed scope carries only its type's tables, so only what its type
     * runs was derived onto them.
     */
    private derivedPlans(): DerivedPlans {
      const all = { state: this.statePlans, lists: this.listPlans, search: this.searchPlans };
      if (!scopeTypePlan.declared) return all;
      const own = <P extends { moduleId: string }>(plans: ReadonlyMap<string, P>) =>
        new Map([...plans].filter(([, plan]) => this.runs(plan.moduleId)));
      return { state: own(all.state), lists: own(all.lists), search: own(all.search) };
    }

    /**
     * #2993 part 3: this scope's type. `home` on a class with no declared types (read from nothing),
     * for a scope from before types, and for a store not provisioned yet, whose provision fixes it.
     */
    private scopeType(): string {
      if (!scopeTypePlan.declared) return HOME_SCOPE_TYPE;
      return (this.scopeTypeHeld ??= this.metaValue(SCOPE_TYPE_META_KEY) ?? HOME_SCOPE_TYPE);
    }

    /** #2993 part 3: whether this scope's type runs the module. Every module runs on an untyped class. */
    private runs(moduleId: string): boolean {
      return !scopeTypePlan.declared || scopeTypeRuns(scopeTypePlan, this.scopeType(), moduleId);
    }

    /** #2993 part 3: the erasure plans of the modules this scope's type runs, whose tables it holds. */
    private erasurePlansRun(): ModuleErasurePlan[] {
      return scopeTypePlan.declared ? this.erasurePlans.filter((p) => this.runs(p.moduleId)) : this.erasurePlans;
    }

    /** #2993 part 3: the registered modules this scope's type runs, in registration order. */
    private modulesRun(): RegisteredModule[] {
      const all = [...this.modules.values()];
      return scopeTypePlan.declared ? all.filter((m) => this.runs(m.id)) : all;
    }

    /**
     * #2993 part 3: fix this scope's type, at its provision — the hosted half of the pure host's
     * `scopes.scope_type`, kept in the scope's own `_substrat_meta` as its tenant is, because this
     * object decides which modules it runs. Judged by the kernel's rule against this class's
     * declared types: an undeclared type is `validation_failed`, and a type other than the one held
     * is `conflict`, both before anything is written. A store that holds no type but was provisioned,
     * or holds data, is a `home` scope (it ran every module); only an empty one takes a new type.
     *
     * Migrates nothing, so the host calls it before anything else touches a new scope: a pass run
     * first would lay down `home`'s tables. Answers the type held, written only when not `home`.
     */
    async fixScopeTypeReply(requested: string | undefined, scopeId: ScopeId): Promise<DoReply<string>> {
      return replyOf(() =>
        this.queue.enqueue(() => {
          const held = this.metaValue(SCOPE_TYPE_META_KEY);
          const recorded = held !== null ? held : this.provisionedFor() !== null || this.holdsData() ? null : undefined;
          const type = provisionedScopeType(scopeTypePlan, requested, recorded, scopeId);
          if (held === null && type !== HOME_SCOPE_TYPE) {
            this.revision.transactionSync(() => {
              this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, SCOPE_TYPE_META_KEY, type);
            });
          }
          this.scopeTypeHeld = type;
          return type;
        }),
      );
    }

    /** #2995: this scope's parent, `null` when it has none. Read once; never written but by `fixScopeParentReply`. */
    private scopeParent(): string | null {
      if (this.scopeParentHeld === undefined) this.scopeParentHeld = this.metaValue(PARENT_SCOPE_META_KEY);
      return this.scopeParentHeld;
    }

    /**
     * #2995 (K-64): fix this scope's parent, at its provision as a child — the hosted half of the pure
     * host's `scopes.parent_scope_id`, kept in the scope's own `_substrat_meta` beside its type, so a
     * CP-less host's doors can judge a child with no directory to ask. Fixed once, by the kernel's
     * `provisionedParent`: a provision restating the link, or naming none, keeps it; one naming another
     * parent, or a parent for a store already provisioned without one, is `conflict` and writes nothing.
     * Called after `fixScopeTypeReply` and before anything migrates. Answers the parent held.
     */
    async fixScopeParentReply(requested: string | undefined, scopeId: ScopeId): Promise<DoReply<string | null>> {
      return replyOf(() =>
        this.queue.enqueue(() => {
          const held = this.metaValue(PARENT_SCOPE_META_KEY);
          const recorded = held !== null ? held : this.provisionedFor() !== null || this.holdsData() ? null : undefined;
          const parent = provisionedParent(requested, recorded, scopeId);
          if (held === null && parent !== null) {
            this.revision.transactionSync(() => {
              this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, PARENT_SCOPE_META_KEY, parent);
            });
          }
          this.scopeParentHeld = parent;
          return parent;
        }),
      );
    }

    /** #2993 part 3: this scope's type, for a host that seats or probes by it. Reads; writes nothing. */
    async scopeTypeHere(): Promise<string> {
      return this.scopeType();
    }

    /** A multi-statement script on this DO's own handle, one statement per exec. */
    private runScript(ddl: string): void {
      for (const stmt of executableSqlStatements(ddl)) this.sql.exec(stmt);
    }

    /**
     * #2090: the repair a pass with nothing pending runs, in a transaction of its own. A lost
     * state column fails the scope closed like a failed migration, named by the journaled
     * migration that added the column — the pure host's `repairDerived`.
     */
    private async repairDerived(): Promise<void> {
      try {
        await this.revision.transaction(async () => {
          this.revisionSuspended = true;
          try {
            repairDerivedObjects(doSpineSql(this.sql), (ddl) => this.runScript(ddl), this.derivedPlans(), {
              after: 'an applied migration',
            });
          } finally {
            this.revisionSuspended = false;
          }
        });
      } catch (err) {
        const version = err instanceof StateColumnLost ? err.migration : 'kernel@derived-objects';
        this.lastFailure = { version, error: (err as Error).message };
        throw migrationFailedError(version, (err as Error).message);
      }
    }

    /** Resolves true if this call applied at least one migration. */
    private async applyPendingMigrations(): Promise<boolean> {
      // #2993 part 3: a scope applies only its type's migrations, so it carries no other type's tables.
      const { pending, diverged } = await planMigrations(this.modulesRun(), this.applied);
      if (diverged) {
        // Recorded as a failed migration is, so the coordinator projects it the same way.
        this.lastFailure = diverged;
        throw migrationFailedError(diverged.version, diverged.error);
      }
      if (pending.length === 0) {
        // #2090: once per pass — so once per wake, and on every `retryMigrations` — check and
        // repair what the kernel derived onto the tables. Their migrations are journaled and will
        // never run again, so this is what reaches a scope stripped before the pass checked.
        await this.queue.enqueue(async () => this.repairDerived());
        return false;
      }
      // #2349: before the bookmark and before any SQL, the registered set is held to the one
      // stored for the version this script serves. Only here, so a scope with nothing pending
      // never computes it.
      const unstored = await migrationSetDivergence(this.modules.values(), this.env.SUBSTRAT_MIGRATIONS_DIGEST);
      if (unstored) {
        const key = `${pending[0]!.moduleId}@${pending[0]!.migration.version}`;
        this.lastFailure = { version: key, error: unstored };
        throw migrationFailedError(key, unstored);
      }
      this.migrationRuns += 1;
      await this.queue.enqueue(async () => {
        // #286: bookmark the instant before an UPGRADE migrates live data — the
        // backout's rewind point. Skipped on first provision (`applied` empty: an
        // empty scope has nothing to rewind to) and where PITR does not exist
        // (local dev, miniflare — the API is production-plane only). Taken inside
        // the queue so no writer can slip between the bookmark and the migration,
        // and committed immediately: if the migration below FAILS, the bookmark
        // row is precisely what survives to back out to.
        const storage = this.ctx.storage as unknown as {
          getCurrentBookmark?: () => Promise<string>;
        };
        if (this.applied.size > 0 && typeof storage.getCurrentBookmark === 'function') {
          try {
            const bookmark = await storage.getCurrentBookmark();
            this.sql.exec(
              `INSERT OR IGNORE INTO _substrat_migration_bookmarks (bookmark, taken_at, pending)
               VALUES (?, ?, ?)`,
              bookmark,
              new Date().toISOString(),
              JSON.stringify(pending.map((p) => `${p.moduleId}@${p.migration.version}`)),
            );
          } catch {
            // A failed bookmark must not block the migration: the scope would fail
            // closed over a safety net, which protects nothing. The backup path
            // (#278) remains the fallback rewind point.
          }
        }
        for (const [i, { moduleId, migration, digest, authored }] of pending.entries()) {
          const key = `${moduleId}@${migration.version}`;
          if (this.applied.has(key)) continue;
          let recorded: string | null = digest;
          try {
            await this.revision.transaction(async () => {
              const already = this.sql
                .exec(
                  'SELECT sql_digest FROM _substrat_migrations WHERE module_id = ? AND version = ?',
                  moduleId,
                  migration.version,
                )
                .toArray()[0] as { sql_digest: string | null } | undefined;
              if (already) {
                // Applied since this pass read the journal: held to the same digest rule.
                const error = migrationDivergence(already.sql_digest, digest, authored);
                if (error) throw new Error(error);
                recorded = already.sql_digest;
              } else {
                const started = performance.now();
                const before = (this.sql.exec('SELECT total_changes() AS n').toArray()[0] as { n: number }).n;
                // #1898, #2066: a migration runs on this DO's own handle, not `ctx.sql`, so the
                // spine rules a migration is held to are applied here.
                assertMigrationSql(migration.sql, { key, digest, authored });
                // #2068: the ownership ledger is the kernel's — no migration may name it, not even to
                // read it (the spine rules above allow reads).
                assertMigrationLeavesLedgerAlone(migration.sql, `migration ${key}`);
                // #1722: not counted per statement, so `total_changes()` measures the migration
                // alone. The journal row below is a write, and advances the revision once.
                // #2068: run one statement at a time, keeping the table set either side of each.
                let steps: TableStep[];
                this.revisionSuspended = true;
                try {
                  // #115: an authored one is also held to the data-loss fence, inside this transaction.
                  steps = runMigrationStatements(
                    doSpineSql(this.sql),
                    migration,
                    (stmt) => {
                      this.sql.exec(stmt);
                    },
                    { key, authored },
                  );
                  // #2090: the state columns this migration must have left, and after the last of
                  // the pass, the triggers and indexes a create-copy-rename rebuild dropped.
                  const last = i === pending.length - 1;
                  afterMigration(doSpineSql(this.sql), (ddl) => this.runScript(ddl), this.derivedPlans(), key, last);
                } finally {
                  this.revisionSuspended = false;
                }
                const after = (this.sql.exec('SELECT total_changes() AS n').toArray()[0] as { n: number }).n;
                // After the count: `rows_changed` is the migration's own, never the kernel's bookkeeping.
                recordOwnershipSteps(doSpineSql(this.sql), moduleId, steps, new Date().toISOString());
                this.sql.exec(
                  'INSERT INTO _substrat_migrations (module_id, version, applied_at, duration_ms, rows_changed, sql_digest) VALUES (?, ?, ?, ?, ?, ?)',
                  moduleId,
                  migration.version,
                  new Date().toISOString(),
                  Math.max(0, Math.round(performance.now() - started)),
                  after - before,
                  digest,
                );
              }
            });
          } catch (err) {
            // Retained so the coordinator can project it into the directory without
            // re-parsing the thrown message. The throw stays: `invoke` awaits
            // `ensureMigrations` on every operation and relies on the rejection to
            // fail closed, so resolving here would serve a half-migrated schema.
            // workerd logs this throw as `Uncaught (in promise)` when it leaves an RPC method,
            // as it does every exception an RPC call returns (a dump refusal, a denied check).
            // It is not an unhandled rejection: every caller awaits the memoised promise, and
            // the coordinator records the failure it receives (#1898 review).
            this.lastFailure = { version: key, error: (err as Error).message };
            throw migrationFailedError(key, (err as Error).message);
          }
          this.applied.set(key, recorded);
        }
      });
      return true;
    }

    /**
     * Events of `eventType` this delivery target has not yet consumed (K-22 §4.2).
     *
     * Executors run on the COORDINATOR, not here: they act through `HostAdmin`,
     * which is outside this DO. So the drain is a read here, the effect happens
     * there, and `recordExecutorAttempt` journals it afterwards — claiming before
     * running would make delivery at-most-once and lose an effect on any crash in
     * between.
     *
     * "Not yet consumed" means never attempted, or retrying and now due (#100).
     * Terminal rows — delivered or dead-lettered — are excluded by the join.
     *
     * Decoded per row (#1636). A row that will not decode comes back in `undecodable`,
     * never as an event: the coordinator journals it as a dead letter, and its handler is
     * never handed an event built from stand-ins. The whole list used to be one
     * `rows.map(decode)`, so one bad row threw the executor's pending list on every pass.
     * The journal write stays on the coordinator, beside every other attempt it records —
     * this stays a read.
     */
    async pendingExecutorDeliveries(
      deliveryId: string,
      eventType: string,
      /**
       * K-69: a sweeper's pass, leaving this scope's retries to its alarm where the scope agrees
       * (`leavesExecutorRetries`). Then the answer holds first attempts only, and says so
       * (`retriesOnAlarm`). LAST, as a positional RPC's new argument must be.
       */
      leaveRetries = false,
      /**
       * K-69, K-74: the scope's own alarm draining (`runScopeDueWork`). Where it makes the first
       * attempts (`SUBSTRAT_EXECUTOR_FIRST_DUE`), it reads only those past the grace, so it never makes
       * one an operation's tail is still making, and it notes which deliveries its host asked about.
       * LAST, as a positional RPC's new argument must be; an older host never sends it.
       */
      alarmDrain = false,
    ): Promise<{
      events: DomainEvent[];
      undecodable: { eventId: string; error: string }[];
      retriesOnAlarm?: true;
      firstAttemptsOnAlarm?: true;
      overdue?: true;
    }> {
      const firstOnly = leaveRetries && (await this.leavesExecutorRetries());
      if (firstOnly && (await this.leavesFirstAttempts(deliveryId, eventType))) {
        // The pass reads nothing for this delivery: its retries and its first attempts are the alarm's.
        // K-69: said overdue where the alarm had lost work that was due, which an arm since repaired.
        return { events: [], undecodable: [], retriesOnAlarm: true, firstAttemptsOnAlarm: true, ...(this.takeOverdueSeen() ? { overdue: true as const } : {}) };
      }
      let firstBefore: string | null = null;
      if (alarmDrain && !leaveRetries) {
        const held = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null;
        if (this.firstAttemptsMayBeAlarms(held)) {
          firstBefore = new Date(Date.now() - firstAttemptGraceMs).toISOString();
          this.#firstAttemptsAsked?.set(deliveryId, eventType);
        }
      }
      // K-69, K-74: first attempts the alarm held, which this pass takes back (`firstAttemptsTakenBack`).
      const takenBackLate = firstOnly && (await this.firstAttemptsTakenBack(deliveryId, eventType));
      // K-69: a retry the alarm had lost, which `leavesExecutorRetries` re-armed, is this answer's to say.
      const retryLost = firstOnly && this.takeOverdueSeen();
      return {
        ...this.readExecutorDeliveries(deliveryId, eventType, firstOnly, firstBefore),
        ...(firstOnly ? { retriesOnAlarm: true as const } : {}),
        ...(takenBackLate || retryLost ? { overdue: true as const } : {}),
      };
    }

    /**
     * K-69, K-74: a pass that leaves this scope's retries to its alarm but reads this delivery's first
     * attempts again, though the alarm held them (`firstAttempts`): `SUBSTRAT_EXECUTOR_FIRST_DUE` was
     * unbound, as a rollback does. The delivery leaves the record, so the pass owns its first attempts
     * from here and this is judged once. True where one of them was late by more than the grace and
     * `OVERDUE_SLACK_MS` and the alarm's last run had not met it (`alarmMet`): work the alarm had lost,
     * which this pass now makes, said `overdue` as a re-armed alarm is. Reached only where the alarm takes
     * the retries, which a due switch must be bound for; with every switch off, never.
     */
    private async firstAttemptsTakenBack(deliveryId: string, eventType: string): Promise<boolean> {
      const held = (await this.ctx.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null;
      if (held?.firstAttempts?.[deliveryId] !== eventType) return false;
      const due = this.firstAttemptDueAt({ [deliveryId]: eventType }, null);
      const late = due !== null && due < Date.now() - OVERDUE_SLACK_MS && !(await this.alarmMet(due));
      const { [deliveryId]: _taken, ...rest } = held.firstAttempts;
      const { firstAttempts: _first, firstBackoff, ...kept } = held;
      await this.ctx.storage.put(PURGE_ALARM_KEY, {
        ...kept,
        ...(Object.keys(rest).length > 0 ? { firstAttempts: rest, ...(firstBackoff ? { firstBackoff } : {}) } : {}),
      } satisfies PurgeAlarmState);
      return late;
    }

    /**
     * `pendingExecutorDeliveries`'s read: with `firstOnly`, the deliveries never attempted alone; with
     * `firstBefore` (K-69, K-74), first attempts only of events no later than it.
     */
    private readExecutorDeliveries(
      deliveryId: string,
      eventType: string,
      firstOnly: boolean,
      firstBefore: string | null = null,
    ): { events: DomainEvent[]; undecodable: { eventId: string; error: string }[] } {
      // The last day's events, walking them all once a day (`readDueExecutorRows`); its stamp is bookkeeping.
      const rows = this.revision.bookkeeping(() =>
        readDueExecutorRows<OutboxRow>(doSpineSql(this.sql), executorWalks.inMeta(doSpineSql(this.sql)), deliveryId, eventType, { now: Date.now(), firstOnly, firstBefore }),
      );
      const events: DomainEvent[] = [];
      const undecodable: { eventId: string; error: string }[] = [];
      for (const r of rows) {
        try {
          events.push(domainEventOf(r));
        } catch (err) {
          undecodable.push({ eventId: r.id, error: String(err) });
        }
      }
      return { events, undecodable };
    }

    /**
     * Whether this scope is a copy (#2005) — the classification on its `_substrat_copy_origin` row
     * (#2009), which only the directory's word sets, not a load's events mark. A CP-less
     * coordinator has no directory to read a scope's kind from, so this is how it holds a copy's
     * executor deliveries inert; a coordinator with a directory asks that instead.
     */
    isCopy(): boolean {
      return this.sql.exec(IS_COPY_SQL).toArray().length > 0;
    }

    /** #3540: `isCopy`, read on a scope that may not hold the classification's table yet. */
    private isCopyRead(): boolean {
      return this.hasTable('_substrat_copy_origin') && this.isCopy();
    }

    /** Whether this scope is a clean-room copy (#3108, `CLEAN_ROOM_COPY_SQL`): what a seeded preview's persona link is behind. */
    isCleanRoomCopy(): boolean {
      return this.hasTable('_substrat_copy_origin') && this.sql.exec(CLEAN_ROOM_COPY_SQL).toArray().length > 0;
    }

    /**
     * When the sample world's build that is open in this scope began (25d A, `WORLD_BUILD_META_KEY`),
     * or null when none is: never opened (a scope seeded before the marker reads so), or closed by
     * the build completing. An open one is a build still running or one that never finished.
     */
    worldBuildOpenedAt(): string | null {
      return this.hasTable('_substrat_meta') ? this.metaValue(WORLD_BUILD_META_KEY) : null;
    }

    /**
     * Open a world build at `at`, before its people are seated: true when this call opened it,
     * false when one is open already, which a concurrent seating holds. Checked and written in one
     * transaction, so two seatings never both build. An ordinary write, not bookkeeping: the marker
     * belongs to the world's records, so it advances the write revision and a carry takes it along.
     */
    openWorldBuild(at: string): boolean {
      let opened = false;
      this.revision.transactionSync(() => {
        if (this.metaValue(WORLD_BUILD_META_KEY) !== null) return;
        this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, WORLD_BUILD_META_KEY, at);
        opened = true;
      });
      return opened;
    }

    /** Close the build opened at `at`, once it has completed: true when it was the one open. */
    closeWorldBuild(at: string): boolean {
      let closed = false;
      this.revision.transactionSync(() => {
        if (this.metaValue(WORLD_BUILD_META_KEY) !== at) return;
        this.sql.exec(`DELETE FROM _substrat_meta WHERE key = ?`, WORLD_BUILD_META_KEY);
        closed = true;
      });
      return closed;
    }

    /** The lifecycle the platform last delivered to this scope (#1713), or null for none. */
    lifecycle(): StoredScopeLifecycle | null {
      return readLifecycle(this.switchSql());
    }

    /**
     * Store a lifecycle the platform delivered (#1713, `writeLifecycle`): kept only when it is not
     * older than the one held. Bookkeeping, like the copy marker: it changes what runs here, not
     * the scope's data, so it does not advance the write revision a carry fences on.
     */
    setLifecycle(
      next: ScopeLifecycle,
      /** #2016: the tenant the directory delivered this lifecycle for. A scope it is foreign to
       *  (`tenantVerdict`) refuses the delivery untouched; one provisioned before the receipt
       *  existed, whose role rows name this tenant, records it — the back-fill. */
      tenantId?: TenantId,
    ): LifecycleDelivery | { refused: 'tenant'; message: string } {
      const { verdict, held } = tenantId === undefined ? { verdict: null, held: null } : this.tenantVerdict(tenantId);
      if (verdict === 'foreign') {
        return { refused: 'tenant', message: `lifecycle delivery ${foreignTenant(held, tenantId!)}` };
      }
      // The back-fill (`backfills`): the directory's word records the tenant.
      const backfill = verdict !== null && this.backfills(verdict);
      let out!: LifecycleDelivery;
      this.revision.transactionSync(() => {
        // A write the carry fences on, not bookkeeping: it happens once per legacy scope, and
        // over-counting only refuses a restore that could have landed. A carried-away copy takes
        // no write at all, so it is left to the next projection.
        if (backfill && !this.carriedAwayCopy) {
          this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, PROVISIONED_FOR_KEY, tenantId!);
        }
        out = { ...this.revision.bookkeeping(() => writeLifecycle(this.switchSql(), next)), tenantRecorded: this.provisionedFor() !== null };
      });
      return out;
    }

    /** Mark this scope a copy (#2005, `markCopyOrigin`): the repair of a copy that predates the
     *  marker. Answers whether this call stamped it; a store that already reads as a copy is left
     *  as it is, and a load's events mark is never moved (#2009). A sealed store (a carry's or a
     *  move's tombstone) is refused, as every other write to it is: the bookkeeping path skips that
     *  refusal, and a mark taken here would be lost with the tombstone while the scope serves unmarked
     *  where it went (#3466). Made again, it reaches the class the route names. */
    markCopy(): boolean {
      if (this.carriedAwayCopy) throw substratError('conflict', CARRIED_AWAY_MARK_REFUSAL);
      let marked = false;
      this.revision.transactionSync(() => {
        marked = this.revision.bookkeeping(() => markCopyOrigin(this.switchSql(), new Date().toISOString()));
      });
      return marked;
    }

    /**
     * RFC wire-signing §4: spend a signed call's nonce in this scope's own store, the claim the
     * platform's entry makes through the vertical's host (`claimWireNonceLocal`) after every other
     * check of the envelope has passed. `true` once per nonce; `false` for one already spent, or a
     * claim after `until`. A store at its cap throws, which the entry answers as the store's failure. In storage, so it survives an eviction. Bookkeeping, like the
     * copy marker: a nonce describes a call this store accepted, not its data, so it advances no
     * write revision a carry fences on, and no dump carries it.
     */
    claimWireNonce(nonce: string, until: number): boolean {
      let answer!: WireNonceClaim;
      this.revision.transactionSync(() => {
        answer = this.revision.bookkeeping(() =>
          claimWireNonceIn(this.switchSql(), nonce, until, Math.floor(Date.now() / 1000), undefined, this.wireNonceMemo),
        );
      });
      if (answer === 'full') throw new Error(WIRE_NONCE_FULL);
      return answer;
    }

    /**
     * Clear a mistaken copy classification (#2005, `clearCopyMarker`); a load's events mark stays,
     * so copied work still never runs here (#2009). A
     * clear is a write like any other (Codex #2008 r11), never bookkeeping: it lets the store run
     * work a copy holds inert, so it advances the write revision, and a carry that exported
     * before it cannot wipe the repaired store. That carry's wipe keeps it instead.
     */
    clearCopyMark(
      /** The store the caller means (Codex #2008 r12–r13): the platform's reconcile of the store a
       *  carry landed names that carry's load stamp and the revision it read, so a store another
       *  load has replaced since (a governed restore, whose classification is its own) is refused,
       *  compared here, in the clear's own transaction. Absent for staff's correction. */
      expect?: LoadMarker,
    ): 'cleared' | 'absent' | 'changed' {
      return this.revision.transactionSync(() => {
        const from = this.metaValue(WRITE_REVISION_KEY);
        if (expect && (this.metaValue(LOAD_STAMP_KEY) !== expect.loadStamp || from !== expect.revision)) {
          return 'changed' as const;
        }
        const outcome = clearCopyMarker(this.switchSql());
        // The clear's own revisions, so a carry's refused wipe can tell that this clear, and
        // nothing else, is what changed here since its export (`COPY_MARK_CLEARED_KEY`).
        if (outcome === 'cleared') {
          this.sql.exec(
            `INSERT INTO _substrat_meta (key, value) VALUES (?, ?)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
            COPY_MARK_CLEARED_KEY,
            JSON.stringify({ from, to: this.metaValue(WRITE_REVISION_KEY) }),
          );
        }
        return outcome;
      });
    }

    /**
     * The same read as a bare list of events, for a coordinator deployed before
     * `pendingExecutorDeliveries` (#1636). An undecodable row is left out rather than
     * thrown, so that pairing still delivers the rows behind it; the next coordinator
     * dead-letters it.
     */
    pendingExecutorEvents(deliveryId: string, eventType: string): DomainEvent[] {
      return this.readExecutorDeliveries(deliveryId, eventType, false).events;
    }

    /**
     * Journal one executor attempt (#100). `error` null means delivered;
     * `nextAttemptAt` null means terminal — so a failed attempt with no next time
     * is a dead letter.
     *
     * Written AFTER the effect, so a crash mid-effect retries rather than silently
     * marking success. The coordinator computes the backoff because it owns the
     * per-executor policy; the DO owns the state.
     *
     * `invocationId` is LAST because this is a positional RPC — the same rule
     * `recordScheduleRun` states. An old DO drops a trailing argument; a leading one
     * it binds, and every value after it lands one column to the left, silently.
     */
    recordExecutorAttempt(
      eventId: string,
      deliveryId: string,
      error: string | null,
      nextAttemptAt: string | null,
      /**
       * #1525: the call THIS attempt ran in, or null. Passed rather than read off
       * `this.invocationId`, and here there is no choice about it: executors run on
       * the COORDINATOR, so by the time this RPC arrives the queued body that held
       * the id has long returned and the field reads null. The coordinator is the
       * only side that knows, which is why the SQLite twin passes it too — a recorded
       * fact whose correctness argument differs per adapter is the kind that drifts.
       *
       * Defaulted, for the other half of the skew: a coordinator too old to pass it
       * calls this with four arguments, and `undefined` is not a value SQLite binds.
       * Null is the honest answer there anyway — that coordinator recorded no call.
       */
      invocationId: string | null = null,
    ): number {
      const prior = (
        this.sql
          .exec(
            'SELECT attempts FROM _substrat_deliveries WHERE event_id = ? AND consumer_module = ?',
            eventId,
            deliveryId,
          )
          .toArray() as unknown as { attempts: number }[]
      )[0];
      const attempts = (prior?.attempts ?? 0) + 1;
      this.sql.exec(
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
        eventId,
        deliveryId,
        new Date().toISOString(),
        error,
        attempts,
        nextAttemptAt,
        // #1525: the call this attempt ran in, as the coordinator named it.
        invocationId,
      );
      // K-69: a retry is the scope alarm's to run where a pass left retries to it. Not awaited: the
      // journal row is the fact, and a retry not armed is armed by the next pass's drain (`leavesExecutorRetries`).
      if (nextAttemptAt !== null) void this.armExecutorRetry(Date.parse(nextAttemptAt));
      return attempts;
    }

    /** How many attempts this delivery has already had — the backoff input. */
    executorAttempts(eventId: string, deliveryId: string): number {
      const row = (
        this.sql
          .exec(
            'SELECT attempts FROM _substrat_deliveries WHERE event_id = ? AND consumer_module = ?',
            eventId,
            deliveryId,
          )
          .toArray() as unknown as { attempts: number }[]
      )[0];
      return row?.attempts ?? 0;
    }

    /**
     * Pending platform intents (platform-intents.md) — rows a vertical enqueued via
     * `ctx.requestPlatform` awaiting the platform's drain. Read here; executed on the coordinator
     * with HostAdmin authority (the DO cannot provision); `settlePlatformRequest` journals the
     * outcome afterwards, exactly the executor-drain shape (read here, effect there).
     */
    pendingPlatformRequests(): PlatformRequestRawRow[] {
      return this.sql
        .exec(
          `SELECT ${PLATFORM_REQUEST_COLUMNS}
             FROM _substrat_platform_requests WHERE status = 'pending' ORDER BY id`,
        )
        .toArray() as unknown as PlatformRequestRawRow[];
    }

    /**
     * #4183: one bounded page of `pendingPlatformRequests`, oldest first, after `after` (the `next`
     * of the page before, or null). What the drain reads, so one RPC carries one page however many
     * intents the scope holds. The kernel's reader, as the pure host runs it.
     */
    pendingPlatformRequestPage(after: string | null): PendingPlatformRequestRawPage {
      return readPendingPlatformRequestPage(
        (query, ...params) => this.sql.exec(query, ...params).toArray(),
        after,
      );
    }

    /** One pending intent by id, or null: what a caller after one request reads, not the backlog. */
    pendingPlatformRequestById(id: string): PlatformRequestRawRow | null {
      return readPendingPlatformRequest((query, ...params) => this.sql.exec(query, ...params).toArray(), id);
    }

    /**
     * The intent JOURNAL, newest first (#618) — every intent whatever became of it, where
     * `pendingPlatformRequests` deliberately returns only the drainable ones. A settled row keeps
     * its `last_error` verbatim, and this is the only RPC that hands that back: before it, the full
     * text of a connector's refusal was reachable only through the read-only SQL console with
     * system tables toggled on. The filter/ordering come from the kernel so the DO, the host and
     * `ctx.platformRequests` cannot disagree about what "newest 50 of this kind" means.
     */
    platformRequestHistory(filter?: PlatformRequestFilter): PlatformRequestRawRow[] {
      const q = platformRequestHistoryQuery(filter);
      return this.sql
        .exec(q.sql, ...q.params)
        .toArray() as unknown as PlatformRequestRawRow[];
    }

    /**
     * Journal a platform-request outcome after the coordinator ran it. `status`: 'done' (succeeded),
     * 'failed' (terminal — unknown kind or given up), or 'pending' (transient failure, will retry).
     * `result` is COALESCE'd so a value written on an earlier pass (e.g. a minted sibling scope id,
     * for two-phase idempotency) survives a null on retry. `attempts` bumps each settle; `settled_at`
     * is set only on a terminal outcome.
     *
     * **Compare-and-set on `pending` (#1600 review).** The drain reads pending rows, runs a
     * handler, then settles — and between the read and the settle a subject erasure can redact
     * the row. Settling by `id` alone let that stale pass overwrite the redaction and write a
     * provider's reply, which can quote the person, back into `last_error`. Nothing legitimate
     * is refused: `pendingPlatformRequests` returns only pending rows, so every settle targets
     * one that was pending when it was read. A settle that finds the row already terminal does
     * nothing, deliberately silently — throwing would make the drain's blanket catch retry a
     * row that is correctly over.
     */
    settlePlatformRequest(
      id: string,
      status: 'pending' | 'done' | 'failed',
      result: string | null,
      lastError: string | null,
      lastFailure: string | null = null,
    ): void {
      const now = new Date().toISOString();
      this.revision.transactionSync(() => {
        this.sql.exec(
          `UPDATE _substrat_platform_requests
             SET status = ?, result = COALESCE(?, result), last_error = ?, last_failure = ?,
                 attempts = attempts + 1, settled_at = ?
           WHERE id = ? AND status = 'pending'`,
          status,
          result,
          lastError,
          lastFailure,
          status === 'pending' ? null : now,
          id,
        );
        // #3568: a settled row's message is cleared when its sender asked, and a mail-in address
        // request's allowlist always, in this transaction, as the kernel's settle does on the other
        // verb. Idempotent, and never a pending row.
        if (status !== 'pending') clearSettledIntentIn(this.switchSql(), id, now);
      });
    }

    /**
     * A settle that writes an outcome event (#2102): the kernel's one settle — the same
     * compare-and-set as the verb above — and the event in its transaction, written only when
     * this settle moved the row out of `pending`. Then the event reaches this scope's consumers,
     * as any committed write's does.
     *
     * A verb of its own rather than an argument on the one above, so a settle carrying no event
     * keeps reaching a DO class older than this change; only the new kind's settle needs it.
     */
    async settlePlatformRequestWithEvent(
      tenantId: TenantId,
      scopeId: ScopeId,
      id: PlatformRequestId,
      outcome: PlatformRequestSettle,
    ): Promise<void> {
      await this.ensureMigrations();
      return this.queue.enqueue(async () => {
        const liveSince = this.liveHighWaterMark();
        this.revision.transactionSync(() =>
          settlePlatformRequestIn(this.switchSql(), id, outcome, {
            tenantId,
            scopeId,
            now: new Date().toISOString(),
            mintEventId: (ms) => this.mintEventId(ms),
            version: this.env.SUBSTRAT_VERSION_ID ?? null,
          }),
        );
        // #1525: null — a settle is the platform's call, not one a vertical's caller made.
        await this.settleCommitted(tenantId, scopeId, liveSince, null);
      });
    }

    /**
     * Turn one connector delivery into a `connector:<provider>` platform intent (#574
     * phase 3) — the CP-less host's substitute for running the handler it cannot run.
     * One verb, not two, so the intent insert and the delivery journal commit together:
     * everything here is synchronous SQL in a single RPC, so a crash leaves either both
     * writes or neither, never an intent without its journal row (which would re-route
     * the event on the next drain).
     *
     * #3365: a full journal answers `null` BEFORE any write, and that is not an attempt: the
     * delivery stays due (no journal row moves), the caller stops routing for its pass and asks
     * for a drain, and the next pass after the drain has made room routes it. It used to throw,
     * and the caller recorded a failed attempt with backoff, so under the default policy a
     * backlog behind 32 pending intents was dead-lettered in seconds, before any drain ran. Room
     * is counted over the routed deliveries alone (`MAX_PENDING_CONNECTOR_DISPATCHES`): module
     * intents and `sweep-runs` reports no longer take a delivery's slot, nor it theirs.
     *
     * #3676: routed once per logical delivery. `pendingExecutorDeliveries` is a read, and more than
     * one pass can act on the same read — the inline drain after a commit, the router's kick, the
     * scope's alarm, `routeDueDeliveries`. Each used to insert an intent and bump the journal, so
     * one event became as many intents as passes reached it, with as many attempts on its journal
     * row, and a comparison by intent id could not see it. So the decision is made here, in the
     * transaction that writes: a delivery this scope's journal no longer holds due (routed,
     * dead-lettered, or waiting out a backoff) answers `'not-due'` and writes nothing. Due is the
     * read's own predicate — no row, or a next attempt that has come — so a dead letter a person
     * re-drives (`retryExecutorDelivery`) routes again, and a different `deliveryId` for the same
     * event routes its own. The due check comes before the room check: a delivery already routed
     * is not one waiting for room, and must not stop the caller's pass.
     *
     * `invocationId` is LAST, and defaulted, for the RPC-skew reason `recordExecutorAttempt`
     * states at length.
     */
    async routeExecutorEventToPlatform(
      eventId: string,
      deliveryId: string,
      kind: string,
      payload: string,
      requestedBy: string,
      /**
       * #1525: the call this routing ran in, or null. On the hosted path this is the
       * dominant executor journal — every vertical is CP-less, so a connector delivery
       * becomes an intent here rather than running in `recordExecutorAttempt`'s caller —
       * so leaving it null would make the column read "no call" for the common case.
       */
      invocationId: string | null = null,
    ): Promise<PlatformRequestId | null | ExecutorRouteNotDue> {
      const now = new Date().toISOString();
      const routed = this.revision.transactionSync(() => {
        if (!this.executorDeliveryDue(eventId, deliveryId, now)) return EXECUTOR_ROUTE_NOT_DUE;
        // K-42: the intent inherits the SOURCE EVENT's stamp rather than being written
        // unstamped. Nobody is impersonating at this moment — the drain runs long after
        // the session's invoke returned — but the intent exists BECAUSE of an event that
        // was raised under one, and the platform drain is where an operator asks who
        // caused an outbound effect. Read here rather than passed over the RPC: the DO
        // owns the outbox, so a coordinator cannot claim a stamp or drop one.
        const source = this.sql
          .exec('SELECT impersonation, tenant_id, scope_id FROM _substrat_outbox WHERE id = ?', eventId)
          .toArray()[0] as { impersonation: string | null; tenant_id: string; scope_id: string } | undefined;
        // B18: while the scope's intents are its broker's, a delivery never waits for room: the drain
        // reads the scope's pending intents in pages (#4183), so no read grows with them, and a
        // connector backlog takes no room from `ctx.requestPlatform`, which refuses at nothing either.
        const full = !this.intentCapsLifted() && this.pendingConnectorDispatches() >= MAX_PENDING_CONNECTOR_DISPATCHES;
        if (full) return null;
        const id = platformRequestId.parse(this.mintIntentId());
        this.sql.exec(
          `INSERT INTO _substrat_platform_requests
             (id, kind, payload, requested_by, impersonation, status, attempts, requested_at)
           VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`,
          id,
          kind,
          payload,
          requestedBy,
          source?.impersonation ?? null,
          instant.parse(now),
        );
        this.recordExecutorAttempt(eventId, deliveryId, null, null, invocationId);
        return { id, source };
      });
      if (routed === null || routed === EXECUTOR_ROUTE_NOT_DUE) return routed;
      const { id, source } = routed;
      // K-69: this intent is enqueued by the coordinator after the commit's own wake was armed, so
      // it arms one too, under the ids its source event carries. Both writes above committed in
      // one transaction, before this await.
      if (source) {
        await this.noteScopeWake(tenantIdOf.parse(source.tenant_id), scopeIdOf.parse(source.scope_id));
        await this.handOffCommitted(tenantIdOf.parse(source.tenant_id), scopeIdOf.parse(source.scope_id));
      }
      return id;
    }

    /**
     * #3676: whether this executor delivery is still due — `pendingExecutorDeliveries`'s journal
     * predicate for one row: never attempted, or retrying with its next attempt come. A routed or
     * delivered row, a dead letter, and a retry still backing off are not.
     */
    private executorDeliveryDue(eventId: string, deliveryId: string, now: string): boolean {
      return (
        this.sql
          .exec(
            `SELECT 1 FROM _substrat_deliveries
              WHERE event_id = ? AND consumer_module = ?
                AND (next_attempt_at IS NULL OR next_attempt_at > ?)`,
            eventId,
            deliveryId,
            now,
          )
          .toArray().length === 0
      );
    }

    /** #3365: the routed connector deliveries this scope holds pending — their own room. */
    private pendingConnectorDispatches(): number {
      return Number(
        (
          this.sql
            .exec(
              `SELECT COUNT(*) AS c FROM _substrat_platform_requests WHERE status = 'pending' AND requested_by = ?`,
              CONNECTOR_DISPATCH_REQUESTED_BY,
            )
            .toArray()[0] as { c: number }
        ).c,
      );
    }

    /**
     * #3365: re-drive one connector intent the drain settled `failed` — a give-up at the attempt
     * ceiling, or a refusal the cause of which has since been fixed (a connection connected, a
     * provider's 4xx answered). Back to `pending` with its attempts at zero, so the ceiling is a
     * fresh one; its last error stays until the next settle replaces it. Only a `connector:`
     * kind: re-running another kind's intent (a provision, an archive) is not a retry a person
     * can judge from a journal row. Answers whether a row moved.
     */
    retryPlatformRequest(id: string): boolean {
      return (
        this.sql.exec(
          `UPDATE _substrat_platform_requests
              SET status = 'pending', attempts = 0, settled_at = NULL
            WHERE id = ? AND status = 'failed' AND kind LIKE 'connector:%'`,
          id,
        ).rowsWritten > 0
      );
    }

    /**
     * #3365: re-drive one executor delivery that is dead-lettered — exhausted, or journaled before
     * a full intent journal stopped counting as an attempt. Due now with its attempts at zero, so
     * the next drain of this scope runs (or routes) it under a fresh policy. Only an executor's
     * row, and only a dead one: a pending delivery is already due, and a delivered one is not
     * repeated. A refusal (#1184) and an inert row (#2005) are dead letters too, and re-driving
     * one asks its handler again, which is what a person pressing it means. Answers whether a row moved.
     */
    retryExecutorDelivery(eventId: string, deliveryId: string): boolean {
      if (!deliveryId.startsWith('executor:')) return false;
      // K-69: a re-drive is a retry, found by `_substrat_deliveries_retry_due`; the next drain walks
      // every first attempt as well, as after any change to the journal a person makes.
      executorWalks.clear(doSpineSql(this.sql));
      return (
        this.sql.exec(
          `UPDATE _substrat_deliveries
              SET attempts = 0, next_attempt_at = ?
            WHERE event_id = ? AND consumer_module = ? AND error IS NOT NULL AND next_attempt_at IS NULL`,
          new Date().toISOString(),
          eventId,
          deliveryId,
        ).rowsWritten > 0
      );
    }

    /**
     * #1232: a CP-less pass's ONLY exit for its schedule outcomes — `admin.recordSweepRun`
     * is a control-plane write the null-CP proxy refuses. One batched intent per pass, in a
     * room of its own (`MAX_PENDING_SWEEP_RUNS`), and a full room DROPS the report (null)
     * instead of throwing: telemetry must never sink a pass. The room is apart from the
     * module intents' `MAX_PENDING_PLATFORM_REQUESTS` (`MODULE_INTENT_ROOM_SQL`), in both
     * directions: a report never takes a place a module intent needs, and a scope whose
     * module intents fill theirs still reports how its schedules ran.
     */
    async enqueueSweepRuns(payload: string, requestedBy: string): Promise<PlatformRequestId | null> {
      const reports = Number(
        (
          this.sql
            .exec(`SELECT COUNT(*) AS c FROM _substrat_platform_requests WHERE status = 'pending' AND kind = ?`, SWEEP_RUNS_KIND)
            .toArray()[0] as { c: number }
        ).c,
      );
      if (reports >= MAX_PENDING_SWEEP_RUNS) {
        return null;
      }
      const now = instant.parse(new Date().toISOString());
      const id = platformRequestId.parse(this.mintIntentId());
      this.sql.exec(
        `INSERT INTO _substrat_platform_requests
           (id, kind, payload, requested_by, impersonation, status, attempts, requested_at)
         VALUES (?, ?, ?, ?, NULL, 'pending', 0, ?)`,
        id,
        SWEEP_RUNS_KIND,
        payload,
        requestedBy,
        now,
      );
      // #4282: the reports that landed long ago go as new ones come, one bounded batch each time. The
      // scope that files them is the one that holds them. Never in the way of the report just filed.
      try {
        this.revision.transactionSync(() => pruneSweepReports(this.switchSql(), now));
      } catch (err) {
        console.error('substrat: pruning settled sweep reports failed; the next report tries again', err);
      }
      // K-74: no commit follows this write, so nothing else arms the scope's wake or hands the intent
      // off. A scope whose only traffic is its sweeper's report then never asked the control plane,
      // never learned its delivery mode, and its broker never saw an intent (#3704's gap, for this kind).
      await this.wakeForPlatformIntent('sweep-runs');
      return id;
    }

    /**
     * K-82's switch-off read: the events of `eventType` emitted here that `deliveryId` has not
     * delivered, oldest first, at most `limit`: no journal row yet, retrying, or terminal with an error.
     */
    executorOwed(deliveryId: string, eventType: string, limit: number): ExecutorOwed[] {
      const rows = this.sql
        .exec(
          `SELECT o.id, d.attempts, d.error, d.next_attempt_at FROM _substrat_outbox o
           LEFT JOIN _substrat_deliveries d ON d.event_id = o.id AND d.consumer_module = ?
           WHERE o.type = ? AND ${emittedHere('o.')}
             AND (d.event_id IS NULL OR d.error IS NOT NULL OR d.next_attempt_at IS NOT NULL)
           ORDER BY o.id LIMIT ?`,
          deliveryId,
          eventType,
          Math.max(1, Math.min(limit, EXECUTOR_OWED_LIMIT)),
        )
        .toArray() as unknown as { id: string; attempts: number | null; error: string | null; next_attempt_at: string | null }[];
      return rows.map((r) => ({ eventId: r.id, attempts: r.attempts ?? 0, error: r.error, nextAttemptAt: r.next_attempt_at }));
    }

    /** Executor deliveries that exhausted their attempts. */
    executorDeadLetters(): {
      eventId: string;
      executorId: string;
      eventType: string;
      attempts: number;
      error: string;
      lastAttemptAt: string;
    }[] {
      const rows = this.sql
        .exec(
          `SELECT d.event_id, d.consumer_module, d.attempts, d.error, d.delivered_at, o.type
           FROM _substrat_deliveries d
           JOIN _substrat_outbox o ON o.id = d.event_id
           WHERE d.consumer_module LIKE 'executor:%'
             AND d.error IS NOT NULL
             AND d.next_attempt_at IS NULL
           ORDER BY d.event_id`,
        )
        .toArray() as unknown as {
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

    // -- read-only introspection (kernel-design §5.4's admin-query RPC) --------
    // The console/dashboard "Data" view reaches THIS scope's own SQLite. Read-only
    // and table-shaped: no caller SQL, only a table name validated against the live
    // schema plus a bounded page, so nothing here can write the spine or inject.
    // Authorization + the (tenantId, scopeId) K-3 cross-check happen on the
    // coordinator BEFORE this RPC is reached (host.ts admin.listScopeTables).

    /** Every table in this scope's DB by name, without the runtime's own. */
    private tableNames(): string[] {
      return (this.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).toArray() as unknown as { name: string }[])
        .map((r) => r.name)
        .filter((name) => !isRuntimeTable(name));
    }

    /** Every table in this scope's DB, with row counts; spine/internal tables flagged. */
    introspectTables(): ScopeTable[] {
      const names = this.tableNames();
      const known = new Set(names);
      const count = (sql: string) => Number((this.sql.exec(sql).toArray()[0] as { c: number }).c);
      return names.map((name) => ({
        name,
        rowCount: count(`SELECT COUNT(*) AS c FROM "${rowCountTable(name, known)}"`),
        system: isSystemTable(name),
        // #2531: rows whose `revoked_at` is null, for any table with that column (`ScopeTable.liveRowCount`).
        // Scope health reads it for `_substrat_roles`, where a dropped role is kept revoked.
        ...(doBuiltColumnsOf(this.sql, name)?.includes('revoked_at')
          ? { liveRowCount: count(`SELECT COUNT(*) AS c FROM "${name}" WHERE revoked_at IS NULL`) }
          : {}),
      }));
    }

    /** A bounded page of one table. Unknown table names throw — never queried blind. Kept for a
     *  coordinator from before #113; the current one calls `introspectTableReply`. */
    introspectTable(table: string, limit: number, offset: number): Promise<ScopeTablePage> {
      return thrownForRpc(async () => this.tablePage(table, limit, offset));
    }

    /** `introspectTable`, its refusal answered as DATA so its code survives the hop (#113). */
    introspectTableReply(table: string, limit: number, offset: number): Promise<DoReply<ScopeTablePage>> {
      return replyOf(() => this.tablePage(table, limit, offset));
    }

    private tablePage(table: string, limit: number, offset: number): ScopeTablePage {
      const known = new Set(this.tableNames());
      if (!known.has(table)) throw substratError('not_found', `unknown table '${table}'`);
      // The ceiling clamps; a bound SQLite would misread (NaN, non-finite, fractional,
      // negative) is refused instead of reaching LIMIT / OFFSET (#1632).
      const l = Math.min(assertRowLimit('limit', limit), SCOPE_TABLE_PAGE_MAX);
      const o = assertRowOffset('offset', offset);
      const cursor = this.sql.exec(`SELECT * FROM "${table}" LIMIT ? OFFSET ?`, l, o);
      const columns = cursor.columnNames;
      const rows = Array.from(cursor.raw(), (row) => (row as unknown[]).map(cellToJson));
      const rowCount = Number(
        (this.sql.exec(`SELECT COUNT(*) AS c FROM "${table}"`).toArray()[0] as { c: number }).c,
      );
      return { table, columns, rows, rowCount, limit: l, offset: o };
    }

    /**
     * One read-only SQL statement against this scope's DB — the console (#219). User
     * SQL reaches `exec` here, so read-only-ness is enforced in two layers: the
     * kernel's shared textual gate (single statement, read verbs only — the same
     * rejections as the pure adapter), and, because DO `exec` has no read-only flag
     * (no sqlite3_stmt_readonly analogue), a transaction that ALWAYS rolls back — a
     * statement the gate misclassified still cannot persist a write. Rows are capped
     * at SCOPE_QUERY_ROW_MAX with `truncated` set, never an error.
     * Kept for a coordinator from before #113; the current one calls `introspectQueryReply`.
     */
    introspectQuery(sql: string): Promise<ScopeQueryResult> {
      return thrownForRpc(() => this.readOnlyQuery(sql));
    }

    /** `introspectQuery`, its refusal answered as DATA so its code survives the hop (#113). */
    introspectQueryReply(sql: string, params?: ScopeQueryParams): Promise<DoReply<ScopeQueryResult>> {
      return replyOf(() => this.readOnlyQuery(sql, params));
    }

    private async readOnlyQuery(sql: string, params?: ScopeQueryParams): Promise<ScopeQueryResult> {
      const stmt = assertReadOnlyQuery(sql);
      assertNoRuntimeStorage(stmt);
      // #4737: bound values, parsed on this side of the hop too; still inside the rolled-back transaction.
      const bound = scopeQueryParams.parse(params ?? []);
      let result: ScopeQueryResult | undefined;
      const rollback = new Error('read-only console rollback');
      try {
        await this.revision.transaction(async () => {
          const cursor = this.sql.exec(stmt, ...bound);
          const columns = cursor.columnNames;
          const rows: unknown[][] = [];
          let truncated = false;
          for (const row of cursor.raw()) {
            if (rows.length >= SCOPE_QUERY_ROW_MAX) {
              truncated = true;
              break;
            }
            rows.push((row as unknown[]).map(cellToJson));
          }
          result = { columns, rows, truncated };
          // Thrown on success too: the transaction must never commit.
          throw rollback;
        });
      } catch (e) {
        if (e !== rollback) throw e;
      }
      return result!;
    }

    // -- the denial log (K-35, #867) ------------------------------------------
    // The refusals recorded in THIS scope's own database, read back. Authorization and
    // the (tenantId, scopeId) K-3 cross-check happen on the coordinator before these
    // RPCs are reached, exactly as for the introspection reads above.

    /** A bounded page of raw denial rows, newest first. */
    listDenials(filter?: DenialFilter): PermissionDenial[] {
      const q = denialListQuery(filter);
      return (
        this.sql.exec(q.sql, ...q.params).toArray() as unknown as DenialRow[]
      ).map(mapDenialRow);
    }

    /**
     * #1745: the refusal log — every lifecycle move refused and failed with, recorded after
     * the rollback. Authorization and the K-3 cross-check happen on the coordinator first.
     */
    listRefusals(filter?: RefusalFilter): RefusalRecord[] {
      const q = refusalListQuery(filter);
      return (
        this.sql.exec(q.sql, ...q.params).toArray() as unknown as RefusalDbRow[]
      ).map(mapRefusalRow);
    }

    /**
     * The same log bucketed per (actor, permission) — or per operation when the filter
     * says `groupBy: 'operation'` (#1456) — with the window's own facts.
     */
    summarizeDenials(filter?: DenialFilter): DenialSummary {
      const b = denialSummaryQuery(filter);
      const grouped = mapDenialSummaryBuckets(b.groupBy, this.sql.exec(b.sql, ...b.params).toArray());
      const t = denialTotalsQuery(filter);
      const totals = this.sql.exec(t.sql, ...t.params).toArray()[0] as unknown as {
        total: number;
        actors: number;
      };
      // Unfiltered on purpose — these describe the log, not the query (denial-query.ts).
      const w = this.sql.exec(DENIAL_WINDOW_QUERY).toArray()[0] as unknown as DenialWindowRow;
      return {
        ...grouped,
        total: Number(totals.total),
        actors: Number(totals.actors),
        windowOldestAt: w.oldest_at ?? null,
        windowNewestAt: w.newest_at ?? null,
        drained: Number(w.drained ?? 0),
      };
    }

    /**
     * A COMPLETE dump of this scope's DB (preview-and-snapshots.md §3) — every table
     * (incl. the `_substrat_*` spine), its DDL, and every row. No `.backup()` on DO
     * SQLite, so this is the logical row-dump; safe because the DO is single-threaded
     * (a consistent snapshot, no concurrent writer). The coordinator wraps these tables
     * with the scope's identity after the K-3 check (host.ts admin.exportScope).
     */
    exportDump(): ScopeDumpTable[] {
      const objects = this.dumpObjects();
      return this.dumpTableDefs().map(({ name, sql }) => {
        // Raw positional rows, cells as-is (blobs kept as bytes, not nulled like a UI
        // read) so the dump reloads faithfully. The name is from the live schema.
        const { where, bindings } = dumpRowFilter(name);
        const { columns } = this.tableShape(name, sql);
        const cursor = this.sql.exec(`SELECT ${quotedColumnList(columns)} FROM "${name}" WHERE ${where}`, ...bindings);
        const rows = Array.from(cursor.raw(), (row) => row as unknown[]);
        return { name, ddl: sql, columns, rows, ...objects(name) };
      });
    }

    /** #2820: each module table's own indexes and triggers, as a dump carries them beside the table. */
    private dumpObjects(): (table: string) => { objects?: ScopeDumpObject[] } {
      return dumpObjectsOf(this.sql.exec(DUMP_OBJECTS_QUERY).toArray() as unknown as DumpObjectRow[]);
    }

    /**
     * The tables a dump carries, by name. The derived search index (#827) is excluded: its shadow
     * tables cannot be replayed — this host answers "object name reserved for internal use" — and
     * it is recomputable, so `importDump` rebuilds it from the loaded rows. A dump carries the rows,
     * never the index over them. A staged load's own tables (#2450) are this store's, not its data,
     * and so are a capture's (#2450) and the wire nonce store (RFC wire-signing §4): a load builds it empty.
     */
    private dumpTableDefs(): { name: string; sql: string }[] {
      return (
        this.sql
          .exec(
            `SELECT name, sql FROM sqlite_master
              WHERE type = 'table' AND name NOT GLOB 'sqlite_*'
                AND name NOT GLOB '${STAGE_GLOB}' AND name NOT GLOB '${CAPTURE_GLOB}' AND sql IS NOT NULL
              ORDER BY name`,
          )
          .toArray() as unknown as { name: string; sql: string }[]
      ).filter(({ name }) => !isRuntimeTable(name) && !isSearchIndexTable(name) && !isWireNonceTable(name));
    }

    /**
     * One page of `exportDumpStamped` (#2450): the tables in the same order, each table's rows in
     * rowid order, until about `maxBytes` of cells are read (a single larger row rides alone). Every
     * table is in some page, empty or not. Each page is read in one turn, so it is consistent on its
     * own; the pages are one consistent read only while `revision` stays the same, which the reader
     * compares. With `stamp`, the first page (`cursor` null) mints the load stamp, as
     * `exportDumpStamped` does; without it the export writes nothing, as `exportDump`.
     *
     * With `capture` (a copy's id), the pages need no quiet moment: the first page opens a capture
     * in the same turn it reads (`openCapture`), so every row written after it is logged for
     * `exportDumpChanges`, and every page names each row by its rowid (`rowids`), so a change can
     * replace or delete it at the destination. A later page of a capture that is gone is refused.
     */
    exportDumpPage(
      cursor: string | null,
      opts: { stamp?: boolean; maxBytes?: number; capture?: string; sample?: ScopeDumpSample; refuseSealed?: boolean } = {},
    ): Promise<DoReply<ScopeDumpPage>> {
      // Answered as data, so a refusal's code survives the hop (#113).
      return replyOf(() => this.dumpPage(cursor, opts));
    }

    private dumpPage(
      cursor: string | null,
      { stamp = false, maxBytes = SCOPE_DUMP_PAGE_MAX_BYTES, capture, sample, refuseSealed = false }: { stamp?: boolean; maxBytes?: number; capture?: string; sample?: ScopeDumpSample; refuseSealed?: boolean },
    ): ScopeDumpPage {
      if (capture !== undefined && refuseSealed) this.refuseSealedCapture(capture);
      let loadStamp = this.loadStamp();
      if (stamp && cursor === null && !loadStamp && !this.carriedAwayCopy) {
        loadStamp = ulid();
        this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, LOAD_STAMP_KEY, loadStamp);
      }
      const defs = this.dumpTableDefs();
      const objects = this.dumpObjects();
      if (capture !== undefined) {
        if (cursor === null) this.openCapture(capture, defs);
        else this.heldCapture(capture, defs);
      }
      const at = cursor === null ? null : decodeDumpCursor(cursor);
      // #3232: a sampled copy reads every page, and every change batch, under the plan its first page made.
      const sampling = sample ? this.samplingOf(defs, sample) : null;
      const tables: ScopeDumpPageTable[] = [];
      let bytes = 0;
      let next: string | null = null;
      for (const { name, sql } of defs) {
        // Tables are read in name order: those before the cursor's are done. A cursor naming a
        // table that is gone resumes at the next name.
        if (at && name < at.table) continue;
        const after = at && name === at.table ? at.after : null;
        const { where, bindings } = sampledRowFilter(name, sampling?.filters);
        const { columns, byRowid } = this.tableShape(name, sql);
        const select = quotedColumnList(columns);
        // In batches, each read to its end: a cursor left part-read keeps its table locked, and
        // the next statement that drops or alters it fails with SQLITE_LOCKED.
        const batch = (from: number | null): unknown[][] =>
          Array.from(
            !byRowid
              ? this.sql.exec(`SELECT ${select} FROM "${name}" WHERE ${where} LIMIT ? OFFSET ?`, ...bindings, DUMP_READ_BATCH, from ?? 0).raw()
              : from === null
                ? this.sql.exec(`SELECT rowid, ${select} FROM "${name}" WHERE ${where} ORDER BY rowid LIMIT ?`, ...bindings, DUMP_READ_BATCH).raw()
                : this.sql
                    .exec(`SELECT rowid, ${select} FROM "${name}" WHERE (${where}) AND rowid > ? ORDER BY rowid LIMIT ?`, ...bindings, from, DUMP_READ_BATCH)
                    .raw(),
            (raw) => raw as unknown[],
          );
        const rows: unknown[][] = [];
        const rowids: number[] = [];
        let last: number | null = after;
        let full = false;
        for (;;) {
          const read = batch(last);
          for (const cells of read) {
            rows.push(byRowid ? cells.slice(1) : cells);
            if (byRowid) rowids.push(Number(cells[0]));
            last = byRowid ? Number(cells[0]) : (last ?? 0) + 1;
            bytes += rowBytes(rows[rows.length - 1]!);
            if (bytes >= maxBytes) {
              full = true;
              break;
            }
          }
          if (full || read.length < DUMP_READ_BATCH) break;
        }
        tables.push({ name, ddl: sql, columns, rows, ...objects(name), ...(capture !== undefined && byRowid ? { rowids } : {}) });
        if (full) {
          next = encodeDumpCursor({ table: name, after: last ?? 0 });
          break;
        }
      }
      return {
        tables, next, loadStamp, revision: this.metaValue(WRITE_REVISION_KEY),
        ...(capture !== undefined ? { captured: true as const } : {}),
        ...(sampling ? { sample: sampling.plan } : {}),
      };
    }

    /**
     * #3232: the sample a copy reads under. Asked for by size alone (its first page), it is planned
     * here, reading each table's floor; asked for with its floors (every later page and change
     * batch), it is read as planned, so the whole copy reads one sample however the scope moved.
     */
    private samplingOf(
      defs: readonly { name: string; sql: string }[],
      sample: ScopeDumpSample,
    ): { plan: Required<ScopeDumpSample>; filters: Map<string, string> } {
      const reader = { all: (sql: string, ...params: unknown[]) => this.sql.exec(sql, ...params).toArray() as Record<string, unknown>[] };
      const graph = sampleGraph(reader, defs.map(({ name, sql }) => ({ name, byRowid: this.tableShape(name, sql).byRowid })));
      const plan = sample.floors ? { rows: sample.rows, floors: sample.floors } : planDumpSample(reader, graph, sample.rows);
      return { plan, filters: sampleFilters(graph, plan) };
    }

    /**
     * How many rows a copy of this scope would move (#3232), whole or under a sample of `rows`, read
     * before the copy starts so a fork too costly to copy is refused before it writes anything.
     * Reads only, in one turn; a large table read under a sample's filter is counted on a probe.
     */
    estimateDump(opts: { sample?: { rows: number } } = {}): Promise<DoReply<ScopeCopyEstimate>> {
      return replyOf(() => {
        const defs = this.dumpTableDefs();
        const reader = { all: (sql: string, ...params: unknown[]) => this.sql.exec(sql, ...params).toArray() as Record<string, unknown>[] };
        const tables = defs.map(({ name, sql }) => ({ name, byRowid: this.tableShape(name, sql).byRowid }));
        const sampling = opts.sample ? this.samplingOf(defs, { rows: opts.sample.rows }) : null;
        const counted = countDumpRows(reader, tables, {
          base: (name) => dumpRowFilter(name),
          ...(sampling ? { filters: sampling.filters, sample: sampling.plan } : {}),
        });
        return { ...counted, ...(sampling ? { sample: sampling.plan } : {}) };
      });
    }

    /** A dumped table's columns, and whether its rows are read, and named, by rowid. */
    private tableShape(name: string, sql: string): { columns: string[]; allColumns: string[]; byRowid: boolean } {
      // Read to its end (it holds no row), as every cursor here is: see `dumpPage`'s batches.
      const probe = this.sql.exec(`SELECT * FROM ${quoteIdent(name)} WHERE 0`);
      probe.toArray();
      const allColumns = probe.columnNames;
      // A dump carries what the table stores: a generated column is computed again by the table's own DDL.
      const generated = (this.sql.exec(GENERATED_COLUMNS_SQL, name).toArray() as { name: string }[]).map((r) => r.name);
      const columns = generated.length === 0 ? allColumns : withoutGeneratedColumns(allColumns, generated).columns;
      // A table without a rowid, or with a column that takes the name, is read by offset.
      return { columns, allColumns, byRowid: !/\bWITHOUT\s+ROWID\b/i.test(sql) && !allColumns.some((c) => ROWID_NAMES.has(c.toLowerCase())) };
    }

    /**
     * #2450: when the oldest open capture goes idle (epoch ms); null when none is open; undefined
     * when not read since the object woke or since the last expiry, so the next write reads it.
     */
    private captureIdleAt: number | null | undefined = undefined;

    /**
     * Open (or, for page 0 asked again, renew) the capture `copyId` (#2450): its row, the log, and
     * the triggers that fill it on every dumped table. Through the untracked path: a capture is this
     * store's bookkeeping about a copy, not its data, so it moves no write revision, and no dump
     * carries it. Every trigger logs for every open capture, so one set serves overlapping copies.
     *
     * One set serving several captures means a capture opening must not vouch for one already open.
     * So, before its triggers are made:
     * - every other open capture is held to what `heldCapture` holds it to (the schema its pages read,
     *   and every trigger it opened with still there) and ended here if it fails, because the triggers
     *   about to be made again would hide a table rebuilt under it;
     * - the triggers in place must be exactly the ones this schema needs, text for text. If any
     *   differ, are missing or are left over (an index added under an open capture, a drop that did
     *   not run), every other open capture ends, as the triggers it relied on were not these, and the
     *   whole set is dropped and made again.
     */
    private openCapture(copyId: string, defs: { name: string; sql: string }[]): void {
      // Every trigger is worked out before anything is written, so a table a capture cannot follow
      // refuses it with nothing left behind.
      const triggers = defs.flatMap(({ name, sql }) => {
        const { allColumns, byRowid } = this.tableShape(name, sql);
        return captureTriggers(name, byRowid, allColumns, byRowid ? this.uniqueKeysOf(name, allColumns) : []);
      });
      const schema = this.captureSchema(defs);
      this.revision.untracked(() => {
        for (const ddl of CAPTURE_TABLES_DDL) this.sql.exec(ddl);
        const inPlace = new Map(
          (this.sql.exec(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name GLOB '${CAPTURE_GLOB}'`).toArray() as {
            name: string;
            sql: string;
          }[]).map((t) => [t.name, t.sql]),
        );
        const others = this.sql.exec(`SELECT copy_id, schema, triggers FROM _substrat_capture WHERE copy_id <> ?`, copyId).toArray() as {
          copy_id: string;
          schema: string;
          triggers: number;
        }[];
        for (const other of others) {
          if (other.schema !== schema || Number(other.triggers) !== inPlace.size) this.forgetCapture(other.copy_id);
        }
        const current = inPlace.size === triggers.length && triggers.every((t) => inPlace.get(t.name) === t.sql);
        if (!current) {
          this.sql.exec(`DELETE FROM _substrat_capture_changes WHERE copy_id NOT IN (?, ?)`, copyId, cutLogOf(copyId));
          this.sql.exec(`DELETE FROM _substrat_capture WHERE copy_id <> ?`, copyId);
          for (const name of inPlace.keys()) this.sql.exec(`DROP TRIGGER IF EXISTS ${quoteIdent(name)}`);
          for (const t of triggers) this.sql.exec(t.sql);
        }
        // Page 0 asked again starts the pages over: what was logged since its first read is still
        // to be sent, and is sent again at worst.
        this.sql.exec(
          `INSERT INTO _substrat_capture (copy_id, touched_at, schema, triggers) VALUES (?, ?, ?, ?)
             ON CONFLICT (copy_id) DO UPDATE SET touched_at = excluded.touched_at, schema = excluded.schema, triggers = excluded.triggers`,
          copyId, Date.now(), schema, triggers.length,
        );
        this.dropOrphanedCuts();
      });
      this.readCaptureClock();
    }

    /**
     * Forget the capture `copyId` and its log (#2450), leaving the tables and triggers. Untracked, in the
     * caller's run, which may hold a cursor open: what a cut kept is left to `dropOrphanedCuts`.
     */
    private forgetCapture(copyId: string): void {
      this.sql.exec(`DELETE FROM _substrat_capture_changes WHERE copy_id IN (?, ?)`, copyId, cutLogOf(copyId));
      this.sql.exec(`DELETE FROM _substrat_capture WHERE copy_id = ?`, copyId);
    }

    /**
     * The unique keys of dumped rowid table `name` (#2450), for the triggers that log a row a
     * `REPLACE` deletes. An index on an expression is keyed by the expression's own text, read off the
     * index's statement. One that text cannot be read from, or whose match SQLite does not accept,
     * refuses the capture, and the copy is taken at a quiet moment instead: a trigger holding it would
     * fail the app's own writes.
     */
    private uniqueKeysOf(name: string, columns: readonly string[], opts: { exact?: true } = {}): UniqueKey[] {
      const indexes = this.sql
        .exec(
          `SELECT l.name, m.sql FROM pragma_index_list(?) l LEFT JOIN sqlite_master m ON m.type = 'index' AND m.name = l.name
            WHERE l."unique" = 1`,
          name,
        )
        .toArray() as { name: string; sql: string | null }[];
      return indexes.map(({ name: index, sql }) => {
        const cells = this.sql
          .exec(`SELECT cid, name, coll FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno`, index)
          .toArray() as { cid: number; name: string | null; coll: string }[];
        // A key or primary key declared in the table has no statement, and only columns.
        const parts = sql === null ? null : uniqueIndexParts(sql);
        const refused = () => substratError('precondition_failed', `${CAPTURE_EXPRESSION_INDEX}: ${name} (${index})`);
        const key: UniqueKey = {
          terms: cells.map((c, i) => {
            if (Number(c.cid) >= 0 && c.name !== null) return { column: c.name, collation: c.coll };
            if (parts?.terms.length !== cells.length) throw refused();
            return { expression: parts.terms[i]!, collation: c.coll };
          }),
          where: parts?.where ?? null,
        };
        if (sql === null) return key;
        try {
          const plan = this.revision.untracked(() =>
            this.sql
              .exec(`EXPLAIN QUERY PLAN ${heldRowsOn(quoteIdent(name), columns, key, () => 'NULL', opts.exact ? { incomingInIndex: true } : {})}`)
              .toArray() as { detail: string }[],
          );
          const seeks = plan.some((step) => step.detail.startsWith('SEARCH') && step.detail.includes(` INDEX ${index} (`));
          if (key.where !== null && !seeks && key.terms.some((t) => 'expression' in t)) return { ...key, guarded: true };
        } catch {
          // The WHERE only narrows the match, so a key of plain columns is still followed without it, by a trigger
          // that only logs. A caller that deletes what matches (`exact`) would delete rows the key leaves alone.
          if (opts.exact) {
            throw substratError('precondition_failed', `the unique index ${index} of ${name} cannot be matched exactly; nothing was applied`);
          }
          if (key.terms.every((t) => 'column' in t)) return { ...key, where: null };
          throw refused();
        }
        return key;
      });
    }

    /**
     * What a capture's pages read the schema as (#2450): the dumped tables, their explicit indexes and
     * (#2820) their triggers, which the pages carry as the tables' own objects. The capture's own
     * triggers are not part of it: they come and go with captures.
     */
    private captureSchema(defs: { name: string; sql: string }[]): string {
      const names = new Set(defs.map((d) => d.name));
      const objects = (
        this.sql
          .exec(
            `SELECT type, tbl_name, name, sql FROM sqlite_master
              WHERE (type = 'index' OR (type = 'trigger' AND name NOT GLOB '${CAPTURE_GLOB}')) AND sql IS NOT NULL ORDER BY name`,
          )
          .toArray() as { type: string; tbl_name: string; name: string; sql: string }[]
      ).filter((o) => names.has(o.tbl_name));
      const of = (type: string) => objects.filter((o) => o.type === type).map((o) => [o.name, o.sql]);
      // Named only when there are some, so a capture opened before triggers were part of it still reads alike.
      const triggers = of('trigger');
      return JSON.stringify({ tables: defs, indexes: of('index'), ...(triggers.length ? { triggers } : {}) });
    }

    /**
     * The capture `copyId`, renewed, as its pages read the schema (#2450). Refused when it is gone.
     * Ended and refused when a table or an index was added, dropped or altered since its first
     * page (no trigger logs a table it did not see, and a table altered under it no longer reads as
     * its pages did), or when a capture trigger is missing: a table dropped and made again with the
     * same schema took its triggers with it, and nothing logged its writes since.
     */
    private heldCapture(copyId: string, defs: { name: string; sql: string }[]): void {
      const row = this.revision.untracked(() =>
        this.hasTable('_substrat_capture')
          ? (this.sql.exec(`SELECT schema, triggers FROM _substrat_capture WHERE copy_id = ?`, copyId).toArray()[0] as
              | { schema: string; triggers: number }
              | undefined)
          : undefined,
      );
      if (!row) throw substratError('precondition_failed', CAPTURE_GONE);
      const triggers = Number(
        (this.sql.exec(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name GLOB '${CAPTURE_GLOB}'`).toArray()[0] as { n: number }).n,
      );
      if (row.schema !== this.captureSchema(defs) || triggers !== Number(row.triggers)) {
        this.endCapture(copyId);
        throw substratError('precondition_failed', CAPTURE_SCHEMA_MOVED);
      }
      this.revision.untracked(() => this.sql.exec(`UPDATE _substrat_capture SET touched_at = ? WHERE copy_id = ?`, Date.now(), copyId));
      this.readCaptureClock();
    }

    /**
     * One batch of what was written since the capture `copyId` opened (#2450), read in one turn.
     *
     * Batch `seq` acknowledges every batch before it: their rows leave the log. A batch asked for
     * again under the same `seq` (its answer was lost) is served afresh, from the rows as they are
     * now. A row written after a batch served it is logged again, so a later batch serves it again.
     * Each row is read as it is now: present, it is put in place by its rowid; gone, it is deleted.
     * A table read by offset is logged as a whole and sent whole.
     *
     * The batch that leaves nothing in the log is `final`: read in the same turn as the log ran
     * empty, so nothing was written between it and the moment its `revision` names, and the capture
     * ends with it (its triggers too, when it was the last).
     *
     * A copy still behind at batch `CAPTURE_CUT_BATCH` is cut there (`cutCapture`): that batch and the
     * ones after it serve the rows as the cut kept them, and `revision` names the cut. So a copy ends
     * whatever the app writes meanwhile.
     */
    exportDumpChanges(
      copyId: string,
      seq: number,
      opts: { maxBytes?: number; sample?: ScopeDumpSample; refuseSealed?: boolean } = {},
    ): Promise<DoReply<ScopeDumpChanges>> {
      return replyOf(() => {
        if (opts.refuseSealed) this.refuseSealedCapture(copyId);
        return this.captureChanges(copyId, seq, opts.maxBytes ?? SCOPE_DUMP_PAGE_MAX_BYTES, opts.sample);
      });
    }

    /**
     * A capture asked with `refuseSealed` (a scope class move, scope-facets.md §6) is refused on a
     * sealed copy, at its first page and at every later page and change batch, and ends there: the
     * copy serves nothing, so its tombstone is never served to be staged. Checked before the capture
     * is looked up, since a wipe may have taken it. A carry or a fork asks without it, and reads the
     * tombstone out of the pages to answer that the scope was already carried (#1722).
     */
    private refuseSealedCapture(copyId: string): void {
      if (!this.carriedAwayCopy) return;
      this.endCapture(copyId);
      throw substratError('precondition_failed', SEALED_SOURCE_CAPTURE_REFUSAL);
    }

    private captureChanges(copyId: string, seq: number, maxBytes: number, sample?: ScopeDumpSample): ScopeDumpChanges {
      if (!Number.isSafeInteger(seq) || seq < 0) throw substratError('validation_failed', 'a change batch is numbered from 0');
      const defs = this.dumpTableDefs();
      this.heldCapture(copyId, defs);
      // #3232: a row the sample does not keep reads as gone, so a row that left it is deleted there.
      if (sample && !sample.floors) throw substratError('validation_failed', 'a sampled copy catches up under the floors its first page answered');
      const filters = sample ? this.samplingOf(defs, sample).filters : undefined;
      const sqlOf = new Map(defs.map((d) => [d.name, d.sql]));
      return this.revision.untracked(() => {
        let cut = this.cutOf(copyId);
        const log = () => (cut ? cutLogOf(copyId) : copyId);
        this.sql.exec(`DELETE FROM _substrat_capture_changes WHERE copy_id = ? AND batch < ?`, log(), seq);
        this.sql.exec(`UPDATE _substrat_capture_changes SET batch = NULL WHERE copy_id = ? AND batch >= ?`, log(), seq);
        if (!cut && seq >= CAPTURE_CUT_BATCH) {
          this.revision.transactionSync(() => this.cutCapture(copyId, defs, filters));
          cut = this.cutOf(copyId);
        }
        /** Where a table's logged rows are read: the table, or what the cut kept of it (already filtered). */
        const readFrom = (name: string): { from: string; where: string; bindings: unknown[] } =>
          cut
            ? { from: quoteIdent(cutRowsTable(copyId, defs.findIndex((d) => d.name === name))), where: '1', bindings: [] }
            : { from: quoteIdent(name), ...sampledRowFilter(name, filters) };
        const logged = this.sql
          .exec(`SELECT tbl, rid FROM _substrat_capture_changes WHERE copy_id = ? ORDER BY tbl, rid LIMIT ?`, log(), CAPTURE_BATCH_ROWS)
          .toArray() as unknown as { tbl: string; rid: number }[];
        const byTable = new Map<string, number[]>();
        for (const { tbl, rid } of logged) {
          const rids = byTable.get(tbl) ?? [];
          rids.push(Number(rid));
          byTable.set(tbl, rids);
        }
        const tables: ScopeDumpChange[] = [];
        let bytes = 0;
        for (const [name, rids] of byTable) {
          if (bytes >= maxBytes) break;
          const ddl = sqlOf.get(name)!;
          const { columns, byRowid } = this.tableShape(name, ddl);
          const { from, where, bindings } = readFrom(name);
          // A cut's rows were set aside as the stored columns alone (`cutCapture`), under the names c0, c1, …
          const selected = cut ? '*' : quotedColumnList(columns);
          const served: number[] = [];
          if (!byRowid) {
            const rows = Array.from(this.sql.exec(`SELECT ${selected} FROM ${from} WHERE ${where}`, ...bindings).raw(), (r) => r as unknown[]);
            for (const row of rows) bytes += rowBytes(row);
            tables.push({ name, ddl, columns, rows, deleted: [] });
            served.push(...rids);
          } else {
            const change: ScopeDumpChange & { rowids: number[] } = { name, ddl, columns, rows: [], rowids: [], deleted: [] };
            for (let i = 0; i < rids.length && bytes < maxBytes; i += CAPTURE_IN_CHUNK) {
              const chunk = rids.slice(i, i + CAPTURE_IN_CHUNK);
              const found = new Map<number, unknown[]>();
              for (const cells of this.sql
                .exec(
                  `SELECT rowid, ${selected} FROM ${from} WHERE (${where}) AND rowid IN (${chunk.map(() => '?').join(', ')})`,
                  ...bindings, ...chunk,
                )
                .raw()) {
                found.set(Number((cells as unknown[])[0]), (cells as unknown[]).slice(1));
              }
              for (const rid of chunk) {
                if (bytes >= maxBytes) break;
                const row = found.get(rid);
                if (row) {
                  change.rows.push(row);
                  change.rowids.push(rid);
                  bytes += rowBytes(row);
                } else {
                  change.deleted.push(rid);
                  bytes += 24;
                }
                served.push(rid);
              }
            }
            tables.push(change);
          }
          for (let i = 0; i < served.length; i += CAPTURE_IN_CHUNK) {
            const chunk = served.slice(i, i + CAPTURE_IN_CHUNK);
            this.sql.exec(
              `UPDATE _substrat_capture_changes SET batch = ? WHERE copy_id = ? AND tbl = ? AND rid IN (${chunk.map(() => '?').join(', ')})`,
              seq, log(), name, ...chunk,
            );
          }
        }
        const left = this.sql.exec(`SELECT 1 FROM _substrat_capture_changes WHERE copy_id = ? AND batch IS NULL LIMIT 1`, log()).toArray();
        const final = left.length === 0;
        if (final) this.endCapture(copyId);
        return { tables, final, revision: cut ? cut.revision : this.metaValue(WRITE_REVISION_KEY) };
      });
    }

    /**
     * End the capture `copyId` (#2450), if it is open: a copy that finished, failed or was cancelled
     * calls it. The last capture to end takes the log and every trigger with it.
     */
    endDumpCapture(copyId: string): { ended: boolean } {
      return { ended: this.endCapture(copyId) };
    }

    private endCapture(copyId: string): boolean {
      const ended = this.revision.untracked(() => {
        if (!this.hasTable('_substrat_capture')) return false;
        this.sql.exec(`DELETE FROM _substrat_capture_changes WHERE copy_id IN (?, ?)`, copyId, cutLogOf(copyId));
        this.dropCut(copyId);
        const gone = this.sql.exec(`DELETE FROM _substrat_capture WHERE copy_id = ? RETURNING copy_id`, copyId).toArray().length > 0;
        this.dropCaptureIfIdle();
        return gone;
      });
      this.readCaptureClock();
      return ended;
    }

    /**
     * With no capture left open, drop the log, the capture table and every capture trigger. With one
     * open, drop only the rows a cut kept for a capture that has ended (`forgetCapture`).
     */
    private dropCaptureIfIdle(): void {
      this.dropOrphanedCuts();
      if (this.sql.exec(`SELECT 1 FROM _substrat_capture LIMIT 1`).toArray().length > 0) return;
      const triggers = this.sql
        .exec(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB '${CAPTURE_GLOB}'`)
        .toArray() as unknown as { name: string }[];
      for (const { name } of triggers) this.sql.exec(`DROP TRIGGER IF EXISTS ${quoteIdent(name)}`);
      this.dropCut();
      this.sql.exec(`DROP TABLE IF EXISTS _substrat_capture_changes`);
      this.sql.exec(`DROP TABLE IF EXISTS _substrat_capture`);
    }

    /** Drop what a cut kept for every copy whose capture is gone. Untracked, in the caller's run. */
    private dropOrphanedCuts(): void {
      if (!this.hasTable('_substrat_capture_cut')) return;
      const orphans = this.sql
        .exec(`SELECT copy_id FROM _substrat_capture_cut WHERE copy_id NOT IN (SELECT copy_id FROM _substrat_capture)`)
        .toArray() as { copy_id: string }[];
      for (const { copy_id } of orphans) this.dropCut(copy_id);
    }

    /** Drop the rows a cut kept, `copyId`'s or (with none) every copy's. Untracked, in the caller's run. */
    private dropCut(copyId?: string): void {
      if (!this.hasTable('_substrat_capture_cut')) return;
      const kept = this.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB '_substrat_capture_cut_*'`).toArray() as {
        name: string;
      }[];
      for (const { name } of kept) {
        if (copyId === undefined || name.startsWith(cutRowsTable(copyId, ''))) this.sql.exec(`DROP TABLE IF EXISTS ${quoteIdent(name)}`);
      }
      if (copyId === undefined) this.sql.exec(`DROP TABLE IF EXISTS _substrat_capture_cut`);
      else this.sql.exec(`DELETE FROM _substrat_capture_cut WHERE copy_id = ?`, copyId);
    }

    /**
     * Cut the copy `copyId` here (#2450): keep every row still logged for it as it is now, in one turn,
     * so the copy is true at this moment whatever is written after it. The rows are copied inside the
     * store, never into memory; the batches that follow serve them from there while the app goes on.
     * A row that is gone is logged with nothing kept, and so is served as deleted.
     */
    private cutCapture(copyId: string, defs: readonly { name: string; sql: string }[], filters: ReadonlyMap<string, string> | undefined): void {
      this.sql.exec(`CREATE TABLE IF NOT EXISTS _substrat_capture_cut (copy_id TEXT PRIMARY KEY, revision TEXT)`);
      const logged = new Set(
        (this.sql.exec(`SELECT DISTINCT tbl FROM _substrat_capture_changes WHERE copy_id = ?`, copyId).toArray() as { tbl: string }[]).map((r) => r.tbl),
      );
      for (const [n, { name, sql }] of defs.entries()) {
        if (!logged.has(name)) continue;
        const { columns, byRowid } = this.tableShape(name, sql);
        const { where, bindings } = sampledRowFilter(name, filters);
        const cells = columns.map((_, i) => `c${i}`).join(', ');
        const kept = quoteIdent(cutRowsTable(copyId, n));
        // Untyped columns, as a stage's: no affinity, so a cell is kept exactly as it is.
        this.sql.exec(`CREATE TABLE IF NOT EXISTS ${kept} (${cells})`);
        this.sql.exec(cutRowsInsert({ kept, from: quoteIdent(name), cells, select: quotedColumnList(columns), where, byRowid }), ...bindings, ...(byRowid ? [copyId, name] : []));
      }
      this.sql.exec(`UPDATE _substrat_capture_changes SET copy_id = ?, batch = NULL WHERE copy_id = ?`, cutLogOf(copyId), copyId);
      this.sql.exec(`INSERT INTO _substrat_capture_cut (copy_id, revision) VALUES (?, ?)`, copyId, this.metaValue(WRITE_REVISION_KEY));
    }

    /** The write revision copy `copyId` was cut at, or undefined when it was not. */
    private cutOf(copyId: string): { revision: string | null } | undefined {
      if (!this.hasTable('_substrat_capture_cut')) return undefined;
      return this.sql.exec(`SELECT revision FROM _substrat_capture_cut WHERE copy_id = ?`, copyId).toArray()[0] as { revision: string | null } | undefined;
    }

    /** Read when the oldest open capture goes idle (`captureIdleAt`). */
    private readCaptureClock(): void {
      const oldest = this.revision.untracked(() =>
        this.hasTable('_substrat_capture')
          ? (this.sql.exec(`SELECT MIN(touched_at) AS t FROM _substrat_capture`).toArray()[0] as { t: number | null } | undefined)?.t ?? null
          : null,
      );
      this.captureIdleAt = oldest === null ? null : Number(oldest) + CAPTURE_IDLE_MS;
    }

    /**
     * Run before every write (#2450, the write revision's `beforeWrite`): a capture nobody has asked
     * for in `CAPTURE_IDLE_MS` belongs to a copy that stopped, so it ends here, before the write its
     * triggers would log. Once the clock is read this is one comparison per write; the clock is read
     * on the first write after a wake, a load, or an expiry.
     *
     * No DDL here: the write this runs before may hold a read cursor open (a module iterating a
     * table and writing as it goes), and a DROP under one fails that write (SQLITE_LOCKED). Only the
     * idle captures' rows go; a trigger with no capture to log for logs nothing, and the triggers and
     * tables are dropped in a turn of their own (`dropIdleCaptureLater`).
     */
    private expireIdleCaptures(): void {
      if (this.captureIdleAt === undefined) this.readCaptureClock();
      if (this.captureIdleAt === null || this.captureIdleAt === undefined || Date.now() < this.captureIdleAt) return;
      // #3316: a copy's capture ending is the copy's work, not the write's that found it idle.
      const apart = <T,>(fn: () => T): T => (this.scopeWork ? this.scopeWork.apart('capture-expiry', 'export', fn) : fn());
      apart(() => this.revision.untracked(() => {
        // A load took the capture's tables with it: there is nothing left to end.
        if (!this.hasTable('_substrat_capture')) return;
        const idle = this.sql
          .exec(`SELECT copy_id FROM _substrat_capture WHERE touched_at <= ?`, Date.now() - CAPTURE_IDLE_MS)
          .toArray() as unknown as { copy_id: string }[];
        for (const { copy_id } of idle) this.forgetCapture(copy_id);
      }));
      // Read again at the next write, not now: should the write's own transaction roll back, the
      // capture is back, and the next write ends it again.
      this.captureIdleAt = undefined;
      this.dropIdleCaptureLater();
    }

    /**
     * Drop the capture's triggers and tables once no capture is open (#2450), after the current
     * turn: never under the write that ended the last capture. Best effort: one that fails (a cursor
     * still open across an await) leaves them to the next capture call or the next wake, and a
     * trigger with no capture to log for costs a write only an empty lookup meanwhile.
     */
    private dropIdleCaptureLater(): void {
      setTimeout(() => {
        try {
          const drop = () =>
            this.revision.untracked(() => {
              if (this.hasTable('_substrat_capture')) this.dropCaptureIfIdle();
            });
          // #3316: the copy's teardown, counted apart from the write whose turn scheduled it.
          if (this.scopeWork) this.scopeWork.apart('capture-drop', 'export', drop);
          else drop();
        } catch {
          // Left to the next capture call or wake, as above.
        }
      }, 0);
    }

    /**
     * `exportDump`, with the store's load stamp read in the same call (#1722): the stamp a
     * carry's fenced wipe of this copy later expects. A store no load has stamped gets one now,
     * so the stamp handed out is present exactly while nothing has been loaded here since. One
     * synchronous method, so no load can land between the dump and the stamp.
     */
    exportDumpStamped(): { tables: ScopeDumpTable[]; loadStamp: string | null; revision: string | null } {
      let stamp = this.loadStamp();
      // A wiped copy takes no write, a stamp included; the carry refuses its tombstone anyway.
      if (!stamp && !this.carriedAwayCopy) {
        stamp = ulid();
        this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, LOAD_STAMP_KEY, stamp);
      }
      // Read after the stamp's own write, so it is the revision the store holds as it is dumped.
      return { tables: this.exportDump(), loadStamp: stamp, revision: this.metaValue(WRITE_REVISION_KEY) };
    }

    /**
     * Load a dump into this (freshly-provisioned) scope — the write half of the fork
     * (host.ts importScope). Drop-then-replay: the provisioning schema is wiped and rebuilt,
     * a vertical's tables from the dump's DDL and the `_substrat_*` spine from KERNEL_DDL
     * (#1883), then the dump's rows go back in.
     *
     * `destScopeId` is the scope being written INTO. A dump carries scope-level tuples
     * naming the scope it was captured from, so restoring one anywhere else needs them
     * re-pointed — see `rewriteScopeTuples`.
     *
     * What the dump did NOT carry is rebuilt by the next migration pass, which is why
     * this ends by forgetting the memoised one (#1589) — see the tail of the method.
     */
    /**
     * The additive spine-column migrations. KERNEL_DDL is all IF NOT EXISTS, so a
     * scope DO created before a column keeps the old shape until this runs on its next
     * wake. `importDump` runs it too, after rebuilding the spine from KERNEL_DDL: there every
     * ALTER is a duplicate, since a restore never brings a legacy spine table (#1883), but the
     * pass also creates `_substrat_outbox_invocation`, which KERNEL_DDL deliberately does not
     * and the restore's DROP of the outbox took with it. Attempt-and-tolerate: DO SQLite restricts PRAGMA, so there
     * is no column probe, and a duplicate is the steady state after the first cold
     * start (same argument as ControlPlaneDO.addColumn).
     */
    private applySpineColumnAdditions(): void {
      // Every column here is nullable with no DEFAULT (`attempts` is grandfathered): a restore may
      // have added it bare already, and then this ALTER is skipped as a duplicate (#1883).
      // `lint:spine-ddl` refuses one that is not.
      for (const alter of [
        // #1763: rows written before these fields keep NULL, meaning unrecorded.
        'ALTER TABLE _substrat_migrations ADD COLUMN duration_ms INTEGER',
        'ALTER TABLE _substrat_migrations ADD COLUMN rows_changed INTEGER',
        // #2066: the rows already there get the legacy mark below, never a digest.
        'ALTER TABLE _substrat_migrations ADD COLUMN sql_digest TEXT',
        'ALTER TABLE _substrat_tuples ADD COLUMN revoked_at TEXT',
        // #2444: old projected rows keep NULL, retaining the old role-door decision.
        'ALTER TABLE _substrat_roles ADD COLUMN holder TEXT',
        // #2126: NULL keeps every existing capability's attachment behavior unchanged.
        'ALTER TABLE _substrat_capabilities ADD COLUMN attachments TEXT',
        // #1686: NULL on every row already there — none is a principal-minted become.
        'ALTER TABLE _substrat_capabilities ADD COLUMN target_digest TEXT',
        // #1686: why the kernel revoked a link itself; NULL for every revoke already there.
        'ALTER TABLE _substrat_capabilities ADD COLUMN revoked_reason TEXT',
        // #1686: the action a become carries; NULL on every row already there — none carries one.
        'ALTER TABLE _substrat_capabilities ADD COLUMN action TEXT',
        // #1632: legacy runs retain an unknown subject; no content-based backfill.
        'ALTER TABLE _substrat_job_runs ADD COLUMN subject_id TEXT',
        // #2034: the lease. NULL = nobody holds the run, which is right for every row already there.
        'ALTER TABLE _substrat_job_runs ADD COLUMN lease_owner TEXT',
        // #2042 r2, r4: whether the holder BEGAN its pass. NULL for any lease already there: free to take over.
        'ALTER TABLE _substrat_job_runs ADD COLUMN lease_began_at TEXT',
        // #2042 r3: consecutive admission misses. NULL = none, right for every run already there.
        'ALTER TABLE _substrat_job_runs ADD COLUMN admission_misses INTEGER',
        // D-85: the declared job's definition version. NULL = a run of an undeclared job, or one before it.
        'ALTER TABLE _substrat_job_runs ADD COLUMN definition_version INTEGER',
        // Track C process v0: the starter and the hold. NULL = not a process and no hold, which is
        // right for every run already there.
        'ALTER TABLE _substrat_job_runs ADD COLUMN started_by TEXT',
        'ALTER TABLE _substrat_job_runs ADD COLUMN hold_entity_type TEXT',
        'ALTER TABLE _substrat_job_runs ADD COLUMN hold_entity_id TEXT',
        'ALTER TABLE _substrat_job_runs ADD COLUMN hold_until TEXT',
        // process.ts: what a hold covers beyond its first entity. NULL = nothing more, right for every run there.
        'ALTER TABLE _substrat_job_runs ADD COLUMN hold_terms TEXT',
        // §6 row 30: the trace of the call that started the run. NULL = none recorded, right for every run there.
        'ALTER TABLE _substrat_job_runs ADD COLUMN trace_id TEXT',
        // K-77 as amended 2026-12-11: the delegation a process runs under. NULL = started directly, right for every run there.
        'ALTER TABLE _substrat_job_runs ADD COLUMN started_under TEXT',
        // D-90: the runs a keyed call started, replayed with it. NULL = none recorded.
        'ALTER TABLE _substrat_idempotency ADD COLUMN jobs_started TEXT',
        // Executor retry state (#100). The defaults read as "terminal", which is
        // right for every row already there: each is a completed delivery or a
        // consumer dead-letter.
        'ALTER TABLE _substrat_deliveries ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0',
        'ALTER TABLE _substrat_deliveries ADD COLUMN next_attempt_at TEXT',
        // #1525: the invocation an attempt ran in, on a scope DO created before the
        // column. Nullable, and the null is honestly "no call was carried" — which
        // attempt produced a delivery already journalled cannot be decided afterwards,
        // exactly as #1237's outbox column argued.
        'ALTER TABLE _substrat_deliveries ADD COLUMN invocation_id TEXT',
        // K-34: the authorization column on a scope DO created before it existed. Nullable,
        // so legacy outbox rows read as "unrecorded". (_substrat_denials is a new table,
        // covered by KERNEL_DDL's IF NOT EXISTS with no ALTER.)
        'ALTER TABLE _substrat_outbox ADD COLUMN authorization TEXT',
        // #841: refusal attribution on a scope DO that predates it. Nullable, so an
        // intent settled before this column reads as "nobody classified this" rather
        // than claiming an origin the drain never decided.
        'ALTER TABLE _substrat_platform_requests ADD COLUMN last_failure TEXT',
        // K-42: the two-actor stamp on the three spine tables that record who did
        // what, for a scope DO created before impersonation existed. Nullable
        // everywhere, and the null means "nobody was impersonating" rather than
        // "unrecorded" — every one of those rows predates the possibility.
        'ALTER TABLE _substrat_outbox ADD COLUMN impersonation TEXT',
        'ALTER TABLE _substrat_platform_requests ADD COLUMN impersonation TEXT',
        'ALTER TABLE _substrat_denials ADD COLUMN impersonation TEXT',
        // #3176: the delegated-call stamp, on K-42's terms: nullable, and the null on every row
        // already there means "nobody acted for anyone", since none of them could have.
        'ALTER TABLE _substrat_outbox ADD COLUMN delegation TEXT',
        'ALTER TABLE _substrat_denials ADD COLUMN delegation TEXT',
        // #1525: the invocation a refusal happened during, on a scope DO created before
        // the column. Nullable, and the null is honestly "no id was carried" — a past
        // denial's call cannot be decided afterwards, as #1237's outbox column argued.
        'ALTER TABLE _substrat_denials ADD COLUMN invocation_id TEXT',
        // #1231: the emitting operation, on a scope DO created before the column.
        // Nullable so every legacy row reads as unrecorded rather than named.
        'ALTER TABLE _substrat_outbox ADD COLUMN operation TEXT',
        // #1242: the signals `version` dimension on the outbox, for a scope DO
        // created before the column. NULL stays honest — unstamped.
        'ALTER TABLE _substrat_outbox ADD COLUMN version TEXT',
        // #1237: the cause column on a scope DO created before it. Nullable, and the
        // null is honestly "unrecorded" for every legacy row — nothing can go back and
        // decide what a past consumer was reacting to.
        'ALTER TABLE _substrat_outbox ADD COLUMN caused_by TEXT',
        // #1237: the invocation column on a DO created before it. Nullable, and the
        // null is honestly "none was carried" for every legacy row.
        'ALTER TABLE _substrat_outbox ADD COLUMN invocation_id TEXT',
        // §11: the trace column on a DO created before it. Nullable, and the null is honestly
        // "none was carried" for every legacy row: a past call's trace cannot be recovered.
        'ALTER TABLE _substrat_outbox ADD COLUMN trace_id TEXT',
        // K-75: the sequence column on a DO created before it. Nullable and not filled in: an entity's
        // numbering starts at its next event, past the rows it has.
        'ALTER TABLE _substrat_outbox ADD COLUMN entity_seq INTEGER',
        // #1525: the invocation a fired schedule ran in, on a scope DO created before
        // the column. Nullable, and the null is honestly "no call was carried" for
        // every legacy row — a past run's id cannot be recovered afterwards, exactly
        // as the other #1525 columns above argued.
        'ALTER TABLE _substrat_schedule_state ADD COLUMN invocation_id TEXT',
        // #2096: a purge horizon's lap in progress, on a scope DO built before the column. NULL is
        // the start of a lap — the honest reading of every row already there.
        'ALTER TABLE _substrat_schedule_state ADD COLUMN purge_cursor TEXT',
        // #3540: a due-by-event schedule's next date, on a scope DO built before the column. NULL is
        // "not yet run under the form", so its cadence decides: the honest reading of every row there.
        'ALTER TABLE _substrat_schedule_state ADD COLUMN due_at TEXT',
        // #2009: the copy classification on a scope DO built before it (NULL reads as a copy;
        // see `COPY_ORIGIN_DDL`).
        'ALTER TABLE _substrat_copy_origin ADD COLUMN is_copy INTEGER',
        // #2315: the hash of the key a redemption carried, on a scope DO built before it. NULL = the
        // spending request carried none, the honest reading of every link already spent.
        'ALTER TABLE _substrat_upload_links ADD COLUMN redeemed_key_hash TEXT',
      ]) {
        try {
          this.sql.exec(alter);
        } catch (err) {
          if (!/duplicate column name/i.test((err as Error).message)) throw err;
        }
      }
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
      this.sql.exec('CREATE INDEX IF NOT EXISTS _substrat_outbox_invocation ON _substrat_outbox (invocation_id, id)');
      this.sql.exec(GRANT_CHILDREN_INDEX_DDL);
      // #2066: what they ran was never measured. KERNEL_DDL's fence keeps any other NULL out.
      this.sql.exec(MIGRATION_DIGEST_MARK_LEGACY);
      this.ensureScheduleStateKind();
      this.ensureRefusalsAdmitGuards();
    }

    /**
     * #1745: `_substrat_refusals`, rebuilt to admit a guard row (a nullable `from_state`, plus
     * `guard` and `reason`) on a scope DO whose table predates it.
     */
    private ensureRefusalsAdmitGuards(): void {
      // The rebuild is what adds `guard`, so a table with the column is current.
      this.rebuildIfStale('_substrat_refusals', refusalsAdmitGuards, REFUSALS_REBUILD, (cols) => cols.has('guard'));
    }

    /**
     * #1288: `_substrat_schedule_state`, rebuilt with `kind` in its key on a scope DO
     * whose table predates the column. Not in the ALTER list above, because `kind`
     * joins the PRIMARY KEY and no ALTER can widen a key — the statements are the
     * kernel's, so the pure adapter rebuilds byte-identically.
     *
     * Judged by the stored DDL (`scheduleStateHasKind`), which both adapters can read,
     * once the column probe below has not already shown `kind` first in the key.
     */
    private ensureScheduleStateKind(): void {
      this.rebuildIfStale('_substrat_schedule_state', scheduleStateHasKind, SCHEDULE_STATE_REBUILD, (cols) => cols.get('kind') === 1);
    }

    /**
     * Run a kernel create-copy-drop-rename `script` over `table` when the stored DDL fails
     * `isCurrent` — the one shape `ensureScheduleStateKind` and `ensureRefusalsAdmitGuards`
     * share, so the pure adapter's twin rebuilds byte-identically.
     *
     * Every wake asks, so `columnsCurrent` answers first from the table's columns (name → its
     * place in the primary key, 0 when none): a lookup by name, reading a row a column. The
     * stored DDL is read only when that does not show the table current, because `sqlite_master`
     * has no index and reading it reads every object in the schema (`table-exists.ts`).
     */
    private rebuildIfStale(
      table: string,
      isCurrent: (tableSql: string) => boolean,
      script: string,
      columnsCurrent: (columns: ReadonlyMap<string, number>) => boolean,
    ): void {
      const columns = new Map(
        (this.sql.exec(`SELECT name, pk FROM pragma_table_info(?, 'main')`, table).toArray() as { name: string; pk: number }[])
          .map((c) => [c.name.toLowerCase(), Number(c.pk)]),
      );
      if (columns.size > 0 && columnsCurrent(columns)) return;
      const row = this.sql
        .exec(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`, table)
        .toArray()[0] as { sql: string } | undefined;
      if (!row || isCurrent(row.sql)) return;
      // In a transaction, for the reason the kernel constants spell out: create-copy-
      // drop-rename has two intermediate states and both are unrecoverable on the next
      // wake. `transactionSync`, not the async one every operation uses — the DO
      // runtime forbids a manual BEGIN through `sql.exec`, and this body is wholly
      // synchronous, which is the one case the sync API is for (it commits at the
      // first await, and there is none). It also has to be sync because the caller is.
      this.revision.transactionSync(() => {
        for (const stmt of executableSqlStatements(script)) this.sql.exec(stmt);
      });
    }

    async importDump(
      tables: ScopeDumpTable[],
      destScopeId?: ScopeId,
      opts: ImportDumpOptions = {},
    ): Promise<SwitchedOff[]> {
      return this.loadTables(
        tables.map((t) => ({ name: t.name, ddl: t.ddl, columns: t.columns, objects: t.objects, rows: () => t.rows })),
        destScopeId,
        opts,
      );
    }

    /**
     * The load `importDump` runs, over tables whose rows are read lazily (#2450): from the dump's
     * arrays, or from a staged load's tables (`commitStagedDump`), so a load never needs every row
     * in memory at once. `stageId` names the staged load the rows come from: checked inside the
     * load's transaction, and its tables dropped in it once the rows are in.
     */
    private async loadTables(
      tables: LoadTable[],
      destScopeId: ScopeId | undefined,
      {
        switchOff,
        sourceScopeId,
        exact,
        loadStamp,
        expect,
        resolveKept,
        markCopy,
        provisionedFor,
        fence,
        transitionFence,
        roleRepair,
        onRolesProjected,
        projection,
        keepPermissionFlags,
        onObjects,
        movedPeerCap,
        carriesAttachmentText,
      }: ImportDumpOptions = {},
      stageId?: string,
    ): Promise<SwitchedOff[]> {
      // The WHOLE drop-then-replay runs under deferred foreign keys, in one transaction.
      //
      // Two distinct FK hazards, and both need the deferral — the second is why it cannot
      // wrap the inserts alone:
      //
      //  - Replay order. A dump is ordered by table NAME, which says nothing about foreign
      //    keys: a vertical whose child sorts before its parent (`crm_bank_accounts` before
      //    `crm_vendors`) would fail on its first insert.
      //  - THE DROPS. `DROP TABLE` performs an implicit `DELETE FROM`, so dropping a parent
      //    while a child table still holds rows raises `FOREIGN KEY constraint failed`
      //    before any replacement row exists. This bites only when the TARGET already has
      //    data, which is why it survived the first fix: an empty scope drops cleanly, and
      //    a populated one — the case that matters, since restore exists to overwrite real
      //    data — does not.
      //
      // Deferral holds every check until commit, by which point the old rows are gone and
      // the new ones are all in. It also covers what a topological sort cannot express: FK
      // cycles, and self-referencing rows within a single table.
      // A dump written before indexes were excluded may still carry them; skipped
      // rather than failing a restore over data about to be recomputed.
      // Matched without case, as SQLite resolves a table name (#1883 review).
      // #4361 row 6: a load replaces the data and may bring an older revision: signal sockets close first.
      this.closeReadsSockets(READ_SIGNAL_CLOSE.again, 'the scope is being loaded; open another');
      // #1686: a copy into another scope id loads no capability rows; a same-scope restore keeps them.
      // The wire nonce store is this store's own (RFC wire-signing §4): never replayed, so a load
      // starts it empty.
      const replayable = tables
        .filter((t) => !isRuntimeTable(t.name) && !isSearchIndexTable(t.name.toLowerCase()) && !isWireNonceTable(t.name))
        .map((t) => (loadDropsRowsOf(t.name, destScopeId, sourceScopeId) ? { ...t, rows: () => [] } : t));
      // The dump is untrusted input (#1143). `SqlStorage.exec` runs every statement
      // in the string it is given, so a `ddl` with anything appended to its CREATE
      // TABLE executed that too — with entirely plain identifiers, which is why no
      // amount of name checking reaches it. There is no prepare step here to compile
      // only the first statement, so the text itself has to be the one statement.
      // Pure input validation, so it runs before the first DROP: a refused dump touches nothing.
      const objects = assertReplayableDump(replayable, { maxColumns: DO_SQL_LIMITS.columns });
      onObjects?.(objects);
      // #1869: `exact` vouches for a named source; without one it would silently fall back.
      if (exact && !sourceScopeId) {
        throw substratError('validation_failed', 'restore refused: `exact` needs the scope the dump came from');
      }
      // #2531: a reaped store takes no role repair, judged or not, as `projectInUnit` drops a
      // projection there: the load comes back with no roles, no receipt and no enforcement flip,
      // as it did before the repair rode the load. Read before the unit, as `projectInUnit` reads it.
      // #2555: the directory's projection is dropped there too, for the same reason.
      const reaped = roleRepair || projection ? await this.isReaped() : false;
      const repair = roleRepair && !reaped ? roleRepair : undefined;
      const directory = projection && !reaped ? projection : undefined;
      const switched = await this.revision.transaction(async () => {
        try {
          const opened = this.loadOpen(replayable, { fence, transitionFence, expect, resolveKept, provisionedFor, keepPermissionFlags, movedPeerCap }, stageId);
          // A whole load replaces a load begun in pieces and never finished (`loadStagedStep`).
          this.dropUnfinishedLoad(stageId);
          this.loadRows(replayable);
          return this.loadClose(
            objects,
            destScopeId,
            opened,
            { sourceScopeId, exact, loadStamp, markCopy, provisionedFor, switchOff, onRolesProjected, carriesAttachmentText },
            repair,
            directory,
            stageId,
          );
        } finally {
          this.revisionSuspended = false;
        }
      });
      await this.afterLoad();
      return switched;
    }

    /**
     * A load's first part (`loadTables`, `loadStagedStep`), inside its transaction: every refusal
     * before the first drop, then the drops and the schema the rows go into. Leaves the write
     * revision suspended, for the caller's `finally` to lift. Answers what it read before the drops.
     */
    private loadOpen(
      replayable: LoadTable[],
      { fence, transitionFence, expect, resolveKept, provisionedFor, keepPermissionFlags, movedPeerCap }: ImportDumpOptions,
      stageId: string | undefined,
    ): LoadOpened {
      // #1722: first, before any read: a store a reap has since emptied must refuse the late load
      // too, and the check is against this store's clock, inside the load's own transaction.
      if (fence && copyRestoreFenceLapsed(fence, Date.now())) {
        const lapsed = substratError('precondition_failed', COPY_RESTORE_FENCE_LAPSED);
        fenceRefusals.add(lapsed);
        throw lapsed;
      }
      if (transitionFence !== undefined) this.admitTransitionFence(transitionFence);
      // #2450: the staged load is still the one this commit names: a later carry's first page
      // replaces a stage, and a load that already committed dropped its own.
      if (stageId !== undefined && this.stageHead()?.stageId !== stageId) {
        throw substratError('precondition_failed', STAGE_GONE);
      }
      const before = this.loadMarker();
      // #1713: the lifecycle the platform delivered here, read before the drops take it.
      const lifecycleBefore = readLifecycle(this.switchSql());
      // #2016: this store's own tenant receipt, read before the drops take it. A load never
      // changes which tenant the scope belongs to: the platform's word for it (`provisionedFor`)
      // must agree with the receipt held, and is refused before the first drop if it does not.
      // #2314: a row for an id the orphan sweep condemned here is refused, as the insert refuses it.
      // Judged on `replayable`, the very tables whose rows the replay below inserts.
      // Only the ids are read (#2450): a staged load holds no table whole, this one included.
      refuseCondemnedInDump(
        doSpineSql(this.sql),
        replayable
          .filter((t) => t.name.toLowerCase() === '_substrat_attachments')
          .map((t) => {
            const at = t.columns.indexOf('id');
            return { name: t.name, columns: ['id'], rows: at < 0 ? [] : Array.from(t.rows(), (row) => [row[at]]) };
          }),
      );
      const receiptBefore = this.provisionedFor();
      // #2993 part 3: the type this store's own provision fixed, which a load never changes.
      const typeBefore = this.metaValue(SCOPE_TYPE_META_KEY);
      // #2995: and the parent it fixed, which a load never changes either: a copy carries none.
      const parentBefore = this.metaValue(PARENT_SCOPE_META_KEY);
      // D-83: and the peer cap an environment's seat stored, which a load never changes: no dump
      // carries one, so an install loaded from an environment's data stays uncapped, and an
      // environment loaded into keeps its own until its next seat. A class move is the one
      // exception: the scope itself moves, so it takes the cap its source holds (`movedPeerCap`),
      // never this store's stale one. Read here, the staged load keeps it in `STAGED_LOAD_KEY`.
      const capBefore = movedPeerCap !== undefined ? movedPeerCap.value : this.metaValue(ENVIRONMENT_PEER_CAP_META_KEY);
      // #2555: this store's own permission flags, read before the drops take them.
      const flagsBefore = keepPermissionFlags ? PERMISSION_FLAG_KEYS.map((key) => [key, this.metaValue(key)] as const) : [];
      if (provisionedFor !== undefined && receiptBefore !== null && receiptBefore !== provisionedFor) {
        const refused = substratError('conflict', tenantReceiptRefusal(receiptBefore, provisionedFor));
        tenantRefusals.add(refused);
        throw refused;
      }
      // #1722 (Codex #2008 r7): a kept copy holds writes nothing else has. No load replaces it
      // except its own resolution, and that only at the revision the operator acted on.
      const kept = this.metaValue(KEPT_DIVERGENT_KEY);
      if (resolveKept) {
        if (!kept) throw substratError('precondition_failed', 'no kept copy here to resolve; nothing was loaded');
        if (
          before.revision !== resolveKept.revision ||
          (resolveKept.loadStamp !== undefined && before.loadStamp !== resolveKept.loadStamp)
        ) {
          throw substratError('precondition_failed', 'the kept copy changed since it was read; nothing was loaded');
        }
      } else if (kept) {
        throw substratError('conflict', KEPT_COPY_REFUSAL);
      }
      if (expect) {
        if (
          before.loadStamp !== expect.loadStamp ||
          (expect.revision !== undefined && before.revision !== expect.revision) ||
          (expect.markedCopy !== undefined && this.markedCopy() !== expect.markedCopy) ||
          (expect.lifecycle !== undefined && lifecycleKey(readLifecycle(this.switchSql())) !== expect.lifecycle)
        ) {
          throw substratError('precondition_failed', 'scope store changed since it was read; nothing was loaded');
        }
      }
      // #1722: the drops take `_substrat_meta` with them; the revision is written back below.
      this.revisionSuspended = true;
      this.sql.exec('PRAGMA defer_foreign_keys = ON');
      // Real tables only; `sqlite_*` internals are auto-managed and un-droppable.
      const existing = this.sql
        // Nor a staged load's own tables (#2450): this commit reads its rows from them below.
        .exec(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'
             AND name NOT GLOB '${STAGE_GLOB}'`,
        )
        .toArray() as unknown as { name: string }[];
      // Search index tables are left alone here and rebuilt below (#827): dropping a
      // shadow table directly is an error, and `sqlite_master` order would reach one
      // before its virtual table.
      for (const { name } of existing) {
        // The runtime's own (the live reaper's alarm keeps `_cf_METADATA`) it refuses to drop.
        if (isRuntimeTable(name) || isSearchIndexTable(name.toLowerCase())) continue;
        this.sql.exec(`DROP TABLE IF EXISTS "${name}"`);
      }
      // A vertical's tables take the dump's own DDL. The spine never does (#1883): a dump
      // that declared a column the checker compares on as COLLATE NOCASE would otherwise
      // decide how this DO's permission checks match. Every `_substrat_*` table is built
      // from KERNEL_DDL instead, and the dump contributes only rows, by column name
      // (`spineRowsInsert`), a missing column taking the kernel's default.
      // Comment-blanked (#2068): a dump records `sqlite_master.sql` verbatim, comments included,
      // and replaying it raw would store them again — and a later DROP COLUMN of the last
      // column fails on workerd. The validated statement is otherwise executed exactly as is.
      for (const t of replayable) if (!isSpineTable(t.name)) this.sql.exec(blankSqlComments(t.ddl));
      // KERNEL_DDL also builds what the dump did not carry (#321). A dump captured from a
      // WORLD that stores some `_substrat_*` tables ELSEWHERE carries only a subset — an
      // `@substrat-run/adapter-sqlite` scope file keeps `_substrat_roles` /
      // `_substrat_tenant_tuples` in its DIRECTORY database, so its per-scope dump omits
      // them, and without them the very next permission check would raise a bare `no such
      // table: _substrat_roles`. Roles land empty here and are re-projected by the
      // restore's repair leg (`roleRepair` below, or host.projectRolesLocal after the load,
      // #2531) — the spine's job is only to exist so
      // the checker can read it. The column pass follows, for the one outbox index KERNEL_DDL
      // leaves to it.
      for (const stmt of executableSqlStatements(KERNEL_DDL)) this.sql.exec(stmt);
      this.applySpineColumnAdditions();
      const columnsOf = (name: string) => doBuiltColumnsOf(this.sql, name);
      assertSpineTablesBuilt(replayable.map((t) => t.name), columnsOf);
      assertJournalDumpCoherent(replayable);
      // A spine column this kernel does not know (a dump from a newer one) is kept, as a plain
      // untyped column the checker never reads.
      for (const t of replayable) {
        if (isSpineTable(t.name)) for (const alter of spineColumnAdditions(t, columnsOf(t.name))) this.sql.exec(alter);
      }
      return { before, lifecycleBefore, receiptBefore, typeBefore, parentBefore, capBefore, flagsBefore };
    }

    /** A load's rows, every table's, from the dump or the stage. Inside the load's transaction. */
    /**
     * What a load inserts of a dumped table, once the table is built: the columns it stores, and how to cut
     * a row to them. A column the table's own DDL generates is computed again, so a dump naming one (taken
     * before dumps left them out) loads without it.
     */
    /**
     * Why a load that keeps rowids can take no rounds of changes (Track B, scope-facets.md §6), or null. A round's
     * rows carry the columns a table stores, and its key matches read only those, so a key that reads a generated
     * column would compare the row the target holds with itself, and delete one that never conflicted. So a table
     * with a generated column takes no rounds where any of its unique indexes is partial, has an expression term
     * or has a generated column as a term. All of it is read from the table's and its indexes' pragmas, never from
     * SQL text: a missing name in a WHERE does not fail where SQLite takes a double-quoted name for a string. A
     * table without a rowid is replaced whole each round, generated columns computed again, so it is not judged.
     */
    private roundsRefusalOf(): string | null {
      for (const { table: t } of this.stagedTableDefs()) {
        if (isRuntimeTable(t.name) || isSearchIndexTable(t.name.toLowerCase()) || isWireNonceTable(t.name) || !hasRowid(t)) continue;
        const generated = new Set(
          (this.sql.exec(GENERATED_COLUMNS_SQL, t.name).toArray() as { name: string }[]).map((r) => r.name.toLowerCase()),
        );
        if (generated.size === 0) continue;
        const indexes = this.sql
          .exec(`SELECT name, partial FROM pragma_index_list(?) WHERE "unique" = 1`, t.name)
          .toArray() as { name: string; partial: number }[];
        for (const index of indexes) {
          const terms = this.sql
            .exec(`SELECT cid, name FROM pragma_index_xinfo(?) WHERE key = 1`, index.name)
            .toArray() as { cid: number; name: string | null }[];
          const reads =
            Number(index.partial) === 1
              ? 'is partial'
              : terms.some((c) => Number(c.cid) < 0 || c.name === null)
                ? 'has an expression term'
                : terms.some((c) => generated.has(String(c.name).toLowerCase()))
                  ? 'is keyed on a generated column'
                  : null;
          if (reads) return `table ${t.name} has a generated column, and its unique index ${index.name} ${reads}`;
        }
      }
      return null;
    }

    private insertShape(t: { name: string; columns: readonly string[] }): {
      table: { name: string; columns: string[] };
      pick: ((row: readonly unknown[]) => unknown[]) | null;
    } {
      const { columns, pick } = withoutGeneratedColumns(
        t.columns,
        (this.sql.exec(GENERATED_COLUMNS_SQL, t.name).toArray() as { name: string }[]).map((r) => r.name),
      );
      return { table: { name: t.name, columns }, pick };
    }

    private loadRows(replayable: LoadTable[]): void {
      const columnsOf = (name: string) => doBuiltColumnsOf(this.sql, name);
      for (const t of replayable) {
        // #2314: the target's own condemned attachments were refused before the drops (`loadOpen`);
        // the dump's attachment rows are judged again against the condemned list as loaded so far,
        // the dump's own (it sorts first), which a consistent source never holds beside the row.
        if (t.name.toLowerCase() === '_substrat_attachments') {
          const at = t.columns.indexOf('id');
          refuseCondemnedInDump(doSpineSql(this.sql), [{ name: t.name, columns: ['id'], rows: at < 0 ? [] : Array.from(t.rows(), (row) => [row[at]]) }]);
        }
        // A column the table's own DDL generates is computed again, so a dump naming one (one taken before
        // dumps left them out) loads without it: the table is built by now, and says which they are.
        const { table, pick } = this.insertShape(t);
        const insert = dumpRowsInsert(table, columnsOf);
        for (const row of t.rows()) this.sql.exec(insert, ...(pick ? pick(row) : row));
      }
    }

    /**
     * A load's last part, inside its transaction, once the rows are in: the stage dropped, this
     * store's own meta written back, the copied work settled, the grants re-pointed, the dump's
     * objects and the kernel's derived ones put back, and the repair or projection the load carries.
     */
    private loadClose(
      objects: DumpObjectsPlan,
      destScopeId: ScopeId | undefined,
      { before, lifecycleBefore, receiptBefore, typeBefore, parentBefore, capBefore, flagsBefore }: LoadOpened,
      { sourceScopeId, exact, loadStamp, markCopy, provisionedFor, switchOff, onRolesProjected, carriesAttachmentText }: ImportDumpOptions,
      repair: LoadRoleRepair | undefined,
      directory: LoadProjection | undefined,
      stageId: string | undefined,
    ): SwitchedOff[] {
      // #2450: the staged rows are in, so the stage goes, with the load: a load refused or
      // rolled back after this keeps it, for a retry of the same commit.
      if (stageId !== undefined) this.dropStage();
      // #1738: a dump's `provisioned_for` names the scope (and tenant) it was captured from,
      // not this one, so it is never carried over. #2016: what stays is THIS store's own —
      // the platform's word when the load carries it (a copy into a fresh scope records its
      // own tenant here), else the receipt held before the drops. A store that held none
      // keeps none, and the repair projection that follows writes it.
      this.sql.exec(`DELETE FROM _substrat_meta WHERE key = ?`, PROVISIONED_FOR_KEY);
      const receipt = provisionedFor ?? receiptBefore;
      if (receipt !== null) {
        this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, PROVISIONED_FOR_KEY, receipt);
      }
      // #2555: which reader the checker uses, and whether entitlements are enforced, are this
      // store's, as its receipt is: the dump's values describe the scope it was captured from,
      // when it was. A flag this store did not hold stays unset. The projection below may then
      // move them as a fan-out would.
      for (const [key, value] of flagsBefore) {
        this.sql.exec(`DELETE FROM _substrat_meta WHERE key = ?`, key);
        if (value !== null) this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, key, value);
      }
      // #2993 part 3: the scope's type is this store's, as its receipt is. No dump carries it
      // (`STORE_LOCAL_META_KEYS`); one from elsewhere that did is overruled here all the same.
      this.sql.exec(`DELETE FROM _substrat_meta WHERE key = ?`, SCOPE_TYPE_META_KEY);
      if (typeBefore !== null) {
        this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, SCOPE_TYPE_META_KEY, typeBefore);
      }
      this.sql.exec(`DELETE FROM _substrat_meta WHERE key = ?`, PARENT_SCOPE_META_KEY);
      if (parentBefore !== null) {
        this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, PARENT_SCOPE_META_KEY, parentBefore);
      }
      this.sql.exec(`DELETE FROM _substrat_meta WHERE key = ?`, ENVIRONMENT_PEER_CAP_META_KEY);
      if (capBefore !== null) {
        this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, ENVIRONMENT_PEER_CAP_META_KEY, capBefore);
      }
      // Read again from what the load left, as a wake would: the store is the type's only record.
      this.scopeTypeHeld = undefined;
      this.scopeParentHeld = undefined;
      // #1722: whatever stamp an export read here no longer describes this store, so every load
      // replaces it: with the carry's own, or with none. And the write revision moves on from
      // where it stood before the drops, so it never goes back.
      if (loadStamp) {
        this.sql.exec(`INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES (?, ?)`, LOAD_STAMP_KEY, loadStamp);
      } else {
        this.sql.exec(`DELETE FROM _substrat_meta WHERE key = ?`, LOAD_STAMP_KEY);
      }
      this.sql.exec(
        `INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES (?, ?)`,
        WRITE_REVISION_KEY,
        String(Number(before.revision ?? 0) + 1),
      );
      // #1575: attachment text is not in a dump, so the load left it as it was. Drop the
      // text of attachments the dump did not bring back, and queue extraction for those
      // it brought back without text — the bytes decide what that run finds. Track B: a scope
      // class move carries its text after the load instead, so it queues nothing here.
      const now = new Date().toISOString();
      // #1686: nothing the source queued runs in a copy; a return leaves it all queued. BEFORE
      // the extraction queue below, which is this scope's own work, not the source's.
      settleCopiedWork(this.switchSql(), destScopeId, sourceScopeId, now);
      if (markCopy) markCopyOrigin(this.switchSql(), now);
      // #1713: a return keeps the newer of this store's lifecycle and the dump's, so a backup
      // from before a suspension does not lift it; a copy keeps only its own.
      settleLifecycleAfterLoad(this.switchSql(), lifecycleBefore, markCopy === true || isCopyLoad(destScopeId, sourceScopeId));
      reconcileAttachmentText(doSpineSql(this.sql), ulid, now, { queue: carriesAttachmentText !== true });
      // #2350: the orphan sweep's licence describes this store's last dry run, never the dump's.
      // A dump does not carry it; a hand-made one that does is dropped here all the same, so a
      // loaded store's next pass is a dry run.
      clearOrphanSweepLicence(doSpineSql(this.sql));
      // K-69: a walk stamp says every event here had its journal row when it was written. A dump's events
      // arrive with their old ids beside whatever journal it carries, so the next drain walks them all.
      executorWalks.clear(doSpineSql(this.sql));
      // Re-point the restored grants at THIS scope (after the spine exists, so a dump
      // that carried no tuples table still finds one here).
      if (destScopeId) {
        this.rewriteScopeTuples(destScopeId, sourceScopeId && { scopeId: sourceScopeId, exact }, new Date().toISOString());
      }
      // #827 / #119 / #811: the search triggers, the archive/trash guard triggers, the purge
      // sweep's index and the derived list indexes went with the dropped tables, and the search index points at rows
      // that are gone. Repaired, and the search index rebuilt, AFTER the rows — which may
      // legitimately arrive archived or trashed — as the dump's own journal says they were
      // derived (#2090). Inside the replay's transaction: a dump whose journal owes a table a
      // state column it does not carry rolls the whole load back. A plan whose table this dump
      // did not carry is skipped: a restore must not invent one.
      // #2820: a module's own indexes and triggers went with the dropped tables, and its journal
      // says the migrations that made them ran. Put back from the dump, after the rows they judge
      // and before the kernel derives its own.
      replayDumpObjects(objects, (ddl) => this.sql.exec(blankSqlComments(ddl)));
      repairDerivedObjects(doSpineSql(this.sql), (ddl) => this.runScript(ddl), this.derivedPlans(), {
        after: 'the restored dump',
        absentTable: 'skip',
      });
      // #1742: the recorded-off modules go back off INSIDE the replay's transaction, with
      // the spine and the re-point. A switch that throws rolls the whole restore back, so
      // the dump's grants never commit live without the switch that should cover them.
      const switchedOff = destScopeId && switchOff
        ? switchRecordedOff(this.switchSql(), { scopeId: destScopeId, ...switchOff })
        : [];
      // #2531: the role repair, last, in this same transaction: judged on the roles, tombstones and
      // seats the dump has just brought (`refuseRoleSetInUnit`), then projected exactly as
      // `projectRolesLocal` projects it. A refusal rolls the whole load back, so the scope keeps
      // its rows and a staged load keeps its stage; an admitted load lands with its repair.
      // #2555: a control-plane-full load writes the directory's current state the same way, in the
      // same place: the tenant's roles, tuples, entitlements, identity links and the vertical's
      // connection keys, each a full replace as a fan-out writes it, so nothing the directory has
      // since revoked comes back with the dump. Scope-level tuples (the seats) are not touched.
      // The roles are judged only where the loaded state has a part in them (`loaded`).
      if (repair || directory) {
        try {
          if (repair) this.projectionBody({ judge: repair.judge }, repair.tenantId, repair.roles, []);
          else if (directory) {
            const { judge, tenantId, roles, tuples, entitlements, identities, connectionKeys } = directory;
            this.projectionBody({ judge, loaded: true }, tenantId, roles, tuples, entitlements, undefined, identities, connectionKeys);
          }
        } catch (e) {
          // The projection's own tenant refusal (its receipt check) is a tenant refusal of the
          // load, not the kept-copy `conflict` `checkedLoad` would otherwise read it as.
          if (e instanceof Error && !roleRefusals.has(e) && errorCodeOf(e) === 'conflict') tenantRefusals.add(e);
          throw e;
        }
      }
      if (repair) onRolesProjected?.();
      return switchedOff;
    }

    /** After a load commits: what this object holds in memory about its store, read again. */
    private async afterLoad(): Promise<void> {
      this.carriedAwayCopy = this.metaValue(CARRIED_AWAY_KEY) !== null;
      // #2450: the drops took any capture with them; its clock is read again at the next write.
      this.captureIdleAt = undefined;
      // #1335 / #1686: the outbox arrived with the dump, so this DO's event ids resume above it,
      // as on a wake. A copy's own events then sort above every copied one, which is what
      // `emittedHere()` relies on. A dump whose top id is no ULID leaves the floor where it was.
      const top = (this.sql.exec('SELECT MAX(id) AS id FROM _substrat_outbox').toArray()[0] as { id: string | null } | undefined)?.id;
      if (top) {
        try {
          this.mintEventId.seedFrom(top);
        } catch {
          // Not a ULID: nothing this mint could have written, so there is no floor to keep.
        }
      }
      // The frontier arrived with the dump — refresh the in-memory applied set so a
      // later migrate() builds on the imported state, not the provisioning state.
      this.applied = readAppliedMigrations(this.sql);
      // …and forget that this INSTANCE ever ran a migration pass (#1589). Refreshing
      // the set above is not enough on its own: `ensureMigrations` memoises its
      // promise, so a warm DO answers "already migrated" from the cache and never
      // reads the set again. A restore replays only what the dump carries, so a dump
      // that omits a module's tables — a world that keeps part of the spine
      // elsewhere, a targeted repair supplying only the tables being fixed — leaves
      // them dropped and never rebuilt, and the next operation touching one fails
      // with a bare `no such table` until an eviction or `retryMigrations` resets the
      // latch. The pure host has no such memo (it re-reads `appliedMigrations` on
      // every pass), so this is the line that makes the two adapters agree; without
      // it the divergence is invisible to dev, CI and self-host, which is the #969
      // class exactly. Same two fields `retryMigrations` clears, for the same reason:
      // the next pass has to be a fresh one. Already-journaled versions are skipped
      // by the `applied` set and the in-transaction re-check, so a dump that DID
      // carry its tables re-applies nothing.
      //
      // `schemaVersionReported` is deliberately left set, as `retryMigrations` leaves
      // it. `migrate()` reports only when a pass APPLIED something, and a pass that
      // applies after this reset ends with every code-defined migration journaled —
      // the same `applied.size` the first pass already reported. A dump whose frontier
      // is complete applies nothing, so there is nothing to report either way.
      this.migrationPromise = undefined;
      this.lastFailure = null;
      // The KV key never travels in a SQL dump. A load into this same DO would
      // otherwise retain its old epoch, so explicitly invalidate all old tokens.
      await this.ctx.storage.delete('continuation:keys');
      const oldPositions = await this.ctx.storage.list<ContinuationPosition>({ prefix: 'continuation:position:' });
      for (const name of oldPositions.keys()) await this.ctx.storage.delete(name);
      this.loadInPieces = this.ctx.storage.kv.get(STAGED_LOAD_KEY) !== undefined;
    }

    /**
     * `importDump` with its two refusals answered as values (#1722): across this RPC a throw
     * carries only its message, and the host has to tell "the store moved since it was read"
     * (`changed`, 412) and "this store is a kept copy" (`kept`, 409) from a failure.
     */
    async importDumpChecked(
      tables: ScopeDumpTable[],
      destScopeId: ScopeId,
      opts: ImportDumpOptions,
    ): Promise<CheckedLoad> {
      return this.checkedLoad((onObjects) => this.importDump(tables, destScopeId, { ...opts, onObjects }));
    }

    /**
     * #2531: `importDumpChecked` with the role repair judged and projected in the load's own
     * transaction (`roleRepair`), answered `rolesProjected: true` when it landed there. A reaped
     * store takes no repair (`loadTables`), so its load answers without it. A method of its
     * own, so a host meeting a ScopeDO from before it is refused by the runtime, nothing loaded,
     * rather than loading with the repair silently dropped.
     */
    async importDumpJudged(
      tables: ScopeDumpTable[],
      destScopeId: ScopeId,
      opts: Omit<ImportDumpOptions, 'roleRepair' | 'onRolesProjected'>,
      roleRepair: LoadRoleRepair,
    ): Promise<CheckedLoad> {
      return this.judgedLoad((onRolesProjected) =>
        this.checkedLoad((onObjects) => this.importDump(tables, destScopeId, { ...opts, roleRepair, onRolesProjected, onObjects })),
      );
    }

    /**
     * #2555: a control-plane-full restore or import. `importDump`, with this store's permission flags
     * kept through it and, when `projection` is given (a host that projects permissions into its
     * scopes), the directory's current state judged and projected last in the load's transaction. A
     * refusal rolls the whole load back. The role judgement's own is answered as `refusedRoles`, so
     * the host can tell it from any other; every other is answered as data so its code survives the
     * hop. A method of its own, so a host meeting a ScopeDO from before it is refused by the
     * runtime, nothing loaded, rather than loading the dump's permission state as is.
     */
    importDumpProjected(
      tables: ScopeDumpTable[],
      destScopeId: ScopeId,
      opts: Pick<ImportDumpOptions, 'switchOff' | 'sourceScopeId' | 'exact'>,
      projection: LoadProjection | null,
    ): Promise<DoReply<{ switchedOff: SwitchedOff[]; moduleObjects?: ModuleObjectsRecord } | { refusedRoles: string }>> {
      return replyOf(async () => {
        try {
          let plan: DumpObjectsPlan | undefined;
          const switchedOff = await this.importDump(tables, destScopeId, {
            switchOff: opts.switchOff,
            sourceScopeId: opts.sourceScopeId,
            exact: opts.exact,
            keepPermissionFlags: true,
            ...(projection ? { projection } : {}),
            onObjects: (judged) => (plan = judged),
          });
          return { switchedOff, ...(plan ? { moduleObjects: dumpObjectsAudit(plan) } : {}) };
        } catch (e) {
          if (e instanceof Error && roleRefusals.has(e)) return { refusedRoles: e.message };
          throw e;
        }
      });
    }

    /** #2531: `commitStagedDumpChecked` with the role repair in the load's transaction (`importDumpJudged`). */
    async commitStagedDumpJudged(
      stageId: string,
      destScopeId: ScopeId,
      opts: Omit<ImportDumpOptions, 'roleRepair' | 'onRolesProjected'>,
      roleRepair: LoadRoleRepair,
    ): Promise<CheckedLoad & { tables?: number }> {
      return this.judgedLoad((onRolesProjected) => this.commitStagedDumpChecked(stageId, destScopeId, { ...opts, roleRepair, onRolesProjected }));
    }

    /** A judged load, answered `rolesProjected: true` only when its repair was written in it. */
    private async judgedLoad<T extends CheckedLoad>(run: (onRolesProjected: () => void) => Promise<T>): Promise<T> {
      let projected = false;
      const out = await run(() => {
        projected = true;
      });
      return out.refused === false && projected ? { ...out, rolesProjected: true } : out;
    }

    /**
     * Stage one page of a dump for a later `commitStagedDump` (#2450). The rows go into this
     * store's own staging tables, untyped, so every cell is kept as it arrived; nothing of the
     * scope's data is touched, and the write revision does not move, so the marker a carry read
     * here before staging still holds at the commit. Page `0` of a different stage is refused
     * while the current stage can still be loaded; an expired stage can be replaced. The
     * following pages must arrive in order. A page already staged (page `0` included)
     * answers `staged: false` and changes nothing, so a retried page is harmless.
     */
    stageDumpPage(
      stageId: string,
      seq: number,
      tables: ScopeDumpPageTable[],
      /**
       * Track B: a scope class move's token, admitted with the page, so a superseded run stages nothing. `revision`:
       * the revision the page was read at, kept as where a round of changes (`applyLoadedChanges`) starts.
       */
      opts: { transitionFence?: number; revision?: string | null } = {},
    ): Promise<DoReply<{ staged: boolean }>> {
      // Answered as data, so a refusal's code survives the hop (#113).
      return replyOf(() => this.stagePage(stageId, seq, tables, opts.transitionFence, opts.revision));
    }

    private stagePage(
      stageId: string,
      seq: number,
      tables: ScopeDumpPageTable[],
      transitionFence?: number,
      revision?: string | null,
    ): { staged: boolean } {
      if (!Number.isSafeInteger(seq) || seq < 0) throw substratError('validation_failed', 'a stage page is numbered from 0');
      // The identifiers reach SQL below as text, so they are held to the replay rules first.
      assertReplayableDump(tables, { maxColumns: DO_SQL_LIMITS.columns });
      this.revisionSuspended = true;
      try {
        return this.revision.transactionSync(() => {
          // A run whose claim a later one (a wipe of its copy among them) took over opens no stage here.
          if (transitionFence !== undefined) this.admitTransitionFence(transitionFence);
          const held = this.stageHead();
          // A page 0 that already opened this stage is a retry, answered below as one.
          if (seq === 0 && held?.stageId !== stageId) {
            if (held && !this.supersededStage(held.stageId, transitionFence)) {
              // beginTransfer mints stage IDs as ULIDs. A stage from an older caller with a
              // non-ULID ID cannot prove it has expired, so only its owner may discard it.
              let openedAt: number;
              try {
                openedAt = ulidTime(held.stageId);
              } catch {
                throw substratError('conflict', STAGE_IN_PROGRESS);
              }
              if (Date.now() - openedAt <= STAGE_MAX_AGE_MS) throw substratError('conflict', STAGE_IN_PROGRESS);
            }
            this.dropStage();
            for (const ddl of STAGE_TABLES_DDL) this.sql.exec(ddl);
            this.sql.exec(`INSERT INTO _substrat_stage (stage_id, next_seq) VALUES (?, 0)`, stageId);
            if (transitionFence !== undefined) this.ctx.storage.kv.put(STAGE_FENCE_KEY, { stageId, fence: transitionFence });
          }
          const head = this.stageHead();
          if (head?.stageId !== stageId) throw substratError('precondition_failed', STAGE_GONE);
          if (seq < head.nextSeq) return { staged: false };
          // A stage whose load has begun takes nothing more: the first step judged every staged row
          // against this store's condemned attachments before the drops took that list (#2314).
          if (this.ctx.storage.kv.get<StagedLoadState>(STAGED_LOAD_KEY)?.stageId === stageId) {
            throw substratError('precondition_failed', STAGE_LOADING);
          }
          if (seq > head.nextSeq) {
            throw substratError('precondition_failed', `stage page ${seq} arrived before page ${head.nextSeq}`);
          }
          // A stage opened before objects were staged takes their table now: its earlier pages
          // staged none, so a later page that carries them reads as the table having changed.
          this.sql.exec(STAGE_OBJECTS_DDL);
          for (const t of tables) {
            const columns = JSON.stringify(t.columns);
            const objects = t.objects === undefined ? null : JSON.stringify(t.objects);
            let held = this.sql
              .exec(
                `SELECT s.ord, s.ddl, s.columns, o.objects FROM _substrat_stage_tables s
                   LEFT JOIN _substrat_stage_objects o ON o.name = s.name WHERE s.name = ?`,
                t.name,
              )
              .toArray()[0] as { ord: number; ddl: string; columns: string; objects: string | null } | undefined;
            if (!held) {
              // #2820: an export carries objects for every module table or for none. A page that
              // disagrees with the tables already staged was read across a change of version.
              if (!isSpineTable(t.name) && this.stagedModuleObjects().some((has) => has !== (objects !== null))) {
                throw substratError('precondition_failed', `table ${t.name} changed between dump pages; nothing more was staged`);
              }
              const ord = Number((this.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_stage_tables`).toArray()[0] as { n: number }).n);
              this.sql.exec(
                `INSERT INTO _substrat_stage_tables (ord, name, ddl, columns) VALUES (?, ?, ?, ?)`,
                ord, t.name, t.ddl, columns,
              );
              if (objects !== null) this.sql.exec(`INSERT INTO _substrat_stage_objects (name, objects) VALUES (?, ?)`, t.name, objects);
              // Untyped columns: no affinity, so a cell is stored exactly as it came.
              this.sql.exec(`CREATE TABLE "${stageRowsTable(ord)}" (${t.columns.map((_, i) => `c${i}`).join(', ')})`);
              held = { ord, ddl: t.ddl, columns, objects };
            } else if (held.ddl !== t.ddl || held.columns !== columns || held.objects !== objects) {
              throw substratError('precondition_failed', `table ${t.name} changed between dump pages; nothing more was staged`);
            }
            this.stageRows(held.ord, t);
          }
          this.sql.exec(`UPDATE _substrat_stage SET next_seq = ?`, seq + 1);
          this.recordStageRevision(stageId, revision);
          return { staged: true };
        });
      } finally {
        this.revisionSuspended = false;
      }
    }

    /**
     * Put a fragment's rows into staged table `ord` (#2450). With `rowids` each row is staged under
     * its source rowid, replacing the one staged there: a capture's page and its changes name rows
     * that way, and the commit reads the stage in rowid order, so the rows load in the source's order.
     */
    private stageRows(ord: number, t: ScopeDumpPageTable): void {
      // #2314: a fragment carrying an attachment row this store condemned is refused here, as it
      // arrives, and the commit refuses it again before its first drop (`loadTables`).
      refuseCondemnedInDump(doSpineSql(this.sql), [t]);
      if (t.rowids && t.rowids.length !== t.rows.length) {
        throw substratError('validation_failed', `${t.name} has ${t.rowids.length} rowids for ${t.rows.length} rows`);
      }
      const marks = t.columns.map(() => '?').join(', ');
      const insert = t.rowids
        ? `INSERT OR REPLACE INTO "${stageRowsTable(ord)}" (rowid, ${t.columns.map((_, i) => `c${i}`).join(', ')}) VALUES (?, ${marks})`
        : `INSERT INTO "${stageRowsTable(ord)}" VALUES (${marks})`;
      for (const [i, row] of t.rows.entries()) {
        if (row.length !== t.columns.length) {
          throw substratError('validation_failed', `a row of ${t.name} has ${row.length} cells for ${t.columns.length} columns`);
        }
        if (t.rowids) this.sql.exec(insert, t.rowids[i], ...row);
        else this.sql.exec(insert, ...row);
      }
    }

    /**
     * Apply one batch of a capture's changes to the stage (#2450): numbered in the same sequence as
     * the stage's pages, after the last of them, and as idempotent: a batch already applied answers
     * `staged: false`. A change with `rowids` puts its rows in place and deletes `deleted` by rowid;
     * one without replaces its table whole. A table no page staged, or staged with another schema,
     * is refused: the source's schema moved, and the copy starts again.
     */
    stageDumpChanges(
      stageId: string,
      seq: number,
      tables: ScopeDumpChange[],
      /** As `stageDumpPage`'s: `revision` is the one the batch ended at. */
      opts: { transitionFence?: number; revision?: string | null } = {},
    ): Promise<DoReply<{ staged: boolean }>> {
      return replyOf(() => this.stageChanges(stageId, seq, tables, opts.transitionFence, opts.revision));
    }

    private stageChanges(
      stageId: string,
      seq: number,
      tables: ScopeDumpChange[],
      transitionFence?: number,
      revision?: string | null,
    ): { staged: boolean } {
      if (!Number.isSafeInteger(seq) || seq < 1) throw substratError('validation_failed', 'a change batch follows a stage\'s first page');
      assertReplayableDump(tables, { maxColumns: DO_SQL_LIMITS.columns });
      this.revisionSuspended = true;
      try {
        return this.revision.transactionSync(() => {
          if (transitionFence !== undefined) this.admitTransitionFence(transitionFence);
          const head = this.stageHead();
          if (head?.stageId !== stageId) throw substratError('precondition_failed', STAGE_GONE);
          if (seq < head.nextSeq) return { staged: false };
          // A stage whose load has begun takes nothing more: the first step judged every staged row
          // against this store's condemned attachments before the drops took that list (#2314).
          if (this.ctx.storage.kv.get<StagedLoadState>(STAGED_LOAD_KEY)?.stageId === stageId) {
            throw substratError('precondition_failed', STAGE_LOADING);
          }
          if (seq > head.nextSeq) throw substratError('precondition_failed', `stage page ${seq} arrived before page ${head.nextSeq}`);
          for (const t of tables) {
            const held = this.sql
              .exec(`SELECT ord, ddl, columns FROM _substrat_stage_tables WHERE name = ?`, t.name)
              .toArray()[0] as { ord: number; ddl: string; columns: string } | undefined;
            if (!held || held.ddl !== t.ddl || held.columns !== JSON.stringify(t.columns)) {
              throw substratError('precondition_failed', `table ${t.name} changed since its pages were staged; nothing more was staged`);
            }
            const rows = `"${stageRowsTable(held.ord)}"`;
            if (!t.rowids) this.sql.exec(`DELETE FROM ${rows}`);
            for (let i = 0; i < t.deleted.length; i += CAPTURE_IN_CHUNK) {
              const chunk = t.deleted.slice(i, i + CAPTURE_IN_CHUNK);
              this.sql.exec(`DELETE FROM ${rows} WHERE rowid IN (${chunk.map(() => '?').join(', ')})`, ...chunk);
            }
            this.stageRows(held.ord, t);
          }
          this.sql.exec(`UPDATE _substrat_stage SET next_seq = ?`, seq + 1);
          this.recordStageRevision(stageId, revision);
          return { staged: true };
        });
      } finally {
        this.revisionSuspended = false;
      }
    }

    /**
     * Track B (scope-facets.md §6): apply one round of a capture's changes to a load in pieces whose rows are all in
     * and which has not closed (its foreign keys being checked, or its last step next), so the copy follows a source
     * that keeps taking writes without staging again. Only for a load that keeps its rows' rowids
     * (`StagedLoadOptions.keepRowids`), which a capture's changes name rows by.
     *
     * Exact, never by a conflict resolution: for each changed row, the row held under its rowid and every row equal
     * to it on one of the table's unique keys are deleted (on a partial index's key only where the changed row is in
     * that index too; a key that cannot be matched so refuses the round), then the row is inserted under its rowid; a deleted rowid
     * is deleted. Each removal is a delete, so the kernel's derived index triggers (a search plan's) see it. A table
     * whose change names no rowids (WITHOUT ROWID, or a column takes the name) is replaced whole. Foreign keys are
     * off while the round goes in, as they are for a load's rows; the guards and state triggers come with the load's
     * last step, after every round.
     *
     * Rounds form a chain kept with the load, in its transaction: `seq` follows the stage's last page or change
     * batch, then the round before it, and `fromRevision` is the revision that one ended at (a stage's, as its stager
     * named it with `revision`; a stage that kept none takes no round). After each round the foreign keys are checked
     * again from the first table, as the round may have changed rows already checked. A round asked again
     * (a resend after a lost answer) answers `applied: false` and changes nothing; a round after a missing one, or
     * from another revision than the chain ended at, is refused. Fenced on the move's transition token, as each
     * step of the load is.
     */
    applyLoadedChanges(
      stageId: string,
      round: LoadedRound,
      tables: ScopeDumpChange[],
      opts: { transitionFence?: number } = {},
    ): Promise<DoReply<{ applied: boolean }>> {
      return replyOf(() => this.applyRound(stageId, round, tables, opts.transitionFence));
    }

    private async applyRound(stageId: string, round: LoadedRound, tables: ScopeDumpChange[], transitionFence?: number): Promise<{ applied: boolean }> {
      if (!Number.isSafeInteger(round.seq) || round.seq < 1) throw substratError('validation_failed', 'a round of changes follows a stage\'s first page');
      assertReplayableDump(tables, { maxColumns: DO_SQL_LIMITS.columns });
      const kv = this.ctx.storage.kv;
      const state = kv.get<StagedLoadState>(STAGED_LOAD_KEY);
      const head = this.stageHead();
      if (state?.stageId !== stageId || head?.stageId !== stageId) throw substratError('precondition_failed', STAGE_GONE);
      if (state.keepRowids !== true) throw substratError('precondition_failed', 'this load does not keep its rows\' rowids; it takes no round of changes');
      if (state.phase === 'rows') throw substratError('precondition_failed', 'this load\'s rows are not all in yet; it takes no round of changes before they are');
      if (state.roundsRefused !== undefined) throw substratError('precondition_failed', `this load takes no rounds of changes: ${state.roundsRefused}`);
      const last = state.round?.seq ?? head.nextSeq - 1;
      if (round.seq <= last) return { applied: false };
      if (round.seq > last + 1) throw substratError('precondition_failed', `round ${round.seq} arrived before round ${last + 1}; nothing was applied`);
      if (state.round && round.fromRevision !== state.round.toRevision) {
        throw substratError('precondition_failed', `round ${round.seq} starts from another revision than round ${last} ended at; nothing was applied`);
      }
      if (!state.round) {
        const staged = kv.get<{ stageId: string; revision: string | null }>(STAGE_REVISION_KEY);
        if (staged?.stageId !== stageId) {
          throw substratError('precondition_failed', 'this stage kept no revision its last page or change batch ended at; it takes no round of changes');
        }
        if (round.fromRevision !== staged.revision) {
          throw substratError(
            'precondition_failed',
            `round ${round.seq} starts from another revision than the stage's last page or change batch ended at; nothing was applied`,
          );
        }
      }
      const defs = new Map(
        this.stagedTableDefs()
          .filter(({ table: t }) => !isRuntimeTable(t.name) && !isSearchIndexTable(t.name.toLowerCase()) && !isWireNonceTable(t.name))
          .map((d) => [d.table.name, d.table]),
      );
      this.revisionSuspended = true;
      this.sql.exec('PRAGMA foreign_keys = OFF');
      try {
        const off = this.sql.exec('PRAGMA foreign_keys').toArray()[0] as { foreign_keys: number } | undefined;
        if (Number(off?.foreign_keys) !== 0) throw substratError('internal', 'foreign keys could not be turned off for a round of changes; nothing was applied');
        // The async transaction commits before the finally turns foreign keys back on: SQLite ignores the pragma
        // inside a transaction, and a call that has written holds one until its turn ends, so after a
        // `transactionSync` the ON would be lost, and every later write here would run with foreign keys off.
        // No other call, alarm or schedule runs here between the OFF and the ON: the only await between them is
        // this storage transaction, and the input gate holds every other event while it is pending, the finally
        // running as its continuation. That holds only while nothing in between awaits a timer, a fetch or an RPC.
        return await this.revision.transaction(async () => {
          if (transitionFence !== undefined) this.admitTransitionFence(transitionFence);
          const columnsOf = (name: string) => doBuiltColumnsOf(this.sql, name);
          for (const t of tables) {
            const held = defs.get(t.name);
            if (!held || held.ddl !== t.ddl || JSON.stringify(held.columns) !== JSON.stringify(t.columns)) {
              throw substratError('precondition_failed', `table ${t.name} changed since its pages were staged; nothing was applied`);
            }
            if (loadDropsRowsOf(t.name, state.destScopeId as ScopeId, state.sourceScopeId as ScopeId | undefined)) continue;
            if (t.rowids && t.rowids.length !== t.rows.length) {
              throw substratError('validation_failed', `${t.name} has ${t.rowids.length} rowids for ${t.rows.length} rows`);
            }
            for (const row of t.rows) {
              if (row.length !== t.columns.length) {
                throw substratError('validation_failed', `a row of ${t.name} has ${row.length} cells for ${t.columns.length} columns`);
              }
            }
            refuseCondemnedInDump(doSpineSql(this.sql), [t]);
            const table = quoteIdent(t.name);
            // A column the table's own DDL generates is computed again, so each row goes in without it, as the load
            // puts it in; the key matches below read the stored columns only (`roundsRefusalOf` says why that holds).
            const { table: shape, pick } = this.insertShape(t);
            const cellsOf = (row: unknown[]): unknown[] => (pick ? pick(row) : row);
            if (!t.rowids || !hasRowid(held)) {
              this.sql.exec(`DELETE FROM ${table}`);
              const insert = dumpRowsInsert(shape, columnsOf);
              for (const row of t.rows) this.sql.exec(insert, ...cellsOf(row));
              continue;
            }
            for (let i = 0; i < t.deleted.length; i += CAPTURE_IN_CHUNK) {
              const chunk = t.deleted.slice(i, i + CAPTURE_IN_CHUNK);
              this.sql.exec(`DELETE FROM ${table} WHERE rowid IN (${chunk.map(() => '?').join(', ')})`, ...chunk);
            }
            // Each key's match binds the incoming row's cells by number (the nth column as ?n), so one statement
            // serves every row; it takes the cells up to the highest number it names, as SQLite counts them.
            const at = new Map(shape.columns.map((c, n) => [c, n + 1]));
            const keys = this.uniqueKeysOf(t.name, shape.columns, { exact: true }).map((key) => {
              const sql = `DELETE FROM ${table} WHERE rowid IN (${heldRowsOn(table, shape.columns, key, (c) => `?${at.get(c)}`, { incomingInIndex: true })})`;
              return { sql, cells: Math.max(0, ...Array.from(sql.matchAll(/\?(\d+)/g), (m) => Number(m[1]))) };
            });
            const insert = dumpRowsInsert(shape, columnsOf, { rowid: true });
            for (const [n, row] of t.rows.entries()) {
              const rowid = t.rowids[n]!;
              const cells = cellsOf(row);
              this.sql.exec(`DELETE FROM ${table} WHERE rowid = ?`, rowid);
              for (const key of keys) this.sql.exec(key.sql, ...cells.slice(0, key.cells));
              this.sql.exec(insert, rowid, ...cells);
            }
          }
          // A round changes rows already checked: the foreign keys are checked again from the first table.
          kv.put(STAGED_LOAD_KEY, { ...state, round, phase: 'check', table: 0, after: null } satisfies StagedLoadState);
          return { applied: true };
        });
      } finally {
        this.sql.exec('PRAGMA foreign_keys = ON');
        this.revisionSuspended = false;
        const on = this.sql.exec('PRAGMA foreign_keys').toArray()[0] as { foreign_keys: number } | undefined;
        if (Number(on?.foreign_keys) !== 1) throw substratError('internal', 'foreign keys could not be turned back on after a round of changes');
      }
    }

    /**
     * Load the dump staged under `stageId` (#2450): `importDump`, its rows read from the stage a
     * batch at a time rather than handed over whole, in the same one transaction with the same
     * fences and refusals. The stage is dropped with the load; a refused load keeps it.
     */
    async commitStagedDumpChecked(
      stageId: string,
      destScopeId: ScopeId,
      opts: ImportDumpOptions,
    ): Promise<CheckedLoad & { tables?: number }> {
      let count = 0;
      const out = await this.checkedLoad((onObjects) => {
        const head = this.stageHead();
        if (head?.stageId !== stageId) throw substratError('precondition_failed', STAGE_GONE);
        const tables = this.stagedTableDefs().map((d) => d.table);
        count = tables.length;
        return this.loadTables(tables, destScopeId, { ...opts, onObjects }, stageId);
      });
      return out.refused === false ? { ...out, tables: count } : out;
    }

    /** Drop a staged load (#2450), if it is still `stageId`'s. A carry that gave up calls it. */
    discardStagedDump(stageId: string): { discarded: boolean } {
      this.revisionSuspended = true;
      try {
        return this.revision.transactionSync(() => {
          if (this.stageHead()?.stageId !== stageId) return { discarded: false };
          this.dropStage();
          return { discarded: true };
        });
      } finally {
        this.revisionSuspended = false;
      }
    }

    /**
     * Track B (scope-facets.md §6): load the dump staged under `stageId` one bounded step at a time,
     * so a move's load need not fit in one request. The first step runs every refusal a whole load
     * runs, drops this store's tables and builds the schema with its indexes, the dump's and the
     * kernel's search and list indexes, which each insert then keeps, so none is built over a whole
     * table at the end. Each next step inserts at most `pieceRows` staged rows; then the foreign keys
     * are checked, one table a step; the last step writes what a whole load writes after its rows
     * (the guards and state triggers among it) and answers `done`. Every step is one transaction,
     * fenced on the move's transition token, and records where it stopped with what it wrote, so a
     * step asked again after an eviction goes on from there and doubles nothing. From the first step
     * to the last this store serves nothing (`STAGED_LOAD_REFUSAL`). A whole load, the wipe of a copy
     * included, replaces the part done; a first step for another stage begins again over it. Foreign
     * keys are off while rows go in, as a child may come in a piece before its parent's, and a row
     * naming a parent the dump does not hold refuses the load before it is done.
     */
    async loadStagedStep(
      stageId: string,
      destScopeId: ScopeId,
      opts: StagedLoadOptions,
    ): Promise<CheckedLoad & { done?: true; roundsRefused?: string }> {
      let done = false;
      const out = await this.checkedLoad(async (onObjects) => {
        done = await this.stagedStep(stageId, destScopeId, opts, onObjects);
        return [];
      });
      if (out.refused !== false) return out;
      if (done) return { ...out, done: true };
      // A load found unable to take rounds of changes when it opened says why at every step, before its first round.
      const state = this.ctx.storage.kv.get<StagedLoadState>(STAGED_LOAD_KEY);
      return state?.stageId === stageId && state.roundsRefused !== undefined ? { ...out, roundsRefused: state.roundsRefused } : out;
    }

    private async stagedStep(
      stageId: string,
      destScopeId: ScopeId,
      { sourceScopeId, exact, markCopy, provisionedFor, expect, transitionFence, movedPeerCap, carriesAttachmentText, pieceRows = STAGED_LOAD_PIECE_ROWS, keepRowids }: StagedLoadOptions,
      onObjects: (plan: DumpObjectsPlan) => void,
    ): Promise<boolean> {
      if (!Number.isSafeInteger(pieceRows) || pieceRows < 1) throw substratError('validation_failed', 'a load piece holds at least one row');
      if (exact && !sourceScopeId) throw substratError('validation_failed', 'restore refused: `exact` needs the scope the dump came from');
      if (this.stageHead()?.stageId !== stageId) throw substratError('precondition_failed', STAGE_GONE);
      // As a whole load reads its tables (`loadTables`), the stage's this time, every step: rows aside.
      const defs = this.stagedTableDefs()
        .filter(({ table: t }) => !isRuntimeTable(t.name) && !isSearchIndexTable(t.name.toLowerCase()) && !isWireNonceTable(t.name))
        .map((d) => ({ ...d, noRows: loadDropsRowsOf(d.table.name, destScopeId, sourceScopeId) }));
      const replayable = defs.map((d) => (d.noRows ? { ...d.table, rows: () => [] } : d.table));
      const objects = assertReplayableDump(replayable, { maxColumns: DO_SQL_LIMITS.columns });
      const kv = this.ctx.storage.kv;
      const state = kv.get<StagedLoadState>(STAGED_LOAD_KEY);

      if (state?.stageId !== stageId) {
        this.closeReadsSockets(READ_SIGNAL_CLOSE.again, 'the scope is being loaded; open another');
        await this.revision.transaction(async () => {
          try {
            const opened = this.loadOpen(replayable, { transitionFence, expect, provisionedFor, movedPeerCap }, stageId);
            // Indexes before the rows, so each piece keeps them. The dump's triggers are guards over its
            // rows and the kernel's state triggers refuse a row inserted archived: those wait for the
            // last step, after the rows, as a whole load puts them back.
            replayDumpObjects({ ...objects, replay: objects.replay.filter((o) => o.type === 'index') }, (ddl) => this.sql.exec(blankSqlComments(ddl)));
            repairDerivedObjects(doSpineSql(this.sql), (ddl) => this.runScript(ddl), { ...this.derivedPlans(), state: new Map() }, {
              after: 'the restored dump',
              absentTable: 'skip',
            });
            // The store's marker moves at once: a carry or a wipe that read it before this step is refused.
            this.sql.exec(`DELETE FROM _substrat_meta WHERE key = ?`, LOAD_STAMP_KEY);
            this.sql.exec(
              `INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES (?, ?)`,
              WRITE_REVISION_KEY,
              String(Number(opened.before.revision ?? 0) + 1),
            );
            kv.put(STAGED_LOAD_KEY, {
              stageId, destScopeId, opened, phase: 'rows', table: 0, after: null,
              ...(sourceScopeId !== undefined ? { sourceScopeId } : {}),
              ...(exact !== undefined ? { exact } : {}),
              ...(markCopy !== undefined ? { markCopy } : {}),
              ...(provisionedFor !== undefined ? { provisionedFor } : {}),
              ...(keepRowids === true ? { keepRowids: true } : {}),
              ...(keepRowids === true ? optionalRefusal(this.roundsRefusalOf()) : {}),
            } satisfies StagedLoadState);
          } finally {
            this.revisionSuspended = false;
          }
        });
        this.loadInPieces = true;
        this.carriedAwayCopy = this.metaValue(CARRIED_AWAY_KEY) !== null;
        this.captureIdleAt = undefined;
        return false;
      }
      if (state.destScopeId !== destScopeId || state.sourceScopeId !== sourceScopeId) {
        throw substratError('validation_failed', 'a step of this load names another scope than its first step; nothing more was loaded');
      }

      if (state.phase === 'rows') {
        // Off for the piece alone, and back on whatever it does: no other write here runs without them.
        this.revisionSuspended = true;
        this.sql.exec('PRAGMA foreign_keys = OFF');
        try {
          const off = this.sql.exec('PRAGMA foreign_keys').toArray()[0] as { foreign_keys: number } | undefined;
          if (Number(off?.foreign_keys) !== 0) throw substratError('internal', 'foreign keys could not be turned off for a load piece; nothing more was loaded');
          this.revision.transactionSync(() => {
            if (transitionFence !== undefined) this.admitTransitionFence(transitionFence);
            const columnsOf = (name: string) => doBuiltColumnsOf(this.sql, name);
            let { table, after } = state;
            let left = pieceRows;
            while (left > 0 && table < defs.length) {
              const d = defs[table]!;
              const rows = d.noRows ? [] : this.stagedRowsAfter(d.ord, after, left);
              // Each piece's attachment rows, against the condemned list as loaded so far (`loadRows`).
              refuseCondemnedInDump(doSpineSql(this.sql), [{ name: d.table.name, columns: d.table.columns, rows: rows.map((row) => row.slice(1)) }]);
              // A row keeps its source rowid, the stage's, where the load keeps them and the table has one; a column
              // the table's own DDL generates is computed again, so the row goes in without it.
              const keep = state.keepRowids === true && hasRowid(d.table);
              const { table: shape, pick } = this.insertShape(d.table);
              const insert = dumpRowsInsert(shape, columnsOf, { rowid: keep });
              for (const row of rows) {
                const cells = pick ? pick(row.slice(1)) : row.slice(1);
                this.sql.exec(insert, ...(keep ? [row[0], ...cells] : cells));
              }
              left -= rows.length;
              if (rows.length > 0) after = Number(rows[rows.length - 1]![0]);
              // Fewer than asked for: the table is in.
              if (left > 0) {
                table++;
                after = null;
              }
            }
            kv.put(
              STAGED_LOAD_KEY,
              (table < defs.length ? { ...state, table, after } : { ...state, phase: 'check', table: 0, after: null }) satisfies StagedLoadState,
            );
          });
        } finally {
          this.sql.exec('PRAGMA foreign_keys = ON');
          this.revisionSuspended = false;
        }
        return false;
      }

      if (state.phase === 'check') {
        this.revision.transactionSync(() => {
          if (transitionFence !== undefined) this.admitTransitionFence(transitionFence);
          let table = state.table;
          // One table with foreign keys a step; the ones without are passed over in the same step.
          for (; table < defs.length; table++) {
            const name = defs[table]!.table.name;
            if (this.sql.exec(`SELECT 1 FROM pragma_foreign_key_list(?) LIMIT 1`, name).toArray().length === 0) continue;
            const bad = this.sql.exec(`SELECT parent FROM pragma_foreign_key_check(?) LIMIT 1`, name).toArray()[0] as { parent: string } | undefined;
            if (bad) {
              throw substratError(
                'validation_failed',
                `refusing this dump: a row of table ${JSON.stringify(name)} names a row of ${JSON.stringify(bad.parent)} the dump does not hold. ` +
                  'Nothing more was loaded, and this store serves nothing until it is wiped or loaded again.',
              );
            }
            table++;
            break;
          }
          kv.put(
            STAGED_LOAD_KEY,
            (table < defs.length ? { ...state, table } : { ...state, phase: 'close', table, after: null }) satisfies StagedLoadState,
          );
        });
        return false;
      }

      await this.revision.transaction(async () => {
        try {
          if (transitionFence !== undefined) this.admitTransitionFence(transitionFence);
          if (this.stageHead()?.stageId !== stageId) throw substratError('precondition_failed', STAGE_GONE);
          this.revisionSuspended = true;
          // The guards and the kernel's state triggers, after the rows, as a whole load puts them back.
          this.loadClose(
            { ...objects, replay: objects.replay.filter((o) => o.type !== 'index') },
            destScopeId,
            state.opened,
            {
              ...(state.sourceScopeId !== undefined ? { sourceScopeId: state.sourceScopeId as ScopeId } : {}),
              ...(state.exact !== undefined ? { exact: state.exact } : {}),
              ...(state.markCopy !== undefined ? { markCopy: state.markCopy } : {}),
              ...(state.provisionedFor !== undefined ? { provisionedFor: state.provisionedFor as TenantId } : {}),
              // Read off the step that closes, as the move asks every step the same: no stored state changes.
              ...(carriesAttachmentText === true ? { carriesAttachmentText: true } : {}),
            },
            undefined,
            undefined,
            stageId,
          );
          kv.delete(STAGED_LOAD_KEY);
        } finally {
          this.revisionSuspended = false;
        }
      });
      onObjects(objects);
      await this.afterLoad();
      return true;
    }

    /** A whole load replaces a load begun in pieces (`loadStagedStep`), and its stage. In the load's transaction. */
    private dropUnfinishedLoad(stageId: string | undefined): void {
      const half = this.ctx.storage.kv.get<StagedLoadState>(STAGED_LOAD_KEY);
      if (!half) return;
      this.ctx.storage.kv.delete(STAGED_LOAD_KEY);
      if (half.stageId !== stageId && this.stageHead()?.stageId === half.stageId) this.dropStage();
    }

    /** The tables a stage holds (#2450), in name order, each with the ord its rows are staged under. */
    private stagedTableDefs(): { ord: number; table: LoadTable }[] {
      // Read only: a stage opened before objects were staged has no table for them, and loads none.
      const withObjects = this.hasTable('_substrat_stage_objects');
      const staged = this.sql
        .exec(
          withObjects
            ? `SELECT s.ord, s.name, s.ddl, s.columns, o.objects FROM _substrat_stage_tables s
                 LEFT JOIN _substrat_stage_objects o ON o.name = s.name ORDER BY s.name`
            : `SELECT ord, name, ddl, columns, NULL AS objects FROM _substrat_stage_tables ORDER BY name`,
        )
        .toArray() as unknown as { ord: number; name: string; ddl: string; columns: string; objects: string | null }[];
      return staged.map((t) => ({
        ord: t.ord,
        table: {
          name: t.name,
          ddl: t.ddl,
          columns: JSON.parse(t.columns) as string[],
          ...(t.objects === null ? {} : { objects: JSON.parse(t.objects) as ScopeDumpObject[] }),
          rows: () => this.stagedRows(t.ord),
        },
      }));
    }

    /** At most `limit` of one staged table's rows after stage rowid `after`, each led by its rowid. */
    private stagedRowsAfter(ord: number, after: number | null, limit: number): unknown[][] {
      const table = `"${stageRowsTable(ord)}"`;
      return Array.from(
        (after === null
          ? this.sql.exec(`SELECT rowid, * FROM ${table} ORDER BY rowid LIMIT ?`, limit)
          : this.sql.exec(`SELECT rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`, after, limit)
        ).raw(),
        (row) => row as unknown[],
      );
    }

    /** One staged table's rows, in the order they were staged, a batch at a time. */
    private *stagedRows(ord: number): Generator<unknown[]> {
      // No lower bound on the first batch: a row staged under its source rowid (#2450) may sit at 0
      // or below.
      let after: number | null = null;
      for (;;) {
        const table = `"${stageRowsTable(ord)}"`;
        const batch: unknown[][] = Array.from(
          (after === null
            ? this.sql.exec(`SELECT rowid, * FROM ${table} ORDER BY rowid LIMIT ?`, STAGE_READ_BATCH)
            : this.sql.exec(`SELECT rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`, after, STAGE_READ_BATCH)
          ).raw(),
          (row) => row as unknown[],
        );
        for (const row of batch) yield row.slice(1);
        if (batch.length < STAGE_READ_BATCH) return;
        after = Number(batch[batch.length - 1]![0]);
      }
    }

    /** #2820: for each module table staged so far, whether its pages carried its objects. */
    private stagedModuleObjects(): boolean[] {
      return (
        this.sql
          .exec(`SELECT s.name, o.name IS NOT NULL AS has FROM _substrat_stage_tables s LEFT JOIN _substrat_stage_objects o ON o.name = s.name`)
          .toArray() as { name: string; has: number }[]
      )
        .filter((r) => !isSpineTable(r.name))
        .map((r) => Boolean(r.has));
    }

    /**
     * Keep the revision the page or change batch just staged under `stageId` ended at, or forget the last one where
     * the stager named none: a round of changes then has no revision to start from, and is refused.
     */
    private recordStageRevision(stageId: string, revision: string | null | undefined): void {
      if (revision === undefined) this.ctx.storage.kv.delete(STAGE_REVISION_KEY);
      else this.ctx.storage.kv.put(STAGE_REVISION_KEY, { stageId, revision });
    }

    /** The staged load this store holds (#2450), or null. */
    private stageHead(): { stageId: string; nextSeq: number } | null {
      const present = this.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_substrat_stage'`).toArray();
      if (present.length === 0) return null;
      const row = this.sql.exec(`SELECT stage_id, next_seq FROM _substrat_stage`).toArray()[0] as
        | { stage_id: string; next_seq: number }
        | undefined;
      return row ? { stageId: row.stage_id, nextSeq: Number(row.next_seq) } : null;
    }

    /**
     * Whether the stage `stageId` was opened by a scope class move or rollback a later claim superseded,
     * judged for a page 0 under `fence`, already admitted (`admitTransitionFence`): opened under an older
     * token, so its run's every later write here is refused and nothing can continue it. A run stopped
     * between staging page 0 and its first progress record leaves one no record names, which would hold
     * every next rollback off for the stage's whole age-out. Never one the live claim opened (the same
     * token), one opened with no token (a copy job's), or one whose load in pieces has begun.
     */
    private supersededStage(stageId: string, fence: number | undefined): boolean {
      if (fence === undefined) return false;
      const kv = this.ctx.storage.kv;
      const opened = kv.get<{ stageId: string; fence: number }>(STAGE_FENCE_KEY);
      if (opened?.stageId !== stageId || !(opened.fence < fence)) return false;
      return kv.get<StagedLoadState>(STAGED_LOAD_KEY)?.stageId !== stageId;
    }

    /** Drop every staging table (#2450), and the token its stage was opened under. Inside the caller's transaction. */
    private dropStage(): void {
      this.ctx.storage.kv.delete(STAGE_FENCE_KEY);
      this.ctx.storage.kv.delete(STAGE_REVISION_KEY);
      const names = this.sql
        .exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB '${STAGE_GLOB}'`)
        .toArray() as unknown as { name: string }[];
      for (const { name } of names) this.sql.exec(`DROP TABLE "${name}"`);
    }

    /** A load's refusals answered as values (#1722): across the RPC a throw carries only its message. */
    private async checkedLoad(run: (onObjects: (plan: DumpObjectsPlan) => void) => Promise<SwitchedOff[]>): Promise<CheckedLoad> {
      try {
        let plan: DumpObjectsPlan | undefined;
        const switchedOff = await run((judged) => (plan = judged));
        return { refused: false, switchedOff, ...(plan ? { moduleObjects: dumpObjectsAudit(plan) } : {}) };
      } catch (e) {
        if (e instanceof Error && fenceRefusals.has(e)) return { refused: 'lapsed' };
        if (e instanceof Error && roleRefusals.has(e)) return { refused: 'roles', message: e.message };
        const code = errorCodeOf(e);
        if (code === 'precondition_failed') return { refused: 'changed' };
        if (e instanceof Error && tenantRefusals.has(e)) return { refused: 'tenant', message: e.message };
        if (code === 'conflict') return { refused: 'kept' };
        throw toRpcError(e);
      }
    }

    /** The kept-copy marker (#1722), or null when this store is not one. */
    keptCopy(): KeptCopy | null {
      const raw = this.metaValue(KEPT_DIVERGENT_KEY);
      return raw ? (JSON.parse(raw) as KeptCopy) : null;
    }

    /**
     * Release a kept copy that is the scope's live store after all (#1722, Codex #2008 r8): a carry
     * that protected its source when the route read elsewhere, while a rollback was about to bind
     * it. Clears the marker only, fenced on the write revision read; the data stays as it is.
     */
    releaseKeptCopy(
      revision: string | null,
      /** The directory says this scope is not primary (#2005): the released store is marked a copy. */
      markCopy?: boolean,
      /** The load stamp read with `revision` (Codex #2008 r13): a store a load replaced is refused.
       *  A kept copy refuses every load but its own resolution, so this holds by construction too. */
      loadStamp?: string | null,
    ): { released: true } | { refused: 'changed' | 'not-kept' } {
      return this.revision.transactionSync(() => {
        if (!this.metaValue(KEPT_DIVERGENT_KEY)) return { refused: 'not-kept' } as const;
        if (this.metaValue(WRITE_REVISION_KEY) !== revision) return { refused: 'changed' } as const;
        if (loadStamp !== undefined && this.metaValue(LOAD_STAMP_KEY) !== loadStamp) return { refused: 'changed' } as const;
        this.sql.exec(`DELETE FROM _substrat_meta WHERE key = ?`, KEPT_DIVERGENT_KEY);
        if (markCopy) this.revision.bookkeeping(() => markCopyOrigin(this.switchSql(), new Date().toISOString()));
        return { released: true } as const;
      });
    }

    /**
     * Discard a kept copy (#1722): the staff resolution that wipes it to the tombstone, only if it
     * is still one at the write revision the operator acted on. The marker goes with the wipe.
     */
    async discardKeptCopy(
      scopeId: ScopeId,
      revision: string | null,
      carriedAway: CarriedAway,
      /** The directory says this scope is not primary (#2005): as `wipeCarried`. */
      markCopy?: boolean,
      /** The load stamp read with `revision` (Codex #2008 r13), as `releaseKeptCopy`. */
      loadStamp?: string | null,
    ): Promise<{ discarded: true } | { refused: 'changed' | 'not-kept' }> {
      if (!this.metaValue(KEPT_DIVERGENT_KEY)) return { refused: 'not-kept' };
      try {
        await this.importDump(carriedAwayDump(carriedAway), scopeId, {
          sourceScopeId: scopeId,
          resolveKept: { revision, ...(loadStamp !== undefined ? { loadStamp } : {}) },
          markCopy: markCopy === true || this.isCopy(), // #2005: as `wipeCarried`
        });
        return { discarded: true };
      } catch (e) {
        if (errorCodeOf(e) === 'precondition_failed') return { refused: 'changed' };
        throw toRpcError(e);
      }
    }

    /** What a carry's restore into this store expects to find unchanged (#1722): see `LoadMarker`. */
    loadMarker(): LoadMarker {
      return { loadStamp: this.metaValue(LOAD_STAMP_KEY), revision: this.metaValue(WRITE_REVISION_KEY) };
    }

    /** This store's load stamp (#1722), or null when no load has written one. */
    private loadStamp(): string | null {
      return this.metaValue(LOAD_STAMP_KEY);
    }

    private metaValue(key: string): string | null {
      const row = this.sql.exec(`SELECT value FROM _substrat_meta WHERE key = ?`, key).toArray()[0] as
        | { value: string }
        | undefined;
      return row?.value ?? null;
    }

    /**
     * Wipe the copy a carry left in this script (#1722), only if nothing was loaded here since
     * the carry exported it. A rollback that restored into this DO in the meantime replaced or
     * cleared the stamp, and its restore stays. Non-terminal, unlike `destroyStorage`: the store is a load of
     * the `carriedAway` tombstone, so a later restore into it works as on any scope. False when
     * refused.
     */
    async wipeCarried(
      scopeId: ScopeId,
      expectLoadStamp: string | null,
      carriedAway: CarriedAway,
      {
        expectRevision,
        expectMarkedCopy,
        expectLifecycle,
        protectIfChanged,
        markCopy,
        transitionFence,
        dropStage,
      }: {
        /** The write revision the carry's export read; absent from a platform that read none. */
        expectRevision?: string | null;
        /** D-83 (Track B): whether the store was marked a copy when the move's check read it. A mark
         *  moves no revision, so without this a mark since the check would seal a target left unmarked. */
        expectMarkedCopy?: boolean;
        /** D-88 (Track B): the lifecycle the move's check read (`lifecycleKey`). A delivery moves no
         *  revision, so without this one since the check would seal a target left on the older lifecycle. */
        expectLifecycle?: string | null;
        /** A scope class move's fencing token (`ImportDumpOptions.transitionFence`): a superseded
         *  attempt's tombstone is refused with nothing written, not kept as a copy. */
        transitionFence?: number;
        /** The caller read that the scope does not route here (Codex #2008 r8): a copy that changed
         *  in ANY way since the export, a load included, holds something the scope's live store may
         *  not, so it is kept rather than left an unmarked orphan. */
        protectIfChanged?: boolean;
        /** The directory says this scope is not primary (#2005, Codex #2008 r10): the store is a
         *  copy whatever its own marker says, which a copy made before the marker does not carry. */
        markCopy?: boolean;
        /** Track B: drop any stage held here too (a move's copy staged and not loaded), once the tombstone
         *  is in: a stage holds the scope's rows. Under a transition token, a superseded run's later page
         *  is refused, so none opens one after. */
        dropStage?: boolean;
      } = {},
    ): Promise<boolean> {
      // A store marked now stays one: the copy-origin row goes on the tombstone (the wipe), or
      // on the copy kept (a refusal), and never counts as a data write (`bookkeeping`).
      const copy = markCopy === true || this.isCopy();
      try {
        await this.importDump(carriedAwayDump(carriedAway), scopeId, {
          sourceScopeId: scopeId,
          expect: {
            loadStamp: expectLoadStamp,
            ...(expectRevision !== undefined ? { revision: expectRevision } : {}),
            ...(expectMarkedCopy !== undefined ? { markedCopy: expectMarkedCopy } : {}),
            ...(expectLifecycle !== undefined ? { lifecycle: expectLifecycle } : {}),
          },
          // #2005: a copy wiped is still a copy. The drop-and-replay takes the copy-origin row
          // with everything else, so it is written again, or the tombstone would read as primary.
          markCopy: copy,
          ...(transitionFence !== undefined ? { transitionFence } : {}),
        });
        const stage = dropStage ? this.stageHead() : null;
        if (stage) this.discardStagedDump(stage.stageId);
        return true;
      } catch (e) {
        // A superseded move's tombstone: this store is not its to touch, so nothing is marked or kept.
        if (e instanceof Error && fenceRefusals.has(e)) throw toRpcError(e);
        const code = errorCodeOf(e);
        // Only on the directory's word: the store's own marker, read before the refused load, may
        // have been cleared by staff since (Codex #2008 r12), and marking it again would undo that.
        if (markCopy === true) {
          this.revision.transactionSync(() =>
            this.revision.bookkeeping(() => markCopyOrigin(this.switchSql(), carriedAway.at)),
          );
        }
        if (code === 'conflict') {
          // Already a kept copy, and the scope has been carried away from it again (Codex #2008
          // r9). That is recorded on the marker, which is a write: it advances the revision, so a
          // release (staff or a carry's auto-release) that read the revision before this, when the
          // scope still routed here, fails its compare-and-set rather than clearing the marker of
          // a copy the scope has just left.
          this.revision.transactionSync(() => {
            const raw = this.metaValue(KEPT_DIVERGENT_KEY);
            if (!raw) return;
            const kept = { ...(JSON.parse(raw) as KeptCopy), leftAgain: { to: carriedAway.to, at: carriedAway.at } };
            this.sql.exec(`UPDATE _substrat_meta SET value = ? WHERE key = ?`, JSON.stringify(kept), KEPT_DIVERGENT_KEY);
          });
          return false;
        }
        if (code !== 'precondition_failed') throw toRpcError(e);
        // Refused. When nothing was LOADED here since the export (the stamp is the one read) but
        // the store was WRITTEN (the revision moved), the copy holds a write the carry never
        // copied: protect it in the store itself, decided again inside its own transaction.
        this.revision.transactionSync(() => {
          const now = this.loadMarker();
          const writtenSince =
            expectRevision !== undefined && now.loadStamp === expectLoadStamp && now.revision !== expectRevision;
          const changedSince =
            now.loadStamp !== expectLoadStamp || (expectRevision !== undefined && now.revision !== expectRevision);
          // A wiped copy holds nothing to protect (and takes no write, the marker included).
          if (this.carriedAwayCopy || this.metaValue(KEPT_DIVERGENT_KEY)) return;
          if (!writtenSince && !(protectIfChanged && changedSince)) return;
          const kept: KeptCopy = { carriedTo: carriedAway.to, keptAt: carriedAway.at, revision: now.revision };
          this.sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, KEPT_DIVERGENT_KEY, JSON.stringify(kept));
          // Codex #2008 r12: changed ONLY by a staff clear of the copy marker — the clear's own
          // revisions span exactly the export's and the store's now — so the data is what the carry
          // copied, and only the fresher classification is not. Recorded on the marker with the
          // revision this keep committed at (the same run: no second bump), which the platform's
          // discard is fenced on once it has brought the clear to where the scope runs.
          const cleared = this.metaValue(COPY_MARK_CLEARED_KEY);
          const span = cleared ? (JSON.parse(cleared) as { from: string | null; to: string | null }) : null;
          if (writtenSince && span && span.from === expectRevision && span.to === now.revision) {
            const settled: KeptCopy = { ...kept, clearedOnly: { revision: this.metaValue(WRITE_REVISION_KEY) } };
            this.sql.exec(`UPDATE _substrat_meta SET value = ? WHERE key = ?`, JSON.stringify(settled), KEPT_DIVERGENT_KEY);
          }
        });
        return false;
      }
    }

    // -- Track B: an existing scope moved into a facet, and back (`scope-facet-move.ts`) -------

    /**
     * The facet's answer to a rollback's new claim holder (a wake, the platform's call, a withdrawal, an
     * erasure or a deletion), before it touches the facet or wipes the object form's copy: decided here,
     * where the rollback's seal is written, in one synchronous step. `sealed` when this store's tombstone
     * toward the object form is written; otherwise the token is admitted, so a tombstone under a lower one
     * (a holder whose lease lapsed) is refused from now on (`admitTransitionFence`), and `fenced`.
     */
    async fenceRollback(fence: number): Promise<FacetRollbackFence> {
      const away = this.metaValue(CARRIED_AWAY_KEY);
      if (away && (JSON.parse(away) as CarriedAway).to === classMoveTarget('object')) return { sealed: true };
      try {
        this.admitTransitionFence(fence);
      } catch {
        return { refused: 'superseded' };
      }
      return { fenced: true };
    }

    /**
     * What a move checks on each side: the rows a dump of this store moves, per table (the count
     * `estimateDump` gives), the newest outbox id, the tombstone's `to` when a carry or a move wiped
     * this store, and the write revision all of it was read at. Reads only.
     */
    moveCheck(): Promise<DoReply<FacetMoveCheck>> {
      return replyOf(() => {
        const defs = this.dumpTableDefs();
        const reader = { all: (sql: string, ...params: unknown[]) => this.sql.exec(sql, ...params).toArray() as Record<string, unknown>[] };
        const counted = countDumpRows(
          reader,
          defs.map(({ name, sql }) => ({ name, byRowid: this.tableShape(name, sql).byRowid })),
          { base: (name) => dumpRowFilter(name) },
        );
        const newest = this.sql.exec(`SELECT id FROM _substrat_outbox ORDER BY id DESC LIMIT 1`).toArray()[0] as
          | { id: string }
          | undefined;
        const away = this.metaValue(CARRIED_AWAY_KEY);
        return {
          tables: counted.tables.map(({ name, rows }) => ({ name, rows })),
          newestOutbox: newest?.id ?? null,
          carriedAwayTo: away ? (JSON.parse(away) as CarriedAway).to : null,
          ...(away && (JSON.parse(away) as CarriedAway).loaded ? { carriedAwayLoaded: (JSON.parse(away) as CarriedAway).loaded! } : {}),
          revision: this.metaValue(WRITE_REVISION_KEY),
          scopeType: this.scopeType(),
          parentScope: this.scopeParent(),
          peerCap: this.metaValue(ENVIRONMENT_PEER_CAP_META_KEY),
          markedCopy: this.markedCopy(),
          lifecycle: lifecycleKey(readLifecycle(this.switchSql())),
          attachmentText: attachmentTextCensus(doSpineSql(this.sql)),
        };
      });
    }

    /**
     * Track B: one page of this scope's attachment text, for a move to carry (`readAttachmentTextPage`).
     * Reads only. A sealed store serves nothing, so its text (none: the tombstone's load dropped it) is
     * refused as its pages are, and the move reads the tombstone on its next attempt.
     */
    exportAttachmentTextPage(after: string | null, opts: { maxBytes?: number } = {}): Promise<DoReply<AttachmentTextCarryPage>> {
      return replyOf(() => {
        if (this.carriedAwayCopy) throw substratError('precondition_failed', SEALED_SOURCE_CAPTURE_REFUSAL);
        const maxBytes = opts.maxBytes ?? SCOPE_DUMP_PAGE_MAX_BYTES;
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw substratError('validation_failed', 'a text page holds at least one byte');
        return readAttachmentTextPage(doSpineSql(this.sql), after, maxBytes);
      });
    }

    /**
     * Track B: take one page of a moved scope's attachment text (`takeAttachmentTextPage`), on the move's
     * target after its load and before the source is sealed. `first` replaces every text row held here.
     * Fenced on the load the move committed (`expect`, refused as `changed` if anything loaded or wrote
     * here since) and on its transition token. Answers this store's load marker after the write, which
     * the move holds the target to from then on.
     */
    takeAttachmentTextPage(
      rows: readonly AttachmentTextCarryRow[],
      { first, expect, transitionFence }: { first: boolean; expect: LoadMarker; transitionFence?: number },
    ): Promise<DoReply<{ refused: 'changed' } | { taken: number; marker: LoadMarker }>> {
      return replyOf(() =>
        this.revision.transactionSync(() => {
          if (transitionFence !== undefined) this.admitTransitionFence(transitionFence);
          const now = this.loadMarker();
          if (now.loadStamp !== expect.loadStamp || now.revision !== expect.revision) return { refused: 'changed' as const };
          const taken = takeAttachmentTextPage(doSpineSql(this.sql), rows, first);
          return { taken, marker: this.loadMarker() };
        }),
      );
    }

    /**
     * #5260: `exportAttachmentTextPage` as the control plane's carry onto another script asks for it
     * (`/internal/attachment-text`), a method of its own so a supervisor can hold it to the control
     * plane's signature (`PLATFORM_SIGNED_SCOPE_CALLS`) without holding a move's own calls. A page is
     * at most `SCOPE_DUMP_PAGE_MAX_BYTES`, whatever is asked.
     */
    exportAttachmentTextPlatform(after: string | null, opts: { maxBytes?: number } = {}): Promise<DoReply<AttachmentTextCarryPage>> {
      const maxBytes = opts.maxBytes;
      return this.exportAttachmentTextPage(after, {
        maxBytes: maxBytes === undefined ? SCOPE_DUMP_PAGE_MAX_BYTES : Math.min(maxBytes, SCOPE_DUMP_PAGE_MAX_BYTES),
      });
    }

    /**
     * #5260: `takeAttachmentTextPage` as that carry takes a page: always verified against the digests,
     * and at most `ATTACHMENT_TEXT_TAKE_MAX_ROWS` rows (a page the export can serve is never more).
     */
    takeAttachmentTextPlatform(
      rows: readonly AttachmentTextCarryRow[],
      opts: { first: boolean; last: boolean; expect?: LoadMarker },
    ): Promise<DoReply<{ refused: 'changed' } | { taken: number; queued?: number; marker: LoadMarker }>> {
      return replyOf(() => {
        if (rows.length > ATTACHMENT_TEXT_TAKE_MAX_ROWS) {
          throw substratError('validation_failed', `a page of attachment text holds at most ${ATTACHMENT_TEXT_TAKE_MAX_ROWS} rows`);
        }
        return this.revision.transactionSync(() => {
          const now = this.loadMarker();
          const { expect } = opts;
          if (expect !== undefined && (now.loadStamp !== expect.loadStamp || now.revision !== expect.revision)) {
            return { refused: 'changed' as const };
          }
          const spine = doSpineSql(this.sql);
          const taken = takeAttachmentTextPage(spine, rows, opts.first, { verified: true });
          // What no carried row stood for is extracted here, as a load that carried nothing would; and a
          // row left pending whose run finished here meanwhile, which nothing else would extract again.
          const queued = opts.last ? reconcileAttachmentText(spine, ulid, new Date().toISOString(), { orphans: true }).queued : undefined;
          return { taken, ...(queued === undefined ? {} : { queued }), marker: this.loadMarker() };
        });
      });
    }

    /*
     * The older transfer routes' scope calls, each under a name of its own so a supervisor can hold
     * them to the control plane's signature (`PLATFORM_SIGNED_SCOPE_CALLS`) without holding the
     * facet move's calls, which use the plain names. Each does what its plain twin does.
     */

    exportDumpPagePlatform(
      cursor: string | null,
      opts: { stamp?: boolean; maxBytes?: number; capture?: string; sample?: ScopeDumpSample } = {},
    ): Promise<DoReply<ScopeDumpPage>> {
      return this.exportDumpPage(cursor, opts);
    }

    exportDumpChangesPlatform(
      copyId: string,
      seq: number,
      opts: { maxBytes?: number; sample?: ScopeDumpSample } = {},
    ): Promise<DoReply<ScopeDumpChanges>> {
      return this.exportDumpChanges(copyId, seq, opts);
    }

    stageDumpPagePlatform(stageId: string, seq: number, tables: ScopeDumpPageTable[]): Promise<DoReply<{ staged: boolean }>> {
      return this.stageDumpPage(stageId, seq, tables);
    }

    stageDumpChangesPlatform(stageId: string, seq: number, tables: ScopeDumpChange[]): Promise<DoReply<{ staged: boolean }>> {
      return this.stageDumpChanges(stageId, seq, tables);
    }

    commitStagedDumpCheckedPlatform(stageId: string, destScopeId: ScopeId, opts: ImportDumpOptions): Promise<CheckedLoad & { tables?: number }> {
      return this.commitStagedDumpChecked(stageId, destScopeId, opts);
    }

    commitStagedDumpJudgedPlatform(
      stageId: string,
      destScopeId: ScopeId,
      opts: Omit<ImportDumpOptions, 'roleRepair' | 'onRolesProjected'>,
      roleRepair: LoadRoleRepair,
    ): Promise<CheckedLoad & { tables?: number }> {
      return this.commitStagedDumpJudged(stageId, destScopeId, opts, roleRepair);
    }

    loadMarkerPlatform(): LoadMarker {
      return this.loadMarker();
    }

    wipeCarriedPlatform(
      scopeId: ScopeId,
      expectLoadStamp: string | null,
      carriedAway: CarriedAway,
      opts: { expectRevision?: string | null; protectIfChanged?: boolean; markCopy?: boolean } = {},
    ): Promise<boolean> {
      return this.wipeCarried(scopeId, expectLoadStamp, carriedAway, opts);
    }

    keptCopyPlatform(): KeptCopy | null {
      return this.keptCopy();
    }

    releaseKeptCopyPlatform(
      revision: string | null,
      markCopy?: boolean,
      loadStamp?: string | null,
    ): { released: true } | { refused: 'changed' | 'not-kept' } {
      return this.releaseKeptCopy(revision, markCopy, loadStamp);
    }

    discardStagedDumpPlatform(stageId: string): { discarded: boolean } {
      return this.discardStagedDump(stageId);
    }

    endDumpCapturePlatform(copyId: string): { ended: boolean } {
      return this.endDumpCapture(copyId);
    }

    /** `revokeTuple` as the platform's revoke of one entity grant asks for it (`/internal/entity-grants/revoke`). */
    revokeEntityGrantPlatform(subject: string, relation: string, object: string, at: string, writer?: TupleRoleWriter): Promise<boolean> {
      return this.revokeTuple(subject, relation, object, at, writer);
    }

    /** `revokeCapabilityAsPlatform` as the platform's revoke of one capability asks for it (`/internal/capabilities/revoke`). */
    revokeCapabilityPlatform(id: string, actor: PlatformActorId): Promise<CapabilityRecord | null> {
      return this.revokeCapabilityAsPlatform(id, actor);
    }

    /**
     * The platform's writes to one scope's bookkeeping, each under a name of its own so the supervisor
     * can hold it to the signed body (`PLATFORM_SIGNED_SCOPE_CALLS`): each does what its plain name does.
     */
    markCopyPlatform(): boolean {
      return this.markCopy();
    }

    clearCopyMarkPlatform(expect?: LoadMarker): 'cleared' | 'absent' | 'changed' {
      return this.clearCopyMark(expect);
    }

    markEventsDrainedPlatform(eventIds: readonly string[], at: string): Promise<number> {
      return this.markEventsDrained(eventIds, at);
    }

    redrainEventsPlatform(drainedBefore: string): Promise<number> {
      return this.redrainEvents(drainedBefore);
    }

    retryPlatformRequestPlatform(id: string): boolean {
      return this.retryPlatformRequest(id);
    }

    retryExecutorDeliveryPlatform(eventId: string, deliveryId: string): boolean {
      return this.retryExecutorDelivery(eventId, deliveryId);
    }

    settlePlatformRequestPlatform(
      id: string,
      status: 'pending' | 'done' | 'failed',
      result: string | null,
      lastError: string | null,
      lastFailure: string | null = null,
    ): void {
      return this.settlePlatformRequest(id, status, result, lastError, lastFailure);
    }

    settlePlatformRequestWithEventPlatform(
      tenantId: TenantId,
      scopeId: ScopeId,
      id: PlatformRequestId,
      outcome: PlatformRequestSettle,
    ): Promise<void> {
      return this.settlePlatformRequestWithEvent(tenantId, scopeId, id, outcome);
    }

    writeConnectionKeyPlatform(subject: string, relation: string, object: string, expiresAt: string | null): Promise<DoReply<null>> {
      return this.writeConnectionKey(subject, relation, object, expiresAt);
    }

    revokeConnectionKeyPlatform(subject: string, relation: string, at: string): Promise<boolean> {
      return this.revokeConnectionKey(subject, relation, at);
    }

    importCursorMovePlatform(input: ImportCursorMoveAt & { now: number }): Promise<ImportCursorMoved> {
      return this.importCursorMove(input);
    }

    /** The platform's reads of one scope (`PLATFORM_READ_TWINS`): each does what its plain twin does. */
    readSubjectPlatform(subjectId: string, page?: SubjectReadRequest): Promise<SubjectReadPage | { failure: WireFailure }> {
      return this.readSubject(subjectId, page);
    }

    introspectTablesIfHeldPlatform(): Promise<ScopeTable[] | null> {
      return this.introspectTablesIfHeld();
    }

    introspectTableIfHeldPlatform(table: string, limit: number, offset: number): Promise<DoReply<ScopeTablePage> | null> {
      return this.introspectTableIfHeld(table, limit, offset);
    }

    introspectQueryIfHeldPlatform(sql: string, params?: ScopeQueryParams): Promise<DoReply<ScopeQueryResult> | null> {
      return params === undefined ? this.introspectQueryIfHeld(sql) : this.introspectQueryIfHeld(sql, params);
    }

    entityHistoryIfHeldPlatform(input: { entityType: string; entityId: string; limit?: number; cursor?: string }): Promise<Page<HistoryEntry> | null> {
      return this.entityHistoryIfHeld(input);
    }

    appliedMigrationsIfHeldPlatform(): ReturnType<ScopeDO['appliedMigrationsIfHeld']> {
      return this.appliedMigrationsIfHeld();
    }

    databaseSizeIfHeldPlatform(): Promise<number | null> {
      return this.databaseSizeIfHeld();
    }

    migrationBookmarksIfHeldPlatform(): ReturnType<ScopeDO['migrationBookmarksIfHeld']> {
      return this.migrationBookmarksIfHeld();
    }

    eventEffectsIfHeldPlatform(input: { eventId: EventId; maxNodes?: number }): Promise<EffectsTree | null> {
      return this.eventEffectsIfHeld(input);
    }

    deadLettersIfHeldPlatform(input: { limit?: number; cursor?: string }): Promise<Page<DeadLetter> | null> {
      return this.deadLettersIfHeld(input);
    }

    undrainedEventsReadIfHeldPlatform(limit: number, offset?: number): Promise<UndrainedRead | null> {
      return this.undrainedEventsReadIfHeld(limit, offset);
    }

    invocationEventsIfHeldPlatform(input: { invocationId: string; limit?: number }): Promise<InvocationEvents | null> {
      return this.invocationEventsIfHeld(input);
    }

    eventCauseIfHeldPlatform(input: { eventId: EventId; maxDepth?: number }): Promise<CauseChain | null> {
      return this.eventCauseIfHeld(input);
    }

    facetEventsIfHeldPlatform(input: EventFacetInput): Promise<EventFacetResult | null> {
      return this.facetEventsIfHeld(input);
    }

    lifecycleFlowIfHeldPlatform(input: LifecycleFlowInput): Promise<LifecycleFlowResult | null> {
      return this.lifecycleFlowIfHeld(input);
    }

    operationSeriesIfHeldPlatform(input: OperationSeriesInput): Promise<OperationSeriesResult | null> {
      return this.operationSeriesIfHeld(input);
    }

    /** `revokeScopeRolesBoundedFor` as the platform's member removal asks for it (`/internal/members/remove`). */
    revokeScopeRolesBoundedPlatform(
      tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId, writer?: ScopeRoleWriter,
    ): Promise<{ coverage: Coverage; revoked: string[] }> {
      return this.revokeScopeRolesBoundedFor(tenantId, scopeId, caller, principal, writer);
    }

    /** `changeScopeRoleBoundedFor` as the platform's member role move asks for it (`/internal/members/role`). */
    changeScopeRoleBoundedPlatform(
      tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId, from: string, to: string, writer?: ScopeRoleWriter,
    ): Promise<Coverage | 'not-held' | 'unknown-to' | { refused: string }> {
      return this.changeScopeRoleBoundedFor(tenantId, scopeId, caller, principal, from, to, writer);
    }

    /** `revokeTuple` as the platform's take-back of one role seat asks for it (`/internal/role-seats/take-back`). */
    revokeScopeRolePlatform(subject: string, relation: string, object: string, at: string, writer?: TupleRoleWriter): Promise<boolean> {
      return this.revokeTuple(subject, relation, object, at, writer);
    }

    /** `switchSystemSchedules` as the platform's schedule switch asks for it (`/internal/system-switch`). */
    switchSystemSchedulesPlatform(
      moduleId: string,
      scopeId: string,
      to: 'on' | 'off',
      at: string,
      tenantHeld = false,
      fence?: string,
    ): Promise<SwitchOutcome & { instance: string }> {
      return this.switchSystemSchedules(moduleId, scopeId, to, at, tenantHeld, fence);
    }

    /** `systemGrantsStatus` as the platform's status read asks for it (`/internal/system-grants`). */
    systemGrantsStatusPlatform(): Promise<SystemGrantsEntry[]> {
      return this.systemGrantsStatus();
    }

    /** `peerGrantsStatus` as the platform's status read asks for it (`/internal/peer-grants`). */
    peerGrantsStatusPlatform(): Promise<PeerGrantsRow[]> {
      return this.peerGrantsStatus();
    }

    /** The record of the class is the object form's: a facet's storage holds no other class. */
    private assertObjectForm(door: string): void {
      if (runtime !== 'object') {
        throw new Error(`scope: '${door}' is the object form's door; a facet keeps no record of which class serves its scope`);
      }
    }

    /**
     * Which class serves this scope, in an app that runs both (`scope-facet-move.ts`): the record in
     * this object's key-value storage, which no load drops. With none, a tombstone a move to the
     * supervisor wrote answers for it (the moment between the wipe and the record's write), and
     * anything else is this object. A reaped store (`destroyStorage`) is this object's and has no meta
     * table, so a delete retried on it, signed, reaches the delete again rather than a missing table.
     */
    async scopeClassHere(): Promise<ScopeClass> {
      this.assertObjectForm('scopeClassHere');
      const record = await this.ctx.storage.get<ScopeClassRecord>(SCOPE_CLASS_KEY);
      if (record?.class === 'supervised') return 'supervised';
      if (await this.isReaped()) return 'object';
      const away = this.metaValue(CARRIED_AWAY_KEY);
      return away !== null && (JSON.parse(away) as CarriedAway).to === classMoveTarget('supervised') ? 'supervised' : 'object';
    }

    /**
     * One call, run only if this object serves the scope (`servingScopeStub`): the record is read and
     * the method run in one request, so a scope the object form serves costs what it costs an app that
     * runs no other class. Listed RPC methods only.
     */
    async serveCall(method: string, args: unknown[]): Promise<ServedCall> {
      this.assertObjectForm('serveCall');
      if (!SCOPE_RPC.has(method) || NOT_SERVED.has(method)) throw new Error(`scope: no method '${String(method)}' to serve`);
      return this.#throughDoor(() => this.#serveCallHere(method, args));
    }

    /** `serveCall` past the door: the record read, then the method run here or the caller sent on. */
    async #serveCallHere(method: string, args: unknown[]): Promise<ServedCall> {
      if ((await this.scopeClassHere()) === 'supervised') {
        // An erasure or a deletion reaches a copy a rollback left here first, or is refused before the
        // facet runs it (`servingScopeStub` never sends either under a moved hint).
        if (method === 'redactSubject' || method === 'destroyStorage') {
          try {
            await this.reachObjectCopy(method === 'redactSubject' ? 'an erasure' : 'a deletion');
          } catch (err) {
            if (method === 'redactSubject') return { served: { failure: toWireFailure(err) } };
            throw err;
          }
        }
        // Reaching the copy may have moved the route back here (the facet was sealed toward this copy).
        if ((await this.scopeClassHere()) === 'supervised') {
          const under = (await this.ctx.storage.get<ScopeClassRecord>(SCOPE_CLASS_KEY))?.under;
          return { moved: true, ...(under !== undefined ? { under } : {}) };
        }
      }
      return { served: await (this as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!(...args) };
    }

    /**
     * #3466, Track B row 25: `serveCall` as a supervisor's `serveSigned` is called, with the control
     * plane's proof of the door call beside it. The object form checks no proof (the supervisor holds
     * the control plane's calls to one; an object is not Track B's), so it serves the call as
     * `serveCall` does.
     */
    async serveSigned(method: string, args: unknown[], _routedUnder: number | null, proof: unknown): Promise<ServedCall> {
      this.assertObjectForm('serveSigned');
      if (!SCOPE_RPC.has(method) || NOT_SERVED.has(method)) throw new Error(`scope: no method '${String(method)}' to serve`);
      return this.#throughDoor(async () => {
        // A held restore's dump travels in the proof's body alone (`SIGNED_DUMP_METHODS`); read it back
        // only where this object serves the call, so a moved scope's answer costs no parse.
        if ((await this.scopeClassHere()) === 'supervised') return this.#serveCallHere(method, args);
        return this.#serveCallHere(method, argsWithSignedTables(method, args, proof));
      });
    }

    /**
     * Track B, a busy scope's move (`FACET_MOVE_CALL_HOLD_MS`): hold the calls at this object's door for at
     * most `ms` (capped at `FACET_MOVE_CALL_HOLD_MAX_MS`). The bound counts from this call, not from when
     * the calls already inside have finished: the door shuts at once, the answer waits for those calls,
     * and the time they take comes out of the same bound (the move's own `holdUntil` counts from the same
     * moment). The hold ends at the bound by itself, whoever began it, so a move that stops holding it
     * delays no call longer. `held: false` when another hold is on, or the calls inside outlasted the
     * bound. Never
     * through `serveCall`, which would wait on its own hold: the move calls the object form directly.
     */
    async holdCalls(holdId: string, ms: number): Promise<{ held: boolean }> {
      this.assertObjectForm('holdCalls');
      return this.#door.hold(holdId, ms);
    }

    /** End the hold `holdId` began (`holdCalls`), letting the calls it held run. */
    async releaseCalls(holdId: string): Promise<{ released: boolean }> {
      this.assertObjectForm('releaseCalls');
      return this.#door.release(holdId);
    }

    /** Who moved the route last: a wake's move is kept for the state read, the platform's call clears it. */
    private noteRouteMoved(to: ScopeClass, by: 'wake' | undefined): void {
      const kv = this.ctx.storage.kv;
      if (by === 'wake') kv.put(FACET_ROUTE_BY_WAKE_KEY, { to, at: new Date().toISOString(), by } satisfies FacetRouteByWake);
      else kv.delete(FACET_ROUTE_BY_WAKE_KEY);
    }

    /**
     * Why the route may not move back to this store, or null: only to a whole store, never to a tombstone or
     * an empty object, never to a copy still loading, and never to another load than the facet's seal handed
     * the scope to. Such a copy is not the scope, and the facet keeps refusing calls until a rollback lands
     * the right one. Reads only, for the route and for the state read alike.
     */
    private routeBackRefusal(sealedLoad?: LoadMarker): 'no-rows' | 'loading' | 'other-load' | null {
      if (this.loadInPieces) return 'loading';
      if (this.metaValue(CARRIED_AWAY_KEY) !== null || this.provisionedFor() === null) return 'no-rows';
      if (sealedLoad) {
        const here = this.loadMarker();
        if (here.loadStamp !== sealedLoad.loadStamp || here.revision !== sealedLoad.revision) return 'other-load';
      }
      return null;
    }

    /**
     * Move the route (`scope-facet-move.ts`). `supervised` only once this store is a move's sealed
     * tombstone, so the route never leaves rows behind it; `object` only where this store holds the
     * scope (a rollback's load landed here), never over a tombstone, so it never routes to one.
     */
    async setScopeClassHere(
      to: ScopeClass,
      /** The transition claim's fencing token: a superseded attempt's route is refused. */
      fence?: number,
      /** `object`: the load the facet's tombstone names (`CarriedAway.loaded`). The route moves back only to
       *  that load; to any other it is refused `other-load`. A tombstone that names none (one a release before
       *  it wrote) leaves the whole store here as the only check. */
      sealedLoad?: LoadMarker,
      /** `wake`: the scope's own wake moves the route, and it is recorded for the state read. Else the
       *  platform's call moves it, which the admin log records, and an older record is cleared. */
      by?: 'wake',
    ): Promise<{ class: ScopeClass } | { refused: RouteBackRefusal }> {
      this.assertObjectForm('setScopeClassHere');
      if (fence !== undefined && fence < (this.ctx.storage.kv.get<number>(SCOPE_TRANSITION_ISSUED_KEY) ?? 0)) {
        return { refused: 'superseded' };
      }
      const away = this.metaValue(CARRIED_AWAY_KEY);
      if (to === 'supervised') {
        const record = await this.ctx.storage.get<ScopeClassRecord>(SCOPE_CLASS_KEY);
        if (record?.class !== 'supervised') {
          if (away === null || (JSON.parse(away) as CarriedAway).to !== classMoveTarget('supervised')) return { refused: 'not-sealed' };
        }
        await this.recordSupervised();
        this.noteRouteMoved('supervised', by);
        return { class: 'supervised' };
      }
      const refused = this.routeBackRefusal(sealedLoad);
      if (refused) return { refused };
      // A stage another run left beside the whole store holds rows nothing will load.
      const stage = this.stageHead();
      if (stage) this.discardStagedDump(stage.stageId);
      await this.ctx.storage.delete(SCOPE_CLASS_KEY);
      // The rollback's copy is the scope's now: no copy left unserved here, and nothing to continue.
      this.ctx.storage.kv.delete(OBJECT_COPY_KEY);
      this.ctx.storage.kv.delete(FACET_ROLLBACK_KEY);
      this.noteRouteMoved('object', by);
      // A rollback registered to run on this scope's wakes is done, whoever moved the route.
      this.ctx.storage.kv.delete(FACET_ROLLBACK_REQUEST_KEY);
      // The alarm does nothing here while a facet serves the scope: now its work is this object's again.
      await this.armAlarmBy(Date.now());
      return { class: 'object' };
    }

    /**
     * Serve a scope nobody holds yet from the facet (`newScopes: 'supervised'` on the host), asked
     * before its first provision or load writes anything. This object is sealed as a move seals it and
     * the record written, so the scope is from then on a moved one in every respect: routed by the
     * record, rolled back the same way, and refused, never served empty, by a release that runs the
     * object form alone. An object that holds anything of a scope (a receipt, roles, rows, a carry's
     * tombstone, a reap's) keeps it: the answer is then who serves it, and nothing is written.
     */
    async beginSupervisedHere(): Promise<{ class: ScopeClass }> {
      this.assertObjectForm('beginSupervisedHere');
      if (await this.isReaped()) return { class: 'object' };
      // Sealed already: by a move, by an earlier call of this one, or by a carry to another script.
      if (this.carriedAwayCopy || (await this.scopeClassHere()) === 'supervised') return { class: await this.scopeClassHere() };
      // From here to the seal nothing awaits, so no other call writes between the check and the seal.
      if (this.provisionedFor() !== null || this.holdsRoles() || this.holdsData()) return { class: 'object' };
      this.sql.exec(
        'INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES (?, ?)',
        CARRIED_AWAY_KEY,
        JSON.stringify({ to: classMoveTarget('supervised'), at: new Date().toISOString() } satisfies CarriedAway),
      );
      this.carriedAwayCopy = true;
      await this.recordSupervised();
      return { class: 'supervised' };
    }

    /**
     * Record that the facet serves this scope: the record written (once), the move this scope's wake
     * still owed settled, and the live reads held here closed. A live read held here would hear nothing
     * again, whoever moved the scope: closed, so its client reconnects through the route. Again on a
     * repeat, which finds none or a straggler. Only past a move's seal (its callers check).
     */
    private async recordSupervised(): Promise<void> {
      const record = await this.ctx.storage.get<ScopeClassRecord>(SCOPE_CLASS_KEY);
      if (record?.class !== 'supervised') {
        await this.ctx.storage.put(SCOPE_CLASS_KEY, {
          class: 'supervised',
          since: new Date().toISOString(),
          under: this.admittedTransitionFence(),
        } satisfies ScopeClassRecord);
        await this.ctx.storage.delete(FACET_MOVE_KEY);
      }
      // The facet serves the scope now: its rows are the scope's, no copy left behind.
      this.ctx.storage.kv.delete(FACET_COPY_KEY);
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(1012, 'the scope moved; reconnect');
        } catch {
          // Already closing.
        }
      }
    }

    /**
     * Claim the one transition under way on this scope (`ScopeTransitionClaim`), or renew the claim
     * `id` already holds. A forward move (`to: 'supervised'`) only while the record names this object,
     * a rollback only while it names the supervisor: a side that is not serving is never copied over
     * one that is. Read and written in one turn of this object, so two claims never both win.
     */
    async claimScopeTransition(
      id: string,
      to: ScopeClass,
      ttlMs: number = SCOPE_TRANSITION_LEASE_MS,
      /** `wake`: the claim of a wake running a rollback by wakes (`ScopeTransitionClaim.wake`). `preempt`: take
       *  the scope from such a wake's live claim at once, with the next token; any other live claim still refuses. */
      opts: { wake?: boolean; preempt?: boolean } = {},
    ): Promise<{ claimed: true; fence: number } | { refused: 'held' | 'not-serving' }> {
      this.assertObjectForm('claimScopeTransition');
      const held = await this.ctx.storage.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY);
      if (held && held.id !== id && held.until > Date.now() && !(opts.preempt && held.wake)) return { refused: 'held' };
      const record = await this.ctx.storage.get<ScopeClassRecord>(SCOPE_CLASS_KEY);
      // A forward move only while no record names the facet: a move sealed and not yet recorded is
      // admitted, and finds its own seal. A rollback while the facet serves, by its record or by a
      // move's sealed tombstone the record has not caught up with (the route reads both).
      const refused = to === 'supervised' ? record?.class === 'supervised' : (await this.scopeClassHere()) !== 'supervised';
      if (refused) return { refused: 'not-serving' };
      // A rollback admitted past a move's seal that was never recorded: the seal is all that routes to
      // the facet, and the rollback's own load into this object replaces it. The record is written
      // first, so the route stays on the facet until the rollback moves it back itself.
      if (to === 'object' && record?.class !== 'supervised') await this.recordSupervised();
      // A renewal keeps its token; a new claim, a lapsed one's successor included, takes the next.
      // The token is what fences the attempt's load, tombstone and route (`transitionFence`), so one
      // that resumes after its lease was taken over cannot write over what a later claim did.
      const kv = this.ctx.storage.kv;
      let fence: number;
      if (held?.id === id && typeof held.fence === 'number') fence = held.fence;
      else {
        fence = (kv.get<number>(SCOPE_TRANSITION_ISSUED_KEY) ?? 0) + 1;
        kv.put(SCOPE_TRANSITION_ISSUED_KEY, fence);
      }
      await this.ctx.storage.put(SCOPE_TRANSITION_KEY, { id, to, until: Date.now() + ttlMs, fence, ...(opts.wake ? { wake: true as const } : {}) } satisfies ScopeTransitionClaim);
      return { claimed: true, fence };
    }

    /**
     * Finish a move whose seal committed and whose record did not (its run stopped between the two):
     * under a fresh transition claim, the record is written, the owed move settled and the live reads
     * held here closed, as the move itself would have. A claim another transition holds leaves it to
     * that one; the route reads the seal meanwhile, and the wake comes back after a backoff.
     */
    private async recordSealedMove(): Promise<void> {
      const record = await this.ctx.storage.get<ScopeClassRecord>(SCOPE_CLASS_KEY);
      if (record?.class === 'supervised') return;
      const claim = ulid();
      const claimed = await this.claimScopeTransition(claim, 'supervised');
      if ('refused' in claimed) {
        if (claimed.refused === 'held') await this.armAlarmBy(Date.now() + facetMoveBackoffMs(1));
        return;
      }
      try {
        await this.setScopeClassHere('supervised', claimed.fence, undefined, 'wake');
      } finally {
        await this.releaseScopeTransition(claim);
      }
    }

    /**
     * Run a rollback registered on this scope (`FACET_ROLLBACK_REQUEST_KEY`) for one wake's budget, as a
     * move's wake runs a move: under a claim leased for the wake (marked `wake`, so a withdrawal, an erasure
     * and a deletion take it at once), the facet fenced on its token before anything else touches it, the
     * copy paused at the budget and continued by the next wake from where it was recorded
     * (`FACET_ROLLBACK_KEY`), the route moved back after the facet's seal. A try that fails is counted, and
     * the next waits out the move's backoff; after as many failed tries that copied as a move may, it stops
     * by itself. A request whose move is no longer the one the record names is void and dropped.
     */
    private async facetRollbackOnWake(): Promise<void> {
      const { storage } = this.ctx;
      const request = storage.kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY);
      if (!request || request.stopped) return;
      const target = this.env.SCOPE_SUPERVISED;
      if (!target || !this.rollbackRequestCurrent(request, await storage.get<ScopeClassRecord>(SCOPE_CLASS_KEY))) {
        this.dropRollbackRequest(request);
        return;
      }
      const dueAt = facetRollbackDueAt(request);
      if (Date.now() < dueAt) {
        await this.armAlarmBy(dueAt);
        return;
      }
      const scope = request.scopeId as ScopeId;
      const facet = target.get(target.idFromName(scope)) as unknown as FacetMoveSide & RollbackFacet;
      const claim = ulid();
      const leaseMs = facetMoveWakeLeaseMs(facetMoveWake);
      const claimed = await this.claimScopeTransition(claim, 'object', leaseMs, { wake: true });
      if ('refused' in claimed) {
        if (claimed.refused === 'not-serving') this.dropRollbackRequest(request);
        else await this.armAlarmBy(Date.now() + facetMoveBackoffMs(request.attempts + 1));
        return;
      }
      const fence = claimed.fence;
      const copyUntil = Date.now() + facetMoveWake.budgetMs;
      let copied = false;
      let wipe = false;
      try {
        // Decided in the facet: sealed toward this object already (the route is all that is left), or
        // fenced, so no holder whose lease lapsed can seal it after this one.
        const fenced = await facet.fenceRollback(fence);
        if ('refused' in fenced) throw new FacetMoveClaimLost();
        let routedBack = false;
        const routeBack = async (): Promise<void> => {
          // Only to the load the facet's seal names; moved by this scope's own wake, so the move state shows it.
          const sealedLoad = unwrapReply(await facet.moveCheck()).carriedAwayLoaded;
          const routed = await this.setScopeClassHere('object', fence, sealedLoad, 'wake');
          if ('refused' in routed) throw new FacetMoveError(`the facet was sealed but the route did not move back (${routed.refused}): ${ROUTE_BACK_STATE[routed.refused]}`);
          routedBack = true;
        };
        if ('fenced' in fenced) {
          const tenantId = (await facet.sweepFenceFacts()).tenant as TenantId | null;
          if (!tenantId) throw new FacetMoveError(`scope ${scope}'s facet has no provision receipt; nothing was rolled back`);
          // Taken up under this claim, counted as one more run from where the last wake stopped.
          const resume = await this.facetRollbackCopy(fence);
          copied = resume !== null;
          if (resume && stalledOut(resume)) {
            throw new FacetMoveError(
              `the rollback was continued ${FACET_MOVE_MAX_STALLS} times from the same point of its copy and got no further ` +
                `(after ${resume.pages} pages${resume.loading ? `, ${resume.loading} load steps` : ''}); its copy in the object form ` +
                'is wiped and the facet still serves the scope',
            );
          }
          await copyAndSeal({
            scopeId: scope,
            tenantId,
            from: facet,
            // The target is this object: its stage and its load, run in place, each step in a turn of its
            // own as a call from outside would be (`inOwnTurn`).
            to: inOwnTurn(this as unknown as FacetMoveSide),
            toClass: 'object',
            fence,
            keepCopying: () => Date.now() < copyUntil,
            // A wake never pauses while it holds the scope's calls (`copyAndSeal`'s boundary): they wait at
            // most the hold's bound, and the hold ends with the run.
            holdCallsMs: facetMoveWake.holdCallsMs ?? FACET_MOVE_CALL_HOLD_MS,
            afterSeal: routeBack,
            beforeAttempt: async () => {
              if (!this.rollbackWakeHolds(claim, request)) throw new FacetMoveClaimLost();
              if ('refused' in (await this.claimScopeTransition(claim, 'object', leaseMs, { wake: true }))) throw new FacetMoveClaimLost();
            },
            onProgress: async (copy) => {
              if (copy.pages > 0) copied = true;
              if (!this.rollbackWakeHolds(claim, request) || 'refused' in (await this.noteFacetRollback(fence, copy))) throw new FacetMoveClaimLost();
            },
            ...(resume ? { resume } : {}),
            ...(facetMoveWake.maxBytes !== undefined ? { maxBytes: facetMoveWake.maxBytes } : {}),
            // An error that says nothing about the copy keeps it, for the next wake to continue.
            keepOnError: (err) => !definiteMoveFailure(err),
          });
        }
        if (!routedBack) await routeBack();
      } catch (err) {
        if (err instanceof FacetMovePaused) {
          // Not a failure: recorded at the boundary it paused at; the next wake, armed now, goes on from there.
          if (this.rollbackWakeHolds(claim, request)) await this.armAlarmBy(Date.now());
          return;
        }
        // A wake that lost the scope (withdrawn, or an erasure or a deletion took it) records nothing: what
        // took the scope decides what follows.
        if (err instanceof FacetMoveClaimLost || !this.rollbackWakeHolds(claim, request)) return;
        const attempts = request.attempts + 1;
        const copiedTries = (request.copiedTries ?? 0) + (copied ? 1 : 0);
        const lastError = err instanceof Error ? err.message : String(err);
        const stop = copiedTries >= FACET_MOVE_MAX_COPIED_TRIES;
        const stopped: FacetMoveStopped | undefined = stop
          ? await this.facetRollbackStopped(facet, facetMoveTriesDetail(copiedTries, lastError))
          : undefined;
        const recorded = storage.transactionSync(() => {
          if (!this.rollbackWakeHolds(claim, request)) return false;
          storage.kv.put(FACET_ROLLBACK_REQUEST_KEY, {
            ...request,
            attempts,
            lastError,
            lastTriedAt: new Date().toISOString(),
            ...(copiedTries > 0 ? { copiedTries } : {}),
            ...(stopped ? { stopped } : {}),
          } satisfies FacetRollbackRequest);
          return true;
        });
        if (recorded && !stop) await this.armAlarmBy(Date.now() + facetMoveBackoffMs(attempts));
        // A copy that cannot be continued serves nothing and holds the scope's rows: wiped below, never one
        // the facet is sealed toward (`wipeObjectCopy` decides that in the facet).
        wipe = recorded && (stop || definiteMoveFailure(err));
      } finally {
        await this.releaseScopeTransition(claim);
        if (wipe) await this.wipeObjectCopy().catch(() => undefined);
      }
    }

    /** Whether a rollback request still undoes the move the class record names (`FacetRollbackRequest.move`). */
    private rollbackRequestCurrent(request: FacetRollbackRequest, record: ScopeClassRecord | undefined): boolean {
      return record?.class === 'supervised' && record.since === request.move?.since && (record.under ?? null) === (request.move?.under ?? null);
    }

    /** Drop the rollback request `request`, only if it is still the one stored. */
    private dropRollbackRequest(request: FacetRollbackRequest): void {
      const { storage } = this.ctx;
      storage.transactionSync(() => {
        if (storage.kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY)?.requestedAt === request.requestedAt) {
          storage.kv.delete(FACET_ROLLBACK_REQUEST_KEY);
        }
      });
    }

    /** Whether the rollback wake that claimed `claim` for `request` still holds both. */
    private rollbackWakeHolds(claim: string, request: FacetRollbackRequest): boolean {
      const { kv } = this.ctx.storage;
      return (
        kv.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY)?.id === claim &&
        kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY)?.requestedAt === request.requestedAt
      );
    }

    /** Why a rollback by wakes stopped by itself, with the rows and size of the facet it would copy. */
    private async facetRollbackStopped(facet: FacetMoveSide & RollbackFacet, detail: string): Promise<FacetMoveStopped> {
      const rows = await facet.moveCheck().then((r) => unwrapReply(r).tables.reduce((n, t) => n + t.rows, 0), () => 0);
      const bytes = await facet.databaseSize().catch(() => 0);
      return { at: new Date().toISOString(), reason: 'tries', detail, rows, bytes };
    }

    /**
     * Finish a rollback whose facet's seal committed and whose route did not (its run stopped between the
     * two): the record still names the facet, which is sealed and serves nothing, so until the route moves
     * back every call is refused. Only where a rollback's copy is marked here (`OBJECT_COPY_KEY`) and this
     * store holds a whole load (no load part done, no tombstone), and only once the facet answers that it is
     * sealed toward this object and, where its tombstone names the load, toward this load: then this copy is
     * the scope (no wipe touches it, and nothing writes the facet after its seal), and the route moves back
     * under a fresh rollback claim, as the rollback itself would have, dropping a stage left beside it. A claim another transition holds leaves it to that one, and this wake comes back
     * when its lease runs out. Asked on every wake of a moved scope's object form, which nothing arms but
     * this scope's own work, so a scope not mid-rollback pays one key read.
     */
    private async routeSealedRollback(): Promise<void> {
      const kv = this.ctx.storage.kv;
      const scopeId = kv.get<string>(OBJECT_COPY_KEY);
      const target = this.env.SCOPE_SUPERVISED;
      if (!scopeId || !target) return;
      if (this.carriedAwayCopy || this.loadInPieces) return;
      const facet = target.get(target.idFromName(scopeId)) as unknown as FacetMoveSide;
      const sealed = unwrapReply(await facet.moveCheck());
      if (sealed.carriedAwayTo !== classMoveTarget('object')) {
        // Not sealed yet: a rollback still holding its claim may seal it, so come back when its lease ends.
        // With none, nothing is left to finish here: the platform's next rollback continues the copy.
        const held = await this.ctx.storage.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY);
        if (held?.to === 'object' && held.until > Date.now()) await this.armAlarmBy(held.until);
        return;
      }
      const claim = ulid();
      const claimed = await this.claimScopeTransition(claim, 'object');
      if ('refused' in claimed) {
        const held = await this.ctx.storage.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY);
        if (claimed.refused === 'held' && held) await this.armAlarmBy(held.until);
        return;
      }
      try {
        // Only to the load the facet's seal names; to any other copy it is refused, and the scope waits for a person.
        await this.setScopeClassHere('object', claimed.fence, sealed.carriedAwayLoaded, 'wake');
      } finally {
        await this.releaseScopeTransition(claim);
      }
    }

    /** Track B: this scope's unfinished work as key-value storage holds it, for a move to carry. Reads only. */
    async scopeWorkState(): Promise<ScopeWorkState> {
      const { storage } = this.ctx;
      return {
        deliveryMode: (await storage.get<DeliveryModeState>(DELIVERY_MODE_KEY)) ?? null,
        handoff: (await storage.get<HandoffState>(DELIVERY_HANDOFF_KEY)) ?? null,
        wake: (await storage.get<ScopeWakeState>(SCOPE_WAKE_KEY)) ?? null,
        dueAlarm: (await storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null,
      };
    }

    /**
     * Track B: hold the source's unfinished work as this scope's own, replacing whatever an earlier
     * stay left here, and wake for it. On a move's target, after its load and before the source is
     * sealed; refused under a superseded attempt's token, as its load is. Until the route moves the
     * wake finds nothing to do that the source is not asked for too: every drain is asked of the
     * control plane, which reads the route, and the broker drops a message it already holds.
     */
    async takeScopeWorkState(state: ScopeWorkState, fence?: number): Promise<{ taken: true } | { refused: 'superseded' }> {
      const { storage } = this.ctx;
      if (fence !== undefined) {
        try {
          this.admitTransitionFence(fence);
        } catch {
          return { refused: 'superseded' };
        }
      }
      const entries: [string, unknown][] = [
        [DELIVERY_MODE_KEY, state.deliveryMode],
        [DELIVERY_HANDOFF_KEY, state.handoff],
        [SCOPE_WAKE_KEY, state.wake],
        [PURGE_ALARM_KEY, state.dueAlarm],
      ];
      storage.transactionSync(() => {
        for (const [key, value] of entries) {
          if (value === null) storage.kv.delete(key);
          else storage.kv.put(key, value);
        }
      });
      this.noteDeliveryMode(state.deliveryMode);
      if (entries.some(([, value]) => value !== null)) await this.armAlarmBy(Date.now());
      return { taken: true };
    }

    /**
     * Admit a scope class move's load or tombstone under its fencing token, inside that write's
     * transaction: refused when a later claim was issued here (the object form) or has written here
     * (either class), so a superseded attempt writes nothing. Records the highest token admitted.
     */
    private admitTransitionFence(fence: number): void {
      const kv = this.ctx.storage.kv;
      const seen = this.admittedTransitionFence();
      if (fence < Math.max(seen, kv.get<number>(SCOPE_TRANSITION_ISSUED_KEY) ?? 0)) {
        const superseded = substratError('precondition_failed', SUPERSEDED_TRANSITION_REFUSAL);
        fenceRefusals.add(superseded);
        throw superseded;
      }
      if (fence > seen) kv.put(SCOPE_TRANSITION_FENCE_KEY, fence);
    }

    /** The highest token a move's load or seal was admitted under in this store; 0 where none was. */
    private admittedTransitionFence(): number {
      return this.ctx.storage.kv.get<number>(SCOPE_TRANSITION_FENCE_KEY) ?? 0;
    }

    /** Release the transition claim `id`, once its route is written or it gave up. Another's stays. */
    async releaseScopeTransition(id: string): Promise<{ released: boolean }> {
      this.assertObjectForm('releaseScopeTransition');
      const held = await this.ctx.storage.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY);
      if (held?.id !== id) return { released: false };
      await this.ctx.storage.delete(SCOPE_TRANSITION_KEY);
      return { released: true };
    }

    /**
     * Write a move's registration from the wake running it, only while that wake still holds the
     * scope's transition claim `claim` and the registration it started from (`from`) is still the one
     * stored: checked and written in one transaction. False when either is gone (a withdrawal took the
     * registration and the lapsed claim, or another transition holds the scope): the wake then stops
     * and writes nothing, so a withdrawal it meets after its lease stands.
     */
    private putWakeRegistration(claim: string, from: FacetMoveRegistration, next: FacetMoveRegistration): boolean {
      const { storage } = this.ctx;
      return storage.transactionSync(() => {
        if (!this.wakeHolds(claim, from)) return false;
        storage.kv.put(FACET_MOVE_KEY, next);
        return true;
      });
    }

    /** The storage a move's target may hold, bytes (`FacetMoveWakeOptions.objectLimitBytes`). */
    private facetMoveObjectLimit(): number {
      return facetMoveWake.objectLimitBytes ?? FACET_MOVE_OBJECT_LIMIT_BYTES;
    }

    /** Why a move stops by itself, with the rows a move of this scope copies and its size now. */
    private async facetMoveStopped(reason: FacetMoveStopped['reason'], detail: string): Promise<FacetMoveStopped> {
      const rows = unwrapReply(await this.moveCheck()).tables.reduce((n, t) => n + t.rows, 0);
      return { at: new Date().toISOString(), reason, detail, rows, bytes: this.databaseSize() };
    }

    /** Whether the wake that claimed `claim` for the registration `from` still holds both. */
    private wakeHolds(claim: string, from: FacetMoveRegistration): boolean {
      const { kv } = this.ctx.storage;
      const current = kv.get<FacetMoveRegistration>(FACET_MOVE_KEY);
      return kv.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY)?.id === claim && current?.requestedAt === from.requestedAt && current.scopeId === from.scopeId;
    }

    /**
     * Register a move of this scope into a facet, run by its own wake (K-69: register once, perform
     * when the scope wakes). Arms the alarm now. Inert unless `SUBSTRAT_SCOPE_FACET_MOVE=on` with the
     * supervisor class bound; idempotent.
     */
    async requestFacetMove(scopeId: string): Promise<FacetMoveRequestAnswer> {
      this.assertObjectForm('requestFacetMove');
      if (!this.facetMoveTarget()) return { refused: 'switched-off' };
      if (this.carriedAwayCopy || (await this.scopeClassHere()) === 'supervised') return { refused: 'moved' };
      if (!this.provisionedFor()) return { refused: 'not-provisioned' };
      // Judged before anything is written: a target that would not fit is refused at the object limit
      // after it has written up to it, and tried again after every backoff.
      const tooLarge = facetMoveSizeRefusal(this.databaseSize(), this.facetMoveObjectLimit());
      if (tooLarge) return { refused: 'too-large', detail: tooLarge };
      const held = await this.ctx.storage.get<FacetMoveRegistration>(FACET_MOVE_KEY);
      // A move that stopped by itself is asked afresh: its tries are counted again from none.
      const fresh = !held || held.stopped !== undefined;
      const registration = fresh ? { scopeId, requestedAt: new Date().toISOString(), attempts: 0 } : held;
      if (fresh) await this.ctx.storage.put(FACET_MOVE_KEY, registration);
      await this.armAlarmBy(Date.now());
      return { registered: registration };
    }

    /**
     * Register a rollback that this scope's own wakes run (`FACET_ROLLBACK_REQUEST_KEY`), for a moved scope
     * whose rollback does not fit one platform call. Refused, nothing is written: `not-moved` (no facet
     * serves the scope), `no-class` (the script binds no supervisor class to read the facet through). One
     * registered already is answered as it stands; one that stopped by itself is asked afresh.
     */
    async requestFacetRollback(scopeId: string): Promise<FacetRollbackRequestAnswer> {
      this.assertObjectForm('requestFacetRollback');
      if (!this.env.SCOPE_SUPERVISED) return { refused: 'no-class' };
      if ((await this.scopeClassHere()) !== 'supervised') return { refused: 'not-moved' };
      // A move sealed and not yet recorded is recorded first: the request is bound to the record.
      await this.recordSealedMove();
      const record = await this.ctx.storage.get<ScopeClassRecord>(SCOPE_CLASS_KEY);
      if (record?.class !== 'supervised') return { refused: 'not-moved' };
      const { kv } = this.ctx.storage;
      const held = kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY);
      const fresh = !held || held.stopped !== undefined || !this.rollbackRequestCurrent(held, record);
      const request: FacetRollbackRequest = fresh
        ? { scopeId, requestedAt: new Date().toISOString(), attempts: 0, move: { since: record.since, ...(record.under !== undefined ? { under: record.under } : {}) } }
        : held;
      if (fresh) kv.put(FACET_ROLLBACK_REQUEST_KEY, request);
      await this.armAlarmBy(Date.now());
      return { registered: request };
    }

    /** The rollback by wakes registered on this scope (`FACET_ROLLBACK_REQUEST_KEY`), or null. Reads only. */
    async facetRollbackRequested(): Promise<FacetRollbackRequest | null> {
      this.assertObjectForm('facetRollbackRequested');
      return this.ctx.storage.kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY) ?? null;
    }

    /**
     * Withdraw a rollback by wakes, so the facet goes on serving the scope. It takes the scope from a wake
     * running it at once (the next token), then asks the facet, where the seal is written: past the seal it
     * is refused `sealed` (the copy here is the scope, and the route moves back at the next wake); before
     * it, the facet is fenced on the new token, so the wake whose claim was taken can no longer seal it, and
     * the copy here is wiped. `held`: the platform's own rollback call, or a move, holds the scope.
     */
    async withdrawFacetRollback(): Promise<FacetRollbackWithdrawn> {
      this.assertObjectForm('withdrawFacetRollback');
      const { kv } = this.ctx.storage;
      const request = kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY);
      if (!request) return { withdrawn: false };
      const target = this.env.SCOPE_SUPERVISED;
      const claim = ulid();
      const claimed = target ? await this.claimScopeTransition(claim, 'object', SCOPE_TRANSITION_LEASE_MS, { preempt: true }) : null;
      if (!claimed || ('refused' in claimed && claimed.refused === 'not-serving')) {
        // Nothing to roll back from: no supervisor class, or this object serves the scope again.
        this.dropRollbackRequest(request);
        return { withdrawn: !claimed };
      }
      if ('refused' in claimed) return { refused: 'held' };
      try {
        const facet = target!.get(target!.idFromName(request.scopeId)) as unknown as FacetMoveSide & RollbackFacet;
        const fenced = await facet.fenceRollback(claimed.fence);
        if ('sealed' in fenced) return { refused: 'sealed' };
        if ('refused' in fenced) return { refused: 'held' };
        const wiped = await this.wipeObjectCopyHeld(request.scopeId, facet, claimed.fence);
        if (wiped === 'changed') return { refused: 'held' };
        this.dropRollbackRequest(request);
        return { withdrawn: true };
      } finally {
        await this.releaseScopeTransition(claim);
        // A facet sealed toward this copy: the route moves back at the next wake (`routeSealedRollback`).
        if (kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY)) await this.armAlarmBy(Date.now());
      }
    }

    /**
     * Withdraw a move registered on this scope, so the scope stays served by this object: how a wave is
     * paused or stopped, scope by scope. A move's one point of no return is its seal, the fenced tombstone
     * written here, and the withdrawal is decided against it in one step, in which the seal's own fenced
     * write cannot interleave:
     * - before the seal the withdrawal wins: it takes whatever claim a move holds (a wake's, a lapsed one,
     *   the platform's own move's) with the next token, so that run's load, tombstone and route are
     *   refused, and the registration goes with it;
     * - from the seal on it is refused `sealed`: the move finishes, and a rollback is the way back.
     * Refused `in-flight` while a rollback runs, or while a move holds the scope with nothing registered
     * here to withdraw. Idempotent: nothing registered is `withdrawn: false`.
     */
    async withdrawFacetMove(): Promise<{ withdrawn: boolean; class: ScopeClass } | { refused: 'in-flight' | 'sealed' }> {
      this.assertObjectForm('withdrawFacetMove');
      const { storage } = this.ctx;
      const decided = storage.transactionSync((): { refused: 'in-flight' | 'sealed' } | { held: FacetMoveRegistration | undefined; took: boolean } => {
        const held = storage.kv.get<FacetMoveRegistration>(FACET_MOVE_KEY);
        if (held && this.sealedForFacetHere()) return { refused: 'sealed' };
        const claim = storage.kv.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY);
        const live = claim !== undefined && claim.until > Date.now();
        if (live && (claim.to === 'object' || !held)) return { refused: 'in-flight' };
        if (claim) {
          storage.kv.delete(SCOPE_TRANSITION_KEY);
          storage.kv.put(SCOPE_TRANSITION_ISSUED_KEY, (storage.kv.get<number>(SCOPE_TRANSITION_ISSUED_KEY) ?? 0) + 1);
        }
        if (held) storage.kv.delete(FACET_MOVE_KEY);
        return { held, took: claim !== undefined };
      });
      if ('refused' in decided) return decided;
      const { held, took } = decided;
      // A paused copy holds a capture here, which logs every write, and a stage on the facet, which
      // would refuse another copy's until it aged out: both end with the move.
      if (held?.copy) await this.endPausedCopy(held.scopeId, held.copy);
      // And a copy it loaded into the facet, which serves nothing and holds the scope's rows. Asked
      // again, a withdrawal finds the registration gone and wipes what is still marked.
      // A run this withdrawal took the claim from wipes its own copy as it fails, and holds the scope
      // meanwhile: a `held` wipe then is that one, and the withdrawal stands as answered.
      const wipe = await this.wipeFacetCopy();
      if (!wipe.wiped && (wipe.reason === 'changed' || (wipe.reason === 'held' && !took))) {
        throw new Error(`the move was withdrawn, and its copy in the facet was not wiped (${wipe.reason}); withdraw again`);
      }
      return { withdrawn: held !== undefined, class: await this.scopeClassHere() };
    }

    /**
     * Whether a move into the facet has passed its seal here: the record names the facet, or this store's
     * tombstone does (written by the seal, before the record). Read in the caller's turn, so it decides
     * against the seal's own fenced write, never between its halves.
     */
    private sealedForFacetHere(): boolean {
      if (this.ctx.storage.kv.get<ScopeClassRecord>(SCOPE_CLASS_KEY)?.class === 'supervised') return true;
      const away = this.metaValue(CARRIED_AWAY_KEY);
      return away !== null && (JSON.parse(away) as CarriedAway).to === classMoveTarget('supervised');
    }

    /** End a paused copy: its capture here and its stage on the facet. */
    private async endPausedCopy(scopeId: string, copy: NonNullable<FacetMoveRegistration['copy']>): Promise<void> {
      await this.endDumpCapture(copy.copyId);
      const target = this.env.SCOPE_SUPERVISED;
      if (target) {
        const facet = target.get(target.idFromName(scopeId)) as unknown as FacetMoveSide;
        await facet.discardStagedDump(copy.stageId).catch(() => undefined);
      }
    }

    /** Before a load into the facet (`copyAndSeal`): the facet may hold a copy of this scope it does not serve. */
    noteFacetCopy(scopeId: string): void {
      this.assertObjectForm('noteFacetCopy');
      this.ctx.storage.kv.put(FACET_COPY_KEY, scopeId);
    }

    /**
     * Wipe the copy a move left in the facet, which serves nothing (`FACET_COPY_KEY`): under the scope's
     * transition claim, only while this object serves the scope (neither the record nor a move's seal
     * names the facet), and fenced on the facet's load marker read under that claim and on the claim's
     * token, so a facet that serves, or that a later move loaded, is never wiped. The facet is left a
     * tombstone naming this class, which the next move's load replaces. Answers why nothing was wiped:
     * `none` (no copy marked), `serving` (the facet serves the scope), `held` (a move or a rollback holds
     * the scope, and will either route to its copy or leave it marked), `changed` (the facet moved while
     * it was read). The mark stays on everything but a wipe and the route.
     */
    async wipeFacetCopy(): Promise<{ wiped: true } | { wiped: false; reason: 'none' | 'serving' | 'held' | 'changed' }> {
      this.assertObjectForm('wipeFacetCopy');
      const scopeId = this.ctx.storage.kv.get<string>(FACET_COPY_KEY);
      const target = this.env.SCOPE_SUPERVISED;
      if (!scopeId || !target) return { wiped: false, reason: 'none' };
      const claim = ulid();
      const claimed = await this.claimScopeTransition(claim, 'supervised');
      if ('refused' in claimed) return { wiped: false, reason: claimed.refused === 'held' ? 'held' : 'serving' };
      try {
        return await this.wipeFacetCopyUnder(claimed.fence);
      } finally {
        await this.releaseScopeTransition(claim);
      }
    }

    /** `wipeFacetCopy` under a transition claim the caller already holds (`fence`), which it also releases. */
    private async wipeFacetCopyUnder(fence: number): Promise<{ wiped: true } | { wiped: false; reason: 'none' | 'serving' | 'changed' }> {
      const scopeId = this.ctx.storage.kv.get<string>(FACET_COPY_KEY);
      const target = this.env.SCOPE_SUPERVISED;
      if (!scopeId || !target) return { wiped: false, reason: 'none' };
      if ((await this.scopeClassHere()) !== 'object') return { wiped: false, reason: 'serving' };
      const facet = target.get(target.idFromName(scopeId)) as unknown as FacetMoveSide;
      const marker = await facet.loadMarker();
      const wiped = await facet.wipeCarried(
        scopeId as ScopeId,
        marker.loadStamp,
        { to: classMoveTarget('object'), at: new Date().toISOString() },
        // A copy staged and not loaded is the scope's rows too.
        { expectRevision: marker.revision, transitionFence: fence, dropStage: true },
      );
      if (!wiped) return { wiped: false, reason: 'changed' };
      this.ctx.storage.kv.delete(FACET_COPY_KEY);
      return { wiped: true };
    }

    /** Before a rollback stages anything here (`copyAndSeal`): this object may hold a copy of the scope it does not serve. */
    noteObjectCopy(scopeId: string): void {
      this.assertObjectForm('noteObjectCopy');
      this.ctx.storage.kv.put(OBJECT_COPY_KEY, scopeId);
    }

    /**
     * Record how far the platform's rollback got (`FACET_ROLLBACK_KEY`), at each boundary of its copy:
     * only under the rollback claim held now, so a run whose lease lapsed and was taken over records
     * nothing over its successor's.
     */
    async noteFacetRollback(fence: number, copy: FacetMoveCopyProgress): Promise<{ noted: true } | { refused: 'superseded' }> {
      this.assertObjectForm('noteFacetRollback');
      const held = await this.ctx.storage.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY);
      if (held?.to !== 'object' || held.fence !== fence) return { refused: 'superseded' };
      this.ctx.storage.kv.put(FACET_ROLLBACK_KEY, { fence, copy } satisfies FacetRollbackProgress);
      // The load is whole here: the check and the facet's seal are next, then the route. A run that stops
      // between the seal and the route leaves every call refused; this wake, once its claim has lapsed,
      // moves the route itself (`routeSealedRollback`).
      if (copy.loaded) await this.armAlarmBy(held.until);
      return { noted: true };
    }

    /**
     * The copy a rollback whose run stopped recorded here, for the next rollback to continue; null when
     * none. Asked with the rollback claim's token (`fence`), the rollback takes it up: counted as one more
     * run from that point (`FacetMoveCopyProgress.stalls`) before the run starts, so a run that stops
     * the same way each time, by an error or by being evicted, is counted though nothing catches it.
     */
    async facetRollbackCopy(fence?: number): Promise<FacetMoveCopyProgress | null> {
      this.assertObjectForm('facetRollbackCopy');
      const kv = this.ctx.storage.kv;
      const progress = kv.get<FacetRollbackProgress>(FACET_ROLLBACK_KEY);
      if (!progress || fence === undefined) return progress?.copy ?? null;
      const held = await this.ctx.storage.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY);
      if (held?.to !== 'object' || held.fence !== fence) throw substratError('precondition_failed', SUPERSEDED_TRANSITION_REFUSAL);
      const copy = stalledOnce(progress.copy);
      kv.put(FACET_ROLLBACK_KEY, { fence, copy } satisfies FacetRollbackProgress);
      return copy;
    }

    /**
     * Wipe the copy a rollback left in this object, which serves nothing while the facet serves the scope
     * (`OBJECT_COPY_KEY`): staged pages, a load part done or a whole load not routed to, back to the
     * tombstone the move left. Under the scope's transition claim, only while the facet serves it. The
     * claim's token is admitted on the facet first, so a rollback whose lease lapsed can no longer seal the
     * facet once this has read it unsealed; a facet already sealed toward this object hands the scope to
     * this copy, and it is never wiped. Answers why nothing was wiped: `none` (no copy marked), `serving`
     * (this object serves the scope, or the facet's seal hands it here), `held` (a move or a rollback holds
     * the scope), `changed` (this object moved while it was read). The mark stays on everything but a wipe
     * and the route.
     */
    async wipeObjectCopy(): Promise<{ wiped: true } | { wiped: false; reason: 'none' | 'serving' | 'held' | 'changed' }> {
      this.assertObjectForm('wipeObjectCopy');
      const kv = this.ctx.storage.kv;
      const scopeId = kv.get<string>(OBJECT_COPY_KEY);
      const target = this.env.SCOPE_SUPERVISED;
      if (!scopeId || !target) return { wiped: false, reason: 'none' };
      const claim = ulid();
      // A rollback's claim: admitted only while the facet serves the scope. A wake running a rollback by
      // wakes is taken over at once; the platform's own call and a move are waited for.
      const claimed = await this.claimScopeTransition(claim, 'object', SCOPE_TRANSITION_LEASE_MS, { preempt: true });
      if ('refused' in claimed) return { wiped: false, reason: claimed.refused === 'held' ? 'held' : 'serving' };
      let routed = false;
      try {
        const facet = target.get(target.idFromName(scopeId)) as unknown as FacetMoveSide & RollbackFacet;
        // Decided in the facet: sealed toward this copy (which is then the scope: the route moves back
        // here now, under this claim), or fenced, so a holder whose lease lapsed can no longer seal it.
        const fenced = await facet.fenceRollback(claimed.fence);
        if ('refused' in fenced) return { wiped: false, reason: 'held' };
        if ('sealed' in fenced) {
          if (!this.carriedAwayCopy && !this.loadInPieces && this.stageHead() === null) {
            // Only to the load the facet's seal names.
            const sealedLoad = unwrapReply(await facet.moveCheck()).carriedAwayLoaded;
            routed = !('refused' in (await this.setScopeClassHere('object', claimed.fence, sealedLoad)));
          }
          return { wiped: false, reason: 'serving' };
        }
        const wiped = await this.wipeObjectCopyHeld(scopeId, facet, claimed.fence);
        return wiped === 'changed' ? { wiped: false, reason: 'changed' } : { wiped: true };
      } finally {
        await this.releaseScopeTransition(claim);
        // A rollback by wakes still registered goes on at the next wake, from the start.
        if (!routed && kv.get<FacetRollbackRequest>(FACET_ROLLBACK_REQUEST_KEY)) await this.armAlarmBy(Date.now());
      }
    }

    /**
     * `wipeObjectCopy`'s wipe, under a rollback claim held now whose token the facet has admitted unsealed:
     * the copy here back to the tombstone the move left, the facet's capture ended, the rollback's record
     * and the copy mark dropped. A rollback by wakes stays registered without its copy. `changed`: this
     * object moved while it was read, and nothing was dropped.
     */
    private async wipeObjectCopyHeld(scopeId: string, facet: FacetMoveSide, fence: number): Promise<'wiped' | 'changed'> {
      const kv = this.ctx.storage.kv;
      const progress = kv.get<FacetRollbackProgress>(FACET_ROLLBACK_KEY);
      // Anything but the tombstone, a stage included, holds the scope's rows.
      if (this.loadInPieces || !this.carriedAwayCopy || this.stageHead() !== null) {
        const marker = this.loadMarker();
        const wiped = await this.wipeCarried(
          scopeId as ScopeId,
          marker.loadStamp,
          { to: classMoveTarget('supervised'), at: new Date().toISOString() },
          { expectRevision: marker.revision, transitionFence: fence, dropStage: true },
        );
        if (!wiped) return 'changed';
      }
      // The capture the rollback held open on the facet logs every write there until it idles out.
      if (progress) await facet.endDumpCapture(progress.copy.copyId).catch(() => undefined);
      kv.delete(FACET_ROLLBACK_KEY);
      kv.delete(OBJECT_COPY_KEY);
      return 'wiped';
    }

    /** `reachFacetCopies`' other half, for a scope the facet serves: a copy a rollback left here goes first. */
    private async reachObjectCopy(door: string): Promise<void> {
      const wipe = await this.wipeObjectCopy();
      if (!wipe.wiped && (wipe.reason === 'held' || wipe.reason === 'changed')) {
        throw substratError('conflict', `${door} could not reach this scope's copy in its object form (${wipe.reason}); nothing was changed, retry`);
      }
    }

    /**
     * Erasure and deletion reach what a move left of this scope outside this object: a paused copy's
     * capture and stage (the copy starts again) and an unserved copy in the facet. They hold the scope's
     * transition claim from here until their own work is done (the answer is its release), so no move's
     * wake can start a copy between the wipe and the redaction or the deletion: the wake is refused, and
     * comes back after a backoff, to a scope already redacted. Refused while a move or a rollback holds the
     * scope, or when the facet moved under the wipe: the caller is retried, so neither finishes with a copy
     * it never reached. A scope the facet serves takes no move from here, and is reached as before. A run that
     * dies holding the claim frees it when its lease lapses (`SCOPE_TRANSITION_LEASE_MS`, 15 minutes): a move's
     * wake and another erasure are refused meanwhile, and retried.
     */
    private async reachFacetCopies(door: string): Promise<() => Promise<void>> {
      const none = async (): Promise<void> => {};
      if (runtime !== 'object') return none;
      if (!this.env.SCOPE_SUPERVISED) {
        // No facet class bound: no move's wake can run here, and no facet holds a copy; a paused copy's capture ends.
        const held = await this.ctx.storage.get<FacetMoveRegistration>(FACET_MOVE_KEY);
        if (held?.copy) {
          await this.endPausedCopy(held.scopeId, held.copy);
          const { copy: _ended, progressAt: _clock, ...rest } = held;
          await this.ctx.storage.put(FACET_MOVE_KEY, rest satisfies FacetMoveRegistration);
        }
        return none;
      }
      const claim = ulid();
      const claimed = await this.claimScopeTransition(claim, 'supervised');
      if ('refused' in claimed) {
        if (claimed.refused === 'held') {
          throw substratError('conflict', `${door} waits for the transition under way on this scope (a move, a rollback, an erasure or a deletion); nothing was changed, retry`);
        }
        const wipe = await this.wipeFacetCopy();
        if (!wipe.wiped && (wipe.reason === 'held' || wipe.reason === 'changed')) {
          throw substratError('conflict', `${door} could not reach this scope's copy in its facet (${wipe.reason}); nothing was changed, retry`);
        }
        return none;
      }
      const release = () => this.releaseScopeTransition(claim).then(() => undefined);
      try {
        const held = await this.ctx.storage.get<FacetMoveRegistration>(FACET_MOVE_KEY);
        if (held?.copy) {
          await this.endPausedCopy(held.scopeId, held.copy);
          const { copy: _ended, progressAt: _clock, ...rest } = held;
          await this.ctx.storage.put(FACET_MOVE_KEY, rest satisfies FacetMoveRegistration);
        }
        const wipe = await this.wipeFacetCopyUnder(claimed.fence);
        if (!wipe.wiped && wipe.reason === 'changed') {
          throw substratError('conflict', `${door} could not reach this scope's copy in its facet (changed); nothing was changed, retry`);
        }
        return release;
      } catch (err) {
        await release();
        throw err;
      }
    }

    /**
     * Where this scope's move stands: the class serving it, a move registered and not yet done, and how far
     * one under way has come (`facetMoveProgressOf`). Reads only: the registration, the seal, the capture's
     * last touch and the newest outbox id, each kept by the move or the scope anyway.
     */
    async facetMoveState(
      /** `wakeRoute`: also the route's last move by the scope's own wake (`lastWakeRoute`), for the staff read. */
      opts: { wakeRoute?: boolean } = {},
    ): Promise<{ class: ScopeClass; registration: FacetMoveRegistration | null; progress?: FacetMoveRunProgress; routeBack?: FacetRouteBackHeld; lastWakeRoute?: FacetRouteByWake }> {
      this.assertObjectForm('facetMoveState');
      const registration = (await this.ctx.storage.get<FacetMoveRegistration>(FACET_MOVE_KEY)) ?? null;
      const progress = registration ? facetMoveProgressOf(registration, this.facetMoveProgressFacts(registration)) : null;
      const cls = await this.scopeClassHere();
      const routeBack = cls === 'supervised' ? await this.routeBackHeld() : null;
      const lastWakeRoute = opts.wakeRoute ? this.ctx.storage.kv.get<FacetRouteByWake>(FACET_ROUTE_BY_WAKE_KEY) : undefined;
      return { class: cls, registration, ...(progress ? { progress } : {}), ...(routeBack ? { routeBack } : {}), ...(lastWakeRoute ? { lastWakeRoute } : {}) };
    }

    /**
     * A rollback's route the object form refuses after the facet's seal, read live: only where a rollback's
     * copy is marked here and the facet answers that it is sealed toward this object. Nothing else pays the
     * facet's read. For the staff read only: nothing routes, wipes or retries by it. A facet that does not
     * answer (a failed call, or an error reply) leaves it unknown, and the read shows no reason rather than
     * failing; so an absent `routeBack` says no refusal is known, never that the route is not held.
     */
    private async routeBackHeld(): Promise<FacetRouteBackHeld | null> {
      const scopeId = this.ctx.storage.kv.get<string>(OBJECT_COPY_KEY);
      const target = this.env.SCOPE_SUPERVISED;
      if (!scopeId || !target) return null;
      const facet = target.get(target.idFromName(scopeId)) as unknown as FacetMoveSide;
      // Unknown, not "nothing held": a facet that cannot answer now says nothing about the route.
      const sealed = await facet.moveCheck().then(unwrapReply).catch(() => null);
      if (sealed?.carriedAwayTo !== classMoveTarget('object')) return null;
      const refused = this.routeBackRefusal(sealed.carriedAwayLoaded);
      return refused ? { refused, state: ROUTE_BACK_STATE[refused] } : null;
    }

    /** What the state read knows of a move under way besides its registration, read and never written. */
    private facetMoveProgressFacts(registration: FacetMoveRegistration): FacetMoveProgressFacts {
      const copyId = registration.copy?.copyId;
      const touched =
        copyId !== undefined && this.hasTable('_substrat_capture')
          ? (this.sql.exec(`SELECT touched_at AS t FROM _substrat_capture WHERE copy_id = ?`, copyId).toArray()[0] as { t: number } | undefined)?.t
          : undefined;
      const newest = this.hasTable('_substrat_outbox')
        ? (this.sql.exec(`SELECT MAX(id) AS id FROM _substrat_outbox`).toArray()[0] as { id: string | null } | undefined)?.id
        : null;
      let lastEventAt: number | null = null;
      try {
        if (newest) lastEventAt = ulidTime(newest);
      } catch {
        // An id that is not a ULID tells no time: the read leaves it out.
      }
      const held = this.ctx.storage.kv.get<ScopeTransitionClaim>(SCOPE_TRANSITION_KEY);
      const claim = held && held.until > Date.now() ? held.to : null;
      return { sealed: this.sealedForFacetHere(), sourceReadAt: touched === undefined ? null : Number(touched), lastEventAt, claim };
    }

    /** The supervisor class a wake moves this scope into, or null while the switch is off. */
    private facetMoveTarget(): DurableObjectNamespace | null {
      const target = this.env.SCOPE_SUPERVISED;
      return this.env.SUBSTRAT_SCOPE_FACET_MOVE === 'on' && target ? target : null;
    }

    /**
     * Whether a registered move can run here: the switch on, the supervisor class bound, and the tenant this
     * object was provisioned for. The one gate for the wake that runs a move and the call that arms one
     * (`armDueFacetMove`), so the two cannot part: an arm the wake would refuse is an alarm run for nothing.
     */
    private facetMoveRunnable(): { target: DurableObjectNamespace; tenant: string } | null {
      const target = this.facetMoveTarget();
      const tenant = this.provisionedFor();
      return target && tenant ? { target, tenant } : null;
    }

    /**
     * The alarm's first step on the object form. True when this object has nothing of its own to do:
     * a facet serves the scope (moved, or a rollback still running), or this wake just moved it. A
     * move that did not finish leaves the scope here, whole, records why, and retries after a backoff.
     */
    private async facetMoveOnWake(): Promise<boolean> {
      if ((await this.scopeClassHere()) === 'supervised') {
        await this.recordSealedMove();
        await this.routeSealedRollback();
        await this.facetRollbackOnWake();
        return true;
      }
      // A rollback by wakes found while this object serves the scope again is done, whoever moved the
      // route back (an older adapter's route-back does not know the record).
      this.ctx.storage.kv.delete(FACET_ROLLBACK_REQUEST_KEY);
      const registration = await this.ctx.storage.get<FacetMoveRegistration>(FACET_MOVE_KEY);
      // A move that stopped by itself waits for a person: nothing is armed for it.
      if (!registration || registration.stopped) return false;
      const runnable = this.facetMoveRunnable();
      if (!runnable) return false;
      const { target, tenant } = runnable;
      // The alarm is shared: a wake the live reaper, the scope's wake or a handoff armed earlier is not
      // this move's retry. Not due yet, it re-arms for its own time and the ordinary work runs.
      const dueAt = facetMoveDueAt(registration);
      if (Date.now() < dueAt) {
        await this.armAlarmBy(dueAt);
        return false;
      }
      const scope = registration.scopeId as ScopeId;
      // Registered before the check, or grown past the limit since: stopped before it copies a page.
      const tooLarge = facetMoveSizeRefusal(this.databaseSize(), this.facetMoveObjectLimit());
      if (tooLarge) {
        if (registration.copy) await this.endPausedCopy(scope, registration.copy);
        const { copy: _ended, progressAt: _clock, ...rest } = registration;
        const stopped = await this.facetMoveStopped('too-large', tooLarge);
        const { storage } = this.ctx;
        // Only over the registration this wake read: a withdrawal while the copy was ended stands.
        const recorded = storage.transactionSync(() => {
          if (storage.kv.get<FacetMoveRegistration>(FACET_MOVE_KEY)?.requestedAt !== registration.requestedAt) return false;
          storage.kv.put(FACET_MOVE_KEY, { ...rest, stopped } satisfies FacetMoveRegistration);
          return true;
        });
        if (recorded) noteFacetMoveStopped(scope, stopped, { attempts: registration.attempts });
        await this.wipeFacetCopy().catch(() => undefined);
        return false;
      }
      const claim = ulid();
      // Leased for this wake's own bound: a wake reset mid-copy never releases it, and its lease is what frees the scope.
      const leaseMs = facetMoveWakeLeaseMs(facetMoveWake);
      const claimed = await this.claimScopeTransition(claim, 'supervised', leaseMs);
      if ('refused' in claimed) {
        // Another move or a rollback holds the scope: this wake tries again after it.
        await this.armAlarmBy(Date.now() + facetMoveBackoffMs(registration.attempts + 1));
        return false;
      }
      let failed = false;
      // One wake copies for its budget, then pauses at the next boundary, the last stage's included; the next continues (step 4).
      const copyUntil = Date.now() + facetMoveWake.budgetMs;
      // A paused copy this wake continues counts one more run from its recorded point, written before the
      // copy starts: a wake killed or evicted at the same step each time reaches no catch to count it.
      const resume = registration.copy ? stalledOnce(registration.copy) : undefined;
      // Whether this try copied anything: a continued copy did, in an earlier wake. Only such a try counts
      // towards the stop (`copiedTries`); one that failed before its first page costs almost nothing.
      let copied = resume !== undefined;
      try {
        if (resume) {
          // Paused and no further for longer than any pause a move that goes on takes (`FACET_MOVE_STALL_MS`).
          const stalledMs = facetMoveStalledFor(registration, Date.now());
          if (stalledOut(resume) || stalledMs > FACET_MOVE_STALL_MS) {
            // Continued from the same point as often as it may and no further, or paused that long: ended,
            // and counted below as a failed attempt, so the next try copies from the start after its backoff.
            await this.endPausedCopy(scope, resume);
            if (!stalledOut(resume)) throw new FacetMoveStalled(stalledMs, resume);
            throw new Error(
              `the paused copy was continued ${FACET_MOVE_MAX_STALLS} times from the same point and got no further ` +
                `(after ${resume.pages} pages${resume.loading ? `, ${resume.loading} load steps` : ''}); it was ended, and the source still serves the scope, whole`,
            );
          }
          // A record from before the clock starts it here, never as already stalled.
          const progressAt = registration.progressAt ?? new Date().toISOString();
          if (!this.putWakeRegistration(claim, registration, { ...registration, copy: resume, progressAt })) throw new FacetMoveClaimLost();
        }
        await copyAndSeal({
          scopeId: scope,
          tenantId: tenant as TenantId,
          // The source is this object: its pages, its capture and its fenced wipe, run in place.
          from: this as unknown as FacetMoveSide,
          to: target.get(target.idFromName(scope)) as unknown as FacetMoveSide,
          toClass: 'supervised',
          fence: claimed.fence,
          keepCopying: () => Date.now() < copyUntil,
          // Recorded at every boundary, not only at a pause: a wake evicted between two steps leaves the
          // next one this copy to continue (or, a step behind the target, to start again), never a
          // capture and a stage nobody holds.
          // Only while this wake still holds the scope: one that lost it stops here (`FacetMoveClaimLost`).
          onProgress: async (copy) => {
            if (copy.pages > 0) copied = true;
            // Every boundary is the copy getting further: the stall clock starts again (`progressAt`).
            if (!this.putWakeRegistration(claim, registration, { ...registration, copy, progressAt: new Date().toISOString() })) throw new FacetMoveClaimLost();
          },
          ...(resume ? { resume } : {}),
          ...(facetMoveWake.maxBytes !== undefined ? { maxBytes: facetMoveWake.maxBytes } : {}),
          // A busy scope: from this try's first copy again, the calls the route sends here wait at the seal.
          holdCallsMs: facetMoveWake.holdCallsMs ?? FACET_MOVE_CALL_HOLD_MS,
          beforeAttempt: async () => {
            // A withdrawal that took the lapsed claim took the registration with it: never claimed again.
            if (!this.wakeHolds(claim, registration)) throw new FacetMoveClaimLost();
            if ('refused' in (await this.claimScopeTransition(claim, 'supervised', leaseMs))) {
              throw new Error('the scope transition claim was lost; another move or a rollback holds the scope');
            }
          },
        });
        // The route moves, the owed move is settled and the live reads held here are closed, as on
        // the platform's own move: one step for both.
        const routed = await this.setScopeClassHere('supervised', claimed.fence, undefined, 'wake');
        if ('refused' in routed) throw new Error(`the source was sealed but the route did not move (${routed.refused})`);
        return true;
      } catch (err) {
        if (err instanceof FacetMovePaused) {
          // Not a failure: the copy goes on at the next wake, armed now, from where this one stopped.
          if (this.putWakeRegistration(claim, registration, { ...registration, copy: err.progress, progressAt: new Date().toISOString() })) await this.armAlarmBy(Date.now());
          return false;
        }
        // A failed attempt ended its capture and discarded its stage, a continuation that failed before
        // it copied included (`copyAndSeal` releases the ones it was handed): the next try starts again.
        // A wake that lost the scope (withdrawn, or another transition holds it) records nothing and arms
        // no retry: what took the scope decides what follows. Its copy in the facet is still wiped below.
        // After as many failed tries that copied as it may, the move stops by itself rather than copy
        // (and write the scope's rows again) after every backoff, for ever.
        // No copy is held from here, so no stall clock either: a back-off is never counted as a stall.
        const { copy: _dropped, progressAt: _clock, ...rest } = registration;
        const attempts = registration.attempts + 1;
        const copiedTries = (registration.copiedTries ?? 0) + (copied ? 1 : 0);
        const lastError = err instanceof Error ? err.message : String(err);
        // A stall right after a stall stops the move: the try from the start got stuck again.
        const stalledTwice = err instanceof FacetMoveStalled && FacetMoveStalled.was(registration.lastError);
        const stop = copiedTries >= FACET_MOVE_MAX_COPIED_TRIES || stalledTwice;
        const stopped = stop ? await this.facetMoveStopped('tries', facetMoveTriesDetail(copiedTries, lastError, stalledTwice)) : undefined;
        const recorded = this.putWakeRegistration(claim, registration, {
          ...rest,
          attempts,
          lastError,
          lastTriedAt: new Date().toISOString(),
          ...(copiedTries > 0 ? { copiedTries } : {}),
          ...(stopped ? { stopped } : {}),
        });
        if (recorded && !stop) await this.armAlarmBy(Date.now() + facetMoveBackoffMs(attempts));
        // Said once: only the wake that records the stop gets here with it.
        if (recorded && stopped) noteFacetMoveStopped(scope, stopped, { attempts, copiedTries, lastError });
        failed = true;
        return false;
      } finally {
        await this.releaseScopeTransition(claim);
        // A try that failed leaves no copy in the facet: the next copies from the start anyway, and an
        // unserved copy is one erasure would otherwise have to find. A wipe that cannot run now keeps
        // its mark, so the next load replaces the copy, and erasure and deletion still reach it.
        if (failed) await this.wipeFacetCopy().catch(() => undefined);
      }
    }

    /**
     * Re-point scope-level tuples at the scope they now live in.
     *
     * Scope-level grants are written as `object = scope:<scopeId>` (the owner grant, every
     * role assignment). A dump carries the id of the scope it was captured FROM, so a fork,
     * a restore into a different scope, or #286's migration onto a stable script name all
     * land rows that name a scope this deployment may not even have. Nothing errors — the
     * rows insert fine — but the proof walk never matches them, so `/me` reports a role
     * while every `ctx.check` denies, which is the least debuggable shape this can fail in.
     *
     * Entity-level grants (`object = customer:<id>`) are untouched: those ids travel with
     * the dump and stay valid. Restoring ACROSS TENANTS would need the same treatment for
     * `_substrat_tenant_tuples`, which this does not attempt — a cross-tenant restore is a
     * governed copy, not a repair.
     *
     * Which rows move is `repointScopeGrants`'s (#1869): the dump's source scope, exactly.
     *
     * (subject, relation, object) is the primary key, so a moved row can meet one the dump
     * already holds for the destination scope. Which survives is that function's rule too
     * (#1882), with expiry judged at `now`, as this DO's checker judges it.
     */
    private rewriteScopeTuples(destScopeId: ScopeId, source: RepointSource | undefined, now: string): void {
      repointScopeGrants(this.switchSql(), destScopeId, source, now);
    }

    /**
     * Wipe this scope's storage — the reap half of deleteSnapshot (preview-and-
     * snapshots.md §9). The fork-only refusal lives on the coordinator (which holds
     * the directory record); this DO just deletes its own bytes. After deleteAll the
     * instance is inert; a stray re-open would rebuild an empty kernel schema, which
     * the directory no longer points at.
     */
    async destroyStorage(): Promise<void> {
      // Track B: what a move left of this scope in its facet goes first, while the mark that finds it is
      // still here (`deleteAll` takes it); refused, nothing is deleted and the deletion is retried.
      // Held to the end: `deleteAll` takes the claim with everything else. The alarm goes too, so no move's
      // wake runs on the emptied object: `deleteAll` takes it itself at a recent compatibility date, and a
      // script on an older one keeps it unless it is dropped here.
      const release = await this.reachFacetCopies('a deletion');
      try {
        await this.ctx.storage.deleteAll();
      } catch (err) {
        await release();
        throw err;
      }
      await this.ctx.storage.deleteAlarm();
      this.applied.clear();
      // The tombstone is written AFTER the wipe, on purpose: `deleteAll()` takes
      // everything, so a marker written before would go with it and a reaped DO
      // would be indistinguishable from a fresh one. Which is exactly how a
      // projection write that was already in flight could recreate storage for a
      // scope whose bytes the platform had just deleted — the fan-out selects live
      // scopes, then writes, and a reap can land between the two.
      //
      // Terminal by contract (`reaped` is not reversible, tenancy.ts), so this is a
      // permanent fence rather than a lock: any later write to this DO is refused
      // whenever it arrives, without coordinating with the lifecycle that killed it.
      await this.ctx.storage.put(REAPED_MARKER, true);
      // The nonce tables are built when the object starts, and the wipe took them. A signed call to
      // this object while it still runs (a delete retried over several scripts) claims its nonce
      // before anything else, so without them it is refused until the object is evicted. Suspended, as
      // the start's own DDL is: the revision's row went with the wipe, so there is nothing to advance.
      const suspended = this.revisionSuspended;
      this.revisionSuspended = true;
      try {
        this.sql.exec(WIRE_NONCE_DDL);
        this.wireNonceMemo = { carried: true };
      } finally {
        this.revisionSuspended = suspended;
      }
    }

    /** Whether this scope's storage was destroyed — see `destroyStorage`. */
    private async isReaped(): Promise<boolean> {
      return (await this.ctx.storage.get<boolean>(REAPED_MARKER)) === true;
    }

    /**
     * Redact one data subject's payloads from the spine (#37) — the Tier-1 half of an
     * erasure, which is an ordinary UPDATE because Tier 1 is mutable. The crypto half
     * (destroying the key that seals platform-retained copies) is the directory's.
     *
     * The payload goes; the envelope stays — id, type, entity, occurredAt and the
     * pseudonymous subject id. That is master-plan §5.3 held exactly: "pseudonymous keys
     * and transaction facts remain". A timeline still shows that something happened, to
     * what, and when; it no longer shows who, or what was said about them.
     *
     * **Two tables, one verb (#1600).** The outbox is not the only place the spine holds
     * an event's payload: this host is the CP-less one, so every connector delivery it
     * cannot run becomes a `connector:<provider>` intent carrying the whole event, and
     * nothing ever deletes those rows. Redacting one table and not the other left the
     * name in the live database and in every copy taken from it afterwards. One RPC
     * rather than two for `routeExecutorEventToPlatform`'s reason — a crash cannot land
     * half an erasure — and both halves are idempotent anyway, so a retry converges.
     *
     * This is the one sanctioned write that mutates the outbox. It is kernel code, not
     * module code, and an erasure request is precisely the case the append-only rule has
     * to yield to — the alternative is telling a data subject that the spine's convenience
     * outranks their Article 17 right.
     */
    async redactSubject(subjectId: string): Promise<SubjectRedactionCounts | { failure: WireFailure }> {
      // Track B: a copy a move left in the facet, or a paused copy's stage there, holds the subject's
      // rows too and serves nothing: wiped first, or the erasure is refused before anything changes.
      let release: () => Promise<void>;
      try {
        release = await this.reachFacetCopies('an erasure');
      } catch (err) {
        return { failure: toWireFailure(err) };
      }
      // Held until the redaction and the broker's are done, so no move copies the subject's rows meanwhile.
      try {
        return await this.redactSubjectHeld(subjectId);
      } finally {
        await release();
      }
    }

    /** `redactSubject` once a move left nothing of the scope outside this object, under its claim. */
    private async redactSubjectHeld(subjectId: string): Promise<SubjectRedactionCounts | { failure: WireFailure }> {
      // #2068: the module half reaches the scope's own tables, so they have to exist.
      await this.ensureMigrations();
      // One instant for the whole erasure — the intent tombstones must not disagree with
      // each other about when a person was erased.
      const at = new Date().toISOString();
      // ONE transaction (#2068): a module's `onSubjectErased` hook that throws rolls the
      // whole redaction back, the spine half with it, and the coordinator — which destroys
      // the key only after this returns — never reaches the key.
      //
      // Its refusal is answered as DATA (`toWireFailure`, #113): workerd delivers a throw across
      // this boundary as its message alone, and a hook's `forbidden` (it reached past its own
      // tables) is a different answer from an `internal`. In this method's own reply rather than
      // a `…Reply` sibling, so every coordinator — old ones too — keeps calling one verb: an old
      // one reads a failure as a reply missing its counts and refuses before the key, which is
      // the safe reading.
      try {
        const counts = this.revision.transactionSync(() => this.redactSubjectInTransaction(subjectId, at));
        // #3484: the broker's copies, after the spine (so a handoff that reads the outbox from here on
        // reads it redacted) and before this answers, so before the coordinator reaches the key. A
        // broker that cannot be reached answers a failure, and the erasure is refused before the key.
        await this.eraseSubjectFromBroker(subjectId, at);
        return counts;
      } catch (err) {
        return { failure: toWireFailure(err) };
      }
    }

    /**
     * #3484: this scope's subject erasure reaching its delivery broker, whenever the script binds
     * one: whatever a handoff switch says, since a broker keeps what it took while it was on.
     *
     * The broker and the ids its messages are kept under are named first from the handoff state:
     * the (tenant, scope) every handoff of this scope used, written before its first broker call, and
     * (#3639) the environment whose broker those handoffs reached, so a named environment's messages
     * are erased where they went, never looked for in production's broker. A
     * scope whose state is gone (a restore) falls back to its own identity, its `provisioned_for`
     * receipt and its object name, as `wakeForPlatformIntent` reads them. So `redactSubject` takes no
     * new argument, and a coordinator of any version reaches the broker. A scope that can name it by
     * neither refuses: fail closed, before the key.
     */
    private async eraseSubjectFromBroker(subjectId: string, at: string): Promise<void> {
      if (!this.platformSwitches().broker) return;
      const handed = (await this.ctx.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY)) ?? null;
      const tenant = tenantIdOf.safeParse(handed?.tenantId ?? this.provisionedFor() ?? this.soleRoleTenant());
      const scope = scopeIdOf.safeParse(handed?.scopeId ?? this.ctx.id.name);
      if (!tenant.success || !scope.success) {
        throw substratError('unavailable', 'subject erasure: this scope cannot name its delivery broker, so its copies were not erased');
      }
      // #3639: the broker of the scope's environment, which the handoff state keeps after the mode went off.
      await this.deliveryBroker(tenant.data, await this.handoffEnvironment())!.eraseSubject({ tenantId: tenant.data, scopeId: scope.data, subjectId, at });
    }

    /**
     * One page of what this scope holds about one data subject (GDPR Art. 15, D-74): the kernel's
     * `readSubjectPage` over the same erasure plans `redactSubject` runs, so access reads exactly
     * what erasure writes. Writes nothing and runs no module code; one synchronous body, so no
     * other request interleaves with the page. A refusal (a cursor this read never issued) is
     * answered as data, as `redactSubject` answers one, so its code survives the RPC.
     */
    async readSubject(subjectId: string, page?: SubjectReadRequest): Promise<SubjectReadPage | { failure: WireFailure }> {
      try {
        // Inside the envelope: a migration refusal is an answer too, and keeps its code across the RPC.
        await this.ensureMigrations();
        return readSubjectPage({ sql: doSpineSql(this.sql), plans: this.erasurePlansRun(), subjectId, ...(page ? { page } : {}) });
      } catch (err) {
        return { failure: toWireFailure(err) };
      }
    }

    /** The body of `redactSubject`, inside its transaction. */
    private redactSubjectInTransaction(subjectId: string, at: string): SubjectRedactionCounts {
      // The module half first (#2068): the declared entities, then each hook, with the search
      // indexes over them under FTS5 secure-delete. The spine half follows in the same transaction.
      // #2993 part 3: the modules this scope's type runs — another type's tables are not here.
      const derived = this.derivedPlans();
      const vertical = eraseSubjectFromModules({
        sql: doSpineSql(this.sql),
        plans: this.erasurePlansRun(),
        searchPlans: derived.search.values(),
        statefulTables: statefulTablesOf(derived.state),
        subjectId,
        at,
        migrationSqlOf: (moduleId, version) =>
          this.modules.get(moduleId)?.migrations.find((m) => m.version === version)?.sql,
      });
      const doomed = (
        this.sql
          .exec(
            `SELECT id FROM _substrat_outbox
              WHERE subject_id = ? AND pii_class != 'none' AND payload IS NOT NULL`,
            subjectId,
          )
          .toArray() as unknown as { id: string }[]
      ).map((r) => r.id);
      for (const id of doomed) {
        this.sql.exec('UPDATE _substrat_outbox SET payload = NULL WHERE id = ?', id);
      }
      // A failed delivery's error text about one of those events (#1632) — keyed by event
      // id, so the outbox predicate names it. Not a copy of the event; not counted.
      this.sql.exec(DELIVERY_ERROR_REDACTION_SQL, REDACTED_DELIVERY_NOTE, REDACTED_DELIVERY_NOTE, subjectId);
      const sql = doRedactionSql(this.sql);
      const intents = this.redactSubjectIntents(subjectId, at);
      // The job-run tables (#1632) — the kernel's walk, so the pure host runs the
      // identical SQL.
      const jobRuns = redactSubjectJobRuns(sql, subjectId, at);
      // D-85: a container pass working on a run that walk settled ends with it. While pass records are
      // on, its record closes as lost at its last stamp and is announced (`job.pass-ended`), stamped with
      // the scope as `wakeForPlatformIntent` names it. A scope that cannot name itself leaves the record
      // open, where it still reads as lost.
      const tenant = tenantIdOf.safeParse(this.provisionedFor() ?? this.soleRoleTenant());
      const self = scopeIdOf.safeParse(this.ctx.id.name);
      const stamp = tenant.success && self.success ? this.passStamp({ tenantId: tenant.data, scopeId: self.data }) : null;
      if (stamp) loseSettledJobPasses(this.passDb, { ...stamp, now: at });
      return {
        events: doomed.length,
        intents,
        jobRuns,
        // The free-text copies (#1632), and the tombstoned intents the coordinator hands to
        // the directory half. Last, so those ids include every intent tombstoned above.
        ...redactSubjectScopeText(sql, subjectId, at),
        vertical,
      };
    }

    /**
     * The intent-journal half of `redactSubject` (#1600) — the SQLite adapter's twin.
     *
     * Row-by-row rather than one `UPDATE … WHERE`, because the decision is structural and
     * SQL cannot make it: an intent payload is opaque JSON with no `pii_class` column to
     * test, so the SQL narrows to rows that could possibly match and the kernel predicate
     * decides. Query, predicate and statement all come from the kernel, so this adapter
     * and the pure one cannot drift about what a redacted intent is.
     */
    private redactSubjectIntents(subjectId: string, at: string): number {
      const q = platformRequestRedactionQuery(subjectId);
      const candidates = this.sql
        .exec(q.sql, ...q.params)
        .toArray() as unknown as PlatformRequestRedactionCandidate[];
      let redacted = 0;
      for (const row of candidates) {
        if (!intentPayloadCarriesSubject(row.payload, subjectId)) continue;
        this.sql.exec(
          PLATFORM_REQUEST_REDACTION_SQL,
          ...platformRequestRedactionParams(row.id, subjectId, at),
        );
        redacted += 1;
      }
      return redacted;
    }

    // -- event dispatch (port of dispatch) ------------------------------------

    /**
     * #1237: the invocation currently running in this DO, or null.
     *
     * DO-local: a Durable Object IS one scope, so there is no other scope's call to
     * confuse it with, and `invoke` sets and clears it inside its queued body, which no
     * other emitting body interleaves with. It still has to be cleared, because the DO
     * outlives the request and a value left set would stamp a later alarm-driven drain
     * with a call it had nothing to do with. A consumer's own cause is not kept here: it is
     * passed into the consumer's context (`ConsumerDelivery`, #2055).
     */
    private invocationId: string | null = null;
    /**
     * §11: the W3C trace id of the `invoke` now running, or null outside one. Set and cleared
     * beside `invocationId`, for its reason. Read from what the coordinator carried
     * (`InvokeOptions.traceId`), because the request's async context, where the ambient trace
     * lives, does not cross into this object.
     */
    private traceId: string | null = null;
    /**
     * #2762: the `ctx.log` lines written during the `invoke` now running, or null outside one —
     * set and cleared beside `invocationId`, so a consumer its tail runs inline counts and an
     * alarm-driven drain does not. Handed out through `invoke`'s tally, not read off here.
     */
    private logTally: { logLines: number } | null = null;
    /** D-90: where the `invoke` now running notes the process runs it starts, or null. Set and cleared beside `logTally`. */
    private jobsStarted: { job: string; runId: string }[] | null = null;
    /** D-90, rule 12: whether the `invoke` now running is a queued peer call. Set and cleared beside `jobsStarted`. */
    private queued = false;

    private async dispatch(
      tenantId: TenantId,
      scopeId: ScopeId,
      /**
       * #1525: the call this drain is running in, or null. Every round of the loop
       * belongs to it: a consumer's own emit is delivered in the same tail, so the
       * whole cascade is one call's work.
       */
      invocationId: string | null,
    ): Promise<void> {
      // #1901: one line per delivery, capped per drain.
      const lines = asyncLinePass();
      try {
        await this.dispatchRounds(tenantId, scopeId, invocationId, lines);
      } finally {
        lines.end();
      }
    }

    private async dispatchRounds(
      tenantId: TenantId,
      scopeId: ScopeId,
      invocationId: string | null,
      lines: AsyncLinePass,
    ): Promise<void> {
      for (let round = 0; round < 50; round++) {
        let deliveredAny = false;
        // #2993 part 3: a module this scope's type does not run consumes nothing here.
        for (const mod of this.modulesRun()) {
          for (const consumer of mod.consumers) {
            const rows = this.sql
              .exec(
                `SELECT * FROM _substrat_outbox o
                 WHERE o.type = ? AND ${emittedHere('o.')}
                   AND NOT EXISTS (
                     SELECT 1 FROM _substrat_deliveries d
                     WHERE d.event_id = o.id AND d.consumer_module = ?
                   )
                 ORDER BY o.id`,
                consumer.eventType,
                mod.id,
              )
              .toArray() as unknown as OutboxRow[];
            for (const row of rows) {
              // #1901: this delivery's line — the call's id when it runs in one, else its own.
              const unit = {
                kind: 'consumer' as const,
                tenantId,
                scopeId,
                invocationId: asyncInvocationId(invocationId),
                operation: mod.id,
                eventType: consumer.eventType,
                eventId: row.id,
                // A module consumer is tried once: a throw dead-letters it (v0).
                attempt: 1,
                startedAt: Date.now(),
                versionId: this.env.SUBSTRAT_VERSION_ID ?? null,
              };
              let event: DomainEvent;
              try {
                event = domainEventOf(row);
              } catch (err) {
                // #1636: dead-letter an event that does not decode, exactly as a failed
                // handler is — the decode sat ABOVE the `try` below, so one bad row halted
                // every event of this type behind it, on every pass. The consumer is never
                // handed it: an event built from stand-ins is not one it may act on. Only
                // the decode is caught; the journal write is not.
                this.sql.exec(
                  `INSERT INTO _substrat_deliveries
                     (event_id, consumer_module, delivered_at, error, invocation_id)
                   VALUES (?, ?, ?, ?, ?)`,
                  row.id,
                  mod.id,
                  new Date().toISOString(),
                  String(err),
                  invocationId,
                );
                // Never reached the handler, so nothing threw in it: a warning, not an error.
                lines.write({ ...unit, outcome: 'dead-lettered' });
                continue;
              }
              try {
                await this.revision.transaction(async () => {
                  // #1237: anything this consumer emits was emitted BECAUSE of this event —
                  // the step a backwards walk used to stop dead at, since a consumer emit
                  // records no operation either. #1901: its `ctx.log` lines join this
                  // delivery's line.
                  const ctx = this.consumerContext(tenantId, scopeId, mod.id, {
                    causedBy: event.id,
                    invocationId: unit.invocationId,
                  });
                  const stamps = watchUpdatedStamps(doSpineSql(this.sql), this.updatedStampPlans);
                  await consumer.handler(ctx, event);
                  stamps?.assertHeld(ctx, `${mod.id} consuming ${event.type}`);
                  this.sql.exec(
                    `INSERT INTO _substrat_deliveries
                       (event_id, consumer_module, delivered_at, invocation_id)
                     VALUES (?, ?, ?, ?)`,
                    event.id,
                    mod.id,
                    new Date().toISOString(),
                    invocationId,
                  );
                });
                deliveredAny = true;
                lines.write({ ...unit, outcome: 'delivered' });
              } catch (err) {
                // Dead-letter (v0): journal the failure so one poison event
                // can't wedge the loop. Written outside the rolled-back txn.
                this.sql.exec(
                  `INSERT INTO _substrat_deliveries
                     (event_id, consumer_module, delivered_at, error, invocation_id)
                   VALUES (?, ?, ?, ?, ?)`,
                  event.id,
                  mod.id,
                  new Date().toISOString(),
                  String(err),
                  invocationId,
                );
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
     * catch after the storage transaction has rolled back, so this write is its own and
     * survives — the whole point, since the denial is the write the operation could not make.
     */
    /** K-42: the session a refused call ran under travels with the denial row. */
    /** #1745: a refused transition or refusing guard the operation failed with, written after its rollback. */
    private recordRefusal(
      subject: CheckSubject,
      tenantId: TenantId,
      scopeId: ScopeId,
      operation: string,
      err: unknown,
      invocationId: string | null,
      impersonation?: ImpersonationSession,
    ): void {
      const refused = refusalOf(err);
      if (!refused) return;
      const q = refusalInsert({
        tenantId,
        scopeId,
        refused,
        invokedOperation: operation,
        actor: JSON.stringify(actorOf(subject)),
        impersonation: impersonation ? JSON.stringify(impersonationStampOf(impersonation)) : null,
        invocationId,
        at: new Date().toISOString(),
      });
      this.sql.exec(q.sql, ...q.params);
    }

    private recordDenial(
      subject: CheckSubject,
      tenantId: TenantId,
      operation: string,
      err: PermissionDenied,
      /**
       * #1525: the invocation this refusal belongs to, or null — PASSED, never read off
       * `this.invocationId` here.
       *
       * Reading the ambient field is only self-evidently right where one call holds the
       * DO to itself, and two denial paths do not: `attachmentList` and
       * `attachmentAuthorize` run OUTSIDE `this.queue`, and both await before they
       * record (`ensureMigrations`, `ctx.check`). Whether the input gate can actually
       * reopen far enough for one of them to observe an in-flight call's id is NOT
       * settled here — a probe that raced twelve attachment refusals against invokes
       * holding an id (including one awaiting the control plane) recorded null every
       * time, so the gate evidently holds more than the shape of the code promises.
       *
       * Passed anyway, because the argument for the ambient read is an argument about
       * workerd's gate semantics, and the argument for a parameter is local: the invoke
       * path passes its own id, every attachment path passes null, and each says what it
       * actually knows. That is the property worth having on a recorded fact, and it
       * costs one argument. No test accompanies it — the condition could not be
       * reproduced, and a test that passes either way would be worse than none.
       */
      invocationId: string | null,
      impersonation?: ImpersonationSession,
      /** #3176: the delegation the refused call was made under, when it was made for a person. */
      delegation?: ScopeDelegation,
    ): void {
      // Only an ENFORCED denial (assertAllowed, which attaches the checked permission +
      // node) is recorded. A module's own hand-thrown `new PermissionDenied('…')` carries
      // no permission key and is left to the module.
      if (!err.permission || !err.node) return;
      const actor = actorOf(subject);
      this.sql.exec(
        `INSERT INTO _substrat_denials
           (id, actor, permission, tenant_id, scope_id, operation, impersonation,
            delegation, invocation_id, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

    // -- operation context (port of operationContext) -------------------------

    private operationContext(
      principal: PrincipalId,
      tenantId: TenantId,
      scopeId: ScopeId,
      systemActor?: { system: string },
      connectionId?: string,
      /**
       * #1834: the system subject, only as the door check hands it out (`assertSystemDoor`) — so
       * no path can act as `system:<moduleId>` without passing that check.
       */
      systemDoor?: SystemDoorPass,
      /** #458: per-invoke tally of `ctx.requestPlatform` calls; absent for consumer dispatch. */
      signals?: { platformRequests: number } & TransitionTally,
      /**
       * K-42: the session this operation runs under, resolved by the coordinator
       * from the directory and handed down. Read here and nowhere module code can
       * reach — a vertical that could see it could branch on it, and "hide this row
       * when support is looking" is the one behaviour this feature must make
       * impossible.
       */
      impersonation?: ImpersonationSession,
      /**
       * #1231: the exact `invoke()` string this context runs on behalf of — stamped
       * onto every event it emits. Absent for consumer dispatch: a consumer runs on
       * behalf of no operation, and the emitted row's NULL says so.
       */
      operation?: string,
      /**
       * #1672: set when the caller holds a CAPABILITY session — already resolved from its
       * hash inside the queued body, before the transaction. Mutually exclusive with
       * `connectionId` and `systemModuleId`; `principal` is then a placeholder that the
       * subject below never reads.
       */
      capabilityId?: string,
      /**
       * #1672: the secrets `ctx.capabilities.mint` hands out during this invocation. The
       * caller owns the array (it withholds them from the idempotency recording); this
       * context appends to it and holds `ctx.sql`, `ctx.emit` and `ctx.requestPlatform` to
       * it — the tripwire that catches a module persisting one by accident (not a boundary
       * against one that means to; see `assertNoSecret`).
       */
      minted: string[] = [],
      /**
       * #1672: the instant to stamp, when the caller already read one. The exchange passes
       * the instant its row write used, so the `capability.exercised` event's `occurredAt`
       * and the row's `last_used_at` are the same value — a second read could disagree.
       */
      instantOverride?: Instant,
      /**
       * #1706: set when the caller is a PEER vertical — the subject `admitPeer` returned inside
       * the queued body. Mutually exclusive with the other non-person callers; `principal` is
       * then a placeholder that the subject below never reads.
       */
      peerSubject?: CheckSubject,
      /** #2055: the delivery a consumer's or an import's context runs for; absent otherwise. */
      delivery?: ConsumerDelivery,
      /** #119: keys this context's checks refuse whatever the subject holds (`purgeOnlyKeysOf`). */
      withheld?: ReadonlySet<string>,
      /** #2387: where this invocation's checks are counted; absent where nothing reads the count. */
      checks?: CheckTally,
      /** K-61: the person's verified address, from `getScope` alone. */
      verifiedEmail?: string | null,
      /** #3161: a delegated call's ceiling — keys outside it are refused like `withheld`. */
      ceiling?: ReadonlySet<string>,
      /**
       * #3176: the delegation this invocation was made under, stamped on every event it emits
       * (sub-transactions and the kernel's own events included). Only the invoke path passes
       * one, so a consumer's, a schedule's or an import's context never carries it.
       */
      delegation?: ScopeDelegation,
      /** Process v0: the process pass an invoke is a step of — the one writer its run's hold admits. */
      processPass?: ProcessPass,
      /** Process holds: where this invocation's answers to a process count their rows (`watchHeldTarget`). */
      answers?: ProcessAnswerTally,
      /**
       * #4361 row 6: a read recorded for the live filter. Its clock and every reach outside the scope
       * are marked where the value is read, and in a pass an outside reach stops the run before it.
       */
      recorder?: ReadRecorder,
    ): OperationContext {
      const outside = recorder
        ? (what: string) => {
            recorder.record.outside = true;
            if (recorder.stop) throw new OutsideStopped(what);
          }
        : undefined;
      const relations = this.relations;
      const searchPlans = this.searchPlans;
      const listPlans = this.listPlans;
      const statePlans = this.statePlans;
      const sql = this.sql;
      const mintEventId = this.mintEventId;
      /**
       * The operation's instant (#812), read once. The DO reads the wall clock —
       * there is no options bag to inject through, since workerd constructs it —
       * but the STABILITY half of the contract is the half module code depends
       * on, and it holds identically here: `ctx.now()`, every `occurredAt` and
       * every `requested_at` in one operation are the same value.
       */
      const at = instantOverride ?? instant.parse(new Date().toISOString());
      // D-88 (owner, 2026-12-21): while the scope's delivered pause lasts, a caller's writes are refused
      // and its reads answered. The platform's own passes (a consumer's override, a system door) are
      // held at the host's background doors instead, and a provision or reconcile still runs.
      const pausedUntil = systemActor || systemDoor ? null : pausedUntilAt(this.revision.lifecycleNow(), new Date(at));
      const assertWrites = (verb: string): void => {
        assertImpersonationWrites(impersonation, verb);
        if (pausedUntil !== null) throw allowancePauseWriteRefusal(verb, pausedUntil);
      };
      // The permission subject and the derived event actor for a NON-override caller
      // (#383/#97): a scheduled module, a connection, or a person. `systemActor` (the
      // override, used only by consumer dispatch) stays a separate bypass path below.
      const subject: CheckSubject = peerSubject
        ? peerSubject
        : capabilityId
        ? { kind: 'capability', id: capabilityId as CapabilityId }
        : systemDoor
          ? { kind: 'system', id: systemDoor.moduleId as ModuleId }
          : connectionId
            ? { kind: 'connection', id: connectionId }
            : { kind: 'principal', id: principal };
      // D-96 (#3436): the roles a person holds for this one call, read from this scope's definitions.
      const carried = delegation?.roles;
      // #4361 row 6: a recorded read's checker reads the directory through a reader that marks it.
      const ownChecker = recorder ? this.checkerOver(outside) : this.checker;
      const checker = carried !== undefined && carried.length > 0 && subject.kind === 'principal' && !systemActor
        ? withCallRoles(ownChecker, { principal, scopeId }, () =>
            callRolesOf(carried, (key) => this.controlPlaneReader(outside).getRole(tenantId, key)))
        : ownChecker;
      const derivedActor = actorOf(subject);
      // #304: entitlement reads pick the same local-vs-RPC reader the permission checker
      // uses (projected scope → local table; console-managed → CP over RPC), resolved per
      // call so a scope that flips to 'local' is picked up without rebuilding the context.
      const entitlementReader = () => this.controlPlaneReader(outside);
      // K-34: the checks that passed in THIS operation (a fresh context is built per
      // invoke, so this does not leak across operations). `emit` snapshots it; a
      // system/override actor is unconditionally allowed, so its checks are not recorded.
      const passed: EventAuthorization[] = [];
      // K-42: the two-actor stamp, computed once per operation. Every record this
      // operation writes about who did what carries it, and module code can
      // neither add it nor drop it.
      const stamp = impersonation ? impersonationStampOf(impersonation) : undefined;
      // #3176: the app acting for the person, computed once on the same terms.
      const delegationStamp = delegation ? delegationStampOf(delegation) : undefined;

      /**
       * The scope host's half of `ctx.atomic` (#770) — everything else is the
       * kernel's (`createAtomic`).
       *
       * The DO runtime FORBIDS `SAVEPOINT` through `sql.exec` outright ("please
       * use the state.storage.transaction() or state.storage.transactionSync()
       * APIs"), so this is not the pure adapter's mechanism spelled differently:
       * it is the nested async transaction, which workerd rolls back correctly
       * even across an `await`. `depth` is therefore unused here — the runtime
       * owns that stack itself. It is exactly this asymmetry that makes `RunSub`
       * closure-shaped rather than an enter/rollback/release triple.
       */
      const runSub: RunSub = (_depth, fn) => this.revision.transaction(fn);

      // Lifted so `grant` reuses the SAME check the operation itself passes —
      // a delegation check that could differ from the operation's would be a
      // second opinion about what the caller holds.
      /**
       * The decision itself, recorded nowhere: what a check answers, and what the caller's fenced
       * roots are judged by (K-85), so judging them adds no authorization to the invocation's events.
       */
      const decideRaw = async (permission: PermissionKey, entity?: EntityRef): Promise<Decision> => {
        if (withheld?.has(permission) || outsideCeiling(ceiling, permission)) {
          return { allowed: false as const, checked: permission, node: { tenantId, scopeId } };
        }
        if (systemActor) {
          return {
            allowed: true as const,
            proof: [
              {
                subject: objectRef.parse(
                  `system:${systemActor.system.replace(/[^a-zA-Z0-9_.-]/g, '-')}`,
                ),
                relation: `granted:${permission}`,
                object: objectRef.parse(`scope:${scopeId}`),
              },
            ],
          };
        }
        return checker.check(subject, permission, { tenantId, scopeId }, entity);
      };
      /**
       * K-85 (#4855): the marked entities this caller is fenced from, judged once per invocation by
       * its own check, on its first check — the pure adapter's rule, word for word. `ctx.page` and
       * `ctx.search` are synchronous and cannot ask, so before that first check every mark fences.
       */
      let fenced: readonly string[] | undefined;
      /** The instant a fenced read judges parent edges live at: the invocation's own. */
      const fenceAt: string = at;
      const marksNow = (): Requirement[] => {
        const any = anyRequirementQuery();
        if (sql.exec(any.sql, ...any.params).toArray().length === 0) return [];
        const all = allRequirementsQuery();
        return sql.exec(all.sql, ...all.params).toArray() as unknown as Requirement[];
      };
      const fencedRoots = async (): Promise<readonly string[]> =>
        (fenced ??= systemActor ? [] : await fencedRootsOf(marksNow(), decideRaw));
      const fencedNow = (): readonly string[] => {
        if (systemActor) return [];
        const marks = marksNow();
        if (marks.length === 0) return [];
        return fenced ?? [...new Set(marks.map((m) => m.entity))];
      };
      /** After a write that can change who is fenced (a mark, a grant): judged again, now. */
      const refence = async (): Promise<void> => {
        fenced = undefined;
        await fencedRoots();
      };
      const decideUncounted = async (unparsed: PermissionKey, entity?: EntityRef) => {
        // #1642: parsed before the system actor's early return, which never reaches
        // the checker — a cast key would otherwise become that path's proof relation.
        const permission = assertPermissionKey(unparsed);
        const decision = await decideRaw(permission, entity);
        if (fenced === undefined && !systemActor) await fencedRoots();
        if (decision.allowed && !systemActor) {
          const grant = grantRefFromProof(permission, decision.proof);
          const entry: EventAuthorization = grant ? { permission, grant } : { permission };
          if (!passed.some((p) => p.permission === entry.permission && p.grant === entry.grant)) {
            passed.push(entry);
          }
        }
        return decision;
      };
      // #2387: every check this context makes is counted, the kernel's own verbs' included.
      const runCheck: OperationContext['check'] = checks ? countChecks(decideUncounted, checks) : decideUncounted;

      const runCanAssign = async (roleKey: string) => {
        // #2430: the answer a person's door would give — a role carrying a reserved key is refused.
        const refused = await this.reservedRoleRefusalFor(tenantId, roleKey, 'person');
        if (refused) throw substratError('forbidden', refused);
        const bound = await this.assignmentBound(subject, tenantId, scopeId, roleKey, ceiling);
        if (!bound) {
          throw unknownRoleError(roleKey);
        }
        return bound;
      };

      // ctx.emit's writer, and the kernel's own events' (#1864): one path to the outbox, with the
      // reserved-type refusal applied to module code only. Never handed to module code as-is.
      const writeEvent = (event: DomainEventInput, author: 'module' | 'kernel'): void => {
        assertImpersonationWrites(impersonation, 'ctx.emit');
        // A kernel event rides a verb that asked `assertWrites` itself (an archive, a grant).
        if (author === 'module' && pausedUntil !== null) throw allowancePauseWriteRefusal('ctx.emit', pausedUntil);
        const parsed = domainEventInput.parse(event);
        // #1864: a kernel-authored type is the kernel's to write — module code cannot forge one.
        if (author === 'module') assertModuleEmittableType(parsed.type);
        else assertKernelAuthoredType(parsed.type); // a new kernel event must join the reserved set
        // #1672: the COMPLETE parsed event — entity id, type and subject as well as payload.
        assertNoSecret('ctx.emit', parsed, minted);
        // Process v0: a write announcing itself on an entity a process holds is refused, unless it
        // is that process's own step or an operation the holding run admits.
        refuseHeldEntity(doSpineSql(sql), parsed.entity, at, processPass, operation);
        const full = domainEvent.parse({
          ...parsed,
          // #956: from the operation's instant, not a second reading of the clock.
          // `ORDER BY id` is how the outbox and every timeline page, so an id whose
          // timestamp disagreed with its own `occurredAt` sorted the log by a clock
          // nothing else in the operation used.
          id: eventId.parse(mintEventId(Date.parse(at))),
          occurredAt: at,
          tenantId,
          scopeId,
          actor: systemActor ?? derivedActor,
          ...(passed.length ? { authorization: passed.map((p) => ({ ...p })) } : {}),
          ...(stamp ? { impersonation: stamp } : {}),
          ...(delegationStamp ? { delegation: delegationStamp } : {}),
          // #1231: kernel-stamped like the two above — `domainEventInput.parse`
          // already stripped anything module code tried to smuggle under this key.
          ...(operation ? { operation } : {}),
        });
        sql.exec(
          `INSERT INTO _substrat_outbox
             (id, type, schema_version, occurred_at, tenant_id, scope_id, actor,
              entity_type, entity_id, pii_class, subject_id, authorization,
              impersonation, delegation, operation, version, caused_by, invocation_id, trace_id, entity_seq, payload)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${ENTITY_SEQ_SQL}, ?)`,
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
          // #1242: script configuration, not envelope data — the version is a fact
          // about the deploy, so it never rides `DomainEvent` for module code to
          // branch on; it exists for the observability joins the column serves.
          this.env.SUBSTRAT_VERSION_ID ?? null,
          // #1237: the delivery this context was built for, if any — passed in, never read
          // off the DO (#2055). A fact about the surrounding dispatch, never envelope data
          // module code could set or branch on.
          delivery?.causedBy ?? null,
          // #1237: a fact about the surrounding CALL, like the version above.
          this.invocationId,
          // §11: the call's trace, a fact about the call like the invocation above.
          this.traceId,
          // K-75: the event's place in its entity's own stream.
          ...entitySeqParams(full.entity),
          full.payload === undefined ? null : JSON.stringify(full.payload),
        );
      };
      // #2192: the call's invocation id, one reader for `ctx.log` and `ctx.requestId` — through
      // the DO, not `this` inside the literal below, which is the context.
      const requestIdNow = (): string | null => this.invocationId ?? delivery?.invocationId ?? null;
      const ctxRef: OperationContext = {
        tenantId,
        scopeId,
        // #1672: a capability's own id stands in so the type holds — it is not a person, and
        // the event actor says what it is instead. Every other door passes its own value.
        principal: capabilityId ? (capabilityId as unknown as PrincipalId) : principal,
        verifiedEmail: verifiedEmail ?? null,
        // K-63: the platform's profile copy, read for this scope only, through the one kernel function.
        personProfile: (person: PrincipalId) => {
          if (options.personProfiles !== undefined) outside?.('a person profile');
          return readPersonProfile(
            options.personProfiles === undefined ? undefined : (at) => options.personProfiles!(this.env, at),
            { tenantId, scopeId, principal: person },
          );
        },
        pageContinuation: (list, query) => visibleContinuation(
          this.continuationStore(impersonation?.mode !== 'read-only' && !this.isCopy(), answers),
          { scopeId, principal: `${subject.kind}:${subject.id}`, operation: operation ?? 'kernel', list, query },
          Date.now,
          () => ctxRef.log.info('legacy filtered-list cursor accepted', { list }),
          impersonation?.mode !== 'read-only' && !this.isCopy(),
        ),
        // D-88: read-only while paused (`pausedSql`), outermost so no write reaches the guards below.
        sql: ((moduleSql: ScopedSql) => (pausedUntil === null ? moduleSql : pausedSql(moduleSql, pausedUntil)))(guardSecrets(
          doScopedSql(
            sql,
            statefulTablesOf(statePlans),
            // #119 / #2090: after runtime DDL, inside this operation's transaction, what the kernel
            // derived onto any table is repaired — and a lost state column fails the operation.
            derivesAnything(this.derivedPlans())
              ? () => afterRuntimeDdl(doSpineSql(sql), (ddl) => this.runScript(ddl), this.derivedPlans())
              : undefined,
          ),
          minted,
        )),
        now: recorder
          ? () => {
              recorder.record.clock = true;
              return at;
            }
          : () => at,
        // #1746/#1747: the host stamps who and where; module code supplies only the template
        // and its fields. A consumer runs under the system override, so it logs as `system`.
        // The invocation id is read per call, as the DO holds it for the queued body's length.
        log: moduleLog({
          tenantId,
          scopeId,
          operation: operation ?? null,
          invocationId: requestIdNow,
          principalKind: systemActor ? 'system' : subject.kind,
          // The string-safe redaction: `redactSecrets` parses its serialization back, and a
          // log's text is not JSON.
          redact: (text) => redactSecretText(text, minted),
          // #2762: counted only inside an `invoke` (and the tail it runs inline).
          onLine: () => {
            if (this.logTally) this.logTally.logLines += 1;
          },
        }),
        // #2192: the same id the log lines carry.
        get requestId() {
          return requestIdNow();
        },
        emit: (event: DomainEventInput) => writeEvent(event, 'module'),
        requestPlatform: (request: PlatformRequestInput): PlatformRequestId => {
          assertWrites('ctx.requestPlatform');
          const input = platformRequestInput.parse(request);
          // #1672: the COMPLETE parsed request — its `kind` is persisted as surely as its payload.
          assertNoSecret('ctx.requestPlatform', input, minted);
          // #1474: a platform-authored kind (`sweep-runs`) never comes from module code —
          // the sweeper enqueues it through `enqueueSweepRuns`, which does not pass here.
          assertModuleEnqueueableKind(input.kind);
          // Backpressure (platform-intents.md): refuse when the scope already holds too many pending
          // intents, so a stuck or runaway vertical cannot flood the platform drain.
          // #3365: routed connector deliveries are not counted — they have a room of their own
          // (`MAX_PENDING_CONNECTOR_DISPATCHES`), so a connector backlog never refuses this call.
          // Nor are the sweeper's reports, which have theirs (`MAX_PENDING_SWEEP_RUNS`).
          // `MODULE_INTENT_ROOM_SQL` is the one count, shared with the SQLite host.
          // B18: a scope whose intents its broker owns has the broker's back-pressure instead, and
          // refuses at nothing: the drain reads its pending intents in pages (#4183), so no read grows
          // with them.
          const payloadText = JSON.stringify(input.payload ?? null);
          const requestedBy = systemActor ?? derivedActor;
          const requestedByText = JSON.stringify(requestedBy);
          const stampText = stamp ? JSON.stringify(stamp) : null;
          if (!this.intentCapsLifted()) {
            const pending = Number(
              (
                sql
                  .exec(MODULE_INTENT_ROOM_SQL, ...MODULE_INTENT_ROOM_PARAMS)
                  .toArray()[0] as { c: number }
              ).c,
            );
            assertPlatformRequestRoom(pending);
          }
          const id = platformRequestId.parse(this.mintIntentId());
          sql.exec(
            `INSERT INTO _substrat_platform_requests
               (id, kind, payload, requested_by, impersonation, status, attempts, requested_at)
             VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`,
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
        // predicate is needed or possible: the DO IS the scope.
        platformRequests: (filter?: PlatformRequestFilter): PlatformRequestEntry[] => {
          const q = platformRequestHistoryQuery(filter);
          // The kernel's decoder, the one the coordinator maps the RPC's rows with (#1588):
          // tolerant, so one undecodable row cannot hide this scope's other intents from it.
          return (sql.exec(q.sql, ...q.params).toArray() as unknown as PlatformRequestRawRow[]).map(
            platformRequestOf,
          );
        },
        // #901. Mirror of the pure adapter, and the reason the contract suite
        // runs on both: the query is ordinary SQL, but it is only a seek rather
        // than a scan because of an index in spine DDL that workerd's regulator
        // has to permit — which no amount of local green would surface.
        versionOf: (entity: EntityRef): EntityVersion | null => {
          const q = entityVersionQuery(entity);
          return entityVersionOf(
            sql.exec(q.sql, ...q.params).toArray() as unknown as EntityVersionRow[],
          );
        },
        check: runCheck,
        grantedEntities: async (unparsed, entityType, options) => {
          const permission = assertPermissionKey(unparsed);
          return grantedEntitiesForContext(
            checker, subject, permission, { tenantId, scopeId }, entityType, options, runCheck, withheld,
            Boolean(systemActor), ceiling, fencedRoots,
          );
        },
        canAssign: runCanAssign,
        // #827. Mirror of the pure adapter: the plan comes from registration, the
        // rows from this DO's own SQLite, and the index is maintained by triggers
        // that workerd's regulator has to permit — which is exactly what the
        // contract suite proves here and cannot prove anywhere else.
        search: (entityType: string, term: string, options?: SearchOptions): SearchHit[] => {
          const plan = searchPlans.get(entityType);
          if (!plan) throw new NotSearchable(entityType);
          const q = searchQuery(
            plan,
            searchMatchExpression(term, plan.tokenizer),
            searchLimit(options?.limit),
            // #119: active rows unless the archive is asked for.
            searchStateWhere(statePlans, entityType, options?.view),
            options?.where,
            // K-85: never a hit the caller is fenced from.
            { roots: fencedNow(), now: fenceAt },
          );
          return (sql.exec(q.sql, ...q.params).toArray() as unknown as { id: string; rank: number }[]).map(
            (row) => ({ entityType, id: row.id, rank: row.rank }),
          );
        },
        /**
         * #811. Mirror of the pure adapter, and the reason the contract suite runs
         * on both: the walk is ordinary SQL, but the indexes behind it are created
         * by DDL that workerd's regulator has to permit — which no amount of local
         * green would surface.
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
            // K-85: never a row the caller is fenced from, in the page or in its total.
            fenced: fencedRowsPredicate(entityType, plan.idColumn, fencedNow(), fenceAt),
          });
          const rows = sql.exec(q.sql, ...q.params).toArray() as unknown as Record<
            string,
            unknown
          >[];
          // `pageOf`'s rule, and each row's own cursor when asked (#2073).
          const mint = (row: T) =>
            cursorOf(row as Record<string, unknown>, q.sortColumn, plan.idColumn, q.order, q.view);
          // K-75: read in the same synchronous step as the rows, so no event falls between them: the
          // position, and each row's newest number (#4511).
          const at = params.position
            ? {
                position: streamPosition({ sql: doSpineSql(sql) }, params),
                rowSequences: rowSequencesOf({ sql: doSpineSql(sql) }, entityType, rows.map((r) => String(r[plan.idColumn]))),
              }
            : {};
          if (!params.total) return { ...pageOf(rows as T[], limit, mint, params.rowCursors), ...at };
          const counted = sql
            .exec(q.countSql, ...q.countParams)
            .toArray() as unknown as { n: number }[];
          return { ...countedPageOf(rows as T[], limit, mint, counted[0]?.n ?? 0, params.rowCursors), ...at };
        },
        /**
         * Delegate a permission this caller holds onto one entity — see the
         * kernel's `OperationContext.grant` for why the verb exists.
         *
         * Same two guardrails as the pure adapter: entity-narrowed only, and
         * re-checked against the caller's own decision so it delegates rather
         * than elevates.
         */
        grant: async (principal: PrincipalId, permission: PermissionKey, entity: EntityRef) => {
          assertWrites('ctx.grant');
          entityObjectRef(entity, 'ctx.grant'); // #1856: a tuple the walk can read back
          // #2430: whoever the caller is — a system actor passes guardrail 2 by construction.
          const reserved = reservedGrantRefusal([permission], this.reservedKeys);
          if (reserved) throw substratError('forbidden', reserved);
          const held = await runCheck(permission, entity);
          if (!held.allowed) {
            throw new PermissionDenied(
              `cannot grant '${permission}' on ${entity.entityType}:${entity.entityId} — ` +
                'the caller does not hold it there (a grant delegates, it never elevates)',
            );
          }
          // #2071: an explicit grant, so it clears a tombstone `revoke` left.
          writeExplicitTupleIn(this.switchSql(), `principal:${principal}`, `granted:${permission}`, `${entity.entityType}:${entity.entityId}`, { kind: 'delegated' });
          await refence();
        },
        /**
         * Deliberately NOT the #1856 grammar check `grant` and `link` make: a revoke writes
         * nothing the walk must read back, and a grant stored before that check existed must
         * stay removable.
         */
        revoke: async (principal: PrincipalId, permission: PermissionKey, entity: EntityRef) => {
          assertWrites('ctx.revoke');
          const held = await runCheck(permission, entity);
          if (!held.allowed) {
            throw new PermissionDenied(
              `cannot revoke '${permission}' on ${entity.entityType}:${entity.entityId} — ` +
                'the caller does not hold it there',
            );
          }
          // K-21 (#2071): a tombstone, never a delete — a declared shape's top-up must be
          // able to tell a key taken back from one never held.
          const r = delegatedRevokeSql(principal, permission, `${entity.entityType}:${entity.entityId}`, at);
          sql.exec(r.sql, ...r.params);
          await refence();
        },
        // K-85 (#4855): a second key on part of the scope — the pure adapter's guardrails.
        requireKey: async (entity: EntityRef, unparsed: PermissionKey) => {
          assertWrites('ctx.requireKey');
          entityObjectRef(entity, 'ctx.requireKey');
          const permission = assertPermissionKey(unparsed);
          const reserved = reservedGrantRefusal([permission], this.reservedKeys);
          if (reserved) throw substratError('forbidden', reserved);
          assertHeldForMark(await runCheck(permission, entity), 'mark', permission, entity);
          const q = requireKeySql(entity, permission);
          sql.exec(q.sql, ...q.params);
          await refence();
        },
        releaseKey: async (entity: EntityRef, unparsed: PermissionKey) => {
          assertWrites('ctx.releaseKey');
          const permission = assertPermissionKey(unparsed);
          assertHeldForMark(await runCheck(permission, entity), 'release', permission, entity);
          const q = releaseKeySql(entity, permission, at);
          sql.exec(q.sql, ...q.params);
          await refence();
        },
        // The invocation's changed rows (#4103 follow-up): a rolled-back sub-transaction's are recorded as
        // discarded, so a held entity's watch counts only what the operation kept.
        atomic: createAtomic(runSub, {
          passed,
          signals,
          ...(answers ? { changes: { tally: answers, total: () => totalChanges(doSpineSql(this.sql)) } } : {}),
          // D-90: a rolled-back sub-transaction's process starts are not the call's.
          started: () => this.jobsStarted,
        }),
        noteTransition: noteTransitionInto(signals),
        // #3540: the schedule named is due no later than `due`, written in this operation's transaction.
        scheduleDue: (operation: string, due: Instant) => noteScheduleDue(doSpineSql(sql), this.dueSchedules, operation, due),
        // #2996 (K-64): the proof a store call needs, written once in the kernel. The declared key is
        // checked as the caller (a consumer's system actor is refused: its checks allow everything).
        storeProof: (binding: string, operation: string) =>
          mintStoreProof(
            {
              sql: doSpineSql(sql),
              subject,
              consumer: Boolean(systemActor),
              // The mint's own instant, so the proof's minute starts when it is minted.
              now: instant.parse(new Date().toISOString()),
              check: runCheck,
              assertWrites,
              minted,
              keyOf: (b, o) => storeOperationKeyOf(options.permissions?.stores, b, o),
            },
            binding,
            operation,
          ),
        // #4315: a person's read of one item at its source, proven for the platform to redeem. Written
        // once in the kernel; a consumer, a non-principal and an agent's call are refused there.
        sourceItems: {
          mintRead: (input) =>
            mintSourceRead(
              {
                sql: doSpineSql(sql),
                subject,
                consumer: Boolean(systemActor),
                // §4.2: a call an app or an agent makes for the person (the MCP surface's person
                // exchange, a peer's call, any delegation) mints no link, which would reach that caller.
                throughAgent: delegation !== undefined,
                now: instant.parse(new Date().toISOString()),
                check: runCheck,
                assertWrites,
                minted,
                readOf: (provider) => this.sourceReadPolicies.get(provider),
              },
              input,
            ),
          // #4315: an upload's start, and each later call of it, proven for the platform to redeem.
          mintUpload: (input) =>
            mintSourceUpload(
              {
                sql: doSpineSql(sql),
                subject,
                consumer: Boolean(systemActor),
                throughAgent: delegation !== undefined,
                now: instant.parse(new Date().toISOString()),
                check: runCheck,
                assertWrites,
                minted,
                writeOf: (provider) => this.sourceWritePolicies.get(provider),
              },
              input,
            ),
          continueUpload: (sessionId, step) =>
            continueSourceUpload(
              {
                sql: doSpineSql(sql),
                subject,
                consumer: Boolean(systemActor),
                throughAgent: delegation !== undefined,
                now: instant.parse(new Date().toISOString()),
                check: runCheck,
                assertWrites,
                minted,
                writeOf: (provider) => this.sourceWritePolicies.get(provider),
              },
              sessionId,
              step,
            ),
        },
        // #1672: mint / revoke / list, written once in the kernel — the pure adapter hands
        // the same function the same four things. The raw spine seam (the kernel's own write
        // to `_substrat_capabilities`), the operation's OWN check, and `ctx.emit`. A
        // consumer's override actor is passed as the system actor it is, so a consumer
        // cannot mint: its checks allow unconditionally, which would make "the minter holds
        // it" vacuous.
        capabilities: createCapabilityVerbs({
          sql: doSpineSql(sql),
          subject: systemActor ? { kind: 'system', id: systemActor.system as ModuleId } : subject,
          now: at,
          check: runCheck,
          // D-96: a capability outlives the call, so it rests on what the minter holds without it.
          ...(checker !== this.checker
            ? { standing: (permission: PermissionKey, entity?: EntityRef) => this.checker.check(subject, permission, { tenantId, scopeId }, entity) }
            : {}),
          emit: (event) => writeEvent(event, 'kernel'),
          isOperation: (name) => this.operations.has(name),
          assertWrites,
          minted,
        }),
        // Upload links: mint / revoke / list, written once in the kernel — the same four things
        // `capabilities` is handed, and the same consumer-is-system-actor rule.
        // D-85: start or join a declared job's run, in this transaction, checked as the caller. The
        // commit's `notePurgeDue` then arms the scope's alarm for it (`jobRunDueAt`).
        jobs: createJobVerbs({
          sql: doSpineSql(sql),
          // #2993: only the jobs of the modules this scope's type runs; the drive keeps the whole map.
          jobs: scopeTypePlan.declared ? new Map([...this.declaredJobs].filter(([, j]) => this.runs(j.moduleId))) : this.declaredJobs,
          check: (permission, entity) => runCheck(permission, entity),
          targetOf: (operation) => this.operationTarget.get(operation),
          now: at,
          mintId: ulid,
          assertWrites,
          subject: systemActor ? { kind: 'system', id: systemActor.system as ModuleId } : subject,
          ...(impersonation
            ? { onBehalf: 'impersonation' as const }
            : delegation || ceiling
              ? { onBehalf: 'delegation' as const, ...(processDelegationOf(delegation) ? { startedUnder: processDelegationOf(delegation)! } : {}) }
              : {}),
          // D-96: a process run outlives the call, so its start rests on what the person holds without it.
          ...(checker !== this.checker
            ? { standing: (permission: PermissionKey, entity?: EntityRef) => this.checker.check(subject, permission, { tenantId, scopeId }, entity) }
            : {}),
          minted,
          ...(answers ? { answers } : {}),
          // §6 row 30: the call's trace, recorded on a run it starts.
          traceId: this.traceId,
          // D-90: noted for the call's `onProcessStarted`, when it asked.
          onProcessStarted: (started) => this.jobsStarted?.push(started),
          // D-90, rule 12: a queued peer call may start a process as the calling app.
          queued: this.queued,
        }),
        attachments: createAttachmentVerbs({
          sql: doSpineSql(sql),
          subject: systemActor ? { kind: 'system', id: systemActor.system as ModuleId } : subject,
          now: at,
          check: runCheck,
          emit: (event) => writeEvent(event, 'kernel'),
          assertWrites,
          minted,
          targetOf: (entityType) => {
            const gate = this.attachmentTargets.get(entityType);
            if (!gate) return undefined;
            const uploadLinks = this.uploadLinkPolicies.get(entityType);
            return uploadLinks ? { read: gate.read, write: gate.write, uploadLinks } : { read: gate.read, write: gate.write };
          },
        }),
        // K-16 / #1864: link and relink, written once in the kernel over the raw spine seam.
        ...createEntityEdgeVerbs({
          sql: doSpineSql(sql),
          relations,
          now: at,
          emit: (event) => writeEvent(event, 'kernel'),
          assertWrites,
          isUnreachableParent: (entity) => isUnreachableParent(doSpineSql(sql), statePlans, entity),
          // K-85 (#4855): a move off a marked part asks the marks' keys; a changed edge is judged again.
          fence: () => ({ roots: fencedNow(), now: fenceAt }),
          edgesChanged: () => {
            fenced = undefined;
          },
        }),
        // #119: archive and trash — the pure adapter's wiring, over the raw spine seam.
        ...createEntityStateVerbs({
          sql: doSpineSql(sql),
          plans: statePlans,
          now: at,
          check: runCheck,
          emit: (event) => writeEvent(event, 'kernel'),
          assertWrites,
        }),
        ...createTrashedReads({
          query: (q, params) =>
            sql.exec(q, ...(params as SqlStorageValue[])).toArray() as unknown as Record<string, unknown>[],
          listPlans,
          searchPlans,
          statePlans,
          check: runCheck,
          continuation: (entityType, params) => ctxRef.pageContinuation(
            `trash:${entityType}`, { ...params, view: 'trashed' },
          ),
        }),
        entitlement: async (key: string): Promise<EntitlementView | null> => {
          const held = await entitlementReader().listEntitlements(tenantId);
          return held.find((e) => e.key === key) ?? null;
        },
        entitlements: (): Promise<EntitlementView[]> => entitlementReader().listEntitlements(tenantId),
        // #687: seal a value to the connector that will receive it. Reads the PROJECTED
        // public key — the only half a scope ever holds — so a hosted vertical needs no
        // control-plane binding for this, exactly as it needs none for entitlements.
        //
        // Refuses rather than degrades when nothing is projected. A silently contactless
        // request is today's invisible failure in a new hat: the document starts at the
        // provider and reaches nobody, and nothing in the system says so.
        sealToConnection: async (provider: string, plaintext: string) => {
          const row = this.sql
            .exec(
              `SELECT key_id, public_key FROM _substrat_connection_keys
               WHERE tenant_id = ? AND provider = ?`,
              tenantId,
              provider,
            )
            .toArray()[0] as unknown as { key_id: string; public_key: string } | undefined;
          if (!row) {
            throw new ConnectionSealingKeyUnavailableError(
              provider,
              noSealingKeyMessage(provider, scopeId),
            );
          }
          return sealTo({ keyId: row.key_id, publicKey: row.public_key }, plaintext);
        },
      };
      kernelEmitters.set(ctxRef, (event) => writeEvent(event, 'kernel'));
      if (outside) markOutsideMembers(ctxRef, outside, () => this.permissionSourceIsRemote());
      // K-85: the fence a kernel read handed this context asks (the attachment search).
      registerContextFence(ctxRef, {
        judged: async () => ({ roots: await fencedRoots(), now: fenceAt }),
        current: () => ({ roots: fencedNow(), now: fenceAt }),
      });
      return ctxRef;
    }

    /** True once this scope has had entitlements projected at least once (#304) — the switch
     *  from trust-upstream to strict fail-closed entitlement enforcement on the local path. */
    private entitlementsEnforced(): boolean {
      const row = this.sql
        .exec(`SELECT value FROM _substrat_meta WHERE key = 'entitlements_enforced'`)
        .toArray()[0] as { value: string } | undefined;
      return row?.value === '1';
    }

    /** 'local' once this scope has been projected, else 'control-plane' (default). */
    private permissionSource(): 'local' | 'control-plane' {
      const row = this.sql
        .exec(`SELECT value FROM _substrat_meta WHERE key = 'permission_source'`)
        .toArray()[0] as { value: string } | undefined;
      return row?.value === 'local' ? 'local' : 'control-plane';
    }

    /**
     * Whether a check here reads the directory over RPC (#938, Codex #2077 r5): the same
     * choice `controlPlaneReader` makes per call, asked each time a live fan-out pass opens an epoch.
     */
    private permissionSourceIsRemote(): boolean {
      return this.permissionSource() !== 'local' && this.directoryCall() !== null;
    }

    /**
     * How this scope reads the directory a permission check reads, or null when it cannot. As an
     * object, its own `CONTROL_PLANE` over RPC, exactly as it always did. As a facet, whose env is
     * empty, through its supervisor (`ScopePlatformHandle.directory`), which holds the binding and
     * pins the tenant, and only while a call carrying the switch is inside (owner decision 2026-12-08,
     * #3466). With neither, the check reads the scope's local projection.
     */
    private directoryCall(): ((method: ScopeDirectoryMethod, ...args: unknown[]) => Promise<unknown>) | null {
      if (runtime === 'facet') {
        const handle = this.platformSwitches().directory === true ? this.platformHandle() : null;
        return handle ? (method, ...args) => handle.directory(method, args) : null;
      }
      const ns = this.env.CONTROL_PLANE;
      if (!ns) return null;
      const stub = ns.get(ns.idFromName('control-plane')) as unknown as Record<
        ScopeDirectoryMethod,
        (...a: unknown[]) => Promise<unknown>
      >;
      return (method, ...args) => stub[method](...args);
    }

    /**
     * The earliest `expires_at` after `now` in any local store a check or the parent walk
     * reads (#938, Codex #2077 r5), or null when nothing here lapses. Until then, no grant,
     * tenant tuple, parent edge or entitlement this scope holds can stop authorizing without
     * a write. Revoked rows are not excluded: an earlier bound only costs a re-check.
     */
    private authorityLapsesAfter(now: string): string | null {
      const row = this.sql
        .exec(
          `SELECT MIN(e) AS until FROM (
             SELECT MIN(expires_at) AS e FROM _substrat_tuples WHERE expires_at > ?
             UNION ALL SELECT MIN(expires_at) FROM _substrat_tenant_tuples WHERE expires_at > ?
             UNION ALL SELECT MIN(expires_at) FROM _substrat_entitlements WHERE expires_at > ?
           )`,
          now,
          now,
          now,
        )
        .toArray()[0] as { until: string | null } | undefined;
      return row?.until ?? null;
    }

    /**
     * The checker's tenant-tuple/role reader. Chosen **per call** (the source can
     * flip at runtime, and the checker holds this wrapper for the DO's lifetime):
     * a projected scope — or one with no `CONTROL_PLANE` binding to read — evaluates
     * from LOCAL storage (scope-local permissions); otherwise it reads the shared
     * directory DO over RPC (the pre-projection behaviour). Reading the marker is a
     * cheap local indexed lookup.
     */
    private controlPlaneReader(
      /** #4361 row 6: told just before a value is read from the directory, and may stop the read there. */
      outside?: (what: string) => void,
      /**
       * K-82: `'own-roles'` (the default) drops a person's tenant-node roles when this scope's roles
       * are its own, for a check inside the scope; `'keep'` reads them as they are, for a check at
       * the tenant node, where they are that node's own.
       */
      tenantRoles: 'own-roles' | 'keep' = 'own-roles',
    ): ControlPlaneReader {
      const pick = (): ControlPlaneReader => {
        const call = this.permissionSource() === 'local' ? null : this.directoryCall();
        if (!call) return createLocalControlPlaneReader(this.sql);
        outside?.('the directory');
        return {
          tenantTuples: (tenantId, subject, relationPrefix) =>
            call('tenantTuples', tenantId, subject, relationPrefix) as ReturnType<ControlPlaneReader['tenantTuples']>,
          getRole: (tenantId, key) => call('getRole', tenantId, key) as ReturnType<ControlPlaneReader['getRole']>,
          // The directory's `listEntitlements` returns raw rows (all keys, incl. expired) — a
          // different shape than the reader's view, so it is filtered and mapped here. Expiry is
          // applied at read, matching the local reader.
          listEntitlements: async (tenantId): Promise<EntitlementView[]> => {
            const now = new Date().toISOString();
            const rows = (await call('listEntitlements', tenantId)) as {
              entitlement_key: string;
              expires_at: string | null;
              quota: number | null;
              plan: string | null;
            }[];
            return rows
              .filter((r) => r.expires_at === null || r.expires_at > now)
              .map((r) => ({
                key: r.entitlement_key,
                plan: r.plan,
                quota: r.quota,
                expiresAt: r.expires_at as EntitlementView['expiresAt'],
              }));
          },
        };
      };
      return {
        // K-82: at a scope whose roles are its own, a person's tenant-node role confers nothing.
        tenantTuples: (tenantId, subject, relationPrefix) => {
          const rows = pick().tenantTuples(tenantId, subject, relationPrefix);
          if (tenantRoles === 'keep' || !this.ownsRoles()) return rows;
          // A directory RPC answers a workerd RPC promise, which is not an `instanceof Promise`.
          return Array.isArray(rows) ? withoutTenantRoles(rows) : Promise.resolve(rows).then(withoutTenantRoles);
        },
        // #1343 2b: inside the scope, the declared definition while its switch is on; never the
        // stored row, so no stored definition widens or narrows a role here.
        getRole: (tenantId, key) =>
          tenantRoles !== 'keep' && declaredRoles && options.declaredRoles!.when(this.env)
            ? Promise.resolve(declaredRoles.role(key))
            : pick().getRole(tenantId, key),
        listEntitlements: (tenantId) => pick().listEntitlements(tenantId),
      };
    }

    // -- scope-local permission projection (docs/architecture/scope-local-permissions.md) --
    // The write side of the local reader: the coordinator fans role/tuple changes
    // into a scope's own storage (Phase 2), then flips the source to 'local'. Public
    // RPC methods so `CloudflareScopeHost` (and the projection sweep) can call them.

    // #2531: no per-row role or tenant-tuple projection RPC. Every projected row arrives through
    // `applyProjection`, whose callers judge what they project (or fan out definitions already
    // judged), so no RPC writes a role row unjudged.

    /** Flip which reader the checker uses. 'local' makes projections authoritative. */
    async setPermissionSource(source: 'local' | 'control-plane'): Promise<void> {
      await this.queue.enqueue(() => {
        this.sql.exec(
          `INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES ('permission_source', ?)`,
          source,
        );
      });
    }

    /** `applyProjection`, its refusal answered as DATA so its code survives the hop (#113). */
    applyProjectionReply(...args: Parameters<ScopeDO['applyProjection']>): Promise<DoReply<SwitchedOff[]>> {
      return replyOf(() => this.applyProjection(...args));
    }

    /**
     * #2531: `applyProjectionReply` with the role set judged INSIDE the projection's unit, against
     * the roles, tombstones and seats this scope holds as it writes (`refuseRoleSetInUnit`). A
     * refusal writes nothing: no role row, tombstone, receipt, seat, switch or enforcement flip.
     * A method of its own, not an argument, so a host meeting a ScopeDO from before it is refused
     * by the runtime (no such method) before anything is written, rather than projecting unjudged.
     * The directory fan-out does not call it (K-55, #2531).
     */
    applyJudgedProjectionReply(judge: RoleJudge, ...args: Parameters<ScopeDO['applyProjection']>): Promise<DoReply<SwitchedOff[]>> {
      return replyOf(() => this.projectInUnit(judge, ...args));
    }

    /**
     * Replace this scope's projected view of a tenant's roles + tenant-level tuples
     * with a fresh snapshot, and make it authoritative (source = 'local'). A full
     * replace so it converges regardless of prior state — the coordinator's fan-out
     * and the reconciliation sweep both call it (scope-local-permissions.md Phase 2).
     * One enqueued unit, so no half-applied projection is ever visible to a check.
     */
    async applyProjection(
      tenantId: string,
      roles: { role_key: string; permissions: string; source: string; holder?: 'person' | 'system' | null }[],
      tuples: { subject: string; relation: string; object: string; expires_at: string | null; revoked_at: string | null }[],
      /** The tenant's entitlements (#304) — projected alongside roles/tuples so a hosted
       *  vertical reads them locally. **Preserve-on-undefined**: omitting it (a role-only
       *  re-projection like the restore repair) leaves the projected entitlements untouched,
       *  while passing a list — even `[]` — full-replaces them. This keeps pre-#304 callers
       *  from silently wiping a scope's entitlements. */
      entitlements?: { entitlement_key: string; expires_at: string | null; quota: number | null; plan: string | null }[],
      /** Scope-level tuples (e.g. the owner's role grant at provision) seated into
       *  `_substrat_tuples` in this SAME transaction, additively (#332). Preserve-on-undefined:
       *  omitting it leaves existing scope tuples untouched, so a role-only re-projection keeps
       *  the owner grant. Passing them here (rather than a follow-up `writeTuple`) is what makes
       *  provision atomic — the grant and the enforcement flip land together or not at all.
       *
       *  Seated, not replaced (#1659): a missing tuple is created, a revoked one stays revoked.
       *  `lockout_reseat` marks the one exception — the owner-of-record's seat, which is
       *  re-seated even over a revoke when the scope would otherwise hold no effective role
       *  grant (`hasEffectiveRoleGrant`). */
      scopeTuples?: {
        subject: string;
        relation: string;
        object: string;
        expires_at: string | null;
        lockout_reseat?: boolean;
      }[],
      /** The tenant's identity links (#406) — projected alongside the rest so a CP-less
       *  vertical's auth adapter resolves logins locally. Same preserve-on-undefined
       *  convention as `entitlements`: omitting it (a role-only re-projection like the
       *  restore repair) leaves projected links untouched; passing a list — even `[]` —
       *  full-replaces them, which is how an unlink reaches the scope. */
      identities?: { provider: string; external_id: string; principal_id: string; scope_id: string | null }[],
      /** Live connections' PUBLIC sealing keys (#687) — projected alongside the rest so a
       *  CP-less vertical can seal a value to a connector before emitting it. Same
       *  preserve-on-undefined convention as `entitlements` and `identities`: omitting it
       *  (a role-only re-projection like the restore repair) leaves projected keys
       *  untouched; passing a list — even `[]` — full-replaces them, which is how a
       *  revoked connection stops being sealable to. */
      connectionKeys?: ProjectedConnectionKeyRow[],
      /** The directory's recorded-off modules (#1742), switched off in THIS unit right after the
       *  seat, so no sweep can run the grants the seat just re-created. `scopeId` is the scope
       *  this projection provisions (the object of `scopeTuples`), never another. */
      switchOff?: RecordedOffCarry & { scopeId: string; at: string },
      /** Declared service subjects excluded only from human lockout repair (#1896). */
      serviceSubjects?: readonly string[],
    ): Promise<SwitchedOff[]> {
      return this.projectInUnit(undefined, tenantId, roles, tuples, entitlements, scopeTuples, identities, connectionKeys, switchOff, serviceSubjects);
    }

    /** `applyProjection`'s unit, its role set judged in it when `judge` is given (#2531). */
    private async projectInUnit(judge: RoleJudge | undefined, ...args: Parameters<ScopeDO['applyProjection']>): Promise<SwitchedOff[]> {
      if (await this.isReaped()) return [];
      // A projection that arrives after this scope was reaped is dropped, not
      // applied: writing it would recreate storage the platform deliberately
      // destroyed. Silent rather than throwing — the fan-out is a best-effort
      // convergence over many scopes and one dead sibling must not fail the others,
      // and a reaped scope converging to "nothing" IS convergence.
      // The whole body is synchronous storage work, so it is ONE transaction (#1738): the queue
      // serializes but does not roll back, and a role insert that throws part-way must not leave
      // the receipt (or a half-replaced role set) behind for `servesTenant` to trust.
      const switchedOff = await this.queue.enqueue(() => this.revision.transactionSync(() => this.projectionBody(judge && { judge }, ...args)));
      await this.armDueAtProjection(args[0]);
      return switchedOff;
    }

    /**
     * The projection's writes, synchronous, for a unit the caller holds: `projectInUnit`'s, or a
     * load's (`loadTables`, #2531), so a restore's role repair lands in the load's transaction.
     */
    private projectionBody(
      judgement: UnitJudgement | undefined,
      ...[tenantId, roles, tuples, entitlements, scopeTuples, identities, connectionKeys, switchOff, serviceSubjects]: Parameters<ScopeDO['applyProjection']>
    ): SwitchedOff[] {
      // #1738: the receipt `servesTenant` reads. First writer wins: absent or equal is written,
      // a receipt for ANOTHER tenant refuses the whole projection (K-3), before a single row
      // moves, so a misdirected projection can never re-point a scope or leave its roles behind.
      // A restore does not trip this: `importDump` keeps the destination's own receipt and
      // never the dump's (#2016), so the repair projection that follows finds its own tenant.
      // #2016: a scope with no receipt yet takes its first one only where its role rows agree
      // (`tenantVerdict`, the same reading the lifecycle back-fill uses), so a projection for
      // another tenant cannot pin a legacy scope to it.
      const { verdict, held } = this.tenantVerdict(tenantId);
      if (verdict === 'foreign') {
        throw substratError(
          'conflict',
          held !== null
            ? `applyProjection refused: this scope was provisioned for tenant ${held}, and a projection for tenant ${tenantId} would re-point it`
            : `applyProjection ${foreignTenant(held, tenantId)}`,
        );
      }
      // #2531: judged before the first write of the unit, on what the scope holds now.
      if (judgement) this.refuseRoleSetInUnit(tenantId, roles.map(roleShapeOfRow), judgement);
      // Written before any guard below can return early, so every projection leaves it.
      this.putMetaIfChanged(PROVISIONED_FOR_KEY, tenantId);
      // #2531: a role the new set leaves out is TOMBSTONED, not deleted: it keeps the keys and the
      // holder it had, and grants nothing (every reader skips a revoked row). Kept for good, as
      // evidence (K-21): the reserved-key rule reads a system-held tombstone as the stored
      // definition it was, so a release that drops a role and a later one that adds it back
      // are judged as one that kept it. A row already tombstoned keeps its first `revoked_at`;
      // a role the set names is written live again below, which clears it.
      //
      // Every table below is written as the DIFFERENCE between the snapshot and the rows this
      // scope stores, read in this unit: the end state is the full replace's, and an unchanged
      // projection writes nothing. Read from the stored rows, never from a digest of the last
      // snapshot, so a scope whose rows drifted is still repaired by the next reconcile.
      // Roles: every live role the set leaves out is tombstoned (a row already tombstoned keeps its
      // first `revoked_at`), and a role the set names is written live only where its stored row does
      // not already say exactly that.
      const holderOf = (r: ProjectedRoleRow) => (r.holder === 'system' ? 'system' : r.holder == null ? null : 'person');
      const wantRoles = new Map<string, ProjectedRoleRow>();
      for (const r of roles) wantRoles.set(r.role_key, r);
      const storedRoles = this.sql
        .exec(`SELECT role_key, permissions, source, holder, revoked_at FROM _substrat_roles WHERE tenant_id = ?`, tenantId)
        .toArray() as { role_key: string; permissions: string; source: string; holder: string | null; revoked_at: string | null }[];
      const roleRows = new Map(storedRoles.map((r) => [r.role_key, r]));
      const tombstonedAt = new Date().toISOString();
      for (const r of storedRoles) {
        if (r.revoked_at !== null || wantRoles.has(r.role_key)) continue;
        this.sql.exec(`UPDATE _substrat_roles SET revoked_at = ? WHERE tenant_id = ? AND role_key = ? AND revoked_at IS NULL`, tombstonedAt, tenantId, r.role_key);
      }
      for (const r of wantRoles.values()) {
        const h = roleRows.get(r.role_key);
        if (h && h.revoked_at === null && h.permissions === r.permissions && h.source === r.source && h.holder === holderOf(r)) continue;
        this.sql.exec(
          `INSERT OR REPLACE INTO _substrat_roles (tenant_id, role_key, permissions, source, holder, revoked_at)
           VALUES (?, ?, ?, ?, ?, NULL)`,
          tenantId,
          r.role_key,
          r.permissions,
          r.source,
          holderOf(r),
        );
      }
      convergeTenantRows(this.sql, PROJECTED_TENANT_TUPLES, tenantId, tuples);
      if (entitlements !== undefined) {
        this.replaceEntitlementsIn(tenantId, entitlements);
        // #304: once a scope has been projected WITH entitlements even once, its gate
        // switches from trust-upstream to strict fail-closed (a missing/expired key
        // denies). Left unset, a scope provisioned before #304 keeps trusting upstream
        // until a projection (fanOut / reconcile / re-provision) back-fills it — so the
        // enforcement flip is per-scope and never strands an un-back-filled scope.
        this.putMetaIfChanged('entitlements_enforced', '1');
      }
      // #406: identity links ride the same snapshot. Full replace, so an unlink is
      // durable against every later projection — unlike the compiled-in map this
      // replaces, where a version rollback silently resurrected a removed login.
      if (identities !== undefined) {
        convergeTenantRows(this.sql, PROJECTED_IDENTITY_LINKS, tenantId, identities);
      }
      // #687: connection sealing keys ride the same snapshot.
      if (connectionKeys !== undefined) this.replaceConnectionKeysIn(tenantId, connectionKeys);
      // #332: scope-level grants (the owner's role tuple at provision) are written in the
      // SAME enqueued unit as the projection and the enforcement flip below. Additive upsert
      // — NOT a full replace — so existing scope tuples are preserved. This is what keeps a
      // scope from ever being left "roles projected, permission_source=local, zero tuples" by
      // a write that lands the projection but drops before a follow-up owner grant.
      //
      // #1659: SEATED, so a reconcile creates what is missing and leaves a revoke alone. It
      // used to be `INSERT OR REPLACE … revoked_at = NULL`, which undid an operator's revoke
      // of the owner seat or of a `system:` schedule grant on the next reconcile. And a
      // module switched off (#1666) gets no `system:` grant seated, new or old.
      for (const st of scopeTuples ?? []) {
        if (this.seatIsNoOp(st)) continue;
        const seat = seatScopeTuple(st.subject, st.relation, st.object, st.expires_at);
        this.sql.exec(seat.sql, ...seat.params);
      }
      // #1659's one exception: the owner-of-record's seat comes back over a revoke when
      // No HUMAN holder remains — declared service subjects cannot prevent lockout repair.
      // That is the #332 lockout this path exists to repair. The flip guard below still
      // counts service authority; only the repair excludes the declared service subjects.
      // With any other effective holder, the revoke stands: a hand-over that seats a
      // successor before unseating the owner is not undone by the next promote. A holder of
      // a role the vertical no longer defines is NOT one — it passes no check, so it must
      // not stand in for the holder this repair exists to restore.
      if (roles.length > 0 && !this.hasEffectiveRoleGrant(tenantId, serviceSubjects)) {
        for (const st of scopeTuples ?? []) {
          if (!st.lockout_reseat) continue;
          this.sql.exec(
            `INSERT OR REPLACE INTO _substrat_tuples (subject, relation, object, expires_at, revoked_at)
             VALUES (?, ?, ?, ?, NULL)`,
            st.subject,
            st.relation,
            st.object,
            st.expires_at,
          );
        }
      }
      // #1742: the directory's recorded-off modules go back off HERE, after the seat and in
      // its unit. A wiped scope's seat has just re-created their `system:` grants (#1659), and
      // a re-assert arriving later from the control plane left a window in which this
      // deployment's own sweeper could fire them. Nothing runs between these two lines.
      const switched = switchOff ? switchRecordedOff(this.switchSql(), switchOff) : [];
      // #332: only switch on strict local enforcement when SOMEONE actually holds a role.
      // A projection that leaves role definitions but no effective principal→role grant would
      // make every check fail closed — a scope serving nothing but denials, unfixable from
      // inside. Leave `permission_source` as-is instead; a reconcile that restores the owner
      // grant re-runs this and flips safely. (A CP-less vertical uses the local reader
      // regardless of this flag, so the owner grant is written above in the same unit — this
      // guard is the belt to that suspenders, and it protects the CP-backed flip outright.)
      if (roles.length > 0 && !this.hasEffectiveRoleGrant(tenantId)) return switched;
      this.putMetaIfChanged('permission_source', 'local');
      return switched;
    }

    /**
     * Whether `seatScopeTuple` would change nothing for this tuple: its row is there and either
     * revoked (a seat leaves a revoke alone, #1659) or live with the same expiry. Anything else runs
     * the seat as before, switch-off predicate and all.
     */
    private seatIsNoOp(st: { subject: string; relation: string; object: string; expires_at: string | null }): boolean {
      const row = this.sql
        .exec(`SELECT expires_at, revoked_at FROM _substrat_tuples WHERE subject = ? AND relation = ? AND object = ?`, st.subject, st.relation, st.object)
        .toArray()[0] as { expires_at: string | null; revoked_at: string | null } | undefined;
      return row !== undefined && (row.revoked_at !== null || row.expires_at === st.expires_at);
    }

    /** A `_substrat_meta` value written only when it differs from the stored one, so an unchanged projection writes none. */
    private putMetaIfChanged(key: string, value: string): void {
      const row = this.sql.exec(`SELECT value FROM _substrat_meta WHERE key = ?`, key).toArray()[0] as { value: string } | undefined;
      if (row?.value === value) return;
      this.sql.exec(`INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES (?, ?)`, key, value);
    }

    /**
     * Resolve an external identity from this scope's projected links (#406) — the
     * CP-less auth adapter's read path, the local equivalent of the control plane's
     * `resolveIdentity`. A miss is `undefined`, which the caller must treat as an
     * unknown login (deny): an un-projected or stale-empty scope can only ever
     * refuse a legitimate login, never admit a revoked one.
     */
    async resolveProjectedIdentity(
      tenantId: string,
      provider: string,
      externalId: string,
    ): Promise<{ principal: string; scopeId: string | null } | undefined> {
      const row = this.sql
        .exec(
          `SELECT principal_id, scope_id FROM _substrat_identity_links
           WHERE tenant_id = ? AND provider = ? AND external_id = ?`,
          tenantId,
          provider,
          externalId,
        )
        .toArray()[0] as unknown as { principal_id: string; scope_id: string | null } | undefined;
      if (!row) return undefined;
      return { principal: row.principal_id, scopeId: row.scope_id };
    }

    /** True if some principal holds a role this scope can actually EXPAND — a live
     *  (non-revoked, unexpired) `role:<key>` tuple, at scope OR tenant level, whose key names a
     *  current, non-revoked role definition for this tenant. The one predicate behind both the
     *  #332 flip guard and #1659's owner re-seat in `applyProjection`; the query is the
     *  kernel's `effectiveRoleGrantQuery`, where it is tested against a real SQLite. A tuple
     *  for a role the vertical no longer defines counts for nothing, exactly as in the local
     *  checker, which expands a role only through its definition. */
    private hasEffectiveRoleGrant(tenantId: string, excludedSubjects?: readonly string[]): boolean {
      const q = effectiveRoleGrantQuery(tenantId, new Date().toISOString(), undefined, excludedSubjects);
      const row = this.sql.exec(q.sql, ...q.params).toArray()[0] as { effective: number } | undefined;
      return row?.effective === 1;
    }
  };
  // #3316: each RPC entry counts the rows it runs under its origin (`scope-work.ts`). `invoke` is
  // the vertical's own operation when a person or a connection calls it, and one of its declared
  // schedules when the platform's sweeper does (`systemModuleId`, its eighth argument) — a purge
  // schedule apart, since a binned row's purge is the platform's retention, not the vertical's work.
  // K-69 (#3540): a scheduled origin's point says whether the sweeper's cadence or the scope's own
  // due alarm ran it (`scopeWorkTrigger`), so a fixed cadence is counted in the cost per tenant.
  meterScopeWorkEntries(
    ScopeDO.prototype,
    (self) => (self as { scopeWork?: ScopeWorkMeter }).scopeWork,
    {
      invoke: (self, args) => {
        if (typeof args[7] !== 'string') return 'operation';
        const purges = (self as { purgeSchedules?: ReadonlyMap<string, unknown> }).purgeSchedules;
        return purges?.has(String(args[0])) ? 'purge' : 'schedule';
      },
    },
    (self) => (self as unknown as { scopeWorkTrigger(): ScopeWorkTrigger | null }).scopeWorkTrigger(),
  );
  // #3466: the supervisor's written RPC surface (`SCOPE_RPC_METHODS`) is exactly this class's public
  // methods, both ways. `keyof` never names a private member, so none can be listed; a public method
  // added here and not listed (or owned) fails this line, naming it.
  void (null as unknown as RpcSurfaceIs<
    Exclude<PublicMethodOf<InstanceType<typeof ScopeDO>>, ScopeRpcMethod | SupervisorOwnedMethod>,
    Exclude<ScopeRpcMethod, PublicMethodOf<InstanceType<typeof ScopeDO>>>
  >);
  // #3466: where each listed method takes its call's tenant (`SCOPE_CALL_TENANT_ARG`) is exactly
  // where this class takes a `TenantId`, both ways: a position that is not one, or a listed method
  // taking one that is in neither the table nor `SCOPE_TENANT_QUESTIONS`, fails this line, naming it.
  void (null as unknown as CallTenantArgsAre<
    MisplacedTenantArg<InstanceType<typeof ScopeDO>>,
    UntabledTenantArg<InstanceType<typeof ScopeDO>>
  >);
  return ScopeDO;
}

/**
 * The names of `T`'s public methods: what `keyof` sees, so never a private or `#private` member.
 * A `never`-typed member (the runtime's Durable Object brand) is a type tag, not a method.
 */
type PublicMethodOf<T> = {
  [K in Extract<keyof T, string>]: [T[K]] extends [never] ? never : T[K] extends (...args: never[]) => unknown ? K : never;
}[Extract<keyof T, string>];

/**
 * Holds when both are `never`: a public scope method on neither list (`Unlisted`), or a listed name
 * that is not a public scope method (`NotPublic`). Either names the offender in its error.
 */
type RpcSurfaceIs<Unlisted extends never, NotPublic extends never> = [Unlisted, NotPublic];

type CallTenantTable = typeof SCOPE_CALL_TENANT_ARG;
type ParamsOf<T, M extends PropertyKey> = M extends keyof T ? (T[M] extends (...args: infer A) => unknown ? A : never) : never;

/** The tabled methods whose parameter at the tabled position is not a `TenantId`. */
type MisplacedTenantArg<T> = {
  [M in keyof CallTenantTable]: [ParamsOf<T, M>[CallTenantTable[M]]] extends [TenantId] ? never : M;
}[keyof CallTenantTable];

/** The listed methods taking a `TenantId` that are in neither the table nor the questions. */
type UntabledTenantArg<T> = {
  [M in Exclude<ScopeRpcMethod, keyof CallTenantTable | (typeof SCOPE_TENANT_QUESTIONS)[number]>]: [
    Extract<ParamsOf<T, M>[number], TenantId>,
  ] extends [never]
    ? never
    : M;
}[Exclude<ScopeRpcMethod, keyof CallTenantTable | (typeof SCOPE_TENANT_QUESTIONS)[number]>];

/** Holds when both are `never`; either names the offender in its error. */
type CallTenantArgsAre<Misplaced extends never, Untabled extends never> = [Misplaced, Untabled];

/** #1343 2b: every key a listed or a registered module reserves, which declared roles are judged against. */
function reservedByListedAndRegistered(
  permissions: DeclaredPermissions | undefined,
  modules: readonly { manifest: Parameters<typeof noteReservedKeys>[1] }[],
): Set<string> {
  const reserved = new Set<string>();
  for (const m of [...(permissions?.modules ?? []), ...modules]) noteReservedKeys(reserved, m.manifest);
  return reserved;
}
