import { z } from 'zod';
import { entityRef } from './events.js';

/**
 * The ONE error model for every surface on the platform (`docs/architecture/error-model.md`,
 * issue #113): RFC 9457 `application/problem+json`, a CLOSED code taxonomy, and one
 * mapper — replacing the seven hand-rolled `onError` handlers that today choose a
 * status by matching on error message TEXT.
 *
 * Three properties this is built for:
 *
 * - **Machine-readable.** `validation_failed on field 'email'` is recoverable by a
 *   client — or by a build agent — without a person reading a log. `500 Something
 *   went wrong` is not.
 * - **Documentable.** The same schema that validates a problem body is emitted into
 *   `/openapi.json` (`openapi.ts`), so the API surface finally describes how it can
 *   FAIL and not only how it succeeds. Decision 22 cashed in again.
 * - **Additive to adopt.** `toProblem` maps an unrecognised throw to `internal` exactly
 *   as the hand-rolled handlers do, so each layer could adopt this without a flag day.
 *
 * ## Where the rollout stands
 *
 * Phases 1–3 are in: the taxonomy and `toProblem` (contracts), the kernel's own error
 * classes joined to it, and `wireFailure` — the value an error becomes when it has to
 * cross the ScopeDO boundary, because a throw cannot carry structure across it. What
 * remains is phase 4: the transports reading `code` instead of matching messages, and
 * the deprecated `error` duplicate coming back out of the body.
 */

/**
 * The base for `type` URIs.
 *
 * DERIVED from the code rather than written per entry, deliberately: whether we
 * actually serve a page at each of these URLs is still open (RFC §6 Q2), and nothing
 * throws a problem yet, so no `type` value has reached a client. Flipping the
 * decision stays a one-line change here for exactly as long as that holds.
 */
export const PROBLEM_TYPE_BASE = 'https://substrat.net/errors';

/** What a problem body is served as. Never `application/json` — RFC 9457 §3. */
export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/**
 * The `type` of a failure that has a status and nothing else.
 *
 * RFC 9457 §4.2.1: `about:blank` means "no semantics beyond the status code", and the
 * title is then the status phrase. That is the honest shape for the two cases a
 * transport cannot type — an untyped throw it refuses to call the platform's fault,
 * and a downstream status it is relaying — and it is what keeps the closed taxonomy
 * closed while every body still parses as a problem.
 */
export const PROBLEM_TYPE_BLANK = 'about:blank';

/**
 * The taxonomy. CLOSED — an open one is a suggestion.
 *
 * A module never invents a code. It narrows an existing one with a `reason` slug it
 * owns (`conflict` + `reason: 'already_exported'`), which is the star topology
 * applied to failure: a vertical branches on an engine's reason without importing
 * the engine's types.
 */
export const errorCode = z.enum([
  'unauthenticated',
  'permission_denied',
  'forbidden',
  'not_found',
  'conflict',
  'validation_failed',
  'precondition_failed',
  'rate_limited',
  'unavailable',
  'internal',
]);
export type ErrorCode = z.infer<typeof errorCode>;

/**
 * The grammar of a problem's `reason` slug (#1745): the snake_case every `errorCode` is
 * written in, at most `PROBLEM_REASON_MAX` characters. It is a code, never a sentence.
 *
 * Not applied to the wire extension, where a non-conforming reason must not turn the
 * refusal being built into a different failure; applied wherever a reason is KEPT, so a
 * reason that carries request text (an email, a name) is never written to a durable row.
 */
export const PROBLEM_REASON_MAX = 64;
export const problemReason = z
  .string()
  .max(PROBLEM_REASON_MAX)
  .regex(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);

/** `permission_denied` → `https://substrat.net/errors/permission-denied`. */
export function problemTypeFor(code: ErrorCode): string {
  return `${PROBLEM_TYPE_BASE}/${code.replaceAll('_', '-')}`;
}

/**
 * Status and human title per code. `Record<ErrorCode, …>` on purpose: adding a code
 * without deciding what it means to HTTP is then a compile error, not a 500 found in
 * production.
 */
export const PROBLEM_CATALOG = {
  unauthenticated: { status: 401, title: 'Unauthenticated' },
  permission_denied: { status: 403, title: 'Permission denied' },
  forbidden: { status: 403, title: 'Forbidden' },
  not_found: { status: 404, title: 'Not found' },
  conflict: { status: 409, title: 'Conflict' },
  validation_failed: { status: 400, title: 'Validation failed' },
  precondition_failed: { status: 412, title: 'Precondition failed' },
  rate_limited: { status: 429, title: 'Rate limited' },
  unavailable: { status: 503, title: 'Service unavailable' },
  internal: { status: 500, title: 'Internal error' },
} as const satisfies Record<ErrorCode, { status: number; title: string }>;

