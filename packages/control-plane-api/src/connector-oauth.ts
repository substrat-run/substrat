import {
  CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY,
  CONNECTOR_OAUTH_CALLBACK_PATH,
  CONNECTOR_OAUTH_REFRESH_KEY,
  CONNECTOR_OAUTH_REFRESH_LEASE_KEY,
  CONNECTOR_OAUTH_REFRESH_LEASE_MS,
  CONNECTOR_OAUTH_TOKEN_DEADLINE_MS,
  connectorOAuthAccessDue,
  connectorOAuthApprovalProblem,
  connectorOAuthAuthorizeUrl,
  connectorOAuthCookieName,
  connectorOAuthRefreshLease,
  connectorOAuthSecretOf,
  connectorOAuthTokenRequest,
  isVerticalConnectorProvider,
  pkceChallenge,
  pkceVerifier,
  readConnectorOAuthTokenAnswer,
  type ConnectionId,
  type ConnectorOAuth,
  type ConnectorOAuthClient,
  type ConnectorOAuthTokenAnswer,
  type PlatformActorId,
  type ScopeId,
  type TenantId,
  type VerticalConnectorDeclaration,
} from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/** Sends the one token request the declaration names. A worker passes `(r) => fetch(r)`; it is never handed a redirect to follow. */
export type ConnectorOAuthFetch = (request: Request) => Promise<Response>;

/**
 * Send one token request and read its answer, within `deadlineMs` for both: past it the request is aborted
 * and the answer is `deadline`, so a slow token host costs one failed call, never a write after the lease.
 */
async function tokenAnswerWithin(
  fetch: ConnectorOAuthFetch,
  oauth: ConnectorOAuth,
  request: Request,
  nowMs: number,
  deadlineMs: number,
): Promise<ConnectorOAuthTokenAnswer> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<ConnectorOAuthTokenAnswer>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ ok: false, error: 'deadline', lapsed: false });
    }, deadlineMs);
  });
  const answered = (async (): Promise<ConnectorOAuthTokenAnswer> => {
    try {
      const response = await fetch(new Request(request, { signal: controller.signal }));
      if (response.status >= 300 && response.status < 400) return { ok: false, error: 'redirected', lapsed: false };
      return await readConnectorOAuthTokenAnswer(oauth, response, nowMs);
    } catch {
      return { ok: false, error: controller.signal.aborted ? 'deadline' : 'unreachable', lapsed: false };
    }
  })();
  try {
    return await Promise.race([answered, late]);
  } finally {
    clearTimeout(timer);
  }
}
import { ConnectionNotRenewed } from './connection-relay.js';
import { connectStateKeyProblem, verifyConnectState, type ConnectStateClaim, type ConnectStateKeys } from './connect-state.js';

/**
 * The consent round and token refresh the platform runs for an app-defined connector (#4806, the OAuth
 * half; D-91). The vocabulary is `connector-oauth.ts` in contracts; this is the control plane's logic,
 * kept out of the worker so it runs in Node against fakes.
 *
 * **One mechanism.** The round is started the way every platform-hosted round is: the app's operation
 * runs its `ctx.check`, asks the connect-url relay (or writes a connect request), and the platform signs
 * the connect state naming the person and the scope (`mintConnectRound`). Only where the browser is sent
 * differs: an app-defined provider's start is this module's, on the control plane's own origin, and its
 * one exact `redirect_uri` is {@link CONNECTOR_OAUTH_CALLBACK_PATH} there. The credential it ends in is
 * stored by the upsert relay's own core (probe, then seal), as a typed credential is, so a round and a
 * paste cannot be judged apart.
 *
 * **Nothing here logs a value.** A log line names the provider and the OAuth error code, never a code, a
 * token, a verifier or the client.
 */

/** What a browser is told when a round cannot go on. A slug the app renders from `?error=`, never the provider's prose. */
export type ConnectorOAuthRefusal =
  | 'oauth_invalid'
  | 'oauth_unpaired'
  | 'oauth_unavailable'
  | 'oauth_refused'
  | 'oauth_declined'
  | 'oauth_exchange_failed'
  | 'oauth_store_failed'
  | 'oauth_other_account';

/** A redirect, or a short page of the platform's own; either may set or clear the round's cookie. */
export type ConnectorOAuthPage =
  | { kind: 'redirect'; location: string; cookie?: string }
  /** Connected, for a round whose app named no return. */
  | { kind: 'connected'; cookie: string }
  | { kind: 'page'; status: 400 | 403 | 409 | 502 | 503; refusal: ConnectorOAuthRefusal; cookie?: string };

