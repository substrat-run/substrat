/**
 * The signed envelope the router and the control plane put on a call to a vertical (RFC
 * wire-signing, K-58 proposed). Each signs only while its `sign` flag is on and its key is set
 * (RFC §9, step 2), beside the legacy headers, which stay. The platform's entry module verifies
 * one, inert until a deployment is given key lists (step 1), and the shared-secret checks in
 * `wire-auth.ts` and vertical-host's `readRoutedNode` are unchanged.
 *
 * Ed25519 over a canonical encoding, the scheme the scope-store envelope already uses (K-52),
 * with its conventions reused rather than restated: the key id, the raw public key lists, the
 * strict PKCS8 form, the small-order and canonical-spelling refusals and base64url all come
 * from `scope-store-envelope.ts`, so a key one module accepts the other accepts too. A vertical
 * would hold only public keys, a list per issuer, so a key can rotate without a moment where no
 * key verifies.
 *
 * The encoding is fifteen lines joined by `\n`, with no trailing newline, so a verifier in
 * another language can rebuild it (`test/vectors/wire-envelope.json` is the shared vector):
 *
 * ```
 * substrat-wire/1
 * router|platform                  iss: which signer, so which key list
 * route|call                       kind: a routed request, or a call to an internal endpoint
 * <kid>                            as the store's: base64url of SHA-256's first 8 bytes
 * <aud>                            the target deployment (the dispatch script name), opaque
 * <tenant id>                      a ULID, or empty on a call that names no scope
 * <scope id>                       a ULID, empty exactly when the tenant is
 * <surface>                        a route's surface; empty on a call
 * <vertical>                       the vertical slug, or empty
 * <METHOD>                         upper-case
 * <sha256 hex of the target>       the request's pathname + search, as UTF-8
 * <sha256 hex of the body>         a call's exact body bytes; empty on a route
 * <iat, unix seconds>
 * <exp, unix seconds>
 * <nonce, base64url of 16 bytes>
 * ```
 *
 * Which fields a (iss, kind) pair carries is a closed table, {@link wireEnvelopeShape}. The
 * first line names the protocol, so no message signed under another protocol (a store
 * envelope's first line is `1`) parses as one of these, whatever key signed it.
 *
 * **Version 2 (K-66)** is `substrat-wire/2` and three more lines after `<vertical>`, eighteen in
 * all. The other fifteen keep their meaning, order and rules, and neither version parses as the
 * other:
 *
 * ```
 * <caller app>                     the calling app's slug, or empty
 * <caller scope>                   the calling scope's id (a ULID), or empty
 * <actor>                          app | platform | person:<sha256 hex of the onBehalf token>, or empty
 * ```
 *
 * Which of them an envelope carries is version 2's closed table ({@link wireCallerShape}), with
 * rows the parser cannot judge alone: the router's call carries a caller (and acts as `app`
 * or a person) on a peer invocation, and none (acting as `platform`) on a call it makes for the
 * platform; the router's route carries none, except at the fleet MCP endpoint, where a delivery on
 * the internal MCP line names its calling app, scope and person (K-66 as amended by #4149). They
 * are told apart by the target endpoint, so the verifier checks the row against the target it was
 * given ({@link wireCallerShapesOf}), as `caller`. A verifier accepts both versions; a signer sends version 1
 * unless told otherwise, until the signers switch (#3373). A receiver reads the caller and the actor
 * only from a version 2 envelope it verified ({@link wireVerifiedCallerOf}), never from a header or
 * a body.
 *
 * **A streamed call (RFC §3.6, Q5).** A call whose body is sent as it is read cannot bind it without
 * holding it whole, so on the routes {@link WIRE_STREAM_CALLS} names, and only there, the platform's
 * call puts a stream marker in the `<sha256 hex of the body>` line instead:
 * `substrat-wire-stream/1:<declared length>:<sha256 hex of the route's metadata header>`. Same line,
 * so both versions keep their line counts, and the marker leads with its own tag, so an entry that can
 * parse it carries that text, which is how the uploader tells it does ({@link WIRE_STREAM_MARKER_TAG}).
 * The verifier never reads such a body: it holds the request's `content-length` to the declared
 * length and the metadata header to its digest, the nonce stops the envelope being used twice, and
 * the bytes themselves are the caller's to check against what the receiver says it stored.
 *
 * Every refusal of a caller is the same value, {@link WIRE_REFUSED}: a caller cannot tell a wrong
 * audience from a bad signature, and neither can whoever it answers. The reason goes to
 * `onRefusal`, for metrics only. A fault of the deployment's own throws instead: a key set it
 * built some other way, a call expectation with no replay policy (or a cache with no pinned
 * scope), and a nonce cache that cannot answer.
 *
 * Imports nothing but its siblings `scope-store-envelope.ts`, `invocation-record.ts` and
 * `routed-geo.ts`, which import nothing, so an entry bundle that imports this subpath pulls in no
 * schema and no zod.
 */
import {
  FIELD_COVERAGE_HEADER,
  PARENT_REQUEST_ID_HEADER,
  PEER_CALL_HOLD_HEADER,
  PEER_CALL_HOLD_QUERY,
  PEER_CALL_PLACED_HEADER,
  PEER_CALL_PLACED_QUEUE,
  PEER_CALL_QUEUED,
  PEER_CALL_QUEUED_HEADER,
  PEER_CALL_QUEUED_QUERY,
  parentRequestIdOf,
} from './invocation-record.js';
import { GEO_CONTINENT_HEADER, GEO_COUNTRY_HEADER, GEO_REGION_HEADER, routedGeo } from './routed-geo.js';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  parseScopeStorePublicKeys,
  ScopeStoreKeyError,
  scopeStoreKeyId,
  scopeStoreSignerPublicKey,
  verifyScopeStoreEnvelope,
  type ScopeStoreKeyProblem,
} from './scope-store-envelope.js';

/** Every envelope version a verifier of this module accepts. */
export const WIRE_ENVELOPE_VERSIONS = Object.freeze([1, 2] as const);
export type WireEnvelopeVersion = (typeof WIRE_ENVELOPE_VERSIONS)[number];
/**
 * The newest envelope version this module verifies: what an entry built from it records that it
 * verifies (the capability record's `envelope`). Such an entry accepts every version in
 * {@link WIRE_ENVELOPE_VERSIONS}.
 */
export const WIRE_ENVELOPE_VERSION = 2;
/**
 * The version a signer sends when it is not told: version 1, until every verifier the fleet runs
 * knows version 2 and the signers switch (K-66, #3373).
 */
export const WIRE_SIGNED_VERSION_DEFAULT = 1 satisfies WireEnvelopeVersion;
/**
 * Each version's first line, spelled out: an entry that can parse version 2 carries its tag as text,
 * which is how the fleet walk tells, from a script's own modules, which versions its entry verifies.
 */
const TAGS = Object.freeze({ 1: 'substrat-wire/1', 2: 'substrat-wire/2' } as const);
/** The first line of an envelope of version `v`: the protocol and its version. */
export const wireEnvelopeTag = <V extends WireEnvelopeVersion>(v: V): (typeof TAGS)[V] => TAGS[v];
/** The first line of a version 1 envelope. */
export const WIRE_ENVELOPE_TAG = wireEnvelopeTag(1);
/** The request header carrying base64url of the canonical bytes. */
export const WIRE_ENVELOPE_HEADER = 'x-substrat-wire-envelope';
/** The request header carrying the base64url signature. */
export const WIRE_SIGNATURE_HEADER = 'x-substrat-wire-signature';
/** What a signer gives an envelope when it is not told: `exp = iat + 60`. */
export const WIRE_ENVELOPE_LIFETIME_SECONDS = 60;
/** The longest `exp - iat` a verifier accepts, and a signer mints. */
export const WIRE_ENVELOPE_MAX_LIFETIME_SECONDS = 120;
/** How far a verifier's clock may be from the signer's, on either side of `[iat, exp]`. */
export const WIRE_CLOCK_SKEW_SECONDS = 30;

export type WireIssuer = 'router' | 'platform';
export type WireKind = 'route' | 'call';

/** Whether a field is carried: always, possibly (empty when not), or never (always empty). */
export type WireFieldPresence = 'required' | 'optional' | 'absent';

export interface WireEnvelopeShape {
  /** The tenant and scope, as a pair: both ULIDs or both empty. */
  readonly scope: WireFieldPresence;
  readonly surface: WireFieldPresence;
  readonly vertical: WireFieldPresence;
  readonly body: WireFieldPresence;
}

/**
 * The (iss, kind) pairs version 1 admits and what each carries. Closed: a pair not here is
 * refused, so the control plane can never assert a routed request, and a route never claims
 * to bind a body it does not.
 */
const SHAPES: Readonly<Record<string, Readonly<Record<string, WireEnvelopeShape>>>> = {
  router: {
    // An end user's request the router resolved: always a tenant, a scope and a surface. The
    // body is a stream the router does not buffer, so a route binds none.
    route: { scope: 'required', surface: 'required', vertical: 'optional', body: 'absent' },
    // An internal call the router makes itself, such as a peer invocation.
    call: { scope: 'optional', surface: 'absent', vertical: 'optional', body: 'required' },
  },
  platform: {
    call: { scope: 'optional', surface: 'absent', vertical: 'absent', body: 'required' },
  },
};

/** What an (iss, kind) pair carries, or undefined when the envelope does not admit the pair. Both versions admit the same pairs. */
export function wireEnvelopeShape(iss: string, kind: string): WireEnvelopeShape | undefined {
  const byKind = Object.hasOwn(SHAPES, iss) ? SHAPES[iss] : undefined;
  return byKind && Object.hasOwn(byKind, kind) ? byKind[kind] : undefined;
}

/**
 * Who a version 2 call acts for (K-66): the calling app as itself, the platform, or a person whose
 * token the issuer minted for this target (`onBehalf`), bound by the token's SHA-256.
 */
export type WireActor = 'app' | 'platform' | `person:${string}`;

/** The person actor that binds `token`: `person:` and the SHA-256 hex of its UTF-8. */
export async function wirePersonActor(token: string): Promise<WireActor> {
  return `person:${await wireDigest(token)}`;
}