/** One field-level complaint, mapped from a Zod issue. */
export const validationIssue = z.object({
  /** Dotted path into the input: `lines.0.quantity`. Empty for a root-level issue. */
  path: z.string(),
  message: z.string(),
});
export type ValidationIssue = z.infer<typeof validationIssue>;

/**
 * The extension members each code may carry — declared per entry, never free-form.
 *
 * These are enforced where it matters: at the THROW site, by `substratError`, which
 * both types and parses them. The wire schema below is one flat object rather than a
 * ten-way discriminated union, because a `oneOf` of ten variants documents worse than
 * one object does and buys a narrowing no client asked for. Per-code narrowing of the
 * emitted document is RFC §6 Q1, deferred with the model layer that would own it.
 */
/**
 * What a scope store's own error carries onto the platform's problem (#2207).
 * The taxonomy code is derived from the status. These two are the store's, and
 * they are not a code a client branches on as if it were one of ours.
 */
const storeCarry = {
  storeCode: z.string().min(1).max(64).optional(),
  storeBody: z.unknown().optional(),
};

export const PROBLEM_EXTENSIONS = {
  unauthenticated: z.strictObject({ ...storeCarry }),
  permission_denied: z.object({
    /** The permission key the check refused. */
    permission: z.string().min(1).optional(),
    /** Set when the refusal was a per-entity check rather than a node-level one. */
    entity: entityRef.optional(),
    ...storeCarry,
  }),
  forbidden: z.object({ reason: z.string().min(1).optional(), ...storeCarry }),
  /** `reason` narrows a refusal one surface answers differently: `scope_unrecorded` (#113). */
  not_found: z.strictObject({ reason: z.string().min(1).optional(), ...storeCarry }),
  conflict: z.object({
    reason: z.string().min(1).optional(),
    /**
     * #3638: on an environment's checkpoint refusal (`environment_checkpoint`), the named environment,
     * the version it serves (the base its review is read against) and which checkpoints are unanswered.
     */
    environment: z.string().min(1).optional(),
    base: z.string().min(1).optional(),
    checkpoints: z.array(z.enum(['permissions', 'migrations'])).optional(),
    ...storeCarry,
  }),
  validation_failed: z.object({
    errors: z.array(validationIssue).optional(),
    /**
     * Narrows a refusal a client should act on rather than show — `cursor_restart`
     * (#2001): the page cursor belongs to another walk, so read the first page again.
     */
    reason: z.string().min(1).optional(),
    ...storeCarry,
  }),
  precondition_failed: z.object({
    /**
     * The entity whose version moved under the caller (#129).
     *
     * **The current version is deliberately NOT carried.** Handing it back turns
     * the obvious client fix into a blind retry with the new tag, which writes
     * over the change that caused the refusal — the exact lost update the
     * precondition exists to prevent, now with a 412 in the log claiming it was
     * prevented. A client that wants to proceed re-reads, and re-reading is what
     * gives its user something to merge.
     */
    entity: entityRef.optional(),
    /**
     * Narrows a refusal a client acts on by re-reading: `promote_review_stale` (#2333), the
     * review a promote's acknowledgement was bound to is no longer the one it would apply.
     */
    reason: z.string().min(1).optional(),
    ...storeCarry,
  }),
  /**
   * `reason` narrows a budget that is not a request rate: `review_spend_limit_reached` (#2365), a
   * workspace whose code reviews would cost more today than its daily limit allows.
   */
  rate_limited: z.object({ retryAfter: z.number().int().nonnegative().optional(), reason: z.string().min(1).optional(), ...storeCarry }),
  /**
   * `reason` narrows a refusal a caller should wait out rather than report, as `forbidden`'s does:
   * `system_door_wait` (#1834), a scope that kept restarting under a module's system door.
   */
  unavailable: z.object({ reason: z.string().min(1).optional(), ...storeCarry }),
  internal: z.strictObject({ ...storeCarry }),
} as const satisfies Record<ErrorCode, z.ZodType>;

/**
 * The scope gate's refusals (#113): a tenant or scope that is not active (`conflict`), and a
 * scope with no tenant record (`not_found`). The control plane answers them as themselves, for
 * the operator; a vertical's public edge answers both as the router does for a hostname whose
 * scope is not serving (`NO_APPLICATION_DETAIL`), so a caller cannot tell a request that raced
 * a suspension from one the router refused.
 */
export const SCOPE_GATE_REASONS = { notActive: 'scope_not_active', unrecorded: 'scope_unrecorded' } as const;

/**
 * The reason a copy of a scope that is no longer the one served refuses a request with (`conflict`): its data
 * was carried to another script. Checked before any migration or module code runs, so nothing of the request ran.
 * Where the platform knows the request was one call into the store, the answer also carries `SCOPE_MOVED_HEADER`,
 * which the router reads to send the request to where the scope is served now.
 */
export const SCOPE_MOVED_REASON = 'scope_moved';