/** What the round needs from the control plane. */
export interface ConnectorOAuthRoundDeps {
  /** The connect-state key: the round's state is the platform's own signed connect state. */
  connectState: ConnectStateKeys | undefined;
  /** The control plane's public origin. The `redirect_uri` is this and the callback path, exactly. */
  publicOrigin: string | undefined;
  /** The scope's app, from the directory: the claim's own is carried for the log, never trusted. */
  verticalOf(tenantId: TenantId, scopeId: ScopeId): Promise<string | null>;
  /** The connector as the app's serving version declares it. */
  declarationOf(
    provider: string,
    context: { tenantId: TenantId; vertical: string },
  ): Promise<{ declaration: Pick<VerticalConnectorDeclaration, 'label' | 'oauth'> } | { refused: string }>;
  /** The app's OAuth client for this provider as the platform holds it, or null when none is registered. */
  client(vertical: string, provider: string): ConnectorOAuthClient | null;
  now(): number;
}

export interface ConnectorOAuthCompleteDeps extends ConnectorOAuthRoundDeps {
  fetch: ConnectorOAuthFetch;
  /**
   * Store the credential through the upsert relay's core: the connector's candidate probe names the
   * account (a person's own, for a per-person consent), then it is sealed, rotating that account's
   * connection in place. Throws its refusal.
   */
  store(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    provider: string;
    label: string;
    secret: Record<string, string>;
    scopes: string[];
    expiresAt?: string;
    createdBy: string;
    owner: 'tenant' | 'scope';
    /** The one connection the round may renew: any other outcome throws `ConnectionNotRenewed` and stores nothing. */
    renews?: string;
  }): Promise<{ account: string | null }>;
  /** A log line: names and codes only. */
  log?(line: Record<string, string | number | boolean>): void;
  /** How long the code exchange may take. Default {@link CONNECTOR_OAUTH_TOKEN_DEADLINE_MS}. */
  deadlineMs?: number;
}

/** The round's lifetime in the browser: the connect state's own ceiling. */
const COOKIE_MAX_AGE_SECONDS = 900;
const cookieSet = (name: string, value: string) => `${name}=${value}; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
const cookieCleared = (name: string) => `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

const STATUS: Record<ConnectorOAuthRefusal, 400 | 403 | 409 | 502 | 503> = {
  oauth_invalid: 403,
  oauth_unpaired: 403,
  oauth_unavailable: 503,
  oauth_refused: 409,
  oauth_declined: 400,
  oauth_exchange_failed: 502,
  oauth_store_failed: 503,
  oauth_other_account: 409,
};

/** A refusal, sent back to the app's vouched-for return when the claim names one (validated at mint). */
function refusal(claim: ConnectStateClaim | null, reason: ConnectorOAuthRefusal, cookie?: string): ConnectorOAuthPage {
  if (claim?.returnUrl) {
    const back = new URL(claim.returnUrl);
    back.searchParams.set('error', reason);
    if (claim.subjectRef) back.searchParams.set('subject', claim.subjectRef);
    return { kind: 'redirect', location: back.toString(), ...(cookie ? { cookie } : {}) };
  }
  return { kind: 'page', status: STATUS[reason], refusal: reason, ...(cookie ? { cookie } : {}) };
}

/** The connector, its OAuth client and the client's approval, for a verified claim: re-read at both ends of the round. */
async function resolveRound(
  deps: ConnectorOAuthRoundDeps,
  claim: ConnectStateClaim,
): Promise<{ vertical: string; label: string; oauth: ConnectorOAuth; client: ConnectorOAuthClient } | ConnectorOAuthRefusal> {
  if (!isVerticalConnectorProvider(claim.provider)) return 'oauth_invalid';
  const tenantId = claim.tenantId as TenantId;
  const vertical = await deps.verticalOf(tenantId, claim.scopeId as ScopeId);
  if (!vertical) return 'oauth_refused';
  const found = await deps.declarationOf(claim.provider, { tenantId, vertical });
  if ('refused' in found || !found.declaration.oauth) return 'oauth_refused';
  const client = deps.client(vertical, claim.provider);
  // No client registered, or one approved for other hosts than the connector now names: no round.
  if (!client || connectorOAuthApprovalProblem(found.declaration.oauth, client) !== null) return 'oauth_refused';
  return { vertical, label: found.declaration.label, oauth: found.declaration.oauth, client };
}

