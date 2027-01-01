/**
 * What a routed request did, as the ROUTER meters it (#1904).
 *
 * The router writes one Analytics Engine datapoint per resolved request, and the request
 * histogram and facet counts are read from that dataset. The router knows the tenant, scope,
 * surface and status on its own. It does not know which operation ran, how it failed, or who
 * it ran as: only the vertical's handler chain learns those, into vertical-host's
 * `InvocationRecord`. The platform's entry (`withInvocationLog`) hands them back on one
 * response header, and the router reads it into the datapoint and strips it before the
 * response leaves.
 *
 * Shared vocabulary rather than kernel code, because the router does not depend on the
 * kernel and both ends must agree on the name and the encoding.
 *
 * ## What the header is trusted with
 *
 * Only a vertical's description of its OWN request. The datapoint's index is the tenant the
 * router resolved, never anything the response says, so the most a vertical can do with this
 * header is mislabel its own operations in its own counts. It is written only on a request the
 * router vouched for, so a direct caller never sees it either.
 */

/** The response header carrying a request's record from the vertical to the router. */
export const INVOCATION_RECORD_HEADER = 'x-substrat-invocation-record';

/**
 * #2192: the response header carrying the id the platform minted for a request — the
 * invocation id, the one the dashboard's request view and the invocation log line name. Unlike
 * the record header it is meant for the caller and leaves the router untouched, so someone who
 * saw an error can quote it. Opaque: a ULID, nothing about the tenant or the scope.
 */
export const REQUEST_ID_HEADER = 'x-substrat-request-id';

/**
 * #2192: the header a cross-origin browser client cannot read unless the response says it may —
 * the trap `PAGE_EXPOSED_HEADERS` and `CONCURRENCY_EXPOSED_HEADERS` document. A vertical that
 * answers its own CORS lists these beside them; `mountPublicSurface`, which answers CORS for
 * the vertical, exposes them itself. A failure is covered either way: its problem body carries
 * the same id as `requestId`.
 */
export const REQUEST_ID_EXPOSED_HEADERS = [REQUEST_ID_HEADER] as const;

/**
 * #2192: the request header a peer call carries its CALLER's request id on, from the caller's
 * peer client through the egress worker and the router to the target's
 * `/internal/vertical-invoke`, whose invocation line names it as `parentInvocationId`.
 *
 * A claim, used for relating two requests and for nothing else: it is the calling vertical's
 * word for its own id, and every hop takes it only through {@link parentRequestIdOf}. A header
 * rather than a body field because both bodies on the way are strict, and an older egress or
 * target would refuse a field it does not know where it ignores a header.
 */
export const PARENT_REQUEST_ID_HEADER = 'x-substrat-parent-request-id';

/**
 * Set by the router, as `query`, on a synchronous call it carries to another app as the calling app
 * (D-90): the target's door then answers only an operation it declares a query, and refuses any
 * other. A write in another app is queued, so the caller's own change and its request commit together.
 *
 * It rides on no queued call and on none that carries a person's token (D-96: those may write). It
 * grants nothing: without it a call is judged as one was before it existed. A header rather than a
 * body field, because an app built before it ignores a header and refuses an unknown field.
 */
export const PEER_CALL_HOLD_HEADER = 'x-substrat-peer-hold';
export const PEER_CALL_HOLD_QUERY = 'query';

/**
 * What a call held to reads is told when it asks for an operation that is no query (D-90): both
 * remedies, the caller's and the target app's. One text for every transport that holds a call: the
 * hosted door, `substrat serve`'s and the pure host's local broker.
 */
export const peerCommandRefusedMessage = (operation: string): string =>
  `'${operation}' is not declared a query, and a synchronous call from another app may only read. Nothing ran. ` +
  `Queue the request instead (ctx.requestPlatform with a 'peer-invoke' intent), or declare \`query: true\` on the operation if it only reads.`;

