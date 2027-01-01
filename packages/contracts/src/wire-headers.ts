/**
 * Wire names shared by the router, the platform and a vertical: the headers a request or a
 * response carries between them (#1978).
 *
 * Constants rather than code, so they sit in the shared vocabulary rather than in the
 * kernel, and every end that has to spell one imports it from here. This module imports
 * nothing, which is what lets the platform's entry bundle (`withInvocationLog`) reach it
 * through `@substrat-run/contracts/wire-headers` without pulling the rest of this package,
 * and zod, in behind it.
 */

/** The header the platform presents. */
export const PLATFORM_SECRET_HEADER = 'x-substrat-platform';

/**
 * The RESPONSE header carrying an attachment's metadata record when the vertical
 * hands its bytes back over the connector seam (#711).
 *
 * The bytes are the body — a rendered contract is megabytes, and base64 in a JSON
 * envelope would inflate and re-encode it on both ends for nothing. The record is
 * small, fixed-shape and needs no streaming, so it rides a header. Not a secret and
 * not a privilege: the caller has already passed the platform-secret gate, and the
 * far end has already run the permission check that decided it may see any of this.
 */
export const CONNECTOR_ATTACHMENT_RECORD_HEADER = 'x-substrat-attachment';

/**
 * The REQUEST header carrying a streamed connector upload's metadata (#2498): the platform's
 * `POST /internal/connector-attachment-stream`, whose body is the file itself, read as it
 * arrives. The metadata is the multipart route's `meta` field plus the `size` the body
 * declares, as URI-encoded JSON, since a header carries ASCII only and a filename need not be.
 */
export const CONNECTOR_ATTACHMENT_META_HEADER = 'x-substrat-attachment-meta';

/**
 * The most bytes {@link CONNECTOR_ATTACHMENT_META_HEADER}'s encoded value may hold. The
 * metadata grows with the filename (up to 9 bytes a character once encoded), and a server
 * refuses a request whose headers pass its own limit (16 KiB in Node) with a bare 431. Under
 * this bound, half of that, a realistic name fits with room to spare: a 400-character path is
 * under 4 KiB. The platform refuses metadata over it before sending a byte.
 */
export const CONNECTOR_ATTACHMENT_META_MAX_BYTES = 8_192; // 8 KiB, a literal so the platform entry's bundler drops it

/**
 * The RESPONSE header a vertical sets when the operation it just ran enqueued
 * platform requests (`ctx.requestPlatform`). The router — the one hop that sees
 * every response — reads it and kicks an immediate drain of that scope (#381),
 * so provisioning settles in seconds instead of at the sweep. Carries no payload
 * and no privilege: a forged or spurious flag costs the platform one wasted
 * pull, nothing more. Fed by `ScopeStubOptions.onPlatformRequests` (#458).
 *
 * Its value is the id of the scope the intents were enqueued in (`kickFlags` writes it),
 * or any other value — `1` from a vertical that predates this — for the routed scope. A
 * worker serving several scopes under one hostname picks the scope per request, so the
 * routed scope is not always where the intents are. The control plane drains the named
 * scope only when it shares the routed scope's tenant and vertical, and the routed one
 * otherwise, so the value can move the drain between a deployment's own scopes and
 * nowhere else.
 */
export const PLATFORM_REQUEST_HEADER = 'x-substrat-platform-request';

/**
 * The RESPONSE header a vertical sets when the operation it just ran committed an event of a
 * type this deployment EXPORTS to other verticals (#1705). The router reads it beside
 * {@link PLATFORM_REQUEST_HEADER} and asks the control plane to run this producer's outgoing
 * edges now, so a consumer in another vertical receives the event in seconds rather than at
 * the next sweep. Like its sibling it carries no payload and no privilege: the control plane
 * takes the tenant and scope from the route the router resolved, never from the response, and a
 * spurious flag costs one pass over that producer's own edges. The router strips every
 * `x-substrat-*` header from an inbound request, so only a response can raise it. Fed by
 * `ScopeStubOptions.onExportedEvents`.
 */
export const EXPORTED_EVENTS_HEADER = 'x-substrat-exported-events';