const redirectUriOf = (origin: string) => `${origin.replace(/\/+$/, '')}${CONNECTOR_OAUTH_CALLBACK_PATH}`;

/**
 * The round's start: verify the signed state, re-read what the scope's app declares and what the
 * platform approved, and send the browser to the provider with an S256 challenge whose verifier stays
 * in a cookie named for this state. Spends nothing: a prefetch or a second click starts the round again.
 */
export async function startConnectorOAuthRound(deps: ConnectorOAuthRoundDeps, token: string): Promise<ConnectorOAuthPage> {
  if (connectStateKeyProblem(deps.connectState) || !deps.publicOrigin) return refusal(null, 'oauth_unavailable');
  const claim = await verifyConnectState(deps.connectState, token, deps.now());
  if (!claim) return refusal(null, 'oauth_invalid');
  const round = await resolveRound(deps, claim);
  if (typeof round === 'string') return refusal(claim, round);
  const verifier = pkceVerifier();
  return {
    kind: 'redirect',
    location: connectorOAuthAuthorizeUrl(round.oauth, {
      clientId: round.client.clientId,
      redirectUri: redirectUriOf(deps.publicOrigin),
      state: token,
      challenge: await pkceChallenge(verifier),
    }),
    cookie: cookieSet(await connectorOAuthCookieName(token), verifier),
  };
}

/** One cookie's value out of a `Cookie` header, or null. */
function cookieValue(header: string | null, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim() || null;
  }
  return null;
}

/**
 * The round's end, at the one `redirect_uri`. In order: the state verifies (nothing that fails it decides
 * anything, a reported error included); the browser holds the verifier cookie this state named, so a
 * code that arrives in another browser is refused before it is spent; the connector and its approval are
 * read again; the code is exchanged at the declared token endpoint with the verifier; and the credential
 * is stored through the upsert relay's core, as the person in the claim, for the scope in it.
 */
export async function completeConnectorOAuthRound(
  deps: ConnectorOAuthCompleteDeps,
  input: { state: string; code: string | null; error: string | null; cookieHeader: string | null },
): Promise<ConnectorOAuthPage> {
  if (connectStateKeyProblem(deps.connectState) || !deps.publicOrigin) return refusal(null, 'oauth_unavailable');
  const claim = await verifyConnectState(deps.connectState, input.state, deps.now());
  if (!claim) return refusal(null, 'oauth_invalid');
  const name = await connectorOAuthCookieName(input.state);
  const cleared = cookieCleared(name);
  const verifier = cookieValue(input.cookieHeader, name);
  if (!verifier) return refusal(claim, 'oauth_unpaired', cleared);
  if (input.error) return refusal(claim, 'oauth_declined', cleared);
  if (!input.code) return refusal(claim, 'oauth_declined', cleared);
  const round = await resolveRound(deps, claim);
  if (typeof round === 'string') return refusal(claim, round, cleared);

  const nowMs = deps.now();
  const answer = await tokenAnswerWithin(
    deps.fetch,
    round.oauth,
    connectorOAuthTokenRequest(round.oauth, round.client, {
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: redirectUriOf(deps.publicOrigin),
      code_verifier: verifier,
    }),
    nowMs,
    deps.deadlineMs ?? CONNECTOR_OAUTH_TOKEN_DEADLINE_MS,
  );
  if (!answer.ok) {
    deps.log?.({ event: 'connector-oauth.exchange-refused', provider: claim.provider, error: answer.error });
    return refusal(claim, 'oauth_exchange_failed', cleared);
  }

  let stored: { account: string | null };
  try {
    stored = await deps.store({
      tenantId: claim.tenantId as TenantId,
      scopeId: claim.scopeId as ScopeId,
      provider: claim.provider,
      label: round.label,
      secret: connectorOAuthSecretOf(round.oauth, answer),
      scopes: (answer.scopes ?? round.oauth.scopes).slice(0, 64),
      ...(answer.refreshExpiresAt ? { expiresAt: answer.refreshExpiresAt } : {}),
      createdBy: claim.principal,
      owner: claim.owner === 'scope' ? 'scope' : 'tenant',
      ...(claim.renews !== undefined ? { renews: claim.renews } : {}),
    });
  } catch (e) {
    deps.log?.({ event: 'connector-oauth.store-refused', provider: claim.provider, reason: e instanceof Error ? e.name : 'unknown' });
    return refusal(claim, e instanceof ConnectionNotRenewed ? 'oauth_other_account' : 'oauth_store_failed', cleared);
  }
  if (!claim.returnUrl) return { kind: 'connected', cookie: cleared };
  const back = new URL(claim.returnUrl);
  back.searchParams.set('connected', '1');
  if (stored.account) back.searchParams.set('account', stored.account);
  if (claim.subjectRef) back.searchParams.set('subject', claim.subjectRef);
  return { kind: 'redirect', location: back.toString(), cookie: cleared };
}

