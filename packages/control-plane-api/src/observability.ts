/**
 * The observability read seam (design/observability.md §4.1) — what the console's
 * fleet view and (later, owner-narrowed) the dashboard's builder view consume.
 *
 * This file is the CONTRACT, deliberately free of provider vocabulary: a "service"
 * is a deployed unit of code (a Cloudflare worker script today, a container
 * tomorrow), a "namespace" is whatever pool the platform runs pushed verticals in
 * (a WfP dispatch namespace today). The same posture as `DeployVerticalFn` in
 * `deploy.ts`: the seam lives here, each provider's implementation lives in its own
 * module (`cf-observability.ts` for Cloudflare), and the host injects one — so an
 * APM/OTel backend can slot in behind the identical routes later
 * (master-plan §5.7, §6 "Convention + adapter") without touching this package's
 * consumers. Absent ⇒ the observability routes 501, the platform's standard shape
 * for an unconfigured capability.
 */
import type { AuthRecording } from '@substrat-run/contracts/auth-diagnostics';
import type { BrokerTracePoint } from './trace-view.js';


/** One service's invocation aggregates over the queried window. */
export interface ServiceMetricsRow {
  service: string;
  /** The pushed-vertical pool the service runs in, or null for platform services. */
  namespace: string | null;
  requests: number;
  errors: number;
  subrequests: number;
  /** Per-request CPU time quantiles, microseconds. */
  cpuTimeP50: number;
  cpuTimeP99: number;
}

/**
 * One service's invocations inside ONE time bucket (#1236). The aggregate row
 * above answers "how did this version behave"; this answers "when" — which is
 * what a push marker needs an axis to be drawn on. `start` is the bucket's
 * opening instant (ISO), `bucketMinutes` its width, so a renderer never has to
 * infer spacing from the gaps between rows it was given.
 */
export interface ServiceMetricsBucket {
  service: string;
  namespace: string | null;
  start: string;
  bucketMinutes: number;
  requests: number;
  errors: number;
}

export interface RecentLogEvent {
  /** Unix ms, when the event was recorded. */
  timestamp: number | null;
  level: string | null;
  message: string | null;
  service: string | null;
  /** The pool the service ran in, where the line says so (as `ServiceMetricsRow.namespace`). Absent: the line does not say. */
  namespace?: string;
  /** How the invocation ended (e.g. `ok`, `exception`), provider-worded. */
  outcome: string | null;
  /** What set the invocation off — an operation/route/RPC name (e.g. `default.importDump`).
   *  Neutral vocabulary: each backend maps its own trigger concept onto this string. */
  trigger: string | null;
  /** The shape of the invocation (`fetch`, `rpc`, `scheduled`, `alarm`, …), backend-worded.
   *  Named for what it is: the signals vocabulary (#1231) reserves `eventType` for a DOMAIN
   *  event's type, and this field is the one thing in the system that must never be read as one. */
  invocation: string | null;
  /** The handler that ran (a class/entrypoint name), when the backend distinguishes one. */
  entrypoint: string | null;
  /** Correlates events from the same invocation — the key to grouping a request's lines. */
  requestId: string | null;
  /** Substrat stamped invocation ID; distinct from a provider request ID. */
  invocationId?: string | null;
  /** CPU / wall time for the invocation, milliseconds (Tier-3: sampled, approximate). */
  cpuTimeMs: number | null;
  wallTimeMs: number | null;
  /** The event as the backend returned it — the fields above are a best-effort
   *  projection, and the raw event is what makes a projection miss debuggable. */
  raw: unknown;
}

/** A `recentLogs` answer: the events, and whether the backend stopped before it could vouch for them. */
export interface RecentLogs {
  events: RecentLogEvent[];
  /**
   * `true` when the read stopped before it could tell that no line the window holds is missing
   * from `events` (a backend bound on its queries was reached), so a short page is not "the window
   * held no more". `false` means `events` is the newest of the window, up to `limit`.
   * An incomplete answer is not guaranteed to be a prefix of the window: it means only that there
   * may be more or newer lines, since a service the read stopped on can hold lines newer than some
   * it returned.
   */
  incomplete: boolean;
}

/** On `GET /observability/logs` and `GET /observability/tenant-logs`, present (`1`) when the read behind its body was `incomplete`. */
export const LOGS_INCOMPLETE_HEADER = 'x-substrat-logs-incomplete';

/**
 * Whether a response's headers say the list behind its body is `incomplete` (#2520): the header
 * is present with the value `1`. Any other value is not the plane saying so. One reading, for the
 * staff client, the dashboard's authority and the dashboard's web client alike.
 */
export const logsIncompleteOf = (headers: Headers): boolean => headers.get(LOGS_INCOMPLETE_HEADER) === '1';

/**
 * On `GET /observability/logs`, how many lines were left out because they name no dispatch namespace and
 * are no platform worker's, so nothing says whose they are. Absent when there were none.
 */
export const LOGS_UNPLACED_HEADER = 'x-substrat-logs-unplaced';

/** The count a response states, or 0 when it states none. */
export const logsUnplacedOf = (headers: Headers): number => {
  const said = headers.get(LOGS_UNPLACED_HEADER);
  return said !== null && /^[1-9]\d*$/.test(said) ? Number(said) : 0;
};

/**
 * Why a list from `GET /observability/logs` is empty, as far as the platform knows. Sent only beside an
 * empty, complete read of one script with no level or search filter, to a caller not confined to a tenant.
 *
 * - `no-calls`: no invocation of the script was counted in the window. It speaks of the script, not of
 *   its app's traffic.
 * - `mounted-with-calls`: the upload carried the line and invocations were counted, so why is not known.
 *   A call the router did not vouch for writes no line.
 * - `unknown`: what the platform holds does not say.
 */
export const LOGS_EMPTY_REASON_HEADER = 'x-substrat-logs-empty-reason';
const LOGS_EMPTY_REASONS = ['no-calls', 'mounted-with-calls', 'unknown'] as const;
export type LogsEmptyReason = (typeof LOGS_EMPTY_REASONS)[number];