/**
 * Set by the router, as `one`, on a call carrying a person's token between two apps the registry
 * says one owner holds (D-96): the door then lets an admitted call write inside its delegation.
 * The router builds that request itself from the directory's answer. New routers also carry the
 * fact in the signed request body. This header serves older deployments on the legacy credential.
 */
export const PEER_CALL_OWNER_HEADER = 'x-substrat-peer-owner';
export const PEER_CALL_ONE_OWNER = 'one';

/**
 * D-90, a proposed K-77 amendment (K-77 step 3): the header the platform sends on the call it delivers
 * for a queued `peer-invoke`, saying the call was queued. Only on such a call may the calling app start
 * a process in the target (`InvokeOptions.queued`); a synchronous call never carries it. A header and
 * not a field of the strict invoke body, so a door from before it ignores it, and the target's kernel
 * then refuses the start as it always did. Behind the platform credential like every `/internal/*` call,
 * and the router strips every `x-substrat-*` header from a public request.
 *
 * On a call the envelope alone admits, the platform entry drops every header the envelope did not sign,
 * this one too: it grants something, so it is never one the entry hands on unsigned. The control plane
 * also puts the mark in the call's query ({@link PEER_CALL_QUEUED_QUERY}), which the envelope's target
 * binds, and the entry sets this header from that (#4732).
 */
export const PEER_CALL_QUEUED_HEADER = 'x-substrat-peer-queued';
/** The one value of {@link PEER_CALL_QUEUED_HEADER} and of {@link PEER_CALL_QUEUED_QUERY}; anything else is not queued. */
export const PEER_CALL_QUEUED = 'queued';
/**
 * #4732 (K-81): the queued mark as the signed part of a platform call carries it, a query parameter on
 * the queued call's URL (`?substrat-peer-queued=queued`). An envelope binds the target, the path with its
 * query, so the signature covers the mark, and no envelope line is added: every deployed verifier checks
 * it unchanged, and an entry from before it hands nothing on for it. The door never reads the query; it
 * reads the header, which a current entry sets only from a platform call whose envelope admitted it.
 */
export const PEER_CALL_QUEUED_QUERY = 'substrat-peer-queued';
/**
 * The one target the control plane signs a queued peer call for: the peer door with the mark in its query.
 * The sender (`verticalInvoke` in control-plane-api) and a scope's supervisor, which admits that call at
 * this target alone (`admitSignedPeer` in adapter-cloudflare), both read it here. Deployed supervisors
 * carry it compiled in, so a change of it is refused by every one uploaded before the change.
 */
// Written out, not built from the two above: the entry's bundler drops an unused literal and keeps a template.
export const QUEUED_PEER_CALL_TARGET = '/internal/vertical-invoke?substrat-peer-queued=queued';

/**
 * Set as `queue` on a call the platform places from a scope's queue (D-90): by the control plane on
 * the call it delivers, and by the router on a named environment's queued call it carries. Read by
 * the target's door for its line alone (`peerQueued`), so the read of which apps make a synchronous
 * call that writes counts a queued one apart. It grants nothing: a process start still asks for
 * `PEER_CALL_QUEUED_HEADER`, which the router never sends. So it is listed as a header the envelope
 * does not sign, as the parent request id is, and survives the platform entry on a signed call.
 */
export const PEER_CALL_PLACED_HEADER = 'x-substrat-peer-placed';
export const PEER_CALL_PLACED_QUEUE = 'queue';

const REQUEST_ID_SHAPE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * #2192: a parent request id as a hop may pass it on — exactly one ULID, or `undefined`. A
 * repeated header (which `Headers.get` joins with a comma), an oversized or lowercased value, or
 * anything else is dropped whole, never trimmed or kept in part.
 */
export function parentRequestIdOf(value: unknown): string | undefined {
  return typeof value === 'string' && REQUEST_ID_SHAPE.test(value) ? value : undefined;
}

