import { z } from 'zod';
import { instant, platformRequestId, principalId, scopeId, scopeText, verticalSlug } from './ids.js';
import { actor, domainEvent } from './events.js';
import { impersonationStamp } from './impersonation.js';
import { errorCode } from './errors.js';
import { HOME_SCOPE_TYPE, SCOPE_TYPE_NAME } from './scope-types.js';
import { processRunStatus } from './declared-wait.js';

/**
 * Platform intents (docs/architecture/platform-intents.md) — how a sandbox-clean vertical asks the
 * platform to perform a privileged action (provision a sibling scope, request quota, …) without
 * an upward call. A vertical operation enqueues a typed intent into its own scope's
 * `_substrat_platform_requests` spine table via `ctx.requestPlatform`; the platform pulls and
 * executes it with `HostAdmin` authority, knowing the tenant inherently (it reads that scope's DO).
 */

export const platformRequestStatus = z.enum(['pending', 'done', 'failed']);
export type PlatformRequestStatus = z.infer<typeof platformRequestStatus>;

/**
 * B18: the longest `kind` `ctx.requestPlatform` accepts, in UTF-8 bytes. A kind names a handler
 * (`send-email`, `connector:<provider>`), so a real one is a few dozen bytes. Every pending row's
 * kind travels in the drain's pending read, whose pages are bounded by stored bytes (#4183), and
 * JSON escaping can grow it sixfold on the way out; bounded here, the one free-form column a
 * module names stays small.
 */
export const MAX_PLATFORM_REQUEST_KIND_BYTES = 256;

/**
 * What module code passes to `ctx.requestPlatform`. `kind` selects the platform-side handler;
 * `payload` is opaque to the kernel (validated by the handler for that kind at drain time),
 * exactly as `domainEventInput.payload` is opaque to the emit path. Origin fields (id, requestedAt,
 * requestedBy) are stamped kernel-side and are deliberately absent here.
 */
export const platformRequestInput = z.object({
  kind: z
    .string()
    .min(1)
    .refine((k) => new TextEncoder().encode(k).byteLength <= MAX_PLATFORM_REQUEST_KIND_BYTES, {
      message: `kind is at most ${MAX_PLATFORM_REQUEST_KIND_BYTES} UTF-8 bytes`,
    }),
  payload: z.unknown(),
});
export type PlatformRequestInput = z.infer<typeof platformRequestInput>;

/**
 * WHO refused a settled intent — the fact the drawer's caption was guessing at (#841).
 *
 * A `connector:<provider>` delivery passes through two authorities before it is over: our
 * own permission check on the way to the bytes, and the provider's answer once they are
 * sent. Both surfaced as a `lastError` string and nothing distinguished them, so the
 * dashboard captioned every failure as the provider's — and a `permission denied:
 * protocol:read` raised on OUR side of egress was rendered as *"what Scrive said, in
 * full"*. An operator reading that goes to look at their Scrive account, presses **Test
 * connection** (which passes, because the credential is fine), and concludes the platform
 * is broken. That is the failure this record exists to end.
 *
 * - `platform` — one of ours, raised before anything reached the provider. The refusal
 *   carries a taxonomy `code`, so it can be said precisely rather than quoted.
 * - `provider` — the provider ANSWERED and refused. Only this one may be captioned as
 *   their words.
 * - `unknown` — classified and could not be told apart: a bug, a socket that never
 *   opened, a give-up at the attempt ceiling. Distinct from a NULL `failure`, which means
 *   nobody classified at all (a row settled before this field existed, or one that never
 *   failed) — honestly unrecorded rather than honestly unknown.
 */
export const platformRequestFailureOrigin = z.enum(['platform', 'provider', 'unknown']);
export type PlatformRequestFailureOrigin = z.infer<typeof platformRequestFailureOrigin>;