/** The reason a response states, or `undefined` when it states none this build knows. */
export const logsEmptyReasonOf = (headers: Headers): LogsEmptyReason | undefined => {
  const said = headers.get(LOGS_EMPTY_REASON_HEADER);
  return LOGS_EMPTY_REASONS.find((reason) => reason === said);
};

/**
 * One destination a service was OBSERVED reaching (#859, D-46).
 *
 * The counterpart to a version's DECLARED `substrat.outbound`: the declaration says
 * what a vertical may call, this says what it did call. Deliberately a hostname and an
 * origin rather than a full request log — the question being answered is "does the
 * declared surface match reality", not "what did this vertical send", which is #860's
 * question and needs a durable record rather than sampled telemetry.
 */
export interface ObservedEgressRow {
  /** The deployed unit that made the call (a version's deployment ref today). */
  service: string;
  /** The destination hostname, lowercased — what a declaration is compared against. */
  host: string;
  /**
   * Where in the service the call came from. The distinction is the whole point of
   * this report: `worker` egress is already policed by the egress seam (D-46), while
   * `durable-object` egress is NOT intercepted and is visible here and nowhere else.
   * `unknown` when the backend did not say — never silently folded into either.
   */
  origin: 'worker' | 'durable-object' | 'unknown';
  /** How many calls were seen in the window. Tier-3 (master-plan §5.3): sampled. */
  calls: number;
  /** Unix ms of the most recent observed call, when the backend reports one. */
  lastSeen: number | null;
  /** One full URL, verbatim, so a human can recognise the call. Never parsed for policy. */
  sampleUrl: string | null;
}

/**
 * An egress report over a trailing window.
 *
 * A report, not a bare array, because **an incomplete answer must say so**. Telemetry
 * here is head-sampled and row-capped, so an absent host is not evidence a vertical
 * never called it — and a UI that renders "no undeclared hosts" off a truncated read
 * is claiming a clean bill of health it does not have.
 */
export interface ObservedEgressReport {
  rows: ObservedEgressRow[];
  /**
   * The backend returned as many rows as it was allowed to, so the host set is a FLOOR
   * and not the whole picture. Whoever displays this must say so (#859).
   */
  truncated: boolean;
  /**
   * The head sampling rate the backend believes is in effect (0–1), or null when it
   * cannot say. `null` and `1` are different claims and must not be collapsed: one is
   * "every call was seen", the other is "unknown coverage".
   */
  samplingRate: number | null;
  /**
   * The services that recorded NO span of any kind in the window (#3358): the script was uploaded
   * without tracing, or traced and served nothing. Either way nothing about its egress was seen, so
   * an empty row set for it is "not observed", never "clean". A service with any span at all is not
   * here, even when none of them was a `fetch`: that one was watched and reached nothing.
   */
  unobserved: string[];
  /** The trailing window actually queried, in hours. */
  hours: number;
}

/**
 * One tenant's traffic through ONE of their installed apps, over the queried window.
 *
 * The counterpart to `ServiceMetricsRow`, and the distinction is the whole reason this
 * exists. A service row is keyed on the deployed unit — a script — which serves every
 * tenant that installed the vertical, so handing one to an installer leaks the others'
 * volume (§3, "Forbidden — it leaks"). This row is keyed on `(tenant, scope)`: the
 * installation, not the code. Two tenants running the same vertical are two rows here
 * and one indistinguishable row there.
 *
 * Tier-3 (master-plan §5.3): sampled, approximate, ops-only — never money, and never
 * shown to a customer as an authoritative count.
 */
export interface TenantMetricsRow {
  /** The app scope these requests were routed to — the installation's identity. */
  scopeId: string;
  /** The vertical serving them, as the registry slugs it. */
  vertical: string | null;
  /** Which declared surface answered (`app`, `api`, …) — a K-26 dimension. */
  surface: string | null;
  requests: number;
  errors: number;
  /**
   * Requests answered 2xx or 3xx / 4xx, weighted the same way `requests` is (#1693) —
   * the traffic chart's green and yellow segments. `errors` above is already the 5xx
   * count and stays exactly as it was; these are additive so a caller reading only
   * `requests`/`errors` is unaffected. Optional because the backend that answers
   * `requests` may not (yet) carry the status-class dimension `blob4` records.
   */
  class2xx?: number;
  class3xx?: number;
  class4xx?: number;
  /**
   * #3709: the response bytes the router handed back for the requests whose size it knew,
   * weighted the same way `requests` is. An estimate under sampling, like every count here.
   *
   * It covers `sizedRequests` and nothing else. `unsizedRequests` are the requests the router
   * passed on without a length it could read (a body with no `Content-Length`, an upgrade), and
   * whatever `requests` holds beyond the two was routed before the router measured sizes at all.
   * Neither is guessed into the bytes. Optional, as the status classes are, for a backend that
   * does not carry the size.
   */
  responseBytes?: number;
  sizedRequests?: number;
  unsizedRequests?: number;
  /** Router-observed duration quantiles, milliseconds. */
  durationP50: number;
  durationP95: number;
}

/**
 * One tenant's traffic through ONE of their installed apps inside ONE time bucket
 * (#1447) — the tenant-grain twin of `ServiceMetricsBucket`, for the same reason
 * `TenantMetricsRow` twins `ServiceMetricsRow`: a script-grain series serves every
 * installer at once, so a chart drawn from it for one of them plots the others' volume.
 *
 * Keyed on the scope alone, not `(scope, surface)`: the series exists to be drawn, and
 * a chart wants one line per app. The per-surface split stays on the aggregate row.
 * `start` and `bucketMinutes` mean what they mean on `ServiceMetricsBucket` — an empty
 * bucket is omitted, never zero-filled here; the caller fills, knowing the width.
 *
 * Unlike the script-grain bucket it carries latency, because #1447's chart plots it and
 * the aggregate row's whole-window quantiles cannot be turned back into a timeline. The
 * same two quantiles as `TenantMetricsRow`, so the chart and the table beneath it name
 * the same number; sampling-weighted for the same reason its counts are.
 */
