export {
  createControlPlaneApi,
  tenantCredentialPin,
  CLI_MIN_VERSION_HEADER,
  CLI_LATEST_VERSION_HEADER,
  servingCeilingOf,
  wholeCopySinceArchive,
} from './api.js';
export type { ControlPlaneApi, ControlPlaneApiOptions, ConnectionInspector, DirectoryRegistryReads, GithubChange, MailInTenantDoor, ServingCeilingApiOptions } from './api.js';
export {
  SERVING_CEILING_USD_DEFAULT,
  SERVING_CEILING_WARN_SHARE,
  SERVING_CHECK_INTERVAL_MS,
  type ServingCeilingCheck,
  type ServingNotice,
} from './serving-ceiling.js';
export {
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  TENANT_HEADER,
  UNSAFE_devPlatformActorAuth,
  sessionPlatformAuth,
  staffAllowlist,
  serviceTokenAuth,
  firstPlatformActorAuth,
  firstBuilderAuth,
  confinedTenant,
} from './auth.js';
export { relayConnectionUpsert, connectionReachOfScope, ConnectionRelayError, ConnectionNotRenewed, TypedAddressRefused, TYPED_HOST_DOOR_REFUSAL, ENVIRONMENT_OWN_CONNECTIONS_REFUSAL, PREVIEW_CONNECTIONS_REFUSAL, PROVEN_CALLER_REFUSAL } from './connection-relay.js';
export {
  consentedConnectionRequest,
  relayConsentedConnection,
  NOT_A_SCOPE_ROUND,
  type ConsentedConnectionOptions,
  type ConsentedConnectionResult,
} from './consented-connection.js';
// #2732: a scope binds its own connection to itself, unbinds it, and reads its bindings' status.
// #3189: a scope opens a checkout through the payment connection bound to it.
export {
  relayConnectionBind,
  relayConnectionEntityBind,
  relayConnectionBindings,
  relayConnectionSync,
  relayConnectionCheckout,
  relayConnectionUnbind,
  relayConnectionRevoke,
  removeConnectionBinding,
  SYNC_OPERATION_PREFIX,
  type ConnectionBindingRelayOptions,
  type ConnectionSyncRelayOptions,
  type ScopeSync,
  type PaymentCheckout,
  type ConnectionCheckoutRelayOptions,
  type ScopeSyncResult,
} from './connection-binding-relay.js';
export { chooseScopeConnection, readScopeConnectionChoice, type ScopeConnectionChoice, type ConnectionChoiceOptions } from './connection-choice.js';
export { readConnectionShares, shareConnectionScope, sharedWithScope, unshareConnectionScope } from './connection-shares.js';
export type { ConnectionAccountFromProbe, ConnectionCandidateContext, ConnectionCandidatePrepare, ConnectionCandidatePreparer, ConnectionCandidateProbe, OutsideConnectorReleaseOf, TypedHostDoor, VerticalConnectorDeclarationOf } from './connection-relay.js';
export {
  signConnectState,
  verifyConnectState,
  connectStateKeyProblem,
  connectStateKeysOf,
  ConnectStateError,
  CONNECT_STATE_KEY_NAME,
  CONNECT_STATE_KEY_MIN_LENGTH,
} from './connect-state.js';
export type { ConnectStateClaim, ConnectStateKeys } from './connect-state.js';
export type { RetirePlan, RetirePlanMember } from './retire-plan.js';
export { copyRefusalOf, FORK_DELETE_COPY_DAYS, type CopyRefusal } from './copy-refusal.js';
export { connectorReconnectRequest, mintConnectorReconnect } from './connector-oauth-reconnect.js';
export { relayConnectUrl, mintConnectRound, ConnectUrlRelayError } from './connect-url.js';
export type { ConnectFlowSpec, ConnectRoundInput, ConnectUrlRelayOptions } from './connect-url.js';
// K-58 step 6 (#3374): a consent round asked for by writing, redeemed on the platform's own page.
export { redeemConnectRequest, connectRequestDrainHandler, connectRequestExpiry } from './connect-request.js';
export {
  openConnectCredentialForm,
  submitConnectCredentialForm,
  connectCredentialDrainHandler,
  connectCredentialExpiry,
} from './connect-credential.js';
export type {
  ConnectCredentialAnswer,
  ConnectCredentialDeps,
  ConnectCredentialFirstUploadQuestion,
  ConnectCredentialStored,
  ConnectCredentialUploadQuestion,
} from './connect-credential.js';
export {
  CONNECT_CREDENTIAL_ACTION_FIELD,
  CONNECT_CREDENTIAL_BOUND_FIELD,
  CONNECT_CREDENTIAL_FIRST_UPLOAD_FIELD,
  CONNECT_CREDENTIAL_UPLOAD_FIELD,
  CONNECT_CREDENTIAL_WITHDRAW_UPLOAD,
} from './connect-credential.js';
export {
  adoptSourceUploadPending,
  withdrawSourceUploadPending,
  writeSourceUploadPending,
  type SourceUploadAdoption,
  type SourceUploadWithdrawal,
} from './source-upload-pending.js';
export { GENERATION_UNREADABLE, raiseCredentialGeneration } from './credential-generation.js';
// #4315: a person's upload choice for a scope's bound folder, asked for by writing, made on the platform's page.
export type { ConnectRequestAnswer, ConnectRequestClient, ConnectRequestRedeemDeps } from './connect-request.js';
// K-58 step 6 (#3374 (d)(1)): the relay writes, drained from the scope that asked for them.
export {
  relayWriteIntentHandlers,
  MAX_RELAY_INTENT_ATTEMPTS,
  RELAY_INTENT_RETRY_BASE_MS,
  RELAY_INTENT_RETRY_MAX_MS,
} from './relay-intents.js';
export type { RelayWriteIntentDeps } from './relay-intents.js';
export {
  relayConnectLinkMint,
  relayConnectLinkList,
  relayConnectLinkRevoke,
  connectLinkViewOf,
  mintConnectLinkUrl,
  connectLinkUrlOf,
} from './connect-links.js';
export type { ConnectLinkMintInput } from './connect-links.js';
// K-58 step 6 (#3374 (b)): a mailed connect link a vertical asks for by writing; the platform mints and mails it.
export {
  connectLinkSendHandler,
  connectLinkMail,
  CONNECT_LINK_SEND_RETRY_BASE_MS,
  CONNECT_LINK_SEND_RETRY_MAX_MS,
  MAX_CONNECT_LINK_SEND_ATTEMPTS,
} from './connect-link-intent.js';
export type { ConnectLinkSendDeps } from './connect-link-intent.js';
export {
  reconcileConnectionGrants,
  type ConnectionGrantReconcileDeps,
  type ConnectionGrantReconcileReport,
} from './connection-grants.js';
export { mintPushToken, verifyPushToken, pushTokenBuilderAuth, pushActorFor } from './push-token.js';
export { mintTenantToken, verifyTenantToken, tenantTokenAuth } from './tenant-token.js';
export { mintBuildToken, verifyBuildToken, buildTokenAuth, BUILD_TOKEN_TTL_MS, type BuildGrant } from './build-token.js';
export { mintScopeBuilderToken, verifyScopeBuilderToken, scopeBuilderTokenAuth, type ScopeBuilderGrant } from './scope-builder-token.js';
export { reapedWorkspaceOf, scopeBuildRefusal } from './scope-build.js';
export type {
  PlatformActorAuth,
  StaffIdentity,
  StaffSessionReader,
  StaffActorResolver,
  BuilderIdentity,
  ScopeBuilderBound,
  BuilderPerson,
  BuilderAuth,
  TenantServiceIdentity,
  TenantServiceAuth,
  Principal,
} from './auth.js';
// The console's staff surface (#971). Browser-safe, so it is ALSO a subpath of its own
// (`./browser`): a bundler resolving the root entry would pull the whole server.
export * from './browser.js';
export {
  VerticalClient,
  AUDITED_CALL_DEADLINE_MS,
  FACET_ROLLBACK_DEADLINE_MS,
  COPY_MAX_BYTES,
  STREAMED_ATTACHMENT_UNVERIFIED,
  StreamedUploadMismatch,
  isRouteMiss,
  isScopeNotHeld,
  notHeldIsBenign,
  isScopeUnknown,
} from './vertical-client.js';
export { enforcesOf, type ConfigureAnswer } from './configure-answer.js';
export { platformSignedFetch, type ClientScope, type PlatformWireSettings } from './platform-wire.js';
export {
  advanceCopyJob,
  copyJobId,
  copyJobThrewRetryMs,
  memoryCopyJobs,
  newCopyJob,
  COPY_JOB_MAX_FAULTS,
  COPY_JOB_MAX_MS,
  COPY_JOB_STEP_MS,
  type CopyJobDeps,
  type CopyJobRecord,
  type CopyJobs,
  type CopyJobSpec,
  type CopyJobStatus,
} from './copy-job.js';
export {
  advanceStoreMoveJob,
  isStoreMoveJob,
  memoryStoreMoveJobs,
  storeMoveJobId,
  type StoreMoveJobDeps,
  type StoreMoveJobRecord,
  type StoreMoveJobs,
  type StoreMoveJobSpec,
} from './store-move-job.js';
export { problemReasonOf, sweepScopeAttachments, type AttachmentSweepReach } from './attachment-sweep.js';
export {
  ARCHIVE_SCRIPTS_READ_PER_APP, ARCHIVE_SCRIPT_APPS_PER_PASS, ARCHIVE_SCRIPT_DELETES_PER_PASS, ARCHIVE_SCRIPT_GRACE_DAYS, ARCHIVE_SCRIPT_KEEP_PROMOTED, ARCHIVE_SCRIPT_PASS_SUBREQUESTS, ARCHIVE_SCRIPT_RETRY_DAYS,
  archiveScriptDeleteRefusal, archiveScriptHoldsOf, bundlePrunedRefusal, pruneArchiveScripts, recentlyPromotedVersions,
  type ArchiveScriptHolds, type ArchiveScriptPass,
} from './archive-script-retention.js';
export {
  STORE_SCRIPT_RETENTION_HOLD_MS,
  STORE_SCRIPT_RETENTION_PER_PASS,
  STORE_SCRIPT_RETENTION_SETTING,
  pruneStoreScripts,
  storeScriptDeleteRefusal,
  storeScriptHold,
  storeScriptHoldsOf,
  storeScriptOwner,
  storeScriptRetentionMode,
  type StoreScriptHolds,
  type StoreScriptPass,
  type StoreScriptRetentionMode,
} from './store-script-retention.js';
export {
  DELETED_APP_COPY_PAGE, UNRECORDED_SERVING_SCRIPT_REASON, UnrecordedServingScript,
  deleteDeletedAppScripts, deletedAppBefore, deletedAppScriptDeleteRefusal, isMigrationTagRefusal, isSlugServingScript, registeredAppScripts,
  type DeletedAppBefore, type DeletedAppScriptHolds, type DeletedAppScripts,
} from './deleted-app-scripts.js';
export { PRUNED_MARKS_MAX, type ListNamespaceScriptsFn, type PrunedMarksResult, type PrunedMarksUndoResult } from './pruned-marks.js';
export {
  CATALOG_SCRIPT_FRESH_DAYS, catalogScriptsOnDay, createCatalogScriptReader, readCatalogScripts, type CatalogScripts,
} from './catalog-scripts.js';
export {
  assertNoUnreachableScopeCopies, claimScopeScriptReap, drainScopeScriptCopies, openRoutedStore, reapSignInRecords, releaseReconciledCopy, retryScopeScriptCopy, retryScopeScriptCopies, reapScopeScriptCopies,
  settleExpiredScopeScriptCopies, STALE_ROUTE_MS, sweepScopeScriptCopies, type ScopeCopyObserver, type ScopeCopyOutcome,
} from './scope-copy-cleanup.js';
export { MOVE_SEAL_TIMES, type MoveSealTimes } from './scope-move-seal.js';
export { scopeDeployment, versionReachedAt } from './scope-deployment.js';
// #1705 PR 2: the cross-vertical phase's reach for a control plane whose scopes live elsewhere.
export { hostedCrossVerticalReach } from './cross-vertical.js';
// A preview's own sign-in client (#1704): the create's wiring, and the reap's half the
// platform sweep also runs when it garbage-collects an expired preview.
export { retireAllPreviewClients, retireClientsOfReapedScope, tenantIssuers, wirePreviewAuth } from './preview-auth.js';
export type { PersonaIssuerSeam } from './persona-issuer.js';
export type { PreviewAuthDeps, WirePreviewAuthInput } from './preview-auth.js';
export type { ScopeDeployment, ScopeDeploymentLadder, ScopeDeploymentVia } from './scope-deployment.js';
// #2995: a parent's children, reaped before it by every path that reaps it.
export { childrenFirst, unreapedChildrenOf } from './child-scopes.js';
// A platform request pending long past what its kind waits for: filed once per scope and kind.
export {
  fileStaleIntents,
  shownIntentKind,
  staleIntentAfterMs,
  staleIntentOperation,
  STALE_INTENT_AFTER_MS,
  STALE_INTENT_AFTER_MS_BY_KIND,
  STALE_INTENT_KIND_CHARS,
  STALE_INTENT_MARGIN_MS,
  type StaleIntentsFiled,
} from './stale-intents.js';
// K-69 (#3540): the intent drain's net, noted in the tenant due index, and the pass's comparison with it.
export {
  INTENT_DRAIN_NET_NAMED,
  INTENT_DRAIN_NET_SETTING,
  intentDrainNetCompare,
  intentDrainNetOf,
  intentDrainNetOn,
  intentDrainNetSelects,
  noteScopeDue,
  SCOPE_DUE_NOTED_KEY,
  SCOPE_DUE_NOTE_TIMEOUT_MS,
  SCOPE_DUE_UNSETTLEABLE_AT,
  scopeDueLate,
  scopeDueOf,
  scopeScriptKey,
  unreachedRowFate,
  walkedWakeOf,
  type IntentDrainNet,
  type IntentDrainNetComparison,
  type IntentDrainNetMissed,
  type IntentDrainNetMissedWhy,
  type ScopeDue,
  type ScopeDueIndex,
  type ScopeDueRef,
  type ScopeDueRow,
  type ScopeDueStore,
  type ScopeDueWalked,
} from './intent-drain-net.js';
export {
  drainScopePlatformRequests,
  // D-88: the platform requests a team's allowance pause holds, and the pause one drain reads.
  allowancePauseHolds,
  drainAllowancePause,
  MAX_PLATFORM_REQUEST_ATTEMPTS,
  WITHHELD_REFILE_MS,
  provisionSiblingScope,
  provisionSiblingHandler,
  provisionChildScope,
  provisionChildHandler,
  archiveScopeHandler,
  peerInvokeHandler,
  runIntentStep,
  type IntentStep,
  type IntentStepWhere,
  type StaleIntentKind,
  ENVIRONMENT_PEER_UNPAIRED,
  type EnvironmentPeerCallOutcome,
  provisionTenantHandler,
  setEntitlementsHandler,
  modelUsageHandler,
  sweepRunsHandler,
  connectorDispatchHandler,
  ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL,
  type ConnectorDispatchDeps,
  type ManagedTenantDeps,
  type PlatformDrainOptions,
  type DrainBackgroundPause,
  type ArchiveScopeDeps,
  type PlatformRequestHandler,
  type PlatformDrainContext,
  type PlatformRequestContext,
  type PlatformRequestOutcome,
  type PlatformDrainReport,
  type PeerInvokeDeps,
  type ProvisionSiblingDeps,
  type ProvisionSiblingInput,
  type ProvisionChildInput,
  type ProvisionSiblingResult,
} from './platform-drain.js';
export { brokerPeerDelivery, type BrokerPeerDeliveryDeps } from './broker-peer-delivery.js';
export { setPaymentStandingHandler, type PaymentStandingDeps } from './payment-standing.js';
export { gateAllowanceCache, GATE_ALLOWANCE_TTL_MS, type GateAllowanceCache } from './billing-allowance.js';
export { wireCountsCache, WIRE_COUNTS_TTL_MS, type WireCountsCache } from './wire-down-channel.js';
export { billingCardTarget, centsDown, type BillingCardDoors, type BillingCardOptions, type BillingCardTarget } from './billing-card.js';
export {
  pauseManagedSignIn,
  removeManagedSignIn,
  unlistManagedTenant,
  ManagedSignInIncomplete,
  type ManagedSignInDeps,
  type ManagedSignInOutcome,
} from './managed-sign-in.js';
export { studioSignInFor, STUDIO_SIGN_IN_ANCESTORS_MAX, type StudioSignIn, type StudioSignInDeps } from './studio-sign-in.js';
export { mayHoldMachineClient, pauseAppMachineClient, removeAppMachineClient, settleAppMachineClient, settleMachineClientsAfterPromote, type AppMachineClientDeps, type PromotedMachineClient } from './app-machine-client.js';
export { studioInstallFor, type StudioInstallAnswer, type StudioInstallDeps } from './studio-install.js';
export { studioBuilderAnswerFor, type StudioBuilderAnswer, type StudioBuilderDeps, type StudioBuilderRefusal } from './studio-builder.js';
export { reconcileEnvironmentOwnScope } from './environment-own-reconcile.js';
export { environmentPeerCap, installPeerCap, namedEnvironmentOf, reconcileEnvironmentScope } from './environment-reconcile.js';
export type { EnvironmentReconcileDeps, EnvironmentScopeReconcileDeps } from './environment-reconcile.js';
export type { EnvironmentOwnReconcileDeps, EnvironmentOwnReconcileResult, EnvironmentOwnReconcileSkip } from './environment-own-reconcile.js';
export { MOVED_RECONCILE_MS } from './moved-scope-reconcile.js';
export { CONNECTION_REVOCATIONS_MAX, reconcileOutcomeOf, reconcilePayloadFor, reconcileThenReassert, resendConnectionRevocations, reviewedEntityGrants, switchCarryFor, type SwitchCarry } from './reconcile.js';
export type { ReconcilePayload, ReconcileGatherAdmin } from './reconcile.js';
// K-69: the on-wake provision reconcile's handler, and the progress count staff read.
export {
  provisionReconcileHandler,
  reconcileOnWakeEnabled,
  reconcileWakeOnlyOf,
  runOwnedReconcile,
  RECONCILE_ALARM_ACTOR,
  RECONCILE_ON_WAKE_ACTOR,
  PLATFORM_SWEEP_ACTOR,
  type InstallReconcileDeps,
  type OwnedReconcileDeps,
  type ProvisionReconcileIntentDeps,
} from './provision-reconcile-intent.js';
export { readScopeVisits, SCOPE_VISIT_LATE_HOURS, SCOPE_VISITS_NAMED, type ScopeVisitLateWhy, type ScopeVisitsReading } from './scope-visits.js';
export { oldSpellingRefusal, oldSpellingWarning, readOldSpellings, type OldSpellingsReading } from './old-spellings.js';
export { readReconcileParity, readReconcileProgress } from './reconcile-progress.js';
export {
  RECONCILE_WARMUP_BATCH,
  RECONCILE_WARMUP_GAP_MS,
  reconcileWarmupEnabled,
  reconcileWarmupPlan,
  type ReconcileWarmupPlan,
  type ReconcileWarmupTarget,
} from './reconcile-warmup.js';
export {
  tenantDueEvidenceRange,
  tenantDueObjectsOf,
  TENANT_DUE_EVIDENCE_MAX_DAYS,
  TENANT_DUE_OBJECTS_MAX,
  type TenantDueEvidenceQuery,
  type TenantDueEvidenceReader,
  type TenantDueEvidenceReading,
  type DirectoryArmedWorkReader,
  type DirectoryArmedWorkReading,
  type TenantDueObjectReading,
  type TenantDueObjectsReader,
} from './tenant-due-evidence.js';
export { attributeFailure, ConnectorCallFailed, terminalFailureNote } from './failure-attribution.js';
export { oncePerIntent, type ClaimIntent, type IntentClaim } from './once-per-intent.js';
export {
  sendEmailHandler,
  sendFailureStatus,
  retryAfterSecondsOf,
  MAX_EMAIL_SEND_ATTEMPTS,
  EMAIL_RETRY_BASE_MS,
  EMAIL_RETRY_MAX_MS,
  EMAIL_QUOTA_WAIT_MS,
  EMAIL_QUOTA_WAIT_ROOM,
  ENVIRONMENT_OWN_MAIL_UNWIRED,
  ENVIRONMENT_PLATFORM_MAIL_REFUSAL,
  type EmailSent,
  type SendEmailDeps,
} from './email-intent.js';
export {
  deliverLogoutHandler,
  LOGOUT_DELIVERY_TIMEOUT_MS,
  LOGOUT_PASS_BUDGET_MS,
  LOGOUT_RETRY_BASE_MS,
  LOGOUT_RETRY_MAX_MS,
  type DeliverLogoutDeps,
} from './logout-intent.js';
// #1978: moved here from the kernel — the drain is its only reader.
export {
  isTerminalDispatchFailure,
  isTerminalProviderError,
  scopeMoveRefusalOf,
  providerErrorStatus,
  RETRYABLE_CLIENT_STATUSES,
} from './provider-error.js';
export type {
  VerticalClientOptions,
  ProvisionInstanceInput,
  ProvisionedInstance,
  ConfigureInstanceInput,
} from './vertical-client.js';
export {
  callPlatformScopeStore,
  callPlatformScopeStoreAt,
  platformScopeStoresFor,
  runningVersionStoresOf,
  scopeStoresOf,
  unrouteScope,
  unreachablePlatformScopeStores,
  type PlatformScopeStoreDispatch,
  type PlatformScopeStores,
  type DeclaredScopeStore,
  declaredStoresOf,
} from './platform-scope-stores.js';
export { dependentsOf, erasePersonAtScope, OWN_DATA_AFTER_DOOR, ownDataOfReceipt } from './dependent-people.js';
export { installPreflightOf, namedAppsOf, LIVE_INSTALL_STATUSES, type InstallPreflight, type InstalledAs, type NamedApp, type NamedVia } from './install-preflight.js';
export {
  contractBindingTargets,
  hostUsesBoundBy,
  offeredHostsOf,
  oneInstallChoice,
  refusalText,
  type ContractBindingAnswer,
  type ContractBindingChoice,
  type ContractBindingDecision,
  type ContractBindingPlan,
  type ContractBindingRefusal,
  type StandingBinding,
  type ContractBindingTarget,
  type HostUse,
  type HostUseRef,
  type InstallChoice,
  type PeopleChoice,
  type PlannedUse,
  type UseCandidate,
} from './contract-binding.js';
export { installReviewOf, installReviewFactsOf, installReviewDigest, INSTALL_REVIEW_TAG, type InstallReview, type InstallReviewFacts } from './install-review.js';
export {
  assertSandboxContract,
  deployManifest,
  deploymentRefFor,
  majorServingRefFor,
  stableDeploymentRefFor,
  nextMigrationTag,
  DeployUploadError,
  upstreamStatusOf,
} from './deploy.js';
export type {
  DeleteVerticalScriptFn,
  DeployVerticalFn,
  FetchVerticalAssetFn,
  FetchVerticalModulesFn,
  RecoverAssetContentFn,
  VerticalBundle,
  DeclaredBinding,
  DeployManifest,
} from './deploy.js';
export {
  extractedMigrationsDigest,
  extractedMigrationsProblem,
  loaderMigrationExtractor,
  MigrationExtractionError,
  MigrationLoaderUnavailable,
  readExtraction,
  type ExtractMigrationsFn,
  type MigrationLoader,
} from './migration-extract.js';
// #3612: a listed release is admitted on the bytes the control plane stores.
export {
  BUNDLE_NOT_ADMITTED_REASON,
  bundleAdmissionOutcome,
  bundleDigestOf,
  type BundleAdmissionOutcome,
} from './bundle-digest.js';
// #2614: an outside connector's release, stored and approved on the same digest.
export {
  OUTSIDE_CONNECTOR_APPROVAL_SCAN,
  OUTSIDE_CONNECTOR_DELIVERIES_OWED_REASON,
  OUTSIDE_CONNECTOR_HOLD_UNAVAILABLE_REASON,
  OUTSIDE_CONNECTOR_INCOMPATIBLE_REASON,
  OUTSIDE_CONNECTOR_ISOLATION_UNMET_REASON,
  OUTSIDE_CONNECTOR_NOT_APPROVED_REASON,
  OUTSIDE_CONNECTOR_ROLE_NOT_DECLARED_REASON,
  OUTSIDE_CONNECTOR_SELECTED_REASON,
  OUTSIDE_CONNECTOR_SELECTION_MOVED_REASON,
  OUTSIDE_CONNECTOR_START_EXPIRED_REASON,
  OUTSIDE_CONNECTOR_REVOKE_WAIT_MS,
  admitOutsideConnectorRelease,
  awaitOutsideConnectorStarts,
  approveOutsideConnectorRelease,
  callOutsideConnector,
  decodeOutsideConnectorRelease,
  liveOutsideConnectorApproval,
  outsideConnectorMoveProblems,
  outsideConnectorReleaseKey,
  outsideConnectorReleaseOf,
  readOutsideConnectorRelease,
  revokeOutsideConnectorRelease,
  selectOutsideConnectorRelease,
  storeOutsideConnectorRelease,
  type OutsideConnectorApproval,
  type OutsideConnectorRelease,
  type OutsideConnectorReleaseBytes,
  type OutsideConnectorTransport,
} from './outside-connectors.js';
// #2614 (RFC Q1): where an approved release runs, a script of its own per digest behind the relay.
export {
  OUTSIDE_CONNECTOR_COMPATIBILITY_DATE,
  OUTSIDE_CONNECTOR_NOT_DEPLOYED_REASON,
  OUTSIDE_CONNECTOR_START_MODULE,
  createOutsideConnectorScriptUploader,
  outsideConnectorStartModule,
  outsideConnectorScriptMetadata,
  outsideConnectorWorkerTransport,
  type OutsideConnectorNamespace,
  type OutsideConnectorScriptUploader,
  type OutsideConnectorScriptUploaderOptions,
} from './outside-connector-worker.js';
// #2614 (RFC §3): a routed event delivered to the release its connection selects, stamped on the delivery.
export {
  outsideConnectorDeliveryKey,
  outsideConnectorDispatchHandler,
  type OutsideConnectorDispatchDeps,
} from './outside-connector-dispatch.js';
// #2614 (RFC §3, §5): an outside connection bound and polled by the release it runs.
export {
  bindOutsideConnectorScope,
  outsideConnectorBinder,
  outsideConnectorBindings,
  outsideConnectorSweeper,
  unbindOutside,
  type OutsideBindTarget,
  type OutsideConnectorRunDeps,
} from './outside-connector-bindings.js';
export { createWfpUploader, createWfpModulesFetcher, createWfpBindingsPatcher, StoreAttachRefused, STORE_ATTACH_PROPS_UNREAD, createWfpScriptBindingsReader, createWfpScriptDeleter, restorePassBoxApplication } from './wfp.js';
export type { ReadScriptBindingsFn } from './uncarried-state.js';
export { brokerSafeDeleter } from './broker-script-hold.js';
export { AE_DATASET_NAME, brokerDatasetReadiness, controlPlaneDatasetsTaken, type BrokerDatasetReadiness } from './broker-dataset.js';
export {
  BROKER_DELIVERY_STREAM_SCHEMA_ID,
  brokerDeliveryLakeApps,
  brokerDeliveryLakeReadiness,
  PIPELINE_STREAM_ID,
  type BrokerDeliveryLakeReadiness,
} from './broker-delivery-lake.js';
export { STORE_CALL_PERSON_SETTING, storeCallPersonApps } from './store-call-person.js';
export { READ_SIGNALS_OFF, READ_SIGNALS_SETTING, readSignalsApps } from './read-signals-setting.js';
export { EXECUTOR_FIRST_DUE_SETTING, SWEEP_NET_SETTING, executorFirstDueApps, sweepNetApps, type SweepNetSelection } from './alarm-net-settings.js';
export { SCOPE_END_FORM_SETTING, scopeEndFormApps } from './scope-end-form.js';
export { SCOPE_FACET_MOVE_SETTING, scopeFacetMoveApps } from './scope-facet-move-setting.js';
export { BROKER_FACETS_SETTING, facetApps, SCOPE_FACETS_SETTING, selectsApp } from './scope-facets-setting.js';
export { readFacetUsage, type FacetUsageAdmin } from './facet-usage.js';
export { FACET_EGRESS_SETTING, facetEgressApps } from './facet-egress-setting.js';
export {
  SUPERVISOR_SIGNED_PATH_NAMES,
  SUPERVISOR_SIGNED_PATHS,
  supervisorSignedApps,
  supervisorSignedEnvironmentOf,
  supervisorSignedHeld,
  supervisorSignedRefusal,
  type SupervisorSignedApps,
  type SupervisorSignedPath,
} from './supervisor-signed-setting.js';
export type { AppSelection } from './app-selection.js';
export { teamsNamed, type PublishPerson, type TeamSelection } from './publish-approval.js';
export {
  LAKE_CUTOFF_SKEW_MS,
  LAKE_PASS_NET_NAMED,
  LAKE_PASS_NET_COMPARE_DAYS,
  LAKE_PASS_NET_COMPARED_SINCE_SETTING,
  LAKE_PASS_NET_SETTING,
  LakePassNetTally,
  lakePassNetOf,
  lakePassNetSelects,
  lakePassWouldSkip,
  lakePruneDifference,
  type LakePassNet,
  type LakeBehindVisit,
  type LakePassNetVisit,
  type LakePruneDifference,
} from './lake-pass-net.js';
export {
  SNAPSHOT_STORE_JOBS_SETTING,
  snapshotStoreJobAdmission,
  snapshotStoreJobAdmits,
  snapshotStoreJobStarts,
  type SnapshotStoreJobAdmission,
} from './snapshot-store-jobs.js';
export { createWfpWireSettingsApi, type WireSettingsApi } from './wire-settings.js';
export {
  approvalFactsOf,
  createScopeStoreEnsurer,
  createStoreCanaryEnsurer,
  liveApprovalOf,
  readStoreScriptSettings,
  STORE_BUILD_VAR,
  STORE_RELEASE_VAR,
  storePlatformFingerprint,
  type StoreDriverApprovals,
} from './store-script.js';
export {
  STORE_REBUILD_PASS_SUBREQUESTS,
  runStoreFleetRebuild,
  storeRebuildBudget,
  storeRebuildStatus,
  type StoreDriverRebuildPass,
} from './store-rebuild.js';
export {
  ROLLOUT_WALKS_PER_REQUEST,
  ROLLOUT_HOLD_TTL_MS,
  ROLLOUT_VERTICALS_PER_REQUEST,
  canaryObjectName,
  canaryStoreRelease,
  approveStoredDriverRelease,
  decodeStoreDriverRelease,
  findStoreDriverDeployAttestation,
  readStoreDriverApprovals,
  runStoreDriverRollout,
  STORE_DEPLOY_ATTESTATION_SCAN,
  storeDriverDeployVerdict,
  storeDriverRegistrationDigest,
  runStoreDriverRevoke,
  storeDriverRelease,
  storeReleaseKey,
  storedReleaseLoader,
  type CanaryCall,
  type StoreDriverDeployAttestation,
  type StoreDriverDeployVerdict,
  type StoreDriverRolloutDeps,
  type StoreDriverRolloutResult,
  type StoreDriverRevokeResult,
  type StoreReleaseBytes,
} from './store-releases.js';
export type { ScopeStoreEnsurerOptions, StoreCanaryEnsured, StoreCanaryTarget, StoreDriverReleaseArtifact } from './store-script.js';
export {
  withPlatformEntry,
  platformEntrySkipReason,
  hasSweeper,
  platformSelfVisitDecision,
  platformSweeperDecision,
  platformBrokerDecision,
  platformBrokerSweepHandOffDecision,
  platformLakePruneAskDecision,
  platformKernelScopeDecision,
  kernelScopeRunning,
  kernelFreeMoveRefusal,
  versionsNotKnownKernelFree,
  platformLakePruneHandOffDecision,
  platformLakePruneJudgedDecision,
  platformHostDecision,
  type PlatformHostSupply,
  TEXT_MODULE,
  PLATFORM_BROKER_MODULE,
  PLATFORM_ENTRY_MODULE,
  PLATFORM_SWEEPER_MODULE,
} from './platform-entry.js';
// What the uploader reads out of a bundle's text: exported for a vertical's own suite to hold its real bundle to.
export { wireNonceStoreOf, wireUpCallsOf } from './wire-upload.js';
export { PASS_RUNTIME_IMAGES, passRuntimeImagesIn } from './pass-runtimes.js';
export {
  withStoreEntry,
  withPythonStoreEntry,
  withSupervisedStoreEntry,
  STORE_ISOLATION_BINDING,
  STORE_ISOLATION_LOADED,
  STORE_LOADER_BINDING,
  STORE_SUPERVISED_KEY,
  STORE_SUPERVISOR_COMPATIBILITY_DATE,
  STORE_SUPERVISOR_MODULE,
  type StoreDriverReleaseCode,
  type SupervisedStoreScript,
  STORE_ENTRY_MODULE,
  STORE_ENTRY_PYTHON_MODULE,
  STORE_ENTRY_PYTHON_SOURCE,
  STORE_ENTRY_PYTHON_VERIFIER_SOURCE,
  STORE_OBJECT_CLASS,
  STORE_RESERVED_MODULES,
  STORE_VERIFIER_MODULE,
} from './store-entry.js';
export type { StoreEntryOptions, PythonStoreDriverRelease, PythonStoreScript } from './store-entry.js';
export type {
  WfpUploaderOptions,
  PatchScriptBindingsFn,
  ScriptBindingSpec,
  D1BindingSpec,
  R2BindingSpec,
} from './wfp.js';
export {
  blobStoreBindings,
  collectBlobStoreHandles,
  collectTenantStoreHandles,
  tenantStoreBindings,
} from './tenant-stores.js';
export {
  ASSISTANT_MAX_READS,
  ASSISTANT_MAX_STEPS,
  ASSISTANT_READS,
  ASSISTANT_TIMEOUT_MS,
  type AssistantReadName,
  type AssistantTool,
  type AssistantUsage,
  type StaffAssistant,
  type StaffAssistantRun,
} from './assistant.js';
export {
  auditedChange,
  settleUnrecordedOutcomes,
  supersededUnknowns,
  withAuditedOutcomes,
  OUTCOME_CONFLICT_LOG,
  MALFORMED_OPERATION_ID_LOG,
  SETTLE_GRACE_MS,
  UNRECORDED_OUTCOME_LOG,
} from './audited-change.js';
export { UNDER_MARK_MS } from './sign-in-record.js';
export type { AuditedChange, AuditedChangeSpec, AuditedRow, SettleAdmin, SettleOptions, SettleResult } from './audited-change.js';
export {
  createCustomHostnameProvisioner,
  mapCfStatus,
  extractRecords,
  reconcilePendingHostnames,
  hostnameIssuanceStep,
  stepHostnameIssuance,
  runHostnameIssuance,
  platformHostnameHealOwed,
  healPlatformHostname,
  runPlatformHostnameHeal,
  HOSTNAME_ISSUANCE_FIRST_LOOK_MS,
  HOSTNAME_ISSUANCE_POLL_MS,
  isCustomHostname,
  validateBindableHostname,
} from './custom-hostnames.js';
export {
  isSocialRelayVertical,
  reconcileScopeSocialRelay,
  reconcileSocialRelay,
  relayClientRef,
  relayHostnames,
  relayRedirectUris,
  selfReconcileSocialRelay,
  DELIVERY_SUPERSEDED,
  ROTATED_MEANWHILE,
  ROTATION_IN_PROGRESS,
  SELF_ROTATION_REFUSED,
} from './social-relay.js';
export type { ScopeReconcileDeps, SocialRelayOptions, SocialRelayOutcome } from './social-relay.js';
export type {
  CustomHostnameProvisioner,
  CustomHostnameProvisionerOptions,
  CustomHostnameIssuance,
  HostnameIssuanceDeps,
  PlatformHostnameHealDeps,
  ReconcileHostnamesResult,
} from './custom-hostnames.js';
export type {
  ObservabilityReader,
  ServiceMetricsRow,
  RecentLogEvent,
  RecentLogs,
  LogsEmptyReason,
  TenantMetricsBucket,
  ConnectorCallsBucket,
  PublicReadRow,
  ScopeWorkDay,
  RequestFacetKey,
  RequestWhere,
  TenantRequestScope,
  RequestLevelCounts,
  RequestVolume,
  RequestVolumeBucket,
  RequestFacets,
  RequestFacetValue,
  RequestRecord,
  RequestTransition,
  OutboundCall,
  InvocationKind,
  LogPattern,
  LogPatterns,
  LogPatternLevel,
  LineFacetKey,
  LineWhere,
  TenantLineScope,
  LineVolume,
  LineVolumeBucket,
  LineFacets,
} from './observability.js';
export {
  TENANT_SERIES_SCOPE_CAP,
  TENANT_METRICS_LIMIT,
  PUBLIC_READ_ROWS_MAX,
  REQUEST_FACET_KEYS,
  LINE_FACET_KEYS,
  REQUEST_FACET_TOP,
  facetTop,
  REQUEST_SEARCH_MAX,
  REQUEST_SEARCH_NOT_COUNTED,
  LOG_PATTERN_TOP,
  LOGS_INCOMPLETE_HEADER,
  LOGS_UNPLACED_HEADER,
  LOGS_EMPTY_REASON_HEADER,
  INVOCATION_KINDS,
  invocationKindOf,
  outboundCallsOf,
} from './observability.js';
export {
  STORAGE_PAGE_DEFAULT,
  STORAGE_PAGE_MAX,
  STORAGE_READ_CONCURRENCY,
  readStoragePage,
} from './storage-meter.js';
export type { StoragePageInput, StorageScope } from './storage-meter.js';
export type { PlatformRetention, PlatformRuntime } from './platform-runtime.js';
export type { EnvironmentNamespace } from './environment-services.js';
export { createCfDoNamespaceReader, namespacesForScript } from './do-namespaces.js';
export type { DoNamespaceReader, DoNamespaceRecord, CfDoNamespaceOptions } from './do-namespaces.js';
export {
  createCfObservabilityReader,
  createCloudflareUsageDayReader,
  createRouterRequestDayReader,
  listDispatchScripts,
  listAllDispatchScripts,
  COST_USAGE_PAGE,
  REQUEST_ROLLUP_ROW_LIMIT,
} from './cf-observability.js';
export {
  createCfModelCostReader,
  reconcileModelDay,
  reconcileModelDays,
  runModelReconciliationPass,
  MODEL_RECONCILE_OPERATION,
  MODEL_BACKSTOP_OPERATION,
  PLATFORM_MODEL_VERTICALS,
  isPlatformModelCaller,
  modelBackstopAt,
  modelBackstopRequestId,
  type ModelBackstop,
  type CfModelCostReaderOptions,
  type GatewayModelGroup,
  type ModelCostDay,
  type ModelCostReader,
  type ModelReconcilePassReport,
  type WorkersAiGroup,
} from './model-reconcile.js';
export { MODEL_RECONCILIATION_MAX_DAYS, MOVE_RETRY_WAITS_MS, MOVE_WAITS_CAP_MS, costAnomaliesOf } from './api.js';
// #1923: the one sanctioned reading of a line's `outputFields` — tenant- and app-scoped, aggregate only.
export { tallyFieldCoverage, FIELD_COVERAGE_OPERATIONS_MAX } from './field-coverage-tally.js';
export type { FieldCoverageTally, FieldCoverageScope, OperationFieldCoverage, FieldCoverageCount } from './field-coverage-tally.js';
// #1877: the aggregate seam under ObservabilityReader, and the store its cache keeps
// closed blocks in (a Durable Object's SQL in production).
export { cachedSource, memoryCubeStore, grainFor, blockMsFor, CLOSE_LAG_MS, EGRESS_CUBE_SHAPE } from './aggregate-source.js';
export type { AggregateSource, Cube, CubeQuery, CubeStore, StoredBlock, RequestCubeRow, PatternCubeRow, EgressCubeRow } from './aggregate-source.js';
export { aggregateReads } from './aggregate-reads.js';
export { sqlCubeStore, CUBE_RETENTION_MS } from './cube-store-sql.js';
export type { SqlExecLike } from './cube-store-sql.js';
export type { CfObservabilityOptions } from './cf-observability.js';
export type {
  ScopeBackup,
  ScopeBackupEntry,
  ScopeBackupStore,
  ScopeBackupWriter,
  ScopeDumpHeader,
  StoredScopeBackup,
  DirectoryBackup,
  DirectoryBackupStore,
  DirectoryBackupWriter,
  DirectoryCopyAttempt,
  DirectoryCopyPause,
  DirectoryCopyStage,
} from './backups.js';
export { DELETED_SCOPE_BACKUP_TTL_MS, removeScopeEndingBackups } from './backups.js';
export {
  createR2AccessLogSink,
  createR2BackupStore,
  createR2DirectoryBackupStore,
  // The `EventSink` seam's NDJSON shape (#1334). Written and tested since the seam
  // landed and NOT exported until now, which is why nothing could bind it: the drain
  // phase has been complete on both adapters and unreachable from any deployment.
  createR2EventSink,
  pruneAccessLogBatches,
  pruneEndedScopeBackups,
  pruneScopeBackups,
} from './r2-backups.js';
// The same seam's Pipelines shape — kernel-design §5.3's Cloudflare row for event
// transport. Which one a deployment binds is its choice; the drain never learns.
export { createPipelinesEventSink, type EventRowShape } from './pipelines-sink.js';
export { createPipelinesDirectoryLakeSink } from './directory-lake-sink.js';
export { adminArchiveLakeOf } from './directory-lake-census.js';
export { AdminArchiveReadRefused, readAdminArchive, type AdminArchiveReadResult, type AdminArchiveReadStatus } from './directory-lake-admin-archive.js';
export {
  DIRECTORY_LAKE_HISTORY_READ,
  DIRECTORY_LAKE_WINDOWED_ON_COPY,
  parseDirectoryLakeAdminWindow,
  parseDirectoryLakeRetention,
  type DirectoryLakeRetention,
  parseDirectoryLakeReads,
  prunableDirectoryDatasets,
  readAdminLogHistory,
  readWholeAdminLog,
  type DirectoryHistoryNotRead,
  type DirectoryLakeReads,
  type DirectoryLakeReadsSetting,
} from './directory-lake-reads.js';
// K-68 3f, B3: the fleet's connection list under `DIRECTORY_CONNECTION_LIST=compare`, one comparer per isolate.
export { FLEET_CONNECTIONS_COMPARE_DEFAULTS, fleetConnectionsComparer, type FleetConnectionsComparer } from './fleet-connections-compare.js';
// #1334 — the lake's query engine seam, and its R2 SQL row. The gateway that scopes every
// read to one tenant stays inside the API; a host only chooses the engine.
export type { LakeQueryEngine } from './lake-gateway.js';
export { createR2SqlEngine } from './r2-sql-engine.js';
export type { R2SqlEngineOptions } from './r2-sql-engine.js';
// #40 — the scheduled directory copy. Exported as a function the CP worker's cron calls,
// not as a route with a timer behind it: this package stays library-only, exactly as the
// platform-request drain does (the recurrence has to come from a deployment, #444).
export {
  backupDirectoryIfDue,
  DIRECTORY_COPY_PASS_BUDGET_MS,
  parseDirectoryCopyByReference,
  referenceFaults,
} from './directory-backup.js';
export type { DirectoryBackupOptions, DirectoryBackupResult } from './directory-backup.js';
// The masked-export generator (#1034). Exported because the property that matters most
// about it is one this package cannot assert on its own: that a pseudonymized dump still
// re-imports and still parses when a VERTICAL reads it back. That round trip needs the
// generator, an adapter and a vertical in one process, and the only place all three meet
// is a vertical's own suite — `demos/meridian/test/masked-round-trip.test.ts`.
export { maskDump, maskRecords, MASKED } from './mask.js';
export { createPseudonymizer, kindOf, kindUnder } from './pseudonymize.js';
export type { PiiKind, Pseudonymizer } from './pseudonymize.js';