/**
 * How a settled intent's last failure was attributed. Written by the drain from the throw
 * itself, never re-derived downstream from the message — a reader that has to regex prose
 * to know who refused is the bug, not the fix.
 *
 * `permission` is the one extension lifted out of the error and given a column of its own,
 * because it is what makes the join mechanical: a refused key that is absent from the
 * connection's grants is the whole diagnosis, and both halves are already rendered inches
 * apart in the integration drawer. Every other extension stays in the message.
 */
export const platformRequestFailure = z.object({
  origin: platformRequestFailureOrigin,
  /** The taxonomy code, when the refusal was one of ours. `null` for a provider's answer. */
  code: errorCode.nullable(),
  /** The permission key a `permission_denied` names, when it named one. */
  permission: z.string().min(1).nullable(),
});
export type PlatformRequestFailure = z.infer<typeof platformRequestFailure>;

/** The full kernel-stamped intent record as it lives in the spine and is read by the drain. */
export const platformRequest = z.object({
  id: platformRequestId,
  kind: z.string().min(1),
  payload: z.unknown(),
  requestedBy: actor, // stamped kernel-side from the operation's ambient actor, like an event's `actor`
  /**
   * The staff actor and session this intent was raised under (K-42), or null.
   * An intent is a request for the PLATFORM to act with `HostAdmin` authority,
   * so "who really asked" is the field a drain operator most needs and the one
   * `requestedBy` cannot carry.
   */
  impersonation: impersonationStamp.nullable(),
  status: platformRequestStatus,
  attempts: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  /** How `lastError` was attributed (#841). `null` = unrecorded, never "nobody's fault". */
  failure: platformRequestFailure.nullable(),
  result: z.unknown().nullable(),
  requestedAt: instant, // stamped kernel-side
  settledAt: instant.nullable(),
  /**
   * Why this row could not be read whole (#1588). ABSENT on every row the kernel wrote, which
   * is what "decoded whole" looks like, so a healthy list reads exactly as it did before.
   *
   * A read returns a list, and a strict decode let one malformed row throw for all of them —
   * including `listPlatformRequestHistory`, the read that exists to explain a failure (#618),
   * disabled by the row that failed. So the read is tolerant and SAYS SO: every column that
   * did not decode is named here, and its field comes back EMPTY (`null`, or a self-naming
   * marker for `requestedBy`) rather than guessed at. Every other field still satisfies this
   * schema — a row whose id, kind, status, attempts or `requestedAt` does not is never
   * returned as one of these at all: it reads as an {@link UndecodablePlatformRequest} (#1637).
   *
   * The drain treats its presence as a refusal and never runs a handler on such a row: a
   * payload it could not decode is not a payload it may act on with `HostAdmin` authority.
   *
   * Reachable without a forge: `importDump` replays a dump's rows verbatim.
   */
  decodeError: z.string().min(1).optional(),
});
export type PlatformRequest = z.infer<typeof platformRequest>;

/**
 * A journal row whose IDENTITY does not decode (#1637): its id, kind, status, attempts or
 * `requested_at` breaks the contract, so it cannot be a {@link PlatformRequest} without a
 * fabricated value. It used to throw instead, and since every read returns a list, one such row
 * made the scope's whole journal unreadable — the drain's queue, the history, and
 * `ctx.platformRequests` — which is #1588's consequence kept for exactly these columns.
 *
 * Named but not carried, in the grammar of `withheldEvent`: the five identity columns come
 * back AS STORED, as text (`null` for SQL NULL — a TEXT primary key can be NULL in SQLite),
 * claiming no branded type, and `decodeError` names every column that did not decode. No
 * payload, requester, result or error text: a row whose identity is corrupt cannot honestly
 * attribute its content to anything.
 *
 * Reachable without a forge: `importDump` replays rows verbatim, and none of these columns
 * carries a CHECK constraint. Narrow with {@link isUndecodablePlatformRequest} before reading
 * any other field. The drain never runs a handler on one: it settles it `failed` when the
 * stored id is still an id, and reports it `unsettleable` when it is not.
 */
