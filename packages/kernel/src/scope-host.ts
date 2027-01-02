import type { RestoreScopeOptions } from './load-schema-guard.js';
import type { MembershipCopy, MembershipCopyResult } from './membership-copy.js';
import type { ScopeMembershipChange, ScopeMembershipResult, ScopeMembershipState } from './scope-membership.js';
import type { OrphanSweepReport, OrphanSweepRequest } from './attachment-sweep.js';
import type { ScopeStoreStubOptions, StoreErasureReplay, StoreStub } from './scope-store.js';
import type { ModuleLog } from './module-log.js';
import type { SourceReadMintInput } from './source-read.js';
import type { SourceUploadMintInput } from './source-upload.js';
import type { BoundOperations } from './module-operations.js';
import type { DeliveryRefusal } from './delivery-refusal.js';
import type { ContractBindingTo, ContractBindingsOfTarget, JudgedBinding } from './peer.js';
import type { ScopeRoleHolder } from './scope-role-admin.js';
import type { MoveUnheld } from './scope-move-seal.js';
import type { ScopeCopyBackfillResult, SubjectErasureFence } from './scope-copy-ledger.js';
import type { ScriptHolds } from './script-holds.js';
import type { VerticalScopeStore } from './vertical-scope-stores.js';
import type { DeploymentWireAuthFilter, DeploymentWireAuthInput, WireDownChannelRecord, WireWalkAudit } from './deployment-wire-auth.js';
import type { WireWalkPassRecord } from './wire-walk-passes-record.js';
import type { OutsideConnectorReleaseFilter, OutsideConnectorReleaseRecord } from './outside-connector-release-record.js';
import type { StudioAdmissionRecord } from './studio-admission-record.js';
import type { PassReceiptPriorRecord } from './pass-receipt-record.js';
import type { StoreDriverAttestationRecord, StoreDriverGoodRolloutRecord } from './store-driver-deploy-record.js';
import type { StoreDriverApprovalRecord, StoreDriverHoldMode, StoreDriverRebuildFailure, StoreDriverRebuildRecord, StoreDriverReleaseRecord, StoreDriverRevokeWalkRecord, StoreDriverRolloutAction, StoreDriverRolloutRecord, StoreDriverRolloutState, StoreDriverRolloutTarget, StoreDriverState, StoreScriptQuietRecord } from './store-driver-releases.js';
import type { SubjectRedactionCounts } from './subject-redaction.js';
import type { SecretBoxCanaryPreflightReport } from './secret-box-canary.js';
import type { DueOwedErasure, OwedErasureAttempt } from './owed-erasure.js';
import type {
  EgressTenantPolicy,
  EgressPolicyAnswer,
  OnBehalfOf,
  ExportReadInput,
  ExportedBatch,
  ImportBatch,
  ImportedEvent,
  WithheldImport,
  ImportResult,
  ImportState,
  ImportCursorMove,
  ImportCursorMoved,
  AdminAction,
  BecomeCapabilityInput,
  CapabilityExchange,
  CapabilityExchangeOptions,
  CapabilityFilter,
  CapabilityId,
  CapabilityPage,
  MintedCapability,
  ListPage,
  ConnectLink,
  ConnectLinkConsume,
  ConnectLinkFilter,
  ConnectLinkKey,
  ConsumeConnectLinkInput,
  MintConnectLinkInput,
  Connection,
  ConnectionFilter,
  ConnectionId,
  ConnectionGrant,
  ConnectionRevoke,
  ConnectionGrantRecord,
  ConnectionSecret,
  CreateConnectionInput,
  OpenConnection,
  ProjectedConnectionGrant,
  ProjectedConnectionKey,
  AccessLogEntry,
  DelegatedReadRecord,
  OwnerTransferAudit,
  IssuerRewindAudit,
  MemberChangeAudit,
  FleetRegionPauseAudit,
  PeerBindingAudit,
  ConnectionBindingAudit,
  ConnectionShareAudit,
  CopyMarkAudit,
  OrphanSweepAudit,
  StudioRecordBackfillAudit,
  StudioRemovalKeptAudit,
  DeliveryRedriveAudit,
  BuilderSenderErasureAudit,
  FacetMoveAudit,
  BrokerDeadLetterAudit,
  BrokerMoveAudit,
  BrokerQueueMoveAudit,
  BindHostnameInput,
  AdminLogEntry,
  OpsFailureEntry,
  PlatformRequestDrainTotalsEntry,
  SweepRunEntry,
  SweepRunKind,
  SweepRunOutcome,
  ModelUsageEntry,
  ModelUsageSummary,
  MarkupRow,
  MarkupRowInput,
  CapabilityGrant,
  EntityGrantRevoke,
  CreateTenantInput,
  Decision,
  Instant,
  DomainEvent,
  DomainEventInput,
  PlatformRequestInput,
  PlatformRequestId,
  PlatformRequestEntry,
  PlatformRequestPage,
  PlatformRequestFilter,
  PlatformRequestStatus,
  PlatformRequestFailure,
  PlatformOutcomeEvent,
  EntitlementGrant,
  EntitlementGrantInput,
  EntitlementView,
  MeterReading,
  MeterDay,
  MeterDayTake,
  StaleScope,
  StaleScopeTake,
  VerticalOwnerPeriod,
  ScopeStorageSample,
  StorageGauge,
  RequestDay,
  RequestRollupDay,
  CostDay,
  EntityRef,
  IdentityLink,
  IdentityPool,
  Jurisdiction,
  ModuleId,
  ModuleManifest,
  ScheduleSpec,
  SystemGrant,
  PeerGrantsStatusEntry,
  SystemGrantsStatusEntry,
  SystemSwitchRecord,
  SystemSwitch,
  SystemSwitchResult,
  PeerCoverage,
  PeerSwitch,
  PeerSwitchResult,
  VerticalCaller,
  VerticalResolution,
  PeerBinding,
  AppEnvironment,
  EnvironmentServing,
  EnvironmentServeAcknowledgement,
  EnvironmentServeChange,
  EnvironmentEffects,
  PeerRecording,
  ConnectionReach,
  ConnectorRecording,
  RecordedConnector,
  PeerInstanceResolution,
  CreateOrgInput,
  Node,
  Org,
  OrgId,
  OrgMembership,
  PermissionKey,
  PlatformActorId,
  StudioBuilderAdmission,
  StudioInstallConfirmation,
  ChannelName,
  ExportBreak,
  ChannelHistoryEntry,
  DnsRecord,
  HostnameBinding,
  HostnameStatus,
  PromoteSafetyCopy,
  PublishApproval,
  PromotionAcknowledgement,
  BindAcknowledgement,
  StoredVersionInput,
  RegisterVerticalInput,
  VerticalServingState,
  DeploymentWireAuth,
  ScriptScopeForm,
  ScriptScopeFormStep,
  RouteTarget,
  DirectoryDump,
  DirectoryCopyByReference,
  DirectoryDumpPage,
  ScopeDumpTable,
  IdentityMembership,
  PrincipalId,
  ResolvedIdentity,
  RoleAssignment,
  RoleDefinition,
  QueryScopeInput,
  ReadScopeTableInput,
  Scope,
  ScopeDump,
  ScopeDumpInput,
  SubjectShredReceipt,
  DependentErasure,
  OwedDependentErasure,
  OwedErasureList,
  ForkErasure,
  SubjectReadPage,
  SubjectReadRequest,
  SubjectAccessReceipt,
  ScopeQueryResult,
  ScopeId,
  ScopeStatus,
  ScopeTable,
  DenialFilter,
  DenialSummary,
  RefusalFilter,
  RefusalRecord,
  PermissionDenial,
  Coverage,
  BeginImpersonationInput,
  ImpersonationFilter,
  ImpersonationSession,
  ImpersonationSessionId,
  ScopeTablePage,
  StorageShape,
  Tenant,
  TenantId,
  TenantRole,
  TenantStoreHandle,
  AttachmentRecord,
  UploadLinkView,
  BlobStoreHandle,
  Visibility,
  Vertical,
  VerticalChannel,
  VerticalVersion,
  TenantStatus,
  Page,
  CountedPage,
  PositionedPage,
  FreshnessSpec,
  EntityHistoryInput,
  EventFacetInput,
  EventCauseInput,
  EventEffectsInput,
  EffectsTree,
  InvocationEventsInput,
  InvocationEvents,
  DeadLettersInput,
  DeadLetter,
  LifecycleFlowInput,
  LifecycleFlowResult,
  OperationSeriesInput,
  OperationSeriesResult,
  CauseChain,
  EventFacetResult,
  HistoryEntry,
  ErrorCode,
  PlatformRequestFailureOrigin,
  IssueEntry,
  IssueStatus,
  IssueStatusInput,
  FindingEntry,
  FindingFilter,
  FindingRuleEntry,
  FindingRuleInput,
  FindingStatusInput,
  SupportGrantEntry,
  SupportGrantInput,
  SupportReadInput,
  SupportReadOpening,
  DeclaredMigration,
  CheckSubject,
  EntityGrantShape,
  NotedTransition,
  VerticalTraceSampling,
  StoreProof,
  SourceReadProof,
  SourceUploadContinueStep,
  SourceUploadProof,
  OutsideConnectorReleaseAudit,
  OutsideConnectorSelection,
  OutsideConnectorStart,
  OutsideConnectorStartAsk,
  OutsideReleaseHolders,
} from '@substrat-run/contracts';
import type { ConnectionUseOutcome } from './connector-calls.js';
import type { ConnectorSweepStreak, ConnectorSweepStreakQuery } from './connector-sweep-streaks.js';
import type { ScopeDelegation } from './delegation-ceiling.js';
import type { ByteBody } from './byte-stream.js';
import type { AttachmentOpenOptions, BlobStoreProvisionInput, BlobStoreRecord, OpenedAttachment, OpenedAttachmentStream } from './attachment-bytes.js';
import type {
  ConnectorOptions,
  ExecutorDeadLetter,
  ExecutorOwed,
  ExecutorRetryPolicy,
  ScopedConnectorConnection,
} from './connector-transport.js';
import type { StoredMailMode } from './email-intent.js';
import type { TelemetryPruneReport } from './retention.js';
import type { LiveReadSurface, LiveUpgradeRequest } from './live-read.js';
import type { ReadTable } from './read-signals.js';
import type { CapabilityVerbs } from './capability.js';
import type { AttachmentVerbs } from './upload-link.js';
import type { JobDeclarations, JobVerbs } from './job-start.js';
import type { AuditedOperationRef, AuditedOperationRow } from './audit-outcome.js';
import { substratError, type EntityStateName, type HeldScopeCopy, type HeldScopeUnverified, type PersonProfile, type ProcessRunStatus, type ScopeSignIn, type z } from '@substrat-run/contracts';
import type { BuildUsageInput, TenantBuildUsageFilter, TenantBuildUsageRow } from './build-usage.js';
import type { ModelUsageFilter, ModelUsageInput, ModelUsagePricing, ModelUsageWindow, TenantModelUsageMeterFilter, TenantModelUsageMeterRow } from './model-usage.js';
import type { FindingPruneReport } from './findings.js';
import type { ScopeStorageAttempt, ScopeStorageFilter, ScopeStorageReadingInput } from './storage-gauge.js';
import type { RequestDayFilter, RequestDayReadInput, RequestRollupDayFilter, TenantRequestMeterRow, RequestMeterDayRow } from './request-rollup.js';
import type { CostContainersInput, CostContainersResult, CostR2Input, CostR2Result, CostDayFilter, CostDayReadInput, CostDayTotals, CostDayTotalsFilter, CostRollupDayFilter, ScopeObjectReadInput, ScopeObjectTarget } from './cost-rollup.js';
import type {
  MeterDayComparisonReading,
  MeterDayFilter,
  MeterDayTakeFilter,
  MeterDayTakeInput,
  MeterDayTakeResult,
  WokenMeterDayResult,
} from './meter-days.js';
import type { TenantStoragePruneResult } from './storage-prune-on-wake.js';
import type { StaleScopeFilter, StaleScopeTakeFilter, StaleScopeTakeInput, StaleScopeTakeResult } from './stale-scopes.js';
import type { SealedSecret } from './secret-box.js';
import type { EnvironmentSettingWrite } from './app-environments.js';
import type { OnSubjectErased } from './module-erasure.js';
import type {
  SystemSwitchReassert,
  SystemSwitchReassertOptions,
  SystemSwitchRecordFilter,
} from './system-switch-record.js';
import type { SearchHit, SearchOptions } from './search-index.js';
import type { GrantedEntitiesPage } from './grant-scoped-read.js';
import type { EntityVersion } from './entity-version.js';
import type { UndrainedEvents } from './outbox-event.js';
import type { PruneDrainedEventsInput } from './outbox-prune.js';
import type { AccessSummaryResult } from './access-summary.js';
import type { ReadTogetherOptions, TogetherAnswer, TogetherRead } from './read-together.js';
import type { SupersedeMajor } from './release-within-major.js';
import type { ArchiveScopeOutcome, HostnameUnbindOutcome, KeptAddresses } from './held-hostnames.js';
import type { ScopeActivationVersion } from './promote-review.js';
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
  DirectoryOutboxReadOptions,
} from './directory-lake.js';
import type { AdminArchiveOpenItem, AdminArchiveSealItem } from './directory-lake-archive.js';
// Type-only, and the cycle it completes is therefore not one at runtime: `job-run.ts`
// imports only types from here.
import type {
  JobDriveReport,
  JobHandler,
  JobPass,
  JobPassPage,
  JobRun,
  JobRunFilter,
  StartJobRunInput,
  SystemAttachments,
} from './job-run.js';

/**
 * What a caller asks a paged read for (#811).
 *
 * `filters` is a plain record because the DECLARATION is what constrains it: an
 * undeclared key is refused by `listQuery` rather than typed away here, so the
 * refusal names the column and lists the ones that exist — which a structural
 * type could not do for a hand-written manifest.
 */
export interface PageParams {
  /** Defaulted to `LIST_PAGE_DEFAULT` and capped at `LIST_PAGE_MAX` by `ctx.page`. */
  readonly limit?: number;
  /** One of the declared `sortable` columns. Defaults to the first. */
  readonly sort?: string;
  readonly order?: 'asc' | 'desc';
  readonly cursor?: string;
  /**
   * Narrowing, per declared column. A scalar is an equality; an ARRAY is the set
   * of permitted values (`IN`), and an empty array permits none of them.
   */
  readonly filters?: Readonly<Record<string, unknown>>;
  /** Also count the filtered set — the declaration's `total`, passed through. */
  readonly total?: boolean;
  /** Also answer `position` (K-75) — the declaration's `position`, passed through. */
  readonly position?: boolean;
  /**
   * Which rows of an archivable entity (#119): `active` when unset, `archived` to read the
   * archive. Refused for an entity that declares no archive. The bin is `ctx.pageTrashed`.
   */
  readonly view?: Exclude<EntityStateName, 'trashed'>;
  /**
   * Also return each row's own cursor, as `rowCursors` (#2073) — asked for by `pageVisible`,
   * which may stop partway through a page. Off by default, so an ordinary page is unchanged.
   */
  readonly rowCursors?: boolean;
}

/**
 * The scope-host contract — the adapter seam (§5.1 of the design doc).
 *
 * Module code registers OPERATIONS; callers invoke them through a capability
 * stub. The operation handler runs INSIDE the scope's execution domain
 * (Durable Object on the Cloudflare adapter, per-scope actor locally), which is
 * what makes "one hop, then local queries" true in production and what makes
 * invariants enforceable: the handler sees sql/emit/check, the caller sees
 * only invoke().
 *
 * Contract semantics, pinned (K-6):
 * - Strict serialization per scope: one operation at a time, to completion.
 * - Structured-clone boundary: inputs and results are cloned even in-process;
 *   code can never share mutable state with a scope.
 */

export type SqlValue = string | number | bigint | Uint8Array | null;

/**
 * The SQL door a module holds: `ctx.sql`.
 *
 * **The node adapter refuses what a Durable Object refuses, for three limits** (#1741): a
 * statement over one gets the hosted message, so a vertical's own suite fails where production
 * would (`DO_SQL_LIMITS`, measured in `adapter-cloudflare/test/do-sql-limits.test.ts`). The
 * fourth, the `LIKE`/`GLOB` pattern, is a limit of the hosted database only — see the last item.
 *
 * - **5** terms in one compound `SELECT` (`UNION`/`UNION ALL`/`INTERSECT`/`EXCEPT`; a
 *   subquery or CTE body counts its own; multi-row `VALUES` is not a compound);
 * - **100** bound parameters in one statement (the highest number, `?N` included) — bind a
 *   list of unknown length as ONE JSON array and read it with `json_each`, which is what
 *   `inList(values)` from `@substrat-run/contracts` writes for you (#2248):
 *   `` ctx.sql.query(`SELECT … WHERE id IN ${ids.sql}`, ids.params) ``;
 * - **100 000 bytes** of statement, UTF-8, the whole string;
 * - **50 bytes** of `LIKE`/`GLOB` pattern, UTF-8 — NOT enforced by an adapter: node's SQLite
 *   allows 50 000, and it can only be emulated by a test preload
 *   (`tools/vitest/like-pattern-limit.cjs` here; `@substrat-run/adapter-sqlite/testing` is the
 *   same patch, published, opt-in for a vertical's own suite, #1770). Doing it in the adapter
 *   would replace `like()` on every connection: a JavaScript call per row, and no `LIKE` prefix
 *   index for self-hosters.
 *
 * Only module-facing SQL is judged; see `guardSqlLimits`.
 */
export interface ScopedSql {
  query<T = Record<string, SqlValue>>(sql: string, params?: readonly SqlValue[]): T[];
  exec(sql: string, params?: readonly SqlValue[]): { changes: number };
}

/** What an operation handler sees — ambient tenancy, no IDs passed around (§7.8 of the plan). */
export interface OperationContext {
  readonly tenantId: TenantId;
  readonly scopeId: ScopeId;
  readonly principal: PrincipalId;
  /**
   * The address the issuer verified for the person making this call, or null (K-61). An
   * operation that needs the caller's address reads it here and never takes it as input.
   *
   * Only `getScope` carries one, and only from a door that passes it, so a door that forgets
   * gets null and leaving it out fails closed. It is null for a schedule, a consumer, a
   * connection, a peer, a capability, and acting as a person (K-42): none of those is the
   * person proving this address.
   */
  readonly verifiedEmail: string | null;
  /**
   * The platform's profile copy of a person in this scope (K-63): the name the app that owns the
   * people gave for them, and the address when it gave one. Null when none is kept for them here.
   *
   * For an app that takes its people from another (a dependent): its door asks that app about each
   * person it lets in and keeps the answer in the tenant's identity directory, which a scope does
   * not reach with `ctx.sql`. This is the read of that copy. There is no write: the copy is the
   * platform's, so an erasure at the master removes it, and a name or address module code copied
   * into its own tables is one no erasure reaches. Read it when it is shown, never store it.
   *
   * Scope-bound: it reads the copy kept for this scope and no other. It checks no permission of its
   * own; the operation's check is what guards what it answers. Null on a host given no reader (an
   * app that owns its people keeps their names itself).
   */
  personProfile(principal: PrincipalId): Promise<PersonProfile | null>;
  /** Seal positions for one filtered list under this scope, caller and operation. */
  pageContinuation(list: string, query: unknown): {
    /** Read-only and copy walks cannot persist a hidden budget-stop position. */
    writable?: boolean;
    open(cursor: string): Promise<string>;
    seal(position: string, hidden: boolean): Promise<string | null>;
  };
  readonly sql: ScopedSql;
  /**
   * The operation's instant (#812) — the ONLY clock module code may read.
   *
   * Module code has no other one: `new Date()` and `Date.now()` are R6
   * violations, the same way `node:*` is an R2 one. Reaching for the wall clock
   * directly is how 95 call sites came to stamp rows the kernel could not see,
   * and how anything genuinely time-dependent — an absence window, a metering
   * period, a booking hold — became untestable except against real time.
   *
   * **Stable for the whole invocation.** Every call within one operation returns
   * the same instant, so two rows written in one transaction cannot disagree
   * about when they were written, and an event agrees with the row it describes.
   * That is a promise about the value, not an optimisation: it is what lets a
   * frozen clock make a scenario deterministic rather than merely slower.
   *
   * Read at the top of the operation, not lazily — the host stamps it when the
   * context is built, so the value is the instant the operation BEGAN, not the
   * instant a particular line ran.
   *
   * ```ts
   * const now = ctx.now();
   * ctx.sql.exec('INSERT INTO shop_carts (id, owner, created_at) VALUES (?, ?, ?)', [id, owner, now]);
   * ```
   *
   * Injectable host-side — **on the pure host** (#956). `SqliteScopeHostOptions.clock`
   * is the same seam as `fetch`, and it is what a frozen-clock test and a deterministic
   * replay both need. `CloudflareScopeHostOptions` declares `clock?: never` instead: the
   * instant is read once per invocation inside the ScopeDO, which workerd constructs and
   * the host only reaches through a stub, so an options bag cannot get there. What that
   * costs is written up beside that `never` and in
   * `apps/docs/reference/contract-tests.md` — both hosts run the same expiry predicate,
   * but only on the pure one can a test reach the transition without waiting for it.
   */
  now(): Instant;
  /**
   * The structured logger (#1746, #1747). One line per call, stamped by the host with the
   * tenant, scope, operation, invocation and who the code ran as, and carrying the
   * TEMPLATE it was written from, so every line from one call site groups as one pattern:
   *
   * ```ts
   * ctx.log.warn('reply to {ticketId} bounced: {reason}', { ticketId, reason });
   * ```
   *
   * Keep the template a constant and put the values in `fields`; a template built from
   * values makes every line its own pattern. Not transactional: a line is written even when
   * the operation later rolls back, and a call never throws (`module-log.ts` says why).
   */
  readonly log: ModuleLog;
  /**
   * The id the platform minted for the request this call belongs to (#2192) — the value of
   * the response's `x-substrat-request-id` header, the id on every `ctx.log` line and every
   * event the call emits, and the request the dashboard opens for it. For module code to put
   * in its own error messages, so a person who saw one can quote it.
   *
   * In a consumer, the id of its DELIVERY, the one its async invocation line carries: the
   * originating request's id when the event is delivered inside that call, and an id minted
   * for the delivery otherwise — a retry, a drain, or the tail of a call that carried none.
   * So a consumer's id is never `null`, and on a retry it is one no response carried. In a
   * schedule run, the id the host minted for that run. `null` only on an operation called
   * with no `invocationId` (an in-process call: a test, a seed). Opaque — read it only to
   * repeat it.
   */
  readonly requestId: string | null;
  /** Envelope is stamped kernel-side (id, occurredAt, tenant, scope, actor); input is validated. */
  emit(event: DomainEventInput): void;
  /**
   * Enqueue a PLATFORM INTENT (docs/architecture/platform-intents.md) — how a sandbox-clean vertical asks
   * the platform to perform a privileged action (e.g. provision a sibling scope) without an upward
   * call. Writes a durable row into this scope's `_substrat_platform_requests` spine, atomic with
   * the operation; the platform pulls and executes it later, knowing the tenant inherently (it reads
   * this scope's DO). Call it AFTER the vertical's own permission check — authorization is the
   * vertical's, isolation is the platform's. Origin fields (id, requestedAt, requestedBy) are
   * stamped kernel-side; returns the new request id so the caller can report/track it. Throws if the
   * scope already holds `MAX_PENDING_PLATFORM_REQUESTS` pending intents (backpressure).
   */
  requestPlatform(request: PlatformRequestInput): PlatformRequestId;
  /**
   * Read back the intents THIS scope enqueued (#618) — the outcome half of `requestPlatform`.
   *
   * The write has always been a first-class kernel verb and the read was nothing: a vertical
   * could ask the platform to do something and then had no supported way to learn whether it
   * happened. Rule 3 permits a projection read of `_substrat_*`, but a hand-rolled `SELECT`
   * against the spine is a private schema a vertical should not be pinned to — this is the
   * stable shape, returning the same `PlatformRequest` the platform settles.
   *
   * The point is what an app can then TELL A USER: a contract whose signature request settled
   * `failed` can say so on its own screen, instead of showing a document that appears to be out
   * for signature and is not. Synchronous and scope-local (it is this scope's own table);
   * newest first, `limit` defaulting to `DEFAULT_PLATFORM_REQUEST_HISTORY_LIMIT`.
   *
   * Read-only by construction: the kernel owns every write to this table (rule 3 forbids module
   * code writing `_substrat_*`), so an intent's status is only ever the platform's answer.
   *
   * **A row whose identity does not decode comes back as an `UndecodablePlatformRequest`**
   * (#1637) — its id, kind, status, attempts or time as stored, and why — beside every other row,
   * instead of throwing for the whole list. Narrow with `isUndecodablePlatformRequest` before
   * reading anything else. Only a restored dump can hold such a row; a healthy journal never
   * returns one.
   */
  platformRequests(filter?: PlatformRequestFilter): PlatformRequestEntry[];
  /**
   * This entity's version (#901) — the ULID of the last event about it, or
   * `null` if nothing has ever been emitted about it.
   *
   * There is no version column anywhere, and there is deliberately not going to
   * be one: `_substrat_outbox` has recorded `entity_type` and `entity_id`
   * against a monotonic ULID since it was written, so every mutation that
   * followed the fat-event rule already versioned the thing it touched. See
   * `entity-version.ts` for why the alternative — a `_version` column bumped by
   * an emitted trigger — was rejected despite working.
   *
   * ```ts
   * const before = ctx.versionOf({ entityType: 'customer', entityId: id });
   * // …mutate, emit…
   * ctx.versionOf({ entityType: 'customer', entityId: id }) !== before  // true
   * ```
   *
   * **Conservative, by construction.** Every event about the entity moves this
   * but a kernel state move (`ctx.archive`/`unarchive`/`trash`/`restore`, #2191),
   * which changes no content. Every other event counts, even one that changed
   * nothing the caller read — a grant top-up, say. A precondition built on
   * it can refuse a write that would have been safe; it cannot admit one that
   * would not. That is the correct direction to fail, and it is a real
   * difference from a per-row counter.
   *
   * Rule 3 permits a projection read of `_substrat_*`, so a vertical *could*
   * hand-roll this `SELECT`. It should not: the spine's schema is private and a
   * vertical pinned to it is pinned to a table the kernel may re-shape. Same
   * reasoning as `platformRequests`.
   *
   * **Checks no permission** — nothing on `ctx` does. A version is not a read of
   * the entity, but it is evidence the entity exists, so an operation that hands
   * one to an untrusted caller does its own `assertAllowed` first.
   */
  versionOf(entity: EntityRef): EntityVersion | null;
  /**
   * Node-level check; pass `entity` for per-entity checks (portal access, §4.2 rule 3).
   * A `permission` that is not a key (a cast past the brand) throws `internal` rather
   * than returning a denial, and records none (#1642, `assertPermissionKey`).
   */
  check(permission: PermissionKey, entity?: EntityRef): Promise<Decision>;
  /**
   * Page entity ids reachable through this caller's live grants and declared parent edges.
   * `all` means a node grant makes every entity of this type visible; `incomplete` means
   * this checker cannot enumerate the path, so callers must use a checked full walk.
   * An `ids` page is complete only after its cursor becomes null. Ids may repeat across
   * pages on multiple parent paths: accumulate a Set, and do not treat page lengths as
   * a count or total. The union of all pages is complete. Every id passes `ctx.check`.
   */
  grantedEntities(
    permission: PermissionKey,
    entityType: string,
    options?: { limit?: number; cursor?: string },
  ): Promise<GrantedEntitiesPage>;
  /**
   * Find entities of one type by what a person typed (#827) — the read a picker
   * over 40 000 customers needs and `ctx.sql` cannot express without every
   * vertical hand-rolling an index.
   *
   * Answers from the FTS5 index the kernel derives from `manifest.searchables`,
   * maintained by triggers, so it sees a row the same transaction wrote. Returns
   * **ids and ranks only** — the row shape is the module's own, so hydrate the
   * hits through the read path that already exists rather than growing a second
   * answer to "what is a customer".
   *
   * ```ts
   * const hits = ctx.search('customer', term, { limit: 10 });
   * const rows = ctx.sql.query(
   *   'SELECT * FROM callout_customers WHERE id IN (SELECT value FROM json_each(?))',
   *   [JSON.stringify(hits.map((h) => h.id))],
   * );
   * ```
   *
   * The ids go in as ONE JSON array, never a `?` per hit: a Durable Object refuses the 101st
   * bound parameter (#1776), so a list of hits sized by a caller's `limit` must not become the
   * statement's parameter count.
   *
   * **This does not check permission** — nothing on `ctx` does. The operation's
   * own `assertAllowed` still comes first, and an entity-narrowed vertical has to
   * filter the hits it hydrates: a ranked top-N filtered afterwards returns FEWER
   * than N, so over-fetch deliberately rather than discovering it at a customer
   * whose picker looks half-empty.
   *
   * Throws `SearchTermTooShort` for a term below the index's floor and
   * `NotSearchable` for an entity type no module declared — never an empty array
   * standing in for a misconfiguration.
   */
  search(entityType: string, term: string, options?: SearchOptions): SearchHit[];
  /**
   * Read one PAGE of a declared entity (#811, K-18) — the kernel-composed half of
   * a paged read.
   *
   * Composes the `WHERE` from the operation's declared `filterable` columns, the
   * `ORDER BY` from the caller's choice among `sortable`, the keyset comparison,
   * the `LIMIT`, and — when the declaration asks for a total — the `COUNT` over
   * that same `WHERE`. It reads the indexes it also provisioned, so a declared
   * filter is an indexed one rather than a table scan waiting for a big tenant.
   *
   * Returns **rows**, wrapped in a page. The projection stays the module's: map
   * with `mapPage` to keep the cursor and total while re-shaping the entries.
   *
   * ```ts
   * const page = ctx.page<OrderRow>('workorder', {
   *   limit, cursor: input.cursor, sort: input.sort, filters: { status: input.status },
   * });
   * return mapPage(page, toWorkOrder);
   * ```
   *
   * **This does not check permission** — nothing on `ctx` does, and a paged read
   * is not an exception. The operation's own `assertAllowed` still comes first.
   * A read that filters per ROW after the fact (a portal walk) cannot hand this
   * page on as it is: a page of 20 filtered down to 3 is not a page, and its cursor
   * may be a refused row's. It walks this read with `pageVisible` instead (#2073).
   *
   * Throws `NotListable` for an entity no operation declared `paged.over` on,
   * `SortNotDeclared` for a `?sort=` outside the vocabulary, and
   * `FilterNotDeclared` for a filter outside it — never a silently-ignored
   * parameter, which is how a caller comes to believe a filter is applied.
   *
   * `params.order` unset walks ascending; an operation's declared order arrives
   * already applied by `operationInputsOf`. A cursor replayed under another sort
   * or order throws `CursorMismatch` (`reason: 'cursor_restart'`) — #2001, K-44.
   */
  page<T>(entityType: string, params: PageParams): Page<T> | CountedPage<T> | PositionedPage<T>;
  /**
   * Read one of the tenant's currently-held entitlements at request time (#304) — the
   * sanctioned way a hosted vertical gates a feature or enforces its own quota WITHOUT a
   * control-plane binding. Returns the live view (`key`, `plan`, `quota`, `expiresAt`) or
   * `null` when the tenant does not hold the key or the grant has expired — expiry is applied
   * at read, so a non-null result is always live. `plan`/`quota` are expression only: the
   * kernel enforces presence + expiry (that is the per-operation entitlement gate), the
   * vertical decides what `quota` means. On a hosted vertical this reads the scope-local
   * projection (scope-local-permissions.md); on a console-managed one it reads the directory.
   */
  entitlement(key: string): Promise<EntitlementView | null>;
  /** Every entitlement the tenant currently holds (expired grants excluded), as read views. */
  entitlements(): Promise<EntitlementView[]>;
  /**
   * Seal a value TO a connector, so it can ride the spine without being IN the
   * spine (#687, design/signature-contact-carrier.md Option E).
   *
   * The problem this solves is narrow and had no other answer. A vertical
   * sometimes has to hand a connector something the platform must not keep — how
   * a signatory is reached, so a document that starts has somebody to go to —
   * and every channel from a scope to a connector is a spine row: the outbox,
   * the platform-request payload. Both are kernel rows a vertical may neither
   * write nor erase (rule 3), so anything a hosted vertical emits in plaintext
   * stays plaintext in copies it cannot reach. Encrypting in-scope does not help
   * by itself — a symmetric key would have to travel the same rows as the value.
   *
   * What works is that the CONNECTION holds a keypair whose public half is
   * projected down. Seal here, put the cell on the event, and the connector opens
   * it at egress with a private half that never left the directory. Nothing
   * re-enters the scope actor, so the fat-event rule survives intact: the
   * consumer still needs no cross-module read, it just cannot read one field.
   *
   * `provider` is what module code knows ('scrive'), never a connection id —
   * connection identity is the host's business, and an engine that learned it
   * would be naming infrastructure it is not allowed to see.
   *
   * **Fails closed and legibly.** Throws `ConnectionSealingKeyUnavailableError`
   * when no key for that provider has been projected into this scope. Returning
   * an unsealed value, or silently dropping the field, would emit a request that
   * reaches nobody — which is exactly the invisible failure this carrier exists
   * to end (§7 point 2).
   *
   * Awaiting this BEFORE `ctx.emit` is what keeps `emit` synchronous: an
   * operation is `async`, Web Crypto is not, and D-28 stays untouched.
   */
  sealToConnection(provider: string, plaintext: string): Promise<SealedSecret>;
  /**
   * Record a relation tuple child→parent (K-16) — the write path for the
   * permission evaluator's entity-edge rule (design doc §4.2 rule 3). The
   * relation must be declared in some registered module's `entityRelations`.
   * Idempotent, and it leaves the edge live and permanent, clearing any expiry a restored dump
   * carried. A first link emits nothing; linking back to an edge `relink` moved away from
   * revives it and records that as one `entity.linked` spine event, since access resumes.
   *
   * Checks no permission: the operation does, in its own vocabulary.
   *
   * A parent in the TRASH (#119) is refused `not_found`: nothing new hangs off a binned
   * entity, since it is gone from everyone's view until restored. A MISSING parent of a type that
   * declares trash gets the identical refusal, so the two cannot be told apart. An ARCHIVED parent
   * is allowed — archived is filed away and still readable, and whether one may still be added to
   * is the vertical's rule, not the kernel's.
   */
  link(child: EntityRef, parent: EntityRef): void;
  /**
   * Move `child` from parent `from` to parent `to` (#1864) — one atomic replace, so access
   * follows the move: a grant above `from` stops reaching the child, a grant above `to`
   * starts, and no check in between sees it parentless.
   *
   * - `to` must be a relation declared in `entityRelations`, exactly as `link` requires;
   *   `validation_failed` otherwise. So is a `to` that is the child or lies beneath it — a
   *   move would make the child its own ancestor.
   * - `from` must be a live parent edge of `child`; `conflict` otherwise. Every other
   *   parent a multi-parent entity has is left alone.
   * - A `to` in the TRASH is refused `not_found`, as `link` refuses one (#119) — the same refusal a
   *   missing `to` of that type gets. `from` is not: moving a child out from under a binned
   *   parent is how it is rescued.
   * - `from` equal to `to` is a no-op: nothing written, nothing emitted.
   * - A `to` that is ALREADY a live parent of `child` is the way to detach one parent of a
   *   multi-parent child (#2044): the `from` edge is tombstoned, the live `to` edge stays
   *   live — no second row, no revive, no `entity.linked` — and `entity.relinked` is still
   *   emitted. Like every edge `link` or `relink` leaves live, `to` is left PERMANENT: a
   *   future expiry on it (which only a restored dump can hold) is cleared, silently. The
   *   child keeps every other parent untouched, expiry included. The contract suite holds
   *   both adapters to it.
   * - The old edge is tombstoned (K-21), not deleted, and one `entity.relinked` spine event
   *   records the move on the child's timeline, stamped like any event the operation emits.
   * - Transactional with the operation: a relink whose operation throws never happened.
   *
   * **Checks no permission, like `link`.** Who may move what is vocabulary the kernel does
   * not have, so the operation checks all three ends itself:
   *
   * ```ts
   * assertAllowed(await ctx.check(FOLDER_MOVE, doc));   // may move this document
   * assertAllowed(await ctx.check(FOLDER_WRITE, from)); // may take it out of here
   * assertAllowed(await ctx.check(FOLDER_WRITE, to));   // may put it in there
   * ctx.relink(doc, from, to);
   * ```
   *
   * **One thing it does check: a mark (K-85).** Moving `child` off a `from` that is on or beneath
   * a mark the caller does not pass is refused (`PermissionDenied`), whatever the operation
   * checked, since it would take that mark away from everything moved, as `releaseKey` does.
   * Moving into a marked part asks nothing more: it only adds a requirement.
   */
  relink(child: EntityRef, from: EntityRef, to: EntityRef): void;
  /**
   * Archive an entity (#119): hide it from active views and keep it. Only an entity whose
   * model declares `archive: { permission }` can be archived.
   *
   * - **Checks the declared archive key on the entity itself** — unlike `link`, because the
   *   key is declared beside the entity and an operation archiving under another key is the
   *   one mistake this exists to make impossible. A denial throws `PermissionDenied`.
   * - Only an `active` entity: anything else is `conflict` (`reason: 'invalid_transition'`);
   *   a missing one is `not_found`.
   * - Stamps `_substrat_archived_at` with the operation's instant and emits one kernel-authored
   *   `entity.archived`, with the actor and the authorization chain on its envelope.
   * - Transactional with the operation, like every other write.
   *
   * Resolves to the state the entity is now in.
   */
  archive(entity: EntityRef): Promise<EntityStateName>;
  /** Bring an archived entity back to active. Same key, refusals and recording as `archive`. */
  unarchive(entity: EntityRef): Promise<EntityStateName>;
  /**
   * Move an entity to the trash (#119) — a reversible delete. Needs `trash: { permission }`
   * on the entity, and checks that key on it. An `active` or an `archived` entity may be
   * trashed; the archive survives the trip, so a `restore` returns it to the archive.
   * Emits `entity.trashed`.
   */
  trash(entity: EntityRef): Promise<EntityStateName>;
  /**
   * Take an entity out of the trash, back to the state it was trashed from — `archived` if it
   * was archived, `active` otherwise. Checks the trash key. Emits `entity.restored`, whose
   * payload's `to` says which — and so does the value it resolves to.
   */
  restore(entity: EntityRef): Promise<EntityStateName>;
  /**
   * The state of one archivable/trashable entity — `active`, `archived` or `trashed` — or
   * `null` when the row does not exist. What a get-by-id reads before deciding what to answer:
   * the kernel filters the reads it composes, never a handler's own `SELECT`.
   *
   * Checks no permission, like every read on `ctx`. Throws `validation_failed` for an entity
   * type that declares neither.
   */
  entityState(entity: EntityRef): EntityStateName | null;
  /**
   * Mint the proof a scope-store call needs (#2996, K-64). A module operation does not call its
   * store inside its transaction: it checks the permission key the vertical declared for
   * `operation` on `binding` (`definePermissions({ stores })`) and records a proof, and host code
   * makes the call with it through `getScopeStore(...).invoke(operation, input, proof)`, between two
   * transactions. A second operation records the result.
   *
   * - **Checks the declared key** as the caller, scope-wide; a denial throws `PermissionDenied`, and
   *   a store operation with no declared key is refused `forbidden`, since nothing could prove it.
   * - **Transactional.** The proof is a row in the scope's spine. A rollback takes it, so a proof
   *   from an operation that failed redeems nothing.
   * - **Narrow and short.** Good for one call of `operation` on `binding` in this scope, by this
   *   principal's stub, within a minute; spent by that call whatever the store answers.
   * - **A principal's operation only.** A consumer (whose checks allow unconditionally), a
   *   capability session, a peer, a system actor and a read-only impersonation are refused.
   *
   * Return the proof in the operation's output so the host code that called it can make the call.
   * The secret is withheld from the invocation's idempotency record, as every kernel secret is.
   */
  storeProof(binding: string, operation: string): Promise<StoreProof>;
  /**
   * Presigned reads of file-source items whose bytes stay at the customer's storage (#4315,
   * `docs/rfc/source-item-presign.md`). `mintRead` checks the key a module's `sourceReads` declares for
   * the provider, on the app's entity, as the caller, and records a single-use proof in the scope's
   * spine, in this transaction. Host code hands the proof to `presignSourceItem` (vertical-host) after
   * the operation commits; the platform redeems it here, checks the key again as the minter, and only
   * then asks the connector for a link of one object, a few minutes long.
   *
   * - **A person's own call only.** A consumer, a schedule, a system door, a capability, a peer and a
   *   call made through the MCP surface are refused `forbidden`, reason `source_link_delegation`.
   * - **One minute, one redemption**, and the row is the audit row: who was issued a link to which
   *   entity's item, kept 90 days, never the item id or the link.
   * - At most 120 a minute per person in a scope (`rate_limited`).
   *
   * Uploads (§5): `mintUpload` checks the key a module's `sourceWrites` declares, opens an upload
   * session (its one audit row: never a key, a name or a link) and proves its start; every later call
   * is `continueUpload(sessionId, step)`, a fresh proof checked again, only for the session's minter
   * (an abort also for any holder of the write key). The directory and name are held to the item
   * grammar, the size to the declaration and 50 GiB, the type to K-54's rule; one person holds at most
   * 5 open uploads, of at most 100 GiB declared, in a scope. The same callers are refused as for reads.
   */
  sourceItems: {
    mintRead(input: SourceReadMintInput): Promise<SourceReadProof>;
    mintUpload(input: SourceUploadMintInput): Promise<SourceUploadProof>;
    continueUpload(sessionId: string, step: SourceUploadContinueStep): Promise<SourceUploadProof>;
  };
  /**
   * One page of the TRASH of a declared entity (#119) — `ctx.page` over the trashed rows,
   * with the declared trash key checked on EACH row inside the kernel, so a handler cannot
   * forget it. A row the caller may not see in the bin is left out, which can make a page
   * short; the walk still ends only at a null `nextCursor`. No `total`: a count over rows the
   * caller cannot see would disclose them.
   */
  pageTrashed<T>(entityType: string, params: Omit<PageParams, 'view' | 'total' | 'position'>): Promise<Page<T>>;
  /** `ctx.search` over the trash, the declared trash key checked per hit (#119). */
  searchTrashed(entityType: string, term: string, options?: Omit<SearchOptions, 'view' | 'where'>): Promise<SearchHit[]>;
  /**
   * Narrow a permission the CALLER ALREADY HOLDS onto one entity — how an app
   * expresses user-initiated sharing.
   *
   * Every entity-narrowed grant in the fleet used to be made at seed time
   * through `HostAdmin.grant`, which is a platform actor's verb. An app where a
   * person shares their own record with someone therefore had no supported
   * mechanism: the alternative is a membership table consulted by hand in every
   * handler, which is the forgotten-WHERE-clause failure this platform exists to
   * remove.
   *
   * Non-escalating by construction:
   *
   * - `entity` is REQUIRED — module code can never write a scope- or
   *   tenant-wide grant, only narrow one onto a thing.
   * - The caller's own decision on that entity is re-checked, so an operation
   *   can only hand out what it was itself given. Delegation, never elevation.
   *
   * Transactional with the operation: a grant made by an operation that then
   * throws never happened, the same as its rows and its events.
   *
   * Throws `forbidden` for a key reserved to a system principal (#2430: `holder: 'system'` on
   * its declaration in a module this host registers or lists in its `permissions`), whoever
   * the caller is, a system actor included: a system principal holds such a key through a
   * schedule's or a peer's `permissions`, never through a grant to a person.
   */
  grant(principal: PrincipalId, permission: PermissionKey, entity: EntityRef): Promise<void>;
  /** Withdraw a grant this caller could have made. Same guardrails. */
  revoke(principal: PrincipalId, permission: PermissionKey, entity: EntityRef): Promise<void>;
  /**
   * Mark `entity` as needing `permission` as well (K-85, #4855): from now on every check on it,
   * or on anything beneath it along declared parent edges, needs `permission` on `entity` beside
   * whatever key it asks for. A principal holding `permission` at the scope, on `entity` or on
   * anything above it passes; `ctx.grant(principal, permission, entity)` is how one person is
   * let in. It ADDS a requirement and never denies one: there are no negative grants (K-2).
   *
   * The caller must hold `permission` on `entity` itself, so a mark never shuts out the person
   * placing it. Refuses a key reserved to a system principal (#2430), as `grant` does.
   * Transactional with the operation. Placing a mark that is already live changes nothing.
   *
   * What it reaches: `ctx.check` on the entity or anything beneath it, so every operation, the
   * attachment surface and live updates; `ctx.page` and `ctx.search`, which leave out the rows
   * the caller is fenced from; and `ctx.grantedEntities`, whose node-wide `all` becomes
   * `incomplete` (`reason: 'requirement'`) for a caller fenced from any mark. What it cannot
   * reach is a module's own `ctx.sql` read: a list written in SQL after a node-level check
   * filters its own rows (`ctx.check(key, row)`, or `ctx.page`).
   */
  requireKey(entity: EntityRef, permission: PermissionKey): Promise<void>;
  /**
   * Take a mark `requireKey` placed off — a tombstone (K-21). The caller must hold `permission`
   * on `entity`: removing a requirement widens who reads beneath it.
   */
  releaseKey(entity: EntityRef, permission: PermissionKey): Promise<void>;
  /**
   * May the CALLER confer `roleKey` at this node? (K-21, membership.md §5.1.)
   *
   * *A principal may assign role `R` at node `N` only if the assigner already holds
   * every permission `R` carries at `N`.* Without that bound, the D-22/D-29 checkpoint
   * that reviews role DEFINITIONS protects nothing: an `admin` assigning themselves
   * `owner` widens no role, calls no `defineRole`, and appears in no permission diff.
   *
   * **Removal takes the same bound.** A junior admin who can strip a role they could not
   * have granted can lock the owner out of their own tenant; revocation is the mirror of
   * assignment, not a lesser act. So gate both sides on this.
   *
   * ```ts
   * const bound = await ctx.canAssign(input.roleKey);
   * if (!bound.covered) {
   *   throw substratError('forbidden', `cannot assign ${input.roleKey}: missing ${bound.missing.join(', ')}`);
   * }
   * ```
   *
   * **This is a bound, not the permission check.** The operation still opens with its own
   * `assertAllowed(await ctx.check('member:manage'))` — that answers *may you manage
   * members at all*, where this answers *may you confer this much*. Both, in that order.
   *
   * Narrowing-aware: an entity-narrowed grant does not satisfy the bound for the
   * unnarrowed permission, or sharing one record would launder into authority over every
   * record by way of assignment. Membership does expand — authority held through an org
   * is authority that can be conferred.
   *
   * Throws when `roleKey` names no role in this tenant: an unknown key is a bug in the
   * caller, not a denial, and returning "not covered" would let a typo read as a
   * permission problem.
   *
   * Throws `forbidden` for a role carrying a key reserved to a system principal (#2430), as
   * the person-facing role doors refuse one: no person's bound covers such a role, whether
   * the operation means to give it or to take it away.
   */
  canAssign(roleKey: string): Promise<Coverage>;
  /**
   * Capabilities (#1672) — authority carried by a SECRET rather than held by a principal:
   * "anyone with this link may read this folder until Friday".
   *
   * `mint` narrows authority the CALLER holds onto one entity (and what lies beneath it
   * through declared parent edges), specific keys, an optional operation allowlist, an
   * optional expiry and use limit, and returns the secret once. Whoever later exchanges
   * that secret (`ScopeHost.exchangeCapability`) acts as `{ capability: <id> }` — resolved
   * by the checker against the capability's own row, stamped on every event it emits,
   * refused into the denial log like any other actor.
   *
   * Non-escalating on EVERY use, not only at mint: each key is re-checked here on the
   * entity with this operation's own check (`ctx.grant`'s predicate), and the checker
   * re-checks the minter every time the capability acts — so revoking the minter's access
   * ends what their links can do. Only a principal may mint or revoke; a capability,
   * connection or schedule cannot delegate.
   *
   * ```ts
   * assertAllowed(await ctx.check('folder:share', folderRef));
   * const { secret } = await ctx.capabilities.mint({
   *   entity: folderRef,
   *   permissions: ['folder:read'],
   *   expiresAt: input.expiresAt,
   * });
   * return { link: `${origin}/#share=${secret}` }; // a FRAGMENT: never sent to a server
   * ```
   *
   * The kernel stores only the secret's hash, and an idempotency recording withholds the
   * secret. Beyond that, a TRIPWIRE: while this invocation runs, `ctx.emit`,
   * `ctx.requestPlatform` and `ctx.sql` refuse any record that carries the secret verbatim,
   * which catches a module persisting it by accident. It is not a boundary against a module
   * that means to leak it (`assertNoSecret` says why). Transactional with the operation,
   * like `ctx.grant`.
   */
  readonly capabilities: CapabilityVerbs;
  /**
   * Attachment verbs an operation may use — today, minting a single-use URL through which a
   * caller with no session uploads ONE file to an entity (`mintUploadUrl`). The bytes
   * themselves never ride an operation: they go to the redemption route, which writes them
   * through `ScopeHost.attachments`' own upload as the principal who minted the link.
   * See {@link AttachmentVerbs}.
   */
  readonly attachments: AttachmentVerbs;
  /**
   * D-85 (#3752): start or join a run of a declared job (`ModuleRegistration.jobs`) in this
   * operation's transaction, checked against the job's start key as the caller. The run commits
   * with the operation, and is driven by the host's job driver; a Durable Object scope arms its
   * own alarm for it.
   */
  readonly jobs: JobVerbs;
  /**
   * Run `fn` as a SUB-TRANSACTION of this operation (#770,
   * docs/architecture/sub-transactions.md) — the boundary that makes catching an
   * engine error safe.
   *
   * A vertical composes engine in-scope functions inside one scope transaction,
   * and without this the adapter rolls back only when the whole handler throws.
   * So a vertical that did the reasonable thing — catch a `completeWorkOrder`
   * failure, fall back to a manual path — committed the engine's partial writes,
   * which are exactly the ones its invariants were protecting.
   *
   * Inside `atomic`, a throw discards everything `fn` wrote — rows, events,
   * links, grants and platform intents alike — and the ORIGINAL error is
   * rethrown unwrapped. The caller's own writes, before and after, survive, and
   * the operation still commits once.
   *
   * Two things it deliberately does not promise:
   *
   * - **The commit is provisional.** If the operation later throws, a succeeded
   *   `atomic`'s writes are discarded with everything else. This narrows what a
   *   CAUGHT error destroys; it never promotes writes past the operation's own
   *   commit.
   * - **Not every storage failure is recoverable.** Ordinary constraint
   *   violations are; conditions that abort the enclosing transaction outright
   *   (`SQLITE_FULL`, `SQLITE_BUSY`, an explicit `ON CONFLICT ROLLBACK`) are not.
   *
   * Nests. Sub-transactions must not INTERLEAVE, though — starting two
   * concurrently (`Promise.all`) throws rather than crossing savepoint frames.
   *
   * Outside `ctx.atomic`, catching an engine error remains forbidden: the writes
   * are still there, and on a host whose transactions poison on error (Postgres)
   * the operation is already unrecoverable.
   */
  atomic<T>(fn: () => T | Promise<T>): Promise<T>;
  /**
   * #2762: note a lifecycle move this operation made, for its invocation record. Called by
   * `assertTransition` when it is handed the context and the record; a module rarely calls it
   * itself (an entity it creates, `from: null`). Reported after the commit on
   * `InvokeOptions.onEmitted`, never for a rolled-back operation, and dropped with a rolled-back
   * `ctx.atomic`. A no-op where nothing asked for the report (a consumer, a caller without
   * `onEmitted`). Names only: a note whose type or states are not shaped like names is dropped.
   */
  noteTransition(transition: NotedTransition): void;
  /**
   * #3540 (K-69): the schedule `operation`, declared `due: 'event'`, is due no later than `at`.
   * The operation that creates the work a schedule acts on calls this in the same transaction, so
   * the date rolls back with the work; and the schedule's own operation calls it for the earliest
   * work its run left, since every run clears the date first.
   *
   * ```ts
   * ctx.scheduleDue?.('absence/expire-stale', `${dayAfter(startDate)}T00:00:00.000Z`);
   * ```
   *
   * It only ever moves a date earlier, and it does nothing until the schedule has run once under
   * this form: its cadence decides until then, and that first run writes what it found. Making a
   * schedule due grants nothing: it runs as its own module's system principal, with its declared
   * input, and `ctx.check` is still its only gate. Refused for an operation that is not a
   * due-by-event schedule a registered module declares (`schedule-due.ts`).
   *
   * Optional, so an engine can call it on a host older than it: absent there, the schedule runs on
   * its cadence, which is what it did before. Call it as `ctx.scheduleDue?.(…)`.
   */
  scheduleDue?(operation: string, at: Instant): void;
}

export type OperationHandler<I = unknown, O = unknown> = (
  ctx: OperationContext,
  input: I,
) => O | Promise<O>;

/**
 * The per-invocation transport channel: what the caller requires to be true
 * before the operation runs, and the transport facts it needs back (#129, #116).
 *
 * A separate parameter rather than fields on the input, because these are facts
 * about the REQUEST and not about the domain. A handler's declared input is what
 * the operation MEANS, and threading a retry token or an entity tag through it
 * would make every in-process caller state something it does not have.
 * `mountOperations` reads them off headers; a test, a seed or a schedule omits
 * them entirely.
 *
 * Per INVOCATION rather than on `ScopeStubOptions`, where `onPlatformRequests`
 * lives, and the difference is not stylistic. A stub is minted by the vertical's
 * own `resolveStub`, so anything hung off it requires that vertical to cooperate;
 * `If-Match` and the `ETag` are wholly the mount's business and must work with no
 * change to a vertical at all. They are also genuinely per-call — one stub serves
 * one request, but nothing in the contract says so.
 *
 * Deliberately one bag rather than a parameter per concern. `If-Match` and
 * `Idempotency-Key` are ONE precondition pass at one point in the invoke — before
 * the guards, inside the transaction — which is what #116's note asked of
 * whichever landed first. #129 built the bag; #116 declared into it and added no
 * second interception point.
 */
export interface InvokeOptions {
  /**
   * The version the caller believes it is writing over, verbatim from `If-Match`
   * (quoted, and possibly a list — `ifMatchAdmits` owns the parsing).
   *
   * Honoured only by an operation that DECLARES `concurrency`. Sending it to one
   * that does not is an error rather than a no-op: a caller who believes it is
   * protected and is not is the failure this whole mechanism exists to prevent,
   * and silence is exactly how that belief survives.
   */
  readonly ifMatch?: string;
  /**
   * Called after a guarded operation COMMITS, with the entity's version as it
   * stands at commit — the `ETag` the transport hands back.
   *
   * Read after the handler and inside the same transaction, so the tag describes
   * the row as the caller's own write left it rather than as the caller found it.
   * A client that echoed back what it sent would loop on its own stale value.
   *
   * Never called for a rolled-back operation, and never for an operation that
   * declares no `concurrency`: a version that did not survive its transaction is
   * not a tag anyone may hold, and an operation that opted out must not pay for a
   * spine read on every invocation.
   */
  readonly onEntityVersion?: (version: string | null) => void;
  /**
   * The client's retry token, verbatim from `Idempotency-Key` (#116).
   *
   * Honoured by every operation on an unsafe method — there is no declaration to
   * make, because a retried write creating a second entity is a hazard on all of
   * them. The exception is an operation that declared `idempotency: false`, whose
   * response must not be recorded; sending a key to one is an error rather than a
   * no-op, for the same reason an unhonoured `If-Match` is.
   *
   * A first request under a key runs, and its return value is recorded inside the
   * operation's own transaction. A second request under the same key returns that
   * recording without running the handler. A second request under the same key
   * with a DIFFERENT input is refused — a key names one request, and serving the
   * first one's response to a second one would be a lie a client acts on.
   */
  readonly idempotencyKey?: string;
  /**
   * Called when this invocation was answered from a recording rather than run.
   *
   * The transport sets `Idempotency-Replayed` from it. Advisory: a caller that
   * ignores this is not wrong about anything, it simply cannot tell a retry from
   * a first request — which is enough of a debugging cost to be worth a callback.
   */
  readonly onIdempotentReplay?: () => void;
  /**
   * An id for the INVOCATION this call belongs to (#1237), minted by the transport.
   *
   * The spine records what each event was caused by (#1437) and which operation
   * emitted it (#1231), and still cannot say which two events came from the same
   * call. That is the join a trace view needs and the one nothing could make: the
   * runtime's own request id is stamped by the log platform at ingestion, so no
   * vertical code can read it, and a trace does not cross the dispatch hop
   * (vertical-host's `invocation-log.ts`, verified in production).
   *
   * So the platform mints one, puts it in the invocation log line, and carries it
   * here — where it is stamped onto every event the call emits. That makes an
   * invocation's events groupable, and joins them to the line that knows the call's
   * duration and status.
   *
   * Advisory and optional: absent, events carry no invocation id and read as
   * unrecorded, exactly as they did before. It is never a permission or a filter —
   * a caller inventing one can group its own events and nothing else.
   */
  readonly invocationId?: string;
  /**
   * The W3C trace id this call runs under (`traceparent`'s 32 lowercase hex), stamped onto
   * every event the call emits beside `invocationId` (target architecture §11), so the lake
   * holds the key a trace is followed by.
   *
   * Carried here because the ambient trace (`currentTraceparent`) lives in the request's async
   * context, which a Durable Object call does not cross: a host that runs the scope elsewhere
   * fills it from that context before it hands the call on. Absent, a host reads the ambient
   * trace itself, and a call with neither records none. A value that is not a trace id is
   * recorded as none, never refused: like `invocationId` it is advisory, never a permission.
   */
  readonly traceId?: string;
  /**
   * Called after the operation COMMITS, with the events it emitted itself (#1746).
   *
   * This is the per-request record's "what did it touch" half: the invocation log line
   * carries the event types and entity refs, so a reader can facet requests by entity
   * without joining the spine. Only the operation's OWN emits count. Events its
   * consumers emitted afterwards belong to the same invocation id on the spine, but they
   * are the consumers' work, and a line that named them would say one request touched
   * entities its handler never saw.
   *
   * Never called for a rolled-back operation, for a read-only session, or for an
   * idempotent replay: none of them committed an event. An operation that emitted
   * nothing gets `{ events: [], total: 0 }`, which is a fact, where no call at all
   * means "not recorded" (an older scope host, or a path that does not report).
   *
   * `events` is capped at `EMITTED_REPORT_CAP` in emission order; `total` is the
   * uncapped count, so a reader can tell a short list from a truncated one.
   */
  readonly onEmitted?: (report: EmittedReport) => void;
  /**
   * Called after the operation COMMITS and its executors ran inline (#1184), with what each
   * delivery of this call's events did. The inline path is the common case of K-22 §4.2,
   * so the request holder is the one who can tell a person their accept was refused rather
   * than report success for an effect that never happened.
   *
   * Every delivery the call's post-commit tail attempted, which can include an earlier
   * call's retry that came due: a caller picks out its own by `eventType` and `entity`.
   * Never called for a rolled-back operation, a read-only session or an
   * idempotent replay. Absent from a host that predates it — read that as "not reported".
   */
  readonly onExecutorOutcomes?: (outcomes: readonly ExecutorOutcome[]) => void;
  /**
   * #2762: how many `ctx.log` lines the call wrote under its invocation id — the operation's
   * own and those of the consumers its post-commit tail ran inline, which is what a reader
   * opening the request's lines finds. A runtime `console.log` is not counted.
   *
   * Called when the call ENDS, committed or not: a log line is written even when the operation
   * rolls back (`module-log.ts`), and a failure's lines are the ones a reader wants counted. Not
   * called by a host that predates it, or when the call never reached the scope's queue (an
   * entitlement refusal, say) — read that as "not recorded", where `0` is a fact.
   */
  readonly onLogLines?: (count: number) => void;
  /**
   * D-90 (`waits`): fired once per process run the call started or joined (`ctx.jobs.start` on a
   * process job), after it COMMITS. What a route declared to wait reads to find the run it waits
   * for. Never fired for a rolled-back call or a replay, which started nothing. Not fired by a host
   * that predates it, which a route reads as "started nothing".
   */
  readonly onProcessStarted?: (started: { job: string; runId: string }) => void;
  /**
   * D-90, a proposed K-77 amendment (`process.ts` rule 12): this call is a queued `peer-invoke` the
   * platform delivered, as the peer door read it off the platform's own request. Only on such a call
   * may the calling app start a process (`ctx.jobs.start`); it means nothing for any other subject.
   * Never set it from anything a caller sends.
   */
  readonly queued?: true;
}

/** How many of an invocation's own events `onEmitted` names (#1746). `total` is uncapped. */
export const EMITTED_REPORT_CAP = 20;

/**
 * The most ids one `HostAdmin.deleteShippedAccessLog` call takes (K-24). A sweep whose access-log
 * batch is larger deletes its shipment in slices of this size.
 */
export const SHIPPED_ACCESS_IDS_MAX = 500;

/**
 * What one confirmed access-log shipment stored (K-24): the sink's `ref` for the object and the
 * rows put in it. `HostAdmin.deleteShippedAccessLog` records it on its `drainAccessLog` entry, so
 * a staff read of the admin log can hold every drain to an object that holds at least its rows.
 */
export interface AccessLogShipment {
  ref: string;
  rows: number;
}

/**
 * A shipment handed to `deleteShippedAccessLog`, checked before anything is deleted: a non-empty
 * `ref` (opaque, as the sink's own) and a positive whole number of rows. Returns the fields the
 * `drainAccessLog` entry carries, none when there is no shipment. The sweep hands one over only
 * when its sink named something, so a receipt never decides whether a drain runs.
 */
export function accessLogShipmentFields(shipment: AccessLogShipment | undefined): Partial<AccessLogShipment> {
  if (shipment === undefined) return {};
  const { ref, rows } = shipment ?? {};
  if (typeof ref !== 'string' || ref.length === 0 || !Number.isInteger(rows) || rows <= 0) {
    throw substratError('validation_failed', 'shipment must be a non-empty ref and a positive number of rows');
  }
  return { ref, rows };
}

/** One event an operation emitted, as `onEmitted` reports it (#1746). */
export interface EmittedEvent {
  readonly type: string;
  /** The entity, as `<entityType>:<entityId>`. */
  readonly entity: string;
}

/**
 * #2762: one lifecycle move an operation caused, as `onEmitted` reports it (`transition-notes.ts`
 * states the rule): the state the entity left first and the one it reached last, `from` being
 * `null` for an entity the call created.
 */
export interface EmittedTransition {
  /** The entity, as `<entityType>:<entityId>`. */
  readonly entity: string;
  readonly from: string | null;
  readonly to: string;
}

/** What `InvokeOptions.onEmitted` receives (#1746). */
export interface EmittedReport {
  readonly events: readonly EmittedEvent[];
  readonly total: number;
  /**
   * #2762: the lifecycle moves the operation caused, as `ctx.noteTransition` noted them, at most
   * `TRANSITION_REPORT_CAP` entities. Absent when nothing was noted — "not recorded", since a
   * module that does not hand `assertTransition` its context notes nothing — and from a host that
   * predates it. `[]` means moves were noted and each entity came back to where it started.
   */
  readonly transitions?: readonly EmittedTransition[];
}

/** The capability stub — the ONLY way code outside the scope reaches it. */
export interface ScopeStub {
  readonly tenantId: TenantId;
  readonly scopeId: ScopeId;
  /**
   * Which KIND of subject this stub acts as (#1746): a principal, a connection, a
   * schedule (`system`), a capability holder or a peer vertical. The door that minted
   * the stub decides it, so it is known before any invoke and on the failure path too,
   * which is what lets the invocation log facet a refused request by who asked.
   *
   * Optional because a stub is an interface a vertical may implement or wrap itself. An
   * absent kind reads as unrecorded, never as a principal.
   */
  readonly subjectKind?: CheckSubject['kind'];
  /** The host holds this stub to reads (`ScopeDelegation.readOnly`): a door that asked for it and is not told so calls nothing. */
  readonly readOnly?: true;
  invoke<O = unknown, I = unknown>(
    operation: string,
    input?: I,
    options?: InvokeOptions,
  ): Promise<O>;
  /**
   * The permission keys this stub's person could pass a check for in this scope (#3360): held at
   * the node (roles and orgs expanded) or on at least one entity, capped by the stub's delegation.
   * Sorted, each once. What `mountMcp` filters `tools/list` by, so a person who may do ten things
   * is shown ten tools.
   *
   * A read for presentation, never authorization: every invoke still checks. Present only on a
   * stub `getScope` minted for a person; absent on every other door's stub, and on a stub a
   * vertical implements or wraps itself, which a reader treats as "unknown" and does not filter.
   * Not counted as a check (#2387).
   */
  heldPermissions?(): Promise<PermissionKey[]>;
  /**
   * Many declared reads over one moment of the scope, each answered or refused on its own
   * (`read-together.ts` holds the rules). Everything runs in one transaction that is rolled back, so
   * a read that writes is not answered here: it is told to use `invoke`.
   *
   * The caller names which operations are reads. The host does not know, and needs not: what a
   * write would leave behind is rolled back either way.
   *
   * Present only on a stub minted for a person, impersonated or delegated ones included. Absent on
   * every other door's stub and on one a vertical implements itself; a caller then uses `invoke`.
   */
  readTogether?(reads: readonly TogetherRead[], options?: ReadTogetherOptions): Promise<TogetherAnswer[]>;
  /**
   * Open the signal socket of `GET /api/reads` (#4361 row 6, `read-signals.ts`): answer the upgrade
   * with the runtime's own response, a 101 or a refusal to return as it is. `table` is the reads the
   * page may watch on it. Present only on a host that holds sockets, and only on a stub minted for a
   * person acting as themselves: an impersonated or a delegated one polls.
   */
  watchReads?(request: LiveUpgradeRequest, table: ReadTable): Promise<unknown>;
  /**
   * A process run's status, for the person following it (D-90): the kernel's `processRunStatusFor`
   * over this scope. `null` when the run is not theirs to read, as when it does not exist.
   *
   * Present on a stub minted for a person acting as themselves, not on an impersonation session's or a
   * delegated one's, since a process is started by neither; and on another app's peer stub, for a run that
   * app's own call started. Absent on every other door's stub.
   */
  runStatus?(runId: string): Promise<ProcessRunStatus | null>;
  /**
   * The files surface for the subject this stub already acts as (#3140): the person is the stub's,
   * never a bare argument, so code holding only a stub cannot name another. The same surface
   * `ScopeHost.attachments(principal, …)` mints, under the same gate; bytes go straight to the blob
   * store and never ride `invoke`.
   *
   * Optional because a stub is an interface a vertical may implement or wrap: a wrapper that drops
   * it reads as "no files". Present only on a stub minted for a person acting as themselves; absent
   * on a delegated, impersonated, system, connection, capability or peer stub, whose ceilings and
   * narrowing a files surface minted another way would not carry.
   */
  attachments?(): Promise<ScopeAttachments>;
}

/**
 * Observers a caller may attach when minting a stub (#458). Harness-level, not
 * module-level: module code never sees these — they exist so the HTTP layer
 * around an operation can react to what the operation did without the module
 * carrying a new surface.
 */
/**
 * Who calls through `ScopeHost.getChildScope` (#2995): the calling scope, which the host holds to be
 * the child's parent, and the actor the call acts for. These are the facts K-66's second envelope
 * carries on the hosted path as the calling scope and the actor.
 */
export interface ChildScopeCaller {
  /** The calling scope. A host refuses a child whose recorded parent is any other scope. */
  readonly parentScopeId: ScopeId;
  /**
   * Who the call acts as. A person, as the parent's own door named them: every check in the child is
   * their own grants there. Or the app itself (K-64), where the child's type declares `accepts:
   * ['app']`: the call runs through `moduleId`'s system door in the child, so every check is that
   * module's own `system:` grants in the child, never the parent's. `getChildScopeStore` takes either:
   * the app's store call spends a proof that module's system door minted in the child.
   */
  readonly actor:
    | { readonly kind: 'person'; readonly principal: PrincipalId }
    | { readonly kind: 'app'; readonly moduleId: ModuleId };
}

/** `getScope`'s options: the person's door is the only one an address may arrive through. */
export interface PersonScopeOptions extends ScopeStubOptions {
  /**
   * What the door's sign-in says is this person's verified address (K-61), through
   * `verifiedEmailOf`. Carried on the same trust as the `principal` beside it, which the door
   * also names. Leaving it out is safe: `ctx.verifiedEmail` is then null.
   */
  verifiedEmail?: string | null;
  /**
   * The person is acting through another app (#3161): `actor` is that app as the issuer names it
   * (a client id), carried for the record; `scope` is the keys delegated to it, a CEILING over what
   * the person holds and never a grant. Every permission decision an invocation through this stub
   * makes — `ctx.check`, entity checks, the grant-scoped read behind a filtered list,
   * `ctx.grant`/`ctx.revoke`'s re-check, `ctx.canAssign`, the guards and the host's own checks before
   * the handler — refuses a key outside `scope` exactly as it refuses a key the person lacks. An
   * empty `scope` admits nothing. Absent: the person acting directly, as before. A malformed one is
   * refused at `getScope` (`validation_failed`), never ignored. With `via`, the call also passes
   * the peer door's admission for that vertical (declared, switched on) on every invoke, and is
   * refused `forbidden` as the peer itself would be. With `readOnly`, an operation that changes a
   * row is refused `forbidden` and rolled back.
   */
  delegation?: ScopeDelegation;
}

export interface ScopeStubOptions {
  /**
   * Fired after an invoke through this stub COMMITS having enqueued platform
   * requests via `ctx.requestPlatform`, with how many. A vertical's request
   * handler uses this to flag its response `x-substrat-platform-request`
   * (`PLATFORM_REQUEST_HEADER`) so the router kicks an immediate drain of this
   * scope (#381) — p50 provisioning latency drops from sweep-cadence to seconds.
   * Never fired for a rolled-back operation: an intent that did not survive its
   * transaction is not a signal. Purely advisory — a missed callback costs one
   * sweep interval, nothing more.
   *
   * `scopeId` is the scope the intents were enqueued in — the one this stub invokes. A
   * vertical that serves several scopes under one hostname picks the scope per request,
   * so the router's routed scope is not always it; the flag names it so the kick drains
   * where the intents actually are.
   */
  onPlatformRequests?: (count: number, scopeId: ScopeId) => void;
  /**
   * Fired after an invoke through this stub COMMITS having added outbox rows of a type this
   * deployment exports to other verticals (#1705), with how many. Its own emits and those of
   * the in-scope consumers that ran in its post-commit tail both count. A vertical's request
   * handler flags its response `x-substrat-exported-events` (`EXPORTED_EVENTS_HEADER`), and
   * the router's drain kick then also runs this producer's outgoing edges, so delivery takes
   * seconds instead of one sweep interval. Never fired for a rolled-back operation, or by a
   * deployment that exports nothing. Purely advisory, like `onPlatformRequests`.
   */
  onExportedEvents?: (count: number) => void;
}

export interface SqlMigration {
  /** Ordered, unique per module, e.g. '0001-init'. Journaled per (module, version). */
  version: string;
  sql: string;
  /**
   * Data this migration MOVES, verified (#115): `{ source: target }`, both `table` or both
   * `table.column`. The kernel refuses a migration that loses rows or values a scope holds
   * (`migration-fence.ts`); a move excuses the source's loss only when the target gained at least
   * what the source held, and a table moved whole only when each of its columns that held values
   * arrives under the same name or is declared by name. Reviewed in the migration diff beside the SQL, and not part of the
   * SQL's digest. The planner never writes it: a generated migration loses nothing.
   */
  moves?: Readonly<Record<string, string>>;
  /**
   * Data this migration deliberately LOSES (#115): `{ target: why }`, where target is `table`
   * (its rows, or the table itself) or `table.column` (its values, or their storage class — a
   * deliberate retype, a widening included, is declared here). The
   * reason is required and is what a reviewer reads. Anything lost and not declared here or in
   * `moves` refuses the migration in a scope that holds it.
   */
  discards?: Readonly<Record<string, string>>;
}

/**
 * The deployed migration frontier — what "up to date" means for THIS host build
 * (kernel-design §5.3, #49). `total` counts the registered (module, version)
 * pairs, which is exactly the number `scope.schemaVersion` counts toward, so
 * "which scopes are behind" is a directory comparison and never a fan-out
 * (§5.4). In a multi-deployment fleet each deployment has its own frontier —
 * this describes the modules registered on this host, nothing more.
 */
export interface MigrationFrontier {
  total: number;
}

/**
 * What one deliberate migration attempt did (`migrateScope`, the sweep's retry
 * affordance — #49).
 *
 * A structured result, NOT a throw, and deliberately so: the wake paths
 * (`getScope`, `invoke`) must keep rejecting so a half-migrated scope fails
 * closed on every operation (#50's near-regression), but the sweep is not a
 * request — a failure is a state it reports and backs off from, not an
 * exception. `noop` means this host had nothing pending for the scope: either
 * it is at the frontier already, or the scope's modules live in a different
 * deployment (the control plane sweeping a fleet it does not run) — in both
 * cases no state was touched, so a foreign host can never clear a failure it
 * knows nothing about.
 */
/**
 * #2185: what a provision or reconcile reports about the scope it ran in, recorded beside its
 * receipt (`HostAdmin.markScopeProvisioned`). An object so a later report joins it in the same
 * write rather than as another call.
 */
export interface ReconcileOutcome {
  /**
   * Every retirement the reconciled version declares finished in the scope: the deployment
   * answered that it left none open, or the version retires nothing. Absent reads as not finished.
   */
  retirementsFinished?: boolean;
  /**
   * #2184: the types of the reconciled version's bootstrap shapes with a table holder that the
   * scope has ever bound through a link (its sticky `shape-bound` records), sorted. Absent reads as
   * unknown: every such shape of the version counts as bound.
   */
  boundShapes?: string[];
  /**
   * App contracts step 5b: the contract bindings the reconcile delivered (`seatedContractsOf`). Absent
   * reads as none, so an install the directory holds bindings to is reconciled again.
   */
  contracts?: string[];
  /**
   * #4795: the tenant's entitlements the reconcile delivered (`seatedEntitlementsOf`). Absent reads as
   * unknown: the install is reconciled again.
   */
  entitlements?: string[];
  /**
   * The serving pin the scope had when the reconcile was read. The receipt is written only while the
   * scope still has it: a scope moved to another script since was reconciled in the copy it left, and
   * the copy it runs in is still owed one. Absent writes whatever the route.
   */
  routedBy?: { ref: string | null };
}

/** Which of a tenant's connection grants `listConnectionGrants` answers: the live ones, unless it says. */
export interface ConnectionGrantsOf {
  /**
   * The grants taken back on this scope and not given again since, tenant-wide ones included: what a
   * copy of the scope that was read before the removal still holds.
   */
  takenBackOn?: ScopeId;
}

export type MigrateScopeOutcome =
  | { status: 'migrated'; schemaVersion: string }
  | { status: 'noop' }
  | { status: 'failed'; failure: { version: string; error: string } };

/**
 * How a module (engine or vertical) joins a host: manifest + migrations +
 * operations in one registration. Migrations apply lazily per scope, inside
 * the scope's serialization domain, journaled in `_substrat_migrations`
 * (design doc §5.3 in miniature). Operations are the module's default
 * bindings (K-16); in-scope functions need no registration — they are plain
 * exports called by other modules' handlers.
 */
/**
 * Event consumers run as ordinary in-scope operations under a system actor,
 * delivered at-least-once (kernel delivery journal); handlers must be
 * idempotent. Ordering is guaranteed only within (scope, module) — K-11.
 */
export type ConsumerHandler = (ctx: OperationContext, event: DomainEvent) => void | Promise<void>;

/**
 * A handler for an event ANOTHER vertical of the same tenant exported (#1705). It is registered
 * under `ModuleRegistration.imports`, keyed by the producing vertical's slug and the event type,
 * and declared in the manifest as `events.consumes: [{ from, type, schemaVersion }]`.
 *
 * It runs in this scope's own transaction, one per (event, module), with its delivery journal
 * row, exactly as a consumer does. So a delivery is at-least-once across the edge and its
 * effect happens once. The event is the crossed fact (`ImportedEvent`): the payload and the
 * entity, never the producer's actor or authorization record. `event.source` says which
 * vertical and scope it came from. That is data, never authority.
 *
 * Parse the payload with your OWN schema. The producer's types are another team's deployed
 * code, and the version you declared is the only one you will be handed.
 */
export type ImportHandler = (ctx: OperationContext, event: ImportedEvent) => void | Promise<void>;

/**
 * What a module hears when an event it imports was withheld on the way (K-75, #4511): about a person,
 * classified, of another version, past the hop cap, or undecodable. Registered under
 * `ModuleRegistration.withheld`, keyed by the producing app's slug, and called for every withheld
 * event of a type the module imports from it. The event is named and not carried: its id, type,
 * entity and reason, never a payload.
 *
 * It runs as an import handler does, as the producer's peer, in one transaction with the event's
 * journal row, which stays the dead letter it always was: the content did not arrive. Once journaled
 * it is not called again for that event. If it throws, nothing it wrote stays and the dead letter
 * says so. A module that keeps a copy of another app's entity marks the entity to be read again,
 * because a withheld event that was the entity's last is followed by nothing that would say so.
 */
export type WithheldHandler = (ctx: OperationContext, event: WithheldImport) => void | Promise<void>;

/**
 * One membership change for `HostAdmin.applyMembership` (#1184): a TENANT-level role assigned
 * or taken away and, when `orgId` is given (#2047), the org joined or left in the same unit.
 */
export type MembershipChange = {
  tenantId: TenantId;
  principal: PrincipalId;
  /** The tenant-level role assigned or taken away. */
  roleKey: string;
  /**
   * Whose authority bounds the write (§5.1) — the inviter of an add, the remover of a removal:
   * the unit applies nothing unless this principal covers every permission `roleKey` carries,
   * read inside the unit (`tenantCoverage`).
   */
  boundedBy: PrincipalId;
  /**
   * The org joined (an add) or left (a removal) beside the role (#2047). Bounded by membership:
   * the unit applies nothing unless `boundedBy` is a live member of it, read inside the unit
   * (`liveOrgMembership`). A member holds everything the org confers — its grants in each
   * scope's own store included — so that is the whole bound, and no scope is read. A join's
   * membership expires no later than `boundedBy`'s own (`joinedMembershipExpiry`). Absent, the
   * change is the role alone.
   */
  orgId?: OrgId;
} & (
  | {
      op: 'add';
      /** Apply nothing when `principal`'s removal fence stands at or after this instant. */
      unlessRemovedSince: Instant;
    }
  | { op: 'remove' }
);

/**
 * What the unit did: applied, or why not — fenced by a removal (an add only), out of the role's
 * bound, or out of the org's (#2047: `boundedBy` is no live member of it). A removal that
 * applied says whether it took anything (`changed`); one that took nothing still raised the
 * fence. `reserved` (#2430) is an add of a role carrying a key a module registered on the host
 * reserves to a system principal, which no person confers (`reservedRoleRefusal`), as its text.
 */
export type MembershipChangeResult =
  | { applied: true; changed?: boolean }
  | { applied: false; removedAt: string }
  | { applied: false; missing: PermissionKey[] }
  | { applied: false; unknownRole: string }
  | { applied: false; unknownOrg: OrgId }
  | { applied: false; notMember: OrgId }
  | { applied: false; reserved: string };

/**
 * An **executor**: out-of-band host code that effects, outside a scope, what a module
 * asked for inside one (K-22 §4.2; D-18's triage rule — effects on the outside world
 * are connectors).
 *
 * Why this rather than an in-scope capability: some effects are not scope-local.
 * Membership tuples are tenant-wide and live in the directory, so an in-scope write
 * would be a cross-DO write inside a scope transaction — two serialization domains,
 * no coordinator, and an orphaned membership if the scope transaction rolls back
 * after the directory write lands.
 *
 * The connector has no such hazard: the module's `ctx.emit` commits WITH its domain
 * write, so a rollback leaves no event and nothing to effect. The executor then runs
 * at-least-once from the outbox — so handlers must be idempotent, exactly as
 * consumers must.
 *
 * It receives `HostAdmin`, not `ctx`: it acts with platform authority, which is
 * precisely what module code must never hold. Admin writes it makes through the `admin`
 * it is handed are stamped with the causing event's id (`causedBy`), so the split trail
 * joins. That `admin` is bound to this one event, never the host's own (#2055). A handler
 * that writes for a person attributes from it — `admin.attributed(onBehalfOf)` — which keeps
 * the event (#2069); a view of the HOST knows nothing of the event.
 *
 * A handler that decides an event must never be effected RETURNS `refuseDelivery(reason)`
 * (#1184). The delivery is journaled terminal with the reason, never retried. A return
 * value rather than a thrown error, so module code cannot produce one: the most an
 * operation can do is throw, and a throw is retried like any other failure.
 */
export type ExecutorHandler = (
  admin: HostAdmin,
  event: DomainEvent,
  scope: ExecutorScope,
) => void | DeliveryRefusal | Promise<void | DeliveryRefusal>;

/**
 * The scope an executor's event came from, as the executor may read it (#1184).
 *
 * Here rather than through `HostAdmin` or the host, and the pure adapter is why: its
 * handler runs INSIDE the scope's actor task, and every host read of a scope re-enqueues
 * on that actor, so `host.canAssign` from a handler waits on the task holding it and never
 * returns. The adapter builds this to suit where the handler runs, as it builds a
 * connector's `openAttachment`.
 *
 * Reads only, and checks no permission: the caller is host code that already holds
 * platform authority. Both answer about the event's own (tenant, scope), never another.
 */
export interface ExecutorScope {
  /** One entity's history in this scope — `readHistory`'s answer, oldest first. */
  history(entity: EntityRef, page?: ListPage): Promise<Page<HistoryEntry>>;
  /**
   * May `principal` confer `roleKey` at this scope's node, or at the tenant node
   * (`level: 'tenant'`)? The K-21 set comparison `ctx.canAssign` answers, narrowing-aware,
   * over the tenant's projected role. Throws `unknownRoleError` for a role this tenant does
   * not define.
   */
  covers(principal: PrincipalId, roleKey: string, level: 'scope' | 'tenant'): Promise<Coverage>;
  /**
   * K-82: effect a scope-level add or removal in this scope, as ONE task of it
   * (`applyScopeMembershipIn`): the fence, the bound, the role and its record. Answers
   * `{ notOwn: true }` and writes nothing at a scope whose roles are not its own, which the membership
   * executor retries rather than refuses. Absent on a host
   * from before K-82.
   */
  applyScopeMembership?(change: ScopeMembershipChange): Promise<ScopeMembershipResult>;
  /**
   * K-82: `principal`'s scope roles here now and their position, read in one task of this scope
   * (`scopeMembershipStateIn`), for the rollback copy. Absent on a host from before it.
   */
  scopeMembershipOf?(principal: PrincipalId): Promise<ScopeMembershipState>;
}

/**
 * What one executor delivery did inside the call that emitted its event (#1184) — what
 * `InvokeOptions.onExecutorOutcomes` reports. `refused` is terminal by the handler's own
 * decision; `dead-lettered` is terminal by exhaustion; `retrying` will be tried again.
 */
export interface ExecutorOutcome {
  readonly executorId: string;
  readonly eventId: string;
  readonly eventType: string;
  /** The event's entity, as `<entityType>:<entityId>` — how a caller finds its own event. */
  readonly entity: string;
  readonly outcome: 'delivered' | 'retrying' | 'dead-lettered' | 'refused' | 'inert' | 'routed';
  /** The refusal reason, or the failure's message. Absent on a delivery. */
  readonly error?: string;
}

/** One delivery's `ExecutorOutcome` — the one builder both adapters report through. */
export function executorOutcomeOf(
  executorId: string,
  event: DomainEvent,
  outcome: ExecutorOutcome['outcome'],
  error?: unknown,
): ExecutorOutcome {
  return {
    executorId,
    eventId: event.id,
    eventType: event.type,
    entity: `${event.entity.entityType}:${event.entity.entityId}`,
    outcome,
    ...(error === undefined ? {} : { error: error instanceof Error ? error.message : String(error) }),
  };
}

/**
 * What one drain pass did. `retrying` and `deadLettered` are the numbers a
 * health surface reports; a caller that ignores them learns nothing, which is
 * the failure mode the old silent path had.
 */
export interface ExecutorDrainReport {
  attempted: number;
  delivered: number;
  /** Failed, still under `maxAttempts` — scheduled for a later pass. */
  retrying: number;
  /** Failed at `maxAttempts` — terminal, and the row keeps the last error. */
  deadLettered: number;
  /**
   * Connector deliveries a CP-less host turned into `connector:<provider>` platform
   * intents instead of running (#574 phase 3). Counted separately from `delivered`
   * because the effect has not happened yet — the platform's drain owns it now. A
   * harness treats a non-zero count like `ScopeStubOptions.onPlatformRequests`: flag
   * the response so the router kicks an immediate drain.
   */
  routedToPlatform?: number;
  /**
   * Connector deliveries a CP-less host left due because the scope's room for routed deliveries
   * was full (#3365, `MAX_PENDING_CONNECTOR_DISPATCHES`). Not attempts: nothing was journaled, so
   * each is routed by the first pass after a drain has made room. A harness treats a non-zero
   * count like `routedToPlatform` — it asks for a drain, which is what makes that room.
   */
  awaitingRoom?: number;
  /**
   * Deliveries journaled as not executed because the scope is not primary — a fork, a
   * snapshot or a preview, which cause no outbound effects (#2005, `INERT_SCOPE_REASON`).
   * Terminal and counted apart from `deadLettered`: nothing failed, the platform declined.
   */
  inert?: number;
  /**
   * The scope's lifecycle holds its work (#1713): a suspended or archived scope, or one under a
   * suspended or deleting tenant, as a CP-less host reads it from the scope's own storage.
   * Nothing was attempted and every due delivery is still due, so the first pass after the scope
   * is live again delivers it. Absent otherwise.
   */
  lifecycleHeld?: true;
  /**
   * K-69: a pass that leaves the scope's retries to its alarm (`alarmRunsRetries`) found that alarm
   * takes every delivery's retries AND its first attempts, so the pass read nothing (or the host
   * registers no delivery at all). What lets a sweeper's pass visit the scope only as a net
   * (`SUBSTRAT_SWEEP_NET`). Absent otherwise, and from a host that predates it.
   */
  alarmOwned?: true;
  /**
   * K-69: deliveries whose due work the visit found already overdue (more than a minute) with the
   * scope's alarm unset, set later or stuck in the past: a lost or late alarm, which this visit re-armed. Also
   * a first attempt the alarm held and lost, which the visit took back and made itself once
   * `SUBSTRAT_EXECUTOR_FIRST_DUE` was unbound. Absent when none.
   */
  overdue?: number;
}

/**
 * A module's recurring-work declarations, as `registeredSchedules` reports them
 * (#383): the module id the sweep runs `runDueSchedules` against, plus the declared
 * schedules. No vertical: a vertical's runtime serves only its own scopes, and the
 * module-less control-plane host registers nothing, so the sweep enumerates active
 * scopes once and runs each registration on each — no cross-vertical reach exists to
 * filter out.
 */
export interface ScheduleRegistration {
  moduleId: ModuleId;
  schedules: ScheduleSpec[];
}

/** A module's declared freshness expectations (#1232), as the host registered them. */
export interface FreshnessRegistration {
  moduleId: ModuleId;
  freshness: FreshnessSpec[];
}

/**
 * What `checkFreshness` decided to RECORD for one scope in one pass (#1232).
 * Already gated: the evaluator writes on verdict CHANGE or on the
 * `FRESHNESS_HEARTBEAT_MINUTES` heartbeat, so every entry here is a row —
 * a pass with nothing newly true reports an empty list, and that emptiness
 * stays unambiguous because the heartbeat clock bounds it.
 */
export interface FreshnessReport {
  checks: {
    eventType: string;
    /** ok = evidence within the window; failed = stale; skipped = never observed. */
    outcome: 'ok' | 'failed' | 'skipped';
    /** The newest matching event at evaluation time; null = never observed. */
    observedAt: string | null;
    withinHours: number;
  }[];
  /**
   * K-69: the scope took the checks onto its own alarm (`alarmRunsFreshness`), so the pass judged and
   * recorded nothing. Absent otherwise, and from a host that predates it.
   */
  byAlarm?: true;
  /** K-69: the checks were due more than a minute ago and the scope's alarm had not taken them (`ExecutorDrainReport.overdue`). */
  overdue?: true;
}

/**
 * What `runDueSchedules` did for one scope in one pass (#383). A schedule inside its
 * cadence window is `skipped`; a due one is `fired` (its operation ran) or `failed`
 * (the operation threw — recorded, never allowed to stop the others).
 *
 * A module switched off on the scope (#1666, `revokeFromSystem`) reports every schedule
 * `skipped` with `switchedOff: true`, due or not: nothing ran, and that was decided, so
 * it is neither a failure nor an absence. `skipped` rather than a new outcome because
 * the durable sweep record parses outcomes on the platform side, and a vertical newer
 * than its control plane must not emit a value that refuses the whole batch.
 */
export interface ScheduleRunReport {
  fired: number;
  skipped: number;
  failed: number;
  /**
   * The module is switched off on this scope (#1666) — every `skipped` above is that,
   * not a cadence window. Optional and absent otherwise, so a stored or pre-widening
   * report stays valid. A module a PITR rewind holds off until its switch is back in the
   * scope (#1819, Cloudflare only) reports the same. The system door refuses that module's
   * other calls too, a job run's among them (#1834).
   */
  switchedOff?: true;
  /**
   * The scope's lifecycle holds its work (#1713, a CP-less host reading the scope's own
   * storage): every schedule is `skipped` and no cadence row moved, so a schedule that came
   * due meanwhile fires once on the first pass after the scope is live again. Absent otherwise.
   */
  lifecycleHeld?: true;
  /**
   * Per-schedule failures on this scope: the operation name and the error. One entry is
   * not a schedule's: `operation: 'switch-hold'` says the rewind hold (#1819) could not be
   * read. The pass applied only holds it had already read, and its message says which case
   * it was. Nothing else about the pass changes.
   */
  errors: { operation: string; error: string }[];
  /**
   * Per-schedule outcomes, in declaration order (#1232) — what the durable sweep
   * record is written from, since the counters above cannot say WHICH schedule
   * fired. Optional so a pre-widening fake or a stored report stays valid; both
   * adapters' drivers always fill it.
   */
  runs?: { operation: string; outcome: 'ok' | 'failed' | 'skipped'; reason?: ScheduleSkipReason }[];
  /**
   * The positions in `runs` of the ok runs that emitted no event and asked the platform for nothing
   * (`SWEEP_IDLE_HOLD_MS`; never a purge). Beside `runs` rather than on its entries, so a caller that
   * pins a run entry exactly reads the same entry as before. Absent when no run was idle.
   */
  idleRuns?: number[];
  /**
   * Platform requests this pass's runs enqueued (#2431): exactly what
   * `ScopeStubOptions.onPlatformRequests` reports for each fire's invoke. That is the
   * `ctx.requestPlatform` calls the operation itself committed, plus, on Cloudflare, the
   * connector deliveries its tail routed to the platform. It is not a consumer's requests from
   * that tail, and not those of a fire whose invoke threw after the operation committed.
   *
   * When this is set, a `runPlatformSweep` given `drainPlatformRequestsFn` drains the scope
   * again right after its schedules, if its drain phase reached the scope, so a scheduled
   * write waits seconds rather than one sweep interval. A hosted vertical's scope sweeper has
   * no such drain (D-40): there the count is reported, and the requests wait for the control
   * plane's sweep. Whatever is not counted waits for the next drain, as it always did. Absent
   * when the count is zero, and from a host that predates the field. A purge horizon's runs
   * count the same on both hosts: each committed purge's `ctx.requestPlatform` calls (on the
   * SQLite host every purge is an invoke and counts like one; on the Durable Object host the
   * scope reports them as `PurgePass.platformRequests`), plus, on the Durable Object host, the
   * deliveries their events route to the platform. A purge that threw adds nothing.
   */
  platformRequests?: number;
  /**
   * #2517: the part of `platformRequests` the purge horizons' runs enqueued as module intents, the
   * rows `MODULE_INTENT_ROOM_SQL` counts toward the cap a later purge head is refused by. Not the
   * deliveries their events route, which have a room of their own. A sweep running another module's
   * schedules on the same scope in the same tick passes the running sum on
   * (`ScheduleTick.earlierPurgeRequests`). Absent when zero, and from a host that predates it.
   */
  purgeRequests?: number;
  /**
   * #2517: purge runs whose head waits for the next tick because the tick's earlier purges filled
   * the queue (`PurgePass.deferred`). Each is also in `skipped`, never `fired`, and its run is
   * `skipped`: it ran nothing and moved no cadence row. Absent when none.
   */
  deferred?: number;
  /**
   * K-69: schedules the scope left to its own alarm (a purge due by event, a `due: 'event'` schedule
   * that has run under that form, a cadence where the deployment puts those on the alarm), which the
   * pass only armed. Each is also in `skipped`. Equal to `skipped`, with nothing fired or failed, the
   * scope's alarm holds every schedule of the module. Absent when none, and from a host that predates it.
   */
  byAlarm?: number;
  /** K-69: the alarm's schedules this visit found already overdue, with the alarm unset or later (`ExecutorDrainReport.overdue`). */
  overdue?: number;
  /**
   * K-69: schedules this call found due and left because another caller's run of them held the scope's
   * claim, or had run them by the time this call took it. Each is also in `skipped`. A caller that waits on its own clock asks again soon rather than a
   * cadence on, since the holder may end without recording a run. Reported only by a host whose scopes
   * run their schedules from their own alarm (the Durable Object host); absent when none, from a host
   * that predates it, and from the SQLite host, which skips such a run the same way without counting it.
   */
  claimHeld?: number;
}

/**
 * Why a `skipped` run did not run, as the host that skipped it knows: its schedules are switched off or
 * held on the scope (`switched-off`), the scope's lifecycle holds it (`lifecycle`), or it is a purge head
 * deferred because the tick's earlier purges filled the platform-request queue (`deferred`). Set on every
 * skipped run a current host reports, so a mixed pass labels each run by its own reason; absent from a
 * host that predates it, where the report's own flags are all a reader has.
 */
export type ScheduleSkipReason = 'switched-off' | 'lifecycle' | 'deferred';

/** #2517: what a sweep tick already did to a scope before a `runDueSchedules` call. */
export interface ScheduleTick {
  /** Platform requests the purge runs of the tick's earlier calls on this scope enqueued (their `purgeRequests`). */
  earlierPurgeRequests?: number;
  /**
   * #3540: the call comes from the scope's OWN alarm, which found a purge due by event
   * (`purgeDueAt`). Only the module's purge schedules run, each whatever its cadence row says (the
   * scope decided it is due, and the scope re-checks every cutoff inside each purge); its other
   * schedules are left to the pass. A host older than the field reads it as an ordinary pass.
   */
  purgeAlarm?: true;
  /**
   * #3540: the caller is a coordinator that can take a scope alarm's call (the scope sweeper's
   * `runScopePurges`), so a scope whose purges are due by event may answer a pass `byAlarm`: arm its
   * own alarm, and run nothing here. Absent, the scope runs the pass's purges as it always did, which
   * is what keeps an older coordinator from leaving them to an alarm nothing would answer.
   */
  alarmRunsPurges?: true;
  /**
   * #3540: the call comes from the scope's OWN alarm, which found work due by event: its purges
   * (as `purgeAlarm`) and its `due: 'event'` schedules whose date has come (`readScheduleDue`). A
   * cadence schedule is left to the pass. A host older than the field reads it as an ordinary pass,
   * which is why a coordinator sends it only through `runScopeDue`, which an older scope never asks.
   */
  dueAlarm?: true;
  /**
   * #3540: the caller can take a scope alarm's `runScopeDue` call, so a `due: 'event'` schedule
   * that has run under that form may be left to the scope's alarm: the scope arms it and the pass
   * runs nothing. Absent, the pass runs it on its cadence, as it always did, which is what keeps an
   * older coordinator from leaving it to an alarm nothing would answer. Separate from
   * `alarmRunsPurges`, which a coordinator that cannot take that call already sends.
   */
  alarmRunsDue?: true;
  /**
   * K-69 (#3540): the deployment puts ordinary schedules on the scope's alarm too
   * (`CADENCE_DUE_BINDING`). Beside `alarmRunsDue`, a pass offers the scope its schedules with a fixed
   * cadence as it offers its `due: 'event'` ones; beside `dueAlarm`, the alarm runs those whose last
   * run plus cadence has come. Absent, the pass runs them on their cadence, as it always did.
   */
  alarmRunsCadence?: true;
}

/**
 * The host's clock (#812) — what `ctx.now()` reads.
 *
 * Injectable for the same reason `FetchLike` is: the thing outside the process
 * that a test cannot otherwise control. A host given no clock reads the wall
 * clock, which is every production path; a test hands in a frozen or scripted
 * one and gets a scenario that asserts the interesting case instead of avoiding
 * it.
 *
 * **Which host accepts one is not uniform, and the asymmetry is deliberate**
 * (#956). `SqliteScopeHostOptions.clock` takes this type, and #1160 made it the
 * instant the host judges elapsed time against as well as the one `ctx.now()`
 * reads — tuple expiry in the built-in checker, session expiry, entitlement
 * expiry, schedule cadence, a migration's `applied_at`.
 * `CloudflareScopeHostOptions` declares `clock?: never`, because the reads that
 * matter are DO-local: workerd constructs the ScopeDO, the host holds a stub of
 * it, and an option on the factory reaches the coordinator half only. A clock
 * that moved *some* of a host's judgements while carrying the pure adapter's
 * name would be worse than none, so the type refuses it. This interface is
 * therefore the seam the pure host honours in full, not a guarantee every host
 * makes; the cost — expiry transitions asserted on one adapter only — is written
 * up beside that `never` and in `apps/docs/reference/contract-tests.md`.
 *
 * Returns an `Instant` rather than a number so there is exactly one timestamp
 * format on the way in, and the host never has to guess whether it was handed
 * seconds or milliseconds.
 */
export interface Clock {
  (): Instant;
}

/**
 * What a connector sees. Strictly more than an executor: an executor effects
 * something in the DIRECTORY, a connector effects something in the OUTSIDE
 * WORLD, and only the second needs a per-tenant credential and egress.
 */
export interface ConnectorContext {
  readonly admin: HostAdmin;
  readonly tenantId: TenantId;
  readonly scopeId: ScopeId;
  /** The scope's vertical — half the key a connection is stored under. */
  readonly vertical: string;
  /**
   * The live connection for this provider, opened.
   *
   * Resolved as (this event's tenant, this scope's vertical, provider), so a
   * connector cannot reach a credential another vertical connected even by
   * accident — the tenant and vertical are ambient, not arguments. Throws when
   * there is none: a connector that runs without a credential would otherwise
   * fail later, further from the cause.
   *
   * `own` (#3530 step 6) opens THIS scope's own connection of the provider (`openConnection`'s
   * owner selector) and never the tenant's: the dispatch a named environment given connections of
   * its own runs, so its effects go through a connection it owns and never production's. Throws when
   * the scope owns none. Absent, the tenant's is opened, as before.
   */
  connection(provider: string, options?: { own?: boolean }): Promise<ScopedConnectorConnection>;
}

export type ConnectorHandler = (ctx: ConnectorContext, event: DomainEvent) => void | Promise<void>;

/**
 * A named, manifest-wired pre-condition on an operation (K-17; engine-protocol
 * §6, open question 11). One module CONTRIBUTES a predicate under a name; a
 * (usually different) module's manifest WIRES it to an operation via
 * `guards: [{ before, predicate, config }]`. The kernel runs it inside the
 * guarded operation's own transaction, immediately before the handler:
 *
 *   throw  → the operation is BLOCKED and the transaction rolls back (fail closed)
 *   return → the handler runs
 *
 * `config` is the manifest's config object, opaque to the kernel and parsed by
 * the predicate itself; `input` is the (already structured-cloned) operation
 * input. A predicate is a READ: it must not mutate — it is a gate, not a hook.
 * Star topology holds — the guarded engine knows nothing of the guarding one.
 */
export type GuardPredicate = (
  ctx: OperationContext,
  config: Record<string, unknown>,
  input: unknown,
) => void | Promise<void>;

/**
 * What an engine exports so a VERTICAL can consume its events with types (#696):
 * event type → payload shape, plus any sets of events that report the same fact
 * by different routes.
 *
 * ```ts
 * export type ProtocolEvents = {
 *   events: {
 *     'protocol.signed': ProtocolSignedPayload;
 *     'protocol.countersigned': ProtocolCountersignedPayload;
 *   };
 *   completionGroups: { signature: 'protocol.signed' | 'protocol.countersigned' };
 * };
 * ```
 *
 * TYPES ONLY — nothing here exists at runtime. The runtime contract is still the
 * fat payload and **the consumer's own Zod parse**: importing a producer's
 * validator is what turns version skew into a crash instead of a tolerated
 * absence. These types are for the compiler, not the boundary.
 *
 * VERTICAL-FACING ONLY. An engine consuming a sibling's event must NOT reach for
 * this — R1 (star topology) forbids the import, and the defensive parse is what
 * lets it ride out #128's dual-emit window. `engine-invoicing` consuming
 * `workorder.completed` with its own Zod view is the correct shape and stays so.
 */
export type EventContract = {
  readonly events: Record<string, unknown>;
  /**
   * group name → the union of event types in it. A consumer that handles one
   * member must handle all: completion often rides on whichever event happens
   * to arrive LAST, so handling a subset silently strands the entity.
   */
  readonly completionGroups?: Record<string, string>;
};

type UnionToIntersection<U> = (U extends unknown ? (k: U) => void : never) extends (k: infer I) => void
  ? I
  : never;

type AllEvents<C extends readonly EventContract[]> = UnionToIntersection<C[number]['events']>;

/** Every event type the declared engines emit. */
export type EventTypeOf<C extends readonly EventContract[]> = keyof AllEvents<C> & string;

/** The payload an engine declares for one of its event types. */
export type EventPayloadOf<C extends readonly EventContract[], K extends EventTypeOf<C>> = AllEvents<C>[K];

/**
 * A consumer whose `event.payload` is the producer's declared shape rather than
 * `unknown`. Same two-argument signature as `ConsumerHandler`, so this is purely
 * a narrowing.
 */
export type TypedConsumerHandler<P> = (
  ctx: OperationContext,
  event: Omit<DomainEvent, 'payload'> & { payload: P },
) => void | Promise<void>;

type AllGroups<C extends readonly EventContract[]> = UnionToIntersection<
  Extract<C[number], { completionGroups: Record<string, string> }>['completionGroups']
>;

/**
 * Every member of any completion group already partly handled.
 * The `[…] extends [never]` bracketing is load-bearing — a naked `extends never`
 * distributes and silently yields `never` for every group, disabling the check.
 */
type RequiredCompanions<C extends readonly EventContract[], Handled extends string> = {
  [G in keyof AllGroups<C>]: [Extract<AllGroups<C>[G] & string, Handled>] extends [never]
    ? never
    : AllGroups<C>[G] & string;
}[keyof AllGroups<C>];

type MissingCompanions<C extends readonly EventContract[], Handled extends string> = Exclude<
  RequiredCompanions<C, Handled>,
  Handled
>;

/**
 * `unknown` when every completion group is fully handled; otherwise DEMANDS the
 * missing members, so the compiler names the event that was missed.
 */
type Completeness<C extends readonly EventContract[], Handled extends string> = [
  MissingCompanions<C, Handled>,
] extends [never]
  ? unknown
  : { readonly [M in MissingCompanions<C, Handled>]: TypedConsumerHandler<never> };

/** eventType → typed handler, for the engines a vertical declares. */
export type TypedConsumers<C extends readonly EventContract[]> = {
  readonly [K in EventTypeOf<C>]?: TypedConsumerHandler<EventPayloadOf<C, K>>;
};

/**
 * The consumer map, typed against the engines a module composes (#696).
 *
 * With no declared engines this is exactly what it always was — an untyped
 * `Record<string, ConsumerHandler>` — so every existing module keeps compiling
 * unchanged. Declare engines and three things become compile errors: an event
 * type no declared engine emits, a payload field the producer does not send,
 * and a completion group handled only in part.
 */
export type ConsumersOf<C extends readonly EventContract[]> = [C] extends [readonly []]
  ? Record<string, ConsumerHandler>
  : TypedConsumers<C>;

/**
 * Inference site for the completeness check.
 *
 * `ModuleRegistration` is an interface, so it cannot see WHICH event keys a
 * module wrote — and completeness is a question about exactly that. This helper
 * captures them:
 *
 * ```ts
 * consumers: consumersFor<[ProtocolEvents]>()({
 *   'protocol.signed': async (ctx, event) => { … },
 *   'protocol.countersigned': async (ctx, event) => { … },
 * })
 * ```
 *
 * Omit the second and it does not compile: *Property '"protocol.countersigned"'
 * is missing*.
 */
type ConsumerMap<C extends readonly EventContract[], H> = {
  readonly [K in keyof H]: K extends EventTypeOf<C> ? TypedConsumerHandler<EventPayloadOf<C, K>> : never;
};

export function consumersFor<const C extends readonly EventContract[]>() {
  return <const H extends ConsumerMap<C, H>>(handlers: H & Completeness<C, keyof H & string>): H => handlers;
}

export interface ModuleRegistration<C extends readonly EventContract[] = []> {
  manifest: ModuleManifest;
  migrations?: SqlMigration[];
  /**
   * The module's operations: its handlers and, derived from their declaration, the input schemas
   * the host parses with, the `If-Match` concurrency map and the idempotency opt-outs (#1835).
   * From `operationsFor(declaration)(handlers)` or, for a module with no declared surface,
   * `undeclaredOperations(reason, handlers)` — never an object literal:
   *
   * ```ts
   * ...operationsFor(rallyOperations)({ 'rally/book': bookOp, … }),
   * ```
   *
   * **This is where "parse, don't trust" is kept, rather than in 85 handlers** (#893).
   * `OperationShape.input` calls itself *"the SAME Zod object the handler parses"* and across
   * the fleet it mostly was not — rally declared 32 inputs and parsed 2. The schemas, the
   * concurrency the host compares between `BEGIN` and the guards (#129) and the opt-outs (#116)
   * used to be three more optional fields beside the handlers, so a module could hand over the
   * handlers and forget the rest, or pair them with another declaration's. One value closes both.
   *
   * A schema or a concurrency entry naming no bound operation is an error: it enforces nothing
   * and reads as coverage. The inputs also carry the declared surface (#119) the host derives
   * its trash refusal from, so a module with a trashable entity must bind through `operationsFor`.
   */
  operations?: BoundOperations;
  /**
   * eventType → handler; the types must appear in manifest.events.consumes.
   *
   * Untyped by default. A vertical that declares the engines it composes —
   * `ModuleRegistration<[ProtocolEvents]>` — gets typed payloads, rejection of
   * event types nobody emits, and (via `consumersFor`) rejection of a
   * half-handled completion group. See `EventContract` (#696).
   */
  consumers?: ConsumersOf<C>;
  /**
   * Handlers for events other verticals export (#1705): producer slug → event type → handler.
   * Each (slug, type) must be declared in `manifest.events.consumes` WITH `from: slug`.
   *
   * A separate map from `consumers` on purpose. A type can arrive both ways, for example two
   * verticals composing the same engine, and the two are different deliveries with different
   * authority. The separation is also what keeps a host that predates #1705 safe: it never
   * reads this map, so it cannot wire an import in as a local consumer of the same type name.
   */
  imports?: Record<string, Record<string, ImportHandler>>;
  /**
   * K-75 (#4511): producer slug → what this module does when an event it imports from that app was
   * withheld (`WithheldHandler`). A slug it imports nothing from is refused at registration. Absent:
   * a withheld event is a dead letter and nothing more, as before.
   */
  withheld?: Record<string, WithheldHandler>;
  /**
   * Named guard predicates this module contributes to the host — the code half
   * of `manifest.guards`. Names are module-namespaced like operations
   * ('protocol/all-signed'). Predicate names are global: two modules may not
   * contribute the same name.
   */
  predicates?: Record<string, GuardPredicate>;
  /**
   * This module's own step in a subject erasure (#2068), for the rows its declared
   * `erasure: { subjects }` cannot reach — a link the row does not hold itself. Run by
   * `shredSubject` inside the erasure's one transaction, after the declared entities and
   * before the key is destroyed; a throw refuses the whole erasure and rolls it back.
   * Synchronous, idempotent, and handed a `sql` that reaches the module's own tables only
   * (`module-erasure.ts`). Requires `manifest.erasure`, whose `tables` is that reach.
   */
  onSubjectErased?: OnSubjectErased;
  /**
   * The payloads of events this module emits from code rather than through an operation's
   * declared `emits` (#3367): a `ctx.emit` in a handler, a consumer or a helper, whose payload no
   * declaration states. One entry per (type, schemaVersion), each naming the Zod schema the
   * payload satisfies — the receiver's own parse where one exists, so the contract states what is
   * actually read. Each must be an entry of `manifest.events.emits`.
   *
   * Declarative only: the host never reads it, so nothing about how the event is emitted or
   * delivered changes. The generated AsyncAPI contract (`declaredPayloadsOf`) converts each
   * schema to the message's payload with the conversion an operation's `emits` goes through, and
   * refuses an entry the manifest does not emit.
   */
  emittedPayloads?: readonly EmittedPayload[];
  /** Schemas for consumed messages whose sender does not declare a payload in this app's contract. */
  receivedPayloads?: readonly EmittedPayload[];
  /**
   * D-85 (#3752): the jobs this module declares, each with its definition version, the key that
   * starts a run and the payload schema, started from an operation with `ctx.jobs.start`. A job name
   * is unique across the host's modules, and its start key must be one this manifest declares; the
   * host refuses the registration otherwise (`declaredJobsOf`). Where a pass runs is not declared
   * here: today a handler the host registers with `registerJob` under the same module and name.
   */
  jobs?: JobDeclarations;
}

/** The payload a module states for one event it emits from code (`ModuleRegistration.emittedPayloads`). */
export interface EmittedPayload {
  readonly type: string;
  readonly schemaVersion: number;
  readonly payload: z.ZodType;
}

/**
 * K-68: the tenant a connection belongs to, named by a caller that has it (the connection's row, the
 * route, the callback's state), so a hosted directory routes the call by it instead of looking it up.
 */
export interface ConnectionOfTenant {
  tenantId: TenantId;
}

/**
 * What a message from outside the platform names instead of a tenant (`HostAdmin.connectionTenant`): the
 * connection id in a provider's callback URL, or the minted tag of a receiving mail address.
 */
export type ConnectionNamedBy = { readonly connectionId: ConnectionId } | { readonly mailAddress: string };

/**
 * Admin surface for enforcement input (design doc §4; control-plane.md §4.4).
 *
 * Every mutation is a control-plane action: it takes a `PlatformActorId` — the
 * authenticated staff subject, typed distinctly from a tenant `PrincipalId` so
 * the compiler refuses to confuse them — and writes an append-only audit row
 * stamped platform-side (actor, action, target, before/after, timestamp). The
 * actor is never a principal in any tenant, and the record is never supplied by
 * the caller. This is the one surface that must not be retrofitted (K-20): a
 * surface that can act without a durable record of who acted is worse than none.
 *
 * Locally the actor is a dev stub (control-plane.md §6); real staff auth (SSO,
 * MFA) gates EXPOSING this surface, not building it — D-16 cashed in.
 *
 * The whole surface is ASYNCHRONOUS (every method returns a Promise) because a
 * durable/remote control plane — e.g. a Cloudflare Durable Object — cannot be
 * backed synchronously: reads may cross an RPC boundary and writes must await a
 * durable record before returning. The second adapter surfaced this (D-14); a
 * synchronous admin interface could not be honoured by anything but an in-memory
 * store, so the contract is async everywhere. (`registerModule`/`defineOperation`
 * stay sync — they are code-time bookkeeping, not control-plane state.)
 */
/** `HostAdmin.claimServingCheck`'s answer: the payer it claimed, and what the check reads first. */
export interface ServingCheckClaim {
  payer: TenantId;
  /** The notice the payer's owners were last sent (`'YYYY-MM:warn'` or `'YYYY-MM:stop'`), or null. */
  notice: string | null;
  /** The payer's serving hold (`setServingHold`), or null. */
  heldUntil: string | null;
  /** The payer's background pause (`setBackgroundPause`), or null. Absent from a host without the pause. */
  pausedUntil?: string | null;
}

/** What `HostAdmin.seatScopeRoleUnlessRemoved` did: seated, or refused at the removal record it read. */
export type ScopeSeatResult = { seated: true } | { seated: false; removedAt: string };

/** One row of the promotion timeline as stored: its channel may be one that no longer exists. */
export interface StoredChannelMove {
  readonly id: string;
  readonly verticalSlug: string;
  readonly channel: string;
  readonly versionId: string;
  readonly fromVersionId: string | null;
  readonly actor: string;
  readonly at: string;
}

export interface ArchiveScopeOptions {
  /**
   * The contract bindings into the scope and its children that the retire guard read before it judged
   * them (`judgedBindingsOf`). Given, the archive's own transaction refuses (`conflict`) when a live one
   * from an install outside them is not in the list: a binding made after the guard read (#4401).
   * Absent: the archive judges no binding, as for a reap or a copy.
   */
  readonly judgedBindings?: readonly JudgedBinding[];
}

export interface HostAdmin {
  /**
   * This same admin, with every row written through it also naming `onBehalfOf` (#977, #2069),
   * and keeping whatever this one already carries — for the `admin` an executor handler is
   * handed, the event (`causedBy`). A handler that writes for a person attributes from that
   * `admin`, so the cause comes along by construction and there is no option to forget.
   *
   * Optional so an admin that predates it still satisfies the interface; a caller that finds it
   * absent writes through the admin it holds, unattributed to a person.
   */
  attributed?(onBehalfOf: OnBehalfOf): HostAdmin;
  /**
   * Write a tenant's role definition (an upsert). Throws `forbidden` (#2447,
   * `reservedRoleDefinitionRefusal`) for a person's role holding a key reserved to a system
   * principal, or a system-held role holding a key a person may hold, judged against what the
   * host's modules reserve and declare and the tenant's other roles (a system-held role's keys
   * count as reserved). A redefinition is judged against the stored row of its key: a stored
   * system-held role's keys count as reserved when it is redefined as a person's, and a stored
   * person's role held by anyone but a system principal cannot become `holder: 'system'`. A key the
   * host knows nothing about is admitted. A refusal writes nothing, so the stored definition and
   * every seat of it are left as they were.
   */
  defineRole(actor: PlatformActorId, tenantId: TenantId, role: RoleDefinition): Promise<void>;
  /**
   * Every role the directory holds, ordered by (tenantId, key).
   *
   * Roles were writable and not enumerable: `defineRole` has existed since the
   * permission model shipped, and nothing could ask what roles exist. That makes
   * the console's half of the permission checkpoint unbuildable — CI diffs the
   * roles declared in CODE, and this is the only way to see what a live
   * deployment actually holds, which is not the same question.
   *
   * Directory-local, unlike grants: `_substrat_roles` sits beside the tenant
   * registry, so this is a read. A grant is a tuple in the scope's own database
   * and needs §5.4's admin-query RPC — the two are not the same size of problem.
   */
  listRoles(actor: PlatformActorId, filter?: RoleFilter): Promise<TenantRole[]>;
  // ^ pages over (tenant_id, role_key); the cursor is `${tenantId}|${roleKey}`.
  /**
   * Assign a role at a node — the platform's door. Throws `forbidden` (#2430, K-55) for a role
   * that mixes a key reserved to a system principal with other keys. A role made only of
   * reserved keys is admitted when its stored holder is `system`; a legacy row with no holder
   * keeps the earlier key-only decision. A person-held role made only of reserved keys is refused.
   */
  assignRole(actor: PlatformActorId, assignment: RoleAssignment): Promise<void>;
  /**
   * K-82: `assignRole` at a scope node, made only when the person's latest membership record at that
   * scope is not a take (`scopeMembershipTakenIn`), judged in the same unit as the write. A removal
   * at the scope that commits before the seat is seen, and the seat answers `{ seated: false,
   * removedAt }` having written nothing; one that commits after it comes after it. The one-time
   * conversion seats through it, so it never undoes a removal the scope made from a rollback copy
   * that has not caught up. Refuses a tenant node. Absent on a host from before it.
   */
  seatScopeRoleUnlessRemoved?(actor: PlatformActorId, assignment: RoleAssignment): Promise<ScopeSeatResult>;
  /**
   * Revoke a role assignment — the inverse of `assignRole`, same `RoleAssignment`
   * shape. Tombstones the role tuple (K-21, never DELETE), so the checker stops
   * resolving it and the assignment stays visible to audit; a later `assignRole`
   * of the same (principal, role, node) reactivates it. Idempotent: unassigning a
   * role that was never assigned (or already revoked) is a silent no-op. Takes a
   * `PlatformActorId` like every admin mutation — the caller's own authority to do
   * this is decided above the kernel (e.g. the dashboard's manage-members check).
   *
   * At the TENANT node it also raises the principal's removal fence (#1184), in the same
   * unit as the revoke and whether or not anything was held, so a membership-executor add
   * still on its way for them is refused. The no-op stays unaudited.
   */
  unassignRole(actor: PlatformActorId, assignment: RoleAssignment): Promise<void>;
  /**
   * Grant a principal one permission at a node, optionally narrowed to an entity. Throws
   * `forbidden` (#2430) for a key reserved to a system principal: a raw grant names a person,
   * and a system principal holds such a key through a schedule's or a peer's `permissions`, or
   * a role declared `holder: 'system'`.
   */
  grant(actor: PlatformActorId, grant: CapabilityGrant): Promise<void>;
  /**
   * Give a person a vertical's declared entity-grant SHAPE on one entity (#2071): every key in
   * `permissions`, plus the marker that makes them a holder of the shape, so a key the shape
   * gains later reaches them at the next {@link reconcileEntityGrantShapes}. What a vertical
   * calls where it used to `grant` its `ENTITY_GRANTS` keys one at a time. It brings back a key
   * or marker a revoke tombstoned, as `grant` does, and leaves a live row as it is, expiry
   * included, as `ctx.grant` does. Audited as `grantEntityShape`. Throws `forbidden` (#2430)
   * when `permissions` hold a key reserved to a system principal, writing nothing.
   */
  grantEntityShape(
    actor: PlatformActorId,
    grant: {
      principalId: PrincipalId;
      node: { tenantId: TenantId; scopeId: ScopeId };
      entity: EntityRef;
      permissions: readonly PermissionKey[];
      grantedBy: PrincipalId;
    },
  ): Promise<void>;
  /**
   * Take back one per-entity grant (#4586): the inverse of an entity-narrowed {@link grant}, and
   * the write `ctx.revoke` makes, made by the platform from outside the scope. Tombstones the
   * `granted:<key>` tuple on that entity (K-21, never DELETE), so the checker stops resolving it,
   * the row stays as evidence, a later `grant` brings it back, and a declared shape's top-up
   * never hands the key back to a holder of the shape's marker. The marker itself is left alone.
   *
   * Takes no other route to the key: a role, an org's grant, a scope-wide grant or an ancestor
   * entity's grant that also gives it are untouched, so the person may still hold it.
   *
   * Idempotent: a revoke of a grant never made, or already revoked, changes nothing and answers
   * `{ changed: false }`. Audited intent-then-outcome as `revokeEntityGrant`, `refused` for the
   * no-op. Throws `not_found` for a scope that is not the tenant's (K-3), writing nothing. A key
   * reserved to a system principal is admitted: the door takes access away and gives none.
   *
   * On the shared control plane an app's scope is served by the app's own deployment, so the
   * revoke is made there, between this side's intent and outcome. Throws `unavailable` when it
   * cannot be: no reach into that deployment (nothing logged), or an app built before the revoke
   * existed (logged `refused`; the app needs a new push). An answer lost on the way back leaves
   * the intent open for the settle to close `unknown`: it is never answered `changed: false`.
   *
   * A grant stored before the #1856 grammar check, on an entity ref the grammar now refuses (a
   * kernel namespace as its type, in any case, or an id with whitespace), cannot be named here:
   * the ref is refused `validation_failed`, and only `ctx.revoke`, which writes the ref as given,
   * reaches that row.
   */
  revokeEntityGrant(actor: PlatformActorId, revoke: EntityGrantRevoke): Promise<{ changed: boolean }>;
  /**
   * Top every holder of each declared shape up to the shape as it is now (#2071): a key the
   * shape gained is granted to each person holding the shape's marker on an entity of that
   * type. Never a key revoked from that person there (its K-21 tombstone stays). A key merely
   * dropped from the shape is left in place; a key the shape declares `retired` (#2082) is taken
   * back from every holder instead, its row tombstoned, once per scope — including a direct grant
   * of that key to the holder on the same entity, which is the same row. Until it is done on a scope, a
   * shape that declares a `holder` is also backfilled: each person its holder relationship names
   * as the owner of an entity (`'self'`, or the vertical's own column) is marked if they hold a
   * key of the shape there. Never inferred from key sets, so a grant delegated on someone else's
   * record is never marked. Without a `holder`, there is no backfill.
   *
   * Only shapes declared `bootstrap: true` are reconciled — those given with
   * {@link grantEntityShape} on a person's own record. A SHARING shape, reached through
   * `ctx.grant` (todo's `list`), is skipped whole: reconciling one would mark every person
   * something was fully shared with as a holder.
   *
   * Bounded: `batch` rows of work (default 500, an integer from 1 to 5000, or `validation_failed`)
   * per scope transaction, backfill included, and at most ten rows read per row of work: markers
   * on their own index (#2083), and the backfill's candidates in an index order (#2154; a table
   * holder's `idColumn` must lead an index for that, and a scope where it does not writes a
   * `shape-backfill-unbounded` warn line). Each pass resumes where the last one stopped, until one finds
   * nothing left, so it is safe on a large scope whether or not anything changed, and finishes on
   * a re-run if interrupted. A holder an older deployment grants the shape to while it runs, behind
   * the point it has reached: if they lack a key the shape gained, the next reconcile tops them up.
   * If they hold a key the shape retired, a confirming walk from the first marker, which every
   * retirement runs before it records itself finished, takes it back. Only a grant landing behind
   * that confirming walk keeps the key, as one landing after the retirement finished does. Each (person, entity) topped up is
   * an `entity.grants-topped-up` event on the entity, and each one retired keys were taken from an
   * `entity.grants-retired` event. Audited as `reconcileEntityGrantShapes` when it changed
   * anything. Returns how many (person, entity) it topped up, and how many it retired keys from;
   * plus, only when nonzero, `retirementsLeftOpen`: shapes whose retirement kept meeting new
   * grants of a retired key (`SHAPE_RETIRE_CONFIRMS_MAX` confirming walks that took keys) and was
   * left for the next reconcile to run again, unrecorded.
   *
   * Throws `forbidden` (#2430), before any pass, when a shape's `permissions` hold a key reserved
   * to a system principal: the reconcile would give it to every holder, and record it as what a
   * binding link grants. A reserved key a shape only `retired` is taken back, and passes.
   */
  reconcileEntityGrantShapes(
    actor: PlatformActorId,
    node: { tenantId: TenantId; scopeId: ScopeId },
    shapes: readonly EntityGrantShape[],
    opts?: { batch?: number },
  ): Promise<{ toppedUp: number; retired: number; retirementsLeftOpen?: number }>;
  /** Grant to an organization (portal customers); members reach it via membership tuples. */
  /**
   * Grant a permission to a CONNECTION (#97) — how a connector is allowed to
   * write back into a scope.
   *
   * Deliberately the same shape as every other grant: tuples, tombstoned on
   * revoke (K-21), visible to `listRoles`-style reads and to the permission
   * diff. A separate "allowed operations" list on the connection was the
   * alternative and was rejected — two mechanisms for one gate is worse than
   * either, and only one of them would have shown up in a review.
   *
   * Throws `forbidden` (#2430) for a key reserved to a system principal: a connection acts for
   * the external provider that holds its token, and such a key is only ever a system principal's.
   * A host judges the reservations it can see — its own modules', and the scope's when that scope
   * is served by the same deployment — and then refuses before anything is recorded. A shared
   * control plane delivering to a scope another deployment serves cannot see that deployment's
   * reservations: it records the directory row, and the serving deployment refuses the tuple at
   * delivery and skips the row at every later re-seat. A tenant-wide grant there is judged only
   * against the plane's own. A grant recorded before stays as it is.
   */
  grantToConnection(actor: PlatformActorId, grant: ConnectionGrant): Promise<void>;
  /**
   * Take one key back from a live connection on ONE scope (#2732): `grantToConnection`'s inverse
   * for a scope that unbinds its own connection. The connection, its secret and every other grant
   * stay.
   *
   * Fail closed, in this order: the scope's `connection:<id>` tuple is removed first (in the
   * scope's own store, or through `ConnectorDelegation.revoke` on a plane that does not serve the
   * scope), then the directory record is tombstoned (K-21, so the additive provision/reconcile
   * never delivers it again), then the admin row is written. A delivery the serving deployment
   * cannot take (one predating the verb) throws `ConnectorRevokeUnsupported` before the record
   * moves. Idempotent: a grant that is not held is a no-op, and a no-op is not audited.
   */
  revokeFromConnection(actor: PlatformActorId, revoke: ConnectionRevoke): Promise<void>;
  /**
   * The tenant's connection grants as the DIRECTORY records them (#592) — what
   * `grantToConnection` wrote alongside each enforcement tuple. This is the gather
   * source for provision/reconcile delivery (the platform materializes tenant-wide
   * rows per scope, the same authoritative channel as `listEntitlements` /
   * `listIdentityLinks`), and the readable answer to "what may this connection
   * invoke". Returns LIVE rows only — a grant whose connection was revoked is
   * tombstoned by the revoke cascade and absent here.
   */
  listConnectionGrants(actor: PlatformActorId, tenantId: TenantId, opts?: ConnectionGrantsOf): Promise<ConnectionGrantRecord[]>;
  /**
   * Grant a permission to a MODULE's system principal (#383) — how a scheduled
   * operation is allowed to act on a scope without impersonating a person.
   *
   * The scheduler analogue of `grantToConnection`, and the same shape for the same
   * reason: one grant mechanism, tuples tombstoned on revoke (K-21), visible to the
   * permission diff. It is what makes `ctx.check` resolve for a schedule — the gate
   * stays `ctx.check`, not a bypass. Projected at scope provisioning from the
   * module's declared `schedules[].permissions`.
   *
   * **Refused while the module's schedule kill switch is off on that scope** (#1666),
   * with `conflict`: restore is the lever; a grant is not. A grant that went through would
   * hand the module's system authority back to a job run or a `getSystemScope` invoke
   * while its schedules stayed off. Only `restoreToSystem` turns the switch back on.
   * A TENANT-level grant (`node.scopeId` null) is refused the same way while the directory
   * records the module off on any scope of the tenant (#1743). One that already existed when
   * a scope was switched off gives the module nothing there: the evaluator denies a
   * switched-off subject on its scope whatever it holds (#1823).
   */
  grantToSystem(actor: PlatformActorId, grant: SystemGrant): Promise<void>;
  /**
   * The schedule kill switch (#1666): turn ONE module's scheduled work off on ONE scope.
   *
   * Module-wide on the scope, by design — see `systemSwitch` for why a per-permission or
   * per-schedule switch is either inexpressible or noisy. It tombstones every live
   * `system:<module>` grant the scope holds (K-21) and makes the scope's OFF marker live
   * (`system-switch.ts`). While it is off:
   *
   * - `runDueSchedules` fires nothing for the module and reports each schedule `skipped`
   *   with `switchedOff: true` — never `failed`, so a switched-off scope makes no noise,
   *   and its cadence clock is untouched, so a due schedule fires on the first pass after
   *   `restoreToSystem`;
   * - anything acting with the module's system authority is denied by its own
   *   `ctx.check` — a resumable job run (#1577) fails its step, a `getSystemScope` invoke
   *   is refused — including authority from a TENANT-level grant, which OFF cannot
   *   tombstone: the evaluator reads the marker before any grant (#1823);
   * - and nothing can hand that authority back: `grantToSystem` refuses, and a reconcile
   *   seats no `system:` grant for the module, not even one a newer version declares.
   *   `restoreToSystem` is the only way back.
   *
   * **Audited first, on every attempt**: an intent row (with the `reason`) before anything
   * moves, then an outcome row (`applied`, `refused`, or `failed`), paired by the
   * `operationId` the call answers with. A repeat — including the retry after a crash
   * between the move and its outcome row — answers `changed: false` and is audited all the
   * same. The scope's storage and the admin log are separate stores, so the pair is not
   * atomic: this order fails toward "an intent with no outcome", never toward "a switch
   * that moved with no row".
   *
   * Throws `not_found` when the module has no authority reaching the scope at all — no
   * `system:<module>` grant on the scope and no live tenant-level one (#1823) — so a typo in
   * an emergency does not answer "done". A module whose only authority there is a
   * tenant-level grant IS switched: OFF writes the marker and tombstones nothing.
   *
   * The directory's record of the switch is written BEFORE the scope moves and taken back if
   * the move throws or holds nothing (#1823), so #1743's tenant-level refusal has no window to
   * miss. On a host that delegates to the deployment
   * serving the scope, the write happens THERE and the audit rows HERE.
   */
  revokeFromSystem(actor: PlatformActorId, input: SystemSwitch): Promise<SystemSwitchResult>;
  /**
   * The inverse of `revokeFromSystem` (#1666), and the ONLY way to turn a switched-off
   * module's schedules back on: tombstones the OFF marker and restores exactly the grants
   * the OFF took — a grant revoked independently before the switch was pulled stays
   * revoked, so ON never widens the system principal. Same shape, same `reason`, same
   * audit-first rows, same idempotence and `not_found`.
   */
  restoreToSystem(actor: PlatformActorId, input: SystemSwitch): Promise<SystemSwitchResult>;
  /**
   * The status read (#1674): every module this scope holds or has ever held system
   * authority for, and where each stands — `on`, `off`, or `ungranted`, from the SAME
   * `systemScheduleState` predicate `runDueSchedules` gates on and `revokeFromSystem`
   * writes against, so the read and the runner cannot disagree.
   *
   * While a module is `off`, the entry names who switched it off, when, and why — the
   * admin log's `intent` row for the `revokeFromSystem` that is still in force, joined by
   * moduleId. That join happens HERE, never on the deployment serving a hosted scope: the
   * admin log is the control plane's own store, and a vertical's own deployment holds
   * none of it — see `SystemSwitchDelegation.status`, which answers the bare position only.
   *
   * Delegated for a hosted scope exactly as `revokeFromSystem`/`restoreToSystem` are: a
   * deployment built before #1666's route answers the same "redeploy the vertical", never
   * a wrong `on`.
   */
  systemGrantsStatus(
    actor: PlatformActorId,
    node: { tenantId: TenantId; scopeId: ScopeId },
  ): Promise<SystemGrantsStatusEntry[]>;
  /**
   * The fleet read (#1674): the directory's record of the schedule switch, across every
   * scope. `revokeFromSystem` and `restoreToSystem` write it (`system-switch-record.ts`),
   * so "which scopes have a module switched off" is one directory read, not a walk of every
   * scope's store. Unset `position` means both. Access-logged (K-24).
   *
   * It is the RECORD, not the gate: the scope's own marker is what the runner reads, and
   * `systemGrantsStatus` reports both side by side (`schedules` and `recorded`).
   */
  listSystemSwitches(actor: PlatformActorId, filter?: SystemSwitchRecordFilter): Promise<SystemSwitchRecord[]>;
  /**
   * Which of these modules the tenant holds a live TENANT-level `system:` grant for (#1823).
   * A module whose only authority on a scope is such a grant has nothing in the scope's
   * storage, so a switch carried into a deployment (a hosted provision, reconcile or restore)
   * names these as `tenantHeld`, and the deployment's in-unit OFF holds them too. Order follows
   * `moduleIds`. Access-logged (K-24), as the fleet read is.
   */
  tenantHeldSystemModules(actor: PlatformActorId, tenantId: TenantId, moduleIds: readonly ModuleId[]): Promise<ModuleId[]>;
  /**
   * The peer half of a carry (#2029): the peers the directory records OFF on this one scope
   * (`revokeFromPeer` writes the record, as `revokeFromSystem` writes the module's), and of those
   * the ones the tenant holds a live tenant-level `vertical:` grant for (#2030). Carried into a
   * deployment's provision, reconcile or restore beside the modules, so its in-unit OFF puts them
   * back off too. Empty lists when none is. Access-logged (K-24), as the module reads are.
   */
  peerSwitchCarry(
    actor: PlatformActorId,
    node: { tenantId: TenantId; scopeId: ScopeId },
  ): Promise<{
    switchedOffPeers: string[];
    tenantHeldPeers: string[];
    /** #2045: each recorded-off peer's fence (the record's operation id), by slug. */
    fences: Record<string, string>;
  }>;
  /**
   * Put the directory's OFF positions back into one scope (#1674), for a scope whose storage
   * lost them: a wipe then re-provision, or a restore of a dump taken before the switch was
   * pulled. Every module the record holds `off` on the scope is switched off again, through
   * the same switch `revokeFromSystem` moves (delegated for a hosted scope exactly as that
   * is). A module whose marker is already live answers `changed: false` and writes nothing,
   * and one the scope does not hold at all (`held: false`) is left alone.
   *
   * Called AFTER provisioning's seat, never before: the seat recreates the grants a wipe
   * lost, and OFF then tombstones exactly those and records them, so a later
   * `restoreToSystem` gives them back. A record never turns a module ON.
   *
   * Audited as `reassertSystemSwitch`, only when something changed. Throws when a switch
   * could not be reached, so a caller that records a receipt (the sweep's reconcile) does
   * not record one for a scope left on.
   *
   * `appliedInUnit` (#1742): what the deployment already switched off inside the reconcile's
   * own unit. Each one that moved, on a module this record holds `off`, is audited here as an
   * `inUnit` re-assert, since the switch below then answers `changed: false` for it. The
   * switch still runs for every recorded module: this is the fallback for a deployment built
   * before the field, and it is idempotent.
   *
   * A reported move on a module the record now holds `on` came from a stale list: an
   * operator's `restoreToSystem` landed between the platform reading the record and the
   * deployment applying it. That move is undone (switched back on) and audited as
   * `staleCarry`, BEFORE the record is read again for the OFF pass. Only a module recorded
   * `on` is ever switched on here.
   *
   * Every kind of switch (#2029): after the modules, every peer the record holds `off` on the
   * scope is switched off again the same way (through `revokeFromPeer`'s switch), audited as
   * `reassertPeerSwitch`, and answered as an entry naming `vertical` rather than `moduleId`.
   */
  reassertSystemSwitches(
    actor: PlatformActorId,
    node: { tenantId: TenantId; scopeId: ScopeId },
    opts?: SystemSwitchReassertOptions,
  ): Promise<SystemSwitchReassert[]>;

  /**
   * The PEER kill switch (#1706): turn one calling vertical off on one scope — the tenant's lever
   * over "another app may call this one", pulled without a push. The mirror of
   * `revokeFromSystem`, and the same statement underneath (`switchSubjectGrants`): every grant
   * `vertical:<slug>` holds on the scope is tombstoned, an OFF marker goes live, and from the next
   * call on the door refuses the peer `forbidden` and every check it could reach answers no. No
   * re-provision re-seats a switched-off peer's grants — `restoreToPeer` is the only way back.
   *
   * Audited as `revokeFromPeer` with the required `reason`, intent row first. `not_found` when the
   * scope holds neither a grant nor a marker for that peer, with nothing written: a typo'd slug
   * must not plant a marker that silently blocks the peer the day a version declaring it lands.
   *
   * A scope served by a vertical's own deployment is switched THERE, over `PeerSwitchDelegation`
   * — that deployment holds the grants, and the shared control plane's own namespace holds a
   * placeholder a peer call never consults. A host with no delegation configured refuses such a
   * scope rather than writing into a DO in the wrong namespace, as `mintCapability` does.
   */
  revokeFromPeer(actor: PlatformActorId, input: PeerSwitch): Promise<PeerSwitchResult>;
  /** The inverse of `revokeFromPeer` (#1706): gives back exactly the grants OFF took, never more. */
  restoreToPeer(actor: PlatformActorId, input: PeerSwitch): Promise<PeerSwitchResult>;
  /**
   * The peer switch's status read (#1706) — every peer this scope holds or has held grants for,
   * and where each stands: `on`, `off`, or `ungranted`, from the SAME predicate `admitPeer`
   * refuses on, so what a tenant reads and what the next call gets cannot disagree.
   *
   * While a peer is `off`, the entry names who switched it off, when and why — the admin log's
   * `intent` row for the `revokeFromPeer` still in force. That join happens HERE and nowhere
   * else: the admin log is the control plane's own store, and a vertical's own deployment holds
   * none of it, which is why `PeerSwitchDelegation` answers the bare position only.
   *
   * A peer the scope holds no row for is absent rather than reported: "not installed in this
   * tenant" is the directory's fact, not this scope's, and a surface that shows both joins them.
   */
  peerGrantsStatus(
    actor: PlatformActorId,
    node: { tenantId: TenantId; scopeId: ScopeId },
  ): Promise<PeerGrantsStatusEntry[]>;

  /**
   * Mint a `become` capability on a scope (#1672): whoever exchanges its secret yields
   * `input.principal` rather than a session — the shape an owner claim link is. The secret is
   * returned once; the scope keeps its hash. Expiry and a use limit are required.
   *
   * `become` is impersonation by another name, so module code never mints one. This is the
   * platform's mint; a principal mints one only through an adapter's bounded host verb (a
   * member invite, `becomeMintCheck`, #1686). Audited in the admin log (never the secret, never
   * its hash). Refuses an unknown or inactive scope, as `getScope` does.
   */
  mintCapability(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: BecomeCapabilityInput,
  ): Promise<MintedCapability>;
  /**
   * Revoke any capability on a scope (#1672) — the operator's lever for a leaked link, and
   * how a re-minted claim link retires the last one. Takes effect on the next check, for
   * every session it handed out. Idempotent; `not_found` for a capability the scope does
   * not hold. Audited in the admin log.
   */
  revokeCapability(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    capabilityId: CapabilityId,
  ): Promise<void>;

  /**
   * Grant an organization one permission at a node; its members reach it through membership.
   * Throws `forbidden` (#2430) for a key reserved to a system principal, since an org's members
   * are people.
   */
  grantToOrg(
    actor: PlatformActorId,
    orgId: OrgId,
    permission: PermissionKey,
    node: Node,
    entity?: EntityRef,
  ): Promise<void>;
  /**
   * Make `principal` a member of the org. `opts.expiresAt` (#2047) makes the membership lapse
   * then, as any expiring tuple does; absent, it never lapses. Re-adding replaces the row,
   * clearing a tombstone and setting the expiry anew.
   */
  addMember(
    actor: PlatformActorId,
    tenantId: TenantId,
    principal: PrincipalId,
    orgId: OrgId,
    opts?: { expiresAt?: Instant },
  ): Promise<void>;
  /**
   * One membership change, applied as ONE directory unit (#1184): a single SQLite transaction or
   * a single synchronous ControlPlaneDO method, with no await inside it. In that unit it
   * re-evaluates the bound — `boundedBy` must still cover every permission `roleKey` carries,
   * against the directory as it stands (`tenantCoverage`) — and only then writes. An ADD also
   * reads `principal`'s removal fence first, then assigns the TENANT-level role and writes its
   * audit row. A REMOVE unassigns it and raises the fence, as a tenant-level `unassignRole`
   * does. A removal, a grant, a role redefinition or a demotion lands wholly before the unit
   * (and governs it) or wholly after it, never between its check and its write.
   *
   * With `orgId` (#2047) the org is joined or left in the same unit, and bounded there too:
   * `boundedBy` must be a live member of it. An add writes the membership — expiring no later
   * than `boundedBy`'s own — with an `addMember` audit row; a removal tombstones it, with a
   * `removeMember` row if it took anything. The role and the org apply together or not at all.
   *
   * The fence is `_substrat_membership_fences`: every tenant-level `unassignRole` and every
   * `removeMember` raises it for the person, in the same unit as its revoke — a no-op included,
   * since a removal of someone whose add is still on its way must still win.
   */
  applyMembership(actor: PlatformActorId, change: MembershipChange): Promise<MembershipChangeResult>;
  /**
   * K-82's rollback copy, as ONE directory unit: `copy.principal`'s roles at the tenant node set to
   * exactly `copy.roles`, the scope's decision, when `copy.position` is later than the position the
   * directory holds for that person and scope; otherwise nothing changes and the answer names the
   * position held. It asks no bound and applies no removal fence, and a role it takes is tombstoned
   * (K-21) without one: the scope decided, and its fence is its own. A role this tenant does not
   * define, or one carrying a key reserved to a system principal (#2430), is refused and nothing is
   * written. One `copyScopeMembership` admin row is written when a role moved. The table is
   * `_substrat_membership_copies` (`membership-copy.ts`).
   */
  copyScopeMembership(actor: PlatformActorId, copy: MembershipCopy): Promise<MembershipCopyResult>;
  /**
   * Revoke a membership (K-21). **Tombstones, never deletes**: the tuple keeps its
   * row, gains a `revokedAt`, and the permission walk skips it. Deletion would
   * destroy the audit property K-4 rests on — a tuple that once granted access is
   * evidence of why an access was allowed — and D-32's operated compliance product
   * has to produce exactly that evidence.
   *
   * Idempotent: revoking an already-revoked or never-existing membership is a
   * no-op, and a no-op is not audited. Re-adding via `addMember` clears the
   * tombstone (they are a member again); the add/revoke history lives in the admin
   * log, which is append-only.
   *
   * Raises the principal's removal fence (#1184) in the same unit as the revoke, a no-op
   * included, so a membership-executor add still on its way for them is refused.
   */
  removeMember(
    actor: PlatformActorId,
    tenantId: TenantId,
    principal: PrincipalId,
    orgId: OrgId,
  ): Promise<void>;
  /**
   * The members of an org. Live members only unless `includeRevoked` — the
   * revoked rows are the evidence view, not the roster.
   *
   * Answering "who has access to this org" at all is new: membership was
   * write-only before this (#34).
   */
  listMembers(
    actor: PlatformActorId,
    tenantId: TenantId,
    orgId: OrgId,
    options?: { includeRevoked?: boolean },
  ): Promise<OrgMembership[]>;

  // -- organizations (K-22) --------------------------------------------------

  /**
   * Register an org. Idempotent on the id — re-creating is a no-op, not an error
   * (as `createTenant`). Slugs are unique within the tenant; a collision from a
   * DIFFERENT id fails closed rather than silently doing nothing.
   *
   * Membership and `grantToOrg` both refuse an org that does not exist here. That
   * refusal is the point of the record: before it, `addMember(…, 'acme')` and
   * `addMember(…, 'Acme')` silently addressed two different orgs and a typo in a
   * grant reached a phantom nothing would ever resolve to.
   */
  createOrg(actor: PlatformActorId, input: CreateOrgInput): Promise<void>;
  listOrgs(actor: PlatformActorId, tenantId: TenantId): Promise<Org[]>;
  getOrg(actor: PlatformActorId, tenantId: TenantId, orgId: OrgId): Promise<Org | undefined>;

  // -- vertical + version registry (#31) --------------------------------------

  /**
   * Register a vertical. Idempotent on the slug; a conflicting re-registration
   * (different source) throws rather than silently rebinding what a scope runs.
   */
  registerVertical(actor: PlatformActorId, input: RegisterVerticalInput): Promise<void>;
  /** Ordered by slug; `page.cursor` is a slug. Unset limit = everything (pagination.ts). */
  listVerticals(actor: PlatformActorId, page?: ListPage): Promise<Vertical[]>;

  /**
   * Publish a version. It lands **pending** — a push is not a deploy — with ONE
   * exception: a **private** vertical's version (owned by a tenant, not `listed`)
   * lands **admitted**, noted `AUTO_ADMISSION_NOTE`. Its blast radius is the owning
   * tenant alone, and the sandbox contract — not a staff read of an opaque digest —
   * is what protects the platform, so staff admission there gated nothing dev/staging
   * didn't already concede. Staff review holds where the audience widens: a listed
   * vertical's pushes land pending, and `setVerticalListed` refuses an auto-admitted
   * prod version.
   *
   * That is the rule when `input.admissionBasis` is absent. With one (owner decision
   * 2026-12-21, set by the control plane alone), the basis decides whoever owns the app:
   * `platform-build` lands **admitted**, noted `PLATFORM_BUILD_ADMISSION_NOTE`, which
   * holds no listed prod back; `upload` lands **pending** for staff to approve its exact
   * bytes (`publishedAdmission` in contracts).
   *
   * The digests are what promotion compares. `boundary-lint` and the migration and
   * permission diffs are the admission gates, and binding a scope is a separate step
   * (`bindScopeVersion`), so the two human checkpoints fire where the blast radius is
   * rather than where the typing was.
   *
   * Refuses (`conflict`) a version that declares a scope-store binding the vertical already
   * declared as another driver (#2286): see `verticalScopeStores`.
   */
  publishVersion(actor: PlatformActorId, input: StoredVersionInput): Promise<void>;
  /** Bounded owned deployments. Null asks the caller to use the individual reads. */
  deploymentPage?(actor: PlatformActorId, owner: TenantId, cursor: string, limit: number, repositories?: ReadonlyMap<string, import('@substrat-run/contracts').ProjectRepositoryStatus>): Promise<import('./deployment-page.js').DeploymentPage | null>;
  /** Count and newest recorded repository across all pushes, independent of the page. */
  versionSummary(actor: PlatformActorId, verticalSlug: string): Promise<{ versionsTotal: number; gitRepo: string | null }>;
  /** Ordered by id (ULID = publish order), `asc` unless `page.order` says otherwise. */
  listVersions(
    actor: PlatformActorId,
    verticalSlug: string,
    page?: ListPage,
  ): Promise<VerticalVersion[]>;

  /**
   * One version by id — the read almost every caller actually wanted.
   *
   * Before this existed, "the version with this id" was spelled as an unpaginated
   * `listVersions(slug)` followed by `.find()`: every version a vertical had ever
   * published, each carrying its stored manifest, pulled across the adapter boundary to
   * keep one. That cost grows once per push and lands on the paths least able to afford
   * it — the deploy handler's own read-back, and the router's per-request resolution of
   * which script serves a scope.
   *
   * `verticalSlug` preserves what the old `.find()`-inside-a-slug's-list spelling gave
   * for free: pass it and a version belonging to a DIFFERENT vertical reads as absent
   * rather than being returned across the lineage boundary. Fail closed, like `getScope`.
   */
  getVersion(
    actor: PlatformActorId,
    versionId: string,
    verticalSlug?: string,
  ): Promise<VerticalVersion | undefined>;

  /**
   * Admit a pending version — the gates passed. Idempotent on an already-admitted one,
   * EXCEPT an auto-admitted one (`AUTO_ADMISSION_NOTE`), which it upgrades to a manual
   * vouch by clearing the note — the recorded human decision `setVerticalListed` requires.
   *
   * #3613: `opts.review` is the digest of the version's install review the admission was made on,
   * which the control plane checked against the stored rows before calling. The host does not judge
   * it: it records it on the admission's admin-log row, beside the bundle digest, so the row says
   * what was read. Not recorded on an idempotent re-admission, which writes no row.
   */
  admitVersion(actor: PlatformActorId, versionId: string, opts?: { review?: { digest: string } }): Promise<void>;
  /** Reject a pending version, with the reason. Rejected is terminal: publish a new one. */
  rejectVersion(actor: PlatformActorId, versionId: string, note: string): Promise<void>;
  /**
   * #3374 decision (c): set the date a version stops being served (`VerticalVersion.retiresAt`),
   * for a version that holds the withdrawal of the shared credentials (K-58 step 7) back. Judged by
   * `versionRetirementJudgement` in the unit that writes: at least `VERSION_RETIREMENT_MIN_DAYS` out,
   * never earlier than a date already set; the same date again records nothing. `verticalSlug`
   * confines it: a version of another vertical is `not_found`. Staff-only, audited
   * (`setVersionRetirement`). Nothing is done at the date.
   */
  setVersionRetirement(actor: PlatformActorId, verticalSlug: string, versionId: string, retiresAt: string): Promise<void>;
  /**
   * Record that a version's own archive script was deleted (`VerticalVersion.bundlePrunedAt`), by the
   * archive-script retention, after the delete landed. Set once: a version already marked keeps its
   * date and records nothing. `verticalSlug` confines it: a version of another vertical is `not_found`.
   * Audited (`pruneVersionBundle`). The control plane refuses every upload from a marked version's
   * archive (promote, backout, an environment's serve, a re-upload of its script), and the directory
   * refuses a bind of a scope onto it in the unit that moves the scope, so a mark and a bind serialize.
   * The retention marks BEFORE it deletes: the mark is its fence. Answers the date it wrote, or null
   * when the version was already marked.
   */
  markVersionBundlePruned(actor: PlatformActorId, verticalSlug: string, versionId: string): Promise<string | null>;
  /**
   * Take a mark back (`bundlePrunedAt` to null), only if it still holds the date `markedAt` that
   * {@link markVersionBundlePruned} answered: the retention's undo for a version a hold read after its mark
   * still needed, whose script it then kept. Answers whether it cleared. Audited
   * (`unpruneVersionBundle`); `verticalSlug` confines it as the mark's does.
   */
  clearVersionBundlePruned(actor: PlatformActorId, verticalSlug: string, versionId: string, markedAt: string): Promise<boolean>;
  /**
   * Publish/unpublish a vertical to the PUBLIC marketplace (marketplace-publish.md §5) — the
   * staff admission of a publish request. Flips the registry `listed` flag; `availableCatalog`
   * then offers it to every tenant (a private vertical shows only to its owner). Staff-only,
   * idempotent, audited. Distinct from `admitVersion` (servable) and prod promotion.
   *
   * **Refuses `listed: true` while the prod channel points at an auto-admitted version**
   * (`AUTO_ADMISSION_NOTE`): listing is the moment other tenants start trusting this code,
   * so the version they would install must carry a real staff vouch — `admitVersion` it
   * first (which clears the note), then list.
   */
  setVerticalListed(actor: PlatformActorId, slug: string, listed: boolean): Promise<void>;
  /**
   * A builder REQUESTS that their vertical be published (marketplace-publish.md §5) — records
   * a pending request for staff to review, without listing it. Ownership is checked at the
   * control-plane edge (the owning tenant); this records the request + timestamp. Idempotent
   * (re-requesting refreshes the timestamp). `setVerticalListed` resolves it either way.
   */
  requestPublish(actor: PlatformActorId, slug: string): Promise<void>;

  /**
   * Block (or unblock) NEW installs of a vertical — the staff kill-switch for one
   * that should take no more instances. Orthogonal to `setVerticalListed`
   * (visibility): a blocked vertical is hidden from the install catalog and
   * provisioning an instance of it is refused, for everyone including its owner.
   * Existing scopes keep running untouched — this gates provisioning, not serving.
   * Staff-only, idempotent, audited.
   */
  setVerticalInstallsBlocked(actor: PlatformActorId, slug: string, blocked: boolean): Promise<void>;

  /**
   * Grant (or revoke) the TENANT-PROVISIONER capability (#412) — whether this
   * vertical's scopes may enqueue `provision-tenant` / `set-entitlements` intents
   * that the platform executes with its own authority. A directory-backed grant
   * rather than deployment config, so granting a manager is an audited staff
   * action, not an env edit + redeploy. Read at drain time by the platform-intent
   * handlers; flipping it never touches running scopes. Staff-only, idempotent,
   * audited.
   */
  setVerticalTenantProvisioner(actor: PlatformActorId, slug: string, granted: boolean): Promise<void>;

  /**
   * Grant (or revoke) the EMAIL-SENDER capability (#303) — whether this vertical's
   * scopes may POST to the control plane's `/internal/email/send` relay and have
   * transactional mail (password-reset, verification, invites) sent on their behalf.
   * A directory-backed staff grant rather than deployment config: outbound is a
   * platform concern (a hosted dispatch script cannot bind `send_email` and the §4
   * sandbox refuses it), so the platform holds the Email Sending credential and this
   * flag decides who the relay will send for. Read by the relay handler on every send;
   * flipping it never touches running scopes. Staff-only, idempotent, audited.
   */
  setVerticalEmailSender(actor: PlatformActorId, slug: string, granted: boolean): Promise<void>;

  /**
   * Set the app's Workers trace rates (#3358) — the head sampling rate its serving script and its
   * preview scripts are uploaded with, each a request above the environment's default. A setting
   * of the app, not of a tenant: one serving script serves every tenant that installed it (K-33).
   * Owner-managed (the edge checks ownership), audited, idempotent, and never touched by a push.
   * Stored only: it reaches a script at that script's next upload, so flipping it touches nothing
   * running. Refuses (`not_found`) an unknown vertical.
   */
  setVerticalTraceSampling(actor: PlatformActorId, slug: string, rates: VerticalTraceSampling): Promise<void>;

  /**
   * Delete a vertical from the registry — its row, its versions, its channels.
   *
   * **Refuses while any scope is still bound to it** (`scopes.vertical`), because a
   * deleted registry row would strand those scopes' version pins and routing. Delete
   * or rebind the scopes first; the refusal names the count. Deployed dispatch
   * scripts are NOT reaped here — they become orphans for the cleanup script (#248),
   * so a mistaken delete never destroys a deployment that scopes may still need
   * while the refusal above is being raced. Staff-only, audited.
   *
   * D-91: a refusal that waits on another tenant's own row names no tenant, since the app's owner may read
   * it. `nameTenant` puts the tenant's id in it, for a caller that answers staff.
   */
  deleteVertical(actor: PlatformActorId, slug: string, opts?: { nameTenant?: boolean }): Promise<void>;
  /**
   * Every period of a slug's ownership (#2501), oldest first: opened by `registerVertical`, closed
   * by `deleteVertical`, each in that write's transaction. Served for a deleted slug too, which is
   * the point: a past period bills whoever owned the vertical then. Access-logged (K-24).
   * Optional, so a host built before it still satisfies `HostAdmin`.
   */
  listVerticalOwners?(actor: PlatformActorId, slug: string): Promise<VerticalOwnerPeriod[]>;

  /**
   * Promote a version to a channel (#31 step 2) — the moment a change reaches
   * anyone, and therefore where §4's two human checkpoints belong.
   *
   * **Refuses when a digest differs and the change is not acknowledged.** The
   * migration and permission diffs are a merge-time convention today: CI renders
   * them and a human is expected to look, but nothing ties that looking to the
   * moment of exposure. Here it is tied — and the acknowledgement is recorded, so
   * "someone reviewed it" becomes evidence rather than a claim.
   *
   * Only admitted versions may be promoted, for the same reason they are the only
   * ones bindable. **#2565: prod of a listed vertical takes no auto-admitted version**
   * (`AUTO_ADMISSION_NOTE`), the rule `setVerticalListed` holds prod to, and `unlistedOnly` refuses
   * (`forbidden`) a vertical that is listed. Both are read in the unit that moves the channel, so a
   * listing that lands while the promote is judged is seen.
   *
   * **#1705 PR 3: refuses a promotion that breaks an installed consumer** unless it is
   * acknowledged (`exportBreak`). A break is an exported (type, schemaVersion) the outgoing
   * version promised and the incoming one drops or re-versions, which a running consumer imports
   * (`exportBreaksOf`). The refusal counts what breaks and names no tenant, since this layer does
   * not know who is asking. `promotionImpact` is the listing, for a caller that may see it.
   *
   * **K-65 (#3539): a listed app's prod promote is judged by `releaseWithinMajorRefusal`.**
   * `servesMajors` says the caller serves a new major from a script of its own, beside the old one
   * (the control-plane API's in-place serve). A new major of a listed app is refused without it,
   * and for an incoming version with no archive script (`deploymentRef` null), which no serve can
   * put on a script of its own.
   *
   * **`earlierMajor` (K-65, #3539) releases the version into that earlier major instead**, on the
   * script it is served from (`earlierMajorReleaseTarget`: prod only, a caller that `servesMajors`,
   * an archive script, an earlier major still served, a version labelled in it). Every gate above is
   * judged against the version that major's script runs, in place of the channel's: the K-65
   * ranking within the major, the #2178 strand gate over the installs on that script, the scope
   * types they hold, the review binding, both checkpoints and the export breaks. The channel does
   * not move and no timeline row is written: what moves is the earlier major's serving record, after
   * the caller's upload (`setVerticalServing`'s `earlierMajor`). The audited `promoteVersion` row
   * names the major, and lands only while that major's script still runs the version judged.
   *
   * **`judgeOnly` (K-79) runs every gate above and stops there**: it throws what the promote would
   * throw, and otherwise moves nothing and records nothing. The control-plane API asks it before it
   * copies the data a promote is about to migrate, so a version that would be refused costs no copy.
   * It is no reservation. The promote that follows is judged again, in full. What only the unit that
   * moves the channel reads (a listing or a promote that lands meanwhile) is judged there alone.
   *
   * **`safetyCopies` (K-79)** are the copies the caller took of the installs this promote migrates. They
   * are recorded on its admin row as given, so the row names what the data can be restored from.
   *
   * **`judgedBase`** is the version the caller judged this promote against (null: none). When what it
   * is judged against here is another one, it is refused as stale, before any other gate that compares.
   *
   * **`approval`** says who approved this version and why that was needed. Recorded on the admin row as
   * given: the caller judged it, and this call is not asked to.
   */
  promoteVersion(
    actor: PlatformActorId,
    verticalSlug: string,
    channel: ChannelName,
    versionId: string,
    acknowledge?: PromotionAcknowledgement,
    options?: { unlistedOnly?: boolean; servesMajors?: boolean; earlierMajor?: number; judgeOnly?: boolean; safetyCopies?: readonly PromoteSafetyCopy[]; judgedBase?: string | null; approval?: PublishApproval },
  ): Promise<void>;
  /**
   * Which installed consumers promoting `versionId` to `channel` would break (#1705 PR 3): the
   * `exportBreaksOf` answer the promote gate refuses on, as a read. Empty for a first promote,
   * and when no export changed. Access-logged: it reads which tenants run what. A route that
   * shows it to a confined caller narrows it to that caller's own tenant.
   */
  promotionImpact(
    actor: PlatformActorId,
    verticalSlug: string,
    channel: ChannelName,
    versionId: string,
  ): Promise<ExportBreak[]>;
  /** Ordered by channel name; `page.cursor` is a channel name. */
  listChannels(
    actor: PlatformActorId,
    verticalSlug: string,
    page?: ListPage,
  ): Promise<VerticalChannel[]>;

  /**
   * The promotion timeline (append-only, newest first) — every pointer move
   * `promoteVersion` ever made for the vertical, optionally narrowed to one channel.
   * Rollback UIs pick a target from it, and each entry's `at` is the instant a PITR
   * restore would rewind the data to (preview-and-snapshots.md §7).
   */
  listChannelHistory(
    actor: PlatformActorId,
    verticalSlug: string,
    channel?: ChannelName,
    page?: ListPage,
  ): Promise<ChannelHistoryEntry[]>;
  // ^ newest first is the shipped order, so `page.order` DEFAULTS to 'desc' here;
  //   the cursor is an entry id.

  /**
   * The vertical's whole promotion timeline as the directory stores it, newest first and checked
   * against no schema. `listChannelHistory` refuses a row from before a channel was retired; a caller
   * deciding what may be destroyed reads this one, so that such a row still says what it names.
   */
  listStoredChannelHistory(actor: PlatformActorId, verticalSlug: string): Promise<StoredChannelMove[]>;

  /**
   * Point a scope at a version.
   *
   * **Refuses anything not admitted.** That refusal is the registry's reason to
   * exist: without it "push lands pending" is a convention, and a convention is what
   * D-30's lockstep-upgrade argument says we cannot afford to rely on.
   *
   * `opts.snapshot` opts into fork-before-promote (preview-and-snapshots.md §4): when
   * the incoming version's `migration_digest` differs from the scope's current bound
   * version's, an `archive` snapshot of the pre-migration data is captured first, so a
   * bad upgrade has a rollback point. Gated on the digest change (a code-only rebind
   * snapshots nothing). The snapshot is born with an `expiresAt`
   * `PRE_PROMOTE_SNAPSHOT_TTL_MS` out (#3314), so the snapshot GC reaps it; pin one to keep it.
   *
   * `opts.expectedVersionId` (#1722) makes the pointer update compare-and-set. `null`
   * expects an unbound scope; omitting it keeps an unconditional bind. A changed binding
   * is refused with `precondition_failed`, leaving its version and vertical untouched.
   *
   * **#1756: refuses a bind that breaks an app in the scope's own tenant** unless
   * `opts.acknowledge.exportBreak` is set — the promote gate's question
   * (`bindExportBreaksOf`), asked of one install. Judged on what the scope RUNS before and
   * after, so re-pointing a scope that runs its vertical's serving script, a fork, a preview,
   * or a first bind is never refused. `bindingImpact` is the listing.
   *
   * **#2347: a rebind across lineages moves the route and the pointer in ONE write.**
   * `opts.servingRef` routes the scope onto that serving script in the same write as the bind
   * (judged for what the scope runs there, as `bindingImpact` with `servingRef` is), and
   * `opts.expectedServing` makes that write conditional on the target lineage's serving script
   * still running the version the rebind was judged against. Two writes would leave a window
   * where a promote on the target lands between them: the route on the new script, the pointer
   * on the old lineage. When `expectedServing` is given, losing either compare-and-set (it, or
   * `expectedVersionId`) is refused as `rebind_review_stale`. Both options are additive: a
   * caller that sends neither binds exactly as before.
   */
  bindScopeVersion(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    versionId: string,
    opts?: {
      snapshot?: boolean; acknowledge?: BindAcknowledgement; expectedVersionId?: string | null; expectedErasureEpoch?: number;
      /** #1722: the copy move this bind routes the scope onto, confirmed in the same write. */
      confirmMove?: ScopeCopyMoveConfirmation;
      /** #2347: the serving script the scope routes to from this same write. */
      servingRef?: string;
      /** #2347: what the target lineage's serving script must still run for the write to land. */
      expectedServing?: { vertical: string; ref: string; versionId: string };
      /**
       * #3638 (D-83): what this bind acknowledges when the scope is a named environment's preview. Such
       * a bind is judged in its own write against the version the environment serves
       * (`environmentBindRefusalIn`), and refused (`conflict`, reason `environment_checkpoint`) while it
       * changes the permission surface or the migrations unacknowledged. Read for that scope alone,
       * and recorded on this bind's admin row, so it never counts for another environment.
       */
      environmentAcknowledge?: EnvironmentServeAcknowledgement;
      /** Who approved this version for the scope, and why that was needed. Recorded on the admin row as given. */
      approval?: PublishApproval;
    },
  ): Promise<void>;
  /**
   * Which apps in the scope's tenant binding `versionId` would break (#1756): the answer
   * `bindScopeVersion` refuses on, as a read, so a route can ask it BEFORE it moves any data
   * and show the caller what an acknowledgement would break. `opts.servingRef` asks about the
   * route moving in the same act (an adopt: onto the serving script, then bound to its
   * version). Refuses what the bind would refuse first — an unknown scope or version, or one
   * not admitted — so a caller is never asked to acknowledge a bind that cannot happen.
   * Access-logged.
   */
  bindingImpact(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    versionId: string,
    opts?: { servingRef?: string | null },
  ): Promise<ExportBreak[]>;

  /**
   * Record that this scope's PROVISION has run against `versionId` (#1172).
   *
   * The receipt behind `provisionedVersionId`, and the reason that field is not just
   * `verticalVersionId` under another name: binding a version is the platform pointing a
   * scope at code, while this is the vertical's own `onProvision` hook having actually
   * run against it. A vertical mints its service principals there, and that hook fires
   * once per scope — at install — so without a receipt the platform cannot tell an
   * install whose hook has run from one serving code it has never provisioned for.
   *
   * Written only after a provision or reconcile SUCCEEDS. Marking optimistically would
   * silence the sweep for a repair that failed, which is the one case that must keep
   * being retried.
   *
   * `null` clears it back to "unknown", which the sweep reconciles on its next pass. That
   * is for something that undid what a provision did — a PITR rewind (#1674) takes the
   * scope's grants and its schedule switch back to the bookmark, and (#2185) a restore of a backup
   * or a kept copy loads data that may predate a reconcile, a finished retirement included.
   *
   * #2185: `outcome.retirementsFinished` is whether that reconcile finished every retirement
   * the version declares (`retiredKeysOf`), and writes `retirementsFinishedVersionId` in the same
   * write: `versionId` when true, null otherwise, absent included. So a caller that cannot say
   * (a provision with no shapes, a reconcile answered by a host that predates the report) leaves the
   * install judged as still holding the keys its version retires, and the sweep reconciles it again.
   *
   * #2184: `outcome.boundShapes` likewise writes `boundShapes` in the same write, paired with
   * `versionId` — null when `versionId` is null or the outcome does not say, which the gate reads
   * as unknown and the sweep reconciles again.
   */
  markScopeProvisioned(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    versionId: string | null,
    outcome?: ReconcileOutcome,
  ): Promise<void>;

  // -- the stable serving script (#286) ---------------------------------------
  //
  // One script per vertical serves in place: a Durable Object namespace belongs to
  // its script, so re-uploading new code under an unchanged name is what carries
  // scope data across a version update — the per-version scripts stay as the push
  // archive (admission review + the bundle store promote/backout read from). The
  // registry records the serving state; the UPLOAD orchestration lives at the
  // control-plane API where the platform's deploy credential is injected.

  /** What the serving script currently runs, or null before the first in-place serve. */
  verticalServing(actor: PlatformActorId, verticalSlug: string): Promise<VerticalServingState | null>;
  /**
   * Record a successful in-place serve: the script name, the version it now runs,
   * and the DO-class/migration-tag base the NEXT upload diffs against. Written only
   * AFTER the upload succeeded — a failed serve leaves `servingVersionId` trailing
   * the prod channel, which is the visible, retryable state. Audited.
   *
   * A compare-and-set (#2528): the write lands only if the row still holds the serving state this
   * method read, its ref, version, class set and migration tag, judged in the unit that writes.
   * `expected` (#2577) is the state the caller computed its upload from (`verticalServing`'s answer
   * before the upload, null for nothing served); a row whose class set or tag differs from it is
   * refused before the gate, so the record never names a migration base diffed from one that is
   * gone. Its ref and version are not compared: a serve recorded meanwhile that moved only those
   * left the upload's migration right, and the record lands over it as it did before. Either
   * refusal is `precondition_failed` (`servingRaceRefusal`) and writes nothing.
   *
   * `supersede` (K-65, #3539 part 2) records the first serve of a NEW major, on a script of its
   * own: in the same write, the serving state the row holds moves to `earlierMajors` as major
   * `supersede.major`, served until `supersede.endsAt`, and `state` becomes the current major. It
   * needs `expected` to be that state, non-null, on another ref; anything else is refused
   * (`precondition_failed`) and writes nothing. No install moves: every scope on the earlier
   * script stays there and runs what it ran, so the #2178 strand gate has nobody to judge.
   *
   * `earlierMajor` (K-65, #3539) records a release into that earlier major instead, served on its
   * own script: `state` is what that script now runs, and `expected` (required) what it ran, the
   * base the upload diffed its migration from. Only that major's entry of `earlierMajors` moves;
   * the current major's serving state is untouched. Its installs run the new version from this
   * moment, so it is judged as an in-place serve is, over them alone: the #2178 strand gate and the
   * scope types they hold. A compare-and-set (`releasedEarlierMajorJson`): refused
   * (`precondition_failed`) when the entry runs another version, class set or tag than `expected`,
   * or is served from another script than `state.ref`. Not combined with `supersede`.
   */
  setVerticalServing(
    actor: PlatformActorId,
    verticalSlug: string,
    state: VerticalServingState,
    expected?: VerticalServingState | null,
    opts?: { supersede?: SupersedeMajor; earlierMajor?: number },
  ): Promise<void>;
  /**
   * The pushed DeployManifest (JSON) of one version — what a serve rebuilds upload
   * metadata from. Null for a version pushed before manifests were retained; such a
   * version can be bound per-version but never served in place.
   */
  versionManifest(actor: PlatformActorId, verticalSlug: string, versionId: string): Promise<string | null>;
  /**
   * Every scope-store binding any version of the vertical has declared, with its driver (#2286,
   * RFC scope-stores L17): what export, wipe, erasure and the meter reach, so an object under a
   * binding a later version dropped is still reached. Read by its keys, with no per-version work
   * once the vertical is indexed. A binding keeps its driver for the life of the vertical:
   * `publishVersion` refuses a version that moves one to another driver, or declares one twice (`conflict`).
   * Refuses (`unavailable`) when a version's manifest cannot be read, since that version may
   * declare a store nobody can name. Empty for an unknown vertical.
   */
  verticalScopeStores(actor: PlatformActorId, verticalSlug: string): Promise<VerticalScopeStore[]>;
  /**
   * One version's SQL migrations (#1764), in the order the host runs them. They are stored
   * apart from the manifest, which `versionManifest` returns without them. Null for a version
   * that carries none that can be shown (pushed before #1677, or over the push's caps), which
   * a reader must show as "not available", never as "no migrations". `[]` is a version whose
   * modules ship none. Refuses a version of another vertical, like `versionManifest`.
   * Access-logged. Read by the promote review, and by every serving upload, which injects the
   * digest of the served version's migrations (#2349) — one read per upload, never a scan.
   */
  versionMigrations(
    actor: PlatformActorId,
    verticalSlug: string,
    versionId: string,
  ): Promise<DeclaredMigration[] | null>;
  /**
   * #2351: the digest of the migrations the control plane read from one version's bundle
   * (`extractedMigrationsDigest` in control-plane-api), or null when it never read them: pushed
   * before the read, by a bundle that exposes no registrations, or one that could not be
   * evaluated. A version that stores migrations and has one was gated on it: the two are the same
   * set. Refuses a version of another vertical, like `versionMigrations`. Access-logged.
   *
   * Optional, with its writer: a host without them records nothing, and every version reads as
   * never read.
   */
  versionMigrationsExtracted?(actor: PlatformActorId, verticalSlug: string, versionId: string): Promise<string | null>;
  /**
   * #2351: record that digest. A version's bundle never changes, so every read of it records the
   * same one. Audited.
   */
  recordMigrationsExtracted?(actor: PlatformActorId, verticalSlug: string, versionId: string, digest: string): Promise<void>;
  /**
   * D-94: write one studio admission to the admin log of the tenant holding the scope — the platform
   * let a login build there because the app answered `@substrat/studio.builder@1` with `allowed`.
   * Refuses a scope that is not that tenant's. The caller admits nobody whose row was not written.
   * Optional: a host without it admits nobody. The scope's own record ({@link studioAdmission}) is
   * caught up from the row in the unit that writes it (K-70).
   */
  admitStudioBuilder?(actor: PlatformActorId, admission: StudioBuilderAdmission): Promise<void>;
  /**
   * D-94, K-70: the scope's newest studio admission (`StudioAdmissionRecord`), or null when nobody was let
   * into its studio. Read from its own record, never from the admin log, which may keep only a window: a
   * reap reads it to know whether the scope has a studio workspace to delete with it. Access-logged (K-24).
   */
  studioAdmission?(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<StudioAdmissionRecord | null>;
  /**
   * #4379: the scopes of a tenant with a studio admission on record ({@link studioAdmission}), by id, at
   * most `limit`: the scopes whose studio workspace may still hold projects. The studio's backfill of
   * removed projects asks each one's workspace before it calls a project removed. Access-logged (K-24).
   * Optional: without it, the backfill judges no project.
   */
  studioAdmittedScopes?(actor: PlatformActorId, tenantId: TenantId, limit: number): Promise<ScopeId[]>;
  /**
   * K-70, #3540: the row before provision receipt `receiptAdminId` on its install (`PassReceiptPriorRecord`:
   * the previous receipt or a kill switch's row, or none), or null when no record holds that receipt. Taken
   * when the receipt was written and kept for as long as the admin log keeps receipts, never read from the
   * admin log, which may keep only a window: what the parity reading judges a pass receipt's kind from.
   * Access-logged (K-24).
   */
  passReceiptPrior?(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, receiptAdminId: string): Promise<PassReceiptPriorRecord | null>;
  /**
   * D-94: write one install confirmed in the studio to the admin log of the tenant holding the scope
   * the plugin was built for, before the install is made. Refuses a scope that is not that tenant's.
   * The caller installs nothing whose row was not written. Optional: a host without it installs nothing.
   */
  confirmStudioInstall?(actor: PlatformActorId, confirmation: StudioInstallConfirmation): Promise<void>;
  /**
   * Record what one upload gave the script it went to (RFC wire-signing §7, Q8): the capability
   * record, written by the uploader from what it built and injected, never declared by the
   * vertical. It replaces that script's earlier record, so it is always the last upload's. Audited.
   *
   * Optional, like the gauge's methods: a host that lacks them records nothing, and the readiness
   * report reads a deployment with no record as unknown, never as ready.
   */
  recordWireAuth?(actor: PlatformActorId, input: DeploymentWireAuthInput): Promise<void>;
  /**
   * Track B: whether the script's `SCOPE` binds the supervisor class (`scriptScopeForm`), or null where it
   * binds what its version says. Read by every upload, so it leaves no access row. A host without the two
   * turns no script.
   */
  scriptScopeForm?(actor: PlatformActorId, deploymentRef: string): Promise<ScriptScopeForm | null>;
  /**
   * Write one step of it, compare-and-set on `expected`: `precondition_failed` where the record holds another
   * state, `not_found` for a script with no capability record of that app. Audited.
   */
  setScriptScopeForm?(actor: PlatformActorId, step: ScriptScopeFormStep): Promise<void>;
  /**
   * One page of the stored capability records, by script name: `limit` (required, at most
   * `LIST_PAGE_MAX`), `cursor` the last script name of the page before, `order`. Confined by `reach`,
   * which is required: one tenant's verticals (`{ tenantId }`, the verticals it owns now) or the
   * whole fleet (`{ fleet: true }`), so a reader that forgets to confine itself is refused, never
   * handed every tenant's deployments. A tenant reach follows the vertical's current owner, resolved
   * at read time (`DeploymentWireAuthReach`). Optionally one vertical's within that. A bad filter is
   * `validation_failed` (`assertWireAuthFilter`). Access-logged (K-24). Reached through the host API
   * only today.
   */
  listWireAuth?(actor: PlatformActorId, filter: DeploymentWireAuthFilter): Promise<DeploymentWireAuth[]>;
  /**
   * Audit one pass of the fleet walk (RFC wire-signing follow-on 4) as `walkWireAuth`: a person's act,
   * dry run or applied. Each script the pass changed writes its own `recordWireAuth` row as well, with
   * its record, in one directory transaction. An applied pass also moves the down channel's own
   * record (`wireDownChannel`) in the transaction that writes the row (K-70).
   */
  recordWireWalk?(actor: PlatformActorId, entry: WireWalkAudit): Promise<void>;
  /**
   * The down channel the newest applied fleet walk pass gave (`WireDownChannelRecord`), or null while
   * none is recorded: what an upload and the next pass follow (RFC wire-signing follow-on 7). Read from
   * its own record, never from the admin log, which may keep only a window (K-70). Access-logged (K-24).
   */
  wireDownChannel?(actor: PlatformActorId): Promise<WireDownChannelRecord | null>;
  /**
   * K-70: the fleet walk's rows that the last confirming walk is judged from (`WireWalkPassRecord`),
   * newest first, at most `limit` (1 to `WIRE_WALK_PASSES_READ_MAX`, else a `RangeError`). Read from
   * their own record, which keeps every pass that is not a dry run since the newest row the judgement
   * stops at, never from the admin log, which may keep only a window. Access-logged (K-24).
   */
  wireWalkPasses?(actor: PlatformActorId, limit: number): Promise<WireWalkPassRecord[]>;
  /**
   * Audit one step of an outside connector release's life (#2614, outside-connectors.md §2): its
   * bytes stored (`uploadOutsideConnectorRelease`), a person's approval of its digest
   * (`approveOutsideConnectorRelease`) or that approval's revoke (`revokeOutsideConnectorRelease`).
   * The release's own record ({@link outsideConnectorReleases}) is caught up from the row in the unit
   * that writes it (K-70), and the control plane reads a release's state there, never from the admin log.
   * Absent ⇒ the control plane keeps no outside connector releases.
   */
  recordOutsideConnectorRelease?(actor: PlatformActorId, entry: OutsideConnectorReleaseAudit): Promise<void>;
  /**
   * Outside connector releases' own records (`OutsideConnectorReleaseRecord`): each one's newest upload
   * row and newest approval or revoke row, newest decision first, as the filter confines them (K-70).
   * What the control plane reads a live approval, a provider's current release and the catalog's
   * providers from, so none of them lapses with the admin log's window. Access-logged (K-24).
   */
  outsideConnectorReleases?(actor: PlatformActorId, filter: OutsideConnectorReleaseFilter): Promise<OutsideConnectorReleaseRecord[]>;
  /**
   * A normal revoke of an outside connector release (RFC §3): the same row
   * {@link recordOutsideConnectorRelease} writes, written only while no live connection of that provider
   * holds the digest and no delivery is stamped with it ({@link beginOutsideConnectorStart}), read and
   * written in one directory unit. Answers what holds it, at most {@link OUTSIDE_RELEASE_HOLDERS_MAX} of
   * each; an answer naming nothing is a revoke that was written. An emergency revoke is not asked here.
   */
  revokeOutsideConnectorReleaseUnlessSelected?(
    actor: PlatformActorId,
    entry: Extract<OutsideConnectorReleaseAudit, { action: 'revoke' }>,
  ): Promise<OutsideReleaseHolders>;
  /**
   * Write a start of a call into an outside connector release (RFC §3, the provider's shared hold): a
   * lease row, ending `leaseMs` from now. A start that names a delivery stamps `digest` on that delivery
   * if it carries none, and runs the one it carries otherwise: the answer's `digest` is the release the
   * call runs. Expired leases are cleared on the way. Fleet machinery, no actor and not audited, as the
   * drain is; the approval is the caller's to read AFTER this, so a revoke written first is seen.
   */
  beginOutsideConnectorStart?(ask: OutsideConnectorStartAsk): Promise<OutsideConnectorStart>;
  /** A start's call has returned, whatever it answered: its lease row goes. Unknown ids are no-ops. */
  endOutsideConnectorStart?(startId: string): Promise<void>;
  /** A delivery settled (done, failed, or given up): its stamp goes, and with it what it held. */
  settleOutsideConnectorDelivery?(key: string): Promise<void>;
  /**
   * The latest lease end among the starts of `(provider, digest)` not ended and not run out, or null:
   * what a revoke, once written, waits for (the provider's exclusive hold).
   */
  outsideConnectorStartsPending?(provider: string, digest: string): Promise<string | null>;
  /**
   * Move a connection to an outside connector release (RFC §3, Q2), audited as
   * `selectOutsideConnectorRelease` in the unit that writes it. A compare-and-set: `false`, and nothing
   * written, when the connection is not live or does not hold `from`. Whether the release is approved
   * and compatible is the caller's, judged before it asks (`control-plane-api`'s `outside-connectors.ts`);
   * every use of the release asks again.
   */
  selectOutsideConnectorRelease?(actor: PlatformActorId, selection: OutsideConnectorSelection): Promise<boolean>;
  /**
   * Point a scope's ROUTING at the serving script its data now lives in. Per-scope
   * truth, deliberately not derived from the vertical: rerouting a scope whose DOs
   * still sit in a per-version script would resolve empty storage. Set at provision
   * (a scope born on the serving script) or by adopt-serving (a legacy scope whose
   * data was exported → restored into the serving script). `null` reverts to
   * per-version dispatch — the adopt path's own backout. Audited.
   *
   * **#1756: refuses a move that breaks an app in the scope's own tenant** unless
   * `opts.acknowledge.exportBreak` is set, as `bindScopeVersion` does. Moving the route is
   * the other half of what a scope runs: onto the serving script, a scope goes from its own
   * version to the served one before its pointer ever moves, so this is where an adopt is
   * judged. `bindingImpact` with `servingRef` is the listing.
   */
  setScopeServingRef(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    servingRef: string | null,
    opts?: { acknowledge?: BindAcknowledgement; expectedErasureEpoch?: number; confirmMove?: ScopeCopyMoveConfirmation },
  ): Promise<void>;

  /**
   * Move a fork's GC deadline (preview-and-snapshots.md §9). The reap sweep deletes any
   * fork whose `expiresAt` has passed, so a long-lived preview reused across many CI
   * pushes must have its deadline pushed forward on each reuse — otherwise it dies 72h
   * after its FIRST creation regardless of activity. `null` pins the fork until it is
   * deliberately deleted (the "absent = pinned" the snapshot body already models). Audited.
   * Refused (`conflict`) once a reap has claimed the scope (`beginScopeScriptReap`, #3314): the
   * deadline no longer decides anything, and a pin that reported success would be a lie. Refused
   * (`conflict`) too for an expiry on a named environment's active preview (D-83), judged in this write
   * (`environmentPinRefusalIn`): an environment stays pinned.
   */
  setScopeExpiresAt(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    expiresAt: string | null,
  ): Promise<void>;

  /**
   * K-67: record the sign-in a scope's instance was delivered (`substrat:auth`): its issuer and the
   * app's own client there, or `null` to clear it. The router reads it with the route and verifies
   * a person's token on a store call against it. Audited when it changes; recording what is already
   * recorded writes nothing. `not_found` for a scope the tenant does not hold, or one reaped, whose
   * record a reap clears.
   *
   * Optional: only a host whose router reads it records it (`@substrat-run/adapter-cloudflare`).
   * A host without it records nothing, and a person's token is then refused on every store call.
   */
  recordScopeSignIn?(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    signIn: ScopeSignIn | null,
    /**
     * The hold `beginScopeSignIn` gave the delivery this records, released by this call. Under a
     * hold another delivery took after this one's lapsed, or one taken tainted, null is recorded
     * instead of `signIn`: which of the two deliveries the instance applied last is not known.
     */
    hold?: string,
    /**
     * #4134: the version whose deployment the delivery went into, when it went into one version's
     * own deployment rather than whatever the scope serves (a preview's push). Judged against the
     * version the scope is bound to in the same directory call that writes the record: a delivery
     * into a version the scope no longer serves records nothing, since the instance it reached is not
     * the one the router dispatches to. Without it, the record is written as before.
     */
    versionId?: string,
  ): Promise<void>;

  /**
   * K-67: hold the scope for one delivery of `substrat:auth` naming `signIn`, so two deliveries
   * cannot record out of the order the instance applied them. Taken before the delivery and released
   * by its `recordScopeSignIn`; it lapses on its own after a minute. A delivery that changes what is
   * recorded clears the record here first (audited), so a record that then fails leaves none. Null
   * while another delivery holds the scope. `not_found` for a scope the tenant does not hold, or one
   * reaped. After a hold left unreleased, every delivery for ten minutes records null.
   *
   * Optional, with `abandonScopeSignIn`: a host that records sign-ins and has no hold records them
   * in the order they arrive.
   *
   * #4134: with `versionId` (the version whose own deployment the delivery goes into) and a scope
   * bound to another version, the delivery cannot change what the scope serves: nothing is cleared,
   * nothing is held and nobody is refused. The hold answered is then detached, so the scope rebound
   * to that version before the record records null, and so does every other delivery into that version
   * while this one may still land there: until it records, and for ten minutes after it is abandoned.
   *
   * W5b: with `unrecorded`, null too while the scope has a record, and nothing is cleared: an adoption
   * of the sign-in an instance already holds records only into a scope with none.
   */
  beginScopeSignIn?(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    signIn: ScopeSignIn | null,
    versionId?: string,
    options?: { readonly unrecorded?: boolean },
  ): Promise<string | null>;

  /**
   * K-67: the delivery under `hold` failed. The hold lapses at once; the next delivery may start,
   * and records null, since the failed one may still land at the instance.
   */
  abandonScopeSignIn?(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, hold: string): Promise<void>;

  /**
   * Mark a delivery to the scope's instance (its settings, or a change to its people) as under way, until
   * `releaseScopeSettings`; it ends on its own soon after the longest call made under one. Any number at
   * once: a mark holds back no other delivery. Null while the scope is being moved to another script, so
   * nothing is written into the one it leaves. `not_found` for a scope the tenant does not hold, or one
   * reaped: a caller delivers only once the scope's row exists.
   *
   * Answers the version and the script the scope was bound to as the mark was given, in the same
   * directory call: a caller that found the instance earlier finds it again when they differ.
   *
   * Optional, with `releaseScopeSettings`: a host without them moves no scope between scripts.
   */
  markScopeSettings?(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ readonly mark: string; readonly versionId: string | null; readonly servingRef: string | null } | null>;

  /**
   * The instance answered the delivery under `mark`, with a success or a refusal. Never call it for a delivery that
   * ended without an answer (a timeout, an abort, a lost connection): it may still be carried out in the
   * script the scope runs on now, so its mark is left to end on its own.
   *
   * One carried out later than that is past what a mark can hold back. It is found only when a move compares the
   * copy it leaves behind with what it read from it, right before removing it: the marks do not make that superfluous.
   */
  releaseScopeSettings?(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, mark: string): Promise<void>;

  /**
   * The other side of `markScopeSettings`: mark the scope as being moved to another script. Refused while a delivery is
   * under way (`delivering`) or another move has the scope (`moving`); while it stands, no delivery is marked. It ends
   * on its own as a delivery's does, so a move takes it for its last look at what it copied
   * and the bind right after, never for the copy. It is named after the move, `moveId`,
   * the id of its ledger entries: the bind that says it is marked (`ScopeCopyMoveConfirmation.marked`) ends it, and the
   * move that holds it may ask for it again, and has it for the full time from then.
   *
   * `releaseScopeSettings` ends one no bind ended. That is safe whatever became of the bind: one still under way
   * finds its mark gone and changes nothing. `not_found` as for `markScopeSettings`.
   */
  markScopeMove?(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    moveId: string,
  ): Promise<{ readonly mark: string } | { readonly refused: 'delivering' | 'moving' }>;

  /**
   * K-67: the sign-in the directory records for a scope (`recordScopeSignIn`), null for none: the
   * issuer the router verifies a person's token against, and so the one a person's store actor was
   * signed under. An erasure reads it to find that actor. Audited as a read of the scope's record.
   * `not_found` for a scope the tenant does not hold, or one reaped.
   *
   * Optional, with `recordScopeSignIn`: a host that records none has none to read.
   */
  scopeSignIn?(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<ScopeSignIn | null>;

  /** Keep a preview alive only while the same copy move and scope state are pending.
   * Returns false when another poll changed the expiry or the move was settled. Audited on change. */
  keepAlivePendingScopeCopy(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    moveId: string,
    status: Scope['status'],
    expectedExpiresAt: string | null,
    expiresAt: string | null,
  ): Promise<boolean>;

  /**
   * Record a staff resolution of a kept copy (#1722, Codex #2008 r7) in the admin log. A kept
   * copy is one a carry's wipe refused because it took a write the carry never copied; the
   * vertical's store holds it, so the resolution itself (a discard, or a restore forward over the
   * live store) runs there, and this is its record: which script held it, what was done, and the
   * write revision before and after. The directory changes nothing else. Refuses an unknown scope.
   */
  recordKeptCopyResolution(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    resolution: KeptCopyResolution,
  ): Promise<void>;

  /** A script that holds or held this scope's data. The moveId fences delayed cleanup
   * from a later rollback and carry through the same script. */
  recordScopeScriptCopy(
    actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId,
    scriptRef: string, moveId: string,
    /** Which end of the move this script is, and for a destination the load stamp its restore
     *  will leave: what a crash-recovery sweep fences its wipe on. The entry is leased to the
     *  recording move for `leaseMs` (default `SCOPE_COPY_LEASE_MS`).
     *  `unlessMoving`: record nothing while another move of the scope may still land, judged in the write itself.
     *  It lists the caller's own earlier moves, which do not count. Absent, the entry is recorded whatever is open. */
    opts?: { role?: ScopeCopyRole; loadStamp?: string | null; leaseMs?: number; unlessMoving?: readonly string[] },
    /** `movingUntil`: nothing was recorded, and the other move has ended by then at the latest. */
  ): Promise<{ movingUntil: string } | undefined>;
  /**
   * Renew the lease of every entry `moveId` recorded for this scope (#2450), to `leaseMs` from now
   * (default `SCOPE_COPY_LEASE_MS`): all of them, or none. Only while each is still pending,
   * unclaimed and inside its lease, so a move a sweep could already be acting on is never revived.
   * A lease only grows: an entry whose lease already ends later keeps that end.
   * Answers when it renewed (`renewedAt`, which the move's restore fence is then computed from:
   * `copyRestoreFence` at the renewal) and the end it asked for (`leaseUntil`, now + `leaseMs`,
   * which an entry that already ran later outlasts), or `null` when nothing was renewed: the move
   * must stop, since it can no longer be confirmed. For a copy that runs longer than one lease.
   */
  renewScopeScriptCopy(
    actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, moveId: string,
    opts?: { leaseMs?: number },
  ): Promise<{ renewedAt: number; leaseUntil: string } | null>;
  /**
   * Claim up to `limit` pending entries whose lease ran out before `now` (a move that crashed,
   * or a sweep that did), leasing each to `owner` until `leaseUntil`. An entry whose lease is
   * live is never returned, so a move still in flight keeps it; and a move whose lease ran out
   * can no longer confirm (`confirmMove`), so the claimant cannot lose a race to it.
   * K-69 (#3650): `tenantId` claims only that tenant's entries, for the tenant's own alarm.
   * `scopeId` requires `tenantId` and confines the claim to that scope of the tenant.
   */
  claimExpiredScopeScriptCopies(
    actor: PlatformActorId,
    input: { now: string; leaseUntil: string; owner: string; limit: number; tenantId?: TenantId; scopeId?: ScopeId },
  ): Promise<ScopeScriptCopy[]>;
  /** Reserve a scope for script cleanup only when no copy move is in flight. The claim is a
   * column on the directory row, not a ledger entry: it refuses new moves and the conditional
   * bind until the row itself is deleted, and a crashed reaper resumes it.
   *
   * `opts.expiredBy` (#3314) is the GC's form: the claim is also taken only while the scope's
   * `expiresAt` is set and at or before that instant, in the same write, so a fork pinned or
   * renewed after the sweep listed it is refused (`precondition_failed`) before anything is
   * unrouted or wiped. Once claimed, `setScopeExpiresAt` refuses, so a pin cannot land on a fork
   * the reap has already taken. A reaper resuming its own claim is admitted whatever the expiry.
   *
   * `opts.unlessEnvironment` is a push's form (D-83): the claim is refused (`conflict`) when the scope is
   * a named environment's preview, judged in the claim's own write, so a tag named an environment while
   * the push ran is never reaped by it. Naming one refuses a preview already claimed, in turn. Only
   * `environment rm --delete-data` reaps an environment's preview, and it claims without it. */
  beginScopeScriptReap(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, opts?: { expiredBy?: string; unlessEnvironment?: boolean }): Promise<void>;
  /** When `beginScopeScriptReap` claimed this scope, or null: never, or no such scope. */
  scopeReapClaimedAt(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<string | null>;
  /**
   * Record, immediately before the first `substrat.fence` on a scope whose row outlives it, that its
   * stores are being fenced (D-71). It cannot be undone, as the fence cannot, and from then on the host
   * refuses `unarchiveScope` and a tenant's un-delete, and the restore routes refuse the scope.
   *
   * The scope must be archived, in the same read as the write, so an unarchive that got in first wins and
   * no store is fenced: `conflict`. `whileTenantDeleting` holds the tenant the same way. Asked again on a
   * scope already marked it answers as before, whatever its status, for a reap's retry.
   * Automatic reap cutoffs also check the current archive or deletion date in the same write.
   */
  markScopeStoresFenced(
    actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, opts?: { whileTenantDeleting?: boolean; archivedBy?: string; deletingBy?: string },
  ): Promise<void>;
  /** When `markScopeStoresFenced` was asked for this scope, or null: never, or no such scope. */
  scopeStoresFencedAt(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<string | null>;
  /**
   * Only a confirmed move makes a source eligible for a nonterminal wipe. A `done` entry settles only to
   * `done` again, and a `stranded` one never settles (`COPY_SETTLE_GUARD_SQL`).
   *
   * #5537: `stranded` is a reap's: the script answered that it cannot delete the scope. It records
   * `strandedClass`, and under `STRANDED_MOVE_ID` it writes the entry when none is there (a script no
   * move named: the scope's route, or the deployment its app resolves to).
   *
   * Without a `marker`, a source's stamp and revision are cleared, and a destination keeps the stamp its move was to load
   * with: only that says whether a copy found there later is this move's.
   */
  settleScopeScriptCopy(
    actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId,
    scriptRef: string, moveId: string,
    state: 'eligible' | 'retained' | 'kept' | 'done' | 'stranded',
    marker?: { loadStamp: string | null; revision: string | null },
    /** `claimedBy`, a sweep's own claim: the entry settles only while it is still pending under that owner.
     *  `ifPending`: only while it is pending at all, so a move that stopped never takes back what its bind
     *  confirmed when only the answer to that bind was lost. */
    opts?: { claimedBy?: string; strandedClass?: string | null; ifPending?: boolean },
  ): Promise<boolean>;
  /**
   * Record a copy made before this ledger existed (#1722's backfill) as `retained`: reached by reap
   * and erasure, never wiped by the sweep. One entry per (scope, script), under `BACKFILL_MOVE_ID`.
   * Answers `ledgered`, writing nothing, when the ledger already names the script for the scope in
   * any state; `reaping` under a reap claim; `missing` for an unknown scope. Never throws for those,
   * so a backfill page reports each one instead of stopping. A recorded entry is audited as
   * `backfillScopeCopy`.
   */
  backfillScopeScriptCopy(
    actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, scriptRef: string,
    /** The admin-log row the script was read from, named in the `backfillScopeCopy` row a recorded entry writes. */
    opts?: { fromLogId?: string },
  ): Promise<ScopeCopyBackfillResult>;
  /** Move a failed retry to the back of the due queue without changing its state. */
  touchScopeScriptCopy(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, scriptRef: string, moveId: string): Promise<void>;
  listScopeScriptCopies(
    actor: PlatformActorId,
    filter: { tenantId?: TenantId; scopeId?: ScopeId; state?: ScopeScriptCopy['state']; limit?: number;
      after?: { scriptRef: string; moveId: string };
      /** The whole ledger in scope and script order, past every entry of this one; `null` for its first page. */
      afterCopy?: { scopeId: ScopeId; scriptRef: string } | null },
  ): Promise<ScopeScriptCopy[]>;
  /**
   * #5265: what the directory holds of these script names, across every tenant, read by name (kernel
   * `scriptHoldsIn`): the scopes served from them or of `vertical` (not reaped), every copy-ledger entry
   * naming them with its scope, and which of them an app environment serves from or records. A fixed
   * number of index reads, whatever the number of tenants, and no access-log row per tenant.
   * Throws, never answers short: on a statement that fills `limit`, and where a tenant's own object
   * (K-68) may hold a scope, copy or environment write the directory's copy does not.
   */
  scriptHolds(
    actor: PlatformActorId,
    input: { refs: readonly string[]; vertical: string; limit: number },
  ): Promise<ScriptHolds>;

  /**
   * When each of a CO-LOCATED scope's migrations actually ran (#1236), newest
   * first. `_substrat_migrations.applied_at` has been written since the table
   * shipped and read by nothing — every reader wanted only the frontier — so a
   * scope could not answer "when did this schema change", the annotation release
   * health wants. For a dispatch vertical the route reads it through the
   * vertical's `/internal/migrations` instead; this is the co-located fallback.
   */
  scopeAppliedMigrations(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<AppliedMigration[]>;

  /**
   * The PITR bookmarks a CO-LOCATED scope recorded before its migration passes
   * (#286) — the rewind points a backout offers. For a dispatch vertical the route
   * reads them through the vertical's `/internal/bookmarks` instead; this is the
   * bare-host/co-located fallback. Hosts without PITR (the SQLite adapter) return
   * an empty list — there is nothing to offer, not an error.
   */
  scopeMigrationBookmarks(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ bookmark: string; takenAt: string; pending: string[] }[]>;

  /**
   * The size in bytes of a CO-LOCATED scope's database (#1524): `SqlStorage.databaseSize`
   * on a Durable Object, `page_count × page_size` on SQLite. It covers the scope database
   * only. Attachment blobs, per-tenant D1 stores and the lake are elsewhere and are not
   * counted. It wakes the scope, so the one caller is an on-demand storage reading, never
   * a sweep. For a dispatch vertical the route reads it through the vertical's
   * `/internal/database-size` instead, and this is the co-located fallback. Access-logged.
   */
  scopeDatabaseSize(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<number>;
  /**
   * The size of each scope store bound for this scope (#2207). Access-logged like
   * `scopeDatabaseSize`. An undeclared scope has none, so the list is empty. This is
   * the co-located reading. A hosted control plane asks the store script directly.
   */
  scopeStoreSizes(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ binding: string; bytes: number }[]>;
  /**
   * A CO-LOCATED scope's attachment bytes (#2501): what its attachment rows sum to
   * (`ATTACHMENT_BYTES_SQL`). Bytes in the blob store that no row names are not in it. Like
   * `scopeDatabaseSize` it wakes the scope and is access-logged; for a dispatch vertical the
   * platform reads it through the vertical's `/internal/attachment-size` instead. Optional, so a
   * host built before it still satisfies `HostAdmin`.
   */
  scopeAttachmentBytes?(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<number>;
  /**
   * #286's backout: PITR-rewind a scope to a pre-migration bookmark — schema AND
   * data, discarding every write since. Audited (destructive by design). The scope
   * DO enforces the freshness window (24h unless `force`). `localApply: false`
   * audits without touching this host's own namespace — the route sets it when the
   * rewind is delegated to a dispatch vertical's `/internal/rewind`, whose DO
   * actually holds the data. Hosts without PITR throw.
   *
   * #37: refused, local or delegated and whatever `force` says, when a subject erasure reached the
   * scope at or after the bookmark's time (`rewindErasureRefusal`). `bookmarkTakenAt` is that time,
   * as the caller read it from the scope's bookmarks (null: not known, so any erasure refuses);
   * unset, a local rewind reads it here and a delegated one judges it not known. `promoteCopy`
   * names the copy taken before the promote for the refusal's sentence (null: none is held).
   */
  rewindScope(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    bookmark: string,
    opts?: {
      force?: boolean;
      localApply?: boolean;
      bookmarkTakenAt?: string | null;
      promoteCopy?: { capturedAt: string } | null;
    },
  ): Promise<{ rewindingTo: string }>;

  // -- the hostname map (K-26; control-plane.md §4.7) -------------------------

  /**
   * Bind a hostname to a scope's surface. Lands `pending` — a custom domain is DNS
   * validation and certificate issuance, not a string somebody sets, so the states
   * it passes through are §4.2's business.
   *
   * Exactly one hostname per (scope, surface) may be canonical; binding a second
   * canonical demotes the first, because "which one do certs and redirects use" has
   * to have one answer.
   */
  bindHostname(actor: PlatformActorId, input: BindHostnameInput): Promise<void>;
  setHostnameStatus(
    actor: PlatformActorId,
    hostname: string,
    status: HostnameStatus,
    note?: string,
  ): Promise<void>;
  /**
   * Record the outcome of a Cloudflare-for-SaaS issuance step (§4.7) — status plus the
   * CF custom-hostname id and the DNS records the tenant must publish. This is what the
   * control-plane's issuance path (bind of a custom domain) and the reconcile poll write
   * through; a plain status flip stays `setHostnameStatus`. The `customHostnameId` is
   * written on create and left untouched (`undefined`) on later polls, so the handle a
   * poll needs is never lost.
   */
  setHostnameIssuance(
    actor: PlatformActorId,
    hostname: string,
    fields: {
      status: HostnameStatus;
      note?: string | null;
      customHostnameId?: string | null;
      validationRecords: DnsRecord[];
    },
  ): Promise<void>;
  /**
   * Remove a hostname binding — the inverse of `bindHostname`.
   *
   * A hard DELETE, not a tombstone, and deliberately so: a hostname row is
   * routing config, not access evidence — `deleteSnapshot` already hard-deletes
   * a reaped fork's rows via the same path, and the bind/unbind history lives in
   * the append-only admin log (K-21 protects tuples, not the route table).
   * Idempotent: unbinding an unknown hostname is a silent no-op, not an error —
   * so a cleanup pass can re-run over a partial failure.
   *
   * `owner` (#2285): remove the binding only while it still names this tenant and scope,
   * decided by the delete itself. A name rebound to another scope since the caller listed it
   * is left bound to that scope, and the call is a silent no-op, as for an unknown name.
   *
   * A HELD binding (`hostnameIsHeld`: a platform name of an archived app) is kept, and the call
   * answers `'kept'` and records nothing. The delete itself decides that, from the scope's status
   * then. `opts.free` is the deliberate release: it needs `owner`, the holder the caller saw, and
   * removes the row only while it is held by that holder; anything else is left and answers
   * `'absent'`.
   */
  unbindHostname(
    actor: PlatformActorId,
    hostname: string,
    owner?: { tenantId: TenantId; scopeId: ScopeId },
    opts?: { free?: boolean },
  ): Promise<HostnameUnbindOutcome>;
  /**
   * How many platform addresses the tenant's archived apps keep, and its limit (#5796). With `archiving`,
   * also which kept addresses archiving those scopes in that order would release. A forecast: the archive judges again.
   */
  keptAddresses(actor: PlatformActorId, tenantId: TenantId, opts?: { archiving?: readonly ScopeId[] }): Promise<KeptAddresses>;
  /**
   * Ordered by hostname; the cursor is a hostname.
   *
   * `verticalSlug` narrows to the bindings of one vertical. It exists because the
   * alternative callers reached for was reading the WHOLE fleet's bindings and
   * filtering in JS — which makes an unrelated tenant's hostname row part of the
   * blast radius of a question about your own, and grows without bound as the fleet
   * does. A caller that wants one vertical's hostnames asks for them.
   */
  listHostnames(
    actor: PlatformActorId,
    filter?: {
      tenantId?: TenantId;
      scopeId?: ScopeId;
      status?: HostnameStatus;
      verticalSlug?: string;
      /**
       * Held bindings (a platform name an archived app keeps) are left out unless asked for:
       * `'include'` lists them with the rest, `'only'` lists nothing else.
       */
      held?: 'include' | 'only';
    } & ListPage,
  ): Promise<HostnameBinding[]>;

  /**
   * Resolve a hostname for the router — the per-request read path.
   *
   * Takes NO actor and is not logged, for the same reason `resolveIdentity` does
   * not: this runs on every request, by a machine, before any staff member is
   * involved. K-24's access log records who *read the directory*, and a router
   * dispatching traffic is not that.
   *
   * Returns only active bindings whose correctly paired scope and owning tenant
   * are both active (#1713). Otherwise returns undefined, without changing the
   * binding. Active previews and embedded scopes without a deployment still resolve.
   * This uncached request-path gate does not cover direct/background CP-less calls
   * or requests already dispatched. CP-backed `getScope` retains its own gate.
   */
  resolveHostname(hostname: string): Promise<RouteTarget | undefined>;

  /**
   * "The instance of vertical `vertical` in tenant `tenantId`" (#1706) — how the platform
   * addresses another app of the same tenant by slug, never by hostname.
   *
   * One rule wherever it is asked (`resolveVerticalInstanceFrom`): a primary, active, parentless
   * scope of THAT tenant bound to THAT vertical; `not-installed` for none; of several, the app's
   * home scope (#3625), or `ambiguous` when that is not one of them — never a guess. The tenant is the caller's own, supplied by the platform; there is no parameter by
   * which a caller could name another. Names match exactly: this is the cross-vertical edges'
   * read. A peer call also reaches the tenant's pinned `<tenantSlug>/<slug>`, through
   * `resolvePeerInstance` (#2252).
   *
   * Takes NO actor and is not logged, for `resolveHostname`'s reason: it is a machine read on the
   * per-call path, before any staff member is involved.
   */
  resolveVerticalInstance(tenantId: TenantId, vertical: string): Promise<VerticalResolution>;

  /** Resolve for one caller at execution time. An explicit stale binding refuses without fallback. */
  resolvePeerInstance(tenantId: TenantId, callerScopeId: ScopeId, vertical: string): Promise<PeerInstanceResolution>;

  /**
   * Read the caller's explicit choice for the app `vertical` names, if any, whichever of the app's names
   * its row carries (`peerBindingFor`); the answer's `vertical` is the row's. Tenant-scoped and recorded as an admin read.
   */
  peerBinding(actor: PlatformActorId, tenantId: TenantId, callerScopeId: ScopeId, vertical: string): Promise<PeerBinding | undefined>;
  /** Every explicit target choice this calling scope currently holds. */
  peerBindings(actor: PlatformActorId, tenantId: TenantId, callerScopeId: ScopeId): Promise<PeerBinding[]>;

  /**
   * Bind or clear this caller's target. Both endpoints are checked in the directory at write. A caller holds
   * one row per app: a row it has for the app under its other name goes with the write (`peerBindingWrite`).
   * `contracts` (app-contracts step 5) records the contracts a contract binding was made for, which
   * the target's provision turns into bound markers; absent keeps what the row already records, so a
   * binding moved to another install of the app keeps them, and an empty list records none. A cleared
   * binding takes them with it.
   * `keepHeld` is a writer that may make a binding and never move one: a row already naming another
   * install is refused (`conflict`), judged in the write's own transaction, so of two such writes at
   * once the later cannot take the row off the earlier.
   * `people` (K-63) records that the tenant bound this install as the caller's people master (`true`),
   * or takes that record off (`false`); absent keeps the row's, so a moved binding stays the master's.
   * `expectHeld` is a writer that only changes a row it read: the caller's live row for the app must
   * already name `targetScopeId`, or the write is refused (`conflict`), so a row cleared, moved or
   * invalidated since it was read is never written back.
   */
  setPeerBinding(
    actor: PlatformActorId,
    tenantId: TenantId,
    callerScopeId: ScopeId,
    vertical: string,
    targetScopeId: ScopeId | null,
    contracts?: readonly string[],
    how?: { readonly keepHeld?: boolean; readonly expectHeld?: boolean; readonly people?: boolean },
  ): Promise<{ changed: boolean; previous: ScopeId | null }>;
  /**
   * App contracts step 5: the live contract bindings pointing at `targetScopeId`
   * (`contractBindingsToIn`), which a provision or reconcile of that scope delivers so its bound
   * markers converge on them. Recorded as an admin read.
   */
  contractBindingsTo(actor: PlatformActorId, tenantId: TenantId, targetScopeId: ScopeId): Promise<ContractBindingTo[]>;
  /**
   * The same for every install of the fleet that holds one, in one read (`contractBindingTargetsIn`):
   * what the provision reconcile compares each install's recorded list with. Recorded as an admin read.
   */
  contractBindingTargets(actor: PlatformActorId): Promise<ContractBindingsOfTarget[]>;
  /**
   * #4795: every tenant's entitlements in one read, for the sweep to tell which installs hold another
   * list than their tenant does. A tenant holding none has no row.
   */
  fleetEntitlements(actor: PlatformActorId): Promise<(EntitlementGrant & { tenantId: TenantId })[]>;

  // -- the home scope (K-64, D-75, #3625; kernel home-scope.ts) --

  /**
   * The home scope of (tenant, app, environment), or null when there is none. Production (the
   * default) answers the app's earliest live install in the tenant: primary, parentless and of type
   * `home`, earliest by when it was provisioned, so a tenant with several installs finds the same one
   * every time. A named environment answers the preview it is a name over, when that is of type
   * `home`. Nothing is stored for it. Recorded as an admin read.
   */
  homeScopeOf(actor: PlatformActorId, tenantId: TenantId, vertical: string, environment?: string): Promise<ScopeId | null>;

  // -- an app's environments (D-83, #3530 step 3; kernel app-environments.ts) --

  /**
   * The app's environments in the tenant: production first, always (the tenant's installs, never
   * stored, so an app that runs today reads as production with no step), then each named one, a
   * name over the tagged, pinned preview of that name. Recorded as an admin read.
   */
  listEnvironments(actor: PlatformActorId, tenantId: TenantId, vertical: string): Promise<AppEnvironment[]>;
  /**
   * Name the app's preview tagged `name` an environment. Refused unless that preview exists, is
   * active and is pinned; `prod` is refused (production is never defined). Idempotent: a name that
   * is already an environment answers `created: false` and writes nothing. Audited.
   */
  defineEnvironment(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
  ): Promise<{ environment: AppEnvironment; created: boolean }>;
  /**
   * Take the name off; the preview stays. `prod` is refused. Audited when a row went. #3530 step 4:
   * refused (`conflict`) while the environment serves from a script of its own and its preview still
   * lives, since the preview's data is on that script: the preview is reaped first.
   */
  removeEnvironment(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
  ): Promise<{ removed: boolean }>;
  /**
   * Record what an environment's own serving script runs (#3530 step 4), after an upload onto it
   * landed: compare-and-set on `expected` (the record the upload diffed from, null for the first
   * serve), refused with `precondition_failed` when the row moved since. `not_found` for a name that
   * is no environment; `conflict` for another script than the one it serves from. Audited.
   *
   * #3638 (D-83): refused (`conflict`, reason `environment_checkpoint`) when `next.versionId` changes
   * the permission digest or the migration digest against the version the environment serves (its own
   * script's, or before its first serve its preview's bound version) and `acknowledge` does not
   * acknowledge that change. Only this argument counts: a promote's acknowledgement, or one given to
   * another environment's serve, never does. The audit row records `acknowledged`, per environment.
   */
  setEnvironmentServing(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
    next: EnvironmentServing,
    expected: EnvironmentServing | null,
    /** The serve lease's claim: when given, the record lands only while that claim still holds it. */
    claim?: string,
    /** #3638: the checkpoints this serve acknowledges, in this environment alone. */
    acknowledge?: EnvironmentServeAcknowledgement,
    /**
     * D-83 with K-65: `supersede` moves a listed app's environment onto a fresh script for a newer
     * major, keeping the script it leaves as an earlier major; `forget` drops earlier majors whose
     * scripts were deleted. Both recorded in the audit row.
     */
    change?: EnvironmentServeChange,
  ): Promise<void>;
  /**
   * Take an environment's serve lease for `leaseMs` (#3530 step 4), so its serves run one at a time:
   * upload, record and bind. False while another live claim holds it; a lapsed one is taken over and
   * `claim`'s own is renewed. `not_found` for a name that is no environment. Not audited: it moves
   * nothing a reader sees, and the serve it guards is.
   */
  claimEnvironmentServe(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
    claim: string,
    leaseMs: number,
  ): Promise<boolean>;
  /** Give an environment's serve lease back, if `claim` still holds it. */
  releaseEnvironmentServe(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
    claim: string,
  ): Promise<void>;
  /**
   * Give a named environment connections of its own, or take that back (#3530 step 6): a choice a
   * person makes per environment. `prod` and a name that is no environment are `not_found`. Audited
   * when it changed; `changed: false` writes nothing. Taking it back moves no connection.
   */
  setEnvironmentEffects(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
    effects: EnvironmentEffects,
  ): Promise<{ changed: boolean; before: EnvironmentEffects }>;
  /**
   * Give a named environment a scrubbed recording to answer its peer calls to `target` from while that
   * app has no environment of its name, or take it away with `null` (D-83, #3530, kernel
   * `setEnvironmentPeerRecordingIn`): a choice a person makes per environment. `prod` and a name that is
   * no environment are `not_found`; a recording that is not scrubbed is `validation_failed`. Audited
   * when it changed, naming the target and never the recording; `changed: false` writes nothing.
   * Answering from it is the router's, and only while its switch is on (`ENVIRONMENT_RECORDED_PEER_CALLS`).
   */
  setEnvironmentPeerRecording(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
    target: string,
    recording: PeerRecording | null,
  ): Promise<{ changed: boolean; had: boolean }>;
  /**
   * Give a named environment a scrubbed recording of the connector `provider`'s calls, or take it away
   * with `null` (D-93 Q3, kernel `setEnvironmentConnectorRecordingIn`): a choice a person makes per
   * environment. `prod` and a name that is no environment are `not_found`; a recording that is not
   * scrubbed, or is over its limit, is `validation_failed`. Audited when it changed, naming the provider
   * and never the recording; `changed: false` writes nothing.
   */
  setEnvironmentConnectorRecording(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
    provider: string,
    recording: ConnectorRecording | null,
  ): Promise<{ changed: boolean; had: boolean }>;
  /**
   * Pair a named environment's peer calls to `target` with `target`'s environment `pair`, whatever its
   * name, or pair them by name again with `null` (D-83, #3530, kernel `setEnvironmentPeerPairIn`): a
   * choice a person makes per environment. `prod` and a name that is no environment are `not_found`;
   * `prod` as the pair is `validation_failed`, since nothing but production calls production. Audited when
   * it changed; `changed: false` writes nothing. Every peer resolution applies it at once.
   */
  setEnvironmentPeerPair(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
    target: string,
    pair: string | null,
  ): Promise<{ changed: boolean; before: string | null }>;
  /**
   * Give a named environment its own value for the setting `key`, or take it away with `null` (D-83,
   * #3530, kernel `setEnvironmentSettingIn`): a choice a person makes per environment. `prod` and a name
   * that is no environment are `not_found`. Whether the app declares `key`, as neither a secret nor a model
   * choice, is the caller's to judge first. Audited (never the value) when it changed; `changed: false`
   * writes nothing. Delivering it to the environment's scope is the caller's too. A value set replaces a
   * secret of the same key, and `null` takes away either kind (`hadSecret` says it was one).
   */
  setEnvironmentSetting(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
    key: string,
    value: string | null,
  ): Promise<EnvironmentSettingWrite>;
  /**
   * Give a named environment its own value for the SECRET setting `key` (D-83, #3530, kernel
   * `setEnvironmentSecretIn`): sealed by the host's `SecretBox` before it reaches the directory, and never
   * read back but by `openEnvironmentSecrets`. A host with no seal key refuses (`unavailable`) and stores
   * nothing. Otherwise judged, audited (as `setEnvironmentSetting`, with `secret: true`) and delivered as
   * `setEnvironmentSetting` is. Replaces a plain value of the same key. Always `changed`.
   */
  setEnvironmentSecret(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
    key: string,
    value: string,
  ): Promise<EnvironmentSettingWrite>;
  /**
   * The plaintext of the secrets `keys` names that the environment holds, to deliver into its own scope
   * and for nothing else: no route may answer it. One that does not open under this host's key fails the
   * read, naming the key (`unavailable`).
   */
  openEnvironmentSecrets(
    actor: PlatformActorId,
    input: { tenantId: TenantId; vertical: string; name: string },
    keys: readonly string[],
  ): Promise<Record<string, string>>;
  /**
   * Which connections the scope's outside effects may go through (#3530 step 6, kernel
   * `connectionReachIn`): `all` for an install, `own` for the scope of a named environment given
   * connections of its own, `none` for everything else, a scope not on record or of another tenant
   * included. The rule every connection door asks. Not recorded as an access: it is the door's own
   * read, as `getScopeRecord` is.
   */
  connectionReach(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<ConnectionReach>;

  // -- tenant registry (control-plane.md §4.1) -------------------------------

  /**
   * Persist a tenant. Idempotent on the id — re-creating an existing tenant is a
   * no-op, not an error (control-plane.md §4.1). `status` starts `active` and
   * `createdAt` is stamped host-side. This is what replaces "a tenant is a ULID
   * nobody used before" with a real record.
   */
  createTenant(actor: PlatformActorId, input: CreateTenantInput): Promise<void>;
  /**
   * Transition a tenant's status. `suspended` fails `getScope` closed for every
   * scope under the tenant (K-3's path) — the containment lever for non-payment
   * or an incident, reversible without deleting anything. `deleting` (§4.8) does
   * the same read-closed containment but marks the tenant for reap: entering it
   * stamps `deletingAt`, leaving it (an un-delete back to `active`) clears it, so
   * the grace-window sweep can age the tenant off that timestamp. `reaped` is
   * terminal and NOT reachable here — it is only ever reached via `reapTenant`.
   */
  setTenantStatus(
    actor: PlatformActorId,
    tenantId: TenantId,
    status: TenantStatus,
  ): Promise<void>;
  /**
   * Rename a tenant's DISPLAY name. Never the slug: registry ids
   * (`<tenantSlug>/<name>`) and pinned workspaces are keyed on it, so the slug is
   * immutable here by omission — renaming display must not orphan a vertical.
   */
  setTenantName(actor: PlatformActorId, tenantId: TenantId, name: string): Promise<void>;
  /**
   * D-88's serving ceiling (amended 2026-12-09): hold a paying team's apps from serving until
   * `until`, or release them (`until` null). `tenantId` may be any tenant: the hold is the PAYER's
   * (`payerOf`, the root of its provisioning chain), and one statement writes it onto every tenant
   * that payer pays for (`payerSql`), the payer included, so each tenant's route reads only its own
   * row (K-68: a tenant's directory object holds no other tenant). Releasing through a managed
   * tenant therefore releases the whole team. A tenant provisioned later copies its provisioner's
   * hold at creation, which under this write is the payer's. `until` is when the hold lapses on its
   * own (the next UTC month's first instant): the router serves again from then without a write.
   * Audited as one admin row naming the payer, with the hold before and after.
   *
   * Optional: an adapter built before the ceiling still satisfies `HostAdmin`, and a host without it
   * holds nobody. Unknown tenant: `not_found`.
   */
  setServingHold?(actor: PlatformActorId, tenantId: TenantId, until: string | null): Promise<{ payer: TenantId; tenants: TenantId[] }>;
  /** The serving hold on a tenant's own row (`setServingHold`): when it lapses, or null for none. Unknown tenant: null. */
  servingHoldOf?(actor: PlatformActorId, tenantId: TenantId): Promise<string | null>;
  /**
   * D-88's serving ceiling check, its throttle: claim the check for the PAYER of `tenantId` at `at`,
   * unless it last ran after `notBefore`. One statement, so two writers of one team's usage in the
   * same window run one check between them. Answers the payer, the notice its owners were last sent
   * (`recordServingNotice`) and its hold, or null when the claim lost (checked too recently).
   * Optional, as `setServingHold`. Unknown tenant: `not_found`.
   */
  claimServingCheck?(actor: PlatformActorId, tenantId: TenantId, at: string, notBefore: string): Promise<ServingCheckClaim | null>;
  /**
   * D-88's serving ceiling: the payers of `tenantIds`, each once, that a check is due for (none since
   * `notBefore`), the longest unchecked first and one never checked before any other. A walk that stops
   * early therefore starts the next one where it stopped, since each claim moves its payer to the back.
   * Reads only. An id no tenant has is left out. Optional, as `setServingHold`.
   */
  servingPayersDue?(actor: PlatformActorId, tenantIds: readonly TenantId[], notBefore: string): Promise<TenantId[]>;
  /**
   * `servingPayersDue` with who pays for each: one pair per tenant of `tenantIds` whose payer a check is due
   * for, in the payer order `servingPayersDue` answers (the longest unchecked first, one never checked before
   * any other), so a caller can weigh each payer by its tenants' cost. Reads only, the same rows. An id no
   * tenant has is left out. Optional: a caller without it walks `servingPayersDue`'s order.
   */
  servingPayersDueOf?(actor: PlatformActorId, tenantIds: readonly TenantId[], notBefore: string): Promise<{ tenantId: TenantId; payer: TenantId }[]>;
  /**
   * D-88's serving ceiling: record the notice a payer's owners are sent (`'YYYY-MM:warn'`,
   * `'YYYY-MM:stop'`), answering whether it changed. The caller sends only on true, so each notice
   * goes once a month however many checks see it. Not audited: the hold it accompanies is.
   */
  recordServingNotice?(actor: PlatformActorId, payer: TenantId, notice: string): Promise<boolean>;
  /**
   * D-88's hard cap at the free allowance (2026-12-21): pause a team's background work until
   * `until`, or lift the pause (`until` null). Written as `setServingHold` writes the hold: onto every
   * tenant the PAYER of `tenantId` pays for, in one statement, so each reader reads only its own
   * tenant's row (K-68); a tenant provisioned later copies its provisioner's pause. A paused tenant's
   * connector sweeps, scheduled runs and inbound mail delivery wait (each reader skips the work and
   * leaves it due); its apps keep serving and nothing is deleted. Audited as one admin row naming the
   * payer, with the pause before and after. Optional: a host without it pauses nobody. Unknown
   * tenant: `not_found`.
   */
  setBackgroundPause?(actor: PlatformActorId, tenantId: TenantId, until: string | null): Promise<{ payer: TenantId; tenants: TenantId[] }>;
  /**
   * D-91's answer 4: set the tenant's own egress policy for the app registered as `vertical`, or take it
   * away (null, or a policy that narrows nothing). It narrows the hosts the app's version declares and
   * never widens them. Audited with the policy before and after; a write that changes nothing writes no row.
   * Judged and written in one transaction on the tenant's own row. Optional: a host without it stores
   * none. Unknown tenant, or an app that is not registered: `not_found`; stored policies that cannot be
   * read, or a reaped tenant: `conflict`.
   */
  setEgressPolicy?(actor: PlatformActorId, tenantId: TenantId, vertical: string, policy: EgressTenantPolicy | null): Promise<{ changed: boolean; before: EgressPolicyAnswer }>;
  /** The tenant's own egress policy for the app, null for none, `'unreadable'` when what is stored is not one. Unknown tenant: null. */
  egressPolicyOf?(actor: PlatformActorId, tenantId: TenantId, vertical: string): Promise<EgressPolicyAnswer>;
  /** The background pause on a tenant's own row (`setBackgroundPause`): when it lapses, or null for none. Unknown tenant: null. */
  backgroundPauseOf?(actor: PlatformActorId, tenantId: TenantId): Promise<string | null>;
  /**
   * What a tenant's background work waits for (D-88, #4280): the later of its background pause and its
   * serving hold, both on its own row and read together (K-69), or null for neither. The readers that
   * skip background work ask this (`backgroundPauseReader`); `backgroundPauseOf` stays the pause alone,
   * which the allowance route shows. Optional: a host without it is read through `backgroundPauseOf`.
   * Unknown tenant: null.
   */
  backgroundHoldOf?(actor: PlatformActorId, tenantId: TenantId): Promise<string | null>;
  /**
   * A tenant's status on its own row, or null for an unknown tenant. Unaudited, like `backgroundHoldOf`:
   * a machine read the connector sweep makes for each team it sweeps, which an access row a run would
   * only repeat. Optional: a host without it has every team's connections swept, as before.
   */
  tenantStatusOf?(actor: PlatformActorId, tenantId: TenantId): Promise<TenantStatus | null>;
  /**
   * deleting → reaped. The terminal tenant reap (control-plane.md §4.8), the
   * tenant-level analogue of `reapScope`: clear the tenant's PII/config directory
   * rows (identities + identity pools, membership tuples, roles, entitlements,
   * orgs) and flip the `tenants` row to `reaped`, KEEPING that row as a tombstone
   * (burned slug + audit history) and `_substrat_admin_log` whole (the compliance
   * witness — never swept). It also destroys the tenant's admin archive key and keeps its
   * tombstone (K-70: the archive lives as long as the tenant). Irreversible: the PII is gone, so `reaped` never
   * returns to `active`, and only a `deleting` tenant may be reaped (an illegal
   * source status fails closed).
   *
   * DIRECTORY-SIDE ONLY, deliberately: the tenant's scopes hold the domain bytes,
   * and wiping those runs ABOVE the kernel (a hosted scope's DO is CP-less, reached
   * via the vertical's `deleteScope`). The caller — the reap route and the
   * grace-window sweep — reaps every scope first (archive-if-needed → `reapScope`),
   * then calls this to clear the directory. Idempotent: re-running after a partial
   * failure converges (the DELETEs and the status flip are all set-to-empty).
   */
  reapTenant(actor: PlatformActorId, tenantId: TenantId, opts?: { deletingBy?: string }): Promise<void>;
  /**
   * The tenant registry — the directory's inventory (control-plane.md §4.5 console
   * item 1). Ordered by tenant id (ULID = chronological); the cursor is a tenant id.
   * `provisionedByTenant` narrows it to the tenants one manager provisioned (D-80), read
   * the same way on every host.
   */
  listTenants(actor: PlatformActorId, filter?: TenantFilter): Promise<Tenant[]>;
  getTenant(actor: PlatformActorId, tenantId: TenantId): Promise<Tenant | undefined>;

  // -- the scope directory, read side (control-plane.md §3.2/§4.5) -----------
  // §3.2 calls the directory "the ONLY complete inventory of tenants and scopes,
  // and the input to reconciliation, migration sweeps, billing, and ops". Every
  // one of those needs to ENUMERATE, and until now nothing could: the write side
  // was complete and the read side did not exist. These two methods are that
  // sentence becoming true.
  //
  // Every read below takes an ACTOR, and records into the staff access log
  // (K-24). That is the point of the parameter: a read the log cannot attribute
  // is unrepresentable, which is the same property the write side has had since
  // K-20. Machine paths — `resolveIdentity`, called by the auth adapter before
  // there IS an actor — deliberately take none and are not logged.
  //
  // The separate log is why: conflating reads with §4.4's mutation trail would
  // make that trail's "every row is an effect" property false, and would force
  // one retention policy onto two things that need different ones.

  /** The scope inventory. Ordered by scope_id (ULID = chronological); cursor = scope id. */
  listScopes(actor: PlatformActorId, filter?: ScopeFilter): Promise<Scope[]>;
  /**
   * K-68 step 3f: a mark of one app's installs as the host's install index holds them, which changes whenever
   * an install lands there or starts being added. A walk over the app's installs in pages that must not miss
   * one reads it before its first page and after its last, and refuses if the two differ: an install that
   * started and landed between two pages, before the cursor, is in no page. Null where no index answers the
   * app's installs (the copy, or a host that reads every row in one place), so the walk needs no mark.
   */
  appInstallsMark?(actor: PlatformActorId, vertical: string): Promise<string | null>;
  /**
   * K-68 step 3f, part B3: every tenant's scopes, read from the apps' install indexes rather than from
   * the directory's copy, one page in `listScopes`' order and cursor. A host with no install indexes has
   * none; one whose index reads are off, or whose index read failed, answers null, and the caller reads
   * `listScopes`. A scope with no app is in no index, and is not in this list.
   */
  listFleetScopes?(actor: PlatformActorId, filter: FleetScopeFilter): Promise<FleetScopePage | null>;
  /**
   * `listScopes` for a fleet-wide pass: the same rows in the same order, except that a row which
   * does not read as a `Scope` is named in `unreadable` instead of failing the whole list. A
   * healthy directory answers exactly what `listScopes` does, with `unreadable` empty.
   *
   * `listScopes` stays strict: a console or a route showing the directory should fail loudly on
   * a row it cannot read. A pass over every scope (`runPlatformSweep`) should step over that one
   * row and say so, which is what this read is for. Optional, so a host that predates it is read
   * through `listScopes`.
   */
  listScopesReadable?(actor: PlatformActorId, filter?: ScopeFilter): Promise<ScopeListing>;
  /**
   * The tenant-store ledger (#301): every platform-minted per-tenant store, optionally
   * narrowed by tenant and/or vertical. The deploy path reads `{ vertical }` to derive
   * the D1 bindings that must ride every serving-script upload (a re-deploy must never
   * drop a tenant's store binding); the console reads it as inventory.
   */
  listTenantStores(
    actor: PlatformActorId,
    filter?: { tenantId?: TenantId; vertical?: string },
  ): Promise<TenantStoreRecord[]>;
  /**
   * The blob-store ledger (#473) — the per-tenant-bucket twin of `listTenantStores`,
   * with the same two consumers: the deploy path derives the `r2_bucket` bindings that
   * must ride every serving-script upload, and the console reads it as inventory.
   */
  listBlobStores(
    actor: PlatformActorId,
    filter?: { tenantId?: TenantId; vertical?: string },
  ): Promise<BlobStoreRecord[]>;
  /**
   * Record that a store driver's release bytes are stored, keyed by their sha256 (D-63, #2300).
   * Insert-only: the same sha256 again answers the row as it stands, and from another source
   * commit is refused (`conflict`). Audited `uploadStoreDriverRelease` when it writes.
   */
  recordStoreDriverRelease(
    actor: PlatformActorId,
    input: { driver: string; sha256: string; sourceCommit: string },
  ): Promise<StoreDriverReleaseRecord>;
  /** One stored release, or undefined. */
  getStoreDriverRelease(actor: PlatformActorId, driver: string, sha256: string): Promise<StoreDriverReleaseRecord | undefined>;
  /** Every approval of a driver, including revoked history. Staff access-logged. */
  storeDriverApprovals(actor: PlatformActorId, driver: string): Promise<StoreDriverApprovalRecord[]>;
  /** One live approval; the release a script leaves can instead use the full history. */
  liveStoreDriverApproval(actor: PlatformActorId, driver: string, sha256: string): Promise<StoreDriverApprovalRecord | undefined>;
  /** One durable staff approval of uploaded bytes, atomically audited. */
  approveStoreDriverRelease(actor: PlatformActorId, input: {
    driver: string; sha256: string; reason: string;
    sourceReferences: StoreDriverApprovalRecord['sourceReferences'];
    isolationReview: StoreDriverApprovalRecord['isolationReview'];
    /** #3175: the foundation version the release brings; left out by a driver with none. */
    schema: number; foundation?: number; className: string; operations: readonly string[];
  }): Promise<StoreDriverApprovalRecord>;
  /** One paged revoke's cursor, or undefined before it starts. */
  storeDriverRevokeWalk(actor: PlatformActorId, approvalId: string): Promise<StoreDriverRevokeWalkRecord | undefined>;
  /** Persist a cursor only under the driver's exclusive hold. */
  recordStoreDriverRevokeWalk(actor: PlatformActorId, input: {
    approvalId: string; driver: string; holder: string; cursor: string | null; reason: string; rolloutSeq: number;
  }): Promise<StoreDriverRevokeWalkRecord>;
  /** Write one-time revoke fields and remove the cursor under the hold, atomically audited. */
  revokeStoreDriverRelease(actor: PlatformActorId, input: {
    approvalId: string; driver: string; sha256: string; holder: string; reason: string; emergency: boolean;
  }): Promise<StoreDriverApprovalRecord>;
  /**
   * A driver's current good release, every rollout of it, oldest first, and where a rollback goes.
   * A `rolling` row whose holder holds the driver no longer reads as `diverged`.
   */
  storeDriverState(actor: PlatformActorId, driver: string): Promise<StoreDriverState>;
  /**
   * Every vertical any version of which declared a store of `driver`, with those bindings: the
   * scripts a rollout reaches, and in `unreadable` every vertical that cannot say (a manifest that
   * does not parse, or versions from before the record that moved a binding to another driver): the caller that
   * must reach every script refuses while it is not empty.
   */
  storeDriverDeclarations(actor: PlatformActorId, driver: string): Promise<{ verticals: { vertical: string; stores: VerticalScopeStore[] }[]; unreadable: string[] }>;
  /**
   * What the next request of a rollout of `sha256` (or a rollback to it) walks (#2312): the first
   * `limit` verticals, in (vertical, binding) order, holding a declaration of the driver the attempt
   * it would continue has not walked yet; `pending` counts them all and `walked` the verticals that
   * attempt walked. A request that continues no attempt (the rows before it are not `paused` at the
   * same release and action) walks every declaration. `unreadable` as `storeDriverDeclarations`.
   */
  storeDriverRolloutPending(
    actor: PlatformActorId,
    input: { driver: string; sha256: string; action: StoreDriverRolloutAction; limit: number },
  ): Promise<{ verticals: StoreDriverRolloutTarget[]; pending: number; walked: number; unreadable: string[] }>;
  /**
   * What the attempt of the rollout at `seq` walked in its earlier requests, in (vertical, binding)
   * order, at most `limit` (#2312): what a failure part way returns besides its own request's.
   */
  storeDriverRolloutWalked(
    actor: PlatformActorId,
    input: { driver: string; seq: number; limit: number },
  ): Promise<{ verticals: StoreDriverRolloutTarget[]; walked: number }>;
  /**
   * Take or renew a lease on a driver (#2300): `exclusive` for a rollout or rollback, `shared` for
   * a push or serve rebuilding a script. False when a live hold of another holder excludes it.
   * `renew` extends only a hold the holder still holds (a lapsed one answers false, never a fresh
   * hold), and `rolloutSeq` also needs that rollout to be `rolling` still.
   */
  holdStoreDriver(
    actor: PlatformActorId,
    input: { driver: string; holder: string; mode: StoreDriverHoldMode; ttlMs: number; renew?: boolean; rolloutSeq?: number },
  ): Promise<boolean>;
  releaseStoreDriverHold(actor: PlatformActorId, input: { driver: string; holder: string }): Promise<void>;
  /**
   * D-70, option 1: the store-script retention's record of when it first found a (driver, app) store
   * script with nothing holding it (`store_script_quiet`), or null. A read only.
   */
  storeScriptQuiet(actor: PlatformActorId, input: { scriptName: string }): Promise<StoreScriptQuietRecord | null>;
  /**
   * Record that the retention found the script with nothing holding it, unless an earlier pass did, and
   * answer the record as it stands: the first date stands. Taken under the driver's exclusive hold.
   */
  noteStoreScriptQuiet(actor: PlatformActorId, input: { scriptName: string; driver: string; vertical: string }): Promise<StoreScriptQuietRecord>;
  /**
   * Start the retention's clock again for a script: every push and serve of the app does, under the
   * driver's shared hold, and a pass that found something holding it. With `vertical`, for every
   * store script of the app: a scope of it coming or going does, under the app hold
   * (`withStoreAppHold`). Removing no row is not an error.
   */
  clearStoreScriptQuiet(actor: PlatformActorId, input: { scriptName: string } | { vertical: string }): Promise<void>;
  /**
   * The retention deleted the script: its quiet record goes, and the delete is audited
   * (`deleteStoreScript`, before: the record; after: the script, its driver and its app).
   */
  recordStoreScriptDeleted(actor: PlatformActorId, input: { scriptName: string; driver: string; vertical: string; quietSince: string }): Promise<void>;
  /**
   * Begin a rollout (or a rollback) of a stored release, as the driver's exclusive holder; refused
   * (`conflict`) otherwise. A rollback must name `storeDriverState`'s `rollbackTarget`. Audited
   * under `rollOutStoreDriver` / `rollBackStoreDriver`. `registrationDigest`, the digest of the
   * driver's registration the control plane moving it holds, is written on the audit row beside the
   * record and nowhere else: the first-rollout gate re-arms when it changes (approval RFC §5 step 5).
   */
  beginStoreDriverRollout(
    actor: PlatformActorId,
    input: { driver: string; sha256: string; action: StoreDriverRolloutAction; holder: string; registrationDigest?: string },
  ): Promise<StoreDriverRolloutRecord>;
  /**
   * End a rollout as its exclusive holder; a `good` end makes its release current. Audited as its
   * begin, `registrationDigest` included. A `paused` end records `walked`, what its request walked, in the attempt's ledger, in
   * the same transaction (#2312); any other end drops the ledger, and `walked` with it is refused.
   */
  finishStoreDriverRollout(
    actor: PlatformActorId,
    input: {
      driver: string;
      seq: number;
      holder: string;
      state: Exclude<StoreDriverRolloutState, 'rolling'>;
      detail: string | null;
      walked?: readonly StoreDriverRolloutTarget[];
      registrationDigest?: string;
    },
  ): Promise<StoreDriverRolloutRecord>;
  /** The platform's rebuild of every script of a driver (#2309), or undefined before its first. */
  storeDriverRebuild(actor: PlatformActorId, driver: string): Promise<StoreDriverRebuildRecord | undefined>;
  /**
   * Take the lease on a driver's fleet rebuild towards `fingerprint` (#2309): the rebuild as it
   * stands, started over when it was towards another fingerprint (or, with `restart`, when it is
   * done; with `attestedBy`, always, carrying that attestation), or null while another holder's
   * lease is live.
   */
  claimStoreDriverRebuild(
    actor: PlatformActorId,
    input: { driver: string; fingerprint: string; holder: string; ttlMs: number; restart?: boolean; attestedBy?: string },
  ): Promise<StoreDriverRebuildRecord | null>;
  /**
   * Record the lease holder's progress and renew its lease (or drop it with `release`); refused
   * (`conflict`) once another pass claimed the row or it was restarted at another fingerprint.
   */
  advanceStoreDriverRebuild(
    actor: PlatformActorId,
    input: {
      driver: string;
      fingerprint: string;
      holder: string;
      cursor: string | null;
      failures: readonly StoreDriverRebuildFailure[];
      done: boolean;
      /** With `done`: the walk proved every script current. */
      verified?: boolean;
      ttlMs: number;
      release?: boolean;
    },
  ): Promise<StoreDriverRebuildRecord>;
  /**
   * Audit a staff-run pass of a driver's fleet rebuild (#2309) as `rebuildStoreDriver`: the driver,
   * how the pass ended and what it walked, and `deployFinished` when the person attested that no
   * control-plane deploy was rolling out, with `registrationDigest`, the digest of the driver's
   * registration the attesting control plane held, which the first-rollout gate matches (approval
   * RFC §5 step 5). The scheduled pass writes no admin row; its failures are ops-failure rows.
   */
  recordStoreDriverRebuildRun(
    actor: PlatformActorId,
    entry: { driver: string; outcome: string; walked: readonly string[]; uploaded: readonly string[]; error?: string; deployFinished?: true; registrationDigest?: string },
  ): Promise<void>;
  /**
   * K-70: the newest attestation that the deploy registering `driver` under `registrationDigest` has
   * finished (`StoreDriverAttestationRecord`), or null. Read from its own record, caught up from the
   * `rebuildStoreDriver` row in the unit that writes it, never from the admin log, which may keep only a
   * window: what the first-rollout gate counts. Access-logged (K-24).
   */
  storeDriverAttestation?(actor: PlatformActorId, driver: string, registrationDigest: string): Promise<StoreDriverAttestationRecord | null>;
  /**
   * K-70: the admin row rollout `seq` of `driver` ended good on, and the registration digest it was
   * moved under (`StoreDriverGoodRolloutRecord`), or null. Its own record, as above: what the gate judges
   * the next rollout's basis against. Access-logged (K-24).
   */
  storeDriverGoodRollout?(actor: PlatformActorId, driver: string, seq: number): Promise<StoreDriverGoodRolloutRecord | null>;
  /**
   * One scope's directory record. Cross-checks the (tenantId, scopeId) pair and
   * returns undefined on a mismatch rather than another tenant's scope (K-3) —
   * the same fail-closed rule `ScopeHost.getScope` applies when minting a stub.
   *
   * Distinct from `ScopeHost.getScope`, which mints a capability stub for a
   * principal and grants no read of the record. This returns the record and
   * grants no execution.
   */
  getScopeRecord(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<Scope | undefined>;

  /**
   * #5537: a status revision for each named scope of `tenantId`. It moves with every status change, so
   * one that left a status and came back reads differently, also across a directory restore. Compare a scope's string with an earlier one
   * from the same host for equality, nothing else. A scope with none recorded, unknown, or another
   * tenant's is absent.
   */
  scopeLifecycleRevisions(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeIds: readonly ScopeId[],
  ): Promise<Partial<Record<ScopeId, string>>>;

  // -- scope data introspection (kernel-design §5.4's admin-query RPC) --------
  // A read-only window into a scope's OWN database — the console/dashboard "Data"
  // view. §5.4 named this seam ("a grant is a tuple in the scope's own database and
  // needs an admin-query RPC"); these two methods are it, deliberately narrow.
  //
  // Read-only and table-shaped ON PURPOSE. There is no user-supplied SQL: the caller
  // picks a table from the live schema and a bounded page. So there is no write path
  // to forge the spine (module rules §"never write _substrat_*") and no injection
  // surface — the table name is validated against `listScopeTables`, never
  // interpolated blind. Reads of the `_substrat_*` spine are allowed (projections
  // already read it); they are flagged `system` so the UI can set them apart.
  //
  // Both take an ACTOR and record to the K-24 access log, like every directory read,
  // and both cross-check (tenantId, scopeId) and FAIL CLOSED on a mismatch (K-3) —
  // a confused-deputy scope id resolves to nothing, never another tenant's database.

  /** Every table in the scope's database, with row counts; system tables flagged. */
  listScopeTables(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ScopeTable[]>;
  /**
   * A bounded page of rows from one table of the scope's database. The table name is
   * validated against the live schema (an unknown one throws, never a blind query);
   * `limit` is clamped to the contract ceiling and `offset` pages. Rows are positional
   * arrays aligned to `columns`.
   */
  readScopeTable(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: ReadScopeTableInput,
  ): Promise<ScopeTablePage>;

  /**
   * The events this scope has not yet shipped to Tier 2 (#1334), oldest first —
   * `drained_at IS NULL`, the column the spine has carried since the outbox
   * shipped and nothing has ever written.
   *
   * Read and mark are SEPARATE verbs, deliberately. Marking before shipping loses
   * events when the sink fails; shipping before marking can repeat them, and a
   * repeat is harmless — the lake is keyed by event id and every consumer in this
   * platform is already required-idempotent. At-least-once is the only one of the
   * two that cannot silently lose exact history, which is the point of the tier.
   *
   * A row that does not decode is SKIPPED (#1636): never returned, so no sink receives an
   * event built from stand-ins, and never stamped, so the stamp stays exact. The read steps
   * past it so the rows behind it still ship, and says what it stepped over in the answer's
   * optional `skipped` — absent on a clean read, so every caller that reads an array reads
   * the one it always did. See `readUndrainedOutbox` for the bound, and for the cost.
   *
   * `offset` (#4479) starts the read that many undrained rows in, so a drain whose whole batch the
   * lake refused can read the batch behind it. The answer's `offset` echoes it when the host took it.
   */
  readUndrainedEvents(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    limit?: number,
    options?: { offset?: number },
  ): Promise<UndrainedEvents>;

  /**
   * Stamp `drained_at` on events the sink accepted (#1334). Idempotent: marking a
   * row already marked changes nothing, so a retry after a partial ship is safe.
   *
   * Returns how many rows this call actually stamped — which is what makes the
   * idempotence observable, and what the `drainEvents` admin receipt is written
   * from. A pass that re-marks a batch it already shipped changes 0 and records
   * nothing, so the log never grows a row claiming an egress that never happened.
   */
  markEventsDrained(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    eventIds: readonly string[],
  ): Promise<number>;

  /**
   * One prune pass (#1334; the rule is `pruneDrainedOutbox`'s): delete up to `input.limit`
   * outbox rows drained before `input.drainedBefore` that nothing in the scope still needs, with
   * their delivery rows, and raise the floor a scope walk refuses to resume below. A pass starts
   * a new lap only when `due` (default true); one that a cap stopped continues regardless.
   * A future `drainedBefore` is refused. Returns how many rows went, or
   * `null` when the deployment holding the scope predates the verb and pruned nothing.
   *
   * Admin-logged when it removes anything: deleting a tenant's events is a mutation, even of
   * rows the lake already holds. Optional, like every retention verb the sweep feature-detects.
   */
  pruneDrainedEvents?(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: PruneDrainedEventsInput,
  ): Promise<number | null>;

  /**
   * The PRODUCER half of a cross-vertical edge (#1705): the events of the types `input.wants`
   * after `input.after` that this scope releases to `input.consumer`, oldest first.
   *
   * Everything that decides what leaves is decided HERE, by the code running this scope,
   * never by the caller:
   *
   * - a type this scope's modules do not `export` is not read at all. It is reported in
   *   `unexported`, and asking for it releases nothing;
   * - the consumer's principal (`vertical:<consumer>`) must hold every read key the request
   *   touches, AT this scope. If one is missing the edge is `paused`: nothing is walked, and
   *   `next` stays `after`, so the backlog waits in this outbox and nothing is lost to the
   *   gap. That is #1666's rule ("restore is the lever") applied to a kill switch on the peer;
   * - a row classified other than `none`, at another version than the one wanted, past the hop
   *   cap, or undecodable is WITHHELD. It is named without its payload, and the watermark steps
   *   past it, because each of those facts is permanent.
   *
   * Reads the COMMITTED outbox (#1624). An in-flight operation's event must not reach another
   * vertical before it exists. Access-logged like `readUndrainedEvents`: a platform read of
   * domain data on its way out of the scope.
   */
  readExportedEvents(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: ExportReadInput,
  ): Promise<ExportedBatch>;

  /**
   * The CONSUMER half's first question (#1705): what this scope's running code imports, and
   * how far it has read each producer. Both come from the scope rather than the registry,
   * because the version serving it is the one whose handlers will run.
   */
  importState(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<ImportState>;

  /**
   * The replay lever (#1705 PR 3): move this CONSUMER scope's watermark on the edge from
   * `move.from`. Replay re-delivers from a point, and skip passes events over. The semantics,
   * the refusals and why a bare rewind would replay nothing are in `moveImportCursor`
   * (vertical-events.ts). The acknowledgement literal is part of the input, because a replay
   * runs each importing handler again, and anything those handlers send or call outside the app
   * happens again (`REPLAY_EFFECT`).
   *
   * The producer is resolved HERE, from the directory, in this scope's tenant, by the sweep's
   * own rule (`importCursorSourceOf`). The caller names a vertical, never a scope. The consumer
   * must itself be its vertical's home scope in the tenant, since a fork, a preview or a second
   * install is no end of an edge. Audited as an admin write, with an intent row before the move and its outcome after,
   * both carrying the act's `replayId`.
   *
   * Takes effect on the next pass: a sweep or a kick reads from the new watermark. A pass already
   * in flight is refused by the batch's compare-and-set (`stale`), so it cannot undo the move.
   */
  moveImportCursor(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    move: ImportCursorMove,
  ): Promise<ImportCursorMoved>;

  /**
   * Clear `drained_at` on events stamped BEFORE `drainedBefore`, so the drain ships them
   * again (#1334). Returns how many rows it reopened.
   *
   * Why it exists: the outbox is the source of truth and the lake is derived from it, but
   * the stamp is one-way. Once a lake table is dropped — to change its schema, which a
   * Pipelines stream cannot do in place — every stamped row is history the drain will
   * never offer again, and the new table starts with a silent hole behind it. This is the
   * rebuild: nothing about the rows changes except that they are eligible to leave again.
   * It works only while the outbox still holds them: for `OUTBOX_RETENTION_DAYS` after the
   * stamp, after which the drain phase prunes them (#1334). A rebuild reaches back that far.
   *
   * `drainedBefore` is REQUIRED, and it is the whole safety property. Clearing every stamp
   * would also reopen rows shipped AFTER the table was rebuilt, putting them in the new
   * table twice. The caller names the instant the lost window ended — the moment the old
   * table stopped receiving — and only rows stamped before it are reopened. Strictly
   * before: a row stamped at exactly that instant went to the new table.
   *
   * A re-ship is a second egress of domain payloads, so it is audited on K-24's rule like
   * the stamp it undoes — in two halves. The INTENT row goes down before anything is
   * reopened, because the mutation and the row are separate writes and a failure between
   * them would otherwise leave a reopen no receipt could be written for: the retry finds
   * the stamps already clear, returns 0, and records nothing. The OUTCOME row follows only
   * when something moved, so a re-run over an exhausted window claims nothing.
   *
   * **Returns the count reopened by THIS call, which is bounded** (`REDRAIN_BATCH`), so the
   * protocol is a loop: call until it returns 0. Even within retention, "every stamped
   * row before an instant" can be months of a busy scope's events, and on the
   * Durable-Object host that is one request against a fixed budget — unbounded, the scope
   * that most needs reopening is the one that could never finish, on every retry. A caller
   * that asks once reopens a prefix of the window, and must not report it as the whole.
   *
   * A cutoff in the FUTURE is refused here, at the boundary, not only by the control-plane
   * route: this is a public verb and in-process callers never pass that door.
   *
   * `countOnly` (#1545) answers the same question read-only: how many rows the window holds,
   * with nothing reopened and no receipt written — a count egresses nothing, so there is no
   * second egress for K-24 to record, and an intent row for a mutation that never happens is
   * a claim about the tenant's data that is not true. It is UNBOUNDED, unlike the reopen:
   * an aggregate materialises no rows, so it answers for the whole window in one call rather
   * than a batch of it. Absent, the verb reopens exactly as it always has.
   */
  redrainEvents(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: { drainedBefore: string; countOnly?: boolean },
  ): Promise<number>;

  /**
   * Facet a CO-LOCATED scope's outbox (#1239) — narrow, group, count. For a
   * dispatch vertical the route reads it through the vertical's own
   * `/internal/facets`; this is the co-located fallback, like `entityHistory`.
   *
   * The erased-payload rule lives in `facetEvents`, not here: a shredded event
   * yields the same NULL a missing field does, and folding the two would report
   * redacted history as "no value". The helper counts them apart.
   */
  facetEvents(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: EventFacetInput,
  ): Promise<EventFacetResult>;

  /**
   * One record's event history (#1235) on a CO-LOCATED scope — `readHistory`'s
   * answer, hoisted to the platform so a screen can render one entity's story:
   * payloads, the K-34 authorization chain, the K-42 impersonation stamp, the PII
   * class, the emitting operation and the version it ran as. For a dispatch
   * vertical the route reads it through the vertical's `/internal/history`
   * instead; this is the co-located fallback, exactly like `readScopeTable`.
   *
   * The nulls are facts, and the helper's contract keeps them distinct — an
   * erased payload, an unrecorded authorization, nobody impersonating. A caller
   * that flattens them to "missing" throws away the point of the read.
   */
  entityHistory(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: EntityHistoryInput,
  ): Promise<Page<HistoryEntry>>;

  /**
   * One event's causal chain, walked backwards (#1237) — the answer to "this record
   * exists; what started that?"
   *
   * Returns the chain newest-first plus a `terminal` saying why it ends, and the five
   * reasons must not be flattened. `operation` is a COMPLETE chain (an operation
   * emitted the first event); `unrecorded` is a truncated one (something emitted it
   * before #1237 recorded causes) and reading it as complete would present a fragment
   * as the whole story. `depth` and `missing` are the two ways the walk gave up, and
   * `cycle` is the spine contradicting itself — an integrity failure, never a long chain.
   *
   * Same posture as `entityHistory`: this decodes payloads, so the caller's permission
   * check comes first, and the read is logged against the actor.
   */
  eventCause(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: EventCauseInput,
  ): Promise<CauseChain>;

  /**
   * One event expanded FORWARD (#1237) — what it set off: the consumers it reached,
   * and the events they emitted in turn.
   *
   * The mirror of `eventCause`, and the honest form of "expand this invocation": it is
   * a tree of recorded steps with real timestamps, not a timing waterfall. Nothing in
   * the platform emits a span for an operation, a permission check or an engine call,
   * so there is no duration for those steps and this does not invent one.
   *
   * Same posture as `entityHistory`: it decodes payloads, so the caller's permission
   * check comes first and the read is logged against the actor.
   */
  eventEffects(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: EventEffectsInput,
  ): Promise<EffectsTree>;

  /**
   * Everything ONE call emitted (#1237), oldest first — `readInvocation`, hoisted.
   *
   * The third event read beside the two walks, and the one they cannot make: both follow
   * cause, so an operation's two independent events are invisible from each other. The
   * id is the one `invocationLog` wrote on the call's log line, which is what joins an
   * event to how long its call took and how it ended.
   *
   * Same posture as `eventEffects`: payloads are decoded, so the caller's permission
   * check comes first and the read is logged against the actor.
   */
  invocationEvents(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: InvocationEventsInput,
  ): Promise<InvocationEvents>;

  /**
   * Every delivery in the scope that gave up (#1525), newest event first —
   * `readDeadLetters`, hoisted.
   *
   * The scope-wide read the walks cannot make: they reach a delivery only through its
   * event, so a dead letter was visible only to someone who already knew which record to
   * open. Envelopes only, no payloads; logged against the actor like every read here.
   */
  deadLetters(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: DeadLettersInput,
  ): Promise<Page<DeadLetter>>;

  /**
   * One entity's declared lifecycle, replayed over the scope's outbox (#1744) —
   * `readLifecycleFlow`, hoisted. Edge counts, instances per state, time-in-state, the
   * longest-stuck instances and the funnel, for the process map. The caller passes the
   * declaration (the running version's `model.json` lifecycle); the scope holds no model.
   * Reads only the lifecycle field of unclassified payloads; logged like every read here.
   */
  lifecycleFlow(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: LifecycleFlowInput,
  ): Promise<LifecycleFlowResult>;

  /**
   * Calls per `(entityType, operation)` per time bucket over the scope's outbox (#1750) —
   * `readOperationSeries`, hoisted: the business volumes Pulse draws. The caller passes
   * the pairs (from the running version's declared lifecycles); the scope holds no model.
   * Reads no payload; logged like every read here.
   */
  operationSeries(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: OperationSeriesInput,
  ): Promise<OperationSeriesResult>;

  /**
   * One read-only SQL statement against the scope's database — the console the two
   * table-shaped reads deliberately weren't (#219). User SQL DOES reach the DB here,
   * so read-only-ness is enforced per statement instead of by construction: the
   * kernel's `assertReadOnlyQuery` textual gate (shared, so both adapters reject the
   * same statements) plus the adapter's authoritative backstop (better-sqlite3's
   * `prepare().readonly`; a rolled-back transaction on the DO). Results are capped at
   * SCOPE_QUERY_ROW_MAX rows (`truncated` set, never an error). Same actor + K-24
   * access log (the statement itself is the logged argument) and the same K-3
   * (tenantId, scopeId) cross-check, failing closed on a mismatch. Writes stay
   * impossible, not just forbidden — editing rows would forge the spine.
   */
  queryScope(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    input: QueryScopeInput,
  ): Promise<ScopeQueryResult>;

  /**
   * A COMPLETE dump of the scope's database — every table (the vertical's own AND the
   * `_substrat_*` spine), its DDL, and every row. This is the read side of the
   * preview/snapshot primitive (docs/architecture/preview-and-snapshots.md §3): the source a
   * fork copies into a new scope, or a governed `substrat scope pull` writes to a file.
   *
   * Unlike `readScopeTable` — bounded and blob-as-null, deliberately NOT a dump — this
   * exfiltrates the whole scope, so it is the more privileged read: same `PlatformActorId`
   * and K-24 access log, same (tenantId, scopeId) K-3 cross-check that fails closed on a
   * mismatch. It drops only SQLite's own `sqlite_*` internals (auto-managed, un-recreatable);
   * the spine is kept because a fork must carry the event/migration state to be faithful.
   */
  exportScope(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<ScopeDump>;

  // -- the denial log (K-35, #867) -------------------------------------------
  // The third of the platform's three logs, and the last to get a reader. The admin
  // log holds staff MUTATIONS and the K-24 access log staff READS; these are the
  // refusals — every enforced `assertAllowed` that threw, recorded in the scope's own
  // database because a denial rolls its operation back and so cannot be written inside
  // the transaction it is evidence of.
  //
  // Read like any other `HostAdmin` surface: a `PlatformActorId`, a K-24 access-log
  // entry, and the (tenantId, scopeId) K-3 cross-check that fails closed on a mismatch.
  // The §7 bound holds unchanged — directory metadata and denial rows, never tenant
  // business data.
  //
  // Two reads rather than one, because K-35 named the reason up front: the volume is
  // attacker-influenceable, so the raw list alone is a surface a prober can flood off
  // the screen. `summarizeDenials` is the view that survives that, and it is also where
  // the window's own floor is reported — these rows drain rather than expire, so what
  // is held is a storage bound and not a retention promise.

  /**
   * A bounded page of raw denial rows, newest first. Narrow with `actor` (who was
   * refused), `permission` (which key), `operation`, and a `since`/`until` window.
   */
  listDenials(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: DenialFilter,
  ): Promise<PermissionDenial[]>;

  /**
   * The same log bucketed per (actor, permission) — K-35's "first occurrence + count
   * per actor/key/window" — busiest first, with the filtered totals and the unfiltered
   * window facts beside them. This is the view an operator opens first: "who has been
   * probing for access they don't hold" is a question about counts, not about rows.
   * `groupBy: 'operation'` asks the other question (#1456) — "which operation keeps
   * getting refused" — and the answer says which grouping it carries.
   */
  summarizeDenials(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: DenialFilter,
  ): Promise<DenialSummary>;

  /**
   * #1745: the refusal log — every lifecycle move `assertTransition` refused and the
   * operation failed with, recorded after the rollback exactly as a denial is. A bounded
   * page of raw rows, newest first; narrow with `entityType`/`entityId` (which record),
   * `actor`, `operation`, `invocationId` (which call) and a `since`/`until` window.
   *
   * The row read beneath `lifecycleFlow`'s `refused` counts, read like the denial log:
   * a `PlatformActorId`, a K-24 access-log entry and the K-3 (tenantId, scopeId)
   * cross-check. Unlike a denial row it names a record and the state it was in — a key
   * and a status value, never the record's fields.
   */
  listRefusals(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: RefusalFilter,
  ): Promise<RefusalRecord[]>;

  /**
   * The operator's read of a scope's capabilities (#1686): the directory `ctx.capabilities.list`
   * reads from inside a module, for someone who has no operation to stand in. Newest first,
   * live (unrevoked) ones only unless `includeRevoked`, narrowable to one `entity`, and
   * keyset-paged: `limit` 1..200 (default 50) and a `cursor`, the previous page's `nextCursor`.
   * `nextCursor` is set only when more records follow, so a walk never truncates silently and
   * a full last page ends it. A malformed cursor is refused.
   *
   * **Never a secret, never a hash.** A record carries what the capability may do (mode, entity,
   * keys, operation allowlist, or the principal a `become` yields), who minted and revoked it,
   * its expiry, use limit and use count. The kernel's one query (`capabilityListQuery`) does not
   * select `token_hash`, and the record schema has no field to hold one.
   *
   * Read like the denial log: a `PlatformActorId`, a K-24 access-log entry and the K-3
   * (tenantId, scopeId) cross-check. Pull-only — it changes nothing, so it is not in the admin
   * log; `mintCapability` and `revokeCapability` are.
   */
  listCapabilities(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: CapabilityFilter,
  ): Promise<CapabilityPage>;

  // -- directory disaster recovery (control-plane.md §4.9, #40) ---------------
  // Every method above reads or writes ONE tenant's world. These two are the only
  // pair whose subject is the platform's own database — the mapping that makes all
  // the others addressable, and the one thing no per-scope recovery can rebuild.

  /**
   * A COMPLETE dump of the directory itself: tenants, scopes, hostnames, verticals,
   * entitlements, identities, and the audit spine. The platform-level analogue of
   * `exportScope`, and audited the same way (K-24 access log) — it exfiltrates every
   * tenant at once, so it is the single most privileged read a host offers.
   *
   * Deliberately NOT a substitute for per-scope PITR, which is better at what it does
   * (~30 days, continuous, per scope). This answers the different question: the
   * directory is one Durable Object, and if it is deleted or corrupted outright there
   * is nothing to point PITR at. See `restoreDirectory` for the write half.
   */
  exportDirectory(actor: PlatformActorId): Promise<DirectoryDump>;

  /**
   * `exportDirectory` a page at a time (#2868), for a directory too large to hold as one value:
   * hand `next` back for the following page, `null` starts a copy. Audited once per copy, on its
   * first page. A host without it is read whole; the scheduled backup takes whichever it has.
   * `byReference` (#3325) is read on the first page only, and decides how the whole copy carries the
   * tables a host can read by reference instead of copying (`directoryCopyByReference`).
   */
  exportDirectoryPage?(
    actor: PlatformActorId,
    cursor: string | null,
    opts?: { maxBytes?: number; byReference?: DirectoryCopyByReference },
  ): Promise<DirectoryDumpPage>;

  /**
   * Replace the directory with a dump — break-glass, and the only write in `HostAdmin`
   * whose blast radius is every tenant at once.
   *
   * It is a REPLACE, not a merge: the dump's contents become the directory, and
   * anything created since the copy was taken is gone. That is the honest semantic for
   * a recovery (a merge would silently interleave two histories of the same tenant),
   * and it is why the route in front of this refuses a directory that still has
   * tenants unless the caller explicitly says to overwrite.
   *
   * Audited as `restoreDirectory` in the admin log that the restore itself just
   * replaced — so the first entry after a restored history is the restore.
   */
  restoreDirectory(actor: PlatformActorId, dump: DirectoryDump): Promise<void>;

  /**
   * `restoreDirectory` from a copy's pages, one at a time (#3494), for a directory too large to
   * hold or hand over as one value: a copy of today's directory is hundreds of megabytes, an RPC
   * carries 32 MiB, and an isolate holds 128 MB. `pages` yields each stored page's table fragments
   * in order; a table may span pages. The same REPLACE, refusals and audit row as
   * `restoreDirectory`, in one unit: a restore that throws part-way, or is cut off, leaves the
   * directory as it was. A host without it is restored whole.
   *
   * `overwrite` is the caller's consent to replace a directory that holds tenants. Without it the
   * replacement refuses (`conflict`) a directory that holds any, judged in the same unit as the
   * replacement: reading the pages takes a while, and a tenant created meanwhile must not be
   * dropped by a restore nobody confirmed over it.
   */
  restoreDirectoryPaged?(
    actor: PlatformActorId,
    copy: { capturedAt: string; pages: AsyncIterable<readonly ScopeDumpTable[]>; overwrite?: boolean },
  ): Promise<void>;

  // -- scope lifecycle (control-plane.md §4.2) -------------------------------
  // The §3.3 transitions that existed only on paper. Each fails closed on an
  // illegal transition, is audited, and (for suspend/archive) makes getScope
  // fail closed for that scope. `provisionScope` is the entry transition and
  // lives on ScopeHost (it is async — it applies migrations).

  /**
   * provisioning → active. The vertical's confirmation that a scope exists (K-31).
   *
   * `provisionScope` writes the directory row as `provisioning`, and nothing may use
   * it until this runs — `getScope` fails closed on any non-active scope, so a row
   * whose vertical never provisioned is inert rather than misleading.
   *
   * Deliberately a separate call rather than a flag on `provisionScope`: the two
   * happen against DIFFERENT systems, and the gap between them is a real state that
   * something has to be able to observe and retry.
   *
   * `opts.version` records the version the scope runs in the same write that activates it, so a scope has no version
   * while it has never started, and none comes up without the one it was given. The write lands only while the scope
   * and what its app serves are what the caller read (`ScopeActivationVersion`). Otherwise nothing is written and the
   * refusal is `isActivationRace`. A scope that is active already is left as it is, its version too.
   */
  activateScope(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, opts?: { version?: ScopeActivationVersion }): Promise<void>;

  /** active → suspended. Reversible containment (incident, dispute). */
  suspendScope(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<void>;
  /** suspended → active. `opts.copy`, for the audit row: what the caller copied before the scope's data migrates. */
  unsuspendScope(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, opts?: { copy?: HeldScopeCopy }): Promise<void>;
  /**
   * provisioning|active|suspended → archived. Stops the active-scope meter (§9). A status
   * change only: the storage stays until `reapScope`. Records the status it left as
   * `archivedFromStatus` (#1524), so a scope abandoned while still provisioning, which never
   * held data, is not metered for storage.
   *
   * Its platform addresses stay kept for the team (`hostnameIsHeld`). One that takes the team past its
   * limit (`KEPT_ADDRESS_LIMIT`, #5796) releases the team's oldest in the same unit, each with its own
   * admin row, and answers them. The archive is never refused for it.
   */
  archiveScope(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, opts?: ArchiveScopeOptions): Promise<ArchiveScopeOutcome>;
  /**
   * archived → active. A RESTORE, never a flag flip (control-plane.md §4.2):
   * §9's meter can only charge on "active scope" if un-archiving is a deliberate,
   * audited act. Jurisdiction is untouched — it is fixed at provisioning (K-7). `opts.copy` as `unsuspendScope`'s;
   * `opts.unverified`, for the audit row too: why nobody could say that its data is there.
   */
  unarchiveScope(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, opts?: { copy?: HeldScopeCopy; unverified?: HeldScopeUnverified }): Promise<void>;

  /**
   * archived → reaped. The terminal reap (control-plane.md §4.4): wipe the scope DO's
   * storage — Cloudflare never garbage-collects a Durable Object, so an archived app's
   * bytes persist forever until this runs — while KEEPING the directory row as a
   * tombstone (audit history + burned slug, §4.4). Unlike `unarchiveScope` this is
   * IRREVERSIBLE: the bytes are gone, so `reaped` never returns to `active`, and only
   * an `archived` scope may be reaped (an illegal source status fails closed). Unlike
   * `deleteSnapshot` it reaps a PRIMARY scope, not a fork, and does not delete the row.
   *
   * The CP-less byte-wipe (a hosted scope's DO lives in the vertical's own deployment)
   * is orchestrated by the caller via the vertical's `deleteScope` before this; the
   * adapter half wipes any co-located storage and flips the status.
   *
   * Refuses (fail closed) while the scope still holds a bound hostname — a serving app
   * always does, so the wipe cannot land on one that is still online; unbind it first.
   * `force` is the deliberate-teardown bypass (tenant reap §4.8, retention sweeps §4.4),
   * where releasing every name is the point: every name still bound is released, each audited,
   * before the wipe and the flip, so a reap that fails part-way releases the rest when it is run
   * again. Interactive per-scope reap never sets it.
   *
   * `backupRef` names the recoverable copy the caller stored before calling (#493) and is
   * carried into the admin-log entry. The reap itself neither takes nor verifies the
   * backup: taking it needs the scope's BYTES, which for a hosted scope live in the
   * vertical's own deployment and are only reachable above this seam — the same reason
   * the byte-wipe is orchestrated by the caller. What this parameter buys is that the
   * audit trail answers "was there a copy, and where" from the reap entry itself, instead
   * of an operator correlating two timestamps. Absent ⇒ no copy was taken.
   */
  reapScope(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    opts?: { force?: boolean; backupRef?: string },
  ): Promise<void>;

  // -- subject erasure (#37, master-plan §5.3) --------------------------------
  // `piiClass` has been enforced at the type level since the contracts package existed —
  // an event that carries PII cannot be declared without a `subjectId`, on the stated
  // grounds that "crypto-shredding must be able to key the erasure". These three methods
  // are that erasure. They divide the problem the way the STORES divide:
  //
  //   Tier 1 is mutable, so erasing there is redaction — an UPDATE that nulls the payload
  //   and keeps the envelope (the pseudonymous key and the fact that something happened
  //   at a time, which §5.3 keeps deliberately).
  //
  //   A platform-retained COPY is not mutable — a backup we cannot rewrite is the whole
  //   point of having it — so erasing there is cryptographic: the copy was sealed under a
  //   per-subject key at the moment it left, and destroying that key is what reaches
  //   backwards into every copy already taken.
  //
  // The keys live in the DIRECTORY, never in the scope database whose rows they protect.
  // That separation IS the guarantee (master-plan.md:316 — "GDPR erasure claims are only
  // as credible as the key store's independence"): a key restored by the same dump that
  // restores its ciphertext would quietly un-do every erasure a restore rolled past.

  /**
   * Seal payloads for the subjects that own them, on the way OUT to a platform-retained
   * copy. Batched — one call per dump, not one per row — and positional: result `i`
   * corresponds to `items[i]`.
   *
   * A `null` result means REFUSED, not failed: the subject is tombstoned by a prior shred,
   * and minting a fresh key for them would resurrect readability the erasure was supposed
   * to end. The caller writes `null` into the copy, which is the same shape a live
   * redaction leaves — so a restored backup and a live scope agree about what is gone.
   *
   * Keys are minted on first use, so a subject who has never been exported has no key and
   * costs nothing. Access-logged (K-24) like every directory read that touches subject data.
   */
  sealSubjectPayloads(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    items: readonly { subjectId: string; plaintext: string }[],
  ): Promise<(SealedSecret | null)[]>;

  /**
   * The inverse, on the way back IN from a platform-retained copy. Positional like `seal`.
   *
   * `null` means the key is gone — the subject was shredded between the copy being taken
   * and this restore — and the caller restores a null payload. This is where the erasure
   * actually bites: the bytes were always there in the backup, and after the shred nothing
   * can turn them back into a person.
   */
  openSubjectPayloads(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    items: readonly { subjectId: string; sealed: SealedSecret }[],
  ): Promise<(string | null)[]>;

  /**
   * Erase one data subject from a scope: redact the spine payloads keyed to them, then
   * destroy their key and tombstone the id.
   *
   * **That order is load-bearing.** Both halves are idempotent and a crash between them
   * self-heals on retry, so the tiebreak is which half-done state harms the person: a run
   * that died after redacting leaves ciphertext in a backup nobody can read without the
   * key; one that died after destroying the key first would leave their PII sitting in the
   * live operational database while the audit log claims they were erased. Redact what is
   * reachable, then destroy what makes the unreachable unreadable.
   *
   * Audited as `shredSubject` with the receipt as `after`, and access-logged: this both
   * mutates and destroys evidence, so it is the rare action that belongs in both logs.
   *
   * What it does NOT reach is written down rather than implied — vertical-owned PII in a
   * vertical's own table, copies already handed to a customer, and the PITR window (see
   * kernel-design.md's answer to open question 17). A mechanism whose limits are
   * undocumented gets oversold by someone who was not in the room.
   *
   * A scope store is reached, by `substrat.erase`, after the scope-side redaction and
   * before the key is destroyed. A store that answers with an error throws, and the key
   * stays, so a retry converges. The receipt's `storeErasures` names each binding.
   *
   * `fence` (#2285): the scope state the caller read before it erased the platform's stores. Given,
   * the shred takes the same claim `finalizeSubjectShred` takes, just before the key goes, and
   * refuses (`precondition_failed`) with the key kept when the scope moved. Omitted, nothing is
   * claimed: the caller reached no store outside this host.
   */
  shredSubject(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    subjectId: string,
    fence?: SubjectErasureFence,
  ): Promise<SubjectShredReceipt>;
  /**
   * One page of what this host's copy of a scope holds about one data subject (GDPR Art. 15,
   * D-74): every outbox event keyed to them, and the whole rows of each declared entity whose
   * subject columns name them, matched by the predicate `shredSubject` erases by. Writes nothing
   * and runs no module code. Walk it by handing `nextCursor` back until it is null.
   *
   * Access-logged as `readSubject` with the subject id and the page's count. The request's admin
   * row is the caller's, written once the pages are assembled.
   */
  readSubject(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    subjectId: string,
    page?: SubjectReadRequest,
  ): Promise<SubjectReadPage>;
  /**
   * Access-log one page of a subject read that a vertical's deployment served (D-74), as
   * `readSubject` logs a page this host serves: the same method, the subject id and the page's
   * count. Written as each page arrives, so a request that fails part-way still leaves a row for
   * every page it read.
   */
  recordSubjectRead(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, subjectId: string, count: number): Promise<void>;
  /**
   * Record one subject access request (D-74) once its package is assembled: the admin log's
   * `subjectAccess` row with the receipt as `after` (an attributed view adds `onBehalfOf`, the
   * signed-in member the request was made for). The receipt carries counts, a reference and the
   * identity confirmation, never content. The read itself is in the access log already, one
   * `readSubject` row per page, whichever side served it. `opts.copy`, in the row's `before`: what stood
   * behind the migration a held scope's read ran.
   */
  recordSubjectAccess(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    receipt: SubjectAccessReceipt,
    opts?: { copy?: HeldScopeCopy },
  ): Promise<void>;
  /**
   * Subjects whose key row is tombstoned (`shredded_at` set), in subject-id order. With `owed`, also
   * those an erasure is still owed for at the scope (`_substrat_owed_erasures`: one may have redacted
   * the scope before shredding the key, so it has no tombstone yet): what a load erases again
   * (`shreddedSubjectsOf`). A page is at most 100. `cursor` is the last id the caller already has.
   */
  listShreddedSubjects(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    cursor?: string,
    options?: { owed?: boolean },
  ): Promise<{ subjects: string[]; nextCursor: string | null }>;
  /**
   * #3464: whether this host's SecretBox holds the directory's key, read without writing: the
   * canary's state, and per canary mode whether a seal would go ahead (`secretBoxCanaryPreflight`).
   * Seeds nothing, in any mode. Leaves one K-24 access receipt (`secretBoxCanaryReceipt`): it opens
   * sealed material for a person. A host with no key answers `keyConfigured: false` and reads nothing.
   */
  secretBoxCanaryPreflight(actor: PlatformActorId): Promise<SecretBoxCanaryPreflightReport>;
  /** Monotone directory fence against a carry from before subject erasure. */
  scopeErasureEpoch(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<number>;
  /**
   * Move the scope's erasure epoch by one, whatever its fence: for an erasure that changed rows without a claim to move it
   * (a dependent app's, a restore's re-run, a shred asked for with no fence). Called AFTER the rows have changed, and again by
   * every retry, even when it finds nothing left to erase: a copy that read the epoch before the first page is then one
   * behind, and a copy that reads it afterwards reads rows already clean. An extra bump costs a copy, never counts one.
   * Also moved by a removal made in the scope's own store (a member, a role, a grant) while the scope is being moved to
   * another script, before the removal as well as after it, so the copy under way cannot land without the removal.
   * Answers the epoch now. A bind that read the old one is refused, which is what the epoch is for.
   */
  bumpScopeErasureEpoch(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<number>;
  /**
   * K-63 (#3624): keep what an erasure did at the apps that take their people from the erased
   * person's master, in one transaction. An `erased` outcome settles the dependent (its ledger row
   * goes); an `outstanding` one is owed (its row is kept, with its attempts, its last error, and
   * when it is next due, from `nextDependentErasureAt`). Writes one `eraseAtDependents` admin row
   * with the outcomes as `after`. Optional so a host without the ledger still compiles; the
   * platform refuses to report dependents it cannot keep (`reachDependents`).
   */
  recordDependentErasures?(
    actor: PlatformActorId,
    tenantId: TenantId,
    subjectId: string,
    outcomes: readonly DependentErasure[],
  ): Promise<void>;
  /**
   * K-63 (#3624): hold each dependent as owed an erasure, due now with no attempts, BEFORE the
   * master's erasure runs. A dependent already owed keeps its attempts and next try. Not audited:
   * the outcomes `recordDependentErasures` writes are, and this row is only the obligation.
   */
  holdDependentErasures?(
    actor: PlatformActorId,
    tenantId: TenantId,
    subjectId: string,
    dependents: readonly { vertical: string; scopeId: ScopeId }[],
  ): Promise<void>;
  /**
   * K-63 (#3624): the owed dependent erasures due at `now`, oldest due first, at most `limit`: the whole
   * fleet's, or one tenant's when `tenantId` is named (its alarm's `erasures` item, K-69).
   */
  dueDependentErasures?(actor: PlatformActorId, now: string, limit: number, tenantId?: TenantId): Promise<OwedDependentErasure[]>;
  /**
   * K-63 with K-69: claim a due owed dependent erasure for one try (`DEPENDENT_ERASURE_CLAIM_SQL`): its next
   * try moves to `until`, only while it still holds the `readNextAt` the starter read. True when this starter
   * has it; false when another starter, or a request's own try, moved or settled it first. Not audited: the
   * try is.
   */
  claimDependentErasure?(actor: PlatformActorId, tenantId: TenantId, subjectId: string, scopeId: ScopeId, readNextAt: string, until: string): Promise<boolean>;
  /**
   * #37: record which forks of an erased scope the erasure held as owed (`forksReaching`), and what was
   * true of each when it was asked, as one `eraseAtForks` admin row on the erased scope: the fork outcomes
   * and their notes as `after`. Its own row, as `recordDependentErasures` writes one, because the
   * erasure's receipt is written by the erasure before the forks are tried. Optional so a host without it
   * still compiles; the route then answers no `forks` (not searched).
   */
  recordForkErasures?(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    subjectId: string,
    forks: readonly ForkErasure[],
    notes: readonly string[],
  ): Promise<void>;
  /**
   * Hold a subject erasure as owed BEFORE anything is erased (`owed-erasure.ts`), and answer the row
   * as it stands: a new one, or the one already owed for the same tenant, scope and subject, with
   * its attempts and first ask kept. `actors` are the keyed store actor ids the request's sign-ins
   * gave, or null; `found`, those an erasure that named none has found, are kept with the row's. Not audited: the erasure's receipt, or the owed try `recordOwedErasure` writes,
   * is. Optional so a host without the ledger still compiles; the route then answers as it did.
   */
  holdOwedErasure?(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    subjectId: string,
    actors: readonly string[] | null,
    found?: readonly string[],
  ): Promise<DueOwedErasure>;
  /**
   * Record one try at an owed erasure, in one transaction with its admin row: `done` and `refused`
   * settle it, `owed` keeps it one attempt on, with its next try. Writes a `subjectShredOwed` admin
   * row for every try still owed and for a settle of a row tried before. Answers the row after, or
   * null once settled.
   */
  recordOwedErasure?(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    subjectId: string,
    attempt: OwedErasureAttempt,
  ): Promise<DueOwedErasure | null>;
  /**
   * The owed subject erasures due at `now`, oldest due first, at most `limit`: the whole fleet's, or
   * one tenant's when `tenantId` is named (its alarm's `erasures` item, K-69).
   */
  dueOwedErasures?(actor: PlatformActorId, now: string, limit: number, tenantId?: TenantId): Promise<DueOwedErasure[]>;
  /**
   * Claim a due owed erasure for one try (`claimOwedErasureIn`): its next try moves to `until`, only
   * while it still holds the `readNextAt` the starter read. True when this starter has it; false when
   * another starter, or a request's own try, moved or settled it first. Not audited: the try is.
   */
  claimOwedErasure?(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, subjectId: string, readNextAt: string, until: string): Promise<boolean>;
  /** Everything a tenant is owed in erasures, at its scopes and at its masters' dependents, oldest first. */
  owedErasures?(actor: PlatformActorId, tenantId: TenantId): Promise<OwedErasureList>;
  /** Finish an orchestrated erasure only after every script holding a copy has redacted it.
   * The copy count fences a move that was recorded after the coordinator listed scripts;
   * ledger rows are append-only, so a changed count means that inventory is stale. */
  finalizeSubjectShred(
    actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId,
    subjectId: string, redactions: readonly SubjectRedactionCounts[],
    expected: SubjectErasureFence,
    /**
     * What the serving script's stores erased (#2068). The coordinator calls
     * `substrat.erase` once — store objects are per vertical, not per script copy —
     * and passes the result. Omitted means this host erases its own stores, which
     * is the pure adapter's co-located shred.
     */
    storeErasures?: readonly { binding: string; erased: number }[],
  ): Promise<SubjectShredReceipt>;

  // -- impersonation (K-42, #868) --------------------------------------------
  // The record-keeping half of acting as somebody. The EFFECTING half is
  // `ScopeHost.getImpersonatedScope`, and the split is K-20's: the platform's
  // authority opens the session and writes it down; the scope host is what can
  // actually run an operation inside a scope.

  /**
   * Open a session that acts as `input.principal`, and record it.
   *
   * The admin-log row is written BEFORE the session is returned, so the audit
   * entry precedes every row the session goes on to touch — K-33's failure
   * ordering, chosen there for the same reason: a partial state has to be
   * visible, and "the session was opened" is the state that matters here.
   *
   * Bounded and reason-carrying by construction: `reason` is required,
   * `minutes` is capped at `IMPERSONATION_MAX_MINUTES` (an over-ask is refused
   * rather than clamped), and the mode is `read-only` unless the caller said
   * otherwise. Fails closed on a tenant/scope that does not exist or is not
   * active — the same gate `getScope` applies, applied where the session is
   * minted rather than only where it is used.
   */
  beginImpersonation(
    actor: PlatformActorId,
    input: BeginImpersonationInput,
  ): Promise<ImpersonationSession>;

  /**
   * Close a session before its clock runs out. Idempotent on an already-closed
   * one (it returns the session as it stands), because "stop that session" must
   * not fail because somebody else already did. Never deletes the row: a session
   * that once existed is why some rows carry the stamp they do (K-21).
   *
   * `of` names the session's tenant (K-68), for a caller that has it: a hosted directory reads the
   * session where that tenant's records are kept rather than looking it up by id. A session of another
   * tenant is then unknown, as an id that names none is.
   */
  endImpersonation(
    actor: PlatformActorId,
    session: ImpersonationSessionId,
    of?: { tenantId: TenantId },
  ): Promise<ImpersonationSession>;

  /**
   * Read the session log — who acted as whom, when, why, and whether it is still
   * open. A staff READ, so it is access-logged like every other one (K-24).
   */
  listImpersonations(
    actor: PlatformActorId,
    filter?: ImpersonationFilter,
  ): Promise<ImpersonationSession[]>;

  // -- entitlements (control-plane.md §4.3) ----------------------------------
  // What finally makes `manifest.entitlementKey` mean something (D-20). An
  // entitlement is a per-tenant SKU flag; a module whose key the tenant does not
  // hold does not load for that tenant — its operations do not resolve, exactly
  // as if it had never been registered. Granting one is the point of the console.
  // Widened by #33 to express a plan: expiry (enforced here, fail-closed at the
  // gate), quota and tier (expression only — the builder portal counts, D-33).
  // One exception (#1654): a module's own declared schedule, through the system door,
  // is authorised by its system grant instead — see `requiredEntitlementFor`.

  /**
   * Turn a SKU flag on for a tenant, optionally carrying plan fields. Idempotent
   * and audited only when something changed; a re-grant with different fields is
   * an UPDATE (renewal, tier change) audited with before/after. Omitted plan
   * fields preserve the row's current values — explicit null clears (see
   * `entitlementGrantInput`).
   */
  grantEntitlement(
    actor: PlatformActorId,
    tenantId: TenantId,
    entitlementKey: string,
    plan?: EntitlementGrantInput,
  ): Promise<void>;
  /** Turn it off. A tenant's scopes lose access to that module's operations. */
  revokeEntitlement(
    actor: PlatformActorId,
    tenantId: TenantId,
    entitlementKey: string,
  ): Promise<void>;
  /**
   * The tenant's grants with their plan fields (control-plane.md §5 meter 2).
   * Includes expired rows — gate-dead but visible, so a lapsed trial can be
   * renewed rather than looking never-granted.
   */
  listEntitlements(actor: PlatformActorId, tenantId: TenantId): Promise<EntitlementGrant[]>;
  /**
   * Meters 1 and 2 as one reading (#38; control-plane.md §5) — tenants and active
   * scopes, plus the entitlement store grouped by SKU and tier. Fleet-wide, or
   * narrowed to one tenant with `{ tenantId }`.
   *
   * An AGGREGATE, not a list, and that is the whole point: both numbers are already
   * derivable by walking `listScopes` + `listEntitlements` per tenant, but doing it
   * that way is N+1 round trips against the directory and — worse — re-derives the
   * billable rule in every caller. Two rules live here instead, once (see
   * `meterReading`): a scope is billable only if its TENANT is active too (a cascade
   * suspension is an outage, not revenue), and expiry is evaluated at the reading's
   * instant so a lapsed grant reads as lapsed rather than as never-granted.
   *
   * Computes nothing that needs a data pipeline, so it carries meters 1 and 2 only.
   * Meter 4 has no number: it needs the cross-tenant order flow. Meter 3 is not
   * folded into this reading; its parts are read elsewhere: the storage gauge, the
   * model usage ledger, and the estimated daily request rollup at `/meters/requests`.
   * Lake rows carry their bytes, but no reader sums them yet. Exact API counts are
   * not computable: reads emit nothing on the spine. See control-plane.md §5.
   *
   * Nothing is stored: a reading is recomputed per call. D-30 is meter, do not bill,
   * and a persisted running total is the first half of a billing ledger.
   */
  readMeters(actor: PlatformActorId, filter?: { tenantId?: TenantId }): Promise<MeterReading>;
  /** Bounded latest scope-database gauge for one tenant; `truncated` means a lower bound. */
  readTenantStorageGauge(actor: PlatformActorId, tenantId: TenantId, limit: number): Promise<{ gauge: StorageGauge; truncated: boolean }>;

  // -- identity (D-16; control-plane.md §6) ----------------------------------
  // The neutral seam an auth adapter maps into. An external identity
  // (provider + externalId — Better Auth, an OIDC issuer, …) binds to a
  // principal and its home tenant/scope. The kernel never learns HOW a caller
  // authenticated, only WHO they are; the mechanism stays a swappable edge
  // adapter. Authentication only — authorization remains roles/grants.

  /**
   * Bind an external identity to a principal + home node. Audited.
   *
   * Keyed `(tenantId, provider, externalId)` — **not** `(provider, externalId)`.
   * kernel-design §4.3: with one auth pool per white-label tenant, an external subject
   * id is unique only *within* its pool, so a globally-keyed mapping is a cross-tenant
   * identity bleed. It is also what lets one staff login belong to several tenants: one
   * external id, one row per tenant.
   *
   * Idempotent when the key already maps to the SAME principal. A key already bound to a
   * DIFFERENT principal **throws** — it means two subjects collided, and silently
   * ignoring it would resolve the second person as the first.
   */
  // -- the integrations hub (#101; design/connections.md §3) ------------------

  /**
   * Whether this host was built with a `SecretBox` — i.e. whether it can store a
   * credential at all (#603).
   *
   * A synchronous property, not a probe: the answer is fixed when the host is
   * constructed and needs no round trip. It exists so a caller can refuse BEFORE
   * doing work that only makes sense if the result can be stored — the connection
   * relay asks the provider to verify a candidate credential, and asking on a
   * host that could never keep the answer spends a real outbound call, and hands
   * the plaintext to the provider, to reach the same failure one step later.
   *
   * `false` does not disable the writes below; they still fail closed with a
   * `SecretBoxUnconfiguredError`. This is the readable form of the same fact, so
   * a transport can answer "this deployment cannot do that" (503) instead of
   * letting a boot-time misconfiguration surface as an unexplained 500.
   */
  readonly canStoreSecrets: boolean;

  /**
   * Store a tenant's authorization for one provider, held by one vertical.
   *
   * The credential is sealed by the host's `SecretBox` before it touches the
   * directory, and the admin-log row carries **metadata only** — provider,
   * label, scopes. That is structural, not careful: `_substrat_admin_log` is
   * append-only, so a secret written into it could never be removed.
   *
   * Takes a `PlatformActorId`, but connecting a provider is really a tenant
   * admin's act — §3.5 settled that the authority ORIGINATES in-scope (option B)
   * and the effecting caller here is host code holding platform authority
   * legitimately (an OAuth callback, the connection relay). Attribution rides in
   * `input.createdBy` — the authorizing principal, recorded on the connection
   * and in the audit row — never laundered into the actor (§3.5.1).
   */
  createConnection(actor: PlatformActorId, input: CreateConnectionInput): Promise<void>;

  /**
   * This connection's PUBLIC sealing key (#687) — what the platform gathers and
   * projects into a scope so module code can `ctx.sealToConnection` to it.
   *
   * **Mints on first ask, idempotently.** Not a separate "create key" verb,
   * because the alternative is a fleet where connections made before this
   * existed can never receive a sealed value: a live Scrive credential in the
   * fleet is years of real contracts old, and re-connecting it to acquire a keypair is
   * not a migration anyone should have to run. Asking is the back-fill.
   *
   * The private half is sealed under the host's `SecretBox` and stored beside
   * the credential, in a **keyId-indexed** set from day one — even holding
   * exactly one member (D-4: widening a single-key column into a set later is a
   * migration against live connections; starting with the map is free).
   *
   * Unaudited, like `resolveIdentity`: it is a machine read on a delivery path
   * that returns a public key, and an audit row per provision would say nothing
   * a reader could act on. Every USE of the private half is already attributable
   * — it happens inside a connector dispatch, against a named connection.
   *
   * `of` names the connection's tenant (`ConnectionOfTenant`, K-68).
   */
  connectionSealingKey(id: ConnectionId, of?: ConnectionOfTenant): Promise<ProjectedConnectionKey>;

  /**
   * Every live connection's public sealing key for one (tenant, vertical) — the
   * gather the platform projects with provision and reconcile.
   *
   * Minting is idempotent per connection, so this doubles as the back-fill for a
   * tenant whose connections all predate the keypair.
   *
   * `scopeId` (#3530 step 6) names the scope the keys are for. For the scope of a named environment
   * given connections of its own, its own connection's key replaces the tenant's for each provider it
   * owns one of (`sealingKeysForReach`). Any other scope, or none named, is answered the tenant's
   * keys alone, as before.
   */
  connectionSealingKeys(tenantId: TenantId, vertical: string, scopeId?: ScopeId): Promise<ProjectedConnectionKey[]>;

  /**
   * K-68: the tenant a message from outside is for, by the only thing it names. `null` when nothing
   * holds that id or tag. A caller asks once, then names the tenant on every call after
   * (`ConnectionOfTenant`), so this is the one lookup across tenants a callback or a delivered mail
   * makes. It answers which tenant, never whether the connection is live: a revoked one still has its
   * tenant, and the caller's own read of the connection refuses it.
   */
  connectionTenant(by: ConnectionNamedBy): Promise<TenantId | null>;

  /** Metadata only — never the credential, at any privilege level. */
  listConnections(actor: PlatformActorId, filter?: ConnectionFilter): Promise<Connection[]>;

  /**
   * Replace the sealed credential — the OAuth refresh path, and the connection
   * relay's rotation (connections.md §3.5.2). `opts.rotatedBy` names the tenant
   * principal whose permission-checked act authorized the rotation, recorded in
   * the audit metadata — the rotate-side analogue of `createdBy` on create
   * (§3.5.1). Omitted ⇒ the effecting actor stands alone, the platform-driven
   * refresh path.
   *
   * `expiresAt`: a date replaces the connection's expiry, `null` clears it (the credential
   * that had one was replaced by one that has none), and omitted keeps it.
   *
   * `opts.tenantId` names the connection's tenant, as `ConnectionOfTenant` does (K-68).
   *
   * `opts.typedHost` (D-98, #4846): the host of the address its customer typed in, before and after this
   * write, for the audit entry. The host alone, never the address.
   */
  updateConnectionSecret(
    actor: PlatformActorId,
    id: ConnectionId,
    secret: ConnectionSecret,
    expiresAt?: string | null,
    opts?: { rotatedBy?: string; typedHost?: { from: string | null; to: string | null } } & Partial<ConnectionOfTenant>,
  ): Promise<void>;

  /**
   * Withdraw a connection. Tombstones like K-21 rather than deleting: a
   * credential that once had access is evidence of why an access was allowed.
   * Terminal — a replacement is a new connection, which is why the uniqueness
   * constraint ignores revoked rows. `of` names the connection's tenant (`ConnectionOfTenant`, K-68).
   * `opts.revokedBy` (#4828) is the tenant principal whose permission-checked act asked for the revoke,
   * recorded on the audit row beside `actor`, the platform actor that effected it.
   */
  revokeConnection(actor: PlatformActorId, id: ConnectionId, of?: ConnectionOfTenant, opts?: { revokedBy?: string }): Promise<void>;

  /**
   * A vertical's MAILED connect link (connections.md §3.5.4) — the row that makes a consent
   * round single-use and revocable when it lives days rather than minutes. Beside the
   * connections because it is their front door: the round it starts ends in
   * `createConnection` (or a rotation) for the same tenant and scope.
   *
   * Every verb below is keyed by (tenant, scope): a link of another scope or tenant is
   * `undefined` / `unknown`, never a refusal that admits it exists. Expiry is judged against
   * the host's own clock. Mint, revoke, consume and restore are each audited — metadata
   * only, though nothing here is secret: the credential does not exist until a round is
   * consumed, and it never touches this row.
   */
  mintConnectLink(actor: PlatformActorId, input: MintConnectLinkInput): Promise<ConnectLink>;
  getConnectLink(actor: PlatformActorId, key: ConnectLinkKey): Promise<ConnectLink | undefined>;
  /** Newest first. `outstandingOnly`: outstanding AND unexpired — the links that still open. */
  listConnectLinks(actor: PlatformActorId, filter: ConnectLinkFilter): Promise<ConnectLink[]>;
  /**
   * Outstanding → revoked. Idempotent: a revoked or used link is answered as it stands and
   * nothing is written. `undefined` when the scope holds no such link.
   */
  revokeConnectLink(actor: PlatformActorId, key: ConnectLinkKey): Promise<ConnectLink | undefined>;
  /**
   * Outstanding and unexpired → used, recording what the consent attached. Atomic: of two
   * concurrent consumes exactly one answers `ok`. Otherwise the typed reason.
   */
  consumeConnectLink(actor: PlatformActorId, input: ConsumeConnectLinkInput): Promise<ConnectLinkConsume>;
  /**
   * Used → outstanding, the best-effort undo after the credential store failed. Only a
   * used, unexpired link moves; `false` for anything else, a revoked link included.
   */
  restoreConnectLink(actor: PlatformActorId, key: ConnectLinkKey): Promise<boolean>;

  /**
   * Open the credential for one (tenant, vertical, provider[, account]) — the
   * connector's read, and the only path in the system that yields plaintext.
   *
   * **Takes no actor and is not audited**, the same exemption `resolveHostname`
   * and `resolveIdentity` hold and for the same reason: it is a machine read on
   * the request path, and an audit row per outbound HTTP call would drown the
   * log that matters. What *is* recorded is health — `recordConnectionUse` below
   * — which is the signal an operator can actually act on.
   *
   * A provider that supports several external accounts per tenant (GitHub's
   * namespaces) may hold several live connections; `externalAccountRef` selects
   * among them. Omitted, the single live connection is returned — and when more
   * than one is live the read **throws** rather than picking one arbitrarily,
   * because acting against the wrong tenant account is worse than failing.
   *
   * `ownerScopeId` (#2732) opens that scope's OWN connection. Omitted, only a
   * tenant-owned connection is opened: a scope-owned one is never what a
   * tenant-level read meant, and counting it would make an unchanged caller throw
   * on "several live" the moment a scope connected the same account.
   *
   * A scope's own connection whose environment answers connector calls from recordings (D-93 Q4) is
   * refused, unless `options.recorded` says the caller will: it is then handed on with `recorded` set,
   * and no request may be sent with its credential (`recordedConnectorFetch`).
   */
  openConnection(
    tenantId: TenantId,
    vertical: string,
    provider: string,
    externalAccountRef?: string,
    ownerScopeId?: ScopeId,
    options?: { recorded?: true },
  ): Promise<OpenConnection | undefined>;

  /**
   * What answers calls to `provider` made through this scope's own connections (D-93 Q4): the recording
   * of the named environment it is the scope of, when that environment answers connector calls from
   * recordings; null when they go to the provider. Asked by a door before a connection exists.
   */
  recordedConnector(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, provider: string): Promise<RecordedConnector | null>;

  /**
   * Record that a connection worked, or did not (§3.7). Written by the connector
   * runtime; read by a console. Not audited — it is telemetry about a machine
   * read, not a control-plane mutation.
   *
   * #1691: the settlement may also carry the call's timing (`durationMs`, `status`,
   * `timedOut` — all optional, so a caller that knows none of them records the line
   * exactly as before). Each host hands the call, alongside the line, to its
   * `ConnectorCallRecorder` — one data point per call, fire-and-forget; see
   * `connector-calls.ts`.
   *
   * `of` names the connection's tenant (`ConnectionOfTenant`, K-68), as on the connector state calls below.
   */
  recordConnectionUse(id: ConnectionId, outcome: ConnectionUseOutcome, of?: ConnectionOfTenant): Promise<void>;

  /**
   * Durable, connection-scoped state a connector keeps for itself — the home a
   * connector's bookkeeping never had.
   *
   * The load-bearing use is **dispatch idempotency**. A connector runs from the
   * outbox at-least-once, so a redelivery must not repeat an outward effect —
   * and it cannot record "already did this" in the scope, because a connector
   * runs *inside* the scope's dispatch and re-entering the scope actor
   * deadlocks. This lives in the DIRECTORY instead, which the connector reaches
   * through `ctx.admin` without touching the scope: before it creates a document
   * at the provider it checks for prior state under a deterministic key, and
   * skips if it is there.
   *
   * `value` is arbitrary JSON, opaque to the kernel — a `{ documentId, … }` map
   * the connector interprets. NOT audited: this is high-frequency machine state,
   * one write per dispatch, the same class as `recordConnectionUse`. Rows die
   * with the connection (revoke cascades).
   */
  /**
   * The connector state calls below each take an optional last argument naming the connection's
   * tenant (`ConnectionOfTenant`). K-68: a hosted directory reaches a connection through its tenant's
   * object, and a call that names the tenant is routed by it instead of looked up; one naming a tenant
   * the connection does not belong to is refused. A host with one store ignores it.
   */
  putConnectorState(id: ConnectionId, key: string, value: unknown, of?: ConnectionOfTenant): Promise<void>;
  getConnectorState(id: ConnectionId, key: string, of?: ConnectionOfTenant): Promise<unknown | undefined>;
  /**
   * Compare-and-set on one state row: write `value` only if the row still holds
   * `expected` — the value a `getConnectorState` returned, or `undefined` for a
   * row that must not exist yet. True when it wrote. Two writers that read the
   * same row and both swap cannot both win, which a get-then-put cannot promise:
   * mail-in's delivery claims a message this way, so the run started at
   * acceptance and the sweep never both deliver it.
   *
   * The comparison is of the JSON the row holds, so `expected` is the parsed
   * value handed back unchanged, never one rebuilt from parts.
   */
  swapConnectorState(id: ConnectionId, key: string, expected: unknown, value: unknown, of?: ConnectionOfTenant): Promise<boolean>;
  /**
   * Write a batch of state rows only if one OTHER row, the fence, still holds `fence.expected`
   * (compared as `swapConnectorState` compares: the JSON the row holds, `undefined` for a row that
   * must not exist). The check and every write are one transaction: true when the fence held and
   * all of `writes` landed, false when it did not and none did. Each write is a put, so a `null`
   * value stores the tombstone `putConnectorState` stores.
   *
   * A lease is what this is for. A caller that took a lease row by compare-and-set writes the work
   * it did under that lease fenced on it, so a taker that swapped the lease in the meantime can
   * never interleave its writes with these. A re-read of the lease before separate puts cannot
   * promise that: the writes can outlast the lease (#3158).
   */
  putConnectorStateFenced(
    id: ConnectionId,
    fence: { key: string; expected: unknown },
    writes: readonly { key: string; value: unknown }[],
    of?: ConnectionOfTenant,
  ): Promise<boolean>;
  /**
   * Every state row for a connection, optionally narrowed to keys under a
   * `prefix`, ordered by key.
   *
   * `getConnectorState` answers "did I already do THIS one" from a deterministic
   * key — the dispatch path. This answers "what is still outstanding" without
   * knowing the keys up front, which is what a **poll driver** needs: a connector
   * records one row per dispatch under `<provider>:dispatch:<id>`, and a
   * scheduled sweep enumerates them (`prefix = '<provider>:dispatch:'`) to
   * reconcile each against the provider. Without it a sweep would have to be told
   * every id it might reconcile — which defeats the point of a sweep.
   *
   * A read of directory-local machine state, like get/put; not audited.
   */
  listConnectorState(
    id: ConnectionId,
    prefix?: string,
    of?: ConnectionOfTenant,
  ): Promise<{ key: string; value: unknown }[]>;

  linkIdentity(actor: PlatformActorId, input: IdentityLink): Promise<void>;

  /**
   * Remove a principal's identity link(s) in a tenant — the inverse of `linkIdentity`,
   * keyed by principal (not external id) so a caller who removed a member can sever
   * their login from the team without knowing their external subject. After this,
   * `listIdentityTenants` no longer returns the tenant for that person and
   * `resolveIdentity` no longer resolves — so the team disappears from their switcher.
   * A DELETE, not a tombstone: the identity map is current operational state (the audit
   * is the admin log), and re-inviting must be able to re-link a fresh principal.
   * Idempotent: unlinking a principal with no link is a silent no-op.
   */
  unlinkIdentity(actor: PlatformActorId, tenantId: TenantId, principal: PrincipalId): Promise<void>;

  /**
   * Register an identity pool and its topology (K-23). A provider must be registered
   * before it may link: an unregistered pool has not said whether the same
   * `externalId` in two tenants is one human or two, and the kernel will not guess.
   * Idempotent on an identical registration; a conflicting re-registration throws,
   * since changing a live pool's topology silently reinterprets every row it owns.
   */
  registerIdentityPool(actor: PlatformActorId, pool: IdentityPool): Promise<void>;
  getIdentityPool(actor: PlatformActorId, provider: string): Promise<IdentityPool | undefined>;

  /**
   * Which tenants this login exists in — the cross-tenant question, kept distinct
   * from resolution because they have different safety conditions.
   *
   * **Central pools only.** On a tenant-bound pool the same `externalId` in another
   * tenant is a different person, so enumerating would hand one person another's
   * tenant list; this throws there rather than returning the single obvious answer,
   * because asking at all is a category error the caller should see.
   */
  listIdentityTenants(
    actor: PlatformActorId,
    provider: string,
    externalId: string,
  ): Promise<TenantId[]>;

  /**
   * `listIdentityTenants`, with what a caller does next already attached: each tenant
   * row (status included), the login's principal in it, and the scope the link was
   * made in. One read and ONE access-log row, where composing the same answer out of
   * `listIdentityTenants` + a `getTenant`/`resolveIdentity` per tenant is 2N+ reads and
   * as many log rows — on a hosted directory each of those is a round trip, and a
   * request that resolves its caller this way pays them before it does any work.
   *
   * Same safety condition as `listIdentityTenants`, for the same reason: **central
   * pools only**, and it throws on a tenant-bound or unregistered pool. Ordered by
   * tenant id. Non-active tenants are returned, not filtered — see `IdentityMembership`.
   */
  listIdentityMemberships(
    actor: PlatformActorId,
    provider: string,
    externalId: string,
  ): Promise<IdentityMembership[]>;

  /**
   * Every identity link in one tenant — the projection read (#406). This is what the
   * platform gathers (authoritatively, never from a caller's body) to deliver a
   * tenant's links WITH provisioning/reconcile, the same trust line entitlements ride
   * (#310), so a CP-less vertical resolves `(provider, externalId) → principal` from
   * its own storage at request time. A staff read of the directory, so it is
   * access-logged (K-24) — unlike `resolveIdentity`, which is the per-request machine
   * path and records nothing.
   */
  listIdentityLinks(actor: PlatformActorId, tenantId: TenantId): Promise<IdentityLink[]>;

  /**
   * Resolve an external identity within a tenant — the auth adapter's read path.
   *
   * The tenant is an INPUT: the caller knows which pool the credential came from (its
   * hostname, or the org claim on a pool-scoped token). It is not derived from the
   * identity, because across per-tenant pools the same `externalId` legitimately names
   * different people.
   */
  resolveIdentity(
    tenantId: TenantId,
    provider: string,
    externalId: string,
  ): Promise<ResolvedIdentity | undefined>;

  /**
   * The append-only admin audit trail, oldest first by default (ULID order is
   * chronological). Read path for the console history and the permission-diff
   * human checkpoint (control-plane.md §4.5) — where the interesting column is
   * `before`/`after`: a redefined role captures its old and new shape there, and
   * that diff IS the checkpoint.
   */
  auditLog(actor: PlatformActorId, filter?: AuditLogFilter): Promise<AdminLogEntry[]>;

  /**
   * Record one operational failure (#559) — a deploy, restore, or provision that the
   * PLATFORM could not complete. Deliberately not `recordAdmin`: the audit spine
   * answers "who changed what", and a failure changed nothing. The row gives the
   * upstream trace reference (Cloudflare's `internal error; reference = <id>`) a
   * durable, queryable home; before this its only record was a vertical script's
   * short-retention observability logs.
   *
   * MUST NOT throw in normal operation: the adapters bound the row's size and prune
   * old rows on write, and the transport calls this from failure paths — a recorder
   * that fails must never mask the failure it was recording (callers still guard).
   */
  recordOpsFailure(entry: OpsFailureInput): Promise<void>;
  /**
   * One sweep unit's outcome (#1232). Telemetry about a machine pass — not
   * audited, on `recordConnectionUse`'s precedent — and callers fire-and-forget:
   * a recorder that throws must never sink the pass it is recording.
   */
  recordSweepRun(entry: SweepRunInput): Promise<void>;
  /**
   * The liveness pulse of a script's sweep pass: the scopes it reached with nothing due, held as each
   * one's stamp instead of one row each. Only a scope of `vertical` is held (a script vouches for its own).
   * Optional: a host without it records the pulse as rows through `recordSweepRun`.
   */
  recordSweepPulses?(input: { carrierScopeId: ScopeId; vertical: string | null; version: string | null; at: string; requestedAt: string; pulses: { scopeId: ScopeId; operation: string }[] }): Promise<{ held: number }>;

  /**
   * The recorded operational failures, newest first by default — the console's
   * failures view and the "what does this `reference = <id>` belong to" lookup.
   * Retention-bounded (unlike the never-swept admin log), so an empty read means
   * "nothing recent", never "nothing ever".
   */
  listOpsFailures(actor: PlatformActorId, filter?: OpsFailureFilter): Promise<OpsFailureEntry[]>;
  /** The sweep record, newest-first by default. Reads are access-logged (K-24). */
  listSweepRuns(actor: PlatformActorId, filter?: SweepRunFilter): Promise<SweepRunEntry[]>;
  /**
   * Each named connection's run of failed sweeps since its newest success (`connectorSweepStreaksStatement`),
   * in one read however many are named; where a tenant's ledger has moved out of the directory, one more
   * per such tenant. Read for a view somebody opens, never by a scheduled pass. Access-logged (K-24).
   */
  listConnectorSweepStreaks(actor: PlatformActorId, query: ConnectorSweepStreakQuery): Promise<ConnectorSweepStreak[]>;

  /**
   * The fingerprint-grouped failure classes (#1233), most recently seen first.
   * Reads are access-logged (K-24). No cursor by design: grouping IS the
   * compression — cardinality is the number of distinct failure shapes, not the
   * number of failures — and `limit` bounds the read.
   */
  listIssues(actor: PlatformActorId, filter?: IssueFilter): Promise<IssueEntry[]>;
  /**
   * Delete ops failures, issues and sweep runs past their retention (#1632), oldest first and
   * at most `limit` rows of each table per call. It is the scheduled pass's half of the prune
   * each of those tables already runs on write, so a directory that records nothing new still
   * sheds them on time; a backlog larger than `limit` drains over passes. Returns what each
   * table deleted. Not audited, like the prune-on-write it completes: retention-bounded
   * telemetry, not evidence. Optional so a host that predates it degrades the sweep's phase
   * to `null`.
   */
  pruneTelemetry?(actor: PlatformActorId, limit: number, mailText?: StoredMailMode): Promise<TelemetryPruneReport>;
  /**
   * The stored storage gauge (#1524): record the scheduled pass's attempts to read scope
   * database sizes. Each attempt replaces the scope's attempt row (what the pass picks due
   * scopes by); a successful one also writes the day's sample, one row per (scope, UTC day),
   * a later same-day reading replacing an earlier one. A failed one leaves the last sample
   * standing. Rows are written only for a stored (not provisioning, not reaped) scope the directory holds under the named
   * tenant. Returns how many SAMPLE rows were written. Not audited, like `recordSweepRun`:
   * retention-bounded telemetry, not evidence.
   *
   * The gauge methods are optional, and the sweep's storage phase is skipped on a host that
   * lacks them, so an adapter built before #1524 still satisfies `HostAdmin`.
   */
  recordScopeStorage?(actor: PlatformActorId, readings: readonly ScopeStorageReadingInput[]): Promise<{ recorded: number }>;
  /**
   * Stored storage samples (#1524) — the latest per scope, or a bounded history,
   * which includes a reaped scope's kept days (#2515). See `ScopeStorageFilter`. A directory read that wakes no scope. Access-logged (K-24).
   */
  listScopeStorage?(actor: PlatformActorId, filter?: ScopeStorageFilter): Promise<ScopeStorageSample[]>;
  /** Every stored scope's latest storage-read attempt (#1524): the storage phase's due list. Access-logged. */
  listScopeStorageAttempts?(actor: PlatformActorId): Promise<ScopeStorageAttempt[]>;
  /**
   * Delete storage samples past `STORAGE_GAUGE_RETENTION_MONTHS`, oldest first and at most
   * `limit` per call, so a backlog drains over passes. Returns how many went. Not audited.
   */
  pruneScopeStorage?(actor: PlatformActorId, limit: number): Promise<number>;
  /**
   * The daily request rollup (#2501): record one attempt to read a UTC day's request counts from
   * the router's datapoints. A successful read replaces the day's rows and marks the day read; a
   * failed one records only the attempt and its error. Every count is an estimate. Returns how
   * many rows were written. Not audited, like `recordScopeStorage`: a sweep's own bookkeeping.
   *
   * The rollup methods are optional, and the sweep's rollup phase is skipped on a host that lacks
   * them, so an adapter built before #2501 still satisfies `HostAdmin`.
   */
  recordRequestDay?(actor: PlatformActorId, input: RequestDayReadInput): Promise<{ recorded: number }>;
  /** Stored daily request counts (#2501), every one an estimate. See `RequestDayFilter`. Access-logged (K-24). */
  listRequestDays?(actor: PlatformActorId, filter?: RequestDayFilter): Promise<RequestDay[]>;
  /** The rollup's record of each day it tried (#2501): what the phase picks due days by. Access-logged. */
  listRequestRollupDays?(actor: PlatformActorId, filter?: RequestRollupDayFilter): Promise<RequestRollupDay[]>;
  /** Projected, capped request counts for one tenant's usage page. */
  listTenantRequestMeter?(actor: PlatformActorId, tenantId: TenantId, since: string, until: string, limit: number): Promise<TenantRequestMeterRow[]>;
  /** Projected rollup coverage for a closed UTC day window. */
  listRequestMeterDays?(actor: PlatformActorId, since: string, until: string): Promise<RequestMeterDayRow[]>;
  /**
   * Delete day rows older than a retention of `retentionMonths`, oldest first and at most `limit`
   * per call. `null` deletes nothing (`BILLING_ROLLUP_RETENTION_MONTHS`). Returns how many went.
   * Not audited, like `pruneScopeStorage`.
   */
  pruneRequestDays?(actor: PlatformActorId, limit: number, retentionMonths: number | null): Promise<number>;
  /**
   * The daily Cloudflare cost rollup (#3316): record one attempt to read a UTC day's usage from
   * Cloudflare's analytics. A successful read is attributed through the directory in the same
   * transaction (`attributeCostDay`), replaces the day's rows and marks the day read; a failed one
   * records only the attempt. Cost inputs only, never a price. Not audited: a sweep's bookkeeping.
   * The staff backfill route replays a snapshot through it and refuses a day already read.
   *
   * The cost and scope-object methods are optional, and the sweep's phases are skipped on a host
   * that lacks them, so an adapter built before #3316 still satisfies `HostAdmin`.
   */
  recordCostDay?(actor: PlatformActorId, input: CostDayReadInput): Promise<{ recorded: number }>;
  /**
   * Add container rows to a day the rollup read before it read Containers (#3316), from a staff
   * snapshot (`recordCostContainerRows`): refused for a day not read yet or one that holds them.
   * Not audited, as `recordCostDay` is not: cost inputs, written once per day.
   */
  recordCostContainers?(actor: PlatformActorId, input: CostContainersInput): Promise<CostContainersResult>;
  /**
   * #3316: the read days in a window that hold no R2 reading (`costR2DueRows`), and R2's rows added
   * to one of them (`recordCostR2Rows`): refused for a day not read yet or one that holds its R2.
   * Not audited, as `recordCostDay` is not.
   */
  listCostR2Due?(actor: PlatformActorId, window: { since: string; until: string }): Promise<string[]>;
  recordCostR2?(actor: PlatformActorId, input: CostR2Input): Promise<CostR2Result>;
  /** Stored daily cost inputs (#3316). See `CostDayFilter`. Access-logged (K-24). */
  listCostDays?(actor: PlatformActorId, filter?: CostDayFilter): Promise<CostDay[]>;
  /** The cost rollup's record of each day it tried (#3316). Access-logged. */
  listCostRollupDays?(actor: PlatformActorId, filter?: CostRollupDayFilter): Promise<RequestRollupDay[]>;
  /**
   * The window's cost rows summed per (day, tenant, attribution, vertical, kind, dimension), and the
   * scopes they name (#3316): what the priced platform-usage reads fold. Access-logged.
   */
  sumCostDays?(actor: PlatformActorId, filter: CostDayTotalsFilter): Promise<CostDayTotals>;
  /** Delete cost rows past a retention, as `pruneRequestDays` does. Not audited. */
  pruneCostDays?(actor: PlatformActorId, limit: number, retentionMonths: number | null): Promise<number>;
  /**
   * The scopes whose Durable Object id is not recorded for the script holding their data (#3316),
   * newest first, at most `limit`, skipping a failed attempt younger than `retryMs`. Access-logged.
   */
  listScopeObjectsDue?(actor: PlatformActorId, input: { limit: number; retryMs: number }): Promise<ScopeObjectTarget[]>;
  /** Record a scope's Durable Object id, or why it could not be read (#3316). Not audited: a sweep's bookkeeping. */
  recordScopeObject?(actor: PlatformActorId, input: ScopeObjectReadInput): Promise<void>;
  /**
   * The daily meter snapshot (#2501): record one attempt at the snapshot of the UTC day of
   * `input.at`. Without an error it takes the snapshot, in one directory transaction, unless the
   * day already has one: meters 1 and 2 folded by `foldMeterReading` at `input.at`, one row per
   * tenant that is not reaped. On a day already taken, a host whose tenants' rows are partly taken by
   * another store asks for those still missing, and `tenants` counts them. With an error it records only the failed attempt. Not audited, like
   * `recordRequestDay`: a sweep's own bookkeeping, and nothing it reads leaves the directory.
   *
   * The snapshot methods are optional, and the sweep's snapshot phase is skipped on a host that
   * lacks them, so an adapter built before #2501's snapshot still satisfies `HostAdmin`.
   */
  recordMeterDay?(actor: PlatformActorId, input: MeterDayTakeInput): Promise<MeterDayTakeResult>;
  /** Stored daily meter snapshots (#2501). See `MeterDayFilter`. Access-logged (K-24). */
  listMeterDays?(actor: PlatformActorId, filter?: MeterDayFilter): Promise<MeterDay[]>;
  /** The record of each day a pass tried to snapshot (#2501): what the phase reads its run from. Access-logged. */
  listMeterDayTakes?(actor: PlatformActorId, filter?: MeterDayTakeFilter): Promise<MeterDayTake[]>;
  /**
   * Delete snapshot rows older than a retention of `retentionMonths`, oldest first and at most
   * `limit` per call. `null` deletes nothing (`BILLING_ROLLUP_RETENTION_MONTHS`). Returns how many
   * went. Not audited, like `pruneRequestDays`.
   */
  pruneMeterDays?(actor: PlatformActorId, limit: number, retentionMonths: number | null): Promise<number>;
  /**
   * K-69's meter reading (owner decision 2026-12-21): one tenant's reading of the UTC day of `at`, taken
   * on its due-work object's first wake of that day, beside the pass's snapshot of the fleet. The first
   * wake of a day stands. Not audited, like `recordMeterDay`. Optional, as the snapshot methods are.
   */
  recordWokenMeterDay?(actor: PlatformActorId, input: { tenantId: TenantId; at: string }): Promise<WokenMeterDayResult>;
  /**
   * The dual run of the two readings over a window of UTC days (`compareMeterDayRows`): the sums the
   * owner compares before the pass's snapshot is removed. Access-logged (K-24).
   */
  compareMeterDays?(actor: PlatformActorId, window: { since: string; until: string }): Promise<MeterDayComparisonReading>;
  /**
   * K-69's storage prune (owner decision 2026-12-21): one tenant's storage samples past retention, at
   * most `limit`, deleted on its due-work object's wake, only once the day's meter reading is committed
   * and the lake holds the samples (`pruneTenantScopeStorageRows`). Refused, it deletes nothing and says
   * why. Not audited, like `pruneScopeStorage`, which stays as the net.
   */
  pruneTenantScopeStorage?(actor: PlatformActorId, input: { tenantId: TenantId; at: string; limit: number }): Promise<TenantStoragePruneResult>;
  /**
   * The daily stale-scopes report (#3313): record one attempt at the report of the UTC day of
   * `input.at`. Without an error it takes the report, in one directory transaction, unless the day
   * already has one: the findings `staleScopeFindingsAt` makes, each kept with when it was first and
   * last seen, and those no longer made deleted. It reports and never moves a scope. With an error it
   * records only the failed attempt. Not audited, like `recordMeterDay`: a sweep's bookkeeping.
   *
   * Optional, and the sweep's phase is skipped on a host that lacks it.
   */
  recordStaleScopes?(actor: PlatformActorId, input: StaleScopeTakeInput): Promise<StaleScopeTakeResult>;
  /** The current stale-scope findings (#3313). See `StaleScopeFilter`. Access-logged (K-24). */
  listStaleScopes?(actor: PlatformActorId, filter?: StaleScopeFilter): Promise<StaleScope[]>;
  /** The record of each day a pass tried to report (#3313). Access-logged. */
  listStaleScopeTakes?(actor: PlatformActorId, filter?: StaleScopeTakeFilter): Promise<StaleScopeTake[]>;
  /**
   * A staff verdict on one issue (#1233): resolve, ignore, or reopen. `regressed`
   * is ingest's word and not accepted here. Returns the updated row, or undefined
   * for an unknown fingerprint. Audited with the before/after status diff (K-33).
   */
  setIssueStatus(
    actor: PlatformActorId,
    fingerprint: string,
    status: IssueStatusInput,
  ): Promise<IssueEntry | undefined>;

  /**
   * Findings (#1748), most recently seen first: the tenant-scoped inbox. `filter.tenantId`
   * absent is the staff fleet read; every tenant-facing caller passes it, and the HTTP surface
   * forces it from the principal. Access-logged (K-24). No cursor, for `listIssues`'s reason.
   */
  listFindings(actor: PlatformActorId, filter?: FindingFilter): Promise<FindingEntry[]>;
  /**
   * A verdict on one of `tenantId`'s findings: acknowledge, resolve, or reopen. Keyed on the
   * tenant as well as the id, so another tenant's finding reads as unknown (undefined).
   * Audited with the before/after diff (K-33).
   */
  setFindingStatus(
    actor: PlatformActorId,
    tenantId: TenantId,
    id: string,
    status: FindingStatusInput,
  ): Promise<FindingEntry | undefined>;
  /**
   * Suppress with a rule: a scope (kind / operation / code / subject) and an expiry of at most
   * `FINDING_RULE_MAX_DAYS`. The findings it covers now are suppressed at once; later
   * occurrences it covers are counted but keep their finding suppressed. Audited, naming how
   * many findings it suppressed.
   */
  createFindingRule(
    actor: PlatformActorId,
    tenantId: TenantId,
    input: FindingRuleInput,
  ): Promise<{ rule: FindingRuleEntry; suppressed: number }>;
  /** End one of `tenantId`'s rules now. Undefined for an unknown rule. Audited. */
  revokeFindingRule(actor: PlatformActorId, tenantId: TenantId, ruleId: string): Promise<FindingRuleEntry | undefined>;
  /**
   * The findings retention pass (#1748) — `pruneFindings`: a quiet open or acked finding is
   * resolved as `stale` with a `resolveStaleFinding` audit row written in the same unit, never
   * deleted; closed findings and expired rules past the window are deleted, at most `limit` of
   * each per call. Optional so a host that predates findings degrades the sweep's phase to `null`.
   */
  pruneFindings?(actor: PlatformActorId, limit: number): Promise<FindingPruneReport>;
  /** `tenantId`'s suppress rules, newest first; `active` keeps the unexpired ones. Access-logged. */
  listFindingRules(
    actor: PlatformActorId,
    tenantId: TenantId,
    filter?: { active?: boolean; limit?: number },
  ): Promise<FindingRuleEntry[]>;

  /**
   * D-92 Q3: `tenantId` gives one app's developer (the team that owns the app) a time-bound read of
   * the tenant's traces (`support-grants.ts`). Refused with `validation_failed` for a window out of
   * bounds or an app the tenant develops itself or nobody does, `not_found` for an app the tenant has
   * no scope of, `conflict` past `SUPPORT_GRANT_LIVE_MAX` live grants. Audited in the same unit.
   * Optional like every member a host may predate: a caller answers "not supported" without it.
   */
  giveSupportGrant?(actor: PlatformActorId, tenantId: TenantId, input: SupportGrantInput): Promise<SupportGrantEntry>;
  /** End one of `tenantId`'s support grants now. Undefined for one it does not hold; an ended one comes back unchanged. Audited. */
  revokeSupportGrant?(actor: PlatformActorId, tenantId: TenantId, grantId: string): Promise<SupportGrantEntry | undefined>;
  /** `tenantId`'s support grants, newest first; `active` keeps the live ones. Access-logged. */
  listSupportGrants?(
    actor: PlatformActorId,
    tenantId: TenantId,
    filter?: { active?: boolean; limit?: number },
  ): Promise<SupportGrantEntry[]>;
  /**
   * Judge one read under a support grant, and on a yes write its `readUnderSupportGrant` row in the
   * GRANTING tenant's admin log in the same unit, before anything is read (`openSupportRead`). The
   * caller reads nothing on a refusal. `granteeTenantId` must be the caller's own tenant, which the
   * caller takes from its credential, never from the request.
   */
  openSupportRead?(actor: PlatformActorId, input: SupportReadInput): Promise<SupportReadOpening>;

  /**
   * Meter 3's ledger (#1054): one line per model call a vertical made through the
   * platform's model host, drained here as a `model-usage` intent. Idempotent on the
   * intent id — a retried drain records nothing twice — and retention-bounded
   * (MODEL_USAGE_RETENTION_DAYS), pruned on write like the ops-failure record.
   * Returns whether THIS call wrote the row, so a drain can settle honestly.
   */
  recordModelUsage(input: ModelUsageInput): Promise<{ recorded: boolean }>;

  /** The lines, newest first by default — the per-tenant usage read behind the console. */
  listModelUsage(actor: PlatformActorId, filter?: ModelUsageFilter): Promise<ModelUsageEntry[]>;
  /** Indexed and projected page for the tenant usage read. */
  listTenantModelUsageMeter(actor: PlatformActorId, filter: TenantModelUsageMeterFilter): Promise<TenantModelUsageMeterRow[]>;
  /** #2946: one successful source build, idempotent on its build id. */
  recordBuildUsage(input: BuildUsageInput): Promise<{ recorded: boolean }>;
  /** #2946: a tenant's builds in a window, one row per vertical. */
  listTenantBuildUsage(actor: PlatformActorId, filter: TenantBuildUsageFilter): Promise<TenantBuildUsageRow[]>;

  /**
   * Meter 3, folded: per (tenant, vertical, model) over a half-open window, list price
   * summed exactly and the platform's margin applied at read time (`foldModelUsage`).
   * Nothing is stored by the read — D-30's "meter, don't bill" holds; the invoice is
   * still somebody else's. `pricing` names lines priced at zero for now (`ModelUsagePricing`):
   * they keep their list price and show what they would cost, and are left out of `billedUsd`.
   */
  summarizeModelUsage(actor: PlatformActorId, window: ModelUsageWindow, marginPercent: number, pricing?: ModelUsagePricing): Promise<ModelUsageSummary>;

  // -- the markup schedule (#3316, Pricing) -----------------------------------
  // What a tenant is charged over cost: a default plus overrides per tenant, billed dimension
  // and kind, dated and never edited (`@substrat-run/contracts`' `markupInForce`). Optional so
  // a host that keeps no schedule still implements `HostAdmin`; a read then falls back to the
  // caller's fixed rate.

  /**
   * Add one row. Refuses a row taking effect before today (UTC), since a past day keeps the
   * markup in force then (`newMarkupRow`). The row and its `setMarkup` admin row commit together.
   */
  setMarkup?(actor: PlatformActorId, input: MarkupRowInput): Promise<MarkupRow>;
  /**
   * The schedule: every row, or with `tenantId` the rows that can price that tenant (its own and
   * the platform's). Oldest effective day first.
   */
  listMarkup?(actor: PlatformActorId, filter?: { tenantId?: TenantId }): Promise<MarkupRow[]>;

  /**
   * The staff access log (K-24) — who READ the directory, when, and how much came
   * back. Reading it is itself recorded: who examined the record of who looked is
   * the question an incident asks second.
   */
  accessLog(actor: PlatformActorId, filter?: AccessLogFilter): Promise<AccessLogEntry[]>;

  /**
   * Record a scope read the control plane DELEGATED to the vertical holding the data
   * (#1357) — the K-24 row the co-located branch would have produced.
   *
   * Every scope-addressed read runs the same ladder: resolve the scope record, then ask
   * the vertical when one resolves and the co-located host otherwise. Only the second
   * branch reaches `HostAdmin`, where `recordAccess` lives — so on the production path,
   * which is every hosted vertical, the access log holds a `getScopeRecord` entry and
   * nothing saying WHAT was read. An auditor could not tell a summary page from a table
   * walk from one record's history, and the history page is the one carrying payloads,
   * a data subject and an authorization chain.
   *
   * **This is a new power and is shaped to be a narrow one.** Nothing outside an adapter
   * could add an access row before. So the method comes from a closed set
   * (`delegatedReadMethod`), the actor comes from the request context the same way every
   * other verb's does, and the record carries no `id` and no `at` — the adapter stamps
   * both, so a caller can neither backdate a row nor collide one.
   *
   * **It throws if the row cannot be written, and the caller must not swallow that.**
   * That is not a new trade: on the co-located branch `recordAccess` is awaited inside
   * the read, so a failed write already fails the request there. Matching it keeps the
   * two branches indistinguishable in the log, which is the entire objective — and the
   * alternative, returning rows whose disclosure went unrecorded, is the thing K-24
   * exists to prevent.
   */
  recordDelegatedRead(actor: PlatformActorId, record: DelegatedReadRecord): Promise<void>;

  /**
   * K-73 (amends K-24; #3326): from now until the matching `flushAccessSummary`, fold `actor`'s
   * reads into one summary instead of writing an access-log row each (`access-summary.ts`). For the
   * platform's own bookkeeping actor only; a person's reads are never summarized. Nests: the row is
   * written when the outermost summary is flushed. Refuses a second actor while one is open.
   * Optional, like every member a host may predate: without it, every read is recorded as before.
   */
  summarizeAccess?(actor: PlatformActorId): Promise<void>;

  /**
   * Close one level of `actor`'s summary. At the outermost, write ONE access-log row
   * (`method: 'summarizedReads'`, no tenant, the counts in `params`, the total in `result_count`)
   * when anything was read, and answer what it wrote; null otherwise, or while still nested.
   */
  flushAccessSummary?(actor: PlatformActorId): Promise<AccessSummaryResult | null>;

  /**
   * Record one phase of an owner hand-over (#1665) on the admin log, as `transferOwner`. The
   * hand-over runs in the vertical's deployment, so the control plane writes these around its
   * call to it: `intent` first (and must not call if this throws), then the outcome. Narrow for
   * `recordDelegatedRead`'s reason: fixed action, parsed entry, request actor, adapter-stamped
   * `id` and `at`. Throws when the row cannot be written.
   */
  recordOwnerTransfer(actor: PlatformActorId, entry: OwnerTransferAudit): Promise<void>;

  /**
   * Record one change to a scope's copy marker (#2005) on the admin log — `markScopeCopy` for a
   * `mark`, `clearScopeCopyMark` for a `clear`. The marker lives in the vertical's deployment, so
   * the control plane writes this around its call there — `recordOwnerTransfer`'s shape: fixed
   * actions, parsed entry, request actor, adapter-stamped `id` and `at`. Throws when the row
   * cannot be written.
   */
  recordCopyMark(actor: PlatformActorId, entry: CopyMarkAudit): Promise<void>;

  /** Hosted source read issued to one dashboard principal. Never accept repository credentials here. */
  recordProjectClone?(actor: PlatformActorId, entry: {
    tenantId: TenantId; principal: string; slug: string; projectId: string;
    operationId: string; phase: 'intent' | 'applied';
  }): Promise<void>;

  /**
   * Record one pass of the platform's orphan-attachment sweep over one scope (#2314) on the admin
   * log, as `sweepOrphanAttachments`. The pass runs in the vertical's deployment, so the platform's
   * sweep writes this after it, when the pass found or deleted an orphan. A dry-run row is also
   * what licenses a later destructive pass on the scope (`OrphanAttachmentSweepOptions`).
   * `recordCopyMark`'s shape. Throws when the row cannot be written.
   */
  recordOrphanSweep(actor: PlatformActorId, entry: OrphanSweepAudit): Promise<void>;
  /**
   * #4379: one page of the studio's one-off backfill of projects removed before removals were marked,
   * dry run or applied, written after the studio's own answer. Studio-wide, so the row names no tenant;
   * it names the projects by id, and counts. `recordCopyMark`'s shape. Optional: a host without it runs
   * no backfill. Throws when the row cannot be written.
   */
  recordStudioRecordBackfill?(actor: PlatformActorId, entry: StudioRecordBackfillAudit): Promise<void>;
  /**
   * #4379: staff dropped a studio project's removal mark, deleting nothing (the way back for a project
   * marked by mistake), written after the studio's answer, under the mark's team. Optional, as above.
   * Throws when the row cannot be written.
   */
  recordStudioRemovalKept?(actor: PlatformActorId, entry: StudioRemovalKeptAudit): Promise<void>;
  /**
   * #3365: one staff re-drive of a delivery that gave up — a `failed` connector intent or a
   * dead-lettered executor delivery — written after the scope's own move, whether or not a row
   * moved. `recordCopyMark`'s shape. Throws when the row cannot be written.
   */
  recordDeliveryRedrive(actor: PlatformActorId, entry: DeliveryRedriveAudit): Promise<void>;
  /**
   * #4379: one staff run of the builder studio's sender erasure, dry run or not, written after the
   * studio answers. Platform-wide (no tenant): one run can reach many teams. Counts only. Throws
   * when the row cannot be written.
   */
  recordBuilderSenderErasure(actor: PlatformActorId, entry: BuilderSenderErasureAudit): Promise<void>;
  /**
   * Track B (scope-facets.md §6): one staff move on a scope's place (a move registered, withdrawn, or a
   * rollback, asked for now or of the scope's own wakes), written after the scope's own answer, whatever it was. `recordCopyMark`'s shape. Throws
   * when the row cannot be written.
   */
  recordFacetMove(actor: PlatformActorId, entry: FacetMoveAudit): Promise<void>;
  /**
   * #3474: one resend or discard of a message an app's delivery broker gave up on (K-74), written
   * after the broker's own move, whether or not a delivery moved. The broker lives in the app's
   * deployment, so the control plane writes this around its call there. `recordCopyMark`'s shape.
   * Throws when the row cannot be written.
   */
  recordBrokerDeadLetter(actor: PlatformActorId, entry: BrokerDeadLetterAudit): Promise<void>;
  /**
   * #3877: one move on an app's delivery-broker queue (a receiver's pause ended now, a waiting
   * message made due now), written after the broker's own move, whether or not anything moved, as
   * `recordBrokerDeadLetter`. Throws when the row cannot be written.
   */
  recordBrokerQueueMove(actor: PlatformActorId, entry: BrokerQueueMoveAudit): Promise<void>;
  /**
   * Track B, step B: one row of a staff call on where an app's delivery broker lives, written before the broker is
   * asked and again with how it ended. The platform reads them back: a broker is not put back on a call whose
   * row is not whole. Throws when the row cannot be written. Optional: a host without it moves no broker.
   */
  recordBrokerMove?(actor: PlatformActorId, entry: BrokerMoveAudit): Promise<void>;

  /**
   * Record one phase of a dashboard member change (#1150) — an invite, a role move or a removal
   * on an installed vertical's scope — as `manageScopeMember`. The change runs in the vertical's
   * deployment, so the control plane writes these around its call: `intent` first (and must not
   * call if this throws), then the outcome. `recordOwnerTransfer`'s shape. Throws when the row
   * cannot be written.
   */
  recordMemberChange(actor: PlatformActorId, entry: MemberChangeAudit): Promise<void>;

  /**
   * Record one phase of taking a hosted issuer back to an earlier point (`rewindIssuer`), or of ending
   * what that brought back (`endIssuerRewind`): `recordMemberChange`'s shape, for its reason.
   */
  recordIssuerRewind(actor: PlatformActorId, entry: IssuerRewindAudit): Promise<void>;

  /**
   * D-77: a deployment region paused or resumed by staff, as `pauseRegion` / `resumeRegion`. A platform row. The control
   * plane writes it BEFORE the region's status moves and must not move it if this throws.
   */
  recordRegionPause(actor: PlatformActorId, entry: FleetRegionPauseAudit): Promise<void>;

  /** One intent or outcome of a tenant's peer-instance binding change (#1720). */
  recordConnectionBindingChange(actor: PlatformActorId, entry: ConnectionBindingAudit): Promise<void>;
  /**
   * #4823 (D-99): one scope added to a tenant connection's share list, or taken off it, written once
   * the list moved, naming the connection, the scope and the person who asked. Throws when the row
   * cannot be written.
   */
  recordConnectionShareChange(actor: PlatformActorId, entry: ConnectionShareAudit): Promise<void>;

  recordPeerBindingChange(actor: PlatformActorId, entry: PeerBindingAudit): Promise<void>;

  /**
   * Close one audited change whose intent has no outcome (#2064): in ONE transaction, read the
   * intent `intentId` names, and if no outcome row exists for its operation, write an `unknown`
   * outcome carrying `error` and an ops-failure row (`audit.<action>`, stage `outcome-unknown`)
   * for the staff digest. Answers `true` when it wrote them, `false` when an outcome was already
   * there, so concurrent callers settle an operation once. Throws `not_found` for an id that is
   * not an audited-change intent. See `audit-outcome.ts` for why a later real outcome still wins.
   */
  settleUnrecordedOutcome(actor: PlatformActorId, input: { intentId: string; error: string }): Promise<boolean>;

  /**
   * Every admin-log row of the given audited operations (#2064), read through the operation-id
   * index in bounded batches — one statement per `AUDITED_OPERATIONS_BATCH` ids, never a scan of
   * the log. Only rows of the exact (action, operation, tenant, scope) asked about are returned.
   * Reading the audit trail is itself recorded, once per call.
   */
  auditedOperations(actor: PlatformActorId, refs: readonly AuditedOperationRef[]): Promise<AuditedOperationRow[]>;

  /**
   * Stamp `drainedAt` on every not-yet-drained access row up to and including
   * `upToId`, marking them shipped to Tier 2. Returns how many rows moved.
   *
   * **Called only AFTER the sink confirms the write.** The stamp is what licenses
   * `pruneAccessLog` to delete a row, so stamping first and shipping second would
   * turn one failed upload into permanently deleted evidence. Ship, confirm, stamp,
   * prune — in that order (`sweepAccessLog`).
   *
   * `upToId` rather than a list of ids because the id is a ULID and the log is
   * append-only: "everything up to here" is exactly the batch that was read, and
   * rows written during the shipment sort strictly after it. The `drainedAt IS NULL`
   * guard makes a re-run idempotent — a retried pass re-stamps nothing and returns 0.
   */
  markAccessLogDrained(
    actor: PlatformActorId,
    upToId: string,
    drainedAt: string,
  ): Promise<number>;

  /**
   * Prune access-log rows already shipped to Tier 2, oldest first, up to `limit`.
   *
   * **Only drained rows.** Pruning on age alone would destroy evidence while calling
   * itself a retention policy — the failure K-21 rejected for tuples, one layer up.
   * A deployment that configures no sink drains nothing, so this prunes nothing and
   * the window stays unbounded — still a stated limitation rather than a policy, but
   * now one the operator opts out of rather than one the platform imposes.
   */
  pruneAccessLog(actor: PlatformActorId, limit: number): Promise<number>;

  /**
   * Delete the access rows of one shipment, by their ids, which the sink has just confirmed
   * it holds: the stamp and the prune of one shipment as one write, so a row is written once
   * when it leaves instead of twice (stamped, then deleted). Returns how many rows left.
   *
   * By id: a row is removed only once its own shipment is confirmed, so a row not among
   * `ids`, whatever its id, is left for its own shipment. A row already drained is not
   * deleted either. At most `SHIPPED_ACCESS_IDS_MAX` ids; more, none, or one that is not a string is refused
   * (`validation_failed`) before anything is deleted.
   *
   * **Called only AFTER the sink confirms the write**, as `markAccessLogDrained` is. A pass
   * that dies between the confirmation and this call leaves the rows undrained, and the next
   * pass ships them again — the same outcome as dying before the stamp.
   *
   * The admin log records it as before: a `drainAccessLog` entry (`drained`, `upToId` — the
   * batch's last id — and `drainedAt`) and a `pruneAccessLog` entry (`pruned`), in the same
   * transaction as the delete, and neither when nothing left. Given the `shipment` the sink just
   * confirmed, the `drainAccessLog` entry also carries its `ref` and `rows`; a shipment deleted in
   * slices names the same object on each slice's entry. Rows stamped by an earlier release are
   * left to `pruneAccessLog`.
   */
  deleteShippedAccessLog(
    actor: PlatformActorId,
    ids: readonly string[],
    drainedAt: string,
    shipment?: AccessLogShipment,
  ): Promise<number>;

  /**
   * K-70 (tenants × time data leaves the objects): reconcile which directory data sets capture
   * their rows into the directory's outbox to the lake (`directory-lake.ts`). Idempotent; one
   * `setDirectoryLakeCapture` admin row, in the same transaction, only when something changed.
   * Optional, like every member a host may predate: the pass skips the phase without it.
   * `options.archive` reconciles the admin log's whole archive record with it (`DirectoryLakeCaptureOptions`).
   */
  setDirectoryLakeCapture?(
    actor: PlatformActorId,
    datasets: readonly DirectoryLakeDataset[],
    options?: DirectoryLakeCaptureOptions,
  ): Promise<DirectoryLakeCaptureResult>;

  /** The capture switch as recorded: which data sets capture, since when, and whether backfilled. */
  directoryLakeCapture?(actor: PlatformActorId): Promise<DirectoryLakeCaptureState[]>;

  /**
   * The oldest `limit` rows queued in the directory's outbox to the lake. A staff read of
   * tenants' logs, so it records one access row (K-24), which itself queues and ships next pass.
   */
  directoryOutbox?(actor: PlatformActorId, limit: number, options?: DirectoryOutboxReadOptions): Promise<DirectoryLakeRow[]>;

  /**
   * K-70: seal a batch of admin rows, each whole, under its owner's archive key
   * (`directory-lake-archive.ts`), minting a key on first use. Positional; a `null` cell is an owner
   * whose key was shredded, and is never minted one again. Records one access row (K-24): it reads
   * tenants' admin records in the clear on their way out.
   */
  sealAdminArchive?(actor: PlatformActorId, items: readonly AdminArchiveSealItem[]): Promise<(SealedSecret | null)[]>;

  /**
   * K-70: destroy one owner's archive key (`tenant:<id>` or `platform`) and keep its tombstone, so every
   * sealed whole admin row of that owner in the lake is unreadable for good, and no later row is sealed
   * readable. Audited (`shredAdminArchive`). A tenant's key also goes with its `reapTenant`, in the reap's
   * own transaction (the owner, 2026-12-17: the archive lives as long as the tenant).
   */
  shredAdminArchive?(actor: PlatformActorId, owner: string): Promise<{ existed: boolean }>;

  /**
   * K-70: open sealed whole admin rows read back from the lake, each with its owner's archive key, so a
   * census or the prune can compare them with the directory's own rows (`verifyAdminArchive`).
   * Positional; `null` for a cell no key here opens (the owner's key shredded, or never this
   * directory's). Never mints a key. Records one access row (K-24): it reads admin records in the clear.
   */
  openAdminArchive?(actor: PlatformActorId, items: readonly AdminArchiveOpenItem[]): Promise<(string | null)[]>;

  /**
   * Delete the queued rows up to `upToSeq`, **only after the sink confirmed them**. Records one
   * `drainDirectoryOutbox` admin row with `ref` in the same transaction when anything was deleted.
   * `keep`: the rows among them the sink refused, which stay queued.
   */
  ackDirectoryOutbox?(actor: PlatformActorId, upToSeq: number, ref: string, keep?: readonly number[]): Promise<number>;

  /**
   * One page of the rows a data set held before its capture began, read by rowid after `after`,
   * in the outbox's shape. Writes nothing but its access row; the caller ships the page.
   * `options.archive`: the admin archive's own walk, each row with its whole copy for `sealAdminArchive`.
   */
  directoryLakeBackfill?(
    actor: PlatformActorId,
    dataset: DirectoryLakeDataset,
    after: number,
    limit: number,
    options?: DirectoryLakeBackfillReadOptions,
  ): Promise<DirectoryLakeBackfillPage>;

  /**
   * K-70's census (the owner's decision of 2026-12-08, #3481): one page of the keys of the rows a
   * prune of `dataset` to `before` would delete, after rowid `after`, with the prune's verdict
   * (`readDirectoryLakeCensus`). Read-only: writes nothing but its access row. The caller checks
   * each key against the lake.
   */
  directoryLakeCensus?(
    actor: PlatformActorId,
    dataset: DirectoryLakeDataset,
    before: string,
    after: number,
    limit: number,
    /** K-70: `{ whole: true }` hands each admin row back whole, with its tenant and rowid, for `verifyAdminArchive`. */
    options?: DirectoryLakeCensusReadOptions,
  ): Promise<DirectoryLakeCensusPage>;

  /**
   * Record that a real backfill shipped one page of a CAPTURING data set (`after` → `next`),
   * refused unless `after` is where the last recorded page ended; `done` records `backfilledAt`.
   * One `backfillDirectoryLake` admin row per recorded page, in the same transaction.
   */
  advanceDirectoryLakeBackfill?(
    actor: PlatformActorId,
    dataset: DirectoryLakeDataset,
    page: { after: number; next: number | null; done: boolean; since?: string },
  ): Promise<DirectoryLakeCaptureState>;

  /**
   * K-70: `advanceDirectoryLakeBackfill` for the admin archive's own backfill: one page of whole admin
   * rows, sealed and shipped (`advanceDirectoryLakeArchiveBackfill`). Refused while the archive is off.
   * One `backfillAdminArchive` admin row per recorded page, in the same transaction. Refused for a page
   * read against another archive record than the one now held (`page.archive`, the page's own).
   */
  advanceDirectoryLakeArchiveBackfill?(
    actor: PlatformActorId,
    page: DirectoryLakeArchivePage,
  ): Promise<DirectoryLakeArchiveState>;

  /**
   * K-70's window: delete up to `limit` of a data set's rows older than `before`, only once the lake
   * provably holds them (`pruneDirectoryLakeWindow`). One `pruneDirectoryLake` admin row, in the same
   * transaction, when anything was deleted. Called by the pass only for data sets its switch lists.
   * The admin log deletes only the rows `options.verified` names, and nothing without it
   * (`not-verified`): rowids whose sealed archive the caller has just opened and matched. `cursor`:
   * where the next pass's verified walk resumes, written in the same transaction.
   */
  pruneDirectoryLakeWindow?(
    actor: PlatformActorId,
    dataset: DirectoryLakeDataset,
    before: string,
    limit: number,
    options?: { verified?: readonly number[]; cursor?: number },
  ): Promise<{ pruned: number; refused: DirectoryLakePruneRefusal | null }>;
}

export interface ProvisionScopeInput {
  tenantId: TenantId;
  scopeId: ScopeId;
  /**
   * Unique within the tenant; the console's human handle for the scope, shown as
   * `{tenant.slug}/{scope.slug}`. Optional and defaulted to the lowercased
   * scopeId — a ULID lowercases into a valid slug, so the default is structurally
   * valid and unique by construction. A caller that means something by the name
   * supplies one; the default is a placeholder, not a convention.
   */
  slug?: string;
  /** Vertical vocabulary ('brf', 'filial'). The kernel never branches on it. Defaults to 'scope'. */
  kind?: string;
  /** Display name. Defaults to the slug. */
  name?: string;
  /** Which vertical's deployment executes this scope. Defaults to null. */
  vertical?: string | null;
  /**
   * #2993: the scope's type, one the vertical declares (`scopeTypes` on its permission surface).
   * Defaults to `home`. Fixed when the scope is first provisioned: a re-provision naming another
   * type is refused (`conflict`), and one naming none keeps the recorded type.
   */
  scopeType?: string;
  /**
   * #2995 (K-64): the scope this one is a CHILD of, in the same tenant and app. Written by the
   * `provision-child` drain alone, with the scope the intent was drained from, and never from a
   * request body: no route carries it. The host refuses a link its declaration does not allow
   * (`childScopeRefusal`) before anything is written, and the link is fixed once written
   * (`provisionedParent`): a re-provision restates it or names none. A host that cannot keep the
   * link refuses the field rather than provisioning a scope without it.
   */
  parentScopeId?: ScopeId;
  /**
   * Where `vertical` came from, which decides what it is held to. `'input'` (the default): a
   * caller named it, and it must be a `verticalSlug`. `'copy'`: it is the stored vertical of a
   * scope that already exists and this one copies (a snapshot, a sibling), taken as the directory
   * reads it (any non-empty string), so a scope stored before the grammar was held at provisioning
   * can still be copied. Platform code sets `'copy'` only with a value it read from the directory;
   * no request body carries it.
   */
  verticalSource?: 'input' | 'copy';
  /**
   * #3625 (K-64): this provision installs the app for the tenant, and so claims its home scope in
   * production. Set by the doors that install an app (the dashboard's, a manager's `provision-tenant`).
   * Refused (`conflict`), in the directory write's own unit, while the app has a live home scope in the
   * tenant (`secondHomeRefusal`). A provision without it is judged as before, so a sibling, a copy and
   * the scopes platform code and suites make are untouched.
   */
  install?: boolean;
  /**
   * #2993 (K-64): this provision is a SIBLING another scope of the app asked for beside itself (the
   * `provision-sibling` intent, the `POST /tenants/:tenantId/scopes` route), and so takes that scope's
   * type with no parent. For an app that declares scope types, a sibling of type `home` is a second
   * home scope by another door, and is refused (`conflict`) as a second install is, in the directory
   * write's own unit (`secondHomeRefusal`): a new scope there is a child of the home scope
   * (`provision-child`). An app that declares no types provisions its siblings as before, until D-83
   * settles several installs.
   */
  sibling?: boolean;
  storageShape?: StorageShape;
  jurisdiction?: Jurisdiction;
  /**
   * Fork provenance (preview-and-snapshots.md §3): the scope this one was copied
   * FROM, and WHEN. `importScope` sets both from the dump; a normal provision leaves
   * them null. Recorded on the directory row — the kernel never branches on them.
   */
  forkedFrom?: ScopeId;
  forkedAt?: string;
  /**
   * Retention horizon (preview-and-snapshots.md §3): when the GC sweep may reap this
   * scope. Only meaningful on forks — the reaper refuses non-forks regardless. Unset =
   * retained until deliberately deleted.
   */
  expiresAt?: string;
}

/** What `provisionTenantStore` needs to mint (or idempotently re-resolve) a per-tenant
 *  relational store (#301). Keyed by (tenant, vertical, binding) — the same tenant can hold
 *  one store per declared `tenantStoreNeed.binding`, and two verticals never share one. */
export interface TenantStoreProvisionInput {
  tenantId: TenantId;
  /** The vertical the store belongs to — its `tenantStoreNeed` binding is scoped to it. */
  vertical: string;
  /** The declared `tenantStoreNeed.binding` this store satisfies (SCREAMING_SNAKE). */
  binding: string;
}

/**
 * A live per-tenant relational store the vertical reached through the host (#301) — the
 * thing `openTenantStore` hands back. Deliberately the same `query`/`exec` VOCABULARY as
 * `ScopedSql`, so a vertical's own-store code reads like its scope-DB code — but **async**,
 * because the store is only reachable asynchronously on Cloudflare (a `D1Database` binding
 * in the worker, the D1 HTTP API from the control plane), and a contract only the SQLite
 * adapter could satisfy would be no contract at all. Plus a `native` escape hatch for a
 * library (e.g. Better Auth) that wants the raw driver.
 *
 * `native` is `unknown` at the contract on purpose: a `better-sqlite3` `Database` on the
 * pure adapter, a `D1Database` on Cloudflare (in the worker — the control plane's HTTP-query
 * store has no in-process driver and carries `null`). The vertical narrows it in its own
 * runtime-specific harness — exactly the node/worker split a hosted vertical already has —
 * which is what lets one vertical run unchanged against D1 in prod and a `.sqlite` file locally.
 */
export interface TenantRelationalStore {
  query<T = Record<string, SqlValue>>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  exec(sql: string, params?: readonly SqlValue[]): Promise<{ changes: number }>;
  /** The underlying driver, for a library that needs it. Adapter-typed; `unknown` here. */
  readonly native: unknown;
}

/**
 * One row of the tenant-store ledger (#301): the platform-minted per-tenant store
 * satisfying a vertical's declared `tenantStoreNeed`, keyed (tenant, vertical, binding).
 * The ledger is what makes provisioning idempotent, tells the deploy path which D1
 * bindings must ride every serving-script upload (a re-deploy must never drop a tenant's
 * store), and tells a future reap what to tear down.
 */
export interface TenantStoreRecord {
  tenantId: TenantId;
  vertical: string;
  binding: string;
  kind: 'relational';
  ref: string;
  createdAt: string;
}

/**
 * Who binds an operation, as the §4.3 entitlement gate needs to know it: the owning
 * module, the SKU flag its manifest declares, and the operations that module declares
 * as its own recurring schedules (#383). Each adapter records one per bound operation
 * at `registerModule`, and hands it to {@link requiredEntitlementFor} at every invoke.
 */
export interface OperationEntitlement {
  moduleId: string;
  entitlementKey: string;
  scheduledOperations: ReadonlySet<string>;
}

/**
 * The SKU flag the §4.3 gate demands for ONE invoke — `undefined` when it demands none.
 * One predicate, run by every place the gate lives (the Cloudflare coordinator, the
 * ScopeDO it hands the key to, the SQLite stub), so no adapter can be the lenient one.
 *
 * **The rule:** a module loads for a tenant only if the tenant holds its SKU flag. An
 * operation with no recorded binding (a bare `defineOperation`, tests and glue) is ungated.
 *
 * **The one exception (#1654): a module's own declared schedule, fired through the
 * system door.** All three must hold:
 *   1. the invoke came through the system door (`getSystemScope`, so `systemModuleId`
 *      is set) — a door with no route; no HTTP request, principal, connection or peer
 *      reaches it;
 *   2. the operation is bound by THAT module (`moduleId === systemModuleId`) — the system
 *      principal of one module never borrows the exception for another module's operation;
 *   3. the module declares that operation in its own `schedules` — a system-door invoke of
 *      any other operation is still gated, so a job run or a direct `getSystemScope` call
 *      is not widened.
 *
 * Why the SKU is not the switch there: a composed engine's schedule runs in the engine's
 * name, but the engine is loaded into the scope by the VERTICAL that composes it, and a
 * standard install grants the vertical's keys, not the engine's (meridian composes
 * `engine-absence` by call; its `absence/expire-stale` was refused on every install).
 * The schedule's authority is already the `system:<moduleId>` grant — seated only by
 * provisioning a scope with that module registered, holding exactly the permissions the
 * schedules declare, and pulled by the kill switch (#1666). "The grant IS the switch"
 * (#383) now holds for loading as well as for permissions. What does NOT change: every
 * user-reachable door — `getScope`, connector, capability, peer, impersonation — still
 * demands the operation's own key, so the engine's operations stay unreachable on an
 * install that does not hold the engine's SKU.
 *
 * The cost, stated: on a tenant whose SKU for a module lapses, that module's own declared
 * schedules keep running on scopes that still hold the system grant. Stopping them is the
 * schedule switch (`revokeFromSystem`, #1666), or archiving the scope.
 */
export function requiredEntitlementFor(
  operation: string,
  binding: OperationEntitlement | undefined,
  systemModuleId: string | undefined,
): string | undefined {
  if (!binding) return undefined;
  if (
    systemModuleId !== undefined &&
    binding.moduleId === systemModuleId &&
    binding.scheduledOperations.has(operation)
  ) {
    return undefined;
  }
  return binding.entitlementKey;
}

/**
 * Read a hostname row's stored `validation_records` — the DNS records Cloudflare
 * returned while a custom hostname was being issued.
 *
 * Tolerant on purpose, and the tolerance is the point. This column is the only part
 * of a hostname row that is not written by this platform: it is whatever the issuance
 * API handed back, stored verbatim. A bare `JSON.parse` here made one unparseable blob
 * anywhere in the fleet into a `SyntaxError` — which is not a `ZodError`, so the
 * control-plane's error mapper did not recognise it and answered a blank 500. That took
 * out every `listHostnames` that crossed the bad row, including the one on the deploy
 * path, so a cert-validation detail for one domain could stop unrelated verticals from
 * shipping.
 *
 * Cert-validation records are display data — the console renders them so an operator can
 * copy a CNAME. Nothing routes on them. So an unreadable blob degrades to "no records to
 * show" for that one hostname, and every other row in the page still maps. Both adapters
 * call this so neither can be the lenient one.
 */
export function parseValidationRecords(raw: string | null | undefined): DnsRecord[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DnsRecord[]) : [];
  } catch {
    // Malformed beyond reading. The row still describes a real binding; only its
    // copy-this-CNAME hint is lost, and `substrat hostnames verify` re-polls issuance
    // and rewrites the column with whatever the API says now.
    return [];
  }
}

/** Input to `ScopeAttachments.upload` (#473). Bytes ride here — NOT through
 *  `ScopeStub.invoke`, whose structured-clone pipe and per-scope serialization are
 *  exactly the wrong path for megabytes of JPEG (the issue's point). */
export interface AttachmentUploadInput {
  /** The owning entity — must be a declared `attachmentTargets` entityType. */
  entity: EntityRef;
  filename: string;
  contentType: string;
  visibility: Visibility;
  /**
   * The bytes: a buffer, or a `SizedByteStream` for a file too large to hold (#2498). A stream
   * goes to the blob store as it is read; its sha256 and size are taken on the way through, and
   * the row is written after the object, as for a buffer. Its declared length is the record's
   * `size`, and a stream that carries a different number of bytes lands nothing.
   */
  body: ByteBody;
}

/**
 * Input to `ScopeHost.redeemUploadLink`. No `visibility`: the link carries it, as it carries
 * the author. `entity` is what the URL named, and must be the link's own.
 */
export interface UploadLinkRedeemInput {
  entity: EntityRef;
  filename: string;
  contentType: string;
  body: Uint8Array;
  /**
   * #2315: the redeemer's own id for this redemption (the route reads `Idempotency-Key`). The
   * spend records its hash; a later redemption of the SAME link with the same key, the same
   * bytes and inside the link's lifetime plus `UPLOAD_LINK_REPLAY_GRACE_SECONDS` gets the stored
   * record back (`replayed: true`) and writes nothing. Without it, a spent link is 410 forever.
   */
  idempotencyKey?: string;
}

/** What `ScopeHost.redeemUploadLink` answers: the record, and whether it was stored by an earlier request. */
export type RedeemedUploadLink = AttachmentRecord & {
  /** Present only on a replay (#2315): the file was stored by the request that spent the link, and nothing was written now. */
  replayed?: true;
};

/**
 * The attachment surface a host mints per (principal, scope) — `attachmentTargets`
 * finally consumed (#473). Every method is gated INSIDE the platform by the declared
 * target's permission, checked as the ambient principal with the owning entity as the
 * per-entity ref (so entity-narrowed grants resolve): `readPermission` for list/open,
 * `writePermission` (default: the read key) for upload/remove, and a declared
 * `removePermission` admits a remove beside it (#3434). The metadata fact lands in
 * `_substrat_attachments` inside the scope's own database — under scope serialization,
 * with an `attachment.added`/`attachment.removed` spine event in the same transaction —
 * while bytes go straight to the per-tenant blob store, never through the scope pipe.
 */
export interface ScopeAttachments {
  upload(input: AttachmentUploadInput): Promise<AttachmentRecord>;
  /** Records for one entity, newest first. Gated by the target's readPermission. */
  list(entity: EntityRef): Promise<AttachmentRecord[]>;
  /** Record + bytes, or null for an id this scope does not know. Gated per entity. */
  open(attachmentId: string): Promise<OpenedAttachment | null>;
  /**
   * `open`, with the bytes as a stream that is never held whole (#2514). The same gate, checked
   * before the store is touched, and the same `null`; the integrity check moves to the stream (see
   * {@link OpenedAttachmentStream}).
   *
   * With `options.range` (#3139), only those bytes: the gate is the same, and the answer's `range`
   * says what was served (`openAttachmentByteStream` says how a slice is held to the record).
   */
  openStream(attachmentId: string, options?: AttachmentOpenOptions): Promise<OpenedAttachmentStream | null>;
  /**
   * Delete row (and event) first, then bytes; returns the removed record, null if unknown.
   * Gated by the target's write key, or its `removePermission` when it declares one (#3434).
   */
  remove(attachmentId: string): Promise<AttachmentRecord | null>;
  /**
   * Attachments whose EXTRACTED TEXT matches `term` (#1575), newest first, as records the
   * caller could `open`.
   *
   * Authorized BEFORE it matches: the owners the caller may read — the check `open` makes,
   * the target's `readPermission` on the owning entity — are decided from the scope and the
   * caller alone, and the match runs over those owners only, so an attachment the caller
   * cannot open neither appears nor takes a slot, however many there are. No count, no
   * score, no snippet, and newest-first rather than relevance order: each of those would
   * describe matches the caller may not see (`attachment-text.ts` says how). The term
   * grammar and the limit are `ctx.search`'s (`searchMatchExpression`, `searchLimit`);
   * a term too short to match throws `SearchTermTooShort`.
   *
   * A caller without scope-level read on a target type has that type's owners checked one
   * by one, at most `ATTACHMENT_SEARCH_OWNER_MAX` of them; past that the search throws
   * `forbidden` with reason `ATTACHMENT_SEARCH_TOO_MANY_OWNERS`, the same for every term.
   *
   * Only text that has been extracted matches: an upload is searchable once its
   * extraction job has run (`readAttachmentText` says where it is).
   */
  search(term: string, options?: AttachmentSearchOptions): Promise<AttachmentRecord[]>;
}

/** `ScopeAttachments.search`'s options. */
export interface AttachmentSearchOptions {
  /** Defaults to `DEFAULT_SEARCH_LIMIT`, capped at `MAX_SEARCH_LIMIT`. */
  readonly limit?: number;
}

/**
 * Narrow `listRoles` (control-plane.md §4.5 console item 4 — the permission
 * diff's runtime half).
 */
export interface RoleFilter extends ListPage {
  tenantId?: TenantId;
  /**
   * A module id, or 'vertical'. Both mean "declared in code" — see
   * `roleDefinition.source`. Filtering for operator-created roles is not
   * possible until something can create one.
   */
  source?: string;
}

/** Narrow `listTenants`: a page of the registry, optionally one manager's tenants only (D-80). */
export interface TenantFilter extends ListPage {
  /** The tenants this tenant provisioned: the directory's `provisionedByTenant`. */
  provisionedByTenant?: TenantId;
}

/** Narrow `listScopes` (control-plane.md §4.5 console items 1 and 6). */
export interface ScopeFilter extends ListPage {
  tenantId?: TenantId;
  /** One status or any of several — the console's All / Suspended / Archived tabs. */
  status?: ScopeStatus | ScopeStatus[];
  vertical?: string;
  /** #2995: the children of this scope only. A reap path lists those to reap before their parent. */
  parentScopeId?: ScopeId;
  /**
   * K-68 step 3f: with `vertical` and no tenant, a list of one app's installs is by default one that must not
   * lack an install, since its caller may act on an empty or a complete answer (delete a script, pass a gate,
   * refuse a push). A host that answers one app's installs from an index whose newest installs are registered
   * before their row lands there refuses such a read, as `unavailable`, while one is being added. A read that
   * only shows its answer, or tolerates one install missing until its next pass, names itself here
   * (`unsettled: 'reconcile progress'`) and is answered as it stands. A host that reads every scope row in one
   * place ignores it. A read that decides never sets it.
   */
  unsettled?: string;
}

/** `listFleetScopes`' filter: a whole fleet's, so no tenant and no app, and always a page. */
export interface FleetScopeFilter extends ListPage {
  status?: ScopeStatus | ScopeStatus[];
  limit: number;
}

/** One page of the fleet's scopes from the install indexes, and how old the oldest index it read is. */
export interface FleetScopePage {
  entries: Scope[];
  nextCursor: string | null;
  /** The oldest time any index read holds its tenants' rows as of; null where no index holds a tenant. */
  asOf: string | null;
  consistency: 'eventual';
  /** How many apps' indexes were read. */
  apps: number;
}

/**
 * A directory row that does not read as a `Scope`. Its ids as stored and the names of the
 * fields that did not parse, and nothing else of the row: the ids are what an operator needs to
 * find it, and its contents are not this report's to repeat.
 */
export interface UnreadableScopeRow {
  scopeId: string;
  tenantId: string;
  /** Top-level `Scope` field names that did not parse; `['row']` when the failure names none. */
  fields: string[];
}

/** What `HostAdmin.listScopesReadable` answers. */
export interface ScopeListing {
  scopes: Scope[];
  unreadable: UnreadableScopeRow[];
}

/**
 * Narrow the admin audit trail (control-plane.md §4.4/§4.5). Every field is a
 * conjunctive AND; omitting all of them reads the whole log, which is why `limit`
 * exists — the table is append-only and only grows.
 */
export interface AccessLogFilter extends ListPage {
  actor?: PlatformActorId;
  tenantId?: TenantId;
  method?: string;
  /**
   * Narrow by drain state: `false` selects rows not yet shipped to Tier 2, `true`
   * those already shipped. Omitted reads both.
   *
   * This exists for the drain itself — "the oldest rows that have not left yet" is
   * the only query it needs, and expressing it here keeps the sweep on the audited
   * `accessLog` seam rather than giving it a private read path into the table.
   */
  drained?: boolean;
}

/** Filter for `listIssues` (#1233). Bounded by `limit` only — see the verb's doc. */
export interface IssueFilter {
  status?: IssueStatus;
  operation?: string;
  code?: string;
  limit?: number;
}

/** What the sweep hands `recordSweepRun`. `id`/`at` are stamped by the adapter. */
export interface SweepRunInput {
  kind: SweepRunKind;
  /** The identity swept: a connection id, or `<scopeId>:<operation>` for a schedule. */
  unit: string;
  outcome: SweepRunOutcome;
  tenantId?: TenantId | null;
  scopeId?: ScopeId | null;
  vertical?: string | null;
  version?: string | null;
  operation?: string | null;
  /** The freshness row's event type (#1232) — its own dimension, never `operation`. */
  eventType?: string | null;
  /** The newest matching evidence at evaluation time (#1232); null = never observed. */
  observedAt?: string | null;
  connectionId?: string | null;
  error?: string | null;
  elapsedMs?: number | null;
  /** A `platform-request` row's drain totals (#1840); null on every other kind. */
  platformRequests?: PlatformRequestDrainTotalsEntry | null;
  /**
   * When the unit was actually swept. A DRAINED batch passes the pass time it
   * carried — the drain runs up to a cron window later, and stamping drain time
   * would skew every freshness read. Unset = now, the direct-write case.
   */
  at?: string | null;
  /**
   * The platform-intent id a drained batch arrived under — the dedupe key. The
   * adapters enforce UNIQUE (requestId, kind, unit) with an ignore-on-conflict
   * write (`SWEEP_RUNS_INTENT_INDEX`), so a replayed drain (a settle that failed in
   * transport, a partial batch re-run) writes nothing twice — while a schedule and
   * a freshness entry of one batch that derive the same unit are two rows (#1572).
   * Unset (the direct sweep path) dedupes nothing: NULLs are distinct under the
   * unique index, exactly as intended.
   */
  requestId?: string | null;
  /**
   * The sender says this entry changes nothing a reader needs when it repeats the unit's newest row
   * (a connector sweep's OK that landed nothing, with its times kept in the connection's attempt
   * marker), so an adapter may leave it unwritten for a while. Never stored; absent, it is written as
   * every entry is.
   */
  mayRepeat?: boolean;
}

/** Filter for `listSweepRuns` — cursor/order/limit exactly as `OpsFailureFilter`. */
export interface SweepRunFilter {
  kind?: SweepRunKind;
  /** The per-unit walk: last run and the recent-runs strip both start here. */
  unit?: string;
  outcome?: SweepRunOutcome;
  tenantId?: TenantId;
  scopeId?: ScopeId;
  vertical?: string;
  connectionId?: string;
  since?: string;
  until?: string;
  limit?: number;
  cursor?: string;
  /** Default 'desc' — the strip and "last run" both read newest-first. */
  order?: 'asc' | 'desc';
}

/**
 * One migration as the scope actually applied it (#1236) — the module it belongs
 * to, its version, and WHEN it ran. The instant is the fact nothing could read
 * before: a schema change is the most consequential thing that happens to a
 * scope, and until now its timing lived only in a row nobody selected.
 */
export interface AppliedMigration {
  moduleId: string;
  version: string;
  /** ISO instant the migration committed, or null for a row written before the column. */
  appliedAt: string | null;
  /** Rounded wall time in milliseconds; null for a migration applied before recording. */
  durationMs: number | null;
  /** SQLite data rows changed by the migration, excluding its journal stamp. */
  rowsChanged: number | null;
}

/**
 * What a failure path hands `recordOpsFailure`. `id`/`at` are stamped by the
 * adapter (ULID + now), everything else by the transport at the catch site.
 */
export interface OpsFailureInput {
  actor: PlatformActorId;
  /** Semantic where the route knows it (`deploy.upload`), `METHOD /route/:path` otherwise. */
  operation: string;
  stage?: string | null;
  tenantId?: TenantId | null;
  scopeId?: ScopeId | null;
  vertical?: string | null;
  /** The version-registry id the failure happened under — the signals `version` dimension (#1231). */
  version?: string | null;
  /** The HTTP status the failure was answered with (or carried from upstream). */
  status?: number | null;
  /** WHO refused (#1233) — from `attributeFailure` at the catch site, never re-derived from the message. */
  origin?: PlatformRequestFailureOrigin | null;
  /** The taxonomy code when the refusal was one of ours — the fingerprint's error shape. */
  code?: ErrorCode | null;
  message: string;
  /** The upstream provider's trace reference, when the message carried one. */
  reference?: string | null;
  /**
   * #2540: the failure's own text, when `message` is only what the request was answered. A row
   * filed under a tenant is read back by that tenant, so a host given `detail` on one writes it on
   * a second row with no tenant under the same `reference`, which only staff read, and counts the
   * failure once: the issue takes `detail` as its last message, owned as the platform's (the row it
   * copies), so a subject erasure reaches it on an id match. Ignored on a row with no tenant, whose
   * `message` is staff's already. A tenant-readable row never carries an upstream trace handle: a
   * writer keeps one only at the start of this text (`withUpstreamReference`; `referenceInText`).
   */
  detail?: string | null;
  /**
   * Write nothing, and count nothing on the issue, when the ledger already holds a row with this one's
   * operation, stage, code, scope, app and version (`OPS_FAILURE_HELD_SQL`). Judged inside the write, so
   * callers that meet leave one row between them, which a read and then a write does not. The row's retention
   * ends it. Only for a row with no tenant: ignored on any other.
   */
  once?: boolean;
}

/** How long a recorded copy move owns its pending entries before a sweep may settle them (#1722). */
export const SCOPE_COPY_LEASE_MS = 30 * 60_000;

/** Which end of a copy move a script is (#1722). Null on an entry recorded without one. */
export type ScopeCopyRole = 'source' | 'destination';

/**
 * A copy move's confirmation, written with the bind that routes the scope onto its destination
 * (#1722). The bind lands only while every entry of the move is still pending, leased to the move
 * (no sweep has claimed it) and inside its lease; in the same write the destination entries
 * settle `done` (the route reaches them) and the source entries settle as the `source` field
 * says, with `sourceMarker` as the marker a later fenced wipe expects.
 */
/** What it did not hold still (`MoveUnheld`) goes on the bind's row in the admin log. */
export interface ScopeCopyMoveConfirmation extends MoveUnheld {
  moveId: string;
  source: 'eligible' | 'retained';
  sourceMarker?: { loadStamp: string | null; revision: string | null };
  /** The bind lands only before this instant, inside the lease too: what a move that holds both stores still names (`MOVE_FLIP_MS`). */
  notAfter?: string;
  /**
   * The move holds its mark (`HostAdmin.markScopeMove`), judged in the write that routes the scope: the bind then
   * lands only while the mark of `moveId` still stands in the store the row is written to, and ends it. So a bind that comes
   * after its mark was released, ran out, or was left on the other side of a directory cut-over changes nothing.
   */
  marked?: true;
}

/** Directory inventory of one script's copy of a scope (#1722). */
export interface ScopeScriptCopy {
  tenantId: TenantId;
  scopeId: ScopeId;
  scriptRef: string;
  moveId: string;
  /** `stranded` (#5537): a copy a reap could not wipe, kept named; no live copy (`isLiveCopyState`). */
  state: 'pending' | 'eligible' | 'retained' | 'kept' | 'done' | 'stranded';
  loadStamp: string | null;
  revision: string | null;
  role: ScopeCopyRole | null;
  /** Until when the pending entry belongs to its move (or to the sweep that claimed it). */
  leaseUntil: string | null;
  /**
   * #5537: on a stranded entry, the storage class of the script it is in (the class its version's manifest
   * binds `SCOPE` to). Absent on every other entry, and where the class could not be read.
   */
  strandedClass?: string;
}

/** One staff resolution of a kept copy (#1722), as `recordKeptCopyResolution` logs it. */
export interface KeptCopyResolution {
  /** `discard` wiped the kept copy; `restore-forward` restored it over the live store, then wiped it;
   *  `release` cleared the marker of a kept copy that is the live store after all. */
  action: 'discard' | 'restore-forward' | 'release';
  /** The script that held the kept copy. */
  script: string;
  /** The script the scope routes to, which a restore forward replaced; null for a discard. */
  liveScript: string | null;
  /** When the copy was kept, from its marker; null for a store a move had left, which carries none. */
  keptAt: string | null;
  /** The kept copy's write revision the operator acted on. */
  revisionBefore: string | null;
  /** The write revision of the store the resolution changed, after it. */
  revisionAfter: string | null;
  /** What was there, counted, of a copy that was let go without being marked as kept. */
  tables?: readonly { name: string; rows: number }[];
  /** How many rows of sign-in records went with it, where it had some. */
  signInRecords?: number;
  /** Of such a copy: a row is written before the wipe, and one of how it ended after. `started` alone is an answer that was lost. */
  outcome?: 'started' | 'discarded' | 'not-discarded';
}

/** What a `deleteSnapshot` may say about itself (#5537). */
export interface DeleteSnapshotOptions {
  /** A person chose to delete the fork without a copy of it, and why. Written into the audit entry. */
  withoutCopy?: { reason: string };
}

/** Filter for `listOpsFailures` — cursor/order/limit exactly as `AuditLogFilter`. */
export interface OpsFailureFilter {
  tenantId?: TenantId;
  scopeId?: ScopeId;
  vertical?: string;
  /** The version-registry id — what the release-health read narrows by. */
  version?: string;
  operation?: string;
  /** The taxonomy code — what an issues-style grouping narrows by (#1233). */
  code?: string;
  /** The exemplar walk (#1233): every recorded row in one issue's group. */
  fingerprint?: string;
  /** Exact match — the lookup a CI log's `reference = <id>` line lands on. */
  reference?: string;
  /**
   * #2540: with `reference`, also every pair whose row with no tenant names `reference = <reference>`
   * in its text (an upstream trace handle, which a withheld failure keeps only there), both rows of
   * it. Staff's search: the text it matches is staff's, so a confined read never sets it.
   */
  referenceInText?: boolean;
  since?: string;
  until?: string;
  limit?: number;
  cursor?: string;
  /** Default 'desc' — an operator asks "what broke lately", not "what broke first". */
  order?: 'asc' | 'desc';
}

export interface AuditLogFilter {
  tenantId?: TenantId;
  scopeId?: ScopeId;
  actor?: PlatformActorId;
  /**
   * K-68 step 3f: one app's rows, by the row's own `vertical` (a scope's lifecycle rows carry its app).
   * With `action: 'provisionScope'` it answers what was installed of the app and when.
   */
  vertical?: string;
  /** One action or any of several. */
  action?: AdminAction | AdminAction[];
  /** Inclusive lower / exclusive upper bound on `at` (ISO 8601). */
  since?: string;
  until?: string;
  /**
   * Page size. Unset means unbounded — kept as the default because the read is
   * `AdminLogEntry[]`, and a silent cap would let a caller mistake a truncated
   * page for the whole log. The console always passes one. (The log is never
   * swept — it is the compliance witness, control-plane.md §4.4/§4.8 — so the
   * bound against dumping an ever-growing table lives on the HTTP read surface,
   * `GET /admin-log`, which DEFAULTS a page rather than leaving it unbounded.)
   */
  limit?: number;
  /**
   * Page anchor: the `id` of the last entry of the previous page. Entries are
   * returned strictly after it in `asc` order, strictly before it in `desc` —
   * ULID order is chronological, so the cursor is the entry id itself and needs
   * no separate encoding. There is no `nextCursor`: it is `entries.at(-1)?.id`.
   */
  cursor?: string;
  /**
   * Default 'asc' — oldest first, preserving the ordering the log shipped with.
   * The console reads 'desc'.
   */
  order?: 'asc' | 'desc';
}

/**
 * What an import answers. `skippedObjects`: a copy (a fork, a preview, a snapshot) is never the only
 * data, so it goes ahead past an object of the source's it cannot put back, a trigger that writes,
 * and names each here and in its admin row.
 */
export type ImportAnswer = (StoreErasureReplay & { readonly skippedObjects?: readonly string[] }) | { readonly skippedObjects: readonly string[] };

export interface ScopeHost {
  /**
   * The same host, with every admin-log row written through it — by `admin` or by a
   * host-level write such as `provisionScope` — carrying `onBehalfOf` (#977). `actor`
   * stays the credential that executed: a service acting for a signed-in person is
   * recorded as both, not as whichever one the transport happened to hold. The view
   * is independent, so two concurrent requests attributed to different people never
   * see each other's person.
   *
   * Optional so a host that predates it still satisfies the interface; a transport
   * that finds it absent writes unattributed rows, which is what every row was before.
   *
   * A view of the host knows nothing of any event: an executor handler attributes from the
   * `admin` it is handed instead (`HostAdmin.attributed`), which keeps its `causedBy`.
   */
  attributed?(onBehalfOf: OnBehalfOf): ScopeHost;
  /**
   * The same view, its rows also naming `options.causedBy` as the event they are the effect
   * of (K-22, #2055).
   *
   * @deprecated since #2069: an executor handler attributes from the `admin` it is handed —
   * `admin.attributed(onBehalfOf)` — which carries its event by construction. This form needs
   * the event passed again, and a handler that forgets writes `causedBy` NULL with nothing
   * failing. It stays because it shipped, and because it is how the membership executor still
   * attributes on a host whose handed admin predates `HostAdmin.attributed`.
   */
  attributed?(onBehalfOf: OnBehalfOf, options?: { causedBy?: string }): ScopeHost;
  /**
   * Mint a capability stub for a principal. Validates the (tenantId, scopeId)
   * pair against the directory — a mismatched pair fails closed (K-3), it never
   * resolves to another tenant's scope. `options` attaches harness-level
   * observers (`ScopeStubOptions`); they carry no authority and change nothing
   * about what the stub may do.
   */
  getScope(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: PersonScopeOptions,
  ): Promise<ScopeStub>;

  /**
   * Mint a stub that ACTS AS a principal, with the staff actor preserved (K-42,
   * #868) — the supported way to see what a named person sees.
   *
   * A fourth door beside the principal, connection and system ones, and a door
   * rather than a flag on `getScope` for the reason each of those is: what
   * differs is the AUTHORITY, and an authority that arrives as an optional
   * parameter on the ordinary path is one a caller can forget to consider.
   *
   * The session was opened through `HostAdmin.beginImpersonation`, which recorded
   * it in the admin log first — so by the time a stub exists there is already a
   * durable row saying who acquired the ability to act as whom, and why. This
   * door re-reads the session and refuses an ended, expired or wrong-scope one
   * (K-3's fail-closed pair check), and every `invoke` through the returned stub
   * re-reads it again: a capability that outlived its time box is not time-boxed.
   *
   * Inside, the operation is ordinary. Permission checks answer about the
   * IMPERSONATED principal against the ordinary checker — there is no override
   * branch, exactly as there is none for `system:<moduleId>` — while the outbox,
   * the denial log and the platform-intent journal each keep both actors. A
   * `read-only` session additionally refuses the effecting verbs and its
   * transaction is rolled back rather than committed.
   */
  getImpersonatedScope(
    session: ImpersonationSessionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: ScopeStubOptions,
  ): Promise<ScopeStub>;

  /**
   * Mint a stub for one scope store (#2207). A door of its own, beside `getScope`:
   * `ScopeStubOptions` carries no authority, and a store is not a flag on that bag.
   *
   * The host checks the (tenant, scope) pair the way `getScope` does, then builds
   * the object name itself. `binding` is the declaration. The vertical does not
   * choose the tenant, the scope, or the vertical slug that go into the name.
   *
   * `options` carries no authority (#2245). Each invoke is recorded on the
   * request now running — binding, operation, outcome, duration, never the input —
   * with nothing passed by the vertical (RFC §6). `onStoreCall`, when passed, is
   * heard instead. A call made where no request is current is not logged.
   *
   * #2995: this is a direct request, so a child whose type accepts `parent` only refuses it
   * (`forbidden`), as `getScope` does. Its store is reached through `getChildScopeStore`.
   */
  getScopeStore(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
    binding: string,
    options?: ScopeStoreStubOptions,
  ): Promise<StoreStub>;

  /**
   * The store half of the child door (#2995, K-64): a stub for one of a CHILD's stores, minted for
   * host code of its parent, beside `getChildScope`. K-64's store rule holds unchanged: host code
   * first invokes an operation in the child through `getChildScope`, which checks the person's own
   * key in the child and mints the proof there; this door then spends that proof on the child's own
   * queue before it calls the store. A store call to a sibling (#2407) is not allowed: reach follows
   * the parent link.
   *
   * It checks what `getChildScope` checks, before anything else: the caller's scope is the child's own
   * parent in the same tenant (`not_found` otherwise), the child's type accepts `parent`, the parent
   * is active, and the child's lifecycle gates. Then it is `getScopeStore`'s door, with the proof
   * redeemed as `caller.actor`'s person. For the app as itself (K-64), where the child's type accepts
   * `app`, the proof is one `actor.moduleId`'s system door minted in the child, checked against that
   * module's own `system:` grants there; such a call carries no person's token. It grants nothing: a
   * proof minted by anyone else, or in any other scope, is refused as it is at the direct door, and the
   * direct door spends no proof the app minted.
   *
   * OPTIONAL, like `getChildScope`: a caller feature-detects it.
   */
  getChildScopeStore?(
    caller: ChildScopeCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    binding: string,
    options?: ScopeStoreStubOptions,
  ): Promise<StoreStub>;

  /**
   * The entry scope-lifecycle transition (control-plane.md §4.2): idempotent,
   * journaled, audited. Requires an existing ACTIVE tenant — a scope with no
   * tenant record is the "tenant is an FK string" hole §4.1 closes, so it fails
   * closed. Jurisdiction is fixed here forever (K-7).
   */
  provisionScope(actor: PlatformActorId, input: ProvisionScopeInput): Promise<void>;

  /**
   * Mint (or idempotently re-resolve) a **per-tenant relational store** and return the
   * platform-minted handle (#301). The platform — never the vertical — does this, because
   * on Cloudflare it holds the credential that creates a D1 (D-34); the vertical only ever
   * OPENS what it is handed (`openTenantStore`). Idempotent: called again for the same
   * (tenant, vertical, binding) it returns the existing store's handle rather than minting
   * a second one, so a retried provision cannot orphan a database.
   *
   * The returned `handle.ref` is opaque — a D1 `database_id` on Cloudflare, a per-tenant
   * `.sqlite` path token on the pure adapter — and is what closes the ownership gap a
   * bundle-chosen id left open (self-serve-deploy.md §4): the id is minted here, not declared.
   */
  provisionTenantStore(
    actor: PlatformActorId,
    input: TenantStoreProvisionInput,
  ): Promise<TenantStoreHandle>;

  /**
   * Open a per-tenant relational store the platform minted (#301) for reads/writes — the
   * request-time and provision-time reach the vertical uses (e.g. to run its OWN store
   * migrations against a freshly-handed store before the provision callback returns,
   * preserving the K-31 fail-closed/idempotent/retry ready-gate). Takes the opaque handle
   * from `provisionTenantStore`; never parses `ref` in vertical code.
   */
  openTenantStore(handle: TenantStoreHandle): TenantRelationalStore;

  /**
   * Mint (or idempotently re-resolve) a **per-tenant blob store** (#473) — the byte home
   * for the attachment surface. Same ownership story as `provisionTenantStore`: the
   * platform holds the credential that creates an R2 bucket (D-34), the builder declares
   * only the NEED (`runtimeNeeds.blobStores`), and the returned `handle.ref` is opaque —
   * an R2 bucket name on Cloudflare, a per-tenant directory token on the pure adapter.
   * Idempotent on (tenant, vertical, binding) via the blob-store ledger.
   */
  provisionBlobStore(
    actor: PlatformActorId,
    input: BlobStoreProvisionInput,
  ): Promise<BlobStoreHandle>;

  /**
   * Mint the attachment surface for a principal on a scope (#473) — the runtime consumer
   * of the manifests' `attachmentTargets`. Same fail-closed (tenantId, scopeId) gate and
   * lifecycle checks as `getScope`; the returned surface carries the ambient principal, so
   * every read is `check(target.readPermission, entity)` — proof path included — before a
   * single byte is served, and every mutation checks the target's write key the same way.
   *
   * Bytes never ride the structured-clone invoke pipe through the scope's strict
   * serialization. Metadata facts go inside the scope (serialized, transactional, spine
   * event included); bytes go to the per-tenant blob store the platform minted. Throws when
   * no blob store is configured/provisioned for the scope's vertical rather than pretending
   * — the K-31 fail-closed posture.
   *
   * @deprecated Take the files from the stub the door minted: `(await host.getScope(principal,
   * tenantId, scopeId)).attachments?.()` (#3140). A bare `principal` argument lets any code
   * holding the host read and remove files as anyone; the stub path cannot be spoofed that way.
   * Kept, unchanged, until the next major, which drops it from the public host surface.
   */
  attachments(
    principal: PrincipalId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ScopeAttachments>;

  /**
   * Attachments as a registered module's system principal, `system:<moduleId>`: host code (a
   * job, a vertical's harness) reaching files with the same target gate a person meets, without
   * borrowing a person's identity or sending bytes through invoke.
   *
   * - `open` is gated by the target's `readPermission`.
   * - `remove` (#3434) is gated as a person's remove is: the target's write key, or its
   *   `removePermission` when it declares one. A retention schedule deletes a file this way,
   *   and the `attachment.removed` event is attributed to the module rather than to a person
   *   who removed nothing. The row and the event commit first, then the bytes are deleted.
   *
   * The module holds keys only through `schedules[].permissions` (`grantToSystem`), so what it
   * may remove shows in the permission diff. The schedule kill switch refuses every verb, as it
   * refuses a system invoke.
   * - `openStream` (#3752) is `open`'s gate, the bytes as they are read.
   * - `upload` (#3752) writes the module's OWN file, a container pass's output: gated by the
   *   target's write key as `system:<module>`, authored by the module (`createdBy` is
   *   `{"system":"<module>"}`), and `attachment.added` attributed to it. A job's keys are its
   *   declaration's `permissions` (`JobDeclaration.permissions`), seated like a schedule's.
   *
   * List is not exposed: a module picks the file it acts on by id.
   */
  getSystemAttachments(
    moduleId: ModuleId,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<SystemAttachments>;

  /**
   * Open the attachment a DOWNLOAD link names (#3139), as the principal who minted it: the link is
   * resolved (`resolveDownloadLink`), and the file is then opened through `attachments(minter, …)`,
   * so the target's `readPermission` is checked as them on every request. `not_found` for a secret
   * that names nothing or names another file; `conflict` with reason `download_link_gone` for one
   * that expired or was revoked; `null` for a file removed since the mint. `options.range` is read
   * as `openStream` reads it. The mint is `ctx.attachments.mintDownloadUrl`.
   *
   * Optional: a host that has not wired the link table says so by leaving it out, and
   * `mountDownloadLinkRedeem` answers `unavailable` over one.
   */
  openDownloadLink?(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    attachmentId: string,
    options?: AttachmentOpenOptions,
  ): Promise<OpenedAttachmentStream | null>;

  /**
   * Look an upload link up WITHOUT spending it, so the route can refuse an oversize body or a
   * wrong type before it reads a byte. `not_found` for a secret that names nothing (and for
   * one that cannot be ours); `not_found` with reason `upload_link_wrong_target` when `target`
   * is given and the link was minted for another, judged before its state, so a wrong path is
   * the same 404 for a pending link and a spent one; `conflict` with reason `upload_link_gone`
   * for one that is used, expired or revoked. The mint is `ctx.attachments.mintUploadUrl`.
   *
   * Optional, like `getCapabilityAttachments`: a host that has not wired the link table says so
   * by leaving it out, and `mountUploadLinkRedeem` refuses to mount over one.
   */
  inspectUploadLink?(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    target?: EntityRef,
    idempotencyKey?: string,
  ): Promise<UploadLinkView>;
  /**
   * Redeem an upload link: write the bytes as ONE attachment, AS the principal who minted the
   * link — the target's `writePermission` is checked as them now, they are the author, and
   * `attachment.added` is emitted exactly as for any upload. The link is spent in the same
   * transaction as the attachment row, so a redemption that fails anywhere leaves it unspent;
   * the size and the type are the LINK's to refuse (`validation_failed`, reasons
   * `upload_link_too_large` / `upload_link_type_refused`) and a link used by another request
   * first is `conflict` / `upload_link_gone`. The bytes are written to the blob store before
   * the row, as an upload's are, and removed again if the row is refused.
   *
   * #2315: with `input.idempotencyKey`, a link spent by a redemption that carried the same key
   * is a REPLAY — `inspectUploadLink` with that key answers the view instead of 410, and this
   * answers the stored record with `replayed: true` once the body matches it by size and
   * SHA-256 (`conflict` / `upload_link_replay_mismatch` when it does not). A replay puts no
   * bytes, writes no row and emits nothing. A retry that races the first request and loses the
   * spend has its own bytes removed and is answered as a replay too.
   */
  redeemUploadLink?(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    input: UploadLinkRedeemInput,
  ): Promise<RedeemedUploadLink>;

  /**
   * One orphan-sweep pass over a scope's attachment bytes (#2314): delete the objects under the
   * scope's attachment prefix that no `_substrat_attachments` row names, once they are older than
   * the grace period and the scope is clear of its restore fence. The scope tombstones each id
   * before its object is deleted, and the attachment insert refuses a tombstoned id, so a row
   * that commits never loses its bytes (`sweepOrphanAttachments`, attachment-sweep.ts).
   *
   * Platform-only, and judged by THIS host's copy of the scope: only an active primary of
   * `tenantId` that this host holds is swept, and anything else refuses (`conflict`), as does a
   * scope with an unsettled copy in another script. On a host whose scopes live in several
   * deployments, the caller asks only the deployment serving the scope. The age floor and the
   * fence are judged against the host's own clock, never the caller's.
   * Optional: a host that has not wired the sweep leaves it out.
   */
  sweepOrphanAttachments?(tenantId: TenantId, scopeId: ScopeId, request?: OrphanSweepRequest): Promise<OrphanSweepReport>;

  /**
   * Provision a NEW scope and load a `ScopeDump` into it — the write side of
   * `exportScope` and the fork primitive (docs/architecture/preview-and-snapshots.md §3):
   * a preview/snapshot is a fresh scope carrying a copy of another's data.
   *
   * The new scope's schema, rows, AND migration frontier come from the dump verbatim
   * (drop-then-replay) — NOT from running the vertical's migrations. A fork must be a
   * faithful copy at the *source's* frontier, which is the whole point: you can then
   * bind a different version and roll ITS migrations forward on the copy, forward-only
   * law intact (§4). Provisions → loads → activates, so the result is a ready scope.
   *
   * Same `PlatformActorId` and audit as `provisionScope`, and it inherits its
   * fail-closed tenant gate (the dump's own `tenantId`/`scopeId` are provenance, never
   * the authority — `input` says where the copy lands).
   *
   * A host with scope stores re-erases every tombstoned subject in the copy's store part before it
   * serves, as `restoreScope` does (#2207, `replayStoreErasures`): the target's marks and the dump's
   * source's. The result is that replay, or nothing when nothing was re-erased and nothing is missing. An
   * incomplete replay is reported in it (`storeErasureIncomplete`) and in the admin row, never thrown.
   */
  importScope(
    actor: PlatformActorId,
    input: ProvisionScopeInput,
    dump: ScopeDumpInput,
  ): Promise<ImportAnswer | void>;

  /**
   * Load a `ScopeDump` into an EXISTING scope in place — the restore/backout half of
   * `exportScope` (preview-and-snapshots.md §8). Same drop-then-replay as a fork: the
   * dump's schema, rows AND migration frontier replace the scope's wholesale, so a
   * restore rewinds data faithfully and the forward-only migration law still holds on
   * the next bind (newer migrations roll forward from the dump's frontier).
   *
   * Refuses an unknown scope — restore never creates one; that is `importScope`. The
   * dump's own `tenantId`/`scopeId` are provenance, never the authority: the caller
   * says where it lands. Audited as `restoreScope` with the dump's provenance.
   *
   * `opts.sourceScopeId` (#1869) is a separate hint for the grant re-point ONLY: the scope the
   * uploaded file says it came from, when the dump's own `scopeId` was set to something else.
   * The dump's `tenantId`/`scopeId` are left exactly as they are for everything else.
   *
   * A host with scope stores then re-erases every tombstoned subject (#2207,
   * `replayStoreErasures`): the target's marks, and the source's (`sourceScopeId`, else the
   * dump's `scopeId`) when the source is a scope of this tenant on this host. An unknown
   * source never refuses the restore; the result says `storeErasureSourceUnknown`. With nothing
   * re-erased and nothing missing (no store here, or no tombstone that applies) it returns
   * nothing, as a restore always did.
   *
   * A dump that does not say which indexes and triggers a module table had, or whether it holds the
   * views the migrations its journal names make, or that names an object a load cannot put back, is
   * refused before anything is dropped, naming them (`loadSchemaLoss`).
   * `opts.acceptSchemaLoss` is a person's way past it in an emergency, never a default: the load goes
   * ahead and the admin row records the reason. Every load's admin row names what the scope held
   * that the dump does not; for a scope another deployment serves, that is read from
   * `opts.servingObjects`, since this host's own copy is not what is being replaced.
   *
   * `opts.acceptEmptyCells` changes nothing in the load: the caller has already made those cells NULL, on a
   * person's word, and the admin row records the reason and the columns. A dump still holding one is refused.
   */
  restoreScope(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    dump: ScopeDumpInput,
    opts?: RestoreScopeOptions,
  ): Promise<StoreErasureReplay | void>;

  /**
   * Snapshot a scope — fork its current data into a new scope and return that scope's
   * id. A thin composition of `exportScope` + `importScope` (preview-and-snapshots.md
   * §3): the new scope is `kind: 'archive'` by default, carries fork provenance
   * (`forkedFrom`/`forkedAt`), and is bound to the SOURCE's current version so it is a
   * runnable copy at the same frontier — a true "the scope as it was", not loose data.
   *
   * This is the primitive behind a manual "Snapshot" and behind `bindScopeVersion`'s
   * `snapshot` option (the automatic fork-before-promote). It provisions a scope in the
   * same tenant + jurisdiction as the source.
   */
  snapshotScope(
    actor: PlatformActorId,
    tenantId: TenantId,
    scopeId: ScopeId,
    opts?: { kind?: string; expiresAt?: string },
  ): Promise<ScopeId>;

  /**
   * Reap a fork — delete its storage AND its directory row (preview-and-snapshots.md
   * §3/§9). The one sanctioned hard delete on the platform, and deliberately narrow:
   * it REFUSES any scope whose `forkedFrom` is null. A fork is an ephemeral copy —
   * its deletion reclaims storage and PII without touching spine history; every
   * primary scope keeps the platform's tombstone-only rule (`archiveScope` et al).
   *
   * Removes, in order: the scope's hostname bindings (a reaped preview URL must stop
   * resolving), the directory row, and the scope's own storage (the DO's SQLite / the
   * adapter's file). Audited as `deleteSnapshot` with the fork's provenance in the
   * entry, so the log records what was reaped and where it came from. `withoutCopy` (#5537) says a
   * person chose to delete it although no copy could be taken, and the entry keeps their reason.
   */
  deleteSnapshot(actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, opts?: DeleteSnapshotOptions): Promise<void>;

  /** Enforcement-input writes: roles, assignments, grants, membership. */
  readonly admin: HostAdmin;

  /** Register a module: validates the manifest, applies migrations lazily per scope. */
  registerModule(registration: ModuleRegistration): void;

  /**
   * K-82: whether this host's scopes declare their roles their own, so a membership executor may be
   * mounted at `level: 'scope'` on it. Absent, or false, on a host that does not.
   */
  declaresOwnRoles?(): boolean;

  /**
   * Register an executor for an event type (K-22 §4.2). Host code, not module code:
   * `id` names the delivery target in the kernel's at-least-once journal, the same
   * way a module id does for a consumer, so an executor is redelivered until it
   * succeeds and never runs twice for one event once it has.
   *
   * Executors are dispatched **inline after commit**, with the outbox as the
   * durability and retry backstop. The contract stays eventually consistent — that
   * is what makes it correct under crash — but the common case completes inside the
   * originating request, so "requested but not yet effected" is a rare-case fallback
   * rather than the normal experience.
   *
   * **A failing handler never fails the operation** (#100). The operation already
   * committed; the delivery did not. Those are different facts, and reporting the
   * second as the first told a caller their work had been rolled back when it had
   * not. A failure is retried with backoff, dead-lettered at `maxAttempts`, and
   * surfaced through `drainDue`/`executorDeadLetters` — never thrown at whoever happened
   * to be holding the request.
   *
   * **Never on a scope that is not primary** (#2005). A fork, a snapshot or a preview causes
   * no outbound effects, so its deliveries are journaled terminal with `INERT_SCOPE_REASON`
   * (counted in `ExecutorDrainReport.inert`) and no handler — executor or connector — runs.
   */
  registerExecutor(
    id: string,
    eventType: string,
    handler: ExecutorHandler,
    retry?: ExecutorRetryPolicy,
  ): void;

  /**
   * A scope stub whose authority is a CONNECTION rather than a person (#97).
   *
   * This is the inbound half of the connector seam: the path by which a
   * provider's callback, or a poll of a provider's state, writes back into a
   * scope. `getScope` demands a `PrincipalId` and a provider is not one, which
   * is why a connector could dispatch a document and then not record that it
   * had — and why an at-least-once retry would send a second copy.
   *
   * **Authority is inherited, not re-declared.** A connection is keyed
   * (tenant, vertical, provider), so this refuses any scope outside that
   * tenant, and any scope not running that vertical. What the connection may
   * then DO is an ordinary permission check against `connection:<id>` grants —
   * one enforcement path, one place to read, one way to revoke.
   *
   * `ctx.principal` on the resulting stub carries the connection id so the type
   * holds, but it is **not a person**: an operation invoked this way should read
   * the event actor (`{ connection }`), and a module that attributes domain
   * data to `ctx.principal` will be recording a connector.
   *
   * `of` names the connection's tenant (`ConnectionOfTenant`, K-68).
   */
  getConnectorScope(connectionId: ConnectionId, scopeId: ScopeId, of?: ConnectionOfTenant): Promise<ScopeStub>;

  /**
   * The attachment surface for a CONNECTION on a scope (#476) — the connector's
   * door to `attachmentTargets`, the mirror of `getConnectorScope` for bytes.
   *
   * A connector runs sanctioned egress (it holds the provider credential), so it
   * is the only code that can fetch a provider artifact — the sealed signed PDF a
   * signing flow leaves at the provider, a document a webhook references. Landing
   * those bytes is exactly what `attachments()` does, but that surface is minted
   * per `PrincipalId` and a connection is not a person; and bytes cannot ride
   * `getConnectorScope`'s `invoke` (the structured-clone pipe #473 exists to
   * bypass). This is the missing seam: the same `ScopeAttachments` surface, but
   * every gate checked as the connection.
   *
   * **Same inheritance and enforcement as `getConnectorScope`.** Refuses a scope
   * outside the connection's tenant or not running its vertical; every
   * upload/remove is gated by the target's `writePermission` and every read by its
   * `readPermission`, checked against `connection:<id>` grants — so a connection
   * lands an attachment only where it was granted the write key (it appears in the
   * permission diff like any grant). `createdBy` on the record is the connection,
   * not a laundered principal. Throws when no blob store is provisioned for the
   * scope's vertical, exactly like `attachments`.
   */
  getConnectorAttachments(
    connectionId: ConnectionId,
    scopeId: ScopeId,
    /**
     * Build the surface for ONE delivery (#726 remedy B). When set, `open` is admitted
     * by ownership of the entity this event names — resolved against the scope's own
     * spine, never taken on the caller's word — instead of by a standing grant. Absent
     * (the return path, a poll driver) the ordinary permission check applies.
     */
    forEvent?: { eventId: string },
    /** The connection's tenant (`ConnectionOfTenant`, K-68). */
    of?: ConnectionOfTenant,
  ): Promise<ScopeAttachments>;

  /**
   * What this scope's own tuples say a connection may do (#726 gap 1).
   *
   * Every other authority in the model is inspectable from where the vertical sits:
   * the permission surface is diffed at promote, role tuples are readable from the
   * scope, entitlements and identity links are projected and read back locally. A
   * connection's grants were the exception — writable from the platform, readable only
   * with staff access to the control plane — and they are the authority behind the one
   * actor that is not a person. #716 found `protocol:attach` missing from the demo
   * Scrive connection after months of silently failing the sealed-copy landing; nothing
   * in the deployment could have answered the question that would have caught it.
   *
   * **The scope's own answer, not the directory's.** These are the delivered
   * `connection:<id>` / `granted:<perm>` tuples — the same rows the permission checker
   * reads, so what this returns is what would actually be enforced here, including a
   * scope whose delivery is behind the directory. The directory's view is a different
   * fact and lives on `HostAdmin`; a caller asking "may this connection act HERE" wants
   * this one.
   *
   * Live grants only: revoked tuples are tombstoned rather than deleted (K-21) and
   * expired ones are past their `expires_at`, and neither would be enforced, so neither
   * is reported.
   */
  connectionGrantsInScope(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ProjectedConnectionGrant[]>;

  /**
   * A scope stub whose authority is a MODULE acting on a timer (#383) — the
   * scheduler's door, the mirror of `getConnectorScope`.
   *
   * This is how a declared schedule invokes an operation on a scope without
   * signing in as a person. `getScope` demands a `PrincipalId`; a schedule is not
   * one, and modelling it as a human is exactly the attribution laundering #97
   * refused — after a night's run the audit log could not tell the scheduler from
   * an admin who sat down at 03:00.
   *
   * **Authority is inherited, not re-declared.** The stub refuses any scope not
   * running `moduleId`'s vertical, and any scope that is not `active`. What it may
   * then DO is an ordinary permission check against `system:<moduleId>` grants —
   * one enforcement path, `ctx.check` stays the single gate, no bypass. Events it
   * emits are stamped `{ system: moduleId }`. `ctx.principal` carries the module id
   * so the type holds, but it is **not a person**.
   *
   * **It is the one door for that authority** (#1834). A schedule's fire and a job run's
   * `pass.scope()` both act through it, and so does `getSystemAttachments`. On the hosted adapter it
   * also refuses (`forbidden`) a module a PITR rewind holds off (#1819), at every call it makes,
   * not only when it is opened: each call is pinned to the scope instance the door checked, and
   * a call landing on a restarted one (a rewound scope always is) is checked again first.
   */
  getSystemScope(moduleId: ModuleId, tenantId: TenantId, scopeId: ScopeId): Promise<ScopeStub>;

  /**
   * The CONSUMER half of a cross-vertical edge (#1705): hand this scope a batch another
   * vertical exported, read by `HostAdmin.readExportedEvents` in the producer's scope.
   *
   * Platform-called, never module- or HTTP-reachable. `batch.source` is the producer as the
   * platform resolved it from its directory. Nothing a vertical sent decides it.
   *
   * - **Applied under a compare-and-set** on this scope's watermark for the source. If it is
   *   not `batch.after`, nothing runs and the answer is `stale`. An overlapping pass cannot
   *   move the watermark backwards.
   * - **Each (event, module) runs in its own transaction with its journal row**, the in-scope
   *   consumer's shape, so a redelivered event finds its row and does not run twice. A
   *   handler that throws is dead-lettered, and the events behind it are still delivered.
   * - **Withheld events are journaled as dead letters** for each module that imports the type,
   *   with the producer's reason and no payload. What was sent and not delivered is visible
   *   where this scope's operator already looks.
   * - The watermark moves to `batch.next` LAST, in this scope's own store. A crash before that
   *   redelivers the batch, and the journal absorbs it.
   *
   * After the batch, the scope's ordinary dispatch runs in the same tail, so what the
   * handlers emitted reaches this scope's consumers under the usual cascade cap. Their emits
   * carry `caused_by` = the producer's event id, which `_substrat_imports` resolves to the
   * source.
   */
  deliverToPeer(tenantId: TenantId, scopeId: ScopeId, batch: ImportBatch): Promise<ImportResult>;

  /**
   * Trade a capability's SECRET for what it grants (#1672) — one counted use.
   *
   * `act`: a session token to present to `getCapabilityScope`, valid until the earlier of
   * `CAPABILITY_SESSION_TTL_MS` and the capability's own expiry. The harness sets it as an
   * HttpOnly cookie, so the secret itself is presented exactly once and never lives in
   * browser history or a `Referer` (`@substrat-run/vertical-host`'s
   * `mountCapabilityExchange`). `become`: the principal the holder becomes, for the
   * harness's identity directory to bind.
   *
   * `null` for an unknown, expired, revoked or used-up secret — one answer, so a probe
   * learns nothing. The use is atomic: a single-use secret exchanged twice at once admits
   * one. The exchange is on the spine as `capability.exercised`, actor `{ capability }`.
   * Same fail-closed (tenant, scope) and lifecycle gate as `getScope`.
   *
   * `options.mode` names the only kind the caller can handle; a secret of the other kind
   * answers `null` WITHOUT taking a use — so a claim link pasted into a share-link route is
   * refused rather than spent.
   *
   * `bind` (#2817): a `bind` link, exchanged only under this mode and only when `presenter` — the
   * principal the caller's own authentication resolved — is the member the link names. It binds
   * them to the link's record and answers `{ kind: 'principal', principal: presenter, bound }`;
   * no principal changes hands. No other mode spends one.
   */
  exchangeCapability(
    tenantId: TenantId,
    scopeId: ScopeId,
    secret: string,
    options?: CapabilityExchangeOptions,
  ): Promise<CapabilityExchange | null>;

  /**
   * A scope stub whose authority is a CAPABILITY (#1672) — the fifth door, beside the
   * principal, connection, system and impersonation ones, and a door rather than a flag for
   * the reason each of those is: what differs is the authority.
   *
   * The session is re-resolved on EVERY invoke, inside the operation's transaction: a
   * revoked or expired capability, or an expired session, is refused `unauthenticated`
   * before the handler runs, and an operation outside the capability's allowlist is
   * refused `forbidden`. Neither is a K-35 denial — no key was checked. Inside, the
   * operation is ordinary: `ctx.check` resolves the capability's grant (its entity subtree,
   * its keys, its minter's authority now), refusals ARE recorded with actor
   * `{ capability }`, and so is every event it emits. `ctx.principal` carries the
   * capability id so the type holds; it is **not a person**.
   */
  getCapabilityScope(
    sessionToken: string,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: ScopeStubOptions,
  ): Promise<ScopeStub>;

  /**
   * The attachment surface for a CAPABILITY session (#1686) — the mirror of
   * `getConnectorAttachments`, so a link share of a folder can deliver the files under it,
   * where `getCapabilityScope` reaches `invoke` only.
   *
   * **Reads are the checker's, as the capability.** `list` and `open` check the target's
   * `readPermission` on the owning entity as `{ capability }` — the same evaluator branch an
   * invoke meets: the capability's own keys, its entity subtree, and its minter's authority
   * NOW. So a capability reads no attachment its minter could not read at this moment, and
   * none outside its subtree. The session is re-resolved on EVERY call, as on the invoke
   * door: a revoked or expired capability, or an expired session, refuses `unauthenticated`
   * before any key is checked. An operations-narrowed capability refuses reads by default;
   * its mint may set `attachments: 'read'` to opt into list, open and search. That field
   * does not replace the `readPermission` check above. A read never takes a use — a use is
   * an exchange.
   *
   * **Writes are refused.** `upload` and `remove` throw `capabilityAttachmentWriteRefused`
   * whatever keys the capability carries, recorded in the denial log against
   * `{ capability }`; no byte reaches the blob store.
   *
   * OPTIONAL, like `checkFreshness`: a host built before it, or a third-party adapter,
   * satisfies this interface without it, and a caller feature-detects it rather than
   * assuming it (`@substrat-run/vertical-host`'s `linkShareAttachments` refuses the request
   * when it is absent, never falls back to the signed-in principal). Same fail-closed
   * (tenant, scope) and lifecycle gate as `getCapabilityScope`; throws when no blob store is
   * provisioned for the scope's vertical, exactly like `attachments`.
   */
  getCapabilityAttachments?(
    sessionToken: string,
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<ScopeAttachments>;

  /**
   * A person's stub on a CHILD scope, minted for host code of its parent (#2995, K-64): the door a
   * parent's app calls a child through, between two of its own transactions. No operation reaches a
   * child: there is no `ctx.scope(id).invoke()`. An ordered exchange commits the parent's intent
   * first, host code calls through this door, and a second operation in the parent records the
   * outcome; the two invocations share a request id, never a transaction.
   *
   * What it checks, before anything runs: the (tenant, child) pair as every door does; that the
   * caller's scope is the child's own parent (`childDoorRefusal`: a sibling, another scope's child or
   * another tenant's scope is `not_found`); that the child's type accepts `parent` (or `app`, for the
   * app acting as itself); that the parent is active; and then the child's lifecycle gates, as
   * `getScope` applies them. An `app` actor gets the stub `getSystemScope(moduleId, …)` gives on the
   * child, and is refused (`forbidden`) by a type that does not declare `accepts: ['app']`.
   *
   * What it grants: nothing. The stub acts as `caller.actor`'s person, and every check in the child
   * is that person's own grants in the child, under the child's own permissions. The parent holds
   * no standing access to its child, so a person who holds a role at the parent and none at the
   * child is refused there like anyone else.
   *
   * OPTIONAL: both hosts here have it, and a caller feature-detects it.
   */
  getChildScope?(
    caller: ChildScopeCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: PersonScopeOptions,
  ): Promise<ScopeStub>;

  /**
   * A scope stub whose authority is ANOTHER VERTICAL of the same tenant (#1706) — the sixth door,
   * beside the principal, connection, system, impersonation and capability ones, and a door
   * rather than a flag for the reason each of those is: what differs is the authority.
   *
   * **Who is calling is the platform's word, not the caller's.** `caller` is supplied by the hop
   * that identified the calling deployment — the router on the hosted path, the local broker on
   * the pure host — which has already checked that the caller is a live, primary instance of the
   * SAME tenant and resolved this scope as the target. The door's own guarantees are the
   * scope's, checked here and again inside the scope on every invoke:
   *
   * - K-3's fail-closed (tenant, scope) pair and the lifecycle gate, as on every door;
   * - **admission** (`admitPeer`), in the scope's serialized task on EVERY invoke: the caller is a
   *   declared peer (`peers` in a registered manifest), its kill switch is on, and the operation
   *   is on its allowlist. Each refusal is `forbidden` and none is a K-35 denial (no key checked);
   * - then an ordinary operation: `ctx.check` resolves the `vertical:<slug>` grants the manifest
   *   declared (seated at provisioning), refusals ARE recorded with actor `{ vertical, scope }`,
   *   and so is every event it emits.
   *
   * There is no principal anywhere in it: the caller's signed-in user, if its request had one,
   * does not cross. `ctx.principal` carries a value so the type holds; it is **not a person**, and
   * the verbs that need one — minting a capability — refuse it.
   */
  getVerticalScope(
    caller: VerticalCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: ScopeStubOptions,
  ): Promise<ScopeStub>;

  /**
   * Does peer `vertical` hold each of `permissions` at this scope's node RIGHT NOW (#1706) — the
   * checker's own answer (`covers`), from the scope's own tuples. A peer switched off holds
   * nothing (its grants are tombstoned), a key its manifest entry never declared is not held, and
   * an undeclared peer holds nothing at all. What a platform verb asks before it hands a peer
   * something the peer's own door would have checked — #1705's gate on an exported event.
   */
  peerCovers(
    tenantId: TenantId,
    scopeId: ScopeId,
    vertical: string,
    permissions: readonly PermissionKey[],
  ): Promise<PeerCoverage[]>;

  /**
   * May `principal` confer `roleKey` at this scope's node (#1931)? `ctx.canAssign`'s bound for a
   * caller the HOST names — what a harness route asks before it grants a role, or takes one
   * back, outside any operation. The platform's invite routes are that harness: they resolve who
   * is inviting and at which role, and there is no operation context to ask from.
   *
   * The same answer `ctx.canAssign` gives that principal, by construction rather than by a
   * second copy: the tenant's projected role, then the checker's own `covers` at the scope node.
   * So it is narrowing-aware (an entity-narrowed grant does not satisfy it), membership expands,
   * and an expired grant confers nothing. Throws `not_found` when `roleKey` names no role in
   * this tenant, as `ctx.canAssign` does, and `forbidden` (#2430) for a role carrying a key
   * reserved to a system principal, which no person's bound covers, to give or to take back.
   *
   * It is a READ and records nothing — neither a denial nor an admin-log row. The caller that
   * refuses on it is the one that knows what was refused.
   */
  canAssign(tenantId: TenantId, scopeId: ScopeId, principal: PrincipalId, roleKey: string): Promise<Coverage>;

  /**
   * Check the caller's assignment bound and grant `assignee` the scope role in one scope
   * task. A refused bound writes nothing and returns its missing permissions. The role
   * definition and permission tuples used by the check are the same ones used by
   * `canAssign`; an unknown role throws `not_found`, and a role carrying a key reserved to a
   * system principal throws `forbidden` (#2430), whatever the caller holds, writing nothing.
   */
  assignScopeRoleBounded(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    assignee: PrincipalId,
    roleKey: string,
  ): Promise<Coverage>;

  /**
   * The scope's role roster (#1150): every live scope-level role assignment, one row per
   * (principal, role) — or one principal's, with `principal`. One scope, addressed by the caller
   * after its own (tenant, scope) check — K-3 is asserted here too — so it is a read of this
   * scope, never a walk across scopes.
   */
  listScopeRoleHolders(tenantId: TenantId, scopeId: ScopeId, principal?: PrincipalId): Promise<ScopeRoleHolder[]>;

  /**
   * Move `principal` from scope role `from` to `to` in ONE scope task (#1150): the caller's
   * bound is asked over both roles (taking `from` away is bounded like granting it, §5.1
   * consequence 1), then `from` is tombstoned and `to` granted together. Nothing is written
   * on a refusal, so nobody is left holding both roles or neither. Throws `not_found` for a
   * `to` this tenant does not define, `conflict` when `principal` does not hold `from`, and
   * `forbidden` (#2430) for a `to` carrying a key reserved to a system principal.
   */
  changeScopeRoleBounded(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    principal: PrincipalId,
    from: string,
    to: string,
  ): Promise<Coverage>;

  /**
   * Take every scope role `principal` holds, in ONE scope task (#1150), bounded by the
   * caller's authority over each (§5.1 consequence 1: you cannot strip what you could not
   * have granted). A role the tenant no longer defines confers nothing and is taken without a
   * bound. A refusal writes nothing; `revoked` names what was taken.
   */
  revokeScopeRolesBounded(
    tenantId: TenantId,
    scopeId: ScopeId,
    caller: PrincipalId,
    principal: PrincipalId,
  ): Promise<{ coverage: Coverage; revoked: string[] }>;

  /**
   * The recurring-work declarations of every module registered on this host (#383)
   * — each module's id, the vertical it belongs to, and its `schedules`. Sync like
   * `migrationFrontier`: code-time bookkeeping derived from the registered
   * manifests, not directory state. The platform sweep reads this to discover what
   * to run, then enumerates each vertical's live scopes.
   */
  registeredSchedules(): ScheduleRegistration[];

  /**
   * What the modules registered on this host import from other verticals (#1705): one row per
   * (source vertical, event type), from their `consumes: [{ from }]`. Code-time bookkeeping, like
   * `registeredSchedules`. The cross-vertical phase reads it to call NO scope on a host that
   * imports nothing. Optional, and feature-detected: a host without it is read as importing
   * nothing.
   */
  registeredImports?(): { from: string; type: string; schemaVersion: number }[];

  /**
   * Whether scopes bound to a vertical are served by that vertical's OWN deployment rather than
   * by this host (#1705 PR 3): true on the shared control plane. Such a host's own verbs cannot
   * see those scopes, so a cross-vertical read with no reach of its own must say it cannot answer
   * rather than report "no edges". Optional: absent reads as false.
   */
  servesScopesElsewhere?(): boolean;

  /**
   * Run every schedule that is DUE for this scope (#383) — the recurring-work
   * driver, the fleet-maintenance sibling of `drainDue`.
   *
   * Opens the scope once, and for each of `moduleId`'s declared schedules whose
   * cadence has elapsed since its last run (kernel-tracked spine state), invokes
   * the operation through the system door with its declared `input`, then records
   * the run. Idempotent and safe when nothing is due: a schedule inside its cadence
   * window is skipped, not re-run. Takes no actor — this is maintenance, the same
   * class as `drainDue`/`migrateScope`; the invocation itself is attributed to the
   * system actor. A single schedule's failure is reported, never thrown, so one bad
   * operation cannot stop the others on the scope.
   *
   * `tick` (#2517) carries what this sweep tick already did to the scope before this call: a
   * sweep that runs several modules' schedules on one scope with no drain between them passes the
   * sum of the earlier calls' `purgeRequests`, so a purge head the cap refuses because those
   * purges filled the queue is deferred rather than failed (`runPurgePass`). Optional; absent
   * means none.
   */
  runDueSchedules(moduleId: ModuleId, tenantId: TenantId, scopeId: ScopeId, tick?: ScheduleTick): Promise<ScheduleRunReport>;

  /**
   * The declared freshness expectations, per module (#1232). OPTIONAL and
   * feature-detected like `registeredSchedules` is by the sweep: a pre-#1232
   * host degrades to "no expectations", never a crash. Its OWN registry rather
   * than a widening of `ScheduleRegistration`, deliberately: every sweep driver
   * filters registrations by `schedules.length > 0`, so a freshness-only module
   * hung off the schedule registry would be dropped before it was ever asked.
   */
  registeredFreshness?(): FreshnessRegistration[];

  /**
   * Evaluate one module's freshness expectations on one scope (#1232): read the
   * scope's own outbox (`MAX(occurred_at)` per declared type — local, and indexed
   * for exactly this read), judge each against its window, and return what should
   * be RECORDED this pass — verdict changes plus the hourly heartbeat
   * (`FRESHNESS_HEARTBEAT_MINUTES`); see `FreshnessReport`.
   *
   * Deliberately NOT gated on the module's system grant: freshness is a read of
   * the scope's own outbox and needs no authority beyond "this module is
   * registered here and the scope is active". A grant gate would silently disable
   * it for exactly the module shape that needs it most — freshness with no
   * schedules, hence no projected `system:<moduleId>` tuple — reinventing the
   * unfalsifiable zero (#49) this record exists to end.
   */
  checkFreshness?(moduleId: ModuleId, tenantId: TenantId, scopeId: ScopeId): Promise<FreshnessReport>;

  /**
   * Register a connector — an executor that also gets a per-tenant credential
   * and sanctioned egress (#101, design/connections.md §4.1).
   *
   * Rides the same hardened dispatch, journal and retry policy as
   * `registerExecutor`; the difference is only what the handler is handed. Kept
   * as a second registration rather than widening `ExecutorHandler` because the
   * two really are different capabilities, and a membership executor should not
   * be handed the machinery to call the internet.
   */
  registerConnector(
    id: string,
    eventType: string,
    handler: ConnectorHandler,
    options?: ConnectorOptions,
  ): void;

  /**
   * Run every executor delivery that is due for this scope — the retry driver.
   *
   * Inline dispatch after an operation covers the common case, but a delivery
   * that failed has no way back on its own: before this existed, retry happened
   * only if someone happened to invoke another operation on the same scope, so a
   * quiet scope could hold a failed effect forever with nothing reporting it.
   *
   * Call it from whatever scheduling the deployment has — a cron trigger, a
   * Durable Object alarm, a dev-server timer. Idempotent and safe to call when
   * nothing is due.
   */
  drainDue(tenantId: TenantId, scopeId: ScopeId): Promise<ExecutorDrainReport>;

  /**
   * Register a JOB — long, resumable work (#1577). Host code, like
   * `registerExecutor`, and for the same reason: a walk of an external system
   * holds credentials and makes network calls, which module code may not.
   *
   * `moduleId` and `name` are two thirds of the coalescing key; the third is the
   * `instance` a run names. The handler is the body of ONE PASS — see `JobHandler`
   * and this driver's contract in `job-run.ts`. `retry` is the DEFAULT policy for
   * the job's steps; a step may pass its own.
   *
   * `options.leaseMs` (#2034) is how long one pass holds its run without reaching a
   * step boundary, which renews it — default `JOB_LEASE_MS`. Past it, the run is due
   * again and the next drive takes it over, counting the silent pass as a failed
   * attempt. A job whose pass may go longer than that between two steps says so here.
   *
   * The fourth driver, and a SIBLING of the three that already exist rather than a
   * widening of any of them. An executor retries one delivery whole; a schedule
   * fires one operation that must finish; the platform sweep does a pass of
   * maintenance. None of them can stop halfway through an hour and carry on.
   */
  registerJob(
    moduleId: ModuleId,
    name: string,
    handler: JobHandler,
    retry?: ExecutorRetryPolicy,
    options?: { leaseMs?: number },
  ): void;

  /**
   * Start a run, or JOIN the one already in flight for the same
   * `(module, job, instance)` — the coalescing half of the driver.
   *
   * A start against a live key returns THAT run: its id, its cursor, its counters.
   * Not a second row, and not a refusal — asking for a re-index while one is
   * running is a reasonable thing to do, and the useful answer is the walk that is
   * already happening. Coalescing is the driver's decision, never a unique index:
   * a run whose worker was evicted is still `running` and MUST be restartable, so
   * the constraint cannot be "one row ever" (which is what `_substrat_sweep_runs`
   * legitimately carries, being a receipt rather than a cursor).
   *
   * The payload is held to the queue-safety rule at this boundary and refused with
   * the offending path named, the way an operation's input failure already is: ids
   * and configuration, never bytes, class instances or functions.
   *
   * Fleet maintenance, no actor — the same class as `drainDue`. What the run may DO
   * is decided inside it, by an ordinary `ctx.check` against `system:<moduleId>`.
   */
  startJobRun(tenantId: TenantId, scopeId: ScopeId, input: StartJobRunInput): Promise<JobRun>;

  /**
   * Advance every DUE run on this scope — the driver proper, the resumable sibling
   * of `drainDue`.
   *
   * One pass per run by default: a pass does a bounded chunk, commits a cursor, and
   * the next call resumes from it, so an hour-long walk is never one call anybody
   * has to keep alive. `maxPasses` raises that for a caller with a budget; `limit`
   * caps how many runs one call picks up.
   *
   * A step that exhausts its retries fails ITS run and is reported — never thrown,
   * so one bad run cannot stop the ones behind it. Idempotent and safe when nothing
   * is due. A run whose job this host does not register is left untouched: it may
   * belong to another deployment, and failing it would destroy a resumable run
   * because the wrong process looked at it.
   *
   * Deliberately NOT gated on the module's `system:<moduleId>` grant the way
   * `runDueSchedules` is. A schedule is started by the platform and the grant is
   * the switch that says whether it should be; a run was started explicitly, and a
   * grant gate here would STALL it silently rather than refuse it. The authority it
   * exercises is checked where it is used, inside the operations its steps invoke.
   *
   * **Overlapping calls are safe** (#2034): each run is CLAIMED before its pass, with a
   * lease the pass renews at every step boundary, so two calls on one scope never run
   * one run's handler together. A run whose pass died is taken over once its lease
   * expires. The full argument is in `job-run.ts`.
   */
  runDueJobs(
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: { maxPasses?: number; limit?: number },
  ): Promise<JobDriveReport>;

  /**
   * The scope's run records, newest first — "the outcome has to be legible to an
   * operator afterwards", as a read rather than as a promise.
   *
   * Every run, in whatever state it settled, with the cursor it reached, the
   * counters it accumulated and the error that stopped it. Fleet maintenance, no
   * actor — the same class as `listPlatformRequestHistory`, which it is shaped
   * after for the same reason: a record nobody can read is not evidence.
   */
  jobRuns(tenantId: TenantId, scopeId: ScopeId, filter?: JobRunFilter): Promise<JobRun[]>;

  /**
   * D-85: the scope's container pass records, in the order they opened, a page at a time — what each
   * pass ran on and for how long, and how it ended (`JOB_PASS_LIST_SQL`). Empty while the scope's
   * pass-record switch is off. Fleet maintenance, no actor, as `jobRuns`.
   */
  jobPasses(tenantId: TenantId, scopeId: ScopeId, page?: JobPassPage): Promise<JobPass[]>;

  /**
   * Execute ONE connector delivery with this host's directory, credentials and egress —
   * the platform half of #574 phase 3. A CP-less host routes each connector delivery
   * onto the platform-requests surface as a `connector:<provider>` intent; the
   * platform's drain calls this to run the same handler a self-host would have run
   * in-process, against the SAME `ConnectorContext` shape (ambient tenant/vertical, the
   * opened connection, sanctioned egress). No journal here: the intent row IS the
   * journal — the drain settles it done/pending from this call's outcome, and
   * at-least-once still requires the handler's own idempotency (the dispatch ledger).
   * Fleet maintenance, no actor, same class as `drainDue`. Fails closed on a host that
   * cannot reach the connection directory.
   */
  dispatchConnector(
    tenantId: TenantId,
    scopeId: ScopeId,
    handler: ConnectorHandler,
    event: DomainEvent,
    options?: { timeoutMs?: number },
  ): Promise<void>;

  /**
   * The deployed migration frontier for the modules registered on this host —
   * the number a scope's `schemaVersion` must reach to be current (§5.3, #49).
   * Sync like `registerModule`: it is code-time bookkeeping, not directory state.
   */
  migrationFrontier(): MigrationFrontier;

  /**
   * Attempt a scope's pending migrations NOW — the reconciliation sweep's wake +
   * retry affordance (§5.3, #49).
   *
   * Distinct from the lazy wake in three deliberate ways. It takes no principal
   * (this is fleet maintenance, the same class as `drainDue` — no actor, not
   * audited; the outcome lands in the directory's migration-state projection
   * either way). It returns a structured outcome instead of throwing, because
   * for a sweep a failed migration is state to report and back off from — the
   * request paths keep their rejection so operations still fail closed. And it
   * MUST defeat any per-instance memoisation of a failed attempt (the
   * Cloudflare ScopeDO caches its migration promise, so a plain re-wake would
   * return the cached rejection forever): a call here is always a fresh
   * attempt of whatever is still pending.
   *
   * Gates: the (tenantId, scopeId) pair is cross-checked and fails closed on a
   * mismatch (K-3). Allowed on `active` AND `provisioning` scopes — a scope
   * stuck in provisioning because its migration failed is precisely a sweep
   * target — refused for `suspended`/`archived`, which are deliberate states
   * the sweep must not disturb.
   */
  migrateScope(tenantId: TenantId, scopeId: ScopeId): Promise<MigrateScopeOutcome>;

  /**
   * Executor deliveries that exhausted their attempts, oldest first — the evidence a
   * dead-letter is a decision rather than a disappearance.
   */
  executorDeadLetters(tenantId: TenantId, scopeId: ScopeId): Promise<ExecutorDeadLetter[]>;

  /**
   * The events of `executorId`'s type emitted in this scope that it has not delivered, oldest first,
   * at most `limit` (`EXECUTOR_OWED_LIMIT`): never attempted, retrying, or terminal without a
   * delivery. K-82's switch-off read asks it of the membership copy (`membershipCopiesOwed`), and
   * proceeds only on an empty answer. Throws for an executor this host does not register.
   */
  executorOwed(tenantId: TenantId, scopeId: ScopeId, executorId: string, limit?: number): Promise<ExecutorOwed[]>;

  /**
   * The scope's PENDING platform intents (platform-intents.md) — rows a vertical enqueued via
   * `ctx.requestPlatform` awaiting the platform's drain. Fleet maintenance, no actor (the same
   * class as `drainDue`). The platform reads these, executes each with `HostAdmin` authority, and
   * journals the outcome via `settlePlatformRequest` — the read-here/effect-there executor shape.
   *
   * A row whose identity does not decode is returned as an `UndecodablePlatformRequest` (#1637),
   * never thrown for the queue; the drain runs no handler on one.
   */
  listPlatformRequests(tenantId: TenantId, scopeId: ScopeId): Promise<PlatformRequestEntry[]>;

  /**
   * #4183: the same pending read, one bounded page at a time, oldest first: what the platform's
   * drain reads, so no call it makes carries more than a page however many intents a scope holds.
   * `after` is the `next` of the page before, or null for the first. Both adapters page through
   * the kernel's `readPendingPlatformRequestPage`. Same class and same tolerance as
   * `listPlatformRequests`, which stays the whole list for a caller that wants it.
   */
  listPlatformRequestPage(tenantId: TenantId, scopeId: ScopeId, after: string | null): Promise<PlatformRequestPage>;

  /**
   * One pending intent by its id, or null when none is pending under it (settled, or never there).
   * What a caller after one request reads, so it never carries a scope's whole backlog: the kernel's
   * `readPendingPlatformRequest` on both adapters. Same class as `listPlatformRequests`.
   */
  getPendingPlatformRequest(tenantId: TenantId, scopeId: ScopeId, id: string): Promise<PlatformRequestEntry | null>;

  /**
   * The scope's intent JOURNAL — every intent in whatever state it settled, newest first (#618).
   *
   * `listPlatformRequests` answers the drain's question and so returns only `pending`; that made
   * a settled intent unreadable from anywhere but the scope's own spine table, which is how a
   * connector's full `last_error` ("HTTP 409 Authentication to sign for participant #1 requires
   * valid personal number field") ended up retained, correct, and reachable only by hand-written
   * SQL. This is the read that surfaces it: `kind` narrows to one intent family
   * (`connector:scrive`), `status` to one outcome, `limit` to a recency window.
   *
   * Fleet maintenance, no actor — same class as the pending read it complements. Returns an
   * `UndecodablePlatformRequest` for a row whose identity does not decode (#1637), as the
   * pending read does.
   */
  listPlatformRequestHistory(
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: PlatformRequestFilter,
  ): Promise<PlatformRequestEntry[]>;

  /**
   * Journal a platform-request outcome after the coordinator ran it: `done`, `failed` (terminal),
   * or `pending` (transient — retried on a later drain). `result` persists across retries (a
   * value written on an earlier pass survives an omitted one), carrying handler output such as a
   * minted sibling scope id for two-phase idempotency.
   */
  settlePlatformRequest(
    tenantId: TenantId,
    scopeId: ScopeId,
    id: PlatformRequestId,
    outcome: {
      status: PlatformRequestStatus;
      result?: unknown;
      lastError?: string | null;
      /** WHO refused (#841). Omitted by a caller too old to attribute — stored as NULL. */
      failure?: PlatformRequestFailure | null;
      /**
       * #2102: an outcome event written into the scope with the settle, in its transaction,
       * and only when this settle moves the row out of `pending` (`settlePlatformRequestIn`).
       */
      event?: PlatformOutcomeEvent | null;
    },
  ): Promise<void>;

  /**
   * Live reads (#938) — a subscription to this scope's change feed, or absent.
   *
   * **Optional on the contract, and that is the whole design.** A live read needs a
   * transport that can hold a connection open for longer than a request, and only one
   * host has one: on Cloudflare a scope IS a Durable Object, which the runtime keeps
   * addressable between requests and can hand a `WebSocketPair` to. The pure host is a
   * function call inside somebody else's process — there is no connection for it to
   * hold and nothing to wake when an event lands — so `SqliteScopeHost` declares
   * `liveReads?: never`, the `clock?: never` precedent (`CloudflareScopeHostOptions`)
   * applied in the other direction: there, the hosted adapter refuses an option it
   * cannot honour; here, the pure adapter refuses a surface it cannot honour. A
   * mistaken `host.liveReads!.subscribe(…)` against SQLite is a compile error rather
   * than a promise that never resolves.
   *
   * What this costs, stated rather than hidden, exactly as the clock seam states it:
   * live-read behaviour is held to its tests on the Cloudflare host ONLY. There is no
   * contract suite for it, because a contract suite is a claim that both adapters
   * answer the same way, and on this one they deliberately do not.
   *
   * A caller therefore asks rather than assumes:
   *
   * ```ts
   * const live = host.liveReads;
   * if (!live) return new Response('live reads are not available here', { status: 501 });
   * return live.subscribe({ tenantId, scopeId, principal, request });
   * ```
   */
  readonly liveReads?: LiveReadSurface;

  /** Bare operation registration (tests, glue). Names are module-namespaced: 'workorder/create'. */
  defineOperation<I, O>(name: string, handler: OperationHandler<I, O>): void;

  close(): Promise<void>;
}

/**
 * Refuse a cutoff in the future — at the HostAdmin boundary, not only at the HTTP door.
 *
 * A future instant clears the stamps on rows the drain shipped AFTER the rebuild, which
 * is the exact double-write the required instant exists to prevent: those payloads go to
 * the new table a second time. The control-plane route checked it, and that was enough
 * only while the route was the single way in — `redrainEvents` is a public `HostAdmin`
 * verb, so the fleet script and any other in-process caller reach the adapters directly.
 * An invariant one caller enforces is a convention; this is the same rule where every
 * caller must pass it.
 *
 * `now` is supplied rather than read so the pure host can pass its injected clock and a
 * test can pin the boundary instead of racing the wall clock.
 */
export function assertRedrainWindow(drainedBefore: string, now: string): void {
  if (Date.parse(drainedBefore) <= Date.parse(now)) return;
  throw substratError(
    'validation_failed',
    `drainedBefore ${drainedBefore} is in the future — it would reopen rows already shipped ` +
      'to the rebuilt table. Pass the instant the old table stopped receiving.',
    { errors: [{ path: 'drainedBefore', message: 'must not be in the future' }] },
  );
}
