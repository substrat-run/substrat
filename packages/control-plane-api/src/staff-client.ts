import type { BuilderSenderErasure, BuilderSenderErasureInput } from './builder-turns.js';
import type { OldSpellingsReading } from './old-spellings.js';
import type { DirectoryHistoryNotRead } from './directory-lake-reads.js';
import { capabilityQuery, denialQuery } from '@substrat-run/contracts';
import type { AskMessage } from '@substrat-run/contracts/assistant-turn';
import type {
  FleetAppPlacement,
  FleetRegionSubmission,
  FleetRegistry,
  FleetRegionHealth,
  BrokerDeadLetterActionAnswer,
  BrokerDeadLetterTarget,
  BrokerDeadLettersPage,
  BrokerMoveAsk,
  BrokerPutBackAsk,
  BrokerMoveStep,
  BrokerMoveView,
  BrokerQueuePage,
  BrokerQueueMoveAnswer,
  BrokerResumeTarget,
  BrokerSendNowTarget,
  AdminAction,
  EntityGrantRevoke,
  QueryScopeInput,
  ScopeQueryResult,
  AdminLogEntry,
  BuilderTurnDetail,
  SourceBuildRecord,
  BuilderTurnsPage,
  BuilderTurnsQuery,
  ChannelName,
  ConnectionHealthPage,
  ConnectionCredentialHosts,
  UnboundConnectorVersion,
  ConnectionHealthState,
  CapabilityFilter,
  CapabilityId,
  CapabilityPage,
  DenialFilter,
  DenialSummary,
  DirectoryBackup,
  DirectoryCopyReferenceReadout,
  EdgeHealthReport,
  EntitlementGrant,
  EntitlementGrantInput,
  NotBillableInput,
  NotBillableReading,
  HostnameBinding,
  HostnameStatus,
  ImportCursorMove,
  ImportCursorMoved,
  IssueEntry,
  IssueStatus,
  IssueStatusInput,
  MeterReading,
  MigrationDiff,
  MigrationProgress,
  ModelUsageSummary,
  ModuleId,
  OpsFailureEntry,
  Page,
  PeerGrantsStatusEntry,
  PeerBinding,
  PeerSwitchResult,
  PermissionDenial,
  PermissionRegistry,
  PrincipalId,
  PlatformRequestBacklog,
  PromotionAcknowledgement,
  PromotionReviewBinding,
  Scope,
  ScopeBackup,
  ScopeId,
  ScopeStatus,
  StorageMeterReading,
  RequestRollupReading,
  CostRollupReading,
  StaffPlatformCosts,
  CostAnomalies,
  StaleScopeFindingKind,
  FailingSyncReport,
  StaleScopesReading,
  ReconcileProgressReading,
  ReconcileParityQuery,
  ReconcileParityReading,
  CostAttribution,
  MeterDaysReading,
  VerticalOwnersReading,
  SweepRunEntry,
  SweepRunKind,
  SweepRunOutcome,
  SystemGrantsStatusEntry,
  SystemSwitchRecord,
  SystemSwitchResult,
  Tenant,
  TenantId,
  TenantRole,
  TenantStatus,
  Vertical,
  VerticalChannel,
  VerticalSource,
  VerticalVersion,
  HeldScopeAcknowledgement,
  HeldScopeCopy,
} from '@substrat-run/contracts';
import type { BlobStoreRecord, KeptAddresses, TenantStoreRecord } from '@substrat-run/kernel';

import type { ClientProvisionScopeInput, PromotionImpact, RebindReview, ScopeMigrationStatus, VersionMigrations } from '@substrat-run/control-plane-client';
import type { DoNamespaceRecord } from './do-namespaces.js';
import type { RetirePlan } from './retire-plan.js';
import { logsEmptyReasonOf, logsIncompleteOf, logsUnplacedOf, type ConnectorCallsBucket, type LogsEmptyReason } from './observability.js';
import type { TenantDueEvidenceReading } from './tenant-due-evidence.js';
import type { InstallReview } from './install-review.js';
import type { PlatformRetention, PlatformRuntime } from './platform-runtime.js';
import { ControlPlaneTransport } from '@substrat-run/control-plane-client';

/** A backup whose stores a job is still moving (D-69): the 202 response. */
/** What a person accepted to make a suspended or archived app active all the same. */
export type HeldScopeAcknowledged = { [A in HeldScopeAcknowledgement]?: true };

export interface ScopeCopying {
  status: 'copying';
  capturedAt: string;
  pages: number;
  storesMoved: number;
  stores: number;
  startedAt: string;
}

/**
 * The staff surface of the control-plane API as one typed client — what the console
 * calls (#971). Where `ControlPlaneClient` is the vertical's connect seam (register a
 * tenant, gate on the lifecycle), this is the whole operator vocabulary: tenants, scopes,
 * the fleet reads, the vertical + version registry, the audit and failure logs.
 *
 * It shares everything about HOW a request is made with `ControlPlaneClient` — one
 * transport, one error (`ControlPlaneError`), one reading of a problem document. The two
 * are siblings rather than parent and child on purpose: they overlap in name (`getTenant`
 * answers `undefined` on a 404 in the connect seam, which gates on absence, and throws
 * here, where a missing tenant is a page-level failure) and a subclass would have made the
 * connect seam's gate dispatch to the staff reading.
 *
 * Every method is an arrow-function property, not a prototype method, deliberately: the
 * console hands them around unbound (`{ suspend: api.suspendScope }`), as it always has,
 * and a prototype method would lose its `this` there.
 *
 * Answers are typed, not parsed — the same trust the console's hand-rolled client had.
 */

/** What a re-run provision answers (`POST …/provision`): the vertical's reconcile answer. `owner`
 *  is `null` (#2263) for the ownerless reconcile of a vertical that keeps no owner of record. */
export interface ReprovisionedScope {
  tenantId: TenantId;
  scopeId: ScopeId;
  owner: string | null;
  storeError?: string;
}

/** One service's invocation aggregates — the control plane's observability proxy
 *  (provider-neutral seam; Cloudflare analytics is the current backend). */
export interface ServiceMetricsRow {
  service: string;
  /** Set for pushed verticals (the platform's dispatch pool), null for platform services. */
  namespace: string | null;
  requests: number;
  errors: number;
  subrequests: number;
  /** Per-request CPU time quantiles, microseconds. */
  cpuTimeP50: number;
  cpuTimeP99: number;
}

/** One log event from the control plane's observability proxy. */
export interface RecentLogEvent {
  timestamp: number | null;
  level: string | null;
  message: string | null;
  service: string | null;
  outcome: string | null;
  raw: unknown;
}

/** What `recentLogsRead` answers: the lines, and whether the plane said it may be missing some. */
export interface RecentLogsRead {
  events: RecentLogEvent[];
  /**
   * `true` when the plane set `x-substrat-logs-incomplete: 1` beside the list: the read stopped
   * before it could vouch for the whole window, so the page may be incomplete or missing newer
   * lines. `false` is its absence — the plane saying nothing, which for a complete page is all it says.
   */
  incomplete: boolean;
  /** How many lines were left out because they name no namespace (`x-substrat-logs-unplaced`), absent when none. */
  unplaced?: number;
  /** Why `events` is empty (`x-substrat-logs-empty-reason`), absent when the plane states none. */
  emptyReason?: LogsEmptyReason;
}

/**
 * One destination a deployed version was OBSERVED reaching (#859, D-46), joined with
 * whether its manifest DECLARED it.
 */
export interface ObservedEgressRow {
  service: string;
  host: string;
  /** `durable-object` egress is the half the egress worker cannot intercept (D-46). */
  origin: 'worker' | 'durable-object' | 'unknown';
  calls: number;
  lastSeen: number | null;
  sampleUrl: string | null;
  /** The version's declared surface; null = pushed before the declaration existed. */
  declared: string[] | null;
  /** Reached a host the declaration does not cover. Always false when `unenforced`. */
  undeclared: boolean;
  /** The version declares nothing, so the egress worker meters but does not enforce. */
  unenforced: boolean;
}

