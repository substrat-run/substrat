/**
 * One structured log line per invocation, carrying the two dimensions Cloudflare
 * structurally cannot record: which TENANT and which SCOPE a request belonged to
 * (`docs/architecture/observability.md` §4.2/§4.3).
 *
 * ## Why this exists at all
 *
 * Observability is keyed on the deployed unit — a worker script — and one vertical's
 * script serves every tenant that installed it. That makes script-grain data safe for
 * staff and for the vertical's builder, and unsafe for an installer: their own numbers
 * are inseparable from everyone else's (§3). The router already stamps `tenantId` on the
 * datapoints and log lines IT emits, which is why tenant-keyed *metrics* need no code in
 * this package. Logs are the other half, and the router cannot supply it: a trace does
 * not cross the dispatch hop. Verified against production — a router line's `traceId`
 * reaches `substrat-control-plane` (a service binding) but never the dispatched vertical,
 * and every vertical event is a trace of exactly one event. There is nothing to join on,
 * so the line has to be emitted on this side.
 *
 * ## What it makes possible that nothing else does
 *
 * A vertical's successful request emits NO log event whatsoever — the host logs only on a
 * platform fault, and the scope host logs nothing at all. So before this middleware, a
 * vertical's entire log presence was its crashes. The stamped line is therefore not only
 * the correlation key; it is the thing that makes a tenant-facing log view have any rows.
 *
 * ## The correlation contract
 *
 * Every log line emitted during one invocation shares `$metadata.requestId`, so a reader
 * resolves a tenant's lines in two phases: filter on `tenantId` to find the invocations,
 * then fetch every line sharing their request ids. That is what attributes a vertical's
 * OWN `console.log` output — which carries no tenant of its own — to the tenant whose
 * request produced it.
 *
 * The inverse of that contract is a rule, not an optimisation: a line with no `tenantId`
 * is never shown to a tenant (§4.3). An un-routed local invocation has no asserted
 * headers and therefore emits no line — there is no tenant it could be attributed to, and
 * inventing one is the only way this could ever leak.
 *
 * ## The tenant is a VERIFIED assertion, never a header
 *
 * Which is why the line is written from `readRoutedNode`'s answer and not from
 * `headers.get('x-substrat-tenant')`. The two look interchangeable — behind the router
 * they are — and they are not, for exactly the reason #966 made `readRoutedNode` itself
 * fail closed: K-26's boundary is that a vertical's script has no public route, and that
 * is a DEPLOYMENT fact, with `workers.dev` on by default. Reading the header directly
 * meant anyone who could reach the script could name any tenant they liked and have the
 * line filed under it — a request the vertical then refuses with a 400, since `nodeFor`
 * does verify, while this middleware's `finally` had already written the forged line.
 *
 * That is not a cosmetic wrong row. The read path uses the stamped line as PROOF that an
 * invocation was a given tenant's, and admits that invocation's other log lines — which
 * carry no tenant of their own — into that tenant's view on the strength of it. A forged
 * stamp is therefore a way to put chosen text on somebody else's dashboard. So the same
 * verification the vertical does for its own routing happens here, with the same secret
 * and the same dev opt-out, and a failed one writes nothing at all.
 */
import { AUTH_DIAGNOSTICS_KEY, tallyAuthCheck, type AuthDiagnosticsSink, type AuthRecording } from '@substrat-run/contracts/auth-diagnostics';

// The subpath, not the root: this module is bundled into every vertical's upload (the
// platform entry, #1893), and the root carries every schema in the vocabulary.
// The same holds for the kernel, whose two zero-import subpaths this reaches it through.
import {
  encodeInvocationRecord,
  FIELD_COVERAGE_HEADER,
  INVOCATION_RECORD_FIELD_MAX,
  INVOCATION_RECORD_HEADER,
  invocationLevelOf,
  nextTraceparent,
  parentRequestIdOf,
  REQUEST_ID_HEADER,
  TRACEPARENT_HEADER,
  traceIdOf,
} from '@substrat-run/contracts/invocation-record';
import { decodedPath } from '@substrat-run/contracts/path-normal-form';
import { SCOPE_MOVED_HEADER } from '@substrat-run/contracts/wire-headers';
import { forgetTraceStart, installedTraceSink, markTraceStart } from '@substrat-run/contracts/trace-sink';
import type { EmittedReport, ScopeStoreStubOptions } from '@substrat-run/kernel';
import {
  entityTypesOf,
  invocationLine,
  processStatesOf,
  STORE_CALL_LOG_CAP,
  STORE_CALL_SINK_KEY,
  tallyStoreCall,
  type McpLine,
  type OutputFieldsReport,
  type ReadLine,
  type StoreCallSinkSlot,
  type StoreCallTally,
} from '@substrat-run/kernel/invocation-line';
import { ulid } from '@substrat-run/kernel/ulid';
import { installOutboundRecorder, markRequestStart, type OutboundRecording } from './outbound-calls.js';
import { readRoutedNode, ROUTED_ID, RouterAssertionError } from './routed-node.js';
import type { HeaderReader } from './routed-node.js';

// The line's grammar stays in the kernel, whose scope host writes the async lines with it
// (#1901); exported here too, beside the middleware that writes the request line.
export type { InvocationLogLine, OutputFieldsReport } from '@substrat-run/kernel/invocation-line';

/**
 * The per-request store key the middleware parks its {@link InvocationRecord} under (#1746).
 * A published name, like `substratInvocationId`: `mountOperations` reads it in another
 * package, and a vertical's own routes may fill it in too.
 */
export const INVOCATION_RECORD_KEY = 'substratInvocationRecord';

/**
 * What the handler chain learns about a request that the middleware cannot see from
 * outside it (#1746): which operation ran, who it ran as, how it failed, and what it
 * touched. The middleware creates one per request, hands it down through the context, and
 * writes whatever was filled in when the request ends.
 *
 * Mutable on purpose. The alternative was reading several context keys back in the
 * `finally`, which would add a `get` to the structural context below and make every field
 * a string-keyed lookup; one object handed down and written back is the smaller seam.
 *
 * Every field is optional, and an unfilled one is written as `null`: a custom route that
 * never reaches an operation is still logged, it just has nothing to say about these.
 */