/** The actor grammar, in one place: `app`, `platform`, or `person:` and 64 lowercase hex. */
const isWireActor = (value: string): value is WireActor => value === 'app' || value === 'platform' || /^person:[0-9a-f]{64}$/.test(value);

/**
 * Version 2's caller lines for one envelope (K-66's closed table), as one of the rows an (iss, kind)
 * pair may carry:
 *
 * - `none`: no caller and no actor (a route).
 * - `platform`: no caller, and the actor `platform` (a call the control plane signs, or one the
 *   router makes for the platform: a connector call or probe).
 * - `peer`: the calling app and scope, and the actor `app` or a person (a peer invocation).
 */
export type WireCallerShape = 'none' | 'platform' | 'peer';

/**
 * The rows version 2 admits for an (iss, kind) pair. The router's call admits two, told apart by
 * the target endpoint ({@link wireCallerShapeOf}), which the verifier checks against the target.
 */
export function wireCallerShape(iss: string, kind: string): readonly WireCallerShape[] {
  // `peer` on a route only at the MCP endpoint ({@link wireCallerShapesOf}): K-66 amended (#4149).
  if (iss === 'router' && kind === 'route') return ['none', 'peer'];
  if (iss === 'router' && kind === 'call') return ['peer', 'platform'];
  if (iss === 'platform' && kind === 'call') return ['platform'];
  return [];
}

/** Which row a version 2 envelope's caller lines are, or undefined when they are no row. */
function callerRowOf(callerApp: string, callerScope: string, actor: string): WireCallerShape | undefined {
  if (callerApp === '' && callerScope === '' && actor === '') return 'none';
  if (callerApp === '' && callerScope === '' && actor === 'platform') return 'platform';
  if (isText(callerApp) && callerApp !== '' && ULID.test(callerScope) && isWireActor(actor) && actor !== 'platform') return 'peer';
  return undefined;
}

/** The row a version 2 envelope's claims carry. */
const callerRowOfClaims = (claims: WireClaims) => callerRowOf(claims.callerApp ?? '', claims.callerScope ?? '', claims.actor ?? '');

/** The peer invocation's path: a target at which the router's call names its caller. */
const PEER_INVOCATION_PATH = '/internal/vertical-invoke';

/**
 * The targets at which the router's call names its caller (K-66's `peer` row): the peer invocation,
 * and a message one app's broker relays to another's (K-74, #3469), where the caller is the sending
 * app and scope, acting as itself. Spelled out, as `ROUTER_CALLS` is.
 */
const CALLER_NAMING_PATHS: readonly string[] = Object.freeze([PEER_INVOCATION_PATH, '/internal/broker-relay']);

/**
 * The row the router's call to `target` (a pathname, with or without its search) must carry: `peer`
 * at a caller-naming target, `platform` at every other endpoint the router calls. For a route it is
 * `none`, the row of every request off the internet; {@link wireCallerShapesOf} adds the one target
 * a route may also name its caller at.
 */
export function wireCallerShapeOf(iss: WireIssuer, kind: WireKind, target: string): WireCallerShape {
  if (kind === 'route') return 'none';
  if (iss === 'platform') return 'platform';
  const pathname = target.split('?', 1)[0] ?? '';
  return CALLER_NAMING_PATHS.includes(pathname) ? 'peer' : 'platform';
}

/**
 * The routes at which the router's route may name its caller (K-66 amended, #4149): the fleet MCP
 * endpoint, where the internal MCP line (#3360) delivers a master app's call as an ordinary request.
 * The router names the calling app and scope as the dispatch proved them, and the person whose
 * bearer it carries (`person:` and that bearer's digest); it signs that only for a line delivery,
 * never for a request off the internet, which keeps `none`.
 */
// `MCP_ENDPOINT_PATH` in `mcp.ts`, spelled here because this subpath imports no other module but a
// sibling subpath (#1998); contracts' wire-signing test holds the two equal.
const CALLER_NAMING_ROUTES: readonly string[] = Object.freeze(['/api/mcp']);

/**
 * Every row an envelope to `target` may carry, which the signer and the verifier hold it to: the one
 * {@link wireCallerShapeOf} names, and on the router's route to a caller-naming route, `peer` too.
 */
export function wireCallerShapesOf(iss: WireIssuer, kind: WireKind, target: string): readonly WireCallerShape[] {
  const pathname = target.split('?', 1)[0] ?? '';
  if (iss === 'router' && kind === 'route' && CALLER_NAMING_ROUTES.includes(pathname)) return ['none', 'peer'];
  return [wireCallerShapeOf(iss, kind, target)];
}

/**
 * A platform call whose body is the file itself, sent as it is read (RFC §3.6, Q5): what its envelope
 * binds instead of the body is the declared length and the metadata `header`, which describes the
 * bytes and names the scope.
 */
export interface WireStreamCall {
  readonly method: string;
  readonly path: string;
  /** The request header the marker binds by its SHA-256. */
  readonly header: string;
}

/**
 * The routes whose call carries a stream marker rather than a body digest, and the header each binds.
 * Spelled out rather than imported from `wire-headers.ts`, as `ROUTER_CALLS` is; `wire-signing.test.ts`
 * pins the header to `CONNECTOR_ATTACHMENT_META_HEADER`.
 */
export const WIRE_STREAM_CALLS: readonly WireStreamCall[] = Object.freeze([
  Object.freeze({ method: 'POST', path: '/internal/connector-attachment-stream', header: 'x-substrat-attachment-meta' }),
]);

/** The streamed call ({@link WIRE_STREAM_CALLS}) a request goes to, by its method and exact pathname, or `undefined`. */
export function wireStreamCallOf(method: string, pathname: string): WireStreamCall | undefined {
  return WIRE_STREAM_CALLS.find((c) => c.method === method.toUpperCase() && c.path === pathname);
}

/**
 * The stream marker's tag, the first part of the marker itself. An entry that can verify a streamed
 * call parses markers, so its text carries this, and the uploader and the fleet walk read it there
 * (the capability record's `streamMarker`), as they read version 2's tag.
 */
export const WIRE_STREAM_MARKER_TAG = 'substrat-wire-stream/1';

/** What a stream marker binds: the declared length of the body, and the SHA-256 of the bound header's value. */
export interface WireStreamMarker {
  readonly length: number;
  readonly headerDigest: string;
}

/** A length as `String(n)` writes a safe integer: no sign, no leading zero, at most 16 digits. */
const LENGTH = /^(0|[1-9]\d{0,15})$/;

/** The marker a body line carries, or `undefined` when it is not one (a digest, empty, anything else). */
export function wireStreamMarkerOf(bodyLine: string | null): WireStreamMarker | undefined {
  if (bodyLine === null || !bodyLine.startsWith(`${WIRE_STREAM_MARKER_TAG}:`)) return undefined;
  const [length, headerDigest, ...rest] = bodyLine.slice(WIRE_STREAM_MARKER_TAG.length + 1).split(':');
  if (rest.length > 0 || length === undefined || headerDigest === undefined) return undefined;
  if (!LENGTH.test(length) || !Number.isSafeInteger(Number(length)) || !DIGEST.test(headerDigest)) return undefined;
  return { length: Number(length), headerDigest };
}

/** One envelope's fields. An absent field is `null`, never an empty string. */
export interface WireClaims {
  readonly v: WireEnvelopeVersion;
  readonly iss: WireIssuer;
  readonly kind: WireKind;
  readonly kid: string;
  readonly aud: string;
  readonly tenantId: string | null;
  readonly scopeId: string | null;
  readonly surface: string | null;
  readonly vertical: string | null;
  /** Version 2: the calling app's slug, on a peer invocation. Always null on version 1. */
  readonly callerApp: string | null;
  /** Version 2: the calling scope's id, on a peer invocation. Always null on version 1. */
  readonly callerScope: string | null;
  /** Version 2: who the call acts for, on every call. Always null on a route and on version 1. */
  readonly actor: WireActor | null;
  readonly method: string;
  readonly targetDigest: string;
  /**
   * The body line as signed: a call's body digest, or on a streamed call a stream marker
   * ({@link wireStreamMarkerOf} reads it). Null on a route.
   */
  readonly bodyDigest: string | null;
  readonly iat: number;
  readonly exp: number;
  readonly nonce: string;
}

/** How many lines each version's encoding has. */
const LINES: Readonly<Record<WireEnvelopeVersion, number>> = Object.freeze({ 1: 15, 2: 18 });
/** Version 2's three caller lines sit after the ninth line, `<vertical>`. */
const CALLER_AT = 9;
/** The ULID grammar the router asserts and vertical-host's `ROUTED_ID` reads. */
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/**
 * An HTTP method token (RFC 9110 `tchar`) with its letters upper-cased, as `wireRequestBinding` gives
 * it. At most 32 characters: the longest registered method, UPDATEREDIRECTREF, is 17, and the bound
 * only keeps an unregistered token from making the line unbounded.
 */
