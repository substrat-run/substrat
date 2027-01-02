import { outsideConnectorReleasesStopped, stoppedOutsideHandler } from './outside-releases-setting.js';
import './object-work-als.js';
import { projectClone } from './project-clone.js';
import { differingTablesOf, directoryCopyFaultCauseOf, fileDirectoryCopyFault } from './directory-copy-fault.js';
import { endTenantStudio, type TenantStudioEnd } from '@substrat-run/control-plane-api';
import type { PublishPerson, VerticalConnectorDeps } from '@substrat-run/control-plane-api';
import { passRuntimeImagesIn, reapedWorkspaceOf, sourceBuildService, builderTurnsService, studioRecordBackfillService, studioAdmittedScopesFor, builderSandboxObjectsService, githubConfig, installationToken, gh } from '@substrat-run/control-plane-api';
import { selectableModel } from '@substrat-run/model-providers';
import { costAnomaliesOf, servingCeilingOf, type ServingCeilingApiOptions, type ServingNotice } from '@substrat-run/control-plane-api';
/**
 * The shared control plane as a deployable Cloudflare Worker — now the whole
 * **portal**: it serves the console SPA, the audited control-plane API, and staff
 * OIDC sign-in, all from one origin (first-flow.md slices 1 + 3).
 *
 * Routing (per request; the coordinator is stateless):
 *   - `/api/auth/*` → the OIDC relying party (login/callback/logout) + `/session`
 *   - `/api/*`      → the control-plane router, behind `sessionPlatformAuth` — a
 *                     request with no rostered staff session is refused, and a method and path no
 *                     route owns is a 404 problem document
 *   - everything else → the console SPA (assets binding, SPA fallback)
 *
 * The module-less `ScopeDO` is bound only because `CloudflareScopeHost.provisionScope`
 * instantiates one (host.ts) — nothing domain-shaped runs here; the real scope DOs
 * live in the vertical's deployment.
 *
 * Deploy: `pnpm --filter @substrat-run/control-plane deploy` (builds the console,
 * then `wrangler deploy`; needs Workers Paid for DO SQLite + a D1 for the roster).
 */
import { WorkerEntrypoint, waitUntil } from 'cloudflare:workers';
import { Hono, type Context } from 'hono';
import { readGithubChanges } from './github-changes.js';
import { writeGithubCheckRuns } from './github-check-runs.js';
import { pruneReviews } from './review-store.js';
import { answerPruneAsk, pruneAskRefusal } from './prune-ask.js';
import { createReviewApi, REVIEW_ENTITLEMENT } from './reviews.js';
import { ReviewJobDO, REVIEW_SENTINEL_SCOPE, reviewConfig, spendDeps, spendReadsFor } from './review-job.js';
import { reviewSpend } from './review-spend.js';
import { ObservabilityCacheDO, durableCubeStore } from './obs-cache-do.js';
import { checkRelayCaller, webhookSourceKey, legacyWithholdOf, RELAY_DRAIN_ROUTE, relayCallerCoverageOf, relayCallerRequirementOf, type RelayRoute, ownValuesHolderAt, platformCallAdmissionFor, relayCallerOf, scopeNamedBy, type DeploymentValues, type RelayCallerEnv, type RelayCallerVerdict, type RelayScopeLookup } from './relay-caller.js';
import { writeRelayRefusedLine, writeUpCallLine } from './up-call-line.js';
import { environmentRelayMail } from './environment-relay-mail.js';
import { connectRequestResponse } from './connect-request-page.js';
import { appConnectorOAuthOn, connectorOAuthClientIn, connectorOAuthClientsOf, connectorOAuthResponse } from './connector-oauth.js';
import {
  CONNECT_CREDENTIAL_TOKEN_FIELD,
  connectCredentialPostPaired,
  connectCredentialResponse,
  connectCredentialUnconfirmed,
  connectCredentialUnpaired,
  newConnectCredentialToken,
} from './connect-credential-page.js';
import { sendAsTenant, TenantMailRefusal } from './tenant-mail.js';
import {
  LIST_PAGE_MAX,
  PRODUCTION_ENVIRONMENT,
  parsePlatformBaseDomains,
  platformHostnameDomain,
  personaIssuerUrl,
  platformActorId,
  tenantId,
  connectionId as connectionIdSchema,
  scopeId,
  STUDIO_BUILDER_CONTRACT,
  STUDIO_BUILDER_MEMBER,
  STUDIO_BUILDER_ANSWER_TTL_MS,
  studioBuilderInput,
  studioInstallRequest,
  emailRelayRequest,
  SOCIAL_RELAY_SELF_PATH,
  SOCIAL_RELAY_SELF_PROVEN_HEADER,
  socialRelaySelfRequest,
  PROVISION_SIBLING_KIND,
  PROVISION_CHILD_KIND,
  ARCHIVE_SCOPE_KIND,
  PEER_INVOKE_KIND,
  PLATFORM_BROKER_PEER_HANDOVER_MARK,
  PROVISION_TENANT_KIND,
  SET_ENTITLEMENTS_KIND,
  SET_PAYMENT_STANDING_KIND,
  MODEL_USAGE_KIND,
  SWEEP_RUNS_KIND,
  PROVISION_RECONCILE_KIND,
  DELIVER_LOGOUT_KIND,
  SEND_EMAIL_KIND,
  verticalSlug,
  type IssuerMailBrokerCallsBinding,
  type LakeMarkAnswer,
  type LakeSealAnswer,
  type LakeSealerCallsBinding,
  type LakeSealItem,
  type CredentialResolution,
  type CredentialResolver,
  CONNECT_PROVIDER_KIND,
  CONNECT_LINK_SEND_KIND,
  CONNECT_REQUEST_PATH_PREFIX,
  CONNECT_CREDENTIAL_KIND,
  CONNECT_CREDENTIAL_PATH_PREFIX,
  CONNECTOR_OAUTH_CALLBACK_PATH,
  CONNECTOR_OAUTH_START_PATH,
  connectorDispatchKind,
  CONNECTOR_DISPATCH_KIND_PREFIX,
  outsideConnectorProvider,
  isVerticalConnectorProvider,
  type ConnectionReach,
  STORE_DRIVERS,
  scopeStorePublicKeysFrom,
  storeActorKeysFrom,
  type ReservedStoreOperation,
  type ScopeStoreNeed,
  type StoreDriverRegistration,
  mailInRelayRequest,
  errorCodeOf,
  type ErrorCode,
  wireLegacyWithheldFor,
  isUndecodablePlatformRequest,
  platformRequestId,
} from '@substrat-run/contracts';
import { SOURCE_ITEM_PRESIGN_PATH, SOURCE_ITEM_PROCESS_PATH, SOURCE_UPLOAD_RELAY_PREFIX, sourceUploadStep, SubstratError as SourceReadError } from '@substrat-run/contracts';
import { SCOPE_PROMPT_PATH } from '@substrat-run/contracts/wire-headers';
import type { CloudflareUsageDay, Connection, ConnectionId, HostnameBinding, ManifestImports, PlatformActorId, PlatformRequestId, Scope, Tenant, TenantId, ScopeId } from '@substrat-run/contracts';
import { buildPackagesList } from './build-packages-list.js';
import { facetUploadOptions } from './facet-settings.js';
import { oldBuildPaths } from './old-build-paths.js';
import { dueWorkOwner, dueWorkOwners, switchesInForce, waitedDeploysOf } from './switches-in-force.js';
import { directoryLakeAdminArchiveOf } from './directory-lake-archive.js';
import { brokerRetirementCensus, CENSUS_STATUSES } from './delivery-broker-census.js';
import { liveRuleCheck } from './delivery-live-rule-check.js';
import {
  deliveryEnvironmentOf,
  environmentOfPreviewSlug,
  runPlatformSweep,
  type PlatformSweepOptions,
  OWNED_REAP_HORIZON_MS,
  retentionReapDueAt,
  scopeRetentionDays,
  retentionWindowDays,
  retentionCutoff,
  snapshotReapDueAt,
  tenantReapDueAt,
  isRetentionReapDue,
  isSnapshotReapDue,
  isTenantReapDue,
  reapTenantThroughScopes,
  SignInRecordsLeft,
  type OwnedReap,
  runConnectorSweep,
  setSweepFailing,
  drainScopeEvents,
  type ConnectorSweepOptions,
  type OpsFailureInput,
  runCrossVerticalFrom,
  HOME_SCOPE_TYPE,
  isPrimaryScope,
  ScopeVisitFailed,
  StorageReadUnsupported,
  takeScopeStorageReading,
  emptyOrphanAttachmentReport,
  STORAGE_GAUGE_PRUNE_BATCH,
  visitOrphanAttachmentScope,
  type StorageGaugeOwner,
  type OrphanAttachmentOwner,
  ConnectorRevokeUnsupported,
  globalFetch,
  type CrossVerticalOptions,
  type PlatformSweepReport,
  type SweepNetMode,
  type ReconcileOutcome,
  type ConnectionBinder,
  type ScopeHost,
  type ConnectionsEnding,
  type SecretBox,
  type SweepRunInput,
  type HostAdmin,
  type OrphanAttachmentOutcome,
  type OrphanAttachmentSweepOptions,
  type RequestRollupSweepOptions,
  type RequestRollupSweepReport,
  type CostRollupSweepOptions,
  type CostRollupSweepReport,
  type ScopeObjectsSweepOptions,
  type ScopeObjectsSweepReport,
  type MeterSnapshotSweepReport,
  type StaleScopeSweepReport,
  type FailingRun,
  parseDirectoryLakeCapture,
  type DirectoryLakeDataset,
  type DirectoryLakeWindows,
  type DirectoryLakeSweepReport,
  CADENCE_DUE_BY_ALARM,
  PURGE_DUE_BY_EVENT,
  PASS_RECORDS_ON,
  retryOwedDependentErasures,
  DEPENDENT_ERASURE_PASS_MAX,
  type DueOwedErasure,
  AccessSummarySlot,
  type KeptAccessSummary,
  type PeerIntentAnswer,
  type ScopeAttachments,
  isActiveContentType,
  outboxPruneHour,
  type OutboxAlarmPruned,
  type ServingPointer,
  type SettledMailAnswer,
  type StoredMailMode,
  OUTBOX_RETENTION_DAYS,
  owedForTheMarkAlone,
} from '@substrat-run/kernel';
import {
  CloudflareScopeHost,
  ControlPlaneDO,
  durableRegistryReads,
  createD1TenantStores,
  createR2BlobStores,
  defineScopeDO,
  defineKickCoalescerDO,
  meterPlatformEntries,
  platformObjectWork,
  type PlatformObjectWork,
  defineConnectionSweepDO,
  defineTenantDueWorkDO,
  reconcileOwnedByTenant,
  scopeCopyOwnedByTenant,
  tenantDueWorkName,
  type TenantDueCheck,
  type TenantDueItem,
  type TenantDueKind,
  type DirectoryArmedWork,
  type TenantDueWorkDo,
  defineTenantDueIndexDO,
  readTenantDueIndexRows,
  runTenantDueNudge,
  tenantDueCoverage,
  coverageEvidence,
  nudgeEvidence,
  type TenantDueEvidenceEntry,
  TENANT_DUE_INDEX_NAME,
  type ScopeDueOverduePage,
  type TenantDueIndexDo,
  kickCoalescerName,
  type KickCoalescerDo,
  type KickOutcome,
  type ConnectorDelegation,
  type EventDrainDelegation,
  type PeerSwitchDelegation,
  type ImportCursorDelegation,
  type CapabilityDelegation,
  type EntityGrantDelegation,
  type SystemSwitchDelegation,
  type LifecycleDelegation,
  type LifecycleRetryItem,
  type LifecycleRetryOwner,
  analyticsEngineConnectorCallRecorder,
  type AnalyticsEngineDatasetLike,
  type BrokerRetirementVerdict,
  defineCopyJobDO,
  CONNECTION_SWEEP_COMMON_NAME,
  type ConnectionSweepDo,
} from '@substrat-run/adapter-cloudflare';
import {
  type PersonaIssuerSeam,
  createControlPlaneApi,
  type ControlPlaneApiOptions,
  gateAllowanceCache,
  wireCountsCache,
  fleetConnectionsComparer,
  type FleetConnectionsComparer,
  erasePersonAtScope,
  sweepScopeScriptCopies,
  pruneArchiveScripts,
  pruneStoreScripts,
  storeScriptRetentionMode,
  assertNoUnreachableScopeCopies,
  claimScopeScriptReap,
  drainScopeScriptCopies,
  reapSignInRecords,
  createWfpUploader,
  connectStateKeysOf,
  connectStateKeyProblem,
  createScopeStoreEnsurer,
  createStoreCanaryEnsurer,
  readStoreScriptSettings,
  runStoreFleetRebuild,
  storePlatformFingerprint,
  storeRebuildBudget,
  STORE_REBUILD_PASS_SUBREQUESTS,
  callPlatformScopeStoreAt,
  type ScopeStoreEnsurerOptions,
  type StoreCanaryTarget,
  type StoreDriverApprovals,
  createWfpBindingsPatcher,
  createWfpModulesFetcher,
  createWfpScriptBindingsReader,
  createWfpScriptDeleter,
  restorePassBoxApplication,
  loaderMigrationExtractor,
  createWfpWireSettingsApi,
  createCfObservabilityReader,
  brokerDatasetReadiness,
  brokerDeliveryLakeApps,
  storeCallPersonApps,
  lakePassNetOf,
  lakePassNetSelects,
  LakePassNetTally,
  type LakePassNet,
  readSignalsApps,
  executorFirstDueApps,
  sweepNetApps,
  scopeFacetMoveApps,
  SUPERVISOR_SIGNED_PATH_NAMES,
  SUPERVISOR_SIGNED_PATHS,
  supervisorSignedApps,
  supervisorSignedEnvironmentOf,
  type SupervisorSignedApps,
  facetEgressApps,
  snapshotStoreJobStarts,
  brokerDeliveryLakeReadiness,
  type BrokerDeliveryLakeReadiness,
  controlPlaneDatasetsTaken,
  type BrokerDatasetReadiness,
  type CfObservabilityOptions,
  createRouterRequestDayReader,
  createCloudflareUsageDayReader,
  createCatalogScriptReader,
  catalogScriptsOnDay,
  readCatalogScripts,
  listDispatchScripts,
  listAllDispatchScripts,
  type ListNamespaceScriptsFn,
  type EnvironmentNamespace,
  createCfDoNamespaceReader,
  createR2AccessLogSink,
  createPipelinesEventSink,
  type EventRowShape,
  createPipelinesDirectoryLakeSink,
  parseDirectoryLakeReads,
  adminArchiveLakeOf,
  parseDirectoryLakeAdminWindow,
  parseDirectoryLakeRetention,
  prunableDirectoryDatasets,
  type DirectoryLakeReadsSetting,
  createR2SqlEngine,
  type LakeQueryEngine,
  createR2BackupStore,
  wholeCopySinceArchive,
  DELETED_SCOPE_BACKUP_TTL_MS,
  type ScopeBackupStore,
  createR2DirectoryBackupStore,
  removeScopeEndingBackups,
  backupDirectoryIfDue,
  DIRECTORY_COPY_PASS_BUDGET_MS,
  parseDirectoryCopyByReference,
  referenceFaults,
  pruneAccessLogBatches,
  pruneEndedScopeBackups,
  pruneScopeBackups,
  createCustomHostnameProvisioner,
  reconcileEnvironmentOwnScope,
  namedEnvironmentOf,
  reconcileEnvironmentScope,
  reconcilePayloadFor,
  reconcileOutcomeOf,
  releaseReconciledCopy,
  reconcileThenReassert,
  reconcilePendingHostnames,
  runHostnameIssuance,
  runPlatformHostnameHeal,
  HOSTNAME_ISSUANCE_FIRST_LOOK_MS,
  HOSTNAME_ISSUANCE_POLL_MS,
  reconcileScopeSocialRelay,
  relayHostnames,
  selfReconcileSocialRelay,
  type ScopeReconcileDeps,
  isCustomHostname,
  type SocialRelayOptions,
  firstBuilderAuth,
  mintScopeBuilderToken,
  mintTenantToken,
  SERVICE_TOKEN_HEADER,
  scopeBuilderTokenAuth,
  buildTokenAuth,
  type ScopeBuilderGrant,
  firstPlatformActorAuth,
  pushTokenBuilderAuth,
  tenantTokenAuth,
  serviceTokenAuth,
  sessionPlatformAuth,
  UNSAFE_devPlatformActorAuth,
  drainScopePlatformRequests,
  scopeMoveRefusalOf,
  fileStaleIntents,
  staleIntentAfterMs,
  intentDrainNetCompare,
  intentDrainNetOf,
  intentDrainNetOn,
  walkedWakeOf,
  scopeDueLate,
  intentDrainNetSelects,
  noteScopeDue,
  scopeDueOf,
  scopeScriptKey,
  unreachedRowFate,
  type IntentDrainNet,
  type ScopeDueRef,
  type ScopeDueWalked,
  type StaleIntentsFiled,
  drainAllowancePause,
  verticalConnectorDispatchHandler,
  verticalConnectorInspector,
  verticalConnectorScopeSync,
  verticalConnectorSweeper,
  resolveVerticalConnectorTarget,
  connectionTakesUploads,
  verticalConnectorReadsOf,
  openCredentialCandidate,
  resolveInjectedCredential,
  completeConnectorOAuthRound,
  refreshConnectorOAuth,
  startConnectorOAuthRound,
  type ConnectorOAuthCompleteDeps,
  type CredentialResolverDeps,
  admitOutsideConnectorRelease,
  createOutsideConnectorScriptUploader,
  outsideConnectorBinder,
  outsideConnectorBindings,
  outsideConnectorDispatchHandler,
  outsideConnectorSweeper,
  type OutsideConnectorRunDeps,
  outsideConnectorWorkerTransport,
  type PlatformRequestHandler,
  type VerticalConnectorDeclarationOf,
  relayConnectionUpsert,
  relayConnectionBind,
  relayConnectionBindings,
  relayConnectionEntityBind,
  relayConnectionSync,
  relayConnectionCheckout,
  relayConnectionUnbind,
  relayConnectionRevoke,
  ConnectionRelayError,
  relayConnectUrl,
  redeemConnectRequest,
  connectRequestDrainHandler,
  connectCredentialDrainHandler,
  openConnectCredentialForm,
  submitConnectCredentialForm,
  type ConnectCredentialDeps,
  type ConnectCredentialStored,
  type SourceBindingModeOptions,
  connectLinkSendHandler,
  connectLinkUrlOf,
  mintConnectLinkUrl,
  relayWriteIntentHandlers,
  type RelayWriteIntentDeps,
  type ConnectLinkSendDeps,
  relayConnectLinkMint,
  relayConnectLinkList,
  relayConnectLinkRevoke,
  ConnectUrlRelayError,
  provisionSiblingHandler,
  provisionChildHandler,
  unreapedChildrenOf,
  archiveScopeHandler,
  peerInvokeHandler,
  type EnvironmentPeerCallOutcome,
  provisionTenantHandler,
  setEntitlementsHandler,
  setPaymentStandingHandler,
  modelUsageHandler,
  sweepRunsHandler,
  provisionReconcileHandler,
  reconcileOnWakeEnabled,
  reconcileWakeOnlyOf,
  reconcileWarmupEnabled,
  reconcileWarmupPlan,
  runOwnedReconcile,
  RECONCILE_ALARM_ACTOR,
  RECONCILE_ON_WAKE_ACTOR,
  PLATFORM_SWEEP_ACTOR,
  connectorDispatchHandler,
  deliverLogoutHandler,
  sendEmailHandler,
  oncePerIntent,
  type ClaimIntent,
  type PlatformRequestOutcome,
  type ManagedTenantDeps,
  type PlatformDrainContext,
  type PlatformDrainReport,
  type DeployVerticalFn,
  type FetchVerticalAssetFn,
  type CustomHostnameProvisioner,
  type PlatformActorAuth,
  type ConnectionInspector,
  type PlatformRuntime,
  type DoNamespaceReader,
  platformScopeStoresFor,
  type PlatformScopeStoreDispatch,
  scopeStoresOf,
  unrouteScope,
  unreachablePlatformScopeStores,
  type PlatformScopeStores,
  type PreviewAuthDeps,
  type OutsideConnectorReleaseBytes,
  type OutsideConnectorNamespace,
  type OutsideConnectorScriptUploader,
  type OutsideConnectorReleaseOf,
  outsideConnectorReleaseOf,
  StreamedUploadMismatch,
  brokerPeerDelivery,
  type PeerInvokeDeps,
  type PlatformDrainOptions,
  relaySourceItemPresign,
  relaySourceItemProcess,
  type SourceReadRelayOptions,
  verticalConnectorProcessor,
  verticalConnectorPresigner,
  relaySourceUpload,
  cleanUpExpiredSourceUploads,
  endSourceUploads,
  verticalConnectorUploader,
  sourceReadHeadersAdmit,
} from '@substrat-run/control-plane-api';
import {
  ControlPlaneError,
  VerticalClient,
  type ClientScope,
  platformSignedFetch,
  isRouteMiss,
  isScopeNotHeld,
  notHeldIsBenign,
  sweepScopeAttachments,
  hostedCrossVerticalReach,
  retireClientsOfReapedScope,
  settleUnrecordedOutcomes,
  versionReachedAt,
  scopeDeployment,
  type ScopeDeployment,
  type ScopeDeploymentLadder,
  advanceCopyJob,
  advanceStoreMoveJob,
  copyJobThrewRetryMs,
  openRoutedStore,
  isStoreMoveJob,
  type CopyJobRecord,
  type StoreMoveJobRecord,
  removeManagedSignIn,
  studioSignInFor,
  studioBuilderAnswerFor,
  type StudioBuilderDeps,
  studioInstallFor,
  createCfModelCostReader,
  runModelReconciliationPass,
  type ModelCostReader,
  type TenantDueEvidenceQuery,
} from '@substrat-run/control-plane-api';
import { connectionStateOf as connectionStateOfHost } from '@substrat-run/control-plane-api';
import { connectorWebhookAddress, connectorWebhookResponse, countWebhookFault, enterConnectorWebhook, readConnectorWebhookBody, receiveConnectorWebhook, WebhookAdmission } from '@substrat-run/control-plane-api';
import { CONNECTOR_WEBHOOK_ROUTE } from '@substrat-run/contracts';
import { consumeConnectorScriptNonce, landConnectorScriptLanding } from './connector-scripts.js';
import { durableCopyJobs, durableStoreMoveJobs } from './copy-jobs.js';
import { tellCopyFailures, type FailedCopy } from './copy-failure.js';
import { failureInOurWords, tellCannotReconcile, tellReconcileFailure } from './reconcile-failure.js';
import { defineReconcileWarmupDO, reconcileWarmupName, type ReconcileWarmupDo } from './reconcile-warmup.js';
import { assistantFor } from './assistant.js';
import { backstopPriceOf, modelUsageBackstopOn } from './model-backstop.js';
import { noteLakeRefusedOnly } from './lake-refused-only.js';
import { MailQuotaDO, MailQuotaHeld, countedTransport, mailClassOf, mailQuotaAlertOf, readMailQuota } from './mail-quota.js';
import { problemForThrow, refuse, refuseRelayed, refuseStatus } from './problem.js';
import { controlPlaneRequestId } from './request-id.js';
import type { EmailTransport, SendEmailBinding } from '@substrat-run/adapter-email';
import { mountOidcRoutes, sessionFromHeaders, signVisitorIdentity } from '@substrat-run/oidc-rp';
import { transportFor, senderFor } from './email.js';
import { sendEmailDepsOf } from './email-intent.js';
import {
  INTENT_CLAIM_PREFIX,
  INTENT_CLAIM_PRUNE,
  INTENT_DONE_KEPT_MS,
  claimIntentAt,
  decideIntentClaim,
  type IntentClaimAnswer,
  type IntentClaimState,
  type IntentClaims,
} from './intent-claim.js';
import { intentNetUnwoken, INTENT_NET_UNWOKEN_MS } from './intent-net-unwoken.js';
import { beginIntentNetDay, renoteIncompleteIndex, type IntentNetDay, type IntentNetFellBack } from './intent-net-day.js';
import { handleInboundEmail, mailInAddressBook, mailInAddressDeps, mailInTenantDoor } from './mail-in.js';
import {
  MailInError,
  mailInAddressOf,
  requestMailInAddress,
  revokeMailInAddress,
  rotateMailInAddress,
} from '@substrat-run/connector-mail-in';
import { DIGEST_MARK_KEY, failureDigestWatermark, sendFailureDigest, type DigestMark, type DigestMarkStore } from './failure-alerts.js';
import { calledFailureFacts } from './failure-facts.js';
import { fileCostJumpAlert } from './cost-alerts.js';
import { fileScriptDriftAlert } from './script-drift-alert.js';
import { fileBuilderMemoryAlert, readBuilderStatuses } from './builder-memory-alert.js';
import { drainedOrNotHeld, fileNotHeld, undrainedOrNotHeld } from './event-drain-not-held.js';
import { unrecordedPassOf } from './platform-request-unrecorded.js';
import { oidcStaffSessionReader, oidcStaffBearerReader, staffRefusalOf, type StaffAuthEnv } from './staff-auth.js';
import { regionalConfig } from './region-configure.js';
import { publishRegionDirectories } from './region-directory.js';
import { regionManifestReader as regionManifestOf } from './region-support.js';
import { fleetRegionRoutes } from './fleet-regions.js';
import { d1StaffRoster, grantStaff, listStaff, revokeStaff } from './staff-roster.js';
import { mountCliAuthRoutes } from './cli-auth.js';
import { mountModelAccessRoutes } from './model-access.js';
import { builderTenantsFor, studioTenantsFor, oidcBuilderReader, resolveWhoami } from './builder-auth.js';
import { mountPersonaIssuer, PersonaIssuerDO } from './persona-issuer.js';
import { dispatchNamespaceOf } from './dispatch-namespace.js';
import { saasRoutingTargetOf } from './saas-routing-target.js';
import {
  CONNECTORS,
  connectionInspectorsFor,
  connectorGrantsFor,
  mailSendersFor,
  connectFlowsFor,
  connectorSweepersFor,
  connectorSweepEveryMinutesFor,
  connectorSweepReadsLong,
  connectorSweepNeverWaitedOutFor,
  connectionBindersFor,
  paymentCheckoutsFor,
  stripeBillingCardDoors,
  scopeOwnable,
  environmentOwnable,
  type ConnectorEnv,
} from './connectors.js';
import { secretBoxFor, secretBoxKeyOf } from './secret-box.js';
import { typedHostDoorFor } from './typed-hosts.js';
import { sourceReadInstallCap, sourceReadPersonCap } from './source-reads.js';
import { sourceHeaderCheckFor, verticalConnectorBinderFor, verticalConnectorDepsFor, type ConnectorCallsBinding } from './vertical-connectors.js';
import {
  checkConnectionSweeps,
  checkOverdueConnectionSweeps,
  CONNECTION_SWEEP_DAILY_LIMITS,
  connectionSweepLimited,
  recordConnectionSweepLimit,
  recordConnectionSweepDraw,
  noticeConnectionSweepCount,
  connectorIndexEvidenceOf,
  connectorSweepCheckOf,
  connectorSweepOwnerOf,
  connectorSweepReceiptOf,
  connectorWakeEvidenceOf,
  walksConnectionsThisPass,
  ownsConnectionSweep,
  sweepOwnConnection,
  type ConnectorIndexCheck,
  type ConnectorSweepOwner,
} from './connection-sweep.js';
import {
  LAKE_BACKLOG_AT_KEY,
  LAKE_REFUSED_ONLY_KEY,
  LAKE_BACKLOG_KICK,
  LAKE_BACKLOG_LEASE_MS,
  PEER_BROKER_ASK_MS,
  PEER_BROKER_ASKED_AT_KEY,
  PEER_TAKEN_MAX,
  SCOPE_WAKE_CHECK_GRACE_MS,
  SCOPE_WAKE_EVENT_BATCH,
  intentCheckTally,
  scopeWakeAnswerOf,
  scopeWakeCheckLogOf,
  RETURNED_KICK,
  SCOPE_WAKE_KICK,
  SCOPE_WOKE_AT_KEY,
} from './scope-wake.js';
import { SettledMailTally, storedMailModeOf } from './settled-mail-pass.js';
import {
  SCHEDULED_PASS_OBJECT,
  PASS_SUMMARY_PREFIX,
  claimScheduledPass,
  firstPassOfHour,
  passSummaryKeeper,
  reportUnclosedPass,
  type PassSummaryStore,
  decideScheduledPass,
  releaseScheduledPassState,
  type ScheduledPassAnswer,
  type ScheduledPassClaim,
  type ScheduledPassClaims,
  type ScheduledPassState,
} from './scheduled-pass.js';
import { lakeHoldsWrappingKey, reportLakeWithoutKey } from './lake-seal.js';
import { answerScopePrompt, scopePromptsUploadOptions } from './scope-prompts.js';
import { lakeWriterAppsOf, lakeWriterOf, markShippedForLakeWriter, sealForLakeWriter } from './lake-sealer.js';
import { boxCanaryOf } from './box-canary.js';
import { askDashboardKey, type DashboardKeyBinding } from './dashboard-key.js';
import {
  BROKER_KICK,
  BROKER_LAKE_KICK,
  BROKER_PEER_RETURNED_KICK,
  BROKER_SEED_KICK,
  brokerAskedFor,
  brokerHoldFrom,
  brokerPeerHoldOf,
  peerCallsReturnedIn,
  lakeHoldOf,
  deliveryBrokerSwitchesOf,
  drainRetiredConfigured,
  drainRetiredTally,
  type DeliveryBrokerMode,
} from './delivery-broker-switch.js';
import { environmentQueuedPeerCallsOn } from './environment-queued-peer-calls.js';
import { ReadinessNotFound, readDeliveryReadiness, readinessQueryOf } from './delivery-readiness-read.js';
import { peerCallsAtBroker, readPeerRetirement } from './peer-retirement-read.js';
import {
  LAKE_BEHIND_KEY,
  lakeBehindApply,
  lakeBehindDayOf,
  lakeBehindToday,
  lakeBehindVisits,
  lakeHourTaken,
  type LakeBehindChange,
  type LakeBehindState,
  type LakeBehindStore,
} from './lake-behind.js';
import {
  GAUGE_HANDOFF_FRESH_MS,
  RECONCILE_WARMUP_CHECK_MS,
  GATEWAY_PROVIDERS,
  BROKER_INTENT_RETURNS_MS,
  DRAIN_KICK_LATER_TRY_MS,
  HELD_SCOPE_REST_MS,
  KICK_LATER_TRY,
  MOVING_SCOPE_REST_MS,
  SHUT_SCOPE_REST_MS,
  PLATFORM_DRAIN_KICK_BUDGET_MS,
  PLATFORM_DRAIN_PASS_SCOPE_BUDGET_MS,
  PLATFORM_DRAIN_KICK_ROUNDS,
  PLATFORM_DRAIN_KICK_WINDOW_MS,
  CARRIED_RECORD_MS,
  PLATFORM_DRAIN_PARTS,
  PREVIEW_EMAIL_REFUSAL,
  DRAIN_ROW_ERROR_CHARS,
  LAKE_PRUNE_HANDOFF_LEASE_MS,
  INTENT_DRAIN_NET_CLEARS,
  STORAGE_GAUGE_BATCH,
} from './constants.js';

/**
 * Whether code reviews are priced at zero (hosted-review-runner.md Q1b: zero-rated in phases 1–2,
 * billed from phase 3). The tenant sees each review's tokens and what it would cost either way.
 */
const REVIEWS_ZERO_RATED = true;

/** The placeholder scope-DO class: kernel only, no modules. */
export const ScopeDO = defineScopeDO([], {});

/**
 * #1705 PR 2: the router kick's global bound. One instance per producer scope decides WHEN a
 * producer's outgoing edges run: at most one pass per `CROSS_VERTICAL_KICK_WINDOW_MS`, and a burst
 * costs one pass plus one trailing pass. The pass is the sweep's own: `runCrossVerticalFrom`,
 * over the same reach and gates, which re-resolves the producer as its tenant's primary instance.
 * So the object holds no authority. It is handed only the scope the router resolved.
 */
export const CrossVerticalKickDO = defineKickCoalescerDO<Env>({
  run: (env, producer) => runCrossVerticalPass(env, producer),
  // outward-words-allow: a staff log line, searched by its words; a rename breaks a saved search
  onError: (err) => console.error('cross-vertical kick: the pass failed; the sweep is the backstop', err),
});

/**
 * #3365: one object per scope decides WHEN a kicked platform-intent drain runs, and runs it from
 * its alarm rather than inside the kick. A kick used to drain inline, in the router's `waitUntil`:
 * cut off after ~30 s with a connector call in flight (whose lease then held the scope's dispatches
 * for its full length), one listing per kick, and nothing coming back for what it did not reach. Here
 * a drain re-lists and refills until its rounds or its budget run out, and a drain that stops with
 * more to do is run again at the window's end, until one finishes. Scopes have their own objects, so
 * one scope's backlog never waits behind another's. The drain is the sweep's own `drainOneScope`, so
 * the object holds no authority; it is handed only a scope the route found on record.
 */
const PlatformDrainKickBase = defineKickCoalescerDO<Env>({
  windowMs: PLATFORM_DRAIN_KICK_WINDOW_MS,
  passesFromAlarm: true,
  // K-74: a broker asks once and hands the intent over, and a retired pass never runs it. So this
  // object comes back for what its drain left pending, until the scope has none or its app is not live.
  later: {
    waitsMs: BROKER_INTENT_RETURNS_MS,
    // D-90 (§5): a return keeps the peer calls the live receiver handed back, so it follows them (a started process).
    // And one that was held when its own wake asked no longer asks, so this object comes back for it too.
    of: (wants) => {
      const byBroker = brokerAskedFor(wants, 'intents');
      const returned = wants?.has(RETURNED_KICK) === true;
      if (!byBroker && !returned) return null;
      return [
        'intents',
        ...(byBroker ? [BROKER_KICK, ...peerCallsReturnedIn(wants).map((id) => `${BROKER_PEER_RETURNED_KICK}${id}`)] : []),
        ...(returned ? [RETURNED_KICK] : []),
      ];
    },
  },
  run: async (env, { tenantId: t, scopeId: s }, wants, returns, storage) => {
    // K-69: only what the kicks asked for. Each intent run spends one of its attempts, whose ceiling
    // is set for the pass's cadence, so a kick that asked for the lake alone must not run them too.
    const asked = (part: (typeof PLATFORM_DRAIN_PARTS)[number]) => wants === null || wants.has(part);
    const more: string[] = [];
    const keep: string[] = [];
    let drop: string[] = [];
    let intentsLeft = true;
    let held = false;
    let move: 'moving' | 'moved' | undefined;
    // Taken whatever the run does, so a record is never held past the run it was carried to.
    const carried = takeCarried(t, s, returns, Date.now());
    // Only from a kick that asked for the intents: a lake kick's record says nothing of the ask before it.
    const forIntents = carried?.forIntents ? carried : undefined;
    if (asked('intents')) {
      const byBroker = brokerAskedFor(wants, 'intents');
      const returned = wants?.has(RETURNED_KICK) === true;
      const report = await drainOneScope(env, t, s, {
        ...(forIntents ? { rec: forIntents.rec, ...(forIntents.verdict ? { verdict: forIntents.verdict } : {}) } : {}),
        rounds: PLATFORM_DRAIN_KICK_ROUNDS,
        deadline: Date.now() + PLATFORM_DRAIN_KICK_BUDGET_MS,
        // A5: a broker's kick among those this pass covers drains the scope unheld.
        byBroker,
        // A returned scope was told to stop asking, so its returns always run what is left, a broker's or not.
        onlyIfRetired: !returned && returns >= BROKER_INTENT_RETURNS_MS.length,
        // D-90 (§5): but for the queued peer calls the broker's peer receiver owns, unless handed back.
        peerReturned: peerCallsReturnedIn(wants),
        brokerSeed: wants?.has(BROKER_SEED_KICK) === true,
        leaveHeld: true,
      });
      // The scope is reaped: nothing is left to drain, now or later, so its drain object ends.
      if (report.gone) return { gone: true };
      held = report.held === true;
      move = report.move;
      // #3540: what this drain left pending, in the tenant due index, where the setting selects the app.
      await noteIntentDue(env, storage, t, s, report);
      // D-90 (§5): a named call that settled is followed no more, whatever else is left pending.
      drop = (report.peerNamesSettled ?? []).map((id) => `${BROKER_PEER_RETURNED_KICK}${id}`);
      // The rest of a broker's drain is still its broker's: a retired scope would hold it otherwise.
      // D-90 (§5): and the calls handed back, and the seed's exemption, are still the rest's.
      if (report.more === true) {
        more.push(
          'intents',
          ...(byBroker ? [BROKER_KICK] : []),
          ...peerCallsReturnedIn(wants).map((id) => `${BROKER_PEER_RETURNED_KICK}${id}`).filter((name) => !drop.includes(name)),
          ...(wants?.has(BROKER_SEED_KICK) === true ? [BROKER_SEED_KICK] : []),
          ...(returned ? [RETURNED_KICK] : []),
        );
      }
      // D-90 (§5): a young call the going-live pass ran is no broker's; the return follows it as handed back.
      keep.push(...(report.peerSeeded ?? []).map((id) => `${BROKER_PEER_RETURNED_KICK}${id}`));
      // A deployment out of reach was not asked, so nothing says its intents are settled.
      // D-90 (§5): a peer call left to the broker's peer receiver is its to retry, not this object's to come back for.
      const left = report.pending - (report.peerLeftToBroker ?? 0);
      intentsLeft = report.unreachable === true || ((report.brokerOwned === true || returned) && (left > 0 || report.more === true));
    }
    if (asked('events')) {
      // The scope's lake shipment, where the scopes own it. Its own failure is its own: the scope
      // asks again on its back-off.
      const backlog = wants?.has(LAKE_BACKLOG_KICK) === true;
      const byBroker = brokerAskedFor(wants, 'events');
      let failed = false;
      // K-73: the carried record, unless the run drained intents first: that can take minutes, and the scope may
      // have moved meanwhile, so the lake then reads its own.
      const known = asked('intents') ? undefined : carried;
      const left = await drainScopeLake(env, t, s, { byBroker, backlog, ...(known ? { known } : {}) }, storage).catch((err) => {
        console.error('platform drain kick: the lake drain failed; the scope asks again', { scopeId: s, err });
        failed = true;
        return 'done' as const;
      });
      // A scope that is reaped asks no more, and its drain object ends. The intents' drain above has read the
      // record where it ran; a record that cannot be read here says nothing.
      if (failed && !asked('intents')) {
        const rec = await hostFor(env).admin.getScopeRecord(SWEEP_ACTOR, t, s).catch(() => undefined);
        if (rec?.status === 'reaped') return { gone: true };
      }
      // A full batch continues the lake alone: the next pass ships events and runs no intent. The rest of
      // a broker's ask is still the broker's, as for its intents above: a retired scope would hold it otherwise.
      // G (#3473): and what a retired scope's broker left behind is asked for once as the broker's (`as-broker`).
      if (left !== 'done') more.push('events', ...(byBroker || left === 'as-broker' ? [BROKER_LAKE_KICK] : []), ...(backlog ? [LAKE_BACKLOG_KICK] : []));
    }
    if (held || move) {
      // The intents of a held scope wait, with every name they were asked under; the lake's part was served above.
      // Its own wake is told to stop asking (`drainScopeAnswer`), so what waits is this object's once it is back.
      // A scope a move holds waits the same way, for a short time: the ask its store makes once it is opened ends the rest.
      const names = wants === null ? ['intents'] : [...wants].filter((w) => w !== 'events' && w !== BROKER_LAKE_KICK && w !== LAKE_BACKLOG_KICK);
      const waiting = [...new Set([...names, RETURNED_KICK])];
      const ms = held ? HELD_SCOPE_REST_MS : move === 'moving' ? MOVING_SCOPE_REST_MS : SHUT_SCOPE_REST_MS;
      return more.length > 0 ? { more: [...more, ...waiting] } : { rest: { ms, wants: waiting } };
    }
    return { more, ...(intentsLeft ? {} : { later: false as const }), ...(keep.length > 0 ? { keep } : {}), ...(drop.length > 0 ? { drop } : {}) };
  },
  onError: (err) => console.error('platform drain kick: the drain failed; the sweep is the backstop', err),
});

/**
 * K-73: the scope's record the door read, carried into the drain object's run so the run does not read
 * it again. Each read is an access-log row, and at rest a scope's pulse asks for a drain
 * several times an hour, so the second read of the same record was a third of what the log took in.
 *
 * Why a carried record is not stale for what the run decides: the run already decides everything (the
 * scope on record and active, its tenant, its version, its kind, its delivery) on ONE record, read at its
 * start, for its whole budget (`PLATFORM_DRAIN_KICK_BUDGET_MS`, minutes, across its rounds). A record
 * carried from the door is older than that one by at most this bound, a few seconds against those
 * minutes, which is the race the run already has with a scope archived, suspended, re-pinned or moved (to
 * its facets, or to another script) while it runs, by a path that kicks nothing, and the one an inline drain
 * (`drainScopeAnswer` without a drain object) has always had. Its tenant is still read by the run itself.
 *
 * Only a run whose NEWEST kick carried a record takes one: a kick without a record (the warm-up after a
 * promote re-pins the install, a connection upsert, a redriven delivery) clears what an earlier kick
 * carried, since it was sent to be served by a fresh read. And the intents take one only from a kick that asked
 * for them (`forIntents`): a lake kick joining the run of an intents kick that carried none leaves the intents
 * their fresh read. A record past the bound and a run the coalescer
 * starts again for what was left (the first run took the record) read afresh. A return the object makes on
 * its own reads afresh from its second on (`returns` > 0); the first return is passed 0, and so takes a
 * record only a kick carried within the bound, which is that kick's own. Memory only: the run in another instance, after an eviction, finds
 * nothing and reads, as before. The bound is `CARRIED_RECORD_MS`.
 */

/** By drain object (`kickCoalescerName`): the record its last kick carried, and when the kick handed it over (in the door's request, just after its read). */
const carriedRecords = new Map<string, HeldRecord>();
type HeldRecord = CarriedScope & { forIntents: boolean; verdict?: CarriedVerdict };

/**
 * Kept only for the scope the kick names, and only while young; older entries go as a new one comes. A kick
 * that carries no record (or one for another scope) clears the one an earlier kick left.
 */
function carryRecord(t: TenantId, s: ScopeId, known: Scope | undefined, now: number, forIntents: boolean, verdict?: CarriedVerdict): void {
  for (const [key, held] of carriedRecords) if (now - held.at > CARRIED_RECORD_MS) carriedRecords.delete(key);
  const key = kickCoalescerName(t, s);
  if (!known || known.tenantId !== t || known.id !== s) carriedRecords.delete(key);
  else carriedRecords.set(key, { rec: known, at: now, forIntents, ...(carriedVerdictFor(known, verdict) ? { verdict: verdict! } : {}) });
}

/**
 * K-73: the broker verdict the door read for the record it carries, kept beside it only when it is that
 * record's (`verdictKeyOf`) and was read: an `unreadable` one is read again by the run, as before. It goes
 * with the record, so it is as old as the record at most (`CARRIED_RECORD_MS`), and the run decides on it
 * for its budget as it decides on the record.
 */
function carriedVerdictFor(rec: Scope, verdict: CarriedVerdict | undefined): boolean {
  return verdict !== undefined && verdict.verdict !== 'unreadable' && verdict.key === verdictKeyOf(rec);
}

/** The carried record and its verdict, taken (never left for a second run), when the run is a kick's and the record young. */
export function takeCarried(t: TenantId, s: ScopeId, returns: number, now: number): HeldRecord | undefined {
  const key = kickCoalescerName(t, s);
  const held = carriedRecords.get(key);
  carriedRecords.delete(key);
  if (!held || returns > 0 || !stillCarried(held, now)) return undefined;
  return held;
}

/** K-73: a scope's record as the door read it, and when the kick handed it over. */
export type CarriedScope = { rec: Scope; at: number };

/** The carried record while it is within its bound NOW, asked at each use; past it the caller reads its own. */
export function stillCarried(carried: CarriedScope | undefined, now: number): Scope | undefined {
  return carried && now - carried.at <= CARRIED_RECORD_MS ? carried.rec : undefined;
}

/** `takeCarried`'s record alone. */
export function takeCarriedRecord(t: TenantId, s: ScopeId, returns: number, now: number): Scope | undefined {
  return takeCarried(t, s, returns, now)?.rec;
}

/**
 * #3461: the scope's drain object also remembers when the scope's own wake last asked it for the
 * scope's intents (`SCOPE_WAKE_KICK` among a kick's wants), across its windows. The pass's check
 * mode holds an intent only if that ask came after it (`scopeWokeAtFor`): that ask's drain runs
 * every pending intent, and the wake keeps asking while one stays. A scope on an adapter that does
 * not wake itself never asks, so its intents are the pass's, as before. One key per scope whose
 * wake ever asked, and no alarm of its own.
 */
export class PlatformDrainKickDO extends PlatformDrainKickBase {
  /** #4364: a run is under way in this instance, however long it takes. */
  #inRun = false;

  /** The rows each method reads and writes, as scope-work points; none where no dataset is bound (`platform-object-work.ts`). */
  readonly objectWork: PlatformObjectWork | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.objectWork = platformObjectWork(ctx, env, 'PlatformDrainKickDO');
  }

  override async kick(tenantId: TenantId, scopeId: ScopeId, wants?: readonly string[], known?: Scope, verdict?: CarriedVerdict): Promise<KickOutcome> {
    carryRecord(tenantId, scopeId, known, Date.now(), !wants || wants.includes('intents'), verdict);
    if (wants?.includes(LAKE_BACKLOG_KICK)) await this.ctx.storage.put(LAKE_BACKLOG_AT_KEY, new Date().toISOString());
    if (wants?.includes(SCOPE_WAKE_KICK)) {
      await this.ctx.storage.put(SCOPE_WOKE_AT_KEY, new Date().toISOString());
      return super.kick(tenantId, scopeId, wants.filter((w) => w !== SCOPE_WAKE_KICK));
    }
    return super.kick(tenantId, scopeId, wants);
  }

  /** #3540 (c): whether the last lake run found only rows the lake refuses (`LAKE_REFUSED_ONLY_KEY`). */
  async lakeRefusedOnly(): Promise<boolean> {
    return (await this.ctx.storage.get(LAKE_REFUSED_ONLY_KEY)) !== undefined;
  }

  /** #4364: each run of a handed-over backlog renews the hold the pass asks about, as it starts and as it ends. */
  override async alarm(info?: AlarmInvocationInfo): Promise<void> {
    const renew = async () => {
      if (await this.ctx.storage.get(LAKE_BACKLOG_AT_KEY)) await this.ctx.storage.put(LAKE_BACKLOG_AT_KEY, new Date().toISOString());
    };
    const asked = (await this.ctx.storage.get<{ wants?: string[] | null }>('state'))?.wants?.includes(LAKE_BACKLOG_KICK) === true;
    // The runtime's `info` is handed on: the coalescer's next alarm is later than the time this one runs for.
    if (!asked) return super.alarm?.(info);
    await renew();
    this.#inRun = true;
    try {
      await super.alarm?.(info);
    } finally {
      this.#inRun = false;
      await renew();
    }
  }

  /**
   * #4364: whether this object ships the scope's lake, asked by a pass holding a batch it has read and
   * not shipped. True while a run is under way and for {@link LAKE_BACKLOG_LEASE_MS} after the last one,
   * and then the object is asked again, so the pass leaves nothing behind it. One that died, or finished
   * long ago, answers false and forgets: the scope is the pass's.
   */
  async resumeLakeBacklog(tenantId: TenantId, scopeId: ScopeId): Promise<boolean> {
    const at = await this.ctx.storage.get<string>(LAKE_BACKLOG_AT_KEY);
    if (!at) return false;
    if (!this.#inRun && Date.now() - Date.parse(at) >= LAKE_BACKLOG_LEASE_MS) {
      await this.ctx.storage.delete(LAKE_BACKLOG_AT_KEY);
      return false;
    }
    await this.kick(tenantId, scopeId, ['events', LAKE_BACKLOG_KICK]);
    return true;
  }

  /**
   * K-74: a retired scope holds an intent its broker should have had run by now, and the drain that
   * found it must leave it alone. Nothing would run one no broker asked for while the app was live
   * (raised before, or given up on), so this object takes it, unless it already comes back for this scope.
   */
  async keepIntents(tenantId: TenantId, scopeId: ScopeId): Promise<boolean> {
    if ((await this.ctx.storage.get<{ later?: unknown }>('state'))?.later) return false;
    await this.kick(tenantId, scopeId, ['intents', BROKER_KICK]);
    return true;
  }

  /**
   * D-90 (§5): the overdue queued peer calls a drain left to the broker. One the broker holds is its to
   * retry. One it does not (never handed over, its name lost on the way back, or lost by the broker) is
   * nobody's, so this object takes it by name, as it takes a call the broker hands back, and comes back for
   * it until it settles. Each time it takes any, it writes one line with how many (`peer-calls-taken`). A broker
   * that cannot be read is asked again later.
   */
  async takePeerCalls(tenantId: TenantId, scopeId: ScopeId, ids: readonly string[], environment: string | null): Promise<void> {
    const state = await this.ctx.storage.get<{ wants?: string[] | null; later?: { wants: string[] } }>('state');
    const carried = new Set(peerCallsReturnedIn(new Set([...(state?.wants ?? []), ...(state?.later?.wants ?? [])])));
    const open = ids.filter((id) => !carried.has(id));
    if (open.length === 0 || carried.size >= PEER_TAKEN_MAX) return;
    const now = Date.now();
    if (now - ((await this.ctx.storage.get<number>(PEER_BROKER_ASKED_AT_KEY)) ?? 0) < PEER_BROKER_ASK_MS) return;
    await this.ctx.storage.put(PEER_BROKER_ASKED_AT_KEY, now);
    const rec = await hostFor(this.env).admin.getScopeRecord(SWEEP_ACTOR, tenantId, scopeId);
    const target = await drainTarget(rec, resolveVerticalForScopeFor(this.env));
    if ('report' in target) return;
    const held = await peerCallsAtBroker(target.client, tenantId, environment);
    const taken = open.filter((id) => !held.has(id)).slice(0, PEER_TAKEN_MAX - carried.size);
    if (taken.length === 0) return;
    await this.kick(tenantId, scopeId, ['intents', BROKER_KICK, ...taken.map((id) => `${BROKER_PEER_RETURNED_KICK}${id}`)]);
    console.log('peer-calls-taken', JSON.stringify({ scopeId, calls: taken.length }));
  }

  /**
   * One drain at a time per intent whose effect cannot be taken back (`intent-claim.ts`). No other call
   * is delivered between the read and the write.
   */
  async claimIntent(id: PlatformRequestId, holder: string): Promise<IntentClaimAnswer> {
    const key = INTENT_CLAIM_PREFIX + id;
    const now = Date.now();
    const answer = decideIntentClaim(await this.ctx.storage.get<IntentClaimState>(key), now);
    if (answer.state === 'claimed') await this.ctx.storage.put<IntentClaimState>(key, { at: now, holder });
    const oldest = await this.ctx.storage.list<IntentClaimState>({ prefix: INTENT_CLAIM_PREFIX, limit: INTENT_CLAIM_PRUNE });
    const old = [...oldest].filter(([, claim]) => claim.at < now - INTENT_DONE_KEPT_MS).map(([k]) => k);
    if (old.length > 0) await this.ctx.storage.delete(old);
    return answer;
  }

  /** Ends a claim its holder still has: with the outcome kept when it is done, else free to run again. */
  async endIntent(id: PlatformRequestId, holder: string, done: PlatformRequestOutcome | null): Promise<void> {
    const key = INTENT_CLAIM_PREFIX + id;
    const held = await this.ctx.storage.get<IntentClaimState>(key);
    if (held?.holder !== holder) return;
    if (done) await this.ctx.storage.put<IntentClaimState>(key, { ...held, done });
    else await this.ctx.storage.delete(key);
  }

  /**
   * #3540: a due note for this scope, handed over by the pass that read it from the index and drained the
   * scope itself (what an index-driven net's own drain would have noted), or a clear for a row no drain
   * object would clear (its scope gone or archived, its app no longer selected, the setting off).
   * Sent from this object's storage, as its own drains' notes are, so the two never disagree about what
   * the index holds. `uncounted`: a clear made with the setting off, outside the day's count of index writes.
   */
  async forwardScopeDue(ref: ScopeDueRef, oldestAt: number | null, decidedAt?: number, decidedOldestAt?: number, uncounted?: boolean): Promise<'unchanged' | 'noted' | 'cleared' | 'stale' | 'refused' | 'unbound'> {
    const index = tenantDueIndexFor(this.env);
    if (!index) return 'unbound';
    // `decidedAt` and `decidedOldestAt` (a clear only): the stamp and the oldest of the row the pass read,
    // so a note written since that read stays, one in the same millisecond included.
    const decided = oldestAt === null && decidedAt !== undefined ? { decidedAt, ...(decidedOldestAt !== undefined ? { decidedOldestAt } : {}) } : {};
    return noteScopeDue(this.ctx.storage, index, ref, oldestAt, { force: true, ...decided, ...(uncounted ? { uncounted } : {}) });
  }

  /** When the scope's own wake last asked for its intents, or null when it never has. */
  async scopeWokeAt(): Promise<string | null> {
    return (await this.ctx.storage.get<string>(SCOPE_WOKE_AT_KEY)) ?? null;
  }

  /**
   * #4189: the scheduled pass and each regional deploy use separately named instances
   * that drain nothing. No other call is delivered between the read and the write.
   */
  async claimScheduledPass(holder: string, slot: number | null, detailed?: boolean): Promise<ScheduledPassClaim | ScheduledPassAnswer> {
    const held = await this.ctx.storage.get<ScheduledPassState>(SCHEDULED_PASS_OBJECT);
    const { claim, state, unclosedSince } = decideScheduledPass(held, { holder, slot, now: Date.now() });
    if (claim === 'claimed') await this.ctx.storage.put(SCHEDULED_PASS_OBJECT, state);
    // The string is what a caller on the other version of the code, at a deploy or a rollback, reads.
    return detailed ? { claim, unclosedSince: unclosedSince === null ? null : new Date(unclosedSince).toISOString() } : claim;
  }

  /** Ends the claim, if `holder` still has it: one that ran past its claim must not end the next pass's. */
  async releaseScheduledPass(holder: string): Promise<void> {
    const held = await this.ctx.storage.get<ScheduledPassState>(SCHEDULED_PASS_OBJECT);
    const next = releaseScheduledPassState(held, holder);
    if (JSON.stringify(next) !== JSON.stringify(held)) await this.ctx.storage.put(SCHEDULED_PASS_OBJECT, next);
  }

  /** K-73: the running pass's access summary, kept beside its claim until its row is written. */
  async keepPassSummary(summary: KeptAccessSummary): Promise<void> {
    await this.ctx.storage.put(PASS_SUMMARY_PREFIX + summary.id, summary);
  }

  async dropPassSummary(id: string): Promise<void> {
    await this.ctx.storage.delete(PASS_SUMMARY_PREFIX + id);
  }

  async listPassSummaries(): Promise<KeptAccessSummary[]> {
    return [...(await this.ctx.storage.list<KeptAccessSummary>({ prefix: PASS_SUMMARY_PREFIX, limit: 100 })).values()];
  }

  /** #1416: where the last failure digest that went stopped reading, beside the pass's claim. */
  async failureDigestMark(): Promise<DigestMark | null> {
    return (await this.ctx.storage.get<DigestMark>(DIGEST_MARK_KEY)) ?? null;
  }

  /** Never moved back: of two passes that overlapped, the one that read later is the one to go on from. */
  async keepFailureDigestMark(mark: DigestMark): Promise<void> {
    const held = await this.ctx.storage.get<DigestMark>(DIGEST_MARK_KEY);
    if (!held || mark.at > held.at) await this.ctx.storage.put(DIGEST_MARK_KEY, mark);
  }

  /** #3540 (c): today's `LAKE_PASS_NET=on` behind set, in the scheduled pass's instance (`lake-behind.ts`). */
  async readLakeBehind(): Promise<LakeBehindState> {
    return lakeBehindToday(await this.ctx.storage.get<LakeBehindState>(LAKE_BEHIND_KEY), Date.now());
  }

  /** #3540 (c): one pass's changes to it, read and written with no other call between. */
  async applyLakeBehind(change: LakeBehindChange): Promise<LakeBehindState> {
    const next = lakeBehindApply(await this.ctx.storage.get<LakeBehindState>(LAKE_BEHIND_KEY), change, Date.now());
    await this.ctx.storage.put(LAKE_BEHIND_KEY, next);
    return next;
  }
}

meterPlatformEntries(PlatformDrainKickDO, (self) => (self as { objectWork?: PlatformObjectWork }).objectWork);

/** Where the scheduled pass is claimed, or undefined where the object is not bound. */
export function scheduledPassClaimsFor(env: Pick<Env, 'PLATFORM_DRAIN_KICK'>): ScheduledPassClaims | undefined {
  const ns = env.PLATFORM_DRAIN_KICK;
  return ns ? (ns.get(ns.idFromName(SCHEDULED_PASS_OBJECT)) as unknown as ScheduledPassClaims) : undefined;
}

/** Where the failure digest keeps its mark: the object that holds the pass's claim, where it is bound. */
function digestMarksFor(env: Pick<Env, 'PLATFORM_DRAIN_KICK'>): DigestMarkStore | undefined {
  const ns = env.PLATFORM_DRAIN_KICK;
  return ns ? (ns.get(ns.idFromName(SCHEDULED_PASS_OBJECT)) as unknown as DigestMarkStore) : undefined;
}

/** The answers of a drain object that has the kick stored, as against one out of reach or not asked. */
const KICK_TAKEN: readonly KickOutcome[] = ['ran', 'coalesced', 'deferred', 'rested'];

/** The claim a mail is sent under, at the scope's drain object; none where it is not bound. */
export function claimIntentFor(env: Pick<Env, 'PLATFORM_DRAIN_KICK'>): ClaimIntent {
  const ns = env.PLATFORM_DRAIN_KICK;
  return claimIntentAt((t, s) => (ns ? (ns.get(ns.idFromName(kickCoalescerName(t, s))) as unknown as IntentClaims) : undefined));
}

/**
 * #3461: when the scope's own wake last asked for its intents, read from its drain object. Null
 * where the object is not bound (no scope owns a phase then). A failed read throws; the drain reads
 * that as "never asked", and runs the intent.
 */
export async function scopeWokeAtFor(env: Pick<Env, 'PLATFORM_DRAIN_KICK'>, t: TenantId, s: ScopeId): Promise<string | null> {
  const ns = env.PLATFORM_DRAIN_KICK;
  if (!ns) return null;
  const stub = ns.get(ns.idFromName(kickCoalescerName(t, s))) as unknown as Pick<PlatformDrainKickDO, 'scopeWokeAt'>;
  return stub.scopeWokeAt();
}

/**
 * K-69 (rfc/tenant-scale.md §7.5): one object per vertical, where a promote's warm-up steps from its
 * alarm (`reconcile-warmup.ts`). A woken install is one kick of its own drain object: the drain's pull
 * runs the migration pass, which writes the reconcile ask the same drain then settles. Under
 * `RECONCILE_OWNER` the wake also leaves a check on the tenant's alarm, which reconciles an install whose
 * kick was lost or whose package never asks.
 */
export const ReconcileWarmupDO = defineReconcileWarmupDO<Env>({
  plan: (env, vertical) => reconcileWarmupPlan(hostFor(env).admin, SWEEP_ACTOR, vertical),
  wake: async (env, target) => {
    const kicked = await kickPlatformDrain(env, target);
    if (tenantOwnsDueWork(env, 'reconcile')) {
      await ensureTenantDueWork(env, target.tenantId, [{ kind: 'reconcile', unit: target.scopeId, dueAt: Date.now() + RECONCILE_WARMUP_CHECK_MS, fresh: true }])
        .catch((err: unknown) => console.error('reconcile warm-up: no check was left on the tenant alarm', { ...target, err }));
    }
    return kicked === 'lost' || kicked === 'unwired' ? 'lost' : 'woken';
  },
});

/**
 * The promote's starter for the warm-up, or undefined when it is off: `PROVISION_RECONCILE_WARMUP`
 * unset, the object or the drain objects it kicks not bound, or the on-wake handler switched off (a
 * woken install's ask would then settle without reconciling).
 */
export function reconcileWarmupStarterFor(
  env: Pick<Env, 'PROVISION_RECONCILE_WARMUP' | 'PROVISION_RECONCILE_ON_WAKE' | 'RECONCILE_WARMUP' | 'PLATFORM_DRAIN_KICK'>,
): ((vertical: string, versionId: string) => Promise<void>) | undefined {
  const ns = env.RECONCILE_WARMUP;
  if (!reconcileWarmupEnabled(env.PROVISION_RECONCILE_WARMUP) || !reconcileOnWakeEnabled(env.PROVISION_RECONCILE_ON_WAKE)) return undefined;
  if (!ns || !env.PLATFORM_DRAIN_KICK) return undefined;
  return (vertical, versionId) =>
    (ns.get(ns.idFromName(reconcileWarmupName(vertical))) as unknown as ReconcileWarmupDo).start(vertical, versionId);
}

/** #4315: the deployment that serves a scope, which redeems and settles its source reads and uploads. */
/**
 * #4315 (source-item-presign.md §5.8): where uploads are on, an unbind first aborts the open uploads
 * started through the binding and settles them in the scope's deployment (`endSourceUploads`), and a
 * scope's first bind consumes the choice its credential form recorded before the folder was bound (A2).
 */
function sourceUploadEndingFor(env: Env, host: ReturnType<typeof hostFor>): Pick<VerticalConnectorDeps, 'settleSourceUpload' | 'sourceModes'> {
  return env.SOURCE_ITEM_UPLOAD === 'on'
    ? {
        settleSourceUpload: async (at, body) => (await sourceDeploymentFor(env, host)(at)).sourceUploadSettle(body),
        sourceModes: () => sourceBindingModesFor(env, SERVICE_ACTOR),
      }
    : {};
}

/**
 * #4315 (§5.8): the host's `beforeConnectionsEnd` where uploads are on. A revoke, a team's delete and an
 * app's archive first abort the open uploads the platform started as the connections that end, while
 * the credential is still stored, and settle them; the host bounds the wait and swallows a failure. A
 * switch of a folder to `read` calls it too, after `read` is written, with `keep` (§20).
 */
async function endSourceUploadsBefore(env: Env, host: ScopeHost, ending: ConnectionsEnding & { keep?: boolean }): Promise<void> {
  const h = host as ReturnType<typeof hostFor>;
  const report = await endSourceUploads(
    {
      host: h,
      actor: SWEEP_ACTOR,
      uploader: verticalConnectorUploader(verticalConnectorDepsFor(env, h, SWEEP_ACTOR)),
      settle: async (at, body) => (await sourceDeploymentFor(env, h)(at)).sourceUploadSettle(body),
      now: () => Date.now(),
    },
    ending,
  );
  if (report.aborted + report.left + report.kept > 0) console.log('source-upload-end', { ...ending, ...report });
}

function sourceDeploymentFor(env: Env, host: ReturnType<typeof hostFor>) {
  return async (at: { tenantId: TenantId; scopeId: ScopeId }) => {
    const rec = await host.admin.getScopeRecord(CONNECTION_RELAY_ACTOR, at.tenantId, at.scopeId);
    const client = rec?.vertical ? await resolveVerticalForScopeFor(env)(rec) : undefined;
    if (!client) throw new Error(`no deployment serves scope ${at.scopeId}`);
    return client;
  };
}

/**
 * K-69, step 4.2 (#3376): one object per connection, whose alarm runs that connection's sweep when
 * `CONNECTOR_SWEEP_OWNER` selects it (`connection-sweep.ts`). The sweep is the pass's own
 * `runConnectorSweep` over the one connection, with the pass's options, so the object holds no
 * authority; it decides only when.
 */
export const ConnectionSweepDO = defineConnectionSweepDO<Env>({
  owned: (env, connection) => ownsConnectionSweep(connectorSweepOwnerFor(env), connection.id),
  run: (alarmEnv, connection) => {
    // K-73: one slot for every host this run builds, so a read made through the connector delegation's
    // own directory host (a landing's scope record) joins the sweep's summary rather than its own row.
    const env: Env = { ...alarmEnv, [PASS_ACCESS_SUMMARY]: new AccessSummarySlot() };
    const host = hostFor(env);
    const writes = pendingWrites();
    const options = connectorSweepOptionsFor(env, host, writes, connectorSweepOwnerFor(env), 'alarm');
    // #4315: the connection's expired uploads are aborted from its own alarm, as the connection (§5.8).
    const cleanUpUploads =
      env.SOURCE_ITEM_UPLOAD === 'on'
        ? async (c: Connection) => {
            if (!isVerticalConnectorProvider(c.provider)) return;
            const report = await cleanUpExpiredSourceUploads(
              {
                host,
                uploader: verticalConnectorUploader(verticalConnectorDepsFor(env, host, SWEEP_ACTOR)),
                settle: async (at, body) => (await sourceDeploymentFor(env, host)(at)).sourceUploadSettle(body),
                now: () => Date.now(),
              },
              c,
            );
            if (report.aborted + report.landedBySync + report.expired + report.failed + report.left > 0) console.log('source-upload-clean-up', { connectionId: c.id, ...report });
          }
        : undefined;
    return sweepOwnConnection({ host, actor: SWEEP_ACTOR, options, settle: () => writes.settle(), ...(cleanUpUploads ? { cleanUpUploads } : {}) }, connection);
  },
  onError: (err) => console.error('connection sweep: the run failed; the next is armed at the interval', err),
  dailyRuns: CONNECTION_SWEEP_DAILY_LIMITS.runs,
  dailyActiveMs: (_env, connection) =>
    connectorSweepReadsLong(connection.provider) ? CONNECTION_SWEEP_DAILY_LIMITS.longPassActiveMs : CONNECTION_SWEEP_DAILY_LIMITS.activeMs,
  onLimit: (env, connection, limit) => recordConnectionSweepLimit(hostFor(env), connection, limit),
  common: {
    count: (env) => env.CONNECTION_SWEEP!.get(env.CONNECTION_SWEEP!.idFromName(CONNECTION_SWEEP_COMMON_NAME)) as unknown as ConnectionSweepDo,
    guaranteedMs: CONNECTION_SWEEP_DAILY_LIMITS.guaranteedMs,
    commonMs: CONNECTION_SWEEP_DAILY_LIMITS.commonMs,
    onDraw: (env, connection, activeMs) => recordConnectionSweepDraw(hostFor(env), connection, activeMs),
  },
  // #3376: notes into the tenant due index only while the pass reads it (`CONNECTOR_SWEEP_CHECK`).
  index: (env) => (connectorSweepCheckOf(env.CONNECTOR_SWEEP_CHECK) === 'walk' ? undefined : tenantDueIndexFor(env)),
});

/**
 * #3376: a tenant just stored a credential for (vertical, provider). Under `CONNECTOR_SWEEP_CHECK`,
 * each selected live connection of it is armed now, so its object's first note reaches the index
 * without waiting for a walk. Never throws: the walk still finds a connection this missed.
 */
export async function armUpsertedConnections(env: Env, upserted: { tenantId: TenantId; vertical: string; provider: string }): Promise<void> {
  const owner = connectorSweepOwnerFor(env);
  if (owner === 'pass' || !env.CONNECTION_SWEEP || connectorSweepCheckOf(env.CONNECTOR_SWEEP_CHECK) === 'walk') return;
  try {
    const rows = await hostFor(env).admin.listConnections(SWEEP_ACTOR, upserted);
    const { check } = await checkConnectionSweeps(env.CONNECTION_SWEEP, rows, owner);
    console.log('connector-upsert-arm', { tenantId: upserted.tenantId, provider: upserted.provider, ...check });
  } catch (err) {
    console.error('connector upsert arm failed; the walk arms it', err);
  }
}

/**
 * A person stored a connection's credential, so what its failing sweeps were being waited out for may
 * be gone: the wait ends, and the next pass or alarm sweeps it. Never throws.
 */
async function endSweepWaits(env: Env, upserted: { tenantId: TenantId; vertical: string; provider: string }): Promise<void> {
  try {
    const host = hostFor(env);
    for (const c of await host.admin.listConnections(SWEEP_ACTOR, upserted)) await setSweepFailing(host, c, null);
  } catch (err) {
    console.error('connector sweep wait not ended at a credential write; it ends on its own', err);
  }
}

/** K-69, step 4.2: who sweeps the connections here (`CONNECTOR_SWEEP_OWNER`). */
function connectorSweepOwnerFor(env: Env) {
  return connectorSweepOwnerOf(env.CONNECTOR_SWEEP_OWNER, Boolean(env.CONNECTION_SWEEP));
}

/**
 * K-69: what a scope's kick is answered — which phases the scope's own wake owns here: the intent
 * drain wherever this deployment can run it from the drain object, and never the lake, which is the
 * pass's in code (`LAKE_DRAIN_OWNER`) and read from no setting.
 */
function scopeWakeAnswerFor(env: Env) {
  return scopeWakeAnswerOf({ kick: Boolean(env.PLATFORM_DRAIN_KICK) });
}

/**
 * Ship one batch of a scope's events to the lake, the pass's own read→ship→stamp, from the scope's
 * drain object, for a scope the pass does not ship itself. Answers whether more waits; false for
 * any other scope, so a kick never ships beside a pass that is shipping too. The lake is the pass's
 * (`LAKE_DRAIN_OWNER`), so a scope's own wake asking for it ships nothing here.
 *
 * A6 (#3472): a scope whose lake its broker owns (`DELIVERY_BROKER_LAKE`, and for a named
 * environment's scope `DELIVERY_BROKER_LAKE_ENVIRONMENTS` too) is shipped here whoever
 * owns the phase, since the pass hands it here too (`eventDrainDelegate`): this object, one pass at a
 * time, is then the scope's one shipper. A kick that is not the broker's leaves its young events to
 * the broker (`BROKER_LIVE_HOLD_MS`) and ships the older ones, which is the broker's backstop.
 * #4364: a `backlog` the pass handed over is shipped here whoever owns the phase too: the pass asks
 * this object before it ships a scope again (`resumeLakeBacklog`), so there is still one shipper.
 * G (#3473): where `DELIVERY_DRAIN_RETIRED` retires the scope's drain, such a kick leaves every event to
 * the broker, and where one is older than the hold this object asks itself once as the broker, as
 * `keepIntents` does for an overdue intent. Nothing else would ask for such an event until the scope's
 * next: one committed before its scope heard that the lake is its broker's, one a redrain reopened, one
 * whose delivery is a dead letter. Each such run writes `delivery-drain-retired-lake`, zeros included,
 * naming the pair: runs of zero `overdueEvents` are the evidence that its broker ships its lake by itself.
 */
/**
 * Target architecture §11: the columns the bound events stream was provisioned with. Every stream a
 * control plane binds was recreated from the `outbox-stream-schema.generated.json` that carries
 * `trace_id` (D-92), so the drain writes it into every row. A stream created before the column refuses
 * a row that carries it: binding one would stall the drain on every scope.
 */
const EVENT_ROW_SHAPE: EventRowShape = { traceId: true };

/**
 * What a kick ships a scope's lake with where its broker owns it, else undefined (the drain's own
 * lake, unheld). G (#3473): a scope whose drain the switch retires first leaves every event to its broker.
 */
export async function lakeDrainOf(
  env: Env,
  rec: Scope,
  byBroker: boolean,
  now: number,
): Promise<{ app: string | null; retired: boolean; hold: ReturnType<typeof lakeHoldOf> } | undefined> {
  const owner = await brokerLakeOwnerOf(env, rec);
  if (!owner) return undefined;
  const retired = owner.drainRetired === true;
  return { app: rec.vertical, retired, hold: lakeHoldOf(retired, byBroker, now) };
}

/**
 * Ships one scope's lake from its drain object. `known` (K-73) serves the owner check and the read of the events
 * while it is young; the stamp reads the record itself, since it has to land where the rows are then.
 */
async function drainScopeLake(env: Env, t: TenantId, s: ScopeId, opts: { byBroker: boolean; backlog: boolean; known?: CarriedScope }, storage?: DurableObjectStorage): Promise<'done' | 'more' | 'as-broker'> {
  const owner = await brokerLakeOwnerFor(env, t, s, opts.byBroker, opts.known);
  const handedOver = opts.backlog && env.SUBSTRAT_OUTBOX_STREAM !== undefined;
  if (!owner && !handedOver) return 'done';
  const retired = owner?.retired === true;
  const hold = owner?.hold ?? {};
  const host = hostFor(opts.known ? { ...env, [KICK_CARRIED]: opts.known } : env);
  const { shipped, stamped, held, overdue = 0, left, skipped } = await drainScopeEvents(host, { actor: SWEEP_ACTOR }, createPipelinesEventSink(env.SUBSTRAT_OUTBOX_STREAM!, EVENT_ROW_SHAPE), {
    tenantId: t,
    scopeId: s,
    budget: SCOPE_WAKE_EVENT_BATCH,
    ...hold,
  }).catch(async (err: unknown) => {
    if (storage) await noteLakeRefusedOnly(storage, s, 'threw').catch(() => undefined);
    throw err;
  });
  if (retired && !opts.byBroker) {
    console.log('delivery-drain-retired-lake', { tenantId: t, app: owner?.app, scopeId: s, heldEvents: held ?? 0, overdueEvents: overdue });
    // The run this asks for says whether only refused rows are left, so this one, which shipped nothing, does not.
    if (overdue > 0) return 'as-broker';
  }
  if (storage) await noteLakeRefusedOnly(storage, s, { shipped, held, skipped });
  // A batch the scope stamped nothing of would come back full for ever, two seconds apart.
  return left !== undefined && stamped !== 0 ? 'more' : 'done';
}

/**
 * #4364: the pass's side of a backlog: hand a scope's drain object the rest of it, and ask before
 * shipping whether the object still has it. Undefined where the object is not bound, and the rest then
 * waits for the next pass, as it always has.
 */
export function eventDrainBacklogFor(env: Pick<Env, 'PLATFORM_DRAIN_KICK'>): PlatformSweepOptions['eventDrainBacklog'] {
  const ns = env.PLATFORM_DRAIN_KICK;
  if (!ns) return undefined;
  return {
    // A lost kick is logged there; the next pass finds the batch full again and kicks again.
    handOver: async (scope) => void (await kickPlatformDrain(env, { tenantId: scope.tenantId, scopeId: scope.id }, ['events', LAKE_BACKLOG_KICK])),
    resume: (scope) =>
      (ns.get(ns.idFromName(kickCoalescerName(scope.tenantId, scope.id))) as unknown as Pick<PlatformDrainKickDO, 'resumeLakeBacklog'>)
        .resumeLakeBacklog(scope.tenantId, scope.id),
  };
}

/**
 * A6 (#3472): the pass's hand-off of a scope whose lake its broker owns. The scope's drain object is
 * kicked for its events and the pass ships nothing for it. A lost kick is still the object's: the
 * broker retries its ask, and the next pass kicks again, so no two runners ever ship one scope.
 */
export async function delegateLakeToDrainObject(env: Env, scope: Scope, at?: { due: boolean }): Promise<boolean> {
  if (!(await brokerOwnsLakeOf(env, scope))) return false;
  // #3540 (c): under `on`, a marked scope outside its hour and not behind is not visited at all: its own
  // wake asks for this kick (`lakeBackstopSelects`), and its hour's visit kicks it.
  if (await passLakeKickSkipped(env, scope, at?.due)) return true;
  // A lost kick shipped nothing: the scope stays behind, whatever its prune answers, so the next pass kicks it again.
  if (await kickPlatformDrain(env, { tenantId: scope.tenantId, scopeId: scope.id }, ['events']) === 'lost') env[PASS_LAKE_NET]?.kickLost.add(scope.id);
  return true;
}

/** #3540 (c): whether the scope's drain object holds that its last lake run found only refused rows; false where it cannot be asked. */
async function lakeRefusedOnlyOf(env: Env, t: TenantId, s: ScopeId): Promise<boolean> {
  const ns = env.PLATFORM_DRAIN_KICK;
  if (!ns) return false;
  try {
    return await (ns.get(ns.idFromName(kickCoalescerName(t, s))) as unknown as Pick<PlatformDrainKickDO, 'lakeRefusedOnly'>).lakeRefusedOnly();
  } catch {
    return false;
  }
}

/**
 * #3540 (c): whether `LAKE_PASS_NET=on` selects this app, so a scope's own wake is its lake's backstop. The
 * version's mark is not read: an unmarked scope's ask then adds a kick the pass's own coalesces with, at
 * most once a back-off step (1, 2, 4, 8, then every 15 minutes) while the scope has undrained events, which costs
 * about what the directory read to tell them apart would.
 */
function lakeBackstopSelects(env: Env, vertical: string): boolean {
  const net = lakePassNetOf(env.LAKE_PASS_NET, env.LAKE_PASS_NET_COMPARED_SINCE);
  return net.state === 'selected' && net.mode === 'on' && lakePassNetSelects(net, vertical);
}

/**
 * #3540 (c): whether this pass leaves out the drain-object kick for a scope, by the rule its prune is left
 * out by: under `on`, owned, its version marked, outside its own hour and not behind today.
 */
async function passLakeKickSkipped(env: Env, rec: Scope, due: boolean | undefined): Promise<boolean> {
  const net = env[PASS_LAKE_NET];
  if (!net || net.net.mode !== 'on' || !lakePassNetSelects(net.net, rec.vertical)) return false;
  // Its own hour is the one its prune is judged `due` in, by the phase's one instant: the prune visits it then,
  // and so does the kick, however late in the pass the clock now reads. A pass that hands no `due` reads its own.
  const ownHour = due ?? outboxPruneHour(rec.id) === new Date().getUTCHours();
  if (!(await passLakeOwned(env, net, rec)) || !(await passLakeHandOff(env, net, rec))) return false;
  const at = { scopeId: rec.id, hour: outboxPruneHour(rec.id) };
  // In its hour, kicked by the first pass of the hour only: a later one leaves it out once that pass took its hand-over.
  const skipped = ownHour
    ? lakeHourTaken(await passLakeBehind(env, net), at, Date.now())
    : lakeBehindVisits(await passLakeBehind(env, net), at, Date.now()) === null;
  // In its hour and not left out: behind from here until its prune call says it took the hand-over. A drain or a
  // kick that throws before that call leaves it in today's set, so the next pass of the hour calls it again.
  if (ownHour && !skipped) net.behindAdd.add(rec.id);
  net.marked.add(rec.id);
  if (skipped) net.tally.kickSkipped();
  return skipped;
}

/**
 * #3365: ask a scope's drain object for a drain. `unwired` where the namespace is not bound (the
 * caller drains inline, as before), `lost` where the object could not be reached. Not tried again here: an
 * overloaded object is not to be asked again at once, and a scope told that its work is still its own asks again
 * by itself. A caller with no such ask behind it kicks through {@link kickPlatformDrainUnasked}. K-69:
 * `wants` names what the drain is for, the scope's intents unless said otherwise.
 */
/** What a kick may ask the scope's drain object for. */
type PlatformDrainWant =
  | (typeof PLATFORM_DRAIN_PARTS)[number]
  | typeof BROKER_KICK
  | typeof BROKER_LAKE_KICK
  | typeof SCOPE_WAKE_KICK
  | typeof RETURNED_KICK
  | typeof LAKE_BACKLOG_KICK
  | typeof BROKER_SEED_KICK
  | `${typeof BROKER_PEER_RETURNED_KICK}${string}`;

export async function kickPlatformDrain(
  env: Pick<Env, 'PLATFORM_DRAIN_KICK'>,
  scope: { tenantId: TenantId; scopeId: ScopeId },
  // K-74: each marker lifts only the broker hold of the phase it names.
  wants: readonly PlatformDrainWant[] = ['intents'],
  /** The scope's record when the caller has just read it, which the run takes instead of reading it again (`carriedRecordFor`). */
  known?: Scope,
  /** K-73: the broker verdict the caller read for `known`, which the run takes with it (`carriedVerdictFor`). */
  verdict?: CarriedVerdict,
): Promise<KickOutcome | 'unwired' | 'lost'> {
  const ns = env.PLATFORM_DRAIN_KICK;
  if (!ns) return 'unwired';
  try {
    const stub = ns.get(ns.idFromName(kickCoalescerName(scope.tenantId, scope.scopeId))) as unknown as Pick<PlatformDrainKickDO, 'kick'>;
    return await stub.kick(scope.tenantId, scope.scopeId, wants, known, verdict);
  } catch (err) {
    console.warn(
      "platform drain kick lost; what waits runs at the scope's own next ask, or at the platform's next look at the scope where the scope does not ask",
      // The text on its own: a logged error keeps its marks and loses its message.
      { scopeId: scope.scopeId, wants, reason: err instanceof Error ? err.message : String(err), err },
    );
    return 'lost';
  }
}

/**
 * A kick for what the scope does not ask for by itself: a return from a hold, and a failed request staff made
 * pending again. One that is lost is tried once more after {@link DRAIN_KICK_LATER_TRY_MS}, behind the answer, so
 * nobody waits for it. Safe to repeat, since a kick only stores what it asks for.
 */
export async function kickPlatformDrainUnasked(
  env: Pick<Env, 'PLATFORM_DRAIN_KICK' | typeof KICK_LATER_TRY>,
  scope: { tenantId: TenantId; scopeId: ScopeId },
  wants?: readonly PlatformDrainWant[],
): Promise<void> {
  const first = kickPlatformDrain(env, scope, wants);
  // Held from the start, not from the loss: a return answers after `AFTER_SCOPE_RETURNS_MS` whatever its kick does, and
  // one lost after that would end with the request, its later try and its log line too. No suite shows this: the test
  // runtime does not cut a finished request off.
  waitUntil(
    first.then(async (answer) => {
      if (answer !== 'lost') return;
      await new Promise((resolve) => setTimeout(resolve, env[KICK_LATER_TRY] ?? DRAIN_KICK_LATER_TRY_MS));
      await kickPlatformDrain(env, scope, wants);
    }),
  );
  await first;
}

/**
 * #3365: a tenant connected or rotated a credential for (vertical, provider). Every routed delivery
 * that failed for want of it (`no live … connection`) is pending in the tenant's scopes of that
 * vertical, and nothing else would run them before the next sweep. Each scope's drain object is
 * kicked; one that is not an active, primary install of the vertical is left to the sweep.
 */
export async function kickConnectionDrains(env: Env, tenantId: TenantId, vertical: string): Promise<void> {
  if (!env.PLATFORM_DRAIN_KICK) return;
  const scopes = await hostFor(env).admin.listScopes(SWEEP_ACTOR, { tenantId, vertical, status: 'active' }).catch(() => []);
  await Promise.all(
    scopes
      .filter((s) => s.vertical === vertical && s.status === 'active' && isPrimaryScope(s))
      .map((s) => kickPlatformDrain(env, { tenantId, scopeId: s.id })),
  );
}

/**
 * D-83, #3530 step 6: a scope's own connection was just stored. When that scope is a named environment's
 * given connections of its own, reconcile it now, so its deployment holds its own connection's sealing
 * key before its next request is sealed. Installs and the tenant's connections are never reconciled by it
 * (`reconcileEnvironmentOwnScope` skips them). Once behind `ENVIRONMENT_OWN_CONNECTION_RECONCILE`, now the
 * only path (D-83, owner decision 2026-12-06). Never throws: the
 * credential is stored, and a failed reconcile leaves the scope where it was before this existed, to be
 * repaired by `substrat scope provision`.
 */
export async function reconcileOwnConnectionScope(
  env: Env,
  connection: { tenantId: TenantId; ownerScopeId: ScopeId | null },
): Promise<void> {
  if (connection.ownerScopeId === null) return;
  try {
    const outcome = await reconcileEnvironmentOwnScope(
      {
        admin: hostFor(env).admin as unknown as Parameters<typeof reconcileEnvironmentOwnScope>[0]['admin'],
        actor: SWEEP_ACTOR,
        deploymentFor: deploymentForScopeFor(env),
      },
      connection,
    );
    console.log(JSON.stringify({
      message: `environment-own-reconcile ${outcome.outcome}`,
      cp: 'environment-own-reconcile',
      tenantId: connection.tenantId,
      scopeId: connection.ownerScopeId,
      outcome: outcome.outcome,
      ...(outcome.outcome === 'skipped' ? { reason: outcome.reason } : {}),
    }));
  } catch (e) {
    console.error(JSON.stringify({
      message: 'environment-own-reconcile failed',
      cp: 'environment-own-reconcile',
      tenantId: connection.tenantId,
      scopeId: connection.ownerScopeId,
      outcome: 'failed',
      reason: e instanceof Error ? e.message : String(e),
    }));
  }
}

/**
 * #2450 step 2: one object per background preview copy, stepped by alarm. Each step renews the
 * move's lease in the directory and moves pages between the two scripts the route resolved, by
 * their names; the object itself decides only when the next step runs. A control plane with no
 * dispatch namespace has nothing to copy through, so a job there fails rather than waits.
 */
export const ScopeCopyJobDO = defineCopyJobDO<Env, CopyJobRecord | StoreMoveJobRecord>({
  advance: async (env, job, step) => {
    // D-69 (#2854): a backup's, a restore's or a snapshot's store move past one request, in the same
    // class. A snapshot's renews its fork's copy lease in the directory, as a preview copy's does.
    if (isStoreMoveJob(job)) {
      const backups = env.SCOPE_BACKUPS ? createR2BackupStore(env.SCOPE_BACKUPS) : undefined;
      return advanceStoreMoveJob(
        { stores: platformStoresFor(env), admin: hostFor(env).admin, ...(backups ? { backups } : {}) },
        job,
        { stopped: step.stopped },
      );
    }
    const clientForRef = resolveVerticalRefFor(env);
    if (!clientForRef) {
      return {
        ...job, status: 'failed', nextDelayMs: 0, updatedAt: Date.now(),
        error: { status: 501, message: 'this control plane has no dispatch namespace to copy a preview through' },
      };
    }
    // A cancel or forget waiting on this step stops it at its next page (#2450).
    return advanceCopyJob({ clientForRef, admin: hostFor(env).admin }, job, { stopped: step.stopped });
  },
  onError: (err) => console.warn('scope copy job: a step threw; it is retried', err),
  threwRetryMs: (job) => (isStoreMoveJob(job) ? 30_000 : copyJobThrewRetryMs(job)),
});

/** One producer's outgoing edges, now: the kick's pass. The sweep's reach, gates and recorder. */
async function runCrossVerticalPass(env: Env, producer: { tenantId: TenantId; scopeId: ScopeId }): Promise<void> {
  const host = hostFor(env);
  const crossVertical = crossVerticalFor(env, host);
  if (!crossVertical) return;
  // Awaited before the pass resolves (review finding 8): a row written after the object's
  // turn ends has nothing keeping it alive.
  const recorded: Promise<unknown>[] = [];
  const out = await runCrossVerticalFrom(
    host,
    {
      actor: SWEEP_ACTOR,
      crossVertical,
      recordSweepRun: (e) => {
        const write = host.admin.recordSweepRun(e).catch(() => undefined);
        recorded.push(write);
        return write;
      },
    },
    producer,
  );
  await Promise.allSettled(recorded);
  // outward-words-allow: a staff log line, searched by its words; a rename breaks a saved search
  if (out.errors.length > 0) console.log('cross-vertical kick', { scopeId: producer.scopeId, errors: out.errors });
}

/**
 * May a kick for this directory record reach a coalescer at all (#1737 review): an active,
 * primary install bound to a vertical. The pass would refuse anything else anyway (it re-resolves
 * the producer). Checking here means a scope that could never be a producer creates no Durable
 * Object and runs no pass, however many requests name one.
 */
export function isKickableProducer(rec: Scope | undefined): rec is Scope {
  return rec !== undefined && rec.status === 'active' && rec.vertical !== null && isPrimaryScope(rec);
}

/**
 * Ask the producer's coalescer for a pass (#1705 PR 2). Never throws: an unbound namespace, or an
 * object that is unavailable or throws, loses this kick. The flagged event then waits for the
 * scheduled sweep, which is what a kick is an optimisation over.
 */
export async function kickCrossVertical(
  env: Pick<Env, 'CROSS_VERTICAL_KICK'>,
  producer: { tenantId: TenantId; scopeId: ScopeId },
): Promise<KickOutcome | 'unwired' | 'lost'> {
  const ns = env.CROSS_VERTICAL_KICK;
  if (!ns) return 'unwired';
  try {
    const stub = ns.get(ns.idFromName(kickCoalescerName(producer.tenantId, producer.scopeId))) as unknown as KickCoalescerDo;
    return await stub.kick(producer.tenantId, producer.scopeId);
  } catch (err) {
    // outward-words-allow: a staff log line, searched by its words; a rename breaks a saved search
    console.warn('cross-vertical kick lost; the sweep is the backstop', { scopeId: producer.scopeId, err });
    return 'lost';
  }
}
export { ControlPlaneDO };
// K-68 (directory split), step 3a: bound in wrangler.jsonc, addressed by nothing yet.
export { DirectoryRegistryDO, TenantDirectoryDO } from '@substrat-run/adapter-cloudflare';
// K-68 step 3f, part B: one install index per app, fed by the tenant objects where DIRECTORY_INSTALL_INDEX is on.
export { AppInstallIndexDO } from '@substrat-run/adapter-cloudflare';
export { ObservabilityCacheDO };
export { PersonaIssuerDO };
export { MailQuotaDO };
export { ReviewJobDO };
export { RelayGateway } from './relay-gateway.js';

interface Env extends StaffAuthEnv, ConnectorEnv, RelayCallerEnv {
  [PASS_ACCESS_SUMMARY]?: AccessSummarySlot;
  [PASS_LAKE_NET]?: PassLakeNet;
  [PASS_SETTLED_MAIL]?: SettledMailTally;
  [KICK_CARRIED]?: CarriedScope;
  [KICK_LATER_TRY]?: number;
  SOURCE_BUILDER?: Fetcher;
  STUDIO_ACCESS?: {
    allowed(team: string, subject: string): Promise<boolean>;
    mayApprove(team: string, person: PublishPerson): Promise<{ allowed: boolean; principal?: string }>;
  };
  /** The teams where an owner or admin publishes what needs one: exact team ids, comma-separated. Set in no environment. */
  PUBLISH_APPROVAL_TEAMS?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_SLUG?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  SCOPE: DurableObjectNamespace;
  CONTROL_PLANE: DurableObjectNamespace;
  /**
   * #2351: the Worker Loader a push evaluates a bundle's migrations in (`worker_loaders`). Not in
   * wrangler.jsonc yet, until the platform account has Worker Loader. Absent ⇒ no bundle is read,
   * and every version reads as never read.
   */
  MIGRATION_LOADER?: WorkerLoader;
  /**
   * #3466 (Track B): the apps whose pushes may carry a supervised scope's facet: `on` for every app, or
   * exact registry app IDs, comma-separated (`facetApps`). Such a push is uploaded with the Worker Loader
   * its supervisor loads it through, and the plane lists `scope-facet` to that app's `substrat push`. Any
   * other app's is refused, unless the app already runs one. Unset, `off` or unreadable: none.
   */
  SCOPE_FACETS?: string;
  /**
   * scope-facets.md §8: the same, in the same forms, for a supervised broker's facet, beside
   * `SCOPE_FACETS` and never opened by it: a script that has run one takes no version without it again.
   */
  BROKER_FACETS?: string;
  /**
   * D-70, part 1 (#4596): `on` uploads a vertical's NEW store script with the supervised entry, which
   * runs the driver in a loaded isolate of its own (no network, an empty env) as a facet of the store
   * object. A script that exists keeps the entry it has, and a supervised script stays supervised.
   * Unset, or anything else, is today's entry for every new script. Set in no environment: a driver's
   * alarm, the canary and rollouts under the supervisor are not built yet, nor run on a real namespace.
   */
  STORE_LOADED_ISOLATES?: string;
  /**
   * 25d A (scope-facets.md §9): `on` serves an app's routes facet: a push whose bundle carries one, and
   * whose scopes are supervised, is uploaded with the platform's routes module in front of its entry, and
   * the plane lists `routes-facet`. Unset, or anything else, refuses such a push. Its own switch, set in
   * no environment.
   */
  ROUTES_FACETS?: string;
  /**
   * RFC §6.4 (scope-facets.md §9): `on` uploads a release whose main module is the platform's own host
   * (`substrat.entry.platformHost`): its bundle holds the host, the app's data and its facets, and no
   * script of the app's own. The plane lists `platform-host`. Unset, or anything else, refuses such a
   * push. Its own switch, set in no environment.
   */
  PLATFORM_HOST?: string;
  /**
   * K-74, H (#3473): `on` refuses a push whose version would still need the drain (`brokerHandOffRequired`):
   * no platform broker, or scopes that do not hand a sweeper's report to it. A suspended or archived install
   * on such a version's own script is moved off it as it is brought back, or stays held. Unset, or anything
   * else, accepts it, and it keeps the drain. Set in no environment.
   */
  BROKER_HANDOFF_REQUIRED?: string;
  /**
   * D-83 (#3530): `on` lets a person pair a named environment with an environment of another name of a
   * target app (`environmentPeerPairs`). Unset, or anything else, refuses making one, so every environment
   * stays paired by name. Set in no environment.
   */
  ENVIRONMENT_PAIRED_PEER_CALLS?: string;
  /**
   * D-93 Q4: `on` lets a person have a named environment's connector calls answered from its recordings
   * (`recorded-connections`, the API's `environmentRecordedConnections`). Unset, or anything else,
   * refuses the choice. Set in no environment.
   */
  ENVIRONMENT_RECORDED_CONNECTIONS?: string;
  /** The staff roster's D1 store (#42). Absent in the workerd test (dev-actor path only). */
  AUTH_DB?: D1Database;
  /**
   * K-68 (owner decision 2026-12-10): `on` makes each tenant's directory object project its summary into
   * the registry (`DIRECTORY_REGISTRY`), the staff team list, from its alarm, at most every four minutes
   * and only after a write (`directory-object-summary.ts` in adapter-cloudflare). Anything else projects
   * nothing. Set in no environment.
   */
  DIRECTORY_TENANT_SUMMARY?: string;
  /**
   * K-68 step 3f, part B (owner decision 2026-12-21): `on` makes each tenant's directory object project its
   * installs into each app's install index (`APP_INSTALL_INDEX`), from its alarm, at most every four
   * minutes and only after a write (`app-install-index.ts` in adapter-cloudflare). Anything else: off.
   */
  DIRECTORY_INSTALL_INDEX?: string;
  /**
   * K-68 step 3f, part B: `on` makes the directory answer one app's fleet reads (its installs across
   * tenants, the scope types they hold, and K-69's count of a promote's reconcile) from the app's install
   * index instead of its own copy. Turned on only after the comparison
   * (`GET /api/directory-split/install-index/:vertical/compare`) finds the index level. Anything else: off.
   */
  DIRECTORY_INSTALL_INDEX_READS?: string;
  /** K-68 step 3f, part B: one install index per app. */
  APP_INSTALL_INDEX?: DurableObjectNamespace;
  /** The console SPA. Absent in the workerd test. */
  ASSETS?: Fetcher;
  /**
   * The platform's scope-backup bucket (#493) — where a reap's recoverable copy lands
   * before any byte is wiped. Bound in wrangler.jsonc. Absent (the workerd test, a
   * self-host) ⇒ a reap that explicitly asks for a backup is refused 501 rather than
   * proceeding without one; a reap that does not ask still works.
   */
  SCOPE_BACKUPS?: R2Bucket;
  /**
   * A store driver's release bytes (#2300), content-addressed by driver and sha256. Bound in
   * wrangler.jsonc. Absent ⇒ the release routes answer 501 and a push finds no release to upload.
   */
  STORE_RELEASES?: R2Bucket;
  /**
   * #2614 (target §8 row 40): `on` keeps an outside connector's release bytes in `STORE_RELEASES`, under
   * their own keys (`outside-connectors/<provider>/<digest>`), so a person may upload and approve one.
   * Unset, or the bucket absent, the outside-connector routes answer 501 as before. Nothing runs a
   * release either way: no connection selects one.
   */
  OUTSIDE_CONNECTOR_RELEASES?: string;
  /**
   * #2614 (RFC Q1): the dispatch namespace an approved release is put up in, as its own script per
   * digest, and nothing else is. Unset (production), an approval deploys nothing and the
   * deploy route answers 501. Its outbound worker is the relay (`vertical-egress`'s
   * `outside-connector-egress` entry), named on the `OUTSIDE_CONNECTORS` binding with the
   * `OUTSIDE_CONNECTOR` parameter.
   */
  OUTSIDE_CONNECTOR_NAMESPACE?: string;
  /** #2614: the binding to that namespace, through which the control plane alone calls a release. Bound in TEST only. */
  OUTSIDE_CONNECTORS?: OutsideConnectorNamespace;
  /** Staff branch review intake; absent means the feature answers 501. */
  REVIEW_SOURCES?: R2Bucket;
  /**
   * The platform's DIRECTORY-backup bucket (#40) — where the daily copy of the control
   * plane's own database lands. Bound in wrangler.jsonc. Absent (the workerd test, a
   * self-host) ⇒ the cron's backup phase is skipped and the directory backup routes
   * answer 501, which is the loud version of "this deployment keeps no platform copy".
   */
  DIRECTORY_BACKUPS?: R2Bucket;
  /**
   * D-78 (owner decision 2026-12-08): the buckets an `eu` or a `us` tenant's directory object exports
   * to in the account, each created in its jurisdiction. Read by the directory objects
   * (`DIRECTORY_EXPORT_BUCKET_BINDING` in adapter-cloudflare). Bound in no environment: unbound, a tenant
   * in that jurisdiction is not exported. Its copy outside the account is
   * `DIRECTORY_OBJECT_EXPORT_OUTSIDE_EU_*` / `_US_*`, never `global`'s
   * (docs/architecture/directory-object-export.md).
   */
  DIRECTORY_BACKUPS_EU?: R2Bucket;
  DIRECTORY_BACKUPS_US?: R2Bucket;
  /**
   * #3325: how the daily directory copy carries the tables it can read by reference instead of
   * copying them into a snapshot inside the directory first. `off` (unset: the copy is taken as
   * before), `verify` (taken as before, and the log line says what a by-reference copy would have
   * held), `on` (read by reference: most of the copy's rows written go). Any other value is `off`.
   */
  DIRECTORY_BACKUP_BY_REFERENCE?: string;
  /**
   * The Tier-2 event stream (#1334, kernel-design §5.3) — where the sweep's drain ships
   * each scope's outbox on its way to Iceberg. Bound in wrangler.jsonc, PROD ONLY: a
   * named env inherits no bindings, so the test plane has none and its drain phase stays
   * unset, which is what keeps a test deploy from writing into the lake that answers
   * audit. Absent (the workerd test, a self-host, the test plane) ⇒ the kernel skips the
   * phase and the outbox simply keeps growing — the same opt-in posture as the backups
   * above, and the reason a deployment that ships nowhere is a supported one.
   */
  SUBSTRAT_OUTBOX_STREAM?: { send(records: readonly Record<string, unknown>[]): Promise<unknown> };
  /**
   * #3464: `fresh-only` or `adopt-oldest` makes every seal first open a canary the directory keeps, so
   * a SecretBox holding another key than the directory's refuses to write (as no key does) instead of
   * writing what the right key cannot open (`box-canary.ts`). The value names how a directory with no
   * canary is seeded. Unset or `off`: no canary, as before.
   */
  BOX_CANARY?: string;
  /**
   * K-70 (tenants × time data leaves the objects): the stream that feeds the lake's directory
   * table (`scripts/lake/directory-stream-schema.generated.json`). Bound only by the production
   * deploy's bindings (`wrangler.deploy.json`), never on the test plane. Absent ⇒ the directory-lake
   * phase and a real backfill are off, and capture is never switched on.
   */
  DIRECTORY_LAKE_STREAM?: { send(records: readonly Record<string, unknown>[]): Promise<unknown> };
  /**
   * K-70: an OVERRIDE of which directory data sets capture into the outbox, only with
   * `DIRECTORY_LAKE_STREAM`. Normally unset: then the code's `DIRECTORY_LAKE_CAPTURE_DEFAULT` decides.
   * `off` captures nothing (an emergency stop, and the reset after a directory lake is recreated);
   * `all`, or a comma list of `DIRECTORY_LAKE_DATASET_NAMES`, which replaces the default; or a list
   * of `+name` additions to the default (`+ops_failures,+sweep_runs`), the safe way to capture more.
   * A value it refuses is logged and read as `off`.
   */
  DIRECTORY_LAKE_CAPTURE?: string;
  /**
   * K-70: where history before the directory's window is read: `off` (the default) the directory
   * only, `compare` the directory with the lake checked beside it, `on` the lake. One word speaks
   * for every data set, so `on` alone is for a lake all of them are backfilled into; until then name each
   * one with its mode (`ops_failures:on,model_usage:compare`), the rest `off`. Needs the lake's query
   * engine (`lakeQueryFor`). A value it does not know is logged and read as `off`.
   */
  DIRECTORY_LAKE_READS?: string;
  /**
   * K-70: which data sets the pass prunes to the window once the lake holds them, spelled as
   * `DIRECTORY_LAKE_CAPTURE` is. Off by default. A data set is pruned only if its history readers
   * read the lake and `DIRECTORY_LAKE_READS` is `on` for it, or it is the access log, windowed on its lake
   * copy by the owner's decision of 2026-12-08 (`prunableDirectoryDatasets`); the others are logged
   * and left alone. Read the census (`GET /directory-lake/census`) before naming one. `all` leaves
   * the access log out: it is pruned only when named.
   */
  DIRECTORY_LAKE_PRUNE?: string;
  /**
   * K-70: `on` ships each admin row with its whole copy sealed under its owner's archive key, beside
   * the projection (`sealAdminArchive` in the kernel), so the lake holds a whole archive an erasure
   * reaches. Off by default, and any value but `on` is off: the projection alone ships, as before. On,
   * a batch the host cannot seal (no key in its box) ships nothing and stays queued. The pass also
   * records where the archive began, and the admin log's prune is refused until the archive's own
   * backfill has walked the rows before it (`scripts/directory-lake-backfill.mjs --archive`, runbook in
   * docs/architecture/directory-lake-archive.md). Turned off, that record is dropped.
   */
  DIRECTORY_LAKE_ADMIN_ARCHIVE?: string;
  /**
   * K-70: the admin log's window, in whole days (35 to 3650). Unset, empty or `off` (the default in every
   * environment) is no window: nothing of the admin log is pruned, whatever `DIRECTORY_LAKE_PRUNE` says.
   * The owner chose 13 months (2026-12-21), set by a person as `397`: the longest 13 calendar months can be,
   * so no row younger than 13 months is ever taken. Set, the admin log is pruned to it only when `DIRECTORY_LAKE_PRUNE`
   * names `admin_log`, the archive is `on`, `DIRECTORY_LAKE_READS` is `on` for it, and the archive's own
   * backfill has ended (`prunableDirectoryDatasets`, then the kernel's verdict). And not while a decision
   * reads the admin log as its own record (`ADMIN_LOG_RECORD_READERS`, empty today). Even then the pass
   * deletes only rows whose sealed copy it has just read back from the lake and opened to the directory's
   * own row (`adminArchiveLake`), so without the lake's query engine nothing goes. Runbook:
   * docs/architecture/directory-lake-archive.md.
   */
  DIRECTORY_LAKE_ADMIN_WINDOW_DAYS?: string;
  /**
   * K-70: what the lake's retention is DECLARED to be, which every prune requires: `none` (nothing in the lake
   * expires, the stated policy) or a whole number of days, at least the prune's window plus 30. Unset or anything
   * else and nothing is pruned, with the reason logged; a value that is not exactly `none` is never read as it.
   * A declaration, not a fact: the code cannot read the bucket's lifecycle rules, so a person confirms them before
   * any prune is switched on. Set in no environment.
   */
  DIRECTORY_LAKE_RETENTION_DAYS?: string;
  /**
   * K-68 step 3b: the directory's dual-write to `DIRECTORY_REGISTRY` and `TENANT_DIRECTORY`
   * (`@substrat-run/adapter-cloudflare`'s `directory-mirror.ts`). Read by `ControlPlaneDO` itself.
   * Unset or `off` (the default) mirrors nothing; `all`, or a comma list of directory tables. Read when the
   * object is built, so a change takes effect minutes later: `POST /api/directory-split/mirror` stops it at once.
   */
  DIRECTORY_MIRROR?: string;
  /**
   * K-68 step 3c: the backfill of the rows the directory held before `DIRECTORY_MIRROR` was switched on
   * (`directory-mirror-backfill.ts`), paced by the directory's own alarm. Read by `ControlPlaneDO`
   * itself, and only beside the mirror. Unset or `off` (the default) fills nothing; `all`, or a comma
   * list of mirrored tables.
   */
  DIRECTORY_BACKFILL?: string;
  /**
   * K-68 step 3c: the backfill's refill removes from a tenant's directory object the copies the directory no
   * longer holds (a row deleted while the dual-write was stopped). Read by `ControlPlaneDO` itself. Exactly
   * `on` removes; anything else, unset included, removes nothing. It deletes copies: off until the owner says.
   */
  DIRECTORY_REFILL_REMOVE?: string;
  /**
   * K-68 step 3d: the comparison of the directory with the split's objects, per owner, run after run
   * (`directory-mirror-verify.ts`). Read by `ControlPlaneDO` itself, and only beside the mirror. Unset
   * or `off` (the default) compares nothing; `on` compares every mirrored table. It writes a report only.
   */
  DIRECTORY_VERIFY?: string;
  /**
   * K-68 step 3e: a tenant's directory reads cut over to its own object, and its writes made there first
   * with the directory written after as the fallback (`directory-cutover.ts`). Read by `ControlPlaneDO`
   * itself. Unset or `off` (the default) lets no tenant be flipped, and drains any still on back to the
   * directory; `on` lets staff flip one tenant at a time, only once its comparison (3d) verified and
   * with the mirror on. The flip is `POST /api/directory-split/cutover/:tenantId`.
   */
  DIRECTORY_CUTOVER?: string;
  /**
   * K-68 step 3e: who decides a tenant's flip. Unset or `directory` (the default): the directory, as
   * above, the registry only recording it. `registry`: the flip is asked of the registry first, as the
   * tenant's want, and the directory adopts it through the same gate, at the call and from its alarm,
   * reporting a refusal back to the registry. Read by `ControlPlaneDO` itself; dispatch is unchanged.
   */
  DIRECTORY_CUTOVER_AUTHORITY?: string;
  /**
   * K-68: who answers whose connection a provider's callback or a delivered mail is for. Unset or `off`
   * (the default): the directory's copy. `compare`: the same, with a log line where the registry's claim
   * says otherwise. `registry`: the registry's claim, and the copy where it has none or cannot be asked.
   * Read by `ControlPlaneDO` itself; the claims are made by the mirror, so it needs `DIRECTORY_MIRROR`.
   */
  DIRECTORY_CONNECTION_LOOKUP?: string;
  /**
   * K-68 step 3f: who answers the router's miss read (`readRoute`) for a tenant cut over with every table
   * the read joins (its hostnames, scopes, own row and environments). Unset or `off` (the default): the
   * directory's copy. `compare`: the same, with a warn line (field names only) where the tenant's object
   * answers otherwise, compared after the answer. `object`: the tenant's object within 500 ms, else the copy as it stands. A tenant not
   * cut over is answered by the copy in every mode. Read by `ControlPlaneDO` itself. Off in every environment.
   */
  DIRECTORY_ROUTE_READS?: string;
  /**
   * K-68 step 3f, part B2: who decides a tenant's creation and removal. Unset or `copy` (the default): the
   * directory, on its own copy, the dual-write copying the claims afterwards. `registry`: the registry
   * leases the id and slug before the row is written and confirms them after, and tombstones the id and
   * frees the slug before a reap empties the rows; with no registry bound, a create or reap is refused.
   * Read by `ControlPlaneDO` itself. Off in every environment until the owner says go.
   */
  DIRECTORY_TENANT_CLAIMS?: string;
  /**
   * K-68 step 3f, part B3: where the staff fleet lists that name no app read. Unset or `copy` (the
   * default): the directory's copy. `registry`: the team list (`GET /tenants`) reads the summary each
   * tenant object projects into the registry, with `asOf`; it needs `DIRECTORY_TENANT_SUMMARY` on and its
   * backfill run, or tenants at rest are missing. Off in every environment until the owner says go.
   * The fleet's connection list has its own switch, `DIRECTORY_CONNECTION_LIST`.
   */
  DIRECTORY_FLEET_LISTS?: string;
  /**
   * K-68 step 3f, part B3: where the fleet's connection list (`GET /connections/health` naming no tenant)
   * reads. Unset, `off` or `copy` (the default): the directory's copy. `compare`: the copy answers, and
   * after the answer the lake's list (fed by `DIRECTORY_CONNECTIONS_LAKE`) is read and compared, at most one
   * comparison at a time and one a minute per isolate, each given 20 s, as counts on a log line. `lake`: the
   * lake answers, dated, the copy where it cannot be read. Needs the lake bound (`LAKE_BUCKET`); without it
   * `compare` says so once a minute and `lake` reads the copy. Anything else refuses to start. Off in every environment.
   */
  DIRECTORY_CONNECTION_LIST?: string;
  /**
   * D-89 (Q5): `on` refuses a push that still writes a spelling the one dependency replaces (`substrat.calls`,
   * `substrat.people`, an import naming its sender), naming what replaces it. Unset or anything else (the
   * default): such a push is warned and still publishes. Never turned on before 15 March 2027 and until
   * `GET /old-spellings` lists no running version. Only a push is refused; no stored version stops.
   */
  REFUSE_OLD_SPELLINGS?: string;
  /**
   * K-68 step 3f, part B3: `on` makes each tenant directory object send the connections it changed, an
   * allow-listed projection with no label, error text or external account reference, into
   * `DIRECTORY_LAKE_STREAM` as data set `connections`, from its alarm at most once every four minutes.
   * Read by `TenantDirectoryDO` itself; without the stream bound it sends nothing. Off in every environment.
   */
  DIRECTORY_CONNECTIONS_LAKE?: string;
  /**
   * One exact registered issuer app. Its scheduled fallback uses the same serialized drain. With
   * `AUTH_SERVER_MAIL_BROKER_SERVICE`, its production scope is live and its mail is its broker's.
   */
  AUTH_SERVER_MAIL_BROKER_APP?: string;
  /** This environment's control-plane Worker service name. Unset keeps issuer mail on drain. */
  AUTH_SERVER_MAIL_BROKER_SERVICE?: string;
  /**
   * #3491: this environment's router Worker service name. Set, every pushed script that carries the
   * platform's delivery broker is given the broker relay's binding to the router's
   * `SupervisorRelayCalls`, its app in the binding's props (`supervisorRelay` on the uploader).
   * Unset, the default, binds nothing; no wrangler config sets it. The router holds every call.
   */
  SUPERVISOR_RELAY_SERVICE?: string;
  /**
   * K-58 step 6 (#3374): this Worker's own service name, stated in each environment's wrangler.jsonc
   * (a name, not a switch). Every upload and in-place serve gives its script `SUBSTRAT_SCOPE_PROMPTS`, a
   * binding to `ScopePrompts` with the app in its props, and a script whose kernel reads it asks for its
   * drains over it instead of with the shared credential, which still answers a script that does not.
   * Missing or malformed binds nothing and warns once (`scopePromptsUploadOptions`).
   */
  SCOPE_PROMPTS_WORKER?: string;
  /**
   * The secret `SCOPE_PROMPTS_WORKER` replaces, read only where that var is absent. A new name because a
   * var and a secret sharing a name refuse the deploy.
   */
  SCOPE_PROMPTS_SERVICE?: string;
  /**
   * D-86 (owner decision 2026-12-09, option b): this environment's egress worker service name. Set,
   * every pushed script that carries the pass box is given a binding to the egress worker's
   * `PassPublicReads`, its app in the binding's props (`passPublicReads` on the uploader), and the box
   * counts its container's public reads against the `(tenant, app)`'s daily budget. Unset, the
   * default, binds nothing and a box reads unbudgeted; no wrangler config sets it. Deploy the egress
   * worker first: the entrypoint must exist before a script binds to it.
   */
  PASS_PUBLIC_READS_SERVICE?: string;
  /**
   * D-91 (#3476): the platform's egress gate service name. Set, every upload carries its version's
   * declared outbound hosts (`SUBSTRAT_OUTBOUND_HOSTS`) and is given `SUBSTRAT_EGRESS_GATE`, a binding
   * to the gate's `EgressGate` naming the app, the version and those hosts (`egressGate` on the
   * uploader). Nothing calls it until a supervisor points a facet at it (`SUBSTRAT_FACET_EGRESS=gate`,
   * set nowhere). Unset, the default, binds nothing and no wrangler config sets it. Deploy the gate
   * worker first: the entrypoint must exist before a script binds to it.
   */
  EGRESS_GATE_SERVICE?: string;
  /**
   * A6 (#3472): the lake is one more subscriber of the broker for listed tenants or exact
   * `<tenant id>:<registry app slug>` pairs whose scope is live (`delivery-broker-switch.ts`); lake
   * without live is off. Production installs only, and only where the scope's drain object can ship the lake.
   * Unset or `off` (the default): none, and the drain ships every event as before.
   */
  DELIVERY_BROKER_LAKE?: string;
  /**
   * K-69 (#3540): `compare:` followed by `all` or exact registry app IDs. For a scope of a selected app
   * whose lake the broker owns (by the switch above and its version's census verdict), the pass's prune
   * also asks the scope to judge its own alarm prune beside it, and one `lake-pass-net` line a pass
   * counts what a pass leaving such scopes to their alarms would have skipped. Visits and deletes are
   * unchanged: the scope's alarm judges and deletes nothing. `on:` (#3540 c) hands such a scope whose
   * version carries the push mark its prune in its own hour and makes no call outside it; the scope's alarm
   * then deletes, up to the retention the pass hands over, and the next visit answers what it deleted, which
   * the host records as its own admin row. Honoured only beside `LAKE_PASS_NET_COMPARED_SINCE`; without it `on:` reads as `compare:`,
   * with a line saying so. Unset (the default): none.
   */
  LAKE_PASS_NET?: string;
  /**
   * #3540 (c): the day (`YYYY-MM-DD`) the `LAKE_PASS_NET` compare figures were first read in this
   * environment, written by the owner when they decide `on`; `on:` is honoured once a whole
   * UTC day has passed after it, with one promote of a selected app in that day, and not before. Unset (the default): `on:` reads as `compare:`.
   */
  LAKE_PASS_NET_COMPARED_SINCE?: string;
  /**
   * `on`: the pass clears mail settled before every settle cleared it, in each scope's prune hour, and the
   * sender's text in old failure records about a mail. Unset or anything else: it counts them, one
   * `settled-mail` line a pass. Clearing cannot be undone. Mail settled since is cleared whatever this says.
   */
  CLEAR_STORED_MAIL?: string;
  /**
   * A6 (#3472): the tenants or exact `<tenant id>:<registry app slug>` pairs whose named environments'
   * lakes are their brokers' too, where the app is also live and in `DELIVERY_BROKER_LAKE`. A second
   * opt-in, so no earlier value reaches an environment. Unset or `off` (the default): a named
   * environment's events stay the drain's.
   */
  DELIVERY_BROKER_LAKE_ENVIRONMENTS?: string;
  /**
   * K-74 (owner decision 2026-12-09): exact registry app IDs whose own script writes their lake,
   * sealing through `LakeSealerCalls` (`lake-sealer.ts`). Never `all`: until RFC §6.4, first-party apps
   * only. Unset or `off` (the default): none, and the sealer refuses every ask.
   */
  DELIVERY_BROKER_LAKE_WRITER_APPS?: string;
  /**
   * K-74: the outbox stream's id, for the lake writer's binding on a listed app's script: the stream
   * the control plane's own `SUBSTRAT_OUTBOX_STREAM` binds, from the same deploy variable. Production only.
   */
  OUTBOX_LAKE_STREAM?: string;
  /** K-74: this environment's control-plane Worker service name, which serves `LakeSealerCalls`. */
  LAKE_SEALER_SERVICE?: string;
  /**
   * G (#3473): the tenants or exact `<tenant id>:<registry app slug>` pairs whose drain no longer runs
   * intents, where they are live: only the broker's own kick does, and the pass and every other kick
   * count what they would have run (`brokerOverdue`, the `delivery-drain-retired` line). Retired
   * without live is off. Unset or `off` (the default): none, and the drain keeps its backstop.
   */
  DELIVERY_DRAIN_RETIRED?: string;
  /**
   * K-74: the tenants or exact `<tenant id>:<registry app slug>` pairs whose scopes owe
   * their events to their app's relay as well (`wake.brokerRelay`), where the app is also live.
   * Told to no scope while `SUPERVISOR_RELAY_SERVICE` is unset, since no broker has a relay then.
   * Unset or `off` (the default): none, and events cross between apps only by #1705's sweep.
   * Production's scopes only, unless `ENVIRONMENT_BROKER_RELAY` is `on`.
   */
  DELIVERY_BROKER_RELAY?: string;
  /**
   * D-90 (§5): the tenants or exact `<tenant id>:<registry app slug>` pairs whose production scopes hand
   * their queued peer calls to the broker's own delivery (`wake.brokerPeer`), where the app is also live:
   * the broker asks this control plane to deliver each call (`/internal/drain-scope` with `peerIntent`),
   * which runs the drain's own step for it and records `deliveryPath: 'broker'` on its receipt. Unset or
   * `off` (the default): none, and the drain delivers every queued peer call, as before. Removing an entry
   * hands a call still owed the broker back to the drain at its next attempt.
   */
  DELIVERY_BROKER_PEER?: string;
  /**
   * D-83, #3530 step 5: `on` lets a named environment's scope owe its events to the relay as well,
   * where `DELIVERY_BROKER_RELAY` names its app. The router's switch of the same name carries them to
   * the environment's pair, so it is turned on first. Unset or anything else (the default): an
   * environment's event reaches no other app.
   */
  ENVIRONMENT_BROKER_RELAY?: string;
  /**
   * D-83, #3530 step 6, #3476: `on` lets the drain leave a `connect-credential` request of a named
   * environment given connections of its own to the platform's credential form, rather than settle it
   * inert (`drainOwnConnectionKind`). The form stores through the upsert relay's core, which holds such
   * an environment to its own connection (`owner: 'scope'`) and refuses it the tenant's, so the switch
   * opens nothing the relay route does not already. Unset or anything else (the default): such a
   * request is settled inert, as every preview's is. A consent round (`connect-provider`) and a mailed
   * link (`connect-link-send`) stay inert in an environment under either setting: both end at the
   * platform's one consent callback, which stores the tenant's connection.
   */
  ENVIRONMENT_OWN_CONNECT_CREDENTIAL?: string;
  /**
   * Reads the Tier-2 lake with R2 SQL (#1334), pushed by `scripts/secrets.mjs`. Minted by
   * `scripts/env-provision.mjs` with read groups only, scoped to the lake bucket; that they are
   * enough is what `pnpm lake:smoke` checks. The catalog's write token never reaches a worker.
   */
  R2_SQL_TOKEN?: string;
  /**
   * The lake's bucket — `bucket` in `scripts/lake/lakes.mjs`. Set in prod's vars, so the query
   * token above is what switches the engine on: without it, or where this is unset, the events
   * gateway 501s and directory history reads stay off (`secrets/README.md`).
   */
  LAKE_BUCKET?: string;
  /** Shared secret a connected vertical presents (x-service-token) to register. */
  SERVICE_TOKEN?: string;
  /**
   * Signs tenant-scoped push tokens (`spt1.…` — the CI credential the dashboard mints
   * into a customer repo during git-import setup). Set ONCE (`openssl rand -hex 32`)
   * and keep it out of routine rotation: rotating it revokes every issued push token,
   * breaking customer CI until they reconnect. Unset ⇒ minting 501s and presented
   * push tokens simply never authenticate.
   */
  PUSH_TOKEN_SECRET?: string;
  /**
   * Signs TENANT tokens (`stt1.…` — the dashboard's tenant-scoped service credential,
   * #977). A DEDICATED secret (`openssl rand -hex 32`), never the same value as
   * `PUSH_TOKEN_SECRET` and never `PLATFORM_SECRET`: one signing key for both classes
   * would make a compromised customer CI token and a compromised dashboard credential
   * the same incident, and `PLATFORM_SECRET` is injected into every pushed vertical.
   *
   * Rotating it invalidates every issued tenant token; the dashboard re-mints on its
   * next request, so it IS the revocation lever rather than an outage — unlike push
   * tokens, which a customer has to re-install into their repo.
   *
   * Unset ⇒ minting 501s and presented tenant tokens never authenticate, which the
   * dashboard reports as "not connected" rather than falling back to the fleet-wide
   * service token. So this must be set on the control plane BEFORE a dashboard that
   * expects it is deployed.
   */
  TENANT_TOKEN_SECRET?: string;
  /**
   * #3177: `'true'` ⇒ `/configure` refuses an issuer-only config key from a tenant credential
   * minted without `issuerConfig`. Unset (off) until a dashboard that asks for the claim is
   * deployed; turning it on first fails the deliveries of every dashboard isolate still
   * holding an older token.
   */
  CONFIGURE_REQUIRE_ISSUER_CLAIM?: string;
  /**
   * Keys the pseudonymizer behind a MASKED scope export (#1034). Not a decryption key —
   * it never reaches the dump and no mapping is stored — so what it buys is stability:
   * with it set, two pulls of the same scope read the same, which is what makes a masked
   * copy usable as a standing preview. Unset ⇒ a fresh random salt per export, which is
   * still deterministic within one response and strictly less correlatable across two.
   */
  MASK_SALT?: string;
  /**
   * The CLI version advisory (#971): the oldest `@substrat-run/cli` this deployment still
   * accepts pushes from, and the newest one published. Emitted as response headers the
   * CLI reads to nudge a builder who has fallen behind; the server refuses nothing on
   * their account. `vars`, not secrets — a deployment fact worth reading in a diff.
   * Either or both unset ⇒ that header is simply not sent, and the CLI stays quiet.
   */
  CLI_MIN_VERSION?: string;
  CLI_LATEST_VERSION?: string;
  /**
   * The support desk the console embeds (`https://ticket0.substrat.net`) and the
   * secret it verifies an identity claim against — the desk's own
   * `verification_secret`, minted at Settings → Identity verification and readable
   * exactly once. A `vars` entry and a secret respectively, because one is a
   * deployment fact worth reading in a diff and the other is not.
   *
   * Both optional, and both needed: either unset ⇒ `/api/support/identity` answers
   * `{ desk: null }` and the console simply carries no bubble. A deployment with no
   * support desk is a supported deployment, not a half-configured one.
   */
  SUPPORT_DESK_ORIGIN?: string;
  SUPPORT_WIDGET_SECRET?: string;
  /** Local dev / test only: trust the `x-platform-actor` header. NEVER on a real deploy. */
  ALLOW_DEV_ACTOR?: string;
  /**
   * Days a scope may sit `archived` before the sweep reaps its DO storage (§4.4).
   * Cloudflare never GCs a Durable Object, so an archived app's bytes persist forever
   * until this fires. UNSET disables auto-reap entirely — the reap is irreversible, so a
   * deployment opts in by naming a window; manual reap from the console is unaffected.
   * Parsed as an integer number of days.
   */
  SCOPE_RETENTION_DAYS?: string;
  /**
   * How many days a tenant may sit in `deleting` before the sweep reaps it (§4.8): every
   * scope reaped, PII/config directory rows cleared, the tenant row left as a tombstone.
   * The tenant-level counterpart of `SCOPE_RETENTION_DAYS`. UNSET disables auto-reap — the
   * reap is irreversible, so a deployment opts in by naming a grace window; the console's
   * "reap now" is unaffected. Parsed as an integer number of days.
   */
  TENANT_RETENTION_DAYS?: string;
  /**
   * The most scopes one sweep re-provisions (#1172, #1653) — the kernel's
   * `provisionReconcileBatch`, default 50 per pass. A promote of a LISTED vertical puts
   * every one of its installs behind at once, so this is what paces that rollout: the
   * last install is reached after about behind ÷ batch passes of 15 minutes. Raise it
   * to finish sooner; `0` pauses the phase (it still reports who is behind). A garbled
   * value falls back to the default rather than to either extreme.
   */
  PROVISION_RECONCILE_BATCH?: string;
  /**
   * K-69 (rfc/tenant-scale.md §7.5, step 5): the on-wake provision reconcile. A scope writes one
   * `provision-reconcile` intent the first time it wakes on a version, and the drain reconciles it
   * then, instead of waiting for the batched phase above. On unless `off`: the handler then settles
   * each intent without reconciling, and `PROVISION_RECONCILE_BATCH` is the one that reaches the
   * scope. The batched phase stays on beside it until the progress count has been watched through
   * several promotes.
   */
  PROVISION_RECONCILE_ON_WAKE?: string;
  /**
   * #3540: one app slug whose installs the batched phase above leaves to their own on-wake asks
   * (`reconcileWakeOnlyOf`). Unset by default. First receipts and follow-ups stay in the phase, and it
   * is ignored while `PROVISION_RECONCILE_ON_WAKE` is off. Unsetting it is the restore.
   */
  PROVISION_RECONCILE_WAKE_ONLY?: string;
  /**
   * K-69 (rfc/tenant-scale.md §7.5): `on` starts a warm-up after each promote served on prod: the
   * vertical's installs behind on what they run, less those the stale-scopes report calls idle, are
   * woken a batch at a time from `RECONCILE_WARMUP`, so a person's first request after the promote
   * does not pay for the reconcile. Unset, the default, or anything else: no warm-up. Needs
   * `PROVISION_RECONCILE_ON_WAKE` on, since the woken install's own ask is what reconciles it.
   */
  PROVISION_RECONCILE_WARMUP?: string;
  /**
   * #2314: the orphan-attachment sweep. Unset or `off` (the default) skips it. `dry-run` reports, in
   * the admin log, what each visited scope's pass would delete and deletes nothing. `delete`
   * deletes, but only on a scope whose dry-run row is in the admin log from the last 7 days; any
   * other scope gets a dry run instead. Any other value is `off`, with a warning in the tail.
   * Without script dispatch the phase never runs: no script but the one serving a scope may judge
   * its bytes. docs/architecture/orphan-attachment-sweep.md has the rollout.
   */
  ORPHAN_ATTACHMENT_SWEEP?: string;
  /**
   * #3324: connection ids whose connector sweep an operator has paused, separated by commas or
   * whitespace. Each is skipped on every pass, with a `skipped` row saying it is paused, until its id
   * is taken off the list. The lever for a connection whose sweep keeps failing its pass, short of
   * revoking it (which is terminal for its tenant). Set it as an encrypted value (`wrangler secret
   * put`), not in `vars`: that takes effect at once, survives the next deploy, and needs no PR.
   */
  CONNECTOR_SWEEP_PAUSED?: string;
  /**
   * K-69, step 4.2 (#3376): who sweeps the connections (`connection-sweep.ts`). `connection` hands
   * each connection's sweep to its own object (`CONNECTION_SWEEP`), and the pass only checks that
   * each is armed. Unset, the default, or `pass`: the pass sweeps them as before.
   */
  CONNECTOR_SWEEP_OWNER?: string;
  /**
   * Track D (#3476): `on` lets `CredentialResolverCalls` open a connection's credential for the
   * egress worker to inject. Unset, the default in every environment, it refuses every call, and no
   * environment binds the egress worker's `CREDENTIALS` to it yet.
   */
  CREDENTIAL_RESOLVER?: string;
  /**
   * #3376: how the pass finds the selected connections whose alarm needs it (`connection-sweep.ts`).
   * `compare` and `index` have each object note in the tenant due index when it is next due, arm a
   * connection at the write that stores it, and read the index's overdue connections first on every
   * pass; `compare` still walks every connection after that read, `index` walks only once an hour.
   * Unset, the default, or `walk`: the pass walks every connection as before, and nothing notes.
   */
  CONNECTOR_SWEEP_CHECK?: string;
  /**
   * #3316: the daily Cloudflare cost rollup. `on` reads each closed day of the account's billed
   * Workers and Durable Objects analytics into the directory, attributed through it; anything else
   * (the default) skips it. Opt-in per environment because the analytics are the ACCOUNT's: only
   * the control plane whose directory names the account's scripts can attribute them, so TEST,
   * which shares the account, leaves it off. Needs the Cloudflare API token with Account Analytics
   * Read and Workers Scripts Read.
   */
  CLOUDFLARE_COST_ROLLUP?: string;
  /**
   * #2314: the most scopes one orphan-attachment pass visits (kernel default 25). `0` pauses. Garbled is
   * the default. Each scope is visited at most once a day whatever this is.
   */
  ORPHAN_ATTACHMENT_SWEEP_BATCH?: string;
  /**
   * The archive-script retention (`pruneArchiveScripts`): `off` (the default, and any other value)
   * runs nothing; `report` logs how many archive scripts the guard would let go and deletes none;
   * `delete` deletes up to `ARCHIVE_SCRIPT_DELETES_PER_PASS` of them a pass and marks each version.
   * Either names the scripts it holds for a data class of the app's own, `ARCHIVE_SCRIPTS_READ_PER_APP` read an app.
   */
  ARCHIVE_SCRIPT_RETENTION?: string;
  /**
   * D-70, option 1: the store-script retention (`pruneStoreScripts`). `off` (the default, and any other
   * value) runs nothing; `report` reads and logs what holds each app store script, writing and deleting
   * nothing; `delete` holds a script's driver, records when it first found nothing holding it, and
   * deletes it once nothing has held it for `STORE_SCRIPT_QUIET_DAYS` (30), at most
   * `STORE_SCRIPT_RETENTION_PER_PASS` scripts judged a pass. Set in no environment.
   */
  STORE_SCRIPT_RETENTION?: string;
  /**
   * #2309: the subrequests the scheduled pass may spend rebuilding store scripts after the key
   * lists, the store entry or its verifier changed (`STORE_REBUILD_PASS_SUBREQUESTS` by default,
   * `STORE_REBUILD_SUBREQUESTS_PER_SCRIPT` a script). `0` pauses the phase. A garbled value is the
   * default, the same parse as `PROVISION_RECONCILE_BATCH`.
   */
  STORE_REBUILD_SUBREQUESTS?: string;
  /**
   * #2309: minutes after new key lists (or a new store entry) first appear during which a finished
   * store-script rebuild is not yet proof, because a control-plane deploy may still be rolling out
   * (`STORE_REBUILD_SETTLE_MS`, 60 by default). Set it to how long a deploy of this worker takes to
   * serve only the new version. A garbled value is the default.
   */
  STORE_REBUILD_SETTLE_MINUTES?: string;
  /**
   * #1705: consumer scopes one cross-vertical pass visits, at most. Unset is the kernel's
   * default (`CROSS_VERTICAL_CONSUMERS_PER_PASS`), and `0` pauses the phase: nothing is read or
   * delivered, watermarks hold, and the producers' outboxes keep the backlog. A garbled value
   * is the default, never either extreme, the same parse as `PROVISION_RECONCILE_BATCH`.
   */
  CROSS_VERTICAL_CONSUMERS_PER_PASS?: string;
  /**
   * #1705 PR 2: one Durable Object per producer scope, the global bound on the router's
   * cross-vertical kick (`defineKickCoalescerDO`). Absent, a kick asking for edges runs nothing
   * and the scheduled sweep delivers them: never a pass per flagged response.
   */
  CROSS_VERTICAL_KICK?: DurableObjectNamespace;
  /**
   * #3365: one Durable Object per scope, where a kicked platform-intent drain runs (from its alarm,
   * `PlatformDrainKickDO`). Absent, a kick drains inline, as it did before.
   */
  PLATFORM_DRAIN_KICK?: DurableObjectNamespace;
  /** K-69, step 4.2: one Durable Object per connection, whose alarm runs its sweep (`ConnectionSweepDO`). */
  CONNECTION_SWEEP?: DurableObjectNamespace;
  /** K-69: one Durable Object per vertical, where a promote's warm-up steps (`ReconcileWarmupDO`). */
  RECONCILE_WARMUP?: DurableObjectNamespace;
  TENANT_DUE_WORK?: DurableObjectNamespace;
  /** K-69's safety net (#3540): the one tenant due index (`TenantDueIndexDO`). Bound, it is noted into and read. */
  TENANT_DUE_INDEX?: DurableObjectNamespace;
  /**
   * K-69 (#3540), the intent drain's net: `compare:` then `all` or exact app IDs. Their scopes' drain
   * objects note in the tenant due index when the oldest intent their drain left pending was requested,
   * and the pass reads the index beside its walk and logs what an index-driven net would have found
   * (`intent-drain-net`). The walk is unchanged: who is visited does not depend on it. Unset (the default)
   * notes, reads and logs nothing. `on:` then the same apps: they note as under `compare`, and the pass's
   * intent phase asks only the scopes of theirs the index lists overdue past the hour, so the walk neither
   * reads nor calls the rest for their intents (`leftToNet` on the line). Exact app IDs only: `on:all` is
   * refused. A left scope due for the storage gauge is drained that pass (`canary`), once a day per scope. The
   * issuer's scopes are never left. A read that failed or stopped at its cap, or a canary the pass could not time,
   * walks every scope that pass and logs `fellBack`, and so does a day at its limit (`intent-net-day.ts`). Undo: `compare:`
   * or unset, and the next pass walks every scope again.
   */
  INTENT_DRAIN_NET?: string;
  /**
   * K-69's order, the index note before the arm (#3540), where the index is bound: one exact tenant ID
   * for the pilot, or `all` for every tenant. Unset is arm-first. Clearing it rolls back to arm-first
   * and keeps each object's stamp floor, as it does for the one tenant.
   */
  TENANT_DUE_INDEX_NOTE_FIRST_TENANT?: string;
  /**
   * K-69 (rfc/tenant-scale.md §7.5): 'tenant' runs the provision reconciles no scope asks for from the
   * tenant's alarm: an install with no receipt, one whose receipt left something open, and one the
   * warm-up woke that did not ask. The directory write that leaves an install so makes it due, and the
   * batched phase hands its window over instead of reconciling it, which brings the installs behind
   * from before the switch. Unset, the batched phase reconciles them, as before; unsetting it is the
   * restore (a row still held is dropped unrun, and the next pass takes the install back).
   */
  RECONCILE_OWNER?: string;
  /**
   * K-69 (#3540): 'tenant' moves a custom domain's issuance steps (the `verifying` poll, the create
   * retried), and the unbind of a hostname whose scope was archived, from the scheduled pass to the
   * tenant's alarm. Needs a CF-for-SaaS zone, as the pass does.
   */
  HOSTNAME_OWNER?: string;
  /**
   * K-69 (#3540): 'tenant' moves the platform-hostname heal (#423) from the scheduled pass's
   * hostname reconcile to the tenant's alarm, apart from `HOSTNAME_OWNER`. Needs the same
   * CF-for-SaaS zone the reconcile runs under, so the heal still releases a relic's Cloudflare object.
   */
  HOSTNAME_HEAL_OWNER?: string;
  /**
   * K-69 (#3540): 'tenant' moves the orphan-attachment sweep's visits (#2314) from the scheduled pass
   * to the tenant's alarm. The pass still draws its window of scopes and hands each over due now; the
   * alarm makes the visit, under the same rules (`ORPHAN_ATTACHMENT_SWEEP`'s mode, read when it runs,
   * a dry run before any delete, the admin-log row). Off by default. Needs the deployment's reach
   * (DISPATCH, PLATFORM_SECRET), as the visit does.
   */
  ORPHAN_ATTACHMENT_OWNER?: string;
  /**
   * K-69 (owner decision 2026-12-21): `on` makes each tenant's due-work object read its tenant's meter
   * on its first alarm of a UTC day (`_substrat_meter_days_woken`), beside the pass's snapshot, which
   * keeps running. Unset (off) in production until the owner says yes; on in TEST.
   */
  METER_ON_WAKE?: string;
  /**
   * K-69 (owner decision 2026-12-21, step 6): `on` makes the same first alarm of the day, once its meter
   * reading is committed, prune the tenant's storage samples past retention, only where the lake holds
   * them (`pruneTenantScopeStorageRows`). Needs `METER_ON_WAKE`. The pass's prune stays as the net.
   * Unset (off) in production until the owner says yes; on in TEST, where no lake stream is bound, so
   * every such prune is refused there (`not-capturing`) and deletes nothing.
   */
  STORAGE_PRUNE_ON_WAKE?: string;
  /**
   * #1877: where closed blocks of log counts are kept — one object per deployed script.
   * Absent, every aggregate read counts its span live (and a long window can time out).
   */
  OBS_CACHE?: DurableObjectNamespace<ObservabilityCacheDO>;
  /**
   * #3108: the persona issuer a seeded preview signs in through — one object holding its key,
   * the previews' clients and the codes in flight. Absent, a create asking for `seed` answers 501.
   */
  PERSONA_ISSUER?: DurableObjectNamespace<PersonaIssuerDO>;
  /**
   * #2450 step 2: where a preview's copy runs when it outlasts the request that started it, one
   * object per job. Absent, every copy runs inside its request, as before.
   */
  COPY_JOBS?: DurableObjectNamespace;
  /**
   * #2365 phase 1: the reader half, one object per review id, stepped by alarm. Absent, an upload
   * stays `received` as in phase 0.
   */
  REVIEW_JOBS?: DurableObjectNamespace<ReviewJobDO>;
  /**
   * The model the reader half runs, `provider:model` on the gateway row. Not chosen yet: unset,
   * every review ends `skipped: no model configured` and nothing else changes.
   */
  REVIEW_MODEL?: string;
  /** The platform's own team tenant the reader half's usage lines are filed under. Unset: no line is written. */
  REVIEW_PLATFORM_TENANT?: string;
  /**
   * D-88 (#3186): the registry slug of the platform's billing app, the one vertical whose
   * `set-payment-standing` requests (from an install in its own tenant) grant or revoke a team's
   * `payment-method`. Unset: the kind is not handled, and no app can set a team's standing.
   */
  BILLING_APP?: string;
  /**
   * D-88 (#3186): `on` opens a team's card pages (`/tenants/:id/billing/card`) through the Stripe
   * connection bound to `BILLING_APP`'s running install. Needs `BILLING_APP`. Unset: the routes answer
   * 501 and Billing offers no card.
   */
  BILLING_CARD?: string;
  /**
   * D-88 (#3186): `on` lets staff charge a closed month's overage (`POST /billing/overage/:month`)
   * through the same connection as `BILLING_CARD`, which it needs. Unset: the route answers 501 and
   * nothing is charged.
   */
  BILLING_OVERAGE?: string;
  /**
   * The gateway pair the review reader and `substrat dev`'s model access (#3420) call Workers AI
   * over. Secrets (scripts/secrets.mjs); absent, neither reaches a model.
   */
  CLOUDFLARE_AI_BASE_URL?: string;
  CLOUDFLARE_AI_API_TOKEN?: string;
  /** The AI Gateway calls name; absent, the account's `default` gateway serves them. */
  CLOUDFLARE_AI_GATEWAY_ID?: string;
  /** #3420: `on` opens `substrat dev`'s model access (model-access.ts); anything else answers 501. */
  DEV_MODEL_ACCESS?: string;
  /** `on` gives the console its assistant (assistant.ts), over the gateway pair above; anything else answers 501. */
  AI_ASSISTANT?: string;
  /** The assistant's model, as `provider:modelId`. Unset: `ASSISTANT_MODEL`. */
  AI_ASSISTANT_MODEL?: string;
  /** The assistant's questions over 24 hours, all staff together. Unset: `ASSISTANT_DAILY_LIMIT`. */
  AI_ASSISTANT_DAILY_LIMIT?: string;
  /** Overrides for the reader half's caps (defaults 256 KiB of changed text, 120k input and 8k output tokens). */
  REVIEW_MAX_DIFF_BYTES?: string;
  REVIEW_MAX_INPUT_TOKENS?: string;
  REVIEW_MAX_OUTPUT_TOKENS?: string;
  /**
   * The default daily limit on a tenant's code-review spend, in US dollars (`'5'`, `'2.50'`),
   * counted at the ledger's billed rate. Staff override it per tenant with the `review`
   * entitlement's quota, in cents. Unset, a tenant with no override has no review read by the
   * model (`skipped: no spend limit set`): the limit fails closed (review-spend.ts).
   */
  REVIEW_DAILY_SPEND_LIMIT_USD?: string;
  /**
   * Days a stored backup (`scopes/…` in SCOPE_BACKUPS, #493) is kept before the sweep
   * drops it (#557), whether its app lives or not. UNSET, a living app's backups are kept
   * for good: a deployment opts in by naming a window, like the two reap windows above. A
   * deleted app's backups go 30 days after the delete whatever this says (K-84), and
   * sooner under a shorter window. Parsed as an integer number of days.
   */
  SCOPE_BACKUP_RETENTION_DAYS?: string;
  /**
   * Days a shipped access-log batch (`access-log/…` in DIRECTORY_BACKUPS, #553) is kept
   * before the sweep drops it (#557). This is the record's Tier 2 lifetime — the in-DO
   * window already closed when the batch shipped — so this chooses how far back "which
   * rows left, and when" is answerable from the object store; the admin log's own
   * drain/prune rows are never touched. UNSET keeps every batch forever, same opt-in
   * posture as above. Parsed as an integer number of days.
   */
  ACCESS_LOG_RETENTION_DAYS?: string;
  /**
   * Shared secret presented to a vertical when provisioning an instance (K-31).
   * Must match that vertical's own `PLATFORM_SECRET`. Unset means instance creation
   * is unavailable, and the route says so rather than failing obscurely.
   */
  PLATFORM_SECRET?: string;
  /**
   * The key a provider consent round's signed state is made with, shared with the dashboard,
   * which verifies it (`signConnectState`). It must be set on both, to the same value, and to a
   * value of its own: unset, short or equal to another platform secret, every consent round
   * answers 503 "not configured" and nothing else changes. Never given to a pushed vertical.
   */
  CONNECT_STATE_KEY?: string;
  /**
   * The router's shared secret (K-27). Injected into every pushed vertical so it can
   * verify the router-asserted node; the router presents the same value. Platform-owned,
   * like PLATFORM_SECRET — the vertical receives it, never declares it.
   */
  ROUTER_SECRET?: string;
  /**
   * A `substrat push` uploads a built vertical bundle into this WfP dispatch namespace,
   * with the platform's own token — the builder never holds one (D-34, self-serve-deploy.md).
   * Token + account unset ⇒ the deploy route 501s. DISPATCH_NAMESPACE has NO default
   * (#962): it is a checked-in `vars` entry per environment, matching that environment's
   * `dispatch_namespaces` binding, and `dispatchNamespaceOf` throws when it is absent
   * rather than guessing prod's — TEST once uploaded every push into prod's namespace.
   */
  CF_API_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  DISPATCH_NAMESPACE?: string;
  /**
   * #2931: the name of the builder's own script in this environment, whose Durable Objects' memory resets the daily pass
   * reads (`builder-memory-alert.ts`). NO default, for DISPATCH_NAMESPACE's reason (#962): a TEST plane would read production's
   * builder. Unset ⇒ nothing is asked.
   */
  BUILDER_SCRIPT?: string;
  /**
   * The Analytics Engine dataset the ROUTER writes per-request datapoints into — the
   * only source of the tenant grain (observability.md §4.2). A checked-in `vars` entry
   * per environment, matching that environment's router binding
   * (`apps/router/wrangler.jsonc`: `substrat_router`, `substrat_router_test`), and with
   * NO default for the same reason DISPATCH_NAMESPACE has none (#962) — an inherited
   * default would have TEST reading production's traffic, and the query would succeed.
   * Unset ⇒ the tenant-metrics route 501s.
   */
  ROUTER_ANALYTICS_DATASET?: string;
  /**
   * #1904: the ISO instant from which the request histogram and facets read the router's
   * Analytics Engine datapoints instead of Workers Logs — set to the deploy of the router
   * that writes blobs 6–9, per environment. Unset ⇒ Workers Logs only, as before.
   */
  REQUESTS_FROM_ROUTER_SINCE?: string;
  /**
   * #1691: one Analytics Engine data point per connector call, written by the host
   * `hostFor` builds (kernel `connector-calls.ts`). Absent (local dev) ⇒ the no-op
   * recorder, and connector calls are unchanged.
   */
  CONNECTOR_ANALYTICS?: AnalyticsEngineDatasetLike;
  /** The scope-work dataset, for the rows each RPC method of the control plane's own objects reads and writes (`platform-object-work.ts`). Unbound: not counted. */
  PLATFORM_OBJECT_WORK?: AnalyticsEngineDatasetLike;
  /**
   * The name of the dataset CONNECTOR_ANALYTICS writes, for the staff read of it —
   * per environment and never defaulted, for ROUTER_ANALYTICS_DATASET's reason. Unset ⇒
   * `GET /connections/calls` 501s.
   */
  CONNECTOR_ANALYTICS_DATASET?: string;
  /**
   * D-86: the dataset the egress worker meters into (`substrat_egress`), for a team's read of its
   * public reads (`GET /tenants/:id/public-reads`). Per environment and never defaulted, for
   * ROUTER_ANALYTICS_DATASET's reason. Unset or empty ⇒ the route 501s and the dashboard shows no
   * public reads: the switch for that view, empty in production.
   */
  EGRESS_ANALYTICS_DATASET?: string;
  /**
   * #3628: the Analytics Engine dataset the delivery broker writes its points into (#3474). One name
   * for both halves: the uploader binds it on every pushed script as `SUBSTRAT_BROKER_TELEMETRY`,
   * and a trace read takes each delivery from it. Per environment and never defaulted, for
   * ROUTER_ANALYTICS_DATASET's reason. Unset (everywhere today) ⇒ no script is given the binding,
   * the broker writes no points, and a trace says its broker source is not configured. Set, a
   * script gets the binding at its next upload or serve, and Analytics Engine creates the dataset
   * at the first point written. A name that is not an identifier, or one the router's, the
   * connector calls' or the scope work's dataset already uses, is refused for both halves
   * (`brokerDatasetReadinessOf`); `pnpm lint:broker-dataset` refuses it in wrangler.jsonc first.
   */
  BROKER_ANALYTICS_DATASET?: string;
  /**
   * #3472: the Pipelines stream each pushed app's delivery broker ships its own delivery events
   * through (each retry, slow-down, dead letter and what became of it, and a receiver's pause), as
   * `<stream id>@<schema identity>`, both printed by `lake-provision --lake delivery`. Unset
   * (everywhere today) ⇒ no script is given `SUBSTRAT_BROKER_DELIVERY_LAKE`, and every broker records
   * none of its delivery events. Set and judged ready (`brokerDeliveryLakeReadinessOf`: a stream id
   * whose identity is the schema this build ships), a script gets the binding at its next upload or
   * serve. A malformed value, a placeholder id or another schema's identity binds nothing, and
   * `pnpm lint:broker-delivery-lake` refuses it in wrangler.jsonc first, as it refuses the setting in
   * any environment but production: the lake has no test twin.
   */
  BROKER_DELIVERY_LAKE_STREAM?: string;
  /** Exact registry app IDs to give the stream to, on their next upload or in-place serve. */
  BROKER_DELIVERY_LAKE_APPS?: string;
  /** `lake` lets the existing trace route read delivery events when asked under the lake's gate. */
  BROKER_TRACE_DELIVERIES?: string;
  /**
   * D-85: `on` serves the container pass ledger (`GET /tenants/:tenantId/container-passes`), each pass
   * read back from the lake's `job.pass-ended` rows and priced at list price with the markup in force.
   * Unset in every environment, so the route answers 501; it needs the lake's query engine as well.
   */
  CONTAINER_PASS_LEDGER?: string;
  /**
   * D-69 (#2854): the exact `<tenant id>:<vertical slug>` pairs whose snapshots past one request's
   * store budget may start in a store job. Unset in every environment; a malformed value is refused
   * whole and starts none. Starts only: a job a pair started is continued, finished and read after
   * the pair is removed.
   */
  SNAPSHOT_STORE_JOBS?: string;
  /**
   * #1054: `on` makes the scheduled pass reconcile each closed day of model usage against
   * Cloudflare's AI analytics and file the gaps for staff. A checked-in var, set in production
   * only: the environments share one Cloudflare account (wrangler.jsonc says why).
   */
  MODEL_RECONCILIATION?: string;
  /**
   * #3322: `on` makes the model reconciliation record each `gateway-only` key-day in the ledger from
   * AI Gateway's count, priced from the rate card (`model-backstop.ts`), and makes the drain drop a
   * vertical's line for a key-day already counted that way. It changes what a team is billed, so it
   * is set in no environment: unset, a gap is only filed, as before. Needs `MODEL_RECONCILIATION=on`.
   */
  MODEL_USAGE_BACKSTOP?: string;
  /**
   * #3358: `on` makes the cost rollup also read each day's Workers observability volume — log lines
   * and spans per script, with the tenant and scope a line named, and their stored bytes — while the
   * day is inside the telemetry's 7 days. Needs `CLOUDFLARE_COST_ROLLUP=on`, and a token the
   * telemetry query endpoint accepts: Cloudflare's API reference lists `Workers Observability Write`
   * or `Observability Write`, the permission the dashboard's log reads already need on this same
   * token. Unset ⇒ the rollup reads what it read before.
   */
  OBSERVABILITY_VOLUME_ROLLUP?: string;
  /** K-63: `on` lets `POST /people-bindings/backfill` write (`peopleBindingBackfill`). Unset, it runs dry only. */
  PEOPLE_BINDING_BACKFILL?: string;
  /**
   * D-88 (#3186): read by nothing since the allowance read lost its switch; the value a deployment holds is
   * left in place for a rollback and goes with the release after.
   */
  BILLING_ALLOWANCE?: string;
  /**
   * D-88 (#3186): `on` refuses a team's own changes while it is past its month's free allowance with
   * no card on file (`billingGate` in control-plane-api), and the builder studio's standing read
   * answers the same. Unset, nothing is refused.
   */
  BILLING_GATE?: string;
  /**
   * D-88 (#3186): `on` holds a team with no card on file from serving once its month reaches the
   * serving ceiling, until a card is added, staff clear it or the month turns, and tells its owners
   * at 80% and at the stop (`servingCeilingOf` in control-plane-api). Unset, no team is held.
   */
  BILLING_SERVING_CEILING?: string;
  /** D-88: the serving ceiling in USD, a decimal (`50`, `12.50`). Unset or malformed, 50. */
  BILLING_SERVING_CEILING_USD?: string;
  /**
   * D-88 (2026-12-21): `on` pauses the background work of a team with no card on file once its month
   * reaches the free allowance (connector sweeps, this plane's scheduled runs, inbound mail delivery),
   * until a card is added, staff clear it or the month turns, and tells its owners once
   * (`billingAllowancePause` in control-plane-api). Its apps keep serving. Unset, nobody is paused.
   */
  BILLING_ALLOWANCE_PAUSE?: string;
  /** D-66: `refuse` retires the waited-for deploy. Off (absent) until the `deploy-build` lines show no client that waits. */
  WAITED_DEPLOYS?: string;
  /**
   * D-88: the dashboard's `BillingNotices` entrypoint, a service binding, which mails a team's owners
   * its serving warning or stop from the dashboard's own roster: no owner address enters this plane.
   * Absent, a notice is recorded and logged as unsent. It also answers whether the dashboard holds its own
   * directory's key (`dashboard-key.ts`).
   */
  BILLING_NOTICES?: { notify(notice: ServingNotice): Promise<unknown> } & DashboardKeyBinding;
  /**
   * D-94: the studio's hostname (`builder.<domain>`), which turns on the studio's sign-in at the
   * issuer a tenant's people sign in at (`POST /internal/builder/studio-sign-in`, `studioSignInFor`
   * in control-plane-api). Unset, that route answers 501. The hostname is the setting's, never the
   * caller's: the issuer derives the client's redirect and logout URIs from it.
   */
  STUDIO_TENANT_SIGN_IN?: string;
  /**
   * #3374 decision (c): `on` lets staff set a version's retirement date (`versionRetirement` in
   * control-plane-api). Unset, the route answers 501; a date already set is still shown.
   */
  VERSION_RETIREMENT?: string;
  /**
   * #3374 decision (c), Q2 = A: `on` lets a person APPLY the staff re-wrap (`versionRewrap` in
   * control-plane-api). Unset, only its dry run answers.
   */
  VERSION_REWRAP?: string;
  /**
   * K-58 step 7 (W6): `canary:<app>` or `fleet` gives those apps' uploads (serving, version and
   * environment scripts alike) values of their own
   * in place of the shared legacy credentials (`wireCredentialWithdraw` in control-plane-api). Unset or
   * `off`, every upload carries the shared ones.
   */
  WIRE_CREDENTIAL_WITHDRAW?: string;
  /**
   * K-58 step 7, the signer's `legacy` flag per app: `off` (unset), `canary:<app>` or `fleet`, read by
   * contracts' `wireLegacyWithheldFor`. Every call this control plane makes to a script of an app it names
   * goes on the envelope alone, without the shared platform credential, but only to a script whose record
   * holds a platform value of its own (`ownValuesHolderAt`); one it cannot sign is refused and not sent.
   */
  WIRE_LEGACY_WITHHOLD?: string;
  /**
   * The environment's DEFAULT head sampling rate (0–1) for Workers traces on a vertical's serving
   * script (#858, #3358). An app's owner can ask for more (`setVerticalTraceSampling`), never for
   * less, so this is a floor: TEST sets `1` and traces everything, production sets nothing and
   * traces only the apps that asked. Unset ⇒ 0, and an app that asked for nothing uploads with no
   * `traces` block. A malformed or out-of-range value is IGNORED rather than clamped — a typo that
   * silently samples 1% would make an absent span unfalsifiable. Logs are not this dial: they stay
   * at 100% (owner decision 2026-11-24).
   */
  VERTICAL_TRACE_SAMPLING?: string;
  /**
   * The same default for each version's own archive script, where its previews run (#3358).
   * Unset ⇒ `VERTICAL_TRACE_SAMPLING`'s, so an environment that traces serving scripts traces its
   * previews too. A preview has little traffic, so `1` here costs little.
   */
  VERTICAL_PREVIEW_TRACE_SAMPLING?: string;
  /**
   * #3316: the Analytics Engine dataset pushed scripts' scope objects count their own rows into, by
   * origin. Unset ⇒ the uploader binds none and no scope object counts anything.
   */
  SCOPE_WORK_DATASET?: string;
  /**
   * D-85: `on` makes every pushed vertical's scopes record each container pass
   * (`SUBSTRAT_PASS_RECORDS`, bound at upload), read back per scope with `jobPasses`. Unset ⇒ no pass
   * is recorded. Takes effect for a script at its next upload or serve.
   */
  VERTICAL_PASS_RECORDS?: string;
  /**
   * K-67 (#3567): exact registry app IDs, comma-separated, whose pushed generated entries make a
   * route's store call as the signed-in person rather than the app (`SUBSTRAT_STORE_CALL_PERSON`,
   * bound at upload). Unset ⇒ none; there is no fleet-wide value. List an app only once every store
   * its routes reach takes a person (a store built since W9 does) and every scope it serves has a
   * recorded sign-in: either missing refuses the person's call rather than making it as the app.
   * Takes effect at the app's next upload, and only for an entry rendered by a model-emit that writes the door's `storeCalls`: an older one's
   * calls stay the app's.
   */
  VERTICAL_STORE_CALL_PERSON?: string;
  /**
   * K-78 (RFC live-client §14): which pushed apps' scripts get `SUBSTRAT_READ_SIGNALS=on`, so their scopes
   * open the signal socket of `GET /api/reads`. Unset ⇒ every app. `off` ⇒ none: the socket answers `501`
   * and pages poll. `all`, or exact registry app IDs, comma-separated. Takes effect at the app's next
   * upload or serve. No wrangler config sets it.
   */
  VERTICAL_READ_SIGNALS?: string;
  /**
   * K-69, K-74: `all`, or exact registry app IDs, comma-separated, whose pushed scripts get
   * `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm`, so a first attempt an operation's tail missed is made by the
   * scope's alarm. Unset ⇒ none: the pass makes them. Takes effect at the app's next upload or serve; a
   * script deployed before keeps what it was bound with. No wrangler config sets it.
   */
  VERTICAL_EXECUTOR_FIRST_DUE?: string;
  /**
   * K-69: `compare:`, `on:` or `retired:` followed by `all` or exact registry app IDs, whose pushed scripts get
   * `SUBSTRAT_SWEEP_NET` with that mode, so their sweeper becomes the net under the alarms. It proves a
   * scope where `VERTICAL_EXECUTOR_FIRST_DUE` names the app too, or where its script registers no executor. Unset ⇒ none: every pass visits
   * every scope. `retired`: no sweeper, each scope visits itself where its build can (`alarm-net-settings.ts`).
   * Takes effect at the app's next upload or serve. No wrangler config sets it.
   */
  VERTICAL_SWEEP_NET?: string;
  /** Track B (scope-facets.md §6): the apps whose scopes may move into a facet, `all` or registry app IDs. Unset: none. */
  SCOPE_FACET_MOVE_APPS?: string;
  /**
   * §8 of the target architecture (D-91): `all`, or exact registry app IDs, comma-separated, whose
   * scope facets reach the network through the egress gate (`SUBSTRAT_FACET_EGRESS=gate` on their
   * scripts). Such an app's upload of a supervised release is refused unless the gate is bound with the
   * version's declared hosts. Unset ⇒ none: a facet has no network. Takes effect at the app's next upload
   * or serve; taken out, a facet already loaded keeps its exit until it reloads there. No wrangler config sets it.
   */
  FACET_EGRESS_APPS?: string;
  /**
   * D-91: `on` says the environment's egress fence is on, as `GATED_FENCE` on the egress worker makes it. Here
   * it only decides what a team is told: whether its own list of outside hosts is in effect for an app. Set in
   * one step with the egress worker's, as a var in both wrangler configs (`lint:wrangler-config` refuses one
   * without the other). Unset, as everywhere: no list is said to be in effect.
   */
  GATED_FENCE?: string;
  /**
   * Track B (#3466): `all`, or exact registry app IDs, comma-separated, whose scope supervisors verify a
   * signed call themselves: a relay, a peer call, and the control plane's own calls. Unset ⇒ none. An app whose
   * release cannot take the path is refused, with the reason in the log, and so is every app where this
   * worker's own settings rule the path out (`supervisorSignedHeld`). Takes effect at the app's next
   * upload or serve.
   */
  SUPERVISOR_SIGNED_RELAY_APPS?: string;
  SUPERVISOR_SIGNED_PEER_APPS?: string;
  SUPERVISOR_SIGNED_PLATFORM_APPS?: string;
  /**
   * Cloudflare-for-SaaS custom-hostname issuance (#305, §4.7). The zone whose fallback
   * origin fronts tenant apps (the `substrat.run` zone), the CNAME value tenants point a
   * custom domain at, and the comma-separated base domains a PLATFORM hostname is minted
   * under (those ride the wildcard cert and skip issuance). Absent CF_SAAS_ZONE_ID ⇒ a
   * custom bind records `pending` and issuance never runs (dev / self-host). The token +
   * account are the same CF_* credential the WfP uploader uses; it needs SSL/custom-
   * hostname write on the zone as well.
   */
  CF_SAAS_ZONE_ID?: string;
  CF_SAAS_ROUTING_TARGET?: string;
  /**
   * DCV method for custom-hostname certs. Defaults to `http`: Cloudflare serves the
   * validation token at its edge once the CNAME is live, so a tenant publishes a single
   * record (the routing CNAME) and issuance is hands-off — nothing for us to serve. Set
   * to `txt` for the two-record flow that can validate before the CNAME resolves.
   */
  CF_SAAS_SSL_METHOD?: string;
  /**
   * The domain platform hostnames are minted under (`platformHostnameDomain`). Required: without it
   * no hostname is minted. The test environment sets `test.substrat.run`.
   */
  PLATFORM_HOSTNAME_DOMAIN?: string;
  PLATFORM_BASE_DOMAINS?: string;
  /**
   * Cloudflare Email Service `send_email` binding + sender address (#303). The control
   * plane is the ONE place that holds an outbound-mail credential: a hosted vertical cannot
   * bind `send_email` (WfP dispatch scripts have no such binding, and the §4 sandbox refuses
   * it), so a vertical granted `emailSender` POSTs to `/internal/email/send` and the CP sends
   * on its behalf through this binding. Absent ⇒ the relay falls back to the drop-mock (dev).
   */
  EMAIL?: SendEmailBinding;
  EMAIL_FROM?: string;
  /** #4374, step B: the mail service's quota a day for this account. Unset: no part is kept for sign-in mail. */
  PLATFORM_MAIL_DAILY_QUOTA?: string;
  /** #4374, step C: each tenant's app's daily share of that quota (`appMailSharesOf`). Unset: no shares. */
  PLATFORM_MAIL_APP_SHARE?: string;
  /** #4374, step B: the one count of the platform's mail over the last day (`MailQuotaDO`). */
  MAIL_QUOTA?: DurableObjectNamespace<MailQuotaDO>;
  /** D-98 (#4846): the platform's own domains, which a typed host may never name (`typed-hosts.ts`). */
  SUBSTRAT_PLATFORM_DOMAINS?: string;
  /**
   * #4315: `on` serves `/internal/connections/presign`, a read link for one item at a customer's own
   * storage, and `/internal/connections/process`, a task the connector runs on one item for the app's
   * own rows. Set in no environment: until it is, both answer 404 and nothing is redeemed.
   */
  SOURCE_ITEM_PRESIGN?: string;
  /**
   * #4806: `on` runs the consent round (`/connect-oauth/start`, `/connect-oauth/callback`) and renews the
   * tokens of an app-defined connector that declares `oauth`. Set in no environment: until it is, both
   * routes answer 404, no round is minted for such a provider, and a due token is refused, never renewed.
   */
  APP_CONNECTOR_OAUTH?: string;
  /**
   * #4806: the apps' OAuth clients, a JSON secret keyed `<app slug>/<provider>`: each the client pair and
   * the authorize and token hosts it is approved for (`connectorOAuthClients`). Never handed to an app.
   */
  APP_CONNECTOR_OAUTH_CLIENTS?: string;
  /**
   * #4806: `on` serves `POST /connectors/webhooks/<connection id>.<mark>`, an app-defined connector's provider
   * calling back, verified by the platform before the app runs. Set in no environment: until it is, the
   * route answers 404 and reads nothing.
   */
  CONNECTOR_WEBHOOKS?: string;
  /** #4806: the count of refused webhook calls that this worker's copies share. Unset, each copy has its own limits alone. */
  CONNECTOR_WEBHOOK_FAULTS?: RateLimit;
  /**
   * #4315: `on` serves `/internal/connections/upload/{start,parts,status,complete,abort}`, an upload
   * straight to a customer's own storage, and the clean-up of expired uploads from each connection's
   * alarm. Set in no environment, and not to be until the platform signs (source-item-presign.md
   * §11 Q2): until it is, the routes answer 404 and nothing is started. Turned off again, the clean-up
   * stops too, so open uploads are left to the customer's lifecycle rule.
   */
  SOURCE_ITEM_UPLOAD?: string;
  /**
   * Where the scheduled pass mails its failure digest (#1416): comma-separated staff
   * addresses. OPT-IN — unset ⇒ no digest is ever sent, and the ledger stays the only
   * record, exactly as before. Sent through the same `EMAIL` binding as the relay, so
   * without that binding it lands in the drop-mock (dev) and nobody is paged from a
   * laptop. A var, not a secret: who gets paged is a deployment fact worth a diff.
   */
  STAFF_ALERT_EMAIL?: string;
  /**
   * The control plane's own public origin (e.g. `https://console.substrat.net`) — injected
   * into every pushed vertical as `CONTROL_PLANE_URL` so a vertical granted `emailSender` knows
   * where to POST the email relay (#303). A checked-in `var`, not a secret: it is public and
   * differs per environment. Absent ⇒ verticals get no relay URL and fall back to the drop-mock.
   */
  PLATFORM_CP_URL?: string;
  /**
   * The origin hosting provider CONSENT rounds and the `redirect_uri` registered with
   * each provider (`https://app.substrat.net` — the dashboard worker, which holds the
   * client credentials). Read only by `/internal/connections/connect-url` (§3.5.3), to
   * build the URL it hands a vertical. A checked-in `var` for the same reasons as
   * PLATFORM_CP_URL: public, and different per environment.
   *
   * Deliberately NOT the same origin as this worker. The registered `redirect_uri` is
   * one string agreed with the provider and changing it is a portal round-trip per
   * provider, so the consent flow stays where it already works and this var names it
   * rather than moving it. Absent ⇒ the relay 503s naming this var, and verticals fall
   * back to the dashboard-minted connect link.
   */
  PLATFORM_CONNECT_URL?: string;
  /**
   * The WfP dispatch namespace holding pushed verticals — the control plane reaches one
   * to provision an instance of it (orchestration.md §5.4), the mirror of the router.
   */
  DISPATCH?: DispatchNamespace;
  /**
   * The platform's social sign-in relay (#1544, `apps/social-relay`), as a service binding, and
   * the public origin it answers on (`https://id.substrat.net`). The origin is what every issuer
   * and redirect URI is built from, so it is configuration rather than read off the binding.
   * Both, plus PLATFORM_SECRET, or an Auth Server install is never registered there.
   */
  SOCIAL_RELAY?: Fetcher;
  /**
   * K-58 step 7: the relay's `PlatformCalls` entrypoint, the door its `/internal/*` is called through
   * with no credential. Unbound, or bound to a relay deployed before it, the calls go as they did.
   */
  SOCIAL_RELAY_CALLS?: Fetcher & { ready(): Promise<true> };
  SOCIAL_RELAY_ORIGIN?: string;
  /**
   * The router's `ConnectorCalls` entrypoint (vertical-connectors.md §6.3): how a vertical-defined
   * connector's code is called, in its vertical's deployment under that version's `outbound` hosts.
   * Absent ⇒ every such call fails, naming this binding, and first-party connectors are unaffected.
   */
  CONNECTOR_CALLS?: ConnectorCallsBinding;
  /**
   * #3530 step 5: the router's `PeerCalls` entrypoint (#1706), the one the egress worker binds for the
   * synchronous leg. The queued leg of a named environment's peer call is placed through it, because
   * only the router dispatches the pair non-primary on its environment's own script. Unbound (local
   * runs, tests), or with `ENVIRONMENT_QUEUED_PEER_CALLS` at `off`, such a call is settled inert. An
   * install's queued call never goes through it.
   */
  PEER_CALLS?: { invoke(caller: unknown, request: unknown, context?: unknown): Promise<EnvironmentPeerCallOutcome> };
  /**
   * D-83, #3530 step 5: the stop for a named environment's queued peer call (`peer-invoke`), which the
   * drain places through `PEER_CALLS`, answered by the same environment of the target app and never
   * production's install (`environmentPeerCallsFor`). Unset, empty or `on` (the default): placed.
   * `off` stops it, and so does any value it does not know, with a log line; read without regard to
   * case or spaces. Stopped, or with `PEER_CALLS` unbound, such a call is settled inert. An install's
   * is untouched. The stop drops the calls, it does not pause them: each one it meets is settled
   * failed, so setting it back to `on` does not run a call stopped before.
   */
  ENVIRONMENT_QUEUED_PEER_CALLS?: string;
  /**
   * PKCS8 Ed25519 private key, base64url, for audience `platform` (#2287). The
   * store script holds only the public key. A vertical is not given this one.
   * Unset ⇒ a reserved store call is refused.
   */
  STORE_PLATFORM_KEY?: string;
  /**
   * K-67: the store actor keys, base64url, comma-separated, newest first: the router's key, and every
   * older one a session may still be bound under. A subject erasure that names the person's sign-ins
   * finds their actor under each and asks every store to erase it. A secret, never a binding a
   * vertical sees. Unset (the default): an erasure naming a sign-in is refused before anything is
   * erased, and every other erasure is unchanged.
   */
  STORE_ACTOR_KEYS?: string;
  /**
   * The control plane's `sign` flag (RFC wire-signing §5, step 2): `on` puts a `call` envelope
   * beside the legacy header on every call this worker makes to a deployment
   * (`verticalClientAt`). Anything else is off, and every call goes out as before.
   */
  WIRE_SIGN?: string;
  /**
   * PKCS8 Ed25519 private key, base64url, for wire issuer `platform` (RFC wire-signing §6): its
   * own pair, not the store key. A deployment holds only the public half. Read only while
   * `WIRE_SIGN` is on; unset or unusable then, calls go unsigned and each says so in its line.
   */
  WIRE_PLATFORM_KEY?: string;
  /**
   * The public halves a deployment verifies each wire issuer with (RFC wire-signing §6): raw
   * Ed25519 keys, base64url, comma-separated, the key in use and a standby. Not secret. Held here
   * because this worker uploads deployments: every upload gives them to its deployment, and judges them
   * first (`wireUploadFor`). Neither set gives none (the environment signs nothing); one without the
   * other gives none and says why in the error log. Each deployment is given them at its next upload.
   */
  WIRE_ROUTER_PUBLIC_KEYS?: string;
  WIRE_PLATFORM_PUBLIC_KEYS?: string;
  /**
   * The down-channel (RFC wire-signing §5, follow-on 7): exactly `signed-only` asks for the flip, which
   * the fleet walk gives only while its gate holds (both lists set, a standby key in each, counts
   * that can be judged) and an upload only after an applied walk gave it, each to a script whose bundle
   * can serve it and whose own cutover counts are clean. Unset, empty or `dual` keeps every deployment `dual`; anything else is refused,
   * and reads as `dual`. Setting it back to `dual` and walking is the revert.
   */
  WIRE_DOWN_CHANNEL?: string;
  /**
   * How many hours of clean cutover counts the flip's gate reads (K-58), a whole number from 1 to the
   * week. Unset is the week; anything else holds the flip and reads as the week, so a mistake only makes
   * the gate stricter.
   */
  WIRE_CUTOVER_WINDOW_HOURS?: string;
  /**
   * The public halves a store script verifies with (#2287): raw Ed25519 keys, base64url,
   * comma-separated, one list per audience, read through `scopeStorePublicKeysFrom`. Not secret. The
   * store upload writes them into each store script; a list so a key can rotate.
   */
  STORE_CALLER_PUBLIC_KEYS?: string;
  STORE_PLATFORM_PUBLIC_KEYS?: string;
  /**
   * Seals connection credentials at rest (#101/#574) — base64(url) of 32 bytes
   * (`openssl rand -base64 32`), same convention as the dashboard's box. The
   * coordinator-side key for the directory's `_substrat_connection_secrets`
   * ciphertext; the DO never holds it. Unset ⇒ the host refuses to store or open
   * a connection credential (fail closed), which also disables the platform-run
   * connector pass. `SECRET_BOX_KEY_ID` labels the key generation for rotation
   * (default `sb1`).
   */
  SECRET_BOX_KEY?: string;
  SECRET_BOX_KEY_ID?: string;
  /** Every other binding or var, read by name. */
  [binding: string]: unknown;
}

/** Minimal shape of a WfP dispatch namespace binding. */
interface DispatchNamespace {
  get(name: string): Fetcher;
}

/**
 * One trace-rate variable (#858), or undefined when it is unset. Refuses anything that is not a
 * finite 0–1 number: an unparseable rate must read as *off*, never as *some*, because the egress
 * report concludes from an ABSENCE of spans and a silently-clamped typo would make that absence
 * meaningless.
 */
function traceRateOf(raw: string | undefined): number | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  const rate = Number(text);
  return Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : undefined;
}

/** The environment's default trace rates (#3358): serving scripts, and previews, which follow serving unless set. */
function traceSamplingDefaultsFor(env: Pick<Env, 'VERTICAL_TRACE_SAMPLING' | 'VERTICAL_PREVIEW_TRACE_SAMPLING'>): { serving?: number; previews?: number } {
  const serving = traceRateOf(env.VERTICAL_TRACE_SAMPLING);
  const previews = env.VERTICAL_PREVIEW_TRACE_SAMPLING?.trim() ? traceRateOf(env.VERTICAL_PREVIEW_TRACE_SAMPLING) : serving;
  return { ...(serving !== undefined ? { serving } : {}), ...(previews !== undefined ? { previews } : {}) };
}

/** The WfP uploader, when the platform's CF credential is configured (self-serve-deploy.md). */
function deployVerticalFor(env: Env): DeployVerticalFn | undefined {
  const options = wfpUploaderOptionsFor(env);
  return options ? createWfpUploader(options) : undefined;
}

/** What the WfP uploader is built with, or undefined without the platform's CF credential. */
export function wfpUploaderOptionsFor(env: Env): Parameters<typeof createWfpUploader>[0] | undefined {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return undefined;
  return {
    accountId: env.CF_ACCOUNT_ID,
    namespace: dispatchNamespaceOf(env),
    apiToken: env.CF_API_TOKEN,
    // Inject the platform-owned secrets a vertical needs to verify inbound platform +
    // router calls, so a pushed vertical is provisionable + servable with no per-vertical
    // secret setup (wrangler can't set secrets on a dispatch-namespace script anyway).
    // CONTROL_PLANE_URL is the CP's own origin — the callback address a vertical POSTs to
    // for the email relay (#303); the vertical never hard-codes it (dev vs prod differ).
    injectSecrets: {
      PLATFORM_SECRET: env.PLATFORM_SECRET,
      ROUTER_SECRET: env.ROUTER_SECRET,
      CONTROL_PLANE_URL: env.PLATFORM_CP_URL,
    },
    // Q10 (#3374 decision (c)): the names a re-wrapped script holds values of its own under.
    legacyCredentialNames: { router: 'ROUTER_SECRET', platform: 'PLATFORM_SECRET' },
    // Only a usable key is one: an unusable one signs and verifies nothing anywhere.
    withheld: connectStateKeyProblem(connectStateKeysOf(env)) === null ? [env.CONNECT_STATE_KEY] : [],
    // `env.AI` on every pushed vertical (#1054): the desk picks WHICH model, the platform
    // pays for it, and no credential exists on the script to be read or rotated.
    bindAi: true,
    scopeWorkDataset: env.SCOPE_WORK_DATASET?.trim() || undefined,
    // D-85 (#3752): each pinned pass runtime, in this account's registry.
    passImages: passRuntimeImagesIn(env.CF_ACCOUNT_ID),
    // D-86: a container's public read is refused the platform's own hosts.
    platformBaseDomains: parsePlatformBaseDomains(env.PLATFORM_BASE_DOMAINS),
    // #3628: the same name the trace read takes broker points from (`observabilityOptionsFor`).
    brokerTelemetryDataset: brokerDatasetOf(env),
    // #3472: the delivery-events stream, only when its schema identity is this build's.
    ...brokerDeliveryLakeUploadOptions(env),
    // #3540 (K-69): every pushed vertical's purge and `due: 'event'` schedules run from its scope's own
    // alarm. The `VERTICAL_PURGE_DUE` switch that held this was retired after its prod soak; the
    // sweeper's cadence path stays for scripts uploaded before it and for a self-hosted adapter.
    purgeDue: PURGE_DUE_BY_EVENT,
    // K-69: and the schedules with a fixed cadence beside them, a cadence after their last run. The
    // `VERTICAL_CADENCE_DUE` switch that held this was retired after its prod soak (on since 2026-12-12);
    // a script uploaded before it keeps what it was bound with, and the sweeper's pass runs its cadences.
    cadenceDue: CADENCE_DUE_BY_ALARM,
    // D-85: off unless set; no wrangler config sets it.
    ...(env.VERTICAL_PASS_RECORDS?.trim() === PASS_RECORDS_ON ? { passRecords: PASS_RECORDS_ON } : {}),
    // K-67: no app unless named; no wrangler config sets it.
    ...storeCallPersonUploadOptions(env),
    // K-78: every app unless set; `off` is the stop button.
    ...readSignalsUploadOptions(env),
    // K-69: no app unless named; no wrangler config sets either.
    ...alarmNetUploadOptions(env),
    // Track B (scope-facets.md §6): no app unless named; no wrangler config sets it.
    ...scopeFacetMoveUploadOptions(env),
    // §8 (D-91): no app unless named; no wrangler config sets it.
    ...facetEgressUploadOptions(env),
    // #3466: no app unless named.
    ...supervisorSignedUploadOptions(env),
    issuerMailBroker: issuerMailBrokerFor(env),
    // #3491: off unless set; no wrangler config sets it.
    ...supervisorRelayUploadOptions(env),
    // D-86: off unless set; only TEST's wrangler config sets it.
    ...passPublicReadsUploadOptions(env),
    // D-91: off unless set; no wrangler config sets it.
    ...egressGateUploadOptions(env),
    // K-74: off unless DELIVERY_BROKER_LAKE_WRITER_APPS names an app.
    ...lakeWriterUploadOptions(env),
    // K-58 step 6 (#3374): the drain door, named by SCOPE_PROMPTS_WORKER (wrangler.jsonc).
    ...scopePromptsUploadOptions(env),
  };
}

let lakeWriterRefusalLogged = false;

/** K-74: the lake writer's bindings for the listed apps' scripts; a refused setting binds nothing, once logged. */
function lakeWriterUploadOptions(env: Env): { lakeWriter?: { stream: string; service: string; apps: ReadonlySet<string>; traceId: boolean } } {
  const judged = lakeWriterOf(env);
  if (judged.state === 'refused' && !lakeWriterRefusalLogged) {
    lakeWriterRefusalLogged = true;
    console.warn(`No pushed script writes its own lake. ${judged.reason}`);
  }
  return judged.state === 'ready' ? { lakeWriter: judged.writer } : {};
}

/**
 * D-86: the budget binding for a pass box's public reads, given only when the setting names a service
 * the way a Worker is named. Blank is unset; a malformed name binds nothing and says so once.
 */
export function passPublicReadsUploadOptions(env: Pick<Env, 'PASS_PUBLIC_READS_SERVICE'>): { passPublicReads?: { service: string } } {
  const service = env.PASS_PUBLIC_READS_SERVICE?.trim();
  if (!service) return {};
  if (!/^[a-z0-9][a-z0-9-]*$/.test(service)) {
    if (!passPublicReadsRefusalLogged) {
      passPublicReadsRefusalLogged = true;
      console.warn('No pushed script is given the public-read budget binding: PASS_PUBLIC_READS_SERVICE is not a Worker service name.');
    }
    return {};
  }
  return { passPublicReads: { service } };
}

let passPublicReadsRefusalLogged = false;

/**
 * D-91: the egress gate binding, given only when the setting names a service the way a Worker is
 * named. Blank is unset; a malformed name binds nothing and says so once.
 */
export function egressGateUploadOptions(env: Pick<Env, 'EGRESS_GATE_SERVICE'>): { egressGate?: { service: string } } {
  const service = env.EGRESS_GATE_SERVICE?.trim();
  if (!service) return {};
  if (!/^[a-z0-9][a-z0-9-]*$/.test(service)) {
    if (!egressGateRefusalLogged) {
      egressGateRefusalLogged = true;
      console.warn('No pushed script is given the egress gate binding: EGRESS_GATE_SERVICE is not a Worker service name.');
    }
    return {};
  }
  return { egressGate: { service } };
}

let egressGateRefusalLogged = false;

/**
 * #3491: the broker relay's transport, given only when the setting names a service the way a Worker
 * is named. Blank is unset; a malformed name binds nothing and says so once.
 */
export function supervisorRelayUploadOptions(env: Pick<Env, 'SUPERVISOR_RELAY_SERVICE'>): { supervisorRelay?: { service: string } } {
  const service = env.SUPERVISOR_RELAY_SERVICE?.trim();
  if (!service) return {};
  if (!/^[a-z0-9][a-z0-9-]*$/.test(service)) {
    if (!supervisorRelayRefusalLogged) {
      supervisorRelayRefusalLogged = true;
      console.warn('No pushed script is given the broker relay binding: SUPERVISOR_RELAY_SERVICE is not a Worker service name.');
    }
    return {};
  }
  return { supervisorRelay: { service } };
}

let supervisorRelayRefusalLogged = false;

/**
 * #3628: the broker's dataset setting, judged once for both halves (`brokerDatasetReadiness`): the
 * uploader binds what this calls ready and the trace read reads it, and a refused setting is given
 * to neither, so the dataset written and the dataset read cannot differ. Blank is unset. A name that
 * is not an identifier, or that the router's, the connector calls' or the scope work's dataset
 * already uses, is refused, and the trace's broker source says why (`brokerDatasetRefused`).
 */
export function brokerDatasetReadinessOf(
  env: Pick<Env, 'BROKER_ANALYTICS_DATASET' | 'ROUTER_ANALYTICS_DATASET' | 'CONNECTOR_ANALYTICS_DATASET' | 'SCOPE_WORK_DATASET'>,
): BrokerDatasetReadiness {
  return brokerDatasetReadiness(env.BROKER_ANALYTICS_DATASET, controlPlaneDatasetsTaken(env));
}

/**
 * #3472: the delivery-events stream setting, judged against the schema identity this build ships
 * (`brokerDeliveryLakeReadiness`). Only a ready setting is bound; a refused one binds nothing and is
 * logged once per isolate with its reason, so the uploader's options, made per request, do not log
 * per request.
 */
export function brokerDeliveryLakeReadinessOf(env: Pick<Env, 'BROKER_DELIVERY_LAKE_STREAM'>): BrokerDeliveryLakeReadiness {
  return brokerDeliveryLakeReadiness(env.BROKER_DELIVERY_LAKE_STREAM);
}

let storeCallPersonRefusalLogged = false;

/** K-67: the apps whose scripts get `SUBSTRAT_STORE_CALL_PERSON`; a refused setting names none, once logged. */
function storeCallPersonUploadOptions(env: Env): { storeCallPersonApps?: ReadonlySet<string> } {
  const selection = storeCallPersonApps(env.VERTICAL_STORE_CALL_PERSON);
  if (selection.state === 'refused' && !storeCallPersonRefusalLogged) {
    storeCallPersonRefusalLogged = true;
    console.warn(`No pushed app makes its store calls as the person. VERTICAL_STORE_CALL_PERSON: ${selection.reason}`);
  }
  return selection.state === 'selected' ? { storeCallPersonApps: selection.apps } : {};
}

let readSignalsRefusalLogged = false;

/** K-78: the apps whose scripts get `SUBSTRAT_READ_SIGNALS`: every app unless set; `off` and a refused setting name none, a refusal once logged. */
function readSignalsUploadOptions(env: Env): { readSignalsApps: ReadonlySet<string> | 'all' } {
  const selection = readSignalsApps(env.VERTICAL_READ_SIGNALS);
  if (selection.state === 'refused' && !readSignalsRefusalLogged) {
    readSignalsRefusalLogged = true;
    console.warn(`No pushed app runs read signals. VERTICAL_READ_SIGNALS: ${selection.reason}`);
  }
  return { readSignalsApps: selection.state === 'selected' ? selection.apps : new Set() };
}

let executorFirstDueRefusalLogged = false;
let sweepNetRefusalLogged = false;

/**
 * K-69: the apps whose scripts get `SUBSTRAT_EXECUTOR_FIRST_DUE` and `SUBSTRAT_SWEEP_NET`; a refused
 * setting names none, once logged. Both unset give exactly the upload these settings did not exist for.
 */
function alarmNetUploadOptions(env: Env): {
  executorFirstDueApps?: ReadonlySet<string> | 'all';
  sweepNet?: { mode: SweepNetMode; apps: ReadonlySet<string> | 'all' };
} {
  const first = executorFirstDueApps(env.VERTICAL_EXECUTOR_FIRST_DUE);
  if (first.state === 'refused' && !executorFirstDueRefusalLogged) {
    executorFirstDueRefusalLogged = true;
    console.warn(`No pushed app's first attempts run from its alarm. VERTICAL_EXECUTOR_FIRST_DUE: ${first.reason}`);
  }
  const net = sweepNetApps(env.VERTICAL_SWEEP_NET);
  if (net.state === 'refused' && !sweepNetRefusalLogged) {
    sweepNetRefusalLogged = true;
    console.warn(`No pushed app's sweeper runs as the net. VERTICAL_SWEEP_NET: ${net.reason}`);
  }
  return {
    ...(first.state === 'selected' ? { executorFirstDueApps: first.apps } : {}),
    ...(net.state === 'selected' ? { sweepNet: { mode: net.mode, apps: net.apps } } : {}),
  };
}

let scopeFacetMoveRefusalLogged = false;

/** Track B: the apps whose scripts get `SUBSTRAT_SCOPE_FACET_MOVE`; a refused setting names none, once logged. */
function scopeFacetMoveUploadOptions(env: Env): { scopeFacetMoveApps?: ReadonlySet<string> | 'all' } {
  const selection = scopeFacetMoveApps(env.SCOPE_FACET_MOVE_APPS);
  if (selection.state === 'refused' && !scopeFacetMoveRefusalLogged) {
    scopeFacetMoveRefusalLogged = true;
    console.warn(`No pushed app moves a scope into a facet. SCOPE_FACET_MOVE_APPS: ${selection.reason}`);
  }
  return selection.state === 'selected' ? { scopeFacetMoveApps: selection.apps } : {};
}

let facetEgressRefusalLogged = false;

/** §8 (D-91): the apps whose scripts get `SUBSTRAT_FACET_EGRESS=gate`; a refused setting names none, once logged. */
function facetEgressUploadOptions(env: Pick<Env, 'FACET_EGRESS_APPS'>): { facetEgressApps?: ReadonlySet<string> | 'all' } {
  const selection = facetEgressApps(env.FACET_EGRESS_APPS);
  if (selection.state === 'refused' && !facetEgressRefusalLogged) {
    facetEgressRefusalLogged = true;
    console.warn(`No pushed app's scope facets reach the egress gate. FACET_EGRESS_APPS: ${selection.reason}`);
  }
  return selection.state === 'selected' ? { facetEgressApps: selection.apps } : {};
}

/** D-91: the apps a team's own list of outside hosts can hold for, while the fence is on; none while it is off. */
export function gatedFenceOptions(env: Pick<Env, 'GATED_FENCE' | 'FACET_EGRESS_APPS' | 'EGRESS_GATE_SERVICE'>): { gatedFence?: { apps: ReadonlySet<string> | 'all' } } {
  const { facetEgressApps: apps } = facetEgressUploadOptions(env);
  return env.GATED_FENCE === 'on' && apps && egressGateUploadOptions(env).egressGate ? { gatedFence: { apps } } : {};
}

const supervisorSignedRefusalLogged = new Set<string>();

/** #3466: the apps whose supervisors verify a signed call themselves, per path; a refused setting names none, once logged. */
function supervisorSignedUploadOptions(
  env: Pick<Env, 'SUPERVISOR_SIGNED_RELAY_APPS' | 'SUPERVISOR_SIGNED_PEER_APPS' | 'SUPERVISOR_SIGNED_PLATFORM_APPS' | 'ENVIRONMENT_BROKER_RELAY' | 'WIRE_SIGN'>,
): Pick<Parameters<typeof createWfpUploader>[0], 'supervisorSigned'> {
  const apps: SupervisorSignedApps = {};
  for (const path of SUPERVISOR_SIGNED_PATH_NAMES) {
    const { setting } = SUPERVISOR_SIGNED_PATHS[path];
    const selection = supervisorSignedApps(env[setting]);
    if (selection.state === 'selected') apps[path] = selection.apps;
    if (selection.state === 'refused' && !supervisorSignedRefusalLogged.has(setting)) {
      supervisorSignedRefusalLogged.add(setting);
      console.warn(`No pushed app's scope supervisor verifies its signed calls. ${setting}: ${selection.reason}`);
    }
  }
  return Object.keys(apps).length > 0 ? { supervisorSigned: { apps, environment: supervisorSignedEnvironmentOf(env) } } : {};
}

let brokerDeliveryLakeRefusalLogged = false;

function brokerDeliveryLakeUploadOptions(
  env: Env,
): Pick<NonNullable<ReturnType<typeof wfpUploaderOptionsFor>>, 'brokerDeliveryLakeStream' | 'brokerDeliveryLakeApps'> {
  const readiness = brokerDeliveryLakeReadinessOf(env);
  const selection = brokerDeliveryLakeApps(env.BROKER_DELIVERY_LAKE_APPS);
  const reason =
    readiness.state === 'refused'
      ? `BROKER_DELIVERY_LAKE_STREAM: ${readiness.reason}`
      : selection.state === 'refused'
        ? `BROKER_DELIVERY_LAKE_APPS: ${selection.reason}`
        : undefined;
  if (reason && !brokerDeliveryLakeRefusalLogged) {
    brokerDeliveryLakeRefusalLogged = true;
    console.warn(`No pushed script is given the broker delivery stream. ${reason}`);
  }
  if (readiness.state !== 'ready' || selection.state === 'refused') return {};
  return {
    brokerDeliveryLakeStream: readiness.stream,
    ...(selection.state === 'selected' ? { brokerDeliveryLakeApps: selection.apps } : {}),
  };
}

function brokerDatasetOf(env: Env): string | undefined {
  const readiness = brokerDatasetReadinessOf(env);
  return readiness.state === 'ready' ? readiness.dataset : undefined;
}

function brokerDatasetRefusedOf(env: Env): string | undefined {
  const readiness = brokerDatasetReadinessOf(env);
  return readiness.state === 'refused' ? readiness.reason : undefined;
}

/**
 * Puts a declared scope store's script in place before the vertical (#2210), or moves it to the
 * release a rollout names (#2300). The loader is the API's, over the stored release bytes.
 */
function ensureScopeStoresFor(env: Env) {
  const options = storeEnsurerOptionsOf(env);
  if (!options) return undefined;
  return async (input: { vertical: string; stores: readonly ScopeStoreNeed[]; to?: string; loadRelease: ScopeStoreEnsurerOptions['loadRelease']; approvals: StoreDriverApprovals }) =>
    createScopeStoreEnsurer({ ...(await options()), loadRelease: input.loadRelease, approvals: input.approvals })(input);
}

/** K-67: the store actor keys, newest first, read when an erasure asks; none when unset. Throws on a list it cannot use. */
function storeActorKeysFor(env: Env): () => Promise<readonly string[] | undefined> {
  return async () => (env.STORE_ACTOR_KEYS?.trim() ? storeActorKeysFrom(env.STORE_ACTOR_KEYS) : undefined);
}

/** What every store script upload is built with, the key lists read when an upload runs. */
function storeEnsurerOptionsOf(env: Env) {
  const accountId = env.CF_ACCOUNT_ID;
  const apiToken = env.CF_API_TOKEN;
  if (!apiToken || !accountId) return undefined;
  return async () => {
    let keys;
    try {
      keys = scopeStorePublicKeysFrom({
        caller: env.STORE_CALLER_PUBLIC_KEYS ?? '',
        platform: env.STORE_PLATFORM_PUBLIC_KEYS ?? '',
      });
    } catch (e) {
      throw new ControlPlaneError(503, `a scope store is declared and the store public keys are not usable: ${(e as Error).message}`);
    }
    return {
      accountId,
      namespace: dispatchNamespaceOf(env),
      apiToken,
      callerPublicKeys: keys.caller,
      platformPublicKeys: keys.platform,
      // D-70 (#4596): a new store script runs its driver in a loaded isolate. Off unless set to `on`.
      ...(env.STORE_LOADED_ISOLATES === 'on' ? { loadedIsolates: true } : {}),
    };
  };
}

/**
 * A store driver's release flow (#2300): the bytes in `STORE_RELEASES`, the driver's canary script
 * uploaded like a vertical's, and the canary's reserved calls signed as every platform call is.
 * Absent until the bucket, the upload credentials and the platform key are all configured.
 */
function storeReleasesFor(env: Env) {
  const bucket = env.STORE_RELEASES;
  const options = storeEnsurerOptionsOf(env);
  const dispatch = platformStoreDispatchFor(env);
  if (!bucket || !options || !dispatch) return undefined;
  return {
    bytes: {
      get: async (key: string) => {
        const object = await bucket.get(key);
        return object ? new Uint8Array(await object.arrayBuffer()) : undefined;
      },
      head: async (key: string) => {
        const object = await bucket.head(key);
        return object ? { size: object.size } : undefined;
      },
      open: async (key: string) => {
        const object = await bucket.get(key);
        return object ? { size: object.size, body: object.body } : undefined;
      },
      put: async (key: string, bytes: Uint8Array) => {
        await bucket.put(key, bytes);
      },
    },
    ensureCanary: async ({ loadRelease, approvals, ...input }: StoreCanaryTarget & { loadRelease: ScopeStoreEnsurerOptions['loadRelease']; approvals: StoreDriverApprovals }) =>
      createStoreCanaryEnsurer({ ...(await options()), loadRelease, approvals })(input),
    // D-70, part 3: the same switch keeps the supervised canary, which a guarded revoke then reads too.
    ...(env.STORE_LOADED_ISOLATES === 'on' ? { loadedCanaries: true } : {}),
    readScriptRelease: async (scriptName: string) => readStoreScriptSettings(await options(), scriptName),
    // #2309: what every store script is built from now; the fleet rebuild converges on it.
    fingerprint: async () => storePlatformFingerprint(await options()),
    ...settleOf(env),
    callCanary: (target: { scriptName: string; objectName: string }, operation: ReservedStoreOperation, input?: unknown) =>
      callPlatformScopeStoreAt(dispatch, target, operation, input),
  };
}
/**
 * #2614: where an outside connector's release bytes are kept, behind `OUTSIDE_CONNECTOR_RELEASES=on`:
 * the store-release bucket, whose keys a release's never meet (`outsideConnectorReleaseKey`). Off, or
 * no bucket, none, and the routes answer 501.
 */
function outsideConnectorReleasesFor(
  env: Env,
): { bytes: OutsideConnectorReleaseBytes; deploy?: OutsideConnectorScriptUploader; namespace?: OutsideConnectorNamespace } | undefined {
  const bucket = env.STORE_RELEASES;
  if (env.OUTSIDE_CONNECTOR_RELEASES !== 'on' || !bucket) return undefined;
  // RFC Q1: a release's script goes up only to a namespace named for outside connectors, never the verticals'.
  const namespace = env.OUTSIDE_CONNECTOR_NAMESPACE;
  const deploy =
    namespace && env.CF_API_TOKEN && env.CF_ACCOUNT_ID && namespace !== dispatchNamespaceOf(env)
      ? createOutsideConnectorScriptUploader({ accountId: env.CF_ACCOUNT_ID, namespace, apiToken: env.CF_API_TOKEN })
      : undefined;
  return {
    // The binding is used only beside the namespace scripts are put up in, so a call reaches what was deployed.
    ...(deploy ? { deploy, ...(env.OUTSIDE_CONNECTORS ? { namespace: env.OUTSIDE_CONNECTORS } : {}) } : {}),
    bytes: {
      get: async (key: string) => {
        const object = await bucket.get(key);
        return object ? new Uint8Array(await object.arrayBuffer()) : undefined;
      },
      put: async (key: string, bytes: Uint8Array) => {
        await bucket.put(key, bytes);
      },
    },
  };
}

/** The outside connectors' namespace, for the reads by script name; with no CF token its scripts cannot be listed. */
function outsideConnectorScriptsOf(env: Env, name: string): EnvironmentNamespace {
  const { CF_ACCOUNT_ID: accountId, CF_API_TOKEN: apiToken } = env;
  return { name, ...(accountId && apiToken ? { listScripts: () => listAllDispatchScripts({ accountId, apiToken, namespace: name, fetch: globalFetch }) } : {}) };
}

/**
 * #2614 (outside-connectors.md §3): the drain's handler for a routed event of an outside connector, a
 * provider no registration compiles in: delivered through the release its connection selects, stamped on
 * the delivery. None without releases deployed to their namespace, so such an intent settles as before,
 * an unknown kind; none for a compiled provider, whose kind a registration answers or leaves undrainable.
 */
function outsideDispatchFor(env: Env, host: ScopeHost, kind: string): PlatformRequestHandler | undefined {
  if (!kind.startsWith(CONNECTOR_DISPATCH_KIND_PREFIX)) return undefined;
  const provider = kind.slice(CONNECTOR_DISPATCH_KIND_PREFIX.length);
  if (isVerticalConnectorProvider(provider) || !outsideConnectorProvider.safeParse(provider).success) return undefined;
  if (CONNECTORS.some((c) => c.provider === provider)) return undefined;
  // Releases not read while their bucket is bound: the event waits for them, and is not settled as an unknown kind.
  if (outsideConnectorReleasesStopped(env)) {
    return stoppedOutsideHandler(kind, provider, (ctx) =>
      host.admin.listConnections(SWEEP_ACTOR, { tenantId: ctx.tenantId, vertical: ctx.vertical, provider, ownerScopeId: null }),
    );
  }
  const releases = outsideConnectorReleasesFor(env);
  const namespace = releases?.namespace;
  if (!releases || !namespace) return undefined;
  return outsideConnectorDispatchHandler(provider, {
    host,
    actor: SWEEP_ACTOR,
    bytes: releases.bytes,
    transport: (target) => outsideConnectorWorkerTransport(namespace, target),
  });
}

/**
 * #2614 (outside-connectors.md §3, §5): what binding and polling an outside connection reads, or none
 * when the connection runs no release, its provider is compiled in, or releases are not deployed to
 * their namespace. Such a connection is then bound and swept by nothing, as before.
 */
function outsideRunDepsFor(env: Env, host: ScopeHost, actor: PlatformActorId, connection: Connection): OutsideConnectorRunDeps | undefined {
  if (!connection.releaseDigest || isVerticalConnectorProvider(connection.provider)) return undefined;
  if (CONNECTORS.some((c) => c.provider === connection.provider)) return undefined;
  const releases = outsideConnectorReleasesFor(env);
  const namespace = releases?.namespace;
  if (!releases || !namespace) return undefined;
  return {
    host,
    actor,
    bytes: releases.bytes,
    transport: (target) => outsideConnectorWorkerTransport(namespace, target),
    now: () => new Date().toISOString(),
  };
}

/**
 * The `binderFor` every connection-landings read takes: a vertical-defined provider's binder
 * (`verticalConnectorBinderFor`), else an outside connection's, through the release it runs. One
 * function, so the sweep and the relay doors cannot disagree on which connections are found bound.
 */
function connectionBinderFor(env: Env, host: CloudflareScopeHost, actor: PlatformActorId): (connection: Connection) => ConnectionBinder | undefined {
  const vertical = verticalConnectorBinderFor(env, host, actor, sourceUploadEndingFor(env, host));
  return (connection) => {
    const own = vertical(connection);
    if (own) return own;
    const deps = outsideRunDepsFor(env, host, actor, connection);
    return deps ? outsideConnectorBinder(deps) : undefined;
  };
}

/** #2614: the upsert relay's `outsideRelease` on a vertical's doors, when this control plane keeps releases. */
function outsideReleaseOptionFor(env: Env): { outsideRelease?: OutsideConnectorReleaseOf } {
  const releases = outsideConnectorReleasesFor(env);
  if (!releases) return {};
  const host = hostFor(env);
  return {
    outsideRelease: outsideConnectorReleaseOf({
      admin: host.admin,
      actor: CONNECTION_RELAY_ACTOR,
      bytes: releases.bytes,
      compiled: (provider) => !!connectionInspectorsFor(env)[provider],
    }),
  };
}

/** `STORE_REBUILD_SETTLE_MINUTES` as the rebuild's settle window, or nothing for the default. */
function settleOf(env: Env): { settleMs?: number } {
  const minutes = parseNonNegativeInteger(env.STORE_REBUILD_SETTLE_MINUTES);
  return minutes === undefined ? {} : { settleMs: minutes * 60_000 };
}

/**
 * One scheduled pass of the store scripts' rebuild (#2309), when this control plane uploads store
 * scripts and keeps releases. Logs what it did; a pass with nothing to do logs nothing.
 */
async function rebuildStoreScripts(env: Env, admin: HostAdmin): Promise<void> {
  const flow = storeReleasesFor(env);
  const ensure = ensureScopeStoresFor(env);
  const subrequests = parseNonNegativeInteger(env.STORE_REBUILD_SUBREQUESTS) ?? STORE_REBUILD_PASS_SUBREQUESTS;
  if (!flow || !ensure || subrequests === 0) return;
  const passes = await runStoreFleetRebuild({
    admin,
    actor: SWEEP_ACTOR,
    drivers: STORE_DRIVERS,
    fingerprint: await flow.fingerprint(),
    bytes: flow.bytes,
    ensure,
    ensureCanary: flow.ensureCanary,
    budget: storeRebuildBudget(subrequests),
    reverify: 'when-due',
    ...settleOf(env),
  });
  const active = passes.filter((p) => p.outcome !== 'current');
  if (active.length > 0) {
    console.log('store-rebuild', active.map(({ rebuild, ...pass }) => ({ ...pass, failures: rebuild?.failures.length ?? 0 })));
  }
}

/** One scheduled pass of the archive-script retention, in the mode ARCHIVE_SCRIPT_RETENTION names. */
async function pruneArchiveScriptsPass(env: Env, admin: HostAdmin): Promise<void> {
  const mode = env.ARCHIVE_SCRIPT_RETENTION === 'report' || env.ARCHIVE_SCRIPT_RETENTION === 'delete' ? env.ARCHIVE_SCRIPT_RETENTION : null;
  const deleteScript = deleteVerticalScriptFor(env);
  const readBindings = readScriptBindingsFor(env);
  if (!mode || !deleteScript || !readBindings) return;
  const now = Date.now();
  const pass = await pruneArchiveScripts({ admin, actor: SWEEP_ACTOR, deleteScript, readBindings, now }, { mode, rotation: Math.floor(now / 900_000) });
  if (pass.candidates || pass.unread || pass.failed.length || pass.held.length || pass.skipped.length) {
    console.log(JSON.stringify({ message: `archive-script-retention ${pass.mode}`, substrat: 'archive-script-retention', mode: pass.mode, visited: pass.visited, candidates: pass.candidates, unread: pass.unread,
      deleted: pass.deleted.length, failed: pass.failed, held: pass.held, skipped: pass.skipped, subrequests: pass.subrequests }));
  }
}

/** One scheduled pass of the store-script retention (D-70, option 1), in the mode STORE_SCRIPT_RETENTION names. */
async function pruneStoreScriptsPass(env: Env, admin: HostAdmin): Promise<void> {
  const mode = storeScriptRetentionMode(env.STORE_SCRIPT_RETENTION);
  const deleteScript = deleteVerticalScriptFor(env);
  const readBindings = readScriptBindingsFor(env);
  if (!mode || !deleteScript || !readBindings) return;
  const now = Date.now();
  const pass = await pruneStoreScripts({
    admin,
    actor: SWEEP_ACTOR,
    drivers: STORE_DRIVERS,
    listScripts: () => listDispatchScripts({ accountId: env.CF_ACCOUNT_ID!, apiToken: env.CF_API_TOKEN!, namespace: dispatchNamespaceOf(env), fetch: globalFetch }),
    deleteScript,
    readBindings,
    backups: env.SCOPE_BACKUPS ? createR2BackupStore(env.SCOPE_BACKUPS) : undefined,
    now,
  }, { mode, rotation: Math.floor(now / 900_000) });
  if (pass.scripts) {
    console.log(JSON.stringify({ message: `store-script-retention ${pass.mode}`, substrat: 'store-script-retention', mode: pass.mode, scripts: pass.scripts, judged: pass.judged, kept: pass.kept,
      quiet: pass.quiet, candidates: pass.candidates, deleted: pass.deleted, busy: pass.busy, failed: pass.failed }));
  }
}

/** The list of base domains a PLATFORM hostname is minted under (#305), read once (#973). */
function platformBaseDomains(env: Env): string[] {
  return parsePlatformBaseDomains(env.PLATFORM_BASE_DOMAINS);
}

/** The Cloudflare-for-SaaS custom-hostname provisioner, when a SaaS zone is configured (#305). */
function provisionHostnameFor(env: Env): CustomHostnameProvisioner | undefined {
  if (!env.CF_API_TOKEN || !env.CF_SAAS_ZONE_ID) return undefined;
  return createCustomHostnameProvisioner({
    zoneId: env.CF_SAAS_ZONE_ID,
    apiToken: env.CF_API_TOKEN,
    // Where a tenant points DNS — the SaaS fallback ingress. Defaults to
    // `cname.<first base domain>`, the record production publishes and wrangler.jsonc
    // documents, so a standard deployment needs no extra var (#973).
    routingTarget: saasRoutingTargetOf(env),
    // `http` DCV (default) needs only the routing CNAME and validates at CF's edge; `txt`
    // opts into the two-record flow. Anything but an explicit `txt` means `http`.
    sslMethod: env.CF_SAAS_SSL_METHOD === 'txt' ? 'txt' : 'http',
  });
}

/**
 * The coordinates the console turns into Cloudflare dashboard links: the account every
 * script/database/bucket belongs to, and the namespace a `servingRef` or `deploymentRef`
 * names a script in. Needs no token — unlike every other Cloudflare seam here, nothing is
 * called; the descriptor is handed to the browser, so it deliberately reads only
 * `CF_ACCOUNT_ID` and never `CF_API_TOKEN`. Absent account ⇒ undefined ⇒ no links.
 */
function platformRuntimeFor(env: Env): PlatformRuntime | undefined {
  if (!env.CF_ACCOUNT_ID) return undefined;
  return {
    provider: 'cloudflare',
    accountId: env.CF_ACCOUNT_ID,
    dispatchNamespace: dispatchNamespaceOf(env),
  };
}

/**
 * The Tier-2 lake's query engine (#1334). All three of the account, the read-only token and
 * the bucket, or nothing — and nothing is what keeps `GET …/lake/events` answering 501.
 */
/** K-68: the registry's staff reads that cross tenants, where the deployment binds `DIRECTORY_REGISTRY`. */
function directoryRegistryFor(env: Env) {
  const reads = durableRegistryReads(env);
  return reads ? { directoryRegistry: reads, ...fleetListsFor(env) } : {};
}

/**
 * K-68 step 3f, part B3: `DIRECTORY_FLEET_LISTS=registry` makes the staff fleet lists that name no app read
 * the registry's summary. Unset or `copy` leave them on the copy; anything else is a typo, and the worker refuses to start on it.
 */
function fleetListsFor(env: Env): { fleetListsFrom?: 'registry' } {
  const value = env.DIRECTORY_FLEET_LISTS;
  if (value === undefined || value === '' || value === 'copy') return {};
  if (value === 'registry') return { fleetListsFrom: 'registry' };
  throw new Error(`DIRECTORY_FLEET_LISTS must be 'copy' or 'registry', not ${JSON.stringify(value)}`);
}

/** K-68 step 3f, part B3: `DIRECTORY_CONNECTION_LIST`, the fleet connection list's source. A typo refuses to start. */
function connectionListFor(env: Env): { connectionListFrom?: 'compare' | 'lake'; fleetConnectionsCompare?: FleetConnectionsComparer } {
  const value = env.DIRECTORY_CONNECTION_LIST;
  if (value === undefined || value === '' || value === 'off' || value === 'copy') return {};
  if (value === 'compare') return { connectionListFrom: 'compare', fleetConnectionsCompare: FLEET_CONNECTIONS_COMPARER };
  if (value === 'lake') return { connectionListFrom: 'lake' };
  throw new Error(`DIRECTORY_CONNECTION_LIST must be 'off', 'compare' or 'lake', not ${JSON.stringify(value)}`);
}

/** One per isolate: the plane builds its API per request, and the comparisons are bounded per isolate. */
const FLEET_CONNECTIONS_COMPARER = fleetConnectionsComparer();

function lakeQueryFor(env: Env): LakeQueryEngine | undefined {
  if (!env.CF_ACCOUNT_ID || !env.R2_SQL_TOKEN || !env.LAKE_BUCKET) return undefined;
  return createR2SqlEngine({ accountId: env.CF_ACCOUNT_ID, bucket: env.LAKE_BUCKET, token: env.R2_SQL_TOKEN });
}

/**
 * Resolves a script's Durable Object namespaces to their dashboard ids, so the console can
 * link a scope to the exact namespace its DO lives in rather than the account-wide list.
 * Same credential slot as the WfP uploader (Workers scripts read); absent ⇒ the route 501s
 * and the console keeps the list-level link.
 */
function doNamespacesFor(env: Env): DoNamespaceReader | undefined {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return undefined;
  return createCfDoNamespaceReader({ accountId: env.CF_ACCOUNT_ID, apiToken: env.CF_API_TOKEN });
}

/** Reads a pushed script's modules back from the namespace (#286) — the archive
 *  script is the bundle store the in-place serve at promote reads from. */
function fetchVerticalModulesFor(env: Env) {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return undefined;
  return createWfpModulesFetcher({
    accountId: env.CF_ACCOUNT_ID,
    namespace: dispatchNamespaceOf(env),
    apiToken: env.CF_API_TOKEN,
  });
}

/** #4107: the preview create's pass-box application restore, wherever the platform's CF credential is held. */
function restorePassApplicationFor(env: Env): ((script: string) => Promise<'created' | 'present' | 'none'>) | undefined {
  const options = wfpUploaderOptionsFor(env);
  return options ? (script) => restorePassBoxApplication(options, script) : undefined;
}

/**
 * Deletes one script from the namespace, past a guard: a named environment's own (D-83, #3530), an
 * archive script the retention let go (`archiveScriptDeleteRefusal`), or a push's upload no version names.
 */
function deleteVerticalScriptFor(env: Env) {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return undefined;
  return createWfpScriptDeleter({
    accountId: env.CF_ACCOUNT_ID,
    namespace: dispatchNamespaceOf(env),
    apiToken: env.CF_API_TOKEN,
  });
}

/** Reads what one script of the namespace binds now, for the retentions above to judge the classes it declares. */
function readScriptBindingsFor(env: Env) {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return undefined;
  return createWfpScriptBindingsReader({ accountId: env.CF_ACCOUNT_ID, namespace: dispatchNamespaceOf(env), apiToken: env.CF_API_TOKEN });
}

/**
 * Reads a pushed script's STATIC ASSET bytes back through the dispatch fabric (#578) —
 * the asset twin of `fetchVerticalModulesFor`, for the serve-in-place at promote: the
 * asset store dedupes per script, so the stable serving script cannot ride dedupe on
 * bytes the push uploaded to the version's archive script. There is no read-back API for
 * assets the way `/content` gives back modules, but none is needed: assets are served by
 * the runtime's edge without invoking the worker, so a plain dispatch fetch of the path
 * returns the bytes (which the serve then verifies against their content-address).
 * Redirects are followed by hand — `html_handling` may answer `/index.html` with a
 * redirect to `/` — against the same script, never off it.
 */
function fetchVerticalAssetFor(env: Env): FetchVerticalAssetFn | undefined {
  const dispatch = env.DISPATCH;
  if (!dispatch) return undefined;
  return async (deploymentRef, asset) => {
    const fetcher = dispatch.get(deploymentRef);
    let url = new URL(asset.path, 'https://asset-recovery.invalid');
    for (let hop = 0; hop < 3; hop++) {
      const res = await fetcher.fetch(url.toString(), { redirect: 'manual' });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel();
        if (!location) return undefined;
        url = new URL(location, url);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        return undefined;
      }
      return new Uint8Array(await res.arrayBuffer());
    }
    return undefined;
  };
}

/**
 * Cloudflare-native observability reads for the console's fleet view
 * (design/observability.md §4.1). Same credential slot as the WfP uploader; the token
 * additionally needs Account Analytics read + Workers Observability read, or the
 * proxied queries fail with a Cloudflare auth error rather than 501.
 */
function observabilityFor(env: Env) {
  const options = observabilityOptionsFor(env);
  return options ? createCfObservabilityReader(options) : undefined;
}

/** What the observability reader is built with, or undefined without the platform's CF credential. */
export function observabilityOptionsFor(env: Env): CfObservabilityOptions | undefined {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return undefined;
  return {
    accountId: env.CF_ACCOUNT_ID,
    apiToken: env.CF_API_TOKEN,
    // The staff counts over every app's lines are this environment's. Never defaulted: `dispatchNamespaceOf` throws.
    namespaces: [dispatchNamespaceOf(env), ...(env.OUTSIDE_CONNECTOR_NAMESPACE ? [env.OUTSIDE_CONNECTOR_NAMESPACE] : [])],
    // #1877: each closed block of an app's script is counted once and kept here.
    ...(env.OBS_CACHE ? { cubeStore: durableCubeStore(env.OBS_CACHE) } : {}),
    // Per-environment and never defaulted — see `ROUTER_ANALYTICS_DATASET`. Absent ⇒ the
    // reader exposes no `tenantMetrics` and the route 501s, which is the honest answer;
    // the alternative was TEST quietly charting production's traffic as a tenant's own.
    routerDataset: env.ROUTER_ANALYTICS_DATASET,
    // #1904: from when the request histogram and facets read the router's datapoints.
    ...(env.REQUESTS_FROM_ROUTER_SINCE ? { requestsFromRouterSince: env.REQUESTS_FROM_ROUTER_SINCE } : {}),
    // #1691: the same never-defaulted rule for the connector-call dataset.
    connectorCallsDataset: env.CONNECTOR_ANALYTICS_DATASET,
    // D-86: the egress worker's dataset, for a team's public reads. Same never-defaulted rule.
    ...(env.EGRESS_ANALYTICS_DATASET?.trim() ? { egressDataset: env.EGRESS_ANALYTICS_DATASET.trim() } : {}),
    // K-69 (#3540): the scope-work dataset the uploader binds on each app's script, read for what a
    // fixed cadence costs each tenant (`GET /meters/scope-work`). Same never-defaulted rule.
    ...(env.SCOPE_WORK_DATASET?.trim() ? { scopeWorkDataset: env.SCOPE_WORK_DATASET.trim() } : {}),
    // #3628: the broker's points, for a trace's deliveries. Same never-defaulted rule.
    ...(brokerDatasetOf(env) ? { brokerTelemetryDataset: brokerDatasetOf(env) } : {}),
  };
}

/**
 * #2501: the daily request rollup's reader — one closed UTC day of the router's Analytics Engine
 * datapoints, counted per (tenant, vertical, scope), for the scheduled pass to keep in the
 * directory before the datapoints age out. The same credential and the same never-defaulted
 * dataset as `observabilityFor`'s tenant grain: absent any of them, the pass runs no rollup,
 * which is the honest answer for TEST reading production's traffic as much as for self-host.
 */
export function requestRollupFor(
  env: Pick<Env, 'CF_API_TOKEN' | 'CF_ACCOUNT_ID' | 'ROUTER_ANALYTICS_DATASET'>,
): RequestRollupSweepOptions | undefined {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID || !env.ROUTER_ANALYTICS_DATASET) return undefined;
  return {
    read: createRouterRequestDayReader({
      accountId: env.CF_ACCOUNT_ID,
      apiToken: env.CF_API_TOKEN,
      routerDataset: env.ROUTER_ANALYTICS_DATASET,
    }),
  };
}

/**
 * #1054: Cloudflare's AI Gateway and Workers AI analytics for one day, read with the platform's
 * account token (it needs Account Analytics Read, which the observability reads already use).
 * Absent the token or the account, there is nothing to reconcile against.
 */
export function modelCostReaderFor(env: Pick<Env, 'CF_API_TOKEN' | 'CF_ACCOUNT_ID'>): ModelCostReader | undefined {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return undefined;
  return createCfModelCostReader({ accountId: env.CF_ACCOUNT_ID, apiToken: env.CF_API_TOKEN, fetch: globalFetch });
}

/**
 * D-88's serving ceiling (#3186), as every writer of a team's usage runs it: the API's own routes,
 * the drain's model-usage lines, the dev model relay and the cost rollup. The month is read as the
 * allowance route reads it, so the margin and the zero-rated reviews are the API's own.
 */
export function servingCeilingOptionsFor(
  env: Pick<Env, 'BILLING_SERVING_CEILING' | 'BILLING_SERVING_CEILING_USD' | 'BILLING_ALLOWANCE_PAUSE' | 'BILLING_NOTICES'> & { MODEL_MARGIN_PERCENT?: string },
): ServingCeilingApiOptions {
  const usd = env.BILLING_SERVING_CEILING_USD?.trim();
  const notices = env.BILLING_NOTICES;
  return {
    ...(notices ? { servingNotify: async (notice: ServingNotice) => { await notices.notify(notice); } } : {}),
    ...(env.MODEL_MARGIN_PERCENT ? { modelMarginPercent: Number(env.MODEL_MARGIN_PERCENT) } : {}),
    reviewUsage: { scope: REVIEW_SENTINEL_SCOPE, zeroRated: REVIEWS_ZERO_RATED },
    ...(env.BILLING_SERVING_CEILING === 'on' ? { billingServingCeiling: 'on' as const } : {}),
    ...(env.BILLING_ALLOWANCE_PAUSE === 'on' ? { billingAllowancePause: 'on' as const } : {}),
    ...(usd && /^\d{1,9}(\.\d{1,2})?$/.test(usd) && Number(usd) > 0 ? { billingServingCeilingUsd: usd } : {}),
  };
}

/**
 * #3316: the daily Cloudflare cost rollup's reader, or undefined when the environment has not opted
 * in (`CLOUDFLARE_COST_ROLLUP=on`) or holds no Cloudflare credential. #3358: with
 * `OBSERVABILITY_VOLUME_ROLLUP=on` it reads observability volume too.
 */
export function cloudflareCostsFor(
  env: Pick<Env, 'CF_API_TOKEN' | 'CF_ACCOUNT_ID' | 'CLOUDFLARE_COST_ROLLUP' | 'OBSERVABILITY_VOLUME_ROLLUP' | 'DISPATCH_NAMESPACE'>,
  /**
   * The catalog the script count is taken from. With it, every day carries the scripts the platform's
   * own directory holds live (`wfp_catalog_script_days`), and the rollup runs without a Cloudflare
   * credential too: a day then holds the catalog's count alone and stays unread (`catalogOnly`).
   */
  catalog?: { admin: HostAdmin; actor: PlatformActorId },
): CostRollupSweepOptions | undefined {
  if (env.CLOUDFLARE_COST_ROLLUP !== 'on') return undefined;
  const credentialed = Boolean(env.CF_API_TOKEN && env.CF_ACCOUNT_ID);
  if (!credentialed && !catalog) return undefined;
  const cloudflare = credentialed
    ? createCloudflareUsageDayReader({
        accountId: env.CF_ACCOUNT_ID!,
        apiToken: env.CF_API_TOKEN!,
        observabilityVolume: env.OBSERVABILITY_VOLUME_ROLLUP === 'on',
        // The namespace the deploys go to, when one is named: its scripts are counted into each day.
        ...(env.DISPATCH_NAMESPACE ? { dispatchNamespace: env.DISPATCH_NAMESPACE } : {}),
      })
    : null;
  const catalogScripts = catalog ? createCatalogScriptReader(catalog) : null;
  // The catalog's count alone, holding no analytics. A catalog that could not be read fails the day:
  // it is asked again, not kept without its count.
  const count = catalogScripts
    ? async (day: string): Promise<CloudflareUsageDay> => {
        const scripts = await catalogScripts(day);
        if (scripts === null) throw new Error('the catalog scripts could not be read');
        return { day, workers: [], doInvocations: [], doObjects: [], namespaces: [], catalogScripts: scripts };
      }
    : null;
  // Without a credential a day holds no analytics: the catalog's count is all of it.
  if (!cloudflare) return { catalogOnly: true, read: count! };
  // #3316: R2 alone, for a read day whose R2 is not read yet.
  if (!count) return { read: cloudflare, readR2: cloudflare.r2 };
  return {
    count,
    readR2: cloudflare.r2,
    read: async (day) => {
      const usage = await cloudflare(day);
      return { ...usage, catalogScripts: (await count(day)).catalogScripts! };
    },
  };
}

/**
 * #3316: the scope-object phase's reader: the object ids the script the DIRECTORY names as holding
 * the scope's data derives for it (`/internal/scope-object-id`), never a script the deployment
 * ladder falls back to, whose namespace would derive another object's id. Undefined without script
 * dispatch: nothing else can reach a vertical's namespace.
 */
export function scopeObjectsFor(
  resolveRef: ((deploymentRef: string, on: ClientScope | null) => Promise<Pick<VerticalClient, 'scopeObjectIds'> | undefined>) | undefined,
): ScopeObjectsSweepOptions | undefined {
  if (!resolveRef) return undefined;
  return {
    read: async (target) => {
      const client = await resolveRef(target.script, { tenantId: target.tenantId, id: target.scopeId });
      if (!client) throw new Error(`no deployment resolves for script ${target.script}`);
      return client.scopeObjectIds(target.scopeId);
    },
  };
}

/**
 * #3316: what the pass's log line says about the scope-object phase and the cost rollup, or null
 * when neither did anything worth a line. A cost day's standing failure is mailed once and named
 * here on every pass it lasts, as the request rollup's is.
 */
export function cloudflareCostsLogOf(
  objects: ScopeObjectsSweepReport | null | undefined,
  costs: CostRollupSweepReport | null | undefined,
): {
  scopeObjects?: ScopeObjectsSweepReport;
  costs?: { read: number; recorded: number; failing?: FailingRun; r2?: NonNullable<CostRollupSweepReport['r2']> };
} | null {
  const objectsActive = objects != null && objects.asked > 0;
  // #3316: an R2 re-read that read a day or failed is named on every pass it lasts, so a refused R2 query shows.
  const r2 = costs?.r2 && (costs.r2.read > 0 || costs.r2.failed > 0) ? costs.r2 : undefined;
  const costsActive = costs != null && (costs.read > 0 || costs.failed > 0 || costs.streak !== null || r2 !== undefined);
  if (!objectsActive && !costsActive) return null;
  return {
    ...(objectsActive ? { scopeObjects: objects } : {}),
    ...(costsActive ? { costs: { read: costs.read, recorded: costs.recorded, ...(costs.streak ? { failing: costs.streak } : {}), ...(r2 ? { r2 } : {}) } } : {}),
  };
}

/**
 * #2501: what the pass's log line says about the request rollup, or null when it did nothing
 * worth a line. A standing failure is mailed once, when its run begins (the phase keeps repeats
 * out of `report.errors`), so this line is where it stays visible on every pass it lasts, the
 * passes between its hourly retries included: the run's error, when it began, and how many
 * attempts it holds.
 */
export function requestRollupLogOf(rollup: RequestRollupSweepReport | null | undefined): {
  read: number;
  recorded: number;
  failing?: FailingRun;
  saturatedDays?: string[];
} | null {
  if (!rollup || (rollup.read === 0 && rollup.failed === 0 && rollup.saturated === 0 && rollup.streak === null)) return null;
  return {
    read: rollup.read,
    recorded: rollup.recorded,
    ...(rollup.streak ? { failing: rollup.streak } : {}),
    ...(rollup.saturatedDays.length > 0 ? { saturatedDays: rollup.saturatedDays } : {}),
  };
}

/**
 * #2501: what the pass's log line says about the daily meter snapshot, or null when it did nothing
 * worth a line. The pass that takes the day's snapshot says so, with the tenants it met. A failing
 * run is mailed once, when it begins (the phase keeps repeats out of `report.errors`), and every
 * pass of a day not yet taken makes an attempt, so this line names the run on every pass it lasts.
 */
export function meterSnapshotLogOf(snapshot: MeterSnapshotSweepReport | null | undefined): {
  day: string | null;
  tenants?: number;
  failing?: FailingRun;
} | null {
  if (!snapshot || (!snapshot.taken && snapshot.streak === null)) return null;
  return {
    day: snapshot.day,
    ...(snapshot.taken ? { tenants: snapshot.tenants } : {}),
    ...(snapshot.streak ? { failing: snapshot.streak } : {}),
  };
}

/**
 * #3313: what the pass's log line says about the daily stale-scopes report, or null when it did
 * nothing worth a line: the pass that takes the day's report, with its counts, and every pass of a
 * failing run.
 */
export function staleScopesLogOf(stale: StaleScopeSweepReport | null | undefined): {
  day: string | null;
  findings?: Record<string, number>;
  opened?: number;
  resolved?: number;
  idleJudged?: boolean;
  failing?: FailingRun;
} | null {
  if (!stale || (!stale.taken && stale.streak === null)) return null;
  return {
    day: stale.day,
    ...(stale.taken && stale.findings
      ? { findings: stale.findings, opened: stale.opened, resolved: stale.resolved, idleJudged: stale.idleJudged }
      : {}),
    ...(stale.streak ? { failing: stale.streak } : {}),
  };
}

/**
 * Resolve a pushed vertical for provisioning: slug → its `prod` channel version →
 * `env.DISPATCH.get(deploymentRef)` (orchestration.md §5.4). The mirror of the router's
 * verticalFor. Absent DISPATCH or PLATFORM_SECRET ⇒ no vertical is reached.
 */
function resolveVerticalFor(
  env: Env,
): ((slug: string, actor: PlatformActorId, on: ClientScope | null) => Promise<VerticalClient | undefined>) | undefined {
  const dispatch = env.DISPATCH;
  const secret = env.PLATFORM_SECRET;
  if (!dispatch || !secret) return undefined;
  return async (slug, actor, on) => {
    const host = hostFor(env);
    // A vertical serving in place (#286) provisions into its stable serving script —
    // that's where a new scope's data DO must be born, or the router (which resolves
    // scopes to the serving script) would serve empty storage.
    // Only an app that is not registered has none to name (a bare slug is asked again under its tenant's prefix). A read
    // that failed is thrown: the version below is another script, and what it says of a scope is not that scope's.
    const serving = await host.admin.verticalServing(actor, slug).catch((e: unknown) => {
      if (errorCodeOf(e) === 'not_found') return null;
      throw e;
    });
    if (serving) return verticalClientAt(env, dispatch, serving.ref, secret, on);
    const prod = (await host.admin.listChannels(actor, slug)).find((c) => c.channel === 'prod');
    if (!prod) return undefined;
    const version = await host.admin.getVersion(actor, prod.versionId, slug);
    if (!version?.deploymentRef) return undefined;
    return verticalClientAt(env, dispatch, version.deploymentRef, secret, on);
  };
}

/**
 * The client for the deployment the namespace knows as `ref`. RFC wire-signing step 2: while the
 * control plane's `WIRE_SIGN` is on, every call carries a `call` envelope for that same `ref`,
 * beside the legacy header; off, which is the default, the client is exactly what it was. Every
 * call the control plane makes to a deployment is made through a client from here. `on` is the scope it
 * was resolved for: what a call leaves out of its tenant and scope is signed for that one.
 */
function verticalClientAt(env: Env, dispatch: DispatchNamespace, ref: string, secret: string, on: ClientScope | null): VerticalClient {
  const fetcher = dispatch.get(ref);
  // K-58 step 7: to a script of an app `WIRE_LEGACY_WITHHOLD` names, and only one whose record holds a
  // platform value of its own, a call goes on the envelope alone, without the shared platform credential.
  const withhold = legacyWithholdOf(env.WIRE_LEGACY_WITHHOLD);
  const fetch = platformSignedFetch(
    {
      sign: env.WIRE_SIGN,
      key: env.WIRE_PLATFORM_KEY,
      ...(withhold
        ? {
            withhold: async () => {
              const holder = await ownValuesHolderAt(deploymentValuesFor(env), ref);
              return holder !== undefined && wireLegacyWithheldFor(env.WIRE_LEGACY_WITHHOLD, holder.vertical).withhold;
            },
          }
        : {}),
    },
    ref,
    fetcher.fetch.bind(fetcher),
    on,
  );
  return new VerticalClient({ fetch, platformSecret: secret, scriptRef: ref });
}

/** The names of every script in the namespace `DISPATCH` is bound to (`DISPATCH_NAMESPACE` is stated to match it). */
function namespaceScriptsFor(env: Env): ListNamespaceScriptsFn | undefined {
  const { CF_ACCOUNT_ID: accountId, CF_API_TOKEN: apiToken, DISPATCH_NAMESPACE: namespace } = env;
  if (!accountId || !apiToken || !namespace) return undefined;
  return () => listAllDispatchScripts({ accountId, apiToken, namespace, fetch: globalFetch });
}

/** Resolve a vertical by a KNOWN dispatch script name (#286) — scopes on the stable
 *  serving script are reached directly; no channel or version lookup can disagree. */
function resolveVerticalRefFor(
  env: Env,
): ((deploymentRef: string, on: ClientScope | null) => Promise<VerticalClient | undefined>) | undefined {
  const dispatch = env.DISPATCH;
  const secret = env.PLATFORM_SECRET;
  if (!dispatch || !secret) return undefined;
  return async (deploymentRef, on) => verticalClientAt(env, dispatch, deploymentRef, secret, on);
}

/**
 * Resolve a pushed vertical at a SPECIFIC version: slug + versionId → that version's
 * `deploymentRef` → `env.DISPATCH.get(...)`. The introspection path uses this to reach a
 * scope's BOUND version's deployment — the one that actually holds its data DO and that
 * the router serves it from — rather than the `prod` channel (which diverges once an
 * installed app lags prod, and each version is a separate WfP script + DO namespace).
 */
function resolveVerticalVersionFor(
  env: Env,
): ((slug: string, versionId: string, actor: PlatformActorId, on: ClientScope | null) => Promise<VerticalClient | undefined>) | undefined {
  const dispatch = env.DISPATCH;
  const secret = env.PLATFORM_SECRET;
  if (!dispatch || !secret) return undefined;
  return async (slug, versionId, actor, on) => {
    const host = hostFor(env);
    const version = await host.admin.getVersion(actor, versionId, slug);
    if (!version?.deploymentRef) return undefined;
    return verticalClientAt(env, dispatch, version.deploymentRef, secret, on);
  };
}

/**
 * The serving declaration a vertical-defined provider's connection is granted from — the version a
 * candidate probe runs (scope `null`), whichever scope the upsert came through.
 */
function servingConnectorDeclaration(env: Env, actor: PlatformActorId): VerticalConnectorDeclarationOf {
  return (provider, { tenantId, vertical }) =>
    resolveVerticalConnectorTarget(verticalConnectorReadsOf(hostFor(env), actor), { tenantId, vertical, scopeId: null, provider });
}

/**
 * #4315 (source-item-presign.md §11 Q3, Q4): the options of the one door to a bound folder's mode, read or
 * read-write, read the way the upload relay reads it, or `undefined` unless SOURCE_ITEM_UPLOAD=on.
 * The dashboard's door and the credential form's question both take these. A switch to read, once written, ends the folder's open uploads (§5.8, §20), keeping one the
 * storage refused for the alarm to retry.
 */
function sourceBindingModesFor(env: Env, actor: PlatformActorId): SourceBindingModeOptions | undefined {
  if (env.SOURCE_ITEM_UPLOAD !== 'on') return undefined;
  return {
    uploader: verticalConnectorUploader(verticalConnectorDepsFor(env, hostFor(env), actor)),
    now: () => Date.now(),
    abortOpenUploads: (connection, scopeId) =>
      endSourceUploadsBefore(env, hostFor(env), { tenantId: connection.tenantId, connectionId: connection.id, scopeId, keep: true }),
    // #4315 (rfc §25): the serving version's declaration, read once for the connection (no scope named).
    takesUploads: (connection) => connectionTakesUploads(verticalConnectorReadsOf(hostFor(env), actor), connection),
  };
}

/** #4806: who reads and renews an app-defined connector's OAuth token: the platform, never a person. */
const CONNECTOR_OAUTH_ACTOR = platformActorId.parse('01JZ00000000000000000000CB');

/**
 * #4806: what a round's mint takes for an app-defined provider, while the switch is on and this control
 * plane knows its own public origin: the platform's start there, for a provider the app's serving version
 * declares `oauth` for.
 */
function appOAuthMintOptionFor(env: Env): { appOAuth?: NonNullable<Parameters<typeof relayConnectUrl>[3]['appOAuth']> } {
  if (!appConnectorOAuthOn(env) || !env.PLATFORM_CP_URL) return {};
  return {
    appOAuth: {
      startUrl: `${env.PLATFORM_CP_URL.replace(/\/+$/, '')}${CONNECTOR_OAUTH_START_PATH}`,
      declares: async (provider, { tenantId, vertical }) => {
        const found = await resolveVerticalConnectorTarget(verticalConnectorReadsOf(hostFor(env), CONNECTOR_OAUTH_ACTOR), { tenantId, vertical, scopeId: null, provider });
        return !('refused' in found) && found.declaration.oauth !== undefined;
      },
    },
  };
}

/**
 * #4806: the consent round's dependencies. The credential is stored by the upsert relay's core, as the
 * platform's credential form stores a typed one (probe, then seal), keyed on the account the connector's
 * probe names, so one person's round rotates that person's connection and never another's.
 */
function connectorOAuthRoundDepsFor(env: Env, waitUntil: (p: Promise<unknown>) => void): ConnectorOAuthCompleteDeps {
  const host = hostFor(env);
  const clients = connectorOAuthClientsOf(env.APP_CONNECTOR_OAUTH_CLIENTS);
  const upsert = connectionUpsertOptionsFor(env, waitUntil, true);
  return {
    connectState: connectStateKeysOf(env),
    publicOrigin: env.PLATFORM_CP_URL,
    verticalOf: async (t, s) => (await host.admin.getScopeRecord(CONNECTOR_OAUTH_ACTOR, t, s))?.vertical ?? null,
    declarationOf: (provider, { tenantId, vertical }) =>
      resolveVerticalConnectorTarget(verticalConnectorReadsOf(host, CONNECTOR_OAUTH_ACTOR), { tenantId, vertical, scopeId: null, provider }),
    client: (vertical, provider) => connectorOAuthClientIn(clients, vertical, provider),
    now: () => Date.now(),
    fetch: (request) => fetch(request),
    store: async ({ renews, ...input }) => {
      const result = await relayConnectionUpsert(host, CONNECTION_RELAY_ACTOR, input, {
        ...upsert,
        accountFromProbe: (provider) => provider === input.provider || upsert.accountFromProbe?.(provider) === true,
        // #5269: the round's half of a connection that also takes a webhook; the signing secret is kept.
        oauthRound: true,
        ...(renews !== undefined ? { renews } : {}),
      });
      return { account: result.probe?.accountRef ?? null };
    },
    log: (line) => console.log(JSON.stringify(line)),
  };
}

/** #4806: the resolver's renewal of a due OAuth token, while the switch is on. */
function connectorOAuthRefreshFor(env: Env, host: ReturnType<typeof hostFor>): Pick<CredentialResolverDeps, 'refresh'> {
  if (!appConnectorOAuthOn(env)) return {};
  const clients = connectorOAuthClientsOf(env.APP_CONNECTOR_OAUTH_CLIENTS);
  return {
    refresh: (input) =>
      refreshConnectorOAuth(
        {
          admin: host.admin,
          actor: CONNECTOR_OAUTH_ACTOR,
          reopen: async () => {
            const row = (await host.admin.listConnections(CONNECTOR_OAUTH_ACTOR, { tenantId: input.tenantId, vertical: input.vertical, provider: input.provider })).find((c) => c.id === input.connectionId);
            if (!row) return undefined;
            const open = await host.admin.openConnection(input.tenantId, input.vertical, input.provider, row.externalAccountRef ?? undefined, row.ownerScopeId ?? undefined);
            return open?.id === input.connectionId ? (open.secret as Record<string, string>) : undefined;
          },
          client: (vertical, provider) => connectorOAuthClientIn(clients, vertical, provider),
          fetch: (request) => fetch(request),
          now: () => Date.now(),
          log: (line) => console.log(JSON.stringify(line)),
        },
        input,
      ),
  };
}

/** The persona issuer's one object (#3108). */
const personaIssuerOf = (env: Env) => env.PERSONA_ISSUER!.get(env.PERSONA_ISSUER!.idFromName('persona-issuer'));

/**
 * The seeded preview a persona issuer request names, when it is one: an ACTIVE clean-room
 * preview (#3108). A fork, an install, or a preview gone or replaced is nothing the issuer serves.
 */
async function seededPreview(env: Env, tenantId: TenantId, scopeId: ScopeId): Promise<Scope | null> {
  const record = await hostFor(env).admin.getScopeRecord(PERSONA_ISSUER_ACTOR, tenantId, scopeId);
  return record && record.kind === 'preview' && record.status === 'active' && !record.forkedFrom ? record : null;
}

/** The seam preview create mints a seeded preview's client through (#3108), when the issuer is deployed. */
function personaIssuerSeam(env: Env): PersonaIssuerSeam | undefined {
  const origin = env.PLATFORM_CP_URL;
  if (!env.PERSONA_ISSUER || !origin) return undefined;
  return {
    client: async ({ tenantId, previewScopeId, redirectUri }) => ({
      issuer: personaIssuerUrl(origin, previewScopeId),
      clientId: previewScopeId,
      clientSecret: await personaIssuerOf(env).register(previewScopeId, tenantId, redirectUri),
    }),
  };
}

// The actor a connected vertical acts as when it registers (a service, not staff).
const SERVICE_ACTOR = platformActorId.parse('01JZ00000000000000000000SV');
// The actor the persona issuer reads the directory as (#3108): a preview's record, its version.
const PERSONA_ISSUER_ACTOR = platformActorId.parse('01JZ00000000000000000000PN');
// The actor the scheduled sweep runs as (a machine pass, not staff): its directory
// reads land in the access log and its reaps in the admin log under this id. Shared with the
// parity reading, which files the batched pass's receipts by it (K-69).
const SWEEP_ACTOR = PLATFORM_SWEEP_ACTOR;
/** Verticals whose scopes' objects live in a namespace of their own, which the pass does not reach. */
const SWEPT_ELSEWHERE: readonly string[] = ['dashboard'];
/**
 * #4806: one per isolate, at module scope because the app is built per request. Each source is held to a
 * per-minute limit at each connection, and an id the directory did not know is answered from memory,
 * before anything is read or asked.
 */
const WEBHOOK_ADMISSION = new WebhookAdmission();

/** #4806: the address a connection's provider calls, or null while it, or this deployment, takes no webhook. */
async function webhookAddressFor(env: Env, host: CloudflareScopeHost, actor: PlatformActorId, id: ConnectionId): Promise<string | null> {
  const boxKey = secretBoxKeyOf(env);
  if (env.CONNECTOR_WEBHOOKS !== 'on' || !boxKey || !env.PLATFORM_CP_URL) return null;
  return connectorWebhookAddress(verticalConnectorDepsFor(env, host, actor), { boxKey, origin: env.PLATFORM_CP_URL }, id);
}
// The actor the connection relay effects as (connections.md §3.5.2). Distinct from the
// sweep so the admin log reads honestly: a `createConnection` under this id was a tenant
// admin's relayed act (the principal is in the row's `createdBy`/`rotatedBy`), not staff.
const CONNECTION_RELAY_ACTOR = platformActorId.parse('01JZ00000000000000000000CR');
// The actor the credential resolver reads the directory and registry as (Track D, #3476): its
// reads land in the access log under this id, apart from the connector calls it mirrors.
const CREDENTIAL_RESOLVER_ACTOR = platformActorId.parse('01JZ00000000000000000000CJ');
// The actor a connector script's nonce consume reads the directory as (connector-scripts.md §5.2).
const CONNECTOR_NONCE_ACTOR = platformActorId.parse('01JZ00000000000000000000CN');
// The actor a script-side lake writer's seals run as (K-74): the subject-key reads land in the access
// log under this id, apart from the drain's own seals.
const LAKE_SEALER_ACTOR = platformActorId.parse('01JZ00000000000000000000WR');

/**
 * The relay cores the drain runs for a relay write a vertical asked for by writing (#3374 (d)(1)).
 * The caller is proven: the drain read the row out of the scope it names, a stronger proof than the
 * egress hop gives the relay. The actors are the relays' own, so the admin log reads the same either way.
 */
function relayWriteIntentDepsFor(env: Env, host: CloudflareScopeHost): RelayWriteIntentDeps {
  const landings = {
    read: (slug: string, versionId: string) => host.versionConnectionLandings(slug, versionId),
    binders: connectionBindersFor(env),
    binderFor: connectionBinderFor(env, host, CONNECTION_RELAY_ACTOR),
  };
  return {
    bind: (input) => (input.entity ? relayConnectionEntityBind : relayConnectionBind)(host, CONNECTION_RELAY_ACTOR, input, { proven: true, landings }),
    unbind: (input) => relayConnectionUnbind(host, CONNECTION_RELAY_ACTOR, input, { proven: true, landings }),
    revoke: (input) => relayConnectionRevoke(host, CONNECTION_RELAY_ACTOR, input, { proven: true, landings }),
    revokeLink: (input) => relayConnectLinkRevoke(host, CONNECTION_RELAY_ACTOR, input),
    mailIn: async ({ tenantId, scopeId, action, createdBy, allowlist }) => {
      const book = mailInAddressBook(host, tenantId);
      const deps = mailInAddressDeps(env, host);
      if (action === 'revoke') {
        await revokeMailInAddress(book, deps, { scopeId });
        return null;
      }
      const act = action === 'request' ? requestMailInAddress : rotateMailInAddress;
      return act(book, deps, { scopeId, createdBy, ...(allowlist ? { allowlist } : {}) });
    },
    currentMailIn: ({ tenantId, scopeId }) => mailInAddressOf(mailInAddressBook(host, tenantId), scopeId),
  };
}
/**
 * The options the upsert relay's core (`relayConnectionUpsert`) runs with, on every door into it
 * that a vertical asks through: the relay route, and the platform's credential form (#3476). `proven`
 * is whether the caller was established as the scope it names; the form's is, because it read the
 * request out of that scope's own journal.
 */
function connectionUpsertOptionsFor(
  env: Env,
  waitUntil: (p: Promise<unknown>) => void,
  proven: boolean,
): NonNullable<Parameters<typeof relayConnectionUpsert>[3]> {
  return {
    // A vertical-defined provider's candidate is probed by its vertical's own code.
    probeCandidate: (provider, secret, context) => {
      const inspector =
        connectionInspectorsFor(env)[provider] ??
        (isVerticalConnectorProvider(provider)
          ? verticalConnectorInspector(verticalConnectorDepsFor(env, hostFor(env), CONNECTION_RELAY_ACTOR), provider, context)
          : undefined);
      return Promise.resolve(inspector?.probeCandidate?.(secret));
    },
    // #2100: the provider's own half of the credential (a generated keypair).
    prepareCandidate: (provider) => connectionInspectorsFor(env)[provider]?.prepareCandidate,
    prepareOffline: (provider) => connectionInspectorsFor(env)[provider]?.prepareOffline,
    // #3211: a provider keyed on the account its probe names, the same on both doors.
    accountFromProbe: (provider) => connectionInspectorsFor(env)[provider]?.accountFromProbe === true,
    // A vertical-defined provider's standing grants come from its serving declaration.
    declarationOf: servingConnectorDeclaration(env, CONNECTION_RELAY_ACTOR),
    webhookAddress: (id) => webhookAddressFor(env, hostFor(env), CONNECTION_RELAY_ACTOR, id),
    // #2614 (RFC §3): an outside provider's fields and standing grants are its approved release's, on
    // this door as on the tenant's: the same reading, so no door holds a connection to the caller's.
    ...outsideReleaseOptionFor(env),
    // #2732: what a scope's own connection is held to. #3530 step 6: and which providers an
    // environment given connections of its own may hold its own of with no landing (Scrive).
    scopeOwned: {
      proven,
      scopeOwnable,
      environmentOwnable,
      readLandings: (slug, versionId) => hostFor(env).versionConnectionLandings(slug, versionId),
    },
    // #3365: a credential just stored — drain what waited for it, rather than the next sweep.
    // #3530 step 6: and an environment's own connection reaches its scope's deployment now.
    onUpserted: ({ tenantId: t, vertical, provider, ownerScopeId }) =>
      waitUntil(
        Promise.all([
          kickConnectionDrains(env, t, vertical).catch(() => undefined),
          reconcileOwnConnectionScope(env, { tenantId: t, ownerScopeId }),
          armUpsertedConnections(env, { tenantId: t, vertical, provider }),
          endSweepWaits(env, { tenantId: t, vertical, provider }),
        ]),
      ),
  };
}

/**
 * The platform's sender for one app's mail, counted towards the daily quota (#4374, `mail-quota.ts`),
 * and towards that tenant's app's share of it when the mail says whose it is (step C).
 */
function platformMailFor(env: Env, host: CloudflareScopeHost, vertical: string, tenantId?: TenantId): EmailTransport {
  return countedTransport(
    env,
    transportFor(env),
    async () => mailClassOf((await host.admin.listVerticals(SWEEP_ACTOR)).find((v) => v.slug === vertical)),
    tenantId ? { tenantId, app: vertical } : undefined,
  );
}

/**
 * The mint, the re-sign and the mail the drain's `connect-link-send` handler runs (#3374 (b)). The
 * mint is the relay's own core under the relay's actor, so the admin log reads the same either way;
 * the mail is the `send-email` handler's platform sender and capability check.
 */
function connectLinkSendDepsFor(env: Env, host: CloudflareScopeHost): ConnectLinkSendDeps {
  const options = {
    ...(env.PLATFORM_CONNECT_URL ? { connectOrigin: env.PLATFORM_CONNECT_URL } : {}),
    connectState: connectStateKeysOf(env),
    flows: connectFlowsFor(),
  };
  const mail = sendEmailDepsOf({
    host,
    actor: SWEEP_ACTOR,
    transportOf: (vertical, tenantId) => platformMailFor(env, host, vertical, tenantId),
    platformFrom: (name) => senderFor(env, name),
    senders: mailSendersFor(env),
  });
  return {
    mint: (input) => mintConnectLinkUrl(host, CONNECTION_RELAY_ACTOR, input, options),
    resign: (key) => connectLinkUrlOf(host, CONNECTION_RELAY_ACTOR, key, options),
    revoke: (key) => relayConnectLinkRevoke(host, CONNECTION_RELAY_ACTOR, key),
    mayEmail: mail.mayEmail,
    sendAsPlatform: mail.sendAsPlatform,
  };
}

// The actor review intake reads a builder tenant's entitlements as: a subject for the access log,
// not the builder's audited actor.
const REVIEW_ENTITLEMENT_READER = platformActorId.parse('01JZ00000000000000000000RV');

/**
 * A retention window setting (`TENANT_RETENTION_DAYS`, `SCOPE_BACKUP_RETENTION_DAYS`, `ACCESS_LOG_RETENTION_DAYS`) as
 * a count of days, or `undefined` when unset/blank/unreadable so the kernel skips the phase. Whole decimal digits
 * only, and not past what a date holds: a garbled value (`0x1e`, `1e1`, `+5`, `1.0`) must disable the phase, never
 * arm a deletion. `0` is honored for these windows (reap on the first pass), as before. The archived-scope window
 * (`SCOPE_RETENTION_DAYS`) is read by the kernel's `scopeRetentionDays`, where `0` is no window.
 */
function parseRetentionDays(raw: string | undefined): number | undefined {
  return retentionWindowDays(raw);
}

/** A window setting that is set and not readable disables its phase; the log says which, once per pass. */
function windowOf(setting: string, raw: string | undefined, read: (raw: string | undefined) => number | undefined): number | undefined {
  const days = read(raw);
  // A window that reads as none because it is `0` (the archive window's) is a setting, not an unreadable one.
  if (days === undefined && raw !== undefined && raw.trim() !== '' && retentionWindowDays(raw) === undefined) console.warn(JSON.stringify({ retention: 'unreadable-setting', setting }));
  return days;
}

/**
 * `PROVISION_RECONCILE_BATCH` → the sweep's `provisionReconcileBatch` (#1653), or
 * `undefined` for the kernel's default. The same parse as the retention windows, for the
 * same reason: `0` is honored (here, the pause), and anything garbled is the default — a
 * typo must neither stop the rollout nor turn it into an unbounded one.
 */
export function parseReconcileBatch(raw: string | undefined): number | undefined {
  return parseNonNegativeInteger(raw);
}

/**
 * `ORPHAN_ATTACHMENT_SWEEP` → the sweep's mode (#2314), or `undefined` for off. Only the two
 * spellings turn it on. A garbled value is off, never `delete`: the phase deletes tenant bytes, so
 * a typo must not start it, and the warning says why nothing ran.
 */
export function parseOrphanSweepMode(raw: string | undefined): 'dry-run' | 'delete' | undefined {
  const v = raw?.trim();
  if (v === undefined || v === '' || v === 'off') return undefined;
  if (v === 'dry-run' || v === 'delete') return v;
  console.warn(`ORPHAN_ATTACHMENT_SWEEP='${v}' is not off, dry-run or delete; the orphan-attachment sweep is off`);
  return undefined;
}

/**
 * The orphan-attachment phase's options (#2314), or `undefined` when it is off: no mode, or no
 * script dispatch to reach the deployment that serves a scope. Never a fallback to this worker's
 * own host, whose scope namespace holds none of a scope's rows.
 */
export function orphanAttachmentSweepFor(
  env: Pick<Env, 'ORPHAN_ATTACHMENT_SWEEP' | 'ORPHAN_ATTACHMENT_SWEEP_BATCH'>,
  admin: HostAdmin,
  resolveRef: ((ref: string, on: ClientScope | null) => Promise<VerticalClient | undefined>) | undefined,
  /** The slot the cron was due in: a pass that starts late still takes that slot's scopes, not the next one's. */
  scheduledTime?: number,
): OrphanAttachmentSweepOptions | undefined {
  const mode = parseOrphanSweepMode(env.ORPHAN_ATTACHMENT_SWEEP);
  if (!mode || !resolveRef) return undefined;
  const batch = parseNonNegativeInteger(env.ORPHAN_ATTACHMENT_SWEEP_BATCH);
  return {
    mode,
    sweepScopeFn: (t, s, opts) => sweepScopeAttachments({ admin, actor: SWEEP_ACTOR, resolveRef }, t, s, opts),
    ...(batch !== undefined ? { batch } : {}),
    ...(scheduledTime !== undefined && Number.isFinite(scheduledTime) ? { now: () => new Date(scheduledTime).toISOString() } : {}),
  };
}

/** What an orphan-attachment visit came to, for its log line: counts and fixed words only. */
export function orphanVisitLineOf(outcome: OrphanAttachmentOutcome) {
  if ('unsupported' in outcome) return { outcome: 'unsupported' };
  if ('unlicensed' in outcome) return { outcome: 'refused', reason: 'unlicensed' };
  if ('refused' in outcome) return { outcome: 'refused', reason: outcome.reason ?? 'unknown' };
  const r = outcome.swept;
  return {
    // What the deployment did, not what the mode asked for.
    outcome: r.dryRun ? 'dry-run' : 'delete',
    orphans: r.orphans,
    deleted: r.deleted,
    ...(r.bucket === 'none' ? { noStore: true } : {}),
    ...(r.fencedUntil !== undefined ? { fenced: true } : {}),
    ...(r.consumeFailed ? { consumeFailed: true } : {}),
  };
}

function parseNonNegativeInteger(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

/**
 * The connector write-back's platform half (#574): a connector running ON this worker
 * (the sweep, later the ingress) writes into a scope that lives in a vertical's dispatch
 * deployment — this routes `getConnectorScope().invoke` / attachment upload / grant
 * delivery over that vertical's platform-secret-gated `/internal/connector-*` surface,
 * resolved by the same serving-ref → bound-version → prod ladder every other delegated
 * verb uses. Undefined without DISPATCH/PLATFORM_SECRET — a deployment that cannot
 * reach a vertical fails the connector call loudly instead of writing into the CP's
 * own module-less placeholder DO.
 */
function connectorDelegationFor(env: Env): ConnectorDelegation | undefined {
  if (!env.DISPATCH || !env.PLATFORM_SECRET) return undefined;
  const clientFor = async (tenantId: TenantId, scopeId: ScopeId): Promise<VerticalClient> => {
    // A bare directory host (no delegation) — this is a read of our own directory,
    // not a connector call; constructed per invocation like every other host here.
    const directory = directoryHostFor(env);
    const rec = await directory.admin.getScopeRecord(SWEEP_ACTOR, tenantId, scopeId);
    if (!rec?.vertical) {
      throw new Error(`scope ${scopeId} has no app — cannot delegate a connector call`);
    }
    const client = await resolveVerticalForScopeFor(env)(rec);
    if (!client) {
      throw new Error(
        `no deployment serving scope ${scopeId} (app '${rec.vertical}') — cannot deliver the connector call`,
      );
    }
    return client;
  };
  return {
    grants: async (a) =>
      (await clientFor(a.tenantId, a.scopeId)).connectorGrants(a),
    invoke: async (a) =>
      (await clientFor(a.tenantId, a.scopeId)).connectorInvoke({
        connectionId: a.connectionId,
        tenantId: a.tenantId,
        scopeId: a.scopeId,
        operation: a.operation,
        input: a.input,
      }),
    uploadAttachment: async (a) => {
      try {
        return await (await clientFor(a.tenantId, a.scopeId)).connectorUploadAttachment({
          connectionId: a.connectionId,
          tenantId: a.tenantId,
          scopeId: a.scopeId,
          ...a.upload,
        });
      } catch (err) {
        // RFC wire-signing §3.6, Q5: a streamed upload stored under a sha256 other than the bytes sent.
        // The delivery fails as it always did; staff also see it, since the guard is what stands in for
        // the body binding the stream's envelope does not carry.
        if (err instanceof StreamedUploadMismatch) {
          const directory = directoryHostFor(env);
          await directory.admin
            .recordOpsFailure({
              actor: SWEEP_ACTOR,
              operation: 'connector.attachment-stream',
              stage: 'integrity',
              tenantId: a.tenantId,
              scopeId: a.scopeId,
              status: err.status,
              code: 'internal',
              message: err.message,
            })
            .catch((recordErr: unknown) => console.error('stream upload mismatch record failed', { attachmentId: err.attachmentId, err: recordErr }));
        }
        throw err;
      }
    },
    // #711: the outbound leg. The vertical rendered the contract; this deployment holds
    // the provider credential but neither the metadata row nor the object, so the bytes
    // come back over the same seam the sealed copy goes out on.
    openAttachment: async (a) =>
      (await clientFor(a.tenantId, a.scopeId)).connectorOpenAttachment({
        connectionId: a.connectionId,
        tenantId: a.tenantId,
        scopeId: a.scopeId,
        attachmentId: a.attachmentId,
        // #726 remedy B: carry the delivery through. The deployment resolves it against
        // its own outbox, so this is a name to check, never a claim to trust.
        eventId: a.eventId,
      }),
    // #2514: the same read, its bytes handed to the connector as they come off the response.
    openAttachmentStream: async (a) =>
      (await clientFor(a.tenantId, a.scopeId)).connectorOpenAttachmentStream({
        connectionId: a.connectionId,
        tenantId: a.tenantId,
        scopeId: a.scopeId,
        attachmentId: a.attachmentId,
        eventId: a.eventId,
      }),
    grant: async (a) => connectorGrantThrough(await clientFor(a.tenantId, a.scopeId), a),
    revoke: async (a) => connectorRevokeThrough(await clientFor(a.tenantId, a.scopeId), a),
  };
}

/**
 * `grant`, over the client of the deployment serving the scope (#574). A grant on one entity (#4857)
 * takes its own route: a deployment built before it answers 404 (or 501), which is refused here as
 * "redeploy the app", having seated nothing. The scope-wide route is never asked to carry an entity,
 * since such a deployment would drop it and seat the key on the whole scope.
 */
export async function connectorGrantThrough(
  client: Pick<VerticalClient, 'connectorGrant' | 'connectorEntityGrant'>,
  a: Parameters<ConnectorDelegation['grant']>[0],
): Promise<void> {
  // The deployment holds the scope to the tenant before it writes.
  const common = { connectionId: a.connectionId, scopeId: a.scopeId, permission: a.permission, expiresAt: a.expiresAt, tenantId: a.tenantId };
  if (!a.entity) return client.connectorGrant(common);
  try {
    await client.connectorEntityGrant({ ...common, entity: a.entity });
  } catch (e) {
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 501)) {
      throw new ControlPlaneError(
        409,
        `app '${a.vertical}' cannot hold a connection's key on one entity until it is redeployed on a newer vertical-host; nothing was granted in the scope`,
      );
    }
    throw e;
  }
}

/**
 * #2732: `grant`'s mirror, over the client of the deployment serving the scope. A deployment built
 * before the route cannot take it, and says so with a 404 (or 501, a host that cannot): that is
 * "this vertical cannot be unbound until it upgrades", so it is `ConnectorRevokeUnsupported`.
 */
export async function connectorRevokeThrough(
  client: Pick<VerticalClient, 'connectorRevoke'>,
  a: Parameters<NonNullable<ConnectorDelegation['revoke']>>[0],
): Promise<boolean> {
  try {
    return await client.connectorRevoke({ connectionId: a.connectionId, scopeId: a.scopeId, permission: a.permission, tenantId: a.tenantId });
  } catch (e) {
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 501)) throw new ConnectorRevokeUnsupported(a.vertical);
    throw e;
  }
}

/**
 * The schedule kill switch's platform half (#1666): `revokeFromSystem` / `restoreToSystem`
 * land on the host below, whose own `SCOPE` namespace is the module-less placeholder — a
 * hosted scope's `system:<module>` grants live in its vertical's dispatch deployment. This
 * is the reach, over the same `/internal/*` seam and serving-ref → bound-version → prod
 * ladder the connector write-back uses. Undefined without DISPATCH/PLATFORM_SECRET, and then
 * the host switches in its own placeholder, finds nothing held, and answers 404 — never a
 * switch reported pulled while the vertical's schedules keep firing.
 */
function systemSwitchDelegationFor(env: Env): SystemSwitchDelegation | undefined {
  if (!env.DISPATCH || !env.PLATFORM_SECRET) return undefined;
  return {
    switch: async (a) => {
      const directory = directoryHostFor(env);
      const rec = await directory.admin.getScopeRecord(SWEEP_ACTOR, a.tenantId, a.scopeId);
      const client = rec?.vertical ? await resolveVerticalForScopeFor(env)(rec) : undefined;
      if (!client) {
        throw new Error(
          `no deployment serving scope ${a.scopeId} (app '${rec?.vertical ?? 'none'}') — ` +
            `cannot switch its schedules ${a.to}`,
        );
      }
      return client.systemSwitch({ scopeId: a.scopeId, moduleId: a.moduleId, to: a.to, tenantHeld: a.tenantHeld, fence: a.fence, tenantId: a.tenantId });
    },
    status: async (a) => {
      const directory = directoryHostFor(env);
      const rec = await directory.admin.getScopeRecord(SWEEP_ACTOR, a.tenantId, a.scopeId);
      const client = rec?.vertical ? await resolveVerticalForScopeFor(env)(rec) : undefined;
      if (!client) {
        throw new Error(
          `no deployment serving scope ${a.scopeId} (app '${rec?.vertical ?? 'none'}') — ` +
            `cannot read its schedule switches`,
        );
      }
      return client.systemGrantsStatus({ scopeId: a.scopeId });
    },
    fenceSupported: (a) => switchFenceOf(env, a, 'its schedule switches'),
  };
}

/**
 * #2045 (Codex r3): the switch fence's preflight, for both kill switches — the same deployment
 * serves both, over the same ladder the switch itself takes.
 */
async function switchFenceOf(env: Env, a: { tenantId: TenantId; scopeId: ScopeId }, what: string): Promise<boolean> {
  const directory = directoryHostFor(env);
  const rec = await directory.admin.getScopeRecord(SWEEP_ACTOR, a.tenantId, a.scopeId);
  const client = rec?.vertical ? await resolveVerticalForScopeFor(env)(rec) : undefined;
  if (!client) {
    throw new Error(
      `no deployment serving scope ${a.scopeId} (app '${rec?.vertical ?? 'none'}') — cannot switch ${what}`,
    );
  }
  return client.switchFence({ scopeId: a.scopeId });
}

/**
 * The lifecycle's platform half (#1713): a scope or tenant transition moves THIS directory, and
 * the deployment serving a hosted scope has none to read, so the host delivers the scope's
 * lifecycle to it after every transition and on the heal sweep. This is the reach, over the same
 * `/internal/*` seam and serving-ref → bound-version → prod ladder the schedule switch uses.
 * Undefined without DISPATCH/PLATFORM_SECRET, and then nothing is delivered: the router still
 * refuses a held scope's requests from the directory (#1730).
 */
function lifecycleDelegationFor(env: Env): LifecycleDelegation | undefined {
  if (!env.DISPATCH || !env.PLATFORM_SECRET) return undefined;
  return lifecycleDelegationOver(
    (t, s) => directoryHostFor(env).admin.getScopeRecord(SWEEP_ACTOR, t, s),
    resolveVerticalForScopeFor(env),
  );
}

/**
 * `lifecycleDelegationFor`'s body over its two reads — the directory's record of the scope and the
 * deployment serving it — so the delivery it sends is testable without a dispatch namespace. The
 * delivery names the tenant the DIRECTORY holds the scope under (#2016), which the deployment holds
 * against the scope's own record.
 */
export function lifecycleDelegationOver(
  scopeRecord: (tenantId: TenantId, scopeId: ScopeId) => Promise<Scope | undefined>,
  clientFor: (scope: Scope) => Promise<Pick<VerticalClient, 'setLifecycle'> | undefined>,
): LifecycleDelegation {
  return {
    deliver: async (a) => {
      const rec = await scopeRecord(a.tenantId, a.scopeId);
      const client = rec?.vertical ? await clientFor(rec) : undefined;
      if (!client) {
        throw new Error(
          `no deployment serving scope ${a.scopeId} (app '${rec?.vertical ?? 'none'}') — ` +
            `cannot deliver its lifecycle`,
        );
      }
      return client.setLifecycle({ scopeId: a.scopeId, lifecycle: a.lifecycle, tenantId: a.tenantId });
    },
  };
}

/**
 * The peer kill switch's platform half (#1706): `revokeFromPeer` / `restoreToPeer` land on
 * the host below, whose own `SCOPE` namespace is the module-less placeholder — a hosted
 * scope's `vertical:<slug>` grants, which decide what another of the tenant's apps may do
 * here, live in its vertical's dispatch deployment. This is the reach, over the same
 * `/internal/*` seam and the same serving-ref → bound-version → prod ladder the schedule
 * switch uses. Undefined without DISPATCH/PLATFORM_SECRET, and then the host refuses a
 * scope served elsewhere outright — never a peer reported cut off while its calls keep
 * being admitted.
 */
function peerSwitchDelegationFor(env: Env): PeerSwitchDelegation | undefined {
  if (!env.DISPATCH || !env.PLATFORM_SECRET) return undefined;
  return {
    switch: async (a) => {
      const directory = directoryHostFor(env);
      const rec = await directory.admin.getScopeRecord(SWEEP_ACTOR, a.tenantId, a.scopeId);
      const client = rec?.vertical ? await resolveVerticalForScopeFor(env)(rec) : undefined;
      if (!client) {
        throw new Error(
          `no deployment serving scope ${a.scopeId} (app '${rec?.vertical ?? 'none'}') — ` +
            `cannot switch peer '${a.vertical}' ${a.to}`,
        );
      }
      return client.peerSwitch({ scopeId: a.scopeId, vertical: a.vertical, to: a.to, tenantHeld: a.tenantHeld, fence: a.fence });
    },
    status: async (a) => {
      const directory = directoryHostFor(env);
      const rec = await directory.admin.getScopeRecord(SWEEP_ACTOR, a.tenantId, a.scopeId);
      const client = rec?.vertical ? await resolveVerticalForScopeFor(env)(rec) : undefined;
      if (!client) {
        throw new Error(
          `no deployment serving scope ${a.scopeId} (app '${rec?.vertical ?? 'none'}') — ` +
            `cannot read which peers may call it`,
        );
      }
      return client.peerGrantsStatus({ scopeId: a.scopeId });
    },
    fenceSupported: (a) => switchFenceOf(env, a, 'its peer switches'),
  };
}

/**
 * The replay lever's reach (#1705 PR 3): a hosted consumer's watermark lives in its vertical's
 * dispatch deployment, so the move is made there, over `/internal/import-cursor` and the same
 * ladder the switches use. Undefined without DISPATCH/PLATFORM_SECRET, and then the host refuses
 * a scope served elsewhere outright, never a replay reported while the watermark stood still.
 */
function importCursorDelegationFor(env: Env): ImportCursorDelegation | undefined {
  if (!env.DISPATCH || !env.PLATFORM_SECRET) return undefined;
  return {
    move: async (a) => {
      const directory = directoryHostFor(env);
      const rec = await directory.admin.getScopeRecord(SWEEP_ACTOR, a.tenantId, a.scopeId);
      const client = rec?.vertical ? await resolveVerticalForScopeFor(env)(rec) : undefined;
      if (!client) {
        throw new Error(
          `no deployment serving scope ${a.scopeId} (app '${rec?.vertical ?? 'none'}') — ` +
            `the watermark was not moved`,
        );
      }
      return client.importCursorMove({ tenantId: a.tenantId, scopeId: a.scopeId, at: a.at });
    },
  };
}

/**
 * The operator's capability revoke, platform half (#1686): `HostAdmin.revokeCapability` lands on
 * the host below, whose own `SCOPE` namespace is the module-less placeholder — a hosted scope's
 * capability directory lives in its vertical's dispatch deployment. This is the reach, over
 * `/internal/capabilities/revoke`, and it finds the deployment with the control-plane API's own
 * ladder (`scopeDeployment`, the #417 prefixed-slug retry included) over the same resolvers the
 * API is given, so a scope whose capabilities the console can list can also be revoked. The
 * other delegations here still climb `resolveVerticalForScopeFor`. Undefined without
 * DISPATCH/PLATFORM_SECRET, and then the host refuses a scope served elsewhere outright, never a
 * leaked link reported revoked while it still opens.
 */
function capabilityDelegationFor(env: Env): CapabilityDelegation | undefined {
  if (!env.DISPATCH || !env.PLATFORM_SECRET) return undefined;
  const ladder = scopeDeploymentLadderFor(env);
  return capabilityDelegationOver(async (actor, scope) => (await scopeDeployment(ladder, actor, scope))?.client);
}

/**
 * Staff's revoke of a per-entity grant, platform half (#4586): the same reach as the capability
 * revoke's, over `/internal/entity-grants/revoke`, found by the same ladder. Undefined without
 * DISPATCH/PLATFORM_SECRET, and then the host refuses a scope served elsewhere `unavailable`.
 */
function entityGrantDelegationFor(env: Env): EntityGrantDelegation | undefined {
  if (!env.DISPATCH || !env.PLATFORM_SECRET) return undefined;
  const ladder = scopeDeploymentLadderFor(env);
  return entityGrantDelegationOver(async (actor, scope) => (await scopeDeployment(ladder, actor, scope))?.client);
}

/**
 * K-70: the directory data sets captured wherever the directory lake's stream is bound. In code,
 * not an environment variable, because the binding already says which environment ships (only
 * prod's deploy binds the stream), and a variable here would be one more committed value to change
 * in a PR all the same. The admin log first: small, and the data set whose history the lake serves
 * (`DIRECTORY_LAKE_READS`). The access log since #3326 was decided (K-73): the pass's own reads are
 * one row a pass, so what remains is people's reads, a few rows a pass rather than ~720. Another
 * data set joins in a reviewed PR.
 */
const DIRECTORY_LAKE_CAPTURE_DEFAULT: readonly DirectoryLakeDataset[] = ['admin_log', 'access_log'];

/**
 * K-70: what the pass captures: the code's default, unless `DIRECTORY_LAKE_CAPTURE` overrides it. A
 * value the kernel refuses is logged and read as off rather than thrown: a typo must not stop the
 * whole pass, and off is the safe direction.
 */
function directoryLakeCaptureOf(env: Env): DirectoryLakeDataset[] {
  if (env.DIRECTORY_LAKE_CAPTURE === undefined || env.DIRECTORY_LAKE_CAPTURE.trim() === '') return [...DIRECTORY_LAKE_CAPTURE_DEFAULT];
  try {
    return parseDirectoryLakeCapture(env.DIRECTORY_LAKE_CAPTURE, DIRECTORY_LAKE_CAPTURE_DEFAULT);
  } catch (err) {
    console.error('directory-lake: DIRECTORY_LAKE_CAPTURE refused, capture stays off:', (err as Error).message);
    return [];
  }
}

/**
 * K-70: the prune switch, narrowed to the data sets whose history is read from the lake, and the admin
 * log's own window when its prune is allowed. Off on any doubt. `log` says why each listed data set is
 * not pruned: the pass logs; a request reading the same decision does not.
 */
function directoryLakePruneOf(env: Env, log = true): { prune: DirectoryLakeDataset[]; windows?: DirectoryLakeWindows } {
  let wanted: DirectoryLakeDataset[];
  try {
    wanted = parseDirectoryLakeCapture(env.DIRECTORY_LAKE_PRUNE);
  } catch (err) {
    if (log) console.error('directory-lake: DIRECTORY_LAKE_PRUNE refused, nothing is pruned:', (err as Error).message);
    return { prune: [] };
  }
  const spelledAll = env.DIRECTORY_LAKE_PRUNE?.trim() === 'all';
  let windowDays: number | null = null;
  try {
    windowDays = parseDirectoryLakeAdminWindow(env.DIRECTORY_LAKE_ADMIN_WINDOW_DAYS);
  } catch (err) {
    if (log) console.error('directory-lake: DIRECTORY_LAKE_ADMIN_WINDOW_DAYS refused, the admin log is not pruned:', (err as Error).message);
  }
  const { allowed, refused } = prunableDirectoryDatasets(wanted, directoryLakeReadsOf(env), spelledAll, {
    archive: directoryLakeAdminArchiveOf(env, false),
    windowDays,
  }, parseDirectoryLakeRetention(env.DIRECTORY_LAKE_RETENTION_DAYS));
  if (log) for (const r of refused) console.warn(`directory-lake: not pruning ${r.dataset}: ${r.reason}`);
  return allowed.includes('admin_log') && windowDays !== null ? { prune: allowed, windows: { admin_log: windowDays } } : { prune: allowed };
}

/** K-70: the history-read switch, as the capture switch: a value it refuses is logged and read as off. */
function directoryLakeReadsOf(env: Env): DirectoryLakeReadsSetting {
  try {
    return parseDirectoryLakeReads(env.DIRECTORY_LAKE_READS);
  } catch (err) {
    console.error('directory-lake: DIRECTORY_LAKE_READS refused, reads stay off:', (err as Error).message);
    return 'off';
  }
}

/**
 * K-70: the directory outbox's part of the pass's log line, or null when there is nothing to say:
 * capture unchanged, nothing shipped, and no prune result. `capturing` is the switch as it stands,
 * so the line also says which data sets ship.
 */
function directoryLakeLogOf(dl: DirectoryLakeSweepReport | null | undefined): Record<string, unknown> | null {
  if (!dl) return null;
  const changed = dl.capture !== null && (dl.capture.enabled.length > 0 || dl.capture.disabled.length > 0 || dl.capture.rebuilt > 0);
  const pruned = dl.pruned && Object.keys(dl.pruned).length > 0 ? dl.pruned : undefined;
  if (!changed && dl.shipped === 0 && dl.acked === 0 && pruned === undefined && !dl.refused) return null;
  return {
    capturing: dl.capture?.current.map((c) => c.dataset) ?? [],
    ...(changed ? { enabled: dl.capture!.enabled, disabled: dl.capture!.disabled, rebuilt: dl.capture!.rebuilt } : {}),
    shipped: dl.shipped,
    acked: dl.acked,
    ...(dl.refused ? { refused: dl.refused } : {}),
    ...(dl.ref ? { ref: dl.ref } : {}),
    ...(pruned ? { pruned } : {}),
    ...(dl.archive ? { archive: dl.archive } : {}),
  };
}

/** The control-plane API's ladder from a scope to its running deployment, outside a request. */
// A tenant that cannot be read leaves the slug as the scope names it: no app is registered under that one, so it picks no script.
function scopeDeploymentLadderFor(env: Env): ScopeDeploymentLadder {
  return {
    resolveVertical: resolveVerticalFor(env),
    resolveVerticalVersion: resolveVerticalVersionFor(env),
    resolveVerticalRef: resolveVerticalRefFor(env),
    ownerOf: async (actor, slug) =>
      (await hostFor(env).admin.listVerticals(actor)).find((v) => v.slug === slug)?.ownerTenant,
    tenantSlugOf: async (actor, tenantId) =>
      (await hostFor(env).admin.getTenant(actor, tenantId).catch(() => null))?.slug ?? null,
  };
}

/** How this control plane reaches the social relay (#1544), or undefined when it is not wired. */
function socialRelayFor(env: Env): SocialRelayOptions | undefined {
  const binding = env.SOCIAL_RELAY;
  const calls = env.SOCIAL_RELAY_CALLS;
  if (!binding || !env.SOCIAL_RELAY_ORIGIN || !(calls || env.PLATFORM_SECRET)) return undefined;
  return {
    origin: env.SOCIAL_RELAY_ORIGIN,
    fetch: (input, init) => binding.fetch(input, init),
    // Asked, not tried: a registration is answered its secret once, so a write is never sent twice.
    ...(calls
      ? { door: async () => ((await calls.ready().catch(() => false)) === true ? (input: string | URL | Request, init?: RequestInit) => calls.fetch(input, init) : null) }
      : {}),
    ...(env.PLATFORM_SECRET ? { platformSecret: env.PLATFORM_SECRET } : {}),
  };
}

/**
 * The cron sweep's half of the social-relay trigger: a custom domain of an Auth Server install
 * just became active, so register it at the relay. Same reconcile the API runs, reached outside
 * a request through the same deployment ladder.
 */
function relayOnActivatedFor(env: Env): ((row: { tenantId: string; scopeId: string; verticalSlug: string | null }) => Promise<void>) | undefined {
  const relay = socialRelayFor(env);
  if (!relay) return undefined;
  const deps = socialRelayDepsFor(env, relay);
  return async (row) => {
    try {
      const outcome = await reconcileScopeSocialRelay(deps, row.tenantId, row.scopeId);
      console.log('social-relay.reconciled', { scopeId: row.scopeId, trigger: 'hostname-sweep', ...outcome });
    } catch (e) {
      console.error('social-relay.reconcile.failed', {
        scopeId: row.scopeId,
        trigger: 'hostname-sweep',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  };
}

/**
 * What reconciling one install outside a request reads, as the sweep's actor: the directory, the
 * install's verified hostnames and its running deployment. The hostname sweep and the install's
 * own call (`SOCIAL_RELAY_SELF_PATH`) share it.
 */
function socialRelayDepsFor(env: Env, relay: SocialRelayOptions): ScopeReconcileDeps<Scope> {
  const admin = hostFor(env).admin;
  const ladder = scopeDeploymentLadderFor(env);
  return {
    relay,
    getScope: (t, s) => admin.getScopeRecord(SWEEP_ACTOR, tenantId.parse(t), scopeId.parse(s)),
    activeHostnames: async (s) =>
      relayHostnames(await admin.listHostnames(SWEEP_ACTOR, { scopeId: scopeId.parse(s), status: 'active' }), {
        isCustom: (h) => isCustomHostname(h, platformBaseDomains(env)),
        provisioner: provisionHostnameFor(env),
      }),
    deploymentOf: async (scope) => (await scopeDeployment(ladder, SWEEP_ACTOR, scope))?.client,
    delivery: { admin, actor: SWEEP_ACTOR },
  };
}

/**
 * `capabilityDelegationFor`'s body over the deployment ladder, testable without a dispatch
 * namespace. The host hands it the directory's record of where the scope runs, read once; the
 * ladder is climbed as the operator, whose reads the access log then names.
 */
export function capabilityDelegationOver(
  clientFor: (
    actor: PlatformActorId,
    scope: ClientScope & Parameters<CapabilityDelegation['revoke']>[0]['served'],
  ) => Promise<Pick<VerticalClient, 'revokeCapability'> | undefined>,
): CapabilityDelegation {
  return {
    revoke: async (a) => {
      const client = await clientFor(a.actor, { tenantId: a.tenantId, id: a.scopeId, ...a.served });
      // Nothing was sent, so the answer is one that proves nothing changed (501, as an
      // undelegated verb's): audited `refused`, never left `unknown`.
      if (!client) {
        throw new ControlPlaneError(
          501,
          `no deployment serving scope ${a.scopeId} (app '${a.served.vertical}') — ` +
            `capability ${a.capabilityId} was not revoked`,
        );
      }
      return client.revokeCapability({ scopeId: a.scopeId, capabilityId: a.capabilityId, actor: a.actor }, a.tenantId);
    },
  };
}

/**
 * `entityGrantDelegationFor`'s body over the deployment ladder, testable without a dispatch namespace.
 * No deployment found means nothing was sent: a 501, which the host audits `refused` and answers
 * `unavailable`.
 */
export function entityGrantDelegationOver(
  clientFor: (
    actor: PlatformActorId,
    scope: ClientScope & Parameters<EntityGrantDelegation['revoke']>[0]['served'],
  ) => Promise<Pick<VerticalClient, 'revokeEntityGrant'> | undefined>,
): EntityGrantDelegation {
  return {
    revoke: async ({ served, ...a }) => {
      const client = await clientFor(a.actor, { tenantId: a.tenantId, id: a.scopeId, ...served });
      if (!client) {
        throw new ControlPlaneError(
          501,
          `no deployment serving scope ${a.scopeId} (app '${served.vertical}') — the grant was not revoked`,
        );
      }
      return client.revokeEntityGrant(a);
    },
  };
}

/** #4140: the intent drain's cache of the same, for the ledger's `sweep.platform-request` rows. */
const platformRequestNotHeldRecorded = new Set<string>();

/** Where a scope routes, as the drain tells a carry's bind from a scope its deployment lost (#2544). */
const drainRouteKey = (s: Scope): string => `${s.servingRef ?? ''}|${s.verticalVersionId ?? ''}`;

/** #2544: the active scopes the ledger was found to hold a not-held row for; see `fileNotHeld`. */
const eventDrainNotHeldRecorded = new Set<string>();

/** The stale platform requests the ledger was found to hold a row for; see `fileStaleIntents`. */
const staleIntentsFiled: StaleIntentsFiled = new Set<string>();

/**
 * The Tier-2 drain's platform half (#1334): the sweep's `readUndrainedEvents` and
 * `markEventsDrained` land on the host below, whose own `SCOPE` namespace is the
 * module-less placeholder — a hosted scope's outbox lives in its vertical's dispatch
 * deployment. This is the reach, over the same `/internal/*` seam and the same
 * serving-ref → bound-version → prod ladder the connector write-back and the intent
 * drain use. Undefined without DISPATCH/PLATFORM_SECRET, and then the sink is not
 * bound either (below): a deployment that cannot reach a vertical must not run a
 * drain that would read empty placeholders and report the fleet as eventless.
 *
 * A scope whose vertical has no serving deployment throws, and the sweep records it as
 * an `event-drain` error for that scope and moves on — unlike the intent drain, which
 * answers "nothing" for such a scope, because here silence is the failure mode this
 * seam exists to remove.
 */
function eventDrainDelegationFor(env: Env): EventDrainDelegation | undefined {
  if (!env.DISPATCH || !env.PLATFORM_SECRET) return undefined;
  const directory = directoryHostFor(env);
  const resolved = async (tenantId: TenantId, scopeId: ScopeId, vertical: string, known?: Scope): Promise<{ client: VerticalClient; rec: Scope }> => {
    const rec = known ?? (await directory.admin.getScopeRecord(SWEEP_ACTOR, tenantId, scopeId));
    const client = rec ? await resolveVerticalForScopeFor(env)(rec) : undefined;
    if (!rec || !client) {
      throw new Error(`no deployment serving scope ${scopeId} (app '${vertical}') — cannot drain its events`);
    }
    return { client, rec };
  };
  const clientFor = async (tenantId: TenantId, scopeId: ScopeId, vertical: string): Promise<VerticalClient> =>
    (await resolved(tenantId, scopeId, vertical)).client;
  /** What a visit that asked about the scope's settled mail was answered, for the pass's line. */
  const sawMail = (a: { scopeId: ScopeId; vertical: string; storedMail?: StoredMailMode }, answer: SettledMailAnswer | undefined): void => {
    if (a.storedMail) env[PASS_SETTLED_MAIL]?.add(a.scopeId, a.vertical, answer);
  };
  // The pass reads a scope's events and then prunes it, on every pass: the prune uses the deployment
  // that read resolved. The stamp does not: it has to land where the rows are now, or they ship again.
  // A prune at a deployment the scope just left removes only rows the lake already has.
  const readAt = env[PASS_ACCESS_SUMMARY] ? new Map<ScopeId, { client: VerticalClient; rec: Scope }>() : undefined;
  return {
    readUndrained: async (a) => {
      // K-73: a kick's run takes the record its door read. A scope that moved since refuses the read or answers from
      // the copy it left, as it does when it moves between a fresh read of the record and this call.
      const known = stillCarried(env[KICK_CARRIED], Date.now());
      const { client, rec } = await resolved(a.tenantId, a.scopeId, a.vertical, known?.tenantId === a.tenantId && known.id === a.scopeId ? known : undefined);
      // #2544: a deployment that does not hold an active scope is a standing condition, judged here.
      const events = await undrainedOrNotHeld({
        scopeId: a.scopeId,
        read: () => client.undrainedEvents(a.scopeId, a.limit, a.offset),
        record: () => directory.admin.getScopeRecord(SWEEP_ACTOR, a.tenantId, a.scopeId),
        routeAtRead: drainRouteKey(rec),
        routeOf: drainRouteKey,
      });
      readAt?.set(a.scopeId, { client, rec });
      return events;
    },
    markDrained: async (a) =>
      (await clientFor(a.tenantId, a.scopeId, a.vertical)).markEventsDrained(a.scopeId, a.eventIds, a.drainedAt),
    // `countOnly` carried through (#1545): a delegated scope asked for a count must not be
    // reopened by the far end, and the client picks the read-only path from this flag.
    redrain: async (a) =>
      (await clientFor(a.tenantId, a.scopeId, a.vertical)).redrainEvents(a.scopeId, a.drainedBefore, a.countOnly),
    prune: async (a) => {
      const { client, rec } = readAt?.get(a.scopeId) ?? (await resolved(a.tenantId, a.scopeId, a.vertical));
      readAt?.delete(a.scopeId);
      const net = env[PASS_LAKE_NET];
      // K-69 (#3540): the same prune, with the scope's alarm prune judged beside it, for a scope whose
      // lake the broker owns. Every other scope's plain prune forgets an alarm prune it held.
      if (net && lakePassNetSelects(net.net, rec.vertical)) {
        const owned = await passLakeOwned(env, net, rec);
        // #3540 (c): under `on`, a scope whose version carries the push mark is called in its own hour only,
        // and handed its prune there; outside the hour no call, so its alarm's prune is the only one.
        const handOff = owned && net.net.mode === 'on' ? await passLakeHandOff(env, net, rec) : false;
        // The hour recorded is the one the kernel judged `due` by (its `sweptAt`), read off a due scope.
        net.touched = true;
        net.day ??= lakeBehindDayOf(Date.now());
        if (handOff) net.marked.add(a.scopeId);
        if (a.due) net.pruneHour ??= outboxPruneHour(a.scopeId);
        // Outside the hour, a scope that took no hand-over in its own hour today, or whose hour had no pass,
        // gets a plain visit, as does every one where the behind set is full or cannot be read.
        const behind = handOff && !a.due ? lakeBehindVisits(await passLakeBehind(env, net), { scopeId: a.scopeId, hour: outboxPruneHour(a.scopeId) }, Date.now()) : null;
        if (handOff && !a.due && behind === null) {
          net.tally.add({ scopeId: a.scopeId, owned, on: 'skipped' });
          return 0;
        }
        // In its hour, called by the first pass of the hour only: a later pass of the hour leaves it out once that
        // pass took its hand-over, so a resting scope is woken by the lake once a day, not once a pass of its hour.
        if (handOff && a.due && lakeHourTaken(await passLakeBehind(env, net), { scopeId: a.scopeId, hour: outboxPruneHour(a.scopeId) }, Date.now())) {
          net.tally.add({ scopeId: a.scopeId, owned, on: 'hour-taken' });
          return 0;
        }
        if (handOff && a.due) {
          // Behind until it says it took it: a call that throws leaves the scope in today's set too.
          net.behindAdd.add(a.scopeId);
          const taken = await client.takeOutboxPruneHandOff(a.scopeId, { versionId: handOff.versionId, leaseMs: LAKE_PRUNE_HANDOFF_LEASE_MS, ...(a.retentionDays === undefined ? {} : { retentionDays: a.retentionDays }) }, a.drainedBefore, a.limit, a.due, a.storedMail);
          sawMail(a, taken?.settledMail);
          // Taken with a lap open a whole day or more, the alarm's hourly runs do not keep up: the pass's visits keep it for the day.
          // Nor does one visit clear a batch's worth of settled mail (#5709), which only a visit in the hour clears: called by the next pass of it.
          if (taken?.handedOver && !(taken.lapDays !== undefined && taken.lapDays > 0) && !mailLeft(taken.settledMail) && !net.kickLost.has(a.scopeId)) {
            net.behindAdd.delete(a.scopeId);
            net.behindRemove.add(a.scopeId);
          }
          net.tally.add({ scopeId: a.scopeId, owned, on: taken });
          return taken ? withAlarmPruned(taken.pruned, taken.alarmPruned) : null;
        }
        const answer = owned ? await client.pruneDrainedEventsCompared(a.scopeId, a.drainedBefore, a.limit, a.due, a.storedMail) : undefined;
        if (owned) sawMail(a, answer?.settledMail);
        // Caught up: the visit pruned with no error, less than a whole batch, and says no prune lap is open. A short
        // batch alone does not say so: the prune also stops at the rows it examines (`OUTBOX_PRUNE_SCAN`) with its lap
        // open, and this visit took back any hand-over, so nothing but the next visit goes on with it.
        const caughtUp = !!answer && answer.pruned !== null && answer.pruned < a.limit &&
          typeof answer.alarm === 'object' && answer.alarm.lapDays === undefined && !net.kickLost.has(a.scopeId);
        // A scope behind for the day that is caught up leaves the set, so the passes after it leave it to its next hour.
        // A remove wins over an add at the pass's end: the prune is the last step of a scope's try, and a step added
        // after it must not add the scope to the set in the same pass.
        if (behind === 'behind' && caughtUp) net.behindRemove.add(a.scopeId);
        if (behind === 'missed-hour') {
          // Looked at once for its missed hour, recorded when the pass ends, so later passes leave it to its next hour.
          // The visit goes on with an open lap and starts none: a new day's prune starts only in the scope's own hour.
          // One not caught up stays visited for the day; a visit that throws never gets here and is behind through the
          // pass's event-drain errors.
          net.covered.add(outboxPruneHour(a.scopeId));
          if (!caughtUp) net.behindAdd.add(a.scopeId);
        }
        net.tally.add({
          scopeId: a.scopeId,
          owned,
          ...(answer?.alarm === undefined ? {} : { alarm: answer.alarm }),
          ...(behind !== null ? { on: { behind } } : owned && net.net.mode === 'on' ? { on: 'unmarked' as const } : {}),
        });
        if (owned) return answer ? withAlarmPruned(answer.pruned, typeof answer.alarm === 'object' ? answer.alarm.alarmPruned : undefined) : null;
      }
      // A plain visit forgets the scope's alarm prune, so it answers what that alarm deleted: the pass records it.
      const plain = await client.pruneDrainedEventsReporting(a.scopeId, a.drainedBefore, a.limit, a.due, a.storedMail);
      sawMail(a, plain?.settledMail);
      return plain ? withAlarmPruned(plain.pruned, plain.alarmPruned) : null;
    },
    // (c) #3540: after the admin row for what a scope's alarm deleted is written, the scope may forget it.
    acknowledgePruneReport: async (a) => {
      await (await clientFor(a.tenantId, a.scopeId, a.vertical)).acknowledgeOutboxPruneReport(a.scopeId, a.upTo);
    },
  };
}

/** Whether a visit stopped at its limit with settled mail left to clear. Mail only counted (`CLEAR_STORED_MAIL` off) is not left. */
function mailLeft(answer: SettledMailAnswer | undefined): boolean {
  return answer !== undefined && (answer.dueMore || (answer.stored?.mode === 'clear' && answer.stored.more));
}

/** (c) #3540: a prune's count, with what the scope's own alarm deleted under a hand-over when a visit answered it. */
function withAlarmPruned(pruned: number, alarmPruned: OutboxAlarmPruned | undefined): number | { pruned: number; alarmPruned: OutboxAlarmPruned } {
  return alarmPruned === undefined ? pruned : { pruned, alarmPruned };
}

/**
 * What each pushed version imports (#1705 PR 2), kept for the life of this isolate. It is safe
 * across requests because the answers are immutable facts about pushed code. It holds no I/O
 * object (the reason this worker otherwise caches nothing, see `hostFor`), only parsed rows.
 */
const VERSION_IMPORTS = new Map<string, ManifestImports>();

/**
 * D-88's gate (#3186): each team's month, kept by this isolate for `GATE_ALLOWANCE_TTL_MS` so a team's
 * changes do not each read it. Settled figures only, never a read in flight and no I/O object, so it is
 * safe across requests as `VERSION_IMPORTS` is. A stale month is a lower one, so it can only let a change
 * through; the card is read on every change.
 */
const BILLING_GATE_CACHE = gateAllowanceCache();

/**
 * The wire walk's and the readiness report's window counts, kept by this isolate for
 * `WIRE_COUNTS_TTL_MS` so a flip's passes do not each read the window from the log store. Settled counts
 * only, never a read in flight and no I/O object, so it is safe across requests; a failed read is not kept.
 */
const WIRE_COUNTS_CACHE = wireCountsCache();

/**
 * The cross-vertical phase's platform half (#1705 PR 2), for both the scheduled sweep and the
 * router kick (`/internal/drain-scope` with `exports`). Every edge's two scopes live in vertical
 * deployments, so the reach goes over their `/internal` surface, resolved by the same ladder
 * every other delegated verb uses (`hostedCrossVerticalReach`).
 *
 * Undefined without DISPATCH/PLATFORM_SECRET, and then the phase does not run at all. The
 * alternative is the kernel's default reach, which is THIS host's own verbs over the
 * placeholder namespace. Those refuse a hosted scope (`assertServedHere`), so every edge would
 * report `failed` every tick, a fleet of red for a deployment that simply cannot reach a vertical.
 */
function crossVerticalFor(env: Env, host: CloudflareScopeHost): CrossVerticalOptions | undefined {
  if (!env.DISPATCH || !env.PLATFORM_SECRET) return undefined;
  const maxConsumers = parseNonNegativeInteger(env.CROSS_VERTICAL_CONSUMERS_PER_PASS);
  return {
    reach: hostedCrossVerticalReach({
      admin: host.admin,
      actor: SWEEP_ACTOR,
      clientForScope: resolveVerticalForScopeFor(env),
      // The unaudited registry read, cached per isolate: a pushed version's manifest never
      // changes, so a pass over known versions reads nothing and writes no access row.
      readImports: (slug, versionId) => host.versionImports(slug, versionId),
      importsCache: VERSION_IMPORTS,
    }),
    ...(maxConsumers !== undefined ? { maxConsumers } : {}),
  };
}

/**
 * The two per-tenant store clients, minted on the platform's own Cloudflare credential.
 *
 * They are built TOGETHER, in one place, because they are one capability with two
 * substrates: a vertical declares `runtimeNeeds.tenantStores` (D1) and
 * `runtimeNeeds.blobStores` (R2) through the same seam, and the host refuses either the
 * same way when its client is absent. Constructing them apart is exactly how #828
 * happened — the D1 line was written and the R2 twin never was, so `createR2BlobStores`
 * existed, was exported, was covered by tests against an injected fake, and was
 * constructed by nothing. Every declared blob store then refused at provision time on a
 * host that looked fully configured.
 *
 * Absent creds ⇒ both undefined ⇒ the host refuses loudly at the provision call instead
 * of half-provisioning. Exported so the wiring itself is assertable (control-plane.test):
 * "this client is reachable from the deployed worker" is the property that was missing,
 * and it cannot be tested through a route that needs a live Cloudflare account.
 */
export function platformStoreClients(env: Env): {
  tenantStores: ReturnType<typeof createD1TenantStores> | undefined;
  blobStores: ReturnType<typeof createR2BlobStores> | undefined;
} {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return { tenantStores: undefined, blobStores: undefined };
  const creds = { accountId: env.CF_ACCOUNT_ID, apiToken: env.CF_API_TOKEN };
  return {
    // #301: the token additionally needs D1 write.
    tenantStores: createD1TenantStores(creds),
    // #473: and Workers R2 Storage write — minting a bucket is `POST /r2/buckets`,
    // account-level bucket administration, not the bucket-scoped object permission.
    blobStores: createR2BlobStores(creds),
  };
}

/** How a relay reads the scope a proven caller names when it is not the caller's own (#2803). */
function relayScopeLookup(env: Env): RelayScopeLookup {
  return (tenantId, scopeId) => hostFor(env).admin.getScopeRecord(SWEEP_ACTOR, tenantId, scopeId);
}

/**
 * Q10 (#3374 decision (c)): the directory reads behind a per-deployment platform value
 * (`platformCallRefusalFor`). `held` pages the capability records holding values, which the caller
 * reads at most once a minute per isolate; `servingScript` reads the named scope, and its bound
 * version when no `servingRef` names its script. An unknown, inactive or vertical-less scope has none.
 */
const DEPLOYMENT_VALUE_PAGES_MAX = 20;
/**
 * One request's read of the scope its body names, as the sweep actor, made at most once however many
 * steps of the request ask for it: the up-call line's serving script, the admission's check of a
 * per-deployment value, and the drain prompt's own read of the routed scope. Lazy, so a call refused
 * before anything asks for the record reads nothing. Each caller handles a failed read as it did.
 */
export interface RoutedScopeRead {
  named(t: TenantId, s: ScopeId): boolean;
  read(): Promise<Scope | undefined>;
}

/** `RoutedScopeRead` for the scope `named` names, or `undefined` when it names none. */
export function routedScopeReadOf(env: Env, named: { tenantId: unknown; scopeId: unknown }): RoutedScopeRead | undefined {
  const t = tenantId.safeParse(named.tenantId);
  const s = scopeId.safeParse(named.scopeId);
  if (!t.success || !s.success) return undefined;
  let once: Promise<Scope | undefined> | undefined;
  return {
    named: (tenant, scope) => tenant === t.data && scope === s.data,
    read: () => (once ??= hostFor(env).admin.getScopeRecord(SWEEP_ACTOR, t.data, s.data)),
  };
}

/**
 * Row 11 step 1: how often one isolate reports a held set cut at its page cap. Each version script
 * of a named app holds values since the withdrawal reaches them, and no record is pruned, so the set
 * grows with pushes; past the cap admission reads the named scope's script alone (`platformCallAdmissionFor`),
 * which costs a read per unknown value, and that is worth a person's look, once.
 */
const HELD_TRUNCATED_REPORT_MS = 10 * 60_000;
let heldTruncatedReportedAt = -Infinity;
function deploymentValuesFor(env: Env, routed?: RoutedScopeRead): DeploymentValues {
  return {
    held: async () => {
      const admin = hostFor(env).admin;
      const digests = new Map<string, { vertical: string; deploymentRef: string }>();
      if (!admin.listWireAuth) return digests;
      let cursor: string | undefined;
      let complete = false;
      for (let page = 0; page < DEPLOYMENT_VALUE_PAGES_MAX; page++) {
        const rows = await admin.listWireAuth(SWEEP_ACTOR, { reach: { fleet: true }, perDeployment: true, limit: LIST_PAGE_MAX, ...(cursor ? { cursor } : {}) });
        for (const row of rows) {
          const digest = row.record.perDeployment?.platformDigest;
          if (digest) digests.set(digest, { vertical: row.verticalSlug, deploymentRef: row.deploymentRef });
        }
        if (rows.length < LIST_PAGE_MAX) {
          complete = true;
          break;
        }
        cursor = rows.at(-1)!.deploymentRef;
      }
      if (complete) return digests;
      const now = Date.now();
      if (now - heldTruncatedReportedAt >= HELD_TRUNCATED_REPORT_MS) {
        heldTruncatedReportedAt = now;
        const message = `the held per-deployment digests outgrew ${DEPLOYMENT_VALUE_PAGES_MAX * LIST_PAGE_MAX} records; an unknown value now costs a read of the named scope's script`;
        console.error(JSON.stringify({ message: 'deployment-values-truncated', substrat: 'deployment-values-truncated', records: DEPLOYMENT_VALUE_PAGES_MAX * LIST_PAGE_MAX }));
        void admin.recordOpsFailure({ actor: SWEEP_ACTOR, operation: 'relay.deployment-values', stage: 'held-truncated', message }).catch(() => undefined);
      }
      return Object.assign(digests, { truncated: true as const });
    },
    platformDigestOf: async (script) => {
      const admin = hostFor(env).admin;
      if (!admin.listWireAuth) return undefined;
      const [row] = await admin.listWireAuth(SWEEP_ACTOR, { reach: { fleet: true }, verticalSlug: script.vertical, deploymentRef: script.deploymentRef, limit: 1 });
      return row?.deploymentRef === script.deploymentRef ? row.record.perDeployment?.platformDigest : undefined;
    },
    servingScript: async (named) => {
      const t = tenantId.safeParse(named.tenantId);
      const s = scopeId.safeParse(named.scopeId);
      if (!t.success || !s.success) return undefined;
      const admin = hostFor(env).admin;
      const scope = routed?.named(t.data, s.data) ? await routed.read() : await admin.getScopeRecord(SWEEP_ACTOR, t.data, s.data);
      if (!scope || scope.status !== 'active' || !scope.vertical) return undefined;
      const ref = scope.servingRef
        ?? (scope.verticalVersionId ? (await admin.getVersion(SWEEP_ACTOR, scope.verticalVersionId, scope.vertical))?.deploymentRef : undefined);
      return ref ? { vertical: scope.vertical, deploymentRef: ref } : undefined;
    },
  };
}

/**
 * The platform check every credential-gated up-call route makes (`platformCallAdmissionFor`), and the
 * up-call line for a call it lets in, written after the answer (W3, `up-call-line.ts`). Answers the
 * refusal, or `undefined` to go on.
 */
async function upCallRefusal(
  c: Context<{ Bindings: Env }>,
  options: { proofSuffices: boolean },
  named: { tenantId: string; scopeId: string },
  route: RelayRoute,
  /** The request's one read of the named scope's record, where the route reads it too (`RoutedScopeRead`). */
  routed?: RoutedScopeRead,
): Promise<Response | undefined> {
  const values = deploymentValuesFor(c.env, routed);
  const admission = await platformCallAdmissionFor(c.req.raw, c.env, options, named, values);
  if ('refusal' in admission) return admission.refusal;
  const line = writeUpCallLine(c.req.raw, route, admission, named, values);
  try {
    c.executionCtx.waitUntil(line);
  } catch {
    // Served with no execution context (a test calling the handler directly): the line settles alone.
  }
  return undefined;
}

/**
 * The caller check every relay makes (`checkRelayCaller`), and the refusal line for a call it refuses,
 * written after the answer (`up-call-line.ts`): which app the refusal reached, so a refusal the switch
 * should not have made is named rather than only counted.
 */
async function relayCallerFor(c: Context<{ Bindings: Env }>, named: { tenantId: string; scopeId: string }, route: RelayRoute): Promise<RelayCallerVerdict> {
  // The matched route's own name, never the request's text: what `RELAY_REQUIRE_CALLER` names.
  const verdict = await checkRelayCaller(c.req.raw, c.env, named, relayScopeLookup(c.env), route);
  if (verdict.ok) return verdict;
  const line = writeRelayRefusedLine(c.req.raw, route, named, deploymentValuesFor(c.env));
  try {
    c.executionCtx.waitUntil(line);
  } catch {
    // Served with no execution context (a test calling the handler directly): the line settles alone.
  }
  return verdict;
}

/**
 * K-73: the access summary of the scheduled pass this env belongs to. A symbol, so no binding or var
 * can be it. The pass runs on a copy of the worker's env that carries it (`passEnvOf`), and every host
 * built from that copy joins the pass's one access-log row. A request, a kick or a drain object runs
 * on the worker's own env, which has none, so its reads are a row each.
 */
const PASS_ACCESS_SUMMARY = Symbol('pass access summary');

/** The env one scheduled pass runs on: the worker's, and the summary its hosts share. */
export function passEnvOf(env: Env): Env {
  const ns = env.PLATFORM_DRAIN_KICK;
  const keeper = ns
    ? passSummaryKeeper(() => ns.get(ns.idFromName(SCHEDULED_PASS_OBJECT)) as unknown as PassSummaryStore)
    : undefined;
  const lake = passLakeNetOf(env);
  return { ...env, [PASS_ACCESS_SUMMARY]: new AccessSummarySlot(keeper), ...(lake ? { [PASS_LAKE_NET]: lake } : {}), [PASS_SETTLED_MAIL]: new SettledMailTally(storedMailModeOf(env.CLEAR_STORED_MAIL)) };
}

/**
 * K-69 (#3540): one pass's `LAKE_PASS_NET`: its setting, its line, and each version's census verdict and
 * push mark, read once.
 */
interface PassLakeNet {
  net: LakePassNet & { state: 'selected' };
  tally: LakePassNetTally;
  verdicts: Map<string, Promise<BrokerRetirementVerdict>>;
  handOffs: Map<string, Promise<{ versionId: string } | false>>;
  /** #3540 (c), under `on`: today's behind set, read once when first needed, and this pass's changes to it. */
  behind?: Promise<LakeBehindState | 'unreadable'>;
  behindAdd: Set<string>;
  behindRemove: Set<string>;
  /** Scopes whose drain object's kick was lost this pass: nothing shipped, so none of them is caught up. */
  kickLost: Set<string>;
  /** Missed hours whose scopes this pass visited (`missed-hour`), recorded with the set when it ends. */
  covered: Set<number>;
  /** The scopes this pass met that it may leave out (owned, their version marked): only these belong in the set. */
  marked: Set<string>;
  /** The UTC day the prune phase first met a selected scope: `pruneHour` and `covered` are its hours. */
  day?: string;
  /** The UTC hour this pass's prune phase judged `due` by, read off a due scope and recorded in the set when it ends. */
  pruneHour?: number;
  /** Whether the prune phase reached a selected scope at all; without one the set is left as it is. */
  touched?: boolean;
}

/** What this pass's visits answered about settled mail, and whether it clears the stored. A symbol, as `PASS_ACCESS_SUMMARY`. */
const PASS_SETTLED_MAIL = Symbol('pass settled mail');

/** K-73: the scope record a kick's run was carried, for the read of that scope's events. A symbol, as `PASS_ACCESS_SUMMARY`. */
const KICK_CARRIED = Symbol('kick carried record');

/** A symbol, as `PASS_ACCESS_SUMMARY`: only a pass's env carries it, so a request or a kick compares nothing. */
const PASS_LAKE_NET = Symbol('pass lake net');

function passLakeNetOf(env: Env): PassLakeNet | undefined {
  const net = lakePassNetOf(env.LAKE_PASS_NET, env.LAKE_PASS_NET_COMPARED_SINCE);
  if (net.state === 'refused') console.error(JSON.stringify({ substrat: 'lake-pass-net', refused: net.reason }));
  if (net.state === 'selected' && net.onRefused) console.error(JSON.stringify({ substrat: 'lake-pass-net', refused: net.onRefused }));
  return net.state === 'selected'
    ? { net, tally: new LakePassNetTally(net.mode), verdicts: new Map(), handOffs: new Map(), behindAdd: new Set(), behindRemove: new Set(), covered: new Set(), marked: new Set(), kickLost: new Set() }
    : undefined;
}

/** #3540 (c): the scheduled pass's instance, which keeps the behind set; undefined where it is not bound. */
function lakeBehindStoreOf(env: Pick<Env, 'PLATFORM_DRAIN_KICK'>): LakeBehindStore | undefined {
  const ns = env.PLATFORM_DRAIN_KICK;
  return ns ? (ns.get(ns.idFromName(SCHEDULED_PASS_OBJECT)) as unknown as LakeBehindStore) : undefined;
}

/** #3540 (c): today's behind set, read once a pass; one that cannot be read is `unreadable`, so every owned scope is visited. */
function passLakeBehind(env: Env, net: PassLakeNet): Promise<LakeBehindState | 'unreadable'> {
  net.behind ??= (async () => {
    const store = lakeBehindStoreOf(env);
    return store ? await store.readLakeBehind() : ('unreadable' as const);
  })().catch(() => 'unreadable' as const);
  return net.behind;
}

/**
 * #3540 (c): at the end of a pass under `on`, its changes written to the behind set in one call, with the
 * hour its prune phase ran in, and what the line says of the set. A write that fails changes nothing kept:
 * the scopes it would have added then take their next hour, and the hour reads as missed, so its scopes
 * are visited.
 */
async function finishLakeBehind(env: Env, net: PassLakeNet): Promise<{ behindSet?: Record<string, unknown> }> {
  if (net.net.mode !== 'on' || !net.touched) return {};
  const change = { add: [...net.behindAdd], remove: [...net.behindRemove], hour: net.pruneHour ?? -1, covered: [...net.covered], ...(net.day === undefined ? {} : { day: net.day }) };
  try {
    const read = await passLakeBehind(env, net);
    const store = lakeBehindStoreOf(env);
    if (!store) return { behindSet: { unreadable: true, added: change.add.length, removed: change.remove.length } };
    const kept = await store.applyLakeBehind({ ...change, seen: read === 'unreadable' ? -1 : (read.seq ?? 0) });
    return { behindSet: { size: kept.scopes.length, full: kept.full, hours: kept.hours.length, added: change.add.length, removed: change.remove.length } };
  } catch {
    return { behindSet: { unreadable: true, added: change.add.length, removed: change.remove.length } };
  }
}

/**
 * #3540 (c): whether this owned scope's running version carries the push mark that lets the pass hand it
 * its prune, read once per version for the pass; a failed read is no mark, so the scope is compared instead.
 */
async function passLakeHandOff(env: Env, net: PassLakeNet, rec: Scope): Promise<{ versionId: string } | false> {
  const key = verdictKeyOf(rec);
  let handOff = net.handOffs.get(key);
  if (!handOff) {
    handOff = hostFor(env).lakePruneHandOff(rec).catch(() => false as const);
    net.handOffs.set(key, handOff);
  }
  return handOff;
}

/**
 * K-69 (#3540): whether the broker owns this scope's lake, decided without a read per scope: the switch by
 * tenant and app (`deliveryOfScope`, which gives a named environment's scope, whose reach it is not handed,
 * none), and the census verdict of the scope's running version, read once per version for the pass, so a
 * rollback is seen by the next pass. Only a version the census clears (`leaves`) is owned; a failed read is not.
 */
async function passLakeOwned(env: Env, net: PassLakeNet, rec: Scope): Promise<boolean> {
  if (!isPrimaryScope(rec) || deliveryOfScope(env, rec).lake !== true) return false;
  const key = verdictKeyOf(rec);
  let verdict = net.verdicts.get(key);
  if (!verdict) {
    verdict = hostFor(env).brokerRetirementVerdict(rec).catch((): BrokerRetirementVerdict => 'unreadable');
    net.verdicts.set(key, verdict);
    net.tally.versionRead();
  }
  return (await verdict) === 'leaves';
}

const passSummaryOf = (env: Env) => (env[PASS_ACCESS_SUMMARY] ? { accessSummary: env[PASS_ACCESS_SUMMARY] } : {});

/** A host over the directory alone, with no reach into a vertical: what the delegations read scopes through. */
function directoryHostFor(env: Env): CloudflareScopeHost {
  return new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, ...passSummaryOf(env) });
}

/** The coordinator is stateless — rebuilt per request; durable state is in the DOs. */
export function hostFor(env: Env): CloudflareScopeHost {
  const stores = platformStoreClients(env);
  return new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    ...passSummaryOf(env),
    // #4315 (§5.8): abort the open uploads first, as the connection, where uploads are on.
    ...(env.SOURCE_ITEM_UPLOAD === 'on' ? { beforeConnectionsEnd: (ending: ConnectionsEnding, h: ScopeHost) => endSourceUploadsBefore(env, h, ending) } : {}),
    // Per-tenant relational (#301) and blob (#473) stores, on the same platform
    // credential the WfP uploader holds.
    tenantStores: stores.tenantStores,
    blobStores: stores.blobStores,
    // Connections (#574): seal/open credentials coordinator-side, and route connector
    // write-backs to the vertical deployment serving the scope — this worker's own
    // SCOPE namespace is the module-less placeholder and must never receive one.
    secretBox: secretBoxFor(env),
    // #3464: every seal first proves the box holds the directory's key (`BOX_CANARY`, off unset).
    secretBoxCanary: boxCanaryOf(env.BOX_CANARY),
    connectorDelegation: connectorDelegationFor(env),
    // The Tier-2 drain (#1334): read and stamp in the deployment serving the scope, for
    // the same reason as the line above.
    eventDrainDelegation: eventDrainDelegationFor(env),
    // The schedule kill switch (#1666): moved in the deployment serving the scope, for
    // the same reason again — and audited here.
    systemSwitchDelegation: systemSwitchDelegationFor(env),
    // The peer kill switch (#1706): the same seam once more, for the grants that decide
    // what another of the tenant's apps may do in this scope.
    peerSwitchDelegation: peerSwitchDelegationFor(env),
    // The lifecycle (#1713): a suspension reaches the deployment serving the scope, which holds
    // the scope's own timers, retries and background work by it.
    lifecycleDelegation: lifecycleDelegationFor(env),
    // A scope back from a suspension or an archive: its drain object, which leaves a held scope alone, is kicked.
    afterScopeReturns: async (scope) => kickPlatformDrainUnasked(env, scope, ['intents', RETURNED_KICK]),
    // K-69 (#3540): with the tenants' alarms owning it, a failed delivery's retry, and a first
    // delivery after a restore, are made due there.
    ...(tenantOwnsDueWork(env, 'lifecycle') ? { lifecycleRetryOwner: lifecycleRetryOwnerFor(env) } : {}),
    // The replay lever (#1705 PR 3): a hosted consumer's watermark moves where it lives.
    importCursorDelegation: importCursorDelegationFor(env),
    // The operator's capability revoke (#1686): a leaked link is revoked where its row lives.
    capabilityDelegation: capabilityDelegationFor(env),
    entityGrantDelegation: entityGrantDelegationFor(env),
    // #1691: one data point per connector call, beside the health line. Absent binding ⇒
    // the host's no-op default.
    ...(env.CONNECTOR_ANALYTICS
      ? {
          connectorCalls: analyticsEngineConnectorCallRecorder(env.CONNECTOR_ANALYTICS, {
            // Counted by the recorder; said once per request here so a dead dataset is
            // visible in the worker's logs rather than only as a flat chart.
            onDrop: (dropped) => {
              if (dropped === 1) console.warn('connector-calls: Analytics Engine write failed; dropped');
            },
          }),
        }
      : {}),
  });
}

/** Attach per-tenant store D1 bindings to a dispatch script without a redeploy (#301). */
function patchScriptBindingsFor(env: Env) {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return undefined;
  return createWfpBindingsPatcher({
    accountId: env.CF_ACCOUNT_ID,
    namespace: dispatchNamespaceOf(env),
    apiToken: env.CF_API_TOKEN,
  });
}

/** The script-settings endpoint the wire walk writes through (RFC wire-signing follow-on 4). */
function wireSettingsFor(env: Env) {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return undefined;
  return createWfpWireSettingsApi({
    accountId: env.CF_ACCOUNT_ID,
    namespace: dispatchNamespaceOf(env),
    apiToken: env.CF_API_TOKEN,
  });
}

/** D-94: ask a scope's deployment, as the platform, whether a login may build for the scope (`@substrat/studio.builder@1`). */
const askStudioBuilder = (env: Env): StudioBuilderDeps['ask'] => async (scope, operation, input) => {
  const client = await resolveVerticalForScopeFor(env)(scope);
  if (!client) throw new ControlPlaneError(503, `scope ${scope.id} has no deployment bound`);
  return client.answerPlatformContract({
    tenantId: scope.tenantId,
    scopeId: scope.id,
    contract: STUDIO_BUILDER_CONTRACT,
    member: STUDIO_BUILDER_MEMBER,
    operation,
    input,
  });
};

/**
 * Resolve the `VerticalClient` serving a scope — the serving-ref → bound-version → prod
 * ladder the control-plane API's `verticalForScope` uses. Shared by the platform-intent
 * drain (both the periodic sweep and the router-kick endpoint) and its provision-sibling
 * handler. Returns `undefined` when no deployment is bound (nothing to drain).
 */
export function resolveVerticalForScopeFor(
  env: Env,
): (scope: ClientScope & {
  vertical: string | null;
  verticalVersionId: string | null;
  servingRef?: string | null;
}) => Promise<VerticalClient | undefined> {
  const pick = deploymentForScopeFor(env);
  return async (scope) => (await pick(scope))?.client;
}

/**
 * The same ladder, saying which rung chose the client (#1653) — so a reconcile can name the
 * version it actually ran against with `versionReachedAt`, rather than assume the one the
 * directory says the scope runs.
 */
function deploymentForScopeFor(
  env: Env,
): (scope: ClientScope & {
  vertical: string | null;
  verticalVersionId: string | null;
  servingRef?: string | null;
}) => Promise<ScopeDeployment | undefined> {
  const resolveVersion = resolveVerticalVersionFor(env);
  const resolveRef = resolveVerticalRefFor(env);
  const resolveSlug = resolveVerticalFor(env);
  return async (scope) => {
    const slug = scope.vertical;
    if (!slug) return undefined;
    if (scope.servingRef && resolveRef) {
      const serving = await resolveRef(scope.servingRef, scope);
      if (serving) return { client: serving, via: 'serving-script' };
    }
    if (scope.verticalVersionId && resolveVersion) {
      const bound = await resolveVersion(slug, scope.verticalVersionId, SWEEP_ACTOR, scope);
      if (bound) return { client: bound, via: 'bound-version' };
    }
    const bySlug = resolveSlug ? await resolveSlug(slug, SWEEP_ACTOR, scope) : undefined;
    return bySlug ? { client: bySlug, via: 'slug' } : undefined;
  };
}

/**
 * The storage-gauge phase's reader (#1524): one scope's database size, read through the
 * deployment that holds its DO, the same `/internal/database-size` the console's on-demand
 * reading uses. A scope bound to no vertical has no database on this plane, so it is skipped
 * (`null`). A vertical scope whose deployment does not resolve FAILS rather than falling back
 * to this host, whose namespace is a module-less placeholder: waking it would create an empty
 * database and record its size as the scope's.
 */
export function storageReaderFor(
  resolve: (scope: Scope) => Promise<Pick<VerticalClient, 'databaseSize'> | undefined>,
  recordNow?: ScopeRecordNow,
): (scope: Scope) => Promise<number | null> {
  return deploymentSizeReaderFor(resolve, (client, scopeId) => client.databaseSize(scopeId), 'a database size', recordNow);
}

/**
 * The storage-gauge phase's attachment reader (#2501): what one scope's attachment rows sum to,
 * read through the deployment that holds its DO (`/internal/attachment-size`), by the database
 * reader's rules: a scope bound to no vertical is skipped, one whose deployment does not resolve
 * fails, and a deployment built before the route is the standing condition, never a size of 0.
 */
export function attachmentReaderFor(
  resolve: (scope: Scope) => Promise<Pick<VerticalClient, 'attachmentSize'> | undefined>,
  recordNow?: ScopeRecordNow,
): (scope: Scope) => Promise<number | null> {
  return deploymentSizeReaderFor(resolve, (client, scopeId) => client.attachmentSize(scopeId), 'attachment bytes', recordNow);
}

/**
 * A scope resolver that climbs the deployment ladder once per scope (#2501): the storage gauge
 * reads a scope's database and then its attachments through the same deployment, in one pass. Built
 * per pass, so a later pass sees a redeploy.
 */
export function oncePerScope<C>(resolve: (scope: Scope) => Promise<C>): (scope: Scope) => Promise<C> {
  const found = new Map<ScopeId, Promise<C>>();
  return (scope) => {
    let client = found.get(scope.id);
    if (!client) {
      client = resolve(scope);
      found.set(scope.id, client);
    }
    return client;
  };
}

/**
 * The directory's record of this scope, read NOW: the question behind a deployment's "not held"
 * answer (#2541). The scope in hand was listed earlier in the pass, so it can have been reaped by
 * the time its size is read. A read that fails rejects; it is not an answer.
 */
export type ScopeRecordNow = (scope: Scope) => Promise<Pick<Scope, 'status'> | undefined>;

/** `ScopeRecordNow` over the directory. */
export const scopeRecordNowIn =
  (admin: Pick<HostAdmin, 'getScopeRecord'>, actor: PlatformActorId): ScopeRecordNow =>
  (scope) =>
    admin.getScopeRecord(actor, scope.tenantId, scope.id);

/**
 * One size of a scope, read through the deployment that holds its DO (see `storageReaderFor`).
 *
 * A deployment answers 409 for a scope it does not hold (#2541). That is a skip (`null`, asked again
 * a day later) when the directory says the scope is gone (`notHeldIsBenign`: reaped or archived since
 * the listing, or no record). Any other status holds a store, so it stays an error that reaches the
 * digest, and so does a directory read that fails. Without `recordNow` every such answer is an error.
 */
function deploymentSizeReaderFor<C>(
  resolve: (scope: Scope) => Promise<C | undefined>,
  read: (client: C, scopeId: ScopeId) => Promise<number>,
  what: string,
  recordNow?: ScopeRecordNow,
): (scope: Scope) => Promise<number | null> {
  return async (scope) => {
    if (!scope.vertical) return null;
    const client = await resolve(scope);
    if (!client) throw new ScopeVisitFailed('no-deployment', `no deployment resolves for app '${scope.vertical}'`);
    try {
      return await read(client, scope.id);
    } catch (err) {
      if (recordNow && isScopeNotHeld(err, scope.id) && (await notHeldIsBenign(() => recordNow(scope)))) return null;
      // A deployment built before the route answers 501 (the route, without the host's read)
      // or a ROUTE MISS (no route at all). Standing until it is redeployed, so not a digest
      // entry. Any other 404 is a real failure that reaches the digest.
      if (err instanceof ControlPlaneError && (err.status === 501 || isRouteMiss(err))) {
        throw new StorageReadUnsupported(`app '${scope.vertical}' cannot read ${what} (${err.status}); redeploy it`);
      }
      throw err;
    }
  };
}

/**
 * The storage-gauge phase's scope-store reader (#2212). One call lists every
 * declared binding, read from the store script. A 501 or a route-miss 404 is the
 * standing "this plane cannot read stores" condition. Any other failure reaches
 * the digest. A scope with no vertical has no store on this plane.
 */
export function storeStorageReaderFor(
  read: (scope: Scope) => Promise<{ binding: string; bytes: number }[]>,
): (scope: Scope) => Promise<{ binding: string; bytes: number }[] | null> {
  return async (scope) => {
    if (!scope.vertical) return null;
    try {
      return await read(scope);
    } catch (err) {
      if (err instanceof ControlPlaneError && (err.status === 501 || isRouteMiss(err))) {
        throw new StorageReadUnsupported(
          `app '${scope.vertical}' cannot read scope store sizes (${err.status}); redeploy it`,
        );
      }
      throw err;
    }
  };
}

type PlatformStoreEnv = Pick<Env, 'DISPATCH' | 'STORE_PLATFORM_KEY'>;

function platformStoreDispatchFor(env: PlatformStoreEnv): PlatformScopeStoreDispatch | undefined {
  const { DISPATCH: namespace, STORE_PLATFORM_KEY: platformKey } = env;
  if (!namespace || !platformKey) return undefined;
  return {
    platformKey,
    fetch: (scriptName, request) => namespace.get(scriptName).fetch(request),
  };
}

/**
 * This control plane's caller for the store scripts (#2207). Without the route or the key it is
 * one that refuses every call (503), never an absent one: absent means a co-located host, and a
 * hosted control plane that skipped its stores would back up, wipe and erase without them.
 */
export function platformStoresFor(env: PlatformStoreEnv): PlatformScopeStores {
  const dispatch = platformStoreDispatchFor(env);
  return dispatch ? platformScopeStoresFor(dispatch) : unreachablePlatformScopeStores();
}

type StoreReadAdmin = Pick<HostAdmin, 'verticalServing' | 'versionManifest' | 'verticalScopeStores'>;

/**
 * `substrat.fence` on each store a scope reaches, before its own bytes go (#2207, D-71), in two
 * halves: the stores checked now (which may refuse), the fence when called, once the scope is no longer
 * served. It reads them again then, for the reason `platformStoresFence` in the API gives. A store list that
 * cannot be resolved, or no route to the stores, refuses (503): the sweep records it and the scope is
 * not reaped past a store that may hold data.
 */
export async function declaredScopeStoresFence(
  caller: PlatformScopeStores,
  admin: StoreReadAdmin,
  scope: Scope,
  drivers: readonly StoreDriverRegistration[] = STORE_DRIVERS,
  /** Run immediately before the fence, where there is a store to fence: what a scope whose row outlives it says first. */
  beforeFence?: () => Promise<void>,
): Promise<() => Promise<void>> {
  const vertical = scope.vertical;
  if (!vertical) return async () => undefined;
  await scopeStoresOf(admin, SWEEP_ACTOR, scope, drivers);
  return async () => {
    const stores = await scopeStoresOf(admin, SWEEP_ACTOR, scope, drivers);
    if (stores.length === 0) return;
    await beforeFence?.();
    await caller.fenceStores({ tenantId: scope.tenantId, scopeId: scope.id, vertical, stores });
  };
}

function retainedReapDepsFor(
  env: Env,
  host: CloudflareScopeHost,
  resolveRef = resolveVerticalRefFor(env),
  resolveVersion = resolveVerticalVersionFor(env),
) {
  const provisioner = provisionHostnameFor(env);
  return {
    host,
    stores: platformStoresFor(env),
    ...(provisioner ? { provisioner } : {}),
    ...(resolveRef ? { resolveRef } : {}),
    ...(resolveVersion ? { resolveVersion } : {}),
    sourceBuilds: sourceBuildService(env.SOURCE_BUILDER, env.SERVICE_TOKEN, env),
    ...(env.SCOPE_BACKUPS ? { backups: createR2BackupStore(env.SCOPE_BACKUPS) } : {}),
    // The age prune deletes a copy at this age whatever end a reap gave it, so the retention check counts one only if it outlasts the reap's 30 days.
    ...(retentionWindowDays(env.SCOPE_BACKUP_RETENTION_DAYS) === undefined ? {} : { scopeBackupDays: retentionWindowDays(env.SCOPE_BACKUP_RETENTION_DAYS)! }),
    removeManagedSignIn: (tenantId: TenantId, scopeId: ScopeId, commit: () => Promise<void>) =>
      removeManagedSignIn({ admin: host.admin, actor: SWEEP_ACTOR, resolveVerticalForScope: resolveVerticalForScopeFor(env) }, tenantId, scopeId, commit),
  };
}

/**
 * #4379: where the control plane has a build service, the arming of a tenant's `studio` due row
 * (tenant-studio-end.ts) before a reap's last step. Without a due-work object nothing could retry
 * the removal, so the arm refuses and the tenant stays `deleting` rather than end with its studio
 * workspace kept for good.
 */
function withTenantStudioEnd(env: Env): { tenantStudioEnd?: TenantStudioEnd } {
  if (!sourceBuildService(env.SOURCE_BUILDER, env.SERVICE_TOKEN, env).tenantWorkspace) return {};
  return {
    tenantStudioEnd: {
      async arm(tenant) {
        if (!env.TENANT_DUE_WORK) {
          throw new ControlPlaneError(503, `tenant ${tenant} is not reaped: nothing here could retry the removal of its studio workspace (TENANT_DUE_WORK is not bound)`);
        }
        await ensureTenantDueWork(env, tenant, [{ kind: 'studio', unit: tenant, dueAt: Date.now() }]);
      },
    },
  };
}

/**
 * K-69 (#3540, #3650): whether the tenant's alarm runs a kind of due work here. Copy cleanup, lifecycle
 * deliveries, storage gauge readings and reaps have no switch any more: they are the alarm's wherever the
 * due-work object is bound and the deployment can reach what the work calls. The pass only hands them
 * over. The kinds still switched are the ones not yet on for every tenant.
 */
function tenantOwnsDueWork(env: Env, kind: TenantDueKind): boolean {
  return dueWorkOwner(env, kind).owner === 'tenant';
}

/**
 * K-69 (#3540): a failed lifecycle delivery's retry, a first delivery after a restore, or a hold's
 * delivery to the deployment a scope moved to, made due on its tenant's alarm. Grouped by tenant; a tenant whose object cannot be reached throws after the
 * rest are handed over, and the host logs it: the scope is still owed what it was (a failure row, no
 * receipt in this epoch, or a receipt from another deployment), and the next pass's heal hands it over again.
 */
function lifecycleRetryOwnerFor(env: Env): LifecycleRetryOwner {
  return {
    async handOver(items: readonly LifecycleRetryItem[]) {
      const byTenant = new Map<string, TenantDueItem[]>();
      for (const item of items) {
        const due = byTenant.get(item.tenantId) ?? [];
        due.push({ kind: 'lifecycle', unit: item.scopeId, dueAt: item.dueAt });
        byTenant.set(item.tenantId, due);
      }
      const failures = await handOverTenantDueWork(env, 'lifecycle', byTenant, (tenant, err) =>
        console.error('lifecycle alarm check failed', { tenantId: tenant, err }));
      if (failures) throw new Error(`could not arm lifecycle alarms for ${failures} tenants`);
    },
  };
}

/**
 * The storage gauge's three readers (#1524, #2212, #2501), for the pass's phase and for a tenant's
 * alarm reading a scope it was handed (K-69, #3540), so the two read through the same deployment
 * rules. The database and attachment reads share one deployment per scope; built per pass or per
 * alarm run, so a later one sees a redeploy.
 */
function storageGaugeReadersFor(env: Env, admin: HostAdmin) {
  const deployment = oncePerScope(resolveVerticalForScopeFor(env));
  const recordNow = scopeRecordNowIn(admin, SWEEP_ACTOR);
  return {
    read: storageReaderFor(deployment, recordNow),
    readStores: storeStorageReaderFor((scope) => declaredStoreSizes(env, admin, scope)),
    // #2501: attachment bytes beside the database, through the same deployment, found once.
    readAttachments: attachmentReaderFor(deployment, recordNow),
  };
}

/**
 * K-69 (#3540): the scopes the storage-gauge phase selects, made due now on their tenant's alarm.
 * Grouped by tenant; a tenant whose object cannot be reached is logged and answered as failed after
 * the rest are handed over. Its scopes record no attempt, so they are due again on the next pass that
 * reaches them, and the phase fills their slots with other tenants' scopes meanwhile.
 */
function storageGaugeOwnerFor(env: Env): StorageGaugeOwner {
  return {
    async handOver(scopes) {
      const byTenant = new Map<string, TenantDueItem[]>();
      const dueAt = Date.now();
      for (const scope of scopes) {
        const due = byTenant.get(scope.tenantId) ?? [];
        due.push({ kind: 'gauge', unit: scope.id, dueAt });
        byTenant.set(scope.tenantId, due);
      }
      const failedTenants: string[] = [];
      await handOverTenantDueWork(env, 'gauge', byTenant, (tenant, err) => {
        failedTenants.push(tenant);
        console.error('storage gauge alarm check failed', { tenantId: tenant, err });
      });
      return { failedTenants };
    },
  };
}

/**
 * K-69 (#3540): the scopes the orphan-attachment phase draws, made due now on their tenant's alarm.
 * Grouped by tenant; a tenant whose object cannot be reached is logged and answered as failed after
 * the rest are handed over, and its scopes are the pass's errors, visited when their slot comes round again.
 */
function orphanAttachmentOwnerFor(env: Env): OrphanAttachmentOwner {
  return {
    async handOver(scopes) {
      const byTenant = new Map<string, TenantDueItem[]>();
      const dueAt = Date.now();
      for (const scope of scopes) {
        const due = byTenant.get(scope.tenantId) ?? [];
        due.push({ kind: 'orphans', unit: scope.id, dueAt });
        byTenant.set(scope.tenantId, due);
      }
      const failedTenants: string[] = [];
      await handOverTenantDueWork(env, 'orphans', byTenant, (tenant, err) => {
        failedTenants.push(tenant);
        console.error('orphan-attachment alarm check failed', { tenantId: tenant, err });
      });
      return { failedTenants };
    },
  };
}

/**
 * K-69 (#3540): make each custom domain's next issuance step due on its tenant's alarm. `dueAt` is
 * the latest the step should run: a handoff never moves a row the object already holds later, and
 * the pass's check hands the old quarter hour, so it never moves a poll earlier than the pass did.
 */
async function handOverHostnames(
  env: Env,
  rows: readonly HostnameBinding[],
  dueAt: number,
  kind: 'hostname' | 'hostname-heal' = 'hostname',
): Promise<void> {
  const byTenant = new Map<string, TenantDueItem[]>();
  for (const row of rows) {
    const items = byTenant.get(row.tenantId) ?? [];
    items.push({ kind, unit: row.hostname, dueAt });
    byTenant.set(row.tenantId, items);
  }
  const failures = await handOverTenantDueWork(env, kind, byTenant, (tenant, err) =>
    console.error('hostname alarm check failed', { tenantId: tenant, kind, err }));
  if (failures) throw new Error(`could not arm hostname alarms for ${failures} tenants`);
}

/**
 * K-69 (`RECONCILE_OWNER`): the installs the batched phase selects, made due now on their tenants' alarms.
 * Answers how many installs were not handed over, their tenant's object being out of reach.
 */
async function handOverReconciles(env: Env, installs: readonly { tenantId: TenantId; scopeId: ScopeId }[]): Promise<number> {
  const dueAt = Date.now();
  const byTenant = new Map<string, TenantDueItem[]>();
  for (const install of installs) {
    const items = byTenant.get(install.tenantId) ?? [];
    items.push({ kind: 'reconcile', unit: install.scopeId, dueAt });
    byTenant.set(install.tenantId, items);
  }
  let refused = 0;
  await handOverTenantDueWork(env, 'reconcile', byTenant, (tenant, err) => {
    refused += byTenant.get(tenant)?.length ?? 0;
    console.error('reconcile alarm check failed', { tenantId: tenant, err });
  });
  return refused;
}

async function ensureTenantDueWork(env: Env, tenant: string, items: readonly TenantDueItem[]): Promise<TenantDueCheck> {
  const ns = env.TENANT_DUE_WORK!;
  const owner = ns.get(ns.idFromName(tenantDueWorkName(tenant))) as unknown as TenantDueWorkDo;
  const check = await owner.ensure(tenant, items);
  if (check.overdue) console.warn(JSON.stringify({ tenantDueWork: 'overdue', tenantId: tenant, ...check }));
  return check;
}

/** K-69's safety net (#3540): the evidence the index keeps, for `GET /tenant-due/evidence`. A read: it records nothing. */
function tenantDueEvidenceOf(ns: DurableObjectNamespace, q: TenantDueEvidenceQuery) {
  return (ns.get(ns.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo).evidence(q);
}

/** What the directory object's alarm is stored for and waits on, for `GET /tenant-due/evidence?directory=1`: a plain read, `unread` when it fails. */
async function directoryArmedWorkOf(env: Env) {
  try {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as { armedWork(): Promise<DirectoryArmedWork> };
    return { read: 'read' as const, ...(await stub.armedWork()) };
  } catch (err) {
    return { read: 'unread' as const, reason: err instanceof Error ? err.message.slice(0, 200) : 'the object did not answer' };
  }
}

/** What each named tenant's due-work object holds, for `GET /tenant-due/evidence?tenant=`: `state()` is a plain read, and one that fails is `unread`. */
function tenantDueObjectsOf(ns: DurableObjectNamespace, ids: readonly string[]) {
  return Promise.all(
    ids.map(async (tenantId) => {
      try {
        const state = await (ns.get(ns.idFromName(tenantDueWorkName(tenantId))) as unknown as TenantDueWorkDo).state();
        return { tenantId, read: 'read' as const, ...state };
      } catch (err) {
        return { tenantId, read: 'unread' as const, reason: err instanceof Error ? err.message.slice(0, 200) : 'the object did not answer' };
      }
    }),
  );
}

/**
 * K-69's safety net (#3540): the tenant due index wherever it is bound. The tenants' due-work objects
 * note into it after each arm (the adapter's default order), the pass's handoff checks read it before
 * they hand over and log what it covered (`tenantDueIndex: 'coverage'`), the nudge runs from it at the
 * head of each pass (`tenantDueIndex: 'nudge'`), and both readings are kept in it 90 days as evidence,
 * read by staff at `GET /tenant-due/evidence`; a probe's receipts are kept there too. It ran behind
 * `TENANT_DUE_INDEX_NOTES=on` in production from 2026-12-09, and the switch was removed after the
 * wait. Unbound (a local run, a test), nothing notes, no nudge runs and the handoff checks do as
 * before. Those checks stay as the reserve either way.
 */
function tenantDueIndexFor(env: Env): TenantDueIndexDo | undefined {
  const ns = env.TENANT_DUE_INDEX;
  return ns ? (ns.get(ns.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo) : undefined;
}

let intentDrainNetRefusalLogged = false;
/** Once per isolate: `on` without the drain objects that write the notes, taken as `compare`. */
let intentDrainNetNoKickLogged = false;

/**
 * K-69 (#3540): what `INTENT_DRAIN_NET` selects here. None where the tenant due index is not bound, since
 * there is nowhere to note; a setting that does not parse is logged once per isolate and selects none.
 */
export function intentDrainNetFor(env: Pick<Env, 'INTENT_DRAIN_NET' | 'TENANT_DUE_INDEX' | 'PLATFORM_DRAIN_KICK'>): IntentDrainNet {
  if (!env.TENANT_DUE_INDEX) return { state: 'none' };
  const net = intentDrainNetOf(env.INTENT_DRAIN_NET);
  // `on` leaves a scope's intents to the notes its drain object writes. Without drain objects nothing notes, so
  // nothing would ever be listed: it is taken as `compare`, which walks every scope.
  if (net.state === 'selected' && net.mode === 'on' && !env.PLATFORM_DRAIN_KICK) {
    if (!intentDrainNetNoKickLogged) {
      intentDrainNetNoKickLogged = true;
      console.error('INTENT_DRAIN_NET on needs the drain objects (PLATFORM_DRAIN_KICK), which write the notes; taken as compare');
    }
    return { ...net, mode: 'compare' };
  }
  if (net.state !== 'refused') return net;
  if (!intentDrainNetRefusalLogged) {
    intentDrainNetRefusalLogged = true;
    console.error('INTENT_DRAIN_NET refused; nothing is noted or compared', { reason: net.reason });
  }
  return { state: 'none' };
}

/** The drain object of one scope, for the index's rows the pass corrects or clears. */
function intentDrainObjectFor(env: Env, t: string, s: string): Pick<PlatformDrainKickDO, 'forwardScopeDue'> | undefined {
  const ns = env.PLATFORM_DRAIN_KICK;
  return ns ? (ns.get(ns.idFromName(kickCoalescerName(t as TenantId, s as ScopeId))) as unknown as Pick<PlatformDrainKickDO, 'forwardScopeDue'>) : undefined;
}

/** Clear one row through its scope's drain object, which forgets the note too, so a later selection notes it afresh. */
async function clearIntentDueRow(env: Env, row: { tenantId: string; scopeId: string; script: string; oldestAt?: number; stamp?: number }, uncounted?: boolean): Promise<boolean> {
  const ref = { tenantId: row.tenantId, scopeId: row.scopeId, script: row.script };
  // The stamp and oldest of the row this clear was decided from: a note written since stays, one with the same stamp included.
  const answered = await intentDrainObjectFor(env, row.tenantId, row.scopeId)?.forwardScopeDue(ref, null, row.stamp, row.stamp === undefined ? undefined : row.oldestAt, uncounted).catch(() => undefined);
  return answered === 'cleared';
}

/**
 * #3540: one pass's comparison of its walk with the index's overdue rows, read before the walk, and the
 * `intent-drain-net` line. A row whose scope the walk drained is brought up to what that drain found, by
 * the scope's drain object, as the drain an index-driven net asks for would bring it. A row whose scope the
 * walk did not reach is cleared when the directory no longer holds the scope as active, or holds it for an
 * app the setting no longer selects: no drain object would clear either. Any other such scope gave no answer,
 * and its row stays, whatever version it is on by now. At most `INTENT_DRAIN_NET_CLEARS` a pass. Nothing here drains or wakes a scope.
 */
async function compareIntentDrainNet(
  env: Env,
  admin: HostAdmin,
  net: IntentDrainNet,
  read: ScopeDueOverduePage,
  walk: ReadonlyMap<string, ScopeDueWalked>,
  holdFromMs: number,
  /** Whether this pass may still make the calls that correct and clear rows (`intent-net-day.ts`). */
  mayCorrect: IntentNetDay['mayCorrect'],
  /** `on`: the scopes the intent phase left to the net this pass (`platformRequestNetLeft`). */
  leftToNet?: number,
  /**
   * `on` that walked every scope this pass: the read stopped at its cap, a daily limit (`intent-net-day.ts`), or the
   * pass could not time the daily canary (`platformRequestNetFellBack`: no gauge, or its attempts read failed).
   */
  fellBack?: IntentNetFellBack | 'no-canary' | 'attempts-unread',
  /** `on`: scopes it would have left, drained this pass as the daily canary (`platformRequestNetCanary`). */
  canary?: number,
  /** `on`: of those, the ones whose drain reached no deployment or threw (`platformRequestNetCanaryUnreached`). */
  canaryUnreached?: number,
  /** `on`: window scopes due in their window and not taken this pass (`platformRequestNetCanaryWindowLeft`). */
  canaryWindowLeft?: number,
): Promise<void> {
  const mode = net.state === 'selected' ? net.mode : 'compare';
  const cmp = intentDrainNetCompare({ rows: read.scopes, capped: read.capped, holdFromMs, walk, ...(mode === 'on' ? { mode } : {}) });
  let forwarded = 0;
  let gone = 0;
  let deselected = 0;
  let clearsHeld = 0;
  const clears: { row: (typeof cmp.check)[number]; fate: 'gone' | 'deselected' }[] = [];
  for (const row of cmp.check) {
    if (clears.length >= INTENT_DRAIN_NET_CLEARS) {
      clearsHeld += 1;
      continue;
    }
    const rec = await admin.getScopeRecord(SWEEP_ACTOR, row.tenantId as TenantId, row.scopeId as ScopeId).catch(() => 'unknown' as const);
    if (rec === 'unknown') continue;
    const fate = unreachedRowFate(rec, net);
    if (fate !== 'keep') clears.push({ row, fate });
  }
  const corrections = cmp.forward.length + clears.length;
  const held = !(await mayCorrect(corrections));
  for (const { ref, oldestAt } of held ? [] : cmp.forward) {
    const answered = await intentDrainObjectFor(env, ref.tenantId, ref.scopeId)?.forwardScopeDue(ref, oldestAt).catch(() => undefined);
    if (answered === 'noted' || answered === 'cleared') forwarded += 1;
  }
  for (const { row, fate } of held ? [] : clears) {
    if (await clearIntentDueRow(env, row)) {
      if (fate === 'deselected') deselected += 1;
      else gone += 1;
    }
  }
  console.log(JSON.stringify({
    substrat: 'intent-drain-net', ...cmp.line, forwarded, gone, deselected, clearsHeld, ...(held ? { correctionsHeld: corrections } : {}),
    ...(mode === 'on' ? { leftToNet: leftToNet ?? 0, canary: canary ?? 0, ...(canaryUnreached ? { canaryUnreached } : {}), ...(canaryWindowLeft ? { canaryWindowLeft } : {}), ...(fellBack ? { fellBack } : {}) } : {}),
  }));
  // The evidence `on` waits on, kept 90 days where a week of logs cannot lose it: a scope the walk found
  // overdue that the index did not list. Recorded only when there is one, so a pass that missed nothing
  // writes nothing; the line above is the pass's own word that it compared at all.
  const index = cmp.line.missed > 0 ? tenantDueIndexFor(env) : undefined;
  if (index) {
    await recordTenantDueEvidence(index, {
      at: Date.now(),
      source: INTENT_DRAIN_NET_EVIDENCE,
      counts: {
        missed: cmp.line.missed, missedUnwoken: cmp.line.missedWhy.unwoken, missedWoke: cmp.line.missedWhy.woke,
        missedUnchecked: cmp.line.missedWhy.unchecked, beyondCap: cmp.line.beyondCap,
      },
      named: cmp.missed.map((m) => ({ tenantId: m.tenantId, verdict: m.why, dueAt: m.oldestAt, indexedAt: 'absent' as const })),
    });
  }
}

/** An incomplete index after this pass's whole walk: every scope noted again, and one line saying whether it is complete (`intent-net-day.ts`). */
async function renoteIntentNet(env: Env, admin: HostAdmin, net: IntentDrainNet, walk: ReadonlyMap<string, ScopeDueWalked>, claim: number, mayCorrect: IntentNetDay['mayCorrect']): Promise<void> {
  const report = await renoteIncompleteIndex({
    claim, net, walk, mayCorrect, index: tenantDueIndexFor(env)!,
    listActive: async () => {
      const { scopes, unreadable } = admin.listScopesReadable
        ? await admin.listScopesReadable(SWEEP_ACTOR, { status: 'active' })
        : { scopes: await admin.listScopes(SWEEP_ACTOR, { status: 'active' }), unreadable: [] };
      return { scopes: scopes.filter((s) => !s.vertical || !SWEPT_ELSEWHERE.includes(s.vertical)), unreadable: unreadable.length };
    },
    note: async (ref, oldestAt) => intentDrainObjectFor(env, ref.tenantId, ref.scopeId)?.forwardScopeDue(ref, oldestAt).catch(() => undefined),
  });
  console.log(JSON.stringify({ substrat: 'intent-drain-net', renoted: report }));
}

/** The tenant due evidence source the intent drain net's comparison records its misses under. */
const INTENT_DRAIN_NET_EVIDENCE = 'intent-drain-net';

/**
 * #3540: with the setting off (unset, or refused, as `on` is), the rows a setting left behind, cleared a few
 * a pass, oldest first, so nothing it noted stays once it is gone. One capped read of the index a pass; a
 * line only when it found rows.
 */
async function clearIntentDrainNetRows(env: Env, nowMs: number): Promise<void> {
  const index = tenantDueIndexFor(env);
  if (!index) return;
  const page = await index.overdueScopes({ now: nowMs, overdueAfterMs: 0, limit: INTENT_DRAIN_NET_CLEARS });
  if (page.scopes.length === 0) return;
  let cleared = 0;
  for (const row of page.scopes) if (await clearIntentDueRow(env, row, true)) cleared += 1;
  console.log(JSON.stringify({ substrat: 'intent-drain-net', mode: 'off', rows: page.scopes.length, capped: page.capped, cleared }));
}

/**
 * #3540: after one drain by a scope's drain object, the note it asks the tenant due index for, sent from
 * that object's own storage (`noteScopeDue`): nothing when the index already holds it, which is every
 * scope that drains to empty and was empty before. Only for a scope of an app the setting selects. A note
 * the index did not answer is logged and not remembered, so the next drain sends it again; it never fails
 * the drain.
 */
async function noteIntentDue(
  env: Env,
  storage: DurableObjectStorage,
  t: TenantId,
  s: ScopeId,
  report: ScopeDrainReport & { vertical?: string; script?: string },
): Promise<void> {
  if (report.script === undefined || !intentDrainNetSelects(intentDrainNetFor(env), report.vertical)) return;
  const index = tenantDueIndexFor(env);
  const due = scopeDueOf(report);
  if (!index || due === undefined) return;
  // A miss seen from the scope's side, before the note changes what it remembers: what still shows one under
  // `on`, where the pass no longer walks the scope. Only when there is one, so a drain on time writes nothing more.
  const late = await scopeDueLate(storage, report.oldestListedAt, Date.now() - SCOPE_WAKE_CHECK_GRACE_MS).catch(() => null);
  if (late) {
    console.log(JSON.stringify({ substrat: 'intent-drain-net', late: 1, scopeId: s, listedAt: late.listedAt, indexedAt: late.indexedAt }));
    await recordTenantDueEvidence(index, {
      at: Date.now(),
      source: INTENT_DRAIN_NET_EVIDENCE,
      counts: { late: 1 },
      named: [{ tenantId: t, verdict: 'late', dueAt: late.listedAt, indexedAt: late.indexedAt }],
    });
  }
  await noteScopeDue(storage, index, { tenantId: t, scopeId: s, script: report.script }, due).catch((err: unknown) =>
    console.error('intent drain net: the index did not take the due note; the next drain sends it again', { scopeId: s, err }),
  );
}

/**
 * Keep a coverage or nudge reading in the index as evidence for the reserve's retirement (#3540,
 * `tenant-due-evidence.ts`): Workers Logs keeps the line a week, the index keeps the tally 90 days.
 * A record that fails is logged and dropped; it never fails the pass.
 */
async function recordTenantDueEvidence(index: TenantDueIndexDo, entry: TenantDueEvidenceEntry): Promise<void> {
  try {
    await index.record(entry);
  } catch (err) {
    console.error('tenant due evidence not recorded', { source: entry.source, err });
  }
}

/**
 * K-69's nudge (#3540, `tenant-due-nudge.ts`), wherever the index is bound: ask each tenant the
 * index selects as overdue past the hour (its default bound), oldest first and at most 500 a pass, to
 * re-check itself. Run at the head of the pass, so the handoff checks after it, the reserve, rescue only
 * what the nudge did not reach, and their coverage line names those. A re-check that fails is counted
 * and named and left to the next pass; a nudge that fails as a whole is logged, and the pass goes on.
 * One line per pass: the index's lag as the nudge found it, and what the nudge did, also recorded in
 * the index as evidence.
 */
async function nudgeTenantDueWork(env: Env): Promise<void> {
  const index = tenantDueIndexFor(env);
  const work = env.TENANT_DUE_WORK;
  if (!index || !work) return;
  try {
    const now = Date.now();
    const lag = await index.lag({ now });
    const report = await runTenantDueNudge({
      index,
      objectOf: (tenant) => work.get(work.idFromName(tenantDueWorkName(tenant))) as unknown as TenantDueWorkDo,
      now,
      onError: (err, tenantId) => console.error('tenant due nudge: a re-check failed; the next pass asks again', { tenantId, err }),
    });
    console.log(JSON.stringify({ tenantDueIndex: 'nudge', lag, ...report }));
    await recordTenantDueEvidence(index, nudgeEvidence(now, report));
  } catch (err) {
    console.error('tenant due nudge failed; the handoff checks still run', err);
  }
}

/**
 * The pass's handoff check for one site: `ensure` each tenant's items, a failure reported and the
 * rest handed over all the same. Returns how many tenants failed.
 *
 * Where the index is bound it is also K-69's coverage reading (#3540,
 * `tenant-due-coverage.ts`): the index is read for these tenants BEFORE the handoff (each `ensure`
 * notes its object as it leaves), and one line says, of the tenants this check rescued (a lost alarm,
 * an overdue row), how many the index held and would have had the nudge find, and names those it did
 * not. That line is the evidence the check's retirement waits on, and is also recorded in the index,
 * where it outlives the logs (`GET /tenant-due/evidence`); a read that fails is `unread`.
 */
async function handOverTenantDueWork(
  env: Env,
  site: string,
  byTenant: ReadonlyMap<string, readonly TenantDueItem[]>,
  onFailure: (tenant: string, err: unknown) => void,
): Promise<number> {
  const index = byTenant.size > 0 ? tenantDueIndexFor(env) : undefined;
  const before = index
    ? await readTenantDueIndexRows(index, [...byTenant.keys()], (err) => console.error('tenant due index read failed', { site, err }))
    : undefined;
  // The reap site's rows are the directory's own writes' to arm (a copy's removal), so a tenant whose row was not held is named there.
  const coverage = index ? tenantDueCoverage({ nameUnheld: site === 'reap' }) : undefined;
  let failures = 0;
  for (const [tenant, items] of byTenant) {
    try {
      const check = await ensureTenantDueWork(env, tenant, items);
      coverage?.add(tenant, check, before?.get(tenant));
    } catch (err) {
      failures += 1;
      onFailure(tenant, err);
    }
  }
  if (index && coverage) {
    const report = coverage.report();
    console.log(JSON.stringify({ tenantDueIndex: 'coverage', site, ...report }));
    await recordTenantDueEvidence(index, coverageEvidence(site, Date.now(), report));
  }
  return failures;
}

async function checkTenantReapAlarms(env: Env, due: readonly OwnedReap[]): Promise<void> {
  const byTenant = new Map<TenantId, TenantDueItem[]>();
  for (const reap of due) {
    const items = byTenant.get(reap.tenantId) ?? [];
    items.push({ kind: reap.kind, unit: reap.scopeId ?? reap.tenantId, dueAt: Date.parse(reap.dueAt) });
    // #4379: a tenant's reap is never handed over without the removal of its studio workspace, which waits for it.
    if (reap.kind === 'tenant') items.push({ kind: 'studio', unit: reap.tenantId, dueAt: Date.parse(reap.dueAt) });
    byTenant.set(reap.tenantId, items);
  }
  const failures = await handOverTenantDueWork(env, 'reap', byTenant, (tenant, err) =>
    console.error('reap alarm check failed', { tenantId: tenant, err }));
  if (failures) throw new Error(`Could not arm reap alarms for ${failures} tenants`);
}

const copyDueDirectory = (env: Env) =>
  env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as
    Pick<ControlPlaneDO, 'listDueScopeCopyTenants' | 'nextScopeCopyDue'>;

async function checkTenantCopyAlarms(env: Env): Promise<void> {
  const directory = copyDueDirectory(env);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const by = new Date(nowMs + OWNED_REAP_HORIZON_MS).toISOString();
  const limit = 100;
  let after = '';
  for (;;) {
    const page = await directory.listDueScopeCopyTenants({ after, now, by, limit });
    const byTenant = new Map<string, TenantDueItem[]>(
      page.map((row) => [row.tenantId, [{ kind: 'copies', unit: row.tenantId, dueAt: Date.parse(row.dueAt) }]]),
    );
    await handOverTenantDueWork(env, 'copies', byTenant, (tenant, err) =>
      console.error('copy alarm check failed', { tenantId: tenant, err }));
    after = page.at(-1)?.tenantId ?? after;
    if (page.length < limit) return;
  }
}

/**
 * K-69's order (#3540): whether `TENANT_DUE_INDEX_NOTE_FIRST_TENANT` selects this tenant, the one ID
 * it names or every tenant under `all`. The per-tenant path, never the adapter's deployment-wide
 * `indexOrder`, so each arm still needs a fresh note and clearing the setting keeps the stamp floor.
 */
export function noteFirstSelected(setting: string | undefined, tenant: string): boolean {
  const selected = setting?.trim();
  return !!selected && (selected === 'all' || selected === tenant);
}

/**
 * #37 with K-69: arm the `erasures` item of each tenant among the pass's due rows, at its earliest. A tenant
 * whose object cannot be reached is logged and left to the pass, which tries its rows anyway.
 */
async function armOwedErasuresMet(env: Env, due: readonly { tenantId: string; nextAt?: string }[]): Promise<void> {
  if (due.length === 0 || !tenantOwnsDueWork(env, 'erasures')) return;
  const earliest = new Map<string, number>();
  for (const row of due) {
    const at = row.nextAt === undefined ? NaN : Date.parse(row.nextAt);
    if (Number.isFinite(at)) earliest.set(row.tenantId, Math.min(earliest.get(row.tenantId) ?? at, at));
  }
  for (const [tenant, dueAt] of earliest) {
    await ensureTenantDueWork(env, tenant, [{ kind: 'erasures', unit: tenant, dueAt }])
      .catch((err: unknown) => console.error('owed erasures: the tenant item could not be armed; the pass tries its rows', { tenantId: tenant, err }));
  }
}

/** A `now` past every next try the ladder can set: the due read with it answers a tenant's earliest row. */
const OWED_ERASURE_EARLIEST_NOW = '9999-12-31T23:59:59.999Z';

/** K-63 (#3624): how the pass and the tenant's alarm ask a dependent's door: the API's own ladder, the dispatch rungs in its order.
 *  An app being moved is not waited for: the rows behind it would wait too, and its row is tried again anyway. */
function dependentEraseFor(env: Env, host: ReturnType<typeof hostFor>) {
  return erasePersonAtScope({
    admin: host.admin,
    actor: SWEEP_ACTOR,
    moveWaitMs: 0,
    deploymentOf: async (scope) => (await scopeDeployment(scopeDeploymentLadderFor(env), SWEEP_ACTOR, scope))?.client,
  });
}

/**
 * #37 and K-63 with K-69: the tenant alarm's `erasures` item. It tries the tenant's two ledgers due now, each
 * at most the pass's batch, through the pass's own retries, and wakes again at the earliest row left in
 * either. Nothing owed: the item is done, and an idle tenant holds no row.
 *
 * The dependents' doors first (`retryOwedDependentErasures`), then the subject erasures (`retryOwedErasures`),
 * as the pass orders them: a dependent's own data waits until its door has answered (`doorFirst`, which reads
 * the ledger the doors' try has just left). Each row is claimed before it is tried, so the pass and this item
 * at once try it once, counted once. One door that is down holds up no other, and keeps only its own row on
 * its ladder. A failure is the alarm's back-off, a row whose try was swallowed and left it due included; the pass keeps its own phases meanwhile.
 */
async function runTenantOwedErasures(env: Env, host: ReturnType<typeof hostFor>, tenant: TenantId): Promise<'done' | 'retry' | { at: number }> {
  const admin = host.admin;
  if (!admin.dueOwedErasures && !admin.dueDependentErasures) return 'done';
  const now = new Date().toISOString();
  // One read of the doors' ledger, oldest due first: the rows due now, and the earliest when none is.
  const doorRows = (await admin.dueDependentErasures?.(SWEEP_ACTOR, OWED_ERASURE_EARLIEST_NOW, DEPENDENT_ERASURE_PASS_MAX, tenant)) ?? [];
  const doors = doorRows.filter((r) => r.nextAt !== undefined && r.nextAt <= now);
  let [door] = doorRows;
  if (doors.length > 0) {
    const owed = await retryOwedDependentErasures({ admin, actor: SWEEP_ACTOR, now, due: doors, erase: dependentEraseFor(env, host) });
    console.log(JSON.stringify({ event: 'tenant-dependent-erasures', tenantId: tenant, ...owed }));
    [door] = (await admin.dueDependentErasures?.(SWEEP_ACTOR, OWED_ERASURE_EARLIEST_NOW, 1, tenant)) ?? [];
  }
  const due = (await admin.dueOwedErasures?.(SWEEP_ACTOR, new Date().toISOString(), DEPENDENT_ERASURE_PASS_MAX, tenant)) ?? [];
  if (due.length > 0) {
    const owed = await createControlPlaneApi(controlPlaneApiOptionsFor(env, host)).retryOwedErasures({ actor: SWEEP_ACTOR, due });
    console.log(JSON.stringify({ event: 'tenant-owed-erasures', tenantId: tenant, ...owed }));
  }
  const [erasure] = (await admin.dueOwedErasures?.(SWEEP_ACTOR, OWED_ERASURE_EARLIEST_NOW, 1, tenant)) ?? [];
  // A ledger whose earliest row left is one this run took as due, at the same next_at, was not moved by its try: a claim
  // or a read that threw, which each row's own try catches and counts as owed. Answering its time would wake the item
  // again within a second, for as long as that fails; `retry` puts the item on its back-off instead. A batch that moved
  // its rows leaves a row the run did not take, so more due goes on at once.
  const took = (taken: readonly { subjectId: string; scopeId: string; nextAt?: string }[], left: { subjectId: string; scopeId: string; nextAt?: string } | undefined) =>
    left !== undefined && taken.some((d) => d.subjectId === left.subjectId && d.scopeId === left.scopeId && d.nextAt === left.nextAt);
  if (took(doors, door) || took(due, erasure)) return 'retry';
  const next = [door?.nextAt, erasure?.nextAt].filter((t): t is string => t !== undefined).map((t) => Date.parse(t)).filter(Number.isFinite);
  return next.length > 0 ? { at: Math.min(...next) } : 'done';
}

/** K-69's safety net (#3540): where the tenants' due-work objects note their earliest row. */
export const TenantDueIndexDO = defineTenantDueIndexDO<Env>();

export const TenantDueWorkDO = defineTenantDueWorkDO<Env>({
  owned: (env, kind, tenant) => kind === 'copies' ? scopeCopyOwnedByTenant(env, tenant) : tenantOwnsDueWork(env, kind),
  meterOnWake: (env) => tenantOwnsDueWork(env, 'meter'),
  index: tenantDueIndexFor,
  noteFirstFor: (env, tenant) => noteFirstSelected(env.TENANT_DUE_INDEX_NOTE_FIRST_TENANT, tenant),
  async run(env, tenant, row) {
    const t = tenantId.parse(tenant);
    const host = hostFor(env);
    const admin = host.admin;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    if (row.kind === 'meter') {
      // The tenant's meter reading of the day, on its object's first alarm of it. Idempotent per day,
      // so a retry after a lost answer writes nothing twice.
      if (!admin.recordWokenMeterDay) return 'done';
      await admin.recordWokenMeterDay(SWEEP_ACTOR, { tenantId: t, at: now });
      // Step 6: after the reading has committed, the tenant's storage samples past retention, where the
      // lake holds them. A failure here is logged and never fails the reading, which stands; the next
      // day's wake, and the pass's prune, try again.
      if (env.STORAGE_PRUNE_ON_WAKE === 'on' && admin.pruneTenantScopeStorage) {
        try {
          const pruned = await admin.pruneTenantScopeStorage(SWEEP_ACTOR, { tenantId: t, at: now, limit: STORAGE_GAUGE_PRUNE_BATCH });
          console.log(JSON.stringify({ event: 'tenant-storage-prune', tenantId: t, ...pruned }));
        } catch (err) {
          console.error('tenant storage prune failed; the pass prunes as before', { tenantId: t, error: err instanceof Error ? err.message : String(err) });
        }
      }
      return 'done';
    }
    if (row.kind === 'hostname') {
      const provisioner = provisionHostnameFor(env);
      if (!provisioner) return 'done';
      const bases = platformBaseDomains(env);
      const onActivated = relayOnActivatedFor(env);
      return runHostnameIssuance({
        admin,
        actor: SWEEP_ACTOR,
        provisioner,
        isCustom: (h) => isCustomHostname(h, bases),
        ...(onActivated ? { onActivated } : {}),
      }, t, row.unit);
    }
    if (row.kind === 'erasures') return runTenantOwedErasures(env, host, t);
    if (row.kind === 'lifecycle') {
      // One retry of the scope's failed delivery, its first after a restore, or a hold's delivery to
      // the deployment that serves it now; the directory's back-off says when the next is.
      const next = await host.retryLifecycle(SWEEP_ACTOR, t, scopeId.parse(row.unit));
      return next === null ? 'done' : { at: next };
    }
    if (row.kind === 'reconcile') {
      // D-83 with D-89: a named environment's scope, armed beside the installs its contract bindings derive
      // from (the directory's `armingReconcile`), is seated as an environment's, with what its pair holds now.
      const record = await admin.getScopeRecord(RECONCILE_ALARM_ACTOR, t, scopeId.parse(row.unit));
      if (record?.vertical && !isPrimaryScope(record)) {
        // No longer an environment's (removed since it was armed): nothing is seated as one.
        if (record.status !== 'active' || (await namedEnvironmentOf(admin, RECONCILE_ALARM_ACTOR, record)) === null) return 'done';
        try {
          await reconcileEnvironmentScope({
            admin: admin as unknown as Parameters<typeof reconcileEnvironmentScope>[0]['admin'],
            actor: RECONCILE_ALARM_ACTOR,
            deploymentFor: deploymentForScopeFor(env),
          }, record);
          return 'done';
        } catch (e) {
          // What the deployment answered is staff's (#2540): logged, and the alarm tries again.
          console.warn(JSON.stringify({ event: 'environment.seat.failed', tenantId: t, scopeId: record.id, message: e instanceof Error ? e.message : String(e) }));
          return 'retry';
        }
      }
      const install = scopeId.parse(row.unit);
      let versionId: string | null = null;
      try {
        return await runOwnedReconcile({
          admin,
          actor: RECONCILE_ALARM_ACTOR,
          reconcile: (tenantOf, scope, target) => ((versionId = target), reconcileOneScope(env, tenantOf, scope, target)),
          cannotReconcile: (refusedBy) => tellCannotReconcile(admin, SWEEP_ACTOR, {
            scopeId: install, vertical: record?.vertical ?? null, scopeType: record?.scopeType ?? HOME_SCOPE_TYPE, versionId: refusedBy,
          }),
        }, t, install);
      } catch (err) {
        await tellReconcileFailure(admin, SWEEP_ACTOR, { scopeId: install, versionId, tries: (row.thrownRuns ?? 0) + 1, err });
        // Still a failed run: the object logs it whole and tries again on its back-off.
        throw err;
      }
    }
    if (row.kind === 'gauge') {
      // One scope's storage reading, handed over by the pass right after its drain woke the scope.
      if (nowMs - row.dueAt > GAUGE_HANDOFF_FRESH_MS) return 'done';
      const record = await admin.getScopeRecord(SWEEP_ACTOR, t, scopeId.parse(row.unit));
      if (!record) return 'done';
      const taken = await takeScopeStorageReading(admin, SWEEP_ACTOR, storageGaugeReadersFor(env, admin), record);
      // Recorded as its attempt either way, as in the pass; the error is the line the pass's digest entry was.
      if (taken?.error !== undefined) console.error('storage gauge reading failed', { tenantId: t, scopeId: record.id, error: taken.error });
      return 'done';
    }
    if (row.kind === 'orphans') {
      // One scope's orphan-attachment visit, handed over by the pass's window: the pass's own visit,
      // under the mode set now, so a sweep turned off since the hand-over visits nothing.
      const phase = orphanAttachmentSweepFor(env, admin, resolveVerticalRefFor(env));
      if (!phase) return 'done';
      const s = scopeId.parse(row.unit);
      // Which run this is. A hand-over that meets a run in flight keeps the row's `dueAt` and moves its
      // `generation`, so two lines alike in both are one run made again (its object was reset under it).
      const run = { tenantId: t, scopeId: s, handedAt: new Date(row.dueAt).toISOString(), generation: row.generation };
      let outcome: OrphanAttachmentOutcome;
      try {
        // A scope gone, inactive or a copy by now is the visit's own refusal, before any deployment is asked.
        outcome = await visitOrphanAttachmentScope(host, SWEEP_ACTOR, phase, { id: s, tenantId: t }, emptyOrphanAttachmentReport(phase.mode));
      } catch (err) {
        // The pass's `attachment-sweep` error, which the failure digest mails; the scope's slot comes round again.
        const error = err instanceof Error ? err.message : String(err);
        console.error('orphan-attachment visit failed', { ...run, error });
        // Staff's row: one filed under the tenant is the tenant's to read (#2540). The digest prints no scope, so the
        // message names it. One a UTC day for a scope: a run made again after its object was reset files no second.
        const operation = 'sweep.attachment-sweep';
        const since = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
        try {
          const told = await admin.listOpsFailures(SWEEP_ACTOR, { operation, scopeId: s, since, limit: 1 });
          if (told.length === 0) await admin.recordOpsFailure({ actor: SWEEP_ACTOR, operation, tenantId: null, scopeId: s, code: null, message: `scope ${s}: ${failureInOurWords(err)}` });
        } catch (e) {
          console.error('orphan-attachment visit: the failure could not be recorded', { tenantId: t, scopeId: s, error: e instanceof Error ? e.message : String(e) });
        }
        return 'done';
      }
      // One line for every visit that came to an answer, one that found nothing included: it writes no
      // admin-log row, so this is its only sign. Never the answer's words, which can name a script.
      console.log('orphan-attachment visit', { ...run, mode: phase.mode, ...orphanVisitLineOf(outcome) });
      return 'done';
    }
    if (row.kind === 'hostname-heal') {
      // The pass heals only under a CF-for-SaaS zone; so does the alarm, which `owned` already asks.
      const provisioner = provisionHostnameFor(env);
      if (!provisioner) return 'done';
      const bases = platformBaseDomains(env);
      return runPlatformHostnameHeal({
        admin,
        actor: SWEEP_ACTOR,
        provisioner,
        isCustom: (h) => isCustomHostname(h, bases),
      }, t, row.unit);
    }
    if (row.kind === 'copies') {
      const resolveRef = resolveVerticalRefFor(env);
      if (!resolveRef) return 'done';
      // A unit other than the tenant (a scoped probe's, from before #3540's probe was retired) is dropped unrun.
      if (row.unit !== tenant || !scopeCopyOwnedByTenant(env, tenant)) return 'done';
      // K-69: the copies a run could not wipe or settle. Every copy is tried first; the run then throws, so the
      // object counts it, and from the third such run in a row staff are told, or at once for a pending copy whose
      // move began long ago (`tellCopyFailures`).
      const failed: FailedCopy[] = [];
      const listScripts = namespaceScriptsFor(env);
      const result = await sweepScopeScriptCopies({ admin, actor: SWEEP_ACTOR, resolveRef, ...(listScripts ? { listScripts } : {}) }, {
        tenantId: t,
        onCopy: (copy, outcome) => {
          if (outcome === 'failed') failed.push({ scopeId: copy.scopeId, moveId: copy.moveId, pending: copy.state === 'pending' });
        },
      });
      if (result.failed) {
        await tellCopyFailures(admin, SWEEP_ACTOR, { failed, tries: (row.thrownRuns ?? 0) + 1 });
        // Still a failed run: the object logs it and tries again on its back-off.
        throw new Error(`${result.failed} of the tenant's scope copies could not be wiped or settled; they are tried again on the back-off`);
      }
      const checkedAt = Date.now();
      const next = await copyDueDirectory(env).nextScopeCopyDue(t, new Date(checkedAt).toISOString());
      if (next === null) return 'done';
      const nextAt = Date.parse(next);
      // An eligible copy can still be live or unrouted. Poll such rows at the old sweep cadence.
      return { at: nextAt <= checkedAt ? checkedAt + 15 * 60_000 : nextAt };
    }
    if (row.kind === 'tenant') {
      const record = await admin.getTenant(SWEEP_ACTOR, t);
      if (!record) return 'done';
      const days = parseRetentionDays(env.TENANT_RETENTION_DAYS);
      const due = tenantReapDueAt(record, days);
      if (due === null || days === undefined) return 'done';
      if (!isTenantReapDue(record, days, nowMs)) return { at: Date.parse(due) };
      const deps = retainedReapDepsFor(env, host);
      const deletingBy = retentionCutoff(days, nowMs);
      try {
        await reapTenantThroughScopes(admin, SWEEP_ACTOR, t, (tenant, scope) =>
          reapRetainedScope(deps, tenant, scope, { whileTenantDeleting: true, deletingBy }), { deletingBy });
      } catch (e) {
        if (!(e instanceof SignInRecordsLeft)) throw e;
        // The scopes are reaped and stay so. One record for staff, then the team is asked at a growing gap:
        // only a script uploaded again or removed changes the answer. A record that fails is tried with the run.
        if (row.heldReason !== 'sign-in-records') {
          await admin.recordOpsFailure({ actor: SWEEP_ACTOR, operation: 'tenant.reap', stage: 'sign-in-records-left', tenantId: t, scopeId: null, code: e.code, message: e.message });
        }
        return { at: nowMs + Math.min(24, 2 ** (row.heldRuns ?? 0)) * 3_600_000, held: 'sign-in-records' };
      }
      return 'done';
    }
    if (row.kind === 'studio') {
      // #4379: the tenant's own studio workspace, removed once the tenant is reaped; retried until it is.
      const days = parseRetentionDays(env.TENANT_RETENTION_DAYS);
      return endTenantStudio({
        admin,
        actor: SWEEP_ACTOR,
        studio: sourceBuildService(env.SOURCE_BUILDER, env.SERVICE_TOKEN, env).tenantWorkspace,
        ...(days === undefined ? {} : { retentionDays: days }),
      }, t, nowMs);
    }
    const s = scopeId.parse(row.unit);
    const record = await admin.getScopeRecord(SWEEP_ACTOR, t, s);
    if (!record || record.status === 'reaped') return 'done';
    const deps = retainedReapDepsFor(env, host);
    if (row.kind === 'snapshot') {
      const due = snapshotReapDueAt(record);
      if (due === null) return 'done';
      if (!isSnapshotReapDue(record, now)) return { at: Date.parse(due) };
      await reapExpiredSnapshot({ ...deps, issuerClient: resolveVerticalForScopeFor(env) }, t, s);
    } else {
      const days = scopeRetentionDays(env.SCOPE_RETENTION_DAYS);
      const due = retentionReapDueAt(record, days);
      if (due === null || days === undefined) return 'done';
      if (!isRetentionReapDue(record, days, nowMs)) return { at: Date.parse(due) };
      try {
        await reapRetainedScope(deps, t, s, { archivedBy: retentionCutoff(days, nowMs) });
      } catch (e) {
        if (e instanceof RetentionErasureOwed) {
          // One record a day for staff, held there against the pass handing the same item over again.
          await admin
            .recordOpsFailure({ actor: SWEEP_ACTOR, operation: 'scope.retention-reap', stage: 'erasure-owed', tenantId: t, scopeId: s, code: 'unavailable', message: e.message })
            .catch((err) => console.error('retention: the record for a scope with an erasure owed could not be written', { tenantId: t, scopeId: s, err }));
          return { at: nowMs + 24 * 3_600_000, held: 'erasure-owed' };
        }
        if (!(e instanceof RetentionNeedsCopy)) throw e;
        // Staff see it as one failure class, and it is asked again tomorrow, held there against the pass handing it
        // over again: no copy is taken here, so a scope waiting for one costs a listing and one record a day.
        await admin.recordOpsFailure({ actor: SWEEP_ACTOR, operation: 'scope.retention-reap', stage: { no_store: 'no-store', backup_window: 'backup-window', no_copy: 'no-copy' }[e.reason], tenantId: t, scopeId: s, code: 'internal', message: e.message }).catch((err) => console.error('retention: the failure record for a scope waiting for a copy could not be written', { tenantId: t, scopeId: s, err }));
        // Once per unbroken wait: on the eighth ask (seven held answers in a row for want of a copy, counted by the due-work row's `heldRuns`, which failed retries do not move), a record of
        // its own kind, which the staff digest mails beside the daily one, so the wait reaches somebody who reads the mail and not only
        // whoever opens the Ops failures view. A fresh handoff that ends the hold starts the count again.
        if (row.heldReason === 'no-copy' && row.heldRuns === RETENTION_WAITING_AFTER_ASKS) {
          await admin.recordOpsFailure({ actor: SWEEP_ACTOR, operation: 'scope.retention-waiting', stage: 'seven-days', tenantId: t, scopeId: s, code: 'internal', message: `scope ${s} has been refused ${row.heldRuns} days running for want of a copy: ${e.message}` }).catch((err) => console.error('retention: the seven-day record for a scope waiting for a copy could not be written', { tenantId: t, scopeId: s, err }));
        }
        return { at: nowMs + 24 * 3_600_000, held: 'no-copy' };
      }
    }
    return 'done';
  },
});

/**
 * The sweep's reap of an expired snapshot fork (preview-and-snapshots.md §3/§9): the ORCHESTRATED
 * delete. Every refusal that can be decided up front comes first (#2285): the reap claim, or no
 * copy the platform cannot reach, and stores that can be named. A refusal throws, the pass records
 * it, and the fork stays routed and whole for the next pass. Then the unroute, the fork's own
 * sign-in clients (#1704, while something still names them), the stores' wipe, the delete through
 * every script that holds it, and the in-process delete for the directory row and audit.
 */
export async function reapExpiredSnapshot(
  deps: {
    host: Pick<ScopeHost, 'admin' | 'deleteSnapshot'>;
    stores: PlatformScopeStores;
    issuerClient: PreviewAuthDeps['issuerClient'];
    resolveRef?: (deploymentRef: string, on: ClientScope | null) => Promise<VerticalClient | undefined>;
    resolveVersion?: (slug: string, versionId: string, actor: PlatformActorId, on: ClientScope | null) => Promise<VerticalClient | undefined>;
    drivers?: readonly StoreDriverRegistration[];
    /** Where the scope's backups are, which its reap gives an end (K-84). Absent where the platform has none. */
    backups?: Pick<ScopeBackupStore, 'endAll'>;
    /** As `reapRetainedScope`'s. */
    provisioner?: Pick<CustomHostnameProvisioner, 'remove'>;
  },
  tenantId: TenantId,
  scopeId: ScopeId,
): Promise<void> {
  const { host, resolveRef, resolveVersion } = deps;
  const actor = SWEEP_ACTOR;
  const rec = await host.admin.getScopeRecord(actor, tenantId, scopeId);
  if (!resolveRef) await assertNoUnreachableScopeCopies(host.admin, actor, tenantId, scopeId);
  // #3314: the sweep listed this fork as expired, but a pin or a renewal can land since. The claim
  // judges the expiry again in its own directory write, before anything below unroutes or wipes,
  // and once it holds, a pin is refused instead. Taken on both branches: it is the fence.
  await claimScopeScriptReap({ admin: host.admin, actor }, tenantId, scopeId, { expiredBy: new Date().toISOString() });
  const fenceStores = rec ? await declaredScopeStoresFence(deps.stores, host.admin, rec, deps.drivers ?? STORE_DRIVERS) : undefined;
  // An expired fork can still be routed: stop routing before the wipe (#2285, L6).
  if (rec) await unrouteScope(host.admin, actor, rec, deps.provisioner);
  // Its own sign-in clients go once nothing routes to it, and before the row (#1704).
  await retireClientsOfReapedScope({ admin: host.admin, actor, issuerClient: deps.issuerClient }, rec);
  if (fenceStores) await fenceStores();
  if (resolveRef) {
    // #1722: a script that predates the delete verb strands its bytes; the reap records it
    // as an ops failure and goes on, so an expired fork is never pinned forever.
    const { storageStranded } = await drainScopeScriptCopies({ admin: host.admin, actor, resolveRef }, tenantId, scopeId);
    if (storageStranded) console.warn(`snapshot reap: storage of ${scopeId} stranded in a script without delete-scope (recorded)`);
  } else if (rec?.vertical && rec.verticalVersionId && resolveVersion) {
    const vertical = await resolveVersion(rec.vertical, rec.verticalVersionId, actor, rec);
    if (vertical) {
      await vertical.deleteScope({ tenantId, scopeId });
      await reapSignInRecords({ admin: host.admin, actor }, tenantId, scopeId, vertical, vertical.scriptRef ?? null, [], false);
    }
  }
  await removeScopeEndingBackups(deps.backups, tenantId, scopeId, () => host.deleteSnapshot(actor, tenantId, scopeId));
}

/** The held answers in a row after which a waiting scope files its one extra record (`scope.retention-waiting`). */
const RETENTION_WAITING_AFTER_ASKS = 7;

/**
 * A scope past its retention that no whole copy taken since its archive holds, or that this platform has no store
 * to hold one in: left archived, with its data. A window is not an approval to skip the copy; a person's reap
 * with `backup: false` is.
 */
export class RetentionNeedsCopy extends Error {
  constructor(readonly scopeId: ScopeId, readonly reason: 'no_copy' | 'no_store' | 'backup_window' = 'no_copy', backupDays?: number) {
    super(
      reason === 'no_store'
        ? `scope ${scopeId} is past its retention but this platform has no backup store to hold a copy, so it was NOT reaped; bind one, or reap it by hand with backup=false`
        : reason === 'backup_window'
          ? `scope ${scopeId} is past its retention but copies are kept ${backupDays} days (SCOPE_BACKUP_RETENTION_DAYS) and ${Math.round(DELETED_SCOPE_BACKUP_TTL_MS / 86_400_000)} are needed, so no copy can outlast the reap: it was NOT reaped and will not be by the window until that setting is ${Math.round(DELETED_SCOPE_BACKUP_TTL_MS / 86_400_000)} or more, or unset; or reap it by hand with backup=false`
          : `scope ${scopeId} is past its retention but no whole copy has been taken since it was archived and since the last erasure in it, so it was NOT reaped; take one from its Backups card`,
    );
    this.name = 'RetentionNeedsCopy';
  }
}

/**
 * A retention reap wipes only what a whole copy holds, taken since the archive, for an archived app and each archived
 * app under it. It takes none itself: a pass that took one for every archived scope, every time, would be the cost this
 * refusal avoids, and a copy that failed or is still running is listed by no store, so it is not a copy. A platform with
 * no store refuses too: a window is not the approval a skipped copy needs. A fork or preview is not an app's data, and a
 * tenant's teardown (`whileTenantDeleting`) is the tenant reap's own rule.
 */
async function requireRetentionCopies(
  deps: { host: Pick<ScopeHost, 'admin'>; backups?: Pick<ScopeBackupStore, 'list' | 'get'>; scopeBackupDays?: number },
  tenantId: TenantId,
  scopeId: ScopeId,
  opts: { whileTenantDeleting?: boolean },
  /** Filled with the epoch each scope's copy was counted at, for the reap to compare again before its first irreversible step. */
  epochs: Map<string, number> = new Map(),
): Promise<void> {
  if (opts.whileTenantDeleting) return;
  for (const child of await unreapedChildrenOf(deps.host.admin, SWEEP_ACTOR, tenantId, scopeId)) {
    await requireRetentionCopies(deps, tenantId, child.id, opts, epochs);
  }
  const rec = await deps.host.admin.getScopeRecord(SWEEP_ACTOR, tenantId, scopeId);
  if (rec?.status !== 'archived' || !isPrimaryScope(rec)) return;
  if (!deps.backups) throw new RetentionNeedsCopy(scopeId, 'no_store');
  // A scope an earlier try of this reap marked had its copies ended before that try began: its copy may be the only one.
  // A reap that wiped a scope with no stores to mark, ended its copies and failed leaves it unmarked with only ended copies: the
  // retention check refuses it daily, recorded for staff, until they finish it by hand (a person's reap goes on, as the route's does).
  const marked = (await deps.host.admin.scopeStoresFencedAt(SWEEP_ACTOR, tenantId, scopeId)) !== null;
  // An age prune at `SCOPE_BACKUP_RETENTION_DAYS` deletes a copy whatever end the reap gave it: under the reap's 30 days no copy can count.
  if (deps.scopeBackupDays !== undefined && deps.scopeBackupDays * 86_400_000 < DELETED_SCOPE_BACKUP_TTL_MS - 60_000) throw new RetentionNeedsCopy(scopeId, 'backup_window', deps.scopeBackupDays);
  // A copy counts only if it was taken at the epoch the scope is at now: an erasure moves it after its rows change, so a copy
  // from before one (or begun across one) is one behind, and a copy written before the field has none.
  const epoch = await deps.host.admin.scopeErasureEpoch(SWEEP_ACTOR, tenantId, scopeId);
  epochs.set(scopeId, epoch);
  if (!(await wholeCopySinceArchive(deps.backups, tenantId, rec, undefined, marked, deps.scopeBackupDays, epoch))) throw new RetentionNeedsCopy(scopeId);
}

/**
 * A scope past its retention with a subject erasure still owed at it or at a scope under it: left archived until
 * the erasure is done, so nothing the erasure has yet to reach (a copy among them) outlives the app with the person
 * in it. The message names the scope and how many are owed, never who.
 */
export class RetentionErasureOwed extends Error {
  constructor(readonly scopeId: ScopeId, readonly owed: number) {
    super(`scope ${scopeId} is past its retention but ${owed} subject erasure${owed === 1 ? ' is' : 's are'} still owed at it or a scope under it, so it was NOT reaped; it is asked again daily, and reaped once they are done`);
    this.name = 'RetentionErasureOwed';
  }
}

/** Refuses a retention reap of `scopeId` while an erasure is owed at it or at any scope under it, read in one list. */
async function refuseWhileErasureOwed(admin: Pick<HostAdmin, 'owedErasures'> & Parameters<typeof unreapedChildrenOf>[0], tenantId: TenantId, scopeId: ScopeId): Promise<void> {
  if (!admin.owedErasures) return;
  const owed = await admin.owedErasures(SWEEP_ACTOR, tenantId);
  if (owed.erasures.length === 0 && owed.dependents.length === 0) return;
  const family = new Set<string>();
  const walk = async (id: ScopeId): Promise<void> => {
    family.add(id);
    for (const child of await unreapedChildrenOf(admin, SWEEP_ACTOR, tenantId, id)) await walk(child.id);
  };
  await walk(scopeId);
  // A row owed for the mark alone holds nothing: what it waits for is in the scripts this removal clears.
  const n = owed.erasures.filter((r) => family.has(r.scopeId) && !owedForTheMarkAlone(r.reason)).length +
    owed.dependents.filter((r) => family.has(r.scopeId)).length;
  if (n > 0) throw new RetentionErasureOwed(scopeId, n);
}

/**
 * The sweep's reap of a scope past its retention (control-plane.md §4.4), which the tenant reap
 * composes (§4.8): every refusal that can be decided up front, as `reapExpiredSnapshot` takes them, the
 * stores' fence, the delete through every script that holds it, then the in-process reap for the
 * directory transition and audit. A refusal throws, the pass records it, and the scope stays as it was
 * for the next pass. A fence cannot be undone, so the claim comes first.
 */
export async function reapRetainedScope(
  deps: {
    host: Pick<ScopeHost, 'admin'>;
    stores: PlatformScopeStores;
    resolveRef?: (deploymentRef: string, on: ClientScope | null) => Promise<VerticalClient | undefined>;
    resolveVersion?: (slug: string, versionId: string, actor: PlatformActorId, on: ClientScope | null) => Promise<VerticalClient | undefined>;
    drivers?: readonly StoreDriverRegistration[];
    /**
     * #3261, D-72: remove a managed tenant's client and place at its manager's auth-servers
     * (`removeManagedSignIn`). A throw stops the reap before anything is wiped, and the next pass
     * retries it.
     */
    removeManagedSignIn?: (tenantId: TenantId, scopeId: ScopeId, commit: () => Promise<void>) => Promise<unknown>;
    /** D-94: where a scope's studio workspace is deleted (`reapedWorkspaceOf`). A throw leaves the scope to the next pass. */
    sourceBuilds?: Pick<import('@substrat-run/contracts').SourceBuildService, 'scopeWorkspace'>;
    /**
     * Where the scope's backups are, which its reap gives an end (K-84). Absent where the platform has none.
     * Present, a retention reap wipes a scope only on a whole copy taken since its archive (`RetentionNeedsCopy`).
     */
    backups?: Pick<ScopeBackupStore, 'endAll' | 'list' | 'get'>;
    /** Removes a custom domain's Cloudflare object with its row. A throw keeps the row, and the next pass retries. */
    provisioner?: Pick<CustomHostnameProvisioner, 'remove'>;
  },
  tenantId: TenantId,
  scopeId: ScopeId,
  /** The tenant sweep's reap: the mark holds the tenant to `deleting`, so an un-delete that got in first stops it (D-71). */
  opts: { whileTenantDeleting?: boolean; archivedBy?: string; deletingBy?: string; owedChecked?: boolean; copiesChecked?: boolean } = {},
  /** The epochs the retention check counted copies at (`requireRetentionCopies`), carried to the family's children. */
  epochs: Map<string, number> = new Map(),
): Promise<void> {
  const { host, resolveRef, resolveVersion } = deps;
  const actor = SWEEP_ACTOR;
  // Before anything of the family is touched: no automatic removal while an erasure is owed at it. A tenant's teardown
  // is a person's deletion, and settles what it owes when its scopes are gone.
  if (!opts.whileTenantDeleting && !opts.owedChecked) await refuseWhileErasureOwed(host.admin, tenantId, scopeId);
  // #2995 (K-64): a child does not outlive its parent, and the directory refuses a parent's reap while
  // a child of it is not reaped. Archiving the parent archived its children, so each is past the same
  // retention: reaped first, through this same sequence. A refused child stops the parent's reap, and
  // the pass records it.
  // The copies come first, for the whole family: an app is never half gone while its parent waits for a copy.
  if (!opts.copiesChecked) await requireRetentionCopies(deps, tenantId, scopeId, opts, epochs);
  // Every scope of the family again, before the first child is reaped: an erasure that landed since the check stops the
  // family whole, rather than the parent after its children are gone.
  if (!opts.copiesChecked) {
    for (const [id, counted] of epochs) {
      if ((await host.admin.scopeErasureEpoch(actor, tenantId, id as ScopeId)) !== counted) throw new RetentionNeedsCopy(id as ScopeId);
    }
  }
  for (const child of await unreapedChildrenOf(host.admin, actor, tenantId, scopeId)) {
    await reapRetainedScope(deps, tenantId, child.id, { ...opts, owedChecked: true, copiesChecked: true }, epochs);
  }
  // An erasure that landed after the check left the counted copy one epoch behind: stop before anything irreversible.
  const counted = epochs.get(scopeId);
  if (counted !== undefined && (await host.admin.scopeErasureEpoch(actor, tenantId, scopeId)) !== counted) throw new RetentionNeedsCopy(scopeId);
  const rec = await host.admin.getScopeRecord(actor, tenantId, scopeId);
  // D-94: before the claim, which cannot be undone, so a build running there leaves the scope whole.
  const workspace = rec ? await reapedWorkspaceOf({ admin: host.admin, actor }, deps.sourceBuilds, rec) : undefined;
  if (resolveRef) await claimScopeScriptReap({ admin: host.admin, actor }, tenantId, scopeId);
  else await assertNoUnreachableScopeCopies(host.admin, actor, tenantId, scopeId);
  // Past its retention it is archived, so the router no longer serves it; its names are released below, once the reap is committed.
  // Built here, before it runs, so its stores are named (a refusal) before anything is touched.
  const mark = () => host.admin.markScopeStoresFenced(actor, tenantId, scopeId, opts);
  const fence = rec ? await declaredScopeStoresFence(deps.stores, host.admin, rec, deps.drivers ?? STORE_DRIVERS, mark) : null;
  // #3261: past every refusal that touches nothing, and BEFORE the fence, whose run wipes the
  // stores: an auth-server that cannot be reached stops the reap with nothing wiped. The fence's
  // mark commits the reap first (it refuses unless the scope is still archived and, for a tenant
  // reap, the tenant still deleting, and then blocks both recoveries), so a recovery either got in
  // first and keeps its client, or cannot land while the client is deleted.
  if (deps.removeManagedSignIn) await deps.removeManagedSignIn(tenantId, scopeId, mark);
  // The directory deadline still applies when there are no declared stores or managed clients.
  if (opts.archivedBy !== undefined || opts.deletingBy !== undefined) await mark();
  if (fence) await fence();
  // Before the scope is `reaped`: a retry skips a reaped scope, so a name left then stays bound.
  await unrouteScope(host.admin, actor, { tenantId, id: scopeId }, deps.provisioner);
  if (resolveRef) {
    // As the snapshot reap above: a stranded script is recorded, then the reap goes on.
    // A team's removal wipes what staff kept too, and says which; a person's reap refuses instead.
    const { storageStranded } = await drainScopeScriptCopies({ admin: host.admin, actor, resolveRef }, tenantId, scopeId,
      { recordKeptWiped: opts.whileTenantDeleting });
    if (storageStranded) console.warn(`retention reap: storage of ${scopeId} stranded in a script without delete-scope (recorded)`);
  } else if (rec?.vertical && rec.verticalVersionId && resolveVersion) {
    const vertical = await resolveVersion(rec.vertical, rec.verticalVersionId, actor, rec);
    if (vertical) {
      await vertical.deleteScope({ tenantId, scopeId });
      await reapSignInRecords({ admin: host.admin, actor }, tenantId, scopeId, vertical, vertical.scriptRef ?? null, [], false);
    }
  }
  await workspace?.remove(mark);
  // Automated retention / tenant-teardown reap: force past the bound-hostname guard
  // (that guard stops the interactive per-scope mistake, not the aged-out sweep).
  await removeScopeEndingBackups(deps.backups, tenantId, scopeId, () => host.admin.reapScope(actor, tenantId, scopeId, { force: true }));
}

/** Each declared store's size, for the storage gauge (#2207). Refuses as the fence does. */
export async function declaredStoreSizes(
  env: PlatformStoreEnv,
  admin: StoreReadAdmin,
  scope: Scope,
  drivers: readonly StoreDriverRegistration[] = STORE_DRIVERS,
): Promise<{ binding: string; bytes: number }[]> {
  if (!scope.vertical) return [];
  const stores = await scopeStoresOf(admin, SWEEP_ACTOR, scope, drivers);
  if (stores.length === 0) return [];
  return platformStoresFor(env).sizeStores({ tenantId: scope.tenantId, scopeId: scope.id, vertical: scope.vertical, stores });
}

/**
 * Drain one scope's pending platform-intents now: pull them from the vertical's
 * `/internal` surface (its DO lives in the vertical's deployment, K-31), execute each
 * with platform authority via the registered handlers, settle back. The unit shared by
 * the 15-minute cron sweep (reliability) and the router kick (latency, platform-intents.md
 * §"router kick") — a vertical whose response carried `x-substrat-platform-request` gets
 * drained in seconds instead of at the next sweep. A scope with no bound deployment drains
 * nothing. The identity is inherent: the tenant/vertical come from THIS directory's record
 * for the scope, never from the caller, so the intents executed are only ever the scope's own.
 */
/**
 * Re-run one scope's provision in the vertical's own deployment (#1172).
 *
 * The sweep decides WHICH scopes (bound version ahead of the one their provision last
 * ran against) and records the receipt; this is only the reach — the same
 * `/internal/reconcile` hop the console's "Re-run provisioning" button takes, carrying
 * the same authoritative platform state.
 *
 * Throws on refusal rather than swallowing: the sweep counts a failure, leaves the scope
 * unmarked, and retries it next pass. A silent success here would mark a scope
 * provisioned that never was.
 */
async function reconcileOneScope(
  env: Env,
  t: TenantId,
  s: ScopeId,
  expected: string,
): Promise<'unsupported' | ReconcileOutcome> {
  const host = hostFor(env);
  const rec = await host.admin.getScopeRecord(SWEEP_ACTOR, t, s);
  /**
   * Both of these THROW rather than returning quietly, and the difference matters more
   * than it looks: the sweep marks a scope provisioned when this resolves. A silent
   * return would therefore write a receipt for a reconcile that never ran — and the
   * scope would stop retrying once its deployment finally appeared, which is the exact
   * failure this whole feature exists to prevent, reintroduced one layer down.
   *
   * An active scope whose vertical resolves no deployment is genuinely broken (it
   * cannot serve a request either), so saying so once per pass is a diagnosis rather
   * than noise.
   */
  if (!rec?.vertical) throw new Error(`scope ${s} is bound to no app — nothing to reconcile`);
  const reached = await deploymentForScopeFor(env)(rec);
  if (!reached) {
    throw new Error(`no deployment is bound for app '${rec.vertical}' — cannot reconcile`);
  }
  // #1653: the sweep records `expected` when this resolves, so it must be the version of
  // the deployment actually reached — refused BEFORE the call, so the wrong code's hook
  // does not run either. Read the pointer only when the serving script was the rung.
  // A failed read names the bound version, which picks no script: the line below refuses a mismatch and the sweep retries.
  const serving =
    reached.via === 'serving-script'
      ? await host.admin.verticalServing(SWEEP_ACTOR, rec.vertical).catch(() => null)
      : null;
  assertReconcileReaches(s, expected, versionReachedAt(reached.via, rec, serving));
  const client = reached.client;
  const payload = await reconcilePayloadFor(
    host.admin as unknown as Parameters<typeof reconcilePayloadFor>[0],
    SWEEP_ACTOR,
    { tenantId: t, id: s, vertical: rec.vertical },
    // #2071: the version just asserted reached, so the shapes are that version's reviewed ones.
    expected,
  );
  return reconcileReachedScope(host.admin, rec, client, payload, { scope: rec, reached });
}

/**
 * The sweep's reconcile once a deployment is reached (#1172): the reconcile call, carrying
 * the directory's recorded OFF positions into the seat's own unit (#1742), then the re-assert
 * after it as the fallback for a deployment built before that (#1674). A re-assert failure
 * fails the scope for this pass, so the sweep writes no receipt for a scope it left on.
 * Exported so the sweep's own path is tested, not only the helper it goes through.
 */
export async function reconcileReachedScope(
  admin: Parameters<typeof reconcileThenReassert>[0] & Parameters<typeof releaseReconciledCopy>[0]['admin'],
  /** The scope as it was read to find `client`. */
  scope: Parameters<typeof reconcileThenReassert>[2],
  client: Pick<VerticalClient, 'reconcileInstance'> & Parameters<typeof reconcileThenReassert>[3],
  payload: Awaited<ReturnType<typeof reconcilePayloadFor>>,
  /** How the deployment was chosen, by which a mark it answers on the scope's live store is settled. */
  chosen?: { scope: Parameters<typeof releaseReconciledCopy>[1]; reached: Parameters<typeof releaseReconciledCopy>[2] },
): Promise<'unsupported' | ReconcileOutcome> {
  const outcome = await reconcileThenReassert(admin, SWEEP_ACTOR, scope, client, 'reconcile', (carry) =>
    reconcileOrUnsupported(() =>
      client.reconcileInstance({
        tenantId: scope.tenantId,
        scopeId: scope.id,
        entitlements: payload.entitlements as never,
        identityLinks: payload.identityLinks as never,
        connectionGrants: payload.connectionGrants as never,
        connectionEntityGrants: payload.connectionEntityGrants as never,
        connectionKeys: payload.connectionKeys as never,
        ...(payload.entityGrants ? { entityGrants: payload.entityGrants } : {}),
        // #2263: a vertical with no owner of record still seats what its version declares.
        ownerless: 'seat',
        // #1742: the recorded-off modules, switched off in the deployment's own unit.
        ...carry,
      }),
    ),
  );
  if (chosen) await releaseReconciledCopy({ admin, actor: SWEEP_ACTOR }, chosen.scope, chosen.reached, outcome);
  // #2185: with whether it finished the version's retirements, for the receipt the sweep writes.
  return outcome === 'unsupported' ? 'unsupported' : reconcileOutcomeOf(payload.entityGrants, outcome, payload.entitlements);
}

/**
 * The sweep's guard against recording a receipt for a hook that did not run (#1653): the
 * deployment a scope's ladder reached must run the version the sweep will record. It can
 * differ when the serving ref does not resolve and the ladder falls back to the bound
 * version's deployment — whose hook, run and recorded as the served version's, would
 * leave the scope looking repaired while the code it runs was never provisioned for.
 * Throws, so the sweep counts it `failed`, writes nothing, and asks again next pass.
 */
export function assertReconcileReaches(scopeId: ScopeId, expected: string, reached: string | null): void {
  if (reached !== expected) {
    throw new Error(
      `scope ${scopeId} runs ${expected}, but the deployment it resolved to runs ` +
        `${reached ?? 'a version the platform cannot name'} — not reconciling it against other code`,
    );
  }
}

/**
 * Which scopes a router kick's intent drain runs in, each with its record read once (the drain
 * takes it rather than reading it again). The routed scope always, as a kick always did; and the
 * scope the response named (`PLATFORM_REQUEST_HEADER`'s value), when it is another: a worker
 * serving several scopes under one hostname picks the scope per request, so a request may have
 * committed intents in both. The header holds one value, so of several non-routed scopes only the
 * last one named is reached here; the sweep drains the rest.
 *
 * The named scope is honoured only when it is an active, primary install of the routed scope's
 * tenant and vertical, and the routed scope is one too — the response is tenant code, so it may
 * move the drain between its own deployment's live scopes and nowhere else: never into a preview
 * or a fork (#2005), which run other code.
 */
export async function intentScopesOf(
  env: Env,
  t: TenantId,
  routed: ScopeId,
  named: unknown,
  /** The request's read of the routed scope, taken for it in place of a read of its own. */
  routedRead?: RoutedScopeRead,
): Promise<{ scopeId: ScopeId; rec: Scope | undefined; unread?: true }[]> {
  const admin = hostFor(env).admin;
  const parsed = scopeId.safeParse(named);
  const unread = new Set<ScopeId>();
  const other = parsed.success && parsed.data !== routed ? parsed.data : null;
  // A read that fails leaves its scope's intents to the sweep; said, so a kick that drained
  // nothing is not read as a scope with nothing pending.
  const read = (s: ScopeId) =>
    (routedRead?.named(t, s) ? routedRead.read() : admin.getScopeRecord(SWEEP_ACTOR, t, s)).catch((err: unknown) => {
      console.warn('router kick: a scope record could not be read; the sweep is the backstop', {
        scopeId: s,
        err: err instanceof Error ? err.message : String(err),
      });
      unread.add(s);
      return undefined;
    });
  const [routedRec, namedRec] = await Promise.all([read(routed), other ? read(other) : undefined]);
  const scopes: { scopeId: ScopeId; rec: Scope | undefined; unread?: true }[] = [{ scopeId: routed, rec: routedRec, ...(unread.has(routed) ? { unread: true as const } : {}) }];
  if (other && sameDeploymentScope(routedRec, namedRec)) scopes.push({ scopeId: other, rec: namedRec });
  return scopes;
}

/**
 * Both scopes on record, in one tenant, under one vertical, and both active primary installs: the
 * test `intentScopesOf` applies before it drains a response-named scope.
 */
export function sameDeploymentScope(
  routed: Pick<Scope, 'tenantId' | 'vertical' | 'status' | 'kind' | 'forkedFrom'> | null | undefined,
  named: Pick<Scope, 'tenantId' | 'vertical' | 'status' | 'kind' | 'forkedFrom'> | null | undefined,
): boolean {
  const live = (s: Pick<Scope, 'status' | 'kind' | 'forkedFrom'>) => s.status === 'active' && isPrimaryScope(s);
  return (
    !!routed?.vertical && !!named && named.tenantId === routed.tenantId && named.vertical === routed.vertical && live(routed) && live(named)
  );
}

/**
 * What one router kick asks for (#1705 PR 2), read off `/internal/drain-scope`'s body. The
 * router says which flags the vertical's response raised: `platformRequests` (drain the scope's
 * intents) and `exports` (run the scope's outgoing cross-vertical edges). A router that predates
 * the flags sends neither and means the intent drain, which is all a kick used to be. Only a
 * literal `true` asks for the edges: they cost a directory read and scope calls, so anything else
 * is read as not asking.
 */
export function drainKickOf(body: {
  platformRequests?: unknown;
  exports?: unknown;
  events?: unknown;
  broker?: unknown;
  brokerEnvironments?: unknown;
  lake?: unknown;
  peerIntent?: unknown;
  peerCall?: unknown;
}): {
  intents: boolean;
  exports: boolean;
  events: boolean;
  broker: boolean;
  brokerEnvironments: boolean;
  lake: boolean;
  peerIntent: PlatformRequestId | null;
  peerCall: PlatformRequestId | null;
} {
  const legacy = body.platformRequests === undefined && body.exports === undefined && body.events === undefined;
  // K-69: `events` is a scope's own wake asking for its lake shipment (`scope-wake.ts`).
  // A5 (#3471): `broker` is a delivery broker's live receiver asking for the scope's intents.
  return {
    intents: legacy || body.platformRequests === true,
    exports: body.exports === true,
    events: body.events === true,
    broker: body.broker === true,
    // #3639: the asking scope names its environment's broker when told one. A broker's own kick is
    // from a script that does: a named environment's broker exists only because its scope did.
    brokerEnvironments: body.brokerEnvironments === true || body.broker === true,
    // A6 (#3472): a broker's lake receiver asking for the scope's events to be shipped now. Only a
    // broker's own ask counts: anything else asking for `lake` is an ordinary kick.
    lake: body.broker === true && body.lake === true,
    // D-90 (§5): a broker's peer receiver asking for ONE queued peer call to be delivered now. Only a
    // broker's own ask, naming a well-formed intent id; anything else asks for no delivery.
    peerIntent: body.broker === true ? (platformRequestId.safeParse(body.peerIntent).data ?? null) : null,
    // D-90 (§5): a broker's live receiver asking for the scope's drain as its delivery of ONE queued peer
    // call, which it names: the way back from the broker's peer receiver. Only a broker's own ask.
    peerCall: body.broker === true ? (platformRequestId.safeParse(body.peerCall).data ?? null) : null,
  };
}

/**
 * A5 (#3471): the delivery mode a scope is told on its wake's answer: its tenant's, for an active,
 * primary install of a vertical; `off` for anything else (a preview, a fork, a scope not on record),
 * which therefore never hands off (#2005). `deliveryOfScope` is the same rule with a named
 * environment's scope in it.
 */
export function deliveryModeForScope(env: Pick<Env, 'AUTH_SERVER_MAIL_BROKER_APP'>, rec: Scope | null | undefined): DeliveryBrokerMode {
  return deliveryOfScope(env, rec).mode;
}

/**
 * #3639 (D-83): the delivery a scope is told, and the environment whose broker it hands off to. An
 * install is production's, as before, and its answer names no environment. The scope of a named
 * environment given connections of its own (`reach` `own`, the directory's `connectionReach`) is
 * told its tenant's mode and the environment's name, so it hands off to that environment's broker
 * and never production's. Every other scope is `off`, and so is a named environment's scope whose
 * reach was not read: a caller passes `reach` only for a scope that can name an environment's broker
 * (`drainKickOf`'s `brokerEnvironments`), since one from before would hand off to production's.
 */
export function deliveryOfScope(
  env: Pick<
    Env,
    | 'DELIVERY_BROKER_LAKE'
    | 'DELIVERY_BROKER_LAKE_ENVIRONMENTS'
    | 'DELIVERY_DRAIN_RETIRED'
    | 'DELIVERY_BROKER_RELAY'
    | 'ENVIRONMENT_BROKER_RELAY'
    | 'DELIVERY_BROKER_PEER'
    | 'ENVIRONMENT_QUEUED_PEER_CALLS'
    | 'SUPERVISOR_RELAY_SERVICE'
    | 'AUTH_SERVER_MAIL_BROKER_APP'
    | 'AUTH_SERVER_MAIL_BROKER_SERVICE'
    | 'PLATFORM_DRAIN_KICK'
    | 'SUBSTRAT_OUTBOX_STREAM'
    | 'DISPATCH'
    | 'PLATFORM_SECRET'
  >,
  rec: Scope | null | undefined,
  reach?: ConnectionReach,
  switches = deliveryBrokerSwitchesOf(env),
): { mode: DeliveryBrokerMode; environment?: string; lake?: true; relay?: true; peer?: true; issuerMail?: true; drainRetired?: true } {
  if (!rec) return { mode: 'off' };
  const environment = deliveryEnvironmentOf(rec, reach);
  if (environment === null) return { mode: 'off' };
  const mode = switches.modeFor(rec.tenantId, rec.vertical);
  if (mode === 'off') return { mode };
  const named = environment === PRODUCTION_ENVIRONMENT ? {} : { environment };
  // G (#3473): only where the scope is live, which `drainRetiredFor` already requires of the tenant.
  const retired = switches.drainRetiredFor(rec.tenantId, rec.vertical) ? { drainRetired: true as const } : {};
  // K-74: the issuer whose mail the broker carries is live in production where the control plane routes
  // its mail to its broker; any other issuer scope hands nothing off.
  if (isIssuerMailBrokerApp(env, rec.vertical)) {
    return environment === PRODUCTION_ENVIRONMENT && issuerMailBrokerFor(env)?.app === rec.vertical
      ? { mode, issuerMail: true, ...retired }
      : { mode: 'off' };
  }
  // A6 (#3472): the lake is the broker's for a scope whose tenant and app are switched on, where this
  // deployment ships the lake from the scope's drain object. A named environment's scope needs its
  // own opt-in as well (`DELIVERY_BROKER_LAKE_ENVIRONMENTS`); without it, its events stay the drain's.
  const lake = switches.lakeFor(rec.tenantId, rec.vertical, environment) && lakeShipsFromDrainObject(env) ? { lake: true as const } : {};
  // K-74: the relay is owed this scope's events where its tenant and app are switched on and the
  // uploader gives scripts a relay at all (`supervisorRelayUploadOptions`). A named environment's
  // scope needs its own opt-in as well (`ENVIRONMENT_BROKER_RELAY`, D-83).
  const relay =
    switches.relayFor(rec.tenantId, rec.vertical, environment) && supervisorRelayUploadOptions(env).supervisorRelay ? { relay: true as const } : {};
  // D-90 (§5): the broker delivers this scope's queued peer calls itself, through `peerIntent` below,
  // where its tenant and app are switched on. A named environment's only where its calls are placed at all.
  const peer = switches.peerFor(rec.tenantId, rec.vertical, environment) ? { peer: true as const } : {};
  return { mode, ...named, ...lake, ...relay, ...peer, ...retired };
}

type IssuerMailBrokerEnv = Pick<Env, 'AUTH_SERVER_MAIL_BROKER_APP' | 'AUTH_SERVER_MAIL_BROKER_SERVICE' | 'PLATFORM_DRAIN_KICK'>;

function isIssuerMailBrokerApp(env: Pick<Env, 'AUTH_SERVER_MAIL_BROKER_APP'>, app: string | null): boolean {
  return app !== null && (app === env.AUTH_SERVER_MAIL_BROKER_APP?.trim() || app.split('/').at(-1) === 'auth-server');
}

function issuerMailBrokerFor(env: IssuerMailBrokerEnv): { app: string; service: string } | undefined {
  const app = verticalSlug.safeParse(env.AUTH_SERVER_MAIL_BROKER_APP?.trim());
  const service = env.AUTH_SERVER_MAIL_BROKER_SERVICE?.trim();
  if (!app.success || !service || !/^[a-z0-9][a-z0-9-]*$/.test(service) || !env.PLATFORM_DRAIN_KICK) return undefined;
  return { app: app.data, service };
}

/**
 * What a drain ask is answered, whichever door it came through: `/internal/drain-scope` behind the
 * platform credential, and `ScopePrompts` behind a binding that names the app. `known` is the scope's
 * directory record when the door already read it, which spares the reads below.
 */
export async function drainScopeAnswer(env: Env, raw: unknown, known?: Scope, routedRead?: RoutedScopeRead): Promise<Response> {
  const body = raw as {
    tenantId?: unknown;
    scopeId?: unknown;
    platformRequests?: unknown;
    exports?: unknown;
    events?: unknown;
    namedScopeId?: unknown;
    broker?: unknown;
    brokerEnvironments?: unknown;
    lake?: unknown;
    peerIntent?: unknown;
    peerCall?: unknown;
    source?: unknown;
    [PLATFORM_BROKER_PEER_HANDOVER_MARK]?: unknown;
    awaits?: unknown;
  };
  const ids = tenantId.safeParse(body.tenantId);
  const sids = scopeId.safeParse(body.scopeId);
  if (!ids.success || !sids.success) {
    return refuse('validation_failed', 'tenantId and scopeId (ULIDs) are required');
  }
  // A store a move loaded and did not open, asking for that: it has no work to drain while it is shut, so it asks nothing else.
  if (body.awaits === true) {
    const resolveRef = resolveVerticalRefFor(env);
    if (!resolveRef) return refuse('unavailable', 'this control plane reaches no script; ask again');
    return Response.json({ opened: await openRoutedStore({ admin: hostFor(env).admin, actor: SWEEP_ACTOR, resolveRef }, { tenantId: ids.data, scopeId: sids.data }) });
  }
  const kick = drainKickOf(body);
  // Runs inline: the router backgrounds this call with `ctx.waitUntil`, so completing the
  // drain here is what keeps the subrequest alive long enough to actually settle the intents.
  // `attempted` is for the sweep's second drain (#2431); the router is answered as before.
  // The routed scope's report is the answer, as it always was; a response-named scope's drain
  // runs after it and is reported beside it.
  let report: ScopeDrainReport & { named?: ScopeDrainReport } = { drained: 0, done: 0, failed: 0, pending: 0 };
  let routedRec: Scope | undefined | null = null;
  // K-69: who owns each phase, which a scope's own wake reads to decide whether to keep asking.
  // The router ignores it.
  const owners = scopeWakeAnswerFor(env);
  // A5 (#3471): the routed scope's delivery mode, which its wake learns from this answer, from the
  // record the intent drain reads anyway (read here alone for a kick that drains no intents).
  const intentScopes = !kick.intents
    ? null
    : known
      ? [{ scopeId: sids.data, rec: known }]
      : await intentScopesOf(env, ids.data, sids.data, body.namedScopeId, routedRead);
  let unread = intentScopes?.[0]?.unread === true;
  const modeRec =
    known ??
    (intentScopes
      ? intentScopes[0]!.rec
      : await (routedRead?.named(ids.data, sids.data) ? routedRead.read() : hostFor(env).admin.getScopeRecord(SWEEP_ACTOR, ids.data, sids.data)).catch(() => {
          unread = true;
          return undefined;
        }));
  // D-90 (§5): judged without its record the scope is off, and a broker told so lets go of the queued peer call it names.
  if (unread && kick.broker && (kick.peerIntent || kick.peerCall)) return refuse('unavailable', "the scope's record could not be read now; the broker retries");
  routedRec = modeRec ?? null;
  // #3639: a named environment's scope is told its environment, only when it can name that
  // environment's broker; one from before is told `off`, as every preview was.
  const reach = modeRec && kick.brokerEnvironments && !isPrimaryScope(modeRec)
    ? await hostFor(env).admin.connectionReach(SWEEP_ACTOR, ids.data, sids.data).catch(() => 'none' as const)
    : undefined;
  // K-73: the broker verdict read for `modeRec`, carried to the run with it, so the run reads it once.
  const verdicts: VerdictMemo = {};
  // A held scope has no delivery of its own. Its queued peer call waits at its broker, so the ask for one is judged as the scope will be.
  const delivery = await effectiveDeliveryOfScope(env, kick.peerIntent ? asReturned(modeRec) : modeRec, reach, verdicts);
  const routedVerdict = (rec: Scope | undefined) => (rec !== undefined && rec === modeRec ? verdicts.verdict : undefined);
  const broker = delivery.mode;
  // A live tenant's scope keeps looking on its back-off (`scope`): a kick of its own then runs
  // what its broker has not asked for within the hold, which is the backstop.
  // #3540 (c): whether this ask is the backstop of a lake the pass leaves outside its own hour, a retired scope's
  // included (its kick has what its broker left behind shipped), and answered `pass` again once the last run found only
  // rows the lake refuses.
  const lakeBackstopBase =
    kick.events && body.source === 'scope' && delivery.lake === true && Boolean(modeRec?.vertical) && modeRec?.status === 'active' && lakeBackstopSelects(env, modeRec!.vertical!);
  const lakeBackstopAsk = lakeBackstopBase;
  const refusedOnly = lakeBackstopBase && (await lakeRefusedOnlyOf(env, ids.data, sids.data));
  // A held scope's intents are not its to ask for now: nothing runs them until it is back, and then its drain
  // object does (`RETURNED_KICK`). Answered `scope` it would ask on its back-off for as long as it is held, so it is
  // answered `pass` below, where the kick was taken.
  const heldNow = Boolean(env.PLATFORM_DRAIN_KICK) && modeRec !== undefined && HELD_SCOPE_STATUSES.has(modeRec.status);
  const wake = {
    ...owners,
    ...(broker === 'live' ? { platformRequests: 'scope' as const } : {}),
    // Its events stay the scope's own to ask for, on its back-off, while any are left: the kick leaves a young
    // event to the broker, so the ask that finds it older than the hold is the one that ships it. Answered `pass`
    // the scope would not ask again for an hour, and the pass visits it only in its own hour.
    ...(lakeBackstopAsk && !refusedOnly ? { events: 'scope' as const } : {}),
    broker,
    ...(delivery.environment ? { brokerEnvironment: delivery.environment } : {}),
    // A6 (#3472): the scope hands its events off owed to the lake, while this stays true.
    ...(delivery.lake ? { brokerLake: true as const } : {}),
    // K-74: and owed to the relay, which hands each event to the tenant's importing apps.
    ...(delivery.relay ? { brokerRelay: true as const } : {}),
    // D-90 (§5): and its queued peer calls owed to the broker's own delivery.
    ...(delivery.peer ? { brokerPeer: true as const } : {}),
  };
  // A broker asks for the drain only while its app is live for this tenant: otherwise it is the drain's again.
  if (kick.broker && (broker !== 'live' || delivery.issuerMail)) return Response.json({ ...report, wake, broker: 'declined' });
  // D-90 (§5): a broker's peer receiver asking for one queued peer call. Delivered here, through the
  // drain's own step, only while this scope's peer calls are the broker's; otherwise, and whatever this
  // control plane cannot do, the answer hands the call to the drain (`owned: false`), which is the path
  // that ran before. Nothing here settles: the broker settles the answer in the scope.
  if (kick.peerIntent) {
    if (!delivery.peer || !modeRec) return Response.json({ ...report, wake, peer: { owned: false } });
    if (modeRec.status !== 'active') return Response.json({ ...report, wake, peer: delivery.peerRetired ? heldPeerCall(modeRec.status, Date.now()) : { owned: false } });
    const peer = await deliverBrokerPeerIntent(env, modeRec, kick.peerIntent, delivery, reach).catch((err: unknown): PeerIntentAnswer | null => {
      // Nothing but the broker runs the calls of a scope whose drain runs none: a failure is its to retry.
      if (delivery.peerRetired) {
        console.error('broker peer delivery: failed, and the broker retries it', { scopeId: sids.data, err: err instanceof Error ? err.message : String(err) });
        return null;
      }
      console.error('broker peer delivery: handed to the drain', { scopeId: sids.data, err: err instanceof Error ? err.message : String(err) });
      return { owned: false };
    });
    if (peer === null) return refuse('unavailable', 'the queued call could not be delivered now; the broker retries');
    return Response.json({ ...report, wake, peer });
  }
  // A6: a broker's lake receiver asking for the scope's events. Shipping is answered only while the
  // lake is the broker's here; otherwise the event is the drain's again (`declined`), as it is for a
  // control plane from before A6, which never says `shipping`. A drain object out of reach is a 503
  // the broker retries: the pass hands this scope to the same object, so nothing else ships it.
  if (kick.lake) {
    if (!delivery.lake || !modeRec?.vertical || modeRec.status !== 'active') return Response.json({ ...report, wake, brokerLake: 'declined' });
    const queued = await kickPlatformDrain(env, { tenantId: ids.data, scopeId: sids.data }, ['events', BROKER_LAKE_KICK], modeRec, routedVerdict(modeRec));
    if (queued === 'lost' || queued === 'unwired') return refuse('unavailable', `the scope's drain object could not take the lake's ship (${queued}); the broker retries`);
    return Response.json({ ...report, wake, brokerLake: 'shipping', lake: queued });
  }
  // #3540 (c): under `LAKE_PASS_NET=on`, the pass no longer kicks a marked scope's drain object outside
  // the scope's hour, so a scope's own wake asking for its lake is that backstop: the same kick, which
  // leaves a young event to the broker and ships the older ones. Answered `scope`, so the scope asks
  // again on its back-off while events are left. A kick that cannot land puts the scope in today's behind set, where the
  // pass visits and kicks it as before for the rest of the day.
  if (lakeBackstopAsk) {
    const lakeBackstop = await kickPlatformDrain(env, { tenantId: ids.data, scopeId: sids.data }, ['events'], modeRec, routedVerdict(modeRec));
    if (lakeBackstop === 'lost' || lakeBackstop === 'unwired') {
      await lakeBehindStoreOf(env)?.applyLakeBehind({ add: [sids.data], remove: [], hour: -1 }).catch((err: unknown) => {
        console.error('lake backstop: the behind set could not take the scope; its own hour is its next kick', { scopeId: sids.data, err });
      });
    }
    report = { ...report, lakeBackstop } as typeof report;
  }
  if (intentScopes) {
    const [routed, named] = intentScopes;
    // D-90 (§5): what a broker's kick says of the scope's queued peer calls, where they are the broker's.
    const peerWay = brokerPeerWayOf(kick, body.source, delivery.peer === true, body[PLATFORM_BROKER_PEER_HANDOVER_MARK] === true);
    const drain = (s: { scopeId: ScopeId; rec: Scope | undefined }) =>
      drainOneScope(env, ids.data, s.scopeId, {
        ...(s.rec ? { rec: s.rec } : {}),
        ...(routedVerdict(s.rec) ? { verdict: routedVerdict(s.rec)! } : {}),
        byBroker: kick.broker && s.scopeId === sids.data,
        ...(s.scopeId === sids.data && peerWay.returned ? { peerReturned: [peerWay.returned] } : {}),
        ...(s.scopeId === sids.data && peerWay.seed ? { brokerSeed: true } : {}),
      }).then(withoutAttempted);
    if (env.PLATFORM_DRAIN_KICK) {
      // #3365: handed to the scope's drain object, which runs it from its alarm and again while
      // a backlog remains. Only for a scope on record with a vertical: a secret-holder naming
      // fresh ids mints no objects (the #1737 rule), and such a scope holds no intents anyway.
      const queue = async (s: { scopeId: ScopeId; rec: Scope | undefined }, wants: PlatformDrainWant[]) =>
        s.rec?.vertical ? kickPlatformDrain(env, { tenantId: ids.data, scopeId: s.scopeId }, wants, s.rec, routedVerdict(s.rec)) : ('not-on-record' as const);
      // A scope's own wake that also asked for its lake gets both from the one pass.
      const answer: ScopeDrainReport & { drain?: string; namedDrain?: string; brokerKept?: true } = {
        ...report,
        drain: await queue(routed!, [
          'intents',
          ...(kick.broker ? ([BROKER_KICK] as const) : []),
          ...(peerWay.returned ? ([`${BROKER_PEER_RETURNED_KICK}${peerWay.returned}`] as const) : []),
          ...(peerWay.seed ? ([BROKER_SEED_KICK] as const) : []),
          // #3461: the scope's own wake asking for its intents, which its drain object remembers.
          ...(body.source === 'scope' ? ([SCOPE_WAKE_KICK] as const) : []),
          ...(heldNow ? ([RETURNED_KICK] as const) : []),
        ]),
      };
      // Told to stop only once its drain object has the ask: a lost kick left nothing behind to run it from.
      if (heldNow && answer.drain !== 'lost') wake.platformRequests = 'pass';
      // The last drain found the scope held where its own record says active: its tenant is, or a move held its store. The same answer, heard
      // on the scope's second ask, since no ask reads the tenant. This kick ends the rest, so it is looked at again now.
      // A scope still being provisioned rests too, and is told nothing: its activation kicks nothing, so its own asks
      // are what runs its requests.
      if (answer.drain === 'rested' && modeRec?.status === 'active') wake.platformRequests = 'pass';
      // K-74: the drain object has the ask stored, so the broker may count the intent handed over.
      if (kick.broker && (KICK_TAKEN as readonly (string | undefined)[]).includes(answer.drain)) answer.brokerKept = true;
      if (named) answer.namedDrain = await queue(named, ['intents']);
      report = answer;
    } else {
      report = await drain(routed!);
      if (named) report.named = await drain(named);
    }
  }
  // The scope's response committed an exported type: ask for THIS producer's outgoing edges.
  // Through its coalescer, never inline: the flag is a header tenant code sets, and a pass
  // per flagged response would let one vertical drive this worker and the directory as hard
  // as it likes. The coalescer runs at most one pass per window for the producer, and a
  // lost kick costs latency, never an event (the sweep is the backstop).
  if (!kick.exports) return Response.json({ ...report, wake });
  // The directory first, before any coalescer is touched (#1737 review). PLATFORM_SECRET
  // proves only "a platform script", and every pushed vertical holds it. Without this, a
  // secret-holder naming a fresh scope id per request would mint a new coalescer, and a
  // pass, each time. Now a scope that is not an active, primary install of a vertical costs
  // this one read and nothing else.
  const rec = routedRec ?? (await hostFor(env).admin.getScopeRecord(SWEEP_ACTOR, ids.data, sids.data).catch(() => undefined));
  if (!isKickableProducer(rec)) return Response.json({ ...report, wake, crossVertical: 'not-a-producer' });
  return Response.json({ ...report, wake, crossVertical: await kickCrossVertical(env, { tenantId: ids.data, scopeId: sids.data }) });
}

/**
 * D-90 (§5): what a broker's kick says of the scope's queued peer calls. `returned`: the call a live receiver
 * named, the way back from the broker's peer receiver. It is kept whatever the switch says now: the broker is
 * done with the call, and the drain object follows it by that name once the switch gives the others back.
 * `seed`, only where the switch gives the calls to the broker (`peer`): the scope's own kick as it goes live,
 * whose pending calls no broker was handed. A scope that handed them over itself says so (`handedOver`), and
 * then they are the broker's like any other.
 */
export function brokerPeerWayOf(
  kick: { broker: boolean; peerCall: PlatformRequestId | null },
  source: unknown,
  peer: boolean,
  handedOver = false,
): { returned?: PlatformRequestId; seed?: true } {
  if (!kick.broker) return {};
  return { ...(kick.peerCall ? { returned: kick.peerCall } : {}), ...(peer && source === 'scope' && !handedOver ? { seed: true as const } : {}) };
}

/** How long a queued call of an archived scope waits at its broker between asks: it may be archived for good. */
const ARCHIVED_PEER_WAIT_MS = 6 * 60 * 60_000;

/**
 * D-90 (§5): what a broker is answered for a queued peer call of a scope that is not active and whose drain
 * runs none: it waits, for the broker's own held wait, or longer while the scope is archived.
 */
export function heldPeerCall(status: Scope['status'], now: number): PeerIntentAnswer {
  const archived = status === 'archived' || status === 'archiving';
  return { deferred: true, reason: `the scope is ${status}`, ...(archived ? { until: new Date(now + ARCHIVED_PEER_WAIT_MS).toISOString() } : {}) };
}

/**
 * D-90 (§5): the platform's delivery of ONE queued peer call the broker asked for, from the scope's own
 * row (read here, as the drain reads it, never from the ask), through the drain's own step
 * (`brokerPeerDelivery`: the gates, `peerInvokeHandler`'s authority re-check, the call keyed by the
 * intent id), with the deps and options the drain gives the same step. A row that is settled or absent
 * is the drain's (`owned: false`): the live receiver then finds it settled. Where the scope's drain runs no
 * peer call any more (`peerRetired`), nothing is the drain's and it waits at the broker instead. A row that did not decode runs
 * the same step, which refuses it as the drain refuses every such row.
 */
async function deliverBrokerPeerIntent(
  env: Env,
  rec: Scope,
  id: PlatformRequestId,
  delivery: Awaited<ReturnType<typeof effectiveDeliveryOfScope>>,
  reach: ConnectionReach | undefined,
): Promise<PeerIntentAnswer> {
  const host = hostFor(env);
  const resolveVerticalForScope = resolveVerticalForScopeFor(env);
  const target = await drainTarget(rec, resolveVerticalForScope);
  // Where the drain runs no peer call any more, each of these waits at the broker: an app out of reach as a
  // held scope does, and a call settled meanwhile until the broker's next look, which finds it so.
  const unreachable: PeerIntentAnswer = delivery.peerRetired ? { deferred: true, reason: 'no deployment serves the scope' } : { owned: false };
  if ('report' in target) return unreachable;
  const request = await target.client.getPendingPlatformRequest(rec.tenantId, rec.id, id);
  if (!request) return delivery.peerRetired ? { deferred: true, reason: 'the call is no longer pending', until: new Date().toISOString() } : { owned: false };
  if (!isUndecodablePlatformRequest(request) && request.decodeError === undefined && request.kind !== PEER_INVOKE_KIND) return { owned: false };
  const tenant = await host.admin.getTenant(SWEEP_ACTOR, rec.tenantId);
  const backgroundPause = drainBackgroundPauseFor(env, host, rec.tenantId, target.vertical);
  const environmentPeerCalls = environmentPeerCallsFor(env);
  return brokerPeerDelivery({
    ...peerInvokeDepsFor(env, host, resolveVerticalForScope),
    contextOf: async () => ({ ...drainContextOf(target.rec, target.vertical, tenant, reach), broker: delivery }),
    // #3530 step 5: a named environment's call reaches its handler as on the drain, and only as there.
    options: () => ({
      ...drainFailureOptionsFor(host),
      ...(backgroundPause ? { backgroundPause } : {}),
      ...(environmentPeerCalls ? { environmentKind: environmentPeerCalls.kind } : {}),
    }),
  })({ tenantId: rec.tenantId, scopeId: rec.id }, request);
}

/**
 * K-74: a scope's ask for its outbox prune, judged by the pass's own rule: `LAKE_PASS_NET=on` selecting the app, the
 * lake the broker's by its version's census verdict, and the version recorded at push as one whose scopes ask.
 */
function pruneAnswerFor(env: Env, rec: Scope, prune: unknown) {
  const host = hostFor(env);
  return answerPruneAsk(
    {
      selected: (r) => isPrimaryScope(r) && lakeBackstopSelects(env, r.vertical!),
      lakeOwned: async (r) => deliveryOfScope(env, r).lake === true && (await host.brokerRetirementVerdict(r).catch(() => 'unreadable')) === 'leaves',
      askMark: (r) => host.lakePruneAsk(r),
      recordReport: (r, report) => host.recordScopeReport(SWEEP_ACTOR, r.tenantId, r.id, report, Date.now()),
      behind: async (r) => {
        await lakeBehindStoreOf(env)?.applyLakeBehind({ add: [r.id], remove: [], hour: -1 });
      },
      retentionDays: OUTBOX_RETENTION_DAYS,
    },
    rec,
    prune,
  );
}

/**
 * K-58 step 6 (#3374; owner decision 2026-12-11): the door a script's Durable Objects ask for a drain
 * through (`SCOPE_PROMPTS_BINDING`), instead of the credential every app shares. The app is the
 * binding's props, which only an upload sets; the tenant and the scope are the script's claim, and are
 * refused unless the directory has that scope on record as this app's, in that tenant. It answers the
 * route's own request in the route's own words. Two of the router's asks are not a script's to make:
 * another scope's drain (`namedScopeId`) and the cross-vertical edges (`exports`).
 */
export class ScopePrompts extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    return answerScopePrompt(
      {
        props: this.ctx.props,
        record: (t, s) => hostFor(this.env).admin.getScopeRecord(SWEEP_ACTOR, t, s),
        pruneRefusal: () => pruneAskRefusal(this.env.LAKE_PASS_NET, this.env.LAKE_PASS_NET_COMPARED_SINCE),
        drain: async (ask, rec, prune) => {
          const answered = await drainScopeAnswer(this.env, ask, rec);
          if (prune === undefined || !answered.ok) return answered;
          return Response.json({ ...(await answered.json<Record<string, unknown>>()), pruneHandOff: await pruneAnswerFor(this.env, rec, prune) });
        },
      },
      request,
    );
  }
}

/**
 * K-58 step 7: the router's door for its drain kick. The binding is the proof of who calls, so no
 * credential travels, and the ask is the route's own (`/internal/drain-scope`), the two fields only the
 * router sends included. No script can be given it: an upload binds only what the uploader names.
 */
export class RouterKicks extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    if (request.method !== 'POST' || new URL(request.url).pathname !== SCOPE_PROMPT_PATH) return refuse('not_found', 'this door answers a drain ask and nothing else');
    return drainScopeAnswer(this.env, await request.json().catch(() => ({})));
  }
}

/** Only the uploader gives a selected app this service, with its app pinned in binding props. */
export class IssuerMailBrokerCalls extends WorkerEntrypoint<Env> implements IssuerMailBrokerCallsBinding {
  async kick(rawTenantId: string, rawScopeId: string): Promise<'driven' | 'not-live'> {
    const app = issuerMailBrokerFor(this.env)?.app;
    if (!app || (this.ctx.props as { app?: unknown } | undefined)?.app !== app) return 'not-live';
    const t = tenantId.safeParse(rawTenantId);
    const s = scopeId.safeParse(rawScopeId);
    if (!t.success || !s.success) return 'not-live';
    const rec = await hostFor(this.env).admin.getScopeRecord(SWEEP_ACTOR, t.data, s.data);
    if (rec?.tenantId !== t.data || rec.id !== s.data || rec.vertical !== app || !(await effectiveDeliveryOfScope(this.env, rec)).issuerMail) {
      return 'not-live';
    }
    const kicked = await kickPlatformDrain(this.env, { tenantId: t.data, scopeId: s.data }, ['intents', BROKER_KICK]);
    if (kicked === 'lost' || kicked === 'unwired') throw new Error('the issuer mail drain could not take the broker kick');
    return 'driven';
  }
}

/**
 * K-74: seals a script-side lake writer's batch with the directory's subject keys (`lake-sealer.ts`).
 * Bound by the uploader with the app in its props; refuses every ask unless that app is listed in
 * `DELIVERY_BROKER_LAKE_WRITER_APPS` and the scope is its tenant's, of that app, with its lake its broker's.
 */
export class LakeSealerCalls extends WorkerEntrypoint<Env> implements LakeSealerCallsBinding {
  async seal(tenant: string, scope: string, items: readonly LakeSealItem[]): Promise<LakeSealAnswer> {
    const host = hostFor(this.env);
    return sealForLakeWriter(
      {
        apps: lakeWriterAppsOf(this.env.DELIVERY_BROKER_LAKE_WRITER_APPS),
        props: this.ctx.props,
        record: (t, s) => host.admin.getScopeRecord(LAKE_SEALER_ACTOR, tenantId.parse(t), scopeId.parse(s)).catch(() => undefined),
        ownsLake: (rec) => brokerOwnsLakeOf(this.env, rec as Scope),
        seal: (t, s, batch) => host.admin.sealSubjectPayloads(LAKE_SEALER_ACTOR, tenantId.parse(t), scopeId.parse(s), batch),
      },
      tenant,
      scope,
      items,
    );
  }

  async markShipped(tenant: string, scope: string, eventIds: readonly string[]): Promise<LakeMarkAnswer> {
    const host = hostFor(this.env);
    return markShippedForLakeWriter(
      {
        apps: lakeWriterAppsOf(this.env.DELIVERY_BROKER_LAKE_WRITER_APPS),
        props: this.ctx.props,
        record: (t, s) => host.admin.getScopeRecord(LAKE_SEALER_ACTOR, tenantId.parse(t), scopeId.parse(s)).catch(() => undefined),
        markDrained: (t, s, ids) => host.admin.markEventsDrained(LAKE_SEALER_ACTOR, tenantId.parse(t), scopeId.parse(s), ids),
      },
      tenant,
      scope,
      eventIds,
    );
  }
}

/**
 * Track D (#3476): the resolver credential injection asks, as an RPC entrypoint for the egress
 * worker's `CREDENTIALS` binding (`resolveInjectedCredential`). It opens only the caller's own
 * connection, the one a connection-level connector call is made for, or the typed credential a trial
 * carries sealed, of a vertical-defined connector its running version declares, and answers the value with the field's D-81 binding and the
 * scheme the field declares (`injectAs`), or a refusal naming no value. Off unless `CREDENTIAL_RESOLVER=on`; the egress worker binds it in every environment.
 */
/**
 * connector-scripts.md §5.2 (owner decision 2026-12-08): the door a connector script's `send` asks, through
 * the egress worker's `connector.substrat.internal` line, to consume the nonce its call carried before it
 * sends anything. The caller is the dispatch policy the router set (the script, its tenant, the one
 * connection), which the script cannot change; the nonce is consumed in that connection's own state. Bound
 * by no environment yet: until the egress worker binds it (`CONNECTOR_NONCES`), every consume is refused
 * there, and no send is placed on a script anywhere.
 */
export class ConnectorSendNonceCalls extends WorkerEntrypoint<Env> {
  async consume(caller: unknown, ask: unknown): Promise<unknown> {
    const host = hostFor(this.env);
    return consumeConnectorScriptNonce(
      {
        connection: async (t, provider, id) =>
          (await host.admin.listConnections(CONNECTOR_NONCE_ACTOR, { tenantId: tenantId.parse(t), provider })).find((c) => c.id === id),
        state: (id, t) => connectionStateOfHost(host.admin, connectionIdSchema.parse(id), { tenantId: tenantId.parse(t) }),
      },
      caller,
      ask,
    );
  }
}

/** Who reads a connection for a connector script's landing door (§5.1): the platform, never a person. */
const CONNECTOR_LANDING_ACTOR = platformActorId.parse('01JZ00000000000000000000CD');

/**
 * connector-scripts.md §5.1 (owner decision 2026-12-08): lands what a connector script's reconcile lands
 * through the door it was handed, as the connection, in the door's one scope. Only the router binds it
 * (`CONNECTOR_LANDINGS`), and only after verifying the door's token, signed with its own key, against the
 * dispatch's policy; `verified` is that and nothing the script said. Bound by no environment yet: until the
 * router binds it every landing is `unavailable`, and no reconcile is placed on a script anywhere.
 */
export class ConnectorLandingCalls extends WorkerEntrypoint<Env> {
  async land(verified: unknown, landing: unknown, bytes?: Uint8Array): Promise<unknown> {
    const host = hostFor(this.env);
    const of = (t: string) => ({ tenantId: tenantId.parse(t) });
    return landConnectorScriptLanding(
      {
        connection: async (t, provider, id) =>
          (await host.admin.listConnections(CONNECTOR_LANDING_ACTOR, { tenantId: tenantId.parse(t), provider })).find((c) => c.id === id),
        state: (id, t) => connectionStateOfHost(host.admin, connectionIdSchema.parse(id), of(t)),
        invoke: async (id, t, scope, operation, input) =>
          (await host.getConnectorScope(connectionIdSchema.parse(id), scopeId.parse(scope), of(t))).invoke(operation, input),
        upload: async (id, t, scope, file) =>
          (await host.getConnectorAttachments(connectionIdSchema.parse(id), scopeId.parse(scope), undefined, of(t))).upload(file as Parameters<ScopeAttachments['upload']>[0]),
      },
      verified,
      landing,
      bytes,
    );
  }
}

export class CredentialResolverCalls extends WorkerEntrypoint<Env> implements CredentialResolver {
  async resolve(caller: unknown, ref: unknown): Promise<CredentialResolution> {
    if (this.env.CREDENTIAL_RESOLVER !== 'on') {
      return { ok: false, status: 503, reason: 'credential injection is not available in this environment (#3476)' };
    }
    const host = hostFor(this.env);
    const box = secretBoxFor(this.env);
    const outsideReleases = outsideConnectorReleasesFor(this.env);
    return resolveInjectedCredential(
      {
        reads: verticalConnectorReadsOf(host, CREDENTIAL_RESOLVER_ACTOR),
        open: (tenant, vertical, provider, account, owner) => host.admin.openConnection(tenant, vertical, provider, account, owner),
        // #3476: the one connection a connection-level call was dispatched for (revoked ones are not listed).
        connection: async (tenantId, vertical, provider, id) =>
          (await host.admin.listConnections(CREDENTIAL_RESOLVER_ACTOR, { tenantId, vertical, provider })).find((c) => c.id === id),
        // #2614: a call from an outside connector's release, admitted again on this use, nothing cached.
        ...(outsideReleases
          ? {
              outsideRelease: async (provider: string, digest: string) =>
                (await admitOutsideConnectorRelease({ admin: host.admin, actor: CREDENTIAL_RESOLVER_ACTOR, bytes: outsideReleases.bytes, provider, digest })).release.manifest,
            }
          : {}),
        ...(box ? { candidate: (token: string) => openCredentialCandidate(box, token, new Date().toISOString()) } : {}),
        // #4806: a due OAuth token is renewed before it is injected, behind APP_CONNECTOR_OAUTH.
        ...connectorOAuthRefreshFor(this.env, host),
        now: () => new Date().toISOString(),
      },
      caller,
      ref,
    );
  }
}

/**
 * Use the same capability decision before telling a scope live, holding intents or handing off its lake.
 * G (#3473): a retired drain holds every intent for the broker, whatever its age, so it is kept only for
 * a scope proven to hand its intents to one: a live production install whose running version carries the
 * platform's broker. A named environment and an issuer stay live and keep the time-based hold, which is
 * their only way to delivery. A production install whose version is not proven, or whose read failed, is
 * not live at all: its mode is `off`, so the drain runs its intents with no hold.
 */
export async function effectiveDeliveryOfScope(
  env: Env,
  rec: Scope | null | undefined,
  reach?: ConnectionReach,
  /**
   * K-73: a verdict already read for a record with the same key (the door's, carried to the run), taken
   * in place of a read; and where the one read here is left, for the caller to carry. Never `unreadable`.
   */
  verdicts?: VerdictMemo,
): Promise<ReturnType<typeof deliveryOfScope> & { retirementHeld?: true; peerRetired?: true }> {
  const memo = verdicts ?? {};
  const selected = await withProvenRetirement(env, rec, reach, memo);
  const delivery = selected.mode === 'off' && rec && reach === 'none' ? ((await peerCallsOnlyOf(env, rec)) ?? selected) : selected;
  // D-90 (§5): the drain leaves every queued peer call to the broker, whatever its age, where the scope's
  // calls are the broker's, its drain is named as retired, and its version's broker is recorded as one that
  // sees a call to its end. Asked of that version alone, so a named environment's scope is judged as an install is.
  if (!rec || !delivery.peer || !deliveryBrokerSwitchesOf(env).drainRetiredFor(rec.tenantId, rec.vertical)) return delivery;
  return (await finishesPeerCallsOf(env, rec, memo)) ? { ...delivery, peerRetired: true } : delivery;
}

/**
 * D-90 (§5), D-83: the delivery of a named environment given no connections of its own. Nothing it sends may
 * leave the platform, so it has no broker by `deliveryOfScope`'s rule; but a call to another app's environment
 * stays inside, and the router places it. So its queued peer calls, and nothing else, are owed to its own
 * environment's broker: where the switch names its app and its version is recorded as one whose broker sees a
 * call to its end. Anything else it queues is settled inert, as before. Only for the scope that is that
 * environment and may act as it: active, and not expiring. The directory is read only for an app the switch names.
 */
async function peerCallsOnlyOf(env: Env, rec: Scope): Promise<ReturnType<typeof deliveryOfScope> | undefined> {
  const name = rec.vertical && rec.status === 'active' && !rec.expiresAt ? environmentOfPreviewSlug(rec.vertical, rec.slug) : null;
  if (name === null || !deliveryBrokerSwitchesOf(env).peerFor(rec.tenantId, rec.vertical, name) || isIssuerMailBrokerApp(env, rec.vertical)) return undefined;
  const environment = await namedEnvironmentOf(hostFor(env).admin, SWEEP_ACTOR, rec).catch(() => null);
  if (environment !== name || !(await finishesPeerCallsOf(env, rec, {}))) return undefined;
  return { mode: 'live', environment, peer: true };
}

/** What `deliveryOfScope` selects, less what the scope's version is not proven to take over from the drain. */
async function withProvenRetirement(
  env: Env,
  rec: Scope | null | undefined,
  reach: ConnectionReach | undefined,
  verdicts: VerdictMemo,
): Promise<ReturnType<typeof deliveryOfScope> & { retirementHeld?: true }> {
  const switches = deliveryBrokerSwitchesOf(env);
  const selected = deliveryOfScope(env, rec, reach, switches);
  if (!rec || selected.mode === 'off') return selected;
  // K-74: a production install is judged by its running version. A named environment and an issuer are
  // asked nothing: the one's script is no version the registry can place, the other's mail is configured.
  const install = selected.mode === 'live' && isPrimaryScope(rec) && !selected.issuerMail;
  const proof = switches.liveProofFor(rec.tenantId, rec.vertical, install);
  if (!proof && !selected.drainRetired) return selected;

  // Only regular production installs are read. An issuer or a named environment keeps its selection
  // without the drain's retirement; an install with no version read, or a failed one, is drain only.
  const eligible = install && Boolean(env.DISPATCH && env.PLATFORM_SECRET);
  // One read decides both: the predicates `scopeSupportsTenantBrokerRollout` and `scopeLeavesDrain` are views of it.
  const verdict: BrokerRetirementVerdict | null = eligible ? await retirementVerdictOf(env, rec, verdicts) : null;
  // H (#3473): a production scope the switch names whose retirement is withheld is counted on the pass's
  // line (`heldUnproven`), so the versions still owed a push are visible from the tail. An issuer is not.
  const held = selected.drainRetired && isPrimaryScope(rec) && verdict !== null && verdict !== 'exempt' ? { retirementHeld: true as const } : {};
  // The drain leaves a scope only where its version was recorded at push as one whose scopes hand a
  // sweeper's report to the broker (#4281), the `leaves` verdict. Any other install is drain only.
  if (verdict !== 'leaves') return { ...withoutDrainRetired(proof ? deliveryOfScope(env, rec, reach, deliveryBrokerSwitchesOf(env, false)) : selected), ...held };
  return selected;
}

/** K-73: a broker verdict and the record key it was read for (`verdictKeyOf`), with what was read of the same version's peer calls. */
export type CarriedVerdict = { key: string; verdict: BrokerRetirementVerdict; finishesPeerCalls?: boolean };
/** K-73: where `effectiveDeliveryOfScope` takes a carried verdict from, and leaves the one it read. */
export type VerdictMemo = { verdict?: CarriedVerdict };

/**
 * What a broker verdict depends on in a scope's record: its app, its serving reference and its pinned
 * version (`brokerRetirementVerdict`). The pass reads one per key, and a carried one is good for a record
 * with the same key. Not all it depends on: a scope with no pinned version runs what its app's serving
 * pointer names (`runningVersionOf`), so a promote or rollback keeps the key and may change the verdict.
 * A carried verdict can lag that by the carry's bound (`CARRIED_RECORD_MS`), and the pass's by one pass;
 * a run that reads the wrong one drains as before or leaves its intents to the next kick or pass.
 */
export function verdictKeyOf(rec: Pick<Scope, 'vertical' | 'servingRef' | 'verticalVersionId'>): string {
  return `${rec.vertical ?? ''}|${rec.servingRef ?? ''}|${rec.verticalVersionId ?? ''}`;
}

async function retirementVerdictOf(env: Env, rec: Scope, verdicts: VerdictMemo | undefined): Promise<BrokerRetirementVerdict> {
  const key = verdictKeyOf(rec);
  const known = verdicts?.verdict;
  if (known && known.key === key && known.verdict !== 'unreadable') return known.verdict;
  const verdict = await hostFor(env).brokerRetirementVerdict(rec).catch((): BrokerRetirementVerdict => 'unreadable');
  if (verdicts) {
    if (verdict === 'unreadable') delete verdicts.verdict;
    else verdicts.verdict = { key, verdict };
  }
  return verdict;
}

/** D-90 (§5): whether the scope's version is recorded as seeing its queued peer calls to their end. A failed read is no: the drain stays the backstop. */
async function finishesPeerCallsOf(env: Env, rec: Scope, verdicts: VerdictMemo): Promise<boolean> {
  const known = verdicts.verdict?.key === verdictKeyOf(rec) ? verdicts.verdict : undefined;
  if (known?.finishesPeerCalls !== undefined) return known.finishesPeerCalls;
  if (!env.DISPATCH || !env.PLATFORM_SECRET) return false;
  const finishes = await hostFor(env).brokerFinishesPeerCalls(rec).catch(() => undefined);
  if (known && finishes !== undefined) verdicts.verdict = { ...known, finishesPeerCalls: finishes };
  return finishes === true;
}

function withoutDrainRetired(d: ReturnType<typeof deliveryOfScope>): ReturnType<typeof deliveryOfScope> {
  const { drainRetired: _retired, ...rest } = d;
  return rest;
}

/** A6: this deployment can ship a scope's lake from its drain object: the object, the stream, and a way to the vertical. */
function lakeShipsFromDrainObject(env: Pick<Env, 'PLATFORM_DRAIN_KICK' | 'SUBSTRAT_OUTBOX_STREAM' | 'DISPATCH' | 'PLATFORM_SECRET'>): boolean {
  return Boolean(env.PLATFORM_DRAIN_KICK && env.SUBSTRAT_OUTBOX_STREAM && env.DISPATCH && env.PLATFORM_SECRET);
}

/**
 * A6: whether the broker owns this scope's lake, read from the directory only where the switch names
 * anyone: off (the default) costs no read. A failed read is not owned, so the drain keeps the lake.
 */
/** `lakeDrainOf` for a scope by id; a switch that names nobody costs no directory read. */
async function brokerLakeOwnerFor(env: Env, t: TenantId, s: ScopeId, byBroker: boolean, known?: CarriedScope): Promise<Awaited<ReturnType<typeof lakeDrainOf>>> {
  const text = env.DELIVERY_BROKER_LAKE?.trim();
  if (!text || text === 'off') return undefined;
  const rec = stillCarried(known, Date.now()) ?? (await hostFor(env).admin.getScopeRecord(SWEEP_ACTOR, t, s).catch(() => undefined));
  return rec ? lakeDrainOf(env, rec, byBroker, Date.now()) : undefined;
}

/**
 * A6: whether the broker owns this scope's lake. A named environment's scope is its broker's only by
 * its reach (`own`), which is read only for a scope whose tenant and app the switches could give an
 * environment's lake (`lakeEnvironmentsFor`) where this deployment ships from the drain object. So an
 * install, and every scope of a tenant or app outside that rollout, costs the pass no directory read.
 * A failed read is `none`: the drain keeps the lake. The same rule the drain route applies to the
 * broker's ask, so the pass and the ask never disagree about who ships a scope.
 */
async function brokerOwnsLakeOf(env: Env, rec: Scope): Promise<boolean> {
  return (await brokerLakeOwnerOf(env, rec)) !== undefined;
}

async function brokerLakeOwnerOf(env: Env, rec: Scope): Promise<Awaited<ReturnType<typeof effectiveDeliveryOfScope>> | undefined> {
  const reach =
    !isPrimaryScope(rec) && lakeShipsFromDrainObject(env) && deliveryBrokerSwitchesOf(env).lakeEnvironmentsFor(rec.tenantId, rec.vertical)
      ? await hostFor(env).admin.connectionReach(SWEEP_ACTOR, rec.tenantId, rec.id).catch(() => 'none' as const)
      : undefined;
  const delivery = await effectiveDeliveryOfScope(env, rec, reach);
  return delivery.lake === true ? delivery : undefined;
}

/**
 * A vertical's 501 from `/internal/reconcile` means "I implement no reconcile" — a vertical
 * without the route answers it from its `/internal/*` catch-all, and one that keeps no
 * owner-of-record answers it from `mountPlatformSurface` (#1653). The sweep counts that as
 * `unsupported`, apart from its failures: every pass would otherwise report the same
 * refusal for every such install, and bury the ones somebody has to act on. Every other
 * refusal still throws, so it is still a failure.
 */
export async function reconcileOrUnsupported<T>(call: () => Promise<T>): Promise<T | 'unsupported'> {
  try {
    // The answer passes through: what it reports switching off is what the re-assert audits (#1742).
    return await call();
  } catch (e) {
    if (e instanceof ControlPlaneError && e.status === 501) return 'unsupported';
    throw e;
  }
}

/**
 * The platform-intent drain's durable account of one pass (#1840): ONE `platform-request`
 * sweep row, unit `fleet`, carrying the pass's totals. It is what lets
 * `GET /platform-requests/backlog` say how many intents are still waiting without walking
 * the fleet itself — the sweep already paid that fan-out, and this keeps its answer.
 *
 * Written on EVERY pass, idle ones too, because the reader wants the newest row: a pass
 * that drained nothing and wrote nothing would leave an older, larger `pending` standing.
 *
 * `failed` when some active scope's queue is missing from the totals — its drain threw
 * (a `platform-request` error), the phase stepped over it because its migration failed
 * (`skipped`), or no deployment could be reached for it (`unreachable`). The count is then
 * a floor, and the reader says so rather than presenting it as the fleet's whole queue.
 *
 * Also `failed` while any queue holds an intent nothing can settle (#1637): a row whose identity
 * did not decode and whose stored id is not an id. It is not in the totals either, and it stays
 * until an operator repairs it, so every pass says so — a sweep row, not an `errors` entry,
 * because the failure digest would mail a standing condition on every tick.
 *
 * `at` is when the drain phase finished — the moment the totals describe — not when this
 * row happens to be written.
 */
export function platformRequestSweepRun(
  report: PlatformSweepReport,
  at: string,
  /** #4319: the scopes refused as unknown for their tenant, held as standing: counted, never failing the row. */
  unrecorded?: { refused: number; backedOff: number } | null,
): SweepRunInput {
  const totals = report.platformRequestTotals;
  const undrained = report.errors.filter((e) => e.kind === 'platform-request').length;
  const gaps: string[] = [];
  if (undrained > 0) gaps.push(`${undrained} scope drain(s) failed`);
  if (totals.skipped > 0) gaps.push(`${totals.skipped} scope(s) skipped for a failed migration`);
  if (totals.unreachable > 0) gaps.push(`${totals.unreachable} scope(s) had no reachable deployment`);
  const errors = gaps.length > 0 ? [`${gaps.join('; ')} — their queues are not in these totals`] : [];
  if (totals.unsettleable > 0) {
    errors.push(
      `${totals.unsettleable} pending intent(s) cannot be run or settled — the row did not decode and its stored id is not an id; the platform-sweep log names each scope`,
    );
  }
  // #4140: the ids go last, in the room the other facts left.
  if (undrained > 0) {
    const lead = 'failed scopes — ';
    const room = DRAIN_ROW_ERROR_CHARS - [...errors, lead].join('; ').length;
    errors.push(`${lead}${failedDrainsByReason(report.errors, room)}`);
  }
  const failed = errors.length > 0;
  const standing = (unrecorded?.refused ?? 0) + (unrecorded?.backedOff ?? 0);
  if (standing > 0) {
    errors.unshift(
      `${standing} scope(s) refused as unknown for their tenant, filed on staff's ledger and asked once a day — their queues are not in these totals`,
    );
  }
  return {
    kind: 'platform-request',
    unit: 'fleet',
    outcome: failed ? 'failed' : 'ok',
    error: errors.length > 0 ? errors.join('; ') : null,
    platformRequests: totals,
    at,
  };
}

/** How much of one failure's text a drain row carries. */
const DRAIN_ROW_REASON_CHARS = 160;

/**
 * Which scopes' drains failed and why (#4140), in at most `room` characters: the ids under each
 * distinct reason, ids sorted, the room shared by taking one id per reason in turn. What does not
 * fit is counted (the pass's `platform-sweep` log line carries every error). A problem document is
 * reduced to its status and `detail`, and every id in a reason is replaced, so scopes refused alike
 * share one. The row is staff's alone (no tenant).
 */
export function failedDrainsByReason(errors: PlatformSweepReport['errors'], room: number): string {
  const byReason = new Map<string, string[]>();
  for (const e of errors) {
    if (e.kind !== 'platform-request') continue;
    const reason = drainFailureReason(e.error);
    byReason.set(reason, [...(byReason.get(reason) ?? []), e.id]);
  }
  const groups = [...byReason]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([reason, ids]) => ({ reason, ids: ids.sort(), named: 0 }));
  let listed = 0;
  const render = (): string => {
    const parts = groups.slice(0, listed).map(({ reason, ids, named }) => {
      if (named === 0) return `${reason}: ${ids.length} scope(s)`;
      const rest = ids.length - named;
      return `${reason}: ${[...ids.slice(0, named), ...(rest > 0 ? [`and ${rest} more`] : [])].join(', ')}`;
    });
    const unlisted = groups.slice(listed).reduce((n, g) => n + g.ids.length, 0);
    if (unlisted > 0) parts.push(`and ${unlisted} more scope(s) under other reasons`);
    return parts.join(' | ');
  };
  // As many reasons as fit with their counts, then ids, while the whole still fits.
  while (listed < groups.length) {
    listed += 1;
    if (render().length > room) {
      listed -= 1;
      break;
    }
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const g of groups.slice(0, listed)) {
      if (g.named === g.ids.length) continue;
      g.named += 1;
      if (render().length > room) g.named -= 1;
      else grew = true;
    }
  }
  return render();
}

/** One failure's text as a reason scopes can share. The text is a deployment's own, so it may be anything. */
function drainFailureReason(error: string): string {
  let said = error;
  const detail = /"detail":("(?:[^"\\]|\\.)*")/.exec(error)?.[1];
  if (detail) {
    const status = /\((\d{3})\):/.exec(error)?.[1];
    try {
      said = `${status ? `${status} ` : ''}${JSON.parse(detail) as string}`;
    } catch {
      // not a JSON string after all: the raw text stands
    }
  }
  return said.replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<id>').slice(0, DRAIN_ROW_REASON_CHARS);
}

/**
 * Keep the pass's drain row (#1840). Awaited, so the row lands before the scheduled handler
 * returns; never throws, so a recorder failure cannot sink the pass it is recording.
 */
export async function recordPlatformRequestPass(
  admin: Pick<ScopeHost['admin'], 'recordSweepRun'>,
  report: PlatformSweepReport,
  at: string,
  unrecorded?: { refused: number; backedOff: number } | null,
): Promise<void> {
  try {
    await admin.recordSweepRun(platformRequestSweepRun(report, at, unrecorded));
  } catch {
    // deliberately swallowed — see above
  }
}

/**
 * The drain phase's end, as the drain row is stamped with it (#1840): the time the LAST
 * scope's drain settled, fulfilled or thrown. `finishedAt(fallback)` hands back `fallback`
 * (the pass start) when the phase called no drain at all.
 */
export function timedDrain<A extends unknown[], R>(
  drain: (...args: A) => Promise<R>,
  clock: () => Date = () => new Date(),
): { drain: (...args: A) => Promise<R>; finishedAt: (fallback: Date) => Date } {
  let last: Date | undefined;
  return {
    drain: async (...args) => {
      try {
        return await drain(...args);
      } finally {
        const now = clock();
        if (last === undefined || now > last) last = now;
      }
    },
    finishedAt: (fallback) => last ?? fallback,
  };
}

/** What a scope's drain reports when it never reached a queue at all (#1840). */
export type ScopeDrainReport = PlatformDrainReport & {
  unreachable?: boolean;
  /** Beside `unreachable`: a move holds the store, which named none of its requests, so none ran (`scopeMoveRefusalOf`). */
  move?: 'moving' | 'moved';
};

/**
 * Whether a scope has a queue to drain and a deployment to drain it through (#1840). A scope
 * with no vertical runs no module code, so it can hold no intents: plain zeros. A vertical
 * scope with no deployment to reach may still hold them — nothing looked, so it reports
 * `unreachable` rather than zeros the fleet count would read as "none waiting".
 */
export async function drainTarget<R extends { vertical: string | null }, C>(
  rec: R | null | undefined,
  resolve: (rec: R) => Promise<C | undefined>,
): Promise<{ rec: R; vertical: string; client: C } | { report: ScopeDrainReport }> {
  const empty: PlatformDrainReport = { drained: 0, done: 0, failed: 0, pending: 0 };
  if (!rec?.vertical) return { report: empty };
  const client = await resolve(rec);
  if (!client) return { report: { ...empty, unreachable: true } };
  return { rec, vertical: rec.vertical, client };
}

/**
 * The drain's context for one scope, from its directory records and nothing else: who it is,
 * the version it is bound to, its kind and lineage — from which the drain decides whether the
 * scope is the real install, and settles a preview's or a fork's own intents inert (#2005) —
 * and its and its tenant's status, by which a held scope's intents wait (#1713).
 */
export function drainContextOf(
  rec: Pick<Scope, 'tenantId' | 'id' | 'verticalVersionId' | 'kind' | 'forkedFrom' | 'status'>,
  vertical: string,
  /**
   * The tenant's record, or (K-73) how to read it: then it is read only when the drain lists an intent
   * (`PlatformDrainContext.lifecycleOf`), and the context holds until it is.
   */
  tenant: Pick<Tenant, 'status'> | undefined | (() => Promise<Pick<Tenant, 'status'> | undefined>),
  /** #3530 step 6: the directory's reach for a scope that is not an install; absent reads as `none`. */
  reach?: ConnectionReach,
): PlatformDrainContext {
  // #1713: a scope whose tenant has no record is held, never drained as if it were live.
  const lifecycleOf = (t: Pick<Tenant, 'status'> | undefined) => ({ scope: rec.status, tenant: t?.status ?? ('reaped' as const) });
  return {
    tenantId: rec.tenantId,
    scopeId: rec.id,
    vertical,
    versionId: rec.verticalVersionId ?? null,
    scope: { kind: rec.kind, forkedFrom: rec.forkedFrom },
    // Until the tenant is read, `lifecycle` is the holding value (`reaped`) on purpose: nothing reads it
    // before `lifecycleOf` answers, and a reader that never asks must hold rather than drain.
    ...(typeof tenant === 'function'
      ? { lifecycle: lifecycleOf(undefined), lifecycleOf: async () => lifecycleOf(await tenant()) }
      : { lifecycle: lifecycleOf(tenant) }),
    ...(reach ? { reach } : {}),
  };
}

/**
 * #3530 step 6: the intent kinds a named environment given connections of its own may raise: a
 * vertical-defined connector's routed event, whose handler uses the scope's own connection and never
 * the tenant's, and whose `resolve` refuses any other; and a first-party connector's routed event when
 * its registration declares `ownDispatch` (WooCommerce, Scrive, Microsoft 365, Bolagsverket), the
 * dispatch held to the scope's own connection. Every other first-party dispatch takes the tenant's connection, so it stays inert in
 * every environment but production.
 */
const OWN_DISPATCH_PROVIDERS: ReadonlySet<string> = new Set(CONNECTORS.filter((c) => c.ownDispatch).map((c) => c.provider));
export const ownConnectionKind = (kind: string): boolean => {
  if (!kind.startsWith(CONNECTOR_DISPATCH_KIND_PREFIX)) return false;
  const provider = kind.slice(CONNECTOR_DISPATCH_KIND_PREFIX.length);
  return isVerticalConnectorProvider(provider) || OWN_DISPATCH_PROVIDERS.has(provider);
};

/**
 * #3530 step 6: what the drain lets a named environment given connections of its own raise: the
 * connector kinds above, its mail (`send-email`), and a pasted credential for its own connection
 * (`connect-credential`, #3476) when `ENVIRONMENT_OWN_CONNECT_CREDENTIAL` is `on`, which the form stores
 * only as the environment's own. Its mail goes through a mail connection the environment's scope owns and
 * none of the tenant's, and never as the platform (`sendEmailHandler`). An install's mail is untouched.
 * The mail was behind `ENVIRONMENT_OWN_MAIL` until it became the only path (D-83, owner decision
 * 2026-12-06).
 */
export const drainOwnConnectionKind =
  (env: Pick<Env, 'ENVIRONMENT_OWN_CONNECT_CREDENTIAL'>) =>
  (kind: string): boolean =>
    ownConnectionKind(kind) ||
    kind === SEND_EMAIL_KIND ||
    (env.ENVIRONMENT_OWN_CONNECT_CREDENTIAL === 'on' && kind === CONNECT_CREDENTIAL_KIND);

/**
 * #3530 step 5: what the drain needs to place a named environment's queued peer call, or `undefined`
 * while `ENVIRONMENT_QUEUED_PEER_CALLS` stops them or `PEER_CALLS` is unbound, which keeps every such
 * call inert. `kind` lets `peer-invoke` reach its handler for a scope that is not an install; the
 * handler then refuses every caller but a named environment's with a pair, and `place` hands the call
 * to the router.
 */
export function environmentPeerCallsFor(
  env: Pick<Env, 'ENVIRONMENT_QUEUED_PEER_CALLS' | 'PEER_CALLS'>,
): { kind: (kind: string) => boolean; place: NonNullable<Parameters<typeof peerInvokeHandler>[0]['placeEnvironmentCall']> } | undefined {
  const calls = env.PEER_CALLS;
  if (!environmentQueuedPeerCallsOn(env.ENVIRONMENT_QUEUED_PEER_CALLS) || !calls) return undefined;
  return { kind: (kind) => kind === PEER_INVOKE_KIND, place: (caller, request) => calls.invoke(caller, request, { queued: true }) };
}

function withoutAttempted({ attempted: _, ...report }: ScopeDrainReport & { attempted: string[] }): ScopeDrainReport {
  return report;
}

/**
 * #1706: the deps of the queued peer call's delivery (`peerInvokeHandler`), one copy for the drain and
 * for the broker's own delivery of one call (D-90 §5), so both re-check the same authority.
 */
function peerInvokeDepsFor(env: Env, host: ReturnType<typeof hostFor>, resolveVerticalForScope: ReturnType<typeof resolveVerticalForScopeFor>): PeerInvokeDeps {
  const environmentPeerCalls = environmentPeerCallsFor(env);
  return {
    host,
    actor: SWEEP_ACTOR,
    resolveVerticalForScope,
    // #3530 step 5: a named environment's queued call, through the router, only while switched on.
    ...(environmentPeerCalls ? { placeEnvironmentCall: environmentPeerCalls.place } : {}),
  };
}

/**
 * D-88 (owner, 2026-12-21): a team paused at its allowance has its app's mail, connector calls and
 * queued peer calls left waiting, on every path into the drain, the broker's own delivery included.
 * Never the sign-in issuer's or the billing app's: a person signs in to read, and a card is what lifts
 * the pause. A team held at the serving ceiling waits the same way (#4280). Read only while
 * `BILLING_ALLOWANCE_PAUSE` or `BILLING_SERVING_CEILING` is on, the two switches that write a pause or
 * a hold: with both off, nothing is read and nothing waits.
 */
function drainBackgroundPauseFor(env: Env, host: ReturnType<typeof hostFor>, t: TenantId, vertical: string) {
  return drainAllowancePause(host.admin, SWEEP_ACTOR, t, vertical, {
    on: env.BILLING_ALLOWANCE_PAUSE === 'on' || env.BILLING_SERVING_CEILING === 'on',
    exempt: (app) => isIssuerMailBrokerApp(env, app) || app === env.BILLING_APP?.trim(),
  });
}

/** The drain's failure sinks, for the drain and the broker's own delivery of one peer call alike. */
function drainFailureOptionsFor(host: ReturnType<typeof hostFor>): Pick<PlatformDrainOptions, 'recordFailure' | 'listFailures'> {
  return {
    // #570: the drain's attempt-ceiling give-up lands a durable ops-failure row
    // (#559). Fire-and-forget — a recorder failure must never mask the settle.
    recordFailure: (entry) => {
      void host.admin.recordOpsFailure({ actor: SWEEP_ACTOR, ...entry }).catch(() => undefined);
    },
    // #2556: where a withheld transient failure finds the row an earlier pass filed.
    listFailures: (filter) => host.admin.listOpsFailures(SWEEP_ACTOR, filter),
  };
}

/** A scope that runs nothing now and may come back with its intents. */
const HELD_SCOPE_STATUSES: ReadonlySet<Scope['status']> = new Set(['suspended', 'archiving', 'archived']);
/** A held scope as it will be once it is back: whose its queued peer calls are does not change while it is held. */
const asReturned = <T extends Scope | null | undefined>(rec: T): T => (rec && HELD_SCOPE_STATUSES.has(rec.status) ? { ...rec, status: 'active' } : rec);

async function drainOneScope(
  env: Env,
  t: TenantId,
  s: ScopeId,
  /**
   * #2431: intents an earlier drain this pass already tried — `PlatformDrainOptions.skip`. `rec`:
   * the scope's record when the caller already read it, so a kick reads it once.
   */
  opts?: {
    skip?: readonly string[];
    rec?: Scope;
    /** K-73: the broker verdict the door read for `rec`, taken where the drain's record has its key. */
    verdict?: CarriedVerdict;
    rounds?: number;
    deadline?: number;
    holdFrom?: string;
    /** #3540: with `holdFrom`, `PlatformDrainOptions.unwokenPast`. */
    unwokenPast?: string;
    /** A5 (#3471): the drain a delivery broker asked for, which a live tenant's hold does not apply to. */
    byBroker?: boolean;
    /**
     * K-74: a return that comes at the pass's own cadence. Where the pass still runs this scope's old
     * intents, this drain runs none and only says whether any is left: an intent's attempts are counted
     * for one run per cadence.
     */
    onlyIfRetired?: boolean;
    /** A5: how long a live tenant's young intents are left to its broker; `BROKER_LIVE_HOLD_MS` unless said. */
    brokerHoldMs?: number;
    /** D-90 (§5): the queued peer calls a broker's live receiver named, run past the peer hold (`brokerPeerHoldOf`). */
    peerReturned?: readonly string[];
    /** D-90 (§5): the broker's kick a scope makes as it goes live, which holds no peer call. */
    brokerSeed?: boolean;
    /** A scheduled reserve pass delegates the selected issuer to the same runner as the kicks. */
    issuerMailReserve?: true;
    /** #3461: the pass's check mode holds only what the scope's own wake asked about since. */
    scopeWokeAt?: () => Promise<string | null>;
    /** Leave an archived or suspended scope alone (`held`): its intents would only be listed and held. */
    leaveHeld?: true;
  },
): Promise<ScopeDrainReport & {
  attempted: string[];
  drainRetired?: true;
  retirementHeld?: true;
  brokerOwned?: true;
  /** #3540: the drained scope's vertical, and which script served it (`scopeScriptKey`), when a queue was reached. */
  vertical?: string;
  script?: string;
  /** The scope is reaped, which is final: its queue went with its data, and its app was not called. */
  gone?: true;
  /** The scope is archived or suspended and was left alone (`leaveHeld`): its app was not called. */
  held?: true;
}> {
  const host = hostFor(env);
  const resolveVerticalForScope = resolveVerticalForScopeFor(env);
  // A handed record that says held is read again: the scope may be back since, and to leave it alone is to do so for long.
  const handed = opts?.rec && !(opts.leaveHeld && HELD_SCOPE_STATUSES.has(opts.rec.status)) ? opts.rec : undefined;
  const record = handed ?? (await host.admin.getScopeRecord(SWEEP_ACTOR, t, s));
  // `reaped` alone: an archived or suspended scope can come back with its intents, and a record that cannot
  // be read throws here, which keeps the drain object's ask.
  if (record?.status === 'reaped') return { drained: 0, done: 0, failed: 0, pending: 0, attempted: [], gone: true };
  if (opts?.leaveHeld && record && HELD_SCOPE_STATUSES.has(record.status)) return { drained: 0, done: 0, failed: 0, pending: 0, attempted: [], held: true };
  // Keep the reserve and broker on one per-scope runner. The app setting stays in place
  // when cutting back, so an outstanding live kick cannot race an inline reserve send.
  if (opts?.issuerMailReserve && env.PLATFORM_DRAIN_KICK && env.AUTH_SERVER_MAIL_BROKER_APP &&
      record?.vertical === env.AUTH_SERVER_MAIL_BROKER_APP.trim() && isPrimaryScope(record)) {
    const kicked = await kickPlatformDrain(env, { tenantId: t, scopeId: s });
    return { drained: 0, done: 0, failed: 0, pending: 0, attempted: [], ...(kicked === 'lost' ? { unreachable: true } : {}) };
  }
  const target = await drainTarget(record, resolveVerticalForScope);
  if ('report' in target) return { ...target.report, attempted: [] };
  const { rec, vertical, client } = target;
  // #3530 step 6: read only for a scope that is not an install, so an install's drain reads what it did.
  const reach = isPrimaryScope(rec) ? undefined : await host.admin.connectionReach(SWEEP_ACTOR, t, s);
  // A5 (#3471): a live tenant's young intents are its broker's to ask for, unless this is that ask.
  // The broker's hold is independent of the scope wake's receipt. #3639: the same for
  // the scope of a named environment given connections of its own, whose broker is the environment's:
  // every kick but that broker's own is held. A scope on an adapter from before #3639 is never told
  // `live`, so its intents wait out the hold (`BROKER_LIVE_HOLD_MS`) and then any kick runs them, as a
  // production scope from before A5 in a live tenant does.
  const delivery = await effectiveDeliveryOfScope(env, rec, reach, opts?.verdict ? { verdict: opts.verdict } : undefined);
  const deliveryPath = delivery.mode === 'live' ? (opts?.byBroker ? 'broker-kick' : 'drain') : undefined;
  const deliveryEvidence = deliveryPath === undefined ? {} : { deliveryPath } as const;
  const now = Date.now();
  // G (#3473): a retired scope leaves every intent to its broker, and counts what the hold would have run.
  const leftToPass = opts?.onlyIfRetired === true && delivery.drainRetired !== true;
  const brokerHold = brokerHoldFrom(
    delivery.mode, opts?.byBroker === true && !leftToPass, now, opts?.brokerHoldMs, delivery.drainRetired === true || leftToPass,
  );
  const brokerOverdueBefore = delivery.drainRetired && brokerHold !== undefined
    ? brokerHoldFrom(delivery.mode, false, now, opts?.brokerHoldMs)
    : undefined;
  // D-90 (§5): where the broker delivers the scope's queued peer calls, a drain that holds nothing else for
  // it still leaves a young one to its peer receiver, which owns its retries. Undefined while the switch is off.
  const brokerPeerHold = brokerPeerHoldOf(delivery, brokerHold, now, {
    ...(opts?.brokerHoldMs !== undefined ? { holdMs: opts.brokerHoldMs } : {}),
    ...(opts?.peerReturned ? { returned: opts.peerReturned } : {}),
    ...(opts?.brokerSeed ? { seed: true } : {}),
  });
  // The managed-tenant capability (#412/#444): who may create tenants is the registry's
  // `tenantProvisioner` flag — a staff grant read by admitManager at drain time. The
  // handlers are ALWAYS registered: an ungranted vertical's refusal settles `failed`
  // with a reason, where an absent handler would report the generic "no handler for kind".
  // Read by every create whose scope id this pass did not mint: a scope id is used once.
  const heldCopies = env.SCOPE_BACKUPS ? { scopeBackups: createR2BackupStore(env.SCOPE_BACKUPS) } : {};
  const managedTenantDeps: ManagedTenantDeps = {
    host,
    actor: SWEEP_ACTOR,
    resolveVerticalForScope,
    patchScriptBindings: patchScriptBindingsFor(env),
    ...heldCopies,
    // Read only by a request that mints, so a bad setting fails that request and not the drain (#4245).
    get hostnameDomain() {
      return platformHostnameDomain(env);
    },
  };
  const attempted: string[] = [];
  const environmentPeerCalls = environmentPeerCallsFor(env);
  const backgroundPause = drainBackgroundPauseFor(env, host, t, vertical);
  const report: ScopeDrainReport = await drainScopePlatformRequests(
    client,
    // #3695: the scope's delivery mode rides the pending read, for a deployment with no scope wake
    // to be told on (the auth-server's journal); a kernel scope ignores it.
    { ...drainContextOf(rec, vertical, () => host.admin.getTenant(SWEEP_ACTOR, t), reach), broker: delivery, ...deliveryEvidence },
    {
      [PROVISION_SIBLING_KIND]: provisionSiblingHandler({
        host,
        actor: SWEEP_ACTOR,
        resolveVerticalForScope,
        patchScriptBindings: patchScriptBindingsFor(env),
        ...heldCopies,
      }),
      // #2995 (K-64): a child of the drained scope, of a type its type declares. The parent and the
      // tenant are the scope the intent was drained from, never the payload; the host judges the link.
      [PROVISION_CHILD_KIND]: provisionChildHandler({
        host,
        actor: SWEEP_ACTOR,
        resolveVerticalForScope,
        patchScriptBindings: patchScriptBindingsFor(env),
        ...heldCopies,
      }),
      [ARCHIVE_SCOPE_KIND]: archiveScopeHandler({ host, actor: SWEEP_ACTOR }),
      // #1706: the asynchronous leg of a peer call. Module code runs inside the scope DO,
      // where it has no network and no egress worker to name it, so a handler asks for the
      // call instead and this delivers it — with the caller taken from the scope this drain
      // found the row in, never from the payload.
      [PEER_INVOKE_KIND]: peerInvokeHandler(peerInvokeDepsFor(env, host, resolveVerticalForScope)),
      [PROVISION_TENANT_KIND]: provisionTenantHandler(managedTenantDeps),
      [SET_ENTITLEMENTS_KIND]: setEntitlementsHandler(managedTenantDeps),
      // D-88 (#3186): the billing app's word on a team's card, as one audited entitlement. Only while named.
      ...(env.BILLING_APP ? { [SET_PAYMENT_STANDING_KIND]: setPaymentStandingHandler({ admin: host.admin, actor: SWEEP_ACTOR, billingApp: env.BILLING_APP }) } : {}),
      // #1054: a vertical's model host produced a usage line; the platform's ledger (meter 3).
      [MODEL_USAGE_KIND]: modelUsageHandler({
        host,
        // #3322: a key-day the gateway backstop counted is not counted again. Off unless switched on.
        ...(modelUsageBackstopOn(env) ? { backstop: { actor: SWEEP_ACTOR } } : {}),
        // D-88 (#3186): the line's team, against the serving ceiling. Off unless switched on.
        ...((ceiling) => (ceiling ? { afterUsage: (t) => ceiling.afterUsage(host.admin, SWEEP_ACTOR, t) } : {}))(
          servingCeilingOf(servingCeilingOptionsFor(env)),
        ),
      }),
      // #1232: a CP-less pass's schedule outcomes, landed in _substrat_sweep_runs.
      [SWEEP_RUNS_KIND]: sweepRunsHandler({ host }),
      // K-69: the scope's own wake signal after a promote — reconciled now if the directory says it
      // is behind, with the batched phase's own rule, reach and receipt.
      [PROVISION_RECONCILE_KIND]: provisionReconcileHandler({
        admin: host.admin,
        // Its own actor, so the admin log tells a receipt from the scope's ask from the pass's.
        actor: RECONCILE_ON_WAKE_ACTOR,
        enabled: reconcileOnWakeEnabled(env.PROVISION_RECONCILE_ON_WAKE),
        ...deliveryEvidence,
        reconcile: (tenant, scope, target) => reconcileOneScope(env, tenant, scope, target),
      }),
      // #2102: a vertical's mail, requested inside an operation and sent once it committed —
      // through the platform's sender, or the tenant connection that covers the `from`.
      // Claimed first, since another drain of the scope can hold the same pending row.
      [SEND_EMAIL_KIND]: oncePerIntent(
        claimIntentFor(env),
        sendEmailHandler(
          sendEmailDepsOf({
            host,
            actor: SWEEP_ACTOR,
            transportOf: (vertical, tenantId) => platformMailFor(env, host, vertical, tenantId),
            platformFrom: (name) => senderFor(env, name),
            senders: mailSendersFor(env),
          }),
        ),
      ),
      // An issuer's back-channel logout, posted to one app of the same tenant at a hostname the
      // directory holds.
      [DELIVER_LOGOUT_KIND]: deliverLogoutHandler({ admin: host.admin, actor: SWEEP_ACTOR }),
      // #3374 (K-58 step 6): a consent round a vertical asked for by writing. Redeemed by the
      // platform's page below, never here: the drain leaves a fresh one alone and settles an
      // expired one, so an abandoned request does not hold its pending-intent slot.
      [CONNECT_PROVIDER_KIND]: connectRequestDrainHandler(),
      // #3374 (b): a mailed connect link a vertical asked for by writing. The platform mints it and
      // mails it through its own sender, so the URL is never in the scope.
      [CONNECT_LINK_SEND_KIND]: oncePerIntent(claimIntentFor(env), connectLinkSendHandler(connectLinkSendDepsFor(env, host))),
      // #3374 (b), #3476: a pasted credential a vertical asked for by writing. Taken by the platform's
      // form below, never here: the drain leaves a fresh one alone and settles an expired one.
      [CONNECT_CREDENTIAL_KIND]: connectCredentialDrainHandler({ host, actor: SWEEP_ACTOR }),
      // #3374 (d)(1): the relay writes a vertical asks for by writing (bind, unbind, a connect link's
      // revoke, the mail-in address), run through each relay's own core for the scope this drain read
      // the row from. The routes stay accepted until step 7.
      ...relayWriteIntentHandlers(relayWriteIntentDepsFor(env, host)),
      // #574 phase 3: the outbound half of the platform-run connector pass. A CP-less
      // vertical routed a connector delivery here as an intent; this host holds the
      // directory, the sealed credential, and (via its connectorDelegation) the scope
      // write-back seam, so the SAME closure a self-host registers runs unchanged.
      // One handler per registered connector (#990) — an added connector cannot be
      // dispatchable-but-unregistered here. A poll-only connector (Fortnox) declares
      // no dispatch, so its intent kind stays undrainable — correctly, since nothing
      // legitimate can enqueue one.
      ...Object.fromEntries(
        CONNECTORS.flatMap((connector) => {
          const dispatch = connector.dispatch?.(env, host);
          if (!dispatch) return [];
          // #3530 step 6: production's dispatch for an install, the own-connection one for an
          // environment given connections of its own, and none (refused) for a provider without it.
          const ownDispatch = connector.ownDispatch?.(env, host);
          return [[
            connectorDispatchKind(connector.provider),
            connectorDispatchHandler({ host, connector: dispatch, ...(ownDispatch ? { ownConnector: ownDispatch } : {}) }),
          ]];
        }),
      ),
    },
    {
      ...drainFailureOptionsFor(host),
      // A vertical-defined provider's routed event (vertical-connectors.md §6.4), which no
      // registration above names: dispatched into the drained scope's own deployment.
      handlerFor: (kind) =>
        ownConnectionKind(kind) ? verticalConnectorDispatchHandler(verticalConnectorDepsFor(env, host, SWEEP_ACTOR)) : outsideDispatchFor(env, host, kind),
      ownConnectionKind: drainOwnConnectionKind(env),
      ...(environmentPeerCalls ? { environmentKind: environmentPeerCalls.kind } : {}),
      ...(opts?.skip?.length ? { skip: new Set(opts.skip) } : {}),
      // #3365: a kicked drain's rounds and budget (`PlatformDrainKickDO`); the sweep lists once.
      ...(opts?.rounds !== undefined ? { rounds: opts.rounds } : {}),
      ...(opts?.deadline !== undefined ? { deadline: opts.deadline } : {}),
      // K-69: the pass's check mode — an intent younger than this is its scope's own wake's.
      ...(opts?.holdFrom !== undefined ? { holdFrom: opts.holdFrom } : {}),
      ...(opts?.unwokenPast !== undefined ? { unwokenPast: opts.unwokenPast } : {}),
      ...(opts?.scopeWokeAt ? { scopeWokeAt: opts.scopeWokeAt } : {}),
      ...(brokerHold !== undefined ? { brokerHoldFrom: brokerHold } : {}),
      ...(brokerOverdueBefore !== undefined ? { brokerOverdueBefore } : {}),
      ...(brokerPeerHold ? { brokerPeerHold } : {}),
      ...(opts?.peerReturned?.length ? { peerNames: opts.peerReturned } : {}),
      ...(delivery.issuerMail ? { issuerMailBroker: true } : {}),
      ...(backgroundPause ? { backgroundPause } : {}),
      // A request pending past what its kind waits for is named in the report, read off the rows the
      // drain listed anyway, and filed once per scope and kind below. Nothing is read when none is.
      staleAfter: staleIntentAfterMs,
      // #3540: the due times the index is noted from, only for an app `INTENT_DRAIN_NET` selects.
      ...(intentDrainNetSelects(intentDrainNetFor(env), vertical) ? { reportOldest: true } : {}),
      attempted,
    },
  ).catch((err: unknown): ScopeDrainReport => {
    const move = attempted.length === 0 ? scopeMoveRefusalOf(err) : null;
    if (!move) throw err;
    return { drained: 0, done: 0, failed: 0, pending: 0, unreachable: true, move };
  });
  if (report.move) return { ...report, attempted };
  await fileStaleIntents({
    list: (filter) => host.admin.listOpsFailures(SWEEP_ACTOR, filter),
    record: (entry) => host.admin.recordOpsFailure({ actor: SWEEP_ACTOR, ...entry }),
    scope: { scopeId: s, vertical, versionId: rec.verticalVersionId ?? null },
    stale: report.stale,
    filed: staleIntentsFiled,
    ...(backgroundPause ? { pausedUntil: () => backgroundPause.pausedUntil() } : {}),
  });
  if (report.brokerOverdue && env.PLATFORM_DRAIN_KICK) {
    const ns = env.PLATFORM_DRAIN_KICK;
    await (ns.get(ns.idFromName(kickCoalescerName(t, s))) as unknown as Pick<PlatformDrainKickDO, 'keepIntents'>)
      .keepIntents(t, s)
      .catch((err: unknown) => console.error('platform drain: an overdue intent of a retired scope was not handed on; the next pass tries again', { scopeId: s, err }));
  }
  const { peerOverdueIds, ...answered } = report;
  if (peerOverdueIds && env.PLATFORM_DRAIN_KICK) {
    await (env.PLATFORM_DRAIN_KICK.get(env.PLATFORM_DRAIN_KICK.idFromName(kickCoalescerName(t, s))) as unknown as Pick<PlatformDrainKickDO, 'takePeerCalls'>)
      .takePeerCalls(t, s, peerOverdueIds, delivery.environment ?? null)
      .catch((err: unknown) => console.error("platform drain: the broker could not be asked for a scope's overdue peer calls; a later drain asks again", { scopeId: s, err }));
  }
  return {
    ...answered,
    attempted,
    vertical,
    script: scopeScriptKey(rec),
    // K-74: the app is live, and this is its broker's ask: what is left pending is come back for.
    ...(deliveryPath === 'broker-kick' ? { brokerOwned: true as const } : {}),
    ...(brokerOverdueBefore !== undefined ? { drainRetired: true as const } : {}),
    ...(delivery.retirementHeld ? { retirementHeld: true as const } : {}),
  };
}

/**
 * Staff session (OIDC, gated by the roster) when the roster D1 is bound, plus the
 * UNSAFE dev-actor header when explicitly enabled (local/test only). Session first;
 * neither → 401. Secure by default: a real deploy binds AUTH_DB and never sets
 * ALLOW_DEV_ACTOR.
 */
/**
 * Auth for the members surface (console → Members): STAFF sessions only. This
 * deliberately does not reuse `authFor`'s reader stack — the service token and a
 * builder session must never manage who has access. Dev actor stays, as the
 * console's local stub (§6) and the workerd test's path.
 */
function membersAuthFor(env: Env): PlatformActorAuth {
  const readers: PlatformActorAuth[] = [];
  if (env.AUTH_DB) {
    const roster = d1StaffRoster(env.AUTH_DB);
    readers.push(sessionPlatformAuth(oidcStaffSessionReader(env), roster));
    readers.push(sessionPlatformAuth(oidcStaffBearerReader(env), roster));
  }
  if (env.ALLOW_DEV_ACTOR === 'true') readers.push(UNSAFE_devPlatformActorAuth());
  return firstPlatformActorAuth(...readers);
}

/**
 * Enough to catch paste mistakes; the OIDC issuer is the authority on what an
 * email really is. Lowercased here so every store read/write agrees on the key.
 */
function memberEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const e = v.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

/**
 * The readers of a PERSON's staff sign-in: an OIDC session, gated by the D1 roster.
 * The roster is DATA, not config (#42): one actor per human, revocable by a timestamp rather than
 * by editing a secret (migrations/0002_staff_roster.sql). A browser presents the session as the
 * `sb_session` cookie; the CLI presents the SAME signed session as a bearer token (obtained via
 * the login broker, cli-auth.ts). Both reduce to the same roster gate — the CLI is a staff human,
 * not a shared actor.
 */
function humanStaffReaders(env: Env): PlatformActorAuth[] {
  if (!env.AUTH_DB) return [];
  const roster = d1StaffRoster(env.AUTH_DB);
  return [sessionPlatformAuth(oidcStaffSessionReader(env), roster), sessionPlatformAuth(oidcStaffBearerReader(env), roster)];
}

/**
 * Who a request's credential names when it is a person's staff sign-in, and null for anything
 * else (D-63, #2300): never the service token, never the dev actor. A store driver release is
 * published by a person.
 */
function humanStaffActorFor(env: Env): ((request: Request) => Promise<PlatformActorId | null>) | undefined {
  const readers = humanStaffReaders(env);
  if (readers.length === 0) return undefined;
  const auth = firstPlatformActorAuth(...readers);
  return async (request) => (await auth(request)) ?? null;
}

/** #3395: the directory object's routing read model methods. A stub per call, never held. */
interface RouteReadModelDirectory {
  reconcileRouteReadModel(opts?: { limit?: number }): Promise<{ checked: number; queued: number } | null>;
  publishRouteReadModel(opts: { apply?: boolean }): Promise<{ status: unknown; flushed: unknown }>;
}
const directoryRouteReadModel = (env: Env): RouteReadModelDirectory =>
  env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as RouteReadModelDirectory;

/** K-68 step 3c: the directory object's split status reads. A stub per call, never held. */
interface DirectorySplitDirectory {
  directoryMirrorStatus(): Promise<unknown>;
  setDirectoryMirrorStopped(stopped: boolean, actor: string): Promise<{ refused: string } | { enabled: boolean }>;
  directoryBackfillStatus(query: { after?: string; limit?: number }): Promise<unknown>;
  requestTenantSummaries(query: { after?: string; limit?: number }): Promise<unknown>;
  requestInstallProjections(query: { after?: string; limit?: number }): Promise<unknown>;
  compareInstallIndex(vertical: string, query: { after?: string; limit?: number }): Promise<unknown>;
  reprojectTenantInstalls(tenantId: string, apps: string[]): Promise<unknown>;
  directoryVerifyStatus(query: { after?: string; owner?: string; limit?: number }): Promise<unknown>;
  directoryCutoverStatus(query: { tenantId?: string; after?: string; limit?: number }): Promise<unknown>;
  cutOverTenantDirectory(tenantId: string, to: 'on' | 'off', actor: string): Promise<{ row: unknown } | { refused: string }>;
  directoryCutoverParity(query: { after?: string; limit?: number }): Promise<unknown>;
  directoryTenantCutoverParity(tenantId: string): Promise<unknown>;
  directoryCutoverPreflight(tenantId: string): ReturnType<ControlPlaneDO['directoryCutoverPreflight']>;
  directoryObjectBookmarks(target: string, at?: string): Promise<unknown>;
  rewindDirectoryObject(target: string, input: { bookmark?: string; at?: string; force?: boolean }, actor: string): Promise<{ refused: string } | { rewindingTo: string; undo: string; refill: { asked: boolean } }>;
  directoryObjectExports(tenantId: string): Promise<{ refused: string } | { exports: string[] }>;
  restoreDirectoryObject(tenantId: string, input: { key: string; force?: boolean }, actor: string): Promise<{ refused: string } | { epoch: number; undo: string | null; refill: { asked: boolean } }>;
}
const directorySplit = (env: Env): DirectorySplitDirectory =>
  env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DirectorySplitDirectory;

/**
 * The control-plane API's options, one builder for the request path and for the scheduled pass, which
 * builds the same API to retry the subject erasures the platform owes (#37) when one is due.
 */
function controlPlaneApiOptionsFor(env: Env, apiHost: CloudflareScopeHost): ControlPlaneApiOptions {
  // Follow-on 4: the fleet walk's one write, a deployed script's four wire settings.
  const wireSettings = wireSettingsFor(env);
  return {
    host: apiHost,
    authenticate: authFor(env),
    // The console's assistant: absent while its switch is off, and its routes say so.
    assistant: assistantFor(env),
    // D-66: off until set. `WAITED_DEPLOYS=refuse` refuses a deploy whose client does not ask to have the build accepted.
    ...(waitedDeploysOf(env.WAITED_DEPLOYS).refuse ? { waitedDeploys: 'refuse' as const } : {}),
    // #1705 PR 3: edge health reaches both ends the way the sweep does. Absent, a hosted
    // edge reads `unavailable`.
    crossVertical: crossVerticalFor(env, apiHost),
    // #1054: the platform's margin over list for model usage it provides. Whole percent.
    ...(env.MODEL_MARGIN_PERCENT ? { modelMarginPercent: Number(env.MODEL_MARGIN_PERCENT) } : {}),
    // #1054: the ledger against Cloudflare's AI analytics, for staff. Absent the account token, 501.
    ...(modelCostReaderFor(env) ? { modelReconciliation: { reader: modelCostReaderFor(env)!, gatewayProviders: GATEWAY_PROVIDERS } } : {}),
    sweeperRetired: (app) => {
      const net = sweepNetApps(env.VERTICAL_SWEEP_NET);
      return net.state === 'selected' && net.mode === 'retired' && (net.apps === 'all' || net.apps.has(app));
    },
    // K-69's safety net (#3540): the evidence the index keeps, readable wherever it is bound, switch
    // on or off, so what a watch period recorded can still be read after the switch is turned off.
    ...(env.TENANT_DUE_INDEX ? { tenantDueEvidence: (q: TenantDueEvidenceQuery) => tenantDueEvidenceOf(env.TENANT_DUE_INDEX!, q) } : {}),
    directoryArmedWork: () => directoryArmedWorkOf(env),
    ...(env.TENANT_DUE_WORK ? { tenantDueObjects: (ids: readonly string[]) => tenantDueObjectsOf(env.TENANT_DUE_WORK!, ids) } : {}),
    // #2365: code reviews are metered to the tenant and zero-rated through the runner's phase 2.
    reviewUsage: { scope: REVIEW_SENTINEL_SCOPE, zeroRated: REVIEWS_ZERO_RATED },
    // #3108: a seeded preview's login, at this control plane's own persona issuer.
    ...(personaIssuerSeam(env) ? { personaIssuer: personaIssuerSeam(env) } : {}),
    // #971: the CLI freshness nudge. Deployment vars, passed through only when set so
    // an unconfigured deployment emits no header and the CLI reads nothing.
    ...(env.CLI_MIN_VERSION || env.CLI_LATEST_VERSION
      ? {
          cliAdvisory: {
            ...(env.CLI_MIN_VERSION ? { minVersion: env.CLI_MIN_VERSION } : {}),
            ...(env.CLI_LATEST_VERSION ? { latestVersion: env.CLI_LATEST_VERSION } : {}),
          },
        }
      : {}),
    // A tenant user acting on their own verticals — self-serve, no vetting roster.
    // Tried only after staff/service auth declines (control-plane-api middleware).
    // A CI push token (`spt1.…` in x-service-token) authenticates as the same kind
    // of principal — tenant-scoped builder, never staff — via the second reader.
    authenticateBuilder: firstBuilderAuth(
      oidcBuilderReader(hostFor(env), env),
      ...(env.PUSH_TOKEN_SECRET ? [pushTokenBuilderAuth(env.PUSH_TOKEN_SECRET)] : []),
      // D-94: a person the app holding a scope let build, pushing through the studio. Read only
      // while the studio lets a tenant's people build at all.
      ...(env.TENANT_TOKEN_SECRET && env.STUDIO_TENANT_SIGN_IN
        ? [scopeBuilderTokenAuth(env.TENANT_TOKEN_SECRET, SERVICE_ACTOR)]
        : []),
      // D-66: the credential a push to a connected repository starts its one build with.
      ...(env.TENANT_TOKEN_SECRET ? [buildTokenAuth(env.TENANT_TOKEN_SECRET)] : []),
    ),
    // The dashboard's own credential (#977): tenant-scoped, read BEFORE staff, and
    // audited as the SAME service actor a platform service token already resolves
    // to — the actor is this host's decision, never the token's. What changes is
    // WHOSE data it can reach, which the plane now refuses rather than trusting the
    // dashboard to narrow. Absent secret ⇒ no tenant-scoped path at all.
    ...(env.TENANT_TOKEN_SECRET
      ? { authenticateTenantService: tenantTokenAuth(env.TENANT_TOKEN_SECRET, SERVICE_ACTOR) }
      : {}),
    tenantTokenSecret: env.TENANT_TOKEN_SECRET,
    appManagement: env.STUDIO_ACCESS,
    publishApprovalTeams: env.PUBLISH_APPROVAL_TEAMS,
    // #4599: a model setting on an install from the CLI is judged against the platform's list.
    selectableModel,
    resolveRegionalConfig: (scope) => regionalConfig(env.AUTH_DB, scope, env),
    requireIssuerConfigClaim: env.CONFIGURE_REQUIRE_ISSUER_CLAIM === 'true',
    pushTokenSecret: env.PUSH_TOKEN_SECRET,
    maskSalt: env.MASK_SALT,
    // Every scope that names an app lives in that app's deployment, reached through the dispatch rungs below;
    // one that no rung resolves is a failed read, never the co-located host's empty database.
    delegatesToVerticals: true,
    // #726 gap 2: what each connector this platform operates DECLARES it needs, so
    // every reconcile heals a connection toward it. Wired from the connector's own
    // exported constant rather than a list here — a second copy is how the dashboard
    // catalog came to disagree with the connector for months (#716), and
    // `lint:connector-grants` holds that catalog to this same declaration.
    connectorGrants: connectorGrantsFor(),
    resolveVertical: resolveVerticalFor(env),
    resolveVerticalVersion: resolveVerticalVersionFor(env),
    resolveVerticalRef: resolveVerticalRefFor(env),
    ...(env.COPY_JOBS ? { copyJobs: durableCopyJobs(env.COPY_JOBS), storeMoveJobs: durableStoreMoveJobs(env.COPY_JOBS) } : {}),
    snapshotStoreJobs: snapshotStoreJobStarts(env.SNAPSHOT_STORE_JOBS),
    ...(env.DIRECTORY_LAKE_STREAM ? { directoryLakeSink: createPipelinesDirectoryLakeSink(env.DIRECTORY_LAKE_STREAM) } : {}),
    platformScopeStores: platformStoresFor(env),
    deployVertical: deployVerticalFor(env),
    startReconcileWarmup: reconcileWarmupStarterFor(env),
    traceSampling: traceSamplingDefaultsFor(env),
    sourceBuilds: sourceBuildService(env.SOURCE_BUILDER, env.SERVICE_TOKEN, env),
    ...withTenantStudioEnd(env),
    serviceActor: SERVICE_ACTOR,
    askStudioBuilder: askStudioBuilder(env),
    ...facetUploadOptions(env),
    ...(env.ROUTES_FACETS === 'on' ? { routesFacets: true } : {}),
    ...(env.PLATFORM_HOST === 'on' ? { platformHost: true } : {}),
    ...scopeFacetMoveUploadOptions(env),
    ...gatedFenceOptions(env),
    ...(env.BROKER_HANDOFF_REQUIRED === 'on' ? { brokerHandOffRequired: true } : {}),
    ...(env.ENVIRONMENT_PAIRED_PEER_CALLS === 'on' ? { environmentPeerPairs: true } : {}),
    ...(env.ENVIRONMENT_RECORDED_CONNECTIONS === 'on' ? { environmentRecordedConnections: true } : {}),
    // D-83 with D-89: the directory binds environments for contracts only where K-69 owns the reconciles.
    ...(reconcileOwnedByTenant(env) ? { environmentContractBindings: true } : {}),
    builderTurns: builderTurnsService(env.SOURCE_BUILDER, env.SERVICE_TOKEN),
    studioRecordBackfill: studioRecordBackfillService(env.SOURCE_BUILDER, env.SERVICE_TOKEN),
    builderSandboxObjects: builderSandboxObjectsService(env.SOURCE_BUILDER, env.SERVICE_TOKEN),
    githubRepositoryAccess: async (_tenantId, owner, repo, installationId, scope) => {
      const cfg = githubConfig(env);
      if (!cfg) throw new ControlPlaneError(503, 'GitHub source access is not configured');
      const token = await installationToken(cfg, installationId, { name: repo, write: scope === 'write' });
      const response = await gh(cfg, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, `Bearer ${token}`);
      if (!response.ok) throw new ControlPlaneError(404, 'repository is not accessible through this tenant connection');
      return { remote: `https://github.com/${owner}/${repo}.git`, token };
    },
    githubCheckRuns: async (input) => {
      const cfg = githubConfig(env);
      if (!cfg) throw new ControlPlaneError(503, 'GitHub check runs are not configured');
      return writeGithubCheckRuns(cfg, input, env.PLATFORM_CONNECT_URL);
    },
    githubChanges: async ({ owner, repo, installationId }) => {
      const cfg = githubConfig(env);
      if (!cfg) return { unavailable: 'this control plane has no GitHub App configured' };
      return readGithubChanges(cfg, { owner, repo, installationId });
    },
    // RFC wire-signing step 2 (follow-on 3): what both uploads give a deployment's verifier.
    storeActorKeys: storeActorKeysFor(env),
    // D-91: the hosts carrier the egress gate's props are read from, on whenever the gate is named.
    servedOutboundBinding: egressGateUploadOptions(env).egressGate !== undefined,
    wireUpload: {
      scopePrompts: scopePromptsUploadOptions(env).scopePrompts !== undefined,
      routerKeys: env.WIRE_ROUTER_PUBLIC_KEYS,
      platformKeys: env.WIRE_PLATFORM_PUBLIC_KEYS,
      downChannel: env.WIRE_DOWN_CHANNEL,
      cutoverWindowHours: env.WIRE_CUTOVER_WINDOW_HOURS,
    },
    ...(wireSettings ? { wireSettings } : {}),
    ensureScopeStores: ensureScopeStoresFor(env),
    storeReleases: storeReleasesFor(env),
    outsideConnectorReleases: outsideConnectorReleasesFor(env),
    humanStaffActor: humanStaffActorFor(env),
    fetchVerticalModules: fetchVerticalModulesFor(env),
    deleteVerticalScript: deleteVerticalScriptFor(env),
    ...(namespaceScriptsFor(env) ? { listNamespaceScripts: namespaceScriptsFor(env)! } : {}),
    ...(env.OUTSIDE_CONNECTOR_NAMESPACE ? { furtherNamespaces: [outsideConnectorScriptsOf(env, env.OUTSIDE_CONNECTOR_NAMESPACE)] } : {}),
    // #4107: only with the platform's CF credential.
    ...(restorePassApplicationFor(env) ? { restorePassApplication: restorePassApplicationFor(env) } : {}),
    managedTenantUsage: 'on' as const,
    managedTenantList: 'on' as const,
    ...(env.PEOPLE_BINDING_BACKFILL === 'on' ? { peopleBindingBackfill: 'on' as const } : {}),
    ...(env.BILLING_GATE === 'on' ? { billingGate: 'on' as const, billingGateCache: BILLING_GATE_CACHE } : {}),
    ...(env.BILLING_CARD === 'on' && env.BILLING_APP ? { billingCard: { app: env.BILLING_APP, doors: stripeBillingCardDoors(env) } } : {}),
    ...(env.BILLING_OVERAGE === 'on' && env.BILLING_CARD === 'on' && env.BILLING_APP ? { billingOverage: {} } : {}),
    // D-88 (#3186): the serving ceiling and the pause at the allowance, each off unless switched on;
    // their notices go to the dashboard's BillingNotices when bound.
    ...(({ billingServingCeiling, billingServingCeilingUsd, billingAllowancePause, servingNotify }) => ({
      ...(billingServingCeiling ? { billingServingCeiling } : {}),
      ...(billingServingCeilingUsd ? { billingServingCeilingUsd } : {}),
      ...(billingAllowancePause ? { billingAllowancePause } : {}),
      ...(servingNotify ? { servingNotify } : {}),
    }))(servingCeilingOptionsFor(env)),
    ...(env.VERSION_RETIREMENT === 'on' ? { versionRetirement: 'on' as const } : {}),
    ...(env.VERSION_REWRAP === 'on' ? { versionRewrap: 'on' as const } : {}),
    ...(env.WIRE_CREDENTIAL_WITHDRAW ? { wireCredentialWithdraw: env.WIRE_CREDENTIAL_WITHDRAW } : {}),
    ...(env.MIGRATION_LOADER ? { extractMigrations: loaderMigrationExtractor(env.MIGRATION_LOADER) } : {}),
    fetchVerticalAsset: fetchVerticalAssetFor(env),
    patchScriptBindings: patchScriptBindingsFor(env),
    observability: observabilityFor(env),
    wireCountsCache: WIRE_COUNTS_CACHE,
    relayCaller: relayCallerCoverageOf(env),
    ...(brokerDatasetRefusedOf(env) ? { brokerDatasetRefused: brokerDatasetRefusedOf(env) } : {}),
    // #1334: the lake's query engine. Absent unless fully configured ⇒ the lake route 501s.
    lakeQuery: lakeQueryFor(env),
    // K-68: the registry's staff team list and hostname claims; absent with no DIRECTORY_REGISTRY ⇒ 501.
    ...directoryRegistryFor(env),
    // K-68 3f, B3: the fleet's connection list, off unless `DIRECTORY_CONNECTION_LIST` says otherwise.
    ...connectionListFor(env),
    ...(env.REFUSE_OLD_SPELLINGS?.trim() === 'on' ? { refuseOldSpellings: true } : {}),
    traceDeliveries: env.BROKER_TRACE_DELIVERIES === 'lake' ? 'lake' : undefined,
    // D-85: the container pass ledger, off unless the environment turns it on.
    ...(env.CONTAINER_PASS_LEDGER?.trim() === 'on' ? { containerPassLedger: 'on' as const } : {}),
    // Target §11: the trace read finds a trace's events in the lake by their trace id, which the
    // drain writes into every row (`EVENT_ROW_SHAPE`).
    traceEvents: 'lake',
    directoryLakeReads: directoryLakeReadsOf(env),
    // K-70: the windows the pass prunes to, so a history read and the census cut where it does.
    ...(() => {
      const { windows } = directoryLakePruneOf(env, false);
      return windows ? { directoryLakeWindows: windows } : {};
    })(),
    // #605: the same connector closure the dispatch and the sweep already use, in its
    // third role — answering FOR a connection instead of acting through one. The
    // control plane is the only place that can: it holds the directory, the secret
    // box, and the sanctioned egress. Keyed by provider, so `control-plane-api`
    // learns no Scrive vocabulary and an unwired provider 501s honestly.
    connectionInspectors: connectionInspectorsFor(env),
    // #3221: the pass's own reader and binders, behind the tenant's door choosing which
    // connection an install's checkouts go through.
    connectionLandings: {
      read: (slug, versionId) => apiHost.versionConnectionLandings(slug, versionId),
      binders: connectionBindersFor(env),
      binderFor: connectionBinderFor(env, apiHost, SERVICE_ACTOR),
    },
    // #4315: the tenant's door to a bound folder's mode (`sourceBindingModesFor`). Off unless
    // SOURCE_ITEM_UPLOAD=on; off, its routes answer 404 as before.
    ...(env.SOURCE_ITEM_UPLOAD === 'on' ? { sourceBindingModes: () => sourceBindingModesFor(env, SERVICE_ACTOR)! } : {}),
    // #3410: verifies a scope's own consent round, which this plane signed at connect-url.
    connectState: connectStateKeysOf(env),
    // #4806: the dashboard's reconnect of an app-defined connector's lapsed sign-in, on the same rounds.
    ...(appConnectorOAuthOn(env)
      ? {
          connectorReconnect: {
            ...(env.PLATFORM_CONNECT_URL ? { connectOrigin: env.PLATFORM_CONNECT_URL } : {}),
            connectState: connectStateKeysOf(env),
            flows: connectFlowsFor(),
            ...appOAuthMintOptionFor(env),
          },
        }
      : {}),
    // #2343: a mail connection's send test, through the senders the email relay uses.
    mailSenders: mailSendersFor(env),
    // #2611: a team's door to its apps' mail-in addresses (the dashboard's Integrations tab).
    mailIn: mailInTenantDoor(env, () => hostFor(env)),
    // vertical-connectors.md §6.4: a vertical-defined provider, answered by its vertical's code.
    verticalConnectorInspector: (provider, context) =>
      verticalConnectorInspector(
        (() => {
          const h = hostFor(env);
          return verticalConnectorDepsFor(env, h, SERVICE_ACTOR, sourceUploadEndingFor(env, h));
        })(),
        provider,
        context,
      ),
    verticalConnectorDeclaration: servingConnectorDeclaration(env, SERVICE_ACTOR),
    connectorWebhookAddress: (id) => webhookAddressFor(env, hostFor(env), SERVICE_ACTOR, id),
    // D-98 (#4846): a person types into this door (the dashboard's), so it may save their server's address.
    typedHosts: typedHostDoorFor(env),
    // D-81 (#3640): the stored connectors of a running version, for the unbound-credentials read.
    versionConnectors: (vertical, versionId) => apiHost.versionConnectors(vertical, versionId),
    // #3365: a credential just stored — drain what waited for it, rather than the next sweep.
    // #3530 step 6: and a named environment's own connection, made by a consent round, reaches its scope now.
    onConnectionUpserted: async ({ tenantId: t, vertical, provider, ownerScopeId }) => {
      await Promise.all([
        kickConnectionDrains(env, t, vertical),
        reconcileOwnConnectionScope(env, { tenantId: t, ownerScopeId }),
        armUpsertedConnections(env, { tenantId: t, vertical, provider }),
        endSweepWaits(env, { tenantId: t, vertical, provider }),
      ]);
    },
    // #3365: a re-driven delivery is the scope's drain's to run now.
    onDeliveryRedriven: (scope) => kickPlatformDrainUnasked(env, scope),
    // Where the refs the console shows actually resolve, so staff get a link into the
    // Cloudflare dashboard instead of an id to hunt for. Account id + namespace only —
    // no credential — and absent when the account is not configured, which is the
    // self-host shape (the console then renders plain identifiers).
    platformRuntime: platformRuntimeFor(env),
    // The windows the sweep below reaps and prunes by, so the console can say until when a delete is undone.
    platformRetention: {
      archivedScopeDays: scopeRetentionDays(env.SCOPE_RETENTION_DAYS) ?? null,
      scopeBackupDays: parseRetentionDays(env.SCOPE_BACKUP_RETENTION_DAYS) ?? null,
      deletedTenantDays: parseRetentionDays(env.TENANT_RETENTION_DAYS) ?? null,
    },
    doNamespaces: doNamespacesFor(env),
    // #493 — the recoverable copy a reap leaves behind. Undefined when the bucket
    // is not bound, which is what makes an asked-for backup refuse rather than
    // silently skip.
    ...(env.SCOPE_BACKUPS ? { scopeBackups: createR2BackupStore(env.SCOPE_BACKUPS) } : {}),
    // #40 — the platform's own copy. Same absent-means-501 posture as the scope
    // store above: a control plane running with no directory backup should say so
    // when asked, not answer an empty list that reads like "nothing to restore".
    ...(env.DIRECTORY_BACKUPS
      ? {
          directoryBackups: createR2DirectoryBackupStore(env.DIRECTORY_BACKUPS),
          directoryBackupByReference: parseDirectoryCopyByReference(env.DIRECTORY_BACKUP_BY_REFERENCE).mode,
        }
      : {}),
    // #305 §4.7 — a custom-domain bind drives Cloudflare-for-SaaS issuance; a
    // platform mint under one of these base domains rides the wildcard.
    provisionHostname: provisionHostnameFor(env),
    platformBaseDomains: platformBaseDomains(env),
    // What a preview or a person's install is named under. Read when one mints, and refused there
    // when unset or wrong, never defaulted to a base domain (#4245).
    get platformHostnameDomain() {
      return platformHostnameDomain(env);
    },
    // K-69 (#3540): a bind or a verify that leaves a custom domain owed a step makes it due on
    // the tenant's alarm, a minute on. Off, the scheduled pass takes the step.
    ...(tenantOwnsDueWork(env, 'hostname')
      ? { onHostnameIssuanceOwed: (row: HostnameBinding) => handOverHostnames(env, [row], Date.now() + HOSTNAME_ISSUANCE_FIRST_LOOK_MS) }
      : {}),
    // K-69 (#3540): a status write that leaves a platform hostname off `active` makes its heal
    // due on the tenant's alarm, at the quarter hour the pass would have healed it. Off, the pass heals it.
    ...(tenantOwnsDueWork(env, 'hostname-heal')
      ? { onPlatformHostnameHealOwed: (row: HostnameBinding) => handOverHostnames(env, [row], Date.now() + HOSTNAME_ISSUANCE_POLL_MS, 'hostname-heal') }
      : {}),
    // #1544 — an Auth Server install's client at the platform's social relay.
    socialRelay: socialRelayFor(env),
  };
}
function authFor(env: Env): PlatformActorAuth {
  const readers: PlatformActorAuth[] = [...humanStaffReaders(env)];
  // A connected vertical registers as a service (shared token), not staff.
  if (env.SERVICE_TOKEN) readers.push(serviceTokenAuth(env.SERVICE_TOKEN, SERVICE_ACTOR));
  // Local dev / test only.
  if (env.ALLOW_DEV_ACTOR === 'true') readers.push(UNSAFE_devPlatformActorAuth());
  return firstPlatformActorAuth(...readers);
}

/** #3324: `CONNECTOR_SWEEP_PAUSED` as the set the sweep reads; empty when unset. */
export function pausedConnectionsOf(value: string | undefined): ReadonlySet<string> {
  return new Set((value ?? '').split(/[\s,]+/).filter(Boolean));
}

/**
 * The connector sweep's options (#3324), one builder for the pass and for a connection's own object
 * (K-69, step 4.2), so both sweep with the same sweepers, landings, recorders and pause. Ledger
 * writes are tracked on `writes`, which the caller settles before it returns.
 */
function connectorSweepOptionsFor(
  env: Env, host: CloudflareScopeHost, writes: ReturnType<typeof pendingWrites>, owner: ConnectorSweepOwner, path: 'alarm' | 'pass',
): ConnectorSweepOptions {
  const index = tenantDueIndexFor(env);
  const recordSweepRun = (e: SweepRunInput) => writes.track(host.admin.recordSweepRun(e).then(async () => {
    if (typeof owner === 'object' && e.kind === 'connector' && owner.connectionId === e.connectionId) {
      console.log('connector-sweep-pilot', { connectionId: e.connectionId, path, outcome: e.outcome });
    }
    // #3376: a selected connection's outcome, kept as evidence beyond the log's week.
    const receipt = index ? connectorSweepReceiptOf(owner, e, path, Date.now()) : undefined;
    if (index && receipt) await recordTenantDueEvidence(index, receipt);
  }).catch(() => undefined));
  const recordFailure = (entry: Omit<OpsFailureInput, 'actor'>) =>
    writes.track(
      host.admin.recordOpsFailure({ actor: SWEEP_ACTOR, ...entry }).catch((err: unknown) =>
        console.error('sweep-failure record failed', { reference: entry.reference, error: err instanceof Error ? err.message : String(err) }),
      ),
    );
  return {
    actor: SWEEP_ACTOR,
    // Sanctioned egress for the connector sweepers below.
    fetch: globalFetch,
    // #574: the platform runs the connector pass FOR dispatch verticals — they are
    // CP-less and cannot reach the connection directory. The sweep enumerates THIS
    // directory's connections, opens each with the coordinator-held secret box, polls
    // the provider, and writes back through the vertical's /internal/connector-*
    // surface (the host's connectorDelegation). A connection whose secret cannot be
    // opened (no CONNECTION_SEAL_KEY) fails its sweep loudly: its row says so under a
    // reference, and the text is staff's ledger row under it (`recordFailure` below).
    sweepers: connectorSweepersFor(env),
    // A vertical-defined provider (vertical-connectors.md §6.4) is swept, and bound below, by
    // calling into its vertical: one call per bound scope, to that scope's own deployment, or, for a
    // connector that declares it, one for the whole connection, landed here in each scope (#3376).
    // An outside connection (#2614) is swept, and bound below, by the release it runs, in its own script.
    sweeperFor: (c) => {
      if (isVerticalConnectorProvider(c.provider)) return verticalConnectorSweeper(verticalConnectorDepsFor(env, host, SWEEP_ACTOR), c);
      const outside = outsideRunDepsFor(env, host, SWEEP_ACTOR, c);
      return outside ? outsideConnectorSweeper(outside, c) : undefined;
    },
    sweepEveryMinutes: connectorSweepEveryMinutesFor(),
    sweepNeverWaitedOut: connectorSweepNeverWaitedOutFor(),
    // #2316: each live connection is granted and bound from the landings its vertical's running
    // version declares, before it is swept — so a company approved through a connect link lands
    // without anyone running `substrat connection bind`.
    connectionLandings: {
      read: (slug, versionId) => host.versionConnectionLandings(slug, versionId),
      binders: connectionBindersFor(env),
      binderFor: connectionBinderFor(env, host, SWEEP_ACTOR),
    },
    recordSweepRun,
    recordFailure,
    // #3324: awaited, unlike the row above: the attempt must be on record before the sweep can
    // take the isolate down, or a sweep that does is run again on every pass. A rejected write
    // holds that connection back a pass.
    recordSweepAttempt: (e) => host.admin.recordSweepRun(e),
    pausedConnections: pausedConnectionsOf(env.CONNECTOR_SWEEP_PAUSED),
  };
}

/**
 * The scheduled pass's ledger writes, fired without waiting so a slow or failing write never holds
 * up or sinks the phase that made it, and settled before `scheduled` returns. A write still in
 * flight when the handler returns is dropped by the runtime. After #3324 moved the connector sweep
 * to the end of the pass, that dropped the last connection's outcome row on every pass, and the
 * next pass read the attempt it closed as a crashed sweep and backed a healthy connection off.
 * A rejected write is settled like any other; the recorders log their own. `settle` also waits
 * for writes tracked while it waits.
 */
export function pendingWrites(): { track<T>(write: Promise<T>): Promise<T>; settle(): Promise<void> } {
  const pending = new Set<Promise<unknown>>();
  return {
    // Hands the write back, so a caller that must order something after it (a connector sweep closes
    // its attempt after the outcome row, #3324) can await it; others ignore it.
    track(write) {
      pending.add(write);
      const done = () => void pending.delete(write);
      void write.then(done, done);
      return write;
    },
    async settle() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  };
}

export default {
  /**
   * Inbound mail (#2611): Email Routing on the receiving subdomain hands every message here. It is
   * refused at SMTP time or made durable before this returns; delivery follows in `waitUntil`, and
   * the connector sweep in `scheduled` retries what did not land.
   */
  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext): Promise<void> {
    await handleInboundEmail(message, env, ctx, hostFor(env));
  },

  /**
   * The platform's scheduled pass (docs/architecture/scheduler.md; cron in wrangler.jsonc):
   * `runPlatformSweep`, whose GC phase reaps expired snapshot forks (preview-and-
   * snapshots.md §3/§9). Executor drains are skipped here — this deployment's SCOPE
   * namespace is the module-less placeholder, so there is nothing to drain; verticals
   * drain their own. The reap is the ORCHESTRATED delete: wipe the fork's storage in
   * the vertical deployment that actually holds it (resolved by bound version, like
   * introspection), then the in-process delete for the directory row + audit. Without
   * DISPATCH/PLATFORM_SECRET the vertical hop is skipped and only co-located storage
   * is wiped — correct for a single-deployment environment, and the directory row
   * never outlives the bytes either way.
   */
  async scheduled(_controller: ScheduledController, workerEnv: Env, ctx?: ExecutionContext): Promise<void> {
    const env = passEnvOf(workerEnv);
    // Independent of the quarter-hour sweep and its slot claim. Leave delivery
    // headroom inside D-77's five-minute target, even on a sweep boundary.
    if (_controller.cron === '*/3 * * * *') {
      if (!env.AUTH_DB) return;
      const { admin } = hostFor(env);
      const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as DurableObjectStub<ControlPlaneDO>;
      await admin.summarizeAccess?.(SWEEP_ACTOR);
      try {
        await publishRegionDirectories(env.AUTH_DB, {
          listHostnames: (actor, filter) => admin.listHostnames(actor, filter),
          listScopes: (actor, filter) => admin.listScopes(actor, filter),
          readRegionRoute: (hostname, tenantId) => directory.readRegionRoute(hostname, tenantId),
          manifestOf: regionManifestOf(env),
        }, SWEEP_ACTOR, env);
      } finally {
        await admin.flushAccessSummary?.(SWEEP_ACTOR);
      }
      return;
    }
    // #4189: a slot can be delivered again beside a later one, and two passes do the same work twice.
    const pass = await claimScheduledPass(scheduledPassClaimsFor(env), _controller.scheduledTime);
    if (!pass) return;
    // #3395: the routing read model's drift repair, FIRST: it is a few hundred directory reads, and
    // a pass that exhausts the isolate later on must not take it down with it. A failure is logged
    // and left to the next pass; the directory's own publishing does not depend on this.
    try {
      const reconciled = await directoryRouteReadModel(env).reconcileRouteReadModel();
      if (reconciled && reconciled.queued > 0) {
        console.log(JSON.stringify({ routeReadModel: 'reconcile', ...reconciled }));
      }
    } catch (err) {
      console.error('route read model: reconcile failed', err);
    }
    // K-69's nudge (#3540), wherever the index is bound: before the handoff checks below, which
    // stay as the reserve and catch whatever it did not reach.
    await nudgeTenantDueWork(env);
    const host = hostFor(env);
    // K-73 (amends K-24; #3326): every read this pass makes as the sweep actor is bookkeeping, and
    // lands as ONE access-log row for the pass, written when it ends however it ends. The phases
    // outside `runPlatformSweep` (copies, reaps, the digest, the connector sweep) are in it too, and
    // so is every other host the pass builds from this `env`. A pass killed before it ends leaves the
    // copy `passEnvOf`'s keeper holds, and a later pass writes its row.
    await host.admin.summarizeAccess?.(SWEEP_ACTOR);
    // #1416 — where the failure digest starts when no digest has left a mark: the previous pass's own
    // row, read BEFORE the sweep writes this pass's. Skipped entirely when nobody has opted in.
    let digestSince = env.STAFF_ALERT_EMAIL
      ? await failureDigestWatermark({ admin: host.admin, actor: SWEEP_ACTOR, passStartedAt: new Date() })
      : undefined;
    // A pass that spends its calls cannot say so itself, and the digest is the last phase, the one it
    // loses first. The claim knows a pass started and never released, so this one says it, now, while
    // its own calls are there: one row and one mail a day at most (`reportUnclosedPass`). Never throws.
    // That mail is the digest for the window so far, so when it went the last one starts after it and
    // does not name the row again; when it did not, the last digest is the retry and keeps it.
    if (pass.unclosedSince) {
      const told = await reportUnclosedPass({
        unclosedSince: pass.unclosedSince,
        admin: host.admin,
        actor: SWEEP_ACTOR,
        mail: async () =>
          digestSince === undefined
            ? { status: 'skipped' }
            : sendFailureDigest({
                admin: host.admin,
                actor: SWEEP_ACTOR,
                transport: countedTransport(env, transportFor(env), async () => 'kept'),
                from: senderFor(env, 'Substrat alerts'),
                recipients: env.STAFF_ALERT_EMAIL,
                since: digestSince,
                marks: digestMarksFor(env),
                reportErrors: [],
                consoleUrl: env.PLATFORM_CP_URL,
              }),
      });
      if (told.mailed) digestSince = new Date().toISOString();
    }
    try {
      const resolveVersion = resolveVerticalVersionFor(env);
      const resolveRef = resolveVerticalRefFor(env);
      const retainedReapDeps = retainedReapDepsFor(env, host, resolveRef, resolveVersion);
      // #1722: settle crashed moves before reaps, which refuse an outstanding copy claim.
      // K-69 (#3540): every tenant's copy cleanup runs from its own alarm; the pass only checks each is armed.
      if (resolveRef && tenantOwnsDueWork(env, 'copies')) {
        await checkTenantCopyAlarms(env).catch((err) => console.error('scope-copy alarm check failed', err));
      }
      // K-63 (#3624): erasures still owed to a master's dependents, asked again. A bounded batch of
      // what is owed, not a pass over scopes; a failure is the next pass's, and is logged.
      try {
        const now = new Date().toISOString();
        const doors = (await host.admin.dueDependentErasures?.(SWEEP_ACTOR, now, DEPENDENT_ERASURE_PASS_MAX)) ?? [];
        // K-69: each tenant whose door row the pass meets gets its alarm's `erasures` item, as for a subject
        // erasure below; each row is claimed before its door is asked, so the item and the pass ask it once.
        await armOwedErasuresMet(env, doors);
        const owed = await retryOwedDependentErasures({ admin: host.admin, actor: SWEEP_ACTOR, now, due: doors, erase: dependentEraseFor(env, host) });
        if (owed.erased + owed.outstanding > 0) console.log(JSON.stringify({ dependentErasures: owed }));
      } catch (err) {
        console.error('dependent erasures: retry failed', err);
      }
      // #37: the subject erasures the platform owes, tried again beside the dependents', with the same
      // ladder and batch. The due read is the sweep actor's, in the pass's one access row; only when
      // one is due is the API built, since the retry runs the erasure route's own body. A failure is
      // the next pass's, and is logged.
      try {
        const due = (await host.admin.dueOwedErasures?.(SWEEP_ACTOR, new Date().toISOString(), DEPENDENT_ERASURE_PASS_MAX)) ?? [];
        // K-69: each tenant whose due row the pass meets gets its alarm's `erasures` item, before the pass tries it,
        // so a row held before this version, or one whose arm was lost, is not left to the pass alone.
        await armOwedErasuresMet(env, due);
        if (due.length > 0) {
          const owed = await createControlPlaneApi(controlPlaneApiOptionsFor(env, host)).retryOwedErasures({ actor: SWEEP_ACTOR, due });
          console.log(JSON.stringify({ owedErasures: owed }));
        }
      } catch (err) {
        console.error('owed erasures: retry failed', err);
      }
      const crossVertical = crossVerticalFor(env, host);
      const orphanSweep = orphanAttachmentSweepFor(env, host.admin, resolveRef, _controller.scheduledTime);
      // K-69 (#3540): with ORPHAN_ATTACHMENT_OWNER, the window's visits are made on the tenants' alarms.
      const orphanAttachments = orphanSweep && tenantOwnsDueWork(env, 'orphans')
        ? { ...orphanSweep, owner: orphanAttachmentOwnerFor(env) }
        : orphanSweep;
      const requestRollup = requestRollupFor(env);
      // #3316: each scope's object id, through the script that holds its data, and the day's costs.
      const scopeObjects = scopeObjectsFor(resolveRef);
      // D-88 (#3186): each day the rollup records, the serving ceiling reads the teams with usage on it.
      const servingCeiling = servingCeilingOf(servingCeilingOptionsFor(env));
      const cloudflareCosts = ((costs) =>
        costs && servingCeiling
          ? { ...costs, onRecorded: (day: string) => servingCeiling.afterCostDay(host.admin, SWEEP_ACTOR, day) }
          : costs)(cloudflareCostsFor(env, { admin: host.admin, actor: SWEEP_ACTOR }));
      // #2501: the storage gauge's database and attachment reads go through one deployment per scope.
      const gaugeReaders = storageGaugeReadersFor(env, host.admin);
      // #1840: what the drain row is stamped with — the drain phase's end, or the pass start
      // when the phase reached no scope at all.
      const passStartedAt = new Date();
      // K-69, step 4: the phase the scopes' own wakes own (the intents, never the lake); the pass checks it.
      const wakePhases = scopeWakeAnswerFor(env);
      const holdFrom = new Date(passStartedAt.getTime() - SCOPE_WAKE_CHECK_GRACE_MS).toISOString();
      const intentCheck = wakePhases.platformRequests === 'scope' ? intentCheckTally() : null;
      // G (#3473): what the retired scopes' broker left behind, on every pass while the switch names anyone.
      const retiredCheck = drainRetiredConfigured(env.DELIVERY_DRAIN_RETIRED) ? drainRetiredTally() : null;
      // #4319: the scopes refused as unknown for their tenant, filed on staff's ledger, read ONCE for the
      // pass; each is asked in its own slot of the day, not on every pass. Nothing is written into one.
      // The slot is the one the cron was due in, not the time the preamble above ended.
      const unrecorded = await unrecordedPassOf({
        admin: host.admin,
        actor: SWEEP_ACTOR,
        now: Number.isFinite(_controller.scheduledTime) ? new Date(_controller.scheduledTime) : passStartedAt,
      });
      // K-69 (#3540), `INTENT_DRAIN_NET=compare`: the overdue rows of the tenant due index, read before the
      // walk and set beside what it finds afterwards. The walk itself is unchanged: who it drains does not
      // depend on the setting or on anything read here.
      const intentNet = intentDrainNetFor(env);
      const intentNetRead = intentNet.state === 'selected'
        ? await tenantDueIndexFor(env)!
          .overdueScopes({ now: passStartedAt.getTime(), overdueAfterMs: SCOPE_WAKE_CHECK_GRACE_MS })
          .catch((err: unknown) => {
            console.error('intent drain net: the index read failed; nothing is compared this pass', err);
            return null;
          })
        : null;
      const intentNetWalk = intentNetRead ? new Map<string, ScopeDueWalked>() : null;
      // K-69 (#3540), `INTENT_DRAIN_NET=on`: a scope of an app it names is asked for its intents only when the index
      // read above lists it as overdue past the grace. The rest are its own wake's, as they are under `compare` until
      // the hour; the walk does not read or call them for their intents. No read (an index that failed): every scope
      // is walked, as under `compare`.
      // A read that stopped at its cap does not list every overdue scope, so it leaves nothing either. Both are
      // said on every pass they happen, as an error: `on` that walks everything is `on` doing nothing.
      // The issuer is never left: the pending read is how it is told its delivery mode, and its mail reserve is
      // kicked from it (`issuerMailReserve`); it has no scope wake that would note its intents.
      const intentNetOn = intentNet.state === 'selected' && intentNet.mode === 'on';
      // A lost wake, for each app the setting selects, which the comparison does not show (`intent-net-unwoken.ts`).
      const unwokenByApp = intentCheck && intentNet.state === 'selected' ? intentNetUnwoken(intentNet.apps) : null;
      const unwokenPast = new Date(passStartedAt.getTime() - INTENT_NET_UNWOKEN_MS).toISOString();
      // A day whose calls are used, a day that cannot be counted, and an index a note was refused by walk every scope too
      // (`intent-net-day.ts`): asked after the read above, so a note refused since is seen.
      const intentNetDay = intentNet.state === 'selected'
        ? await beginIntentNetDay(tenantDueIndexFor(env)!, {
            at: passStartedAt.getTime(), on: intentNetOn, read: intentNetRead && { rows: intentNetRead.scopes.length, capped: intentNetRead.capped },
          })
        : undefined;
      const intentNetFellBack = intentNetDay?.fellBack;
      if (intentNetFellBack) {
        console.error(JSON.stringify({ substrat: 'intent-drain-net', mode: 'on', fellBack: intentNetFellBack, walked: 'every scope' }));
      }
      const intentNetDue = intentNetRead && !intentNetFellBack ? new Set(intentNetRead.scopes.map((r) => `${r.tenantId}/${r.scopeId}`)) : null;
      const leftToNet = intentNetDue && intentNetOn
        ? (scope: Scope) => {
            if (!intentDrainNetOn(intentNet, scope.vertical) || isIssuerMailBrokerApp(env, scope.vertical)) return false;
            if (!intentNetDue.has(`${scope.tenantId}/${scope.id}`)) return true;
            intentNetDay!.asked.add(scope.id);
            return false;
          }
        : undefined;
      const platformDrain = timedDrain(async (t: TenantId, s: ScopeId, o?: { skip?: readonly string[] }) => {
        // A5: a live tenant's intents younger than K-69's hour are its broker's; older ones are rescued here.
        // #3461: and holds only what the scope's own wake has asked about since it was requested.
        const check = intentCheck ? { holdFrom, scopeWokeAt: () => scopeWokeAtFor(env, t, s), ...(unwokenByApp ? { unwokenPast } : {}) } : {};
        // #4183: each scope a budget of the pass, so a lifted scope's backlog is spread over passes.
        // #4140: an expiring snapshot fork its deployment refuses is standing, not a failed drain.
        const r = await drainedOrNotHeld({
          tenantId: t,
          scopeId: s,
          record: () => host.admin.getScopeRecord(SWEEP_ACTOR, t, s),
          unrecorded,
          drain: () => drainOneScope(env, t, s, {
            ...o, ...check, brokerHoldMs: SCOPE_WAKE_CHECK_GRACE_MS, issuerMailReserve: true,
            deadline: Date.now() + PLATFORM_DRAIN_PASS_SCOPE_BUDGET_MS,
          }),
        });
        intentCheck?.add(r, s);
        if (unwokenByApp && r.vertical && intentDrainNetSelects(intentNet, r.vertical)) unwokenByApp.add(r.vertical, t, s, r);
        retiredCheck?.add(r);
        if (intentNetWalk && r.script !== undefined && intentDrainNetSelects(intentNet, r.vertical)) {
          const wake = walkedWakeOf(r);
          intentNetWalk.set(s, {
            tenantId: t, script: r.script, ...(r.oldestListedAt ? { oldestListedAt: r.oldestListedAt } : {}), due: scopeDueOf(r), ...(wake ? { wake } : {}),
          });
        }
        // The pass lists once, and an issuer hands over its waiting logouts a few at a time: after an app's
        // outage the rest would take a pass each few. The scope's object drains until none follow.
        if (r.logoutsFollow) await kickPlatformDrain(env, { tenantId: t, scopeId: s });
        return r;
      });
      // #1232: the durable sweep record. Not awaited where it is made — a recorder failure must
      // never sink the pass it is recording (the ops-failure recorder's shape) — but settled before
      // the pass returns (`writes`, the end of this handler), or the last ones are dropped.
      const writes = pendingWrites();
      const recordSweepRun = (e: SweepRunInput) => writes.track(host.admin.recordSweepRun(e).catch(() => undefined));
      // #2316: a failed connection sweep's own text, staff's row under the reference its sweep row
      // names; the digest lists it from the ledger. Not awaited, as the row above — but this
      // row is the text's only copy, so a write that fails leaves the reference in the tail. The
      // reference and the write's own error only: the text can carry a provider's answer.
      const recordFailure = (entry: Omit<OpsFailureInput, 'actor'>) =>
        writes.track(
          host.admin.recordOpsFailure({ actor: SWEEP_ACTOR, ...entry }).catch((err: unknown) =>
            console.error('sweep-failure record failed', { reference: entry.reference, error: err instanceof Error ? err.message : String(err) }),
          ),
        );
      // #3324: the connector sweep, run LAST in this pass (below), after every phase that keeps the
      // fleet moving. A connection's sweep downloads a third party's data through this isolate; when
      // one exhausted it, the reset took every phase after it, on every pass, for three days.
      const connectorOwner = connectorSweepOwnerFor(env);
      const connectorSweep = connectorSweepOptionsFor(env, host, writes, connectorOwner, 'pass');
      const lakeBacklog = eventDrainBacklogFor(env);
      const report = await runPlatformSweep(host, {
        actor: SWEEP_ACTOR,
        // #1343 phase 2: a dashboard scope's object lives in the dashboard's own namespace, which
        // no script this pass reaches serves. A backstop: the directory is to hold no such row.
        servedElsewhere: SWEPT_ELSEWHERE,
        fetch: globalFetch,
        sweepers: {},
        // #3324: run at the end of `scheduled`, by `runConnectorSweep`.
        sweepConnectors: false,
        recordSweepRun,
        recordFailure,
        drainRetries: false,
        deleteSnapshotFn: (tenantId, scopeId) =>
          reapExpiredSnapshot({ ...retainedReapDeps, issuerClient: resolveVerticalForScopeFor(env) }, tenantId, scopeId),
        // §4.4 storage reap — opt-in via SCOPE_RETENTION_DAYS. Same orchestrated shape as
        // the snapshot delete: wipe the scope's DO in the vertical deployment that holds it
        // (its storage is CP-less), then the in-process reapScope for the directory
        // transition + audit. Left unset ⇒ the kernel skips the phase, so a deployment that
        // has not chosen a retention window never auto-deletes an app's data.
        reapArchivedAfterDays: windowOf('SCOPE_RETENTION_DAYS', env.SCOPE_RETENTION_DAYS, scopeRetentionDays),
        reapScopeFn: (tenantId, scopeId) => reapRetainedScope(retainedReapDeps, tenantId, scopeId),
        // The tenant reap's per-scope reap: the same, holding the tenant to `deleting` (D-71).
        reapTenantScopeFn: (tenantId, scopeId) => reapRetainedScope(retainedReapDeps, tenantId, scopeId, { whileTenantDeleting: true }),
        // §4.8 tenant reap — opt-in via TENANT_RETENTION_DAYS. The kernel's default
        // `reapTenantFn` composes `reapTenantScopeFn` above (archive-if-needed → fence and wipe each
        // scope's DO in its vertical deployment → reapScope), then clears the directory via
        // reapTenant — so the orchestrated per-scope wipe applies here without a separate
        // override. Left unset ⇒ the kernel skips the phase.
        reapDeletingAfterDays: windowOf('TENANT_RETENTION_DAYS', env.TENANT_RETENTION_DAYS, parseRetentionDays),
        // #4379: the pass reaps a tenant itself only where no due-work object is bound; there, as for a
        // staff reap, the removal of its studio workspace is armed first, which refuses without one.
        ...(withTenantStudioEnd(env).tenantStudioEnd
          ? {
              reapTenantFn: async (t: TenantId) => {
                await withTenantStudioEnd(env).tenantStudioEnd!.arm(t);
                await reapTenantThroughScopes(host.admin, SWEEP_ACTOR, t, (tenant, scope) =>
                  reapRetainedScope(retainedReapDeps, tenant, scope, { whileTenantDeleting: true }));
              },
            }
          : {}),
        ...(tenantOwnsDueWork(env, 'snapshot') ? { ownedReaps: { ensure: (due) => checkTenantReapAlarms(env, due) } } : {}),
        // Platform-intent drain (platform-intents.md B2/C): for each active scope, pull its pending
        // intents from the vertical's /internal surface (its DO lives in the vertical's deployment),
        // execute each with platform authority, and settle back. The same `drainOneScope` the router
        // kick calls on demand — the sweep is the reliability backstop, the kick is the latency path.
        drainPlatformRequestsFn: platformDrain.drain,
        ...(leftToNet ? { platformRequestsLeftToNet: leftToNet } : {}),
        // K-69 (#3540): where `LAKE_PASS_NET=on` visits a scope in its own prune hour only, its canary is taken in that
        // hour too, so the canary's drain and the gauge's reading ride the lake's one wake of the day.
        ...(leftToNet
          ? {
              platformRequestsCanaryWhen: (scope: Scope) =>
                scope.vertical === null || !lakeBackstopSelects(env, scope.vertical)
                  ? ('any' as const)
                  : outboxPruneHour(scope.id) === passStartedAt.getUTCHours() ? ('window' as const) : false,
            }
          : {}),
        // #1524: the stored storage gauge. The kernel reads only scopes the drain above just
        // reached, so a reading lands on a DO that is already awake and never wakes an idle one.
        // K-69 (#3540): where the tenants' due-work objects can run it, it hands them to their tenant's alarm.
        storageGauge: {
          ...gaugeReaders,
          batch: STORAGE_GAUGE_BATCH,
          ...(tenantOwnsDueWork(env, 'gauge') ? { owner: storageGaugeOwnerFor(env) } : {}),
        },
        // #1172 — a push repairs its own installs. `onProvision` runs once per scope, at
        // install, so a scope serving code whose provision hook never ran against it is
        // missing whatever that hook mints, and nothing else would ever deliver it.
        reconcileScopeFn: (t, s, expected) => reconcileOneScope(env, t, s, expected),
        // #1653 — and since the phase follows the version a scope RUNS, a listed
        // vertical's promote puts every install of it behind at once. At most this many
        // per pass; the rest on the passes after.
        provisionReconcileBatch: parseReconcileBatch(env.PROVISION_RECONCILE_BATCH),
        // #3540 — one app left to its installs' own asks, when the setting names one.
        provisionReconcileWakeOnly: reconcileWakeOnlyOf(env.PROVISION_RECONCILE_WAKE_ONLY, reconcileOnWakeEnabled(env.PROVISION_RECONCILE_ON_WAKE)),
        // K-69: the installs the phase selects, made due on their tenants' alarms instead.
        ...(tenantOwnsDueWork(env, 'reconcile')
          ? { provisionReconcileOwner: { handOver: (installs) => handOverReconciles(env, installs) } }
          : {}),
        // K-24 §4.4 — ship the staff access log to Tier 2, then prune what was shipped.
        // Rides the DIRECTORY backup bucket rather than a binding of its own: this is the
        // platform's own record (no tenant owns it), the `access-log/` prefix cannot collide
        // with `directory/`, and a fourth bucket would be one more thing to provision for no
        // isolation gained. Absent binding ⇒ the kernel skips the phase and the log grows —
        // the same opt-in posture as the two retention windows above.
        ...(env.DIRECTORY_BACKUPS
          ? { accessLogSink: createR2AccessLogSink(env.DIRECTORY_BACKUPS) }
          : {}),
        // #1334 — the domain-event drain, bound in prod to the `SUBSTRAT_OUTBOX_STREAM`
        // pipeline that feeds the Iceberg lake. Pipelines rather than the NDJSON staging sink
        // beside it: §5.3's adapter table names "Pipelines → Iceberg/R2" as the Cloudflare
        // row for event transport, and the seam means the drain never learns which it got.
        // Unbound ⇒ skipped, so a self-host that ships nowhere stays a supported deployment.
        // Bound but unable to reach a vertical (no DISPATCH / PLATFORM_SECRET) ⇒ ALSO
        // skipped: the host's own scope namespace is the placeholder, and a drain over it
        // would read nothing and report a fleet with no events as drained.
        ...(env.SUBSTRAT_OUTBOX_STREAM && eventDrainDelegationFor(env)
          ? { eventSink: createPipelinesEventSink(env.SUBSTRAT_OUTBOX_STREAM, EVENT_ROW_SHAPE) }
          : {}),
        ...(env[PASS_SETTLED_MAIL] ? { storedMail: env[PASS_SETTLED_MAIL].mode } : {}),
        // A6 (#3472): a scope whose lake its broker owns is shipped by its drain object alone, so the
        // pass hands it there (the hold leaves young events to the broker) and ships nothing itself.
        ...(env.DELIVERY_BROKER_LAKE ? { eventDrainDelegate: (scope: Scope, at: { due: boolean }) => delegateLakeToDrainObject(env, scope, at) } : {}),
        // #4364: a scope with more than one batch waiting is finished by its drain object, not next pass.
        ...(lakeBacklog ? { eventDrainBacklog: lakeBacklog } : {}),
        // K-69: no `eventDrainCheck`. The lake is the pass's (`LAKE_DRAIN_OWNER`), so it ships every scope.
        // K-70: the directory's own logs and meters, shipped through its outbox. Bound ⇒ the phase
        // reconciles capture to DIRECTORY_LAKE_CAPTURE_DEFAULT (or the DIRECTORY_LAKE_CAPTURE override)
        // every pass, so a data set taken off the list loses its triggers, and drains what is queued.
        // Unbound ⇒ skipped.
        ...(env.DIRECTORY_LAKE_STREAM
          ? {
              directoryLake: {
                sink: createPipelinesDirectoryLakeSink(env.DIRECTORY_LAKE_STREAM),
                capture: directoryLakeCaptureOf(env),
                ...directoryLakePruneOf(env),
                archiveAdminLog: directoryLakeAdminArchiveOf(env),
                // K-70 (the owner, 2026-12-21): the admin log is pruned only row by row, each row's sealed
                // copy read back from the lake and opened first. Without the lake's query engine there is
                // no such read, so its prune refuses `not-verified`.
                ...(() => {
                  const lake = lakeQueryFor(env);
                  return lake ? { adminArchiveLake: adminArchiveLakeOf(host.admin, SWEEP_ACTOR, lake) } : {};
                })(),
              },
            }
          : {}),
        // #1705 PR 2: cross-vertical events, for every hosted edge. The phase narrows to the
        // scopes whose running version imports something before it calls any, so a fleet with no
        // importer costs the directory reads and nothing else. The router kick runs one
        // producer's edges sooner (`/internal/drain-scope`); this is the backstop.
        ...(crossVertical ? { crossVertical } : {}),
        // #2314: attachment bytes no row names, collected through the script that serves each scope.
        // Off unless ORPHAN_ATTACHMENT_SWEEP says otherwise, and a dry run before any delete.
        ...(orphanAttachments ? { orphanAttachments } : {}),
        // #2501: each closed day of the router's request datapoints, kept in the directory as
        // estimated counts before Analytics Engine ages them out. Off without the router's dataset.
        ...(requestRollup ? { requestRollup } : {}),
        // #3316: the directory learns each scope's Durable Object id, then each closed day of the
        // account's billed Cloudflare analytics is attributed through it. Costs are opt-in per env.
        ...(scopeObjects ? { scopeObjects } : {}),
        ...(cloudflareCosts ? { cloudflareCosts } : {}),
        // #2501: each UTC day's meters 1 and 2, one row per tenant, taken by the day's first pass and
        // kept for the billing horizon. A directory transaction, so nothing to configure.
        meterSnapshot: {},
        // #3313: once a UTC day, the scopes nothing will clean up (idle, orphaned, never-expiring,
        // stuck), listed for staff at GET /stale-scopes. A directory transaction; it moves no scope.
        staleScopes: {},
      });
      if (env[PASS_SETTLED_MAIL]) env[PASS_SETTLED_MAIL].failures = report.telemetry?.mailFailures;
      // #3540 (c): a scope whose lake step threw this pass took no hand-over, whatever stage it threw at: behind for the
      // day, so a later pass of its hour, or of any hour, calls it again rather than leaving it to a recorded hour. Only
      // one the pass may leave: any other is called every pass anyway, and would use up the set's fixed number.
      for (const e of report.errors) if (e.kind === 'event-drain' && env[PASS_LAKE_NET]?.marked.has(e.id)) env[PASS_LAKE_NET].behindAdd.add(e.id);
      // #3313: the day's stale-scopes report, one line on the pass that takes it (and on every pass of
      // a failing run), so the tail shows the fleet's counts without opening the console.
      const stale = staleScopesLogOf(report.staleScopes);
      if (stale) console.log('stale-scopes', stale);
      // K-69: what the check of each phase the scopes own found — on every such pass, zeros included.
      const wakeCheck = scopeWakeCheckLogOf(intentCheck);
      if (wakeCheck) console.log('scope-wake-check', wakeCheck);
      if (unwokenByApp) {
        console.log(JSON.stringify(unwokenByApp.line()));
        const evidence = unwokenByApp.evidence(passStartedAt.getTime());
        if (evidence) await recordTenantDueEvidence(tenantDueIndexFor(env)!, evidence);
      }
      // `on` whose daily canary could not be timed walked every scope: said as the other fallbacks are, on every such pass.
      if (report.platformRequestNetFellBack) {
        console.error(JSON.stringify({ substrat: 'intent-drain-net', mode: 'on', fellBack: report.platformRequestNetFellBack, walked: 'every scope' }));
      }
      await intentNetDay?.end(report.platformRequestNetCanary);
      if (intentNetRead && intentNetWalk && intentNetDay) {
        await compareIntentDrainNet(env, host.admin, intentNet, intentNetRead, intentNetWalk, passStartedAt.getTime() - SCOPE_WAKE_CHECK_GRACE_MS,
          intentNetDay.mayCorrect, report.platformRequestNetLeft,
          intentNetFellBack ?? report.platformRequestNetFellBack, report.platformRequestNetCanary,
          report.platformRequestNetCanaryUnreached, report.platformRequestNetCanaryWindowLeft)
          .catch((err: unknown) => console.error('intent drain net: the comparison failed', err));
        if (intentNetDay.claim !== undefined) {
          await renoteIntentNet(env, host.admin, intentNet, intentNetWalk, intentNetDay.claim, intentNetDay.mayCorrect)
            .catch((err: unknown) => console.error('intent drain net: the index is still incomplete; the next pass walks every scope', err));
        }
      } else if (intentNet.state === 'none') {
        await clearIntentDrainNetRows(env, passStartedAt.getTime())
          .catch((err: unknown) => console.error('intent drain net: clearing the rows of a setting now off failed', err));
      }
      if (retiredCheck) console.log('delivery-drain-retired', retiredCheck.log());
      // #1713 — the lifecycle heal: re-deliver to every hosted scope whose deployment did not
      // acknowledge the directory's lifecycle, and to every scope held now. Each failed delivery is
      // already an ops-failure row (so it reaches the digest below); the tail says a pass had any.
      // K-69 (#3540): where the tenants' due-work objects can deliver, a scope owed a retry, its first delivery after a
      // restore, or a hold its deployment acknowledged before the scope moved, is handed to its
      // tenant's alarm instead of delivered, and the tail says so too. A hold acknowledged where the
      // scope is still served is not delivered again.
      const lifecycle = await host.healLifecycles(SWEEP_ACTOR);
      if (lifecycle.failed > 0 || (lifecycle.handedOver ?? 0) > 0) console.log('lifecycle-heal', lifecycle);
      // Log whenever the pass DID something — reaps, errors, or any platform-intent
      // activity (drained/failed/still-pending). The last one matters most (#444): a
      // scope with intents stuck `pending` should leave a trace on every pass, so a
      // drain that silently never converges is visible in the tail instead of invisible.
      const pr = report.platformRequestTotals;
      // #1840: the same totals, kept.
      await recordPlatformRequestPass(host.admin, report, platformDrain.finishedAt(passStartedAt).toISOString(), unrecorded.summary());
      const al = report.accessLog;
      // #1172: a pass that re-provisioned anything says so, and so does one that tried and
      // failed — a scope that stays behind pass after pass is the shape of a repair that
      // never converges, and it should be visible in the tail rather than only in a report
      // nobody reads.
      const rc = report.provisionReconcile;
      // #1636: outbox rows the event drain stepped over because they would not decode. They
      // never reach the lake while they stay that way, so a pass that met any says so here —
      // they are not `errors` (nothing about the pass failed), and would otherwise be silent.
      const skipped = report.eventDrain?.skipped;
      // #2544: active scopes whose deployment does not hold them. Standing, so said here on every pass
      // while it lasts and filed as an ops-failure once, when it appears; never an `errors` entry.
      const notHeld = report.eventDrain?.notHeld;
      await fileNotHeld({ admin: host.admin, actor: SWEEP_ACTOR, recorded: eventDrainNotHeldRecorded, notHeld });
      // #4319: a scope refused as unknown for its tenant, filed once with one line; held back after.
      await unrecorded.file();
      const unrecordedSummary = unrecorded.summary();
      // #4140: the same for the intent drain's expiring forks, the standing scopes that are not the above.
      const intentsNotHeld = ((forks) => (forks?.length ? forks : undefined))(
        report.platformRequestNotHeld?.filter((n) => !unrecorded.standing(n.scopeId)),
      );
      await fileNotHeld({
        admin: host.admin,
        actor: SWEEP_ACTOR,
        recorded: platformRequestNotHeldRecorded,
        notHeld: intentsNotHeld?.map((s) => ({ ...s, expiringFork: true as const })),
        drain: {
          operation: 'sweep.platform-request',
          message: 'the deployment serving this snapshot fork refuses it as unknown for its tenant, so its platform requests cannot be read',
        },
      });
      // #4364: scopes with more events than a pass ships, and how far behind the worst is. Counts and a
      // time only: one scope was three days behind before anybody could see it here.
      const behind = report.eventDrain?.behindSince === undefined ? undefined : {
        full: report.eventDrain.incomplete,
        running: report.eventDrain.backlogRunning ?? 0,
        behindSince: report.eventDrain.behindSince,
      };
      // #1637: pending intents nothing can settle, and where — the sweep row counts them, this says
      // which scope's journal to open. Standing, like `skipped`, so said on every pass while it lasts.
      const unsettleable = report.platformRequestUnsettleable;
      // #1705: an edge that moved, paused or could not resolve. The counts only; each edge and
      // its reason is already a `vertical-events` sweep-run row.
      const cv = report.crossVertical;
      const cvActive = cv != null && (cv.delivered > 0 || cv.withheld > 0 || cv.paused > 0 || cv.unresolved > 0);
      // #2314: a pass that found, deleted or could not judge anything says so; each scope's finding is
      // also its admin-log row. A scope with no store is not on the list: a vertical that keeps no files
      // answers so on every visit, and one whose store binding is missing fails into `errors` instead.
      const oa = report.orphanAttachments;
      const orphansActive = oa != null && (oa.orphans > 0 || oa.deleted > 0 || oa.refused.count > 0 || oa.unsupported.count > 0);
      // #2501: days rolled up, a failing run (on every pass it lasts, between its hourly retries too,
      // though the digest mails it once) and days found saturated.
      const rollup = requestRollupLogOf(report.requestRollup);
      // #2501: the day's snapshot taken, or a failing run, on every pass it lasts.
      const snapshot = meterSnapshotLogOf(report.meterSnapshot);
      // #3316: object ids asked and recorded, and cost days read or failing.
      const costs = cloudflareCostsLogOf(report.scopeObjects, report.cloudflareCosts);
      // K-70: the directory outbox, when the pass changed or shipped anything, or a prune listed in
      // the switch did nothing for a standing reason (said on every pass while it lasts).
      const directoryLake = directoryLakeLogOf(report.directoryLake);
      if (
        report.snapshotsReaped > 0 ||
        report.archivedScopesReaped > 0 ||
        report.tenantsReaped > 0 ||
        report.errors.length > 0 ||
        pr.drained > 0 ||
        pr.failed > 0 ||
        pr.pending > 0 ||
        (rc !== null && rc.behind > 0) ||
        (al !== null && (al.shipped > 0 || al.pruned > 0)) ||
        skipped !== undefined ||
        notHeld !== undefined ||
        intentsNotHeld !== undefined ||
        unrecordedSummary !== null ||
        behind !== undefined ||
        unsettleable !== undefined ||
        cvActive ||
        orphansActive ||
        rollup !== null ||
        snapshot !== null ||
        costs !== null ||
        directoryLake !== null
      ) {
        console.log('platform-sweep', {
          snapshotsReaped: report.snapshotsReaped,
          archivedScopesReaped: report.archivedScopesReaped,
          tenantsReaped: report.tenantsReaped,
          platformRequests: pr,
          ...(rc && rc.behind > 0 ? { provisionReconcile: rc } : {}),
          // An egress leaves a trace in the tail as well as the admin log: `ref` is the
          // object the rows landed in, so a question about a pruned row has an address.
          ...(al ? { accessLog: al } : {}),
          ...(skipped ? { eventDrainSkipped: skipped } : {}),
          ...(behind ? { eventDrainBehind: behind } : {}),
          ...(notHeld ? { eventDrainNotHeld: { count: notHeld.length, scopeIds: notHeld.slice(0, 20).map((n) => n.scopeId) } } : {}),
          ...(intentsNotHeld
            ? { platformRequestNotHeld: { count: intentsNotHeld.length, scopeIds: intentsNotHeld.slice(0, 20).map((n) => n.scopeId) } }
            : {}),
          // #4319: counts only; each scope was named in its own line when it was filed.
          ...(unrecordedSummary ? { platformRequestUnrecorded: unrecordedSummary } : {}),
          ...(unsettleable ? { platformRequestUnsettleable: unsettleable } : {}),
          ...(cvActive
            ? {
                crossVertical: {
                  delivered: cv.delivered,
                  withheld: cv.withheld,
                  paused: cv.paused,
                  unresolved: cv.unresolved,
                  candidates: cv.candidates,
                  deferred: cv.deferred,
                },
              }
            : {}),
          ...(orphansActive ? { orphanAttachments: oa } : {}),
          ...(rollup ? { requestRollup: rollup } : {}),
          ...(snapshot ? { meterSnapshot: snapshot } : {}),
          ...(costs ? { cloudflareCosts: costs } : {}),
          ...(directoryLake ? { directoryLake } : {}),
          errors: report.errors,
        });
      }

      // #2309 — the store scripts' rebuild: after the key lists, the store entry or its verifier
      // changed (a deploy of this worker), every store script is rebuilt at the release it runs, a
      // bounded number per pass, resuming where the last pass stopped. Before the digest below, so a
      // script that could not be rebuilt is in this pass's digest. Contained: loud, never sunk.
      await rebuildStoreScripts(env, host.admin).catch((err: unknown) => {
        console.error('store-rebuild failed', err instanceof Error ? err.message : String(err));
      });

      // The archive-script retention: a few apps a pass, a bounded number of deletes, each past
      // `archiveScriptDeleteRefusal`. Off unless ARCHIVE_SCRIPT_RETENTION says `report` or `delete`.
      // Contained like the store rebuild above: loud, never sunk.
      await pruneArchiveScriptsPass(env, host.admin).catch((err: unknown) => {
        console.error('archive-script-retention failed', err instanceof Error ? err.message : String(err));
      });

      // D-70, option 1: the store-script retention, a few app store scripts a pass, each past
      // `storeScriptDeleteRefusal`. Off unless STORE_SCRIPT_RETENTION says `report` or `delete`.
      await pruneStoreScriptsPass(env, host.admin).catch((err: unknown) => {
        console.error('store-script-retention failed', err instanceof Error ? err.message : String(err));
      });

      // #2064 — an audited change (owner hand-over, member change) whose intent row has had no
      // outcome for an hour: its outcome write failed, or the request died between the two. The
      // pass writes an `unknown` outcome for each and an ops-failure row, BEFORE the digest below,
      // so the digest this pass sends names it. Once an hour: the look reads the log once for every action
      // it covers, and an intent is an hour old before it counts, so one is found within two hours; an hour whose
      // first pass does not run adds one. Contained like the phases below.
      if (firstPassOfHour(_controller.scheduledTime)) {
        try {
          const settled = await settleUnrecordedOutcomes({ admin: host.admin, actor: SWEEP_ACTOR });
          if (settled.settled.length || settled.errors.length) console.error('audit-outcome-settle', settled);
        } catch (err) {
          console.error('audit-outcome-settle failed', err instanceof Error ? err.message : String(err));
        }
      }

      // #1054 — the model usage ledger against what Cloudflare saw, one closed UTC day at a time.
      // Before the digest, so a day's gaps filed this pass are in the digest it sends. Production
      // only (MODEL_RECONCILIATION). Contained like the phases around it: loud, never sunk.
      const modelCosts = env.MODEL_RECONCILIATION === 'on' ? modelCostReaderFor(env) : undefined;
      if (modelCosts) {
        try {
          // #3322: with the backstop on, a gap is recorded from the gateway's count as well as filed.
          const ceiling = servingCeilingOf(servingCeilingOptionsFor(env));
          const backstop = modelUsageBackstopOn(env)
            ? { priceOf: backstopPriceOf, ...(ceiling ? { afterUsage: (t: TenantId) => ceiling.afterUsage(host.admin, SWEEP_ACTOR, t) } : {}) }
            : undefined;
          const recon = await runModelReconciliationPass({
            admin: host.admin,
            actor: SWEEP_ACTOR,
            reader: modelCosts,
            gatewayProviders: GATEWAY_PROVIDERS,
            ...(backstop ? { backstop } : {}),
          });
          if (recon.reconciled.length || recon.failed.length) console.log('model-reconcile', recon);
        } catch (err) {
          console.error('model-reconcile failed', err instanceof Error ? err.message : String(err));
        }
      }

      // #4374, step D — the platform's mail against its daily quota, on every pass while a quota is set,
      // and once a day at 80% an ops-failure row, so the digest below says it before apps start waiting
      // rather than after a mail was given up on. Counts only. Contained: loud, never sunk.
      try {
        const mailQuota = await readMailQuota(env, true);
        if (mailQuota) {
          const { alert, ...counts } = mailQuota;
          console.log('mail-quota', counts);
          if (alert) {
            await host.admin
              .recordOpsFailure({ actor: SWEEP_ACTOR, operation: 'mail.quota', code: null, message: mailQuotaAlertOf(counts) })
              .catch((err: unknown) => console.error('mail-quota: recording the alert failed', err instanceof Error ? err.message : String(err)));
          }
        }
      } catch (err) {
        console.error('mail-quota: not read', err instanceof Error ? err.message : String(err));
      }

      // #3316 — the daily cost-jump alert. A pass that read a closed day into the cost rollup judges
      // yesterday against the day before it and against the ceilings in USD (`COST_ANOMALY_THRESHOLDS`),
      // and files one `cost.jump` row for a jump, which the digest below mails to STAFF_ALERT_EMAIL.
      // Unset STAFF_ALERT_EMAIL => the row is the only record. Contained: loud, never sunk.
      if ((report.cloudflareCosts?.read ?? 0) > 0) {
        try {
          const now = Date.now();
          const day = new Date(now - 86_400_000).toISOString().slice(0, 10);
          const since = new Date(now - 2 * 86_400_000).toISOString().slice(0, 10);
          const outcome = await fileCostJumpAlert({
            admin: host.admin,
            actor: SWEEP_ACTOR,
            day,
            read: () => costAnomaliesOf({}, host.admin, SWEEP_ACTOR, { since, until: day }),
          });
          if (outcome.status === 'filed') console.log('cost-jump', outcome.message);
        } catch (err) {
          console.error('cost-jump: not judged', err instanceof Error ? err.message : String(err));
        }
        // The same once-a-day moment reconciles the dispatch namespace's scripts, which the
        // script fee is priced on, against the catalog. Needs a token and a namespace; without them it asks nothing
        // and says so here. Contained: loud, never sunk.
        try {
          const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
          const namespace = env.DISPATCH_NAMESPACE;
          const listed = env.CF_API_TOKEN && env.CF_ACCOUNT_ID && namespace
            ? () => listDispatchScripts({ accountId: env.CF_ACCOUNT_ID!, apiToken: env.CF_API_TOKEN!, namespace, fetch: globalFetch })
            : null;
          const outcome = await fileScriptDriftAlert({
            admin: host.admin,
            actor: SWEEP_ACTOR,
            day,
            namespaceScripts: listed,
            catalogScripts: async () => catalogScriptsOnDay(await readCatalogScripts(host.admin, SWEEP_ACTOR), new Date().toISOString().slice(0, 10), Date.now()),
          });
          if (outcome.status === 'filed') console.log('script-drift', outcome.message);
          else if (outcome.reason === 'not-configured') console.log('script-drift: not reconciled (no Cloudflare token or dispatch namespace)');
        } catch (err) {
          console.error('script-drift: not reconciled', err instanceof Error ? err.message : String(err));
        }

        // And the builder's own Durable Objects: yesterday's invocations by how they ended, one read, filed
        // when any was stopped for memory (#2931). Needs a token, an account and BUILDER_SCRIPT. Contained: loud, never sunk.
        try {
          const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
          const script = env.BUILDER_SCRIPT;
          const outcome = await fileBuilderMemoryAlert({
            admin: host.admin,
            actor: SWEEP_ACTOR,
            day,
            read: env.CF_API_TOKEN && env.CF_ACCOUNT_ID && script
              ? () => readBuilderStatuses({ accountId: env.CF_ACCOUNT_ID!, apiToken: env.CF_API_TOKEN!, script, day, fetch: globalFetch })
              : null,
          });
          if (outcome.status === 'filed') console.log('builder-memory', outcome.message);
          else if (outcome.status === 'unread') console.error('builder-memory: not read', outcome.message);
          else if (outcome.reason === 'no-invocations') console.error(`builder-memory: Cloudflare counted no invocation of ${script} on ${day}; BUILDER_SCRIPT may name no script`);
        } catch (err) {
          console.error('builder-memory: not read', err instanceof Error ? err.message : String(err));
        }
      }

      // #3464 (K-74) — a lake stream with no key to seal under ships nothing with personal data. Before the
      // digest, which mails the day's one row. With a key held this asks nothing.
      await reportLakeWithoutKey(env, { admin: host.admin, actor: SWEEP_ACTOR });

      // #1416 — the one push in the observability stack. Everything above records; this
      // reads what was recorded since the previous pass (the ops-failure ledger plus the
      // pass's own errors) and mails ONE digest to the opted-in staff address. Unset
      // STAFF_ALERT_EMAIL ⇒ nothing sent — the same opt-in posture as every phase below.
      // A send failure is its own ledger row and never sinks the pass (`sendFailureDigest`
      // does not throw); it is logged here so the tail shows a digest that did not go.
      if (digestSince !== undefined) {
        const digest = await sendFailureDigest({
          admin: host.admin,
          actor: SWEEP_ACTOR,
          transport: countedTransport(env, transportFor(env), async () => 'kept'),
          from: senderFor(env, 'Substrat alerts'),
          recipients: env.STAFF_ALERT_EMAIL,
          since: digestSince,
          marks: digestMarksFor(env),
          reportErrors: report.errors,
          consoleUrl: env.PLATFORM_CP_URL,
        });
        if (digest.status !== 'skipped') console.log('failure-digest', digest);
      }

      // #305 §4.7 — the custom-hostname reconcile pass: unbind rows whose scope is
      // archived/reaped (a deleted app's hostnames must not linger), poll every `verifying`
      // domain (→ active/failed) and retry any `pending` custom bind whose create never landed.
      // This is what makes issuance self-heal without a human flipping status by hand. It
      // needs a CF-for-SaaS zone; without one (dev/self-host) the provisioner is undefined
      // and the pass is skipped. Contained per-row, so a bad domain never sinks the sweep, and
      // contained as a step like the backup and the prune below: a read that throws for the whole
      // step is logged, and the steps after it still run.
      const provisioner = provisionHostnameFor(env);
      if (provisioner) {
        try {
          const bases = platformBaseDomains(env);
          const hostnameReport = await reconcilePendingHostnames({
            admin: host.admin,
            actor: SWEEP_ACTOR,
            provisioner,
            isCustom: (h) => isCustomHostname(h, bases),
            onActivated: relayOnActivatedFor(env),
            // K-69 (#3540): with the tenants' alarms owning issuance, this pass only checks the handoff.
            ...(tenantOwnsDueWork(env, 'hostname')
              ? { handOver: (rows: HostnameBinding[]) => handOverHostnames(env, rows, Date.now() + HOSTNAME_ISSUANCE_POLL_MS) }
              : {}),
            // K-69 (#3540): with the tenants' alarms owning the platform-mint heal, this pass only
            // checks that handoff too, due at the quarter hour the pass would next have healed it.
            ...(tenantOwnsDueWork(env, 'hostname-heal')
              ? { handOverHeals: (rows: HostnameBinding[]) => handOverHostnames(env, rows, Date.now() + HOSTNAME_ISSUANCE_POLL_MS, 'hostname-heal') }
              : {}),
          });
          if (
            hostnameReport.activated ||
            hostnameReport.failed ||
            hostnameReport.created ||
            hostnameReport.handedOver ||
            hostnameReport.healed ||
            hostnameReport.healsHandedOver ||
            hostnameReport.orphaned ||
            hostnameReport.errors.length ||
            hostnameReport.unreadableScopes.length
          ) {
            console.log('hostname-reconcile', hostnameReport);
          }
        } catch (err) {
          console.error('hostname-reconcile failed', err instanceof Error ? err.message : String(err));
        }
      }

      // #40 — the platform's own disaster recovery. After every phase that changes the directory
      // (only the connector sweep follows it, #3324), deliberately: the phases above mutate the directory (reaps, hostname transitions, intent settling),
      // so a copy taken after them is a copy of a settled directory rather than of one
      // mid-sweep. The cadence guard lives in `backupDirectoryIfDue` and reads the newest
      // stored copy, so a quarter-hourly cron takes one a day and a missed tick means the
      // next pass takes it late instead of never.
      //
      // A failure here is logged, not thrown: it must not sink the sweep (the drain and
      // reap phases above are what keep the fleet moving), but it must be LOUD, because a
      // backup that has been quietly failing is worse than no backup — it is a false
      // belief. `GET /api/directory/backups` is where that belief gets checked.
      if (env.DIRECTORY_BACKUPS) {
        // An ops-failure row, so the digest mails it and the console lists it. Never thrown: a
        // recorder that fails must not sink the pass, so it is said where the copy's failure is.
        const recordDirectoryCopyFailure = (message: string, code: ErrorCode | null): Promise<void> =>
          host.admin
            .recordOpsFailure({ actor: SWEEP_ACTOR, operation: 'directory.backup', code, message })
            .catch((err: unknown) =>
              console.error('directory-backup: recording the failure failed', err instanceof Error ? err.message : String(err)),
            );
        const byReference = parseDirectoryCopyByReference(env.DIRECTORY_BACKUP_BY_REFERENCE);
        const copyDay = new Date().toISOString().slice(0, 10);
        try {
          if (byReference.invalid) console.error('directory-backup:', byReference.invalid, '- taking the copy as off');
          const backup = await backupDirectoryIfDue({
            admin: host.admin,
            store: createR2DirectoryBackupStore(env.DIRECTORY_BACKUPS),
            actor: SWEEP_ACTOR,
            byReference: byReference.mode,
            // #3422: a copy longer than this pauses and the next pass resumes it, so a growing
            // directory never runs the pass into its wall limit and leaves no copy.
            budgetMs: DIRECTORY_COPY_PASS_BUDGET_MS,
          });
          if (backup.taken || backup.pruned || backup.paused) console.log('directory-backup', backup);
          // #3422: a copy cut off by its invocation's limits says nothing where it stops. The copy
          // started after it is what finds it, and staff hear of it through the ledger.
          if (backup.unfinishedAttempt) {
            const message = `the directory copy started at ${backup.unfinishedAttempt} never finished; its pass was cut off`;
            console.error('directory-backup:', message);
            await recordDirectoryCopyFailure(message, null);
          }
          // #3325: a `verify` copy found an append-only table changing under a copy. The switch must
          // not be turned on until that is explained, so it is said where a failing backup is said.
          const faults = referenceFaults(backup.referenceCheck);
          if (faults.length) {
            console.error('directory-backup: a by-reference copy would have differed in append-only tables', faults);
            await fileDirectoryCopyFault({
              admin: host.admin, actor: SWEEP_ACTOR, mode: byReference.mode, day: copyDay, cause: 'differs', detail: differingTablesOf(faults),
            });
          }
          // #2868: a copy that started and never finished is waited out, not retried; every pass
          // that waits says so, so a backup failing that way is as loud as one that throws.
          if (backup.waitingOutAttempt) {
            console.error('directory-backup: waiting out a copy started at', backup.waitingOutAttempt, 'that has not finished');
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error('directory-backup failed', message);
          // #3422: two days of failed copies went unseen because this line was all there was.
          // A copy asked to read by reference files its own row, once per copy and cause; the generic row
          // would be one per try.
          if (byReference.mode === 'off') await recordDirectoryCopyFailure(`the directory copy failed: ${message}`, errorCodeOf(err) ?? null);
          else {
            await fileDirectoryCopyFault({
              admin: host.admin, actor: SWEEP_ACTOR, mode: byReference.mode, day: copyDay, cause: directoryCopyFaultCauseOf(err), detail: message,
            });
          }
        }
      }

      // #557 — the stored-copy lifecycle rule, the retention leg #36 left unmade. Both
      // windows are opt-in (unset ⇒ every copy kept forever), the same posture as the two
      // reap windows: the platform never deletes evidence on a schedule a human did not
      // choose. `directory/` copies are not here — their 30-copy window has lived in
      // `backupDirectoryIfDue` since #40. Contained like the backup above: a failed prune
      // must not sink the sweep, but it must be loud, because a lifecycle rule that has
      // been quietly failing is a cost leak wearing a policy's name.
      try {
        const scopeBackupDays = windowOf('SCOPE_BACKUP_RETENTION_DAYS', env.SCOPE_BACKUP_RETENTION_DAYS, parseRetentionDays);
        const accessLogDays = windowOf('ACCESS_LOG_RETENTION_DAYS', env.ACCESS_LOG_RETENTION_DAYS, parseRetentionDays);
        const scopeCopies =
          scopeBackupDays !== undefined && env.SCOPE_BACKUPS
            ? await pruneScopeBackups(env.SCOPE_BACKUPS, { olderThanDays: scopeBackupDays })
            : 0;
        const accessLogBatches =
          accessLogDays !== undefined && env.DIRECTORY_BACKUPS
            ? await pruneAccessLogBatches(env.DIRECTORY_BACKUPS, { olderThanDays: accessLogDays })
            : 0;
        if (scopeCopies || accessLogBatches) {
          console.log('stored-copy-retention', { scopeCopies, accessLogBatches });
        }
      } catch (err) {
        console.error(
          'stored-copy-retention failed',
          err instanceof Error ? err.message : String(err),
        );
      }
      // The copies that carry an end: a promote's safety copies (K-79) and the copies of a deleted scope
      // (K-84). Not a window an operator chooses, and a backup a person took of an app that lives has no
      // end, so it is never this pass's to delete.
      if (env.SCOPE_BACKUPS) {
        try {
          const removed = await pruneEndedScopeBackups(env.SCOPE_BACKUPS);
          if (removed) console.log('safety-copy-retention', { removed });
        } catch (err) {
          console.error('safety-copy-retention failed', err instanceof Error ? err.message : String(err));
        }
      }
      if (env.REVIEW_SOURCES) {
        try {
          const removed = await pruneReviews(env.REVIEW_SOURCES);
          if (removed) console.log('review-retention', { removed });
        } catch (err) {
          console.error('review-retention failed', err instanceof Error ? err.message : String(err));
        }
      }

      // #3324 — the connector sweep, LAST. Everything above has run by now, so a sweep that exhausts
      // this isolate costs the connections still in flight and nothing else. Its failures are ledger
      // rows (`recordFailure`), so the next pass's digest carries them. Contained like the steps
      // above: loud, never sunk.
      try {
        // K-69, step 4.2: check the selected connections' alarms. The pass still sweeps all the
        // others, and falls back for a selected connection whose object it could not reach.
        let only: Connection[] | undefined;
        if (connectorOwner !== 'pass' && env.CONNECTION_SWEEP) {
          const index = tenantDueIndexFor(env);
          // #3376: the index's overdue connections first, then the walk: on every pass under `compare`,
          // once an hour under `index` (the fallback). Without an index, the walk is the only check.
          const checkMode = connectorSweepCheckOf(env.CONNECTOR_SWEEP_CHECK);
          let found: ConnectorIndexCheck | undefined;
          if (index && checkMode !== 'walk') {
            found = await checkOverdueConnectionSweeps(index, env.CONNECTION_SWEEP, Date.now());
            console.log('connector-index-check', found);
            await recordTenantDueEvidence(index, connectorIndexEvidenceOf(found, Date.now()));
          }
          // A read of the index that failed leaves the walk as this pass's only check, whatever the hour.
          if (!index || walksConnectionsThisPass(checkMode, _controller.scheduledTime, found)) {
            const all = await host.admin.listConnections(SWEEP_ACTOR, {});
            const swept = all.filter((c) => c.revokedAt === null && ownsConnectionSweep(connectorOwner, c.id));
            await noticeConnectionSweepCount(host, SWEEP_ACTOR, swept.length, Date.now());
            const { check, sweepInPass } = await checkConnectionSweeps(env.CONNECTION_SWEEP, all, connectorOwner,
              (c) => connectionSweepLimited(host, c, Date.now()));
            console.log('connector-wake-check', check);
            if (index) await recordTenantDueEvidence(index, connectorWakeEvidenceOf(check, Date.now()));
            only = sweepInPass;
          } else {
            // The selection's connections are their objects'; with one pilot, every other one is still the pass's.
            only = connectorOwner === 'connection'
              ? []
              : (await host.admin.listConnections(SWEEP_ACTOR, {})).filter((c) => c.revokedAt === null && !ownsConnectionSweep(connectorOwner, c.id));
          }
        }
        if (only === undefined || only.length > 0) {
          const connectors = await runConnectorSweep(host, only ? { ...connectorSweep, connections: only } : connectorSweep);
          if (connectors.errors.length > 0 || connectors.connectionsPaused > 0 || connectors.connectionsBackingOff > 0) {
            console.log('connector-sweep', connectors);
          }
        }
      } catch (err) {
        console.error('connector-sweep failed', err instanceof Error ? err.message : String(err));
      }
      // Every ledger write this pass made, the connector outcomes just above included, lands before
      // the handler returns. A connector outcome dropped here reads to the next pass as a crash.
      await writes.settle();
    } finally {
      try {
        const summary = await host.admin.flushAccessSummary?.(SWEEP_ACTOR);
        if (summary) console.log('access-summary', summary);
      } catch (err) {
        console.error('access-summary failed', err instanceof Error ? err.message : String(err));
      }
      const mailLine = env[PASS_SETTLED_MAIL]?.line();
      if (mailLine) console.log(JSON.stringify(mailLine));
      const lakeNet = env[PASS_LAKE_NET];
      if (lakeNet) console.log(JSON.stringify({ ...lakeNet.tally.line(), ...(await finishLakeBehind(env, lakeNet)) }));
      await pass.release();
    }
  },

  fetch(request: Request, env: Env, ctx?: ExecutionContext): Response | Promise<Response> {
    const app = new Hono<{ Bindings: Env }>();

    // #113: a throw no route caught is a problem document, not Hono's text 500. A typed
    // `SubstratError` keeps its code, status and sentence (so a typed 409 or 503 is answered as
    // one, where Hono answered 500); anything else is `internal` with no detail, and the throw
    // itself goes to the log only. The API router mounted under `/api` answers its own throws
    // with its own handler; the routes this worker mounts itself, `/api/*` ones included, land here.
    app.onError((err) => {
      console.error('control-plane: unhandled throw', err);
      return problemForThrow(err);
    });

    // #113: a request id on every /api answer and in its problem body. First, so it stamps the
    // answer every middleware below settled on. Not /internal or /hooks: no person reads those.
    app.use('/api/*', controlPlaneRequestId());

    // A 401 to someone who presented a valid session says why (#1359). The staff readers
    // refuse an address the issuer did not verify — and every session minted before the
    // claim was carried reads that way for up to seven days — so a bare `unauthenticated`
    // would leave a signed-in person, in the console or the CLI, with no idea that signing
    // in again is the whole fix. Registered ahead of every route, behind only the request id, so
    // it sees every /api answer, including the API router's own middleware.
    app.use('/api/*', async (c, next) => {
      await next();
      if (c.res.status !== 401) return;
      const why = await staffRefusalOf(c.env, c.req.raw.headers);
      if (!why) return;
      // The answer's headers stay; the body and media type become the problem document's.
      const refusal = refuse('unauthenticated', why);
      const headers = new Headers(c.res.headers);
      headers.set('content-type', refusal.headers.get('content-type')!);
      c.res = new Response(refusal.body, { status: refusal.status, headers });
    });

    // Staff sign-in: OIDC relying party — /api/auth/login → /callback →
    // /logout. Same-origin with the console, so the session cookie just carries.
    // Registered before the /api router so these paths win over it.
    mountOidcRoutes(app);

    // The CLI login broker (`substrat login`): /api/auth/cli + /api/auth/cli/token.
    // A loopback OAuth flow that reuses the OIDC round-trip above and hands the CLI
    // the same signed session as a bearer. Also before the /api router.
    mountCliAuthRoutes(app);

    // #3420: Workers AI for `substrat dev`. A signed-in person gets a short-lived token for one
    // workspace they belong to, and the local app's calls run over this plane's gateway keys,
    // each one a line on that workspace's model usage ledger. Before the /api router too.
    mountModelAccessRoutes(app, {
      member: async (e, request) => await oidcBuilderReader(hostFor(e), e)(request),
      gateway: (e) =>
        e.DEV_MODEL_ACCESS === 'on' && e.CLOUDFLARE_AI_BASE_URL && e.CLOUDFLARE_AI_API_TOKEN
          ? {
              CLOUDFLARE_AI_BASE_URL: e.CLOUDFLARE_AI_BASE_URL,
              CLOUDFLARE_AI_API_TOKEN: e.CLOUDFLARE_AI_API_TOKEN,
              ...(e.CLOUDFLARE_AI_GATEWAY_ID ? { CLOUDFLARE_AI_GATEWAY_ID: e.CLOUDFLARE_AI_GATEWAY_ID } : {}),
            }
          : null,
      record: async (e, input) => {
        const admin = hostFor(e).admin;
        const recorded = await admin.recordModelUsage(input);
        // D-88 (#3186): the call's team, against the serving ceiling. Off unless switched on.
        if (recorded.recorded) await servingCeilingOf(servingCeilingOptionsFor(e))?.afterUsage(admin, SWEEP_ACTOR, input.line.attribution.tenant);
        return recorded;
      },
    });

    // #3108: the persona issuer a seeded preview signs in through, at /persona/<preview scope>.
    // Outside /api: a preview's deployment discovers and exchanges here, and a person picks here
    // once signed in to Substrat, so each route decides whom it answers itself.
    if (env.PERSONA_ISSUER) {
      mountPersonaIssuer(app, {
        stub: personaIssuerOf,
        origin: (e) => e.PLATFORM_CP_URL,
        oidc: (e) => e,
        session: (e, headers) => sessionFromHeaders(e, headers),
        isMember: async (e, user, tenantId) => (await builderTenantsFor(hostFor(e), user)).some((t) => t.id === tenantId),
        active: async (e, tenantId, scopeId) => (await seededPreview(e, tenantId, scopeId)) !== null,
        // #3145: the studio vouches for its signed-in person over the same credential its
        // membership read uses (/internal/builder/identity-tenants). Unset refuses, never bypasses.
        service: async (e, request) => !!e.SERVICE_TOKEN && (await serviceTokenAuth(e.SERVICE_TOKEN, SERVICE_ACTOR)(request)) !== null,
        personas: async (e, tenantId, scopeId) => {
          const preview = await seededPreview(e, tenantId, scopeId);
          if (!preview?.vertical || !preview.verticalVersionId) return null;
          const client = await resolveVerticalVersionFor(e)?.(preview.vertical, preview.verticalVersionId, PERSONA_ISSUER_ACTOR, { tenantId, id: scopeId });
          return client ? await client.personas({ tenantId, scopeId }) : null;
        },
      });
    }

    // Who is signed in — the console SPA polls this (null when there is no session).
    // Authentication only, so deliberately NOT the staff reader: an address the issuer did
    // not verify is still signed in, and the console hands a null straight back to the
    // IdP — whose SSO session returns the same unverified address, forever. It lands
    // signed in with nothing it may act on instead, and the API's 401 says why (#1359).
    app.get('/api/auth/session', async (c) => {
      const user = await sessionFromHeaders(c.env, c.req.raw.headers);
      return c.json({ user: user?.email ? { email: user.email } : null });
    });

    // The support desk's identity claim for the signed-in staff member — what the
    // console's `<SupportWidget/>` hands the desk so a question arrives attached to a
    // person rather than to an anonymous browser. The signature is minted HERE, from a
    // secret that never reaches the page (`signVisitorIdentity`), which is the only
    // reason the claim means anything.
    //
    // Deliberately NOT roster-gated. The roster decides who may ACT on the control
    // plane, and someone the issuer authenticated who is not on it sees an empty console
    // and has the best reason of anyone to ask a question. What is gated is the
    // identity: this signs the session's own email and no other.
    app.get('/api/support/identity', async (c) => {
      const desk = c.env.SUPPORT_DESK_ORIGIN;
      const secret = c.env.SUPPORT_WIDGET_SECRET;
      // No desk configured is not an error — it is a deployment without one.
      if (!desk || !secret) return c.json({ desk: null });
      const staff = await oidcStaffSessionReader(c.env)(c.req.raw.headers);
      if (!staff) return refuse('unauthenticated', 'unauthenticated');
      c.header('cache-control', 'no-store');
      return c.json({
        desk,
        user: staff.email,
        signature: await signVisitorIdentity(secret, staff.email),
      });
    });

    // The BUILDER's identity + the tenants they can build for (builder-plane.md §5). The
    // CLI calls this on `login` to store a default tenant, and to prompt when a user
    // belongs to several. Reads the same session (bearer or cookie) as the API.
    app.get('/api/auth/whoami', async (c) => c.json(await resolveWhoami(hostFor(c.env), c.env, c.req.raw)));

    // The API's general staff auth also accepts a service actor; review intake
    // requires a signed-in person: one from the roster, or a builder signed in for a
    // tenant, who may review only a vertical that tenant owns (no push token: a person).
    app.route('/api', createReviewApi({
      bucket: () => env.REVIEW_SOURCES,
      authenticate: humanStaffActorFor(env) ?? (async () => null),
      authenticateBuilder: async (request) => await oidcBuilderReader(hostFor(env), env)(request),
      ownerOf: async (actor, slug) => (await hostFor(env).admin.listVerticals(actor)).find((v) => v.slug === slug)?.ownerTenant,
      entitled: async (tenantId) => {
        const now = new Date().toISOString();
        return (await hostFor(env).admin.listEntitlements(REVIEW_ENTITLEMENT_READER, tenantId)).some(
          (g) => g.entitlementKey === REVIEW_ENTITLEMENT && (g.expiresAt === null || g.expiresAt > now),
        );
      },
      ...(env.REVIEW_JOBS ? { startReview: (id: string) => env.REVIEW_JOBS!.get(env.REVIEW_JOBS!.idFromName(id)).start(id) } : {}),
      spend: (tenantId, at) => reviewSpend(spendDeps(spendReadsFor(env), reviewConfig(env)), tenantId, at),
    }));

    app.route('/api/regions', fleetRegionRoutes({
      bindings: env,
      db: env.AUTH_DB,
      staff: humanStaffActorFor(env),
      scope: (actor, tenant, id) => hostFor(env).admin.getScopeRecord(actor, tenant, id),
      releaseOf: async (actor, tenant, id) => {
        const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as DurableObjectStub<ControlPlaneDO>;
        for (const { hostname } of await hostFor(env).admin.listHostnames(actor, { tenantId: tenant, scopeId: id, status: 'active' })) {
          const route = await directory.readRegionRoute(hostname, tenant);
          if (route) return route.release;
        }
        return undefined;
      },
      manifestOf: regionManifestOf(env),
      activeScopes: (actor, tenantId, vertical) => hostFor(env).admin.listScopes(actor, { tenantId, vertical, status: ['active'] }),
      recordPause: (actor, entry) => hostFor(env).admin.recordRegionPause(actor, entry),
    }));

    // The members surface (console → Members): the staff roster (staff_actor) —
    // listed, granted, revoked. Lives here rather than in `control-plane-api`
    // because the store is THIS deployment's D1, not the directory: the published
    // API has no roster vocabulary. Staff-gated (membersAuthFor); every mutation
    // records the acting staff member in `added_by`. Registered before the /api
    // router. (Builder-studio access is NOT an email list here — it is the
    // `builder` entitlement on the tenant, granted like any SKU; builder-auth.ts.)
    const membersAuth = membersAuthFor(env);
    const membersGate = async (
      request: Request,
    ): Promise<{ db: D1Database; actor: PlatformActorId } | Response> => {
      if (!env.AUTH_DB) return refuseStatus(501, 'no roster store bound');
      const actor = await membersAuth(request);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      return { db: env.AUTH_DB, actor };
    };
    const members = async (db: D1Database) => ({ staff: await listStaff(db) });

    app.get('/api/members', async (c) => {
      const gate = await membersGate(c.req.raw);
      if (gate instanceof Response) return gate;
      return c.json(await members(gate.db));
    });

    app.post('/api/members/staff', async (c) => {
      const gate = await membersGate(c.req.raw);
      if (gate instanceof Response) return gate;
      const body = (await c.req.json().catch(() => ({}))) as { email?: unknown; name?: unknown };
      const email = memberEmail(body.email);
      if (!email) return refuse('validation_failed', 'a valid email is required');
      const name = typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : undefined;
      await grantStaff(gate.db, { email, ...(name ? { name } : {}), grantedBy: gate.actor });
      return c.json(await members(gate.db));
    });

    app.post('/api/members/staff/revoke', async (c) => {
      const gate = await membersGate(c.req.raw);
      if (gate instanceof Response) return gate;
      const body = (await c.req.json().catch(() => ({}))) as { email?: unknown };
      const email = memberEmail(body.email);
      if (!email) return refuse('validation_failed', 'a valid email is required');
      const outcome = await revokeStaff(gate.db, email);
      if (outcome === 'not-found') return refuse('not_found', `${email} is not an active staff member`);
      if (outcome === 'last-member') {
        // An empty roster means NOBODY can act — including on this surface — and
        // recovery is a raw wrangler statement under pressure. Refuse instead.
        return refuse('conflict', 'cannot revoke the last active staff member');
      }
      return c.json(await members(gate.db));
    });

    app.post('/internal/project-clone', (c) =>
      projectClone(c.req.raw, SERVICE_ACTOR, hostFor(c.env).admin, c.env.SERVICE_TOKEN, c.env.SOURCE_BUILDER));

    // The builder studio's membership lookup (builder-plane.md §4). The studio worker
    // verifies its OWN OIDC session (its session secret is not this worker's, so it
    // cannot ride `/api/auth/whoami`), then asks this directory which tenants that
    // login builds for — the same directory walk whoami does session-side, each
    // tenant flagged with whether it holds the `builder` entitlement (the studio's
    // gate; expiry applied at read). Service-token gated, the dashboard's credential
    // class: an unset token refuses, never bypasses, and the response is directory
    // facts only (id, slug, name, entitled).
    app.post('/internal/builder/identity-tenants', async (c) => {
      const gate = c.env.SERVICE_TOKEN
        ? await serviceTokenAuth(c.env.SERVICE_TOKEN, SERVICE_ACTOR)(c.req.raw)
        : null;
      if (!gate) return refuse('forbidden', 'service token required');
      const body = (await c.req.json().catch(() => ({}))) as { externalId?: unknown };
      if (typeof body.externalId !== 'string' || body.externalId === '') {
        return refuse('validation_failed', 'externalId (the OIDC subject) is required');
      }
      return c.json({ tenants: await studioTenantsFor(hostFor(c.env), { id: body.externalId }) });
    });

    // D-94: the studio's sign-in for one scope at the issuer it signs in at, so a person with only a
    // sign-in at an app can build with it. The same credential as the membership read above. The
    // issuer is only one the platform recorded delivering to the scope or its nearest ancestor, at an
    // auth-server of the tenant or its manager (`studioSignInFor`); each answer
    // carries a new secret, so the studio asks only when it holds none or the issuer refused it.
    app.post('/internal/builder/studio-sign-in', async (c) => {
      const gate = c.env.SERVICE_TOKEN
        ? await serviceTokenAuth(c.env.SERVICE_TOKEN, SERVICE_ACTOR)(c.req.raw)
        : null;
      if (!gate) return refuse('forbidden', 'service token required');
      const studioHostname = c.env.STUDIO_TENANT_SIGN_IN;
      if (!studioHostname) return refuseStatus(501, 'STUDIO_TENANT_SIGN_IN is not set: the studio signs in no tenant at its own issuer');
      const body = (await c.req.json().catch(() => ({}))) as { tenantId?: unknown; scopeId?: unknown };
      const id = tenantId.safeParse(body.tenantId);
      const scope = scopeId.safeParse(body.scopeId);
      if (!id.success || !scope.success) return refuse('validation_failed', 'tenantId and scopeId (ULIDs) are required');
      try {
        return c.json(await studioSignInFor(
          { admin: hostFor(c.env).admin, actor: SERVICE_ACTOR, resolveVerticalForScope: resolveVerticalForScopeFor(c.env), studioHostname },
          id.data,
          scope.data,
        ));
      } catch (e) {
        if (e instanceof ControlPlaneError) return refuseStatus(e.status === 0 ? 502 : e.status, e.message);
        throw e;
      }
    });

    // #4379: a tenant's scopes with a studio admission on record, for the studio's purge, which asks
    // each one's workspace before it deletes a removed project's record. The same credential as the
    // routes around it; no setting, since the purge runs wherever the studio does.
    app.post('/internal/builder/studio-admitted-scopes', async (c) => {
      const gate = c.env.SERVICE_TOKEN
        ? await serviceTokenAuth(c.env.SERVICE_TOKEN, SERVICE_ACTOR)(c.req.raw)
        : null;
      if (!gate) return refuse('forbidden', 'service token required');
      const body = (await c.req.json().catch(() => ({}))) as { tenantId?: unknown };
      const id = tenantId.safeParse(body.tenantId);
      if (!id.success) return refuse('validation_failed', 'tenantId (a ULID) is required');
      try {
        return c.json(await studioAdmittedScopesFor({ admin: hostFor(c.env).admin, actor: SERVICE_ACTOR }, id.data));
      } catch (e) {
        if (e instanceof ControlPlaneError) return refuseStatus(e.status === 0 ? 502 : e.status, e.message);
        throw e;
      }
    });

    // #4379: a tenant's status, which the studio reads itself before it removes the tenant's own
    // workspace, and does only for a `reaped` one. The same credential as the routes around it. An
    // unknown tenant is `null` with a 200, so a 404 only ever means a plane without this door.
    app.post('/internal/builder/tenant-status', async (c) => {
      const gate = c.env.SERVICE_TOKEN
        ? await serviceTokenAuth(c.env.SERVICE_TOKEN, SERVICE_ACTOR)(c.req.raw)
        : null;
      if (!gate) return refuse('forbidden', 'service token required');
      const body = (await c.req.json().catch(() => ({}))) as { tenantId?: unknown };
      const id = tenantId.safeParse(body.tenantId);
      if (!id.success) return refuse('validation_failed', 'tenantId (a ULID) is required');
      const record = await hostFor(c.env).admin.getTenant(SERVICE_ACTOR, id.data);
      return c.json({ status: record?.status ?? null });
    });

    // D-94: whether a login may build in the studio for one scope, the answer of the app holding the
    // scope to `@substrat/studio.builder@1` (`studioBuilderAnswerFor`). The same credential and setting
    // as the sign-in above. The login's issuer must be the one the platform recorded for the scope, and
    // the app is asked through the operation its running version offers, as its own system principal.
    app.post('/internal/builder/studio-builder', async (c) => {
      const gate = c.env.SERVICE_TOKEN
        ? await serviceTokenAuth(c.env.SERVICE_TOKEN, SERVICE_ACTOR)(c.req.raw)
        : null;
      if (!gate) return refuse('forbidden', 'service token required');
      if (!c.env.STUDIO_TENANT_SIGN_IN) return refuseStatus(501, 'STUDIO_TENANT_SIGN_IN is not set: the studio lets no tenant\u2019s people build');
      const body = (await c.req.json().catch(() => ({}))) as { tenantId?: unknown };
      const id = tenantId.safeParse(body.tenantId);
      const login = studioBuilderInput.safeParse(body);
      if (!id.success || !login.success) return refuse('validation_failed', 'tenantId, scopeId, issuer, sub and verifiedEmail are required');
      try {
        return c.json(await studioBuilderAnswerFor(
          {
            admin: hostFor(c.env).admin,
            actor: SERVICE_ACTOR,
            ...(c.env.TENANT_TOKEN_SECRET
              ? {
                  mintPushToken: (grant: ScopeBuilderGrant) =>
                    mintScopeBuilderToken(c.env.TENANT_TOKEN_SECRET!, grant, Date.now(), STUDIO_BUILDER_ANSWER_TTL_MS),
                }
              : {}),
            ask: askStudioBuilder(c.env),
          },
          id.data,
          login.data,
        ));
      } catch (e) {
        if (e instanceof ControlPlaneError) return refuseStatus(e.status === 0 ? 502 : e.status, e.message);
        throw e;
      }
    });

    // D-94: a login the app lets build for a scope installs a plugin built for it (`studioInstallFor`).
    // The same credential and setting as the two above; the app is asked again on every call. Each
    // step is a request to this worker's own `/api` with a credential of the tenant holding the scope,
    // the one its dashboard installs with, so every refusal a tenant meets there holds here.
    app.post('/internal/builder/studio-install', async (c) => {
      const gate = c.env.SERVICE_TOKEN
        ? await serviceTokenAuth(c.env.SERVICE_TOKEN, SERVICE_ACTOR)(c.req.raw)
        : null;
      if (!gate) return refuse('forbidden', 'service token required');
      const secret = c.env.TENANT_TOKEN_SECRET;
      if (!c.env.STUDIO_TENANT_SIGN_IN || !secret) return refuseStatus(501, 'STUDIO_TENANT_SIGN_IN is not set: the studio installs nothing for a tenant\u2019s people');
      const body = (await c.req.json().catch(() => ({}))) as { tenantId?: unknown };
      const id = tenantId.safeParse(body.tenantId);
      const request = studioInstallRequest.safeParse(body);
      if (!id.success || !request.success) {
        // outward-words-allow: the message names the request's own field
        return refuse('validation_failed', 'tenantId, scopeId, issuer, sub, verifiedEmail, vertical and versionId are required, and review only as { digest, promote }');
      }
      let ctx: typeof c.executionCtx | undefined;
      try {
        ctx = c.executionCtx;
      } catch {
        // Outside a Worker there is none, and nothing to hand on.
      }
      try {
        return c.json(await studioInstallFor(
          {
            admin: hostFor(c.env).admin,
            actor: SERVICE_ACTOR,
            ask: askStudioBuilder(c.env),
            resolveVerticalForScope: resolveVerticalForScopeFor(c.env),
            hostnameDomain: platformHostnameDomain(c.env),
            asTenant: async (tenant, path, init) =>
              app.fetch(
                new Request(new URL(`/api${path}`, c.req.url), {
                  ...init,
                  headers: { 'content-type': 'application/json', [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: tenant }) },
                }),
                c.env,
                ctx,
              ),
          },
          id.data,
          request.data,
        ));
      } catch (e) {
        if (e instanceof ControlPlaneError) return refuseStatus(e.status === 0 ? 502 : e.status, e.message);
        throw e;
      }
    });

    // A relay route, registered under its own name, which the handler passes on to the caller check
    // and the up-call and relay-refused lines: the setting is judged on the matched route.
    const relayRoute = <R extends RelayRoute>(route: R, handler: (c: Context<{ Bindings: Env }>, route: R) => Response | Promise<Response>) =>
      app.post(route, (c) => handler(c, route));

    // The router kick (platform-intents.md §"router kick"). When a vertical's response
    // carried `x-substrat-platform-request`, the router — the one hop that already knows the
    // resolved (tenant, scope) — calls this to drain that scope's intents NOW, turning the
    // 15-minute cron sweep latency into seconds. Platform-secret gated (an unset secret refuses, never
    // bypasses). The body only NAMES which scope to drain: the tenant/vertical are re-derived
    // from this directory's own record and the intents run are the scope's own, so a caller with
    // the global secret can at most accelerate a scope's own pending work — never act across it.
    //
    // The caller check runs here only when `RELAY_REQUIRE_CALLER` names this route: its usual callers
    // (a script's Durable Objects, the router's kick) can carry no proven caller, so `'true'` leaves it
    // out, and an unnamed route behaves as it always did.
    relayRoute(RELAY_DRAIN_ROUTE, async (c, route) => {
      const raw: unknown = await c.req.json().catch(() => ({}));
      // The up-call line and the drain read the routed scope's record once between them.
      const routed = routedScopeReadOf(c.env, scopeNamedBy(raw));
      const unauthorized = await upCallRefusal(c, { proofSuffices: false }, scopeNamedBy(raw), route, routed);
      if (unauthorized) return unauthorized;
      if (relayCallerRequirementOf(c.env.RELAY_REQUIRE_CALLER).routes.has(RELAY_DRAIN_ROUTE)) {
        const caller = await relayCallerFor(c, scopeNamedBy(raw), route);
        if (!caller.ok) return refuse('forbidden', caller.error);
      }
      return drainScopeAnswer(c.env, raw, undefined, routed);
    });

    // The social relay's self-heal (#1544): an Auth Server install asks for ITS OWN client at
    // the platform's social relay to be reconciled, when its Connections page finds none held
    // or a provider missing, or its operator presses "Set up". Gated by the caller
    // (`checkRelayCaller`), which a proven call must be for its own scope, and refused for any
    // scope that is not an Auth Server install. The same reconcile the hostname trigger runs,
    // except that it never rotates the secret of an install that says it holds a client
    // (`selfReconcileSocialRelay`). Answers the outcome; a relay or delivery failure is a 502
    // naming the half that failed.
    //
    // #3374 (d)(2): a call the egress worker proved needs no credential — the proof is the
    // dispatch, which the deployment does not hold — and an install built since sends none. A
    // call with no proven caller still needs the shared credential, which an install built before
    // presents; that half goes with step 7 of K-58's rollout.
    //
    // K-58 step 7: an install built since says it is made on the proof alone
    // (`SOCIAL_RELAY_SELF_PROVEN_HEADER`). Such a call is refused unless the gateway proved it, whatever
    // credential is beside it, which is what lets the upload count it as no credential up-call. Counted as
    // the caller check's own refusal (`unproven`), naming the script that serves the named scope.
    relayRoute(SOCIAL_RELAY_SELF_PATH, async (c, route) => {
      const body: unknown = await c.req.json().catch(() => ({}));
      if (c.req.raw.headers.has(SOCIAL_RELAY_SELF_PROVEN_HEADER) && !relayCallerOf(c.req.raw)) {
        const line = writeRelayRefusedLine(c.req.raw, route, scopeNamedBy(body), deploymentValuesFor(c.env));
        try {
          c.executionCtx.waitUntil(line);
        } catch {
          // Served with no execution context (a test calling the handler directly): the line settles alone.
        }
        return refuse('forbidden', 'this call is made only on the proven caller the platform\'s egress attaches, and none was proved');
      }
      const unauthorized = await upCallRefusal(c, { proofSuffices: true }, scopeNamedBy(body), route);
      if (unauthorized) return unauthorized;
      const caller = await relayCallerFor(c, scopeNamedBy(body), route);
      if (!caller.ok) return refuse('forbidden', caller.error);
      const parsed = socialRelaySelfRequest.safeParse(body);
      if (!parsed.success) return refuse('validation_failed', 'tenantId, scopeId (ULIDs) and hasClient are required');
      const relay = socialRelayFor(c.env);
      if (!relay) return refuseStatus(501, 'no social relay is configured on this control plane');
      try {
        const answer = await selfReconcileSocialRelay(socialRelayDepsFor(c.env, relay), parsed.data);
        if (!answer.ok) return refuse(answer.code, answer.detail);
        console.log('social-relay.reconciled', { scopeId: parsed.data.scopeId, trigger: 'install', proven: caller.proven, ...answer.outcome });
        return c.json(answer.outcome);
      } catch (e) {
        const detail = e instanceof Error ? e.message : String(e);
        console.error('social-relay.reconcile.failed', { scopeId: parsed.data.scopeId, trigger: 'install', detail });
        return refuseStatus(502, detail);
      }
    });

    // The email relay (#303). A hosted vertical that holds the `emailSender` grant cannot send
    // mail itself — a WfP dispatch script has no `send_email` binding and the §4 sandbox refuses
    // one — so it POSTs the message here and the control plane, the one worker holding an outbound
    // credential, sends it. Platform-secret gated: the vertical presents its injected
    // PLATFORM_SECRET. That secret is shared across every dispatch script, so it only proves "a
    // platform script is calling" — WHICH vertical is re-derived from THIS directory's record for
    // the named scope, and the `emailSender` grant is checked against that vertical. So a script
    // that holds the secret but lacks the grant is still refused. When the call came through the
    // egress worker's `RelayGateway`, the caller is PROVEN as well, and a body naming any scope
    // but the caller's own, or a sibling its own install serves (#2803), is refused
    // (`checkRelayCaller`) — the same check every relay below runs.
    //
    // Who sends it (#2098): with no `from`, the platform's onboarded sender, never an address the
    // caller picked. With a `from`, the tenant's own mail connection that covers that address
    // (`sendAsTenant`) — only for a proven caller, and never the platform's sender as a fallback.
    relayRoute('/internal/email/send', async (c, route) => {
      const body: unknown = await c.req.json().catch(() => ({}));
      const unauthorized = await upCallRefusal(c, { proofSuffices: false }, scopeNamedBy(body), route);
      if (unauthorized) return unauthorized;
      const caller = await relayCallerFor(c, scopeNamedBy(body), route);
      if (!caller.ok) return refuse('forbidden', caller.error);
      const parsed = emailRelayRequest.safeParse(body);
      if (!parsed.success) {
        return refuse('validation_failed', 'tenantId, scopeId (ULIDs) and {to, subject, html, text} are required');
      }
      const { tenantId: t, scopeId: s, to, subject, html, text, fromName, from, attachments } = parsed.data;
      // #2098: the platform's own sender carries no files — attachments are read as the tenant
      // connection that sends, and the platform's sender is not one.
      if (attachments?.length && !from) {
        return refuse('validation_failed', "attachments ride only with `from` — the platform's own sender carries none");
      }
      const host = hostFor(c.env);
      const rec = await host.admin.getScopeRecord(SWEEP_ACTOR, t, s);
      if (!rec?.vertical) return refuse('not_found', 'scope has no app bound');
      // #2005: a preview or a fork causes no outbound effects, and mail is one. Nothing is sent. The one
      // exception (#3530 step 6): a named environment given connections of its own sends, on a call
      // proven to come from its own scope, through a mail connection it owns.
      let ownerScopeId: ScopeId | undefined;
      if (!isPrimaryScope(rec)) {
        const own = await environmentRelayMail({
          tenantId: t,
          scopeId: s,
          from,
          caller: relayCallerOf(c.req.raw),
          reach: () => host.admin.connectionReach(SWEEP_ACTOR, t, s),
        });
        if (!own.ok) return refuse('forbidden', own.error);
        ownerScopeId = own.ownerScopeId;
      }
      const registered = (await host.admin.listVerticals(SWEEP_ACTOR)).find((v) => v.slug === rec.vertical);
      if (!registered?.emailSender) {
        return refuse(
          'forbidden',
          `app '${rec.vertical}' does not hold the email-sender capability — enable it in the owning team’s dashboard under Settings → Permissions`,
        );
      }
      if (!from) {
        try {
          const result = await countedTransport(c.env, transportFor(c.env), async () => mailClassOf(registered), { tenantId: t, app: rec.vertical }).send({
            to,
            from: senderFor(c.env, fromName),
            subject,
            html,
            text,
          });
          return c.json({ sent: true, ...result });
        } catch (e) {
          if (e instanceof MailQuotaHeld) return refuse('rate_limited', `not sent: ${e.message}`);
          throw e;
        }
      }
      // #2098: sending as a tenant's own address. Never on the platform credential alone — the
      // body's scope is the caller's claim until the platform has proven who is calling (#2103),
      // and here that claim would decide whose mailbox the message leaves from.
      if (!caller.proven) {
        return refuse(
          'forbidden',
          'sending as a tenant address needs a proven caller — call the relay from the app\'s worker, not from inside a Durable Object',
        );
      }
      try {
        const result = await sendAsTenant(
          {
            host,
            actor: SWEEP_ACTOR,
            senders: mailSendersFor(c.env),
            openAttachment: async (connectionId, attachmentId) =>
              (await host.getConnectorAttachments(connectionId, s, undefined, { tenantId: t })).open(attachmentId),
          },
          {
            tenantId: t,
            vertical: rec.vertical,
            // An environment's own connections alone, never the tenant's (above).
            ...(ownerScopeId !== undefined ? { ownerScopeId } : {}),
            from,
            ...(fromName ? { fromName } : {}),
            to,
            subject,
            html,
            text,
            attachmentIds: (attachments ?? []).map((a) => a.attachmentId),
          },
        );
        return c.json({ sent: true, ...result });
      } catch (e) {
        if (e instanceof TenantMailRefusal) return refuseRelayed(e);
        throw e;
      }
    });

    // The connection relay (connections.md §3.5.2) — a tenant admin connects a provider
    // from the vertical's OWN admin screen: the vertical permission-checks the act
    // (`ctx.check`), returns the pasted credential as a harness-side effect, and the
    // harness POSTs it here for the platform to seal into the connection store — create,
    // or rotate in place when the connection is already live. Same trust posture as the
    // email relay above: the shared PLATFORM_SECRET only proves "a platform script is
    // calling"; WHICH vertical is re-derived from this directory's scope record, so a
    // caller can never plant a credential on a foreign vertical, and the store's own
    // guards pin every grant inside the connection's (tenant, vertical). The credential
    // is plaintext for the length of this call and never rests anywhere unsealed — the
    // reason this is a relay and not a platform-request intent (an intent payload lives
    // in the scope's spine, and with it in every export, backup, and PITR window).
    relayRoute('/internal/connections/upsert', async (c, route) => {
      const body: unknown = await c.req.json().catch(() => ({}));
      const unauthorized = await upCallRefusal(c, { proofSuffices: false }, scopeNamedBy(body), route);
      if (unauthorized) return unauthorized;
      const caller = await relayCallerFor(c, scopeNamedBy(body), route);
      if (!caller.ok) return refuse('forbidden', caller.error);
      try {
        const result = await relayConnectionUpsert(
          hostFor(c.env),
          CONNECTION_RELAY_ACTOR,
          body,
          connectionUpsertOptionsFor(c.env, (p) => c.executionCtx.waitUntil(p), caller.proven),
        );
        return c.json(result);
      } catch (e) {
        if (e instanceof ConnectionRelayError) {
          return refuseRelayed(e, e.probe ? { probe: e.probe } : undefined);
        }
        throw e;
      }
    });

    // The binding relays (#2732): a scope binds its own connection to itself with its own options,
    // through the on-request landing its running version declares, unbinds it, and reads those
    // bindings back with their sweep status. Same gate as the upsert; the caller must also be
    // established as the scope it names, and each change is judged by the connector pass's own
    // reader and binders.
    //
    // #3374 (d)(2): `read` marks a synchronous read made on the worker's own request path (the
    // bindings, a poll now, a checkout page). A caller the egress proved makes it with no credential;
    // every one of these relays already refuses a caller it did not prove. Bind and unbind are
    // writes, and keep the credential.
    const bindingRelay =
      (run: (env: Env, host: CloudflareScopeHost, body: unknown, proven: boolean) => Promise<unknown>, { read }: { read: boolean }) =>
      async (c: Context<{ Bindings: Env }>, route: RelayRoute) => {
        const body: unknown = await c.req.json().catch(() => ({}));
        const unauthorized = await upCallRefusal(c, { proofSuffices: read }, scopeNamedBy(body), route);
        if (unauthorized) return unauthorized;
        const caller = await relayCallerFor(c, scopeNamedBy(body), route);
        if (!caller.ok) return refuse('forbidden', caller.error);
        try {
          return c.json(await run(c.env, hostFor(c.env), body, caller.proven));
        } catch (e) {
          if (e instanceof ConnectionRelayError) return refuseRelayed(e);
          throw e;
        }
      };
    const bindingChange =
      (run: typeof relayConnectionBind | typeof relayConnectionEntityBind | typeof relayConnectionUnbind) => (env: Env, host: CloudflareScopeHost, body: unknown, proven: boolean) =>
        run(host, CONNECTION_RELAY_ACTOR, body, {
          proven,
          landings: {
            read: (slug, versionId) => host.versionConnectionLandings(slug, versionId),
            binders: connectionBindersFor(env),
            binderFor: connectionBinderFor(env, host, CONNECTION_RELAY_ACTOR),
          },
        });
    // #2672: poll the scope's bindings of one provider now, through the provider's own scope poll.
    relayRoute(
      '/internal/connections/sync',
      bindingRelay((env, host, body, proven) =>
        relayConnectionSync(host, CONNECTION_RELAY_ACTOR, body, {
          proven,
          landings: {
            read: (slug, versionId) => host.versionConnectionLandings(slug, versionId),
            binders: connectionBindersFor(env),
            // A vertical-defined provider's bindings are its own (vertical-connectors.md §6.1), as
            // the bind and unbind routes above read them: without this its connection is never
            // found bound, and the poll below would answer that nothing is.
            binderFor: connectionBinderFor(env, host, CONNECTION_RELAY_ACTOR),
          },
          // A first-party connector's own scope poll, or a vertical-defined provider's: the call its
          // pass makes for the one binding. Only a provider that is neither answers 501.
          syncScope: (provider) =>
            CONNECTORS.find((c) => c.provider === provider)?.syncScope?.(env) ??
            (isVerticalConnectorProvider(provider)
              ? verticalConnectorScopeSync(verticalConnectorDepsFor(env, host, CONNECTION_RELAY_ACTOR))
              : undefined),
        }),
        { read: true },
      ),
    );
    // #3189: open a hosted checkout through the payment connection bound to the scope, inside the
    // vertical's request: the buyer is sent to the provider's page, and the outcome lands later
    // through the binding. The binding relays' gate (proven caller, primary scope), so a preview
    // or a fork never charges anyone.
    relayRoute(
      '/internal/connections/checkout',
      bindingRelay((env, host, body, proven) =>
        relayConnectionCheckout(host, CONNECTION_RELAY_ACTOR, body, {
          proven,
          landings: {
            read: (slug, versionId) => host.versionConnectionLandings(slug, versionId),
            binders: connectionBindersFor(env),
            binderFor: connectionBinderFor(env, host, CONNECTION_RELAY_ACTOR),
          },
          checkout: (provider) => paymentCheckoutsFor(env)[provider],
        }),
        { read: true },
      ),
    );
    // #4315: a read link for one item at the customer's own storage, for the person whose operation
    // minted the proof (docs/rfc/source-item-presign.md). The binding relays' gate (a proven caller, a
    // primary scope); the proof is redeemed in the scope's own deployment, which checks the minter's key
    // again, and the link is judged before it is answered. Off unless SOURCE_ITEM_PRESIGN=on.
    // §4.11: the same gate and redemption carry a `process` call, a task the connector runs on one item
    // for the app's own rows; what it answers lands as the connection once the item is judged inside
    // the binding's folder. Both paths count against the install's hourly cap (§4.14).
    const sourceRead = (relay: (c: Context<{ Bindings: Env }>, host: CloudflareScopeHost, body: unknown, read: SourceReadRelayOptions) => Promise<unknown>, path: 'link' | 'process') =>
      async (c: Context<{ Bindings: Env }>, route: RelayRoute) => {
        if (c.env.SOURCE_ITEM_PRESIGN !== 'on') return refuse('not_found', 'no such route');
        const body: unknown = await c.req.json().catch(() => ({}));
        const unauthorized = await upCallRefusal(c, { proofSuffices: true }, scopeNamedBy(body), route);
        if (unauthorized) return unauthorized;
        const caller = await relayCallerFor(c, scopeNamedBy(body), route);
        if (!caller.ok) return refuse('forbidden', caller.error);
        const host = hostFor(c.env);
        const deployment = async (at: { tenantId: TenantId; scopeId: ScopeId }) => {
          const rec = await host.admin.getScopeRecord(CONNECTION_RELAY_ACTOR, at.tenantId, at.scopeId);
          const client = rec?.vertical ? await resolveVerticalForScopeFor(c.env)(rec) : undefined;
          if (!client) throw new Error(`no deployment serves scope ${at.scopeId}`);
          return client;
        };
        try {
          return c.json(
            await relay(c, host, body, {
              proven: caller.proven,
              redeem: async (at, redeem) => (await deployment(at)).sourceReadRedeem(redeem),
              settle: async (at, settle) => (await deployment(at)).sourceReadSettle(settle),
              installCap: sourceReadInstallCap(c.env, path),
              withinPersonCap: sourceReadPersonCap(c.env, path),
            }),
          );
        } catch (e) {
          if (e instanceof ConnectionRelayError) return refuseRelayed(e);
          // A read refusal is answered with its code and reason; it names no item, path or link.
          if (e instanceof SourceReadError) return problemForThrow(e);
          throw e;
        }
      };
    relayRoute(
      SOURCE_ITEM_PRESIGN_PATH,
      sourceRead(
        (c, host, body, read) =>
          relaySourceItemPresign(host, CONNECTION_RELAY_ACTOR, body, {
            ...read,
            presigner: verticalConnectorPresigner(verticalConnectorDepsFor(c.env, host, CONNECTION_RELAY_ACTOR)),
            // §4.9: a browser link only for a connection whose server passed the header check on its
            // current address, within seven days; a check that is due runs here, held to D-98.
            headersVerified: (connection, prepared) => sourceReadHeadersAdmit({ ...sourceHeaderCheckFor(c.env), host }, connection, prepared),
            isActive: isActiveContentType,
            now: () => Date.now(),
            // The connector-fault counter (§4.6): the connection and why, never the link.
            linkRefused: (connection, why) => console.warn(JSON.stringify({ event: 'source-link-refused', connectionId: connection.id, provider: connection.provider, why })),
          }),
        'link',
      ),
    );
    relayRoute(
      SOURCE_ITEM_PROCESS_PATH,
      sourceRead(
        (c, host, body, read) =>
          relaySourceItemProcess(host, CONNECTION_RELAY_ACTOR, body, {
            ...read,
            processor: verticalConnectorProcessor(verticalConnectorDepsFor(c.env, host, CONNECTION_RELAY_ACTOR)),
          }),
        'process',
      ),
    );
    // #4315: one step of an upload straight to the customer's own storage (source-item-presign.md §5),
    // for the person whose operation minted the step's proof. The same gate as a read; every link is
    // judged and the key built here. Off unless SOURCE_ITEM_UPLOAD=on.
    app.post(`${SOURCE_UPLOAD_RELAY_PREFIX}:step`, async (c) => {
      if (c.env.SOURCE_ITEM_UPLOAD !== 'on') return refuse('not_found', 'no such route');
      const step = sourceUploadStep.safeParse(c.req.param('step'));
      if (!step.success) return refuse('not_found', 'no such route');
      // The step's own route, from the parsed step, never the request's text.
      const route = `${SOURCE_UPLOAD_RELAY_PREFIX}${step.data}` as const;
      const body: unknown = await c.req.json().catch(() => ({}));
      const unauthorized = await upCallRefusal(c, { proofSuffices: true }, scopeNamedBy(body), route);
      if (unauthorized) return unauthorized;
      const caller = await relayCallerFor(c, scopeNamedBy(body), route);
      if (!caller.ok) return refuse('forbidden', caller.error);
      const host = hostFor(c.env);
      const deployment = sourceDeploymentFor(c.env, host);
      try {
        return c.json(
          await relaySourceUpload(host, CONNECTION_RELAY_ACTOR, step.data, body, {
            proven: caller.proven,
            redeem: async (at, redeem) => (await deployment(at)).sourceUploadRedeem(redeem),
            settle: async (at, settle) => (await deployment(at)).sourceUploadSettle(settle),
            uploader: verticalConnectorUploader(verticalConnectorDepsFor(c.env, host, CONNECTION_RELAY_ACTOR)),
            installCap: sourceReadInstallCap(c.env, 'upload'),
            withinPersonCap: sourceReadPersonCap(c.env, 'upload'),
            now: () => Date.now(),
            linkRefused: (connection, why) => console.warn(JSON.stringify({ event: 'source-link-refused', connectionId: connection.id, provider: connection.provider, why })),
          }),
        );
      } catch (e) {
        if (e instanceof ConnectionRelayError) return refuseRelayed(e);
        // An upload refusal is answered with its code and reason; it names no key, name or link.
        if (e instanceof SourceReadError) return problemForThrow(e);
        throw e;
      }
    });
    relayRoute('/internal/connections/bind', bindingRelay(bindingChange(relayConnectionBind), { read: false }));
    // #4857: a bind on one entity of the scope, apart, so a control plane from before it answers 404.
    relayRoute('/internal/connections/bind-entity', bindingRelay(bindingChange(relayConnectionEntityBind), { read: false }));
    relayRoute('/internal/connections/unbind', bindingRelay(bindingChange(relayConnectionUnbind), { read: false }));
    relayRoute(
      '/internal/connections/bindings',
      bindingRelay((env, host, body, proven) =>
        relayConnectionBindings(host, CONNECTION_RELAY_ACTOR, body, {
          proven,
          // The inspection route's read, so a binding's options are the ones its bind answered.
          bindings: (h, conn) =>
            (connectionInspectorsFor(env)[conn.provider] ??
              (isVerticalConnectorProvider(conn.provider)
                ? verticalConnectorInspector(verticalConnectorDepsFor(env, host, CONNECTION_RELAY_ACTOR), conn.provider, {
                    tenantId: conn.tenantId,
                    vertical: conn.vertical,
                    scopeId: null,
                  })
                : undefined)
            )?.bindings?.(h, conn) ??
            // #2614: an outside connection's, on the condition its bind and unbind doors use, so a
            // binding the vertical made through them reads back.
            (outsideRunDepsFor(env, host, CONNECTION_RELAY_ACTOR, conn) ? outsideConnectorBindings(h, conn) : undefined),
        }),
        { read: true },
      ),
    );

    // The connect-url relay (connections.md §3.5.3) — the OAuth half of the relay above.
    // The paste door assumes the tenant admin HOLDS a credential; a provider that mints one
    // only at the end of a browser consent round has none to paste, and the client
    // credentials plus the single registered `redirect_uri` for that round are the
    // platform's, not the vertical's. So the vertical cannot run the round — yet it is the
    // only place that knows WHICH of a bureau's client companies is being connected, and
    // its users have no dashboard account to run it from either.
    //
    // What crosses the seam is therefore a URL and nothing else. The vertical's operation
    // is the authorizing act (`ctx.check`, §3.5); this turns it into a link its user
    // follows; every step that touches a credential stays on the platform origin that owns
    // the callback. Same trust posture as the two relays above: PLATFORM_SECRET proves only
    // that a platform script is calling, and the VERTICAL is re-derived from this
    // directory's record — then derived a second time at the callback from the scope in the
    // signed state, so neither hop takes the other's word for it.
    relayRoute('/internal/connections/connect-url', async (c, route) => {
      const body: unknown = await c.req.json().catch(() => ({}));
      const unauthorized = await upCallRefusal(c, { proofSuffices: false }, scopeNamedBy(body), route);
      if (unauthorized) return unauthorized;
      const caller = await relayCallerFor(c, scopeNamedBy(body), route);
      if (!caller.ok) return refuse('forbidden', caller.error);
      try {
        const result = await relayConnectUrl(
          hostFor(c.env),
          CONNECTION_RELAY_ACTOR,
          body,
          {
            ...(c.env.PLATFORM_CONNECT_URL ? { connectOrigin: c.env.PLATFORM_CONNECT_URL } : {}),
            connectState: connectStateKeysOf(c.env),
            flows: connectFlowsFor(),
            ...appOAuthMintOptionFor(c.env),
            // #3410: a round asked for as the scope's own is held to the upsert relay's proof.
            scopeOwned: {
              proven: caller.proven,
              scopeOwnable,
              readLandings: (slug, versionId) => hostFor(c.env).versionConnectionLandings(slug, versionId),
            },
          },
        );
        return c.json(result);
      } catch (e) {
        if (e instanceof ConnectUrlRelayError) return refuseRelayed(e);
        throw e;
      }
    });

    // The platform's page for a consent round a vertical asked for by WRITING (K-58 step 6, #3374;
    // connections.md §3.5.3). The vertical's operation wrote a `connect-provider` intent and its
    // harness redirected the browser here; no credential crossed for it. The page reads the
    // request out of the scope that wrote it, holds it to the relay's own checks, spends it (once),
    // and sends the browser to the consent origin with a state it signs itself. It answers a
    // person in a browser: a redirect, or a short page. It never redirects to a URL it did not
    // check against the scope's hostname map. The relay above stays accepted until step 7.
    app.get(`${CONNECT_REQUEST_PATH_PREFIX}/:tenantId/:scopeId/:requestId`, async (c) => {
      const host = hostFor(c.env);
      const answer = await redeemConnectRequest(
        {
          host,
          actor: CONNECTION_RELAY_ACTOR,
          // The API's one ladder: the serving script, the bound version, the slug.
          clientFor: async (rec) => (await scopeDeployment(scopeDeploymentLadderFor(c.env), CONNECTION_RELAY_ACTOR, rec))?.client,
          options: {
            ...(c.env.PLATFORM_CONNECT_URL ? { connectOrigin: c.env.PLATFORM_CONNECT_URL } : {}),
            connectState: connectStateKeysOf(c.env),
            flows: connectFlowsFor(),
            ...appOAuthMintOptionFor(c.env),
            scopeOwned: {
              scopeOwnable,
              readLandings: (slug, versionId) => host.versionConnectionLandings(slug, versionId),
            },
          },
        },
        { tenantId: c.req.param('tenantId'), scopeId: c.req.param('scopeId'), requestId: c.req.param('requestId') },
      );
      return connectRequestResponse(answer);
    });

    // The platform's form for a pasted connection credential a vertical asked for by WRITING (#3374
    // decision (b); the write-only door, #3476; connections.md §3.5.2). The vertical's operation wrote
    // a `connect-credential` intent and its harness sent the browser here. The GET renders the form
    // and spends nothing; the POST, paired with the form by a cookie and from this origin only, hands
    // what was typed to the upsert relay's own core (probe, then seal) and settles the intent with its
    // event. The value is never logged, echoed, or written anywhere but the connection store. The
    // upsert relay above stays accepted until step 7.
    // #4806: the consent round of an app-defined connector that declares `oauth`, on this origin and its one
    // exact redirect address. A person's browser, sent here with the state the mint signed, is sent on to
    // the provider with a PKCE challenge whose verifier stays in a cookie for that state; the callback
    // exchanges the code at the declared token endpoint and stores the token through the upsert relay's
    // core. The app's code never sees the code, the client or a token. Behind APP_CONNECTOR_OAUTH: 404 off.
    app.get(CONNECTOR_OAUTH_START_PATH, async (c) => {
      if (!appConnectorOAuthOn(c.env)) return c.notFound();
      return connectorOAuthResponse(await startConnectorOAuthRound(connectorOAuthRoundDepsFor(c.env, (p) => c.executionCtx.waitUntil(p)), c.req.query('token') ?? ''));
    });
    app.get(CONNECTOR_OAUTH_CALLBACK_PATH, async (c) => {
      if (!appConnectorOAuthOn(c.env)) return c.notFound();
      const page = await completeConnectorOAuthRound(connectorOAuthRoundDepsFor(c.env, (p) => c.executionCtx.waitUntil(p)), {
        state: c.req.query('state') ?? '',
        code: c.req.query('code') ?? null,
        error: c.req.query('error') ?? null,
        cookieHeader: c.req.header('cookie') ?? null,
      });
      return connectorOAuthResponse(page);
    });

    const connectCredentialDeps = (env: Env, waitUntil: (p: Promise<unknown>) => void): ConnectCredentialDeps => {
      const host = hostFor(env);
      const flows = connectFlowsFor();
      const sourceModes = sourceBindingModesFor(env, CONNECTION_RELAY_ACTOR);
      return {
        host,
        actor: CONNECTION_RELAY_ACTOR,
        // The drain's switch, read by the form too, so a named environment's request is refused at the
        // page whether or not the drain has reached it yet.
        ownReach: env.ENVIRONMENT_OWN_CONNECT_CREDENTIAL === 'on',
        clientFor: async (rec) => (await scopeDeployment(scopeDeploymentLadderFor(env), CONNECTION_RELAY_ACTOR, rec))?.client,
        // A connector the platform runs that takes a pasted credential: registered, with no consent round.
        pasteable: (provider) => flows[provider] === undefined && CONNECTORS.some((c) => c.provider === provider),
        declarationOf: servingConnectorDeclaration(env, CONNECTION_RELAY_ACTOR),
        // Proven: the request was read out of the scope's own journal.
        upsert: async (body) => {
          // #4315: which credential generation this store made, and whether it holds only what was typed:
          // told to the form alone, never in the relay's answer.
          let credential: ConnectCredentialStored['credential'];
          const stored = await relayConnectionUpsert(host, CONNECTION_RELAY_ACTOR, body, {
            ...connectionUpsertOptionsFor(env, waitUntil, true),
            // D-98 (#4846): typed by a person into the platform's own page. The route above, which the app's
            // server calls, is given none, so it is refused for a connector that declares such an address.
            typedHosts: typedHostDoorFor(env),
            onCredential: (c) => {
              credential = c;
            },
          });
          return { ...stored, ...(credential ? { credential } : {}) };
        },
        // #4315 (D1 b): a key rotating a connection bound here asks whether the app may upload to its folder.
        ...(sourceModes ? { sourceModes } : {}),
      };
    };
    const connectCredentialIds = (c: Context<{ Bindings: Env }>) => ({
      tenantId: c.req.param('tenantId') ?? '',
      scopeId: c.req.param('scopeId') ?? '',
      requestId: c.req.param('requestId') ?? '',
    });
    // Whatever went wrong opening the form, the page says only that it did (nothing is stored by a GET):
    // an error's text is never echoed or logged here, since a provider's answer could quote a value.
    const connectCredentialFailed = () =>
      connectCredentialResponse({ kind: 'refused', refusal: 'connect_unavailable', status: 503, location: null }, { requestId: '', token: '' });
    app.get(`${CONNECT_CREDENTIAL_PATH_PREFIX}/:tenantId/:scopeId/:requestId`, async (c) => {
      const ids = connectCredentialIds(c);
      try {
        const answer = await openConnectCredentialForm(connectCredentialDeps(c.env, (p) => c.executionCtx.waitUntil(p)), ids);
        return connectCredentialResponse(answer, { requestId: ids.requestId, token: newConnectCredentialToken() });
      } catch {
        console.error(JSON.stringify({ event: 'connect-credential.failed', step: 'open' }));
        return connectCredentialFailed();
      }
    });
    app.post(`${CONNECT_CREDENTIAL_PATH_PREFIX}/:tenantId/:scopeId/:requestId`, async (c) => {
      const ids = connectCredentialIds(c);
      const form = await c.req.raw.formData().catch(() => null);
      const values = new Map<string, string>();
      for (const [key, value] of form?.entries() ?? []) if (typeof value === 'string') values.set(key, value);
      if (!connectCredentialPostPaired(c.req.raw, ids.requestId, values.get(CONNECT_CREDENTIAL_TOKEN_FIELD))) {
        return connectCredentialUnpaired();
      }
      values.delete(CONNECT_CREDENTIAL_TOKEN_FIELD);
      try {
        const answer = await submitConnectCredentialForm(connectCredentialDeps(c.env, (p) => c.executionCtx.waitUntil(p)), ids, values);
        return connectCredentialResponse(answer, { requestId: ids.requestId, token: newConnectCredentialToken() });
      } catch {
        // It may have failed after the store (a write the relay makes after sealing), so the page says
        // the outcome is unknown, never that nothing was stored.
        console.error(JSON.stringify({ event: 'connect-credential.failed', step: 'submit' }));
        return connectCredentialUnconfirmed();
      }
    });

    // The connect-LINK relays (connections.md §3.5.4) — the mailed sibling of the URL above.
    // A bureau's staff start the round, but the person who must approve at Fortnox is the
    // client company's administrator, who opens a mailed link days later. So the link is a
    // directory row the signed state names: the dashboard's callback consumes it before
    // storing (single-use), and revoking it kills the URL. Same gate and same derivation as
    // connect-url; list and revoke are confined to the named scope by the store's own key.
    // #3374 (d)(2): the list is a read, so a proven caller makes it with no credential; the mint
    // and the revoke are writes, and keep it.
    const connectLinkRelay =
      (run: (host: ReturnType<typeof hostFor>, body: unknown, env: Env) => Promise<unknown>, { read }: { read: boolean }) =>
      async (c: Context<{ Bindings: Env }>, route: RelayRoute) => {
        const body: unknown = await c.req.json().catch(() => ({}));
        const unauthorized = await upCallRefusal(c, { proofSuffices: read }, scopeNamedBy(body), route);
        if (unauthorized) return unauthorized;
        const caller = await relayCallerFor(c, scopeNamedBy(body), route);
        if (!caller.ok) return refuse('forbidden', caller.error);
        try {
          return c.json(await run(hostFor(c.env), body, c.env));
        } catch (e) {
          if (e instanceof ConnectUrlRelayError) return refuseRelayed(e);
          throw e;
        }
      };
    relayRoute(
      '/internal/connections/connect-links',
      connectLinkRelay((host, body, env) =>
        relayConnectLinkMint(host, CONNECTION_RELAY_ACTOR, body, {
          ...(env.PLATFORM_CONNECT_URL ? { connectOrigin: env.PLATFORM_CONNECT_URL } : {}),
          connectState: connectStateKeysOf(env),
          flows: connectFlowsFor(),
        }),
        { read: false },
      ),
    );
    relayRoute(
      '/internal/connections/connect-links/list',
      connectLinkRelay((host, body) => relayConnectLinkList(host, CONNECTION_RELAY_ACTOR, body), { read: true }),
    );
    relayRoute(
      '/internal/connections/connect-links/revoke',
      connectLinkRelay((host, body) => relayConnectLinkRevoke(host, CONNECTION_RELAY_ACTOR, body), { read: false }),
    );

    // The mail-in relay (#2611) — a vertical's worker asks for, rotates or gives up its own
    // scope's inbound address, the authorizing act having been its own operation's `ctx.check`
    // (named as `createdBy`). Unlike the connect relays above, a PROVEN caller is required for
    // every action, a read included: an address is a capability that delivers into the scope it
    // names, so minting one for a scope on the shared platform secret alone would let any
    // dispatched script open a door into another tenant's scope. Which vertical, operation and key
    // the address lands through is re-read from this directory, never taken from the body.
    //
    // #3374 (d)(2): reading the address (`get`) is a read on the worker's own request path, so the
    // proof stands in for the credential. Requesting, rotating and giving one up are writes, and
    // keep the credential. The action is read loosely here, and strictly below.
    relayRoute('/internal/mail-in/address', async (c, route) => {
      const body: unknown = await c.req.json().catch(() => ({}));
      const read = body !== null && typeof body === 'object' && (body as { action?: unknown }).action === 'get';
      const unauthorized = await upCallRefusal(c, { proofSuffices: read }, scopeNamedBy(body), route);
      if (unauthorized) return unauthorized;
      const caller = await relayCallerFor(c, scopeNamedBy(body), route);
      if (!caller.ok) return refuse('forbidden', caller.error);
      if (!caller.proven) {
        return refuse('forbidden', "a mail-in address needs a proven caller — call the relay from the app's worker, not from inside a Durable Object");
      }
      const parsed = mailInRelayRequest.safeParse(body);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        return refuse('validation_failed', `invalid mail-in request: ${first ? `${first.path.join('.') || '(root)'} — ${first.message}` : 'malformed body'}`);
      }
      const input = parsed.data;
      if (input.action !== 'get' && !input.createdBy) return refuse('validation_failed', `'${input.action}' names the principal whose check authorized it (createdBy)`);
      const host = hostFor(c.env);
      const deps = mailInAddressDeps(c.env, host);
      // The caller was proven as this scope of this tenant: the address book is bound to that tenant.
      const book = mailInAddressBook(host, input.tenantId);
      const key = { scopeId: input.scopeId };
      try {
        if (input.action === 'get') return c.json({ address: await mailInAddressOf(book, key.scopeId) });
        if (input.action === 'revoke') {
          await revokeMailInAddress(book, deps, key);
          return c.json({ address: null });
        }
        const act = input.action === 'request' ? requestMailInAddress : rotateMailInAddress;
        const address = await act(book, deps, { ...key, createdBy: input.createdBy!, ...(input.allowlist ? { allowlist: input.allowlist } : {}) });
        return c.json({ address });
      } catch (e) {
        if (e instanceof MailInError) return refuseRelayed(e);
        throw e;
      }
    });

    // The connector webhook ingresses (#574 phase 2, #96): for a CP-less dispatch vertical
    // the capability URL terminates HERE, not on the vertical — the dispatch ledger the token
    // is verified against lives in THIS directory (ControlPlaneDO connector state), and a
    // pushed script must never hold it. Unauthenticated by design where the provider signs
    // nothing (Scrive does not), so the per-dispatch token minted into the URL is the entire
    // authentication, compared in constant time against the ledger row by the connector's own
    // handler. Where the provider does sign (Stripe, #3189), the handler also checks the signature
    // over the raw body, which is why the route hands it the body as text. On a match the same reconcile the sweep runs re-reads the provider's truth and
    // records it back through the vertical's `/internal/connector-*` surface (the host's
    // connectorDelegation) — push collapses the sweep's latency, never replaces it. Every
    // rejection is one uniform 404 (the WHY stays in the log), so the response is no oracle
    // for probing which instances exist, and nothing short of a verified token causes
    // provider egress. Mounted from the registry (#990): a connector that declares a
    // callback gets its route, and one that does not is poll-only, which is complete.
    for (const connector of CONNECTORS) {
      const callback = connector.callback;
      if (!callback) continue;
      const tag = `${connector.provider}-callback`;
      app.post(callback.route, async (c) => {
        const ref = c.req.param() as Record<string, string | undefined>;
        try {
          // As text, unparsed: a provider that signs its calls (Stripe) signs these exact bytes.
          const request = { body: await c.req.text(), headers: c.req.raw.headers };
          const outcome = await callback.handle(c.env, hostFor(c.env), ref, request);
          if (!outcome.accepted) {
            console.log(`[${tag}] rejected (${outcome.reason})`);
            return refuse('not_found', 'not found');
          }
          console.log(`[${tag}] ${outcome.log}`);
          return c.json({ ok: true });
        } catch (err) {
          // Verified but the reconcile failed (provider hiccup, a vertical deployment out
          // of reach): 500 so the provider retries; the poll floor covers what push drops.
          console.error(`[${tag}] reconcile failed`, calledFailureFacts(ref['connectionId'], err));
          // By status, not `internal`: the sentence is ours and fixed, and the provider's
          // retry reads the status alone, so the body keeps saying what it always said.
          return refuseStatus(500, 'reconcile failed');
        }
      });
    }

    // #4806: an app-defined connector's provider calling back (vertical-connectors.md §6.5). Behind
    // CONNECTOR_WEBHOOKS, which no environment sets. The address carries the platform's mark, checked before
    // anything is counted or asked, and it is never logged: the lines below name the connection alone.
    // Unauthenticated by design: the signature over the body, with the secret the connection holds and the
    // app never reads, is the authentication. The body is read only up to its bound; the provider is answered before anything of the app's runs, and the
    // verified delivery is handed to the app after the answer. Every refusal is one uniform 404, the WHY
    // in the log. A delivery that fails after the answer is the sweep's to land: push collapses the
    // sweep's latency, never replaces it.
    app.post(CONNECTOR_WEBHOOK_ROUTE, async (c) => {
      if (c.env.CONNECTOR_WEBHOOKS !== 'on') return refuse('not_found', 'not found');
      const call = { boxKey: secretBoxKeyOf(c.env), address: c.req.param('address'), source: webhookSourceKey(c.req.raw), now: Date.now() };
      const entered = await enterConnectorWebhook(WEBHOOK_ADMISSION, call);
      if ('refused' in entered) {
        if (entered.refused.log !== null) console.log(`[connector-webhook] ${entered.refused.log}`);
        return connectorWebhookResponse(entered.refused);
      }
      const { connectionId, place } = entered;
      try {
        const deps = verticalConnectorDepsFor(c.env, hostFor(c.env), SWEEP_ACTOR);
        // The body is read by the ingress, after the connection's own limit and the directory: an id it
        // refuses costs no read.
        const body = () => readConnectorWebhookBody(c.req.raw);
        const ingress = await receiveConnectorWebhook(deps, { connectionId, body, headers: c.req.raw.headers, admission: WEBHOOK_ADMISSION, place });
        console.log(`[connector-webhook] ${ingress.log}`);
        // After the answer, so no caller waits for the count.
        c.executionCtx.waitUntil(
          countWebhookFault(WEBHOOK_ADMISSION, c.env.CONNECTOR_WEBHOOK_FAULTS, { source: call.source, connectionId, now: () => Date.now() }, ingress).then((line) => {
            if (line !== null) console.warn(`[connector-webhook] ${line}`);
          }),
        );
        if (ingress.run) {
          c.executionCtx.waitUntil(
            ingress
              .run()
              // The scopes that failed, not why: an app's connector writes that text.
              .then(({ failed, ...report }) =>
                console.log(JSON.stringify({ connectorWebhook: 'ran', connectionId, ...report, failed: failed.map((f) => f.scopeId) })))
              .catch((err) => console.error('[connector-webhook] the delivery did not run', calledFailureFacts(connectionId, err))),
          );
        }
        return connectorWebhookResponse(ingress);
      } catch (err) {
        // Not verified, or not remembered: 500, so the provider retries; nothing of the app's ran.
        console.error('[connector-webhook] failed before the answer', calledFailureFacts(connectionId, err));
        return refuseStatus(500, 'webhook failed');
      }
    });

    // #3395: the routing read model's status and backfill, for scripts/route-read-model-backfill.mjs.
    // Staff or the service token. A dry run (the default) writes nothing; `{ "apply": true }` marks
    // every key dirty and publishes. Neither changes the directory, so neither is an admin-log entry.
    app.post('/api/route-read-model/publish', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      // Any body that is not an object (none, malformed, a JSON `null`) is a dry run: only a literal
      // `true` publishes.
      const body: unknown = await c.req.json().catch(() => null);
      const apply = typeof body === 'object' && body !== null && Reflect.get(body, 'apply') === true;
      const result = await directoryRouteReadModel(c.env).publishRouteReadModel({ apply });
      console.log(JSON.stringify({ routeReadModel: apply ? 'backfill' : 'dry-run', actor, ...result }));
      return c.json(result);
    });

    // #3473 (K-74): one tenant's app, read for whether its delivery could leave the drain: what the
    // switches and records configure for each scope, apart from what its journal attributes (#3810's
    // `deliveryPath` on settled `provision-reconcile` intents). Staff only, never the service token:
    // it names a tenant's scopes. Read-only and bounded (`delivery-readiness-read.ts`): one tenant and
    // app the caller names, at most 25 verified scopes, 50 journal rows each, through existing reads.
    app.get('/api/delivery-broker/retirement-readiness', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const q = readinessQueryOf(new URL(c.req.url));
      if (!q.success) return refuse('validation_failed', `expected tenantId, app, and scopeId (up to 25) or limit: ${q.error.issues[0]?.message ?? 'invalid'}`);
      const env = c.env;
      try {
        return c.json(
          await readDeliveryReadiness(
            {
              admin: hostFor(env).admin,
              actor,
              switches: env,
              shipsLakeFromDrainObject: lakeShipsFromDrainObject(env),
              journalFor: resolveVerticalForScopeFor(env),
              // K-74: the drain's own decision on this issuer scope's mail, never a second rule.
              issuerMailFor: async (scope) => (await effectiveDeliveryOfScope(env, scope)).issuerMail === true,
            },
            q.data,
          ),
        );
      } catch (e) {
        if (e instanceof ReadinessNotFound) return refuse('not_found', e.message);
        throw e;
      }
    });

    // D-90 (§5): one tenant's app, read for the queued peer calls that would still need the drain once
    // its drain is retired (`DELIVERY_DRAIN_RETIRED`) (`peer-retirement-read.ts`): each pending call its broker does not
    // hold, and why. Staff only, never the service token: it names a tenant's scopes and requests. Read-only and
    // bounded; the same query as the readiness read above. The tail line carries counts only.
    app.get('/api/delivery-broker/peer-retirement', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const q = readinessQueryOf(new URL(c.req.url));
      if (!q.success) return refuse('validation_failed', `expected tenantId, app, and scopeId (up to 25) or limit: ${q.error.issues[0]?.message ?? 'invalid'}`);
      const env = c.env;
      try {
        const read = await readPeerRetirement(
          {
            admin: hostFor(env).admin,
            actor,
            now: Date.now(),
            deliveryOf: async (scope) =>
              effectiveDeliveryOfScope(env, asReturned(scope), isPrimaryScope(scope) ? undefined : await hostFor(env).admin.connectionReach(actor, scope.tenantId, scope.id)),
            environmentOf: (scope) => namedEnvironmentOf(hostFor(env).admin, actor, scope),
            finishesOf: (scope) => hostFor(env).brokerFinishesPeerCalls(scope),
            handsOverOf: (scope) => hostFor(env).handsPeerCallsOver(scope),
            clientFor: resolveVerticalForScopeFor(env),
          },
          q.data,
        );
        console.log('delivery-broker-peer-retirement', JSON.stringify({ ready: read.ready, scopes: read.scopes.length, needs: read.needs, gaps: read.gaps.length }));
        return c.json(read);
      } catch (e) {
        if (e instanceof ReadinessNotFound) return refuse('not_found', e.message);
        throw e;
      }
    });

    // #3473 (K-74, H): the fleet census H's precondition reads: every active production scope of an app,
    // judged by the verdict the pass retires its drain by (`delivery-broker-census.ts`). Staff only, never
    // the service token: the answer names the apps still owed a push, and one row per tenant and app says
    // where it stands, what holds it and the next step (`pairs`). The tail line carries counts only.
    // `lakeSeal` says whether this control plane holds a key to seal lake payloads with (`lake-seal.ts`).
    // Read-only: the directory's scope list and one stored manifest per app, reference and bound version.
    app.get('/api/delivery-broker/retirement-census', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const host = hostFor(c.env);
      // Per tenant and app, the switches as the drain reads them, so `retired` is what the pass does.
      const switches = deliveryBrokerSwitchesOf(c.env);
      const census = await brokerRetirementCensus(await host.admin.listScopes(actor, { status: [...CENSUS_STATUSES] }), (scope) => host.censusRetirementVerdict(scope), {
        drainRetiredFor: (tenant, app) => switches.drainRetiredFor(tenant, app),
        lakeFor: (tenant, app) => switches.lakeFor(tenant, app),
        shipsLakeFromDrainObject: lakeShipsFromDrainObject(c.env),
      });
      const { owedApps: _named, pairs: _pairs, ...counts } = census;
      // Without a wrapping key the lake waits, and no setting can be read back to say so.
      const lakeSeal = { wrappingKey: lakeHoldsWrappingKey(c.env) };
      console.log('delivery-broker-census', JSON.stringify({ ...counts, lakeSeal }));
      return c.json({ ...census, lakeSeal });
    });

    // Which platform packages each running app version was built with (`build-packages-list.ts`): the
    // active production scopes grouped by the version they run, oldest first. Staff only, never the
    // service token: the answer names apps. Read-only; the tail line carries counts only.
    app.get('/api/build-packages', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const host = hostFor(c.env);
      const scopes = await host.admin.listScopes(actor, { status: 'active' });
      // The pointer is read only when a scope is on a serving script, as the other readers of the running version do.
      const serving = new Map<string, ServingPointer>();
      if (scopes.some((x) => x.servingRef)) {
        for (const v of await host.admin.listVerticals(actor)) {
          if (v.servingRef && v.servingVersionId) serving.set(v.slug, { ref: v.servingRef, versionId: v.servingVersionId, ...(v.earlierMajors?.length ? { earlier: v.earlierMajors.map((m) => ({ ref: m.ref, versionId: m.versionId })) } : {}) });
        }
      }
      const rows = await buildPackagesList(scopes, serving, (app, id) => host.admin.getVersion(actor, id, app));
      console.log('build-packages', JSON.stringify({ versions: rows.length, unknown: rows.filter((r) => r.packages === null).length }));
      return c.json({ versions: rows });
    });

    // Which apps, at which version, still hold back which old path (`old-build-paths.ts`): the pass as
    // the drain, the pass for scopes that do not wake themselves, the sweeper for schedules, a write in
    // another app, the shared credential, envelope version 1, the old spellings. Staff only, never the
    // service token: the answer names apps. Read-only: the directory's scope list, each running version's
    // record and manifest once, the census verdict, each running script's capability record once. The
    // tail line carries counts only.
    app.get('/api/old-build-paths', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      // What the switches say here, from the environment alone and never as values: who owns each kind of due work, and
      // the settings the target document waits on. `?only=switches` answers with these and walks no directory.
      const switchState = { dueWorkOwners: dueWorkOwners(c.env), switches: switchesInForce(c.env) };
      if (c.req.query('only') === 'switches') return c.json(switchState);
      const host = hostFor(c.env);
      const admin = host.admin;
      const scopes = await admin.listScopes(actor, { status: 'active' });
      // The pointer is read only when a scope is on a serving script, as /api/build-packages does.
      const serving = new Map<string, ServingPointer>();
      if (scopes.some((x) => x.servingRef)) {
        for (const v of await admin.listVerticals(actor)) {
          if (v.servingRef && v.servingVersionId) serving.set(v.slug, { ref: v.servingRef, versionId: v.servingVersionId, ...(v.earlierMajors?.length ? { earlier: v.earlierMajors.map((m) => ({ ref: m.ref, versionId: m.versionId })) } : {}) });
        }
      }
      const listWireAuth = admin.listWireAuth?.bind(admin);
      const result = await oldBuildPaths(scopes, serving, {
        versionOf: (app, id) => admin.getVersion(actor, id, app),
        manifestOf: (app, id) => admin.versionManifest(actor, app, id),
        verdictOf: (scope) => host.brokerRetirementVerdict(scope),
        ...(listWireAuth
          ? { recordOf: async (script: string) => (await listWireAuth(actor, { reach: { fleet: true }, deploymentRef: script, limit: 1 }))[0] ?? null }
          : {}),
      });
      const counts = Object.fromEntries(Object.entries(result.byPath).map(([path, s]) => [path, { versions: s.versions, unknown: s.unknownVersions, scopes: s.scopes }]));
      console.log('old-build-paths', JSON.stringify({ versions: result.versions.length, clear: result.clear, reads: result.reads, byPath: counts }));
      return c.json({ ...switchState, ...result });
    });

    // K-74: what deleting `DELIVERY_BROKER_LIVE` changes, for the value in the body
    // (`delivery-live-rule-check.ts`): the production scopes live under it and not under the rule
    // replacing it, and the other way round. Staff only, never the service token: the answer names
    // tenants and their apps. The tail line carries counts only. Read-only, the census's reads.
    app.post('/api/delivery-broker/live-rule-check', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const body = (await c.req.json().catch(() => null)) as { live?: unknown } | null;
      if (typeof body?.live !== 'string') return refuse('validation_failed', 'live (the value of DELIVERY_BROKER_LIVE) is required');
      const host = hostFor(c.env);
      let check: Awaited<ReturnType<typeof liveRuleCheck>>;
      try {
        check = await liveRuleCheck(body.live, await host.admin.listScopes(actor, { status: 'active' }), {
          verdictOf: (scope) => host.brokerRetirementVerdict(scope),
          isIssuer: (app) => isIssuerMailBrokerApp(c.env, app),
          routedIssuer: issuerMailBrokerFor(c.env)?.app,
        });
      } catch (e) {
        return refuse('validation_failed', e instanceof Error ? e.message : String(e));
      }
      console.log('delivery-live-rule-check', JSON.stringify({ scopes: check.scopes, wasLive: check.wasLive, isLive: check.isLive, stops: check.stops.length, starts: check.starts.length }));
      return c.json(check);
    });

    // #4374, step D: the platform's mail over the last 24 hours against its daily quota, the line where an
    // app's mail waits and where staff are told. Counts only; `null` while no quota is set. Staff only,
    // never the service token, like the reads beside it.
    app.get('/api/mail-quota', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const reading = await readMailQuota(c.env);
      if (!reading) return c.json(null);
      const { alert: _read, ...counts } = reading;
      return c.json(counts);
    });

    // K-68 step 3c: where the directory split's dual-write and backfill stand, and a page of owners
    // (per tenant: filled or not, and why not). Staff only, never the shared service token: it lists
    // tenant ids. A read of the directory's own bookkeeping, so not an access-log entry.
    app.get('/api/directory-split/backfill', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const after = c.req.query('after') ?? undefined;
      const limit = Number(c.req.query('limit') ?? '100');
      const directory = directorySplit(c.env);
      return c.json({
        mirror: await directory.directoryMirrorStatus(),
        backfill: await directory.directoryBackfillStatus({ ...(after ? { after } : {}), limit: Number.isFinite(limit) ? limit : 100 }),
      });
    });

    // K-68: stop the dual-write, its backfill and its comparison at once, or lift the stop. `DIRECTORY_MIRROR`
    // is read when the directory object is built, so turning it off takes effect minutes later; this reaches
    // the live object, and holds across restarts until it is lifted. Staff only, audited. Refused (409)
    // while a tenant is cut over.
    app.post('/api/directory-split/mirror', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const body: unknown = await c.req.json().catch(() => null);
      const to = typeof body === 'object' && body !== null ? Reflect.get(body, 'to') : undefined;
      if (to !== 'stop' && to !== 'resume') return refuse('validation_failed', 'the body is {"to": "stop"} or {"to": "resume"}');
      const result = await directorySplit(c.env).setDirectoryMirrorStopped(to === 'stop', actor);
      console.log(JSON.stringify({ directoryMirror: to, actor, ...('refused' in result ? { refused: result.refused } : {}) }));
      if ('refused' in result) return refuse('conflict', result.refused);
      return c.json(result);
    });

    // K-68: the staff team list's backfill. A page of the tenants the backfill filled, each object asked
    // to project its summary into the registry if the registry has never had it, so a tenant at rest
    // enters the list. Run by staff page by page (`after` = the answer's `next`), never on a schedule
    // (K-69); asking twice changes nothing. Staff only: the answer pages by tenant.
    app.post('/api/directory-split/summary/backfill', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const after = c.req.query('after') ?? undefined;
      const limit = Number(c.req.query('limit') ?? '50');
      return c.json(await directorySplit(c.env).requestTenantSummaries({ ...(after ? { after } : {}), limit: Number.isFinite(limit) ? limit : 50 }));
    });

    // K-68 step 3f, part B: the apps' install indexes' backfill. A page of the tenants the backfill filled,
    // each object asked to project its installs if it never has, so a tenant at rest is listed. Run by
    // staff page by page (`after` = the answer's `next`), never on a schedule (K-69); asking twice changes
    // nothing. Staff only: the answer pages by tenant.
    app.post('/api/directory-split/install-index/backfill', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const after = c.req.query('after') ?? undefined;
      const limit = Number(c.req.query('limit') ?? '50');
      return c.json(await directorySplit(c.env).requestInstallProjections({ ...(after ? { after } : {}), limit: Number.isFinite(limit) ? limit : 50 }));
    });

    // K-68 step 3f, part B: one page of the comparison of an app's install index with the directory's copy
    // of its scope rows (missing, extra, differing, with the index's time for each tenant named). Reads
    // only. Staff only: it names tenants and scopes.
    app.get('/api/directory-split/install-index/:vertical/compare', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const after = c.req.query('after') ?? undefined;
      const limit = Number(c.req.query('limit') ?? '200');
      return c.json(
        await directorySplit(c.env).compareInstallIndex(c.req.param('vertical'), { ...(after ? { after } : {}), limit: Number.isFinite(limit) ? limit : 200 }),
      );
    });

    // K-68 step 3f, part B: ask one tenant's object to send every app it knows of again, and each app named
    // in `apps` (comma-separated: one the comparison shows the index still holding for it). For a rewind or
    // a restore whose own ask was not taken. Writes only the object's due time. Staff only.
    app.post('/api/directory-split/install-index/reproject/:tenantId', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const apps = (c.req.query('apps') ?? '').split(',').map((a) => a.trim()).filter((a) => a.length > 0).slice(0, 100);
      const result = await directorySplit(c.env).reprojectTenantInstalls(c.req.param('tenantId'), apps);
      if (typeof result === 'object' && result !== null && 'refused' in result) return refuse('conflict', String(result.refused));
      return c.json(result);
    });

    // K-68 step 3d: the comparison's report, per run and per owner (per tenant: when it was last
    // compared, what differs and how, and whether its routes built from its object agree). Staff only,
    // like the backfill's: it lists tenant ids and the keys that differ.
    app.get('/api/directory-split/verify', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const after = c.req.query('after') ?? undefined;
      const owner = c.req.query('owner') ?? undefined;
      // An owner is named as the comparison stores it. Anything else matches no row and reads as "not compared".
      if (owner !== undefined && owner !== 'registry' && !(owner.startsWith('tenant:') && tenantId.safeParse(owner.slice('tenant:'.length)).success)) {
        return refuse('validation_failed', `owner is "registry" or "tenant:<tenant id>"${tenantId.safeParse(owner).success ? `: for this tenant, owner=tenant:${owner}` : ''}`);
      }
      const limit = Number(c.req.query('limit') ?? '100');
      return c.json(
        await directorySplit(c.env).directoryVerifyStatus({ ...(after ? { after } : {}), ...(owner ? { owner } : {}), limit: Number.isFinite(limit) ? limit : 100 }),
      );
    });

    // K-68 step 3e: where each tenant's cut-over flag stands (on, draining back, off), and the flip.
    // Staff only, like the comparison's report: the flip moves where a tenant's rows are read and first
    // written. On is refused (409, with the reason) unless the tenant's last comparison verified and the
    // mirror is on; off answers `draining` until every write its object made first is in the directory.
    app.get('/api/directory-split/cutover', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const after = c.req.query('after') ?? undefined;
      const tenantId = c.req.query('tenant') ?? undefined;
      const limit = Number(c.req.query('limit') ?? '100');
      return c.json(
        await directorySplit(c.env).directoryCutoverStatus({ ...(after ? { after } : {}), ...(tenantId ? { tenantId } : {}), limit: Number.isFinite(limit) ? limit : 100 }),
      );
    });
    // K-68 step 3e: whether the registry's record of each tenant's flag agrees with the directory's (the
    // one acted on), a page at a time, or one tenant's standing (`?tenant=`, as the status takes): parity,
    // a record still on its way, no evidence on either side, or drift. Reads only, on both sides, and only
    // when asked; staff only, as the status beside it, since it lists tenant ids.
    app.get('/api/directory-split/cutover/parity', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const tenantId = c.req.query('tenant') ?? undefined;
      if (tenantId) return c.json(await directorySplit(c.env).directoryTenantCutoverParity(tenantId));
      const after = c.req.query('after') ?? undefined;
      const limit = Number(c.req.query('limit') ?? '100');
      return c.json(await directorySplit(c.env).directoryCutoverParity({ ...(after ? { after } : {}), limit: Number.isFinite(limit) ? limit : 100 }));
    });
    app.get('/api/directory-split/cutover/:tenantId/preflight', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const tenant = tenantId.safeParse(c.req.param('tenantId'));
      if (!tenant.success) return refuse('validation_failed', 'tenantId must be a tenant id');
      return c.json(await directorySplit(c.env).directoryCutoverPreflight(tenant.data));
    });
    app.post('/api/directory-split/cutover/:tenantId', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const body: unknown = await c.req.json().catch(() => null);
      const to = typeof body === 'object' && body !== null ? Reflect.get(body, 'to') : undefined;
      if (to !== 'on' && to !== 'off') return refuse('validation_failed', 'the body is {"to": "on"} or {"to": "off"}');
      const result = await directorySplit(c.env).cutOverTenantDirectory(c.req.param('tenantId'), to, actor);
      console.log(JSON.stringify({ directoryCutover: to, actor, tenantId: c.req.param('tenantId'), ...('refused' in result ? { refused: result.refused } : {}) }));
      if ('refused' in result) return refuse('conflict', result.refused);
      return c.json(result.row);
    });

    // D-78: point-in-time restore of a directory object (`registry`, or a tenant's id), the first
    // recovery tool. Staff only: the read lists the bookmarks an object recorded before its schema
    // changed and its storage's bookmark now, and with `?at=` the bookmark Cloudflare gives for that time
    // and the recorded ones it sorts before (restoring nothing); the rewind restores the object's whole storage, audited
    // first in the directory's admin log. Without `force`, only a bookmark the object recorded within
    // 24 hours, and never a tenant cut over; with it, any bookmark Cloudflare holds (a time is held). The
    // answer carries the bookmark that undoes it. Refused (409) where a rule refuses it.
    app.get('/api/directory-split/objects/:object/bookmarks', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const result = await directorySplit(c.env).directoryObjectBookmarks(c.req.param('object'), c.req.query('at') ?? undefined);
      if (typeof result === 'object' && result !== null && 'refused' in result) return refuse('conflict', String(result.refused));
      return c.json(result);
    });
    app.post('/api/directory-split/objects/:object/rewind', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const body: unknown = await c.req.json().catch(() => null);
      const field = (key: string): unknown => (typeof body === 'object' && body !== null ? Reflect.get(body, key) : undefined);
      const bookmark = field('bookmark');
      const at = field('at');
      const force = field('force');
      if ((bookmark !== undefined && typeof bookmark !== 'string') || (at !== undefined && typeof at !== 'string') || (force !== undefined && typeof force !== 'boolean')) {
        return refuse('validation_failed', 'the body is {"bookmark": string} or {"at": ISO time}, with an optional "force": boolean');
      }
      const target = c.req.param('object');
      const result = await directorySplit(c.env).rewindDirectoryObject(
        target,
        { ...(typeof bookmark === 'string' ? { bookmark } : {}), ...(typeof at === 'string' ? { at } : {}), ...(typeof force === 'boolean' ? { force } : {}) },
        actor,
      );
      console.log(JSON.stringify({ directoryObjectRewind: target, actor, ...('refused' in result ? { refused: result.refused } : { rewindingTo: result.rewindingTo, refillAsked: result.refill.asked }) }));
      if ('refused' in result) return refuse('conflict', result.refused);
      return c.json(result);
    });

    // D-78: the second recovery tool, for what a rewind cannot reach: one tenant's exports in the account,
    // and loading one into the tenant's directory object, fresh, under a new epoch. Staff only, audited
    // first. Without `force`, only into an object that holds nothing; never for a tenant cut over, and
    // never the registry's, whose recovery is the rewind above.
    app.get('/api/directory-split/objects/:object/exports', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const result = await directorySplit(c.env).directoryObjectExports(c.req.param('object'));
      return 'refused' in result ? refuse('conflict', result.refused) : c.json(result);
    });
    app.post('/api/directory-split/objects/:object/restore', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      const body: unknown = await c.req.json().catch(() => null);
      const field = (key: string): unknown => (typeof body === 'object' && body !== null ? Reflect.get(body, key) : undefined);
      const key = field('key');
      const force = field('force');
      if (typeof key !== 'string' || (force !== undefined && typeof force !== 'boolean')) {
        return refuse('validation_failed', 'the body is {"key": one of the tenant\'s exports}, with an optional "force": boolean');
      }
      const target = c.req.param('object');
      const result = await directorySplit(c.env).restoreDirectoryObject(target, { key, ...(typeof force === 'boolean' ? { force } : {}) }, actor);
      console.log(JSON.stringify({ directoryObjectRestore: target, actor, key, ...('refused' in result ? { refused: result.refused } : { epoch: result.epoch, undo: result.undo, refillAsked: result.refill.asked }) }));
      return 'refused' in result ? refuse('conflict', result.refused) : c.json(result);
    });

    // #3464: before `BOX_CANARY` is set, what each seeding mode would do with this deployment's key on
    // this directory: whether the canary is there and opens, and if not, whether the oldest sealed secret
    // opens. Seeds nothing in any mode, and answers no secret, only whether each opened. Its one write
    // is the K-24 access receipt (K-24 accepted). Staff only, as the cut-over preflight beside it.
    app.get('/api/secret-box/canary/preflight', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      // The host's own verb: its box and mode are the ones every seal is guarded with, and the receipt
      // carries verdicts only, since it opens sealed material for a person.
      return c.json(await hostFor(c.env).admin.secretBoxCanaryPreflight(actor));
    });

    // K-74: the same question for the dashboard, which has a directory and a key of its own: `yes`, `no` or
    // `cannot-say`, and nothing else. Asked over the service binding this worker already holds, as the
    // person signed in here, whose id is on the access receipt the dashboard writes.
    app.get('/api/secret-box/canary/dashboard', async (c) => {
      const actor = await authFor(c.env)(c.req.raw);
      if (!actor) return refuse('unauthenticated', 'unauthenticated');
      if (actor === SERVICE_ACTOR) return refuse('forbidden', 'staff only');
      return c.json({ holdsDirectoryKey: await askDashboardKey(c.env.BILLING_NOTICES, actor) });
    });

    // The audited control-plane API under /api (the console's baseUrl). One host for the API and
    // the reach its edge-health read uses (#1705 PR 3), not one each.
    const apiHost = hostFor(env);
    app.route('/api', createControlPlaneApi(controlPlaneApiOptionsFor(env, apiHost)));

    // Last under /api: a method and path no route above owns is a 404 problem document. Without
    // this it reaches the assets below, whose SPA fallback answers 200 with the console's page
    // (Hono never calls a mounted app's `notFound`).
    app.all('/api/*', (c) => refuse('not_found', `no such route: ${c.req.method} ${c.req.path}`));

    // The console SPA for everything else; the assets binding does the SPA fallback.
    if (env.ASSETS) {
      const assets = env.ASSETS;
      app.all('*', () => assets.fetch(request));
    }

    // The execution context reaches the routes (`c.executionCtx`), so work written after the answer
    // (`waitUntil`) runs: without it Hono throws on the first route that asks.
    return app.fetch(request, env, ctx);
  },
};