export interface InvocationRecord extends StoreCallTally, OutboundRecording, AuthRecording {
  /** The operation name `mountOperations` dispatched to. */
  operation?: string;
  /** The `errorCode` a failed call was classified with, when the kernel's vocabulary names it. */
  problemCode?: string;
  /** The kind of subject the stub acted as — `ScopeStub.subjectKind`. */
  principalKind?: string;
  /** What the operation itself emitted — `InvokeOptions.onEmitted`. */
  emitted?: EmittedReport;
  /** #4361: what each read of a batch came to. Written by `POST <base>/reads` alone. */
  reads?: readonly ReadLine[];
  /** #4841: what an MCP request asked for. Written by the MCP endpoint alone. */
  mcp?: McpLine;
  /** #2762: the `ctx.log` lines the operation call wrote — `InvokeOptions.onLogLines`. */
  logLines?: number;
  /**
   * #2762: the route that answered — written by the middleware itself ({@link nameRoute}),
   * never by a vertical: the `path` facet is bounded to the route table only while nothing
   * else can put a value here. Read-only to the type, and overwritten at run time.
   */
  readonly route?: string | undefined;
  /**
   * #1331: which of the operation's DECLARED output fields its response carried. Filled
   * only on a request the router armed the walk for ({@link fieldCoverageArmed}), and absent
   * otherwise — never an empty report, so "not walked" cannot read as "returned nothing".
   */
  outputFields?: OutputFieldsReport;
  /*
   * #2245: `storeCalls` and `storeCallsDropped` (from `StoreCallTally`) — the store calls
   * made during this request. Filled with no help from the vertical: the request runs in
   * an `AsyncLocalStorage` holding this record ({@link runRecording}), and a
   * store stub reads it from there (RFC §6).
   *
   * #2192: `outboundCalls` and `outboundCallsDropped` (from `OutboundRecording`) — the
   * `fetch` calls made during this request, recorded the same way by the platform's wrapped
   * `fetch` (`outbound-calls.ts`).
   */
}

export { STORE_CALL_LOG_CAP };

/**
 * An explicit observer for `getScopeStore`'s last argument (#2245): the calls go on
 * `record` rather than on the request now running. Not needed for the line — the
 * request's own record is found without it — and a passed observer wins over it.
 *
 * It carries no authority. It appends `{ binding, operation, outcome, durationMs }`
 * and nothing else. Past {@link STORE_CALL_LOG_CAP} calls are counted, not named.
 */
export function scopeStoreInvocationObserver(record: InvocationRecord): ScopeStoreStubOptions {
  return { onStoreCall: (report) => tallyStoreCall(record, report) };
}

/** `AsyncLocalStorage`, typed structurally so this module imports no `node:*`. */
export interface AsyncLocalStorageLike<T> {
  run<R>(store: T, fn: () => R): R;
  getStore(): T | undefined;
}
export type AsyncLocalStorageClass = new <T>() => AsyncLocalStorageLike<T>;

/** What the request's `AsyncLocalStorage` holds: the record its calls are tallied on. */
type RecordingTally = StoreCallTally & OutboundRecording & AuthRecording;

/**
 * The slot a request's store calls are reached through, plus the `run` that fills it.
 * `recording` (#2192) is the same record, for the outbound recorder; optional because a slot
 * installed by an older copy of this module has none, and its requests then record no calls.
 */
interface StoreCallSlot extends StoreCallSinkSlot {
  /**
   * #2192: `invocationId` is the request's own, for a peer call to hand on. A slot that predates
   * it ignores the argument.
   */
  run<R>(tally: RecordingTally, fn: () => R, invocationId?: string, traceparent?: string): R;
  recording?(): OutboundRecording | undefined;
}

/**
 * Node's `AsyncLocalStorage`, when this runtime offers it without an import: node (the
 * local dev server, the pure adapter, tests) and workerd with `nodejs_compat`. A static
 * `node:async_hooks` import would break the build of a vertical with no compat flag,
 * which bundles this module too.
 */