// D-90: the read of which deployed apps make a synchronous call that is not a query.
export {
  addPeerCallCounts,
  peerCallFailureOf,
  peerCallParts,
  peerCallReport,
  peerCallVerdict,
  readPeerCallsInParts,
  PEER_CALL_PART_HOURS,
  PEER_CALL_PARTS_PER_REQUEST,
  PEER_CALL_READ_BUDGET_MS,
  PEER_CALL_READ_HOURS_MAX,
} from './peer-call-read.js';
export type { PeerCallFailureCause, PeerCallPart, PeerCallPartFailure, PeerCallPartsRead } from './peer-call-read.js';
export type { PeerCallCountRow, PeerCallCounts, PeerCallQueuedRow, PeerCallReport, PeerCallUnnamedRow, PeerCallVerdict } from './peer-call-read.js';
export { LOG_COUNT_NAMES, readLogCountsInParts } from './log-counts-read.js';
export type { LogCount, LogCountName, LogCountRead, LogCountRow, LogCountsPart, LogCountsRead, LogCountUnread } from './log-counts-read.js';
export { resolveObservabilityWindow, observabilityBucketMinutes } from './observability-window.js';
export type { ObservabilityWindow, ObservabilityWindowInput } from './observability-window.js';

// #2316: the binding options a provider takes — the staff door and the connector pass validate with it.
export { bindingChangeRefusal, bindingOptionsRefusal, connectionBindingOptions } from './connection-binding-options.js';
export {
  resolveVerticalConnectorTarget,
  verticalConnectorBinder,
  verticalConnectorDispatchHandler,
  verticalConnectorInspector,
  verticalConnectorReadsOf,
  verticalConnectorScopeSync,
  verticalConnectorSweeper,
  verticalConnectorPresigner,
  verticalConnectorProcessor,
  runVerticalConnectorWebhook,
  verticalConnectorUploader,
} from './vertical-connectors.js';
export type { VerticalConnectorDeps, VerticalConnectorReads, VerticalConnectorTarget, SourcePresignPrepared, SourcePresignSigned, SourceProcessPrepared, SourceUploadPrepared, WebhookRunReport } from './vertical-connectors.js';
// #4806: webhook ingress for an app-defined connector, verified by the platform before the app runs.
export { connectorWebhookAddress, connectorWebhookResponse, countWebhookFault, enterConnectorWebhook, readConnectorWebhookBody, receiveConnectorWebhook, verifyConnectorWebhook } from './connector-webhooks.js';
export type { ConnectorWebhookIngress, WebhookFaultCounter, WebhookVerdict } from './connector-webhooks.js';
export { failureFacts, type FailureFacts } from './failure-facts.js';
export { WebhookAdmission, WEBHOOK_ADMISSION_DEFAULTS } from './connector-webhook-admission.js';
export type { WebhookAdmissionOptions, WebhookPlace, WebhookTarget } from './connector-webhook-admission.js';
// #4315: a read link for one item at the customer's own storage.
export { redeemedSourceRead, relaySourceItemPresign, sourceReadRefusal, type RedeemedRead, type SourceItemPresignRelayOptions, type SourceInstallCap, type SourceReadRelayOptions } from './source-item-presign.js';
export { relaySourceItemProcess, type SourceItemProcessRelayOptions } from './source-item-process.js';
export {
  cleanUpExpiredSourceUploads,
  endSourceUploads,
  readSourceUploadRecord,
  relaySourceUpload,
  SOURCE_UPLOAD_END_ABORTS,
  SOURCE_UPLOAD_END_MS,
  SOURCE_UPLOAD_GONE_ATTEMPTS,
  sourceUploadRefusal,
  type SourceUploadCleanUp,
  type SourceUploadCleanUpDeps,
  type SourceUploadEnd,
  type SourceUploadEndDeps,
  type SourceUploadRelayOptions,
} from './source-upload-relay.js';
// #4315 §17: the platform signs an upload and makes its provider calls itself.
export {
  SOURCE_UPLOAD_S3_MAX_ANSWER_BYTES,
  SOURCE_UPLOAD_S3_TIMEOUT_MS,
  platformS3UploadCalls,
  type PlatformS3Options,
  type PlatformS3Target,
  type PlatformS3Step,
  type PlatformS3Use,
} from './source-upload-s3.js';
export { SOURCE_UPLOAD_LAST_FAILURE_KEY, readSourceUploadFailure, recordSourceUploadFailure, sourceUploadLastFailure, type SourceUploadLastFailure } from './source-upload-failure.js';
export { sendToTypedHost, type TypedHostAnswer, type TypedHostFetch, type TypedHostSender } from './typed-host-fetch.js';
export {
  connectionTakesUploads,
  listSourceBindingFolders,
  readSourceBindingMode,
  setSourceBindingMode,
  type SourceBindingModeOptions,
  type SourceBindingModeTarget,
} from './source-binding-mode.js';
export {
  checkSourceReadHeaders,
  runSourceHeaderCheck,
  sourceHeaderCheckFact,
  sourceReadHeadersAdmit,
  storedSourceHeaderCheck,
  sourceReadLinkHostOf,
  type SourceHeaderCheckDeps,
  type SourceHeaderCheckFetch,
} from './source-read-headers.js';
// #3377: the platform's half of a first-party connector keyed on an external account (WooCommerce, Shopify).
export {
  KEYED_SYNC_STATE,
  keyedBindings,
  keyedContractBinding,
  keyedDispatch,
  keyedInspection,
  keyedScopeState,
  keyedSweeper,
  openKeyedConnection,
  recordingFetch,
} from './keyed-connector-calls.js';
export type {
  CredentialGuard,
  CredentialGuardAt,
  KeyedBindTarget,
  KeyedBinding,
  KeyedBindings,
  KeyedCallIo,
  KeyedConnectionRow,
  KeyedConnectorSpec,
  KeyedScopeDoor,
  KeyedSelect,
  KeyedSweepResult,
} from './keyed-connector-calls.js';