export const undecodablePlatformRequest = z.object({
  undecodable: z.literal(true),
  id: z.string().nullable(),
  kind: z.string().nullable(),
  status: z.string().nullable(),
  attempts: z.string().nullable(),
  requestedAt: z.string().nullable(),
  decodeError: z.string().min(1),
});
export type UndecodablePlatformRequest = z.infer<typeof undecodablePlatformRequest>;

/** One row of an intent-journal read (#1637): the contract shape, or the row named as unreadable. */
export const platformRequestEntry = z.union([platformRequest, undecodablePlatformRequest]);
export type PlatformRequestEntry = PlatformRequest | UndecodablePlatformRequest;

/** Whether a journal read handed back a row whose identity does not decode (#1637). */
export function isUndecodablePlatformRequest(
  entry: PlatformRequestEntry,
): entry is UndecodablePlatformRequest {
  return 'undecodable' in entry;
}

/** The other half: a row that IS the contract shape — `.filter(isPlatformRequest)` narrows a read. */
export function isPlatformRequest(entry: PlatformRequestEntry): entry is PlatformRequest {
  return !isUndecodablePlatformRequest(entry);
}

/**
 * #4183: one page of a scope's pending intents, oldest first, as the drain reads it. `next` is the
 * cursor to pass back for the following page, opaque to the caller, or null when this page reached
 * the end. `pending` is how many intents the scope held pending when the page was read, all pages
 * together, so a caller that reads one page still knows how full the scope is.
 *
 * A page is bounded by rows and by stored bytes, and always carries at least one row while any
 * remain, so a row larger than the byte bound is still read, alone. A deployment from before the
 * pages answers the whole pending list as a bare array instead; a reader treats that as one page
 * with no `next`.
 */
export interface PlatformRequestPage {
  requests: PlatformRequestEntry[];
  next: string | null;
  pending: number;
}

/**
 * How a caller narrows a read of a scope's intent JOURNAL (#618) — every intent, not just the
 * drainable ones. `listPlatformRequests` answers the drain's question ("what is pending?"); this
 * answers a human's ("what happened to mine, and what did the provider actually say?"). `kind`
 * is an exact match so `connector:scrive` reads one provider's traffic; results come back
 * newest-first, so `limit` is a recency window rather than a page.
 */
export const platformRequestFilter = z.object({
  kind: z.string().min(1).optional(),
  status: platformRequestStatus.optional(),
  limit: z.number().int().min(1).max(200).optional(),
  /**
   * Only rows older than this id (exclusive), still newest first: pass the id of the oldest row of the page before to
   * read the next one. A reader asking for a page checks that every row it gets is older than the id it named, since a
   * deployment from before this field answers the newest window again.
   */
  before: z.string().min(1).max(64).optional(),
});
export type PlatformRequestFilter = z.infer<typeof platformRequestFilter>;

/** How many journal rows an unbounded history read returns — a screenful, newest-first. */
export const DEFAULT_PLATFORM_REQUEST_HISTORY_LIMIT = 50;

/**
 * Backpressure bound (platform-intents.md §Resolved decisions): `ctx.requestPlatform` refuses once
 * a scope already holds this many `pending` intents, so a stuck or runaway vertical cannot flood
 * the drain. Shared by every adapter so the limit can't drift between them.
 */
export const MAX_PENDING_PLATFORM_REQUESTS = 32;

/**
 * The `provision-sibling` intent kind (multi-scope-manyfold.md M3) — a vertical asking the platform
 * to provision a new sibling scope of the one that enqueued it (a new Manyfold "site"). Shared
 * vocabulary: the vertical builds this payload, the platform's drain handler validates it. `owner`
 * is the vertical-domain principal to seat as the new scope's owner. The parent scope and the
 * tenant are NOT in the payload — the platform derives them from the scope the intent lives in.
 */