/**
 * #3368: the W3C Trace Context header (https://www.w3.org/TR/trace-context/) a trace id travels
 * on, from the router through the vertical's worker to the calls the platform makes for that
 * request: peer calls, store calls and connector calls. Its trace id goes on the invocation line
 * as `traceId`, so one request can be followed across every app it touched.
 *
 * A correlation id, never authority, like {@link PARENT_REQUEST_ID_HEADER}. Anyone can send one,
 * so nothing decides anything by it: it only relates lines a reader already reads under its own
 * tenant. Every hop reads it through {@link parseTraceparent}, and a value that is not one W3C
 * `traceparent` is dropped whole and a new trace started.
 */
export const TRACEPARENT_HEADER = 'traceparent';

/**
 * #3368: the vendor half of W3C Trace Context. The platform writes no entry of its own. The router
 * passes a caller's `tracestate` on to the app it routes to only beside the `traceparent` it
 * continued, and drops it when it starts a new trace, as the specification asks. No platform hop
 * after that (peer, store, connector) carries one.
 */
export const TRACESTATE_HEADER = 'tracestate';

/** #3368: one `traceparent`, read. Lowercase hex, as the header writes it. */
export interface TraceParent {
  /** 32 hex digits, not all zero: the id every hop of one trace shares. */
  traceId: string;
  /** 16 hex digits, not all zero: the span of the hop that sent it. */
  parentId: string;
  /** 2 hex digits. Only the sampled bit is kept when the trace is continued. */
  flags: string;
}

// Kept small: the platform entry bundles it in front of every vertical. The lookaheads refuse
// version `ff` and an all-zero trace or parent id.
const TRACEPARENT_SHAPE = /^(?!ff)([\da-f]{2})-(?!0{32})([\da-f]{32})-(?!0{16})([\da-f]{16})-([\da-f]{2})(-|$)/;

/**
 * #3368: a `traceparent` as a hop may continue it, or `undefined`. Refused whole: a version of
 * `ff`, an all-zero trace or parent id, uppercase hex, a version-00 value with anything after its
 * flags, and a repeated header (which `Headers.get` joins with a comma). A later version is read
 * by its first four fields, as the specification asks of a reader that knows only version 00.
 */
export function parseTraceparent(value: unknown): TraceParent | undefined {
  const m = typeof value === 'string' && value.length <= 512 ? TRACEPARENT_SHAPE.exec(value) : null;
  return m && (m[1] !== '00' || value === m[0]) ? { traceId: m[2]!, parentId: m[3]!, flags: m[4]! } : undefined;
}

/** #3368: the trace id of a `traceparent`, or `undefined` when it is not one. */
export const traceIdOf = (value: unknown): string | undefined => parseTraceparent(value)?.traceId;

/** Random lowercase hex. An all-zero id would be invalid, at odds of 2^-64 or less, so the last digit is never 0. */
const randomHex = (bytes: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (x, i) => ((i === bytes - 1 ? x | 1 : x) | 256).toString(16).slice(1)).join('');

/**
 * #3368: the `traceparent` a hop sends on: the incoming trace continued under a new span of its
 * own when the incoming value is one ({@link parseTraceparent}), or a new trace when it is not.
 * `continued` says which, so the router knows whether a caller's `tracestate` may go along.
 * Always version 00, and only the sampled flag is carried over. A new trace is marked sampled,
 * since every request line is kept.
 */
export function nextTraceparent(incoming: unknown): { traceparent: string; traceId: string; continued: boolean } {
  const parent = parseTraceparent(incoming);
  const traceId = parent?.traceId ?? randomHex(16);
  const flags = parent && !(parseInt(parent.flags, 16) & 1) ? '00' : '01';
  return { traceparent: `00-${traceId}-${randomHex(8)}-${flags}`, traceId, continued: !!parent };
}

