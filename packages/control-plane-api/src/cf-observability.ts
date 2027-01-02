import { resolveObservabilityWindow, observabilityBucketMinutes } from './observability-window.js';
import type { WireUpCallCountRow } from './wire-readiness.js';
import { peerCallFailureOf, type PeerCallCountRow, type PeerCallQueuedRow, type PeerCallUnnamedRow } from './peer-call-read.js';
import { lessCounts, withDerivedCounts, type LogCountRead, type LogCountRow, type LogCountsPart } from './log-counts-read.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { cachedSource, cutOverSource, type AggregateSource, type CubeQuery, type CubeStore, type EgressCubeRow, type RequestCubeRow } from './aggregate-source.js';
import { stableDeploymentRefFor } from './deploy.js';
import { ownPlatformWorkers } from './environment-services.js';
import { aggregateReads, containerPublicReads, mergePublicReads } from './aggregate-reads.js';
import { serviceFamilyPattern } from './service-family.js';
import { createObservabilityVolumeReader } from './observability-volume.js';
import {
  CONTAINER_APP_LABEL,
  CONTAINER_TENANT_LABEL,
  CONTAINER_USAGE_RETENTION_DAYS,
  OBSERVABILITY_RETENTION_DAYS,
  ENTITY_TYPES_SEPARATOR,
  FIELD_COVERAGE_ID_FIELD,
  PLATFORM_SECRET_HEADER,
  RESPONSE_SIZE,
  ROUTER_REQUEST_POINT,
  PLATFORM_SCRIPT_NAMES,
  ROUTER_SCRIPT_NAMES,
  cloudflareUsageDay,
  R2_ANALYTICS_DAYS,
  COST_UNNAMED_LABEL,
  R2_ACCOUNT_BUCKET,
  R2_CLASS_A_ACTIONS,
  R2_UNNAMED_ACTION,
  R2_CLASS_B_ACTIONS,
  R2_FREE_ACTIONS,
  splitEntityTypes,
  utcDay,
  type CloudflareUsageDay,
} from '@substrat-run/contracts';
import { RequestRollupSaturated, SCOPE_WORK_SCHEDULED_ORIGINS, isFixedCadenceWork, type RequestDayCount } from '@substrat-run/kernel';
import { readFieldCoverage } from './field-coverage-read.js';
import type { BrokerTracePoint } from './trace-view.js';
import type {
  ObservabilityReader,
  ObservedEgressRow,
  RecentLogEvent,
  RecentLogs,
  TenantMetricsBucket,
  ConnectorCallsBucket,
  PublicReadRow,
  ScopeWorkDay,
  TenantMetricsRow,
  RequestFacetKey,
  RequestRecord,
  RequestTransition,
  TenantRequestScope,
} from './observability.js';
import {
  TENANT_METRICS_LIMIT,
  PUBLIC_READ_ROWS_MAX,
  REQUEST_FACET_KEYS,
  INVOCATION_KINDS,
  invocationKindOf,
  outboundCallsOf,
  requestMatchesSearch,
  requestSearchOf,
} from './observability.js';

/**
 * An HTTP method as RFC 9110 §9.1 defines it: a `token` (§5.6.2), one or more `tchar`.
 * Not `[A-Z]+`: the writer records `Request.method` verbatim, and `M-SEARCH` and `X1` are
 * methods too.
 */
import { authChecksOf } from '@substrat-run/contracts/auth-diagnostics';
import { AE_DATASET_NAME } from './broker-dataset.js';
import type { WireCountRow } from './wire-down-channel.js';
import type { WireFaultPoint } from './wire-faults.js';

export const HTTP_METHOD_PATTERN = "^[!#$%&'*+.^_`|~0-9A-Za-z-]+$";

/**
 * #1901: a request's line, as a filter. Every request line carries its HTTP method — the
 * lines written before `kind` existed included — and an async line's `method` is `null`,
 * so this is the `kind = request` the lines themselves cannot spell.
 */
const REQUEST_LINE_FILTER: TelemetryFilter = { key: 'method', operation: 'regex', type: 'string', value: HTTP_METHOD_PATTERN };

/** #1901: the kinds of async work a scope host logs — every kind but a request. */
const ASYNC_KINDS = INVOCATION_KINDS.filter((k) => k !== 'request');

/** A telemetry filter: a leaf comparison, or a group of them (the API nests up to 4 deep). */
type TelemetryFilter =
  | { key: string; operation: string; type: string; value: string | number | boolean }
  | { kind: 'group'; filterCombination: 'or' | 'and'; filters: TelemetryFilter[] };

/**
 * The filters for a tenant's stamped invocation lines (#1746), with the facet filters ANDed
 * on. `omit` leaves one facet's own filter out, which is how a facet is counted "with every
 * other filter applied".
 *
 * The tenant predicate comes first and is not optional: it is the whole isolation boundary,
 * exactly as in `queryTenantLogs`. Several values under one key are one OR group, so the
 * values are compared one by one and never split on a separator. #2762: `entity` and `state` are
 * the two keys whose LINE value is a set (`entityTypes`, `processStates`), so each selected value
 * is matched as a whole member of it; the list re-checks that on every record (`facetsMatch`).
 */
function requestFilters(scope: TenantRequestScope, omit?: RequestFacetKey): TelemetryFilter[] {
  const filters: TelemetryFilter[] = [
    { key: 'tenantId', operation: 'eq', type: 'string', value: scope.tenantId },
    { key: 'substrat', operation: 'eq', type: 'string', value: 'invocation' },
    ...serviceFilter(scope.services),
  ];
  if (scope.scopeId) filters.push({ key: 'scopeId', operation: 'eq', type: 'string', value: scope.scopeId });
  if (scope.vertical) filters.push({ key: 'vertical', operation: 'eq', type: 'string', value: scope.vertical });
  for (const key of REQUEST_FACET_KEYS) {
    if (key === omit) continue;
    const values = scope.where?.[key] ?? [];
    if (values.length === 0) continue;
    // #1901: `request` is a kind no line spells — a request's line has no `kind` — so it is
    // matched by what every request line has and no async line does: a method. Narrowed
    // HERE, before the limit, so a window full of async lines still pages its requests.
    if (key === 'kind') {
      const kinds: TelemetryFilter[] = values.map((v) =>
        v === 'request' ? REQUEST_LINE_FILTER : { key: 'kind', operation: 'eq', type: 'string', value: v },
      );
      filters.push(kinds.length === 1 ? kinds[0]! : { kind: 'group', filterCombination: 'or', filters: kinds });
      continue;
    }
    // #2762: a type is one member of the line's `entityTypes` set (a move one of its
    // `processStates`), so it is matched between separators, with the value escaped: no value
    // can widen the match past itself.
    if (key === 'entity' || key === 'state') {
      const types: TelemetryFilter[] = values.map((v) => ({
        key: SET_FIELD[key],
        operation: 'regex',
        type: 'string',
        value: setMemberRegex(v),
      }));
      filters.push(types.length === 1 ? types[0]! : { kind: 'group', filterCombination: 'or', filters: types });
      continue;
    }
    // #2762: the `path` facet is the line's `route`; its `path` is the called path, never grouped.
    const field = key === 'path' ? 'route' : key;
    const leaves: TelemetryFilter[] = values.map((v) =>
      key === 'status'
        ? { key: field, operation: 'eq', type: 'number', value: Number(v) }
        : { key: field, operation: 'eq', type: 'string', value: v },
    );
    filters.push(leaves.length === 1 ? leaves[0]! : { kind: 'group', filterCombination: 'or', filters: leaves });
  }
  if (scope.search !== undefined) filters.push(searchFilter(scope.search));
  return filters;
}

/** #2762: the line field each set-valued facet reads — one value per member, joined with `,`. */
const SET_FIELD = { entity: 'entityTypes', state: 'processStates' } as const;

const REGEX_SPECIAL = /[\\^$.|?*+()[\]{}]/g;
/** #2762: a pattern matching a set field's values that hold `member` whole. */
function setMemberRegex(member: string): string {
  const escaped = member.replace(REGEX_SPECIAL, '\\$&');
  return `(^|${ENTITY_TYPES_SEPARATOR})${escaped}(${ENTITY_TYPES_SEPARATOR}|$)`;
}

/** #2762: `search` as one OR group, read by `requestSearchOf` — the rule the list re-checks. */
function searchFilter(search: string): TelemetryFilter {
  const s = requestSearchOf(search);
  const includes = (key: string, value: string): TelemetryFilter => ({ key, operation: 'includes', type: 'string', value });
  const either: TelemetryFilter[] = ['operation', 'path', 'invocationId'].map((key) => includes(key, s.text));
  if (s.method) {
    either.push({
      kind: 'group',
      filterCombination: 'and',
      filters: [{ key: 'method', operation: 'eq', type: 'string', value: s.method.method }, includes('path', s.method.path)],
    });
  }
  return { kind: 'group', filterCombination: 'or', filters: either };
}

/**
 * #1877: one vertical's script FAMILY, as a filter on `$metadata.service` (`service-family.ts`
 * says which names are in it).
 *
 * Two leaves, both required: `starts_with` is the one the store can narrow a scan on, and the
 * anchored regex is what makes it exact.
 */
function familyFilter(stem: string): TelemetryFilter {
  return {
    kind: 'group',
    filterCombination: 'and',
    filters: [
      { key: '$metadata.service', operation: 'starts_with', type: 'string', value: stem },
      { key: '$metadata.service', operation: 'regex', type: 'string', value: serviceFamilyPattern(stem) },
    ],
  };
}

/**
 * #1877: the app's script families, as a filter — the scan boundary (without it a tenant
 * read searched every script in the account for a field inside our own JSON) and a trust
 * boundary (a line counts only if one of the vertical's own scripts wrote it).
 *
 * Absent means the caller did not resolve them, and the read falls back to the tenant filter
 * alone. An EMPTY list is different — it names no script, so it matches no line — and is
 * spelled as a filter that cannot match rather than as no filter at all.
 */
function serviceFilter(services: readonly string[] | undefined): TelemetryFilter[] {
  if (services === undefined) return [];
  if (services.length === 0) return [{ key: '$metadata.service', operation: 'eq', type: 'string', value: '\u0000none' }];
  const families = services.map(familyFilter);
  return families.length === 1 ? families : [{ kind: 'group', filterCombination: 'or', filters: families }];
}

/**
 * A telemetry answer that is not a success, as the caller should hear it (#1877).
 *
 * Read as TEXT first: a gateway timeout arrives as `error code: 504`, not JSON, and
 * parsing it first turned a timeout into a JSON syntax error behind a blanket 500. A
 * timeout is a 504 and a throttle a 503, each saying what happened, so the dashboard
 * can tell "the log store is slow" from "this is broken".
 */
function telemetryFailure(status: number, body: string): ControlPlaneError {
  let detail = body.trim().slice(0, 200);
  try {
    const json = JSON.parse(body) as { errors?: Array<{ message?: string }> };
    const messages = json.errors?.map((e) => e.message).filter(Boolean).join('; ');
    if (messages) detail = messages;
  } catch {
    // Not JSON — the gateway's own page. The status says enough.
  }
  // The store's words can quote an API path naming the account (`/accounts/<id>/`): every run of 32
  // hex digits is cut out before the words reach the error, its message or a read's `parts`.
  detail = detail.replace(/[0-9a-f]{32}/gi, '<redacted>');
  // The store's own status and words travel on the error (`logStore`), so a read that keeps going past
  // a failure can say which of the three it was rather than one sentence for all.
  const said = detail ? `: ${detail}` : '';
  if (status === 504 || status === 524 || status === 408) {
    return withLogStore(new ControlPlaneError(504, `the log store timed out answering this query (HTTP ${status}) — try a shorter window`), 'timeout', status, detail);
  }
  if (status === 429) return withLogStore(new ControlPlaneError(503, `the log store is busy (HTTP 429${said}) — try again shortly`), 'busy', status, detail);
  return withLogStore(new ControlPlaneError(502, `the log store refused the query (HTTP ${status})${said}`), 'refused', status, detail);
}

/** The log store's answer, kept on the error it became (`peerCallFailureOf` reads it). */
function withLogStore(err: ControlPlaneError, cause: 'timeout' | 'busy' | 'refused', status: number, detail: string): ControlPlaneError {
  return Object.assign(err, { logStore: { cause, status, detail } });
}

/** One data point of a `calculations` answer — an aggregate row or a series point. */
interface CalculationPoint {
  value?: number;
  count?: number;
  sampleInterval?: number;
  groups?: Array<{ key?: string; value?: unknown }>;
}

/** A `calculations` answer for one calculation: whole-window aggregates and a series. */
interface Calculation {
  /** The alias the calculation was asked under (D-86 asks two at once and matches them by it). */
  alias?: string;
  /**
   * The query's Adaptive Bit Rate level (`result.statistics.abr_level`), copied onto each of its
   * calculations; above 1 the store answered from a sample whatever each point's `sampleInterval` says.
   */
  abrLevel?: number;
  aggregates?: CalculationPoint[];
  series?: Array<{ time?: string; data?: CalculationPoint[] }>;
}

/**
 * How many requests a point stands for.
 *
 * `value` is the calculation's result, which for `count` is the count already scaled by
 * the sample rate; `count` is the rows actually read. The first is the answer, the second
 * only a fallback for a point that carries no value.
 */
function countOf(p: CalculationPoint): number {
  return typeof p.value === 'number' ? p.value : typeof p.count === 'number' ? p.count : 0;
}

/** True when a point was counted from a sample — the number is then an estimate. */
function sampled(p: CalculationPoint): boolean {
  return typeof p.sampleInterval === 'number' && p.sampleInterval > 1;
}

/**
 * Does a raw line pass the scope's `kind` selection (#1901: a missing `kind` read as
 * `request`) and its `entity` and `state` selections (#2762: a value is a whole member of the set)?
 */
function facetsMatch(e: Record<string, unknown>, scope: TenantRequestScope): boolean {
  const source = (e['source'] ?? {}) as Record<string, unknown>;
  const kinds = scope.where?.kind ?? [];
  if (kinds.length > 0 && !kinds.includes(invocationKindOf(source['kind']))) return false;
  return (['entity', 'state'] as const).every((key) => {
    const wanted = scope.where?.[key] ?? [];
    const field = source[SET_FIELD[key]];
    const members = typeof field === 'string' ? splitEntityTypes(field) : [];
    return wanted.length === 0 || wanted.some((v) => members.includes(v));
  });
}

/**
 * #2762: a line's `transitions`, entry by entry. Absent or not a list is "not recorded"; an entry
 * not shaped like one is dropped, never guessed at.
 */
function transitionsOf(v: unknown): RequestTransition[] | null {
  if (!Array.isArray(v)) return null;
  return v.flatMap((t) => {
    const r = (t ?? {}) as Record<string, unknown>;
    return typeof r['entity'] === 'string' && typeof r['to'] === 'string' && (r['from'] === null || typeof r['from'] === 'string')
      ? [{ entity: r['entity'], from: r['from'], to: r['to'] }]
      : [];
  });
}

/** The stamped line of a raw event, as the Requests view lists it. */
function requestRecordOf(e: Record<string, unknown>): RequestRecord {
  const source = (e['source'] ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    timestamp: num(e['timestamp']),
    invocationId: str(source['invocationId']),
    scopeId: str(source['scopeId']),
    vertical: str(source['vertical']),
    surface: str(source['surface']),
    method: str(source['method']),
    path: str(source['path']),
    status: num(source['status']),
    threw: source['threw'] === true,
    durationMs: num(source['durationMs']),
    level: str(source['level']),
    operation: str(source['operation']),
    problemCode: str(source['problemCode']),
    principalKind: str(source['principalKind']),
    eventCount: num(source['eventCount']),
    logLines: num(source['logLines']),
    eventTypes: strings(source['eventTypes']),
    entities: strings(source['entities']),
    transitions: transitionsOf(source['transitions']),
    versionId: str(source['versionId']),
    kind: invocationKindOf(source['kind']),
    outcome: str(source['outcome']),
    eventType: str(source['eventType']),
    eventId: str(source['eventId']),
    attempt: num(source['attempt']),
    latenessMs: num(source['latenessMs']),
    authChecks: authChecksOf(source['authChecks']),
    authChecksDropped: num(source['authChecksDropped']) ?? 0,
    outboundCalls: outboundCallsOf(source['outboundCalls']),
    outboundCallsDropped: num(source['outboundCallsDropped']) ?? 0,
  };
}

/**
 * Caps on the tenant-log correlation walk (`queryTenantLogs`).
 *
 * Phase two is one query per invocation, so an uncapped walk turns a busy tenant's log
 * page into hundreds of backend queries. These bound it: at most this many invocations
 * are expanded, and at most this many lines are taken from each. The consequence is
 * under-reporting on a very busy window — a tenant sees a recent slice rather than every
 * line — which is the right direction to fail, since the alternative is a page that times
 * out and shows nothing.
 */
const MAX_CORRELATED_INVOCATIONS = 40;
const MAX_LINES_PER_INVOCATION = 20;

/**
 * #3628: most lines one trace read takes from the apps, and from each router script. A trace is
 * one request and what it set off: a few lines, rarely tens. Past these the answer says
 * `incomplete` rather than paging, since a trace that long is one to read in Logs instead.
 */
const TRACE_LINES_LIMIT = 200;
const TRACE_ROUTER_LINES_LIMIT = 20;
/** #3628: most broker points one trace read takes. */
const TRACE_BROKER_POINTS_LIMIT = 500;

/**
 * How a service-grain read (`queryEvents`) is bounded while it fills its page after the wire line
 * is left out: at most this many rounds of queries (the first round is one per service), and at
 * most `MAX_FILL_QUERIES` queries past that first round in all, whatever the number of services.
 * A page loses at most about a third to the wire line, so one more query nearly always fills it;
 * the bounds keep a window of almost nothing else, or a read across many services, from costing
 * more than a few.
 */
const MAX_FILL_ROUNDS = 4;
const MAX_FILL_QUERIES = 8;

/**
 * #1877: the groups one telemetry answer carries, and how many pages of them a span may
 * take. Past the cap a span is refused rather than cached in part.
 */
const GROUP_PAGE = 2000;

/**
 * The lines the fixed log counts read, as the code writes them: the kernel's read-signals messages
 * (`read-signal-session.ts`; the pass message is the template, its numbers are fields) and the live
 * feed's path (`LIVE_PATH` in vertical-host, which this package does not depend on).
 */
const READ_SIGNALS_PASS_TEMPLATE = 'substrat: read signals pass: {stale} stale of {suspect} suspect, {missed} missed, {defects} defects';
const READ_SIGNALS_MISSED_TEMPLATE = 'substrat: read signals missed a change an ask found';
const READ_SIGNALS_DEFECT_TEMPLATE = 'substrat: read signals defect: a read the notes called clean changed';
const LIVE_REQUEST_PATH = '/api/live';

/**
 * The control plane's own scripts (`apps/control-plane/wrangler.jsonc`, both environments): the only
 * writers of `up-call` lines whose count is read, so an app's own log line cannot pose as one. A reader
 * given its environment's namespaces names the one of its own kind.
 */
const CONTROL_PLANE_SCRIPT_NAMES: readonly string[] = ['substrat-control-plane', 'substrat-control-plane-test'];

/** The dispatch namespace a line's script ran in, as the log store names it. A top-level worker's line has none. */
const LINE_NAMESPACE = '$workers.dispatchNamespace';

/**
 * An environment's own lines as filters (`environment-services.ts` has the rule): `own` is a line that names one
 * of its namespaces, or one of its platform workers'; `workers` is any environment's platform workers' lines.
 * `names` are this environment's platform workers, `namespaces` its namespaces. Nothing without namespaces.
 */
function ownLinesOf(namespaces: readonly [string, ...string[]] | undefined): { own: TelemetryFilter; workers: TelemetryFilter; names: string[]; namespaces: readonly string[] } | undefined {
  if (!namespaces) return undefined;
  const any = (key: string, values: Iterable<string>) => [...values].map((value): TelemetryFilter => ({ key, operation: 'eq', type: 'string', value }));
  const names = ownPlatformWorkers(namespaces[0]);
  return {
    names,
    namespaces,
    own: { kind: 'group', filterCombination: 'or', filters: [...any(LINE_NAMESPACE, namespaces), ...any('$metadata.service', names)] },
    workers: { kind: 'group', filterCombination: 'or', filters: any('$metadata.service', PLATFORM_SCRIPT_NAMES) },
  };
}

/**
 * The `wire` line's fields the cutover counts are grouped by (RFC wire-signing §8), in two queries.
 * The script that wrote the line and the version it ran (the flip is judged per script), `outcome` and
 * `legacy` are on every line of a script the platform uploaded; a line naming no version is left out. `reason` is null on every accepted line and `fault` on
 * every line but a fault, and a group-by over a null field drops the line: grouped by all four,
 * production read no line at all in a week its entries wrote thousands. So the first query groups by
 * the keys every line carries, the second adds `reason` and keeps only the rows that have one, and
 * a line without a reason is the difference. `fault` is not grouped by: the tally reads a fault from
 * its outcome. `kind` is the endpoint class the entry judged the request as (`route` or `call`), on every
 * line since the first verifier, so it drops none and at most doubles the groups; it says what a
 * legacy-accepted line was without its path, which an outside caller chooses and no line carries.
 */
const WIRE_COUNT_GROUPS = ['$metadata.service', 'versionId', 'outcome', 'legacy', 'kind'] as const;
const WIRE_REASON_GROUPS = [...WIRE_COUNT_GROUPS, 'reason'] as const;
/**
 * The `wire` line's fields the faults are grouped by (`wire-faults.ts`). The query admits only the lines
 * whose outcome is `fault`, each of which names its kind, so `fault` drops no line here.
 */
const WIRE_FAULT_GROUPS = ['$metadata.service', 'versionId', 'state', 'fault', 'legacy'] as const;
const GROUP_PAGE_CAP = 20;
/** How many times a full span is halved before a single grain is paged instead. */
const SPLIT_DEPTH_CAP = 6;

/** A value as text, or null. */
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/**
 * A 501 is an honest refusal, not a failure: the route exists to say "this version does
 * not declare that capability" (an undeclared owner-seat or configure hook, #1345). The
 * failure record already keeps it out (`recordOpsFailure`); the log view agrees with it.
 */
const CAPABILITY_ABSENT = 501;

/**
 * The event is a stamped invocation line belonging to the tenant (and the narrowing) that
 * was asked about — the proof an account-wide error line may be shown to this caller.
 *
 * Read off the RAW event rather than a projected one, because it runs on phase two's
 * output before anything else touches it, and the fields it reads are the ones the
 * stamped line publishes (`invocation-log.ts`). A missing or mismatched tenant is a
 * refusal, never a shrug: this predicate is the whole isolation boundary for correlated
 * lines, which carry no tenant of their own.
 */
export function ownsInvocation(
  e: Record<string, unknown>,
  input: { tenantId: string; scopeId?: string; vertical?: string } & LineFacetFilter,
): boolean {
  const source = (e['source'] ?? {}) as Record<string, unknown>;
  if (source['substrat'] !== 'invocation') return false;
  if (source['tenantId'] !== input.tenantId) return false;
  if (input.scopeId && source['scopeId'] !== input.scopeId) return false;
  if (input.vertical && source['vertical'] !== input.vertical) return false;
  // #2762: and the Lines facets, so an account-wide candidate is admitted only as a request
  // the tenant-filtered query would itself have selected.
  return LINE_LIST_KEYS.every((key) => !input[key]?.length || input[key]!.includes(source[key] as string));
}