export const provisionSiblingPayload = z.object({
  slug: z.string().min(1),
  name: scopeText,
  // The id provisioning seats as the owner, so a payload naming anything else is refused here,
  // before the platform writes a row for it.
  owner: principalId,
});
export type ProvisionSiblingPayload = z.infer<typeof provisionSiblingPayload>;

/** The well-known intent kind string for `provisionSiblingPayload`. */
export const PROVISION_SIBLING_KIND = 'provision-sibling';

/**
 * The `provision-child` intent kind (#2995, K-64): a vertical asking the platform to provision a CHILD
 * of the scope that enqueued it, of a type the enqueuing scope's type declares as a child. It is the
 * only way a parent link is ever written: no request body names a parent, and the platform takes the
 * parent and the tenant from the scope the intent was drained from, never from the payload. The
 * child's type must not be the home type, which has no parent. `owner` is seated as the child's
 * owner, as `provision-sibling` seats it.
 */
export const provisionChildPayload = z.object({
  scopeType: z
    .string()
    .regex(SCOPE_TYPE_NAME)
    .refine((t) => t !== HOME_SCOPE_TYPE, { message: `the '${HOME_SCOPE_TYPE}' type has no parent, so it is never a child` }),
  slug: z.string().min(1),
  name: scopeText,
  owner: principalId,
  /**
   * #3625 (K-64): `'home'` provisions the child under its app's home scope in the tenant (production)
   * instead of under the scope the intent was drained from, so host code of another install of the
   * app can place a child where the whole tenant's data lives. The platform resolves the home scope
   * from its directory; the payload never names a scope. Absent: the drained scope is the parent.
   */
  parent: z.literal('home').optional(),
});
export type ProvisionChildPayload = z.infer<typeof provisionChildPayload>;

/** The well-known intent kind string for `provisionChildPayload`. */
export const PROVISION_CHILD_KIND = 'provision-child';

/**
 * The scope a `provision-sibling` or `provision-child` request makes (K-31, two phases): the id an
 * earlier pass minted and recorded in the request's `result`, so a retry provisions the same scope,
 * or `mint()`'s on the first pass. One rule for every drain that fulfils one: the control plane's,
 * and `substrat serve`'s (#4592), which carries no kernel and so passes its own minter.
 */
export function provisionedScopeIdOf(prior: unknown, mint: () => string): z.infer<typeof scopeId> {
  return scopeId.parse(prior && typeof prior === 'object' && 'scopeId' in prior ? (prior as { scopeId: unknown }).scopeId : mint());
}

/** #2995 (K-64): a child's siblings are its parent's to provision, so a child asking for one is refused in these words. */
export const childSiblingRefusal = (scopeId: string, parentScopeId: string): string =>
  `scope ${scopeId} is a child of ${parentScopeId}: its siblings are provisioned by its parent, through provision-child`;

/**
 * #2995: a parent holds only the child types its own type declares, so another is refused in these
 * words, the declared ones named (none, where the app declares no types).
 */
export const childTypeRefusal = (parentType: string, childType: string, declared: Iterable<string>): string => {
  const names = [...declared].sort();
  return `a '${parentType}' scope holds no '${childType}' children (its type declares: ${names.length ? names.join(', ') : 'none'})`;
};

/** #2995 (K-64): children are one level deep, so a child named as a parent is refused in these words. */
export const childAsParentRefusal = (parentScopeId: string): string =>
  `scope ${parentScopeId} is a child itself, and children are one level deep`;

/**
 * What an app's `/internal/provision` answer left unfixed, or null when it fixed everything it was
 * asked to: a typed scope is provisioned only once the app answers back its type (#2993), a child
 * only once it answers back its parent (#2995), because an app built on packages older than either
 * ignores the field and answers 201 without it. One check for every caller of the door: the control
 * plane's vertical client, and `substrat serve` (#4592).
 */