/**
 * #4374: the platform's mail over the last 24 hours against its daily quota, as `GET /api/mail-quota`
 * answers it. Counts only. The read answers `null` while no quota is set, since nothing is counted then.
 */
export interface PlatformMailQuota {
  /** The account's mails a day, as the control plane's setting names it. */
  quota: number;
  /** Mails the control plane sent as the platform over the last 24 hours, every app's and sign-in mail. */
  used: number;
  /** Where an app's mail stops and waits; the rest is kept for sign-in mail. */
  appLine: number;
  /** Where staff are told, once a day, in the failure digest. */
  alertAt: number;
}

export interface EgressReport {
  rows: ObservedEgressRow[];
  byService: {
    service: string;
    /** #3358: the serving script (what production serves) or a version's own preview script. */
    kind: 'serving' | 'preview';
    /** Null for a serving script whose version the registry no longer names. */
    versionId: string | null;
    version: string | null;
    declared: string[] | null;
    /** #3358: false ⇒ no span of any kind in the window, so this script's egress was NOT observed. */
    spansRecorded: boolean;
    /** Declared but never seen in the window. Not a fault — a quiet window proves nothing. */
    unused: string[];
  }[];
  /** The read was capped, so the host set is a FLOOR. Must be said out loud (#859). */
  truncated: boolean;
  servicesTruncated: boolean;
  versionsConsidered: number;
  versionsTotal: number;
  /** Head sampling rate, or null for "coverage unknown" — not the same as 1. */
  samplingRate: number | null;
  /** #3358: the scripts with no span at all in the window. Every script ⇒ nothing was observed. */
  unobserved: string[];
  hours: number;
}

/** A staff roster row (CP `staff_actor`) — who may act on the control plane. */
export interface StaffMember {
  email: string;
  /** Their identity in the admin log; null when the stored value is malformed. */
  actor: string | null;
  name: string | null;
  addedAt: string;
  /** Who granted it — null for rows that predate the Members surface. */
  addedBy: string | null;
  revokedAt: string | null;
}

export interface MembersReading {
  staff: StaffMember[];
}

/** The tenant's platform-minted stores, as the console reads them (#301, #473). */
export interface TenantStores {
  tenantStores: TenantStoreRecord[];
  blobStores: BlobStoreRecord[];
}

/**
 * The ONE pagination convention (contracts pagination.ts): every list route takes
 * `?limit&cursor&order` (limit defaults 20, max 200 at the egress) and answers
 * `{ entries, nextCursor }`. The admin log shipped this shape first; every list
 * call below now speaks it, so a view walks any list the way AdminLog always has.
 */
export interface PageQuery {
  limit?: number;
  cursor?: string;
  order?: 'asc' | 'desc';
}

/**
 * The admin-log page: the shared envelope, plus `notRead` where the rows before the directory's window were not read
 * from the lake (K-70), so a screen can say the list is whole only from that date.
 */
export type AdminLogPage = Page<AdminLogEntry> & { notRead?: DirectoryHistoryNotRead };

export interface AuditLogQuery extends PageQuery {
  tenantId?: TenantId;
  scopeId?: ScopeId;
  actor?: string;
  action?: AdminAction[];
  since?: string;
  until?: string;
}

/** The sweep-record filter (#1232) — mirrors SweepRunFilter, minus the cursor triple PageQuery carries. */
export interface SweepRunsQuery extends PageQuery {
  kind?: SweepRunKind;
  unit?: string;
  outcome?: SweepRunOutcome;
  tenantId?: TenantId;
  scopeId?: ScopeId;
  vertical?: string;
  connectionId?: string;
  since?: string;
  until?: string;
}

/**
 * `GET /connections/health` (#1690) — `status` is the DERIVED health state. No `order`:
 * the walk is ascending by connection id only, and the route refuses `desc`.
 */
export interface ConnectionHealthQuery extends Omit<PageQuery, 'order'> {
  status?: ConnectionHealthState;
  /** Free text, matched server-side before paging — so it finds rows on any page. */
  q?: string;
  provider?: string;
  tenantId?: TenantId;
}

/** The ops-failure list's server-side narrowing (#559) — `reference` is an exact
 *  match, the `reference = <id>` a CI log hands the operator. */
export interface OpsFailuresQuery extends PageQuery {
  tenantId?: TenantId;
  scopeId?: ScopeId;
  vertical?: string;
  operation?: string;
  /** The taxonomy code — the error-shape narrowing (#1233). */
  code?: string;
  /** One issue's exemplar rows (#1233) — the jump from Operations → Issues. */
  fingerprint?: string;
  reference?: string;
  since?: string;
  until?: string;
}

/** `GET /system-switches` (#1674) — the fleet read of the schedule kill switch. */
export interface SystemSwitchesQuery extends PageQuery {
  position?: 'on' | 'off' | 'all';
  tenantId?: TenantId;
  scopeId?: ScopeId;
  moduleId?: ModuleId;
  vertical?: string;
}

/** The issues read (#1233). No cursor by design — grouping IS the compression. */
export interface IssuesQuery {
  status?: IssueStatus;
  operation?: string;
  code?: string;
  limit?: number;
}

export type { ConnectorCallsBucket, PlatformRetention, PlatformRuntime };
/** One Durable Object namespace as Cloudflare describes it. */
export type DoNamespace = DoNamespaceRecord;

/** A scope's health, as `GET …/scopes/:id/health` answers it (#321, #825). */
export interface ScopeHealth {
  scopeId: ScopeId;
  status: string;
  servingRef: string | null;
  roleCount: number | null;
  roleProjectionEmpty: boolean;
  missingStores?: { binding: string; kind: 'relational' | 'blob' }[];
}

/** What the connect seam provisions, plus the storage shape the console picks. */
export interface ProvisionScopeInput extends ClientProvisionScopeInput {
  storageShape?: 'A' | 'B';
}

export interface RebindScopeResult {
  servingRef: string;
  versionId: string;
  alreadyBound?: boolean;
  tables?: number;
}

/** #2347: the target lineage's serving version over the version the scope is bound to, and its binding. */
export type RebindReviewResult = RebindReview<MigrationDiff>;

export interface BindHostnameInput {
  hostname: string;
  tenantId: TenantId;
  scopeId: ScopeId;
  surface: string;
  region?: 'eu' | null;
  canonical?: boolean;
}

/** Repeatable params (status, action) are appended once per value — the API reads them
 *  with `c.req.queries()`. `undefined` is dropped. */
/** The list read's filters, plus the page. */
export type BuilderTurnsListQuery = BuilderTurnsQuery & { limit?: number; cursor?: string };