/** Whether `err` is the refusal of a copy of a scope that is no longer the one served (`SCOPE_MOVED_REASON`). */
export function isScopeMovedRefusal(err: unknown): boolean {
  const e = err as SubstratError | null;
  return errorCodeOf(e) === 'conflict' && e?.extensions?.reason === SCOPE_MOVED_REASON;
}

/**
 * The reason a scope's store refuses a write with (`unavailable`, 503) while a move of the scope changes its route:
 * nothing of it was written, reads are answered as before, and the same request is taken again within a minute, by the
 * store the scope is served from then.
 */
export const SCOPE_MOVING_REASON = 'scope_moving';

const SCOPE_MOVING_REFUSAL =
  'this scope is being moved to another deployment and takes no write for a moment; nothing was written — send it again';

export function scopeMovingRefusal(): Error {
  return substratError('unavailable', SCOPE_MOVING_REFUSAL, { reason: SCOPE_MOVING_REASON });
}

/** That refusal rebuilt from an error that crossed a plain RPC, which keeps the sentence alone; null when it is another. */
export function scopeMovingOf(err: unknown): Error | null {
  return err instanceof Error && err.message.endsWith(SCOPE_MOVING_REFUSAL) ? scopeMovingRefusal() : null;
}

/** Whether `err` is that refusal (`SCOPE_MOVING_REASON`). */
export function isScopeMovingRefusal(err: unknown): boolean {
  const e = err as SubstratError | null;
  return errorCodeOf(e) === 'unavailable' && e?.extensions?.reason === SCOPE_MOVING_REASON;
}

/** What the router answers, with a 404, for a hostname with no serving scope behind it. */
export const NO_APPLICATION_DETAIL = 'No application is configured for this hostname.';

/**
 * What an app tells a visitor when its sign-in configuration selects no provider (#3462), whatever
 * is wrong with it. The reason is the operator's: it goes to the app's own log, never in the answer.
 */
export const SIGN_IN_UNAVAILABLE_DETAIL = 'Sign-in is not available in this app right now. Contact the people who run it.';

/** Is this a scope-gate refusal (`SCOPE_GATE_REASONS`)? Read by shape, like `errorCodeOf`. */
export function isScopeGateRefusal(err: unknown): boolean {
  const reason = (err as SubstratError | null)?.extensions?.reason;
  return reason === SCOPE_GATE_REASONS.notActive || reason === SCOPE_GATE_REASONS.unrecorded;
}

/** The extensions legal on one code, as a type — what `substratError` accepts. */
export type ExtensionsFor<C extends ErrorCode> = z.infer<(typeof PROBLEM_EXTENSIONS)[C]>;

/**
 * The wire body. RFC 9457 members, plus `code`, plus every declared extension.
 *
 * `errors.test.ts` asserts this object carries every field any entry of
 * `PROBLEM_EXTENSIONS` declares — the join between the two is checked in CI rather
 * than by remembering to edit both.
 */
export const problem = z.object({
  /** Canonical identifier. Resolves — an error that documents itself. */
  type: z.string().min(1),
  /** Short, human, and STABLE per code — clients may group on it, so it does not vary. */
  title: z.string().min(1),
  /** Duplicated from the HTTP status line, per RFC 9457 §3.1.2. */
  status: z.number().int(),
  /** What went wrong THIS time. Absent on `internal`, always — see `toProblem`. */
  detail: z.string().optional(),
  /** The request this refers to, when a transport knows it. */
  instance: z.string().optional(),
  /**
   * DEPRECATED duplicate of `detail`, for one migration window.
   *
   * Every SPA in the repo reads `{ error }` today. RFC 9457 permits extension
   * members, so carrying this lets the transports adopt problem+json without
   * breaking a single client — which is what makes the rollout's phase 3 a
   * non-event. Removed once the clients are moved, not "eventually".
   */
  error: z.string().optional(),
  /**
   * The taxonomy entry this failure is an instance of.
   *
   * OPTIONAL, and its absence is information rather than an omission: it is present
   * exactly when `type` names a registry entry, and absent exactly on the
   * `about:blank` form below — the body a transport builds when a status is genuinely
   * all it has (a throw nobody typed, a downstream's status relayed verbatim). RFC 9457
   * §4.2.1 reserves `about:blank` for precisely that, and a client switching on `code`
   * then falls through to its unknown branch instead of matching a fabricated one.
   *
   * The alternative was to invent a code per relayed status. That reads better in a
   * schema and worse in production: `validation_failed` on a domain error nobody
   * declared is a lie a client would act on, and the taxonomy is closed (§2) precisely
   * so this is not where it grows.
   */
  code: errorCode.optional(),
  /**
   * #2192: the id the platform minted for the request that failed — the same value as its
   * `x-substrat-request-id` header, and the id the dashboard's request view opens. Present
   * when a transport knows one; a caller quotes it, and nothing else reads meaning into it.
   */
  requestId: z.string().min(1).optional(),
  // -- declared extensions (see PROBLEM_EXTENSIONS) ---------------------------
  permission: z.string().min(1).optional(),
  entity: entityRef.optional(),
  reason: z.string().min(1).optional(),
  errors: z.array(validationIssue).optional(),
  retryAfter: z.number().int().nonnegative().optional(),
  /** The code the scope store itself answered with (#2207). The driver's, not this taxonomy's. */
  storeCode: z.string().min(1).max(64).optional(),
  /** The scope store's error body, as it sent it. */
  storeBody: z.unknown().optional(),
  /** #3638: an environment's checkpoint refusal — the environment, the version it serves, the checkpoints unanswered. */
  environment: z.string().min(1).optional(),
  base: z.string().min(1).optional(),
  checkpoints: z.array(z.enum(['permissions', 'migrations'])).optional(),
});
export type Problem = z.infer<typeof problem>;