export function provisionAnswerShortfall(
  asked: { scopeId: string; scopeType?: string; childOf?: string },
  answer: unknown,
): string | null {
  const body = (answer && typeof answer === 'object' ? answer : {}) as Record<string, unknown>;
  if (asked.scopeType !== undefined && body['scopeType'] !== asked.scopeType) {
    return (
      `the app did not fix scope ${asked.scopeId} as a '${asked.scopeType}' scope (its answer named ` +
      `${typeof body['scopeType'] === 'string' ? `'${body['scopeType']}'` : 'no type'}); it predates scope types — redeploy it`
    );
  }
  if (asked.childOf !== undefined && body['childOf'] !== asked.childOf) {
    return `the app did not fix scope ${asked.scopeId} as a child of ${asked.childOf}; it predates child scopes — redeploy it`;
  }
  return null;
}

/**
 * The `archive-scope` intent kind (multi-scope-manyfold.md) — a vertical asking the platform to
 * archive a sibling scope (retiring a Manyfold "site"). The target must belong to the same tenant
 * and vertical as the scope that enqueued the intent; the platform verifies that against its
 * directory before archiving, so a vertical can only ever archive its own tenant's scopes.
 */
export const archiveScopePayload = z.object({ scopeId });
export type ArchiveScopePayload = z.infer<typeof archiveScopePayload>;

/** The well-known intent kind string for `archiveScopePayload`. */
export const ARCHIVE_SCOPE_KIND = 'archive-scope';

/**
 * The `peer-invoke` intent (#1706): module code asking the platform to invoke an operation on
 * another vertical of the same tenant.
 *
 * **Why an intent rather than a call.** Operations, consumers and schedules run inside the
 * scope's Durable Object, where module code has no network by rule — and where a fetch would
 * not pass the egress worker that names the caller. So a handler enqueues this instead, inside
 * its own transaction, and the platform delivers it: at-least-once, with the intent id as the
 * idempotency key, and with the caller taken from the SCOPE the intent was drained from. The
 * payload names the target and the operation; it cannot name a caller, and one would not be
 * believed if it did.
 *
 * The synchronous leg (a harness route, through egress and the router) is the same door with a
 * different transport — `peer-transport.ts`.
 */
export const peerInvokePayload = z.object({
  /**
   * The target vertical's registry slug, held to the slug grammar here rather than at
   * delivery (#1719 review): a malformed target would otherwise pass the enqueue, sit in the
   * outbox and fail a drain pass later, where the author who wrote it is no longer looking.
   * The synchronous leg's `peerCallRequest` parses the same way. A queued call names an app: one naming
   * a contract (D-89) is refused here in its own words, since only the synchronous leg resolves a contract.
   */
  vertical: z
    .string()
    .refine((v) => !v.startsWith('@'), {
      message: 'a queued call names an app; a call naming a contract is made synchronously (door.peerAs with { contract }) — a queued one cannot name a contract yet (D-89)',
    })
    .pipe(verticalSlug),
  operation: z.string().min(1),
  input: z.unknown().optional(),
});
export type PeerInvokePayload = z.infer<typeof peerInvokePayload>;

/** The well-known intent kind string for `peerInvokePayload`. */
export const PEER_INVOKE_KIND = 'peer-invoke';

// The queued mark (`PEER_CALL_QUEUED_HEADER`, `PEER_CALL_QUEUED`, `PEER_CALL_QUEUED_QUERY`) is in
// `invocation-record.ts`, beside the other peer-call marks, so the platform entry reads it without zod.

/**
 * What the target's peer door answers a queued call: the operation's result and, when the call started
 * a process there, that run as the app that started it reads it. A run still `running` is the target
 * answering **accepted**: the drain keeps the intent pending, follows the run
 * (`/internal/vertical-run-status`), and settles it when the run ends.
 */
export const queuedPeerAnswer = z.object({ result: z.unknown(), process: processRunStatus.optional() });
export type QueuedPeerAnswer = z.infer<typeof queuedPeerAnswer>;

/**
 * What the drain journals on a queued call whose target is still running the process it started: the
 * operation's result, and the run with the instance it runs in, so every later pass follows that run
 * where it is rather than resolving the target again. Read back off the pending row's `result`.
 */