export { gh, appJwt, installationToken, githubConfig, installUrl, GithubAppError, rateLimited, type GithubConfig } from './github-app.js';
export { SourceBuildInterrupted, sourceBuildService } from './source-builds.js';
export {
  builderSenderErasure,
  builderSenderErasureInput,
  builderTurnsService,
  type BuilderSenderErasure,
  type BuilderSenderErasureInput,
  type BuilderTurnsService,
} from './builder-turns.js';
export {
  backfillStudioRecords,
  keepStudioRemovedProject,
  studioAdmittedScopesFor,
  STUDIO_ADMITTED_SCOPES_MAX,
  studioRecordBackfillService,
  STUDIO_RECORD_BACKFILL_PAGE_MAX,
  STUDIO_RECORD_BACKFILL_SCOPES_MAX,
  type StudioRecordBackfillPage,
  type StudioRecordBackfillService,
} from './studio-record-backfill.js';
export { endTenantStudio, TENANT_STUDIO_RECHECK_MS, type TenantStudioEnd, type TenantStudioEndDeps, type TenantStudioRun } from './tenant-studio-end.js';
export { builderSandboxObjectsService, type BuilderSandboxObjectsService } from './builder-sandbox-objects.js';
// #3379: the platform's half of a vertical-defined connector, for a local run.
export { devConnectorPlatform, DEV_CONNECTOR_DEPLOYMENT } from './dev-connectors.js';
export type { DevConnectorNode, DevConnectorPlatform, DevConnectorPlatformOptions, DevConnectorSweep } from './dev-connectors.js';
// D-93 Q2: a platform connector in that run, against a recording or a mock.
export type { DevPlatformBindTarget, DevPlatformConnector, DevPlatformConnectors, DevPlatformIo } from './dev-platform-connectors.js';

