export type {
  AccessLogFilter,
  AttachmentSearchOptions,
  AttachmentUploadInput,
  UploadLinkRedeemInput,
  RedeemedUploadLink,
  AuditLogFilter,
  ConsumerHandler,
  ImportHandler,
  WithheldHandler,
  ExecutorDrainReport,
  ExecutorHandler,
  ExecutorOutcome,
  ExecutorScope,
  MembershipChange,
  MembershipChangeResult,
  ConnectorContext,
  ConnectorHandler,
  Clock,
  GuardPredicate,
  HostAdmin,
  ArchiveScopeOptions,
  ScopeSeatResult,
  ConnectionNamedBy,
  ConnectionOfTenant,
  ServingCheckClaim,
  MigrateScopeOutcome,
  ConnectionGrantsOf,
  ReconcileOutcome,
  MigrationFrontier,
  ModuleRegistration,
  EmittedPayload,
  ConsumersOf,
  EventContract,
  EventPayloadOf,
  EventTypeOf,
  TypedConsumerHandler,
  TypedConsumers,
  OperationContext,
  PageParams,
  OperationHandler,
  AppliedMigration,
  OpsFailureFilter,
  OpsFailureInput,
  KeptCopyResolution,
  ScopeScriptCopy,
  StoredChannelMove,
  ScopeCopyRole,
  ScopeCopyMoveConfirmation,
  IssueFilter,
  SweepRunFilter,
  SweepRunInput,
  ProvisionScopeInput,
  RoleFilter,
  FreshnessRegistration,
  FreshnessReport,
  OperationEntitlement,
  ScheduleRegistration,
  ScheduleRunReport,
  ScheduleSkipReason,
  ScheduleTick,
  ScopeAttachments,
  ScopedSql,
  ScopeFilter,
  FleetScopeFilter,
  FleetScopePage,
  ScopeHost,
  DeleteSnapshotOptions,
  ImportAnswer,
  TenantFilter,
  ScopeListing,
  UnreadableScopeRow,
  ScopeStub,
  ChildScopeCaller,
  PersonScopeOptions,
  ScopeStubOptions,
  InvokeOptions,
  EmittedEvent,
  EmittedReport,
  EmittedTransition,
  SqlMigration,
  SqlValue,
  TenantRelationalStore,
  TenantStoreProvisionInput,
  TenantStoreRecord,
} from './scope-host.js';
export {
  attachmentBlobKey,
  attachmentSha256,
  openAttachmentByteStream,
  putAttachmentBytes,
  resolveByteRange,
  type AttachmentOpenOptions,
  type BlobStoreProvisionInput,
  type ByteRangeSpec,
  type ByteSpan,
  type BlobStoreRecord,
  type OpenedAttachment,
  type OpenedAttachmentStream,
  type TenantBlobStore,
} from './attachment-bytes.js';
export {
  backoffAt,
  EXECUTOR_OWED_LIMIT,
  globalFetch,
  fetchLikeOf,
  resolveRetryPolicy,
  type ConnectorConnection,
  type ConnectorOptions,
  type ConnectorRequestInit,
  type ConnectorResponse,
  type ExecutorDeadLetter,
  type ExecutorOwed,
  type ExecutorRetryPolicy,
  type FetchLike,
  type ScopedConnectorConnection,
} from './connector-transport.js';
export {
  OPS_FAILURE_RETENTION_DAYS,
  SWEEP_RUN_RETENTION_DAYS,
  SWEEP_RUNS_INTENT_INDEX,
  sweepRunsIntentHasKind,
  ISSUE_RETENTION_DAYS,
  telemetryRetentionStatements,
  assertRowLimit,
  assertRowOffset,
  type TelemetryPruneReport,
  type MailFailureTextReport,
  MAIL_FAILURE_WITHHELD,
  clearMailFailureText,
} from './retention.js';
// #2732: the live-connection key, owner included, as both adapters build it.
export { CONNECTIONS_LIVE_INDEX, connectionsLiveIndexHasOwner } from './connection-live-index.js';
export { assertReapLeavesNoneManaged, refuseUnderDeletedManager, refuseWhileManaging } from './managed-tenants.js';
export { PAYER_ANCESTORS_MAX, payerOf, payerSql, provisioningChain, SERVING_PAYERS_DUE_OF_SQL } from './payer.js';
export { egressPolicyHeld, egressPolicyIn, egressPolicyWrite, type EgressPolicyWrite } from './egress-policy.js';
export { backgroundPauseReader, type BackgroundPauseReader } from './background-pause.js';
// #2732: a per-scope connection-grant revoke the serving deployment cannot take yet.
export { CONNECTION_GRANTS_TAKEN_BACK_SQL } from './connection-grants-read.js';
export { ConnectorRevokeUnsupported } from './connector-revoke.js';
export {
  isUpgradeRequest,
  isVouchedWithin,
  vouchedWithin,
  type VouchedWithin,
  checkedWithin,
  isCheckedWithin,
  type CheckedWithin,
  type LiveChange,
  type LiveFrame,
  type LiveNudge,
  type LiveReadSurface,
  type LiveUpgradeRequest,
} from './live-read.js';
export { EXPIRING_TUPLES_INDEX_DDL, GRANT_CHILDREN_INDEX_DDL } from './grant-scoped-read.js';
export {
  callReservedStoreOperation,
  storesFencedRefusal,
  callScopeStore,
  observeStoreCall,
  readStoreDump,
  replayStoreErasures,
  refuseStrayStoreCells,
  storeDumpPages,
  writeStoreDump,
  writeStoreDumpPages,
  proofCheckedStoreInvoke,
  storeOnBehalfUnverifiable,
  scopeStoreLifecycleOf,
  scopeStoreRunnersOf,
  type ReservedStoreCall,
  type ReservedStoreResult,
  type ScopeStoreAddress,
  type ScopeStoreHostOptions,
  type ScopeStoreLifecycle,
  type ScopeStoreRunner,
  type ScopeStoreStubOptions,
  type StoreCallReport,
  type StoreErasureReplay,
  type ErasureReapply,
  withErasureReapply, OWED_ERASURE_STAGE_MAX,
  OWED_ERASURE_REFUSAL, OWED_ERASURE_RETRY_GAP_MS, OWED_ERASURE_BACKOFF_FIRST_MS, OWED_ERASURE_BACKOFF_MAX_MS,
  owedErasureBackoffMs, erasureFailureClass,
  shreddedSubjectsOf,
  type ShreddedSubjects,
  type StoreStub,
} from './scope-store.js';
export type { GrantedEntitiesPage, GrantedEntityIdsMayRepeatPage } from './grant-scoped-read.js';
export type {
  ConnectionUseOutcome,
  ConnectionUseTiming,
  ConnectorCallErrorType,
  ConnectorCallRecord,
  ConnectorCallRecorder,
  CountingConnectorCallRecorder,
} from './connector-calls.js';
export {
  connectorCallRecord,
  noopConnectorCallRecorder,
  recordConnectorCall,
  settleConnectionUse,
} from './connector-calls.js';
export type {
  ConnectionContext,
  ConnectionSweepBinding,
  ConnectionSweepContext,
  ConnectionSweepOutput,
  ConnectionSweepScopeOutput,
  ConnectorUploadInput,
  ScopedConnectionContext,
} from './connection-context.js';
export { ConnectorRefusal, ConnectorWaitsForPerson, connectorPersonWaitOf, isConnectorRefusal } from './connection-context.js';
export { CREDENTIAL_WATCH_MIN_LENGTH, CredentialBindingRefusal, credentialBoundFetch, type CredentialBindingViolation, type CredentialBoundFetchOptions } from './credential-bound-fetch.js';
export {
  CLEARED_EMAIL_MARKER,
  SETTLED_MAIL_INDEX_DDL,
  clearSettledMail,
  MAIL_PERSON_DAYS,
  settledMailWithoutPerson,
  settledMailAnswer,
  storedMailMode,
  type SettledMailAnswer,
  type StoredMailMode,
  clearSettledEmailIn,
  clearSettledIntentIn,
  clearedEmailPayload,
  clearedIntentPayload,
  clearedMailInPayload,
  requestEmail,
  settlePlatformRequestIn,
  type EmailClearReason,
} from './email-intent.js';
export type { OutcomeEventStamp, PlatformRequestSettle } from './email-intent.js';
// K-58 step 6 (#3374): a consent round asked for by writing, never by calling up.
export { requestConnect, requestConnectCredential, requestConnectLink } from './connect-intent.js';
// K-58 step 6 (#3374 (d)(1)): the relay writes — bind, unbind, a link's revoke, the mail-in address — asked for by writing;
// and (#4828) a scope's revoke of its own connection.
export {
  requestConnectLinkRevoke,
  requestConnectionBind,
  requestConnectionRevoke,
  requestConnectionUnbind,
  requestMailInAddressChange,
} from './relay-intents.js';
export type {
  MailAddress,
  MailSender,
  MailSendResult,
  OutboundMail,
  OutboundMailAttachment,
} from './mail-sender.js';
export {
  COPY_CLAIM_SQL,
  COPY_RESTORE_FENCE_LAPSED,
  copyRestoreFence,
  copyRestoreFenceLapsed,
  COPY_OPEN_MOVES_SQL,
  otherMoveUntil,
  type CopyRestoreFence,
  BACKFILL_MOVE_ID,
  COPY_BACKFILL_SCOPE_SQL,
  COPY_BACKFILL_SQL,
  COPY_BACKFILL_SUPERSEDE_SQL,
  copyBackfillParams,
  copyBackfillRefusal,
  type ScopeCopyBackfillResult,
  type CopyBackfillScopeRow,
  type ErasureEpochStamp,
  SUBJECT_ERASURE_CLAIM_SQL,
  subjectErasureClaimParams,
  type SubjectErasureFence,
  COPY_EXPIRED_SQL,
  COPY_EXPIRED_FOR_TENANT_SQL,
  expiredScopeCopiesQuery,
  COPY_MOVE_RENEW_SQL,
  copyMoveRenewParams,
  PENDING_COPY_KEEP_ALIVE_SQL,
  pendingCopyKeepAliveParams,
  COPY_MOVE_CONFIRM_SQL,
  COPY_MOVE_LIVE_PREDICATE,
  SCOPE_SCRIPT_COPY_COLUMNS,
  copyMoveConfirmParams,
  copyMoveLiveParams,
  moveMarkOf,
  scopeScriptCopyOf,
  isLiveCopyState,
  STRANDED_COPY_STATE,
  STRANDED_MOVE_ID,
  SIGN_IN_RECORDS_MOVE_ID,
  COPY_SIGN_IN_RECORDS_INSERT_SQL,
  COPY_SETTLE_GUARD_SQL,
  COPY_STRAND_INSERT_SQL,
  type ScopeScriptCopyRow,
} from './scope-copy-ledger.js';
export {
  MOVE_FLIP_MS,
  MOVE_SEAL_MAX_MS,
  MOVE_SEAL_MS,
  judgeMoveSeal,
  moveSealInForce,
  moveUnheldOf,
  type MoveAwaits,
  type MoveSeal,
  type MoveSealAnswer,
  type MoveSealCall,
  type MoveUnheld,
} from './scope-move-seal.js';
export {
  SCRIPT_HOLDS_INDEX_DDL,
  scriptHoldsIn,
  type ScriptHoldScope,
  type ScriptHolds,
  type ScriptHoldsSql,
} from './script-holds.js';
export { STREAM_IDLE_TIMEOUT_MS, STREAM_MAX_DURATION_MS, deadlineFetch, type DeadlineOptions } from './deadline-fetch.js';
export {
  VERIFIED_STREAM_CHUNK_MAX_BYTES,
  bytesStream,
  connectorUploadBody,
  isSizedByteStream,
  knownLengthInit,
  knownLengthStream,
  runtimeSha256,
  witnessedStream,
  verifiedStream,
  type ByteBody,
  type ByteStream,
  type ByteStreamRead,
  type ByteStreamReader,
  type IncrementalSha256,
  type SizedByteStream,
} from './byte-stream.js';
export {
  consoleEntitlementDenialSink,
  entitlementDenial,
  entitlementDenialLine,
  refuseEntitlement,
  type EntitlementDenialFacts,
  type EntitlementDenialLine,
  type EntitlementDenialSink,
  type HeldEntitlement,
} from './entitlement-denial.js';
export {
  SCOPE_COPY_LEASE_MS,
  assertRedrainWindow,
  consumersFor,
  requiredEntitlementFor,
  executorOutcomeOf,
  parseValidationRecords,
  EMITTED_REPORT_CAP,
  SHIPPED_ACCESS_IDS_MAX,
  accessLogShipmentFields,
  type AccessLogShipment,
} from './scope-host.js';
export {
  noteTransitionInto,
  withTransitions,
  TRANSITION_REPORT_CAP,
  type TransitionTally,
} from './transition-notes.js';
export {
  appDeclarations,
  appDeclarationsOf,
  APP_DECLARATIONS_FORMAT,
  declaredApp,
  declaredModuleRegistration,
  moduleDeclaration,
  moduleDeclarationOf,
  MODULE_DECLARATION_FORMAT,
  type AppDeclarations,
  type DeclaredApp,
  type JobFacts,
  type ModuleDeclaration,
  type ProvisionData,
} from './module-declaration.js';
export {
  assertBoundOperations,
  boundOperationFactsOf,
  checkHeldOperationsOf,
  declaredOperations,
  operationsFor,
  sharedReadChecksOf,
  undeclaredOperations,
  type BoundOperationFacts,
  type BoundOperations,
  type HandlerMap,
} from './module-operations.js';
export {
  countChecks,
  noteUncheckedCompletion,
  REFUSE_UNCHECKED_OPERATIONS_KEY,
  UncheckedOperation,
  UNCHECKED_OPERATION_FINDING,
  UNCHECKED_OPERATION_TEMPLATE,
  type CheckTally,
} from './check-tally.js';
export {
  isSecretBoxConfigured,
  SecretBoxUnconfiguredError,
  unconfiguredSecretBox,
  webCryptoSecretBox,
} from './secret-box.js';
export type { SealedSecret, SecretBox } from './secret-box.js';
export { visibleContinuation, CONTINUATION_POSITION_CAP } from './visible-continuation.js';
export type { ContinuationBinding, ContinuationKey, ContinuationKeys, ContinuationPosition, ContinuationStore } from './visible-continuation.js';
export {
  ConnectionSealingKeyUnavailableError,
  generateSealingKeyPair,
  noSealingKeyMessage,
  openSealed,
  sealTo,
  sealingKeysForReach,
  SealedKeyUnavailableError,
} from './sealed-box.js';
export type { SealingKeyPair, SealingPublicKey } from './sealed-box.js';
export { createSubjectKeys } from './subject-keys.js';
export {
  guardSecretBox,
  secretBoxCanaryPreflight,
  secretBoxCanaryReceipt,
  type CanaryRead,
  type SecretBoxCanaryPreflightReport,
  type SecretBoxCanaryInspection,
  OLDEST_WRAPPED_SECRET_SQL,
  SECRET_BOX_CANARY_DDL,
  SECRET_BOX_CANARY_ID,
  SECRET_BOX_CANARY_MODES,
  type SecretBoxCanaryMode,
  type SecretBoxCanaryRecords,
} from './secret-box-canary.js';
export type { SubjectKeyRecords, SubjectKeyRow, SubjectKeys } from './subject-keys.js';
export { readableScopes, resolveScopeRecord } from './scope-record.js';
export type { ResolvedScopeRecord } from './scope-record.js';
// #2993: which modules a scope of each declared type runs, and the type a provision fixes.
// #2995: the parent link a provision-child writes, and the doors it decides.
export {
  childCallerActor,
  childDoorRefusal,
  childStoreCallerActor,
  childScopeRefusal,
  directAccessRefusal,
  HOME_SCOPE_TYPE,
  operationNotInScopeType,
  ownerRoleOfScopeType,
  PARENT_SCOPE_META_KEY,
  parentlessScopeRefusal,
  provisionedParent,
  provisionedScopeType,
  ROLE_NOT_ON_SCOPE_TYPE,
  roleNotOnScopeType,
  SCOPE_TYPE_META_KEY,
  scopeTypePlanOf,
  scopeTypePlanOfManifest,
  scopeTypeRoleRefusal,
  scopeTypeRuns,
} from './scope-types.js';
export type { HostScopeTypeDeclaration, ParentScopeFacts, ScopeAccess, ScopeTypePlan, ScopeTypeSource } from './scope-types.js';
export {
  assertAllowed,
  denyAllChecker,
  PermissionDenied,
  UNSAFE_allowAllChecker,
} from './permission-checker.js';
export { actorOf, asPrincipal, unknownRoleError } from './permission-checker.js';
export type { Holdings, PermissionChecker } from './permission-checker.js';
export {
  ancestorsWithin,
  byCheckedNode,
  createTupleEvaluator,
  grantedEntitiesForContext,
  memberAddedAudit,
  orgChangeBound,
  reachesWithin,
  relationPrefixRange,
  tenantCoverage,
} from './permission-eval.js';
export type {
  PermissionTupleReader,
  TenantDirectoryReader,
  PermissionTupleRow,
  ScopeTupleReader,
} from './permission-eval.js';
export {
  ACTIVE_CONTENT_TYPES,
  UPLOAD_LINK_DDL,
  UPLOAD_LINK_GONE,
  UPLOAD_LINK_REPLAY_MISMATCH,
  UPLOAD_LINK_TOO_LARGE,
  UPLOAD_LINK_TYPE_REFUSED,
  UPLOAD_LINK_WRONG_TARGET,
  createAttachmentVerbs,
  inspectUploadLink,
  isActiveContentType,
  isMediaTypeEssence,
  normalizeUploadMediaType,
  redeemOrReplayUploadLink,
  redeemUploadLinkInTransaction,
  uploadContentTypeAllowed,
} from './upload-link.js';
// #3139: download links — the table, the refusal reason, and the lookup both adapters redeem through.
export { DOWNLOAD_LINK_DDL, DOWNLOAD_LINK_GONE, resolveDownloadLink } from './download-link.js';
// #2996 (K-64): the store proof's table, its mint and its redemption, for both adapters.
export {
  SOURCE_READ_DDL,
  SOURCE_PROCESS_PER_PERSON_PER_HOUR,
  SOURCE_PROCESS_PER_PERSON_PER_MINUTE,
  SOURCE_READS_PER_PERSON_PER_HOUR,
  SOURCE_READS_PER_PERSON_PER_MINUTE,
  listSourceReads,
  mintSourceRead,
  redeemSourceRead,
  settleSourceRead,
  sourceReadRefused,
  type SourceReadAuditRow,
  type SourceReadMintInput,
  type SourceReadPolicy,
  type SourceReadRedeemDeps,
  type SourceReadVerbDeps,
} from './source-read.js';
// #4315: presigned uploads — the session, its proofs, redemption and settlement, for both adapters.
export {
  SOURCE_UPLOAD_DDL,
  continueSourceUpload,
  mintSourceUpload,
  redeemSourceUpload,
  settleSourceUpload,
  sourceUploadRefused,
  sourceWriteTypeAdmitted,
  type SourceUploadMintInput,
  type SourceUploadRedeemDeps,
  type SourceUploadRedeemExpect,
  type SourceUploadVerbDeps,
  type SourceWritePolicy,
} from './source-upload.js';
export { STORE_PROOF_DDL, appStoreProofMinter, confirmStoreProof, isAppStoreProofMinter, mintStoreProof, redeemStoreProof, type StoreProofVerbDeps } from './store-proof.js';
export type {
  AttachmentVerbDeps,
  AttachmentVerbs,
  UploadLinkInspection,
  UploadTarget,
} from './upload-link.js';
export {
  CAPABILITY_DDL,
  CAPABILITY_EXCHANGE_OPERATION,
  CAPABILITY_SESSION_PRUNE_BATCH,
  WITHHELD_SECRET,
  assertNoSecret,
  capabilityAttachmentWriteRefused,
  capabilityByIdQuery,
  capabilityTokenHash,
  checkBecomeInput,
  createCapabilityVerbs,
  exchangeCapability,
  exchangeBecomeLinkById,
  guardSecrets,
  mintBecomeCapability,
  mintCapabilitySecret,
  readCapabilityPage,
  plausibleSessionToken,
  plausibleCapabilitySecret,
  redactSecrets,
  redactSecretText,
  resolveCapabilitySession,
  revokeLinksOfErased,
  revokeCapabilityAsPlatform,
  CAPABILITY_BECOME_MINT_OPERATION,
  becomeMintCheck,
  readBecomeLinkStates,
  assertBecomeLinkStateIds,
  mintBecomeCapabilityAsPrincipal,
  revokeBecomeCapabilityAsPrincipal,
  allowedFor,
  CAPABILITY_BIND_MINT_OPERATION,
  bindLinkMintCheck,
  mintBindLinkAsPrincipal,
} from './capability.js';
export type {
  CapabilityExchangeDeps,
  CapabilityGrantView,
  CapabilityRow,
  CapabilityVerbDeps,
  CapabilityVerbs,
} from './capability.js';
export { createEntityEdgeVerbs } from './entity-edges.js';
export type { EntityEdgeDeps, EntityEdgeVerbs } from './entity-edges.js';
export {
  addStatePlans,
  createEntityStateVerbs,
  entityStateMigrations,
  ENTITY_STATE_MOVES_DDL,
  entityStateGuardVersion,
  statefulTablesOf,
} from './entity-state.js';
export {
  PURGE_ALARM_MIN_GAP_MS,
  PURGE_BATCH,
  PURGE_DUE_BINDING,
  PURGE_DUE_BY_EVENT,
  assertNoCallerPurge,
  heldPurgePass,
  isUnreachableParent,
  purgeDueAt,
  purgeDueOf,
  purgeHeldBy,
  purgeOnlyKeysOf,
  purgeReportOf,
  purgeStillDue,
  readPurgeLap,
  refuseTrashedTarget,
  registerTrashTargets,
  runPurgePass,
  withheldKeysFor,
} from './entity-trash.js';
export type { PurgeDue, PurgeDueSchedule, PurgeGateFacts, PurgePass, TrashRefusalDeps } from './entity-trash.js';
export { assertDelegatedRead, capCoverage, delegationCeilingOf, heldKeysOf, delegationStampOf, outsideCeiling, parseScopeDelegation } from './delegation-ceiling.js';
export { callRolesOf, withCallRoles } from './call-roles.js';
export type { ScopeDelegation } from './delegation-ceiling.js';
export type { EntityStateDeps, EntityStatePlan, EntityStateVerbs, StateColumns } from './entity-state.js';
export { addUpdatedStampPlans, watchUpdatedStamps } from './entity-stamps.js';
export type { UpdatedStampPlan } from './entity-stamps.js';
export {
  afterMigration,
  afterRuntimeDdl,
  derivesAnything,
  repairDerivedObjects,
  StateColumnLost,
} from './derived-objects.js';
export type { DerivedPlans } from './derived-objects.js';
export { createTrashedReads, searchStateWhere, uncheckedView } from './entity-state-reads.js';
export type { TrashedReadDeps, TrashedReads } from './entity-state-reads.js';
export { answerToken, assertReadsTogether, READ_TOGETHER_LIMITS, runReadsTogether } from './read-together.js';
export type {
  HeldCursors, ReadTogetherDoor, ReadTogetherLimits, ReadTogetherOptions, TogetherAnswer, TogetherFailure, TogetherRead,
} from './read-together.js';
export {
  EVERY_TABLE, OutsideStopped, WriteNotes, emptyRecord, isRefusalCode, markOf, recordStatement, refusalText, schemaOf,
  StatementTables, stillClean, tablesNamed, tablesWritten, textMarks,
} from './read-filter.js';
export type { AnswerKind, CheckedAt, LiveMark, ReadRecord, SchemaRow, ScopeSchema, StatementSeen, TableSet, TextMarks } from './read-filter.js';
export {
  pageSignalSchema, READ_SIGNAL_CLOSE, READ_SIGNAL_LIMITS, READ_SIGNALS_BINDING, READ_SIGNALS_ON, READ_SIGNALS_VERSION, readTableSchema,
  shapeReadInput,
} from './read-signals.js';
export type { PageSignal, ReadShape, ReadSignalLimits, ReadTable, ScopeSignal, WatchRequest } from './read-signals.js';
// #4591: the signal socket's session, so every host that opens one answers it the same way.
export {
  isAcceptedReadSignals, judgeReadAnswers, markOutsideMembers, outsideGate, ReadSignalSession, socketStateOf,
} from './read-signal-session.js';
export type {
  AcceptedReadSignals, ReadRecorder, ReadSignalChannel, ReadSignalHost, ReadSignalPeer, ReadSignalRun, SignalSocket, SocketState,
  WatchedCheck, WatchState,
} from './read-signal-session.js';
export { createAtomic } from './sub-transaction.js';
export type { RunSub, AtomicMarks } from './sub-transaction.js';
export {
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  NotSearchable,
  SearchTermTooShort,
  isSearchIndexTable,
  rowCountTable,
  searchIndexMigrations,
  searchIndexPlans,
  searchLimit,
  searchMatchExpression,
  searchQuery,
  searchWhereOf,
  MAX_SEARCH_WHERE_LENGTH,
} from './search-index.js';
export type {
  SearchHit,
  SearchIndexPlan,
  SearchOptions,
  SearchTokenizer,
  SearchWhere,
  SearchWhereParam,
  SearchableDeclaration,
} from './search-index.js';
export {
  ATTACHMENT_CONDEMNED,
  ATTACHMENT_CONDEMNED_DDL,
  ATTACHMENT_SWEEP_LICENCE_DDL,
  ATTACHMENT_SWEEP_LICENCE_TABLE,
  ORPHAN_SWEEP_LICENCE_CAP,
  ORPHAN_SWEEP_UNLICENSED,
  clearOrphanSweepLicence,
  condemnLicensedOrphanAttachments,
  consumeOrphanSweepLicence,
  licensedOrphanIds,
  orphanSweepLicensedAt,
  recordOrphanSweepLicence,
  refuseUnlicensedOrphanSweep,
  ORPHAN_SWEEP_FENCE_MS,
  ORPHAN_SWEEP_GRACE_MS,
  SETTLED_COPY_STATES,
  attachmentSweepFenceKey,
  condemnOrphanAttachments,
  fenceAttachmentSweep,
  refuseCondemnedAttachment,
  refuseCondemnedInDump,
  rowlessAttachmentIds,
  sweepOrphanAttachments,
  unsettledCopyRefusal,
  missingAttachmentStore,
  orphanSweepVersionRefusal,
} from './attachment-sweep.js';
export type { OrphanSweepOptions, OrphanSweepReport, OrphanSweepRequest, OrphanSweepScope } from './attachment-sweep.js';
export { assertSameAttachmentGate, attachmentGateOf, decideAttachmentRemove } from './attachment-gate.js';
export type { AttachmentGate, AttachmentTargetKeys } from './attachment-gate.js';
export {
  ATTACHMENT_SEARCH_OWNER_MAX,
  ATTACHMENT_SEARCH_OWNERS_SQL,
  ATTACHMENT_SEARCH_SQL,
  ATTACHMENT_SEARCH_TOO_MANY_OWNERS,
  ATTACHMENT_TEXT_BACKFILL_BATCH,
  ATTACHMENT_TEXT_TAKE_MAX_ROWS,
  ATTACHMENT_TEXT_BACKFILL_JOB,
  ATTACHMENT_TEXT_BACKFILL_WALK,
  ATTACHMENT_TEXT_DDL,
  ATTACHMENT_TEXT_JOB,
  ATTACHMENT_TEXT_MODULE,
  ATTACHMENT_TEXT_RECHECK_JOB,
  assertJobRegistrable,
  attachmentExtractorSetKey,
  attachmentRecordOfRow,
  attachmentTextBackfillJob,
  attachmentTextCensus,
  attachmentTextJob,
  attachmentTextRecheckJob,
  enqueueAttachmentText,
  kernelJobFor,
  queueAttachmentTextBackfill,
  readAttachmentText,
  readAttachmentTextPage,
  readAttachmentTextRows,
  readAttachmentTextRecheckPage,
  reconcileAttachmentText,
  recordAttachmentText,
  requeueUnsupportedAttachmentText,
  searchAttachments,
  startAttachmentTextBackfill,
  startAttachmentTextRecheck,
  takeAttachmentTextPage,
} from './attachment-text.js';
export type {
  AttachmentRowShape,
  AttachmentTextBackfillBatch,
  AttachmentTextCarryPage,
  AttachmentTextCarryRow,
  AttachmentTextCensus,
  AttachmentTextRecheckPage,
  KernelJobHandlers,
  UnsupportedAttachment,
  AttachmentSearchGate,
  AttachmentTextSource,
  AttachmentTextState,
  AttachmentTextStatus,
} from './attachment-text.js';
export {
  DEFAULT_ATTACHMENT_TEXT_BOUNDS,
  EXTRACTION_STRIDE,
  assertAttachmentExtractors,
  chooseAttachmentExtractor,
  resolveAttachmentTextBounds,
  runAttachmentExtractor,
} from './attachment-extractor.js';
export type {
  AttachmentExtractor,
  AttachmentExtractorInput,
  AttachmentExtractorResult,
  AttachmentTextBounds,
  ExtractionOutcome,
  ExtractionSignal,
  ExtractionTimers,
} from './attachment-extractor.js';
export {
  CursorMismatch,
  FilterNotDeclared,
  NotListable,
  SortNotDeclared,
  cursorOf,
  listIndexMigrations,
  listIndexPlans,
  listQuery,
} from './list-index.js';
export type {
  ComposedListQuery,
  ListDeclaration,
  ListIndexPlan,
  ListQueryParams,
} from './list-index.js';
export { moduleMigrations } from './module-migrations.js';
export { REGISTERED_MIGRATIONS, registeredMigrationsOf, type RegisteredMigration } from './registered-migrations.js';
export {
  MIGRATION_DIGEST_FENCE_DDL,
  MIGRATION_DIGEST_MARK_LEGACY,
  MIGRATIONS_DIGEST_BINDING,
  assertJournalDumpCoherent,
  assertMigrationSql,
  isDerivedMigrationVersion,
  migrationDigest,
  migrationDivergence,
  migrationFailedError,
  migrationSetDigest,
  migrationSetDivergence,
  migrationSteps,
  planMigrations,
  type MigrationPlan,
  type MigrationStep,
  type PendingMigration,
} from './migration-digest.js';
export {
  SCOPE_WORK_BINDING,
  SCOPE_WORK_KIND_BINDING,
  SCOPE_WORK_SCHEDULED_ORIGINS,
  SCOPE_WORK_VERTICAL_BINDING,
  isFixedCadenceWork,
  type ScopeWorkScriptKind,
  type ScopeWorkTrigger,
} from './scope-work-bindings.js';
export { canonicalInstant, frozenClock, manualClock } from './clock.js';
export type { ManualClock } from './clock.js';
export { createUlid, ulid, ulidFloor, ulidTime, type UlidMint } from './ulid.js';
export { executorWalks, readDueExecutorRows, type ExecutorWalkStamps } from './executor-first-window.js';
export { consumerWalks } from './consumer-window.js';
export {
  copyServicePrincipal,
  personaPrincipal,
  seatWorld,
  seatWorldWith,
  type SeatWorldInput,
  type SeatWorldOptions,
  type SeedWorld,
  type WorldBuilder,
  type WorldPersona,
  type WorldSeat,
  type WorldSeating,
} from './seed-world.js';
export { assertReadOnlyQuery } from './read-only-sql.js';
export { changesSchema, guardSpine, piecesReproduce } from './spine-guard.js';
export {
  DO_SQL_LIMITS,
  tooManyResultColumns,
  tooManyTableColumns,
  guardSqlLimits,
} from './sql-limits.js';
export { assertPermissionKey } from './check-key.js';
export { assertModuleEnqueueableKind } from './platform-kinds.js';
export {
  CONNECT_LINKS_DDL,
  consumeConnectLinkRow,
  insertConnectLink,
  listConnectLinks,
  readConnectLink,
  restoreConnectLinkRow,
  revokeConnectLinkRow,
  type ConnectLinkAudit,
  type ConnectLinkKeyRow,
} from './connect-links.js';
export {
  PENDING_PAGE_BYTES,
  PENDING_PAGE_ROWS,
  PLATFORM_REQUEST_COLUMNS,
  PLATFORM_REQUEST_ROW_BYTES_SQL,
  platformRequestHistoryQuery,
  platformRequestOf,
  readPendingPlatformRequest,
  readPendingPlatformRequestPage,
} from './platform-request-query.js';
export type { PendingPlatformRequestRawPage, PlatformRequestRawRow } from './platform-request-query.js';
export {
  assertModuleIdNotReserved,
  assertPlatformRequestRoom,
  CONNECTOR_DISPATCH_REQUESTED_BY,
  INTENT_CAPS_BINDING,
  INTENT_CAPS_BROKER,
  intentCapsLifted,
  MAX_PENDING_CONNECTOR_DISPATCHES,
  MODULE_INTENT_ROOM_PARAMS,
  MODULE_INTENT_ROOM_SQL,
} from './platform-request-cap.js';
export type { IntentCapsFacts } from './platform-request-cap.js';
export {
  CANCELLED_JOB_NOTE,
  DELIVERY_ERROR_REDACTION_SQL,
  intentPayloadCarriesSubject,
  SETTLE_RESULT_SQL,
  redactSubjectIntentsIn,
  SETTLE_LAST_ERROR_SQL,
  PLATFORM_REQUEST_REDACTION_SQL,
  platformRequestRedactionParams,
  platformRequestRedactionQuery,
  REDACTED_DELIVERY_NOTE,
  REDACTED_INTENT_MARKER,
  REDACTED_JOB_NOTE,
  redactSubjectJobRuns,
  REDACTED_FAILURE_NOTE,
  redactSubjectScopeText,
  ISSUE_EXEMPLAR_OWNER_BACKFILL_SQL,
  issueExemplarOwner,
  redactSubjectDirectoryText,
  platformIntentFailureMessage,
  subjectRedactionRows,
} from './subject-redaction.js';
export type {
  LegacySubjectRedactionCounts,
  PlatformRequestRedactionCandidate,
  RedactionSql,
  SubjectRedactionCounts,
  SubjectTextTarget,
  IssueExemplarOwner,
} from './subject-redaction.js';
export {
  eraseSubjectFromModules,
  isModuleErasureCounts,
  moduleErasurePlan,
  moduleRowsErased,
  SECURE_DELETE_MIN_SQLITE,
} from './module-erasure.js';
export { readSubjectPage } from './subject-access.js';
// A kernel-written file event's subject; both adapters classify through it.
export { actingPersonOf, fileEventClassified, type FileEventSubjectSource } from './file-event-subject.js';
export {
  TABLE_OWNERS_DDL,
  assertMigrationLeavesLedgerAlone,
  recordOwnershipSteps,
  runMigrationStatements,
} from './table-ownership.js';
export type { OwnerStore, TableChange, TableStatement, TableStep } from './table-ownership.js';
export { blankSqlComments, executableSqlStatements, splitSqlStatements } from './sql-statements.js';
export { fencedTables } from './migration-fence.js';
export { externalContentOf, unreadableIndexes, unreadableIndexLogLine, VIRTUAL_TABLE_SHADOW_SUFFIXES } from './unreadable-index.js';
export type { UnreadableIndex } from './unreadable-index.js';
export { MIGRATION_REPLAY_API, replayMigrations } from './migration-replay.js';
export { appliedSchemaObjects, compareAppliedSchema, compareSchemaObjects, SCHEMA_OBJECTS_QUERY } from './schema-objects.js';
export type { AppliedSchemaComparison, AppliedStep, SchemaComparison, SchemaFinding, StepRefused } from './schema-objects.js';
export { countDumpRows, planDumpSample, sampleFilters, sampleGraph } from './dump-sample.js';
export type { SampleGraph, SampleReader, SampleTable } from './dump-sample.js';
export type { LostObject, ReplayDatabase, ReplayModule, ReplayOutcome } from './migration-replay.js';
// The event types the kernel writes about a file: the control plane's access package masks the people they name.
export { FILE_EVENT_TYPES } from './module-erasure.js';
export type {
  ModuleErasureCounts,
  ModuleErasurePlan,
  OnSubjectErased,
  SubjectErasureContext,
} from './module-erasure.js';
export {
  FINDINGS_DDL,
  FINDING_RETENTION_DAYS,
  assertFindingPage,
  assertFindingRuleExpiry,
  createFindingRule,
  findingOfOpsFailure,
  OPS_FAILURE_HELD_SQL,
  findingOfSweepRun,
  pruneFindings,
  listFindingRules,
  listFindings,
  observeFinding,
  revokeFindingRule,
  setFindingStatus,
  type FindingPruneReport,
  type FindingAudit,
  type FindingChange,
  type FindingObservation,
} from './findings.js';
export {
  SUPPORT_GRANTS_DDL,
  SUPPORT_GRANT_LIVE_MAX,
  appOwnerIn,
  assertSupportGrantWindow,
  giveSupportGrant,
  listSupportGrants,
  openSupportRead,
  revokeSupportGrant,
  type AppOwnerOf,
  type SupportGrantAudit,
} from './support-grants.js';
export { effectiveRoleGrantQuery, seatScopeTuple } from './scope-tuple-seat.js';
export { delegatedRevokeSql, shapeProtectedTypesQuery, writeExplicitTupleIn } from './entity-grant.js';
export {
  REQUIREMENTS_OF_QUERY,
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
} from './entity-requirement.js';
export type { ContextFence, ContextFenceSource, Requirement, RequirementReader } from './entity-requirement.js';
export { SHAPE_MARKER_INDEX_DDL, SHAPE_MARKER_READS_PER_ROW, grantEntityShapeIn, grantEntityShapeOnceIn, grantEntityShapeUnheldIn, shapeTopUpBatch, topUpEntityGrantShapes } from './entity-grant-shape.js';
export type { ShapeCursor, ShapePass } from './entity-grant-shape.js';
export { ENTITY_UNBIND_OPERATION, unbindEntityHolderBounded } from './entity-binding.js';
export { applyScopeRoleChange, changeScopeRole, revokeScopeRoles, scopeRoleHolders, type Atomically, type RecordRoleChange, type RoleBound, type ScopeRoleHolder } from './scope-role-admin.js';
export {
  assertModuleDeclared,
  noteDeclaredKeys,
  noteReservedKeys,
  registryReservations,
  releaseRolesAskScopes,
  releaseRoleSetRefusal,
  reservedGrantRefusal,
  reservedRoleDefinitionRefusal,
  reservedRoleRefusal,
  reservedRoleSetRefusal,
  reservedRoleSetRefusedRole,
  loadedRoleSetRefusedRole,
  inUnitRoleRefusal,
  loadedFromScopeNote,
  reservedShapeRefusal,
  SCOPE_SEATED_ROLES_SQL,
  SEAT_HOLDING_SCOPE_STATUSES,
  TENANT_SEATED_ROLES_SQL,
  dumpRoleRefusal,
  dumpRoleState,
  type DeclaredPermissions,
  type DumpTable,
  type HostReservations,
  type RoleShape,
  type RoleState,
  type StoredRoles,
} from './reserved-roles.js';
export { ENTITY_SEQ_SQL, entitySeqParams, rowSequencesOf } from './entity-seq.js';
export { repointScopeGrants, type RepointSource } from './scope-repoint.js';
export {
  OUTBOX_PRUNED_DDL,
  OUTBOX_PRUNE_BATCH,
  OUTBOX_RETENTION_DAYS,
  outboxAlarmPruned,
  outboxPruneAlarmAnswer,
  outboxPruneHandOffAnswer,
  outboxPruneSummary,
  outboxPruneSummaryOf,
  outboxSubscriberDigest,
  outboxSubscribersOf,
  pruneDrainedOutbox,
  prunableOutbox,
  outboxPruneHour,
  outboxPruneHourStart,
  outboxPruneLapOpen,
  pruneInputOf,
  WatermarkPruned,
  type OutboxAlarmPruned,
  type OutboxPruneAlarmAnswer,
  type OutboxPruneHandOffAnswer,
  type OutboxPruneSummary,
  type OutboxPruneInput,
  type OutboxSubscriber,
  type PruneDrainedEventsInput,
} from './outbox-prune.js';
export { pruneSweepReports, SWEEP_REPORT_PRUNE_BATCH } from './sweep-report-prune.js';
export {
  advanceMarks,
  BROKER_HELD_RETENTION_MS,
  BROKER_QUEUE_DEFAULT_LIMIT,
  BrokerStore,
  brokerIdsOf,
  brokerName,
  HANDOFF_RETRY_MS,
  handoffQueries,
  messagesOf,
  NEWEST_EVENT_SQL,
  pastUnowedEvents,
  retryAfter,
  runDeliveryPass,
  senderDeliveryOf,
  TTL_PASSED,
} from './delivery-broker.js';
export type {
  BrokerMessage,
  BrokerMessageKind,
  BrokerSql,
  BrokerStoreOptions,
  BrokerSubscriptionSpec,
  DeadLetter,
  BrokerQueue,
  BrokerStats,
  DeliveryBroker,
  DeliveryObserver,
  DeliveryPass,
  DeliveryReceiver,
  DueDelivery,
  EligibilityHold,
  FailureOutcome,
  HandOffAnswer,
  HandoffMarks,
  QueuedDelivery,
  QueuedWait,
  ReceiverQueue,
  SenderDeliveryIndex,
} from './delivery-broker.js';
// #3484: a subject's erasure reaching a delivery broker's stored messages.
export type { BrokerErasure, BrokerErasureTarget } from './broker-erasure.js';
export { BROKER_TIMING, DeliveryFailure } from './delivery-policy.js';
export type { BrokerTiming, DeliveryPolicy, DeliveryPolicyInput, FailureClass } from './delivery-policy.js';
// #3691: the event contract, built at run time too, for the reference a vertical's `/api/docs` serves.
export {
  declaredPayloadsOf,
  deliveryContractOf,
  type ModulePayloads,
  type StatedPayload,
} from './delivery-contract.js';
export type { ContractManifest, DeclaredPayloads } from './delivery-contract.js';
// #3474: what a delivery broker reports — a point per step, and its state on change.
export {
  BROKER_DATA_POINT_LAYOUT,
  BROKER_TELEMETRY_BINDING,
  BrokerTelemetry,
  brokerDataPoint,
  callTraceIdOf,
  handoffOutcome,
  reportHandoff,
  traceIdOf,
} from './broker-telemetry.js';
export type { BrokerOutcome, BrokerPoint, BrokerStateReport, BrokerStep, BrokerTelemetrySink } from './broker-telemetry.js';
// #3471 (A5), K-74: the modes a scope hands off under, and the live receiver.
export {
  DELIVERY_HANDOFF_ENV,
  DELIVERY_MODES,
  deliveryModeOf,
  eventsOwed,
  intentStateOf,
  intentStateQuery,
  isDeliveryMode,
  LIVE_RECEIVER,
  LIVE_SETTLE_WAITS_MS,
  liveIntentReceiver,
  receiversFor,
  ShadowLeftovers,
} from './broker-modes.js';
export type {
  DeliveryMode,
  DriveAnswer,
  HandOffOptions,
  IntentState,
  LiveIntentReceiverDeps,
} from './broker-modes.js';
// D-90 (§5): a queued peer call delivered by the broker itself, behind the handoff's `peer`.
export { PEER_DELIVERY_POLICY, PEER_FOLLOW_WAIT_MS, PEER_HELD_WAIT_MS, PEER_RECEIVER, peerIntentReceiver } from './broker-peer.js';
export type { PeerIntentAnswer, PeerIntentReceiverDeps } from './broker-peer.js';
// A6 (#3472): the lake as one subscriber of the broker.
export {
  eventLakeStateOf,
  eventLakeStateQuery,
  LAKE_RECEIVER,
  lakeEventReceiver,
} from './broker-lake-receiver.js';
export type { EventLakeState, LakeEventReceiverDeps, LakeShipAnswer } from './broker-lake-receiver.js';
// #3474: the broker's exact counts per day, and their shape in the lake.
export { BROKER_COUNT_OUTCOMES, BROKER_COUNT_SHIP_MS, BROKER_LAKE_BINDING, brokerLakeRows } from './broker-counts.js';
export type { BrokerCountDay, BrokerCountOutcome, BrokerLakeRow, BrokerLakeSink } from './broker-counts.js';
export {
  BROKER_DELIVERY_EVENT_MAX_MS,
  BROKER_DELIVERY_EVENT_RETRY_MS,
  BROKER_DELIVERY_EVENT_SHIP_BATCH,
  BROKER_DELIVERY_EVENT_STEPS,
  BROKER_DELIVERY_LAKE_BINDING,
} from './broker-delivery-events.js';
export type {
  BrokerDeliveryEventOutcome,
  BrokerDeliveryEventRecord,
  BrokerDeliveryEventSink,
  BrokerDeliveryEventStep,
} from './broker-delivery-events.js';
export { BROKER_WAIT_MAX_MS, BrokerRelay, exportOneVia, RELAY_SUBSCRIPTION } from './broker-relay.js';
// K-74's receiver's half: a relayed event's import subscription in the receiving broker's store.
export { IMPORT_SUBSCRIPTION, importSubscription, importSubscriptionsOf, relayedMessageId } from './broker-relay.js';
// K-74: the relay's screen of a failure's text, reused by the pure host's per-app relay edges.
export { screenRelayError } from './broker-relay-erasure.js';
// #3492: the relay's three seams over a host's own export, pushed-import and system doors.
export { relayResumeKey, relayScopeEnds } from './broker-relay-scope.js';
export type { RelayScopeDoors } from './broker-relay-scope.js';
export type {
  BrokerRelayOptions,
  ExportOutcome,
  RelayExports,
  RelayHop,
  RelayImport,
  RelayLocal,
  RelayPass,
  RelayReply,
  RelayRequest,
  RelayResume,
  RelayRouter,
  RelaySubscription,
  ResumeResult,
  ResumeTarget,
  WaitRecord,
} from './broker-relay.js';
export { keepIntentOutcomes, keptIntentOutcomes, type KeptIntentOutcome } from './restored-intents.js';
export { CLEAN_ROOM_COPY_SQL, COPY_ORIGIN_DDL, capabilitiesForLoad, clearCopyMarker, emittedHere, isCopyLoad, IS_COPY_SQL, loadDropsRowsOf, markCopyOrigin, settleCopiedWork } from './scope-copy.js';
// RFC wire-signing §4: the nonce store a signed call that changes state spends its nonce in.
export {
  WIRE_NONCE_CAP,
  WIRE_NONCE_DDL,
  WIRE_NONCE_FULL,
  WIRE_NONCE_LEDGER,
  WIRE_NONCE_LEGACY_TABLE_NAMES,
  WIRE_NONCE_PURGE_BATCH,
  WIRE_NONCE_TABLE_NAMES,
  carryWireNoncesIn,
  claimCarryingWireNonceIn,
  claimWireNonceIn,
  isWireNonceTable,
  isWireNonceWrite,
  type WireNonceClaim,
  type WireNonceMemo,
} from './wire-nonce.js';
export { ALLOWANCE_PAUSE_REASON, allowancePauseWriteRefusal, backgroundPauseRefusal, isLifecycleWrite, lifecycleReceipt, lifecycleRefusal, pausedSql, pausedUntilAt, readLifecycle, scopeNotHeldRefusal, settleLifecycleAfterLoad, unknownScopeRefusal, writeLifecycle } from './scope-lifecycle.js';
export { CARRIED_AWAY_KEY, COPY_MARK_CLEARED_KEY, KEPT_COPY_REFUSAL, KEPT_DIVERGENT_KEY, LOAD_STAMP_KEY, STORE_LOCAL_META_KEYS, WRITE_REVISION_KEY, type KeptCopy, carriedAwayDump, dumpMetaValue, isCopyMarkInsert, isWriteStatement, metaValueIn, type CarriedAway, type LoadMarker } from './carried-copy.js';
export { GENERATED_COLUMNS_SQL, STORED_COLUMNS_SQL, quotedColumnList, withoutGeneratedColumns } from './stored-columns.js';
export { LEGACY_SCOPE_ROWS_BACKFILL, assertSpineTablesBuilt, dumpRowsInsert, isSpineTable, loadDirectoryDump, spineColumnAdditions, HELD_CONNECTION_REVOCATIONS_SQL, reapplyConnectionRevocations, HELD_SUBJECT_KEY_TOMBSTONES_SQL, HELD_ADMIN_ARCHIVE_KEY_TOMBSTONES_SQL, HELD_OWED_ERASURES_SQL, HELD_DEPENDENT_ERASURES_SQL, HELD_SCOPE_EPOCHS_SQL, reapplyKeyTombstones, type HeldKeyTombstones, type DirectoryDumpRows, type HeldConnectionRevocation, type KernelColumnsOf } from './spine-restore.js';
// K-82: a scope that effects membership itself keeps its removal fence and admin log in its own storage.
export {
  SCOPE_ADMIN_LOG_TABLE,
  SCOPE_MEMBERSHIP_DDL,
  SCOPE_MEMBERSHIP_FENCES_TABLE,
  applyScopeMembershipIn,
  fencedOut,
  raiseScopeMembershipFence,
  recordScopeAdmin,
  recordScopeMembership,
  scopeMembershipFence,
  scopeMembershipStateIn,
  scopeMembershipTakenIn,
  scopeRoleTupleOf,
  isTenantRoleTuple,
  withoutTenantRoles,
  declaredRoleSource,
  declaredRolesRefusal,
  type DeclaredRoleSource,
} from './scope-membership.js';
export {
  declaredEntitlementSource,
  declaredEntitlementsRefusal,
  declaredEntitlementHeld,
  type DeclaredEntitlementSource,
} from './declared-entitlements.js';
export type {
  ScopeAdminRow,
  ScopeMembershipChange,
  ScopeMembershipIo,
  ScopeMembershipResult,
  ScopeMembershipState,
  ScopeMembershipWrite,
  ScopeRoleWriter,
} from './scope-membership.js';
export {
  SYSTEM_SWITCH_OFF_QUERY,
  SWITCH_FENCES_DDL,
  moveSwitch,
  recordedOffFromWire,
  switchRecordedOff,
  switchSystemSchedules,
  subjectGrantState,
  systemGrantsStatus,
  systemScheduleState,
  systemSwitchedOff,
  systemSwitchedOffMessage,
  tenantSystemSwitchedOffMessage,
} from './system-switch.js';
export type {
  RecordedOffCarry,
  SwitchCarryWire,
  SwitchOutcome,
  SwitchSql,
  SwitchedOff,
  SystemGrantsEntry,
  SystemScheduleState,
} from './system-switch.js';
export {
  PEER_SWITCHES_DDL,
  SWITCH_ACTIONS,
  SWITCH_KINDS,
  SWITCH_OWED_DDL,
  SYSTEM_SWITCHES_DDL,
  clearSwitchOwed,
  scopeOwesSwitch,
  markSwitchOwed,
  switchesOwedOf,
  forgetSwitchesOf,
  inUnitMovesToAudit,
  listSystemSwitchRecords,
  reassertActionOf,
  recordWriteSuperseded,
  reassertEntry,
  reassertOffRow,
  reassertOnRow,
  recordSwitchedOff,
  recordSwitchedOn,
  restoreSwitchRecord,
  scopesSwitchedOffFor,
  staleCarryRevertRow,
  staleCarryReverts,
  switchActionOf,
  switchAuditSubject,
  switchNotFoundMessage,
  switchFencesOf,
  switchRecordStatesOf,
  switchRecordsOf,
  switchSubjectOf,
  switchSupersededMessage,
  switchedOffByOf,
  switchedOffOf,
  switchesBackfillSqlOf,
  switchesDdlOf,
  switchesTableExists,
  switchesTableOf,
  tenantHeldOf,
  tenantHoldsGrant,
  withRecorded,
} from './system-switch-record.js';
export type {
  InUnitReport,
  SwitchKind,
  SwitchRecordPrior,
  SwitchRecordWrite,
  SystemSwitchReassert,
  SystemSwitchReassertOptions,
  SystemSwitchRecordFilter,
  SystemSwitchRecordRow,
} from './system-switch-record.js';
export { ADMIN_LOG_INDEX_DDL, ADMIN_LOG_INDEXES_SQL } from './admin-log-ddl.js';
export { adminActionCondition } from './admin-log-read.js';
export {
  AUDITED_CHANGE_ACTIONS,
  SETTLE_INTENT_SQL,
  SETTLE_OUTCOME_SQL,
  settleOutcomeParamsOf,
  operationKeyOf,
  auditedOperationsSql,
  effectiveOutcomes,
  isSupersededOutcome,
  readAuditedOperations,
  unknownOutcomeOf,
  UNRECORDED_OUTCOME_LOG,
  recordAuditOutcome,
  auditedCapabilityRevoke,
  auditedScopePermissionWrite,
  auditWarningOf,
} from './audit-outcome.js';
export type {
  AuditLogError,
  AuditedChangeAction,
  AuditedOperationRef,
  AuditedOperationRow,
  AuditedOperationSqlRow,
  AuditedPhase,
  EffectiveOutcome,
  OperationKey,
  SettleIntentRow,
  UnknownOutcome,
} from './audit-outcome.js';
export {
  VERSION_MIGRATIONS_DDL,
  MIGRATION_DIGEST_MISMATCH_REASON,
  deriveMigrationDigestsBatch,
  deriveVersionMigrationDigest,
  derivedMigrationDigest,
  migrationChangeRefusal,
  publishedMigrationDigest,
  versionsAwaitDigest,
  splitManifestMigrations,
  splitVersionMigrationsBatch,
  versionMigrationsOf,
  recordedStoreClasses,
  versionMigrationsExtractedOf,
  recordVersionMigrationsExtracted,
  versionsAwaitSplit,
  writeVersionMigrations,
} from './version-migrations.js';
export {
  VERTICAL_SCOPE_STORES_DDL,
  forgetVerticalScopeStores,
  indexVersionScopeStores,
  driverDeclarationsOf,
  verticalScopeStoresOf,
  type VerticalScopeStore,
} from './vertical-scope-stores.js';
export {
  DEPLOYMENT_WIRE_AUTH_DDL,
  WIRE_DOWN_CHANNEL_CATCH_UP_SQL,
  readWireDownChannel,
  type WireDownChannelRecord,
  assertWireAuthFilter,
  forgetVerticalWireAuth,
  deploymentWireAuthOf,
  deploymentPlatformHostOf,
  type DeploymentPlatformHost,
  wireAuthAccessTarget,
  WIRE_AUTH_FILTER_TEXT_MAX,
  writeDeploymentWireAuth,
  type DeploymentWireAuthFilter,
  type DeploymentWireAuthReach,
  type WireWalkAudit,
  type DeploymentWireAuthInput,
} from './deployment-wire-auth.js';
export {
  STORE_DRIVER_RELEASES_DDL,
  approveStoreDriverReleaseIn,
  advanceStoreDriverRebuildIn,
  beginStoreDriverRolloutIn,
  claimStoreDriverRebuildIn,
  finishStoreDriverRolloutIn,
  holdStoreDriverIn,
  legacyStoreDriverConflict,
  legacyStoreDriverRenames,
  recordStoreDriverReleaseIn,
  recordStoreDriverRevokeWalkIn,
  releaseStoreDriverHoldIn,
  revokeStoreDriverReleaseIn,
  liveStoreDriverApprovalIn,
  storeDriverApprovalsIn,
  storeDriverRevokeWalkIn,
  storeDriverRebuildIn,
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
  STORE_SCRIPT_QUIET_DAYS,
  storeScriptQuietIn,
  noteStoreScriptQuietIn,
  clearStoreScriptQuietIn,
  type StoreScriptQuietRecord,
} from './store-driver-releases.js';
export {
  STORE_APP_HOLD_TRIES,
  STORE_APP_HOLD_TTL_MS,
  STORE_APP_HOLD_WAIT_MS,
  storeAppHoldKey,
  withStoreAppHold,
} from './store-app-hold.js';
export type { SplitManifest } from './version-migrations.js';
export {
  OUTSIDE_CONNECTOR_DELIVERY_HOLD_MS,
  OUTSIDE_CONNECTOR_HOLD_DDL,
  OUTSIDE_CONNECTOR_HOLD_SWEEP,
  beginOutsideConnectorStartIn,
  endOutsideConnectorStartIn,
  outsideConnectorStartsPendingIn,
  outsideReleaseHoldersIn,
  settleOutsideConnectorDeliveryIn,
} from './outside-connector-hold.js';
export { ALL_ADMIN_RECORD_CATCH_UPS, adminRecordCatchUpsAfter, adminRecordCatchUpsOf } from './admin-record-catch-ups.js';
export {
  STORE_DRIVER_DEPLOY_RECORDS_DDL,
  readStoreDriverAttestation,
  readStoreDriverGoodRollout,
  type StoreDriverAttestationRecord,
  type StoreDriverGoodRolloutRecord,
} from './store-driver-deploy-record.js';
export {
  WIRE_WALK_PASSES_DDL,
  WIRE_WALK_PASSES_READ_MAX,
  readWireWalkPasses,
  type WireWalkPassRecord,
} from './wire-walk-passes-record.js';
export {
  PASS_RECEIPT_RECORDS_DDL,
  readPassReceiptPrior,
  type PassReceiptPriorRecord,
  type ReconcileMark,
} from './pass-receipt-record.js';
export {
  SCOPE_STUDIO_ADMISSIONS_DDL,
  readStudioAdmission,
  readStudioAdmittedScopes,
  type StudioAdmissionRecord,
} from './studio-admission-record.js';
export {
  OUTSIDE_CONNECTOR_RELEASES_DDL,
  OUTSIDE_CONNECTOR_RELEASE_READ_MAX,
  readOutsideConnectorReleases,
  type OutsideConnectorReleaseFilter,
  type OutsideConnectorReleaseRecord,
} from './outside-connector-release-record.js';
export { withPersonalUses, withPersonalUsesOfTargets } from './contract-binding-personal.js';
export {
  admitImport,
  admitPeer,
  applyContractBindings,
  personalWithheldFrom,
  withoutPersonal,
  boundContractsOfApp,
  boundMarker,
  boundOfferedKeys,
  PERSON_CONTRACT_OFFER,
  collectOffers,
  collectPeers,
  contractBindingTargetsIn,
  contractBindingsToIn,
  judgedBindingsOf,
  unjudgedAmong,
  unjudgedBindingCallers,
  unjudgedBindingRefusal,
  contractListOf,
  contractsColumnAfter,
  contractsColumnOf,
  delegationThroughBindings,
  contractsToInstalls,
  peerBindingOf,
  peopleColumnAfter,
  peopleMasterAppIn,
  peopleMasterUnbound,
  seatedContractsOf,
  platformCalledOfferKeysOf,
  platformCalledOffererOf,
  peerGrantsStatus,
  capPeerDeclarations,
  ENVIRONMENT_PEER_CAP_META_KEY,
  peerSeatCapOf,
  peerSeats,
  boundToPeerDeclarations,
  peerSubjectRef,
  resolveVerticalInstanceFrom,
  switchPeer,
} from './peer.js';
export {
  APP_ENVIRONMENT_CONNECTOR_RECORDINGS_COLUMNS,
  APP_ENVIRONMENT_EARLIER_MAJORS_COLUMNS,
  APP_ENVIRONMENT_EFFECTS_COLUMNS,
  APP_ENVIRONMENT_PEER_PAIRS_COLUMNS,
  APP_ENVIRONMENT_PEER_RECORDINGS_COLUMNS,
  APP_ENVIRONMENT_SERVING_COLUMNS,
  APP_ENVIRONMENT_SETTINGS_COLUMNS,
  APP_ENVIRONMENTS_DDL,
  assertEnvironmentSetting,
  checkpointSideIn,
  claimEnvironmentServeIn,
  connectionReachIn,
  connectionUsableBy,
  defineEnvironmentIn,
  deliveryEnvironmentIn,
  deliveryEnvironmentOf,
  ENVIRONMENT_SCRIPT_JOIN_SQL,
  ENVIRONMENT_SECRETS_DDL,
  environmentBindRefusalIn,
  environmentCheckpointRefusal,
  environmentOfPreviewSlug,
  environmentOfScopeIn,
  environmentPeerPairIn,
  environmentPeerRecordingIn,
  environmentPeerResolutionIn,
  scopeContractBindingsIn,
  environmentScopesOfAppsIn,
  ENVIRONMENT_CONTRACT_BINDINGS_WAIT,
  environmentScopesBoundFromIn,
  namedEnvironmentScopeIn,
  environmentPreviewOfScopeIn,
  environmentPinRefusal,
  environmentPinRefusalIn,
  environmentPinnedNameIn,
  environmentReapRefusal,
  environmentReapRefusalIn,
  environmentRecordedConnectorIn,
  environmentSecretsIn,
  environmentServedVersionIn,
  environmentSettingAudit,
  environmentsOf,
  openedRecorded,
  openEnvironmentSecretRows,
  previewScopeSlug,
  recordedConnectorFetch,
  releaseEnvironmentServeIn,
  removeEnvironmentIn,
  setEnvironmentConnectorRecordingIn,
  setEnvironmentEffectsIn,
  setEnvironmentPeerPairIn,
  setEnvironmentPeerRecordingIn,
  setEnvironmentSecretIn,
  setEnvironmentSettingIn,
  scrubbedPeerRecordingOf,
  setEnvironmentServingIn,
  environmentServeChangeAudit,
  type CheckpointSide,
  type DefineEnvironmentInput,
  type EnvironmentSecretRow,
  type EnvironmentSettingWrite,
} from './app-environments.js';
// #3625 (K-64): the home scope of (tenant, app, environment), the install it refuses, and the parent a typed child defaults to.
export { claimsHome, homeParentOf, homeScopeIn, secondHomeRefusal, SIBLING_OF_HOME_REASON } from './home-scope.js';
export type { HomeClaimFacts } from './home-scope.js';
// The same rule over scope rows already read (a list, not a directory): what an adoption of an install keys on (#4599).
export { homeScopeAmong, isHomeScopeCandidate } from './home-scope-candidate.js';
export type { ChildDoorActor } from './scope-types.js';
export { PEER_BINDINGS_DDL, isBoundPeerTarget, isPeerInstanceOf, peerBindingCallerMay, peerBindingFor, peerBindingGoneMessage, peerBindingHeldMessage, peerBindingName, peerBindingWrite, peerCallerAt, peerVerticalSpellings, resolveNamedPeerScopeFrom, resolvePeerInstanceFrom, samePeerVertical } from './peer.js';
export type { ContractBindingTo, ContractBindingsApplied, ContractBindingsOfTarget, HeldPeerBinding, JudgedBinding, ImportAdmission, OfferDeclaration, OfferDeclarations, PeerDeclaration, PeerDeclarations, PeerGrantsRow, PeerSeat, PeerSeatCap, PeerTenant, VerticalInstanceCandidate } from './peer.js';
export {
  DENIAL_WINDOW_QUERY,
  denialListQuery,
  denialSummaryQuery,
  denialTotalsQuery,
  mapDenialRow,
  mapDenialSummaryBuckets,
  type DenialRow,
  type DenialBucketRow,
  type DenialOperationBucketRow,
  type DenialSummaryBuckets,
  type DenialWindowRow,
} from './denial-query.js';
export {
  entityVersionQuery,
  entityVersionOf,
  assertIfMatch,
  OUTBOX_ENTITY_INDEX,
  type EntityVersion,
  type EntityVersionRow,
} from './entity-version.js';
export {
  IMPERSONATION_COLUMNS,
  IMPERSONATION_DDL,
  ImpersonationRefused,
  assertImpersonationAdmitted,
  assertImpersonationWrites,
  assertSessionUsable,
  impersonationByIdQuery,
  impersonationListQuery,
  impersonationRowValues,
  impersonationStampOf,
  mapImpersonationRow,
  newImpersonationSession,
  type ImpersonationRow,
} from './impersonation.js';
export { readLifecycleFlow } from './lifecycle-flow.js';
export { operationSeriesQuery, readOperationSeries } from './operation-series.js';
export {
  REFUSALS_INDEX,
  REFUSALS_REBUILD,
  REFUSALS_TABLE_DDL,
  markGuardRefusal,
  refusalInsert,
  refusalOf,
  refusalsAdmitGuards,
  type RefusalRow,
  type RefusedGuard,
} from './refusals.js';
export { mapRefusalRow, refusalListQuery, type RefusalDbRow } from './refusal-query.js';
export {
  DEPENDENT_ERASURES_DDL,
  DEPENDENT_ERASURE_CLAIM_SQL,
  DEPENDENT_ERASURE_DUE_OF_SQL,
  DEPENDENT_ERASURE_DUE_SQL,
  DEPENDENT_ERASURE_HOLD_SQL,
  DEPENDENT_ERASURE_OWE_SQL,
  DEPENDENT_ERASURE_RETRY_MS,
  DEPENDENT_ERASURE_PASS_MAX,
  DEPENDENT_ERASURE_SETTLE_SQL,
  DEPENDENT_ERASURE_LIST_SQL,
  type OwedLedger,
  type OwedLedgerSql,
  dependentErasureClaimUntil,
  holdDependents,
  nextDependentErasureAt,
  reachDependents,
  retryOwedDependentErasures,
  type DependentScope,
  type ErasePersonAt,
} from './dependent-erasure.js';
export {
  OWED_ERASURES_DDL,
  OWED_ERASURE_ALERT_MS,
  OWED_ERASURE_LIST_SQL,
  OWED_ERASURE_SQL,
  OWED_ERASURE_SUBJECTS_SQL,
  claimOwedErasureIn,
  dueOwedErasureOf,
  ERASE_MARK_OWED_REASON,
  owedForTheMarkAlone,
  holdOwedErasureIn,
  nextOwedErasureAt,
  owedErasureClaimUntil,
  owedErasureOf,
  recordOwedErasureIn,
  type DueOwedErasure,
  type OwedErasureAttempt,
  type OwedErasureKey,
  type OwedErasureRow,
  type OwedErasureSql,
} from './owed-erasure.js';
// #37: a rewind across a subject erasure is refused, at the control plane and at the scope.
export { REWIND_ERASURE_MARGIN_MS, rewindCrossesErasure, rewindErasureRefusal, rewindErasureRefusalText } from './rewind-erasure.js';
// #37: an erasure reaches the copies forked from its scope.
export { FORKED_FROM_ACTIONS, FORK_NOT_SEARCHED_NOTE, forkNotesOf, forkedFromOfRows, forkedFromsOfRows, forksReaching, type ForkCandidate } from './fork-erasure.js';
// K-63: the read of the platform's profile copy behind `ctx.personProfile`, one function both hosts call.
export { readPersonProfile, type PersonProfileAt, type PersonProfileReader } from './person-profile.js';
export { readTimeline, readHistory, readScopeTimeline, readScopeHistory, streamPosition, facetEvents, walkEventCause, walkEventEffects, readInvocation, readDeadLetters, readExecutorDelivery, type ExecutorDelivery, type ExecutorDeliveryState } from './timeline.js';
export type { ScopeWalkPage } from './timeline.js';
export type { TimelineReader } from './timeline.js';
// #1636: one undecodable spine row no longer takes a list — or a delivery loop — with it.
export type { RowDecoder } from './row-decode.js';
export {
  domainEventOf,
  readUndrainedOutbox,
  undrainedEventsOf,
  undrainedReadOf,
  undrainedOffsetOf,
  UNDRAINED_MAX_OFFSET,
} from './outbox-event.js';
export type {
  OutboxEnvelopeRow,
  OutboxDrainRow,
  UndrainedEvents,
  UndrainedRead,
  UndrainedSkipped,
} from './outbox-event.js';
export {
  IDEMPOTENCY_DDL,
  assertIdempotencyKey,
  idempotencyLookupQuery,
  idempotencyPruneStatement,
  idempotencyRecordStatement,
  idempotencyOptedOutMessage,
  replayFor,
  type IdempotencyRow,
  type IdempotentReplay,
  type StartedRun,
} from './idempotency.js';
export {
  JOB_RUN_DDL,
  JOB_RUN_PATCH_SQL,
  JOB_RUN_CLAIM_SQL,
  JOB_RUN_RENEW_SQL,
  JOB_RUN_BEGIN_SQL,
  JOB_RUN_MISS_SQL,
  JOB_RUN_MISS_SETTLE_SQL,
  admissionMissOutcome,
  JOB_STEP_RECORD_SQL,
  JOB_LEASE_MS,
  JOB_LEASE_MIN_MS,
  JOB_ADMISSION_MISS_MAX,
  JOB_LEASE_TOO_SHORT_NOTE,
  JOB_NOT_PLACED_NOTE,
  admissionBackoffMs,
  JOB_LEASE_EXPIRED_NOTE,
  assertLeaseMs,
  jobRunListLimit,
  SYSTEM_DOOR_WAIT,
  JOB_DEFER_MS,
  JOB_RUN_DUE_AT,
  jobRunOf,
  runDueJobRuns,
  runJobPass,
  startJobRun,
  // D-85: the pass record.
  PASS_RECORDS_BINDING,
  PASS_RECORDS_ON,
  JOB_PASS_OPEN_SQL,
  JOB_RUN_LIVE_PASSES_SQL,
  JOB_RUN_AHEAD_SQL,
  JOB_RUN_DUE_BEFORE_SQL,
  JOB_RUN_NEXT_PARKED_SQL,
  JOB_RUN_PARK_MS,
  takePassSlot,
  releaseFreeSlots,
  JOB_PASS_STAMP_SQL,
  JOB_PASS_CLOSE_SQL,
  JOB_PASS_LIST_SQL,
  jobPassOf,
  jobPassPageArgs,
} from './job-run.js';
export type {
  JobPass,
  JobPassEnd,
  JobPassOpen,
  JobPassPage,
  JobPassRow,
  JobDueKey,
  JobDriveReport,
  JobHandler,
  JobPassContext,
  JobPassOutcome,
  JobPassResult,
  JobRun,
  JobRegistration,
  JobRunClaim,
  JobRunFilter,
  JobRunKey,
  SystemAttachments,
  JobRunPatch,
  JobRunRow,
  JobRunStatus,
  JobRunStore,
  PassSlot,
  PassSlotSql,
  JobStepRow,
  StartJobRunInput,
} from './job-run.js';
// D-85 (#3752): jobs a module declares, and the verb an operation starts one with.
export {
  assertWaitsNameProcesses,
  createJobVerbs,
  declaredJobsOf,
  processRunStatusFor,
  JOB_LEDGER_READ_SQL,
  JOB_STEP_RECORDS_MAX,
  JOB_STEPS_DROP_SQL,
  jobRunDueAt,
  jobRunEndedOutbox,
  jobRunLedgerOutbox,
  jobSystemKeysOf,
  jobKeySeats,
  startThenRun,
  JOB_THEN_PAYLOAD_INVALID,
  JOB_THEN_JOINED,
  type ThenOutcome,
  assertProcessReplay,
  processDelegationOf,
  startedUnderOf,
} from './job-start.js';
// D-85, K-70: a pass record's way to the usage ledger — closed, lost at a takeover or when an erasure or a copy
// settles its run, egress counted — announced as job.pass-ended.
export { closeJobPass, loseSettledJobPasses, loseVanishedJobPasses, recordJobPassEgress } from './job-pass-ledger.js';
export type { JobPassEndedStamp, JobPassSql } from './job-pass-ledger.js';
export type {
  DeclaredJob,
  JobApproveInput,
  JobDeclaration,
  JobDeclarations,
  JobLedgerRow,
  JobResolveInput,
  JobRunScope,
  JobStartInput,
  JobStarted,
  JobVerbs,
  ProcessDelegation,
} from './job-start.js';
export {
  ENTITY_HELD,
  PROCESS_APPROVAL_DENIED_NOTE,
  PROCESS_APPROVER_REFUSED_NOTE,
  PROCESS_COMPENSATION_FAILED_NOTE,
  PROCESS_DEADLINE_NOTE,
  PROCESS_DEADLINE_PASSED,
  PROCESS_ENTITY_CHANGED,
  PROCESS_ENTITY_CHANGED_NOTE,
  PROCESS_HOLD_EXPIRED_NOTE,
  PROCESS_HOLD_MAX_MS,
  PROCESS_NEEDS_ACTION_NOTE,
  PROCESS_NOT_COMPENSATED_NOTE,
  PROCESS_NO_STARTER_NOTE,
  PROCESS_STARTER_REFUSED_NOTE,
  PROCESS_STEP_ABANDONED_NOTE,
  PROCESS_UNDO_NOT_APPLIED_NOTE,
  PROCESS_UNFINISHED_NOTE,
  PROCESS_WAIT_RECHECK_MS,
  admittedIn,
  assertProcessApproval,
  assertProcessUnchanged,
  holdTermsOf,
  holdingRunOf,
  isAppStarter,
  processDeadlineOf,
  processDueBy,
  processPassHolds,
  processStarterOf,
  processStarterSubject,
  processStepRefusal,
  refuseHeldEntity,
  survivingChanges,
  totalChanges,
  watchHeldTarget,
} from './process.js';
export type {
  HeldTargetWatch,
  HoldChange,
  HoldTerms,
  ProcessAnswerTally,
  ProcessApproval,
  ProcessDeclaration,
  ProcessHold,
  ProcessPass,
  ProcessPassHooks,
  ProcessStepOptions,
} from './process.js';
// D-85 (#3752): a declared job's pass, detached from the drive and run in a container. Only what
// the adapters and the contract suites reach is a value here; the placement vocabulary is contracts'.
export type { DetachedPassTicket, DetachedStepBegun } from './job-run.js';
export {
  CONTAINER_PASSES_KEY,
  CONTAINER_PASS_DOOR_HOST,
  containerPassRegistration,
  releaseParkedPasses,
  localContainerPasses,
  passDoorRequestOf,
  registeredContainerPasses,
  serveContainerPassDoor,
} from './container-pass.js';
export type {
  ContainerPassDoorDeps,
  ContainerPassEntry,
  ContainerPassEnv,
  ContainerPassFiles,
  ContainerPassLaunch,
  ContainerPassLauncher,
  ContainerPassStart,
  ContainerPlacement,
  ContainerRuntime,
  LocalContainerPassJob,
  LocalContainerPasses,
  PassDoorReply,
  PassDoorRequest,
} from './container-pass.js';
export {
  runPlatformSweep,
  // #3324: the connector sweep on its own, for a caller that runs it after every other phase.
  runConnectorSweep,
  // K-69: one scope's lake shipment, for a scope's own wake as well as the pass.
  drainScopeEvents,
  type EventDrainHost,
  UNREADABLE_SCOPE_ROWS_NAMED,
  startPlatformSweeper,
  StorageReadUnsupported,
  takeScopeStorageReading,
  ScopeNotHeld,
  PROVISION_RECONCILE_BATCH,
  CROSS_VERTICAL_CONSUMERS_PER_PASS,
  ORPHAN_ATTACHMENT_PASS_EVERY_MS,
  ORPHAN_ATTACHMENT_SWEEP_BATCH,
  ORPHAN_ATTACHMENT_SWEEP_EVERY_MS,
  ORPHAN_SWEEP_DRY_RUN_WINDOW_MS,
  // K-69 (#3540): one scope's orphan-attachment visit, for a tenant's alarm as well as the pass.
  visitOrphanAttachmentScope,
  emptyOrphanAttachmentReport,
  runCrossVerticalFrom,
  registryImportCandidates,
  crossVerticalHealth,
  NO_BINDING,
  CONNECTOR_SWEEP_SCOPES_INACTIVE,
  LAKE_SEAL_KEY_MISSING,
} from './platform-sweep.js';
export { SWEEP_REPEAT, type SweepRepeatEntry, type SweepRepeatNewest, type SweepRepeatRule } from './sweep-repeat.js';
export { readSweepMarker, setSweepFailing, type SweepFailing, type SweepMarker, type SweepMarkerRead } from './connector-sweep-marker.js';
export {
  CONNECTOR_SWEEP_STREAK_MAX,
  assertSweepStreakBound,
  connectorSweepAttemptsStatement,
  connectorSweepStreakOf,
  connectorSweepStreaksStatement,
  type ConnectorSweepAttemptRow,
  type ConnectorSweepStreak,
  type ConnectorSweepStreakQuery,
  type ConnectorSweepStreakRow,
} from './connector-sweep-streaks.js';
// K-69 (#3650): when a reap is due, for the pass and for the owner whose alarm runs it instead.
export {
  OWNED_REAP_HORIZON_MS,
  isRetentionReapDue,
  isSnapshotReapDue,
  isTenantReapDue,
  reapTenantThroughScopes,
  assertNoSignInRecordsLeft,
  SignInRecordsLeft,
  REAP_CONNECTIONS_PER_UNIT,
  reapConnectionsLeftRefusal,
  retentionCutoff,
  retentionReapDueAt,
  scopeRetentionDays,
  retentionWindowDays,
  MAX_RETENTION_DAYS,
  snapshotReapDueAt,
  tenantReapDueAt,
} from './owned-reaps.js';
export type { OwnedReap, OwnedReapKind, OwnedReapsOptions } from './owned-reaps.js';
// #4315 (§5.8): work done as a connection just before it ends; both adapters run the hook through it.
export { BEFORE_CONNECTIONS_END_MS, beforeConnectionsEnd, type BeforeConnectionsEnd, type ConnectionsEnding } from './connections-ending.js';
// Work done once an unsuspended or unarchived scope is active again; both adapters run the hook through it.
export { AFTER_SCOPE_RETURNS_MS, afterScopeReturns, type AfterScopeReturns, type ReturnedScope } from './scope-returned.js';
// The hostnames of a scope that is ending, released: both adapters' forced reap and the control plane's.
export { releaseScopeHostnames } from './release-hostnames.js';
// A platform address an archived app keeps: one rule for both adapters' lists, deletes, reaps and binds.
export {
  heldHostnameSql, heldHostnamesToRelease, hostnameHoldLapsed, hostnameIsHeld, KEPT_ADDRESS_LIMIT, keptAddressesIn, keptLimitRelease,
  type ArchiveScopeOutcome, type HeldHostnameRow, type HostnameUnbindOutcome, type KeptAddresses,
} from './held-hostnames.js';
// #3314: a fork-before-promote snapshot expires, so the snapshot GC reaps it.
export { PRE_PROMOTE_SNAPSHOT_TTL_MS, prePromoteSnapshotExpiresAt } from './snapshot-retention.js';
// #2316: a vertical's declared connection landings, granted and bound by the connector pass.
export type { ConnectionBinder, ConnectionLandingOptionsInput, DeclaredLanding, ExclusiveLandings, LandingOutcome } from './connection-landings.js';
// #2732: a scope binding its own connection, held to the landing pass's own reading of a version.
export { binderOf, declaredLandingFor, exclusiveLandingsOf, onRequestLandingFor } from './connection-landings.js';
export { CONNECTION_USE_WINDOW } from './connection-use.js';
export { SCHEDULE_CLAIM_MS, SCHEDULE_STATE_DDL, SCHEDULE_STATE_REBUILD, ScheduleClaims, scheduleStateHasKind } from './schedule-state.js';
export {
  CADENCE_DUE_BINDING,
  CADENCE_DUE_BY_ALARM,
  EXECUTOR_FIRST_DUE_BINDING,
  EXECUTOR_FIRST_DUE_BY_ALARM,
  SCHEDULE_DUE_NONE,
  SWEEP_NET_BINDING,
  SWEEP_NET_MODES,
  cadenceDueAt,
  cadenceSlackMs,
  consumeScheduleDue,
  dueByEventSchedulesOf,
  noteScheduleDue,
  readScheduleDue,
  scheduleDueAt,
} from './schedule-due.js';
export type { SweepNetMode } from './schedule-due.js';
export type { DueSchedule, ScheduleDueRow } from './schedule-due.js';
export type { ScheduleSweepReport, ScheduleStateKind } from './schedule-state.js';
export type {
  AccessLogSink,
  EventSink,
  EventDrainReport,
  EventDrainSkipped,
  PlatformRequestUnsettleable,
  AccessLogSweepReport,
  ConnectorSweeper,
  ConnectorSweepAnswer,
  ConnectorSweepOptions,
  ConnectorSweepTarget,
  ConnectorSweepReport,
  MigrationSweepReport,
  PlatformSweepOptions,
  PlatformSweepReport,
  PlatformSweeperHandle,
  StartPlatformSweeperOptions,
  StorageGaugeSweepOptions,
  StorageGaugeSweepReport,
  StorageGaugeOwner,
  ScopeStorageReadOutcome,
  RequestRollupSweepOptions,
  RequestRollupSweepReport,
  CostRollupSweepOptions,
  CostRollupSweepReport,
  ScopeObjectsSweepOptions,
  ScopeObjectsSweepReport,
  MeterSnapshotSweepOptions,
  MeterSnapshotSweepReport,
  StaleScopeSweepOptions,
  StaleScopeSweepReport,
  FailingRun,
  CandidatesHint,
  CrossVerticalEdge,
  CrossVerticalOptions,
  CrossVerticalReach,
  CrossVerticalReport,
  ProvisionReconcileReport,
  OrphanAttachmentOutcome,
  OrphanAttachmentSweepOptions,
  OrphanAttachmentSweepReport,
  OrphanAttachmentOwner,
  OrphanRefusalReason,
} from './platform-sweep.js';
// #1653: which scopes are the real install, and which version runs on them — shared so
// every receipt writer and the sweep answer both questions the same way.
export { isPrimaryScope, isPrimaryScopeRow, INERT_SCOPE_REASON, runningVersionOf } from './scope-identity.js';
export type { ServingPointer } from './scope-identity.js';
// K-69: the provision reconcile's one rule, for the batched pass, the on-wake reconcile and the count.
export { entitlementsOfTenants, provisionReconcileTarget, reconcileProgressOf, seatedEntitlementsOf } from './provision-reconcile.js';
export type { ProvisionReconcileTarget, ReconcileScopeFields } from './provision-reconcile.js';
export { opsFailureReferenceWhere, withheldOpsFailure, withheldStaffFailure } from './ops-failure-reference.js';
export { landingRefusalSaid } from './landing-refusal.js';
export {
  exportBreaksOf,
  exportBreakRefusal,
  isExportBreakRefusal,
  isExportBreakUnjudged,
  bindExportBreaksOf,
  scopeMoveOf,
  bindExportBreakRefusal,
  BIND_EXPORT_BREAK_REFUSAL,
  isBindExportBreakRefusal,
} from './export-break.js';
export {
  promoteReviewDigest,
  assertPromoteReviewCurrent,
  promoteReviewRefusalOf,
  promoteRaceRefusal,
  servingRaceRefusal,
  autoAdmittedProdRefusal,
  bundlePrunedMoveRefusal,
  listedPromoteRefusal,
  rebindReviewDigest,
  assertRebindReviewCurrent,
  rebindReviewRefusalOf,
  rebindRaceRefusal,
  activationRaceRefusal,
  activationAppRefusal,
  isActivationRace,
  type ScopeActivationVersion,
  SERVES_NOW_CONDITION,
  SERVES_NOW_PREDICATE,
  servesNowParams,
  migratesFrom,
  servedFromRow,
  servesAsFrom,
  type ServedFrom,
  type ExpectedServing,
  type ReviewedVersion,
} from './promote-review.js';
// K-64: a family moves whole. Both adapters judge a move of a scope's script with it, in the step that writes.
export {
  CHILD_WAYS,
  FAMILY_JUDGED,
  activationAsNamedIn,
  childApartRefusal,
  samePair,
  scopeFamilyRefusalIn,
  scopeMovedOf,
  type FamilyAnswer,
  type FamilyChild,
  type NamedFamily,
  type ScopeFamily,
  type ScopeMoved,
  type ScopePair,
} from './scope-family.js';
// K-65 (#3539): a listed app's promote ranked major is refused within its major, one into an earlier
// major is refused, and one to a new major is served beside the old where the promote can serve it so.
// Both adapters judge with it.
export {
  BREAKING_WITHIN_MAJOR_REASON,
  breakingWithinMajorRefusal,
  EARLIER_MAJOR_RELEASE_REASON,
  earlierMajorReleaseTarget,
  earlierMajorsOf,
  majorEndRefusal,
  majorEndsAt,
  majorOf,
  NEW_MAJOR_UNSERVED_REASON,
  ON_EARLIER_MAJOR_SQL,
  releaseArtifactsOf,
  releasedEarlierMajorJson,
  releaseWithinMajorRefusal,
  SCRIPT_SERVING_VERSION_SQL,
  supersededMajorsJson,
  supersedeMajor,
  type RankedReleaseChange,
  type SupersedeMajor,
  type ReleaseClassifier,
  type ReleaseSide,
} from './release-within-major.js';
// K-65 between majors (#3539 part 3): what an install's move to a newer major judges first, the
// refusal of a bind naming another major than its script serves, and the notice an install is shown.
export {
  CROSS_MAJOR_BIND_REASON,
  crossMajorBindRefusal,
  installReleaseNoticeOf,
  MAJOR_MIGRATIONS_DIVERGE_REASON,
  majorMigrationsRefusal,
  releaseNoticeVersionIds,
  scriptMajorOf,
  type InstallReleaseNotice,
  type MajorSide,
  type MajorsServed,
  type NoticeChannelMove,
  type NoticeScope,
  type NoticeVersion,
  type NoticeVersionFacts,
  type ScriptMajor,
} from './adopt-major.js';
// #3374 decision (c): a version's retirement date, one rule both adapters judge it by.
export { versionRetirementJudgement } from './version-retirement.js';
export {
  PROVISIONED_VERSIONS_SQL,
  installsReconciledOf,
  installsReconciledNote,
  installReconciled,
  boundEverOf,
  boundShapesColumn,
  boundShapesOfColumn,
  provisionedVersionsParams,
  strandJudgmentsOf,
} from './install-receipts.js';
export type { InstallsReconciled, StrandJudgment } from './install-receipts.js';
export {
  migrationProgress,
} from './migration-progress.js';
export type { ScopeMigrationState } from './migration-progress.js';
export { foldMeterReading } from './meters.js';
export {
  MODEL_USAGE_RETENTION_DAYS,
  foldModelUsage,
  type ModelUsageFilter,
  type ModelUsageInput,
  type ModelUsageWindow,
  type ModelUsagePricing,
  type TenantModelUsageMeterFilter,
  type TenantModelUsageMeterRow,
} from './model-usage.js';
export {
  MARKUP_INSERT_SQL,
  MARKUP_SELECT_FOR_TENANT_SQL,
  MARKUP_SELECT_SQL,
  markupRecordValues,
  markupScheduleOf,
  newMarkupRow,
  type MarkupScheduleRecord,
} from './markup-schedule.js';
export {
  BUILD_USAGE_RETENTION_DAYS,
  type BuildUsageInput,
  type TenantBuildUsageFilter,
  type TenantBuildUsageRow,
} from './build-usage.js';
export type {
  MeterEntitlementInput,
  MeterInput,
  MeterScopeInput,
  MeterTenantInput,
} from './meters.js';
export {
  ATTACHMENT_BYTES_SQL,
  SCOPE_STORAGE_DDL,
  STORAGE_GAUGE_RETENTION_MONTHS,
  STORAGE_GAUGE_PRUNE_BATCH,
  forgetScopeStorage,
  listScopeAttachmentStorageRows,
  retireScopeStorage,
  storageRetentionHorizon,
  listScopeStorageAttemptRows,
  listScopeStorageRows,
  listScopeStoreStorageRows,
  pruneScopeStorageRows,
  readBoundedTenantStorageGauge,
  recordScopeStorageRows,
  ScopeVisitFailed,
  type ScopeStorageAttempt,
  type ScopeStorageFilter,
  type ScopeStorageReadingInput,
  type ScopeVisitFailure,
  STORAGE_HISTORY_LIMIT_MAX,
} from './storage-gauge.js';
export { BILLING_ROLLUP_RETENTION_MONTHS, billingRollupHorizon } from './billing-retention.js';
export {
  REQUEST_ROLLUP_DDL,
  REQUEST_ROLLUP_LIMIT_DEFAULT,
  REQUEST_ROLLUP_LIMIT_MAX,
  RequestRollupSaturated,
  listRequestDayRows,
  requestDayOfRow,
  type RequestDayRow,
  listRequestRollupDayRows,
  pruneRequestDayRows,
  recordRequestDayRows,
  readRequestMeterDayRows,
  readTenantRequestMeterRows,
  type RequestDayCount,
  type RequestDayFilter,
  type RequestDayReadInput,
  type RequestRollupDayFilter,
  type RequestMeterDayRow,
  type TenantRequestMeterRow,
} from './request-rollup.js';
export {
  COST_ROLLUP_DDL,
  COST_ROLLUP_LIMIT_DEFAULT,
  COST_ROLLUP_LIMIT_MAX,
  attributeCostDay,
  listCostDayRows,
  costDayKeyOf,
  costDayKeyAfter,
  costDayOfRow,
  costDayTotaller,
  type CostDayRow,
  type CostTotalRow,
  listCostRollupDayRows,
  pruneCostDayRows,
  readCostDirectory,
  recordCostDayRows,
  attributeScopeObjectCost,
  recordScopeObjectIdRow,
  recordScopeObjectRow,
  scopeObjectsDueRows,
  sumCostDayRows,
  recordCostContainerRows,
  recordCostR2Rows,
  costR2DueRows,
  CONTAINER_OBJECT_CLASS,
  CONTAINER_SCRIPT_PREFIX,
  type CostContainersInput,
  type CostR2Input,
  type CostR2Result,
  type CostContainersResult,
  type CostDayFilter,
  type CostDayKey,
  type CostDayTotal,
  type CostDayTotals,
  type CostDayTotalsFilter,
  type CostScope,
  type CostDayReadInput,
  type CostDirectory,
  type CostRollupDayFilter,
  type ScopeObjectReadInput,
  type ScopeObjectRecord,
  type ScopeObjectTarget,
} from './cost-rollup.js';
export {
  VERTICAL_OWNERS_BACKFILL,
  VERTICAL_OWNERS_DDL,
  assertScriptNamesFree,
  closeVerticalOwnerRow,
  listVerticalOwnerRows,
  openVerticalOwnerRow,
  verticalOwnerNow,
} from './vertical-owners.js';
export {
  METER_DAYS_DDL,
  METER_DAYS_LIMIT_DEFAULT,
  METER_DAYS_LIMIT_MAX,
  listMeterDayRows,
  meterDayOfRow,
  type MeterDayRow,
  listMeterDayTakeRows,
  pruneMeterDayRows,
  recordMeterDayRows,
  recordWokenMeterDayRows,
  recordPassMeterDayRow,
  pruneTenantMeterDayRows,
  compareMeterDayRows,
  METER_DAY_COMPARE_MAX_DAYS,
  type WokenMeterDayResult,
  type MeterDaySums,
  type MeterDayComparison,
  type MeterDayComparisonReading,
  type MeterDayFilter,
  type MeterDayTakeFilter,
  type MeterDayTakeInput,
  type MeterDayTakeResult,
} from './meter-days.js';
export {
  STALE_SCOPES_DDL,
  STALE_SCOPES_LIMIT_DEFAULT,
  STALE_SCOPES_LIMIT_MAX,
  listStaleScopeRows,
  listStaleScopeTakeRows,
  recordStaleScopeRows,
  type StaleScopeFilter,
  type StaleScopeTakeFilter,
  type StaleScopeTakeInput,
  type StaleScopeTakeResult,
  type StaleScopeThresholds,
} from './stale-scopes.js';