const METHOD = /^[!#$%&'*+.^_`|~0-9A-Z-]{1,32}$/;
const DIGEST = /^[0-9a-f]{64}$/;
// At most 15 digits, no sign and no leading zero: the text `String(n)` gives for an integer below 10^15.
const SECONDS = /^(0|[1-9]\d{0,14})$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Half a surrogate pair: UTF-8 cannot carry it, so the bytes signed would name another string. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** The longest opaque field (aud, surface, vertical), in UTF-16 code units. */
const MAX_TEXT = 255;

/** An opaque field: every other field's grammar is ASCII, so this is the one place well-formedness is judged. */
const isText = (value: string) => value.length <= MAX_TEXT && !CONTROL.test(value) && !LONE_SURROGATE.test(value);
/** An envelope's audience, the deployment's script name: present, and text the encoder carries. */
const isWireAudience = (value: string) => value !== '' && isText(value);

/**
 * Whether `text` is the canonical base64url of exactly `length` bytes, as the store module judges
 * it: so a kid is 11 characters and a nonce 22, with their unused trailing bits zero.
 */
function isCanonicalBase64Url(text: string, length: number): boolean {
  const bytes = base64UrlToBytes(text);
  return bytes?.length === length && bytesToBase64Url(bytes) === text;
}

/** Whether one line's text is what `presence` allows: empty, or a non-empty value `valid` accepts. */
function admits(presence: WireFieldPresence, value: string, valid: (value: string) => boolean): boolean {
  if (value === '') return presence !== 'required';
  return presence !== 'absent' && valid(value);
}

/** The claims those bytes name, or undefined when they are not exactly what the encoder emits. */
export function parseWireEnvelope(canonical: string): WireClaims | undefined {
  const all = canonical.split('\n');
  const v = WIRE_ENVELOPE_VERSIONS.find((version) => all[0] === wireEnvelopeTag(version));
  if (v === undefined || all.length !== LINES[v]) return undefined;
  // Version 2's caller lines, taken out so the fifteen shared lines read as version 1's.
  const [callerApp, callerScope, actor] = v === 2 ? all.splice(CALLER_AT, 3) : ['', '', ''];
  const [, iss, kind, kid, aud, tenantId, scopeId, surface, vertical, method, targetDigest, bodyDigest, iat, exp, nonce] =
    all as [string, string, string, string, string, string, string, string, string, string, string, string, string, string, string];
  const shape = wireEnvelopeShape(iss, kind);
  if (!shape) return undefined;
  if (v === 2) {
    const row = callerRowOf(callerApp!, callerScope!, actor!);
    if (row === undefined || !wireCallerShape(iss, kind).includes(row)) return undefined;
    // A route names its caller only for a line delivery, which carries the person whose bearer it
    // is (K-66 amended, #4149): `app` is a peer invocation's actor, never a route's.
    if (kind === 'route' && row === 'peer' && !actor!.startsWith('person:')) return undefined;
  }
  if (!isCanonicalBase64Url(kid, 8) || !isCanonicalBase64Url(nonce, 16)) return undefined;
  if (!isWireAudience(aud)) return undefined;
  if ((tenantId === '') !== (scopeId === '')) return undefined;
  if (!admits(shape.scope, tenantId, (id) => ULID.test(id)) || !admits(shape.scope, scopeId, (id) => ULID.test(id))) return undefined;
  if (!admits(shape.surface, surface, isText) || !admits(shape.vertical, vertical, isText)) return undefined;
  // A body line is a digest, or a stream marker on the platform's call: only the platform streams a
  // body to a deployment, and the verifier holds a marker to the routes that take one.
  const bodyLine = (d: string) => DIGEST.test(d) || (iss === 'platform' && wireStreamMarkerOf(d) !== undefined);
  if (!METHOD.test(method) || !DIGEST.test(targetDigest) || !admits(shape.body, bodyDigest, bodyLine)) return undefined;
  if (!SECONDS.test(iat) || !SECONDS.test(exp)) return undefined;
  const orNull = (value: string) => (value === '' ? null : value);
  return {
    v,
    iss: iss as WireIssuer,
    kind: kind as WireKind,
    kid,
    aud,
    tenantId: orNull(tenantId),
    scopeId: orNull(scopeId),
    surface: orNull(surface),
    vertical: orNull(vertical),
    callerApp: orNull(callerApp!),
    callerScope: orNull(callerScope!),
    actor: orNull(actor!) as WireActor | null,
    method,
    targetDigest,
    bodyDigest: orNull(bodyDigest),
    iat: Number(iat),
    exp: Number(exp),
    nonce,
  };
}

/**
 * The canonical text a header carries and the claims it names, or undefined when the header is not
 * base64url of exactly what the encoder emits. Nothing is verified here: the verifier decodes with
 * this, and an entry may read the claims beforehand only to choose what to verify them against.
 */
export function decodeWireEnvelope(header: string): { readonly canonical: string; readonly claims: WireClaims } | undefined {
  const bytes = base64UrlToBytes(header);
  if (!bytes) return undefined;
  let canonical: string;
  try {
    // Fatal and BOM-keeping, so decoding and re-encoding gives back exactly these bytes.
    canonical = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
  const claims = parseWireEnvelope(canonical);
  return claims ? { canonical, claims } : undefined;
}

/**
 * The encoder's refusal of claims no verifier would accept: a field the parser would refuse, a body
 * where the pair binds none or none where it binds one, a lifetime past the maximum. Its own class, so
 * a signer counts it as `claims` and every other throw as `error` (RFC §8).
 */
export class WireClaimsError extends Error {
  override readonly name = 'WireClaimsError';
}

/**
 * Fifteen lines (version 1) or eighteen (version 2), no trailing newline. Throws
 * {@link WireClaimsError} on a field the parser would refuse, and on caller lines on version 1.
 */
export function canonicalWireEnvelope(claims: WireClaims): string {
  if (!WIRE_ENVELOPE_VERSIONS.includes(claims.v)) throw new WireClaimsError(`unknown wire envelope version ${String(claims.v)}`);
  // `!= null`: version 1 has no line to carry them, so naming one there is never silently dropped.
  if (claims.v === 1 && (claims.callerApp != null || claims.callerScope != null || claims.actor != null)) {
    throw new WireClaimsError('a version 1 envelope carries no caller and no actor');
  }
  for (const time of [claims.iat, claims.exp]) {
    if (!Number.isSafeInteger(time) || time < 0) throw new WireClaimsError('a wire envelope time is not a non-negative integer');
  }
  const optional = (value: string | null) => {
    if (value === '') throw new WireClaimsError('a wire envelope field is empty: an absent field is null');
    return value ?? '';
  };
  const lines = [
    wireEnvelopeTag(claims.v),
    claims.iss,
    claims.kind,
    claims.kid,
    claims.aud,
    optional(claims.tenantId),
    optional(claims.scopeId),
    optional(claims.surface),
    optional(claims.vertical),
    ...(claims.v === 2 ? [optional(claims.callerApp ?? null), optional(claims.callerScope ?? null), optional(claims.actor ?? null)] : []),
    claims.method,
    claims.targetDigest,
    optional(claims.bodyDigest),
    String(claims.iat),
    String(claims.exp),
    claims.nonce,
  ];
  if (lines.some((line) => line.includes('\n'))) throw new WireClaimsError('a wire envelope field contains a newline');
  const canonical = lines.join('\n');
  if (!parseWireEnvelope(canonical)) throw new WireClaimsError('a wire envelope field is malformed');
  return canonical;
}

/** A body or a target, as the bytes a digest is taken over. A string is its UTF-8. */
export type WireBytes = string | ArrayBuffer | ArrayBufferView;

function bytesOf(data: WireBytes): Uint8Array<ArrayBuffer> {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  const view = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  // Web Crypto copies what it is given, so only a shared buffer needs copying here, to type as one.
  return view.buffer instanceof ArrayBuffer ? (view as Uint8Array<ArrayBuffer>) : view.slice();
}

/** SHA-256 of the exact bytes, lowercase hex: for a string, the store's body digest. */
export async function wireDigest(data: WireBytes): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytesOf(data));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * What an envelope binds of a request, read the same way by the signer (from the request it is
 * about to send) and the verifier (from the request it received): the method, upper-cased, and
 * the target, the URL's pathname plus its search as the URL API serializes them. The fragment
 * never travels, and an empty `?` reads as no query on both ends.
 */
export function wireRequestBinding(request: { readonly method: string; readonly url: string }): {
  readonly method: string;
  readonly target: string;
} {
  const url = new URL(request.url);
  return { method: request.method.toUpperCase(), target: `${url.pathname}${url.search}` };
}

/** A signing key that is present but cannot be used. Its message never carries the key. */
export class WireKeyError extends Error {
  override readonly name = 'WireKeyError';
  constructor(
    message: string,
    readonly reason: ScopeStoreKeyProblem,
  ) {
    super(message);
  }
}

/** An imported private key and the key id its envelopes name. Import once per isolate. */
export interface WireSigningKey {
  readonly kid: string;
  readonly publicKey: string;
  readonly key: CryptoKey;
}

/**
 * Import a PKCS8 Ed25519 private key (base64url) for signing. The key is judged by the store
 * module's own check (only the 48-byte PKCS8 v1 form, never a small-order point), so the store
 * key tooling's `generate` and `doctor` accept and refuse the same values. Throws
 * {@link WireKeyError} when it is unusable.
 */
export async function importWireSigningKey(pkcs8: string): Promise<WireSigningKey> {
  let signer: { readonly publicKey: string; readonly kid: string };
  try {
    signer = await scopeStoreSignerPublicKey(pkcs8);
  } catch (error) {
    if (error instanceof ScopeStoreKeyError) {
      throw new WireKeyError(`the wire signing key is unusable (${error.reason})`, error.reason);
    }
    throw error;
  }
  // Accepted above, so it decodes. Not extractable: nothing reads it back out of the isolate.
  const key = await crypto.subtle.importKey('pkcs8', bytesOf(base64UrlToBytes(pkcs8)!), { name: 'Ed25519' }, false, ['sign']);
  return Object.freeze({ kid: signer.kid, publicKey: signer.publicKey, key });
}

/** What a signer is told. Absent optional fields are omitted or `null`. */
export interface WireEnvelopeInput {
  /** Defaults to {@link WIRE_SIGNED_VERSION_DEFAULT}, version 1. */
  readonly v?: WireEnvelopeVersion;
  readonly iss: WireIssuer;
  readonly kind: WireKind;
  readonly aud: string;
  readonly tenantId?: string | null;
  readonly scopeId?: string | null;
  readonly surface?: string | null;
  readonly vertical?: string | null;
  /**
   * Version 2 only (K-66): the caller as the dispatch knows it, never as the caller's request says,
   * and who the call acts for. A row version 2's table does not admit is refused by the encoder.
   */
  readonly callerApp?: string | null;
  readonly callerScope?: string | null;
  readonly actor?: WireActor | null;
  /** From {@link wireRequestBinding} over the request being sent. */
  readonly method: string;
  readonly target: string;
  /** A call's exact body (an empty one is `''`). A route takes none. */
  readonly body?: WireBytes;
  /**
   * Instead of `body`, on a streamed call ({@link WIRE_STREAM_CALLS}) only: the length the body is
   * sent at and the value of the header the route's marker binds. The body is never read.
   */
  readonly stream?: WireStreamBinding;
  /** Defaults to now. */
  readonly iat?: number;
  /** Defaults to `iat` + {@link WIRE_ENVELOPE_LIFETIME_SECONDS}. */
  readonly exp?: number;
  /** Defaults to 16 random bytes. */
  readonly nonce?: string;
}

export interface IssuedWireEnvelope {
  readonly claims: WireClaims;
  readonly canonical: string;
  /** {@link WIRE_ENVELOPE_HEADER} carries it: base64url of the canonical UTF-8 bytes. */
  readonly header: string;
  /** {@link WIRE_SIGNATURE_HEADER} carries it. */
  readonly signature: string;
}

/** What a streamed call's marker binds, as the signer is given it. */
export interface WireStreamBinding {
  /** The exact number of bytes the body is sent with, which its `content-length` says. */
  readonly length: number;
  /** The value of the route's bound header ({@link WireStreamCall.header}), exactly as sent. */
  readonly header: string;
}

/** The body line a streamed call's envelope carries: the marker over `stream`. */
async function streamMarkerLine(stream: WireStreamBinding): Promise<string> {
  if (!Number.isSafeInteger(stream.length) || stream.length < 0) throw new WireClaimsError('a streamed body’s length is a non-negative integer');
  if (typeof stream.header !== 'string') throw new WireClaimsError('a streamed call binds its header: pass its value');
  return `${WIRE_STREAM_MARKER_TAG}:${stream.length}:${await wireDigest(stream.header)}`;
}

/** Build, digest and sign one envelope. Throws {@link WireClaimsError} on an input no verifier would accept. */
export async function signWireEnvelope(key: WireSigningKey, input: WireEnvelopeInput): Promise<IssuedWireEnvelope> {
  // A pair the table does not admit fails in the encoder below, as malformed.
  const body = wireEnvelopeShape(input.iss, input.kind)?.body;
  if (input.stream !== undefined) {
    if (input.body !== undefined) throw new WireClaimsError('a streamed call binds its marker, not its body: pass one');
    const pathname = input.target.split('?', 1)[0] ?? '';
    if (input.iss !== 'platform' || input.kind !== 'call' || !wireStreamCallOf(input.method, pathname)) {
      throw new WireClaimsError('only the platform’s call to a streamed route carries a stream marker');
    }
  }
  if (body === 'absent' && input.body !== undefined) throw new WireClaimsError(`a ${input.kind} envelope binds no body`);
  // `== null`, as the verifier reads it: a null body is a read that failed, never the empty body.
  if (body === 'required' && input.body == null && input.stream === undefined) {
    throw new WireClaimsError(`a ${input.kind} envelope binds its body: pass it, empty or not`);
  }
  const iat = input.iat ?? Math.floor(Date.now() / 1000);
  const exp = input.exp ?? iat + WIRE_ENVELOPE_LIFETIME_SECONDS;
  if (!lifetimeAdmitted(iat, exp)) throw new WireClaimsError('a wire envelope lives for at most the maximum lifetime, and ends after it starts');
  const v = input.v ?? WIRE_SIGNED_VERSION_DEFAULT;
  const claims: WireClaims = {
    v,
    iss: input.iss,
    kind: input.kind,
    kid: key.kid,
    aud: input.aud,
    tenantId: input.tenantId ?? null,
    scopeId: input.scopeId ?? null,
    surface: input.surface ?? null,
    vertical: input.vertical ?? null,
    callerApp: input.callerApp ?? null,
    callerScope: input.callerScope ?? null,
    actor: input.actor ?? null,
    method: input.method,
    targetDigest: await wireDigest(input.target),
    bodyDigest: input.stream !== undefined ? await streamMarkerLine(input.stream) : input.body === undefined ? null : await wireDigest(input.body),
    iat,
    exp,
    nonce: input.nonce ?? bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16))),
  };
  const canonical = canonicalWireEnvelope(claims);
  // The rows the parser cannot judge alone: the router names its caller exactly at the targets that
  // take one. A signer that would send another row is refused here, as the verifier would refuse it.
  const row = callerRowOfClaims(claims);
  const rows = wireCallerShapesOf(claims.iss, claims.kind, input.target);
  if (v === 2 && (row === undefined || !rows.includes(row))) {
    throw new WireClaimsError(`a version 2 ${claims.kind} to this target carries the ${rows.join(' or ')} caller row`);
  }
  const bytes = new TextEncoder().encode(canonical);
  const signature = await crypto.subtle.sign('Ed25519', key.key, bytes);
  return { claims, canonical, header: bytesToBase64Url(bytes), signature: bytesToBase64Url(new Uint8Array(signature)) };
}

