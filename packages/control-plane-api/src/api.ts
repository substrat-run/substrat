import { addDecimal, environmentName, PRODUCTION_ENVIRONMENT, brokerDeadLetterTarget, brokerDeadLettersQuery, reconcileParityQuery, deadLetterView, deliveryRedriveInput, effectiveTraceSampling, verticalTraceSampling, platformRequestId as platformRequestIdSchema, sourceBuildRequest, sourceBuildResult, RESPOND_ASYNC, type SourceDeployAccepted, type SourceDeployProgress, type SourceBuildRequest, type SourceBuildService, type RepositoryAssociationResult, type BuiltSource, type VerticalChange, type VerticalChanges } from '@substrat-run/contracts';
import type { VerticalVersion } from '@substrat-run/contracts';
import { BUNDLE_NOT_ADMITTED_REASON, bundleAdmissionOutcome, bundleDigestOf } from './bundle-digest.js';
import type { BuilderTurnsService } from './builder-turns.js';
import type { BuilderSandboxObjectsService } from './builder-sandbox-objects.js';
import { SourceBuildInterrupted } from './source-builds.js';
import { buildRevision, versionBuiltFrom } from './built-version.js';
import { PREVIEW_CONNECTIONS_REFUSAL } from './connection-relay.js';
import { bindingChangeRefusal, bindingOptionsRefusal, connectionBindingOptions, refusesBindingChange } from './connection-binding-options.js';
import type { ConnectionScopeBinding, ConnectionScopeBindingInput } from '@substrat-run/control-plane-client';
import { resolveObservabilityWindow } from './observability-window.js';
import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  MARKUP_SEED,
  MARKUP_SEED_EFFECTIVE_FROM,
  markupPercentFor,
  markupRowInput,
  type MarkupRow,
  permissionKey,
  parseHostname,
  withLabel,
  RESERVED_LABEL_SEPARATOR,
  adminAction,
  lakeEventsInput,
  ownerTransferInput,
  memberInviteInput,
  memberRoleInput,
  type MemberChangeAudit,
  type PrincipalId,
  ASSET_PART_PREFIX,
  assetHash,
  STORE_DRIVERS,
  storeDriverErasesSubjects,
  storeDriverServesVertical,
  storeCatalogOperation,
  storeDriverBasisAdmits,
  channelName,
  connectLinkId,
  connectionActivity,
  connectionActivitySource,
  connectionCredential,
  connectionCredentialHosts,
  connectionCertificate,
  unboundConnectorVersion,
  type ConnectionCertificate,
  type ConnectionCredentialHosts,
  type ManifestConnectors,
  connectionFilter,
  connectionHealthState,
  connectionProvider,
  connectorDispatchKind,
  PROVISION_SIBLING_KIND,
  ARCHIVE_SCOPE_KIND,
  PROVISION_TENANT_KIND,
  SET_ENTITLEMENTS_KIND,
  MODEL_USAGE_KIND,
  SWEEP_RUNS_KIND,
  toConnectionHealthEntry,
  CONNECTION_EXPIRY_WARNING_DAYS,
  CONNECTION_STALE_DAYS,
  connectionProbe,
  connectionSendTest,
  connectionSendTestResult,
  connectionSenders,
  createTenantInput,
  entitlementGrantInput,
  hostname as hostnameSchema,
  hostnameRegion,
  hostnameStatus,
  identityLink,
  errorCode,
  issueStatus,
  issueStatusInput,
  FINDINGS_LIMIT_DEFAULT,
  FINDINGS_LIMIT_MAX,
  findingCursorOf,
  findingKind,
  findingRuleInput,
  findingStatus,
  findingStatusInput,
  listPageQuery,
  matchesOutboundHost,
  pageOf,
  platformRequestFilter,
  principalId as principalIdSchema,
  impersonationStamp,
  promotionAcknowledgement,
  bindAcknowledgement,
  rebindAcknowledgement,
  provisionableJurisdiction,
  publishVersionInput,
  queryScopeInput,
  readScopeTableInput,
  entityHistoryInput,
  eventFacetInput,
  eventCauseInput,
  eventEffectsInput,
  invocationEventsInput,
  deadLettersInput,
  lifecycleFlowInput,
  operationSeriesCount,
  operationSeriesInput,
  type DelegatedReadMethod,
  type DelegatedReadInput,
  delegatedReadParams,
  createOrgInput,
  roleKey as roleKeySchema,
  peerSwitch,
  repositoryAssociation,
  verticalSlug,
  scopeText,
  systemSwitch,
  DEFAULT_DENIAL_LIMIT,
  DENIAL_LIMIT_MAX,
  denialGroupBy,
  registerVerticalInput,
  platformScriptCollision,
  platformScriptRefusal,
  PLATFORM_SCRIPT_NAMES,
  serviceDimensions,
  sweepRunKind,
  sweepRunOutcome,
  scopeDump,
  mergeDumpPages,
  dataSubjectId as dataSubjectIdSchema,
  scopeId as scopeIdSchema,
  scopeDumpSample,
  scopeStatus,
  requestRollupReading,
  costRollupReading,
  staffPlatformCosts,
  tenantPlatformUsage,
  costAttribution,
  cloudflareUsageDay,
  costContainersBackfill,
  costContainersBackfillResult,
  meterDaysReading,
  staleScopeFindingKind,
  staleScopesReading,
  verticalOwnersReading,
  utcDay,
  storageShape,
  surfaceName,
  modelUsageLine,
  tenantId as tenantIdSchema,
  tenantStatus,
  versionOrigin,
  z,
  type DeclaredMigration,
  PROBLEM_CONTENT_TYPE,
  toProblem,
  validationIssuesFrom,
  redrainEventsInput,
  importCursorMove,
  importCursorAcknowledgementMissing,
  REDRAIN_BATCH,
  migrationsOnTop,
  substratError,
  errorCodeOf,
  envVarSpec,
  capabilityFilterQuery,
  capabilityId as capabilityIdSchema,
  PLATFORM_FEATURES_HEADER,
  PLATFORM_FEATURE_SOURCE_BUILDER_TOOLCHAIN,
  PLATFORM_FEATURE_SCOPE_SWEEPER,
  PLATFORM_BROKER_CLASS,
  PLATFORM_PASS_BOX_CLASS,
  PLATFORM_FEATURE_SOURCE_BUILDS,
  type ScopeStoreNeed,
  type StoreErasure,
  type StoreDriverRegistration,
  SOCIAL_RELAY_VERTICALS,
  isVerticalConnectorProvider,
  previewTag,
  buildPreviewTagPrefix,
} from '@substrat-run/contracts';
import type {
  ScopeDumpTable,
  ScopeDumpChange,
  ScopeDumpPageTable,
  BindAcknowledgement,
  RebindAcknowledgement,
  ChannelName,
  Connection,
  ConnectionActivity,
  ErrorCode,
  ExportBreak,
  ConnectionActivitySource,
  ConnectionCredential,
  ConnectionHealthPage,
  ConnectionProbe,
  EventFacetInput,
  EventFacetResult,
  ListPageQuery,
  Page,
  PlatformActorId,
  PlatformRequestBacklog,
  PromotionReviewBinding,
  Scope,
  ScopeDump,
  ScopeId,
  ScopeLineage,
  ScopeMember,
  ScopeTable,
  ServiceDimensions,
  SwitchedOffInUnit,
  TenantExport,
  TenantId,
} from '@substrat-run/contracts';
import {
  defineEnvironmentBody, serveEnvironmentBody, setEnvironmentEffectsBody, environmentServeAcknowledgement, type AppEnvironmentView, type EnvironmentServeAcknowledgement,
} from '@substrat-run/contracts';
import { upstreamHandleIn, upstreamReferenceOf, withUpstreamReference } from '@substrat-run/contracts';
import { mailInAddressAct, mailInStanding, type MailInAddress, type MailInAddressAct, type MailInStanding } from '@substrat-run/contracts';
import { ENGINE_ENTITLEMENT_KEYS, bareSlug, declarableEntitlementKey, entitlementNamespaceRefusal, grantableEntitlements } from '@substrat-run/contracts';
import type { CopyRestoreFence, CrossVerticalOptions, HostAdmin, LoadMarker, MailSender, OpsFailureInput, ProvisionScopeInput, RoleState, ScopeHost } from '@substrat-run/kernel';
import { DIRECTORY_LAKE_DATASET_NAMES, comparisonSince, holdDependents, previewScopeSlug, reachDependents, type DirectoryLakeSink } from '@substrat-run/kernel';
import { SCOPE_COPY_LEASE_MS, copyRestoreFence, publishedMigrationDigest, replayStoreErasures, storesFencedRefusal, type StoreErasureReplay } from '@substrat-run/kernel';
import { attributeFailure } from './failure-attribution.js';
import { auditedChange, withAuditedOutcomes, type AuditedChange } from './audited-change.js';
import {
  BIND_EXPORT_BREAK_REFUSAL,
  CARRIED_AWAY_KEY,
  bindExportBreakRefusal,
  dumpMetaValue,
  metaValueIn,
  crossVerticalHealth,
  exportBreakRefusal,
  isBindExportBreakRefusal,
  isExportBreakRefusal,
  listedPromoteRefusal,
  majorEndRefusal,
  majorOf,
  supersedeMajor,
  prePromoteSnapshotExpiresAt,
  CROSS_MAJOR_BIND_REASON,
  crossMajorBindRefusal,
  installReleaseNoticeOf,
  MAJOR_MIGRATIONS_DIVERGE_REASON,
  majorMigrationsRefusal,
  releaseNoticeVersionIds,
  scriptMajorOf,
  type MajorsServed,
  type NoticeVersionFacts,
  isExportBreakUnjudged,
  isPrimaryScope,
  environmentOfPreviewSlug,
  promoteReviewDigest,
  assertPromoteReviewCurrent,
  environmentCheckpointRefusal,
  rebindReviewDigest,
  assertRebindReviewCurrent,
  type ExpectedServing,
  type ReviewedVersion,
  migrationProgress,
  ulid,
  auditWarningOf,
  type SubjectErasureFence,
  REQUEST_ROLLUP_LIMIT_DEFAULT,
  REQUEST_ROLLUP_LIMIT_MAX,
  COST_ROLLUP_LIMIT_DEFAULT,
  COST_ROLLUP_LIMIT_MAX,
  STORAGE_HISTORY_LIMIT_MAX,
  STORAGE_GAUGE_RETENTION_MONTHS,
  BUILD_USAGE_RETENTION_DAYS,
  MODEL_USAGE_RETENTION_DAYS,
  BILLING_ROLLUP_RETENTION_MONTHS,
  METER_DAYS_LIMIT_DEFAULT,
  METER_DAYS_LIMIT_MAX,
  STALE_SCOPES_LIMIT_DEFAULT,
  STALE_SCOPES_LIMIT_MAX,
  SIBLING_OF_HOME_REASON,
  releaseRolesAskScopes,
  releaseRoleSetRefusal,
  withheldOpsFailure,
  foldModelUsage,
  type ConnectionLandingOptionsInput,
} from '@substrat-run/kernel';
import { TENANT_HEADER, confinedTenant } from './auth.js';
import type { PlatformActorAuth, BuilderAuth, Principal, TenantServiceAuth } from './auth.js';
import { mintTenantToken } from './tenant-token.js';
import { issuerOnlyConfigKeyOf } from './issuer-config.js';
import { COPY_MAX_BYTES, abandonCopy, assertCopyFits, beginTransfer, connectionGrantsForScope, transferScope, isScopeNotHeld, notHeldIsBenign, type StagedDump, type TransferProgress, type TransferredScope, type VerticalClient } from './vertical-client.js';
import { ManagedSignInIncomplete, removeManagedSignIn, unlistManagedTenant, type ManagedSignInDeps } from './managed-sign-in.js';
import {
  COPY_JOB_MAX_MS, copyJobAt, copyJobHeld, copyJobId, copyJobLive, copyTagId, versionIdOfOrder, versionOrderOf,
  type CopyJobRecord, type CopyJobs,
} from './copy-job.js';
import type { DeclaredScopeStore, PlatformScopeStores } from './platform-scope-stores.js';
import { dependentsOf, erasePersonAtScope } from './dependent-people.js';
import { installPreflightOf } from './install-preflight.js';
import type { SubjectShredReceipt } from '@substrat-run/contracts';
import { exportStoreDumps, runningVersionOf, runningVersionStoresOf, scopeStoreReachOf, scopeStoresOf, unrouteScope, type RunningVersion } from './platform-scope-stores.js';
import { liveApprovalOf, type ScopeStoreEnsurerOptions, type StoreCanaryTarget, type StoreDriverApprovals } from './store-script.js';
import { STORE_REBUILD_REQUEST_SUBREQUESTS, runStoreFleetRebuild, storeRebuildBudget, storeRebuildStatus, type StoreDriverRebuildPass } from './store-rebuild.js';
import { PUSH_HOLD_TTL_MS, STORE_RELEASE_STORED_MAX_BYTES, approveStoredDriverRelease, readStoreDriverApprovals, runStoreDriverRevoke, runStoreDriverRollout, storeDriverRelease, storedReleaseLoader, type CanaryCall, type StoreReleaseBytes } from './store-releases.js';
import { assertNoUnreachableScopeCopies, claimScopeScriptReap, drainScopeScriptCopies, listAllScopeScriptCopies, recordStrandedStorage } from './scope-copy-cleanup.js';
import { BACKFILL_PAGE_MAX, backfillScopeScriptCopies } from './scope-copy-backfill.js';
import {
  MODEL_USAGE_HISTORY,
  OPS_FAILURE_HISTORY,
  SWEEP_RUN_HISTORY,
  historyPageOf,
  readAdminLogHistoryPage,
  readDirectoryHistory,
  readWholeAdminLog,
  type DirectoryLakeReads,
} from './directory-lake-reads.js';
import { DIRECTORY_LAKE_BACKFILL_PAGE_MAX, DirectoryLakeBackfillRefused, backfillDirectoryLake } from './directory-lake-backfill.js';
import { oidcCallbackUrl, retireClientsOfReapedScope, wirePreviewAuth, type PreviewAuthDeps } from './preview-auth.js';
import type { PersonaIssuerSeam } from './persona-issuer.js';
import type { PreviewAuth, SeededPersona } from '@substrat-run/contracts';
import { scopeDeployment, versionReachedAt, type ScopeDeployment } from './scope-deployment.js';
import { reconcileConnectionGrants } from './connection-grants.js';
import { reconcileOutcomeOf, reconcileThenReassert, reviewedEntityGrants, switchCarryFor } from './reconcile.js';
import { chooseScopeConnection, readScopeConnectionChoice } from './connection-choice.js';
import { relayConsentedConnection } from './consented-connection.js';
import type { ConnectStateKeys } from './connect-state.js';
import { ConnectionRelayError, relayConnectionUpsert, type ConnectionCandidatePrepare, type ConnectionCandidateProbe, type VerticalConnectorDeclarationOf } from './connection-relay.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { provisionSiblingScope } from './platform-drain.js';
import { childrenFirst, unreapedChildrenOf } from './child-scopes.js';
import { NON_PROBLEM_REFUSAL, coded, mapError, relayed, type ApiError } from './errors.js';
import { maskDump, maskRecords } from './mask.js';
import { createPseudonymizer } from './pseudonymize.js';
import { assembleSubjectAccess, renderSubjectAccessHtml } from './subject-access.js';
import { SUBJECT_READ_PAGE_MAX, subjectAccessBody, type SubjectReadPage } from '@substrat-run/contracts';
import { modelReconciliation } from '@substrat-run/contracts';
import { githubCheckRunsRequest, type GithubCheckRunsAnswer, type GithubCheckRunsRequest } from '@substrat-run/contracts';
import { daysBetween, reconcileModelDays, type ModelCostReader } from './model-reconcile.js';

/**
 * The most `readSubject` pages one access request assembles (D-74): past it the package would not
 * fit one response, and the request is refused rather than truncated. A later phase writes such a
 * package to an object and returns a link.
 */
const SUBJECT_ACCESS_MAX_PAGES = 50;
import { openDump, sealDump, type SubjectSealer } from './seal.js';
import {
  assertSandboxContract,
  verticalUploadBindings,
  migrationsDigestBindings,
  scopeWorkBindings,
  deployManifest,
  storedDeployManifest,
  pushedOwnerGrantProblems,
  pushedConnectorProblems,
  pushedScopeTypeProblems,
  pushedModuleRegistryProblems,
  pushedLandingProblems,
  pushedDelegationProblems,
  pushedPermissionRegistry,
  delegationsOf,
  deploymentRefFor,
  environmentServingRefFor,
  majorServingRefFor,
  stableDeploymentRefFor,
  nextMigrationTag,
  upstreamStatusOf,
} from './deploy.js';
import type {
  AssetUpload,
  DeployVerticalFn,
  FetchVerticalAssetFn,
  FetchVerticalModulesFn,
  InPlaceUpload,
  VerticalBundle,
} from './deploy.js';
import type { PatchScriptBindingsFn } from './wfp.js';

/**
 * Answer with a problem document (#113 phase 4).
 *
 * `c.body` rather than `c.json`, because the media type is the contract: a response
 * labelled `application/json` is not an RFC 9457 problem however well-shaped its body is,
 * and `/openapi.json` has documented `application/problem+json` on every error response
 * since phase 1 — this is the half that makes the document true.
 *
 * `carried` is what a route answered beside `error` before it answered a problem document
 * (a connector's `probe`, a preview's `operationId`, …), kept verbatim so no client loses a
 * member. RFC 9457 §3.2 permits extension members; these are not declared per code in
 * `PROBLEM_EXTENSIONS` yet, which is why they are spelled out at each route rather than
 * passed through by a mapper. Spread last on purpose: where a route's own `detail` meant the
 * downstream's reason, it still does.
 */
function problem(c: Context, answer: ApiError, carried?: Readonly<Record<string, unknown>>): Response {
  return c.body(JSON.stringify(carried ? { ...answer.body, ...carried } : answer.body), answer.status, {
    'content-type': PROBLEM_CONTENT_TYPE,
  });
}

/** A refusal this route decided, by its code (#113): the status follows from the catalog. */
function refuse(c: Context, code: ErrorCode, detail: string, carried?: Readonly<Record<string, unknown>>): Response {
  return problem(c, coded(code, detail), carried);
}

/**
 * A refusal answered by status alone, as `about:blank`: one relayed from downstream (a
 * `ControlPlaneError`'s status), or one the closed taxonomy has no code for (501, 422, 502).
 */
function refuseStatus(
  c: Context,
  status: number,
  detail: string,
  carried?: Readonly<Record<string, unknown>>,
): Response {
  return problem(c, relayed(status, detail), carried);
}

/** Whether a `Prefer` header (RFC 7240) asks for `token`: comma-separated preferences, each maybe with parameters. */
function preferenceAsked(header: string | undefined, token: string): boolean {
  return (header ?? '').split(',').some((p) => p.split(';')[0]!.split('=')[0]!.trim().toLowerCase() === token);
}
import {
  backfillDeclaredStores,
  blobStoreBindings,
  collectBlobStoreHandles,
  collectTenantStoreHandles,
  missingStoresForTenant,
  earlierMajorOfScope,
  tenantStoreBindings,
  type MintedStore,
} from './tenant-stores.js';
import { mintPushToken, pushActorFor } from './push-token.js';
import { TENANT_SERIES_SCOPE_CAP, REQUEST_FACET_KEYS, LOGS_INCOMPLETE_HEADER, type ObservabilityReader } from './observability.js';
import {
  parseTenantRequestQuery,
  parseTenantWindowQuery,
  refineTenantWindow,
  refuseSearchOnCounts,
  parseTenantLineQuery,
  REQUEST_WHERE_VALUES_MAX,
  scriptFamiliesOfScopes,
  type QueryReader,
} from './tenant-request-query.js';
import type { PlatformRuntime } from './platform-runtime.js';
import type { DirectoryCopyByReference } from '@substrat-run/contracts';
import { namespacesForScript, type DoNamespaceReader } from './do-namespaces.js';
import type {
  DirectoryBackup,
  DirectoryBackupStore,
  ScopeBackup,
  ScopeBackupStore,
  ScopeBackupStoreEntries,
  ScopeBackupWriter,
  ScopeDumpHeader,
} from './backups.js';
import { discardMoves, moveStores, moveStoresOrHandOff, movesOf, type MovedStore, type StoreMovePlan, type StoreRequestBudget } from './store-move.js';
import {
  newStoreMoveJob,
  storeMoveJobAt,
  storeMoveJobId,
  storeRestoreFinishableUntil,
  type SnapshotJobPin,
  type StoreMoveJobRecord,
  type StoreMoveJobs,
} from './store-move-job.js';
import {
  backupEnds,
  commitStages,
  inlineStoreSource,
  restoreEnds,
  snapshotEnds,
  StoreLandFailure,
  storeHoldsRows,
  type RestoreStore,
  type StorePlace,
} from './store-move-ends.js';
import { backupDirectoryIfDue } from './directory-backup.js';
import { readReconcileParity, readReconcileProgress } from './reconcile-progress.js';
import { deployedDoClasses, platformBrokerDecision, platformPassesDecision, platformSweeperDecision } from './platform-entry.js';
import {
  extractedMigrationsDigest,
  extractedMigrationsProblem,
  extractedMigrationsRefusal,
  MigrationExtractionError,
  MigrationLoaderUnavailable,
  type ExtractMigrationsFn,
} from './migration-extract.js';
import { wireSettingsRefusal, wireUploadFor, type WireUpload, type WireUploadSettings } from './wire-upload.js';
import type { WireSettingsApi } from './wire-settings.js';
import {
  parseWireWalkCursor,
  runWireWalk,
  WIRE_WALK_LIMIT_DEFAULT,
  WIRE_WALK_LIMIT_MAX,
  WIRE_WALK_RELEASE_MAX,
  type WireWalkPass,
} from './wire-walk.js';
import { unboundConnectorVersions } from './credential-binding-reads.js';
import { wireKeyDropSince, wireReadinessReport, WIRE_READINESS_LIMIT_DEFAULT, WIRE_READINESS_LIMIT_MAX } from './wire-readiness.js';
import { STORAGE_PAGE_DEFAULT, STORAGE_PAGE_MAX, readStoragePage } from './storage-meter.js';
import { foldStaffPlatformCosts, foldTenantPlatformUsage, PLATFORM_USAGE_DAYS_MAX, type PlatformUsageInputs } from './platform-usage.js';
import { usageDays, utcDaysBetween, type UsageDayModels, type UsageDayRequests, type UsageDayStorage } from './metered-usage-days.js';
import { LakeTenantMismatchError, queryLakeEvents, queryLakeTraceEvents, teamWindowRefusal, type LakeQueryEngine } from './lake-gateway.js';
import { assembleTrace, invocationIdsOf, traceWindow, type BrokerTracePoint } from './trace-view.js';
import { OBSERVABILITY_RETENTION_DAYS, traceIdSchema, type LakeEvent, type TraceSource } from '@substrat-run/contracts';
import { LakeQueryError } from './r2-sql-engine.js';
import {
  hostnameIssuanceStep,
  isCustomHostname,
  platformHostnameHealOwed,
  validateBindableHostname,
  type CustomHostnameProvisioner,
} from './custom-hostnames.js';
import type { HostnameBinding } from '@substrat-run/contracts';
import {
  isSocialRelayVertical,
  reconcileScopeSocialRelay,
  relayHostnames,
  type SocialRelayOptions,
  type SocialRelayOutcome,
} from './social-relay.js';

/**
 * Inbound mail's tenant door (#2611): a team reads, requests, rotates and revokes one of its apps'
 * mail-in addresses, behind `GET`/`POST /tenants/:t/scopes/:s/mail-in`. Host-injected, because the
 * address lifecycle is the platform's mail-in connector, which this package does not carry. Both
 * halves take the scope with its tenant, and answer a scope that is not the tenant's as one that
 * does not exist.
 *
 * A refusal is thrown as an error carrying `status` (and, where the taxonomy has one, `code`): a
 * status under 500 is answered as the caller's problem, anything else is the platform's.
 */
export interface MailInTenantDoor {
  standing(host: ScopeHost, scope: { tenantId: TenantId; scopeId: ScopeId }): Promise<MailInStanding>;
  /** The address after the act: null once revoked. */
  act(host: ScopeHost, scope: { tenantId: TenantId; scopeId: ScopeId }, act: MailInAddressAct): Promise<MailInAddress | null>;
}

/**
 * What one provider can answer about a live connection (#605) — the seam behind
 * `POST /tenants/:t/connections/:id/verify` and `GET …/activity`.
 *
 * Both halves take the connection ROW, never a credential: opening the secret is the
 * connector's own act through `HostAdmin`, so the plaintext still never crosses this
 * package. `probe` says whether the provider accepts the credential and whose account
 * it is; `activity` projects the connector's dispatch ledger into the declared shape —
 * a projection precisely because a raw ledger row may carry connector secrets (Scrive's
 * callback capability token), and redaction has to be structural.
 */
export interface ConnectionInspector {
  /** Poll-only landing setup. The API checks tenant, vertical and the in-scope grant first. */
  bindScope?: (host: ScopeHost, connection: Connection, target: ConnectionScopeBindingInput & { tenantId: string; scopeId: string; vertical: string }) => Promise<ConnectionScopeBinding>;
  bindings?: (host: ScopeHost, connection: Connection) => Promise<ConnectionScopeBinding[]>;
  /**
   * #2732: drop `connection`'s binding to one scope, `bindScope`'s inverse. Idempotent; what the
   * scope already landed stays. The key the binding held is the caller's to take back
   * (`revokeFromConnection`).
   */
  unbindScope?: (host: ScopeHost, connection: Connection, scopeId: ScopeId) => Promise<void>;

  probe?: (host: ScopeHost, connection: Connection) => Promise<ConnectionProbe>;
  activity?: (
    host: ScopeHost,
    connection: Connection,
    opts: { live: boolean; source: ConnectionActivitySource },
  ) => Promise<ConnectionActivity>;
  /**
   * The stored credential, REDUCED — identifiers whole, secrets masked by the connector's
   * own rule. The one read in this package's vicinity that touches plaintext, and it is
   * the connector that touches it: only the connector knows which of its fields are
   * identifiers. What comes back is never usable as a credential.
   */
  credential?: (host: ScopeHost, connection: Connection) => Promise<ConnectionCredential>;
  /**
   * D-81 (#3640): where this connection's credential may be sent, per secret field, and whether
   * this environment enforces it. Read for the connection, since a binding may name its own store.
   */
  credentialHosts?: (host: ScopeHost, connection: Connection) => Promise<ConnectionCredentialHosts>;
  /**
   * Check a credential that is not stored yet — the connect-time gate (#605).
   *
   * Distinct from `probe` because there is nothing to open: the candidate secret is passed
   * straight in, no connection row is touched, and no health is written (a candidate's
   * failure is not a fact about the live connection). Registered ⇒ every upsert of this
   * provider is checked before it writes, and a REFUSED credential never lands.
   */
  probeCandidate?: (secret: Record<string, string>) => Promise<ConnectionProbe>;
  /**
   * Finish a candidate credential before it is probed and stored (#2100) — for a provider
   * where part of the credential is the platform's to make (a generated keypair). Gets the
   * live connection's secret when the upsert rotates one, so what must survive an edit can.
   * An `expiresAt` of `null` clears the connection's expiry (`ConnectionCandidatePrepare`).
   */
  prepareCandidate?: ConnectionCandidatePrepare;
  /**
   * #3211: this provider's connections are keyed on the account `probeCandidate` names, not on a
   * field of the pasted credential: a key for the same account rotates its connection, a key for
   * another account becomes a second one (`ConnectionAccountFromProbe`). Set only where the probe
   * always names the account and the connector opens a connection by it.
   */
  accountFromProbe?: true;
  /**
   * #3201: this provider's connector opens a scope's OWN connection wherever it opens one (the
   * registration's `scopeOwned`), so `probe` and `credential` open the row they are handed, owner
   * included. Absent, a scope's own connection reads as absent on the tenant's inspection routes,
   * because the connector would open the tenant's connection instead.
   */
  scopeOwned?: true;
  /**
   * The PUBLIC certificate the connection authenticates with, for the tenant to register on
   * the provider's side (#2100). `null` when this connection uses none (a client secret).
   */
  certificate?: (host: ScopeHost, connection: Connection) => Promise<ConnectionCertificate | null>;
}

/** The body of a connection's test message (#2343), plain enough to be the same in HTML and text. */
const SEND_TEST_TEXT = 'This is a test message from a mail connection. It reached you, so its sender address can send.';

/** One open pull request as `githubChanges` reads it; the route adds its preview. */
export type GithubChange = Omit<VerticalChange, 'preview'> & { number: number };

export interface ControlPlaneApiOptions {
  /** Monotonic clock for the bounded tenant usage composition (injectable in tests). */
  meteredUsageNow?: () => number;
  /**
   * The margin over list price for model usage (#1054), whole percent, for a host that keeps no
   * markup schedule. A host that keeps one (#3316, both adapters) prices from its rows instead,
   * and this is ignored. Default `DEFAULT_MODEL_MARGIN_PERCENT`.
   */
  modelMarginPercent?: number;
  /**
   * Where code reviews' model usage is filed, and whether it is priced at zero for now (#2365,
   * zero-rated through the review runner's phase 2). Set: `GET /model-usage/summary` prices those
   * lines at zero beside what they would cost, and a tenant's metered usage gains a `reviews`
   * block with its review tokens, their would-be cost and what is charged. Unset: neither.
   */
  reviewUsage?: { readonly scope: ScopeId; readonly zeroRated: boolean };
  /**
   * #1054: what `GET /model-usage/reconciliation` reads Cloudflare's side from, and which provider
   * rows send their calls through AI Gateway. Unset: the route answers 501.
   */
  modelReconciliation?: { readonly reader: ModelCostReader; readonly gatewayProviders: readonly string[] };
  host: ScopeHost;
  /**
   * How edge health reaches the two ends of a cross-vertical edge (#1705 PR 3): the phase's own
   * reach (`hostedCrossVerticalReach` on the control plane). Absent, the host's own verbs, which
   * is right where one host serves every scope. On a host that serves its apps elsewhere (the
   * shared control plane without DISPATCH), the whole read answers `unavailable` instead of
   * reporting no edges.
   */
  crossVertical?: CrossVerticalOptions | undefined;
  /**
   * How to reach each vertical, by slug (K-31). Absent slugs simply cannot be
   * provisioned — the route 501s rather than pretending, because a control plane that
   * silently does nothing is worse than one that says it cannot.
   *
   * A static map is the milestone-one shape, the same one the router carries and with
   * the same Workers-for-Platforms swap later.
   */
  verticals?: Record<string, VerticalClient>;
  /**
   * The standing grants each connector declares, by provider (#726 gap 2) — e.g.
   * `{ scrive: SCRIVE_CONNECTION_GRANTS }`.
   *
   * Every reconcile heals a connection toward this floor before gathering, which is what
   * makes a missing capability repairable by a PUSH rather than by re-typing a working
   * credential. Absent ⇒ nothing is healed and the gather behaves exactly as before, so a
   * host that configures no connectors is unaffected.
   */
  connectorGrants?: Readonly<Record<string, readonly string[]>>;
  /**
   * Resolves a vertical dynamically — the dispatch swap for provisioning (orchestration.md
   * §5.4), the mirror of the router's `verticalFor`. Given a slug, the host looks up the
   * vertical's `prod` channel version and returns a `VerticalClient` over
   * `env.DISPATCH.get(deploymentRef)`. Tried after the static `verticals` map, so a
   * pushed vertical is provisionable with no redeploy. Absent ⇒ only static bindings.
   */
  resolveVertical?: (slug: string, actor: PlatformActorId) => Promise<VerticalClient | undefined>;
  /**
   * Resolves a vertical at a SPECIFIC version — a scope's data DO lives in the
   * deployment of the version it was provisioned/bound to (`scope.verticalVersionId`),
   * NOT necessarily the `prod` channel. Because each `substrat push` is a separate WfP
   * script with its own DO namespace, introspection must reach the BOUND version's
   * deployment (the same one the router serves the app from), or it reads an empty DO
   * once an installed app lags prod. The `/tables` route prefers this over
   * `resolveVertical`; the latter (prod) stays the fallback for a scope with no bound
   * version. Absent ⇒ the route uses prod-channel/static resolution only.
   */
  resolveVerticalVersion?: (
    slug: string,
    versionId: string,
    actor: PlatformActorId,
  ) => Promise<VerticalClient | undefined>;
  /**
   * Resolves a vertical by a KNOWN dispatch script name (#286) — the direct form the
   * other two resolvers reduce to. Introspection and restore use it for a scope whose
   * `servingRef` is set: that scope's data lives in the stable serving script, and
   * neither the bound version's script (data left behind) nor the prod channel (may
   * have moved on) is the right door. Absent ⇒ serving scopes fall back to the other
   * resolvers, which is only correct before any scope has adopted the serving script.
   */
  resolveVerticalRef?: (deploymentRef: string) => Promise<VerticalClient | undefined>;
  /**
   * K-70: the lake stream the directory's backfill ships to (`directory-lake-backfill.ts`). Absent
   * ⇒ a real backfill answers 501; a dry run still reads.
   */
  directoryLakeSink?: DirectoryLakeSink;
  /**
   * K-70: whether history before the directory's window is read from the lake (`directory-lake-
   * reads.ts`): `off` (the default) reads only the directory, `compare` also reads the lake and
   * logs a difference, `on` reads the lake for it. Needs `lakeQuery`; without it, `off`.
   */
  directoryLakeReads?: DirectoryLakeReads;
  /**
   * #2450 step 2: where a preview's copy runs when it outlasts the request that started it (a
   * Durable Object per job in the hosted control plane). Without it, or without
   * `resolveVerticalRef` (a job reaches each end by its script), or for a caller that does not ask
   * (`async`), every copy runs in the request, as before.
   */
  copyJobs?: CopyJobs;
  /**
   * The control plane's persona issuer (#3108), which a seeded preview's login points at. Absent,
   * a create asking for `seed` is refused 501: there is nothing to sign its people in with.
   */
  personaIssuer?: PersonaIssuerSeam;
  /**
   * Reserved scope-store operations, signed and sent to the store script (#2207).
   * The vertical is not asked: it holds neither the namespace nor the key.
   * Absent on a co-located host, whose own export and restore already carry the
   * stores. Present on the hosted control plane, which is the only caller.
   */
  platformScopeStores?: PlatformScopeStores;
  /** How much of a store move one request does (D-69). Default `STORE_REQUEST_BUDGET`; a test passes a small one. */
  storeMoveBudget?: StoreRequestBudget;
  /**
   * Where a backup's or a backup restore's store move goes on once it is past one request's budget
   * (D-69, #2854): the copy-job Durable Object in the hosted control plane. Without it such a move
   * refuses (409) with nothing changed, as before. A reap's own backup and an uploaded dump's restore
   * never hand off: the one must be durable before the wipe, the other's body is gone with its request.
   */
  storeMoveJobs?: StoreMoveJobs;
  /**
   * D-69 (#2854): whether a snapshot (`POST …/snapshots`) whose stores take more than one request's
   * budget goes on in a store job (`storeMoveJobs`), answered 202 with the fork it is making, rather
   * than refused (409) with nothing changed. Off by default, and nothing in the hosted worker sets it:
   * with it off, or with no `storeMoveJobs`, a snapshot past the budget refuses as before. The other
   * snapshot paths (a pre-promote snapshot, a tenant's, a reap's) never hand off whatever it says.
   */
  snapshotStoreJobs?: boolean;
  /**
   * The registered scope-store drivers (#2207) this control plane judges a scope's stores against
   * (`mayHoldScopeStores`, #2242), and a push's declared drivers and both uploads' plans
   * (`assertSandboxContract`, `verticalUploadBindings`). `STORE_DRIVERS` unless a test registers
   * one: the hosted worker passes none, so the reviewed registry is the one it runs.
   */
  storeDrivers?: readonly StoreDriverRegistration[];
  /**
   * RFC wire-signing step 2 (follow-on 3): what both uploads give a deployment for the envelope's
   * verifier, and which deployments they give it to (`wireUploadFor`). Absent, or with the rollout
   * unset, no upload gives anything, and each still records that it gave nothing.
   */
  wireUpload?: WireUploadSettings;
  /**
   * RFC wire-signing follow-on 4: the namespace's script-settings endpoint, through which the fleet
   * walk (`POST /wire-auth/walk`) brings a deployed script's four `SUBSTRAT_WIRE_*` settings to what
   * `wireUpload` gives now, without uploading it again (`createWfpWireSettingsApi`). Absent, the walk
   * answers 501.
   */
  wireSettings?: WireSettingsApi;
  /** #1722: how long a copy move owns its ledger entries, and so how long its restore may land
   *  (`CopyRestoreFence`). `SCOPE_COPY_LEASE_MS` unless a test needs a lease it can outlive. */
  copyLeaseMs?: number;
  /**
   * #2450: the largest scope a copy into a scope's store starts on (a carry, an adopt or rebind onto
   * serving, a fork, a kept copy restored forward), read as the source's database size.
   * `COPY_MAX_BYTES` unless a test needs a smaller one. A larger scope is refused (413) with its
   * size before any page moves, rather than failing at the destination's commit.
   */
  copyMaxBytes?: number;
  /**
   * #2446: the most scopes one promote reads the role state of (`ROLE_STATE_SCOPE_CAP` unless a
   * test needs a smaller one). A promote that would move more is refused, retryable, rather than
   * judged in part.
   */
  roleStateScopeCap?: number;
  /**
   * Uploads a built vertical bundle to the platform runtime (a WfP dispatch
   * namespace), injected by the host so this package holds no Cloudflare SDK and the
   * builder never holds a Cloudflare credential (D-34). Absent ⇒ the deploy route
   * 501s. See `deploy.ts`.
   */
  deployVertical?: DeployVerticalFn;
  /**
   * The environment's default Workers trace rates (#3358), each a head sampling rate in 0–1: for a
   * vertical's serving script, and for each version's own archive script, where its previews run.
   * An app's owner can ask for more on either (`setVerticalTraceSampling`), never for less, so the
   * default is a floor. Absent ⇒ 0: an app that asked for nothing uploads with no `traces` block.
   */
  traceSampling?: { serving?: number; previews?: number };
  /** Hosted deployments accept source only. The private build service returns release parts. */
  sourceBuilds?: SourceBuildService;
  /** The builder studio's turn summaries, read for the console. Absent ⇒ its routes 501. */
  builderTurns?: BuilderTurnsService;
  /** #3316: each team's builder Sandbox objects, for the container backfill. Absent ⇒ unlabelled usage stays the platform's. */
  builderSandboxObjects?: BuilderSandboxObjectsService;
  githubRepositoryAccess?: (tenantId: string, owner: string, repo: string, installationId: string, scope: 'read' | 'write') => Promise<{ remote: string; token: string }>;
  /**
   * The open pull requests of one GitHub repository, newest first, each with its head's checks
   * (`GET /verticals/:slug/changes`). Injected like `githubRepositoryAccess`, so this package
   * makes no GitHub reads of its own; a read-only token, never returned. `unavailable` is a
   * repository the installation cannot read, as the sentence the caller is shown; `reason`, a
   * part it could not read (checks). Absent ⇒ the route answers no provider and says why.
   */
  githubChanges?: (input: { tenantId: string; owner: string; repo: string; installationId: string }) => Promise<{ changes: GithubChange[]; reason?: string } | { unavailable: string }>;
  /**
   * Writes a platform build's check runs to one commit of a tenant's connected repository (#2957,
   * `POST /source/github-check-runs`), each an upsert by its external id. Injected like
   * `githubRepositoryAccess`; the token it mints is never returned. Absent ⇒ the route 501s.
   */
  githubCheckRuns?: (input: Omit<GithubCheckRunsRequest, 'tenantId'> & { tenantId: string; installationId: string }) => Promise<GithubCheckRunsAnswer>;

  /**
   * Uploads the store script for each declared scope store before the vertical's own
   * upload (#2210). Absent ⇒ a push that declares a store and has a registered driver is
   * refused, rather than serving a vertical whose store script was never uploaded.
   */
  ensureScopeStores?: (input: {
    vertical: string;
    stores: readonly ScopeStoreNeed[];
    /** The release a rollout moves the scripts to; a push or serve passes none (#2300). */
    to?: string;
    /** The fleet rebuild (#2309): rebuild a script that exists, and create none. */
    existingOnly?: boolean;
    loadRelease: ScopeStoreEnsurerOptions['loadRelease'];
    /** The driver's approvals, read by the caller under its hold on the driver (D-65). */
    approvals: StoreDriverApprovals;
    /** How many scripts it uploaded; absent counts as some. */
  }) => Promise<void | { uploaded: number }>;
  /**
   * A store driver's release flow (D-63, #2300): where release bytes are kept, how a release is put
   * in the driver's canary script, and how the canary's reserved calls reach it. Absent ⇒ the
   * release routes answer 501, and a push of a declared store finds no release (409).
   */
  storeReleases?: {
    bytes: StoreReleaseBytes;
    ensureCanary(input: StoreCanaryTarget & { loadRelease: ScopeStoreEnsurerOptions['loadRelease']; approvals: StoreDriverApprovals }): Promise<{ scriptName: string; uploaded: boolean; fixture?: Uint8Array }>;
    callCanary: CanaryCall;
    /** The same script settings release read the ensurer uses; required for a guarded revoke. */
    readScriptRelease?: (scriptName: string) => Promise<{ exists: boolean; release?: string }>;
    /**
     * What the platform builds every store script from now (`storePlatformFingerprint`, #2309).
     * Absent ⇒ no fleet rebuild: the status reports none and the rebuild route answers 501.
     */
    fingerprint?: () => Promise<string>;
    /** The rebuild's settle window (`STORE_REBUILD_SETTLE_MS` by default). */
    settleMs?: number;
  };
  /**
   * The actor a request's credential names when that credential is a person's staff session,
   * else null (D-63: a release is published by a person). The host passes only the readers of a
   * human sign-in, never a service token's, so the automation token, which resolves to a staff
   * actor too, is refused here. That holds only while the staff roster lists people alone
   * (docs/architecture/control-plane.md §4.4). Absent ⇒ no request publishes a release.
   */
  humanStaffActor?: (request: Request) => Promise<PlatformActorId | null>;
  /**
   * Reads a script's module contents back from the platform runtime (#286) — the
   * archive script is the bundle store the serving upload reads from. Host-injected
   * like `deployVertical`. Absent ⇒ promotion moves channels without serving in
   * place (the pre-#286 behavior: scopes stay on per-version dispatch).
   */
  fetchVerticalModules?: FetchVerticalModulesFn;
  /**
   * #3612 (plugin-listing.md §4): whether a listed release is held to the bytes the control plane
   * stored. The digest is taken at every push and re-taken at every upload from a version's archive
   * script whatever this says, and each upload writes one `bundle-admission` log line with what it
   * found, so the fleet can be read before anything is refused. `'enforce'` refuses: an upload whose
   * bytes read back are not the version's `bundleDigest`; and, for a LISTED app, a version pushed
   * before the digest was taken, at its admission, at a promote before anything moves, at its upload,
   * and as the prod version of a listing. Absent ⇒ nothing is refused on this account (the default).
   */
  bundleAdmission?: 'enforce';
  /**
   * #2351: evaluates a bundle in an isolate with no bindings and reads the migrations it
   * registers (`loaderMigrationExtractor`). Given, a push whose declared migrations are not the
   * registered ones is refused before upload, and a promote checks a version pushed before this
   * once. Absent ⇒ nothing is read, and every version reads as never read.
   */
  extractMigrations?: ExtractMigrationsFn;
  /**
   * Reads one static file's bytes back from a script in the namespace (#578) — the
   * asset twin of `fetchVerticalModules`. The runtime's asset store dedupes per
   * SCRIPT, not namespace-wide, so the first serve of an asset-carrying version onto
   * the stable serving script always finds its hashes missing there; this seam is how
   * the serve recovers the bytes the push uploaded to the version's archive script.
   * Host-injected like `deployVertical` (on Cloudflare, a dispatch fetch — the archive
   * script's edge serves its own assets without invoking the worker). Absent ⇒ a
   * re-serve can only ride what the stable script already holds and refuses honestly
   * otherwise.
   */
  fetchVerticalAsset?: FetchVerticalAssetFn;
  /**
   * Ensures per-tenant store D1 bindings exist on a dispatch script without a redeploy
   * (#301) — the attach step that makes a freshly-minted tenant store reachable in the
   * vertical's worker at request time (`createWfpBindingsPatcher`). Host-injected like
   * `deployVertical`. Absent ⇒ stores still mint and handles still ride the provision
   * callback (the pure adapter needs no binding), but no script is patched.
   */
  patchScriptBindings?: PatchScriptBindingsFn;
  /**
   * Backoff for retrying a TRANSIENT vertical failure during install (#424 case 2).
   * The install chain patches script bindings and then immediately calls the vertical,
   * which can race Cloudflare script-settings propagation — the vertical answers 503
   * "no tenant store attached" moments before it would have succeeded. Every step is
   * idempotent by design, so the endpoint rides that window out instead of surfacing a
   * one-shot failure. Honest refusals (any 4xx, and 501) are never retried. Tests pass
   * short/empty.
   */
  provisionRetryDelaysMs?: readonly number[];
  /**
   * Resolves the platform actor from the request. No default: an unauthenticated
   * control plane is not a sensible fallback, and a package that shipped one
   * would eventually be deployed with it (control-plane.md §6).
   */
  authenticate: PlatformActorAuth;
  /**
   * Resolves a BUILDER principal — a tenant user acting on their own verticals
   * (builder-plane.md §4). Tried only after `authenticate` declines, so staff and
   * service auth are unchanged and remain a superset. Absent ⇒ no builder path:
   * the surface is staff/service-only exactly as before. A builder is confined to
   * the vertical-management routes and to the verticals their tenant owns.
   */
  authenticateBuilder?: BuilderAuth;
  /**
   * Resolves a TENANT-SCOPED SERVICE principal — the dashboard's own credential
   * (tenant-token.ts, #977). Tried FIRST, before staff: a credential that carries its
   * tenant must never be read as fleet-wide staff by a reader configured later, and
   * ordering is the only thing that can guarantee that. Absent ⇒ no tenant-scoped
   * path, and the surface behaves exactly as it did before #977.
   */
  authenticateTenantService?: TenantServiceAuth;
  /**
   * Signs tenant-scoped push tokens (push-token.ts) — the CI credential the dashboard
   * mints into a customer repo. Absent ⇒ the mint route 501s. A dedicated secret,
   * never PLATFORM_SECRET (injected into pushed verticals) and never the service
   * token; set once, out of routine rotation (rotating it revokes every issued token).
   */
  pushTokenSecret?: string;
  /**
   * Signs tenant tokens (tenant-token.ts, #977) — the dashboard's per-tenant
   * credential. Absent ⇒ `POST /tenant-tokens` 501s. A DEDICATED secret: sharing
   * `pushTokenSecret` would make a compromised CI token and a compromised dashboard
   * credential one incident, and `PLATFORM_SECRET` is injected into every pushed
   * vertical. Rotating it revokes every issued tenant token at once; the dashboard
   * re-mints on its next request, so that is the revocation lever, not an outage.
   */
  tenantTokenSecret?: string;
  /**
   * #3177: `POST /tenants/:t/scopes/:s/configure` refuses an issuer-only key
   * (`issuer-config.ts`) from a tenant credential minted without `issuerConfig`. Off by
   * default: a dashboard isolate holding a token minted before it asked for the claim would
   * fail its deliveries until it recycled. Turn it on once a dashboard that mints with
   * `issuerConfig: true` has been deployed.
   */
  requireIssuerConfigClaim?: boolean;
  /**
   * Keys the pseudonymizer behind a masked export (#1034, `pseudonymize.ts`). The salt
   * never reaches the dump and no mapping is stored, so it is not a decryption key —
   * what it buys is STABILITY: with one configured, two pulls of the same scope read
   * the same, which is what makes a masked copy usable as a standing preview.
   *
   * Absent ⇒ a fresh random salt per export. Still deterministic within one response
   * (a customer reads the same on every screen and in the timeline) and strictly
   * safer, since two exports cannot be correlated — just not stable across pulls.
   */
  maskSalt?: string;
  /**
   * Cloudflare-native observability reads (design/observability.md §4.1) —
   * host-injected like `deployVertical`, so this package holds no credential and the
   * Cloudflare token never leaves the platform (D-34). Absent ⇒ the observability
   * routes 501. Staff-only for now: the routes are deliberately NOT in
   * `BUILDER_ROUTES` — the builder view needs owner-narrowing (only scripts whose
   * registry `ownerTenant` is the caller's) before it can be opened, and default-deny
   * means forgetting that costs a feature, never a leak.
   */
  observability?: ObservabilityReader;
  /**
   * #3628: why the delivery broker's dataset setting was refused (`brokerDatasetReadiness`), when it
   * was. The host then gives neither the uploader nor `observability` the dataset, and a trace's
   * broker source says `not-configured` with this reason instead of reading as never set up.
   */
  brokerDatasetRefused?: string;
  /**
   * The Tier-2 lake's query engine (#1334), host-injected like `observability` so this
   * package holds no lake credential. Absent ⇒ `GET /tenants/:tenantId/lake/events` 501s.
   * Every read goes through `lake-gateway.ts`, which is what scopes it to one tenant.
   */
  lakeQuery?: LakeQueryEngine;
  /**
   * Per-provider connection **inspectors** (#605), keyed by provider slug — what makes
   * an integration something an operator can interrogate rather than trust.
   *
   * Host-injected for the same reason `deployVertical` and `observability` are: this
   * package holds no connector and must learn no provider's vocabulary. The host wires
   * the same connector closure it already registers for dispatch and sweep (the
   * `sweepers` idiom, `apps/control-plane/src/worker.ts`), and the routes below stay
   * pure transport over a declared, provider-agnostic shape.
   *
   * An unregistered provider 501s rather than answering emptily — "this platform cannot
   * verify a Fortnox key yet" is a true statement; "your Fortnox key is fine" is not.
   */
  connectionInspectors?: Record<string, ConnectionInspector>;
  /**
   * #3221: the connector pass's landing reader and binders, so the tenant's door choosing which
   * connection an install lands through binds exactly as the pass would. Absent, that door 501s.
   */
  connectionLandings?: ConnectionLandingOptionsInput;
  /**
   * #3410: this deployment's connect-state key, read only to verify a consent round's signed state
   * at `POST …/connections/consented`. The control plane minted that state, and checks its own
   * signature again rather than taking the caller's word that a round was asked for as a scope's
   * own. Unusable (`connectStateKeyProblem`), that route answers 503.
   */
  connectState?: ConnectStateKeys;
  /**
   * The mail sender each provider that sends as a tenant's own addresses registers (#2098), by
   * provider — the same `{ provider → sender }` the email relay routes through. Behind
   * `POST …/connections/:id/send-test` (#2343); a provider absent here 501s there.
   */
  mailSenders?: Readonly<Record<string, MailSender>>;
  /**
   * Inbound mail's tenant door (#2611), behind `…/scopes/:s/mail-in`. Absent ⇒ those routes 501:
   * this deployment has no mail-in connector wired.
   */
  mailIn?: MailInTenantDoor;
  /**
   * The inspector for a vertical-defined provider (`<namespace>.<name>`, vertical-connectors.md
   * §6.4), which `connectionInspectors` never names: built per (tenant, vertical), since its code
   * runs in that vertical's deployment. Asked only for a dotted provider the record lacks. Absent,
   * such a provider answers as an unregistered one does.
   */
  verticalConnectorInspector?: (
    provider: string,
    context: { tenantId: TenantId; vertical: string; scopeId: ScopeId | null },
  ) => ConnectionInspector | undefined;
  /**
   * A vertical-defined provider's serving declaration, which the tenant connection route grants
   * from (`VerticalConnectorDeclarationOf`). Absent, that route refuses a dotted provider.
   */
  verticalConnectorDeclaration?: VerticalConnectorDeclarationOf;
  /**
   * D-81 (#3640): the connectors a version's STORED manifest declares, for the read that names the
   * running versions whose connectors bind a secret to no host. Absent, that read answers 501.
   */
  versionConnectors?: (vertical: string, versionId: string) => Promise<ManifestConnectors>;
  /**
   * #3365: told once a staff re-drive moved a delivery back into a scope's queue — a drain is what
   * runs it. Kept alive past the response like `onConnectionUpserted`.
   */
  onDeliveryRedriven?: (scope: { tenantId: TenantId; scopeId: ScopeId }) => Promise<void> | void;
  /**
   * #3365: told once a connection's credential is stored through `POST /tenants/:t/connections`.
   * What it returns is kept alive past the response (`waitUntil`), never awaited by it.
   * `ownerScopeId` (#3530 step 6): the scope whose own connection a consent round stored, null for
   * the tenant's.
   */
  onConnectionUpserted?: (connection: { tenantId: TenantId; vertical: string; provider: string; ownerScopeId: ScopeId | null }) => Promise<void> | void;
  /**
   * Where this platform's compute actually runs — the coordinates a staff surface needs
   * to hand an operator a link INTO the provider's own console (the right script, the
   * right database, the right bucket), rather than a bare id they have to hunt for.
   *
   * Host-injected like `observability`, and deliberately NOT a credential: it is the
   * account/namespace the deployment already advertises in every dispatch URL. Absent ⇒
   * the route answers `null` and the console renders identifiers with no links, which is
   * exactly the self-host / pure-adapter shape (no provider console to point at).
   */
  platformRuntime?: PlatformRuntime;
  /**
   * Resolves a script's Durable Object namespaces to the ids the provider's dashboard
   * addresses them by (`do-namespaces.ts`) — what turns "your DO is named `<scopeId>`,
   * somewhere in this list" into a link to the right namespace. Host-injected, credential
   * on the host side. Absent ⇒ the route 501s and the console keeps its list-level link.
   */
  doNamespaces?: DoNamespaceReader;
  /**
   * Where a reap's recoverable copy is stored (#493) — host-injected like
   * `observability`, so this package holds no bucket binding. When present, reaping a
   * scope writes a full-fidelity dump here FIRST and records its ref on the admin-log
   * entry; a store that throws aborts the reap, because a wipe with no copy is exactly
   * what the seam exists to prevent.
   *
   * Absent ⇒ a reap that did not explicitly ask for a backup proceeds without one (the
   * self-host / embedded / test shape, where there is no platform bucket), and one that
   * DID ask is refused 501 rather than silently reaping. That asymmetry is deliberate:
   * the console always asks, so a control plane deployed with the binding missing fails
   * loudly instead of quietly dropping the guarantee — the lesson `PLATFORM_BASE_DOMAINS`
   * taught when it silently went unset.
   */
  scopeBackups?: ScopeBackupStore;
  /**
   * Where the platform's OWN copies live (#40) — the directory, not a tenant's scope.
   * Host-injected on the same posture as `scopeBackups`, and pointable at the same
   * bucket (the key prefixes keep the two apart) or at a different one.
   *
   * Absent ⇒ the directory backup routes answer 501 and the cron's backup phase is
   * skipped. Loud, never silent: a control plane running with no directory copy is a
   * platform one bug away from unrecoverable, and that must be visible rather than
   * inferred from an absence of backups nobody looked for.
   */
  directoryBackups?: DirectoryBackupStore;
  /**
   * How a directory copy carries the tables the host can read by reference (#3325): `off` (the
   * default), `verify` or `on`. The manual copy takes it as the scheduled one does.
   */
  directoryBackupByReference?: DirectoryCopyByReference;
  /**
   * Issues + polls Cloudflare-for-SaaS custom hostnames (#305, §4.7) — host-injected
   * like `deployVertical`, so this package holds no Cloudflare credential (D-34). When
   * present, binding a CUSTOM domain kicks off issuance (create → `verifying` + DNS
   * records) instead of leaving a bare `pending` row that only a manual status flip
   * could clear. Absent ⇒ a custom bind records `pending` and issuance never runs (the
   * self-host / dev shape, where there is no CF-for-SaaS zone).
   */
  provisionHostname?: CustomHostnameProvisioner;
  /**
   * K-69 (#3540): told about a custom domain a bind or a verify left owed an issuance step (a
   * create that landed `verifying`, or one that never landed), after its row is written, so the
   * host can make the step due on the tenant's alarm. Absent, the scheduled pass takes the step.
   * A throw is the host's, and is logged: the pass's check hands over any row it missed.
   */
  onHostnameIssuanceOwed?: (row: HostnameBinding) => Promise<void>;
  /**
   * K-69 (#3540): told about a platform hostname a status write left off `active` (the heal it is
   * owed, #423), after its row is written, so the host can make the heal due on the tenant's alarm.
   * Absent, the scheduled pass heals it. A throw is the host's, and is logged: the pass's check
   * hands over any row it missed.
   */
  onPlatformHostnameHealOwed?: (row: HostnameBinding) => Promise<void>;
  /**
   * The platform's social relay (#1544, `social-relay.ts`): how an Auth Server install is given
   * its own client there. When present, a hostname of such an install becoming active
   * reconciles that install, and the two staff routes under `social-relay` can reconcile one
   * install or all of them. Absent ⇒ nothing here ever calls the relay.
   */
  socialRelay?: SocialRelayOptions;
  /**
   * The platform's base domains — the wildcard-covered zones a PLATFORM hostname is
   * minted under (`substrat.run`, `global.substrat.run`, …). A bind AT or UNDER one of
   * these rides the wildcard cert and goes straight to `active`; anything else is a
   * custom domain and walks issuance. Empty/absent ⇒ every bind is treated as custom
   * (correct for a deployment that mints no platform hostnames).
   */
  platformBaseDomains?: string[];
  /**
   * The CLI version advisory (#971) — what `substrat` reads off every response to nudge
   * a builder whose CLI has fallen behind (`packages/cli/src/version.ts`). The control
   * plane is the authority on whether a CLI is still *compatible*, which npm's `latest`
   * tag is not, so the two values are deployment facts, not package metadata:
   *   `minVersion`    the oldest CLI this platform still accepts pushes from (the floor)
   *   `latestVersion` the newest published CLI
   * Each is emitted only when supplied, as {@link CLI_MIN_VERSION_HEADER} /
   * {@link CLI_LATEST_VERSION_HEADER}. Absent ⇒ no header at all, and a CLI that reads
   * nothing says nothing — a server that stays silent costs nobody anything. Advisory
   * only: this package does not refuse a push below the floor.
   */
  cliAdvisory?: { minVersion?: string; latestVersion?: string };
}

/**
 * Response headers carrying the CLI version advisory (`ControlPlaneApiOptions.cliAdvisory`).
 * The CLI reads these by the same spelling (`packages/cli/src/version.ts`); exported so a
 * host or a test names the header rather than restating the string.
 */
export const CLI_MIN_VERSION_HEADER = 'x-substrat-cli-min-version';
export const CLI_LATEST_VERSION_HEADER = 'x-substrat-cli-latest-version';

// `actor` is the audited subject for every HostAdmin call (staff or builder alike).
// `principal` carries the authz distinction the builder routes read. Both are set by
// the auth middleware; keeping `actor` means every existing route is untouched.
type Vars = {
  actor: PlatformActorId;
  principal: Principal;
  /**
   * The host THIS request writes through (#977): the configured one, or — for a tenant
   * credential minted for a person — its `attributed` view, whose admin rows record that
   * person beside the actor. Per request on the context, never a variable the app closes
   * over, so two concurrent requests on one app cannot write each other's person into a
   * row. A read that audits nothing may still use the configured host directly.
   */
  host: ScopeHost;
  /** `host.admin` of the same request — the spelling every route writes through. */
  admin: HostAdmin;
  /**
   * The error this request answered with, when a route answered it itself instead of throwing
   * (`failedWith`) or `onError` did. The 5xx backstop reads it to attribute the row, and to skip
   * one a step already recorded.
   */
  failure?: unknown;
  /** A step recorded this request's failure with no error object to mark (a literal 5xx). */
  failureRecorded?: true;
  /** #2540: the reference `onError` logged an unhandled 5xx under, which the backstop's row carries. */
  failureReference?: string;
  /** #2540: whose failure `onError` resolved it as (`failureSubject`), so the backstop reads it once. */
  failureSubjectOf?: { vertical: string | null; tenantId: OpsFailureInput['tenantId'] };
  /**
   * #113: the id the host worker minted for this request and answers in `requestId` and the
   * `x-substrat-request-id` header. A failure's reference reuses it, so the caller quotes one id.
   */
  substratInvocationId?: string;
};

/** A failure's reference: the request's own id where the host minted one, else a fresh ULID. */
const referenceOf = (c: Context<{ Variables: Vars }>): string => c.get('substratInvocationId') ?? ulid();

/** What a helper needs of a request: its actor and the host it writes through (#977). */
type ReqCtx = { get: (k: 'actor') => PlatformActorId; var: { host: ScopeHost; admin: HostAdmin } };

/**
 * The directory's classification of a scope that is not primary (#2005), which a verb sends so
 * the store it writes is marked a copy whatever its own marker says; undefined for a primary one.
 */
function copyLineageOf(scope: Pick<Scope, 'kind' | 'forkedFrom'>): ScopeLineage | undefined {
  return isPrimaryScope(scope) ? undefined : { kind: scope.kind, forkedFrom: scope.forkedFrom };
}

/**
 * "This principal is confined to a tenant, and this is not that tenant."
 *
 * The question every `/tenants/:tenantId/…` route asks before it answers. Spelled in
 * terms of CONFINEMENT rather than of a principal kind, because a route that asks
 * `kind === 'builder'` answers fleet-wide for every other confined credential — which
 * is the shape #977 found the dashboard's in.
 */
function outsideTenant(p: Principal, tenantId: TenantId): boolean {
  const pin = confinedTenant(p);
  return pin !== null && pin !== tenantId;
}

/**
 * #1756: a move refused because it would break apps in the scope's own tenant. Carries the
 * listing, because every route that moves a scope pins that tenant in its path, so the caller may
 * read it whole; the counted sentence is the host's (`bindExportBreakRefusal`).
 */
class ExportBreakRefused extends ControlPlaneError {
  constructor(readonly breaks: ExportBreak[]) {
    super(409, bindExportBreakRefusal(breaks));
  }
}

/**
 * K-65 (#3539 part 3): a move between majors, or a bind across them, refused before anything moved.
 * Carries the `reason` its problem document names, so a client tells a stale choice of major from
 * migrations that do not continue, and either from the other 409s.
 */
class MajorMoveRefused extends ControlPlaneError {
  constructor(message: string, readonly reason: string) {
    super(409, message);
  }
}

/**
 * #2577: a serve whose upload carried a DO-class migration, refused its record because another serve
 * changed the serving row's class set or tag during the upload. The runtime's migration tag is now
 * past the record's, so a re-serve diffed from the record names an `old_tag` the runtime refuses:
 * promoting again cannot land, and the record needs repair.
 */
/**
 * #3530 step 4: an environment's serve whose upload added a Durable Object class onto its script,
 * while another serve moved the environment's record. As `ServeRecordBehindScript` is for production.
 */
/**
 * #3530 step 4: how long an environment's serve holds its lease: as long as a preview create's
 * request may run, which is what the serve runs inside.
 */
const ENVIRONMENT_SERVE_LEASE_MS = 15 * 60_000;

class EnvironmentServeBehindScript extends ControlPlaneError {
  constructor(slug: string, name: string) {
    super(
      409,
      `the serving record of the environment '${name}' of '${slug}' changed while this serve's upload added a Durable ` +
        "Object class, so the record's migration tag is behind its script's (#2577)",
    );
  }
}

class ServeRecordBehindScript extends ControlPlaneError {
  constructor(slug: string) {
    super(
      409,
      `the serving record of '${slug}' changed while this serve's upload added a Durable Object class, so the ` +
        "record's migration tag is behind the serving script's (#2577)",
    );
  }
}

/**
 * A carry whose source store kept changing between its export and its bind (#1722, Codex #2008
 * r12): every re-carry from a fresh export found the source changed again before it could bind.
 * Nothing was bound and the destination's copy was dropped, so the caller retries the bind. Typed,
 * so a client tells it from the other 409s: `carrySourceChanged` names the two scripts and how many
 * exports were tried.
 */
class CarrySourceChanged extends ControlPlaneError {
  constructor(
    readonly scopeId: ScopeId,
    readonly from: string,
    readonly to: string,
    readonly attempts: number,
  ) {
    super(
      409,
      `scope ${scopeId}'s store in '${from}' changed while it was being carried to '${to}', on each of ` +
        `${attempts} exports, so nothing was bound (#1722). Retry the bind.`,
    );
  }
}

/** What a route answers beside the sentence of an `ExportBreakRefused`: the listing. */
function exportBreaksOf(e: ControlPlaneError): { exportBreaks?: { affected: ExportBreak[] } } {
  return e instanceof ExportBreakRefused ? { exportBreaks: { affected: e.breaks } } : {};
}

/**
 * A delegated facet answer, normalized — and refused when the vertical that produced it
 * predates #1762.
 *
 * The facet runs inside the vertical holding the scope, on the kernel that vertical was
 * pushed with, and a kernel from before the rule groups a payload field over personal
 * data too — one bucket per email address. It says so by omitting `withheldPersonal`.
 * Such a PAYLOAD grouping is not relayed: no buckets, every event that was not erased
 * counted as withheld, and `withheldReason` saying why. An envelope grouping is a
 * kernel-stamped column, which the old kernel answered correctly, so it passes with the
 * count it could not have withheld anything under — 0 — filled in, as the schema
 * requires.
 *
 * A numeric `withheldPersonal` is trusted as it comes. This guard is for version skew,
 * not a defence against a dishonest vertical: a vertical is tenant code that can already
 * read its own scope, so one that lied here would be disclosing nothing it could not
 * show its own users some other way.
 */
function withholdIfPredatesRule(input: EventFacetInput, answer: EventFacetResult): EventFacetResult {
  if (input.groupBy.kind !== 'payload') return { ...answer, withheldPersonal: answer.withheldPersonal ?? 0 };
  if (typeof answer.withheldPersonal === 'number') return answer;
  return {
    buckets: [],
    erased: answer.erased,
    withheldPersonal: Math.max(0, answer.total - answer.erased),
    withheldReason: 'vertical-predates-rule',
    total: answer.total,
    truncated: false,
  };
}

/**
 * #3721: the promote's refusal for a release that renames the key its installs grant, or null when
 * no tenant it moves is stranded. A confined caller is shown its own tenant's grant by id and every
 * other tenant as a count; staff are shown each tenant's.
 */
export function entitlementRenameAnswer(
  rename: { dropped: string[]; added: string[]; stranded: { tenantId: string; missing: string[] }[] },
  pin: string | null,
): { message: string; extra: Record<string, unknown> } | null {
  if (rename.stranded.length === 0) return null;
  const { visible, otherTenants } = narrowToCaller(rename.stranded, pin);
  const grants = visible.flatMap(({ tenantId, missing }) =>
    missing.map((key) => `substrat entitlements grant ${key} --tenant ${tenantId}`),
  );
  const others = otherTenants
    ? ` ${otherTenants} other workspace(s) are stranded too; their own operators, or staff, grant the key there.`
    : '';
  return {
    message:
      `promotion refused: this version renames the entitlement its installs grant (${rename.dropped.join(', ')} → ` +
      `${rename.added.join(', ')}), and ${rename.stranded.length} workspace(s) it would move hold only the old key, so ` +
      'every operation of their installs would answer not_found after the promote. Nothing was promoted. ' +
      (grants.length ? `Grant the new key first: ${grants.join('; ')}.` : '') +
      others +
      ' Then run `substrat scope provision <scopeId>` for each install, or promote with --ack-entitlement-change ' +
      '(`acknowledge.entitlementChange`) to move them anyway.',
    extra: {
      entitlementRename: {
        dropped: rename.dropped,
        added: rename.added,
        affected: visible,
        ...(otherTenants ? { otherTenants } : {}),
      },
    },
  };
}

/** #2446: the most scopes one promote reads the role state of (`roleStateScopeCap`). */
export const ROLE_STATE_SCOPE_CAP = 500;
/** #2446: how many of those reads are in flight at once. */
const ROLE_STATE_CONCURRENCY = 8;
/** #2446: what a promote answers about the scopes it could not ask for their roles. */
export const ROLE_STATE_UNREAD_NOTE =
  "their deployment predates the role-state read, so this version's roles were not judged against them before the " +
  'promote; their reconcile still refuses a role set it cannot define';

/** #2446: what a promote's role-state read found across the scopes it moves (`releaseRoleRefusalsOf`). */
interface RoleStateJudgement {
  refused: { tenantId: TenantId; scopeId: ScopeId; refusal: string }[];
  /** `detail` is what the deployment said: for the log and staff only. */
  failed: { tenantId: TenantId; scopeId: ScopeId; detail: string }[];
  unread: number;
}

/**
 * #2446: the promote's refusal for a role-state judgement, or null when it passes, as `pin` may
 * read it. A confined caller sees only its own tenant's scopes by id and every other tenant as a
 * count, and never what a deployment answered (that is logged where it was read); staff see all of
 * it. A refusal found (409) is answered ahead of a read that failed (502), since it stands either way.
 */
function roleStateAnswer(
  roles: RoleStateJudgement,
  pin: string | null,
): { status: 409 | 502; message: string; extra: Record<string, unknown> } | null {
  if (roles.refused.length > 0) {
    const { visible, otherTenants } = narrowToCaller(roles.refused, pin);
    // #3721: the sentence shown is one scope's, so it says which: the seat it speaks of is held there.
    const why = visible[0] ? `. In scope ${visible[0].scopeId}: ${visible[0].refusal}` : ', none of them yours';
    return {
      status: 409,
      message:
        `promotion refused: this version's roles cannot be defined in ${roles.refused.length} of the scopes it would move, ` +
        `so their reconcile would be refused there${why}. Nothing was promoted`,
      extra: { roleRefusals: { affected: visible, ...(otherTenants ? { otherTenants } : {}) } },
    };
  }
  if (roles.failed.length > 0) {
    const { visible, otherTenants } = narrowToCaller(roles.failed, pin);
    return {
      status: 502,
      message:
        `the roles of ${roles.failed.length} of the scopes this version would move could not be read, and its roles are ` +
        `judged against them before it moves them. Nothing was promoted; retry the promote`,
      extra: {
        roleStateUnreadable: {
          affected: pin === null ? visible : visible.map(({ tenantId, scopeId }) => ({ tenantId, scopeId })),
          ...(otherTenants ? { otherTenants } : {}),
        },
      },
    };
  }
  return null;
}

/**
 * A fleet-wide report, narrowed to what a caller may see: a confined caller gets its own
 * tenant's rows and a COUNT of the other tenants, never their ids (K-3's forced filter, held on
 * reports that have to be computed fleet-wide). Staff (`pin === null`) get every row.
 */
function narrowToCaller<T extends { tenantId: string }>(
  rows: readonly T[],
  pin: string | null,
): { visible: T[]; otherTenants: number } {
  if (pin === null) return { visible: [...rows], otherTenants: 0 };
  return {
    visible: rows.filter((r) => r.tenantId === pin),
    otherTenants: new Set(rows.filter((r) => r.tenantId !== pin).map((r) => r.tenantId)).size,
  };
}

/**
 * The promote answer's `storeBackfill` (#825), present only when the backfill has something to
 * say, and narrowed to what the caller may see ({@link narrowToCaller}).
 */
function storeBackfillAnswer(
  backfill: { minted: MintedStore[]; error?: string },
  pin: string | null,
): { storeBackfill?: { minted: MintedStore[]; otherTenants?: number; error?: string } } {
  if (!backfill.minted.length && !backfill.error) return {};
  const { visible, otherTenants } = narrowToCaller(backfill.minted, pin);
  return {
    storeBackfill: {
      minted: visible,
      ...(otherTenants ? { otherTenants } : {}),
      ...(backfill.error ? { error: backfill.error } : {}),
    },
  };
}

// -- request schemas ---------------------------------------------------------
// Parse, don't trust: every input crosses Zod at the boundary. The ids stay
// CALLER-SUPPLIED rather than minted here, exactly as the contract has them —
// that is what keeps `createTenant`/`provisionScope` idempotent (§3.3: "safe to
// re-run"). Minting server-side would be friendlier and would silently turn a
// retry into a second tenant. This surface is a transport; it does not invent
// semantics on top of HostAdmin.

const provisionScopeBody = z.object({
  tenantId: tenantIdSchema,
  scopeId: scopeIdSchema,
  slug: z.string().optional(),
  kind: scopeText.optional(),
  name: scopeText.optional(),
  // The registry's grammar, as `resolveScopeRecord` holds it too: null or absent is "no vertical",
  // and an empty string is refused here rather than stored.
  vertical: verticalSlug.nullable().optional(),
  storageShape: storageShape.optional(),
  // The gate: only `global` is accepted until `eu`/`us` enforcement exists (K-32).
  // A request naming a jurisdiction we cannot yet honour is refused at the Zod
  // boundary with 400, rather than recorded as a residency claim with no mechanism.
  jurisdiction: provisionableJurisdiction.optional(),
  // #3625 (K-64): the caller is installing the app for the tenant, so the host refuses it (409) while
  // the app already has a home scope there. Absent: provisioned as before, unjudged.
  install: z.boolean().optional(),
});

const setTenantStatusBody = z.object({ status: tenantStatus });

const provisionInstanceBody = z.object({
  tenantId: tenantIdSchema,
  scopeId: scopeIdSchema,
  owner: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
  config: z.record(z.string(), z.string()).optional(),
  // #3723: the installer's issuer-verified address, so the vertical reserves the owner seat for
  // their sign-in with no first-sign-in window. Passed through as given: the vertical answers
  // `ownerAddressReserved: true`, or refuses with 501 when it cannot reserve, and the caller
  // decides whether to provision again without it.
  ownerEmail: z.string().email().optional(),
});

// A SIBLING scope added to an app the tenant already runs (multi-scope self-serve, M1 of
// multi-scope-manyfold.md). `parentScopeId` is the existing app scope: it authorizes the add
// (the tenant already runs this vertical) and donates the vertical + jurisdiction, so the
// caller can never name a vertical it doesn't already have. `owner` is the vertical-domain
// principal to seat as the new scope's owner (the same person who installed the app).
const addSiblingScopeBody = z.object({
  scopeId: scopeIdSchema,
  parentScopeId: scopeIdSchema,
  owner: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
});

const configureInstanceBody = z.object({
  entries: z.array(z.object({ key: z.string().min(1), value: z.string() })).min(1),
});

const bindHostnameBody = z.object({
  hostname: hostnameSchema,
  tenantId: tenantIdSchema,
  scopeId: scopeIdSchema,
  surface: surfaceName,
  region: hostnameRegion.optional().default(null),
  canonical: z.boolean().optional().default(false),
});

const setHostnameStatusBody = z.object({
  status: hostnameStatus,
  note: z.string().optional(),
});

const listHostnamesQuery = z.object({
  tenantId: tenantIdSchema.optional(),
  scopeId: scopeIdSchema.optional(),
});

// Every GET list below shares ONE pagination convention (contracts pagination.ts):
// keyset over the list's own sort key, `limit` DEFAULTED at this egress (the kernel
// reads stay unbounded for in-process callers — the admin-log precedent, generalized),
// `{ entries, nextCursor }` out. The cursor is the last entry's sort key verbatim.
const pageParams = (c: { req: { query(key: string): string | undefined } }): ListPageQuery =>
  listPageQuery.parse({
    limit: c.req.query('limit'),
    cursor: c.req.query('cursor'),
    order: c.req.query('order'),
  });

/**
 * Page an already-materialized asc-sorted list — for the one read whose principal
 * narrowing runs ABOVE the adapter (`GET /verticals`), where a pushed-down page
 * would terminate early. Same cursor semantics as the keyset reads.
 */
const pageSlice = <T>(rows: T[], page: ListPageQuery, key: (row: T) => string): Page<T> => {
  const found = page.cursor === undefined ? 0 : rows.findIndex((r) => key(r) > page.cursor!);
  const from = found === -1 ? rows.length : found;
  const entries = rows.slice(from, from + page.limit);
  return {
    entries,
    nextCursor: from + page.limit < rows.length ? key(entries[entries.length - 1]!) : null,
  };
};

/** Repeatable query params arrive as `?status=active&status=suspended`. */
const listScopesQuery = z.object({
  tenantId: tenantIdSchema.optional(),
  status: z.array(scopeStatus).optional(),
  vertical: z.string().optional(),
});

const fleetMigrationsQuery = z.object({ vertical: z.string().min(1).optional() });

// -- vertical + version registry bodies (#31; orchestration.md §5.6) --------
// Each route below is a thin pass-through to a built `HostAdmin` method — the
// registry data model, admission and the digest-diff promotion gate already exist
// (registry.ts + both adapters). This surface exposes them; it adds no policy of its
// own. The `deploy` route (the uploader) is deliberately absent — that is Phase 2.

const rejectVersionBody = z.object({ note: z.string().min(1) });

const promoteVersionBody = z.object({
  versionId: z.string().min(1),
  // The two human checkpoints: promotion refuses a changed permission/migration
  // digest unless the matching flag is set. Optional because an unchanged digest
  // needs no acknowledgement.
  acknowledge: promotionAcknowledgement.optional(),
  // K-65 (#3539 part 2): on the promote that releases a listed app's new major, the date the major
  // it supersedes stops being served. At least 90 days on (`majorEndRefusal`); omitted, 90 days.
  earlierMajorEndsAt: z.string().min(1).optional(),
  // K-65 (#3539): release the version into this earlier major, on the script it is served from,
  // instead of moving prod. Its label must be in that major; every gate is judged against the
  // version that script runs.
  earlierMajor: z.number().int().nonnegative().optional(),
});

const bindScopeVersionBody = z.object({
  versionId: z.string().min(1),
  // Fork-before-promote (preview-and-snapshots.md §4): snapshot the pre-migration
  // data first when this bind crosses a migration-digest boundary. Optional and
  // ignored on a code-only rebind — the digest compare is the gate, not the flag.
  snapshot: z.boolean().optional(),
  // #1756: a bind that drops or re-versions an export an app in this tenant imports is
  // refused unless acknowledged — the promote gate's `exportBreak`, for one install.
  acknowledge: bindAcknowledgement.optional(),
});

const rebindScopeVerticalBody = z.object({
  // The FULL registry id of the target lineage (e.g. `substrat-9yjbbn/manyfold`) —
  // staff address lineages by their exact id, never through a workspace prefix.
  vertical: z.string().min(1),
  // Cross-lineage migration histories are independent (#389): the digest gate below
  // refuses the rebind unless the scope's bound version and the target's serving
  // version carry the SAME migration digest — or the operator acknowledges having
  // read both migration surfaces. Same discipline as a promote's `--ack-migrations`.
  ackMigrations: z.boolean().optional(),
  // (#2347: the acknowledgement names the review it answers, `acknowledge.review`, as a
  // promote's does; an `ackMigrations` without one is refused where the digests differ.)
  // Rebind the DIRECTORY only — no export/restore. For a scope whose source script
  // predates the `/internal/export` surface (#236) and so cannot be dumped at all.
  // The data is not deleted: it stays on the source script, which remains the
  // backout copy exactly as in a carried rebind. The scope must be re-provisioned
  // on the target afterwards (`/verticals/:slug/instances` is idempotent, K-31).
  abandonData: z.boolean().optional(),
  // #1756: within one lineage the rebind is an adopt, refused when it breaks an app in the tenant.
  // #2347: `review`, the rebind review `ackMigrations` answers (`GET …/rebind-review`).
  acknowledge: rebindAcknowledgement.optional(),
});

// #1756: an adopt moves the scope onto what its vertical serves, and is refused when that breaks
// an app in the tenant. The body is optional, as it always was.
const adoptServingBody = z.object({ acknowledge: bindAcknowledgement.optional() });
// The BULK form starts a run over every still-legacy scope of a vertical, so it reads its body
// strictly (`readJsonBody`); the single-scope form above keeps the lenient parse it always had.
const adoptVerticalServingBody = adoptServingBody.strict();
/**
 * K-65 (#3539 part 3): the major an install moves to. Named by the caller, so the move goes where its
 * tenant chose and no further: a newer release since the choice is refused rather than taken.
 */
const adoptMajorBody = z.object({
  major: z.number().int().nonnegative(),
  acknowledge: bindAcknowledgement.optional(),
}).strict();

// A snapshot request (preview-and-snapshots.md §3/§9). `expiresAt` opts into the GC
// sweep; absent = pinned until deliberately deleted. `kind` defaults to 'archive'.
const snapshotScopeBody = z.object({
  kind: z.string().min(1).optional(),
  expiresAt: z.string().datetime({ offset: true }).optional(),
});
// D-69 (#2854), read only where `snapshotStoreJobs` is on: the fork a snapshot handed to a job is
// making, to ask where it got to and, once its stores are staged, to finish it.
const snapshotContinuationBody = z.object({ snapshotId: scopeIdSchema.optional() });

// Move a fork's GC deadline (#3314): an instant, or `null` to pin it until deliberately deleted.
// The key is required, so an empty body is a 400 rather than a silent pin.
const scopeExpiresAtBody = z.object({ expiresAt: z.string().datetime({ offset: true }).nullable() }).strict();

// A reap request (#493). `backup` is deliberately TRI-STATE, not a defaulted boolean:
//   true      — back up or refuse (the console always sends this, so a control plane
//               deployed without a backup store fails loudly instead of quietly wiping)
//   false     — the explicit "I accept an unrecoverable wipe"
//   undefined — back up if a store is configured, proceed without one if not, which is
//               what keeps every pre-#493 caller (and self-host) working unchanged
const reapScopeBody = z
  .object({
    backup: z.boolean().optional(),
  })
  .strict();

/**
 * Read the JSON body of a route whose default is an ACT (a reap, a bulk adoption, a fleet
 * repair), under one grammar. The old `await c.req.json().catch(() => ({}))` turned a body
 * that did not parse into the defaults, so a body of `{"backup": true` (cut short on the wire)
 * ran the action it was cut short of describing.
 *
 * **Only a ZERO-LENGTH body takes the defaults.** Any other body must hold a JSON value, or it
 * is a 400. That is deliberately not "an empty-looking body": a body of whitespace, or of a
 * byte-order mark and nothing else, is a request that did not arrive intact, and reading it as
 * "no body" would run the default act on it (a tenant reap of ` \t\n ` reaped with no backup).
 * So the check is on the BYTES, before any decoding or trimming, and a leading BOM is stripped
 * only so that JSON following it can parse. Do not "simplify" this to `text.trim() === ''`.
 *
 * The schema decides the rest. One that guards an act is `.strict()`, so a misspelt key is
 * refused rather than dropped.
 */
async function readJsonBody<S extends z.ZodType>(
  c: { req: { arrayBuffer(): Promise<ArrayBuffer> } },
  schema: S,
): Promise<z.output<S>> {
  const bytes = await c.req.arrayBuffer();
  let raw: unknown = {};
  if (bytes.byteLength > 0) {
    // `ignoreBOM: true` KEEPS the mark in the string; the default decoder would drop it and
    // let a BOM-only body decode to '' and look empty.
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes).replace(/^\uFEFF/, '');
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ControlPlaneError(400, 'the body is not valid JSON');
    }
  }
  return schema.parse(raw);
}

// A directory-restore request (#40). `capturedAt` addresses the copy — there is one
// directory, so that is its whole address. `overwrite` is the guard against the
// dangerous case: replaying a restore onto a control plane that already recovered.
const restoreDirectoryBody = z.object({
  capturedAt: z.string().min(1),
  overwrite: z.boolean().optional(),
});

/**
 * How a stored backup is named in the admin log and to callers: the route that restores
 * it (#2839), which every backup can take, whereas only one stored in a single entry can be
 * read whole. Store-neutral by construction — the R2 key scheme stays private to the store —
 * so an operator reading a reap entry gets an address they can use, rather than a bucket
 * path they would have to know the platform's internals to use.
 */
function backupRefOf(b: ScopeBackup): string {
  return `/tenants/${b.tenantId}/scopes/${b.scopeId}/backups/${b.capturedAt}/restore`;
}

/** The tables whose rows a host judges a load's roles by (#2555): the role definitions and their seats. */
const ROLES_TABLE = '_substrat_roles';
const TUPLES_TABLE = '_substrat_tuples';

/**
 * What a host judges a backup restored from its entries by (#2839): every table's schema, with the
 * rows of the role definitions and of the role seats only, as the entries leave them in order (a
 * change batch replaces a row by its rowid, deletes by rowid, or replaces a table read whole). The
 * scope's data stays at the deployment; this holds no more than the roles a load would apply.
 */
function rolesJudgedOf() {
  const schemas = new Map<string, ScopeDumpTable>();
  const rows = new Map<string, Map<number | string, unknown[]>>();
  let unkeyed = 0;
  const judged = (t: ScopeDumpTable, row: readonly unknown[]): boolean =>
    t.name === ROLES_TABLE || (t.name === TUPLES_TABLE && String(row[t.columns.indexOf('relation')]).startsWith('role:'));
  const take = (t: ScopeDumpPageTable, replace: boolean) => {
    if (t.name !== ROLES_TABLE && t.name !== TUPLES_TABLE) return;
    const held = replace ? new Map<number | string, unknown[]>() : (rows.get(t.name) ?? new Map<number | string, unknown[]>());
    t.rows.forEach((row, i) => {
      const key = t.rowids?.[i] ?? `u${unkeyed++}`;
      if (judged(t, row)) held.set(key, row);
      else held.delete(key);
    });
    rows.set(t.name, held);
  };
  return {
    page(tables: readonly ScopeDumpPageTable[]) {
      for (const { rows: _, rowids: __, ...schema } of tables) {
        if (!schemas.has(schema.name)) schemas.set(schema.name, { ...schema, rows: [] });
      }
      for (const t of tables) take(t, false);
    },
    changes(tables: readonly ScopeDumpChange[]) {
      for (const { deleted, ...t } of tables) {
        for (const id of deleted) rows.get(t.name)?.delete(id);
        take(t, !t.rowids);
      }
    },
    tables(): ScopeDumpTable[] {
      return [...schemas.values()].map((t) => ({ ...t, rows: [...(rows.get(t.name)?.values() ?? [])] }));
    },
  };
}

// A per-PR preview request (preview-and-snapshots.md §2/§9 — the "run a new version
// against a fork of prod" slice). `tag` is a short DNS-safe label (`pr-123`): it names
// the preview both in its scope slug (`<vertical>--<tag>`) and in its hostname
// (`<label>--<tag>.<base>`), so lookup + teardown are by tag, not scope id. `versionId`
// is the just-pushed PR version to bind (a private vertical's push self-admits, so this
// is a self-serve bind — no admission relaxation). Idempotent on (tenant, vertical, tag):
// a re-run rebinds the new version onto the SAME fork so successive PR pushes roll their
// migrations forward on one copy (§4); `refresh` forces a fresh fork from prod instead.
const createPreviewBody = z.object({
  tag: z
    .string()
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, 'tag must be a short DNS-safe label, e.g. pr-123'),
  versionId: z.string().min(1),
  sourceScopeId: scopeIdSchema.optional(),
  // Clean-room (#509 ask (b)): provision an EMPTY scope instead of forking prod — so a
  // vertical's FIRST environment can be a throwaway preview, exactly when a fork has nothing
  // to copy. Mutually exclusive with `sourceScopeId`; a `--tag`'s reuse keeps whichever it was.
  empty: z.boolean().optional(),
  // A SEEDED clean room (#3108): the version's sample world is seated in the empty scope, and its
  // people sign in by picking a persona at the control plane's persona issuer. Needs `empty`.
  seed: z.boolean().optional(),
  // Hours until the GC sweep may reap the fork. Absent = the 72h default; an explicit
  // `null` pins the fork until it is deliberately deleted — a long-lived preview
  // environment (a `--tag dev` scope CI re-pushes to). The deadline is (re)applied on
  // every create, reuse included, so activity keeps a preview alive (§9).
  ttlHours: z.number().int().positive().max(720).nullable().optional(),
  surface: surfaceName.optional(),
  refresh: z.boolean().optional(),
  // #2450 step 2: the caller can take a 202 and call again. A copy too large to finish in this
  // request then moves in the background, and the 202 says how far it got; the same call, repeated,
  // finishes the preview once it is done. A caller that does not say so is answered as before.
  async: z.boolean().optional(),
  // #2450: this call follows a 202 that named this call's own version, so it continues that copy and
  // never starts one: it answers the copy's progress, finishes it once it is done, or says it is gone.
  // A call after a 202 naming another push's copy (one being finished) is not a poll: it may start its own.
  poll: z.boolean().optional(),
  // #3232: a fork copies a SAMPLE of its source: the newest `sample` rows of each table, among those
  // whose parents it keeps, and the spine that follows them. A fresh fork only: a push to an existing
  // preview carries the preview's own data, whatever it was forked as.
  sample: scopeDumpSample.shape.rows.optional(),
  // #3232: the cost cap. A fresh fork estimates the rows it would copy before it copies anything, and
  // is refused (413, the estimate in the refusal) above `maxRows`.
  maxRows: z.number().int().positive().optional(),
  // #3232: with `maxRows`, a fork over the cap copies a sample of this many rows per table instead of
  // being refused, and is refused only when that sample is over the cap too.
  sampleOverCap: scopeDumpSample.shape.rows.optional(),
  // #3638 (D-83): when `tag` names one of the app's environments, the checkpoints this push
  // acknowledges in that environment alone, and the review they answer, read against the version the
  // environment serves. Refused for any other tag: an ordinary preview has no checkpoints.
  acknowledge: environmentServeAcknowledgement.optional(),
});

const listRolesQuery = z.object({
  tenantId: tenantIdSchema.optional(),
  // Free-form: a module id or 'vertical'. Not narrowed to the source union here
  // — an unknown source should return nothing, not 400. The console offers only
  // sources it has seen.
  source: z.string().optional(),
});

const auditLogQuery = z.object({
  tenantId: tenantIdSchema.optional(),
  scopeId: scopeIdSchema.optional(),
  actor: z.string().optional(),
  action: z.array(adminAction).optional(),
  since: z.string().optional(),
  until: z.string().optional(),
  // The shared page fields (contracts pagination.ts). Defaulted, not merely capped:
  // the admin log is append-only and never swept (the retention decision — it is the
  // compliance witness, control-plane.md §4.4/§4.8), so it only grows. An unbounded
  // `GET /admin-log` would dump the whole table; a default page keeps the external
  // read bounded while `nextCursor` still walks the entire log. The KERNEL call stays
  // deliberately unbounded (an in-process caller that wants everything asks for
  // everything) — only the HTTP egress vectors are bounded by default.
  ...listPageQuery.shape,
});

/**
 * The K-35 denial-log filter (#867). Bounded by default like every other HTTP read
 * here: the log's volume is attacker-influenceable by design (a probing client mints
 * rows), so an unbounded `GET` is exactly the wrong default.
 *
 * The DECODER half of contracts' `denialFilterParams` (#971), and deliberately not the
 * same schema: a query param arrives as a string, so `limit` is coerced here and given
 * this route's own default, which the filter itself must not carry. What the two DO owe
 * each other is the field set — Zod strips an unknown key, so a field added to the
 * filter and sent by every client would be dropped here in silence. Exported (not from
 * `index.ts` — this is not public surface) so `api.test.ts` can pin that.
 */
export const denialLogQuery = z.object({
  actor: z.string().optional(),
  permission: z.string().optional(),
  operation: z.string().optional(),
  since: z.string().optional(),
  until: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(DENIAL_LIMIT_MAX).default(DEFAULT_DENIAL_LIMIT),
  // Which bucketing the summary answers with (#1456); the row read ignores it.
  groupBy: denialGroupBy.optional(),
});

const opsFailuresQuery = z.object({
  tenantId: tenantIdSchema.optional(),
  scopeId: scopeIdSchema.optional(),
  vertical: z.string().optional(),
  // The version-registry id — the release-health narrowing (#1231).
  version: z.string().optional(),
  operation: z.string().optional(),
  // Exact match — the lookup a CI log's `reference = <id>` line lands on.
  reference: z.string().optional(),
  // The taxonomy code — the error-shape narrowing an issues view groups by (#1233).
  code: errorCode.optional(),
  since: z.string().optional(),
  until: z.string().optional(),
  // Bounded by default exactly as /admin-log, and for the same reason.
  ...listPageQuery.shape,
});

// The fleet connection-health read (#1690). `status` is the DERIVED health state, not the
// stored `Connection.status`. Paged like every HTTP list read; the cursor is a connection id.
const connectionHealthQuery = z.object({
  status: connectionHealthState.optional(),
  provider: connectionProvider.optional(),
  tenantId: tenantIdSchema.optional(),
  // Free text, matched case-insensitively against the row's own fields BEFORE paging, so
  // a search finds a row on any page rather than only the ones a console has loaded.
  q: z.string().trim().min(1).max(200).optional(),
  limit: listPageQuery.shape.limit,
  cursor: listPageQuery.shape.cursor,
  // The walk is ascending by connection id, only. A `desc` is refused rather than
  // silently ignored: a caller would otherwise read ascending pages as descending ones.
  order: z.literal('asc').optional(),
});

/** The dead-letter window (#1690) — a week, the same horizon as the stale window. */
const CONNECTOR_DEAD_LETTER_WINDOW_DAYS = 7;
/** The per-provider read bound: past it the count is a floor, and says so (`capped`). */
export const CONNECTOR_DEAD_LETTER_CAP = 200;

/**
 * `/platform-requests/backlog` (#1690 §2) rides the SAME window and per-kind bound as the
 * connector dead-letter count above — one incident horizon, one honestly-capped read, for
 * every fleet-wide "how much has given up lately" number this API answers.
 */
const PLATFORM_REQUEST_BACKLOG_WINDOW_DAYS = CONNECTOR_DEAD_LETTER_WINDOW_DAYS;
const PLATFORM_REQUEST_BACKLOG_CAP = CONNECTOR_DEAD_LETTER_CAP;

// The issues read (#1233). No cursor by design: grouping IS the compression —
// cardinality is the number of distinct failure shapes — and `limit` bounds it.
const issuesQuery = z.object({
  status: issueStatus.optional(),
  operation: z.string().optional(),
  code: errorCode.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

// The lifecycle verdict (#1233). The fingerprint rides in the BODY, not the path:
// it embeds U+001F by construction, and a path segment would force every caller
// through percent-encoding it can get subtly wrong.
const issueStatusUpdate = z.object({
  fingerprint: z.string().min(1),
  status: issueStatusInput,
});

// The findings read (#1748), keyset-paged (#2198). `limit` stays optional with the kernel's own
// default (100) rather than `listPageQuery`'s 20, so a caller that sends nothing gets the page it
// always got. `tenantId` is forced for a confined principal.
const findingsQuery = z.object({
  tenantId: tenantIdSchema.optional(),
  status: findingStatus.optional(),
  kind: findingKind.optional(),
  limit: z.coerce.number().int().min(1).max(FINDINGS_LIMIT_MAX).optional(),
  cursor: listPageQuery.shape.cursor,
});
const findingStatusUpdate = z.object({ status: findingStatusInput }).strict();
const findingRulesQuery = z.object({
  active: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/**
 * A TENANT-LEVEL role assignment under an addressed tenant (#1343) — which is
 * what a team membership is, and all this surface does.
 *
 * `scopeId` is deliberately absent, and `.strict()` REFUSES one rather than
 * stripping it. An earlier draft accepted a body `scopeId` and pinned only the
 * tenant from the path, which pins nothing: `assignRole` addresses a scope DO
 * directly when the node carries a scope (`writeScopeTuple` → `scopeStub(scopeId)`,
 * no tenant cross-check anywhere below it), so a body naming another tenant's
 * scope would have written a role tuple into it. Silently stripping the field
 * would be almost as bad — a caller who believes they scoped an assignment and
 * silently got a tenant-wide one is worse off than one who got a 400.
 *
 * If scope-level assignment is ever needed it wants its own route under
 * `/tenants/:tenantId/scopes/:scopeId/role-assignments`, deriving the node from
 * the PATH after `getScopeRecord(actor, tenantId, scopeId)` returns — the K-3
 * cross-check every other scope-addressed route here already performs.
 */
const tenantRoleAssignmentBody = z
  .object({
    principalId: principalIdSchema,
    roleKey: roleKeySchema,
  })
  .strict();

/**
 * The schedule kill switch's body (#1666) — the module and the reason. The node comes
 * from the PATH, after the K-3 cross-check, for the reason `tenantRoleAssignmentBody`
 * spells out; `.strict()` so a body that tried to name one is refused, not stripped.
 */
const systemSwitchBody = systemSwitch.pick({ moduleId: true, reason: true }).strict();

/**
 * The fleet read's filter (#1674). `position` defaults to `off` — "what is switched off
 * across the fleet" is the question the route exists for — and `all` asks for both. Paged
 * by `operationId`, ascending by default (oldest switch first, as the admin log reads).
 */
const systemSwitchesQuery = z.object({
  position: z.enum(['on', 'off', 'all']).default('off'),
  tenantId: tenantIdSchema.optional(),
  scopeId: scopeIdSchema.optional(),
  moduleId: systemSwitch.shape.moduleId.optional(),
  vertical: z.string().min(1).optional(),
  ...listPageQuery.shape,
});

/** The peer kill switch's body (#1706) — the tenant and scope come from the path. */
const peerSwitchBody = peerSwitch.pick({ vertical: true, reason: true }).strict();

/** A new org under an addressed tenant (#1343) — `tenantId` comes from the path. */
const tenantOrgBody = createOrgInput.omit({ tenantId: true });

const sweepRunsQuery = z.object({
  kind: sweepRunKind.optional(),
  unit: z.string().optional(),
  outcome: sweepRunOutcome.optional(),
  tenantId: tenantIdSchema.optional(),
  scopeId: scopeIdSchema.optional(),
  vertical: z.string().optional(),
  connectionId: z.string().optional(),
  since: z.string().optional(),
  until: z.string().optional(),
  // Bounded by default exactly as /ops-failures, and for the same reason.
  ...listPageQuery.shape,
});

const modelUsageQuery = z.object({
  tenantId: tenantIdSchema.optional(),
  scopeId: scopeIdSchema.optional(),
  vertical: z.string().optional(),
  model: z.string().optional(),
  since: z.string().optional(),
  until: z.string().optional(),
  ...listPageQuery.shape,
});

/** Inclusive UTC days for `GET /model-usage/reconciliation`; both default to yesterday. */
const modelReconciliationQuery = z.object({
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** The most days one reconciliation read covers: each is a ledger walk and a GraphQL read. */
export const MODEL_RECONCILIATION_MAX_DAYS = 14;

/** The summary window: a half-open `[since, until)`; defaults to the current calendar month so far. */
/**
 * One line for a model call no drain carries (`POST /model-usage`). `requestId` is the ledger's
 * dedupe key, so the caller names it from its own unit of work and a retry writes nothing.
 */
const modelUsageRecord = z.object({ requestId: z.string().min(1).max(128), line: modelUsageLine }).strict();

const modelUsageSummaryQuery = z.object({
  tenantId: tenantIdSchema.optional(),
  since: z.string().optional(),
  until: z.string().optional(),
});

/**
 * The margin over list price on platform-provided model calls, whole percent: the markup
 * schedule's seeded `model-calls` row (30%, the owner's rate of 2026-11-21, #3316), read from the
 * seed rather than restated. The ledger's reads price from the schedule itself, a tenant's own
 * row and a dated change included; this is the rate only for a host that keeps no schedule.
 */
export const DEFAULT_MODEL_MARGIN_PERCENT: number = markupPercentFor(MARKUP_SEED, {
  tenantId: null,
  dimension: 'model-calls',
  kind: 'live',
  day: MARKUP_SEED_EFFECTIVE_FROM,
})!;
/**
 * The markup schedule a read prices from (#3316): every row, or the rows that can price one
 * tenant. Null from a host that keeps no schedule, whose reads fall back to the fixed rate.
 */
async function markupScheduleFor(admin: HostAdmin, actor: PlatformActorId, tenantId?: TenantId): Promise<MarkupRow[] | null> {
  if (!admin.listMarkup) return null;
  return admin.listMarkup(actor, tenantId ? { tenantId } : undefined);
}

/** The platform's `model-calls` rate on `at`'s day: the summary's headline rate. */
function platformModelMarginFor(markup: readonly MarkupRow[] | null, at: string, fallback: number): number {
  const percent = markup ? markupPercentFor(markup, { tenantId: null, dimension: 'model-calls', kind: 'live', day: at.slice(0, 10) }) : null;
  return percent ?? fallback;
}

/**
 * The most review lines one tenant's metered-usage read folds. A tenant's reviews are capped far
 * below it at intake (50 kept in 30 days), so reaching it marks the figure a lower bound.
 */
export const REVIEW_USAGE_READ_MAX = 500;

// -- the tenant-scoped credential's confinement (#977) ----------------------
//
// A `tenant` principal (tenant-token.ts) has the dashboard's CAPABILITY and ONE
// tenant's reach. Which is which is decided here, not by the dashboard: this is the
// whole point of the issue, whose complaint was that the narrowing lived in the
// caller and so held only as long as every one of its ~90 call sites was right.
//
// Default-deny, same reflex as BUILDER_ROUTES: a route not listed 403s, so
// forgetting one costs a dashboard feature — visibly — and never an escalation.
//
// Each entry declares HOW its tenant is named, because "the pin matches" is only
// authz when the route's answer is actually determined by the thing being matched:
//
//   'path'    the `/tenants/:tenantId/…` segment IS the subject. Structural: there
//             is no fleet-wide answer for a forgotten filter to fall back to.
//   'query'   a `?tenantId=` the route already forces its answer through. REQUIRED
//             here, not merely checked — these routes answer fleet-wide when it is
//             absent, which is exactly the leak, so absent is a refusal.
//   'catalog' `?ownerTenant=`/`?visibleTo=` on GET /verticals: one of the two must
//             be present and be the pin. `visibleTo` legitimately also returns
//             PUBLISHED verticals owned by others — that is the install catalog,
//             which is meant to be visible to every tenant, and the handler's own
//             filter is what bounds it.
//   'body'    a `tenantId` (or `id`, creating the tenant) in the JSON body.
//   'owner'   the route addresses a vertical or a hostname, and its tenant is a
//             fact about the REGISTRY, not about the request. The handler narrows
//             by ownership — `confinedTenant`, the same check a builder gets — and
//             a route is listed here only once that check is in it.
//
// Whatever the mechanism, the `namedTenants` sweep below ALSO refuses any request
// that names some OTHER tenant anywhere the middleware can see it. Defence in depth:
// the pin check is what each entry rests on, and the sweep is what catches a second
// tenant id riding along in a place the entry did not think about.
type TenantPin = 'path' | 'query' | 'catalog' | 'body' | 'owner';
const TENANT_ROUTES: readonly { method: string; re: RegExp; pin: TenantPin }[] = [
  { method: 'GET', re: /\/verticals\/[^/]+\/email-sender$/, pin: 'owner' },
  { method: 'POST', re: /\/verticals\/[^/]+\/email-sender$/, pin: 'owner' },
  // #3358: the app's Workers trace rates, which its owner pays for.
  { method: 'GET', re: /\/verticals\/[^/]+\/trace-sampling$/, pin: 'owner' },
  { method: 'POST', re: /\/verticals\/[^/]+\/trace-sampling$/, pin: 'owner' },
  // One tenant's own path, route by route (#977). It used to be ONE catch-all entry per
  // method — `/tenants/<pin>/…` cannot address another tenant's row, so it looked safe —
  // but a path that is confined is not a route that is harmless: it reached entitlement
  // self-grant, the tenant's own status and admission, and the staff-only redrain doors,
  // none of which the dashboard calls. The pin says WHOSE rows; this list says WHICH
  // acts, and a route the dashboard does not issue is reach nobody asked for. The
  // dashboard's `credential-reach` test holds the other direction — every route its
  // authority seam issues is on this list — so a new call site fails in its own PR.
  //
  // The tenant row: read it, rename it. Not `/status` — suspending or admitting a
  // tenant is the platform's act, not the tenant's.
  { method: 'GET', re: /\/tenants\/[^/]+$/, pin: 'path' },
  { method: 'PATCH', re: /\/tenants\/[^/]+$/, pin: 'path' },
  // Integrations (#605/#726): connections, their grants, the consent round's verify.
  { method: 'GET', re: /\/tenants\/[^/]+\/connection-grants$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/connections$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/connections\/calls$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/connections$/, pin: 'path' },
  // #3410: the end of a scope's own consent round; the signed state must name the path's tenant too.
  { method: 'POST', re: /\/tenants\/[^/]+\/connections\/consented$/, pin: 'path' },
  { method: 'DELETE', re: /\/tenants\/[^/]+\/connections\/[^/]+$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/connections\/[^/]+\/activity$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/connections\/[^/]+\/credential$/, pin: 'path' },
  // #2100: the PUBLIC certificate a connection signs in with — same pin as the credential view.
  { method: 'GET', re: /\/tenants\/[^/]+\/connections\/[^/]+\/certificate$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/connections\/[^/]+\/verify$/, pin: 'path' },
  // #2343: a mail connection's test send. The dashboard sends it only to the signed-in person.
  { method: 'POST', re: /\/tenants\/[^/]+\/connections\/[^/]+\/send-test$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/connections\/[^/]+\/senders$/, pin: 'path' },
  // #3221: which of the tenant's connections an install's checkouts go through.
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/connections\/[^/]+\/choice$/, pin: 'path' },
  { method: 'PUT', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/connections\/[^/]+\/choice$/, pin: 'path' },
  // #2611: one app's mail-in address — read it, and request, rotate or revoke it.
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/mail-in$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/mail-in$/, pin: 'path' },
  // A vertical's mailed connect links (connections.md §3.5.4): the consent landing's liveness
  // read, the callback's spend and its undo, and the integrations card's list and revoke.
  { method: 'GET', re: /\/tenants\/[^/]+\/connect-links$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/connect-links\/[^/]+$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/connect-links\/[^/]+\/consume$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/connect-links\/[^/]+\/restore$/, pin: 'path' },
  { method: 'DELETE', re: /\/tenants\/[^/]+\/connect-links\/[^/]+$/, pin: 'path' },
  // Members: identity links mirrored from the dashboard, orgs, role assignments.
  { method: 'GET', re: /\/tenants\/[^/]+\/identities$/, pin: 'path' },
  { method: 'PUT', re: /\/tenants\/[^/]+\/identities$/, pin: 'path' },
  { method: 'DELETE', re: /\/tenants\/[^/]+\/identities\/[^/]+$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/orgs$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/orgs$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/role-assignments$/, pin: 'path' },
  { method: 'DELETE', re: /\/tenants\/[^/]+\/role-assignments$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/entitlements$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/metered-usage$/, pin: 'path' },
  // #3316: the team's platform usage at the platform's price. The handler returns prices only.
  { method: 'GET', re: /\/tenants\/[^/]+\/platform-usage$/, pin: 'path' },
  // An install's entitlement. The handler narrows WHICH key a tenant credential may
  // grant (`tenantGrantableEntitlement`): the pin alone would let it grant itself any.
  { method: 'PUT', re: /\/tenants\/[^/]+\/entitlements\/[^/]+$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/cross-vertical\/edges$/, pin: 'path' },
  // #2953: a vertical's project repository, and the CI setup naming the connected one as it. The
  // handler also holds the vertical to the path's tenant: owned by it, or unregistered under its slug.
  { method: 'GET', re: /\/tenants\/[^/]+\/verticals\/[^/]+\/repository$/, pin: 'path' },
  { method: 'PUT', re: /\/tenants\/[^/]+\/verticals\/[^/]+\/repository$/, pin: 'path' },
  // #1334: the team's own lake events. The handler adds the window rule for this credential.
  { method: 'GET', re: /\/tenants\/[^/]+\/lake\/events$/, pin: 'path' },
  // #3628: one trace in the tenant's own apps — the tenant forced through `?tenantId=`.
  { method: 'GET', re: /\/observability\/trace$/, pin: 'query' },
  // Findings (#1748): the tenant's inbox, its verdicts and its suppress rules. The dashboard
  // checks WHO inside the tenant may read or act (its findings permissions) before calling.
  { method: 'PUT', re: /\/tenants\/[^/]+\/findings\/[^/]+\/status$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/finding-rules$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/finding-rules$/, pin: 'path' },
  { method: 'DELETE', re: /\/tenants\/[^/]+\/finding-rules\/[^/]+$/, pin: 'path' },
  // Scopes: provision, read, and the lifecycle acts the Data and Deployments tabs offer.
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+$/, pin: 'path' },
  { method: 'DELETE', re: /\/tenants\/[^/]+\/scopes\/[^/]+$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/binding-impact$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/bookmarks$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/cause$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/dead-letters$/, pin: 'path' },
  // #3474: the app's delivery-broker dead letter, read WITH content on this credential, and resent or
  // discarded. The dashboard checks who inside the tenant may (its dead-letter permission) first.
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/broker\/dead-letters$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/broker\/dead-letters\/(?:resend|discard)$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/denials$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/denials\/summary$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/effects$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/export$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/facets$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/history$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/intents$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/invocation$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/migrations$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/owner-seat$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/peer-grants$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/peer-bindings$/, pin: 'path' },
  { method: 'PUT', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/peer-bindings$/, pin: 'path' },
  // The peer switch (#1706): on is POST, off is DELETE, on the tenant's own scope.
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/peer-grants$/, pin: 'path' },
  { method: 'DELETE', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/peer-grants$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/snapshots$/, pin: 'path' },
  // D-74: one data subject's package, the team's own answer to an access request. The dashboard
  // checks `dashboard:subject-access` (owner, admin) before calling. Not `/shred`: erasure stays staff's.
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/subjects\/[^/]+\/access$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/tables$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/tables\/[^/]+$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/activate$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/archive$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/configure$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/import-cursor$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/lifecycle-flow$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/operation-series$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/owner-claim$/, pin: 'path' },
  // An installed vertical's members (#1150): the roster, an invite, a role move, a removal.
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/members$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/members$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/members\/[^/]+\/role$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/members\/[^/]+\/remove$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/query$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/reap$/, pin: 'path' },
  // K-65 (#3539 part 3): the installing tenant moves its install to a newer major, and reads the
  // notice that tells it one is there, and about each update within its major.
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/adopt-major$/, pin: 'path' },
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/release-notice$/, pin: 'path' },
  // #3611: before an install, the apps the version it would bind names, and which this tenant has.
  { method: 'GET', re: /\/tenants\/[^/]+\/install-preflight$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/rebind-vertical$/, pin: 'path' },
  // #2347: the review a rebind's migration acknowledgement answers; visible exactly as the rebind is.
  { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/rebind-review$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/restore$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/rewind$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/snapshots$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/suspend$/, pin: 'path' },
  { method: 'POST', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/version$/, pin: 'path' },
  // Create the tenant's own directory row (idempotent) — `id` is the pin.
  { method: 'POST', re: /\/tenants$/, pin: 'body' },
  // Provision an app + materialize its instance.
  { method: 'POST', re: /\/scopes$/, pin: 'body' },
  { method: 'POST', re: /\/verticals\/[^/]+\/instances$/, pin: 'body' },
  // Mint the tenant's CI push token. Note what is NOT here: `/tenant-tokens`. A
  // tenant credential cannot mint another, for itself or for anyone — the mint
  // stays staff-only, so this credential can never widen its own reach.
  { method: 'POST', re: /\/push-tokens$/, pin: 'body' },
  // The forced-filter reads: the route refuses without a tenantId and answers only
  // that tenant's rows.
  //
  // `GET /scopes` is the one the dashboard leans on hardest — the Data tab's scope
  // switcher and the whole Move/Retire flow (#1593) read it — and it is the one a
  // path-shaped reading of this list would miss, because it names its tenant in a
  // query while every other scope route names it in the path.
  { method: 'GET', re: /\/scopes$/, pin: 'query' },
  { method: 'GET', re: /\/admin-log$/, pin: 'query' },
  { method: 'GET', re: /\/ops-failures$/, pin: 'query' },
  { method: 'GET', re: /\/sweep-runs$/, pin: 'query' },
  { method: 'GET', re: /\/findings$/, pin: 'query' },
  { method: 'GET', re: /\/service-refs$/, pin: 'query' },
  { method: 'GET', re: /\/observability\/tenant-metrics$/, pin: 'query' },
  { method: 'GET', re: /\/observability\/tenant-metrics-series$/, pin: 'query' },
  { method: 'GET', re: /\/observability\/tenant-logs$/, pin: 'query' },
  { method: 'GET', re: /\/observability\/tenant-field-coverage$/, pin: 'query' },
  // #1746: the request record's histogram, facets and list — same grain, same forced tenant.
  { method: 'GET', re: /\/observability\/tenant-request-volume$/, pin: 'query' },
  { method: 'GET', re: /\/observability\/tenant-request-facets$/, pin: 'query' },
  { method: 'GET', re: /\/observability\/tenant-requests$/, pin: 'query' },
  // #1747: the tenant's `ctx.log` lines grouped by template — same grain, same forced tenant.
  { method: 'GET', re: /\/observability\/tenant-log-patterns$/, pin: 'query' },
  // #2762: the Lines histogram and facets — same grain, same forced tenant.
  { method: 'GET', re: /\/observability\/tenant-log-volume$/, pin: 'query' },
  { method: 'GET', re: /\/observability\/tenant-log-facets$/, pin: 'query' },
  { method: 'GET', re: /\/hostnames$/, pin: 'query' },
  { method: 'POST', re: /\/hostnames$/, pin: 'body' },
  // The registry + install catalog.
  { method: 'GET', re: /\/verticals$/, pin: 'catalog' },
  // Ownership-narrowed: the handler resolves who owns the slug / the hostname.
  // Not listed, because the dashboard does not call them and an unused route on an
  // allowlist is reach nobody asked for: POST /verticals (register), POST
  // /verticals/:slug/versions (publish), .../deploy, .../publish-request. A push is
  // the CLI's act, over a push token, and stays one.
  { method: 'DELETE', re: /\/verticals\/[^/]+$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/versions$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/registry$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/migrations$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/model$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/concept$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/flow$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/assets$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/schedules$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/channels$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/channels\/[^/]+\/history$/, pin: 'owner' },
  { method: 'POST', re: /\/verticals\/[^/]+\/channels\/[^/]+\/promote$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/channels\/[^/]+\/promote-impact$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/previews$/, pin: 'owner' },
  { method: 'GET', re: /\/verticals\/[^/]+\/environments$/, pin: 'owner' },
  // The open pull requests or hosted chat branches of a vertical the tenant owns, with checks and previews.
  { method: 'GET', re: /\/verticals\/[^/]+\/changes$/, pin: 'owner' },
  { method: 'POST', re: /\/verticals\/[^/]+\/previews$/, pin: 'owner' },
  // #3108: whether a fork would be admitted, and why not — read before offering one.
  { method: 'GET', re: /\/verticals\/[^/]+\/previews\/fork-check$/, pin: 'owner' },
  { method: 'DELETE', re: /\/verticals\/[^/]+\/previews\/[^/]+$/, pin: 'owner' },
  { method: 'POST', re: /\/hostnames\/[^/]+\/verify$/, pin: 'owner' },
  { method: 'PATCH', re: /\/hostnames\/[^/]+\/status$/, pin: 'owner' },
  { method: 'DELETE', re: /\/hostnames\/[^/]+$/, pin: 'owner' },
  // Script-grain observability, narrowed in the handler to the services this
  // tenant's own verticals deploy (see `ownedServices`). Without that narrowing
  // these are fleet reads, which is how the dashboard used them over the staff
  // token — filtering the fleet's answer in the browser worker's memory.
  { method: 'GET', re: /\/observability\/metrics$/, pin: 'owner' },
  { method: 'GET', re: /\/observability\/metrics-series$/, pin: 'owner' },
  { method: 'GET', re: /\/observability\/logs$/, pin: 'owner' },
];

/**
 * How a tenant-scoped credential's pin is checked on this route, or `undefined` when
 * the route is off its allowlist entirely (default-deny).
 *
 * Exported so the DASHBOARD's own suite can assert the other direction: that every
 * route its authority seam can issue is one this credential reaches. Nothing else can
 * check that — the allowlist lives here and the call sites live there — and the gap
 * between the two is a 403 in production and a green test on both sides. The first
 * pass of this list was written by reading `authority.ts`, and reading it missed
 * `GET /scopes`, which is the route the Data tab and Move/Retire lean on hardest.
 */
export function tenantCredentialPin(method: string, path: string): TenantPin | undefined {
  return TENANT_ROUTES.find((r) => r.method === method && r.re.test(path))?.pin;
}

/** The `/tenants/<id>/…` segment a path names, if it names one. */
const pathTenant = (path: string): string | undefined =>
  /\/tenants\/([^/]+)(?:\/|$)/.exec(path)?.[1];

/**
 * Every tenant this request names where the middleware can see it — the path
 * segment, the tenant-ish query params, and the `x-substrat-tenant` pin header.
 * The BODY is not swept here: it is read only for a `'body'` route, because parsing
 * it costs a read on every request and only those routes are decided by it.
 */
const namedTenants = (c: Context<{ Variables: Vars }>): string[] => {
  const named: (string | undefined)[] = [
    pathTenant(c.req.path),
    c.req.query('tenantId'),
    c.req.query('ownerTenant'),
    c.req.query('visibleTo'),
    c.req.header(TENANT_HEADER)?.trim() || undefined,
  ];
  return named.filter((v): v is string => typeof v === 'string' && v.length > 0);
};

function messageOfThrow(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** What a 5xx answered with no error object said: the JSON body's `error` (and `detail`), else the status. */
async function answeredMessage(res: Response): Promise<string> {
  const body = (await res.clone().json().catch(() => null)) as Record<string, unknown> | null;
  const str = (k: string): string | null => (typeof body?.[k] === 'string' && body[k] !== '' ? (body[k] as string) : null);
  const error = str('error');
  const detail = str('detail');
  // A headline beside a reason (`deploy upload failed` + the upstream's sentence) reads as
  // both. A problem document's `error` is only the deprecated duplicate of its `detail`
  // (#113), so it adds nothing, and once it is gone `detail` alone still names the occurrence.
  if (error && detail && error !== detail) return `${error}: ${detail}`;
  return detail ?? error ?? str('title') ?? `HTTP ${res.status}`;
}

/**
 * The audited HTTP surface over `HostAdmin` (control-plane.md §4.5).
 *
 * This is the OUT-OF-BAND control plane §3 argues for: it is not module code, it
 * never receives a `ctx`, and it never runs in a scope's serialization domain —
 * so `boundary-lint` is untouched (§7). It is one router over the kernel seam,
 * mounted by whichever transport is hosting it (a Node server locally, a Worker
 * holding the `controlPlane` binding on Cloudflare).
 *
 * Two rules hold everywhere below, and they are the reason this can exist at all:
 *
 * 1. **The actor comes from the authenticated request, never the body.** §4.4:
 *    every field of an audit row except before/after is stamped platform-side,
 *    "never supplied by the caller". A route that read an actor from JSON would
 *    make the entire trail forgeable, which is the one thing that must not be
 *    retrofitted (K-20). Note there is no route here that accepts an `actor`
 *    field at all — it is unrepresentable, not merely ignored.
 * 2. **Reads are exposed; enforcement writes are not.** defineRole / assignRole /
 *    grant / grantToOrg / addMember are on `HostAdmin` but get no route: the
 *    console's v1 job is the tenant registry, lifecycle, entitlements and
 *    history. The ONE exception is the identity-mirror pair under
 *    `/tenants/:tenantId/identities` (service/staff only): builder auth resolves
 *    a CLI session against THIS deployment's directory, but identity links are
 *    born in the Dashboard's own deployment — a different DO — so the dashboard
 *    mirrors them here. `resolveIdentity` especially stays off — it is the auth
 *    adapter's read path, not an admin surface.
 */
export function createControlPlaneApi(options: ControlPlaneApiOptions): Hono<{ Variables: Vars }> {
  const { host, authenticate, authenticateBuilder, authenticateTenantService } = options;
  const copyLeaseMs = options.copyLeaseMs ?? SCOPE_COPY_LEASE_MS;
  const copyMaxBytes = options.copyMaxBytes ?? COPY_MAX_BYTES;

  /** The stores of the version the scope's deployment runs (`scopeStoresOf`, #2207). */
  const manifestStores = (c: ReqCtx, scope: Scope, running?: RunningVersion): Promise<DeclaredScopeStore[]> =>
    scopeStoresOf(c.var.admin, c.get('actor'), scope, options.storeDrivers, running);

  /**
   * The platform's path to a scope's stores, or nothing: no caller is a co-located host whose
   * own export, restore, wipe and erasure carry its stores, and a scope that declares none has
   * none to reach. A hosted control plane always passes a caller (`unreachablePlatformScopeStores`
   * when it has no route), so a declared store is never skipped there.
   */
  const platformStoresOf = async (
    c: ReqCtx,
    scope: Scope,
    running?: RunningVersion,
  ): Promise<{ caller: PlatformScopeStores; vertical: string; stores: DeclaredScopeStore[] } | undefined> => {
    const caller = options.platformScopeStores;
    if (!caller || !scope.vertical) return undefined;
    const stores = await manifestStores(c, scope, running);
    return stores.length > 0 ? { caller, vertical: scope.vertical, stores } : undefined;
  };

  /**
   * `substrat.fence` on each declared store (D-71), checked now and called later: a reap resolves its
   * stores, which can refuse (503), before it unroutes the scope, and fences them after (#2285).
   *
   * The stores are read again when it is called, once the router has stopped serving the scope. Only a
   * request routed by hostname carries a store list (a peer dispatch carries none), and a version's
   * bindings are recorded with its row, so whatever a request still running can name was recorded before
   * that read. An earlier read could miss a binding a version published in between, and a call to it would
   * recreate an object nothing fenced.
   */
  const platformStoresFence = async (
    c: ReqCtx,
    scope: Scope,
    /** The scope's row outlives this fence, so the directory has to say so first (D-71). A deleted row has nothing to say it on. */
    row: { outlives: boolean; whileTenantDeleting?: boolean } = { outlives: false },
  ): Promise<() => Promise<void>> => {
    await platformStoresOf(c, scope);
    return async () => {
      const reach = await platformStoresOf(c, scope);
      if (!reach) return;
      if (row.outlives) {
        await c.var.admin.markScopeStoresFenced(c.get('actor'), scope.tenantId, scope.id,
          row.whileTenantDeleting ? { whileTenantDeleting: true } : {});
      }
      await reach.caller.fenceStores({ tenantId: scope.tenantId, scopeId: scope.id, vertical: reach.vertical, stores: reach.stores });
    };
  };

  /**
   * D-71: a reap began fencing this scope's stores. Nothing is restored into it, and nothing reads them
   * for a copy: a fenced store answers a read with what the wipe left, so a backup, a fork or a pull of
   * it would hold the stores empty and look whole.
   */
  const refuseStoresFenced = async (c: ReqCtx, scope: Scope): Promise<ControlPlaneError | undefined> =>
    (await c.var.admin.scopeStoresFencedAt(c.get('actor'), scope.tenantId, scope.id)) === null
      ? undefined
      : new ControlPlaneError(409, storesFencedRefusal(scope.id));

  /**
   * A reap asked again on a scope an earlier try of it marked: a backup now would hold its stores
   * wiped, and would stand as the reap's recorded copy in place of the one taken before the mark.
   */
  const refuseBackupOfFenced = async (c: ReqCtx, scope: Scope): Promise<ControlPlaneError | undefined> => {
    const at = await c.var.admin.scopeStoresFencedAt(c.get('actor'), scope.tenantId, scope.id);
    return at === null
      ? undefined
      : new ControlPlaneError(
        409,
        `scope ${scope.id} had its stores fenced at ${at} by an earlier try of this reap, so a backup now would hold them wiped. ` +
          `The backup that try took, if it took one, is listed under GET /tenants/${scope.tenantId}/scopes/${scope.id}/backups. ` +
          'Finish the reap with backup=false.',
      );
  };

  /**
   * The stores a backup, a full pull or a fork copies: those the scope's running version declares.
   *
   * A dump is only worth taking if it restores, and a restore imports only what the destination's
   * version declares (L8). So a binding only an earlier version declared (#2286) is left out of the
   * dump when its export is empty, which is what an object that was never written, or one already
   * wiped, answers. One that still holds rows refuses the export (409), naming the binding and the
   * way out, rather than produce a dump its own scope could not restore. Wipe, reap and erasure
   * never export, so they reach such a store regardless.
   */
  const platformStoreReach = async (
    c: ReqCtx,
    scope: Scope,
  ): Promise<{ caller: PlatformScopeStores; place: StorePlace; stores: DeclaredScopeStore[] } | undefined> => {
    const caller = options.platformScopeStores;
    if (!caller || !scope.vertical) return undefined;
    const { running, all } = await scopeStoreReachOf(c.var.admin, c.get('actor'), scope, options.storeDrivers);
    if (all.length === 0) return undefined;
    const fenced = await refuseStoresFenced(c, scope);
    if (fenced) throw fenced;
    const place = { tenantId: scope.tenantId, scopeId: scope.id, vertical: scope.vertical };
    const current = new Set(running.map((store) => store.binding));
    for (const dropped of all.filter((store) => !current.has(store.binding))) {
      if (!(await storeHoldsRows(caller, place, dropped))) continue;
      throw new ControlPlaneError(
        409,
        `scope ${scope.id}'s store '${dropped.binding}' was declared by an earlier version of '${scope.vertical}' and ` +
          `still holds data, and the version the scope runs does not declare it, so a dump of it could not be ` +
          `restored. Declare '${dropped.binding}' as a '${dropped.driver}' again in a version the scope runs, then export; ` +
          `or reap the scope without a backup, which wipes it`,
      );
    }
    return { caller, place, stores: running };
  };

  /** The stores a pull or a tenant export answers inline, each read whole (`exportStoreDumps`). */
  const exportPlatformStores = async (c: ReqCtx, scope: Scope): Promise<ScopeDump['stores'] | undefined> => {
    const reach = await platformStoreReach(c, scope);
    return reach && exportStoreDumps(reach.caller, reach.place, reach.stores);
  };

  /**
   * `substrat.erase` on the destination's stores for each subject tombstoned in the destination
   * or the source, each subject once (`replayStoreErasures`, #2207): one store call per subject
   * per declared binding, all inside this request. A failed call marks the replay incomplete,
   * and the next restore repeats every call from the first subject, so it converges only while
   * the whole replay fits one request's subrequest and duration budget. Nothing when the platform
   * calls no stores for the destination.
   */
  const replayPlatformStoreErasures = async (
    c: ReqCtx,
    destination: Scope,
    source: ScopeId,
  ): Promise<StoreErasureReplay | undefined> => {
    // Called once the data has landed: a store list that cannot be resolved is reported as an
    // incomplete replay, never thrown past a restore that already wrote.
    let reach: Awaited<ReturnType<typeof platformStoresOf>>;
    try {
      reach = await platformStoresOf(c, destination);
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 503) return { storeErasuresReplayed: 0, storeErasureIncomplete: true };
      throw e;
    }
    if (!reach) return undefined;
    const { caller, vertical, stores } = reach;
    return replayStoreErasures({
      admin: c.var.admin,
      actor: c.get('actor'),
      tenantId: destination.tenantId,
      target: destination.id,
      source,
      erase: async (subjectId) =>
        (await caller.eraseSubject({ tenantId: destination.tenantId, scopeId: destination.id, vertical, subjectId, stores })).length,
    });
  };

  /**
   * The store replay on a route's answer (#2207). Present only with something to report, as
   * `StoreErasureReplay` is. `sourceUnknown`: the source is not a scope of this tenant here,
   * so its marks were not read, and a retry does not change that.
   */
  const storeReplayFields = (replays: readonly StoreErasureReplay[]) =>
    replays.length === 0
      ? {}
      : {
          storeErasuresReplayed: replays.reduce((n, r) => n + r.storeErasuresReplayed, 0),
          ...(replays.some((r) => r.storeErasureIncomplete) ? { incomplete: true } : {}),
          ...(replays.some((r) => r.storeErasureSourceUnknown) ? { sourceUnknown: true } : {}),
        };

  /**
   * A dump's stores, checked against what the destination's version declares (#2207), before
   * any write: a binding it does not declare, or one of another driver, would be imported into an
   * object nothing reads, or into one of the wrong shape.
   */
  const refuseUndeclaredDumpStores = async (
    c: ReqCtx,
    scope: Scope,
    stores: readonly { binding: string; driver: string }[],
  ): Promise<void> => {
    if (stores.length === 0) return;
    if (!scope.vertical) throw new ControlPlaneError(422, 'restore refused: the dump names stores and the scope names no vertical');
    // The destination's running version only (L8): a binding only an earlier version declared
    // would be imported into an object nothing in the code the scope runs reads.
    const declared = new Map((await runningVersionStoresOf(c.var.admin, c.get('actor'), scope, options.storeDrivers))
      .map((d) => [d.binding, d.driver]));
    for (const store of stores) {
      const driver = declared.get(store.binding);
      if (driver === undefined) {
        throw new ControlPlaneError(422, `restore refused: the dump names store '${store.binding}', which this scope's version does not declare`);
      }
      if (driver !== store.driver) {
        throw new ControlPlaneError(422, `restore refused: the dump's store '${store.binding}' is a '${store.driver}', and this scope's version declares a '${driver}'`);
      }
    }
  };

  const app = new Hono<{ Variables: Vars }>();
  /** #3316: the platform's model-calls rate on a day, or the fixed rate from a host keeping no schedule. */
  const platformModelMargin = (markup: readonly MarkupRow[] | null, at: string): number =>
    platformModelMarginFor(markup, at, options.modelMarginPercent ?? DEFAULT_MODEL_MARGIN_PERCENT);

  // Every refusal is a problem document (#113): the tripwire. A route answers a failure
  // through `refuse`/`refuseStatus`/`problem`, and anything else — a hand-rolled
  // `c.json({ error }, 4xx)`, a sub-app's text 404 — is logged here as
  // `control-plane.non-problem-refusal` with the method, the route PATTERN (never the raw
  // path, which carries tenant and scope ids) and the status. It reads one header and never
  // the body, so it costs nothing on the success path and discloses nothing on the failure
  // one. Two mechanisms hold the rule, and they cover different things: this package's test
  // setup fails any test in which the tripwire fires, which covers every refusal a test
  // REACHES; `test/problem-source.test.ts` scans this file, reached or not, and refuses any
  // response it builds with a failure status outside the problem helpers — and any construct
  // whose status it could not judge (`c.status(`, `c.newResponse(`, `c.html(`, a generic
  // `c.json<T>(`, a `Response` init it cannot read). In production the tripwire is the line
  // an operator searches the worker's logs for, should a client report a refusal it could
  // not parse.
  //
  // Registered first, so it sees the answer every other layer settled on, `onError`'s included.
  app.use('*', async (c, next) => {
    await next();
    if (c.res.status >= 400 && !(c.res.headers.get('content-type') ?? '').startsWith(PROBLEM_CONTENT_TYPE)) {
      console.warn(NON_PROBLEM_REFUSAL, { method: c.req.method, route: c.req.routePath, status: c.res.status });
    }
  });

  // A request no route matches is a refusal too, and Hono's default answers it as text. This
  // answers only where this app is the top-level one (the node server, a self-host): Hono never
  // calls a MOUNTED sub-app's `notFound`, so under the hosted worker's `app.route('/api', …)`
  // the worker's own fallback still answers an unmatched path.
  app.notFound((c) => refuse(c, 'not_found', 'no such route'));

  // The 5xx backstop: every 5xx this API answers lands an ops-failure row, however it was
  // answered. A 5xx is the PLATFORM failing (an unmapped throw, or a downstream vertical's own
  // 5xx passing through, #559), so the console must be able to list it and a `reference = <id>`
  // search must find it. It used to be recorded only in `onError`, which never sees the routes
  // that catch a ControlPlaneError and answer it themselves: a preview re-push whose bind failed
  // after a clean carry answered 502 with a reference and left no row behind.
  //
  // Registered ahead of every middleware but the tripwire, so it wraps every route. 501 stays out: an honest
  // not-implemented is a capability statement, not a failure. 4xx stay out too: they are
  // refusals the caller can already read. Actor is unset only when the request failed before
  // authentication, where nothing worth recording refuses. A throw a step already recorded,
  // with its stage and scope, is not recorded again.
  app.use('*', async (c, next) => {
    await next();
    const status = c.res.status;
    const actor = c.get('actor');
    if (status >= 500 && status !== 501 && actor && !c.get('failureRecorded')) {
      const cause = c.get('failure');
      const marked = typeof cause === 'object' && cause !== null && recordedCauses.has(cause);
      if (!marked) {
        const { vertical, tenantId } = c.get('failureSubjectOf') ?? (await failureSubject(c));
        const scopeId = (c.req.param('scopeId') as OpsFailureInput['scopeId']) ?? null;
        const base = { actor, operation: `${c.req.method} ${c.req.routePath}`, vertical, scopeId, status };
        const answered = await answeredMessage(c.res);
        const raw = cause !== undefined ? messageOfThrow(cause) : answered;
        if (tenantId !== null && raw !== answered) {
          // #2540: a row attributed to a tenant is read back by that tenant, so it says what this
          // request was answered, whoever made it. The throw's own text is unreviewed: it goes on a
          // row with no tenant, which only staff read, and to the log line, under the same reference.
          let reference = c.get('failureReference');
          if (!reference) {
            reference = referenceOf(c);
            console.error('control-plane.unhandled', { method: c.req.method, path: c.req.path, reference, tenantId, scopeId, detail: raw });
          }
          recordWithheld({ ...base, tenantId, reference }, raw, answered, cause);
        } else {
          recordFailure(
            {
              ...base,
              tenantId,
              message: raw,
              // The one the log line carries. `recordFailure` keeps an upstream handle in the text
              // off a tenant's row, on a staff row beside it, and takes it on a row with no tenant.
              reference: tenantId
                ? (c.get('failureReference') ?? null)
                : (upstreamHandleIn(raw) ?? c.get('failureReference') ?? null),
            },
            cause === undefined ? NO_CAUSE : cause,
          );
        }
      }
    }
    if (inflightRecords.size) {
      // `executionCtx` throws outside a Worker (tests, node); the write then simply runs on.
      try {
        c.executionCtx.waitUntil(Promise.allSettled([...inflightRecords]));
      } catch {
        // no execution context
      }
    }
  });

  // The CLI version advisory (#971), stamped on EVERY response — including the 401 the
  // auth middleware below answers with, since a CLI too old to authenticate is exactly
  // the one that needs to hear it. Registered first so nothing can return around it.
  // Nothing configured ⇒ no advisory header.
  //
  // Beside it, the capability half of the same handshake (#1902): what this plane provides
  // that a CLI may leave out on its strength. Stamped unconfigured, because it is a fact about
  // this code rather than about a deployment — the uploader this package ships supplies the
  // scope sweeper. The CLI asks before omitting one and refuses on silence, which is what an
  // older plane answers.
  const advisory = options.cliAdvisory;
  app.use('*', async (c, next) => {
    await next();
    c.header(PLATFORM_FEATURES_HEADER, [
      PLATFORM_FEATURE_SCOPE_SWEEPER,
      ...(options.sourceBuilds ? [PLATFORM_FEATURE_SOURCE_BUILDS] : []),
      ...(options.sourceBuilds?.toolchain ? [PLATFORM_FEATURE_SOURCE_BUILDER_TOOLCHAIN] : []),
    ].join(','));
    if (advisory?.minVersion) c.header(CLI_MIN_VERSION_HEADER, advisory.minVersion);
    if (advisory?.latestVersion) c.header(CLI_LATEST_VERSION_HEADER, advisory.latestVersion);
  });

  // Fail closed, before any route runs: no principal, no reach.
  //
  // The TENANT-SCOPED credential is read FIRST (#977), ahead of staff. Not for
  // precedence between two things that could both match — an `stt1.` value is not a
  // platform service token and never will be — but because order is the only thing
  // that makes "a tenant token is never staff" hold no matter how `authenticate` is
  // configured. A deployment that pasted a tenant token into `SERVICE_TOKEN` would,
  // with the readers the other way round, silently hand it the whole fleet.
  //
  // Staff/service next (unchanged, a superset); a builder session only when staff
  // declines.
  app.use('*', async (c, next) => {
    let principal: Principal | null = null;
    if (authenticateTenantService) {
      const tenant = await authenticateTenantService(c.req.raw);
      if (tenant) {
        principal = {
          kind: 'tenant',
          actor: tenant.actor,
          tenantId: tenant.tenantId,
          ...(tenant.onBehalfOf ? { onBehalfOf: tenant.onBehalfOf } : {}),
          ...(tenant.issuerConfig ? { issuerConfig: true as const } : {}),
        };
      }
    }
    const staff = principal ? null : await authenticate(c.req.raw);
    if (!principal && staff) principal = { kind: 'staff', actor: staff };
    if (!principal && authenticateBuilder) {
      const builder = await authenticateBuilder(c.req.raw);
      if (builder) {
        principal = {
          kind: 'builder',
          actor: builder.actor,
          tenantId: builder.tenantId,
          tenantSlug: builder.tenantSlug,
        };
      }
    }
    if (!principal) return refuse(c, 'unauthenticated', 'unauthenticated');
    c.set('principal', principal);
    c.set('actor', principal.actor);
    // #977: a tenant credential minted for a person writes through a view that names
    // them on every admin row. Only the credential's own claim can supply the person —
    // never a header or a body — and only the staff mint writes that claim.
    const view = viewOf(principal);
    c.set('host', view);
    c.set('admin', view.admin);
    await next();
  });

  /**
   * #977: the host a principal's request writes through — the attributed view for a tenant
   * credential minted for a person, the configured host otherwise. The middleware sets it on
   * the request; a helper handed only the principal derives the same view here (#2860), so its
   * access rows name the person too.
   */
  function viewOf(principal: Principal): ScopeHost {
    return principal.kind === 'tenant' && principal.onBehalfOf && host.attributed
      ? host.attributed(principal.onBehalfOf)
      : host;
  }
  const adminFor = (principal: Principal): HostAdmin => viewOf(principal).admin;

  // Confine a BUILDER to the vertical-management surface, fail-CLOSED (builder-plane.md
  // §4). Default-deny by design: a builder reaches only the routes on this allowlist,
  // and only for verticals its tenant owns (the per-route ownership checks below). A
  // route not listed here 403s for a builder — forgetting to allow one costs a feature,
  // never an escalation, which is why this is an allowlist rather than a set of guards
  // sprinkled on the staff-only routes (a forgotten guard there would fail OPEN). Staff
  // pass through untouched. The set deliberately excludes the staff-only
  // `versions/:id/{admit,reject}` and `.../instances`.
  //
  // Matched on the request path by SUFFIX from `/verticals` (a URL-encoded prefixed slug
  // has no literal `/`, so `[^/]+` covers it) — mount-independent: it works whether the app
  // is standalone (`/verticals/…`) or routed under `/api` in the worker (`/api/verticals/…`).
  // The `$` anchors deliberately exclude the staff-only `versions/:id/{admit,reject}` and
  // `.../instances`, which end in a different segment.
  const BUILDER_ROUTES: readonly { method: string; re: RegExp }[] = [
    { method: 'GET', re: /\/verticals$/ },
    { method: 'POST', re: /\/verticals$/ },
    { method: 'GET', re: /\/verticals\/[^/]+\/versions$/ },
    { method: 'POST', re: /\/verticals\/[^/]+\/versions$/ },
    // The declared permission registry of one version (D-39, #336) — owner-narrowed in the
    // handler like the versions list; the builder-facing Permissions tab reads it.
    { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/registry$/ },
    // The SQL migrations one version adds on top of another (#1677), owner-narrowed the same
    // way; the promote dialog and `substrat promote` read it.
    { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/migrations$/ },
    // The emitted entity model of one version (#1214) — owner-narrowed the same way;
    // the dashboard's Model tab reads it.
    { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/model$/ },
    { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/concept$/ },
    { method: 'GET', re: /\/verticals\/[^/]+\/versions\/[^/]+\/schedules$/ },
    // The scope-store drivers one vertical may use (#2813), so a push judges its stores as the
    // upload will. `?vertical=` required; the answer names no other vertical.
    { method: 'GET', re: /\/store-drivers$/ },
    { method: 'GET', re: /\/verticals\/[^/]+\/channels$/ },
    { method: 'GET', re: /\/verticals\/[^/]+\/channels\/[^/]+\/history$/ },
    { method: 'POST', re: /\/verticals\/[^/]+\/channels\/[^/]+\/promote$/ },
    // Whom a promote would break, read before promoting (#1705 PR 3) — the listing the promote's own
    // 409 already hands a builder, so `substrat promote --review-only` shows the whole review
    // without promoting. Owner-checked and narrowed to the caller in the handler.
    { method: 'GET', re: /\/verticals\/[^/]+\/channels\/[^/]+\/promote-impact$/ },
    // The package versions the source builder builds with (#3503) — platform-wide and public on
    // npm, so it names no tenant; a deploy waits on it for the builder its release ships.
    { method: 'GET', re: /\/source-builds\/toolchain$/ },
    { method: 'GET', re: /\/projects$/ },
    { method: 'POST', re: /\/projects$/ },
    { method: 'POST', re: /\/verticals\/[^/]+\/deploy$/ },
    // Where a deploy the route above accepted has got to (#2951). Its tenant is the builder's own.
    { method: 'GET', re: /\/verticals\/[^/]+\/deploy\/[^/]+$/ },
    // A builder REQUESTS publication of a vertical it owns (marketplace-publish.md §5); the
    // `listing` flip stays staff-only. Ownership is checked in the handler.
    { method: 'POST', re: /\/verticals\/[^/]+\/publish-request$/ },
    // The hostname map, tenant-narrowed (K-26 multi-surface exposure): a builder manages
    // bindings for ITS OWN scopes — the same power the dashboard already exercises for it
    // over the service token. Each handler narrows to the principal's tenant; an unknown
    // or foreign hostname reads as 404 (existence hiding, like the registry filter).
    { method: 'GET', re: /\/hostnames$/ },
    { method: 'POST', re: /\/hostnames$/ },
    { method: 'PATCH', re: /\/hostnames\/[^/]+\/status$/ },
    // Re-poll issuance ("check again") — self-serve for the scope's own tenant (#305).
    { method: 'POST', re: /\/hostnames\/[^/]+\/verify$/ },
    { method: 'DELETE', re: /\/hostnames\/[^/]+$/ },
    // Recover a scope stuck at "roles projected, zero tuples" (#332) — re-provision a scope the
    // builder's OWN vertical runs. Ownership is re-checked in the handler; the allowlist alone is
    // not authz.
    { method: 'POST', re: /\/scopes\/[^/]+\/provision$/ },
    // Directory READS for the builder's own installs (#424 CLI parity: `substrat installs`,
    // `substrat scope status`). Each handler narrows to the principal's tenant — the list
    // forces the filter, the per-scope reads hide a foreign tenant as 404 (K-3).
    { method: 'GET', re: /\/scopes$/ },
    { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+$/ },
    { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/health$/ },
    // The scope's platform-intent journal (#618) — "why did my connector fail?", answered
    // without the read-only SQL console. Tenant-narrowed in the handler like the health read.
    { method: 'GET', re: /\/tenants\/[^/]+\/scopes\/[^/]+\/intents$/ },
    // Add a SIBLING scope (a new "site") to an app the builder's own tenant already runs
    // (multi-scope self-serve, M1). Tenant-narrowed + parent-authorized in the handler; the
    // allowlist alone is not authz.
    { method: 'POST', re: /\/tenants\/[^/]+\/scopes$/ },
    // Per-PR preview instances of the builder's OWN (private) vertical (preview-and-snapshots.md
    // §2/§9). Create/list/reap forks bound to an unpromoted PR version — ownership + private-only
    // are re-checked in each handler; the allowlist alone is not authz.
    { method: 'POST', re: /\/verticals\/[^/]+\/previews$/ },
    { method: 'GET', re: /\/verticals\/[^/]+\/previews$/ },
    { method: 'DELETE', re: /\/verticals\/[^/]+\/previews\/[^/]+$/ },
    // D-83 (#3530 steps 3 and 4): an app's environments and an environment's serve, owner-checked in
    // the handler (`previewVertical`) like the previews they are built on.
    { method: 'GET', re: /\/verticals\/[^/]+\/environments$/ },
    { method: 'POST', re: /\/verticals\/[^/]+\/environments$/ },
    { method: 'DELETE', re: /\/verticals\/[^/]+\/environments\/[^/]+$/ },
    { method: 'POST', re: /\/verticals\/[^/]+\/environments\/[^/]+\/serve$/ },
    // #3530 step 6: an environment given connections of its own, or that taken back; owner-checked too.
    { method: 'PUT', re: /\/verticals\/[^/]+\/environments\/[^/]+\/effects$/ },
    // The open changes of the builder's OWN vertical (`substrat changes`): its pull requests or
    // hosted chat branches, checks and previews. Owner-checked in the handler like the previews.
    { method: 'GET', re: /\/verticals\/[^/]+\/changes$/ },
    // The builder's slice of the ops-failure record (#559 step 5): why did MY deploy /
    // preview / provision fail. Tenant-narrowed in the handler (the forced-filter
    // pattern, like GET /scopes); the allowlist alone is not authz.
    { method: 'GET', re: /\/ops-failures$/ },
    // The service→(vertical, version) join (#1231): what MY deployed scripts mean in
    // signal dimensions. Tenant-narrowed in the handler (the same forced-filter
    // pattern); the allowlist alone is not authz.
    { method: 'GET', re: /\/service-refs$/ },
    // The sweep record (#1232): when were MY connections last swept, and how did it
    // go. Tenant-narrowed in the handler (the forced-filter pattern); the allowlist
    // alone is not authz.
    { method: 'GET', re: /\/sweep-runs$/ },
    // MY traffic and MY logs — the tenant grain (observability.md §3 view 4). The only
    // observability routes a non-staff caller may reach, and safe to reach precisely
    // because they are a different grain: their backends are keyed on the tenant, so
    // there is no fleet-wide answer for a forgotten filter to fall back to. Narrowed in
    // the handler by the forced-filter pattern; the allowlist alone is not authz.
    { method: 'GET', re: /\/observability\/tenant-metrics$/ },
    { method: 'GET', re: /\/observability\/tenant-metrics-series$/ },
    { method: 'GET', re: /\/observability\/tenant-logs$/ },
    // #3628: one trace in MY tenant's apps. Tenant-keyed like the lines it reads; the lake's events
    // stay out of a builder's answer, as `/lake/events` stays out of this list.
    { method: 'GET', re: /\/observability\/trace$/ },
    { method: 'GET', re: /\/observability\/tenant-field-coverage$/ },
    // #1746: the same lines, counted and listed. Tenant-keyed, so no fleet-wide fallback.
    { method: 'GET', re: /\/observability\/tenant-request-volume$/ },
    { method: 'GET', re: /\/observability\/tenant-request-facets$/ },
    { method: 'GET', re: /\/observability\/tenant-requests$/ },
    // #1747: the same tenant's `ctx.log` lines, grouped by template.
    { method: 'GET', re: /\/observability\/tenant-log-patterns$/ },
    // #2762: the same tenant's lines, counted.
    { method: 'GET', re: /\/observability\/tenant-log-volume$/ },
    { method: 'GET', re: /\/observability\/tenant-log-facets$/ },
  ];
  app.use('*', async (c, next) => {
    if (c.get('principal').kind === 'builder') {
      const allowed = BUILDER_ROUTES.some((r) => r.method === c.req.method && r.re.test(c.req.path));
      if (!allowed) return refuse(c, 'forbidden', 'forbidden');
    }
    await next();
  });

  app.use('*', async (c, next) => {
    const p = c.get('principal');
    if (p.kind !== 'tenant') return next();
    const pin = tenantCredentialPin(c.req.method, c.req.path);
    if (!pin) return refuse(c, 'forbidden', 'forbidden');

    // The sweep: anything naming a tenant must name THIS one. `x-substrat-tenant` is
    // included, which is what stops the pre-#977 shape — a fleet credential plus a
    // caller-asserted tenant header — from surviving as a way to ask for another.
    if (namedTenants(c).some((t) => t !== p.tenantId)) {
      return refuse(c, 'forbidden', 'forbidden: outside this credential’s tenant');
    }

    // The route's own pin must be PRESENT, not merely consistent. A missing filter is
    // what makes these routes answer fleet-wide, so absence is the refusal.
    if (pin === 'path' && pathTenant(c.req.path) !== p.tenantId) {
      return refuse(c, 'forbidden', 'forbidden: outside this credential’s tenant');
    }
    if (pin === 'query' && c.req.query('tenantId') !== p.tenantId) {
      return refuse(c, 'forbidden', 'forbidden: this credential must name its own tenant');
    }
    if (pin === 'catalog') {
      const named = c.req.query('ownerTenant') ?? c.req.query('visibleTo');
      if (named !== p.tenantId) {
        return refuse(c, 'forbidden', 'forbidden: this credential must name its own tenant');
      }
    }
    if (pin === 'body') {
      // Hono caches a parsed body, so the handler's own `c.req.json()` still works.
      // An unparseable body names no tenant, which is a refusal here rather than the
      // handler's 400 — a request this middleware cannot read is one it cannot clear.
      const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      const named = body && typeof body === 'object' ? (body['tenantId'] ?? body['id']) : undefined;
      if (named !== p.tenantId) {
        return refuse(c, 'forbidden', 'forbidden: this credential must name its own tenant');
      }
    }
    await next();
  });

  // Fire-and-forget ops-failure write (#559): a recorder that throws must never
  // mask the failure it is recording, so every path through this swallows its own
  // errors. The upstream reference is extracted here — one place — so a caller
  // that only has the message still lands a searchable row.
  // Not `cause?: unknown` with an undefined check: a caught value CAN be literally
  // `undefined` (`throw undefined`, a bare rejection), and that throw deserves an
  // `unknown` attribution, not a skipped one. Only true omission skips.
  const NO_CAUSE = Symbol('no-cause');
  /**
   * #2540: the one kind of tenant row whose reference is an upstream trace handle. A failed upload
   * of a builder's own bundle answers the builder the upload's text verbatim, handle included, and
   * the CLI prints that handle for its lookup (#559), so the row keeps it as before. Every other
   * row filed under a tenant carries the platform's own reference. Named, never inferred from text.
   */
  const UPSTREAM_REFERENCE_KEPT: ReadonlySet<string> = new Set(['deploy.upload']);
  // The throws a step already recorded, so the 5xx backstop below does not record them twice.
  const recordedCauses = new WeakSet<object>();
  // The writes still in flight. A Worker may end once its response is sent, and a write nobody
  // awaits goes with it, so the backstop hands these to `waitUntil`.
  const inflightRecords = new Set<Promise<unknown>>();
  const recordFailure = (entry: OpsFailureInput, cause: unknown = NO_CAUSE): void => {
    if (typeof cause === 'object' && cause !== null) recordedCauses.add(cause);
    // The error SHAPE rides beside the prose (#1233): attributed here — one place,
    // from the throw itself — so a fingerprint groups on a column and never has to
    // regex a message. A caller with no throw in hand leaves the columns null,
    // which reads as "nobody classified this" rather than a guess nobody made.
    const attributed = cause === NO_CAUSE ? undefined : attributeFailure(cause);
    // #2540: a row filed under a tenant is read back by it, so its reference is always the
    // platform's own. When its text carries an upstream trace handle (#559), that handle is kept
    // on a staff row beside it (`detail`, under the same reference), where staff's search finds it.
    // A row with no tenant is staff's: its text is written as a staff row's always is
    // (`withUpstreamReference`: any marker spelling neutralised, a genuine handle's marker first),
    // and it takes that handle as its reference, as before.
    const handle = upstreamHandleIn(entry.message);
    const staffMessage = entry.tenantId ? entry.message : withUpstreamReference(entry.message);
    const shaped: OpsFailureInput = !entry.tenantId
      ? { ...entry, message: staffMessage, reference: entry.reference ?? upstreamReferenceOf(staffMessage) }
      : UPSTREAM_REFERENCE_KEPT.has(entry.operation)
        ? { ...entry, reference: entry.reference ?? handle }
        : entry.detail == null && handle
          ? {
              ...entry,
              reference: entry.reference && entry.reference !== handle ? entry.reference : ulid(),
              detail: withUpstreamReference(entry.message),
            }
          : { ...entry, reference: entry.reference ?? null };
    const write = host.admin
      .recordOpsFailure({
        ...shaped,
        origin: entry.origin ?? attributed?.origin ?? null,
        code: entry.code ?? attributed?.code ?? null,
        reference: shaped.reference ?? null,
      })
      .catch(() => undefined)
      .finally(() => inflightRecords.delete(write));
    inflightRecords.add(write);
  };

  /** #2540: whether this request's principal is staff. Anything else, or no principal yet, is confined. */
  const staffCaller = (c: Context<{ Variables: Vars }>): boolean => c.get('principal')?.kind === 'staff';

  /**
   * #2540: one failure whose text is not ours to hand a tenant. Filed under a tenant, it is one
   * write with a `detail`: the host puts what was answered on the tenant's row, which the tenant
   * reads back, and the text on a row with no tenant under the same reference, which only staff
   * read, and counts the failure once. With no tenant, the text is the row's message.
   */
  const recordWithheld = (
    entry: Omit<OpsFailureInput, 'message' | 'reference' | 'detail'> & { reference: string },
    raw: string,
    answered: string,
    cause: unknown,
  ): void => {
    // The pair is the one the host-level writers file too (`withheldOpsFailure`, #2554): an upstream
    // trace handle the text carries is named on staff's row only, first, so either id finds the pair.
    // With no tenant, `recordFailure` writes the text as a staff row's.
    const { tenantId } = entry;
    recordFailure(
      tenantId ? withheldOpsFailure({ ...entry, tenantId }, raw, () => answered, entry.reference) : { ...entry, tenantId: null, message: raw },
      cause,
    );
  };

  /**
   * #2931: a build call that stopped before the builder answered it. The runtime's own text is the
   * only record of why, and it is unreviewed, so it goes on staff's row under the request id the
   * caller was shown, and the tenant's row keeps the sentence. The throw is answered by onError, as
   * before. Anything else the call throws passes through untouched.
   */
  const interruptedFiled = async <T,>(
    c: Context<{ Variables: Vars }>,
    call: Promise<T>,
    entry: { operation: string; stage: string; vertical: string; tenantId: TenantId | null },
  ): Promise<T> => {
    try {
      return await call;
    } catch (e) {
      if (e instanceof SourceBuildInterrupted) {
        recordWithheld({ ...entry, actor: c.get('actor'), scopeId: null, status: e.status, reference: referenceOf(c) }, e.diagnostic, e.message, e);
      }
      throw e;
    }
  };

  /**
   * #2540: a failure whose text is not ours to hand a confined caller: what an upstream or a store
   * answered, often while the request reached scopes that are not the caller's (a promote's serve
   * and store backfill run across every install). The text goes to the `control-plane.unhandled`
   * log line and to an ops-failure row with no tenant on it, which only staff read, both under one
   * reference (`recordWithheld`). A `tenantId` the failure belongs to gets a row too, saying only
   * `answered(reference)`. The answer carries the reference, and the text too when the caller is
   * staff. Who the caller is is decided by the request's principal alone (`staffCaller`), never by a
   * scope or tenant the request names. The cause is marked recorded, so the 5xx backstop writes no
   * second row for it; a route that answers the failure as a 5xx of its own also sets `failureRecorded`.
   */
  const withheldFailure = (
    c: Context<{ Variables: Vars }>,
    entry: Omit<OpsFailureInput, 'actor' | 'reference'>,
    cause: unknown,
    answered?: (reference: string) => string,
  ): { reference: string; detail?: string } => {
    const reference = referenceOf(c);
    console.error('control-plane.unhandled', {
      method: c.req.method,
      path: c.req.path,
      reference,
      operation: entry.operation,
      stage: entry.stage ?? null,
      vertical: entry.vertical ?? null,
      version: entry.version ?? null,
      tenantId: entry.tenantId ?? null,
      scopeId: entry.scopeId ?? null,
      detail: entry.message,
    });
    const { message, ...rest } = entry;
    recordWithheld(
      { ...rest, actor: c.get('actor'), tenantId: answered ? (entry.tenantId ?? null) : null, reference },
      message,
      answered?.(reference) ?? '',
      cause,
    );
    return staffCaller(c) ? { reference, detail: message } : { reference };
  };

  /**
   * Whose failure the backstop is recording, so the dashboard's tenant-pinned failure view lists
   * it. The path's tenant when it names one; otherwise the credential's own (a CI push token, a
   * builder); otherwise, on a vertical route, the vertical's owner. The slug is resolved the way
   * the route resolves it, so a CI push's bare `todo` is recorded as the full slug the
   * dashboard filters on. Best effort: a lookup that fails still records the row, unattributed.
   */
  const failureSubject = async (
    c: Context<{ Variables: Vars }>,
  ): Promise<{ vertical: string | null; tenantId: OpsFailureInput['tenantId'] }> => {
    // Already decoded by Hono, and handed on as-is the way the routes hand it to
    // `resolveVerticalId`. Decoding again would throw on a slug carrying `%25`, and a throw here
    // replaces the 5xx being recorded with onError's answer.
    const raw = c.req.param('slug') ?? null;
    const pathTenant = (c.req.param('tenantId') as OpsFailureInput['tenantId']) ?? null;
    const principal = c.get('principal');
    const confined = principal ? confinedTenant(principal) : null;
    if (!raw) return { vertical: null, tenantId: pathTenant ?? confined };
    try {
      const vertical = await resolveVerticalId(c, raw);
      const owner = (pathTenant ?? confined)
        ? null
        : ((await verticalOf(c.var.admin, c.get('actor'), vertical))?.ownerTenant ?? null);
      return { vertical, tenantId: pathTenant ?? confined ?? owner };
    } catch {
      return { vertical: raw, tenantId: pathTenant ?? confined };
    }
  };

  /** The status of a ControlPlaneError a route answers itself, with the error marked for the backstop. */
  const failedWith = (c: { set: (k: 'failure', v: unknown) => void }, e: ControlPlaneError): number => {
    c.set('failure', e);
    return e.status;
  };

  /** A caught `ControlPlaneError` answered as itself — its status and sentence, `about:blank` — and marked for the backstop. */
  const relayRefusal = (c: Context<{ Variables: Vars }>, e: ControlPlaneError, carried?: Readonly<Record<string, unknown>>): Response =>
    refuseStatus(c, failedWith(c, e), e.message, carried);

  // Rides out a transient downstream window: the install path's binding-attach →
  // script-settings propagation race (#424 case 2), and a one-shot DO storage blip
  // during an export→restore or snapshot copy (#559 (2)). Retrying is cheap at THESE
  // call sites specifically — the dump is already in memory and the far end is
  // drop-then-replay idempotent — unlike CI's retry, which burns a pushed version per
  // attempt. Honest refusals (4xx, and 501 = not implemented) surface immediately:
  // retrying a refusal only delays the real message. ~3s worst case on the default
  // delays, well inside a Worker request budget; a persistent fault still exhausts
  // and surfaces (and lands an ops-failure row via the paths that record).
  const PROVISION_RETRY_DELAYS_MS: readonly number[] = [750, 2500];
  const retryTransient = async <T>(fn: () => Promise<T>): Promise<T> => {
    const delays = options.provisionRetryDelaysMs ?? PROVISION_RETRY_DELAYS_MS;
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        const transient =
          e instanceof ControlPlaneError && (e.status === 0 || (e.status >= 500 && e.status !== 501));
        const delay = delays[attempt];
        if (!transient || delay === undefined) throw e;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  };

  // One error boundary for every route: adapters throw plain Errors, and each
  // one is a fail-closed refusal that must reach the caller as a status, not a
  // stack trace.
  app.onError(async (err, c) => {
    // A parse failure goes through the same builder as everything else (#113 phase 4):
    // `toProblem` maps zod's `issues` onto the declared `errors: [{ path, message }]`
    // extension, which is the shape the model documents and a client can act on. The raw
    // `issues` array it used to echo was zod's own, undocumented, and read by nobody.
    if (err instanceof z.ZodError) {
      return problem(c, { status: 400, body: toProblem(err, c.req.path) });
    }
    if (err instanceof ExportBreakRefused) return refuse(c, 'conflict', err.message, exportBreaksOf(err));
    if (err instanceof CarrySourceChanged) {
      return refuse(c, 'conflict', err.message, { carrySourceChanged: { scopeId: err.scopeId, from: err.from, to: err.to, attempts: err.attempts } });
    }
    // Whose failure this is, as the backstop files it, so a log line names the same tenant as its row.
    // Read only for an answer that is logged or filed: a 4xx refusal pays nothing.
    const subjectOf = async () => {
      const subject = await failureSubject(c).catch(() => ({ vertical: null, tenantId: null }));
      c.set('failureSubjectOf', subject);
      return subject;
    };
    // #2540: a refusal to judge what a promote or bind breaks names what could not be read, which may
    // be another tenant's app, and that read's own error. Every door that reaches it answers here.
    if (isExportBreakUnjudged(err)) {
      const subject = await subjectOf();
      const sentence = (reference: string) =>
        `cannot say whom this change breaks: what an installed app imports could not be read, so nothing was changed. Retry (reference ${reference})`;
      const withheld = withheldFailure(
        c,
        {
          operation: `${c.req.method} ${c.req.routePath}`,
          stage: 'export-breaks',
          vertical: subject.vertical,
          tenantId: subject.tenantId,
          scopeId: (c.req.param('scopeId') as OpsFailureInput['scopeId']) ?? null,
          status: 503,
          code: 'unavailable',
          message: messageOfThrow(err),
        },
        err,
        sentence,
      );
      c.set('failureRecorded', true);
      return refuse(c, 'unavailable', sentence(withheld.reference), withheld);
    }
    const { status, body } = mapError(err);
    // The 5xx backstop (registered first, above) records it, with this throw as the cause.
    c.set('failure', err);
    // A 500 is, by definition, a throw whose message `mapError` did not recognise — so the
    // client gets a GENERIC body that discloses nothing, and until now nothing recorded WHAT
    // threw either. That left every unmapped failure (e.g. a raw SQLite constraint from a
    // registry write, or a deploy that 500s with no detail) undiagnosable without reproducing
    // it. Log the real error + the request that provoked it, server-side only, so the worker
    // tail names the cause. Mapped 4xx are honest refusals — no log needed. A MAPPED 5xx
    // (the 503 for a plane with no seal key, #603) passes through here too: its body already
    // says what is wrong, and the tail line is what ties it to the request that hit it.
    if (status >= 500) {
      const subject = await subjectOf();
      const reference = referenceOf(c);
      c.set('failureReference', reference);
      console.error('control-plane.unhandled', {
        method: c.req.method,
        path: c.req.path,
        reference,
        tenantId: subject.tenantId,
        vertical: subject.vertical,
        scopeId: c.req.param('scopeId') ?? null,
        detail: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
    }
    return problem(c, { status, body });
  });

  // -- tenant registry (§4.1) ------------------------------------------------

  app.get('/tenants', async (c) => {
    const page = pageParams(c);
    const entries = await c.var.admin.listTenants(c.get('actor'), page);
    return c.json(pageOf(entries, page.limit, (t) => t.id));
  });

  app.post('/tenants', async (c) => {
    const input = createTenantInput.parse(await c.req.json());
    // Provenance (#412) is a host-derived fact set ONLY by the provisioning drain
    // (from the manager scope's directory row) — never caller-supplied. A direct staff
    // create is first-class by definition, so force it null even if a body carries it,
    // so the field can't be forged into a false ownership relationship.
    await c.var.admin.createTenant(c.get('actor'), { ...input, provisionedByTenant: null });
    // Idempotent (§4.1): re-creating an existing tenant is a no-op, not an error,
    // so this reads back rather than reporting a create that may not have happened.
    return c.json(await c.var.admin.getTenant(c.get('actor'), input.id), 201);
  });

  app.get('/tenants/:tenantId', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const tenant = await c.var.admin.getTenant(c.get('actor'), tenantId);
    if (!tenant) return refuse(c, 'not_found', `unknown tenant: ${tenantId}`);
    return c.json(tenant);
  });

  // Display rename only — the slug stays put (registry ids `<tenantSlug>/<name>` and
  // pinned workspaces key on it). The dashboard's identity mirror uses this to keep
  // the shared directory's names in step with team renames (and to repair tenants
  // created at app-provision time with a placeholder name).
  app.patch('/tenants/:tenantId', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const { name } = z.object({ name: z.string().trim().min(1).max(100) }).parse(await c.req.json());
    await c.var.admin.setTenantName(c.get('actor'), tenantId, name);
    return c.json(await c.var.admin.getTenant(c.get('actor'), tenantId));
  });

  app.patch('/tenants/:tenantId/status', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const { status } = setTenantStatusBody.parse(await c.req.json());
    // The live weapon (§7): `suspended` fails getScope closed for EVERY scope
    // under the tenant. The blast radius is the console's to show; the audit row
    // is this layer's to guarantee.
    await c.var.admin.setTenantStatus(c.get('actor'), tenantId, status);
    // #3261, D-72: a managed tenant entering `deleting` is taken off its manager's auth-servers'
    // account pages, so nobody's list shows a business being deleted. After the transition, so
    // the containment never waits on an auth-server; a failure is answered rather than hidden,
    // and the reap removes the place again.
    if (status === 'deleting') {
      try {
        await unlistManagedTenant(managedSignInDeps(c), tenantId);
      } catch (e) {
        if (!(e instanceof ManagedSignInIncomplete)) throw e;
        return refuseStatus(
          c,
          502,
          `tenant ${tenantId} is deleting, but its place may still be listed at its manager's auth-server — ` +
            'repeat this request to retry; reaping the tenant removes it too',
          { reason: e.message },
        );
      }
    }
    return c.json(await c.var.admin.getTenant(c.get('actor'), tenantId));
  });

  // Reap a DELETING tenant now (control-plane.md §4.8) — the staff "reap now" that skips
  // the grace window, the tenant analogue of the scope reap route below. Refuses a tenant
  // that is not `deleting` (409): a reap only ever follows the reversible delete state, and
  // starting/reversing it is the ordinary `PATCH …/status` transition above. Every scope is
  // reaped FIRST (archive-if-needed → the vertical wipes its co-located DO → `reapScope`,
  // the same storage-before-row ordering the scope route keeps) so no scope's bytes outlive
  // the tenant, then `reapTenant` clears the directory. Staff/service only (not in
  // BUILDER_ROUTES). Idempotent: a crash mid-reap leaves the tenant `deleting`, and a retry
  // (or the grace-window sweep) converges — reaped scopes are skipped, reapTenant re-checks.
  app.post('/tenants/:tenantId/reap', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const actor = c.get('actor');
    const { backup: wantsBackup } = await readJsonBody(c, reapScopeBody);
    const tenant = await c.var.admin.getTenant(actor, tenantId);
    if (!tenant) return refuse(c, 'not_found', `unknown tenant: ${tenantId}`);
    if (tenant.status !== 'deleting') {
      return refuse(c, 'conflict', `tenant ${tenantId} is ${tenant.status}, not deleting — only a deleting tenant may be reaped`);
    }
    // #3261, D-72: a managed tenant's client and place at its manager's auth-servers go BEFORE
    // anything is wiped, so a failure leaves the tenant whole and the reap is simply retried.
    try {
      // #2995: every child before any parent, whose reap is refused while a child of it is not reaped.
      for (const scope of childrenFirst(await c.var.admin.listScopes(actor, { tenantId }))) {
        if (scope.status === 'reaped') continue;
        if (scope.status !== 'archived') await c.var.admin.archiveScope(actor, tenantId, scope.id);
        // A backup here is OPT-IN, the inverse of the per-scope reap's default (#493).
        // A scope reap is operational cleanup, so leaving a copy is the safe default; a
        // TENANT reap is the deletion of a customer, and §4.8 exists partly to serve an
        // Art. 17 erasure — silently writing that customer's data to a bucket the reap
        // does not clear would defeat the request it was made to satisfy. Staff who are
        // retiring (not erasing) a tenant pass `backup: true` deliberately.
        // `backup` is one flag for the whole tenant, so a scope an earlier try already marked takes no
        // new backup (its stores may be wiped; that try's copy, if any, is in the listing) and the
        // scopes after it are still backed up (D-71).
        const marked = wantsBackup === true && (await c.var.admin.scopeStoresFencedAt(actor, tenantId, scope.id)) !== null;
        const backup = wantsBackup === true && !marked ? await backupScope(c, tenantId, scope) : null;
        const vertical = await verticalForScope(c, scope);
        // Archived above, so the router no longer serves it (`READ_ROUTE_SQL` wants an active scope of
        // an active tenant), and reapScope below releases its names.
        const fenceStores = await platformStoresFence(c, scope, { outlives: true, whileTenantDeleting: true });
        // #3261, D-72: past the backup and the stores' preflight, which touch nothing, and before
        // the fence and the wipe, so an auth-server that cannot be reached stops the reap here.
        // The mark commits the reap first, so no un-delete can land while the client is deleted.
        await removeManagedSignIn(managedSignInDeps(c), tenantId, scope.id, () =>
          c.var.admin.markScopeStoresFenced(actor, tenantId, scope.id, { whileTenantDeleting: true }));
        await fenceStores();
        if (vertical) await vertical.deleteScope({ tenantId, scopeId: scope.id });
        // Tenant teardown reaps every scope and releases every name by design — force past
        // the bound-hostname guard (which fences the interactive per-scope reap route below).
        await c.var.admin.reapScope(actor, tenantId, scope.id, {
          force: true,
          ...(backup ? { backupRef: backupRefOf(backup) } : {}),
        });
      }
      await c.var.admin.reapTenant(actor, tenantId);
      return c.json(await c.var.admin.getTenant(actor, tenantId));
    } catch (e) {
      if (e instanceof ManagedSignInIncomplete) return refuseStatus(c, 502, ...notReapedForSignIn(e));
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e);
      }
      throw e;
    }
  });

  // -- entitlements (§4.3) ---------------------------------------------------

  app.get('/tenants/:tenantId/entitlements', async (c) =>
    c.json(await c.var.admin.listEntitlements(c.get('actor'), tenantIdSchema.parse(c.req.param('tenantId')))),
  );

  // One tenant's persisted usage, with no price-bearing fields (#2689). This read never
  // wakes a scope or writes a row. A gauge projection is capped at 501 narrow scope rows;
  // request rows at 10,000 plus 30 status rows; model pages at 25 x 501: at most 28
  // directory calls and 23,056 projected rows. Labels are capped at the read source,
  // and no staff ledger row crosses the RPC. The 5-second cooperative budget stops new
  // reads, though it cannot interrupt one in flight. Every cap marks a lower bound.
  // The dashboard credential reaches this path only when its signed tenant pin matches.
  app.get('/tenants/:tenantId/metered-usage', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    if (outsideTenant(c.get('principal'), tenantId)) return refuse(c, 'forbidden', 'forbidden');
    const admin = c.var.admin;
    const actor = c.get('actor');
    const usageNow = options.meteredUsageNow ?? (() => performance.now());
    const deadline = usageNow() + 5_000;
    const readAt = new Date().toISOString();
    const until = readAt.slice(0, 10);
    const since = new Date(Date.parse(`${until}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
    const through = new Date(Date.parse(`${until}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

    const gaugeRead = await admin.readTenantStorageGauge(actor, tenantId, 500);
    const gauge = gaugeRead.gauge;
    const stale = gauge?.oldestReadAt ? Date.parse(readAt) - Date.parse(gauge.oldestReadAt) > 2 * 86_400_000 : false;
    const storageState = gaugeRead.truncated ? 'truncated' : !gauge ? 'unavailable' : gauge.sampled === 0 ? (gauge.total === 0 ? 'empty' : 'not-sampled')
      : gauge.failing > 0 ? 'failing' : stale ? 'stale' : gauge.sampled < gauge.total ? 'partial' : 'complete';
    // Literal output allowlist: never spread a meter row (which also carries plan data).
    const storage = {
      state: storageState,
      bytes: gauge && gauge.sampled > 0 ? gauge.bytes : null,
      estimated: false,
      lowerBound: gaugeRead.truncated,
      truncatedReason: gaugeRead.truncated ? 'scope-cap' : null,
      basis: 'scope-databases' as const,
      sampled: gauge?.sampled ?? 0,
      total: gauge?.total ?? 0,
      failing: gauge?.failing ?? 0,
      oldestReadAt: gauge?.oldestReadAt ?? null,
      excluded: gauge?.excluded ?? [],
    };

    let requests: {
      state: string; requests: number | null; estimated: true; lowerBound: boolean;
      coveredDays: number; totalDays: number; sinceDay: string; untilDay: string;
      lastReadAt: string | null; byVertical: { vertical: string | null; requests: number }[];
      breakdownTruncated: boolean;
    } = {
      state: 'unavailable', requests: null, estimated: true, lowerBound: false,
      coveredDays: 0, totalDays: 30, sinceDay: since, untilDay: through,
      lastReadAt: null, byVertical: [], breakdownTruncated: false,
    };
    let requestDays: UsageDayRequests | null = null;
    if (usageNow() < deadline && admin.listTenantRequestMeter && admin.listRequestMeterDays) {
      const [rows, days] = await Promise.all([
        admin.listTenantRequestMeter(actor, tenantId, since, through, REQUEST_ROLLUP_LIMIT_MAX),
        admin.listRequestMeterDays(actor, since, through),
      ]);
      const covered = days.filter((d) => d.readAt !== null && !d.saturated);
      const coveredDaySet = new Set(covered.map((day) => day.day));
      const clipped = rows.length === REQUEST_ROLLUP_LIMIT_MAX;
      requestDays = { rows: rows.slice(0, REQUEST_ROLLUP_LIMIT_MAX - 1), covered: coveredDaySet, clipped };
      const groups = new Map<string | null, number>();
      let count = 0;
      let countedRows = 0;
      let requestLabelsTruncated = false;
      for (const row of rows.slice(0, REQUEST_ROLLUP_LIMIT_MAX - 1)) {
        if (!coveredDaySet.has(row.day)) continue;
        countedRows++;
        count += row.requests;
        if (row.labelTruncated) requestLabelsTruncated = true;
        else groups.set(row.vertical, (groups.get(row.vertical) ?? 0) + row.requests);
      }
      const byVertical = [...groups].sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''));
      const incomplete = covered.length < 30 || clipped;
      requests = {
        state: covered.length === 0 ? 'unavailable' : clipped ? 'truncated' : countedRows === 0 ? 'empty' : incomplete ? 'partial' : 'complete',
        requests: countedRows > 0 ? count : null,
        estimated: true,
        lowerBound: countedRows > 0 && incomplete,
        coveredDays: covered.length,
        totalDays: 30,
        sinceDay: since,
        untilDay: through,
        lastReadAt: covered.reduce<string | null>((latest, day) => !latest || day.readAt! > latest ? day.readAt : latest, null),
        byVertical: covered.length > 0 ? byVertical.slice(0, 50).map(([vertical, n]) => ({ vertical, requests: n })) : [],
        breakdownTruncated: covered.length > 0 && (byVertical.length > 50 || requestLabelsTruncated),
      };
    }

    const groups = new Map<string, { vertical: string; model: string; calls: number; reportedCalls: number; inputTokens: number; outputTokens: number }>();
    let calls = 0;
    let reportedCalls = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let oldestRecordedAt: string | null = null;
    let newestRecordedAt: string | null = null;
    let truncated = false;
    let truncatedReason: 'page-cap' | 'time-budget' | null = null;
    let modelSkipped = false;
    let labelsTruncated = false;
    const modelDayRows: UsageDayModels['rows'][number][] = [];
    const earlier = (a: string | null, b: string): string => a === null || b < a ? b : a;
    const later = (a: string | null, b: string): string => a === null || b > a ? b : a;
    if (typeof admin.listTenantModelUsageMeter === 'function') {
      let cursor: { at: string; id: string } | undefined;
      for (let page = 0; page < 25; page++) {
        if (usageNow() >= deadline) {
          if (calls > 0) { truncated = true; truncatedReason = 'time-budget'; }
          else modelSkipped = true;
          break;
        }
        const entries = await admin.listTenantModelUsageMeter(actor, { tenantId, since: `${since}T00:00:00Z`, until: `${until}T00:00:00Z`, limit: 501, ...(cursor ? { cursor } : {}) });
        for (const entry of entries.slice(0, 500)) {
          calls++;
          modelDayRows.push({
            day: entry.at.slice(0, 10), vertical: entry.labelTruncated ? null : entry.vertical,
            reported: entry.reported, tokens: entry.inputTokens + entry.outputTokens,
          });
          if (entry.reported) {
            reportedCalls++;
            inputTokens += entry.inputTokens;
            outputTokens += entry.outputTokens;
          }
          oldestRecordedAt = earlier(oldestRecordedAt, entry.at);
          newestRecordedAt = later(newestRecordedAt, entry.at);
          if (entry.labelTruncated) labelsTruncated = true;
          else {
            const key = `${entry.vertical}\u0000${entry.model}`;
            const row = groups.get(key) ?? { vertical: entry.vertical, model: entry.model, calls: 0, reportedCalls: 0, inputTokens: 0, outputTokens: 0 };
            row.calls++;
            if (entry.reported) {
              row.reportedCalls++;
              row.inputTokens += entry.inputTokens;
              row.outputTokens += entry.outputTokens;
            }
            groups.set(key, row);
          }
        }
        truncated = entries.length > 500;
        truncatedReason = truncated ? 'page-cap' : null;
        if (!truncated) break;
        cursor = { at: entries[499]!.at, id: entries[499]!.id };
      }
    }
    const modelGroups = [...groups.values()].sort((a, b) => a.vertical.localeCompare(b.vertical) || a.model.localeCompare(b.model));
    const models = {
      state: typeof admin.listTenantModelUsageMeter !== 'function' || modelSkipped ? 'unavailable' : calls === 0 ? 'empty' : truncated ? 'truncated' : 'complete',
      calls: calls > 0 ? calls : null,
      reportedCalls,
      inputTokens: reportedCalls > 0 ? inputTokens : null,
      outputTokens: reportedCalls > 0 ? outputTokens : null,
      estimated: false,
      lowerBound: truncated,
      truncatedReason,
      since: `${since}T00:00:00Z`,
      until: `${until}T00:00:00Z`,
      oldestRecordedAt,
      newestRecordedAt,
      byVerticalModel: modelGroups.slice(0, 50).map((row) => ({ vertical: row.vertical, model: row.model, calls: row.calls, reportedCalls: row.reportedCalls, inputTokens: row.reportedCalls > 0 ? row.inputTokens : null, outputTokens: row.reportedCalls > 0 ? row.outputTokens : null })),
      breakdownTruncated: modelGroups.length > 50 || labelsTruncated,
    };

    // Scopes sort before days in this read, so a capped one is missing whole scopes from every
    // day. That makes each day a low number with no way to mark which, so the series is dropped.
    let storageDays: UsageDayStorage | null = null;
    if (usageNow() < deadline && admin.listScopeStorage) {
      const rows = await admin.listScopeStorage(actor, { tenantId, since, until: through, limit: STORAGE_HISTORY_LIMIT_MAX });
      if (rows.length < STORAGE_HISTORY_LIMIT_MAX) storageDays = { rows };
    }
    // The tenant's code reviews, priced (#2365): the one figure on this read with a price, because
    // a review is metered to the tenant and the tenant sees what it would cost before it is
    // charged. The lines are the tenant's own in the review scope, folded as the ledger bills.
    let reviews: {
      state: string; calls: number | null; reportedCalls: number; inputTokens: number | null; outputTokens: number | null;
      unpriced: number; wouldCostUsd: string | null; chargedUsd: string | null; zeroRated: boolean; lowerBound: boolean;
      since: string; until: string;
    } | undefined;
    if (options.reviewUsage) {
      const window = { since: `${since}T00:00:00Z`, until: `${until}T00:00:00Z` };
      const zeroRated = options.reviewUsage.zeroRated;
      reviews = { state: 'unavailable', calls: null, reportedCalls: 0, inputTokens: null, outputTokens: null, unpriced: 0, wouldCostUsd: null, chargedUsd: null, zeroRated, lowerBound: false, ...window };
      if (usageNow() < deadline) {
        // The ledger compares `at` as text, and a line's `at` carries milliseconds, so the bounds do
        // too: `T00:00:00Z` sorts after `T00:00:00.500Z` and would drop the first second of the window.
        const lines = await admin.listModelUsage(actor, {
          tenantId, scopeId: options.reviewUsage.scope, since: `${since}T00:00:00.000Z`, until: `${until}T00:00:00.000Z`,
          limit: REVIEW_USAGE_READ_MAX + 1, order: 'asc',
        });
        const kept = lines.slice(0, REVIEW_USAGE_READ_MAX);
        const clipped = lines.length > REVIEW_USAGE_READ_MAX;
        const markup = await markupScheduleFor(admin, actor, tenantId);
        const folded = foldModelUsage(kept, {
          readAt, ...window, marginPercent: platformModelMargin(markup, until),
          ...(markup ? { markup } : {}),
          ...(zeroRated ? { zeroRatedScopes: [options.reviewUsage.scope] } : {}),
        }).totals;
        const reported = kept.filter((line) => line.reported);
        reviews = {
          ...reviews,
          state: kept.length === 0 ? 'empty' : clipped ? 'truncated' : 'complete',
          calls: kept.length > 0 ? kept.length : null,
          reportedCalls: reported.length,
          inputTokens: reported.length > 0 ? folded.inputTokens : null,
          outputTokens: reported.length > 0 ? folded.outputTokens : null,
          unpriced: folded.unpriced,
          // What they would cost at the platform's rate, and what of that is charged: nothing while zero-rated.
          wouldCostUsd: kept.length > 0 ? addDecimal(folded.billedUsd, folded.zeroRatedUsd) : null,
          chargedUsd: kept.length > 0 ? folded.billedUsd : null,
          lowerBound: clipped,
        };
      }
    }
    const hasModelLedger = typeof admin.listTenantModelUsageMeter === 'function' && !modelSkipped;
    let builds: {
      state: string; builds: number | null; ms: number | null; lowerBound: boolean; since: string; until: string;
      byVertical: { vertical: string; builds: number; ms: number }[]; breakdownTruncated: boolean;
    } = { state: 'unavailable', builds: null, ms: null, lowerBound: false, since: `${since}T00:00:00Z`, until: `${until}T00:00:00Z`, byVertical: [], breakdownTruncated: false };
    if (usageNow() < deadline) {
      const rows = await admin.listTenantBuildUsage(actor, { tenantId, since: builds.since, until: builds.until, limit: 501 });
      const kept = rows.slice(0, 500);
      const clipped = rows.length > 500;
      builds = {
        ...builds,
        state: kept.length === 0 ? 'empty' : clipped ? 'truncated' : 'complete',
        builds: kept.length > 0 ? kept.reduce((sum, row) => sum + row.builds, 0) : null,
        ms: kept.length > 0 ? kept.reduce((sum, row) => sum + row.ms, 0) : null,
        lowerBound: clipped,
        byVertical: kept.slice(0, 50).map((row) => ({ vertical: row.vertical, builds: row.builds, ms: row.ms })),
        breakdownTruncated: kept.length > 50,
      };
    }
    return c.json({
      readAt,
      retention: { storageMonths: STORAGE_GAUGE_RETENTION_MONTHS, modelDays: MODEL_USAGE_RETENTION_DAYS, buildDays: BUILD_USAGE_RETENTION_DAYS, requestMonths: BILLING_ROLLUP_RETENTION_MONTHS },
      storage,
      requests,
      models,
      builds,
      ...(reviews ? { reviews } : {}),
      days: usageDays(utcDaysBetween(since, through), {
        requests: requestDays,
        models: hasModelLedger ? { rows: modelDayRows, truncated } : null,
        storage: storageDays,
      }),
    });
  });

  app.put('/tenants/:tenantId/entitlements/:key', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    // The body is the plan half (#33) and optional — a bodyless PUT is the
    // pre-widening bare flag grant, and PATCH semantics in the store mean it
    // preserves whatever plan fields the grant already carries.
    const plan = entitlementGrantInput.parse(await c.req.json().catch(() => ({})));
    const key = c.req.param('key');
    const p = c.get('principal');
    if (p.kind === 'tenant') {
      // #977: a tenant credential may grant its own tenant only what an INSTALL grants —
      // a key some vertical it can see declares (or that vertical's bare slug, the key a
      // vertical declaring none gates on). Anything else is the platform's to grant:
      // `builder`, a plan-gated feature, a key no vertical asked for. And never the plan
      // half: an expiry, a quota or a plan name is pricing, which is not the tenant's.
      if (plan.expiresAt != null || plan.quota != null || plan.plan != null) {
        return refuse(c, 'forbidden', 'a tenant credential grants entitlements without plan fields');
      }
      if (!(await tenantGrantable(p, key))) {
        return refuse(c, 'forbidden', `entitlement '${key}' is not declared by a vertical this tenant can install`);
      }
    }
    await c.var.admin.grantEntitlement(c.get('actor'), tenantId, key, plan);
    return c.json(await c.var.admin.listEntitlements(c.get('actor'), tenantId));
  });

  app.delete('/tenants/:tenantId/entitlements/:key', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    await c.var.admin.revokeEntitlement(c.get('actor'), tenantId, c.req.param('key'));
    return c.json(await c.var.admin.listEntitlements(c.get('actor'), tenantId));
  });

  // -- the meters (§5, #38) --------------------------------------------------
  // Meters 1 and 2, read fleet-wide or narrowed with `?tenantId=`. Meter 3's parts are
  // read at their own routes, not here (`/meters/storage`, `/model-usage`, and the estimated
  // daily request rollup at `/meters/requests`); lake bytes have no reader yet, and exact API counts are not computable, since
  // reads emit nothing on the spine. Meter 4 has no route because it has no number
  // (it needs the cross-tenant order flow). See control-plane.md §5. Staff-only (absent
  // from BUILDER_ROUTES) — a fleet-wide revenue aggregate is the platform's own book, not
  // a builder's view of their installs.
  //
  // GET, and nothing is stored: D-30 is meter, do not bill, so a reading is recomputed
  // per call and stamped with the instant it was taken.
  app.get('/meters', async (c) => {
    const raw = c.req.query('tenantId');
    const tenantId = raw ? tenantIdSchema.parse(raw) : undefined;
    return c.json(await c.var.admin.readMeters(c.get('actor'), tenantId ? { tenantId } : undefined));
  });

  // K-74, A5 (#3471): the delivery broker's shadow comparison for one (tenant, app): per kind, the
  // messages the drain delivered and the broker did not, the reverse, and both sides' latency, read
  // from the broker in the app's serving deployment. Staff-only like `/meters`. Ids, types and times
  // only. The deployment is the one an active, primary install of the app resolves to; a tenant with
  // none has no broker to read (404). #3639: `environment` reads a named environment's broker, through
  // the deployment its scope resolves to; naming none, or `prod`, is production's.
  //
  // #3684, for a controlled trial: `scopeId` compares that one scope alone (no `cursor` beside it), and
  // `since`, an ISO 8601 instant, leaves out what was committed before it, on both sides and before
  // either side's limits. The grace still bounds the window above. The scope must be the tenant's, of
  // this app, and of the environment asked for (an install for production's, one of the environment's
  // scopes for a named one), or the read is refused (404) before any deployment is asked. A deployment
  // from before #3684 ignores both and would answer the whole app's comparison: the client refuses that
  // answer (501) rather than return it under a filtered label.
  app.get('/delivery-broker/comparison', async (c) => {
    const q = z
      .object({
        tenantId: tenantIdSchema,
        vertical: z.string().min(1),
        cursor: z.string().optional(),
        environment: z.union([z.literal(PRODUCTION_ENVIRONMENT), environmentName]).optional(),
        scopeId: scopeIdSchema.optional(),
        since: z.string().optional(),
      })
      .parse({
        tenantId: c.req.query('tenantId'),
        vertical: c.req.query('vertical'),
        cursor: c.req.query('cursor') || undefined,
        environment: c.req.query('environment') || undefined,
        scopeId: c.req.query('scopeId') || undefined,
        since: c.req.query('since') || undefined,
      });
    const since = q.since === undefined ? undefined : comparisonSince(q.since);
    if (since === null) throw new ControlPlaneError(400, `since must be an ISO 8601 instant with a zone, not '${q.since}'`);
    if (q.scopeId !== undefined && q.cursor !== undefined) throw new ControlPlaneError(400, 'a comparison of one scope takes no cursor');
    const named = q.environment && q.environment !== PRODUCTION_ENVIRONMENT ? q.environment : undefined;
    let at: Scope | undefined;
    let environmentScopes: readonly string[] = [];
    if (named) {
      const env = (await c.var.admin.listEnvironments(c.get('actor'), q.tenantId, q.vertical)).find((e) => !e.production && e.name === named);
      environmentScopes = env?.scopeIds ?? [];
      const scopeId = env?.scopeIds[0];
      at = scopeId ? await c.var.admin.getScopeRecord(c.get('actor'), q.tenantId, scopeId) : undefined;
      if (!at) throw new ControlPlaneError(404, `tenant ${q.tenantId} has no environment ${named} of ${q.vertical}`);
    } else {
      const scopes = await c.var.admin.listScopes(c.get('actor'), { tenantId: q.tenantId, vertical: q.vertical, status: 'active' });
      at = scopes.find((s) => s.vertical === q.vertical && s.status === 'active' && isPrimaryScope(s));
      if (!at) throw new ControlPlaneError(404, `tenant ${q.tenantId} has no active install of ${q.vertical}`);
    }
    if (q.scopeId !== undefined) {
      // K-3: another tenant's scope is no record here, the same as one that does not exist.
      const record = await c.var.admin.getScopeRecord(c.get('actor'), q.tenantId, q.scopeId);
      const ours =
        record !== undefined &&
        record.vertical === q.vertical &&
        (named ? environmentScopes.includes(q.scopeId) : isPrimaryScope(record));
      if (!ours) {
        throw new ControlPlaneError(
          404,
          `scope ${q.scopeId} is not a scope of ${q.vertical} in ${named ? `environment ${named}` : 'production'} of tenant ${q.tenantId}`,
        );
      }
    }
    const vertical = await verticalForScope(c, at);
    if (!vertical) throw new ControlPlaneError(502, `no deployment resolves for vertical ${q.vertical}`);
    const filter = { ...(q.scopeId !== undefined ? { scopeId: q.scopeId } : {}), ...(since !== undefined ? { since } : {}) };
    return c.json(await vertical.deliveryComparison(q.tenantId, q.cursor, named, filter));
  });

  // Storage, read on demand (#1524): one tenant's scope-database sizes and their sum.
  // Staff-only like `/meters` (on neither allowlist, so a builder or a tenant token is
  // refused). `tenantId` is REQUIRED. A fleet-wide form would wake every DO in the fleet,
  // the cost the decision rejected. Paged over the tenant's scopes, because every scope
  // read is a DO wake. `readStoragePage` holds the page and concurrency bounds.
  //
  // A scope that names a vertical is read through that vertical's deployment, which
  // holds its DO. When this plane delegates to verticals at all and none resolves, the
  // read FAILS for that scope rather than falling back to the co-located host. On the
  // hosted plane that host's namespace is a module-less placeholder, and waking it would
  // create an empty database and report its size as the scope's.
  const delegatesToVerticals = Boolean(
    options.verticals || options.resolveVertical || options.resolveVerticalVersion || options.resolveVerticalRef,
  );
  app.get('/meters/storage', async (c) => {
    const q = z
      .object({
        tenantId: tenantIdSchema,
        cursor: scopeIdSchema.optional(),
        limit: z.coerce.number().int().min(1).max(STORAGE_PAGE_MAX).default(STORAGE_PAGE_DEFAULT),
      })
      .parse({
        tenantId: c.req.query('tenantId'),
        cursor: c.req.query('cursor') || undefined,
        limit: c.req.query('limit') || undefined,
      });
    const actor = c.get('actor');
    const scopes = await c.var.admin.listScopes(actor, { tenantId: q.tenantId });
    return c.json(
      await readStoragePage({
        tenantId: q.tenantId,
        readAt: new Date().toISOString(),
        scopes: scopes.map((s) => ({ ...s, scopeId: s.id })),
        cursor: q.cursor,
        limit: q.limit,
        read: async (scope) => {
          if (!scope.vertical) return c.var.admin.scopeDatabaseSize(actor, q.tenantId, scope.id);
          const vertical = await verticalForScope(c, scope);
          if (vertical) {
            try {
              return await vertical.databaseSize(scope.id);
            } catch (err) {
              // #2541: a deployment that holds nothing for a scope the directory has reaped or archived
              // since the listing (or does not have) reads 0; any other status holds a store and stays a
              // failure here, as does a directory read that fails.
              if (!isScopeNotHeld(err, scope.id)) throw err;
              if (!(await notHeldIsBenign(() => c.var.admin.getScopeRecord(actor, q.tenantId, scope.id)))) throw err;
              return 0;
            }
          }
          if (delegatesToVerticals) throw new Error(`no deployment resolves for vertical ${scope.vertical}`);
          return c.var.admin.scopeDatabaseSize(actor, q.tenantId, scope.id);
        },
      }),
    );
  });

  // The daily request rollup (#2501): the stored per-(day, tenant, vertical, scope) request
  // counts the platform sweep reads from the router's Analytics Engine datapoints before they
  // age out, and the rollup's record of each day in the window. Staff-only like `/meters`. Every
  // count is an estimate (Analytics Engine samples), and the answer says so twice: `estimated`
  // on the reading and on every row. A directory read; nothing is queried live. `days` is what
  // tells a day without traffic from a day not yet rolled up.
  //
  // A page is at most half the directory's own read bound, so the one row past the page that
  // says the window holds more always fits under it.
  const REQUEST_ROLLUP_PAGE_MAX = REQUEST_ROLLUP_LIMIT_MAX / 2;
  // Unless a window is named, the 31 days ending at `until`, both ends included.
  const windowSince = (until: string) => new Date(Date.parse(`${until}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10);
  app.get('/meters/requests', async (c) => {
    const admin = c.var.admin;
    if (!admin.listRequestDays || !admin.listRequestRollupDays) {
      return refuseStatus(c, 501, 'this control plane keeps no request rollup');
    }
    const today = new Date().toISOString().slice(0, 10);
    const q = z
      .object({
        tenantId: tenantIdSchema.optional(),
        scopeId: scopeIdSchema.optional(),
        vertical: z.string().min(1).optional(),
        since: utcDay.optional(),
        until: utcDay.default(today),
        limit: z.coerce.number().int().min(1).max(REQUEST_ROLLUP_PAGE_MAX).default(REQUEST_ROLLUP_LIMIT_DEFAULT),
      })
      .parse({
        tenantId: c.req.query('tenantId') || undefined,
        scopeId: c.req.query('scopeId') || undefined,
        vertical: c.req.query('vertical') || undefined,
        since: c.req.query('since') || undefined,
        until: c.req.query('until') || undefined,
        limit: c.req.query('limit') || undefined,
      });
    const since = q.since ?? windowSince(q.until);
    if (since > q.until) return refuse(c, 'validation_failed', '`since` is after `until`');
    const actor = c.get('actor');
    // One row past the page says whether the window holds more than it returned.
    const rows = await admin.listRequestDays(actor, {
      ...(q.tenantId ? { tenantId: q.tenantId } : {}),
      ...(q.scopeId ? { scopeId: q.scopeId } : {}),
      ...(q.vertical ? { vertical: q.vertical } : {}),
      since,
      until: q.until,
      limit: q.limit + 1,
    });
    const days = await admin.listRequestRollupDays(actor, { since, until: q.until });
    return c.json(
      requestRollupReading.parse({
        estimated: true,
        since,
        until: q.until,
        rows: rows.slice(0, q.limit),
        truncated: rows.length > q.limit,
        days,
      }),
    );
  });

  // The daily Cloudflare cost rollup (#3316): the stored cost inputs per (day, script, scope, Durable
  // Object class, billed dimension), attributed through the directory, and the rollup's record of each
  // day in the window. Staff-only like `/meters`. Quantities only, never a price: the markup schedule
  // prices them at read. A directory read; nothing is queried live.
  const COST_ROLLUP_PAGE_MAX = COST_ROLLUP_LIMIT_MAX / 2;
  app.get('/meters/cloudflare-costs', async (c) => {
    const admin = c.var.admin;
    if (!admin.listCostDays || !admin.listCostRollupDays) {
      return refuseStatus(c, 501, 'this control plane keeps no Cloudflare cost rollup');
    }
    const today = new Date().toISOString().slice(0, 10);
    const q = z
      .object({
        tenantId: tenantIdSchema.optional(),
        scopeId: scopeIdSchema.optional(),
        vertical: z.string().min(1).optional(),
        attribution: costAttribution.optional(),
        since: utcDay.optional(),
        until: utcDay.default(today),
        limit: z.coerce.number().int().min(1).max(COST_ROLLUP_PAGE_MAX).default(COST_ROLLUP_LIMIT_DEFAULT),
      })
      .parse({
        tenantId: c.req.query('tenantId') || undefined,
        scopeId: c.req.query('scopeId') || undefined,
        vertical: c.req.query('vertical') || undefined,
        attribution: c.req.query('attribution') || undefined,
        since: c.req.query('since') || undefined,
        until: c.req.query('until') || undefined,
        limit: c.req.query('limit') || undefined,
      });
    const since = q.since ?? windowSince(q.until);
    if (since > q.until) return refuse(c, 'validation_failed', '`since` is after `until`');
    const actor = c.get('actor');
    const rows = await admin.listCostDays(actor, {
      ...(q.tenantId ? { tenantId: q.tenantId } : {}),
      ...(q.scopeId ? { scopeId: q.scopeId } : {}),
      ...(q.vertical ? { vertical: q.vertical } : {}),
      ...(q.attribution ? { attribution: q.attribution } : {}),
      since,
      until: q.until,
      limit: q.limit + 1,
    });
    const days = await admin.listCostRollupDays(actor, { since, until: q.until });
    return c.json(costRollupReading.parse({ since, until: q.until, rows: rows.slice(0, q.limit), truncated: rows.length > q.limit, days }));
  });

  // #3316: load one day of a raw Cloudflare usage snapshot into the cost rollup, for the history the
  // analytics no longer answer for. The day is attributed through the directory by the same code the
  // scheduled pass runs. A day already read is refused, so a snapshot never replaces a read that
  // carries its confidence intervals; so is a day that has not ended. Staff-only like `/meters`.
  app.post('/meters/cloudflare-costs/days', async (c) => {
    const admin = c.var.admin;
    if (!admin.recordCostDay || !admin.listCostRollupDays) {
      return refuseStatus(c, 501, 'this control plane keeps no Cloudflare cost rollup');
    }
    const usage = cloudflareUsageDay.parse(await c.req.json());
    if (usage.day >= new Date().toISOString().slice(0, 10)) {
      return refuse(c, 'validation_failed', `${usage.day} has not ended`);
    }
    const actor = c.get('actor');
    const [read] = await admin.listCostRollupDays(actor, { since: usage.day, until: usage.day });
    if (read?.readAt) return refuse(c, 'conflict', `${usage.day} was already read at ${read.readAt}; a snapshot does not replace it`);
    const { recorded } = await admin.recordCostDay(actor, { day: usage.day, attemptedAt: new Date().toISOString(), usage });
    return c.json({ day: usage.day, recorded }, 201);
  });

  // #3316: container usage for days the rollup read before it read Containers, from a snapshot
  // taken while Cloudflare still kept it (32 days). Before sandboxes carried a tenant label, the
  // only link from a container to a team is its instance, which is the builder Sandbox object of
  // one of that team's projects or builds: each team's objects are read from the builder once, and
  // an unlabelled instance found among them is charged to that team. Only container rows are
  // added; a day not read yet, or one already holding container rows, is refused per day and left
  // as it was. Staff-only like `/meters`.
  app.post('/meters/cloudflare-costs/containers', async (c) => {
    const admin = c.var.admin;
    if (!admin.recordCostContainers) return refuseStatus(c, 501, 'this control plane keeps no Cloudflare cost rollup');
    const body = costContainersBackfill.parse(await c.req.json());
    const actor = c.get('actor');
    const owners = new Map<string, { tenantId: string; app: string | null }>();
    if (options.builderSandboxObjects) {
      for (const tenant of await admin.listTenants(actor)) {
        for (const o of await options.builderSandboxObjects(tenant.id)) owners.set(o.objectId, { tenantId: tenant.id, app: o.app });
      }
    }
    let matched = 0;
    const days = [];
    for (const { day, containers } of body.days) {
      const labelled = containers.map((row) => {
        const owner = row.tenant === null ? owners.get(row.instanceId) : undefined;
        if (!owner) return row;
        matched += 1;
        return { ...row, tenant: owner.tenantId, app: row.app ?? owner.app };
      });
      const result = await admin.recordCostContainers(actor, { day, containers: labelled });
      days.push({ day, recorded: 'recorded' in result ? result.recorded : 0, refused: 'refused' in result ? result.refused : null });
    }
    return c.json(costContainersBackfillResult.parse({ matched, days }), 201);
  });

  // Platform usage, priced (#3316): the cost rollup, router requests and stored bytes over a window
  // of closed UTC days, costed at Cloudflare's list price and priced at the markup schedule. Two
  // readings of one fold: the tenant's (`/tenants/:tenantId/platform-usage`, price only, never cost
  // or markup) and staff's (`/meters/platform-costs`, cost, markup and price side by side, plus the
  // residual no tenant is charged for). `?days=` (1–92, default 30) ending `?until=` (default
  // yesterday). A day the cost rollup has not read counts nothing, and says so.
  const platformWindow = (c: Context): { since: string; until: string } | Response => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const q = z
      .object({
        days: z.coerce.number().int().min(1).max(PLATFORM_USAGE_DAYS_MAX).default(30),
        until: utcDay.default(yesterday),
      })
      .parse({ days: c.req.query('days') || undefined, until: c.req.query('until') || undefined });
    if (q.until > yesterday) return refuse(c, 'validation_failed', `${q.until} has not ended`);
    const since = new Date(Date.parse(`${q.until}T00:00:00Z`) - (q.days - 1) * 86_400_000).toISOString().slice(0, 10);
    return { since, until: q.until };
  };
  const platformUsageInputs = async (
    admin: HostAdmin,
    actor: PlatformActorId,
    window: { since: string; until: string },
    tenantId?: TenantId,
  ): Promise<PlatformUsageInputs | null> => {
    // Every source or none: a host without request or storage history would read as zero usage.
    if (!admin.sumCostDays || !admin.listCostRollupDays || !admin.listRequestDays || !admin.listScopeStorage) return null;
    const schedule = await markupScheduleFor(admin, actor, tenantId);
    if (!schedule) return null;
    const filter = { ...(tenantId ? { tenantId } : {}), ...window };
    // The day ledger first: a day's marker and its rows commit together, so every day it calls
    // read has its rows in the totals read after it. Read the other way, a day committed between
    // the two reads would count as read with no usage.
    const reads = await admin.listCostRollupDays(actor, window);
    const [costs, requests, storage] = await Promise.all([
      admin.sumCostDays(actor, filter),
      admin.listRequestDays(actor, { ...filter, limit: REQUEST_ROLLUP_LIMIT_MAX }).then((rows) => ({ rows, truncated: rows.length >= REQUEST_ROLLUP_LIMIT_MAX })),
      admin.listScopeStorage(actor, { ...filter, limit: STORAGE_HISTORY_LIMIT_MAX }).then((rows) => ({ rows, truncated: rows.length >= STORAGE_HISTORY_LIMIT_MAX })),
    ]);
    return { ...window, readAt: new Date().toISOString(), costs, reads, requests, storage, schedule };
  };
  app.get('/tenants/:tenantId/platform-usage', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    if (outsideTenant(c.get('principal'), tenantId)) return refuse(c, 'forbidden', 'forbidden');
    const window = platformWindow(c);
    if (window instanceof Response) return window;
    const inputs = await platformUsageInputs(c.var.admin, c.get('actor'), window, tenantId);
    if (!inputs) return refuseStatus(c, 501, 'this control plane keeps no Cloudflare cost rollup, request or storage history, or markup schedule');
    return c.json(tenantPlatformUsage.parse(foldTenantPlatformUsage(inputs, tenantId)));
  });
  app.get('/meters/platform-costs', async (c) => {
    const window = platformWindow(c);
    if (window instanceof Response) return window;
    const inputs = await platformUsageInputs(c.var.admin, c.get('actor'), window);
    if (!inputs) return refuseStatus(c, 501, 'this control plane keeps no Cloudflare cost rollup, request or storage history, or markup schedule');
    return c.json(staffPlatformCosts.parse(foldStaffPlatformCosts(inputs)));
  });

  // The daily meter snapshot (#2501): meters 1 and 2 as the first scheduled pass of each UTC day
  // found them, one row per (day, tenant), and the record of each day in the window. Staff-only
  // like `/meters`. A directory read; nothing is recomputed, so a past day reads as it was then.
  // `days` is what tells a day no pass took from a day whose snapshot met no tenant. The page bound
  // leaves room under the directory's own for the one row past it.
  const METER_DAYS_PAGE_MAX = METER_DAYS_LIMIT_MAX / 2;
  app.get('/meters/days', async (c) => {
    const admin = c.var.admin;
    if (!admin.listMeterDays || !admin.listMeterDayTakes) {
      return refuseStatus(c, 501, 'this control plane keeps no meter snapshots');
    }
    const today = new Date().toISOString().slice(0, 10);
    const q = z
      .object({
        tenantId: tenantIdSchema.optional(),
        since: utcDay.optional(),
        until: utcDay.default(today),
        limit: z.coerce.number().int().min(1).max(METER_DAYS_PAGE_MAX).default(METER_DAYS_LIMIT_DEFAULT),
      })
      .parse({
        tenantId: c.req.query('tenantId') || undefined,
        since: c.req.query('since') || undefined,
        until: c.req.query('until') || undefined,
        limit: c.req.query('limit') || undefined,
      });
    const since = q.since ?? windowSince(q.until);
    if (since > q.until) return refuse(c, 'validation_failed', '`since` is after `until`');
    const actor = c.get('actor');
    const rows = await admin.listMeterDays(actor, {
      ...(q.tenantId ? { tenantId: q.tenantId } : {}),
      since,
      until: q.until,
      limit: q.limit + 1,
    });
    const days = await admin.listMeterDayTakes(actor, { since, until: q.until });
    return c.json(
      meterDaysReading.parse({ since, until: q.until, rows: rows.slice(0, q.limit), truncated: rows.length > q.limit, days }),
    );
  });

  // The daily stale-scopes report (#3313): the scopes nothing will clean up, as the latest daily
  // pass found them, each with how long it has been true. Staff-only like `/meters`, and a directory
  // read: nothing is judged here. It moves no scope; a person archives through the scope's own door.
  app.get('/stale-scopes', async (c) => {
    const admin = c.var.admin;
    if (!admin.listStaleScopes || !admin.listStaleScopeTakes) {
      return refuseStatus(c, 501, 'this control plane keeps no stale-scopes report');
    }
    const q = z
      .object({
        tenantId: tenantIdSchema.optional(),
        finding: staleScopeFindingKind.optional(),
        limit: z.coerce.number().int().min(1).max(STALE_SCOPES_LIMIT_MAX - 1).default(STALE_SCOPES_LIMIT_DEFAULT),
      })
      .parse({
        tenantId: c.req.query('tenantId') || undefined,
        finding: c.req.query('finding') || undefined,
        limit: c.req.query('limit') || undefined,
      });
    const actor = c.get('actor');
    const rows = await admin.listStaleScopes(actor, {
      ...(q.tenantId ? { tenantId: q.tenantId } : {}),
      ...(q.finding ? { finding: q.finding } : {}),
      limit: q.limit + 1,
    });
    const takes = await admin.listStaleScopeTakes(actor, { since: windowSince(new Date().toISOString().slice(0, 10)) });
    return c.json(
      staleScopesReading.parse({
        findings: rows.slice(0, q.limit),
        truncated: rows.length > q.limit,
        latest: takes.at(-1) ?? null,
      }),
    );
  });

  // -- per-tenant stores (#301, #473) ----------------------------------------
  // The two ledgers as INVENTORY — what `listTenantStores`/`listBlobStores` were always
  // meant to answer for a staff surface: which database and which bucket hold this
  // tenant's bytes, by the provider's own id. Read-only by construction (there is no
  // route that mints a store; provisioning does that), and staff-only — not in
  // BUILDER_ROUTES, because a builder asking "which D1 backs my install" is a different,
  // owner-narrowed question than staff asking "where does this tenant live".
  app.get('/tenants/:tenantId/stores', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const actor = c.get('actor');
    const [tenantStores, blobStores] = await Promise.all([
      c.var.admin.listTenantStores(actor, { tenantId }),
      c.var.admin.listBlobStores(actor, { tenantId }),
    ]);
    return c.json({ tenantStores, blobStores });
  });

  // -- identity mirror (builder-plane.md §4) ---------------------------------
  // Builder auth (`whoami`, the CLI session reader) resolves `userId → tenants`
  // against THIS deployment's identity directory, but the links are created at
  // dashboard sign-up in the Dashboard's OWN deployment — a different DO. This
  // pair is the mirror seam the dashboard writes through (idempotent, keyed the
  // same as its local links). Not in BUILDER_ROUTES: a builder cannot write the
  // directory that authenticates builders — service/staff only, fail-closed.

  const mirrorIdentityBody = identityLink.omit({ tenantId: true });
  app.put('/tenants/:tenantId/identities', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const link = mirrorIdentityBody.parse(await c.req.json());
    // The pool must exist before a link can land in it (central topology, K-23);
    // registering an existing pool is a no-op.
    await c.var.admin.registerIdentityPool(c.get('actor'), { provider: link.provider, topology: 'central', tenantId: null });
    await c.var.admin.linkIdentity(c.get('actor'), { ...link, tenantId });
    return c.body(null, 204);
  });

  app.delete('/tenants/:tenantId/identities/:principal', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    await c.var.admin.unlinkIdentity(c.get('actor'), tenantId, principalIdSchema.parse(c.req.param('principal')));
    return c.body(null, 204);
  });

  // The read half of the mirror seam (#406): what the directory currently links for a
  // tenant — the console's offboarding view, and the way to verify an unlink landed.
  app.get('/tenants/:tenantId/identities', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    return c.json(await c.var.admin.listIdentityLinks(c.get('actor'), tenantId));
  });

  // The tenant's live connection grants (#592) — the readable "what may this connection
  // invoke" (connections.md §6.2.4 Q2), and the rows provision/reconcile deliver from.
  app.get('/tenants/:tenantId/connection-grants', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    return c.json(await c.var.admin.listConnectionGrants(c.get('actor'), tenantId));
  });

  // -- the connection store, tenant-scoped (connections.md §3.5) -------------
  //
  // The dashboard's door to the PLATFORM's connection store. The dashboard keeps its own
  // directory (its GitHub App connections live there, consumed by the dashboard itself),
  // but a provider credential a PLATFORM-run connector consumes (Scrive, Fortnox) must
  // land in THIS directory — `connector:<provider>` dispatch opens connections here, and
  // a row written anywhere else is invisible to it. Metadata only on the read: the
  // `Connection` type cannot carry a secret (contract-tested), so listing is safe as-is.
  // Not in BUILDER_ROUTES — service/staff only, fail-closed, same law as the identity
  // mirror above.

  app.get('/tenants/:tenantId/connections', async (c) => {
    const filter = connectionFilter.parse({
      tenantId: tenantIdSchema.parse(c.req.param('tenantId')),
      vertical: c.req.query('vertical'),
      provider: c.req.query('provider'),
      includeRevoked: c.req.query('includeRevoked') === '1' ? true : undefined,
    });
    return c.json(await c.var.admin.listConnections(c.get('actor'), filter));
  });

  // -- connection health, fleet-wide (#1690) -----------------------------------
  //
  // The staff console's Health → Connections read: every tenant's connections, each with
  // its derived health (`deriveConnectionHealth`, contracts) and refresh-expiry warning,
  // plus connector dead letters counted per provider. Read-only, and staff/service only
  // by construction: it is neither in BUILDER_ROUTES nor in the tenant credential's
  // TENANT_ROUTES, so both default-deny it — and it lives outside `/tenants/:id` so no
  // future tenant-path pin can reach it by pattern.
  //
  // Secrets: the read goes through the AUDITED `listConnections` (the access log records
  // the filter and a count, never rows — §3.4's rule for the log), whose `Connection`
  // cannot carry a credential; and each row is then projected through
  // `toConnectionHealthEntry`'s allow-list rather than spread, so a widened row upstream
  // does not ride out to a browser.
  //
  // Cost: `listConnections` has no page of its own, so this loads the (filtered) fleet's
  // connection rows on every request and pages in memory. Unfiltered that is a full scan
  // of `_substrat_connections`, a table in the low hundreds today. Past ~2,000 live rows
  // (a directory read and a response-time cost paid on every console load) it wants a
  // keyset page pushed into the adapter, which the derived-status filter makes
  // non-trivial, because health is not a column. No cache: a stale health view is the
  // one thing this page must not show. Filter-then-page is deliberate: paging first would hand back a short or
  // empty page while a cursor still existed.
  app.get('/connections/health', async (c) => {
    const q = connectionHealthQuery.parse({
      status: c.req.query('status'),
      provider: c.req.query('provider'),
      tenantId: c.req.query('tenantId'),
      q: c.req.query('q'),
      limit: c.req.query('limit'),
      cursor: c.req.query('cursor'),
      order: c.req.query('order'),
    });
    const now = new Date();
    const rows = await c.var.admin.listConnections(c.get('actor'), {
      ...(q.tenantId ? { tenantId: q.tenantId } : {}),
      ...(q.provider ? { provider: q.provider } : {}),
    });
    const all = rows.map((r) => toConnectionHealthEntry(r, now)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const summary: ConnectionHealthPage['summary'] = {
      total: all.length,
      healthy: 0,
      erroring: 0,
      stale: 0,
      'never-used': 0,
      expiring: 0,
      expired: 0,
    };
    for (const e of all) {
      summary[e.health] += 1;
      if (e.expiryWarning === 'soon') summary.expiring += 1;
      if (e.expiryWarning === 'expired') summary.expired += 1;
    }
    // #1716: ids are Crockford-base32 ULIDs, drawn from a small alphabet that a short
    // human needle collides with by chance (`a2` inside a random 16-char tail, ~1.5%
    // of the time) — worse, two ids minted in the same millisecond share a monotonic
    // prefix, so one hit there matches every row born that millisecond. The console's
    // box promises "provider, vertical, account, or error" (ConnectionsHealth.tsx) —
    // never ids — so only THOSE fields get substring matching. A tenant already has the
    // exact `?tenantId=` filter, so `e.tenantId` gets no needle match at all. Pasting a
    // connection id still finds its row: `q` equal to the WHOLE id, case-insensitively,
    // is an exact match a fragment can never collide with.
    const needle = q.q?.toLowerCase();
    const matching = all.filter(
      (e) =>
        (!q.status || e.health === q.status) &&
        (!needle ||
          e.id.toLowerCase() === needle ||
          [e.provider, e.vertical, e.label, e.externalAccountRef, e.lastError].some((f) =>
            f?.toLowerCase().includes(needle),
          )),
    );
    const page = pageSlice(matching, { limit: q.limit, cursor: q.cursor }, (e) => e.id);

    // Connector dead letters. A hosted vertical is CP-less, so its connector deliveries
    // run as `connector:<provider>` platform intents, and a terminal or given-up intent
    // lands an ops-failure row (platform-drain.ts) — directory-side, so this is one
    // bounded query per provider rather than a walk over every scope. What it cannot see:
    // an IN-PROCESS executor drain's dead letters (a host that runs connectors itself —
    // dev, self-host), which journal only in the scope.
    const since = new Date(now.getTime() - CONNECTOR_DEAD_LETTER_WINDOW_DAYS * 86_400_000).toISOString();
    const providers = q.provider ? [q.provider] : [...new Set(rows.map((r) => r.provider))].sort();
    const deadLetters = await Promise.all(
      providers.map(async (provider) => {
        const found = await c.var.admin.listOpsFailures(c.get('actor'), {
          operation: `intent.${connectorDispatchKind(provider)}`,
          ...(q.tenantId ? { tenantId: q.tenantId } : {}),
          since,
          limit: CONNECTOR_DEAD_LETTER_CAP + 1,
        });
        return {
          provider,
          count: Math.min(found.length, CONNECTOR_DEAD_LETTER_CAP),
          capped: found.length > CONNECTOR_DEAD_LETTER_CAP,
        };
      }),
    );

    const body: ConnectionHealthPage = {
      ...page,
      summary,
      deadLetters,
      deadLettersSince: since,
      staleAfterDays: CONNECTION_STALE_DAYS,
      expiryWarningDays: CONNECTION_EXPIRY_WARNING_DAYS,
      asOf: now.toISOString(),
    };
    return c.json(body);
  });

  // -- connector calls, fleet-wide, over time (#1691) ---------------------------
  //
  // The trend behind the health line above: calls and errors per provider, bucketed,
  // from the connector-call dataset the host writes on every settled call (kernel
  // `connector-calls.ts`). Staff/service only by the same construction as
  // `/connections/health` — in neither BUILDER_ROUTES nor TENANT_ROUTES, so both
  // credentials default-deny it. 501 when the reader has no dataset named: an empty
  // series would draw as "no calls". Up to a week, because "is this provider getting
  // worse this week" is the question it exists for.
  app.get('/connections/calls', async (c) => {
    if (!options.observability?.connectorCallsSeries) {
      return refuseStatus(c, 501, 'connector-call analytics are not configured on this control plane');
    }
    const input = z
      .object({
        hours: z.coerce.number().int().min(1).max(168).default(24),
        // A provider slug — and the character set the AE literal accepts, so a bad one is
        // this route's 400 rather than the reader's 500.
        provider: z.string().regex(/^[A-Za-z0-9_\-.]{1,64}$/).optional(),
      })
      .parse({ hours: c.req.query('hours'), provider: c.req.query('provider') || undefined });
    const buckets = await options.observability.connectorCallsSeries(input);
    return c.json({ hours: input.hours, buckets });
  });

  // The same dataset, with the tenant predicate enforced by the reader. The tenant
  // credential can reach only this path, never the fleet-wide sibling above.
  app.get('/tenants/:tenantId/connections/calls', async (c) => {
    if (!options.observability?.connectorCallsSeries) {
      return refuseStatus(c, 501, 'connector-call analytics are not configured on this control plane');
    }
    const input = z.object({
      tenantId: tenantIdSchema,
      hours: z.coerce.number().int().min(1).max(72).default(24),
      provider: z.string().regex(/^[A-Za-z0-9_\-.]{1,64}$/).optional(),
      since: z.string().datetime({ offset: true }).optional(),
      until: z.string().datetime({ offset: true }).optional(),
    }).parse({
      tenantId: c.req.param('tenantId'),
      hours: c.req.query('hours'),
      provider: c.req.query('provider') || undefined,
      since: c.req.query('since'),
      until: c.req.query('until'),
    });
    try { resolveObservabilityWindow(input); } catch (e) { throw new ControlPlaneError(400, (e as Error).message); }
    if (input.since !== undefined && !options.observability.absoluteTenantWindows) {
      throw new ControlPlaneError(501, 'absolute tenant telemetry windows are not supported by this backend');
    }
    const buckets = await options.observability.connectorCallsSeries(input);
    return c.json({ hours: input.hours, buckets });
  });

  // -- platform-request backlog, fleet-wide (#1690 §2) -----------------------
  //
  // "Is the platform's own intent drain keeping up" — composed from the SAME ops-failure
  // record the dead-letter count above reads, generalized from one provider family to
  // every known intent kind. Staff/service only by the same construction as
  // `/connections/health` — absent from BUILDER_ROUTES and TENANT_ROUTES, so both
  // credentials default-deny it.
  //
  // `total` is a count of terminal FAILURES, never a queue depth (see `platformRequestBacklog`'s
  // doc): a still-`pending` intent lives in the vertical's own scope DO and nothing here
  // walks the fleet to find it. A `0` means "nothing has given up lately", not "nothing is
  // waiting" — the console tile is worded to keep that distinction, not just this comment.
  // What IS waiting is `pending` (#1840): the newest `platform-request` sweep row, which the
  // platform sweep writes once per pass from the fan-out it already pays. As fresh as that
  // pass, and null — never 0 — when no pass is on record.
  app.get('/platform-requests/backlog', async (c) => {
    const now = new Date();
    const since = new Date(now.getTime() - PLATFORM_REQUEST_BACKLOG_WINDOW_DAYS * 86_400_000).toISOString();
    // The fixed kinds the platform itself registers, plus one `connector:<provider>` kind
    // per provider that has (or had) a live connection anywhere in the fleet — the same
    // derivation the dead-letter count above uses, since that kind only exists for a
    // provider some connection actually names.
    const providers = [...new Set((await c.var.admin.listConnections(c.get('actor'), { includeRevoked: true })).map((r) => r.provider))];
    const kinds = [
      PROVISION_SIBLING_KIND,
      ARCHIVE_SCOPE_KIND,
      PROVISION_TENANT_KIND,
      SET_ENTITLEMENTS_KIND,
      MODEL_USAGE_KIND,
      SWEEP_RUNS_KIND,
      ...providers.map(connectorDispatchKind),
    ];
    // The drain's newest pass is independent of the failure counts, so it rides alongside them.
    const [counts, [lastPass]] = await Promise.all([
      Promise.all(
        kinds.map(async (kind) => {
          const found = await c.var.admin.listOpsFailures(c.get('actor'), {
            operation: `intent.${kind}`,
            since,
            limit: PLATFORM_REQUEST_BACKLOG_CAP + 1,
          });
          return {
            count: Math.min(found.length, PLATFORM_REQUEST_BACKLOG_CAP),
            capped: found.length > PLATFORM_REQUEST_BACKLOG_CAP,
          };
        }),
      ),
      c.var.admin.listSweepRuns(c.get('actor'), { kind: 'platform-request', unit: 'fleet', limit: 1 }),
    ]);
    const body: PlatformRequestBacklog = {
      total: counts.reduce((sum, k) => sum + k.count, 0),
      capped: counts.some((k) => k.capped),
      since,
      windowDays: PLATFORM_REQUEST_BACKLOG_WINDOW_DAYS,
      // A row without totals is not a pass this route can read a count from; it answers
      // null like no row at all rather than inventing a zero.
      pending: lastPass?.platformRequests
        ? { count: lastPass.platformRequests.pending, asOf: lastPass.at, floor: lastPass.outcome !== 'ok' }
        : null,
    };
    return c.json(body);
  });

  // The same upsert semantics as `/internal/connections/upsert` (§3.5.2) — create under a
  // fresh id, or rotate the one live row in place so its grant tuples survive — behind
  // platform-actor auth instead of the vertical-harness PLATFORM_SECRET. The tenant is
  // the path's, never the body's: a body naming a different tenant is refused, not
  // silently rewritten.
  app.post('/tenants/:tenantId/connections', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const raw = await c.req.json();
    const body = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
    if (body.tenantId !== undefined && body.tenantId !== tenantId) {
      return refuse(c, 'validation_failed', 'body tenantId disagrees with the route tenant');
    }
    try {
      return c.json(
        // Always tenant-owned (#2732): a scope's own connection is made only by that scope, through
        // the vertical's relay.
        await relayConnectionUpsert(c.var.host, c.get('actor'), { ...body, tenantId, owner: 'tenant' }, {
          probeCandidate,
          prepareCandidate,
          accountFromProbe,
          ...(options.verticalConnectorDeclaration ? { declarationOf: options.verticalConnectorDeclaration } : {}),
          ...(options.onConnectionUpserted
            ? { onUpserted: (connection) => afterResponse(c, options.onConnectionUpserted!(connection)) }
            : {}),
        }),
      );
    } catch (err) {
      if (err instanceof ConnectionRelayError && err.status < 500) {
        // A refusal carries the provider's own answer, so a console can show WHY rather
        // than "save failed" — the whole point of checking before writing.
        const probe = err.probe ? { probe: err.probe } : undefined;
        // #113: by the code its status carries (a 422 has none, and stays about:blank).
        return err.code ? refuse(c, err.code, err.message, probe) : refuseStatus(c, err.status, err.message, probe);
      }
      // A 5xx relay refusal (#603: this deployment holds no seal key) is the PLATFORM
      // failing, not the caller — rethrown so the shared boundary maps it (still a 503
      // with this message) and records the ops-failure row a console can list. Answering
      // it here would leave the operator's screen as the only place it was ever seen.
      throw err;
    }
  });

  // #3410: the end of a consent round a vertical asked for as a scope's OWN connection
  // (`/internal/connections/connect-url` with `owner: 'scope'`). The route above is always the
  // tenant's; here the scope's request is the round's signed state, which this plane minted and
  // verifies again. See `consented-connection.ts`.
  app.post('/tenants/:tenantId/connections/consented', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    try {
      return c.json(
        await relayConsentedConnection(c.var.host, c.get('actor'), tenantId, await c.req.json().catch(() => undefined), {
          ...(options.connectState ? { connectState: options.connectState } : {}),
          ...(options.connectionLandings ? { landings: options.connectionLandings } : {}),
          scopeOwnable: (provider) => options.connectionInspectors?.[provider]?.scopeOwned === true,
          upsert: {
            probeCandidate,
            prepareCandidate,
            accountFromProbe,
            ...(options.onConnectionUpserted
              ? { onUpserted: (connection) => afterResponse(c, options.onConnectionUpserted!(connection)) }
              : {}),
          },
        }),
      );
    } catch (err) {
      if (err instanceof ConnectionRelayError && err.status < 500) {
        const probe = err.probe ? { probe: err.probe } : undefined;
        return err.code ? refuse(c, err.code, err.message, probe) : refuseStatus(c, err.status, err.message, probe);
      }
      throw err;
    }
  });

  // Revoke — terminal (the sealed secret is deleted, grants tombstone; a replacement is a
  // new connection). Tenant-scoped with K-3 existence hiding: a foreign tenant's
  // connection id is indistinguishable from an absent one. Idempotent: revoking an
  // already-revoked row is a 204 no-op, not an error.
  app.delete('/tenants/:tenantId/connections/:id', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const id = c.req.param('id');
    const rows = await c.var.admin.listConnections(c.get('actor'), { tenantId, includeRevoked: true });
    const row = rows.find((r) => r.id === id);
    if (!row) return refuse(c, 'not_found', 'unknown connection');
    if (row.status !== 'revoked') await c.var.admin.revokeConnection(c.get('actor'), row.id);
    return c.body(null, 204);
  });

  // -- a vertical's mailed connect links, tenant-scoped (connections.md §3.5.4) ---------
  //
  // The dashboard's half of a link a VERTICAL minted (`/internal/connections/connect-links`):
  // its consent landing asks whether the row still stands, its callback spends the row
  // before storing and restores it if the store fails, and its integrations card lists and
  // revokes them. The tenant is the path's; the scope is named on every call and is half
  // the store's key, so another scope's link — or another tenant's — reads as absent (K-3).
  // Not in BUILDER_ROUTES: a builder has no business spending a tenant's consent round.
  const connectLinkScope = z.object({ scopeId: scopeIdSchema });

  app.get('/tenants/:tenantId/connect-links', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const q = connectLinkScope
      .extend({ provider: connectionProvider.optional(), outstanding: z.literal('1').optional() })
      .parse({
        scopeId: c.req.query('scopeId'),
        provider: c.req.query('provider') || undefined,
        outstanding: c.req.query('outstanding') || undefined,
      });
    return c.json(
      await c.var.admin.listConnectLinks(c.get('actor'), {
        tenantId,
        scopeId: q.scopeId,
        ...(q.provider ? { provider: q.provider } : {}),
        ...(q.outstanding ? { outstandingOnly: true } : {}),
      }),
    );
  });

  app.get('/tenants/:tenantId/connect-links/:linkId', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const { scopeId } = connectLinkScope.parse({ scopeId: c.req.query('scopeId') });
    const link = await c.var.admin.getConnectLink(c.get('actor'), {
      tenantId,
      scopeId,
      id: connectLinkId.parse(c.req.param('linkId')),
    });
    return link ? c.json(link) : refuse(c, 'not_found', 'unknown connect link');
  });

  // The callback's spend. A refusal is a 200 carrying the typed reason, not an error status:
  // "already used" is the answer to the question asked, and the callback renders each one.
  app.post('/tenants/:tenantId/connect-links/:linkId/consume', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const body = connectLinkScope
      .extend({
        provider: connectionProvider,
        accountRef: z.string().max(256).optional(),
        accountLabel: z.string().max(256).optional(),
      })
      .parse(await c.req.json());
    return c.json(
      await c.var.admin.consumeConnectLink(c.get('actor'), {
        ...body,
        tenantId,
        id: connectLinkId.parse(c.req.param('linkId')),
      }),
    );
  });

  app.post('/tenants/:tenantId/connect-links/:linkId/restore', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const { scopeId } = connectLinkScope.parse(await c.req.json());
    const restored = await c.var.admin.restoreConnectLink(c.get('actor'), {
      tenantId,
      scopeId,
      id: connectLinkId.parse(c.req.param('linkId')),
    });
    return c.json({ restored });
  });

  // Idempotent, as the store is: a revoked or spent link answers 204 again. 404 only for a
  // link this scope never held.
  app.delete('/tenants/:tenantId/connect-links/:linkId', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const { scopeId } = connectLinkScope.parse({ scopeId: c.req.query('scopeId') });
    const link = await c.var.admin.revokeConnectLink(c.get('actor'), {
      tenantId,
      scopeId,
      id: connectLinkId.parse(c.req.param('linkId')),
    });
    return link ? c.body(null, 204) : refuse(c, 'not_found', 'unknown connect link');
  });

  /**
   * The tenant-scoped connection lookup the two inspection routes share. Same K-3
   * existence hiding as the revoke above — a foreign tenant's connection id reads
   * exactly like an absent one — and revoked rows are excluded: a withdrawn credential
   * has no secret left to probe with, so "revoked" is a 404 for these reads too.
   */
  /**
   * The inspector for `provider`: the record's entry, else, for a vertical-defined provider, the one
   * built for the vertical the connection belongs to (vertical-connectors.md §6.4).
   */
  const inspectorFor = (
    provider: string,
    context: { tenantId: TenantId; vertical: string; scopeId: ScopeId | null },
  ): ConnectionInspector | undefined =>
    options.connectionInspectors?.[provider] ??
    (isVerticalConnectorProvider(provider) ? options.verticalConnectorInspector?.(provider, context) : undefined);
  /** {@link inspectorFor} for a connection row, which names its own tenant and vertical. */
  const inspectorOf = (row: Connection) => inspectorFor(row.provider, { tenantId: row.tenantId, vertical: row.vertical, scopeId: null });
  /**
   * The connect-time gate (#605), as the relay consumes it: ask the provider about a
   * candidate credential, or answer `undefined` when this platform has no probe for it —
   * in which case the upsert behaves exactly as it always did, storing unverified.
   */
  const probeCandidate: ConnectionCandidateProbe = async (provider, secret, context) =>
    inspectorFor(provider, context)?.probeCandidate?.(secret);
  /** #2100: the provider's own half of a credential, made before the probe sees it. */
  const prepareCandidate = (provider: string) => options.connectionInspectors?.[provider]?.prepareCandidate;
  /** #3211: a first-party provider keyed on the account its probe names. */
  const accountFromProbe = (provider: string) => options.connectionInspectors?.[provider]?.accountFromProbe === true;

  const inspectableConnection = async (c: Context<{ Variables: Vars }>) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const id = c.req.param('id');
    const rows = await c.var.admin.listConnections(c.get('actor'), { tenantId });
    return rows.find((r) => r.id === id);
  };

  // Staff/service only: deliberately absent from BUILDER_ROUTES and TENANT_ROUTES.
  // No generic connector-state write and no grant escalation: the connector verifies the
  // scope's delivered permission again before writing its own binding record.
  app.get('/tenants/:tenantId/connections/:id/bindings', async (c) => {
    const row = await inspectableConnection(c);
    if (!row) return refuse(c, 'not_found', 'unknown connection');
    const read = inspectorOf(row)?.bindings;
    if (!read) return refuseStatus(c, 501, `no scope binding registered for provider '${row.provider}'`);
    const bindings = await read(c.var.host, row);
    return c.json(await Promise.all(bindings.map(async (binding) => {
      const scope = scopeIdSchema.parse(binding.scopeId);
      try {
        const grants = await c.var.host.connectionGrantsInScope(row.tenantId, scope);
        return { ...binding, permissionHeld: grants.some((g) => g.connectionId === row.id && g.permission === binding.permission), permissionInspectionError: undefined };
      } catch (error) {
        // A stored target remains inspectable when its scope is inactive or its
        // deployment is unavailable. Unknown authority must not read as a missing grant.
        return { ...binding, permissionHeld: undefined, permissionInspectionError: error instanceof Error ? error.message : String(error) };
      }
    })));
  });

  app.put('/tenants/:tenantId/connections/:id/bindings/:scopeId', async (c) => {
    const row = await inspectableConnection(c);
    if (!row) return refuse(c, 'not_found', 'unknown connection');
    const bind = inspectorOf(row)?.bindScope;
    if (!bind) return refuseStatus(c, 501, `no scope binding registered for provider '${row.provider}'`);
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const target = await c.var.admin.getScopeRecord(c.get('actor'), row.tenantId, scopeId);
    if (!target) return refuse(c, 'not_found', 'unknown scope');
    if (!isPrimaryScope(target)) return refuseStatus(c, 403, PREVIEW_CONNECTIONS_REFUSAL);
    if (target.status !== 'active' || !target.vertical || target.vertical !== row.vertical) {
      return refuseStatus(c, 409, 'connection and target must share an active vertical scope');
    }
    const schema = connectionBindingOptions(row.provider).extend({
      operation: z.string().regex(/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/),
      permission: permissionKey,
    });
    const input = schema.parse(await c.req.json());
    const optionsRefused = bindingOptionsRefusal(row.provider, input as { kind?: string; form?: string; years?: unknown; firstPass?: unknown; writeback?: unknown });
    if (optionsRefused) return refuseStatus(c, 422, optionsRefused);
    const grants = await c.var.host.connectionGrantsInScope(row.tenantId, scopeId);
    if (!grants.some((g) => g.connectionId === row.id && g.permission === input.permission)) {
      return refuseStatus(c, 409, `connection does not hold '${input.permission}' on scope ${scopeId}; grant it through the tenant's authorized connection flow, then bind`);
    }
    // A change the held binding cannot take in place is the operator's to act on, not a failed write.
    const held = refusesBindingChange(row.provider)
      ? (await inspectorOf(row)?.bindings?.(c.var.host, row))?.find((b) => b.scopeId === scopeId)
      : undefined;
    const changeRefused = bindingChangeRefusal(row.provider, held as { kind?: string } | undefined, input as { kind?: string });
    if (changeRefused) return refuseStatus(c, 409, changeRefused);
    const operationId = ulid();
    // A failure here answers a sentence and a reference, never the generic 500: what threw goes to
    // the log line and staff's ops-failure row (`withheldFailure`), and back to a staff caller. A
    // refusal that declared its code still renders as itself.
    const failed = (stage: 'audit-intent' | 'connector', status: number, err: unknown, sentence: (reference: string) => string) => {
      const withheld = withheldFailure(
        c,
        { operation: 'connection.bind', stage, tenantId: row.tenantId, scopeId, vertical: row.vertical, status, message: messageOfThrow(err) },
        err,
        sentence,
      );
      c.set('failureRecorded', true);
      return refuseStatus(c, status, withheld.detail ? `${sentence(withheld.reference)}: ${withheld.detail}` : sentence(withheld.reference), { reference: withheld.reference });
    };
    let done: Awaited<ReturnType<typeof auditedChange<ConnectionScopeBinding>>>;
    try {
      done = await auditedChange({
        flow: 'connection-binding', operationId,
        run: () => bind(c.var.host, row, { ...input, tenantId: row.tenantId, scopeId, vertical: target.vertical! }),
        refused: () => false,
        record: (phase) => c.var.admin.recordConnectionBindingChange(c.get('actor'), {
          tenantId: row.tenantId, scopeId, connectionId: row.id, provider: row.provider,
          ...input,
          operationId, ...(phase.phase === 'applied' ? { phase: 'applied' } : phase),
        }),
      });
    } catch (err) {
      // Only the intent row is written outside `run`: nothing was bound.
      if (errorCodeOf(err) !== undefined) throw err;
      return failed('audit-intent', 500, err, (reference) => `nothing was bound: the binding's audit record could not be written (reference ${reference})`);
    }
    if ('error' in done) {
      if (errorCodeOf(done.error) !== undefined || done.error instanceof ControlPlaneError) throw done.error;
      return failed('connector', 502, done.error, (reference) => `the ${row.provider} connector could not bind scope ${scopeId} (reference ${reference})`);
    }
    return c.json({ ...done.result, permissionHeld: true, ...('unrecorded' in done ? { auditWarning: done.unrecorded } : {}) });
  });

  /**
   * #3221: which tenant connection one install lands through, for a provider that lands each install
   * through one (a payment provider, `ConnectionBinder.exclusive`). Tenant-callable: the choice is the
   * tenant's, made from its dashboard. See `connection-choice.ts`.
   */
  const choiceRefusal = (c: Context<{ Variables: Vars }>, err: unknown) => {
    if (err instanceof ConnectionRelayError && err.status < 500) {
      return err.code ? refuse(c, err.code, err.message) : refuseStatus(c, err.status, err.message);
    }
    throw err;
  };
  const choiceInput = (c: Context<{ Variables: Vars }>) => ({
    tenantId: tenantIdSchema.parse(c.req.param('tenantId')),
    scopeId: scopeIdSchema.parse(c.req.param('scopeId')),
    provider: connectionProvider.parse(c.req.param('provider')),
  });
  app.get('/tenants/:tenantId/scopes/:scopeId/connections/:provider/choice', async (c) => {
    const landings = options.connectionLandings;
    if (!landings) return refuseStatus(c, 501, 'this control plane binds no connection landings');
    try {
      return c.json(await readScopeConnectionChoice(c.var.host, c.get('actor'), choiceInput(c), { landings }));
    } catch (err) {
      return choiceRefusal(c, err);
    }
  });
  app.put('/tenants/:tenantId/scopes/:scopeId/connections/:provider/choice', async (c) => {
    const landings = options.connectionLandings;
    if (!landings) return refuseStatus(c, 501, 'this control plane binds no connection landings');
    const body = z
      .object({ connectionId: z.string().min(1), chosenBy: z.string().min(1).max(200).optional() })
      .strict()
      .parse(await c.req.json());
    try {
      return c.json(await chooseScopeConnection(c.var.host, c.get('actor'), { ...choiceInput(c), ...body }, { landings }));
    } catch (err) {
      return choiceRefusal(c, err);
    }
  });

  /**
   * **Verify a credential against the provider** (#605) — the read that turns "stored"
   * into "works, and for this account".
   *
   * A POST because it reaches out: it spends an authenticated call at the provider and
   * writes health (`recordConnectionUse` rides the connector's sanctioned `fetch`), so
   * it is not the safe, cacheable read a GET promises. Not audited — like every other
   * connection USE, it is machine telemetry, and §3.4's rule is that the audit log
   * records control-plane mutations, not outbound calls.
   *
   * A rejected credential is `200 { ok: false, error }`, not an HTTP error: the
   * provider answered, and its answer is the payload. Only a platform fault (no
   * inspector wired, an unopenable secret) is a non-200.
   */
  app.post('/tenants/:tenantId/connections/:id/verify', async (c) => {
    const row = await inspectableConnection(c);
    // #2732: a connector opens the tenant's connection for a provider, so a scope's own reads as absent
    // here, unless its connector opens a scope's own (#3201).
    if (!row || (row.ownerScopeId !== null && inspectorOf(row)?.scopeOwned !== true)) return refuse(c, 'not_found', 'unknown connection');
    const probe = inspectorOf(row)?.probe;
    if (!probe) {
      return refuseStatus(c, 501, `no probe registered for provider '${row.provider}'`);
    }
    return c.json(connectionProbe.parse(await probe(c.var.host, row)));
  });

  /** The addresses a mail connection may send as (#2343) — the send test's picker, whole and uncut. */
  app.get('/tenants/:tenantId/connections/:id/senders', async (c) => {
    const row = await inspectableConnection(c);
    if (!row) return refuse(c, 'not_found', 'unknown connection');
    const sender = options.mailSenders?.[row.provider];
    if (!sender) return refuseStatus(c, 501, `no mail sender registered for provider '${row.provider}'`);
    return c.json(connectionSenders.parse({ senders: await sender.senders(c.var.host, row) }));
  });

  /**
   * **Send a test message through a connection** (#2343) — the probe for mail, which cannot be
   * probed without sending. From one of the connection's own senders, to one recipient; the
   * dashboard's door sends only to the signed-in person's own address.
   *
   * Like `/verify`, a refusal is `200 { ok: false, error }` in the connector's own words (outside
   * the granted scope, throttled, sign-in failed), and the send rides the connector's recorded
   * egress, so health is written as for any send. A success is recorded by the connector as that
   * sender's verification. Not an audited admin-log mutation, the same class as a probe; who
   * asked is logged on the request record instead, never the recipient.
   */
  app.post('/tenants/:tenantId/connections/:id/send-test', async (c) => {
    const row = await inspectableConnection(c);
    if (!row) return refuse(c, 'not_found', 'unknown connection');
    const sender = options.mailSenders?.[row.provider];
    if (!sender) return refuseStatus(c, 501, `no mail sender registered for provider '${row.provider}'`);
    const body = connectionSendTest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(c, 'validation_failed', 'from and to must each be one email address');
    const { from, to } = body.data;
    const senders = await sender.senders(c.var.host, row);
    if (!senders.some((s) => s.toLowerCase() === from.toLowerCase())) {
      return refuse(c, 'validation_failed', `'${from}' is not one of this connection's sender addresses`);
    }
    const principal = c.get('principal');
    console.log('connection.send-test', {
      tenantId: row.tenantId,
      connectionId: row.id,
      provider: row.provider,
      actor: c.get('actor'),
      onBehalfOf: principal.kind === 'tenant' ? (principal.onBehalfOf?.principal ?? null) : null,
    });
    try {
      await sender.send(c.var.host, row, {
        from: { email: from },
        to: [{ email: to }],
        subject: 'Substrat test message',
        html: `<p>${SEND_TEST_TEXT}</p>`,
        text: SEND_TEST_TEXT,
        attachments: [],
      });
      return c.json(connectionSendTestResult.parse({ ok: true, status: null, error: null }));
    } catch (e) {
      const status = (e as { status?: unknown } | null)?.status;
      return c.json(connectionSendTestResult.parse({
        ok: false,
        status: typeof status === 'number' ? status : null,
        error: (e instanceof Error ? e.message : String(e)).slice(0, 600),
      }));
    }
  });

  /**
   * **One app's mail-in address** (#2611): its standing, and the three acts on it. The caller has
   * already made its own in-scope check (the dashboard's `dashboard/begin-connection`) and names
   * the principal it was for as `createdBy`; the tenant is the path's. Not an admin-log mutation
   * of its own: the address's connection is created, granted and revoked through `HostAdmin`,
   * which logs each. Who asked is on the request record, beside the connection's `createdBy`.
   */
  const mailInScope = (c: Context) => ({
    tenantId: tenantIdSchema.parse(c.req.param('tenantId')),
    scopeId: scopeIdSchema.parse(c.req.param('scopeId')),
  });
  const mailInRefusal = (c: Context, e: unknown): Response | undefined => {
    const status = (e as { status?: unknown } | null)?.status;
    if (typeof status !== 'number' || status >= 500 || !(e instanceof Error)) return undefined;
    const code = (e as { code?: ErrorCode }).code;
    return code ? refuse(c, code, e.message) : refuseStatus(c, status, e.message);
  };
  app.get('/tenants/:tenantId/scopes/:scopeId/mail-in', async (c) => {
    const door = options.mailIn;
    if (!door) return refuseStatus(c, 501, 'inbound mail is not wired on this deployment');
    try {
      return c.json(mailInStanding.parse(await door.standing(c.var.host, mailInScope(c))));
    } catch (e) {
      const refused = mailInRefusal(c, e);
      if (refused) return refused;
      throw e;
    }
  });
  app.post('/tenants/:tenantId/scopes/:scopeId/mail-in', async (c) => {
    const door = options.mailIn;
    if (!door) return refuseStatus(c, 501, 'inbound mail is not wired on this deployment');
    const body = mailInAddressAct.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      const first = body.error.issues[0];
      return refuse(c, 'validation_failed', `invalid mail-in act: ${first ? `${first.path.join('.') || '(root)'} — ${first.message}` : 'malformed body'}`);
    }
    const scope = mailInScope(c);
    const principal = c.get('principal');
    console.log('mail-in.address', {
      tenantId: scope.tenantId,
      scopeId: scope.scopeId,
      action: body.data.action,
      actor: c.get('actor'),
      onBehalfOf: principal.kind === 'tenant' ? (principal.onBehalfOf?.principal ?? null) : null,
    });
    try {
      return c.json({ address: await door.act(c.var.host, scope, body.data) });
    } catch (e) {
      const refused = mailInRefusal(c, e);
      if (refused) return refused;
      throw e;
    }
  });

  /**
   * **What the connection has done** (#605) — the connector's dispatch ledger, projected.
   *
   * `?live=1` asks the provider for current state as well; the result says which it got
   * (`live`), because presenting the ledger's view as the provider's would be inventing
   * facts. The projection is the connector's, never this package's: a raw ledger row can
   * carry connector secrets, so it is never serialized here.
   *
   * `?source=provider` asks a different question entirely — list the provider's OWN
   * records (Scrive's document archive), including ones this platform never sent. The
   * answer echoes `source` back, because neither view is a superset of the other.
   */
  app.get('/tenants/:tenantId/connections/:id/activity', async (c) => {
    const row = await inspectableConnection(c);
    if (!row) return refuse(c, 'not_found', 'unknown connection');
    const activity = inspectorOf(row)?.activity;
    if (!activity) {
      return refuseStatus(c, 501, `no activity view registered for provider '${row.provider}'`);
    }
    const source = connectionActivitySource.catch('ledger').parse(c.req.query('source'));
    const live = c.req.query('live') === '1';
    return c.json(connectionActivity.parse(await activity(c.var.host, row, { live, source })));
  });

  /**
   * **The stored credential, reduced** (#605) — identifiers whole, secrets masked.
   *
   * Reads plaintext plane-side (the connector opens it) and returns something that is
   * deliberately not a credential. This is the screen that makes "connected" and
   * "connected with a mistyped token" distinguishable, which they were not: the store's
   * write-only rule is right, but with no view at all the only repair on offer was to
   * paste every field again blind.
   */
  app.get('/tenants/:tenantId/connections/:id/credential', async (c) => {
    const row = await inspectableConnection(c);
    // #2732: as /verify, a scope's own connection reads as absent unless its connector opens it (#3201).
    if (!row || (row.ownerScopeId !== null && inspectorOf(row)?.scopeOwned !== true)) return refuse(c, 'not_found', 'unknown connection');
    const credential = inspectorOf(row)?.credential;
    if (!credential) {
      return refuseStatus(c, 501, `no credential view registered for provider '${row.provider}'`);
    }
    return c.json(connectionCredential.parse(await credential(c.var.host, row)));
  });

  /**
   * Where the connection's credential may be sent (D-81, #3640): each secret field's hosts, as its
   * connector declares them for this connection, and whether this environment refuses a request
   * elsewhere or only logs it. The console's connection view reads it. Nothing in it is secret.
   */
  app.get('/tenants/:tenantId/connections/:id/credential-hosts', async (c) => {
    const row = await inspectableConnection(c);
    if (!row || (row.ownerScopeId !== null && inspectorOf(row)?.scopeOwned !== true && !isVerticalConnectorProvider(row.provider))) {
      return refuse(c, 'not_found', 'unknown connection');
    }
    const read = inspectorOf(row)?.credentialHosts;
    if (!read) return refuseStatus(c, 501, `no credential hosts registered for provider '${row.provider}'`);
    try {
      return c.json(connectionCredentialHosts.parse(await read(c.var.host, row)));
    } catch (e) {
      // A vertical whose running version no longer declares the connector, or a binding that does not read.
      return refuseStatus(c, 409, `the credential hosts of connection ${row.id} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  /**
   * The running versions whose vertical-defined connectors bind a secret field to no host (D-81,
   * #3640): pushed before a push refused one, still running, and refused nothing. One page of the
   * registry's verticals per call (`?cursor=<slug>`), each read for the versions that run: its
   * serving script's, its earlier majors', and every channel's.
   */
  app.get('/connectors/unbound-credentials', async (c) => {
    const versionConnectors = options.versionConnectors;
    if (!versionConnectors) return refuseStatus(c, 501, 'this control plane reads no stored version manifests');
    const actor = c.get('actor');
    const page = pageParams(c);
    const verticals = [...(await c.var.admin.listVerticals(actor))].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
    const slice = pageSlice(verticals, page, (v) => v.slug);
    const entries = await unboundConnectorVersions(
      {
        serving: (vertical) => c.var.admin.verticalServing(actor, vertical),
        channels: (vertical) => c.var.admin.listChannels(actor, vertical),
        connectors: versionConnectors,
      },
      slice.entries.map((v) => v.slug),
    );
    return c.json({ entries: entries.map((e) => unboundConnectorVersion.parse(e)), nextCursor: slice.nextCursor });
  });

  /**
   * The public certificate a connection signs in with (#2100) — what the tenant downloads and
   * uploads to the provider. Public by construction: the private key never leaves the sealed
   * credential, and only a provider whose keypair the platform generates has one at all.
   */
  app.get('/tenants/:tenantId/connections/:id/certificate', async (c) => {
    const row = await inspectableConnection(c);
    if (!row) return refuse(c, 'not_found', 'unknown connection');
    const certificate = await inspectorOf(row)?.certificate?.(c.var.host, row);
    if (!certificate) return refuse(c, 'not_found', 'this connection signs in with no certificate');
    return c.json(connectionCertificate.parse(certificate));
  });

  // -- the scope directory (§3.2/§4.2) ---------------------------------------

  app.get('/scopes', async (c) => {
    const p = c.get('principal');
    const filter = listScopesQuery.parse({
      // A builder reads only its OWN tenant's directory rows — the filter is forced,
      // not trusted from the query (#424 CLI parity for `substrat installs`).
      tenantId: confinedTenant(p) ?? c.req.query('tenantId'),
      status: c.req.queries('status'),
      vertical: c.req.query('vertical'),
    });
    const page = pageParams(c);
    const entries = await c.var.admin.listScopes(c.get('actor'), { ...filter, ...page });
    return c.json(pageOf(entries, page.limit, (s) => s.id));
  });

  // -- fleet migration progress (kernel-design §5.3, #49) ---------------------
  // The ops-console view: "release N: X/Y migrated, P pending, F failed",
  // computed from the directory listing against THIS host's registered frontier
  // (§5.4: fleet questions never fan out — no scope is woken to answer). Staff
  // only via the builder allowlist's default-deny. `vertical` narrows the fleet
  // — in a multi-deployment environment each vertical has its own frontier, so
  // an unfiltered read is meaningful only where one deployment runs everything.
  app.get('/fleet/migrations', async (c) => {
    const filter = fleetMigrationsQuery.parse({ vertical: c.req.query('vertical') });
    const scopes = await c.var.admin.listScopes(c.get('actor'), {
      status: ['active', 'provisioning'],
      ...(filter.vertical ? { vertical: filter.vertical } : {}),
    });
    return c.json(migrationProgress(host.migrationFrontier(), scopes));
  });

  app.post('/scopes', async (c) => {
    const input = provisionScopeBody.parse(await c.req.json());
    await c.var.host.provisionScope(c.get('actor'), input as Parameters<ScopeHost['provisionScope']>[1]);
    const record = await c.var.admin.getScopeRecord(c.get('actor'), input.tenantId, input.scopeId);
    return c.json(record, 201);
  });

  // Add a SIBLING scope — a new "site" — to an app the tenant already runs (multi-scope
  // self-serve, M1 of multi-scope-manyfold.md). Runs the same provision → materialize-instance
  // → activate sequence `createApp` runs for the first scope, but authorized differently: the
  // `parentScopeId` app scope must already exist under this tenant, which is what proves the
  // tenant is entitled to this vertical — and the new scope INHERITS the parent's vertical +
  // jurisdiction, so the caller can never name a vertical it does not already run. A BUILDER is
  // confined to its own tenant (the allowlist reaches this route; the tenant check below is the
  // authz); staff may target any tenant. Idempotent on `scopeId` like every provision (K-31).
  //
  // No site-count quota is enforced here yet — that is an open product question
  // (multi-scope-manyfold.md, "Quota policy"); when a cap lands it belongs right here, counting
  // `admin.listScopes({ tenantId, vertical })` against the tenant's `sites` entitlement.
  app.post('/tenants/:tenantId/scopes', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const input = addSiblingScopeBody.parse(await c.req.json());
    const actor = c.get('actor');
    const p = c.get('principal');
    // A builder acts only within its own tenant; a foreign tenant is hidden as 404 (K-3),
    // never distinguished from "no such scope".
    if (outsideTenant(p, tenantId)) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${input.parentScopeId})`);
    }
    // The provisioning sequence lives in one place — `provisionSiblingScope` — shared with the
    // platform-intent drain's `provision-sibling` handler (platform-intents.md B2).
    try {
      const result = await provisionSiblingScope(
        { host: c.var.host, actor, resolveVerticalForScope: (scope) => verticalForScope(c, scope) },
        {
          tenantId,
          parentScopeId: input.parentScopeId,
          scopeId: input.scopeId,
          slug: input.slug,
          name: input.name,
          owner: input.owner,
        },
      );
      // #2993 (K-64): the host's refusal of a sibling beside a typed app's home scope, a coded conflict.
      if (!result.ok && result.refusal) return refuse(c, 'conflict', result.error, { reason: SIBLING_OF_HOME_REASON });
      if (!result.ok) return refuseStatus(c, result.status, result.error);
      return c.json(await c.var.admin.getScopeRecord(actor, tenantId, input.scopeId), 201);
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
  });

  app.get('/tenants/:tenantId/scopes/:scopeId', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    // A builder reads only its own tenant; a foreign tenant is hidden as 404 (K-3).
    const p = c.get('principal');
    if (outsideTenant(p, tenantId)) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const record = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    // Absent, or present under another tenant — indistinguishable on purpose (K-3).
    if (!record) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(record);
  });

  // Read-only introspection of a scope's own database (kernel-design §5.4 admin-query
  // RPC) — the console/dashboard "Data" view.
  //
  // The scope's DATA lives in the vertical's own deployment (K-31), NOT in this control
  // plane's own (empty-module) scope host — so we DELEGATE to the vertical, the mirror
  // of `/verticals/:slug/instances`. `getScopeRecord` first does the K-3 cross-check +
  // access-log entry and tells us which vertical (and which VERSION) backs the scope.
  //
  // Resolution order matters. A scope's data DO lives in the deployment of its BOUND
  // version (`verticalVersionId`) — each `substrat push` is a separate WfP script with
  // its own DO namespace, so the prod-channel deployment is the wrong one the moment an
  // installed app lags prod. So we prefer bound-version resolution, then fall back to
  // prod-channel/static (a scope with no bound version), then to reading this host's own
  // scope DB directly (a co-located host, or the contract tests — data is right here).
  /**
   * The per-subject key operations bound to one scope and one actor (#37) — what
   * `sealDump`/`openDump` need and nothing more.
   *
   * Narrowed on purpose: the seal path gets exactly two capabilities, so a future edit
   * cannot quietly widen a backup routine into a general admin caller. Every call lands in
   * the access log under the acting staff member, because reading or minting the keys that
   * protect a subject's data is itself a thing an incident asks about.
   */
  const sealerFor = (
    c: ReqCtx,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): SubjectSealer => ({
    seal: (items) => c.var.admin.sealSubjectPayloads(c.get('actor'), tenantId, scopeId, items),
    open: (items) => c.var.admin.openSubjectPayloads(c.get('actor'), tenantId, scopeId, items),
  });

  const verticalForScope = async (
    c: ReqCtx,
    scope: { tenantId?: TenantId; vertical: string | null; verticalVersionId: string | null; servingRef?: string | null },
  ): Promise<VerticalClient | undefined> => (await deploymentForScope(c, scope))?.client;

  /** What `managed-sign-in.ts` needs, for this request (#3261). */
  const managedSignInDeps = (c: ReqCtx): ManagedSignInDeps => ({
    admin: c.var.admin,
    actor: c.get('actor'),
    resolveVerticalForScope: (scope) => verticalForScope(c, scope),
  });

  /** The refusal of a reap whose managed sign-in could not be removed (#3261): nothing was wiped. */
  const notReapedForSignIn = (e: ManagedSignInIncomplete) =>
    ["not reaped — the managed tenant's sign-in could not be removed at its manager's auth-server, and nothing more was wiped; retry", { reason: e.message }] as const;

  /**
   * Reconcile one install's client at the social relay (#1544). Skips — never throws for — an
   * install the relay is not for: not configured here, not an Auth Server, or no deployment to
   * deliver to. A relay or delivery failure DOES throw, so a staff route can report it.
   */
  const reconcileRelayFor = async (c: ReqCtx, tenantId: TenantId, scopeId: ScopeId): Promise<SocialRelayOutcome> => {
    if (!options.socialRelay) return { status: 'skipped', reason: 'no social relay is configured on this control plane' };
    const actor = c.get('actor');
    return reconcileScopeSocialRelay(
      {
        relay: options.socialRelay,
        getScope: (t, s) => c.var.admin.getScopeRecord(actor, tenantIdSchema.parse(t), scopeIdSchema.parse(s)),
        activeHostnames: async (s) =>
          relayHostnames(await c.var.admin.listHostnames(actor, { scopeId: scopeIdSchema.parse(s), status: 'active' }), {
            isCustom: custom,
            provisioner: options.provisionHostname,
          }),
        deploymentOf: (scope) => verticalForScope(c, scope),
      },
      tenantId,
      scopeId,
    );
  };

  /**
   * After a hostname of an Auth Server install became active: register it at the relay. Best
   * effort, and awaited rather than deferred — the route that activated the hostname has done its
   * job either way, and a failure here is logged and repaired by the next trigger or a staff run.
   * Awaited so two activations of one install never reconcile concurrently.
   */
  const relayAfterActivation = async (
    c: ReqCtx,
    before: { status: string } | undefined,
    after: { tenantId: TenantId; scopeId: ScopeId; verticalSlug: string | null; status: string } | undefined,
  ): Promise<void> => {
    if (!options.socialRelay || !after || after.status !== 'active' || before?.status === 'active') return;
    if (!isSocialRelayVertical(after.verticalSlug)) return;
    try {
      const outcome = await reconcileRelayFor(c, after.tenantId, after.scopeId);
      console.log('social-relay.reconciled', { scopeId: after.scopeId, trigger: 'hostname-active', ...outcome });
    } catch (e) {
      console.error('social-relay.reconcile.failed', {
        scopeId: after.scopeId,
        trigger: 'hostname-active',
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  };

  /**
   * `verticalForScope`, saying WHICH rung of the ladder chose the client (#1653).
   *
   * A reconcile's receipt must name the version whose hook actually ran, and that is a
   * fact about the client chosen here — not about the scope's serving pointer read on the
   * side. When the serving ref does not resolve, the ladder falls back to the bound
   * version's deployment (or a slug's), and a receipt derived separately would claim the
   * served version's hook ran when the bound one's did. `versionReachedAt(via, …)` turns
   * this answer into the version, so the choice and the receipt have one source.
   */
  const deploymentForScope = (
    c: ReqCtx,
    scope: { tenantId?: TenantId; vertical: string | null; verticalVersionId: string | null; servingRef?: string | null },
  ): Promise<ScopeDeployment | undefined> =>
    scopeDeployment(
      {
        verticals: options.verticals,
        resolveVertical: options.resolveVertical,
        resolveVerticalVersion: options.resolveVerticalVersion,
        resolveVerticalRef: options.resolveVerticalRef,
        ownerOf: (actor, slug) => ownerOf(c.var.admin, actor, slug),
        tenantSlugOf: async (actor, tenantId) =>
          (await c.var.admin.getTenant(actor, tenantId).catch(() => null))?.slug ?? null,
      },
      c.get('actor'),
      scope,
    );

  /**
   * Why a scope's vertical did not resolve to a running deployment — an ACTIONABLE 501
   * body, computed only on the miss path, in place of the bare "no deployment is bound"
   * that masked the #399 lineage fork. A `substrat push` publishes versions under the
   * slug it derives from the project (package.json `name`, unless `substrat.slug` pins
   * it), while installs/hostnames — and so `scope.vertical` — carry the slug the app was
   * installed under. When those diverge, `resolveVerticalVersion` filters the bound
   * version by the scope's slug (control-plane worker) and never finds it, so delivery
   * 501s with no hint that the versions merely live under a different slug. This names the
   * exact split so it is a seconds-long diagnosis, not a multi-hour hunt. A couple of
   * directory reads only when a call has already failed to resolve.
   */
  const diagnoseUnboundScope = async (
    admin: HostAdmin, actor: PlatformActorId,
    scope: { vertical: string | null; verticalVersionId: string | null; servingRef?: string | null },
  ): Promise<string> => {
    const slug = scope.vertical;
    if (!slug) return 'scope has no vertical bound — nothing to deliver to';
    const versions = await admin.listVersions(actor, slug).catch(() => []);
    const boundId = scope.verticalVersionId;
    if (boundId && !versions.some((v) => v.id === boundId)) {
      return (
        `scope is bound to version '${boundId}', which is not among vertical '${slug}'’s ${versions.length} ` +
        `pushed version(s) — its versions were most likely pushed under a DIFFERENT slug (a lineage fork). ` +
        `Check the vertical's package.json \`name\` vs \`substrat.slug\`, and compare ` +
        `\`substrat versions ${slug}\` against \`substrat hostnames ${slug}\`.`
      );
    }
    if (versions.length === 0) {
      return (
        `vertical '${slug}' has no pushed versions, yet a scope is installed under it — the installs and the ` +
        `pushes are on different slugs (a lineage fork). Push under '${slug}' by setting \`substrat.slug\`, ` +
        `or rebind the install to the slug the versions live under.`
      );
    }
    const serving = await admin.verticalServing(actor, slug).catch(() => null);
    if (!serving) {
      return `vertical '${slug}' has ${versions.length} version(s) but none is promoted to a serving channel — promote one to prod.`;
    }
    return (
      `no deployment is bound for vertical '${slug}': the scope is not on the serving script and its bound ` +
      `version did not resolve. Promote a version to prod, then adopt the scope onto the serving script.`
    );
  };

  /**
   * #1756: refuse, BEFORE any data moves, a move of this scope that would break apps in its
   * tenant, unless acknowledged. The host refuses the same move whoever calls; this is what keeps
   * a route that exports, restores or snapshots first from doing so for a move that is refused.
   * `servingRef` is the route the scope takes in the same act (an adopt). The host's read also
   * refuses, whatever is acknowledged, a move that strands people a link bound (#2178).
   */
  const refuseOnBreaks = async (
    admin: HostAdmin, actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    versionId: string,
    opts: { servingRef?: string | null; acknowledge?: BindAcknowledgement },
  ): Promise<void> => {
    // Asked even when acknowledged: the read also refuses a move that strands people a link
    // bound (#2178), which no acknowledgement passes.
    const breaks = await admin.bindingImpact(
      actor, tenantId, scopeId, versionId,
      opts.servingRef !== undefined ? { servingRef: opts.servingRef } : undefined,
    );
    if (opts.acknowledge?.exportBreak) return;
    if (breaks.length > 0) throw new ExportBreakRefused(breaks);
  };
  /** The host's own export-break refusal (the move changed since it was asked), as the same 409. */
  const relayHostRefusal = (err: unknown): never => {
    if (isBindExportBreakRefusal(err)) throw new ControlPlaneError(409, err.message);
    throw err;
  };

  /**
   * Move ONE legacy scope's data off its per-version dispatch script onto its vertical's
   * stable serving script (#286/#321), then flip routing. The one primitive behind both
   * the explicit `adopt-serving` endpoint and the automatic adoption a prod promote runs.
   *
   * Ordering is data-first: export from the script that holds the data TODAY (the scope's
   * current dispatch — resolved BEFORE any version rebind), restore into the serving
   * script (which re-projects the vertical's roles), and only then `setScopeServingRef` +
   * advance the version pointer. A crash before the flip leaves the scope serving its old
   * script intact, and the adopt retries idempotently. Previews are refused; already-adopted
   * installs short-circuit.
   * Throws `ControlPlaneError` so callers surface an actionable status, never a bare 500.
   */
  /**
   * #1742: restore a dump into a deployment carrying the scope's recorded-off modules, so the
   * deployment switches them off in the replay's own event. The record is read on EVERY
   * attempt, inside the retry, so a retried restore carries the record as it stands then, not
   * as it stood before the failed attempt. Every caller still re-asserts after it (the
   * fallback), passing what this reports.
   */
  const restoreCarryingSwitches = async (
    admin: HostAdmin, actor: PlatformActorId,
    dest: Pick<VerticalClient, 'restoreScope'>,
    tenantId: TenantId,
    scopeId: ScopeId,
    tables: Parameters<VerticalClient['restoreScope']>[2],
    /** #1869: the scope `tables` were captured from — `scopeId` itself unless the copy moves —
     *  and `exact` when the platform exported them itself rather than a caller supplying them.
     *  #1722: `loadStamp`, the stamp a carry leaves on the copy it lands, and `expect`, the marker
     *  the carry read from `dest`, so a store that moved since is never overwritten. */
    source: { scopeId: ScopeId; exact: boolean; loadStamp?: string; expect?: LoadMarker; fence?: CopyRestoreFence },
  ): ReturnType<VerticalClient['restoreScope']> => {
    // #2005: every carry, reuse, adopt and governed restore lands here. When the directory says
    // the destination is not primary, the vertical marks it a copy in its own storage — a carry
    // of a copy made before every copy carried the marker brings none, and a CP-less host reads
    // the marker for primacy. Idempotent there; an install is never marked.
    const rec = await admin.getScopeRecord(actor, tenantId, scopeId);
    const markCopy = rec ? copyLineageOf(rec) : undefined;
    return retryTransient(async () =>
      dest.restoreScope(tenantId, scopeId, tables, {
        ...(await switchCarryFor(admin, actor, { tenantId, scopeId })),
        sourceScopeId: source.scopeId,
        exact: source.exact,
        loadStamp: source.loadStamp,
        expect: source.expect,
        ...(source.fence ? { fence: source.fence } : {}),
        ...(markCopy ? { markCopy } : {}),
      }),
    );
  };

  const adoptScopeOntoServing = async (
    c: ReqCtx,
    tenantId: TenantId,
    scopeId: ScopeId,
    opts: { acknowledge?: BindAcknowledgement } = {},
  ): Promise<{ servingRef: string; alreadyAdopted?: boolean; tables?: number }> => {
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) {
      throw new ControlPlaneError(404, `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    if (scope.kind === 'preview') {
      throw new ControlPlaneError(409, 'preview scopes cannot adopt the production serving script');
    }
    if (scope.servingRef) {
      // #1674 (Copilot review): an adopt that flipped routing and then failed to re-assert is
      // retried HERE, so the retry re-asserts too — else a store that lost its OFF marker in
      // the copy would stay on for good. Cheap and idempotent when nothing is owed.
      await c.var.admin.reassertSystemSwitches(actor, { tenantId, scopeId });
      return { servingRef: scope.servingRef, alreadyAdopted: true };
    }
    if (!scope.vertical) {
      throw new ControlPlaneError(409, 'scope has no vertical — nothing to adopt onto');
    }
    const serving = await c.var.admin.verticalServing(actor, scope.vertical);
    if (!serving) {
      throw new ControlPlaneError(
        409,
        `vertical '${scope.vertical}' has no serving script yet — promote a version to prod first`,
      );
    }
    // #1756: onto the serving script, the scope runs the served version from the moment routing
    // flips — whatever its own version exported. Asked before the export below moves anything.
    await refuseOnBreaks(c.var.admin, actor, tenantId, scopeId, serving.versionId, {
      servingRef: serving.ref,
      acknowledge: opts.acknowledge,
    });
    const source = await verticalForScope(c, scope);
    const dest = await options.resolveVerticalRef?.(serving.ref);
    if (!source || !dest) {
      throw new ControlPlaneError(501, 'adopt-serving needs dispatch resolution for both ends');
    }
    // #1742: the recorded OFF positions ride the restore, applied in the replay's own event.
    // Data landed — only then does routing flip and the version pointer move.
    const restored = await moveOntoServing(c, scope, source, dest, serving.ref, { acknowledge: opts.acknowledge });
    await c.var.admin
      .bindScopeVersion(actor, tenantId, scopeId, serving.versionId, { acknowledge: opts.acknowledge })
      .catch(relayHostRefusal);
    // #1674: the scope now routes to a different store, so put the directory's recorded
    // OFF positions back there — cheap and idempotent when the dump or the restore did.
    await c.var.admin.reassertSystemSwitches(actor, { tenantId, scopeId }, { appliedInUnit: restored.switchedOff });
    return { servingRef: serving.ref, tables: restored.tables };
  };

  /** Reap one fork the platform itself took (K-65, #3539 part 3): its storage first, then its row, as DELETE does. */
  const discardSnapshot = async (c: ReqCtx, tenantId: TenantId, snapId: ScopeId): Promise<void> => {
    const actor = c.get('actor');
    const fork = await c.var.admin.getScopeRecord(actor, tenantId, snapId);
    if (!fork?.forkedFrom) return;
    await reapScopeStorage(c, fork);
    await c.var.host.deleteSnapshot(actor, tenantId, snapId);
  };

  /**
   * The majors a vertical serves (K-65, #3539): the newest major's serving script, with the label of
   * the version it runs, and every earlier major's. `current` is null while nothing is served in
   * place, or when the served version cannot be read.
   */
  const majorsServedOf = async (c: ReqCtx, slug: string): Promise<MajorsServed> => {
    const actor = c.get('actor');
    const v = await verticalOf(c.var.admin, actor, slug);
    const earlier = v?.earlierMajors ?? [];
    if (!v?.servingRef || !v.servingVersionId) return { current: null, earlier };
    const label = (await c.var.admin.getVersion(actor, v.servingVersionId, slug))?.version;
    return { current: label ? { ref: v.servingRef, versionId: v.servingVersionId, version: label } : null, earlier };
  };

  /**
   * Move ONE install of a listed app from an earlier major onto the newest major's serving script,
   * by its tenant's choice (K-65, #3539 part 3): K-33's adopt-serving hop between two majors of one
   * app. Never run by a promote or a sweep; only the route below calls it.
   *
   * Everything that can refuse is asked before anything is written: the scope is a primary, active
   * install on an earlier major's script; `major` is the newest major (a choice made against a
   * notice a newer release has since overtaken is refused, not carried further); both majors'
   * stored migrations say the newer major continues from what the scope applied
   * (`majorMigrationsRefusal`), since a journal the destination cannot trust fails the scope closed
   * only after its route has moved; the apps in this tenant the newer major would break (#1756); both
   * scripts resolve; and the scope fits a copy (#2450).
   *
   * Then, in order, each step leaving the earlier script serving the scope intact if it fails: the
   * tenant's relational and blob stores are bound on the newer script (their data is per tenant,
   * not per script, and does not move); a snapshot of the scope is taken on the earlier script, the
   * rollback point, which expires like a pre-promote snapshot; the data moves a page at a time, so a
   * scope of any size the copy admits moves (`moveOntoServing`); and the route flips and the version
   * pointer moves in ONE write, only while the scope is still bound where it was read, the newer
   * major still serves the version judged, and no erasure has landed since the export (#1722,
   * #2347). The earlier script's copy is then left to the fenced sweep, as adopt-serving leaves it.
   *
   * The scope's scope stores (#2207) are per scope in their own scripts, so they stay where they
   * are. The scope's provision state is the earlier version's until the listed reconcile reaches it,
   * as after any promote (#1653): what runs is what the reconcile follows.
   */
  const adoptScopeOntoMajor = async (
    c: ReqCtx,
    tenantId: TenantId,
    scopeId: ScopeId,
    opts: { major: number; acknowledge?: BindAcknowledgement },
  ): Promise<{
    vertical: string;
    major: number;
    servingRef: string;
    versionId: string;
    from?: { major: number; ref: string; versionId: string };
    alreadyOnMajor?: true;
    snapshot?: ScopeId;
    tables?: number;
  }> => {
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) throw new ControlPlaneError(404, `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    if (!isPrimaryScope(scope)) {
      throw new ControlPlaneError(409, `scope ${scopeId} is a preview or a fork: only the install it copies moves between majors`);
    }
    if (scope.status !== 'active') throw new ControlPlaneError(409, `scope ${scopeId} is ${scope.status}: only an active install moves between majors`);
    if (!scope.vertical) throw new ControlPlaneError(409, 'scope has no vertical — nothing to move');
    const slug = scope.vertical;
    const served = await majorsServedOf(c, slug);
    const current = served.current;
    const newest = current ? majorOf(current.version) : null;
    if (!current || newest === null) {
      throw new ControlPlaneError(409, `vertical '${slug}' serves no major in place that can be named — nothing to move to`);
    }
    if (opts.major !== newest) {
      throw new MajorMoveRefused(
        `scope ${scopeId} was asked to move to major ${opts.major} of '${slug}', and the newest major served is ${newest}: ` +
          `read what it brings, then ask again for major ${newest}. Nothing was moved.`,
        'major_not_newest',
      );
    }
    const on = scriptMajorOf(scope.servingRef, served);
    if (on?.kind === 'current') {
      // A move retried after its flip landed: re-assert the recorded OFF positions, as adopt-serving does.
      await c.var.admin.reassertSystemSwitches(actor, { tenantId, scopeId });
      return { vertical: slug, major: newest, servingRef: current.ref, versionId: current.versionId, alreadyOnMajor: true };
    }
    if (!on) {
      throw new ControlPlaneError(
        409,
        `scope ${scopeId} is not served by one of '${slug}'s major scripts, so it is not on an earlier major: a scope on ` +
          'per-version dispatch moves with adopt-serving. Nothing was moved.',
      );
    }
    const [fromVersion, fromMigrations, toMigrations] = await Promise.all([
      c.var.admin.getVersion(actor, on.versionId, slug),
      c.var.admin.versionMigrations(actor, slug, on.versionId),
      c.var.admin.versionMigrations(actor, slug, current.versionId),
    ]);
    const diverge = majorMigrationsRefusal({
      vertical: slug,
      from: { major: on.major, version: fromVersion?.version ?? on.versionId, migrations: fromMigrations },
      to: { major: newest, version: current.version, migrations: toMigrations },
    });
    if (diverge) throw new MajorMoveRefused(diverge, MAJOR_MIGRATIONS_DIVERGE_REASON);
    // #1756: from the flip on, the scope runs the newer major, whatever its own version exported.
    await refuseOnBreaks(c.var.admin, actor, tenantId, scopeId, current.versionId, {
      servingRef: current.ref,
      acknowledge: opts.acknowledge,
    });
    // Each end at exactly the script named: no fallback, since a guessed source would be exported,
    // found empty, and moved as if it were the data.
    const source = await options.resolveVerticalRef?.(on.entry.ref);
    const dest = await options.resolveVerticalRef?.(current.ref);
    if (!source || !dest) throw new ControlPlaneError(501, 'a move between majors needs dispatch resolution for both scripts');
    // #2450: refused here, with its size, before a store is bound or a snapshot taken.
    await assertCopyFits(source, scopeId, copyMaxBytes, retryTransient);
    // The tenant's stores are bound on the script that serves new installs; bind them there before
    // the scope runs on it, so it never runs without them. Idempotent, and nothing moves.
    if (options.patchScriptBindings) {
      const stores = { host: c.var.host, actor, slug, tenantId, patchBindings: options.patchScriptBindings };
      await collectTenantStoreHandles(stores);
      await collectBlobStoreHandles(stores);
    }
    let snapId: ScopeId | undefined;
    let restored: Awaited<ReturnType<typeof moveOntoServing>>;
    try {
      restored = await moveOntoServing(c, scope, source, dest, current.ref, {
        acknowledge: opts.acknowledge,
        bind: {
          versionId: current.versionId,
          expectedVersionId: scope.verticalVersionId ?? null,
          expectedServing: { vertical: slug, ref: current.ref, versionId: current.versionId },
        },
        // The rollback point, once the copy has landed: the scope as it stands, a fork on the earlier
        // script, readable there for as long as a pre-promote snapshot is kept. A failed export or
        // restore never takes one.
        beforeFlip: async () => {
          snapId = (await orchestratedSnapshot(c, tenantId, scope, { expiresAt: prePromoteSnapshotExpiresAt(Date.now()) })).snapId;
        },
      });
    } catch (e) {
      // The flip was refused or never ran, so the scope is still served from the earlier script and
      // the snapshot is a copy of what is still there. Reaped best-effort; it expires anyway.
      if (snapId) await discardSnapshot(c, tenantId, snapId).catch(() => undefined);
      // A promote, a bind, an erasure or the copy lease moved under the move (#1722, #2347): the
      // host's own sentence, under a reason that says what to do about it.
      if (errorCodeOf(e) === 'precondition_failed') {
        throw new MajorMoveRefused(
          `scope ${scopeId} of '${slug}' changed while it was being moved to major ${newest} ` +
            `(${e instanceof Error ? e.message : String(e)}). It is still served by major ${on.major}, as it was, and ` +
            'nothing was moved: read the notice again and ask again.',
          'major_move_stale',
        );
      }
      throw e;
    }
    // #1674: the recorded OFF positions, put back in the store the scope now routes to.
    await c.var.admin.reassertSystemSwitches(actor, { tenantId, scopeId }, { appliedInUnit: restored.switchedOff });
    return {
      vertical: slug,
      major: newest,
      servingRef: current.ref,
      versionId: current.versionId,
      from: { major: on.major, ref: on.entry.ref, versionId: on.versionId },
      ...(snapId ? { snapshot: snapId } : {}),
      tables: restored.tables,
    };
  };

  /**
   * After a prod in-place serve, own the owned-scope adopt+rebind the host cascade
   * delegated to us for a dispatch-backed vertical (#321): adopt any still-legacy scope
   * onto the serving script (data survives), and advance every owned scope's version
   * pointer to the promoted version so Update stops offering a crossing already made.
   *
   * Gated exactly where the host cascade would have run: PRIVATE (owned, unlisted) only,
   * active non-fork, non-preview scopes only. Runs only when a serving script exists —
   * i.e. the serve actually happened (dispatch-backed + deploy configured); for an embedded vertical the
   * host cascade already rebound, and `verticalServing` is null, so this is a no-op.
   * Idempotent and retry-safe: the host cascade never rebound these scopes, so their data
   * is still findable on a retry after a failed serve.
   */
  const adoptAndRebindOwnedScopes = async (
    c: ReqCtx,
    slug: string,
    versionId: string,
    // #1756: the promote's own acknowledgement. An install adopted here goes from ITS version to
    // the promoted one, which the promote gate judged only from the channel's previous version:
    // an install lagging behind that is judged again, and passes on the promote's ack or not at all.
    acknowledge?: BindAcknowledgement,
  ): Promise<{ refused: ExportBreak[]; refusal?: string }> => {
    const actor = c.get('actor');
    const none = { refused: [] };
    const serving = await c.var.admin.verticalServing(actor, slug);
    if (!serving) return none; // embedded / not dispatch-backed — the host cascade handled rebinds
    const v = await verticalOf(c.var.admin, actor, slug);
    if (!v || v.ownerTenant === null || v.listed) return none; // private only, like the host cascade
    const owned = (
      await c.var.admin.listScopes(actor, { tenantId: v.ownerTenant, vertical: slug, status: ['active'] })
    ).filter((s) => !s.forkedFrom && s.kind !== 'preview');
    const incoming = await c.var.admin.getVersion(actor, versionId, slug);
    // An install refused for what it would break is left where it is, and the rest still move:
    // one lagging app must not keep every other install's pointer, or the store backfill after
    // this, from happening. The caller answers with what was refused.
    const refused: ExportBreak[] = [];
    let refusal: string | undefined;
    for (const s of owned) {
      try {
        if (!s.servingRef) {
          // Adopt: export from the scope's current (un-rebound) dispatch → serving script,
          // then bind to the serving version. Data-first, so a failure here leaves the
          // scope intact on its old script for the next promote to retry.
          await adoptScopeOntoServing(c, s.tenantId, s.id, { acknowledge });
        } else if (s.verticalVersionId !== versionId) {
          // Already on the serving script (born there, or adopted earlier): routing is
          // pinned to servingRef, so advancing the version pointer only affects Update
          // offers. Snapshot on a migration-digest crossing (fork-before-promote, §4).
          const outgoing = s.verticalVersionId
            ? await c.var.admin.getVersion(actor, s.verticalVersionId, slug)
            : null;
          if (outgoing && incoming && outgoing.migrationDigest !== incoming.migrationDigest) {
            await refuseOnBreaks(c.var.admin, actor, s.tenantId, s.id, versionId, { acknowledge });
            const client = await options.resolveVerticalRef?.(s.servingRef);
            if (!client) throw new ControlPlaneError(501, 'a pre-promote snapshot needs the scope’s serving deployment');
            await orchestratedSnapshot(c, s.tenantId, s, {
              expiresAt: prePromoteSnapshotExpiresAt(Date.now()),
            }, { client, via: 'serving-script' });
          }
          await c.var.admin.bindScopeVersion(actor, s.tenantId, s.id, versionId, {
            acknowledge,
            expectedVersionId: s.verticalVersionId,
          });
        }
      } catch (e) {
        if (e instanceof ExportBreakRefused) refused.push(...e.breaks);
        else if (isBindExportBreakRefusal(e) || (e instanceof ControlPlaneError && e.message.startsWith(BIND_EXPORT_BREAK_REFUSAL))) {
          refusal ??= e.message; // the host's own refusal (the answer moved under us): counts only
        } else throw e;
      }
    }
    return { refused, ...(refusal ? { refusal } : {}) };
  };

  /**
   * The two sides of a rebind review (#2347), as the host stores them: the version the scope is
   * bound to (null: none, or one its lineage no longer holds) and the target lineage's serving
   * version, each with its stored migrations. The read route and the rebind gate both read
   * through here, so the digest a review hands out and the one the rebind recomputes are taken
   * from the same rows the same way.
   */
  const rebindSidesOf = async (
    c: ReqCtx, scope: Scope, target: string, servingVersionId: string,
  ): Promise<{ base: ReviewedVersion | null; target: ReviewedVersion }> => {
    const actor = c.get('actor');
    const side = async (slug: string, id: string): Promise<ReviewedVersion | null> => {
      const v = await c.var.admin.getVersion(actor, id, slug);
      return v ? { ...v, migrations: await c.var.admin.versionMigrations(actor, slug, id) } : null;
    };
    const [base, incoming] = await Promise.all([
      scope.vertical && scope.verticalVersionId ? side(scope.vertical, scope.verticalVersionId) : null,
      side(target, servingVersionId),
    ]);
    if (!incoming) throw substratError('not_found', `unknown serving version for vertical '${target}'`);
    return { base, target: incoming };
  };

  /**
   * Move ONE scope onto a DIFFERENT vertical lineage's serving script (#389) — the
   * update-rebind behind retiring a platform-owned lineage in favour of a tenant-owned
   * one (`manyfold` → `substrat-9yjbbn/manyfold`). The same data-first shape as
   * `adoptScopeOntoServing`, with the destination resolved from the TARGET slug and
   * the version pointer crossing lineages (the adapter's `bindScopeVersion` rewrites
   * `scopes.vertical` from the version row, so the directory follows in the same act).
   *
   * The one hazard adopt-serving never had: the two lineages' migration histories are
   * independent, and the scope's DO carries the SOURCE lineage's applied-migration
   * journal. The digest gate refuses the crossing unless the scope's bound version and
   * the target's serving version carry the same migration digest — or the operator
   * acknowledges having read both surfaces (`ackMigrations`). Once the move is confirmed the
   * source script's copy is wiped by the sweep (#1722, `moveOntoServing`), so it is no backout:
   * rollback is an explicit snapshot or backup taken before the rebind.
   */
  const rebindScopeOntoVertical = async (
    c: ReqCtx,
    tenantId: TenantId,
    scopeId: ScopeId,
    target: string,
    opts: { ackMigrations?: boolean; abandonData?: boolean; acknowledge?: RebindAcknowledgement },
  ): Promise<{
    servingRef: string;
    versionId: string;
    alreadyBound?: boolean;
    tables?: number;
    dataAbandoned?: boolean;
  }> => {
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) {
      throw new ControlPlaneError(404, `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    if (scope.forkedFrom) {
      throw new ControlPlaneError(409, 'a fork cannot be rebound — reap it and re-preview against the target lineage');
    }
    if (!scope.vertical) {
      throw new ControlPlaneError(409, 'scope has no vertical — nothing to rebind');
    }
    const serving = await c.var.admin.verticalServing(actor, target);
    if (!serving) {
      throw new ControlPlaneError(
        409,
        `vertical '${target}' has no serving script yet — promote a version to prod first`,
      );
    }
    if (scope.vertical === target && scope.servingRef === serving.ref) {
      // #1674: a rebind retried after its re-assert failed lands here; re-assert, as adopt does.
      await c.var.admin.reassertSystemSwitches(actor, { tenantId, scopeId });
      return { servingRef: serving.ref, versionId: serving.versionId, alreadyBound: true };
    }
    // #2347: the review binding is the rebind's own; what the host's bind takes is the rest.
    const { review, ...bindAck } = opts.acknowledge ?? {};
    // #1756: within one lineage this is an adopt, and judged as one before anything moves. A
    // crossing is not judged (`bindExportBreaksOf`): the producer's slug itself changes.
    await refuseOnBreaks(c.var.admin, actor, tenantId, scopeId, serving.versionId, {
      servingRef: serving.ref,
      acknowledge: bindAck,
    });
    const move = { acknowledge: bindAck };
    if (opts.abandonData) {
      // Directory-only crossing: no bytes move, so the frontier gate has nothing to
      // protect — the target provisions its own schema from scratch. The source script's
      // copy is the only copy of the scope's data, and its deployment predates the export a
      // fenced wipe needs, so it is kept (`retained`), never swept, and reap and erasure still
      // reach it. The scope serves nothing until `/verticals/:slug/instances` re-provisions it.
      const sourceRef = await routeOf(c, scope);
      const moveId = sourceRef && sourceRef !== serving.ref ? ulid() : null;
      if (moveId && sourceRef) {
        await c.var.admin.recordScopeScriptCopy(actor, tenantId, scopeId, sourceRef, moveId, { role: 'source' });
      }
      try {
        const erasureEpoch = await c.var.admin.scopeErasureEpoch(actor, tenantId, scopeId);
        await c.var.admin.setScopeServingRef(actor, tenantId, scopeId, serving.ref, {
          ...move, expectedErasureEpoch: erasureEpoch, ...(moveId ? { confirmMove: { moveId, source: 'retained' } } : {}),
        }).catch(relayHostRefusal);
      } finally {
        if (moveId) await c.var.admin.settleScopeScriptCopy(actor, tenantId, scopeId, sourceRef!, moveId, 'retained');
      }
      await c.var.admin.bindScopeVersion(actor, tenantId, scopeId, serving.versionId, move).catch(relayHostRefusal);
      return { servingRef: serving.ref, versionId: serving.versionId, dataAbandoned: true };
    }
    // The frontier gate. Digest equality proves the target's migration set is exactly
    // what this DO has already applied plus whatever a same-lineage update would have
    // brought — the crossing is then no riskier than an ordinary version bind. Anything
    // else (differing digests, or a scope with no bound version to compare) needs the
    // operator's explicit acknowledgement, bound to the review it answers (#2347).
    const sides = await rebindSidesOf(c, scope, target, serving.versionId);
    const digestsMatch = Boolean(sides.base && sides.base.migrationDigest === sides.target.migrationDigest);
    await assertRebindReviewCurrent({
      ackMigrations: opts.ackMigrations === true,
      review,
      target,
      baseId: scope.verticalVersionId ?? null,
      migrationsChange: !digestsMatch,
      read: async () => ({ base: sides.base, baseVertical: scope.vertical, target: sides.target }),
    });
    if (!digestsMatch && !opts.ackMigrations) {
      throw new ControlPlaneError(
        409,
        `migration surfaces differ across lineages ('${scope.vertical}' ${sides.base?.migrationDigest ?? '(unbound)'} → ` +
          `'${target}' ${sides.target.migrationDigest}) — read the rebind review (GET ` +
          `/tenants/:tenantId/scopes/:scopeId/rebind-review?vertical=<target>), then re-run with ackMigrations and the ` +
          'acknowledge.review it returned',
      );
    }
    const source = await verticalForScope(c, scope);
    const dest = await options.resolveVerticalRef?.(serving.ref);
    if (!source || !dest) {
      throw new ControlPlaneError(501, 'rebind-vertical needs dispatch resolution for both ends');
    }
    // #1742, as adopt. Data landed on the target script — only then do routing flip and the
    // pointer cross. `bindScopeVersion` rewrites `scopes.vertical` from the version row, audited.
    // No snapshot is taken here: the old copy is swept once the move is confirmed, so an
    // operator who wants a way back takes a snapshot or backup first.
    // #2347: the route flips and the pointer crosses in ONE write, and only if the scope is still
    // bound to the version the gate judged and the target still serves the version it judged: a
    // promote on either lineage since then is refused as stale, and the move settles `retained`.
    const restored = await moveOntoServing(c, scope, source, dest, serving.ref, {
      ...move,
      bind: {
        versionId: serving.versionId,
        expectedVersionId: scope.verticalVersionId ?? null,
        expectedServing: { vertical: target, ref: serving.ref, versionId: serving.versionId },
      },
    });
    // #1674: re-assert the recorded OFF positions in the store the scope now routes to.
    await c.var.admin.reassertSystemSwitches(actor, { tenantId, scopeId }, { appliedInUnit: restored.switchedOff });
    return { servingRef: serving.ref, versionId: serving.versionId, tables: restored.tables };
  };

  /**
   * The copy move under adopt-serving and rebind-vertical (#1722): export from the script the
   * scope routes to, restore onto the serving script, then flip the route. Both ends are in the
   * ledger, leased to this move, before any bytes move, and the destination's entry names the
   * stamp its restore leaves, so a crash-recovery sweep can wipe an unbound restore if this
   * request dies. The route flips only while that lease is live and unclaimed, and the same
   * write settles the destination `done`.
   *
   * The old source is then `eligible`, as a carry's is: the scheduled sweep wipes it, fenced on
   * the stamp and revision this export read, so a copy that took a write since is kept for staff
   * rather than deleted. The old copy is not a backout; rollback is an explicit snapshot or
   * backup taken before the move (the decided policy). A source whose deployment predates the
   * stamped export cannot be wiped under a fence, and stays `retained`. A move that fails or is
   * never confirmed keeps its source too: the catch below settles both ends `retained`.
   */
  const moveOntoServing = async (
    c: ReqCtx, scope: Scope, source: VerticalClient, dest: VerticalClient, servingRef: string,
    routeOpts: {
      acknowledge?: BindAcknowledgement;
      /** #2347: bind the scope in the SAME write that flips its route, conditional on both sides. */
      bind?: { versionId: string; expectedVersionId: string | null; expectedServing?: ExpectedServing };
      /**
       * K-65 (#3539 part 3): run once the data has landed on the destination and before the route
       * flips. A throw there stops the move as any failure before the flip does, with the scope
       * still served from its source intact.
       */
      beforeFlip?: () => Promise<void>;
    },
  ): ReturnType<VerticalClient['restoreScope']> => {
    const actor = c.get('actor');
    const { tenantId, id: scopeId } = scope;
    const sourceRef = await routeOf(c, scope);
    const moveId = sourceRef !== servingRef ? ulid() : null;
    const restoredStamp = ulid();
    const recordedAt = Date.now();
    if (moveId && sourceRef) {
      await c.var.admin.recordScopeScriptCopy(actor, tenantId, scopeId, sourceRef, moveId, { role: 'source', leaseMs: copyLeaseMs });
    }
    try {
      if (moveId) {
        await c.var.admin.recordScopeScriptCopy(actor, tenantId, scopeId, servingRef, moveId,
          { role: 'destination', loadStamp: restoredStamp, leaseMs: copyLeaseMs });
      }
      const erasureEpoch = await c.var.admin.scopeErasureEpoch(actor, tenantId, scopeId);
      // #2450: a page at a time into the destination's stage, so a scope of any size moves.
      const { dump, loadStamp: sourceStamp, revision: sourceRevision } = await transferScope(
        source, dest, { from: scopeId }, { retry: retryTransient, maxBytes: copyMaxBytes },
      );
      const restored = await restoreCarryingSwitches(c.var.admin, actor, dest, tenantId, scopeId, dump, {
        scopeId, exact: true, loadStamp: restoredStamp,
        ...(moveId ? { fence: copyRestoreFence(moveId, recordedAt, copyLeaseMs, erasureEpoch) } : {}),
      });
      const flip = {
        acknowledge: routeOpts.acknowledge, expectedErasureEpoch: erasureEpoch,
        ...(moveId ? { confirmMove: sourceStamp
          ? { moveId, source: 'eligible' as const, sourceMarker: { loadStamp: sourceStamp, revision: sourceRevision } }
          : { moveId, source: 'retained' as const } } : {}),
      };
      const { bind } = routeOpts;
      await routeOpts.beforeFlip?.();
      await (bind
        ? c.var.admin.bindScopeVersion(actor, tenantId, scopeId, bind.versionId, {
          ...flip, servingRef, expectedVersionId: bind.expectedVersionId, expectedServing: bind.expectedServing,
        })
        : c.var.admin.setScopeServingRef(actor, tenantId, scopeId, servingRef, flip)
      ).catch(relayHostRefusal);
      return restored;
    } catch (error) {
      if (moveId) await Promise.allSettled([
        ...(sourceRef ? [c.var.admin.settleScopeScriptCopy(actor, tenantId, scopeId, sourceRef, moveId, 'retained')] : []),
        c.var.admin.settleScopeScriptCopy(actor, tenantId, scopeId, servingRef, moveId, 'retained'),
      ]);
      throw error;
    }
  };

  /** The script a scope's requests reach: its serving pin, else its bound version's own script. */
  const routeOf = async (c: ReqCtx, scope: Scope): Promise<string | null> => {
    if (scope.servingRef) return scope.servingRef;
    if (!scope.vertical || !scope.verticalVersionId) return null;
    return (await c.var.admin.getVersion(c.get('actor'), scope.verticalVersionId, scope.vertical))?.deploymentRef ?? null;
  };

  /** How many exports a carry tries before its source holds still long enough to bind (#1722 r12). */
  const CARRY_EXPORT_ATTEMPTS = 3;

  /** A carry that landed (#1710): where the data went, and what `bindAfterCarry` settles with (#1722). */
  type Carried = {
    moveId: string;
    erasureEpoch: number;
    from: string;
    to: string;
    tables: number;
    switchedOff?: SwitchedOffInUnit[];
    /** The two ends, as resolved for the carry. */
    source: VerticalClient;
    dest: VerticalClient;
    /** The source store's load stamp and write revision, read with the export: what its fenced
     *  wipe expects, so a write that reached it since keeps the copy rather than erasing it. */
    sourceStamp: string | null;
    sourceRevision: string | null;
    /** The stamp the restore left on `dest` (a deployment that predates it keeps none, and cannot fence). */
    restoredStamp: string;
  };

  /** #2450 step 2: what the preview route answers while a job copies: 202, and how far it got. */
  type PreviewCopying = {
    copying: true;
    scopeId: ScopeId;
    versionId: string;
    progress: { pages: number; rows: number; attempt: number };
    /** When to call again, seconds. */
    retryAfter: number;
  };
  const COPY_POLL_SECONDS = 5;
  const copyingAnswer = (job: CopyJobRecord): PreviewCopying => ({
    copying: true,
    scopeId: job.spec.scopeId,
    versionId: job.spec.versionId,
    progress: { pages: job.pages, rows: job.rows, attempt: job.attempt },
    retryAfter: COPY_POLL_SECONDS,
  });

  /**
   * #2450: a push older than the one a preview's job is copying for is refused, never allowed to
   * replace it. Otherwise two CI runs for one preview would cancel each other's copy at every poll.
   * Older by `versionOrderOf`: when the registry recorded each version, whatever its id. Only a job
   * that can still land its push's data holds an older one off (`copyJobLive`): one that failed, was
   * cancelled or was left unfinished past its lease is replaced like any other.
   */
  const supersededRefusal = (
    job: CopyJobRecord,
    mine: { versionId: string; order: string },
    tag: string,
  ): ControlPlaneError | null =>
    mine.order < job.spec.versionOrder && copyJobLive(job, Date.now())
      ? new ControlPlaneError(
        409,
        `a newer push (version ${job.spec.versionId}) to preview '${tag}' ` +
          `${job.status === 'copying' ? 'is copying its data' : 'is finishing its copy'}, so this push ` +
          `(version ${mine.versionId}) was superseded and did nothing`,
      )
      : null;

  /**
   * #2450: a create for an older version than one another call (a poll included) to the same preview
   * marked within `PREVIEW_CREATE_BOUND_MS` (`CopyJobs.markNewest`). It covers the moments no job
   * record names the newer push: a newer push forgets the fork job it replaces, then reaps that row
   * and provisions its own; and the time after its copy has landed and its job is forgotten. Once the
   * mark's hold has run out, and no newer push's job is copying, an older version (a deliberate
   * re-preview) is taken like any other create.
   */
  const supersededByMark = (newest: string, mine: { versionId: string }, tag: string): ControlPlaneError => {
    const minutes = PREVIEW_CREATE_BOUND_MS / 60_000;
    return new ControlPlaneError(
      409,
      `a newer push (version ${versionIdOfOrder(newest)}) to preview '${tag}' called within the last ${minutes} min, ` +
        `so this push (version ${mine.versionId}) was superseded and did nothing. An older version is taken again ` +
        `${minutes} min after a newer push's last call, once no newer push's copy is running`,
    );
  };

  /**
   * How long a call that claimed a done job holds it to finish it (#2450): twice the copy lease. The
   * holder renews the lease straight after claiming and can confirm the move only inside that lease,
   * so by the time its claim runs out it can no longer finish. One that died leaves the claim to run
   * out, and the next call then finds the lease gone, settles the move and frees the tag.
   */
  const copyClaimMs = 2 * copyLeaseMs;

  /**
   * Stop a preview's copy job and settle its move (#2450): a refresh, a delete, a newer push that
   * replaces it, or the job's own failure. The move's entries settle `retained`, so reap and erasure
   * reach both scripts; the stage it left is discarded best-effort, and goes with any later wipe.
   * `unlessFinishing` (a newer push): a done job another call has claimed is that call's to finish or
   * give up, so it is left alone, and the answer is false.
   */
  const settleJobMove = async (c: ReqCtx, job: CopyJobRecord, opts: { unlessFinishing?: boolean } = {}): Promise<boolean> => {
    const jobs = options.copyJobs;
    if (!jobs) return true;
    // A step running right now writes nothing after this, and no call can claim the job after it:
    // its host keeps a cancel over a step's answer, and a claim takes only a done job.
    const latest = (await jobs.cancel(job.spec.id)) ?? job;
    if (opts.unlessFinishing && copyJobHeld(latest, Date.now())) return false;
    await settleJobEntries(c, job);
    await discardJobStages(job, latest);
    await jobs.forget(job.spec.id);
    return true;
  };

  /** A job's move, every entry settled `retained` (#2450), best-effort: a sweep settles what this misses. */
  const settleJobEntries = async (c: ReqCtx, job: CopyJobRecord): Promise<void> => {
    const { spec } = job;
    const actor = c.get('actor');
    const refs = spec.kind === 'carry' ? [spec.sourceRef, spec.destRef] : [spec.destRef];
    await Promise.allSettled(refs.map((ref) =>
      c.var.admin.settleScopeScriptCopy(actor, spec.tenantId, spec.scopeId, ref, spec.moveId, 'retained')));
  };

  /**
   * Drop every stage these records of one job name at its destination (#2450), best-effort: once the
   * job is forgotten nothing else names them, and they would wait for a wipe of the scope there. A
   * stage that was loaded is gone already, and its discard changes nothing. A capture a copying
   * record holds at the source is ended too (a done one's ended with its final batch).
   */
  const discardJobStages = async (...records: [CopyJobRecord, ...CopyJobRecord[]]): Promise<void> => {
    const { spec } = records[0];
    const dest = await options.resolveVerticalRef?.(spec.destRef).catch(() => undefined);
    const source = records.some((r) => r.state?.capture)
      ? await options.resolveVerticalRef?.(spec.sourceRef).catch(() => undefined)
      : undefined;
    const seen = new Set<string>();
    for (const r of records) {
      const done = r.done && !Array.isArray(r.done.dump) ? r.done.dump.stageId : undefined;
      for (const state of [r.state, done === undefined ? undefined : { from: spec.scopeId, stageId: done }]) {
        if (!state || seen.has(state.stageId)) continue;
        seen.add(state.stageId);
        await abandonCopy({ source, dest }, { ...state, into: spec.scopeId });
      }
    }
  };

  /**
   * Run the whole finish of a job this call claimed (#2450), from the lease's renewal on. However it
   * fails (a refusal, a fence that lapsed, a renewal or a resolve that threw outright), the job's move
   * settles `retained` and the stage it was to load is discarded: its caller forgets the job next,
   * after which nothing would, and a refused load keeps its stage.
   */
  const finishingJob = async <T>(c: ReqCtx, job: CopyJobRecord, finish: () => Promise<T>): Promise<T> => {
    try {
      return await finish();
    } catch (e) {
      await settleJobEntries(c, job);
      await discardJobStages(job);
      throw finishRefusal(c, job, e);
    }
  };

  /**
   * A finish of a claimed job that failed, as the route answers it (#2450). A refusal is answered as
   * itself. A fault (a 5xx: a load or a bind that failed past its own retries) is answered 409 naming
   * its status, as a job's own failure is (`refuseFailedJob`): the copy it finished is settled, and
   * only a new create starts it over, so it is no status to retry. The fault lands its ops-failure
   * row here, unless the step that met it recorded it.
   */
  const finishRefusal = (c: ReqCtx, job: CopyJobRecord, e: unknown): unknown => {
    const { status, body } = mapError(e);
    if (status < 500) return e;
    if (!(typeof e === 'object' && e !== null && recordedCauses.has(e))) {
      recordCopyFault(c, job, 'finish', status, messageOfThrow(e), { cause: e });
    }
    return new ControlPlaneError(409, `the background copy failed with ${status} while it was finished: ${body.detail ?? 'internal error'}`);
  };

  /**
   * The ops-failure row of a fault a copy met (#2450), which the route answers 409 rather than as a
   * 5xx the backstop would record (#559). A 501 is a capability statement, not a fault, and none.
   */
  const recordCopyFault = (
    c: ReqCtx,
    job: CopyJobRecord,
    stage: 'copy' | 'finish',
    status: number,
    message: string,
    opts: { cause?: unknown } = {},
  ): void => {
    if (status === 501) return;
    const entry: OpsFailureInput = {
      actor: c.get('actor'),
      operation: 'preview.create',
      stage,
      tenantId: job.spec.tenantId,
      scopeId: job.spec.scopeId,
      vertical: job.spec.vertical,
      version: job.spec.versionId,
      status,
      message,
    };
    // A job's own record carries no throw: no cause, rather than an `undefined` one (`recordFailure`).
    if ('cause' in opts) recordFailure(entry, opts.cause);
    else recordFailure(entry);
  };

  /**
   * A preview's copy job (#2450), as of now (`copyJobAt`): one whose steps were lost past its
   * deadline reads as failed by it, so the route settles and answers it instead of waiting forever.
   */
  const readCopyJob = async (id: string): Promise<CopyJobRecord | null> => {
    const job = await options.copyJobs?.get(id);
    return job ? copyJobAt(job, Date.now()) : null;
  };

  /**
   * Every copy job a preview has (#2450), settled: before it is reaped or replaced. `by` is a create
   * replacing it, which a newer push's live copy refuses (`supersededRefusal`) before anything is
   * settled; a delete passes none, and removes whatever is there.
   */
  const cancelPreviewJobs = async (
    c: ReqCtx,
    preview: Scope,
    by?: { mine: { versionId: string; order: string }; tag: string },
  ): Promise<void> => {
    if (!options.copyJobs) return;
    const held: CopyJobRecord[] = [];
    for (const kind of ['fork', 'carry'] as const) {
      const job = await readCopyJob(copyJobId(kind, preview.id));
      if (job) held.push(job);
    }
    if (by) {
      for (const job of held) {
        const superseded = supersededRefusal(job, by.mine, by.tag);
        if (superseded) throw superseded;
      }
    }
    for (const job of held) await settleJobMove(c, job);
  };

  /**
   * Finish a carry a job copied (#2450): renew the move's lease, which the restore's fence then
   * counts from, and run the same `carryFinish` an in-request carry runs. A move the job can no
   * longer finish is refused. A finish that fails is settled (`finishingJob`) and forgets the job;
   * one that lands leaves it claimed, for the caller to forget once its bind has landed or failed:
   * until then the preview is still bound to the version this carry replaces, and a newer push that
   * found no job would carry from there.
   */
  const finishCarryJob = async (c: ReqCtx, scope: Scope, versionId: string, job: CopyJobRecord): Promise<Carried> => {
    const { spec } = job;
    const done = job.done;
    const actor = c.get('actor');
    try {
      return await finishingJob(c, job, async () => {
        const lease = await c.var.admin.renewScopeScriptCopy(actor, spec.tenantId, spec.scopeId, spec.moveId, { leaseMs: copyLeaseMs });
        const [source, dest] = await Promise.all([options.resolveVerticalRef?.(spec.sourceRef), options.resolveVerticalRef?.(spec.destRef)]);
        if (!lease || !source || !dest || !done || !spec.expected) {
          throw !lease
            ? new ControlPlaneError(409, `the copy of scope ${spec.scopeId} was settled before it could be loaded; nothing was moved`)
            : new ControlPlaneError(502, `the copy of scope ${spec.scopeId} could not reach both of its scripts to finish`);
        }
        const expected = spec.expected;
        return carryWith(c, scope, versionId, {
          moveId: spec.moveId, erasureEpoch: spec.erasureEpoch, from: spec.sourceRef, to: spec.destRef,
          source, dest, restoredStamp: spec.restoredStamp, leasedAt: lease.renewedAt, expected,
        }, async () => done);
      });
    } catch (e) {
      await options.copyJobs?.forget(spec.id).catch(() => undefined);
      throw e;
    }
  };

  /**
   * Carry a scope's data onto the script a version bind is about to route it to (#1710).
   * The caller binds only after this returns.
   *
   * A scope that is not on the serving script routes by its bound version's own
   * per-version script (`COALESCE(servingRef, deploymentRef)`), and a Durable Object
   * namespace belongs to its script. So a bind to a version with a DIFFERENT
   * `deploymentRef` points the scope at an empty namespace. Previews live there by design
   * (#527), and so does a forked scope that `scope bind` re-points. This moves the data
   * first, in adopt-serving's order: export from the script the router resolves the scope
   * to TODAY, then restore into the incoming version's script.
   *
   * After validating the incoming version, it reads no scope data and carries nothing
   * when the route does not move: the incoming
   * version has no script of its own (co-located), the two refs are the same script, the
   * scope stays pinned to the serving script (the version pointer never touches its
   * route), or the scope's data is not in a named script. It also carries nothing on a
   * host with no per-version resolver, because such a host has no per-version namespaces
   * to move between. `dropServingRef` is for a caller that clears the pin in the same act:
   * the route then does move, off the serving script.
   *
   * A failure strands nothing. The pointer has not moved and the source copy is untouched,
   * and the restore is one transaction in the target DO (drop-then-replay). So a failed
   * carry leaves the scope serving its data from the old script, and a retry carries again
   * over any partial copy. A retry after a bind that landed finds the same script on both
   * ends and carries nothing.
   *
   * #1722: the export is checked before anything is restored. The scope is read again, and a
   * binding or pin that moved since the caller read it is refused (412): another carry bound
   * away from this script, which may already have wiped it, and an export from a wiped DO comes
   * back as an empty store. A dump that carries the `carried_away` tombstone is refused the same
   * way. The caller binds with `bindAfterCarry`, which wipes the source copy once the bind
   * lands, so neither check can pass on an export from a copy that is about to go.
   *
   * The restore is conditional too. Before the check above, the carry reads the destination's
   * `LoadMarker` (load stamp and write revision), and the restore is refused inside its own
   * transaction if the store moved since. So a carry held before its restore cannot overwrite
   * a store that another carry into the same script has loaded, or that went live under that
   * carry's bind and took a write: a CI retry of the same version. A deployment built before
   * #1722 cannot read a marker, and there the binding re-read is all that guards the restore.
   * Its window: a bind that lands between that re-read and the restore, followed by a write.
   *
   * What it does not do:
   * - Carry writes that land on the source between the export and the bind. Those are lost.
   * - Cross lineages. A version of another vertical reads as absent here, and moving a scope
   *   between lineages is `rebindScopeOntoVertical`'s job, behind its migration gate.
   */
  const carryOntoVersion = async (
    c: ReqCtx,
    scope: Scope,
    versionId: string,
    opts: { dropServingRef?: boolean } = {},
  ): Promise<Carried | null> => {
    const move = await carryBegin(c, scope, versionId, opts);
    if (!move) return null;
    // #2450: a page at a time into the destination's stage, so a scope of any size moves. The
    // stage moves neither the destination's load stamp nor its write revision, so the marker
    // `carryFinish` reads next still describes the store the restore commits into.
    return carryWith(c, scope, versionId, move, () =>
      transferScope(move.source, move.dest, { from: scope.id }, { retry: retryTransient, maxBytes: copyMaxBytes }));
  };

  /** The two ends a carry moves between, resolved and checked (`carryOntoVersion`), or null when nothing moves. */
  const carryEnds = async (
    c: ReqCtx,
    scope: Scope,
    versionId: string,
    opts: { dropServingRef?: boolean } = {},
  ): Promise<{ source: VerticalClient; dest: VerticalClient; from: string; to: string } | null> => {
    const resolveVersion = options.resolveVerticalVersion;
    if (!scope.vertical) return null;
    const actor = c.get('actor');
    const incoming = await c.var.admin.getVersion(actor, versionId, scope.vertical);
    // The bind refuses a version that is not admitted, except onto a preview. Check that
    // BEFORE the copy. Otherwise unreviewed code would receive the scope's data through its
    // own restore handler, only for the bind to refuse afterwards.
    if (!incoming) {
      throw new ControlPlaneError(404, `unknown version ${versionId} for vertical '${scope.vertical}'`);
    }
    if (incoming.admission !== 'admitted' && scope.kind !== 'preview') {
      throw new ControlPlaneError(409, `version ${versionId} is not admitted`);
    }
    if (!resolveVersion || (scope.servingRef && !opts.dropServingRef)) return null;
    const to = incoming.deploymentRef ?? null;
    const from = await routeOf(c, scope);
    if (!to || !from || from === to) return null;
    // Resolve each end at exactly the script named above. No fallback to the prod channel:
    // a guessed source would be exported, found empty, and carried as if it were the data.
    const source = scope.servingRef
      ? await options.resolveVerticalRef?.(scope.servingRef)
      : await resolveVersion(scope.vertical, scope.verticalVersionId!, actor);
    const dest = await resolveVersion(scope.vertical, versionId, actor);
    if (!source || !dest) {
      // Binding anyway would point the scope at an empty store and leave its data behind,
      // so refuse and name the end that did not resolve. 502, like any unreachable
      // dependency here (`vertical-client.ts` `reach`, `preview-auth.ts`): this is a wiring or
      // transient failure, not a deployment that is too old to do it (which is what 501 means).
      const missing = !source ? `the script holding its data ('${from}')` : `version ${versionId}'s script ('${to}')`;
      throw new ControlPlaneError(
        502,
        `cannot move scope ${scope.id} from '${from}' to '${to}': ${missing} could not be reached, ` +
          `so the version was not bound (#1710)`,
      );
    }
    return { source, dest, from, to };
  };

  /**
   * A carry's move, recorded (#2450): what `carryBegin` ledgered, and what `carryFinish` needs to
   * finish it, from this request or (a copy too large for one) a later one after a job moved it.
   */
  type CarryMove = {
    moveId: string;
    erasureEpoch: number;
    from: string;
    to: string;
    source: VerticalClient;
    dest: VerticalClient;
    restoredStamp: string;
    /** Epoch ms the move's lease was last recorded or renewed at: its restore fence counts from here. */
    leasedAt: number;
    /** The scope's binding and pin as the carry read them; the restore is refused if either moved. */
    expected: { versionId: string | null; servingRef: string | null };
  };

  /** `carryOntoVersion`'s checks and its ledger entries, up to the copy (#2450): null when nothing moves. */
  const carryBegin = async (
    c: ReqCtx,
    scope: Scope,
    versionId: string,
    opts: { dropServingRef?: boolean } = {},
  ): Promise<CarryMove | null> => {
    const ends = await carryEnds(c, scope, versionId, opts);
    if (!ends) return null;
    const { source, dest, from, to } = ends;
    const actor = c.get('actor');
    // Before exporting or restoring anything, retain the script identity in the directory, so a
    // failed carry stays named for reap and erasure. Both entries are leased to this move: if this
    // request dies, a sweep settles them once the lease runs out, and the move can then no longer
    // confirm its bind.
    const moveId = ulid();
    // #1742: the recorded OFF positions ride the restore, as on adopt and rebind. #1722: so does
    // a stamp of this carry's own, which a refused bind's wipe of the copy expects, and which the
    // destination's entry names before the restore so a crash-recovery sweep can fence on it.
    const restoredStamp = ulid();
    const recordedAt = Date.now();
    await c.var.admin.recordScopeScriptCopy(actor, scope.tenantId, scope.id, from, moveId, { role: 'source', leaseMs: copyLeaseMs });
    try {
      // The unbound destination can also survive a refused bind or a failed best-effort
      // cleanup. Name it before any bytes are restored so reap and erasure can find it.
      await c.var.admin.recordScopeScriptCopy(actor, scope.tenantId, scope.id, to, moveId,
        { role: 'destination', loadStamp: restoredStamp, leaseMs: copyLeaseMs });
      const erasureEpoch = await c.var.admin.scopeErasureEpoch(actor, scope.tenantId, scope.id);
      return {
        moveId, erasureEpoch, from, to, source, dest, restoredStamp, leasedAt: recordedAt,
        expected: { versionId: scope.verticalVersionId ?? null, servingRef: scope.servingRef ?? null },
      };
    } catch (error) {
      await settleCarryRetained(c, scope, versionId, { moveId, from, to });
      throw error;
    }
  };

  /** Neither script of an unconfirmed move can be discarded: a retry or reap can still reach both. */
  const settleCarryRetained = async (
    c: ReqCtx, scope: Scope, versionId: string, move: { moveId: string; from: string; to: string },
  ): Promise<void> => {
    const actor = c.get('actor');
    // A crash leaves them pending and blocks key finalization.
    const settled = await Promise.allSettled([
      c.var.admin.settleScopeScriptCopy(actor, scope.tenantId, scope.id, move.from, move.moveId, 'retained'),
      c.var.admin.settleScopeScriptCopy(actor, scope.tenantId, scope.id, move.to, move.moveId, 'retained'),
    ]);
    for (const result of settled) {
      if (result.status === 'rejected') recordCarryCleanup(c, scope, versionId, 'copy-ledger', result.reason);
    }
  };

  /**
   * Finish a carry whose data `transfer` moves (#2450): the copy, then the #1722 checks and the
   * restore. Any failure settles both ends retained.
   */
  const carryWith = async (
    c: ReqCtx,
    scope: Scope,
    versionId: string,
    move: CarryMove,
    transfer: () => Promise<TransferredScope>,
  ): Promise<Carried> => {
    try {
      return await carryFinish(c, scope, move, await transfer());
    } catch (error) {
      await settleCarryRetained(c, scope, versionId, move);
      throw error;
    }
  };

  const carryFinish = async (c: ReqCtx, scope: Scope, move: CarryMove, transferred: TransferredScope): Promise<Carried> => {
    const actor = c.get('actor');
    const { moveId, erasureEpoch, from, to, source, dest, restoredStamp } = move;
    const { dump, loadStamp: sourceStamp, revision: sourceRevision, meta } = transferred;
    {
      // What the destination holds now, read before the binding is checked again. The restore
      // sends it back and is refused if the store moved since: another carry into the same script
      // loaded it, or it went live under another carry's bind and took a write. That is a CI retry
      // of the same version, held before its restore while the first run bound and served.
      const destMarker = await retryTransient(() => dest.loadMarker(scope.id));
      const now = await c.var.admin.getScopeRecord(actor, scope.tenantId, scope.id);
      if (
        !now ||
        (now.verticalVersionId ?? null) !== move.expected.versionId ||
        (now.servingRef ?? null) !== move.expected.servingRef
      ) {
        throw new ControlPlaneError(
          412,
          `scope ${scope.id} was re-pointed while its data was being copied out of '${from}', so nothing was ` +
            `moved or bound (#1722). Reload the scope and retry.`,
        );
      }
      if (dumpMetaValue(meta, CARRIED_AWAY_KEY) !== null) {
        throw new ControlPlaneError(
          412,
          `the copy of scope ${scope.id} in '${from}' was already carried to another script and wiped, so nothing ` +
            `was moved or bound (#1722). Reload the scope and retry.`,
        );
      }
      const restored = await restoreCarryingSwitches(c.var.admin, actor, dest, scope.tenantId, scope.id, dump, {
        scopeId: scope.id,
        exact: true,
        loadStamp: restoredStamp,
        ...(destMarker === 'unfenced' ? {} : { expect: destMarker }),
        // The store refuses this load once the move's lease can have run out (#1722).
        fence: copyRestoreFence(moveId, move.leasedAt, copyLeaseMs, erasureEpoch),
      });
      return {
        moveId,
        erasureEpoch,
        from,
        to,
        tables: restored.tables,
        switchedOff: restored.switchedOff,
        source,
        dest,
        sourceStamp,
        sourceRevision,
        restoredStamp,
      };
    }
  };

  /**
   * Wipe one copy of a scope that no route reaches (#1722), without reaping it. Fenced: the wipe
   * runs only if nothing was loaded into that DO since `expectLoadStamp`, compared inside the
   * wipe's own transaction; `'refused'` means something was (a rollback restored there), so the
   * copy stays.
   *
   * A deployment built before the fence answers `'unfenced'`, and then nothing is wiped: the caller
   * leaves the copy `retained`, reached by reap and erasure, as the sweep and crash recovery
   * already do (#3230). A wipe there could only be an unconditional load of the tombstone, and a
   * rollback can make that script live again between the route read that decides the wipe and
   * the load landing. That is how a push and a rollback across a pre-fence script lost both copies.
   */
  const wipeCarriedCopy = async (
    holder: VerticalClient,
    scope: Scope,
    expect: { loadStamp: string | null; revision?: string | null },
    carriedTo: string,
    /** The scope was read routing elsewhere: a copy changed in any way since is kept (#1722 r8). */
    protectIfChanged = false,
  ): Promise<'wiped' | 'refused' | 'unfenced'> => {
    const at = new Date().toISOString();
    // #2005 (Codex #2008 r10): the directory's word that the scope is not primary goes with the
    // wipe, so a copy made before the marker leaves it marked — tombstoned or kept.
    const markCopy = copyLineageOf(scope);
    const fenced = await retryTransient(() =>
      holder.wipeCarriedCopy({
        scopeId: scope.id,
        expectLoadStamp: expect.loadStamp,
        ...(expect.revision !== undefined ? { expectRevision: expect.revision } : {}),
        ...(protectIfChanged ? { protectIfChanged: true } : {}),
        carriedTo,
        at,
        ...(markCopy ? { markCopy } : {}),
      }),
    );
    if (fenced === 'unfenced') return 'unfenced';
    return fenced.wiped ? 'wiped' : 'refused';
  };

  /**
   * Where the scope routes now, read again after a carry's bind (null for a scope gone from the
   * directory). Bound to the carry's own version and unpinned, that is the carry's destination,
   * which needs no version read.
   */
  const currentRoute = async (c: ReqCtx, scope: Scope, versionId: string, carried: Carried): Promise<string | null> => {
    const now = await c.var.admin.getScopeRecord(c.get('actor'), scope.tenantId, scope.id);
    if (!now) return null;
    if (!now.servingRef && now.verticalVersionId === versionId) return carried.to;
    return routeOf(c, now);
  };

  /** Whether the scope's store in `holder` is a wiped copy: it holds the `carried_away` tombstone. */
  const isCarriedAway = async (holder: VerticalClient, scope: Scope): Promise<boolean> => {
    const page = await holder.readTombstoneTable(scope.id, { table: '_substrat_meta', limit: 100, offset: 0 });
    return metaValueIn(page.rows, page.columns, CARRIED_AWAY_KEY) !== null;
  };

  const recordCarryCleanup = (c: ReqCtx, scope: Scope, versionId: string, stage: string, e: unknown): void => {
    const { status } = mapError(e);
    recordFailure({
      actor: c.get('actor'),
      operation: 'scope.carry',
      stage,
      tenantId: scope.tenantId,
      scopeId: scope.id,
      vertical: scope.vertical ?? null,
      version: versionId,
      status,
      message: e instanceof Error ? e.message : String(e),
    }, e);
  };

  /**
   * Bind a scope onto `versionId` after `carryOntoVersion` (#1722), and settle the copies. The
   * one tail every carry caller runs: a preview push, `scope bind`, and the serving-pin repair.
   *
   * 1. The bind is compare-and-set on the binding the caller read, which is the version the carry
   *    exported from. Two pushes that both read v1 cannot both bind: the second is refused (412)
   *    and never routes the preview to what it carried, which may be an export of a copy the
   *    first one had already wiped. On any failed bind, the copy this carry restored is wiped, unless
   *    the scope now routes to that same script: a CI retry of the same version restores into
   *    the winner's live store, and wiping it there would lose everything.
   * 2. The pin is cleared (`clearServingRef`) only after the bind lands, so a failure in between
   *    leaves the route where the data still is, and a retry carries again.
   * 3. The recorded OFF positions are re-asserted where the scope now routes (#1674).
   * 4. The copy left in the old script is wiped (`settleCarriedSource`). A failure there is
   *    recorded and never fails the bind, which has landed: the copy then stays, as before #1722.
   */
  const bindAfterCarry = async (
    c: ReqCtx,
    scope: Scope,
    versionId: string,
    carried: Carried | null,
    opts: {
      acknowledge?: BindAcknowledgement;
      /** #3638: what the bind acknowledges when the scope is a named environment's preview. */
      environmentAcknowledge?: EnvironmentServeAcknowledgement;
      snapshot?: boolean;
      clearServingRef?: boolean;
      /** The same carry again, from a fresh export (#1722 r12): what step 0 runs when the source
       *  changed after this one's export. Without it, a changed source refuses the bind. */
      recarry?: () => Promise<Carried | null>;
    } = {},
  ): Promise<void> => {
    const actor = c.get('actor');
    // 0. The source, read again right before the bind (Codex #2008 r12). A store that changed since
    //    the export (a write, a load, or a staff clear of its copy marker) holds something the
    //    destination does not, so binding now would serve the stale export. The carry is run
    //    again from a fresh export, a bounded number of times, and then refused with a typed 409.
    //    What changes after this read is the source wipe's to fence (`keepOrWipeSource`).
    for (let attempt = 1; carried; attempt++) {
      const stale: Carried = carried;
      let now: LoadMarker | 'unfenced';
      try {
        now = await retryTransient(() => stale.source.loadMarker(scope.id));
      } catch (e) {
        await dropUnboundCopy(c, scope, versionId, stale); // no bind follows
        throw e;
      }
      if (now === 'unfenced' || (now.loadStamp === stale.sourceStamp && now.revision === stale.sourceRevision)) break;
      let next: Carried | null = null;
      if (attempt < CARRY_EXPORT_ATTEMPTS && opts.recarry) {
        try {
          next = await opts.recarry();
        } catch (e) {
          await dropUnboundCopy(c, scope, versionId, stale);
          throw e;
        }
      }
      if (!next) {
        await dropUnboundCopy(c, scope, versionId, stale);
        throw new CarrySourceChanged(scope.id, stale.from, stale.to, attempt);
      }
      // The fresh carry restored over the stale one's copy in the same script and holds its own
      // entries for both ends, so the stale move leaves nothing of its own behind (#1722).
      await supersedeMove(c, scope, versionId, stale);
      carried = next;
    }
    // #1722: the write that moves the route confirms the move, while its lease is live. That is the
    // bind itself, unless a pin still routes the scope to the source until it is cleared below.
    // The source is confirmed `retained`, not `eligible`: `settleCarriedSource` may still have to
    // carry it again (an overtaken destination), and promotes it only once that is ruled out, so
    // no sweep can wipe it first. A request that dies in between leaves it kept, not swept.
    const unpins = Boolean(opts.clearServingRef && scope.servingRef);
    const confirmMove = carried
      ? { confirmMove: { moveId: carried.moveId, source: 'retained' as const,
          sourceMarker: { loadStamp: carried.sourceStamp, revision: carried.sourceRevision } } }
      : {};
    try {
      await c.var.admin
        .bindScopeVersion(actor, scope.tenantId, scope.id, versionId, {
          acknowledge: opts.acknowledge,
          ...(opts.environmentAcknowledge ? { environmentAcknowledge: opts.environmentAcknowledge } : {}),
          ...(opts.snapshot ? { snapshot: true } : {}),
          expectedVersionId: scope.verticalVersionId ?? null,
          ...(carried ? { expectedErasureEpoch: carried.erasureEpoch } : {}),
          ...(unpins ? {} : confirmMove),
        })
        .catch(relayHostRefusal);
    } catch (e) {
      if (carried) await dropUnboundCopy(c, scope, versionId, carried);
      throw e;
    }
    if (unpins) {
      try {
        await c.var.admin.setScopeServingRef(actor, scope.tenantId, scope.id, null,
          carried ? { expectedErasureEpoch: carried.erasureEpoch, ...confirmMove } : undefined).catch(relayHostRefusal);
      } catch (e) {
        if (carried) await dropUnboundCopy(c, scope, versionId, carried);
        throw e;
      }
    }
    try {
      await c.var.admin.reassertSystemSwitches(
        actor,
        { tenantId: scope.tenantId, scopeId: scope.id },
        { appliedInUnit: carried?.switchedOff },
      );
    } finally {
      // Even when the re-assert fails: the route has moved, and a retry finds the same script
      // on both ends, carries nothing, and so would never come back for this copy.
      if (carried) await settleCarriedSource(c, scope, versionId, carried);
    }
  };

  /** Settle a carry that a fresh carry into the same script replaced. Best effort, recorded. */
  const supersedeMove = async (c: ReqCtx, scope: Scope, versionId: string, stale: Carried): Promise<void> => {
    const settled = await Promise.allSettled([stale.from, stale.to].map((ref) =>
      c.var.admin.settleScopeScriptCopy(c.get('actor'), scope.tenantId, scope.id, ref, stale.moveId, 'done')));
    for (const result of settled) {
      if (result.status === 'rejected') recordCarryCleanup(c, scope, versionId, 'copy-ledger', result.reason);
    }
  };

  /**
   * The copy a carry restored for a bind that did not land, wiped unless the scope routes to
   * that script now. Best effort: it never throws, and a failure is recorded.
   *
   * `bound`: the bind DID land, and the route has moved off this carry's destination since (#3230).
   * That store was live, so whatever moved the route away from it carried out of it, and wipes it
   * under its own fence once its destination is known to hold the data. This carry leaves it alone:
   * its own wipe, fenced only on its own load stamp (an export is a read and moves no stamp), would
   * pass while that mover is still reading the store, a tombstone re-carry included.
   */
  const dropUnboundCopy = async (
    c: ReqCtx, scope: Scope, versionId: string, carried: Carried, opts: { bound?: boolean } = {},
  ): Promise<void> => {
    let route: string | null = null;
    try {
      route = await currentRoute(c, scope, versionId, carried);
      if (route === carried.to || opts.bound) {
        // The bind settled this entry `done` already; a destination the route reached is the
        // concern of the move that left it, which names it as its own source.
        await c.var.admin.settleScopeScriptCopy(c.get('actor'), scope.tenantId, scope.id, carried.to, carried.moveId, 'done');
        return;
      }
      const wiped = await wipeCarriedCopy(carried.dest, scope, { loadStamp: carried.restoredStamp }, route ?? carried.from);
      // Refused (a load since) or pre-fence (#3230): the copy stays, named for reap and erasure.
      await c.var.admin.settleScopeScriptCopy(c.get('actor'), scope.tenantId, scope.id, carried.to, carried.moveId,
        wiped === 'wiped' ? 'done' : 'retained');
    } catch (e) {
      recordCarryCleanup(c, scope, versionId, 'unbound-copy', e);
      await c.var.admin.settleScopeScriptCopy(c.get('actor'), scope.tenantId, scope.id, carried.to, carried.moveId,
        'retained').catch((err) => recordCarryCleanup(c, scope, versionId, 'unbound-copy-ledger', err));
    } finally {
      await c.var.admin.settleScopeScriptCopy(c.get('actor'), scope.tenantId, scope.id, carried.from, carried.moveId,
        route === carried.from ? 'done' : 'retained')
        .catch((err) => recordCarryCleanup(c, scope, versionId, 'source-copy-ledger', err));
    }
  };

  /**
   * Clear the kept-copy marker of a store the scope routes to (#1722, Codex #2008 r8). A carry
   * keeps a changed source when it reads the route elsewhere; a rollback binding it a moment later
   * makes that store live, and a live store holds nothing divergent. Fenced on the revision read
   * now; re-reads the route first, so it never releases a copy the scope has left.
   */
  const releaseIfLive = async (
    c: ReqCtx,
    scope: Scope,
    versionId: string,
    carried: Carried,
    holder: VerticalClient,
    script: string,
  ): Promise<void> => {
    if (!(await holder.keptCopy(scope.id))) return;
    if ((await currentRoute(c, scope, versionId, carried)) !== script) return;
    const marker = await holder.loadMarker(scope.id);
    if (marker === 'unfenced') return;
    const markCopy = copyLineageOf(scope);
    await holder.releaseKeptCopy({
      scopeId: scope.id,
      revision: marker.revision,
      loadStamp: marker.loadStamp, // Codex #2008 r13: the store read, not only its revision
      ...(markCopy ? { markCopy } : {}),
    });
  };

  /**
   * A source kept ONLY because staff cleared its copy marker after the carry's export (Codex #2008
   * r12; the store records that itself, `KeptCopy.clearedOnly`). Its data is what the carry
   * copied; the fresher decision is the clear, so it is brought to the store the scope runs on:
   * the destination's marker is cleared, and only then is the source discarded. True when both
   * landed. Anything else (a write since, a move, a refusal) leaves the source kept, and the caller
   * records it as any kept copy.
   *
   * Every step is fenced on THIS carry, not on whatever the stores hold now (Codex #2008 r13). The
   * destination must still hold this carry's load (its `restoredStamp`): a governed restore that
   * replaced it since brings a copy marker that is genuine, and clearing it would let another
   * scope's copy run its executors. That stamp and the revision read are compared inside the clear's
   * own transaction, so nothing can land between the check and the clear. The binding is read again
   * right before the discard, and the discard is fenced on the source's stamp and kept revision.
   */
  const bringClearForward = async (c: ReqCtx, scope: Scope, versionId: string, carried: Carried): Promise<boolean> => {
    if (!isPrimaryScope(scope)) return false; // only staff clear, and only a primary's marker
    const kept = await carried.source.keptCopy(scope.id);
    if (!kept?.clearedOnly) return false;
    const destMarker = await carried.dest.loadMarker(scope.id);
    if (destMarker === 'unfenced' || destMarker.loadStamp !== carried.restoredStamp) return false;
    if ((await currentRoute(c, scope, versionId, carried)) !== carried.to) return false;
    try {
      await carried.dest.clearCopyMark(scope.id, { kind: scope.kind, forkedFrom: scope.forkedFrom }, {
        expect: { loadStamp: carried.restoredStamp, revision: destMarker.revision },
      });
    } catch (e) {
      if (e instanceof ControlPlaneError && (e.status === 412 || e.status === 409)) return false;
      throw e;
    }
    if ((await currentRoute(c, scope, versionId, carried)) !== carried.to) return false;
    const discarded = await carried.source.discardKeptCopy({
      scopeId: scope.id,
      revision: kept.clearedOnly.revision,
      // Clear-only means nothing was loaded there since the export: the stamp the carry read.
      loadStamp: carried.sourceStamp,
      carriedTo: carried.to,
      at: new Date().toISOString(),
    });
    return 'discarded' in discarded;
  };

  /**
   * The source wipe, fenced on what the export read. Refused means the copy changed after the
   * export: a write from a request still routed there before the bind, which the carry never
   * copied. The copy is then kept, holding that write, and recorded so it can be recovered.
   */
  const keepOrWipeSource = async (
    c: ReqCtx,
    scope: Scope,
    versionId: string,
    carried: Carried,
    expect: { loadStamp: string | null; revision: string | null },
  ): Promise<void> => {
    // The caller read the route elsewhere, so a copy that changed in any way since the export (a
    // load as much as a write: a staff restore-forward into it racing this carry, Codex #2008 r8)
    // is kept in the store rather than left an unmarked orphan.
    const wiped = await wipeCarriedCopy(carried.source, scope, expect, carried.to, true);
    if (wiped === 'wiped') {
      await c.var.admin.settleScopeScriptCopy(c.get('actor'), scope.tenantId, scope.id, carried.from, carried.moveId, 'done', expect);
      return;
    }
    if (wiped === 'unfenced') {
      // A script built before the fence is never wiped (#3230): its copy stays, reached by reap
      // and erasure, so a rollback onto it can never meet a wipe that this carry decided earlier.
      await c.var.admin.settleScopeScriptCopy(c.get('actor'), scope.tenantId, scope.id, carried.from, carried.moveId, 'retained', expect);
      return;
    }
    // A rollback that restored into it since made it the live store again: it is no kept copy, and
    // a marker this refusal set while the rollback had not yet bound comes off.
    const route = await currentRoute(c, scope, versionId, carried);
    if (route === carried.from) {
      await releaseIfLive(c, scope, versionId, carried, carried.source, carried.from);
      return;
    }
    if (route === carried.to && (await bringClearForward(c, scope, versionId, carried))) {
      await c.var.admin.settleScopeScriptCopy(c.get('actor'), scope.tenantId, scope.id, carried.from, carried.moveId, 'done', expect);
      return;
    }
    await c.var.admin.settleScopeScriptCopy(c.get('actor'), scope.tenantId, scope.id, carried.from, carried.moveId, 'kept', expect);
    recordCarryCleanup(
      c,
      scope,
      versionId,
      'source-copy-kept',
      new ControlPlaneError(
        409,
        `scope ${scope.id}'s copy in '${carried.from}' changed after it was carried to '${carried.to}', so it was ` +
          `kept: it holds what reached it in between, which the carry did not copy (#1722)`,
      ),
    );
  };

  /**
   * Wipe the copy a landed carry left in its source script (#1722), once nothing routes there.
   *
   * The route is read again first. A scope that routes to the source again was bound back to it
   * (a rollback that has landed), and its copy stays. A scope that routes elsewhere leaves this
   * carry's destination to the move that took the route off it (`dropUnboundCopy`, `bound`).
   *
   * Every wipe is fenced (#3230): a script built before the fence is never wiped, its copy stays
   * `retained`. A fenced wipe compares the store's load stamp inside its own transaction, so it
   * cannot overtake a later restore, and a rollback can never find its destination wiped after it
   * restored there. The `carried_away` check below is kept for a tombstone that lands anyway: an
   * unconditional wipe sent by a control plane that predates #3230, during a deploy's overlap. The
   * source, which nothing has wiped yet, is then carried again before it goes.
   */
  const settleCarriedSource = async (c: ReqCtx, scope: Scope, versionId: string, carried: Carried): Promise<void> => {
    const actor = c.get('actor');
    const finishDestination = async () => {
      if ((await currentRoute(c, scope, versionId, carried)) === carried.to) {
        await c.var.admin.settleScopeScriptCopy(actor, scope.tenantId, scope.id, carried.to, carried.moveId, 'done');
      } else {
        await dropUnboundCopy(c, scope, versionId, carried, { bound: true });
      }
    };
    try {
      const route = await currentRoute(c, scope, versionId, carried);
      if (route !== carried.to) {
        await dropUnboundCopy(c, scope, versionId, carried, { bound: true });
        return;
      }
      // The store this carry landed in is live; a kept marker another carry set while racing it
      // does not belong on it (#1722 r8).
      await releaseIfLive(c, scope, versionId, carried, carried.dest, carried.to);
      let sourceMarker = { loadStamp: carried.sourceStamp, revision: carried.sourceRevision };
      if (await isCarriedAway(carried.dest, scope)) {
        // No size gate (#2450): the bind has landed on this store, so refusing the re-carry would
        // leave the scope serving a wiped copy. Its destination predates the fenced wipe (#1722),
        // and so the stage too: it takes the pages merged, the version-skew fallback. Its source
        // is not wiped under it: the carry the rollback overtook leaves that store alone (#3230).
        const { dump, loadStamp: stamp, revision, meta } = await transferScope(
          carried.source, carried.dest, { from: scope.id }, { retry: retryTransient },
        );
        if (dumpMetaValue(meta, CARRIED_AWAY_KEY) !== null) {
          throw new ControlPlaneError(500, `both copies of scope ${scope.id} hold the carried_away tombstone; nothing was wiped`);
        }
        // The re-carry is a copy move of its own (#1722): in the ledger and leased before it
        // writes, and fenced, so it cannot land after a reap or an erasure has settled the scope.
        const recarryId = ulid();
        const restoredStamp = ulid();
        const recordedAt = Date.now();
        await c.var.admin.recordScopeScriptCopy(actor, scope.tenantId, scope.id, carried.to, recarryId,
          { role: 'destination', loadStamp: restoredStamp, leaseMs: copyLeaseMs });
        try {
          const erasureEpoch = await c.var.admin.scopeErasureEpoch(actor, scope.tenantId, scope.id);
          await restoreCarryingSwitches(c.var.admin, actor, carried.dest, scope.tenantId, scope.id, dump, {
            scopeId: scope.id,
            exact: true,
            loadStamp: restoredStamp,
            fence: copyRestoreFence(recarryId, recordedAt, copyLeaseMs, erasureEpoch),
          });
        } finally {
          // The scope routes to this store, so the route reaches whatever landed in it.
          await c.var.admin.settleScopeScriptCopy(actor, scope.tenantId, scope.id, carried.to, recarryId, 'done');
        }
        if (await isCarriedAway(carried.dest, scope)) {
          throw new ControlPlaneError(500, `scope ${scope.id}'s store in '${carried.to}' was wiped again; its source copy stays`);
        }
        // Re-carried, so the fence expects what the re-export read.
        sourceMarker = { loadStamp: stamp, revision };
      }
      // Only now may the sweep wipe the source: the destination holds the data.
      const eligible = await c.var.admin.settleScopeScriptCopy(
        actor, scope.tenantId, scope.id, carried.from, carried.moveId, 'eligible', sourceMarker,
      );
      if (!eligible) {
        await finishDestination(); // a later move through this script superseded this carry
        return;
      }
      await keepOrWipeSource(c, scope, versionId, carried, sourceMarker);
      await finishDestination();
    } catch (e) {
      recordCarryCleanup(c, scope, versionId, 'source-copy', e);
      // This call can no longer restore another destination copy. Clear its pending
      // move if it is still serving, even when the source wipe needs a sweep retry.
      await finishDestination().catch((err) => recordCarryCleanup(c, scope, versionId, 'destination-copy-ledger', err));
    }
  };

  app.get('/tenants/:tenantId/scopes/:scopeId/tables', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'listScopeTables', null,
        {
          viaVertical: (v) => v.listScopeTables(scopeId),
          colocated: () => c.var.admin.listScopeTables(c.get('actor'), tenantId, scopeId),
        },
        (r) => r.length,
      ),
    );
  });

  // Scope health (#321, criterion #3). The silent failure the field report chased was an
  // ACTIVE scope serving traffic from a DO whose `_substrat_roles` projection is EMPTY:
  // identity resolves, every permission check denies, and it reads as a per-app 403 rather
  // than a platform condition. Surface it as one. The role count comes from the SAME
  // introspection the Data view uses (the serving script the router actually dispatches to),
  // so it reflects the DO in front of live traffic — reusing existing plumbing rather than
  // a new scope-DO route. `roleProjectionEmpty` on an active scope is the flag a console
  // fleet view raises; a scope whose roles live off-DO (adapter-sqlite's directory) reports
  // a null count and is not flagged.
  //
  // `missingStores` (#825) is the second silent condition, and the same shape of failure:
  // per-tenant stores are minted in the TENANT-creation lifecycle, so a tenant that predates
  // a newly declared `runtimeNeeds` store never gets one — the vertical's declaration and the
  // tenant's ledger simply disagree, forever, and the only signal was a runtime throw at
  // first use (an attachment upload refusing in production, long after the deploy that
  // introduced the need). Comparing DECLARED against MINTED here makes a scope that cannot
  // serve its own declared surface report unhealthy at the moment the need ships, and
  // re-provisioning the scope is the repair (that path now mints what this reports).
  app.get('/tenants/:tenantId/scopes/:scopeId/health', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    // A builder reads only its own tenant; a foreign tenant is hidden as 404 (K-3).
    const principal = c.get('principal');
    if (outsideTenant(principal, tenantId)) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    // Health reads the scope the same way the Data view does, so it leaves the same
    // row: an auditor should not be able to tell which route reached the tables.
    // #2544: a deployment that does not hold the scope refuses the table read. Health is the one
    // reader that wants the answer "nothing stored" for it: the scope has no role rows, which is
    // what `roleProjectionEmpty` reports for an active one, rather than a refusal of the whole route.
    let notHeld = false;
    const tables = await delegatedRead(
      c, tenantId, scopeId, scope, 'listScopeTables', null,
      {
        viaVertical: (v) => v.listScopeTables(scopeId),
        colocated: () => c.var.admin.listScopeTables(c.get('actor'), tenantId, scopeId),
      },
      (r) => r.length,
    ).catch((err: unknown): ScopeTable[] => {
      if (!isScopeNotHeld(err, scopeId)) throw err;
      notHeld = true;
      return [];
    });
    const roles = tables.find((t) => t.name === '_substrat_roles');
    // #2531: the roles in force. A dropped role is kept as a tombstone, so the table's own row count
    // would read a projection that defines nothing as populated. A host from before tombstones
    // answers no `liveRowCount`, and kept none, so its `rowCount` is that count.
    const roleCount = notHeld ? 0 : roles ? (roles.liveRowCount ?? roles.rowCount) : null;
    const roleProjectionEmpty = scope.status === 'active' && roleCount === 0;
    // K-65 (#3539): judged by what the scope's own script runs, an earlier major's when it is on one.
    const missingStores = scope.vertical
      ? await missingStoresForTenant({
          host: c.var.host,
          actor: c.get('actor'),
          slug: scope.vertical,
          tenantId,
          earlierMajor: await earlierMajorOfScope(c.var.admin, c.get('actor'), scope),
        })
      : [];
    // #3721: what the scope's own entitlement gate reads — the keys projected into it, and whether
    // the gate is strict. A grant reaches a scope only at its next projection, so the tenant's list
    // and this one can differ, and `substrat scope status` shows the gap. `null` when the scope holds
    // no projection table (an older host, or a scope this deployment does not hold).
    const entitlements =
      notHeld || !tables.some((t) => t.name === '_substrat_entitlements')
        ? null
        : await scopeEntitlementsOf(c, tenantId, scopeId, scope);
    return c.json({
      scopeId,
      status: scope.status,
      servingRef: scope.servingRef ?? null,
      roleCount,
      roleProjectionEmpty,
      missingStores,
      ...(entitlements ? { entitlements } : {}),
    });
  });

  /** The scope's projected entitlement keys and whether its gate is strict (#304), read as the Data view reads a table. */
  const scopeEntitlementsOf = async (
    c: Parameters<typeof delegatedRead>[0],
    tenantId: TenantId,
    scopeId: ScopeId,
    scope: Parameters<typeof delegatedRead>[3],
  ): Promise<{ enforced: boolean; projected: string[] }> => {
    const read = (table: string) => {
      const input = readScopeTableInput.parse({ table, limit: 200 }); // the page ceiling: a tenant holds a handful of keys
      return delegatedRead(
        c, tenantId, scopeId, scope, 'readScopeTable', input,
        {
          viaVertical: (v) => v.readScopeTable(scopeId, input),
          colocated: () => c.var.admin.readScopeTable(c.get('actor'), tenantId, scopeId, input),
        },
        (r) => r.rows.length,
      );
    };
    const column = (page: { columns: string[]; rows: unknown[][] }, name: string) => {
      const i = page.columns.indexOf(name);
      return i < 0 ? [] : page.rows.map((row) => row[i]);
    };
    const [held, meta] = await Promise.all([read('_substrat_entitlements'), read('_substrat_meta')]);
    const tenants = column(held, 'tenant_id');
    const projected = column(held, 'entitlement_key')
      .filter((key, i) => tenants.length === 0 || tenants[i] === tenantId)
      .map(String)
      .sort();
    const keys = column(meta, 'key');
    const values = column(meta, 'value');
    const enforced = keys.some((k, i) => k === 'entitlements_enforced' && values[i] === '1');
    return { enforced, projected };
  };

  /**
   * **A scope's platform-intent journal** (#618) — what the vertical asked the platform to do,
   * and what came back.
   *
   * The gap this closes: a connector delivery routed as a `connector:<provider>` intent journals
   * the provider's full refusal in `last_error`, correctly and durably — inside the scope's own
   * DO, in the vertical's deployment, where the only readers were the read-only SQL console with
   * system tables toggled on and a break-glass `scope pull --full`. A connection card could say
   * "HTTP 409 from scrive" and nothing more, while the nine words that were the entire diagnosis
   * ("requires valid personal number field") sat one hop away.
   *
   * `payload` rides along deliberately: what was SENT next to what came back is the difference
   * between reading an error and fixing it. Nothing here is a credential — a connector's secret
   * lives in the sealed directory, never in an intent — and the rows are the tenant's own scope's,
   * behind the same K-3 addressing as every other scope read.
   */
  app.get('/tenants/:tenantId/scopes/:scopeId/intents', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const principal = c.get('principal');
    if (outsideTenant(principal, tenantId)) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const filter = platformRequestFilter.parse({
      kind: c.req.query('kind'),
      status: c.req.query('status'),
      limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
    });
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    // Same delegation ladder as the table reads: the intents live in the DO of the scope's BOUND
    // version, so a hosted scope is asked through its vertical and a co-located one locally.
    const vertical = await verticalForScope(c, scope);
    return c.json(
      vertical
        ? await vertical.listPlatformRequestHistory(tenantId, scopeId, filter)
        : await c.var.host.listPlatformRequestHistory(tenantId, scopeId, filter),
    );
  });

  // #332: re-provision a scope stuck at "roles projected, zero tuples" — the enforcement flip
  // switched on against an empty tuple table, so every login denies and the owner is locked out
  // with no lever (the platform secret is the CP's, not the builder's). This is that lever: the
  // CP re-runs the vertical's idempotent provision on the builder's behalf. The vertical re-sources
  // the owner from its own owner-of-record; the platform never hands over PLATFORM_SECRET. Builder
  // or staff — a builder only for a scope running a vertical its own tenant owns (mirrors
  // adopt-serving). Entitlements are re-gathered here, authoritative, exactly as at provision (#310).
  app.post('/tenants/:tenantId/scopes/:scopeId/provision', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const p = c.get('principal');
    const scopePin = confinedTenant(p);
    if (scopePin) {
      const v = scope.vertical ? await verticalOf(c.var.admin, actor, scope.vertical) : undefined;
      if (!v || v.ownerTenant !== scopePin) return refuse(c, 'forbidden', 'forbidden');
    }
    const reached = await deploymentForScope(c, scope);
    if (!reached) return refuseStatus(c, 501, await diagnoseUnboundScope(c.var.admin, c.get('actor'), scope));
    const vertical = reached.client;
    const entitlements = await c.var.admin.listEntitlements(actor, tenantId);
    // #406: re-gathered and re-delivered like entitlements, so a reconcile also repairs a
    // dropped identity-link delivery — and is the channel a link/unlink after provision rides.
    const identityLinks = (await c.var.admin.listIdentityLinks(actor, tenantId)).map(
      ({ tenantId: _tenantId, ...link }) => link,
    );
    // #592: connection grants ride the same authoritative gather — the back-fill for a
    // scope provisioned before `grantToConnection` ran, and how a revoked connection's
    // grants stop being delivered (they are absent from the directory's live rows).
    // #726 gap 2: heal FIRST, gather second. The gather only ever delivered grants that
    // already existed as directory rows, so a capability the connector requires and the
    // connection never received was repairable only by re-submitting the credential. This
    // is the operator's existing lever (`substrat scope provision`, the idempotent
    // repair), so a missing grant is now fixed by the same command that fixes everything
    // else — and by a push, once a connector's declaration changes.
    //
    // Best-effort: healing reaches the directory and must never take the reconcile down
    // with it. A failure here leaves exactly the behaviour that shipped before it existed.
    try {
      await reconcileConnectionGrants(
        { admin: c.var.admin, actor, declared: options.connectorGrants ?? {} },
        tenantId,
        scope.vertical,
      );
    } catch {
      // The next reconcile tries again; the read-back still shows what is missing.
    }
    const connectionGrants = connectionGrantsForScope(
      await c.var.admin.listConnectionGrants(actor, tenantId),
      scope.vertical,
      scopeId,
    );
    // #687: connection sealing keys ride the same gather — the back-fill for a scope
    // provisioned before its connection existed, and the channel a connection made AFTER
    // provision rides. Minted on first ask, so this is also how a connection older than
    // the feature acquires a keypair without being reconnected.
    // #3530 step 6: named for this scope, so an environment given connections of its own is handed
    // its own connection's key in place of the tenant's (`sealingKeysForReach`); an install is unchanged.
    const connectionKeys = scope.vertical
      ? await c.var.admin.connectionSealingKeys(tenantId, scope.vertical, scopeId)
      : [];
    // #825: the BACKFILL seam for per-tenant stores. Minting lived only in the
    // tenant-creation lifecycle, so a tenant created before its vertical declared a
    // `runtimeNeeds` store never got one and nothing ever gave it one — the vertical then
    // fails at first use, in production, with nothing an operator can reach. This is the
    // lever they already reach for (`substrat scope provision`, the idempotent repair), so
    // it mints and attaches what the serving version declares before reconciling. Safe to
    // re-run by construction: both collectors are idempotent on (tenant, vertical, binding)
    // and the binding attach is additive, so a scope whose stores already exist re-resolves
    // the same refs and changes nothing.
    //
    // BEST-EFFORT, and each substrate independently (#828). Minting reaches Cloudflare, so
    // it fails for reasons that have nothing to do with this scope — a credential missing a
    // permission, a store API refusing, a client the deployment never configured. Letting
    // that throw took the whole call down, which cost the caller the RECONCILE they came
    // for: the owner re-grant and role re-projection that is this lever's original job
    // (#332) and that has no relation to stores. It also answered a bare 500, so the
    // operator could not tell a missing credential from a bad scope id.
    //
    // This is the posture the promote-path backfill already has (`backfillFleetStores`) and
    // for the same reason: the repair must report what it could not do, not refuse to do
    // the rest. The two paths now agree. What does NOT get this treatment is a NEW install
    // (`POST /verticals/:slug/instances`, below): there the store is handed into the K-31
    // ready-gate and a fresh install without it is simply broken, so a failed mint must
    // fail the provision rather than hand back a half-built scope.
    const storeErrors: string[] = [];
    // #2540: the same failures as the scope's tenant may read them: the sentences, never the text.
    const storeSentences: string[] = [];
    const mintBestEffort = async <T>(stage: string, mint: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await mint();
      } catch (e) {
        // #2540: what the store answered is staff's. A confined caller (a builder may repair any
        // install of its own vertical, whoever's) reads that the mint failed and the reference, and
        // the scope's tenant reads the same on its failure row, whoever made the request.
        const sentence = (reference: string) => `a declared store could not be minted (${stage}, reference ${reference})`;
        const withheld = withheldFailure(
          c,
          {
            operation: 'scope.provision.stores',
            stage,
            tenantId,
            scopeId,
            vertical: scope.vertical,
            version: scope.verticalVersionId ?? null,
            status: e instanceof ControlPlaneError ? e.status : null,
            message: messageOfThrow(e),
          },
          e,
          sentence,
        );
        storeErrors.push(withheld.detail ? `${withheld.detail} (reference ${withheld.reference})` : sentence(withheld.reference));
        storeSentences.push(sentence(withheld.reference));
        return undefined;
      }
    };
    // K-65 (#3539): a scope on an earlier major's script runs that major's version, so its stores are
    // what THAT version declares, attached to that script. A store a release into that major minted
    // at promote has never been migrated, and this is the reconcile that hands it to the ready-gate.
    const earlierMajor = await earlierMajorOfScope(c.var.admin, actor, scope);
    const onMajor = earlierMajor !== undefined ? { earlierMajor } : {};
    // Independently, so a D1 refusal does not silently skip the R2 mint (and vice versa):
    // a scope declaring both would otherwise report one fault, get half its stores, and
    // need a second run to discover the other.
    const tenantStores = scope.vertical
      ? ((await mintBestEffort('tenant-stores', () =>
          collectTenantStoreHandles({
            host: c.var.host,
            actor,
            slug: scope.vertical as string,
            tenantId,
            patchBindings: options.patchScriptBindings,
            ...onMajor,
          }),
        )) ?? [])
      : [];
    if (scope.vertical) {
      await mintBestEffort('blob-stores', () =>
        collectBlobStoreHandles({
          host: c.var.host,
          actor,
          slug: scope.vertical as string,
          tenantId,
          patchBindings: options.patchScriptBindings,
          ...onMajor,
        }),
      );
    }
    // #1653: WHICH version the hook is about to run as — the version of the deployment
    // `reached` IS, never one read on the side: a serving ref that did not resolve fell back
    // to the bound version's deployment, and it is that version's hook that runs. For the
    // serving script, the pointer is read BEFORE the call, as the sweep reads it, so a
    // promote landing mid-call cannot have its version recorded by a hook that ran as the
    // one before. Best-effort: without it the receipt falls back to the bound version, the
    // pre-#1653 answer, which costs at most one more reconcile.
    const serving =
      reached.via === 'serving-script' && scope.vertical
        ? await c.var.admin.verticalServing(actor, scope.vertical).catch(() => null)
        : null;
    const ranAs = versionReachedAt(reached.via, scope, serving);
    // #2071: the shapes this reconcile tops holders up to, from the reviewed registry of the
    // version it reaches — never anything the vertical's own code names.
    const entityGrants =
      scope.vertical && ranAs ? await reviewedEntityGrants(c.var.admin, actor, scope.vertical, ranAs) : undefined;
    try {
      // #1674: the recorded OFF positions go back after the reconcile, before the receipt.
      const result = await reconcileThenReassert(c.var.admin, actor, { tenantId, scopeId }, (carry) =>
        vertical.reconcileInstance({
          tenantId,
          scopeId,
          entitlements,
          identityLinks,
          connectionGrants,
          connectionKeys,
          ...(entityGrants ? { entityGrants } : {}),
          // #2263: a vertical with no owner of record still seats what its version declares, and
          // answers `owner: null`, which the CLI reports as a lockout NOT repaired.
          ownerless: 'seat',
          ...carry,
          // Handed over exactly as at provision: a store minted HERE has never been migrated
          // by the vertical, so the reconcile must carry it into the same ready-gate — a bound
          // but unmigrated database fails as loudly as an absent one.
          ...(tenantStores.length ? { tenantStores } : {}),
        }),
      );
      // #1172: the reconcile succeeded, so record WHICH version it ran against. Without
      // this the sweep would come back and do it again on the next pass — the console
      // button and the automatic phase have to write the same receipt, or pressing the
      // button means nothing to the thing that watches. Both name it with
      // `versionReachedAt`, from the deployment each actually reached.
      // #2185: with whether it finished the version's retirements, from the deployment's answer.
      if (ranAs) {
        await c.var.admin.markScopeProvisioned(actor, tenantId, scopeId, ranAs, reconcileOutcomeOf(entityGrants, result));
      }
      // The reconcile succeeded; a store that did not mint rides back as a diagnosis
      // (`substrat scope provision` prints it, and `/health` keeps reporting the gap
      // until it closes). Absent when nothing failed, so the response is unchanged for
      // every scope that has no declared store or already has them all.
      return c.json(storeErrors.length ? { ...result, storeError: storeErrors.join('; ') } : result);
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        // Both halves failed. The store fault is usually the CAUSE (an unmigrated or
        // unbound store is exactly what makes a vertical refuse its own reconcile), so
        // it must not be the half that gets dropped.
        const stores = storeErrors.length ? ` (stores: ${storeErrors.join('; ')})` : '';
        // #2540: the vertical's answer about a scope is its tenant's own text. Staff, and a confined
        // caller repairing an install of its own tenant, read it as before.
        if (staffCaller(c) || confinedTenant(c.get('principal')) === tenantId) {
          const answer = `${e.message}${stores}`;
          // Staff are answered the store text too, which the tenant's row must not say: a 5xx the
          // backstop would file is filed here as a pair, the tenant's row with the sentences only.
          const tenantStores = storeSentences.length ? ` (stores: ${storeSentences.join('; ')})` : '';
          if (e.status >= 500 && e.status !== 501 && tenantStores !== stores) {
            const reference = referenceOf(c);
            recordWithheld(
              {
                actor,
                operation: `${c.req.method} ${c.req.routePath}`,
                tenantId,
                scopeId,
                vertical: scope.vertical,
                version: scope.verticalVersionId ?? null,
                status: e.status,
                reference,
              },
              answer,
              `${e.message}${tenantStores}`,
              e,
            );
            c.set('failureRecorded', true);
            return refuseStatus(c, failedWith(c, e), answer, { reference });
          }
          return refuseStatus(c, failedWith(c, e), answer);
        }
        // A builder repairing another tenant's install of its vertical reads the status, the store
        // sentences and a reference; what that deployment answered is staff's.
        const sentence = (reference: string) => `the reconcile of this scope failed (${e.status})${stores} (reference ${reference})`;
        if (e.status < 500) {
          // A refusal, which the 5xx backstop leaves unrecorded for staff too: logged, no row.
          const reference = referenceOf(c);
          console.warn('control-plane.withheld', {
            method: c.req.method,
            path: c.req.path,
            reference,
            operation: 'scope.provision.reconcile',
            tenantId,
            scopeId,
            status: e.status,
            detail: e.message,
          });
          return refuseStatus(c, e.status, sentence(reference), { reference });
        }
        const withheld = withheldFailure(
          c,
          {
            operation: 'scope.provision.reconcile',
            tenantId,
            scopeId,
            vertical: scope.vertical,
            version: scope.verticalVersionId ?? null,
            status: e.status,
            message: e.message,
          },
          e,
          sentence,
        );
        c.set('failureRecorded', true);
        return refuseStatus(c, e.status, sentence(withheld.reference), withheld);
      }
      throw e;
    }
  });

  // #1239: facets over one scope's outbox — narrow, group, count. Delegated like
  // the history read below: through the vertical that holds the data when one
  // resolves, the co-located host otherwise.
  app.get('/tenants/:tenantId/scopes/:scopeId/facets', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = eventFacetInput.parse({
      groupBy:
        c.req.query('field') !== undefined
          ? { kind: 'payload', field: c.req.query('field') }
          : { kind: c.req.query('groupBy') },
      type: c.req.query('type') ?? undefined,
      since: c.req.query('since') ?? undefined,
      until: c.req.query('until') ?? undefined,
      limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
    });
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'facetEvents', input,
        {
          // #1762: only the vertical's answer needs the guard. The co-located read runs
          // this platform's own kernel, which withholds by construction.
          viaVertical: async (v) => withholdIfPredatesRule(input, await v.facetEvents(scopeId, input)),
          colocated: () => c.var.admin.facetEvents(c.get('actor'), tenantId, scopeId, input),
        },
        // The buckets RETURNED, not `total`: the row says how much this read handed
        // back, and a capped facet hands back fewer than it counted.
        (r) => r.buckets.length,
      ),
    );
  });

  /**
   * Serve a scope read from whichever side holds the data, and leave ONE K-24 row
   * either way (#1357).
   *
   * Every scope-addressed read runs the same ladder — resolve the scope record, ask the
   * vertical when one resolves, the co-located host otherwise — and only the second
   * branch reaches `HostAdmin`, where `recordAccess` lives. So on the production path,
   * which is every hosted vertical, the access log held a `getScopeRecord` entry and
   * nothing saying what was read: a summary page, a table walk and one record's history
   * were indistinguishable, and the history page is the one carrying payloads.
   *
   * `count` exists because the row records how much came back and every answer counts
   * differently — a page has `entries`, a facet has `buckets`, a chain has its own
   * length. Handing each site its own counter keeps that honest rather than logging a
   * zero everywhere the shape is not a list.
   *
   * The record is written AFTER the read succeeds and is not caught: a failed write
   * fails the request. That is the co-located branch's existing trade, where
   * `recordAccess` is awaited inside the read — and returning rows whose disclosure went
   * unrecorded is the thing K-24 exists to prevent.
   *
   * `input` is the ROUTE's input, and what the row carries is `delegatedReadParams`'s
   * projection of it — never the input itself. The co-located branch logs a chosen
   * subset per method (the entity, not the page; the event, not the walk's depth), and
   * a row that carried the whole input on this branch alone would tell an auditor which
   * branch served the request. The projection lives in contracts so it is one
   * definition; the test drives every method both ways and compares the rows.
   */
  async function delegatedRead<M extends DelegatedReadMethod, T>(
    c: ReqCtx,
    tenantId: TenantId,
    scopeId: ScopeId,
    scope: { tenantId?: TenantId; vertical: string | null; verticalVersionId: string | null; servingRef?: string | null },
    method: M,
    input: DelegatedReadInput[M],
    run: { viaVertical: (v: VerticalClient) => Promise<T>; colocated: () => Promise<T> },
    count: (answer: T) => number,
  ): Promise<T> {
    const vertical = await verticalForScope(c, scope);
    // The co-located branch already records inside the read — adding a row here would
    // log it twice, which is a different kind of dishonest log.
    if (!vertical) return run.colocated();
    const answer = await run.viaVertical(vertical);
    await c.var.admin.recordDelegatedRead(c.get('actor'), {
      method,
      tenantId,
      scopeId,
      // The answer rides along for the one method whose row describes it (a facet's
      // withheld counts, #1762); every other projection ignores it.
      params: delegatedReadParams[method](input, answer as never),
      resultCount: count(answer),
    });
    return answer;
  }

  // #1237: one event's causal chain, walked backwards. Delegated exactly like the
  // history read below — through the vertical holding the scope's data when one
  // resolves, the co-located host otherwise.
  app.get('/tenants/:tenantId/scopes/:scopeId/cause', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = eventCauseInput.parse({
      eventId: c.req.query('eventId'),
      maxDepth: c.req.query('maxDepth') ? Number(c.req.query('maxDepth')) : undefined,
    });
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'eventCause', input,
        {
          viaVertical: (v) => v.eventCause(scopeId, input),
          colocated: () => c.var.admin.eventCause(c.get('actor'), tenantId, scopeId, input),
        },
        (r) => r.chain.length,
      ),
    );
  });

  // #1237 forward: what one event set off. Delegated like its backwards twin.
  app.get('/tenants/:tenantId/scopes/:scopeId/effects', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = eventEffectsInput.parse({
      eventId: c.req.query('eventId'),
      maxNodes: c.req.query('maxNodes') ? Number(c.req.query('maxNodes')) : undefined,
    });
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'eventEffects', input,
        {
          viaVertical: (v) => v.eventEffects(scopeId, input),
          colocated: () => c.var.admin.eventEffects(c.get('actor'), tenantId, scopeId, input),
        },
        (r) => r.count,
      ),
    );
  });

  // #1237: everything one call emitted — the siblings neither walk reaches. Delegated
  // like the two walks, and logged against the call id rather than its page size.
  app.get('/tenants/:tenantId/scopes/:scopeId/invocation', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = invocationEventsInput.parse({
      invocationId: c.req.query('invocationId'),
      limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
    });
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'invocationEvents', input,
        {
          viaVertical: (v) => v.invocationEvents(scopeId, input),
          colocated: () => c.var.admin.invocationEvents(c.get('actor'), tenantId, scopeId, input),
        },
        (r) => r.events.length,
      ),
    );
  });

  // #1525: every delivery in the scope that gave up — the list the walks can only reach
  // one event at a time. Delegated like them; the row names no subject, so it logs none.
  app.get('/tenants/:tenantId/scopes/:scopeId/dead-letters', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = deadLettersInput.parse({
      limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
      cursor: c.req.query('cursor') ?? undefined,
    });
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'deadLetters', input,
        {
          viaVertical: (v) => v.deadLetters(scopeId, input),
          colocated: () => c.var.admin.deadLetters(c.get('actor'), tenantId, scopeId, input),
        },
        (r) => r.entries.length,
      ),
    );
  });

  // #1744: one entity's declared lifecycle replayed over the scope's outbox — the process
  // map's data. POST, because the declaration travels in the body; delegated like every
  // outbox read, and logged with the entity and window only (`delegatedReadParams`).
  app.post('/tenants/:tenantId/scopes/:scopeId/lifecycle-flow', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = lifecycleFlowInput.parse(await c.req.json());
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'lifecycleFlow', input,
        {
          viaVertical: (v) => v.lifecycleFlow(scopeId, input),
          colocated: () => c.var.admin.lifecycleFlow(c.get('actor'), tenantId, scopeId, input),
        },
        (r) => r.observation.events,
      ),
    );
  });

  // #1750: calls per (entity, operation) per bucket over the scope's outbox — Pulse's
  // business volumes. POST, because the pairs travel in the body; delegated like every
  // outbox read, and logged with the window and the entity types only.
  app.post('/tenants/:tenantId/scopes/:scopeId/operation-series', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = operationSeriesInput.parse(await c.req.json());
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'operationSeries', input,
        {
          viaVertical: (v) => v.operationSeries(scopeId, input),
          colocated: () => c.var.admin.operationSeries(c.get('actor'), tenantId, scopeId, input),
        },
        operationSeriesCount,
      ),
    );
  });

  // #1235: one record's event history — the per-entity pivot of the audit spine.
  // Delegated exactly like the table reads: through the vertical that holds the
  // scope's data when one resolves, the co-located host otherwise.
  app.get('/tenants/:tenantId/scopes/:scopeId/history', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = entityHistoryInput.parse({
      entityType: c.req.query('entityType'),
      entityId: c.req.query('entityId'),
      limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
      cursor: c.req.query('cursor') ?? undefined,
    });
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'entityHistory', input,
        {
          viaVertical: (v) => v.entityHistory(scopeId, input),
          colocated: () => c.var.admin.entityHistory(c.get('actor'), tenantId, scopeId, input),
        },
        (r) => r.entries.length,
      ),
    );
  });

  app.get('/tenants/:tenantId/scopes/:scopeId/tables/:table', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = readScopeTableInput.parse({
      table: c.req.param('table'),
      limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
      offset: c.req.query('offset') ? Number(c.req.query('offset')) : undefined,
    });
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'readScopeTable', input,
        {
          viaVertical: (v) => v.readScopeTable(scopeId, input),
          colocated: () => c.var.admin.readScopeTable(c.get('actor'), tenantId, scopeId, input),
        },
        (r) => r.rows.length,
      ),
    );
  });

  // The SQL console (#219): one read-only statement, POSTed because SQL does not
  // belong in a URL. Same delegation as the table reads; the gate's refusal maps to
  // 400 (errors.ts), and a vertical that cannot answer safely (auth-server, whose
  // DO redacts secret columns on table reads — arbitrary SQL would walk around the
  // redaction) refuses via its own 501, relayed verbatim.
  app.post('/tenants/:tenantId/scopes/:scopeId/query', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = queryScopeInput.parse(await c.req.json());
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        // The SQL is the argument the co-located branch logs, so it is the argument
        // here — an audit row for the read-only console that did not carry the
        // statement would answer "someone queried" and nothing a reader needs.
        c, tenantId, scopeId, scope, 'queryScope', input,
        {
          viaVertical: (v) => v.queryScope(scopeId, input),
          colocated: () => c.var.admin.queryScope(c.get('actor'), tenantId, scopeId, input),
        },
        (r) => r.rows.length,
      ),
    );
  });

  // The K-35 denial log (#867) — the third of the platform's three logs and the last to
  // get a reader. `/admin-log` holds staff mutations and the K-24 access log staff
  // reads; these are the refusals, and they live in the SCOPE's database rather than the
  // directory because a denial rolls its own operation back. Same delegation ladder as
  // the table reads: a hosted scope is asked through its vertical, a co-located one
  // locally. Builders read only their own tenant — a foreign one is hidden as 404 (K-3),
  // matching every other scope-addressed read here.
  //
  // Two routes, not one with a flag. The bucketed view returns a different shape, and it
  // is the one an operator opens first — "who has been probing for access they don't
  // hold" is a question about counts.
  app.get('/tenants/:tenantId/scopes/:scopeId/denials', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const principal = c.get('principal');
    if (outsideTenant(principal, tenantId)) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const filter = denialLogQuery.parse(c.req.query());
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'listDenials', filter,
        {
          viaVertical: (v) => v.listDenials(scopeId, filter),
          colocated: () => c.var.admin.listDenials(c.get('actor'), tenantId, scopeId, filter),
        },
        (r) => r.length,
      ),
    );
  });

  app.get('/tenants/:tenantId/scopes/:scopeId/denials/summary', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const principal = c.get('principal');
    if (outsideTenant(principal, tenantId)) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const filter = denialLogQuery.parse(c.req.query());
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'summarizeDenials', filter,
        {
          viaVertical: (v) => v.summarizeDenials(scopeId, filter),
          colocated: () => c.var.admin.summarizeDenials(c.get('actor'), tenantId, scopeId, filter),
        },
        (r) => r.buckets.length,
      ),
    );
  });

  // The operator's read of a scope's capabilities (#1686). **Staff and the platform service
  // token ONLY**, and unlike the denial log a builder does NOT read its own tenant's: a row
  // names the vertical's end users, not the builder's. BUILDER_ROUTES and the tenant pin
  // already default-deny it; the handler refuses by `confinedTenant` as well, so the refusal
  // does not rest on which list the route is absent from. Delegated like the denial log.
  app.get('/tenants/:tenantId/scopes/:scopeId/capabilities', async (c) => {
    if (confinedTenant(c.get('principal')) !== null) {
      return refuse(c, 'forbidden', 'forbidden: the capability directory is staff-only');
    }
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const filter = capabilityFilterQuery.parse(c.req.query());
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(
      await delegatedRead(
        c, tenantId, scopeId, scope, 'listCapabilities', filter,
        {
          viaVertical: (v) => v.listCapabilities(scopeId, filter),
          colocated: () => c.var.admin.listCapabilities(c.get('actor'), tenantId, scopeId, filter),
        },
        (r) => r.entries.length,
      ),
    );
  });

  // The operator's revoke of one capability (#1686): the lever for a leaked link, beside the
  // read above and gated the same way, in the handler as well as by the builder default-deny.
  // `HostAdmin.revokeCapability` reaches the deployment serving a hosted scope (its
  // `capabilityDelegation`) and audits it on this side, intent then outcome; the record names the
  // actor as its revoker. Idempotent: revoking a revoked capability answers 204 again. A capability
  // the scope does not hold is 404; a deployment built before the far end answers 501 "redeploy".
  app.post('/tenants/:tenantId/scopes/:scopeId/capabilities/:capabilityId/revoke', async (c) => {
    if (confinedTenant(c.get('principal')) !== null) {
      return refuse(c, 'forbidden', 'forbidden: revoking a capability is staff-only');
    }
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const capability = capabilityIdSchema.parse(c.req.param('capabilityId'));
    // An unknown scope, another tenant's included, is the verb's own `not_found`: a 404.
    await c.var.admin.revokeCapability(c.get('actor'), tenantId, scopeId, capability);
    return c.body(null, 204);
  });

  // #3365: re-drive a delivery that gave up — a connector intent the drain settled `failed` (at the
  // attempt ceiling, or refused for a cause since fixed), or an executor delivery that is
  // dead-lettered (exhausted, or journaled when a full intent journal still counted as an attempt).
  // Staff-only, like the capability revoke above. The scope's own deployment moves the row — only a
  // dead one, so a second press moves nothing — and the admin log keeps who asked and whether it
  // moved. A moved delivery is routed and the scope's drain asked for at once, so it runs in seconds.
  app.post('/tenants/:tenantId/scopes/:scopeId/redrive', async (c) => {
    if (confinedTenant(c.get('principal')) !== null) {
      return refuse(c, 'forbidden', 'forbidden: re-driving a delivery is staff-only');
    }
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = deliveryRedriveInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) {
      return refuse(c, 'validation_failed', 'name a failed connector intent ({ intentId }) or a dead-lettered executor delivery ({ eventId, executorId })');
    }
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const vertical = await verticalForScope(c, scope);
    if (!vertical) return refuseStatus(c, 501, await diagnoseUnboundScope(c.var.admin, c.get('actor'), scope));
    const named = input.data;
    let moved: boolean;
    try {
      if ('intentId' in named) {
        const id = platformRequestIdSchema.safeParse(named.intentId);
        if (!id.success) return refuse(c, 'validation_failed', 'intentId is not an intent id');
        ({ moved } = await vertical.retryPlatformRequest(tenantId, scopeId, id.data));
      } else {
        ({ moved } = await vertical.retryExecutorDelivery(tenantId, scopeId, named.eventId, named.executorId));
        // Due again: routed now, so the drain below finds it as an intent.
        if (moved) await vertical.routeDueDeliveries(tenantId, scopeId).catch(() => null);
      }
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
    await c.var.admin.recordDeliveryRedrive(c.get('actor'), { tenantId, scopeId, ...named, moved });
    if (moved && options.onDeliveryRedriven) afterResponse(c, options.onDeliveryRedriven({ tenantId, scopeId }));
    return c.json({ moved });
  });

  // #3639 (D-83): the environment whose broker a view through `scope` reads: a named environment's,
  // through a preview of the app whose slug names that environment, else production's (undefined),
  // as before. The directory's record decides (`listEnvironments`), never the slug alone, so a plain
  // preview that happens to share the shape reads what it read before. It does not ask whether the
  // scope is live: an archived environment's preview keeps its broker and its dead letters, and its
  // `scopeIds` leaves it out, so that would read production's for it.
  const brokerEnvironmentOf = async (admin: HostAdmin, actor: PlatformActorId, scope: Scope): Promise<string | undefined> => {
    if (isPrimaryScope(scope) || scope.kind !== 'preview' || !scope.vertical) return undefined;
    const name = environmentOfPreviewSlug(scope.vertical, scope.slug);
    if (name === null) return undefined;
    const envs = await admin.listEnvironments(actor, scope.tenantId, scope.vertical);
    return envs.some((e) => !e.production && e.name === name) ? name : undefined;
  };

  // #3474 (K-74): the app's delivery-broker dead letter, through one of its instances. The broker is
  // one per (tenant, app, environment) in the app's own deployment, so the instance names which
  // deployment to ask, its environment which broker (#3639), and every entry names its own scope. WHO SEES CONTENT IS DECIDED HERE, not by the caller: the
  // tenant's own credential (the dashboard, which checks its dead-letter permission first) is given
  // the message and the receiver's error text; staff are given neither, the deployment is asked
  // without them, and `deadLetterView` strips them again from whatever it answered. An erased
  // subject's content was already redacted in the broker (#3484). The read leaves an access row.
  app.get('/tenants/:tenantId/scopes/:scopeId/broker/dead-letters', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const query = brokerDeadLettersQuery.safeParse(c.req.query());
    if (!query.success) return refuse(c, 'validation_failed', 'the query takes `receiver` and `limit` (1 to 200) only');
    const principal = c.get('principal');
    const content = principal.kind === 'tenant' && principal.tenantId === tenantId;
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const vertical = await verticalForScope(c, scope);
    if (!vertical) return refuseStatus(c, 501, await diagnoseUnboundScope(c.var.admin, c.get('actor'), scope));
    const environment = await brokerEnvironmentOf(c.var.admin, c.get('actor'), scope);
    let answer: unknown;
    try {
      answer = await vertical.brokerDeadLetters(tenantId, query.data, content, environment);
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
    if (answer === null) return refuse(c, 'not_found', 'this app runs no delivery broker yet (K-74), so nothing of it is in dead letter');
    const page = deadLetterView(answer, content, environment ?? PRODUCTION_ENVIRONMENT);
    await c.var.admin.recordDelegatedRead(c.get('actor'), {
      method: 'brokerDeadLetters',
      tenantId,
      scopeId,
      params: { content, ...(environment ? { environment } : {}), ...(query.data.receiver ? { receiver: query.data.receiver } : {}) },
      resultCount: page.entries.length,
    });
    return c.json(page);
  });

  // #3474: resend a broker dead letter (due again, its attempts afresh) or discard it (its lane moves
  // on). The tenant's own credential and staff alike; the admin log keeps who asked, what was named and
  // how many deliveries moved, written after the broker's move whether or not one did.
  for (const verb of ['resend', 'discard'] as const) {
    app.post(`/tenants/:tenantId/scopes/:scopeId/broker/dead-letters/${verb}`, async (c) => {
      const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
      const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
      const target = brokerDeadLetterTarget.safeParse(await c.req.json().catch(() => null));
      if (!target.success) return refuse(c, 'validation_failed', `name the dead letter to ${verb}: { messageId, receiver? }`);
      const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
      if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
      const vertical = await verticalForScope(c, scope);
      if (!vertical) return refuseStatus(c, 501, await diagnoseUnboundScope(c.var.admin, c.get('actor'), scope));
      const environment = await brokerEnvironmentOf(c.var.admin, c.get('actor'), scope);
      let answer;
      try {
        answer = await vertical.moveBrokerDeadLetter(tenantId, verb, target.data, environment);
      } catch (e) {
        if (e instanceof ControlPlaneError) return relayRefusal(c, e);
        throw e;
      }
      if (answer === null) return refuse(c, 'not_found', 'this app runs no delivery broker yet (K-74); nothing was moved');
      await c.var.admin.recordBrokerDeadLetter(c.get('actor'), {
        action: verb,
        tenantId,
        scopeId,
        ...(environment ? { environment } : {}),
        ...target.data,
        moved: answer.moved,
      });
      return c.json(answer);
    });
  }

  // The owner seat (#925). Both reads go to the VERTICAL — the seat lives in its identity
  // directory, in its deployment — after the same K-3 cross-check every scope-addressed read
  // here makes. A co-located scope (contract-test host, self-host running no vertical code)
  // has no seat to ask about, so that is a 501 with the diagnosis rather than a fabricated
  // "claimed". The claim route additionally needs the instance's public origin, which the
  // platform — owner of the hostname directory — supplies rather than trusting a body: the
  // scope's canonical `app` hostname, or the first active one bound to it.
  app.get('/tenants/:tenantId/scopes/:scopeId/owner-seat', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const principal = c.get('principal');
    if (outsideTenant(principal, tenantId)) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const vertical = await verticalForScope(c, scope);
    if (!vertical) return refuseStatus(c, 501, await diagnoseUnboundScope(c.var.admin, c.get('actor'), scope));
    try {
      return c.json(await vertical.ownerSeat(tenantId, scopeId));
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
  });

  /**
   * The address a link into an instance opens on: the scope's canonical `app` hostname,
   * preferring one the platform has activated but not requiring it — a platform hostname is
   * bound `pending` and activated a step later, and that step can fail while the app is fully
   * reachable (#294). `failed` is the one state that never routes, so only it is skipped. The
   * platform owns the hostname directory, so the origin is never taken from a body.
   */
  const instanceOrigin = async (admin: HostAdmin, actor: PlatformActorId, scopeId: ScopeId): Promise<string | null> => {
    const bound = (await admin.listHostnames(actor, { scopeId })).filter((h) => h.status !== 'failed');
    const pick = (hs: typeof bound) =>
      hs.find((h) => h.surface === 'app' && h.canonical) ?? hs.find((h) => h.surface === 'app') ?? hs[0];
    const host = pick(bound.filter((h) => h.status === 'active')) ?? pick(bound);
    return host ? `https://${host.hostname}` : null;
  };

  app.post('/tenants/:tenantId/scopes/:scopeId/owner-claim', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const principal = c.get('principal');
    if (outsideTenant(principal, tenantId)) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const vertical = await verticalForScope(c, scope);
    if (!vertical) return refuseStatus(c, 501, await diagnoseUnboundScope(c.var.admin, actor, scope));
    const origin = await instanceOrigin(c.var.admin, actor, scopeId);
    if (!origin) {
      return refuse(c, 'conflict', `scope ${scopeId} has no hostname bound — a claim link needs an address to open on`);
    }
    try {
      return c.json(await vertical.mintOwnerClaim({ tenantId, scopeId, origin, actor }), 201);
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
  });

  // An installed vertical's MEMBERS (#1150) — the dashboard's Members section. The roster and
  // every change live in the VERTICAL (its scope's role tuples, its identity directory), so each
  // route makes the same K-3 cross-check as the owner seat and then asks the deployment that
  // holds the scope. One scope per call: no walk across scopes (#1581).
  //
  // **Who is acting is the credential's person, and only that.** Every change is bounded in the
  // vertical by the K-21 set comparison at the vertical's scope, asked about a principal — and
  // the one principal this plane can vouch for is the `onBehalfOf` the dashboard's tenant token
  // carries (#977), which only the staff mint writes. A builder session, a staff token or a
  // tenant token minted for nobody names no person, so the writes refuse it rather than
  // borrowing an authority it does not have. Being a tenant (dashboard) admin confers nothing in
  // the vertical's scope: what the person holds THERE is what bounds them.
  //
  // Every change is audited intent-first then outcome (`manageScopeMember`), like the hand-over.
  const memberPerson = (p: Principal): PrincipalId | null =>
    p.kind === 'tenant' && p.onBehalfOf ? p.onBehalfOf.principal : null;

  /** The scope, its vertical and the acting person, or the answer that refuses the request. */
  const memberTarget = async (c: Context<{ Variables: Vars }>) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const principal = c.get('principal');
    const actor = c.get('actor');
    // K-3: another tenant's pair, or no such scope, reads the same — absent.
    const scope = outsideTenant(principal, tenantId) ? null : await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return { refusal: refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`) } as const;
    const vertical = await verticalForScope(c, scope);
    if (!vertical) return { refusal: refuseStatus(c, 501, await diagnoseUnboundScope(c.var.admin, actor, scope)) } as const;
    return { tenantId, scopeId, actor, vertical, person: memberPerson(principal) } as const;
  };

  /**
   * Answer for one `auditedChange` (#2064). A refusal or failure answers with the vertical's own
   * status (a non-`ControlPlaneError` throw is rethrown). A change that went through answers
   * `ok`, with its `operationId`, whether or not its outcome row could be written. When it could
   * not, the answer also carries `auditWarning`, which says so. That is a success on purpose:
   * the change happened, so no client should read a retryable error and make it twice (a second
   * invite, a second hand-over). The missing row is logged, and the scheduled settle closes it.
   */
  const auditedAnswer = <T,>(
    c: Context<{ Variables: Vars }>,
    done: AuditedChange<T>,
    what: string,
    ok: (result: T, audit: { operationId: string; auditWarning?: string }) => Response,
  ): Response => {
    const { operationId } = done;
    if ('error' in done) {
      if (done.error instanceof ControlPlaneError) {
        return relayRefusal(c, done.error, { operationId });
      }
      throw done.error;
    }
    if ('unrecorded' in done) {
      return ok(done.result, {
        operationId,
        auditWarning: auditWarningOf(what, done.unrecorded),
      });
    }
    return ok(done.result, { operationId });
  };

  /** Run one audited member change: intent, the vertical's call, then the outcome row. */
  const auditedMemberChange = <T,>(
    c: Context<{ Variables: Vars }>,
    entry: Omit<MemberChangeAudit, 'phase' | 'operationId' | 'error'>,
    run: () => Promise<T>,
    applied: (result: T) => Partial<MemberChangeAudit>,
  ): Promise<AuditedChange<T>> => {
    const actor = c.get('actor');
    const operationId = ulid();
    return auditedChange({
      flow: 'member-change',
      operationId,
      run,
      // A 4xx is the vertical's refusal: nothing was written there.
      refused: (e) => e instanceof ControlPlaneError && e.status < 500,
      record: (row) =>
        c.var.admin.recordMemberChange(actor, {
          ...entry,
          operationId,
          ...(row.phase === 'applied' ? { phase: 'applied', ...applied(row.result) } : row),
        }),
    });
  };

  const NO_PERSON = 'a member change needs the signed-in person it is made for — this credential names nobody';

  app.get('/tenants/:tenantId/scopes/:scopeId/members', async (c) => {
    const target = await memberTarget(c);
    if ('refusal' in target) return target.refusal;
    try {
      return c.json(await target.vertical.listMembers(target.tenantId, target.scopeId));
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
  });

  app.post('/tenants/:tenantId/scopes/:scopeId/members', async (c) => {
    const target = await memberTarget(c);
    if ('refusal' in target) return target.refusal;
    if (!target.person) return refuse(c, 'forbidden', NO_PERSON);
    const body = memberInviteInput.parse(await c.req.json());
    const origin = await instanceOrigin(c.var.admin, target.actor, target.scopeId);
    if (!origin) {
      return refuse(c, 'conflict', `scope ${target.scopeId} has no hostname bound — an invite link needs an address to open on`);
    }
    const { tenantId, scopeId, person } = target;
    const done = await auditedMemberChange(
      c,
      { tenantId, scopeId, change: 'invite', caller: person, roleKey: body.roleKey },
      () => target.vertical.inviteMember({ tenantId, scopeId, caller: person, origin, roleKey: body.roleKey, email: body.email ?? null }),
      (link) => ({ principal: link.principal }),
    );
    return auditedAnswer(c, done, 'the invite', (link, audit) => c.json({ ...link, ...audit }, 201));
  });

  app.post('/tenants/:tenantId/scopes/:scopeId/members/:principal/role', async (c) => {
    const target = await memberTarget(c);
    if ('refusal' in target) return target.refusal;
    if (!target.person) return refuse(c, 'forbidden', NO_PERSON);
    const member = principalIdSchema.parse(c.req.param('principal'));
    const body = memberRoleInput.parse(await c.req.json());
    const { tenantId, scopeId, person } = target;
    const done = await auditedMemberChange(
      c,
      { tenantId, scopeId, change: 'role', caller: person, principal: member, from: body.from, to: body.to },
      () => target.vertical.changeMemberRole({ tenantId, scopeId, caller: person, principal: member, from: body.from, to: body.to }),
      () => ({}),
    );
    return auditedAnswer(c, done, 'the role change', (_, audit) => c.json({ principal: member, from: body.from, to: body.to, ...audit }));
  });

  app.post('/tenants/:tenantId/scopes/:scopeId/members/:principal/remove', async (c) => {
    const target = await memberTarget(c);
    if ('refusal' in target) return target.refusal;
    if (!target.person) return refuse(c, 'forbidden', NO_PERSON);
    const member = principalIdSchema.parse(c.req.param('principal'));
    const { tenantId, scopeId, person } = target;
    const done = await auditedMemberChange(
      c,
      { tenantId, scopeId, change: 'remove', caller: person, principal: member },
      () => target.vertical.removeMember({ tenantId, scopeId, caller: person, principal: member }),
      (removal) => ({ revoked: removal.revoked }),
    );
    return auditedAnswer(c, done, 'the removal', (removal, audit) => c.json({ ...removal, ...audit }));
  });

  // The owner HAND-OVER (#1665). The move runs in the VERTICAL, behind `/internal/owner-transfer`
  // (vertical-host says in what order and why). This route decides who may ask, and audits every
  // attempt: an `intent` row before the vertical is reached, so a row the log cannot take means
  // nothing moves, then `applied`, `refused` (its 409: nothing written) or `failed` (it may have
  // stopped part-way; the same request completes it).
  //
  // **Staff and the platform service token ONLY.** Builders are refused by BUILDER_ROUTES
  // (default-deny). A tenant-scoped credential passes this path's `/tenants/<pin>` confinement,
  // so the handler refuses it by `confinedTenant`. The owner is a person inside the vertical,
  // and a team credential cannot show it is that person asking.
  app.post('/tenants/:tenantId/scopes/:scopeId/owner-transfer', async (c) => {
    if (confinedTenant(c.get('principal')) !== null) {
      return refuse(c, 'forbidden', 'forbidden: an owner hand-over is staff-only');
    }
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const body = ownerTransferInput.parse(await c.req.json());
    const actor = c.get('actor');
    // K-3 first, so a scope of another tenant reads as absent before anything is reached.
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const vertical = await verticalForScope(c, scope);
    if (!vertical) return refuseStatus(c, 501, await diagnoseUnboundScope(c.var.admin, actor, scope));
    const operationId = ulid();
    // An abandon (`abandon: true`) is audited the same way, every row marked, so the log tells
    // a hand-over closed without finishing from one that finished.
    const base = { tenantId, scopeId, operationId, from: body.from, to: body.to, ...(body.abandon ? { abandon: true as const } : {}) };
    const done = await auditedChange({
      flow: 'owner-transfer',
      operationId,
      run: () => vertical.transferOwner({ tenantId, scopeId, ...body }),
      // Only the vertical's 409 is a refusal: anything else may have stopped part-way.
      refused: (e) => e instanceof ControlPlaneError && e.status === 409,
      record: (row) =>
        c.var.admin.recordOwnerTransfer(
          actor,
          row.phase === 'applied'
            ? { ...base, phase: 'applied', outcome: row.result.outcome, fromRevoked: row.result.fromRevoked }
            : { ...base, ...row },
        ),
    });
    // A missing outcome row is said in `auditWarning` on a success, so nobody retries a hand-over
    // believing it failed, under the operation whose intent row stands alone.
    return auditedAnswer(c, done, 'the hand-over', (moved, audit) => c.json({ ...audit, ...moved }));
  });

  // Deliver per-instance CONFIG to the scope's own storage (vertical-auth-detach.md
  // §2.2) — the missing "delivery" step behind the dashboard's Env tab. Same K-3
  // addressing + bound-version resolution as introspection: the scope's DO lives in the
  // deployment of its BOUND version, so that is where its config must land. A scope with
  // no reachable vertical deployment (co-located/contract-test hosts run no vertical
  // code) has nowhere to deliver to — 501, so the caller can tell "authored but not
  // delivered" from "failed". The vertical's own status (e.g. its 501 for no live-config
  // support) propagates rather than collapsing to a 500.
  app.post('/tenants/:tenantId/scopes/:scopeId/configure', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const input = configureInstanceBody.parse(await c.req.json());
    // #3177: an issuer applies what it is handed, so a key only the platform writes needs a
    // credential minted to write it. The refusal names the prefix, never the value.
    const p = c.get('principal');
    if (options.requireIssuerConfigClaim && p.kind === 'tenant' && !p.issuerConfig) {
      const held = input.entries.map((e) => issuerOnlyConfigKeyOf(e.key)).find((k) => k !== undefined);
      if (held) return refuse(c, 'forbidden', `forbidden: '${held}' is issuer-only config, and this credential may not deliver it`);
    }
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const vertical = await verticalForScope(c, scope);
    if (!vertical) {
      return refuseStatus(c, 501, await diagnoseUnboundScope(c.var.admin, c.get('actor'), scope));
    }
    try {
      await vertical.configureInstance({ tenantId, scopeId, entries: input.entries });
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e);
      }
      throw e;
    }
    return c.json({ applied: input.entries.length });
  });

  // The four lifecycle transitions, one route each — mirroring the four audited
  // actions rather than collapsing into a PATCH that would accept a target
  // status the transition graph forbids. The graph is enforced below the seam;
  // an illegal transition surfaces as a 409.
  const transitions = {
    activate: (admin: HostAdmin, a: PlatformActorId, t: TenantId, s: ScopeId) => admin.activateScope(a, t, s),
    suspend: (admin: HostAdmin, a: PlatformActorId, t: TenantId, s: ScopeId) => admin.suspendScope(a, t, s),
    unsuspend: (admin: HostAdmin, a: PlatformActorId, t: TenantId, s: ScopeId) => admin.unsuspendScope(a, t, s),
    archive: (admin: HostAdmin, a: PlatformActorId, t: TenantId, s: ScopeId) => admin.archiveScope(a, t, s),
    unarchive: (admin: HostAdmin, a: PlatformActorId, t: TenantId, s: ScopeId) => admin.unarchiveScope(a, t, s),
  } as const;

  /** #2005: the transitions that bring a scope (back) to life — each marks a copy first. */
  const REACTIVATIONS: ReadonlySet<string> = new Set(['activate', 'unsuspend', 'unarchive']);
  for (const [action, run] of Object.entries(transitions)) {
    app.post(`/tenants/:tenantId/scopes/:scopeId/${action}`, async (c) => {
      const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
      const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
      // #2005: a copy made before the copy marker existed holds none, and a CP-less host that
      // finds none runs its effects. So a copy is marked BEFORE it comes back to life, and a
      // hosted copy whose marker cannot be written is refused here rather than reactivated.
      if (REACTIVATIONS.has(action)) {
        const rec = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
        if (rec && !isPrimaryScope(rec)) {
          // ANY failed marker write keeps the scope parked: a 503 that says what to do, and an
          // ops-failure row, whether the step reported it (no deployment resolves) or the vertical
          // refused (an older one has no /internal/mark-copy and answers 404). Passing a 404 or
          // a vertical's error through would read as "no such scope" and leave no trace.
          let failure: { error: string; cause: unknown } | undefined;
          try {
            const step = await markScopeIfCopy(c, rec);
            if ('fail' in step) failure = { error: step.fail.error, cause: NO_CAUSE };
          } catch (e) {
            failure = { error: e instanceof Error ? e.message : String(e), cause: e };
          }
          if (failure) {
            const error =
              `${action} refused: this copy could not be marked as one (${failure.error}); ` +
              'redeploy the vertical so it can mark it, then retry — the scope stays as it was';
            recordFailure(
              {
                actor: c.get('actor'),
                operation: `scope.${action}`,
                stage: 'mark-copy',
                tenantId,
                scopeId,
                vertical: rec.vertical,
                version: rec.verticalVersionId,
                status: 503,
                message: error,
              },
              failure.cause,
            );
            c.set('failureRecorded', true);
            return refuse(c, 'unavailable', error);
          }
        }
      }
      await run(c.var.admin, c.get('actor'), tenantId, scopeId);
      return c.json(await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId));
    });
  }

  // -- snapshots (preview-and-snapshots.md §3/§9) -----------------------------
  // The DATA half of a snapshot runs inside the vertical's own deployment (the
  // scope's bytes never cross the boundary — the §9 property the trust line rests
  // on); the DIRECTORY half — provenance row, activation, version bind — runs here.
  // With no vertical client resolved (co-located host, tests, self-host) the host's
  // in-process snapshotScope does both halves against its own SCOPE namespace.
  /**
   * The script a slug-resolved scope lives in, by the hosted resolver's rule: the vertical's
   * stable serving script, else its prod channel's version script (control-plane worker
   * `resolveVerticalFor`). Null unless the platform can also reach that script by ref.
   */
  const slugRefOf = async (c: ReqCtx, slug: string): Promise<string | null> => {
    const actor = c.get('actor');
    const serving = await c.var.admin.verticalServing(actor, slug).catch(() => null);
    let ref = serving?.ref ?? null;
    if (!ref) {
      const prod = (await c.var.admin.listChannels(actor, slug).catch(() => [])).find((ch) => ch.channel === 'prod');
      ref = prod ? ((await c.var.admin.getVersion(actor, prod.versionId, slug))?.deploymentRef ?? null) : null;
    }
    return ref && (await options.resolveVerticalRef?.(ref)) ? ref : null;
  };

  const orchestratedSnapshot = async (
    c: ReqCtx,
    tenantId: TenantId,
    scope: Scope,
    opts: { kind?: string; expiresAt?: string },
    resolvedDeployment?: ScopeDeployment,
    /**
     * D-69 (#2854): where a store move past one request's budget goes on. Without it such a move
     * refuses (409). With it the fork stays `provisioning`, its stores staged by the job, and this
     * answers `{ snapId, job }` with nothing activated, bound or confirmed (`finishSnapshotJob`).
     */
    handOff?: StoreMoveJobs,
  ): Promise<{ snapId: ScopeId; replay?: StoreErasureReplay; job?: StoreMoveJobRecord }> => {
    const actor = c.get('actor');
    const deployment = resolvedDeployment ?? await deploymentForScope(c, scope);
    const vertical = deployment?.client;
    if (!vertical) return { snapId: await c.var.host.snapshotScope(actor, tenantId, scope.id, opts) };
    const snapId = scopeIdSchema.parse(ulid());
    // #1722: the script the copy lands in (the source's own), named in the ledger before the
    // copy, so a bind that fails, or a request that dies, leaves a fork reap and erasure reach.
    // A pinned or bound source names it with the same value its client was resolved from. A
    // source resolved by slug is resolved once, here (`slugRefOf`), and copied through THAT
    // ref's client, so a serving move or a promote between two reads cannot put the bytes in
    // one script and the ledger entry on another. Without a ref (no per-script resolution, or
    // a slug script the platform cannot reach by ref) the fork has no entry, and reap and
    // erasure reach it through the slug resolution instead.
    let ref: string | null = null;
    let copier = vertical;
    if (options.resolveVerticalRef) {
      if (deployment.via === 'serving-script') ref = scope.servingRef ?? null;
      else if (deployment.via === 'bound-version' && scope.vertical && scope.verticalVersionId) {
        ref = (await c.var.admin.getVersion(actor, scope.verticalVersionId, scope.vertical))?.deploymentRef ?? null;
      } else if (deployment.via === 'slug' && scope.vertical) {
        ref = await slugRefOf(c, scope.vertical);
        const byRef = ref ? await options.resolveVerticalRef(ref) : undefined;
        if (byRef) copier = byRef;
        else ref = null;
      }
    }
    // #2207: the stores are resolved before anything is written, so one that cannot be named
    // refuses the snapshot rather than leave a fork row behind.
    const reach = await platformStoresOf(c, scope);
    const fenced = reach && await refuseStoresFenced(c, scope);
    if (fenced) throw fenced;
    // Directory row FIRST, as `provisioning` (K-31's two-phase shape, used as
    // intended): a crash between the row and the data copy leaves an inert
    // provisioning row — which, carrying provenance and an expiry, the GC sweep
    // eventually reaps — never copied data with no record.
    await c.var.host.provisionScope(actor, {
      tenantId,
      scopeId: snapId,
      kind: opts.kind ?? 'archive',
      vertical: scope.vertical,
      verticalSource: 'copy',
      jurisdiction: scope.jurisdiction,
      forkedFrom: scope.id,
      forkedAt: new Date().toISOString(),
      expiresAt: opts.expiresAt,
    });
    const moveId = ref ? ulid() : null;
    let replay: StoreErasureReplay | undefined;
    try {
      if (moveId && ref) {
        // No load stamp: the vertical's in-script copy leaves none, so a crash-recovery sweep keeps
        // this copy (`retained`) rather than wiping it, and reap and erasure still reach it.
        await c.var.admin.recordScopeScriptCopy(actor, tenantId, snapId, ref, moveId, { role: 'destination', leaseMs: copyLeaseMs });
      }
      await retryTransient(() => copier.snapshotScope({ sourceScopeId: scope.id, newScopeId: snapId, tenantId }));
      // The scope file was copied inside the script. The store objects are per scope, so the
      // fork gets its own copy, page by page from the source's store into a stage at the fork's,
      // signed by the control plane (D-69); every store is staged before any is committed. A
      // version that declares no stores has nothing to copy.
      if (reach) {
        const from = { tenantId, scopeId: scope.id, vertical: reach.vertical };
        const to = { ...from, scopeId: snapId };
        const ends = snapshotEnds(reach.caller, from, to);
        let moved: MovedStore[];
        if (handOff) {
          const step = await moveStoresOrHandOff(ends, reach.stores, options.storeMoveBudget);
          if ('plan' in step) {
            // Pinned now, so the fork is finished with the version and the script its bytes were
            // copied under, whatever a promote or a serving move does to the source meanwhile.
            const pin: SnapshotJobPin = {
              sourceScopeId: scope.id,
              versionId: scope.verticalVersionId,
              sourceServingRef: scope.servingRef ?? null,
              move: moveId && ref
                ? { moveId, ref, servingRef: deployment.via === 'bound-version' ? null : ref, leaseMs: copyLeaseMs }
                : null,
            };
            const record = newStoreMoveJob(
              { id: storeMoveJobId('store-snapshot', tenantId, snapId), kind: 'store-snapshot', place: to, actor, snapshot: pin },
              step.plan,
            );
            // The id names a fork minted here, so no other call can have started it. The copy's lease
            // stays the move's: the job renews it, and the finish confirms it or the give-up settles it.
            const job = await handOff.start(record).catch(async (e: unknown) => {
              await discardMoves(ends, movesOf(step.plan));
              throw e;
            });
            return { snapId, job };
          }
          moved = step.moved;
        } else {
          moved = await moveStores(ends, reach.stores, `scope ${scope.id}'s stores`, options.storeMoveBudget);
        }
        try {
          await commitStages(reach.caller, to, moved, retryTransient);
        } finally {
          replay = await replayPlatformStoreErasures(c, { ...scope, id: snapId }, scope.id);
        }
      }
      await c.var.admin.activateScope(actor, tenantId, snapId);
      // Bound to the SOURCE's current version: source and fork share a deployment, so
      // the fork resolves to the DO namespace its bytes actually live in.
      if (scope.verticalVersionId) {
        await c.var.admin.bindScopeVersion(actor, tenantId, snapId, scope.verticalVersionId);
      }
      // The fork's route is the script its bytes were copied into, never the serving pointer
      // `provisionScope` stamped (which may have moved since), and the write that sets it confirms
      // the move. A fork of a bound source routes by its bound version, whose script is `ref`: its
      // stamped pin is cleared, so a later bind of the fork carries its data like any other scope's.
      // A fork of a pinned or slug-resolved source is pinned to `ref`, the script it lives in.
      if (moveId && ref) {
        await c.var.admin.setScopeServingRef(actor, tenantId, snapId, deployment.via === 'bound-version' ? null : ref,
          { confirmMove: { moveId, source: 'retained' } });
      }
    } catch (e) {
      if (moveId && ref) {
        await c.var.admin.settleScopeScriptCopy(actor, tenantId, snapId, ref, moveId, 'retained').catch(() => undefined);
      }
      throw e;
    }
    return { snapId, replay };
  };

  /** The 202 a snapshot handed to a job answers (#2854): the fork it is making, and how far it got. */
  const snapshotJobAnswer = (job: StoreMoveJobRecord) => ({
    status: 'copying' as const,
    snapshotId: job.spec.place.scopeId,
    pages: job.pages,
    storesMoved: job.plan ? job.plan.at : job.moved?.length ?? 0,
    stores: job.plan?.stores.length ?? job.moved?.length ?? 0,
    startedAt: new Date(job.spec.startedAt).toISOString(),
  });

  /**
   * Give up a snapshot a job was staging (#2854): every stage it made at the fork's stores goes, best
   * effort (the driver drops one left unused anyway), its copy settles as `retained` so reap and erasure
   * still reach the bytes in the script (as a snapshot that fails in its request leaves them), and the
   * job is forgotten. The fork stays `provisioning`: routed nowhere, never activated.
   */
  const giveUpSnapshotJob = async (c: ReqCtx, job: StoreMoveJobRecord): Promise<void> => {
    const { spec } = job;
    const move = spec.snapshot?.move;
    if (options.platformScopeStores) {
      const atFork = snapshotEnds(options.platformScopeStores, spec.place, spec.place);
      await discardMoves(atFork, [...(job.moved ?? []), ...(job.plan ? movesOf(job.plan) : [])]);
    }
    if (move) {
      await c.var.admin.settleScopeScriptCopy(c.get('actor'), tenantIdSchema.parse(spec.place.tenantId), scopeIdSchema.parse(spec.place.scopeId),
        move.ref, move.moveId, 'retained').catch(() => undefined);
    }
    await options.storeMoveJobs?.forget(spec.id).catch(() => undefined);
  };

  /**
   * Finish a snapshot whose stores a job staged (#2854), in the order a snapshot taken in one request
   * runs: the stages committed, the source's erasures replayed, then the fork activated, bound to the
   * version pinned at its start and routed onto the script its bytes were copied into, which confirms
   * the copy. Before anything is committed it is refused, and given up, when the stages may have lapsed
   * at the driver, when the fork is no longer the `provisioning` copy of `source` the job was started
   * for (a sweep reaped it), or when its copy's lease can no longer be renewed. A failure past that
   * settles the copy `retained` and forgets the job; the fork is left `provisioning`, as a snapshot that
   * fails in its request leaves it.
   */
  const finishSnapshotJob = async (c: ReqCtx, source: Scope, job: StoreMoveJobRecord): Promise<StoreErasureReplay | undefined> => {
    const actor = c.get('actor');
    const { spec } = job;
    const pin = spec.snapshot!;
    const tenantId = tenantIdSchema.parse(spec.place.tenantId);
    const fork = scopeIdSchema.parse(spec.place.scopeId);
    const refuseAndGiveUp = async (message: string): Promise<never> => {
      await giveUpSnapshotJob(c, job);
      throw new ControlPlaneError(409, message);
    };
    if (Date.now() > storeRestoreFinishableUntil(job)) {
      return refuseAndGiveUp(`the stores staged for snapshot ${fork} of scope ${source.id} were left too long and their stages lapse; take the snapshot again`);
    }
    const forkRecord = await c.var.admin.getScopeRecord(actor, tenantId, fork);
    if (!forkRecord || forkRecord.status !== 'provisioning' || forkRecord.forkedFrom !== source.id) {
      return refuseAndGiveUp(`snapshot ${fork} of scope ${source.id} is no longer being taken; take the snapshot again`);
    }
    if (pin.move && !(await c.var.admin.renewScopeScriptCopy(actor, tenantId, fork, pin.move.moveId, { leaseMs: pin.move.leaseMs }))) {
      return refuseAndGiveUp(`the copy of snapshot ${fork} was settled before its stores were committed; take the snapshot again`);
    }
    let replay: StoreErasureReplay | undefined;
    try {
      const moved = job.moved ?? [];
      if (moved.length > 0) {
        if (!options.platformScopeStores) throw new ControlPlaneError(501, 'this control plane reaches no scope stores to commit the snapshot into');
        try {
          await commitStages(options.platformScopeStores, spec.place, moved, retryTransient);
        } finally {
          // The fork reads its stores through the version pinned at the start, as the source did.
          replay = await replayPlatformStoreErasures(
            c, { ...source, id: fork, verticalVersionId: pin.versionId, servingRef: pin.sourceServingRef }, scopeIdSchema.parse(source.id),
          );
        }
      }
      await c.var.admin.activateScope(actor, tenantId, fork);
      if (pin.versionId) await c.var.admin.bindScopeVersion(actor, tenantId, fork, pin.versionId);
      if (pin.move) {
        await c.var.admin.setScopeServingRef(actor, tenantId, fork, pin.move.servingRef,
          { confirmMove: { moveId: pin.move.moveId, source: 'retained' } });
      }
    } catch (e) {
      if (pin.move) {
        await c.var.admin.settleScopeScriptCopy(actor, tenantId, fork, pin.move.ref, pin.move.moveId, 'retained').catch(() => undefined);
      }
      await options.storeMoveJobs?.forget(spec.id).catch(() => undefined);
      throw e;
    }
    await options.storeMoveJobs?.forget(spec.id).catch(() => undefined);
    return replay;
  };

  /**
   * A call naming a snapshot handed to a job (#2854): answered with where it got to while it stages,
   * finished once it is done, refused with its failure once it failed. A fork of another source, or one
   * no job is making, is unknown; one already finished is answered as it stands.
   */
  const continueSnapshot = async (c: Context<{ Variables: Vars }>, jobs: StoreMoveJobs, tenantId: TenantId, source: Scope, snapshotId: ScopeId) => {
    const actor = c.get('actor');
    const jobId = storeMoveJobId('store-snapshot', tenantId, snapshotId);
    const found = await jobs.get(jobId);
    const unknown = () => refuse(c, 'not_found', `no snapshot ${snapshotId} of scope ${source.id} is being taken`);
    if (!found) {
      const record = await c.var.admin.getScopeRecord(actor, tenantId, snapshotId);
      return record && record.forkedFrom === source.id && record.status === 'active' ? c.json(record, 201) : unknown();
    }
    // The id carries the tenant; the source is the job's own, so a fork of another scope is not this one's.
    if (found.spec.kind !== 'store-snapshot' || found.spec.snapshot?.sourceScopeId !== source.id) return unknown();
    const job = storeMoveJobAt(found, Date.now());
    if (job.status === 'copying') return c.json(snapshotJobAnswer(job), 202);
    if (job.status !== 'done') {
      await giveUpSnapshotJob(c, job);
      return refuseStatus(c, job.error?.status ?? 500, job.error?.message ?? `snapshot ${snapshotId} of scope ${source.id} did not finish`);
    }
    const claimed = await jobs.claim(jobId, STORE_RESTORE_FINISH_HOLD_MS);
    if (!claimed) return refuseStatus(c, 409, `snapshot ${snapshotId} of scope ${source.id} is being finished by another call`);
    const replay = await finishSnapshotJob(c, source, claimed);
    const record = await c.var.admin.getScopeRecord(actor, tenantId, snapshotId);
    return c.json({ ...record, ...storeReplayFields(replay ? [replay] : []) }, 201);
  };

  // The forks OF one scope — what a Snapshots UI lists. A directory read (kind,
  // provenance, expiry all live on the scope row); newest first.
  app.get('/tenants/:tenantId/scopes/:scopeId/snapshots', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const scopes = await c.var.admin.listScopes(c.get('actor'), { tenantId });
    return c.json(
      scopes
        .filter((s) => s.forkedFrom === scopeId)
        .sort((a, b) => (a.forkedAt! < b.forkedAt! ? 1 : -1)),
    );
  });

  app.post('/tenants/:tenantId/scopes/:scopeId/snapshots', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const raw: unknown = await c.req.json().catch(() => ({}));
    const body = snapshotScopeBody.parse(raw);
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    // D-69 (#2854): off by default. Where it is on, a snapshot past the store budget is handed to a job
    // and a call naming the fork (`snapshotId`) asks for it or finishes it.
    const jobs = options.snapshotStoreJobs ? options.storeMoveJobs : undefined;
    try {
      if (jobs) {
        const { snapshotId } = snapshotContinuationBody.parse(raw);
        if (snapshotId !== undefined) return await continueSnapshot(c, jobs, tenantId, scope, snapshotId);
      }
      const { snapId, replay, job } = await orchestratedSnapshot(c, tenantId, scope, body, undefined, jobs);
      if (job) return c.json(snapshotJobAnswer(job), 202);
      const record = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, snapId);
      // #2207: the fork's erasure replay, under the restore's rule: present only with something to report.
      return c.json({ ...record, ...storeReplayFields(replay ? [replay] : []) }, 201);
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e);
      }
      throw e;
    }
  });

  // Move a fork's GC deadline (#3314), over the audited `setScopeExpiresAt`. The snapshot GC
  // reaps exactly what this admits — a fork, or a source-less preview — once the instant passes,
  // so a primary scope is refused: an expiry on it would mean nothing, and reads as if it did.
  // `null` pins a fork (a pre-promote snapshot someone means to keep); an instant gives one an
  // end, which is how the snapshots made before pre-promote copies expired are backfilled.
  // Staff/service only: on neither the builder nor the tenant-credential allowlist.
  app.put('/tenants/:tenantId/scopes/:scopeId/expires-at', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const { expiresAt } = await readJsonBody(c, scopeExpiresAtBody);
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    if (!scope.forkedFrom && scope.kind !== 'preview') {
      return refuse(c, 'conflict', `scope ${scopeId} is not a fork or a preview — only a copy may expire`);
    }
    await c.var.admin.setScopeExpiresAt(actor, tenantId, scopeId, expiresAt === null ? null : new Date(expiresAt).toISOString());
    return c.json(await c.var.admin.getScopeRecord(actor, tenantId, scopeId));
  });

  // Reap a fork. The fork-only refusal is surfaced HERE, before any delegation —
  // the vertical must never even be asked to wipe a primary scope — and re-checked
  // below the seam by deleteSnapshot, which also wipes the co-located storage,
  // removes hostnames + the directory row, and writes the audit entry.
  /**
   * Wipe a scope's co-located bytes via the vertical's `/internal/delete-scope`,
   * tolerating the ONE refusal that must never pin a directory row forever: a script
   * that never implemented the verb (answers 501 — the standalone-app shape; the
   * retired auth-server lineage is the canonical case). Those bytes are unreachable
   * through every platform verb — export and delete alike — so they stay in the
   * script's own storage and die with the script at orphan cleanup (#248): the same
   * stranded-not-deleted posture as rebind's `abandonData`. Anything else (a real
   * 5xx, a timeout) still aborts — an implemented wipe that failed is a retry, not a
   * shrug. Returns true when the storage was stranded.
   */
  const deleteScopeStorageOrStrand = async (
    c: ReqCtx,
    vertical: { deleteScope(input: { tenantId: TenantId; scopeId: ScopeId }): Promise<void> } | null | undefined,
    scope: Scope,
  ): Promise<boolean> => {
    if (!vertical) return false;
    try {
      await vertical.deleteScope({ tenantId: scope.tenantId, scopeId: scope.id });
      return false;
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 501) return true;
      throw e;
    }
  };

  /**
   * Delete a scope's storage in every script that may hold it, before the directory forgets it.
   * Answers whether some of it is stranded (a script that predates `/internal/delete-scope`).
   *
   * #1722: with per-script resolution, the ledger names every copy a move or a fork wrote, and
   * the route names the live store; `reapScopeScriptCopies` reaches both, under the reap claim.
   * A scope nothing routes (no pin, no bound version) may still keep its store where its vertical
   * resolves by slug, which is where it was provisioned, so that deployment is reached too, as
   * it was before the ledger. Without per-script resolution there is only that deployment, and
   * a ledgered copy the platform cannot reach refuses the reap.
   */
  const reapScopeStorage = async (
    c: ReqCtx,
    scope: Scope,
    row: { outlives: boolean } = { outlives: false },
    /** #3261: also remove a managed tenant's sign-in at its manager's auth-servers (throws `ManagedSignInIncomplete`). */
    signIn: { managed?: boolean } = {},
  ): Promise<boolean> => {
    const actor = c.get('actor');
    const dispatch = options.resolveVerticalRef;
    // #2285: every refusal that can be decided up front comes before anything is destroyed, the
    // unroute included: a refused reap leaves the scope routed and whole. Then unroute, wipe, delete.
    if (dispatch) await claimScopeScriptReap({ admin: c.var.admin, actor }, scope.tenantId, scope.id);
    else await assertNoUnreachableScopeCopies(c.var.admin, actor, scope.tenantId, scope.id);
    const fenceStores = await platformStoresFence(c, scope, row);
    // #3261, D-72: past every refusal above, which touch nothing, and before the unroute and the
    // wipe, so an auth-server that cannot be reached stops the reap with the scope whole, and a
    // refused reap keeps the client the scope still signs in with.
    // The mark commits the reap first, so no unarchive can land while the client is deleted.
    if (signIn.managed) {
      await removeManagedSignIn(managedSignInDeps(c), scope.tenantId, scope.id, () =>
        c.var.admin.markScopeStoresFenced(actor, scope.tenantId, scope.id));
    }
    // Stop routing first: that is the fast path, which ends new requests. A call already past the
    // router, or signed and still on its way, is what the fence below is for (D-71). It would
    // otherwise recreate the store object after the wipe, and nothing left could reach it.
    await unrouteScope(c.var.admin, actor, scope);
    // A preview fork reaped through this door (the console's Prune/Retire, the dashboard's
    // Retire) holds sign-in clients and an MCP registration at its team's auth servers (#1704):
    // archived, cleared and retired here exactly as `reapPreview` does. Anything else is a no-op.
    await retireClientsOfReapedScope(previewAuthDeps(c), scope);
    // #2207: the stores first, on every path below: a routed scope's copies are reaped through
    // their scripts, and a store is per scope, not per script.
    await fenceStores();
    // The deployment the scope's vertical resolves to, deleted through; a 501 there is recorded
    // as stranded storage, as `reapScopeScriptCopies` records its own.
    const viaDeployment = async (): Promise<boolean> => {
      const stranded = await deleteScopeStorageOrStrand(c, await verticalForScope(c, scope), scope);
      if (stranded) {
        await recordStrandedStorage(c.var.admin, actor, scope.tenantId, scope.id, `the deployment its vertical '${scope.vertical}' resolves to`);
      }
      return stranded;
    };
    if (!dispatch) return viaDeployment();
    const noScript = (await routeOf(c, scope)) === null;
    const { storageStranded } = await drainScopeScriptCopies(
      { admin: c.var.admin, actor, resolveRef: dispatch }, scope.tenantId, scope.id);
    const bySlug = noScript ? await viaDeployment() : false;
    return storageStranded || bySlug;
  };

  app.delete('/tenants/:tenantId/scopes/:scopeId', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    if (!scope.forkedFrom) {
      return refuse(c, 'conflict', `scope ${scopeId} is not a fork — only snapshots may be deleted`);
    }
    try {
      // Vertical's storage first, then the in-process delete (refusal re-check,
      // local/placeholder wipe, hostnames + directory row, audit) — the same
      // storage-before-row ordering deleteSnapshot itself keeps, so a crash
      // between the two converges on retry.
      const storageStranded = await reapScopeStorage(c, scope);
      await c.var.host.deleteSnapshot(actor, tenantId, scopeId);
      return c.json({ deleted: scopeId, ...(storageStranded ? { storageStranded: true } : {}) });
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e);
      }
      throw e;
    }
  });

  // -- backups (#493) --------------------------------------------------------
  // The recoverable copy a reap leaves behind. Delegation mirrors the export route
  // exactly: `admin.exportScope` is the canonical call — it writes the K-24 access-log
  // entry, and IS the bytes when the host is co-located — and a vertical-held scope's
  // real tables overlay it. FULL fidelity, never masked: a masked dump cannot restore,
  // and a backup that cannot restore is a false promise (see `backups.ts`).
  /** How long a call finishing a restore job holds it (#2854): its load, its commits, its replay. */
  const STORE_RESTORE_FINISH_HOLD_MS = 15 * 60_000;

  /**
   * The 202 a store move handed to a job answers (D-69): which backup or restore it is, how far it got,
   * and how to ask again. Ask by POSTing the same route again with the same `capturedAt`.
   */
  const storeJobAnswer = (job: StoreMoveJobRecord, capturedAt: string) => ({
    status: 'copying' as const,
    capturedAt,
    pages: job.pages,
    storesMoved: job.plan ? job.plan.at : job.moved?.length ?? 0,
    stores: job.plan?.stores.length ?? job.moved?.length ?? 0,
    startedAt: new Date(job.spec.startedAt).toISOString(),
  });

  /** A backup taken whole in this request, as a reap needs it: past the store budget it refuses (409). */
  const backupScope = async (c: ReqCtx, tenantId: TenantId, scope: Scope): Promise<ScopeBackup> => {
    const taken = await takeBackup(c, tenantId, scope, undefined);
    if ('job' in taken) throw new ControlPlaneError(500, 'a backup with no job to hand off to handed one off');
    return taken.backup;
  };

  /**
   * Take a backup of `scope`. With `jobs`, a store move past one request's budget goes on there (D-69,
   * #2854): the scope's own pages are written here, the stores' pages and the manifest by the job,
   * answered as the job started. Without, it refuses past the budget, with nothing kept.
   */
  const takeBackup = async (
    c: ReqCtx,
    tenantId: TenantId,
    scope: Scope,
    jobs: StoreMoveJobs | undefined,
  ): Promise<{ backup: ScopeBackup } | { job: StoreMoveJobRecord }> => {
    const store = options.scopeBackups;
    if (!store) {
      throw new ControlPlaneError(
        501,
        'no backup target configured — this control plane cannot store a scope backup ' +
          '(bind one, or reap with backup=false to accept an unrecoverable wipe)',
      );
    }
    // Residency (K-7/K-32): the platform bucket is global, so writing a jurisdiction-
    // pinned scope's bytes into it would move them out of the region the scope was
    // promised. Refuse rather than back up to the wrong place — and, because the reap
    // aborts with it, rather than wipe a scope we cannot legally copy.
    if (scope.jurisdiction !== 'global') {
      throw new ControlPlaneError(
        409,
        `scope ${scope.id} is pinned to '${scope.jurisdiction}' — the platform backup ` +
          `store is global, so a backup would move its data out of that jurisdiction ` +
          `(K-32); refused until a per-jurisdiction store exists`,
      );
    }
    const { tables: hostTables, ...header } = await c.var.admin.exportScope(c.get('actor'), tenantId, scope.id);
    const vertical = await verticalForScope(c, scope);
    // Store tables are opaque and stay unsealed. The platform reads them from the store script
    // (#2207), a page at a time into entries of their own (D-69); a store it cannot name or reach
    // refuses the backup rather than omitting it. Resolved before anything is written.
    const reach = await platformStoreReach(c, scope);
    const writer = store.begin({ vertical: scope.vertical, header: { ...header, stores: reach ? [] : header.stores } });
    const backup = backupStage(writer, sealerFor(c, tenantId, scope.id));
    // #2839: from a vertical, the data moves into the store a page at a time, as a paged copy
    // moves it into another scope (#2450): captured, so a scope taking writes meanwhile is still
    // copied as it was at one moment, and never held whole here. A deployment that predates
    // paging answers whole, and that is stored as one entry, as the co-located host's tables are.
    const moved = vertical
      ? (await transferScope(vertical, backup.dest, { from: scope.id }, { retry: retryTransient, stamp: false, alwaysStage: true })).dump
      : hostTables;
    if (Array.isArray(moved)) await backup.dest.stageScopePage(scope.id, ulid(), 0, moved);
    // The scope, then its stores: two objects, so not one moment (D-69, question 3). With a job the
    // stores are read later still, up to the job's limit.
    let stores: MovedStore[] = [];
    try {
      if (reach) {
        const what = `scope ${scope.id}'s stores`;
        const ends = backupEnds(reach.caller, reach.place, writer);
        if (jobs) {
          const step = await moveStoresOrHandOff(ends, reach.stores, options.storeMoveBudget);
          if ('plan' in step) {
            const record = newStoreMoveJob({
              id: storeMoveJobId('store-backup', tenantId, scope.id),
              kind: 'store-backup',
              place: reach.place,
              actor: c.get('actor'),
              backup: { vertical: scope.vertical, header: { ...header, stores: [] }, scopeStage: backup.scopeStage() },
            }, step.plan, { written: writer.written() });
            const started = await jobs.start(record).catch(async (e: unknown) => {
              await discardMoves(ends, movesOf(step.plan));
              throw e;
            });
            // Another call started one first: this one's entries go, and the caller is pointed at it.
            if (started.spec.backup?.header.capturedAt !== header.capturedAt) {
              await discardMoves(ends, movesOf(step.plan));
              throw new ControlPlaneError(409, `a backup of scope ${scope.id} is already being taken (${started.spec.backup?.header.capturedAt}); ask for it by naming it`);
            }
            return { job: started };
          }
          stores = step.moved;
        } else {
          stores = await moveStores(ends, reach.stores, what, options.storeMoveBudget);
        }
      }
      return { backup: await backup.commit(stores.map((s) => ({ binding: s.binding, driver: s.driver, stageId: s.moveId, entries: s.pages, revision: s.revision }))) };
    } catch (e) {
      await backup.discard();
      for (const s of stores) await writer.discard(s.moveId).catch(() => undefined);
      throw e;
    }
  };

  /**
   * A backup being written, as the destination of a paged copy (#2839): each page and each batch of
   * captured changes the copy stages becomes one entry, sealed per subject on the way in (#37).
   * This copy is full-fidelity and the platform keeps it, which is precisely why an erasure could
   * never reach it: a redaction fixes the live scope and does nothing to the object already in R2.
   * Sealed here, destroying one subject's key reaches backwards into every copy already taken.
   * Restores open it again, except for subjects shredded in the meantime, which is the mechanism
   * working rather than the copy being damaged.
   *
   * A copy that starts again discards its stage and stages anew, so the backup is the stage written
   * last.
   */
  const backupStage = (writer: ScopeBackupWriter, sealer: SubjectSealer) => {
    let last = { stageId: '', entries: 0, tables: new Set<string>() };
    const took = (stageId: string, seq: number, tables: readonly { name: string }[]) => {
      if (stageId !== last.stageId) last = { stageId, entries: 0, tables: new Set() };
      last.entries = Math.max(last.entries, seq + 1);
      for (const t of tables) last.tables.add(t.name);
    };
    return {
      dest: {
        stageScopePage: async (_: ScopeId, stageId: string, seq: number, tables: ScopeDumpPageTable[]) => {
          await writer.put(stageId, seq, { kind: 'page', tables: await sealDump(tables, sealer) });
          took(stageId, seq, tables);
          return { staged: true };
        },
        stageScopeChanges: async (_: ScopeId, stageId: string, seq: number, tables: ScopeDumpChange[]) => {
          await writer.put(stageId, seq, { kind: 'changes', tables: await sealDump(tables, sealer) });
          took(stageId, seq, tables);
          return { staged: true };
        },
        discardStagedScope: (_: ScopeId, stageId: string) => writer.discard(stageId),
      },
      commit: (storeEntries: readonly ScopeBackupStoreEntries[]) =>
        writer.commit({ stageId: last.stageId, entries: last.entries, tables: last.tables.size, storeEntries }),
      /** The scope's own stage as written: what a job that finishes the backup commits. */
      scopeStage: () => ({ stageId: last.stageId, entries: last.entries, tables: last.tables.size }),
      discard: () => writer.discard(last.stageId),
    };
  };

  // The copies held for one scope — metadata only, so listing a reaped scope's backups
  // is cheap and hands out no bytes. Readable AFTER the reap (that is the point): the
  // directory row survives as a tombstone, and this is what tells the operator a
  // recoverable copy exists and when it was taken.
  app.get('/tenants/:tenantId/scopes/:scopeId/backups', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    if (!options.scopeBackups) return refuseStatus(c, 501, 'no backup target configured');
    // Reads the directory, not the store, for the tenant cross-check: the store is keyed
    // by (tenant, scope) but nothing there proves the caller's tenant owns the scope.
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    return c.json(await options.scopeBackups.list({ tenantId, scopeId }));
  });

  // One backup's DUMP. Staff-only like the export it came from (not in BUILDER_ROUTES), and
  // full-fidelity, so it is the same governed-pull posture: K-3 cross-checked above. Only a
  // backup stored in one entry is served whole (#2839). One stored in several (more pages, or
  // writes caught while it was taken) is not a dump until a deployment applies them in order,
  // so it is answered 413 and `POST …/backups/:capturedAt/restore` loads it back.
  app.get('/tenants/:tenantId/scopes/:scopeId/backups/:capturedAt', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const capturedAt = c.req.param('capturedAt');
    if (!options.scopeBackups) return refuseStatus(c, 501, 'no backup target configured');
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const held = await options.scopeBackups.get({ tenantId, scopeId, capturedAt });
    if (!held) return refuse(c, 'not_found', `no backup for scope ${scopeId} at ${capturedAt}`);
    // Such a backup is applied only by a restore (D-69): into its own scope, or into another of the
    // tenant's scopes naming it as the source. One whose scope is reaped or fenced takes no restore into
    // itself (D-71), so the answer names only the other way rather than a restore that refuses.
    const restoreOnly = async (what: string) => {
      const closed = scope.status === 'reaped' || (await c.var.admin.scopeStoresFencedAt(c.get('actor'), tenantId, scopeId)) !== null;
      const elsewhere = `POST /tenants/${tenantId}/scopes/<scope>/backups/${capturedAt}/restore with { "sourceScopeId": "${scopeId}" }`;
      return refuseStatus(c, 413, closed
        ? `backup ${capturedAt} of scope ${scopeId} ${what}, which only a restore applies, and scope ${scopeId} is reaped or has ` +
          `its stores fenced. It restores into a new scope of the tenant: ${elsewhere}`
        : `backup ${capturedAt} of scope ${scopeId} ${what}, which only a restore applies; restore it with POST /tenants/${tenantId}/scopes/${scopeId}/backups/${capturedAt}/restore, ` +
          `or into another scope of the tenant with ${elsewhere}`);
    };
    if (held.entries > 1) {
      return restoreOnly(`is stored in ${held.entries} entries (its pages, and any writes caught while it was taken)`);
    }
    // A store held in one page is served inline, as `stores` always was; one held in more is a
    // restore's to apply (D-69), so the backup is refused whole rather than handed back in part.
    const paged = held.storeEntries.find((store) => store.entries > 1);
    if (paged) {
      return restoreOnly(`holds scope store '${paged.binding}' in ${paged.entries} pages`);
    }
    const pagedStores = [];
    for (const store of held.storeEntries) {
      pagedStores.push({ binding: store.binding, driver: store.driver, tables: mergeDumpPages([await held.storePage(store, 0)]) });
    }
    const { tables } = await held.entry(0);
    // Unseal on the way out (#37). The bytes in the store stay sealed — this is the
    // authorized read opening them with the keys the platform holds. A subject shredded
    // since the copy was taken opens to a null payload, which is exactly the erasure
    // working: the ciphertext never left the object, and nothing turns it back into a
    // person. A dump taken before sealing existed passes through untouched.
    const opened = await openDump(mergeDumpPages([tables]), sealerFor(c, tenantId, scopeId));
    return c.json({ ...held.header, stores: [...held.header.stores, ...pagedStores], tables: opened });
  });

  // Take a backup WITHOUT reaping — the standalone copy (a pre-migration checkpoint, an
  // export-to-keep). The reap route below takes its own; this is the same act made
  // available on its own, so "back up" is not something only a destructive path can do.
  app.post('/tenants/:tenantId/scopes/:scopeId/backups', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    // D-69 (#2854): a backup whose stores take more than one request goes on in a job. A call
    // naming it (`capturedAt`) is answered with where it got to; one naming none is answered for
    // the job while one runs, and otherwise takes a new backup.
    const body = z.object({ capturedAt: z.string().min(1).optional() }).parse(await c.req.json().catch(() => ({})));
    const jobs = options.storeMoveJobs;
    const jobId = storeMoveJobId('store-backup', tenantId, scopeId);
    try {
      const held = jobs ? await jobs.get(jobId) : null;
      const job = held && storeMoveJobAt(held, Date.now());
      const jobCapturedAt = job?.spec.backup?.header.capturedAt;
      if (job && (job.status === 'copying' || body.capturedAt === jobCapturedAt)) {
        if (body.capturedAt !== undefined && body.capturedAt !== jobCapturedAt) {
          return refuseStatus(c, 409, `a backup of scope ${scopeId} is being taken (${jobCapturedAt}), not ${body.capturedAt}; ask for that one`);
        }
        if (job.status === 'copying') return c.json(storeJobAnswer(job, jobCapturedAt!), 202);
        await jobs!.forget(jobId).catch(() => undefined);
        if (job.status === 'done' && job.backup) return c.json(job.backup, 201);
        return refuseStatus(c, job.error?.status ?? 500, job.error?.message ?? `the backup of scope ${scopeId} did not finish`);
      }
      if (body.capturedAt !== undefined) {
        // Finished and read already, or never a job: the backup is what the store holds.
        const listed = (await options.scopeBackups?.list({ tenantId, scopeId }))?.find((b) => b.capturedAt === body.capturedAt);
        return listed ? c.json(listed, 201) : refuse(c, 'not_found', `no backup for scope ${scopeId} at ${body.capturedAt}, and none being taken`);
      }
      // A job finished that nobody asked about: its backup is listed, and its record goes.
      if (job) await jobs!.forget(jobId).catch(() => undefined);
      const taken = await takeBackup(c, tenantId, scope, jobs);
      if ('job' in taken) return c.json(storeJobAnswer(taken.job, taken.job.spec.backup!.header.capturedAt), 202);
      return c.json(taken.backup, 201);
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e);
      }
      throw e;
    }
  });

  // -- subject erasure (#37) --------------------------------------------------
  // Erase one data subject from one scope: redact the spine payloads keyed to them, then
  // destroy the key that seals every platform-retained copy of those payloads.
  //
  // Staff-only, and NOT in BUILDER_ROUTES. That placement is the shared-responsibility line
  // drawn where hosting-and-certification.md §3 already draws it — "we provide extraction,
  // they define scope". A builder forwards the request; the platform executes it and hands
  // back a receipt they can answer their data subject with. Making it self-service would
  // hand a vertical the ability to destroy evidence about a person on its own authority,
  // which is a different decision than this one and belongs in its own issue.
  //
  // Idempotent by construction: a re-run redacts nothing (the payloads are already null),
  // reports `keyDestroyed: false` (the key is already gone) and still returns
  // `tombstoned: true`. Safe to retry, which matters because the audited half and the
  // cryptographic half are two writes.
  app.post('/tenants/:tenantId/scopes/:scopeId/subjects/:subjectId/shred', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    // A ULID, like every other subject id the spine carries — parsed rather than trusted,
    // so a wildcard or an injection attempt is a 400 and never reaches the UPDATE.
    const subjectId = dataSubjectIdSchema.parse(c.req.param('subjectId'));
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    // K-63 (#3624): the apps that take their people from this one, found BEFORE anything is erased,
    // so a scope whose running version cannot be read refuses the erasure rather than being missed.
    const dependents = await dependentsOf(c.var.admin, c.get('actor'), scope);
    // Held as owed before the master's erasure commits, so a failure anywhere after this (a door, the
    // outcomes' write, the worker) leaves each one for the scheduled pass rather than unrecorded.
    await holdDependents({ admin: c.var.admin, actor: c.get('actor'), tenantId, subjectId, dependents }).catch(relayHostRefusal);
    const eraseAt = erasePersonAtScope({
      admin: c.var.admin,
      actor: c.get('actor'),
      deploymentOf: (dependent) => verticalForScope(c, dependent),
    });
    /** The master's receipt, then each dependent asked to remove the person, its outcome on the receipt. */
    const withDependents = async (receipt: SubjectShredReceipt): Promise<SubjectShredReceipt> => ({
      ...receipt,
      dependents: await reachDependents({
        admin: c.var.admin,
        actor: c.get('actor'),
        tenantId,
        subjectId,
        dependents,
        erase: (dependent, principal) => eraseAt({ tenantId, scopeId: dependent.scopeId }, principal),
      }).catch(relayHostRefusal),
    });
    const copies = await listAllScopeScriptCopies(c.var.admin, c.get('actor'), tenantId, scopeId);
    // A move in flight can still restore a copy no inventory read now would name. Its entries
    // settle when it confirms or fails, or, if it died, when the sweep finds its lease run out.
    if (copies.some((copy) => copy.state === 'pending')) {
      throw new ControlPlaneError(412, `scope ${scopeId} has a copy move in flight; retry the erasure after it settles`);
    }
    const erasureEpoch = await c.var.admin.scopeErasureEpoch(c.get('actor'), tenantId, scopeId);
    const currentRef = await routeOf(c, scope);
    // The version the deployment runs, read once (#2285): the stores below are judged against it,
    // and the claim before the key goes requires it, and the serving pointer as read, to still hold.
    const running = await runningVersionOf(c.var.admin, c.get('actor'), scope);
    // #2207: the stores of the version the deployment runs, resolved before anything is erased. A
    // version that declares none is not asked. One that cannot be resolved while a driver is
    // registered refuses (503): the key must not be destroyed while a store may hold the subject.
    const reach = await platformStoresOf(c, scope, running);
    // A store whose driver cannot erase a subject yet would answer `{ erased: 0 }` while it still
    // holds them. Refused before anything is erased, so the key is kept and a retry can converge.
    const unerasable = reach?.stores.find((store) => {
      const registration = (options.storeDrivers ?? STORE_DRIVERS).find((k) => k.driver === store.driver);
      return registration !== undefined && !storeDriverErasesSubjects(registration);
    });
    if (unerasable) {
      throw new ControlPlaneError(
        501,
        `scope ${scopeId}'s store '${unerasable.binding}' runs driver '${unerasable.driver}', which cannot erase a subject yet; nothing was erased`,
      );
    }
    /**
     * L19: a bind, promote, rollback or serving re-upload that lands while the stores are erased
     * would run a version whose stores this erasure did not reach. Both arms take one atomic claim
     * on this fence before the key goes, and the claim moves the erasure epoch every bind compares,
     * so the bind either lands first and the claim refuses (412, the key kept), or it is refused.
     */
    const fence: SubjectErasureFence = {
      versionId: scope.verticalVersionId,
      servingRef: scope.servingRef ?? null,
      epoch: erasureEpoch,
      copyCount: copies.length,
      ...(running.servingPointer !== undefined ? { servingPointer: running.servingPointer } : {}),
    };
    // Not asked is `undefined`, not `[]` (#2242): with no platform path the host's own stores
    // (the pure adapter's co-located runners) are erased in its shred or its finalize.
    const eraseStores = async (): Promise<StoreErasure[] | undefined> =>
      reach ? reach.caller.eraseSubject({ tenantId, scopeId, vertical: reach.vertical, subjectId, stores: reach.stores }) : undefined;
    /** The host's own shred, with the platform's store erasure first: a store that errors keeps the key. */
    const shredHere = async () => {
      const storeErasures = await eraseStores();
      const receipt = await c.var.admin.shredSubject(c.get('actor'), tenantId, scopeId, subjectId, fence).catch(relayHostRefusal);
      return { ...receipt, storeErasures: [...receipt.storeErasures, ...(storeErasures ?? [])] };
    };
    if (!options.resolveVerticalRef) {
      if (currentRef || copies.some((copy) => copy.state !== 'done')) {
        throw new ControlPlaneError(502, `scope ${scopeId} has script copies, but this control plane cannot reach their deployments`);
      }
      return c.json(await withDependents(await shredHere()));
    }
    // A scope nothing routes may still keep its store where its vertical resolves by slug (where
    // it was provisioned), so erasure reaches that deployment too, as reap does (`reapScopeStorage`).
    const reached = currentRef ? undefined : await deploymentForScope(c, scope);
    const bySlug = reached?.client;
    if (!currentRef && !bySlug && copies.every((copy) => copy.state === 'done')) {
      return c.json(await withDependents(await shredHere()));
    }
    const refs = new Set(copies.filter((copy) => copy.state !== 'done').map((copy) => copy.scriptRef));
    if (currentRef) refs.add(currentRef);
    const redactions = [];
    for (const ref of refs) {
      const script = await options.resolveVerticalRef(ref);
      if (!script) throw new ControlPlaneError(502, `scope ${scopeId}'s copy in '${ref}' cannot be reached for erasure`);
      redactions.push(await script.redactSubject(scopeId, subjectId));
    }
    if (bySlug) redactions.push(await bySlug.redactSubject(scopeId, subjectId));
    const storeErasures = await eraseStores();
    return c.json(await withDependents(await c.var.admin.finalizeSubjectShred(c.get('actor'), tenantId, scopeId, subjectId, redactions, fence,
      storeErasures).catch(relayHostRefusal)));
  });

  // -- subject access (D-74, GDPR Art. 15) ------------------------------------
  // What one scope holds about one data subject, read through the reach erasure writes through,
  // as one package for the controller to answer the person with (docs/rfc/subject-access.md).
  //
  // On TENANT_ROUTES, so a team's owner or admin runs it from the dashboard's Data tab, and open to
  // staff for a request a customer forwards. Not in BUILDER_ROUTES: the CLI has no reason to pull a
  // person. `POST`: it writes two audit entries and is never cached or prefetched.
  //
  // Exempt from the jurisdiction gate the bulk exports carry (§3.6): Art. 15(3) obliges the
  // controller to hand the person this copy, one subject per call, never whole-scope data. The
  // receipt records `residencyExempt` whenever the scope is pinned tighter than `global`.
  app.post('/tenants/:tenantId/scopes/:scopeId/subjects/:subjectId/access', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const subjectId = dataSubjectIdSchema.parse(c.req.param('subjectId'));
    const parsed = subjectAccessBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return refuse(c, 'validation_failed', 'a subject access request names a one-line reference and confirms the requester was verified', {
        reason: 'subject_access_body',
      });
    }
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    // Before any read, on every path: a reaped scope's storage is gone. Its deployment may still
    // resolve, and reading through it would wake the ScopeDO, recreate an empty spine, and record a
    // receipt saying nothing is held, a false answer in a log that is never swept. The hosts refuse
    // the same way; this is the deployment path's guard.
    if (scope.status === 'reaped') {
      return refuse(c, 'conflict', `scope ${scopeId} is reaped — its storage is gone and cannot be read`);
    }
    try {
      // A scope store may hold the subject, and no driver can answer `substrat.access` yet (P3). An
      // incomplete answer that does not say it is incomplete is the failure worth avoiding, so the
      // request is refused, naming the binding, rather than answered without it. That covers every
      // store the running version declares, and one an earlier version declared that still holds
      // rows: the export path's reach (`platformStoreReach`), judged before any read.
      const storeCaller = options.platformScopeStores;
      if (storeCaller && scope.vertical) {
        const { running, all } = await scopeStoreReachOf(c.var.admin, actor, scope, options.storeDrivers);
        const live = running[0];
        if (live) {
          throw new ControlPlaneError(
            501,
            `scope ${scopeId}'s store '${live.binding}' runs driver '${live.driver}', which cannot answer a subject access request yet; nothing was read`,
          );
        }
        const place = { tenantId: scope.tenantId, scopeId: scope.id, vertical: scope.vertical };
        for (const dropped of all) {
          if (!(await storeHoldsRows(storeCaller, place, dropped))) continue;
          throw new ControlPlaneError(
            501,
            `scope ${scopeId}'s store '${dropped.binding}' was declared by an earlier version of '${scope.vertical}' and still ` +
              'holds data, which a subject access request cannot read yet; nothing was read',
          );
        }
      }
      // The serving deployment's copy, when the scope's data lives in one; else this host's own.
      const vertical = await verticalForScope(c, scope);
      // Every page is access-logged as it is read, whichever side serves it: the host logs its own,
      // and a page a deployment served is logged here before the next one is asked for, so a request
      // that fails part-way (a 413, a broken page) still leaves a row for each page it read.
      const readPage = async (cursor: string | undefined): Promise<SubjectReadPage> => {
        const page = { limit: SUBJECT_READ_PAGE_MAX, ...(cursor ? { cursor } : {}) };
        if (!vertical) return c.var.admin.readSubject(actor, tenantId, scopeId, subjectId, page).catch(relayHostRefusal);
        const read = await vertical.readSubject(scopeId, subjectId, page);
        await c.var.admin
          .recordSubjectRead(actor, tenantId, scopeId, subjectId, read.events.length + read.records.reduce((n, r) => n + r.rows.length, 0))
          .catch(relayHostRefusal);
        return read;
      };
      const pages: SubjectReadPage[] = [];
      let cursor: string | undefined;
      do {
        if (pages.length >= SUBJECT_ACCESS_MAX_PAGES) {
          throw new ControlPlaneError(
            413,
            `subject ${subjectId} has more than ${SUBJECT_ACCESS_MAX_PAGES * SUBJECT_READ_PAGE_MAX} events and rows in scope ${scopeId}, more than one response carries; no package was returned and no receipt was recorded`,
          );
        }
        const page = await readPage(cursor);
        pages.push(page);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      const { package: pkg, receipt } = await assembleSubjectAccess({
        tenantId,
        scopeId,
        subjectId,
        jurisdiction: scope.jurisdiction,
        vertical: { slug: scope.vertical, versionId: scope.verticalVersionId },
        generatedAt: new Date().toISOString(),
        reference: parsed.data.reference,
        pages,
        salt: crypto.randomUUID(),
      });
      // The admin row, with `onBehalfOf` from the attributed view (#977). The read is already in the
      // access log, one `readSubject` row per page.
      await c.var.admin.recordSubjectAccess(actor, tenantId, scopeId, receipt).catch(relayHostRefusal);
      return c.json({ package: pkg, receipt, html: renderSubjectAccessHtml(pkg) });
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
  });

  // -- directory backups (#40) -----------------------------------------------
  // The platform's own disaster recovery, on the same store posture as the scope
  // backups above and deliberately on a different axis from them: a scope has ~30-day
  // point-in-time recovery, the directory has one Durable Object and no second copy of
  // the mapping that makes every scope addressable. These routes are the manual arms of
  // the cron phase (`backupDirectoryIfDue`) — take one now, see what is held, and the
  // break-glass restore. Staff-only: none is in BUILDER_ROUTES, and none is per-tenant,
  // because the subject of all three is every tenant at once.

  // What copies exist, newest first — metadata only, so this is cheap and hands out no
  // bytes. This is also the answer to "is the backup actually running?", which is the
  // question an unrehearsed backup story never has a way to ask.
  app.get('/directory/backups', async (c) => {
    if (!options.directoryBackups) return refuseStatus(c, 501, 'no directory backup target configured');
    return c.json(await options.directoryBackups.list());
  });

  // Take one NOW, cadence ignored — the pre-migration checkpoint an operator takes by
  // hand before touching the directory, and the way a fresh deployment gets its first
  // copy without waiting a day for the cron.
  app.post('/directory/backups', async (c) => {
    if (!options.directoryBackups) return refuseStatus(c, 501, 'no directory backup target configured');
    const result = await backupDirectoryIfDue({
      admin: c.var.admin,
      store: options.directoryBackups,
      actor: c.get('actor'),
      force: true,
      ...(options.directoryBackupByReference ? { byReference: options.directoryBackupByReference } : {}),
    });
    return c.json(result.taken as DirectoryBackup, 201);
  });

  // One copy's DUMP — the restore source, and the off-platform escape hatch: an operator
  // who wants the directory on their own disk GETs this. The most privileged read the
  // control plane offers (every tenant, every hostname, every identity), so staff-only
  // and audited by `exportDirectory` underneath.
  app.get('/directory/backups/:capturedAt', async (c) => {
    if (!options.directoryBackups) return refuseStatus(c, 501, 'no directory backup target configured');
    const capturedAt = c.req.param('capturedAt');
    const dump = await options.directoryBackups.get({ capturedAt });
    if (!dump) return refuse(c, 'not_found', `no directory backup at ${capturedAt}`);
    return c.json(dump);
  });

  // Break-glass: REPLACE the directory with a stored copy.
  //
  // Guarded by an explicit `overwrite` rather than a confirmation string, because the
  // dangerous case is not a slip of the fingers — it is a well-formed retry against a
  // control plane that has already recovered, which would silently roll the platform
  // back to the copy's moment and lose every tenant created since. So a directory that
  // still holds tenants refuses (409) unless the caller says, in the body, that
  // replacing them is the intent. An EMPTY directory — the actual disaster, a fresh DO
  // with nothing in it — needs no such ceremony.
  app.post('/directory/restore', async (c) => {
    if (!options.directoryBackups) return refuseStatus(c, 501, 'no directory backup target configured');
    const body = restoreDirectoryBody.parse(await c.req.json().catch(() => ({})));
    const store = options.directoryBackups;
    const admin = c.var.admin;
    // #3494: a copy of today's directory is hundreds of megabytes. Read whole, it is more than this
    // isolate holds and more than one RPC carries, so where the store and the host both page, the
    // restore reads one page at a time and the host stages each. A host or store without pages
    // restores whole, as before.
    const pages = store.pages && admin.restoreDirectoryPaged ? await store.pages({ capturedAt: body.capturedAt }) : undefined;
    const dump = pages === undefined ? await store.get({ capturedAt: body.capturedAt }) : null;
    if (pages === null || (pages === undefined && !dump)) return refuse(c, 'not_found', `no directory backup at ${body.capturedAt}`);
    const actor = c.get('actor');
    const live = await admin.listTenants(actor, { limit: 1 });
    if (live.length > 0 && !body.overwrite) {
      return refuse(
        c,
        'conflict',
        'the directory is not empty — a restore REPLACES it, so anything created ' +
          'since this copy was taken would be lost; pass overwrite=true to confirm',
      );
    }
    if (pages) {
      const names = new Set<string>();
      let read = 0;
      await admin.restoreDirectoryPaged!(actor, {
        capturedAt: body.capturedAt,
        // The guard above is read before the pages; the host judges the consent again when it
        // replaces the directory, so a tenant created while they were read is not dropped unasked.
        overwrite: body.overwrite === true,
        pages: (async function* () {
          for await (const page of pages) {
            for (const t of page) names.add(t.name);
            read++;
            yield page;
          }
        })(),
      });
      return c.json({ capturedAt: body.capturedAt, tables: names.size, pages: read });
    }
    await admin.restoreDirectory(actor, dump!);
    return c.json({ capturedAt: dump!.capturedAt, tables: dump!.tables.length });
  });

  // -- one-time repair of previews that kept a production serving pin (#1724) --------------
  // A preview adopted onto its vertical's serving script before #1731 still routes by
  // `COALESCE(servingRef, deploymentRef)`, so it serves production code while its binding
  // names the version it was pushed from. #1962 heals one on its next `scope bind`; this is
  // the pass over the previews nobody binds again. It is the SAME act a bind runs, with the
  // version the preview is already bound to as its target: carry the data off the serving
  // script into that version's own script, bind it, then clear the pin. A pin that fails to
  // clear leaves the route where the data still is, and the next pass carries again.
  //
  // Staff only, by default-deny: the path is on neither `BUILDER_ROUTES` nor
  // `TENANT_ROUTES`, so a builder's push token and a tenant credential both 403 before the
  // handler runs. (A fleet-wide walk is the wrong shape for either, even a tenant's own.)
  //
  // Paged and resumable like every fleet walk here: a pass reads one page of ACTIVE
  // directory rows after `cursor` and repairs at most `limit` previews from it, answering
  // `nextCursor` until the fleet is exhausted. Bounded by `limit` because each repair is a
  // data move between two Durable Objects. A scope that fails is reported and the pass
  // moves on, so one bad preview cannot hold the rest; it is still pinned, so the next walk
  // from the start visits it again. A healed preview is no longer a candidate, which is
  // what makes a re-run a no-op. `dryRun` lists the candidates and touches nothing.
  const REPAIR_SCAN_PAGE = 500;
  const repairServingPinsBody = z
    .object({
      cursor: scopeIdSchema.optional(),
      limit: z.number().int().min(1).max(100).default(25),
      dryRun: z.boolean().default(false),
    })
    .strict();
  type PinRepairOutcome =
    | { repaired: { from: string; to: string; tables: number } }
    | { skipped: string };
  const repairPreviewServingPin = async (c: ReqCtx, scope: Scope): Promise<PinRepairOutcome> => {
    const actor = c.get('actor');
    const versionId = scope.verticalVersionId;
    if (!scope.vertical || !versionId) return { skipped: 'the preview is bound to no version' };
    // Without its own script the version has nowhere to receive the data, and clearing the pin
    // would strand it on the serving script.
    const bound = await c.var.admin.getVersion(actor, versionId, scope.vertical);
    if (!bound?.deploymentRef) return { skipped: `version ${versionId} has no script of its own` };
    // The carry and the tail a legacy preview's `scope bind` runs too. The bind expects the
    // version this pass read, so a push that re-pointed the preview since it was listed wins.
    const recarry = () => carryOntoVersion(c, scope, versionId, { dropServingRef: true });
    const carried = await recarry();
    await bindAfterCarry(c, scope, versionId, carried, { clearServingRef: true, recarry });
    return { repaired: { from: carried?.from ?? scope.servingRef!, to: bound.deploymentRef, tables: carried?.tables ?? 0 } };
  };
  app.post('/previews/repair-serving-pins', async (c) => {
    if (!options.resolveVerticalVersion || !options.resolveVerticalRef) {
      return refuseStatus(c, 501, 'repairing serving pins needs dispatch resolution for both ends');
    }
    const { cursor, limit, dryRun } = await readJsonBody(c, repairServingPinsBody);
    const actor = c.get('actor');
    const page = await c.var.admin.listScopes(actor, { status: ['active'], cursor, limit: REPAIR_SCAN_PAGE });
    const repaired: { tenantId: string; scopeId: string; from: string; to: string; tables: number }[] = [];
    const candidates: { tenantId: string; scopeId: string; servingRef: string }[] = [];
    const skipped: { tenantId: string; scopeId: string; reason: string }[] = [];
    const failed: { tenantId: string; scopeId: string; status: number; error: string }[] = [];
    let last: string | undefined = cursor;
    let handled = 0;
    let stopped = false;
    for (const scope of page) {
      if (scope.kind !== 'preview' || !scope.servingRef) {
        last = scope.id;
        continue;
      }
      if (handled >= limit) {
        stopped = true;
        break;
      }
      handled += 1;
      last = scope.id;
      const at = { tenantId: scope.tenantId, scopeId: scope.id };
      if (dryRun) {
        candidates.push({ ...at, servingRef: scope.servingRef });
        continue;
      }
      try {
        const outcome = await repairPreviewServingPin(c, scope);
        if ('skipped' in outcome) skipped.push({ ...at, reason: outcome.skipped });
        else repaired.push({ ...at, ...outcome.repaired });
      } catch (e) {
        // The status the app's error boundary would have answered, so a host refusal (a push
        // re-pointed the preview since it was listed) reads as a 412 and not as a platform fault.
        const { status } = mapError(e);
        const message = e instanceof Error ? e.message : String(e);
        if (status >= 500 && status !== 501) {
          recordFailure({
            actor,
            operation: 'preview.repair-serving-pin',
            stage: 'repair',
            tenantId: scope.tenantId,
            scopeId: scope.id,
            vertical: scope.vertical,
            version: scope.verticalVersionId,
            status,
            message,
          }, e);
        }
        failed.push({ ...at, status, error: message });
      }
    }
    // Exhausted only when the page ran short: a full page may be followed by more rows.
    const nextCursor = stopped || page.length === REPAIR_SCAN_PAGE ? (last ?? null) : null;
    return c.json({ dryRun, repaired, candidates, skipped, failed, nextCursor });
  });

  /**
   * Mark one scope a copy in the vertical that holds it (#2005), if its directory record says it
   * is not primary, and log it. The one step behind the repair below and every reactivation, so
   * the two classify a scope the same way:
   *
   * - a primary is never marked (`skip`), and the vertical refuses one anyway;
   * - a scope bound to no vertical runs no module code, so nothing reads a marker (`skip`);
   * - a CO-LOCATED scope (no script of its own: an embedded vertical, a self-host) runs on a host
   *   that reads the directory, so it needs none (`skip`);
   * - a HOSTED scope (a serving script, or a bound version with a script) that does not resolve
   *   is unfinished work (`fail`), never a skip: it can resolve later with no marker.
   */
  type CopyMarkStep =
    | { done: 'marked' | 'already' }
    | { skip: string }
    | { fail: { status: number; error: string } };
  const markScopeIfCopy = async (c: ReqCtx, scope: Scope): Promise<CopyMarkStep> => {
    const actor = c.get('actor');
    if (isPrimaryScope(scope)) return { skip: 'primary: an install is never marked' };
    if (!scope.vertical) return { skip: 'bound to no vertical: no module code runs, so nothing reads the marker' };
    const vertical = await verticalForScope(c, scope);
    if (!vertical) {
      const hosted =
        scope.servingRef !== null && scope.servingRef !== undefined
          ? true
          : scope.verticalVersionId
            ? Boolean((await c.var.admin.getVersion(actor, scope.verticalVersionId, scope.vertical))?.deploymentRef)
            : false;
      return hosted
        ? { fail: { status: 503, error: 'no deployment resolves for this hosted scope, so its copy marker was not written' } }
        : { skip: 'co-located: the host that runs this scope reads the directory, so it needs no marker' };
    }
    const { marked } = await vertical.markCopy(scope.id, { kind: scope.kind, forkedFrom: scope.forkedFrom });
    await c.var.admin.recordCopyMark(actor, {
      action: 'mark',
      tenantId: scope.tenantId,
      scopeId: scope.id,
      outcome: marked ? 'marked' : 'already',
    });
    return { done: marked ? 'marked' : 'already' };
  };

  // -- one-time repair: mark every existing copy as one, in its own storage (#2005) --------
  // A CP-less hosted vertical has no directory, so it reads a scope's own copy-origin row to
  // hold a preview's or a fork's executors inert. Every copy carries that row since #2005, and
  // every carry onto a non-primary scope stamps it (`restoreCarryingSwitches`) — but a copy
  // made before either, never carried since, holds none and would read as an install there.
  // This is the pass over those: for each scope the directory says is not primary, ask the
  // vertical that holds it to stamp the marker (idempotent there), and log the outcome. Active,
  // suspended and archived scopes alike: a suspended or archived copy can be reactivated, and a
  // reactivation stamps too (`markScopeIfCopy` in the lifecycle routes), so neither path brings
  // an unmarked copy back to life. A hosted scope that does not resolve is FAILED, not skipped.
  //
  // Staff only, by default-deny, like the serving-pin repair: the path is on neither
  // `BUILDER_ROUTES` nor `TENANT_ROUTES`. Paged and resumable the same way — one page of
  // ACTIVE directory rows after `cursor`, at most `limit` scopes marked from it, `nextCursor`
  // until the fleet is exhausted. A scope that fails is reported and the pass moves on; it is
  // still unmarked, so the next walk visits it again, and a marked one answers `already`.
  // `dryRun` lists the candidates and touches nothing. An install is never a candidate.
  const markCopiesBody = z
    .object({
      cursor: scopeIdSchema.optional(),
      limit: z.number().int().min(1).max(200).default(50),
      dryRun: z.boolean().default(false),
    })
    .strict();
  app.post('/scopes/mark-copies', async (c) => {
    const { cursor, limit, dryRun } = await readJsonBody(c, markCopiesBody);
    const actor = c.get('actor');
    const page = await c.var.admin.listScopes(actor, {
      status: ['active', 'suspended', 'archived'],
      cursor,
      limit: REPAIR_SCAN_PAGE,
    });
    const marked: { tenantId: string; scopeId: string }[] = [];
    const already: { tenantId: string; scopeId: string }[] = [];
    const candidates: { tenantId: string; scopeId: string }[] = [];
    const skipped: { tenantId: string; scopeId: string; reason: string }[] = [];
    const failed: { tenantId: string; scopeId: string; status: number; error: string }[] = [];
    let last: string | undefined = cursor;
    let handled = 0;
    let stopped = false;
    for (const scope of page) {
      if (isPrimaryScope(scope)) {
        last = scope.id;
        continue;
      }
      if (handled >= limit) {
        stopped = true;
        break;
      }
      handled += 1;
      last = scope.id;
      const at = { tenantId: scope.tenantId, scopeId: scope.id };
      if (dryRun) {
        candidates.push(at);
        continue;
      }
      try {
        const step = await markScopeIfCopy(c, scope);
        if ('skip' in step) skipped.push({ ...at, reason: step.skip });
        else if ('fail' in step) failed.push({ ...at, ...step.fail });
        else (step.done === 'marked' ? marked : already).push(at);
      } catch (e) {
        const { status } = mapError(e);
        failed.push({ ...at, status, error: e instanceof Error ? e.message : String(e) });
      }
    }
    const nextCursor = stopped || page.length === REPAIR_SCAN_PAGE ? (last ?? null) : null;
    return c.json({ dryRun, marked, already, candidates, skipped, failed, nextCursor });
  });

  // The correction for a MISTAKEN copy marker (#2005): a scope the directory says IS primary,
  // marked by a misclassification, a race or an operator, or restored from another scope's backup
  // before #2009 split the two facts, whose executors a CP-less host would otherwise hold inert
  // for good. One scope at a time, staff only by default-deny (the path is on neither allowlist),
  // logged as `clearScopeCopyMark`. Refused for a scope the directory calls a copy. Clears the
  // classification only: the events a load brought in stay marked, so they never run here.
  app.post('/tenants/:tenantId/scopes/:scopeId/clear-copy-mark', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    if (!isPrimaryScope(scope)) {
      return refuse(c, 'conflict', 'clear-copy-mark refused: the directory says this scope is a copy (a preview or a fork)');
    }
    const vertical = await verticalForScope(c, scope);
    if (!vertical) return refuseStatus(c, 501, await diagnoseUnboundScope(c.var.admin, actor, scope));
    const { cleared } = await vertical.clearCopyMark(scopeId, { kind: scope.kind, forkedFrom: scope.forkedFrom });
    await c.var.admin.recordCopyMark(actor, { action: 'clear', tenantId, scopeId, outcome: cleared ? 'cleared' : 'absent' });
    return c.json({ cleared });
  });

  // Reap an ARCHIVED primary scope (control-plane.md §4.4): free its DO storage —
  // Cloudflare never garbage-collects a Durable Object, so a deleted app's bytes persist
  // forever otherwise — while keeping the directory row as a tombstone. A POST verb, not
  // DELETE: DELETE means "remove the record" (and is already the fork hard-delete above),
  // whereas reap KEEPS the row and just moves it to `reaped`. Staff/service only — not in
  // BUILDER_ROUTES. The archived-only refusal is surfaced HERE before any delegation (the
  // vertical must never be asked to wipe a live scope) and re-checked below the seam by
  // reapScope. Same storage-before-row ordering as deleteSnapshot: the vertical wipes its
  // co-located DO first, then the in-process reapScope flips the status and audits.
  // #1334 — reopen one scope's drained events so the Tier-2 drain ships them again: the
  // rebuild path for a lake table that was dropped (a Pipelines stream cannot change its
  // schema in place, so a new column means a new table, and every stamped row would
  // otherwise be history the drain never offers again). Staff/service only — deliberately
  // absent from BUILDER_ROUTES: it re-exports a tenant's payloads, and nothing a builder
  // does should be able to cause that. `scripts/lake-redrain.mjs` walks the fleet with it.
  app.post('/tenants/:tenantId/scopes/:scopeId/redrain-events', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const parsed = redrainEventsInput.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return refuse(c, 'validation_failed', 'body must be { drainedBefore: <ISO 8601 instant> } — the end of the window to reopen');
    }
    // Refused at the door rather than left to the adapters: an instant in the future
    // reopens rows the drain shipped AFTER the rebuild, which is exactly the double-write
    // the required instant exists to prevent. Host code, so it may read the real clock.
    if (Date.parse(parsed.data.drainedBefore) > Date.now()) {
      return refuse(
        c,
        'validation_failed',
        `drainedBefore ${parsed.data.drainedBefore} is in the future — it would reopen rows ` +
          'already shipped to the rebuilt table. Pass the instant the old table stopped receiving.',
      );
    }
    // The input schema also carries `countOnly` (#1545), and this route does not honour it:
    // its answer (`redrained`, `more`) is a statement that rows moved. Ignoring the field
    // silently would be the exact failure the separate count route exists to prevent — a
    // caller asking for a rehearsal and getting a reopen — so it is REFUSED here and the
    // caller is told where counting lives. Refused whatever its value: on this route the
    // field has no meaning at all, and "accepted when false" is a rule nobody can rely on.
    if (parsed.data.countOnly !== undefined) {
      return refuse(c, 'validation_failed', 'countOnly is not honoured here — POST the same body to …/redrain-count for a read-only count');
    }
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    // The instant alone, never `parsed.data`, so the field cannot reach the adapter from
    // this door even if the refusal above is ever relaxed.
    const redrained = await c.var.admin.redrainEvents(actor, tenantId, scopeId, {
      drainedBefore: parsed.data.drainedBefore,
    });
    // `more` rather than silence: the verb reopens a bounded batch, so a caller that posts
    // once can be holding a partial reopen. Saying so is what stops it reading as a finished
    // window — the operator (or `pnpm lake:redrain`) posts again until `redrained` is 0.
    return c.json({ redrained, more: redrained >= REDRAIN_BATCH, drainedBefore: parsed.data.drainedBefore });
  });

  // #1545 — how many rows the route above WOULD reopen, reopening none of them: what a dry
  // run is run to learn, and what nothing could answer before. Staff/service only for the
  // same reason as the reopen (absent from BUILDER_ROUTES, which is default-deny), even
  // though it changes nothing: the number is a fact about one tenant's history.
  //
  // Its own path rather than a `countOnly` field on the POST above, which is how the flag
  // travels everywhere BELOW this door. `scripts/lake-redrain.mjs` runs from a checkout
  // against a control plane deployed on its own clock, so the script is routinely newer
  // than the route. A field an older route does not know is stripped by its Zod parse —
  // and that route would reopen the window and answer `{ redrained: N }`, which a dry run
  // would print as its count. A path it does not serve 404s, and nothing moves.
  //
  // No `more`: the count is unbounded (an aggregate materialises no rows), so it answers
  // for the whole window in one call and there is no second page to hint at.
  app.post('/tenants/:tenantId/scopes/:scopeId/redrain-count', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const parsed = redrainEventsInput.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return refuse(c, 'validation_failed', 'body must be { drainedBefore: <ISO 8601 instant> } — the window to count');
    }
    // The same future refusal as the reopen. A count of a window that has not closed yet
    // is not dangerous, it is meaningless — and a dry run whose instant this door accepts
    // and the real run rejects would be the worst kind of rehearsal.
    if (Date.parse(parsed.data.drainedBefore) > Date.now()) {
      return refuse(
        c,
        'validation_failed',
        `drainedBefore ${parsed.data.drainedBefore} is in the future — it would count rows ` +
          'already shipped to the rebuilt table. Pass the instant the old table stopped receiving.',
      );
    }
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const redrainable = await c.var.admin.redrainEvents(actor, tenantId, scopeId, {
      drainedBefore: parsed.data.drainedBefore,
      countOnly: true,
    });
    return c.json({ redrainable, drainedBefore: parsed.data.drainedBefore });
  });

  // #1334 — one tenant's events from the Tier-2 lake, through the gateway that scopes them
  // (`lake-gateway.ts`): the tenant is this path segment and nothing else, the filters are a
  // closed `.strict()` list with no tenant in it, and a row of any other tenant fails the
  // read whole. Envelope only: erasure reaches only the lake rows the drain sealed (#3464), so no payload.
  //
  // Staff, and a team's own credential (TENANT_ROUTES, path-pinned). The dashboard checks
  // `dashboard:read-event-lake` before it calls. A team's read must name a window of at most
  // `LAKE_TEAM_WINDOW_DAYS` (`teamWindowRefusal`): nothing below the gateway prunes by tenant,
  // so the window is what bounds the scan. Builders stay refused (not in BUILDER_ROUTES).
  //
  // K-24: the access row is written AFTER the engine answers and BEFORE anything is
  // returned, and a failed write fails the request — rows whose disclosure went unrecorded
  // are what the access log exists to prevent. A refused or failed query discloses nothing
  // and leaves no row.
  app.get('/tenants/:tenantId/lake/events', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    if (!options.lakeQuery) {
      return refuseStatus(c, 501, 'the Tier-2 lake is not queryable on this control plane');
    }
    const parsed = lakeEventsInput.safeParse(c.req.query());
    if (!parsed.success) {
      // `errors` is the declared member (#113); `issues`, zod's own shape, is what this route
      // answered before it and stays for the clients that read it. Carried rather than built by
      // `coded`, which would answer a field list with its canonical sentence instead of this one.
      return refuse(c, 'validation_failed', 'invalid lake query', {
        errors: validationIssuesFrom(parsed.error),
        issues: parsed.error.issues.map((i) => ({ path: i.path, message: i.message })),
      });
    }
    if (c.get('principal').kind === 'tenant') {
      const refusal = teamWindowRefusal(parsed.data, Date.now());
      if (refusal) return refuse(c, 'validation_failed', refusal);
    }
    let page;
    try {
      page = await queryLakeEvents(options.lakeQuery, tenantId, parsed.data);
    } catch (err) {
      if (err instanceof LakeQueryError) return refuseStatus(c, 502, err.message);
      throw err;
    }
    // The filters, not the page: the same projection every other read logs.
    const { cursor: _cursor, limit: _limit, ...filters } = parsed.data;
    await c.var.admin.recordDelegatedRead(c.get('actor'), {
      method: 'lakeEvents',
      tenantId,
      scopeId: parsed.data.scopeId ?? null,
      params: filters,
      resultCount: page.events.length,
    });
    return c.json(page);
  });

  app.post('/tenants/:tenantId/scopes/:scopeId/reap', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    // Body is optional so the bare `POST …/reap` every existing caller sends still
    // parses; `backup` tri-states on purpose (see the ordering comment below).
    const { backup: wantsBackup } = await readJsonBody(c, reapScopeBody);
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    // #2995 (K-64): a child does not outlive its parent. Its children are reaped first, each through
    // the same sequence as the parent, and every refusal below is judged over all of them before
    // anything is backed up or wiped. A crash part-way leaves the parent archived over fewer
    // children; this route run again finishes it.
    const family = [...(await unreapedChildrenOf(c.var.admin, actor, tenantId, scopeId)), scope];
    for (const member of family) {
      if (member.status !== 'archived') {
        const what = member.id === scopeId ? `scope ${scopeId}` : `child ${member.id} of scope ${scopeId}`;
        return refuse(c, 'conflict', `${what} is ${member.status}, not archived — only an archived scope may be reaped`);
      }
      // Refuse a scope that still resolves a hostname BEFORE any delegation — the vertical's
      // `deleteScope` below wipes the hosted DO's bytes, so this must gate ahead of it, not
      // only in `reapScope` after. A serving app always holds a bound name; unbind it first.
      // (This route is the interactive per-scope reap; the tenant-teardown route forces past
      // the same guard because releasing every name is the point there.)
      const boundNames = await c.var.admin.listHostnames(actor, { scopeId: member.id, limit: 1 });
      if (boundNames.length > 0) {
        return refuse(
          c,
          'conflict',
          `scope ${member.id} still resolves hostname '${boundNames[0]!.hostname}' — ` +
            `unbind it before reaping (reap wipes storage and cannot be undone)`,
        );
      }
    }
    // The recoverable copy, BEFORE any byte is wiped (#493). Ordering is the whole
    // guarantee: `backupScope` has to have resolved — durably stored — before
    // `deleteScope` runs, so a store that throws (or is missing when one was asked for)
    // aborts the reap with the scope intact. `backup: false` is the explicit "I accept an
    // unrecoverable wipe"; omitting it backs up when a store is configured and proceeds
    // without one when the platform has none. #2995: one copy per scope, children included,
    // all of them before the first wipe.
    //
    // Its own try/catch, OUTSIDE the reap's: a backup failure and a reap failure are
    // different facts to an operator, and collapsing a dead bucket into the generic 500
    // would read as "the reap broke" when the scope is in fact untouched (#321's lesson).
    const backups = new Map<string, ScopeBackup>();
    if (!(wantsBackup === false || (wantsBackup === undefined && !options.scopeBackups))) {
      for (const member of family) {
        const fenced = await refuseBackupOfFenced(c, member);
        if (fenced) return relayRefusal(c, fenced);
      }
      for (const member of family) {
        try {
          backups.set(member.id, await backupScope(c, tenantId, member));
        } catch (e) {
          if (e instanceof ControlPlaneError) {
            return relayRefusal(c, e);
          }
          return refuseStatus(
            c,
            502,
            'backup failed — the scope was NOT reaped and its data is intact; ' +
              'retry, or reap with backup=false to accept an unrecoverable wipe',
            { detail: e instanceof Error ? e.message : String(e) },
          );
        }
      }
    }
    // #3261, D-72: a managed tenant's scope takes its client and place at its manager's
    // auth-servers with it, before its bytes go, so a failure leaves the scope as it was.
    try {
      // By this point the backup contract has resolved (a copy landed, or the caller
      // explicitly declined one), so stranding is a bookkeeping fact, not data loss.
      let storageStranded = false;
      for (const member of family) {
        if (await reapScopeStorage(c, member, { outlives: true }, { managed: true })) storageStranded = true;
        const copy = backups.get(member.id);
        await c.var.admin.reapScope(actor, tenantId, member.id, {
          ...(copy ? { backupRef: backupRefOf(copy) } : {}),
        });
      }
      const reaped = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
      const children = family.filter((m) => m.id !== scopeId).map((m) => ({ scopeId: m.id, backup: backups.get(m.id) ?? null }));
      return c.json({
        ...reaped,
        backup: backups.get(scopeId) ?? null,
        ...(children.length ? { children } : {}),
        ...(storageStranded ? { storageStranded: true } : {}),
      });
    } catch (e) {
      if (e instanceof ManagedSignInIncomplete) return refuseStatus(c, 502, ...notReapedForSignIn(e));
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e);
      }
      throw e;
    }
  });

  // The governed pull (preview-and-snapshots.md §6/§8) — the ONE route that
  // deliberately hands scope BYTES to the caller, which is why every §6 layer sits
  // on it: staff-only (not in BUILDER_ROUTES), K-3 cross-checked, K-24 audited (the
  // exportScope access-log entry), jurisdiction-gated, and MASKED by default —
  // `?full=true` is the explicit break-glass. Dumps are JSON-safe today (no BLOB
  // columns exist in any schema); a vertical that adds one needs an encoding here.
  app.get('/tenants/:tenantId/scopes/:scopeId/export', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    // Residency (K-7/K-32): jurisdiction pins EXECUTION, not just storage. A pull
    // lands the data on a machine outside the platform's control, so anything
    // pinned tighter than `global` is refused until a compliant path exists.
    if (scope.jurisdiction !== 'global') {
      return refuse(
        c,
        'forbidden',
        `scope ${scopeId} is pinned to '${scope.jurisdiction}' — a local pull would ` +
          `move its data outside that jurisdiction; refused (K-32, preview-and-snapshots.md §6)`,
      );
    }
    const full = c.req.query('full') === 'true';
    try {
      // The canonical export first: it writes the K-24 access-log entry and is the
      // bytes when the host is co-located. When the scope's data lives in a vertical
      // deployment, its dump OVERLAYS the (placeholder) tables — audit stays on the
      // one canonical path either way.
      const dump = await c.var.admin.exportScope(actor, tenantId, scopeId);
      const vertical = await verticalForScope(c, scope);
      const tables = vertical ? await vertical.exportScope(scopeId) : dump.tables;
      if (full) {
        // Store tables are opaque. The platform reads them from the store script (#2207); a
        // store it cannot name or reach refuses the pull rather than omitting it.
        const stores = (await exportPlatformStores(c, scope)) ?? dump.stores;
        return c.json({ ...dump, tables, stores, masked: false });
      }
      // One pseudonymizer for the whole response (#1034): the same customer has to read
      // the same in their own row, in every event payload that quoted them, and in the
      // timeline — a per-table generator would break exactly the joins that make a
      // masked copy worth pulling.
      const mask = await createPseudonymizer(options.maskSalt ?? crypto.randomUUID());
      // A masked pull cannot see inside a scope store, so it ships none rather than
      // the raw tables beside pseudonymized scope rows.
      return c.json({ ...dump, tables: await maskDump(tables, mask), stores: [], masked: true });
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e);
      }
      throw e;
    }
  });

  // -- tenant export (#36) ----------------------------------------------------
  //
  // GDPR Art. 20 portability, and the escrow handover: one tenant, whole, in one file.
  //
  // Composed ENTIRELY from the sanctioned reads above — `listScopes`, `listOrgs`,
  // `listMembers`, `listRoles`, `listEntitlements`, `listIdentityLinks`,
  // `listHostnames`, the store ledgers, `listConnections`, `exportScope`. That is the
  // constraint the design puts on this route, not an implementation preference:
  // control-plane.md §7 says the control plane must not acquire a back door into scope
  // databases, and the only sanctioned path is the audited admin surface. An export
  // that reached past it would BE the back door — and every read here is already
  // K-24 access-logged, so the trail is a property of the parts.
  //
  // It is deliberately NOT the same shape as a directory dump (#40): that one is raw
  // tables for recovery, this one is the platform's documented vocabulary for a reader
  // who does not know the schema. Only the per-scope `data` is raw, because that is the
  // half that has to be reloadable.
  app.get('/tenants/:tenantId/export', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const actor = c.get('actor');
    const tenant = await c.var.admin.getTenant(actor, tenantId);
    if (!tenant) return refuse(c, 'not_found', `unknown tenant: ${tenantId}`);

    // Every scope, tombstones included: an archived or reaped scope is part of the
    // tenant's history, and an export that quietly dropped them would misrepresent what
    // the tenant was. Their DATA is a different question, handled below.
    const scopes = await c.var.admin.listScopes(actor, { tenantId });

    // Residency (K-7/K-32), checked across the WHOLE tenant before anything is read: an
    // export lands on a machine outside the platform's control, so one pinned scope
    // taints the file. Refused as a unit rather than silently exporting the global
    // scopes and omitting the pinned ones — a partial export that does not say it is
    // partial is the failure mode worth avoiding.
    const pinned = scopes.filter((s) => s.jurisdiction !== 'global');
    if (pinned.length > 0) {
      return refuse(
        c,
        'forbidden',
        `tenant ${tenantId} has ${pinned.length} scope(s) pinned to a jurisdiction ` +
          `(${[...new Set(pinned.map((s) => s.jurisdiction))].join(', ')}) — an export would ` +
          `move that data out of the region it was promised; refused (K-32). Export the ` +
          `global scopes individually, or wait for a per-jurisdiction path.`,
      );
    }

    const full = c.req.query('full') === 'true';
    try {
      const orgs = await c.var.admin.listOrgs(actor, tenantId);
      // Revoked memberships included: K-21 makes a removal a tombstone precisely because
      // "was a member until March" is the fact an audit asks for.
      const members = (
        await Promise.all(
          orgs.map((o) => c.var.admin.listMembers(actor, tenantId, o.id, { includeRevoked: true })),
        )
      ).flat();
      const [roles, entitlements, identityLinks, hostnames, stores, blobStores, connections] =
        await Promise.all([
          c.var.admin.listRoles(actor, { tenantId }),
          c.var.admin.listEntitlements(actor, tenantId),
          c.var.admin.listIdentityLinks(actor, tenantId),
          c.var.admin.listHostnames(actor, { tenantId }),
          c.var.admin.listTenantStores(actor, { tenantId }),
          c.var.admin.listBlobStores(actor, { tenantId }),
          c.var.admin.listConnections(actor, { tenantId }),
        ]);

      // Scope DATA, from the same delegation the per-scope export route uses: the
      // canonical `exportScope` writes the audit entry and is the bytes when co-located;
      // a vertical-held scope's real tables overlay it. A reaped scope has no storage
      // left to read, so it is skipped here while its RECORD stays above — the tombstone
      // is honest, an error would not be.
      // ONE pseudonymizer for the whole export (#1034), shared by the directory half
      // and every scope's tables: the person named in `members` has to read the same in
      // the scope row that references them and in the event payload that quoted them.
      const mask = full ? undefined : await createPseudonymizer(options.maskSalt ?? crypto.randomUUID());
      const live = scopes.filter((s) => s.status !== 'reaped');
      const data: ScopeDump[] = [];
      for (const scope of live) {
        const dump = await c.var.admin.exportScope(actor, tenantId, scope.id);
        const vertical = await verticalForScope(c, scope);
        const tables = vertical ? await vertical.exportScope(scope.id) : dump.tables;
        data.push({
          ...dump,
          tables: mask ? await maskDump(tables, mask) : tables,
          // A scope store's tables are opaque, so the pseudonymizer cannot see inside them.
          // A masked export omits them rather than shipping them unmasked. A full one reads them
          // where they live, as a backup does (#2207): the host's own dump has none on the hosted
          // plane, and a store that cannot be named refuses the export rather than leave it out.
          stores: mask ? [] : ((await exportPlatformStores(c, scope)) ?? dump.stores),
        });
      }

      // The admin log is FULL-only (#36): it records what STAFF did, so it is not the
      // customer's Art. 20 data, and it carries staff actor ids and internal action
      // names. An escrow or a dispute needs it, which is why break-glass reaches it
      // rather than nothing reaching it.
      // K-70: once the directory keeps a window, the history before it is the lake's.
      const adminLog = full ? await readWholeAdminLog(adminLogHistoryDeps(c.var.admin, actor), { tenantId }) : null;

      const body: TenantExport = {
        tenantId,
        capturedAt: new Date().toISOString(),
        masked: !full,
        tenant: mask ? (await maskRecords([tenant], mask))[0]! : tenant,
        scopes: mask ? await maskRecords(scopes, mask) : scopes,
        orgs: mask ? await maskRecords(orgs, mask) : orgs,
        members: mask ? await maskRecords(members, mask) : members,
        // Roles, entitlements and hostnames are configuration rather than personal data,
        // so they read the same in both fidelities — but they still go through the sweep,
        // because deciding per-collection what "cannot contain PII" means is exactly the
        // assumption that ages badly. One rule, applied everywhere.
        roles: mask ? await maskRecords(roles, mask) : roles,
        entitlements: mask ? await maskRecords(entitlements, mask) : entitlements,
        // Identity links are the sharpest item here: `externalId` is usually an email.
        identityLinks: mask ? await maskRecords(identityLinks, mask) : identityLinks,
        hostnames: mask ? await maskRecords(hostnames, mask) : hostnames,
        stores: [...stores, ...blobStores].map((s) => ({
          kind: s.kind,
          vertical: s.vertical,
          binding: s.binding,
          ref: s.ref,
          createdAt: s.createdAt,
        })),
        connections: mask ? await maskRecords(connections, mask) : connections,
        adminLog,
        data,
      };
      return c.json(body);
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e);
      }
      throw e;
    }
  });

  // The write half of the governed pull (§8) — load a dump INTO an existing scope:
  // restore a backup, back out to a snapshot, or land a locally-built world on a
  // hosted app. Staff, and a tenant's own credential (TENANT_ROUTES, path-pinned): the
  // dashboard's Import sends a file a team owner or admin uploaded (#2573), the dashboard
  // asking that role, since this plane sees the credential, not the person. Builders are
  // refused (not in BUILDER_ROUTES). The dump is input, judged on load. No jurisdiction
  // gate: this is ingress — the data ENTERS the scope's pinned region, it never
  // leaves one. Mirrors the export's delegation shape: the canonical `restoreScope`
  // writes the audit row (and the co-located bytes); when the scope's data lives in
  // a vertical deployment, the same dump is then loaded THERE — the bytes the router
  // actually serves. (Yes, that stores the dump twice in delegated mode; the
  // placeholder copy is the price of one canonical audited path, same as export.)
  /** #1869: the optional re-point hint a restore body may carry beside the dump. */
  const restoreSourceHint = z.object({ sourceScopeId: scopeIdSchema.optional() });

  /** D-69 (#2854): the body a held backup's restore may carry, the scope the backup was taken of. */
  const heldBackupRestoreBody = z.object({ sourceScopeId: scopeIdSchema.optional() }).strict();
  /** The source a held backup's restore names, or why its body is refused. No body names none. */
  const heldBackupSourceOf = async (c: Context<{ Variables: Vars }>): Promise<{ sourceScopeId?: ScopeId } | { refused: string }> => {
    const text = await c.req.text();
    if (text.trim() === '') return {};
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return { refused: 'a backup restore takes no body, or { "sourceScopeId": "<scope>" }' };
    }
    const parsed = heldBackupRestoreBody.safeParse(raw);
    if (!parsed.success) return { refused: 'a backup restore takes no body, or { "sourceScopeId": "<scope>" }' };
    return parsed.data.sourceScopeId === undefined ? {} : { sourceScopeId: parsed.data.sourceScopeId };
  };

  app.post('/tenants/:tenantId/scopes/:scopeId/restore', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const fenced = await refuseStoresFenced(c, scope);
    if (fenced) return relayRefusal(c, fenced);
    // #2854: a backup's restore staging in a job holds the scope's store stages, which this load's own
    // stages would drop, so it waits for that one to end.
    const restoring = await options.storeMoveJobs?.get(storeMoveJobId('store-restore', tenantId, scopeId));
    if (restoring && storeMoveJobAt(restoring, Date.now()).status === 'copying') {
      return refuseStatus(c, 409, `a restore of backup ${restoring.spec.restore?.capturedAt} into scope ${scopeId} is staging its stores; restore again once it is done`);
    }
    const raw: unknown = await c.req.json();
    const dump = scopeDump.parse(raw);
    // #1869: where the uploaded file says it came from, when the caller had to set the dump's
    // own `scopeId` to something else. A hint for the grant re-point ONLY: the dump's
    // `tenantId`/`scopeId` below still choose the keys that open its sealed payloads.
    const { sourceScopeId: sourceHint } = restoreSourceHint.parse(raw);
    // A backup with no tables is not a scope dump — name that plainly rather than letting
    // the empty replay reach the checker and surface as a bare `internal error` (#321).
    if (dump.tables.length === 0) {
      return refuseStatus(c, 422, 'restore refused: the backup has no tables — not a scope dump');
    }
    // #2207: the dump's stores against the destination's declaration, before anything is written.
    if (options.platformScopeStores) {
      try {
        await refuseUndeclaredDumpStores(c, scope, dump.stores);
      } catch (e) {
        if (e instanceof ControlPlaneError) return relayRefusal(c, e);
        throw e;
      }
    }
    try {
      // Belt and braces for #37: a caller who fetched the object bytes by some other route
      // may POST a still-sealed dump, and a scope restored full of ciphertext is a silent
      // data-loss bug. `openDump` skips cells that are not sealed, so a plaintext dump —
      // the normal case, since the GET above already opened it — costs one pass and
      // changes nothing.
      //
      // Opened against the dump's OWN provenance, not the destination. Subject keys are
      // keyed by (scope, subject), so a copy of scope A landing in scope B — a backout onto
      // a different scope, a world loaded sideways — must be opened with A's keys. Using
      // the destination's would find no key, null every payload, and call it a restore.
      const tables = await openDump(dump.tables, sealerFor(c, tenantIdSchema.parse(dump.tenantId), scopeIdSchema.parse(dump.scopeId)));
      return c.json(await loadIntoScope(c, scope, { header: dump, tables, sourceHint }));
    } catch (e) {
      return restoreFailed(c, scope, e);
    }
  });

  // Restore a held backup into its scope, read from the store here rather than handed in (#2839):
  // a backup stored in parts is staged at the deployment one entry at a time, opened with the
  // backup's own provenance, and loaded from the stage, so no call holds the whole backup. One
  // stored whole loads as `POST …/restore` loads a dump, through the same path. Staff-only, as the
  // backup routes are (not in TENANT_ROUTES or BUILDER_ROUTES).
  //
  // D-69 (#2854): `{ sourceScopeId }` restores a backup of another scope of the same tenant into this
  // one, the way out for a reaped or fenced scope whose backup is too large to download whole. The
  // source is read, never written, so its own state does not matter; this scope keeps every refusal
  // a restore into itself has. The load is the same one: the backup's own header names the source, so
  // its sealed payloads open with the source's keys and the erasures replayed are the source's as well
  // as this scope's. With no body, or the source named as this scope, nothing changes.
  app.post('/tenants/:tenantId/scopes/:scopeId/backups/:capturedAt/restore', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const capturedAt = c.req.param('capturedAt');
    const store = options.scopeBackups;
    if (!store) return refuseStatus(c, 501, 'no backup target configured');
    const named = await heldBackupSourceOf(c);
    if ('refused' in named) return refuse(c, 'validation_failed', named.refused);
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const fenced = await refuseStoresFenced(c, scope);
    if (fenced) return relayRefusal(c, fenced);
    // The scope the backup is held under: this one, unless the body names another of the tenant.
    let sourceScopeId: ScopeId = scopeId;
    if (named.sourceScopeId !== undefined && named.sourceScopeId !== scopeId) {
      // K-3: a scope of another tenant reads as unknown, as it does on every route.
      const source = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, named.sourceScopeId);
      if (!source) return refuse(c, 'not_found', `unknown source scope for tenant: (${tenantId}, ${named.sourceScopeId})`);
      if (source.vertical && scope.vertical && source.vertical !== scope.vertical) {
        return refuseStatus(c, 409, `backup ${capturedAt} is of scope ${source.id}, which runs '${source.vertical}', and scope ${scopeId} runs '${scope.vertical}'; restore it into a scope of '${source.vertical}'`);
      }
      sourceScopeId = scopeIdSchema.parse(source.id);
    }
    const held = await store.get({ tenantId, scopeId: sourceScopeId, capturedAt });
    if (!held) return refuse(c, 'not_found', `no backup for scope ${sourceScopeId} at ${capturedAt}`);
    const { header } = held;
    // A backup taken since D-69 holds its stores as store pages; one taken before, inline in its header.
    const pagedStores: RestoreStore[] = held.storeEntries.map((entry) => ({
      binding: entry.binding,
      driver: entry.driver,
      source: { pages: entry.entries, revision: entry.revision, page: (seq: number) => held.storePage(entry, seq) },
    }));
    if (options.platformScopeStores) {
      try {
        await refuseUndeclaredDumpStores(c, scope, [...header.stores, ...pagedStores]);
      } catch (e) {
        if (e instanceof ControlPlaneError) return relayRefusal(c, e);
        throw e;
      }
    }
    const sealer = sealerFor(c, tenantIdSchema.parse(header.tenantId), scopeIdSchema.parse(header.scopeId));
    // D-69 (#2854): stores past one request's budget are staged by a job; the call after it is done
    // finishes the restore here (the scope's load, the commits, the erasure replay). A job for this
    // backup is answered or finished; one for another backup that is still staging refuses this one.
    const jobs = options.storeMoveJobs;
    const jobId = storeMoveJobId('store-restore', tenantId, scopeId);
    let staged: MovedStore[] | undefined;
    let finishing = false;
    if (jobs) {
      const found = await jobs.get(jobId);
      const job = found && storeMoveJobAt(found, Date.now());
      // The same backup is the same source and capture time: two scopes' backups may share a time.
      const same = job?.spec.restore?.capturedAt === capturedAt && job.spec.restore.sourceScopeId === sourceScopeId;
      const giveUp = async (record: StoreMoveJobRecord) => {
        if (options.platformScopeStores && record.moved && record.moved.length > 0) {
          await discardMoves(snapshotEnds(options.platformScopeStores, record.spec.place, record.spec.place), record.moved);
        }
        await jobs.forget(jobId).catch(() => undefined);
      };
      if (job?.status === 'copying') {
        return same
          ? c.json(storeJobAnswer(job, capturedAt), 202)
          : refuseStatus(c, 409, `a restore of backup ${job.spec.restore?.capturedAt} into scope ${scopeId} is staging its stores; ask for it, or restore again once it is done`);
      }
      if (job && !same) {
        await giveUp(job);
      } else if (job && job.status !== 'done') {
        await jobs.forget(jobId).catch(() => undefined);
        return refuseStatus(c, job.error?.status ?? 500, job.error?.message ?? `the restore of backup ${capturedAt} did not finish`);
      } else if (job) {
        const claimed = await jobs.claim(jobId, STORE_RESTORE_FINISH_HOLD_MS);
        if (!claimed) return refuseStatus(c, 409, `the restore of backup ${capturedAt} into scope ${scopeId} is being finished by another call`);
        if (Date.now() > storeRestoreFinishableUntil(claimed)) {
          await giveUp(claimed);
          return refuseStatus(c, 409, `the stores staged for the restore of backup ${capturedAt} were left too long and their stages lapse; restore again`);
        }
        staged = claimed.moved ?? [];
        finishing = true;
      }
    }
    const handOff = jobs && !staged
      ? async (place: StorePlace, plan: StoreMovePlan) => {
          const record = newStoreMoveJob({
            id: jobId, kind: 'store-restore', place, actor: c.get('actor'), restore: { sourceScopeId, capturedAt },
          }, plan);
          const started = await jobs.start(record);
          if (started.spec.restore?.capturedAt !== capturedAt || started.spec.restore.sourceScopeId !== sourceScopeId || started.status !== 'copying') {
            throw new ControlPlaneError(409, `another restore into scope ${scopeId} started first; ask for it, or restore again once it is done`);
          }
          return started;
        }
      : undefined;
    const jobInput = { ...(staged ? { staged } : {}), ...(handOff ? { handOff } : {}) };
    /** A restore handed to a job answers 202; one that finished a job lets the job go, whatever its end. */
    const answer = async (load: () => Promise<Record<string, unknown> | { job: StoreMoveJobRecord }>) => {
      try {
        const result = await load();
        // A restore's own answer has no `job`: only a hand-off answers one.
        if ('job' in result) return c.json(storeJobAnswer(result.job as StoreMoveJobRecord, capturedAt), 202);
        return c.json(result);
      } finally {
        if (finishing) await jobs?.forget(jobId).catch(() => undefined);
      }
    };
    try {
      if (held.entries === 1) {
        const { tables } = await held.entry(0);
        if (tables.length === 0) {
          return refuseStatus(c, 422, 'restore refused: the backup has no tables — not a scope dump');
        }
        const opened = await openDump(mergeDumpPages([tables]), sealer);
        return await answer(() => loadIntoScope(c, scope, { header, tables: opened, pagedStores, ...jobInput }));
      }
      // The host judges the roles the backup seats or defines before anything is replaced (#2555), and
      // records the tables it restores. So it is handed every table's schema and the role tables' rows,
      // gathered while the entries are staged: its whole part of a load into a deployment, whose
      // placeholder is not the scope's store.
      const stage = async (vertical: VerticalClient) => {
        const stageId = ulid();
        const judged = rolesJudgedOf();
        try {
          for (let index = 0; index < held.entries; index++) {
            const entry = await held.entry(index);
            let staged: { staged: boolean } | 'predates';
            if (entry.kind === 'page') {
              const tables = await openDump(entry.tables, sealer);
              judged.page(tables);
              staged = await retryTransient(() => vertical.stageScopePage(scopeId, stageId, index, tables));
            } else {
              const tables = await openDump(entry.tables, sealer);
              judged.changes(tables);
              staged = await retryTransient(() => vertical.stageScopeChanges(scopeId, stageId, index, tables));
            }
            if (staged === 'predates') {
              throw new ControlPlaneError(409, `backup ${capturedAt} is stored in ${held.entries} parts, and the deployment scope ${scopeId} runs cannot load one in parts; push a newer version of the vertical and restore again`);
            }
          }
        } catch (e) {
          await abandonCopy({ dest: vertical }, { from: scopeId, into: scopeId, stageId });
          throw e;
        }
        return { dump: { stageId }, tables: judged.tables() };
      };
      return await answer(() => loadIntoScope(c, scope, { header, tables: [], stage, pagedStores, ...jobInput }));
    } catch (e) {
      return restoreFailed(c, scope, e);
    }
  });

  /**
   * Load a dump into an existing scope: the one path `POST …/restore` and a backup's restore share,
   * so both write the same audit row, judge the same roles and stores, replay the same erasures and
   * clear the same receipt. `tables` are opened (#37). `stage`, for a backup stored in several
   * entries (#2839), stages it at the scope's deployment, which then loads the stage, and answers
   * the tables the host's audited restore judges and records in place of `tables`. Those are every
   * table's schema with the role rows only, so after a staged restore the host's placeholder holds
   * no data, and its `_substrat_migrations` and `_substrat_meta` journals are empty, where a whole
   * dump's restore leaves them full. The scope's own journals are the deployment's.
   */
  const loadIntoScope = async (
    c: ReqCtx,
    scope: Scope,
    input: {
      header: ScopeDumpHeader;
      tables: ScopeDumpTable[];
      stage?: (vertical: VerticalClient) => Promise<{ dump: StagedDump; tables: ScopeDumpTable[] }>;
      sourceHint?: ScopeId;
      /** A backup's stores held as store pages (D-69). Inline ones are the header's `stores`. */
      pagedStores?: readonly RestoreStore[];
      /** The stores already staged at the scope by a job (D-69, #2854): committed here, not moved again. */
      staged?: readonly MovedStore[];
      /**
       * Where a store move past one request's budget goes on (#2854). Without it such a move refuses.
       * With it, the stages made so far and the plan go to the job, and this answers `{ job }`.
       */
      handOff?: (place: StorePlace, plan: StoreMovePlan) => Promise<StoreMoveJobRecord>;
    },
  ): Promise<Record<string, unknown> | { job: StoreMoveJobRecord }> => {
    const actor = c.get('actor');
    const tenantId = tenantIdSchema.parse(scope.tenantId);
    const scopeId = scopeIdSchema.parse(scope.id);
    const { header, sourceHint } = input;
    const origin = scopeIdSchema.parse(header.scopeId);
    const vertical = await verticalForScope(c, scope);
    if (input.stage && !vertical) {
      throw new ControlPlaneError(409, `scope ${scopeId} has no deployment to load a backup stored in parts into`);
    }
    // #2185: cleared before the load as well as after it (below): a step after the load can still
    // throw (the deployment's half, the re-assert), and the data that landed may predate a reconcile.
    await c.var.admin.markScopeProvisioned(actor, tenantId, scopeId, null);
    // D-69: every store is staged first, then the scope is loaded, then the stores are committed,
    // then erasures are replayed. Until the first commit nothing of a store has changed, so a page
    // that cannot be read, a refused stage or a refused load leaves every store as it was. Once a
    // commit was attempted the replay runs whatever follows, and a restore run again converges.
    const storesCaller = options.platformScopeStores;
    const platform = storesCaller && vertical && scope.vertical
      ? { caller: storesCaller, place: { tenantId, scopeId, vertical: scope.vertical } }
      : undefined;
    const pagedStores = input.pagedStores ?? [];
    if (!platform && pagedStores.length > 0) {
      throw new ControlPlaneError(409, `the backup holds scope stores in pages, and scope ${scopeId} has no deployment and no route to its stores to load them into`);
    }
    // With a route to the stores, an inline store moves as a paged one does; without one the host carries it.
    const stores = platform ? [...inlineStoreSources(header.stores), ...pagedStores] : [];
    const sources = new Map(stores.map((store) => [store.binding, store.source]));
    const storeEnds = platform && restoreEnds(platform.caller, platform.place, (binding) => sources.get(binding)!);
    if (input.staged && !platform) {
      throw new ControlPlaneError(409, `scope ${scopeId}'s stores were staged for this restore, and it has no route to its stores to commit them`);
    }
    let movedStores: MovedStore[] = [];
    if (input.staged) {
      movedStores = [...input.staged];
    } else if (platform && storeEnds && stores.length > 0) {
      const declared = stores.map(({ binding, driver }) => ({ binding, driver }));
      if (input.handOff) {
        const step = await moveStoresOrHandOff(storeEnds, declared, options.storeMoveBudget);
        if ('plan' in step) {
          // Nothing is loaded or committed yet: the scope's load and the commits wait for the job.
          const job = await input.handOff(platform.place, step.plan).catch(async (e: unknown) => {
            await discardMoves(storeEnds, movesOf(step.plan));
            throw e;
          });
          return { job };
        }
        movedStores = step.moved;
      } else {
        movedStores = await moveStores(storeEnds, declared, `the backup's stores for scope ${scopeId}`, options.storeMoveBudget);
      }
    }
    let staged: Awaited<ReturnType<NonNullable<typeof input.stage>>> | undefined;
    let committing = false;
    try {
      staged = input.stage && vertical ? await input.stage(vertical) : undefined;
      const tables = staged?.tables ?? input.tables;
      const landing = { ...header, tables, stores: platform ? [] : header.stores };
      const hostReplay = await c.var.host.restoreScope(actor, tenantId, scopeId, landing, sourceHint ? { sourceScopeId: sourceHint } : undefined);
      // #1742: the recorded OFF positions ride the restore, so the deployment switches them
      // off in the replay's own event — its own sweeper cannot land in between.
      const restored = vertical
        ? await restoreCarryingSwitches(c.var.admin, actor, vertical, tenantId, scopeId, staged?.dump ?? tables, {
            scopeId: sourceHint ?? origin,
            exact: false,
          })
        : undefined;
      let landFailure: StoreLandFailure | undefined;
      if (platform && movedStores.length > 0) {
        committing = true;
        await commitStages(platform.caller, platform.place, movedStores, retryTransient).catch((e: unknown) => {
          if (!(e instanceof StoreLandFailure)) throw e;
          landFailure = e;
        });
      }
      const platformReplay = storesCaller && scope.vertical
        ? await replayPlatformStoreErasures(c, scope, sourceHint ?? origin)
        : undefined;
      if (landFailure) throw landFailure;
      const replays = [hostReplay, platformReplay].filter((r): r is StoreErasureReplay => !!r);
      // #1674: a backup from before a module was switched off brings it back on; the
      // directory's record puts it back off now, not at the next reconcile. Where the
      // deployment already did (#1742), this finds it done and audits what it reported.
      await c.var.admin.reassertSystemSwitches(actor, { tenantId, scopeId }, { appliedInUnit: restored?.switchedOff });
      // #2185: the dump may predate what a reconcile did here, a finished retirement included: its
      // tuples bring a retired key back and its spine has no record that the retirement ran. So the
      // receipt is cleared, as the rewind clears it, and with it the version whose retirements
      // finished: the install reads as not reconciled, and the sweep's next pass reconciles it.
      // Again here, after the load, for a sweep reconcile that wrote the receipt while it ran.
      await c.var.admin.markScopeProvisioned(actor, tenantId, scopeId, null);
      return {
        restored: scopeId,
        tables: tables.length,
        // #2820: what the deployment serving the scope did with the dump's own indexes and triggers.
        ...(restored ? { moduleObjects: restored.moduleObjects } : {}),
        ...storeReplayFields(replays),
      };
    } catch (e) {
      // A stage the refused load left at the deployment goes now rather than waiting for a wipe,
      // and so do the stores' stages, none of which was committed.
      if (staged && vertical) await abandonCopy({ dest: vertical }, { from: scopeId, into: scopeId, stageId: staged.dump.stageId });
      if (storeEnds && !committing) await discardMoves(storeEnds, movedStores);
      throw e;
    }
  };

  /** A dump's inline stores as restore sources, each cut at its driver's page size (D-69). */
  const inlineStoreSources = (stores: ScopeDumpHeader['stores']): RestoreStore[] =>
    stores.map((store) => ({ binding: store.binding, driver: store.driver, source: inlineStoreSource(store) }));

  /** How a refused or failed restore answers, on either route. */
  const restoreFailed = async (c: Context<{ Variables: Vars }>, scope: Scope, e: unknown) => {
    // #2185: and once more on the way out of a failure, for a sweep reconcile that wrote the
    // receipt between the clear before the load and the throw. Clearing is always safe (at worst
    // one more reconcile); a clear that fails here must not hide the restore's own error.
    await c.var.admin.markScopeProvisioned(c.get('actor'), tenantIdSchema.parse(scope.tenantId), scopeIdSchema.parse(scope.id), null).catch(() => undefined);
    if (e instanceof ControlPlaneError) {
      return relayRefusal(c, e);
    }
    // A restore throw is driven by the dump (a shape the target cannot load, a DDL the engine
    // rejects), so DISCLOSE it as an actionable 422 rather than collapsing to the generic 500
    // `internal error` mapError would produce (#321, secondary obs #2). The routes are staff- or
    // own-tenant-gated and the detail is about the dump, not another tenant's state.
    const detail = e instanceof Error ? e.message : String(e);
    return refuseStatus(c, 422, 'restore failed — the backup could not be loaded', { detail });
  };

  // #1236: when this scope's migrations actually ran — the schema-change history
  // whose instants `_substrat_migrations.applied_at` has held all along with no
  // reader. Read through the vertical that holds the scope's data when one
  // resolves; the co-located host otherwise. Metadata only, so no masking.
  app.get('/tenants/:tenantId/scopes/:scopeId/migrations', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const vertical = await verticalForScope(c, scope);
    return c.json(
      vertical
        ? await vertical.appliedMigrations(scopeId)
        : await c.var.admin.scopeAppliedMigrations(actor, tenantId, scopeId),
    );
  });

  // #286: the PITR bookmarks a scope recorded before its migration passes — the
  // rewind points the deployments UI offers for a backout. Read through the
  // vertical that holds the scope's data when one resolves; the co-located host
  // otherwise. Metadata only — no scope bytes cross the boundary, so no masking.
  app.get('/tenants/:tenantId/scopes/:scopeId/bookmarks', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const vertical = await verticalForScope(c, scope);
    return c.json(
      vertical
        ? await vertical.migrationBookmarks(scopeId)
        : await c.var.admin.scopeMigrationBookmarks(actor, tenantId, scopeId),
    );
  });

  // #286's backout: rewind a scope to a pre-migration bookmark — schema AND data,
  // discarding every write since. Audited below the seam BEFORE the rewind runs;
  // the scope DO enforces the freshness window (24h unless force). Delegated to the
  // vertical that holds the scope's data when one resolves, applied on the
  // co-located host otherwise.
  app.post('/tenants/:tenantId/scopes/:scopeId/rewind', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const { bookmark, force } = z
      .object({ bookmark: z.string().min(1), force: z.boolean().optional() })
      .parse(await c.req.json());
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    try {
      const vertical = await verticalForScope(c, scope);
      const result = await c.var.admin.rewindScope(actor, tenantId, scopeId, bookmark, {
        force,
        localApply: !vertical,
      });
      const answer = vertical ? await vertical.rewindScope(scopeId, bookmark, { force, tenantId }) : result;
      // #1674: a rewind takes the scope's grants back to the bookmark, and with them any
      // schedule kill switch pulled since — a tenant owner could otherwise undo a staff
      // switch this way. Clearing the provisioned receipt, only once the rewind has gone
      // through, makes the next sweep reconcile the scope, and that reconcile re-asserts
      // what the directory records as off. Left to the sweep rather than done here: the
      // scope's store restarts to finish the restore, and a re-assert now would race it.
      // Meanwhile, the deployment that rewound it holds those modules off at its system door, so
      // their schedules and job runs both wait (#1819, #1834). A hold is
      // released by that reconcile's re-assert, or earlier by a switch move known to land on the
      // rewound storage, such as an operator's ON.
      await c.var.admin.markScopeProvisioned(actor, tenantId, scopeId, null);
      return c.json(answer);
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e);
      }
      throw e;
    }
  });

  // #286/#321: adopt a LEGACY scope onto its vertical's stable serving script — the
  // one-time data hop off per-version dispatch, and the builder-triggerable backfill for
  // installs that predate the in-place serve. The whole body lives in
  // `adoptScopeOntoServing` (shared with the automatic adoption a prod promote runs);
  // here it is just mapped to a JSON response.
  app.post('/tenants/:tenantId/scopes/:scopeId/adopt-serving', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const { acknowledge } = adoptServingBody.parse(await c.req.json().catch(() => ({})));
    try {
      const r = await adoptScopeOntoServing(c, tenantId, scopeId, { acknowledge });
      return c.json({ adopted: scopeId, ...r });
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e, exportBreaksOf(e));
      }
      throw e;
    }
  });

  // K-65 (#3539 part 3): an install moves from an earlier major of a listed app to the newest one,
  // by its tenant's choice — K-33's adopt-serving hop between two majors. The whole body is
  // `adoptScopeOntoMajor`. Staff, and a tenant credential pinned to the path's tenant
  // (TENANT_ROUTES): the installing tenant. Not in BUILDER_ROUTES: the publisher does not move an
  // install of its app; its tenant does.
  app.post('/tenants/:tenantId/scopes/:scopeId/adopt-major', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const { major, acknowledge } = await readJsonBody(c, adoptMajorBody);
    try {
      return c.json({ moved: scopeId, ...(await adoptScopeOntoMajor(c, tenantId, scopeId, { major, acknowledge })) });
    } catch (e) {
      if (e instanceof MajorMoveRefused) return relayRefusal(c, e, { reason: e.reason });
      if (e instanceof ControlPlaneError) return relayRefusal(c, e, exportBreaksOf(e));
      throw e;
    }
  });

  /** How many of the newest `prod` moves the notice reads for the one onto what the newest major runs. */
  const RELEASE_NOTICE_HISTORY = 10;

  // K-65 (#3539 part 3): what an install is told about its app's releases — the update within the
  // major its script serves that already runs for it, with K-33's badge and when it landed, and a
  // newer major it may move to. Derived from the directory on each read (`installReleaseNoticeOf`),
  // never stored per install. Same reach as the move.
  app.get('/tenants/:tenantId/scopes/:scopeId/release-notice', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const none = { vertical: scope.vertical, running: null, update: null, newerMajor: null };
    if (!scope.vertical) return c.json(none);
    const slug = scope.vertical;
    const served = await majorsServedOf(c, slug);
    // The update within the newest major is the `prod` move onto what its script runs, which is
    // among the newest few; an earlier major's is on its own entry, so its installs read no history.
    const history = scriptMajorOf(scope.servingRef, served)?.kind === 'current'
      ? await c.var.admin.listChannelHistory(actor, slug, 'prod', { limit: RELEASE_NOTICE_HISTORY })
      : [];
    const versions = new Map<string, NoticeVersionFacts>();
    await Promise.all(releaseNoticeVersionIds({ scope, served, history }).map(async (id) => {
      const v = await c.var.admin.getVersion(actor, id, slug);
      if (v) versions.set(id, { version: v.version, migrationDigest: v.migrationDigest });
    }));
    return c.json({ vertical: slug, ...installReleaseNoticeOf({ scope, served, versions, history }) });
  });

  // #3611 (plugin-listing.md §3), the read half: before a tenant installs `vertical`, the apps the
  // version the install would bind names in `calls` and `people.master`, and the tenant's live
  // installs of each, with the major each runs. Refuses nothing: which named app is a plugin's host
  // is owner question Q1, and the install refusal waits on it. Staff, and a tenant credential
  // pinned to the path's tenant (TENANT_ROUTES). An app the caller may not read answers 404, the
  // same bytes as an unknown one.
  app.get('/tenants/:tenantId/install-preflight', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const vertical = z.string().min(1).parse(c.req.query('vertical'));
    const actor = c.get('actor');
    if ((await notReadable(c.get('principal'), vertical)) || !(await verticalOf(c.var.admin, actor, vertical))) {
      return crossingNotFound(c);
    }
    return c.json(await installPreflightOf({ admin: c.var.admin, actor, majorsServed: (app) => majorsServedOf(c, app) }, tenantId, vertical));
  });

  // Backfill EVERY still-legacy active scope of a vertical in one call — the vertical-wide
  // trigger for an install that predates the in-place serve. Owner or staff (owned-slug
  // checked by the confinement middleware). Idempotent: already-adopted scopes are skipped
  // and reported. A per-scope failure stops the run and surfaces which scope failed, so a
  // re-run resumes from there (each adopt is data-first and retry-safe).
  app.post('/verticals/:slug/adopt-serving', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    const actor = c.get('actor');
    const adoptPin = confinedTenant(p);
    if (adoptPin) {
      const v = await verticalOf(c.var.admin, actor, slug);
      if (!v || v.ownerTenant !== adoptPin) return refuse(c, 'forbidden', 'forbidden');
    }
    const v = await verticalOf(c.var.admin, actor, slug);
    if (!v) return refuse(c, 'not_found', `unknown vertical '${slug}'`);
    if (v.ownerTenant === null) {
      return refuse(c, 'conflict', 'adopt-serving is a private-vertical operation');
    }
    const owned = (
      await c.var.admin.listScopes(actor, { tenantId: v.ownerTenant, vertical: slug })
    ).filter((s) => !s.forkedFrom && s.kind !== 'preview' && s.status === 'active');
    const { acknowledge } = await readJsonBody(c, adoptVerticalServingBody);
    const adopted: string[] = [];
    const alreadyAdopted: string[] = [];
    try {
      for (const s of owned) {
        const r = await adoptScopeOntoServing(c, s.tenantId, s.id, { acknowledge });
        (r.alreadyAdopted ? alreadyAdopted : adopted).push(s.id);
      }
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e, { ...exportBreaksOf(e), adopted, alreadyAdopted });
      }
      throw e;
    }
    return c.json({ vertical: slug, adopted, alreadyAdopted });
  });

  // Rebind ONE scope onto a different vertical lineage (#389) — the update-rebind that
  // retires a platform-owned lineage in favour of a tenant-owned one. Callers: staff, and a
  // tenant credential pinned to the tenant in the path (TENANT_ROUTES); the crossing is judged
  // by `crossingHidden`, the rule the review read shares. Deliberately NOT in BUILDER_ROUTES:
  // a builder's push token is default-denied it.
  app.post('/tenants/:tenantId/scopes/:scopeId/rebind-vertical', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const { vertical, ackMigrations, abandonData, acknowledge } = rebindScopeVerticalBody.parse(
      await c.req.json(),
    );
    // #977: the TARGET must be a vertical this principal can read — its own tenant's, or a
    // listed one. The path pin confines whose scope moves; without this, it could move onto
    // another tenant's private vertical, which a confined caller must not even learn exists
    // (404, as `GET /verticals/:slug` answers it). #2347: the one rule its review read shares.
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    // An unknown scope answers the same bytes as a hidden crossing, so the two cannot be told apart.
    if (!scope || (await crossingHidden(c.get('principal'), scope.vertical ?? null, vertical))) return crossingNotFound(c);
    try {
      const r = await rebindScopeOntoVertical(c, tenantId, scopeId, vertical, {
        ackMigrations,
        abandonData,
        acknowledge,
      });
      return c.json({ rebound: scopeId, vertical, ...r });
    } catch (e) {
      if (e instanceof ControlPlaneError) {
        return relayRefusal(c, e, exportBreaksOf(e));
      }
      throw e;
    }
  });

  // #2347: the review a rebind's migration acknowledgement answers — what the target lineage's
  // serving version adds over the version the scope is bound to, with the binding
  // (`acknowledge.review`) computed from the very rows this answer shows. The server picks both
  // sides, so a caller cannot bind a review of a base the scope is not on.
  //
  // Who may read it is exactly who may make the rebind it answers (`crossingHidden`): a confined
  // caller must be able to read both verticals, its own tenant's or a listed one. An unknown
  // scope, a scope with no vertical, an unknown target and a vertical the caller cannot read all
  // answer the same 404, so the read is no oracle for another tenant's verticals.
  // Callers: staff, and a tenant credential pinned to the tenant in the path, as the rebind.
  //
  // The migration SQL itself stays owner-only, as `/versions/:id/migrations` keeps it: it describes
  // a schema. A caller that does not own both verticals gets `migrations: null` and
  // `migrationsWithheld: true`, with everything else: both sides, whether the digests differ, and
  // the binding, so it can still acknowledge the review and rebind onto a listed vertical.
  app.get('/tenants/:tenantId/scopes/:scopeId/rebind-review', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const target = z.string().min(1).parse(c.req.query('vertical'));
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope?.vertical || (await crossingHidden(c.get('principal'), scope.vertical, target))) return crossingNotFound(c);
    const serving = await c.var.admin.verticalServing(actor, target).catch((e: unknown) => {
      if (errorCodeOf(e) === 'not_found') return undefined;
      throw e;
    });
    if (serving === undefined) return crossingNotFound(c);
    if (serving === null) {
      return refuseStatus(c, 409, `vertical '${target}' has no serving script yet — promote a version to prod first`);
    }
    const { base, target: incoming } = await rebindSidesOf(c, scope, target, serving.versionId);
    const p = c.get('principal');
    const withheld = (await notOwned(p, scope.vertical)) || (await notOwned(p, target));
    const review: PromotionReviewBinding = {
      base: scope.verticalVersionId ?? null,
      digest: await rebindReviewDigest(
        base && { vertical: scope.vertical, version: base },
        { vertical: target, version: incoming },
      ),
    };
    return c.json({
      base: scope.verticalVersionId ? { vertical: scope.vertical, versionId: scope.verticalVersionId } : null,
      target: { vertical: target, versionId: incoming.id },
      digestsMatch: Boolean(base && base.migrationDigest === incoming.migrationDigest),
      migrations: withheld || incoming.migrations === null ? null : migrationsOnTop(incoming.migrations, base ? base.migrations : undefined),
      migrationsWithheld: withheld,
      review,
    });
  });

  // #1756: which apps in this tenant binding `versionId` onto the scope would break — the
  // question the bind below refuses on, as a read, so a client can ask it before it records
  // anything of its own (the dashboard's Activity line) and show what an acknowledgement would
  // break. Refuses what the bind would refuse first (unknown scope or version, not admitted).
  // Callers: staff, and a tenant's own credential pinned to the tenant in the path; a builder's
  // push token is not in BUILDER_ROUTES. Every row is in that tenant.
  app.get('/tenants/:tenantId/scopes/:scopeId/binding-impact', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const versionId = z.string().min(1).parse(c.req.query('versionId'));
    return c.json({ affected: await c.var.admin.bindingImpact(c.get('actor'), tenantId, scopeId, versionId) });
  });

  // -- kept copies (#1722, Codex #2008 r7) ----------------------------------------------------
  // A kept copy is one a carry's fenced wipe refused because it took a write the carry never
  // copied (a request still routed to the old script before the bind). The store protects it:
  // every load into it answers 409 until it is resolved here. The two resolutions both lose
  // something, so each is named and acknowledged, never defaulted:
  // - `discard` wipes the kept copy: what reached it after the carry's export is gone.
  // - `restore-forward` restores the kept copy over the store the scope now routes to, then
  //   wipes the kept copy: what the live store took since the copy was kept is gone.
  // There is no merge of two scope dumps. To reconcile by hand, pull the kept copy with
  // `GET …/kept-copy/export` and the live store with the governed export (`GET …/export`, which
  // reads the scope's route), re-apply what matters, then discard.
  //
  // Staff only, by default-deny: neither path is on BUILDER_ROUTES or TENANT_ROUTES. One scope
  // at a time, refused unless the copy really is kept, and admin-logged with the write revision
  // before and after (`recordKeptCopyResolution`).
  const keptScriptQuery = z.object({ script: z.string().min(1) }).strict();
  const resolveKeptBody = z.discriminatedUnion('action', [
    z
      .object({
        script: z.string().min(1),
        action: z.literal('discard'),
        acknowledge: z.object({ discard: z.literal(true) }).strict(),
      })
      .strict(),
    z
      .object({
        script: z.string().min(1),
        action: z.literal('release'),
        acknowledge: z.object({ release: z.literal(true) }).strict(),
      })
      .strict(),
    z
      .object({
        script: z.string().min(1),
        action: z.literal('restore-forward'),
        /** The moment the copy was kept, as its marker says: the live store's writes since are replaced. */
        acknowledge: z.object({ replacesLiveWritesSince: z.string().min(1) }).strict(),
      })
      .strict(),
  ]);
  const keptHolder = async (script: string): Promise<VerticalClient> => {
    if (!options.resolveVerticalRef) throw new ControlPlaneError(501, 'kept copies need dispatch resolution by script');
    const holder = await options.resolveVerticalRef(script);
    if (!holder) throw new ControlPlaneError(404, `no deployment resolves for script '${script}'`);
    return holder;
  };

  app.get('/tenants/:tenantId/scopes/:scopeId/kept-copy', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const { script } = keptScriptQuery.parse(c.req.query());
    const scope = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const kept = await (await keptHolder(script)).keptCopy(scopeId);
    return c.json({ scopeId, script, kept, routesTo: await routeOf(c, scope) });
  });

  // The kept copy's own dump, for reconciling by hand before a discard: the governed export's
  // rules exactly (`GET …/export` above). Refused outside `global` residency, masked unless
  // `full=true`, and K-24 access-logged through the same canonical `exportScope`. It reads the
  // script named, refused unless the copy there is kept, so it never becomes a way to pull a
  // live store past that route.
  const keptExportQuery = z
    .object({ script: z.string().min(1), full: z.enum(['true', 'false']).optional() })
    .strict();
  app.get('/tenants/:tenantId/scopes/:scopeId/kept-copy/export', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const { script, full } = keptExportQuery.parse(c.req.query());
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    if (scope.jurisdiction !== 'global') {
      return refuse(
        c,
        'forbidden',
        `scope ${scopeId} is pinned to '${scope.jurisdiction}' — a local pull would ` +
          `move its data outside that jurisdiction; refused (K-32, preview-and-snapshots.md §6)`,
      );
    }
    const holder = await keptHolder(script);
    const kept = await holder.keptCopy(scopeId);
    if (!kept) return refuse(c, 'conflict', `scope ${scopeId} has no kept copy in '${script}'`);
    const dump = await c.var.admin.exportScope(actor, tenantId, scopeId);
    const tables = await holder.exportScope(scopeId);
    if (full === 'true') return c.json({ ...dump, tables, masked: false, script, kept });
    const mask = await createPseudonymizer(options.maskSalt ?? crypto.randomUUID());
    return c.json({ ...dump, tables: await maskDump(tables, mask), masked: true, script, kept });
  });

  app.post('/tenants/:tenantId/scopes/:scopeId/kept-copy/resolve', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const body = await readJsonBody(c, resolveKeptBody);
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    const holder = await keptHolder(body.script);
    const kept = await holder.keptCopy(scopeId);
    if (!kept) return refuse(c, 'conflict', `scope ${scopeId} has no kept copy in '${body.script}'`);
    const route = await routeOf(c, scope);
    // `release` is for a kept copy the scope routes to (a rollback bound it after a carry kept
    // it); the other two act on a kept copy the scope has left, against the store it runs on.
    if (body.action === 'release' ? route !== body.script : !route || route === body.script) {
      return refuse(
        c,
        'conflict',
        body.action === 'release'
          ? `scope ${scopeId} routes to '${route ?? '(nothing)'}', not to the kept copy in '${body.script}'; release is for a kept copy that is live`
          : `scope ${scopeId} routes to '${route ?? '(nothing)'}', so there is no live copy to resolve against`,
      );
    }
    const at = new Date().toISOString();
    const revisionOf = async (client: VerticalClient): Promise<string | null> => {
      const marker = await client.loadMarker(scopeId);
      return marker === 'unfenced' ? null : marker.revision;
    };
    // The kept copy as it stands now, which is what this resolution acts on and is fenced on: a
    // write that reaches it after this read refuses the wipe. (The marker's own `revision` is the
    // one it was kept at; writing the marker, and any later write, moved it on.)
    const before = await holder.loadMarker(scopeId);
    const revisionBefore = before === 'unfenced' ? null : before.revision;
    // Codex #2008 r13: and the load stamp with it, so the release or discard refuses a store a load
    // has replaced since this read (a kept copy refuses every load but its own resolution, so this
    // is the same fence stated where the act is, not a new one).
    const stampFence = before === 'unfenced' ? {} : { loadStamp: before.loadStamp };
    // #2005 (Codex #2008 r10): whatever the resolution leaves in that store, it is a copy when
    // the directory says the scope is not primary, marker or no marker.
    const lineage = copyLineageOf(scope);
    const markCopy = lineage ? { markCopy: lineage } : {};
    const record = (action: 'discard' | 'restore-forward' | 'release', revisionAfter: string | null) =>
      c.var.admin.recordKeptCopyResolution(actor, tenantId, scopeId, {
        action,
        script: body.script,
        liveScript: action === 'restore-forward' ? route : null,
        keptAt: kept.keptAt,
        revisionBefore,
        revisionAfter,
      });

    if (body.action === 'release') {
      const out = await holder.releaseKeptCopy({ scopeId, revision: revisionBefore, ...markCopy, ...stampFence });
      if ('refused' in out) {
        return refuse(c, 'precondition_failed', `the kept copy of scope ${scopeId} ${out.refused === 'changed' ? 'changed since it was read' : 'is no longer kept'}; nothing was released`);
      }
      await record('release', revisionBefore);
      return c.json({ scopeId, script: body.script, action: 'release', revisionBefore });
    }

    if (body.action === 'discard') {
      const out = await holder.discardKeptCopy({ scopeId, revision: revisionBefore, carriedTo: route!, at, ...markCopy, ...stampFence });
      if ('refused' in out) {
        return refuse(c, 'precondition_failed', `the kept copy of scope ${scopeId} ${out.refused === 'changed' ? 'changed since it was read' : 'is no longer kept'}; nothing was discarded`);
      }
      const revisionAfter = await revisionOf(holder);
      await record('discard', revisionAfter);
      return c.json({ scopeId, script: body.script, action: 'discard', revisionBefore, revisionAfter });
    }

    // restore-forward: the acknowledgement names what is replaced, as the marker says it.
    if (body.acknowledge.replacesLiveWritesSince !== kept.keptAt) {
      return refuse(
        c,
        'conflict',
        `a restore forward replaces what the live store took since ${kept.keptAt}; acknowledge exactly that ` +
          `(acknowledge.replacesLiveWritesSince: '${kept.keptAt}')`,
      );
    }
    // Fenced on the binding through the whole resolution (Codex #2008 r8): the kept copy goes only
    // once its data is in the store the scope still routes to. Every refusal below leaves it kept.
    const liveScript = route!;
    const live = await keptHolder(liveScript);
    const bindingHeld = async (): Promise<boolean> => {
      const now = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
      return (
        Boolean(now) &&
        (now!.verticalVersionId ?? null) === (scope.verticalVersionId ?? null) &&
        (now!.servingRef ?? null) === (scope.servingRef ?? null)
      );
    };
    const moved = () =>
      refuse(
        c,
        'conflict',
        `scope ${scopeId} was re-pointed while the kept copy was being restored forward, so nothing was resolved ` +
          `and the kept copy in '${body.script}' stays kept; read it again and resolve it again`,
      );
    // The live store as read now, and nothing else, is what gets replaced. The binding read again
    // after the marker ties the marker to the live store: a move that landed before this read
    // (its wipe minting a tombstone here) changed the binding, and is refused.
    const liveMarker = await live.loadMarker(scopeId);
    if (liveMarker === 'unfenced') {
      return refuse(c, 'conflict', `the deployment serving scope ${scopeId} ('${liveScript}') predates the fence (#1722); re-push it, then resolve`);
    }
    if (!(await bindingHeld())) return moved();
    if ((await isCarriedAway(live, scope)) || (await live.keptCopy(scopeId))) {
      return refuse(c, 'conflict', `the store scope ${scopeId} routes to in '${liveScript}' is not a live store (wiped or kept); nothing was resolved`);
    }
    // #2450: a page at a time into the live store's stage, so a kept copy of any size goes forward.
    // Unstamped: the kept copy is only read. A write it takes meanwhile is caught up on through the
    // copy's capture, and one after the copy moves its revision, which the discard below is fenced on.
    const { dump } = await transferScope(holder, live, { from: scopeId }, { retry: retryTransient, stamp: false, maxBytes: copyMaxBytes });
    try {
      // #2185: before the load as well as after it, so a throw once the kept copy has landed (the
      // re-assert) cannot leave the receipt set over older data.
      await c.var.admin.markScopeProvisioned(actor, tenantId, scopeId, null);
      const restored = await restoreCarryingSwitches(c.var.admin, actor, live, tenantId, scopeId, dump, {
        scopeId,
        exact: true,
        loadStamp: ulid(),
        expect: liveMarker,
      });
      await c.var.admin.reassertSystemSwitches(actor, { tenantId, scopeId }, { appliedInUnit: restored.switchedOff });
    } catch (e) {
      // And on a failure, for a sweep reconcile that wrote the receipt after the clear above.
      await c.var.admin.markScopeProvisioned(actor, tenantId, scopeId, null).catch(() => undefined);
      // A stage the refused load left at the live store goes now rather than waiting for a wipe.
      if (!Array.isArray(dump)) await abandonCopy({ dest: live }, { from: scopeId, into: scopeId, stageId: dump.stageId });
      throw e;
    }
    // #2185: the kept copy is an older store's data, which may predate a reconcile the live store
    // ran (a finished retirement included), so the receipt is cleared as after a restore.
    await c.var.admin.markScopeProvisioned(actor, tenantId, scopeId, null);
    // Still routed there once the data landed? If not, the move that re-pointed the scope keeps
    // what this restore put in that store (its source wipe protects a copy changed since its
    // export), and the kept copy here stays kept too: nothing is lost, nothing is discarded.
    if (!(await bindingHeld())) return moved();
    const revisionAfter = await revisionOf(live);
    await record('restore-forward', revisionAfter);
    const wiped = await holder.discardKeptCopy({
      scopeId,
      revision: revisionBefore,
      carriedTo: liveScript,
      at,
      ...markCopy,
      ...stampFence,
    });
    if ('refused' in wiped) {
      return refuse(
        c,
        'conflict',
        `restored forward into '${route}', but the kept copy in '${body.script}' changed since it was read, so it ` +
          `stays kept: read it again and resolve it again`,
      );
    }
    return c.json({ scopeId, script: body.script, action: 'restore-forward', liveScript, revisionBefore, revisionAfter });
  });

  // Pin a scope to a vertical version (#31; orchestration.md §4). Refuses a
  // non-admitted version below the seam — that refusal is the registry's reason to
  // exist. A scope operation, so it keeps the scope route shape. `snapshot: true`
  // opts into fork-before-promote (§4): on a migration-digest-crossing bind the
  // pre-migration data is snapshotted first — orchestrated through the vertical
  // when one resolves, in-process otherwise.
  //
  // A scope that routes by its bound version's own script (a fork, such as a forked test
  // environment `substrat scope bind` re-points on every merge) has its data carried into
  // the new version's script before the pointer moves (#1710). The snapshot is taken
  // after a successful carry, before binding, in the script the data is leaving. A scope
  // on the serving script carries nothing, because its route does not follow the version pointer.
  // A legacy preview pinned there is the exception: its binding must move the data to the
  // version script and clear the pin, or the preview keeps serving production code (#1724).
  app.post('/tenants/:tenantId/scopes/:scopeId/version', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const { versionId, snapshot, acknowledge } = bindScopeVersionBody.parse(await c.req.json());
    const actor = c.get('actor');
    const scope = await c.var.admin.getScopeRecord(actor, tenantId, scopeId);
    const repairPreviewPin = scope?.kind === 'preview' && Boolean(scope.servingRef);
    // K-65 (#3539 part 3): a scope pinned to one major's script runs that major whatever it is bound
    // to, so a version of another major would name code it does not run. The move is adopt-major.
    if (scope?.vertical && scope.servingRef && !repairPreviewPin) {
      const target = await c.var.admin.getVersion(actor, versionId, scope.vertical);
      const crossing = target && crossMajorBindRefusal({
        vertical: scope.vertical,
        scopeId,
        servingRef: scope.servingRef,
        served: await majorsServedOf(c, scope.vertical),
        target: { versionId, version: target.version },
      });
      if (crossing) return refuse(c, 'conflict', crossing, { reason: CROSS_MAJOR_BIND_REASON });
    }
    // #1756: the apps in this tenant the bind would break, asked BEFORE the carry and the
    // snapshot below, which move data. The host refuses too, whoever calls, but by then a
    // refusal would land after the bytes had moved. It refuses what the bind would refuse
    // first (a version not admitted) the same way. An unknown scope has no impact to read, and
    // the bind below refuses it as it always has.
    if (scope) await refuseOnBreaks(c.var.admin, actor, tenantId, scopeId, versionId, { acknowledge });
    // A refusal throws a ControlPlaneError, which the app's error boundary relays with its
    // status and records as an ops failure. An unknown scope carries nothing, and the bind
    // below refuses it as it always has.
    let carried: Awaited<ReturnType<typeof carryOntoVersion>> = null;
    const carry = async (): Promise<void> => {
      if (scope) carried = await carryOntoVersion(c, scope, versionId, { dropServingRef: repairPreviewPin });
    };
    // The host's own refusal, should the impact have changed since it was read above (a
    // promote landing in between): relayed as the same 409, never as a 500. A known scope
    // binds through the carry tail (#1722): compare-and-set on the binding read above, the pin
    // cleared after it, the OFF positions re-asserted where it now routes (#1674), and the copy
    // the carry left in the old script wiped.
    const bind = async (opts: { acknowledge?: BindAcknowledgement; snapshot?: boolean }): Promise<void> => {
      if (!scope) {
        await c.var.admin.bindScopeVersion(actor, tenantId, scopeId, versionId, opts).catch(relayHostRefusal);
        return;
      }
      await bindAfterCarry(c, scope, versionId, carried, {
        ...opts,
        clearServingRef: repairPreviewPin,
        recarry: () => carryOntoVersion(c, scope, versionId, { dropServingRef: repairPreviewPin }),
      });
    };
    if (snapshot) {
      if (!scope) {
        return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
      }
      const vertical = await verticalForScope(c, scope);
      if (vertical) {
        // Delegated path: the digest compare lives here (the in-process path does
        // it below the seam). Snapshot only a migration-crossing bind.
        let migrationCrossing = false;
        if (scope.vertical && scope.verticalVersionId) {
          const [current, incoming] = await Promise.all([
            c.var.admin.getVersion(actor, scope.verticalVersionId, scope.vertical),
            c.var.admin.getVersion(actor, versionId, scope.vertical),
          ]);
          migrationCrossing = Boolean(
            current && incoming && current.migrationDigest !== incoming.migrationDigest,
          );
        }
        await carry();
        if (migrationCrossing) {
          try {
            // Asked again after the carry: a promote landing since the first question would
            // otherwise leave an archive behind for a bind the host then refuses.
            await refuseOnBreaks(c.var.admin, actor, tenantId, scopeId, versionId, { acknowledge });
            await orchestratedSnapshot(c, tenantId, scope, {});
          } catch (e) {
            // #1722: no bind follows, so the copy the carry restored is reached by nothing.
            if (carried) await dropUnboundCopy(c, scope, versionId, carried);
            throw e;
          }
        }
        await bind({ acknowledge });
      } else {
        await carry();
        await bind({ acknowledge, snapshot: true });
      }
      return c.json(await c.var.admin.getScopeRecord(actor, tenantId, scopeId));
    }
    await carry();
    await bind({ acknowledge });
    return c.json(await c.var.admin.getScopeRecord(actor, tenantId, scopeId));
  });

  // -- copy-ledger backfill (#1722) ------------------------------------------------------------
  // Records the scripts a scope was copied into before the ledger existed, read from the admin
  // log, as `retained`: reached by reap and erasure from then on, never wiped from here
  // (`scope-copy-backfill.ts`). A dry run unless the body says otherwise, one page per call,
  // resumed with the `nextCursor` it answers. Staff only, by default-deny: on neither
  // BUILDER_ROUTES nor TENANT_ROUTES.
  const copyBackfillBody = z.object({
    dryRun: z.boolean().default(true),
    cursor: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(BACKFILL_PAGE_MAX).optional(),
  }).strict();
  app.post('/scope-copies/backfill', async (c) => {
    const body = await readJsonBody(c, copyBackfillBody);
    if (!options.resolveVerticalRef) throw new ControlPlaneError(501, 'the copy backfill needs dispatch resolution by script');
    return c.json(await backfillScopeScriptCopies(
      { admin: c.var.admin, actor: c.get('actor'), resolveRef: options.resolveVerticalRef },
      body,
    ));
  });

  /** K-70: what a history read needs, per request (every data set's, not only the admin log's). */
  const adminLogHistoryDeps = (admin: HostAdmin, actor: PlatformActorId) => ({
    admin,
    actor,
    lake: options.lakeQuery,
    mode: options.directoryLakeReads ?? 'off',
    nowMs: Date.now(),
    report: (line: Record<string, unknown>) => console.warn('directory-lake', JSON.stringify(line)),
  });

  // -- directory lake backfill (K-70) ---------------------------------------------------------
  // Ships the rows a directory data set held before its capture was switched on, one page per
  // call, recorded in the directory so a real walk has no gap (`directory-lake-backfill.ts`). A dry
  // run unless the body says otherwise. Staff only, by default-deny: on neither BUILDER_ROUTES nor
  // TENANT_ROUTES.
  const directoryLakeBackfillBody = z.object({
    dataset: z.enum(DIRECTORY_LAKE_DATASET_NAMES),
    dryRun: z.boolean().default(true),
    after: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(DIRECTORY_LAKE_BACKFILL_PAGE_MAX).default(500),
  }).strict();
  app.post('/directory-lake/backfill', async (c) => {
    const body = await readJsonBody(c, directoryLakeBackfillBody);
    try {
      return c.json(await backfillDirectoryLake({ admin: c.var.admin, actor: c.get('actor'), sink: options.directoryLakeSink }, body));
    } catch (err) {
      if (!(err instanceof DirectoryLakeBackfillRefused)) throw err;
      if (err.reason === 'unsupported' || err.reason === 'no-sink') throw new ControlPlaneError(501, err.message);
      return refuse(c, 'conflict', err.message);
    }
  });

  // -- instances (K-31) -------------------------------------------------------
  // The one place this surface calls OUT rather than sitting over `HostAdmin`, and
  // it is unavoidable: only the vertical can create a usable scope DO, because the
  // DO class bundles the modules and lives in the vertical's own deployment.
  //
  // The DIRECTORY row is not written here. The console writes it after this
  // succeeds, so the ordering is vertical-then-directory: a failure leaves an
  // orphaned scope nobody can see, rather than a directory row promising a scope
  // that does not exist. `scopeStatus` has a `provisioning` state for expressing the
  // in-between properly, and it is still unused — see the PR.

  app.post('/verticals/:slug/instances', async (c) => {
    const slug = c.req.param('slug');
    // The install kill-switch: a blocked vertical takes no NEW instances, for anyone
    // including its owner. Refused before deployment resolution so the answer is
    // uniform whether or not anything is deployed. Existing scopes keep serving.
    const registered = (await c.var.admin.listVerticals(c.get('actor'))).find((v) => v.slug === slug);
    if (registered?.installsBlocked) {
      return refuse(c, 'forbidden', `new installs of vertical '${slug}' are blocked`);
    }
    // Static binding first (milestone-one shape), then the dispatch resolver for a
    // pushed vertical — the provisioning mirror of the router's verticalFor.
    const vertical =
      options.verticals?.[slug] ?? (await options.resolveVertical?.(slug, c.get('actor')));
    if (!vertical) {
      return refuseStatus(c, 501, `no deployment is bound for vertical '${slug}'`);
    }
    const input = provisionInstanceBody.parse(await c.req.json());
    // #310: the platform is the authoritative source of the tenant's entitlements — it
    // gathers them HERE (not from the caller's body) and delivers them WITH provisioning so
    // the CP-less vertical projects them and enforces plan/quota/expiry at request time
    // (#304). A vertical predating the field ignores it; grant/revoke AFTER provision ride
    // a re-provision (this endpoint is idempotent, K-31), meanwhile expiry still enforces
    // locally because the projected row carries it.
    const entitlements = await c.var.admin.listEntitlements(c.get('actor'), input.tenantId);
    // #406: identity links ride the same authoritative gather — the vertical projects them
    // so its auth adapter resolves logins from local storage, and offboarding becomes an
    // unlink + re-deliver instead of a source edit + deploy.
    const identityLinks = (await c.var.admin.listIdentityLinks(c.get('actor'), input.tenantId)).map(
      ({ tenantId: _tenantId, ...link }) => link,
    );
    // #592: connection grants too — tenant-wide rows materialize for the NEW scope, so an
    // install provisioned after `grantToConnection` holds the same `connection:<id>` tuple
    // as one provisioned before it, and the connector return path works without a human
    // replaying grants per install.
    // #726 gap 2: heal before gathering here too, so a NEW install of a vertical whose
    // connector has since declared another grant receives it — rather than inheriting the
    // gap the tenant's first install was created with.
    try {
      await reconcileConnectionGrants(
        { admin: c.var.admin, actor: c.get('actor'), declared: options.connectorGrants ?? {} },
        input.tenantId,
        slug,
      );
    } catch {
      // Best-effort, exactly as on the reconcile route.
    }
    const connectionGrants = connectionGrantsForScope(
      await c.var.admin.listConnectionGrants(c.get('actor'), input.tenantId),
      slug,
      input.scopeId,
    );
    // #687: and the public sealing keys of this tenant's live connections for the same
    // vertical, so the new install can seal a value TO a connector from its first
    // operation — before this, a scope could only receive a connector's answer, never
    // hand it something the spine must not carry in the clear.
    const connectionKeys = await c.var.admin.connectionSealingKeys(input.tenantId, slug);
    // #301 PR-2: per-tenant relational stores the vertical DECLARED, minted here (before
    // the callback — the vertical migrates the store inside the K-31 ready-gate, so it
    // must exist and be bound first). Idempotent like the endpoint: a retried provision
    // re-resolves the same handles and the binding attach no-ops once present. `[]` for
    // every vertical that declares none — the payload is unchanged for them.
    const tenantStores = await collectTenantStoreHandles({
      host: c.var.host,
      actor: c.get('actor'),
      slug,
      tenantId: input.tenantId,
      patchBindings: options.patchScriptBindings,
    });
    // #473: per-tenant BLOB stores the vertical declared, minted + bound the same way.
    // No handle rides the provision callback (a blob store has no schema to migrate), so
    // the effect is purely the ledger row + the attached r2_bucket binding.
    await collectBlobStoreHandles({
      host: c.var.host,
      actor: c.get('actor'),
      slug,
      tenantId: input.tenantId,
      patchBindings: options.patchScriptBindings,
    });
    // #1742: the recorded OFF positions ride the provision into the seat's own unit. Read
    // from the directory whether or not the row exists yet: a brand-new install has no
    // record, so nothing is carried and the body is unchanged.
    const switches = await switchCarryFor(c.var.admin, c.get('actor'), { tenantId: input.tenantId, scopeId: input.scopeId });
    try {
      // #424 case 2: the binding attach above races Cloudflare script-settings
      // propagation, so the vertical's FIRST answer can be a transient 5xx that a
      // retry moments later heals. `provisionInstance` is idempotent at the far end
      // (K-31), so ride the window out on a short backoff.
      const instance = await retryTransient(() =>
        vertical.provisionInstance({
          ...(input as Parameters<VerticalClient['provisionInstance']>[0]),
          entitlements,
          identityLinks,
          connectionGrants,
          connectionKeys,
          ...(tenantStores.length ? { tenantStores } : {}),
          ...switches,
        }),
      );
      // #1172: the hook has just run, so record what it ran against — WHEN the scope is
      // already bound to a version. Often it is not: this route does not bind, and the
      // usual install order binds afterwards (adopt-serving), in which case there is
      // nothing truthful to record yet and the sweep's first pass reconciles once. That
      // is the right trade — a receipt written before a bind would name no version, and
      // one guessed from the serving pointer would claim a hook ran against code this
      // scope was not running.
      const provisioned = await c.var.admin.getScopeRecord(c.get('actor'), input.tenantId, input.scopeId);
      // #1674: this route is idempotent (K-31), so an already-bound scope that was wiped can
      // come back through it, re-seated live by the deployment — and the receipt below means
      // no sweep follows. Re-assert the recorded OFF positions before it. Only once the
      // directory row exists: a brand-new install's is written after this call (see above),
      // has no record to re-assert, and `reassertSystemSwitches` refuses an unknown scope.
      if (provisioned) {
        await c.var.admin.reassertSystemSwitches(
          c.get('actor'),
          { tenantId: input.tenantId, scopeId: input.scopeId },
          { appliedInUnit: instance.switchedOff },
        );
      }
      if (provisioned?.verticalVersionId) {
        // #2185: a provision carries no shapes and reconciles none, so its retirements count as
        // finished only when the version retires nothing; otherwise the sweep reconciles it. A
        // registry that cannot be read is not finished, never a failed provision.
        const outcome = provisioned.vertical
          ? await reviewedEntityGrants(c.var.admin, c.get('actor'), provisioned.vertical, provisioned.verticalVersionId).then(
              (shapes) => reconcileOutcomeOf(shapes, null),
              () => ({ retirementsFinished: false }),
            )
          : reconcileOutcomeOf(undefined, null);
        await c.var.admin.markScopeProvisioned(
          c.get('actor'),
          input.tenantId,
          input.scopeId,
          provisioned.verticalVersionId,
          outcome,
        );
      }
      return c.json(instance, 201);
    } catch (e) {
      // Propagate the vertical's own status rather than collapsing it to a 500. A
      // 403 means the platform secrets do not match — a deployment error someone
      // must act on, and indistinguishable from "the vertical is broken" once it
      // has been flattened.
      if (e instanceof ControlPlaneError) {
        // The retry above already rode out the transient window, so a 5xx here is a
        // provision the platform could not complete — record it (#559). Refusals
        // (4xx, and 501 = not implemented) stay unrecorded: the caller can read them.
        if (e.status >= 500 && e.status !== 501) {
          recordFailure({
            actor: c.get('actor'),
            operation: 'install.provision',
            vertical: slug,
            tenantId: input.tenantId,
            status: e.status,
            message: e.message,
          }, e);
        }
        return relayRefusal(c, e);
      }
      throw e;
    }
  });

  // -- vertical + version registry (#31; orchestration.md §5.6) --------------
  // Thin pass-throughs to `HostAdmin`. Register a vertical, publish a version
  // (lands PENDING — a push is not a deploy), admit/reject at the checkpoints,
  // promote a channel through the digest-diff gate, pin a scope to a version.
  //
  // A BUILDER (builder-plane.md §4) reaches only this subset (the confinement
  // middleware above), and only for verticals its tenant owns. `ownerOf` reads the
  // registry row's owner_tenant (undefined ⇒ not registered — a claimable slug).
  // `listVerticals` returns every row (the adapter does not narrow); the transport is
  // where per-principal filtering happens — here and on GET /verticals.
  const ownerOf = async (
    admin: HostAdmin, actor: PlatformActorId,
    slug: string,
  ): Promise<TenantId | null | undefined> => {
    const v = (await admin.listVerticals(actor)).find((x) => x.slug === slug);
    return v ? v.ownerTenant : undefined;
  };

  // The full registry row, for the checks that need more than the owner — whether the
  // vertical is PRIVATE (owned + not listed), which is what scopes a builder's prod
  // self-serve below.
  const verticalOf = async (admin: HostAdmin, actor: PlatformActorId, slug: string) =>
    (await admin.listVerticals(actor)).find((x) => x.slug === slug);

  /**
   * "This principal is confined, and this vertical is not its tenant's." The one
   * predicate every slug-addressed route asks.
   *
   * It is `confinedTenant`, not `kind === 'builder'`, because the question is about
   * confinement and never about which KIND of credential is confined — the dashboard's
   * tenant token (#977) is confined too, and a route asking the narrower question
   * would hand it the fleet. Staff are unconfined and always pass.
   */
  const notOwned = async (p: Principal, slug: string): Promise<boolean> => {
    const pin = confinedTenant(p);
    return pin !== null && (await ownerOf(adminFor(p), p.actor, slug)) !== pin;
  };

  /**
   * The READ twin of `notOwned`, for the routes an installed app's own pages ask
   * (versions, channels, and one version's registry, schedules, flow, model, assets). A
   * LISTED vertical is installable by every tenant, so every tenant running it reads what
   * it runs; ownership decides who may push or promote it, not who may see it. Without
   * this, the dashboard's tenant-narrowed seam (#977) reads a listed vertical another
   * tenant published as absent, and its app page shows no version at all. A PRIVATE
   * vertical stays owner-only, and so do the reads narrowed on purpose (migration SQL,
   * the prod history).
   */
  /** The bare slug of every registered vertical: what a manager's SKU may not be (#2388). */
  const verticalSlugsOf = async (admin: HostAdmin, actor: PlatformActorId): Promise<string[]> =>
    (await admin.listVerticals(actor)).map((v) => bareSlug(v.slug));

  /**
   * Whether a CONFINED principal may grant its own tenant `key` (#977): some vertical it
   * can read — its own, or a listed one — declares the key, or is the vertical whose
   * bare slug it is. The same derivation the dashboard's install makes
   * (`installEntitlements`), checked here so a credential cannot grant what no install
   * would. Read through the configured host: a check audits nothing.
   */
  /**
   * The refusal for REGISTERING a vertical whose bare slug is a plan SKU a manager declares (#2388),
   * so the manager's key does not change meaning under a later registration. A manager is a row that
   * holds the tenant-provisioner capability or declares `provisions` (the capability is granted after
   * the first push). Its own slug and the engine keys are always declarable, so they reserve nothing.
   * Only a new slug is judged; the sentence names no other vertical.
   */
  const slugClaimsSku = async (admin: HostAdmin, actor: PlatformActorId, slug: string): Promise<string | undefined> => {
    const all = await admin.listVerticals(actor);
    if (all.some((v) => v.slug === slug)) return undefined;
    const name = bareSlug(slug);
    return all.some(
      (v) =>
        (v.tenantProvisioner || v.provisions?.length) &&
        bareSlug(v.slug) !== name &&
        !ENGINE_ENTITLEMENT_KEYS.includes(name) &&
        v.entitlements?.includes(name),
    )
      ? `'${bareSlug(slug)}' is not available as a vertical name`
      : undefined;
  };

  /** The declared keys of a registry row that an install may grant: a manager's include plan SKUs. */
  const grantableOf = (v: { slug: string; entitlements?: string[]; tenantProvisioner?: boolean }, slugs: string[]): string[] =>
    grantableEntitlements(v.slug, v.entitlements ?? [], v.tenantProvisioner ? slugs : undefined);

  const tenantGrantable = async (p: Principal, key: string): Promise<boolean> => {
    const pin = confinedTenant(p);
    if (pin === null) return true;
    const all = await adminFor(p).listVerticals(p.actor);
    const slugs = all.map((v) => bareSlug(v.slug));
    const visible = all.filter((v) => v.ownerTenant === pin || v.listed);
    return visible.some((v) => {
      // The install's own derivation (`installEntitlements`): the declared keys the vertical may
      // declare, else its bare slug.
      const grantable = grantableOf(v, slugs);
      return (grantable.length > 0 ? grantable : declarableEntitlementKey(v.slug, bareSlug(v.slug), v.tenantProvisioner ? slugs : undefined) ? [bareSlug(v.slug)] : []).includes(key);
    });
  };

  const notReadable = async (p: Principal, slug: string): Promise<boolean> => {
    const pin = confinedTenant(p);
    if (pin === null) return false;
    const v = await verticalOf(adminFor(p), p.actor, slug);
    return !v || (v.ownerTenant !== pin && !v.listed);
  };

  /**
   * #2347: the one visibility rule for a rebind across verticals and for the review it answers.
   * A confined caller sees a crossing only when it can read both ends (`notReadable`: its own
   * tenant's vertical, or a listed one), so whoever may make a rebind may read what it applies, and
   * nobody reads the migrations of a vertical it could not see. A scope with no vertical (null)
   * hides nothing here: the rebind refuses it on its own terms.
   */
  const crossingHidden = async (p: Principal, source: string | null, target: string): Promise<boolean> =>
    (await notReadable(p, target)) || (source !== null && (await notReadable(p, source)));

  /** What a hidden crossing answers, the same bytes whichever end is hidden. */
  const crossingNotFound = (c: Context) => refuse(c, 'not_found', 'not found');

  // The vertical id a request actually addresses. For a BUILDER it is `<tenantSlug>/<name>`
  // (builder-plane.md §5): they send a bare `--slug`, the control plane forms the prefix
  // from their authenticated tenant — so two builders can each own a `helpdesk` with no
  // global claim race, and a builder can never name another tenant's namespace (their
  // prefix is fixed by auth). Idempotent: a builder addressing its own FULL id (e.g. the
  // `verticalSlug` a deploy response returned) is not double-prefixed — the prefix is
  // auth-derived either way, so this can never reach another tenant's namespace. Staff
  // address a vertical by its full id, so for them the raw slug is the identity. A builder
  // slug carrying any OTHER tenant's prefix yields a two-slash id that fails
  // `verticalSlug` validation / the ownership check downstream — fail-closed.
  const effectiveSlug = (p: Principal, raw: string): string =>
    p.kind === 'builder' ? (raw.startsWith(`${p.tenantSlug}/`) ? raw : `${p.tenantSlug}/${raw}`) : raw;

  // The ONE (bare slug, tenant context) → registry id resolution for the routes that
  // ADDRESS an existing vertical (#417). A builder's context is its auth (`effectiveSlug`,
  // unchanged). STAFF acting for a workspace — the CLI over a service token, the
  // dashboard's tenant-narrowed seam — name it via the same `x-substrat-tenant` header a
  // builder session uses, and the prefix is formed exactly as a pinned push forms it: a
  // bare slug the pinned workspace owns stays itself (staff hand-registrations predate
  // prefixed claims), otherwise `<workspace.slug>/<slug>` — but only when that row
  // EXISTS. Addressing never redirects to a lineage that is not there: a platform-owned
  // bare slug under an irrelevant pin, and an unknown pin, resolve to the raw slug —
  // exactly the pre-#417 behavior. Registration and deploy keep their own CLAIM
  // semantics; this helper only addresses lineages, it never decides where one lands.
  const resolveVerticalId = async (c: Context<{ Variables: Vars }>, raw: string): Promise<string> => {
    const p = c.get('principal');
    if (p.kind === 'builder') return effectiveSlug(p, raw);
    const pin = c.req.header(TENANT_HEADER)?.trim();
    if (!pin) return raw;
    const actor = c.get('actor');
    const workspace = (await c.var.admin.listTenants(actor)).find((t) => t.slug === pin || t.id === pin);
    if (!workspace || raw.startsWith(`${workspace.slug}/`)) return raw;
    if ((await ownerOf(c.var.admin, actor, raw)) === workspace.id) return raw;
    const prefixed = `${workspace.slug}/${raw}`;
    return (await ownerOf(c.var.admin, actor, prefixed)) !== undefined ? prefixed : raw;
  };

  app.get('/verticals', async (c) => {
    const page = pageParams(c);
    const all = await c.var.admin.listVerticals(c.get('actor'));
    const p = c.get('principal');
    // A builder sees only what it owns; staff see the whole registry. The narrowing
    // runs above the adapter, so the page is sliced here — over the narrowed list.
    //
    // A staff/service caller may ask for one tenant's slice instead of the registry:
    // `ownerTenant` is what that tenant owns, `visibleTo` adds the published tier (what
    // its install catalog shows). Both only ever NARROW, and both are ignored for a
    // builder, whose view is fixed by its auth — `visibleTo` would otherwise widen it.
    // The dashboard's tenant-narrowed seam sends them so it stops paging the whole
    // registry to keep a handful of rows; it still filters what comes back, so a plane
    // that predates the params (the two ship separately) changes nothing but the size.
    const ownerTenant = c.req.query('ownerTenant');
    const visibleTo = c.req.query('visibleTo');
    const visible =
      p.kind === 'builder'
        ? all.filter((v) => v.ownerTenant === p.tenantId)
        : all.filter(
            (v) =>
              (ownerTenant === undefined || v.ownerTenant === ownerTenant) &&
              (visibleTo === undefined || v.listed || v.ownerTenant === visibleTo),
          );
    // The install catalog (`visibleTo`) carries what an install may grant, not what a row declared
    // before the namespace rule (#2388), so the dashboard's install and the grant paths agree.
    const slugs = visibleTo === undefined || p.kind === 'builder' ? [] : all.map((v) => bareSlug(v.slug));
    const rows =
      visibleTo === undefined || p.kind === 'builder'
        ? visible
        : visible.map((v) => (v.entitlements ? { ...v, entitlements: grantableOf(v, slugs) } : v));
    return c.json(pageSlice(rows, page, (v) => v.slug));
  });

  // -- the service→dimensions resolver (#1231's last item) -----------------------
  // What a Cloudflare service ref MEANS: each owned vertical's serving script and
  // per-version archive scripts, mapped to the signals stamp {vertical, version}
  // plus the human label beside it. A DIRECTORY read — deliberately not behind the
  // `options.observability` 501 guard, because the join must answer (for the
  // release-health and issues views) whether or not a telemetry backend is
  // configured. The dashboard's ownedServiceRefs() fetches this instead of
  // re-deriving it, so every consumer means the same thing by `version`.
  // Cap the per-vertical fan-out and REPORT the cut — truncating silently is the
  // defect the egress route names (#859), and the same posture holds here.
  const MAX_SERVICE_REF_VERTICALS = 50;

  /**
   * Every Cloudflare service ref a tenant's own verticals deploy, mapped to the
   * signals dimensions it stamps. The ONE implementation of "what a service ref
   * means", and now also of "which service refs are this tenant's" — the two are the
   * same enumeration, and #977's observability narrowing must not be a second copy of
   * it that can drift when a third ref scheme appears.
   */
  const tenantServiceRefs = async (
    admin: HostAdmin, actor: PlatformActorId,
    tenantId: TenantId,
    slug?: string,
  ): Promise<{ entries: ServiceDimensions[]; verticalsTruncated: boolean; matched: number }> => {
    const all = (await admin.listVerticals(actor)).filter((v) => v.ownerTenant === tenantId);
    const considered = slug === undefined ? all : all.filter((v) => v.slug === slug);
    const verticalsTruncated = considered.length > MAX_SERVICE_REF_VERTICALS;
    const entries: ServiceDimensions[] = [];
    for (const v of considered.slice(0, MAX_SERVICE_REF_VERTICALS)) {
      const versions = await admin.listVersions(actor, v.slug);
      const labelOf = new Map(versions.map((ver) => [ver.id, ver.version]));
      // The stable serving script — where real traffic lands. Its version is the
      // registry row's own servingVersionId: authoritative, not the scope-derived
      // approximation the dashboard used to make.
      if (v.servingRef && v.servingVersionId) {
        entries.push(serviceDimensions.parse({
          service: v.servingRef,
          role: 'serving',
          stamp: { vertical: v.slug, version: v.servingVersionId },
          versionLabel: labelOf.get(v.servingVersionId) ?? null,
        }));
      }
      // Each per-version archive script IS its version (previews serve these).
      for (const ver of versions) {
        if (!ver.deploymentRef) continue;
        entries.push(serviceDimensions.parse({
          service: ver.deploymentRef,
          role: 'archive',
          stamp: { vertical: v.slug, version: ver.id },
          versionLabel: ver.version,
        }));
      }
    }
    return { entries, verticalsTruncated, matched: considered.length };
  };

  /**
   * The service names a CONFINED principal may see telemetry for — its tenant's own,
   * and nothing else (#977).
   *
   * `null` means unconfined (staff): no narrowing, the fleet view the console reads.
   * A truncated enumeration throws rather than narrowing to a partial set: a chart
   * missing a vertical reads as "that vertical had no traffic", and inventing silence
   * is the one answer an observability route must never give.
   */
  const ownedServices = async (p: Principal, actor: PlatformActorId): Promise<Set<string> | null> => {
    const pin = confinedTenant(p);
    if (pin === null) return null;
    const refs = await tenantServiceRefs(adminFor(p), actor, pin);
    if (refs.verticalsTruncated) {
      throw new ControlPlaneError(503, 'service map truncated: too many verticals to resolve in one answer');
    }
    return new Set(refs.entries.map((e) => e.service));
  };

  app.get('/service-refs', async (c) => {
    const p = c.get('principal');
    // The /ops-failures forced-filter pattern: a confined principal's tenant comes from
    // the principal, never the query. A staff/service caller must SAY whose view it
    // wants — answering fleet-wide on a forgotten param would leak, so refuse.
    const tenantId = confinedTenant(p) ?? c.req.query('tenantId');
    if (!tenantId) throw new ControlPlaneError(400, 'tenantId is required');
    const query = z
      .object({ tenantId: tenantIdSchema, vertical: z.string().optional() })
      .parse({ tenantId, vertical: c.req.query('vertical') });

    const actor = c.get('actor');
    const slug = query.vertical === undefined ? undefined : await resolveVerticalId(c, query.vertical);
    const { entries, verticalsTruncated, matched } = await tenantServiceRefs(c.var.admin, actor, query.tenantId, slug);
    // Non-ownership reads as absence (K-3), exactly like the per-slug registry reads.
    if (slug !== undefined && matched === 0) throw new ControlPlaneError(404, 'not found');
    return c.json({ entries, verticalsTruncated });
  });

  app.post('/verticals', async (c) => {
    const input = registerVerticalInput.parse(await c.req.json());
    const p = c.get('principal');
    if (p.kind === 'builder') {
      // The bare `--slug` becomes `<tenantSlug>/<name>`; claim it or re-register one this
      // tenant already owns (a slug owned by another tenant is refused — unreachable via
      // the prefix, backstopped by the ownership check). Owner + prefix come from the
      // principal, never trusted from the body.
      input.slug = effectiveSlug(p, input.slug);
      const owner = await ownerOf(adminFor(p), p.actor, input.slug);
      if (owner !== undefined && owner !== p.tenantId) return refuse(c, 'forbidden', 'forbidden');
      input.ownerTenant = p.tenantId;
    }
    const claimed = await slugClaimsSku(c.var.admin, c.get('actor'), input.slug);
    if (claimed) return refuseStatus(c, 422, claimed);
    // #2388: the same declaration rule as a push, for any principal that is not staff.
    if (p.kind !== 'staff') {
      const foreignKey = entitlementNamespaceRefusal(
        input.slug,
        input.entitlements ?? [],
        input.provisions?.length ? await verticalSlugsOf(c.var.admin, c.get('actor')) : undefined,
      );
      if (foreignKey) return refuseStatus(c, 422, foreignKey);
    }
    await c.var.admin.registerVertical(c.get('actor'), input);
    // Idempotent on the slug (a conflicting re-register throws below the seam), so
    // read back rather than echo the request.
    const registered = (await c.var.admin.listVerticals(c.get('actor'))).find((v) => v.slug === input.slug);
    return c.json(registered, 201);
  });

  app.get('/verticals/:slug/versions', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    // A builder reading a vertical it does not own gets 404 — indistinguishable from
    // absent, the same fail-closed reflex K-3 uses for a cross-tenant scope.
    if (await notReadable(p, slug)) {
      return refuse(c, 'not_found', 'not found');
    }
    const page = pageParams(c);
    const entries = await c.var.admin.listVersions(c.get('actor'), slug, page);
    return c.json(pageOf(entries, page.limit, (v) => v.id));
  });

  // The version already built from one source revision (`built-version.ts`), so the studio's Run
  // binds it to its preview slot instead of building the same commit again. The studio asks with
  // its service credential, so the route is in neither BUILDER_ROUTES nor the tenant allowlist,
  // and `?tenant=` is the pin a deploy carries: the studio binds what this answers without a
  // deploy, so the answer itself must prove the vertical is the team's. `notOwned` holds a
  // confined caller to the same, should one ever be let in. 404 when none is in the searched
  // window, which the caller reads as "build it".
  app.get('/verticals/:slug/builds/:revision', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    if (await notOwned(p, slug)) return refuse(c, 'not_found', 'not found');
    const pin = c.req.query('tenant');
    if (pin !== undefined && (await ownerOf(c.var.admin, c.get('actor'), slug)) !== pin) return refuse(c, 'not_found', 'not found');
    const revision = buildRevision.safeParse(c.req.param('revision'));
    if (!revision.success) return refuse(c, 'validation_failed', 'revision: a 40-character git commit');
    const version = await versionBuiltFrom(c.var.admin, c.get('actor'), slug, revision.data);
    return version ? c.json(version) : refuse(c, 'not_found', 'no recent version of this vertical was built from that revision');
  });

  app.post('/verticals/:slug/versions', async (c) => {
    const input = publishVersionInput.parse(await c.req.json());
    // The slug is in the path AND the body; they must agree (both bare for a builder),
    // the same fail-closed cross-check `(tenantId, scopeId)` makes (K-3) — a mismatch is
    // a client bug, not a silent publish under the wrong vertical.
    if (input.verticalSlug !== c.req.param('slug')) {
      return refuse(c, 'validation_failed', 'verticalSlug does not match the path');
    }
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, input.verticalSlug);
    if (await notOwned(p, slug)) {
      return refuse(c, 'forbidden', 'forbidden');
    }
    input.verticalSlug = slug;
    let scopeStores: readonly ScopeStoreNeed[] = [];
    // `manifestJson` is a string the schema cannot look inside, and every reader parses it
    // with `storedDeployManifest` and 500s on a row it refuses: the per-version reads below
    // (registry, schedules, flow, model, assets), the serving-upload rebuild that promote
    // and backout run (`serveVersionInPlace`), and `tenant-stores.ts`.
    // Hold it to that same parser here, at the trust boundary. The STORED
    // form, not the push-time one: this route keeps accepting what the platform already holds
    // (no `registry`, pre-#286 nulls), and refuses only what no reader could open. The string
    // is stored as sent — re-serializing would drop keys a newer publisher carries.
    if (input.manifestJson != null) {
      let raw: unknown;
      try {
        raw = JSON.parse(input.manifestJson);
      } catch {
        return refuse(c, 'validation_failed', 'manifestJson is not valid JSON');
      }
      const refuseManifest = (issue: { path: PropertyKey[]; message: string }, under: string[] = []) =>
        refuse(
          c,
          'validation_failed',
          `manifestJson is not a deploy manifest: ${[...under, ...issue.path].join('.') || '(root)'}: ${issue.message}`,
        );
      const checked = storedDeployManifest.safeParse(raw);
      if (!checked.success) return refuseManifest(checked.error.issues[0]!);
      if (checked.data.modules !== undefined && !checked.data.registry) {
        return refuseManifest({ path: ['registry'], message: 'required when modules are present' });
      }
      // #1869: a registry handed to this route now is NEW, so it answers to the push-time rule on
      // entity-grant shapes (no kernel namespace as an entity type), as `deployManifest` does.
      // A legacy manifest with neither modules nor registry stays accepted, as above.
      if (checked.data.registry) {
        const registry = pushedPermissionRegistry.safeParse(checked.data.registry);
        if (!registry.success) return refuseManifest(registry.error.issues[0]!, ['registry']);
        const moduleProblems = pushedModuleRegistryProblems(checked.data.modules, registry.data);
        if (moduleProblems.length > 0) return refuseManifest({ path: ['registry', 'permissions'], message: moduleProblems.join('; ') });
        // #2732: a landing's mode as the modules declare it, so an on-request one is never stored as every-install.
        const landingProblems = pushedLandingProblems(checked.data.modules, registry.data);
        if (landingProblems.length > 0) return refuseManifest({ path: ['registry', 'connections'], message: landingProblems.join('; ') });
        // #3161: the digest-covered copy of the delegations says what the modules declare.
        const delegationProblems = pushedDelegationProblems(checked.data.modules, registry.data);
        if (delegationProblems.length > 0) return refuseManifest({ path: ['registry', 'delegations'], message: delegationProblems.join('; ') });
      }
      // #2430: an owner grant is a person's, so it holds no key the registry reserves.
      const ownerGrants = pushedOwnerGrantProblems(checked.data);
      if (ownerGrants.length > 0) return refuseManifest({ path: ['ownerGrants'], message: ownerGrants.join('; ') });
      const connectorProblems = pushedConnectorProblems(checked.data);
      if (connectorProblems.length > 0) return refuseManifest({ path: ['connectors'], message: connectorProblems.join('; ') });
      // #2993 part 4: the declared scope types hold together, and each type's stores are declared ones.
      const scopeTypeProblems = pushedScopeTypeProblems(checked.data);
      if (scopeTypeProblems.length > 0) return refuseManifest({ path: ['registry', 'scopeTypes'], message: scopeTypeProblems.join('; ') });
      scopeStores = checked.data.scopeStores;
    }
    // #2210: publishing records the version's store bindings for the whole vertical's lifecycle
    // (backup, wipe, erasure, the meter), so its store scripts are put in place first, as a push
    // does: a driver with no approved release refuses here, and nothing is published. The publish is
    // made under the push's shared hold (#2816), so a rollout walks this vertical or waits for it.
    await ensureScopeStoresOf(c.var.admin, c.get('actor'), 'deploy', slug, scopeStores, async () => (await ownerOf(c.var.admin, c.get('actor'), slug)) ?? null, async (renew) => {
      await renew();
      await c.var.admin.publishVersion(c.get('actor'), input);
    });
    const version = await c.var.admin.getVersion(c.get('actor'), input.id, slug);
    return c.json(version, 201);
  });

  // The declared permission registry (D-39, #336) that ships inside one version's manifest:
  // keys+descriptions, role templates, entity-grant shapes — the machine-readable twin of
  // PERMISSIONS.md. Owner-narrowed exactly like the versions list (a builder reading a vertical
  // it does not own gets 404). `registry` is null for a version that retained no manifest
  // (pushed pre-#286) or declared no surface. The dashboard renders and diffs it; the promotion
  // permission-diff checkpoint stays the human gate — this route only reads.
  app.get('/verticals/:slug/versions/:id/registry', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    if (await notReadable(p, slug)) {
      return refuse(c, 'not_found', 'not found');
    }
    const json = await c.var.admin.versionManifest(c.get('actor'), slug, c.req.param('id'));
    const registry = json ? (storedDeployManifest.parse(JSON.parse(json)).registry ?? null) : null;
    return c.json({ registry });
  });

  // The SQL migrations one version adds on top of another (#1677): what the promote dialog
  // and `substrat promote` show before a migration change is acknowledged. `?base=` names the
  // version to compare against (the one `prod` serves); without it every migration is listed.
  // Owner-narrowed like `/registry`, and never widened: migration SQL describes a schema.
  // `migrations` is null for a version that carries none (pushed before the field, or over
  // the push's cap), which a reader must show as "SQL not available", never as
  // "no migrations". Bounded in count and bytes (`migrationsOnTop`). The SQL is stored apart
  // from the manifest (#1764), so this reads it without parsing either manifest.
  app.get('/verticals/:slug/versions/:id/migrations', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    if (await notOwned(p, slug)) {
      return refuse(c, 'not_found', 'not found');
    }
    // `versionMigrations` refuses a version of another vertical, so `base` cannot reach one.
    const migrationsOf = (id: string) => c.var.admin.versionMigrations(c.get('actor'), slug, id);
    const versionOf = async (id: string) => {
      const v = await c.var.admin.getVersion(c.get('actor'), id, slug);
      if (!v) throw substratError('not_found', `unknown version ${id} for vertical '${slug}'`);
      return v;
    };
    const base = c.req.query('base');
    const incomingId = c.req.param('id');
    const [incoming, baseline, incomingVersion, baseVersion] = await Promise.all([
      migrationsOf(incomingId),
      base === undefined ? undefined : migrationsOf(base),
      versionOf(incomingId),
      base === undefined ? null : versionOf(base),
    ]);
    // #2333: the binding a promote's acknowledgement carries, computed from the very rows this
    // answer shows, in this answer — so a client cannot show one diff and bind another. The
    // promote recomputes it from its own stored rows and refuses when it no longer matches.
    const review: PromotionReviewBinding = {
      base: base ?? null,
      digest: await promoteReviewDigest(
        baseVersion && { ...baseVersion, migrations: baseline ?? null },
        { ...incomingVersion, migrations: incoming },
      ),
    };
    // #2351: whether the incoming set was read from the version's bundle, or only declared by its
    // push (pushed before the read, or a bundle that exposes no registrations). A version storing none was
    // compared with nothing, whatever it recorded.
    const readFromBundle = incoming !== null && !!(await c.var.admin.versionMigrationsExtracted?.(c.get('actor'), slug, incomingId));
    return c.json({ migrations: incoming === null ? null : migrationsOnTop(incoming, baseline), review, readFromBundle });
  });

  // The emitted entity model (#1214) one version ships: entities, field schemas, parent
  // edges, declared lifecycles — read out of the same retained manifest as the registry
  // above, and owner-narrowed the same way. `model` is null for a version pushed by a
  // pre-#1214 CLI or by a vertical with no model.json — the dashboard's Model tab renders
  // an empty state for both, and distinguishing them buys the tenant nothing.
  // #1232: the declared schedules of ONE version — what the dashboard's schedule-health
  // view joins the sweep record against. Null for a version pushed before the field.
  app.get('/verticals/:slug/versions/:id/schedules', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    if (await notReadable(p, slug)) {
      return refuse(c, 'not_found', 'not found');
    }
    const json = await c.var.admin.versionManifest(c.get('actor'), slug, c.req.param('id'));
    const parsed = json ? storedDeployManifest.parse(JSON.parse(json)) : null;
    // #1232: freshness rides the same read — the manifest is already in hand, and a
    // sibling route would cost a second full parse for a field sitting beside this one.
    return c.json({ schedules: parsed?.schedules ?? null, freshness: parsed?.freshness ?? null });
  });

  /**
   * The declared FLOW of one version (#1234): every event type its modules say they
   * emit or consume, and the providers the vertical requires — the declared half of
   * a declared-vs-observed finding.
   *
   * Its own route rather than a ride on `/model`, unlike freshness on `/schedules`:
   * the model is the largest thing on a manifest, and the flow card needs none of it.
   * `declaredEvents` is null for a version pushed before the field existed, which the
   * caller must keep apart from a version that declares no events at all — the second
   * is a finding, the first is nothing to say.
   */
  app.get('/verticals/:slug/versions/:id/flow', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    if (await notReadable(p, slug)) {
      return refuse(c, 'not_found', 'not found');
    }
    const json = await c.var.admin.versionManifest(c.get('actor'), slug, c.req.param('id'));
    const parsed = json ? storedDeployManifest.parse(JSON.parse(json)) : null;
    const delegations = parsed ? delegationsOf(parsed) : null;
    return c.json({
      declaredEvents: parsed?.declaredEvents ?? null,
      // Whether that surface is the whole declaration or a sample cut at the cap. The
      // reader's "N of M checked" is a completeness claim, and it may not be made about
      // a manifest that says it was truncated.
      declaredEventsTruncated: parsed?.declaredEventsTruncated ?? false,
      requires: parsed?.requires ?? [],
      // The other two bands of the flow map (#1234), off the same parse. `schedules`
      // also has its own route, which answers a different question — did the run
      // happen — while this one wants the declaration as a node.
      schedules: parsed?.schedules ?? [],
      outbound: parsed?.outbound ?? [],
      // The peer verticals this version declares it calls (#1706) — `outbound`'s sibling
      // one band over: the same kind of declared reach, at another of the tenant's apps
      // rather than at a third-party host. `null` is a FACT, not missing data: a version
      // pushed before the declaration existed is unenforced, which a reader must be able
      // to tell from a version that declares it calls nothing.
      calls: parsed?.calls ?? null,
      // #3161: which apps may act for a person in this version, off its registry. Left out when the
      // version cannot say (`delegationsOf`: pushed before the field), which a reader keeps apart
      // from `[]`: it revokes on `[]` and must never revoke on a version that did not say.
      ...(delegations === null ? {} : { delegations }),
    });
  });

  // Published documentation only, never source files. Same owner/listed visibility as model.
  app.get('/verticals/:slug/versions/:id/concept', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    if (await notReadable(p, slug)) return refuse(c, 'not_found', 'not found');
    const json = await c.var.admin.versionManifest(c.get('actor'), slug, c.req.param('id'));
    const parsed = json ? storedDeployManifest.parse(JSON.parse(json)) : null;
    return c.json({ concept: parsed?.concept ?? null });
  });

  app.get('/verticals/:slug/versions/:id/model', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    if (await notReadable(p, slug)) {
      return refuse(c, 'not_found', 'not found');
    }
    const json = await c.var.admin.versionManifest(c.get('actor'), slug, c.req.param('id'));
    const parsed = json ? storedDeployManifest.parse(JSON.parse(json)) : null;
    // #1321 rides this read for the reason the freshness field rides the schedules
    // one: the manifest is already parsed, and the field sits beside the model the
    // caller is asking about — a sibling route would pay for a second full parse.
    return c.json({ model: parsed?.model ?? null, outputSurface: parsed?.outputSurface ?? null });
  });

  // The static files (#340) one version ships: path, size, content type, content address —
  // read straight out of the retained manifest, which is where they were persisted for the
  // promote path anyway. Owner-narrowed exactly like the registry route above. `assets` is
  // null for a version that retained no manifest (pushed pre-#286) or shipped no static
  // files; the two are distinguishable by the caller only as "nothing to show", which is
  // all the dashboard panel needs to render an empty state.
  app.get('/verticals/:slug/versions/:id/assets', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    if (await notReadable(p, slug)) {
      return refuse(c, 'not_found', 'not found');
    }
    const json = await c.var.admin.versionManifest(c.get('actor'), slug, c.req.param('id'));
    const assets = json ? (storedDeployManifest.parse(JSON.parse(json)).assets ?? null) : null;
    return c.json({ assets });
  });

  app.post('/verticals/:slug/versions/:id/admit', async (c) => {
    const slug = c.req.param('slug');
    const id = c.req.param('id');
    // #3612: with the switch on, a listed app's version is admitted only on stored bytes. Read by id,
    // as the admission itself is, and judged on the app the version belongs to, whatever the path names.
    const version = options.bundleAdmission === 'enforce' ? await c.var.admin.getVersion(c.get('actor'), id) : undefined;
    const undigested = version && await undigestedListedRefusal(c.var.admin, c.get('actor'), version.verticalSlug, version);
    if (undigested) throw undigested;
    await c.var.admin.admitVersion(c.get('actor'), id);
    return c.json(await c.var.admin.getVersion(c.get('actor'), id, slug));
  });

  app.post('/verticals/:slug/versions/:id/reject', async (c) => {
    const slug = c.req.param('slug');
    const id = c.req.param('id');
    const { note } = rejectVersionBody.parse(await c.req.json());
    await c.var.admin.rejectVersion(c.get('actor'), id, note);
    return c.json(await c.var.admin.getVersion(c.get('actor'), id, slug));
  });

  // A builder REQUESTS publication of a vertical it owns (marketplace-publish.md §5) — any owner
  // may ask; the staff `listing` flip below is the review gate. Owner-checked (like promote).
  app.post('/verticals/:slug/publish-request', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    if (await notOwned(p, slug)) {
      return refuse(c, 'not_found', 'not found');
    }
    await c.var.admin.requestPublish(c.get('actor'), slug);
    return c.json({ slug, requested: true });
  });

  // Publish/unpublish a vertical to the PUBLIC marketplace (marketplace-publish.md §5). Staff
  // admission of a publish request — NOT in BUILDER_ROUTES, so a builder is refused (the review
  // gate). `listed` then makes `availableCatalog` offer it to every tenant + resolves the request.
  app.post('/verticals/:slug/listing', async (c) => {
    const slug = c.req.param('slug');
    const { listed } = z.object({ listed: z.boolean() }).parse(await c.req.json());
    // #3612: with the switch on, an app is listed only while prod runs a version admitted on its bytes.
    if (listed && options.bundleAdmission === 'enforce') {
      const prod = (await c.var.admin.listChannels(c.get('actor'), slug)).find((ch) => ch.channel === 'prod');
      const version = prod && await c.var.admin.getVersion(c.get('actor'), prod.versionId, slug);
      if (version && !version.bundleDigest) {
        return refuse(
          c,
          'conflict',
          `prod runs version ${version.id}, pushed before the control plane took a digest of its bytes, so no admission ` +
            `of it vouches for them; push the release again, admit it and promote it, then list '${slug}'`,
          { reason: BUNDLE_NOT_ADMITTED_REASON, version: version.id },
        );
      }
    }
    await c.var.admin.setVerticalListed(c.get('actor'), slug, listed);
    return c.json({ slug, listed });
  });

  // The install kill-switch (staff-only — not in BUILDER_ROUTES, so a builder is
  // refused by the confinement middleware). Blocks NEW installs; existing scopes
  // keep serving. Orthogonal to /listing (visibility).
  app.post('/verticals/:slug/install-block', async (c) => {
    const slug = c.req.param('slug');
    const { blocked } = z.object({ blocked: z.boolean() }).parse(await c.req.json());
    await c.var.admin.setVerticalInstallsBlocked(c.get('actor'), slug, blocked);
    return c.json({ slug, installsBlocked: blocked });
  });

  // Grant/revoke the TENANT-PROVISIONER capability (#412) — whether this vertical's scopes
  // may enqueue provision-tenant / set-entitlements intents the platform executes. Staff-only
  // (not in BUILDER_ROUTES): granting platform authority is precisely the seam a vertical's
  // owner must not control. The drain's admitManager reads the flag at execution time.
  app.post('/verticals/:slug/tenant-provisioner', async (c) => {
    const slug = c.req.param('slug');
    const { granted } = z.object({ granted: z.boolean() }).parse(await c.req.json());
    await c.var.admin.setVerticalTenantProvisioner(c.get('actor'), slug, granted);
    return c.json({ slug, tenantProvisioner: granted });
  });

  // Email sending is owner-managed from the dashboard; the registry grant applies to
  // every installation of this vertical. Tenant credentials must own the vertical.
  app.get('/verticals/:slug/email-sender', async (c) => {
    const slug = c.req.param('slug');
    if (await notOwned(c.get('principal'), slug)) return refuse(c, 'forbidden', 'forbidden');
    const vertical = await verticalOf(c.var.admin, c.get('actor'), slug);
    if (!vertical) return refuse(c, 'not_found', 'vertical not found');
    return c.json({ slug, emailSender: !!vertical.emailSender });
  });
  app.post('/verticals/:slug/email-sender', async (c) => {
    const slug = c.req.param('slug');
    if (await notOwned(c.get('principal'), slug)) return refuse(c, 'forbidden', 'forbidden');
    const { granted } = z.object({ granted: z.boolean() }).parse(await c.req.json());
    await c.var.admin.setVerticalEmailSender(c.get('actor'), slug, granted);
    return c.json({ slug, emailSender: granted });
  });

  /**
   * The app's Workers trace rates (#3358): what its owner asked for, the environment's defaults,
   * and what an upload would declare now. Owner-managed from the dashboard, because the owner is
   * who the volume is billed to. A setting of the APP: one serving script serves every tenant that
   * installed it (K-33), so no tenant can be traced apart. Stored only — it reaches the serving
   * script at the next promote and a preview script at the push that creates it, which whoever
   * shows it must say, so nobody reads a change as live.
   */
  const traceSamplingOf = (v: { slug: string; traceSampling?: number; previewTraceSampling?: number }) => {
    const asked = { serving: v.traceSampling ?? 0, previews: v.previewTraceSampling ?? 0 };
    const defaults = { serving: options.traceSampling?.serving ?? 0, previews: options.traceSampling?.previews ?? 0 };
    return {
      slug: v.slug,
      asked,
      defaults,
      effective: {
        serving: effectiveTraceSampling(asked.serving, defaults.serving) ?? 0,
        previews: effectiveTraceSampling(asked.previews, defaults.previews) ?? 0,
      },
    };
  };
  app.get('/verticals/:slug/trace-sampling', async (c) => {
    const slug = c.req.param('slug');
    if (await notOwned(c.get('principal'), slug)) return refuse(c, 'forbidden', 'forbidden');
    const vertical = await verticalOf(c.var.admin, c.get('actor'), slug);
    if (!vertical) return refuse(c, 'not_found', 'vertical not found');
    return c.json(traceSamplingOf(vertical));
  });
  app.post('/verticals/:slug/trace-sampling', async (c) => {
    const slug = c.req.param('slug');
    if (await notOwned(c.get('principal'), slug)) return refuse(c, 'forbidden', 'forbidden');
    const rates = verticalTraceSampling.parse(await c.req.json());
    await c.var.admin.setVerticalTraceSampling(c.get('actor'), slug, rates);
    return c.json(traceSamplingOf({ slug, traceSampling: rates.serving, previewTraceSampling: rates.previews }));
  });

  // Delete a vertical + its versions and channels. Refused below the seam while any
  // scope is still bound — surfaces as a 4xx via mapError, naming the count. Dispatch
  // scripts become orphans for cleanup (#248).
  //
  // A CONFINED principal deletes only what its tenant owns (#977). This route had no
  // ownership check at all, because it was staff-only and the dashboard — which calls
  // it — checked ownership in its own worker before asking. That check was the whole
  // guard on a destructive registry write, and it lived in the caller.
  app.delete('/verticals/:slug', async (c) => {
    const slug = c.req.param('slug');
    // 404, not 403: a slug this tenant does not own reads as absent, the same
    // existence-hiding reflex the registry's other per-slug reads use (K-3).
    if (await notOwned(c.get('principal'), slug)) return refuse(c, 'not_found', 'not found');
    await c.var.admin.deleteVertical(c.get('actor'), slug);
    return c.json({ slug, deleted: true });
  });

  // Who owned a vertical slug when (#2501): every period, opened when the slug was registered and
  // closed when it was deleted, so a past period bills the builder who owned the vertical then.
  // Staff-only, like `/meters`: absent from BUILDER_ROUTES and from the tenant credential's pins.
  // Served for a deleted slug too, which is the point; a slug never registered has no period.
  // The FULL slug, read as given: unlike the routes behind `resolveVerticalId`, the tenant pin is
  // ignored, since it resolves a bare name through the registry row a deleted slug no longer has.
  // A bare name is read as a slug of its own; one never registered answers with no periods.
  app.get('/verticals/:slug/owners', async (c) => {
    const admin = c.var.admin;
    if (!admin.listVerticalOwners) return refuseStatus(c, 501, 'this control plane keeps no ownership history');
    const slug = verticalSlug.parse(c.req.param('slug'));
    return c.json(verticalOwnersReading.parse({ slug, owners: await admin.listVerticalOwners(c.get('actor'), slug) }));
  });

  // K-69 (rfc/tenant-scale.md §7.5): how far the provision reconcile has reached this vertical's
  // installs, idle ones included, counted per version run and per receipt. Staff-only: absent from
  // BUILDER_ROUTES and the tenant pins, since it counts other tenants' installs. The full slug.
  app.get('/verticals/:slug/reconcile-progress', async (c) => {
    const slug = verticalSlug.parse(c.req.param('slug'));
    return c.json(await readReconcileProgress(c.var.admin, c.get('actor'), slug));
  });

  // K-69 (#3540): the on-wake reconcile against the batched pass, per version, from the same scope
  // rows and the receipts' admin-log rows filed by the path that wrote them. Staff-only for the same
  // reason as the progress count, and the same way: absent from BUILDER_ROUTES and the tenant pins.
  // `since` is required (the promote the reading is about): the admin log is never pruned.
  app.get('/verticals/:slug/reconcile-parity', async (c) => {
    const slug = verticalSlug.parse(c.req.param('slug'));
    const query = reconcileParityQuery.parse({ since: c.req.query('since'), until: c.req.query('until'), version: c.req.query('version') });
    return c.json(await readReconcileParity(c.var.admin, c.get('actor'), slug, query));
  });

  app.get('/verticals/:slug/channels', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    if (await notReadable(p, slug)) {
      return refuse(c, 'not_found', 'not found');
    }
    const page = pageParams(c);
    const entries = await c.var.admin.listChannels(c.get('actor'), slug, page);
    return c.json(pageOf(entries, page.limit, (ch) => ch.channel));
  });

  // The promotion timeline (newest first) — what a rollback UI picks a target from.
  // Owner-narrowed like the channel read above: a builder sees only its own verticals'
  // history, and a foreign slug 404s indistinguishably from an absent one.
  app.get('/verticals/:slug/channels/:channel/history', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    const rawChannel = c.req.param('channel');
    if (rawChannel !== 'prod') {
      return refuse(c, 'validation_failed', `channel '${rawChannel}' is retired — only 'prod' has history`);
    }
    const channel = channelName.parse(rawChannel);
    if (await notOwned(p, slug)) {
      return refuse(c, 'not_found', 'not found');
    }
    const page = pageParams(c);
    const entries = await c.var.admin.listChannelHistory(c.get('actor'), slug, channel, page);
    return c.json(pageOf(entries, page.limit, (e) => e.id));
  });

  /**
   * Puts the store scripts a version's declared stores need in place, before its vertical is
   * uploaded (#2210). A declaration with no uploader configured is refused (501) rather than
   * served without its store. A failure is recorded as an ops failure at stage `store-upload`
   * (#559), then rethrown, so the push or serve answers it and the vertical upload never runs.
   * The row carries the vertical's owner, so it shows in that tenant's failure view; the serve
   * path reads the owner only once something has failed.
   *
   * `then` runs after the uploads, still under the shared holds (#2816): a push or a publish passes
   * the step that records the version's store declarations, so a rollout either finds the vertical
   * in what it walks or is refused until that step is done. `renew` renews every hold, and refuses
   * (409) once one has lapsed; `then` calls it right before it records. A failure in `then` is not
   * recorded here: it is the caller's to answer.
   */
  const ensureScopeStoresOf = async <T = void>(
    admin: HostAdmin, actor: PlatformActorId,
    operation: 'deploy' | 'serve',
    slug: string,
    stores: readonly ScopeStoreNeed[],
    owner: () => Promise<TenantId | null>,
    then: (renew: () => Promise<void>) => Promise<T> = async () => undefined as T,
  ): Promise<T> => {
    if (stores.length === 0) return then(async () => undefined);
    // D-67: a driver whose registration names its verticals serves those only, refused before any
    // hold is taken or anything is uploaded.
    for (const store of stores) {
      const registration = (options.storeDrivers ?? STORE_DRIVERS).find((k) => k.driver === store.driver);
      if (registration && !storeDriverServesVertical(registration, slug)) {
        throw new ControlPlaneError(403, `${operation} refused: scope store driver '${store.driver}' does not serve vertical '${slug}'`);
      }
    }
    const holder = ulid();
    const drivers = [...new Set(stores.map((store) => store.driver))].sort();
    const held: string[] = [];
    const renewHolds = async (when: string) => {
      for (const each of held) {
        if (!(await admin.holdStoreDriver(actor, { driver: each, holder, mode: 'shared', ttlMs: PUSH_HOLD_TTL_MS, renew: true }))) {
          throw new ControlPlaneError(409, `${operation} refused: the hold on scope store driver '${each}' lapsed ${when}; try again`);
        }
      }
    };
    const renew = () => renewHolds('during the upload');
    try {
      try {
        if (!options.ensureScopeStores) {
          throw new ControlPlaneError(
            501,
            `${operation} refused: '${slug}' declares a scope store and this control plane uploads no store script`,
          );
        }
        // A shared hold on each driver (#2300): a rollout holds it exclusively, and a rebuild that read
        // a script's release before a rollout moved it would upload the old release back over it.
        // Neither the refusal nor anything else here names another vertical: a push answers its own.
        for (const driver of drivers) {
          if (!(await admin.holdStoreDriver(actor, { driver, holder, mode: 'shared', ttlMs: PUSH_HOLD_TTL_MS }))) {
            throw new ControlPlaneError(409, `${operation} refused: scope store driver '${driver}' is being rolled out; try again in a few minutes`);
          }
          held.push(driver);
        }
        const loadRelease = options.storeReleases
          ? storedReleaseLoader({ admin, actor, bytes: options.storeReleases.bytes })
          : async () => undefined;
        // One driver at a time, each renewing every hold first: a push whose uploads outlast a hold
        // stops (409) rather than upload after a rollout could have taken the driver.
        for (const driver of drivers) {
          await renew();
          const registration = (options.storeDrivers ?? STORE_DRIVERS).find((k) => k.driver === driver);
          if (!registration) throw new ControlPlaneError(403, `scope store driver '${driver}' is not registered`);
          // Read under the shared hold (D-65): a revoke takes the driver exclusively, so one written
          // before this read is seen, and none is written until this upload is done.
          const approvals = await readStoreDriverApprovals(admin, actor, registration);
          await options.ensureScopeStores({ vertical: slug, stores: stores.filter((store) => store.driver === driver), loadRelease, approvals });
        }
      } catch (e) {
        recordFailure(
          {
            actor,
            operation: `${operation}.store-upload`,
            stage: 'store-upload',
            vertical: slug,
            tenantId: await owner().catch(() => null),
            status: e instanceof ControlPlaneError ? e.status : 502,
            message: e instanceof Error ? e.message : String(e),
          },
          e,
        );
        throw e;
      }
      return await then(() => renewHolds('before the version was recorded'));
    } finally {
      for (const driver of held) await admin.releaseStoreDriverHold(actor, { driver, holder }).catch(() => undefined);
    }
  };

  /**
   * Upload `bundle` to the script `ref`, a deployment of `slug`, with what the control plane's
   * settings give it for the envelope's verifier (RFC wire-signing step 2, follow-on 3:
   * `wireUploadFor`) added to its bindings. Both uploads of a vertical's script go through here, so
   * no upload path can leave the lists out. A refused setting or refused lists give nothing, and are
   * logged and recorded as an operational failure by reason, never with a key. Answers what the
   * upload gave, for its record (`recordWireUpload`).
   */
  const deployVerticalScript = async (
    deploy: DeployVerticalFn,
    admin: HostAdmin,
    actor: PlatformActorId,
    slug: string,
    ref: string,
    kind: 'serving' | 'preview',
    bundle: VerticalBundle,
    inPlace?: InPlaceUpload,
  ): Promise<WireUpload> => {
    // #3358: the trace rate is decided here, per upload, so both uploads of a script read it the
    // same way: the app's own request for this kind of script, floored at the environment's default.
    const app = await verticalOf(admin, actor, slug);
    const traceSampling = effectiveTraceSampling(
      (kind === 'serving' ? app?.traceSampling : app?.previewTraceSampling) ?? 0,
      kind === 'serving' ? options.traceSampling?.serving : options.traceSampling?.previews,
    );
    if (traceSampling !== undefined) bundle = { ...bundle, traceSampling };
    const wire = await wireUploadFor(options.wireUpload, { vertical: slug, deploymentRef: ref, bundle });
    if (wire.refusal !== null) {
      console.error(JSON.stringify({ substrat: 'wire-upload', vertical: slug, deploymentRef: ref, withheld: wire.record.withheld, reason: wire.refusal }));
      recordFailure({ actor, operation: 'deploy.wire-upload', stage: wire.record.withheld, vertical: slug, message: `no key lists given to ${ref}: ${wire.refusal}` });
    }
    await deploy(ref, { ...bundle, bindings: [...bundle.bindings, ...wire.bindings] }, inPlace);
    return wire;
  };

  /**
   * The capability record of an upload that succeeded (RFC wire-signing §7, Q8). A write that fails
   * never fails the upload, which is done: it is logged and recorded as an operational failure, and
   * the readiness report reads a deployment with no record as unknown, never as ready.
   */
  const recordWireUpload = async (admin: HostAdmin, actor: PlatformActorId, versionId: string, wire: WireUpload): Promise<void> => {
    if (!admin.recordWireAuth) return;
    const { vertical, deploymentRef, record } = wire;
    try {
      await admin.recordWireAuth(actor, { deploymentRef, verticalSlug: vertical, versionId, record, recordedAt: new Date().toISOString() });
    } catch (error) {
      console.error(JSON.stringify({ substrat: 'wire-upload-record-failed', vertical, deploymentRef, error: error instanceof Error ? error.name : 'error' }));
      recordFailure({ actor, operation: 'deploy.wire-record', vertical, version: versionId, message: `the capability record of ${deploymentRef} was not written` }, error);
    }
  };

  /**
   * #2351: what a bundle registers, against the migrations its version declares (`declared`, null
   * when it stores none): `read` with the digest to record, `unmarked` when the bundle exposes no
   * registrations (an adapter from before them) or nothing is configured to read it, `differs`
   * when the two sets are not the same, `failed` when the bundle could not be evaluated or did not
   * settle, `unavailable` when the loader itself failed (the platform's, and retryable).
   */
  type BundleMigrationsRead =
    | { kind: 'read'; digest: string }
    | { kind: 'unmarked' }
    | { kind: 'differs' | 'failed' | 'unavailable'; message: string };
  const readBundleMigrations = async (
    bundle: Parameters<ExtractMigrationsFn>[0],
    declared: readonly DeclaredMigration[] | null,
  ): Promise<BundleMigrationsRead> => {
    if (!options.extractMigrations) return { kind: 'unmarked' };
    let registered: DeclaredMigration[] | null;
    try {
      registered = await options.extractMigrations(bundle);
    } catch (e) {
      if (e instanceof MigrationLoaderUnavailable) return { kind: 'unavailable', message: e.message };
      if (!(e instanceof MigrationExtractionError)) throw e;
      return { kind: 'failed', message: e.message };
    }
    if (!registered) return { kind: 'unmarked' };
    const problem = declared && extractedMigrationsProblem(declared, registered);
    if (problem) return { kind: 'differs', message: extractedMigrationsRefusal(problem) };
    return { kind: 'read', digest: await extractedMigrationsDigest(registered) };
  };

  /**
   * #2351: a version pushed before its bundle was read is read once, at its first promote, from
   * its archive script. Same set: recorded, and the promote goes on. Another set: the refusal,
   * before anything moves. No registrations, or a bundle that cannot be read here (it was
   * accepted at push, before this read existed): the promote goes on as it did, unrecorded, so such
   * a version is read again at every promote. A version storing no migrations has nothing to
   * compare, and one that is not admitted is refused by the promote without a read.
   */
  const bundleMigrationsRefusal = async (admin: HostAdmin, actor: PlatformActorId, slug: string, versionId: string): Promise<string | null> => {
    if (!options.extractMigrations || !options.fetchVerticalModules || !admin.versionMigrationsExtracted || !admin.recordMigrationsExtracted) {
      return null;
    }
    const [extracted, declared, version, manifestJson] = await Promise.all([
      admin.versionMigrationsExtracted(actor, slug, versionId),
      admin.versionMigrations(actor, slug, versionId),
      admin.getVersion(actor, versionId, slug),
      admin.versionManifest(actor, slug, versionId),
    ]);
    if (extracted !== null || declared === null || version?.admission !== 'admitted' || !version.deploymentRef || !manifestJson) return null;
    const manifest = storedDeployManifest.parse(JSON.parse(manifestJson));
    // An archive that cannot be read back is the serve's to report, after the promote, as it is today.
    const modules = await options.fetchVerticalModules(version.deploymentRef).catch(() => null);
    if (!modules) return null;
    const read = await readBundleMigrations(
      { entry: manifest.entry, compatibilityDate: manifest.compatibilityDate, compatibilityFlags: manifest.compatibilityFlags, modules },
      declared,
    );
    if (read.kind === 'differs') return read.message;
    if (read.kind === 'read') await admin.recordMigrationsExtracted(actor, slug, versionId, read.digest);
    return null;
  };

  /**
   * K-65 (#3539 part 2): whether serving `versionId` releases a NEW major of a listed app, served
   * from a script of its own beside the major the serving script runs now, and which two majors.
   * Null for a private app (a new major replaces its script in place, as any promote does), for a
   * first serve (an app keeps the script it has), and wherever a label is not semver.
   */
  const newMajorOf = async (
    admin: HostAdmin,
    actor: PlatformActorId,
    slug: string,
    versionId: string,
    serving?: Awaited<ReturnType<HostAdmin['verticalServing']>>,
  ): Promise<{ major: number; earlier: number } | null> => {
    if (!(await verticalOf(admin, actor, slug))?.listed) return null;
    const current = serving === undefined ? await admin.verticalServing(actor, slug) : serving;
    if (!current || current.versionId === versionId) return null;
    const [incoming, served] = await Promise.all([
      admin.getVersion(actor, versionId, slug),
      admin.getVersion(actor, current.versionId, slug),
    ]);
    const major = incoming ? majorOf(incoming.version) : null;
    const earlier = served ? majorOf(served.version) : null;
    return major !== null && earlier !== null && major > earlier ? { major, earlier } : null;
  };

  /**
   * #3612: why a LISTED app's version is not admitted on its bytes: it was pushed before the control
   * plane took a digest of them, so a staff admission of it vouches for no bytes. Null for a version
   * that has a digest, for an app that is not listed (its owner admits it, D-36), and unless the
   * switch is on. Needs no bytes, so a promote judges it before anything moves.
   */
  const undigestedListedRefusal = async (
    admin: HostAdmin,
    actor: PlatformActorId,
    slug: string,
    version: Pick<VerticalVersion, 'id' | 'bundleDigest'>,
  ): Promise<Error | null> => {
    if (options.bundleAdmission !== 'enforce' || version.bundleDigest) return null;
    if ((await verticalOf(admin, actor, slug))?.listed !== true) return null;
    return substratError(
      'conflict',
      `version ${version.id} of the listed app '${slug}' was pushed before the control plane took a digest of its ` +
        'bytes, so no admission of it vouches for them; push the release again and admit the new version',
      { reason: BUNDLE_NOT_ADMITTED_REASON },
    );
  };

  /**
   * #3612: judge the bytes an upload read back from `version`'s archive script against the digest the
   * control plane took at its push, before they are uploaded anywhere. Every upload writes one
   * `bundle-admission` line saying what it found, switch or no switch. Bytes that are not the stored
   * ones are recorded as an operational failure, and refused when the switch is on; so is a listed
   * app's version pushed before the digest (`undigestedListedRefusal`).
   */
  const judgeUploadBytes = async (
    admin: HostAdmin,
    actor: PlatformActorId,
    slug: string,
    version: Pick<VerticalVersion, 'id' | 'bundleDigest'>,
    modules: VerticalBundle['modules'],
    upload: 'serve' | 'environment',
  ): Promise<void> => {
    const outcome = await bundleAdmissionOutcome(version.bundleDigest, modules);
    const enforced = options.bundleAdmission === 'enforce';
    console.log(JSON.stringify({ substrat: 'bundle-admission', vertical: slug, versionId: version.id, upload, outcome: outcome.kind, enforced }));
    if (outcome.kind === 'mismatched') {
      const message =
        `the module bytes read back from version ${version.id}'s archive script are not the ones the control plane ` +
        `stored at its push (stored ${outcome.admitted.slice(0, 12)}…, read ${outcome.digest.slice(0, 12)}…)`;
      recordFailure({ actor, operation: 'deploy.bundle-admission', stage: upload, vertical: slug, version: version.id, message });
      if (enforced) {
        throw substratError('conflict', `${message}; nothing was uploaded. Push the release again`, { reason: BUNDLE_NOT_ADMITTED_REASON });
      }
      return;
    }
    if (outcome.kind === 'undigested') {
      const refusal = await undigestedListedRefusal(admin, actor, slug, version);
      if (refusal) throw refusal;
    }
  };

  /**
   * Serve a version IN PLACE (#286): upload its bundle onto the vertical's ONE stable
   * serving script, where every scope's data DO lives — this is the step that makes a
   * promote carry data forward instead of stranding it in the outgoing version's
   * script. Reads the module bytes back from the version's archive script and the
   * upload metadata from its retained manifest; the first serve creates the script
   * (full DO-class migrations), later serves update it (secrets kept, class delta only).
   *
   * Serving state is recorded only AFTER the upload succeeds. A failed serve throws —
   * the caller surfaces it — and leaves `servingVersionId` trailing the channel:
   * visible, and retried by promoting again.
   *
   * K-65 (#3539 part 2): a listed app's NEW major (`newMajorOf`) is served from a script of its
   * own, `majorServingRefFor(slug, major)`, created by this upload with its full class set, and
   * recorded with `supersede`: the script the app was served from becomes an earlier major, served
   * until `earlierMajorEndsAt` (at least 90 days on), and every install on it stays there, running
   * what it ran, with its data. New installs are born on the new major's script. Within a major,
   * nothing changes: the upload replaces the major's script in place.
   *
   * K-65 (#3539): `earlierMajor` serves a release into that earlier major on ITS script instead, in
   * place, as a release within the newest major replaces the newest one's: the migration base is the
   * class set and tag that major's record holds, and the record that moves is that major's entry
   * alone (`setVerticalServing`'s `earlierMajor`). The newest major's script and record are not
   * touched, and nothing is superseded.
   */
  const serveVersionInPlace = async (
    admin: HostAdmin,
    actor: PlatformActorId,
    slug: string,
    versionId: string,
    opts: { earlierMajorEndsAt?: string; earlierMajor?: number } = {},
  ): Promise<void> => {
    if (!options.deployVertical || !options.fetchVerticalModules) return; // not configured: pre-#286 behavior
    const version = await admin.getVersion(actor, versionId, slug);
    if (!version?.deploymentRef) {
      throw new ControlPlaneError(502, `version ${versionId} has no archive script to serve from`);
    }
    const archiveRef = version.deploymentRef;
    const manifestJson = await admin.versionManifest(actor, slug, versionId);
    if (!manifestJson) {
      throw new ControlPlaneError(
        502,
        `version ${versionId} retained no manifest — pushed pre-#286; push it again to serve in place`,
      );
    }
    const manifest = storedDeployManifest.parse(JSON.parse(manifestJson));
    // #1902: the classes this upload DEPLOYS — the manifest's, plus the platform's sweeper when
    // the version's recorded decision supplies it. The upload, the migration delta and the
    // serving record below all read this one set; the manifest's own `doClasses` would leave
    // the record a class short of the script, and the next serve re-declaring a live class.
    const serving = await admin.verticalServing(actor, slug);
    // K-65 (#3539): a release into an earlier major has that major's record as its base and its script.
    const target = opts.earlierMajor === undefined
      ? null
      : (await verticalOf(admin, actor, slug))?.earlierMajors?.find((m) => m.major === opts.earlierMajor) ?? null;
    if (opts.earlierMajor !== undefined && !target) {
      throw new ControlPlaneError(409, `major ${opts.earlierMajor} of '${slug}' is not an earlier major still served`);
    }
    const earlierBase = target
      ? { ref: target.ref, versionId: target.versionId, doClasses: target.doClasses, migrationTag: target.migrationTag }
      : null;
    // K-65 (#3539 part 2): a new major is a fresh script, so nothing of the current one's is its base.
    const newMajor = target ? null : await newMajorOf(admin, actor, slug, versionId, serving);
    const prior = earlierBase ?? (newMajor ? null : serving);
    // A5 (#3471): the broker as the version recorded it, and kept on a serving script that already
    // has its class, so a backout to a version pushed before it never leaves a live class unexported.
    // The class only forwards: with no broker registered by the bundle, nothing calls it.
    const supplyBroker = manifest.platformBroker === true || (prior?.doClasses.includes(PLATFORM_BROKER_CLASS) ?? false);
    const ref = earlierBase?.ref ?? (newMajor ? majorServingRefFor(slug, newMajor.major) : (serving?.ref ?? stableDeploymentRefFor(slug)));
    // #1923: the serving upload is the other door a script name is minted through.
    const collision = platformScriptCollision(slug) ?? (PLATFORM_SCRIPT_NAMES.has(ref) ? ref : null);
    if (collision) throw new ControlPlaneError(422, platformScriptRefusal(slug, collision));
    const modules = await options.fetchVerticalModules(version.deploymentRef);
    // #3612: the bytes read back are the ones stored at the push, or nothing is uploaded.
    await judgeUploadBytes(admin, actor, slug, version, modules, 'serve');
    // D-85 (#3752): the pass box, read from the version's own bundle (it carries `substrat-passes.js`)
    // and kept on a serving script that already has its class, as the broker is.
    const passesDecision = platformPassesDecision({ entry: manifest.entry, modules });
    const supplyPasses = ('supply' in passesDecision && passesDecision.supply) || (prior?.doClasses.includes(PLATFORM_PASS_BOX_CLASS) ?? false);
    const doClasses = deployedDoClasses(manifest.doClasses, manifest.platformSweeper, supplyBroker, supplyPasses);
    // #301 PR-2: every serving upload re-derives the per-tenant store D1 bindings from
    // the ledger and sends them WITH the bundle's own bindings — an upload's `bindings`
    // replaces the script's set, so deriving from the ledger (not from what the script
    // happened to carry) is what makes a re-deploy structurally unable to drop a
    // tenant's store. Platform-granted after the §4 sandbox check, like injectSecrets:
    // the builder never declared these and never named the ids.
    const storeBindings = [
      ...tenantStoreBindings(await admin.listTenantStores(actor, { vertical: slug })),
      // #473: the per-tenant blob-store r2_bucket bindings, re-derived from the ledger on
      // every serving upload for the same reason — an upload replaces the script's binding
      // set, so a re-deploy must never drop a tenant's attachment bucket.
      ...blobStoreBindings(await admin.listBlobStores(actor, { vertical: slug })),
    ].map((b) =>
      b.type === 'd1'
        ? { type: 'd1', name: b.name, id: b.id }
        : { type: 'r2_bucket', name: b.name, bucket_name: b.bucketName },
    );
    // #2210: the store scripts first, so the vertical is never served before what it reaches.
    await ensureScopeStoresOf(admin, actor, 'serve', slug, manifest.scopeStores, async () => (await ownerOf(admin, actor, slug)) ?? null);
    const wire = await deployVerticalScript(
      options.deployVertical,
      admin,
      actor,
      slug,
      ref,
      'serving',
      {
        entry: manifest.entry,
        compatibilityDate: manifest.compatibilityDate,
        compatibilityFlags: manifest.compatibilityFlags,
        modules,
        doClasses,
        // #2210: a declared scope store adds no binding to either upload (L1), held at both call
        // sites with a driver registered by upload-scope-store-bindings.test.ts.
        bindings: verticalUploadBindings({
          vertical: slug,
          manifest,
          drivers: options.storeDrivers,
          // #2349: the digest of the served version's stored migrations, which its scopes hold
          // the SQL they apply to.
          platformBindings: [
            ...storeBindings,
            ...(await migrationsDigestBindings(await admin.versionMigrations(actor, slug, versionId))),
            // #3316: what each scope object's row counts are stamped with — this is the live script.
            ...scopeWorkBindings(slug, 'live'),
          ],
        }),
        // #1242: the version now being served, injected as `SUBSTRAT_VERSION_ID` so the
        // scope host stamps the signals `version` dimension. The serving script is one
        // stable script updated in place, so this refresh is what keeps the binding
        // naming the code that actually runs.
        versionId,
        // #1054: the model runtime is bound only for a version that ASKED for it, so the
        // capability is visible in the manifest diff at admit rather than fleet-wide.
        ...(manifest.usesModels ? { usesModels: true } : {}),
        // #1902: the sweeper decision the PUSH made and recorded, reused — never re-made, so a
        // promote or a backout cannot refuse a version that was accepted. A version pushed
        // before the record existed has none and keeps what it had: no platform sweeper.
        ...(manifest.platformSweeper ? { supplySweeper: true } : {}),
        // A5 (#3471): the broker decision the push recorded, reused the same way; none before it.
        ...(supplyBroker ? { supplyBroker: true } : {}),
        ...(supplyPasses ? { supplyPasses: true } : {}),
        // #340/#578: the version's static files travel with it onto the serving script —
        // from the RETAINED manifest, with no bytes. The runtime's asset store dedupes
        // per SCRIPT (not namespace-wide — the #578 finding), so the serving script only
        // skips hashes it has itself held before; everything else — every first serve of
        // new content — is recovered on demand from the version's archive script, the
        // same store the modules come back from (#286), and verified against its
        // content-address before upload. This is why the manifest is retained rather
        // than the bytes: the archive script gives back modules AND assets.
        ...(manifest.assets
          ? {
              assets: {
                ...manifest.assets,
                ...(options.fetchVerticalAsset
                  ? {
                      recoverContent: (asset: Pick<AssetUpload, 'path' | 'hash'>) =>
                        options.fetchVerticalAsset!(archiveRef, asset),
                    }
                  : {}),
              },
            }
          : {}),
      },
      prior
        ? { priorDoClasses: prior.doClasses, priorMigrationTag: prior.migrationTag }
        : undefined,
    );
    await recordWireUpload(admin, actor, versionId, wire);
    const addedClasses = prior ? doClasses.some((cls) => !prior.doClasses.includes(cls)) : false;
    // #2577: `serving`'s class set and tag are what the upload's migration was diffed from, so the
    // record lands only while the row still holds them; a serve that moved only the ref and version
    // meanwhile is recorded over, as before. A refusal is not retried: the script already runs this
    // upload. When a migration rode it, the runtime's tag is past the record's and a retry cannot land.
    const migrated = !prior || addedClasses;
    await admin.setVerticalServing(actor, slug, {
      ref,
      versionId,
      // The serving script's class set only ever GROWS (DO classes cannot be deleted
      // while their storage lives), so record the union, and the tag only moves when
      // a migration actually rode the upload.
      doClasses: prior ? [...new Set([...prior.doClasses, ...doClasses])] : doClasses,
      migrationTag: prior
        ? addedClasses
          ? nextMigrationTag(prior.migrationTag)
          : prior.migrationTag
        : 'v1',
    }, earlierBase ?? serving, target
      ? { earlierMajor: target.major }
      : newMajor
        ? { supersede: supersedeMajor(newMajor.earlier, new Date().toISOString(), opts.earlierMajorEndsAt) }
        : undefined,
    ).catch((e: unknown) => {
      throw migrated && errorCodeOf(e) === 'precondition_failed' ? new ServeRecordBehindScript(slug) : e;
    });
  };

  /**
   * #3638 (D-83): the two checkpoints of a serve into the named environment `name`, judged against
   * `servedId`, the version it serves now: its own script's, or before its first serve its preview's
   * bound version, which every push to it is carried from. Refused (`conflict`, reason
   * `environment_checkpoint`) while the permission or migration digest moves unacknowledged. The
   * acknowledgement answers one review, read against that version (#2333), and only this serve's
   * counts: a promote's, or another environment's, never reaches here. Nothing to judge for a first
   * bind or the version it already serves. The directory judges the same again in the write that moves
   * what the environment serves (`setEnvironmentServing`, or the preview's bind).
   */
  const judgeEnvironmentCheckpoints = async (
    c: ReqCtx,
    slug: string,
    name: string,
    servedId: string | null,
    version: VerticalVersion,
    acknowledge: EnvironmentServeAcknowledgement | undefined,
  ): Promise<void> => {
    const admin = c.var.admin;
    const actor = c.get('actor');
    const base = servedId !== null && servedId !== version.id ? await admin.getVersion(actor, servedId, slug) : undefined;
    if (!base) return;
    await assertPromoteReviewCurrent({
      ack: acknowledge ?? {},
      channel: `the environment '${name}'`,
      baseId: base.id,
      permissionsChange: base.permissionDigest !== version.permissionDigest,
      migrationsChange: base.migrationDigest !== version.migrationDigest,
      read: async () => {
        const [baseRows, incomingRows] = await Promise.all([
          admin.versionMigrations(actor, slug, base.id),
          admin.versionMigrations(actor, slug, version.id),
        ]);
        return { base: { ...base, migrations: baseRows }, incoming: { ...version, migrations: incomingRows } };
      },
    });
    const refusal = environmentCheckpointRefusal(name, base, version, acknowledge);
    if (refusal) throw refusal;
  };

  /**
   * Serve `versionId` on a named environment's own script, in place (D-83, #3530 step 4), and move
   * the environment's preview scope onto it. The preview-create reuse path calls this in place of the
   * carry, once the environment has a script or the caller asked for one (`environment serve`).
   *
   * - **The upload** is the archive upload's, onto the environment's script: the version's own
   *   bindings, its migrations digest, the `preview` scope-work stamp and trace rate, no tenant store
   *   and none of production's, since the scope is a preview and inert (#2005). The first serve
   *   creates the script with the full class set; every later one replaces it in place, keeping what
   *   was put on it, and adds only new classes, as production's serve does (K-33). A secret put by
   *   hand on production's script is not on this one, which is the point.
   * - **The record** lands only after the upload, compare-and-set on the record the upload diffed its
   *   migrations from (`setEnvironmentServing`).
   * - **The scope.** On its first serve it moves onto the script data-first (`moveOntoServing`: leased,
   *   fenced, the route and the version pointer in one write); its old copy on the version script is
   *   left to the fenced sweep, as adopt-serving leaves one. Already there, only the pointer moves, and
   *   its object migrates when it next wakes. The pointer is what the route's policy is read from, so
   *   it names what the script runs; between the upload and the bind the script runs the new code
   *   under the old version's policy, as production's installs do between a serve and their rebind.
   *
   * Refused before anything moves: a control plane that serves no scripts (501), a name that is no
   * environment, a version with no archive script or retained manifest, a scope pinned to some other
   * script.
   */
  const serveEnvironmentInPlace = async (
    c: ReqCtx,
    tenantId: TenantId,
    slug: string,
    name: string,
    scope: Scope,
    versionId: string,
    /** The script a first serve starts (`environmentServingRefFor`); an environment that has one keeps it. */
    firstRef: string,
    /** #3638: the checkpoints this serve acknowledges, in this environment alone. */
    acknowledge?: EnvironmentServeAcknowledgement,
  ): Promise<{ ref: string; firstServe: boolean; tables?: number }> => {
    const { deployVertical, fetchVerticalModules, resolveVerticalRef } = options;
    if (!deployVertical || !fetchVerticalModules || !resolveVerticalRef) {
      throw new ControlPlaneError(501, 'this control plane deploys no scripts, so an environment cannot serve from one of its own');
    }
    const admin = c.var.admin;
    const actor = c.get('actor');
    const input = { tenantId, vertical: slug, name };
    // One serve of an environment at a time (the review on #3608): an upload lands before its record,
    // so two at once could leave the script running the one whose record lost. The lease is taken
    // before the record is read and held through the upload, the record and the bind. A holder that
    // outlives it cannot record: the record write requires the claim still held.
    const claim = ulid();
    if (!(await admin.claimEnvironmentServe(actor, input, claim, ENVIRONMENT_SERVE_LEASE_MS))) {
      throw new ControlPlaneError(409, `another serve of the environment '${name}' is in progress: retry once it finishes`);
    }
    try {
      return await serveEnvironmentClaimed(c, { deployVertical, fetchVerticalModules, resolveVerticalRef },
        tenantId, slug, name, scope.id, versionId, firstRef, claim, acknowledge);
    } finally {
      await admin.releaseEnvironmentServe(actor, input, claim).catch(() => undefined);
    }
  };

  /** `serveEnvironmentInPlace`'s work, under the environment's serve lease `claim`. */
  const serveEnvironmentClaimed = async (
    c: ReqCtx,
    deps: {
      deployVertical: NonNullable<typeof options.deployVertical>;
      fetchVerticalModules: NonNullable<typeof options.fetchVerticalModules>;
      resolveVerticalRef: NonNullable<typeof options.resolveVerticalRef>;
    },
    tenantId: TenantId,
    slug: string,
    name: string,
    scopeId: ScopeId,
    versionId: string,
    firstRef: string,
    claim: string,
    acknowledge?: EnvironmentServeAcknowledgement,
  ): Promise<{ ref: string; firstServe: boolean; tables?: number }> => {
    const admin = c.var.admin;
    const actor = c.get('actor');
    // Read under the lease: a serve that finished while this one waited has moved both.
    const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) throw new ControlPlaneError(404, `the preview of the environment '${name}' is gone`);
    const env = (await admin.listEnvironments(actor, tenantId, slug)).find((e) => !e.production && e.name === name);
    if (!env) throw new ControlPlaneError(404, `'${slug}' has no environment '${name}' (substrat environment add ${name})`);
    const prior = env.serving ?? null;
    if (scope.servingRef && scope.servingRef !== prior?.ref) {
      throw new ControlPlaneError(409,
        `the preview of the environment '${name}' is pinned to the script '${scope.servingRef}', which is not the environment's: ` +
        'push it once as a preview (substrat preview create) to move it back onto its version, then serve the environment');
    }
    const version = await admin.getVersion(actor, versionId, slug);
    if (!version) throw new ControlPlaneError(404, `unknown version ${versionId} for vertical '${slug}'`);
    if (!version.deploymentRef) throw new ControlPlaneError(502, `version ${versionId} has no archive script to serve from`);
    // #3638 (D-83): the two checkpoints, judged against what THIS environment serves (its own script's
    // version, or before its first serve its preview's), under the lease and before anything is
    // uploaded. The acknowledgement answers one review, read against that version (#2333), and only
    // this serve's counts: a promote's, or another environment's, never reaches here. The record
    // judges the same again in the write that moves the environment (`setEnvironmentServing`).
    await judgeEnvironmentCheckpoints(c, slug, name, prior?.versionId ?? scope.verticalVersionId ?? null, version, acknowledge);
    const archiveRef = version.deploymentRef;
    const manifestJson = await admin.versionManifest(actor, slug, versionId);
    if (!manifestJson) {
      throw new ControlPlaneError(502, `version ${versionId} retained no manifest — pushed pre-#286; push it again to serve in place`);
    }
    const manifest = storedDeployManifest.parse(JSON.parse(manifestJson));
    const ref = prior?.ref ?? firstRef;
    const collision = platformScriptCollision(slug) ?? (PLATFORM_SCRIPT_NAMES.has(ref) ? ref : null);
    if (collision) throw new ControlPlaneError(422, platformScriptRefusal(slug, collision));
    const supplyBroker = manifest.platformBroker === true || (prior?.doClasses.includes(PLATFORM_BROKER_CLASS) ?? false);
    const modules = await deps.fetchVerticalModules(archiveRef);
    // #3612: the bytes read back are the ones stored at the push, or nothing is uploaded.
    await judgeUploadBytes(admin, actor, slug, version, modules, 'environment');
    // D-85 (#3752): the pass box, read from the version's own bundle (it carries `substrat-passes.js`)
    // and kept on a serving script that already has its class, as the broker is.
    const passesDecision = platformPassesDecision({ entry: manifest.entry, modules });
    const supplyPasses = ('supply' in passesDecision && passesDecision.supply) || (prior?.doClasses.includes(PLATFORM_PASS_BOX_CLASS) ?? false);
    const doClasses = deployedDoClasses(manifest.doClasses, manifest.platformSweeper, supplyBroker, supplyPasses);
    const wire = await deployVerticalScript(
      deps.deployVertical,
      admin,
      actor,
      slug,
      ref,
      'preview',
      {
        entry: manifest.entry,
        compatibilityDate: manifest.compatibilityDate,
        compatibilityFlags: manifest.compatibilityFlags,
        modules,
        doClasses,
        bindings: verticalUploadBindings({
          vertical: slug,
          manifest,
          drivers: options.storeDrivers,
          platformBindings: [
            ...(await migrationsDigestBindings(await admin.versionMigrations(actor, slug, versionId))),
            // #3316: a preview's scope runs here, so its counts are a preview's, as on a version script.
            ...scopeWorkBindings(slug, 'preview'),
          ],
        }),
        versionId,
        ...(manifest.usesModels ? { usesModels: true } : {}),
        ...(manifest.platformSweeper ? { supplySweeper: true } : {}),
        ...(supplyBroker ? { supplyBroker: true } : {}),
        ...(supplyPasses ? { supplyPasses: true } : {}),
        ...(manifest.assets
          ? {
              assets: {
                ...manifest.assets,
                ...(options.fetchVerticalAsset
                  ? { recoverContent: (asset: Pick<AssetUpload, 'path' | 'hash'>) => options.fetchVerticalAsset!(archiveRef, asset) }
                  : {}),
              },
            }
          : {}),
      },
      prior ? { priorDoClasses: prior.doClasses, priorMigrationTag: prior.migrationTag } : undefined,
    );
    await recordWireUpload(admin, actor, versionId, wire);
    const addedClasses = prior ? doClasses.some((cls) => !prior.doClasses.includes(cls)) : false;
    const migrated = !prior || addedClasses;
    await admin.setEnvironmentServing(actor, { tenantId, vertical: slug, name }, {
      ref,
      versionId,
      doClasses: prior ? [...new Set([...prior.doClasses, ...doClasses])] : doClasses,
      migrationTag: prior ? (addedClasses ? nextMigrationTag(prior.migrationTag) : prior.migrationTag) : 'v1',
    }, prior, claim, acknowledge).catch((e: unknown) => {
      throw migrated && prior && errorCodeOf(e) === 'precondition_failed' ? new EnvironmentServeBehindScript(slug, name) : e;
    });
    if (scope.servingRef === ref) {
      if (scope.verticalVersionId !== versionId) {
        await admin.bindScopeVersion(actor, tenantId, scope.id, versionId, { expectedVersionId: scope.verticalVersionId ?? null })
          .catch(relayHostRefusal);
      }
      // A first serve whose bind landed and whose re-assert did not is finished here, on its retry.
      await admin.reassertSystemSwitches(actor, { tenantId, scopeId: scope.id });
      return { ref, firstServe: false };
    }
    // The first serve: the preview's data moves from its version script onto the environment's, once.
    const source = await verticalForScope(c, scope);
    const dest = await deps.resolveVerticalRef(ref);
    if (!source || !dest) {
      throw new ControlPlaneError(502, `cannot move the environment '${name}' onto its script '${ref}': ` +
        `${!source ? 'the script holding its data' : 'its script'} could not be reached. Its script is uploaded; serve it again to move the data`);
    }
    const restored = await moveOntoServing(c, scope, source, dest, ref, {
      bind: { versionId, expectedVersionId: scope.verticalVersionId ?? null },
    });
    await admin.reassertSystemSwitches(actor, { tenantId, scopeId: scope.id }, { appliedInUnit: restored.switchedOff });
    return { ref, firstServe: true, tables: restored.tables };
  };

  /**
   * Reconcile the INSTALLED FLEET's per-tenant stores to what the version now being served
   * declares (#825). Runs on promote, after the in-place serve, because that is the act
   * that makes a declaration real: until the serve, `verticalServing` still names the old
   * version and the declaration being backfilled would be the previous one.
   *
   * Without this, minting existed only in the tenant-creation lifecycle — a gate every
   * installed tenant passed long before the declaration was written — so declaring a store
   * in version N+1 gave it to nobody, and adopting it meant an operator remembering to
   * re-provision each install by hand. They forget, and the vertical then fails at first
   * use, in production, arbitrarily long after the deploy that introduced the need.
   *
   * Best-effort by construction, and deliberately NOT part of the serve's success: a
   * minting failure (the platform's Cloudflare credential, a store API refusing) must not
   * make a promote report failure when the new code is already live and serving. It lands
   * an ops-failure row, rides back in the promote response so the builder sees it at the
   * terminal, and the scope's own `/health` keeps reporting the gap until it closes —
   * `substrat scope provision` remains the per-scope retry.
   *
   * K-65 (#3539): a release into an earlier major (`earlierMajor`) mints what THAT major's
   * version declares, for the tenants with an install on that major's script, and attaches
   * the bindings there. An install on another major runs another version, which may not
   * declare the store, so it is not minted one by this release.
   */
  const backfillFleetStores = async (
    c: Context<{ Variables: Vars }>,
    slug: string,
    earlierMajor?: number,
  ): Promise<{ minted: MintedStore[]; error?: string }> => {
    const actor = c.get('actor');
    try {
      // The script an earlier major is served from, read after its serve moved its entry.
      const majorRef =
        earlierMajor === undefined
          ? null
          : ((await verticalOf(c.var.admin, actor, slug))?.earlierMajors?.find((m) => m.major === earlierMajor)?.ref ?? null);
      if (earlierMajor !== undefined && !majorRef) return { minted: [] };
      // Every tenant with an install that can still serve. Archived/reaped scopes are
      // excluded — minting a bucket for storage that is gone is pure waste.
      const scopes = (
        await c.var.admin.listScopes(actor, {
          vertical: slug,
          status: ['provisioning', 'active', 'suspended'],
        })
      ).filter((s) => majorRef === null || s.servingRef === majorRef);
      const tenantIds = [...new Set(scopes.map((s) => s.tenantId))];
      if (tenantIds.length === 0) return { minted: [] };
      const minted = await backfillDeclaredStores({
        host: c.var.host,
        actor,
        slug,
        tenantIds,
        patchBindings: options.patchScriptBindings,
        ...(earlierMajor !== undefined ? { earlierMajor } : {}),
      });
      if (minted.length) {
        console.log('stores.backfilled', { slug, count: minted.length });
      }
      return { minted };
    } catch (e) {
      // The sweep mints across every installed tenant, so what failed is withheld from a confined
      // caller (#2540): it reads that the backfill failed, and the reference.
      const withheld = withheldFailure(c, { operation: 'promote.store-backfill', vertical: slug, message: messageOfThrow(e) }, e);
      return {
        minted: [],
        error: `${withheld.detail ?? 'the stores this version declares could not be minted for every install'} (reference ${withheld.reference})`,
      };
    }
  };

  /**
   * #2446: the scopes a prod promote of `versionId` would hold at their reconcile, judged before
   * anything moves. A pushed vertical's reconcile defines the incoming version's role set in each
   * scope it runs in (`refuseReservedRoleSet`), and refuses it where the scope's stored roles and
   * seats forbid it (#2525: a seated person's role made `holder: 'system'`, among others), which
   * holds that scope's whole reconcile while it serves the new code. So each scope the promote moves
   * onto the incoming version is asked for that state (`/internal/role-state`) and judged with the
   * reconcile's own rule and inputs (`releaseRoleSetRefusal`: the incoming registry's roles and
   * marks, which the push holds to the module declarations it carries).
   *
   * The scopes moved are the ones the in-place serve and the adopt after it move: every live primary
   * scope of the vertical already on its serving script, and, for a private vertical, every one the
   * owning tenant runs. Only a dispatch-backed version served in place moves them here; an embedded
   * vertical's roles are its host's, defined by no reconcile of the registry, so it is asked nothing.
   * Nor is a release no stored state can refuse (`releaseRolesAskScopes`), so a vertical with no
   * system-held role pays no read.
   *
   * At most `roleStateScopeCap` scopes are read, `ROLE_STATE_CONCURRENCY` at a time in (tenant,
   * scope) order; more is a 503 naming the two ways through (raise the cap, or staff's
   * `acknowledge.roleStateUnjudged`, which skips the read and is audited), never a partial
   * judgement. A deployment that cannot answer the read (one that predates the route, a 404, or one
   * whose scope host predates the method, its 501) is counted instead; its reconcile still refuses.
   * Any other failed read is collected in `failed`, with what the deployment said, and refuses the
   * promote with nothing moved. Nothing here is phrased for a caller: the route narrows every answer
   * to the scopes the caller may see, and what a deployment said reaches only the log and staff.
   */
  /**
   * The live primary scopes a prod promote of `versionId` moves onto it (#2446): every one of the
   * vertical already on its serving script, and, for a private vertical, every one the owning tenant
   * runs. None for a new major's first serve, which moves no install (K-65, #3539 part 2), and none
   * on an earlier major's script. Sorted by (tenant, scope). The caller decides whether a promote
   * moves anything here at all (an in-place serve).
   */
  const scopesPromoteMoves = async (c: ReqCtx, slug: string, versionId: string) => {
    const actor = c.get('actor');
    const v = await verticalOf(c.var.admin, actor, slug);
    const owner = v && v.ownerTenant !== null && !v.listed ? v.ownerTenant : null;
    if (await newMajorOf(c.var.admin, actor, slug, versionId)) return [];
    const earlier = new Set((v?.earlierMajors ?? []).map((m) => m.ref));
    return (await c.var.admin.listScopes(actor, { vertical: slug, status: ['active', 'suspended'] }))
      .filter((s) => !s.forkedFrom && s.kind !== 'preview' &&
        ((!!s.servingRef && !earlier.has(s.servingRef)) || (s.tenantId === owner && s.status === 'active')))
      .sort((a, b) => (a.tenantId === b.tenantId ? a.id.localeCompare(b.id) : a.tenantId.localeCompare(b.tenantId)));
  };

  /**
   * #3721: the tenants a prod promote of `versionId` would strand because the release RENAMES the
   * key an install grants. An install grants the version's declared `entitlements`, or its slug when
   * it declares none, and its operations gate on those keys. A release that drops a key and adds
   * another leaves every tenant provisioned under the old one answering `not_found` for every
   * operation, the public ones included, until someone grants the new key: nothing migrates it.
   *
   * Judged only on a rename (a key dropped AND one added), since an added key alone may gate a new
   * module a tenant was never meant to hold. Then each tenant with an install this promote moves is
   * read, and is stranded when it holds a dropped key and lacks an added one. Paid only by a release
   * whose keys differ from the running version's, and at most `roleStateScopeCap` tenants.
   */
  const entitlementRenameStrandsOf = async (
    c: ReqCtx,
    slug: string,
    versionId: string,
  ): Promise<{ dropped: string[]; added: string[]; stranded: { tenantId: TenantId; missing: string[] }[] }> => {
    const none = { dropped: [], added: [], stranded: [] };
    if (!options.deployVertical || !options.fetchVerticalModules) return none; // no in-place serve moves anything
    const actor = c.get('actor');
    const prod = (await c.var.admin.listChannels(actor, slug)).find((ch) => ch.channel === 'prod');
    if (!prod?.versionId || prod.versionId === versionId) return none; // a first promote moves no install
    const keysOf = async (id: string) => {
      const json = await c.var.admin.versionManifest(actor, slug, id);
      const declared = json ? storedDeployManifest.parse(JSON.parse(json)).entitlements : undefined;
      return declared?.length ? declared : [bareSlug(slug)]; // a vertical declaring none gates on its bare slug
    };
    const [before, after] = await Promise.all([keysOf(prod.versionId), keysOf(versionId)]);
    const dropped = before.filter((k) => !after.includes(k));
    const added = after.filter((k) => !before.includes(k));
    if (dropped.length === 0 || added.length === 0) return none;
    const tenants = [...new Set((await scopesPromoteMoves(c, slug, versionId)).map((s) => s.tenantId))];
    const cap = options.roleStateScopeCap ?? ROLE_STATE_SCOPE_CAP;
    if (tenants.length > cap) {
      throw new ControlPlaneError(
        503,
        `this version renames the entitlement its installs grant (${dropped.join(', ')} → ${added.join(', ')}), so a ` +
          `promote reads the entitlements of every tenant it moves, and it would move ${tenants.length}, more than the ` +
          `${cap} one promote reads. Nothing was promoted. Raise the control plane's \`roleStateScopeCap\`, or promote ` +
          'with `acknowledge.entitlementChange`, which skips the read and is recorded in the promote\'s audit row',
      );
    }
    const stranded: { tenantId: TenantId; missing: string[] }[] = [];
    for (let i = 0; i < tenants.length; i += ROLE_STATE_CONCURRENCY) {
      const batch = tenants.slice(i, i + ROLE_STATE_CONCURRENCY);
      const held = await Promise.all(
        batch.map(async (t) => new Set((await c.var.admin.listEntitlements(actor, t)).map((g) => g.entitlementKey))),
      );
      batch.forEach((tenantId, j) => {
        const keys = held[j]!;
        if (!dropped.some((k) => keys.has(k))) return; // never provisioned under the old key
        const missing = added.filter((k) => !keys.has(k));
        if (missing.length) stranded.push({ tenantId, missing });
      });
    }
    return { dropped, added, stranded };
  };

  const releaseRoleRefusalsOf = async (
    c: ReqCtx,
    slug: string,
    versionId: string,
  ): Promise<RoleStateJudgement> => {
    const none: RoleStateJudgement = { refused: [], failed: [], unread: 0 };
    if (!options.deployVertical || !options.fetchVerticalModules) return none; // no in-place serve moves anything
    const actor = c.get('actor');
    const incoming = await c.var.admin.getVersion(actor, versionId, slug);
    if (!incoming?.deploymentRef) return none;
    const manifestJson = await c.var.admin.versionManifest(actor, slug, versionId);
    const registry = manifestJson ? storedDeployManifest.parse(JSON.parse(manifestJson)).registry : undefined;
    if (!registry || !releaseRolesAskScopes(registry)) return none;
    const moved = await scopesPromoteMoves(c, slug, versionId);
    const cap = options.roleStateScopeCap ?? ROLE_STATE_SCOPE_CAP;
    if (moved.length > cap) {
      throw new ControlPlaneError(
        503,
        `this version declares a system-held role, so a promote judges the roles of every scope it moves before moving ` +
          `any, and it would move ${moved.length}, more than the ${cap} one promote reads. Nothing was promoted. Raise the control ` +
          'plane\'s `roleStateScopeCap`, or, as staff, promote with `acknowledge.roleStateUnjudged`, which skips the read and ' +
          'is recorded in the promote\'s audit row',
      );
    }
    const refused: RoleStateJudgement['refused'] = [];
    const failed: RoleStateJudgement['failed'] = [];
    let unread = 0;
    for (let i = 0; i < moved.length; i += ROLE_STATE_CONCURRENCY) {
      const batch = moved.slice(i, i + ROLE_STATE_CONCURRENCY);
      const states = await Promise.all(
        batch.map(async (s): Promise<RoleState | 'predates' | { failed: string }> => {
          try {
            const client = await verticalForScope(c, s);
            if (!client) return { failed: 'no deployment serves it' };
            return await client.roleState({ tenantId: s.tenantId, scopeId: s.id });
          } catch (e) {
            return { failed: e instanceof Error ? e.message : String(e) };
          }
        }),
      );
      batch.forEach((s, j) => {
        const state = states[j]!;
        if (state === 'predates') return void unread++;
        if ('failed' in state) {
          console.warn('promote.role-state.unreadable', { slug, versionId, tenantId: s.tenantId, scopeId: s.id, detail: state.failed });
          return void failed.push({ tenantId: s.tenantId, scopeId: s.id, detail: state.failed });
        }
        const refusal = releaseRoleSetRefusal(registry, state);
        if (refusal) refused.push({ tenantId: s.tenantId, scopeId: s.id, refusal });
      });
    }
    if (unread > 0) console.warn('promote.role-state.predates', { slug, versionId, scopes: unread });
    return { refused, failed, unread };
  };

  /**
   * Which installed apps promoting `versionId` to `channel` would break: the promote gate's own
   * answer (`promotionImpact`, judged from the channel's previous version), and — for a PRIVATE,
   * dispatch-backed vertical's prod — what adopting each owned install still on its own version
   * would break (#1756). That adopt runs after the serve and carries the promote's acknowledgement,
   * so the acknowledgement must be asked against both, or it would cover breaks nobody was shown.
   * Over-approximates for a host that cannot serve in place, where no adopt runs: an extra line
   * costs a read, a missing one a silent stall.
   */
  const promoteImpactOf = async (
    admin: HostAdmin, actor: PlatformActorId,
    slug: string,
    channel: ChannelName,
    versionId: string,
  ): Promise<ExportBreak[]> => {
    const gate = await admin.promotionImpact(actor, slug, channel, versionId);
    if (channel !== 'prod') return gate;
    const v = await verticalOf(admin, actor, slug);
    if (!v || v.ownerTenant === null || v.listed) return gate;
    const incoming = await admin.getVersion(actor, versionId, slug);
    if (!incoming?.deploymentRef || incoming.admission !== 'admitted') return gate;
    const lagging = (
      await admin.listScopes(actor, { tenantId: v.ownerTenant, vertical: slug, status: ['active'] })
    ).filter((s) => !s.forkedFrom && s.kind !== 'preview' && !s.servingRef && s.verticalVersionId !== versionId);
    const seen = new Set(gate.map((b) => `${b.scopeId}|${b.type}`));
    const out = [...gate];
    for (const s of lagging) {
      // After the adopt it runs the promoted version, served in place: that pointer move, from
      // what it runs now, is the move to judge.
      for (const b of await admin.bindingImpact(actor, s.tenantId, s.id, versionId)) {
        const key = `${b.scopeId}|${b.type}`;
        if (!seen.has(key)) (seen.add(key), out.push(b));
      }
    }
    return out;
  };

  // #1705 PR 3: which installed apps promoting `?versionId=` would break (an export they import,
  // dropped or re-versioned), BEFORE promoting, so a dialog can show it and ask for the
  // acknowledgement up front, as it does for the digests. The promote's own 409 carries the same
  // listing. Narrowed to the caller exactly as that 409 is. Owner-checked like the promote.
  app.get('/verticals/:slug/channels/:channel/promote-impact', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    const channel = channelName.parse(c.req.param('channel'));
    const versionId = z.string().min(1).parse(c.req.query('versionId'));
    const pin = confinedTenant(p);
    if (pin) {
      const v = await verticalOf(adminFor(p), p.actor, slug);
      if (!v || v.ownerTenant !== pin) return refuse(c, 'forbidden', 'forbidden');
    }
    const breaks = await promoteImpactOf(c.var.admin, c.get('actor'), slug, channel, versionId);
    const { visible, otherTenants } = narrowToCaller(breaks, pin);
    return c.json({ affected: visible, ...(otherTenants ? { otherTenants } : {}) });
  });

  app.post('/verticals/:slug/channels/:channel/promote', async (c) => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    // `prod` is the only channel (#509 retired dev/staging). A non-prod promote is refused
    // with the honest alternative — a non-prod environment is a scope with data, a preview.
    const rawChannel = c.req.param('channel');
    if (rawChannel !== 'prod') {
      return refuse(
        c,
        'validation_failed',
        `channel '${rawChannel}' is retired — 'prod' is the only channel. To run a version ` +
          `against non-prod data, create a preview: 'substrat preview create --tag <tag>'.`,
      );
    }
    const channel = channelName.parse(rawChannel);
    const promotePin = confinedTenant(p);
    if (promotePin) {
      // A confined principal promotes only verticals its tenant owns.
      const v = await verticalOf(adminFor(p), p.actor, slug);
      if (!v || v.ownerTenant !== promotePin) return refuse(c, 'forbidden', 'forbidden');
      // …and a BUILDER promotes prod only while the vertical is PRIVATE (not listed).
      // A private vertical's blast radius is the owning tenant itself, and dev/staging
      // already run the same bundle in the same sandbox, so a staff prod gate there
      // protected nothing; it returns the moment the audience widens (publish flips
      // `listed`, and prod becomes staff-only again — the trust boundary
      // marketplace-publish.md §2 draws).
      //
      // Deliberately NOT widened to #977's tenant credential: promoting a vertical the
      // tenant has published is something the dashboard could already do over the
      // service token, and this issue narrows WHOSE data a credential reaches, not what
      // a tenant may do inside its own. Taking the gate away from them here would be a
      // capability change hidden in a security fix.
      //
      // Answered here, before any other gate or read, and judged again by the host (`unlistedOnly`,
      // below) in the unit that moves the channel, so a listing that lands meanwhile is seen (#2565).
      if (p.kind === 'builder' && channel === 'prod' && v.listed) {
        return refuse(c, 'forbidden', listedPromoteRefusal().message);
      }
    }
    const { versionId, acknowledge, earlierMajorEndsAt, earlierMajor } = promoteVersionBody.parse(await c.req.json());
    // K-65 (#3539): an earlier major's release is prod's, and states no end: that is the new major's.
    if (earlierMajor !== undefined && (channel !== 'prod' || earlierMajorEndsAt !== undefined)) {
      return refuse(c, 'validation_failed', 'earlierMajor releases into an earlier major on prod, and states no earlierMajorEndsAt');
    }
    // K-65 (#3539 part 2): an earlier major's end is stated on the promote that releases the next
    // major, and on no other, and is at least 90 days on. Judged before anything moves.
    if (earlierMajorEndsAt !== undefined) {
      const tooSoon = majorEndRefusal(earlierMajorEndsAt, new Date().toISOString());
      if (tooSoon) return refuse(c, 'validation_failed', tooSoon);
      if (channel !== 'prod' || !(await newMajorOf(c.var.admin, c.get('actor'), slug, versionId))) {
        return refuse(
          c,
          'validation_failed',
          "earlierMajorEndsAt is stated only on the promote that releases a listed app's new major, over the major " +
            'its serving script runs (K-65)',
        );
      }
    }
    // #1705 PR 3: the installed consumers a promotion breaks (an export they import, dropped or
    // re-versioned). The host refuses it without `exportBreak` whoever calls, in counts only,
    // because it does not know who is asking. This door knows, so it adds the listing, narrowed
    // the way the store backfill below is: a confined caller sees its own tenant's apps and the
    // rest as a count, never another tenant's id. Read only when there is something to say: on
    // the refusal, and before an acknowledged promotion moves the channel it is measured from.
    // The whole answer is kept beside the narrowed listing, so the refusal's sentence counts the
    // same breaks the listing lists (in counts, which name no tenant) — the host's own sentence
    // counts only the gate's half of them.
    let counted: ExportBreak[] = [];
    const breaksOf = async () => {
      const breaks = await promoteImpactOf(c.var.admin, c.get('actor'), slug, channel, versionId);
      counted = breaks;
      if (breaks.length === 0) return null;
      const { visible, otherTenants } = narrowToCaller(breaks, confinedTenant(p));
      return { affected: visible, ...(otherTenants ? { otherTenants } : {}) };
    };
    // The listing is measured from what prod names; a release into an earlier major is judged by the
    // host from that major's version, and answers with the host's counts alone.
    const exportBreaks = acknowledge?.exportBreak && earlierMajor === undefined ? await breaksOf() : null;
    // #2446: the scopes whose reconcile this version's roles would hold, before anything moves. The
    // digest and export-break acknowledgements do not pass it: the way through is taking the seats
    // back, or a release that keeps the role as each scope stores it. It runs ahead of the host's
    // admission and digest gates rather than being skipped when they look set to refuse: those are
    // judged inside `promoteVersion` against the channel as it stands then, so a read skipped on a
    // prediction would let a promote through unjudged if an admit or a channel move landed between.
    // The read is paid only by a release declaring a system-held role, at most the cap.
    // `roleStateUnjudged` skips the read: staff only, and recorded with the promote's acknowledgements.
    if (acknowledge?.roleStateUnjudged && confinedTenant(p) !== null) {
      return refuse(c, 'forbidden', 'acknowledge.roleStateUnjudged is for staff: it skips the role-state read a promote judges its roles with');
    }
    const roles = acknowledge?.roleStateUnjudged
      ? { refused: [], failed: [], unread: 0 }
      : await releaseRoleRefusalsOf(c, slug, versionId);
    const answer = roleStateAnswer(roles, confinedTenant(p));
    if (answer) return refuseStatus(c, answer.status, answer.message, answer.extra);
    // #3721: a release that renames the key its installs grant strands every tenant provisioned under
    // the old one: each operation answers not_found until the new key is granted. Refused before
    // anything moves, naming the grants that clear it; `entitlementChange` promotes anyway (a builder
    // cannot grant another tenant's key), and is recorded with the promote's acknowledgements.
    if (earlierMajor === undefined && !acknowledge?.entitlementChange) {
      const rename = await entitlementRenameStrandsOf(c, slug, versionId);
      const refusal = entitlementRenameAnswer(rename, confinedTenant(p));
      if (refusal) return refuseStatus(c, 409, refusal.message, refusal.extra);
    }
    // #3612: a listed app's version that no admission vouches bytes for is refused before anything moves.
    const incoming = await c.var.admin.getVersion(c.get('actor'), versionId, slug);
    const undigested = incoming && await undigestedListedRefusal(c.var.admin, c.get('actor'), slug, incoming);
    if (undigested) throw undigested;
    // #2351: a version whose bundle was never read is read now, before anything moves.
    const bundleRefusal = await bundleMigrationsRefusal(c.var.admin, c.get('actor'), slug, versionId);
    if (bundleRefusal) return refuseStatus(c, 422, bundleRefusal);
    // The blast-radius moment: refuses a changed digest without the acknowledgement,
    // and refuses a non-admitted version. Both are enforced below the seam and
    // surface as a 4xx through mapError, not a 500.
    try {
      await c.var.admin.promoteVersion(c.get('actor'), slug, channel, versionId, acknowledge, {
        unlistedOnly: p.kind === 'builder',
        // K-65 (#3539 part 2): this door serves a listed app's new major from a script of its own.
        servesMajors: Boolean(options.deployVertical && options.fetchVerticalModules),
        // K-65 (#3539): and an earlier major's release on that major's own script.
        ...(earlierMajor !== undefined ? { earlierMajor } : {}),
      });
    } catch (err) {
      if (!isExportBreakRefusal(err)) throw err;
      if (earlierMajor !== undefined) return refuse(c, 'conflict', err.message);
      // The refusal stands whether or not the listing can be read. A listing that fails turns
      // into a note, never into a 500 that would hide that the promote was refused.
      // The listing is read across every tenant that installed the vertical, so what failed is
      // withheld from a confined caller (#2540).
      const listing = await breaksOf().then(
        (exportBreaks) => ({ exportBreaks }),
        (e: unknown) => {
          const withheld = withheldFailure(
            c,
            { operation: 'promote.export-breaks', vertical: slug, version: versionId, message: messageOfThrow(e) },
            e,
          );
          return {
            exportBreaks: null,
            exportBreaksUnavailable:
              `which apps it breaks could not be read: ${withheld.detail ?? 'the platform recorded why'} ` +
              `(reference ${withheld.reference})`,
          };
        },
      );
      return refuse(c, 'conflict', listing.exportBreaks ? exportBreakRefusal(counted) : err.message, listing);
    }
    // The in-place serve (#286), prod only, AFTER every promote gate has passed —
    // uploading first would deploy to live scopes before the acknowledgement check.
    // A failed serve is NOT a failed promote: the channel moved (audited), old code
    // still serves, and promoting again retries the upload.
    let backfill: { minted: MintedStore[]; error?: string } = { minted: [] };
    let adopted: { refused: ExportBreak[]; refusal?: string } = { refused: [] };
    if (channel === 'prod') {
      try {
        // K-65 (#3539): a release into an earlier major is served on its script. No install is
        // adopted or rebound (each one on that script runs it from the record). The store backfill
        // reads that major's declaration, after the serve moved its entry, and mints for the
        // installs on its script alone.
        if (earlierMajor !== undefined) {
          await serveVersionInPlace(c.var.admin, c.get('actor'), slug, versionId, { earlierMajor });
          const majorBackfill = await backfillFleetStores(c, slug, earlierMajor);
          const promoted = (await c.var.admin.listChannels(c.get('actor'), slug)).find((ch) => ch.channel === channel);
          return c.json({
            ...promoted,
            earlierMajor: { major: earlierMajor, versionId },
            ...(roles.unread > 0 ? { roleStateUnread: { scopes: roles.unread, note: ROLE_STATE_UNREAD_NOTE } } : {}),
            ...storeBackfillAnswer(majorBackfill, confinedTenant(c.get('principal'))),
          });
        }
        await serveVersionInPlace(c.var.admin, c.get('actor'), slug, versionId, earlierMajorEndsAt ? { earlierMajorEndsAt } : {});
        // Adopt any still-legacy owned scope onto the serving script and advance every
        // owned scope's version — the rebind the host cascade delegated to us for a
        // dispatch-backed vertical (#321), in the correct order (serve → adopt → rebind),
        // so a legacy scope's data survives the promote instead of being stranded on a
        // fresh per-version script. Retry-safe: nothing rebound these scopes yet.
        // Only the export-break acknowledgement is the adopt's to carry: the digest ones are the
        // promote's own, and a bind's strict acknowledgement refuses them (#1756).
        adopted = await adoptAndRebindOwnedScopes(c, slug, versionId, acknowledge?.exportBreak ? { exportBreak: true } : undefined);
        // #825: and mint whatever THIS version newly declares for the tenants already
        // installed — after the serve, so the declaration being read is the one now live.
        backfill = await backfillFleetStores(c, slug);
      } catch (e) {
        // The serve, the adopt and the backfill reach every install of the vertical, whoever's, so
        // what failed is withheld from a confined caller (#2540), and the tenant the backstop would
        // have filed it under reads only the sentence.
        // #2577: a serve refused after its upload already runs the new code, so neither says which code runs.
        const sentence = (reference: string) =>
          e instanceof ServeRecordBehindScript
            ? `promoted, but the in-place serve failed — another serve changed the serving record while this one ` +
              `added a Durable Object class, so promoting again cannot land until the record is repaired (reference ${reference})`
            : `promoted, but the in-place serve failed — promote again to retry (reference ${reference})`;
        const withheld = withheldFailure(
          c,
          {
            operation: 'promote.serve',
            stage: 'serve-in-place',
            vertical: slug,
            version: versionId,
            tenantId: (await failureSubject(c)).tenantId,
            status: 502,
            message: messageOfThrow(e),
          },
          e,
          sentence,
        );
        c.set('failureRecorded', true);
        return refuseStatus(c, 502, sentence(withheld.reference), withheld);
      }
    }
    // #1756: served, and every install that could move has moved and been backfilled, but one
    // still on its own version would break apps in its tenant if moved onto the serving script —
    // a move the promote gate never judged, since that install was not on the channel's previous
    // version. It is left where it is. Promoting again acknowledged moves it.
    if (adopted.refused.length > 0 || adopted.refusal) {
      const sentence = adopted.refused.length > 0 ? bindExportBreakRefusal(adopted.refused) : adopted.refusal!;
      return refuse(
        c,
        'conflict',
        `promoted and served, but an app still on its own version was not moved onto the serving script: ` +
          `${sentence}. Promote again with the export-break acknowledgement to move it`,
        {
          ...(adopted.refused.length > 0 ? { exportBreaks: { affected: adopted.refused } } : {}),
          // Narrowed as the success answer's is: a builder never reads another tenant's id here.
          ...storeBackfillAnswer(backfill, confinedTenant(c.get('principal'))),
        },
      );
    }
    const promoted = (await c.var.admin.listChannels(c.get('actor'), slug)).find(
      (ch) => ch.channel === channel,
    );
    // The store backfill rides the response only when it has something to say (#825), so
    // nothing changes for the overwhelming majority of promotes — and when a store WAS
    // minted, or could not be, the builder reads it at the terminal rather than finding out
    // from a runtime throw weeks later.
    //
    // Named tenants are narrowed to what the caller may see: the sweep is fleet-wide (it has
    // to be — every install needs the store), but a BUILDER reads only its own tenant's
    // directory rows everywhere else (K-3, the forced filter on `GET /scopes`), and a promote
    // report must not be the one place that hands them the tenant ids of everyone who
    // installed their vertical. The rest is a count, which tells them the fleet was covered
    // without naming who is in it.
    return c.json({
      ...promoted,
      // What the acknowledged break reached, so a promoter who passed `exportBreak` reads it.
      ...(exportBreaks ? { exportBreaks } : {}),
      // #2446: scopes whose deployment predates the role-state read were moved unjudged, in counts.
      ...(roles.unread > 0 ? { roleStateUnread: { scopes: roles.unread, note: ROLE_STATE_UNREAD_NOTE } } : {}),
      ...storeBackfillAnswer(backfill, confinedTenant(c.get('principal'))),
    });
  });

  // The deploy seam (self-serve-deploy.md): a `substrat push` uploads a built bundle
  // here. The order is upload → record, deliberately: a failed record leaves an
  // orphaned namespace script (invisible, GC'able) rather than a directory row
  // pointing at a deployment that is not there. The version lands PENDING — except a
  // PRIVATE vertical's, which self-admits below the seam (its blast radius is its own
  // tenant); for everything else admission still gates serving.
  app.all('/projects', async (c) => {
    if (!options.sourceBuilds) return refuseStatus(c, 501, 'source builds are not configured');
    const p = c.get('principal');
    if (p.kind !== 'builder' && p.kind !== 'staff') return refuse(c, 'forbidden', 'forbidden');
    const tenant = p.kind === 'builder' ? p.tenantId : c.req.query('tenant');
    if (!tenant) return refuse(c, 'validation_failed', 'tenant id is required');
    const tenants = await c.var.admin.listTenants(c.get('actor'));
    if (!tenants.some((t) => t.id === tenant)) return refuse(c, 'not_found', 'unknown workspace');
    let body: string | undefined;
    if (c.req.method === 'POST') {
      const input = z.object({ slug: z.string().min(1), name: z.string().min(1), repository: z.unknown().optional() }).parse(await c.req.json());
      const team = tenants.find((t) => t.id === tenant)!;
      const slug = await ownerOf(c.var.admin, c.get('actor'), input.slug) === tenant || input.slug.startsWith(`${team.slug}/`) ? input.slug : `${team.slug}/${input.slug}`;
      verticalSlug.parse(slug);
      const owner = await ownerOf(c.var.admin, c.get('actor'), slug);
      if (owner !== undefined && owner !== tenant) return refuse(c, 'forbidden', 'forbidden');
      body = JSON.stringify({ ...input, slug });
    } else if (c.req.method !== 'GET') return refuseStatus(c, 405, 'method not allowed');
    return options.sourceBuilds.projects(tenant, new Request('https://source/projects', {
      method: c.req.method, ...(body ? { headers: { 'content-type': 'application/json' }, body } : {}),
    }));
  });

  // A vertical's project repository (#2953): which repository its project builds from, and, on a PUT,
  // the connected GitHub repository named as it by the dashboard's CI setup, so the first push finds
  // a `github` project rather than creating a hosted one. The tenant is the path's, which a tenant
  // credential is pinned to; the vertical is that tenant's when the registry says it owns it, or,
  // unregistered, when its slug is under the tenant's own. The builder then checks the repository
  // is readable through the tenant's GitHub connection before it creates anything, and never
  // re-points a project that exists. Not on BUILDER_ROUTES: the CLI has no use for it.
  const repositoryOf = async (
    c: Context<{ Variables: Vars }>,
  ): Promise<{ tenantId: TenantId; slug: string; repository: NonNullable<SourceBuildService['repository']> } | Response> => {
    if (c.get('principal').kind === 'builder') return refuse(c, 'forbidden', 'forbidden');
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const team = (await c.var.admin.listTenants(c.get('actor'))).find((t) => t.id === tenantId);
    if (!team) return refuse(c, 'not_found', 'unknown workspace');
    const slug = verticalSlug.parse(c.req.param('slug'));
    const owner = await ownerOf(c.var.admin, c.get('actor'), slug);
    if (owner === undefined ? !slug.startsWith(`${team.slug}/`) : owner !== tenantId) {
      return refuse(c, 'forbidden', `'${slug}' is not this team's vertical`);
    }
    const repository = options.sourceBuilds?.repository?.bind(options.sourceBuilds);
    if (!repository) return refuseStatus(c, 501, 'source builds are not configured');
    return { tenantId, slug, repository };
  };
  const repositoryAnswer = async (c: Context<{ Variables: Vars }>, read: () => Promise<RepositoryAssociationResult>) => {
    try {
      return c.json(await read());
    } catch (e) {
      if (e instanceof ControlPlaneError) return refuseStatus(c, e.status, e.message);
      throw e;
    }
  };
  app.get('/tenants/:tenantId/verticals/:slug/repository', async (c) => {
    const gate = await repositoryOf(c);
    if (gate instanceof Response) return gate;
    return repositoryAnswer(c, () => gate.repository(gate.tenantId, gate.slug));
  });
  app.put('/tenants/:tenantId/verticals/:slug/repository', async (c) => {
    const gate = await repositoryOf(c);
    if (gate instanceof Response) return gate;
    const association = repositoryAssociation.parse(await c.req.json());
    return repositoryAnswer(c, () => gate.repository(gate.tenantId, gate.slug, association));
  });

  // What the source builder builds with (#3503): the CLI and contracts versions its deploy bundled.
  // A build applies THOSE versions' decisions, never the pushed commit's, so a deploy that must be
  // built by its own release waits until these reach its checkout's. A builder that cannot say is a
  // 404 rather than a 5xx: a deploy polls this through a release, and a builder from before #3503
  // is an expected state there, not a failure the 5xx backstop should file once a poll.
  app.get('/source-builds/toolchain', async (c) => {
    const p = c.get('principal');
    if (p.kind !== 'builder' && p.kind !== 'staff') return refuse(c, 'forbidden', 'forbidden');
    if (!options.sourceBuilds) return refuseStatus(c, 501, 'source builds are not configured');
    const toolchain = await options.sourceBuilds.toolchain?.() ?? null;
    return toolchain ? c.json(toolchain) : refuse(c, 'not_found', 'the build service does not report the versions it builds with yet');
  });

  app.post('/source/github-access', async (c) => {
    if (c.get('principal').kind !== 'staff') return refuse(c, 'forbidden', 'forbidden');
    if (!options.githubRepositoryAccess) return refuseStatus(c, 501, 'GitHub source access is not configured');
    const input = z.object({ tenantId: tenantIdSchema, owner: z.string().regex(/^[\w-]+$/), repo: z.string().regex(/^[\w.-]+$/), scope: z.enum(['read', 'write']).default('read') }).parse(await c.req.json());
    const connection = await c.var.admin.openConnection(input.tenantId, 'dashboard', 'github', input.owner);
    const installationId = connection?.secret.installationId;
    if (typeof installationId !== 'string') return refuse(c, 'not_found', 'no connected GitHub installation for this tenant and owner');
    return c.json(await options.githubRepositoryAccess(input.tenantId, input.owner, input.repo, installationId, input.scope));
  });

  // #2957: the builder reports an eligible build to GitHub as check runs, through the tenant's own
  // connection, as it reaches the repository through `/source/github-access` above.
  app.post('/source/github-check-runs', async (c) => {
    if (c.get('principal').kind !== 'staff') return refuse(c, 'forbidden', 'forbidden');
    if (!options.githubCheckRuns) return refuseStatus(c, 501, 'GitHub check runs are not configured');
    const input = githubCheckRunsRequest.parse(await c.req.json());
    const tenantId = tenantIdSchema.parse(input.tenantId);
    const connection = await c.var.admin.openConnection(tenantId, 'dashboard', 'github', input.owner);
    const installationId = connection?.secret.installationId;
    if (typeof installationId !== 'string') return refuse(c, 'not_found', 'no connected GitHub installation for this tenant and owner');
    try {
      return c.json(await options.githubCheckRuns({ ...input, tenantId, installationId }));
    } catch (e) {
      if (e instanceof ControlPlaneError) return refuseStatus(c, e.status, e.message);
      throw e;
    }
  });

  /**
   * A built release, from its manifest to a published version: the half of a deploy after the build.
   * The deploy route runs it while its caller waits; an accepted build's release reaches it from the
   * builder once built (#2951, `POST /verticals/:slug/builds/:buildId/release`). Both answer the
   * same checks, upload, registration and admission, so a release is judged the same whichever way
   * it was built. `bare` is the slug as the route was asked it, resolved here against the caller and
   * the form's `tenant` pin.
   */
  /**
   * The version of `slug` labelled `label` that build `buildId` published, if one did: how a
   * repeated hand-over of an accepted build's release is told from a new one (#2951). A label is
   * unique per vertical, so at most one version carries it; the newest twenty are read, as a repeat
   * arrives within the build's two hours. One past them is published again and refused by the label,
   * which is still not a second version.
   */
  const versionPublishedBy = async (c: Context<{ Variables: Vars }>, slug: string, label: string, buildId: string) => {
    const candidate = (await c.var.admin.listVersions(c.get('actor'), slug, { limit: 20, order: 'desc' })).find((v) => v.version === label);
    if (!candidate) return undefined;
    const stored = await c.var.admin.versionManifest(c.get('actor'), slug, candidate.id);
    try {
      return stored && (JSON.parse(stored) as { build?: { id?: unknown } }).build?.id === buildId ? candidate : undefined;
    } catch {
      return undefined;
    }
  };

  const publishRelease = async (
    c: Context<{ Variables: Vars }>,
    form: FormData,
    { bare, built, requestedVersion }: { bare: string; built?: BuiltSource; requestedVersion?: string },
  ): Promise<Response> => {
    const p = c.get('principal');
    const raw = form.get('manifest');
    if (typeof raw !== 'string') return refuse(c, 'validation_failed', 'missing manifest part');
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && 'modules' in parsed && !('registry' in parsed)) {
      return refuse(c, 'validation_failed', 'manifest registry: required when modules are present');
    }
    const manifest = deployManifest.parse(parsed);
    if (requestedVersion && manifest.version !== requestedVersion) return refuseStatus(c, 502, 'build service produced a different release version');
    const moduleProblems = pushedModuleRegistryProblems(manifest.modules, manifest.registry);
    if (moduleProblems.length > 0) return refuse(c, 'validation_failed', `manifest registry.permissions: ${moduleProblems.join('; ')}`);
    const landingProblems = pushedLandingProblems(manifest.modules, manifest.registry);
    if (landingProblems.length > 0) return refuse(c, 'validation_failed', `manifest registry.connections: ${landingProblems.join('; ')}`);
    const delegationProblems = pushedDelegationProblems(manifest.modules, manifest.registry);
    if (delegationProblems.length > 0) return refuse(c, 'validation_failed', `manifest registry.delegations: ${delegationProblems.join('; ')}`);
    // #2430: an owner grant is a person's, so it holds no key the registry reserves.
    const ownerGrants = pushedOwnerGrantProblems(manifest);
    if (ownerGrants.length > 0) return refuse(c, 'validation_failed', `manifest ownerGrants: ${ownerGrants.join('; ')}`);
    // vertical-connectors.md §7.1: a connector's standing grant is a declared, person-held key.
    const connectorProblems = pushedConnectorProblems(manifest);
    if (connectorProblems.length > 0) return refuse(c, 'validation_failed', `manifest connectors: ${connectorProblems.join('; ')}`);
    // #2993 part 4: the declared scope types hold together, and each type's stores are declared ones.
    const scopeTypeProblems = pushedScopeTypeProblems(manifest);
    if (scopeTypeProblems.length > 0) return refuse(c, 'validation_failed', `manifest registry.scopeTypes: ${scopeTypeProblems.join('; ')}`);

    // §4 sandbox contract, before anything reaches the namespace.
    assertSandboxContract(manifest, options.storeDrivers);
    // #2339: a push whose migration digest is not the one its migrations give is refused here,
    // before the upload, by the derivation `publishVersion` stores (and refuses with) again.
    await publishedMigrationDigest({
      id: 'push', migrationDigest: manifest.digests.migration, manifestJson: JSON.stringify(manifest),
      migrations: manifest.migrations ?? null,
    });

    // The workspace this push is FOR — the project's pin (package.json `substrat.tenant`),
    // sent by the CLI alongside the bundle. The pin is intent, and intent is honored or
    // refused, never silently reinterpreted: a BUILDER's workspace is already fixed by
    // auth, so a pin naming a different one is a 403 rather than a push that lands
    // somewhere the project didn't say; STAFF have no workspace of their own, so the pin
    // is what makes their push land as the tenant's — prefixed and owned exactly as the
    // equivalent builder push — instead of claiming the slug platform-owned (unowned ⇒
    // invisible in every workspace dashboard, and never self-admitting) with the pin
    // silently dropped. An old CLI that sends no pin keeps today's behavior on all paths.
    const pinField = form.get('tenant');
    const pin = typeof pinField === 'string' && pinField.length > 0 ? pinField : null;

    // The push's self-reported provenance (git CI vs a terminal) — a label the dashboard
    // shows, never authority, so a missing or malformed field must not fail the push
    // (an old CLI sends none). Lenient by construction: safeParse, drop on mismatch.
    const originField = form.get('origin');
    const origin = (() => {
      if (typeof originField !== 'string') return undefined;
      try {
        const parsed = versionOrigin.safeParse(JSON.parse(originField));
        return parsed.success ? parsed.data : undefined;
      } catch {
        return undefined;
      }
    })();

    // Resolve the registry id + owner this push acts on. Checked BEFORE the upload so a
    // refused push never leaves an orphaned namespace script.
    let slug: string;
    let ownerTenant: TenantId | null;
    if (p.kind === 'builder') {
      if (pin && pin !== p.tenantSlug && pin !== p.tenantId) {
        return refuse(c, 'forbidden', `push is pinned to workspace '${pin}' but this session acts for '${p.tenantSlug}'`);
      }
      slug = effectiveSlug(p, bare);
      // A builder pushes to a slug it owns, or claims an unregistered one (§3).
      const existingOwner = await ownerOf(c.var.admin, c.get('actor'), slug);
      if (existingOwner !== undefined && existingOwner !== p.tenantId) {
        return refuse(c, 'forbidden', 'forbidden');
      }
      ownerTenant = p.tenantId;
    } else if (pin) {
      const workspace = (await c.var.admin.listTenants(c.get('actor'))).find(
        (t) => t.slug === pin || t.id === pin,
      );
      if (!workspace) return refuse(c, 'not_found', `unknown workspace '${pin}'`);
      // Back-compat: a BARE slug already registered as the pinned tenant's (a staff
      // hand-registration predating prefixed claims) stays addressable as itself.
      // Otherwise the claim lands under the tenant prefix, exactly like a builder push —
      // same namespace, no claim race with other workspaces' bare names.
      const bareOwner = await ownerOf(c.var.admin, c.get('actor'), bare);
      slug = bare.startsWith(`${workspace.slug}/`) || bareOwner === workspace.id ? bare : `${workspace.slug}/${bare}`;
      const existingOwner = slug === bare ? bareOwner : await ownerOf(c.var.admin, c.get('actor'), slug);
      if (existingOwner !== undefined && existingOwner !== workspace.id) {
        return refuse(c, 'forbidden', `vertical '${slug}' is not owned by workspace '${pin}'`);
      }
      ownerTenant = workspace.id;
    } else {
      // No pin: the raw slug is the identity and an existing owner is preserved
      // (null ⇒ platform-owned for a first-party vertical) — unchanged staff behavior.
      slug = bare;
      ownerTenant = (await ownerOf(c.var.admin, c.get('actor'), slug)) ?? null;
    }

    // #1923: a slug that would deploy under one of the platform's own script names is refused
    // before anything is uploaded. Registration refuses it too; this is the deploy half, for a
    // registry id that predates the rule, so it can never put a script under a platform name.
    const collision = platformScriptCollision(slug);
    if (collision) return refuseStatus(c, 422, platformScriptRefusal(slug, collision));

    // #388: refuse the SILENT lineage fork. A first push of a registry id that does not
    // exist yet, whose product name (the slug's tail) matches an existing lineage this
    // push could CONFUSE ITSELF WITH, is almost always a mis-identified project — a
    // tenant pin or a package-name-derived slug about to fork `manyfold` into
    // `acme/manyfold` — not an intent to run two same-named products. The fork confuses
    // precisely because it half-works: pushes land and serve, while installs of the
    // EXISTING lineage never see them. Checked before the upload (like the ownership
    // check) so a refused push leaves no orphaned namespace script; `allowFork` (the
    // CLI's --allow-fork) makes a real second lineage a deliberate choice.
    //
    // Same-name-under-ANOTHER-tenant is deliberately NOT a fork: every tenant may own a
    // private `helpdesk` — that is the namespace working (§2). So a sibling qualifies
    // only when the confusion is real: platform-owned, marketplace-listed, or owned by
    // the very workspace this push acts for. An unpinned STAFF push acts for the
    // platform and sees the whole registry, so every same-named lineage qualifies. This
    // scoping is also what keeps existence-hiding intact — a builder is never told about
    // a foreign private slug.
    if (form.get('allowFork') !== '1') {
      const registry = await c.var.admin.listVerticals(c.get('actor'));
      const tail = slug.split('/').pop();
      const siblings = registry.some((v) => v.slug === slug)
        ? []
        : registry.filter(
            (v) =>
              v.slug.split('/').pop() === tail &&
              (v.ownerTenant === null ||
                v.listed ||
                v.ownerTenant === ownerTenant ||
                (p.kind !== 'builder' && !pin)),
          );
      if (siblings.length > 0) {
        const owner = (v: (typeof siblings)[number]): string =>
          v.ownerTenant === null
            ? 'platform-owned'
            : v.ownerTenant === ownerTenant
              ? 'owned by this same workspace'
              : `owned by tenant ${v.ownerTenant}`;
        const named = siblings.map((v) => `'${v.slug}' (${owner(v)}${v.listed ? ', listed' : ''})`).join(', ');
        return refuse(
          c,
          'conflict',
          `this push would CREATE a new vertical '${slug}' — a separate lineage beside ${named}. ` +
            `Installs of the existing lineage never update from pushes to '${slug}'. If you meant to ` +
            `update it, fix the project's identity first: package.json \`substrat.slug\` and ` +
            `\`substrat.tenant\` (or --tenant) decide where a push lands. To deliberately run a ` +
            `separate same-named lineage, re-run with --allow-fork.`,
        );
      }
    }

    // Two kinds of part in one body (#340): worker MODULES (unprefixed) and static ASSETS
    // (`asset:<served path>`). Splitting on the prefix — rather than on content type or on
    // whether the manifest happens to name it — is what keeps an uploaded file from being
    // able to enter the wrong pipeline.
    const modules: { name: string; content: Uint8Array; contentType: string }[] = [];
    const assetParts = new Map<string, File>();
    for (const [name, value] of form.entries()) {
      if (name === 'manifest') continue;
      if (!(value instanceof File)) continue;
      if (name.startsWith(ASSET_PART_PREFIX)) {
        assetParts.set(name.slice(ASSET_PART_PREFIX.length), value);
        continue;
      }
      modules.push({
        name,
        content: new Uint8Array(await value.arrayBuffer()),
        contentType: value.type || 'application/javascript+module',
      });
    }
    if (!modules.some((m) => m.name === manifest.entry)) {
      return refuse(c, 'validation_failed', `entry module '${manifest.entry}' is not among the uploaded files`);
    }

    // #2388: a new version declares only keys its vertical may (its own, the engines', and those of
    // the verticals it provisions). The capability is granted after a first push, so the declaration
    // is judged here and honoured by the grant paths only for a tenant-provisioner. Earlier versions
    // are not re-judged.
    // Declaring `provisions` marks a manager: the capability itself is granted after a first push.
    const foreignKey = entitlementNamespaceRefusal(
      slug,
      manifest.entitlements ?? [],
      manifest.provisions?.length ? await verticalSlugsOf(c.var.admin, c.get('actor')) : undefined,
    );
    if (foreignKey) return refuseStatus(c, 422, foreignKey);
    const claimed = await slugClaimsSku(c.var.admin, c.get('actor'), slug);
    if (claimed) return refuseStatus(c, 422, claimed);

    // The static-asset half of the §4 sandbox contract (self-serve-deploy.md §4.1). The
    // bytes are inert — no code, no authority — so they are ACCEPTED; the content-address
    // is not, so it is VERIFIED. The runtime's asset store dedups by hash across the whole
    // dispatch namespace, which means bytes stored under a hash they do not have would let
    // one push decide what another vertical's identical-hash asset serves. Re-deriving the
    // hash here (from the received bytes, with the same `assetHash` the CLI used) is what
    // makes that structurally impossible — and it is the only inspection of the bytes we do.
    const assets: AssetUpload[] = [];
    for (const file of manifest.assets?.files ?? []) {
      const part = assetParts.get(file.path);
      if (!part) {
        return refuse(c, 'validation_failed', `asset '${file.path}' is named in the manifest but was not uploaded`);
      }
      const content = new Uint8Array(await part.arrayBuffer());
      if (content.byteLength !== file.size) {
        return refuse(c, 'validation_failed', `asset '${file.path}' declares ${file.size} bytes but ${content.byteLength} arrived`);
      }
      const actual = await assetHash(content, file.path);
      if (actual !== file.hash) {
        return refuse(
          c,
          'validation_failed',
          `asset '${file.path}' does not match its declared content hash ` +
            `(declared ${file.hash}, computed ${actual}) — the hash is the runtime's shared dedup key, ` +
            `so a mismatch is refused rather than stored`,
        );
      }
      assets.push({
        path: file.path,
        hash: file.hash,
        size: file.size,
        contentType: file.contentType,
        content,
      });
      assetParts.delete(file.path);
    }
    if (assetParts.size > 0) {
      // An unlisted asset part would be uploaded by nothing and served by nothing; saying so
      // beats silently dropping it, because the builder's page would 404 with no explanation.
      const extra = [...assetParts.keys()].slice(0, 5).join(', ');
      return refuse(c, 'validation_failed', `${assetParts.size} uploaded asset part(s) are absent from the manifest (${extra}${assetParts.size > 5 ? ', …' : ''})`);
    }

    // #1902: whether this version's uploads carry the platform's scope sweeper — decided here,
    // ONCE, before anything is uploaded, and recorded with the version below so every later
    // upload of it reuses the answer. A declaration that contradicts itself is refused now,
    // while it is still a push; it can never become a promote or a backout that refuses.
    const sweeper = platformSweeperDecision(manifest, { entry: manifest.entry, modules });
    if ('refuse' in sweeper) return refuseStatus(c, 422, sweeper.refuse);
    // K-74, A5 (#3471): the platform's delivery broker, decided and recorded the same way. Never a refusal.
    const brokerSupply = platformBrokerDecision(manifest, { entry: manifest.entry, modules });
    // D-85 (#3752): container-placed jobs the platform cannot run are refused while this is a push.
    const passesSupply = platformPassesDecision({ entry: manifest.entry, modules });
    if ('refuse' in passesSupply) return refuseStatus(c, 422, passesSupply.refuse);

    // #2351: the migrations the bundle registers, read before anything is uploaded. Where the
    // manifest carries migrations they must be the registered ones, or the push is refused, and
    // so is a bundle that cannot be evaluated or does not settle: the stored set is then provably
    // what the version runs. A declared `[]` is a set like any other: the bundle must register
    // none. A loader that fails is the platform's, so that push answers 503 and may be retried. A
    // manifest that leaves the field off (over the caps a manifest carries) stores none, so nothing
    // is gated: its push is accepted however the read went, and records the digest of what was
    // read, if anything was.
    const read = await readBundleMigrations(
      { entry: manifest.entry, compatibilityDate: manifest.compatibilityDate, compatibilityFlags: manifest.compatibilityFlags, modules },
      manifest.migrations ?? null,
    );
    if (read.kind === 'differs' || (read.kind === 'failed' && manifest.migrations)) return refuseStatus(c, 422, read.message);
    if (read.kind === 'unavailable' && manifest.migrations) return refuseStatus(c, 503, read.message);
    const migrationsExtracted = read.kind === 'read' ? read.digest : null;

    // #3612: the digest of the module bytes this control plane received, taken before anything is
    // uploaded and stored with the version. A staff admission vouches for it, and every later upload
    // from the archive script re-takes it. The pushed `digests.manifest` stays what the push said.
    const bundleDigest = await bundleDigestOf(modules);

    // Mint the version id first: the deploymentRef (the dispatch script name) is keyed
    // on it, so it is CF-valid and unique per version.
    const id = ulid();
    const deploymentRef = deploymentRefFor(slug, id);
    // #2210: the store scripts first, outside the vertical upload's try, so a store failure
    // answers as itself and the vertical is not uploaded at all. The upload, the registration and
    // the publish run under the store push's shared hold (#2816): a rollout that starts before the
    // version records its stores is refused, and one after walks this vertical.
    const deployVertical = options.deployVertical;
    if (!deployVertical) return refuseStatus(c, 501, 'deploy is not configured on this control plane');
    const pushed = await ensureScopeStoresOf(c.var.admin, c.get('actor'), 'deploy', slug, manifest.scopeStores, async () => ownerTenant ?? null, async (renew) => {
      let wire: WireUpload;
      try {
        wire = await deployVerticalScript(deployVertical, c.var.admin, c.get('actor'), slug, deploymentRef, 'preview', {
          entry: manifest.entry,
          compatibilityDate: manifest.compatibilityDate,
          compatibilityFlags: manifest.compatibilityFlags,
          modules,
          doClasses: manifest.doClasses,
          bindings: verticalUploadBindings({
            vertical: slug,
            manifest,
            drivers: options.storeDrivers,
            // #2349: the migrations this push declares, which are the ones the version stores.
            platformBindings: [
              ...(await migrationsDigestBindings(manifest.migrations ?? null)),
              // #3316: this version's own script, where its previews (and their forks) run.
              ...scopeWorkBindings(slug, 'preview'),
            ],
          }),
          // #1242: the freshly minted version id — this archive script IS that version,
          // and a preview routed at it stamps the signals `version` dimension honestly.
          versionId: id,
          // #1902: the platform's scope sweeper, as decided above and recorded with the version.
          ...(sweeper.supply ? { supplySweeper: true } : {}),
          ...(brokerSupply.supply ? { supplyBroker: true } : {}),
          ...(passesSupply.supply ? { supplyPasses: true } : {}),
          // #340: the verified bytes go up with the bundle. The manifest's routing config
          // rides along untouched — it decides what the RUNTIME does with paths, and carries
          // no reach, so there is nothing in it for the sandbox contract to refuse.
          ...(manifest.assets ? { assets: { ...manifest.assets, files: assets } } : {}),
        });
      } catch (e) {
        // The upload to the runtime failed. Surface the detail (the builder is
        // authenticated) rather than the anonymous 500 the generic handler would give, so a
        // push failure is diagnosable without reading worker logs. The version label is NOT
        // consumed here: registration/publish happen only AFTER a successful upload (below),
        // so a failed push leaves the same --version reusable (#307).
        //
        // Answer the upstream status honestly: a runtime 4xx is a bad-bundle rejection — the
        // builder's own script (e.g. a module-top-level throw → CF 10021), well-formed HTTP
        // but refused — so a 422, not a 502 that reads as a platform outage. A 5xx (or any
        // throw with no upstream status) is a platform failure and stays a 502.
        const detail = e instanceof Error ? e.message : String(e);
        const upstream = upstreamStatusOf(e);
        console.error('deploy.upload.failed', { slug, deploymentRef, detail, upstream });
        const rejected = upstream !== undefined && upstream >= 400 && upstream < 500;
        // Both outcomes land an ops-failure row (#559): the 502 is the platform's to
        // explain, and the 422 is what the builder-facing failure view (step 5) will
        // list — a red push should be explainable from a durable record either way.
        recordFailure({
          actor: c.get('actor'),
          operation: 'deploy.upload',
          stage: 'wfp-upload',
          vertical: slug,
          tenantId: ownerTenant ?? null,
          status: rejected ? 422 : 502,
          message: detail,
        }, e);
        c.set('failureRecorded', true);
        return rejected
          ? refuseStatus(c, 422, 'deploy rejected', { detail })
          : refuseStatus(c, 502, 'deploy upload failed', { detail });
      }

      // Register-then-publish, both idempotent-ish below the seam: a first push of a
      // slug registers it; publishVersion lands the version pending with deploymentRef
      // (or admitted, for a PRIVATE vertical — the registry's self-admit rule). The owner
      // was resolved with the slug above: the builder's tenant, the pinned workspace, or
      // the preserved existing owner for an unpinned staff push. An upload that outlasted the
      // store hold refuses here (409) before the vertical or its version is registered, so the
      // label stays reusable; unlike a failed upload, it lands no ops-failure row.
      await renew();
      await c.var.admin.registerVertical(c.get('actor'), {
        slug,
        name: manifest.name ?? slug,
        source: 'cli',
        ownerTenant,
        // The vertical's declared config surface rides to the registry, so the dashboard
        // renders a settings form for a pushed vertical exactly like a builtin.
        ...(manifest.envSpec ? { envSpec: manifest.envSpec } : {}),
        // Registry-driven install metadata (marketplace-publish.md §3) — so the dashboard
        // installs a pushed vertical without a hardcoded catalog entry.
        ...(manifest.ownerGrants ? { ownerGrants: manifest.ownerGrants } : {}),
        ...(manifest.entitlements ? { entitlements: manifest.entitlements } : {}),
        ...(manifest.provides ? { provides: manifest.provides } : {}),
        ...(manifest.requires ? { requires: manifest.requires } : {}),
        // The declared vertical-defined connectors (vertical-connectors.md §7.2): what the dashboard's
        // door renders. The proxy never reads this copy; it reads the running version's manifest.
        ...(manifest.connectors ? { connectors: manifest.connectors } : {}),
        // The declared provisioner intent (#455) — a REQUEST the console reviews; the
        // tenant-provisioner grant itself is never touched by a push. Refreshes on every
        // re-push like the rest of the install spec, exactly because it grants nothing.
        ...(manifest.provisions ? { provisions: manifest.provisions } : {}),
        // The declared email-sender intent (#303) — a REQUEST the console reviews; the
        // `emailSender` grant itself is never touched by a push. Refreshes on every re-push
        // like the rest of the install spec, exactly because it grants nothing.
        ...(manifest.sendsEmail ? { sendsEmail: true } : {}),
        // Where the scope lifecycle is held (#1713): `'router'` keeps the vertical's scopes out of
        // the lifecycle delivery. Refreshes on every re-push like the rest of the install spec.
        ...(manifest.lifecycle ? { lifecycle: manifest.lifecycle } : {}),
        // The declared surfaces (K-26) ride like envSpec: registry metadata for the
        // hostname-binding picker, never behavior. Not part of any admission digest.
        ...(manifest.surfaces ? { surfaces: manifest.surfaces } : {}),
      });
      // #3539 (K-65): the three artifacts a listed promote is ranked by are kept only for a vertical
      // that is listed, the one whose promote is ranked, so a private app's versions — pushed per
      // tenant, over time — do not grow the directory with them. A vertical listed later has a prod
      // version without them, and its first promote after the listing is not ranked: the rule starts
      // at the first version that recorded them (`releaseWithinMajorRefusal`).
      const { artifacts, ...kept } = manifest;
      const listed = artifacts ? (await verticalOf(c.var.admin, c.get('actor'), slug))?.listed === true : false;
      const stored = listed ? manifest : kept;
      await c.var.admin.publishVersion(c.get('actor'), {
        id,
        verticalSlug: slug,
        version: manifest.version,
        manifestDigest: manifest.digests.manifest,
        permissionDigest: manifest.digests.permission,
        migrationDigest: manifest.digests.migration,
        deploymentRef,
        bundleDigest,
        ...(origin ? { origin } : {}),
        // Retained for the serving upload (#286): the archive script keeps the module
        // bytes, this keeps their shape (entry, compat, doClasses, bindings).
        // #1902: with the sweeper decision the push made, which no later upload re-makes.
        manifestJson: JSON.stringify({ ...stored, platformSweeper: sweeper.supply, platformBroker: brokerSupply.supply }),
      });
      return { wire };
    });
    if (pushed instanceof Response) return pushed;
    const { wire } = pushed;
    await recordWireUpload(c.var.admin, c.get('actor'), id, wire);
    if (migrationsExtracted) await c.var.admin.recordMigrationsExtracted?.(c.get('actor'), slug, id, migrationsExtracted);
    // Same spirit as the permission-surface gate, advisory tier: when the push DECLARES
    // surfaces, name any surface that hostnames are still bound to but the declaration
    // dropped — the URL keeps resolving (routing never keys on the declaration), it just
    // serves whatever the vertical does for an unknown surface. A push declaring nothing
    // opts out of the check entirely.
    const warnings: string[] = [];
    if (manifest.surfaces?.length) {
      const declared = new Set(manifest.surfaces.map((s) => s.name));
      // Narrowed to THIS vertical's bindings in the query. It used to read every
      // hostname on the platform and filter in JS, which made an advisory warning about
      // one push depend on every other tenant's routing rows parsing cleanly — a
      // malformed cert-validation blob on an unrelated domain took the whole deploy down
      // with a blank 500, after the version had already been published.
      const bound = await c.var.admin.listHostnames(c.get('actor'), { verticalSlug: slug });
      for (const h of bound) {
        if (!declared.has(h.surface)) {
          warnings.push(
            `hostname '${h.hostname}' is bound to surface '${h.surface}', which this version no longer declares`,
          );
        }
      }
    }
    const version = await c.var.admin.getVersion(c.get('actor'), id, slug);
    return c.json({ ...version, ...(built ? { projectId: built.projectId, revision: built.revision, dataLoss: built.dataLoss } : {}), ...(warnings.length ? { warnings } : {}) }, 201);
  };

  app.post('/verticals/:slug/deploy', async (c) => {
    if (!options.deployVertical) {
      return refuseStatus(c, 501, 'deploy is not configured on this control plane');
    }
    const p = c.get('principal');
    let built: BuiltSource | undefined;
    let requestedVersion: string | undefined;
    let form: FormData;
    if (options.sourceBuilds) {
      if (!c.req.header('content-type')?.startsWith('application/json')) {
        return refuseStatus(c, 415, 'submit source JSON; client-built module uploads are no longer accepted');
      }
      // The snapshot can be tens of MB, and a build runs for minutes. An async frame keeps a
      // local alive across every later await, used or not, so the request is read past Hono's
      // body cache and `input` is dropped once handed over: only its scalars outlive the build.
      let input: SourceBuildRequest | undefined = sourceBuildRequest.parse(JSON.parse(await c.req.raw.text()));
      const { tenant: pin, allowFork } = input;
      const bare = c.req.param('slug');
      let sourceSlug = bare;
      let sourceTenant: string | null = null;
      if (p.kind === 'builder') {
        if (pin && pin !== p.tenantId && pin !== p.tenantSlug) {
          return refuse(c, 'forbidden', `push is pinned to workspace '${pin}' but this session acts for '${p.tenantSlug}'`);
        }
        sourceTenant = p.tenantId;
        sourceSlug = effectiveSlug(p, bare);
      } else if (pin) {
        const tenant = (await c.var.admin.listTenants(c.get('actor'))).find((t) => t.id === pin || t.slug === pin);
        if (!tenant) return refuse(c, 'not_found', 'unknown workspace');
        sourceTenant = tenant.id;
        sourceSlug = bare.startsWith(`${tenant.slug}/`) || await ownerOf(c.var.admin, c.get('actor'), bare) === tenant.id ? bare : `${tenant.slug}/${bare}`;
      }
      const owner = await ownerOf(c.var.admin, c.get('actor'), sourceSlug);
      if (sourceTenant && owner !== undefined && owner !== sourceTenant) return refuse(c, 'forbidden', 'forbidden');
      sourceTenant ??= owner ?? null;
      verticalSlug.parse(sourceSlug);
      if (platformScriptCollision(sourceSlug)) return refuseStatus(c, 422, 'reserved platform script name');
      requestedVersion = input.version;
      // #2951: a client that asks for it (`Prefer: respond-async`) has the build accepted and is
      // answered at once, then follows it at the progress route below; the builder publishes the
      // release through `publishRelease` once built, as it does a staff-accepted build's. Everything
      // above, the pin and ownership checks, has been judged for the caller by then. A preference is
      // the server's to ignore (RFC 7240), so a builder that cannot accept, or a push acting for no
      // workspace (an accepted build is kept by its tenant's builder), builds while its caller waits.
      if (options.sourceBuilds.accept && sourceTenant && preferenceAsked(c.req.header('prefer'), RESPOND_ASYNC)) {
        const accepting = options.sourceBuilds.accept(sourceTenant, sourceSlug, input);
        input = undefined;
        const { buildId } = await interruptedFiled(c, accepting, { operation: 'deploy.build', stage: 'accept-interrupted', vertical: sourceSlug, tenantId: sourceTenant as TenantId });
        const status = `/verticals/${encodeURIComponent(sourceSlug)}/deploy/${encodeURIComponent(buildId)}` +
          (p.kind === 'builder' ? '' : `?tenantId=${encodeURIComponent(sourceTenant)}`);
        c.header('Preference-Applied', RESPOND_ASYNC);
        return c.json({ buildId, slug: sourceSlug, status } satisfies SourceDeployAccepted, 202);
      }
      const building = options.sourceBuilds.build(sourceTenant ?? 'platform', sourceSlug, input);
      input = undefined;
      built = await interruptedFiled(c, building, { operation: 'deploy.build', stage: 'interrupted', vertical: sourceSlug, tenantId: sourceTenant as TenantId | null });
      // A metering failure never fails the deploy: the release is built and the caller wants it.
      if (built.usage && sourceTenant) {
        try {
          await c.var.admin.recordBuildUsage({ ...built.usage, tenantId: sourceTenant as TenantId, vertical: sourceSlug, at: new Date().toISOString() });
        } catch (e) {
          console.error('source-build.usage-unrecorded', { buildId: built.usage.buildId }, e);
        }
      }
      form = built.form;
      // Addressing is the authenticated caller's, never a field emitted by project code.
      form.delete('tenant');
      if (pin) form.set('tenant', pin);
      form.delete('allowFork');
      if (allowFork) form.set('allowFork', '1');
    } else {
      return refuseStatus(c, 501, 'platform source builds are not configured');
    }
    return publishRelease(c, form, { bare: c.req.param('slug'), built, requestedVersion });
  });

  // -- where this platform runs (ops ergonomics) -----------------------------
  // The console renders refs it already has — `servingRef`, a store's `ref`, a version's
  // `deploymentRef` — and this is the one thing it cannot derive: which account and which
  // dispatch namespace those resolve in. Answering `null` (not 501) is deliberate: an
  // unconfigured runtime is the ordinary self-host shape, and the console degrades to
  // plain identifiers rather than treating it as a failure. No credential crosses here.
  app.get('/platform/runtime', (c) => c.json(options.platformRuntime ?? null));

  // Which Durable Object namespaces one script defines — the id the dashboard addresses a
  // namespace by, which nothing else in the platform record carries. Narrowed to the asked-
  // for script SERVER-side: the account-wide listing is one row per pushed script and has no
  // business crossing to a browser. 501 (not an empty list) when no reader is configured,
  // because "no namespaces in that script" and "I cannot look" are different answers.
  app.get('/platform/do-namespaces', async (c) => {
    if (!options.doNamespaces) {
      return refuseStatus(c, 501, 'durable-object namespace lookup is not configured on this control plane');
    }
    const { script } = z.object({ script: z.string().min(1).max(200) }).parse({ script: c.req.query('script') });
    return c.json(namespacesForScript(await options.doNamespaces.list(), script));
  });

  // -- observability (design/observability.md §4.1) --------------------------
  // Proxied Cloudflare-native reads at SCRIPT grain: one deployed unit, which serves
  // every tenant that installed the vertical. Not in BUILDER_ROUTES — a builder reads
  // the tenant grain below. Tier-3 numbers (master-plan §5.3): sampled, approximate,
  // never money.
  //
  // For a CONFINED principal (#977) the answer is narrowed to the services its own
  // tenant's verticals deploy, HERE. These three were the sharpest edge of this issue:
  // they are fleet reads by construction, `/observability/metrics` takes no filter at
  // all, and the dashboard read them over the staff token and dropped other tenants'
  // rows in its own worker. So every one of the fleet's numbers crossed the seam and
  // the narrowing was a `.filter()` in the caller — the exact shape the issue is about,
  // on the route where a mistake is least visible.
  app.get('/observability/metrics', async (c) => {
    if (!options.observability) {
      return refuseStatus(c, 501, 'observability is not configured on this control plane');
    }
    const { hours } = z
      .object({ hours: z.coerce.number().int().min(1).max(72).default(24) })
      .parse({ hours: c.req.query('hours') });
    const owned = await ownedServices(c.get('principal'), c.get('actor'));
    const rows = await options.observability.serviceMetrics({ hours });
    // The route takes no service filter, so the narrowing is on the way OUT. It is the
    // last step before the response either way: a row this tenant does not own must not
    // leave the plane, whatever the backend was asked.
    return c.json(owned ? rows.filter((r) => owned.has(r.service)) : rows);
  });

  // The bucketed twin (#1236): the series a chart plots, with the deploy markers
  // drawn on top by the caller (push instants are registry facts, not telemetry).
  // 501 when the reader cannot bucket — an empty series would render as "quiet".
  app.get('/observability/metrics-series', async (c) => {
    if (!options.observability?.serviceMetricsSeries) {
      return refuseStatus(c, 501, 'bucketed observability is not configured on this control plane');
    }
    const { hours } = z
      .object({ hours: z.coerce.number().int().min(1).max(72).default(24) })
      .parse({ hours: c.req.query('hours') });
    // Repeats like /observability/logs' `service`: a caller narrows to the handful
    // it will plot, which is what keeps scripts × buckets bounded.
    const services = c.req.queries('service') ?? undefined;
    const owned = await ownedServices(c.get('principal'), c.get('actor'));
    if (!owned) return c.json(await options.observability.serviceMetricsSeries({ hours, services }));
    // A confined principal plots its own services: what it asked for, intersected —
    // and its whole set when it asked for none, since an unfiltered ask here means
    // "everything I may see", never "everything there is". Asking for nothing but
    // foreign refs is an empty series, indistinguishable from services with no
    // traffic (existence hiding, K-3).
    const narrowed = (services ?? [...owned]).filter((s) => owned.has(s));
    if (narrowed.length === 0) return c.json([]);
    const rows = await options.observability.serviceMetricsSeries({ hours, services: narrowed });
    return c.json(rows.filter((r) => owned.has(r.service)));
  });

  app.get('/observability/logs', async (c) => {
    if (!options.observability) {
      return refuseStatus(c, 501, 'observability is not configured on this control plane');
    }
    // `service` repeats: one deployed unit per param, so a caller can ask for a
    // vertical's whole set (the dashboard's "all versions") in one query and get one
    // merged stream back. Capped because each extra service is another backend query, and
    // the Cloudflare reader may add a few more to fill the merged page (at most
    // `MAX_FILL_QUERIES` per read, whatever the number of services).
    const asked = (c.req.queries('service') ?? []).filter((s) => s.length > 0);
    const ownedLogServices = await ownedServices(c.get('principal'), c.get('actor'));
    // A confined principal reads only its own services' lines. An ask that names none
    // of them answers `[]` rather than the fleet's stream — and an ask naming NOTHING
    // is one such ask, because for this caller "no filter" cannot mean "everything".
    const services = ownedLogServices ? asked.filter((s) => ownedLogServices.has(s)) : asked;
    if (ownedLogServices && services.length === 0) return c.json([]);
    const input = z
      .object({
        services: z.array(z.string().min(1).max(200)).max(20).optional(),
        level: z.enum(['log', 'info', 'warn', 'error', 'debug']).optional(),
        search: z.string().min(1).max(200).optional(),
        hours: z.coerce.number().int().min(1).max(72).default(1),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      })
      .parse({
        services: services.length ? services : undefined,
        level: c.req.query('level') || undefined,
        search: c.req.query('search') || undefined,
        hours: c.req.query('hours'),
        limit: c.req.query('limit'),
      });
    const { events, incomplete } = await options.observability.recentLogs(input);
    // The body stays the list every caller reads; a read that stopped short of vouching for the
    // whole window says so beside it, so a short page is never silently "nothing more".
    if (incomplete) c.header(LOGS_INCOMPLETE_HEADER, '1');
    return c.json(events);
  });

  // -- the TENANT grain (observability.md §3 view 4, §4.2) -----------------------
  //
  // Everything above is script grain: one deployed unit, which serves every tenant that
  // installed the vertical. Safe for staff and for the vertical's builder, forbidden to
  // an installer — §3 is explicit that per-tenant numbers from script-grain data leak.
  // These two routes are the other grain, and the difference is not a filter over the
  // same data: they read the router's own tenant-stamped datapoints and the verticals'
  // stamped log lines, which is the only place the tenant dimension exists at all.
  //
  // Unlike their neighbours these ARE in BUILDER_ROUTES, because the whole point is that
  // an installer may read them — about themselves. The tenant comes from the principal
  // for a builder and must be named explicitly by a staff/service caller: the
  // `/service-refs` forced-filter pattern, for its reason, since answering fleet-wide on
  // a forgotten parameter is the exact leak being closed here.

  app.get('/observability/tenant-metrics', async (c) => {
    if (!options.observability?.tenantMetrics) {
      return refuseStatus(c, 501, 'tenant-grain observability is not configured on this control plane');
    }
    const p = c.get('principal');
    const tenantId = confinedTenant(p) ?? c.req.query('tenantId');
    if (!tenantId) throw new ControlPlaneError(400, 'tenantId is required');
    const input = z
      .object({
        tenantId: tenantIdSchema,
        // Narrowing WITHIN the tenant. Neither can widen the answer — the reader always
        // applies the tenant predicate — so a foreign scope id yields zero rows rather
        // than somebody else's, and needs no ownership check of its own to be safe.
        scopeId: z.string().min(1).max(64).optional(),
        vertical: z.string().min(1).max(200).optional(),
        // A coarser grouping of the same rows (#1767) — never a wider read.
        grain: z.enum(['surface', 'scope']).optional(),
        hours: z.coerce.number().int().min(1).max(72).default(24),
        since: z.string().datetime({ offset: true }).optional(),
        until: z.string().datetime({ offset: true }).optional(),
      })
      .parse({
        tenantId,
        scopeId: c.req.query('scopeId') || undefined,
        vertical: c.req.query('vertical') || undefined,
        grain: c.req.query('grain') || undefined,
        hours: c.req.query('hours'), since: c.req.query('since'), until: c.req.query('until'),
      });
    try { resolveObservabilityWindow(input); } catch (e) { throw new ControlPlaneError(400, (e as Error).message); }
    if (input.since !== undefined && !options.observability.absoluteTenantWindows) {
      throw new ControlPlaneError(501, 'absolute tenant telemetry windows are not supported by this backend');
    }
    return c.json(await options.observability.tenantMetrics(input));
  });

  // The bucketed twin (#1447): the series a team-level chart plots, one line per app.
  // Same grain, same forced tenant, same 501 when the reader cannot bucket — an empty
  // series would render as "quiet". `scopeId` repeats, like `service` on the script-grain
  // series, so "all my apps" is one read; it is capped because the answer is scopes ×
  // buckets, and at least one is required because an unnarrowed ask is not on offer.
  app.get('/observability/tenant-metrics-series', async (c) => {
    if (!options.observability?.tenantMetricsSeries) {
      return refuseStatus(c, 501, 'bucketed tenant-grain observability is not configured on this control plane');
    }
    const p = c.get('principal');
    const tenantId = confinedTenant(p) ?? c.req.query('tenantId');
    if (!tenantId) throw new ControlPlaneError(400, 'tenantId is required');
    const scopeIds = (c.req.queries('scopeId') ?? []).filter((s) => s.length > 0);
    const input = z
      .object({
        tenantId: tenantIdSchema,
        // Narrowing WITHIN the tenant, as on /tenant-metrics: a foreign scope id yields
        // zero rows rather than somebody else's, so no ownership check is needed here.
        scopeIds: z.array(z.string().min(1).max(64)).min(1).max(TENANT_SERIES_SCOPE_CAP),
        hours: z.coerce.number().int().min(1).max(72).default(24),
        since: z.string().datetime({ offset: true }).optional(),
        until: z.string().datetime({ offset: true }).optional(),
      })
      .parse({ tenantId, scopeIds, hours: c.req.query('hours'), since: c.req.query('since'), until: c.req.query('until') });
    try { resolveObservabilityWindow(input); } catch (e) { throw new ControlPlaneError(400, (e as Error).message); }
    if (input.since !== undefined && !options.observability.absoluteTenantWindows) {
      throw new ControlPlaneError(501, 'absolute tenant telemetry windows are not supported by this backend');
    }
    return c.json(await options.observability.tenantMetricsSeries(input));
  });

  app.get('/observability/tenant-logs', async (c) => {
    if (!options.observability?.tenantLogs) {
      return refuseStatus(c, 501, 'tenant-grain observability is not configured on this control plane');
    }
    const p = c.get('principal');
    const tenantId = confinedTenant(p) ?? c.req.query('tenantId');
    if (!tenantId) throw new ControlPlaneError(400, 'tenantId is required');
    const input = z
      .object({
        tenantId: tenantIdSchema,
        scopeId: z.string().min(1).max(64).optional(),
        vertical: z.string().min(1).max(200).optional(),
        level: z.enum(['log', 'info', 'warn', 'error', 'debug']).optional(),
        search: z.string().min(1).max(200).optional(),
        // One call's lines (#1525): the id `invocationLog` stamps on its line and the
        // events carry. The shape is `ulid()`'s — the only thing that mints it — so
        // anything else is refused as a 400 rather than sent to the backend as a filter
        // that can only match nothing, which reads as "no logs for that call".
        // Tighter than the platform's id schemas (`ids.ts` accepts any Crockford
        // character first): a 48-bit timestamp encodes to 10 characters whose first is
        // 0–7, so `Z000…` is not a ULID however it looks. The contracts package exports
        // no generic ULID schema to reuse — each id brands its own private copy.
        invocationId: z.string().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/, 'invocationId must be a ULID').optional(),
        // #1747: one pattern's lines — a `ctx.log` template, verbatim. The line bounds a
        // template at 500 characters, so a longer one can match nothing and is refused.
        template: z.string().min(1).max(500).optional(),
        // #2762: the Lines facets — repeated values are alternatives, as on the request reads.
        operation: z.array(z.string().min(1).max(200)).max(REQUEST_WHERE_VALUES_MAX),
        principalKind: z.array(z.string().min(1).max(40)).max(REQUEST_WHERE_VALUES_MAX),
        hours: z.coerce.number().int().min(1).max(72).default(24),
        // The chart's time cursor (#1447): a window that ENDS in the past, which `hours`
        // cannot spell — it always ends at now.
        since: z.string().datetime({ offset: true }).optional(),
        until: z.string().datetime({ offset: true }).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(100),
      })
      // The window rules every tenant-grain read shares (`refineTenantWindow` says why each).
      .superRefine((v, ctx) => refineTenantWindow(v, ctx))
      .parse({
        tenantId,
        scopeId: c.req.query('scopeId') || undefined,
        vertical: c.req.query('vertical') || undefined,
        level: c.req.query('level') || undefined,
        search: c.req.query('search') || undefined,
        // Raw, not `|| undefined`: an EMPTY id is a caller bug, and folding it into
        // "absent" would answer it with the tenant's whole log.
        invocationId: c.req.query('invocationId'),
        // Raw, like the invocation id: an EMPTY template is a caller bug, and folding it into
        // "absent" would answer it with the app's whole log instead of the schema's 400.
        template: c.req.query('template'),
        operation: [...new Set((c.req.queries('operation') ?? []).filter((v) => v.length > 0))],
        principalKind: [...new Set((c.req.queries('principalKind') ?? []).filter((v) => v.length > 0))],
        hours: c.req.query('hours'),
        since: c.req.query('since') || undefined,
        until: c.req.query('until') || undefined,
        limit: c.req.query('limit'),
      });
    // #1877: scoped to the app's own scripts — the scan and trust boundary.
    const services = await appServices(c.var.admin, c.get('actor'), input.tenantId, input.scopeId, input.vertical);
    const { operation, principalKind, ...rest } = input;
    const { events, incomplete } = await options.observability.tenantLogs({
      ...rest,
      ...(operation.length ? { operation } : {}),
      ...(principalKind.length ? { principalKind } : {}),
      services,
    });
    // The body stays the list every caller reads; a page that may be missing lines behind a cut
    // says so beside it, as `/observability/logs` does (#2521).
    if (incomplete) c.header(LOGS_INCOMPLETE_HEADER, '1');
    return c.json(events);
  });

  // #3628: one trace, through every hop it has in one tenant (`trace-view.ts`). The tenant is
  // the credential's own, or the one staff names; the trace id narrows within it and never
  // widens it. `at` is the request's time, which the window is read around (`traceWindow`).
  // Each source the read has is said in `sources`, so a store this plane lacks reads as such,
  // never as a trace with nothing in it: the log lines need the tenant-grain reader, the events
  // the lake's query engine AND `events=lake` (the dashboard asks for them only for a caller who
  // may read the team's lake events), the deliveries the broker's dataset.
  //
  // K-24: a lake read is recorded before anything is returned, as `/lake/events` records its
  // own; a read that never reached the lake records nothing.
  //
  // The lake read follows `caused_by` from the invocations' own events (`queryLakeTraceEvents`),
  // which reaches a consumer's emission in another of the tenant's apps that no line names. It is
  // seeded by the lines, so a trace whose window is past Workers Logs' retention says `expired` for
  // both rather than reading as a trace with nothing in it.
  app.get('/observability/trace', async (c) => {
    const tenantId = confinedTenant(c.get('principal')) ?? c.req.query('tenantId');
    if (!tenantId) throw new ControlPlaneError(400, 'tenantId is required');
    const parsed = z
      .object({
        tenantId: tenantIdSchema,
        traceId: traceIdSchema,
        at: z.string().datetime({ offset: true }),
        events: z.literal('lake').optional(),
      })
      .safeParse({ tenantId, traceId: c.req.query('traceId'), at: c.req.query('at'), events: c.req.query('events') || undefined });
    if (!parsed.success) {
      return refuse(c, 'validation_failed', 'invalid trace query', { errors: validationIssuesFrom(parsed.error) });
    }
    const input = parsed.data;
    const now = Date.now();
    const atMs = Date.parse(input.at);
    if (atMs > now + 5 * 60_000) return refuse(c, 'validation_failed', 'at may not be more than 5 minutes in the future');
    const window = traceWindow(atMs, now);
    const failed = (e: unknown): TraceSource => ({ state: 'failed', detail: e instanceof Error ? e.message.slice(0, 200) : 'the read failed' });

    // The tenant's apps, once: the scripts its log lines are read from, and the apps its broker
    // points may name (#1877's trust boundary, for both).
    let scopesRead: ReturnType<HostAdmin['listScopes']> | undefined;
    const tenantScopes = () => (scopesRead ??= c.var.admin.listScopes(c.get('actor'), { tenantId: input.tenantId }));

    let lines: unknown[] | null = null;
    let linesIncomplete = false;
    let logs: TraceSource = { state: 'not-configured', detail: 'tenant-grain logs are not configured on this control plane' };
    const logsKeptSince = now - OBSERVABILITY_RETENTION_DAYS * 86_400_000;
    const logsExpired = Date.parse(window.until) <= logsKeptSince;
    if (options.observability?.traceLines && logsExpired) {
      logs = { state: 'expired', detail: `Workers Logs keep lines for ${OBSERVABILITY_RETENTION_DAYS} days, and this trace is older` };
    } else if (options.observability?.traceLines) {
      try {
        const services = scriptFamiliesOfScopes(await tenantScopes(), {});
        const read = await options.observability.traceLines({ tenantId: input.tenantId, traceId: input.traceId, services, ...window });
        lines = read.events;
        // Part of the window is past retention: what was there may be gone, the request among it.
        linesIncomplete = read.incomplete || Date.parse(window.since) < logsKeptSince;
        logs = { state: 'read', detail: null };
      } catch (e) {
        logs = failed(e);
      }
    }

    let lakeEvents: LakeEvent[] | null = null;
    let lake: TraceSource = !options.lakeQuery
      ? { state: 'not-configured', detail: 'the lake is not queryable on this control plane' }
      : input.events !== 'lake' || c.get('principal').kind === 'builder'
        ? { state: 'not-permitted', detail: 'the lake\'s events were not asked for, or this credential may not read them' }
        : logs.state === 'expired'
          ? { state: 'expired', detail: 'the lake keeps the events, but finds them through the invocations the log lines name, and those lines are gone' }
          : lines === null
            ? { state: 'failed', detail: 'the lake is read by the invocations the log lines name, and those were not read' }
            : { state: 'read', detail: null };
    let scopeApps: Map<string, string> | undefined;
    if (lake.state === 'read' && lines !== null) {
      const ids = invocationIdsOf(lines);
      try {
        const read = await queryLakeTraceEvents(options.lakeQuery!, input.tenantId, ids, window);
        if (read.caused > 0) {
          // An event reached through `caused_by` may be in a scope no line named: its app is the
          // tenant's own scope's, never a name the lake row could supply.
          scopeApps = new Map((await tenantScopes()).flatMap((s) => (s.vertical ? [[s.id, s.vertical] as [string, string]] : [])));
        }
        lakeEvents = read.events;
        if (read.more) linesIncomplete = true;
        if (ids.length > 0) {
          await c.var.admin.recordDelegatedRead(c.get('actor'), {
            method: 'lakeEvents',
            tenantId: input.tenantId,
            scopeId: null,
            params: { source: 'trace', traceId: input.traceId, since: window.since, until: window.until, caused: read.caused },
            resultCount: read.events.length,
          });
        }
      } catch (e) {
        if (e instanceof LakeTenantMismatchError) throw e;
        lake = failed(e);
      }
    }

    let brokerPoints: BrokerTracePoint[] | null = null;
    let broker: TraceSource = {
      state: 'not-configured',
      detail: options.brokerDatasetRefused
        ? `the delivery broker's dataset setting is refused on this control plane: ${options.brokerDatasetRefused}`
        : 'the delivery broker\'s points are not read by this control plane',
    };
    if (options.observability?.brokerTrace) {
      try {
        const apps = [...new Set((await tenantScopes()).flatMap((s) => (s.vertical ? [s.vertical] : [])))];
        brokerPoints = await options.observability.brokerTrace({ tenantId: input.tenantId, traceId: input.traceId, apps, ...window });
        broker = { state: 'read', detail: null };
      } catch (e) {
        broker = failed(e);
      }
    }

    return c.json(assembleTrace({
      traceId: input.traceId,
      ...window,
      lines,
      linesIncomplete,
      lakeEvents,
      brokerPoints,
      sources: { logs, lake, broker },
      ...(scopeApps ? { scopeApps } : {}),
    }));
  });

  // #1331: one app's sampled field reports, joined to the router's own request lines.
  app.get('/observability/tenant-field-coverage', async (c) => {
    if (!options.observability?.fieldCoverage) {
      return refuseStatus(c, 501, 'field coverage is not configured on this control plane');
    }
    const tenantId = confinedTenant(c.get('principal')) ?? c.req.query('tenantId');
    if (!tenantId) throw new ControlPlaneError(400, 'tenantId is required');
    const input = z.object({
      tenantId: tenantIdSchema,
      scopeId: z.string().min(1).max(64),
      versionId: z.string().min(1).max(64),
      hours: z.coerce.number().int().min(1).max(72).default(24),
      since: z.string().datetime({ offset: true }).optional(),
      until: z.string().datetime({ offset: true }).optional(),
    }).parse({ tenantId, scopeId: c.req.query('scopeId'), versionId: c.req.query('versionId'),
      hours: c.req.query('hours'), since: c.req.query('since') || undefined, until: c.req.query('until') || undefined });
    try { resolveObservabilityWindow(input); } catch (e) { throw new ControlPlaneError(400, (e as Error).message); }
    const scopes = await c.var.admin.listScopes(c.get('actor'), { tenantId: input.tenantId });
    const installed = scopes.find((s) => s.id === input.scopeId);
    if (!installed?.vertical) return refuse(c, 'not_found', 'app not found');
    const services = scriptFamiliesOfScopes(scopes, { scopeId: input.scopeId });
    const json = await c.var.admin.versionManifest(c.get('actor'), installed.vertical, input.versionId);
    if (!json) return refuse(c, 'not_found', 'version not found');
    const outputSurface = storedDeployManifest.parse(JSON.parse(json)).outputSurface ?? [];
    const declared = Object.fromEntries(outputSurface.map((op) => [op.operationId, op.fields]));
    return c.json(await options.observability.fieldCoverage({
      tenantId: input.tenantId, vertical: installed.vertical, scopeId: input.scopeId, services, declared,
      versionId: input.versionId, hours: input.hours,
      ...(input.since ? { since: input.since, until: input.until } : {}),
    }));
  });

  // #1746: the per-request record, read at the tenant grain. The three routes take ONE
  // query — tenant, window, facet filters (`tenant-request-query.ts`) — so the histogram,
  // the facet counts and the list beside them always describe the same set of requests.
  // Each 501s when the reader cannot aggregate, never answers an empty set that would read
  // as "no traffic".
  const requestQueryOf = (c: Context): QueryReader => ({
    one: (k) => c.req.query(k),
    all: (k) => c.req.queries(k) ?? [],
  });
  const requestTenantOf = (c: Context): string => {
    const tenantId = confinedTenant(c.get('principal')) ?? c.req.query('tenantId');
    if (!tenantId) throw new ControlPlaneError(400, 'tenantId is required');
    return tenantId;
  };

  /**
   * #1877: the script families a tenant's app — or, with no scope named, its apps — run
   * as (`scriptFamiliesOfScopes`). Every tenant log read is scoped to these: a query then
   * reads one vertical's scripts instead of the whole account's, and a line counts only if
   * one of them wrote it. From the directory, never the caller, and within the tenant: a
   * scope id that is not this tenant's resolves no family, and a read over none answers
   * nothing. `listScopes`, not `getScopeRecord`: a dashboard read must not write an access
   * row per page view.
   */
  const appServices = async (
    admin: HostAdmin, actor: PlatformActorId,
    tenantId: string,
    scopeId?: string,
    vertical?: string,
  ): Promise<string[]> =>
    scriptFamiliesOfScopes(await admin.listScopes(actor, { tenantId: tenantIdSchema.parse(tenantId) }), { scopeId, vertical });

  app.get('/observability/tenant-request-volume', async (c) => {
    if (!options.observability?.tenantRequestVolume) {
      return refuseStatus(c, 501, 'request aggregation is not configured on this control plane');
    }
    const scope = parseTenantRequestQuery(requestTenantOf(c), requestQueryOf(c));
    refuseSearchOnCounts(scope);
    // A bucket COUNT: zooming in keeps it and narrows the window, so the bucket shrinks.
    // 90 is the design's histogram; the bounds keep a chart drawable and a query cheap.
    const buckets = z.coerce.number().int().min(10).max(240).default(90).parse(c.req.query('buckets'));
    const services = await appServices(c.var.admin, c.get('actor'), scope.tenantId, scope.scopeId, scope.vertical);
    return c.json(await options.observability.tenantRequestVolume({ ...scope, services, buckets }));
  });

  app.get('/observability/tenant-request-facets', async (c) => {
    if (!options.observability?.tenantRequestFacets) {
      return refuseStatus(c, 501, 'request aggregation is not configured on this control plane');
    }
    const scope = parseTenantRequestQuery(requestTenantOf(c), requestQueryOf(c));
    refuseSearchOnCounts(scope);
    // `facet` repeats; absent means every facet. Each one is a backend query, so a panel
    // that shows three asks for three.
    const asked = (c.req.queries('facet') ?? []).filter((k) => k.length > 0);
    const keys = asked.length === 0 ? undefined : z.array(z.enum(REQUEST_FACET_KEYS)).parse([...new Set(asked)]);
    const services = await appServices(c.var.admin, c.get('actor'), scope.tenantId, scope.scopeId, scope.vertical);
    return c.json(await options.observability.tenantRequestFacets({ ...scope, services, ...(keys ? { keys } : {}) }));
  });

  // #1747: the tenant's `ctx.log` lines grouped by the template they were written from.
  app.get('/observability/tenant-log-patterns', async (c) => {
    if (!options.observability?.tenantLogPatterns) {
      return refuseStatus(c, 501, 'log patterns are not configured on this control plane');
    }
    const scope = parseTenantWindowQuery(requestTenantOf(c), requestQueryOf(c));
    const narrow = z
      .object({
        // Each pattern's mini histogram. Few buckets: it is drawn 180px wide.
        buckets: z.coerce.number().int().min(10).max(120).default(30),
        level: z.array(z.enum(['debug', 'info', 'warn', 'error'])).max(4),
        operation: z.array(z.string().min(1).max(200)).max(20),
      })
      .parse({
        buckets: c.req.query('buckets'),
        level: [...new Set((c.req.queries('level') ?? []).filter((v) => v.length > 0))],
        operation: [...new Set((c.req.queries('operation') ?? []).filter((v) => v.length > 0))],
      });
    return c.json(
      await options.observability.tenantLogPatterns({
        tenantId: scope.tenantId,
        ...(scope.scopeId ? { scopeId: scope.scopeId } : {}),
        from: scope.from,
        to: scope.to,
        buckets: narrow.buckets,
        ...(narrow.level.length ? { level: narrow.level } : {}),
        ...(narrow.operation.length ? { operation: narrow.operation } : {}),
        services: await appServices(c.var.admin, c.get('actor'), scope.tenantId, scope.scopeId, scope.vertical),
      }),
    );
  });

  // #2762: the Lines histogram and facets — a tenant's request lines and `ctx.log` lines, counted
  // from the same cubes. Lines with no tenant of their own (`console.log`) are listed, never counted.
  app.get('/observability/tenant-log-volume', async (c) => {
    if (!options.observability?.tenantLogVolume) {
      return refuseStatus(c, 501, 'line aggregation is not configured on this control plane');
    }
    const scope = parseTenantLineQuery(requestTenantOf(c), requestQueryOf(c));
    const buckets = z.coerce.number().int().min(10).max(240).default(90).parse(c.req.query('buckets'));
    const services = await appServices(c.var.admin, c.get('actor'), scope.tenantId, scope.scopeId, scope.vertical);
    return c.json(await options.observability.tenantLogVolume({ ...scope, services, buckets }));
  });

  app.get('/observability/tenant-log-facets', async (c) => {
    if (!options.observability?.tenantLogFacets) {
      return refuseStatus(c, 501, 'line aggregation is not configured on this control plane');
    }
    const scope = parseTenantLineQuery(requestTenantOf(c), requestQueryOf(c));
    const services = await appServices(c.var.admin, c.get('actor'), scope.tenantId, scope.scopeId, scope.vertical);
    return c.json(await options.observability.tenantLogFacets({ ...scope, services }));
  });

  app.get('/observability/tenant-requests', async (c) => {
    if (!options.observability?.tenantRequests) {
      return refuseStatus(c, 501, 'request aggregation is not configured on this control plane');
    }
    const scope = parseTenantRequestQuery(requestTenantOf(c), requestQueryOf(c));
    const limit = z.coerce.number().int().min(1).max(200).default(50).parse(c.req.query('limit'));
    const services = await appServices(c.var.admin, c.get('actor'), scope.tenantId, scope.scopeId, scope.vertical);
    return c.json(await options.observability.tenantRequests({ ...scope, services, limit }));
  });

  /**
   * Observed-vs-declared outbound egress for a vertical's deployed versions (#859, D-46).
   *
   * The declaration (`substrat.outbound`) says what a vertical MAY call; this says what it
   * DID call, and the interesting part is the difference. Scoped to a vertical rather than
   * to bare script names because that is the unit the admit checkpoint works in — and
   * because `VerticalVersion` already carries both halves of the join, `deploymentRef` and
   * `outbound`, so no second lookup is needed to learn what a script was allowed to reach.
   *
   * Two directions, meaning opposite things:
   *
   * - **undeclared** — reached a host the declaration does not cover. Either drift, or
   *   DO-originated egress the egress worker never saw and so never refused (#858 proved
   *   that traffic is visible here and nowhere else).
   * - **unused** — declared but never observed. NOT a fault, and deliberately not worded as
   *   one: a quiet window proves nothing, which is why this is reported and never acted on.
   *
   * A version pushed before #303 declares nothing (`outbound: null`). Its hosts are marked
   * `unenforced` rather than `undeclared` — the egress worker lets them through by design,
   * and rendering them as violations would blame a vertical for the platform's own tail.
   *
   * The comparison uses `matchesOutboundHost`, the same function the egress worker enforces
   * with, so "allowed" cannot mean one thing here and another at the seam.
   *
   * STAFF-ONLY, like the other observability reads (absent from BUILDER_ROUTES).
   */
  app.get('/verticals/:slug/egress', async (c) => {
    if (!options.observability?.observedEgress) {
      return refuseStatus(c, 501, 'observed egress is not available on this control plane');
    }
    const slug = await resolveVerticalId(c, c.req.param('slug'));
    const { hours, limit } = z
      .object({
        hours: z.coerce.number().int().min(1).max(72).default(24),
        limit: z.coerce.number().int().min(1).max(1000).default(500),
      })
      .parse({ hours: c.req.query('hours'), limit: c.req.query('limit') });

    // Deployed versions only: a version with no `deploymentRef` has never run, so there is
    // nothing it could have been observed reaching.
    const versions = (await c.var.admin.listVersions(c.get('actor'), slug)).filter(
      (v) => v.deploymentRef,
    );
    // #3358: the serving script first. Since #286 it is what production serves (each version's
    // own script runs its previews), and it was missing from this report, so a production call
    // was never compared with anything. What it may reach is what its serving version declared.
    const vertical = await verticalOf(c.var.admin, c.get('actor'), slug);
    const servingVersion = vertical?.servingVersionId ? versions.find((v) => v.id === vertical.servingVersionId) : undefined;
    const scripts = [
      ...(vertical?.servingRef
        ? [{ service: vertical.servingRef, kind: 'serving' as const, versionId: vertical.servingVersionId ?? null, version: servingVersion?.version ?? null, declared: servingVersion?.outbound ?? null }]
        : []),
      ...versions
        .filter((v) => v.deploymentRef !== vertical?.servingRef)
        .map((v) => ({ service: v.deploymentRef!, kind: 'preview' as const, versionId: v.id, version: v.version, declared: v.outbound ?? null })),
    ];
    // Cap the fan-out — each service is another backend query. Truncating the SERVICE list
    // is exactly the silent-drop #859 calls a defect, so it is reported, not swallowed.
    const MAX_SERVICES = 20;
    const considered = scripts.slice(0, MAX_SERVICES);
    const servicesTruncated = scripts.length > MAX_SERVICES;

    const declaredByService = new Map<string, string[] | null>();
    for (const v of considered) declaredByService.set(v.service, v.declared);

    const report = await options.observability.observedEgress({
      services: considered.map((v) => v.service),
      hours,
      limit,
    });

    const rows = report.rows.map((row) => {
      const declared = declaredByService.get(row.service) ?? null;
      return {
        ...row,
        declared,
        // `null` declared ⇒ unenforced, so nothing is "undeclared" in the policy sense.
        // Keeping the two states apart stops a pre-#303 push from rendering as a breach.
        undeclared: declared === null ? false : !matchesOutboundHost(row.host, declared),
        unenforced: declared === null,
      };
    });

    const unobserved = new Set(report.unobserved);
    const byService = considered.map((v) => {
      const observed = report.rows.filter((r) => r.service === v.service).map((r) => r.host);
      return {
        service: v.service,
        kind: v.kind,
        versionId: v.versionId,
        version: v.version,
        declared: v.declared,
        // #3358: no span of any kind in the window, so nothing it called could have been seen.
        // `unused` below then says nothing either, and a reader must show "not observed".
        spansRecorded: !unobserved.has(v.service),
        unused: unobserved.has(v.service) ? [] : (v.declared?.filter((d) => !observed.some((h) => matchesOutboundHost(h, [d]))) ?? []),
      };
    });

    return c.json({
      rows,
      byService,
      // Carried through verbatim, never smoothed. A truncated or unknown-coverage read
      // rendered as a clean result is the failure mode #859 names as a defect, so every
      // way this answer can be partial travels with it.
      truncated: report.truncated || servicesTruncated,
      servicesTruncated,
      versionsConsidered: considered.filter((v) => v.kind === 'preview').length,
      versionsTotal: versions.length,
      samplingRate: report.samplingRate,
      // #3358: the scripts with no span at all in the window. When it names every script considered,
      // the report observed nothing, and an empty `rows` is not a clean bill of health.
      unobserved: considered.filter((v) => unobserved.has(v.service)).map((v) => v.service),
      hours,
    });
  });

  // -- push tokens (push-token.ts) -------------------------------------------
  // Mint a tenant-scoped CI credential. STAFF-ONLY by the builder allowlist (not in
  // BUILDER_ROUTES): the dashboard mints over its service token during git-import
  // setup; a builder session cannot mint (their own session already authenticates
  // them, and a self-serve mint surface deserves its own decision, not a side door).
  // The token authenticates as a BUILDER for the named tenant — everything a builder
  // can NOT do (prod promote, admit, other tenants' slugs) holds for it identically.
  app.post('/push-tokens', async (c) => {
    if (!options.pushTokenSecret) {
      return refuseStatus(c, 501, 'push tokens are not configured on this control plane');
    }
    const { tenantId } = z.object({ tenantId: tenantIdSchema }).parse(await c.req.json());
    const tenant = await c.var.admin.getTenant(c.get('actor'), tenantId);
    if (!tenant) return refuse(c, 'not_found', `unknown tenant: ${tenantId}`);
    const token = await mintPushToken(options.pushTokenSecret, {
      actor: await pushActorFor(tenantId),
      tenantId,
      tenantSlug: tenant.slug,
    });
    return c.json({ token, tenantSlug: tenant.slug }, 201);
  });

  // -- tenant tokens (tenant-token.ts, #977) ---------------------------------
  // Mint the dashboard's tenant-scoped service credential. STAFF-ONLY, and this is
  // the load-bearing part of the whole design: it is on NEITHER allowlist, so a
  // tenant token can never mint another — not for a different tenant, not even for
  // its own. The power to mint one for any tenant stays with the platform service
  // credential, which is what a multi-tenant dashboard must hold and which is now the
  // ONLY fleet-wide thing it does. Everything else it does is spent per tenant.
  app.post('/tenant-tokens', async (c) => {
    if (!options.tenantTokenSecret) {
      return refuseStatus(c, 501, 'tenant tokens are not configured on this control plane');
    }
    const { tenantId, principal, impersonation, issuerConfig } = z
      .object({
        tenantId: tenantIdSchema,
        // #977: the signed-in person the token will act for — attribution on every admin
        // row it writes, never reach. Optional: a token for background work names nobody.
        principal: principalIdSchema.optional(),
        // K-42: the staff member acting as `principal`. Meaningless without the person.
        impersonation: impersonationStamp.optional(),
        // #3177: may deliver the issuer-only config keys. Only the dashboard asks for it.
        issuerConfig: z.boolean().optional(),
      })
      .refine((b) => !b.impersonation || b.principal, { message: 'impersonation names no principal' })
      .parse(await c.req.json());
    // Unlike the push-token mint, this does NOT require the tenant to exist: a token
    // for a tenant with no directory row reaches nothing except creating that row
    // (`POST /tenants`, body-pinned to the same id), which is the sign-up bootstrap.
    // See the mint's docblock in tenant-token.ts.
    const token = await mintTenantToken(options.tenantTokenSecret, { tenantId, principal, impersonation, issuerConfig });
    return c.json({ token }, 201);
  });

  // -- the hostname map (§4.7, K-26) -----------------------------------------
  // Staff actions, PLUS a tenant-narrowed builder view (multi-surface exposure —
  // binding an EKA-style second surface is self-serve for the scope's own tenant).
  // `resolveHostname` deliberately does NOT land here: it is the router's per-request
  // machine path, unaudited by design (K-24), and putting it on the audited staff
  // surface would either flood the log or quietly create an unaudited route on a
  // surface whose whole claim is that it is audited. The router reads the directory
  // directly; it does not come through here.

  // A builder's view of one hostname: the row when it belongs to their tenant,
  // undefined otherwise — a foreign hostname must read as nonexistent, never as 403
  // (which would confirm the name is taken by someone).
  const tenantHostname = async (c: Context<{ Variables: Vars }>, name: string) => {
    const p = c.get('principal');
    const pin = confinedTenant(p);
    const filter = pin ? { tenantId: pin } : {};
    return (await c.var.admin.listHostnames(c.get('actor'), filter)).find(
      (h) => h.hostname === name.toLowerCase(),
    );
  };

  app.get('/hostnames', async (c) => {
    const p = c.get('principal');
    const filter = listHostnamesQuery.parse({
      tenantId: c.req.query('tenantId'),
      scopeId: c.req.query('scopeId'),
    });
    // A CONFINED principal's list is ALWAYS its own tenant's — the query may narrow
    // further (scopeId) but never widen; a foreign tenantId in the query loses
    // silently. `confinedTenant`, not a kind check: the dashboard's tenant token is
    // confined too (#977), and reading this as "builders only" is what left it
    // paging the whole fleet's bindings.
    const hostnamePin = confinedTenant(p);
    if (hostnamePin) filter.tenantId = hostnamePin;
    const page = pageParams(c);
    const entries = await c.var.admin.listHostnames(c.get('actor'), { ...filter, ...page });
    return c.json(pageOf(entries, page.limit, (h) => h.hostname));
  });

  // Which base domains ride the platform wildcard cert (go straight to `active`);
  // everything else is a custom domain that walks Cloudflare-for-SaaS issuance (§4.7).
  const platformBaseDomains = options.platformBaseDomains ?? [];
  const custom = (hostname: string) => isCustomHostname(hostname, platformBaseDomains);

  /**
   * Drive a freshly-bound (or re-checked) hostname through issuance (§4.7):
   *
   *   - a PLATFORM mint rides the wildcard cert → flip straight to `active`;
   *   - a CUSTOM domain, when a provisioner is configured → `create` (on first bind) or
   *     `check` (a re-verify), persisting status + DNS records + the CF id;
   *   - a custom domain with NO provisioner (self-host/dev) → left `pending`.
   *
   * Failures are swallowed to a `failed`/`pending` note rather than thrown: a bind that
   * recorded the row must still return 201, and the reconcile sweep retries.
   */
  const runIssuance = async (
    admin: HostAdmin,
    actor: PlatformActorId,
    row: Awaited<ReturnType<typeof host.admin.listHostnames>>[number],
  ): Promise<void> => {
    if (!custom(row.hostname)) {
      // Platform mint: rides *.<base> — no per-hostname CF object, immediately servable.
      // A mint carrying issuance relics (a CF id, publish-these-records rows) was born
      // under a deployment whose PLATFORM_BASE_DOMAINS was unset and walked custom
      // issuance by mistake (#423) — heal it: clear the relics so no surface ever again
      // tells the user to publish DNS on the platform's own zone, and release the CF
      // object (best-effort, like the unbind route — a leak is a nuisance, not a hazard).
      if (row.customHostnameId || row.validationRecords.length > 0) {
        if (row.customHostnameId && options.provisionHostname) {
          await options.provisionHostname.remove(row.customHostnameId).catch(() => {});
        }
        await admin.setHostnameIssuance(actor, row.hostname, {
          status: 'active',
          note: null,
          customHostnameId: null,
          validationRecords: [],
        });
      } else if (row.status !== 'active') {
        await admin.setHostnameStatus(actor, row.hostname, 'active');
      }
      return;
    }
    if (!options.provisionHostname) return; // no CF-for-SaaS zone here; stays pending
    let after: HostnameBinding;
    try {
      const issuance = row.customHostnameId
        ? await options.provisionHostname.check(row.customHostnameId)
        : await options.provisionHostname.create(row.hostname);
      await admin.setHostnameIssuance(actor, row.hostname, {
        status: issuance.status,
        note: issuance.note,
        // Only write the id on create; a re-check leaves it untouched (undefined).
        customHostnameId: row.customHostnameId ? undefined : issuance.customHostnameId,
        validationRecords: issuance.records,
      });
      after = { ...row, status: issuance.status, customHostnameId: row.customHostnameId ?? issuance.customHostnameId };
    } catch (err) {
      // Record the failure as a note but keep the row — the sweep re-attempts. Never
      // turn a transient CF error into a lost binding.
      await admin.setHostnameIssuance(actor, row.hostname, {
        status: 'failed',
        note: err instanceof Error ? err.message : String(err),
        validationRecords: row.validationRecords,
      });
      after = { ...row, status: 'failed' };
    }
    // K-69 (#3540): the request is the event that makes the next step due, on the tenant's alarm.
    if (options.onHostnameIssuanceOwed && hostnameIssuanceStep(after, custom) !== null) {
      await options.onHostnameIssuanceOwed(after).catch((err: unknown) => {
        console.error('hostname issuance: could not make the next step due', { hostname: row.hostname, err });
      });
    }
  };

  const hostnameRow = async (c: Context<{ Variables: Vars }>, name: string) =>
    (await c.var.admin.listHostnames(c.get('actor'), {})).find((h) => h.hostname === name.toLowerCase());

  app.post('/hostnames', async (c) => {
    const p = c.get('principal');
    const input = bindHostnameBody.parse(await c.req.json());
    const bindPin = confinedTenant(p);
    if (bindPin) {
      // The body names the tenant the binding lands under; a confined principal may
      // only name its own (the adapter then verifies the scope belongs to it, K-3).
      if (input.tenantId !== bindPin) return refuse(c, 'forbidden', 'forbidden');
    }
    if (p.kind === 'builder') {
      // The region column is an EU-residency claim (K-30) — never builder-suppliable.
      // Left as a BUILDER rule rather than a confinement one: the dashboard binds the
      // platform's own hostnames for a tenant and has always been able to say where
      // the binding sits, so widening this to #977's credential would be a behaviour
      // change wearing a security fix's clothes.
      if (input.region !== null) {
        return refuse(c, 'forbidden', 'region is derived from the scope, not chosen on a binding');
      }
    }
    // Registrable-suffix guard (#305, D-35): a custom domain must be a real registrable
    // name, never a bare public suffix whose cookie would span tenants. Platform mints
    // skip it — they are the platform's own registrable domain by construction.
    if (custom(input.hostname)) {
      const bad = validateBindableHostname(input.hostname);
      if (bad) return refuseStatus(c, 422, bad);
    }
    await c.var.admin.bindHostname(c.get('actor'), input);
    const bound = (await c.var.admin.listHostnames(c.get('actor'), { scopeId: input.scopeId })).find(
      (h) => h.hostname === input.hostname,
    );
    if (bound) await runIssuance(c.var.admin, c.get('actor'), bound);
    // Re-read so the response carries the post-issuance status + DNS records the caller
    // (dashboard / CLI) renders — a custom bind comes back `verifying` with records.
    const out = (await c.var.admin.listHostnames(c.get('actor'), { scopeId: input.scopeId })).find(
      (h) => h.hostname === input.hostname,
    );
    // An install's platform hostname binds active here, which is what makes this the
    // install-time trigger for an Auth Server's relay client (#1544).
    await relayAfterActivation(c, undefined, out);
    return c.json(out ?? bound, 201);
  });

  // -- platform-provided social sign-in (#1544) --------------------------------
  // Staff only: on neither BUILDER_ROUTES nor TENANT_ROUTES, so both default-deny them. The
  // automatic trigger is a hostname becoming active (`relayAfterActivation`); these are the
  // levers for everything else — one install, or every Auth Server install after the relay
  // gained or lost a provider.
  app.post('/tenants/:tenantId/scopes/:scopeId/social-relay', async (c) => {
    if (!options.socialRelay) return refuseStatus(c, 501, 'no social relay is configured on this control plane');
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    return c.json(await reconcileRelayFor(c, tenantId, scopeId));
  });

  app.post('/social-relay/reconcile', async (c) => {
    if (!options.socialRelay) return refuseStatus(c, 501, 'no social relay is configured on this control plane');
    const results: ({ tenantId: string; scopeId: string } & (SocialRelayOutcome | { status: 'failed'; reason: string }))[] = [];
    for (const vertical of SOCIAL_RELAY_VERTICALS) {
      const scopes = await c.var.admin.listScopes(c.get('actor'), { vertical, status: ['active'] });
      // One install at a time: each is a relay call and a delivery, and a fleet in parallel
      // would be a burst at the relay's single Durable Object for no gain.
      for (const scope of scopes) {
        try {
          results.push({ tenantId: scope.tenantId, scopeId: scope.id, ...(await reconcileRelayFor(c, scope.tenantId, scope.id)) });
        } catch (e) {
          results.push({
            tenantId: scope.tenantId,
            scopeId: scope.id,
            status: 'failed',
            reason: e instanceof Error ? e.message : String(e),
          });
        }
      }
    }
    return c.json({
      delivered: results.filter((r) => r.status === 'delivered').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      failed: results.filter((r) => r.status === 'failed').length,
      results,
    });
  });

  // Re-poll a custom hostname's issuance ("check again" in the dashboard). Tenant-narrowed
  // like the other hostname routes; a platform mint or an already-active row is a no-op
  // re-affirm. Idempotent and safe to hammer — it just reflects Cloudflare's current state.
  app.post('/hostnames/:hostname/verify', async (c) => {
    const name = c.req.param('hostname');
    if (confinedTenant(c.get('principal')) !== null && !(await tenantHostname(c, name))) {
      return refuse(c, 'not_found', `unknown hostname: ${name.toLowerCase()}`);
    }
    const row = await hostnameRow(c, name);
    if (!row) return refuse(c, 'not_found', `unknown hostname: ${name.toLowerCase()}`);
    await runIssuance(c.var.admin, c.get('actor'), row);
    const after = await hostnameRow(c, name);
    await relayAfterActivation(c, row, after);
    return c.json(after);
  });

  app.patch('/hostnames/:hostname/status', async (c) => {
    const { status, note } = setHostnameStatusBody.parse(await c.req.json());
    // Not path-parsed through the schema: a hostname is the path segment here, and
    // `setHostnameStatus` normalizes and 404s an unknown one below the seam.
    const name = c.req.param('hostname');
    if (confinedTenant(c.get('principal')) !== null && !(await tenantHostname(c, name))) {
      return refuse(c, 'not_found', `unknown hostname: ${name.toLowerCase()}`);
    }
    const before = await hostnameRow(c, name);
    await c.var.admin.setHostnameStatus(c.get('actor'), name, status, note);
    const row = (await c.var.admin.listHostnames(c.get('actor'), {})).find(
      (h) => h.hostname === name.toLowerCase(),
    );
    // K-69 (#3540): a write that leaves a platform mint off `active` is the event that makes its heal
    // due, on the tenant's alarm.
    if (row && options.onPlatformHostnameHealOwed && platformHostnameHealOwed(row, custom)) {
      await options.onPlatformHostnameHealOwed(row).catch((err: unknown) => {
        console.error('platform hostname heal: could not make it due', { hostname: row.hostname, err });
      });
    }
    await relayAfterActivation(c, before, row);
    return c.json(row);
  });

  // Unbind (hard-delete) a hostname row — what the orphan cleanup uses on rows
  // whose scope is archived or gone, and what an operator uses to retire a surface
  // URL. Audited below the seam, idempotent for staff: an unknown hostname deletes
  // nothing and still 200s. For a builder a hostname outside their tenant is a 404 —
  // idempotency yields to existence hiding at the tenant boundary.
  app.delete('/hostnames/:hostname', async (c) => {
    const name = c.req.param('hostname');
    if (confinedTenant(c.get('principal')) !== null && !(await tenantHostname(c, name))) {
      return refuse(c, 'not_found', `unknown hostname: ${name.toLowerCase()}`);
    }
    // Release the Cloudflare custom hostname before dropping the row, or the CF object
    // leaks (billable, and it would block a future rebind of the same name). Best-effort:
    // a CF failure must not strand the unbind — the row still goes, and a leaked CF
    // hostname is a cleanup nuisance, not a routing hazard. `remove` already tolerates 404.
    const row = await hostnameRow(c, name);
    if (row?.customHostnameId && options.provisionHostname) {
      await options.provisionHostname.remove(row.customHostnameId).catch(() => {});
    }
    await c.var.admin.unbindHostname(c.get('actor'), name);
    return c.json({ deleted: name.toLowerCase() });
  });

  // -- per-PR previews (preview-and-snapshots.md §2/§9) ----------------------
  // The "run a NEW version against a fork of prod" slice: unlike orchestratedSnapshot
  // (fork bound to the SOURCE's version — same deployment, bytes never move), a preview
  // binds the fork to the PR's version, whose bundle is a DIFFERENT dispatch script. So
  // the dump must cross deployments — export from where the prod data lives today, import
  // into the PR version's deployment — the one genuinely byte-moving path (§9), gated
  // below exactly as the governed pull is: `global`-only + the canonical audited export.

  /** The preview scope's deterministic slug — how a `(vertical, tag)` is looked up + reaped.
   *  Derived from the vertical's BARE label, never the qualified `<tenant>/<label>` registry
   *  id `resolveVerticalId` hands the routes: a scope slug is a DNS label (`slugSchema`), so a
   *  `/` in it fails `provisionScope`'s parse (#498). Slugs are unique per tenant, and the
   *  label is unique within a tenant, so dropping the prefix stays collision-free. Both
   *  create (provision + reuse-match) and delete (reap-match) run through here, so they agree. */
  const previewSlug = previewScopeSlug; // the kernel's one rule, which an environment finds its preview by too (D-83)

  /** How long a `provisioning` preview row is presumed to belong to a create still running
   *  (#1920). A create lives only as long as the request that carries it, and the CLI's
   *  `fetch` gives up on a response after five minutes (undici's headers timeout) and never
   *  retries a dropped create; the in-request retries add seconds. Fifteen minutes is three
   *  times that. A create that fails in its own frame does not wait this out: it expires its
   *  row on the way out (see `orchestratedPreview`), so this bound only covers a frame that
   *  died without a chance to say so. */
  const PREVIEW_CREATE_BOUND_MS = 15 * 60_000;

  /** When a `provisioning` preview row's create counts as OVER, so the row may be reaped: at
   *  once if its own frame expired it on failure, else `createdAt` plus the bound. `createdAt`
   *  always ages: both hosts parse a listed row through `scopeSchema`, whose `instant` refuses
   *  a value that does not. */
  const previewReclaimAt = (row: Scope, now: number): number => {
    if (row.expiresAt !== null && Date.parse(row.expiresAt) <= now) return now;
    return Date.parse(row.createdAt) + PREVIEW_CREATE_BOUND_MS;
  };

  /** Reap one preview: wipe the DO in its own deployment, then drop the directory row and
   *  its hostnames. Storage-before-row, the same ordering the DELETE route uses — a crash
   *  between the two converges on retry. Shared by that route and by the create path, which
   *  reaps a HALF-BUILT leftover before re-forking (see `orchestratedPreview`). */
  /** Answers whether some of the preview's storage was stranded (and recorded as such). */
  const reapPreview = async (
    c: ReqCtx,
    preview: Scope,
  ): Promise<{ storageStranded: boolean }> => {
    const actor = c.get('actor');
    const dispatch = options.resolveVerticalRef;
    // #2285: every refusal that can be decided up front comes before anything is destroyed, so a
    // refused reap (a copy move in flight, a copy nothing can reach, stores that cannot be named)
    // leaves the preview routed, signing in, and whole.
    if (dispatch) await claimScopeScriptReap({ admin: c.var.admin, actor }, preview.tenantId, preview.id);
    else await assertNoUnreachableScopeCopies(c.var.admin, actor, preview.tenantId, preview.id);
    const fenceStores = await platformStoresFence(c, preview);
    // A preview is still routed until its row goes: unroute before the wipe.
    await unrouteScope(c.var.admin, actor, preview);
    // A fork's own sign-in clients and MCP registration go once nothing routes to it, and before
    // the row (#1704): an unroute that fails leaves the preview signing in, and a failure here
    // leaves the preview in place (archived first, so no push still running wires it again), so
    // the retry a PR-close job makes still finds it — after the row is gone, nothing would name
    // those clients again. A clean room never had one.
    await retireClientsOfReapedScope(previewAuthDeps(c), preview);
    await fenceStores();
    let storageStranded = false;
    if (dispatch) {
      ({ storageStranded } = await drainScopeScriptCopies({ admin: c.var.admin, actor, resolveRef: dispatch }, preview.tenantId, preview.id));
    } else {
      const vertical = await verticalForScope(c, preview);
      if (vertical) await vertical.deleteScope({ tenantId: preview.tenantId, scopeId: preview.id });
    }
    // Co-located hosts have no script ref; their storage is wiped by deleteSnapshot.
    await c.var.host.deleteSnapshot(actor, preview.tenantId, preview.id);
    return { storageStranded };
  };

  /** The preview-login seam (#1704, `preview-auth.ts`): the directory, and each issuer's deployment. */
  const previewAuthDeps = (c: ReqCtx): PreviewAuthDeps => ({
    admin: c.var.admin,
    actor: c.get('actor'),
    issuerClient: (scope) => verticalForScope(c, scope),
    retry: retryTransient,
  });

  /** Given a base hostname `<label>.<domain>`, mint (or find) the preview's `--<tag>`
   *  hostname `<label>--<tag>.<domain>` bound to `previewId`. Non-canonical, so it never
   *  demotes the prod surface. Shared by the fork and clean-room paths. */
  const bindPreviewHostname = async (
    admin: HostAdmin,
    actor: PlatformActorId,
    baseHostname: string,
    tenantId: TenantId,
    previewId: ScopeId,
    tag: string,
    surface: string,
  ): Promise<string> => {
    const parsed = parseHostname(baseHostname);
    if (!parsed) throw new ControlPlaneError(400, `'${baseHostname}' is not a hostname a preview can be minted beside`);
    const hostname = withLabel(parsed, `${parsed.label}${RESERVED_LABEL_SEPARATOR}${tag}`);
    const existing = (await admin.listHostnames(actor, { scopeId: previewId })).find(
      (h) => h.hostname === hostname,
    );
    if (!existing) {
      await admin.bindHostname(actor, {
        hostname,
        tenantId,
        scopeId: previewId,
        surface,
        region: null,
        canonical: false,
      });
    }
    const bound = (await admin.listHostnames(actor, { scopeId: previewId })).find(
      (h) => h.hostname === hostname,
    );
    if (bound) await runIssuance(admin, actor, bound); // platform mint rides the wildcard cert → active
    return hostname;
  };

  /** The base hostname a preview's `--<tag>` URL is derived from. A FORK inherits the
   *  source scope's canonical URL; a clean-room preview (no source, #509 ask (b)) has none,
   *  so it is built from the platform tenant-app convention `<vertical>-<tenant>.<base>` —
   *  the same scheme provisioning mints (`callout-sesamy.global.substrat.run`). */
  const previewBaseHostname = async (
    admin: HostAdmin, actor: PlatformActorId,
    source: Scope | null,
    tenantId: TenantId,
    slug: string,
    surface: string,
  ): Promise<string> => {
    if (source) {
      const own = await admin.listHostnames(actor, { scopeId: source.id });
      const src =
        own.find((h) => h.canonical && h.surface === surface) ??
        own.find((h) => h.canonical) ??
        own[0];
      if (!src || !src.hostname.includes('.')) {
        throw new ControlPlaneError(
          409,
          `source scope ${source.id} has no platform hostname to derive a preview URL from`,
        );
      }
      return src.hostname;
    }
    if (platformBaseDomains.length === 0) {
      throw new ControlPlaneError(
        409,
        `no platform base domain configured — a clean-room preview has no source URL to derive from`,
      );
    }
    // Mint under `<label>.<jurisdiction>.<baseDomain>`, exactly as provisioning does
    // (provision.ts `bindDefaultHostname` → `acme.global.substrat.run`). A clean-room
    // preview scope is provisioned `global` by construction (see the caller), and the
    // wildcard DNS/cert lives on `*.global.substrat.run` — NOT the certless apex
    // `*.substrat.run`. `platformBaseDomains` lists every platform suffix for custom-hostname
    // detection (`substrat.run`, `global.substrat.run`, …); the registrable base is the
    // shortest, the one all jurisdiction domains are subdomains of. Taking `[0]` grabbed the
    // bare apex and stranded clean-room previews on a hostname that never resolves.
    const baseDomain = [...platformBaseDomains].sort((a, b) => a.length - b.length)[0]!;
    const jurisdiction = 'global';
    const tenant = await admin.getTenant(actor, tenantId);
    const handle = tenant?.slug ?? tenantId;
    return `${slug.split('/').at(-1)}-${handle}.${jurisdiction}.${baseDomain}`;
  };

  /** #3232: a sample asked of a scope this control plane holds itself, whose host copies only whole. */
  const sampleNeedsVertical = (scopeId: ScopeId): ControlPlaneError =>
    new ControlPlaneError(409, `scope ${scopeId} is held by the control plane's own host, which copies a scope only whole (#3232). Nothing was copied.`);

  /**
   * #3232: what a fresh fork copies, decided before it copies anything. With `maxRows`, the copy is
   * estimated at its source first (rows, per table): at or under the cap it copies as asked, over it
   * it copies `sampleOverCap` instead when that sample fits, and is otherwise refused (413) with the
   * estimate, the cap and the largest tables in the refusal. A source that cannot estimate (a
   * deployment that predates it) is copied as asked, ungated, and the note says so: the size gate
   * (`COPY_MAX_BYTES`) treats an unknown size the same way.
   */
  const forkCopyPlan = async (
    c: ReqCtx,
    source: Scope,
    opts: { sample?: number; maxRows?: number; sampleOverCap?: number },
  ): Promise<{ sample?: number; note: string | null }> => {
    const sampleNote = (rows: number, estimate?: number) =>
      `Data: a sample of production, the newest ${rows} rows of each table and what they reference` +
      `${estimate === undefined ? '' : ` (about ${estimate} rows)`}, not a whole copy.`;
    if (opts.maxRows === undefined) return opts.sample === undefined ? { note: null } : { sample: opts.sample, note: sampleNote(opts.sample) };
    const cap = opts.maxRows;
    const client = await verticalForScope(c, source);
    const estimate = (sample: number | undefined) =>
      client ? retryTransient(() => client.estimateScopeCopy(source.id, sample === undefined ? {} : { sample })) : Promise.resolve('predates' as const);
    const asked = opts.sample;
    const first = await estimate(asked);
    if (first === 'predates') {
      return {
        ...(asked === undefined ? {} : { sample: asked }),
        note: `Data: the copy could not be estimated (its source predates estimates, #3232), so the --max-rows cap of ${cap} was not applied.`,
      };
    }
    if (first.rows <= cap) {
      return asked === undefined ? { note: `Data: a whole copy of production, about ${first.rows} rows (cap ${cap}).` } : { sample: asked, note: sampleNote(asked, first.rows) };
    }
    const largest = [...first.tables].sort((a, b) => b.rows - a.rows).slice(0, 3).map((t) => `${t.name} ${t.rows}`).join(', ');
    if (asked === undefined && opts.sampleOverCap !== undefined) {
      const fallback = await estimate(opts.sampleOverCap);
      if (fallback !== 'predates' && fallback.rows <= cap) {
        return {
          sample: opts.sampleOverCap,
          note: `${sampleNote(opts.sampleOverCap, fallback.rows)} A whole copy would move about ${first.rows} rows, over the cap of ${cap}.`,
        };
      }
      throw new ControlPlaneError(
        413,
        `a copy of scope ${source.id} would move about ${first.rows} rows, and a sample of ${opts.sampleOverCap} rows per table ` +
          `${fallback === 'predates' ? 'could not be estimated' : `about ${fallback.rows}`}: over the cap of ${cap} rows (--max-rows). ` +
          `Largest tables: ${largest}. Nothing was copied (#3232). Lower --sample-over-cap, or raise --max-rows.`,
      );
    }
    throw new ControlPlaneError(
      413,
      `a ${asked === undefined ? 'copy' : `sample of ${asked} rows per table`} of scope ${source.id} would move about ${first.rows} rows, ` +
        `over the cap of ${cap} rows (--max-rows). Largest tables: ${largest}. Nothing was copied (#3232). ` +
        (asked === undefined ? 'Pass --sample <n> to copy the newest n rows of each table instead, or raise --max-rows.' : 'Pass a smaller --sample, or raise --max-rows.'),
    );
  };

  const orchestratedPreview = async (
    c: ReqCtx,
    tenantId: TenantId,
    slug: string,
    // A FORK copies this scope's data; `null` provisions an empty clean-room scope (#509 (b)).
    source: Scope | null,
    opts: {
      tag: string; versionId: string; ttlHours?: number | null; surface?: string; refresh?: boolean; async?: boolean; poll?: boolean; seed?: boolean;
      sample?: number; maxRows?: number; sampleOverCap?: number;
      /** #3530 step 4: serve the environment `tag` from a script of its own, starting one if it has none. */
      serveInPlace?: boolean;
      /** #3638: what a serve into the environment `tag` acknowledges, in that environment alone. */
      acknowledge?: EnvironmentServeAcknowledgement;
    },
  ): Promise<PreviewCopying | {
    scopeId: ScopeId;
    hostname: string;
    url: string;
    versionId: string;
    reused: boolean;
    /** What happened to the preview's login (#1704) — never a secret. */
    auth: PreviewAuth;
    /** Lines for whoever reads the create's output: what a preview does NOT carry over. */
    notes: string[];
  }> => {
    const actor = c.get('actor');
    const surface = opts.surface ?? 'app';
    // #2450 step 2: where a copy that outlasts this request may run — only for a caller that takes a
    // 202 and calls again, and on a host whose jobs can reach each end by its script.
    const jobs = opts.async && options.resolveVerticalRef ? options.copyJobs : undefined;
    // #2450: a call that continues the copy an earlier call of this push started. It never starts a
    // copy, reaps a row or forks one, so no answer lost or misread on the way back can turn into a
    // copy started over: only a new create (a new push) does that.
    const poll = jobs !== undefined && opts.poll === true;
    /** What a poll is answered when the copy it was waiting on is no longer there. */
    const copyGone = (): ControlPlaneError =>
      new ControlPlaneError(
        409,
        `the copy for preview '${opts.tag}' (version ${opts.versionId}) is no longer running: it failed, a newer push ` +
          `or a refresh replaced it, or the preview was deleted. Nothing was moved; a new create starts the copy over`,
      );
    /**
     * A job's failure, as the route answers it. A refusal keeps the status and sentence the
     * synchronous copy would have answered. A fault the copy met (a 5xx: its deadline, an end it
     * could not reach, a stage it could not keep) is answered 409, naming that status: the call
     * reporting it did not fail, the copy did, earlier. A 502–504 reads to every client as a
     * gateway's, which it retries, though nothing about the copy will change. The fault is recorded
     * here, since its answer is no 5xx for the backstop to see (#559).
     */
    const refuseFailedJob = (job: CopyJobRecord): ControlPlaneError => {
      const error = job.error ?? { status: 409, message: `the copy of scope ${job.spec.scopeId} was cancelled before it finished; nothing was moved` };
      if (error.status < 500) return new ControlPlaneError(error.status, error.message);
      recordCopyFault(c, job, 'copy', error.status, error.message);
      return new ControlPlaneError(409, `the background copy failed with ${error.status}: ${error.message}`);
    };
    // #527 guard: a preview MUST serve the version it just bound. Routing resolves
    // `COALESCE(scope.servingRef, version.deploymentRef)` (control-plane-do `readRoute`),
    // so a preview that still carries an inherited `serving_ref` — or otherwise resolves away
    // from this version's own dispatch script — would answer with OTHER code (the promoted
    // prod build) while we report success. That is worse than a failure: it sends a reviewer
    // to redo correct work. So refuse to return success for a URL that would serve other code.
    const assertServesBoundVersion = async (previewId: ScopeId): Promise<void> => {
      const bound = await c.var.admin.getVersion(actor, opts.versionId, slug);
      // A co-located / embedded vertical has no per-version dispatch script (deploymentRef
      // null) and routes via the static fallback — nothing to compare, so nothing to guard.
      if (!bound?.deploymentRef) return;
      const rec = await c.var.admin.getScopeRecord(actor, tenantId, previewId);
      const effectiveRef = rec?.servingRef ?? bound.deploymentRef;
      if (effectiveRef !== bound.deploymentRef) {
        throw new ControlPlaneError(
          500,
          `preview ${previewId} bound version ${opts.versionId} but would route to '${effectiveRef}' ` +
            `instead of that version's dispatch script '${bound.deploymentRef}' — refusing to report ` +
            `success for a preview URL that would serve other code (#527)`,
        );
      }
    };
    // The GC deadline for this create. `null` (explicit) pins the preview; absent defaults to
    // 72h. Computed once so the reuse and fresh paths agree — and, crucially, so reuse
    // PUSHES THE DEADLINE FORWARD: without this a preview CI re-pushes to would be reaped 72h
    // after its first creation no matter how alive it is (preview-and-snapshots.md §9).
    const expiresAt =
      opts.ttlHours === null ? null : new Date(Date.now() + (opts.ttlHours ?? 72) * 3_600_000).toISOString();
    /**
     * #2450: a preview whose copy a job is running keeps its deadline counted from the latest call,
     * as a finished create's is, so a copy longer than the TTL is not met by the sweep's reap. Each
     * write is audited, so it is written only once the stored deadline has fallen more than
     * `PREVIEW_CREATE_BOUND_MS` behind this call's. Best-effort: the finish writes it again.
     */
    const keepAlive = async (row: Scope, moveId: string): Promise<void> => {
      const due = expiresAt === null
        ? row.expiresAt !== null
        : row.expiresAt === null || Date.parse(row.expiresAt) < Date.parse(expiresAt) - PREVIEW_CREATE_BOUND_MS;
      if (due) await c.var.admin.keepAlivePendingScopeCopy(
        actor, tenantId, row.id, moveId, row.status, row.expiresAt, expiresAt,
      ).catch(() => undefined);
    };
    // Residency (K-7/K-32): forking pins the copy's EXECUTION to the preview deployment.
    // Anything tighter than `global` cannot be honoured until Regional Services, so refuse
    // it here rather than record a residency claim with no mechanism (same gate as export).
    // A clean-room preview has no source data to move, so it is `global` by construction.
    if (source && source.jurisdiction !== 'global') {
      throw new ControlPlaneError(
        422,
        `scope ${source.id} is pinned to '${source.jurisdiction}' — forking it would move its ` +
          `data outside that jurisdiction; refused (K-32, preview-and-snapshots.md §6)`,
      );
    }

    // Idempotent on (tenant, vertical, tag): a PR *synchronize* rebinds the new version
    // onto the SAME preview, unless `refresh` asks for a fresh one. On a hosted vertical
    // every push is its own script, so the rebind first CARRIES the preview's data into
    // the new version's script (#1710). The preview's data then follows it from push to
    // push, and each push's migrations run forward over it (§4's rehearsal case).
    let existing = (await c.var.admin.listScopes(actor, { tenantId, vertical: slug })).find(
      (s) => s.kind === 'preview' && s.slug === previewSlug(slug, opts.tag),
    );
    // #2450 step 2: a fork a job is copying. While it copies, this call answers its progress, and
    // once it is done, this call finishes the preview. A failed job frees the tag with its error, so
    // a new create forks afresh; one a refresh or a newer push replaces is stopped, and its row
    // expired, so the code below reaps it at once.
    const forkJob = existing?.status === 'provisioning' ? await readCopyJob(copyJobId('fork', existing.id)) : null;
    // #2450: where this push stands against another's, on a host that runs copies as jobs.
    const incoming = options.copyJobs ? await c.var.admin.getVersion(actor, opts.versionId, slug) : undefined;
    if (options.copyJobs && !incoming) throw new ControlPlaneError(404, `unknown version ${opts.versionId} for vertical '${slug}'`);
    // Compared only where a job is found, which is only on such a host, where it was read.
    const mine = { versionId: opts.versionId, order: incoming ? versionOrderOf(incoming) : '' };
    // Every call marks its push the newest of this preview's, for as long as a create's request can
    // run, before it acts: an older one meanwhile is refused, whatever the rows and jobs say then. A
    // poll marks too, so the hold runs on past the push's last call however long its copy took.
    if (options.copyJobs) {
      const tagId = copyTagId(tenantId, previewSlug(slug, opts.tag));
      const newest = await options.copyJobs.markNewest(tagId, mine.order, PREVIEW_CREATE_BOUND_MS);
      if (newest > mine.order) throw supersededByMark(newest, mine, opts.tag);
    }
    // A poll goes on only to a fork job (below, where one for another version refuses it) or a live
    // preview (the carry, below). Anything else is a copy gone: never reaped, never forked afresh.
    // The row was listed before the job was read, so a call finishing the fork meanwhile (a poll
    // retried beside it) may have activated it since: it is read again before the copy is called gone.
    if (poll && !(existing && (forkJob || existing.status === 'active'))) {
      const fresh = existing ? await c.var.admin.getScopeRecord(actor, tenantId, existing.id) : undefined;
      if (fresh?.status !== 'active') throw copyGone();
      existing = fresh;
    }

    // A preview only HAS data once its two-phase create finished: the directory row lands
    // first as `provisioning` (K-31), the fork's export→restore runs, and `activateScope`
    // is the last step. So a row still at `provisioning` is a create that DIED mid-fork —
    // its DO is empty. Reuse must never adopt one: reuse carries whatever the preview holds
    // and never re-forks from the source, so adopting a half-built row hands back a
    // permanently EMPTY preview and reports `reused: true` — success for a URL that shows
    // a reviewer no data at all. That is exactly what a CI retry does (the generated
    // workflow retries `preview create` on a transient), so the failure mode is the
    // COMMON one, not a corner: attempt 1 forks and dies, attempt 2 adopts its corpse and
    // goes green. Instead, reap the leftover and fall through to a fresh fork below —
    // which is what the retry was asking for. Same for an explicit `refresh`, whose fresh
    // scope would otherwise collide with the old row's still-bound `--<tag>` hostname.
    //
    // Except while that create may still be running (#1920): a `provisioning` row is also
    // what a create in flight looks like, and reaping it wipes the scope that create is
    // restoring into. So a young one, not marked dead by its own frame, is refused instead.
    // `refresh` is the explicit ask to replace whatever is there, and still reaps.
    if (existing && !forkJob && !opts.refresh && existing.status === 'provisioning') {
      const now = Date.now();
      const reclaimAt = previewReclaimAt(existing, now);
      if (now < reclaimAt) {
        const minutes = Math.max(1, Math.ceil((reclaimAt - now) / 60_000));
        throw new ControlPlaneError(
          409,
          `a create for preview '${opts.tag}' is in progress (started ${existing.createdAt}). ` +
            `Retry once it finishes; if it died, the tag can be reclaimed in ${minutes} min, ` +
            `or now with refresh (substrat preview create --refresh), which replaces it and stops a ` +
            `create still running: that create then fails`,
        );
      }
    }

    // The PR version's deployment (its own dispatch script) — where the fork must land so
    // the preview actually runs the PR's code. Falls back to prod/static resolution only
    // when a version resolver is not wired (co-located host / tests).
    // #3530 step 4: an environment that serves from a script of its own (or a call asking it to) is
    // served in place there (below), and reached there: its script is named here, a first serve's
    // minted, so the deliveries after the serve go to it and never to the version's own script.
    const environment = (await c.var.admin.listEnvironments(actor, tenantId, slug)).find((e) => !e.production && e.name === opts.tag);
    const environmentRef = opts.serveInPlace || environment?.serving
      ? (environment?.serving?.ref ?? environmentServingRefFor(slug, ulid()))
      : null;
    const target = environmentRef !== null
      ? await options.resolveVerticalRef?.(environmentRef)
      : (await options.resolveVerticalVersion?.(slug, opts.versionId, actor)) ??
      options.verticals?.[slug] ??
      (await options.resolveVertical?.(slug, actor));
    // Refused before any branch below reaches `target`, which is the environment's script here: an
    // environment's preview is reused in place or not at all, never forked afresh into it.
    if (environmentRef !== null) {
      if (!environment) {
        throw new ControlPlaneError(404, `'${slug}' has no environment '${opts.tag}': name its pinned preview one first (substrat environment add ${opts.tag})`);
      }
      if (opts.refresh) {
        throw new ControlPlaneError(409,
          `the environment '${opts.tag}' serves from a script of its own, where its data lives, so it is not forked afresh: ` +
          `delete it with its data (substrat environment rm ${opts.tag} --delete-data) and create it again`);
      }
      if (!existing || existing.status !== 'active') {
        throw new ControlPlaneError(409, `the preview of the environment '${opts.tag}' is ${existing?.status ?? 'missing'}, not active: wait for its create to finish, then serve it again`);
      }
    }
    // #3638 (D-83): a named environment that has never served from a script of its own is served by its
    // preview's carry: each push copies its data onto the version's script and binds it there (or, with
    // `refresh`, forks it afresh). That push is judged by the two checkpoints against what the
    // environment serves, its preview's bound version, before any copy starts, as a serve onto its own
    // script is (`judgeEnvironmentCheckpoints`). The carry's bind is judged again in the directory's
    // write (`environmentBindRefusalIn`), with the same acknowledgement.
    if (environment && environmentRef === null && existing?.verticalVersionId && existing.verticalVersionId !== opts.versionId) {
      const version = incoming ?? (await c.var.admin.getVersion(actor, opts.versionId, slug));
      if (version) await judgeEnvironmentCheckpoints(c, slug, opts.tag, existing.verticalVersionId, version, opts.acknowledge);
    }

    // Both the source and pushed versions must opt in to carrying an ordinary setting. A
    // missing or invalid source declaration allows none. The parent deployment reads only
    // these keys; the control plane never copies its whole config store.
    const carrySettings = async (previewId: ScopeId, parent: Scope | null): Promise<void> => {
      if (!parent) return;
      const eligibleKeys = (json: string | null): Set<string> => {
        if (!json) return new Set();
        try {
          const declared = (JSON.parse(json) as { envSpec?: unknown }).envSpec;
          const specs = z.array(envVarSpec).safeParse(declared);
          if (!specs.success) return new Set();
          return new Set(specs.data.filter((spec) => spec.previewCarry && !spec.secret && spec.kind !== 'model').map((spec) => spec.key));
        } catch {
          return new Set();
        }
      };
      const sourceJson = parent.verticalVersionId
        ? await c.var.admin.versionManifest(actor, slug, parent.verticalVersionId)
        : null;
      const sourceKeys = eligibleKeys(sourceJson);
      if (sourceKeys.size === 0) return;
      const incomingJson = await c.var.admin.versionManifest(actor, slug, opts.versionId);
      const keys = [...eligibleKeys(incomingJson)].filter((key) => sourceKeys.has(key));
      if (keys.length === 0) return;
      const sourceClient = await verticalForScope(c, parent);
      if (!sourceClient || !target) {
        throw new ControlPlaneError(501, 'the parent or preview deployment cannot deliver declared preview settings');
      }
      const requested = new Set(keys);
      const values = await retryTransient(() => sourceClient.readPreviewConfig({ tenantId, scopeId: parent.id, keys }));
      const entries = values.filter((entry) => requested.has(entry.key));
      if (entries.length > 0) {
        await retryTransient(() => target.configureInstance({ tenantId, scopeId: previewId, entries }));
      }
    };

    // The preview's own login (#1704), once it serves this version. Delivered into `target` —
    // THIS push's version deployment — and never "whatever the scope is bound to now", so an
    // older push can never overwrite a newer push's config store. A failure lands an
    // ops-failure row like a failed restore (#559): the preview exists and serves the PR, but
    // has no working login. The message names no secret; none ever reaches it.
    const wireLogin = async (previewId: ScopeId, hostname: string, parent: Scope | null, fresh: boolean): Promise<PreviewAuth> => {
      try {
        if (opts.seed && !parent) return await seedLogin(previewId, hostname, fresh);
        return await wirePreviewAuth(previewAuthDeps(c), {
          tenantId,
          versionId: opts.versionId,
          previewId,
          tag: opts.tag,
          parent,
          previewHostname: hostname,
          appName: parent?.name ?? slug.split('/').at(-1)!,
          deliver: async (entries) => {
            if (!target) throw new ControlPlaneError(501, 'no deployment resolves for the PR version to deliver to');
            await retryTransient(() => target.configureInstance({ tenantId, scopeId: previewId, entries }));
          },
        });
      } catch (e) {
        if (e instanceof ControlPlaneError) {
          recordFailure({
            actor,
            operation: 'preview.create',
            stage: 'login',
            tenantId,
            scopeId: previewId,
            vertical: slug,
            version: opts.versionId,
            status: e.status,
            message: e.message,
          }, e);
        }
        throw e;
      }
    };
    /**
     * A seeded preview's login (#3108): seat the version's sample world, then point the preview at
     * the persona issuer. The world first, so the issuer never offers a preview nobody is seated
     * in. Delivered into THIS push's version deployment, as `wirePreviewAuth` delivers; the client
     * secret is the same on every push (the issuer derives it from the preview's id), so a slower,
     * older push cannot leave a newer one holding a secret that no longer works.
     */
    const seedLogin = async (previewId: ScopeId, hostname: string, fresh: boolean): Promise<PreviewAuth> => {
      const callbackUrl = oidcCallbackUrl(hostname);
      const issuer = options.personaIssuer;
      if (!issuer) throw new ControlPlaneError(501, 'this control plane runs no persona issuer, so a seeded preview has nobody to sign in with');
      if (!target) throw new ControlPlaneError(501, 'no deployment resolves for the PR version to seed');
      let personas: SeededPersona[];
      try {
        personas = await retryTransient(() => target.seedWorld({ tenantId, scopeId: previewId, build: fresh }));
      } catch (e) {
        if (!(e instanceof ControlPlaneError) || e.status !== 501) throw e;
        return {
          status: 'unseeded',
          callbackUrl,
          note:
            'Sign-in: this version seats no sample world, so the preview has nobody to sign in as. Push it with ' +
            '@substrat-run/vertical-host 0.194 or later, put its people in src/world.ts and name it in the worker ' +
            '(`workerDoor({ world: WORLD })`), as the template does.',
        };
      }
      const client = await issuer.client({ tenantId, previewScopeId: previewId, redirectUri: callbackUrl });
      await retryTransient(() =>
        target.configureInstance({
          tenantId,
          scopeId: previewId,
          entries: [{ key: 'substrat:auth', value: JSON.stringify({ mode: 'oidc', issuer: client.issuer, clientId: client.clientId, clientSecret: client.clientSecret }) }],
        }),
      );
      const offered = personas.filter((p) => p.sub);
      return {
        status: 'personas',
        callbackUrl,
        issuer: client.issuer,
        clientId: client.clientId,
        note:
          `Sign-in: pick one of the sample world's ${offered.length} people (${offered.map((p) => p.name).join(', ')}). ` +
          'Anyone on the team can, once signed in to Substrat.',
      };
    };
    /** #3232: what this create decided to copy, said where the person pushing reads it. */
    let copyNote: string | null = null;
    const notesFor = (parent: Scope | null): string[] =>
      parent
        ? [
            ...(copyNote ? [copyNote] : []),
            "Settings: only non-secret Env tab settings explicitly declared for preview carryover are delivered; " +
              "other settings use the deployment's defaults.",
          ]
        : [];

    // The `--<tag>` URL's base — the source's canonical hostname (fork) or the tenant-app
    // convention (clean-room). Computed once so reuse and fresh mint the same URL.
    const baseHostname = await previewBaseHostname(c.var.admin, actor, source, tenantId, slug, surface);

    // The founding #559 case lands its durable row HERE, not in onError: the previews
    // route answers a ControlPlaneError directly (its own catch, never the app-level
    // recorder), and only this frame knows the preview's scopeId (`intoId`) — the key that lets
    // the console explain the stranded `provisioning` row this throw leaves behind.
    const restoreOrRecord = async (fn: () => Promise<unknown>, intoId: ScopeId): Promise<void> => {
      try {
        await retryTransient(fn);
      } catch (e) {
        if (e instanceof ControlPlaneError && e.status >= 500 && e.status !== 501) {
          recordFailure({
            actor,
            operation: 'preview.create',
            stage: 'restore',
            tenantId,
            scopeId: intoId,
            vertical: slug,
            version: opts.versionId,
            status: e.status,
            message: e.message,
          }, e);
        }
        throw e;
      }
    };
    /**
     * #1722 for a fork (#2450): a source that a staff move carried to another script while the fork
     * read it was wiped where it was read, and its pages then read as the tombstone it left. A fork
     * never loads that, as a carry never does (`carryFinish`).
     */
    const refuseWipedSource = (meta: ScopeDumpTable[], sourceId: ScopeId): void => {
      if (dumpMetaValue(meta, CARRIED_AWAY_KEY) !== null) {
        throw new ControlPlaneError(
          412,
          `the source of preview '${opts.tag}' (scope ${sourceId}) was carried to another script and wiped while it ` +
            `was copied, so nothing was moved. Run the create again`,
        );
      }
    };
    const abandonFork = async (previewId: ScopeId, fork: { moveId: string } | null, targetRef: string | null): Promise<void> => {
      // The fork stays named for reap and erasure; if this request had died instead, the sweep
      // would settle the entry once its lease ran out.
      if (fork && targetRef) {
        await c.var.admin.settleScopeScriptCopy(actor, tenantId, previewId, targetRef, fork.moveId, 'retained')
          .catch(() => undefined);
      }
      // Expire the row this create left behind, so the next create reaps it at once rather
      // than refusing it as in flight for the whole bound (#1920) — that next create is the
      // CLI's retry after a known-dead attempt (#1918). The row stays until then, or until
      // the GC sweep's next pass reaps it as expired; the #559 ops-failure row outlives both.
      // Best-effort: if this write fails too, the age bound still frees the tag.
      await c.var.admin
        .setScopeExpiresAt(actor, tenantId, previewId, new Date().toISOString())
        .catch(() => undefined);
    };
    type ForkLanding = {
      previewId: ScopeId;
      parent: Scope | null;
      fork: { moveId: string } | null;
      targetRef: string | null;
      load: (() => Promise<unknown>) | null;
    };
    const completeFork = async (p: ForkLanding) => {
      await landFork(p);
      return servedFork(p);
    };
    /** A fork's data loaded, its row activated and the version bound: the fork has landed. */
    const landFork = async (p: ForkLanding): Promise<void> => {
      try {
        if (p.load) await restoreOrRecord(p.load, p.previewId);
        await c.var.admin.activateScope(actor, tenantId, p.previewId);
        // Bind the PR version. A private vertical's push self-admitted, so this is accepted; a
        // preview scope also admits a pending version (#513), which is what a clean-room rehearsal
        // of not-yet-admitted code needs. It routes the row onto the fork, so it confirms the move.
        await c.var.admin.bindScopeVersion(actor, tenantId, p.previewId, opts.versionId,
          p.fork ? { confirmMove: { moveId: p.fork.moveId, source: 'retained' } } : undefined);
      } catch (e) {
        // A bind that committed and lost only its answer has landed the fork: abandoning it would
        // expire a row that serves this version. The carry draws the same line (`bindAfterCarry`'s caller).
        const now = await c.var.admin.getScopeRecord(actor, tenantId, p.previewId).catch(() => undefined);
        if (now?.status === 'active' && now.verticalVersionId === opts.versionId) return;
        await abandonFork(p.previewId, p.fork, p.targetRef);
        throw e;
      }
    };
    /** What follows a landed fork: its hostname, the #527 guard and its login. A fault here leaves it served. */
    const servedFork = async (p: ForkLanding) => {
      const hostname = await bindPreviewHostname(c.var.admin, actor, baseHostname, tenantId, p.previewId, opts.tag, surface);
      await assertServesBoundVersion(p.previewId);
      await carrySettings(p.previewId, p.parent);
      const auth = await wireLogin(p.previewId, hostname, p.parent, true);
      return {
        scopeId: p.previewId,
        hostname,
        url: `https://${hostname}`,
        versionId: opts.versionId,
        reused: false as const,
        auth,
        notes: notesFor(p.parent),
      };
    };
    /**
     * Finish a fork a job copied (#2450): renew its lease, which the restore's fence then counts
     * from, and load the staged dump into the preview as an in-request fork would have. However it
     * fails before it has landed, its move is settled (`finishingJob`) and the row expired, so the
     * next create reaps it.
     */
    const finishForkJob = async (preview: Scope, job: CopyJobRecord) => {
      const { spec } = job;
      const fork = { moveId: spec.moveId };
      const done = job.done;
      try {
        // The copy's part of the finish ends once the fork has landed: a fault after that (its
        // hostname, the guard, its login) is the served preview's, answered as itself.
        const landed = await finishingJob(c, job, async (): Promise<ForkLanding> => {
          let load: () => Promise<unknown>;
          let parent: Scope | null;
          try {
            const lease = await c.var.admin.renewScopeScriptCopy(actor, tenantId, preview.id, spec.moveId, { leaseMs: copyLeaseMs });
            if (!lease || !target || !done || !preview.forkedFrom) {
              throw new ControlPlaneError(409, `the copy into preview '${opts.tag}' was settled before it could be loaded; nothing was moved`);
            }
            const forkedFrom = preview.forkedFrom;
            refuseWipedSource(done.meta, forkedFrom);
            parent = (await c.var.admin.getScopeRecord(actor, tenantId, forkedFrom)) ?? null;
            const lineage = copyLineageOf({ kind: preview.kind ?? '', forkedFrom });
            const fence = copyRestoreFence(spec.moveId, lease.renewedAt, copyLeaseMs, spec.erasureEpoch);
            load = () => target.restoreScope(tenantId, preview.id, done.dump, {
              sourceScopeId: forkedFrom, exact: true, ...(lineage ? { markCopy: lineage } : {}),
              loadStamp: spec.restoredStamp, fence,
            });
          } catch (e) {
            // Nothing was loaded: the row goes as a failed load leaves it (`landFork`).
            await abandonFork(preview.id, fork, spec.destRef);
            throw e;
          }
          const landing = { previewId: preview.id, parent, fork, targetRef: spec.destRef, load };
          await landFork(landing);
          return landing;
        });
        // Its row's deadline counts from this create, as every create's does: the copy may have
        // outlasted the one its first call set.
        await c.var.admin.setScopeExpiresAt(actor, tenantId, preview.id, expiresAt);
        return await servedFork(landed);
      } finally {
        await options.copyJobs?.forget(spec.id).catch(() => undefined);
      }
    };

    if (existing && forkJob) {
      // A refresh too: it replaces whatever is there but a newer push's copy, as the mark holds it off.
      const superseded = supersededRefusal(forkJob, mine, opts.tag);
      if (superseded) throw superseded;
      const replaced = opts.refresh || forkJob.spec.versionId !== opts.versionId;
      // A poll's own fork is this one or none: it replaces nothing.
      if (poll && replaced) throw copyGone();
      const row = existing;
      const inProgress = async (): Promise<PreviewCopying> => {
        if (!jobs) throw new ControlPlaneError(409, `a create for preview '${opts.tag}' is in progress (its data is still being copied). Retry once it finishes`);
        await keepAlive(row, forkJob.spec.moveId);
        return copyingAnswer(forkJob);
      };
      if (!replaced && forkJob.status === 'copying') return inProgress();
      if (!replaced && forkJob.status === 'done') {
        // Only the call that claims a done job finishes it. Any other waits, and never renews,
        // settles or expires what that call is finishing (or has just finished).
        const claimed = await options.copyJobs?.claim(forkJob.spec.id, copyClaimMs);
        return claimed ? finishForkJob(existing, claimed) : inProgress();
      }
      // A newer push leaves a finish another call has claimed to that call; a refresh replaces it.
      if (!(await settleJobMove(c, forkJob, { unlessFinishing: !opts.refresh }))) return inProgress();
      await c.var.admin.setScopeExpiresAt(actor, tenantId, existing.id, new Date().toISOString()).catch(() => undefined);
      if (!replaced) throw refuseFailedJob(forkJob);
      existing = (await c.var.admin.getScopeRecord(actor, tenantId, existing.id)) ?? existing;
    }

    // #3530 step 4: an environment that serves from a script of its own (or a call asking it to) is
    // served in place there. Its data stays on that script, so nothing is carried and no fork is made.
    if (environmentRef !== null && existing) {
      if (await readCopyJob(copyJobId('carry', existing.id))) {
        throw new ControlPlaneError(409, `a push to the environment '${opts.tag}' is still copying its data onto a version script: retry once it finishes`);
      }
      const served = await serveEnvironmentInPlace(c, tenantId, slug, opts.tag, existing, opts.versionId, environmentRef, opts.acknowledge);
      await c.var.admin.setScopeExpiresAt(actor, tenantId, existing.id, null);
      const hostname = await bindPreviewHostname(c.var.admin, actor, baseHostname, tenantId, existing.id, opts.tag, surface);
      // A fresh script has an empty config store, and a served one keeps it: the login and the
      // declared settings are wired on every serve, as on every reuse.
      const parent = existing.forkedFrom ? ((await c.var.admin.getScopeRecord(actor, tenantId, existing.forkedFrom)) ?? null) : null;
      await carrySettings(existing.id, parent);
      const auth = await wireLogin(existing.id, hostname, parent, false);
      return {
        scopeId: existing.id,
        hostname,
        url: `https://${hostname}`,
        versionId: opts.versionId,
        reused: true,
        auth,
        notes: [
          served.firstServe
            ? `Data: the environment now serves from a script of its own (${served.ref}); its data moved there once ` +
              `(${served.tables ?? 0} tables), and later serves update it in place.`
            : `Data: served in place on the environment's own script (${served.ref}); nothing was copied.`,
          ...notesFor(parent),
        ],
      };
    }

    // Found above, before any remote read, so an in-flight refusal costs one directory read.
    const stale = existing !== undefined && (opts.refresh || existing.status !== 'active');
    if (existing && !stale) {
      // Data first, pointer last (#1710): move the preview's data into this push's script
      // BEFORE anything re-points it. A failed carry therefore leaves the preview bound to
      // its old script with its data, and records why, like a failed fork restore (#559).
      // `dropServingRef`: a preview provisioned before #527 inherited a serving_ref that is
      // cleared just below, so its route leaves the serving script too.
      let carried: Awaited<ReturnType<typeof carryOntoVersion>> | undefined;
      /** The job this call claimed and finished, if any: forgotten once the bind below is over. */
      let finishedJob: CopyJobRecord | undefined;
      const preview = existing;
      /** The row the bind below expects: as listed, or as a poll read it again (it may be bound since). */
      let carryScope: Scope = existing;
      try {
        // #2450 step 2: a carry a job is copying, for this push or an older one.
        const held = await readCopyJob(copyJobId('carry', preview.id));
        const inProgress = async (job: CopyJobRecord): Promise<PreviewCopying> => {
          if (!jobs) throw new ControlPlaneError(409, `a push to preview '${opts.tag}' is still copying its data. Retry once it finishes`);
          await keepAlive(preview, job.spec.moveId);
          return copyingAnswer(job);
        };
        if (held && held.spec.versionId !== opts.versionId) {
          const superseded = supersededRefusal(held, mine, opts.tag);
          if (superseded) throw superseded;
          // A poll's own carry is not an older push's: it replaces nothing.
          if (poll) throw copyGone();
          // An older push's copy: this push replaces it, unless another call is finishing it.
          if (!(await settleJobMove(c, held, { unlessFinishing: true }))) return inProgress(held);
        } else if (held) {
          if (held.status === 'copying') return inProgress(held);
          if (held.status !== 'done') {
            await settleJobMove(c, held);
            throw refuseFailedJob(held);
          }
          if (preview.verticalVersionId === opts.versionId &&
            (await carryEnds(c, preview, opts.versionId, { dropServingRef: true })) === null) {
            // Its bind landed and only the job's forget was lost: the preview serves this version
            // with nothing left to move, so the job goes and the preview is answered, never
            // finished again. A stage a holder still has is that holder's to load or discard.
            if (!copyJobHeld(held, Date.now())) await discardJobStages(held);
            await options.copyJobs?.forget(held.spec.id).catch(() => undefined);
            carried = null;
          } else {
            // Only the call that claims a done job finishes it; any other waits (see the fork's).
            const claimed = await options.copyJobs?.claim(held.spec.id, copyClaimMs);
            if (!claimed) return inProgress(held);
            carried = await finishCarryJob(c, preview, opts.versionId, claimed);
            finishedJob = claimed;
          }
        }
        if (carried === undefined && poll) {
          // A poll starts no carry. With no job left, either the one it waited on landed (the answer
          // that said so was lost) and the preview serves this version with nothing left to move,
          // which is answered again; or the copy is gone. Read on the row as it is now, not as it was
          // listed: a call finishing the carry (a poll retried beside this one) may have bound it since.
          const fresh = (await c.var.admin.getScopeRecord(actor, tenantId, preview.id)) ?? preview;
          const served = fresh.verticalVersionId === opts.versionId &&
            (await carryEnds(c, fresh, opts.versionId, { dropServingRef: true })) === null;
          if (!served) throw copyGone();
          carryScope = fresh;
          carried = null;
        }
        if (carried === undefined && jobs) {
          const move = await carryBegin(c, preview, opts.versionId, { dropServingRef: true });
          if (!move) {
            carried = null;
          } else {
            // The first page moves here; a carry that needs more moves in a job, and the preview
            // keeps serving its data from the old script until a later call finishes it.
            let begun: TransferProgress;
            try {
              begun = await beginTransfer({ source: move.source, dest: move.dest }, { from: preview.id },
                { retry: retryTransient, alwaysStage: true, maxBytes: copyMaxBytes });
            } catch (e) {
              await settleCarryRetained(c, preview, opts.versionId, move);
              // The destination keeps one stage. Its refusal proves this call staged nothing:
              // another carry owns page zero, but may not have started its job yet. A visible
              // job gives the CLI its normal 202 poll; in the short gap before that, 503 makes
              // its existing first-call retry wait for the winning handler to finish.
              if (e instanceof ControlPlaneError && e.status === 409 &&
                e.message === 'a different staged load is in progress; retry after its copy finishes') {
                const winner = await readCopyJob(copyJobId('carry', preview.id));
                if (winner) {
                  const superseded = supersededRefusal(winner, mine, opts.tag);
                  if (superseded) throw superseded;
                  return inProgress(winner);
                }
                throw new ControlPlaneError(503, `a carry to preview '${opts.tag}' is staging its first page; retry`);
              }
              throw e;
            }
            if ('state' in begun) {
              const staged = begun.state;
              // A job that could not be started names nothing, so this call gives its copy up itself.
              const job = await jobs.start({
                id: copyJobId('carry', preview.id), kind: 'carry', tenantId, vertical: slug, scopeId: preview.id,
                versionId: opts.versionId, versionOrder: mine.order,
                moveId: move.moveId, sourceRef: move.from, destRef: move.to, actor, leaseMs: copyLeaseMs,
                erasureEpoch: move.erasureEpoch, restoredStamp: move.restoredStamp, expected: move.expected,
                startedAt: Date.now(), deadline: Date.now() + COPY_JOB_MAX_MS,
              }, staged).catch(async (e: unknown) => {
                await abandonCopy(move, staged);
                throw e;
              });
              // Another call started this preview's job first: this call's move is not the job's, so
              // its entries settle and its own stage is discarded. The store checks that stage ID,
              // leaving the winner's stage alone. A newer push's job refuses this one now, as its
              // next call would; an older one's is replaced by that next call.
              if (job.spec.moveId !== move.moveId) {
                await settleCarryRetained(c, preview, opts.versionId, move);
                await abandonCopy(move, begun.state);
                const superseded = supersededRefusal(job, mine, opts.tag);
                if (superseded) throw superseded;
              }
              return copyingAnswer(job);
            }
            const done = begun.done;
            carried = await carryWith(c, preview, opts.versionId, move, async () => done);
          }
        }
        if (carried === undefined) carried = await carryOntoVersion(c, preview, opts.versionId, { dropServingRef: true });
      } catch (e) {
        if (e instanceof ControlPlaneError && e.status >= 500 && e.status !== 501 &&
          !(e.status === 503 && e.message.includes('is staging its first page; retry'))) {
          recordFailure({
            actor,
            operation: 'preview.create',
            stage: 'carry',
            tenantId,
            scopeId: existing.id,
            vertical: slug,
            version: opts.versionId,
            status: e.status,
            message: e.message,
          }, e);
        }
        throw e;
      }
      // The carry tail (#1722): the bind expects the version the carry exported from, so of two
      // pushes that read the same binding only one lands. Then a preview provisioned before
      // #527 has its inherited serving_ref cleared, so routing follows the bound version (its
      // per-version script) and not the prod serving script; the OFF positions are re-asserted
      // there (#1674); and the copy left in the old script is wiped.
      try {
        const scope = carryScope;
        await bindAfterCarry(c, scope, opts.versionId, carried, {
          clearServingRef: true,
          ...(opts.acknowledge ? { environmentAcknowledge: opts.acknowledge } : {}),
          recarry: () => carryOntoVersion(c, scope, opts.versionId, { dropServingRef: true }),
        });
      } catch (e) {
        // A job's bind that failed is that copy's end, as its load's is (`finishRefusal`). A fault
        // after the bind landed (re-asserting the switches, the source's settle) is the served
        // preview's, answered as itself: a retry finds the preview serving this version.
        if (!finishedJob) throw e;
        const now = await c.var.admin.getScopeRecord(actor, tenantId, existing.id).catch(() => undefined);
        throw now?.verticalVersionId === opts.versionId ? e : finishRefusal(c, finishedJob, e);
      } finally {
        // #2450: a job this call finished stays claimed until its bind has landed or failed, so a
        // newer push polling meanwhile waits, rather than carry from the binding this one replaces.
        if (finishedJob) await options.copyJobs?.forget(finishedJob.spec.id).catch(() => undefined);
      }
      // Renew (or clear) the preview's GC deadline so a reused preview does not silently die.
      await c.var.admin.setScopeExpiresAt(actor, tenantId, existing.id, expiresAt);
      const hostname = await bindPreviewHostname(c.var.admin, actor, baseHostname, tenantId, existing.id, opts.tag, surface);
      await assertServesBoundVersion(existing.id);
      // The fork it was made from, not whichever prod scope this call picked: a reuse is the
      // same preview. Every push is a new version with an EMPTY config store, and the carry
      // above moves the scope's data but not the vertical's config store, so the login is
      // wired again on every reuse, never assumed to have survived.
      const parent = existing.forkedFrom
        ? ((await c.var.admin.getScopeRecord(actor, tenantId, existing.forkedFrom)) ?? null)
        : null;
      await carrySettings(existing.id, parent);
      const auth = await wireLogin(existing.id, hostname, parent, false);
      return {
        scopeId: existing.id,
        hostname,
        url: `https://${hostname}`,
        versionId: opts.versionId,
        reused: true,
        auth,
        // The carry's loss window, said where the person pushing reads it (the CLI prints
        // every note): a reviewer who clicked around during the push would otherwise just
        // find their change gone.
        notes: [
          ...(carried
            ? [
                `Data: the preview's data was copied into this push's version (${carried.tables} tables). ` +
                  'Anything written to the preview while this push ran may be lost.',
              ]
            : []),
          ...notesFor(parent),
        ],
      };
    }
    // #3232: a fresh fork decides what it copies (whole, or a sample) before anything is reaped or
    // provisioned, so a fork refused for its cost leaves the preview it would replace in place.
    const copyPlan = source && !poll ? await forkCopyPlan(c, source, opts) : { note: null };
    copyNote = copyPlan.note;
    const sampled = copyPlan.sample === undefined ? {} : { sample: copyPlan.sample };
    // Free the tag: the slug is unique per tenant and the `--<tag>` hostname is still bound
    // to the old row, so the fresh fork below cannot be provisioned until this one is gone.
    // A marked row is also the GC sweep's to reap (its `expiresAt` has passed), so the sweep
    // can get there between the lookup above and this reap. Gone is what the reap wanted.
    if (existing && stale) {
      // #2450: a job still copying holds a live lease, which a reap waits on; stop it first. A newer
      // push's copy is not this create's to stop, a refresh's included: it refuses instead.
      await cancelPreviewJobs(c, existing, { mine, tag: opts.tag });
      await reapPreview(c, existing).catch((e: unknown) => {
        if (errorCodeOf(e) !== 'not_found') throw e;
      });
    }

    const previewId = scopeIdSchema.parse(ulid());
    let row: ProvisionScopeInput;
    /** `fenced`: the ledger stamp and lease of this fork's restore (#1722), when it has one. */
    let restore: ((fenced: { loadStamp?: string; fence?: CopyRestoreFence }, dump?: ScopeDumpTable[] | StagedDump) => Promise<unknown>) | null;
    /** #2450: the fork's data, moved into the preview's copy once the ledger names it. */
    let forkData: (() => Promise<ScopeDumpTable[] | StagedDump>) | null = null;
    /** #2450 step 2: a source a job can page from, when this create may run in the background. */
    let forkPaged: { source: VerticalClient; sourceRef: string; sourceScopeId: ScopeId } | null = null;
    /** #2009: the directory's classification of the row below, which every restore of it carries. */
    const markCopyOfRow = () => {
      const lineage = copyLineageOf({ kind: row.kind ?? '', forkedFrom: row.forkedFrom ?? null });
      return lineage ? { markCopy: lineage } : {};
    };
    if (source) {
      // A fresh fork. Export from where the prod data lives TODAY. The canonical
      // `admin.exportScope` first — it writes the K-24 audit entry (and the co-located
      // bytes); the vertical dump then overlays it, exactly as the governed export route.
      const sourceClient = await verticalForScope(c, source);
      if (!target) {
        throw new ControlPlaneError(501, 'preview needs dispatch resolution for the PR version');
      }
      // #2450 step 2: what a job needs to move the fork's pages after this request, by reference.
      if (sourceClient && jobs) {
        const sourceRef = await routeOf(c, source);
        if (sourceRef) forkPaged = { source: sourceClient, sourceRef, sourceScopeId: source.id };
      }
      const canonical = await c.var.admin.exportScope(actor, tenantId, source.id);
      // #2450: from a vertical, the fork's data moves a page at a time into the preview's own stage
      // there, so a scope of any size forks. Unstamped, as the whole export was: a fork writes
      // nothing into its source. Moved once, after the row and the ledger name the preview's copy
      // (K-31: no copied data without a record) and ahead of the restore's own retries, so a
      // restore blip reloads the same stage and an export fault is not recorded as a restore's.
      forkData = sourceClient
        ? async () => {
          const moved = await transferScope(sourceClient, target, { from: source.id, to: previewId },
            { retry: retryTransient, stamp: false, maxBytes: copyMaxBytes, ...sampled });
          refuseWipedSource(moved.meta, source.id);
          return moved.dump;
        }
        : async () => {
          // #3232: this control plane's own host copies only whole; a sample asked for is never quietly dropped.
          if (copyPlan.sample !== undefined) throw sampleNeedsVertical(source.id);
          return canonical.tables;
        };
      // Directory row FIRST as `provisioning` (K-31 two-phase): a crash before the data
      // copy leaves an inert row that — carrying `forkedFrom` + `expiresAt` — the GC sweep
      // reaps, never copied data with no record.
      row = {
        tenantId,
        scopeId: previewId,
        kind: 'preview',
        slug: previewSlug(slug, opts.tag),
        name: `${source.name ?? slug} (${opts.tag})`,
        vertical: slug,
        jurisdiction: source.jurisdiction,
        forkedFrom: source.id,
        forkedAt: new Date().toISOString(),
        // Directory models "absent = pinned", so a pinned preview passes no horizon at all.
        expiresAt: expiresAt ?? undefined,
      };
      // Load the fork into the PR version's deployment (materializes the preview scope DO
      // there; restore re-projects the vertical's roles from the dump's tuples). A one-shot
      // DO storage blip heals on the in-request retry WITHOUT burning a CI attempt (which
      // pushes a fresh version per try) — #559 (2).
      // #2009: a load classifies nothing by itself, so the restore carries the directory's
      // classification of the row below, as every restore onto a non-primary scope does.
      restore = (fenced, dump) =>
        target.restoreScope(tenantId, previewId, dump ?? [], { sourceScopeId: source.id, exact: true, ...markCopyOfRow(), ...fenced });
    } else {
      // A clean-room preview (#509 (b)): an EMPTY scope, no source to export. No `forkedFrom`
      // — the reap sweep and `deleteSnapshot` reap it by `kind === 'preview'` instead. The
      // co-located host migrates the module tables at `provisionScope`; a dispatch deployment
      // materializes the empty DO via `restoreScope([])` (its `ensureMigrations` creates the
      // schema on first access), so a source-less preview needs no export/restore of data.
      row = {
        tenantId,
        scopeId: previewId,
        kind: 'preview',
        slug: previewSlug(slug, opts.tag),
        name: `${slug.split('/').at(-1)} (${opts.tag})`,
        vertical: slug,
        jurisdiction: 'global',
        expiresAt: expiresAt ?? undefined,
      };
      // #2009: marked a copy on the directory's word, as the fork above.
      restore = target ? (fenced) => target.restoreScope(tenantId, previewId, [], { ...markCopyOfRow(), ...fenced }) : null;
    }
    // #1722: the PR version's script, named in the ledger before the restore writes into it.
    // Nothing routes the new row there until the bind, so without the entry a failure between
    // the two leaves a fork of the source's data that reap and erasure never reach.
    const targetRef = restore && options.resolveVerticalRef
      ? ((await c.var.admin.getVersion(actor, opts.versionId, slug))?.deploymentRef ?? null)
      : null;
    let fork: { moveId: string } | null = null;
    let load: (() => Promise<unknown>) | null = null;
    try {
      // Inside the try: a host writes the directory row FIRST and then migrates, projects and
      // seats, so a provision that throws can leave a `provisioning` row too. A provision
      // that never wrote one (the tag's slug taken by a racing create) marks nothing: the
      // write below targets this create's own id, which does not exist, and is swallowed.
      await c.var.host.provisionScope(actor, row);
      if (restore) {
        let fenced = {};
        let move: { moveId: string; restoredStamp: string; erasureEpoch: number } | null = null;
        if (targetRef) {
          const moveId = ulid();
          const restoredStamp = ulid();
          const recordedAt = Date.now();
          await c.var.admin.recordScopeScriptCopy(actor, tenantId, previewId, targetRef, moveId,
            { role: 'destination', loadStamp: restoredStamp, leaseMs: copyLeaseMs });
          fork = { moveId };
          const erasureEpoch = await c.var.admin.scopeErasureEpoch(actor, tenantId, previewId);
          move = { moveId, restoredStamp, erasureEpoch };
          fenced = { loadStamp: restoredStamp, fence: copyRestoreFence(moveId, recordedAt, copyLeaseMs, erasureEpoch) };
        }
        const restoreWith = restore;
        let dump: ScopeDumpTable[] | StagedDump | undefined;
        if (forkPaged && jobs && move && targetRef && target) {
          // #2450 step 2: the first page moves here. A fork that needs more moves in a job, and a
          // later call to this route finishes it (`finishForkJob`); the row stays `provisioning`.
          const begun = await beginTransfer(
            { source: forkPaged.source, dest: target },
            { from: forkPaged.sourceScopeId, to: previewId },
            { retry: retryTransient, stamp: false, alwaysStage: true, maxBytes: copyMaxBytes, ...sampled },
          );
          if ('state' in begun) {
            const staged = begun.state;
            const ends = { source: forkPaged.source, dest: target };
            // A job that could not be started names nothing, so this call gives its copy up itself.
            const job = await jobs.start({
              id: copyJobId('fork', previewId), kind: 'fork', tenantId, vertical: slug, scopeId: previewId,
              versionId: opts.versionId, versionOrder: mine.order,
              moveId: move.moveId, sourceRef: forkPaged.sourceRef, destRef: targetRef, actor, leaseMs: copyLeaseMs,
              erasureEpoch: move.erasureEpoch, restoredStamp: move.restoredStamp,
              startedAt: Date.now(), deadline: Date.now() + COPY_JOB_MAX_MS,
            }, staged).catch(async (e: unknown) => {
              await abandonCopy(ends, staged);
              throw e;
            });
            // A job id names the preview, which this create just minted, so no other call can
            // hold it; a job answered for another move would be a defect, not a race.
            if (job.spec.moveId !== move.moveId) {
              await abandonCopy(ends, staged);
              throw new ControlPlaneError(500, `preview ${previewId} already had a copy job for another move`);
            }
            return copyingAnswer(job);
          }
          refuseWipedSource(begun.done.meta, forkPaged.sourceScopeId);
          dump = begun.done.dump;
        } else {
          dump = forkData ? await forkData() : undefined;
        }
        load = () => restoreWith(fenced, dump);
      }
    } catch (e) {
      await abandonFork(previewId, fork, targetRef);
      throw e;
    }
    return completeFork({ previewId, parent: source, fork, targetRef, load });
  };

  // The owning tenant of a builder's OWN vertical — the gate every preview route shares. A
  // preview forks THIS tenant's own scope and binds the version onto that fork (never an
  // install), so it survives publication: previewing your own new code into your own data is
  // the same own-tenant blast radius a private vertical self-admits under, and `bindScopeVersion`
  // admits a pending version onto a preview scope for exactly this reason (issue #509 ask (d)).
  // A builder is still confined to a vertical it OWNS, and a first-party vertical (no owner
  // tenant) has no scope of its own to fork.
  /** D-83: whether `tag` names one of the app's environments, whose preview stays pinned and is not reaped. */
  const isEnvironment = async (c: Context<{ Variables: Vars }>, tenantId: TenantId, slug: string, tag: string): Promise<boolean> =>
    (await c.var.admin.listEnvironments(c.get('actor'), tenantId, slug)).some((e) => !e.production && e.name === tag);

  const previewVertical = async (
    c: Context<{ Variables: Vars }>,
  ): Promise<{ tenantId: TenantId; slug: string } | { refused: ErrorCode; error: string }> => {
    const p = c.get('principal');
    const slug = await resolveVerticalId(c, c.req.param('slug')!);
    const v = await verticalOf(c.var.admin, c.get('actor'), slug);
    if (!v) return { refused: 'not_found', error: `unknown vertical '${slug}'` };
    if (confinedTenant(p) !== null && v.ownerTenant !== confinedTenant(p)) {
      return { refused: 'forbidden', error: 'forbidden' };
    }
    if (v.ownerTenant === null) return { refused: 'conflict', error: `vertical '${slug}' has no owner tenant` };
    return { tenantId: v.ownerTenant, slug };
  };

  /** Why a fork-check says no, for a caller that words it itself. */
  type ForkRefusalCode = 'not-installed' | 'several-installs' | 'no-such-scope' | 'not-owner' | 'owner-unknown';

  /** The production scope a fork copies: the one named, or the only one there is. */
  const forkSource = async (
    c: Context<{ Variables: Vars }>,
    tenantId: TenantId,
    slug: string,
    sourceScopeId: ScopeId | undefined,
  ): Promise<{ source: Scope } | { refused: ErrorCode; code: ForkRefusalCode; error: string; carried?: Record<string, unknown> }> => {
    const owned = (
      await c.var.admin.listScopes(c.get('actor'), { tenantId, vertical: slug, status: ['active'] })
    ).filter((s) => !s.forkedFrom && s.kind !== 'preview');
    const source = sourceScopeId
      ? owned.find((s) => s.id === sourceScopeId)
      : owned.length === 1
        ? owned[0]
        : undefined;
    if (source) return { source };
    if (sourceScopeId) return { refused: 'not_found', code: 'no-such-scope', error: `no active prod scope ${sourceScopeId} for '${slug}'` };
    if (owned.length === 0) {
      return { refused: 'conflict', code: 'not-installed', error: `no prod scope to fork for '${slug}' — provision one first, or pass empty:true for a clean-room preview` };
    }
    return {
      refused: 'conflict', code: 'several-installs',
      error: `'${slug}' has several prod scopes — pass sourceScopeId`, carried: { scopes: owned.map((s) => s.id) },
    };
  };

  /**
   * Whether the person a credential names may fork `source`'s data into a preview (#3108), or the
   * sentence that says why not. A fork binds code the caller chose onto a copy of every row, and
   * that code reads all of it, so the bar is the app's own owner: the owner of record, or a
   * principal holding every role the owner holds IN THAT SCOPE. A team role confers nothing here,
   * as on the members routes; the plane asks the deployment that holds the scope.
   *
   * A credential naming nobody (a CI push token, the CLI, staff) keeps the rule it had: it can
   * already push code onto the production scope itself, so a fork reaches nothing more.
   *
   * `owner-unknown` is a roster the plane could not read, never a verdict about the person: a
   * caller wording refusals itself must not tell the real owner they are not one.
   */
  const forkRefusal = async (
    c: Context<{ Variables: Vars }>,
    source: Scope,
  ): Promise<{ code: 'not-owner' | 'owner-unknown'; reason: string } | null> => {
    const person = memberPerson(c.get('principal'));
    if (!person) return null;
    const vertical = await verticalForScope(c, source);
    if (!vertical) return { code: 'owner-unknown', reason: `cannot ask '${source.vertical}' who owns ${source.id}, so its data is not copied` };
    let members: ScopeMember[];
    try {
      members = (await vertical.listMembers(source.tenantId, source.id)).members;
    } catch (e) {
      if (!(e instanceof ControlPlaneError)) throw e;
      return { code: 'owner-unknown', reason: `cannot read who owns ${source.id} (${e.message}), so its data is not copied` };
    }
    const owner = members.find((m) => m.owner);
    const me = members.find((m) => m.principal === person);
    if (me?.owner) return null;
    if (me && owner && owner.roles.length > 0 && owner.roles.every((r) => me.roles.includes(r))) return null;
    return { code: 'not-owner', reason: `copying ${source.id}'s data takes its owner, or every role its owner holds there` };
  };

  /**
   * The production data a create would leave the caller's code reading: the source it forks, AND
   * the source of the preview already under the tag, since a create rebinds that one, carrying
   * its data, whatever the body says (`empty`, another `sourceScopeId`). A preview whose source
   * is gone is still a copy of it, so a person is refused rather than waved through.
   */
  const createRefusal = async (
    c: Context<{ Variables: Vars }>,
    tenantId: TenantId,
    slug: string,
    tag: string,
    source: Scope | null,
  ): Promise<string | null> => {
    const judged = source ? [source] : [];
    const held = (await c.var.admin.listScopes(c.get('actor'), { tenantId, vertical: slug })).find(
      (s) => s.kind === 'preview' && s.slug === previewSlug(slug, tag),
    )?.forkedFrom;
    if (held && held !== source?.id) {
      const heldSource = await c.var.admin.getScopeRecord(c.get('actor'), tenantId, held);
      if (heldSource) judged.push(heldSource);
      else if (memberPerson(c.get('principal'))) return `preview '${tag}' holds a copy of ${held}, which is gone, so it is not rebound for you`;
    }
    for (const s of judged) {
      const denied = await forkRefusal(c, s);
      if (denied) return denied.reason;
    }
    return null;
  };

  // What a create with this body would decide about a fork, without making one — so a studio can
  // offer "Preview with production data" only where it would work, and say why where it would not.
  app.get('/verticals/:slug/previews/fork-check', async (c) => {
    const gate = await previewVertical(c);
    if ('error' in gate) return refuse(c, gate.refused, gate.error);
    const requested = c.req.query('sourceScopeId');
    const picked = await forkSource(c, gate.tenantId, gate.slug, requested ? scopeIdSchema.parse(requested) : undefined);
    if ('refused' in picked) return c.json({ ok: false, code: picked.code, reason: picked.error });
    try {
      const denied = await forkRefusal(c, picked.source);
      return c.json(denied ? { ok: false, ...denied } : { ok: true, sourceScopeId: picked.source.id });
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
  });

  app.post('/verticals/:slug/previews', async (c) => {
    const gate = await previewVertical(c);
    if ('error' in gate) return refuse(c, gate.refused, gate.error);
    const { tenantId, slug } = gate;
    const body = createPreviewBody.parse(await c.req.json());
    const actor = c.get('actor');
    if (body.empty && body.sourceScopeId) {
      return refuse(c, 'validation_failed', `pass either --empty (clean-room) or a sourceScopeId, not both`);
    }
    // #3108: a sample world is seated only in a clean room; never in a fork of someone's data.
    if (body.seed && !body.empty) {
      return refuse(c, 'validation_failed', 'seed needs empty: a sample world is seated only in a clean-room preview');
    }
    // #3232: a sample and a cap shape a FORK's copy; a clean room copies nothing.
    if (body.empty && (body.sample !== undefined || body.maxRows !== undefined || body.sampleOverCap !== undefined)) {
      return refuse(c, 'validation_failed', 'sample, maxRows and sampleOverCap shape a fork\'s copy; a clean-room preview copies nothing');
    }
    if (body.sampleOverCap !== undefined && (body.maxRows === undefined || body.sample !== undefined)) {
      return refuse(c, 'validation_failed', 'sampleOverCap needs maxRows, and replaces sample: pass sample to always copy a sample');
    }
    if (body.seed && !options.personaIssuer) {
      return refuse(c, 'unavailable', 'this control plane runs no persona issuer, so it cannot sign a seeded preview in');
    }
    // Clean-room (#509 (b)): a null source provisions an EMPTY scope — no prod scope needed.
    // Everything else forks the tenant's own active, non-fork scope for this vertical.
    let source: Scope | null = null;
    if (!body.empty) {
      const picked = await forkSource(c, tenantId, slug, body.sourceScopeId);
      if ('refused' in picked) return refuse(c, picked.refused, picked.error, picked.carried);
      source = picked.source;
    }
    // D-83 (#3530 step 3): a preview an environment is named over stays pinned. No `ttlHours` keeps
    // it so, rather than the 72h default; an expiry is refused, since it would reap the environment.
    let ttlHours = body.ttlHours;
    if (await isEnvironment(c, tenantId, slug, body.tag)) {
      if (typeof ttlHours === 'number') {
        return refuse(c, 'conflict', `preview '${body.tag}' is the environment '${body.tag}', which stays pinned: create it with no --ttl, or take the name off first (substrat environment rm ${body.tag})`);
      }
      ttlHours = null;
    } else if (body.acknowledge) {
      // #3638: only a named environment has checkpoints; an acknowledgement for any other tag answers nothing.
      return refuse(c, 'validation_failed', `preview '${body.tag}' is no environment, so it has no checkpoints to acknowledge`);
    }
    try {
      const denied = await createRefusal(c, tenantId, slug, body.tag, source);
      if (denied) return refuse(c, 'forbidden', denied);
      const out = await orchestratedPreview(c, tenantId, slug, source, { ...body, ttlHours });
      // #2450 step 2: the copy runs on; the same call, repeated, finishes the preview.
      if ('copying' in out) {
        c.header('Retry-After', String(out.retryAfter));
        return c.json(out, 202);
      }
      return c.json(out, out.reused ? 200 : 201);
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
  });

  app.get('/verticals/:slug/previews', async (c) => {
    const gate = await previewVertical(c);
    if ('error' in gate) return refuse(c, gate.refused, gate.error);
    const { tenantId, slug } = gate;
    const actor = c.get('actor');
    const previews = (await c.var.admin.listScopes(actor, { tenantId, vertical: slug }))
      .filter((s) => s.kind === 'preview')
      .sort((a, b) => ((a.forkedAt ?? '') < (b.forkedAt ?? '') ? 1 : -1));
    const out = [];
    for (const s of previews) {
      const hosts = await c.var.admin.listHostnames(actor, { scopeId: s.id });
      out.push({
        scopeId: s.id,
        tag: s.slug?.split('--').at(-1) ?? null,
        versionId: s.verticalVersionId,
        forkedFrom: s.forkedFrom,
        expiresAt: s.expiresAt,
        hostname: hosts[0]?.hostname ?? null,
        url: hosts[0]?.hostname ? `https://${hosts[0]!.hostname}` : null,
        // What an EXTERNAL issuer would need registered for this preview to sign in (#1704).
        callbackUrl: hosts[0]?.hostname ? oidcCallbackUrl(hosts[0]!.hostname) : null,
      });
    }
    return c.json(out);
  });

  // The open changes of one vertical the caller owns, whichever provider holds them: a GitHub
  // repository's open pull requests, or a hosted repository's `builder/<id>` chat branches, each
  // with its checks and its preview. The repository is the studio's project for the slug, else
  // the GitHub repository the newest CI push came from. A repository that cannot be read is an
  // answer, not a failure: `provider: null` and the reason, never a 5xx for "not connected".
  app.get('/verticals/:slug/changes', async (c) => {
    const gate = await previewVertical(c);
    if ('error' in gate) return refuse(c, gate.refused, gate.error);
    const { tenantId, slug } = gate;
    const actor = c.get('actor');
    const none = (reason: string, repository: string | null = null) =>
      c.json({ provider: null, repository, changes: [], reason } satisfies VerticalChanges);
    try {
      const hosted = options.sourceBuilds ? await options.sourceBuilds.changes(tenantId, slug) : null;
      const project = hosted?.repository ?? null;
      if (hosted && project?.kind === 'artifacts') {
        // A hosted chat runs no checks and has no preview of its own (studio-preview.ts).
        const changes: VerticalChange[] = hosted.changes.map((ch) => ({
          ...ch, url: null, author: null, checks: { state: 'none', failing: [] }, preview: null,
        }));
        return c.json({ provider: 'artifacts', repository: project.name, changes } satisfies VerticalChanges);
      }
      let github = project?.kind === 'github' ? { owner: project.owner, repo: project.repo } : null;
      if (!github) {
        const pushed = (await c.var.admin.listVersions(actor, slug, { limit: 20, order: 'desc' }))
          .map((v) => v.origin?.gitRepo)
          .find((r) => r !== undefined && /^[\w-]+\/[\w.-]+$/.test(r));
        const [owner, repo] = pushed?.split('/') ?? [];
        if (owner && repo) github = { owner, repo };
      }
      if (!github) {
        return none(`no repository is known for '${slug}': it is no studio project, and none of its recent versions was pushed from GitHub Actions`);
      }
      const repository = `${github.owner}/${github.repo}`;
      if (!options.githubChanges) return none('this control plane does not read GitHub repositories', repository);
      const connection = await c.var.admin.openConnection(tenantId, 'dashboard', 'github', github.owner);
      const installationId = connection?.secret.installationId;
      if (typeof installationId !== 'string') {
        return none(`this team has no GitHub connection for '${github.owner}': connect it in the dashboard to read ${repository}`, repository);
      }
      const read = await options.githubChanges({ tenantId, ...github, installationId });
      if ('unavailable' in read) return none(read.unavailable, repository);
      // A PR's preview: its sticky tag, else its newest per-build one (`ci.ts`). Newest by id: a
      // scope id is a ULID, minted when the scope is, so it orders clean-room previews (which
      // carry no `forkedAt`) as well as forks.
      const previews = (await c.var.admin.listScopes(actor, { tenantId, vertical: slug }))
        .filter((s) => s.kind === 'preview')
        .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        .map((s) => ({ id: s.id, tag: s.slug?.split('--').at(-1) ?? '' }));
      const previewOf = async (n: number): Promise<VerticalChange['preview']> => {
        const hit = previews.find((p) => p.tag === previewTag(n)) ?? previews.find((p) => p.tag.startsWith(buildPreviewTagPrefix(n)));
        if (!hit) return null;
        const hostname = (await c.var.admin.listHostnames(actor, { scopeId: hit.id }))[0]?.hostname;
        return { tag: hit.tag, url: hostname ? `https://${hostname}` : null };
      };
      const changes: VerticalChange[] = [];
      for (const { number, ...change } of read.changes) changes.push({ ...change, preview: await previewOf(number) });
      return c.json({ provider: 'github', repository, changes, ...(read.reason ? { reason: read.reason } : {}) } satisfies VerticalChanges);
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
  });

  app.delete('/verticals/:slug/previews/:tag', async (c) => {
    const gate = await previewVertical(c);
    if ('error' in gate) return refuse(c, gate.refused, gate.error);
    const { tenantId, slug } = gate;
    const tag = c.req.param('tag');
    const actor = c.get('actor');
    const preview = (await c.var.admin.listScopes(actor, { tenantId, vertical: slug })).find(
      (s) => s.kind === 'preview' && s.slug === previewSlug(slug, tag),
    );
    // Idempotent: an already-reaped (or never-created) preview is a no-op success, so a
    // PR-close job never fails because the preview was already gone.
    if (!preview) return c.json({ deleted: null, note: `no preview '${tag}' for '${slug}'` });
    // D-83: an environment is never a name over nothing, so its preview is not reaped from under it.
    if (await isEnvironment(c, tenantId, slug, tag)) {
      return refuse(c, 'conflict', `preview '${tag}' is the environment '${tag}': take the name off first (substrat environment rm ${tag}), then delete the preview`);
    }
    try {
      // #2450: a copy still running holds a live lease, which the reap waits on; stop it first.
      await cancelPreviewJobs(c, preview);
      // Storage-before-row, the same ordering as the fork hard-delete: wipe the DO in the
      // PR version's deployment, then deleteSnapshot (fork-only re-check, hostnames + row,
      // audit). A crash between the two converges on retry.
      const { storageStranded } = await reapPreview(c, preview);
      return c.json({ deleted: preview.id, ...(storageStranded ? { storageStranded: true } : {}) });
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
  });

  // -- an app's environments (D-83, #3530 step 3) ------------------------------
  // Production is what runs, and every app has it; a named environment is a name over the app's
  // tagged, pinned preview. The owner's, as the preview routes are: an installer of a listed app is
  // never answered here. A call that names no environment means production, so nothing above moves.

  app.get('/verticals/:slug/environments', async (c) => {
    const gate = await previewVertical(c);
    if ('error' in gate) return refuse(c, gate.refused, gate.error);
    const { tenantId, slug } = gate;
    const actor = c.get('actor');
    const out: AppEnvironmentView[] = [];
    for (const env of await c.var.admin.listEnvironments(actor, tenantId, slug)) {
      const scope = env.production ? undefined : env.scopeIds[0];
      const record = scope ? await c.var.admin.getScopeRecord(actor, tenantId, scope) : undefined;
      const hostname = scope ? (await c.var.admin.listHostnames(actor, { scopeId: scope }))[0]?.hostname ?? null : null;
      out.push({ ...env, versionId: record?.verticalVersionId ?? null, hostname, url: hostname ? `https://${hostname}` : null });
    }
    return c.json(out);
  });

  app.post('/verticals/:slug/environments', async (c) => {
    const gate = await previewVertical(c);
    if ('error' in gate) return refuse(c, gate.refused, gate.error);
    const parsed = defineEnvironmentBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return refuse(c, 'validation_failed', parsed.error.issues[0]?.message ?? 'invalid body');
    const out = await c.var.admin.defineEnvironment(c.get('actor'), { tenantId: gate.tenantId, vertical: gate.slug, name: parsed.data.name });
    return c.json(out, out.created ? 201 : 200);
  });

  // #3530 step 4: `?deleteData=true` deletes the environment with its data: its preview is reaped
  // first, through every script that holds it (its own script included), and the name goes after.
  // Without it, an environment that serves from its own script keeps its name (the host refuses),
  // since taking it off would leave the preview on a script nothing names. The script itself stays
  // in the namespace, empty, as every version script does: the platform deletes no script today.
  app.delete('/verticals/:slug/environments/:name', async (c) => {
    const gate = await previewVertical(c);
    if ('error' in gate) return refuse(c, gate.refused, gate.error);
    const name = c.req.param('name');
    const actor = c.get('actor');
    const input = { tenantId: gate.tenantId, vertical: gate.slug, name };
    if (c.req.query('deleteData') !== 'true') return c.json(await c.var.admin.removeEnvironment(actor, input));
    const env = (await c.var.admin.listEnvironments(actor, gate.tenantId, gate.slug)).find((e) => !e.production && e.name === name);
    if (!env) return c.json({ removed: false, deleted: null });
    // Every preview of the tag that is not reaped, an archived one included: it keeps its data.
    const preview = (await c.var.admin.listScopes(actor, { tenantId: gate.tenantId, vertical: gate.slug })).find(
      (s) => s.kind === 'preview' && s.slug === previewSlug(gate.slug, name) && s.status !== 'reaped',
    );
    let storageStranded = false;
    try {
      if (preview) {
        await cancelPreviewJobs(c, preview);
        ({ storageStranded } = await reapPreview(c, preview));
      }
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
    const out = await c.var.admin.removeEnvironment(actor, input);
    return c.json({ ...out, deleted: preview?.id ?? null, ...(storageStranded ? { storageStranded: true } : {}) });
  });

  // #3530 step 6: give a named environment connections of its own, or take that back. A choice the
  // app's owner makes per environment, audited (`setEnvironmentEffects`). With it, the environment's
  // scope may make, bind and use connections owned by that scope, and never the tenant's, which are
  // production's; every other outside effect stays inert. Production's effects are not a choice.
  app.put('/verticals/:slug/environments/:name/effects', async (c) => {
    const gate = await previewVertical(c);
    if ('error' in gate) return refuse(c, gate.refused, gate.error);
    const parsed = setEnvironmentEffectsBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return refuse(c, 'validation_failed', parsed.error.issues[0]?.message ?? 'invalid body');
    const name = c.req.param('name');
    const out = await c.var.admin.setEnvironmentEffects(c.get('actor'), { tenantId: gate.tenantId, vertical: gate.slug, name }, parsed.data.effects);
    return c.json({ name, effects: parsed.data.effects, changed: out.changed, before: out.before });
  });

  // #3530 step 4: serve a version on the environment's own script, in place. The first serve starts
  // the script and moves the preview's data onto it once; every later one moves only the version, and
  // a `preview create --tag <name>` for the environment then serves in place too. Owner only, like
  // the preview routes; the version need not be admitted, as a preview's need not, because the scope
  // is the owner's own preview, inert towards the outside wherever it is served from.
  app.post('/verticals/:slug/environments/:name/serve', async (c) => {
    const gate = await previewVertical(c);
    if ('error' in gate) return refuse(c, gate.refused, gate.error);
    const { tenantId, slug } = gate;
    const name = c.req.param('name');
    const parsed = serveEnvironmentBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return refuse(c, 'validation_failed', parsed.error.issues[0]?.message ?? 'invalid body');
    const actor = c.get('actor');
    const env = (await c.var.admin.listEnvironments(actor, tenantId, slug)).find((e) => !e.production && e.name === name);
    if (!env) return refuse(c, 'not_found', `'${slug}' has no environment '${name}' (substrat environment add ${name})`);
    const preview = env.scopeIds[0] ? await c.var.admin.getScopeRecord(actor, tenantId, env.scopeIds[0]) : undefined;
    // The preview's hostname is minted from the scope it was forked from, so the same one is named.
    const source = preview?.forkedFrom ? ((await c.var.admin.getScopeRecord(actor, tenantId, preview.forkedFrom)) ?? null) : null;
    try {
      const out = await orchestratedPreview(c, tenantId, slug, source, {
        tag: name, versionId: parsed.data.versionId, ttlHours: null, serveInPlace: true,
        ...(parsed.data.acknowledge ? { acknowledge: parsed.data.acknowledge } : {}),
      });
      // A preview still being forked answers its copy's progress, as its create does.
      if ('copying' in out) {
        c.header('Retry-After', String(out.retryAfter));
        return c.json(out, 202);
      }
      return c.json(out, 200);
    } catch (e) {
      if (e instanceof ControlPlaneError) return relayRefusal(c, e);
      throw e;
    }
  });

  // -- roles, read only (§4.5 console item 4) --------------------------------
  // The READ lands; `defineRole` deliberately does not. Creating a role over
  // HTTP is a permission change, and the permission diff is a human checkpoint
  // (D-22/D-29) — that surface needs its own decision, not a route added because
  // the verb was adjacent.
  app.get('/roles', async (c) => {
    const filter = listRolesQuery.parse({
      tenantId: c.req.query('tenantId'),
      source: c.req.query('source'),
    });
    const page = pageParams(c);
    const entries = await c.var.admin.listRoles(c.get('actor'), { ...filter, ...page });
    // Composite sort key (tenant_id, role_key) — the `|` join is the documented
    // cursor shape (scope-host.ts listRoles).
    return c.json(pageOf(entries, page.limit, (r) => `${r.tenantId}|${r.key}`));
  });

  // -- role ASSIGNMENTS, and orgs (#1343) ------------------------------------
  //
  // The line these sit on the far side of, and why. `defineRole` says what a role
  // MEANS — a permission change, and the permission diff is a human checkpoint
  // (D-22/D-29). It still gets no route, for the reason stated above the read.
  // ASSIGNING an already-defined role is a different act: per-principal, runtime,
  // and the same shape as the entity grants control-plane.md §4.5 already calls a
  // runtime console concern rather than a checkpoint artifact. `unassignRole`'s own
  // contract anticipates this caller — "decided above the kernel (e.g. the
  // dashboard's manage-members check)".
  //
  // Service/staff only, absent from BUILDER_ROUTES: a builder must no more be able
  // to assign itself a role than to write the directory that authenticates it.
  // Fail-closed, same law as the identity mirror. TENANT-LEVEL only — see the
  // body schema for why a scope cannot be named here.

  app.post('/tenants/:tenantId/role-assignments', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const body = tenantRoleAssignmentBody.parse(await c.req.json());
    // The whole node comes from the path. Pinning only the tenant would pin
    // nothing — see the schema's note: a node carrying a scope is written to that
    // scope's DO directly, with no tenant cross-check below.
    await c.var.admin.assignRole(c.get('actor'), {
      principalId: body.principalId,
      roleKey: body.roleKey,
      node: { tenantId, scopeId: null },
    });
    return c.body(null, 204);
  });

  app.delete('/tenants/:tenantId/role-assignments', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const body = tenantRoleAssignmentBody.parse(await c.req.json());
    // Tombstones rather than deletes (K-21) and is idempotent — unassigning what
    // was never assigned is a silent no-op, so a retry is safe. Node from the
    // path, for the same reason as the assign above.
    await c.var.admin.unassignRole(c.get('actor'), {
      principalId: body.principalId,
      roleKey: body.roleKey,
      node: { tenantId, scopeId: null },
    });
    return c.body(null, 204);
  });

  // -- the schedule kill switch (#1666) --------------------------------------
  //
  // One module's scheduled work on ONE scope, off and back on — `revokeFromSystem` and
  // `restoreToSystem`. Module-wide on the scope by design (the body schema says why a
  // per-permission switch is either inexpressible or noisy), `reason` required, and both
  // halves audited on the admin log — intent first, then outcome, on every attempt,
  // paired by the `operationId` the route answers with. Idempotent: a repeat answers
  // `changed: false`, and is audited all the same.
  //
  // **Restore is the lever; a grant is not.** While the switch is off, a `grantToSystem`
  // for the module is refused (409) and a reconcile seats none of its system grants, not
  // even a newly declared one — only the POST below turns it back on, and it gives back
  // exactly what the DELETE took. A switch that the next deploy, or a stray grant,
  // silently undid would not be a kill switch.
  //
  // For a HOSTED scope the grants live in the vertical's deployment, and the host's
  // `systemSwitchDelegation` moves the switch there; a deployment built before the far
  // end existed answers 501 "redeploy", nothing is switched, and the log shows the intent
  // and its failure.
  //
  // **Staff and the platform service token ONLY.** Builders are refused by BUILDER_ROUTES
  // (default-deny). A tenant-scoped credential (#977) would pass this path's `/tenants/<pin>`
  // confinement, so the handler refuses it by `confinedTenant`: the switched party must
  // not be able to switch itself back on, and the dashboard has no flow that pulls it.
  const switchScheduleRoute = (to: 'on' | 'off') => async (c: Context<{ Variables: Vars }>) => {
    if (confinedTenant(c.get('principal')) !== null) {
      return refuse(c, 'forbidden', 'forbidden: the schedule switch is staff-only');
    }
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const body = systemSwitchBody.parse(await c.req.json());
    const actor = c.get('actor');
    // K-3 first, so a scope of another tenant reads as absent before anything is reached.
    if (!(await c.var.admin.getScopeRecord(actor, tenantId, scopeId))) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const input = { moduleId: body.moduleId, node: { tenantId, scopeId }, reason: body.reason };
    return c.json(to === 'off' ? await c.var.admin.revokeFromSystem(actor, input) : await c.var.admin.restoreToSystem(actor, input));
  };
  app.delete('/tenants/:tenantId/scopes/:scopeId/system-grants', switchScheduleRoute('off'));
  app.post('/tenants/:tenantId/scopes/:scopeId/system-grants', switchScheduleRoute('on'));

  // The status read (#1674): "is this module switched off on this scope?", without
  // reaching for the scope's own SQL console (the CHECKPOINT runbook's old CONFIRM step —
  // now this route). Same staff-only gate as the switch itself: a tenant credential passes
  // the `/tenants/<own>` confinement, so it is refused here too, by the same
  // `confinedTenant` check, not a kind test.
  app.get('/tenants/:tenantId/scopes/:scopeId/system-grants', async (c) => {
    if (confinedTenant(c.get('principal')) !== null) {
      return refuse(c, 'forbidden', 'forbidden: the schedule switch is staff-only');
    }
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const actor = c.get('actor');
    // K-3 first, so a scope of another tenant reads as absent before anything is reached.
    if (!(await c.var.admin.getScopeRecord(actor, tenantId, scopeId))) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    return c.json(await c.var.admin.systemGrantsStatus(actor, { tenantId, scopeId }));
  });

  // The fleet read (#1674): every scope with a module switched off, from the directory's
  // record of the switch, so it needs no walk of every scope's store. The record is not the
  // gate; the per-scope read above is where a drift between the two shows (`recorded`).
  //
  // **Staff and the platform service token ONLY.** Outside `/tenants/:id`, and in neither
  // BUILDER_ROUTES nor TENANT_ROUTES, so a builder and a tenant credential are both refused
  // by default-deny before this runs. The `confinedTenant` check is the second lock, not
  // the first: a fleet-wide read is exactly what a confined credential must never make, and
  // it must not start answering if this path is ever allowlisted for a narrowed read.
  app.get('/system-switches', async (c) => {
    if (confinedTenant(c.get('principal')) !== null) {
      return refuse(c, 'forbidden', 'forbidden: the schedule switch is staff-only');
    }
    const q = systemSwitchesQuery.parse({
      position: c.req.query('position'),
      tenantId: c.req.query('tenantId'),
      scopeId: c.req.query('scopeId'),
      moduleId: c.req.query('moduleId'),
      vertical: c.req.query('vertical'),
      limit: c.req.query('limit'),
      cursor: c.req.query('cursor'),
      order: c.req.query('order'),
    });
    const { position, ...rest } = q;
    const entries = await c.var.admin.listSystemSwitches(c.get('actor'), {
      ...rest,
      ...(position === 'all' ? {} : { position }),
    });
    return c.json(pageOf(entries, q.limit, (e) => e.operationId));
  });

  // -- the peer kill switch (#1706) ------------------------------------------
  //
  // One calling vertical's access to ONE scope, off and back on — `revokeFromPeer` and
  // `restoreToPeer`. The schedule switch above with the subject swapped: `reason` required,
  // both halves audited intent-then-outcome, idempotent, and no re-provision re-seats what
  // OFF took, so the POST is the only way back. For a HOSTED scope the grants live in the
  // vertical's deployment and `peerSwitchDelegation` moves the switch there; a deployment
  // built before the far end existed answers 501 "redeploy" and nothing is switched.
  //
  // **Unlike the schedule switch, a tenant may pull this one**, and that is the point of it:
  // "may this other app of mine still call into here" is the tenant's question about its own
  // two apps, not a platform incident lever. A confined credential (#977) is held by the
  // dashboard on a tenant's behalf and may act on THAT tenant only; no vertical holds one at
  // all, since a vertical is CP-less, so the switched party cannot switch itself back on.
  const switchPeerRoute = (to: 'on' | 'off') => async (c: Context<{ Variables: Vars }>) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const pin = confinedTenant(c.get('principal'));
    if (pin !== null && pin !== tenantId) return refuse(c, 'forbidden', 'forbidden');
    const body = peerSwitchBody.parse(await c.req.json());
    const actor = c.get('actor');
    // K-3 first, so a scope of another tenant reads as absent before anything is reached.
    if (!(await c.var.admin.getScopeRecord(actor, tenantId, scopeId))) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    const input = { vertical: body.vertical, node: { tenantId, scopeId }, reason: body.reason };
    return c.json(to === 'off' ? await c.var.admin.revokeFromPeer(actor, input) : await c.var.admin.restoreToPeer(actor, input));
  };
  app.delete('/tenants/:tenantId/scopes/:scopeId/peer-grants', switchPeerRoute('off'));
  app.post('/tenants/:tenantId/scopes/:scopeId/peer-grants', switchPeerRoute('on'));

  // The status read (#1706): which of the tenant's other apps may call into this scope, and
  // where each stands — the read the dashboard's install disclosure and the console's scope
  // view are both built on. Same confinement as the switch, for the same reason.
  app.get('/tenants/:tenantId/scopes/:scopeId/peer-grants', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const pin = confinedTenant(c.get('principal'));
    if (pin !== null && pin !== tenantId) return refuse(c, 'forbidden', 'forbidden');
    const actor = c.get('actor');
    if (!(await c.var.admin.getScopeRecord(actor, tenantId, scopeId))) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    return c.json(await c.var.admin.peerGrantsStatus(actor, { tenantId, scopeId }));
  });

  // #1720: a caller's explicit target is a tenant decision. The dashboard checks its own
  // app-management permission; this route confines the tenant and both directory endpoints.
  const peerBindingBody = z.object({ vertical: verticalSlug, targetScopeId: scopeIdSchema.nullable() }).strict();
  app.get('/tenants/:tenantId/scopes/:scopeId/peer-bindings', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const vertical = c.req.query('vertical');
    const pin = confinedTenant(c.get('principal'));
    if (pin !== null && pin !== tenantId) return refuse(c, 'forbidden', 'forbidden');
    const actor = c.get('actor');
    if (!(await c.var.admin.getScopeRecord(actor, tenantId, scopeId))) return refuse(c, 'not_found', 'app not found');
    return c.json(vertical === undefined
      ? await c.var.admin.peerBindings(actor, tenantId, scopeId)
      : await c.var.admin.peerBinding(actor, tenantId, scopeId, verticalSlug.parse(vertical)) ?? null);
  });
  app.put('/tenants/:tenantId/scopes/:scopeId/peer-bindings', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const pin = confinedTenant(c.get('principal'));
    // The target choice is the tenant's alone. Staff may inspect it through GET, but cannot
    // choose a tenant's site on its behalf.
    if (pin !== tenantId) return refuse(c, 'forbidden', 'forbidden');
    const body = peerBindingBody.parse(await c.req.json());
    const actor = c.get('actor');
    if (!(await c.var.admin.getScopeRecord(actor, tenantId, scopeId))) return refuse(c, 'not_found', 'app not found');
    const operationId = ulid();
    const base = { tenantId, scopeId, operationId, vertical: body.vertical, targetScopeId: body.targetScopeId };
    const done = await auditedChange({
      flow: 'peer-binding', operationId,
      run: async () => {
        try {
          return await c.var.admin.setPeerBinding(actor, tenantId, scopeId, body.vertical, body.targetScopeId);
        } catch (e) {
          if (errorCodeOf(e) === 'not_found') throw new ControlPlaneError(404, e instanceof Error ? e.message : String(e));
          throw e;
        }
      },
      refused: (e) => e instanceof ControlPlaneError && e.status < 500,
      record: (row) => c.var.admin.recordPeerBindingChange(actor,
        row.phase === 'applied'
          ? { ...base, phase: 'applied', changed: row.result.changed, previousScopeId: row.result.previous }
          : { ...base, ...row }),
    });
    return auditedAnswer(c, done, 'the peer binding', (result, audit) => c.json({ ...result, ...audit }));
  });

  // Orgs: the portal-customer grouping (§4.1). Creating one mints no permission —
  // members reach what the org was GRANTED, and granting stays off this surface.
  app.post('/tenants/:tenantId/orgs', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const body = tenantOrgBody.parse(await c.req.json());
    await c.var.admin.createOrg(c.get('actor'), { ...body, tenantId });
    return c.body(null, 201);
  });

  app.get('/tenants/:tenantId/orgs', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    return c.json(await c.var.admin.listOrgs(c.get('actor'), tenantId));
  });

  // -- the admin log (§4.4/§4.5) ---------------------------------------------

  app.get('/admin-log', async (c) => {
    const filter = auditLogQuery.parse({
      tenantId: c.req.query('tenantId'),
      scopeId: c.req.query('scopeId'),
      actor: c.req.query('actor'),
      action: c.req.queries('action'),
      since: c.req.query('since'),
      until: c.req.query('until'),
      limit: c.req.query('limit'),
      cursor: c.req.query('cursor'),
      order: c.req.query('order'),
    });
    // K-70: the window from the directory, history before it from the lake when the switch says so.
    const page = await readAdminLogHistoryPage(
      adminLogHistoryDeps(c.var.admin, c.get('actor')),
      filter as Parameters<typeof c.var.admin.auditLog>[1] & { limit: number },
    );
    // #2064: each audited change's row says the outcome its operation stands at — the latest
    // outcome row wins — beside the raw row, which is returned as written.
    const resolved = await withAuditedOutcomes(c.var.admin, c.get('actor'), page.entries);
    // The cursor IS the last entry's id (ULID order is chronological), so the
    // page carries its own continuation and the console never assembles one.
    return c.json(historyPageOf({ entries: resolved, resume: page.resume }, filter.limit, (e) => e.id));
  });

  // The recorded operational failures (#559) — the console's failures view, and the
  // "what does this `reference = <id>` belong to" lookup. Newest first by default,
  // unlike /admin-log: an operator asks "what broke lately". A builder reads only its
  // OWN tenant's rows — the filter is forced, not trusted from the query (step 5: a
  // red CI run is explainable from the dashboard without staff involvement).
  app.get('/ops-failures', async (c) => {
    const p = c.get('principal');
    const filter = opsFailuresQuery.parse({
      tenantId: confinedTenant(p) ?? c.req.query('tenantId'),
      scopeId: c.req.query('scopeId'),
      vertical: c.req.query('vertical'),
      version: c.req.query('version'),
      operation: c.req.query('operation'),
      code: c.req.query('code'),
      reference: c.req.query('reference'),
      since: c.req.query('since'),
      until: c.req.query('until'),
      limit: c.req.query('limit'),
      cursor: c.req.query('cursor'),
      order: c.req.query('order'),
    });
    // K-70: the window from the directory, history before it from the lake when the switch says so.
    const page = await readDirectoryHistory(
      adminLogHistoryDeps(c.var.admin, c.get('actor')),
      OPS_FAILURE_HISTORY,
      {
        ...(filter as Parameters<typeof c.var.admin.listOpsFailures>[1] & { limit: number }),
        // #2540: staff's `reference` also finds a pair by the upstream handle its staff row names.
        // The text that matches is staff's, so a confined caller's search stays exact.
        ...(staffCaller(c) ? { referenceInText: true } : {}),
      },
      (f) => c.var.admin.listOpsFailures(c.get('actor'), f),
    );
    return c.json(historyPageOf(page, filter.limit, (e) => e.id));
  });

  // -- builder turns: one summary per builder-studio turn, every team -------------
  // Staff only, and stated here rather than left to the allowlists' default-deny: a
  // summary names a team and a project, and the turn behind it carries what someone
  // typed into the studio. The builder answers both; this relays and re-parses.
  app.get('/builder-turns', async (c) => {
    if (!staffCaller(c)) return refuse(c, 'forbidden', 'forbidden');
    if (!options.builderTurns) return refuseStatus(c, 501, 'the builder studio is not configured');
    const url = new URL(c.req.url);
    const forwarded = new URLSearchParams();
    for (const key of ['tenantId', 'projectId', 'outcome', 'redGate', 'troubled', 'since', 'limit', 'cursor']) {
      const value = url.searchParams.get(key);
      if (value) forwarded.set(key, value);
    }
    return c.json(await options.builderTurns.list(forwarded));
  });

  app.get('/builder-turns/:turnId', async (c) => {
    if (!staffCaller(c)) return refuse(c, 'forbidden', 'forbidden');
    if (!options.builderTurns) return refuseStatus(c, 501, 'the builder studio is not configured');
    const turn = await options.builderTurns.get(c.req.param('turnId'));
    return turn ? c.json(turn) : refuse(c, 'not_found', 'no such turn');
  });

  // -- source build records (#2931): how far one build got, and what stopped it ---
  // Staff only, as the turns above are: a record carries what a tenant's build printed.
  app.get('/builder-builds/:tenantId/:buildId', async (c) => {
    if (!staffCaller(c)) return refuse(c, 'forbidden', 'forbidden');
    if (!options.sourceBuilds) return refuseStatus(c, 501, 'source builds are not configured');
    const record = await options.sourceBuilds.record(c.req.param('tenantId'), c.req.param('buildId'));
    return record ? c.json(record) : refuse(c, 'not_found', 'no such build');
  });

  // -- following an accepted deploy (#2951) ------------------------------------
  // Where a build the deploy route accepted has got to, for the client that pushed it. Not the
  // build's record above, which carries what the build printed and is staff's: the answer a
  // waited-for deploy would have given, once there is one. The tenant is the builder's own, never
  // asked; staff name it, as the 202 they were answered does. A build of another vertical reads as
  // none, and so does one another tenant's builder keeps, since only the named tenant's is asked.
  app.get('/verticals/:slug/deploy/:buildId', async (c) => {
    if (!options.sourceBuilds) return refuseStatus(c, 501, 'source builds are not configured');
    const p = c.get('principal');
    const buildId = c.req.param('buildId');
    let tenantId: string;
    let slug: string;
    if (p.kind === 'builder') {
      tenantId = p.tenantId;
      slug = effectiveSlug(p, c.req.param('slug'));
    } else if (staffCaller(c)) {
      const named = c.req.query('tenantId');
      if (!named) return refuse(c, 'validation_failed', 'tenantId is required');
      tenantId = named;
      slug = c.req.param('slug');
    } else {
      return refuse(c, 'forbidden', 'forbidden');
    }
    const record = await options.sourceBuilds.record(tenantId, buildId);
    if (!record || (record.slug !== null && record.slug !== slug)) return refuse(c, 'not_found', 'no such build');
    let progress: SourceDeployProgress;
    if (record.outcome === 'building') {
      progress = { state: 'building', buildId };
    } else if (record.outcome === 'built' && !record.published) {
      progress = { state: 'publishing', buildId };
    } else if (record.outcome === 'built' && record.published) {
      const { versionId, dataLoss, warnings } = record.published;
      const version = await c.var.admin.getVersion(c.get('actor'), versionId, record.slug ?? slug);
      progress = version
        ? { state: 'published', buildId, release: { ...version, ...(dataLoss ? { dataLoss } : {}), ...(warnings?.length ? { warnings } : {}) } }
        : { state: 'failed', buildId, detail: `the build published version ${versionId}, which the registry no longer holds (build ${buildId})` };
    } else if (record.outcome === 'failed') {
      progress = { state: 'failed', buildId, detail: record.detail ?? `the build failed (build ${buildId})` };
    } else {
      // The record's own account of an interruption may be the runtime's text, which is staff's.
      progress = { state: 'failed', buildId, detail: `the build stopped before it finished and was not started again (build ${buildId})` };
    }
    return c.json(progress);
  });

  // -- accepted source builds (#2951): a build that runs with nobody waiting -----
  // A pinned revision or a submitted snapshot, accepted and answered with the id its record above is
  // read by. The builder keeps a snapshot before it answers, so the caller is not needed again, a
  // restart after a reset included. Once built, the builder hands its release to the route below,
  // which publishes and meters it as the deploy route does. Staff only: what a tenant drives reaches
  // the same acceptance through the deploy route, when its client asks for an answer at once.
  app.post('/verticals/:slug/builds', async (c) => {
    if (!staffCaller(c)) return refuse(c, 'forbidden', 'forbidden');
    if (!options.sourceBuilds?.accept) return refuseStatus(c, 501, 'accepted source builds are not configured');
    // A snapshot can be tens of MB: read past Hono's body cache, as the deploy route does.
    let input: SourceBuildRequest | undefined = sourceBuildRequest.parse(JSON.parse(await c.req.raw.text()));
    const pin = input.tenant;
    if (!pin) return refuse(c, 'validation_failed', 'tenant is required');
    const tenant = (await c.var.admin.listTenants(c.get('actor'))).find((t) => t.id === pin || t.slug === pin);
    if (!tenant) return refuse(c, 'not_found', 'unknown workspace');
    const bare = c.req.param('slug');
    const slug = bare.startsWith(`${tenant.slug}/`) || await ownerOf(c.var.admin, c.get('actor'), bare) === tenant.id ? bare : `${tenant.slug}/${bare}`;
    verticalSlug.parse(slug);
    const owner = await ownerOf(c.var.admin, c.get('actor'), slug);
    if (owner !== undefined && owner !== tenant.id) return refuse(c, 'forbidden', 'forbidden');
    const accepting = options.sourceBuilds.accept(tenant.id, slug, input);
    input = undefined;
    const { buildId } = await interruptedFiled(c, accepting, { operation: 'build.accept', stage: 'interrupted', vertical: slug, tenantId: tenant.id });
    return c.json({ buildId, tenantId: tenant.id, slug, record: `/builder-builds/${encodeURIComponent(tenant.id)}/${encodeURIComponent(buildId)}` }, 202);
  });

  // An accepted build's release, handed over by the builder once built (#2951). The builder's own
  // call, on the platform's service token: the build was accepted above for this tenant and slug,
  // and the form carries them back, with the release the deploy route would have received from a
  // waited-for build. From here it is that route's half after the build (`publishRelease`): the same
  // checks, upload, registration and admission. The minutes are metered first, as the deploy route
  // meters a release before judging it: the build ran, whatever admission makes of it.
  //
  // The builder repeats the hand-over until it has an answer, so a repeat is the expected case,
  // not an error: `recordBuildUsage` writes once per build id, and a release this build already
  // published is answered with that version (200, `replayed`) instead of a second upload.
  app.post('/verticals/:slug/builds/:buildId/release', async (c) => {
    if (!staffCaller(c)) return refuse(c, 'forbidden', 'forbidden');
    if (!options.deployVertical) return refuseStatus(c, 501, 'deploy is not configured on this control plane');
    const slug = c.req.param('slug');
    const buildId = c.req.param('buildId');
    verticalSlug.parse(slug);
    let form: FormData;
    try {
      form = await c.req.raw.formData();
    } catch {
      return refuse(c, 'validation_failed', 'expected the release as multipart form data');
    }
    const tenantId = form.get('tenant');
    if (typeof tenantId !== 'string' || !tenantId) return refuse(c, 'validation_failed', 'tenant is required');
    if (!(await c.var.admin.getTenant(c.get('actor'), tenantId as TenantId))) return refuse(c, 'not_found', 'unknown workspace');
    const resultPart = form.get('buildResult');
    let decoded: unknown = null;
    try { decoded = typeof resultPart === 'string' ? JSON.parse(resultPart) : null; } catch { /* refused below */ }
    const result = sourceBuildResult.safeParse(decoded);
    if (!result.success) return refuse(c, 'validation_failed', 'the release carries no valid build result');
    form.delete('buildResult');
    const requested = form.get('requestedVersion');
    form.delete('requestedVersion');
    const rawManifest = form.get('manifest');
    let builtBy: unknown;
    let label: unknown;
    try {
      const parsed = typeof rawManifest === 'string' ? JSON.parse(rawManifest) as { build?: { id?: unknown }; version?: unknown } : null;
      builtBy = parsed?.build?.id;
      label = parsed?.version;
    } catch { /* refused below */ }
    // The manifest names the build that made it (D-66), and only that build may hand it over.
    if (builtBy !== buildId || (result.data.usage && result.data.usage.buildId !== buildId)) {
      return refuse(c, 'validation_failed', `the release was not built by build ${buildId}`);
    }
    if (result.data.usage) {
      // A metering failure never refuses the release, as on the deploy route.
      try {
        await c.var.admin.recordBuildUsage({ ...result.data.usage, tenantId: tenantId as TenantId, vertical: slug, at: new Date().toISOString() });
      } catch (e) {
        console.error('source-build.usage-unrecorded', { buildId }, e);
      }
    }
    const built: BuiltSource = { form, ...result.data };
    const replayed = typeof label === 'string' ? await versionPublishedBy(c, slug, label, buildId) : undefined;
    if (replayed) {
      return c.json({ ...replayed, projectId: built.projectId, revision: built.revision, dataLoss: built.dataLoss, replayed: true }, 200);
    }
    return publishRelease(c, form, { bare: slug, built, ...(typeof requested === 'string' && requested ? { requestedVersion: requested } : {}) });
  });

  // -- sweep runs (#1232): the durable record of what a sweep pass touched -------
  // Staff read fleet-wide (the console's later view); a builder's tenant is forced
  // from the principal, the /ops-failures posture exactly.
  app.get('/sweep-runs', async (c) => {
    const p = c.get('principal');
    const filter = sweepRunsQuery.parse({
      kind: c.req.query('kind'),
      unit: c.req.query('unit'),
      outcome: c.req.query('outcome'),
      tenantId: confinedTenant(p) ?? c.req.query('tenantId'),
      scopeId: c.req.query('scopeId'),
      vertical: c.req.query('vertical'),
      connectionId: c.req.query('connectionId'),
      since: c.req.query('since'),
      until: c.req.query('until'),
      limit: c.req.query('limit'),
      cursor: c.req.query('cursor'),
      order: c.req.query('order'),
    });
    // K-70: the window from the directory, history before it from the lake when the switch says so.
    const page = await readDirectoryHistory(
      adminLogHistoryDeps(c.var.admin, c.get('actor')),
      SWEEP_RUN_HISTORY,
      filter as Parameters<typeof c.var.admin.listSweepRuns>[1] & { limit: number },
      (f) => c.var.admin.listSweepRuns(c.get('actor'), f),
    );
    return c.json(historyPageOf(page, filter.limit, (e) => e.id));
  });

  // -- the replay lever (#1705 PR 3): move a consumer's watermark on one edge ----
  // Staff (the console) and a tenant credential (the dashboard, for someone who may manage the
  // tenant's apps) may pull it: the edge is between two of the tenant's own apps, and what a
  // replay runs lands in the tenant's own scope. The peer switch's posture, for that reason.
  // Builders may not: this route is absent from BUILDER_ROUTES, which is default-deny.
  //
  // The acknowledgement is refused HERE with the sentence it stands for, rather than left to a
  // Zod message about a literal. The person pulling the lever has to be told, in words, that a
  // replay runs handlers again and repeats what they send or call outside the app.
  app.post('/tenants/:tenantId/scopes/:scopeId/import-cursor', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const scopeId = scopeIdSchema.parse(c.req.param('scopeId'));
    const pin = confinedTenant(c.get('principal'));
    if (pin !== null && pin !== tenantId) return refuse(c, 'forbidden', 'forbidden');
    const raw: unknown = await c.req.json().catch(() => ({}));
    const refused = importCursorAcknowledgementMissing(raw);
    if (refused) return refuse(c, 'validation_failed', refused);
    const move = importCursorMove.parse(raw);
    const actor = c.get('actor');
    // K-3 first, so a scope of another tenant reads as absent before anything is reached.
    if (!(await c.var.admin.getScopeRecord(actor, tenantId, scopeId))) {
      return refuse(c, 'not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
    }
    return c.json(await c.var.admin.moveImportCursor(actor, tenantId, scopeId, move));
  });

  // -- edge health (#1705 PR 3): where each cross-vertical edge of one tenant stands -
  // Read live, through the phase's own reach, so it cannot disagree with the next pass about
  // which edges exist. Staff and the tenant's own credential, tenant-pinned (the dashboard shows
  // a tenant its own apps' edges). Builders may not: absent from BUILDER_ROUTES. `?scopeId=`
  // narrows it to one scope's edges, so a per-app view asks nothing about the rest.
  app.get('/tenants/:tenantId/cross-vertical/edges', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    const pin = confinedTenant(c.get('principal'));
    if (pin !== null && pin !== tenantId) return refuse(c, 'forbidden', 'forbidden');
    const focus = c.req.query('scopeId');
    return c.json(
      await crossVerticalHealth(c.var.host, {
        actor: c.get('actor'),
        tenantId,
        ...(focus ? { focus: scopeIdSchema.parse(focus) } : {}),
        ...(options.crossVertical ? { crossVertical: options.crossVertical } : {}),
      }),
    );
  });

  // -- issues (#1233): failures grouped by fingerprint, with a lifecycle --------
  // Staff-only (absent from BUILDER_ROUTES): an issue is a fleet-scoped aggregate
  // with no tenant column, so the forced-filter posture cannot narrow it — a
  // builder's per-app view derives from their tenant-forced /ops-failures instead.
  app.get('/issues', async (c) => {
    const filter = issuesQuery.parse({
      status: c.req.query('status'),
      operation: c.req.query('operation'),
      code: c.req.query('code'),
      limit: c.req.query('limit'),
    });
    const entries = await c.var.admin.listIssues(c.get('actor'), filter as Parameters<typeof c.var.admin.listIssues>[1]);
    // No cursor, deliberately — see issuesQuery. `entries` alone, so a client
    // never walks a continuation that cannot exist.
    return c.json({ entries });
  });

  // The staff verdict on one issue: resolve, ignore, or reopen. `regressed` is
  // ingest's word and the input schema refuses it. 404 for an unknown fingerprint
  // rather than an invented row.
  app.put('/issues/status', async (c) => {
    const input = issueStatusUpdate.parse(await c.req.json());
    const updated = await c.var.admin.setIssueStatus(c.get('actor'), input.fingerprint, input.status);
    if (!updated) return refuse(c, 'not_found', 'unknown issue fingerprint');
    return c.json(updated);
  });

  // -- findings (#1748): the tenant inbox, with a lifecycle and suppress rules ----
  // Staff read the fleet; a tenant credential's tenant is forced from the principal, the
  // /ops-failures posture. Builders never reach any of these (absent from BUILDER_ROUTES): a
  // finding is the tenant's, not the vertical author's.
  app.get('/findings', async (c) => {
    const filter = findingsQuery.parse({
      tenantId: confinedTenant(c.get('principal')) ?? c.req.query('tenantId'),
      status: c.req.query('status'),
      kind: c.req.query('kind'),
      limit: c.req.query('limit'),
      cursor: c.req.query('cursor'),
    });
    const entries = await c.var.admin.listFindings(c.get('actor'), filter);
    return c.json(pageOf(entries, filter.limit ?? FINDINGS_LIMIT_DEFAULT, findingCursorOf));
  });

  // A verdict: acknowledge, resolve or reopen. Keyed on the tenant in the path as well as the id,
  // so another tenant's finding is a 404, never a write.
  app.put('/tenants/:tenantId/findings/:id/status', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    if (outsideTenant(c.get('principal'), tenantId)) return refuse(c, 'forbidden', 'forbidden');
    const { status } = findingStatusUpdate.parse(await c.req.json());
    const updated = await c.var.admin.setFindingStatus(c.get('actor'), tenantId, c.req.param('id'), status);
    if (!updated) return refuse(c, 'not_found', 'unknown finding');
    return c.json(updated);
  });

  app.get('/tenants/:tenantId/finding-rules', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    if (outsideTenant(c.get('principal'), tenantId)) return refuse(c, 'forbidden', 'forbidden');
    const filter = findingRulesQuery.parse({ active: c.req.query('active'), limit: c.req.query('limit') });
    const entries = await c.var.admin.listFindingRules(c.get('actor'), tenantId, filter);
    return c.json({ entries });
  });

  // Suppress with a rule: a scope plus an expiry, audited. 201 with the rule and how many
  // findings it suppressed at once.
  app.post('/tenants/:tenantId/finding-rules', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    if (outsideTenant(c.get('principal'), tenantId)) return refuse(c, 'forbidden', 'forbidden');
    const input = findingRuleInput.parse(await c.req.json());
    return c.json(await c.var.admin.createFindingRule(c.get('actor'), tenantId, input), 201);
  });

  app.delete('/tenants/:tenantId/finding-rules/:ruleId', async (c) => {
    const tenantId = tenantIdSchema.parse(c.req.param('tenantId'));
    if (outsideTenant(c.get('principal'), tenantId)) return refuse(c, 'forbidden', 'forbidden');
    const revoked = await c.var.admin.revokeFindingRule(c.get('actor'), tenantId, c.req.param('ruleId'));
    if (!revoked) return refuse(c, 'not_found', 'unknown finding rule');
    return c.json(revoked);
  });

  // -- model usage (#1054): meter 3, the one D-30 could not compute -------------
  // The ledger the `model-usage` intents drain into. Staff-only: the tenant-facing
  // read is the vertical's own usage screen over its metering engine; this is the
  // platform's copy, the one an invoice reconciles against.
  app.get('/model-usage', async (c) => {
    const filter = modelUsageQuery.parse({
      tenantId: c.req.query('tenantId'),
      scopeId: c.req.query('scopeId'),
      vertical: c.req.query('vertical'),
      model: c.req.query('model'),
      since: c.req.query('since'),
      until: c.req.query('until'),
      limit: c.req.query('limit'),
      cursor: c.req.query('cursor'),
      order: c.req.query('order'),
    });
    // K-70: the window from the directory, history before it from the lake when the switch says so.
    const page = await readDirectoryHistory(
      adminLogHistoryDeps(c.var.admin, c.get('actor')),
      MODEL_USAGE_HISTORY,
      filter as Parameters<typeof c.var.admin.listModelUsage>[1] & { limit: number },
      (f) => c.var.admin.listModelUsage(c.get('actor'), f),
    );
    return c.json(historyPageOf(page, filter.limit, (e) => e.id));
  });

  // The door for a model call that runs in no tenant's scope, so no intent can carry it to the
  // drain: a builder turn runs in the studio's own scope and is spent on the tenant's behalf.
  // Staff only, on neither allowlist: this writes a bill, so a tenant cannot reach it, and a
  // line for a tenant the directory does not hold has nobody to reconcile against.
  app.post('/model-usage', async (c) => {
    if (c.get('principal').kind !== 'staff') return refuse(c, 'forbidden', 'forbidden');
    const input = modelUsageRecord.parse(await c.req.json());
    if (!(await c.var.admin.getTenant(c.get('actor'), input.line.attribution.tenant))) {
      return refuse(c, 'not_found', 'no such tenant');
    }
    return c.json(await c.var.admin.recordModelUsage(input));
  });

  // Folded per (tenant, vertical, model) with the platform's margin applied at read
  // time. Nothing is stored by the read: D-30's "meter, don't bill" holds.
  app.get('/model-usage/summary', async (c) => {
    const q = modelUsageSummaryQuery.parse({
      tenantId: c.req.query('tenantId'),
      since: c.req.query('since'),
      until: c.req.query('until'),
    });
    const now = new Date();
    const since = q.since ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const until = q.until ?? now.toISOString();
    // #3316: each line at the model-calls row in force for its tenant on its day; the summary's
    // `marginPercent` is the platform's rate on the window's last day.
    const markup = await markupScheduleFor(c.var.admin, c.get('actor'), q.tenantId);
    const summary = await c.var.admin.summarizeModelUsage(
      c.get('actor'),
      { ...(q.tenantId ? { tenantId: q.tenantId } : {}), since, until },
      platformModelMargin(markup, until),
      {
        ...(markup ? { markup } : {}),
        ...(options.reviewUsage?.zeroRated ? { zeroRatedScopes: [options.reviewUsage.scope] } : {}),
      },
    );
    return c.json(summary);
  });

  // -- the markup schedule (#3316, Pricing) -------------------------------------
  // What a tenant is charged over cost: a default plus overrides per tenant, billed dimension and
  // kind, dated and never edited. Staff only, on neither allowlist: a tenant sees prices, never the
  // markup behind them. Every row added is a `setMarkup` admin row, committed with it.
  app.get('/markup-schedule', async (c) => {
    if (c.get('principal').kind !== 'staff') return refuse(c, 'forbidden', 'forbidden');
    const { tenantId } = z.object({ tenantId: tenantIdSchema.optional() }).parse({ tenantId: c.req.query('tenantId') });
    const rows = await markupScheduleFor(c.var.admin, c.get('actor'), tenantId);
    if (!rows) throw new ControlPlaneError(501, 'this control plane keeps no markup schedule');
    return c.json({ rows });
  });

  app.post('/markup-schedule', async (c) => {
    if (c.get('principal').kind !== 'staff') return refuse(c, 'forbidden', 'forbidden');
    if (!c.var.admin.setMarkup) throw new ControlPlaneError(501, 'this control plane keeps no markup schedule');
    const input = markupRowInput.parse(await c.req.json());
    if (input.tenantId && !(await c.var.admin.getTenant(c.get('actor'), input.tenantId))) {
      return refuse(c, 'not_found', 'no such tenant');
    }
    return c.json(await c.var.admin.setMarkup(c.get('actor'), input), 201);
  });

  // #1054: the ledger against what Cloudflare saw, per closed UTC day and per (tenant, scope, model).
  // Staff-only, like the ledger it reads, and computed on every request: nothing is stored. The
  // scheduled pass files each day's findings once; this is where a person reads the whole day.
  // Gateway analytics answer for about two months, so a day older than that reads as gateway-free.
  app.get('/model-usage/reconciliation', async (c) => {
    const recon = options.modelReconciliation;
    if (!recon) throw new ControlPlaneError(501, 'this control plane does not read Cloudflare analytics');
    const q = modelReconciliationQuery.parse({ since: c.req.query('since'), until: c.req.query('until') });
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.parse(`${today}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);
    const since = q.since ?? q.until ?? yesterday;
    const until = q.until ?? (q.since && q.since > yesterday ? q.since : yesterday);
    if (since > until) return refuse(c, 'validation_failed', '`since` is after `until`');
    if (until >= today) return refuse(c, 'validation_failed', 'only closed UTC days reconcile: `until` must be before today');
    const days = daysBetween(since, until);
    if (days.length > MODEL_RECONCILIATION_MAX_DAYS) {
      return refuse(c, 'validation_failed', `at most ${MODEL_RECONCILIATION_MAX_DAYS} days per read`);
    }
    const result = await reconcileModelDays(
      { admin: c.var.admin, actor: c.get('actor'), reader: recon.reader, gatewayProviders: recon.gatewayProviders },
      days,
    );
    return c.json(modelReconciliation.parse({ since, until, days: result }));
  });

  // -- store-driver releases (D-63, #2300) ----------------------------------------
  // Staff only: none of these is on the builder or the tenant allowlist. A write is also made by a
  // person: `humanStaffActor` must name the same actor from a human staff sign-in, so the
  // automation token, which resolves to a staff actor as well, publishes nothing.
  const registeredDriver = (driver: string): StoreDriverRegistration => {
    const registration = (options.storeDrivers ?? STORE_DRIVERS).find((k) => k.driver === driver);
    if (!registration) throw new ControlPlaneError(403, `scope store driver '${driver}' is not registered`);
    return registration;
  };
  const releaseFlow = () => {
    if (!options.storeReleases || !options.ensureScopeStores) {
      throw new ControlPlaneError(501, 'this control plane keeps no store driver releases');
    }
    return { flow: options.storeReleases, ensureScopeStores: options.ensureScopeStores };
  };
  /**
   * A write made by a person, on purpose. The staff session also rides a cookie, which a browser
   * sends on a same-site request a page fires, so these writes take JSON only (a form or a
   * `text/plain` beacon cannot set it without a CORS preflight, 415) and refuse a request a
   * browser marks as from another origin (403). A request with neither header is the CLI's.
   */
  const staffPerson = async (c: Context<{ Variables: Vars }>, words: { readonly write: string; readonly person: string }): Promise<PlatformActorId> => {
    const origin = c.req.header('origin');
    const site = c.req.header('sec-fetch-site');
    if ((origin && origin !== new URL(c.req.url).origin) || (site && site !== 'same-origin' && site !== 'none')) {
      throw new ControlPlaneError(403, `${words.write} is not taken from another origin`);
    }
    const actor = c.get('actor');
    const person = options.humanStaffActor ? await options.humanStaffActor(c.req.raw) : null;
    if (!person || person !== actor) {
      throw new ControlPlaneError(403, `${words.person}: this takes a staff sign-in, not a service token`);
    }
    return actor;
  };
  const byAPerson = async (
    c: Context<{ Variables: Vars }>,
    words: { readonly write: string; readonly person: string } = { write: 'a store driver release write', person: 'a store driver release is published by a person' },
  ): Promise<PlatformActorId> => {
    if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) {
      throw new ControlPlaneError(415, `${words.write} takes application/json`);
    }
    return staffPerson(c, words);
  };
  const approvalWords = { write: 'a store driver release approval', person: 'a store driver release is approved by a person' };
  const revokeWords = { write: 'a store driver release revoke', person: 'a store driver release is revoked by a person' };
  const statusWords = { write: 'store driver release status', person: 'store driver release status is read by a person' };
  const nonPrinting = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
  const auditText = z.string().min(1).max(2048).refine((value) => value.trim().length > 0 && !nonPrinting.test(value),
    { message: 'must be printable text' });
  const reviewEvidence = z.object({ met: z.boolean(), evidence: auditText }).strict();
  const checkedEvidence = z.object({ checked: z.literal(true), evidence: auditText }).strict();
  // D-66 stores the reviewer's exact references: one HTTPS repository URL and one hex revision.
  const repositoryReference = z.string().min(1).max(1024).refine((value) => {
    if (!value.startsWith('https://') || /[\s\\?#]/u.test(value) || nonPrinting.test(value)) return false;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password &&
        !url.search && !url.hash && url.pathname.split('/').some(Boolean);
    } catch {
      return false;
    }
  }, { message: 'a source repository is an HTTPS URL with a host and path' });
  const sourceCommit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, { message: 'a source commit is 40 or 64 lowercase hex characters' });
  // The release entry loads a Python class by identifier; catalog names keep their existing
  // fixed-label grammar and additionally exclude characters that cannot safely appear in audit.
  const approvalClassName = z.string().min(1).max(256).regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
  const approvalOperation = storeCatalogOperation.refine((name) => !nonPrinting.test(name));
  const approvalBody = z.object({
    reason: auditText,
    sourceReferences: z.array(z.object({ repository: repositoryReference, commit: sourceCommit }).strict()).min(1).max(64),
    isolationReview: z.object({
      separateScriptPerTenant: reviewEvidence,
      noOutboundAccess: reviewEvidence,
      envelopeVerifiedOutsideDriver: reviewEvidence,
      envelopeChecked: checkedEvidence,
      reservedOperationsChecked: checkedEvidence,
      noModuleStateChecked: checkedEvidence,
    }).strict(),
    schema: z.number().int().min(0),
    // #3175: the level-0 foundation version the release brings, beside its schema; left out by a
    // driver with none. Fixed at the first approval of the bytes, like the schema.
    foundation: z.number().int().min(0).optional(),
    className: approvalClassName,
    operations: z.array(approvalOperation).max(256),
  }).strict();
  const revokeBody = z.object({ reason: auditText, emergency: z.boolean().optional() }).strict();
  const approvalPathParts = new Set([
    'reason', 'sourceReferences', 'repository', 'commit', 'isolationReview', 'separateScriptPerTenant',
    'noOutboundAccess', 'envelopeVerifiedOutsideDriver', 'envelopeChecked', 'reservedOperationsChecked',
    'noModuleStateChecked', 'met', 'checked', 'evidence', 'schema', 'foundation', 'className', 'operations', 'emergency',
  ]);
  const issueCodes: Record<string, string> = {
    unrecognized_keys: 'unrecognized_key', invalid_type: 'invalid_type', too_small: 'out_of_range',
    too_big: 'out_of_range', invalid_format: 'invalid_format', custom: 'invalid_value',
  };
  const safeIssue = (issue: z.ZodIssue): string => {
    const knownPath = issue.path.every((part) =>
      (typeof part === 'number' && Number.isSafeInteger(part) && part >= 0) ||
      (typeof part === 'string' && approvalPathParts.has(part)));
    const path = knownPath && issue.path.length ? issue.path.join('.') : '(body)';
    return `${path}: ${issueCodes[issue.code] ?? 'invalid_value'}`;
  };
  const releaseSha = (value: string): string => {
    if (!/^[0-9a-f]{64}$/.test(value)) throw new ControlPlaneError(422, 'a release sha256 is 64 lowercase hex characters');
    return value;
  };
  const parseApprovalBody = (raw: unknown) => {
    const parsed = approvalBody.safeParse(raw);
    if (!parsed.success) throw new ControlPlaneError(422, `not a store driver approval: ${parsed.error.issues.map(safeIssue).join('; ')}`);
    return parsed.data;
  };
  const parseRevokeBody = (raw: unknown) => {
    const parsed = revokeBody.safeParse(raw);
    if (!parsed.success) throw new ControlPlaneError(422, `not a store driver revoke: ${parsed.error.issues.map(safeIssue).join('; ')}`);
    return parsed.data;
  };
  // Whether the release is stored, approved and keeps the schema is judged inside
  // `runStoreDriverRollout`, under its exclusive hold (D-65), never here before it.
  const rollOut = async (
    c: Context<{ Variables: Vars }>,
    registration: StoreDriverRegistration,
    sha256: string,
    action: 'rollout' | 'rollback',
  ) => {
    const { flow, ensureScopeStores } = releaseFlow();
    const actor = c.get('actor');
    const loadRelease = storedReleaseLoader({ admin: c.var.admin, actor, bytes: flow.bytes });
    const result = await runStoreDriverRollout({
      admin: c.var.admin,
      actor,
      registration,
      sha256,
      action,
      ensure: async (input) => {
        const result = await ensureScopeStores({ ...input, loadRelease });
        return result ? result.uploaded > 0 : true;
      },
      ensureCanary: (to, approvals) => flow.ensureCanary({ driver: registration.driver, to, loadRelease, approvals }),
      callCanary: flow.callCanary,
    });
    return c.json(result, result.complete ? 200 : 202);
  };

  /** Where the platform's rebuild of every script of the driver stands (#2309), if it rebuilds them. */
  const rebuildView = async (admin: HostAdmin, actor: PlatformActorId, driver: string, known?: string) => {
    const fingerprint = known ?? (await options.storeReleases?.fingerprint?.());
    if (!fingerprint) return undefined;
    const [walk, declared] = await Promise.all([admin.storeDriverRebuild(actor, driver), admin.storeDriverDeclarations(actor, driver)]);
    const verticals = [...new Set([...declared.verticals.map((v) => v.vertical), ...declared.unreadable])].sort();
    return { fingerprint, ...storeRebuildStatus(walk, fingerprint, verticals, options.storeReleases?.settleMs), walk: walk ?? null };
  };

  // The scope-store registry a push is judged by, for ONE vertical (#2813): `?vertical=` is the slug the
  // push deploys as, required (bare, or already prefixed with the caller's own workspace). Every registration comes back, with `verticals` reduced to
  // `[vertical]` when it serves that vertical and `[]` when it does not (omitted when it serves
  // every one), so the CLI's own check can say "does not serve" and no other vertical's slug is
  // read. "Serves" is judged for the registry id the deploy forms (`<tenant>/<name>` for a builder
  // or a pinned staff push), the same one `ensureScopeStoresOf` judges. The staff-only
  // `/store-drivers/:driver` below is the driver's release state and stays as it was.
  app.get('/store-drivers', async (c) => {
    const parsed = verticalSlug.safeParse(c.req.query('vertical'));
    if (!parsed.success) return refuse(c, 'validation_failed', 'vertical is required: the slug the push deploys as');
    const vertical = parsed.data;
    const p = c.get('principal');
    const pin = c.req.header(TENANT_HEADER)?.trim();
    let id = effectiveSlug(p, vertical);
    if (p.kind !== 'builder' && pin) {
      // The pinned-staff branch of the deploy's own slug derivation (`POST /verticals/:slug/deploy`).
      const workspace = (await c.var.admin.listTenants(c.get('actor'))).find((t) => t.slug === pin || t.id === pin);
      if (!workspace) return refuse(c, 'not_found', `unknown workspace '${pin}'`);
      const bareOwner = await ownerOf(c.var.admin, c.get('actor'), vertical);
      id = vertical.startsWith(`${workspace.slug}/`) || bareOwner === workspace.id ? vertical : `${workspace.slug}/${vertical}`;
    }
    const drivers = (options.storeDrivers ?? STORE_DRIVERS).map((d) =>
      d.verticals ? { ...d, verticals: storeDriverServesVertical(d, id) ? [vertical] : [] } : d,
    );
    return c.json({ drivers });
  });

  app.get('/store-drivers/:driver', async (c) => {
    await staffPerson(c, statusWords);
    const registration = registeredDriver(c.req.param('driver'));
    const [state, approvals] = await Promise.all([
      c.var.admin.storeDriverState(c.get('actor'), registration.driver),
      readStoreDriverApprovals(c.var.admin, c.get('actor'), registration),
    ]);
    const rebuild = await rebuildView(c.var.admin, c.get('actor'), registration.driver);
    // `pins` stays for released CLIs (RFC §5 step 3): the releases a move may go to now, one per live approval.
    const pins = approvals.records
      .filter((a) => liveApprovalOf(approvals, a.sha256) === a)
      .map((a) => ({ sha256: a.sha256, sourceCommit: a.sourceCommit, schema: a.schema, foundation: a.foundation }));
    return c.json({ driver: registration.driver, pins, approvals: approvals.records, ...state, ...(rebuild ? { rebuild } : {}) });
  });

  // Store a release's bytes, before or after a person approves them (D-65). Idempotent per bundle.
  app.put('/store-drivers/:driver/releases', async (c) => {
    const registration = registeredDriver(c.req.param('driver'));
    const actor = await byAPerson(c);
    const { flow } = releaseFlow();
    const body = await readCappedJson(c.req.raw, STORE_RELEASE_REQUEST_MAX_BYTES);
    const release = await storeDriverRelease({ admin: c.var.admin, actor, bytes: flow.bytes, driver: registration.driver, body });
    const live = liveApprovalOf(await readStoreDriverApprovals(c.var.admin, actor, registration), release.sha256);
    const approved = live !== undefined && live.sourceCommit === release.sourceCommit;
    // `pinned` stays beside `approved` for released CLIs, meaning the same (RFC §5 step 3).
    return c.json({ release, pinned: approved, approved }, 201);
  });

  // The approval is a second, person-only write over bytes the platform already named by digest.
  app.post('/store-drivers/:driver/releases/:sha256/approvals', async (c) => {
    const registration = registeredDriver(c.req.param('driver'));
    const actor = await byAPerson(c, approvalWords);
    const sha256 = releaseSha(c.req.param('sha256'));
    const body = parseApprovalBody(await readCappedJson(c.req.raw, 64 * 1024));
    // Refused here, not only by the readers (D-65 §3): a row its basis does not admit could never
    // run, yet as a live approval it would hold the one slot a corrected approval needs. Fixed text,
    // no input echoed.
    if (!storeDriverBasisAdmits(registration.isolationBasis, body.sourceReferences)) {
      throw new ControlPlaneError(422, 'not a store driver approval: sourceReferences: outside_isolation_basis');
    }
    const flow = options.storeReleases;
    if (!flow) throw new ControlPlaneError(501, 'this control plane cannot read stored release bytes for approval');
    const approval = await approveStoredDriverRelease({ admin: c.var.admin, actor, bytes: flow.bytes, driver: registration.driver, sha256, approval: body });
    const state = await c.var.admin.storeDriverState(actor, registration.driver);
    const approvals = state.current ? await c.var.admin.storeDriverApprovals(actor, registration.driver) : [];
    // The current release's approval facts, revoked or not: they are fixed at its first approval.
    const current = state.current ? approvals.find((a) => a.sha256 === state.current!.sha256) : undefined;
    return c.json({ approval, currentSchema: current?.schema ?? null, currentFoundation: current?.foundation ?? null }, 201);
  });

  app.post('/store-drivers/:driver/releases/:sha256/revoke', async (c) => {
    const registration = registeredDriver(c.req.param('driver'));
    const actor = await byAPerson(c, revokeWords);
    const sha256 = releaseSha(c.req.param('sha256'));
    const body = parseRevokeBody(await readCappedJson(c.req.raw, 8 * 1024));
    const flow = options.storeReleases;
    if (!body.emergency && !flow?.readScriptRelease) {
      throw new ControlPlaneError(501, 'this control plane cannot read store script releases for a guarded revoke');
    }
    const result = await runStoreDriverRevoke({
      admin: c.var.admin,
      actor,
      driver: registration.driver,
      sha256,
      reason: body.reason,
      emergency: body.emergency === true,
      readScriptRelease: flow?.readScriptRelease ?? (async () => ({ exists: false })),
      ensureCanary: async (to) => {
        if (!flow) throw new ControlPlaneError(501, 'this control plane cannot move the store canary');
        const loadRelease = storedReleaseLoader({ admin: c.var.admin, actor, bytes: flow.bytes });
        // Called under the revoke's exclusive hold, so the approvals read here are the ones it judges.
        const approvals = await readStoreDriverApprovals(c.var.admin, actor, registration);
        await flow.ensureCanary({ driver: registration.driver, to, loadRelease, approvals });
      },
    });
    return c.json(result, result.complete ? 200 : 202);
  });

  // Roll a stored, approved release out: the canary, then every vertical that ever declared the
  // driver. Posting the same release again converges a rollout that stopped.
  app.post('/store-drivers/:driver/rollouts', async (c) => {
    const registration = registeredDriver(c.req.param('driver'));
    await byAPerson(c);
    const { sha256 } = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict().parse(await c.req.json());
    return rollOut(c, registration, sha256, 'rollout');
  });

  // Return to the immediately previous good release (D-63), never further and never a guess. After
  // a rollout that ended diverged, that is the current good release itself: undoing the bad
  // rollout converges every script back on the release the fleet was healthy on (kernel
  // `storeDriverStateIn`, `rollbackTarget`).
  app.post('/store-drivers/:driver/rollback', async (c) => {
    const registration = registeredDriver(c.req.param('driver'));
    await byAPerson(c);
    const { current, rollbackTarget } = await c.var.admin.storeDriverState(c.get('actor'), registration.driver);
    if (!current || !rollbackTarget) throw new ControlPlaneError(409, `driver '${registration.driver}' has no previous good release to roll back to`);
    return rollOut(c, registration, rollbackTarget, 'rollback');
  });

  // Run a pass of the platform's rebuild of every script of the driver now (#2309): the scheduled
  // pass does the same every quarter hour, and this is for when that is too slow, after a key is
  // revoked. Same lease and hold as the scheduled pass, so the two never walk the driver at once,
  // and a rollout or rollback excludes both. Rebuilds at the release each script runs; moves none.
  app.post('/store-drivers/:driver/rebuild', async (c) => {
    const registration = registeredDriver(c.req.param('driver'));
    const actor = await byAPerson(c);
    // `deployFinished`: the person attests that no control-plane deploy is rolling out, so the walk
    // this run starts proves every script current once done, without waiting out the settle window.
    const text = await c.req.text();
    let raw: unknown = {};
    if (text.trim() !== '') {
      try {
        raw = JSON.parse(text);
      } catch {
        throw new ControlPlaneError(422, 'the body is not JSON');
      }
    }
    const body = z.object({ deployFinished: z.boolean().optional() }).strict().parse(raw);
    const { flow, ensureScopeStores } = releaseFlow();
    if (!flow.fingerprint) throw new ControlPlaneError(501, 'this control plane does not rebuild store scripts');
    let fingerprint: string | undefined;
    let ran: Omit<StoreDriverRebuildPass, 'rebuild'> & { deployFinished?: true } = {
      driver: registration.driver,
      outcome: 'error',
      walked: [],
      uploaded: [],
      ...(body.deployFinished ? { deployFinished: true as const } : {}),
    };
    try {
      // Inside the audited path: lists that cannot be read refuse the run, and that refusal is audited too.
      fingerprint = await flow.fingerprint();
      const [pass] = await runStoreFleetRebuild({
        admin: c.var.admin,
        actor,
        drivers: [registration],
        fingerprint,
        bytes: flow.bytes,
        ensure: ensureScopeStores,
        ensureCanary: flow.ensureCanary,
        budget: storeRebuildBudget(STORE_REBUILD_REQUEST_SUBREQUESTS),
        // A person asking re-walks a driver that is done: after a control plane deploy has finished
        // rolling out, that walk is the proof no script kept the older lists.
        reverify: 'always',
        ...(flow.settleMs === undefined ? {} : { settleMs: flow.settleMs }),
        ...(body.deployFinished ? { attestedBy: actor } : {}),
      });
      const { rebuild: _row, ...result } = pass!;
      ran = { ...ran, ...result };
    } catch (e) {
      ran = { ...ran, error: e instanceof Error ? e.message : String(e) };
      throw e;
    } finally {
      // Written however the pass ended, a refused one included: a staff request reached the fleet.
      await c.var.admin.recordStoreDriverRebuildRun(actor, ran);
    }
    if (ran.outcome === 'error') throw new ControlPlaneError(502, `the rebuild of '${registration.driver}' failed: ${ran.error}`);
    const rebuild = (await rebuildView(c.var.admin, actor, registration.driver, fingerprint))!;
    // Scripts remain, or another holder has the driver: post again.
    const again = ran.outcome === 'paused' || ran.outcome === 'held' || ran.outcome === 'busy';
    return c.json({ pass: ran, rebuild }, again ? 202 : 200);
  });

  // RFC wire-signing follow-on 4: one pass of the fleet walk, which brings every script's key lists,
  // audience and state to what this control plane gives now (`runWireWalk`). A person's act; a dry run
  // unless the body says `apply: true`; at most `limit` scripts, from `cursor`, answering where the next
  // pass starts. `release` names held scripts a person has looked at. Audited as `walkWireAuth`
  // however the pass ends. Not to be run while a push or promote of a walked vertical is in flight.
  app.post('/wire-auth/walk', async (c) => {
    const actor = await byAPerson(c, { write: 'a wire walk', person: 'the wire walk is run by a person' });
    const api = options.wireSettings;
    if (!api || !c.var.admin.listWireAuth || !c.var.admin.recordWireAuth || !c.var.admin.recordWireWalk) {
      throw new ControlPlaneError(501, 'this control plane does not walk the fleet’s wire settings');
    }
    const body = z
      .object({
        apply: z.boolean().optional(),
        confirm: z.boolean().optional(),
        cursor: z.string().min(1).max(512).optional(),
        limit: z.number().int().min(1).max(WIRE_WALK_LIMIT_MAX).optional(),
        release: z.array(z.string().min(1).max(255)).max(WIRE_WALK_RELEASE_MAX).optional(),
      })
      .strict()
      .parse(await readCappedJson(c.req.raw, WIRE_WALK_REQUEST_MAX_BYTES));
    const cursor = body.cursor === undefined ? null : parseWireWalkCursor(body.cursor);
    if (body.cursor !== undefined && cursor === null) throw new ControlPlaneError(422, 'the cursor is not one a pass answered');
    const apply = body.apply === true;
    const confirm = body.confirm === true;
    // Before anything is read: the readiness report trusts a record as confirmed only when it was
    // written after the confirming walk began.
    const startedAt = new Date().toISOString();
    // Refused settings give every script nothing, which an applied pass would write as a fleet-wide
    // withdrawal: the pass is refused before it walks anything, dry or applied, and audited as such.
    const refused = await wireSettingsRefusal(options.wireUpload);
    if (refused) {
      await c.var.admin.recordWireWalk(actor, {
        apply, confirm, startedAt, from: body.cursor ?? null, next: null, walked: 0,
        updated: [], held: [], released: [], skipped: [], failed: [],
        refused: `${refused.withheld}: ${refused.reason}`,
      });
      throw new ControlPlaneError(409, `the wire walk is refused: ${refused.withheld}: ${refused.reason}; fix the control plane's setting, then walk`);
    }
    // The pass puts each script's result here as it goes, so a pass that ends in an error is still
    // audited with what it did.
    const walked: WireWalkPass['scripts'][number][] = [];
    let pass: WireWalkPass | null = null;
    let failedWith: string | undefined;
    try {
      pass = await runWireWalk(
        {
          admin: c.var.admin,
          actor,
          settings: options.wireUpload,
          api,
          ...(options.fetchVerticalModules ? { fetchModules: options.fetchVerticalModules } : {}),
          fail: ({ vertical, version, stage, message }) =>
            recordFailure({ actor, operation: 'wire-walk', stage, vertical, ...(version ? { version } : {}), message }),
        },
        { apply, confirm, cursor, limit: body.limit ?? WIRE_WALK_LIMIT_DEFAULT, release: body.release ?? [], sink: walked },
      );
    } catch (error) {
      failedWith = 'the pass stopped on a directory read it could not make; the scripts it walked before are listed';
      throw error;
    } finally {
      // Written however the pass ended: a person reached the fleet, or tried to.
      const named = (pick: (s: WireWalkPass['scripts'][number]) => boolean) => walked.filter(pick).map((s) => s.deploymentRef);
      const why = (action: string) => walked.filter((s) => s.action === action).map((s) => ({ deploymentRef: s.deploymentRef, reason: s.reason ?? action }));
      await c.var.admin.recordWireWalk(actor, {
        apply,
        confirm,
        startedAt,
        from: body.cursor ?? null,
        next: pass?.next ?? null,
        walked: walked.length,
        updated: named((s) => s.action === 'updated'),
        held: named((s) => s.held === true),
        released: named((s) => s.released === true),
        skipped: why('skipped'),
        failed: why('failed'),
        ...(failedWith ? { error: failedWith } : {}),
      });
    }
    return c.json(pass);
  });

  // RFC wire-signing follow-on 4: one page of the readiness report (`wireReadinessReport`): what blocks
  // `signed-only`, a key drop (when the body names one) and the withdrawal of the shared credential.
  // Advisory and read-only: it reads the registry, the capability records and the walk's rows, and
  // nothing else; its record reads leave their access-log rows. A staff sign-in, never a service token.
  // Bounded and resumable like the walk: at most `limit` scripts, from `cursor`, answering `next`.
  app.post('/wire-auth/readiness', async (c) => {
    const actor = await byAPerson(c, { write: 'a wire readiness report', person: 'the wire readiness report is read by a person' });
    if (!c.var.admin.listWireAuth) throw new ControlPlaneError(501, 'this control plane does not keep capability records');
    const body = z
      .object({
        cursor: z.string().min(1).max(512).optional(),
        limit: z.number().int().min(1).max(WIRE_READINESS_LIMIT_MAX).optional(),
        keyDrop: z
          .object({ issuer: z.enum(['router', 'platform']), kid: z.string().min(1).max(256), since: z.unknown().optional() })
          .strict()
          .optional(),
      })
      .strict()
      .parse(await readCappedJson(c.req.raw, WIRE_WALK_REQUEST_MAX_BYTES));
    const cursor = body.cursor === undefined ? null : parseWireWalkCursor(body.cursor);
    if (body.cursor !== undefined && cursor === null) throw new ControlPlaneError(422, 'the cursor is not one a page answered');
    let keyDrop: { issuer: 'router' | 'platform'; kid: string; since: string } | undefined;
    if (body.keyDrop) {
      const since = wireKeyDropSince(body.keyDrop.since, new Date());
      if (typeof since !== 'string') throw new ControlPlaneError(422, since.refused);
      keyDrop = { issuer: body.keyDrop.issuer, kid: body.keyDrop.kid, since };
    }
    return c.json(
      await wireReadinessReport(
        { admin: c.var.admin, actor, settings: options.wireUpload },
        { cursor, from: body.cursor ?? null, limit: body.limit ?? WIRE_READINESS_LIMIT_DEFAULT, ...(keyDrop ? { keyDrop } : {}) },
      ),
    );
  });

  return app;
}

/** The most a wire walk's request body may be: a cursor and up to `WIRE_WALK_RELEASE_MAX` script names. */
const WIRE_WALK_REQUEST_MAX_BYTES = 64 * 1024;

/**
 * The most a release upload's body may be: the decoded cap, as base64 (4 bytes per 3), plus room
 * for the JSON around it. A bigger body is refused (413) before it is read whole.
 */
const STORE_RELEASE_REQUEST_MAX_BYTES = STORE_RELEASE_STORED_MAX_BYTES;

/** A JSON body read to at most `max` bytes: a declared length over it, or a stream past it, is 413. */
async function readCappedJson(request: Request, max: number): Promise<unknown> {
  const declared = Number(request.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > max) throw new ControlPlaneError(413, `the body is over ${max} bytes`);
  if (!request.body) throw new ControlPlaneError(422, 'the body is empty');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new ControlPlaneError(413, `the body is over ${max} bytes`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ControlPlaneError(422, 'the body is not JSON');
  }
}

/**
 * #3365: keep `work` alive past the response where the runtime offers it (`waitUntil`), and let it
 * run unawaited where it does not (a node test's app has no execution context). Never throws.
 */
function afterResponse(c: { executionCtx: { waitUntil(p: Promise<unknown>): void } }, work: Promise<void> | void): void {
  if (!work) return;
  const settled = work.catch(() => undefined);
  try {
    c.executionCtx.waitUntil(settled);
  } catch {
    // No execution context: the work runs unawaited.
  }
}