export const peerProcessFollow = z.object({
  invoked: z.string().min(1),
  result: z.unknown(),
  process: z.object({ runId: z.string().min(1), scopeId }),
});
export type PeerProcessFollow = z.infer<typeof peerProcessFollow>;

/**
 * What a command answers (one-model RFC §5.11): **done** with its result, **accepted** with a
 * handle to follow it by, or **refused** with a taxonomy code. Declared from the start, so a
 * command that later finishes its work after answering does not break a caller who wrote
 * against it.
 *
 * - `done`: the work ran, and `result` is what it answered.
 * - `accepted`: the work is taken and not finished. `handle` is how the caller finds it again.
 * - `refused`: the work will not run. `code` is the taxonomy code a screen branches on, `null`
 *   when nobody classified the refusal; `reason` is the sentence journaled beside it.
 */
export const commandAnswer = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('done'), result: z.unknown() }).strict(),
  z.object({ outcome: z.literal('accepted'), handle: z.string().min(1) }).strict(),
  z.object({ outcome: z.literal('refused'), code: errorCode.nullable(), reason: z.string().nullable() }).strict(),
]);
export type CommandAnswer = z.infer<typeof commandAnswer>;

/**
 * A queued peer call's answer, read off its own journal row (`ctx.platformRequests`): the three
 * outcomes of {@link commandAnswer}.
 *
 * - **pending** is `accepted`, and the handle is the id `ctx.requestPlatform` returned. The
 *   platform has the call and has not delivered it yet.
 * - **done** is `done`, with what the target operation returned (`null` when it returned nothing).
 * - **failed** is `refused`, with the code the drain attributed: the platform's own gate
 *   (`permission_denied` for an undeclared target, `not_found` for one not installed, `conflict`
 *   for two installs and no binding, …) or the target's door. A row settled before the drain
 *   attributed peer refusals reads `code: null`.
 *
 * The settle also writes `peer-call.done` or `peer-call.refused` into the scope (D-90), so a consumer
 * learns of the end without polling, and reads the answer here.
 *
 * The target answers `accepted` too, when the call started a process there (K-77 step 3, a proposed
 * amendment): the row stays pending while the run goes on, so the answer stays `accepted` with the
 * same handle, and becomes `done` when the run ends done, or `refused` (`conflict`) when it fails.
 */
export function peerInvokeAnswerOf(request: PlatformRequest): CommandAnswer {
  if (request.status === 'pending') return { outcome: 'accepted', handle: request.id };
  if (request.status === 'done') {
    const receipt = request.result as { result?: unknown } | null;
    return { outcome: 'done', result: receipt?.result ?? null };
  }
  return { outcome: 'refused', code: request.failure?.code ?? null, reason: request.lastError };
}

/**
 * One entitlement a manager vertical asks the platform to grant (#412) — the SKU key plus
 * its tier grouping. `plan: null` = an ungrouped on/off flag. Deliberately NOT the full
 * `entitlementGrantInput` (no quota/expiry): a manager names WHAT a customer bought; how
 * a key meters is platform/console policy.
 */
export const entitlementSelection = z.object({
  key: z.string().min(1),
  plan: z.string().min(1).nullable(),
});
export type EntitlementSelection = z.infer<typeof entitlementSelection>;

/**
 * The `provision-tenant` intent kind (#412) — a MANAGER vertical (a console whose job is to
 * add tenants, e.g. an issuer console) asking the platform to create a NEW customer
 * tenant, its first scope running a (possibly different) vertical, and its entitlements.
 * Unlike `provision-sibling`, the target tenant does not exist yet, so the drained scope
 * proves nothing about it — admissibility is bounded on the MANAGER instead (a
 * platform-granted provisioner capability + its declared SKU universe; platform-drain.ts).
 * All ids are proposed by the vertical as idempotent join keys: a retry after a partial
 * failure converges on the same tenant/scope instead of minting duplicates.
 */