/** What a refresh needs from the control plane. */
export interface ConnectorOAuthRefreshDeps {
  admin: Pick<HostAdmin, 'getConnectorState' | 'swapConnectorState' | 'updateConnectionSecret' | 'recordConnectionUse'>;
  actor: PlatformActorId;
  /** The connection's credential as it is stored now, or undefined when it is no longer live. */
  reopen(): Promise<Readonly<Record<string, string>> | undefined>;
  client(vertical: string, provider: string): ConnectorOAuthClient | null;
  fetch: ConnectorOAuthFetch;
  now(): number;
  log?(line: Record<string, string | number | boolean>): void;
  /** How long a refresh's token request may take. Default {@link CONNECTOR_OAUTH_TOKEN_DEADLINE_MS}, well inside the lease. */
  deadlineMs?: number;
}

/** A renewed credential, or why there is none. A refusal names no value. */
export type ConnectorOAuthRefresh = { ok: true; secret: Record<string, string> } | { ok: false; status: 409 | 503; reason: string };

/** The sentence a lapsed grant is told with: the connection stays, and a new round for the same account revives it. */
export const CONNECTOR_OAUTH_LAPSED_REASON = 'the grant at the provider has lapsed; connect it again, and the connection is renewed in place';

/** Whether a connection's sign-in has ended: a lapse records exactly this reason and leaves the row in `error`. */
export const connectorOAuthLapsed = (row: { status: string; lastError: string | null }): boolean =>
  row.status === 'error' && row.lastError === CONNECTOR_OAUTH_LAPSED_REASON;

const sameCredential = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
};

const withoutOAuthKeys = (secret: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.entries(secret).filter(([k]) => k !== CONNECTOR_OAUTH_REFRESH_KEY && k !== CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY));

/**
 * Renew one connection's access token with its refresh token, one at a time per connection. The lease is
 * a compare-and-swap on a key of the platform's own connector state, so of two callers exactly one asks
 * the provider; the other is told to retry, and finds the renewed token. A provider whose refresh tokens
 * rotate kills the grant on a second use, so two refreshes racing would lapse it: that is what the lease
 * is for. A lease left behind by a caller that died is taken over once it has run out.
 *
 * A grant the provider says is gone lapses the connection: its refresh token is dropped, so nothing
 * retries it, and its health says to connect it again. Any other error leaves the credential as it is.
 */