export interface TenantMetricsBucket {
  scopeId: string;
  /** The bucket's opening instant, ISO, UTC. */
  start: string;
  bucketMinutes: number;
  requests: number;
  errors: number;
  /** Same additive status-class split as `TenantMetricsRow` (#1693), per bucket. */
  class2xx?: number;
  class3xx?: number;
  class4xx?: number;
  /** Weighted median request duration inside the bucket, ms. */
  durationP50: number;
  /** Weighted 95th percentile, ms. */
  durationP95: number;
}

/**
 * How many scopes one `tenantMetricsSeries` ask may name. The answer is scopes × buckets
 * against the reader's row ceiling, so the route refuses a longer list; a caller with
 * more apps than this batches its ask and merges the pages (the dashboard does).
 */
export const TENANT_SERIES_SCOPE_CAP = 50;

/**
 * The most rows one `tenantMetrics` read answers, busiest first. A reader stops there,
 * so an answer holding exactly this many rows may have left scopes out — and a scope
 * missing from a full answer is UNREAD, not quiet. A caller that zero-fills the scopes
 * it expected must only do so when the answer came back short of this (#1767).
 */
export const TENANT_METRICS_LIMIT = 200;

/**
 * Connector calls to ONE provider inside ONE time bucket (#1691) — the trend behind the
 * connection-health line, fleet-wide. Read from the connector-call dataset the control
 * plane writes (kernel `connector-calls.ts`), never the router's.
 *
 * Counts are sampling-weighted exactly as the tenant grain's are (`sum(_sample_interval)`,
 * never `count()`), and split by outcome so a chart can colour them: `ok` green,
 * `class4xx` yellow (usually us — a revoked grant, a malformed call), and everything else
 * red — `class5xx`, `timeouts`, and `failed` (a throw before any status, an unclassed
 * error, or a non-4xx/5xx status). `errors` is `calls − ok`, so the three segments sum to
 * `calls`. An empty bucket is omitted, never zero-filled; the caller fills.
 */
/**
 * D-86: one tenant's public reads from one app to one host over a window, as the egress worker
 * metered them (`substrat_egress`: index = the app as dispatched, blobs = [host, verdict, tenant],
 * double = bytes). Every count is sampling-weighted, so each is an estimate.
 */
export interface PublicReadRow {
  /** The app as the router dispatched it: its slug, or `<owner>/<slug>` for an app listed by another team. */
  app: string;
  host: string;
  /** Reads that left: answered in full or cut off at the version's maximum. */
  reads: number;
  /** The bytes those reads carried. */
  bytes: number;
  /** Of `reads`, those cut off at the version's declared maximum. */
  capped: number;
  /** Reads refused because the (tenant, app)'s daily budget was spent; none of them left. */
  overBudget: number;
}

/** The most rows one `publicReads` read answers, busiest first. */
export const PUBLIC_READ_ROWS_MAX = 200;

export interface ConnectorCallsBucket {
  provider: string;
  /** The bucket's opening instant, ISO, UTC. */
  start: string;
  bucketMinutes: number;
  calls: number;
  errors: number;
  ok: number;
  class4xx: number;
  class5xx: number;
  timeouts: number;
  failed: number;
  /** Weighted quantiles over the TIMED calls only (an untimed call writes `-1`), ms. */
  durationP50: number;
  durationP95: number;
}

/**
 * K-69 (#3540): one UTC day of the rows a tenant's scope objects executed, summed per (vertical,
 * script kind, origin, trigger), read off the scope-work dataset the scope host writes (#3316,
 * `SCOPE_WORK_DATA_POINT_LAYOUT` in adapter-cloudflare). `fixedCadence` is the kernel's
 * `isFixedCadenceWork` over the origin and trigger: the rows the scope sweeper's pass ran on its
 * fixed cadence, which is the cost a cadence states per tenant.
 *
 * Counts are sampling-weighted (`_sample_interval`), so they are estimates at high volume. Rows the
 * object ran before it was provisioned carry no tenant (`tenantId: null`).
 */
export interface ScopeWorkDay {
  /** The UTC day, `YYYY-MM-DD`. */
  day: string;
  tenantId: string | null;
  vertical: string | null;
  /** `live` (the serving script) or `preview`, as the upload stamped it. */
  kind: string | null;
  origin: string;
  /** `cadence` or `due` where the scope's due alarm can run; null elsewhere. */
  trigger: string | null;
  fixedCadence: boolean;
  rowsWritten: number;
  rowsRead: number;
  statements: number;
}

/**
 * The per-request record's facets (#1746) — the stamped invocation line's fields a reader
 * may count by and filter on. A closed list rather than any key, because each one is a
 * published field of `InvocationLogLine` and a key that is not one matches nothing, which
 * a facet panel would render as "no requests of that kind".
 *
 * `status` is the one numeric facet; the rest are strings.
 *
 * #2762: `entity` is the one facet a request can hold SEVERAL values of — one per entity type
 * its events were about (the line's `entityTypes`). A request is counted under each of them, so
 * that facet's counts may add up to more than the total; ticking two types still counts a
 * request touching both once.
 *
 * #2762: `path` is the line's `route` — the method and registered pattern of the route that
 * answered (`GET /.well-known/*`), never the called path, so its values are the app's route
 * table. It is what selects a request that reached no operation.
 *
 * #2762: `state` is the process state a request moved an entity to — `<entityType>:<state>`
 * (`ticket:resolved`), never an id, from the line's `processStates`. A set, like `entity`: a
 * request moving two entities counts under each move. Its values are bounded by the model,
 * declared entity types × their declared lifecycle states.
 */
export const REQUEST_FACET_KEYS = [
  'level', 'operation', 'principalKind', 'problemCode', 'surface', 'status', 'kind', 'entity', 'path', 'state',
] as const;

