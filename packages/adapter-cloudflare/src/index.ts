/**
 * `@substrat-run/adapter-cloudflare` — the Durable-Object scope host (D-14).
 *
 * Milestone 1: the shared contract-test suites run in workerd against real
 * Durable Objects. The adapter boundary is the scope-host contract (§5.7):
 * everything above it is the same kernel + contracts + modules the pure adapter
 * runs, unchanged.
 *
 *   - CloudflareScopeHost — the coordinator (Worker isolate) implementing ScopeHost
 *   - defineScopeDO       — one SQLite-backed Durable Object per scope
 *   - ControlPlaneDO      — the cross-DO directory slice (roles + tenant tuples)
 *   - definePlatformSweeperDO — the alarm-driven trigger for `runPlatformSweep`
 *   - defineScopeSweeperDO    — the CP-less vertical's own timer: roster + alarm
 *                               driving `drainDue`/`runDueSchedules` per scope (#461)
 */
export { CloudflareScopeHost } from './host.js';
export type {
  BrokerRetirementVerdict,
  CloudflareScopeHostOptions,
  ConnectorDelegation,
  EventDrainDelegation,
  PeerSwitchDelegation,
  ImportCursorDelegation,
  CapabilityDelegation,
  EntityGrantDelegation,
  SystemSwitchDelegation,
  LifecycleDelegation,
  LifecycleDeliveryReport,
  LifecycleRetryItem,
  LifecycleRetryOwner,
} from './host.js';
export { defineScopeDO, defineScopeFacet } from './scope-do.js';
export type { ScopePersonProfiles } from './scope-do.js';
// Track B (#3466): the scope supervisor and its facet, switched — only an entry whose app declares
// `scopes` (`substrat.entry`, or `substrat.handWrittenEntry`) exports them, and no deployed vertical does.
export {
  defineScopeSupervisorDO,
  facetEntrySource,
  scopeFacetCodeFrom,
  DEFAULT_PREARM_MS,
  SCOPE_FACET_COMPATIBILITY_DATE,
  SCOPE_FACET_MODULE,
  type ScopeFacetCode,
  type ScopeSupervisorEnv,
  type ScopeSupervisorOptions,
} from './scope-supervisor-do.js';
// #3535: the class of a plugin's scopes inside its host app. No deployed app defines it yet.
export { definePluginScopeDO, PLATFORM_PLUGINS_KEY, PLUGIN_FACET_PROTOCOL, type PluginCarried, type PluginFacet, type PluginScopeOptions, type PluginScopeState } from './plugin-scope.js';
export {
  assertNotSupervised,
  holdsScopeData,
  servedBySupervisor,
  ScopeFacetFenced,
  ScopeSupervisedFenced,
  LIVE_RESUME_HEADER,
  SUPERVISOR_MARKER_TABLE,
} from './scope-facets.js';
export { supervisedScopesFrom } from './supervised-scopes-from.js';
// Track B: an existing scope moved into a facet and back, behind switches set in no environment.
export {
  copyAndSeal,
  checksAgree,
  classMoveTarget,
  FacetMoveError,
  FacetMovePaused,
  FACET_MOVE_WAKE_BUDGET_MS,
  FACET_MOVE_CALL_HOLD_MS,
  SCOPE_FACET_MOVE_SWITCH,
  SCOPE_SUPERVISED_BINDING,
  type CopyAndSealAnswer,
  type CopyAndSealInput,
  type FacetMoveCheck,
  type FacetMoveCopyProgress,
  type FacetMoveRegistration,
  type FacetMoveRequestAnswer,
  type FacetMoveStopped,
  type FacetMoveWakeOptions,
  type FacetMoveSide,
  type ScopeClass,
  type ScopeClassRecord,
} from './scope-facet-move.js';
// Track B (#3466): the delivery broker as a facet behind its supervisor, switched — an upload carries
// the facet only behind the control plane's `BROKER_FACETS`, and the platform's supplied broker forwards
// to the supervisor a generated entry registers (`registerSupervisedDeliveryBroker`).
export {
  defineDeliveryBrokerSupervisorDO,
  registerSupervisedDeliveryBroker,
  chooseBrokerForm,
  type SupervisedDeliveryBrokerOptions,
  brokerFacetEntrySource,
  brokerFacetCodeFrom,
  BROKER_FACET_EXPORT,
  BROKER_FACET_KEY,
  BROKER_FACET_MODULE,
  DEFAULT_BROKER_PREARM_MS,
  brokerCarriedBy,
  type BrokerFacetCode,
  type DeliveryBrokerSupervisorEnv,
  type DeliveryBrokerSupervisorOptions,
} from './delivery-broker-supervisor-do.js';
export { defineDeliveryBrokerFacet, definePlatformDeliveryBrokerFacet, handleTelemetrySink } from './delivery-broker-facet.js';
export {
  assertBrokerNotSupervised,
  BROKER_CARRIED,
  BROKER_CARRIED_KEY,
  brokerCarriedOf,
  holdsBrokerData,
  brokerRpcMethods,
  BrokerFacetFenced,
  BrokerSupervisedFenced,
  type BrokerAsk,
  type BrokerCarried,
  type BrokerFacetEnv,
  type BrokerPlatformHandle,
  type BrokerScopeRead,
  type BrokerSupervisedReply,
} from './broker-facet-seam.js';
// #3466: the signed identity a supervisor checks before it takes a relayed message, a peer call or
// one of the control plane's own calls, each off by default.
export {
  admitSignedPeer,
  admitSignedPlatform,
  admitSignedRelay,
  PLATFORM_HELD_SCOPE_METHODS,
  PLATFORM_SIGNED_SCOPE_CALLS,
  type PlatformCallServes,
  SIGNED_PEER_PATH,
  supervisorPlatformKeys,
  type SupervisorPlatformVerdict,
  type PeerCallAsked,
  type SignedPeerCall,
  type SupervisorPeerVerdict,
  supervisorRouterKeys,
  SupervisorIdentityFault,
  type SupervisorRelayRefusal,
  type SupervisorRelayVerdict,
  type SupervisorServes,
} from './supervisor-identity.js';
export { ControlPlaneDO } from './control-plane-do.js';
// #3466: the directory behind its written RPC surface. Opt-in: a script serves it under the name
// `ControlPlaneDO` only if it chooses to.
export { ListedControlPlaneDO } from './control-plane-object.js';
// #3476, owner decision 2026-12-08: a supervised scope's exit to the platform's egress gate, which a
// script exports when its supervisor's `SUBSTRAT_FACET_EGRESS` is `gate`. Off in every environment.
export {
  FacetEgressEntrypoint,
  FACET_EGRESS_ENTRYPOINT,
  FACET_EGRESS_GATE,
  type FacetEgressEnv,
  type FacetEgressProps,
} from './facet-egress.js';
// D-91: the directory's word on the caller a platform exit named on a call through the egress gate.
export {
  gatedCallerAnswer,
  readGatedCaller,
  type GatedCallerAnswer,
  type GatedCallerAsk,
  type GatedCallerRow,
  type GatedCallerState,
} from './gated-caller.js';
// 25d, alternative A (scope-facets.md §9): the platform's side of an app's routes in a loaded isolate.
// The generated entry calls it under `supervisor.routesFacet`. The routes side (`liveReadsThrough`) is the
// `./routes-facet` subpath.
export {
  defineRoutesDoor,
  defineRoutesLiveDoor,
  RoutesDoorEntrypoint,
  RoutesLiveDoorEntrypoint,
  loadRoutesFacet,
  loadRoutesFacetHooks,
  registerRoutesDoor,
  localRoutesFacet,
  routesFacetCodeFrom,
  routesFacetHooksFrom,
  ROUTES_FACET_VAR,
  routesFacetId,
  routesScopeTarget,
  routesWorldTarget,
  ROUTES_FACET_DOOR_BINDING,
  ROUTES_FACET_LIVE_BINDING,
  type RoutesDoorCallsLike,
  connectorCallsFrom,
  connectorFacetId,
  connectorFacetTarget,
  type ConnectorFacetCallsLike,
  type ConnectorIsolateOfLike,
  type LocalRoutesFacet,
  type LocalRoutesFacetOptions,
  type RoutesDoorProps,
  type RoutesScopeCallsLike,
  type RoutesWorldCallsLike,
  type RoutesFacetCode,
  type RoutesFacetPin,
  type RoutesLiveProps,
} from './routes-facet.js';
export {
  ConnectorCallsEntrypoint,
  defineConnectorCalls,
  defineRoutesHooks,
  liveReadsThrough,
  ROUTES_FACET_CONNECTORS_ENTRYPOINT,
  ROUTES_FACET_HOOKS_ENTRYPOINT,
  RoutesHooksEntrypoint,
  ROUTES_LIVE_ASK_HEADER,
  routesLiveAsk,
  type ConnectorCallsLike,
  type RoutesHooksLike,
  type RoutesLiveAsk,
  type RoutesLiveHandle,
} from './routes-live.js';
export type { DirectoryArmedWork, DirectoryInventory } from './control-plane-do.js';
// K-68 (directory split), step 3a: the registry and the per-tenant directory object, empty of traffic.
export {
  DirectoryRegistryDO,
  TenantDirectoryDO,
  REGISTRY_OBJECT_NAME,
  durableDirectoryObjects,
  durableRegistryReads,
  registryStub,
  tenantDirectoryNameOf,
  tenantDirectoryStub,
} from './directory-objects.js';
// K-68 step 3f, part B: one install index per app, fed by the tenant objects.
export {
  AppInstallIndexDO,
  APP_INSTALL_INDEX_BINDING,
  DIRECTORY_INSTALL_INDEX_SWITCH,
  DIRECTORY_INSTALL_INDEX_READS_SWITCH,
  DIRECTORY_INSTALL_INDEX_WALKS_SWITCH,
  appInstallIndexNameOf,
  appInstallIndexStub,
  type InstallIndexComparison,
  type InstallIndexStatus,
  type InstallProjectionState,
  type TenantInstalls,
} from './app-install-index.js';
export { DIRECTORY_PLACEMENT, directoryObjectSchema, type DirectoryObjectKind, type Placement, type TablePlacement } from './directory-placement.js';
export { OperationQueue } from './serialization.js';
export { doScopedSql } from './sql.js';
export { createDoTupleChecker } from './checker.js';
export { definePlatformSweeperDO, PLATFORM_SWEEPER_NAME } from './platform-sweeper-do.js';
// #1705 PR 2: the global bound on the router's cross-vertical kick, one object per producer.
export {
  defineKickCoalescerDO,
  kickCoalescerName,
  CROSS_VERTICAL_KICK_WINDOW_MS,
  type KickCoalescerConfig,
  type KickCoalescerDo,
  type KickOutcome,
  type KickPassOutcome,
  type KickProducer,
} from './kick-coalescer-do.js';
// The rows each of the control plane's objects' RPC methods read and write, as scope-work points.
export { ASYNC_LOCAL_STORAGE_GLOBAL } from './async-local-storage-global.js';
export { meterPlatformEntries, platformObjectWork, PLATFORM_OBJECT_KIND, PLATFORM_OBJECT_WORK_BINDING, type PlatformObjectWork } from './platform-object-work.js';
export { ACCESS_ACTOR_CODES, ACCESS_PAIRS_MAX, ACCESS_PAIRS_ORIGIN, ACCESS_PAIRS_OVER, ACCESS_PAIRS_WINDOW_MS, ACCESS_PAIRS_WINDOW_VAR, AccessPairs, accessActorCode, platformAccessPairs } from './platform-access-pairs.js';
// K-69, step 4.2 (#3376): one object per connection, whose alarm runs that connection's sweep.
export {
  defineConnectionSweepDO,
  connectionSweepName,
  spreadOf as connectionSweepSpreadOf,
  CONNECTION_SWEEP_INTERVAL_MS,
  CONNECTION_SWEEP_OVERDUE_MS,
  CONNECTION_SWEEP_FIRST_SPREAD_MS,
  CONNECTION_SWEEP_DAILY_ACTIVE_MS,
  CONNECTION_SWEEP_DAILY_RUNS,
  CONNECTION_SWEEP_RUN_CHARGE_MS,
  CONNECTION_SWEEP_COMMON_NAME,
  CONNECTION_SWEEP_GUARANTEED_MS,
  CONNECTION_SWEEP_COMMON_MS,
  type ConnectionSweepCommonAnswer,
  type ConnectionSweepCheck,
  type ConnectionSweepConfig,
  type ConnectionSweepDay,
  type ConnectionSweepLimit,
  type ConnectionSweepDo,
  type ConnectionSweepRef,
  type ConnectionSweepRun,
} from './connection-sweep-do.js';
export {
  defineTenantDueWorkDO,
  reconcileOwnedByTenant,
  scopeCopyOwnedByTenant,
  tenantDueWorkName,
  type ReconcileOwnerEnv,
  type ScopeCopyOwnerEnv,
  type TenantDueCheck,
  type TenantDueItem,
  type TenantDueKind,
  type TenantDueRecheck,
  type TenantDueRow,
  type TenantDueState,
  type TenantDueWorkDo,
} from './tenant-due-work-do.js';
// K-69's safety net (#3540): which tenants' due-work objects are overdue, read from one index.
export {
  SCOPE_DUE_CALLS_PER_DAY,
  SCOPE_DUE_DAY_SOURCE,
  SCOPE_DUE_WRITES_PER_DAY,
  type ScopeDueDayLimits,
  type ScopeDuePassAnswer,
} from './scope-due-day.js';
export {
  defineTenantDueIndexDO,
  TENANT_DUE_INDEX_LAG_CAP,
  TENANT_DUE_INDEX_NAME,
  TENANT_DUE_INDEX_OVERDUE_MS,
  TENANT_DUE_INDEX_PAGE,
  SCOPE_DUE_DDL,
  SCOPE_DUE_READ_CAP,
  type ConnectionDueOverdue,
  type ConnectionDueOverduePage,
  type ScopeDueNoteRef,
  type ScopeDueOverdue,
  type ScopeDueOverduePage,
  type TenantDueIndexDo,
  type TenantDueLag,
  type TenantDueNote,
  type TenantDueOverdue,
  type TenantDueOverduePage,
  type TenantDueOverdueQuery,
  type TenantDueIndexRow,
} from './tenant-due-index-do.js';
// …and the reading that says whether it covers what the pass's handoff check rescues.
export {
  judgeTenantDueCoverage,
  readTenantDueIndexRows,
  tenantDueCoverage,
  TENANT_DUE_COVERAGE_NAMED,
  type TenantDueCoverageNamed,
  type TenantDueCoverageReport,
  type TenantDueCoverageVerdict,
} from './tenant-due-coverage.js';
// …and the nudge that acts on its selection, which the control plane runs behind its switch.
export {
  runTenantDueNudge,
  TENANT_DUE_NUDGE_MAX_TENANTS,
  type TenantDueNudgeOptions,
  type TenantDueNudgeReport,
} from './tenant-due-nudge.js';
// …and the evidence both readings leave behind, which the reserve's retirement waits on.
export {
  coverageEvidence,
  nudgeEvidence,
  TENANT_DUE_EVIDENCE_DAYS,
  TENANT_DUE_EVIDENCE_NAMED_PER_DAY,
  TENANT_DUE_EVIDENCE_NUDGE,
  type TenantDueEvidence,
  type TenantDueEvidenceEntry,
  type TenantDueEvidenceNamed,
  type TenantDueEvidenceNamedRow,
  type TenantDueEvidenceQuery,
  type TenantDueEvidenceRecorded,
} from './tenant-due-evidence.js';
export type { PlatformSweeperDoConfig, PlatformSweepOutcome } from './platform-sweeper-do.js';
// #2450 step 2: one object per background scope copy, stepped by alarm.
export { defineCopyJobDO, type CopyJobDo, type CopyJobDoConfig, type CopyJobDoRecord, type CopyJobStep } from './copy-job-do.js';
export { defineScopeSweeperDO, SCOPE_SWEEPER_NAME } from './scope-sweeper-do.js';
export {
  defineDeliveryBrokerDO,
  type DeliveryBrokerDOClass,
  type DeliveryBrokerDeadLetterRpc,
  type DeliveryBrokerOptions,
  type DeliveryBrokerRelayRpc,
  type DeliveryBrokerRpc,
  type DeliveryBrokerSubscription,
} from './delivery-broker-do.js';
export { DELIVERY_HANDOFF_KEY, DELIVERY_MODE_KEY, type DeliveryModeState, type HandoffState } from './delivery-handoff.js';
// A5 (#3471): the broker the platform supplies to a pushed vertical, and what it reads.
export {
  askControlPlaneToDeliverPeer,
  askControlPlaneToDrain,
  askControlPlaneToShip,
  lakeShipAnswerOf,
  definePlatformDeliveryBrokerDO,
  registerPlatformDeliveryBroker,
  platformBrokerRelay,
  type PlatformBrokerRelayHost,
  type PlatformBrokerEnv,
  type PlatformBrokerFactory,
  type ScopeDeliveryRpc,
} from './delivery-broker-platform.js';
// #3491: the sending broker's end of the relay's hosted transport.
export { supervisorRelayRouter, type SupervisorRelayBinding } from './supervisor-relay-router.js';
export type {
  ScopeSweeperDo,
  ScopeSweeperDoConfig,
  ScopeSweepHost,
  ScopeSweepOutcome,
  ScopeSweepReport,
} from './scope-sweeper-do.js';
export {
  createD1TenantStores,
  d1TenantRelationalStore,
  tenantStoreDatabaseName,
} from './d1.js';
export type { D1TenantStores, D1TenantStoresOptions } from './d1.js';
export {
  blobStoreBucketName,
  createR2BlobStores,
  r2TenantBlobStore,
} from './r2.js';
export type { R2BlobStores, R2BlobStoresOptions } from './r2.js';
export { createRouteResolver } from './route-resolver.js';
// #3395: the routing read model's one projection writer and its entry builders, for every source
// that will feed it (the directory today; the registry and per-tenant objects after K-68's split).
export {
  routeEntryKey,
  routeEntryOf,
  servingPolicyEntryKey,
  servingPolicyEntryOf,
  sqlPublishedLedger,
  writeRouteReadModelEntry,
  type PublishedLedger,
  type RouteKvWriter,
  type RouteReadModelKey,
  type RouteSourceFields,
} from './route-read-model-publisher.js';
export { loginTeamsKvKey, readLoginTeams, type LoginTeamsEntry } from './login-teams-read-model.js';
export type { RouteResolver } from './route-resolver.js';
export type { ControlPlaneReader, DoCheckerDeps } from './checker.js';
export { cloudflareClientContext, cloudflareGeo, cloudflareRoutedGeo } from './client-context.js';
export type { CloudflareRequestLike } from './client-context.js';
// #1978: moved here from the kernel — the hosted connector-call recorder.
export {
  analyticsEngineConnectorCallRecorder,
  CONNECTOR_CALL_DATA_POINT_LAYOUT,
  connectorCallDataPoint,
} from './connector-calls.js';
export type { AnalyticsEngineDatasetLike } from './connector-calls.js';

export { signV4 } from './directory-object-export.js';
export { SCOPE_WAKE_LAKE_HOLD_MS } from './scope-wake.js';