function lifetimeAdmitted(iat: number, exp: number): boolean {
  return exp > iat && exp - iat <= WIRE_ENVELOPE_MAX_LIFETIME_SECONDS;
}

/**
 * The public keys a deployment verifies with, per issuer, by key id. Only {@link wireVerificationKeys}
 * makes one, and only the same copy of this module accepts it: the mark is held by the module
 * instance, so a key set built by a second copy of the package (two bundled versions, say) throws
 * on every call. Build the key set and verify in the same bundle.
 */
export interface WireVerificationKeys {
  readonly router: ReadonlyMap<string, string>;
  readonly platform: ReadonlyMap<string, string>;
}

/**
 * The verifier's own copy of each key set it was handed, by the object returned. The returned maps
 * are for reading; a caller that mutates one (`keys.platform.set(…)`) changes nothing the verifier
 * uses, so the both-issuers refusal cannot be undone after the fact.
 */
const PREPARED = new WeakMap<WireVerificationKeys, { readonly router: ReadonlyMap<string, string>; readonly platform: ReadonlyMap<string, string> }>();

/**
 * Each issuer's public keys, from the configured lists: raw Ed25519 keys, base64url, separated
 * by commas, as the store's lists are and refused for the same faults. An unset or blank list is
 * no keys, which verifies nothing. Throws on a key listed for both issuers: whoever holds the
 * router's private key could then sign as the platform.
 */
export async function wireVerificationKeys(config: { readonly router?: string; readonly platform?: string }): Promise<WireVerificationKeys> {
  const listed = (text: string | undefined) => (text?.trim() ? parseScopeStorePublicKeys(text) : []);
  const router = listed(config.router);
  const platform = listed(config.platform);
  if (router.some((key) => platform.includes(key))) throw new Error('a wire public key is listed for both issuers');
  // The list parser refused a key listed twice, and canonical spelling makes equal text equal bytes.
  const byKid = async (keys: readonly string[]) => new Map(await Promise.all(keys.map(async (key) => [await scopeStoreKeyId(key), key] as const)));
  const own = Object.freeze({ router: await byKid(router), platform: await byKid(platform) });
  const keys: WireVerificationKeys = Object.freeze({ router: new Map(own.router), platform: new Map(own.platform) });
  PREPARED.set(keys, own);
  return keys;
}

/**
 * Where a deployment records the nonces of envelopes it accepted, so a replay inside the window
 * is refused. An interface only: the RFC puts the store in the scope's own object, for the calls
 * that change state.
 */
export interface WireNonceCache {
  /**
   * Record `nonce` as spent until `until` (Unix seconds) and answer whether it was unspent. It
   * answers `true` at most once per nonce while recorded, concurrent claims included, and may
   * forget a nonce after `until`, and a claim made after `until` by its own clock answers `false`:
   * that is what makes forgetting safe. The verifier also refuses, without asking, a claim it would
   * make after `until` by its own clock (a slow body). Only `true` itself is acceptance: any other
   * answer refuses. A cache that cannot answer throws, and the verifier never reads a throw as
   * acceptance. The entry bounds each claim in time and treats a timeout as that throw.
   */
  claim(nonce: string, until: number): boolean | Promise<boolean>;
}

/**
 * How a call is held against replay, stated by the endpoint, never defaulted: `'none'` keeps no
 * nonce memory, so a replay inside the window is accepted (a read, an idempotent call); a cache
 * spends each nonce once (a call that changes state). A call expectation without one throws.
 */
export type WireReplayPolicy = 'none' | WireNonceCache;

/** What a deployment expects of an envelope: who signs, for whom, and the request it rides on. */
interface WireExpectationOf<K extends WireKind> {
  readonly iss: WireIssuer;
  readonly kind: K;
  /** This deployment's own name. An empty one matches nothing. */
  readonly aud: string;
  /** From {@link wireRequestBinding} over the request received. */
  readonly method: string;
  readonly target: string;
  /** When given, the envelope must name exactly this tenant. */
  readonly tenantId?: string;
  /** When given, the envelope must name exactly this scope. */
  readonly scopeId?: string;
  /**
   * The oldest envelope version admitted (K-66): `2` refuses a validly signed version 1 envelope as
   * `version`. Absent is `1`, so both versions are admitted, as before version 1 could be refused.
   */
  readonly minVersion?: WireEnvelopeVersion;
}

/**
 * A call's body, read on demand: the verifier calls it only when the body is the next check, after
 * the signature, the audience, the lifetime, the clock, the method and the target have passed, so an
 * envelope refused for any of those never costs a read. The tenant and scope pins, and a nonce claim,
 * come after it, in the order §3.4 of the RFC fixes. It answers `null` when the body could not be read, which is refused as `body`.
 */
export type WireBodyReader = () => WireBytes | null | Promise<WireBytes | null>;

/**
 * What a streamed call ({@link WIRE_STREAM_CALLS}) is held to in place of its body, read off the request
 * as received: its `content-length`, and the value of the header the route's marker binds. Each is
 * `null` when the request has none, which is refused as `body`.
 */
export interface WireStreamExpectation {
  readonly contentLength: string | null;
  readonly header: string | null;
}

export type WireExpectation =
  | WireExpectationOf<'route'>
  | (WireExpectationOf<'call'> &
      (
        | {
            /** The exact body received, read before any of it is acted on; or a reader that reads it then. */
            readonly body: WireBytes | WireBodyReader;
            readonly stream?: undefined;
          }
        | {
            /**
             * On a streamed call's route only (an expectation naming another throws, as the deployment's
             * fault): what the stream marker is held to. The body is never read.
             */
            readonly stream: WireStreamExpectation;
            readonly body?: undefined;
          }
      ) & {
        /** Required: an endpoint that forgets to say fails closed, rather than accepting replays. */
        readonly replay: WireReplayPolicy;
      });

