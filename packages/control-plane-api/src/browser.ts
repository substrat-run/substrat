/**
 * The browser-safe entry (`@substrat-run/control-plane-api/browser`, #971): the typed
 * client a staff console runs in a page, and the types it renders. Everything reachable
 * from here is `fetch` + `@substrat-run/contracts` + `@substrat-run/control-plane-client`
 * (itself only those two) + type-only imports — never `hono`, never a Node builtin — so a
 * bundler can follow it without pulling the server in.
 * `test/browser-entry.test.ts` holds that line.
 */
export { ControlPlaneStaffClient } from './staff-client.js';
export { copyRefusalOf, FORK_DELETE_COPY_DAYS, type CopyRefusal } from './copy-refusal.js';
export type { AssistantReadName } from './assistant.js';
export type { RetirePlan, RetirePlanMember } from './retire-plan.js';
export type { KeptAddresses } from '@substrat-run/kernel';
export type {
  AdminLogPage,
  AssistantStatus,
  AuditLogQuery,
  BindHostnameInput,
  BuilderTurnsListQuery,
  ConnectionHealthQuery,
  ConnectorCallsBucket,
  DoNamespace,
  EgressReport,
  IssuesQuery,
  MembersReading,
  ObservedEgressRow,
  OpsFailuresQuery,
  PageQuery,
  PlatformRetention,
  PlatformMailQuota,
  PlatformRuntime,
  ProvisionScopeInput,
  RebindScopeResult,
  RebindReviewResult,
  RecentLogEvent,
  RecentLogsRead,
  ReprovisionedScope,
  ScopeCopying,
  ScopeHealth,
  ServiceMetricsRow,
  StaffMember,
  SweepRunsQuery,
  SystemSwitchesQuery,
  TenantStores,
} from './staff-client.js';
// D-84: the install review a staff admission reads before it approves a listed version.
export type { InstallReview } from './install-review.js';
export type { DirectoryHistoryNotRead } from './directory-lake-reads.js';
// #2192: one reading of a request line's outbound calls, for the control plane's request list
// and the dashboard's slide-over alike. `observability.ts` imports nothing.
// #2520: and the header the logs read sets when its page may be incomplete, which a browser client reads.
export { LOGS_INCOMPLETE_HEADER, logsIncompleteOf, outboundCallsOf } from './observability.js';
export type { LogsEmptyReason, OutboundCall } from './observability.js';
// The client package's whole surface, so a caller of either entry reaches it from here and
// no existing import moved (#971). `test/reexports.test.ts` pins that nothing is missing.
export * from '@substrat-run/control-plane-client';