/** The fields the header carries. Every one is optional: a request may reach no operation. */
export interface InvocationRecordFields {
  operation?: string | null | undefined;
  problemCode?: string | null | undefined;
  principalKind?: string | null | undefined;
  /** #2762: {@link joinEntityTypes}' value. */
  entityTypes?: string | null | undefined;
  /** #2762: the route that answered — method and registered pattern, never the called path. */
  route?: string | null | undefined;
  /** #2762: {@link joinProcessStates}' value. */
  processStates?: string | null | undefined;
}

/** The longest value kept per field — an operation name, an error code, a subject kind. */
export const INVOCATION_RECORD_FIELD_MAX = 128;

const FIELDS = ['operation', 'problemCode', 'principalKind', 'entityTypes', 'route', 'processStates'] as const;
type RecordField = (typeof FIELDS)[number];

/**
 * A field's value as the header keeps it: at most {@link INVOCATION_RECORD_FIELD_MAX}
 * characters. A set (`entityTypes`, `processStates`) is cut at a member boundary, so no member
 * is ever half a name.
 */
function capped(key: RecordField, v: string): string | null {
  if (v.length <= INVOCATION_RECORD_FIELD_MAX) return v;
  if (key !== 'entityTypes' && key !== 'processStates') return v.slice(0, INVOCATION_RECORD_FIELD_MAX);
  const cut = v.lastIndexOf(ENTITY_TYPES_SEPARATOR, INVOCATION_RECORD_FIELD_MAX);
  return cut > 0 ? v.slice(0, cut) : null;
}

/**
 * The header value for a record, or `null` when it names nothing. URL-encoded, so any
 * operation name survives a header, which must be Latin-1.
 */
export function encodeInvocationRecord(record: InvocationRecordFields): string | null {
  const params = new URLSearchParams();
  for (const key of FIELDS) {
    const v = record[key];
    const kept = typeof v === 'string' && v !== '' ? capped(key, v) : null;
    if (kept) params.set(key, kept);
  }
  const value = params.toString();
  return value === '' ? null : value;
}

/**
 * A header value read back. Never throws: a malformed value is an empty record, since the
 * reader meters a request and must not fail it. Unknown keys are ignored and every value is
 * capped, so a vertical cannot grow the router's datapoint.
 */
export function decodeInvocationRecord(value: string | null | undefined): Record<RecordField, string | null> {
  const out: Record<RecordField, string | null> = {
    operation: null,
    problemCode: null,
    principalKind: null,
    entityTypes: null,
    route: null,
    processStates: null,
  };
  if (!value) return out;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(value);
  } catch {
    return out;
  }
  for (const key of FIELDS) {
    const v = params.get(key);
    if (v !== null && v !== '') out[key] = capped(key, v);
  }
  return out;
}

/** #2762: what separates the types in an `entityTypes` value. */
export const ENTITY_TYPES_SEPARATOR = ',';

/**
 * #2762: the `entity` request facet's value — the distinct entity types a request's events
 * were about, sorted and joined with {@link ENTITY_TYPES_SEPARATOR}, as ONE value a log query
 * can group by and an Analytics Engine blob can hold. Sorted, so one set of types is always
 * one value and a cube has a row per set that occurs, not per order. A type containing the
 * separator cannot be told apart from two, so it is left out. `null` when no type is left.
 */
export function joinEntityTypes(types: readonly string[]): string | null {
  const kept = [...new Set(types)].filter((t) => t !== '' && !t.includes(ENTITY_TYPES_SEPARATOR)).sort();
  return kept.length > 0 ? kept.join(ENTITY_TYPES_SEPARATOR) : null;
}

/** #2762: an `entityTypes` value read back into its types; absent or empty is none. */
export function splitEntityTypes(value: string | null | undefined): string[] {
  return value ? value.split(ENTITY_TYPES_SEPARATOR).filter((t) => t !== '') : [];
}

/**
 * #2762: one `state` facet value — the entity TYPE and the declared state a request moved it
 * to, `<entityType>:<state>`, never the entity's id. The type is a ref's text before its FIRST
 * `:` (an id may hold more); a ref with none names no type, and gives no value. Neither does a
 * pair longer than {@link INVOCATION_RECORD_FIELD_MAX}: the record header could not carry it,
 * and the `state` parser refuses it, so a line showing it would offer a value no read takes.
 */