/** Why an envelope was refused, in the order the verifier checks. For metrics only. */
export const WIRE_REFUSAL_REASONS = [
  'missing',
  'malformed',
  'issuer',
  'kind',
  'kid',
  'signature',
  // A validly signed envelope of a version this deployment no longer admits: version 1, once its
  // setting refuses it (K-66, {@link WIRE_ENVELOPE_MIN_VAR}).
  'version',
  'audience',
  'lifetime',
  'not-yet-valid',
  'expired',
  'method',
  'target',
  // Version 2 only: the caller row the envelope carries is not the one its target takes (K-66).
  'caller',
  'body',
  'scope',
  'claim-after-until',
  'replay',
] as const;
export type WireRefusalReason = (typeof WIRE_REFUSAL_REASONS)[number];

export interface WireAccepted {
  readonly ok: true;
  readonly claims: WireClaims;
}

/** The one refusal. Every failure returns this same object, so none can be told from another. */
export interface WireRefused {
  readonly ok: false;
}
export const WIRE_REFUSED: WireRefused = Object.freeze({ ok: false });

export type WireVerdict = WireAccepted | WireRefused;

/**
 * Every check a deployment makes on an envelope of either version, in one fixed order: present,
 * well-formed, the expected issuer and kind, a listed key id, the signature, then (all over signed
 * bytes) the version when version 1 is refused, the audience, the lifetime, the clock, the method, the target, version 2's caller row for
 * that target, a call's body (on a streamed route, its stream marker against the `content-length` and
 * the bound header, the body unread), any pinned tenant
 * and scope, and last a call's nonce when its policy keeps them, so an envelope that fails anything
 * else never spends a cache entry. A route keeps no nonces. `nowSeconds` is the time the request
 * arrived, not when its body finished reading.
 *
 * Returns {@link WIRE_REFUSED} for every failure of the caller's. `onRefusal` hears the reason; a
 * throw or a rejection from it is ignored. The deployment's own faults throw instead, so no counter
 * files them under a caller, and they are checked before anything else: a key set
 * {@link wireVerificationKeys} did not build, a call expectation whose replay policy is neither
 * `'none'` nor a cache, a cache with no pinned `scopeId` (a cache lives in one scope's object, so
 * the endpoint pins the scope it claims through), and a cache with no `clockSeconds` function. Two
 * more are found only when a nonce is about to be claimed, and throw then: a claim clock that reads
 * something other than a finite, non-negative number of seconds (a promise from an async clock
 * included), before the cache is asked; and a throw from the cache.
 */
export async function verifyWireEnvelope(input: {
  readonly headers: { get(name: string): string | null };
  readonly keys: WireVerificationKeys;
  readonly expected: WireExpectation;
  /** When the request arrived: what the envelope's window is judged against. */
  readonly nowSeconds: number;
  /**
   * The time now, read again just before a nonce is claimed, after the body has been read: the same
   * clock `nowSeconds` was read from. Required when the replay policy is a cache (it throws otherwise,
   * before anything is read). A claim that would come after the cache may have forgotten the nonce is
   * refused as `claim-after-until`.
   */
  readonly clockSeconds?: () => number;
  /** Whatever it returns is ignored; a promise it returns is awaited by nobody and its rejection caught. */
  readonly onRefusal?: (reason: WireRefusalReason) => unknown;
}): Promise<WireVerdict> {
  const refuse = (reason: WireRefusalReason): WireRefused => {
    try {
      // Metrics never decide a verdict, and an async counter that rejects must not crash the isolate.
      void Promise.resolve(input.onRefusal?.(reason)).catch(() => {});
    } catch {
      // A synchronous throw, likewise ignored.
    }
    return WIRE_REFUSED;
  };
  const { expected, keys, nowSeconds } = input;
  const own = PREPARED.get(keys);
  if (!own) throw new TypeError('verifyWireEnvelope takes the key set wireVerificationKeys built');
  const replay = expected.kind === 'call' ? expected.replay : 'none';
  if (replay !== 'none' && typeof (replay as Partial<WireNonceCache> | undefined)?.claim !== 'function') {
    throw new TypeError("a call's expectation states its replay policy: 'none' or a nonce cache");
  }
  // `== null`: an untyped `scopeId: null` pins nothing, so it is the same fault as leaving it out.
  if (replay !== 'none' && expected.scopeId == null) {
    throw new TypeError('a call that keeps nonces pins the scope whose object holds them');
  }
  // The claim clock is the deployment's, like `nowSeconds`; a default would mix an injected clock
  // with the wall clock, so a call that keeps nonces must hand it over, and it is checked here.
  if (replay !== 'none' && typeof input.clockSeconds !== 'function') {
    throw new TypeError('a call that keeps nonces takes a clockSeconds function to time its claim');
  }
  // A stream expectation leaves the body unread, so only a route listed as streamed may state one.
  const stream = expected.kind === 'call' ? expected.stream : undefined;
  if (stream != null && !wireStreamCallOf(expected.method, expected.target.split('?', 1)[0] ?? '')) {
    throw new TypeError('only a streamed route states a stream expectation');
  }
  const header = input.headers.get(WIRE_ENVELOPE_HEADER);
  const signature = input.headers.get(WIRE_SIGNATURE_HEADER);
  if (!header || !signature) return refuse('missing');
  const decoded = decodeWireEnvelope(header);
  if (!decoded) return refuse('malformed');
  const { canonical, claims } = decoded;
  // A stream marker is a body line only where the endpoint takes a stream: anywhere else it is not the
  // encoding the endpoint reads, so it is refused as malformed, before any key is looked up.
  const marker = wireStreamMarkerOf(claims.bodyDigest);
  if (marker !== undefined && stream == null) return refuse('malformed');
  if (claims.iss !== expected.iss) return refuse('issuer');
  if (claims.kind !== expected.kind) return refuse('kind');
  const publicKey = own[claims.iss].get(claims.kid);
  if (!publicKey) return refuse('kid');
  if (!(await verifyScopeStoreEnvelope(publicKey, canonical, signature))) return refuse('signature');
  // After the signature, so `version` counts only envelopes the issuer really sent: during the cutover,
  // a signer still on version 1 shows as exactly that, never mixed with forgeries.
  if (claims.v < (expected.minVersion ?? 1)) return refuse('version');
  if (claims.aud !== expected.aud) return refuse('audience');
  if (!lifetimeAdmitted(claims.iat, claims.exp)) return refuse('lifetime');
  // Negated, so a clock that is not a number fails both instead of passing both.
  if (!(nowSeconds >= claims.iat - WIRE_CLOCK_SKEW_SECONDS)) return refuse('not-yet-valid');
  if (!(nowSeconds <= claims.exp + WIRE_CLOCK_SKEW_SECONDS)) return refuse('expired');
  if (claims.method !== expected.method) return refuse('method');
  if (claims.targetDigest !== (await wireDigest(expected.target))) return refuse('target');
  // Over signed bytes, and the target is the one just matched: the router names its caller at the
  // targets that take one and nowhere else. Version 1 carries no caller lines to judge.
  if (claims.v === 2) {
    const row = callerRowOfClaims(claims);
    if (row === undefined || !wireCallerShapesOf(claims.iss, claims.kind, expected.target).includes(row)) return refuse('caller');
  }
  if (stream != null) {
    // A streamed call: its body is never read. The marker's length is the request's `content-length`,
    // which the runtime holds the bytes to, and the header that describes them is the one signed.
    // A digest where a marker belongs binds bytes this endpoint will not read, so it is refused too.
    if (
      marker === undefined ||
      stream.contentLength?.trim() !== String(marker.length) ||
      stream.header == null ||
      (await wireDigest(stream.header)) !== marker.headerDigest
    ) {
      return refuse('body');
    }
  } else if (expected.kind === 'call') {
    // A reader is read here and nowhere earlier. The type requires a call's body; an untyped caller
    // that leaves it out, or hands over the null of a body read that failed, is refused, never read
    // as an empty body.
    const body = typeof expected.body === 'function' ? await expected.body() : expected.body;
    if (body == null || claims.bodyDigest !== (await wireDigest(body))) return refuse('body');
  }
  if (expected.tenantId !== undefined && claims.tenantId !== expected.tenantId) return refuse('scope');
  if (expected.scopeId !== undefined && claims.scopeId !== expected.scopeId) return refuse('scope');
  if (replay !== 'none') {
    const until = claims.exp + WIRE_CLOCK_SKEW_SECONDS;
    const claimedAt = input.clockSeconds!();
    // The claim clock is the deployment's: a reading that is not a time is its fault, never a
    // caller's reason, and a negative one never reaches the cache. `Number.isFinite` does not coerce,
    // so it refuses a string, null or a promise as well as NaN and the infinities.
    if (!Number.isFinite(claimedAt) || claimedAt < 0) {
      throw new TypeError('clockSeconds read something other than a time in seconds');
    }
    // A cache may forget the nonce after `until`, so a claim made later could not see a replay. Its
    // own reason, so a slow body is not counted as one.
    if (!(claimedAt <= until)) return refuse('claim-after-until');
    if ((await replay.claim(claims.nonce, until)) !== true) return refuse('replay');
  }
  return { ok: true, claims };
}

/**
 * What a verified version 2 call says about who made it and for whom (K-66): the calling app and
 * scope on a peer invocation (null otherwise), and the actor, which every version 2 call carries.
 * Also what a route delivered on the internal MCP line says (K-66 amended, #4149): the calling app
 * and scope, and the person whose bearer the request carries. A route off the internet names none.
 */
export interface WireVerifiedCaller {
  readonly iss: WireIssuer;
  readonly callerApp: string | null;
  readonly callerScope: string | null;
  readonly actor: WireActor;
}