/**
 * The sentence a FAILED response carried, whatever shape the body arrived in (#971).
 *
 * Four hand-rolled control-plane clients restated this fallback, and they did not agree:
 * the console and the vertical client read `detail ?? error`, the CLI read four members
 * against the published schema, and the DASHBOARD read `error` ALONE — so against a
 * transport that had adopted `toProblem` and dropped the deprecated duplicate, the
 * dashboard would throw away the sentence written for the occurrence and show
 * `409 Conflict` instead. That is the failure mode worth naming: not a crash, a message
 * that says nothing, on the screen where somebody is trying to find out why.
 *
 * The order is how specific each member is, and it is the union of what the four readers
 * separately reached for. `detail` is about THIS occurrence (RFC 9457 §3.1.4). `error` is
 * the deprecated duplicate of it, still what an older deployed control plane and several
 * hand-rolled `onError`s answer with. `message` is neither, but a relayed fault from
 * something in front of the control plane writes it and the CLI already read it. `title`
 * is last because it is stable per code — a class of failure, not an instance.
 *
 * It deliberately does NOT validate the body against `problem` first. Every member it
 * reads is an optional string under the same name either way, so a strict pass would
 * narrow nothing — and it would REFUSE the bodies this helper exists for: the relayed
 * fault with no `type`, the pre-#113 `{ error }`, the `onError` that never adopted
 * `toProblem`. A caller that needs the `code` or the field errors does parse strictly
 * (the CLI's `readProblem`), because for THOSE the schema is what makes the answer safe.
 *
 * Returns `undefined` — not a fabricated sentence — when the body said nothing readable.
 * The caller owns the fallback, because only it knows what it was doing: a status line,
 * a raw slice, the name of the command. Takes the PARSED body rather than the response,
 * so the callers that read a member BESIDE the sentence — the dashboard's `probe`, the
 * CLI's `issues` — do not parse it twice, and a caller with no `Response` at all (a
 * service-binding reply, a test) can still use it.
 */
export function problemDetail(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object') return undefined;
  const o = body as Record<string, unknown>;
  // An EMPTY string is absent, not a sentence — `detail: ''` is the one shape that would
  // otherwise satisfy the caller's `?? fallback` and render a failure with no message.
  const str = (k: string): string | undefined =>
    typeof o[k] === 'string' && o[k] !== '' ? (o[k] as string) : undefined;
  return str('detail') ?? str('error') ?? str('message') ?? str('title');
}

/**
 * The taxonomy `code` a failed response's PARSED body declared (#113), or `undefined`.
 *
 * `undefined` for a body naming none — `about:blank`, the pre-#113 `{ error }` an older control
 * plane still answers, anything that is not JSON — and for a value outside the closed taxonomy,
 * so a client reading it never acts on a code it does not know. Beside `problemDetail`, and
 * read the same way: a client exposes it as `problemCode`, never `code`, because `errorCodeOf`
 * reads a `code` property and a refusal relayed from the plane did not declare itself here.
 */
export function problemCodeOf(body: unknown): ErrorCode | undefined {
  const code = errorCode.safeParse((body as { code?: unknown } | null)?.code);
  return code.success ? code.data : undefined;
}

/**
 * The code a refusal that names only a status carries (#113): the relay error classes
 * (`ConnectionRelayError`, `ConnectUrlRelayError`, the control plane's `TenantMailRefusal`,
 * mail-in's `MailInError`) each choose a status per throw site, and this reads the code off it.
 *
 * A status maps only to the code the catalog answers with THAT status, so rendering the code
 * never moves the status a caller sees. 403 is `forbidden`, not `permission_denied`: a relay's
 * 403 is its own refusal (a preview scope, an unproven caller, a capability not held). The one
 * that rewraps a permission key's check, a tenant send's attachment read, keeps that check as
 * its `cause`, where the drain's attribution reads the key. Statuses with no such entry — 413, 422, 501,
 * 502 — have no code and stay `about:blank`; so does 500, because `internal` withholds the
 * detail and these sentences are reviewed and ours.
 */