/** #2762: the Lines facets the list takes as filters — fields both a request line and a `ctx.log` line carry. */
const LINE_LIST_KEYS = ['operation', 'principalKind'] as const;
type LineFacetFilter = { [K in (typeof LINE_LIST_KEYS)[number]]?: readonly string[] };

/** #2762: those facets as filters: each key's values one OR group, the keys ANDed. */
function lineFacetFilters(input: LineFacetFilter): TelemetryFilter[] {
  return LINE_LIST_KEYS.flatMap((key): TelemetryFilter[] => {
    const leaves: TelemetryFilter[] = (input[key] ?? []).map((value) => ({ key, operation: 'eq', type: 'string', value }));
    if (leaves.length === 0) return [];
    return [leaves.length === 1 ? leaves[0]! : { kind: 'group', filterCombination: 'or', filters: leaves }];
  });
}

/**
 * Give a stamped invocation line a human message.
 *
 * Cloudflare populates `$metadata.message` for a STRING log and leaves it unset for a pure
 * JSON one, so every stamped line arrives with `message: null` and would render as a blank
 * row — which is most of the default view, since one is written per request. The fields to
 * say it with are all already on the line, so this composes them on read rather than the
 * vertical logging a redundant string: a read-side fix reaches versions that are already
 * deployed, where changing what is logged would not.
 *
 * Everything else passes through untouched — a vertical's own output already has a message,
 * and it is theirs to word.
 */
function describeInvocation(e: RecentLogEvent): RecentLogEvent {
  const source = ((e.raw as Record<string, unknown>)?.['source'] ?? {}) as Record<string, unknown>;
  if (source['substrat'] !== 'invocation') return e;
  // #1901: async work has no method, path or status — it says what ran and how it ended.
  const kind = invocationKindOf(source['kind']);
  if (kind !== 'request') {
    return {
      ...e,
      invocationId: typeof source['invocationId'] === 'string' ? source['invocationId'] : null,
      message: describeAsync(kind, source),
      level: e.level ?? (typeof source['level'] === 'string' ? source['level'] : null),
    };
  }
  const method = typeof source['method'] === 'string' ? source['method'] : '?';
  const path = typeof source['path'] === 'string' ? source['path'] : '?';
  const status = typeof source['status'] === 'number' ? source['status'] : null;
  const ms = typeof source['durationMs'] === 'number' ? source['durationMs'] : null;
  const outcome =
    source['threw'] === true
      ? 'threw'
      : status === CAPABILITY_ABSENT
        ? // Labelled rather than hidden: the line is still the evidence that something
          // asked, and it reads as the answer it is instead of a red error row.
          `${status} capability absent`
        : (status ?? '—');
  return {
    ...e,
    invocationId: typeof source['invocationId'] === 'string' ? source['invocationId'] : null,
    message: `${method} ${path} → ${outcome}${ms === null ? '' : ` (${ms} ms)`}`,
    // #2762: the level the counts file it under, so a level ticked from the histogram or the
    // facet lists the lines it counted: the line's own. A line from before the field has
    // none, and the counts file it `unrecorded`, so it lists with no level and no ticked
    // level selects it.
    level: str(source['level']),
  };
}

/**
 * #1901: an async line's message, from its own fields — names and counts only, as the line
 * carries nothing else:
 *
 * - `consumer notify ← ticket.created (attempt 2) → retrying (12 ms)`
 * - `schedule digest/send → ok (40 ms, 1200 ms late)`
 * - `consumer: 5 more lines withheld (consumer:dead-lettered 5)`
 */
function describeAsync(kind: string, source: Record<string, unknown>): string {
  const n = (v: unknown) => (typeof v === 'number' ? v : null);
  const outcome = str(source['outcome']) ?? '—';
  if (outcome === 'suppressed') {
    const by = (source['suppressedBy'] ?? {}) as Record<string, unknown>;
    const parts = Object.entries(by).map(([k, v]) => `${k} ${String(v)}`);
    return `${kind}: ${n(source['suppressed']) ?? '?'} more lines withheld${parts.length ? ` (${parts.join(', ')})` : ''}`;
  }
  const operation = str(source['operation']) ?? '?';
  const ms = n(source['durationMs']);
  const late = n(source['latenessMs']);
  const timing = [ms === null ? null : `${ms} ms`, late === null ? null : `${late} ms late`].filter(Boolean).join(', ');
  const subject =
    kind === 'consumer'
      ? `${operation} ← ${str(source['eventType']) ?? '?'}${n(source['attempt']) === null ? '' : ` (attempt ${n(source['attempt'])})`}`
      : operation;
  return `${kind} ${subject} → ${outcome}${timing ? ` (${timing})` : ''}`;
}

/**
 * The filters for a tenant's `ctx.log` lines (#1746/#1747). The tenant predicate first and
 * always, as for the invocation line; everything else is one more equality on a field the
 * host stamped (`ModuleLogLine`), so a caller's filter can only narrow.
 */
function moduleLineFilters(input: {
  tenantId: string;
  scopeId?: string;
  level?: string;
  search?: string;
  invocationId?: string;
  template?: string;
} & LineFacetFilter): TelemetryFilter[] {
  const filters: TelemetryFilter[] = [
    { key: 'tenantId', operation: 'eq', type: 'string', value: input.tenantId },
    { key: 'substrat', operation: 'eq', type: 'string', value: 'log' },
    ...lineFacetFilters(input),
  ];
  if (input.scopeId) filters.push({ key: 'scopeId', operation: 'eq', type: 'string', value: input.scopeId });
  if (input.invocationId !== undefined) {
    filters.push({ key: 'invocationId', operation: 'eq', type: 'string', value: input.invocationId });
  }
  if (input.template !== undefined) filters.push({ key: 'template', operation: 'eq', type: 'string', value: input.template });
  if (input.level) filters.push({ key: 'level', operation: 'eq', type: 'string', value: input.level.toLowerCase() });
  // #2762: the message or the request id, as one OR group.
  if (input.search) {
    filters.push({
      kind: 'group',
      filterCombination: 'or',
      filters: ['message', 'invocationId'].map((key) => ({ key, operation: 'includes', type: 'string', value: input.search! })),
    });
  }
  return filters;
}

/**
 * Give a `ctx.log` line its own message and level (#1746). Like the invocation line it is
 * pure JSON, so the platform's `$metadata.message` is unset; the line carries its rendered
 * `message` and its `level`, and those are what the list shows. Anything else passes through.
 */
function describeModuleLine(e: RecentLogEvent): RecentLogEvent {
  const source = ((e.raw as Record<string, unknown>)?.['source'] ?? {}) as Record<string, unknown>;
  if (source['substrat'] !== 'log') return e;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    ...e,
    message: str(source['message']) ?? e.message,
    level: str(source['level']) ?? e.level,
    invocationId: str(source['invocationId']),
    // The operation the line was written under, where the stamped line shows its route.
    trigger: str(source['operation']) ?? e.trigger,
  };
}

/**
 * Is this the RUNTIME's own record of an invocation — the event Cloudflare writes for every
 * call to a Worker (request, response status, outcome, CPU and wall time) — rather than a
 * line the Worker's code wrote?
 *
 * Identified by the event's own type, and by nothing looser. The fold below HIDES these,
 * so a false positive would hide a line a vertical wrote on purpose, while a false
 * negative only leaves a duplicate row. A predicate built from shape — "has a request and
 * no JSON source" — could match a vertical's plain `console.log`, so it is not used.
 */
function isRuntimeRecord(e: Record<string, unknown>): boolean {
  const metadata = (e['$metadata'] ?? {}) as Record<string, unknown>;
  const source = (e['source'] ?? {}) as Record<string, unknown>;
  return metadata['type'] === 'cf-worker-event' && source['substrat'] === undefined;
}

/**
 * Fold the runtime's invocation records into the stamped lines of the same requests.
 *
 * Every request a vertical served writes two events that describe it: the runtime's
 * record and the stamped invocation line (`invocation-log.ts`). The stamped line says
 * everything the runtime's does — method, path, status — and the tenant, operation,
 * problem code and what it emitted besides, so the list showed each request twice. Only
 * the runtime knows the CPU and wall time, so those move onto the stamped row.
 *
 * The runtime's `outcome` moves too — `exception`, `exceededCpu` — so a request the runtime
 * cut short still reads as cut short on its one row.
 *
 * A runtime record whose request has no stamped line on the page is kept, defensively. In
 * the tenant read that cannot currently happen: a request reaches this list only through
 * its stamped line, and one that left none (it crashed before the middleware wrote it)
 * names no tenant and was never attributable to anyone's view in the first place.
 */
function foldRuntimeRecords(events: Array<Record<string, unknown>>): {
  kept: Array<Record<string, unknown>>;
  byRequest: Map<string, Record<string, unknown>>;
} {
  const requestOf = (e: Record<string, unknown>): string | null => {
    const metadata = (e['$metadata'] ?? {}) as Record<string, unknown>;
    const workers = (e['$workers'] ?? {}) as Record<string, unknown>;
    const id = metadata['requestId'] ?? workers['requestId'];
    return typeof id === 'string' && id !== '' ? id : null;
  };
  const stamped = new Set(
    events
      .filter((e) => ((e['source'] ?? {}) as Record<string, unknown>)['substrat'] === 'invocation')
      .map(requestOf)
      .filter((id): id is string => id !== null),
  );
  const kept: Array<Record<string, unknown>> = [];
  const byRequest = new Map<string, Record<string, unknown>>();
  for (const e of events) {
    const request = requestOf(e);
    if (request !== null && stamped.has(request) && isRuntimeRecord(e)) {
      byRequest.set(request, e);
      continue;
    }
    kept.push(e);
  }
  return { kept, byRequest };
}

/** A stamped row, carrying the CPU and wall time of the runtime record folded into it. */
function withRuntimeTimings(e: RecentLogEvent, byRequest: Map<string, Record<string, unknown>>): RecentLogEvent {
  const source = ((e.raw as Record<string, unknown>)?.['source'] ?? {}) as Record<string, unknown>;
  if (source['substrat'] !== 'invocation' || e.requestId === null) return e;
  const runtime = byRequest.get(e.requestId);
  if (!runtime) return e;
  const workers = (runtime['$workers'] ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  return {
    ...e,
    cpuTimeMs: num(workers['cpuTimeMs']) ?? e.cpuTimeMs,
    wallTimeMs: num(workers['wallTimeMs']) ?? e.wallTimeMs,
    outcome: typeof workers['outcome'] === 'string' ? workers['outcome'] : e.outcome,
  };
}

/**
 * #1923: a raw event as it may leave a per-event read — the stamped line WITHOUT its
 * `outputFields` (or the dispatch id beside it). That report is one response's data, beside a path that can name a record,
 * and its only sanctioned reading is the aggregate `tallyFieldCoverage`, which reads the
 * unprojected events. Every per-event read projects through `projectEvent`, so stripping here
 * keeps it off all of them.
 */
function withoutOutputFields(e: Record<string, unknown>): Record<string, unknown> {
  const source = e['source'];
  if (source === null || typeof source !== 'object') return e;
  if (!('outputFields' in source) && !(FIELD_COVERAGE_ID_FIELD in source)) return e;
  // The dispatch id goes with it: it is the report's provenance and means nothing without it.
  const { outputFields: _report, [FIELD_COVERAGE_ID_FIELD]: _id, ...rest } = source as Record<string, unknown>;
  return { ...e, source: rest };
}

/**
 * The headers that carry a shared platform credential: the platform's, and the router's on every
 * dispatch. Cloudflare's redaction recognises neither.
 */
const CREDENTIAL_HEADERS = new Set([PLATFORM_SECRET_HEADER, 'x-substrat-router']);

/**
 * A raw event without the platform credentials' headers, at whatever depth they sit. The runtime's
 * own record of a request carries the request's headers, so a record written while invocation logs
 * were on holds the credentials. Matched by key name rather than by one path, since the record's
 * shape is Cloudflare's to change.
 */
function withoutPlatformCredential<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutPlatformCredential) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) =>
      CREDENTIAL_HEADERS.has(k.toLowerCase()) ? [k, '[redacted]'] : [k, withoutPlatformCredential(v)],
    ),
  ) as T;
}

/**
 * The events of a telemetry `events` answer, as every reader in this module receives them.
 *
 * The list is unwrapped: the view has nested it one level deeper across API revisions, so
 * both shapes are accepted rather than pinning whichever was current at writing. And the
 * platform's wire-signing line (`substrat: 'wire'`, RFC wire-signing §8) is left out, here
 * and only here, so no reader can return one: it is the platform's counter, it carries a
 * refusal's reason, and it shares a request's id, which is how a tenant's view finds the
 * lines it shows. No reader today needs it; one that does (the readiness report, RFC §10
 * follow-on 4) is to read it through a query of its own that opts in by name.
 *
 * The line is left out AFTER the backend spent its `limit` on it, because no filter of the
 * telemetry API is known to keep the lines that lack the key it negates. So beside the events go
 * the size of what the backend returned (`fetched`) and its oldest timestamp, never a line of it:
 * a reader judges a full page (more may exist) by those, and asks again for what the filter took
 * (`queryEvents`, and the tenant view's per-request read).
 */
function telemetryPage(result: { events?: { events?: unknown[] } | unknown[] } | undefined): {
  events: Array<Record<string, unknown>>;
  fetched: number;
  oldest: number | null;
} {
  const outer = result?.events;
  const all = (Array.isArray(outer) ? outer : (outer?.events ?? [])) as Array<Record<string, unknown>>;
  let oldest: number | null = null;
  for (const e of all) {
    const t = e['timestamp'];
    if (typeof t === 'number' && (oldest === null || t < oldest)) oldest = t;
  }
  return {
    events: all.filter((e) => ((e['source'] ?? {}) as Record<string, unknown>)['substrat'] !== 'wire'),
    fetched: all.length,
    oldest,
  };
}

/**
 * One backend event → the seam's neutral `RecentLogEvent`.
 *
 * Shared by the service-grain and tenant-grain readers so a field learned in one is not
 * missing from the other: they query different filters over the same dataset, and the
 * projection is the part that has nothing to do with which filter asked.
 */
function projectEvent(e: Record<string, unknown>): RecentLogEvent {
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  const metadata = (e['$metadata'] ?? {}) as Record<string, unknown>;
  const workers = (e['$workers'] ?? {}) as Record<string, unknown>;
  return {
    timestamp: num(e['timestamp']),
    level: str(metadata['level']),
    message: str(metadata['message']),
    service: str(metadata['service']) ?? str(workers['scriptName']),
    outcome: str(workers['outcome']),
    // `$metadata.trigger` reads like `<entrypoint>.<method>` (e.g. `default.importDump`);
    // fall back to the `$workers.event` sub-shape (`rpcMethod`) when it is absent.
    trigger:
      str(metadata['trigger']) ??
      str((workers['event'] as Record<string, unknown> | undefined)?.['rpcMethod']),
    invocation: str(workers['eventType']),
    entrypoint: str(workers['entrypoint']),
    requestId: str(metadata['requestId']) ?? str(workers['requestId']),
    cpuTimeMs: num(workers['cpuTimeMs']),
    wallTimeMs: num(workers['wallTimeMs']),
    raw: withoutPlatformCredential(withoutOutputFields(e)),
  };
}

/**
 * The Cloudflare implementation of the observability seam (`observability.ts`) —
 * GraphQL invocation analytics + the Workers Observability telemetry query API,
 * mapped into the seam's neutral vocabulary (service ← scriptName, namespace ←
 * dispatchNamespaceName). Pure web-standard `fetch`, like the WfP uploader in
 * `wfp.ts`: no Cloudflare SDK, no node built-ins, so it runs in a Worker or in
 * node unchanged. The credential stays platform-held (D-34); callers only ever see
 * the narrowed JSON the seam returns.
 */
export interface CfObservabilityOptions {
  accountId: string;
  /**
   * The environment's own dispatch namespaces, the one its apps run in first. The staff counts over every
   * app's lines (`peerCallCounts`, `logCounts`) ask the log store for this environment's lines alone, by the
   * rule of `environment-services.ts`. Absent: the account holds one environment, and every line counts.
   */
  namespaces?: readonly [string, ...string[]];
  /**
   * #1877: where closed blocks of counts are kept. With one, every closed block of an
   * app's script is counted once and read from here after; without one (a test, a dev
   * control plane), every read counts its span live.
   */
  cubeStore?: CubeStore;
  /**
   * A Cloudflare API token with Account Analytics read (the GraphQL invocations
   * dataset) and Workers Observability read (the telemetry query API). Deliberately
   * the same env slot as the WfP token in practice — one platform credential whose
   * permissions grow with the platform's needs — but nothing here assumes that.
   */
  apiToken: string;
  /**
   * The Analytics Engine dataset the ROUTER writes its per-request datapoints into —
   * the only place the tenant dimension exists (§4.2), and therefore the only source
   * `tenantMetrics` can read.
   *
   * Stated by the caller and defaulted NOWHERE, for the reason `DISPATCH_NAMESPACE`
   * is (#962): the environments write to different datasets (`substrat_router` in
   * production, `substrat_router_test` on TEST — `apps/router/wrangler.jsonc`), a
   * code default is inherited silently by whichever environment forgets to override
   * it, and the failure is a TEST control plane answering questions about production
   * traffic. There is no error to notice: the query succeeds and the numbers are
   * somebody else's.
   *
   * Absent ⇒ `tenantMetrics` is not exposed at all, so the route answers 501 — the
   * platform's shape for an unconfigured capability — rather than a wrong number or
   * an empty array that reads as "your app served nothing".
   */
  routerDataset?: string;
  /**
   * #1691: the Analytics Engine dataset the control plane's connector-call recorder
   * writes (`substrat_connector_calls` in production, `substrat_connector_calls_test` on
   * TEST — `apps/control-plane/wrangler.jsonc`). Stated by the caller and defaulted
   * nowhere, for `routerDataset`'s reason. Absent ⇒ `connectorCallsSeries` is not exposed
   * and the route 501s.
   */
  connectorCallsDataset?: string;
  /**
   * D-86: the Analytics Engine dataset the egress worker meters every subrequest into
   * (`substrat_egress`, `substrat_egress_test` on TEST — `apps/vertical-egress/wrangler.jsonc`).
   * Stated by the caller and defaulted nowhere, for `routerDataset`'s reason. Absent ⇒
   * `publicReads` is not exposed and the route 501s.
   */
  egressDataset?: string;
  /**
   * #3628: the Analytics Engine dataset the delivery broker writes its points into (#3474,
   * `SUBSTRAT_BROKER_TELEMETRY` on an app's script). Stated by the caller and defaulted nowhere,
   * for `routerDataset`'s reason. Absent ⇒ `brokerTrace` is not exposed, and a trace says its
   * broker source is not configured.
   */
  brokerTelemetryDataset?: string;
  /**
   * K-69 (#3540): the Analytics Engine dataset the scope host counts its rows into (#3316,
   * `SUBSTRAT_SCOPE_WORK` on an app's script, `SCOPE_WORK_DATASET` on the control plane). Stated by
   * the caller and defaulted nowhere, for `routerDataset`'s reason. Absent ⇒ `scopeWorkDays` is not
   * exposed and the route 501s.
   */
  scopeWorkDataset?: string;
  /**
   * #1904: the instant (ISO 8601) from which the request histogram and facets are read from
   * the router's Analytics Engine datapoints instead of Workers Logs — the deploy of the
   * router that writes blobs 6–9. Before it, those blobs are empty, so a window reaching
   * further back reads its older part from the telemetry cube (`cutOverSource`).
   *
   * Absent, or with no `routerDataset`, the histogram and facets read Workers Logs only —
   * today's behaviour. An unparseable value makes the request reads refuse — a typo here
   * would otherwise read as "no requests before the epoch" or silently never switch.
   */
  requestsFromRouterSince?: string;
}

const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';

/**
 * The same dataset Cloudflare's own Workers "Metrics" tab reads —
 * `workersInvocationsAdaptive`, grouped by script (and dispatch namespace, so pushed
 * verticals are distinguishable from platform workers). Adaptive sampling makes the
 * numbers approximate at high volume; that is the Tier-3 contract (master-plan §5.3):
 * ops metrics, never money, never shown to customers as a count.
 */
const METRICS_QUERY = `
  query ScriptMetrics($accountTag: String!, $datetimeGeq: Time!, $datetimeLeq: Time!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        workersInvocationsAdaptive(
          limit: 500
          filter: { datetime_geq: $datetimeGeq, datetime_leq: $datetimeLeq }
        ) {
          sum { requests errors subrequests }
          quantiles { cpuTimeP50 cpuTimeP99 }
          dimensions { scriptName dispatchNamespaceName }
        }
      }
    }
  }
`;

/**
 * The same dataset with a TIME dimension (#1236). Cloudflare exposes fixed bucket
 * dimensions rather than an arbitrary interval, so the width is chosen from the
 * window and reported back on every row — a renderer must never infer spacing
 * from the gaps between the rows it happens to receive, because an empty bucket
 * is omitted, not zero-filled (the caller zero-fills; see `bucketMinutes`).
 */
/**
 * The row ceiling Cloudflare's GraphQL will answer in one page. A bucketed read is
 * scripts × buckets, so this is a real edge and not a theoretical one — and hitting it
 * is the WORST failure the series has, because `orderBy` is ascending: the rows that get
 * cut are the newest ones, and the caller's zero-fill then draws the missing tail as an
 * outage. So the read batches to stay under it, and refuses outright if a batch still
 * saturates — `available: false` is a true answer, a fabricated outage is not.
 */
const SERIES_ROW_LIMIT = 5000;

/**
 * The most rows one tenant's request cube may come back with (#1904): one per (grain, scope,
 * operation, status, …) combination. A three-day window is 72 grains, so this leaves room for
 * several hundred combinations per grain before the read refuses rather than truncates.
 */
const REQUEST_CUBE_ROW_LIMIT = 50_000;

function seriesQuery(dimension: 'datetimeFifteenMinutes' | 'datetimeHour'): string {
  return `
  query ScriptMetricsSeries($accountTag: String!, $datetimeGeq: Time!, $datetimeLeq: Time!, $scripts: [String!]) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        workersInvocationsAdaptive(
          limit: ${SERIES_ROW_LIMIT}
          filter: { datetime_geq: $datetimeGeq, datetime_leq: $datetimeLeq, scriptName_in: $scripts }
          orderBy: [${dimension}_ASC]
        ) {
          sum { requests errors }
          dimensions { scriptName dispatchNamespaceName ${dimension} }
        }
      }
    }
  }
`;
}