export async function refreshConnectorOAuth(
  deps: ConnectorOAuthRefreshDeps,
  input: { tenantId: TenantId; vertical: string; provider: string; connectionId: ConnectionId; oauth: ConnectorOAuth; secret: Readonly<Record<string, string>> },
): Promise<ConnectorOAuthRefresh> {
  const of = { tenantId: input.tenantId };
  if (!input.secret[CONNECTOR_OAUTH_REFRESH_KEY]) return { ok: false, status: 409, reason: CONNECTOR_OAUTH_LAPSED_REASON };
  const client = deps.client(input.vertical, input.provider);
  if (!client) return { ok: false, status: 503, reason: `the platform holds no OAuth client for ${input.provider}, so its token is not renewed` };
  const approval = connectorOAuthApprovalProblem(input.oauth, client);
  if (approval) return { ok: false, status: 503, reason: `${approval}, so its token is not renewed` };

  const nowMs = deps.now();
  const held = await deps.admin.getConnectorState(input.connectionId, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, of);
  const lease = connectorOAuthRefreshLease.safeParse(held);
  if (lease.success && lease.data.until > nowMs) return { ok: false, status: 503, reason: `the ${input.provider} token is being renewed; try again in a moment` };
  const holder = globalThis.crypto.randomUUID();
  // The lease this caller holds now: moved forward each time it is re-taken, and what `finally` releases.
  let mine: { until: number; holder: string } = { until: nowMs + CONNECTOR_OAUTH_REFRESH_LEASE_MS, holder };
  // `held` as read: `undefined` for no row yet, `null` for a released lease, which the directory keeps as a row.
  if (!(await deps.admin.swapConnectorState(input.connectionId, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, held, mine, of))) {
    return { ok: false, status: 503, reason: `the ${input.provider} token is being renewed; try again in a moment` };
  }
  try {
    // Read again under the lease: another caller may have renewed it between this caller's read and its lease.
    const current = await deps.reopen();
    if (!current) return { ok: false, status: 409, reason: `the ${input.provider} connection is no longer live` };
    if (!connectorOAuthAccessDue(current, nowMs)) return { ok: true, secret: { ...current } };
    const refreshToken = current[CONNECTOR_OAUTH_REFRESH_KEY];
    if (!refreshToken) return { ok: false, status: 409, reason: CONNECTOR_OAUTH_LAPSED_REASON };

    const answer = await tokenAnswerWithin(
      deps.fetch,
      input.oauth,
      connectorOAuthTokenRequest(input.oauth, client, { grant_type: 'refresh_token', refresh_token: refreshToken }),
      nowMs,
      deps.deadlineMs ?? CONNECTOR_OAUTH_TOKEN_DEADLINE_MS,
    );
    // Every write below is made only while the lease is still this caller's: re-taken first, by a swap
    // from the lease it holds. One that outlived its lease (another caller took it over and may have
    // renewed already) writes nothing, so it can neither overwrite a newer token nor lapse a live grant.
    const stillMine = async (): Promise<boolean> => {
      const next = { until: deps.now() + CONNECTOR_OAUTH_REFRESH_LEASE_MS, holder };
      if (!(await deps.admin.swapConnectorState(input.connectionId, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, mine, next, of))) return false;
      mine = next;
      return true;
    };
    const outlived: ConnectorOAuthRefresh = { ok: false, status: 503, reason: `the ${input.provider} token was renewed by another call meanwhile; try again in a moment` };
    // A reconnect writes the credential without the lease, so the lease alone cannot see it: read the
    // credential again and write only over the one this caller renewed. A replaced one is the newer and
    // is kept: handed on if it is not due, else the caller retries and renews that one.
    const replaced = async (): Promise<ConnectorOAuthRefresh | null> => {
      const now = await deps.reopen();
      if (now && sameCredential(now, current)) return null;
      deps.log?.({ event: 'connector-oauth.refresh-replaced', provider: input.provider });
      if (now && !connectorOAuthAccessDue(now, deps.now())) return { ok: true, secret: { ...now } };
      return now ? outlived : { ok: false, status: 409, reason: `the ${input.provider} connection is no longer live` };
    };
    if (answer.ok) {
      if (!(await stillMine())) {
        deps.log?.({ event: 'connector-oauth.refresh-outlived', provider: input.provider });
        return outlived;
      }
      const moved = await replaced();
      if (moved) return moved;
      const renewed = { ...withoutOAuthKeys(current), ...connectorOAuthSecretOf(input.oauth, answer, refreshToken) };
      await deps.admin.updateConnectionSecret(deps.actor, input.connectionId, renewed, answer.refreshExpiresAt ?? undefined, of);
      return { ok: true, secret: renewed };
    }
    deps.log?.({ event: 'connector-oauth.refresh-refused', provider: input.provider, error: answer.error, lapsed: answer.lapsed });
    if (!answer.lapsed) return { ok: false, status: 503, reason: `${input.provider} did not renew the token (${answer.error}); try again later` };
    if (!(await stillMine())) return outlived;
    const moved = await replaced();
    if (moved) return moved;
    // The refresh token goes, so nothing retries a dead grant. The access token and its expiry stay: it is
    // due, so it is never injected again, and the resolver says to connect again instead.
    const { [CONNECTOR_OAUTH_REFRESH_KEY]: _dead, ...lapsed } = current;
    await deps.admin.updateConnectionSecret(deps.actor, input.connectionId, lapsed, undefined, of);
    await deps.admin.recordConnectionUse(input.connectionId, { ok: false, error: CONNECTOR_OAUTH_LAPSED_REASON }, of);
    return { ok: false, status: 409, reason: CONNECTOR_OAUTH_LAPSED_REASON };
  } finally {
    // Released only while it is still this caller's: a lease another caller took over is theirs.
    await deps.admin.swapConnectorState(input.connectionId, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, mine, null, of).catch(() => false);
  }
}