/**
 * The RESPONSE header a vertical sets when the copy of a scope it was handed is no longer the one served, and
 * nothing of the request ran: its value is that scope's id. Set only where the platform knows the request was
 * one call into the store (a derived route, a peer or connector door), on the refusal `conflict` with reason
 * `scope_moved`. The router reads it beside {@link PLATFORM_REQUEST_HEADER} and never hands it on: once per
 * request, and only when it names the scope the router itself resolved, it asks the directory for the route
 * again and, where another script now serves the scope, sends the request once more.
 */
export const SCOPE_MOVED_HEADER = 'x-substrat-scope-moved';

/**
 * Set on every refusal a live-read door returns, so a client can tell "no push here,
 * poll" from "your request was wrong" without parsing a body or guessing from a status.
 *
 * Here rather than in the hosted adapter because both ends of a refusal need to spell it
 * the same way: the hosted adapter sets it on its own refusals, and a vertical's mount
 * sets it on the pure host's `501` (the ask-don't-assume recipe on `ScopeHost.liveReads`).
 * A dev server should not have to import the Cloudflare adapter to say "poll".
 */
export const LIVE_MODE_HEADER = 'x-substrat-live';

/** Why a subscription was refused — the value of `LIVE_MODE_HEADER` on a refusal. */
export type LiveRefusal =
  /** This host or connection cannot carry a WebSocket; the client should keep polling. */
  | 'poll'
  /** The request was not an upgrade at all — a programming error at the caller. */
  | 'not-an-upgrade'
  /**
   * The subscriber may not watch the root it asked for: a `checkedWithin` root whose key
   * the principal does not pass (#938). Retrying will not help until a grant changes.
   */
  | 'forbidden';

/**
 * The close codes a live socket ends with, so a client can tell "try again" from "poll".
 *
 * - `1008` (policy): the subscriber may no longer watch what it subscribed to — a
 *   `checkedWithin` gate refused, or the session that opened it ended. A reconnect meets
 *   the handshake's own refusal.
 * - `4429`: this principal already holds `LIVE_SOCKETS_PER_PRINCIPAL` sockets on the scope.
 *   Not a reason to retry: the client should poll, which it does anyway, and stop asking.
 */
export const LIVE_CLOSE = { revoked: 1008, tooMany: 4429 } as const;

/**
 * The RESPONSE header on `/internal/export` carrying the scope store's load stamp, read in the
 * same call as the dump it rides beside (#1722). A carry's fenced wipe of the copy it leaves
 * behind expects exactly this stamp, so the wipe is refused when anything was loaded into the
 * store since. The stamp itself never travels inside a dump.
 */
export const LOAD_STAMP_HEADER = 'x-substrat-load-stamp';

/**
 * The RESPONSE header on `/internal/export` carrying the scope store's write revision, read in
 * the same call as the dump and the load stamp (#1722). The carry's fenced wipe of the copy it
 * leaves expects it too, so a write that reached the old copy after the export (a request still
 * routed there before the bind) refuses the wipe and the copy is kept for recovery.
 */
export const WRITE_REVISION_HEADER = 'x-substrat-write-revision';

/**
 * The RESPONSE header on `/internal/reconcile`, refusals included, naming the version the answering
 * deployment runs: its `SUBSTRAT_VERSION_ID` binding, the registry id the platform attaches to every
 * pushed script (#4137). During a promote an isolate on the old code can still answer, so the platform
 * treats a refusal as final for a version only when the refusing deployment names that version here.
 * Absent (a host too old to send it, or no binding) reads as unknown.
 */
export const RUNNING_VERSION_HEADER = 'x-substrat-running-version';

/** The name the uploader binds the control plane's entrypoint under, in every pushed script. */
export const SCOPE_PROMPTS_BINDING = 'SUBSTRAT_SCOPE_PROMPTS';

/** The control plane's entrypoint the binding names. */
export const SCOPE_PROMPTS_ENTRYPOINT = 'ScopePrompts';

/** The path the entrypoint answers: the route's own, so a caller builds one request for both. */
export const SCOPE_PROMPT_PATH = '/internal/drain-scope';