/**
 * #1901: the values of the `kind` facet. A line with no `kind` is a request's — every line
 * written before the field existed, and every request line since — so `request` is a value a
 * reader filters on even though no line spells it. `connector` (#3235) is a connector's call into
 * a scope as its connection.
 */
export const INVOCATION_KINDS = ['request', 'consumer', 'schedule', 'connector'] as const;
export type InvocationKind = (typeof INVOCATION_KINDS)[number];

/** A line's kind, absent read as `request` (#1901). */
export function invocationKindOf(v: unknown): InvocationKind {
  return INVOCATION_KINDS.find((k) => k !== 'request' && k === v) ?? 'request';
}
export type RequestFacetKey = (typeof REQUEST_FACET_KEYS)[number];

/**
 * Facet filters: for each key, the values a request may have. Values under one key are
 * alternatives (OR), keys combine (AND) — the usual facet-panel reading. An absent or empty
 * key does not filter.
 */
export type RequestWhere = Partial<Record<RequestFacetKey, readonly string[]>>;

/**
 * Which tenant's requests, and which window. `tenantId` is the narrowing, never a filter a
 * caller may widen — the same contract as `tenantLogs`. `scopeId` and `vertical` narrow
 * within it. The window is two instants the route has already resolved and checked.
 */
export interface TenantRequestScope {
  tenantId: string;
  scopeId?: string;
  vertical?: string;
  /**
   * #1877: the script FAMILIES this tenant's app (or apps) run as — each a vertical's stem,
   * covering its serving script and every per-version script (`scriptFamiliesOfScopes`) —
   * resolved by the route from the directory. Every read is scoped to them: the scan
   * boundary (a query reads one vertical's scripts, not the account's) and a trust boundary
   * (a line counts only if one of them wrote it). An empty list answers nothing.
   *
   * Absent: the raw reads (`tenantLogs`, `tenantRequests`) fall back to the tenant filter
   * alone, while the aggregate reads REFUSE — a cube is counted per family, and an absent
   * list answering with empty counts would read as "no traffic".
   */
  services?: readonly string[];
  /** Epoch milliseconds, inclusive. */
  from: number;
  /** Epoch milliseconds, exclusive. */
  to: number;
  where?: RequestWhere;
  /**
   * #2762: free text a request must contain — in its operation, its path or its id, or, spelled
   * `<METHOD> <path text>`, its method and path. The request LIST alone takes it: the counts
   * are computed from cubes that hold no id and no path, so the counting routes refuse it
   * (`REQUEST_SEARCH_NOT_COUNTED`) rather than count a different set than the list shows, and
   * the aggregate reads never see it.
   */
  search?: string;
}

/** The longest `search` a request read takes — the same cap as the Lines message search. */
export const REQUEST_SEARCH_MAX = 200;

/**
 * #2762: the `reason` on the `validation_failed` problem the request histogram and facet
 * reads answer when given `search`. Stable, so a client keys on it: with a search set, those
 * counts are unavailable by design, and a client says so instead of drawing an empty chart.
 */
export const REQUEST_SEARCH_NOT_COUNTED = 'search_not_counted';

const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

/**
 * What a `search` matches, read once for every backend: the text as a substring of the
 * operation, the path or the request id, or — when it is a method followed by more text —
 * that method exactly and the rest as a substring of the path. A method word alone (`get`) is
 * only ever the plain substring: nothing after it, nothing to narrow a path by.
 */
export function requestSearchOf(search: string): { text: string; method?: { method: string; path: string } } {
  const m = /^(\S+)\s+(\S.*)$/.exec(search);
  const method = m?.[1]!.toUpperCase();
  return method && (HTTP_METHODS as readonly string[]).includes(method)
    ? { text: search, method: { method, path: m![2]! } }
    : { text: search };
}

/** Does a request record answer a search, as `requestSearchOf` read it? */
export function requestMatchesSearch(
  r: { operation: string | null; path: string | null; invocationId: string | null; method: string | null },
  s: ReturnType<typeof requestSearchOf>,
): boolean {
  if ([r.operation, r.path, r.invocationId].some((v) => v !== null && v.includes(s.text))) return true;
  return s.method !== undefined && r.method === s.method.method && r.path !== null && r.path.includes(s.method.path);
}

/** The levels a request is filed under, plus the requests whose line predates `level`. */
export interface RequestLevelCounts {
  info: number;
  warn: number;
  error: number;
  /**
   * Requests whose line carries no `level` — written by a vertical that has not been
   * re-pushed since #1746. Counted rather than dropped, so the histogram's total still
   * matches the traffic chart.
   */
  unrecorded: number;
}

/** One time bucket of the request histogram. */
export interface RequestVolumeBucket extends RequestLevelCounts {
  /** ISO instant the bucket starts at. */
  start: string;
}

/**
 * The request histogram over a window (#1746): counts per level per bucket, over EVERY
 * stamped line in the window rather than a sample. Zooming is a narrower window asked for
 * with the same bucket count, so the bucket shrinks with it.
 */
export interface RequestVolume {
  /** The width the backend bucketed at, in milliseconds. */
  bucketMs: number;
  /**
   * Buckets with at least one request, oldest first. An absent bucket is a bucket with no
   * requests in it: the read is not paged, so absence cannot mean truncation.
   */
  buckets: RequestVolumeBucket[];
  /**
   * True when the backend counted from a sample and scaled up. The numbers are then
   * estimates, which the chart should say.
   */
  estimated: boolean;
}

/** One facet value and how many requests carry it. */
export interface RequestFacetValue {
  /** The value as the line carries it; a number for `status`. */
  value: string | number;
  count: number;
}

/**
 * Facet counts (#1746). Each key is counted with every OTHER filter applied and its own
 * left out, so a panel shows what choosing another value of that key would give — the
 * standard facet reading, and the one the design asks for.
 */
export interface RequestFacets {
  /** Requests matching every filter. */
  total: number;
  facets: Record<RequestFacetKey, RequestFacetValue[]>;
  /** As on `RequestVolume`. */
  estimated: boolean;
}