/**
 * Where the entry leaves what it verified, for the vertical's host in the same isolate to read: a
 * map keyed by the very request the entry hands on. A registry symbol, not a module variable, because
 * the entry and the vertical bundle their own copies of this module. Nothing outside the isolate can
 * write it, which is the point: a header or a body field is the caller's word, and K-66 forbids
 * reading the caller or the actor from either. The key names its value's shape: a change to
 * {@link WireVerifiedCaller} that an older reader would misread takes a new key.
 */
const VERIFIED_CALLERS = Symbol.for('substrat-run/wire-verified-caller/1');

function verifiedCallers(): WeakMap<object, WireVerifiedCaller> {
  const holder = globalThis as unknown as Record<symbol, unknown>;
  const existing = holder[VERIFIED_CALLERS];
  if (existing instanceof WeakMap) return existing as WeakMap<object, WireVerifiedCaller>;
  if (existing !== undefined) return new WeakMap(); // Something else under the key: read nothing, record nowhere shared.
  const created = new WeakMap<object, WireVerifiedCaller>();
  Object.defineProperty(globalThis, VERIFIED_CALLERS, { value: created, enumerable: false, writable: false, configurable: false });
  return created;
}

/**
 * The entry's half: record what a version 2 envelope's verified caller lines say, on the request it
 * hands the vertical. Only the platform entry calls it, with claims {@link verifyWireEnvelope}
 * accepted. A version 1 envelope and a route off the internet carry no caller, so nothing is recorded
 * for them; a route the internal MCP line delivered does (#4149).
 */
export function recordWireVerifiedCaller(request: Request, claims: WireClaims): void {
  // A route verified only as the `none` or the `peer` row, so a null actor is the whole test.
  if (claims.v !== 2 || claims.actor === null) return;
  verifiedCallers().set(
    request,
    Object.freeze({ iss: claims.iss, callerApp: claims.callerApp, callerScope: claims.callerScope, actor: claims.actor }),
  );
}

/**
 * The receiver's half: what the platform entry verified about the caller of `request`, or null when
 * it verified no version 2 envelope on it (a version 1 envelope, the shared credential alone, a
 * deployment with no entry, a route off the internet). A check that needs the caller or the actor refuses on null; it
 * never falls back to a header or a body field (K-66).
 */
export function wireVerifiedCallerOf(request: Request): WireVerifiedCaller | null {
  return verifiedCallers().get(request) ?? null;
}

/*
 * What a deployment is given at upload (RFC §5, §6) and what its entry writes per request (§8).
 * Named here, beside the envelope, so the entry that reads them and the uploader and readiness
 * report that will write and read them spell them one way.
 */

/** The router's public keys, a comma-separated list. Plain configuration: public keys are not secret. */
export const WIRE_ROUTER_KEYS_VAR = 'SUBSTRAT_WIRE_ROUTER_KEYS';
/** The control plane's public keys, a comma-separated list. */
export const WIRE_PLATFORM_KEYS_VAR = 'SUBSTRAT_WIRE_PLATFORM_KEYS';
/** The deployment's own dispatch name, which an envelope's `aud` must equal. */
export const WIRE_AUDIENCE_VAR = 'SUBSTRAT_WIRE_AUDIENCE';
/** The environment's down-channel state, one of {@link WIRE_STATES}. */
export const WIRE_STATE_VAR = 'SUBSTRAT_WIRE_STATE';

/**
 * The oldest envelope version the deployment admits (K-66): `2` once version 1 is refused. Given at
 * upload and by the fleet walk only while the control plane's own setting asks for it, and only beside
 * the key lists. Read by {@link wireEnvelopeMinOf}.
 */
export const WIRE_ENVELOPE_MIN_VAR = 'SUBSTRAT_WIRE_ENVELOPE_MIN';

/**
 * The oldest envelope version a setting admits: 2 for exactly `2` (around whitespace), 1 for anything
 * else, absent included. A wrong value fails toward admitting both versions, as {@link wireStateOf}
 * fails toward `dual`.
 */
export function wireEnvelopeMinOf(value: unknown): WireEnvelopeVersion {
  return typeof value === 'string' && value.trim() === '2' ? 2 : 1;
}

/** What a deployment accepts on a call down (RFC §5). */
export const WIRE_STATES = ['legacy-only', 'dual', 'signed-only'] as const;
export type WireState = (typeof WIRE_STATES)[number];

/**
 * A deployment's state from what its upload carries (RFC §5, Q3). No key list at all is
 * `legacy-only` whatever the setting says, so a deployment no upload gave keys behaves as it
 * did before the verifier existed. With keys, an explicit `legacy-only` or `signed-only` is
 * taken as said, and anything else (missing, unknown) reads as `dual`: a wrong value fails
 * toward accepting what is accepted today.
 */
export function wireStateOf(config: { readonly routerKeys?: unknown; readonly platformKeys?: unknown; readonly state?: unknown }): WireState {
  const listed = (value: unknown) => typeof value === 'string' && value.trim() !== '';
  if (!listed(config.routerKeys) && !listed(config.platformKeys)) return 'legacy-only';
  return config.state === 'legacy-only' || config.state === 'signed-only' ? config.state : 'dual';
}

/**
 * The state an upload gives a deployment unless the flip says otherwise (RFC §9): `dual`. Moving a
 * deployment to `signed-only` is the flip (follow-on 7), a person's act behind its own gate: the
 * control plane's down-channel setting asks for it, and the uploader and the fleet walk give it only
 * while that gate holds and only to a deployment whose bundle can serve it (control-plane-api's
 * `wireDownChannelFor` and `wireSignedOnlyHolds`).
 */
export const WIRE_UPLOAD_STATE = 'dual' satisfies WireState;

/** The states an upload may give a deployment it gives lists to: {@link WIRE_UPLOAD_STATE}, or `signed-only` after the flip. */
export type WireGivenState = Exclude<WireState, 'legacy-only'>;

/**
 * What one upload gives the deployment it uploads as `audience` (RFC §5, §6, step 2), as the settings
 * the entry reads: both key lists, its own name for the audience check, and the state
 * {@link WIRE_UPLOAD_STATE}, and {@link WIRE_ENVELOPE_MIN_VAR} only when version 1 is refused. The uploader
 * writes them as plain configuration. The lists are judged first
 * by {@link wireVerificationKeys}, the very function the entry loads them with, so an upload never gives
 * a deployment lists its verifier would refuse: it throws instead, and the caller gives nothing. Each
 * list must hold at least one key, and the audience must be one the encoder admits. Answers the kids
 * each list names, for the capability record (RFC §7, Q8).
 */
export async function wireUploadSettings(input: {
  readonly routerKeys: string;
  readonly platformKeys: string;
  readonly audience: string;
  /**
   * The oldest envelope version to admit (K-66). `2` adds {@link WIRE_ENVELOPE_MIN_VAR}; absent or `1`
   * adds nothing, so the settings are the four they were before version 1 could be refused.
   */
  readonly envelopeMin?: WireEnvelopeVersion;
  /**
   * The state to give (RFC §5): {@link WIRE_UPLOAD_STATE} when absent. `signed-only` only when the
   * caller has judged the flip's gate and the deployment's own bundle; nothing here judges either.
   */
  readonly state?: WireGivenState;
}): Promise<{
  readonly settings: readonly { readonly name: string; readonly text: string }[];
  readonly routerKids: string[];
  readonly platformKids: string[];
}> {
  if (!isWireAudience(input.audience)) throw new Error('a wire audience is a script name of 1 to 255 characters');
  const keys = await wireVerificationKeys({ router: input.routerKeys, platform: input.platformKeys });
  const routerKids = [...keys.router.keys()];
  const platformKids = [...keys.platform.keys()];
  if (routerKids.length === 0 || platformKids.length === 0) throw new Error('each wire issuer lists at least one key');
  return {
    settings: [
      { name: WIRE_ROUTER_KEYS_VAR, text: input.routerKeys.trim() },
      { name: WIRE_PLATFORM_KEYS_VAR, text: input.platformKeys.trim() },
      { name: WIRE_AUDIENCE_VAR, text: input.audience },
      { name: WIRE_STATE_VAR, text: input.state ?? WIRE_UPLOAD_STATE },
      ...(input.envelopeMin === 2 ? [{ name: WIRE_ENVELOPE_MIN_VAR, text: '2' }] : []),
    ],
    routerKids,
    platformKids,
  };
}

/** What an endpoint of a deployment accepts: the kind of envelope, and the issuers that may sign it. */
export interface WireEndpoint {
  readonly kind: WireKind;
  readonly issuers: readonly WireIssuer[];
}

const ROUTE_ENDPOINT: WireEndpoint = Object.freeze({ kind: 'route', issuers: Object.freeze(['router'] as const) });
const CALL_ENDPOINT: WireEndpoint = Object.freeze({ kind: 'call', issuers: Object.freeze(['platform'] as const) });
const PEER_INVOKE_ENDPOINT: WireEndpoint = Object.freeze({ kind: 'call', issuers: Object.freeze(['platform', 'router'] as const) });

/**
 * The internal calls the router makes itself, so the router may sign them as well as the platform:
 * the peer invocation, the connector call and probe (vertical-connectors.md §6.3), a message one
 * app's broker relays to another's (K-74, #3469), and the ask whether a store call's proof was spent
 * by its scope's door (B5, `STORE_PROOF_CONFIRM_PATH`). Spelled out rather than imported from
 * `vertical-connector.ts` and `broker-relay.ts`, which would pull their schemas into every bundle of
 * this module; `wire-signing.test.ts` pins them to `CONNECTOR_CALL_PATH`/`CONNECTOR_PROBE_PATH`/
 * `BROKER_RELAY_PATH`/`STORE_PROOF_CONFIRM_PATH`.
 */
const ROUTER_CALLS: readonly string[] = Object.freeze([
  '/internal/vertical-invoke',
  '/internal/connector-call',
  '/internal/connector-probe',
  '/internal/broker-relay',
  '/internal/store-proof-confirm',
]);

/** Decode `path` with `decoder`, skipping any run of escapes it cannot decode: Hono's `tryDecode`. */
function tryDecode(path: string, decoder: (text: string) => string): string {
  try {
    return decoder(path);
  } catch {
    return path.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
      try {
        return decoder(run);
      } catch {
        return run;
      }
    });
  }
}