function query(params: Record<string, string | string[] | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) for (const one of v) q.append(k, one);
    else q.append(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

const seg = encodeURIComponent;

/** `GET /assistant/status`. */
export interface AssistantStatus {
  available: boolean;
  /** `provider/modelId`, or null when there is none. */
  model: string | null;
}

export class ControlPlaneStaffClient extends ControlPlaneTransport {
  private json<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.call(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  private post = <T>(path: string, body?: unknown): Promise<T> => this.json('POST', path, body);

  // -- tenants ---------------------------------------------------------------

  listTenants = (page: PageQuery = {}): Promise<Page<Tenant>> => this.call(`/tenants${query({ ...page })}`);
  getTenant = (id: TenantId): Promise<Tenant> => this.call(`/tenants/${id}`);
  createTenant = (input: { id: TenantId; slug: string; name: string }): Promise<Tenant> =>
    this.post('/tenants', input);
  setTenantStatus = (id: TenantId, status: TenantStatus): Promise<Tenant> =>
    this.json('PATCH', `/tenants/${id}/status`, { status });
  // Reap a deleting tenant NOW (§4.8) — skips the grace window: every scope reaped,
  // PII/config directory rows cleared, the tenant row kept as a `reaped` tombstone.
  reapTenant = (id: TenantId): Promise<Tenant> => this.post(`/tenants/${id}/reap`);

  // The per-tenant store ledgers as inventory (#301 D1, #473 R2): which database and
  // which bucket hold this tenant's bytes. Read-only — stores are minted by
  // provisioning, never from here.
  tenantStores = (id: TenantId): Promise<TenantStores> => this.call(`/tenants/${id}/stores`);

  listEntitlements = (id: TenantId): Promise<EntitlementGrant[]> => this.call(`/tenants/${id}/entitlements`);
  // The key rides in the PATH, so it is encoded (#691). `entitlementGrant` accepts any
  // non-empty string — looser than the manifest's `/^[a-z0-9-]+$/` — precisely so a
  // legacy grant like `t-0wv2mwk4j5/crm-eff` round-trips. Unencoded, its slash forked the
  // route and the console could neither grant nor REVOKE the very rows that needed
  // cleaning up, which is what forced the hand-curl.
  grantEntitlement = (id: TenantId, key: string, plan?: EntitlementGrantInput): Promise<EntitlementGrant[]> =>
    this.json('PUT', `/tenants/${id}/entitlements/${seg(key)}`, plan);
  revokeEntitlement = (id: TenantId, key: string): Promise<EntitlementGrant[]> =>
    this.json('DELETE', `/tenants/${id}/entitlements/${seg(key)}`);
  // Staff's mark that the platform does not bill a team (D-88 amendment, proposed): a reason is
  // required, and ending it keeps the month it ended in unbilled.
  readNotBillable = (id: TenantId): Promise<NotBillableReading> => this.call(`/tenants/${id}/billing/not-billable`);
  markNotBillable = (id: TenantId, input: NotBillableInput): Promise<NotBillableReading> =>
    this.json('PUT', `/tenants/${id}/billing/not-billable`, input);
  endNotBillable = (id: TenantId): Promise<NotBillableReading> => this.json('DELETE', `/tenants/${id}/billing/not-billable`);

  // -- platform --------------------------------------------------------------

  // Where the platform's compute and stores live — the account + dispatch namespace the
  // refs this console renders resolve in, so a scope's script or a tenant's database can
  // be a LINK into the Cloudflare dashboard rather than an id to search for. Answers
  // null on a control plane with no runtime configured (self-host): the views then show
  // the same identifiers, unlinked.
  platformRuntime = (): Promise<PlatformRuntime | null> => this.call('/platform/runtime');
  // How long an archived scope and a stored backup are kept. Null: this plane did not say.
  platformRetention = (): Promise<PlatformRetention | null> => this.call('/platform/retention');
  // The Durable Object namespaces one script defines, scope-class first — the ids the
  // dashboard addresses a namespace by. 501s when the control plane has no lookup
  // configured, which callers treat as "link to the list instead".
  doNamespaces = (script: string): Promise<DoNamespace[]> =>
    this.call(`/platform/do-namespaces${query({ script })}`);

  // §5's meters 1 and 2 (#38) — tenants + effective-active scopes, and the entitlement
  // store grouped by SKU and tier. Computed platform-side because the billable rule
  // (a scope is billable only if its tenant is active; expiry decided at `readAt`)
  // belongs to one definition, not to whichever surface renders it. Omit `tenantId`
  // for the fleet reading.
  readMeters = (tenantId?: TenantId): Promise<MeterReading> => this.call(`/meters${query({ tenantId })}`);
  // Storage (#1524): one PAGE of a tenant's scope-database sizes, read on demand. Each
  // scope read wakes its Durable Object, so the card calls this only when a person asks,
  // and walks further pages with `cursor` one press at a time.
  readStorage = (tenantId: TenantId, cursor?: ScopeId): Promise<StorageMeterReading> =>
    this.call(`/meters/storage${query({ tenantId, cursor })}`);
  // Requests (#2501): the stored daily request counts per (tenant, vertical, scope) over an
  // inclusive window of UTC days (by default the 31 days ending today), and which of those days the
  // rollup has read. Every count is an estimate. Omit `tenantId` for the fleet.
  readRequestRollup = (
    q: { tenantId?: TenantId; scopeId?: ScopeId; vertical?: string; since?: string; until?: string; limit?: number } = {},
  ): Promise<RequestRollupReading> => this.call(`/meters/requests${query({ ...q })}`);
  // Cloudflare costs (#3316): the stored cost inputs per (day, script, scope, Durable Object class,
  // billed dimension), attributed through the directory, over an inclusive window of UTC days (by
  // default the 31 days ending today), and which of those days the rollup has read. Quantities only.
  readCloudflareCosts = (
    q: { tenantId?: TenantId; scopeId?: ScopeId; vertical?: string; attribution?: CostAttribution; since?: string; until?: string; limit?: number; cursor?: string } = {},
  ): Promise<CostRollupReading> => this.call(`/meters/cloudflare-costs${query({ ...q })}`);
  // The whole window of cost rows (#3316): one page after another with `nextCursor` until the plane
  // says the window is whole, so no row is left behind a page's cap. `days` is the first page's.
  readAllCloudflareCosts = async (
    q: { tenantId?: TenantId; scopeId?: ScopeId; vertical?: string; attribution?: CostAttribution; since?: string; until?: string; limit?: number } = {},
  ): Promise<CostRollupReading> => {
    const first = await this.readCloudflareCosts(q);
    const rows = [...first.rows];
    for (let page = first; page.nextCursor; ) {
      page = await this.readCloudflareCosts({ ...q, cursor: page.nextCursor });
      rows.push(...page.rows);
    }
    return { ...first, rows, truncated: false, nextCursor: null };
  };
  // Platform cost (#3316): per tenant and day, the attributed Cloudflare cost at list price, the
  // markup and the price, each tenant's costliest verticals and preview share, and the residual no
  // tenant is charged for, over `days` closed UTC days (default 30) ending `until` (default yesterday).
  readPlatformCosts = (q: { days?: number; until?: string } = {}): Promise<StaffPlatformCosts> =>
    this.call(`/meters/platform-costs${query({ ...q })}`);
  // Cost anomalies (#3316): Durable Object rows read and written per class and closed UTC day, each
  // against the day before and a ceiling, over `days` days (default 8) ending `until` (default yesterday).
  readCostAnomalies = (q: { days?: number; until?: string } = {}): Promise<CostAnomalies> =>
    this.call(`/meters/cost-anomalies${query({ ...q })}`);
  // #4374: the platform's mail over the last 24 hours against its daily quota; `null` while none is set.
  readMailQuota = (): Promise<PlatformMailQuota | null> => this.call('/mail-quota');
  // The daily stale-scopes report (#3313): every scope nothing will clean up, as the latest daily
  // pass found it, with when each finding was first and last seen, and that report's record.
  readStaleScopes = (q: { tenantId?: TenantId; finding?: StaleScopeFindingKind; limit?: number } = {}): Promise<StaleScopesReading> =>
    this.call(`/stale-scopes${query({ ...q })}`);
  // Meter days (#2501): meters 1 and 2 per tenant as the first scheduled pass of each UTC day found
  // them, over an inclusive window of days (by default the 31 days ending today), and which of
  // those days were taken. Omit `tenantId` for the fleet.
  readMeterDays = (q: { tenantId?: TenantId; since?: string; until?: string; limit?: number } = {}): Promise<MeterDaysReading> =>
    this.call(`/meters/days${query({ ...q })}`);
  // Meter 3 (#1054) — model usage, the one D-30 could not compute: the lines the
  // `model-usage` intents drained into the directory, folded per (tenant, vertical,
  // model) with the platform's margin applied at read time. Defaults to the current
  // calendar month so far; omit `tenantId` for the fleet.
  readModelUsage = (q: { tenantId?: TenantId; since?: string; until?: string } = {}): Promise<ModelUsageSummary> =>
    this.call(`/model-usage/summary${query({ ...q })}`);

  // -- scopes ----------------------------------------------------------------

  listScopes = (filter?: { tenantId?: TenantId; status?: ScopeStatus[]; vertical?: string } & PageQuery): Promise<Page<Scope>> =>
    this.call(`/scopes${query({ ...filter })}`);
  // Fleet migration progress (kernel-design §5.3, #49): "release N: X/Y
  // migrated, P pending, F failed" against the deployment's frontier.
  migrationProgress = (vertical?: string): Promise<MigrationProgress> =>
    this.call(`/fleet/migrations${query({ vertical })}`);
  getScope = (tenantId: TenantId, scopeId: ScopeId): Promise<Scope> =>
    this.call(`/tenants/${tenantId}/scopes/${scopeId}`);
  // Scope health (#321): an ACTIVE scope with a resolvable serving script but an empty
  // role projection serves traffic every check denies — surfaced as a platform condition
  // here instead of only as a per-app 403. `missingStores` (#825) is the same kind of
  // condition one layer down: a per-tenant store the vertical declares that this tenant
  // was never minted, invisible until the code touches it.
  scopeHealth = (tenantId: TenantId, scopeId: ScopeId): Promise<ScopeHealth> =>
    this.call(`/tenants/${tenantId}/scopes/${scopeId}/health`);

  // How far one scope has migrated, asked of its app when the page is opened.
  scopeMigrationStatus = (tenantId: TenantId, scopeId: ScopeId): Promise<ScopeMigrationStatus> =>
    this.call(`/tenants/${tenantId}/scopes/${scopeId}/migration-status`);

  // The K-35 denial log (#867) — the scope's own record of every ENFORCED permission
  // refusal. Summary first: the raw log's volume is attacker-influenceable (a probing
  // client mints rows), so bucketing is what keeps a quiet actor visible next to a loud
  // one. The rows are the drill-down behind a bucket.
  denialSummary = (t: TenantId, s: ScopeId, filter?: DenialFilter): Promise<DenialSummary> =>
    this.call(`/tenants/${t}/scopes/${s}/denials/summary${denialQuery(filter)}`);
  listDenials = (t: TenantId, s: ScopeId, filter?: DenialFilter): Promise<PermissionDenial[]> =>
    this.call(`/tenants/${t}/scopes/${s}/denials${denialQuery(filter)}`);

  // The operator's read of a scope's capabilities (#1686). Staff-only server-side; a
  // deployment predating the route answers 404/501 like the other late reads. Records only.
  listCapabilities = (t: TenantId, s: ScopeId, filter?: CapabilityFilter): Promise<CapabilityPage> =>
    this.call(`/tenants/${t}/scopes/${s}/capabilities${capabilityQuery(filter)}`);
  // …and its revoke, the lever for a leaked link. Staff-only server-side too, and audited there.
  // Idempotent; a deployment predating the far end answers 501, relayed verbatim.
  revokeCapability = (t: TenantId, s: ScopeId, id: CapabilityId): Promise<void> =>
    this.post(`/tenants/${t}/scopes/${s}/capabilities/${id}/revoke`);

  // The #1666 schedule kill switch, read and moved from the console (#1674/#1675). No
  // new permission surface here — the route is already staff-only server-side
  // (`confinedTenant`), and the console is a staff session. `moduleId` is the module's
  // manifest id (e.g. '@substrat-run/engine-absence'), always read off a status entry
  // rather than typed by hand. A deployment predating the route answers 501, which
  // `ControlPlaneError` relays verbatim (never a wrong `on`).
  // #3474: the app's delivery-broker dead letter, through one of its instances. Staff are given
  // metadata only: the plane strips the content server-side (and asks the deployment without it), so
  // nothing here can ask for more. A plane predating the route, or an app running no broker, is a 404.
  brokerDeadLetters = (t: TenantId, s: ScopeId): Promise<BrokerDeadLettersPage> =>
    this.call(`/tenants/${t}/scopes/${s}/broker/dead-letters`);
  // #3877: the same broker's queue: each receiver's share and pause, the oldest pending deliveries, no content.
  brokerQueue = (t: TenantId, s: ScopeId): Promise<BrokerQueuePage> => this.call(`/tenants/${t}/scopes/${s}/broker/queue`);
  // …end a receiver's pause now, or make a waiting message due now, audited under the staff actor.
  resumeBrokerReceiver = (t: TenantId, s: ScopeId, target: BrokerResumeTarget): Promise<BrokerQueueMoveAnswer> =>
    this.post(`/tenants/${t}/scopes/${s}/broker/queue/resume`, target);
  sendBrokerMessageNow = (t: TenantId, s: ScopeId, target: BrokerSendNowTarget): Promise<BrokerQueueMoveAnswer> =>
    this.post(`/tenants/${t}/scopes/${s}/broker/queue/send-now`, target);
  // #3466: where the app's delivery broker lives; a move of it, and the calls that put one back. `script` names
  // one an earlier call was made on, whose instances have left it since.
  brokerMove = (t: TenantId, s: ScopeId, script?: string): Promise<BrokerMoveView> =>
    this.call(`/tenants/${t}/scopes/${s}/broker/move${script ? `?script=${encodeURIComponent(script)}` : ''}`);
  moveBroker = (t: TenantId, s: ScopeId, ask: BrokerMoveAsk): Promise<BrokerMoveView> => this.post(`/tenants/${t}/scopes/${s}/broker/move`, ask);
  // `put-back` is refused unless `ask` says what it loses and sends again.
  brokerMoveStep = (t: TenantId, s: ScopeId, step: BrokerMoveStep, script?: string, ask?: BrokerPutBackAsk): Promise<BrokerMoveView> =>
    this.post(`/tenants/${t}/scopes/${s}/broker/move/${step}${script ? `?script=${encodeURIComponent(script)}` : ''}`, ask ?? {});
  // …resend or discard one, audited on the admin log under the staff actor.
  moveBrokerDeadLetter = (
    t: TenantId,
    s: ScopeId,
    verb: 'resend' | 'discard',
    target: BrokerDeadLetterTarget,
  ): Promise<BrokerDeadLetterActionAnswer> => this.post(`/tenants/${t}/scopes/${s}/broker/dead-letters/${verb}`, target);

  systemGrantsStatus = (t: TenantId, s: ScopeId): Promise<SystemGrantsStatusEntry[]> =>
    this.call(`/tenants/${t}/scopes/${s}/system-grants`);
  // DELETE on the switch route (#1676) — `reason` is required server-side
  // (`z.string().trim().min(1).max(500)`) and lands on the admin log beside the actor.
  switchScheduleOff = (t: TenantId, s: ScopeId, moduleId: ModuleId, reason: string): Promise<SystemSwitchResult> =>
    this.json('DELETE', `/tenants/${t}/scopes/${s}/system-grants`, {
      moduleId,
      reason,
    });
  // POST on the same route — the only way back on; restores exactly what the DELETE took.
  switchScheduleOn = (t: TenantId, s: ScopeId, moduleId: ModuleId, reason: string): Promise<SystemSwitchResult> =>
    this.post(`/tenants/${t}/scopes/${s}/system-grants`, { moduleId, reason });

  // The #1706 peer kill switch, read and moved from the console. The route admits a
  // tenant's own credential as well as staff (unlike the schedule switch above), because
  // it answers a question about the tenant's own two apps; the console is a staff session
  // either way. `vertical` is the CALLING vertical's registry slug, always read off a
  // status entry rather than typed by hand. A deployment predating the route answers 501,
  // which `ControlPlaneError` relays verbatim (never a wrong `on`).
  peerGrantsStatus = (t: TenantId, s: ScopeId): Promise<PeerGrantsStatusEntry[]> =>
    this.call(`/tenants/${t}/scopes/${s}/peer-grants`);

  peerBinding = (t: TenantId, s: ScopeId, vertical: string): Promise<PeerBinding | null> =>
    this.call(`/tenants/${t}/scopes/${s}/peer-bindings?${new URLSearchParams({ vertical })}`);

  peerBindings = (t: TenantId, s: ScopeId): Promise<PeerBinding[]> =>
    this.call(`/tenants/${t}/scopes/${s}/peer-bindings`);
  // DELETE on the switch route — `reason` is required server-side and lands on the admin
  // log beside the actor, exactly as the schedule switch's does.
  switchPeerOff = (t: TenantId, s: ScopeId, vertical: string, reason: string): Promise<PeerSwitchResult> =>
    this.json('DELETE', `/tenants/${t}/scopes/${s}/peer-grants`, {
      vertical,
      reason,
    });
  // POST on the same route — the only way back on; restores exactly what the DELETE took.
  switchPeerOn = (t: TenantId, s: ScopeId, vertical: string, reason: string): Promise<PeerSwitchResult> =>
    this.post(`/tenants/${t}/scopes/${s}/peer-grants`, { vertical, reason });

  // #1705 PR 3: where each cross-vertical edge of a tenant stands, read live through the
  // sweep's own reach, and the replay lever on a consumer scope. The lever's body carries its
  // acknowledgement literal. Without it the plane refuses in the words it stands for.
  // `focus` narrows the read to one scope's edges, into it and out of it.
  crossVerticalEdges = (t: TenantId, focus?: ScopeId): Promise<EdgeHealthReport> =>
    this.call(
      `/tenants/${t}/cross-vertical/edges${focus ? `?scopeId=${seg(focus)}` : ''}`,
    );
  moveImportCursor = (t: TenantId, s: ScopeId, move: ImportCursorMove): Promise<ImportCursorMoved> =>
    this.post(`/tenants/${t}/scopes/${s}/import-cursor`, move);

  provisionScope = (input: ProvisionScopeInput): Promise<Scope> => this.post('/scopes', input);

  // One method per audited transition, mirroring the API and HostAdmin. The
  // console renders only legal transitions; the graph is enforced below.
  // provisioning → active: the vertical has confirmed the scope exists (K-31).
  activateScope = (t: TenantId, s: ScopeId): Promise<Scope> => this.post(`/tenants/${t}/scopes/${s}/activate`);
  suspendScope = (t: TenantId, s: ScopeId): Promise<Scope> => this.post(`/tenants/${t}/scopes/${s}/suspend`);
  // K-79: a suspended or archived app whose data waits to be migrated is copied before it is active again. A refusal
  // a person may go on past names what it asks them to accept (`heldScopeAsks`), all of it sent in one request.
  unsuspendScope = (t: TenantId, s: ScopeId, opts?: HeldScopeAcknowledged): Promise<Scope & { copy?: HeldScopeCopy }> =>
    this.post(`/tenants/${t}/scopes/${s}/unsuspend`, opts && { acknowledge: opts });
  /**
   * Re-run the vertical's provision for a scope that already has one — NOT a status
   * transition, which is why it sits outside the ladder above and outside
   * `availableActions`. Nothing about the scope's state changes; what happens is that
   * everything provisioning delivers is delivered again: entitlements, identity links,
   * connection grants, and the vertical's OWN `onProvision` hook.
   *
   * Idempotent at the far end (K-31), so it is safe to press twice. It is the lever
   * for two shapes of stuck install: the #332 lockout (roles projected, zero tuples,
   * every login denied), and an install that predates something its vertical now mints
   * for itself at provision — a new service principal, say — which no other path can
   * ever deliver, because provision runs at install and never again.
   */
  reprovisionScope = (t: TenantId, s: ScopeId): Promise<ReprovisionedScope> => this.post(`/tenants/${t}/scopes/${s}/provision`);
  // #4696: the plan a retirement is confirmed against. Sent back as `plan` to the archive and the reap,
  // which refuse when the family, a state or a name moved since; an archive given one answers the plan it left.
  retirePlan = (t: TenantId, s: ScopeId): Promise<RetirePlan> => this.call(`/tenants/${t}/scopes/${s}/retire-plan`);
  archiveScope = (t: TenantId, s: ScopeId, opts?: { backup?: boolean; plan?: RetirePlan }): Promise<Scope & { plan?: RetirePlan; releasedAddresses?: string[] }> =>
    this.post(`/tenants/${t}/scopes/${s}/archive`, opts);
  // #5796: how many platform addresses the team's archived apps keep, and which archiving `archiving` would release.
  keptAddresses = (t: TenantId, archiving: readonly ScopeId[] = []): Promise<KeptAddresses> =>
    this.call(`/tenants/${t}/kept-addresses${archiving.length > 0 ? `?archiving=${archiving.join(',')}` : ''}`);
  unarchiveScope = (t: TenantId, s: ScopeId, opts?: HeldScopeAcknowledged): Promise<Scope & { copy?: HeldScopeCopy }> =>
    this.post(`/tenants/${t}/scopes/${s}/unarchive`, opts && { acknowledge: opts });
  // archived → reaped (§4.4): irreversibly wipe the scope's DO storage, keeping the
  // directory row as a tombstone. Staff-only server-side; the console arms it behind a
  // type-to-confirm dialog because, unlike archive, there is no restore.
  //
  // `backup: true` is sent ALWAYS, never omitted (#493): the control plane treats an
  // explicit ask as "back up or refuse", so a console reap can never quietly wipe a
  // scope because the backup bucket went unbound. The returned `backup` names the copy
  // that landed — the operator's proof it exists, and the address to restore from.
  reapScope = (
    t: TenantId,
    s: ScopeId,
    // #4696: `plan` holds the reap to what was confirmed; `releaseNames` lets it release the plan's names after its copy.
    opts: { backup?: boolean; plan?: RetirePlan; releaseNames?: true } = { backup: true },
    // `storageStranded`: the directory changed, but some storage could not be reached or wiped (recorded as stranded).
  ): Promise<Scope & { backup: ScopeBackup | null; storageStranded?: true }> =>
    this.post(`/tenants/${t}/scopes/${s}/reap`, opts);
  // Move ONE scope onto a DIFFERENT vertical lineage's serving script (#389) — the
  // update-rebind behind retiring a lineage in favour of another. Data-first with the
  // source script kept as the backout. `ackMigrations` is the digest gate's override:
  // the control plane refuses the crossing when the two lineages' migration digests
  // differ unless the operator acknowledges what it applies — bound (#2347) to the review
  // `rebindReview` returned, which the plane refuses once a promote on either lineage has
  // moved what it showed. `abandonData`
  // is deliberately NOT exposed — it exists for pre-#236 relic scripts only, and a
  // console that offers it invites moving an install while leaving its data behind.
  rebindScopeVertical = (
    t: TenantId,
    s: ScopeId,
    vertical: string,
    opts: { ackMigrations?: boolean; acknowledge?: { review?: PromotionReviewBinding } } = {},
  ): Promise<RebindScopeResult> =>
    this.post(
      `/tenants/${t}/scopes/${s}/rebind-vertical`,
      { vertical, ...opts },
    );
  /** #2347: what rebinding the scope onto `vertical` would apply, and the binding its acknowledgement carries. */
  rebindReview = (t: TenantId, s: ScopeId, vertical: string): Promise<RebindReviewResult> =>
    this.call(`/tenants/${t}/scopes/${s}/rebind-review?vertical=${seg(vertical)}`);
  /** The copies held for a scope, newest first — readable after the reap (the tombstone survives). */
  listScopeBackups = (t: TenantId, s: ScopeId): Promise<ScopeBackup[]> =>
    this.call(`/tenants/${t}/scopes/${s}/backups`);
  /**
   * Take a copy without reaping. A 201 is the backup; a 202 (`status: 'copying'`) is one whose scope
   * stores a job is still copying (D-69). Ask for that one again with its `capturedAt`: a call without
   * it, once the job is done, takes a new backup.
   */
  backupScope = (t: TenantId, s: ScopeId, capturedAt?: string): Promise<ScopeBackup | ScopeCopying> =>
    this.post(`/tenants/${t}/scopes/${s}/backups`, capturedAt === undefined ? undefined : { capturedAt });
  // The PLATFORM's own copies (#40) — the directory, not a tenant's scope. Read and
  // take-now only: `POST /directory/restore` is deliberately NOT on this client. A
  // one-click replace-the-whole-directory control is well past what a type-to-confirm
  // dialog can guard (its blast radius is every tenant at once), and the scenario it
  // exists for is one where the directory is GONE — a recovery path that assumes a
  // healthy console is a recovery path that is not there when it is needed. Restore is
  // a deliberate API call from the runbook (control-plane.md §4.9).
  //
  // A 501 here is meaningful, not an error to swallow: it means no backup store is
  // bound, i.e. this control plane keeps NO platform copy. The view renders that as
  // the alarm it is.
  listDirectoryBackups = (): Promise<DirectoryBackup[]> => this.call('/directory/backups');
  backupDirectory = (): Promise<DirectoryBackup> => this.post('/directory/backups');
  /** #3389: can the last by-reference directory copy be relied on, and what is filed against it. */
  directoryCopyReference = (): Promise<DirectoryCopyReferenceReadout> => this.call('/directory/backups/reference');
  // Hard-delete a SNAPSHOT fork (forkedFrom set): wipes its storage, hostnames, and the
  // row (unlike reap, which keeps a tombstone). Refused (409) on a non-fork primary scope.
  // `storageStranded` as on the reap: the row is gone, but some storage could not be reached or wiped.
  deleteScope = (t: TenantId, s: ScopeId): Promise<{ deleted: ScopeId; storageStranded?: true }> =>
    this.json('DELETE', `/tenants/${t}/scopes/${s}`);
  // #5537: the same delete after a copy the plane takes and checks, refused where it cannot; `plan` holds it to what the
  // person confirmed (#4696). The fork's row goes with it, and no route reads a deleted fork's copy. `withoutCopy` is a
  // person's answer to a refused copy (`copyRefusalOf`): delete anyway, and keep their reason. A route of its own, so a
  // plane older than this client refuses and deletes nothing.
  deleteScopeAfterCopy = (
    t: TenantId,
    s: ScopeId,
    opts: { plan?: RetirePlan; withoutCopy?: { reason: string } } = {},
  ): Promise<{ deleted: ScopeId; storageStranded?: true; backup?: ScopeBackup }> =>
    this.post(`/tenants/${t}/scopes/${s}/delete`, opts);

  // No route DEFINES a role, by design: what a role means is the permission checkpoint.
  // Cursor is the composite `${tenantId}|${roleKey}` sort key (scope-host.ts listRoles).
  listRoles = (filter?: { tenantId?: TenantId; source?: string } & PageQuery): Promise<Page<TenantRole>> =>
    this.call(`/roles${query({ ...filter })}`);
  /**
   * #4576: give a person a role the team already defines, at the team's node, so every scope of the
   * team holds it. Recorded in the admin log; a role holding a key reserved to a system principal is
   * refused (`forbidden`).
   */
  assignRole = (t: TenantId, assignment: { principalId: PrincipalId; roleKey: string }): Promise<void> =>
    this.post(`/tenants/${t}/role-assignments`, assignment);
  /** #4576: take it back. Tombstoned (K-21) and idempotent, so a repeat is a no-op. Recorded in the admin log. */
  unassignRole = (t: TenantId, assignment: { principalId: PrincipalId; roleKey: string }): Promise<void> =>
    this.json('DELETE', `/tenants/${t}/role-assignments`, assignment);

  /**
   * #4586: take back one permission one person holds on one entity of a scope. Tombstoned (K-21) and
   * idempotent: a repeat, or a grant never made, answers `changed: false`. Recorded in the admin log.
   */
  revokeEntityGrant = (
    t: TenantId,
    s: ScopeId,
    revoke: Pick<EntityGrantRevoke, 'principalId' | 'permission' | 'entity'>,
  ): Promise<{ changed: boolean }> => this.json('DELETE', `/tenants/${t}/scopes/${s}/entity-grants`, revoke);

  /**
   * One read-only SQL statement against a scope's database, the route the SQL console (#219) has:
   * audited as a delegated read with the statement, and refused unless the statement is read-only.
   */
  queryScope = (t: TenantId, s: ScopeId, input: QueryScopeInput): Promise<ScopeQueryResult> =>
    this.post(`/tenants/${t}/scopes/${s}/query`, input);

  // The hostname map (§4.7). `resolveHostname` is absent on purpose — that is the
  // router's per-request path, not a staff action, and it is not on this surface.
  listHostnames = (filter?: { tenantId?: TenantId; scopeId?: ScopeId } & PageQuery): Promise<Page<HostnameBinding>> =>
    this.call(`/hostnames${query({ ...filter })}`);
  bindHostname = (input: BindHostnameInput): Promise<HostnameBinding> => this.post('/hostnames', input);
  setHostnameStatus = (hostname: string, status: HostnameStatus, note?: string): Promise<HostnameBinding> =>
    this.json('PATCH', `/hostnames/${seg(hostname)}/status`, { status, note });
  // Release a bound name — what a retire pass runs before reaping a scope, so the
  // reap's bound-hostname guard is satisfied and the router stops resolving it.
  unbindHostname = (hostname: string): Promise<void> => this.json('DELETE', `/hostnames/${seg(hostname)}`);

  /**
   * Create one instance of a vertical (K-31). The control plane calls the
   * vertical, because only it can create a usable scope DO.
   *
   * Call this AFTER `provisionScope`: the plane reads the scope's row first and
   * refuses one that is not recorded for this app. The row stays `provisioning`
   * until `activateScope`, so a failure here leaves nothing serving.
   *
   * The answer names the version on the scope's record, or why it has none (`notBound`): a first install gets it
   * with `activateScope`.
   */
  provisionInstance = (
    verticalSlug: string,
    input: { tenantId: TenantId; scopeId: ScopeId; owner: string; slug: string; name: string },
  ): Promise<{ tenantId: TenantId; scopeId: ScopeId; owner: string; boundVersionId?: string | null; notBound?: string }> =>
    this.post(
      `/verticals/${seg(verticalSlug)}/instances`,
      input,
    );

  // -- logs and fleet reads --------------------------------------------------

  adminLog = (q: AuditLogQuery = {}): Promise<AdminLogPage> => this.call(`/admin-log${query({ ...q })}`);

  // Operational failures (#559) — what the platform could NOT do, durable and
  // queryable, distinct from the admin log's successful mutations. Newest first
  // by default; `reference` finds the row a `reference = <id>` CI error names.
  listOpsFailures = (q: OpsFailuresQuery = {}): Promise<Page<OpsFailureEntry>> =>
    this.call(`/ops-failures${query({ ...q })}`);
  // #5537: the copies reaps could not wipe, still named (state `stranded`), oldest first; one page.
  listStrandedCopies = (): Promise<{ copies: { tenantId: TenantId; scopeId: ScopeId; scriptRef: string; moveId: string }[]; truncated: boolean }> =>
    this.call('/scope-copies/stranded');
  // #1722: the copies a move left that a wipe refused, not resolved yet; one page of the ledger, which may list nothing and
  // still have a next. `kept: null`: its store did not answer; `scriptGone`: nothing ever will.
  listKeptCopies = (q: { cursor?: string; limit?: number } = {}): Promise<{
    copies: { tenantId: TenantId; scopeId: ScopeId; scriptRef: string; moveId: string; kept: { keptAt: string } | null; scriptGone?: true }[];
    nextCursor: string | null;
  }> => this.call(`/scope-copies/kept${query({ ...q })}`);
  // The fleet's sweep record (#1232) — connections polled, schedules fired or
  // skipped, freshness verdicts. Newest first; 14-day retention.
  listSweepRuns = (q: SweepRunsQuery = {}): Promise<Page<SweepRunEntry>> =>
    this.call(`/sweep-runs${query({ ...q })}`);
  // Syncs with no success for a day while attempted, oldest first. Derived from the sweep record.
  listFailingSyncs = (q: { tenantId?: TenantId } = {}): Promise<FailingSyncReport> =>
    this.call(`/failing-syncs${query({ ...q })}`);
  // The builder studio's turns, every team, newest first — how a turn ended, the gates
  // its last run left red, and (one turn opened) every event it recorded.
  listBuilderTurns = (q: BuilderTurnsListQuery = {}): Promise<BuilderTurnsPage> =>
    this.call(`/builder-turns${query({ ...q, troubled: q.troubled ? 'true' : undefined })}`);
  getBuilderTurn = (turnId: string): Promise<BuilderTurnDetail> => this.call(`/builder-turns/${seg(turnId)}`);
  // Count, then erase, one person's messages in the studio's record (#4379). A dry run unless `apply`;
  // `more` says another run is needed.
  eraseBuilderSender = (input: BuilderSenderErasureInput): Promise<BuilderSenderErasure> => this.post('/builder-erasures', input);
  getBuilderBuild = (tenantId: string, buildId: string): Promise<SourceBuildRecord> =>
    this.call(`/builder-builds/${seg(tenantId)}/${seg(buildId)}`);
  // The schedule kill-switch fleet read (#1674) — every (tenant, scope, module) the
  // directory records a switch position for. `position` defaults to `off` server-side:
  // "what is switched off across the fleet" is the question this read exists to answer.
  listSystemSwitches = (q: SystemSwitchesQuery = {}): Promise<Page<SystemSwitchRecord>> =>
    this.call(`/system-switches${query({ ...q })}`);
  // Fleet-wide connection health (#1690) — every tenant's connections with their
  // derived health, refresh-expiry warning, and connector dead letters per provider.
  listConnectionHealth = (q: ConnectionHealthQuery = {}): Promise<ConnectionHealthPage> =>
    this.call(`/connections/health${query({ ...q })}`);
  // D-81 (#3640): where one connection's credential may be sent, and whether that is enforced.
  connectionCredentialHosts = (tenantId: string, connectionId: string): Promise<ConnectionCredentialHosts> =>
    this.call(`/tenants/${seg(tenantId)}/connections/${seg(connectionId)}/credential-hosts`);
  // D-81 (#3640): running versions whose vertical-defined connectors bind a secret to no host.
  // One page of the registry's verticals per call; `nextCursor` is a vertical slug.
  listUnboundConnectorVersions = (page: PageQuery = {}): Promise<Page<UnboundConnectorVersion>> =>
    this.call(`/connectors/unbound-credentials${query({ ...page })}`);
  // Connector calls per provider over a window (#1691) — the trend behind the health
  // line. 501s where the control plane names no connector-call dataset.
  connectorCalls = (q: { hours: number; provider?: string }): Promise<{ hours: number; buckets: ConnectorCallsBucket[] }> =>
    this.call(`/connections/calls${query({ ...q })}`);
  // Failures grouped by fingerprint (#1233) — counted defects with a lifecycle.
  // `{ entries }` alone: the server sends no cursor, deliberately.
  listIssues = (q: IssuesQuery = {}): Promise<{ entries: IssueEntry[] }> => this.call(`/issues${query({ ...q })}`);
  // The staff verdict: resolve / ignore / reopen. The fingerprint rides in the
  // body — it embeds U+001F, and a path segment would demand percent-encoding
  // every caller can get subtly wrong.
  setIssueStatus = (fingerprint: string, status: IssueStatusInput): Promise<IssueEntry> =>
    this.json('PUT', '/issues/status', { fingerprint, status });

  // -- vertical + version registry (orchestration.md §5.6) ----------------
  // The staff surface for the two human checkpoints: admit/reject a version,
  // and promote a channel — which refuses a changed permission/migration digest
  // unless acknowledged. Register is a producer action; publishing a version
  // (with digests from a build) is CI/CLI, not hand-entry.
  listVerticals = (page: PageQuery = {}): Promise<Page<Vertical>> => this.call(`/verticals${query({ ...page })}`);
  registerVertical = (input: { slug: string; name: string; source: VerticalSource }): Promise<Vertical> =>
    this.post('/verticals', input);
  listVersions = (slug: string, page: PageQuery = {}): Promise<Page<VerticalVersion>> =>
    this.call(`/verticals/${seg(slug)}/versions${query({ ...page })}`);
  /** #3613: the install review of one version, a pending one included: what admitting a listed app's version reads. */
  versionInstallReview = (slug: string, id: string): Promise<InstallReview> =>
    this.call(`/verticals/${seg(slug)}/versions/${seg(id)}/install-review`);
  /** #3613: `review` is the digest of the version's install review the admission was made on. */
  admitVersion = (slug: string, id: string, review?: { digest: string }): Promise<VerticalVersion> =>
    this.post(`/verticals/${seg(slug)}/versions/${id}/admit`, review ? { review } : undefined);
  rejectVersion = (slug: string, id: string, note: string): Promise<VerticalVersion> =>
    this.post(`/verticals/${seg(slug)}/versions/${id}/reject`, { note });
  /** #3374 (c): a version's retirement date, at least 90 days out, never moved earlier. */
  setVersionRetirement = (slug: string, id: string, retiresAt: string): Promise<VerticalVersion> =>
    this.post(`/verticals/${seg(slug)}/versions/${seg(id)}/retirement`, { retiresAt });
  listChannels = (slug: string, page: PageQuery = {}): Promise<Page<VerticalChannel>> =>
    this.call(`/verticals/${seg(slug)}/channels${query({ ...page })}`);
  // Publish/unpublish to the PUBLIC marketplace (marketplace-publish.md §5) — the staff
  // admission of a builder's publish request. The API refuses `listed: true` while prod
  // points at an auto-admitted version; that refusal is surfaced verbatim, not pre-checked.
  setVerticalListed = (slug: string, listed: boolean): Promise<{ slug: string; listed: boolean }> =>
    this.post(`/verticals/${seg(slug)}/listing`, { listed });
  // The install kill-switch: block/unblock NEW installs (existing scopes keep serving).
  setInstallsBlocked = (slug: string, blocked: boolean): Promise<{ slug: string; installsBlocked: boolean }> =>
    this.post(`/verticals/${seg(slug)}/install-block`, {
      blocked,
    });
  // Grant/revoke the tenant-provisioner capability (#412): whether this vertical's scopes
  // may enqueue provision-tenant / set-entitlements intents the platform executes.
  setTenantProvisioner = (slug: string, granted: boolean): Promise<{ slug: string; tenantProvisioner: boolean }> =>
    this.post(
      `/verticals/${seg(slug)}/tenant-provisioner`,
      { granted },
    );
  // Grant/revoke the email-sender capability (#303): whether this vertical's scopes may POST
  // to the /internal/email/send relay and have transactional mail sent on their behalf.
  setEmailSender = (slug: string, granted: boolean): Promise<{ slug: string; emailSender: boolean }> =>
    this.post(`/verticals/${seg(slug)}/email-sender`, {
      granted,
    });
  // Delete a vertical + its versions/channels. Refused (4xx) while any scope is bound.
  deleteVertical = (slug: string): Promise<{ slug: string; deleted: boolean }> =>
    this.json('DELETE', `/verticals/${seg(slug)}`);
  // Who owned a vertical slug when (#2501): every period, oldest first, a deleted slug's included.
  readVerticalOwners = (slug: string): Promise<VerticalOwnersReading> => this.call(`/verticals/${seg(slug)}/owners`);
  // D-89 (Q5): which running versions still write a spelling the one dependency replaces, across every app.
  readOldSpellings = (): Promise<OldSpellingsReading> => this.call('/old-spellings');
  // K-69 (rfc/tenant-scale.md step 5): how far a promote's provision reconcile has reached the vertical's installs,
  // idle ones included, counted per version run and per receipt.
  readReconcileProgress = (slug: string): Promise<ReconcileProgressReading> => this.call(`/verticals/${seg(slug)}/reconcile-progress`);
  // K-69 (#3540): the on-wake reconcile against the batched pass, per version: installs settled and
  // pending, and the receipts in the window filed by the path that wrote them.
  readReconcileParity = (slug: string, q: ReconcileParityQuery): Promise<ReconcileParityReading> =>
    this.call(`/verticals/${seg(slug)}/reconcile-parity${query({ since: q.since, until: q.until, version: q.version })}`);
  // K-69's safety net (#3540): the reserve's rescues against the tenant due index, and the nudge's
  // re-checks, per UTC day and source. Both days default to today.
  readTenantDueEvidence = (q: { since?: string; until?: string } = {}): Promise<TenantDueEvidenceReading> =>
    this.call(`/tenant-due/evidence${query({ since: q.since, until: q.until })}`);
  promoteVersion = (
    slug: string,
    channel: ChannelName,
    versionId: string,
    acknowledge?: PromotionAcknowledgement,
  ): Promise<VerticalChannel> =>
    this.post(`/verticals/${seg(slug)}/channels/${channel}/promote`, {
      versionId,
      acknowledge,
    });
  // #1705 PR 3: which installed apps promoting `versionId` would break, read before promoting
  // so the dialog can ask for the export-break acknowledgement up front. Staff see every app.
  promotionImpact = (
    slug: string,
    channel: ChannelName,
    versionId: string,
  ): Promise<PromotionImpact> =>
    this.call(
      `/verticals/${seg(slug)}/channels/${channel}/promote-impact?versionId=${seg(versionId)}`,
    );
  // #1677: the two diffs a promote acknowledges. `registry` is null for a version that declared
  // none ("cannot diff"), `migrations` null for one that carries no SQL ("not available").
  versionRegistry = (slug: string, versionId: string): Promise<{ registry: PermissionRegistry | null }> =>
    this.call(
      `/verticals/${seg(slug)}/versions/${seg(versionId)}/registry`,
    );
  // #2333: `review` is the binding a promote's acknowledgement of this diff carries.
  versionMigrations = (
    slug: string,
    versionId: string,
    base?: string,
  ): Promise<VersionMigrations<MigrationDiff>> =>
    this.call(
      `/verticals/${seg(slug)}/versions/${seg(versionId)}/migrations${
        base === undefined ? '' : `?base=${seg(base)}`
      }`,
    );
  // Pin a scope to a version — what the router dispatches on (orchestration.md §5.4).
  // Refuses a non-admitted version below the seam.
  bindScopeVersion = (tenantId: TenantId, scopeId: ScopeId, versionId: string): Promise<Scope> =>
    this.post(`/tenants/${tenantId}/scopes/${scopeId}/version`, { versionId });

  listRegions = (): Promise<FleetRegistry> => this.call('/regions');
  regionHealth = (id: string): Promise<{ state: FleetRegionHealth }> =>
    this.call(`/regions/${seg(id)}/health`, { signal: AbortSignal.timeout(10_000) });
  registerRegion = (input: FleetRegionSubmission): Promise<FleetRegistry> => this.post('/regions', input);
  deployRegion = (id: string, build: { proof: string; source: string }): Promise<{ version: string }> =>
    this.post(`/regions/${seg(id)}/deploy`, build);
  placeApp = (input: FleetAppPlacement): Promise<FleetRegistry> => this.post('/regions/placements', input);
  /** Stop the platform sending to a region. Refused while live scopes are placed there unless `acknowledgeScopes` names their number. */
  pauseRegion = (id: string, acknowledgeScopes?: number): Promise<FleetRegistry> =>
    this.post(`/regions/${seg(id)}/pause`, { acknowledgeScopes });
  resumeRegion = (id: string): Promise<FleetRegistry> => this.post(`/regions/${seg(id)}/resume`, {});

  // -- members (console → Members) ----------------------------------------
  // Who may act on the control plane (staff_actor) — the CP worker's own D1,
  // not the directory, so the routes live beside /api/auth/* rather than in
  // control-plane-api. Every mutation returns the fresh reading: one round
  // trip, no refetch. (Builder-studio access is NOT managed here — it is the
  // `builder` entitlement on the tenant, granted like any SKU.)
  listMembers = (): Promise<MembersReading> => this.call('/members');
  grantStaffAccess = (email: string, name?: string): Promise<MembersReading> =>
    this.post('/members/staff', { email, name });
  revokeStaffAccess = (email: string): Promise<MembersReading> => this.post('/members/staff/revoke', { email });

  // -- observability (design/observability.md §4.1) -----------------------
  // Proxied reads over the control plane's observability seam; 501 when no
  // backend is configured. Tier-3 numbers: sampled, approximate, never money
  // (master-plan §5.3).
  serviceMetrics = (hours: number): Promise<ServiceMetricsRow[]> =>
    this.call(`/observability/metrics${query({ hours })}`);
  /**
   * The lines and what their body cannot carry: the plane's `x-substrat-logs-incomplete`
   * header (#2520). A caller that renders the page says so when `incomplete` is set.
   */
  recentLogsRead = async (
    q: { service?: string; level?: string; hours?: number; limit?: number } = {},
  ): Promise<RecentLogsRead> => {
    const res = await this.send(`/observability/logs${query({ ...q })}`);
    const emptyReason = logsEmptyReasonOf(res.headers);
    const unplaced = logsUnplacedOf(res.headers);
    return {
      events: (await res.json()) as RecentLogEvent[],
      incomplete: logsIncompleteOf(res.headers),
      ...(unplaced > 0 ? { unplaced } : {}),
      ...(emptyReason ? { emptyReason } : {}),
    };
  };
  /** The bare list of `recentLogsRead`, for a caller that does not render `incomplete`. */
  recentLogs = async (q: { service?: string; level?: string; hours?: number; limit?: number } = {}): Promise<RecentLogEvent[]> =>
    (await this.recentLogsRead(q)).events;
  /** Observed-vs-declared outbound egress for a vertical's deployed versions (#859). */
  verticalEgress = (slug: string, q: { hours?: number; limit?: number } = {}): Promise<EgressReport> =>
    this.call(`/verticals/${seg(slug)}/egress${query({ ...q })}`);
  // Platform-request drain backlog, fleet-wide (#1690 §2) — terminal give-ups over a
  // window, plus the pending count as of the sweep's last drain pass (#1840). See
  // `PlatformRequestBacklog`'s own doc.
  platformRequestBacklog = (): Promise<PlatformRequestBacklog> => this.call('/platform-requests/backlog');

  // -- the console's assistant ----------------------------------------------
  /** Whether this plane offers the assistant, and which model answers. */
  assistantStatus = (): Promise<AssistantStatus> => this.call('/assistant/status');
  /**
   * One question with the conversation before it, answered as one turn's events. Takes up to 45 seconds.
   * The time zone goes along, since a "this morning" in it is the asker's: this runs in their browser.
   */
  askAssistant = (messages: readonly AskMessage[], init: { signal?: AbortSignal } = {}): Promise<{ events: unknown[] }> =>
    this.call('/assistant/ask', { method: 'POST', body: JSON.stringify({ messages, timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone }), ...init });
}