export function codeForRefusalStatus(status: number): ErrorCode | undefined {
  return REFUSAL_CODE_BY_STATUS[status];
}

const REFUSAL_CODE_BY_STATUS: Readonly<Partial<Record<number, ErrorCode>>> = {
  400: 'validation_failed',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  412: 'precondition_failed',
  429: 'rate_limited',
  503: 'unavailable',
};

/**
 * Where a `SubstratError` keeps its code when the class itself is unavailable.
 *
 * `name` is a SECOND reading of the code, not a transport for it. Phase 2 proposed it
 * as the way to cross the `ScopeDO` hop and that was wrong — measured against workerd,
 * a thrown error arrives carrying its message and nothing else, with `name` folded into
 * the message and reset. **Errors cross that boundary as a value now** (`wireFailure`,
 * below), not as a throw.
 *
 * What this prefix still earns: a duplicate copy of a package in one build, a structured
 * clone, or any other place the prototype is gone but the object survives — `errorCodeOf`
 * reads the name and still answers correctly. Cheap, and it costs nothing to keep.
 */
export const ERROR_NAME_PREFIX = 'Substrat.';

/**
 * Class names that predate the taxonomy and already mean a code.
 *
 * Keeping `PermissionDenied` named `PermissionDenied` rather than renaming it to the
 * generic form is deliberate: `vertical-host`'s classifier and several verticals match
 * on that exact string today, and a rename would be a silent behaviour change bundled
 * into a refactor. `ZodError` earns its row because a parse failure can arrive with its
 * prototype gone and only its `name` left — a duplicate copy of zod, a structured clone,
 * the legacy pre-envelope RPC path. `validation_failed` without fields still beats
 * `internal`. On the envelope path the fields are no longer lost: `toWireFailure` carries
 * them as `extensions.errors` (#831).
 */
const CODE_BY_ERROR_NAME: Readonly<Record<string, ErrorCode>> = {
  PermissionDenied: 'permission_denied',
  SecretBoxUnconfiguredError: 'unavailable',
  ZodError: 'validation_failed',
};

/**
 * A throw that already knows what it means.
 *
 * `message` stays the human sentence and nothing more, so logs, stack traces and the
 * contract suite's message assertions all read exactly as they do today. The code
 * rides in `name`, which is what lets it survive the hop.
 */
export class SubstratError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly extensions: Readonly<Record<string, unknown>>;

  constructor(code: ErrorCode, message: string, extensions: Record<string, unknown> = {}) {
    super(message);
    this.name = `${ERROR_NAME_PREFIX}${code}`;
    this.code = code;
    this.status = PROBLEM_CATALOG[code].status;
    this.extensions = extensions;
  }
}

/**
 * The code a throw carries, however little of it survived.
 *
 * Three readings, in order of fidelity: the live `code` property (same isolate), the
 * `Substrat.<code>` name (crossed a boundary), and the legacy class names above. A
 * throw this cannot classify is not ours, and `toProblem` answers `internal` for it.
 */
export function errorCodeOf(err: unknown): ErrorCode | undefined {
  if (err === null || typeof err !== 'object') return undefined;

  const own = (err as { code?: unknown }).code;
  if (typeof own === 'string') {
    const parsed = errorCode.safeParse(own);
    if (parsed.success) return parsed.data;
  }

  const name = (err as { name?: unknown }).name;
  if (typeof name !== 'string') return undefined;
  if (name.startsWith(ERROR_NAME_PREFIX)) {
    const parsed = errorCode.safeParse(name.slice(ERROR_NAME_PREFIX.length));
    if (parsed.success) return parsed.data;
  }
  return CODE_BY_ERROR_NAME[name];
}

/**
 * Build a typed error. The extensions are checked against the code at COMPILE time
 * and parsed at runtime, so a `retryAfter` on a `not_found` is caught at the throw
 * site rather than discovered in a response body.
 */
const CODE_FOR_STORE_STATUS: Partial<Record<number, ErrorCode>> = {
  400: 'validation_failed',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  // The catalog has no `gone`, and a store that answers 410 for good is not `unavailable`, which
  // reads as worth retrying (D-71). `storeCode` says which: `store_fenced`.
  410: 'not_found',
  409: 'conflict',
  412: 'precondition_failed',
  422: 'validation_failed',
  429: 'rate_limited',
};

/** The largest store body, as JSON, a client-facing problem carries (#2224). */
export const STORE_BODY_MAX_BYTES = 1024;

/** A 4xx body within {@link STORE_BODY_MAX_BYTES} of JSON, or nothing. */
function clientSafeStoreBody(status: number, body: unknown): unknown {
  if (body === undefined || status < 400 || status > 499) return undefined;
  let json: string | undefined;
  try {
    json = JSON.stringify(body);
  } catch {
    return undefined;
  }
  if (json === undefined || new TextEncoder().encode(json).length > STORE_BODY_MAX_BYTES) return undefined;
  return body;
}