function processStateOf(move: { entity: string; to: string }): string | null {
  const i = move.entity.indexOf(':');
  const v = `${move.entity.slice(0, i)}:${move.to}`;
  return i > 0 && move.to && v.length <= INVOCATION_RECORD_FIELD_MAX ? v : null;
}

/**
 * #2762: the `state` request facet's value — the distinct {@link processStateOf} values of a
 * request's lifecycle moves, as one set in `joinEntityTypes`' grammar (sorted, distinct, joined
 * with {@link ENTITY_TYPES_SEPARATOR}, a member holding it left out) and read back with
 * `splitEntityTypes`. Bounded by the model: declared entity types × their declared states.
 */
export function joinProcessStates(moves: ReadonlyArray<{ entity: string; to: string }>): string | null {
  return joinEntityTypes(moves.flatMap((m) => processStateOf(m) ?? []));
}

/**
 * The switch that arms the per-response field walk (#1331) for ONE request (#1923): a
 * request header the router asserts, whose value is the DISPATCH ID the router minted for
 * that request — a ULID. Anything that is not one is off.
 *
 * A request header rather than a binding on the vertical's script, because a binding changes
 * only on a push: turning the walk off would have meant re-pushing every vertical, and it
 * could only be on for every request or none. The router decides per request instead, and
 * sends it on a sampled fraction of them (`FIELD_COVERAGE_SAMPLE_RATE` on the router), so
 * off is instant and the walk's cost is bounded by the rate.
 *
 * Trusted on exactly the terms the tenant assertion is: the vertical's stamp honours it only
 * on a request whose router assertion verifies (`readRoutedNode`), and the router strips
 * every inbound `x-substrat-*` header, so a caller cannot arm it by sending it. A request with
 * no header pays one header read and nothing else.
 *
 * The id is the provenance of the report the walk writes. The vertical's line carries it as
 * {@link FIELD_COVERAGE_ID_FIELD}, and the router logs the same id on its own line for the
 * request, beside the tenant and app it resolved. A reader counts a report only when the
 * router's line for its id names the tenant and app it is asking about. The router's line is
 * platform code's, so a vertical cannot file a report under a tenant it did not serve.
 *
 * Here rather than in `vertical-host` or the kernel, because the router depends on neither,
 * and both ends must agree on the spelling.
 */
export const FIELD_COVERAGE_HEADER = 'x-substrat-field-coverage';

/**
 * The key the dispatch id is written under, on the vertical's invocation line and on the
 * router's request line alike: the two halves of the join (#1923).
 */
export const FIELD_COVERAGE_ID_FIELD = 'fieldCoverageId';

/** The level a request is filed under (#1746). See {@link invocationLevelOf}. */
export type InvocationLevel = 'error' | 'warn' | 'info';

/**
 * The level of an invocation, from how it ended.
 *
 * A stamped line is pure JSON, so the log platform sets no level on it (the reader's
 * comments in `cf-observability.ts` found this out the hard way). The level histogram
 * still needs one per request, so the line carries its own: a 5xx or an escaped throw is
 * an error, a 4xx is a warning (the request was refused, which the caller may need to
 * hear about, and nothing broke), a success carrying a problem code is a warning too, and
 * anything else is info.
 *
 * Here rather than in the kernel since #1904: the router files its datapoint under the same
 * level, and the two must agree.
 */
export function invocationLevelOf(
  status: number | null,
  threw: boolean,
  problemCode?: string | null,
): InvocationLevel {
  if (threw || status === null || status >= 500) return 'error';
  if (status >= 400) return 'warn';
  // A failure answered IN-BAND — an MCP tool error is a 200 carrying `isError` — is still
  // a refused call, and filing it as info would hide it from the one filter that looks.
  if (problemCode) return 'warn';
  return 'info';
}