/** Empty and `.` segments dropped and `..` resolved, as a lenient router could read the path. */
function collapsed(path: string): string {
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '..') segments.pop();
    else if (segment !== '' && segment !== '.') segments.push(segment);
  }
  return `/${segments.join('/')}`;
}

const INTERNAL = /^\/internal(?:\/|$)/i;

/**
 * Which envelope a deployment's endpoint accepts (RFC §3.4, check 3), by the request's path. The
 * internal surface vertical-host's `mountPlatformSurface` gates (`/internal/*`) takes calls from
 * the control plane, and its peer invocation and connector calls ({@link ROUTER_CALLS}) from the
 * router too, which makes those calls. Every other path is a routed request. A verifier judges by this, and a
 * signer signs what it says.
 *
 * The surface is matched on the path its router decodes (Hono's `getPath`: `decodeURI`, with `%25`
 * kept escaped), so the path is judged in every form a router could read it: as sent, decoded that
 * way, decoded fully, each with empty and dot segments collapsed, in any letter case. Any form under
 * `/internal` makes it a call: the stricter reading wins. Only the exact paths the router sends its
 * own calls to admit the router.
 */
export function wireEndpoint(pathname: string): WireEndpoint {
  const routed = tryDecode(pathname.includes('%25') ? pathname.replace(/%25/g, '%2525') : pathname, decodeURI);
  const forms = [pathname, routed, tryDecode(pathname, decodeURIComponent)];
  if (!forms.some((form) => INTERNAL.test(form) || INTERNAL.test(collapsed(form)))) return ROUTE_ENDPOINT;
  return ROUTER_CALLS.includes(pathname) ? PEER_INVOKE_ENDPOINT : CALL_ENDPOINT;
}

/**
 * The internal calls that take a body but change nothing, so a call to one keeps no nonce memory
 * (RFC §4): each only reads the scope it names. Named by the exact path the platform calls, so any
 * other spelling of one keeps nonces.
 */
export const WIRE_REPLAY_FREE_CALLS: readonly string[] = Object.freeze([
  '/internal/query',
  '/internal/redrain-count',
  '/internal/lifecycle-flow',
  '/internal/operation-series',
  '/internal/connector-grants',
  // A connector probe (vertical-connectors.md §6.3) reads no scope and writes nothing in the
  // vertical: any state it changes comes back in the response for the platform to apply. It names
  // no scope either, so there is no store a nonce could be kept in.
  '/internal/connector-probe',
]);

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * A call's replay policy as its endpoint states it (RFC §4), never inferred from what an envelope
 * names: `'none'` for a safe method or a call {@link WIRE_REPLAY_FREE_CALLS} lists, and `'nonce'`
 * for every other call, a new endpoint included, whether or not its envelope names a scope. A call
 * that keeps nonces and names no scope has no store to spend one in, which is its deployment's fault.
 */
export function wireReplayOf(method: string, pathname: string): 'none' | 'nonce' {
  return SAFE_METHODS.has(method.toUpperCase()) || WIRE_REPLAY_FREE_CALLS.includes(pathname) ? 'none' : 'nonce';
}

/**
 * How one request fared (RFC §8). `legacy-accepted` is an envelope refused beside a legacy
 * credential that was valid, and carries the refusal's reason; `refused` is an envelope refused
 * with no valid legacy credential beside it.
 */
export const WIRE_OUTCOMES = ['signed-accepted', 'legacy-accepted', 'dual-mismatch', 'refused', 'fault'] as const;
export type WireOutcome = (typeof WIRE_OUTCOMES)[number];

/**
 * Which of the deployment's own faults a `fault` was: its key lists could not be loaded, it has
 * no nonce store for a call that needs one, its nonce store threw or did not answer in time (or
 * was at its cap), the verifier threw for any other reason, or a call that keeps nonces named no
 * scope to spend one in (`unscoped`, RFC §4: no store can hold its nonce, whatever the version).
 * Append only: a reader that meets a kind it does not know counts it as a fault all the same.
 */
export const WIRE_FAULTS = ['keys', 'no-nonce-store', 'nonce-store', 'verifier', 'unscoped'] as const;
export type WireFault = (typeof WIRE_FAULTS)[number];

/**
 * The names of a thrown error that a fault's line repeats: the language's and the platform's own. A name
 * is the thrower's text, and the thrower may be the vertical's code, so any other is written `other`.
 * Append only.
 */
export const WIRE_FAULT_ERROR_NAMES = ['Error', 'TypeError', 'RangeError', 'AbortError', 'TimeoutError', 'DataCloneError'] as const;
/** What a `nonce-store` or `verifier` fault was: the entry's own time limit, or what was thrown, by name. */
export type WireFaultCause = (typeof WIRE_FAULT_ERROR_NAMES)[number] | 'timeout' | 'other';

/** The legacy credential beside the envelope: present and valid, present and not, or not sent. */
export type WireLegacyCredential = 'valid' | 'invalid' | 'absent';

/**
 * The line an entry writes for every request it judged (RFC §8), beside the invocation line and
 * sharing its request id. Never written in `legacy-only`. Names, ids and outcomes only: never a
 * header, a credential, a body or an error's text. Add fields; never rename one.
 */
export interface WireVerificationLine {
  readonly substrat: 'wire';
  readonly state: Exclude<WireState, 'legacy-only'>;
  /**
   * Who signed: the issuer the envelope was verified as. An envelope not verified is the endpoint's
   * one issuer, or `null` at an endpoint that admits two, since its claim is not trusted.
   */
  readonly issuer: WireIssuer | null;
  /** The kind the endpoint takes. */
  readonly kind: WireKind;
  readonly outcome: WireOutcome;
  /** Why the envelope was refused, beside `legacy-accepted` and `refused`; otherwise null. */
  readonly reason: WireRefusalReason | null;
  /** Beside `fault`; otherwise null. */
  readonly fault: WireFault | null;
  readonly legacy: WireLegacyCredential;
  /** The tenant and scope the request was served as, when a credential proved one. */
  readonly tenantId: string | null;
  readonly scopeId: string | null;
  /** The platform's `SUBSTRAT_VERSION_ID`, as on the invocation line. */
  readonly versionId: string | null;
  /**
   * The envelope version verified (K-66), so the switch to version 2 and the end of version 1 can be
   * watched; null when no envelope was verified. Absent from a line an entry wrote before version 2.
   */
  readonly envelope?: WireEnvelopeVersion | null;
  /** Beside a `nonce-store` or `verifier` fault: what was thrown, by name alone. Absent otherwise, and from an older entry. */
  readonly cause?: WireFaultCause;
  /** Beside `cause`: the three flags Cloudflare sets on an error from a call to an object, each true only when it is exactly `true` there. */
  readonly remote?: boolean;
  readonly retryable?: boolean;
  readonly overloaded?: boolean;
}

/** What a fault's line says of what was thrown: its name and Cloudflare's flags, never a message or a stack. */
export type WireFaultThrown = Required<Pick<WireVerificationLine, 'cause' | 'remote' | 'retryable' | 'overloaded'>>;

/*
 * The signers (RFC §5, §9 step 2): the router signs a route and its own calls, the control plane
 * signs its calls. Both decide through {@link wireSignerOf}, so they read their flag and their key,
 * put an envelope on a request and fall back when they cannot in exactly one way. The legacy
 * headers stay.
 */

/**
 * Whether a signer's `sign` flag (RFC §5) is on: exactly `on`, around whitespace. Absent, empty or
 * anything else is off, so a signer nobody configured adds nothing to any request.
 */
export function wireSigningOn(value: unknown): boolean {
  return typeof value === 'string' && value.trim() === 'on';
}

/** One isolate's signing key, imported once per configured value. */
let importedKey: { readonly pkcs8: string; readonly key: Promise<WireSigningKey> } | undefined;

/**
 * {@link importWireSigningKey}, once per isolate for a given value: the signer's key is imported on
 * the first request that needs it and reused after. A value that will not import keeps rejecting,
 * with the same {@link WireKeyError}, until the value changes.
 */
export function wireSigningKeyOf(pkcs8: string): Promise<WireSigningKey> {
  if (importedKey?.pkcs8 !== pkcs8) importedKey = { pkcs8, key: importWireSigningKey(pkcs8) };
  return importedKey.key;
}

/** What a signer names on one request, beside what the request itself says: its method, target and body. */
export type WireRequestClaims = Omit<WireEnvelopeInput, 'method' | 'target' | 'body'>;

/**
 * The request with one fresh envelope on it ({@link WIRE_ENVELOPE_HEADER} and
 * {@link WIRE_SIGNATURE_HEADER}), every other header kept as it was. The method and target are read
 * with {@link wireRequestBinding}, as the verifier reads them. A call binds the request's exact body,
 * read whole here and handed on as the same bytes (an absent body is the empty one, as the verifier
 * reads it); a route binds none, and its body is not read. Sign each attempt: a resend carries a
 * spent nonce (RFC §4).
 */
export async function signWireRequest(key: WireSigningKey, request: Request, claims: WireRequestClaims): Promise<Request> {
  return signedWith(key, request, claims, await bodyToBind(request, claims.kind));
}

/** A call's body, read once to be bound; a route binds none and its body is not read. */
const bodyToBind = async (request: Request, kind: WireKind) => (kind === 'call' && request.body !== null ? request.arrayBuffer() : undefined);

/** {@link signWireRequest} over a body already read (`undefined` for a route, or an absent body). */
async function signedWith(key: WireSigningKey, request: Request, claims: WireRequestClaims, body: ArrayBuffer | undefined): Promise<Request> {
  const { method, target } = wireRequestBinding(request);
  const issued = await signWireEnvelope(key, { ...claims, method, target, ...(claims.kind === 'call' ? { body: body ?? '' } : {}) });
  const headers = new Headers(request.headers);
  headers.set(WIRE_ENVELOPE_HEADER, issued.header);
  headers.set(WIRE_SIGNATURE_HEADER, issued.signature);
  return new Request(request, body === undefined ? { headers } : { headers, body });
}