export {
  moduleLog,
  consoleLogSink,
} from './module-log.js';
export type {
  ModuleLog,
  ModuleLogLine,
  ModuleLogLevel,
  ModuleLogFields,
  ModuleLogFieldValue,
  ModuleLogSink,
  ModuleLogContext,
} from './module-log.js';
export {
  asyncInvocationId,
  asyncLinePass,
  consoleInvocationLineSink,
  ASYNC_LINES_PER_PASS,
} from './async-invocation-log.js';
export type { AsyncUnit, AsyncLinePass, InvocationLineSink } from './async-invocation-log.js';
export { invocationLine } from './invocation-line.js';
export type {
  AsyncInvocationKind,
  AsyncOutcome,
  InvocationLineFields,
  InvocationLogLine,
  OutputFieldsReport,
} from './invocation-line.js';

export {
  VERTICAL_EVENTS_DDL,
  EXPORT_HOPS_SQL,
  EXPORT_PREVIOUS_SQL,
  emptyImportResult,
  IMPORT_CURSORS_SQL,
  IMPORT_CURSOR_OF_SQL,
  IMPORT_CURSOR_ADVANCE_SQL,
  IMPORT_RECORD_SQL,
  OUTBOX_MARK_SQL,
  emittedSinceQuery,
  emittedReportOf,
  moveImportCursor,
  importCursorSourceOf,
  exportedSinceQuery,
  exportReadQuery,
  exportDue,
  exportReadPlan,
  planExportBatch,
  bindingReleases,
  keysStillNeeded,
  stampReleased,
  withheldNote,
  CrossVerticalRegistry,
  type ExportRow,
  type RegisteredImport,
  type RegisteredUse,
} from './vertical-events.js';
export { attributedView, type ConsumerDelivery, type HostAttribution } from './attribution.js';
export {
  isDeliveryRefusal,
  refuseDelivery,
  refusalJournalText,
  type DeliveryRefusal,
} from './delivery-refusal.js';
export {
  MEMBER_ADD_REQUESTED,
  MEMBER_REMOVE_REQUESTED,
  MEMBERSHIP_EXECUTOR_ID,
  MEMBERSHIP_REMOVAL_SKEW_MS,
  membershipEntity,
  membershipCopiesOwed,
  membershipCopyExecutorId,
  membershipRemoveExecutorId,
  memberRemoveRequestedPayload,
  registerMembershipExecutor,
  type MemberRemoveRequestedPayload,
  type MembershipExecutorOptions,
} from './membership-executor.js';
// K-82: the rollback copy of a scope's own roles into its tenant's directory.
export {
  copyIsLater,
  MEMBERSHIP_COPIES_DDL,
  MEMBERSHIP_COPIES_TABLE,
  MEMBERSHIP_COPY_POSITION_SQL,
  membershipCopyPlan,
  RECORD_MEMBERSHIP_COPY_SQL,
  tenantRoleKeyOf,
  type MembershipCopy,
  type MembershipCopyResult,
} from './membership-copy.js';
export {
  membershipFencesBackfillSql,
  MEMBERSHIP_FENCES_DDL,
  MEMBERSHIP_FENCES_TABLE,
  MEMBERSHIP_FENCE_SINCE_SQL,
  RAISE_MEMBERSHIP_FENCE_SQL,
  membershipFencesTableExists,
} from './membership-fence.js';
// K-70 (tenants × time data leaves the objects): the directory's outbox to the lake. Values only
// where another package imports them: the adapters, the control-plane API and its worker.
export {
  DIRECTORY_LAKE_DATASETS,
  DIRECTORY_LAKE_DATASET_NAMES,
  DIRECTORY_LAKE_DDL,
  DIRECTORY_LAKE_WINDOW_DAYS,
  directoryLakeWindowStart,
  ackDirectoryOutbox,
  ensureDirectoryLakeTriggers,
  advanceDirectoryLakeArchiveBackfill,
  advanceDirectoryLakeBackfill,
  parseDirectoryLakeCapture,
  pruneDirectoryLakeWindow,
  type DirectoryLakePruneRefusal,
  type DirectoryLakePruneVerdict,
  readDirectoryLakeBackfill,
  readDirectoryLakeCensus,
  readDirectoryLakeCapture,
  readDirectoryOutbox,
  setDirectoryLakeCapture,
  type DirectoryLakeArchiveState,
  type DirectoryLakeArchivePage,
  type DirectoryLakeArchiveWalk,
  type DirectoryLakeBackfillPage,
  type DirectoryLakeBackfillReadOptions,
  type DirectoryLakeCensusPage,
  type DirectoryLakeCensusReadOptions,
  type DirectoryLakeCensusRow,
  type DirectoryLakeCaptureOptions,
  type DirectoryLakeCaptureResult,
  type DirectoryLakeCaptureState,
  type DirectoryLakeDataset,
  type DirectoryLakeDatasetSpec,
  type DirectoryLakeRow,
  type DirectoryLakeSink,
  type DirectoryLakeSweepOptions,
  type DirectoryLakeSweepReport,
  type DirectoryLakeWindows,
  type DirectoryOutboxReadOptions,
} from './directory-lake.js';
// K-70: the admin log's whole archive in the lake, sealed per owner (`DIRECTORY_LAKE_ADMIN_ARCHIVE`).
export {
  ADMIN_ARCHIVE_KEYS_DDL,
  DIRECTORY_LAKE_ARCHIVED,
  DIRECTORY_LAKE_ARCHIVE_VERSION,
  adminArchiveKeyRecords,
  adminArchiveOwnerOf,
  isAdminArchiveOwner,
  sealAdminArchive,
  verifyAdminArchive,
  type AdminArchiveCandidate,
  type AdminArchiveKeyRecords,
  type AdminArchiveOpenItem,
  type AdminArchiveSealItem,
  type AdminArchiveUnverified,
  type AdminArchiveVerification,
  type DirectoryLakeArchiveCell,
} from './directory-lake-archive.js';
// K-68: the staff team list, read from the registry (owner decision 2026-12-10).
export {
  REGISTRY_TENANTS_DDL,
  REGISTRY_TENANTS_COLUMNS,
  REGISTRY_TENANTS_PAGE_MAX,
  REGISTRY_TENANT_DELETED,
  applyRegistryTenantSummaryIn,
  listRegistryTenantsIn,
  type RegistryTenant,
  type RegistryTenantEntry,
  type RegistryTenantPage,
  type RegistryTenantQuery,
  type RegistryTenantSummary,
} from './directory-registry-tenants.js';
// #3481: what of the admin and access logs the directory lake may hold, per action and read method.
export {
  ACCESS_LOG_LAKE_KEEP,
  ADMIN_LOG_LAKE_KEEP,
} from './directory-lake-keep.js';
export {
  DIRECTORY_LAKE_PROJECTED,
  DIRECTORY_LAKE_UNSHIPPED_TEXT,
  DIRECTORY_LAKE_PROJECTION_VERSION,
  projectDirectoryLakeRow,
  projectLakeColumn,
  type AdminLakeKeep,
  type LakeKeep,
} from './directory-lake-projection.js';

