import type { ScopeHost } from '@substrat-run/kernel';
import {
  CONNECT_PROVIDER_KIND,
  CONNECT_REQUEST_DEFAULT_TTL_SECONDS,
  codeForRefusalStatus,
  connectProviderRequest,
  isUndecodablePlatformRequest,
  platformRequestId,
  principalId,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  type ConnectProviderRequest,
  type ConnectRequestRefusal,
  type PlatformActorId,
  type PlatformRequest,
  type PlatformRequestFailure,
  type Scope,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  assertReturnUrlBelongsToScope,
  ConnectUrlRelayError,
  mintConnectRound,
  type ConnectUrlRelayOptions,
} from './connect-url.js';
import type { PlatformRequestHandler } from './platform-drain.js';
import type { VerticalClient } from './vertical-client.js';

/**
 * The platform's page for a consent round a vertical asked for by WRITING (K-58 step 6, #3374
 * decision (b); connections.md §3.5.3, *Asked for by writing*).
 *
 * The vertical's operation writes a `connect-provider` intent after its own permission check, and
 * its harness redirects the browser here, naming the intent. This reads the intent out of the scope
 * that wrote it, holds it to every check the connect-url relay holds a round to, spends it, and only
 * then signs the state and sends the browser on to the consent origin. The vertical calls nothing
 * and holds nothing for the round: no platform credential, no state, no token.
 *
 * ## Trust model
 *
 * - **Who can ask.** Only an operation inside the scope: an intent row is written by the kernel, in
 *   the operation's transaction, after the operation's own check. Its requester is the kernel's
 *   stamp, so the principal on the connection is the one whose check passed, never a value a
 *   harness passed in (the relay took `createdBy` on the caller's word). A requester who is not a
 *   person, or a person under impersonation, starts no round.
 * - **Who can redeem.** Whoever holds the page's URL first, once. The URL names the tenant, the
 *   scope and the request id, and the request id is only found in the scope that wrote it, so a URL
 *   with another scope or tenant in it finds nothing. Redeeming settles the intent `done` with a
 *   compare-and-set on `pending` and reads the row back: only the visit whose nonce the row holds
 *   is sent on. A replay, a refresh or a second tab finds no pending request and is refused.
 * - **For how long.** The request's `ttlSeconds` (at most 15 minutes) counts from the operation
 *   that wrote it, and the signed state expires at the same instant, so redeeming late buys no time.
 * - **Redirected where.** Only to two places: the consent origin (a deployment var) at the
 *   provider's configured start path, or the request's `returnUrl` once it is checked against the
 *   hostname map (`https:`, no userinfo, a hostname bound to this scope). A refusal returns there
 *   too, and only when that check passed; otherwise the platform renders its own page. The page is
 *   never an open redirect, on the success path or on any refusal.
 * - **What it reads.** The scope's pending intents, over the control plane's own path into the
 *   scope's deployment (the drain's), never anything the browser or the vertical supplies beyond
 *   the three ids.
 */

/** What the page does: send the browser on, or refuse (with a validated return, or a page of its own). */
export type ConnectRequestAnswer =
  | { started: true; location: string }
  | { started: false; refusal: ConnectRequestRefusal; status: 400 | 403 | 404 | 409 | 410 | 503; location: string | null };

/** The reads and the settle the page makes into the scope's deployment, the drain's own path. */
export type ConnectRequestClient = Pick<
  VerticalClient,
  'getPendingPlatformRequest' | 'listPlatformRequestHistory' | 'settlePlatformRequest'
>;

export interface ConnectRequestRedeemDeps {
  host: ScopeHost;
  actor: PlatformActorId;
  /** The scope's deployment, as the drain reaches it. `undefined`: unreachable. */
  clientFor: (rec: Scope) => Promise<ConnectRequestClient | undefined>;
  /** The relay's options, less the proof of the caller: a written request proves its scope. */
  options: Omit<ConnectUrlRelayOptions, 'scopeOwned'> & {
    scopeOwned?: Omit<NonNullable<ConnectUrlRelayOptions['scopeOwned']>, 'proven'>;
  };
  now?: () => number;
  /** The redemption's nonce. A test seam; `crypto.randomUUID` otherwise. */
  nonce?: () => string;
}