/** How many values one facet lists, most frequent first, unless `FACET_TOP_BY` says otherwise. */
export const REQUEST_FACET_TOP = 10;

/**
 * Facets that list fewer than `REQUEST_FACET_TOP` (#2762). The design's Operation facet lists
 * its top 7; the facets the design never drew (path, entity, process state) keep ten, since a
 * route or entity list is wider than an operation list. A ticked value outside the top N is
 * still listed by the dashboard, so a narrower list hides nothing a reader has chosen.
 */
const FACET_TOP_BY: Readonly<Record<string, number>> = { operation: 7 };

/** How many values the facet under `key` lists, in Requests and in Lines. */
export const facetTop = (key: string): number => FACET_TOP_BY[key] ?? REQUEST_FACET_TOP;

/**
 * #2762: the facets of the Lines view. Only the lines that carry their tenant can be counted
 * per tenant: a request's own line and a `ctx.log` line, both of which carry these three. A
 * vertical's `console.log` and the runtime's lines carry no tenant; the list reaches them through
 * their request, and no count can, so they are listed and never counted.
 */
export const LINE_FACET_KEYS = ['level', 'operation', 'principalKind'] as const;
export type LineFacetKey = (typeof LINE_FACET_KEYS)[number];

/** Facet filters over lines: values under one key are alternatives, keys combine. */
export type LineWhere = Partial<Record<LineFacetKey, readonly string[]>>;

/** Which tenant's lines, which window, which filters — the Lines counts' query (#2762). */
export interface TenantLineScope extends Omit<TenantRequestScope, 'where' | 'search'> {
  where?: LineWhere;
  /** One pattern's lines: a `ctx.log` template, verbatim. Narrows to `ctx.log` lines. */
  template?: string;
}

/** One time bucket of the Lines histogram: a request line has no `debug`, a `ctx.log` line may. */
export interface LineVolumeBucket extends RequestVolumeBucket {
  debug: number;
}

/** The Lines histogram (#2762): per-level counts per bucket, as `RequestVolume` is for requests. */
export interface LineVolume {
  bucketMs: number;
  buckets: LineVolumeBucket[];
  estimated: boolean;
}

/** The Lines facet counts (#2762), as `RequestFacets` are for requests. */
export interface LineFacets {
  /** Counted lines matching every filter. */
  total: number;
  facets: Record<LineFacetKey, RequestFacetValue[]>;
  estimated: boolean;
}

/** #2762: one lifecycle move a request caused, as its line names it. */
export interface RequestTransition {
  entity: string;
  from: string | null;
  to: string;
}

/**
 * One request, as the Requests view lists it: the stamped invocation line's fields, and
 * when it was written. `null` is "not recorded", exactly as on the line.
 */
export interface RequestRecord extends AuthRecording {
  timestamp: number | null;
  invocationId: string | null;
  scopeId: string | null;
  vertical: string | null;
  surface: string | null;
  method: string | null;
  path: string | null;
  status: number | null;
  threw: boolean;
  durationMs: number | null;
  level: string | null;
  operation: string | null;
  problemCode: string | null;
  principalKind: string | null;
  eventCount: number | null;
  /** #2762: the `ctx.log` lines the request wrote, its inline consumer tail included; `null` = not recorded. */
  logLines: number | null;
  eventTypes: string[];
  entities: string[];
  /**
   * #2762: the lifecycle moves the request caused, as the line names them — each entity as
   * `<entityType>:<entityId>`, the declared state it left (`null` when not on record) and the
   * one it reached. `null` = not recorded (an older vertical or scope host, an async line).
   */
  transitions: RequestTransition[] | null;
  versionId: string | null;
  /** #1901: `request`, or the kind of async work the scope host logged. Never null. */
  kind: InvocationKind;
  /** #1901: how async work ended (`delivered`, `retrying`, `dead-lettered`, `inert`, …). */
  outcome: string | null;
  /** #1901: a consumer's event type, event id and attempt. */
  eventType: string | null;
  eventId: string | null;
  attempt: number | null;
  /** #1901: a schedule run's lateness against its due time, in milliseconds. */
  latenessMs: number | null;
  /**
   * #2192: the outbound `fetch` calls the request made, as the line names them (host, redacted
   * path, method, status, outcome, timing). `[]` when the line names none — a request that made
   * no call, or a line written before the field existed.
   */
  outboundCalls: OutboundCall[];
  /** #2192: calls past the line's cap, counted rather than named. `0` when none were dropped. */
  outboundCallsDropped: number;
}

/** #2192: one outbound call on a request's line — the kernel's `OutboundCallLine`, as read back. */
export interface OutboundCall {
  host: string;
  path: string;
  method: string;
  status: number | null;
  /** `ok`, `http-error`, `refused` (the platform's egress refusal), `timeout`, `aborted` or `failed`. */
  outcome: string;
  durationMs: number;
  /** Milliseconds from the request's start to the call. */
  atMs: number;
  /** A `failed` call's error class, when the line names one. */
  reason?: string;
}

/**
 * #2192: the outbound calls of a raw line's `outboundCalls`, keeping only entries of the line's
 * shape. The line is written by the platform's entry, but a vertical's own code can print a
 * line of the same shape, so the read takes nothing on trust beyond the field types.
 */
export function outboundCallsOf(v: unknown): OutboundCall[] {
  if (!Array.isArray(v)) return [];
  const calls: OutboundCall[] = [];
  for (const c of v) {
    if (typeof c !== 'object' || c === null) continue;
    const e = c as Record<string, unknown>;
    if (
      typeof e['host'] !== 'string' ||
      typeof e['path'] !== 'string' ||
      typeof e['method'] !== 'string' ||
      !(typeof e['status'] === 'number' || e['status'] === null) ||
      typeof e['outcome'] !== 'string' ||
      typeof e['durationMs'] !== 'number' ||
      typeof e['atMs'] !== 'number'
    ) {
      continue;
    }
    calls.push({
      host: e['host'],
      path: e['path'],
      method: e['method'],
      status: e['status'] as number | null,
      outcome: e['outcome'],
      durationMs: e['durationMs'],
      atMs: e['atMs'],
      ...(typeof e['reason'] === 'string' ? { reason: e['reason'] } : {}),
    });
  }
  return calls;
}