function builtinAsyncLocalStorage(): AsyncLocalStorageClass | undefined {
  try {
    const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
    const mod = proc?.getBuiltinModule?.('node:async_hooks') as { AsyncLocalStorage?: unknown } | undefined;
    return typeof mod?.AsyncLocalStorage === 'function' ? (mod.AsyncLocalStorage as AsyncLocalStorageClass) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The one store-call slot of this isolate (#2245), installed on first use under
 * `Symbol.for(STORE_CALL_SINK_KEY)` — the key the kernel's stubs read. Shared by the
 * platform entry's copy of this module and the vertical's own: whichever runs first
 * installs it, and the other reuses it, so there is one storage and one current record.
 * `undefined` when no `AsyncLocalStorage` is to be had: the line then names no calls.
 */
function storeCallSlot(provided: AsyncLocalStorageClass | undefined): StoreCallSlot | undefined {
  try {
    const g = globalThis as unknown as Record<symbol, Partial<StoreCallSlot> | undefined>;
    const key = Symbol.for(STORE_CALL_SINK_KEY);
    const existing = g[key];
    if (typeof existing?.run === 'function' && typeof existing.current === 'function') return existing as StoreCallSlot;
    const Als = provided ?? builtinAsyncLocalStorage();
    if (!Als) return undefined;
    const storage = new Als<{ tally: RecordingTally; invocationId: string | undefined; traceparent?: string | undefined }>();
    const slot: StoreCallSlot = {
      current() {
        const tally = storage.getStore()?.tally;
        return tally ? (call) => tallyStoreCall(tally, call) : undefined;
      },
      invocationId: () => storage.getStore()?.invocationId,
      traceparent: () => storage.getStore()?.traceparent,
      run: (tally, fn, invocationId, traceparent) => storage.run({ tally, invocationId, traceparent }, fn),
      recording: () => storage.getStore()?.tally,
    };
    g[key] = slot;
    return slot;
  } catch {
    return undefined;
  }
}

/** #2192: the recording of the request now running, read from the isolate's slot at call time. */
function currentRecording(): OutboundRecording | undefined {
  const slot = (globalThis as unknown as Record<symbol, Partial<StoreCallSlot> | undefined>)[Symbol.for(STORE_CALL_SINK_KEY)];
  return typeof slot?.recording === 'function' ? slot.recording() : undefined;
}

/**
 * Run a request's handler with its record current (#2245, RFC §6), so a store call made
 * while it runs lands on this request's line with no observer from the vertical — and, since
 * #2192, so does every outbound `fetch` (the recorder is put in front of `fetch` here, once
 * per isolate). With no `AsyncLocalStorage` available the handler simply runs.
 */
function runRecording<R>(stamp: InvocationStamp, started: number, provided: AsyncLocalStorageClass | undefined, fn: () => R): R {
  const slot = storeCallSlot(provided);
  if (!slot) return fn();
  // Resolve the current record at each check: providers may be cached and requests overlap.
  // Read the shared slot rather than closing over this invocation or this package copy.
  try {
    const authSink: AuthDiagnosticsSink = {
      record(check) {
        const record = currentRecording() as RecordingTally | undefined;
        if (record) tallyAuthCheck(record, check);
      },
    };
    (globalThis as Record<symbol, unknown>)[AUTH_DIAGNOSTICS_KEY] = authSink;
  } catch {
    // An unavailable diagnostic slot must not prevent the request from running.
  }
  markRequestStart(stamp.record, started);
  installOutboundRecorder(currentRecording);
  return slot.run(stamp.record, fn, stamp.invocationId, stamp.traceparent);
}

/**
 * The middleware's context, taken STRUCTURALLY — the line is not tied to a web framework,
 * not even for a type. The shape below is the subset of a Hono context this reads, so
 * `app.use('*', invocationLog())` type-checks inside a vertical without this module
 * knowing which framework that vertical chose. Same posture as `vertical-host` taking
 * its scope host as `VerticalScopeHost` rather than importing a concrete adapter: the
 * seam is the shape, not the vendor.
 *
 * This line belongs with the router-assertion family (`readRoutedNode`,
 * `assertPlatformCall`) — the code that reads what the router asserted about a request —
 * because it is the same family seen from the other end: it writes that assertion down so
 * a reader can find it again. The family moved here from the kernel (#1978); this package
 * keeps its AI SDK behind the `./model` subpath, so a vertical importing this from its root
 * bundles none of it.
 */
export interface InvocationLogContext<Env = unknown> {
  req: { method: string; raw: { url: string; headers: HeaderReader } };
  res?: { status: number };
  /**
   * #2192: sets a header on the response — Hono's `c.header`, which after the handler has
   * answered rewrites `c.res` to carry it, an immutable response included. Optional like
   * `set`: a context without it answers without the request id header.
   */
  header?: (name: string, value: string) => void;
  /**
   * The framework's per-request store (#1237). Hono's `Context` has one; the type is
   * structural and narrow on purpose, so it is declared optional — a caller that does
   * not provide it simply gets no invocation id on the scope's events, which reads as
   * unrecorded exactly like every other absent stamp.
   */
  set?: {
    (key: 'substratInvocationId', value: string): void;
    /** #1746: the record the handler chain fills in. See {@link InvocationRecord}. */
    (key: typeof INVOCATION_RECORD_KEY, value: InvocationRecord): void;
  };
  /** The worker's bindings — read ONLY through the options below, never otherwise. */
  env: Env;
}

/**
 * How this middleware verifies the router's assertion, in the vertical's own terms.
 *
 * Both are functions of the env rather than plain values because a Worker's bindings
 * arrive per-request, while `app.use(...)` runs once at module scope. They are the same
 * two knobs the vertical already passes to `readRoutedNode` in its `nodeFor`, and they
 * must be given the same answers: a log that trusts more than the router does is the
 * forged-tenant hole, and one that trusts less is silently empty.
 */
export interface InvocationLogOptions<Env = unknown> {
  /**
   * The router's shared secret as this worker holds it — `(env) => env.ROUTER_SECRET`.
   *
   * Omitting it is not a shortcut: with no secret to check against, an assertion can
   * only be accepted by `allowUnsigned`, so a bare `invocationLog()` in a deployed
   * vertical writes NOTHING. `pnpm lint:invocation-log` refuses that arrangement rather
   * than leaving a vertical to discover it from an empty log view.
   */
  routerSecret?: (env: Env) => string | undefined;
  /**
   * The vertical's own `ALLOW_DEV_NODE` — an un-routed local instance behind a dev
   * router that holds no secret either. Anywhere else this must stay false, or the
   * header is a claim again.
   */
  allowUnsigned?: (env: Env) => boolean;
  /**
   * #2245: the `AsyncLocalStorage` class a request runs in, so its store calls reach its
   * line. The platform entry passes it (it imports `node:async_hooks` itself). Left out,
   * the runtime's own is used where one is reachable without an import, and with none the
   * line names no store calls.
   */
  asyncLocalStorage?: AsyncLocalStorageClass;
}

/**
 * The platform's version binding, read straight off the env.
 *
 * The one exception to "bindings only through the options": `SUBSTRAT_VERSION_ID` is not
 * the vertical's binding to name, the platform attaches it to every pushed script, and a
 * vertical that had to pass it through would be one more line to forget with no way for
 * it to be wrong. Read defensively — the env is typed `unknown` here.
 */
function versionIdOf(env: unknown): string | null {
  const v = (env as { SUBSTRAT_VERSION_ID?: unknown } | null | undefined)?.SUBSTRAT_VERSION_ID;
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/**
 * An upload link's secret is the last segment of its redemption path
 * (`/api/attachment-uploads/<entityType>/<entityId>/<secret>`), so unlike a query string it
 * survives `pathOf` and would be written to the tenant's log for the retention window. The
 * prefix is spelled here rather than imported: this module is bundled into every vertical's
 * upload and takes only the zero-import contract subpaths (a test holds it equal to
 * `UPLOAD_LINK_PATH_PREFIX`).
 *
 * Two rules, so neither is the only thing standing between a secret and the log: the last
 * segment under the prefix, whatever it holds, and ANY segment that starts with the secret's
 * own prefix, wherever the path puts it — a vertical that hands the bytes on from a route of
 * its own is covered too (a test holds `UPLOAD_LINK_LOG_SECRET_PREFIX` equal to
 * `UPLOAD_LINK_SECRET_PREFIX`).
 */
export const UPLOAD_LINK_LOG_PREFIX = '/api/attachment-uploads';
export const UPLOAD_LINK_LOG_SECRET_PREFIX = 'sbup_';
/**
 * A download link's secret (#3139) is the last segment of its path too
 * (`/api/attachment-downloads/<attachmentId>/<secret>`), and is redacted by the same two rules. Held
 * equal to `DOWNLOAD_LINK_PATH_PREFIX` and `DOWNLOAD_LINK_SECRET_PREFIX` by a test, as above.
 */
export const DOWNLOAD_LINK_LOG_PREFIX = '/api/attachment-downloads';
export const DOWNLOAD_LINK_LOG_SECRET_PREFIX = 'sbdl_';
const UPLOAD_LINK_SECRET_SEGMENT = /^(\/api\/attachment-uploads\/[^/]+\/[^/]+\/)[^/]+/;
const DOWNLOAD_LINK_SECRET_SEGMENT = /^(\/api\/attachment-downloads\/[^/]+\/)[^/]+/;
const SECRET_SHAPED_SEGMENT = new RegExp(`(^|/)(?:${UPLOAD_LINK_LOG_SECRET_PREFIX}|${DOWNLOAD_LINK_LOG_SECRET_PREFIX})[^/]*`, 'g');
/** The path with every upload- and download-link secret in it replaced by `[redacted]`. */
export const redactUploadLinkSecret = (pathname: string): string =>
  pathname
    .replace(UPLOAD_LINK_SECRET_SEGMENT, '$1[redacted]')
    .replace(DOWNLOAD_LINK_SECRET_SEGMENT, '$1[redacted]')
    .replace(SECRET_SHAPED_SEGMENT, '$1[redacted]');

/**
 * The path decoded to the bound (contracts' `decodedPath`, the decoding half of the one normal form,
 * without the lenient readings, which the log does not need), so the redaction above reads every
 * segment decoded, an escape of an escape included. From a segment that does not decode, or still
 * changes at the decode bound, the path is cut (`/…` in its place): which route it reached is not
 * certain, and a secret spelled to pass the redaction would be in it.
 */
function loggedPathOf(pathname: string): string {
  const normal = decodedPath(pathname);
  return normal.cut ? `${normal.decoded}/…` : normal.decoded;
}

/**
 * The path, with the query string DISCARDED.
 *
 * Not a tidiness choice. A vertical that speaks OIDC carries `code`, `state` and
 * `id_token_hint` in its query strings, an invite or magic-link flow carries a
 * single-use token, and the platform's own internal calls carry `tenantId`/`scopeId`.
 * An access log that swallowed those would put live credentials into a store that is
 * read by a wider audience than the request ever had, and keep them there for the
 * backend's whole retention window. Logging the path alone loses nothing a reader
 * needs: which route ran is the question, and the identifiers are already dimensions.
 */
function pathOf(url: string): string {
  try {
    return redactUploadLinkSecret(loggedPathOf(new URL(url).pathname));
  } catch {
    // A URL the runtime accepted but `URL` will not parse is not worth failing over.
    return '/';
  }
}

/**
 * #1893: one request's stamp — the id minted for it and the record the handler chain fills
 * in — shared by whichever layer started it.
 */
export interface InvocationStamp {
  invocationId: string;
  record: InvocationRecord;
  /**
   * #1923: the dispatch id the router armed this request's field walk with, when it did and
   * the request's router assertion verified. Decided once, when the stamp begins — see
   * {@link armedFieldCoverageId}. Written on the line beside the report, as its provenance.
   */
  fieldCoverageId?: string;
  /**
   * #3368: this request's own span in its trace — the `traceparent` it arrived with, continued
   * under a new span, or a new trace when it carried none that parses. What a peer call or a store
   * call made while it runs sends on; its trace id goes on the line. Optional: a stamp begun by a
   * layer that predates it has none. Always version 00, so its trace id is characters 3–35.
   */
  traceparent?: string;
}

/**
 * The registry of stamps, keyed by the incoming `Request`, on `globalThis` under a GLOBAL
 * symbol. Global rather than module state, because two copies of this code meet in one
 * request: the platform's entry (`withInvocationLog`, prebuilt into the upload) and the
 * copy the vertical bundled (this package, or a kernel from before #1978) — different
 * module instances, one `Symbol.for`. Weak, so a
 * finished request's stamp goes with its `Request`.
 */
const STAMPS = Symbol.for('substrat.invocation-stamp');

function stamps(): WeakMap<object, InvocationStamp> {
  const g = globalThis as unknown as Record<symbol, WeakMap<object, InvocationStamp> | undefined>;
  return (g[STAMPS] ??= new WeakMap());
}

/**
 * The stamp a request already carries, if a layer outside this one started it (#1893).
 * `vertical-host` reads the record through this when the Hono context has none, which is
 * the case when the platform's entry stamped the request and the vertical mounts nothing.
 */
export function invocationStampOf(request: object): InvocationStamp | undefined {
  return stamps().get(request);
}

/**
 * #2192: the id the platform minted for the request a Hono context serves — the value of
 * `x-substrat-request-id`, the invocation log line's `invocationId`, and the id the
 * dashboard's request view opens. For a vertical to put in its own errors and logs.
 *
 * Read from the context when `invocationLog` is mounted, and from the platform's stamp
 * when only the platform's entry (#1893) stamped the request. `undefined` on a request
 * nothing stamped: a local call with no middleware, or a test driving the app directly.
 */
export function requestIdOf(c: { req: { raw: object }; get?: unknown }): string | undefined {
  const get = c.get as ((key: string) => unknown) | undefined;
  const fromContext = typeof get === 'function' ? get.call(c, 'substratInvocationId') : undefined;
  return typeof fromContext === 'string' ? fromContext : invocationStampOf(c.req.raw)?.invocationId;
}

/**
 * #2192: the response, carrying the request's id on {@link REQUEST_ID_HEADER}.
 *
 * Set by whichever layer stamped the request, on the response it hands back — so every
 * answer the worker gives carries it, an `onError` envelope and a vertical's own route alike.
 * A response whose headers are immutable (one passed straight through from a `fetch`) is
 * copied to carry it, except an upgrade: a `101` holds a socket a copy would drop. Never a
 * throw: the id is a convenience, and a response that cannot carry it is answered without.
 */
function withRequestId<R>(response: R, id: string): R {
  const headers = (response as { headers?: { set?: (name: string, value: string) => void } } | null)?.headers;
  try {
    headers?.set?.(REQUEST_ID_HEADER, id);
    return response;
  } catch {
    /* immutable headers: copied below */
  }
  try {
    const r = response as unknown as Response;
    if (r.status === 101) return response;
    const copy = new Response(r.body, r);
    copy.headers.set(REQUEST_ID_HEADER, id);
    return copy as unknown as R;
  } catch {
    return response;
  }
}

/**
 * #1923: whether the per-response field walk is armed for this request — the one question the
 * walk's two callers in `vertical-host` (the operation routes and the MCP door) ask.
 *
 * `false` for a request no stamp covers, and for a stamp begun by a layer that predates the
 * switch: every version skew between the platform's entry and a vertical's bundled copy
 * reads as off, never as on.
 */
export function fieldCoverageArmed(request: object): boolean {
  return typeof stamps().get(request)?.fieldCoverageId === 'string';
}

function beginStamp<Env>(request: { headers: HeaderReader }, env: Env, options: InvocationLogOptions<Env>): InvocationStamp {
  const stamp: InvocationStamp = { invocationId: ulid(), record: {} };
  // #2358: the request's zero on the trace's shared time axis. Every step the scope host records
  // counts from here, so an outbound call recorded below and a check recorded there agree.
  if (installedTraceSink()) markTraceStart(stamp.invocationId);
  try {
    // #3368: a correlation id, so a request that carried none, or a malformed one, starts its own.
    stamp.traceparent = nextTraceparent(request.headers.get(TRACEPARENT_HEADER)).traceparent;
  } catch {
    /* a trace is a convenience: the request runs without one */
  }
  const fieldCoverageId = armedFieldCoverageId(request.headers, env, options);
  if (fieldCoverageId) stamp.fieldCoverageId = fieldCoverageId;
  stamps().set(request, stamp);
  return stamp;
}

/**
 * #1923: the dispatch id the ROUTER armed the field walk with for this request, or `undefined`.
 *
 * The header alone is a claim. It is honoured only when its value is a ULID and the request's
 * router assertion verifies, with the same secret and the same dev opt-out as the tenant on
 * the line, because it is trusted for the same reason: the router strips every inbound
 * `x-substrat-*` header, and a caller that reaches the script some other way holds no secret.
 * An unrouted request, or one whose assertion fails, is never armed.
 *
 * The header is read first, so a request the router did not sample — almost all of them —
 * pays one header read and no verification.
 */
function armedFieldCoverageId<Env>(
  headers: HeaderReader,
  env: Env,
  options: InvocationLogOptions<Env>,
): string | undefined {
  let id: string | null;
  try {
    id = headers.get(FIELD_COVERAGE_HEADER);
  } catch {
    return undefined;
  }
  if (id === null || !ROUTED_ID.test(id)) return undefined;
  return routedNodeOrNull(headers, env, options) !== null ? id : undefined;
}

/** What a finished request looked like, for the line. */
interface Finished<Env> {
  request: { method: string; url: string; headers: HeaderReader };
  env: Env;
  status: number | null;
  threw: boolean;
  started: number;
}

/**
 * Write the line for a finished request — the one place it is written, whichever layer
 * started the stamp.
 *
 * No VERIFIED tenant ⇒ no line, and the three ways that happens are all silence here: no
 * assertion at all (an un-routed call), an assertion this worker cannot verify or that is
 * not the router's (`RouterAssertionError`), and — defensively — anything else the read
 * throws. Writing a line for any of them would be filing one caller's request under a
 * tenant of their choosing.
 */
function writeInvocationLine<Env>(stamp: InvocationStamp, done: Finished<Env>, options: InvocationLogOptions<Env>): void {
  // Called from a `finally`: a throw here would replace the vertical's answer, or its own
  // error, with a logging failure. The platform wraps every uploaded script in this (#1893),
  // so nothing in it may escape — a line that cannot be written is one missing line.
  // #2358 first, and outside the gate below: a local request carries no router assertion, and
  // that is exactly where a trace is wanted. A no-op unless `substrat dev` installed a sink.
  traceRequest(stamp, done);
  try {
    writeLineOrThrow(stamp, done, options);
  } catch (e) {
    try {
      console.log(JSON.stringify({ substrat: 'invocation-log-fault', detail: String(e) }));
    } catch {
      /* the console itself is gone; there is nowhere left to say so */
    }
  }
}

/**
 * #2358: the HTTP half of a request trace — method, path, status, duration, what the operation
 * emitted, and the outbound calls — handed to the installed sink, which then writes the trace.
 *
 * The event fields are the line's own, built by the same `invocationLine`, so a local trace and a
 * hosted line cannot disagree about what "eventTypes" means. The scope host sends the other half
 * (operation, principal, the steps inside the call). Nothing here may fail a request.
 */
function traceRequest<Env>(stamp: InvocationStamp, done: Finished<Env>): void {
  const sink = installedTraceSink();
  if (!sink) return;
  try {
    const { record, invocationId } = stamp;
    const durationMs = Date.now() - done.started;
    const line = invocationLine({
      tenantId: '',
      scopeId: null,
      vertical: null,
      surface: null,
      method: done.request.method,
      path: pathOf(done.request.url),
      status: done.status,
      threw: done.threw,
      durationMs,
      invocationId,
      level: invocationLevelOf(done.status, done.threw, record.problemCode),
      operation: record.operation,
      problemCode: record.problemCode,
      principalKind: record.principalKind,
      ...(record.emitted ? { emitted: record.emitted } : {}),
      versionId: versionIdOf(done.env),
    });
    sink.head(invocationId, {
      startedAt: new Date(done.started).toISOString(),
      method: line.method,
      path: line.path,
      status: line.status,
      threw: line.threw,
      durationMs: line.durationMs,
      level: line.level,
      operation: line.operation,
      problemCode: line.problemCode,
      principalKind: line.principalKind,
      eventCount: line.eventCount,
      eventTypes: line.eventTypes,
      entities: line.entities,
      versionId: line.versionId,
      // Calls the record kept no room for: a truncated list must read as truncated.
      ...(record.outboundCallsDropped ? { stepsDropped: record.outboundCallsDropped } : {}),
    });
    for (const call of record.outboundCalls ?? []) {
      sink.step(invocationId, {
        type: 'outbound',
        atMs: call.atMs,
        durationMs: call.durationMs,
        host: call.host,
        path: call.path,
        method: call.method,
        status: call.status,
        outcome: call.outcome,
        ...(call.reason ? { reason: call.reason } : {}),
      });
    }
    // Summary observations emitted at completion, not timed authentication spans.
    for (const check of record.authChecks ?? []) {
      sink.step(invocationId, { type: 'log', atMs: durationMs, level: check.outcome === 'refused' || check.outcome === 'error' ? 'warn' : 'info', message: `auth ${check.stage}: ${check.outcome} (${check.reason})` });
    }
    if (record.authChecksDropped) sink.head(invocationId, { stepsDropped: record.authChecksDropped });
    sink.end(invocationId);
    forgetTraceStart(invocationId);
  } catch {
    /* a trace is a convenience; the request it describes is already answered */
  }
}

function writeLineOrThrow<Env>(stamp: InvocationStamp, done: Finished<Env>, options: InvocationLogOptions<Env>): void {
  const node = routedNodeOrNull(done.request.headers, done.env, options);
  if (!node) return;
  const { record, invocationId } = stamp;
  const line = invocationLine({
    tenantId: node.tenantId,
    scopeId: node.scopeId,
    vertical: node.verticalSlug,
    surface: node.surface,
    method: done.request.method,
    path: pathOf(done.request.url),
    route: record.route ?? null,
    status: done.status,
    threw: done.threw,
    durationMs: Date.now() - done.started,
    invocationId,
    level: invocationLevelOf(done.status, done.threw, record.problemCode),
    operation: record.operation,
    problemCode: record.problemCode,
    principalKind: record.principalKind,
    ...(record.emitted ? { emitted: record.emitted } : {}),
    logLines: record.logLines,
    versionId: versionIdOf(done.env),
    ...(record.outputFields ? { outputFields: record.outputFields } : {}),
    ...(stamp.fieldCoverageId ? { fieldCoverageId: stamp.fieldCoverageId } : {}),
    ...(record.storeCalls && record.storeCalls.length > 0 ? { storeCalls: record.storeCalls } : {}),
    ...(record.storeCallsDropped ? { storeCallsDropped: record.storeCallsDropped } : {}),
    ...(record.reads ? { reads: record.reads } : {}),
    ...(record.mcp ? { mcp: record.mcp } : {}),
    ...(record.outboundCalls && record.outboundCalls.length > 0 ? { outboundCalls: record.outboundCalls } : {}),
    ...(record.outboundCallsDropped ? { outboundCallsDropped: record.outboundCallsDropped } : {}),
    ...(record.authChecks?.length ? { authChecks: record.authChecks } : {}),
    ...(record.authChecksDropped ? { authChecksDropped: record.authChecksDropped } : {}),
    ...(stamp.traceparent ? { traceId: stamp.traceparent.slice(3, 35) } : {}),
  });
  console.log(JSON.stringify(line));
}

/** What a platform call's route knows about the call it served (#2192). */
export interface PlatformCallLine {
  /** The tenant and scope of the platform-verified BODY — never a header. */
  tenantId: string;
  scopeId: string;
  vertical: string | null;
  method: string;
  url: string;
  env: unknown;
  invocationId: string;
  /** As the request carried it: written only if it is one ULID ({@link parentRequestIdOf}). */
  parentInvocationId: string | undefined;
  /** The caller's scope, from the verified body: written beside a parent, and only as one ULID. */
  parentScopeId: string | undefined;
  status: number;
  problemCode: string | null;
  principalKind: string;
  operation: string;
  emitted: EmittedReport | undefined;
  /** #2762: optional, so a caller written before it still compiles; absent is "not recorded". */
  logLines?: number;
  /** #3368: the `traceparent` the call arrived with: its trace id goes on the line, if it is one. */
  traceparent?: string | undefined;
  /**
   * D-90: on a synchronous call made as the calling app (never for a person, never queued), that
   * app, and whether this app declares the operation a query. A read of the lines names, from them,
   * the deployed apps whose calls the query-only switch would refuse.
   */
  peerCaller?: string | undefined;
  peerQuery?: boolean | undefined;
  peerQueued?: boolean | undefined;
  started: number;
}

/**
 * #2192: the line for a call the PLATFORM made into this worker behind its secret — a peer
 * call's `/internal/vertical-invoke` — where no router assertion names a tenant, so the stamp's
 * own writer stays silent. Called by the route, after the `/internal/*` gate verified the
 * secret, with the tenant and scope of the body that gate admitted: one line per call, the same
 * grammar as every other, carrying the calling request's id as `parentInvocationId`. Never a
 * throw, like the stamp's writer.
 */
export function writePlatformCallLine(call: PlatformCallLine): void {
  try {
    const parent = parentRequestIdOf(call.parentInvocationId);
    // The same one-ULID check: a scope id is a ULID too, and this is only where to look.
    const parentScope = parentRequestIdOf(call.parentScopeId);
    const traceId = traceIdOf(call.traceparent);
    console.log(
      JSON.stringify(
        invocationLine({
          tenantId: call.tenantId,
          scopeId: call.scopeId,
          vertical: call.vertical,
          method: call.method,
          path: pathOf(call.url),
          status: call.status,
          threw: false,
          durationMs: Date.now() - call.started,
          invocationId: call.invocationId,
          level: invocationLevelOf(call.status, false, call.problemCode),
          operation: call.operation,
          problemCode: call.problemCode,
          principalKind: call.principalKind,
          ...(call.emitted ? { emitted: call.emitted } : {}),
          logLines: call.logLines,
          versionId: versionIdOf(call.env),
          ...(parent ? { parentInvocationId: parent, ...(parentScope ? { parentScopeId: parentScope } : {}) } : {}),
          ...(traceId ? { traceId } : {}),
          ...(call.peerCaller ? { peerCaller: call.peerCaller, ...(call.peerQueued ? { peerQueued: true } : {}), ...(call.peerQuery !== undefined ? { peerQuery: call.peerQuery } : {}) } : {}),
        }),
      ),
    );
  } catch {
    /* one missing line, never a failed call */
  }
}

/**
 * Mount as the FIRST middleware on a vertical's app, with the same two answers the
 * vertical gives `readRoutedNode` in its own `nodeFor`:
 *
 * ```ts
 * const app = new Hono<{ Bindings: Env }>();
 * app.use(
 *   '*',
 *   invocationLog<Env>({
 *     routerSecret: (env) => env.ROUTER_SECRET,
 *     allowUnsigned: (env) => env.ALLOW_DEV_NODE === 'true',
 *   }),
 * );
 * ```
 *
 * First, because Hono composes handlers in registration order and stops at the one that
 * returns a response — middleware registered after a route does not wrap that route.
 *
 * **Since #1893 the platform stamps every deployed request itself**, by wrapping the
 * uploaded entry with `withInvocationLog`. A vertical that still mounts this middleware
 * then finds the request already stamped and steps aside — it hands the platform's stamp
 * to the handler chain through the context, as it always did, and writes no second line.
 * Mounted where no platform entry runs (a dev server behind a dev router), it stamps as
 * before.
 *
 * Nothing here can fail a request: the line is written in a `finally`, and a throw from
 * the handler is re-thrown untouched for `onError` to map as it always did.
 */
export function invocationLog<Env = unknown>(
  options: InvocationLogOptions<Env> = {},
): (c: InvocationLogContext<Env>, next: () => Promise<void>) => Promise<void> {
  return async (c, next) => {
    // Stamped already by the platform's entry: pass the stamp down, write nothing.
    const existing = invocationStampOf(c.req.raw);
    if (existing) {
      c.set?.('substratInvocationId', existing.invocationId);
      c.set?.(INVOCATION_RECORD_KEY, existing.record);
      try {
        await next();
      } finally {
        // Only this middleware sees the Hono context; the platform's entry writes the line
        // (and hands the record to the router) once this has returned.
        nameRoute(existing.record, c);
      }
      return;
    }
    // Host code, so a real clock is correct here — `ctx.now()` is the module-code rule,
    // and this middleware runs outside any operation's transaction.
    const started = Date.now();
    // Minted per request, before anything can emit. A ULID so it sorts by time like
    // every other id on the spine.
    const stamp = beginStamp(c.req.raw, c.env, options);
    c.set?.('substratInvocationId', stamp.invocationId);
    c.set?.(INVOCATION_RECORD_KEY, stamp.record);
    let threw = false;
    try {
      await runRecording(stamp, started, options.asyncLocalStorage, next);
      // #2192: after the handler, so whatever answered — a route's own `Response`, the
      // `onError` envelope — carries it. Set before, Hono would keep it only on a response it
      // built itself. Hono's `c.header` on an answered context COPIES the response (every one,
      // not only an immutable one); the body stream is not read. That is this path only: the
      // platform's entry copies just when the headers refuse a `set`. Not on an upgrade, whose
      // socket a copy would drop.
      if (c.res?.status !== 101) c.header?.(REQUEST_ID_HEADER, stamp.invocationId);
    } catch (e) {
      threw = true;
      // Always re-thrown: the envelope `mountPlatformSurface` installs is what answers
      // the caller, and swallowing here would turn a fault into a silent 200.
      throw e;
    } finally {
      nameRoute(stamp.record, c);
      writeInvocationLine(
        stamp,
        { request: { method: c.req.method, url: c.req.raw.url, headers: c.req.raw.headers }, env: c.env, status: threw ? null : (c.res?.status ?? null), threw, started },
        options,
      );
    }
  };
}

/** The records a middleware has named the route of — the innermost app's, which finishes first. */
const ROUTE_NAMED = new WeakSet<InvocationRecord>();

/**
 * #2762: set the record's route once, from the innermost app that mounts this middleware.
 * An assignment, never `??=`: whatever a handler wrote there first is replaced, so the value
 * is always one {@link routeOf} read off the route table.
 */
function nameRoute(record: InvocationRecord, c: InvocationLogContext<unknown>): void {
  if (ROUTE_NAMED.has(record)) return;
  ROUTE_NAMED.add(record);
  (record as { route?: string | undefined }).route = routeOf(c);
}

/**
 * #2762: the route that answered — the method and the pattern its handler was registered
 * under (`GET /api/lists/:id`), read after the chain has run, when Hono's route index points
 * at the handler that responded — not the last match, so a catch-all middleware registered
 * after the handler does not displace it. A request no route answered names the last
 * wildcard middleware it went through (`GET /*`).
 *
 * The value is the app's route table times a fixed set of methods. The pattern is the app's
 * code, never the request: no segment, parameter or query string of what was called reaches
 * it. The method is the one part a caller chooses, so it is read through {@link methodOf}.
 *
 * Read off the request instance (`matchedRoutes`, `routeIndex`) rather than through
 * `hono/route`'s helper: the helper reaches the match through a module-local symbol, which a
 * second copy of Hono in a vertical's bundle would not share, and the route would be silently
 * absent. A context that is not Hono's yields `undefined`.
 */
function routeOf(c: InvocationLogContext<unknown>): string | undefined {
  const req = c.req as { matchedRoutes?: readonly { path?: unknown }[]; routeIndex?: unknown };
  try {
    const index = typeof req.routeIndex === 'number' ? req.routeIndex : 0;
    const pattern = req.matchedRoutes?.[index]?.path;
    return typeof pattern === 'string' && pattern !== ''
      ? `${methodOf(c.req.method)} ${pattern}`.slice(0, INVOCATION_RECORD_FIELD_MAX)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The methods a route is named under; any other is `OTHER`, so a caller cannot add a value. */
const ROUTE_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const methodOf = (method: string): string => (ROUTE_METHODS.has(method) ? method : 'OTHER');

/** The request a module worker's `fetch` receives, as far as the stamp reads it. */
export interface IncomingRequest {
  method: string;
  url: string;
  headers: HeaderReader;
}

/**
 * The module-worker shape `withInvocationLog` wraps: a default export with handlers. Typed
 * structurally, with no workers types, so a Hono app, a plain `{ fetch }` object and
 * anything else with the method all fit.
 */
export interface ModuleWorker<Env = unknown> {
  fetch?: (request: IncomingRequest, env: Env, ctx: unknown) => { status: number } | Promise<{ status: number }>;
  [handler: string]: unknown;
}

/** The handlers a module worker may export besides `fetch`, passed through untouched. */
const OTHER_HANDLERS = ['scheduled', 'queue', 'email', 'tail', 'trace', 'alarm', 'test'] as const;

/**
 * The platform's half of the stamp (#1893): wrap a module worker's `fetch` so every request
 * it serves is stamped, whatever framework the worker is written in and whether or not it
 * mounts the middleware.
 *
 * The control plane builds this into the entry it uploads in front of every vertical's
 * bundle (`platform-entry.generated.ts`), which is what makes the stamp the platform's
 * rather than a line each vertical has to remember. A request the vertical's own
 * middleware already stamped — possible only if something wrapped this one — is passed
 * straight through. The other handlers (`scheduled`, `queue`, …) are passed through
 * untouched, bound to the worker, since a stamp is about a routed request.
 *
 * Nothing here can fail a request: the line is written in a `finally`, and a throw is
 * re-thrown untouched.
 */
export function withInvocationLog<Env = unknown>(
  worker: ModuleWorker<Env>,
  options: InvocationLogOptions<Env> = {},
): ModuleWorker<Env> {
  // The platform wraps whatever a bundle's default export is (#1893): a class entrypoint or
  // no default at all has no `fetch` to stamp, and is handed back untouched.
  const inner = (worker as ModuleWorker<Env> | undefined)?.fetch;
  if (typeof inner !== 'function') return worker;
  const wrapped: ModuleWorker<Env> = {
    async fetch(request: IncomingRequest, env: Env, ctx: unknown): Promise<{ status: number }> {
      if (invocationStampOf(request)) return inner.call(worker, request, env, ctx);
      const started = Date.now();
      const stamp = beginStamp(request, env, options);
      let status: number | null = null;
      let threw = false;
      try {
        const response = withRequestId(
          withoutAppScopeMoved(
            await runRecording(stamp, started, options.asyncLocalStorage, () => inner.call(worker, request, env, ctx)),
          ),
          stamp.invocationId,
        );
        status = response.status;
        handRecordToRouter(response, stamp.record, request, env, options);
        return response;
      } catch (e) {
        threw = true;
        throw e;
      } finally {
        writeInvocationLine(stamp, { request, env, status, threw, started }, options);
      }
    },
  };
  for (const name of OTHER_HANDLERS) {
    const h = worker[name];
    if (typeof h === 'function') wrapped[name] = (h as (...a: unknown[]) => unknown).bind(worker);
  }
  return wrapped;
}

/**
 * The answers {@link scopeMovedProblem} rendered for the store's own moved refusal, by identity, in a
 * `globalThis` WeakSet under a `Symbol.for` key: the platform's entry and the vertical's bundle each
 * carry their own copy of this module, and the isolate is what they share.
 */
const SCOPE_MOVED_MARKS = Symbol.for('substrat.scope-moved-refusals');

function scopeMovedMarks(): WeakSet<object> {
  const holder = globalThis as unknown as Record<symbol, unknown>;
  const marks = holder[SCOPE_MOVED_MARKS];
  if (marks instanceof WeakSet) return marks as WeakSet<object>;
  const made = new WeakSet<object>();
  holder[SCOPE_MOVED_MARKS] = made;
  return made;
}

/** Mark `response` as the store's own moved refusal, the one answer whose `SCOPE_MOVED_HEADER` the entry keeps. */
export function markScopeMovedRefusal<R extends object>(response: R): R {
  scopeMovedMarks().add(response);
  return response;
}

/**
 * The answer without a `SCOPE_MOVED_HEADER` the app set itself. The router sends a request carrying
 * that word once more, to the script it reads as serving the scope now, so the word is kept only on the
 * answer {@link markScopeMovedRefusal} marked: the store's refusal at its entry, where nothing of the
 * request ran. An answer the app copied or rebuilt loses the mark, and with it the header: it is then
 * passed on as it is, never sent again. Never a throw.
 */
function withoutAppScopeMoved<R>(response: R): R {
  try {
    const r = response as unknown as Response;
    if (r?.headers?.get?.(SCOPE_MOVED_HEADER) == null || scopeMovedMarks().has(r)) return response;
    try {
      r.headers.delete(SCOPE_MOVED_HEADER);
      return response;
    } catch {
      /* immutable headers: copied below */
    }
    if (r.status === 101) return response;
    const copy = new Response(r.body, r);
    copy.headers.delete(SCOPE_MOVED_HEADER);
    return copy as unknown as R;
  } catch {
    return response;
  }
}

/**
 * #1904: hand the record back to the router on the response, which meters the request with
 * it and strips the header before the response leaves (`INVOCATION_RECORD_HEADER`).
 *
 * Only on a request the router vouched for: a direct caller gets no header, and the router
 * is the only reader. Never a throw — a response whose headers are immutable (one passed
 * straight through from a `fetch`) reached no operation and has nothing to hand back, and
 * metering must not fail a request either way.
 */
function handRecordToRouter<Env>(
  response: unknown,
  record: InvocationRecord,
  request: IncomingRequest,
  env: Env,
  options: InvocationLogOptions<Env>,
): void {
  // An upgrade is answered by the router as it came — a rebuilt response would drop the
  // socket — so a header set on it would reach the caller.
  const r = response as { status?: unknown; webSocket?: unknown };
  if (r.status === 101 || r.webSocket) return;
  try {
    const value = encodeInvocationRecord({
      ...record,
      entityTypes: entityTypesOf(record.emitted),
      processStates: processStatesOf(record.emitted),
    });
    if (value === null || !routedNodeOrNull(request.headers, env, options)) return;
    (response as { headers?: { set?: (name: string, value: string) => void } }).headers?.set?.(
      INVOCATION_RECORD_HEADER,
      value,
    );
  } catch {
    /* immutable headers: see above */
  }
}

/**
 * The verified node, or `null` — never a throw.
 *
 * `readRoutedNode` is deliberately loud: present-but-wrong headers are a
 * misconfiguration or an attack and a caller that routes on them must hear about it.
 * This caller does not route on them; it writes a log line in a `finally`, where a throw
 * would replace the vertical's real answer with a logging failure. So the loudness is
 * swallowed HERE and only here, and the request is unaffected either way.
 */
function routedNodeOrNull<Env>(headers: HeaderReader, env: Env, options: InvocationLogOptions<Env>) {
  try {
    return readRoutedNode(headers, {
      expectedSecret: options.routerSecret?.(env),
      allowUnsigned: options.allowUnsigned?.(env) ?? false,
    });
  } catch (e) {
    // `RouterAssertionError` is the expected shape — a bad, missing or unverifiable
    // secret, or a malformed id. Anything else would be a bug in the read, and a bug in
    // the LOGGER must not become a failed request either.
    if (!(e instanceof RouterAssertionError)) console.log(JSON.stringify({ substrat: 'invocation-log-fault', detail: String(e) }));
    return null;
  }
}