/** How a request the page or the drain refused is attributed on its row. */
const refusedBy = (status: number): PlatformRequestFailure => ({
  origin: 'platform',
  code: codeForRefusalStatus(status) ?? 'precondition_failed',
  permission: null,
});

/** The instant a request stops being redeemable, or `null` for a row whose time does not parse. */
export function connectRequestExpiry(request: Pick<PlatformRequest, 'requestedAt'>, payload: ConnectProviderRequest): number | null {
  const at = Date.parse(request.requestedAt);
  if (Number.isNaN(at)) return null;
  return at + (payload.ttlSeconds ?? CONNECT_REQUEST_DEFAULT_TTL_SECONDS) * 1000;
}

/** Where a refusal returns: the vertical's return URL with `?error=`, as the dashboard's callback does. */
function returnWith(returnUrl: string, refusal: ConnectRequestRefusal, subjectRef: string | undefined): string {
  const url = new URL(returnUrl);
  url.searchParams.set('error', refusal);
  if (subjectRef) url.searchParams.set('subjectRef', subjectRef);
  return url.toString();
}

/** The relay's options for a written request: read out of the scope's own journal, the scope that asked is proven. */
function relayOptionsFor(options: ConnectRequestRedeemDeps['options']): ConnectUrlRelayOptions {
  const { scopeOwned, ...rest } = options;
  return scopeOwned ? { ...rest, scopeOwned: { ...scopeOwned, proven: true } } : rest;
}