/** The levels a `ctx.log` line is written at. */
export type LogPatternLevel = 'debug' | 'info' | 'warn' | 'error';

/** One template and the lines written from it (#1747). */
export interface LogPattern {
  /** The call site's template, verbatim — `{name}` marks each placeholder. */
  template: string;
  count: number;
  /** `count` over the window's total, 0–1. */
  share: number;
  levels: Record<LogPatternLevel, number>;
  /** The level most of its lines were written at. */
  dominant: LogPatternLevel;
  /** Its lines per bucket, oldest first; a bucket with none is absent. */
  buckets: { start: string; count: number }[];
}

/** The pattern read (#1747). */
export interface LogPatterns {
  /** `ctx.log` lines matching the filters, all templates. */
  total: number;
  bucketMs: number;
  /** The most frequent templates, most frequent first. */
  patterns: LogPattern[];
  /** More templates exist than were grouped; the list is the top of them, not all. */
  truncated: boolean;
  /** The backend counted from a sample; the numbers are estimates. */
  estimated: boolean;
}

/** How many templates the pattern read lists. */
export const LOG_PATTERN_TOP = 50;

export interface ObservabilityReader {
  /** Opt-in: tenant metrics honor explicit absolute windows rather than ignoring them. */
  absoluteTenantWindows?: boolean;
  /**
   * RFC wire-signing §8, follow-on 7: every entry's `wire` lines over a window, grouped for the
   * cutover criterion the flip's gate reads. Optional: without it the gate holds the flip, saying the
   * counts cannot be read, never reading their absence as zero.
   */
  wireCounts?(window: { readonly since: string; readonly until: string }): Promise<import('./wire-down-channel.js').WireCounts>;
  /**
   * RFC wire-signing §8: the `wire` lines whose outcome is a fault, by script and kind, per time bucket,
   * in one query (`wire-faults.ts`). Optional: without it the faults read as unread, never as none.
   */
  wireFaults?: import('./wire-faults.js').WireFaultReader;
  /**
   * K-58, #3373: for the scripts named, over a window, the requests the router dispatched to each
   * (its `request` lines naming the `deploymentRef`) and the `wire` lines each one's entry wrote, so
   * the readiness report can name a version whose entry wrote nothing where the router routed
   * traffic. Optional: without it the report holds `signed-only`, saying the counts cannot be read.
   */
  wireDeploymentCounts?(input: {
    readonly since: string;
    readonly until: string;
    readonly deploymentRefs: readonly string[];
  }): Promise<import('./wire-readiness.js').WireDeploymentCounts>;
  /**
   * K-58 step 7 (W3): for the scripts named, over a window, the control plane's `up-call` lines admitted
   * on the shared credential, on the script's own value or on the gateway's proof from a public origin, by
   * script and path, and the fleet's counts of those that named a scope no script was found serving. Optional: without it the report holds the
   * withdrawal, saying the counts cannot be read.
   */
  wireUpCallCounts?(input: {
    readonly since: string;
    readonly until: string;
    readonly deploymentRefs: readonly string[];
  }): Promise<import('./wire-readiness.js').WireUpCallCounts>;
  /**
   * Over a window, the control plane's `up-call` lines with no proven caller, by path and by the app
   * serving the named scope (`RelayUnprovenCounts`). Optional: without it the readiness report says
   * they cannot be read.
   */
  relayUnprovenCounts?(window: { readonly since: string; readonly until: string }): Promise<import('./wire-readiness.js').RelayUnprovenCounts>;
  /**
   * D-90: over a window, the synchronous calls one app made into another as itself, by target,
   * operation and calling app, with how many the target declares a query and how many wrote — what
   * `peer-call-read.ts` judges. Optional: without it the read answers 501, never an empty fleet.
   */
  peerCallCounts?(window: { readonly since: string; readonly until: string }): Promise<import('./peer-call-read.js').PeerCallCounts>;
  /**
   * One part of the log-counts read (`log-counts-read.ts`): the fixed list of counts over the window,
   * each read on its own and answered as read or failed. Optional: without it the read answers 501.
   */
  logCounts?(window: { readonly since: string; readonly until: string }): Promise<import('./log-counts-read.js').LogCountsPart>;
  /** Sampled, vertical-asserted output-field counts, joined to router-owned dispatches. */
  fieldCoverage?(input: {
    tenantId: string;
    vertical: string;
    /** The one installed app; only router lines dispatched to it vouch for a report. */
    scopeId: string;
    services: readonly string[];
    declared?: Readonly<Record<string, readonly string[]>>;
    versionId?: string;
    hours: number;
    since?: string;
    until?: string;
  }): Promise<import('./field-coverage-read.js').FieldCoverageRead>;
  /** Per-service invocation metrics for the trailing window (fleet + builder views). */
  serviceMetrics(input: { hours: number }): Promise<ServiceMetricsRow[]>;

  /**
   * ONE tenant's traffic, grouped by the app scope it reached (view 4, §4.2).
   *
   * OPTIONAL for the same honest reason `observedEgress` and `serviceMetricsSeries` are:
   * a backend can answer everything else here and still have no tenant dimension at all,
   * because the tenant is the one fact a runtime cannot record by itself — somebody has
   * to have stamped it at dispatch time. Absent ⇒ the route 501s, the platform's shape
   * for an unconfigured capability, never an empty array, which a caller would render as
   * "your app served nothing" — a claim this seam must not make by accident.
   *
   * `tenantId` is not a filter a caller may widen: it IS the narrowing, applied by the
   * implementation against the backend, and there is deliberately no "all tenants"
   * spelling. `scopeId` and `vertical` narrow further WITHIN that tenant. The type is
   * what keeps a fleet-wide read from being one forgotten parameter away.
   */
  tenantMetrics?(input: {
    tenantId: string;
    scopeId?: string;
    vertical?: string;
    /**
     * `surface` (the default) answers one row per (scope, vertical, surface). `scope`
     * answers one row per scope, `surface` AND `vertical` null (#1767). A p95 cannot be
     * recombined from per-surface p95s, so a per-app latency has to be grouped at the
     * source rather than folded afterwards — and by the scope alone, since a scope
     * rebound to another vertical mid-window would otherwise answer twice.
     */
    grain?: 'surface' | 'scope';
    hours: number;
    since?: string;
    until?: string;
  }): Promise<TenantMetricsRow[]>;