/** A scope store's error answer: the driver's `code`, an HTTP error `status`, and its `body`. */
export interface StoreErrorAnswer {
  readonly code: string;
  readonly status: number;
  readonly body?: unknown;
}

/** The longest `storeCode` the problem document takes, in UTF-16 units as zod counts. */
const STORE_CODE_MAX = 64;

/** The code cut to {@link STORE_CODE_MAX} on a code point boundary, so no surrogate pair is split. */
function capStoreCode(code: string): string {
  if (code.length <= STORE_CODE_MAX) return code;
  let capped = '';
  for (const point of code) {
    if (capped.length + point.length > STORE_CODE_MAX) break;
    capped += point;
  }
  return capped;
}

/**
 * A store's error answer as far as it may travel toward a client (#2207). The code is
 * capped at 64 UTF-16 units, the length the problem document takes, and the body is kept
 * only under the rule {@link StoreError} states. The router hands a vertical this, not the
 * store's raw answer, because the vertical's code can read the raw response: a 5xx
 * traceback filtered only inside `StoreError` would already be in the vertical's isolate.
 */
export function clientSafeStoreError(error: StoreErrorAnswer): StoreErrorAnswer {
  const body = clientSafeStoreBody(error.status, error.body);
  return { code: capStoreCode(error.code), status: error.status, ...(body !== undefined ? { body } : {}) };
}

/**
 * A scope store refused or failed (#2207). The taxonomy code comes from the HTTP
 * status the store answered with. The store's own `code` and `body` ride in
 * `extensions`, and again on the fields below for a caller in this isolate.
 * A status with no row maps to `unavailable`, including 500: the failure is the
 * store's, and `internal` would drop the detail on the way to a client.
 *
 * The body is what a client may read, so it rides only when it is a refusal (a 4xx)
 * and its JSON is at most {@link STORE_BODY_MAX_BYTES}. A 5xx body is the store's own
 * traceback, and any other status, or a body too large or not JSON, stays in the store.
 * That holds in this isolate too: `storeBody` below is the same filtered value, so the
 * vertical's own code never sees a withheld body, and nothing logs it on the way.
 *
 * `platformDetail` is text the platform wrote about the answer, never the store's (a driver that
 * broke the page contract, D-69), so it rides in the message whatever the status.
 */
export class StoreError extends SubstratError {
  readonly storeCode: string;
  readonly storeStatus: number;
  readonly storeBody: unknown;

  constructor(error: StoreErrorAnswer, platformDetail?: string) {
    const { code: storeCode, body: storeBody } = clientSafeStoreError(error);
    const code = CODE_FOR_STORE_STATUS[error.status] ?? 'unavailable';
    const detail = platformDetail ? `: ${platformDetail}` : '';
    super(code, `scope store answered ${error.status} (${storeCode})${detail}`, {
      storeCode,
      ...(storeBody !== undefined ? { storeBody } : {}),
    });
    this.storeCode = storeCode;
    this.storeStatus = error.status;
    this.storeBody = storeBody;
  }
}

export function substratError<C extends ErrorCode>(
  code: C,
  message: string,
  extensions?: ExtensionsFor<C>,
): SubstratError {
  const parsed = PROBLEM_EXTENSIONS[code].parse(extensions ?? {}) as Record<string, unknown>;
  return new SubstratError(code, message, parsed);
}

/**
 * Recognise one of ours — by shape, never by `instanceof` alone.
 *
 * Two copies of a package in one build already make `instanceof` a coin toss; a
 * serialising boundary makes it a certainty in the wrong direction.
 */
export function isSubstratError(err: unknown): err is SubstratError {
  return err instanceof Error && errorCodeOf(err) !== undefined;
}

/** Zod's issue list, flattened to the wire shape. */
export function validationIssuesFrom(error: z.ZodError): ValidationIssue[] {
  return flattenIssues(error.issues);
}

/** One shape of issue, whichever copy of zod produced it. */
interface RawIssue {
  readonly path?: readonly PropertyKey[];
  readonly message?: unknown;
}

function flattenIssues(issues: readonly RawIssue[]): ValidationIssue[] {
  return issues.map((issue) => ({
    path: (issue.path ?? []).map(String).join('.'),
    message: typeof issue.message === 'string' ? issue.message : String(issue.message),
  }));
}

/**
 * A parse failure's field issues, read BY SHAPE rather than by `instanceof`.
 *
 * Same doctrine as `errorCodeOf` one screen up, for the same two reasons: two copies
 * of zod in one build make `instanceof` a coin toss, and `vertical-host`'s classifier
 * already reads a parse failure this way (`isParseFailure`). `issues` is zod's own
 * array and nothing else on these paths carries one.
 *
 * Returns `undefined` — not `[]` — for a throw that is not a parse failure, so a
 * caller can tell "no issues to report" from "not that kind of error at all".
 */