// D-81 (#3640): the running versions whose connectors bind a secret to no host.
export { CREDENTIAL_UNBOUND_REASON, unboundConnectorVersions, unboundCredentialRefusal, unboundSecretFields, type UnboundConnectorReads } from './credential-binding-reads.js';

// Track D (#3476): the resolver credential injection in the fence asks, opening the caller's own connection.
export { resolveInjectedCredential, type CredentialResolverDeps } from './credential-resolver.js';
export {
  completeConnectorOAuthRound,
  refreshConnectorOAuth,
  startConnectorOAuthRound,
  connectorOAuthLapsed,
  CONNECTOR_OAUTH_LAPSED_REASON,
  type ConnectorOAuthCompleteDeps,
  type ConnectorOAuthFetch,
  type ConnectorOAuthPage,
  type ConnectorOAuthRefresh,
  type ConnectorOAuthRefreshDeps,
  type ConnectorOAuthRefusal,
  type ConnectorOAuthRoundDeps,
} from './connector-oauth.js';
export { CREDENTIAL_CANDIDATE_TTL_MS, openCredentialCandidate, sealCredentialCandidate, type CredentialCandidate } from './credential-candidate.js';

// #3377: one connection's worth of a host, for a first-party connector (Scrive, Planima's sweep-connection call, Fortnox's poll of one scope, Scrive's return path).
export {
  connectionBindingDoor,
  connectionStateOf,
  deliveryConnectionOf,
  firstPartyCheckout,
  firstPartyConnectionDoor,
  firstPartyPassReturnDoor,
  firstPartyReturnDoor,
  environmentOwnableConnectionDoor,
  landConnectionSweep,
  openFirstPartyConnection,
  registerFirstPartyConnector,
  sweepFirstPartyConnection,
  sweepFirstPartyScope,
  sweepFirstPartyScopeThrough,
  sweepFirstPartyScopes,
  type ConnectionSweepScopeAnswer,
  type DeliveryConnection,
  type FirstPartyConnectionBinding,
  type FirstPartyConnectionSweepIo,
  type FirstPartyConnection,
  type FirstPartyConnectionAt,
  type FirstPartyConnectionIo,
  type FirstPartyConnectionState,
  type FirstPartyConnectorRegistration,
  type FirstPartyScopeBinding,
  type FirstPartyScopeSweep,
  type FirstPartyAnsweredReturnIo,
  type FirstPartyCarriedReturnIo,
  type FirstPartyCheckoutAsk,
  type FirstPartyReturnIo,
  type FirstPartyReturnTarget,
  type FirstPartyScopeSweepIo,
  type FirstPartyScopeSweepDoor,
  type FirstPartyScopeSweeper,
} from './first-party-connections.js';
// #3377 (D-73): a first-party connector's state carried in the call and its writes applied, the state half of a hop.
export {
  CARRIED_STATE_LEASE_MS,
  CARRIED_STATE_LEASE_PREFIX,
  CarriedStateBusy,
  withCarriedState,
  type CarriedStateSelection,
} from './carried-connector-state.js';
// connector-scripts.md §5.2: a send's nonce over a hop, claimed, consumed and closed in the connection's own state.
export { claimConnectorNonce, closeConnectorNonce, consumeConnectorNonce, purgeConnectorNonces } from './connector-send-nonce.js';
// connector-scripts.md §5.1: a reconcile's signed callback door, opened, used and closed in the connection's own state.
export { closeLandingDoor, landThroughDoor, openLandingDoor, purgeLandingDoors, type LandingDoorTargets } from './connector-landing-door.js';
export {
  mintedConnectionBook,
  mintedConnectionDoor,
  mintedConnectionsByAccount,
  type MintedConnection,
  type MintedConnectionBook,
  type MintedConnectionInput,
} from './minted-connections.js';
export { readUnboundInstalls, SCOPE_PROVISION_FAILED_OPERATION, SWEEP_PROVISION_FAILED_OPERATION, type UnboundInstallsDeps } from './unbound-installs.js';