export async function redeemConnectRequest(
  deps: ConnectRequestRedeemDeps,
  ids: { tenantId: string; scopeId: string; requestId: string },
): Promise<ConnectRequestAnswer> {
  const now = deps.now ?? Date.now;
  const unknown: ConnectRequestAnswer = { started: false, refusal: 'connect_unknown', status: 404, location: null };
  const unavailable: ConnectRequestAnswer = { started: false, refusal: 'connect_unavailable', status: 503, location: null };

  const t = tenantIdSchema.safeParse(ids.tenantId);
  const s = scopeIdSchema.safeParse(ids.scopeId);
  const r = platformRequestId.safeParse(ids.requestId);
  if (!t.success || !s.success || !r.success) return unknown;
  const tenantId: TenantId = t.data;
  const scopeId: ScopeId = s.data;

  const rec = await deps.host.admin.getScopeRecord(deps.actor, tenantId, scopeId);
  if (!rec || rec.tenantId !== tenantId || !rec.vertical) return unknown;
  const client = await deps.clientFor(rec);
  if (!client) return unavailable;

  // The one request, never the scope's backlog: a broker-live scope's journal is not bounded.
  let pending;
  try {
    pending = await client.getPendingPlatformRequest(tenantId, scopeId, r.data);
  } catch {
    return unavailable;
  }
  // Only a pending, decoded request of this kind, by this id, in THIS scope's own journal.
  const request =
    pending && !isUndecodablePlatformRequest(pending) && pending.id === r.data && pending.kind === CONNECT_PROVIDER_KIND && pending.decodeError === undefined
      ? pending
      : undefined;
  if (!request) return unknown;

  // Every refusal past this point spends the request: what it asked for will not change on a retry.
  const refuse = async (
    refusal: ConnectRequestRefusal,
    status: 400 | 403 | 404 | 409 | 410,
    error: string,
    returnTo: string | null,
    subjectRef?: string,
  ): Promise<ConnectRequestAnswer> => {
    try {
      await client.settlePlatformRequest(tenantId, scopeId, request.id, { status: 'failed', lastError: error, failure: refusedBy(status) });
    } catch {
      return unavailable;
    }
    return { started: false, refusal, status, location: returnTo ? returnWith(returnTo, refusal, subjectRef) : null };
  };

  const parsed = connectProviderRequest.safeParse(request.payload);
  if (!parsed.success) return refuse('connect_refused', 400, 'the connect-provider request does not parse', null);
  const payload = parsed.data;

  // The one return a refusal may use: the request's own, once the hostname map says it is this scope's.
  let returnTo: string | null = null;
  if (payload.returnUrl) {
    try {
      await assertReturnUrlBelongsToScope(deps.host, deps.actor, { tenantId, scopeId, returnUrl: payload.returnUrl });
      returnTo = payload.returnUrl;
    } catch (e) {
      if (!(e instanceof ConnectUrlRelayError)) throw e;
      return refuse('connect_refused', 400, e.message, null);
    }
  }

  // A round is a person's own act: the kernel's stamp must name a principal, and nobody may be
  // acting as them (K-42). A schedule, a consumer or a connector starts no consent round.
  const person = principalId.safeParse(request.requestedBy);
  if (!person.success || request.impersonation !== null) {
    return refuse('connect_refused', 403, 'a consent round is started by a person acting as themselves', returnTo, payload.subjectRef);
  }

  const expiresAtMs = connectRequestExpiry(request, payload);
  if (expiresAtMs === null || expiresAtMs <= now()) {
    return refuse('connect_expired', 410, 'the consent request expired before it was redeemed', returnTo, payload.subjectRef);
  }

  let round;
  try {
    round = await mintConnectRound(
      deps.host,
      deps.actor,
      {
        tenantId,
        scopeId,
        provider: payload.provider,
        principal: person.data,
        ...(payload.returnUrl ? { returnUrl: payload.returnUrl } : {}),
        ...(payload.subjectRef ? { subjectRef: payload.subjectRef } : {}),
        ...(payload.owner ? { owner: payload.owner } : {}),
        expiresAtMs,
      },
      relayOptionsFor(deps.options),
    );
  } catch (e) {
    if (!(e instanceof ConnectUrlRelayError)) throw e;
    // The deployment cannot run a round now: nothing is spent, and the request stays redeemable.
    if (e.status === 503) return { ...unavailable, location: returnTo ? returnWith(returnTo, 'connect_unavailable', payload.subjectRef) : null };
    return refuse('connect_refused', e.status, e.message, returnTo, payload.subjectRef);
  }

  // Spend it, then prove THIS visit spent it. The settle is a compare-and-set on `pending`, so of
  // two visits racing past the read above exactly one write lands, and only the visit whose nonce
  // the row holds goes on. The state is never written to the row: it is a capability.
  const nonce = deps.nonce?.() ?? crypto.randomUUID();
  // From the settle on, a failure may come after the request was spent, so it is never answered as
  // "nothing was spent": the person goes back and presses Connect again, which writes a new one.
  const interrupted: ConnectRequestAnswer = {
    started: false,
    refusal: 'connect_interrupted',
    status: 503,
    location: returnTo ? returnWith(returnTo, 'connect_interrupted', payload.subjectRef) : null,
  };
  try {
    await client.settlePlatformRequest(tenantId, scopeId, request.id, {
      status: 'done',
      result: { redeemedAt: new Date(now()).toISOString(), redemption: nonce, expiresAt: round.expiresAt },
    });
    const settled = await client.listPlatformRequestHistory(tenantId, scopeId, { kind: CONNECT_PROVIDER_KIND, status: 'done', limit: 100 });
    const mine = settled.find((e) => !isUndecodablePlatformRequest(e) && e.id === request.id);
    const spentBy = mine && !isUndecodablePlatformRequest(mine) ? (mine.result as { redemption?: unknown } | null)?.redemption : undefined;
    if (spentBy !== nonce) return unknown;
  } catch {
    return interrupted;
  }
  return { started: true, location: round.url };
}

/**
 * The drain's handler for `connect-provider` (#3374). A request is redeemed by the platform's page,
 * never by the drain, so a fresh one is left alone (`deferred`: nothing settled, no attempt counted)
 * however often the router's kick or the scope's wake drains the scope. One past its expiry is
 * settled `failed` as `expected`, which frees its pending-intent slot without filing an operator's
 * headline: a person who never followed the redirect is not a platform fault.
 */
export function connectRequestDrainHandler(opts?: { now?: () => number }): PlatformRequestHandler {
  const now = opts?.now ?? Date.now;
  return async (_ctx, request) => {
    const parsed = connectProviderRequest.safeParse(request.payload);
    if (!parsed.success) {
      return { status: 'failed', error: 'the connect-provider request does not parse', failure: refusedBy(400) };
    }
    const expiresAtMs = connectRequestExpiry(request, parsed.data);
    if (expiresAtMs === null || expiresAtMs <= now()) {
      return {
        status: 'failed',
        error: 'the consent request expired before it was redeemed',
        failure: refusedBy(410),
        expected: true,
      };
    }
    return { status: 'deferred' };
  };
}