/**
 * What a signer did with one request (RFC §8): signed it, or sent it as it came because it could
 * not, saying why: `unset` (no key), the key form's refusal (a {@link WireKeyError} reason), `claims`
 * (claims the encoder refuses), or `error` (anything else).
 */
export type WireSignResult =
  | { readonly request: Request; readonly outcome: 'signed' }
  | { readonly request: Request; readonly outcome: 'failed'; readonly reason: string };

/**
 * One signer's decision for one request. `named`, when given, adds the tenant and scope the call's
 * own body names, read from the bytes the signer already holds.
 */
export type WireSigner = (
  request: Request,
  claims: WireRequestClaims,
  named?: (request: Request, body: ArrayBuffer | undefined) => { readonly tenantId: string; readonly scopeId: string } | null,
) => Promise<WireSignResult>;

/**
 * A signer's whole decision (RFC §5, §8): `null` while its `sign` flag is off, which is the default,
 * so nothing is read and nothing is signed. On, each request is signed afresh with the key, imported
 * once per isolate. A signer that cannot sign never fails the request: it is handed back with its
 * legacy headers and its whole body (a call's body is read once, and the request rebuilt from those
 * bytes when signing fails after reading it), and the result says why, never with the key.
 */
export function wireSignerOf(settings: { readonly sign?: unknown; readonly key?: string }): WireSigner | null {
  if (!wireSigningOn(settings.sign)) return null;
  const pkcs8 = settings.key;
  if (!pkcs8) return async (request) => ({ request, outcome: 'failed', reason: 'unset' });
  return async (request, claims, named) => {
    let key: WireSigningKey;
    try {
      key = await wireSigningKeyOf(pkcs8);
    } catch (error) {
      return { request, outcome: 'failed', reason: error instanceof WireKeyError ? error.reason : 'error' };
    }
    let body: ArrayBuffer | undefined;
    try {
      body = await bodyToBind(request, claims.kind);
      return { request: await signedWith(key, request, { ...claims, ...named?.(request, body) }, body), outcome: 'signed' };
    } catch (error) {
      // `claims` only for the encoder's own refusal; a body that cannot be read, a throw from
      // `named`, the rebuild or the signing call is `error`. A body read before the failure goes
      // back on the request, so it is sent whole.
      const reason = error instanceof WireClaimsError ? 'claims' : 'error';
      return { request: body === undefined ? request : new Request(request, { body }), outcome: 'failed', reason };
    }
  };
}

/** What a stream signer did: the envelope's two headers to send beside the request's own, or why it could not. */
export type WireStreamSignResult =
  | { readonly outcome: 'signed'; readonly headers: readonly (readonly [name: string, value: string])[] }
  | { readonly outcome: 'failed'; readonly reason: string };

/**
 * One signer's decision for one streamed call ({@link WIRE_STREAM_CALLS}): the envelope binds the
 * method, the target and the stream marker over `stream`, never the body, which it is not given.
 */
export type WireStreamSigner = (
  request: { readonly method: string; readonly url: string },
  claims: WireRequestClaims,
  stream: WireStreamBinding,
) => Promise<WireStreamSignResult>;

/**
 * {@link wireSignerOf} for a streamed call (RFC §3.6, Q5): `null` while the `sign` flag is off, and
 * otherwise the same key, imported once per isolate, and the same reasons when it cannot sign
 * (`unset`, the key form's refusal, `claims`, `error`). It answers headers rather than a request, so
 * the caller sends its own body object untouched: a stream's known length rides on the object.
 */
export function wireStreamSignerOf(settings: { readonly sign?: unknown; readonly key?: string }): WireStreamSigner | null {
  if (!wireSigningOn(settings.sign)) return null;
  const pkcs8 = settings.key;
  if (!pkcs8) return async () => ({ outcome: 'failed', reason: 'unset' });
  return async (request, claims, stream) => {
    let key: WireSigningKey;
    try {
      key = await wireSigningKeyOf(pkcs8);
    } catch (error) {
      return { outcome: 'failed', reason: error instanceof WireKeyError ? error.reason : 'error' };
    }
    try {
      const { method, target } = wireRequestBinding(request);
      const issued = await signWireEnvelope(key, { ...claims, method, target, stream });
      return {
        outcome: 'signed',
        headers: [
          [WIRE_ENVELOPE_HEADER, issued.header],
          [WIRE_SIGNATURE_HEADER, issued.signature],
        ],
      };
    } catch (error) {
      return { outcome: 'failed', reason: error instanceof WireClaimsError ? 'claims' : 'error' };
    }
  };
}

/**
 * The headers the router adds that the envelope does not sign, listed by name as carrying no
 * authority (RFC §5), with the kind of request each rides on and the check its own reader applies:
 * the field-coverage sample on a route (the dispatch id that arms the per-response field walk, one
 * ULID as vertical-host reads it), a peer call's parent request id on a call (which links the
 * target's line to the request that made it, read by {@link parentRequestIdOf}), its hold to queries
 * (`PEER_CALL_HOLD_HEADER`, which can only have a call refused, never admitted), its mark as placed
 * from a queue (`PEER_CALL_PLACED_HEADER`, which only the target's line reads), and the client's
 * coarse geo on a route (#3708: country, region and continent, each a code exactly as the router
 * writes it, which is what `routedGeo` in `routed-geo.ts` gives back unchanged). Each is a claim
 * its reader already treats as one: the walk's report counts only when the router's own line names
 * its dispatch id, the parent id only relates two lines, and the geo is the edge's estimate of a
 * network address, which the client moves with a VPN, so it is never more than a client could have
 * chosen. So when the envelope alone admits a request, the entry hands each on, on its own kind of
 * request, when its value passes that check, and drops it otherwise, as it drops every other
 * `x-substrat-*` header the envelope did not sign. Signing them instead would take a third envelope
 * version, since every deployed verifier already reads version 2's lines. A mark that grants something
 * is never listed here: it rides the target the envelope signs ({@link wireSignedTargetHeadersOf}).
 */
const UNSIGNED: readonly (readonly [name: string, kind: WireKind, valid: (value: string) => boolean])[] = Object.freeze([
  [FIELD_COVERAGE_HEADER, 'route', (value: string) => ULID.test(value)],
  [PARENT_REQUEST_ID_HEADER, 'call', (value: string) => parentRequestIdOf(value) !== undefined],
  [PEER_CALL_HOLD_HEADER, 'call', (value: string) => value === PEER_CALL_HOLD_QUERY],
  [PEER_CALL_PLACED_HEADER, 'call', (value: string) => value === PEER_CALL_PLACED_QUEUE],
  [GEO_COUNTRY_HEADER, 'route', (value: string) => routedGeo({ country: value }).country === value],
  // A region is a code only beside its own country, which is its first two letters.
  [GEO_REGION_HEADER, 'route', (value: string) => routedGeo({ country: value.slice(0, 2), region: value }).region === value],
  [GEO_CONTINENT_HEADER, 'route', (value: string) => routedGeo({ continent: value }).continent === value],
]);

/** The listed headers by name, each with the kind of request it rides on. */
export const WIRE_UNSIGNED_HEADERS: Readonly<Record<string, WireKind>> = Object.freeze(Object.fromEntries(UNSIGNED.map(([name, kind]) => [name, kind])));

/**
 * The headers a request's signed target proves, as name and value, for the entry to hand on beside the
 * identity when the envelope alone admitted the request (#4732). One today: the queued mark of K-81, on
 * the platform's call alone, when its URL's query carries {@link PEER_CALL_QUEUED_QUERY} exactly once
 * with the one value. The target is what the envelope binds, so on an admitted request the query is the
 * signer's word. A router's call never carries it: the router places no queued call that may start a
 * process. Read from the very URL the envelope was verified against.
 */
export function wireSignedTargetHeadersOf(claims: Pick<WireClaims, 'iss' | 'kind'>, url: string): [name: string, value: string][] {
  if (claims.iss !== 'platform' || claims.kind !== 'call') return [];
  const marks = new URL(url).searchParams.getAll(PEER_CALL_QUEUED_QUERY);
  return marks.length === 1 && marks[0] === PEER_CALL_QUEUED ? [[PEER_CALL_QUEUED_HEADER, PEER_CALL_QUEUED]] : [];
}

/** A platform call a signer sends unsigned by design, and why. */
export interface WireUnsignedRoute {
  readonly method: string;
  readonly path: string;
  readonly reason: string;
}

/**
 * The platform calls a signer leaves unsigned by design. The control plane's signer skips a streamed
 * call only to a route listed here (counted `skipped`), so each one is named, and the readiness report
 * lists each as a standing blocker of the move to `signed-only` until it has its own answer. Empty: the
 * one there was, the streamed attachment upload, is signed with a stream marker now
 * ({@link WIRE_STREAM_CALLS}, RFC §3.6, Q5). A streamed read's request has no body and is signed like
 * any call; only its response streams, and no version signs a response.
 */
// Pure, so a bundle that never reads it (the platform's entry) leaves it out.
export const WIRE_UNSIGNED_ROUTES: readonly WireUnsignedRoute[] = /* @__PURE__ */ Object.freeze([]);

/** The listed route ({@link WIRE_UNSIGNED_ROUTES}) a call goes to, by method and path, or `undefined`. */
export function wireUnsignedRouteOf(method: string, pathname: string): WireUnsignedRoute | undefined {
  return WIRE_UNSIGNED_ROUTES.find((r) => r.method === method.toUpperCase() && r.path === pathname);
}

/**
 * The listed headers ({@link WIRE_UNSIGNED_HEADERS}) a request of `kind` hands on, as name and value:
 * only those listed for that kind, and only a value its reader's check accepts. A header sent twice
 * reads as both values joined, which is not one id, so it is dropped whole.
 */
export function wireUnsignedHeadersOf(kind: WireKind, headers: { get(name: string): string | null }): [name: string, value: string][] {
  const kept: [string, string][] = [];
  for (const [name, on, valid] of UNSIGNED) {
    const value = on === kind ? headers.get(name) : null;
    if (value !== null && valid(value)) kept.push([name, value]);
  }
  return kept;
}
