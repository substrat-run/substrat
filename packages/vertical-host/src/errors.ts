/**
 * One vocabulary for "what HTTP status does this throw deserve".
 *
 * The platform surface (`mountPlatformSurface`) has answered that question since
 * #510: a refused permission is 403, a missing thing 404, a broken invariant 409,
 * a runtime fault 502, anything else the caller's 400. The operations mount
 * (`mountOperations`) answered it not at all — every failure reached Hono's
 * default handler as a bare 500, so a permission denial was indistinguishable
 * from a crash (#791). Two surfaces on the same worker, disagreeing about the
 * same kernel errors, is one classification too many; this module is it.
 *
 * Errors are recognised BY SHAPE, not by `instanceof`. A `ScopeStub` call may
 * cross a Durable Object boundary, where the error is re-created from its wire
 * form and no class survives — and even in-process, two copies of `@substrat-run/kernel`
 * make `instanceof` a coin toss. So: the code a throw declared (`errorCodeOf` reads the
 * live property, the `Substrat.<code>` name, and the legacy class names), and the message
 * last, deprecated (`guessFromSentence`).
 */
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  errorCodeOf,
  isScopeGateRefusal,
  isScopeMovedRefusal,
  SCOPE_MOVED_HEADER,
  NO_APPLICATION_DETAIL,
  PROBLEM_CATALOG,
  PROBLEM_CONTENT_TYPE,
  problemForStatus,
  substratError,
  toProblem,
  type ErrorCode,
  type Problem,
} from '@substrat-run/contracts';
import { brokerErrorOf } from '@substrat-run/kernel';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { requestIdOf, INVOCATION_RECORD_KEY, invocationStampOf, markScopeMovedRefusal, type InvocationRecord } from './invocation-log.js';

/** A classified failure: the status it deserves and the message to relay. */
export interface ErrorClassification {
  readonly status: ContentfulStatusCode;
  readonly message: string;
  /** The runtime failed, not the request — the caller may retry (#559). */
  readonly platformFault?: boolean;
}