export const provisionTenantPayload = z.object({
  tenant: z.object({
    id: z.string().min(1),
    slug: z.string().min(1),
    name: z.string().min(1),
  }),
  /** The tenant's FIRST scope. `vertical` comes from the payload, never inherited. */
  instance: z.object({
    vertical: verticalSlug,
    scopeId: z.string().min(1),
    slug: z.string().min(1),
    name: scopeText,
    owner: principalId,
    /**
     * The address of the person this tenant is for (#3202): the one their sign-in at the manager
     * verified (`ctx.verifiedEmail`). The new scope's owner seat then opens no first-sign-in
     * window, and only a sign-in whose issuer verified this address claims it. Absent, the seat
     * opens the window as a dashboard install's does.
     */
    ownerEmail: z.string().email().optional(),
    /**
     * Where the new tenant signs in (#3202, D-72): one of the MANAGER's own tenant's team
     * auth-servers, named by its issuer URL (`https://<its hostname>`). The platform registers
     * an OIDC client for the new tenant's address there, delivers it as the scope's
     * `substrat:auth`, and registers the tenant as a PLACE at that issuer (D-62), so a person's
     * account page lists every managed tenant they hold a principal in. The issuer must be an
     * active instance of a vertical that provides `oidc-issuer`, in the manager's tenant; anything
     * else is refused before a write. Exclusive with a `substrat:auth` entry in `config`.
     */
    signIn: z.object({ issuer: z.string().url() }).strict().optional(),
  }),
  /** SKUs to grant the new tenant + project into the scope (#310). */
  entitlements: z.array(entitlementSelection),
  /** Per-instance settings, delivered via the vertical's `/internal/configure` when present. */
  config: z.record(z.string(), z.string()).optional(),
});
export type ProvisionTenantPayload = z.infer<typeof provisionTenantPayload>;

/** The well-known intent kind string for `provisionTenantPayload`. */
export const PROVISION_TENANT_KIND = 'provision-tenant';

/**
 * The `set-entitlements` intent kind (#412) — reconcile a managed tenant's grants to a
 * plan's TARGET set. The payload names the target; the platform grants what is present and
 * revokes any key in the manager's declared SKU universe that is absent — so the declared
 * set bounds BOTH sides and a downgrade revokes cleanly. `authScopeId` is the scope the
 * new set is re-projected into (the vertical's #310 projection is a full replace).
 */
export const setEntitlementsPayload = z.object({
  tenantId: z.string().min(1),
  authScopeId: z.string().min(1),
  plan: z.string().min(1),
  entitlements: z.array(entitlementSelection),
});
export type SetEntitlementsPayload = z.infer<typeof setEntitlementsPayload>;

/** The well-known intent kind string for `setEntitlementsPayload`. */
export const SET_ENTITLEMENTS_KIND = 'set-entitlements';

/**
 * The `set-payment-standing` intent kind (D-88, #3186): the platform's billing app tells the control
 * plane whether a team has a card on file, after re-reading it from the payment provider. The plane
 * grants or revokes the team's one `payment-method` entitlement, audited, and nothing else: no plan, no
 * reconcile, no managed tenant. Only the app the plane names as its billing app, in that app's own
 * tenant, is admitted; any other requester is refused. It is the narrow bridge #3186 asked for in place
 * of `set-entitlements`, which reaches only the tenants a manager provisioned.
 */
export const setPaymentStandingPayload = z
  .object({
    /** The team whose standing this is. */
    tenantId: z.string().min(1),
    /** Whether the team has a usable payment method on file now. */
    hasCard: z.boolean(),
  })
  .strict();
export type SetPaymentStandingPayload = z.infer<typeof setPaymentStandingPayload>;

/** The well-known intent kind string for `setPaymentStandingPayload`. */
export const SET_PAYMENT_STANDING_KIND = 'set-payment-standing';