function parseIssuesOf(err: unknown): ValidationIssue[] | undefined {
  const issues = (err as { issues?: unknown } | null)?.issues;
  return Array.isArray(issues) ? flattenIssues(issues as readonly RawIssue[]) : undefined;
}

/**
 * Map any throw onto a problem body and its status — the one function replacing every
 * hand-rolled `onError` and the control plane's regex table.
 *
 * **`internal` never carries `detail`.** An unrecognised throw is by definition one
 * whose message nobody reviewed for what it discloses, and these surfaces have
 * cross-tenant reach. The existing posture is right; this preserves it rather than
 * quietly widening it in the name of better errors.
 */
export function toProblem(err: unknown, instance?: string): Problem {
  const code = errorCodeOf(err);
  if (code === 'validation_failed') {
    // #831. The issues are the whole value of a parse failure, and they reach here two
    // ways: live on the throw (in-process), or in `extensions.errors` once
    // `toWireFailure` carried them across the ScopeDO hop.
    //
    // Only a PARSE failure takes this branch, and the `errors` list is what identifies
    // one. `validation_failed` is also thrown SEMANTICALLY — `endDate precedes
    // startDate`, `invalid interval`, `at most one party may sign as primary` — where
    // the sentence IS the information and no field list exists. Those fall through to
    // the general branch below and keep their own message, exactly as before.
    const carried = (err as SubstratError | null)?.extensions?.errors;
    const errors =
      parseIssuesOf(err) ?? (Array.isArray(carried) ? (carried as ValidationIssue[]) : undefined);
    if (errors !== undefined) {
      // The detail is the canonical sentence rather than the throw's message: a raw
      // `ZodError` stringifies its whole issue list into `message` as JSON, and echoing
      // that beside the parsed `errors` array publishes the same thing twice — in the
      // shape this change exists to stop clients re-parsing.
      return build('validation_failed', 'the input did not parse', instance, { errors });
    }
  }
  if (code !== undefined && err instanceof Error) {
    // `internal` is still generic even when a throw asked for it by name: the rule is
    // about what reaches a client, not about who chose the code.
    if (code === 'internal') return build('internal', undefined, instance);
    const extensions = (err as SubstratError).extensions ?? {};
    return build(code, err.message, instance, extensions);
  }
  return build('internal', undefined, instance);
}

function build(
  code: ErrorCode,
  detail: string | undefined,
  instance: string | undefined,
  extensions: Readonly<Record<string, unknown>> = {},
): Problem {
  const { status, title } = PROBLEM_CATALOG[code];
  return problem.parse({
    type: problemTypeFor(code),
    title,
    status,
    ...(detail === undefined ? {} : { detail, error: detail }),
    ...(instance === undefined ? {} : { instance }),
    code,
    ...extensions,
  });
}

/**
 * The title a degraded body wears — the HTTP status phrase, per RFC 9457 §4.2.1.
 *
 * Only the statuses this platform actually answers with. An unlisted one is not a gap
 * to fill defensively: it gets the class-wide phrase below, which is exactly as much as
 * `about:blank` claims to know.
 */
const STATUS_TITLES: Readonly<Record<number, string>> = {
  400: 'Bad request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not found',
  405: 'Method not allowed',
  409: 'Conflict',
  412: 'Precondition failed',
  415: 'Unsupported media type',
  422: 'Unprocessable content',
  426: 'Upgrade required',
  429: 'Too many requests',
  500: 'Internal error',
  501: 'Not implemented',
  502: 'Bad gateway',
  503: 'Service unavailable',
  504: 'Gateway timeout',
};

/**
 * A problem body for a status and nothing else — the `about:blank` form.
 *
 * Two callers, both transports, both relaying rather than raising:
 *
 * - **A throw the taxonomy does not recognise.** Every vertical answers one with the
 *   caller's 400 and relays the message, deliberately (#559: an unrecognised throw must
 *   not claim to be the platform's fault, because the control plane retries 5xx). That
 *   status is a decision about blame, not a claim about what went wrong, and this is the
 *   body that says so.
 * - **A status raised somewhere else.** A downstream vertical's own refusal, a Durable
 *   Object fault the runtime named (502). Inventing a code for those would put our
 *   vocabulary on someone else's failure.
 *
 * `detail` is carried as the caller passes it. That is safe here and not in `toProblem`
 * because a caller of THIS function has a status it chose or received, which means it
 * has already looked at what it is relaying; `toProblem`'s `internal` branch is the one
 * holding an unreviewed message, and it still refuses to disclose it.
 */
export function problemForStatus(status: number, detail?: string, instance?: string): Problem {
  const title =
    STATUS_TITLES[status] ?? (status >= 500 ? 'Server error' : 'Request failed');
  return problem.parse({
    type: PROBLEM_TYPE_BLANK,
    title,
    status,
    ...(detail === undefined ? {} : { detail, error: detail }),
    ...(instance === undefined ? {} : { instance }),
  });
}