// K-68 (directory split), step 3a: a change across two directory objects commits its intent first.
export {
  DIRECTORY_CLAIMS_DDL,
  DIRECTORY_CROSSINGS_DDL,
  REGISTRY_OWNER,
  claimIn,
  confirmClaimIn,
  crossingIn,
  markCrossingClaimedIn,
  oneDatabaseDirectoryObjects,
  openCrossingsIn,
  readClaimIn,
  recordCrossingIn,
  releaseClaimIn,
  runCrossing,
  settleCrossingIn,
  tenantOwnerOf,
  type ClaimInput,
  type ClaimNamespace,
  type ClaimOutcome,
  type ClaimRow,
  type ClaimState,
  type ConfirmInput,
  type ConfirmOutcome,
  type CrossingInput,
  type CrossingLedgerPort,
  type CrossingRow,
  type CrossingState,
  type DirectoryClaimsPort,
  type DirectoryObjects,
  type ReleaseInput,
  type SettleInput,
} from './directory-crossing.js';
// K-73 (amends K-24; #3326): the platform's bookkeeping reads, one access-log row per pass.
export {
  ACCESS_SUMMARY_METHOD,
  AccessSummary,
  AccessSummarySlot,
  openAccessSummary,
  type AccessSummaryKeeper,
  type AccessSummaryResult,
  type KeptAccessSummary,
} from './access-summary.js';
// K-74: the Pipelines event sink, shared by the control plane's drain and a script-side lake writer.
export {
  createPipelinesEventSink,
  OUTBOX_LAKE_COLUMNS,
  MAX_REQUEST_BYTES as PIPELINES_MAX_REQUEST_BYTES,
  pipelineMisfit,
  byteLength as pipelineRowBytes,
  sendPacked,
  type EventRowShape,
  type PipelineColumn,
} from './pipelines-sink.js';
export { deploymentPage, type DeploymentPage, type DeploymentSnapshot } from './deployment-page.js';
export { versionSummary } from './version-summary.js';
export {
  STORAGE_SAMPLE_DATASETS,
  pruneDirectoryScopeStorageRows,
  pruneTenantScopeStorageRows,
  type TenantStoragePruneRefusal,
  type TenantStoragePruneResult,
} from './storage-prune-on-wake.js';
export { UPLOADED_FILE_REASON, assertNoSchemaLoss, loadSchemaLoss, loadSchemaRecord, schemaObjectsGone, uploadedFileAccept, viewsMadeBy, withViewsLeftOut } from './load-schema-guard.js';
export type { AcceptedEmptyCells, AcceptSchemaLoss, LoadSchemaLoss, LoadSchemaRecord, RestoreScopeOptions } from './load-schema-guard.js';