/** The message a thrown value carries, whatever kind of value it is. */
export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * A throw that names the RUNTIME failing, not the request (#559). Two signals, either
 * sufficient: the flags workerd sets on transient Durable Object errors (`retryable`,
 * `overloaded`), and the message shapes the runtime is known to emit — foremost DO
 * SQLite's redacted `internal error; reference = <id>`, whose reference resolves only at
 * Cloudflare support. The patterns are anchored/specific on purpose: an APP error that
 * merely mentions "internal error" mid-sentence is still the caller's 400.
 *
 * The flags are the runtime's own declaration and always count. The message shapes are a
 * guess, so they count only for a throw that declared NOTHING (#3225): a refusal carrying
 * its code — `conflict`, `not_found`, … — is the request's answer, whatever its sentence
 * happens to say, and reading it as a fault would tell the caller to retry a refusal.
 */
const PLATFORM_FAULT_PATTERNS = [
  /^internal error(?:;|$)/i,
  /^durable object reset/i,
  /^durable object storage operation/i,
  /transient (?:issue|error)/i,
  /^network connection lost/i,
];

export function isPlatformFault(err: unknown, message: string): boolean {
  const flags = err as { retryable?: unknown; overloaded?: unknown } | null;
  if (flags?.retryable === true || flags?.overloaded === true) return true;
  if (errorCodeOf(err) !== undefined) return false;
  return PLATFORM_FAULT_PATTERNS.some((p) => p.test(message));
}

/**
 * An input that failed to parse, read by its `issues` — Zod's own array, which nothing
 * else in this path carries. A `ZodError` by NAME never gets here: `errorCodeOf` already
 * read it as `validation_failed`. This is for the copy whose name did not survive.
 */
function isParseFailure(err: unknown): boolean {
  return Array.isArray((err as { issues?: unknown } | null)?.issues);
}

/**
 * The statuses a throw that declared NOTHING still gets from its wording — deprecated
 * (#113), and removed in a later release.
 *
 * Every refusal the platform raises carries its code: the kernel's `PermissionDenied`,
 * `assertTransition`'s `conflict`, every engine's and adapter's `not_found`. What still
 * reaches these patterns is a vertical's own untyped `throw new Error('… not found')`.
 * When they go, such a throw becomes the caller's 400 like any other unrecognised throw,
 * so until then each one is announced in the vertical's own logs, naming the typed
 * spelling that keeps its status — once per code and sentence prefix, at most
 * `ANNOUNCED_MAX` times per isolate (see `announced`).
 */
const DENIAL_SENTENCES: readonly { pattern: RegExp; code: ErrorCode }[] = [
  { pattern: /permission denied/i, code: 'permission_denied' },
];
/** Read AFTER a parse failure, where the denial is read before it: the order these always had. */
const STATE_SENTENCES: readonly { pattern: RegExp; code: ErrorCode }[] = [
  { pattern: /not found|unknown scope/i, code: 'not_found' },
  { pattern: /invalid transition|immutable/i, code: 'conflict' },
];

/**
 * What this isolate has already announced, keyed by the code and the sentence's first
 * `ANNOUNCED_PREFIX` characters. Both dimensions are bounded, and both have to be: the
 * isolate serves every tenant of the vertical, and a sentence carries whatever the
 * vertical put in it, so a count cap alone would let a hundred megabyte-long sentences
 * pin a hundred megabytes. A longer sentence is logged cut to the same bound.
 */
const announced = new Set<string>();
const ANNOUNCED_MAX = 100;
const ANNOUNCED_PREFIX = 120;

/**
 * A sentence's first `ANNOUNCED_PREFIX` characters as a string of its own. Rebuilt, not
 * sliced: V8 can answer `slice` of a long string with a view that keeps the WHOLE sentence
 * alive, so a sliced copy bounds the length and none of the memory — in the dedupe set, or
 * in whatever buffers the log line.
 */
function prefixOf(message: string): string {
  return [...message.slice(0, ANNOUNCED_PREFIX)].join('');
}

/** A sentence cut to the logged bound, marked when it was cut. */
function bounded(message: string): string {
  return message.length > ANNOUNCED_PREFIX ? `${prefixOf(message)}… (truncated)` : message;
}

/** The keys `announced` holds — for a test that the set stays bounded, not part of the package. */
export function announcedKeys(): readonly string[] {
  return [...announced];
}

function guessFromSentence(
  message: string,
  guesses: readonly { pattern: RegExp; code: ErrorCode }[],
): ErrorCode | undefined {
  const guess = guesses.find((g) => g.pattern.test(message));
  if (!guess) return undefined;
  const key = `${guess.code}:${prefixOf(message)}`;
  if (!announced.has(key) && announced.size < ANNOUNCED_MAX) {
    announced.add(key);
    console.warn('vertical-host.untyped-refusal', {
      status: PROBLEM_CATALOG[guess.code].status,
      message: bounded(message),
      deprecated: `this status was read from the sentence, which a later release stops doing; throw substratError('${guess.code}', …) to keep it`,
    });
  }
  return guess.code;
}

/**
 * The status a throw deserves, or `undefined` when this vocabulary has no
 * opinion about it.
 *
 * "No opinion" is a real answer, and callers depend on it: `mountOperations`
 * re-throws an unclassified error untouched so a vertical's own `app.onError`
 * still gets to map its own domain errors, exactly as it does today. Only
 * `mountPlatformSurface` — which owns its whole surface — turns no-opinion into
 * the caller's 400.
 *
 * An explicit `HTTPException` status is authoritative EXCEPT for 400: that is
 * the status a generic throw acquires on the way here, so it stays open to the
 * code and the sentence guess. A route that means "400, final" gets 400 either way.
 */
export function classifyError(thrown: unknown): ErrorClassification | undefined {
  const err = atTheEdge(thrown);
  const message = messageOf(err);
  const explicit = err instanceof HTTPException ? err.status : undefined;
  if (explicit !== undefined && explicit !== 400) return { status: explicit, message };
  // A runtime fault: workerd's flags, or the fault phrases on a throw that declared no code.
  if (isPlatformFault(err, message)) return { status: 502, message, platformFault: true };

  // The taxonomy first (#113): a throw that declared what it is outranks the guesses
  // after it. This reads the code by SHAPE — the live property in-process, the `name`
  // once it has crossed the ScopeDO hop — so it is the same answer on both paths,
  // which is exactly what a sentence pattern could never manage.
  const code =
    errorCodeOf(err) ??
    guessFromSentence(message, DENIAL_SENTENCES) ??
    (isParseFailure(err) ? 'validation_failed' : guessFromSentence(message, STATE_SENTENCES));
  if (code !== undefined) {
    return { status: PROBLEM_CATALOG[code].status as ContentfulStatusCode, message };
  }
  return explicit === undefined ? undefined : { status: explicit, message };
}

/**
 * The scope gate's refusal as the public edge answers it (#113): the router's neutral 404.
 *
 * A request reaches a vertical only after the router resolved its hostname to a serving scope,
 * and the router answers a scope that is not serving with `NO_APPLICATION_DETAIL`. A gate
 * refusal here is that same state, met by a request that raced the directory, so it gets the
 * same answer, and a caller cannot tell the race from the routing. The control plane keeps the
 * refusal as thrown (`conflict` naming the status), for the operator.
 *
 * A delivery broker being moved answers `unavailable`, which the text it threw across objects says (#3466). Only a
 * throw that declared nothing is read by its text.
 */
function atTheEdge(err: unknown): unknown {
  if (isScopeGateRefusal(err)) return substratError('not_found', NO_APPLICATION_DETAIL);
  return err instanceof HTTPException || errorCodeOf(err) !== undefined ? err : brokerErrorOf(err);
}

/** The gate's neutral answer, classified: what no mapper may widen. */
const NEUTRAL_GATE: ErrorClassification = { status: 404, message: NO_APPLICATION_DETAIL };

/** A classified failure, rendered — the status to answer with and the body to send. */
export interface ClassifiedProblem {
  readonly status: ContentfulStatusCode;
  readonly body: Problem;
  /** The runtime failed, not the request — the caller may retry (#559). */
  readonly platformFault?: boolean;
}

/**
 * The typed error underneath a wrapper, when there is one.
 *
 * `mountOperations` re-throws what it classifies as `new HTTPException(status, {
 * message, cause: err })` — deliberately, so an app that owns an error envelope keeps
 * owning the body. That wrapper carries no code, so reading the OUTER error would
 * answer `about:blank` for exactly the failures the taxonomy describes best: a refused
 * permission loses its `permission`, a parse failure loses its `errors[]`. The cause is
 * where they still are.
 */
function typedCause(err: unknown): unknown {
  if (!(err instanceof HTTPException)) return err;
  const cause = err.cause;
  return cause !== undefined && errorCodeOf(cause) !== undefined ? cause : err;
}

/**
 * What a throw becomes on the wire — #113 phase 4.
 *
 * **The status is `classifyError`'s, unchanged.** This function decides the BODY, not
 * the blame: every status this surface answers with today it still answers with,
 * including the two the taxonomy would have argued about — an unrecognised throw's 400
 * (#559) and a Durable Object fault's 502.
 *
 * The body then carries a `code` only when the classified status is what that code
 * MEANS. Where they disagree the status won and the code did not survive the
 * disagreement, so claiming it would describe the failure as something the response
 * line contradicts; `about:blank` says the honest thing instead (`problemForStatus`).
 */
export function problemFor(err: unknown, instance?: string): ClassifiedProblem {
  const seen = classifyError(err) ?? {
    status: 400 as ContentfulStatusCode,
    message: messageOf(err),
  };
  return problemOf(seen, err, instance);
}

/**
 * The same rendering, for a caller that already decided the status.
 *
 * `mountPlatformSurface`'s `deps.mapError` is one: a vertical may map its own throws to
 * a status before this vocabulary is consulted, and its answer must still become a
 * problem body rather than the only `{ error }` left on the surface.
 *
 * **Except a scope-gate refusal (#113).** The caller's decision does not reach it: the
 * neutral 404 replaces the status, the message and the body, so no mapper can widen the
 * gate's answer back into the sentence that names the scope's status. Answer with the
 * RETURNED status, not the one passed in.
 */
export function problemOf(
  decided: ErrorClassification,
  err: unknown,
  instance?: string,
): ClassifiedProblem {
  const raw = typedCause(err);
  const seen = isScopeGateRefusal(raw) ? NEUTRAL_GATE : decided;
  const inner = atTheEdge(raw);
  const code = errorCodeOf(inner);
  const body =
    code !== undefined && PROBLEM_CATALOG[code].status === seen.status
      ? toProblem(inner, instance)
      : problemForStatus(seen.status, seen.message, instance);
  return { status: seen.status, body, ...(seen.platformFault ? { platformFault: true } : {}) };
}

/**
 * The whole of a vertical's error envelope, in one call.
 *
 * `c.body` rather than `c.json`: the media type is `application/problem+json` and a
 * response that says `application/json` is not a problem document, whatever its shape.
 *
 * An `HTTPException` that already carries its own `res` is handed back untouched — a
 * route that attached a response meant it, and re-rendering it would drop headers
 * (a redirect, a `WWW-Authenticate`) the route chose.
 *
 * **Recognised structurally, not by `instanceof`.** A pushed vertical is a bundle, and a
 * bundle can hold two copies of `hono/http-exception` — one resolved for this package,
 * one for the vertical. `err instanceof HTTPException` is then false for a genuine
 * exception, this promise silently stops being kept, and the response the route
 * carefully attached is discarded in favour of a document rebuilt from an exception that
 * usually carries no message. That is not hypothetical: it shipped, and production
 * answered a 401 with an empty `detail` and no `WWW-Authenticate` while every test
 * passed — because a test has exactly one copy of Hono.
 */
export function problemResponse(c: Context, err: unknown): Response {
  const attached = (err as { res?: unknown } | null)?.res;
  if (attached instanceof Response) return attached;
  if (err instanceof HTTPException && err.res) return err.getResponse();
  const { status, body } = problemFor(err, c.req.path);
  return serveProblem(c, status, body);
}

/**
 * A copy of the scope that is no longer the one served refused the call before any of it ran
 * (`SCOPE_MOVED_REASON`): its 409, with `SCOPE_MOVED_HEADER` naming the scope, so the router sends the
 * request to where the scope is served now. Only where the platform knows the request was ONE call into the
 * store (a derived route, a peer or connector door): on a route the app wrote, something may have run before,
 * and there the refusal goes the way every other error goes, with no header. Null for any other error.
 */
export function scopeMovedProblem(c: Context, err: unknown, scopeId: string): Response | null {
  if (!isScopeMovedRefusal(err)) return null;
  const { status, body } = problemFor(err, c.req.path);
  return markScopeMovedRefusal(serveProblem(c, status, body, { [SCOPE_MOVED_HEADER]: scopeId }));
}

/** A problem document on the wire: the media type, the request id member, any extra headers. */
function serveProblem(
  c: Context,
  status: ContentfulStatusCode,
  body: Problem,
  headers: Readonly<Record<string, string>> = {},
): Response {
  const record = (c as { get?: (key: string) => unknown }).get?.(INVOCATION_RECORD_KEY) as InvocationRecord | undefined
    ?? invocationStampOf(c.req.raw)?.record;
  if (record && body.code) record.problemCode = body.code;
  return c.body(JSON.stringify(withRequestIdMember(body, c)), status, {
    ...headers,
    'content-type': PROBLEM_CONTENT_TYPE,
  });
}

/**
 * #2192: a problem body carrying the id of the request it answers, so a caller who saw only
 * the body can quote the request the dashboard opens. Unchanged on a request nothing stamped.
 */
export function withRequestIdMember(body: Problem, c: Context): Problem {
  const requestId = requestIdOf(c);
  return requestId === undefined ? body : { ...body, requestId };
}

/**
 * A refusal a route decides itself, answered as the problem document it is (#113 item 6).
 *
 * `problemResponse` renders what was THROWN; a route that says "this deployment cannot …"
 * never threw. The code is the taxonomy's own where the status has one (`validation_failed`,
 * `unauthenticated`, `forbidden`), and the status follows from the catalog. `headers` ride
 * beside the content type for a refusal whose caller keys on one (`LIVE_MODE_HEADER`).
 */
export function refuse(
  c: Context,
  code: ErrorCode,
  detail: string,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return serveProblem(
    c,
    PROBLEM_CATALOG[code].status as ContentfulStatusCode,
    toProblem(substratError(code, detail), c.req.path),
    headers,
  );
}

/**
 * `refuse` for a status the taxonomy has no code for (501, 426): the `about:blank` form
 * `problemForStatus` renders. The status and the sentence are the route's, unchanged.
 */
export function refuseStatus(
  c: Context,
  status: ContentfulStatusCode,
  detail: string,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return serveProblem(c, status, problemForStatus(status, detail, c.req.path), headers);
}