/**
 * The statuses an operation can actually answer with today, for the emitted document.
 *
 * `precondition_failed` (412) was declared in the taxonomy so that `If-Match` (#129)
 * added no vocabulary when it landed, and it is documented per operation, only where a
 * precondition can be sent. `rate_limited` (429) joined this list with the feature that
 * raises it (#130): the router counts every hosted request before any operation runs, so
 * every operation can answer it.
 *
 * This narrows the RFC's §6 Q1 leaning ("emit the full set") on the same reasoning
 * that motivated the question.
 */
export const DOCUMENTED_ERROR_CODES: readonly ErrorCode[] = [
  'validation_failed',
  'unauthenticated',
  'permission_denied',
  'forbidden',
  'not_found',
  'conflict',
  'rate_limited',
  'unavailable',
  'internal',
];

/**
 * An error flattened for a boundary that carries only data — the DO↔coordinator wire
 * (#113 phase 3, `docs/architecture/error-model.md` §3).
 *
 * This exists because a THROW cannot carry structure across the ScopeDO hop: workerd
 * delivers a thrown error's message and nothing else, folding `name` into it and
 * dropping every own property (measured — `adapter-cloudflare`'s contract suite pins
 * it). So the error stops being thrown across the boundary and starts being returned
 * across it, as a value, which is the one shape that survives intact.
 */
export const wireFailure = z.object({
  /** The original `name`, so `PermissionDenied` still reads as itself on the far side. */
  name: z.string().min(1),
  message: z.string(),
  /** Absent when the throw was never ours — a bare `Error` stays a bare `Error`. */
  code: errorCode.optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
});
export type WireFailure = z.infer<typeof wireFailure>;

/** Flatten a throw for the wire, losing nothing this side of the boundary knows. */
export function toWireFailure(err: unknown): WireFailure {
  if (!(err instanceof Error)) return { name: 'Error', message: String(err) };
  const code = errorCodeOf(err);
  if (code === undefined) return { name: err.name, message: err.message };
  return {
    name: err.name,
    message: err.message,
    code,
    extensions: extensionsFor(code, err),
  };
}

/**
 * The extensions a throw carries onto the wire.
 *
 * A `SubstratError` already holds its own, declared and parsed at the throw site. A
 * `ZodError` holds none — it holds `issues`, which is the same information in zod's
 * shape rather than ours, and #831's whole complaint was that this function dropped it:
 * the field list survived only as JSON inside `message`, leaving every vertical to
 * re-parse a string for what `validationIssue` already models.
 *
 * That mattered more after #893 than before it. The host now parses a declared
 * operation input at the scope door, so on the hosted path the refusal is raised
 * INSIDE the ScopeDO and this is the only seam it crosses — while the same operation
 * under `adapter-sqlite` throws in-process with `issues` intact. Structured in a
 * scenario test, bare in production, is the worst of the two available failures.
 */
function extensionsFor(code: ErrorCode, err: Error): Record<string, unknown> {
  const declared = { ...((err as SubstratError).extensions ?? {}) };
  if (code !== 'validation_failed' || declared.errors !== undefined) return declared;
  const issues = parseIssuesOf(err);
  return issues === undefined ? declared : { ...declared, errors: issues };
}

/**
 * Rebuild a throw from the wire.
 *
 * The rebuilt error is a `SubstratError` carrying the original `name`, NOT an instance
 * of the original class — contracts cannot import the kernel, and reviving arbitrary
 * classes over a wire is a capability nobody should want. That is enough for every
 * consumer in the repo, because they all read the code or the name, never the
 * constructor. `instanceof PermissionDenied` stays false here and always will; it is
 * the wrong question, and `errorCodeOf` is the right one.
 */
export function fromWireFailure(failure: WireFailure): Error {
  const err =
    failure.code === undefined
      ? new Error(failure.message)
      : new SubstratError(failure.code, failure.message, { ...(failure.extensions ?? {}) });
  err.name = failure.name;
  return err;
}

/**
 * Whether a failed call proves it changed nothing (#2010): the plane or the deployment behind it
 * refused it (a 4xx), or that deployment does not have the route (501). Any other failure — a
 * 502 that lost the deployment's answer, another 5xx, a malformed 2xx, a transport error
 * (status 0), or no status at all — may follow a write that landed, so what it did is unknown
 * and the caller reads the state before retrying. Takes any error carrying a numeric `status`,
 * so an app's own error class for the same responses reads the same way.
 * In contracts (#1686) because the kernel's audited capability revoke reads a delegated revoke's
 * failure by it, and the kernel cannot import the client; `@substrat-run/control-plane-client`
 * re-exports it.
 */
export function provesNothingChanged(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && ((status >= 400 && status < 500) || status === 501);
}