  /**
   * The same tenant traffic, bucketed over time (#1447) — what a team-level chart plots,
   * one series per installed app.
   *
   * Same optionality, and the same non-widenable `tenantId`, as `tenantMetrics`: a
   * backend with a tenant dimension may still have no time axis on it, and absent must
   * 501 rather than answer an empty series, which a chart renders as "quiet" — the exact
   * misreading a status band exists to prevent.
   *
   * `scopeIds` is a LIST so that "all my apps" is one read rather than one per app; it
   * narrows WITHIN the tenant, so a foreign scope id yields no rows rather than somebody
   * else's. An empty list narrows to nothing — the caller names the apps it will plot,
   * which is also what keeps the answer bounded (scopes × buckets). The backend picks the
   * bucket width from the window and reports it on every row.
   */
  tenantMetricsSeries?(input: { tenantId: string; scopeIds: string[]; hours: number; since?: string; until?: string }): Promise<TenantMetricsBucket[]>;

  /**
   * Connector calls per provider, bucketed over time (#1691). The staff route omits
   * `tenantId` for a fleet read; the tenant route always supplies its path tenant, which
   * the reader applies to the dataset index before grouping.
   *
   * Optional for the reason the tenant grain is: the backend has to have been told which
   * dataset the control plane writes, and absent must 501, never answer an empty series
   * a chart draws as "no calls". `provider` narrows; absent means every provider.
   */
  connectorCallsSeries?(input: { hours: number; provider?: string; tenantId?: string; since?: string; until?: string }): Promise<ConnectorCallsBucket[]>;

  /**
   * D-86: ONE tenant's public reads, per app and host, busiest first (at most
   * `PUBLIC_READ_ROWS_MAX`). `tenantId` is the narrowing, never widenable, as `tenantMetrics`'s is.
   *
   * Optional for `connectorCallsSeries`'s reason: the backend must be told which dataset the egress
   * worker writes, and absent must 501, never answer "no reads".
   */
  publicReads?(input: {
    tenantId: string;
    hours: number;
    since?: string;
    until?: string;
    /**
     * The tenant's apps and their script families. Named, a container's reads (its pass box's
     * `egress` lines) are added to the worker's, summed per (app, host); absent, the worker's alone.
     */
    apps?: ReadonlyArray<{ app: string; service: string }>;
  }): Promise<PublicReadRow[]>;

  /**
   * K-69 (#3540): the rows scope objects executed per UTC day in `[since, until]` (inclusive days),
   * by origin and trigger, so a fixed cadence's cost is counted per tenant. `tenantId` narrows; a
   * staff read omits it for the fleet. `scheduledOnly` keeps the declared schedules' origins
   * (`SCOPE_WORK_SCHEDULED_ORIGINS`) and drops the rest, for a reader of the fixed cadence alone. At
   * most `limit` rows, oldest day first.
   *
   * Optional for the reason `connectorCallsSeries` is: the backend must be told which dataset the
   * scope host writes, and absent must 501, never answer "no work".
   */
  scopeWorkDays?(input: { since: string; until: string; tenantId?: string; scheduledOnly?: boolean; limit: number }): Promise<ScopeWorkDay[]>;

  /**
   * ONE tenant's recent log events — the lines their own installations produced (§4.3).
   *
   * Same optionality, and the same non-widenable `tenantId`, as `tenantMetrics`.
   *
   * The answer includes lines a vertical's own code wrote, which carry no tenant of their
   * own: those are reached by correlation, out from the stamped invocation line to
   * everything sharing its invocation. An implementation that cannot correlate returns
   * only the stamped lines rather than guessing — under-reporting is survivable here and
   * misattribution is not, since a line shown to the wrong tenant is precisely the leak
   * the grain decision exists to prevent.
   *
   * `since`/`until` are ISO instants and they travel together, because a window is two
   * instants and `hours` alone can only name one of them: it always ends at now, so it
   * can say "the last three hours" and never "the three minutes around the failure the
   * chart just drew". That instant is in the past, which is the one window `hours` cannot
   * express — hence the pair. `until` defaults to now and `since` to `until − hours`, so
   * a caller that passes neither gets exactly the trailing window it always did; both
   * given, `hours` is ignored rather than intersected, since two spellings of the same
   * bound cannot both be honoured and the explicit one is the one the caller meant.
   *
   * `incomplete` (#2521) is the service grain's own signal: a page the backend filled to its limit
   * and then had a line taken out of (the platform's wire line, which the tenant's lines share a
   * request id with) may have lines behind the cut, so a short page is not "the window held no more".
   */
  tenantLogs?(input: {
    tenantId: string;
    scopeId?: string;
    vertical?: string;
    level?: string;
    search?: string;
    /**
     * One call's lines (#1525): the id the stamped line carries. It NARROWS — it is one
     * more equality beside `tenantId`, so an id that belongs to another tenant matches
     * nothing here rather than that tenant's lines. Absent means every call, as before.
     */
    invocationId?: string;
    /** #1747: only the `ctx.log` lines written from this template — a pattern opened. */
    template?: string;
    /**
     * #2762: alternatives, as on the request reads. A request's lines come with its own line
     * when that line matches; a `ctx.log` line matches on its own fields.
     */
    operation?: readonly string[];
    principalKind?: readonly string[];
    /** #1877: the app's deployed scripts — see `TenantRequestScope.services`. */
    services?: readonly string[];
    hours: number;
    since?: string;
    until?: string;
    limit: number;
  }): Promise<RecentLogs>;