/**
 * The `connector:<provider>` intent family (#574 phase 3) — a CP-less host routing one
 * connector delivery onto the platform-requests surface instead of running it in-process.
 * A hosted vertical cannot reach the connection directory, so its host journals the
 * delivery as routed and enqueues this intent; the platform's drain executes the same
 * connector handler a self-host runs, with the directory, sealed credentials and egress
 * it already holds, and writes back through the vertical's `/internal/connector-*` seam.
 *
 * The kind is a FAMILY, not one string: the suffix names the provider so the platform
 * registers one handler per connector it operates (`connector:scrive`), exactly as it
 * registers per-provider sweepers.
 */
export const CONNECTOR_DISPATCH_KIND_PREFIX = 'connector:';

/** The intent kind for one provider's routed dispatch: `connector:scrive`. */
export const connectorDispatchKind = (provider: string): string =>
  `${CONNECTOR_DISPATCH_KIND_PREFIX}${provider}`;

/**
 * The routed delivery itself. The event is embedded FAT (the whole spine envelope, not an
 * id): the platform's handler needs everything the in-process handler would have been
 * handed, and the vertical's outbox is not reachable from the drain without a second hop.
 * The drain re-parses it (`domainEvent`) and refuses an event whose kernel-stamped
 * tenant/scope disagree with the drained scope's — the intent rides that scope's own
 * spine table, so those are the proven values. `executorId` is the vertical-side
 * registration the delivery was journaled under, carried for attribution/debugging.
 */
export const connectorDispatchPayload = z.object({
  executorId: z.string().min(1),
  event: domainEvent,
});
export type ConnectorDispatchPayload = z.infer<typeof connectorDispatchPayload>;

/**
 * `GET /platform-requests/backlog` (#1690 §2) — how many platform-intent deliveries have
 * GIVEN UP terminally across the fleet, over a window. Counted from the ops-failure record
 * (platform-drain.ts records `operation: intent.<kind>` at the attempt ceiling and on a
 * terminal refusal), one bounded query per known kind — the same technique
 * `/connections/health` already uses for its per-provider connector dead-letter count.
 *
 * This is a count of FAILURES, never a queue depth: a still-`pending` intent lives in the
 * vertical's own scope DO (K-31), and nothing indexes it fleet-wide — walking every active
 * scope to count it is the fan-out the sweep itself already pays for on its own cadence, not
 * something a console page should repeat on every load. So `total` only ever answers "how
 * much has this given up on lately", never "how much is waiting" — a caller that reads it as
 * a backlog depth is reading a claim this number does not make. "How much is waiting" is
 * `pending`, which the sweep records as it pays that fan-out (#1840).
 */
export const platformRequestBacklog = z.object({
  total: z.number().int().nonnegative(),
  /** `total` hit the per-kind read bound and is a floor, not an exact count. */
  capped: z.boolean(),
  // A plain ISO string, like `ConnectionHealthPage.deadLettersSince` — stamped server-side
  // from `Date#toISOString`, never parsed from the wire, so the branded `instant` (which a
  // response body never round-trips through) buys this field nothing.
  since: z.string(),
  windowDays: z.number().int().positive(),
  /**
   * How many intents were still PENDING when the platform sweep's drain last ran (#1840) —
   * the queue depth `total` deliberately is not. Read from the newest `platform-request`
   * sweep row that carries a count, so it is as fresh as that pass and no fresher: this route
   * never walks the fleet itself. Null = no recent pass counted (none has run, the last
   * one is older than the sweep record's retention, or the newest ones all threw), which is NOT
   * the same fact as zero.
   */
  pending: z
    .object({
      count: z.number().int().nonnegative(),
      /** When that pass drained — the staleness a reader must be shown beside `count`. */
      asOf: z.string(),
      /**
       * At least one active scope could not be drained that pass, so its queue is not in
       * `count`: the number is a floor, the same sense as `capped` above.
       */
      floor: z.boolean(),
    })
    .nullable(),
});
export type PlatformRequestBacklog = z.infer<typeof platformRequestBacklog>;