export function createCfObservabilityReader(opts: CfObservabilityOptions): ObservabilityReader {
  const here = ownLinesOf(opts.namespaces);
  const controlPlanes = CONTROL_PLANE_SCRIPT_NAMES.filter((name) => !here || here.names.includes(name));
  const authed = (url: string, body: unknown) =>
    fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${opts.apiToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });

  /**
   * #1877: the telemetry half of the aggregate seam — ONE script's lines over one span,
   * grouped by tenant and every facet, cut into the grain. Every tenant the script served
   * is in the answer, which is what lets the cache fill one block for all of them.
   */
  const telemetry: AggregateSource = {
    async requests(q) {
      return requestCube(q);
    },
    // #1901: the async lines alone, for the part of a window the router's datapoints serve.
    async asyncRequests(q) {
      return requestCube(q, [
        {
          kind: 'group',
          filterCombination: 'or',
          filters: ASYNC_KINDS.map((value) => ({ key: 'kind', operation: 'eq', type: 'string', value })),
        },
      ]);
    },
    // D-86: the `egress` lines a container's pass box writes, one per verdict, with the bytes summed.
    async egress(q) {
      const { rows, estimated, complete } = await countGrouped(
        q,
        'egress',
        [
          { type: 'string', value: 'tenant' },
          { type: 'string', value: 'host' },
          { type: 'string', value: 'verdict' },
        ],
        [],
        'bytes',
      );
      return {
        estimated,
        complete,
        rows: rows.flatMap(({ bucket, groups, count, sum }): EgressCubeRow[] => {
          const tenantId = str(groups.get('tenant'));
          const host = str(groups.get('host'));
          const verdict = str(groups.get('verdict'));
          if (tenantId === null || host === null || verdict === null) return [];
          return [{ bucket, tenantId, host, verdict, count, bytes: sum }];
        }),
      };
    },
    async patterns(q) {
      const { rows, estimated, complete } = await countGrouped(q, 'log', [
        { type: 'string', value: 'tenantId' },
        { type: 'string', value: 'scopeId' },
        { type: 'string', value: 'template' },
        { type: 'string', value: 'level' },
        { type: 'string', value: 'operation' },
        { type: 'string', value: 'principalKind' },
      ]);
      return {
        estimated,
        complete,
        rows: rows.flatMap(({ bucket, groups, count }) => {
          const tenantId = str(groups.get('tenantId'));
          const template = str(groups.get('template'));
          if (tenantId === null || template === null || template === '') return [];
          return [{
            bucket,
            tenantId,
            scopeId: str(groups.get('scopeId')),
            template,
            level: str(groups.get('level')),
            operation: str(groups.get('operation')),
            principalKind: str(groups.get('principalKind')),
            count,
          }];
        }),
      };
    },
  };
  /** The request cube over stamped lines, grouped by every facet (#1746) and `kind` (#1901). */
  async function requestCube(q: CubeQuery, extra: TelemetryFilter[] = []) {
    const { rows, estimated, complete } = await countGrouped(
      q,
      'invocation',
      [
        { type: 'string', value: 'tenantId' },
        { type: 'string', value: 'scopeId' },
        { type: 'string', value: 'level' },
        { type: 'string', value: 'operation' },
        { type: 'string', value: 'problemCode' },
        { type: 'string', value: 'principalKind' },
        { type: 'string', value: 'surface' },
        { type: 'number', value: 'status' },
        { type: 'string', value: 'kind' },
        { type: 'string', value: 'entityTypes' },
        { type: 'string', value: 'route' },
        { type: 'string', value: 'processStates' },
      ],
      extra,
    );
    return {
      estimated,
      complete,
      rows: rows.flatMap(({ bucket, groups, count }): RequestCubeRow[] => {
        const tenantId = str(groups.get('tenantId'));
        if (tenantId === null) return [];
        const status = groups.get('status');
        return [{
          bucket,
          tenantId,
          scopeId: str(groups.get('scopeId')),
          level: str(groups.get('level')),
          operation: str(groups.get('operation')),
          problemCode: str(groups.get('problemCode')),
          principalKind: str(groups.get('principalKind')),
          surface: str(groups.get('surface')),
          status: typeof status === 'number' ? status : typeof status === 'string' && status !== '' ? Number(status) : null,
          kind: str(groups.get('kind')),
          entity: str(groups.get('entityTypes')),
          path: str(groups.get('route')),
          state: str(groups.get('processStates')),
          count,
        }];
      }),
    };
  }
  const logs: AggregateSource = opts.cubeStore ? cachedSource(telemetry, opts.cubeStore) : telemetry;
  const routerSince = opts.requestsFromRouterSince ? Date.parse(opts.requestsFromRouterSince) : undefined;
  const routerDataset = opts.routerDataset;
  const source: AggregateSource =
    routerDataset && routerSince !== undefined
      ? cutOverSource(
          logs,
          {
            requests: (q) => {
              // Refused per read, like a dataset name: a mistyped instant costs the request
              // reads a 500, never every other observability read.
              if (!Number.isFinite(routerSince)) {
                throw new Error(
                  `observability: requestsFromRouterSince is not an instant: ${JSON.stringify(opts.requestsFromRouterSince)}`,
                );
              }
              return routerRequestCube(routerDataset, q);
            },
          },
          Number.isFinite(routerSince) ? routerSince : 0,
        )
      : logs;

  /**
   * #1904: one tenant's request cube from the router's Analytics Engine datapoints, for one
   * script family — the same rows the telemetry cube has, without scanning a single log line.
   *
   * Narrowed on `index1`, the tenant, which is also what Analytics Engine samples by: a quiet
   * tenant's counts are exact and a busy one's are estimates, reweighted by
   * `_sample_interval` and flagged `estimated`. A family is not written into the datapoint; it
   * is a function of the vertical slug (blob1), so the rows of every vertical the tenant runs
   * come back and the ones of other families are dropped here. Because the answer is the
   * same for every family, one query serves them all: a tenant-wide read asks once per family
   * at the same instant, and those calls share one in-flight query (`tenantRequestAnswer`)
   * instead of scanning the tenant N times.
   *
   * Refuses a query with no tenant rather than reading every tenant's datapoints: this source
   * is never cached, so it has no reason to.
   */
  async function routerRequestCube(dataset: string, q: CubeQuery): Promise<{ rows: RequestCubeRow[]; estimated: boolean }> {
    if (!q.tenantId) throw new Error('observability: the router request cube is read per tenant, and this query named none');
    const answer = await tenantRequestAnswer(dataset, q.tenantId, q);
    let estimated = false;
    const rows = answer.flatMap((r): RequestCubeRow[] => {
      if (stableDeploymentRefFor(String(r['vertical'] ?? '')) !== q.service) return [];
      const at = aeInstant(r['bucket']);
      const instant = at === null ? NaN : Date.parse(at);
      if (!Number.isFinite(instant)) return [];
      if (aeNum(r['maxInterval']) > 1) estimated = true;
      const status = aeNum(r['status']);
      return [
        {
          bucket: Math.floor(instant / q.grainMs) * q.grainMs,
          tenantId: q.tenantId!,
          scopeId: blank(r['scopeId']),
          level: blank(r['level']),
          operation: blank(r['operation']),
          problemCode: blank(r['problemCode']),
          principalKind: blank(r['principalKind']),
          surface: blank(r['surface']),
          status: status > 0 ? status : null,
          entity: blank(r['entityTypes']),
          path: blank(r['route']),
          state: blank(r['processStates']),
          count: Math.round(aeNum(r['requests'])),
        },
      ];
    });
    return { rows, estimated };
  }

  /**
   * One tenant's request datapoints over a window, grouped per grain — the part of the
   * router cube every family shares. Concurrent calls for the same (tenant, window, grain)
   * share one query; the entry is dropped once it settles, so nothing is cached past the
   * read that asked.
   */
  const inFlight = new Map<string, Promise<Array<Record<string, unknown>>>>();
  function tenantRequestAnswer(dataset: string, tenantId: string, q: CubeQuery): Promise<Array<Record<string, unknown>>> {
    const grainSeconds = Math.max(1, Math.round(q.grainMs / 1000));
    const key = `${dataset}\u0000${tenantId}\u0000${q.from}\u0000${q.to}\u0000${grainSeconds}`;
    const pending = inFlight.get(key);
    if (pending) return pending;
    const p = ROUTER_REQUEST_POINT;
    const sql = `
      SELECT
        ${p.vertical} AS vertical,
        ${p.scopeId} AS scopeId,
        ${p.surface} AS surface,
        ${p.status} AS status,
        ${p.operation} AS operation,
        ${p.problemCode} AS problemCode,
        ${p.principalKind} AS principalKind,
        ${p.level} AS level,
        ${p.entityTypes} AS entityTypes,
        ${p.route} AS route,
        ${p.processStates} AS processStates,
        toStartOfInterval(timestamp, INTERVAL '${grainSeconds}' SECOND) AS bucket,
        sum(_sample_interval) AS requests,
        max(_sample_interval) AS maxInterval
      FROM ${aeDataset(dataset)}
      WHERE ${p.tenantId} = ${aeLiteral(tenantId)}
        AND timestamp >= toDateTime(${Math.floor(q.from / 1000)})
        AND timestamp < toDateTime(${Math.ceil(q.to / 1000)})
      GROUP BY vertical, scopeId, surface, status, operation, problemCode, principalKind, level, entityTypes, route, processStates, bucket
      ORDER BY bucket ASC
      LIMIT ${REQUEST_CUBE_ROW_LIMIT}
      FORMAT JSON`;
    const query = (async () => {
      const answer = await analyticsEngineSql(sql);
      if (answer.length >= REQUEST_CUBE_ROW_LIMIT) {
        // A saturated page is a prefix of the window, which facet counts would present as the
        // whole of it. Refused, like the metrics series.
        throw new Error(
          `Cloudflare Analytics Engine request cube saturated at ${REQUEST_CUBE_ROW_LIMIT} rows: the counts would be partial`,
        );
      }
      return answer;
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, query);
    return query;
  }

  /**
   * One script family's lines of one kind over a span, counted per grain bucket and grouped
   * by `groupBys`.
   *
   * When one answer is full — as many groups as it can carry — the span is SPLIT in two at a
   * grain boundary and each half counted on its own, rather than paged. Paging with
   * `offsetBy` depends on an order the telemetry API does not promise to hold between
   * requests, so pages could overlap or skip groups; a narrower span is a smaller, complete
   * answer with no order to trust. Only a single grain that is still full is paged, and a
   * cube built that way is marked incomplete so the cache never keeps it as final.
   */
  type GroupedRow = { bucket: number; groups: Map<string, unknown>; count: number; sum: number };
  async function countGrouped(
    q: CubeQuery,
    kind: 'invocation' | 'log' | 'egress',
    groupBys: Array<{ type: string; value: string }>,
    /** #1901: more filters ANDed on — the async cube's `kind`. */
    extra: TelemetryFilter[] = [],
    /** D-86: a numeric field summed beside the count, per group (`sum` on each row; 0 without one). */
    sumOf?: string,
  ): Promise<{ rows: GroupedRow[]; estimated: boolean; complete: boolean }> {
    const filters: TelemetryFilter[] = [
      ...serviceFilter([q.service]),
      { key: 'substrat', operation: 'eq', type: 'string', value: kind },
      ...extra,
    ];
    const once = async (from: number, to: number, offsetBy?: number) => {
      const ask = (calculations: Array<{ operator: string; alias: string; key?: string; keyType?: 'number' }>) =>
        queryCalculations(
          filters,
          { from, to },
          {
            groupBys,
            granularity: Math.max(1, Math.round((to - from) / q.grainMs)),
            chartType: 'timeseries',
            limit: GROUP_PAGE,
            ...(offsetBy ? { offsetBy } : {}),
          },
          calculations,
        );
      // The count and the sum are asked in TWO queries: the provider drops, from every calculation of a
      // query, the lines that lack the summed key, so beside a sum the count would leave out the lines
      // that carry no such field (a `budget` refusal has no bytes) and read 0 where there are some.
      const [calcs, sumCalcs] = await Promise.all([
        ask([{ operator: 'count', alias: 'requests' }]),
        sumOf ? ask([{ operator: 'sum', alias: 'sum', key: sumOf, keyType: 'number' }]) : Promise.resolve(undefined),
      ]);
      // Matched by alias; an answer naming none is read by position.
      const calc = calcs.find((c) => c.alias === 'requests') ?? calcs[0] ?? {};
      const sumCalc = sumCalcs ? (sumCalcs.find((c) => c.alias === 'sum') ?? sumCalcs[0]) : undefined;
      const pointKey = (bucket: number, groups: Map<string, unknown>) =>
        JSON.stringify([bucket, [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]);
      // Summed per (bucket, group): one bucket's lines can arrive as several points.
      const sums = new Map<string, number>();
      for (const point of sumCalc?.series ?? []) {
        const at = point.time ? Date.parse(point.time) : NaN;
        if (!Number.isFinite(at)) continue;
        const bucket = Math.floor(at / q.grainMs) * q.grainMs;
        for (const d of point.data ?? []) {
          if (typeof d.value !== 'number' || !Number.isFinite(d.value)) continue;
          const key = pointKey(bucket, new Map((d.groups ?? []).map((g) => [g.key ?? '', g.value])));
          sums.set(key, (sums.get(key) ?? 0) + d.value);
        }
      }
      const rows: GroupedRow[] = [];
      const groupsSeen = new Set<string>();
      let estimated = false;
      for (const point of calc.series ?? []) {
        const at = point.time ? Date.parse(point.time) : NaN;
        if (!Number.isFinite(at)) continue;
        // Floored to the grain: the backend cuts its buckets from the span's start, which
        // is aligned, so this only absorbs a stray millisecond.
        const bucket = Math.floor(at / q.grainMs) * q.grainMs;
        for (const d of point.data ?? []) {
          const count = countOf(d);
          if (count === 0) continue;
          estimated ||= sampled(d);
          const groups = new Map((d.groups ?? []).map((g) => [g.key ?? '', g.value]));
          groupsSeen.add(JSON.stringify([...groups.entries()]));
          // The bucket's sum goes on the first row of its group only: its other points carry reads, not bytes again.
          const key = pointKey(bucket, groups);
          rows.push({ bucket, groups, count, sum: sums.get(key) ?? 0 });
          sums.delete(key);
        }
      }
      return { rows, estimated, full: groupsSeen.size >= GROUP_PAGE };
    };
    const span = async (
      from: number,
      to: number,
      depth: number,
    ): Promise<{ rows: GroupedRow[]; estimated: boolean; complete: boolean }> => {
      const first = await once(from, to);
      if (!first.full) return { rows: first.rows, estimated: first.estimated, complete: true };
      const grains = Math.round((to - from) / q.grainMs);
      if (grains > 1 && depth < SPLIT_DEPTH_CAP) {
        const mid = from + Math.floor(grains / 2) * q.grainMs;
        const [a, b] = await Promise.all([span(from, mid, depth + 1), span(mid, to, depth + 1)]);
        return { rows: [...a.rows, ...b.rows], estimated: a.estimated || b.estimated, complete: a.complete && b.complete };
      }
      // One grain and still full: page it, and say the answer cannot be trusted as whole.
      const rows = [...first.rows];
      let estimated = first.estimated;
      for (let page = 1; page < GROUP_PAGE_CAP; page++) {
        const next = await once(from, to, page * GROUP_PAGE);
        rows.push(...next.rows);
        estimated ||= next.estimated;
        if (!next.full) break;
      }
      return { rows, estimated, complete: false };
    };
    return span(q.from, q.to, 0);
  }

  return {
    absoluteTenantWindows: true,
    /**
     * RFC wire-signing §8, follow-on 7: every entry's `wire` lines over a window, counted by script,
     * version, outcome, refusal reason and legacy credential, for the cutover criterion the flip's gate reads.
     * The one read that opts in to the line by name; every other reader leaves it out. One bucket for
     * the whole window, so each group is one point; `complete` is false when the answer was full.
     */
    async wireCounts({ since, until }) {
      let estimated = false;
      const grouped = async (keys: readonly string[]) => {
        const calc = await queryCalculation(
          [{ key: 'substrat', operation: 'eq', type: 'string', value: 'wire' }],
          { from: Date.parse(since), to: Date.parse(until) },
          { groupBys: keys.map((value) => ({ type: 'string', value })), granularity: 1, chartType: 'timeseries', limit: GROUP_PAGE },
        );
        const byGroup = new Map<string, WireCountRow>();
        let points = 0;
        for (const point of calc.series ?? []) {
          for (const d of point.data ?? []) {
            points += 1;
            const n = countOf(d);
            if (n === 0) continue;
            estimated ||= sampled(d);
            const groups = new Map((d.groups ?? []).map((g) => [g.key ?? '', g.value]));
            const text = (key: string) => {
              const v = groups.get(key);
              return typeof v === 'string' && v !== '' ? v : null;
            };
            const row = { deploymentRef: text('$metadata.service'), versionId: text('versionId'), outcome: text('outcome'), reason: text('reason'), fault: null, legacy: text('legacy'), kind: text('kind') };
            const key = JSON.stringify(row);
            byGroup.set(key, { ...row, count: (byGroup.get(key)?.count ?? 0) + n });
          }
        }
        return { rows: [...byGroup.values()], complete: points < GROUP_PAGE };
      };
      const [all, withReason] = await Promise.all([grouped(WIRE_COUNT_GROUPS), grouped(WIRE_REASON_GROUPS)]);
      // The lines with a reason, as the second query counted them; the rest of each group
      // without it carries none. A backend that answered a null reason as its own group is read the same way.
      const rows: WireCountRow[] = [];
      const reasoned = new Map<string, number>();
      const lessReason = (r: WireCountRow) => JSON.stringify([r.deploymentRef, r.versionId, r.outcome, r.legacy, r.kind ?? null]);
      for (const r of withReason.rows) {
        if (r.reason === null) continue;
        rows.push(r);
        reasoned.set(lessReason(r), (reasoned.get(lessReason(r)) ?? 0) + r.count);
      }
      for (const r of all.rows) {
        const rest = r.count - (reasoned.get(lessReason(r)) ?? 0);
        if (rest > 0) rows.push({ ...r, count: rest });
      }
      return { since, until, rows, sampled: estimated, complete: all.complete && withReason.complete };
    },
    /**
     * RFC wire-signing §8: the `wire` lines whose outcome is a fault, by script, version, state, kind and
     * legacy credential, per time bucket. ONE query, never split or paged: an answer from a sample or a
     * full page is marked, and the caller asks for a shorter window.
     */
    async wireFaults({ since, until, buckets }) {
      const calc = await queryCalculation(
        [
          { key: 'substrat', operation: 'eq', type: 'string', value: 'wire' },
          { key: 'outcome', operation: 'eq', type: 'string', value: 'fault' },
        ],
        { from: Date.parse(since), to: Date.parse(until) },
        { groupBys: WIRE_FAULT_GROUPS.map((value) => ({ type: 'string', value })), granularity: buckets, chartType: 'timeseries', limit: GROUP_PAGE },
      );
      const points: WireFaultPoint[] = [];
      // The store's `limit` is a number of groups, however many buckets each is in.
      const answered = new Set<string>();
      let estimated = (calc.abrLevel ?? 1) > 1;
      for (const { time, data } of calc.series ?? []) {
        const ms = time ? Date.parse(time) : NaN;
        const at = Number.isFinite(ms) ? new Date(ms).toISOString() : null;
        for (const d of data ?? []) {
          answered.add(JSON.stringify(d.groups));
          const count = countOf(d);
          if (count === 0) continue;
          estimated ||= sampled(d);
          const groups = new Map((d.groups ?? []).map((g) => [g.key ?? '', g.value]));
          const text = (key: (typeof WIRE_FAULT_GROUPS)[number]) => {
            const v = groups.get(key);
            return typeof v === 'string' && v !== '' ? v : null;
          };
          points.push({ at, deploymentRef: text('$metadata.service'), versionId: text('versionId'), state: text('state'), fault: text('fault'), legacy: text('legacy'), count });
        }
      }
      return { points, sampled: estimated, complete: answered.size < GROUP_PAGE };
    },
    /**
     * K-58, #3373: for the scripts named, the `wire` lines each one's entry wrote (by the script that
     * wrote them) and the requests the router dispatched to each (its `request` lines, from the
     * router's own scripts only, by the `deploymentRef` they name), over the window. Lines a router
     * wrote before it named the deployment, or for a route with no `deploymentRef`, are not counted.
     */
    async wireDeploymentCounts({ since, until, deploymentRefs }) {
      if (deploymentRefs.length === 0) return { since, until, rows: [], sampled: false, complete: true };
      const timeframe = { from: Date.parse(since), to: Date.parse(until) };
      const anyOf = (key: string, values: readonly string[]): TelemetryFilter => {
        const leaves = values.map((value): TelemetryFilter => ({ key, operation: 'eq', type: 'string', value }));
        return leaves.length === 1 ? leaves[0]! : { kind: 'group', filterCombination: 'or', filters: leaves };
      };
      const grouped = async (filters: TelemetryFilter[], by: string) => {
        const calc = await queryCalculation(filters, timeframe, { groupBys: [{ type: 'string', value: by }], granularity: 1, chartType: 'timeseries', limit: GROUP_PAGE });
        const counts = new Map<string, number>();
        let estimated = false;
        for (const point of calc.series ?? []) {
          for (const d of point.data ?? []) {
            const n = countOf(d);
            if (n === 0) continue;
            estimated ||= sampled(d);
            const ref = (d.groups ?? []).find((g) => g.key === by)?.value ?? d.groups?.[0]?.value;
            if (typeof ref !== 'string' || ref === '') continue;
            counts.set(ref, (counts.get(ref) ?? 0) + n);
          }
        }
        return { counts, estimated, complete: counts.size < GROUP_PAGE };
      };
      const [judged, routed] = await Promise.all([
        grouped([{ key: 'substrat', operation: 'eq', type: 'string', value: 'wire' }, anyOf('$metadata.service', deploymentRefs)], '$metadata.service'),
        grouped(
          [{ key: 'router', operation: 'eq', type: 'string', value: 'request' }, anyOf('$metadata.service', ROUTER_SCRIPT_NAMES), anyOf('deploymentRef', deploymentRefs)],
          'deploymentRef',
        ),
      ]);
      return {
        since,
        until,
        rows: deploymentRefs.map((deploymentRef) => ({ deploymentRef, routed: routed.counts.get(deploymentRef) ?? 0, judged: judged.counts.get(deploymentRef) ?? 0 })),
        sampled: judged.estimated || routed.estimated,
        complete: judged.complete && routed.complete,
      };
    },
    /**
     * K-58 step 7 (W3): the control plane's `up-call` lines admitted on the shared credential from a
     * public origin, over the window. Per script named and path (a `deploymentRef` the line names), and
     * the fleet's lines naming none: a group-by drops a line whose field is null, so those are the
     * fleet's total less what the fleet's per-script groups hold, never a group of their own. The groups
     * are read before the total, so a line that arrives in between never hides one that names no script.
     */
    async wireUpCallCounts({ since, until, deploymentRefs }) {
      const timeframe = { from: Date.parse(since), to: Date.parse(until) };
      const anyOf = (key: string, values: readonly string[]): TelemetryFilter => {
        const leaves = values.map((value): TelemetryFilter => ({ key, operation: 'eq', type: 'string', value }));
        return leaves.length === 1 ? leaves[0]! : { kind: 'group', filterCombination: 'or', filters: leaves };
      };
      const fromAnApp: TelemetryFilter[] = [
        { key: 'substrat', operation: 'eq', type: 'string', value: 'up-call' },
        { key: 'origin', operation: 'eq', type: 'string', value: 'public' },
        anyOf('$metadata.service', controlPlanes),
      ];
      // What can name no script: a call on a value of the script's own names its holder.
      const mayNameNone: TelemetryFilter[] = [...fromAnApp, anyOf('admitted', ['credential', 'proof'])];
      const onAny: TelemetryFilter[] = [...fromAnApp, anyOf('admitted', ['credential', 'per-deployment', 'proof'])];
      let estimated = false;
      const grouped = async (filters: TelemetryFilter[], by: readonly string[]) => {
        const calc = await queryCalculation(filters, timeframe, { groupBys: by.map((value) => ({ type: 'string', value })), granularity: 1, chartType: 'timeseries', limit: GROUP_PAGE });
        const rows: { groups: Map<string, unknown>; count: number }[] = [];
        let points = 0;
        for (const point of calc.series ?? []) {
          for (const d of point.data ?? []) {
            points += 1;
            const n = countOf(d);
            if (n === 0) continue;
            estimated ||= sampled(d);
            rows.push({ groups: new Map((d.groups ?? []).map((g) => [g.key ?? '', g.value])), count: n });
          }
        }
        return { rows, complete: points < GROUP_PAGE };
      };
      const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
      const attributed = await grouped(mayNameNone, ['deploymentRef', 'admitted']);
      const [page, total] = await Promise.all([
        deploymentRefs.length > 0 ? grouped([...onAny, anyOf('deploymentRef', deploymentRefs)], ['deploymentRef', 'path', 'admitted']) : Promise.resolve({ rows: [], complete: true }),
        grouped(mayNameNone, ['admitted']),
      ]);
      const rows: WireUpCallCountRow[] = [];
      for (const r of page.rows) {
        const deploymentRef = text(r.groups.get('deploymentRef'));
        const path = text(r.groups.get('path'));
        const admitted = text(r.groups.get('admitted'));
        if (deploymentRef && path) rows.push({ deploymentRef, path, count: r.count, ...(admitted === 'per-deployment' ? { ownValue: true as const } : admitted === 'proof' ? { proof: true as const } : {}) });
      }
      const sum = (g: { rows: { groups: Map<string, unknown>; count: number }[] }, keep: (groups: Map<string, unknown>) => boolean) =>
        g.rows.reduce((n, r) => (keep(r.groups) ? n + r.count : n), 0);
      // A backend that answered a null `deploymentRef` as its own group is read the same way.
      const namingNone = (admitted: string) =>
        Math.max(0, sum(total, (g) => text(g.get('admitted')) === admitted) - sum(attributed, (g) => text(g.get('admitted')) === admitted && text(g.get('deploymentRef')) !== null));
      return { since, until, rows, unattributed: namingNone('credential'), unattributedOnProof: namingNone('proof'), sampled: estimated, complete: page.complete && total.complete && attributed.complete };
    },
    /**
     * The control plane's `up-call` lines with no proven caller, over the window, by path and by the app
     * and script serving the named scope, every origin included: each is a call `RELAY_REQUIRE_CALLER`
     * would refuse on a route it named. A group-by drops a line whose field is null, so what the per-app
     * groups do not hold of a path's total is that path's row with no app. The per-app groups are read
     * before the totals, so a line that arrives in between never hides one that names no app.
     */
    async relayUnprovenCounts({ since, until }) {
      const timeframe = { from: Date.parse(since), to: Date.parse(until) };
      const services = controlPlanes.map((value): TelemetryFilter => ({ key: '$metadata.service', operation: 'eq', type: 'string', value }));
      const unproven: TelemetryFilter[] = [
        { key: 'substrat', operation: 'eq', type: 'string', value: 'up-call' },
        { key: 'proven', operation: 'eq', type: 'boolean', value: false },
        services.length === 1 ? services[0]! : { kind: 'group', filterCombination: 'or', filters: services },
      ];
      let estimated = false;
      const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
      const grouped = async (by: readonly string[]) => {
        const calc = await queryCalculation(unproven, timeframe, { groupBys: by.map((value) => ({ type: 'string', value })), granularity: 1, chartType: 'timeseries', limit: GROUP_PAGE });
        const counts = new Map<string, { path: string; vertical: string | null; deploymentRef: string | null; count: number }>();
        let points = 0;
        for (const point of calc.series ?? []) {
          for (const d of point.data ?? []) {
            points += 1;
            const n = countOf(d);
            if (n === 0) continue;
            estimated ||= sampled(d);
            const groups = new Map((d.groups ?? []).map((g) => [g.key ?? '', g.value]));
            const path = text(groups.get('path'));
            const vertical = by.includes('vertical') ? text(groups.get('vertical')) : null;
            const deploymentRef = by.includes('deploymentRef') ? text(groups.get('deploymentRef')) : null;
            // A backend that answers a null field as its own group: such a row is the path's total's to hold.
            if (!path || (by.includes('vertical') && !vertical) || (by.includes('deploymentRef') && !deploymentRef)) continue;
            const key = `${path}\u0000${vertical ?? ''}\u0000${deploymentRef ?? ''}`;
            counts.set(key, { path, vertical, deploymentRef, count: (counts.get(key)?.count ?? 0) + n });
          }
        }
        return { rows: [...counts.values()], complete: points < GROUP_PAGE };
      };
      const byApp = await grouped(['path', 'vertical', 'deploymentRef']);
      const byPath = await grouped(['path']);
      const rows = [...byApp.rows];
      for (const total of byPath.rows) {
        const attributed = byApp.rows.reduce((n, r) => (r.path === total.path ? n + r.count : n), 0);
        if (total.count > attributed) rows.push({ path: total.path, vertical: null, deploymentRef: null, count: total.count - attributed });
      }
      return { since, until, rows, sampled: estimated, complete: byPath.complete && byApp.complete };
    },
    /**
     * D-90: the lines a target's door writes on a call another app made (`/internal/vertical-invoke`,
     * `principalKind: 'vertical'`), counted, never fetched. A group-by drops a line whose field is
     * null, so each count is its own filter grouped by the same keys, and what no group holds is the
     * total less what the groups hold: lines naming no calling app (a target built before the field),
     * and lines naming no target. A queued call (`peerQueued`) names its caller and is counted apart,
     * out of `calls` and `emitted`, since the switch never refuses one.
     *
     * Three queries at a time, and what is taken from a count is read before it: the whole comes last. So a
     * line that arrives between two of them can add to what no group holds, and never hides any of it.
     */
    async peerCallCounts({ since, until }) {
      const timeframe = { from: Date.parse(since), to: Date.parse(until) };
      const base: TelemetryFilter[] = [
        { key: 'substrat', operation: 'eq', type: 'string', value: 'invocation' },
        { key: 'path', operation: 'eq', type: 'string', value: '/internal/vertical-invoke' },
        { key: 'principalKind', operation: 'eq', type: 'string', value: 'vertical' },
      ];
      let estimated = false;
      let complete = true;
      const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
      /** Counts by the keys' values, joined with NUL; a row missing any key is dropped. `of`: whose lines, this environment's unless said. */
      const grouped = async (extra: TelemetryFilter[], by: readonly string[], of: TelemetryFilter[] = here ? [here.own] : []) => {
        const calc = await queryCalculation([...base, ...of, ...extra], timeframe, { groupBys: by.map((value) => ({ type: 'string', value })), granularity: 1, chartType: 'timeseries', limit: GROUP_PAGE });
        const counts = new Map<string, number>();
        let points = 0;
        estimated ||= (calc.abrLevel ?? 1) > 1;
        for (const point of calc.series ?? []) {
          for (const d of point.data ?? []) {
            points += 1;
            const n = countOf(d);
            if (n === 0) continue;
            estimated ||= sampled(d);
            const groups = new Map((d.groups ?? []).map((g) => [g.key ?? '', g.value]));
            const values = by.map((k) => text(groups.get(k)));
            if (values.some((v) => v === null)) continue;
            const key = values.join('\u0000');
            counts.set(key, (counts.get(key) ?? 0) + n);
          }
        }
        complete &&= points < GROUP_PAGE;
        return counts;
      };
      const named = ['vertical', 'operation', 'peerCaller'] as const;
      const isQueued: TelemetryFilter = { key: 'peerQueued', operation: 'eq', type: 'boolean', value: true };
      const wrote: TelemetryFilter = { key: 'eventCount', operation: 'gte', type: 'number', value: 1 };
      // A queued line the control plane delivers names no target (a platform call carries none), so
      // queued calls are counted by operation and caller, and kept out of `untargeted`.
      const [queuedByCaller, query, emittedQueued] = await Promise.all([
        grouped([isQueued], ['operation', 'peerCaller']),
        grouped([{ key: 'peerQuery', operation: 'eq', type: 'boolean', value: true }], named),
        grouped([wrote, isQueued], named),
      ]);
      const [queued, emitted, naming] = await Promise.all([
        grouped([isQueued], named),
        grouped([wrote], named),
        here ? grouped([], [LINE_NAMESPACE], []) : undefined,
      ]);
      const [calls, notQuery, workers] = await Promise.all([
        grouped([], named),
        grouped([{ key: 'peerQuery', operation: 'eq', type: 'boolean', value: false }], named),
        here ? grouped([], ['$metadata.service'], [here.workers]) : undefined,
      ]);
      const targeted = await grouped([], ['vertical', 'operation']);
      const [total, everyLine] = await Promise.all([
        grouped([], ['principalKind']),
        here ? grouped([], ['principalKind'], []) : undefined,
      ]);
      const rows: PeerCallCountRow[] = [];
      const namedByTarget = new Map<string, number>();
      for (const [key, n] of calls) {
        const [target, operation, caller] = key.split('\u0000') as [string, string, string];
        const pair = `${target}\u0000${operation}`;
        namedByTarget.set(pair, (namedByTarget.get(pair) ?? 0) + n);
        const sync = n - (queued.get(key) ?? 0);
        if (sync <= 0) continue;
        rows.push({
          target,
          operation,
          caller,
          calls: sync,
          query: query.get(key) ?? 0,
          notQuery: notQuery.get(key) ?? 0,
          emitted: Math.max(0, (emitted.get(key) ?? 0) - (emittedQueued.get(key) ?? 0)),
        });
      }
      const queuedRows: PeerCallQueuedRow[] = [...queuedByCaller].map(([key, n]) => {
        const [operation, caller] = key.split('\u0000') as [string, string];
        return { operation, caller, calls: n };
      });
      const unnamed: PeerCallUnnamedRow[] = [];
      let targetedSum = 0;
      for (const [key, n] of targeted) {
        targetedSum += n;
        const rest = n - (namedByTarget.get(key) ?? 0);
        const [target, operation] = key.split('\u0000') as [string, string];
        if (rest > 0) unnamed.push({ target, operation, calls: rest });
      }
      const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
      // Synchronous lines only: every line, less the queued ones, less the targeted synchronous ones.
      const untargeted = sum(total) - sum(queuedByCaller) - (targetedSum - sum(queued));
      let unplaced = 0;
      if (here && naming && workers && everyLine) {
        // Lines that name no namespace and are no platform worker's are in none of the counts above.
        unplaced = sum(everyLine) - sum(naming) - sum(workers);
        // Fewer lines read as this environment's than it is known to have written: the rows above miss some.
        const known = (of: Map<string, number>, names: readonly string[]) => names.reduce((n, name) => n + (of.get(name) ?? 0), 0);
        if (sum(total) < known(naming, here.namespaces) + known(workers, here.names)) complete = false;
      }
      return { since, until, rows, queued: queuedRows, unnamed, untargeted: Math.max(0, untargeted), unplaced: Math.max(0, unplaced), sampled: estimated, complete };
    },
    /**
     * The fixed list of counts of `log-counts-read.ts`, each its own grouped query, counted and never
     * fetched. Which line each counts is written here and nowhere a caller can reach. Each count is
     * read on its own: one the log store refuses is `{ ok: false }` with the store's cause, and the
     * others are still answered. Three queries at a time, and what is taken from a count is read before it,
     * as in `peerCallCounts`.
     */
    async logCounts({ since, until }) {
      const timeframe = { from: Date.parse(since), to: Date.parse(until) };
      const eq = (key: string, value: string | number | boolean): TelemetryFilter => ({ key, operation: 'eq', type: typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'string', value });
      const line = (kind: string, ...more: TelemetryFilter[]): TelemetryFilter[] => [eq('substrat', kind), ...more];
      const controlPlane: TelemetryFilter = {
        kind: 'group',
        filterCombination: 'or',
        filters: controlPlanes.map((name) => eq('$metadata.service', name)),
      };
      const label = (v: unknown) => (typeof v === 'string' && v !== '' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : null);
      /**
       * The lines matching `filters` grouped by the fields named (label <- field). A group-by drops a line
       * whose field is null, so a count is of the lines naming every field it groups by. `fold` names a
       * field to add up and leave out of the answer (a team's id is never part of one); the answer is then
       * refused when the store's page of groups was full, since a sum over a cut-off page would be low.
       */
      const count = async (filters: TelemetryFilter[], by: Record<string, string>, fold?: string): Promise<LogCountRead> => {
        try {
          const fields = Object.values(by);
          const calc = await queryCalculation(filters, timeframe, {
            groupBys: [...fields, ...(fold ? [fold] : [])].map((value) => ({ type: 'string', value })),
            granularity: 1,
            chartType: 'timeseries',
            limit: GROUP_PAGE,
          });
          const rows = new Map<string, LogCountRow>();
          let points = 0;
          let estimated = (calc.abrLevel ?? 1) > 1;
          for (const point of calc.series ?? []) {
            for (const d of point.data ?? []) {
              points += 1;
              const n = countOf(d);
              if (n === 0) continue;
              estimated ||= sampled(d);
              const groups = new Map((d.groups ?? []).map((g) => [g.key ?? '', g.value]));
              const labels: Record<string, string> = {};
              let whole = true;
              for (const [as, field] of Object.entries(by)) {
                const v = label(groups.get(field));
                if (v === null) whole = false;
                else labels[as] = v;
              }
              if (!whole || (fold && label(groups.get(fold)) === null)) continue;
              const key = JSON.stringify(labels);
              rows.set(key, { labels, count: (rows.get(key)?.count ?? 0) + n });
            }
          }
          const complete = points < GROUP_PAGE;
          if (fold && !complete) {
            return { ok: false, failure: { cause: 'error', status: null, detail: 'more groups than the log store answers in one page, so a sum over them would be low' } };
          }
          return { ok: true, rows: [...rows.values()], sampled: estimated, complete };
        } catch (err) {
          return { ok: false, failure: peerCallFailureOf(err) };
        }
      };
      const own = here ? [here.own] : [];
      const logLine = (template: string) => line('log', eq('template', template), ...own);
      const byScript = { script: '$metadata.service' };
      const buildBy = { build: 'build', asked: 'asked', client: 'client' };
      /** The lines the apps' own counts below read, in every environment. */
      const appLines: TelemetryFilter = {
        kind: 'group',
        filterCombination: 'or',
        filters: [
          ...[READ_SIGNALS_PASS_TEMPLATE, READ_SIGNALS_MISSED_TEMPLATE, READ_SIGNALS_DEFECT_TEMPLATE].map((t) => line('log', eq('template', t))),
          line('invocation', eq('path', LIVE_REQUEST_PATH)),
        ].map((filters) => ({ kind: 'group', filterCombination: 'and', filters })),
      };
      const byKind = { kind: 'substrat' };
      const [buildTeam, naming, workers] = await Promise.all([
        count(line('deploy-build', controlPlane), buildBy, 'tenantId'),
        here ? count([appLines], { ...byKind, namespace: LINE_NAMESPACE }) : undefined,
        here ? count([appLines, here.workers], { ...byKind, ...byScript }) : undefined,
      ]);
      const [pass, missed, defect] = await Promise.all([
        count(logLine(READ_SIGNALS_PASS_TEMPLATE), byScript),
        count(logLine(READ_SIGNALS_MISSED_TEMPLATE), byScript),
        count(logLine(READ_SIGNALS_DEFECT_TEMPLATE), byScript),
      ]);
      const [live, build, upCall] = await Promise.all([
        count(line('invocation', eq('path', LIVE_REQUEST_PATH), ...own), byScript),
        count(line('deploy-build', controlPlane), buildBy),
        count(line('up-call', controlPlane), { family: 'family', admitted: 'admitted' }),
      ]);
      const [upCallAll, everyLine] = await Promise.all([
        count(line('up-call', controlPlane), { admitted: 'admitted' }),
        here ? count([appLines], byKind) : undefined,
      ]);
      const unplaced: LogCountRead =
        naming && workers && everyLine ? lessCounts(everyLine, naming, workers) : { ok: true, rows: [], sampled: false, complete: true };
      const sum = (one: LogCountRead, keep: (labels: Readonly<Record<string, string>>) => boolean = () => true) =>
        one.ok ? one.rows.reduce((n, r) => (keep(r.labels) ? n + r.count : n), 0) : 0;
      /**
       * The app counts of one kind of line. They are whole only when no line of the kind was left out for
       * naming no namespace, and when together they hold at least as many lines as this environment is known
       * to have written: a line that names no script is in none of them.
       */
      const whole = (kind: string, counts: readonly LogCountRead[]): LogCountRead[] => {
        const isWhole =
          !here ||
          (unplaced.ok && unplaced.complete && sum(unplaced, (l) => l['kind'] === kind) === 0 && counts.every((one) => one.ok) &&
            counts.reduce((n, one) => n + sum(one), 0) >=
              sum(naming!, (l) => l['kind'] === kind && here.namespaces.includes(l['namespace']!)) +
                sum(workers!, (l) => l['kind'] === kind && here.names.includes(l['script']!)));
        return counts.map((one) => (one.ok ? { ...one, complete: one.complete && isWhole } : one));
      };
      const [readSignalsPass, readSignalsMissed, readSignalsDefect] = whole('log', [pass, missed, defect]);
      const [liveRequests] = whole('invocation', [live]);
      return withDerivedCounts({
        readSignalsPass: readSignalsPass!,
        readSignalsMissed: readSignalsMissed!,
        readSignalsDefect: readSignalsDefect!,
        liveRequests: liveRequests!,
        unplaced,
        deployBuild: build,
        deployBuildWithTeam: buildTeam,
        upCall,
        upCallAll,
      }) satisfies LogCountsPart;
    },
    async serviceMetrics({ hours }) {
      const to = new Date();
      const from = new Date(to.getTime() - hours * 3_600_000);
      const res = await authed(GRAPHQL_URL, {
        query: METRICS_QUERY,
        variables: {
          accountTag: opts.accountId,
          datetimeGeq: from.toISOString(),
          datetimeLeq: to.toISOString(),
        },
      });
      const json = (await res.json()) as {
        data?: {
          viewer?: {
            accounts?: Array<{
              workersInvocationsAdaptive?: Array<{
                sum?: { requests?: number; errors?: number; subrequests?: number };
                quantiles?: { cpuTimeP50?: number; cpuTimeP99?: number };
                dimensions?: { scriptName?: string; dispatchNamespaceName?: string };
              }>;
            }>;
          };
        };
        errors?: Array<{ message?: string }>;
      };
      if (!res.ok || json.errors?.length) {
        const message = json.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`;
        throw new Error(`Cloudflare analytics query failed: ${message}`);
      }
      const groups = json.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? [];
      return groups
        .map((g) => ({
          service: g.dimensions?.scriptName ?? '(unknown)',
          namespace: g.dimensions?.dispatchNamespaceName || null,
          requests: g.sum?.requests ?? 0,
          errors: g.sum?.errors ?? 0,
          subrequests: g.sum?.subrequests ?? 0,
          cpuTimeP50: g.quantiles?.cpuTimeP50 ?? 0,
          cpuTimeP99: g.quantiles?.cpuTimeP99 ?? 0,
        }))
        .sort((a, b) => b.requests - a.requests);
    },

    async serviceMetricsSeries({ hours, services }) {
      // Fixed-width buckets, chosen so a window is legible rather than dense: a
      // few hours wants quarter-hours, a day or three wants hours.
      const bucketMinutes = hours <= 6 ? 15 : 60;
      const dimension = bucketMinutes === 15 ? 'datetimeFifteenMinutes' : 'datetimeHour';
      const to = new Date();
      const from = new Date(to.getTime() - hours * 3_600_000);

      // A script answers at most one row per bucket in the window, so the window's
      // bucket count is the per-script row ceiling — which turns the page limit into
      // a batch size. `null` is "every script": the GraphQL filter omits an unset
      // list, and the fleet view legitimately wants all of them, which is also the
      // one case that cannot be batched and so leans on the saturation check below.
      const bucketsInWindow = Math.ceil((hours * 60) / bucketMinutes) + 1;
      // STRICTLY under the ceiling, not up to it: at `SERIES_ROW_LIMIT / buckets` a batch
      // whose every script filled every bucket returns exactly the limit, which the
      // saturation check below cannot tell from a truncated page — so a complete series
      // would be refused as unavailable. One row of headroom removes the ambiguity.
      const perBatch = Math.max(1, Math.floor((SERIES_ROW_LIMIT - 1) / bucketsInWindow));
      const wanted = services && services.length > 0 ? services : null;
      const batches: Array<string[] | null> = [];
      if (wanted === null) batches.push(null);
      else for (let i = 0; i < wanted.length; i += perBatch) batches.push(wanted.slice(i, i + perBatch));

      const pages = await Promise.all(
        batches.map(async (scripts) => {
          const res = await authed(GRAPHQL_URL, {
            query: seriesQuery(dimension),
            variables: {
              accountTag: opts.accountId,
              datetimeGeq: from.toISOString(),
              datetimeLeq: to.toISOString(),
              scripts,
            },
          });
          const json = (await res.json()) as {
            data?: {
              viewer?: {
                accounts?: Array<{
                  workersInvocationsAdaptive?: Array<{
                    sum?: { requests?: number; errors?: number };
                    dimensions?: Record<string, string | undefined>;
                  }>;
                }>;
              };
            };
            errors?: Array<{ message?: string }>;
          };
          if (!res.ok || json.errors?.length) {
            const message = json.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`;
            throw new Error(`Cloudflare analytics series query failed: ${message}`);
          }
          const rows = json.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? [];
          // At the ceiling the answer is a PREFIX, and the newest buckets are the ones
          // missing — a silent truncation the caller would zero-fill into an outage.
          // Refusing hands it `available: false`, which is the honest answer.
          if (rows.length >= SERIES_ROW_LIMIT) {
            throw new Error(
              `Cloudflare analytics series query saturated at ${SERIES_ROW_LIMIT} rows: the answer would be a partial prefix, not a series`,
            );
          }
          return rows;
        }),
      );

      const groups = pages.flat();
      return groups.flatMap((g) => {
        const start = g.dimensions?.[dimension];
        // A row with no bucket instant cannot be placed on an axis — dropping it
        // beats plotting it at an invented time.
        if (start === undefined) return [];
        return [
          {
            service: g.dimensions?.scriptName ?? '(unknown)',
            namespace: g.dimensions?.dispatchNamespaceName || null,
            // Cloudflare answers these without a zone designator; the axis is UTC.
            start: start.endsWith('Z') ? start : `${start}Z`,
            bucketMinutes,
            requests: g.sum?.requests ?? 0,
            errors: g.sum?.errors ?? 0,
          },
        ];
      });
    },

    async recentLogs({ services, level, search, hours, limit }) {
      // One query per service, merged newest-first: the telemetry API's filters are
      // single-valued equality, and an OR across script names is not a filter this
      // API offers. The queries are independent, so they run concurrently and the
      // merge (not the backend) enforces the overall `limit`.
      return queryEvents(services && services.length > 1 ? services : [services?.[0]], level, search, hours, limit);
    },

    // Present only when the caller named the router's dataset: with no dataset there is
    // no honest answer, and the route's 501 says so. See `routerDataset`. The bucketed
    // twin rides the same switch — it reads the same dataset, so it is exactly as
    // available as the aggregate and never more.
    ...(opts.routerDataset
      ? {
          tenantMetrics: (input: Parameters<NonNullable<ObservabilityReader['tenantMetrics']>>[0]) =>
            queryTenantMetrics(opts.routerDataset!, input),
          tenantMetricsSeries: (input: Parameters<NonNullable<ObservabilityReader['tenantMetricsSeries']>>[0]) =>
            queryTenantMetricsSeries(opts.routerDataset!, input),
        }
      : {}),

    // #1691: the same switch for the connector-call dataset — present only when named.
    ...(opts.connectorCallsDataset
      ? {
          connectorCallsSeries: (
            input: Parameters<NonNullable<ObservabilityReader['connectorCallsSeries']>>[0],
          ) => queryConnectorCallsSeries(opts.connectorCallsDataset!, input),
        }
      : {}),

    // D-86: the same switch for the egress dataset — present only when named.
    ...(opts.egressDataset
      ? {
          // The worker's reads from the egress meter; a container's, when the route names the
          // tenant's apps, from its pass box's `egress` lines through the cached cube (#1877), never
          // a view-time aggregate over the raw lines.
          publicReads: async (input: Parameters<NonNullable<ObservabilityReader['publicReads']>>[0]) => {
            if (!input.apps?.length) return queryPublicReads(opts.egressDataset!, input);
            // One window, resolved once, for the meter's read, every backfill and the container's, so
            // a line near the edge is in all of them or in none.
            const now = Date.now();
            const window =
              input.since === undefined && input.until === undefined
                ? { from: now - Math.max(1, Math.floor(input.hours)) * 3_600_000, to: now }
                : (({ since, until }) => ({ from: Date.parse(since), to: Date.parse(until) }))(resolveObservabilityWindow(input, now));
            const worker = await queryPublicReads(opts.egressDataset!, input, undefined, window);
            const container = await containerPublicReads(logs, { tenantId: input.tenantId, apps: input.apps, ...window }, telemetry);
            // The worker's answer is its own busiest pairs. When that list is full, a pair below it
            // may still rank once its container reads are added, so every container pair the list
            // lacks is read from the meter too, before the combined ranking; otherwise it would
            // carry its container counts alone.
            const key = (r: { app: string; host: string }) => JSON.stringify([r.app, r.host]);
            const had = new Set(worker.map(key));
            const lacking = worker.length >= PUBLIC_READ_ROWS_MAX ? container.filter((r) => !had.has(key(r))) : [];
            const filled: PublicReadRow[] = [];
            const HOSTS_PER_READ = 50;
            const hosts = [...new Set(lacking.map((r) => r.host))];
            const wanted = new Set(lacking.map(key));
            for (let i = 0; i < hosts.length; i += HOSTS_PER_READ) {
              const part = await queryPublicReads(opts.egressDataset!, input, {
                apps: [...new Set(lacking.map((r) => r.app))],
                hosts: hosts.slice(i, i + HOSTS_PER_READ),
              }, window);
              filled.push(...part.filter((r) => wanted.has(key(r))));
            }
            return mergePublicReads([...worker, ...filled], container);
          },
        }
      : {}),

    // K-69 (#3540): the same switch for the scope-work dataset — present only when named.
    ...(opts.scopeWorkDataset
      ? {
          scopeWorkDays: (input: Parameters<NonNullable<ObservabilityReader['scopeWorkDays']>>[0]) =>
            queryScopeWorkDays(opts.scopeWorkDataset!, input),
        }
      : {}),

    async tenantLogs(input) {
      return queryTenantLogs(input);
    },

    // #3628: one trace's lines. Two reads, each with the tenant and the trace ANDed on: the apps'
    // invocation lines from the tenant's own scripts, and the router's request lines from the
    // router's scripts only — the two places a line about this tenant is believed (#1877).
    async traceLines(input) {
      const timeframe = { from: Date.parse(input.since), to: Date.parse(input.until) };
      const trace: TelemetryFilter[] = [
        { key: 'tenantId', operation: 'eq', type: 'string', value: input.tenantId },
        { key: 'traceId', operation: 'eq', type: 'string', value: input.traceId },
      ];
      const [apps, ...routers] = await Promise.all([
        queryRawPage([...trace, { key: 'substrat', operation: 'eq', type: 'string', value: 'invocation' }, ...serviceFilter(input.services)], timeframe, TRACE_LINES_LIMIT),
        ...ROUTER_SCRIPT_NAMES.map((service) =>
          queryRawPage(
            [...trace, { key: 'router', operation: 'eq', type: 'string', value: 'request' }, { key: '$metadata.service', operation: 'eq', type: 'string', value: service }],
            timeframe,
            TRACE_ROUTER_LINES_LIMIT,
          ),
        ),
      ]);
      const pages = [apps!, ...routers];
      return {
        events: pages.flatMap((p) => p.events),
        incomplete: apps!.fetched >= TRACE_LINES_LIMIT || routers.some((p) => p.fetched >= TRACE_ROUTER_LINES_LIMIT),
      };
    },

    // #3628: the broker's points for one trace — present only when the dataset is named.
    ...(opts.brokerTelemetryDataset
      ? { brokerTrace: (input: { tenantId: string; traceId: string; apps: readonly string[]; since: string; until: string }) => queryBrokerTrace(opts.brokerTelemetryDataset!, input) }
      : {}),

    async fieldCoverage(input) {
      const window = resolveObservabilityWindow(input);
      const timeframe = { from: Date.parse(window.since), to: Date.parse(window.until) };
      const reports = await queryAllFieldEvents([
        { key: 'tenantId', operation: 'eq', type: 'string', value: input.tenantId },
        { key: 'substrat', operation: 'eq', type: 'string', value: 'invocation' },
        { key: 'vertical', operation: 'eq', type: 'string', value: input.vertical },
        { key: FIELD_COVERAGE_ID_FIELD, operation: 'regex', type: 'string', value: '^[0-9A-HJKMNP-TV-Z]{26}$' },
        ...serviceFilter(input.services),
        ...(input.versionId ? [{ key: 'versionId', operation: 'eq', type: 'string', value: input.versionId } satisfies TelemetryFilter] : []),
      ], timeframe);
      const router = (await Promise.all(ROUTER_SCRIPT_NAMES.map((service) => queryAllFieldEvents([
        { key: 'tenantId', operation: 'eq', type: 'string', value: input.tenantId },
        { key: 'router', operation: 'eq', type: 'string', value: 'request' },
        { key: 'vertical', operation: 'eq', type: 'string', value: input.vertical },
        { key: 'scopeId', operation: 'eq', type: 'string', value: input.scopeId },
        { key: FIELD_COVERAGE_ID_FIELD, operation: 'regex', type: 'string', value: '^[0-9A-HJKMNP-TV-Z]{26}$' },
        { key: '$metadata.service', operation: 'eq', type: 'string', value: service },
      ], timeframe)))).flat();
      return readFieldCoverage(reports, router, input, window);
    },

    // #1746/#1877: the request histogram, facet counts and log patterns — computed once,
    // from cubes, by `aggregateReads` over the (cached) telemetry source.
    ...aggregateReads(source),

    // #1746: the requests themselves. The stamped lines alone — no correlation walk,
    // because a request's own line is the whole record and the Requests view has no use
    // for its siblings until a row is opened (which `tenantLogs` with the invocation id
    // already answers).
    async tenantRequests(input) {
      const search = input.search === undefined ? undefined : requestSearchOf(input.search);
      const events = await queryRaw(requestFilters(input), { from: input.from, to: input.to }, input.limit);
      return events
        // #1901: the query narrowed on kind already; this holds the answer to the same
        // reading (a missing `kind` is a request) whatever the backend did with the filter.
        // #2762: and on entity — a type is a whole member of the set, never a substring.
        .filter((e) => facetsMatch(e, input))
        .sort((a, b) => rawTime(b) - rawTime(a))
        .map(requestRecordOf)
        // #2762: likewise for `search` — the answer is the rule `requestSearchOf` states.
        .filter((r) => search === undefined || requestMatchesSearch(r, search))
        .slice(0, input.limit);
    },

    async observedEgress({ services, hours, limit }) {
      // One query per service, like recentLogs and for the same reason: the telemetry
      // API's filters are single-valued equality, and an OR across script names is not
      // a filter it offers.
      const pages = await Promise.all(services.map((s) => querySpans(s, hours, limit)));
      // #3358: a service with no fetch span either reached nothing or recorded nothing. Only a
      // second read can tell them apart, so it is asked of exactly those services, and only for
      // one span of any name.
      const unobserved = (
        await Promise.all(services.map(async (s, i) => (pages[i]!.spans.length === 0 && !(await anySpan(s, hours)) ? s : null)))
      ).filter((s): s is string => s !== null);

      // Aggregate to (service, host, origin). A vertical calling one host from both a
      // worker and a DO is TWO rows on purpose — the enforcement story differs per
      // origin (D-46 polices one and not the other), so collapsing them would hide the
      // only distinction this report exists to draw.
      const byKey = new Map<string, ObservedEgressRow>();
      let truncated = false;
      for (const page of pages) {
        if (page.truncated) truncated = true;
        for (const span of page.spans) {
          if (!span.host) continue;
          const key = `${span.service}\u0000${span.host}\u0000${span.origin}`;
          const existing = byKey.get(key);
          if (existing) {
            existing.calls += 1;
            if ((span.timestamp ?? 0) > (existing.lastSeen ?? 0)) existing.lastSeen = span.timestamp;
            existing.sampleUrl ??= span.url;
          } else {
            byKey.set(key, {
              service: span.service,
              host: span.host,
              origin: span.origin,
              calls: 1,
              lastSeen: span.timestamp,
              sampleUrl: span.url,
            });
          }
        }
      }
      return {
        rows: [...byKey.values()].sort((a, b) => b.calls - a.calls || a.host.localeCompare(b.host)),
        truncated,
        // The rate is a per-script deploy-time setting the platform holds, not something
        // the query API reports back. Saying `null` (unknown coverage) is the honest
        // answer; claiming 1 would assert every call was seen.
        samplingRate: null,
        unobserved,
        hours,
      };
    },
  };

  /**
   * One Analytics Engine SQL read — the tenant grain (§4.2).
   *
   * ## Why this is a different API from everything else in this file
   *
   * Cloudflare records invocations per SCRIPT, and a script serves every tenant that
   * installed the vertical, so no amount of filtering on the GraphQL dataset can produce
   * a per-tenant number. The tenant dimension exists only because the router writes it:
   * one datapoint per dispatched request into the router's dataset (`substrat_router` in
   * production, `substrat_router_test` on TEST — hence `routerDataset`, named by the
   * caller), `index1` = the tenant. That dataset is read with SQL, not GraphQL — hence a
   * third endpoint.
   *
   * ## Counts are sampling-weighted, and `count()` would be a silent lie
   *
   * Analytics Engine head-samples under load and reports the weight of each surviving
   * row in `_sample_interval`. A row that stood for 40 requests arrives once with
   * `_sample_interval = 40`. So `sum(_sample_interval)` is the request count and
   * `count()` is the number of rows that survived sampling — which at low volume are
   * equal, and at exactly the volume anyone cares about are not. The failure is silent
   * and in the flattering direction: a busy tenant reads quiet.
   *
   * The same reasoning governs the quantiles: `quantileWeighted(q)(value, weight)`, not
   * `quantile(q)(value)`, or the surviving rows are each counted once regardless of how
   * many requests they stand for.
   *
   * ## A conditional sum of a double puts the condition on the weight
   *
   * Analytics Engine refuses an `if()` whose two branches differ in type, with a 422 for the
   * whole query. `_sample_interval` is an integer and every `doubleN` is a double, so
   * `if(c, double3 * _sample_interval, 0)` is refused and `double3 * if(c, _sample_interval, 0)`
   * is the same sum in a form it takes.
   */
  async function queryTenantMetrics(
    dataset: string,
    input: {
      tenantId: string;
      scopeId?: string;
      vertical?: string;
      grain?: 'surface' | 'scope';
      hours: number;
      since?: string;
      until?: string;
    },
  ): Promise<TenantMetricsRow[]> {
    // One row per scope is grouped HERE, not folded by the caller: the quantiles are
    // computed over the rows a group holds, and a p95 of per-surface p95s is not a p95.
    // The scope grain groups by scope ALONE — not by vertical too — because a scope can
    // be rebound to another vertical (`moveBoundScopes`), and a window spanning that
    // would answer two rows whose p95s no caller can combine. Vertical reads null there.
    const byScope = input.grain === 'scope';
    const window = resolveObservabilityWindow(input);
    // Blob/double positions are the router's published shape, `ROUTER_REQUEST_POINT`: it only
    // ever grows, never reorders, which is what lets a reader name the ordinal it wants. The
    // connector-call dataset's ordinals are published beside these, on
    // `queryConnectorCallsSeries` below (#1691) — a different dataset, never this one.
    const p = ROUTER_REQUEST_POINT;
    const where = [
      `${p.tenantId} = ${aeLiteral(input.tenantId)}`,
      `timestamp >= toDateTime(${Math.ceil(Date.parse(window.since) / 1000)})`,
      `timestamp < toDateTime(${Math.ceil(Date.parse(window.until) / 1000)})`,
    ];
    if (input.scopeId) where.push(`${p.scopeId} = ${aeLiteral(input.scopeId)}`);
    if (input.vertical) where.push(`${p.vertical} = ${aeLiteral(input.vertical)}`);

    const sql = `
      SELECT
        ${p.scopeId} AS scopeId,
        ${byScope ? "'' AS vertical" : `${p.vertical} AS vertical`},
        ${byScope ? "'' AS surface" : `${p.surface} AS surface`},
        sum(_sample_interval) AS requests,
        sum(if(${p.statusClass} = '5xx', _sample_interval, 0)) AS errors,
        sum(if(${p.statusClass} = '2xx', _sample_interval, 0)) AS class2xx,
        sum(if(${p.statusClass} = '3xx', _sample_interval, 0)) AS class3xx,
        sum(if(${p.statusClass} = '4xx', _sample_interval, 0)) AS class4xx,
        sum(${p.responseBytes} * if(${p.responseSize} = ${RESPONSE_SIZE.known}, _sample_interval, 0)) AS responseBytes,
        sum(if(${p.responseSize} = ${RESPONSE_SIZE.known}, _sample_interval, 0)) AS sizedRequests,
        sum(if(${p.responseSize} = ${RESPONSE_SIZE.unknown}, _sample_interval, 0)) AS unsizedRequests,
        quantileWeighted(0.5)(${p.durationMs}, _sample_interval) AS durationP50,
        quantileWeighted(0.95)(${p.durationMs}, _sample_interval) AS durationP95
      FROM ${aeDataset(dataset)}
      WHERE ${where.join(' AND ')}
      GROUP BY ${byScope ? 'scopeId' : 'scopeId, vertical, surface'}
      ORDER BY requests DESC
      LIMIT ${TENANT_METRICS_LIMIT}
      FORMAT JSON`;

    const rows = await analyticsEngineSql(sql);
    const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
    return rows.map((r) => ({
      scopeId: String(r['scopeId'] ?? ''),
      vertical: str(r['vertical']),
      surface: str(r['surface']),
      requests: aeNum(r['requests']),
      errors: aeNum(r['errors']),
      class2xx: aeNum(r['class2xx']),
      class3xx: aeNum(r['class3xx']),
      class4xx: aeNum(r['class4xx']),
      responseBytes: aeNum(r['responseBytes']),
      sizedRequests: aeNum(r['sizedRequests']),
      unsizedRequests: aeNum(r['unsizedRequests']),
      durationP50: aeNum(r['durationP50']),
      durationP95: aeNum(r['durationP95']),
    }));
  }

  /**
   * The tenant grain, bucketed over time (#1447) — `tenantMetrics` with a time axis.
   *
   * Same dataset, same sampling weights, same forced tenant predicate, and the same two
   * weighted quantiles as the aggregate above — per bucket here, because the chart plots
   * latency and a whole-window quantile cannot be unrolled into one — and NOT the GraphQL series `serviceMetricsSeries` reads: that dataset is keyed
   * on the script, and no filter on it can produce a per-tenant number (see
   * `queryTenantMetrics`). The time axis comes from `toStartOfInterval`, at the same two
   * widths the script-grain series uses so the two charts read alike.
   *
   * Bounded the way the script-grain series is: a scope answers at most one row per
   * bucket, so scopes × buckets is the ceiling, and a page that reaches `LIMIT` is a
   * PREFIX (ascending order) missing its newest buckets — which a zero-filling caller
   * would draw as an outage. Refusing is the honest answer to that, and the route's
   * bound on the scope list is what keeps a legitimate ask well under it.
   */
  async function queryTenantMetricsSeries(
    dataset: string,
    input: { tenantId: string; scopeIds: string[]; hours: number; since?: string; until?: string },
  ): Promise<TenantMetricsBucket[]> {
    // An empty list narrows to nothing, and says so without a query: an unfiltered read
    // would be "every scope of this tenant", which is a widening the caller did not ask
    // for and the contract does not offer.
    if (input.scopeIds.length === 0) return [];
    const window = resolveObservabilityWindow(input);
    const bucketMinutes = observabilityBucketMinutes(window);
    const scopes = input.scopeIds.map((s) => aeLiteral(s)).join(', ');
    const p = ROUTER_REQUEST_POINT;
    const sql = `
      SELECT
        ${p.scopeId} AS scopeId,
        toStartOfInterval(timestamp, INTERVAL '${bucketMinutes}' MINUTE) AS start,
        sum(_sample_interval) AS requests,
        sum(if(${p.statusClass} = '5xx', _sample_interval, 0)) AS errors,
        sum(if(${p.statusClass} = '2xx', _sample_interval, 0)) AS class2xx,
        sum(if(${p.statusClass} = '3xx', _sample_interval, 0)) AS class3xx,
        sum(if(${p.statusClass} = '4xx', _sample_interval, 0)) AS class4xx,
        quantileWeighted(0.5)(${p.durationMs}, _sample_interval) AS durationP50,
        quantileWeighted(0.95)(${p.durationMs}, _sample_interval) AS durationP95
      FROM ${aeDataset(dataset)}
      WHERE ${p.tenantId} = ${aeLiteral(input.tenantId)}
        AND timestamp >= toDateTime(${Math.ceil(Date.parse(window.since) / 1000)})
        AND timestamp < toDateTime(${Math.ceil(Date.parse(window.until) / 1000)})
        AND ${p.scopeId} IN (${scopes})
      GROUP BY scopeId, start
      ORDER BY start ASC
      LIMIT ${SERIES_ROW_LIMIT}
      FORMAT JSON`;

    const rows = await analyticsEngineSql(sql);
    if (rows.length >= SERIES_ROW_LIMIT) {
      throw new Error(
        `Cloudflare Analytics Engine series query saturated at ${SERIES_ROW_LIMIT} rows: the answer would be a partial prefix, not a series`,
      );
    }
    return rows.flatMap((r) => {
      const start = aeInstant(r['start']);
      // A row with no bucket instant cannot be placed on an axis — dropping it beats
      // plotting it at an invented time.
      if (start === null) return [];
      return [
        {
          scopeId: String(r['scopeId'] ?? ''),
          start,
          bucketMinutes,
          requests: aeNum(r['requests']),
          errors: aeNum(r['errors']),
          class2xx: aeNum(r['class2xx']),
          class3xx: aeNum(r['class3xx']),
          class4xx: aeNum(r['class4xx']),
          durationP50: aeNum(r['durationP50']),
          durationP95: aeNum(r['durationP95']),
        },
      ];
    });
  }

  /**
   * Connector calls per provider, bucketed (#1691) — the connector-call dataset, read
   * with the tenant grain's shape: sampling-weighted sums, weighted quantiles, the same
   * two bucket widths, and the same refusal when a page saturates.
   *
   * ## The connector-call dataset's published ordinals
   *
   * Written by adapter-cloudflare's `connectorCallDataPoint` from `CONNECTOR_CALL_DATA_POINT_LAYOUT`
   * (`packages/adapter-cloudflare/src/connector-calls.ts`), through the control plane's
   * `CONNECTOR_ANALYTICS` binding — its OWN dataset, never the router's, because the two
   * shapes' ordinals mean different things. Each position carries an OpenTelemetry
   * semantic-convention name (checked against `@opentelemetry/semantic-conventions` 1.43.0,
   * where `error.type`, `http.response.status_code` and `http.client.request.duration` are
   * all stable), so an OTLP exporter maps them 1:1, units included:
   *
   *   ordinal  OTel name                      unit  absent
   *   index1   substrat.tenant.id             —     —
   *   blob1    substrat.connection.provider   —     —
   *   blob2    substrat.vertical (the slug)   —     —
   *   blob3    error.type (closed enum)       —     ''  (success sets no error.type)
   *   double1  http.client.request.duration   s     -1  (the call was not timed)
   *   double2  http.response.status_code      —     0   (no status arrived)
   *
   * Like the router's, that shape only ever GROWS — a new field takes the next ordinal and
   * no ordinal is ever reordered, renamed or reused — and so does the `error.type` enum:
   * a stored point keeps the string it was written with. Nothing in it can carry a
   * credential, URL or payload: every blob is a row identifier or an enum member, and there
   * is deliberately no `server.address` or `url.*`.
   *
   * The JSON this read answers keeps its own readable field names (`calls`, `ok`,
   * `class4xx`, `durationP50` in MILLISECONDS…) rather than the OTel names: it is a chart's
   * API, not a telemetry record. The mapping: `ok` = blob3 `''`; `class4xx`/`class5xx`/
   * `timeouts` = blob3 `4xx`/`5xx`/`timeout`; `failed` = everything else that is an error;
   * `durationP50`/`P95` = the weighted quantiles of double1 × 1000.
   *
   * The quantiles weigh an untimed call (`double1 = -1`) at zero, so a caller that did not
   * time its call cannot drag the latency line down to nothing — while every COUNT still
   * includes it.
   */
  /**
   * K-69 (#3540): the scope-work points of `[since, until]` (inclusive UTC days), summed per (day,
   * tenant, vertical, script kind, origin, trigger) by the published ordinals
   * (`SCOPE_WORK_DATA_POINT_LAYOUT` in adapter-cloudflare: index1 tenant, blob1 vertical, blob5
   * kind, blob6 origin, blob8 trigger; double1–3 rows written, rows read, statements), each count
   * weighted by `_sample_interval`. A point written before the trigger existed reads blob8 as `''`,
   * which is what a point with no trigger holds.
   */
  async function queryScopeWorkDays(
    dataset: string,
    input: { since: string; until: string; tenantId?: string; scheduledOnly?: boolean; limit: number },
  ): Promise<ScopeWorkDay[]> {
    const from = Date.parse(`${input.since}T00:00:00Z`) / 1000;
    const to = Date.parse(`${input.until}T00:00:00Z`) / 1000 + 86_400;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      throw new Error('observability: the scope-work window is not a span of UTC days');
    }
    const where = [`timestamp >= toDateTime(${from})`, `timestamp < toDateTime(${to})`];
    if (input.tenantId !== undefined) where.push(`index1 = ${aeLiteral(input.tenantId)}`);
    // The control plane's own objects write to this dataset too (`platform-object-work.ts`): theirs are not a tenant's work.
    where.push(`blob5 != 'platform'`);
    if (input.scheduledOnly) where.push(`blob6 IN (${SCOPE_WORK_SCHEDULED_ORIGINS.map(aeLiteral).join(', ')})`);
    const sql = `
      SELECT
        toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day,
        index1 AS tenant, blob1 AS vertical, blob5 AS kind, blob6 AS origin, blob8 AS trigger,
        sum(_sample_interval * double1) AS rows_written,
        sum(_sample_interval * double2) AS rows_read,
        sum(_sample_interval * double3) AS statements
      FROM ${aeDataset(dataset)}
      WHERE ${where.join(' AND ')}
      GROUP BY day, tenant, vertical, kind, origin, trigger
      ORDER BY day ASC, tenant ASC, origin ASC
      LIMIT ${Math.max(1, Math.floor(input.limit))}
      FORMAT JSON`;
    const rows = await analyticsEngineSql(sql);
    return rows.flatMap((r) => {
      const at = aeInstant(r['day']);
      if (at === null) return [];
      const origin = String(r['origin'] ?? '');
      const trigger = blank(r['trigger']);
      return [{
        day: new Date(Date.parse(at)).toISOString().slice(0, 10),
        tenantId: blank(r['tenant']),
        vertical: blank(r['vertical']),
        kind: blank(r['kind']),
        origin,
        trigger,
        fixedCadence: isFixedCadenceWork(origin, trigger),
        rowsWritten: aeNum(r['rows_written']),
        rowsRead: aeNum(r['rows_read']),
        statements: aeNum(r['statements']),
      }];
    });
  }

  /**
   * D-86: one tenant's public reads per (app, host), from the egress worker's meter. Its published
   * shape: index1 = the app as dispatched, blob1 = host, blob2 = verdict, blob3 = tenant, and on a
   * public read's datapoint double1 = the bytes its body carried. `public-read` and `capped` are reads
   * that left; `budget` is one refused before it did. Weighted by `_sample_interval`, bytes included.
   */
  async function queryPublicReads(
    dataset: string,
    input: { tenantId: string; hours: number; since?: string; until?: string },
    /**
     * Narrowed to these apps and hosts, and not ranked: every pair among them is answered (some
     * pairs of the cross product are then dropped by the caller). Absent, the busiest
     * `PUBLIC_READ_ROWS_MAX` of the tenant.
     */
    only?: { apps: readonly string[]; hosts: readonly string[] },
    /** The window as instants already resolved by the caller, so every query it makes reads the same one. */
    bounds?: { from: number; to: number },
  ): Promise<PublicReadRow[]> {
    const hours = Math.max(1, Math.floor(input.hours));
    const window =
      bounds ?? (input.since === undefined && input.until === undefined ? null : (({ since, until }) => ({ from: Date.parse(since), to: Date.parse(until) }))(resolveObservabilityWindow(input)));
    const where = window
      ? [
          `timestamp >= toDateTime(${Math.ceil(window.from / 1000)})`,
          `timestamp < toDateTime(${Math.ceil(window.to / 1000)})`,
        ]
      : [`timestamp > now() - INTERVAL '${hours}' HOUR`];
    where.push(`blob3 = ${aeLiteral(input.tenantId)}`);
    // `budget` is a read refused because the day's budget was used; a read refused because no budget
    // could count it is metered `unbudgeted` by the egress worker and is not a spent budget, so it is
    // not read here.
    where.push(`(blob2 = 'public-read' OR blob2 = 'capped' OR blob2 = 'budget')`);
    const anyOf = (column: string, values: readonly string[]) => `(${values.map((v) => `${column} = ${aeLiteral(v)}`).join(' OR ')})`;
    if (only) where.push(anyOf('index1', only.apps), anyOf('blob1', only.hosts));
    const left = `(blob2 = 'public-read' OR blob2 = 'capped')`;
    const sql = `
      SELECT
        index1 AS app,
        blob1 AS host,
        sum(if(${left}, _sample_interval, 0)) AS reads,
        sum(double1 * if(${left}, _sample_interval, 0)) AS bytes,
        sum(if(blob2 = 'capped', _sample_interval, 0)) AS capped,
        sum(if(blob2 = 'budget', _sample_interval, 0)) AS overBudget
      FROM ${aeDataset(dataset)}
      WHERE ${where.join(' AND ')}
      GROUP BY app, host
      ${only ? '' : 'ORDER BY reads DESC, overBudget DESC, app ASC, host ASC'}
      LIMIT ${only ? Math.max(1, only.apps.length * only.hosts.length) : PUBLIC_READ_ROWS_MAX}
      FORMAT JSON`;
    const rows = await analyticsEngineSql(sql);
    return rows.map((r) => ({
      app: String(r['app'] ?? ''),
      host: String(r['host'] ?? ''),
      reads: Math.round(aeNum(r['reads'])),
      bytes: Math.round(aeNum(r['bytes'])),
      capped: Math.round(aeNum(r['capped'])),
      overBudget: Math.round(aeNum(r['overBudget'])),
    }));
  }

  async function queryConnectorCallsSeries(
    dataset: string,
    input: { hours: number; provider?: string; tenantId?: string; since?: string; until?: string },
  ): Promise<ConnectorCallsBucket[]> {
    const hours = Math.max(1, Math.floor(input.hours));
    const window = input.since === undefined && input.until === undefined ? null : resolveObservabilityWindow(input);
    const bucketMinutes = window ? observabilityBucketMinutes(window) : hours <= 6 ? 15 : 60;
    const where = window
      ? [
          `timestamp >= toDateTime(${Math.ceil(Date.parse(window.since) / 1000)})`,
          `timestamp < toDateTime(${Math.ceil(Date.parse(window.until) / 1000)})`,
        ]
      : [`timestamp > now() - INTERVAL '${hours}' HOUR`];
    if (input.tenantId !== undefined) where.push(`index1 = ${aeLiteral(input.tenantId)}`);
    if (input.provider) where.push(`blob1 = ${aeLiteral(input.provider)}`);
    const timedWeight = `if(double1 >= 0, _sample_interval, 0)`;
    const sql = `
      SELECT
        blob1 AS provider,
        toStartOfInterval(timestamp, INTERVAL '${bucketMinutes}' MINUTE) AS start,
        sum(_sample_interval) AS calls,
        sum(if(blob3 = '', _sample_interval, 0)) AS ok,
        sum(if(blob3 = '4xx', _sample_interval, 0)) AS class4xx,
        sum(if(blob3 = '5xx', _sample_interval, 0)) AS class5xx,
        sum(if(blob3 = 'timeout', _sample_interval, 0)) AS timeouts,
        quantileWeighted(0.5)(double1, ${timedWeight}) AS durationP50,
        quantileWeighted(0.95)(double1, ${timedWeight}) AS durationP95
      FROM ${aeDataset(dataset)}
      WHERE ${where.join(' AND ')}
      GROUP BY provider, start
      ORDER BY start ASC
      LIMIT ${SERIES_ROW_LIMIT}
      FORMAT JSON`;

    const rows = await analyticsEngineSql(sql);
    if (rows.length >= SERIES_ROW_LIMIT) {
      throw new Error(
        `Cloudflare Analytics Engine series query saturated at ${SERIES_ROW_LIMIT} rows: the answer would be a partial prefix, not a series`,
      );
    }
    return rows.flatMap((r) => {
      const start = aeInstant(r['start']);
      if (start === null) return [];
      const calls = aeNum(r['calls']);
      const ok = aeNum(r['ok']);
      const class4xx = aeNum(r['class4xx']);
      const class5xx = aeNum(r['class5xx']);
      const timeouts = aeNum(r['timeouts']);
      const p50 = aeNum(r['durationP50']);
      const p95 = aeNum(r['durationP95']);
      return [
        {
          provider: String(r['provider'] ?? ''),
          start,
          bucketMinutes,
          calls,
          errors: Math.max(0, calls - ok),
          ok,
          class4xx,
          class5xx,
          timeouts,
          // Everything that is neither ok nor one of the named classes — a throw before
          // any status, an unclassed error, a non-4xx/5xx status. Derived, so the three
          // chart segments always sum to `calls`.
          failed: Math.max(0, calls - ok - class4xx - class5xx - timeouts),
          // double1 is seconds (OTel's unit); the chart's API speaks ms. A bucket with no
          // timed call has no latency — NaN would poison a chart's scale.
          durationP50: Number.isFinite(p50) && p50 >= 0 ? p50 * 1000 : 0,
          durationP95: Number.isFinite(p95) && p95 >= 0 ? p95 * 1000 : 0,
        },
      ];
    });
  }

  /**
   * #3628: one trace's broker points (`BROKER_DATA_POINT_LAYOUT` in the kernel), oldest first.
   * The tenant is the dataset's index and the trace its blob 7, both ANDed on; a state report
   * (`blob2 = 'state'`) is no message's step and carries no trace, so it never matches.
   *
   * And the app, blob 1, is one of the tenant's own: the dataset is bound on every pushed script,
   * whose own code can reach the binding (#862), so a point naming a tenant is that script's word.
   * Holding it to the tenant's apps is the line §4.5 draws for log lines (#1877); a point naming an
   * installed app from another script is still possible, and needs the trace id to land anywhere.
   */
  async function queryBrokerTrace(
    dataset: string,
    input: { tenantId: string; traceId: string; apps: readonly string[]; since: string; until: string },
  ): Promise<BrokerTracePoint[]> {
    // An app no literal can carry (`aeLiteral` refuses it) is left out rather than failing the read
    // for the tenant's other apps; no point naming it could be matched by a literal anyway.
    const apps = input.apps.filter((a) => AE_LITERAL.test(a));
    if (apps.length === 0) return [];
    const sql = `
      SELECT timestamp, blob1 AS app, blob2 AS step, blob3 AS outcome, blob4 AS scope_id, blob5 AS receiver,
        blob6 AS channel, blob8 AS message_id, double1 AS messages, double3 AS duration_ms, double5 AS attempts
      FROM ${aeDataset(dataset)}
      WHERE index1 = ${aeLiteral(input.tenantId)} AND blob7 = ${aeLiteral(input.traceId)}
        AND blob1 IN (${apps.map(aeLiteral).join(', ')})
        AND timestamp >= toDateTime(${Math.floor(Date.parse(input.since) / 1000)})
        AND timestamp < toDateTime(${Math.ceil(Date.parse(input.until) / 1000)})
      ORDER BY timestamp ASC
      LIMIT ${TRACE_BROKER_POINTS_LIMIT}
      FORMAT JSON`;
    const rows = await analyticsEngineSql(sql);
    return rows.flatMap((r) => {
      const at = aeInstant(r['timestamp']);
      if (at === null) return [];
      return [{
        at: new Date(Date.parse(at)).toISOString(),
        app: blank(r['app']),
        step: String(r['step'] ?? ''),
        outcome: String(r['outcome'] ?? ''),
        scopeId: blank(r['scope_id']),
        receiver: blank(r['receiver']),
        channel: blank(r['channel']),
        messageId: blank(r['message_id']),
        messages: aeNum(r['messages']),
        durationMs: aeNum(r['duration_ms']),
        attempts: aeNum(r['attempts']),
      }];
    });
  }

  /** One Analytics Engine SQL read, returning the rows as the API shaped them. */
  function analyticsEngineSql(sql: string): Promise<Array<Record<string, unknown>>> {
    return analyticsEngineQuery(opts, sql);
  }

  /**
   * One tenant's log events, in two phases (§4.3).
   *
   * ## Why two phases and not one filter
   *
   * The stamped invocation line carries `tenantId`, so phase one finds it with a single
   * equality filter — Workers Logs indexes a `JSON.stringify`ed `console.log` as
   * queryable TOP-LEVEL fields, so the key is `tenantId`, not `$metadata.tenantId` nor
   * `source.tenantId`. (Verified against the live API. A filter on a key that does not
   * exist returns `success: true` with zero events, so the wrong spelling here is
   * indistinguishable from a tenant with no traffic — the same silent-empty trap the
   * `otel` dataset sets for `observedEgress` below.)
   *
   * But a vertical's OWN output — the exception, the `console.log` inside a handler —
   * carries no tenant at all. Those lines are reachable only by correlation: every line
   * emitted during one invocation shares `$metadata.requestId`. So phase two takes the
   * request ids phase one found and fetches everything sharing them.
   *
   * The router's own lines are deliberately EXCLUDED. They carry the right tenant and
   * would pass the filter, but they are the router's access log for every vertical that
   * tenant runs, and mixing them into one app's log view answers a question nobody asked
   * while burying the app's own output.
   */
  async function queryTenantLogs(input: {
    tenantId: string;
    scopeId?: string;
    vertical?: string;
    level?: string;
    search?: string;
    invocationId?: string;
    /** #1747: only the `ctx.log` lines written from this template. */
    template?: string;
    /** #2762: the Lines facets — see `lineFacetFilters`. */
    operation?: readonly string[];
    principalKind?: readonly string[];
    /** #1877: the app's scripts — see `TenantRequestScope.services`. */
    services?: readonly string[];
    hours: number;
    since?: string;
    until?: string;
    limit: number;
  }): Promise<RecentLogs> {
    // ONE timeframe, computed once and handed to every query below — the phases are not
    // independent reads. Phase two expands an invocation the earlier phases found, and a
    // phase that recomputed `Date.now()` for itself would search a window shifted by the
    // time the previous one took: a sibling line near the edge would fall outside and the
    // page would show half an invocation. The cursor makes that sharper still — a
    // five-minute window has edges a whole request can straddle.
    const to = input.until ? Date.parse(input.until) : Date.now();
    const timeframe = {
      from: input.since ? Date.parse(input.since) : to - input.hours * 3_600_000,
      to,
    };
    // #2521: set when a page of this tenant's lines came back FULL from the backend and held fewer
    // than the read wanted once a line was taken out (`telemetryPage` leaves the wire line out after
    // the backend has spent a slot on it), so lines may lie behind the cut. It is the service
    // grain's `incomplete`: a short page is then not "the window held no more". `wanted` is what the
    // read keeps of a full page: all of it, except where it over-fetched a slot to give back (the
    // per-request read, below), which a single filtered line leaves whole. Set by this tenant's own
    // queries only: an account-wide query's filtered line is not necessarily this tenant's.
    let incomplete = false;
    const noteCut = (page: { events: unknown[]; fetched: number }, asked: number, wanted = asked) => {
      if (page.fetched >= asked && page.events.length < wanted) incomplete = true;
    };
    const readTenant = async (filters: TelemetryFilter[], asked: number) => {
      const page = await queryRawPage(filters, timeframe, asked);
      noteCut(page, asked);
      return page.events;
    };
    const base: TelemetryFilter[] = [
      { key: 'tenantId', operation: 'eq', type: 'string', value: input.tenantId },
      { key: 'substrat', operation: 'eq', type: 'string', value: 'invocation' },
      // #1877: the app's own scripts — the scan boundary and the trust boundary.
      ...serviceFilter(input.services),
      // #2762: a request's lines come when its own line matches the Lines facets.
      ...lineFacetFilters(input),
    ];
    if (input.scopeId) base.push({ key: 'scopeId', operation: 'eq', type: 'string', value: input.scopeId });
    if (input.vertical) base.push({ key: 'vertical', operation: 'eq', type: 'string', value: input.vertical });
    // One call (#1525). The stamped line carries the id as a top-level `invocationId`
    // (`InvocationLogLine`), so it is one more equality ANDed onto the tenant's own
    // filter — never a replacement for it. That is the whole tenant boundary: an id that
    // belongs to another tenant meets `tenantId = ours` and matches no line, and phase
    // two then has no request id to expand, so nothing of theirs can be reached.
    // `!== undefined`: this reader is a seam of its own, and an empty id that got past the
    // route must narrow to nothing, not quietly read as "no filter".
    if (input.invocationId !== undefined) {
      base.push({ key: 'invocationId', operation: 'eq', type: 'string', value: input.invocationId });
    }

    // Phase one. For every read but `error` this is one query: the tenant's stamped
    // lines, newest first.
    //
    // A level filter cannot do that job. Stamped lines are pure JSON, so Cloudflare
    // leaves `$metadata.level` unset on them and a level filter drops every one — which
    // means an error could only ever arrive as a SIBLING, and siblings exist only for the
    // invocations phase two expanded. Asking for errors over 24h would search the 40 most
    // recent invocations and answer "none" if the error was the 41st: an empty page that
    // reads as "nothing is wrong" and means "I did not look".
    //
    // So an error read selects the invocations to expand itself. It takes three queries,
    // because "an error" arrives in three shapes and no single filter spans them:
    //
    //   1. a FAILED response — the stamped line carries `status >= 500`. #2762: a 501
    //      included, since the rule that writes the line's level (`invocationLevelOf`)
    //      files it as an error, and the list must show what the histogram counted;
    //   2. an ESCAPE — the error got past `onError` itself, so the line carries
    //      `threw: true` and `status: null`, which no comparison on `status` can match.
    //      These are the rarest lines and the most interesting ones on the page;
    //   3. a `console.error` the vertical wrote during a request that SUCCEEDED — a line
    //      with no tenant on it, on an invocation the tenant filter has no reason to
    //      select, since its stamped line says 200.
    //
    // (1) and (2) are tenant-filtered, so their invocations are trusted on sight. (3)
    // cannot be: an error-level query has no tenant to filter on and is searched
    // account-wide, so each of its invocations is admitted only once phase two shows a
    // stamped line for THIS tenant on it — `ownsInvocation` below. Narrowing to (1)
    // alone, which is what this did first, silently dropped every crash that escaped the
    // envelope and every error logged by a request that went on to answer 200.
    //
    // A read of ONE call is never an error read in this sense, whatever its level: the
    // tenant-filtered query already names the invocation, so there is nothing to select
    // and nothing to search account-wide for. Taking the account-wide `console.error`
    // branch would admit OTHER invocations of this tenant through `ownsInvocation`, which
    // judges the tenant and not the call — a filter for one call answering with several.
    // The level narrows at the merge below instead.
    const isErrorRead = input.level?.toLowerCase() === 'error' && input.invocationId === undefined;
    // Over-fetched relative to `limit`, because each invocation may pull siblings in
    // phase two and the cap belongs on the merged answer.
    const phaseOneLimit = Math.min(input.limit * 2, 200);
    // #1746/#1747: the `ctx.log` lines, read DIRECTLY. The host stamped each with its
    // tenant, scope and invocation, so none of the correlation below is needed to find
    // their owner — and every filter can go into the query, level and search included,
    // because these lines carry both as their own fields. They carry no `vertical`, so a
    // read narrowed by vertical alone (no scope) leaves them out rather than showing a
    // line from another of the tenant's apps.
    const moduleLines =
      input.vertical && !input.scopeId
        ? Promise.resolve([])
        : readTenant([...moduleLineFilters(input), ...serviceFilter(input.services)], input.limit);
    // A template names `ctx.log` lines only: an invocation line has none.
    if (input.template !== undefined) {
      const lines = (await moduleLines)
        .map((e) => describeModuleLine(projectEvent(e)))
        .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
        .slice(0, input.limit);
      return { events: lines, incomplete };
    }
    const [stamped, errorLines] = isErrorRead
      ? await Promise.all([
          Promise.all([
            readTenant([...base, { key: 'status', operation: 'gte', type: 'number', value: 500 }], phaseOneLimit),
            readTenant([...base, { key: 'threw', operation: 'eq', type: 'boolean', value: true }], phaseOneLimit),
            // Newest first across the pages, not page order: the correlation cap is spent
            // in this order, and a busy `>= 500` page must not crowd out a newer escape
            // just because its query was listed first.
          ]).then((pages) => pages.flat().sort((a, b) => rawTime(b) - rawTime(a))),
          queryRaw(
            // #1877: scoped to the app's scripts too, where known — it was account-wide,
            // and `ownsInvocation` below still admits nothing without a stamped line.
            [{ key: '$metadata.level', operation: 'eq', type: 'string', value: 'error' }, ...serviceFilter(input.services)],
            timeframe,
            phaseOneLimit,
          ),
        ])
      : await Promise.all([
          readTenant(base, phaseOneLimit),
          // #2762: a request id older than the newest page is reached by asking for it, not by
          // filtering that page afterwards. Its hits go first, below, so the correlation budget
          // cannot be spent on a busy window's newest page before the invocation searched for.
          input.search
            ? readTenant([...base, { key: 'invocationId', operation: 'includes', type: 'string', value: input.search }], phaseOneLimit)
            : [],
        ]).then(([recent, hits]): [Array<Record<string, unknown>>, Array<Record<string, unknown>>] => [[...hits, ...recent], []]);

    const trusted = invocationIds(stamped);
    const trustedIds = new Set(trusted);
    const candidates = invocationIds(errorLines).filter((id) => !trustedIds.has(id));

    // Phase two: everything sharing those invocations. One query per request id — the
    // telemetry API's filters are single-valued equality, the same constraint
    // `recentLogs` batches around — so this is capped rather than unbounded. The cap is a
    // budget, and the trusted ids spend it first: this tenant's own failures must not be
    // crowded out of the page by a noisy neighbour's error lines.
    const requestIds = [...trusted, ...candidates].slice(0, MAX_CORRELATED_INVOCATIONS);
    //
    // The per-invocation line cap is there because a page spans up to 40 invocations and
    // the budget must be shared out. A read of ONE call has no one to share with: capping
    // it at 20 while the caller asked for 100 hides the diagnostic line of a chatty
    // request — the very line the view was opened to find — so it gets the caller's own
    // `limit` (the route bounds that at 200).
    const linesPerInvocation =
      input.invocationId !== undefined ? Math.min(input.limit, 200) : MAX_LINES_PER_INVOCATION;
    const sibling = await Promise.all(
      requestIds.map(async (id) => {
        // One more than the budget, then cut to it: a request writes at most one wire line (RFC
        // wire-signing §8), which `telemetryPage` leaves out after the backend spent a slot on it.
        // So the page holds exactly the lines it would if that line did not exist.
        const page = await queryRawPage(
          [{ key: '$metadata.requestId', operation: 'eq', type: 'string', value: id }, ...serviceFilter(input.services)],
          timeframe,
          linesPerInvocation + 1,
        );
        const events = page.events.slice(0, linesPerInvocation);
        // An account-wide candidate earns its place only by producing this tenant's
        // stamped line. No stamped line, or somebody else's, and the whole invocation is
        // dropped — a line shown to the wrong tenant is exactly the leak the tenant grain
        // exists to prevent, so the conservative direction is the only allowed one.
        if (!trustedIds.has(id) && !events.some((e) => ownsInvocation(e, input))) return [];
        // Only an invocation this tenant owns can be incomplete for it. The slot over-fetched above
        // gives one filtered line back; a full page that lost more than that is short of its share.
        noteCut(page, linesPerInvocation + 1, linesPerInvocation);
        return events;
      }),
    );

    // Merge, de-duplicate, drop the router's own access log, then apply the caller's
    // level/search filters HERE rather than in phase one — a filter pushed into phase one
    // would have hidden the stamped line whose request id is the only way to reach the
    // line the caller is actually looking for.
    const byId = new Map<string, Record<string, unknown>>();
    // A `ctx.log` line can arrive twice — directly, and as a sibling of its invocation —
    // and the event id is what folds the two into one row.
    for (const e of [...stamped, ...sibling.flat(), ...(await moduleLines)]) {
      const source = (e['source'] ?? {}) as Record<string, unknown>;
      if (source['router'] === 'request') continue;
      const metadata = (e['$metadata'] ?? {}) as Record<string, unknown>;
      const id = typeof metadata['id'] === 'string' ? metadata['id'] : JSON.stringify(e);
      byId.set(id, e);
    }
    // ONE row per request: the runtime's own invocation record is folded into the stamped
    // line that describes the same request, which says everything it does and more.
    const runtimeOf = foldRuntimeRecords([...byId.values()]);
    const level = input.level?.toLowerCase();
    const search = input.search;
    const events = runtimeOf.kept
      .map((e) => withRuntimeTimings(projectEvent(e), runtimeOf.byRequest))
      .map((e) => describeModuleLine(describeInvocation(e)))
      // A plain comparison is enough only because `describeInvocation` ran first: a stamped
      // line has no level of its own (Cloudflare sets `$metadata.level` for a string log
      // and leaves it unset for a pure JSON one), so without that step every one of them
      // would be dropped here — and for `error` that would be actively wrong, since a
      // failing invocation that wrote no console.error of its own is exactly the row being
      // looked for, and phase one selected it BECAUSE it failed.
      .filter((e) => (level ? e.level?.toLowerCase() === level : true))
      .filter((e) => (search ? (e.message ?? '').includes(search) || (e.invocationId ?? '').includes(search) : true))
      .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
      .slice(0, input.limit);
    return { events, incomplete };
  }

  /** The de-duplicated, order-preserving request ids of a page of events. */
  function invocationIds(events: Array<Record<string, unknown>>): string[] {
    return [
      ...new Set(
        events.map((e) => idOf(e)).filter((id): id is string => typeof id === 'string' && id !== ''),
      ),
    ];
  }

  /** A raw event's `timestamp`, or 0 when it carries none (sorted last). */
  function rawTime(e: Record<string, unknown>): number {
    return typeof e['timestamp'] === 'number' ? e['timestamp'] : 0;
  }

  /** `$metadata.requestId`, the key every line of one invocation shares. */
  function idOf(e: Record<string, unknown>): string | null {
    const metadata = (e['$metadata'] ?? {}) as Record<string, unknown>;
    const workers = (e['$workers'] ?? {}) as Record<string, unknown>;
    const from = metadata['requestId'] ?? workers['requestId'];
    return typeof from === 'string' ? from : null;
  }

  /**
   * One `calculations` query (#1746) — a single `count`, optionally grouped by one key and
   * cut into a number of time buckets. Returns that calculation's answer.
   *
   * `granularity` is a bucket COUNT in this API, not a width, so a zoomed-in window asked
   * for with the same count comes back with narrower buckets on its own.
   */
  async function queryCalculation(
    filters: TelemetryFilter[],
    timeframe: { from: number; to: number },
    shape: {
      groupBy?: { type: string; value: string };
      /** Several group keys at once (#1747's template × level). Wins over `groupBy`. */
      groupBys?: Array<{ type: string; value: string }>;
      granularity?: number;
      chartType: 'timeseries' | 'aggregate' | 'timeseries_and_aggregate';
      limit?: number;
      /** #1877: the page of groups to answer, when one answer cannot hold them all. */
      offsetBy?: number;
      orderBy?: { value: string; order: 'asc' | 'desc' };
    },
  ): Promise<Calculation> {
    // One calculation was asked for, so the first answer is it. An answer with none is an
    // empty window, not an error: the backend omits a calculation that matched nothing.
    return (await queryCalculations(filters, timeframe, shape))[0] ?? {};
  }

  /**
   * The same query with several calculations at once (D-86: a count and a sum of `bytes`), every
   * answer returned. The backend names each by the alias it was asked under; it does not promise
   * their order, so a caller matches them by alias.
   */
  async function queryCalculations(
    filters: TelemetryFilter[],
    timeframe: { from: number; to: number },
    shape: Parameters<typeof queryCalculation>[2],
    calculations: Array<{ operator: string; alias: string; key?: string; keyType?: 'number' }> = [{ operator: 'count', alias: 'requests' }],
  ): Promise<Calculation[]> {
    const res = await authed(
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/workers/observability/telemetry/query`,
      {
        queryId: 'substrat-tenant-requests',
        view: 'calculations',
        timeframe,
        chartType: shape.chartType,
        ...(shape.granularity === undefined ? {} : { granularity: shape.granularity }),
        ...(shape.offsetBy === undefined ? {} : { offsetBy: shape.offsetBy }),
        parameters: {
          datasets: ['cloudflare-workers'],
          filters,
          calculations,
          ...(shape.groupBys ? { groupBys: shape.groupBys } : shape.groupBy ? { groupBys: [shape.groupBy] } : {}),
          ...(shape.limit === undefined ? {} : { limit: shape.limit }),
          ...(shape.orderBy ? { orderBy: shape.orderBy } : {}),
        },
      },
    );
    const text = await res.text();
    if (!res.ok) throw telemetryFailure(res.status, text);
    const json = JSON.parse(text) as {
      success?: boolean;
      errors?: Array<{ message?: string }>;
      result?: { calculations?: Calculation[]; statistics?: { abr_level?: unknown } };
    };
    if (json.success === false) throw telemetryFailure(502, text);
    const abr = json.result?.statistics?.abr_level;
    const calcs = json.result?.calculations ?? [];
    if (typeof abr !== 'number') return calcs;
    // An answer that matched nothing keeps its level too: none in a sample is not none.
    return calcs.length > 0 ? calcs.map((c) => ({ ...c, abrLevel: abr })) : [{ abrLevel: abr }];
  }

  /** A telemetry `events` query returning the raw events, filters passed through. */
  async function queryRaw(
    // `value` is `string | number | boolean`: every filter was an equality on an id until
    // the error read needed `status = 500` / `status >= 502` (the numeric comparisons) and
    // `threw = true` (the one boolean). A group (#1746) is a facet's alternatives.
    filters: TelemetryFilter[],
    // The window, already decided by the caller — every phase of one tenant-log read
    // searches the same one, so this takes the instants rather than a duration it would
    // have to re-anchor to a `Date.now()` of its own.
    timeframe: { from: number; to: number },
    limit: number,
  ): Promise<Array<Record<string, unknown>>> {
    return (await queryRawPage(filters, timeframe, limit)).events;
  }

  /** {@link queryRaw}, with the size of the page the backend returned (see `telemetryPage`). */
  async function queryRawPage(
    filters: TelemetryFilter[],
    timeframe: { from: number; to: number },
    limit: number,
  ): Promise<ReturnType<typeof telemetryPage>> {
    const res = await authed(
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/workers/observability/telemetry/query`,
      {
        queryId: 'substrat-tenant-logs',
        view: 'events',
        timeframe,
        parameters: { datasets: ['cloudflare-workers'], filters, limit },
        limit,
      },
    );
    const text = await res.text();
    if (!res.ok) throw telemetryFailure(res.status, text);
    const json = JSON.parse(text) as {
      success?: boolean;
      errors?: Array<{ message?: string }>;
      result?: { events?: { events?: unknown[] } | unknown[] };
    };
    if (json.success === false) throw telemetryFailure(502, text);
    return telemetryPage(json.result);
  }

  /** Read a complete sampled span, or refuse it; a truncated page must never mean zero fields. */
  async function queryAllFieldEvents(
    filters: TelemetryFilter[],
    timeframe: { from: number; to: number },
    depth = 0,
  ): Promise<Array<Record<string, unknown>>> {
    // Full is judged on what the backend returned, not on what is left once a line is filtered out.
    const page = await queryRawPage(filters, timeframe, 2000);
    if (page.fetched < 2000) return page.events;
    if (depth >= 12 || timeframe.to - timeframe.from <= 1000) {
      throw new ControlPlaneError(503, 'field coverage window is too busy — choose a shorter window');
    }
    const middle = Math.floor((timeframe.from + timeframe.to) / 2);
    const [left, right] = await Promise.all([
      queryAllFieldEvents(filters, { from: timeframe.from, to: middle }, depth + 1),
      queryAllFieldEvents(filters, { from: middle, to: timeframe.to }, depth + 1),
    ]);
    return [...left, ...right];
  }

  /**
   * The service-grain read: one walk per service, or one over none (the fleet view), merged
   * newest first and cut to `limit`, and whether it stopped short (`RecentLogs.incomplete`).
   */
  async function queryEvents(
    services: ReadonlyArray<string | undefined>,
    level: string | undefined,
    search: string | undefined,
    hours: number,
    limit: number,
  ) {
    const to = Date.now();
    const from = to - hours * 3_600_000;
    const filtersFor = (service: string | undefined) => {
      const filters: TelemetryFilter[] = [];
      // `$metadata.service` is the script name in Workers Logs events — the field
      // Cloudflare's own query examples filter on.
      if (service) {
        filters.push({ key: '$metadata.service', operation: 'eq', type: 'string', value: service });
      }
      if (level) {
        filters.push({ key: '$metadata.level', operation: 'eq', type: 'string', value: level });
      }
      if (search) {
        // #2762: the message or the request id, as one OR group.
        filters.push({
          kind: 'group',
          filterCombination: 'or',
          filters: ['$metadata.message', '$metadata.requestId', 'invocationId'].map((key) => ({
            key,
            operation: 'includes',
            type: 'string',
            value: search,
          })),
        });
      }
      return filters;
    };
    const page = async (filters: ReturnType<typeof filtersFor>, timeframe: { from: number; to: number }) => {
      const res = await authed(
        `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/workers/observability/telemetry/query`,
        {
          queryId: 'substrat-recent-logs',
          view: 'events',
          timeframe,
          parameters: { datasets: ['cloudflare-workers'], filters, limit },
          limit,
        },
      );
      const json = (await res.json()) as {
        success?: boolean;
        errors?: Array<{ message?: string }>;
        result?: { events?: { events?: unknown[] } | unknown[] };
      };
      if (!res.ok || json.success === false) {
        const message = json.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`;
        throw new Error(`Cloudflare telemetry query failed: ${message}`);
      }
      return telemetryPage(json.result);
    };
    // Filled to `limit` when more exist. A full page the wire line was taken out of (in `dual`,
    // up to a third of one: a request writes its runtime record, its stamp and the wire line) may
    // be followed by the page before its oldest line: its next window ends just after that oldest
    // instant, and the event id folds the overlap. A walk is read again only while its next page
    // could still reach the merged answer, so a read across many services pays for the fill only
    // where a service's page decides the answer's tail, and never more than `MAX_FILL_QUERIES`.
    //
    // A read that stops while a walk could still hold a line for the answer says so (`incomplete`):
    // a walk the bounds left unread, or a full page all of one instant, which no earlier window
    // can cut past.
    const walks = services.map((service) => ({ filters: filtersFor(service), until: to, more: false, stuck: false, oldest: 0 }));
    const kept = new Map<string, Record<string, unknown>>();
    const read = async (walk: (typeof walks)[number]) => {
      const { events, fetched, oldest } = await page(walk.filters, { from, to: walk.until });
      for (const e of events) {
        const metadata = (e['$metadata'] ?? {}) as Record<string, unknown>;
        kept.set(typeof metadata['id'] === 'string' ? metadata['id'] : JSON.stringify(e), e);
      }
      // More may exist only behind a full page, and only if an earlier window can be cut: a page
      // all of one instant cannot be, so the walk stops there, stuck rather than spent.
      walk.more = fetched >= limit && oldest !== null && oldest + 1 < walk.until;
      walk.stuck = fetched >= limit && !walk.more;
      if (oldest !== null) walk.oldest = oldest;
      if (walk.more) walk.until = oldest! + 1;
    };
    const answer = () => [...kept.values()].sort((a, b) => rawTime(b) - rawTime(a)).slice(0, limit);
    // Lines older than this may have a newer one behind a walk the budget left unread.
    let floor = -Infinity;
    let incomplete = false;
    let budget = MAX_FILL_QUERIES;
    let pending = walks;
    for (let round = 0; pending.length > 0; round++) {
      await Promise.all(pending.map(read));
      const merged = answer();
      // A walk's unread lines are no newer than its oldest read one, so it can change the answer
      // only while that line is newer than the answer's last (or the answer is short). Not "as
      // new": the walk holding the answer's last line could add only lines of that same instant,
      // whose order against it is arbitrary anyway, and every full page would cost a second query.
      const cutoff = merged.length < limit ? -Infinity : rawTime(merged[merged.length - 1]!);
      const reaches = (w: (typeof walks)[number]) => w.oldest > cutoff;
      const wanted = walks.filter((w) => w.more && reaches(w)).sort((a, b) => b.oldest - a.oldest);
      const roundsLeft = round + 1 < MAX_FILL_ROUNDS;
      pending = roundsLeft ? wanted.slice(0, budget) : [];
      budget -= pending.length;
      const unread = wanted.slice(pending.length);
      // Left unread by the budget while others are read on: their older lines would sit beside
      // lines this walk may still hold, so the answer stops at its oldest and stays a true prefix.
      // A walk that ran out of rounds is not a floor: it was read as far as every other, and a
      // floor from it would let one service whose pages are all wire lines empty the answer.
      if (roundsLeft) for (const w of unread) floor = Math.max(floor, w.oldest);
      incomplete = unread.length > 0 || walks.some((w) => w.stuck && reaches(w));
    }
    const events = answer()
      .filter((e) => rawTime(e) >= floor)
      .map((e) => {
        // #2762: a row matched by the stamped id shows the id searched for.
        const invocationId = ((e['source'] ?? {}) as Record<string, unknown>)['invocationId'];
        const namespace = ((e['$workers'] ?? {}) as Record<string, unknown>)['dispatchNamespace'];
        return {
          ...projectEvent(e),
          ...(typeof namespace === 'string' && namespace !== '' ? { namespace } : {}),
          ...(typeof invocationId === 'string' ? { invocationId } : {}),
        };
      });
    return { events, incomplete };
  }

  /**
   * Outbound `fetch` spans for one service (#859).
   *
   * ## The dataset is `otel`, and getting it wrong FAILS SILENTLY
   *
   * Spans do not live in `cloudflare-workers` — logs do. Passing the wrong dataset name
   * to the telemetry query returns an **empty result with `success: true`**, never an
   * error, so a wrong dataset is indistinguishable from a vertical that called nothing.
   * Verified on TEST under #858: `view: 'traces'` with `datasets: ['cloudflare-workers']`
   * returned 0 traces after reading 41M rows over seven days, while the same query with
   * the key omitted returned 38 that were there the whole time.
   *
   * `datasets` is therefore OMITTED rather than set — that is the form the probe actually
   * confirmed, and an unverified name here buys nothing and silently returns nothing.
   *
   * ## Why the filter is `spanName = 'fetch'` and not `durable_object_subrequest`
   *
   * `durable_object_subrequest` is a decoy: it fires for the worker→DO entry hop and for
   * DO→DO stub calls, and carries no `url` or `server` attributes at all. A probe path
   * that made zero outbound requests still produced two of them (#858). Egress is `fetch`
   * spans; the DO-vs-worker distinction comes from the span's own attributes, below.
   */
  async function querySpans(service: string, hours: number, limit: number) {
    const to = Date.now();
    const res = await authed(
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/workers/observability/telemetry/query`,
      {
        queryId: 'substrat-observed-egress',
        view: 'events',
        timeframe: { from: to - hours * 3_600_000, to },
        parameters: {
          filters: [
            { key: '$metadata.service', operation: 'eq', type: 'string', value: service },
            { key: '$metadata.spanName', operation: 'eq', type: 'string', value: 'fetch' },
          ],
          limit,
        },
        limit,
      },
    );
    const json = (await res.json()) as {
      success?: boolean;
      errors?: Array<{ message?: string }>;
      result?: { events?: { events?: unknown[] } | unknown[] };
    };
    if (!res.ok || json.success === false) {
      const message = json.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`;
      throw new Error(`Cloudflare span query failed: ${message}`);
    }
    const { events, fetched } = telemetryPage(json.result);
    const spans = events.map((e) => {
      const source = (e['source'] ?? {}) as Record<string, unknown>;
      const metadata = (e['$metadata'] ?? {}) as Record<string, unknown>;
      const cf = (source['cloudflare'] ?? {}) as Record<string, unknown>;
      const server = (source['server'] ?? {}) as Record<string, unknown>;
      const url = (source['url'] ?? {}) as Record<string, unknown>;
      const full = typeof url['full'] === 'string' ? (url['full'] as string) : null;
      // `server.address` is the destination host; fall back to parsing the URL rather
      // than dropping the row, since a host we cannot name is exactly the row an
      // undeclared-egress report must not lose.
      const address = typeof server['address'] === 'string' ? (server['address'] as string) : null;
      const host = (address || hostOf(full))?.toLowerCase() || null;
      return {
        service: (typeof metadata['service'] === 'string' ? metadata['service'] : null) ?? service,
        host,
        // A `durable_object` block on the span is the DO signal — the attribute the
        // outbound worker's blind spot is defined by. `entrypoint` alone is not enough:
        // a worker-context fetch can carry one too.
        origin: cf['durable_object']
          ? ('durable-object' as const)
          : cf['script_name']
            ? ('worker' as const)
            : ('unknown' as const),
        url: full,
        timestamp: typeof e['timestamp'] === 'number' ? (e['timestamp'] as number) : null,
      };
    });
    // Row-cap detection: a full page means there may be more. Reported rather than
    // swallowed — an egress report that silently drops hosts is worse than none (#859).
    return { spans, truncated: fetched >= limit };
  }

  /**
   * Did `service` record any span at all in the window (#3358)? One event of any span name: a
   * traced script that served a request has at least its entry spans, so none means it was not
   * traced or served nothing, and its egress was not observed.
   *
   * Narrowed to the `otel` dataset, where #858 found the spans, and to events that carry a span
   * name. Both narrow toward NOT observed: a wrong dataset name answers empty and successful
   * (`querySpans` says why), which reads here as "no spans", so the one way this read can be wrong
   * is to call a watched script unwatched, never to call an unwatched one clean.
   */
  async function anySpan(service: string, hours: number): Promise<boolean> {
    const to = Date.now();
    const res = await authed(
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/workers/observability/telemetry/query`,
      {
        queryId: 'substrat-observed-spans',
        view: 'events',
        timeframe: { from: to - hours * 3_600_000, to },
        parameters: {
          datasets: ['otel'],
          filters: [
            { key: '$metadata.service', operation: 'eq', type: 'string', value: service },
            { key: '$metadata.spanName', operation: 'regex', type: 'string', value: '.' },
          ],
          limit: 1,
        },
        limit: 1,
      },
    );
    const json = (await res.json()) as { success?: boolean; errors?: Array<{ message?: string }>; result?: unknown };
    if (!res.ok || json.success === false) {
      const message = json.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`;
      throw new Error(`Cloudflare span query failed: ${message}`);
    }
    return telemetryPage(json.result as Parameters<typeof telemetryPage>[0]).fetched > 0;
  }
}

/** One Analytics Engine SQL read, returning the rows as the API shaped them. */
async function analyticsEngineQuery(
  opts: { accountId: string; apiToken: string },
  sql: string,
): Promise<Array<Record<string, unknown>>> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/analytics_engine/sql`,
    { method: 'POST', headers: { authorization: `Bearer ${opts.apiToken}` }, body: sql },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Cloudflare Analytics Engine query failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  const json = JSON.parse(text) as { data?: Array<Record<string, unknown>> };
  return json.data ?? [];
}

/**
 * The most rows one day's rollup query may answer (#2501): one per (tenant, vertical, scope) that
 * served a request that day. A day with more is refused as `RequestRollupSaturated`, never kept as
 * a part of the day standing for the whole. The rollup records such a day as saturated and goes on
 * with the days after it; reading it would need a paged read, which this is not yet.
 */
export const REQUEST_ROLLUP_ROW_LIMIT = 50_000;

/**
 * The daily request rollup's reader (#2501): one closed UTC day of the router's request
 * datapoints, counted per (tenant, vertical, scope). The platform sweep's request-rollup phase
 * calls it, never a route.
 *
 * It reads EVERY tenant at once, which is why it is not a member of `ObservabilityReader`: that
 * seam answers routes, and keeps a fleet-wide read one forgotten parameter away by having no
 * all-tenants spelling. One query per day for the whole fleet is what keeps the rollup to a
 * handful of queries a pass.
 *
 * Counts are `sum(_sample_interval)`, never `count()`, for `queryTenantMetrics`'s reason: Analytics
 * Engine samples under load, so each count is an estimate and `sampled` says whether any of the
 * day's datapoints stood for more than one request. The ordinals are the router's published shape
 * (`ROUTER_REQUEST_POINT`). Beside the total it counts each status class from `statusClass` and
 * the 429s from `status`, weighted the same way, so the split is kept while the datapoints last.
 */
export function createRouterRequestDayReader(opts: {
  accountId: string;
  apiToken: string;
  /** The router's dataset, never defaulted, for `CfObservabilityOptions.routerDataset`'s reason. */
  routerDataset: string;
}): (day: string) => Promise<RequestDayCount[]> {
  return async (day) => {
    if (!utcDay.safeParse(day).success) {
      throw new Error(`request rollup: refusing a day that is not a UTC day: ${JSON.stringify(day)}`);
    }
    const from = Date.parse(`${day}T00:00:00Z`) / 1000;
    const p = ROUTER_REQUEST_POINT;
    const sql = `
      SELECT
        ${p.tenantId} AS tenantId,
        ${p.vertical} AS vertical,
        ${p.scopeId} AS scopeId,
        sum(_sample_interval) AS requests,
        sum(if(${p.statusClass} = '2xx', _sample_interval, 0)) AS class2xx,
        sum(if(${p.statusClass} = '3xx', _sample_interval, 0)) AS class3xx,
        sum(if(${p.statusClass} = '4xx', _sample_interval, 0)) AS class4xx,
        sum(if(${p.statusClass} = '5xx', _sample_interval, 0)) AS class5xx,
        sum(if(${p.status} = 429, _sample_interval, 0)) AS rateLimited,
        max(_sample_interval) AS maxInterval
      FROM ${aeDataset(opts.routerDataset)}
      WHERE timestamp >= toDateTime(${from})
        AND timestamp < toDateTime(${from + 86_400})
      GROUP BY tenantId, vertical, scopeId
      ORDER BY tenantId, vertical, scopeId
      LIMIT ${REQUEST_ROLLUP_ROW_LIMIT + 1}
      FORMAT JSON`;
    const rows = await analyticsEngineQuery(opts, sql);
    // One row past the ceiling says the day holds more than one answer carries. An answer of
    // exactly the ceiling is the whole day.
    if (rows.length > REQUEST_ROLLUP_ROW_LIMIT) {
      throw new RequestRollupSaturated(
        `Cloudflare Analytics Engine request rollup holds more than ${REQUEST_ROLLUP_ROW_LIMIT} groups for ${day}: the counts would be partial`,
      );
    }
    const count = (r: Record<string, unknown>, key: string) => Math.round(aeNum(r[key]));
    return rows.map((r) => ({
      tenantId: String(r['tenantId'] ?? ''),
      vertical: blank(r['vertical']),
      scopeId: String(r['scopeId'] ?? ''),
      requests: count(r, 'requests'),
      class2xx: count(r, 'class2xx'),
      class3xx: count(r, 'class3xx'),
      class4xx: count(r, 'class4xx'),
      class5xx: count(r, 'class5xx'),
      rateLimited: count(r, 'rateLimited'),
      sampled: aeNum(r['maxInterval']) > 1,
    }));
  };
}

/**
 * The most rows one GraphQL page of the cost rollup asks for (#3316): Cloudflare's own ceiling. A
 * day is read in pages keyed on each dataset's grouping key, so no day is cut short at it.
 */
export const COST_USAGE_PAGE = 10_000;

/** The most pages one dataset may take for one day: far past any real day, so a loop cannot spin. */
const COST_USAGE_PAGES_MAX = 50;

/** Cloudflare's Durable Object namespace list answers at most this many per page. */
const NAMESPACE_PAGE = 1000;
const NAMESPACE_PAGES_MAX = 200;
/** The dispatch namespace's script list: scripts per page (Cloudflare's ceiling) and the pages one read follows. */
const SCRIPT_PAGE = 1000;
const SCRIPT_PAGES_MAX = 50;
/** A day's script count is read from the namespace as it is now, so only a day this recent gets one. */
const SCRIPT_COUNT_FRESH_DAYS = 2;

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;


/**
 * The names of every script a Workers for Platforms dispatch namespace holds, from Cloudflare's own
 * list (the cost rollup's per-tenant split and the daily reconciliation against the catalog read it).
 * Cloudflare pages it by cursor, 1,000 at a time. Needs a token with Workers Scripts Read.
 */
export async function listDispatchScripts(opts: {
  accountId: string;
  apiToken: string;
  namespace: string;
  /** What the list is asked with: a plain `fetch`, or the platform's `globalFetch` (a connector response). */
  fetch?: (input: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
}): Promise<string[]> {
  const send = opts.fetch ?? ((input: string, init: { headers: Record<string, string> }) => fetch(input, init));
  const out: string[] = [];
  const seen = new Set<string>();
  let cursor = '';
  for (let page = 0; page < SCRIPT_PAGES_MAX; page += 1) {
    const res = await send(
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/workers/dispatch/namespaces/${encodeURIComponent(opts.namespace)}/scripts?per_page=${SCRIPT_PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      { headers: { authorization: `Bearer ${opts.apiToken}` } },
    );
    const text = await res.text();
    if (!res.ok) throw new Error(`Cloudflare dispatch namespace script list failed: HTTP ${res.status} ${text.slice(0, 200)}`);
    const body = JSON.parse(text) as { result?: Array<{ id?: unknown }>; result_info?: { cursor?: unknown } };
    const rows = body.result ?? [];
    let added = 0;
    for (const r of rows) {
      if (typeof r.id !== 'string' || !r.id || seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r.id);
      added += 1;
    }
    const next = typeof body.result_info?.cursor === 'string' ? body.result_info.cursor : '';
    // Done on a short page, or one that adds nothing new (a cursor that does not advance).
    if (rows.length < SCRIPT_PAGE || added === 0 || next === '' || next === cursor) return out;
    cursor = next;
  }
  throw new Error(`Cloudflare dispatch namespace script list holds more than ${SCRIPT_PAGES_MAX} pages`);
}

/**
 * {@link listDispatchScripts}, held to Cloudflare's own count of the namespace (`script_count`), read
 * before and after the list. The list alone cannot tell its end from a page cut short, and a caller that
 * acts on a name being ABSENT needs to know. Throws unless both counts are there, are over zero, and
 * equal the names listed; an upload or a delete during the read is refused too, and asked again.
 */
export async function listAllDispatchScripts(opts: Parameters<typeof listDispatchScripts>[0]): Promise<string[]> {
  const send = opts.fetch ?? ((input: string, init: { headers: Record<string, string> }) => fetch(input, init));
  const counted = async (): Promise<number> => {
    const res = await send(
      `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/workers/dispatch/namespaces/${encodeURIComponent(opts.namespace)}`,
      { headers: { authorization: `Bearer ${opts.apiToken}` } },
    );
    const text = await res.text();
    if (!res.ok) throw new Error(`Cloudflare dispatch namespace read failed: HTTP ${res.status} ${text.slice(0, 200)}`);
    const count = (JSON.parse(text) as { result?: { script_count?: unknown } | null }).result?.script_count;
    if (typeof count !== 'number' || !(count > 0)) throw new Error('Cloudflare gave no script count for the dispatch namespace');
    return count;
  };
  const before = await counted();
  const names = await listDispatchScripts(opts);
  const after = await counted();
  if (names.length !== before || names.length !== after) {
    throw new Error(`Cloudflare listed ${names.length} scripts and counted ${before} before and ${after} after: the list is not whole, or the namespace is changing`);
  }
  return names;
}

/**
 * The Cloudflare cost rollup's reader (#3316, #3311): one closed UTC day of the billed Workers and
 * Durable Objects analytics, as Cloudflare reports them, for the platform sweep to attribute
 * through the directory. Three GraphQL datasets, each read in keyset pages:
 *
 * - `workersInvocationsAdaptive` per script: CPU time, with its 95% interval (sampled);
 * - `durableObjectsInvocationsAdaptiveGroups` per (namespace, script): requests, each RPC call and
 *   each alarm, with its 95% interval (sampled);
 * - `durableObjectsPeriodicGroups` per (namespace, object): rows read and written, storage write
 *   units, duration in GB-s (an aggregate, not a sample), and the name the object was created with,
 *   which attributes a tenant's own object in a platform script (`object`). An object's id is
 *   derived from its name, so asking for it adds no group.
 *
 * And, for a day Cloudflare still keeps container usage for (`CONTAINER_USAGE_RETENTION_DAYS`,
 * far fewer than the other datasets' 90), `containersUsageAdaptiveGroups` per (application,
 * instance): vCPU-seconds, provisioned memory and disk in byte-seconds, bytes sent, with the
 * tenant and app labels the platform set when it started the container (`containerLabels`). An
 * older day is read without them: asking would refuse the whole day.
 *
 * Plus Cloudflare's namespace list, which is the only thing that says which class a namespace
 * holds, so a ScopeDO is told from a ConfigDO, IdentityDO or SweeperDO. It is read once per reader,
 * and the sweep builds one reader per pass, so a pass that reads several days lists it once.
 *
 * And R2 (#3316), for a day inside `R2_ANALYTICS_DAYS`: `r2StorageAdaptiveGroups` per bucket, the
 * day's peak payload and metadata bytes, and `r2OperationsAdaptiveGroups` per (bucket, action), the
 * requests. Operations are one page: paging on the bucket alone would skip the rest of a bucket's
 * actions at a page's edge, so a full page (`COST_USAGE_PAGE` bucket-and-action pairs, about 2,000
 * active buckets at five actions each) is refused. An R2 read that fails leaves the day without R2,
 * and so without its `r2_read` marker, and never fails the day: the sweep reads R2 alone for it again
 * (`readR2`, the reader's `r2`) while it is inside the window, and until then the day's R2 reads as
 * not read, never as none.
 *
 * The token needs Account Analytics Read (the GraphQL datasets, R2's included, so R2 needs no new
 * permission) and Workers Scripts Read (the namespace list). Every number is the account's, so the reader belongs only to the environment
 * whose directory can attribute it: one control plane per account.
 */
export function createCloudflareUsageDayReader(opts: {
  accountId: string;
  apiToken: string;
  /** Injected for a test; the runtime's fetch otherwise, called as a plain function. */
  fetch?: FetchFn;
  /** Rows per GraphQL page. Default `COST_USAGE_PAGE`, Cloudflare's ceiling; a test pages with fewer. */
  pageSize?: number;
  /** The clock container usage's retention is judged against. `Date.now` otherwise. */
  now?: () => number;
  /**
   * #3358: also read each day's Workers observability volume (`createObservabilityVolumeReader`)
   * while the whole day is inside the telemetry's retention. Off unless the host turns it on: it
   * adds telemetry reads to the cost pass, and needs a permission the telemetry query endpoint
   * accepts (`Workers Observability Write` or `Observability Write`, per Cloudflare's API reference).
   */
  observabilityVolume?: boolean;
  /**
   * The dispatch namespace whose scripts are counted into each day (`dispatchScripts`) and, for a day
   * read within `SCRIPT_COUNT_FRESH_DAYS` of now, listed per script (`scripts`, the per-tenant split,
   * `wfp_script_days`). Unset: neither. The list is the namespace as it is now. A failed list leaves the
   * day without them and never fails the day.
   */
  dispatchNamespace?: string;
}): ((day: string) => Promise<CloudflareUsageDay>) & { r2: (day: string) => Promise<NonNullable<CloudflareUsageDay['r2']>> } {
  const now = opts.now ?? Date.now;
  const volumeOf = opts.observabilityVolume
    ? createObservabilityVolumeReader({ accountId: opts.accountId, apiToken: opts.apiToken, ...(opts.fetch ? { fetch: opts.fetch } : {}) })
    : null;
  const pageSize = opts.pageSize ?? COST_USAGE_PAGE;
  const send: FetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
  const headers = { authorization: `Bearer ${opts.apiToken}`, 'content-type': 'application/json' };
  let namespaces: Promise<CloudflareUsageDay['namespaces']> | undefined;

  const graphql = async (query: string, variables: Record<string, string>): Promise<Array<Record<string, unknown>>> => {
    const res = await send(GRAPHQL_URL, { method: 'POST', headers, body: JSON.stringify({ query, variables }) });
    const text = await res.text();
    if (!res.ok) throw new Error(`Cloudflare GraphQL Analytics failed: HTTP ${res.status} ${text.slice(0, 200)}`);
    const body = JSON.parse(text) as {
      data?: { viewer?: { accounts?: Array<{ rows?: Array<Record<string, unknown>> }> } } | null;
      errors?: Array<{ message?: string }> | null;
    };
    if (body.errors && body.errors.length > 0) {
      throw new Error(`Cloudflare GraphQL Analytics refused the read: ${String(body.errors[0]?.message ?? 'unknown error').slice(0, 200)}`);
    }
    const rows = body.data?.viewer?.accounts?.[0]?.rows;
    if (!Array.isArray(rows)) throw new Error('Cloudflare GraphQL Analytics answered without the dataset');
    return rows;
  };

  // Every row of one dataset for the day, paged on its grouping key in ascending order. A day that
  // does not end inside the page bound throws: a part of a day is never handed on as the whole.
  // The first page has no lower bound at all: a row whose key is the empty string sorts first, and a
  // `_gt: ""` would leave it out of the day without a word. Every later page is `_gt` the last name,
  // which strictly advances, so an empty name ends a page (only when the page holds that row alone) without
  // a loop and without a row read twice.
  const pages = async (dataset: string, key: string, fields: string, day: string) => {
    const query = (first: boolean) => `query CostRollup($account: String!, $day: Date!${first ? '' : ', $after: String!'}) {
      viewer { accounts(filter: { accountTag: $account }) {
        rows: ${dataset}(limit: ${pageSize}, filter: { date: $day${first ? '' : `, ${key}_gt: $after`} }, orderBy: [${key}_ASC]) { ${fields} }
      } }
    }`;
    const all: Array<Record<string, unknown>> = [];
    let after = '';
    for (let page = 0; page < COST_USAGE_PAGES_MAX; page += 1) {
      const rows = await graphql(query(page === 0), page === 0 ? { account: opts.accountId, day } : { account: opts.accountId, day, after });
      all.push(...rows);
      if (rows.length < pageSize) return all;
      const last = (rows.at(-1)?.['dimensions'] as Record<string, unknown> | undefined)?.[key];
      if (typeof last !== 'string') throw new Error(`Cloudflare GraphQL Analytics answered a ${dataset} page without its ${key}`);
      after = last;
    }
    throw new Error(`Cloudflare GraphQL Analytics: ${dataset} for ${day} holds more than ${COST_USAGE_PAGES_MAX} pages`);
  };

  const listNamespaces = async (): Promise<CloudflareUsageDay['namespaces']> => {
    const out: CloudflareUsageDay['namespaces'] = [];
    for (let page = 1; page <= NAMESPACE_PAGES_MAX; page += 1) {
      const res = await send(
        `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/workers/durable_objects/namespaces?per_page=${NAMESPACE_PAGE}&page=${page}`,
        { headers: { authorization: headers.authorization } },
      );
      const text = await res.text();
      if (!res.ok) throw new Error(`Cloudflare Durable Object namespace list failed: HTTP ${res.status} ${text.slice(0, 200)}`);
      const body = JSON.parse(text) as { result?: Array<{ id?: unknown; script?: unknown; class?: unknown }> };
      const rows = body.result ?? [];
      for (const r of rows) {
        if (typeof r.id !== 'string' || !r.id) continue;
        out.push({
          id: r.id,
          script: typeof r.script === 'string' && r.script ? r.script : null,
          class: typeof r.class === 'string' && r.class ? r.class : null,
        });
      }
      if (rows.length < NAMESPACE_PAGE) return out;
    }
    throw new Error(`Cloudflare Durable Object namespace list holds more than ${NAMESPACE_PAGES_MAX} pages`);
  };

  // The namespace's script names, once per reader.
  let scriptList: Promise<NonNullable<CloudflareUsageDay['scripts']>> | undefined;
  // The other environment's namespace, by the rule the wrangler configs use: `<namespace>-test`. An
  // environment whose own namespace already ends so has no other to read.
  const otherNamespace = opts.dispatchNamespace && !opts.dispatchNamespace.endsWith('-test') ? `${opts.dispatchNamespace}-test` : null;
  let otherScriptList: Promise<NonNullable<CloudflareUsageDay['scripts']>> | undefined;
  const listScripts = async (namespace: string): Promise<NonNullable<CloudflareUsageDay['scripts']>> =>
    (await listDispatchScripts({ accountId: opts.accountId, apiToken: opts.apiToken, namespace, fetch: send })).map((script) => ({ script }));

  const num = (v: unknown): number => {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`Cloudflare GraphQL Analytics answered a figure that is not a count: ${JSON.stringify(v)}`);
    return n;
  };
  // A 95% interval when Cloudflare calls it valid; nothing otherwise, never a made-up one.
  const interval = (c: unknown): { lower?: number; upper?: number } => {
    const ci = c as { lower?: unknown; upper?: unknown; isValid?: unknown } | undefined;
    if (!ci || ci.isValid !== true || typeof ci.lower !== 'number' || typeof ci.upper !== 'number') return {};
    return { lower: Math.max(0, ci.lower), upper: Math.max(0, ci.upper) };
  };
  const label = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
  // A name Cloudflare answered empty is counted under a label no real name can be, never dropped or refused.
  const named = (v: unknown): string => label(v) ?? COST_UNNAMED_LABEL;
  const at = (row: Record<string, unknown>, ...path: string[]): unknown =>
    path.reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), row);

  // R2 (#3316): each bucket's peak bytes of the day, and its requests per action in one page.
  const readR2 = async (day: string): Promise<NonNullable<CloudflareUsageDay['r2']>> => {
    const storage = await pages('r2StorageAdaptiveGroups', 'bucketName', 'max { payloadSize metadataSize } dimensions { bucketName }', day);
    const operations = await graphql(
      `query CostRollupR2($account: String!, $day: Date!) {
        viewer { accounts(filter: { accountTag: $account }) {
          rows: r2OperationsAdaptiveGroups(limit: ${COST_USAGE_PAGE}, filter: { date: $day }, orderBy: [bucketName_ASC]) { sum { requests } dimensions { bucketName actionType } }
        } }
      }`,
      { account: opts.accountId, day },
    );
    if (operations.length >= COST_USAGE_PAGE) throw new Error(`r2OperationsAdaptiveGroups for ${day} fills a page of ${COST_USAGE_PAGE}`);
    // Counted as class A, the dearer, until the lists name it: said once per day, so they can be kept current.
    const unlisted = new Set(
      operations
        .map((r) => String(at(r, 'dimensions', 'actionType') ?? ''))
        .filter((a) => !R2_CLASS_A_ACTIONS.has(a) && !R2_CLASS_B_ACTIONS.has(a) && !R2_FREE_ACTIONS.has(a)),
    );
    if (unlisted.size > 0) console.warn(JSON.stringify({ substrat: 'cost-rollup.r2-unlisted-action', day, actions: [...unlisted] }));
    return {
      storage: storage.map((r) => ({
        bucket: label(at(r, 'dimensions', 'bucketName')) ?? R2_ACCOUNT_BUCKET,
        payloadBytes: num(at(r, 'max', 'payloadSize') ?? 0),
        metadataBytes: num(at(r, 'max', 'metadataSize') ?? 0),
      })),
      operations: operations.map((r) => ({
        bucket: label(at(r, 'dimensions', 'bucketName')) ?? R2_ACCOUNT_BUCKET,
        actionType: label(at(r, 'dimensions', 'actionType')) ?? R2_UNNAMED_ACTION,
        requests: num(at(r, 'sum', 'requests')),
      })),
    };
  };

  const readDay = async (day: string): Promise<CloudflareUsageDay> => {
    if (!utcDay.safeParse(day).success) {
      throw new Error(`cost rollup: refusing a day that is not a UTC day: ${JSON.stringify(day)}`);
    }
    const workers = await pages(
      'workersInvocationsAdaptive',
      'scriptName',
      'sum { cpuTimeUs } confidence(level: 0.95) { sum { cpuTimeUs { lower upper isValid } } } dimensions { scriptName }',
      day,
    );
    const invocations = await pages(
      'durableObjectsInvocationsAdaptiveGroups',
      'namespaceId',
      'sum { requests } confidence(level: 0.95) { sum { requests { lower upper isValid } } } dimensions { namespaceId scriptName }',
      day,
    );
    const objects = await pages(
      'durableObjectsPeriodicGroups',
      'objectId',
      'sum { rowsRead rowsWritten storageWriteUnits duration } dimensions { namespaceId objectId name }',
      day,
    );
    // Cloudflare refuses a container read reaching further back than it keeps them, so an older
    // day is read without the dataset, never refused for it.
    const oldestContainerDay = new Date(now() - CONTAINER_USAGE_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
    const containers =
      day >= oldestContainerDay
        ? await pages(
            'containersUsageAdaptiveGroups',
            'instanceId',
            `sum { cpuTimeSec allocatedMemory allocatedDisk txBytes } dimensions { instanceId applicationId tenant: label(name: "${CONTAINER_TENANT_LABEL}") app: label(name: "${CONTAINER_APP_LABEL}") }`,
            day,
          )
        : null;
    // #3358: only a day the telemetry still holds whole, so a part of a day is never read as all of it.
    const oldestVolumeDay = new Date(now() - (OBSERVABILITY_RETENTION_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
    const volume = volumeOf !== null && day >= oldestVolumeDay ? await volumeOf(day) : null;
    if (volume !== null && 'saturated' in volume) {
      console.error(JSON.stringify({ substrat: 'cost-rollup.observability-saturated', day }));
    }
    const oldestScriptDay = new Date(now() - SCRIPT_COUNT_FRESH_DAYS * 86_400_000).toISOString().slice(0, 10);
    const scriptsNow = opts.dispatchNamespace
      ? await (scriptList ??= listScripts(opts.dispatchNamespace)).catch((err: unknown) => {
          scriptList = undefined;
          console.warn('cost-rollup: the dispatch script list was not read:', err instanceof Error ? err.message : String(err));
          return null;
        })
      : null;
    const scripts = scriptsNow !== null && day >= oldestScriptDay ? scriptsNow : null;
    // Read only beside our own list, so a name in both can be left unknown; a failed read leaves the day without it.
    const otherScripts =
      scripts !== null && otherNamespace !== null
        ? await (otherScriptList ??= listScripts(otherNamespace)).catch((err: unknown) => {
            otherScriptList = undefined;
            console.warn('cost-rollup: the other environment\'s script list was not read:', err instanceof Error ? err.message : String(err));
            return null;
          })
        : null;
    namespaces ??= listNamespaces().catch((err: unknown) => {
      // A failed list is not kept: the next day's read asks again.
      namespaces = undefined;
      throw err;
    });
    const dispatchScripts = scriptsNow === null ? null : scriptsNow.length;
    // Only a day R2's analytics still answer for; an older one is read without R2, and says so.
    const oldestR2Day = new Date(now() - R2_ANALYTICS_DAYS * 86_400_000).toISOString().slice(0, 10);
    const r2 =
      day >= oldestR2Day
        ? await readR2(day).catch((err: unknown) => {
            console.warn(JSON.stringify({ substrat: 'cost-rollup.r2-not-read', day, error: err instanceof Error ? err.message : String(err) }));
            return null;
          })
        : null;
    return cloudflareUsageDay.parse({
      day,
      workers: workers.map((r) => ({
        script: named(at(r, 'dimensions', 'scriptName')),
        cpuTimeUs: num(at(r, 'sum', 'cpuTimeUs')),
        ...interval(at(r, 'confidence', 'sum', 'cpuTimeUs')),
      })),
      doInvocations: invocations.map((r) => ({
        namespaceId: named(at(r, 'dimensions', 'namespaceId')),
        script: named(at(r, 'dimensions', 'scriptName')),
        requests: num(at(r, 'sum', 'requests')),
        ...interval(at(r, 'confidence', 'sum', 'requests')),
      })),
      doObjects: objects.map((r) => ({
        namespaceId: named(at(r, 'dimensions', 'namespaceId')),
        objectId: named(at(r, 'dimensions', 'objectId')),
        ...(label(at(r, 'dimensions', 'name')) !== null ? { name: label(at(r, 'dimensions', 'name'))! } : {}),
        rowsRead: num(at(r, 'sum', 'rowsRead')),
        rowsWritten: num(at(r, 'sum', 'rowsWritten')),
        storageWriteUnits: num(at(r, 'sum', 'storageWriteUnits')),
        duration: num(at(r, 'sum', 'duration')),
      })),
      namespaces: await namespaces,
      ...(containers === null
        ? {}
        : {
            containers: containers.map((r) => ({
              applicationId: named(at(r, 'dimensions', 'applicationId')),
              instanceId: named(at(r, 'dimensions', 'instanceId')),
              // Cloudflare answers an absent label as an empty string.
              tenant: label(at(r, 'dimensions', 'tenant')),
              app: label(at(r, 'dimensions', 'app')),
              cpuTimeSec: num(at(r, 'sum', 'cpuTimeSec')),
              allocatedMemory: num(at(r, 'sum', 'allocatedMemory')),
              allocatedDisk: num(at(r, 'sum', 'allocatedDisk')),
              txBytes: num(at(r, 'sum', 'txBytes')),
            })),
          }),
      ...(scripts === null ? {} : { scripts }),
      ...(otherScripts === null ? {} : { otherEnvironmentScripts: otherScripts }),
      ...(volume !== null && 'rows' in volume ? { observability: volume.rows } : {}),
      ...(dispatchScripts !== null ? { dispatchScripts } : {}),
      ...(r2 !== null ? { r2 } : {}),
    });
  };
  return Object.assign(readDay, {
    r2: (day: string) => {
      if (!utcDay.safeParse(day).success) return Promise.reject(new Error(`cost rollup: refusing a day that is not a UTC day: ${JSON.stringify(day)}`));
      return readR2(day);
    },
  });
}

/**
 * The router dataset's name, checked before it is spliced into SQL. It is an IDENTIFIER,
 * not a bound value — it cannot be quoted into place, so the only defence is refusing
 * anything that is not a bare name. Checked per query rather than at construction so a
 * mistyped var costs the tenant routes a 500 instead of taking every other observability
 * read down with it.
 */
function aeDataset(dataset: string): string {
  if (!AE_DATASET_NAME.test(dataset)) {
    // Shared by the router's dataset and the connector-call dataset (#1691), so it names
    // neither setting — the value it refused says which one is wrong.
    throw new Error(
      `observability: refusing an Analytics Engine dataset name that is not a bare identifier: ${JSON.stringify(dataset)}`,
    );
  }
  return dataset;
}

/**
 * A dimension value quoted for Analytics Engine SQL. The SQL is built in a string and the
 * value arrives from a session, so this is a whitelist rather than a quote-doubling dance:
 * ids are opaque ULIDs and slugs, and anything that is not shaped like one is not an id
 * and has no business reaching the query.
 */
/** What {@link aeLiteral} admits. */
const AE_LITERAL = /^[A-Za-z0-9_\-./]{1,128}$/;

function aeLiteral(v: string): string {
  if (!AE_LITERAL.test(v)) {
    throw new Error('observability: refusing a dimension value with unexpected characters');
  }
  return `'${v}'`;
}

/** An Analytics Engine blob as a facet value: an unwritten blob is `''`, which is `null` here. */
function blank(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

/** AE returns aggregate sums as STRINGS (they are 64-bit), quantiles as numbers. */
function aeNum(v: unknown): number {
  return typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : 0;
}

/**
 * An Analytics Engine DateTime (`2026-09-08 11:00:00`, no zone designator, UTC) as the
 * ISO instant the seam promises. Null when the value is not a timestamp at all.
 */
function aeInstant(v: unknown): string | null {
  if (typeof v !== 'string' || v === '') return null;
  const iso = v.includes('T') ? v : v.replace(' ', 'T');
  return /(Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : `${iso}Z`;
}

/** The hostname of a URL, or null when it does not parse — never throws into a report. */
function hostOf(full: string | null): string | null {
  if (!full) return null;
  try {
    return new URL(full).hostname;
  } catch {
    return null;
  }
}