  /**
   * #3628: every line one tenant's apps and the router wrote under one trace id — the router's
   * request line and each app's invocation line, raw, for `trace-view.ts` to map. The trace id
   * NARROWS within the tenant: a line of another tenant's carrying the same id never matches,
   * and only the router's scripts and `services` (the tenant's apps' scripts) are believed, so a
   * line a script forged for this tenant is not read either.
   *
   * Optional, with the tenant grain's usual reasons: absent, the trace read says its log source
   * is not configured rather than answering a trace with no hops.
   */
  traceLines?(input: {
    tenantId: string;
    traceId: string;
    services: readonly string[];
    since: string;
    until: string;
  }): Promise<{ events: unknown[]; incomplete: boolean }>;

  /**
   * #3628: the delivery broker's points (#3474) for one trace, in one tenant, oldest first, from
   * the tenant's own `apps` only (slugs). Present only where the control plane is told the broker's
   * Analytics Engine dataset.
   */
  brokerTrace?(input: { tenantId: string; traceId: string; apps: readonly string[]; since: string; until: string }): Promise<BrokerTracePoint[]>;

  /**
   * The tenant's `ctx.log` lines grouped by the template they were written from (#1747).
   * Grouping is by EQUALITY on the recorded template, not by mining free text for similar
   * lines, so a pattern is exactly the lines written from one template (two call sites
   * sharing a template share a pattern). Lines written without
   * `ctx.log` have no template and are not in any pattern.
   *
   * Optional, with the tenant grain's usual reasons: absent must 501, never an empty list,
   * which reads as "this app logs nothing".
   */
  tenantLogPatterns?(input: {
    tenantId: string;
    scopeId?: string;
    /** Epoch milliseconds, inclusive / exclusive — the route resolves the window. */
    from: number;
    to: number;
    /** How many buckets each pattern's mini histogram is cut into. */
    buckets: number;
    /** Alternatives: a line matches if its level is any of these. */
    level?: readonly string[];
    /** Alternatives: a line matches if it was written under any of these operations. */
    operation?: readonly string[];
    /** #1877: the app's deployed scripts — see `TenantRequestScope.services`. */
    services?: readonly string[];
  }): Promise<LogPatterns>;

  /**
   * The request histogram (#1746): per-level counts per bucket over a tenant's stamped
   * invocation lines, over the whole window. `buckets` is how many the caller wants; the
   * backend reports the width it actually used.
   *
   * Optional, with the tenant grain's usual reasons: a backend without server-side
   * aggregation cannot answer this honestly, and absent must 501, never an empty
   * histogram, which reads as "no traffic".
   */
  tenantRequestVolume?(input: TenantRequestScope & { buckets: number }): Promise<RequestVolume>;

  /**
   * Facet counts over the same lines (#1746). `keys` narrows which facets are counted;
   * absent means all of them. Same optionality as `tenantRequestVolume`.
   */
  tenantRequestFacets?(input: TenantRequestScope & { keys?: readonly RequestFacetKey[] }): Promise<RequestFacets>;

  /**
   * #2762: the Lines histogram — a tenant's request lines and `ctx.log` lines, per level per
   * bucket, over the whole window (`LINE_FACET_KEYS` says which lines). Same optionality as
   * `tenantRequestVolume`.
   */
  tenantLogVolume?(input: TenantLineScope & { buckets: number }): Promise<LineVolume>;

  /** #2762: facet counts over the same lines. Same optionality. */
  tenantLogFacets?(input: TenantLineScope): Promise<LineFacets>;

  /**
   * The requests themselves (#1746), newest first — the Requests view's rows. The same
   * filters, so the list and the counts beside it describe the same set. Same optionality.
   */
  tenantRequests?(input: TenantRequestScope & { limit: number }): Promise<RequestRecord[]>;

  /**
   * Recent log events, optionally narrowed to a set of services and/or a level.
   * `services` is a set because a caller's unit of interest is rarely one deployed
   * unit — the builder view's "all versions" is every service a vertical serves from,
   * and asking for them together is what makes one merged stream possible. Absent or
   * empty means "no service narrowing" (the fleet view); several means the backend
   * returns their events merged newest-first, capped at `limit` overall.
   * `search` is a case-sensitive substring match on the event message, or on the request id: the stamped
   * `invocationId`, and at service grain also the provider's request id — a contract
   * capability, so each backend maps it to its own query language (never a
   * provider-shaped filter passed through the seam).
   * A backend that may stop short of `limit` before the window is spent says so with
   * `incomplete`, so a capped page is never read as the whole window.
   */
  recentLogs(input: {
    services?: string[];
    level?: string;
    search?: string;
    hours: number;
    limit: number;
  }): Promise<RecentLogs>;

  /**
   * Destinations the given services were OBSERVED reaching (#859, D-46).
   *
   * OPTIONAL, and absent for a good reason rather than a lazy one: a backend can be
   * perfectly able to answer `serviceMetrics` and `recentLogs` and still have no span
   * data at all. Absent ⇒ the route 501s, the platform's shape for an unconfigured
   * capability — never an empty report, which would read as "nothing reached anywhere".
   */
  observedEgress?(input: {
    services: string[];
    hours: number;
    limit: number;
  }): Promise<ObservedEgressReport>;

  /**
   * The same invocations, bucketed over time (#1236) — the series a chart plots
   * and a deploy marker is drawn onto.
   *
   * OPTIONAL for the same honest reason as `observedEgress`: a backend can serve
   * window aggregates and have no time dimension at all, and absent must 501
   * rather than answer an empty series, which a chart would render as "quiet"
   * — the exact misreading the release views exist to prevent.
   *
   * `services` narrows server-side and is what keeps the answer bounded: a
   * fleet-wide bucketed read is scripts × buckets, so a caller asks for the
   * handful it will actually plot. The backend picks the bucket width from the
   * window and reports it on every row.
   */
  serviceMetricsSeries?(input: { hours: number; services?: string[] }): Promise<ServiceMetricsBucket[]>;
}
